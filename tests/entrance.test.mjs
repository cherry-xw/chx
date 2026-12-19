import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import { registerHooks } from 'node:module'
import { createRenderer, defineComponent, effectScope, h, KeepAlive, nextTick, ref } from 'vue'
import { compileStyle, parse } from 'vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import { colorPalettes, useModeStore, useUserInfoStore } from '../src/stores/counter.ts'
import { useLinkOpeningStore } from '../src/stores/link-opening.ts'
import { useVueFlowHistory } from '../src/composables/useVueFlowHistory.ts'

test('workflow undo restores empty graph and redo survives restore until a new edit', async () => {
  const graph = ref({ nodes: [], edges: [] })
  const history = useVueFlowHistory(() => graph.value, value => { graph.value = value })
  graph.value.nodes.push({ id: 'a' }, { id: 'b' })
  await nextTick()
  graph.value.edges.push({ source: 'a', target: 'b' })
  await nextTick()
  history.undo()
  await nextTick()
  assert.equal(graph.value.edges.length, 0)
  history.undo()
  await nextTick()
  assert.equal(graph.value.nodes.length, 0)
  history.redo()
  await nextTick()
  assert.equal(graph.value.nodes.length, 2)
  assert.equal(history.canRedo.value, true)
  graph.value.nodes[0].label = '修改'
  await nextTick()
  assert.equal(history.canRedo.value, false)
})
import { useActivityMotionStore } from '../src/stores/activity-motion.ts'
import {
  personalServices,
  serviceCategories,
  serviceLinks,
  visiblePersonalServices
} from '../src/data/personal-services.ts'
import { nextSpotlightKey } from '../src/utils/motion-focus.ts'
import { buildSearchURL, searchEngines } from '../src/data/search-engines.ts'
import { directory, directoryTopics, featuredSites } from '../src/data/directory.ts'
import {
  normalizeDirectoryOrder,
  mergeVisibleOrder,
  moveVisibleBlock
} from '../src/utils/directory-order.ts'
import {
  HEAT_HALF_LIFE_MS,
  MIN_ACTIVE_SCORE,
  heatScore,
  maxHeat,
  pickTopByHeat,
  rankByHeat,
  readHeat,
  recordHeat,
  writeHeat
} from '../src/utils/usage-heat.ts'

import {
  buildSiteSearchItems,
  computeSearchHeatBonus,
  extractPinyinTokens,
  getItemHeatScore,
  rankSiteSearchItems,
  scoreSiteSearchItem
} from '../src/utils/site-search.ts'

function memoryStorage() {
  const values = new Map()
  return {
    getItem(key) {
      return values.get(key) ?? null
    },
    setItem(key, value) {
      values.set(key, value)
    }
  }
}

test('Hermes and manager are grouped as AI services with the confirmed Hermes URL', () => {
  assert.ok(serviceCategories.some((category) => category.id === 'ai' && category.name === 'AI 服务'))
  const hermes = personalServices.find((service) => service.name === 'Hermes Dashboard')
  const manager = personalServices.find((service) => service.name === 'manager')
  assert.ok(hermes)
  assert.ok(manager)
  assert.equal(hermes.category, 'ai')
  assert.equal(manager.category, 'ai')
  assert.deepEqual(serviceLinks(hermes), [
    { label: '外网直达', url: 'https://hermes.xcherry.top/' },
    { label: '隧道打开', url: 'http://10.2.3.6:9119/' },
    { label: '局域网打开', url: 'http://192.168.68.164:9119/' }
  ])
})

test('manager, NapCat QQ, and 音乐播放 expose the confirmed tunnel and LAN URLs without an invented domain', () => {
  for (const [name, port] of [
    ['manager', 39980],
    ['NapCat QQ', 6099],
    ['音乐播放', 8488]
  ]) {
    const matches = personalServices.filter((service) => service.name === name)
    assert.equal(matches.length, 1)
    assert.equal(matches[0].port, port)
    assert.deepEqual(serviceLinks(matches[0]), [
      { label: '隧道打开', url: `http://10.2.3.6:${port}/` },
      { label: '局域网打开', url: `http://192.168.68.164:${port}/` }
    ])
  }
  const urls = personalServices.flatMap(serviceLinks).map((link) => link.url)
  assert.equal(new Set(urls).size, urls.length)
})

test('FreeCAD is a private service with an HTTPS tunnel entry', () => {
  const service = visiblePersonalServices(true).find(({ name }) => name === 'FreeCAD')
  assert.ok(service)
  assert.equal(service.category, 'devops')
  assert.deepEqual(serviceLinks(service), [
    { label: '隧道打开', url: 'https://10.2.3.6:18446/' }
  ])
  assert.equal(visiblePersonalServices(false).some(({ name }) => name === 'FreeCAD'), false)
})

test('KDE and temporary desktops are absent from the service catalogue and site search', () => {
  const searchItems = buildSiteSearchItems({ isLoggedIn: true })
  for (const name of ['KDE 桌面', '临时桌面']) {
    assert.equal(personalServices.some((service) => service.name === name), false, name)
    assert.equal(searchItems.some((item) => item.id === `service:${name}`), false, name)
  }
})

test('noVNC links from FRP, EasyTier and LAN all enter the Steam startup page', () => {
  const matches = personalServices.filter((service) => service.name === 'noVNC')
  assert.equal(matches.length, 1)
  assert.equal(matches[0].category, 'remote-desktop')
  assert.equal(matches[0].port, 443)
  assert.deepEqual(serviceLinks(matches[0]), [
    { label: 'FRP 专用', url: 'https://yz.xcherry.top:38081/steam/' },
    { label: '隧道打开', url: 'https://10.2.3.6/steam/' },
    { label: '局域网打开', url: 'https://192.168.68.164/steam/' }
  ])
  assert.match(matches[0].description, /启动或检查运行状态后进入 noVNC/)
})

test('Steam / Sunshine preserves its HTTPS configuration URLs and Moonlight description', () => {
  const matches = personalServices.filter((service) => service.name === 'Steam / Sunshine')
  assert.equal(matches.length, 1)
  assert.equal(matches[0].category, 'remote-desktop')
  assert.deepEqual(serviceLinks(matches[0]), [
    { label: '隧道打开', url: 'https://10.2.3.6:47990/' },
    { label: '局域网打开', url: 'https://192.168.68.164:47990/' }
  ])
  assert.match(matches[0].description, /Sunshine 配置面板.*Moonlight.*局域网/)
})

test('public personal services expose Pocket ID and Git, and omit internal IPs when anonymous', () => {
  const publicServices = visiblePersonalServices(false)
  assert.deepEqual(
    publicServices.map((service) => service.name),
    ['Bitwarden', 'Pocket ID', 'Git', 'Hermes Dashboard', 'noVNC']
  )
  const pocket = publicServices.find((service) => service.name === 'Pocket ID')
  const git = publicServices.find((service) => service.name === 'Git')
  assert.equal(pocket?.category, 'security')
  assert.equal(git?.category, 'devops')
  assert.deepEqual(serviceLinks(pocket, { includeInternal: false }), [
    { label: '外网直达', url: 'https://pocket.xcherry.top/' }
  ])
  assert.deepEqual(serviceLinks(git, { includeInternal: false }), [
    { label: '外网直达', url: 'https://git.xcherry.top/' }
  ])

  for (const service of publicServices) {
    const anonLinks = serviceLinks(service, { includeInternal: false })
    assert.ok(anonLinks.length > 0, `${service.name} should have at least one public link`)
    assert.ok(
      anonLinks.every(
        (link) =>
          (link.label === '外网直达' || link.label === 'FRP 专用') &&
          !link.url.includes('192.168.68.') &&
          !link.url.includes('10.2.3.')
      )
    )
  }

  const allServices = visiblePersonalServices(true)
  assert.equal(allServices.length, personalServices.length)
  assert.ok(allServices.some((service) => service.name === 'Home Assistant' && !service.publicAccess))
})

test('decorative motion has one shared toggle and resets for a new app session', () => {
  const pinia = createPinia()
  const motion = useActivityMotionStore(pinia)
  assert.equal(motion.enabled, true)
  motion.toggle()
  assert.equal(useActivityMotionStore(pinia).enabled, false)
  motion.toggle()
  assert.equal(motion.enabled, true)
  assert.equal(useActivityMotionStore(createPinia()).enabled, true)
})

test('spotlight rotation follows the supplied visible order and recovers after filtering', () => {
  assert.equal(nextSpotlightKey([], 'a'), undefined)
  assert.equal(nextSpotlightKey(['a', 'b', 'c'], undefined), 'a')
  assert.equal(nextSpotlightKey(['a', 'b', 'c'], 'a'), 'b')
  assert.equal(nextSpotlightKey(['a', 'b', 'c'], 'c'), 'a')
  assert.equal(nextSpotlightKey(['b', 'c'], 'a'), 'b')
  assert.equal(nextSpotlightKey(['b'], 'b'), 'b')
})

