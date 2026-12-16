import { t } from "../../i18n.js";

export function showSessionTransfer({ state, request, restored, onClose }) {
  const make = (tag, text) => {
    const el = document.createElement(tag);
    if (text) el.textContent = t(text);
    return el;
  };
  const dialog = make("dialog");
  dialog.className = "browser-tab-search-dialog browser-profile-backup ui-panel";
  dialog.setAttribute("aria-label", t("Exchange saved tabs"));
  const heading = make("h2", "Exchange saved tabs");
  const list = make("fieldset");
  list.append(make("legend", "Tabs to export"));
  const choices = [];
  const groupButtons = new Map();
  const selection = make("div");
  function btn(text, handler) {
    const b = make("button", text);
    b.type = "button";
    b.className = "ui-button";
    b.onclick = handler;
    return b;
  }
  selection.append(
    btn("Select this window", () =>
      choices.forEach(({ input }) => {
        input.checked = true;
      }),
    ),
  );
  for (const tab of state.session.tabs) {
    if (!tab.url.startsWith("https://") && !tab.url.startsWith("http://")) continue;
    if (tab.group && !groupButtons.has(tab.group.id)) {
      const b = btn("", () =>
        choices.forEach((c) => {
          c.input.checked = c.tab.group?.id === tab.group.id;
        }),
      );
      b.textContent = tab.group.name;
      groupButtons.set(tab.group.id, b);
      selection.append(b);
    }
    const label = make("label");
    const input = make("input");
    input.type = "checkbox";
    label.append(input, document.createTextNode(tab.title || tab.url.split(/[?#]/)[0]));
    list.append(label);
    choices.push({ tab, input });
  }
  const status = make("p");
  status.setAttribute("role", "status");
  const preview = make("section");
  let review = null,
    busy = false;
  const profile = make("p");
  profile.textContent = `${t("Target browser profile")} · ${state.profileName || state.profileId}`;
  const fieldset = make("fieldset");
  async function run(work) {
    if (busy) return;
    busy = true;
    fieldset.disabled = true;
    status.textContent = "";
    try {
      await work();
    } catch (e) {
      status.textContent = t(String(e?.message ?? e));
    } finally {
      busy = false;
      fieldset.disabled = false;
    }
  }
  async function discard() {
    const old = review;
    review = null;
    preview.replaceChildren();
    if (old) await request({ kind: "cancel", reviewId: old.reviewId });
  }
  const save = btn("Save selected tabs", () =>
    run(async () => {
      const ids = choices.filter((c) => c.input.checked).map((c) => c.tab.id);
      if (!ids.length) throw Error("Select tabs to export");
      const result = await request({
        kind: "export",
        profile: state.profileId,
        revision: state.session.revision,
        ids,
      });
      if (result) status.textContent = `${t("Tabs saved")} · ${result.saved} / ${ids.length}`;
    }),
  );
  const choose = btn("Review session file", () =>
    run(async () => {
      await discard();
      const result = await request({ kind: "preview" });
      if (!result) return;
      if (!dialog.open) {
        await request({ kind: "cancel", reviewId: result.reviewId });
        return;
      }
      profile.textContent = `${t("Target browser profile")} · ${result.profile}`;
      review = result;
      const urls = make("ol");
      for (const tab of review.tabs) {
        const li = make("li");
        li.textContent = tab.url;
        urls.append(li);
      }
      const hint = make("p");
      hint.textContent = `${t("Skipped unsupported or credential-bearing links")} · ${review.skipped}`;
      const apply = btn("Add tabs to this profile", () =>
        run(async () => {
          const added = review.tabs;
          const session = await request({
            kind: "apply",
            confirmed: true,
            reviewId: review.reviewId,
          });
          review = null;
          restored(session, added);
          dialog.close();
        }),
      );
      apply.disabled = !review.tabs.length;
      preview.append(profile, urls, hint, apply);
    }),
  );
  fieldset.append(
    list,
    selection,
    save,
    choose,
    preview,
    btn("Close", () => dialog.close()),
  );
  dialog.append(
    heading,
    make("p", "Only web addresses and groups are saved. Query strings and fragments are removed."),
    fieldset,
    status,
  );
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  dialog.onclose = () => {
    void discard().catch(() => {});
    dialog.remove();
    onClose();
  };
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
