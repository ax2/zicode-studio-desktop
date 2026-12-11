import { inspectInstalledShell } from "./verify-windows-installed-shell.mjs";

async function checkNormalUpdates(expectedVersion, expectedFolder, action, target) {
  try {
    const visible = (node) => Boolean(node?.getClientRects().length && !node.closest("[hidden], .hidden, .plugin-surface-hidden"));
    async function wait(read, name) {
      for (let attempt = 0; attempt < 120; attempt++) {
        const result = read();
        if (result) return result;
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      throw new Error(`Missing ${name}`);
    }
    const equalsPath = (path) => String(path).replaceAll("/", "\\").replace(/^\\\\\?\\/, "").toLowerCase();
    await wait(() => window.__TAURI__?.core?.invoke && document.querySelector('button[data-plugin-id="core.settings"]'), "trusted normal shell");
    if (await window.__TAURI__.core.invoke("desktop_entry_mode") !== "regular") throw new Error("Unexpected desktop entry mode");
    (await import("/i18n.js")).setLocale("en");
    const entry = document.querySelector('button[data-plugin-id="core.settings"]');
    if (!visible(entry) || entry.disabled) throw new Error("Settings entry is unavailable");
    if (document.body.dataset.activePlugin !== "core.settings") entry.click();
    await wait(() => document.body.dataset.activePlugin === "core.settings", "normal Settings activity selected");
    const findTab = () => [...document.querySelectorAll('button[data-settings-tab="updates"]')].find(visible);
    await wait(() => document.querySelector('button[data-settings-tab="updates"]'), "mounted Settings navigation");
    if (!findTab()) {
      const toggle = document.querySelector("#sidebar-toggle");
      if (visible(toggle) && !toggle.disabled) toggle.click();
    }
    const tab = await wait(findTab, "visible ordinary Software updates tab");
    tab.click();
    const section = await wait(() => [...document.querySelectorAll("#setting-updater-section")].find(visible), "normal Software updates section");
    const version = await wait(() => {
      const value = section.querySelector("#setting-app-version-value")?.textContent.trim().replace(/^v/, "");
      return value === expectedVersion && value;
    }, "expected Desktop version");
    if (action !== "check-result") {
      const folder = await wait(() => section.querySelector(".settings-update-directory")?.textContent.trim(), "actual configured folder");
      if (equalsPath(folder) !== equalsPath(expectedFolder)) throw new Error("The managed update directory belongs to a different profile");
    }
    const check = section.querySelector("#btn-check-updates");
    const mode = section.querySelector("#desktop-update-mode");
    if (!visible(check) || !visible(mode)) throw new Error("Update check or mode is unavailable");
    const result = { status: "passed", sourceVersion: version, normalSettingsRoute: true, managedFolderMatches: action !== "check-result", action };
    const updateStatus = () => section.querySelector("#setting-update-status")?.textContent.trim();
    const buttonText = () => check.textContent.trim();
    const requestedVersion = new RegExp(`(?:^|\\s)v?${target.replaceAll(".", "\\.")}(?:$|\\s)`);
    if (action === "open-folder") {
      const folderButton = [...section.querySelectorAll("button")].find((button) => visible(button) && button.textContent.trim() === "Open download folder");
      if (!folderButton || folderButton.disabled) throw new Error("Open download folder is unavailable");
      folderButton.click();
    } else if (action === "start-download") {
      if (mode.value !== "manual") {
        mode.value = "manual";
        mode.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(() => mode.value === "manual" && !mode.disabled, "saved manual update mode");
      }
      if (buttonText() === "Check now" || buttonText() === "Check for updates") {
        if (check.disabled) throw new Error("The normal update check is disabled");
        check.click();
      }
      await wait(() => !check.disabled && buttonText() === "Download update" && requestedVersion.test(updateStatus()),
        `production offered the exact v${target} target`);
      check.click();
      result.offeredExactTarget = true;
    } else if (action === "set-install-on-quit") {
      if (buttonText() !== "Install and exit" || check.disabled || !requestedVersion.test(updateStatus())) throw new Error("The expected production candidate is not verified yet");
      mode.value = "download";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(() => mode.value === "download" && !mode.disabled, "saved install-on-quit preference");
      let persistedMode;
      for (let attempt = 0; attempt < 30; attempt++) {
        persistedMode = await window.__TAURI__.core.invoke("desktop_update_preference", {});
        if (persistedMode === "download") break;
        await new Promise((resolve) => setTimeout(resolve, 125));
      }
      if (persistedMode !== "download") throw new Error(`Native reread of the update preference was ${persistedMode}`);
      result.optInVisible = true;
      result.nativeUpdateMode = persistedMode;
    } else if (action === "expect-verified" || action === "close-window" || action === "install") {
      await wait(() => !check.disabled && buttonText() === "Install and exit" && requestedVersion.test(updateStatus()), "fully verified matching update");
      result.verifiedStatusVisible = true;
      if (action === "close-window") {
        const close = [...document.querySelectorAll("button.window-control")].find((button) => button.getAttribute("aria-label") === "Close window");
        if (!visible(close) || close.disabled) throw new Error("The ordinary window close control is unavailable");
        close.click();
      } else if (action === "install") check.click();
    } else if (action === "check-instance-refusal") {
      // The production helper may take up to 45 seconds to acknowledge a request.
      for (let attempt = 0; check.disabled && attempt < 150; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 320));
      }
      result.observedButton = buttonText();
      result.observedUpdateStatus = updateStatus();
      result.specificInstanceReasonVisible = updateStatus()?.startsWith("Close other Studio instances and try again.");
      result.explicitRetryStillAvailable = !check.disabled && buttonText() === "Install and exit" &&
        (result.specificInstanceReasonVisible || updateStatus()?.startsWith("Could not start the installer. Try Install and exit again."));
    } else if (action === "check-result") {
      const status = await wait(() => [...document.querySelectorAll('[role="status"]')].map((node) => node.textContent.trim())
        .find((value) => (value.startsWith("Installed version ") || value.startsWith("已安装版本")) && requestedVersion.test(value)), "ordinary update result feedback");
      result.installedVersionFeedback = status;
    }
    return result;
  } catch (error) {
    return { error: error.message };
  }
}

const [debug, host, version, directory, action = "preflight", target = "0.8.18"] = process.argv.slice(2);
const actions = ["preflight", "open-folder", "start-download", "expect-verified", "close-window", "set-install-on-quit", "install", "check-result", "check-instance-refusal"];
if (!/^0\.8\.(?:17|18|19)$/.test(version) || !directory || !actions.includes(action) || !/^0\.8\.(?:18|19)$/.test(target)) {
  throw new Error("Expected the approved isolated update source and named action");
}
for (let attempt = 0; ; attempt++) {
  try {
    console.log(JSON.stringify(await inspectInstalledShell(debug, host, checkNormalUpdates, version, directory, action, target)));
    break;
  } catch (error) {
    if (!["preflight", "check-result"].includes(action) || attempt === 5 || error.message !== "Installed Studio shell evaluation failed") throw error;
    // The WebView target and app port are published before the original startup page finishes navigating.
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
