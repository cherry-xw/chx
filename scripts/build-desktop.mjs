import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { build } from 'vite'
import { gitSource } from '../../../tools/desktop-build-integrity.cjs'

const frontend = fileURLToPath(new URL('..', import.meta.url))
const tooling = fileURLToPath(new URL('../../..', import.meta.url))
const args = process.argv.slice(2).filter(arg => arg !== '--')
if (args.some(arg => arg !== '--allow-dirty') || args.length > 1) throw new Error('Usage: build:desktop [--allow-dirty]')
const allowDirty = args.includes('--allow-dirty')
// Fail before type-check/output work when formal provenance is unavailable.
gitSource(frontend, allowDirty)
gitSource(tooling, allowDirty)
const require = createRequire(import.meta.url)
const checker = path.join(path.dirname(require.resolve('vue-tsc/package.json')), 'bin/vue-tsc.js')
const result = spawnSync(process.execPath, ['--max-old-space-size=1024', checker, '--build', '--force'], { cwd: frontend, stdio: 'inherit' })
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status || 1)
await build({ root: frontend, configFile: path.join(frontend, 'vite.desktop.config.ts') })
