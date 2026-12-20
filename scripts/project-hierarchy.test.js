// @vitest-environment node
import { expect, it } from "vitest";
import { openIssuesInPublishedMilestones, summarizeHierarchy, summarizeVersionReserve } from "./project-hierarchy.mjs";

const repository = "owner/studio";
function issue(number, {state = "open", version = "v1.2.3", epic = false} = {}) {
  return {
    number, node_id: String(number), title: `Issue ${number}`, state,
    html_url: `https://github.com/${repository}/issues/${number}`,
    milestone: version ? {title: version} : null, labels: epic ? [{name:"type:epic"}] : [],
  };
}
const numbers = entries => entries.map(entry => entry.number);

it("reports any parent regardless of state or repository, and flags missing reads", () => {
  const issues = [issue(1), issue(2, {state:"closed"}), issue(3), issue(4)];
  const parents = new Map([
    ["1", null], ["2", {number:1, repository:{nameWithOwner:repository}}],
    ["3", {number:5, repository:{nameWithOwner:"other/repo"}}],
  ]);
  expect(summarizeHierarchy(issues, parents)).toEqual({
    total:4, withParent:2, unavailable:[4],
    parentLinks:[{number:2, parent:1, repository}, {number:3, parent:5, repository:"other/repo"}],
  });
  expect(summarizeHierarchy([issues[0]], parents).parentLinks).toEqual([]);
});

it("matches open issues to published releases by exact milestone, including published prereleases", () => {
  const issues = [issue(1), issue(2,{state:"closed"}), issue(3,{version:"v1.2.4"}),
    issue(4,{version:"v1.2.3-rc.1"}), issue(5,{version:null}), issue(6,{version:"v1.2.30"})];
  const releases = [
    {tag_name:"v1.2.3",draft:false,published_at:"2026-11-20"},
    {tag_name:"v1.2.4",draft:true,published_at:null},
    {tag_name:"v1.2.3-rc.1",draft:false,prerelease:true,published_at:"2026-11-19"},
  ];
  expect(numbers(openIssuesInPublishedMilestones(issues, releases))).toEqual([1,4]);
});

it("counts open unpublished versions with a Project view toward the five-version reserve", () => {
  const milestone = (title, state = "open") => ({title, state, html_url: title});
  const pending = ["v1.2.4", "v1.2.5", "v1.2.6"].map(title => milestone(title));
  const withoutView = milestone("v1.2.7");
  const milestones = [
    ...pending, withoutView, milestone("v1.2.3"), milestone("v1.2.8", "closed"),
    milestone("v0.0.0"), milestone("backlog"),
  ];
  const releases = [
    {tag_name:"v1.2.3",draft:false,published_at:"2026-11-20"},
    {tag_name:"v1.2.4",draft:true,published_at:null},
  ];
  const version = /^v\d+\.\d+\.\d+$/;
  expect(summarizeVersionReserve(milestones, releases, version, [withoutView])).toEqual({
    minimum: 5,
    planned: pending.map(({title}) => ({title, url: title})),
    missingViews: [{title: "v1.2.7", url: "v1.2.7"}],
    shortfall: 2,
  });
  expect(summarizeVersionReserve([...milestones, milestone("v1.2.9")], releases, version, []).shortfall).toBe(0);
});
