export const ISSUE_MINIMUM = 11;

export function deliveryExclusion(issue, alreadyPublished) {
  const labels = (issue.labels ?? []).map(label => label.name.trim().toLowerCase());
  if (labels.includes("type:release")) return "releaseTracking";
  if (labels.includes("type:epic")) return "roadmaps";
  if (labels.includes("duplicate") || issue.state_reason?.toLowerCase() === "duplicate") return "duplicates";
  if (alreadyPublished.has(issue.number)) return "shipped";
  return null;
}

export function publishedCompletionIssues(releases, repository) {
  const numbers = new Set();
  const hostPrefix = `https://github.com/${repository.toLowerCase()}/issues/`;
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
