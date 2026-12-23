import { matchesAppRepository } from "./project-issue-repos.mjs";
import { desktop, repositories, issueKey, validIssueKey, deliveryExclusion, ISSUE_MINIMUM, publishedCompletionIssues } from "./release-issue-policy.mjs";

function planningItems(items, repository) {
  return items.flatMap(item => {
    if (item.__typename !== "Issue") return [];
    const repo = item.repository?.nameWithOwner?.toLowerCase();
    if (repo === repository.toLowerCase()) return [item];
    if (repository !== desktop || !repositories.includes(repo)) return [];
    return [{...item, number: issueKey(repo, item.number)}];
  });
}

export function summarizePlanningFields(issues, items, repository) {
  const required = ["Status", "优先级", "模块", "阶段", "负责会话"];
  const missingFields = [], missingModules = [];
  const tracked = new Set();
  for (const item of planningItems(items, repository)) {
    tracked.add(item.number);
    if (!item.fields?.["模块"]?.trim()) missingModules.push(item.number);
    if (item.archived || item.state !== "OPEN") continue;
    const fields = required.filter(name => !item.fields?.[name]?.trim());
    if (!matchesAppRepository(item.fields["模块"], item.fields["代码仓库"]) ||
        (typeof item.number === "string" && item.fields["代码仓库"] !== item.repository.nameWithOwner.split("/")[1]))
      fields.push("代码仓库");
    if (fields.length) missingFields.push({ number: item.number, url: item.url, fields });
  }
  for (const issue of issues) {
    if (tracked.has(issue.number)) continue;
    if (issue.state === "closed" && issue.labels.some(({name}) => /^module:\S/.test(name))) continue;
    missingModules.push(issue.number);
  }
  const issuesWithoutType = issues.filter(issue => !issue.labels.some(({name}) => /^type:.+/.test(name)))
    .map(({number, html_url: url}) => ({number, url}));
  return { missingFields, missingModules, issuesWithoutType };
}

export function summarizeOpenMilestones(milestones, issues) {
  const byTitle = new Map(milestones.filter(milestone => milestone.state === "open").map(milestone => [
    milestone.title,
    { title: milestone.title, url: milestone.html_url, dueOn: milestone.due_on, openIssues: 0, closedIssues: 0 },
  ]));
  for (const issue of issues) {
    const milestone = byTitle.get(issue.milestone?.title);
    if (!milestone) continue;
    if (issue.state === "open") milestone.openIssues++;
    else if (issue.state === "closed") milestone.closedIssues++;
  }
  return [...byTitle.values()];
}

const IN_FLIGHT_TRANSITION = "v0.8.18";

export function publicationTransition(milestones, releases) {
  const milestone = milestones.find(item => item.title === IN_FLIGHT_TRANSITION && item.state === "open");
  const published = releases.some(release =>
    release.tag_name === IN_FLIGHT_TRANSITION && !release.draft && release.published_at);
  return milestone && !published ? milestone : null;
}

export function summarizeReleaseCapacity(milestones, issues, releases, reserve, projectItems, repository) {
  const names = new Set([...reserve.planned, ...reserve.missingViews].map(item => item.title));
  const transition = publicationTransition(milestones, releases);
  const alreadyPublished = publishedCompletionIssues(releases, repository);
  const fields = new Map(planningItems(projectItems, repository).filter(item => !item.archived)
    .map(item => [item.number, item.fields]));
  const rows = new Map(milestones.filter(milestone => names.has(milestone.title)).map(milestone => [
    milestone.title, {
      title: milestone.title,
      url: milestone.html_url,
      theme: milestone.description?.trim() || null,
      open: [],
      closedCompleted: [],
      blocked: [],
      statuses: new Map(),
      excluded: { releaseTracking: [], roadmaps: [], duplicates: [], shipped: [], closedWithoutCompletion: [] },
    },
  ]));
  const seen = new Set();
  for (const issue of issues) {
    const row = rows.get(issue.milestone?.title);
    if (!row || issue.pull_request || !validIssueKey(issue.number) || seen.has(issue.number)) continue;
    seen.add(issue.number);
    const exclusion = deliveryExclusion(issue, alreadyPublished);
    const reason = issue.state_reason?.toLowerCase();
    const status = fields.get(issue.number)?.Status?.trim() || "未纳入项目";
    if (exclusion) row.excluded[exclusion].push(issue.number);
    else if (issue.state === "open") {
      row.open.push(issue.number);
      row.statuses.set(status, (row.statuses.get(status) ?? 0) + 1);
      if (status === "受阻") row.blocked.push(issue.number);
    } else if (issue.state === "closed" && reason === "completed") {
      row.closedCompleted.push(issue.number);
    } else row.excluded.closedWithoutCompletion.push(issue.number);
  }
  const versions = [...rows.values()].map(row => {
    const issueCount = row.open.length + row.closedCompleted.length;
    const primaryModule = row.theme?.split("｜", 1)[0].trim() || null;
    const counts = new Map();
    for (const number of [...row.open, ...row.closedCompleted]) {
      const module = fields.get(number)?.["模块"]?.trim() || "未指定";
      counts.set(module, (counts.get(module) ?? 0) + 1);
    }
    const primaryCount = counts.get(primaryModule) ?? 0;
    const focused = primaryCount > 0 && !counts.has("未指定") &&
      [...counts].every(([name, count]) => name === primaryModule || count < primaryCount);
    return {
      ...row,
      primaryModule, moduleCounts: Object.fromEntries(counts), focused,
      statuses: Object.fromEntries(row.statuses),
      issueCount,
      shortfall: Math.max(0, ISSUE_MINIMUM - issueCount),
    };
  });
  return {
    minimumIssues: ISSUE_MINIMUM,
    reserve,
    transition: transition ? { title: transition.title, url: transition.html_url, reason: "already-in-formal-publication" } : null,
    unfocused: versions.filter(version => !version.focused).map(version => version.title),
    missingThemes: versions.filter(version => !version.theme).map(version => version.title),
    versionsBelowMinimum: versions.filter(version => version.shortfall).map(
      ({ title, issueCount, shortfall }) => ({ title, issueCount, shortfall })),
    versions,
  };
}
