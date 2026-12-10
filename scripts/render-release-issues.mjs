import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function isLaterMilestone(milestone, tag) {
  const numberedVersion = /^v(\d+\.\d+\.\d+)(?:-[\w.-]+)?$/;
  const next = numberedVersion.exec(milestone)?.[1];
  const current = numberedVersion.exec(tag)?.[1];
  return Boolean(next && current && next.localeCompare(current, "en", { numeric: true }) > 0);
}

export function assertPublicationMilestone(tag, issues) {
  const open = issues.filter(issue =>
    !issue.pull_request && issue.state === "open" && issue.milestone?.title === tag);
  const unfinished = open.filter(issue => !issue.labels?.some(label => label.name === "type:release"));
  const extraReleaseIssues = open.length - unfinished.length > 1;
  const blockers = extraReleaseIssues ? open : unfinished;
  if (blockers.length) {
    const numbers = blockers.map(issue => issue.number).sort((a, b) => a - b).map(number => "#" + number);
    throw Error(`Cannot publish ${tag}: open milestone issues ${numbers.join(", ")}. Only one release tracking issue may remain open.`);
  }
}

export function assertBaseNotes(notes) {
  if (/^##[ \t]+(?:已完成 Issue|完成的 Issue|已知问题)(?:[ \t]+#+)?[ \t]*\r?$/m.test(notes)) {
    throw Error("Duplicate issue section. The release workflow generates the completed issues and known issues sections.");
  }
}

export function render(notes, plan, issues, tag) {
  assertBaseNotes(notes);
  if (!Array.isArray(plan.milestones) || !plan.milestones.length || !Array.isArray(plan.known)
      || !Array.isArray(plan.extraCompleted) || !plan.exclude || Array.isArray(plan.exclude))
    throw Error("Incomplete release issue plan");
  const byId = new Map(issues.filter(i => !i.pull_request).map(i => [i.number,i]));
  const done = i => i?.state === "closed" && i.state_reason === "completed";
  for (const id of plan.extraCompleted) if (!done(byId.get(id))) throw Error("Not completed: "+id);
  for (const [id,reason] of Object.entries(plan.exclude)) if (!byId.has(Number(id)) || !reason.trim()) throw Error("Invalid exclusion: "+id);
  const completed = [...byId.values()].filter(i => done(i) && !Object.hasOwn(plan.exclude,i.number)
    && (plan.milestones.includes(i.milestone?.title) || plan.extraCompleted.includes(i.number)));
  const known = new Set([...plan.known,...[...byId.values()].filter(i=>i.state==="open" && i.milestone?.title==="v0.0.0").map(i=>i.number)]);
  for (const id of Object.keys(plan.knownNotes ?? {})) if (!known.has(Number(id))) throw Error("Unlisted known issue: "+id);
  const knownRows = [...known].map(id => {
    const issue = byId.get(id);
    const note = plan.knownNotes?.[id];
    const milestone = issue?.milestone?.title;
    // A fix scheduled for a later release does not change this frozen installer.
    const fixedLater = done(issue) && typeof note === "string" && note.trim()
      && !plan.extraCompleted.includes(id) && !plan.milestones.includes(milestone)
      && isLaterMilestone(milestone, tag);
    if (issue?.state !== "open" && !fixedLater) throw Error(`Review stale known issue: ${id}`);
    return { ...issue, title: note || issue.title };
  });
  const lines = rows => rows.sort((a,b)=>a.number-b.number).map(i=>"- [#"+i.number+"](https://github.com/ax2/zicode-studio-desktop/issues/"+i.number+") "+i.title.replace(/[\r\n]/g," ")).join("\n");
  const body = notes.replace(
    /^# ZiCode Studio Desktop (v\S+)[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/,
    (heading, version) => version === tag ? "" : heading,
  ).trimEnd();
  return (body ? body+"\n\n" : "")+"## 已完成 Issue\n\n"+(lines(completed)||"本次无。")+"\n\n## 已知问题\n\n"+(lines(knownRows)||"本次未登记已知问题。")+"\n";
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [tag, source, output, mode, ...extra] = process.argv.slice(2);
  if (!/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(tag) || !source || !output ||
      (mode !== undefined && mode !== "--publish") || extra.length) {
    throw Error("Expected tag, source and output, with optional --publish");
  }
  const plan=JSON.parse(readFileSync("docs/releases/"+tag+".issues.json","utf8"));
  if(!plan.milestones.includes(tag))throw Error("Release milestone missing");
  const pages=JSON.parse(execFileSync("gh",["api","--paginate","--slurp","repos/ax2/zicode-studio-desktop/issues?state=all&per_page=100"],{encoding:"utf8",maxBuffer:32*1024*1024}));
  const issues = pages.flat();
  if (mode === "--publish") assertPublicationMilestone(tag, issues);
  writeFileSync(output, render(readFileSync(source, "utf8"), plan, issues, tag));
}
