import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { desktop as repository, releaseRepositories, independentReleases, desktopIssues, assertReleaseIssueScope,
  issueKey, issueLink, migratedKey, parseKey, validIssueKey, displayKey, deliveryExclusion, ISSUE_MINIMUM,
  appRepository, issueProjects, publishedCompletionIssues } from "./release-issue-policy.mjs";

const compareIds = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });

// Keep frozen plans and their review keys readable after native GitHub issue transfers.
export function migratePlan(plan) {
  const keys = map => Object.fromEntries(Object.entries(map ?? {}).map(([key, value]) =>
    [migratedKey(parseKey(key)), value]));
  return { ...plan, known: plan.known.map(migratedKey), extraCompleted: plan.extraCompleted.map(migratedKey),
    exclude: keys(plan.exclude), knownNotes: keys(plan.knownNotes) };
}

function isLaterMilestone(milestone, tag) {
  const numberedVersion = /^v(\d+\.\d+\.\d+)(?:-[\w.-]+)?$/;
  const next = numberedVersion.exec(milestone)?.[1];
  const current = numberedVersion.exec(tag)?.[1];
  return Boolean(next && current && next.localeCompare(current, "en", { numeric: true }) > 0);
}

export function assertPublicationMilestone(tag, issues) {
  if (independentReleases(tag)) issues = desktopIssues(issues);
  const open = issues.filter(issue =>
    !issue.pull_request && issue.state === "open" && issue.milestone?.title === tag);
  const unfinished = open.filter(issue => !issue.labels?.some(label => label.name === "type:release"));
  const extraReleaseIssues = open.length - unfinished.length > 1;
  const blockers = extraReleaseIssues ? open : unfinished;
  if (blockers.length) {
    const numbers = blockers.map(issue => issue.number).sort(compareIds).map(displayKey);
    throw Error(`Cannot publish ${tag}: open milestone issues ${numbers.join(", ")}. Only one release tracking issue may remain open.`);
  }
}

export function assertBaseNotes(notes) {
  if (/^##[ \t]+(?:已完成 Issue|完成的 Issue|已知问题)(?:[ \t]+#+)?[ \t]*\r?$/m.test(notes)) {
    throw Error("Duplicate issue section. The release workflow generates the completed issues and known issues sections.");
  }
}


const sourceCommitPattern = /^[a-f0-9]{40}$/;


function reviewMapping(entries, field) {
  if (!entries || typeof entries !== "object" || Array.isArray(entries) ||
      Object.keys(entries).some(id => !validIssueKey(parseKey(id)))) {
    throw Error("Invalid release notes review " + field);
  }
  return Object.entries(entries);
}

function applyNotesReview(notes, plan, byId, completed, known, knownNotes, tag, frozenSource, review) {
  if (!review || review.version !== tag || !sourceCommitPattern.test(frozenSource ?? "") ||
      review.sourceCommit !== frozenSource) throw Error("Release notes review does not match the frozen source");

  for (const [number, text] of reviewMapping(review.addKnown, "addKnown")) {
    const id = migratedKey(parseKey(number));
    const issue = byId.get(id);
    const milestone = issue?.milestone?.title;
    if (!issue || (milestone !== "v0.0.0" && !isLaterMilestone(milestone, tag)) ||
      plan.known.includes(id) || typeof text !== "string" || !text.trim()) {
      throw Error("Invalid reviewed known issue: " + id);
    }
    known.add(id);
    knownNotes[id] = text;
  }

  for (const [number, edits] of reviewMapping(review.completeKnown, "completeKnown")) {
    const id = migratedKey(parseKey(number));
    const issue = byId.get(id);
    if (!plan.known.includes(id) || !issue || !Array.isArray(edits)) {
      throw Error("Invalid reviewed completion: " + id);
    }
    // Review only reconciles the original snapshot once the ordinary gates count this issue.
    if (issue.milestone?.title !== tag || !completed.includes(issue)) continue;
    known.delete(id);
    delete knownNotes[id];
    for (const edit of edits) {
      const { before, after } = edit ?? {};
      if (typeof before !== "string" || !before.trim() || typeof after !== "string" ||
        before === after || !notes.includes(before) || notes.indexOf(before) !== notes.lastIndexOf(before)) {
        throw Error("Reviewed release notes text does not match the frozen notes: " + id);
      }
      notes = notes.replace(before, () => after);
    }
  }
  assertBaseNotes(notes);
  return notes;
}

