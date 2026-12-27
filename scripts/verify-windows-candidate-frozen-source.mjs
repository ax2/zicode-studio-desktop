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

// Release verification also runs from a pinned, standalone copy of this file.
// Never import code from the checkout or trust its restored working files.
function resourceSources(checkout, tracked, sourceFile) {
  const packages = new Map();
  function readPackage(name, key) {
    const sdk = name === 'sdk';
    if (!packages.has(name)) {
      const pin = JSON.parse(sourceFile('studio-' + name + '.lock.json'));
      const contract = sdk ? 'contract' : 'sdk';
      if (pin.format !== 1 || pin.id !== (sdk ? '@zicode/studio-sdk' : 'com.zicode.browser') ||
          pin[contract] !== '1.0.0' || typeof pin.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pin.version) ||
          typeof pin.revision !== 'string' || !sha.test(pin.revision) ||
          typeof pin.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pin.sha256)) {
        throw new Error('Invalid frozen lock: ' + name);
      }
      let path = checkout;
      let stat;
      for (const part of ['.cache', sdk ? 'studio-sdk' : 'studio-apps', pin.sha256 + '.json']) {
        path = join(path, part);
        stat = lstatSync(path, { throwIfNoEntry: false });
        if (!stat || stat.isSymbolicLink()) throw new Error('Missing or linked frozen package: ' + name);
      }
      if (!stat.isFile() || !stat.size || stat.size >= (sdk ? 4 : 8) * 1024 * 1024) {
        throw new Error('Invalid frozen package: ' + name);
      }
      const bytes = readFileSync(path);
      if (digest(bytes) !== pin.sha256) throw new Error('Frozen package digest mismatch: ' + name);
      const data = JSON.parse(bytes);
      if (['format', 'id', 'version', 'revision', contract].some(field => data[field] !== pin[field])) {
        throw new Error('Frozen package identity mismatch: ' + name);
      }
      packages.set(name, data.files);
    }
    const text = packages.get(name)?.[key];
    if (typeof text !== 'string' || !text || /[\r\0]/.test(text)) throw new Error('Invalid frozen source: ' + key);
    return Buffer.from(text);
  }
  return (file) => {
    if (tracked.has(file)) return sourceFile(file);
    if (file === 'public/i18n.js') return readPackage('sdk', 'shared/public/i18n.js');
    if (file === 'public/locales/zh-CN/browser.js') return readPackage('browser', 'zh-CN.js');
    if (file.startsWith('public/native/browser/')) return readPackage('browser', 'src/' + basename(file));
    throw new Error('Missing frozen source: ' + file);
  };
}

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
    const paths = browserSyncModules.map(file => 'public/' + file);
    const tracked = new Set(git(['ls-tree', '-r', '--name-only', '-z', sourceCommit, '--', ...paths]).toString().split('\0'));
    result.browserSync = browserSyncProof(executable, resourceSources(checkout, tracked, sourceFile));
  }
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [source, receiptPath, executable] = process.argv.slice(2);
  if (![4, 5].includes(process.argv.length)) throw new Error('Expected approved source SHA, candidate receipt path and optional extracted Studio executable');
  const result = verifyFrozenCandidateInputs(source, JSON.parse(readFileSync(receiptPath, 'utf8')), root, executable);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
