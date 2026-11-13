import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import { desktopWebPlugin } from './scripts/desktop-build-plugin.mjs'

const source = (relative: string) => fileURLToPath(new URL(`./src/${relative}`, import.meta.url))
export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [vue(), vueJsx(), desktopWebPlugin({ allowDirty: process.argv.includes('--allow-dirty') })],
  define: { __DESKTOP_LOCAL_CONFIG__: 'null' },
  resolve: { alias: [
    { find: /^@\/features\/desktop\/entry$/, replacement: source('desktop-local/entry.ts') },
    { find: /^@\/stores\/counter$/, replacement: source('stores/theme.ts') },
    { find: '@', replacement: source('') },
    { find: 'vue-slicksort', replacement: 'vue-slicksort/dist/vue-slicksort.esm.js' }
  ] },
  build: {
    outDir: 'dist-desktop',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: { input: fileURLToPath(new URL('./desktop.html', import.meta.url)) }
  }
})
