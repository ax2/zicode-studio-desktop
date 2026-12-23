// Use the real Studio UI in the disposable runner. A PID-scoped helper chooses the fixture directory.
async function installStep(step, pluginId) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = element => element?.getClientRects().length && !element.closest("[hidden],.hidden,.plugin-surface-hidden");
  const button = (scope, labels) => [...document.querySelectorAll(scope + " button:enabled:not([aria-disabled=true])")]
    .find(el => visible(el) && labels.includes(el.innerText.trim()));
  async function wait(fn, label) {
    for (let i = 0; i < 230; i++) {
      const value = fn();
      if (value) return value;
      await sleep(100);
    }
    throw Error("Missing installation step " + label);
  }
  const preview = ".plugin-manager-preview";
  const pick = (scope, ...labels) => wait(() => button(scope, labels), labels[0]);
  if (step === "review") {
    (await pick(".tool-center-header", "Manage plugins", "管理插件")).click();
    (await pick(".plugin-manager-actions", "Install local plugin", "安装本地插件")).click();
    await pick(preview, "Install reviewed plugin", "安装已核对插件");
    const box = [...document.querySelectorAll(preview)].find(el => visible(el) && el.querySelector("code")?.textContent === pluginId);
    if (!box || !/No permissions requested|未请求权限/.test(box.innerText)) throw Error("Unexpected local plugin or permissions");
    box.scrollIntoView({ block: "center" });
    return { pluginId, checked: "no permissions" };
  }
  if (step === "enable") {
    const install = await pick(preview, "Install reviewed plugin", "安装已核对插件");
    const box = install.closest(preview);
    if (box.querySelector("code")?.textContent !== pluginId || !/No permissions requested|未请求权限/.test(box.innerText)) throw Error("Review changed");
    install.click();
    const enable = await pick(preview, "Enable plugin", "启用插件");
    const card = enable.closest(preview);
    if (card.querySelector("input[type=checkbox]") || !/No permissions requested|未请求权限/.test(card.innerText)) throw Error("Unexpected grants");
    enable.click();
    const open = await pick(preview, "Open Tool Center", "打开工具中心");
    open.scrollIntoView({ block: "center" });
    return true;
  }
  if (step !== "directory") throw Error("Unknown install step");
  (await pick(preview, "Open Tool Center", "打开工具中心")).click();
  await wait(() => document.body.dataset.activePlugin === "core.tools" &&
    visible(document.querySelector(".manual-tool-directory-list .tool-center-grid[aria-busy=false]")), "tool directory");
  return true;
}

export async function installLocal({ evaluate, capture }, pluginId) {
  if (process.env.STUDIO_RUNNER_ENVIRONMENT !== "github-hosted" || process.env.GITHUB_REPOSITORY !== "ax2/zicode-studio-desktop") {
    throw Error("Disposable Studio acceptance only");
  }
  const review = await evaluate(installStep, "review", pluginId);
  await capture("review");
  await evaluate(installStep, "enable", pluginId);
  await capture("enabled");
  await evaluate(installStep, "directory", pluginId);
  return review;
}
