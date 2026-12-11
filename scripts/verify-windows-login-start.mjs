import { inspectInstalledShell } from './verify-windows-installed-shell.mjs';

async function inspectLoginControl(phase) {
  const visible = (element) => element?.getClientRects().length &&
    !element.closest('[hidden], .hidden, .plugin-surface-hidden');
  const waitFor = async (predicate, label) => {
    for (let attempt = 0; attempt < 180; attempt++) {
      const result = predicate();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Installed login acceptance could not find ${label}`);
  };
  const toggle = () => document.querySelector('#desktop-login-start-toggle');
  if (!visible(toggle())) {
    const settings = await waitFor(() => {
      const button = document.querySelector('button[data-plugin-id="core.settings"]');
      return visible(button) && !button.disabled && button;
    }, 'normal Settings navigation');
    settings.click();
  }
  const state = (checked) => waitFor(() => {
    const button = toggle();
    return visible(button) && !button.disabled &&
      button.getAttribute('aria-checked') === String(checked) && button;
  }, `usable ${checked ? 'enabled' : 'disabled'} login switch`);
  if (phase === 'enable') {
    (await state(false)).click();
    await state(true);
  } else if (phase === 'close') {
    await state(true);
    const close = await waitFor(() => {
      const button = document.querySelector('button[data-window-action="close"]');
      return visible(button) && !button.disabled && button;
    }, 'normal window close control');
    // Report the click request before the app hides its WebView.
    setTimeout(() => close.click(), 150);
  } else if (phase === 'disable') {
    (await state(true)).click();
    await state(false);
  } else {
    throw new Error('Unknown installed login acceptance phase');
  }
  return { phase };
}

const [, , phase, debuggerUrl, hostUrl] = process.argv;
const result = await inspectInstalledShell(debuggerUrl, hostUrl, inspectLoginControl, phase);
console.log(JSON.stringify(result));
