#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isBuiltin, createRequire } = require('node:module');
const { buildProductionLockfile } = require('./build');
const { gitSource, verifyFileManifest } = require('../../../tools/desktop-build-integrity.cjs');
const { readProductionLock } = require('../../../tools/desktop-production-lock.cjs');

const ROOT = path.resolve(__dirname, '..');
const ROOT_FILES = ['desktop/app.js', 'desktop/config.js'];
const DIRECTORIES = ['auth', 'db', 'files', 'ssh', 'system', 'tasks', 'utils', 'ws'].map((name) => `desktop/${name}`);
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function collectFiles(root = ROOT) {
  const files = [...ROOT_FILES];
  for (const file of files) if (!fs.lstatSync(path.join(root, file)).isFile()) throw new Error(`Core export requires a regular source: ${file}`);
  function walk(relative) {
    if (!fs.lstatSync(path.join(root, relative)).isDirectory()) throw new Error(`Core export requires a regular directory: ${relative}`);
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error(`Core export refuses symlinks: ${relative}/${entry.name}`);
      if (entry.name.startsWith('.')) throw new Error(`Hidden file in core source: ${relative}/${entry.name}`);
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile() && entry.name.endsWith('.js')) files.push(child);
      else throw new Error(`Unsupported file in core source: ${child}`);
    }
  }
  for (const directory of DIRECTORIES) walk(directory);
  return files.sort();
}

function inspectCore(root = ROOT) {
  const files = collectFiles(root);
  const available = new Set(files);
  const sources = new Map(files.map((file) => [file, fs.readFileSync(path.join(root, file))]));
  const dependencies = new Set();
  for (const [file, bytes] of sources) {
    const source = bytes.toString('utf8');
    const calls = [...source.matchAll(/\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g)];
    if ((source.match(/\brequire\s*\(/g) || []).length !== calls.length) throw new Error(`Dynamic require must be explicitly reviewed: ${file}`);
    for (const call of calls) {
      const specifier = call[2];
      if (isBuiltin(specifier)) continue;
      if (specifier.startsWith('.')) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
        if (![target, `${target}.js`, `${target}/index.js`].some((candidate) => available.has(candidate))) throw new Error(`Core dependency outside export: ${file} -> ${specifier}`);
      } else {
        if (path.isAbsolute(specifier)) throw new Error(`Absolute core dependency: ${file}`);
        dependencies.add(specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]);
      }
    }
  }
  return { sources, dependencyNames: [...dependencies].sort() };
}

function exportDesktopCore({ root = ROOT, allowDirty = false } = {}) {
  const destination = path.join(root, 'dist-desktop-core');
  if (fs.existsSync(destination)) throw new Error('dist-desktop-core already exists; refusing to overwrite an existing directory');
  const source = gitSource(root, allowDirty);
  if (!source.revision) throw new Error('Desktop core export requires a committed base revision even for a dirty snapshot');
  const tooling = gitSource(path.resolve(root, '../..'), allowDirty);
  const dirty = source.dirty || tooling.dirty;
  const { sources, dependencyNames } = inspectCore(root);
  const manifestBytes = fs.readFileSync(path.join(root, 'package.json'));
  const backendPackage = JSON.parse(manifestBytes);
  const lockBytes = fs.readFileSync(path.resolve(root, '../../pnpm-lock.yaml'));
  const dependencies = {};
  const resolvedDependencies = {};
  const fromBackend = createRequire(path.join(root, 'package.json'));
  for (const name of dependencyNames) {
    if (!backendPackage.dependencies?.[name]) throw new Error(`Core dependency is not declared by backend: ${name}`);
    dependencies[name] = backendPackage.dependencies[name];
    let directory = path.dirname(fromBackend.resolve(name));
    while (true) {
      const file = path.join(directory, 'package.json');
      if (fs.existsSync(file)) {
        const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (pkg.name === name) { resolvedDependencies[name] = pkg.version; break; }
      }
      const parent = path.dirname(directory);
      if (parent === directory) throw new Error(`Cannot resolve installed dependency version: ${name}`);
      directory = parent;
    }
  }
  const lock = buildProductionLockfile(lockBytes.toString('utf8'), dependencies);
  const locked = readProductionLock(lock, dependencies);
  for (const [name, ref] of locked.direct) {
    if (resolvedDependencies[name] !== ref.version) throw new Error(`Installed backend dependency differs from production lock: ${name}`);
  }
  const productionPackage = `${JSON.stringify({ name: '@chery/desktop-core', version: backendPackage.version, private: true,
    engines: backendPackage.engines, packageManager: 'pnpm@9.15.0', main: 'desktop/app.js', dependencies }, null, 2)}\n`;
  const coreManifest = { schemaVersion: 1, desktopProtocolVersion: 1, backendRevision: source.revision, toolingRevision: tooling.revision, dirty,
    purpose: dirty ? 'local-verification-only' : 'release', createdAt: new Date().toISOString(),
    rootLockSHA256: sha(lockBytes), backendManifestSHA256: sha(manifestBytes), dependencies: resolvedDependencies,
    productionManifestSHA256: sha(productionPackage), productionLockSHA256: sha(lock),
    files: Object.fromEntries([...sources].map(([file, bytes]) => [file, sha(bytes)])) };
  const staging = fs.mkdtempSync(path.join(root, '.desktop-core-export-'));
  try {
    for (const [file, bytes] of sources) {
      fs.mkdirSync(path.dirname(path.join(staging, file)), { recursive: true });
      fs.writeFileSync(path.join(staging, file), bytes);
    }
    fs.writeFileSync(path.join(staging, 'package.json'), productionPackage);
    fs.writeFileSync(path.join(staging, 'pnpm-lock.yaml'), lock);
    fs.writeFileSync(path.join(staging, 'core-manifest.json'), `${JSON.stringify(coreManifest, null, 2)}\n`);
    verifyFileManifest(staging, { ...coreManifest.files, 'package.json': coreManifest.productionManifestSHA256, 'pnpm-lock.yaml': coreManifest.productionLockSHA256 }, 'core-manifest.json');
    fs.renameSync(staging, destination);
  } finally {
    // Only this invocation's newly-created staging directory can be removed.
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true });
  }
  return { destination, manifest: coreManifest };
}

if (require.main === module) {
  try {
    if (process.argv.slice(2).some((arg) => arg !== '--allow-dirty')) throw new Error('Unknown core export argument');
    const result = exportDesktopCore({ allowDirty: process.argv.includes('--allow-dirty') });
    process.stdout.write(`Desktop core exported: ${result.destination}\n`);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}

module.exports = { exportDesktopCore, inspectCore, collectFiles };
