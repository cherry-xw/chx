const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

function packageNotices(directory) {
  const notices = [];
  function walk(current) {
    for (const item of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (item.name === 'node_modules' || item.name === '.git' || item.isSymbolicLink()) continue;
      const filename = path.join(current, item.name);
      if (item.isDirectory()) walk(filename);
      else if (/^(?:licen[cs]e|copying|notice)(?:\.|$)/i.test(item.name)) {
        notices.push({ path: path.relative(directory, filename).split(path.sep).join('/'), text: fs.readFileSync(filename, 'utf8') });
      }
    }
  }
  walk(directory);
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  if (!notices.length || notices.some(notice => !notice.text.trim())) throw new Error(`Missing desktop dependency license text: ${pkg.name}@${pkg.version}`);
  return { name: pkg.name, version: pkg.version, notices };
}

// Collect the packages that actually contribute browser modules, including peer
// dependencies. Do not guess a Desktop-only dependency set from package.json.
function createDesktopModuleNotices(moduleIds) {
  const roots = new Set();
  for (const id of moduleIds) {
    if (id.startsWith('\0')) continue;
    const filename = id.split('?')[0];
    if (!filename.split(path.sep).includes('node_modules') || !fs.existsSync(filename)) continue;
    let directory = path.dirname(fs.realpathSync(filename));
    while (!fs.existsSync(path.join(directory, 'package.json'))) {
      const parent = path.dirname(directory);
      if (parent === directory) throw new Error('Cannot locate a bundled package');
      directory = parent;
    }
    roots.add(directory);
  }
  const packages = [...roots].map(packageNotices).sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`, 'en'));
  const text = ['Desktop-only browser dependency notices (actual bundled module graph).',
    ...packages.map(pkg => [`\n=== ${pkg.name}@${pkg.version} ===`, ...pkg.notices.map(notice => `\n--- ${notice.path} ---\n${notice.text}`)].join('\n'))].join('\n');
  return { text, packages };
}

// Legal runtime assets, not a second lockfile or a network license service.
function createDesktopNotices(workspaceRoot) {
  const manifest = JSON.parse(fs.readFileSync(path.join(workspaceRoot, 'package.json'), 'utf8'));
  const names = Object.keys(manifest.dependencies).filter((name) => /^(?:@codemirror\/|@xterm\/|codemirror$|interactjs$|ssh2$|ws$|busboy$|crypto-js$)/.test(name));
  const visited = new Set();
  const packages = [];
  const skipped = new Set();

  function resolvePackage(from, name) {
    let directory = path.dirname(createRequire(path.join(from, 'package.json')).resolve(name));
    while (true) {
      const file = path.join(directory, 'package.json');
      if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).name === name) return directory;
      const parent = path.dirname(directory);
      if (parent === directory) throw new Error(`Cannot locate installed package ${name}`);
      directory = parent;
    }
  }

  function visit(rawDirectory) {
    const directory = fs.realpathSync(rawDirectory);
    if (visited.has(directory)) return;
    visited.add(directory);
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    packages.push(packageNotices(directory));
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }).sort()) {
      let dependency;
      try { dependency = resolvePackage(directory, name); }
      catch (error) {
        if (!Object.hasOwn(pkg.optionalDependencies || {}, name)) throw error;
        skipped.add(`${pkg.name}@${pkg.version} -> ${name} (optional, not installed)`);
        continue;
      }
      visit(dependency);
    }
  }
  for (const name of names.sort()) visit(resolvePackage(workspaceRoot, name));
  packages.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`, 'en'));
  const text = ['SSH desktop dependency notices (not a full-site license audit).',
    ...packages.map((pkg) => [`\n=== ${pkg.name}@${pkg.version} ===`, ...pkg.notices.map((notice) => `\n--- ${notice.path} ---\n${notice.text}`)].join('\n')),
    ...(skipped.size ? ['\nNot installed:', ...Array.from(skipped).sort()] : [])].join('\n');
  return { text, packages };
}

module.exports = { createDesktopNotices, createDesktopModuleNotices };