test('compiled glow selectors target decorative children rather than styling whole panels', () => {
  for (const [file, target] of [
    ['MotionText', 'text-shine'],
    ['TopicPulse', 'motif-moving']
  ]) {
    const source = readFileSync(
      new URL(`../src/components/motion/${file}.vue`, import.meta.url),
      'utf8'
    )
    const { descriptor } = parse(source)
    const css = compileStyle({
      source: descriptor.styles[0].content,
      filename: `${file}.vue`,
      id: 'data-v-test',
      scoped: true
    })
    assert.deepEqual(css.errors, [])
    assert.match(
      css.code,
      new RegExp(
        `\\.motion-focus-target\\[data-ambient='true'\\][^{]*\\.${target}\\[data-v-test\\]`
      )
    )
    assert.match(css.code, /prefers-reduced-motion: reduce/)
    assert.match(source, /aria-hidden="true"/)
    assert.doesNotMatch(source, /:global\(/)
  }
})

test('CRT overlay uses random content tears instead of a continuous scan roll', () => {
  const source = readFileSync(
    new URL('../src/components/motion/CrtOverlay.vue', import.meta.url),
    'utf8'
  )
  assert.match(source, /Math\.random\(\)/)
  assert.match(source, /setTimeout/)
  assert.match(source, /clearTimeout/)
  assert.match(source, /motion\.allowed/)
  assert.match(source, /feTurbulence/)
  assert.match(source, /feDisplacementMap/)
  assert.match(source, /backdrop-filter: url\(#crt-tear-filter\)/)
  assert.match(source, /prefers-reduced-motion: reduce/)
  assert.match(source, /aria-hidden="true"/)
  assert.doesNotMatch(source, /crt-roll/)
  assert.doesNotMatch(source, /@keyframes/)

  const tabManage = readFileSync(
    new URL('../src/components/layer/TabManage.vue', import.meta.url),
    'utf8'
  )
  assert.match(tabManage, /route\.name === 'entrance' \|\| route\.name === 'services'/)
  assert.match(tabManage, /<CrtOverlay v-if="crtPage" \/>/)
})

test('service groups and directory categories delegate their fill to cards', () => {
  const services = readFileSync(
    new URL('../src/pages/main/services/index.vue', import.meta.url),
    'utf8'
  )
  assert.doesNotMatch(services, /(?:^|\n)\.service-group\s*\{[^}]*background:/)
  assert.match(services, /(?:^|\n)\.group-heading\s*\{[^}]*background: var\(--color-panel-header\)/)
  assert.match(services, /(?:^|\n)\.service-card\s*\{[^}]*background: var\(--color-surface\)/)

  const home = readFileSync(
    new URL('../src/pages/main/entrance/index.vue', import.meta.url),
    'utf8'
  )
  assert.doesNotMatch(home, /(?:^|\n)\.category-panel\s*\{[^}]*background:/)
  assert.match(home, /(?:^|\n)\.category-heading\s*\{[^}]*background: var\(--color-panel-header\)/)
  assert.match(
    home,
    /\.site-row > :deep\(\.site-card\) \{[^}]*border: 1px solid var\(--color-border\);[^}]*background: var\(--color-surface\);/
  )
})

test('hover border light belongs only to the direct data row and disappears when hover ends', () => {
  const source = readFileSync(
    new URL('../src/components/motion/MotionGlow.vue', import.meta.url),
    'utf8'
  )
  const { descriptor } = parse(source)
  const css = compileStyle({
    source: descriptor.styles[0].content,
    filename: 'MotionGlow.vue',
    id: 'data-v-test',
    scoped: true
  }).code
  assert.doesNotMatch(css, /data-ambient|motion-focus-target:hover/)
  assert.match(css, /\.motion-row:hover\s*>\s*\.motion-glow\.is-running\[data-v-test\]/)
  assert.match(css, /\.motion-row:hover\s*>\s*\.is-running\s*>\s*\.motion-beam\[data-v-test\]/)
  assert.match(source, /opacity: 0;[\s\S]*transition: none;/)
  assert.match(source, /infinite paused/)
  const text = readFileSync(
    new URL('../src/components/motion/MotionText.vue', import.meta.url),
    'utf8'
  )
  assert.match(text, /closest\('\.motion-row'\)/)
  assert.match(
    text,
    /data-ambient='true'\] > :is\(\.site-copy, \.category-heading, \.service-heading\)/
  )
  assert.match(text, /function pointerLeave\(\) \{\s*hovered = false\s*reset\(\)/)
  const topic = readFileSync(
    new URL('../src/components/motion/TopicPulse.vue', import.meta.url),
    'utf8'
  )
  assert.doesNotMatch(topic, /motion-focus-target:hover/)
  const home = readFileSync(
    new URL('../src/pages/main/entrance/index.vue', import.meta.url),
    'utf8'
  )
  assert.doesNotMatch(home, /<MotionGlow/)
})

test('layered motion is integrated without repeated bars or eagerly fragmented directory text', () => {
  const header = readFileSync(
    new URL('../src/components/layer/Header.vue', import.meta.url),
    'utf8'
  )
  assert.match(header, /aria-label="装饰动效"/)
  assert.match(header, /:aria-pressed="activityMotion\.enabled"/)
  assert.match(header, /@click="activityMotion\.toggle"/)
  for (const path of ['entrance', 'services']) {
    const page = readFileSync(
      new URL(`../src/pages/main/${path}/index.vue`, import.meta.url),
      'utf8'
    )
    assert.doesNotMatch(page, /ActivityGlyph/)
    assert.match(page, /useAmbientFocus/)
    assert.match(page, /<MotionText/)
  }
  const card = readFileSync(
    new URL('../src/pages/main/entrance/SiteCard.vue', import.meta.url),
    'utf8'
  )
  assert.match(card, /site-card motion-focus-target motion-row/)
  assert.match(card, /<MotionGlow/)
  const motif = readFileSync(
    new URL('../src/components/motion/TopicPulse.vue', import.meta.url),
    'utf8'
  )
  for (const effect of ['wave', 'play', 'nodes', 'scan', 'code', 'keys', 'spark', 'writing']) {
    assert.match(motif, new RegExp(`return '${effect}'`))
  }
  const text = readFileSync(
    new URL('../src/components/motion/MotionText.vue', import.meta.url),
    'utf8'
  )
  assert.match(text, /const split = ref\(false\)/)
  assert.match(text, /v-if="split"/)
  assert.match(text, /Intl\.Segmenter/)
  assert.match(text, /<span v-for="\(char, index\) in characters"[^>]*class="size-char"/)
  assert.match(text, /v-if="split"[\s\S]{0,160}class="size-char"/)
  assert.match(text, /\.size-char\s*\{[^}]*display: inline-block/)
  assert.match(text, /\.size-char\s*\{[^}]*font-weight: inherit/)
  assert.match(text, /request !== generation/)
  assert.match(text, /context\?\.revert\(\)/)
  assert.match(text, /context\.kill\(false\)/)
  assert.match(text, /clearProps: 'transform,opacity'/)
  assert.match(text, /matches\(':focus-visible'\)/)
  const loader = readFileSync(new URL('../src/utils/motion-engine.ts', import.meta.url), 'utf8')
  assert.match(loader, /import\('gsap'\)/)
  assert.match(loader, /catch\(\(\) => undefined\)/)
})

test('ambient focus avoids a continuous GSAP timeline and prefetches personal services on intent', () => {
  const ambient = readFileSync(
    new URL('../src/composables/useAmbientFocus.ts', import.meta.url),
    'utf8'
  )
  assert.doesNotMatch(ambient, /loadMotionEngine|engine\.timeline|\.to\(\{\}/)
  assert.match(ambient, /setTimeout/)
  assert.match(ambient, /clearTimeout/)
  const home = readFileSync(
    new URL('../src/pages/main/entrance/index.vue', import.meta.url),
    'utf8'
  )
  assert.match(home, /requestIdleCallback/)
  assert.match(home, /import\('@\/pages\/main\/services\/index\.vue'\)/)
  assert.match(home, /@pointerenter="prefetchServices"/)
  assert.match(home, /@focus="prefetchServices"/)
})

test('motion presence reacts to visibility, reduced motion, pause and KeepAlive, with cleanup', async (t) => {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('@/')) {
        return nextResolve(
          new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href,
          context
        )
      }
      return nextResolve(specifier, context)
    }
  })
  const { useMotionPresence } = await import('../src/composables/useMotionPresence.ts')
  hooks.deregister()
  const listeners = new Map()
  const mediaListeners = new Map()
  const doc = {
    hidden: false,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name)
  }
  const media = {
    matches: false,
    addEventListener: (name, listener) => mediaListeners.set(name, listener),
    removeEventListener: (name) => mediaListeners.delete(name)
  }
  const observers = []
  class Observer {
    constructor(callback) {
      this.callback = callback
      observers.push(this)
    }
    observe(element) {
      this.element = element
    }
    disconnect() {
      this.disconnected = true
    }
    emit(isIntersecting) {
      this.callback([{ isIntersecting, target: this.element }])
    }
  }
  const globals = {
    document: doc,
    window: { matchMedia: () => media },
    IntersectionObserver: Observer
  }
  const previous = Object.fromEntries(
    Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true })
  t.after(() => {
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key])
      else delete globalThis[key]
    }
  })
  const setParent = (element, parent) =>
    Object.defineProperty(element, 'parent', {
      value: parent,
      writable: true,
      configurable: true,
      enumerable: false
    })
  function node(tag) {
    const el = { tag, children: [], props: {} }
    setParent(el, null)
    return el
  }
  const renderer = createRenderer({
    createElement: node,
    createText: (text) => {
      const el = { ...node('#text'), text }
      setParent(el, null)
      return el
    },
    createComment: (text) => {
      const el = { ...node('#comment'), text }
      setParent(el, null)
      return el
    },
    insert(child, parent, anchor = null) {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
      const index = anchor ? parent.children.indexOf(anchor) : -1
      parent.children.splice(index < 0 ? parent.children.length : index, 0, child)
      setParent(child, parent)
    },
    remove(child) {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
      setParent(child, null)
    },
    setText: (element, text) => {
      element.text = text
    },
    setElementText: (element, text) => {
      element.text = text
    },
    parentNode: (element) => element.parent,
    nextSibling: (element) =>
      element.parent?.children[element.parent.children.indexOf(element) + 1],
    patchProp: (element, key, previous, next) => {
      element.props[key] = next
    }
  })
  const paused = ref(false)
  const show = ref(true)
  let presence
  const Child = defineComponent({
    setup() {
      const target = ref()
      presence = useMotionPresence(target, paused)
      return () => h('span', { ref: target })
    }
  })
  const pinia = createPinia()
  const app = renderer.createApp({
    render: () => h(KeepAlive, null, { default: () => (show.value ? h(Child) : null) })
  })
  app.use(pinia)
  app.mount(node('root'))
  const motion = useActivityMotionStore(pinia)
  let mounted = true
  t.after(() => {
    if (mounted) {
      app.unmount()
      motion.$dispose()
    }
  })
  assert.equal(presence.running.value, false)
  observers[0].emit(true)
  assert.equal(presence.running.value, true)
  paused.value = true
  assert.equal(presence.running.value, false)
  paused.value = false
  motion.toggle()
  assert.equal(presence.running.value, false)
  motion.toggle()
  assert.equal(presence.running.value, true)
  doc.hidden = true
  listeners.get('visibilitychange')()
  assert.equal(presence.running.value, false)
  doc.hidden = false
  listeners.get('visibilitychange')()
  mediaListeners.get('change')({ matches: true })
  assert.equal(presence.running.value, false)
  mediaListeners.get('change')({ matches: false })
  assert.equal(presence.running.value, true)
  show.value = false
  await nextTick()
  assert.equal(presence.running.value, false)
  show.value = true
  await nextTick()
  assert.equal(presence.running.value, true)
  observers[0].emit(false)
  assert.equal(presence.running.value, false)
  app.unmount()
  motion.$dispose()
  mounted = false
  assert.equal(observers[0].disconnected, true)
  assert.equal(listeners.size, 0)
  assert.equal(mediaListeners.size, 0)

  globalThis.IntersectionObserver = undefined
  const fallbackApp = renderer.createApp(Child)
  const fallbackPinia = createPinia()
  fallbackApp.use(fallbackPinia)
  fallbackApp.mount(node('fallback'))
  assert.equal(presence.running.value, false)
  fallbackApp.unmount()
  useActivityMotionStore(fallbackPinia).$dispose()
})

