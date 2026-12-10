import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addProvenance } from './windows-candidate-provenance.mjs';
import { canReuseCandidateFrontendChecks, verifyCandidateMetadata } from './verify-windows-candidate-provenance.mjs';

// Shape and run identity are from historical Actions run 47784442997. The
// schema-2 receipt and file are synthetic, not that historical artifact.
const sourceCommit = '89ee9466501ba044a96692381f79a1cea3ae40d9';
const env = { GITHUB_SHA: sourceCommit, GITHUB_REPOSITORY: 'ax2/zicode-studio-desktop',
  GITHUB_REPOSITORY_ID: '1316908048', GITHUB_RUN_ID: '47784442997', GITHUB_RUN_ATTEMPT: '1',
  GITHUB_EVENT_NAME: 'workflow_dispatch', RUST_PROFILE_TRIAL: 'standard',
  GITHUB_WORKFLOW_REF: 'ax2/zicode-studio-desktop/.github/workflows/windows-candidate.yml@refs/heads/main',
  CANDIDATE_WORKFLOW_SHA: sourceCommit };
const bytes = Buffer.from('synthetic installer');
const digest = createHash('sha256').update(bytes).digest('hex');
const legacy = { sourceCommit, version: '0.8.3', platform: 'windows-x64',
  file: 'ZiCode.Studio.Desktop_0.8.3_x64-setup.exe', bytes: bytes.length, sha256: digest };
const receipt = addProvenance(legacy, env, (path) => Buffer.from(`source:${path}`));
const expected = { sourceCommit, version: legacy.version, workflowSha: sourceCommit, runId: 47784442997, runAttempt: 1,
  workflowRef: env.GITHUB_WORKFLOW_REF, inputs: structuredClone(receipt.provenance.inputs) };
const steps = ['Restore shared Windows Rust cache', 'Build one Windows installer', 'Record the candidate installer',
  'Upload the candidate and receipt', 'Upload the candidate receipt for verification'].map((name) =>
  ({ name, status: 'completed', conclusion: 'success' }));
steps.push({ name: 'Verify fresh installation of the Windows profile trial', status: 'completed', conclusion: 'skipped' });
const metadata = { workflowSha: sourceCommit,
  run: { id: 47784442997, run_attempt: 1, repository: { id: 1316908048 }, head_repository: { id: 1316908048 },
    workflow_id: 440561714, path: '.github/workflows/windows-candidate.yml', event: 'workflow_dispatch',
    status: 'completed', conclusion: 'success', head_sha: sourceCommit },
  jobs: [{ name: 'Package Windows x64 candidate', run_id: 47784442997, run_attempt: 1, head_sha: sourceCommit,
    status: 'completed', conclusion: 'success', steps }] };
const clone = (v) => structuredClone(v);

test('accepts matching trusted run metadata and schema-2 candidate identity', () => {
  assert.equal(verifyCandidateMetadata(metadata, expected, receipt), true);
});

test('reuses frontend checks only when the trusted candidate workflow ran them before packaging', () => {
  const workflowBlob = 'a'.repeat(40);
  const frontendSteps = [
    'Prepare runtime and extension inputs for candidate frontend tests',
    'Test frontend and packaging guards before candidate packaging',
    'Build one Windows installer',
  ].map((name, index) => ({ name, number: index + 4, status: 'completed', conclusion: 'success' }));
  assert.equal(canReuseCandidateFrontendChecks(frontendSteps, workflowBlob, workflowBlob), true);
  assert.equal(canReuseCandidateFrontendChecks(frontendSteps, workflowBlob, 'b'.repeat(40)), false);
  assert.equal(canReuseCandidateFrontendChecks(frontendSteps, undefined, workflowBlob), false);
  assert.equal(canReuseCandidateFrontendChecks(steps, workflowBlob, workflowBlob), false);
  for (const mutate of [
    (steps) => { steps[0].conclusion = 'skipped'; },
    (steps) => { steps[1].conclusion = 'failure'; },
    (steps) => { steps[1].status = 'in_progress'; },
    (steps) => { steps[1].number = steps[2].number + 1; },
    (steps) => { steps[2].number = steps[1].number; },
    (steps) => { steps.push(steps[1]); },
  ]) {
    const changed = clone(frontendSteps);
    mutate(changed);
    assert.equal(canReuseCandidateFrontendChecks(changed, workflowBlob, workflowBlob), false);
  }
});

