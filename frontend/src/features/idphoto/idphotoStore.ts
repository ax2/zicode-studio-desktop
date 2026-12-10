import { create } from "zustand";
import { friendlyPluginError } from "../../shared/hostErrors";
import { t } from "../../shared/i18n";
import { downscaleImage } from "./idphotoLogic";

export interface IdPhotoLayoutResult {
  ok: boolean;
  fileName?: string;
  url?: string;
  template?: string;
  templateName?: string;
  sheet?: string;
  sheetName?: string;
  cols?: number;
  rows?: number;
  count?: number;
  widthPx?: number;
  heightPx?: number;
  widthMm?: number;
  heightMm?: number;
  mixed?: boolean;
  slots?: Array<{ template: string; templateName: string; count: number }>;
}

export interface IdPhotoLayoutInput {
  sceneId: string;
  workspaceId: string;
  image: string;
  template: string;
  sheet: string;
  background: string;
  tolerance: number;
  borderPx: number;
  cols?: number;
  rows?: number;
  crop?: { x: number; y: number; w: number; h: number };
  slots?: Array<{ template: string; count: number }>;
}

type OriginalLayoutOptions = Omit<IdPhotoLayoutInput, "image" | "crop" | "sceneId" | "workspaceId">;

export interface IdPhotoGateway {
  layout(input: IdPhotoLayoutInput): Promise<IdPhotoLayoutResult>;
  layoutOriginal?(workspaceId: string, options: OriginalLayoutOptions): Promise<IdPhotoLayoutResult | null>;
}

type NativeApi = {
  __TAURI__?: {
    core?: {
      invoke(command: string, args: Record<string, unknown>): Promise<IdPhotoLayoutResult | null>;
    };
  };
};

export class IdPhotoHttpGateway implements IdPhotoGateway {
  #fetch: typeof globalThis.fetch;
  #location: Location;
  layoutOriginal?: IdPhotoGateway["layoutOriginal"];

  constructor({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    location = globalThis.location,
  }: {
    fetchImpl?: typeof globalThis.fetch;
    location?: Location;
  } = {}) {
    if (typeof fetchImpl !== "function") throw new Error("IdPhoto gateway requires fetch");
    this.#fetch = fetchImpl;
    this.#location = location;
    const core = (globalThis as NativeApi).__TAURI__?.core;
    if (typeof core?.invoke === "function") {
      this.layoutOriginal = (workspaceId, options) => core.invoke("generate_idphoto_from_original", { workspaceId, options });
    }
  }

  async layout(input: IdPhotoLayoutInput): Promise<IdPhotoLayoutResult> {
    const url = new URL("/v2/idphoto/layout", this.#location.origin);
    const response = await this.#fetch(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      let detail = "";
      try {
        const body = await response.json();
        detail = body?.error?.message || body?.error?.code || "";
      } catch {
        // ignore
      }
      throw new Error(detail || `idphoto layout failed (${response.status})`);
    }
    return (await response.json()) as IdPhotoLayoutResult;
  }
}

export interface IdPhotoState {
  photo: string;
  photoName: string;
  templateId: string;
  sheetId: string;
  background: string;
  tolerance: number;
  borderPx: number;
  cols: number;
  rows: number;
  autoGrid: boolean;
  mixed: boolean;
  slots: Array<{ template: string; count: number }>;
  crop: { x: number; y: number; w: number; h: number } | null;
  readingPhoto: boolean;
  busy: boolean;
  error: string;
  canLayoutOriginal: boolean;
  result: IdPhotoLayoutResult | null;
  readPhoto(file: File): Promise<void>;
  setPhoto(photo: string, name: string): void;
  setTemplate(templateId: string): void;
  setSheet(sheetId: string): void;
  setBackground(background: string): void;
  setTolerance(tolerance: number): void;
  setBorderPx(borderPx: number): void;
  setGrid(cols: number, rows: number, autoGrid: boolean): void;
  setMixed(mixed: boolean): void;
  setCrop(crop: { x: number; y: number; w: number; h: number } | null): void;
  addSlot(): void;
  removeSlot(index: number): void;
  updateSlot(index: number, template: string, count: number): void;
  layout(fromOriginal?: boolean): Promise<void>;
  setTarget(): void;
  reset(): void;
  resetAll(): void;
}

export interface IdPhotoOptions {
  gateway?: IdPhotoGateway;
  getTarget(): { sceneId: string; workspaceId: string; sessionId?: string };
  notify(message: string): void;
}

function sameTarget(left: ReturnType<IdPhotoOptions["getTarget"]>, right: ReturnType<IdPhotoOptions["getTarget"]>) {
  return left.sceneId === right.sceneId && left.workspaceId === right.workspaceId && left.sessionId === right.sessionId;
}

