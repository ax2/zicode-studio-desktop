import assert from "node:assert/strict";
import { test } from "node:test";
import { publicationTransition, summarizeOpenMilestones, summarizePlanningFields, summarizeReleaseCapacity } from "./project-planning.mjs";
import { summarizeVersionReserve } from "./project-hierarchy.mjs";

test("planning fields apply to open active project issues, type labels to all repository issues", () => {
  const fields = {Status:"待开发", 优先级:"P1", 模块:"博客", 代码仓库:"zicode-studio-blog", 阶段:"近期", 负责会话:"主会话"};
  const active = {__typename:"Issue", state:"OPEN", archived:false,
    repository:{nameWithOwner:"AX2/Studio"}, fields, number:1, url:"/1"};
  const items = [
    active, {...active, number:2, url:"/2", fields:{...fields, 模块:"", 负责会话:"  "}},
    {...active, archived:true, number:5, fields:{}}, {...active, state:"CLOSED", number:6, fields:{}},
    {...active, __typename:"PullRequest", fields:{}}, {...active, repository:{nameWithOwner:"other/repo"}, fields:{}},
  ];
  const issues = [
    {number:1, html_url:"/1", labels:[{name:"type:feature"}]},
    {number:3, html_url:"/3", state:"closed", labels:[{name:"bug"}]},
    {number:4, html_url:"/4", state:"open", labels:[{name:"type:"},{name:"module:工具"}]},
    {number:7, html_url:"/7", state:"closed", labels:[{name:"type:release"},{name:"module:发布与基础"}]},
  ];
  assert.deepEqual(summarizePlanningFields(issues, items, "ax2/studio"), {
    missingModules:[2,5,6,3,4],
    missingFields:[{number:2,url:"/2",fields:["模块","负责会话"]}],
    issuesWithoutType:[{number:3,url:"/3"},{number:4,url:"/4"}],
  });
});

test("milestone totals count repository issues instead of stale REST summaries", () => {
  const milestones = [
    { title: "v0.8.10", state: "open", html_url: "/37", due_on: null, open_issues: 0, closed_issues: 0 },
    { title: "v0.8.11", state: "open", html_url: "/38", due_on: "2026-12-31", open_issues: 9, closed_issues: 2 },
    { title: "v0.8.12", state: "open", html_url: "/39", due_on: null, open_issues: 4, closed_issues: 2 },
    { title: "v0.8.9", state: "closed", html_url: "/36", due_on: null },
  ];
  const issues = [
    { state: "open", milestone: { title: "v0.8.10" } },
    { state: "open", milestone: { title: "v0.8.10" } },
    { state: "closed", milestone: { title: "v0.8.10" } },
    { state: "open", milestone: { title: "v0.8.11" } },
    { state: "closed", milestone: { title: "v0.8.9" } },
    { state: "open", milestone: null },
  ];
  assert.deepEqual(summarizeOpenMilestones(milestones, issues), [
    { title: "v0.8.10", url: "/37", dueOn: null, openIssues: 2, closedIssues: 1 },
    { title: "v0.8.11", url: "/38", dueOn: "2026-12-31", openIssues: 1, closedIssues: 0 },
    { title: "v0.8.12", url: "/39", dueOn: null, openIssues: 0, closedIssues: 0 },
  ]);
});

