import { notifyNotesSyncLocalChange, watchNotesSyncLocalChanges } from "../../shared/notes-sync-refresh";
import { createElement, type ReactNode } from "react";
import { isImeComposing } from "../../shared/ime";
import { createRoot, type Root } from "react-dom/client";
import { createDesktopNoteDraftRepository } from "./desktop-draft-repository";
import { NotesContent, NotesNav } from "./NotesApp";
import {
  createNotesStore,
  type NotesState,
  type NotesStoreOptions,
  type ProjectInfo,
} from "./notesStore";

export interface NotesAppHandle {
  readonly handlesLocaleChange: true;
  renderNavigation(container: HTMLElement): void;
  renderContent(container: HTMLElement): void;
  setTarget(): Promise<void>;
  setProject(project: ProjectInfo | null): void;
  openNote(notebookId: string, noteId: string): Promise<void>;
  newNote(): Promise<void>;
  openWidgetShortcut: NotesState["openWidgetShortcut"];
  startCapture(): Promise<void>;
  captureChatExchange(input: { question?: string; answer?: string; sessionId?: string }): Promise<unknown>;
  receiveIncomingDraft(input: { title: string; content: string }, isCurrent: () => boolean, verify?: () => Promise<void>): Promise<void>;
  canDeactivate(): Promise<boolean>;
  destroy(): void;
}

type NotesAppOptions = NotesStoreOptions & {
  listenToSyncChanges?: (onChange: (workspaceId: unknown) => void) => Promise<() => void>;
};

export function setupNotesApp(options: NotesAppOptions): NotesAppHandle | null {
  if (!options.gateway) return null;
  const draftRepository = options.draftRepository ?? (
    options.invoke && navigator.platform.startsWith("Win")
      ? createDesktopNoteDraftRepository(options.invoke)
      : undefined
  );
  const store = createNotesStore({ ...options, draftRepository });
  const getWorkspaceId = () => options.getTarget?.()?.workspaceId;
  const refreshSyncedNotes = () => store.getState().load({ preserveSelection: true, refreshOpenNote: true });
  const stopSyncRefresh = watchNotesSyncLocalChanges(getWorkspaceId, refreshSyncedNotes);
  let destroyed = false;
  let unlistenSyncChanges: (() => void) | undefined;
  void options.listenToSyncChanges?.((workspaceId) => {
    if (!destroyed && typeof workspaceId === "string" && workspaceId && workspaceId === getWorkspaceId()) {
      notifyNotesSyncLocalChange(workspaceId);
    }
  }).then((unlisten) => {
    if (destroyed) unlisten();
    else unlistenSyncChanges = unlisten;
  }).catch((error) => console.warn("Could not listen for Notes sync changes", error));
  let navRoot: Root | null = null;
  let navMount: HTMLElement | null = null;
  let contentRoot: Root | null = null;
  let contentMount: HTMLElement | null = null;

  function mountNavRoot(container: HTMLElement, element: ReactNode) {
    if (!navMount) {
      navMount = document.createElement("div");
      navMount.dataset.notesRoot = "nav";
      navRoot = createRoot(navMount);
    }
    // The shell can detach the sidebar when closing its mobile history entry.
    if (navMount.parentElement !== container) container.append(navMount);
    navRoot?.render(element);
  }

  function mountContentRoot(container: HTMLElement, element: ReactNode) {
    if (contentRoot && contentMount?.parentElement === container) {
      contentRoot.render(element);
      return;
    }
    if (contentRoot) {
      contentRoot.unmount();
      contentRoot = null;
    }
    container.querySelector('[data-notes-root="content"]')?.remove();
    const wrapper = document.createElement("div");
    wrapper.dataset.notesRoot = "content";
    wrapper.className = "notes-main";
    container.append(wrapper);
    contentMount = wrapper;
    contentRoot = createRoot(wrapper);
    contentRoot.render(element);
  }

  const handleKeydown = (event: KeyboardEvent) => {
    if (document.body.dataset.activePlugin !== "com.zicode.notes" || isImeComposing(event)) return;
    const meta = event.ctrlKey || event.metaKey;
    if (!meta) return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      void store.getState().saveEditor();
      return;
    }
    if (!event.shiftKey && key === "e") {
      event.preventDefault();
      store.getState().setPreview(!store.getState().preview);
      return;
    }
    if (!event.shiftKey && key === "n") {
      event.preventDefault();
      void store.getState().newNote();
      return;
    }
    if (!event.shiftKey && key === "d") {
      event.preventDefault();
      if (!store.getState().draftContent.trim()) return;
      void store.getState().duplicateNote();
      return;
    }
    if (event.shiftKey && key === "c") {
      event.preventDefault();
      void store.getState().copyNote();
      return;
    }
    if (event.shiftKey && key === "d") {
      event.preventDefault();
      void store.getState().downloadNote();
      return;
    }
    if (event.shiftKey && key === "t") {
      event.preventDefault();
      void store.getState().openTrash();
      return;
    }
    if (key === "enter" && !event.shiftKey) {
      const note = store.getState().selectedNote;
      if (!note) return;
      if (!store.getState().draftContent.trim()) return;
      event.preventDefault();
      let selection = "";
      if (store.getState().preview) {
        const windowSelection = window.getSelection();
        const preview = document.querySelector(".notes-preview");
        if (
          windowSelection &&
          preview &&
          windowSelection.anchorNode &&
          preview.contains(windowSelection.anchorNode)
        ) {
          selection = windowSelection.toString().trim();
        }
      } else {
        const textarea = document.querySelector<HTMLTextAreaElement>(
          ".notes-content-input",
        );
        if (textarea) {
          selection = textarea.value
            .slice(textarea.selectionStart, textarea.selectionEnd)
            .trim();
        }
      }
      void store.getState().discussInChat(note, selection);
    }
  };
  document.addEventListener("keydown", handleKeydown);

  return {
    handlesLocaleChange: true,
    renderNavigation(container) {
      mountNavRoot(container, createElement(NotesNav, { store }));
      if (!store.getState().loading && store.getState().snapshot.notebooks.length === 0 && !store.getState().error) {
        void store.getState().load();
      }
    },
    renderContent(container) {
      mountContentRoot(container, createElement(NotesContent, { store }));
      if (!store.getState().loading && store.getState().snapshot.notebooks.length === 0 && !store.getState().error) {
        void store.getState().load();
      }
    },
    setTarget() {
      return store.getState().setTarget();
    },
    setProject(project) {
      store.getState().setProject(project);
    },
    openNote(notebookId, noteId) {
      return store.getState().openNote(notebookId, noteId);
    },
    openWidgetShortcut(kind) {
      return store.getState().openWidgetShortcut(kind);
    },
    newNote() {
      return store.getState().newNote();
    },
    startCapture() {
      return store.getState().startCapture();
    },
    captureChatExchange(input) {
      return store.getState().captureChatExchange(input);
    },
    receiveIncomingDraft(input, isCurrent, verify) {
      return store.getState().receiveIncomingDraft(input, isCurrent, verify);
    },
    canDeactivate() {
      return store.getState().canDeactivate();
    },
    destroy() {
      destroyed = true;
      stopSyncRefresh();
      unlistenSyncChanges?.();
      document.removeEventListener("keydown", handleKeydown);
      store.getState().destroy();
      navRoot?.unmount();
      navRoot = null;
      navMount?.remove();
      navMount = null;
      contentRoot?.unmount();
      contentRoot = null;
      contentMount = null;
    },
  };
}

export { formatDate, parseTags, tagIcon } from "./notesLogic";
export { createNotesStore } from "./notesStore";
