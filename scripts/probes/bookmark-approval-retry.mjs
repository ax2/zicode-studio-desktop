// Run inside the isolated sender WebView, after opening Browser profile sync.
// Only the caller owns the paired synthetic receiver and its in-memory codes.
export async function checkBookmarkRetry({ t, peerFingerprint, read, replace, receive }) {
  const dialog = document.querySelector("dialog.browser-profile-sync[open]");
  const check = (ok, message) => {
    if (!ok) throw new Error(message);
  };
  check(dialog && /^[a-f0-9]{64}$/i.test(peerFingerprint), "Missing isolated pairing");
  const wait = async (find, message) => {
    const end = Date.now() + 10000;
    do {
      const value = find();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 40));
    } while (Date.now() < end);
    throw new Error(message);
  };
  const button = (label) =>
    [...dialog.querySelectorAll("button")].find((b) => b.textContent === t(label));
  const choose = await wait(() => button("Choose bookmarks to send"), "Pairing not ready");
  const approval = () => button("Approve bookmark transfer");
  const transfer = () =>
    [...dialog.querySelectorAll("label")]
      .find((label) => label.textContent === t("Encrypted transfer code"))
      ?.querySelector("textarea")?.value;
  const initial = await read();
  const item = initial.bookmarks[0];
  check(
    initial.folders.length === 0 &&
      initial.bookmarks.length === 1 &&
      item.title === "QA-1256-before" &&
      item.url === "https://bookmark.invalid/1256",
    "Unexpected source library",
  );

  async function review(title) {
    choose.click();
    const box = await wait(
      () =>
        [...dialog.querySelectorAll(".browser-bookmark-sync-tree label")]
          .find((label) => label.querySelector("span")?.textContent === title)
          ?.querySelector("input"),
      "Missing fresh catalog",
    );
    const next = button("Review bookmarks to send");
    check(!box.checked && !box.disabled && next?.disabled, "Selection was reused");
    box.click();
    next.click();
    const approve = await wait(approval, "Missing approval");
    const section = approve.closest("section");
    const confirm = section.querySelector('label input[type="checkbox"]');
    check(
      approve.disabled &&
        confirm &&
        !confirm.checked &&
        [...section.querySelectorAll("code")].some(
          (code) => code.textContent === peerFingerprint,
        ) &&
        section.querySelector(".browser-bookmark-sync-tree span")?.textContent === title,
      "Wrong review identity",
    );
    confirm.click();
    check(!approve.disabled, "Confirmation unavailable");
    return approve;
  }

  const stale = await review(item.title);
  const title = "QA-1256-after";
  const updated = await replace(initial.revision, { ...item, title });
  check(
    updated.revision > initial.revision &&
      updated.bookmarks.length === 1 &&
      updated.bookmarks[0].title === title &&
      updated.bookmarks[0].id === item.id,
    "Catalog change failed",
  );
  const unchanged = async () =>
    check(JSON.stringify(await read()) === JSON.stringify(updated), "Source was modified");
  stale.click();
  await wait(
    () =>
      dialog.querySelector('[role="alert"]')?.textContent ===
      t("Bookmarks changed. Open the bookmark chooser again."),
    "Stale approval was not refused",
  );
  check(
    !stale.isConnected &&
      !approval() &&
      !transfer() &&
      document.activeElement === choose &&
      !dialog.querySelector(".browser-bookmark-sync-tree"),
    "Stale confirmation retained",
  );
  await unchanged();
  const fresh = await review(title);
  check(fresh !== stale && !transfer(), "Unexpected transfer before approval");
  fresh.click();
  const code = await wait(transfer, "Missing approved transfer");
  await receive(code, item.id, title);
  await unchanged();
  return { staleRejected: true, sourceIntact: true, freshApproved: true };
}
