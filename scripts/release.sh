#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

usage() {
  echo "Usage: $0 <version>"
  echo "Example: $0 0.1.6  (or: $0 v0.1.6)"
}

if [[ $# -ne 1 ]]; then
  usage
  exit 1
fi

RAW_VERSION="$1"
VERSION="${RAW_VERSION#v}"
TAG="v$VERSION"

if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]]; then
  echo "Invalid version: $RAW_VERSION"
  echo "Expected: 0.1.6 or v0.1.6 (supports prerelease/build suffixes)"
  exit 1
fi

# Windows MSI only accepts numeric prerelease identifiers up to 65535. Keep
# the human-readable prerelease in the Git tag, but encode the app version so
# the same release can be bundled for every target.
APP_VERSION="$VERSION"
if [[ "$VERSION" =~ ^([0-9]+\.[0-9]+\.[0-9]+)-(alpha|beta|rc)\.([0-9]+)$ ]]; then
  BASE_VERSION="${BASH_REMATCH[1]}"
  PRE_RELEASE="${BASH_REMATCH[2]}"
  PRE_NUMBER="${BASH_REMATCH[3]}"
  case "$PRE_RELEASE" in
    alpha) PRE_OFFSET=30000 ;;
    beta) PRE_OFFSET=10000 ;;
    rc) PRE_OFFSET=20000 ;;
  esac
  ENCODED_PRE_NUMBER=$((PRE_OFFSET + 10#$PRE_NUMBER))
  if (( ENCODED_PRE_NUMBER > 65535 )); then
    echo "Prerelease number is too large for Windows MSI: $VERSION"
    exit 1
  fi
  APP_VERSION="$BASE_VERSION-$ENCODED_PRE_NUMBER"
fi

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Not inside a git repository."
  exit 1
fi

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [[ "$CURRENT_BRANCH" == "HEAD" ]]; then
  echo "Detached HEAD is not supported for release."
  exit 1
fi

bun scripts/check-release-repository.mjs --local

ensure_clean_worktree() {
  local phase="$1"
  local status
  status="$(git status --porcelain=v1 --untracked-files=all)"
  if [[ -n "$status" ]]; then
    echo "Working tree is not clean ($phase), including untracked files. Commit or move project changes before release."
    exit 1
  fi
}
ensure_clean_worktree "before release gates"
bun scripts/check-release-notes-inputs.mjs "$TAG" windows true
node scripts/studio-release-sources.mjs check "$TAG"

if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "Tag already exists locally: $TAG"
  exit 1
fi

REMOTE_TAG="$(git ls-remote --tags origin "refs/tags/$TAG")"
if [[ -n "$REMOTE_TAG" ]]; then
  echo "Tag already exists on origin: $TAG"
  exit 1
fi

echo "Running release gates (unit tests, typecheck, lint, design)..."
bun run test
bun run typecheck
bun run lint
bun run check:design
echo "Release gates passed."
ensure_clean_worktree "after release gates"

update_versions() {
echo "Updating app versions to $APP_VERSION (release tag: $TAG)..."
PI_RELEASE_VERSION="$APP_VERSION" bun run - <<'EOF'
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const version = process.env.PI_RELEASE_VERSION;
if (!version) throw new Error("PI_RELEASE_VERSION env var not set");
const root = process.cwd();

const jsonFiles = [
  resolve(root, "src-tauri", "tauri.conf.json"),
  resolve(root, "package.json"),
];

for (const file of jsonFiles) {
  const content = JSON.parse(readFileSync(file, "utf8"));
  if (content.version === version) continue;
  content.version = version;
  writeFileSync(file, JSON.stringify(content, null, 2) + "\n");
}

const cargoPath = resolve(root, "src-tauri", "Cargo.toml");
const cargo = readFileSync(cargoPath, "utf8");
const section = cargo.match(/^\[package\][^\r\n]*\r?\n[\s\S]*?(?=^\[|(?![\s\S]))/m);
const field = /^(version[ \t]*=[ \t]*")([^"]+)(")/m;
if (!section || !field.test(section[0])) throw new Error("Missing [package].version in src-tauri/Cargo.toml");
const block = section[0].replace(field, (_all, start, _old, end) => start + version + end);
if (block !== section[0]) writeFileSync(cargoPath,cargo.slice(0,section.index)+block+cargo.slice(section.index+section[0].length));
EOF

echo "Regenerating bun.lock..."
bun install --lockfile-only

echo "Refreshing src-tauri/Cargo.lock..."
# Cargo.lock contains a `zicode-studio-desktop` entry whose version tracks
# Cargo.toml. Run `cargo update -p zicode-studio-desktop` so the lockfile is in sync with the bumped
# Cargo.toml *before* we commit, otherwise the next local cargo invocation
# will leave a dirty Cargo.lock behind after the release commit is pushed.
# Ensure ~/.cargo/bin is on PATH (rustup default install location), since
# `bun run release` is often launched from a shell where it isn't sourced.
CARGO_BIN=""
if command -v cargo >/dev/null 2>&1; then
  CARGO_BIN="cargo"
elif [[ -x "$HOME/.cargo/bin/cargo" ]]; then
  CARGO_BIN="$HOME/.cargo/bin/cargo"
fi
if [[ -n "$CARGO_BIN" ]]; then
  ( cd src-tauri && "$CARGO_BIN" update -p zicode-studio-desktop --offline >/dev/null 2>&1 \
      || "$CARGO_BIN" update -p zicode-studio-desktop >/dev/null 2>&1 \
      || true )
else
  echo "  (cargo not found; skipping Cargo.lock refresh)"
fi
}

if bun run scripts/check-release-version.js "$TAG" >/dev/null 2>&1; then
  echo "Application versions and lockfile already match $TAG; using the frozen commit."
else
  update_versions
fi

echo "Checking release tag and application versions..."
bun run scripts/check-release-version.js "$TAG"

echo "Committing release version bump..."
git add src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock package.json bun.lock
if ! git diff --cached --quiet; then git commit -m "chore(release): $TAG"; fi

echo "Creating tag $TAG..."
git tag "$TAG"

echo "Pushing branch ($CURRENT_BRANCH) and tag ($TAG)..."
git push origin "$CURRENT_BRANCH"
git push origin "$TAG"

echo
echo "Release pushed successfully:"
echo "  branch: $CURRENT_BRANCH"
echo "  tag:    $TAG"
