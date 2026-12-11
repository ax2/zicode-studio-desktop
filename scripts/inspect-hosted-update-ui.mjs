import { inspectInstalledShell } from "./verify-windows-installed-shell.mjs";

async function checkNormalUpdates(expectedVersion, expectedFolder) {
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
    if (await window.__TAURI__?.core?.invoke("desktop_entry_mode") !== "regular") throw new Error("Unexpected desktop entry mode");
    (await import("/i18n.js")).setLocale("en");
    const entry = document.querySelector('button[data-plugin-id="core.settings"]');
    if (!visible(entry) || entry.disabled) throw new Error("Settings entry is unavailable");
    entry.click();
    const navigation = await wait(() => document.querySelector(".settings-nav"), "Settings navigation");
    if (!visible(navigation)) document.querySelector("#sidebar-toggle")?.click();
    const tab = await wait(() => [...navigation.querySelectorAll("button")].find((button) => visible(button) && button.textContent.trim() === "Software updates"), "Software updates tab");
    tab.click();
    const section = await wait(() => {
      const node = document.querySelector("#setting-updater-section");
      return visible(node) && node;
    }, "normal Software updates section");
    const version = await wait(() => {
      const value = section.querySelector("#setting-app-version-value")?.textContent.trim().replace(/^v/, "");
      return value === expectedVersion && value;
    }, "expected Desktop version");
    const folder = await wait(() => section.querySelector(".settings-update-directory")?.textContent.trim(), "actual configured folder");
    if (equalsPath(folder) !== equalsPath(expectedFolder)) throw new Error("The managed update directory belongs to a different profile");
    const check = section.querySelector("#btn-check-updates");
    if (!visible(check) || !visible(section.querySelector("#desktop-update-mode"))) throw new Error("Update check or mode is unavailable");
    return { status: "passed", sourceVersion: version, normalSettingsRoute: true, managedFolderMatches: true, checkedProductionRelease: false };
  } catch (error) {
    return { error: error.message };
  }
}

const [debug, host, version, directory] = process.argv.slice(2);
if (!/^0\.8\.(?:17|18|19)$/.test(version) || !directory) throw new Error("Expected the approved isolated update source");
console.log(JSON.stringify(await inspectInstalledShell(debug, host, checkNormalUpdates, version, directory)));
