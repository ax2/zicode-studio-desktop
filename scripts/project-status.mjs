#!/usr/bin/env node
// Read only. Never re-add removed items or overwrite user planning changes.
import { readGitHubJson as gh, readRepositoryIssues, readRepositoryReleases, readRepositoryMilestones } from "./project-api.mjs";
import { openIssuesInPublishedMilestones, summarizeHierarchy, summarizeVersionReserve } from "./project-hierarchy.mjs";

import { publicationTransition, summarizeOpenMilestones, summarizePlanningFields, summarizeReleaseCapacity } from "./project-planning.mjs";

async function graphql(query, variables) {
  const operationName = /^query (\w+)/.exec(query)?.[1];
  const result = await gh(["api", "graphql", "--input", "-"], { query, variables, operationName });
  if (result.errors?.length) {
    const message = result.errors.map(error => error.message).join(". ").slice(0, 400);
    throw new Error(`GitHub ${operationName ?? "GraphQL"}: ${message}`);
  }
  return result.data;
}

const query = `query ProjectItems($cursor:String){user(login:"ax2"){projectV2(number:4){
  title url closed updatedAt
  views(first:100){nodes{name number filter}}
  items(first:100,after:$cursor){pageInfo{hasNextPage endCursor}nodes{
    id isArchived updatedAt
    content{__typename ... on Issue{id number title url state updatedAt milestone{title} repository{nameWithOwner}
      parent{id number url repository{nameWithOwner}}}
      ... on PullRequest{number title url state updatedAt milestone{title} repository{nameWithOwner}}
      ... on DraftIssue{title body}}
    fieldValues(first:30){nodes{
      ... on ProjectV2ItemFieldSingleSelectValue{name field{... on ProjectV2SingleSelectField{name}}}
      ... on ProjectV2ItemFieldTextValue{text field{... on ProjectV2Field{name}}}
      ... on ProjectV2ItemFieldDateValue{date field{... on ProjectV2Field{name}}}
    }}
  }}
}}}`;
async function readProjectItems() {
  let cursor = null;
  let project;
  const items = [];
  do {
    const data = (await graphql(query, { cursor })).user.projectV2;
    if (!data || data.closed) throw new Error("Project unavailable or closed; do not start new work.");
    project = { title: data.title, url: data.url, updatedAt: data.updatedAt, views: data.views.nodes };
    for (const item of data.items.nodes) {
      const fields = Object.fromEntries(item.fieldValues.nodes.filter(v => v.field).map(v => [v.field.name, v.name ?? v.text ?? v.date]));
      items.push({ ...item.content, id: item.id, archived: item.isArchived, projectItemUpdatedAt: item.updatedAt, fields });
    }
    cursor = data.items.pageInfo.hasNextPage ? data.items.pageInfo.endCursor : null;
  } while (cursor);
  return { project, items };
}

import { desktop as repo, repositories, desktopIssues, issueKey } from "./release-issue-policy.mjs";

