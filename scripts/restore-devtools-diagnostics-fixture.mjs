import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  detachedFixtureFor,
  diagnosticsFixture,
  resolveDetachedFixture,
  runFixtureCli,
} from "./devtools-detached-fixtures.mjs";

export { restoreVerifiedFixture } from "./devtools-detached-fixtures.mjs";
export const isDetachedDiagnosticsFixture = (entry) =>
  detachedFixtureFor(entry) === diagnosticsFixture;
export const resolveDiagnosticsFixture = (checkout, options) =>
  resolveDetachedFixture(checkout, diagnosticsFixture, options);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await runFixtureCli(diagnosticsFixture);
