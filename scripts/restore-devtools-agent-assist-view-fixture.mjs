import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { agentAssistViewFixture, resolveDetachedFixture, runFixtureCli } from "./devtools-detached-fixtures.mjs";

export const resolveAgentAssistViewFixture = (checkout, options) =>
  resolveDetachedFixture(checkout, agentAssistViewFixture, options);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length === 3 && process.argv[2] === "--resolve") {
    const checkout = fileURLToPath(new URL("../", import.meta.url));
    const { packageDirectory } = await resolveAgentAssistViewFixture(checkout, {
      fetchMissing: process.env.GITHUB_ACTIONS === "true",
    });
    console.log(packageDirectory);
  } else {
    await runFixtureCli(agentAssistViewFixture);
  }
}
