import assert from "node:assert/strict";
import { test } from "node:test";
import { planLinks } from "./project-issue-repos.mjs";

function issue(module, code) {
  return { state: "OPEN", body: "Original body\r\n#123", projectItems: { nodes: [
    { project: { id: "PVT_kwHOACEdzs4BrZGU" }, id: "item", module: { name: module }, code },
  ] } };
}

for (const [module, repo] of Object.entries({
  "博客":"blog", "浏览器":"browser", "邮箱":"mail", "笔记":"notes", "视觉资产":"visual-assets", "工具":"tools",
})) {
  test(`${module} links both repositories without changing the original text`, () => {
    const input = issue(module);
    const plan = planLinks(input, "app");
    assert.equal(plan.repo, repo === "tools" ? "zicode-tools" : `zicode-studio-${repo}`);
    assert.ok(plan.next.startsWith(`${input.body}\n\n`));
    assert.ok(plan.next.includes("https://github.com/ax2/" + plan.repo + "/tree/main/" +
      (repo === "browser" ? "public/native/browser" : "src")));
    assert.ok(plan.next.includes("zicode-studio-desktop/tree/main/src-tauri/src/"));
    const second = issue(module, { name: plan.repo });
    second.body = plan.next.replace(/\r?\n/g, "\r\n");
    assert.equal(planLinks(second, "app").next, null);
    assert.equal(planLinks(second, "app").setField, false);
    assert.throws(() => planLinks(second, "desktop"));
    assert.equal(planLinks(input, "desktop").repo, "zicode-studio-desktop");
  });
}

test("skip closed, archived, unrelated and conflicting issues", () => {
  assert.throws(() => planLinks({ ...issue("博客"), state: "CLOSED" }, "app"));
  assert.throws(() => planLinks(issue("平台"), "app"));
  assert.throws(() => planLinks(issue("工具", {name:"zicode-studio-tools"}), "app"));
  assert.throws(() => planLinks(issue("博客", {name:"zicode-studio-mail"}), "app"));
  const archived = issue("笔记");
  archived.projectItems.nodes[0].isArchived = true;
  assert.throws(() => planLinks(archived, "app"));
  assert.throws(() => planLinks({ ...issue("博客"), body: "<!-- studio-code-repos --> edited" }, "app"));
});
