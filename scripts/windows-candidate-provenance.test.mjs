import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { addProvenance, LOCKED_INPUTS } from './windows-candidate-provenance.mjs';

const hash = (x) => createHash('sha256').update(x).digest('hex');
const sourceCommit = 'a'.repeat(40);
const env = { GITHUB_SHA: sourceCommit, GITHUB_REPOSITORY: 'ax2/zicode-studio-desktop',
  GITHUB_REPOSITORY_ID: '1316908048', GITHUB_RUN_ID: '47784442997', GITHUB_RUN_ATTEMPT: '1',
  GITHUB_EVENT_NAME: 'workflow_dispatch', RUST_PROFILE_TRIAL: 'standard',
  GITHUB_WORKFLOW_REF: 'ax2/zicode-studio-desktop/.github/workflows/windows-candidate.yml@refs/heads/main',
  CANDIDATE_WORKFLOW_SHA: sourceCommit };
const bytes = Buffer.from('synthetic installer');
const receipt = { sourceCommit, version: '0.8.3', platform: 'windows-x64',
  file: 'ZiCode.Studio.Desktop_0.8.3_x64-setup.exe', bytes: bytes.length, sha256: hash(bytes) };
const readInput = (path) => Buffer.from(`input:${path}`);

test('adds source identity and input digests without changing existing fields', () => {
  const output = addProvenance(receipt, env, readInput);
  for (const [key, value] of Object.entries(receipt)) assert.equal(output[key], value);
  assert.equal(output.schemaVersion, 2);
  assert.equal(output.provenance.runId, '47784442997');
  assert.deepEqual(Object.keys(output.provenance.inputs), LOCKED_INPUTS);
  assert.equal(output.provenance.inputs['bun.lock'], hash(readInput('bun.lock')));
});

test('rejects wrong source, run identity, profile and installer receipt', () => {
  for (const patch of [{ GITHUB_REPOSITORY_ID: '1' }, { GITHUB_RUN_ID: '0' },
    { GITHUB_RUN_ATTEMPT: 'x' }, { GITHUB_EVENT_NAME: 'push' },
    { RUST_PROFILE_TRIAL: 'thin-lto' }, { CANDIDATE_WORKFLOW_SHA: 'bad' },
    { GITHUB_WORKFLOW_REF: 'ax2/zicode-studio-desktop/.github/workflows/other.yml@refs/heads/main' }]) {
    assert.throws(() => addProvenance(receipt, { ...env, ...patch }, readInput));
  }
  for (const patch of [{ sourceCommit: 'b'.repeat(40) }, { bytes: 0 },
    { sha256: 'invalid' }, { file: '../bad_0.8.3_x64-setup.exe' },
    { rustProfileTrial: 'baseline' }]) {
    assert.throws(() => addProvenance({ ...receipt, ...patch }, env, readInput));
  }
  assert.throws(() => addProvenance(receipt, env, () => { throw new Error('missing lock'); }));
});

test('existing PowerShell installer check accepts extended receipt and rejects changed bytes', () => {
  if (process.platform !== 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'studio-candidate-'));
  try {
    const installer = join(dir, receipt.file);
    const receiptPath = join(dir, 'receipt.json');
    writeFileSync(installer, bytes);
    writeFileSync(receiptPath, JSON.stringify(addProvenance(receipt, env, readInput)));
    const run = () => spawnSync('pwsh', ['-NoProfile', '-File', resolve('scripts/verify-windows-candidate-notes.ps1'),
      '-InstallerReceipt', receiptPath, '-SourceCommit', sourceCommit, '-VerifyInstaller', '-Installer', installer,
      '-Version', receipt.version], { encoding: 'utf8' });
    const pass = run();
    assert.equal(pass.status, 0, pass.stderr);
    assert.equal(JSON.parse(pass.stdout).sha256, receipt.sha256);
    writeFileSync(installer, 'changed');
    assert.notEqual(run().status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI writes a receipt using the actual checked-out lock inputs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-provenance-'));
  try {
    const path = join(dir, 'receipt.json');
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    writeFileSync(path, JSON.stringify({ ...receipt, sourceCommit: commit }));
    const result = spawnSync(process.execPath, ['scripts/windows-candidate-provenance.mjs', path],
      { env: { ...process.env, ...env, GITHUB_SHA: commit }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(output.provenance.inputs['bun.lock'], hash(execFileSync('git', ['show', `${commit}:bun.lock`])));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