// Only accept a repository from the dedicated routing block. Arbitrary links in
// repro steps, comments or release prose must not move a host issue to an app.
function relatedProject(line) {
  return Object.keys(issueProjects).find(project => {
    const repo = appRepository(project);
    return line?.startsWith(`- 关联仓库 [${repo}](https://github.com/ax2/${repo})`);
  });
}

export function formatKnownIssues(rows) {
  const groups = new Map(Object.keys(issueProjects).map(project => [project, []]));
  for (const { number, title, project, related } of rows) {
    const host = typeof number === "number";
    const area = host ? project ?? relatedProject(related) ?? "desktop" : number.split("#")[0];
    const key = host ? `desktop#${number}` : number;
    const line = `- [${key}](${issueLink(number)}) ${title.replace(/[\r\n]/g, " ")}`;
    groups.get(area).push({ host, number, line });
  }
  const sections = [];
  for (const [area, group] of groups) {
    if (!group.length) continue;
    group.sort((a, b) => Number(a.host) - Number(b.host) || compareIds(a.number, b.number));
    sections.push(`### ${issueProjects[area]}\n\n${group.map(row => row.line).join("\n")}`);
  }
  return sections.join("\n\n");
}

export function render(notes, plan, issues, tag, { publish = false, releases = [], review, frozenSource } = {}) {
  assertBaseNotes(notes);
  if (!Array.isArray(plan.milestones) || !plan.milestones.length || !Array.isArray(plan.known)
      || !Array.isArray(plan.extraCompleted) || !plan.exclude || Array.isArray(plan.exclude))
    throw Error("Incomplete release issue plan");
  assertReleaseIssueScope(tag, plan);
  if (independentReleases(tag)) issues = desktopIssues(issues);
  const byId = new Map(issues.filter(i => !i.pull_request).map(i => [i.number,i]));
  const done = i => i?.state === "closed" && i.state_reason === "completed";
  for (const id of plan.extraCompleted) if (!done(byId.get(id))) throw Error("Not completed: "+id);
  for (const [id,reason] of Object.entries(plan.exclude)) if (!byId.has(parseKey(id)) || !reason.trim()) throw Error("Invalid exclusion: "+id);
  if (publish) assertPublicationMilestone(tag, issues);
  const checkDeliveries = isLaterMilestone(tag, "v0.8.18");
  const original = releases.find(release => release.tag_name === tag && !release.draft && release.published_at);
  const previous = releases.filter(release => release.tag_name !== tag &&
    (!original || release.published_at <= original.published_at));
  const published = publishedCompletionIssues(previous, repository);
  const completed = [...byId.values()].filter(i => done(i) && !Object.hasOwn(plan.exclude,i.number)
    && (plan.milestones.includes(i.milestone?.title) || plan.extraCompleted.includes(i.number))
    && (!checkDeliveries || !deliveryExclusion(i, published)));
  if (publish && checkDeliveries && !independentReleases(tag) && completed.length < ISSUE_MINIMUM) {
    const ids = completed.map(issue => issue.number).sort(compareIds).map(displayKey);
    throw Error(`Cannot publish ${tag}: ${completed.length} of ${ISSUE_MINIMUM} completed deliveries, ${ISSUE_MINIMUM - completed.length} missing. Counted: ${ids.join(", ") || "none"}.`);
  }
  const known = new Set([...plan.known,...[...byId.values()].filter(i=>i.state==="open" && i.milestone?.title==="v0.0.0").map(i=>i.number)]);
  const knownNotes = { ...plan.knownNotes };
  for (const id of Object.keys(knownNotes)) if (!known.has(parseKey(id))) throw Error("Unlisted known issue: "+id);
  if (review !== undefined) {
    if (!publish) throw Error("Release notes review requires the verified candidate publication path");
    notes = applyNotesReview(notes, plan, byId, completed, known, knownNotes, tag, frozenSource, review);
  }
  const knownRows = [...known].map(id => {
    const issue = byId.get(id);
    const note = knownNotes[id];
    const milestone = issue?.milestone?.title;
    // A fix scheduled for a later release does not change this frozen installer.
    const fixedLater = done(issue) && typeof note === "string" && note.trim()
      && !plan.extraCompleted.includes(id) && !plan.milestones.includes(milestone)
      && isLaterMilestone(milestone, tag);
    if (issue?.state !== "open" && !fixedLater) throw Error(`Review stale known issue: ${id}`);
    return { ...issue, title: note || issue.title, project: plan.knownProjects?.[id] };
  });
  for (const [number, title] of Object.entries(plan.componentKnownNotes ?? {}))
    knownRows.push({ number, title });
  const lines = rows => rows.sort((a,b)=>compareIds(a.number,b.number)).map(i=>`- [${displayKey(i.number)}](${issueLink(i.number)}) ${i.title.replace(/[\r\n]/g," ")}`).join("\n");
  const body = notes.replace(
    /^# ZiCode Studio Desktop (v\S+)[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/,
    (heading, version) => version === tag ? "" : heading,
  ).trimEnd();
  const knownText = isLaterMilestone(tag, "v0.8.25") ? formatKnownIssues(knownRows) : lines(knownRows);
  return (body ? body+"\n\n" : "")+"## 已完成 Issue\n\n"+(lines(completed)||"本次无。")+"\n\n## 已知问题\n\n"+(knownText||"本次未登记已知问题。")+"\n";
}

