import { t } from "../studio-browser-sdk.js";
import { searchProviders } from "./browser-address.js";
import { createBookmarkSyncTree } from "./browser-bookmark-sync-tree.js";

const labels = { userAgent: "User-Agent", searchEngine: "Search engine", verticalTabs: "Tab layout" };
const staleReviewMessage = "Browser sync changed; review the operation again";
const approvals = {
  pair: "Approve pairing",
  send: "Approve and create transfer",
  receive: "Approve and apply settings",
  sendBookmarks: "Approve bookmark transfer",
  receiveBookmarks: "Approve and add bookmarks",
  revoke: "Revoke pairing",
};

function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = t(text);
  return element;
}

function button(label, action, primary = false) {
  const control = node("button", label);
  control.type = "button";
  control.className = `ui-button ui-button--${primary ? "primary" : "secondary"}`;
  control.onclick = action;
  return control;
}

function textField(label, value, readOnly = false, limit = 0) {
  const wrapper = node("label", label);
  const field = document.createElement("textarea");
  field.className = "ui-input";
  field.rows = 2;
  field.value = value;
  field.readOnly = readOnly;
  field.spellcheck = false;
  if (limit) field.maxLength = limit;
  wrapper.append(field);
  return [wrapper, field];
}

function settingValue(field, value) {
  if (value === null) return t("Inherited default");
  if (field === "searchEngine") return t(searchProviders.find(([id]) => id === value)?.[1] ?? value);
  if (field === "verticalTabs") return t(value ? "Vertical tabs" : "Horizontal tabs");
  return value;
}

function renderChanges(changes) {
  const list = node("dl");
  for (const { field, current, value } of changes) {
    list.append(node("dt", labels[field]));
    const description = node("dd");
    description.textContent = current === undefined
      ? settingValue(field, value)
      : `${settingValue(field, current)} → ${settingValue(field, value)}`;
    list.append(description);
  }
  return list;
}

