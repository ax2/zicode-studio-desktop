export function summarizePlanningFields(issues, items, repository) {
  const required = ["Status", "优先级", "模块", "阶段", "负责会话"];
  const missingFields = [];
  for (const item of items) {
    if (item.__typename !== "Issue" || item.archived || item.state !== "OPEN" ||
        item.repository?.nameWithOwner?.toLowerCase() !== repository.toLowerCase()) continue;
    const fields = required.filter(name => !item.fields[name]?.trim());
    if (fields.length) missingFields.push({ number: item.number, url: item.url, fields });
  }
  const issuesWithoutType = issues.filter(issue => !issue.labels.some(({name}) => /^type:.+/.test(name)))
    .map(({number, html_url: url}) => ({number, url}));
  return { missingFields, issuesWithoutType };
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

const ISSUE_MINIMUM = 11;
const IN_FLIGHT_TRANSITION = "v0.8.18";

export function publicationTransition(milestones, releases) {
  const milestone = milestones.find(item => item.title === IN_FLIGHT_TRANSITION && item.state === "open");
  const published = releases.some(release =>
    release.tag_name === IN_FLIGHT_TRANSITION && !release.draft && release.published_at);
  return milestone && !published ? milestone : null;
}

function publishedCompletionIssues(releases, repository) {
  const numbers = new Set();
  const hostPrefix = "https://github.com/" + repository.toLowerCase() + "/issues/";
  for (const release of releases) {
    if (release.draft || !release.published_at || typeof release.body !== "string") continue;
    let completed = false;
    for (const line of release.body.split(/\r?\n/)) {
      if (/^##[ \t]+/.test(line)) {
        completed = /^##[ \t]+(?:已完成 Issue|完成的 Issue)(?:[ \t]+#+)?[ \t]*$/.test(line);
        continue;
      }
      if (!completed) continue;
      const link = /^- \[#([1-9]\d*)\]\((https:\/\/github\.com\/[^()\s]+)\)(?:[ \t]+|$)/.exec(line);
      if (link && link[2].toLowerCase() === hostPrefix + link[1]) numbers.add(Number(link[1]));
    }
  }
  return numbers;
}

export function summarizeReleaseCapacity(milestones, issues, releases, reserve, projectItems, repository) {
  const names = new Set([...reserve.planned, ...reserve.missingViews].map(item => item.title));
  const transition = publicationTransition(milestones, releases);
  const alreadyPublished = publishedCompletionIssues(releases, repository);
  const statuses = new Map(projectItems.filter(item => item.__typename === "Issue" && !item.archived &&
    item.repository?.nameWithOwner?.toLowerCase() === repository.toLowerCase())
    .map(item => [item.number, item.fields?.Status?.trim() || "待补状态"]));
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
    if (!row || issue.pull_request || !Number.isSafeInteger(issue.number) ||
        issue.number <= 0 || seen.has(issue.number)) continue;
    seen.add(issue.number);
    const labels = issue.labels.map(label => label.name.trim().toLowerCase());
    const reason = issue.state_reason?.toLowerCase();
    const status = statuses.get(issue.number) ?? "未纳入项目";
    if (labels.includes("type:release")) row.excluded.releaseTracking.push(issue.number);
    else if (labels.includes("type:epic")) row.excluded.roadmaps.push(issue.number);
    else if (labels.includes("duplicate") || reason === "duplicate") row.excluded.duplicates.push(issue.number);
    else if (alreadyPublished.has(issue.number)) row.excluded.shipped.push(issue.number);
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
    return {
      ...row,
      statuses: Object.fromEntries(row.statuses),
      issueCount,
      shortfall: Math.max(0, ISSUE_MINIMUM - issueCount),
    };
  });
  return {
    minimumIssues: ISSUE_MINIMUM,
    reserve,
    transition: transition ? { title: transition.title, url: transition.html_url, reason: "already-in-formal-publication" } : null,
    missingThemes: versions.filter(version => !version.theme).map(version => version.title),
    versionsBelowMinimum: versions.filter(version => version.shortfall).map(
      ({ title, issueCount, shortfall }) => ({ title, issueCount, shortfall })),
    versions,
  };
}
