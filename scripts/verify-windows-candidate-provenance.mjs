import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCKED_INPUTS } from './windows-candidate-provenance.mjs';

const sha = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const repoId = 1316908048;
const workflowId = 440561714;
const workflowPath = '.github/workflows/windows-candidate.yml';
const repo = 'ax2/zicode-studio-desktop';

// Callers must obtain run, attempt jobs, workflow version and frozen input digests
// independently from trusted GitHub/source data. The receipt cannot authorize itself.
export function verifyCandidateMetadata({ run, jobs, workflowSha }, expected, receipt) {
  const fail = (message) => { throw new Error(message); };
  if (receipt?.schemaVersion !== 2 || !receipt.provenance) {
    fail('Legacy candidate receipt: rebuild the candidate with provenance');
  }
  if (!sha.test(expected?.sourceCommit ?? '') || !sha.test(expected?.workflowSha ?? '') ||
      !Number.isSafeInteger(expected.runId) || expected.runId <= 0 ||
      !Number.isSafeInteger(expected.runAttempt) || expected.runAttempt <= 0 ||
      typeof expected.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(expected.version) ||
      typeof expected.workflowRef !== 'string' ||
      !expected.workflowRef.startsWith(`${repo}/${workflowPath}@`)) fail('Invalid trusted expectation');
  if (!run || run.repository?.id !== repoId || run.head_repository?.id !== repoId ||
      run.workflow_id !== workflowId || run.path !== workflowPath ||
      run.event !== 'workflow_dispatch' || run.status !== 'completed' || run.conclusion !== 'success' ||
      run.id !== expected.runId || run.run_attempt !== expected.runAttempt ||
      run.head_sha !== expected.sourceCommit || workflowSha !== expected.workflowSha) fail('Candidate run mismatch');
  const p = receipt.provenance;
  if (receipt.sourceCommit !== expected.sourceCommit || receipt.version !== expected.version ||
      receipt.platform !== 'windows-x64' || p.repository !== repo || p.repositoryId !== String(repoId) ||
      p.runId !== String(run.id) || p.runAttempt !== String(run.run_attempt) ||
      p.event !== 'workflow_dispatch' || p.workflowRef !== expected.workflowRef ||
      p.workflowSha !== expected.workflowSha || p.rustProfile !== 'standard' ||
      Object.hasOwn(receipt, 'rustProfileTrial')) fail('Candidate receipt identity mismatch');
  if (typeof receipt.file !== 'string' || receipt.file.includes('/') || receipt.file.includes('\\') ||
      !receipt.file.endsWith(`_${expected.version}_x64-setup.exe`) ||
      !Number.isSafeInteger(receipt.bytes) || receipt.bytes <= 0 || !sha256.test(receipt.sha256 ?? '')) {
    fail('Candidate installer receipt invalid');
  }
  if (!expected.inputs || !p.inputs || Object.keys(expected.inputs).length !== LOCKED_INPUTS.length ||
      Object.keys(p.inputs).length !== LOCKED_INPUTS.length ||
      LOCKED_INPUTS.some((path) => !sha256.test(expected.inputs[path] ?? '') || p.inputs[path] !== expected.inputs[path])) {
    fail('Candidate locked input mismatch');
  }
  if (!Array.isArray(jobs) || jobs.length !== 1) fail('Candidate jobs mismatch');
  const job = jobs[0];
  if (job.name !== 'Package Windows x64 candidate' || job.run_id !== run.id || job.run_attempt !== run.run_attempt ||
      job.head_sha !== expected.sourceCommit || job.status !== 'completed' || job.conclusion !== 'success' ||
      !Array.isArray(job.steps)) fail('Candidate attempt mismatch');
  const step = (name, result) => job.steps.filter((s) => s.name === name && s.status === 'completed' && s.conclusion === result).length === 1 &&
    job.steps.filter((s) => s.name === name).length === 1;
  if (!step('Restore shared Windows Rust cache', 'success') || !step('Build one Windows installer', 'success') ||
      !step('Record the candidate installer', 'success') || !step('Upload the candidate and receipt', 'success') ||
      !step('Upload the candidate receipt for verification', 'success') ||
      !step('Verify fresh installation of the Windows profile trial', 'skipped')) fail('Candidate standard steps mismatch');
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [metadataPath, expectedPath, receiptPath, installer] = process.argv.slice(2);
  if (process.argv.length !== 6) throw new Error('Expected metadata, trusted expectation, receipt and installer paths');
  const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const metadata = readJson(metadataPath);
  const expected = readJson(expectedPath);
  verifyCandidateMetadata(metadata, expected, readJson(receiptPath));
  const verifier = fileURLToPath(new URL('./verify-windows-candidate-notes.ps1', import.meta.url));
  const result = spawnSync('pwsh', ['-NoProfile', '-File', verifier, '-InstallerReceipt', receiptPath,
    '-SourceCommit', expected.sourceCommit, '-VerifyInstaller', '-Installer', installer, '-Version', expected.version],
  { encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error(`Installer bytes rejected: ${result.stderr || result.error || result.status}`);
  process.stdout.write(result.stdout);
}
