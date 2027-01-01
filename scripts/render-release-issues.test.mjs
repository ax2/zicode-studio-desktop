import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import test from "node:test";
import { assertPublicationMilestone, migratePlan, render } from "./render-release-issues.mjs";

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
  assert.match(expected, /## 已知问题\n\n### 桌面平台\n\n- \[desktop#8\].*Still present in these installer bytes/);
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

test("publication requires ten actual deliveries and shows an incomplete preview", () => {
  const nine = Array.from({ length: 9 }, (_, index) => item(index + 1));
  const tracker = item(12, { state: "open", labels: [{ name: "type:release" }] });
  const preview = render("Notes", projectedPlan, [...nine, tracker], "v0.8.19");
  assert.equal(preview.match(/^- \[#\d+\]/gm).length, 9);
  assert.throws(() => render("Notes", projectedPlan, [...nine, tracker], "v0.8.19", { publish: true }),
    /9 of 10 completed deliveries, 1 missing\. Counted: #1, #2, #3, #4, #5, #6, #7, #8, #9\./);
  const complete = [...nine, item(10), tracker];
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
  const rows = [...Array.from({ length: 10 }, (_, i) => item(i + 1)),
    item(5), item(9, { milestone: { title: "v0.8.22" } }), item(10, { milestone: earlierPlan }),
    item(30, { labels: [{ name: "type:epic" }] }), item(31, { labels: [{ name: "type:release" }] }),
    item(32), item(33), item(34, { labels: [{ name: "Duplicate" }] }),
    item(35, { state_reason: "not_planned" }), item(36, { state: "open", milestone: { title: "v0.8.22" } }),
    item(37, { pull_request: {} })];
  const out = render("Notes", plan, rows, "v0.8.19", { publish: true, releases });
  const [done, known] = out.split("## 已知问题");
  assert.deepEqual([...done.matchAll(/^- \[#(\d+)\]/gm)].map(match => Number(match[1])),
    Array.from({ length: 10 }, (_, index) => index + 1));
  assert.match(known, /\[#36\]/);
  assert.throws(() => render("Notes", plan, rows.filter(row => row.number !== 10), "v0.8.19", { publish: true, releases }),
    /9 of 10 completed deliveries/);
});

test("the ten-delivery gate only applies to historical v0.8.19–26 issues", () => {
  const plan = { ...projectedPlan, milestones: ["v0.8.18"] };
  assert.doesNotThrow(() => render("Notes", plan, [], "v0.8.18", { publish: true }));
  for (const tag of ["v0.8.20", "v0.8.26"]) {
    assert.throws(() => render("Notes", { ...projectedPlan, milestones: [tag] }, [], tag, { publish: true }),
      /0 of 10 completed deliveries, 10 missing/);
  }
});

const frozenReview = {
  version: "v0.8.19",
  sourceCommit: "25bbc4b10d62f22c3f2eeacf6d5768860cdbc6aa",
  addKnown: { 1328: "Pinned notes may be absent after changing the Host port." },
  completeKnown: {
    1302: [
      { before: "Update handoff is awaiting acceptance.", after: "Update handoff acceptance passed." },
      { before: "The installation was not checked.", after: "The installer was started once." },
    ],
  },
};
const frozenPlan = { ...projectedPlan, known: [1302], knownNotes: { 1302: "Frozen pending acceptance." } };
const frozenNotes = frozenReview.completeKnown[1302].map(edit => edit.before).join("\n\n");
const accepted = Array.from({ length: 9 }, (_, index) => item(index + 1));
const acceptedUpdate = item(1302);
const retainedNoteReferenceIssue = item(1328, { state: "open", milestone: { title: "v0.8.20" } });
const releaseTracking = item(1312, { state: "open", labels: [{ name: "type:release" }] });
const frozenRows = [...accepted, acceptedUpdate, retainedNoteReferenceIssue, releaseTracking];
const frozenContext = { publish: true, frozenSource: frozenReview.sourceCommit, review: frozenReview };

test("reconciles a counted same-candidate completion and adds the later fix as a known limitation", () => {
  assert.throws(() => render(frozenNotes, frozenPlan, frozenRows, frozenReview.version, { publish: true }),
    /Review stale known issue: 1302/);
  const result = render(frozenNotes, frozenPlan, frozenRows, frozenReview.version, frozenContext);
  const [done, known] = result.split("## 已知问题");
  assert.match(done, /^- \[#1302\]/m);
  assert.doesNotMatch(known, /\[#1302\]/);
  assert.match(known, /^- \[#1328\]/m);
  for (const { before, after } of frozenReview.completeKnown[1302]) {
    assert.ok(!result.includes(before));
    assert.ok(result.includes(after));
  }
  const fixedLater = frozenRows.map(row => row.number === 1328
    ? { ...row, state: "closed", state_reason: "completed" } : row);
  assert.equal(render(frozenNotes, frozenPlan, fixedLater, frozenReview.version, frozenContext), result);
  assert.deepEqual(frozenPlan.known, [1302]);
});

test("keeps the frozen prose when only an Issue needs reconciliation", () => {
  const review = { ...frozenReview, addKnown: {}, completeKnown: { 1281: [] } };
  // The candidate review used the desktop number before this issue was transferred.
  const plan = migratePlan({ ...projectedPlan, known: [1281], knownNotes: { 1281: "Previously awaiting review." } });
  const rows = [...accepted, item("mail#137"), releaseTracking];
  const text = "The mail account controls use the same layout.";
  const context = { publish: true, frozenSource: review.sourceCommit, review };
  assert.throws(() => render(text, plan, rows, review.version, { publish: true }), /Review stale known issue: mail#137/);
  const result = render(text, plan, rows, review.version, context);
  const [done, known] = result.split("## 已知问题");
  assert.ok(result.startsWith(text));
  assert.match(done, /^- \[mail#137\]/m);
  assert.doesNotMatch(known, /\[(?:mail#137|#1281)\]/);
});

test("review cannot bypass open Issue, completion, version or ten-delivery gates", () => {
  const updateWith = overrides => frozenRows.map(row => row.number === 1302 ? { ...row, ...overrides } : row);
  const check = rows => render(frozenNotes, frozenPlan, rows, frozenReview.version, frozenContext);
  assert.throws(() => check(updateWith({ state: "open" })), /open milestone issues #1302/);
  assert.throws(() => check(frozenRows.slice(1)), /9 of 10 completed deliveries/);
  assert.throws(() => check([...updateWith({ state_reason: "not_planned" }), item(11)]), /Review stale known issue: 1302/);
  const later = check([...updateWith({ milestone: { title: "v0.8.22" } }), item(11)]);
  assert.match(later, /^- \[#1302\].*Frozen pending acceptance\./m);
  assert.ok(later.includes(frozenReview.completeKnown[1302][0].before));
  assert.throws(() => render(frozenNotes, frozenPlan, frozenRows, frozenReview.version, {
    ...frozenContext, releases: [{
      tag_name: "v0.8.18", published_at: "2026-12-10T00:00:00Z",
      body: "## 已完成 Issue\n\n- [#1302](https://github.com/ax2/zicode-studio-desktop/issues/1302) Already shipped.",
    }],
  }), /9 of 10 completed deliveries/);
});

test("review must match the exact version and source and each replacement must match once", () => {
  assert.throws(() => render(frozenNotes, frozenPlan, frozenRows, frozenReview.version, {
    ...frozenContext, frozenSource: "a".repeat(40),
  }), /does not match the frozen source/);
  assert.throws(() => render(frozenNotes, frozenPlan, frozenRows, frozenReview.version, {
    ...frozenContext, review: { ...frozenReview, version: "v0.8.20" },
  }), /does not match the frozen source/);
  for (const base of ["Different notes.", frozenNotes + "\n" + frozenNotes]) {
    assert.throws(() => render(base, frozenPlan, frozenRows, frozenReview.version, frozenContext),
      /text does not match the frozen notes: 1302/);
  }
  assert.throws(() => render(frozenNotes, frozenPlan, frozenRows, frozenReview.version, {
    ...frozenContext, publish: false,
  }), /requires the verified candidate publication path/);
});

test("normal publication cannot opt into the candidate review command", () => {
  const renderer = fileURLToPath(new URL("./render-release-issues.mjs", import.meta.url));
  for (const [flag, env] of [
    ["--publish", { ...process.env, RELEASE_CREATE_CANDIDATE_TAG: "false" }],
    ["--bad", { ...process.env, RELEASE_CREATE_CANDIDATE_TAG: "true" }],
  ]) {
    const result = spawnSync(process.execPath, [
      renderer, "v0.8.19", "notes.md", "out.md", flag, "--review", "review.json", frozenReview.sourceCommit,
    ], { encoding: "utf8", env });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /with optional --publish or candidate --publish --review/);
  }
});

test("native transfers keep historic plan IDs, distinct child IDs and publication gates", async () => {
  assert.deepEqual(migratePlan({known:[1374,1457],extraCompleted:[1534],exclude:{}}).known, ["tools#13","mail#128"]);
  const {issueKey, desktop, publishedCompletionIssues} = await import("./release-issue-policy.mjs");
  const rows = [issue(1), issue("mail#1"), issue("notes#1"), issue("browser#1"),
    issue("blog#1"), issue("visual-assets#1"), issue("tools#1")];
  const migrated = migratePlan({milestones:["v1.1.0"], extraCompleted:[1621],
    exclude:{"14":"roadmap"},known:[117],knownNotes:{"117":"account verification"}});
  assert.deepEqual(migrated.extraCompleted,["blog#1"]);
  assert.equal(issueKey(desktop,1),1);
  assert.equal(issueKey("ax2/zicode-studio-browser",1),"browser#1");
  assert.equal(issueKey("ax2/zicode-tools",1),"tools#1");
  assert.throws(()=>issueKey("ax2/zicode-studio-tools",1));
  assert.throws(()=>issueKey("outside/other",1));
  rows[1].state="open";
  migrated.milestones = ["v0.8.26"];
  for (const row of rows) row.milestone = {title: "v0.8.26"};
  const body = render("Notes",migrated,rows,"v0.8.26");
  assert.match(body,/\[mail#1\]\(https:\/\/github.com\/ax2\/zicode-studio-mail\/issues\/1\) account verification/);
  assert.ok(body.includes("[tools#1](https://github.com/ax2/zicode-tools/issues/1)"));
  assert.doesNotMatch(body,/browser#1/);
  assert.throws(()=>render("Notes",migrated,rows,"v0.8.26",{publish:true}), /open milestone issues mail#1/);
  const completed = publishedCompletionIssues([{published_at:"2026",body}],desktop);
  assert.deepEqual(completed,new Set([1,"notes#1","blog#1","visual-assets#1","tools#1"]));
});

test("every documented transfer resolves to a unique issue and counts only once", async () => {
  const { desktop, issueLink, migratedKey, publishedCompletionIssues } = await import("./release-issue-policy.mjs");
  const index = readFileSync(new URL("../docs/agents/studio-issue-transfers.md", import.meta.url), "utf8");
  const old = new Set(), targets = new Set();
  for (const row of index.split(/\r?\n/).filter(line => line.startsWith("| [#"))) {
    const [, number, before, key, after] = row.match(/^\| \[#(\d+)\]\(([^)]+)\) \| \[([a-z-]+#\d+)\]\(([^)]+)\)/);
    const id = Number(number);
    assert(!old.has(id) && !targets.has(key));
    old.add(id);
    targets.add(key);
    assert.equal(issueLink(id), before);
    assert.equal(migratedKey(id), key);
    assert.equal(migratedKey(key), key);
    assert.equal(issueLink(key), after);
    const release = { published_at:"2026", body:"## 已完成 Issue\n- [#"+id+"]("+before+") Delivery" };
    assert.deepEqual(publishedCompletionIssues([release], desktop), new Set([id, key]));
  }
  assert.ok(old.size >= 153);
  assert.equal(migratedKey(116), 116);
});

test("known issues separate the affected project from the repository that owns each link", () => {
  const tag = "v0.8.26";
  const related = "- 关联仓库 [zicode-tools](https://github.com/ax2/zicode-tools) · [应用源码](...)";
  const rows = [issue(8, {state:"open", related}), issue("tools#8", {state:"open"}),
    issue("browser#8", {state:"open"}), issue(20, {state:"open", related}),
    issue(31, {state:"open", related:"- 关联仓库 [zicode-tools](https://example.org/zicode-tools)"})];
  const input = { milestones:[tag], known:[31, 20, 8, "tools#8", "browser#8"], extraCompleted:[],
    knownNotes:{20:"Frozen browser limitation."}, knownProjects:{20:"browser"}, exclude:{} };
  const notes = render("Notes", input, rows, tag).split("## 已知问题\n\n")[1];
  assert.equal(notes, [
    "### 桌面平台", "", "- [desktop#31](https://github.com/ax2/zicode-studio-desktop/issues/31) Item 31",
    "", "### 浏览器", "", "- [browser#8](https://github.com/ax2/zicode-studio-browser/issues/8) Item browser#8",
    "- [desktop#20](https://github.com/ax2/zicode-studio-desktop/issues/20) Frozen browser limitation.",
    "", "### 工具中心", "", "- [tools#8](https://github.com/ax2/zicode-tools/issues/8) Item tools#8",
    "- [desktop#8](https://github.com/ax2/zicode-studio-desktop/issues/8) Item 8", "",
  ].join("\n"));
  for (const knownProjects of [{20:"other"}, {44:"mail"}, {"tools#8":"blog"}, null, []])
    assert.throws(() => render("", {...input,knownProjects}, rows, tag), /Invalid/);
});

test("a frozen app or SDK limitation is informational and independent of its repository's backlog", () => {
  const tag = "v0.8.27";
  const base = {milestones:[tag], known:[], extraCompleted:[], exclude:{}};
  const emit = componentKnownNotes => render("Notes", {...base,componentKnownNotes},
    [issue("mail#7", {state:"open",milestone:{title:tag}})], tag, {publish:true});
  const text = emit({"mail#7":"Tested package only.", "sdk#7":"Host adapter limitation."});
  assert.match(text, /## 已完成 Issue\n\n本次无。/);
  assert.match(text, /### 邮件\n\n- \[mail#7\]\(https:\/\/github.com\/ax2\/zicode-studio-mail\/issues\/7\) Tested package only\./);
  assert.match(text, /### Studio SDK\n\n- \[sdk#7\]\(https:\/\/github.com\/ax2\/zicode-studio-sdk\/issues\/7\)/);
  assert.doesNotMatch(text, /Item mail#7/);
  for (const wrong of [{"desktop#8":"text"}, {8:"text"}, {"other#1":"text"}, {"mail#0":"text"},
    {"mail#7":"  "}, {"notes#2":{}}, []]) assert.throws(() => emit(wrong), /Invalid/);
  assert.throws(() => render("", {...base,componentKnownNotes:{"mail#7":"text"}}, [], "v0.8.25"), /Invalid/);
});

test("desktop releases use their own issue list even when app milestones have the same title", async () => {
  const { desktop, releaseRepositories } = await import("./release-issue-policy.mjs");
  for (const tag of ["v0.8.27", "v0.8.27-rc.1", "v0.10.0", "v1.0.0"]) {
    const plan = { milestones:[tag], extraCompleted:[], known:[], exclude:{} };
    const row = (number, state) => issue(number, { state, milestone:{ title:tag } });
    const rows = [row("mail#1", "open"), row("notes#2", "closed"), issue("blog#3", {state:"open", milestone:{title:"v0.0.0"}})];
    const publish = (items, data = plan) => render("Notes", data, items, tag, {publish:true});
    assert.deepEqual(releaseRepositories(tag), [desktop]);
    assert.match(publish(rows), /本次无。/);
    const text = publish([...rows, row(1, "closed")]);
    assert.match(text, /\[#1\]/);
    assert.doesNotMatch(text, /mail#1|notes#2|blog#3/);
    assert.throws(() => publish([...rows, row(1, "open")]), /open milestone issues #1/);
    assert.throws(() => publish(rows, {...plan, extraCompleted:["notes#2"]}), /desktop issue numbers/);
  }
});
