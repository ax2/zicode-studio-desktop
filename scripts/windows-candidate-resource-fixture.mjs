import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { LOCKED_INPUTS } from './windows-candidate-provenance.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const modules = ['native/app.js', 'native/browser/browser-app.js', 'native/browser/browser-profile-sync.js',
  'native/browser/browser-bookmark-sync-tree.js', 'native/browser/browser-bookmarks-data.js',
  'native/browser/browser-address.js', 'i18n.js', 'locales/zh-CN/index.js', 'locales/zh-CN/browser.js'];

function put(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

// Use small, synthetic Git objects. The test must not need any real downloads or user caches.
export function resourceFixture(t, { legacy = false, mutate = () => {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-source-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checkout = join(dir, 'checkout');
  mkdirSync(checkout);
  const git = (...args) => execFileSync('git', ['-C', checkout, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Studio Test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet', '--template=', '--object-format=sha1');
  const version = '0.1.0';
  const tree = Object.fromEntries(LOCKED_INPUTS.map(path => [path, path === 'src-tauri/tauri.conf.json'
    ? JSON.stringify({ version }) : `${path}\n`]));
  const browser = {};
  const sdk = {};
  const runtime = join(dir, 'runtime');
  const exe = put(join(runtime, 'zicode-studio-desktop.exe'), 'synthetic payload, never executed');
  const resources = {};
  for (const file of modules) {
    const path = `public/${file}`;
    const bytes = `source for ${path}\n`;
    resources[path] = bytes;
    put(join(runtime, path), bytes);
    if (!legacy && file.startsWith('native/browser/')) browser[file.replace('native/browser/', 'src/')] = bytes;
    else if (!legacy && file === 'locales/zh-CN/browser.js') browser['zh-CN.js'] = bytes;
    else if (!legacy && file === 'i18n.js') sdk['shared/public/i18n.js'] = bytes;
    else tree[path] = bytes;
  }
  const cache = {};
  if (!legacy) {
    for (const [name, files] of Object.entries({ browser, sdk })) {
      const library = name === 'sdk';
      const pin = { format: 1, id: library ? '@zicode/studio-sdk' : 'com.zicode.browser', version,
        revision: 'a'.repeat(40), [library ? 'contract' : 'sdk']: '1.0.0' };
      const data = { ...pin, files };
      mutate(name, data, pin);
      const bytes = `${JSON.stringify(data)}\n`;
      const sha256 = digest(bytes);
      tree[`studio-${name}.lock.json`] = JSON.stringify({ ...pin, sha256 });
      cache[name] = put(join(checkout, '.cache', library ? 'studio-sdk' : 'studio-apps', `${sha256}.json`), bytes);
    }
  }
  for (const [path, bytes] of Object.entries(tree)) put(join(checkout, path), bytes);
  git('add', '-f', '--', ...Object.keys(tree));
  const commit = git('commit-tree', git('write-tree'), '-m', 'Synthetic source');
  const inputs = Object.fromEntries(LOCKED_INPUTS.map(path => [path, digest(tree[path])]));
  const receipt = { schemaVersion: 2, sourceCommit: commit, platform: 'windows-x64', version, provenance: { inputs } };
  return { checkout, runtime, exe, cache, resources, commit, receipt };
}
