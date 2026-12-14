import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { approvedWindowsCandidate } from './windows-candidate-release-input.mjs';

const context = { event: 'workflow_dispatch', ref: 'refs/heads/main', platform: 'windows', repo: 'ax2/zicode-studio-desktop' };
const candidate = {
  runId: 10,
  candidateId: 20,
  receiptId: 30,
  sourceCommit: 'a'.repeat(40),
  sourceRef: 'refs/heads/release/v0.8.7-prepare',
  workflowSha: 'b'.repeat(40),
};
const approve = (input = candidate, options = context) => approvedWindowsCandidate(JSON.stringify(input), options);

test('normal tagged publishing keeps the existing path, and explicit reuse binds the six approval fields', () => {
  assert.equal(approvedWindowsCandidate('', { ...context, event: 'push' }), null);
  assert.deepEqual(approve(), {
    ...candidate, runAttempt: 1, requireAttestations: true,
    workflowRef: context.repo + '/.github/workflows/windows-candidate.yml@' + candidate.sourceRef,
  });
});

test('partial approvals and dispatches outside the official Windows workflow cannot select reuse', () => {
  for (const update of [
    { event: 'push' }, { ref: 'refs/heads/feature' }, { platform: 'all' }, { repo: 'different/repo' },
  ]) assert.throws(() => approve(candidate, { ...context, ...update }), /requires manual dispatch/);
  for (const update of [
    { candidateId: 30 }, { runId: 0 }, { receiptId: '30' }, { workflowSha: '' },
    { sourceCommit: null }, { sourceRef: 'refs/heads/../../other' }, { attempt: 2 },
  ]) assert.throws(() => approve({ ...candidate, ...update }));
  assert.throws(() => approve({ runId: 10 }));
});

test('installed desktop scenarios take their attempt from the verified receive report', () => {
  const workflow = readFileSync(new URL('../.github/workflows/windows-installed-login-acceptance.yml', import.meta.url), 'utf8');
  const desktop = workflow.split('      - name: Verify Windows file integration or the packaged clipboard shortcut')[1];
  assert.ok(desktop);
  assert.equal(Object.hasOwn(candidate, 'runAttempt'), false);
  assert.throws(() => approve({ ...candidate, runAttempt: 1 }));
  assert.match(desktop, /\$verified = \$received\.installation\.verified/);
  assert.match(desktop, /\$verified\.runId -ne \$approved\.runId/);
  assert.match(desktop, /\$verified\.sourceCommit -cne \$approved\.sourceCommit/);
  assert.match(desktop, /\$verified\.runAttempt -ne 1/);
  assert.match(desktop, /CandidateRunAttempt = \$verified\.runAttempt/);
  assert.doesNotMatch(desktop, /\$approved\.runAttempt/);
});
