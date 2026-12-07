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
