import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { assertDesktopSource, desktopWebPlugin, WEB_MANIFEST } from '../../scripts/desktop-build-plugin.mjs'
import { createDesktopModuleNotices } from '../../../../tools/desktop-notices.cjs'
import { verifyFileManifest } from '../../../../tools/desktop-build-integrity.cjs'
import { loadStaticWeb } from '../../../local-runtime/src/http/staticWeb.cjs'
import { build } from 'vite'

const frontend = fileURLToPath(new URL('../..', import.meta.url))
const temporary = t => {
  const root = fs.mkdtempSync('/tmp/opencode/desktop-web-build-')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
test('local web build: a strict application allowlist rejects website auth/router/framework, cloud and extension even if tree-shaken', () => {
  for (const relative of ['src/desktop-local/main.ts', 'src/desktop-local/entry.ts', 'src/pages/desktop/index.vue', 'src/features/desktop/apps/EditorApp.vue', 'src/stores/theme.ts']) assert.doesNotThrow(() => assertDesktopSource(relative))
  for (const relative of ['src/main.ts', 'src/App.vue', 'src/router/index.ts', 'src/pages/desktop/connections.vue', 'src/pages/main/mqtt/index.vue', 'src/components/layer/Header.vue', 'src/stores/counter.ts', 'src/api/index.ts', 'src/api/middleware/token.ts', 'src/features/desktop/entry.ts', 'src/features/desktop/transport/index.ts', 'src/features/desktop/transport/cloud.ts', 'src/features/desktop/transport/extension.ts']) assert.throws(() => assertDesktopSource(relative), /rejects application module/)
})

test('local web build: generated fixture manifest closes the exact asset set and is accepted by the actual host loader', t => {
  const root = temporary(t)
  const ids = ['src/desktop-local/main.ts', 'src/desktop-local/entry.ts', 'src/pages/desktop/index.vue'].map(name => path.join(frontend, name))
  const vueModule = fileURLToPath(import.meta.resolve('vue'))
  ids.push(vueModule)
  const bundle = {
    'desktop.html': { type: 'asset', fileName: 'desktop.html', source: '<!doctype html><script type="module" src="./assets/desktop.js"></script>' },
    'assets/desktop.js': { type: 'chunk', fileName: 'assets/desktop.js', code: 'export const fixture = true;', imports: [], dynamicImports: [], modules: { [vueModule]: {} } }
  }
  const plugin = desktopWebPlugin({ allowDirty: true })
  plugin.buildStart()
  plugin.generateBundle.handler.call({ getModuleIds: () => ids, getModuleInfo: () => ({ isExternal: false, importers: [] }), emitFile: asset => { bundle[asset.fileName] = asset } }, {}, bundle)
  assert.equal(Boolean(bundle['desktop.html']), false)
  assert.equal(Boolean(bundle['index.html']), true)
  for (const [name, item] of Object.entries(bundle)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), item.type === 'chunk' ? item.code : item.source)
  }
  plugin.writeBundle.handler({ dir: root })
  const manifest = JSON.parse(fs.readFileSync(path.join(root, WEB_MANIFEST), 'utf8'))
  assert.deepEqual(fs.readdirSync(root, { recursive: true }).filter(name => fs.statSync(path.join(root, name)).isFile() && name !== WEB_MANIFEST).sort(), Object.keys(manifest.files).sort())
  verifyFileManifest(root, manifest.files, WEB_MANIFEST)
  assert.equal(loadStaticWeb(root).manifest.frontendRevision, manifest.frontendRevision)
  assert.equal(manifest.dirty, true)
  const graph = JSON.parse(fs.readFileSync(path.join(root, 'desktop-module-graph.txt'), 'utf8'))
  assert.deepEqual(graph.applicationModules, ids.slice(0, 3).map(id => path.relative(frontend, id)).sort())
  assert.equal(graph.packages.some(pkg => pkg.name === 'vue'), true)
  fs.writeFileSync(path.join(root, 'index.html'), 'tampered')
  assert.throws(() => loadStaticWeb(root), /integrity/)
})