test("release capacity counts distinct work and reports reserves, exclusions and the publication transition", () => {
  const repo = "owner/studio";
  const makeMilestone = (title, description = "浏览器") =>
    ({ title, state: "open", description, html_url: "/" + title });
  const stable = "v0.8.19", small = "v0.8.20", transitionVersion = "v0.8.18";
  const milestones = [makeMilestone(transitionVersion), makeMilestone(stable), makeMilestone(small, null),
    makeMilestone("v0.0.0"), makeMilestone("v0.8.17"), { ...makeMilestone("v0.8.16"), state: "closed" }];
  const completion = number => "- [#" + number + "](https://github.com/Owner/Studio/issues/" + number + ") verified";
  const releases = [
    { tag_name: "v0.8.17", draft: false, published_at: "2026-12-01",
      body: "## Changes\n" + completion(1) + "\n## 已完成 Issue\r\n\r\n" + completion(13) +
        "\r\n- [#2](https://github.com/other/repo/issues/2) another repository" +
        "\r\n- [#3](https://github.com/Owner/Studio/pull/3) a PR" +
        "\r\n## 已知问题\r\n" + completion(4) },
    { tag_name: transitionVersion, draft: true, published_at: null, body: "## 已完成 Issue\n" + completion(5) },
  ];
  const transition = publicationTransition(milestones, releases);
  assert.equal(transition.title, transitionVersion);
  const reserve = summarizeVersionReserve(
    milestones.filter(milestone => milestone.title !== transition.title), releases, /^v\d+\.\d+\.\d+$/, [milestones[2]]);
  const issue = (number, title = stable, overrides = {}) => ({
    number, state: "open", labels: [{ name: "type:feature" }], milestone: { title }, ...overrides,
  });
  const shippedEarlier = issue(13);
  const issues = [
    ...Array.from({ length: 10 }, (_, i) => issue(i + 1)),
    issue(11, stable, { state: "closed", state_reason: "COMPLETED" }),
    issue(1),
    issue(12, stable, { labels: [{ name: "type:release" }] }),
    shippedEarlier,
    issue(14, stable, { labels: [{ name: "type:epic" }] }),
    issue(15, stable, { labels: [{ name: "duplicate" }] }),
    issue(16, stable, { state: "closed", state_reason: "NOT_PLANNED" }),
    issue(17, stable, { pull_request: {} }),
    issue(18, stable, { state: "closed", state_reason: "DUPLICATE" }),
    ...Array.from({ length: 9 }, (_, i) => issue(21 + i, small)),
    issue(41, transitionVersion),
  ];
  const project = [
    { __typename: "Issue", number: 1, repository: { nameWithOwner: "Owner/Studio" }, fields: { Status: "受阻" } },
    { __typename: "Issue", number: 2, repository: { nameWithOwner: "Owner/Studio" }, fields: { Status: "待验证" }, archived: true },
    { __typename: "PullRequest", number: 3, repository: { nameWithOwner: "Owner/Studio" }, fields: { Status: "开发中" } },
  ];
  const report = summarizeReleaseCapacity(milestones, issues, releases, reserve, project, repo);
  assert.equal(report.minimumIssues, 10);
  assert.deepEqual(report.transition, { title: transitionVersion, url: "/" + transitionVersion, reason: "already-in-formal-publication" });
  assert.equal(report.reserve.shortfall, 4);
  assert.deepEqual(report.missingThemes, [small]);
  assert.deepEqual(report.versionsBelowMinimum, [{ title: small, issueCount: 9, shortfall: 1 }]);
  assert.equal(report.versions[0].issueCount, 11);
  assert.deepEqual(report.versions[0].open, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(report.versions[0].closedCompleted, [11]);
  assert.deepEqual(report.versions[0].blocked, [1]);
  assert.deepEqual(report.versions[0].statuses, { 受阻: 1, 未纳入项目: 9 });
  assert.deepEqual(report.versions[0].excluded, {
    releaseTracking: [12], roadmaps: [14], duplicates: [15, 18], shipped: [13], closedWithoutCompletion: [16],
  });
  assert.equal(publicationTransition(milestones, [{ tag_name: transitionVersion, draft: false, published_at: "2026-12-11" }]), null);
});

test("ten distinct issues suffice only with one leading module and no unmapped items", () => {
  const title = "v1.0.0";
  const issues = Array.from({length:10}, (_, index) => ({
    number:index + 1, state:"open", milestone:{title},
  }));
  const report = modules => summarizeReleaseCapacity(
    [{title, state:"open", description:"笔记｜编辑与导入"}], issues, [],
    {planned:[{title}], missingViews:[]}, modules.map((name,index) => ({
      __typename:"Issue", repository:{nameWithOwner:"owner/studio"}, number:index+1, fields:{模块:name},
    })), "owner/studio");
  const modules = [...Array(6).fill("笔记"), ...Array(4).fill("工具")];
  assert.deepEqual(report(modules).versionsBelowMinimum, []);
  assert.deepEqual(report(modules).unfocused, []);
  assert.deepEqual(report(modules.slice(0,9)).unfocused, [title]);
  modules[0] = "工具";
  assert.deepEqual(report(modules).unfocused, [title]);
  modules[1] = "工具";
  assert.deepEqual(report(modules).unfocused, [title]);
});

test("only open app issues need a matching code repository or the desktop host", () => {
  const fields = {Status:"待开发", 优先级:"P1", 模块:"浏览器", 阶段:"近期", 负责会话:"主会话"};
  const active = {__typename:"Issue", state:"OPEN", repository:{nameWithOwner:"ax2/studio"}, fields};
  const items = [
    {...active,number:1},
    {...active,number:2,fields:{...fields,代码仓库:"zicode-studio-blog"}},
    {...active,number:3,fields:{...fields,代码仓库:"zicode-studio-desktop"}},
    {...active,number:4,fields:{...fields,模块:"工具"}},
    {...active,number:6,fields:{...fields,模块:"工具",代码仓库:"zicode-tools"}},
    {...active,number:5,state:"CLOSED"},
  ];
  assert.deepEqual(summarizePlanningFields([],items,"ax2/studio").missingFields.map(i=>[i.number,i.fields]),
    [[1,["代码仓库"]],[2,["代码仓库"]],[4,["代码仓库"]]]);
});

test("per-repository numbers remain distinct in Project audits", () => {
  const fields = {Status:"待开发", 优先级:"P1", 模块:"博客", 阶段:"近期", 负责会话:"主会话"};
  const items=["desktop","blog","mail"].map(app=>({
    __typename:"Issue",state:"OPEN",number:1,repository:{nameWithOwner:"ax2/zicode-studio-"+app},
    fields:{...fields,代码仓库:"zicode-studio-"+app},
  }));
  const rows=[1,"mail#1","blog#1"].map(number=>({number,labels:[{name:"type:feature"}]}));
  const report=summarizePlanningFields(rows,items,"ax2/zicode-studio-desktop");
  assert.deepEqual(report.missingModules,[]);
  assert.deepEqual(report.missingFields.map(row=>row.number),["mail#1"]);
});
