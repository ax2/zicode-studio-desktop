// @vitest-environment node
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, expect, it, vi } from "vitest";
import {
  agentAssistViewFixture,
  fixtureRecoveryHint,
  inspectStrictFixture,
  resolveDetachedFixture,
} from "./devtools-detached-fixtures.mjs";
import { checkFrontendFixtures } from "./prepare-frontend-tests.js";

vi.mock("./devtools-detached-fixtures.mjs", async (importOriginal) => ({
  ...await importOriginal(),
  resolveDetachedFixture: vi.fn(),
}));

const checkout = fileURLToPath(new URL("../", import.meta.url));
const candidate = (name) => join(checkout, "public/native/plugins", name);
const view = candidate("devtools-view-operation-candidates.test.js");
const inspect = candidate("inspect-012-provider-tool-open.test.js");
const resolveFixture = vi.mocked(resolveDetachedFixture);

beforeEach(() => {
  resolveFixture.mockReset();
});

it("checks only the fixtures for the selected files", async () => {
  await checkFrontendFixtures(checkout, [candidate("plugin-view-host.test.js")], {});
  expect(resolveFixture).not.toHaveBeenCalled();

  const env = { [inspectStrictFixture.override]: "verified-local-package" };
  resolveFixture.mockResolvedValue({});
  await checkFrontendFixtures(checkout, [inspect], env);
  expect(resolveFixture).toHaveBeenCalledExactlyOnceWith(checkout, inspectStrictFixture, { env });
});

it("reports both failed fixtures with a recovery hint for each", async () => {
  resolveFixture.mockRejectedValueOnce(
    Error(`fixture_cache_missing: ${fixtureRecoveryHint(agentAssistViewFixture)}`),
  ).mockRejectedValueOnce(Error("fixture_receipt_digest_mismatch"));

  const error = await checkFrontendFixtures(checkout, [view, inspect], {}).catch((failure) => failure);
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toContain("agent-assist-view: fixture_cache_missing");
  expect(error.message).toContain("inspect-strict-yaml: fixture_receipt_digest_mismatch");
  expect(error.message).toContain(fixtureRecoveryHint(agentAssistViewFixture));
  expect(error.message).toContain(fixtureRecoveryHint(inspectStrictFixture));
});

it("leaves the hosted fixture auto-restore to the fixture tests", async () => {
  await checkFrontendFixtures(checkout, [view, inspect], { GITHUB_ACTIONS: "true" });
  expect(resolveFixture).not.toHaveBeenCalled();
});
