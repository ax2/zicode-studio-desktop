import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOCKED_INPUTS = [
  'bun.lock', 'package.json', 'src-tauri/Cargo.lock', 'shell/Cargo.lock',
  'src-tauri/tauri.conf.json', 'src-tauri/tauri.shell.windows.conf.json',
  'scripts/pi-version.json', 'scripts/portable-git-version.json',
  'scripts/webview2-version.json', 'scripts/bun-runtime-version.json',
  'scripts/build-desktop.js', 'scripts/windows-candidate-provenance.mjs',
  '.github/workflows/windows-candidate.yml',
];

const digest = (data) => createHash('sha256').update(data).digest('hex');
const sha = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const positiveId = /^[1-9][0-9]*$/;

// This records assertions for later independent verification, not release authorization.
export function addProvenance(receipt, env, readInput) {
  const source = env.GITHUB_SHA;
  const workflow = env.GITHUB_WORKFLOW_REF;
  const expectedPrefix = 'ax2/zicode-studio-desktop/.github/workflows/windows-candidate.yml@';
  if (env.GITHUB_REPOSITORY !== 'ax2/zicode-studio-desktop' ||
      env.GITHUB_REPOSITORY_ID !== '1316908048' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      !positiveId.test(env.GITHUB_RUN_ID ?? '') || !positiveId.test(env.GITHUB_RUN_ATTEMPT ?? '') ||
      !sha.test(source ?? '') || !sha.test(env.CANDIDATE_WORKFLOW_SHA ?? '') ||
      !workflow?.startsWith(expectedPrefix) || workflow.length === expectedPrefix.length ||
      env.RUST_PROFILE_TRIAL !== 'standard') {
    throw new Error('Invalid standard candidate run identity');
  }
  if (receipt.sourceCommit !== source || receipt.platform !== 'windows-x64' ||
      typeof receipt.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(receipt.version) ||
      typeof receipt.file !== 'string' || !receipt.file.endsWith(`_${receipt.version}_x64-setup.exe`) ||
      receipt.file.includes('/') || receipt.file.includes('\\') ||
      !Number.isSafeInteger(receipt.bytes) || receipt.bytes <= 0 || !sha256.test(receipt.sha256 ?? '') ||
      Object.hasOwn(receipt, 'rustProfileTrial')) {
    throw new Error('Invalid standard candidate receipt');
  }
  const getInput = readInput ?? ((path) => execFileSync('git', ['show', `${source}:${path}`], { maxBuffer: 20 * 1024 * 1024 }));
  const inputs = Object.fromEntries(LOCKED_INPUTS.map((path) => [path, digest(getInput(path))]));
  return {
    ...receipt,
    schemaVersion: 2,
    provenance: {
      repository: env.GITHUB_REPOSITORY,
      repositoryId: env.GITHUB_REPOSITORY_ID,
      runId: env.GITHUB_RUN_ID,
      runAttempt: env.GITHUB_RUN_ATTEMPT,
      event: env.GITHUB_EVENT_NAME,
      workflowRef: workflow,
      workflowSha: env.CANDIDATE_WORKFLOW_SHA,
      rustProfile: 'standard',
      inputs,
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3) throw new Error('Expected candidate receipt path');
  const result = addProvenance(JSON.parse(readFileSync(path, 'utf8')), process.env);
  writeFileSync(path, `${JSON.stringify(result, null, 2)}\n`);
}
