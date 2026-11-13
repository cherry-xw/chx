import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gitSource, sha256, canonicalPath, regularFiles } from '../../../tools/desktop-build-integrity.cjs'
import { createDesktopModuleNotices } from '../../../tools/desktop-notices.cjs'

const frontend = fileURLToPath(new URL('..', import.meta.url))
const tooling = fileURLToPath(new URL('../../..', import.meta.url))
export const WEB_MANIFEST = 'desktop-web-manifest.json'
const allowedFiles = new Set(['src/api/desktop.ts', 'src/api/desktopBridge.ts', 'src/api/localWeb.ts', 'src/stores/desktop.ts', 'src/stores/desktopUploads.ts', 'src/stores/theme.ts', 'src/assets/base.css', 'src/pages/desktop/index.vue'])
const forbiddenDesktop = /^src\/features\/desktop\/(?:entry\.ts|transport\/(?:index|cloud|extension)\.ts)$/
export function assertDesktopSource(relative) {
  if (allowedFiles.has(relative) || relative.startsWith('src/desktop-local/') || relative.startsWith('src/features/desktop/') && !forbiddenDesktop.test(relative)) return
  throw new Error(`Desktop-only build rejects application module: ${relative}`)
}
export function desktopWebPlugin({ allowDirty = false } = {}) {
  let source, tools
  return {
    name: 'desktop-only-boundary-and-manifest',
    enforce: 'post',
    apply: 'build',
    transformIndexHtml: { order: 'post', handler: () => [{ tag: 'script', attrs: { src: './theme-init.js' }, injectTo: 'head-prepend' }] },
    buildStart() {
      source = gitSource(frontend, allowDirty)
      tools = gitSource(tooling, allowDirty)
      if (!source.revision || !tools.revision) throw new Error('Desktop web build requires frontend and tooling revisions even for a dirty snapshot')
      const output = path.join(frontend, 'dist-desktop')
      if (canonicalPath(output) !== path.join(fs.realpathSync(frontend), 'dist-desktop')) throw new Error('Desktop output must not be a link')
      if (fs.existsSync(output) && fs.readdirSync(output).length && !fs.existsSync(path.join(output, WEB_MANIFEST))) throw new Error('Refusing to clean an unrecognized Desktop output directory')
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const appModules = new Set(), bundled = new Set(), chunks = []
        // Check loaded modules, not just visible UI or the tree-shaken output.
        for (const id of this.getModuleIds()) {
          const module = this.getModuleInfo(id)
          if (module?.isExternal) throw new Error(`Desktop build has an external runtime import: ${id}`)
          if (id.startsWith('\0')) continue
          // CryptoJS probes Node crypto behind a guarded fallback. Vite replaces
          // only that optional require with its bundled empty browser shim.
          if (id === '__vite-browser-external' && module?.importers.length && module.importers.every(importer => importer.endsWith('/crypto-js/core.js'))) continue
          const relative = path.relative(frontend, id.split('?')[0]).split(path.sep).join('/')
          if (relative.startsWith('src/')) { assertDesktopSource(relative); appModules.add(relative) }
          else if (!id.includes('/node_modules/') && !['desktop.html'].includes(relative)) throw new Error(`Unexpected Desktop module: ${relative}; importers: ${module?.importers.join(', ')}`)
        }
        for (const item of Object.values(bundle)) {
          if (item.type !== 'chunk') continue
          for (const id of Object.keys(item.modules)) bundled.add(id)
          chunks.push({ file: item.fileName, imports: item.imports, dynamicImports: item.dynamicImports })
        }
        if (!appModules.has('src/desktop-local/entry.ts') || !appModules.has('src/pages/desktop/index.vue')) throw new Error('Desktop entry adapter or shared workspace is absent')
        const notices = createDesktopModuleNotices(bundled)
        this.emitFile({ type: 'asset', fileName: 'desktop-third-party-notices.txt', source: notices.text })
        this.emitFile({ type: 'asset', fileName: 'theme-init.js', source: fs.readFileSync(path.join(frontend, 'src/desktop-local/theme-init.js')) })
        this.emitFile({ type: 'asset', fileName: 'desktop-module-graph.txt', source: JSON.stringify({ schemaVersion: 1,
          applicationModules: [...appModules].sort(), chunks: chunks.sort((a, b) => a.file.localeCompare(b.file)),
          packages: notices.packages.map(({ name, version }) => ({ name, version }))
        }, null, 2) + '\n' })
        const html = bundle['desktop.html']
        if (!html || html.type !== 'asset') throw new Error('Desktop HTML entry is missing')
        // Rolldown tracks emitted assets separately from the bundle facade.
        // Renaming that facade object alone can drop the HTML from disk.
        delete bundle['desktop.html']
        this.emitFile({ type: 'asset', fileName: 'index.html', source: html.source })
      }
    },
    writeBundle: {
      order: 'post',
      handler(options) {
        if (!options.dir) throw new Error('Desktop build requires a disk output directory')
        // Hash the final written bytes: assets emitted from generateBundle need
        // not appear immediately in its bundle facade (Vite 8/Rolldown).
        const output = path.resolve(options.dir)
        const files = {}
        for (const filename of regularFiles(output)) {
          if (!/^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:html|js|css|txt|svg|png|jpe?g|gif|ico|woff2?|ttf|webp)$/.test(filename)) throw new Error(`Unsupported Desktop asset: ${filename}`)
          files[filename] = sha256(fs.readFileSync(path.join(output, filename)))
        }
        for (const name of ['index.html', 'theme-init.js', 'desktop-module-graph.txt', 'desktop-third-party-notices.txt']) {
          if (!Object.hasOwn(files, name)) throw new Error(`Desktop output asset is missing: ${name}`)
        }
        fs.writeFileSync(path.join(output, WEB_MANIFEST), JSON.stringify({ schemaVersion: 1, desktopProtocolVersion: 1, localWebProtocolVersion: 1,
          frontendRevision: source.revision, toolingRevision: tools.revision, dirty: source.dirty || tools.dirty, files
        }, null, 2) + '\n')
      }
    }
  }
}