function readGitHubRows(endpoint, projection, sourceRepo = repository) {
  // Keep large issue bodies and attachments out of the release process and its error output.
  try {
    const result = execFileSync("gh", ["api", "--paginate",
      `repos/${sourceRepo}/${endpoint}`, "--jq", projection],
      { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    return result.trimEnd().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  } catch (error) {
    const detail = error.stderr?.toString().trim().slice(0, 300) || error.code || "invalid response";
    throw Error(`Cannot read GitHub release inputs for ${endpoint}: ${detail}`);
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [tag, source, output, mode, ...extra] = process.argv.slice(2);
  if (!/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(tag) || !source || !output ||
      (mode !== undefined && mode !== "--publish") ||
      (extra.length && (mode !== "--publish" || extra.length !== 3 || extra[0] !== "--review" ||
        !extra[1] || !sourceCommitPattern.test(extra[2]) ||
        process.env.RELEASE_CREATE_CANDIDATE_TAG !== "true"))) {
    throw Error("Expected tag, source and output, with optional --publish or candidate --publish --review");
  }
  const plan=JSON.parse(readFileSync("docs/releases/"+tag+".issues.json","utf8"));
  if(!plan.milestones.includes(tag))throw Error("Release milestone missing");
  const issues = releaseRepositories(tag).flatMap(repo => readGitHubRows("issues?state=all&per_page=100",
    `.[] | select(.pull_request == null) | {number, title, state, state_reason,
      milestone: {title: .milestone.title}, labels: [.labels[] | {name}],
      related: ((.body // "" | split("<!-- studio-code-repos -->")[1] // "") |
        split("\\n") | map(select(startswith("- 关联仓库 ["))) | .[0] // "" | .[0:160])} | @json`, repo)
    .map(issue => ({ ...issue, number: issueKey(repo, issue.number) })));
  const releases = isLaterMilestone(tag, "v0.8.18")
    ? readGitHubRows("releases?per_page=100", ".[] | select(.draft == false) | {tag_name, published_at, body} | @json")
    : [];
  const [, reviewPath, frozenSource] = extra;
  const review = reviewPath ? JSON.parse(readFileSync(reviewPath, "utf8")) : undefined;
  writeFileSync(output, render(readFileSync(source, "utf8"), migratePlan(plan), issues, tag, {
    publish: mode === "--publish", releases, review, frozenSource,
  }));
}
