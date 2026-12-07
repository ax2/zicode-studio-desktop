import assert from 'node:assert/strict';
import test from 'node:test';
import { verifiedCandidateDigest } from './verify-windows-candidate-attestations.mjs';

const repo = 'ax2/zicode-studio-desktop';
const sourceRef = 'refs/heads/release/v0.8.7-prepare';
const expected = {
  sourceCommit: '1'.repeat(40),
  workflowSha: '2'.repeat(40),
  sourceRef,
  workflowRef: repo + '/.github/workflows/windows-candidate.yml@' + sourceRef,
  runId: 83421,
  runAttempt: 1,
};
const certificate = {
  issuer: 'https://token.actions.githubusercontent.com',
  sourceRepositoryURI: 'https://github.com/' + repo,
  sourceRepositoryIdentifier: '1316908048',
  sourceRepositoryRef: sourceRef,
  sourceRepositoryDigest: expected.sourceCommit,
  buildSignerURI: 'https://github.com/' + expected.workflowRef,
  buildSignerDigest: expected.workflowSha,
  buildTrigger: 'workflow_dispatch',
  runnerEnvironment: 'github-hosted',
  runInvocationURI: 'https://github.com/' + repo + '/actions/runs/83421/attempts/1',
};
const digest = 'a'.repeat(64);
const proof = (changes = {}, digestValue = digest) => ({
  verificationResult: {
    signature: { certificate: { ...certificate, ...changes } },
    verifiedTimestamps: [{ timestamp: '2026-12-08T00:10:11Z' }],
    statement: {
      predicateType: 'https://slsa.dev/provenance/v1',
      subject: [{ digest: { sha256: digestValue } }],
    },
  },
});

test('requires the approved identity, timestamp and single SLSA subject in one verified result', () => {
  assert.equal(verifiedCandidateDigest([proof()], expected), digest);
  assert.equal(verifiedCandidateDigest([proof({ buildTrigger: 'push' }), proof()], expected), digest);
  for (const key of Object.keys(certificate)) {
    for (const value of [undefined, 'unexpected']) {
      assert.throws(() => verifiedCandidateDigest([proof({ [key]: value })], expected), /no unique approved digest/);
    }
  }
  assert.throws(() => verifiedCandidateDigest([
    proof({ buildSignerDigest: expected.sourceCommit }),
    proof({ sourceRepositoryDigest: expected.workflowSha }),
  ], expected), /no unique approved digest/);
  const noTimestamp = proof();
  delete noTimestamp.verificationResult.verifiedTimestamps;
  assert.throws(() => verifiedCandidateDigest([noTimestamp], expected), /no unique approved digest/);
  const severalSubjects = proof();
  severalSubjects.verificationResult.statement.subject.push({ digest: { sha256: digest } });
  assert.throws(() => verifiedCandidateDigest([severalSubjects], expected), /no unique approved digest/);
  assert.throws(() => verifiedCandidateDigest([proof(), proof({}, 'b'.repeat(64))], expected), /no unique approved digest/);
});

test('requires an exact known workflow path and numeric run identity', () => {
  assert.throws(() => verifiedCandidateDigest([proof()], {
    ...expected, workflowRef: expected.workflowRef.replace('.yml@', '.yml.extra@'),
  }), /Invalid approved/);
  assert.throws(() => verifiedCandidateDigest([proof()], { ...expected, runId: '83421' }), /Invalid approved/);
  assert.throws(() => verifiedCandidateDigest([], expected), /Missing verified/);
});
