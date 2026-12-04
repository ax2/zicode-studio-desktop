// @vitest-environment node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const verifier = fileURLToPath(new URL("verify-windows-installed-startup.ps1", import.meta.url));
const run = promisify(execFile);
const mimeTypes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

it.skipIf(process.platform !== "win32")(
  "verifies installed resources and rejects stale bytes or HTML in a JS route",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "studio-installed-frontend-"));
    const publicDir = join(root, "public");
    const files = new Map(
      [
        "index.html",
        "native/app.js",
        "native/browser/browser-app.js",
        "native/react/vendor.js",
        "native/react/blog.js",
        "native/react/notes.js",
        "native/react/tool-center.js",
        "style.bundle.css",
        "vendor/chart.umd.js",
      ].map((file) => [file, `packaged ${file}\n`]),
    );
    let defect = "";
    const server = createServer((request, response) => {
      const file = request.url.slice(1);
      if (!files.has(file)) {
        response.writeHead(404).end();
        return;
      }
      const brokenJavaScript = file === "native/app.js" && defect === "html";
      const wrongBytes = file === "native/app.js" && defect === "stale";
      response.writeHead(200, {
        "content-type": brokenJavaScript ? "text/html" : mimeTypes[extname(file)],
      });
      response.end(wrongBytes ? "old compiled app" : files.get(file));
    });
    await new Promise((resolve, reject) =>
      server.once("error", reject).listen(0, "127.0.0.1", resolve),
    );
    try {
      for (const [file, bytes] of files) {
        const path = join(publicDir, file);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, bytes);
      }
      const testScript = join(root, "invoke-proof.ps1");
      await writeFile(
        testScript,
        `
param($Verifier, $PublicDirectory, $Origin)
$ErrorActionPreference = 'Stop'
$tokens = $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($Verifier,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Invalid startup verifier syntax' }
$check = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Get-InstalledFrontendProof' },$false)
. ([scriptblock]::Create($check.Extent.Text))
$handler = [Net.Http.HttpClientHandler]::new()
$handler.UseProxy = $false
$handler.AllowAutoRedirect = $false
$client = [Net.Http.HttpClient]::new($handler)
try { Get-InstalledFrontendProof $PublicDirectory $Origin $client | ConvertTo-Json -Compress }
finally { $client.Dispose() }
`,
      );
      const proof = () =>
        run(
          "pwsh",
          [
            "-NoProfile",
            "-File",
            testScript,
            verifier,
            publicDir,
            `http://127.0.0.1:${server.address().port}/`,
          ],
          { timeout: 5_000, windowsHide: true },
        );
      const { stdout } = await proof();
      expect(JSON.parse(stdout)).toEqual(
        Object.fromEntries(
          [...files].map(([file, bytes]) => [
            file,
            createHash("sha256").update(bytes).digest("hex").toUpperCase(),
          ]),
        ),
      );
      defect = "stale";
      await expect(proof()).rejects.toHaveProperty(
        "stderr",
        expect.stringContaining(
          "Installed Host bytes differ from the packaged file: native/app.js",
        ),
      );
      defect = "html";
      await expect(proof()).rejects.toHaveProperty(
        "stderr",
        expect.stringContaining("Installed Host served the wrong media type for native/app.js"),
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    }
  },
  20_000,
);
