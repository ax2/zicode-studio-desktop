import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = 'ax2/zicode-studio-desktop';
const sourceRepositoryURI = 'https://github.com/' + repository;
const workflow = repository + '/.github/workflows/windows-candidate.yml';
const issuer = 'https://token.actions.githubusercontent.com';
const predicate = 'https://slsa.dev/provenance/v1';
const commit = /^[a-f0-9]{40}$/;
const ref = /^refs\/(?:heads|tags)\/[^\s@]+$/;
const sha256 = /^[a-f0-9]{64}$/;

function expectedCertificate(expected) {
  const { sourceCommit, workflowSha, sourceRef, workflowRef, runId, runAttempt } = expected;
  if (!commit.test(sourceCommit ?? '') || !commit.test(workflowSha ?? '') ||
      !ref.test(sourceRef ?? '') || workflowRef !== workflow + '@' + sourceRef ||
      !Number.isSafeInteger(runId) || runId <= 0 ||
      !Number.isSafeInteger(runAttempt) || runAttempt <= 0) {
    throw new Error('Invalid approved candidate attestation identity');
  }
  return {
    issuer,
    sourceRepositoryURI,
    sourceRepositoryIdentifier: '1316908048',
    sourceRepositoryDigest: sourceCommit,
    sourceRepositoryRef: sourceRef,
    buildSignerURI: sourceRepositoryURI + workflowRef.slice(repository.length),
    buildSignerDigest: workflowSha,
    buildTrigger: 'workflow_dispatch',
    runnerEnvironment: 'github-hosted',
    runInvocationURI: sourceRepositoryURI + '/actions/runs/' + runId + '/attempts/' + runAttempt,
  };
}

// Entries must come from a successful local GitHub CLI verification.
export function verifiedCandidateDigest(entries, expected) {
  const identity = Object.entries(expectedCertificate(expected));
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('Missing verified candidate attestation');
  const digests = new Set();
  for (const { verificationResult: result } of entries) {
    const certificate = result?.signature?.certificate;
    if (!certificate || !identity.every(([field, value]) => certificate[field] === value)) continue;
    if (!Array.isArray(result.verifiedTimestamps) || !result.verifiedTimestamps.some(
      (stamp) => typeof stamp?.timestamp === 'string' && Number.isFinite(Date.parse(stamp.timestamp)),
    )) continue;
    const subjects = result.statement?.subject;
    if (result.statement?.predicateType !== predicate || !Array.isArray(subjects) || subjects.length !== 1) continue;
    const digest = subjects[0]?.digest?.sha256;
    if (sha256.test(digest ?? '')) digests.add(digest);
  }
  if (digests.size !== 1) throw new Error('Candidate attestation has no unique approved digest');
  return [...digests][0];
}

function regularFile(path, maxBytes = Infinity) {
  const resolved = resolve(path);
  const stat = lstatSync(resolved);
  if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) throw new Error('Invalid candidate proof input file');
  return resolved;
}

function verifyFile(path, bundle, expected) {
  const identity = expectedCertificate(expected);
  const result = spawnSync('gh', [
    'attestation', 'verify', regularFile(path),
    '--bundle', regularFile(bundle, 2 * 1024 * 1024),
    '--repo', repository, '--cert-identity', identity.buildSignerURI,
    '--signer-digest', identity.buildSignerDigest, '--source-digest', identity.sourceRepositoryDigest,
    '--source-ref', identity.sourceRepositoryRef, '--cert-oidc-issuer', issuer,
    '--deny-self-hosted-runners', '--predicate-type', predicate, '--digest-alg', 'sha256', '--format', 'json',
  ], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 30000, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error('GitHub CLI did not verify the candidate attestation');
  return verifiedCandidateDigest(JSON.parse(result.stdout), expected);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [expectedPath, installer, installerBundle, receipt, receiptBundle] = process.argv.slice(2);
  if (process.argv.length !== 7) throw new Error('Expected approved identity, installer, installer proof, receipt and receipt proof');
  const expected = JSON.parse(readFileSync(regularFile(expectedPath, 64 * 1024), 'utf8'));
  const installerSha256 = verifyFile(installer, installerBundle, expected);
  const receiptSha256 = verifyFile(receipt, receiptBundle, expected);
  if (installerSha256 === receiptSha256) throw new Error('Expected two independently attested files');
  process.stdout.write(JSON.stringify({ installerSha256, receiptSha256 }) + '\n');
}
