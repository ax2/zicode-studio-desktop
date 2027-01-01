import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { addProvenance, LOCKED_INPUTS } from './windows-candidate-provenance.mjs';
import { verifyFrozenCandidateInputs } from './verify-windows-candidate-frozen-source.mjs';
import { resourceFixture } from './windows-candidate-resource-fixture.mjs';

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

function setup(t, options) {
  const fixture = resourceFixture(t, options);
  const { commit, receipt, checkout, exe } = fixture;
  return { ...fixture, proof: () => verifyFrozenCandidateInputs(commit, receipt, checkout, exe).browserSync };
}

test('verifies all nine resources for a historical checkout without detached packages', t => {
  const { proof, resources } = setup(t, { legacy: true });
  const result = proof();
  assert.deepEqual(Object.keys(result), Object.keys(resources));
  assert.ok(Object.values(result).every(file => file.exact));
});

test('verifies host, browser and SDK bytes from the frozen commit with only Windows checkout line endings allowed', t => {
  const { runtime, checkout, resources, proof } = setup(t);
  const sync = 'public/native/browser/browser-profile-sync.js';
  const source = resources[sync];
  const crlf = Buffer.from(source.replace(/\n/g, '\r\n'));
  const path = join(runtime, sync);
  writeFileSync(path, crlf);
  writeFileSync(join(checkout, 'studio-browser.lock.json'), 'untrusted working lock');
  writeFileSync(join(checkout, 'public/native/app.js'), 'untrusted working module');
  const files = proof();
  assert.equal(Object.keys(files).length, 9);
  assert.deepEqual(files[sync], { sourceSha256: hash(source), packagedSha256: hash(crlf), exact: false });
  assert.equal(files['public/locales/zh-CN/browser.js'].exact, true);
  assert.equal(files['public/i18n.js'].sourceSha256, hash(resources['public/i18n.js']));
  writeFileSync(path, 'stale revocation UI');
  assert.throws(proof, /differs from frozen source.*browser-profile-sync/);
  writeFileSync(path, '');
  assert.throws(proof, /Invalid candidate resource/);
  rmSync(path);
  assert.throws(proof, /ENOENT/);
  if (process.platform !== 'win32') {
    symlinkSync(join(checkout, 'public/native/app.js'), path);
    assert.throws(proof, /Linked candidate resource/);
  }
});

test('does not use working files if a source archive is missing or modified', t => {
  const { cache, checkout, resources, proof } = setup(t);
  writeFileSync(join(checkout, 'public/i18n.js'), resources['public/i18n.js']);
  rmSync(cache.sdk);
  assert.throws(proof, /Missing or linked frozen package: sdk/);
  writeFileSync(cache.browser, 'changed');
  assert.throws(proof, /Frozen package digest mismatch: browser/);
});

test('rejects mismatched identities and absent modules even for digest-matching archives', t => {
  const wrong = setup(t, { mutate: (name, data) => { if (name === 'browser') data.revision = 'b'.repeat(40); } });
  assert.throws(wrong.proof, /Frozen package identity mismatch: browser/);
  const incomplete = setup(t, { mutate: (name, data) => { if (name === 'sdk') delete data.files['shared/public/i18n.js']; } });
  assert.throws(incomplete.proof, /Invalid frozen source: shared\/public\/i18n.js/);
});

test('rejects linked caches and installed directories even when the bytes are identical', t => {
  const { cache, runtime, proof } = setup(t);
  const link = path => {
    renameSync(path, `${path}-target`);
    symlinkSync(`${path}-target`, path, process.platform === 'win32' ? 'junction' : 'dir');
  };
  link(join(runtime, 'public/native/browser'));
  assert.throws(proof, /Linked candidate resource/);
  link(dirname(cache.browser));
  assert.throws(proof, /Missing or linked frozen package: browser/);
});

test('a verifier outside the checkout can read the approved release Git objects', async t => {
  const temporary = mkdtempSync(join(tmpdir(), 'studio-independent-release-verifier-'));
  try {
    for (const script of ['verify-windows-candidate-frozen-source.mjs', 'windows-candidate-provenance.mjs']) {
      copyFileSync(new URL(script, import.meta.url), join(temporary, script));
    }
    const pinned = await import(pathToFileURL(join(temporary, 'verify-windows-candidate-frozen-source.mjs')));
    assert.deepEqual(pinned.verifyFrozenCandidateInputs(commit, receipt, process.cwd()), verifyFrozenCandidateInputs(commit, receipt));
    const fixture = resourceFixture(t);
    const result = pinned.verifyFrozenCandidateInputs(fixture.commit, fixture.receipt, fixture.checkout, fixture.exe);
    assert.equal(Object.keys(result.browserSync).length, 9);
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
