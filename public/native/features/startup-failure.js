import { t } from "../../i18n.js";
import { reportStartupPresentation } from "./startup-feedback.js";

function startupFailureCopy(code) {
  if (code === "interface_load_failed") {
    return {
      title: "ZiCode could not load the interface",
      message: "Part of the Studio interface failed to load.",
      guidance:
        "Retry first. To repair a development checkout, run bun run build:frontend. To repair an installed copy, reinstall Studio.",
    };
  }
  if (code === "device_pairing_required") {
    return {
      title: "This device is not paired",
      message: "This browser is not paired with your ZiCode desktop yet.",
      guidance:
        'On your computer, open the target conversation in ZiCode, click the mobile QR icon next to the title, then scan the QR with this device — or click "Open link" in that window to pair this browser directly. Each link works once and expires in 5 minutes.',
    };
  }
  if (code === "device_access_revoked") {
    return {
      title: "Access to this device was revoked",
      message: "ZiCode closed the remote connection and stopped reconnecting.",
      guidance:
        "Generate a new mobile link from the trusted desktop app if this device should reconnect.",
    };
  }
  if (code === "pairing_rejected" || code === "pairing_failed") {
    return {
      title: "The mobile link is no longer valid",
      message: "The pairing link expired, was already used, or could not be exchanged.",
      guidance: "Return to the trusted desktop app and generate a new mobile link.",
    };
  }
  if (code === "pairing_rate_limited") {
    return {
      title: "Too many pairing attempts",
      message: "ZiCode temporarily blocked pairing attempts from this device.",
      guidance:
        "Wait one minute, then generate a fresh mobile link from the trusted desktop app.",
    };
  }
  if (code === "desktop_offline") {
    return {
      title: "The desktop is offline",
      message: "ZiCode Studio Desktop is not reachable right now.",
      guidance:
        "Open ZiCode Studio Desktop on your computer, wait a few seconds, then retry.",
    };
  }
  return {
    title: "ZiCode could not start",
    message: "The local Host is unavailable or the session route could not be opened.",
    guidance: "Check that ZiCode Studio Desktop is running, then try again.",
  };
}

export function renderStartupFailure(
  error,
  { documentRef = globalThis.document, reload = () => globalThis.location?.reload() } = {},
) {
  const body = documentRef?.body;
  if (!body) return null;

  body.querySelector(":scope > [data-startup-failure]")?.remove();
  body.classList.add("startup-failed");
  for (const child of body.children) {
    child.hidden = true;
    child.setAttribute("inert", "");
    child.setAttribute("aria-hidden", "true");
  }

  const code = error?.code || "startup_failed";
  const copy = startupFailureCopy(code);
  const panel = documentRef.createElement("main");
  panel.className = "startup-failure";
  panel.dataset.startupFailure = code;
  panel.setAttribute("role", "alertdialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-labelledby", "startup-failure-title");
  panel.setAttribute("aria-live", "assertive");

  const card = documentRef.createElement("section");
  card.className = "startup-failure-card";
  const mark = documentRef.createElement("div");
  mark.className = "startup-failure-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = "!";
  const title = documentRef.createElement("h1");
  title.id = "startup-failure-title";
  title.textContent = t(copy.title);
  const message = documentRef.createElement("p");
  message.textContent = t(copy.message);
  const guidance = documentRef.createElement("p");
  guidance.className = "startup-failure-guidance";
  guidance.textContent = t(copy.guidance);

  const retry = documentRef.createElement("button");
  retry.type = "button";
  retry.className = "ui-button ui-button--primary";
  retry.textContent = t("Retry");
  retry.addEventListener("click", reload);
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    event.preventDefault();
    retry.focus();
  });

  card.append(mark, title, message, guidance, retry);
  panel.append(card);
  body.append(panel);
  retry.focus();
  reportStartupPresentation();
  return panel;
}
