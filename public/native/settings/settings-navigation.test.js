import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("only turns the standalone settings navigation into a strip at the 920px breakpoint", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(
    join(process.cwd(), "public/native/settings/settings-panel.css"),
    "utf8",
  );
  const root = document.createElement("div");
  root.innerHTML = `
    <div class="settings-panel"><nav class="settings-nav"><button class="settings-nav-item"></button></nav></div>
    <div data-settings-root="nav"><nav class="settings-nav"><button class="settings-nav-item"></button></nav></div>`;
  document.head.append(style);
  document.body.append(root);
  try {
    // jsdom does not evaluate media queries. Activate this breakpoint for both real selectors.
    const breakpoint = Array.from(style.sheet.cssRules).find(
      (rule) => rule.media?.mediaText === "(max-width: 920px)",
    );
    style.textContent += Array.from(breakpoint.cssRules, (rule) => rule.cssText).join("\n");
    const [standalone, sidebar] = root.querySelectorAll("nav");
    expect(getComputedStyle(standalone).flexDirection).toBe("row");
    expect(getComputedStyle(standalone).overflowX).toBe("auto");
    expect(getComputedStyle(standalone.firstElementChild).whiteSpace).toBe("nowrap");
    expect(getComputedStyle(sidebar).flexDirection).toBe("column");
    expect(getComputedStyle(sidebar).overflowX).not.toBe("auto");
    expect(getComputedStyle(sidebar.firstElementChild).whiteSpace).not.toBe("nowrap");
  } finally {
    root.remove();
    style.remove();
  }
});
