'use strict';

// Deliberately reads only pnpm 9's emitted registry-package format, not general
// YAML. Unsupported aliases/tarballs/format changes fail closed for review.
function scalar(text) {
  if (text.startsWith("'")) {
    if (!text.endsWith("'")) throw new Error('Unsupported pnpm lock scalar');
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text.startsWith('"')) return JSON.parse(text);
  if (!text || /[\s\[\]{}#&*!|>]/.test(text)) throw new Error('Unsupported pnpm lock scalar');
  return text;
}
function blocks(text, indent) {
  const result = new Map(), prefix = ' '.repeat(indent);
  let key, lines = [];
  function save() { if (key !== undefined) result.set(key, lines.join('\n').trimEnd()); }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    if (line.startsWith(prefix) && line[indent] !== ' ') {
      const match = line.slice(indent).match(/^(.+?):(?: (\{\}))?$/);
      if (!match) throw new Error('Unsupported pnpm lock map entry');
      save(); key = scalar(match[1]); lines = [match[2] || ''];
      if (result.has(key)) throw new Error('Duplicate pnpm lock entry');
    } else {
      if (key === undefined || !line.startsWith(`${prefix}  `)) throw new Error('Unsupported pnpm lock indentation');
      lines.push(line);
    }
  }
  save(); return result;
}
function section(text, name, indent = 0) {
  const prefix = ' '.repeat(indent), lines = text.split('\n');
  const start = lines.indexOf(`${prefix}${name}:`);
  if (start < 0) {
    if (lines.includes(`${prefix}${name}: {}`)) return '';
    return null;
  }
  let end = start + 1;
  while (end < lines.length && (!lines[end].trim() || lines[end].startsWith(`${prefix} `))) end++;
  return lines.slice(start + 1, end).join('\n');
}
function edges(block, name) {
  const value = section(block, name, 4);
  const result = new Map();
  if (value === null) return result;
  for (const line of value.split('\n').filter(line => line.trim())) {
    const match = line.match(/^      (\S.*?): (\S.*)$/);
    if (!match) throw new Error('Unsupported pnpm snapshot dependency');
    const key = scalar(match[1]);
    if (result.has(key)) throw new Error('Duplicate pnpm snapshot dependency');
    result.set(key, scalar(match[2]));
  }
  return result;
}
function packageRef(name, reference) {
  const match = reference.match(/^(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(\(.*\))?$/);
  if (!/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(name) || !match) throw new Error(`Unsupported locked dependency: ${name}@${reference}`);
  return { name, version: match[1], key: `${name}@${reference}`, packageKey: `${name}@${match[1]}` };
}
function readProductionLock(text, dependencies) {
  text = text.replace(/\r\n/g, '\n').trimEnd();
  if (!text.startsWith("lockfileVersion: '9.0'\n")) throw new Error('Unsupported production pnpm lock version');
  const importers = blocks(section(text, 'importers') || '', 2);
  if (importers.size !== 1 || !importers.has('.')) throw new Error('Production lock requires one standalone importer');
  const importer = importers.get('.');
  if (section(importer, 'devDependencies', 4) !== null || section(importer, 'optionalDependencies', 4) !== null) throw new Error('Unexpected production importer dependency groups');
  const direct = new Map();
  for (const [name, block] of blocks(section(importer, 'dependencies', 4) || '', 6)) {
    const specifier = block.match(/^        specifier: (.+)$/m)?.[1], reference = block.match(/^        version: (.+)$/m)?.[1];
    if (!specifier || !reference || !Object.hasOwn(dependencies, name) || scalar(specifier) !== dependencies[name]) throw new Error(`Production lock specifier mismatch: ${name}`);
    direct.set(name, packageRef(name, scalar(reference)));
  }
  if (direct.size !== Object.keys(dependencies).length) throw new Error('Production lock dependency list mismatch');
  const packages = blocks(section(text, 'packages') || '', 2), snapshots = blocks(section(text, 'snapshots') || '', 2);
  function snapshot(ref) {
    if (!packages.has(ref.packageKey) || !snapshots.has(ref.key)) throw new Error(`Missing production lock entry: ${ref.key}`);
    const block = snapshots.get(ref.key);
    return { ...ref, dependencies: edges(block, 'dependencies'), optionalDependencies: edges(block, 'optionalDependencies') };
  }
  for (const ref of direct.values()) snapshot(ref);
  return { direct, packages, snapshots, snapshot };
}
function sameLockedPackage(wanted, installed, ref) {
  wanted.snapshot(ref); installed.snapshot(ref);
  if (wanted.packages.get(ref.packageKey) !== installed.packages.get(ref.packageKey) || wanted.snapshots.get(ref.key) !== installed.snapshots.get(ref.key)) throw new Error(`Installed lock differs from production lock: ${ref.key}`);
}

module.exports = { readProductionLock, packageRef, sameLockedPackage };
