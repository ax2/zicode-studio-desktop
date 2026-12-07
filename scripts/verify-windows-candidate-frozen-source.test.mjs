import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { addProvenance, LOCKED_INPUTS } from './windows-candidate-provenance.mjs';
import { verifyFrozenCandidateInputs } from './verify-windows-candidate-frozen-source.mjs';

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const version = JSON.parse(execFileSync('git', ['show', `${commit}:src-tauri/tauri.conf.json`], { encoding: 'utf8' })).version;
const env = { GITHUB_SHA: commit, GITHUB_REPOSITORY: 'ax2/zicode-studio-desktop',
  GITHUB_REPOSITORY_ID: '1316908048', GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1',
  GITHUB_EVENT_NAME: 'workflow_dispatch', RUST_PROFILE_TRIAL: 'standard',
  GITHUB_WORKFLOW_REF: 'ax2/zicode-studio-desktop/.github/workflows/windows-candidate.yml@refs/heads/main',
  CANDIDATE_WORKFLOW_SHA: commit };
const receipt = addProvenance({ sourceCommit: commit, version, platform: 'windows-x64',
  file: `ZiCode.Studio.Desktop_${version}_x64-setup.exe`, bytes: 1, sha256: 'a'.repeat(64) }, env);
const hash = (data) => createHash('sha256').update(data).digest('hex');

test('derives all candidate inputs from the frozen Git objects', () => {
  const result = verifyFrozenCandidateInputs(commit, receipt);
  assert.equal(result.sourceCommit, commit);
  assert.equal(result.inputs['bun.lock'], hash(execFileSync('git', ['show', `${commit}:bun.lock`])));
  assert.equal(result.sourceWorkflowBlob, execFileSync('git', ['rev-parse', `${commit}:.github/workflows/windows-candidate.yml`], { encoding: 'utf8' }).trim());
  const blob = execFileSync('git', ['show', `${commit}:bun.lock`]);
  assert.notEqual(hash(Buffer.from(blob.toString().replace(/\n/g, '\r\n'))), result.inputs['bun.lock']);
});

test('a verifier outside the checkout can read the approved release Git objects', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'studio-independent-release-verifier-'));
  try {
    for (const script of ['verify-windows-candidate-frozen-source.mjs', 'windows-candidate-provenance.mjs']) {
      copyFileSync(new URL(script, import.meta.url), join(temporary, script));
    }
    const pinned = await import(pathToFileURL(join(temporary, 'verify-windows-candidate-frozen-source.mjs')));
    assert.deepEqual(pinned.verifyFrozenCandidateInputs(commit, receipt, process.cwd()), verifyFrozenCandidateInputs(commit, receipt));
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});

test('rejects unapproved commit, version, old schema and each changed frozen input', () => {
  assert.throws(() => verifyFrozenCandidateInputs('HEAD', receipt));
  assert.throws(() => verifyFrozenCandidateInputs(commit, { ...receipt, sourceCommit: 'f'.repeat(40) }));
  assert.throws(() => verifyFrozenCandidateInputs(commit, { ...receipt, version: '0.0.0' }));
  assert.throws(() => verifyFrozenCandidateInputs(commit, { ...receipt, schemaVersion: undefined }));
  for (const path of LOCKED_INPUTS) {
    const changed = structuredClone(receipt);
    changed.provenance.inputs[path] = '0'.repeat(64);
    assert.throws(() => verifyFrozenCandidateInputs(commit, changed));
  }
});
