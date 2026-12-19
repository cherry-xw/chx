import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import vueDevTools from 'vite-plugin-vue-devtools'
import { createDesktopNotices } from '../../tools/desktop-notices.cjs'
import { DEFAULT_CONFIG, loadPublicConfig } from '../../tools/desktop-local-config.cjs'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'))

// https://vitejs.dev/config/
export default defineConfig(() => {
  // Cloud-only development and deployment remain possible when public extension config is absent; release builds never invent extension identities.
  const published = existsSync(DEFAULT_CONFIG) ? loadPublicConfig().config : null
  return {
  plugins: [vue(), vueJsx(), vueDevTools(), {
    name: 'desktop-dependency-notices',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'desktop-third-party-notices.txt', source: createDesktopNotices(fileURLToPath(new URL('.', import.meta.url))).text })
    }
  }],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __DESKTOP_LOCAL_CONFIG__: JSON.stringify(published ? { bridgeVersion: published.bridgeVersion, extensionId: published.extensionId,
      allowedWebOrigins: published.allowedWebOrigins, defaultPort: published.defaultPort, websiteUrl: published.websiteUrl } : null)
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // The package's browser entry is UMD and pulls in Vue's runtime compiler.
      'vue-slicksort': 'vue-slicksort/dist/vue-slicksort.esm.js'
    }
  },
  optimizeDeps: {
    include: ['mqtt']
  },
  server: {
    proxy: {
      '/api/desktop': {
        target: 'http://127.0.0.1:4010',
        changeOrigin: true,
        ws: true
      },
      '/api': {
        target: process.env.SITE_API_PROXY_TARGET || 'https://www.xcherry.top',
        changeOrigin: true,
        ws: true
      }
    }
  }
  }
})
