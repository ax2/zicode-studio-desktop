import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readCandidateActions } from './read-windows-candidate-actions.mjs';

const sha = '89ee9466501ba044a96692381f79a1cea3ae40d9';
const args = { runId: 47784442997, attempt: 1, candidateId: 16045658667, receiptId: 16045938124, token: 'synthetic' };
const fixture = () => {
  const run = { id: args.runId, run_attempt: 1, repository: { id: 1316908048 }, head_repository: { id: 1316908048 },
    workflow_id: 440561714, path: '.github/workflows/windows-candidate.yml', event: 'workflow_dispatch',
    status: 'completed', conclusion: 'success', head_sha: sha };
  const item = (id, prefix) => ({ id, name: `${prefix}-${sha}`, expired: false, expires_at: '2099-01-01T00:00:00Z',
    size_in_bytes: 100, digest: `sha256:${'a'.repeat(64)}`, workflow_run: { id: args.runId,
      repository_id: 1316908048, head_repository_id: 1316908048, head_sha: sha } });
  return { run, jobs: { total_count: 1, jobs: [{ run_id: args.runId, run_attempt: 1, head_sha: sha }] },
    artifacts: { total_count: 2, artifacts: [item(args.candidateId, 'studio-windows-candidate'),
      item(args.receiptId, 'studio-windows-receipt')] } };
};
function fake(data, calls = []) {
  return async (url, options) => {
    calls.push({ url, options });
    const payload = url.includes('/jobs?') ? data.jobs : url.includes('/artifacts?') ? data.artifacts : data.run;
    return new Response(JSON.stringify(payload), { status: 200 });
  };
}

test('reads only official scoped metadata and confirms IDs', async () => {
  const calls = [];
  const result = await readCandidateActions(args, fake(fixture(), calls));
  assert.equal(result.artifacts.receipt.id, args.receiptId);
  assert.equal(result.artifacts.candidate.id, args.candidateId);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(({ url, options }) => url.startsWith('https://api.github.com/repos/ax2/zicode-studio-desktop/') &&
    options.redirect === 'error' && options.signal instanceof AbortSignal));
});

test('rejects reruns, untrusted run and mismatched, expired or duplicate artifacts', async () => {
  await assert.rejects(readCandidateActions({ ...args, attempt: 2 }, fake(fixture())), /unsupported rerun/);
  for (const mutate of [
    (v) => { v.run.head_repository.id = 2; },
    (v) => { v.run.workflow_id = 2; },
    (v) => { v.run.conclusion = 'failure'; },
    (v) => { v.jobs.jobs[0].run_attempt = 2; },
    (v) => { v.artifacts.artifacts[0].id++; },
    (v) => { v.artifacts.artifacts[0].expired = true; },
    (v) => { v.artifacts.artifacts[0].expires_at = '2020-01-01T00:00:00Z'; },
    (v) => { v.artifacts.artifacts[0].workflow_run.head_sha = 'b'.repeat(40); },
    (v) => { v.artifacts.artifacts.push(v.artifacts.artifacts[0]); v.artifacts.total_count++; },
    (v) => { v.artifacts.total_count++; },
  ]) {
    const data = fixture(); mutate(data);
    await assert.rejects(readCandidateActions(args, fake(data)));
  }
});

test('rejects HTTP failures and honors abort signal without exposing token', async () => {
  await assert.rejects(readCandidateActions(args, async () => new Response('no', { status: 403 })), /403/);
  await assert.rejects(readCandidateActions(args, async () => new Response('{}',
    { headers: { 'content-length': '1048577' } })), /too large/);
  const data = fixture();
  let count = 0;
  const fetcher = fake(data);
  await assert.rejects(readCandidateActions(args, async (...input) => {
    count++;
    if (count === 4) data.run.run_attempt = 2;
    return fetcher(...input);
  }), /run metadata mismatch/);
  const timed = readCandidateActions({ ...args, timeoutMs: 10 }, async (_url, options) => new Promise((resolve, reject) => {
    // A live request keeps the process running. AbortSignal.timeout alone does not.
    const pendingResponse = setTimeout(() => resolve(new Response('{}')), 1000);
    options.signal.addEventListener('abort', () => {
      clearTimeout(pendingResponse);
      reject(new Error('aborted'));
    }, { once: true });
  }));
  await assert.rejects(timed, /aborted/);
});