function browser(t, { saved = null, palette = null, dark = false, storageDisabled = false } = {}) {
  const values = new Map(saved ? [['chery-theme', saved]] : [])
  if (palette) values.set('chery-palette', palette)
  const classes = new Set(['unrelated-class'])
  const listeners = new Map()
  const storageListeners = new Map()
  const media = {
    matches: dark,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name) => listeners.delete(name)
  }
  const storage = {
    getItem(key) {
      if (storageDisabled) throw new Error('Storage disabled')
      return values.get(key) ?? null
    },
    setItem(key, value) {
      if (storageDisabled) throw new Error('Storage disabled')
      values.set(key, value)
    },
    removeItem(key) {
      if (storageDisabled) throw new Error('Storage disabled')
      values.delete(key)
    }
  }
  const globals = {
    localStorage: storage,
    window: {
      matchMedia: () => media,
      addEventListener: (name, callback) => storageListeners.set(name, callback),
      removeEventListener: (name) => storageListeners.delete(name)
    },
    document: {
      createElement: () => ({ getContext: () => null }),
      documentElement: {
        dataset: {},
        classList: {
          toggle: (name, enabled) => (enabled ? classes.add(name) : classes.delete(name))
        },
        style: {}
      }
    }
  }
  const previous = Object.fromEntries(
    Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  const stores = []
  const createStore = () => {
    setActivePinia(createPinia())
    const store = useModeStore()
    stores.push(store)
    return store
  }
  t.after(() => {
    stores.forEach((store) => store.$dispose())
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key])
      else delete globalThis[key]
    }
  })
  return {
    createStore,
    createOpeningStore() {
      setActivePinia(createPinia())
      const store = useLinkOpeningStore()
      stores.push(store)
      return store
    },
    createUserStore() {
      setActivePinia(createPinia())
      const store = useUserInfoStore()
      stores.push(store)
      return store
    },
    storageEvent(key) {
      storageListeners.get('storage')?.({ key })
    },
    openingStorageChange(value) {
      if (value === null) values.delete('chery-link-opening')
      else values.set('chery-link-opening', value)
      storageListeners.get('storage')?.({ key: value === null ? null : 'chery-link-opening' })
    },
    values,
    classes,
    globals,
    systemChange(value) {
      media.matches = value
      listeners.get('change')?.({ matches: value })
    },
    storageChange(value) {
      values.set('chery-theme', value)
      storageListeners.get('storage')?.({ key: 'chery-theme' })
    },
    paletteChange(value) {
      if (value === null) values.delete('chery-palette')
      else values.set('chery-palette', value)
      storageListeners.get('storage')?.({ key: 'chery-palette' })
    },
    clearPreferences() {
      values.clear()
      storageListeners.get('storage')?.({ key: null })
    }
  }
}

const sessionUser = { id: 'user-1', name: '测试用户', userName: 'tester' }

async function servicesSession(t, options) {
  const env = browser(t, options)
  const user = env.createUserStore()
  const backend = {
    calls: 0,
    errors: [],
    request: async () => ({ status: true, data: sessionUser }),
    refresh: async () => ({ status: false, data: null })
  }
  globalThis.__servicesSessionTest = backend
  const moduleURL = (source) => `data:text/javascript,${encodeURIComponent(source)}`
  const mocks = {
    'element-plus': moduleURL(`
      export const ElMessage = { error(message) { globalThis.__servicesSessionTest.errors.push(message) } }
      export const ElNotification = () => ({ close() {} })
    `),
    'chery-fetch': moduleURL(`
      export class Middleware { constructor(handlers) { this.handlers = handlers } }
      export const core = () => {}
      export const ServeCreator = () => () => ({ promise: () => globalThis.__servicesSessionTest.refresh() })
    `),
    '@/router': moduleURL('export const router = { currentRoute: { value: {} }, push() {} }'),
    '@/api/auth': moduleURL(`
      export function requestCurrentUser() {
        globalThis.__servicesSessionTest.calls++
        return { sync: globalThis.__servicesSessionTest.request() }
      }
    `),
    '@/api/chat': moduleURL(`
      export class ChatApiError extends Error {}
      export const chatApi = {
        capabilities: (signal) => globalThis.__servicesSessionTest.chatCapabilities?.(signal) ??
          Promise.resolve({ defaultModelId: null, models: [] }),
        list: (signal) => globalThis.__servicesSessionTest.chatList(signal),
        conversation: (id, signal) => globalThis.__servicesSessionTest.chatConversation(id, signal)
      }
      export async function* subscribeChat() {}
    `)
  }
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (mocks[specifier]) return { url: mocks[specifier], shortCircuit: true }
      if (specifier.startsWith('element-plus/'))
        return { url: moduleURL('export {}'), shortCircuit: true }
      if (specifier.startsWith('@/'))
        return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context)
      if (specifier === './conversation' && context.parentURL?.endsWith('/features/chat/useChat.ts'))
        return nextResolve('./conversation.ts', context)
      return nextResolve(specifier, context)
    }
  })
  t.after(() => {
    hooks.deregister()
    delete globalThis.__servicesSessionTest
  })
  const tokens = await import('../src/api/middleware/token.ts')
  const { servicesSessionGuard: guard } = await import('../src/router/services-session.ts')
  tokens.clearToken()
  // Notifications are unrelated to these tests; avoid scheduling their DOM handlers.
  env.globals.window.isLoginNotificationShow = true
  const login = () =>
    tokens.resetToken({ accessToken: 'access', refreshToken: 'refresh', user: sessionUser })
  return { ...env, user, tokens, guard, backend, login }
}

