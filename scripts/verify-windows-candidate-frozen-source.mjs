import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCKED_INPUTS } from './windows-candidate-provenance.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha = /^[a-f0-9]{40}$/;
const digest = (input) => createHash('sha256').update(input).digest('hex');

// These are source modules copied into the installer, not generated bundles.
const browserSyncModules = [
  'native/app.js', 'native/browser/browser-app.js', 'native/browser/browser-profile-sync.js',
  'native/browser/browser-bookmark-sync-tree.js', 'native/browser/browser-bookmarks-data.js',
  'native/browser/browser-address.js', 'i18n.js', 'locales/zh-CN/index.js', 'locales/zh-CN/browser.js',
];

function browserSyncProof(executable, sourceFile) {
  const exe = resolve(executable);
  const info = lstatSync(exe);
  if (basename(exe) !== 'zicode-studio-desktop.exe' || !info.isFile() || !info.size) {
    throw new Error('Expected the extracted Windows Studio executable');
  }
  return Object.fromEntries(browserSyncModules.map((file) => {
    const relative = 'public/' + file;
    const source = sourceFile(relative);
    let path = dirname(exe);
    for (const part of relative.split('/')) {
      path = join(path, part);
      if (lstatSync(path).isSymbolicLink()) throw new Error('Linked candidate resource: ' + relative);
    }
    const stat = lstatSync(path);
    if (!stat.isFile() || !stat.size || stat.size > source.length * 2) {
      throw new Error('Invalid candidate resource: ' + relative);
    }
    const bytes = readFileSync(path);
    const exact = bytes.equals(source);
    if (!exact && !bytes.equals(Buffer.from(source.toString('utf8').replace(/\r?\n/g, '\r\n')))) {
      throw new Error('Candidate differs from frozen source: ' + relative);
    }
    return [relative, { sourceSha256: digest(source), packagedSha256: digest(bytes), exact }];
  }));
}

// The caller must supply an independently approved release commit SHA. This
// establishes source input identity only, not the executing workflow identity.
export function verifyFrozenCandidateInputs(sourceCommit, receipt, checkout = root, executable) {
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
  const result = { sourceCommit, version, inputs, sourceWorkflowBlob };
  if (executable !== undefined) {
    if (receipt.platform !== 'windows-x64') throw new Error('Expected a Windows x64 receipt');
    result.browserSync = browserSyncProof(executable, sourceFile);
  }
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [source, receiptPath, executable] = process.argv.slice(2);
  if (![4, 5].includes(process.argv.length)) throw new Error('Expected approved source SHA, candidate receipt path and optional extracted Studio executable');
  const result = verifyFrozenCandidateInputs(source, JSON.parse(readFileSync(receiptPath, 'utf8')), root, executable);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
