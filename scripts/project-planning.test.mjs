import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeOpenMilestones, summarizePlanningFields } from "./project-planning.mjs";

test("planning fields apply to open active project issues, type labels to all repository issues", () => {
  const fields = {Status:"待开发", 优先级:"P1", 模块:"博客", 阶段:"近期", 负责会话:"主会话"};
  const active = {__typename:"Issue", state:"OPEN", archived:false,
    repository:{nameWithOwner:"AX2/Studio"}, fields, number:1, url:"/1"};
  const items = [
    active, {...active, number:2, url:"/2", fields:{...fields, 模块:"", 负责会话:"  "}},
    {...active, archived:true, fields:{}}, {...active, state:"CLOSED", fields:{}},
    {...active, __typename:"PullRequest", fields:{}}, {...active, repository:{nameWithOwner:"other/repo"}, fields:{}},
  ];
  const issues = [
    {number:1, html_url:"/1", labels:[{name:"type:feature"}]},
    {number:3, html_url:"/3", state:"closed", labels:[{name:"bug"}]},
    {number:4, html_url:"/4", labels:[{name:"type:"}]},
  ];
  assert.deepEqual(summarizePlanningFields(issues, items, "ax2/studio"), {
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