const servicesTarget = { name: 'services', fullPath: '/main/services?filter=桌面' }
const publicFrom = { name: 'entrance', matched: [{}] }

test('cached user info only restores a logged-in UI when both tokens exist', (t) => {
  const env = browser(t)
  env.values.set('backend-ui', JSON.stringify(sessionUser))
  let user = env.createUserStore()
  assert.equal(user.isLoggedIn, false)
  env.values.set('accessToken', 'access')
  user = env.createUserStore()
  assert.equal(user.isLoggedIn, false)
  env.values.set('refreshToken', 'refresh')
  user = env.createUserStore()
  assert.equal(user.isLoggedIn, true)
  env.values.delete('refreshToken')
  env.storageEvent('refreshToken')
  assert.equal(user.isLoggedIn, false)
  env.values.set('refreshToken', 'refresh')
  env.storageEvent('backend-ui')
  assert.equal(user.isLoggedIn, true)
  env.values.clear()
  env.storageEvent(null)
  assert.equal(user.isLoggedIn, false)
})

test('service navigation stays available across login/logout without losing route metadata', async (t) => {
  const env = await servicesSession(t)
  const { useNavStore } = await import('../src/stores/nav.ts')
  const nav = useNavStore()
  assert(nav.nav.some((item) => item.name === 'services'))
  assert.equal(nav.name2Nav.services.label, '个人服务')
  assert(nav.nav.some((item) => item.name === 'desktop' && item.label === 'SSH 桌面'))
  assert.equal(nav.name2Nav.chat.label, '聊天')
  assert.equal(nav.nav.some((item) => item.name === 'chat'), false)
  env.login()
  assert(nav.nav.some((item) => item.name === 'services'))
  assert.equal(nav.nav.some((item) => item.name === 'chat'), true)
  env.user.updateUserInfo({ ...sessionUser, username: 'chery', isAdmin: true })
  assert.equal(nav.nav.some((item) => item.name === 'chat'), true)
  env.tokens.clearToken()
  assert.equal(env.user.isLoggedIn, false)
  assert(nav.nav.some((item) => item.name === 'services'))
  assert(nav.nav.some((item) => item.name === 'entrance'))
  assert.equal(nav.nav.some((item) => item.name === 'chat'), false)
  assert.equal(env.tokens.hasTokenPair(), false)
  assert.equal(env.values.has('backend-ui'), false)
  nav.$dispose()
})

test('another tab removing a token cannot resurrect an in-memory credential', async (t) => {
  const env = await servicesSession(t)
  env.login()
  env.values.delete('accessToken')
  env.storageEvent('accessToken')
  assert.equal(env.user.isLoggedIn, false)
  assert.equal(env.tokens.getAccessToken(), '')
  assert.equal(env.tokens.hasTokenPair(), false)
})

test('session actions still update the UI and memory tokens when storage is unavailable', async (t) => {
  const env = await servicesSession(t, { storageDisabled: true })
  env.login()
  assert.equal(env.user.isLoggedIn, true)
  assert.equal(env.tokens.hasTokenPair(), true)
  env.tokens.clearToken()
  assert.equal(env.user.isLoggedIn, false)
  assert.equal(env.tokens.hasTokenPair(), false)
})

test('anonymous service URLs stay open in public mode without redirecting to login', async (t) => {
  const env = await servicesSession(t)
  const result = await env.guard(servicesTarget, publicFrom)
  assert.equal(result, undefined)
  assert.equal(env.user.isLoggedIn, false)
  assert.equal(env.backend.calls, 0)
  assert.equal(await env.guard({ name: 'entrance' }, publicFrom), undefined)
  assert.equal(await env.guard({ name: 'desktop', fullPath: '/desktop' }, publicFrom), undefined)
  assert.equal(env.backend.calls, 0)
})

test('same-sid refresh keeps the desktop identity while a new login signals replacement without clearing new tokens', async (t) => {
  const env = await servicesSession(t)
  const token = (sid, revision) => `header.${Buffer.from(JSON.stringify({ id: sessionUser.id, sid, revision })).toString('base64url')}.signature`
  let replacements = 0
  const stop = env.tokens.onTokenSessionChanged(() => { replacements++ })
  t.after(stop)
  env.tokens.resetToken({ accessToken: token('one', 1), refreshToken: 'r1' })
  env.tokens.resetToken({ accessToken: token('one', 2), refreshToken: 'r2' })
  assert.equal(replacements, 0)
  env.tokens.resetToken({ accessToken: token('two', 1), refreshToken: 'r3' })
  assert.equal(replacements, 1)
  assert.equal(env.tokens.getAuthSessionId(sessionUser.id), 'two')
  assert.equal(env.tokens.getAuthSessionId('another-user'), null)
  assert.equal(env.tokens.getAccessToken(), token('two', 1))
  assert.equal(env.tokens.getRefreshToken(), 'r3')
})

test('switching between ordinary Chat accounts clears drafts and ignores late history', async (t) => {
  const env = await servicesSession(t)
  const { useChat } = await import('../src/features/chat/useChat.ts')
  const calls = []
  env.backend.chatList = (signal) => {
    const deferred = Promise.withResolvers()
    calls.push({ signal, ...deferred })
    return deferred.promise
  }
  const loginAs = (id) => {
    const claims = Buffer.from(JSON.stringify({ id, sid: `session-${id}` })).toString('base64url')
    env.tokens.resetToken({ accessToken: `header.${claims}.signature`, refreshToken: 'refresh', user: { ...sessionUser, id } })
  }
  const scope = effectScope()
  t.after(() => scope.stop())
  const chat = scope.run(useChat)
  assert.equal(chat.canOpen.value, false)

  loginAs('first-user')
  assert.equal(chat.canOpen.value, true)
  calls[0].resolve({ items: [{ id: 'first-chat' }], nextCursor: null })
  await Promise.resolve()
  assert.equal(chat.history.value[0].id, 'first-chat')
  chat.draft.value = '上一账号的草稿'
  const previousHistory = chat.loadHistory()

  loginAs('second-user')
  assert.equal(chat.sessionId.value, 'session-second-user')
  assert.equal(chat.draft.value, '')
  assert.deepEqual(chat.history.value, [])
  assert.equal(calls[1].signal.aborted, true)
  calls[2].resolve({ items: [{ id: 'second-chat' }], nextCursor: null })
  calls[1].resolve({ items: [{ id: 'late-first-chat' }], nextCursor: null })
  await previousHistory
  assert.deepEqual(chat.history.value.map(({ id }) => id), ['second-chat'])
})

test('chat load recovery refreshes models, history and current conversation once and keeps the draft', async (t) => {
  const env = await servicesSession(t)
  const { useChat } = await import('../src/features/chat/useChat.ts')
  const capabilities = { defaultModelId: 'model', models: [{ id: 'model', thinking: [] }], maxLength: 100 }
  const history = { items: [{ id: 'chat-1' }], nextCursor: null }
  env.backend.chatCapabilities = async () => capabilities
  env.backend.chatList = async () => history
  env.backend.chatConversation = async () => { throw new Error('offline') }
  const claims = Buffer.from(JSON.stringify({ id: sessionUser.id, sid: 'chat-session' })).toString('base64url')
  env.tokens.resetToken({ accessToken: `header.${claims}.signature`, refreshToken: 'refresh', user: sessionUser })
  const scope = effectScope()
  t.after(() => scope.stop())
  const chat = scope.run(useChat)
  await chat.openConversation('chat-1')
  chat.draft.value = '保留这份草稿'
  assert.equal(chat.loadError.value, '无法读取这段会话。')
  assert.equal(chat.composer.value.sendBlocked, true)

  const calls = []
  const detail = Promise.withResolvers()
  env.backend.chatCapabilities = async () => { calls.push('models'); return capabilities }
  env.backend.chatList = async () => { calls.push('history'); return history }
  env.backend.chatConversation = (id) => { calls.push(id); return detail.promise }
  const retry = chat.refreshChat()
  await chat.refreshChat()
  assert.deepEqual(calls, ['models', 'history', 'chat-1'])
  assert.equal(chat.composer.value.sendBlocked, true)
  detail.resolve({ id: 'chat-1', turns: [] })
  await retry
  assert.equal(chat.loadError.value, '')
  assert.equal(chat.composer.value.sendBlocked, false)
  assert.equal(chat.conversation.value.id, 'chat-1')
  assert.equal(chat.draft.value, '保留这份草稿')
})