test('fails closed for historical schema and metadata/receipt mismatches', () => {
  assert.throws(() => verifyCandidateMetadata(metadata, expected, legacy), /rebuild/);
  assert.throws(() => verifyCandidateMetadata(metadata, { ...expected, runId: 47784442998 }, receipt));
  for (const mutate of [
    (m) => { m.run.head_repository.id = 2; },
    (m) => { m.run.workflow_id = 1; },
    (m) => { m.run.conclusion = 'failure'; },
    (m) => { m.run.run_attempt = 2; },
    (m) => { m.run.head_sha = 'b'.repeat(40); },
    (m) => { m.workflowSha = 'c'.repeat(40); },
    (m) => { m.jobs[0].steps[0].conclusion = 'skipped'; },
  ]) {
    const changed = clone(metadata); mutate(changed);
    assert.throws(() => verifyCandidateMetadata(changed, expected, receipt));
  }
  for (const mutate of [
    (r) => { r.provenance.rustProfile = 'thin-lto'; },
    (r) => { r.provenance.runAttempt = '2'; },
    (r) => { r.provenance.workflowRef += '-changed'; },
    (r) => { r.provenance.inputs['bun.lock'] = 'f'.repeat(64); },
    (r) => { delete r.provenance.inputs['bun.lock']; },
    (r) => { r.version = '0.8.4'; },
  ]) {
    const changed = clone(receipt); mutate(changed);
    assert.throws(() => verifyCandidateMetadata(metadata, expected, changed));
  }
  for (const path of Object.keys(expected.inputs)) {
    const changed = clone(receipt);
    delete changed.provenance.inputs[path];
    assert.throws(() => verifyCandidateMetadata(metadata, expected, changed));
  }
});

test('signed reuse requires exactly the build and the completed signing job', () => {
  const policy = { ...expected, requireAttestations: true };
  const signed = clone(metadata);
  const signingJob = {
    ...clone(metadata.jobs[0]),
    name: 'Attest the Windows installer and build receipt',
    steps: [
      'Download the installer and embedded receipt from this run', 'Download the independent build receipt from this run',
      'Check candidate bytes before requesting a signing identity', 'Attest the exact installer',
      'Attest the independent build receipt',
    ].map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  };
  signed.jobs.unshift(signingJob);
  const signedReceipt = { ...receipt, shellSha256: '5'.repeat(64) };
  assert.equal(verifyCandidateMetadata(signed, policy, signedReceipt), true);
  assert.throws(() => verifyCandidateMetadata(signed, policy, receipt), /Explorer bridge digest/);
  assert.throws(() => verifyCandidateMetadata(metadata, policy, receipt), /jobs mismatch/);
  for (const mutate of [
    (r) => { r.jobs[0].name = 'Other job'; },
    (r) => { r.jobs[0].run_attempt = 2; },
    (r) => { r.jobs[0].head_sha = 'c'.repeat(40); },
    (r) => { r.jobs[0].conclusion = 'skipped'; },
    (r) => { r.jobs[0].steps.pop(); },
    (r) => { r.jobs[0].steps.push(r.jobs[0].steps[0]); },
    (r) => { r.jobs[0].steps[3].conclusion = 'skipped'; },
  ]) {
    const changed = clone(signed); mutate(changed);
    assert.throws(() => verifyCandidateMetadata(changed, policy, signedReceipt));
  }
});

test('the signed handoff rejects absent or conflicting receipts before any proof or installer use', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-candidate-handoff-'));
  try {
    const paths = ['metadata.json', 'expected.json', 'receipt.json', receipt.file, 'embedded.json'].map((name) => join(dir, name));
    for (const [index, value] of [metadata, { ...expected, requireAttestations: true }, receipt].entries()) {
      writeFileSync(paths[index], JSON.stringify(value));
    }
    writeFileSync(paths[4], JSON.stringify({ ...receipt, bytes: receipt.bytes + 1 }));
    const run = (files) => spawnSync(process.execPath, ['scripts/verify-windows-candidate-provenance.mjs', ...files], { encoding: 'utf8' });
    assert.match(run(paths.slice(0, 4)).stderr, /requires the embedded candidate receipt/);
    assert.match(run(paths).stderr, /Independent candidate receipts differ/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI invokes the existing Windows installer byte verification', () => {
  if (process.platform !== 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'studio-candidate-consumer-'));
  try {
    const paths = ['metadata.json', 'expected.json', 'receipt.json', receipt.file].map((name) => join(dir, name));
    for (const [index, value] of [metadata, expected, receipt].entries()) writeFileSync(paths[index], JSON.stringify(value));
    writeFileSync(paths[3], bytes);
    const run = () => spawnSync(process.execPath, ['scripts/verify-windows-candidate-provenance.mjs', ...paths], { encoding: 'utf8' });
    const pass = run();
    assert.equal(pass.status, 0, pass.stderr);
    assert.equal(JSON.parse(pass.stdout).sha256, digest);
    writeFileSync(paths[3], 'modified');
    assert.notEqual(run().status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