test('local web build: module-derived notices include exact packages and refuse missing license bodies rather than inventing ISC text', t => {
  const root = temporary(t)
  const pkg = path.join(root, 'node_modules/test-package')
  fs.mkdirSync(pkg, { recursive: true })
  const filename = path.join(pkg, 'index.js')
  fs.writeFileSync(filename, 'export default true')
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'test-package', version: '1.2.3', author: 'author', license: 'ISC' }))
  assert.throws(() => createDesktopModuleNotices([filename]), /Missing.*license text/)
  fs.writeFileSync(path.join(pkg, 'LICENSE'), 'Fixture license body, not a real redistribution grant.')
  const notices = createDesktopModuleNotices([filename, `${filename}?commonjs-proxy`, '\0virtual'])
  assert.equal(notices.packages.length, 1)
  assert.match(notices.text, /test-package@1\.2\.3/)
  assert.match(notices.text, /Fixture license body/)
})

test('local web build: real Vite fixture pipeline emits renamed HTML and all hashed assets accepted by the host', async t => {
  const root = temporary(t)
  // These three application modules are replaced in memory, not on disk. This
  // checks Vite hook ordering/emit semantics, not the complete product build or
  // its currently blocked chery-fetch license input.
  const main = path.join(frontend, 'src/desktop-local/main.ts')
  const entry = path.join(frontend, 'src/desktop-local/entry.ts')
  const workspace = path.join(frontend, 'src/pages/desktop/index.vue')
  await build({ configFile: false, root: frontend, base: './', publicDir: false, logLevel: 'silent',
    plugins: [{ name: 'test-only-in-memory-modules', enforce: 'pre', load(id) {
      if (id === main) return `import './entry.ts'; import ${JSON.stringify(workspace)};`
      if (id === entry || id === workspace) return `import { ref } from 'vue'; console.log(ref('vite-fixture').value);`
    } }, desktopWebPlugin({ allowDirty: true })],
    build: { outDir: root, emptyOutDir: false, sourcemap: false, rollupOptions: { input: path.join(frontend, 'desktop.html') } }
  })
  const manifest = JSON.parse(fs.readFileSync(path.join(root, WEB_MANIFEST), 'utf8'))
  assert.deepEqual(fs.readdirSync(root, { recursive: true }).filter(name => fs.statSync(path.join(root, name)).isFile() && name !== WEB_MANIFEST).sort(), Object.keys(manifest.files).sort())
  verifyFileManifest(root, manifest.files, WEB_MANIFEST)
  assert.equal(loadStaticWeb(root).manifest.frontendRevision, manifest.frontendRevision)
  assert.equal(fs.existsSync(path.join(root, 'desktop.html')), false)
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  assert.match(html, /src="\.\/theme-init\.js"/)
  assert.match(html, /src="\.\/assets\/[^"\s]+\.js"/)
  for (const name of ['theme-init.js', 'desktop-module-graph.txt', 'desktop-third-party-notices.txt']) assert.equal(Object.hasOwn(manifest.files, name), true)
})

test('local web build: blocking local theme bootstrap restores six combinations without website token reads or inline scripts', () => {
  const script = fs.readFileSync(new URL('../../src/desktop-local/theme-init.js', import.meta.url), 'utf8')
  for (const palette of ['cobalt', 'terracotta', 'wine']) for (const mode of ['light', 'dark']) {
    const attrs = { dataset: {}, style: {}, classList: { toggle(name, enabled) { attrs[name] = enabled } } }
    const reads = []
    vm.runInNewContext(script, { document: { documentElement: attrs }, localStorage: { getItem(key) { reads.push(key); return key === 'chery-palette' ? palette : mode } }, matchMedia: () => ({ matches: false }) })
    assert.equal(attrs.dataset.palette, palette)
    assert.equal(attrs.dark, mode === 'dark')
    assert.equal(attrs.style.colorScheme, mode)
    assert.deepEqual(reads.sort(), ['chery-palette', 'chery-theme'])
  }
  const tags = desktopWebPlugin().transformIndexHtml.handler()
  assert.deepEqual(tags[0].attrs, { src: './theme-init.js' })
  const html = fs.readFileSync(new URL('../../desktop.html', import.meta.url), 'utf8')
  assert.doesNotMatch(html, /<script[^>]*>\s*[^<\s]/)
  assert.match(html, /noindex, nofollow/)
})
