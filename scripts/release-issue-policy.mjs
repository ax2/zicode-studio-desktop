export const ISSUE_MINIMUM = 10;

// This module is copied with the release verifier, so keep the identity table self-contained.
// Keys are the actual destination issue numbers. Pull requests and local issues
// share that sequence, so the old desktop IDs cannot be indexed by position.
export const desktop = "ax2/zicode-studio-desktop";
const transferred = {
  blog: {
    1: 1621, 2: 775, 3: 1464, 4: 1622, 5: 1623, 6: 1624, 7: 1625, 8: 1626,
    93: 276, 94: 278, 95: 281, 96: 282, 97: 283, 98: 1020, 99: 1021, 100: 1022,
    101: 1280, 102: 1442, 103: 1461, 104: 1462, 105: 1463, 106: 1506, 109: 776, 110: 971,
  },
  browser: {
    1: 14, 2: 17, 3: 19, 4: 78, 5: 1014, 6: 1655, 7: 1657, 8: 1676,
    140: 6, 141: 11, 142: 15, 143: 16, 144: 57, 145: 159, 146: 221, 147: 402,
    148: 432, 149: 445, 150: 453, 151: 460, 152: 472, 153: 766, 154: 767, 155: 1256,
    156: 1351, 157: 1356, 158: 1357, 159: 1358, 160: 1649, 161: 1650, 162: 1651, 163: 1652,
    164: 1653, 165: 1654, 166: 1656, 167: 1658, 168: 222, 169: 1355,
  },
  mail: {
    1: 117, 2: 135, 3: 1455, 4: 1456, 5: 1507, 6: 1509, 7: 1617, 8: 1618,
    9: 1619, 10: 1620, 128: 1457, 129: 1508, 130: 235, 131: 1092, 132: 1093, 133: 1094,
    134: 1095, 135: 1168, 136: 1264, 137: 1281, 138: 1303, 139: 1372, 140: 1458, 141: 1459,
    142: 1460, 143: 1510, 144: 1511, 145: 1513, 146: 207, 147: 114, 148: 217, 149: 237,
    150: 743,
  },
  notes: {
    1: 21, 153: 22, 154: 439, 155: 789, 156: 1254, 157: 1291, 158: 1304, 159: 1305,
    160: 1371, 161: 1512, 162: 1514, 163: 1515, 164: 1517, 165: 1518, 166: 245,
  },
  tools: {
    7: 425, 8: 1050, 9: 1088, 10: 1140, 11: 1279, 12: 1373, 13: 1374, 14: 1375,
    15: 1376, 16: 1377, 17: 1378, 18: 1380, 19: 1382, 20: 1497, 21: 1596, 22: 1612,
    23: 1672, 24: 1673, 25: 30, 26: 1040, 27: 1052, 28: 1057, 29: 1087, 30: 1381,
  },
  "visual-assets": {
    1: 38, 2: 42, 3: 44, 4: 46, 5: 47, 6: 50, 7: 286, 8: 1614,
    9: 1615, 10: 1616, 46: 48, 47: 39, 48: 40, 49: 41, 50: 43, 51: 256,
    52: 1143, 53: 1179, 54: 1283,
  },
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
const legacy = new Map(apps.flatMap(app =>
  Object.entries(transferred[app]).map(([number, id]) => [id, `${app}#${number}`])));
export const migratedKey = key => legacy.get(key) ?? key;

export function issueKey(repo, number) {
  const index = repositories.indexOf(repo);
  if (index < 0 || !Number.isSafeInteger(number) || number <= 0) throw Error("Invalid Studio issue");
  return index === 0 ? number : `${apps[index - 1]}#${number}`;
}

export function validIssueKey(key) {
  if (typeof key === "number") return Number.isSafeInteger(key) && key > 0;
  const match = typeof key === "string" && /^([a-z-]+)#([1-9]\d*)$/.exec(key);
  return Boolean(match && (apps.includes(match[1]) || match[1] === "sdk") && Number.isSafeInteger(Number(match[2])));
}

export const parseKey = id => /^[1-9]\d*$/.test(id) ? Number(id) : id;
// The affected project can differ from the repository that owns the fix.
export const issueProjects = {
  desktop: "桌面平台", browser: "浏览器", mail: "邮件", notes: "备忘",
  "visual-assets": "视觉中心", blog: "博客", tools: "工具中心", sdk: "Studio SDK",
};

function checkKnownProjects(tag, plan) {
  for (const field of ["knownProjects", "componentKnownNotes"]) {
    if (plan[field] !== undefined && (!plan[field] || typeof plan[field] !== "object" || Array.isArray(plan[field])))
      throw Error("Invalid release issue mapping: " + field);
  }
  for (const [id, project] of Object.entries(plan.knownProjects ?? {})) {
    const key = parseKey(id);
    if (!Number.isSafeInteger(key) || !plan.known.includes(key) ||
        typeof project !== "string" || !Object.hasOwn(issueProjects, project))
      throw Error("Invalid known issue project: " + id);
  }
  // Component notes describe the tested package. Never count or gate on its live backlog.
  for (const [key, note] of Object.entries(plan.componentKnownNotes ?? {})) {
    if (!independentReleases(tag) || !validIssueKey(key) || typeof note !== "string" || !note.trim())
      throw Error("Invalid component known issue: " + key);
  }
}

export function assertReleaseIssueScope(tag, plan) {
  checkKnownProjects(tag, plan);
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
