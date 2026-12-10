import { execFileSync } from "node:child_process";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  agentAssistViewFixture,
  fixtureRecoveryHint,
  inspectStrictFixture,
  resolveDetachedFixture,
} from "./devtools-detached-fixtures.mjs";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const detachedTestFixtures = [
  ["public/native/plugins/devtools-view-operation-candidates.test.js", agentAssistViewFixture],
  ["public/native/plugins/inspect-012-provider-tool-open.test.js", inspectStrictFixture],
];

export async function checkFrontendFixtures(root, testFiles, env = process.env) {
  // Hosted fixture tests keep their existing pinned auto-restore behavior.
  if (env.GITHUB_ACTIONS === "true") return;
  const selected = new Set(testFiles.map((file) => relative(root, file).split(sep).join("/")));
  const fixtures = detachedTestFixtures
    .filter(([file]) => selected.has(file))
    .map(([, fixture]) => fixture);
  const checks = await Promise.allSettled(
    fixtures.map((fixture) => resolveDetachedFixture(root, fixture, { env })),
  );
  const failures = checks.flatMap((check, index) => {
    if (check.status === "fulfilled") return [];
    const fixture = fixtures[index];
    const hint = fixtureRecoveryHint(fixture);
    const reason = check.reason.message.replace(`: ${hint}`, "");
    return [`- ${fixture.name}: ${reason}. ${hint}`];
  });
  if (failures.length) {
    throw Error(`Fixed plugin fixtures failed preflight for the selected frontend tests:\n${failures.join("\n")}`);
  }
}

export default async function prepareFrontend({ vitest }) {
  // Vitest registers the selected files before running this global setup.
  await checkFrontendFixtures(checkout, vitest.state.getPaths());
  execFileSync("bun", ["run", "build:frontend"], {
    cwd: checkout,
    stdio: "inherit",
    windowsHide: true,
  });
}
