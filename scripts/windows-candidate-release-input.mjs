import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = 'ax2/zicode-studio-desktop';
const workflow = repository + '/.github/workflows/windows-candidate.yml';
const fields = ['runId', 'candidateId', 'receiptId', 'sourceCommit', 'sourceRef', 'workflowSha'];
const commit = /^[a-f0-9]{40}$/;
const sourceRef = /^refs\/(?:heads|tags)\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export function approvedWindowsCandidate(raw, { event, ref, platform, repo }) {
  if (!raw) return null;
  if (event !== 'workflow_dispatch' || ref !== 'refs/heads/main' || platform !== 'windows' || repo !== repository) {
    throw new Error('Windows candidate reuse requires manual dispatch of the repository main workflow for Windows');
  }
  const input = JSON.parse(raw);
  if (!input || Object.keys(input).length !== fields.length || fields.some((field) => !Object.hasOwn(input, field))) {
    throw new Error('Candidate approval must contain the exact run, two artifacts, source and signing workflow identities');
  }
  const { runId, candidateId, receiptId, sourceCommit, workflowSha } = input;
  if ([runId, candidateId, receiptId].some((id) => !Number.isSafeInteger(id) || id <= 0) || candidateId === receiptId ||
      typeof sourceCommit !== 'string' || typeof workflowSha !== 'string' || !commit.test(sourceCommit) || !commit.test(workflowSha) ||
      typeof input.sourceRef !== 'string' || !sourceRef.test(input.sourceRef) || input.sourceRef.includes('..') ||
      input.sourceRef.includes('//') || input.sourceRef.endsWith('/')) throw new Error('Invalid approved Windows candidate identity');
  return { ...input, runAttempt: 1, workflowRef: workflow + '@' + input.sourceRef, requireAttestations: true };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const env = process.env;
  const approval = approvedWindowsCandidate(env.WINDOWS_CANDIDATE_APPROVAL, {
    event: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF, platform: env.RELEASE_PLATFORM, repo: env.GITHUB_REPOSITORY,
  });
  if (approval) {
    appendFileSync(env.GITHUB_OUTPUT, 'approval=' + JSON.stringify(approval) + '\nsource=' + approval.sourceCommit + '\n');
  }
}