export function showBrowserProfileSync({ profiles, request, onRestore, onClose }) {
  const dialog = node("dialog");
  dialog.className = "browser-tab-search-dialog browser-profile-sync ui-panel";
  dialog.setAttribute("aria-label", t("Browser profile sync"));
  const heading = node("h2", "Browser profile sync");
  const profileLabel = node("label", "Browser profile");
  const target = document.createElement("select");
  target.className = "ui-select";
  target.add(new Option(t("Default browser profile"), profiles.defaultProfileId));
  for (const { id, name } of profiles.profiles) target.add(new Option(name, id));
  target.value = profiles.currentProfileId;
  profileLabel.append(target);
  const content = node("section");
  const preview = node("section");
  const status = node("p");
  status.setAttribute("role", "status");
  const error = node("p");
  error.setAttribute("role", "alert");
  const close = button("Close", () => dialog.close());
  let busy = false;
  let review = null;
  let revision = 0;
  let nextFocus;

  function call(kind, args) {
    return request({ kind, profileId: target.value, ...args });
  }

  async function discard() {
    const result = review;
    review = null;
    preview.replaceChildren();
    if (result) {
      await request({ kind: "cancel", reviewId: result.reviewId });
    }
  }

  async function run(task) {
    if (busy || !dialog.open) return;
    busy = content.inert = preview.inert = target.disabled = close.disabled = true;
    status.textContent = error.textContent = "";
    try {
      await task();
    } catch (cause) {
      if (dialog.open) error.textContent = t(String(cause?.message ?? cause));
    } finally {
      busy = content.inert = preview.inert = target.disabled = close.disabled = false;
      if (dialog.open && nextFocus?.isConnected) nextFocus.focus();
      nextFocus = undefined;
    }
  }

  function checkDevice(fingerprint, operation) {
    const text = node("label", operation === "revoke"
      ? "I reviewed the displayed fingerprint and want to revoke this pairing on this device."
      : "I verified this complete fingerprint with the other device.");
    const input = document.createElement("input");
    input.type = "checkbox";
    text.prepend(input);
    const code = node("code");
    code.textContent = fingerprint;
    return { input, text, code };
  }

  function requireFreshBookmarkSelection(chooser, cause) {
    preview.replaceChildren();
    nextFocus = chooser;
    throw new Error("Bookmarks changed. Open the bookmark chooser again.", { cause });
  }

  async function reviewOperation(kind, args, bookmarkChooser) {
    // Keep the sender choices visible until the Host returns a valid preview.
    const bookmarkSend = kind === "previewBookmarkSend";
    if (!bookmarkSend) await discard();
    const at = revision;
    const expectedProfile = target.value;
    const current = () => dialog.open && at === revision && target.value === expectedProfile;
    let result;
    try {
      result = await call(kind, args);
    } catch (cause) {
      if (bookmarkSend && current() && (cause?.message ?? cause) === staleReviewMessage) {
        requireFreshBookmarkSelection(bookmarkChooser, cause);
      }
      throw cause;
    }
    if (!current() || result.profileId !== expectedProfile) {
      await request({ kind: "cancel", reviewId: result.reviewId });
      return;
    }
    if (bookmarkSend) preview.replaceChildren();
    review = result;
    const { peerFingerprint, peerProfileId, preview: details, reviewId } = result;
    const peer = checkDevice(peerFingerprint, details.kind);
    let bookmarkSelection;
    const keepVersion = document.createElement("input");
    keepVersion.type = "checkbox";
    const information = node("p", "Other device's browser profile");
    const profile = node("code");
    profile.textContent = peerProfileId;
    information.append(document.createTextNode(" "), profile);
    const selected = node("p", "Selected profile");
    selected.append(document.createTextNode(` · ${target.selectedOptions[0].textContent}`));
    const hasChanges = Object.keys(details.linkChanges ?? {}).length > 0;
    const actionTitle = details.restoring
      ? (details.kind === "receive" ? "Restore reviewed settings" : "Restore selected bookmarks")
      : hasChanges ? "Approve selected bookmark changes" : approvals[details.kind];
    const approve = button(actionTitle, () => {
      if (!current() || review !== result || approve.disabled) return;
      void run(async () => {
        // The Host can consume the review before replying. Do not cancel it on close while approval is pending.
        review = null;
        let approved;
        try {
          approved = await call("approve", {
            reviewId, fingerprint: peerFingerprint, confirmed: peer.input.checked,
            ...bookmarkSelection?.approval(),
            ...(keepVersion.checked ? { keepVersion: true } : {}),
          });
        } catch (cause) {
          if (current()) {
            if (bookmarkSend && (cause?.message ?? cause) === staleReviewMessage) {
              requireFreshBookmarkSelection(bookmarkChooser, cause);
            }
            review = result;
          }
          throw cause;
        }
        if (!current()) return;
        preview.replaceChildren();
        if (approved.kind === "send") {
          preview.append(textField("Encrypted transfer code", approved.transfer, true)[0]);
        } else {
          await refresh();
          if (approved.kind === "receive") {
            await onRestore(result.profileId);
            status.textContent = t("Browser sync settings applied");
          } else if (approved.kind === "receiveBookmarks") {
            status.textContent = details.restoring ? t("Bookmark version restored") : hasChanges ? t("Selected bookmark changes applied") : t("Browser bookmarks added");
          } else {
            status.textContent = t(approved.kind === "pair" ? "Browser sync device paired" : "Browser sync device revoked");
          }
        }
      });
    }, true);
    const cancel = button("Cancel", () => void run(discard));
    const updateApproval = () => {
      approve.disabled = !peer.input.checked || Boolean(bookmarkSelection && !bookmarkSelection.approval()?.bookmarkIds.length);
    };
    updateApproval();
    peer.input.onchange = updateApproval;
    preview.append(node("h3", actionTitle), selected, information, peer.code);
    if (details.changes) preview.append(renderChanges(details.changes));
    if (details.kind === "receive") {
      if (details.restoring) {
        preview.append(node("p", "Restore only the settings shown here and save a new local version. Pairing will stay unchanged."));
      } else {
        const keep = node("label", "Save the received settings as a local version");
        keep.prepend(keepVersion);
        preview.append(keep, node("small", "Keep the last 10 settings versions until this pairing is revoked."));
      }
    }
    if (details.kind === "sendBookmarks") preview.append(createBookmarkSyncTree(details.tree).element);
    if (details.kind === "receiveBookmarks") {
      bookmarkSelection = createBookmarkSyncTree(details.tree, {
        selectable: true, restoring: details.restoring, selectionExclusions: details.selectionExclusions, linkChanges: details.linkChanges, onSelection: updateApproval,
      });
      preview.append(node("p", details.restoring
        ? "Select entries to restore and review any changes to your current bookmarks."
        : hasChanges
        ? "Select entries to add or restore. Review the arrows and choose a version for each conflict."
        : "Selected entries will be added to this window's bookmarks."), bookmarkSelection.element);
      if (details.restoring) {
        preview.append(node("p", "Restoring saves a new local version. Other bookmarks and pairing stay unchanged."));
      } else {
        const keep = node("label", "Save a local version of the selected bookmarks after applying");
        keep.prepend(keepVersion);
        preview.append(keep, node("small", "Keep up to 10 versions with parent folders, without URL queries or fragments. Revoking removes this history."));
      }
    }
    if (details.kind === "pair" && details.bookmarkScope) {
      preview.append(node("p", "This pairing can transfer bookmarks in this window."));
    }
    if (details.kind === "revoke") {
      preview.append(node("p", "Revoking also removes local settings and bookmark versions for this pairing."));
      preview.append(node("p", "This revokes the local pairing. If you still have the other device, revoke its pairing there too."));
    }
    const actions = node("div");
    actions.className = "ui-toolbar";
    actions.append(cancel, approve);
    preview.append(peer.text, actions);
    nextFocus = peer.input;
  }

  async function showBookmarkCatalog(chooser) {
    await discard();
    const { revision: expectedRevision, tree } = await call("bookmarkCatalog");
    const choose = createBookmarkSyncTree(tree, { selectable: true, onSelection: selected => {
      reviewBookmarks.disabled = !selected.length;
    } });
    const reviewBookmarks = button("Review bookmarks to send", () => void run(() => reviewOperation("previewBookmarkSend", {
      expectedRevision, bookmarkIds: choose.selection(),
    }, chooser)));
    reviewBookmarks.disabled = true;
    preview.append(node("p", "Web addresses are shared without query parameters or fragments."), choose.element,
      button("Cancel", () => void run(discard)), reviewBookmarks);
  }

  async function reviewRecovery() {
    await discard();
    const at = revision;
    const result = await call("previewRecovery");
    if (!dialog.open || at !== revision || result.profileId !== target.value) {
      await request({ kind: "cancel", reviewId: result.reviewId });
      return;
    }
    review = result;
    const consent = node("label", "I understand that all browser sync pairings on this device must be set up again.");
    const confirm = document.createElement("input");
    confirm.type = "checkbox";
    consent.prepend(confirm);
    const approve = button("Rebuild sync identity", () => void run(async () => {
      await call("approveRecovery", { reviewId: result.reviewId, confirmed: confirm.checked });
      await refresh();
      status.textContent = t("Browser sync identity rebuilt. Pair your devices again.");
    }), true);
    approve.disabled = true;
    confirm.onchange = () => { approve.disabled = !confirm.checked; };
    const actions = node("div");
    actions.className = "ui-toolbar";
    actions.append(button("Cancel", () => void run(discard)), approve);
    const affected = node("p", "Browser profiles with saved sync information");
    affected.append(document.createTextNode(` · ${result.affectedProfileCount}`));
    preview.append(node("h3", "Review browser sync recovery"),
      node("p", "This affects all browser profiles on this device. Older transfer codes cannot be recovered."),
      affected, node("p", "Your bookmarks, settings, tabs and website data are kept."), consent, actions);
    nextFocus = confirm;
  }

  async function refresh() {
    await discard();
    content.replaceChildren();
    const at = revision;
    const state = await call("state");
    if (!dialog.open || at !== revision) return;
    if (state.identityRecovery) {
      const reason = state.identityRecovery === "keyUnreadable"
        ? "Windows could not read this browser sync identity."
        : "Saved browser sync information has no local identity.";
      content.append(node("p", reason));
      if (state.canReviewRecovery) {
        content.append(button("Review sync recovery", () => void run(reviewRecovery)));
      } else {
        content.append(node("p", "Select this window's active browser profile to review recovery."));
      }
      return;
    }
    const own = node("p", "This device's fingerprint");
    const fingerprint = node("code");
    fingerprint.textContent = state.deviceFingerprint;
    const ownProfile = node("p", "This browser profile ID");
    const profileId = node("code");
    profileId.textContent = target.value;
    content.append(own, fingerprint, ownProfile, profileId, textField("Public pairing code", state.card, true)[0]);
    if (!state.peerFingerprint) {
      const [wrapper, card] = textField("Other device's public pairing code", "", false, 4096);
      content.append(node("p", "Approve the pairing in both browser profiles."), wrapper,
        button("Review pairing", () => void run(() => reviewOperation("previewPeer", { card: card.value.trim() }))));
      return;
    }
    const peer = node("p", "Paired device");
    const paired = node("code");
    paired.textContent = state.peerFingerprint;
    const scope = node("fieldset");
    scope.append(node("legend", "Settings to transfer"));
    const fields = Object.entries(labels).map(([field, label]) => {
      const wrapper = node("label", label);
      const control = document.createElement("input");
      control.type = "checkbox";
      control.value = field;
      wrapper.prepend(control);
      scope.append(wrapper);
      return control;
    });
    const send = button("Review settings to send", () => void run(() => reviewOperation("previewSend", {
      fields: fields.filter(input => input.checked).map(input => input.value),
    })));
    const [wrapper, transfer] = textField("Received encrypted transfer code", "", false, 132 * 1024);
    const receive = button("Review received settings", () => void run(
      () => reviewOperation("previewReceive", { transfer: transfer.value.trim() })));
    const revoke = button("Review revocation", () => void run(() => reviewOperation("previewRevoke")));
    function appendVersions(items, label, action, kind) {
      if (!items?.length) return;
      const history = node("label", label);
      const versions = node("select");
      versions.className = "ui-select";
      for (const { id, created, count } of items) {
        versions.add(new Option(`${new Date(created * 1000).toLocaleString()} · ${count} ${t("entries")}`, id));
      }
      versions.onchange = () => void run(discard);
      history.append(versions);
      content.append(history, button(action, () => void run(
        () => reviewOperation(kind, { snapshot: versions.value }))));
    }
    content.append(peer, paired, scope, send);
    appendVersions(state.settingHistory, "Local settings versions", "Preview settings version", "previewSettingHistory");
    if (state.bookmarkReady) {
      const chooseBookmarks = button("Choose bookmarks to send", () => void run(() => showBookmarkCatalog(chooseBookmarks)));
      content.append(chooseBookmarks);
      appendVersions(state.bookmarkHistory, "Local bookmark versions", "Preview bookmark version", "previewBookmarkHistory");
    } else if (state.bookmarkScope) {
      content.append(node("p", "Pair this browser profile in the window whose bookmarks you want to transfer"));
    }
    content.append(wrapper, receive, revoke);
  }

  target.onchange = () => { revision++; void run(refresh); };
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  dialog.onclose = () => {
    revision++;
    void discard().catch(() => {});
    dialog.remove();
    onClose();
  };
  dialog.append(heading, node("p", "Exchange pairing and transfer codes manually."), profileLabel,
    content, preview, status, error, close);
  document.body.append(dialog);
  dialog.showModal();
  void run(refresh);
  return dialog;
}
