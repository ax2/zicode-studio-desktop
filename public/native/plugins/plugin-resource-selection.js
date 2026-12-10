import { t } from "../../i18n.js";
import { uploadConfirmedResource } from "./plugin-resource-upload.js";
import { confirmProjectResource, prepareNativeDigestSelection as prepareNativeFileSelection, prepareProjectResource } from "./project-file-resource.js";
import { createProjectFileStatus } from "./project-file-status.js";
import { createSavedOutputPicker } from "./saved-output-picker.js";

export function createPluginResourceSelection({
  container,
  plugin,
  target,
  gateway,
  isCurrent,
  onResource,
  catalogRevision,
  includePreviewSource,
  showConfirmedSource = false,
  chooseJsonOriginal = false,
  maxBytes = 32 * 1024 * 1024,
}) {
  const panel = document.createElement("section");
  panel.className = "plugin-resource-selection";
  panel.setAttribute("aria-label", t("Studio resource selection"));
  let revision = 0;
  let active = true;
  let uploading = false;
  let selected = null;
  function selectedFileStatus(file) {
    const fields = { name: file.name, bytes: String(file.size), plugin: `${plugin.name} ${plugin.version}` };
    return t("Selected: {name} · {bytes} bytes · plugin {plugin}")
      .replace(/\{(name|bytes|plugin)\}/g, (_, key) => fields[key]);
  }
  const allowedSize = file => Number.isSafeInteger(file?.size) && file.size >= 0 && file.size <= maxBytes;
  const limitText = () => t("Choose a file up to {limit} MiB and a receiving tool.").replace("{limit}", String(maxBytes / (1024 * 1024)));
  let granted = null;
  let pendingGrant = null;
  let entryPath = null;
  let entryRequest = 0;
  const label = document.createElement("strong");
  label.textContent = t("Studio · Share a file with this plugin");
  const input = document.createElement("input");
  input.type = "file";
  input.className = "ui-input";
  input.setAttribute("aria-label", t("Choose a file for the plugin"));
  const capability = document.createElement("select");
  capability.className = "ui-select";
  capability.setAttribute("aria-label", t("Receiving tool"));
  for (const item of plugin.capabilities ?? []) {
    if (typeof item.id !== "string") continue;
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.title || item.id;
    capability.append(option);
  }
  const description = document.createElement("p");
  description.textContent = t(
    "Only this plugin and tool can read the confirmed snapshot. Nothing is saved or sent to AI.",
  );
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.className = "ui-button ui-button--primary";
  confirm.textContent = t("Confirm file sharing");
  confirm.disabled = true;
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ui-button ui-button--secondary";
  const projectChoice = gateway.projectFiles ? document.createElement("button") : null;
  const native = chooseJsonOriginal ? gateway.jsonOriginal : null;
  const nativeChoice = native ? document.createElement("button") : null;
  const nativeApi = native ? {
    choose: owner => native.choose(target.workspaceId, owner),
    commit: (owner, id) => native.commit(target.workspaceId, owner, id),
    cancel: (owner, id) => native.cancel(target.workspaceId, owner, id),
  } : null;
  const apiFor = preview => preview.native ? nativeApi : gateway.projectFiles;
  function refreshOpenedFile() {
    if (!projectChoice || typeof gateway.projectFiles?.entry !== "function") return;
    const request = ++entryRequest;
    void gateway.projectFiles.entry(target.workspaceId).then(path => {
      if (!active || !isCurrent() || request !== entryRequest) return;
      entryPath = typeof path === "string" && path ? path : null;
      projectChoice.textContent = entryPath
        ? t("Use opened file: {name}").replace("{name}", () => entryPath)
        : t("Choose from Studio files");
    }).catch(() => {});
  }
  const fileStatus = createProjectFileStatus({ api: gateway.projectFiles, isCurrent: () => active && isCurrent() });
  if (projectChoice) {
    projectChoice.type = "button";
    projectChoice.className = "ui-button ui-button--secondary";
    projectChoice.textContent = t("Choose from Studio files");
    refreshOpenedFile();
    window.addEventListener("zicode:entry-changed", refreshOpenedFile);
    projectChoice.addEventListener("click", () => void chooseFile(false));
  }
  if (nativeChoice) {
    nativeChoice.type = "button";
    nativeChoice.className = "ui-button ui-button--secondary";
    nativeChoice.textContent = t("Choose original JSON file…");
    nativeChoice.addEventListener("click", () => void chooseFile(true));
  }
  function setInputBusy(value) {
    input.disabled = capability.disabled = value;
    if (projectChoice) projectChoice.disabled = value;
    if (nativeChoice) nativeChoice.disabled = value;
    saved?.setDisabled(value);
  }
  async function chooseFile(useNative) {
    if (uploading || !active || !isCurrent()) return;
    clear();
    uploading = true;
    const token = ++revision;
    const valid = () => active && token === revision && isCurrent();
    const owner = { runtimeId: target.instanceId, sessionId: target.sessionId, pluginId: plugin.id, capabilityId: capability.value };
    setInputBusy(true);
    panel.setAttribute("aria-busy", "true");
    status.textContent = t(useNative ? "Choose an original JSON file. It will only be shared after confirmation." : "Choose a Studio file. It will only be shared after confirmation.");
    try {
      const preview = useNative
        ? (await prepareNativeFileSelection({ api: nativeApi, owner, isCurrent: valid, minResources: 1, maxResources: 1 }))?.[0]
        : await prepareProjectResource({ api: gateway.projectFiles, workspaceId: target.workspaceId, owner, isCurrent: valid, relativePath: entryPath });
      if (!preview) {
        if (useNative && valid()) status.textContent = "";
        return;
      }
      if (!valid()) { void apiFor(preview).cancel(preview.owner, preview.grantId).catch(() => {}); return; }
      pendingGrant = preview;
      selected = { name: preview.name ?? preview.relativePath, size: preview.byteLength, filePreview: preview };
      status.textContent = !allowedSize(selected) ? limitText() : selectedFileStatus(selected);
    } catch {
      if (valid()) status.textContent = t(useNative ? "Could not select the original JSON file. Choose the file again." : "Could not select this file. Choose a Studio file again.");
    } finally {
      uploading = false;
      if (active && isCurrent()) {
        panel.removeAttribute("aria-busy");
        setInputBusy(false);
        confirm.disabled = !allowedSize(selected) || !capability.value;
      }
    }
  }
  function cancelPendingGrant() {
    const preview = pendingGrant;
    pendingGrant = null;
    return preview ? apiFor(preview).cancel(preview.owner, preview.grantId).catch(() => {}) : Promise.resolve();
  }
  cancel.textContent = t("Cancel file sharing");
  const saved = createSavedOutputPicker({ container: panel, gateway: gateway.savedOutputs, target, isCurrent,
    onSelect: file => {
      if (uploading || !active || !isCurrent()) return;
      fileStatus.clear();
      cancelPendingGrant();
      revision++; release(); selected = file; input.value = "";
      confirm.disabled = !allowedSize(file) || !capability.value;
      status.textContent = file && !allowedSize(file) ? limitText() : file ? selectedFileStatus(file) : "";
    },
  });
  function release() {
    if (!granted) return;
    const access = granted;
    granted = null;
    onResource(null);
    void gateway.revokeResource(access).catch(() => {
      if (active && isCurrent())
        status.textContent = t(
          "Release was not confirmed. The resource will expire automatically.",
        );
    });
  }
  function clear() {
    const cancellation = cancelPendingGrant();
    fileStatus.clear();
    revision += 1;
    saved?.clear();
    selected = null;
    input.value = "";
    input.disabled = uploading;
    capability.disabled = uploading;
    confirm.disabled = true;
    panel.removeAttribute("aria-busy");
    release();
    return cancellation;
  }
  function selectLocalFile(file) {
    if (uploading || !active || !isCurrent()) return;
    fileStatus.clear();
    cancelPendingGrant();
    revision += 1;
    saved?.clear();
    release();
    selected = file;
    const allowed = allowedSize(selected) && capability.value;
    confirm.disabled = !allowed;
    status.textContent = !selected
      ? ""
      : allowed
        ? selectedFileStatus(selected)
        : limitText();
    const token = revision;
    return () => {
      if (active && token === revision) {
        clear();
        status.textContent = "";
      }
    };
  }
  input.addEventListener("change", () => selectLocalFile(input.files?.[0] ?? null));
  capability.addEventListener("change", () => {
    fileStatus.clear();
    if (selected?.filePreview) selected = null;
    cancelPendingGrant();
    revision += 1;
    release();
    confirm.disabled =
      uploading || !allowedSize(selected) || !capability.value;
  });
  cancel.addEventListener("click", () => {
    const preview = pendingGrant;
    const cancellation = clear(), token = revision;
    if (preview && !preview.native) void cancellation.then(() => {
      if (active && token === revision && isCurrent()) void fileStatus.check(preview);
    });
    status.textContent = uploading ? t("File sharing canceled. Waiting for preparation to finish.") : t("File sharing canceled.");
    input.focus();
  });
  confirm.addEventListener("click", async () => {
    if (!selected || !isCurrent() || confirm.disabled || uploading) return;
    uploading = true;
    const token = ++revision;
    const valid = () => active && token === revision && isCurrent();
    const owner = {
      runtimeId: target.instanceId,
      sessionId: target.sessionId,
      pluginId: plugin.id,
      capabilityId: capability.value,
    };
    confirm.disabled = true;
    setInputBusy(true);
    panel.setAttribute("aria-busy", "true");
    status.textContent = t("Preparing the confirmed file…");
    const preview = selected.filePreview;
    const sourceName = selected.name;
    let checkAfterFailure = false;
    try {
      // Retain the grant while commit is in flight so Cancel/destroy can request
      // cooperative Host read cancellation. Late successful resources are revoked.
      const result = preview ? await confirmProjectResource({ api: apiFor(preview), preview, gateway, isCurrent: valid }) : await uploadConfirmedResource({
        file: selected,
        owner,
        gateway,
        catalogRevision,
        isCurrent: valid,
        onProgress: (bytes, total) => {
          if (valid())
            status.textContent = t("Sharing {bytes} of {total} bytes…")
              .replace("{bytes}", bytes)
              .replace("{total}", total);
        },
      });
      if (pendingGrant === preview) pendingGrant = null;
      if (!valid()) {
        void gateway.revokeResource(result.access).catch(() => {});
        return;
      }
      granted = result.access;
      if (includePreviewSource && !preview) onResource(result.reference, { mimeType: selected.type, byteLength: selected.size });
      else onResource(result.reference);
      status.textContent = showConfirmedSource && sourceName
        ? t("Confirmed source file: {name}").replace("{name}", () => sourceName)
        : t("Confirmed file shared. You can revoke it with Cancel.");
    } catch {
      if (valid()) {
        checkAfterFailure = Boolean(preview && !preview.native);
        if (preview?.native) selected = null;
        if (!preview && input.value) {
          // Reselecting the same file only fires change after the failed pick is cleared.
          input.value = "";
          selected = null;
        }
        status.textContent = t(checkAfterFailure ? "File sharing response was not confirmed. Check preparation status before selecting again." : "File sharing failed. Select the file again to retry.");
      }
    } finally {
      const cancellation = cancelPendingGrant();
      if (checkAfterFailure) void cancellation.then(() => { if (valid()) void fileStatus.check(preview); });
      if (!valid() && !preview?.native) fileStatus.refresh(preview);
      uploading = false;
      if (active && isCurrent()) {
        if (!valid()) status.textContent = t("File sharing canceled.");
        panel.removeAttribute("aria-busy");
        setInputBusy(false);
      }
    }
  });
  panel.prepend(label, description, input, capability);
  if (showConfirmedSource && capability.options.length === 1) capability.hidden = true;
  if (projectChoice) capability.after(projectChoice);
  if (nativeChoice) capability.after(nativeChoice);
  panel.append(confirm, cancel, status);
  panel.append(fileStatus.element);
  container.prepend(panel);
  return {
    offerLocalFiles: files => files.length === 1 ? selectLocalFile(files[0]) : undefined,
    destroy() {
      active = false;
      window.removeEventListener("zicode:entry-changed", refreshOpenedFile);
      entryRequest++;
      clear();
      saved?.destroy();
      fileStatus.destroy();
      panel.remove();
    },
  };
}
