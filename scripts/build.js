#!/usr/bin/env node
/**
 * 构建后端生产发布包到 dist/
 *
 * 用法：npm run build
 *
 * 产物内容（dist/）：
 *   - 运行时目录：bin/、db/、middleware/、routes/、utils/、desktop/
 *   - 运行时入口与配置：app.js、config.js、.env.example
 *   - 依赖清单：生产 package.json 与从根锁导出的 pnpm-lock.yaml
 */
const fs = require('fs');
const path = require('path');
const { createDesktopNotices } = require('../../../tools/desktop-notices.cjs');

const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');

const RUNTIME_DIRS = ['bin', 'db', 'middleware', 'routes', 'utils', 'desktop'];
const RUNTIME_FILES = ['app.js', 'config.js', 'ecosystem.config.js', '.env.example', '.env.desktop.example'];
const DEV_ONLY_DEPS = new Set(['nodemon']);

function buildProductionPackageJson(pkgPath) {
  const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const dependencies = {};

  for (const [name, version] of Object.entries(raw.dependencies || {})) {
    if (!DEV_ONLY_DEPS.has(name)) {
      dependencies[name] = version;
    }
  }

  return {
    name: raw.name,
    version: raw.version,
    private: raw.private !== false,
    packageManager: 'pnpm@9.15.0',
    engines: raw.engines,
    scripts: {
      start: 'node ./bin/www',
      'start:desktop': 'node ./desktop/bin/www.js',
      dispose: 'pm2 startOrRestart ecosystem.config.js'
    },
    dependencies
  };
}

function buildProductionLockfile(source, dependencies) {
  if (!source.startsWith("lockfileVersion: '9.0'")) throw new Error('[build] Unsupported pnpm lockfile format');
  const importer = source.match(/^ {2}workspace\/backend:\n([\s\S]*?)(?=^ {2}\S|^packages:)/m)?.[1];
  const entries = importer?.match(/^ {4}dependencies:\n([\s\S]*?)(?=^ {4}\S|$(?![\s\S]))/m)?.[1];
  if (!entries) throw new Error('[build] Root lockfile has no backend dependencies');
  const blocks = entries.match(/^ {6}\S[^\n]*:\n(?:^ {8}[^\n]*\n)*/gm) || [];
  const selected = [];
  const found = new Set();
  for (const block of blocks) {
    const name = block.split(':\n')[0].trim().replace(/^['"]|['"]$/g, '');
    if (!Object.hasOwn(dependencies, name)) continue;
    const specifier = block.match(/^ {8}specifier: (.+)$/m)?.[1].replace(/^['"]|['"]$/g, '');
    if (specifier !== dependencies[name]) throw new Error(`[build] Lockfile specifier mismatch: ${name}`);
    found.add(name);
    selected.push(block);
  }
  if (found.size !== Object.keys(dependencies).length) throw new Error('[build] Backend dependencies missing from root lockfile');
  const header = source.slice(0, source.indexOf('importers:'));
  const graph = source.slice(source.indexOf('\npackages:'));
  if (!graph.startsWith('\npackages:')) throw new Error('[build] Lockfile package graph missing');
  return `${header}importers:\n\n  .:\n    dependencies:\n${selected.join('')}${graph}`;
}

function build() {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  for (const dir of RUNTIME_DIRS) {
    const src = path.join(ROOT, dir);
    const dest = path.join(DIST_DIR, dir);
    if (!fs.existsSync(src)) {
      throw new Error(`[build] 缺少运行时目录：${src}`);
    }
    fs.cpSync(src, dest, { recursive: true });
  }

  for (const file of RUNTIME_FILES) {
    const src = path.join(ROOT, file);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(DIST_DIR, file));
    }
  }

  const wwwPath = path.join(DIST_DIR, 'bin', 'www');
  if (fs.existsSync(wwwPath)) {
    fs.chmodSync(wwwPath, 0o755);
  }
  const desktopWwwPath = path.join(DIST_DIR, 'desktop', 'bin', 'www.js');
  if (fs.existsSync(desktopWwwPath)) {
    fs.chmodSync(desktopWwwPath, 0o755);
  }
  const helperPyPath = path.join(DIST_DIR, 'desktop', 'helper', 'desktop_helper.py');
  if (fs.existsSync(helperPyPath)) {
    fs.chmodSync(helperPyPath, 0o755);
  }

  const prodPkg = buildProductionPackageJson(path.join(ROOT, 'package.json'));
  fs.writeFileSync(
    path.join(DIST_DIR, 'package.json'),
    `${JSON.stringify(prodPkg, null, 2)}\n`,
    'utf8'
  );
  const rootLockPath = path.resolve(ROOT, '../../pnpm-lock.yaml');
  fs.writeFileSync(path.join(DIST_DIR, 'pnpm-lock.yaml'), buildProductionLockfile(fs.readFileSync(rootLockPath, 'utf8'), prodPkg.dependencies));
  fs.writeFileSync(path.join(DIST_DIR, 'desktop-third-party-notices.txt'), createDesktopNotices(ROOT).text);

  console.log(`[build] 后端发布包已生成：${DIST_DIR}`);
}

if (require.main === module) {
  try {
    build();
  } catch (err) {
    console.error(err.message || err);
    process.exitCode = 1;
  }
}

module.exports = { buildProductionPackageJson, buildProductionLockfile };