test('service entry validates existing credentials and falls back to public view when expired', async (t) => {
  const env = await servicesSession(t)
  env.login()
  env.backend.request = async () => ({ status: true, data: { ...sessionUser, name: '最新资料' } })
  assert.equal(await env.guard(servicesTarget, publicFrom), undefined)
  assert.equal(env.backend.calls, 1)
  assert.equal(env.user.userInfo.name, '最新资料')
  env.backend.request = async () => ({ status: false, data: null })
  assert.equal(await env.guard(servicesTarget, publicFrom), undefined)
  assert.equal(env.user.isLoggedIn, false)
  assert.equal(env.tokens.hasTokenPair(), false)
})

test('non-authentication network errors block service entry without deleting credentials', async (t) => {
  const env = await servicesSession(t)
  env.login()
  env.backend.request = async () => {
    throw new Error('offline')
  }
  assert.equal(await env.guard(servicesTarget, publicFrom), false)
  assert.deepEqual(await env.guard(servicesTarget, { matched: [] }), { name: 'entrance' })
  assert.equal(env.user.isLoggedIn, true)
  assert.equal(env.tokens.hasTokenPair(), true)
  assert.equal(env.backend.errors.length, 2)
})

test('logout during validation falls back to anonymous public view without restoring user session', async (t) => {
  const env = await servicesSession(t)
  env.login()
  env.backend.request = async () => {
    env.tokens.clearToken()
    return { status: true, data: sessionUser }
  }
  assert.equal(await env.guard(servicesTarget, publicFrom), undefined)
  assert.equal(env.user.isLoggedIn, false)
})

test('refresh failure clears the current UI session as well as stored credentials', async (t) => {
  const env = await servicesSession(t)
  env.login()
  const ctx = { request: { options: {} }, response: {} }
  await env.tokens.default(ctx, async () => {
    ctx.response.error = { status: 401 }
  })
  assert.equal(ctx.response.error, 'token refresh failed')
  assert.equal(env.user.isLoggedIn, false)
  assert.equal(env.tokens.hasTokenPair(), false)
})

test('successful refresh updates tokens and user state before retrying the request', async (t) => {
  const env = await servicesSession(t)
  env.login()
  env.backend.refresh = async () => ({
    status: true,
    data: {
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      user: { ...sessionUser, name: '刷新后的资料' }
    }
  })
  const ctx = { request: { options: {} }, response: {} }
  const retries = []
  await env.tokens.default(ctx, async (retry) => {
    retries.push(retry)
    if (!retry) ctx.response.error = { status: 401 }
  })
  assert.deepEqual(retries, [undefined, true])
  assert.equal(env.tokens.getAccessToken(), 'new-access')
  assert.equal(env.tokens.getRefreshToken(), 'new-refresh')
  assert.equal(env.user.userInfo.name, '刷新后的资料')
  assert.equal(ctx.response.error, undefined)
})

test('late refresh responses cannot restore a logged-out session or overwrite another account', async (t) => {
  const env = await servicesSession(t)
  for (const switchAccount of [false, true]) {
    env.login()
    env.backend.refresh = async () => {
      env.tokens.clearToken()
      if (switchAccount) {
        env.tokens.resetToken({
          accessToken: 'other-access',
          refreshToken: 'other-refresh',
          user: { id: 'other', name: '另一个用户', userName: 'other' }
        })
      }
      return {
        status: true,
        data: { accessToken: 'late-access', refreshToken: 'late-refresh', user: sessionUser }
      }
    }
    const ctx = { request: { options: {} }, response: {} }
    await env.tokens.default(ctx, async () => {
      ctx.response.error = { status: 401 }
    })
    assert.equal(ctx.response.error, 'token refresh cancelled')
    assert.equal(env.user.isLoggedIn, switchAccount)
    assert.equal(env.tokens.getAccessToken(), switchAccount ? 'other-access' : '')
    if (switchAccount) assert.equal(env.user.userInfo.id, 'other')
  }
})

test('personal service rendering, prefetch and tabs support public/private tiers without forced logout eviction', () => {
  const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
  const home = source('pages/main/entrance/index.vue')
  assert.match(home, /<RouterLink\s+to="\/main\/services"/)
  assert.doesNotMatch(home, /<RouterLink\s+v-if="userStore\.isLoggedIn"\s+to="\/main\/services"/)
  const servicesPage = source('pages/main/services/index.vue')
  assert.doesNotMatch(servicesPage, /<main\s+v-if="userStore\.isLoggedIn"/)
  assert.match(servicesPage, /visiblePersonalServices\(userStore\.isLoggedIn\)/)
  assert.match(servicesPage, /includeInternal:\s*userStore\.isLoggedIn/)
  assert.match(servicesPage, /登录解锁完整服务/)
  const tabs = source('components/layer/TabManage.vue')
  assert.doesNotMatch(tabs, /removePageCahce\('services'\)/)
  assert.match(source('router/index.ts'), /router\.beforeEach\(servicesSessionGuard\)/)
})

test('opening preference persists, restores and follows storage changes', (t) => {
  const env = browser(t)
  const opening = env.createOpeningStore()
  assert.equal(opening.target, '_blank')
  opening.setMode('same-tab')
  assert.equal(opening.target, '_self')
  assert.equal(env.values.get('chery-link-opening'), 'same-tab')
  const restored = env.createOpeningStore()
  assert.equal(restored.mode, 'same-tab')
  env.openingStorageChange('invalid')
  assert.equal(restored.mode, 'new-tab')
  env.openingStorageChange('same-tab')
  assert.equal(restored.target, '_self')
  env.openingStorageChange(null)
  assert.equal(restored.mode, 'new-tab')
})

test('opening preference remains usable when storage is unavailable', (t) => {
  const env = browser(t, { storageDisabled: true })
  const opening = env.createOpeningStore()
  assert.equal(opening.mode, 'new-tab')
  opening.setMode('same-tab')
  assert.equal(opening.target, '_self')
})

test('search navigation uses the same target preference as site links', (t) => {
  const env = browser(t)
  const calls = []
  env.globals.window.open = (...args) => calls.push(['open', ...args])
  env.globals.window.location = { assign: (url) => calls.push(['assign', url]) }
  const opening = env.createOpeningStore()
  opening.openURL('https://example.com/')
  opening.setMode('same-tab')
  opening.openURL('https://example.com/search')
  assert.deepEqual(calls, [
    ['open', 'https://example.com/', '_blank', 'noopener,noreferrer'],
    ['assign', 'https://example.com/search']
  ])
})

test('first visit follows the system, including later system changes', (t) => {
  const env = browser(t)
  const theme = env.createStore()
  assert.equal(theme.preference, 'system')
  assert.equal(theme.mode, 'light')
  env.systemChange(true)
  assert.equal(theme.mode, 'dark')
  assert(env.classes.has('dark'))
  assert(env.classes.has('unrelated-class'))
  assert.equal(env.globals.document.documentElement.style.colorScheme, 'dark')
})

test('manual preference survives a new store and overrides system changes', (t) => {
  const env = browser(t, { dark: true })
  let theme = env.createStore()
  theme.switchMode('light')
  env.systemChange(false)
  env.systemChange(true)
  assert.equal(theme.mode, 'light')
  assert.equal(env.values.get('chery-theme'), 'light')
  theme.$dispose()
  theme = env.createStore()
  assert.equal(theme.mode, 'light')
  theme.setPreference('system')
  assert.equal(theme.mode, 'dark')
  env.systemChange(false)
  assert.equal(theme.mode, 'light')
})

test('other tabs can update the theme', (t) => {
  const env = browser(t)
  const theme = env.createStore()
  env.storageChange('dark')
  assert.equal(theme.mode, 'dark')
  env.storageChange('light')
  assert.equal(theme.mode, 'light')
})

test('disabled storage and invalid stored preferences fall back gracefully', (t) => {
  const env = browser(t, { dark: true, storageDisabled: true })
  const theme = env.createStore()
  assert.equal(theme.mode, 'dark')
  assert.doesNotThrow(() => theme.switchMode('light'))
  assert.equal(theme.mode, 'light')
})

test('invalid saved theme follows the system', (t) => {
  const env = browser(t, { saved: 'invalid', dark: true })
  assert.equal(env.createStore().mode, 'dark')
})

test('palette persists independently of light, dark and system preference', (t) => {
  const env = browser(t, { saved: 'light', dark: true })
  let theme = env.createStore()
  assert.equal(theme.palette, 'cobalt')
  for (const option of colorPalettes) {
    theme.setPalette(option.value)
    assert.equal(theme.palette, option.value)
    assert.equal(env.globals.document.documentElement.dataset.palette, option.value)
    assert.equal(env.values.get('chery-palette'), option.value)
    assert.equal(theme.preference, 'light')
  }
  theme.$dispose()
  theme = env.createStore()
  assert.equal(theme.palette, 'wine')
  theme.setPreference('system')
  assert.equal(theme.mode, 'dark')
  env.systemChange(false)
  assert.equal(theme.mode, 'light')
  assert.equal(theme.palette, 'wine')
  assert.equal(env.values.get('chery-palette'), 'wine')
})

