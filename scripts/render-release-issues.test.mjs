import assert from "node:assert/strict";
import test from "node:test";
import { assertPublicationMilestone, render } from "./render-release-issues.mjs";

const plan = { milestones: ["v1.1.0"], extraCompleted: [6], known: [8], exclude: { 2: "Provider-only fix" } };
const issue = (number, overrides = {}) => ({
  number, title: "Item " + number, milestone: { title: "v1.1.0" },
  state: "closed", state_reason: "completed", ...overrides,
});

test("publication allows only the release tracker to stay open in the exact version", () => {
  const release = issue(1, { state: "open", labels: [{ name: "type:release" }] });
  const unrelated = [
    issue(2),
    issue(3, { state: "open", pull_request: {} }),
    issue(4, { state: "open", milestone: { title: "v1.1.1" } }),
    issue(5, { state: "open", milestone: { title: "v0.0.0" } }),
    issue(6, { state: "open", milestone: null }),
  ];
  assert.doesNotThrow(() => assertPublicationMilestone("v1.1.0", unrelated));
  assert.doesNotThrow(() => assertPublicationMilestone("v1.1.0", [release, ...unrelated]));
});

test("publication reports pending issues and rejects duplicate open trackers", () => {
  const release = number => issue(number, { state: "open", labels: [{ name: "type:release" }] });
  const pending = [issue(9, { state: "open" }), release(1), issue(8, { state: "open" })];
  assert.throws(() => assertPublicationMilestone("v1.1.0", pending), /v1\.1\.0: open milestone issues #8, #9\./);
  assert.throws(() => assertPublicationMilestone("v1.1.0", [release(1), release(2)]), /open milestone issues #1, #2\./);
});

test("release notes preserve original text and separate actual delivery from limitations", () => {
  const rows = [
    issue(1), issue(2), issue(3, { pull_request: {} }), issue(4, { state_reason: "not_planned" }),
    issue(5, { milestone: { title: "v1.0.0" } }), issue(6, { milestone: { title: "v1.0.0" } }),
    issue(7, { state: "open", milestone: { title: "v0.0.0" } }), issue(8, { state: "open" }),
  ];
  const result = render("# Changes\n\nKeep me.", plan, rows.reverse());
  assert.ok(result.startsWith("# Changes\n\nKeep me.\n\n## 已完成 Issue"));
  const [done, known] = result.split("## 已知问题");
  assert.deepEqual([...done.matchAll(/\[#(\d+)\]/g)].map(m => m[1]), ["1", "6"]);
  assert.deepEqual([...known.matchAll(/\[#(\d+)\]/g)].map(m => m[1]), ["7", "8"]);
  assert.throws(() => render("", plan, rows.map(i => i.number === 8 ? issue(8) : i)), /stale known issue/);
});

test("empty versions keep both sections", () => {
  const result = render("Notes", { milestones: ["v1.0.0"], extraCompleted: [], known: [], exclude: {} }, []);
  assert.match(result, /## 已完成 Issue\n\n本次无。/);
  assert.match(result, /## 已知问题\n\n本次未登记已知问题。/);
});

test("the release page supplies its own title", () => {
  const tag = "v1.1.0";
  const heading = "# ZiCode Studio Desktop " + tag;
  const output = notes => render(notes, { ...plan, extraCompleted: [], known: [], exclude: {} }, [], tag);
  for (const newline of ["\n", "\r\n"]) {
    assert.equal(output([heading, "", "## 浏览器", "更新"].join(newline)), output("## 浏览器"+newline+"更新"));
  }
  assert.equal(output(heading), output(""));
  for (const text of ["# 新功能", "# ZiCode Studio Desktop v1.0.0", "介绍\n\n"+heading]) {
    assert.ok(output(text).startsWith(text+"\n\n"));
  }
});

test("keeps a frozen limitation when a later numbered release closes its issue", () => {
  const tag = "v1.9.0";
  const current = { milestones: [tag], extraCompleted: [], known: [8], exclude: {},
    knownNotes: { 8: "Still present in these installer bytes." } };
  const before = issue(8, { state: "open", milestone: { title: "v1.9.0" } });
  const later = issue(8, { milestone: { title: "v1.10.0" } });
  const expected = render("Original.", current, [before], tag);
  assert.equal(render("Original.", current, [later], tag), expected);
  assert.match(expected, /## 已知问题\n\n- \[#8\].*Still present in these installer bytes/);
});

test("still requires review when proof does not establish a fix in a later version", () => {
  const tag = "v1.9.0";
  const current = { milestones: [tag], extraCompleted: [], known: [8], exclude: {},
    knownNotes: { 8: "Pinned limitation." } };
  const later = issue(8, { milestone: { title: "v1.10.0" } });
  for (const [candidate, rows] of [
    [current, [issue(8, { milestone: { title: tag } })]],
    [current, [issue(8, { milestone: { title: "v1.8.9" } })]],
    [current, [issue(8, { milestone: { title: "v0.0.0" } })]],
    [current, [{ ...later, milestone: null }]],
    [current, [{ ...later, state_reason: "not_planned" }]],
    [current, []],
    [{ ...current, knownNotes: { 8: " " } }, [later]],
    [{ ...current, extraCompleted: [8] }, [later]],
    [{ ...current, milestones: [tag, "v1.10.0"] }, [later]],
  ]) assert.throws(() => render("Original.", candidate, rows, tag), /stale known issue/);
});

const projectedPlan = { milestones: ["v0.8.19"], extraCompleted: [], known: [], exclude: {} };
const item = (n, options = {}) => issue(n, { milestone: { title: "v0.8.19" }, ...options });

test("publication requires eleven actual deliveries and shows an incomplete preview", () => {
  const ten = Array.from({ length: 10 }, (_, index) => item(index + 1));
  const tracker = item(12, { state: "open", labels: [{ name: "type:release" }] });
  const preview = render("Notes", projectedPlan, [...ten, tracker], "v0.8.19");
  assert.equal(preview.match(/^- \[#\d+\]/gm).length, 10);
  assert.throws(() => render("Notes", projectedPlan, [...ten, tracker], "v0.8.19", { publish: true }),
    /10 of 11 completed deliveries, 1 missing\. Counted: #1, #2, #3, #4, #5, #6, #7, #8, #9, #10\./);
  const complete = [...ten, item(11), tracker];
  assert.equal(render("Notes", projectedPlan, complete, "v0.8.19", { publish: true }),
    render("Notes", projectedPlan, complete, "v0.8.19"));
});

test("merged scopes and advances count once, excluding shipped and administrative issues", () => {
  const repo = "https://github.com/ax2/zicode-studio-desktop/issues/";
  const past = (tag, number, overrides = {}) => ({
    tag_name: tag, draft: false, published_at: "2026-12-10",
    body: `## 已完成 Issue\n\n- [#${number}](${repo}${number}) Test\n`, ...overrides,
  });
  const releases = [past("v0.8.17", 32), past("v0.8.19", 3), past("v0.8.22", 7, { draft: true }),
    past("v0.8.20", 2, { published_at: "2026-12-12" })];
  const earlierPlan = { title: "v0.8.20" };
  const plan = { ...projectedPlan, milestones: ["v0.8.19", "v0.8.20"], extraCompleted: [5, 9, 9],
    known: [36], exclude: { 33: "Candidate did not include this change" } };
  const rows = [...Array.from({ length: 11 }, (_, i) => item(i + 1)),
    item(5), item(9, { milestone: { title: "v0.8.22" } }), item(10, { milestone: earlierPlan }),
    item(30, { labels: [{ name: "type:epic" }] }), item(31, { labels: [{ name: "type:release" }] }),
    item(32), item(33), item(34, { labels: [{ name: "Duplicate" }] }),
    item(35, { state_reason: "not_planned" }), item(36, { state: "open", milestone: { title: "v0.8.22" } }),
    item(37, { pull_request: {} })];
  const out = render("Notes", plan, rows, "v0.8.19", { publish: true, releases });
  const [done, known] = out.split("## 已知问题");
  assert.deepEqual([...done.matchAll(/^- \[#(\d+)\]/gm)].map(match => Number(match[1])),
    Array.from({ length: 11 }, (_, index) => index + 1));
  assert.match(known, /\[#36\]/);
  assert.throws(() => render("Notes", plan, rows.filter(row => row.number !== 11), "v0.8.19", { publish: true, releases }),
    /10 of 11 completed deliveries/);
});

test("the v0.8.18 exception preserves history while later numbered releases enforce the minimum", () => {
  const plan = { ...projectedPlan, milestones: ["v0.8.18"] };
  assert.doesNotThrow(() => render("Notes", plan, [], "v0.8.18", { publish: true }));
  for (const tag of ["v0.8.20", "v0.10.0", "v1.0.0"]) {
    assert.throws(() => render("Notes", { ...projectedPlan, milestones: [tag] }, [], tag, { publish: true }),
      /0 of 11 completed deliveries, 11 missing/);
  }
});
