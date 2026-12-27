export const ISSUE_MINIMUM = 10;

// This module is copied with the release verifier, so keep the identity table self-contained.
// Each array lists the former desktop numbers in order of the receiving repository's #1, #2, ...
export const desktop = "ax2/zicode-studio-desktop";
const transferred = {
  blog: [1621, 775, 1464, 1622, 1623, 1624, 1625, 1626],
  browser: [14, 17, 19, 78, 1014, 1655, 1657, 1676],
  mail: [117, 135, 1455, 1456, 1507, 1509, 1617, 1618, 1619, 1620],
  notes: [21],
  tools: [],
  "visual-assets": [38, 42, 44, 46, 47, 50, 286, 1614, 1615, 1616],
};
const apps = Object.keys(transferred);
export const appRepository = app => app === "tools" ? "zicode-tools" : `zicode-studio-${app}`;
export const repositories = [desktop, ...apps.map(app => "ax2/" + appRepository(app))];
// Preserve already published issue snapshots. New desktop releases consume
// independent releases, never a union of matching milestone titles.
export function independentReleases(tag) {
  const version = /^v(\d+\.\d+\.\d+)(?:-[\w.-]+)?$/.exec(tag)?.[1];
  return Boolean(version && version.localeCompare("0.8.27", "en", { numeric: true }) >= 0);
}

export const releaseRepositories = tag => independentReleases(tag) ? [desktop] : repositories;
export const desktopIssues = issues => issues.filter(issue => Number.isSafeInteger(issue.number));
const legacy = new Map(apps.flatMap(app => transferred[app].map((id, index) => [id, `${app}#${index + 1}`])));
export const migratedKey = key => legacy.get(key) ?? key;

export function issueKey(repo, number) {
  const index = repositories.indexOf(repo);
  if (index < 0 || !Number.isSafeInteger(number) || number <= 0) throw Error("Invalid Studio issue");
  return index === 0 ? number : `${apps[index - 1]}#${number}`;
}

export function validIssueKey(key) {
  if (typeof key === "number") return Number.isSafeInteger(key) && key > 0;
  const match = typeof key === "string" && /^([a-z-]+)#([1-9]\d*)$/.exec(key);
  return Boolean(match && apps.includes(match[1]) && Number.isSafeInteger(Number(match[2])));
}

export const parseKey = id => /^[1-9]\d*$/.test(id) ? Number(id) : id;
export function assertReleaseIssueScope(tag, plan) {
  if (!independentReleases(tag)) return;
  const listed = [...plan.known, ...plan.extraCompleted, ...Object.keys(plan.exclude).map(parseKey),
    ...Object.keys(plan.knownNotes ?? {}).map(parseKey)];
  if (listed.some(id => !Number.isSafeInteger(id) || migratedKey(id) !== id))
    throw Error("Use desktop issue numbers only. Link independent app release notes in the component list.");
}

export const displayKey = key => typeof key === "number" ? `#${key}` : key;
export function issueLink(key) {
  if (!validIssueKey(key)) throw Error("Invalid Studio issue key");
  const [app, number] = typeof key === "number" ? ["desktop", key] : key.split("#");
  return `https://github.com/ax2/${appRepository(app)}/issues/${number}`;
}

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
      if (link && link[2].toLowerCase() === hostPrefix + link[1]) {
        const id = Number(link[1]);
        numbers.add(id);
        if (repository === desktop) numbers.add(migratedKey(id));
      }
      const child = /^- \[([a-z-]+#\d+)\]\((https:\/\/github\.com\/[^()\s]+)\)(?:[ \t]+|$)/.exec(line);
      if (repository === desktop && child && validIssueKey(child[1]) && child[2] === issueLink(child[1]))
        numbers.add(child[1]);
    }
  }
  return numbers;
}