export function createIdPhotoStore(options: IdPhotoOptions) {
  const { gateway = new IdPhotoHttpGateway(), getTarget, notify } = options;
  let scope = getTarget();
  let layoutRevision = 0;
  let photoRevision = 0;

  function clearLayout() {
    layoutRevision += 1;
    return { busy: false, result: null, error: "" };
  }

  return create<IdPhotoState>()((set, get) => ({
    photo: "",
    photoName: "",
    readingPhoto: false,
    templateId: "one_inch",
    sheetId: "6inch",
    background: "keep",
    tolerance: 48,
    borderPx: 2,
    cols: 0,
    rows: 0,
    autoGrid: true,
    mixed: false,
    slots: [{ template: "one_inch", count: 4 }],
    crop: null,
    busy: false,
    error: "",
    canLayoutOriginal: Boolean(gateway.layoutOriginal),
    result: null,

    async readPhoto(file) {
      get().setTarget();
      const revision = ++photoRevision;
      layoutRevision += 1;
      set({ readingPhoto: true, busy: false, error: "" });
      const target = getTarget();
      const isCurrent = () => revision === photoRevision && sameTarget(target, getTarget());
      try {
        const photo = await downscaleImage(file);
        if (isCurrent()) get().setPhoto(photo, file.name);
      } catch (error) {
        if (isCurrent()) set({ readingPhoto: false, error: error instanceof Error ? error.message : String(error) });
      }
    },

    setPhoto(photo, name) {
      photoRevision += 1;
      set({ photo, photoName: name, crop: null, readingPhoto: false, ...clearLayout() });
    },
    setTemplate(templateId) {
      set({ templateId, ...clearLayout() });
    },
    setSheet(sheetId) {
      set({ sheetId, ...clearLayout() });
    },
    setBackground(background) {
      set({ background, ...clearLayout() });
    },
    setTolerance(tolerance) {
      set({ tolerance, ...clearLayout() });
    },
    setBorderPx(borderPx) {
      set({ borderPx, ...clearLayout() });
    },
    setGrid(cols, rows, autoGrid) {
      set({ cols, rows, autoGrid, ...clearLayout() });
    },
    setMixed(mixed) {
      set({ mixed, ...clearLayout() });
    },
    setCrop(crop) {
      set({ crop, ...clearLayout() });
    },
    addSlot() {
      const slots = [...get().slots, { template: "one_inch", count: 2 }];
      set({ slots, ...clearLayout() });
    },
    removeSlot(index) {
      const slots = get().slots.filter((_, i) => i !== index);
      set({ slots: slots.length > 0 ? slots : [{ template: "one_inch", count: 2 }], ...clearLayout() });
    },
    updateSlot(index, template, count) {
      const slots = get().slots.map((slot, i) =>
        i === index ? { template, count: Math.max(1, count) } : slot,
      );
      set({ slots, ...clearLayout() });
    },

    async layout(fromOriginal = false) {
      get().setTarget();
      const state = get();
      const nativeLayout = gateway.layoutOriginal;
      if (state.readingPhoto || state.busy || (fromOriginal ? !nativeLayout : !state.photo)) return;
      const target = getTarget();
      const revision = ++layoutRevision;
      const isCurrent = () => revision === layoutRevision && sameTarget(target, getTarget());
      set({ busy: true, error: "" });
      try {
        const options: OriginalLayoutOptions = {
          template: state.templateId,
          sheet: state.sheetId,
          background: state.background,
          tolerance: state.tolerance,
          borderPx: state.borderPx,
          ...(state.mixed
            ? { slots: state.slots }
            : {
                ...(state.autoGrid ? {} : { cols: state.cols || undefined, rows: state.rows || undefined }),
              }),
        };
        const result = fromOriginal && nativeLayout
          ? await nativeLayout.call(gateway, target.workspaceId, options)
          : await gateway.layout({
              ...options,
              sceneId: target.sceneId,
              workspaceId: target.workspaceId,
              image: state.photo,
              ...(state.mixed ? {} : { crop: state.crop ?? undefined }),
            });
        if (!isCurrent()) return;
        if (!result) {
          set({ busy: false });
          return;
        }
        set({ result, busy: false });
        notify(t("ID photo layout generated"));
      } catch (error) {
        if (!isCurrent()) return;
        set({
          busy: false,
          error: friendlyPluginError(error),
        });
      }
    },

    setTarget() {
      const next = getTarget();
      if (sameTarget(scope, next)) return;
      scope = next;
      get().reset();
    },

    reset() {
      photoRevision += 1;
      set({
        photo: "",
        photoName: "",
        readingPhoto: false,
        crop: null,
        ...clearLayout(),
      });
    },

    resetAll() {
      photoRevision += 1;
      set({
        photo: "",
        photoName: "",
        readingPhoto: false,
        templateId: "one_inch",
        sheetId: "6inch",
        background: "keep",
        tolerance: 48,
        borderPx: 2,
        cols: 0,
        rows: 0,
        autoGrid: true,
        mixed: false,
        slots: [{ template: "one_inch", count: 4 }],
        crop: null,
        ...clearLayout(),
      });
    },
  }));
}

export type IdPhotoStore = ReturnType<typeof createIdPhotoStore>;
