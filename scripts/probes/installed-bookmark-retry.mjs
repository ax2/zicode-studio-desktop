import { inspectInstalledShell } from "../verify-windows-installed-shell.mjs";
import { checkBookmarkRetry } from "./bookmark-approval-retry.mjs";

async function exercise(checkRetry, stage, peer, payload) {
  let step = stage;
  const check = (value) => {
    if (!value) throw Error("assertion");
  };
  const wait = async (fn) => {
    for (let i = 0; i < 200; i++) {
      const value = fn();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    throw Error("timeout");
  };
  try {
    const invoke = await wait(() => window.__TAURI__?.core?.invoke);
    const sync = (request) =>
      invoke("browser_control", { request: { kind: "profileSync", request } });
    const library = (request) => invoke("browser_bookmarks", { request });
    const read = () => library({ kind: "list" });
    const replace = (expectedRevision, entry) =>
      library({ kind: "save", expectedRevision, folders: [], bookmarks: [entry] });
    if (stage === "open") {
      step = "browser activity";
      const activity = await wait(() =>
        document.querySelector('button[data-plugin-id="com.zicode.browser"]:not(:disabled)'),
      );
      activity.click();
      await wait(() => document.querySelector(".browser-search-engine:not(:disabled)"));
    }
    step = stage + " profiles";
    const { currentProfileId: profileId } = await sync({ kind: "profiles" });
    check(profileId);
    const call = (kind, args = {}) => sync({ kind, profileId, ...args });
    if (stage === "open") {
      step = "empty workspace";
      const original = await read();
      check(!original.bookmarks.length && !original.folders.length);
      step = "new identity";
      const state = await call("state");
      check(!state.peerFingerprint && state.bookmarkScope && state.card && state.deviceFingerprint);
      return { card: state.card, fingerprint: state.deviceFingerprint };
    }
    const approve = async (review, extra = {}) => {
      check(review.peerFingerprint === peer.fingerprint && review.profileId === profileId);
      return call("approve", {
        reviewId: review.reviewId,
        fingerprint: peer.fingerprint,
        confirmed: true,
        ...extra,
      });
    };
    if (stage === "pair") {
      step = "pair";
      const pending = await call("previewPeer", { card: peer.card });
      check((await approve(pending)).kind === "pair");
      check((await call("state")).bookmarkReady);
      return { paired: true };
    }
    const id = "a1256000-0000-4000-a000-000000000001";
    const url = "https://bookmark.invalid/1256";
    if (stage === "send") {
      step = "seed sender";
      const original = await read();
      check(!original.bookmarks.length && !original.folders.length);
      await replace(original.revision, {
        id,
        title: "QA-1256-before",
        url,
        position: 0,
        folderId: null,
        shortcut: false,
      });
      step = "settings";
      const menu = document.querySelector(".browser-options");
      if (!menu.open) menu.querySelector("summary").click();
      const option = await wait(() =>
        menu.querySelector('button[data-i18n-text="Browser profile sync"]'),
      );
      option.click();
      await wait(() => document.querySelector("dialog.browser-profile-sync[open]"));
      const { t } = await import(new URL("/i18n.js", location.origin).href);
      let transfer;
      step = "sender approval";
      const proof = await checkRetry({
        t,
        read,
        replace,
        peerFingerprint: peer.fingerprint,
        receive(code, selected, title) {
          check(selected === id && title === "QA-1256-after");
          check(JSON.parse(code).header.sequence === 1);
          transfer = code;
        },
      });
      check(transfer && proof.staleRejected && proof.freshApproved && proof.sourceIntact);
      return { proof, transfer };
    }
    step = "receiver preview";
    check(stage === "receive" && !(await read()).bookmarks.length);
    const review = await call("previewReceive", { transfer: payload });
    const exact = (tree) =>
      tree.bookmarks.length === 1 &&
      tree.folders.length === 0 &&
      tree.bookmarks[0].id === id &&
      tree.bookmarks[0].title === "QA-1256-after" &&
      tree.bookmarks[0].url === url;
    check(review.preview.kind === "receiveBookmarks" && exact(review.preview.tree));
    step = "receiver commit";
    check((await approve(review, { bookmarkIds: [id] })).kind === "receiveBookmarks");
    check(exact(await read()));
    return { received: true };
  } catch (err) {
    const diagnostic = [
      "Missing isolated pairing",
      "Missing approval",
      "Missing fresh catalog",
      "Stale approval was not refused",
      "Stale confirmation retained",
      "Missing approved transfer",
      "Wrong review identity",
      "Unexpected source library",
      "Catalog change failed",
      "Source was modified",
      "Selection was reused",
      "Pairing not ready",
      "timeout",
      "assertion",
    ];
    return {
      error: step + " / " + (diagnostic.includes(err?.message) ? err.message : "operation failed"),
    };
  }
}

const [ad, ah, bd, bh] = process.argv.slice(2);
if (
  process.env.GITHUB_REF !== "refs/heads/test/1256-installed-bookmark-retry" ||
  process.env.STUDIO_RUNNER_ENVIRONMENT !== "github-hosted" ||
  process.env.GH_TOKEN ||
  process.env.GITHUB_TOKEN ||
  new Set([ad, ah, bd, bh]).size !== 4
)
  throw Error("Expected two isolated installed guests");
const probe =
  "(...args)=>(" + exercise.toString() + ")(" + checkBookmarkRetry.toString() + ",...args)";
const first = (...args) => inspectInstalledShell(ad, ah, probe, ...args);
const second = (...args) => inspectInstalledShell(bd, bh, probe, ...args);
const a = await first("open"),
  b = await second("open");
if (!a.fingerprint || !b.fingerprint || a.fingerprint === b.fingerprint)
  throw Error("Distinct identities required");
await first("pair", b);
await second("pair", a);
const { proof, transfer } = await first("send", b);
const result = await second("receive", a, transfer);
if (!result.received) throw Error("Missing receiver proof");
console.log(JSON.stringify({ ...proof, sequence: 1, receiverReadBack: true }));
