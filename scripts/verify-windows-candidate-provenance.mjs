import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCKED_INPUTS } from './windows-candidate-provenance.mjs';
import { verifyCandidateAttestations } from './verify-windows-candidate-attestations.mjs';
import { verifyFrozenCandidateInputs } from './verify-windows-candidate-frozen-source.mjs';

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
  if (expected.requireAttestations !== undefined && typeof expected.requireAttestations !== 'boolean') fail('Invalid candidate attestation policy');
  const requireAttestations = expected.requireAttestations === true;
  if (!Array.isArray(jobs) || jobs.length !== (requireAttestations ? 2 : 1)) fail('Candidate jobs mismatch');
  const successfulJob = (name) => {
    const matching = jobs.filter((job) => job.name === name);
    const job = matching[0];
    if (matching.length !== 1 || job.run_id !== run.id || job.run_attempt !== run.run_attempt ||
        job.head_sha !== expected.sourceCommit || job.status !== 'completed' || job.conclusion !== 'success' ||
        !Array.isArray(job.steps)) fail('Candidate attempt mismatch for ' + name);
    return job;
  };
  const successfulSteps = (job, names) => {
    for (const name of names) {
      const matching = job.steps.filter((step) => step.name === name);
      if (matching.length !== 1 || matching[0].status !== 'completed' || matching[0].conclusion !== 'success') {
        fail('Candidate required step did not pass: ' + name);
      }
    }
  };
  const build = successfulJob('Package Windows x64 candidate');
  successfulSteps(build, [
    'Restore shared Windows Rust cache', 'Build one Windows installer', 'Record the candidate installer',
    'Upload the candidate and receipt', 'Upload the candidate receipt for verification',
  ]);
  const trial = build.steps.filter((step) => step.name === 'Verify fresh installation of the Windows profile trial');
  if (trial.length !== 1 || trial[0].status !== 'completed' || trial[0].conclusion !== 'skipped') fail('Candidate standard steps mismatch');
  if (requireAttestations) {
    if (!sha256.test(receipt.shellSha256 ?? '')) fail('Missing attested Windows Explorer bridge digest');
    successfulSteps(successfulJob('Attest the Windows installer and build receipt'), [
      'Download the installer and embedded receipt from this run', 'Download the independent build receipt from this run',
      'Check candidate bytes before requesting a signing identity', 'Attest the exact installer', 'Attest the independent build receipt',
    ]);
  }
  return true;
}

export function canReuseCandidateFrontendChecks(steps, trustedWorkflowBlob, candidateWorkflowBlob) {
  if (!sha.test(trustedWorkflowBlob ?? '') || /^0{40}$/.test(trustedWorkflowBlob) ||
      trustedWorkflowBlob !== candidateWorkflowBlob || !Array.isArray(steps)) return false;
  const names = [
    'Prepare runtime and extension inputs for candidate frontend tests',
    'Test frontend and packaging guards before candidate packaging',
    'Build one Windows installer',
  ];
  let prior = 0;
  return names.every((name) => {
    const matching = steps.filter((step) => step?.name === name);
    const step = matching[0];
    if (matching.length !== 1 || step.status !== 'completed' || step.conclusion !== 'success' ||
        !Number.isSafeInteger(step.number) || step.number <= prior) return false;
    prior = step.number;
    return true;
  });
}

function verifyInstaller(expected, receiptPath, installer) {
  const verifier = fileURLToPath(new URL('./verify-windows-candidate-notes.ps1', import.meta.url));
  const result = spawnSync('pwsh', ['-NoProfile', '-File', verifier, '-InstallerReceipt', receiptPath,
    '-SourceCommit', expected.sourceCommit, '-VerifyInstaller', '-Installer', installer, '-Version', expected.version],
  { encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`Installer bytes rejected: ${result.stderr || result.error || result.status}`);
  return JSON.parse(result.stdout);
}

function receiptBytes(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size <= 0 || stat.size > 64 * 1024) throw new Error('Invalid candidate receipt file');
  return readFileSync(path);
}

// Inputs come from the approved release and the official run and artifact API.
// The receipt and the REST run do not establish the executing workflow digest.
function verifySignedHandoff(metadata, expected, receiptPath, installer, embeddedReceiptPath) {
  const independent = receiptBytes(receiptPath);
  if (!independent.equals(receiptBytes(embeddedReceiptPath))) throw new Error('Independent candidate receipts differ');
  const receipt = JSON.parse(independent);
  const frozen = verifyFrozenCandidateInputs(expected.sourceCommit, receipt, process.cwd());
  if (frozen.version !== expected.version) throw new Error('Candidate release version mismatch');
  const approved = { ...expected, inputs: frozen.inputs, requireAttestations: true };
  verifyCandidateMetadata({ ...metadata, workflowSha: approved.workflowSha }, approved, receipt);
  const checked = verifyInstaller(approved, receiptPath, installer);
  const proofs = verifyCandidateAttestations(approved, installer, receiptPath);
  if (proofs.installerSha256 !== checked.sha256 || proofs.receiptSha256 !== createHash('sha256').update(independent).digest('hex')) {
    throw new Error('Candidate attestations do not match the verified installation inputs');
  }
  let frontendChecksVerified = false;
  const trustedWorkflowBlob = approved.frontendGateWorkflowBlob;
  if (sha.test(trustedWorkflowBlob ?? '')) {
    const workflow = spawnSync('git', ['--no-replace-objects', '--no-lazy-fetch', 'rev-parse', '--verify',
      `${approved.sourceCommit}:${workflowPath}`], { encoding: 'utf8', timeout: 10000, windowsHide: true });
    const build = metadata.jobs.find((job) => job.name === 'Package Windows x64 candidate');
    if (workflow.status === 0) {
      frontendChecksVerified = canReuseCandidateFrontendChecks(build.steps, trustedWorkflowBlob, workflow.stdout.trim());
    }
  }
  return { ...checked, shellSha256: receipt.shellSha256, receiptSha256: proofs.receiptSha256,
    runId: approved.runId, runAttempt: approved.runAttempt, frontendChecksVerified };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [metadataPath, expectedPath, receiptPath, installer, embeddedReceiptPath] = process.argv.slice(2);
  if (process.argv.length !== 6 && process.argv.length !== 7) {
    throw new Error('Expected metadata, trusted approval, receipt, installer, and embedded receipt for signed reuse');
  }
  const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const metadata = readJson(metadataPath);
  const expected = readJson(expectedPath);
  if (expected.requireAttestations === true) {
    if (!embeddedReceiptPath) throw new Error('Signed reuse requires the embedded candidate receipt');
    process.stdout.write(JSON.stringify(verifySignedHandoff(metadata, expected, receiptPath, installer, embeddedReceiptPath)) + '\n');
  } else {
    if (embeddedReceiptPath) throw new Error('Explicit signed reuse policy is required');
    verifyCandidateMetadata(metadata, expected, readJson(receiptPath));
    process.stdout.write(JSON.stringify(verifyInstaller(expected, receiptPath, installer)) + '\n');
  }
}
