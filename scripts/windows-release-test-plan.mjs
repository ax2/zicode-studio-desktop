import { spawnSync } from "node:child_process";
import { TextDecoder, parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { assertReleaseNotesInputs } from "./check-release-notes-inputs.mjs";
import { parseWithoutDuplicateKeys } from "./strict-json-keys.mjs";
import { verifiedReleaseVersionPaths } from "./windows-release-version-metadata.mjs";

const commitSha = /^(?!0{40}$)[0-9a-f]{40}$/i;
const rawHeader = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([ADMT])$/;
const regularModes = new Set(["100644", "100755"]);
export const blogFrontendTestFiles = Object.freeze([
  "frontend/src/features/blog/Blog.test.tsx",
  "frontend/src/features/blog/LocalSiteBuild.test.tsx",
  "frontend/src/features/blog/article.test.ts",
]);
const blogTestFiles = [
  ...blogFrontendTestFiles,
  "src-tauri/src/blog_workspace/astro_build/tests.rs",
  "src-tauri/src/blog_workspace.rs",
];
const blogTests = ["blog.frontend", "blog.rust", "blog.windows-astro-publication"];
const notesDirectory = "frontend/src/features/notes";
export const notesFrontendTestFiles = Object.freeze([
  "attachment-recovery.test.ts",
  "desktop-draft-repository.test.ts",
  "desktop-shortcut-repository.test.ts",
  "draft-copy.test.tsx",
  "editor-conflict.test.tsx",
  "editor-save-scope.test.ts",
  "incoming-draft.test.ts",
  "NotePreviewOutline.test.tsx",
  "NoteSourceDetails.test.tsx",
  "NoteTreeItem.test.tsx",
  "note-content-i18n.test.tsx",
  "note-markdown-formatting.test.tsx",
  "note-move-shortcuts.test.ts",
  "note-quick-access.test.tsx",
  "note-recovery-layout.test.tsx",
  "note-selection-scope.test.tsx",
  "note-wikilink-selection.test.tsx",
  "notebook-layout.test.tsx",
  "notes.test.tsx",
  "tray-pinned-notes.test.ts",
  "tree-navigation.test.tsx",
].map(file => `${notesDirectory}/${file}`).concat([
  "frontend/src/features/settings/NotesSyncConflictsReview.test.tsx",
  "frontend/src/features/settings/NotesSyncHistory.test.tsx",
  "frontend/src/features/settings/NotesSyncRunControl.test.tsx",
  "frontend/src/features/settings/NotesSyncTab.test.tsx",
]));
const notesPath = /^frontend\/src\/features\/notes\/.+\.[jt]sx?$/;
const mailDirectory = "frontend/src/features/mail";
export const mailFrontendTestFiles = Object.freeze([
  "AlibabaInbox.test.tsx",
  "CachedMailSearch.test.tsx",
  "GmailInbox.test.tsx",
  "MailAccountManagement.test.tsx",
  "MailAccountTree.test.tsx",
  "MailAttachments.test.tsx",
  "MailBody.test.tsx",
  "MailDelivery.test.tsx",
  "MailDisconnect.test.tsx",
  "MailInboxLayout.test.tsx",
  "MailMessageActions.test.tsx",
  "MailSettings.test.tsx",
  "mail.test.tsx",
].map(file => `${mailDirectory}/${file}`));
const mailPath = /^frontend\/src\/features\/mail\/[a-zA-Z0-9][a-zA-Z0-9_.-]*\.tsx?$/;
const frontendTestPath = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const blogPath =
  /^(?:frontend\/src\/features\/blog\/.+\.(?:[jt]sx?|css)|src-tauri\/src\/blog_workspace(?:\.rs|\/.+\.(?:rs|mjs))|public\/native\/plugins\/blog-app\.css)$/;
const sharedPath =
  /^(?:\.github\/|\.cargo\/|package\.json$|bun\.lock$|tsconfig[^/]*\.json$|vitest\.config\.|extensions\/|public\/native\/(?:app\.js$|transport\/)|frontend\/src\/shared\/|src-tauri\/(?:resources\/|permissions\/|Cargo\.(?:toml|lock)$|tauri[^/]*\.json$|build\.rs$|src\/(?:main\.rs$|host_[^/]+|native_pi_manager[^/]*)))/;

function git(cwd, args) {
  const result = spawnSync("git", ["--no-replace-objects", "--no-lazy-fetch", ...args], {
    cwd,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout);
  } catch {
    return null;
  }
}

function readChanges(cwd, baselineCommit, candidateCommit) {
  // Compare the two shipped trees even when releases were cut from diverged branches.
  // Disable rename detection so both endpoints of any move are always classified.
  const diff = git(cwd, [
    "diff", "--raw", "--no-abbrev", "--no-ext-diff", "--no-renames", "--no-relative", "--ignore-submodules=none",
    "-z", baselineCommit, candidateCommit, "--",
  ]);
  if (diff === null) return null;
  if (diff === "") return [];
  const parts = diff.split("\0");
  if (parts.pop() !== "" || parts.length % 2 !== 0) return null;

  const changes = [];
  for (let i = 0; i < parts.length; i += 2) {
    const header = parts[i].match(rawHeader);
    const path = parts[i + 1];
    if (!header || !path) return null;
    const [, oldMode, newMode, oldBlob, newBlob, status] = header;
    const regular = (status === "A" || regularModes.has(oldMode)) &&
      (status === "D" || regularModes.has(newMode));
    const plainFile = (status === "A" || oldMode === "100644") && (status === "D" || newMode === "100644");
    changes.push({ path, status, regular, plainFile, modeChanged: status === "M" && oldMode !== newMode, oldBlob, newBlob });
  }
  return changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function exactCommit(cwd, value) {
  if (typeof value !== "string" || !commitSha.test(value)) return null;
  const sha = value.toLowerCase();
  return git(cwd, ["cat-file", "-t", sha])?.trim() === "commit" ? sha : null;
}

export function isWindowsReleaseVersionOnly(cwd, before, after) {
  const changes = readChanges(cwd, before, after);
  if (changes === null) return false;
  const paths = new Set(verifiedReleaseVersionPaths(changes, sha => git(cwd, ["cat-file", "blob", sha]), {
    windowsVersionBounds: true,
  }));
  // Release notes can accompany the four synchronized versions. Every other
  // changed file keeps the ordinary Windows Cargo check.
  return paths.size > 0 && changes.every(({ path, regular, modeChanged, status }) =>
    paths.has(path) || (regular && !modeChanged && (status === "A" || status === "M") &&
      /^docs\/releases\/v\d+\.\d+\.\d+\.(?:issues\.json|md)$/.test(path)));
}

function verifiedReleaseNotesPaths(cwd, changes, versionPaths) {
  if (!versionPaths.has("src-tauri/tauri.conf.json")) return [];
  try {
    const read = sha => git(cwd, ["cat-file", "blob", sha]);
    const config = changes.find(({ path }) => path === "src-tauri/tauri.conf.json");
    const tag = `v${JSON.parse(read(config.newBlob)).version}`;
    const markdown = `docs/releases/${tag}.md`;
    const issueSnapshot = `docs/releases/${tag}.issues.json`;
    const notes = changes.find(({ path }) => path === markdown);
    const issues = changes.find(({ path }) => path === issueSnapshot);
    if (![notes, issues].every(change => change?.regular && !change.modeChanged &&
        (change.status === "A" || change.status === "M"))) return [];
    const notesText = read(notes.newBlob);
    const issuesText = read(issues.newBlob);
    if (!notesText?.trim() || !issuesText?.trim()) return [];
    assertReleaseNotesInputs(tag, notesText, parseWithoutDuplicateKeys(issuesText), { platform: "windows" });
    return [issueSnapshot, markdown];
  } catch {
    return [];
  }
}

// The caller obtains the last public release commit and the frozen candidate commit.
// This observer only uses local Git objects and emits fixed test identities, not commands.
export function planWindowsReleaseTests({ baseline, candidate, forceFull = false, cwd = process.cwd() }) {
  const baselineCommit = exactCommit(cwd, baseline);
  const candidateCommit = exactCommit(cwd, candidate);
  const reasons = [];
  const modules = new Set();
  if (forceFull) reasons.push({ code: "forced-full" });
  if (!baselineCommit) reasons.push({ code: "unverified-baseline" });
  if (!candidateCommit) reasons.push({ code: "unverified-candidate" });

  const changes = baselineCommit && candidateCommit ? readChanges(cwd, baselineCommit, candidateCommit) : null;
  if (baselineCommit && candidateCommit && changes === null) reasons.push({ code: "unreadable-diff" });
  if (changes?.length === 0) reasons.push({ code: "empty-diff" });
  const versionPaths = new Set(verifiedReleaseVersionPaths(
    changes ?? [],
    sha => git(cwd, ["cat-file", "blob", sha]),
  ));
  const notesPaths = new Set(verifiedReleaseNotesPaths(cwd, changes ?? [], versionPaths));
  for (const { path, regular, plainFile, modeChanged } of changes ?? []) {
    if (versionPaths.has(path) || notesPaths.has(path)) continue;
    if (!regular || modeChanged) reasons.push({ code: "file-type-or-mode-change", path });
    else if (sharedPath.test(path)) reasons.push({ code: "shared-or-platform-change", path });
    else if (blogPath.test(path)) modules.add("blog");
    else if (notesPath.test(path)) modules.add("notes");
    else if (mailPath.test(path) && plainFile) modules.add("mail");
    else reasons.push({ code: "unmapped-change", path });
  }
  if (versionPaths.size > 0 && modules.size === 0) reasons.push({ code: "no-mapped-product-change" });
  if (modules.size > 1) reasons.push({ code: "multiple-mapped-modules" });
  const mail = modules.has("mail");
  if (reasons.length === 0) {
    const notes = modules.has("notes");
    const expected = mail ? mailFrontendTestFiles : notes ? notesFrontendTestFiles : blogTestFiles;
    const paths = mail ? [mailDirectory] : notes
      ? [notesDirectory, "frontend/src/features/settings"]
      : expected;
    const tree = git(cwd, ["ls-tree", "-r", "-z", candidateCommit, "--", ...paths]);
    if (tree === null) reasons.push({ code: "unreadable-test-inventory" });
    else {
      const entries = new Map(tree.split("\0").flatMap(entry => {
        const match = entry.match(/^(\d{6}) (blob|commit) [0-9a-f]{40}\t(.+)$/s);
        return match ? [[match[3], match[2] === "blob" ? match[1] : null]] : [];
      }));
      for (const path of expected) {
        const mode = entries.get(path);
        if (mail ? mode !== "100644" : !regularModes.has(mode)) {
          reasons.push({ code: "missing-mapped-test-source", path });
        }
      }
      if (mail || notes) {
        for (const path of entries.keys()) {
          const inScope = mail ? path.startsWith(`${mailDirectory}/`) :
            path.startsWith(`${notesDirectory}/`) || path.startsWith("frontend/src/features/settings/NotesSync");
          if (inScope && frontendTestPath.test(path) && !expected.includes(path)) {
            reasons.push({ code: "unmapped-test-source", path });
          }
        }
      }
    }
  }

  const full = reasons.length > 0;
  if (!full) reasons.push({ code: "mapped-module-only" });
  for (const path of versionPaths) reasons.push({ code: "release-version-metadata-only", path });
  for (const path of notesPaths) reasons.push({ code: "release-notes-input-only", path });
  return {
    schemaVersion: 1,
    baselineCommit,
    candidateCommit,
    mode: full ? "full" : "targeted",
    reasons,
    changes: changes?.map(({ path, status }) => ({ path, status })) ?? null,
    modules: [...modules],
    tests: full ? ["release.full"] : mail ? ["mail.frontend"] : modules.has("notes") ? ["notes.frontend"] : blogTests.slice(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      baseline: { type: "string" },
      candidate: { type: "string" },
      full: { type: "boolean" },
    },
  });
  const plan = planWindowsReleaseTests({
    baseline: values.baseline,
    candidate: values.candidate,
    forceFull: values.full,
  });
  console.log(JSON.stringify(plan, null, 2));
}
