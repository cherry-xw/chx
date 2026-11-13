'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function fileSHA256(filename) {
  const fd = fs.openSync(filename, 'r'), buffer = Buffer.alloc(1024 * 1024), hash = crypto.createHash('sha256');
  try {
    for (;;) {
      const count = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!count) return hash.digest('hex');
      hash.update(buffer.subarray(0, count));
    }
  } finally { fs.closeSync(fd); }
}
function within(root, filename) {
  const relative = path.relative(root, filename);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
function portablePath(relative) {
  return typeof relative === 'string' && relative.length > 0 && !/[\\\x00-\x1f<>:"|?*]/.test(relative) &&
    relative.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}
// Resolve existing ancestors as well: path.resolve alone misses a symlinked parent.
function canonicalPath(filename) {
  filename = path.resolve(filename);
  if (fs.existsSync(filename)) return fs.realpathSync(filename);
  const parent = path.dirname(filename);
  if (parent === filename) throw new Error('Build path has no existing ancestor');
  return path.join(canonicalPath(parent), path.basename(filename));
}
function assertNewOutput(output, inputs) {
  try { fs.lstatSync(output); throw new Error('Build output already exists; refusing to overwrite'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const destination = canonicalPath(output);
  for (const input of inputs) {
    const source = canonicalPath(input);
    if (within(source, destination) || within(destination, source)) throw new Error('Build output overlaps an input');
  }
  return destination;
}
function regularFiles(root) {
  root = fs.realpathSync(root);
  const files = [], names = new Map();
  function visit(relative) {
    if (!portablePath(relative)) throw new Error(`Nonportable build path: ${relative}`);
    const folded = relative.toLowerCase(), previous = names.get(folded);
    if (previous !== undefined) throw new Error(`Case-colliding build path: ${relative}`);
    names.set(folded, relative);
    const filename = path.join(root, relative), stat = fs.lstatSync(filename);
    if (stat.isSymbolicLink()) throw new Error(`Build input contains a link: ${relative}`);
    if (stat.isDirectory()) for (const name of fs.readdirSync(filename).sort()) visit(`${relative}/${name}`);
    else if (stat.isFile()) {
      if (files.length >= 65535) throw new Error('Build file count exceeds manifest budget');
      files.push(relative);
    } else throw new Error(`Build input contains a special file: ${relative}`);
  }
  for (const name of fs.readdirSync(root).sort()) visit(name);
  return files;
}
function verifyFileManifest(root, files, manifestName) {
  if (!files || typeof files !== 'object' || Array.isArray(files) || !Object.keys(files).length || !portablePath(manifestName)) throw new Error('Invalid build file manifest');
  const expected = new Set([manifestName]);
  for (const [relative, hash] of Object.entries(files)) {
    if (!portablePath(relative) || relative === manifestName || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid build manifest path/hash');
    expected.add(relative);
  }
  const actual = regularFiles(root);
  if (actual.length !== expected.size || actual.some(relative => !expected.has(relative))) throw new Error('Build input files differ from the closed manifest');
  for (const [relative, hash] of Object.entries(files)) {
    if (fileSHA256(path.join(root, relative)) !== hash) throw new Error(`Build source integrity mismatch: ${relative}`);
  }
}
function gitSource(root, allowDirty = false) {
  let revision = null, dirty = true;
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    if (fs.realpathSync(git('rev-parse', '--show-toplevel')) !== fs.realpathSync(root)) throw new Error('Source is not its own repository root');
    revision = git('rev-parse', '--verify', 'HEAD');
    dirty = Boolean(git('status', '--porcelain', '--untracked-files=all'));
  } catch { if (!allowDirty) throw new Error('Build source requires a committed revision'); }
  if (dirty && !allowDirty) throw new Error('Formal build requires a clean committed worktree');
  return { revision, dirty };
}

module.exports = { sha256, fileSHA256, within, portablePath, canonicalPath, assertNewOutput, regularFiles, verifyFileManifest, gitSource };