test('other tabs can change and clear palette without overwriting theme preference', (t) => {
  const env = browser(t, { saved: 'light', palette: 'wine', dark: true })
  const theme = env.createStore()
  env.paletteChange('terracotta')
  assert.equal(theme.palette, 'terracotta')
  assert.equal(theme.preference, 'light')
  env.paletteChange('invalid')
  assert.equal(theme.palette, 'cobalt')
  env.paletteChange('wine')
  env.paletteChange(null)
  assert.equal(theme.palette, 'cobalt')
  env.paletteChange('terracotta')
  env.clearPreferences()
  assert.equal(theme.palette, 'cobalt')
  assert.equal(theme.preference, 'system')
  assert.equal(theme.mode, 'dark')
})

test('invalid palette falls back and disabled storage still permits switching', (t) => {
  const env = browser(t, { palette: 'invalid', storageDisabled: true })
  const theme = env.createStore()
  assert.equal(theme.palette, 'cobalt')
  assert.doesNotThrow(() => theme.setPalette('wine'))
  assert.equal(theme.palette, 'wine')
  assert.equal(env.globals.document.documentElement.dataset.palette, 'wine')
})

test('pre-paint initialization agrees with persisted and system preferences', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  for (const [saved, system, expected] of [
    ['dark', false, true],
    ['light', true, false],
    [null, true, true],
    ['system', false, false],
    ['invalid', true, true]
  ]) {
    let actual
    const document = {
      documentElement: {
        dataset: {},
        classList: {
          toggle: (_, value) => {
            actual = value
          }
        },
        style: {}
      }
    }
    vm.runInNewContext(bootstrap, {
      localStorage: { getItem: () => saved },
      matchMedia: () => ({ matches: system }),
      document
    })
    assert.equal(actual, expected)
    assert.equal(document.documentElement.style.colorScheme, expected ? 'dark' : 'light')
    assert.equal(document.documentElement.dataset.palette, 'cobalt')
  }
})

test('pre-paint palette restoration matches registered palettes, including invalid and disabled storage', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  for (const saved of [...colorPalettes.map((option) => option.value), null, 'invalid']) {
    for (const dark of [false, true]) {
      const document = { documentElement: { dataset: {}, style: {}, classList: { toggle() {} } } }
      vm.runInNewContext(bootstrap, {
        localStorage: { getItem: (key) => (key === 'chery-palette' ? saved : 'system') },
        matchMedia: () => ({ matches: dark }),
        document
      })
      const expected = colorPalettes.some((option) => option.value === saved) ? saved : 'cobalt'
      assert.equal(document.documentElement.dataset.palette, expected)
      assert.equal(document.documentElement.style.colorScheme, dark ? 'dark' : 'light')
    }
  }
  const document = { documentElement: { dataset: {}, style: {}, classList: { toggle() {} } } }
  assert.doesNotThrow(() =>
    vm.runInNewContext(bootstrap, {
      localStorage: {
        getItem() {
          throw new Error('Storage disabled')
        }
      },
      matchMedia: () => ({ matches: true }),
      document
    })
  )
  assert.equal(document.documentElement.dataset.palette, 'cobalt')
  assert.equal(document.documentElement.style.colorScheme, 'dark')
})

test('search ignores empty queries and unknown engines', () => {
  assert.equal(buildSearchURL('bing', '   \n'), null)
  assert.equal(buildSearchURL('missing', '动漫'), null)
})

test('every search engine encodes Chinese, query delimiters and URL path characters', () => {
  const query = '动漫 &?# + /测试'
  for (const engine of searchEngines) {
    const url = buildSearchURL(engine.id, '  ' + query + '  ')
    assert.equal(new URL(url).protocol, 'https:')
    assert.equal(decodeURIComponent(url.slice(engine.url.length)), query)
    assert(!url.includes(' '))
    assert.equal(new URL(url).hash, '')
  }
  assert.equal(new URL(buildSearchURL('bilibili', query)).searchParams.get('keyword'), query)
})

test('expanded directory has unique HTTPS destinations and four existing featured sites', () => {
  const sites = directory.flatMap((category) => category.sites)
  assert(directory.length >= 10)
  assert.equal(new Set(directory.map((category) => category.id)).size, directory.length)
  assert(sites.length >= 60)
  assert.equal(new Set(sites.map((site) => site.url)).size, sites.length)
  assert(sites.some((site) => site.url === 'https://www.moe48.com/'))
  assert(sites.some((site) => site.url === 'https://everythingmoe.com/'))
  assert.equal(featuredSites.length, 4)
  sites.forEach((site) => assert.equal(new URL(site.url).protocol, 'https:'))
  featuredSites.forEach((site) => assert(sites.includes(site)))
})

test('each topic contains multiple useful blocks and substantial site coverage', () => {
  assert.equal(new Set(directoryTopics.map((topic) => topic.id)).size, directoryTopics.length)
  for (const id of ['development', 'design', 'documentation', 'tools', 'blogs', 'media']) {
    assert(directoryTopics.some((topic) => topic.id === id))
  }
  for (const topic of directoryTopics) {
    const blocks = directory.filter((category) => category.topic === topic.id)
    assert(blocks.length >= 3, `${topic.id} needs multiple blocks`)
    assert(
      blocks.flatMap((category) => category.sites).length >= 18,
      `${topic.id} needs more sites`
    )
  }
  assert(directory.flatMap((category) => category.sites).length >= 200)
  directory.forEach((category) => {
    assert(directoryTopics.some((topic) => topic.id === category.topic))
    assert(category.caption.trim())
    category.sites.forEach((site) => {
      assert(site.name.trim() && site.description.trim() && site.mark.trim())
    })
  })
})

test('saved directory order discards stale IDs, deduplicates and appends new blocks', () => {
  assert.deepEqual(
    normalizeDirectoryOrder(['c', 'removed', 'a', 'c', 42], ['a', 'b', 'c', 'new']),
    ['c', 'a', 'b', 'new']
  )
  for (const invalid of [null, {}, 'a,b', 42]) {
    assert.deepEqual(normalizeDirectoryOrder(invalid, ['a', 'b']), ['a', 'b'])
  }
})

test('filtered reordering preserves every hidden slot and composes across topics', () => {
  const current = ['a', 'hidden-1', 'b', 'hidden-2', 'c']
  const reordered = mergeVisibleOrder(current, ['a', 'b', 'c'], ['c', 'a', 'b'])
  assert.deepEqual(reordered, ['c', 'hidden-1', 'a', 'hidden-2', 'b'])
  assert.deepEqual(
    mergeVisibleOrder(reordered, ['hidden-1', 'hidden-2'], ['hidden-2', 'hidden-1']),
    ['c', 'hidden-2', 'a', 'hidden-1', 'b']
  )
  assert.deepEqual(current, ['a', 'hidden-1', 'b', 'hidden-2', 'c'])
})

test('stale or incomplete drag results cannot drop, duplicate or introduce blocks', () => {
  const current = ['a', 'hidden', 'b']
  for (const next of [['b'], ['b', 'b'], ['b', 'unknown'], ['b', 'a', 'hidden']]) {
    assert.deepEqual(mergeVisibleOrder(current, ['a', 'b'], next), current)
  }
  assert.deepEqual(mergeVisibleOrder(current, ['a', 'missing'], ['missing', 'a']), current)
})

test('keyboard block moves respect filtered boundaries and leave hidden blocks untouched', () => {
  const current = ['a', 'hidden', 'b', 'c']
  assert.deepEqual(moveVisibleBlock(current, ['a', 'b', 'c'], 'b', -1), ['b', 'hidden', 'a', 'c'])
  assert.deepEqual(moveVisibleBlock(current, ['a', 'b', 'c'], 'b', 1), ['a', 'hidden', 'c', 'b'])
  assert.deepEqual(moveVisibleBlock(current, ['a', 'b', 'c'], 'a', -1), current)
  assert.deepEqual(moveVisibleBlock(current, ['a', 'b', 'c'], 'c', 1), current)
  assert.deepEqual(moveVisibleBlock(current, ['a', 'b', 'c'], 'unknown', 1), current)
})

