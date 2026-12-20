# Module split and modularization plan

This plan reduces the largest ZiCode Studio Desktop source files and prevents
new work from making them larger. The goal is not line-count golf; the goal is
deeper modules with narrow responsibilities, stable interfaces, and smaller
files that are easier for humans and agents to navigate.

## Current large-file inventory

Run this from the repository root in PowerShell to find the largest tracked Rust, frontend, shell, and extension sources in the current checkout. The report includes their tests. It skips packaged vendors and generated output. The previous table was a July snapshot and is available in this file's history.

```powershell
$roots = @('src-tauri/src', 'frontend/src', 'public', 'extensions')
git ls-files -- $roots | Where-Object {
    $_ -match '\.(rs|tsx?|[cm]?js|jsx|css|html)$' -and
    $_ -notmatch '^(public/(native/react/|vendor/|style\.bundle\.css$)|extensions/dist/)'
} | ForEach-Object {
    if ([IO.File]::Exists($_)) {
        [PSCustomObject]@{ Lines = [IO.File]::ReadAllLines($_).Length; Path = $_ }
    }
} | Where-Object Lines -gt 500 | Sort-Object -Property @{Expression='Lines';Descending=$true},Path
```

At `c60f92dd`, 70 of 703 Rust source files exceeded 500 lines. The Host server root contained 9,343 lines, including 2,174 lines of inline tests. The number helps prioritize a review. Choose an extraction by behavior, callers, and validation cost. The first two extractions are tracked in [#777](https://github.com/ax2/zicode-studio-desktop/issues/777). Router, command, registry, storage, test and lint boundaries are tracked in [#778](https://github.com/ax2/zicode-studio-desktop/issues/778). Compare actual product builds in [#549](https://github.com/ax2/zicode-studio-desktop/issues/549) before changing the release profile or introducing internal crates.

## Success criteria

1. New feature code normally lands in a focused module, not in existing large files.
2. `public/native/app.js` remains an orchestrator only: imports modules, wires dependencies, and owns app-level lifecycle.
3. CSS is organized by feature/component and imported by `public/style.css`; `style.css` contains only reset, global layout, and imports.
4. Rust files expose small modules around data access, protocol routing, process lifecycle, and Tauri commands.
5. Any file above 500 lines has an explicit reason to stay large or an active extraction plan.
6. Refactors are behavior-preserving and covered by existing/new tests.

## Guardrails for future work

- Do not add unrelated logic to a file just because it already has nearby DOM elements or state.
- If a change adds more than about 50 lines to an existing file, first consider a new module.
- If the target file is already over 500 lines, prefer extraction before extension.
- Keep side effects out of module top-level code. Export `setup*`, `create*`, or class APIs and call them from the orchestrator.
- Prefer small dependency objects over importing global mutable state.
- Move tests with the behavior they verify; split test files when the implementation splits.

## Proposed frontend module boundaries

### `public/native/app.js`

Current role: bootstrap, dependency creation, DOM lookup, routing, runtime event handling, composer/model state, settings/sidebar/file-browser wiring.

Target role: app composition root only.

The [file result panel](../public/native/workspace/file-result-panel.js) owns
the Files, Artifacts, and Changes views, including file navigation and tool
diffs. The app wires the workspace gateways and activates Chat when another
surface opens the panel.

Extract in this order:

1. **DOM references**
   - New module: `public/native/app-dom.js`
   - Exports: `getAppDom()`
   - Owns all `document.getElementById` / `querySelector` calls and required-element validation.

2. **Model and thinking selection**
   - Existing related module: `public/native/thinking-effort-control.js`
   - New module if needed: `public/native/model-selector.js`
   - Owns model dropdown state, context window selection, thinking level state.

3. **Runtime event handling**
   - New module: `public/native/runtime-event-controller.js`
   - Exports: `createRuntimeEventController(deps)`
   - Owns frame/event dispatch, message rendering calls, token/cost updates, queue rendering hooks.

4. **Session bootstrap/navigation coordination**
   - New module: `public/native/session-bootstrap-controller.js`
   - Owns provisional target reconciliation, store creation/reduction wiring, route replacement, navigation generation.

5. **Composer orchestration**
   - Existing modules: `composer-submit.js`, `composer-images.js`, `composer-slash-menu.js`
   - New module: `public/native/composer-controller.js`
   - Owns composer setup across submit, slash commands, images, queued messages, abort/send button state.

Expected result: `app.js` drops below ~350 lines and reads as a dependency graph.

### `public/native/session-sidebar.js`

Current role: localStorage persistence, cache, grouping/sorting, rendering, event handling, load retries, cross-project open behavior.

Extract in this order:

1. **Persistence and cache**
   - New module: `public/native/session-sidebar-storage.js`
   - Exports localStorage helpers, cache read/write, favorites/archive/unread state helpers.

2. **Grouping and sorting**
   - New module: `public/native/session-sidebar-model.js`
   - Exports pure functions: normalize sessions, group projects, sort sections, derive visible sessions.

3. **Rendering**
   - New module: `public/native/session-sidebar-render.js`
   - Exports render functions that accept view models and callbacks.

4. **Interactions**
   - New module: `public/native/session-sidebar-actions.js`
   - Owns rename, archive/favorite toggles, load-more, retry, project collapse, cross-project open.

Expected result: `session-sidebar.js` becomes a ~250-line controller class that composes storage/model/render/actions.

### `public/style.css` and feature CSS

Current role: imports plus remaining global and feature styles.

Target role: CSS entrypoint, reset, global shell layout only.

Extract in this order:

1. **App shell/layout**
   - New module: `public/app-shell.css` or `public/native/app-shell.css`
   - Contains `.app-layout`, `.main`, base panels, header/input area layout.

2. **Composer styles**
   - New module: `public/native/composer.css`
   - Contains chat form, input, buttons, model dropdown if not already separated.

3. **Shared primitives already in design system**
   - Move reusable button/card/panel rules into `public/design-system.css` if they are generic.
   - Keep feature-specific rules in feature CSS.

4. **Remaining feature blocks**
   - Move each clearly labeled section into the matching feature stylesheet.

Expected result: `style.css` is mostly imports plus reset/base rules and stays below ~400 lines.

### `public/index.html`

Current role: complete app shell markup, all overlays/modals/settings panels.

Target role: minimal static app shell with feature templates kept close to their feature.

Options, in preferred order:

1. **HTML `<template>` sections**
   - Keep templates in `index.html` only when they are tiny and shared.
   - Move large feature templates to JS render modules when behavior already owns rendering.

2. **Feature-owned DOM construction**
   - Settings, command palette, LAN QR, dialogs, package browser, and cost dashboard should own or validate their own markup in their setup modules.

3. **No framework requirement**
   - Use vanilla DOM helpers or template strings inside feature modules; do not introduce a frontend framework just to split HTML.

Expected result: `index.html` contains only persistent landmarks: sidebar root, header root, messages root, composer root, and overlay roots.

### Other frontend candidates

- `public/native/cost-dashboard-render.js`: split data shaping, chart/table rendering, and empty/error states.
- `public/native/settings-config.js`: split schema/model parsing, form rendering, save-status binding, and package-specific config editors.
- `public/components/super-agent-runtime.js`: split runtime state machine, UI rendering, and event adapters.
- `public/ui/message-renderer.js`: split message view model creation, markdown rendering integration, attachments/tool/thinking sub-renderers.

## Proposed Rust module boundaries

### `src-tauri/src/host_server.rs`

Current role: HTTP server bootstrap, WebSocket upgrade, host protocol frame parsing, request dispatch, runtime bridge.

Extract in this order:

1. `src-tauri/src/host_server/http.rs` — HTTP routes and static/bootstrap responses.
2. `src-tauri/src/host_server/ws.rs` — WebSocket accept loop, connection lifecycle, frame send/receive.
3. `src-tauri/src/host_server/protocol.rs` — request/response/event structs and serde helpers.
4. `src-tauri/src/host_server/dispatch.rs` — host RPC dispatch to data/control/runtime managers.

Keep `host_server.rs` as the public facade that constructs and starts the server.
The LAN and public HTTP authentication middleware lives in
`host_server/http_access.rs`. The facade wires each middleware to its listener.
Shutdown signals, draining, and final listener cleanup live in `host_server/lifecycle.rs`.
Session listing, backup export and restore live in `host_server/session_routes.rs`.
Single-note operations and attachment transfer live in `host_server/notes_entry_routes.rs`.
Folder, external file, and single Markdown imports live in `host_server/notes_import_routes.rs`.
Their isolated Host preview and confirmation test lives next to those routes.
Web capture and preview share `host_server/notes_capture_routes.rs`, including the
Notes network grant and workspace-scoped duplicate check. Its `source.rs` owns
URL validation, redirect and response limits, and Markdown extraction.

This [#778](https://github.com/ax2/zicode-studio-desktop/issues/778) step reduced
`host_server.rs` from 7,088 lines at `ba0327eb` to 6,379. The web routes occupy
156 lines, the source module 374 and the isolated HTTP regression 129. The
file import routes and tests occupy 242 and 275 lines. The Host still owns
listener setup, route composition and cross-domain tests. Keep extracting by
request family. The Notes vault now checks its sync module for dead code in
production builds. The sync repository uses both transaction paths, with and
without a new baseline.

The next [#778](https://github.com/ax2/zicode-studio-desktop/issues/778) step
at `bb97bfb8` moved the shared scene and storage grant, workspace query and
HTTP error mapping to `host_server/notes_storage.rs` (69 lines). The Host
facade now has 6,320 lines. The attachment routes retain their 8 MiB request
limit. An isolated HTTP test alongside the routes checks the 5 MiB decoded
limit, workspace isolation, response headers and the effect of revoking storage.

`notes_vault/attachments.rs` now owns attachment validation, storage and
retrieval (91 to 181 lines). Uploads, imports and reads share a single table
of canonical extensions and MIME types. Uploading a JPEG accepts `.jpeg`,
while saved attachment IDs still require `.jpg`. Backup and trash round trips
live in `notes_vault/attachments/tests.rs`. This reduced `notes_vault.rs`
from 2,213 to 2,011 lines.

At `a4b21885`, the next #778 step moved notebook creation, hierarchy
updates, subtree deletion, listing and metadata access into
`notes_vault/notebooks.rs` (226 lines). The six tests in
`notes_vault/notebooks/tests.rs` (221 lines) include reopening the vault
after renaming a notebook, changing its parent and adding a note. Deletion
still uses the existing trash transaction. The vault facade dropped from
2,011 to 1,618 lines.

The #778 step based on `51238cff` moved individual note operations into
`notes_vault/entries.rs` (220 lines). Saves, moves and deletions share a
version check. Saving still compares the bytes on disk again before writing,
and moves still commit through the existing transaction. The tests in
`notes_vault/entries/tests.rs` (167 lines) cover reopening, source metadata,
stale versions and the change log. The facade dropped from 1,618 to 1,308
lines.

After the Unicode snippet fix (#1401), the #778 step based on `ddf423cd`
moved live listing, snippet generation, source deduplication and diagnostic
index rebuilding into `notes_vault/index.rs` (248 lines). Search still reads
the vault directly; the diagnostic index is not a cache for search.
`notes_vault/index/tests.rs` (97 lines) covers Unicode matches and reopening
a vault with a malformed note and an orphan attachment directory. The facade
dropped from 1,362 to 1,057 lines. Shared types, validation, Markdown import,
Astro publishing and cross-module tests remain there.

The #778 step based on `60728b3b` extracted shared ID, title, icon, tag,
content and source checks plus import title and newline normalization into
`notes_vault/validation.rs` (125 lines). Its tests (108 lines) distinguish
character limits from UTF-8 byte limits and check the reopened vault after
rejected writes. The facade dropped from 1,057 to 946 lines. Shared types,
Markdown import, Astro publishing and cross-module tests remain there.

At `d11d2d73`, #778 separated synchronization recovery from installation.
`notes_vault/sync/transaction.rs` (534 to 315 lines) keeps preparation,
installation, backup verification and the durable commit. Its 229-line
`transaction/recovery.rs` owns journal validation, rollback, completion
and cleanup. The existing `transaction::recover` entry is shared by sync
and workspace open. Tests cover external edits on both sides of commit,
including another attempt to open a workspace after rollback stops.

Starting from `917f0581`, #778 separated duplicate comparison from import review.
`notes_vault/import_review.rs` (552 to 299 lines) keeps the bounded vault
scan, conflict matching, confirmation digest and skip decisions. Its private
`import_review/comparison.rs` (144 lines) normalizes notebook paths, note
links, newlines and attachment references for comparison. Its test checks
that repeated references read an attachment once and that an unreadable
attachment prevents a content match. The existing Markdown and JEX tests
moved to `import_review/tests.rs` (152 lines). Markdown review now reopens
the vault before checking duplicates and remapped links.

The vault integration tests moved to `notes_vault/tests.rs` (462 lines).
All 12 test names still use the `notes_vault::tests::` prefix. The
Astro publication test retains its explicit dependency download opt-in.
This reduces `notes_vault.rs` from 713 to 259 lines without changing
production code. It retains shared types, Markdown import, Astro publishing
and atomic writes.

The sync conflict tests now group edit/delete and purge scenarios under
`conflicts::deletions` and invalid decisions and failed writes under
`conflicts::decisions`. The root shrank from 757 to 415 lines. Lost index
writes, retry deadlines and resumable downloads use `transfer::retry`,
reducing `transfer.rs` from 506 to 321 lines. To run all 15 cases, pass
both `notes_vault::sync::tests::conflicts::` and
`notes_vault::sync::tests::transfer::` after the Cargo test separator
`--`. All 73 vault files now stay below 500 lines. No dead code exemptions
were added.

Workspace habit tracking and its scene authorization live in `host_server/habit_routes.rs`.
The loopback model gateway and its streaming response handling live in
`host_server/model_gateway_http.rs`.

### `src-tauri/src/host_data.rs`

Current role: workspace/session/file data queries, search, serialization, path handling.

Extract in this order:

1. `src-tauri/src/host_data/sessions.rs` — session list/read/search metadata.
2. `src-tauri/src/host_data/workspaces.rs` — workspace identity and project summaries.
3. `src-tauri/src/host_data/files.rs` — file tree/read operations and path safety.
4. `src-tauri/src/host_data/models.rs` — response structs and serialization models.

Keep `host_data.rs` as a facade exposing the existing public API where possible.
Workspace-scoped session lookup and search snippets live in `host_data/session_search.rs`.
Session backup export, restore, and explicit relinking live in `host_data/session_backup.rs`.
Session deletion by ID and its header reader live in `host_data/session_delete.rs`.

### `src-tauri/src/main.rs`

Current role: Tauri app setup, plugin/window/menu/lifecycle commands.

Extract in this order:

1. `src-tauri/src/tauri_commands.rs` — command handlers registered with Tauri.
2. `src-tauri/src/window_lifecycle.rs` — owns workspace URL validation, native window creation and navigation, and the startup error window.
3. `src-tauri/src/app_setup.rs` — builder/plugin setup and managed state registration.

Keep `main.rs` as a short app entrypoint.
Desktop plugin package commands live in `src-tauri/src/desktop_plugin_packages.rs`.

### `src-tauri/src/plugin_registry.rs`

Built-in manifests and default flags live in `plugin_registry/builtin_catalog.rs`.
`plugin_registry/manifest.rs` reads `plugin.json` and validates declarations and package paths. The registry uses that admission contract for installation, registration, and rollback.
`plugin_registry/signed_metadata.rs` owns active and rollback installation metadata.
The registry and execution integrity checks share its bounded active metadata reader.

### `src-tauri/src/backup_store.rs`

`backup_store/snapshot_tree.rs` owns the directory copy and content fingerprint used by workspace backup and restore. Snapshot metadata, retention, atomic staging, and restore orchestration live in the backup store and its restore modules.

### `src-tauri/src/native_pi_manager.rs` and `src-tauri/src/pi_launch.rs`

- Split process spawning, environment construction, RPC IO loop, and shutdown policy into separate helpers only when changing that area.
- Keep public APIs stable to avoid wide Rust churn.
- NativePiManager tests live in `src-tauri/src/native_pi_manager/tests.rs`. The manager builds without a module-wide dead-code exemption.

## Incremental execution plan

Each step should be a small PR/commit with tests/checks passing.

1. **Document and enforce direction**
   - Add this plan.
   - Update `AGENTS.md` with modularity rules and line-budget guardrails.

2. **Frontend composition root cleanup**
   - Extract `app-dom.js`.
   - Extract model/thinking selector or composer controller if touched by active work.
   - Run `bun run check` and relevant Vitest files.

3. **Session sidebar split**
   - Extract storage helpers first because they are low-risk and easy to test.
   - Extract pure grouping/sorting functions with unit tests.
   - Extract renderer last.
   - Run `bun run vitest run public/native/session-sidebar.test.js` and `bun run check`.

4. **CSS split**
   - Read `docs/DESIGN.md` before editing.
   - Move one labeled section at a time into feature CSS.
   - Run `bun run check` or focused design checks after each CSS batch.

5. **Rust host data/server split**
   - Create Rust submodules while preserving existing public functions.
   - Move models/pure helpers first, then IO/dispatch.
   - Run `bun run check:rust` after every Rust batch.

6. **HTML shell reduction**
   - Move feature-owned modal/overlay markup into the modules that own behavior.
   - Keep accessibility attributes and focus management intact.
   - Run UI smoke tests/manual smoke test for settings, sidebar, composer, dialogs.

7. **Long-tail files**
   - Split cost dashboard, settings config, super-agent runtime, message renderer when doing related feature work.
   - Avoid standalone churn unless the module has active bugs or planned feature work.

## Suggested review checklist

Before merging any future change, check:

- Did this add more than ~50 lines to an existing file? If yes, why not a new module?
- Did this add code to a file already above 500 lines? If yes, is there an extraction or documented exception?
- Is the module name aligned with a single responsibility?
- Are dependencies explicit through constructor/setup parameters?
- Are top-level side effects avoided?
- Are tests located near the behavior and split when the behavior was split?
- Were required checks run (`bun run check`, `bun run check:rust`, relevant Vitest tests)?
