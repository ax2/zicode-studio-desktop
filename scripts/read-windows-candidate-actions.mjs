import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://api.github.com/repos/ax2/zicode-studio-desktop';
const repoId = 1316908048;
const workflowId = 440561714;
const workflowPath = '.github/workflows/windows-candidate.yml';
const maxResponseBytes = 1024 * 1024;
const sha = /^[a-f0-9]{40}$/;
const digest = /^sha256:[a-f0-9]{64}$/;

function positiveId(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Expected a positive numeric ID');
  return value;
}

// This reads metadata only. It does not download artifacts or prove which
// attempt created one: GitHub artifact metadata does not expose that binding.
export async function readCandidateActions({ runId, attempt, candidateId, receiptId, token, timeoutMs = 10000 }, fetcher = fetch) {
  for (const id of [runId, attempt, candidateId, receiptId]) positiveId(id);
  if (candidateId === receiptId || attempt !== 1 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) {
    throw new Error('Invalid IDs, unsupported rerun attempt, or timeout');
  }
  if (typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token)) throw new Error('GitHub token required');
  const get = async (path) => {
    const response = await fetcher(`${API}${path}`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'zicode-candidate-verifier' },
    });
    if (!response.ok) throw new Error(`GitHub metadata request failed (${response.status})`);
    if (Number(response.headers.get('content-length') || 0) > maxResponseBytes) throw new Error('GitHub metadata response too large');
    const chunks = [];
    let size = 0;
    if (!response.body) throw new Error('Missing GitHub metadata response');
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxResponseBytes) throw new Error('GitHub metadata response too large');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
  return readApprovedRun({ runId, attempt, candidateId, receiptId }, get);
}

async function readApprovedRun({ runId, attempt, candidateId, receiptId }, get) {
  const runPath = `/actions/runs/${runId}`;
  const checkRun = (run) => {
    if (run.id !== runId || run.run_attempt !== attempt || run.repository?.id !== repoId ||
        run.head_repository?.id !== repoId || run.workflow_id !== workflowId || run.path !== workflowPath ||
        run.event !== 'workflow_dispatch' || run.status !== 'completed' || run.conclusion !== 'success' ||
        !sha.test(run.head_sha ?? '')) throw new Error('Candidate run metadata mismatch');
  };
  const run = await get(runPath);
  checkRun(run);
  const jobResponse = await get(`${runPath}/attempts/${attempt}/jobs?per_page=100`);
  const artifactResponse = await get(`${runPath}/artifacts?per_page=100`);
  if (!Array.isArray(jobResponse.jobs) || jobResponse.total_count !== jobResponse.jobs.length ||
      !Array.isArray(artifactResponse.artifacts) || artifactResponse.total_count !== artifactResponse.artifacts.length) {
    throw new Error('Incomplete GitHub metadata listing');
  }
  if (jobResponse.jobs.some((job) => job.run_id !== runId || job.run_attempt !== attempt || job.head_sha !== run.head_sha)) {
    throw new Error('Candidate job attempt mismatch');
  }
  const items = artifactResponse.artifacts;
  const select = (id, name) => {
    const named = items.filter((item) => item.name === name);
    if (named.length !== 1 || named[0].id !== id) throw new Error('Candidate artifact ID or name mismatch');
    const item = named[0];
    if (item.expired !== false || Date.parse(item.expires_at) <= Date.now() || !Number.isFinite(Date.parse(item.expires_at)) ||
        !digest.test(item.digest ?? '') || !Number.isSafeInteger(item.size_in_bytes) || item.size_in_bytes <= 0 ||
        item.workflow_run?.id !== runId || item.workflow_run?.repository_id !== repoId ||
        item.workflow_run?.head_repository_id !== repoId || item.workflow_run?.head_sha !== run.head_sha) {
      throw new Error('Candidate artifact metadata mismatch');
    }
    return { id: item.id, name: item.name, digest: item.digest, size_in_bytes: item.size_in_bytes, expires_at: item.expires_at };
  };
  const candidate = select(candidateId, `studio-windows-candidate-${run.head_sha}`);
  const receipt = select(receiptId, `studio-windows-receipt-${run.head_sha}`);
  const finalRun = await get(runPath);
  checkRun(finalRun);
  if (finalRun.head_sha !== run.head_sha) throw new Error('Candidate run changed during lookup');
  return { run: finalRun, jobs: jobResponse.jobs, artifacts: { candidate, receipt } };
}

async function readLocalApproval(path) {
  const { approvedWindowsCandidate } = await import('./windows-candidate-release-input.mjs');
  const approved = approvedWindowsCandidate(readFileSync(path, 'utf8'), {
    event: 'workflow_dispatch', ref: 'refs/heads/main', platform: 'windows', repo: 'ax2/zicode-studio-desktop',
  });
  if (!approved) throw new Error('Missing local Windows candidate approval');
  const get = (path) => {
    try {
      return JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', `repos/ax2/zicode-studio-desktop${path}`], {
        encoding: 'utf8', maxBuffer: maxResponseBytes, timeout: 30000, windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }));
    } catch {
      throw new Error('Cannot read approved candidate metadata using the authenticated GitHub CLI');
    }
  };
  const result = await readApprovedRun({ ...approved, attempt: approved.runAttempt }, get);
  if (result.run.head_sha !== approved.sourceCommit) throw new Error('Candidate run differs from the local approval');
  return { ...result, approved };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  let result;
  if (process.argv[2] === '--local-approval' && process.argv.length === 4) {
    result = await readLocalApproval(process.argv[3]);
  } else {
    if (process.argv.length !== 6 || process.argv.slice(2).some((x) => !/^[1-9][0-9]*$/.test(x))) {
      throw new Error('Expected --local-approval FILE or run ID, attempt, candidate artifact ID, receipt artifact ID');
    }
    const [runId, attempt, candidateId, receiptId] = process.argv.slice(2).map(Number);
    result = await readCandidateActions({ runId, attempt, candidateId, receiptId, token: process.env.GITHUB_TOKEN });
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