test('all six palette/mode combinations maintain 7:1 contrast on actual surfaces and filled actions', () => {
  const css = readFileSync(new URL('../src/assets/base.css', import.meta.url), 'utf8')
  const blocks = [...css.matchAll(/(?:^|\n)(:root[^{}]*)\{([^}]+)\}/g)]
  assert.equal(blocks.length, 6)
  function luminance(hex) {
    const channels = hex
      .slice(1)
      .match(/../g)
      .map((channel) => parseInt(channel, 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  }
  for (const palette of colorPalettes) {
    for (const dark of [false, true]) {
      const index = `${palette.value}/${dark ? 'dark' : 'light'}`
      const colors = {}
      for (const block of blocks) {
        const matches = block[1].split(',').some((selector) => {
          if (selector.includes('.dark') && !dark) return false
          const target = selector.match(/\[data-palette=['"]([^'"]+)['"]\]/)?.[1]
          return !target || target === palette.value
        })
        if (matches)
          Object.assign(
            colors,
            Object.fromEntries(
              [...block[2].matchAll(/(--[\w-]+):\s*(#[\da-f]{6})/g)].map((match) => [
                match[1],
                match[2]
              ])
            )
          )
      }
      const bootStyles = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(
        /<style>([\s\S]*?)<\/style>/
      )[1]
      const selector = `html${dark ? '.dark' : ''}${palette.value === 'cobalt' ? '' : `[data-palette='${palette.value}']`}`
      const bootBackground = [...bootStyles.matchAll(/([^{}]+)\{([^}]+)\}/g)]
        .find((block) => block[1].trim() === selector)?.[2]
        .match(/background:\s*(#[\da-f]{6})/)?.[1]
      assert.equal(
        bootBackground,
        colors['--color-background'],
        `${index}: pre-paint background disagrees`
      )
      for (const foreground of [
        '--color-heading',
        '--color-text',
        '--color-text-secondary',
        '--color-text-muted',
        '--color-accent'
      ]) {
        for (const background of [
          '--color-background',
          '--color-surface',
          '--color-background-soft',
          '--color-background-mute',
          '--color-hero',
          '--color-panel-header',
          '--color-item-surface',
          '--color-accent-soft'
        ]) {
          const light = luminance(colors[foreground])
          const dark = luminance(colors[background])
          const ratio = (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05)
          assert(
            ratio >= 7,
            'Theme ' +
              index +
              ': ' +
              foreground +
              ' on ' +
              background +
              ' is only ' +
              ratio.toFixed(2) +
              ':1'
          )
        }
      }
      const highlightText = luminance(colors['--color-on-highlight'])
      const highlightBackground = luminance(colors['--color-highlight'])
      const highlightRatio =
        (Math.max(highlightText, highlightBackground) + 0.05) /
        (Math.min(highlightText, highlightBackground) + 0.05)
      assert(
        highlightRatio >= 7,
        `Theme ${index}: highlight action contrast is ${highlightRatio.toFixed(2)}:1`
      )
      const actionText = luminance(colors['--color-on-accent'])
      const actionBackground = luminance(colors['--color-accent'])
      const actionRatio =
        (Math.max(actionText, actionBackground) + 0.05) /
        (Math.min(actionText, actionBackground) + 0.05)
      assert(
        actionRatio >= 7,
        `Theme ${index}: filled action contrast is ${actionRatio.toFixed(2)}:1`
      )
    }
  }
  assert.match(
    css,
    /\.el-button--primary:not\(\.is-plain\):not\(\.is-link\):not\(\.is-text\)\s*\{[^}]*--el-button-text-color:\s*var\(--color-on-accent\)/
  )
})

test('heat accumulates for repeated use and decays over one half-life', () => {
  const t0 = Date.now()
  const map = {}
  recordHeat(map, 'site', t0)
  recordHeat(map, 'site', t0)
  recordHeat(map, 'site', t0)
  assert.equal(heatScore(map, 'site'), 3)
  const storage = memoryStorage()
  writeHeat('k', map, storage)
  const decayed = readHeat('k', storage, t0 + HEAT_HALF_LIFE_MS)
  assert.ok(Math.abs(heatScore(decayed, 'site') - 1.5) < 1e-9)
})

test('recent heavy use outranks larger but older history (A → B switch)', () => {
  const DAY = 24 * 60 * 60 * 1000
  const now = Date.now()
  const map = {}
  // A：连续 30 天每天一次，最后一次在 14 天前
  for (let i = 0; i < 30; i++) {
    recordHeat(map, 'A', now - 14 * DAY - (29 - i) * DAY)
  }
  // B：最近 7 天每天一次，最后一次在现在
  for (let i = 0; i < 7; i++) {
    recordHeat(map, 'B', now - (6 - i) * DAY)
  }
  const storage = memoryStorage()
  writeHeat('k', map, storage)
  const heat = readHeat('k', storage, now)
  assert.ok(
    heatScore(heat, 'B') > heatScore(heat, 'A'),
    '近期使用应反超累计次数优势：B 热度 ' +
      heatScore(heat, 'B') +
      ' ≤ A 热度 ' +
      heatScore(heat, 'A')
  )
  assert.equal(rankByHeat(heat)[0].key, 'B')
})

test('heat below the active threshold does not count as meaningful usage', () => {
  const map = {}
  recordHeat(map, 'x', 0)
  recordHeat(map, 'x', 0)
  assert.equal(maxHeat(map), 2)
  assert.ok(maxHeat(map) < MIN_ACTIVE_SCORE)
  recordHeat(map, 'x', 0)
  assert.ok(maxHeat(map) >= MIN_ACTIVE_SCORE)
})

test('rankByHeat orders descending and breaks ties by key', () => {
  const map = {}
  recordHeat(map, 'bing', 0)
  recordHeat(map, 'bing', 0)
  recordHeat(map, 'baidu', 0)
  recordHeat(map, 'google', 0)
  recordHeat(map, 'google', 0)
  assert.deepEqual(
    rankByHeat(map).map((item) => item.key),
    ['bing', 'google', 'baidu']
  )
})

test('pickTopByHeat selects top-heat items and fills the rest in fallback order', () => {
  const map = {}
  recordHeat(map, 'https://hot-a.example/', 0)
  recordHeat(map, 'https://hot-a.example/', 0)
  recordHeat(map, 'https://hot-b.example/', 0)
  const candidates = ['default-1', 'hot-b', 'default-2', 'hot-a', 'default-3'].map((name) => ({
    name,
    url: 'https://' + name + '.example/'
  }))
  const fallbackOrder = new Map(
    ['default-1', 'default-2', 'default-3'].map((name, index) => [
      'https://' + name + '.example/',
      index
    ])
  )
  const picked = pickTopByHeat(candidates, map, 4, (item) => item.url, fallbackOrder)
  assert.deepEqual(
    picked.map((item) => item.name),
    ['hot-a', 'hot-b', 'default-1', 'default-2']
  )
})

test('readHeat tolerates missing, malformed and unavailable storage', () => {
  assert.deepEqual(readHeat('k', memoryStorage()), {})
  const broken = memoryStorage()
  broken.setItem('k', '{not-json')
  assert.deepEqual(readHeat('k', broken), {})
  const malformed = memoryStorage()
  malformed.setItem(
    'k',
    JSON.stringify({ good: { score: 1, lastAt: 0 }, bad: 'nope', zero: { score: 0, lastAt: 0 } })
  )
  assert.deepEqual(Object.keys(readHeat('k', malformed, 0)), ['good'])
  const now = Date.now()
  const stale = memoryStorage()
  stale.setItem('k', JSON.stringify({ old: { score: 5, lastAt: now - 30 * HEAT_HALF_LIFE_MS } }))
  assert.deepEqual(readHeat('k', stale, now), {})
  assert.doesNotThrow(() =>
    writeHeat(
      'k',
      {},
      {
        getItem: () => null,
        setItem: () => {
          throw new Error('full')
        }
      }
    )
  )
  assert.deepEqual(
    readHeat('k', {
      getItem: () => {
        throw new Error('no storage')
      }
    }),
    {}
  )
})

test('entrance footer exposes package version from injected __APP_VERSION__', async () => {
  const home = readFileSync(
    new URL('../src/pages/main/entrance/index.vue', import.meta.url),
    'utf8'
  )
  assert.match(home, /entrance-footer-version/)
  assert.match(home, /v\{\{\s*appVersion\s*\}\}/)
  assert.match(home, /const\s+appVersion\s*=\s*typeof\s+__APP_VERSION__/)

  const viteConfig = readFileSync(
    new URL('../vite.config.ts', import.meta.url),
    'utf8'
  )
  assert.match(viteConfig, /__APP_VERSION__:\s*JSON\.stringify\(pkg\.version\)/)

  const pkg = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  )
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
  assert.notEqual(pkg.version, '0.0.0')

  const { bumpPatchVersion } = await import('../scripts/deploy.mjs')
  assert.equal(bumpPatchVersion('1.0.0'), '1.0.1')
  assert.equal(bumpPatchVersion('0.0.0'), '1.0.1')
})

test('site search supports subsequence and pinyin matching for bb -> bilibili/bbc and bl -> bilibili', () => {
  const items = buildSiteSearchItems({ isLoggedIn: false })

  const bbResults = rankSiteSearchItems(items, 'bb')
  const bbNames = bbResults.map((item) => item.name)
  assert.ok(
    bbNames.includes('BBC 中文'),
    `Expected 'bb' results to include 'BBC 中文', got: ${bbNames.slice(0, 10).join(', ')}`
  )
  assert.ok(
    bbNames.includes('哔哩哔哩'),
    `Expected 'bb' results to include '哔哩哔哩' (bilibili), got: ${bbNames.slice(0, 10).join(', ')}`
  )

  const blResults = rankSiteSearchItems(items, 'bl')
  const blNames = blResults.map((item) => item.name)
  assert.ok(
    blNames.includes('哔哩哔哩'),
    `Expected 'bl' results to include '哔哩哔哩' (bilibili), got: ${blNames.slice(0, 10).join(', ')}`
  )
  assert.ok(
    blNames.indexOf('哔哩哔哩') < 6,
    `Expected '哔哩哔哩' to rank near top for 'bl', index was ${blNames.indexOf('哔哩哔哩')}`
  )

  const biliPinyin = extractPinyinTokens('哔哩哔哩')
  assert.equal(biliPinyin.full, 'bilibili')
  assert.equal(biliPinyin.initials, 'blbl')
})

test('site search includes personal services respecting login visibility and ranks exact/prefix higher than loose subsequence', () => {
  const anonItems = buildSiteSearchItems({ isLoggedIn: false })
  const authedItems = buildSiteSearchItems({ isLoggedIn: true })

  assert.equal(
    anonItems.some((item) => item.kind === 'service' && item.name === 'Bitwarden'),
    true
  )
  assert.equal(
    anonItems.some((item) => item.kind === 'service' && item.name === 'Home Assistant'),
    false
  )
  assert.equal(
    authedItems.some((item) => item.kind === 'service' && item.name === 'Home Assistant'),
    true
  )

  const bwResults = rankSiteSearchItems(authedItems, 'bw')
  assert.equal(bwResults.some((item) => item.name === 'Bitwarden'), true)

  const dyjResults = rankSiteSearchItems(authedItems, 'dyj')
  assert.equal(dyjResults[0]?.name, '打印机')

  const bbcExactScore = scoreSiteSearchItem(
    anonItems.find((item) => item.name === 'BBC 中文'),
    'bbc'
  )
  const biliSubseqScore = scoreSiteSearchItem(
    anonItems.find((item) => item.name === '哔哩哔哩'),
    'bb'
  )
  assert.equal(typeof bbcExactScore, 'number')
  assert.equal(typeof biliSubseqScore, 'number')
  assert.equal(
    rankSiteSearchItems(anonItems, 'bbc')[0]?.name,
    'BBC 中文'
  )
})

test('entrance opens modal site search dialog with desktop icon tiles instead of inline input filtering', () => {
  const home = readFileSync(
    new URL('../src/pages/main/entrance/index.vue', import.meta.url),
    'utf8'
  )
  assert.match(home, /<SiteSearchDialog/)
  assert.match(home, /openSiteSearchDialog/)
  assert.match(home, /aria-haspopup="dialog"/)

  const dialog = readFileSync(
    new URL('../src/pages/main/entrance/SiteSearchDialog.vue', import.meta.url),
    'utf8'
  )
  assert.match(dialog, /desktop-icon-grid/)
  assert.match(dialog, /desktop-icon-tile/)
  assert.match(dialog, /desktop-tile-icon/)
  assert.match(dialog, /desktop-tile-name/)
})

test('site search prioritizes user usage habits both on empty query and during fuzzy/prefix queries', () => {
  const authedItems = buildSiteSearchItems({ isLoggedIn: true })
  const bili = authedItems.find((item) => item.name === '哔哩哔哩')
  const bbc = authedItems.find((item) => item.name === 'BBC 中文')
  const hermes = authedItems.find((item) => item.name === 'Hermes Dashboard')
  assert.ok(bili && bbc && hermes)

  // 1. 无搜索词时：有使用热度的入口按热度降序置顶，其余入口保持原顺序
  const emptyHeat = {
    [bili.url]: 5,
    'http://192.168.68.164:9119/': 9 // Hermes 的局域网入口热度也能跨入口聚合到该服务
  }
  const defaultRanked = rankSiteSearchItems(authedItems, '', emptyHeat)
  assert.equal(defaultRanked[0]?.name, 'Hermes Dashboard')
  assert.equal(defaultRanked[1]?.name, '哔哩哔哩')
  assert.equal(getItemHeatScore(hermes, emptyHeat), 9)

  // 2. 有搜索词（如输入 'bb'）时：无热度下 'BBC 中文'（前缀匹配）排在 '哔哩哔哩'（子序列匹配）前；
  //    但当用户经常访问 '哔哩哔哩' 时，使用习惯加权使其反超排到第一位
  const coldBb = rankSiteSearchItems(authedItems, 'bb')
  assert.ok(coldBb.findIndex((i) => i.name === 'BBC 中文') < coldBb.findIndex((i) => i.name === '哔哩哔哩'))

  const warmBb = rankSiteSearchItems(authedItems, 'bb', { [bili.url]: 3 })
  assert.equal(warmBb[0]?.name, '哔哩哔哩')
  assert.ok(computeSearchHeatBonus(3) >= 85)

  // 3. 个人服务页面点击入口也记录到共享热度键 SITE_HEAT_KEY
  const servicesPage = readFileSync(
    new URL('../src/pages/main/services/index.vue', import.meta.url),
    'utf8'
  )
  assert.match(servicesPage, /recordServiceVisit/)
  assert.match(servicesPage, /SITE_HEAT_KEY/)
})

test('layout presets cover every block with biased topics first and the switcher keeps selected hover readable', async () => {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('@/')) {
        return nextResolve(
          new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href,
          context
        )
      }
      return nextResolve(specifier, context)
    }
  })
  const storageValues = new Map()
  globalThis.localStorage = {
    getItem: (key) => storageValues.get(key) ?? null,
    setItem: (key, value) => storageValues.set(key, value),
    removeItem: (key) => storageValues.delete(key)
  }
  globalThis.window = { addEventListener() {}, removeEventListener() {} }
  try {
    const { layoutPresets, presetOrder } = await import('../src/utils/directory-presets.ts')
    const { useDirectoryLayoutStore } = await import('../src/stores/directory-layout.ts')

  // 预设定义：id 唯一、主题合法
  assert.equal(new Set(layoutPresets.map((preset) => preset.id)).size, layoutPresets.length)
  for (const preset of layoutPresets) {
    assert.ok(preset.label.length > 0)
    for (const topic of preset.topics) {
      assert.ok(directoryTopics.some((item) => item.id === topic))
    }
  }

  // 每个预设顺序都是全部区块的一个排列，且偏向主题整体排在最前（组内保持默认相对顺序）
  const defaultIds = directory.map((category) => category.id)
  for (const preset of layoutPresets) {
    const order = presetOrder(preset)
    assert.deepEqual([...order].sort(), [...defaultIds].sort())
    const biased = new Set(preset.topics)
    const firstUnbiased = order.findIndex((id) => {
      const category = directory.find((item) => item.id === id)
      return category ? !biased.has(category.topic) : true
    })
    for (let i = 0; i < firstUnbiased; i += 1) {
      const category = directory.find((item) => item.id === order[i])
      assert.ok(category && biased.has(category.topic))
    }
  }

  // 应用预设写入区块顺序与预设标识，手动排序转为自定义
  storageValues.clear()
  setActivePinia(createPinia())
  const layout = useDirectoryLayoutStore()
  const biased = layoutPresets.find((preset) => preset.id === 'ai')
  assert.ok(biased)
  layout.applyPreset(biased.id)
  assert.equal(layout.presetId, 'ai')
  assert.deepEqual(
    layout.orderedCategories.map((category) => category.id),
    presetOrder(biased)
  )
  layout.reorderVisible(
    layout.orderedCategories.map((category) => category.id),
    [...layout.orderedCategories.map((category) => category.id)].reverse()
  )
  assert.equal(layout.presetId, 'custom')
  assert.equal(storageValues.get('chery-directory-preset'), 'custom')
  layout.applyPreset('default')
  assert.equal(layout.presetId, 'default')
  assert.deepEqual(
    layout.orderedCategories.map((category) => category.id),
    defaultIds
  )

  // 首页提供场景分段按钮组，“调整布局”作为其中一个选项，选中态 hover 保持高亮背景文字可读
  const home = readFileSync(new URL('../src/pages/main/entrance/index.vue', import.meta.url), 'utf8')
  assert.match(home, /layout-switcher/)
  assert.match(home, /layout\.applyPreset\(preset\.id\)/)
  assert.match(home, /完成调整/)
  // 场景按钮的次级文字色必须排除选中态，避免覆盖选中文字色导致强调底上出现浅色文字
  assert.match(home, /\.layout-switcher \.preset-toggle:not\(\.selected\) \{\s*color: var\(--color-text-secondary\)/)
  assert.match(
    home,
    /\.layout-toggle\.selected:hover[^{]*\{[^}]*--color-accent[^}]*--color-on-accent/
  )

  // 其他选中态按钮 hover 同样保证文字可见（桌面设置应用）
  const settings = readFileSync(
    new URL('../src/features/desktop/apps/SettingsApp.vue', import.meta.url),
    'utf8'
  )
  assert.match(
    settings,
    /\.setting-control button\.is-selected:hover[^{]*\{[^}]*--color-on-accent/
  )
  } finally {
    hooks.deregister()
    delete globalThis.window
    delete globalThis.localStorage
  }
})
