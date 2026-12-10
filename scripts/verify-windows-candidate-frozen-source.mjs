import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCKED_INPUTS } from './windows-candidate-provenance.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha = /^[a-f0-9]{40}$/;
const digest = (input) => createHash('sha256').update(input).digest('hex');

// The caller must supply an independently approved release commit SHA. This
// establishes source input identity only, not the executing workflow identity.
export function verifyFrozenCandidateInputs(sourceCommit, receipt, checkout = root) {
  const git = (args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', checkout, ...args],
    { maxBuffer: 20 * 1024 * 1024 });
  if (!sha.test(sourceCommit ?? '') || git(['cat-file', '-t', sourceCommit]).toString('utf8').trim() !== 'commit') {
    throw new Error('Expected an approved full source commit SHA');
  }
  if (receipt?.schemaVersion !== 2 || receipt.sourceCommit !== sourceCommit || !receipt.provenance?.inputs) {
    throw new Error('Candidate does not match the frozen source commit');
  }
  const sourceFile = (path) => git(['show', `${sourceCommit}:${path}`]);
  const version = JSON.parse(sourceFile('src-tauri/tauri.conf.json').toString('utf8')).version;
  if (typeof version !== 'string' || receipt.version !== version) throw new Error('Candidate source version mismatch');
  const inputs = Object.fromEntries(LOCKED_INPUTS.map((path) => [path, digest(sourceFile(path))]));
  if (Object.keys(receipt.provenance.inputs).length !== LOCKED_INPUTS.length ||
      LOCKED_INPUTS.some((path) => receipt.provenance.inputs[path] !== inputs[path])) {
    throw new Error('Candidate source input digest mismatch');
  }
  const sourceWorkflowBlob = git(['rev-parse', `${sourceCommit}:.github/workflows/windows-candidate.yml`]).toString('utf8').trim();
  return { sourceCommit, version, inputs, sourceWorkflowBlob };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [source, receiptPath] = process.argv.slice(2);
  if (process.argv.length !== 4) throw new Error('Expected approved source SHA and candidate receipt path');
  const result = verifyFrozenCandidateInputs(source, JSON.parse(readFileSync(receiptPath, 'utf8')));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