const allRepositories = process.argv.includes("--all-repositories");
const scope = allRepositories ? repositories : [repo];
async function readStudioIssues() {
  const sources = await Promise.all(scope.map(name => readRepositoryIssues(graphql, name)));
  return {
    issues: sources.flatMap(({issues}, i) => issues.map(issue => ({
      ...issue, number: issueKey(scope[i], issue.number),
    }))),
    parents: new Map(sources.flatMap(source => [...source.parents])),
  };
}
const checkCapacity = process.argv.includes("--check-release-capacity");
try {
  const [{ project, items: boardItems }, { issues: repositoryIssues, parents }, releases, repositoryMilestones] = await Promise.all([
    readProjectItems(),
    readStudioIssues(),
    readRepositoryReleases(graphql, repo, { includeNotes: checkCapacity }),
    readRepositoryMilestones(graphql, repo),
  ]);
  const items = boardItems.filter(item => scope.includes(item.repository?.nameWithOwner?.toLowerCase()));
  const hostIssues = desktopIssues(repositoryIssues);
  const openPublishedMilestoneIssues = openIssuesInPublishedMilestones(hostIssues, releases);
  const milestones = summarizeOpenMilestones(repositoryMilestones, hostIssues);
  function issueSummary({ number, title, state, html_url }) {
    return { number, title, state, url: html_url };
  }
  const issuesWithoutMilestone = repositoryIssues
    .filter(issue => !issue.milestone)
    .map(issueSummary);
  const versionMilestone = /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
  const hierarchy = summarizeHierarchy(repositoryIssues, parents);
  const issuesWithoutVersionMilestone = repositoryIssues
    .filter(issue => !versionMilestone.test(issue.milestone?.title ?? ""))
    .map(issue => ({ ...issueSummary(issue), milestone: issue.milestone?.title ?? null }));
  const missingVersionViews = repositoryMilestones
    .filter(m => versionMilestone.test(m.title))
    .filter(m => !project.views.some(view =>
      [m.title, `${m.title} 版本计划`].includes(view.name) &&
      [`milestone:${m.title}`, `milestone:"${m.title}"`].includes(view.filter)));
  const milestoneSummary = ({ title, html_url }) => ({ title, url: html_url });
  const releaseMilestonesWithoutView = missingVersionViews.map(milestoneSummary);
  const transition = publicationTransition(repositoryMilestones, releases);
  const plannedMilestones = repositoryMilestones.filter(milestone => milestone.title !== transition?.title);
  const releaseReserve = summarizeVersionReserve(plannedMilestones, releases, versionMilestone, missingVersionViews);
  const releaseCapacity = checkCapacity
    ? summarizeReleaseCapacity(repositoryMilestones, hostIssues, releases, releaseReserve, items, repo)
    : null;
  // GitHub milestone counters can include pull requests or lag behind issue moves.
  const activeVersionTitles = new Set(hostIssues.filter(i => i.state === "open").map(i => i.milestone?.title));
  const activeReleaseMilestonesWithoutView = missingVersionViews
    .filter(m => activeVersionTitles.has(m.title))
    .map(milestoneSummary);
  const planningFields = summarizePlanningFields(repositoryIssues, items, repo);
  const known = new Set(items.filter(i => !i.archived).map(i => i.url));
  const untracked = repositoryIssues
    .filter(issue => issue.state === "open" && !known.has(issue.html_url))
    .map(issueSummary);
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), ...project, scope, items, milestones, releaseReserve, ...(releaseCapacity && { releaseCapacity }), untracked, openPublishedMilestoneIssues, issuesWithoutMilestone, issuesWithoutVersionMilestone, releaseMilestonesWithoutView, activeReleaseMilestonesWithoutView, hierarchy, planningFields,
    instruction: "Read selected issue body, all comments and dependencies before work. Untracked items are for review only; do not automatically re-add removed work." }, null, 2));

  if (releaseCapacity && (releaseReserve.shortfall || releaseReserve.missingViews.length ||
      releaseCapacity.versions.some(version => version.excluded.shipped.length))) {
    process.exitCode = 1;
  }
  if (process.argv.includes("--check-planning-fields") && (planningFields.missingFields.length || planningFields.issuesWithoutType.length)) {
    process.exitCode = 1;
  }
  const checkMilestones = process.argv.includes("--check-milestones");
  if ((checkMilestones || checkCapacity || process.argv.includes("--check-planning-fields")) &&
      (hierarchy.withParent || hierarchy.unavailable.length || untracked.length ||
        planningFields.missingModules.length)) process.exitCode = 1;
  if (checkMilestones &&
    (issuesWithoutVersionMilestone.length ||
      activeReleaseMilestonesWithoutView.length ||
      openPublishedMilestoneIssues.length)) {
    process.exitCode = 1;
  }
} catch (reason) {
  const detail = reason instanceof Error ? reason.message : String(reason);
  console.error(`Project audit failed: ${detail}`);
  process.exitCode = 1;
}
