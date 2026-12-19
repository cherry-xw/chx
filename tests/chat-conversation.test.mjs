import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createRenderer, h, nextTick, reactive } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { createPinia } from 'pinia'
import ts from 'typescript'
import { getConversationPath } from '../src/features/chat/conversation.ts'

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/')) {
      return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context)
    }
    if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier))
      return next(`${specifier}.ts`, context)
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url.endsWith('/src/api/chat.ts')) return { format: 'module', shortCircuit: true, source: 'export const chatApi = {}' }
    if (!url.endsWith('.vue')) return next(url, context)
    const filename = fileURLToPath(url)
    const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
    const compiled = compileScript(descriptor, {
      id: url,
      inlineTemplate: true,
      templateOptions: { compilerOptions: { hoistStatic: false } }
    })
    // The synthetic renderer has no browser DOM for Element Plus poppers.
    let content = filename.endsWith('/ChatComposer.vue')
      ? compiled.content
          .replace(/^import 'element-plus\/es\/components\/.*\/style\/css'$/gm, '')
          .replace(
            "import { ElOption, ElSelect } from 'element-plus'",
            `
            import { h as renderControl } from 'vue'
            const ElSelect = (_, { attrs, slots }) => renderControl('element-select', attrs, slots.default())
            const ElOption = (_, { attrs }) => renderControl('element-option', attrs)
          `
          )
      : compiled.content
    if (filename.endsWith('/ChatBranchTree.vue')) {
      content = content
        .replace("import 'element-plus/es/components/popover/style/css'", '')
        .replace(
          "import { ElPopover } from 'element-plus'",
          `
          import { h as renderPopover } from 'vue'
          const ElPopover = (_, { attrs, slots }) => attrs.visible ? renderPopover('element-popover', slots.default()) : null
        `
        )
    }
    const source = ts.transpileModule(content, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
    }).outputText
    return { format: 'module', shortCircuit: true, source }
  }
})
const { default: ChatTranscript } = await import('../src/features/chat/ChatTranscript.vue')
const { default: ChatWorkspace } = await import('../src/features/chat/ChatWorkspace.vue')
const { default: ChatHistory } = await import('../src/features/chat/ChatHistory.vue')
const { default: ChatMessageCopy } = await import('../src/features/chat/ChatMessageCopy.vue')
const { default: ChatAnswer } = await import('../src/features/chat/ChatAnswer.vue')
const { default: ChatPrivateImage } = await import('../src/features/chat/ChatPrivateImage.vue')
const { chatApi } = await import('../src/api/chat.ts')
const { renderChatMarkdown } = await import('../src/features/chat/markdown.ts')
hooks.deregister()

function node(tag, text = '') {
  return {
    tag,
    tagName: tag.toUpperCase(),
    text,
    style: {},
    props: {},
    children: [],
    focus() {},
    showModal() { this.open = true },
    close() {
      if (!this.open) return
      this.open = false
      this.props.onClose?.()
    },
    addEventListener() {},
    getRootNode: () => ({ activeElement: null })
  }
}
const parents = new WeakMap()
const renderer = createRenderer({
  createElement: node,
  createComment: () => node('#comment'),
  createText: (text) => node('#text', text),
  setText: (item, text) => {
    item.text = text
  },
  setElementText: (item, text) => {
    item.text = text
  },
  patchProp: (item, key, _previous, value) => {
    item.props[key] = value
  },
  parentNode: (item) => parents.get(item) ?? null,
  nextSibling(item) {
    const siblings = parents.get(item)?.children
    return siblings?.[siblings.indexOf(item) + 1] ?? null
  },
  insert(item, parent, anchor) {
    const previous = parents.get(item)
    if (previous) previous.children.splice(previous.children.indexOf(item), 1)
    parents.set(item, parent)
    parent.children.splice(
      anchor ? parent.children.indexOf(anchor) : parent.children.length,
      0,
      item
    )
  },
  remove(item) {
    const previous = parents.get(item)
    if (previous) previous.children.splice(previous.children.indexOf(item), 1)
    parents.delete(item)
  }
})

const walk = (item) => [item, ...item.children.flatMap(walk)]
const text = (item) =>
  walk(item)
    .map((child) => child.text)
    .join('')
const byClass = (item, name) =>
  walk(item).find((child) => String(child.props.class).split(' ').includes(name))
const makeTurn = (id, parentId, steps = []) => ({
  id,
  parentId,
  steps,
  question: `问题 ${id}`,
  answer: `回答 ${id}`,
  state: 'completed'
})

test('path follows ancestors in order and fails closed for missing or cyclic parents', () => {
  const root = makeTurn('root', null)
  const leaf = makeTurn('leaf', 'root')
  assert.deepEqual(
    getConversationPath([leaf, makeTurn('sibling', 'root'), root], 'leaf').map(({ id }) => id),
    ['root', 'leaf']
  )
  assert.equal(getConversationPath([leaf], 'leaf').length, 0)
  assert.equal(getConversationPath([makeTurn('cycle', 'cycle')], 'cycle').length, 0)
})

test('Chat Markdown renders safe formatting, strips media, and leaves running controls inactive', () => {
  const source =
    '**粗体** ![图](https://img.example/p.png) [网站](https://example.org) [恶意](javascript:alert) <img src=x onerror=alert(1)>\n\n```js\nalert(1)\n```'
  const html = renderChatMarkdown(source, false)
  assert.match(html, /<strong>粗体<\/strong>/)
  assert.match(html, /href="https:\/\/example.org\/" target="_blank" rel="noopener noreferrer"/)
  assert.match(html, /data-copy-code/)
  assert.doesNotMatch(html, /<img|href="javascript:|img\.example/)
  assert.match(html, /&lt;img/)
  assert.doesNotMatch(renderChatMarkdown(source, true), /<a |data-copy-code/)
  const long = renderChatMarkdown(
    '# 标题\n\n> 引用\n\n- 条目\n\n| 字段 | 值 |\n| --- | ---: |\n| 条目 | 42 |',
    false
  )
  assert.match(long, /<h1>标题<\/h1>/)
  assert.match(long, /<blockquote>\s*<p>引用<\/p>/)
  assert.match(long, /<ul>\s*<li>条目<\/li>/)
  assert.match(
    long,
    /<div class="chat-table"><table>[\s\S]*<td style="text-align:right">42<\/td>[\s\S]*<\/table><\/div>/
  )
})

test('streaming answer renders each paint and unlocks only after the final Markdown arrives', async (t) => {
  const props = reactive({ answer: '# 标题', streaming: true, locked: true })
  const frames = new Map()
  let nextFrame = 0
  const originalRequest = globalThis.requestAnimationFrame
  const originalCancel = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  }
  globalThis.cancelAnimationFrame = (id) => frames.delete(id)
  const root = node('root')
  const app = renderer.createApp({ render: () => h(ChatAnswer, props) })
  app.mount(root)
  t.after(() => {
    app.unmount()
    globalThis.requestAnimationFrame = originalRequest
    globalThis.cancelAnimationFrame = originalCancel
  })
  const html = () => byClass(root, 'markdown').props.innerHTML
  assert.match(html(), /<h1>标题<\/h1>/)
  props.answer += '\n\n**一**'
  await nextTick()
  props.answer += ' **二** [来源](https://example.com)'
  await nextTick()
  assert.equal(frames.size, 1)
  assert.doesNotMatch(html(), /<strong>/)
  const paint = frames.get(nextFrame)
  frames.delete(nextFrame)
  paint()
  await nextTick()
  assert.match(html(), /<strong>二<\/strong> <span>来源<\/span>/)
  assert.equal(Boolean(byClass(root, 'message-copy')), false)
  props.answer += '\n\n结尾'
  await nextTick()
  props.streaming = false
  props.locked = false
  await nextTick()
  assert.equal(frames.size, 0)
  assert.match(html(), /<a href="https:\/\/example.com\/"/)
  assert.match(html(), /<p>结尾<\/p>/)
  assert.equal(Boolean(byClass(root, 'message-copy')), true)
})

test('the tree locates junctions and always opens complete branches to their leaves', async (t) => {
  const props = reactive({
    turns: [
      makeTurn('root', null),
      makeTurn('mid', 'root'),
      { ...makeTurn('a', 'mid'), sentAt: 1796126400000 },
      { ...makeTurn('b', 'root'), contextEstimate: { tokens: 12480, limit: 196608 } },
      makeTurn('left', 'b'),
      makeTurn('left-end', 'left'),
      makeTurn('right', 'b')
    ],
    selectedId: 'a',
    locked: false
  })
  const choices = []
  const edits = []
  const root = node('root')
  const app = renderer.createApp({
    render: () =>
      h(ChatTranscript, {
        ...props,
        onSelect(id) {
          choices.push(id)
          props.selectedId = id
        },
        onEdit: (id) => edits.push(id)
      })
  })
  app.use(createPinia())
  app.mount(root)
  t.after(() => app.unmount())
  assert.match(text(byClass(root, 'chat-path')), /回答 a/)
  assert.doesNotMatch(text(byClass(root, 'chat-path')), /回答 b/)
  assert.equal(Boolean(byClass(root, 'steps')), false)
  const userMessage = walk(readingSection()).find(
    (item) => item.props['aria-label'] === '用户消息' && text(item).includes('问题 a')
  )
  const toolbar = byClass(userMessage, 'message-copy')
  const time = byClass(userMessage, 'question-toolbar').children.find((item) => item.tag === 'time')
  assert.equal(time.props.datetime, new Date(1796126400000).toISOString())
  assert.deepEqual(
    toolbar.children.filter((item) => item.tag === 'button').map((item) => item.props.title),
    ['复制原文', '复制显示', '撤回并编辑']
  )
  const body = byClass(userMessage, 'message-text')
  assert.equal(body.tag, 'p')
  assert.equal(typeof body.props.onClick, 'undefined')
  const editButton = toolbar.children.find((item) => item.props['aria-label'] === '撤回并编辑')
  editButton.props.onClick()
  assert.deepEqual(edits, ['a'])
  assert.equal(walk(readingSection()).filter((item) => item.props.title === '撤回并编辑').length, 3)
  function readingSection() {
    return byClass(root, 'chat-path')
  }
  const treeButton = (id) =>
    walk(root).find((item) => item.tag === 'button' && item.props['aria-label'] === `问题 ${id}`)
  const diagram = byClass(root, 'branch-diagram')
  assert.equal(walk(diagram).filter((item) => item.tag === 'path').length, 6)
  assert.equal(
    walk(diagram).filter((item) => item.tag === 'path' && item.props.class === 'on-path').length,
    2
  )
  assert.match(treeButton('root').props.class, /on-path/)
  assert.match(treeButton('mid').props.class, /on-path/)
  assert.match(treeButton('a').props.class, /on-path/)
  assert.doesNotMatch(treeButton('b').props.class, /on-path/)
  assert.equal(treeButton('root').props['aria-disabled'], undefined)
  assert.equal(treeButton('b').props['aria-label'], '问题 b')
  assert.equal(Boolean(byClass(root, 'branch-preview')), false)
  treeButton('b').props.onPointerenter({
    pointerType: 'mouse',
    currentTarget: { closest: () => null }
  })
  await nextTick()
  assert.equal(text(byClass(root, 'branch-question')).trim(), '问题 b')
  assert.match(text(byClass(root, 'branch-metadata')), /发送时间：未记录/)
  assert.match(text(byClass(root, 'branch-metadata')), /12,480 \/ 196,608 tokens（6\.35%）/)
  const reading = byClass(root, 'chat-path')
  const previousCSS = globalThis.CSS
  globalThis.CSS = { escape: (value) => value }
  t.after(() => {
    globalThis.CSS = previousCSS
  })
  const offsets = new Map([
    ['root', 10],
    ['mid', 42],
    ['b', 80],
    ['right', 120]
  ])
  reading.querySelector = (selector) => ({ offsetTop: offsets.get(selector.split('"')[1]) })
  await treeButton('root').props.onClick()
  await nextTick()
  assert.equal(Boolean(byClass(root, 'branch-preview')), false)
  assert.equal(reading.scrollTop, 0)
  await treeButton('mid').props.onClick()
  assert.equal(reading.scrollTop, 26)
  assert.deepEqual(choices, [])
  assert.match(text(reading), /回答 a/)
  await treeButton('b').props.onClick()
  await nextTick()
  assert.deepEqual(choices, ['left-end'])
  assert.equal(reading.scrollTop, 64)
  assert.match(text(reading), /回答 left-end/)
  assert.doesNotMatch(text(reading), /回答 right/)
  await treeButton('right').props.onClick()
  await nextTick()
  assert.deepEqual(choices, ['left-end', 'right'])
  assert.equal(reading.scrollTop, 104)
  await treeButton('b').props.onClick()
  assert.deepEqual(choices, ['left-end', 'right'])
  assert.match(text(reading), /回答 right/)
  props.locked = true
  await nextTick()
  assert.match(text(byClass(root, 'chat-path')), /回答 b/)
  assert.doesNotMatch(text(byClass(root, 'chat-path')), /回答 a/)
  assert.equal(treeButton('b').props['aria-disabled'], 'true')
  treeButton('b').props.onClick()
  assert.deepEqual(choices, ['left-end', 'right'])
  assert.equal(
    walk(reading).some((item) => item.props.title === '撤回并编辑'),
    false
  )
})

test('branch drawer previews without navigation and locates the chosen parent only on confirmation', async t => {
  const props = reactive({
    turns: [makeTurn('a', null), makeTurn('b', null), makeTurn('leaf', 'b')],
    selectedId: 'a', narrow: true, locked: false
  })
  const choices = []
  const root = node('root')
  const app = renderer.createApp({ render: () => h(ChatTranscript, {
    ...props, onSelect(id) { choices.push(id); props.selectedId = id }
  }, { composer: () => h('textarea') }) })
  app.use(createPinia())
  app.mount(root)
  const previousCSS = globalThis.CSS
  globalThis.CSS = { escape: value => value }
  t.after(() => { app.unmount(); globalThis.CSS = previousCSS })
  const reading = byClass(root, 'chat-path')
  reading.querySelector = selector => selector === '[data-turn-id="b"]' ? { offsetTop: 116 } : null
  const drawer = byClass(root, 'branch-drawer')
  const open = async () => {
    byClass(root, 'transcript-actions').children.find(item => item.tag === 'button').props.onClick()
    await nextTick()
    assert.equal(Boolean(byClass(drawer, 'branch-preview')), false)
    const button = walk(drawer).find(item => item.props['aria-label'] === '问题 b')
    button.props.onClick({ currentTarget: button })
    await nextTick()
    assert.equal(text(byClass(drawer, 'branch-question')), '问题 b')
    assert.deepEqual(choices, [])
  }
  await open()
  drawer.close()
  await nextTick()
  await open()
  byClass(drawer, 'locate').props.onClick()
  await nextTick()
  assert.equal(drawer.open, false)
  assert.deepEqual(choices, ['leaf'])
  assert.equal(reading.scrollTop, 100)
})

test('message copy distinguishes exact Markdown from displayed plain text and rich HTML', async (t) => {
  const copied = []
  const oldClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const previousItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = class {
    constructor(formats) {
      this.formats = formats
    }
  }
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      async writeText(value) {
        copied.push(value)
      },
      async write(items) {
        copied.push(items[0].formats)
      }
    }
  })
  t.after(() => {
    if (oldClipboard) Object.defineProperty(navigator, 'clipboard', oldClipboard)
    else delete navigator.clipboard
    globalThis.ClipboardItem = previousItem
  })
  const display = {
    innerText: '标题\n\n代码',
    cloneNode() {
      return {
        innerHTML: '<h1>标题</h1><pre>代码</pre><button>复制代码</button>',
        querySelectorAll() {
          return [
            {
              remove: () => {
                this.innerHTML = '<h1>标题</h1><pre>代码</pre>'
              }
            }
          ]
        }
      }
    }
  }
  const root = node('root')
  const app = renderer.createApp({
    render: () => h(ChatMessageCopy, { source: '# 标题\n\n```\n代码\n```', display })
  })
  app.mount(root)
  t.after(() => app.unmount())
  const button = (label) =>
    walk(root).find((item) => item.tag === 'button' && item.props['aria-label'] === label)
  await button('复制原文').props.onClick()
  await button('复制显示').props.onClick()
  assert.equal(copied[0], '# 标题\n\n```\n代码\n```')
  assert.equal(await copied[1]['text/plain'].text(), '标题\n\n代码')
  assert.equal(await copied[1]['text/html'].text(), '<h1>标题</h1><pre>代码</pre>')
})

test('public steps expand in two passes and remove interactive sources when locked', async (t) => {
  const step = {
    id: 'search',
    title: '联网搜索',
    summary: '找到两个来源',
    state: 'completed',
    detail: '公开搜索摘要',
    sources: [
      { title: '受支持来源', url: 'https://example.test/' },
      { title: '未知来源', url: 'javascript:void(0)' }
    ]
  }
  const root = node('root')
  const props = reactive({
    turns: [{ ...makeTurn('root', null, [step]), thinking: '模型思考' }],
    selectedId: 'root',
    locked: false
  })
  const app = renderer.createApp({ render: () => h(ChatTranscript, props) })
  app.use(createPinia())
  app.mount(root)
  t.after(() => app.unmount())
  const summary = () => byClass(root, 'steps-summary')
  const links = () =>
    walk(root)
      .filter((item) => item.tag === 'a')
      .map((item) => item.props.href)
  assert.equal(summary().props['aria-expanded'], false)
  assert.match(summary().props['aria-label'], /思考过程.*联网搜索.*已完成/)
  assert.doesNotMatch(text(summary()), /已完成/)
  assert.doesNotMatch(text(root), /模型思考/)
  assert.deepEqual(links(), [])
  summary().props.onClick()
  await nextTick()
  assert.match(text(root), /模型思考/)
  const item = () => byClass(root, 'step-line')
  assert.equal(item().props['aria-expanded'], false)
  assert.doesNotMatch(text(root), /公开搜索摘要/)
  item().props.onClick({ detail: 0 })
  await nextTick()
  assert.match(text(root), /公开搜索摘要/)
  assert.match(text(root), /未知来源/)
  assert.deepEqual(links(), ['https://example.test/'])
  props.locked = true
  await nextTick()
  assert.equal(summary().props['aria-expanded'], true)
  assert.deepEqual(links(), [])
})

test('thinking stays collapsed while receiving text and animates only new text once opened', async (t) => {
  const root = node('root')
  const turn = reactive({
    ...makeTurn('root', null),
    state: 'running',
    answer: '',
    thinking: '已收到'
  })
  const app = renderer.createApp({
    render: () => h(ChatTranscript, { turns: [turn], selectedId: turn.id, locked: true })
  })
  app.use(createPinia())
  const request = globalThis.requestAnimationFrame
  const cancel = globalThis.cancelAnimationFrame
  let frame
  globalThis.requestAnimationFrame = (callback) => {
    frame = callback
    return 1
  }
  globalThis.cancelAnimationFrame = () => {
    frame = undefined
  }
  app.mount(root)
  t.after(() => {
    app.unmount()
    globalThis.requestAnimationFrame = request
    globalThis.cancelAnimationFrame = cancel
  })
  const summary = () => byClass(root, 'steps-summary')
  const visibleThinking = () =>
    text(walk(byClass(root, 'thinking')).find((item) => item.props['aria-hidden'] === 'true'))
  assert.equal(summary().props['aria-expanded'], false)
  turn.thinking += '，还在思考'
  await nextTick()
  assert.equal(frame, undefined)
  summary().props.onClick()
  await nextTick()
  assert.equal(visibleThinking(), '已收到，还在思考')
  turn.thinking += '，新增多个字符'
  await nextTick()
  assert.equal(visibleThinking(), '已收到，还在思考')
  frame()
  await nextTick()
  assert.ok(visibleThinking().length > '已收到，还在思考'.length)
  assert.notEqual(visibleThinking(), turn.thinking)
  turn.state = 'completed'
  await nextTick()
  assert.equal(frame, undefined)
  assert.equal(visibleThinking(), turn.thinking)
})

test('composer keeps drafts during loading and validation and swaps Send for Stop', async (t) => {
  const previousWindow = globalThis.window
  globalThis.window = Object.assign(new EventTarget(), {
    matchMedia: () => Object.assign(new EventTarget(), { matches: false })
  })
  t.after(() => { globalThis.window = previousWindow })
  const props = reactive({
    turns: [],
    selectedId: null,
    loadingLabel: '正在加载可用模型',
    loadError: undefined,
    modelValue: '保留草稿',
    composer: {
      capabilitiesState: 'loading',
      sendBlocked: false,
      models: [{ id: 'allowed', label: '可用模型', thinking: [{ id: 'low', label: '低' }] }],
      modelId: 'allowed',
      thinkingId: 'old',
      searchAvailable: true,
      search: false,
      maxLength: 100,
      imageLimits: { maxCount: 4, maxBytes: 5 * 1024 * 1024, types: ['image/png'] },
      draftImages: [],
      imageIssue: '',
      locked: false,
      stopping: false
    }
  })
  const actions = []
  const root = node('root')
  const app = renderer.createApp({
    render: () =>
      h(ChatWorkspace, {
        ...props,
        onReload: () => actions.push('reload'),
        onSend: () => actions.push('send'),
        onStop: () => actions.push('stop'),
        onAddImages: (files) => actions.push(files.map(file => file.name).join(',')),
        onRetryImage: key => actions.push(`retry:${key}`),
        onRemoveImage: (key) => { props.composer.draftImages = props.composer.draftImages.filter(image => image.key !== key) },
        onSetSearch: (enabled) => {
          props.composer.search = enabled
        }
      })
  })
  app.use(createPinia())
  app.mount(root)
  t.after(() => app.unmount())
  const form = () => byClass(root, 'composer')
  const submit = () => form().props.onSubmit({ preventDefault() {} })
  const loading = byClass(root, 'chat-loading')
  assert.equal(loading.props.role, 'status')
  assert.match(text(loading), /正在加载可用模型/)
  assert.equal(byClass(loading, 'loading-icon').props['aria-hidden'], 'true')
  assert.equal(Boolean(byClass(root, 'chat-empty-state')), false)
  assert.equal(walk(form()).find((item) => item.tag === 'textarea').props.disabled, false)
  submit()
  assert.deepEqual(actions, [])
  props.loadingLabel = undefined
  props.composer.capabilitiesState = 'ready'
  await nextTick()
  assert.equal(Boolean(byClass(root, 'chat-loading')), false)
  const empty = byClass(root, 'chat-empty-state')
  assert.match(text(empty), /今天想聊点什么/)
  assert.equal(byClass(empty, 'empty-icon').props['aria-hidden'], 'true')
  assert.match(text(form()), /请选择当前模型支持的思考档位/)
  assert.equal(walk(form()).filter((item) => item.tag === 'element-select').length, 2)
  const searchToggle = () => byClass(form(), 'search-toggle')
  assert.equal(searchToggle().props['aria-pressed'], false)
  searchToggle().props.onClick()
  await nextTick()
  assert.equal(searchToggle().props['aria-pressed'], true)
  submit()
  assert.deepEqual(actions, [])
  assert.equal(props.modelValue, '保留草稿')
  props.composer.thinkingId = 'low'
  props.loadError = '无法加载聊天历史。'
  props.composer.sendBlocked = true
  await nextTick()
  const error = byClass(root, 'transcript-status')
  assert.match(text(error), /无法加载聊天历史。/)
  assert.equal(Boolean(byClass(root, 'chat-empty-state')), false)
  assert.equal(walk(form()).find((item) => item.props.type === 'submit').props.disabled, true)
  assert.equal(walk(form()).find((item) => item.tag === 'textarea').props.disabled, false)
  submit()
  assert.deepEqual(actions, [])
  walk(error).find((item) => item.tag === 'button').props.onClick()
  assert.deepEqual(actions.splice(0), ['reload'])
  props.loadError = undefined
  props.composer.sendBlocked = false
  await nextTick()
  const file = new File(['synthetic'], '截图.png', { type: 'image/png' })
  const textarea = walk(form()).find((item) => item.tag === 'textarea')
  textarea.props.onKeydown({ key: 'Enter', preventDefault: () => assert.fail('touch Enter should insert a newline') })
  for (const narrow of [true, false, true]) {
    props.narrow = narrow
    await nextTick()
    assert.equal(walk(form()).find(item => item.tag === 'textarea') === textarea, true)
    assert.equal(textarea.value, '保留草稿')
  }
  assert.deepEqual(actions, [])
  textarea.props.onPaste({ clipboardData: { files: [file], getData: () => '' }, preventDefault() {} })
  assert.equal(actions.pop(), '截图.png')
  const fileDrop = { dataTransfer: { types: ['Files'], files: [file] }, preventDefault() {} }
  form().props.onDragover(fileDrop)
  await nextTick()
  assert.equal(fileDrop.dataTransfer.dropEffect, 'copy')
  form().props.onDrop(fileDrop)
  assert.equal(actions.pop(), '截图.png')
  props.composer.draftImages = [
    { key: 'draft-image', name: '截图.png', url: 'blob:local', state: 'uploading', progress: 64 },
    { key: 'next-image', name: '第二张.png', url: 'blob:next', state: 'ready' }
  ]
  props.composer.imageIssue = '图片上传中，完成后可发送。'
  await nextTick()
  assert.equal(walk(form()).find(item => item.tag === 'img').props.src, 'blob:local')
  assert.doesNotMatch(text(byClass(form(), 'draft-images')), /截图\.png|第二张\.png/)
  assert.equal(byClass(form(), 'upload-progress').props['aria-valuenow'], 64)
  assert.equal(Boolean(byClass(root, 'message-images')), false)
  submit()
  assert.deepEqual(actions, [])
  byClass(form(), 'draft-preview').props.onClick()
  await nextTick()
  const viewer = byClass(form(), 'image-viewer')
  assert.equal(viewer.open, true)
  assert.match(text(viewer), /截图\.png1\/2/)
  viewer.props.onKeydown({ key: 'ArrowRight', preventDefault() {} })
  await nextTick()
  assert.match(text(viewer), /第二张\.png2\/2/)
  byClass(viewer, 'viewer-prev').props.onClick()
  await nextTick()
  assert.match(text(viewer), /截图\.png1\/2/)
  byClass(viewer, 'viewer-close').props.onClick()
  assert.equal(viewer.open, false)
  Object.assign(props.composer.draftImages[0], { state: 'failed', error: '上传失败' })
  props.composer.imageIssue = '请重试或移除上传失败的图片。'
  await nextTick()
  submit()
  walk(form()).find(item => item.props['aria-label'] === '重试上传：截图.png').props.onClick()
  assert.deepEqual(actions.splice(0), ['retry:draft-image'])
  walk(form()).find(item => item.props['aria-label'] === '移除：截图.png').props.onClick()
  await nextTick()
  walk(form()).find(item => item.props['aria-label'] === '移除：第二张.png').props.onClick()
  props.composer.imageIssue = ''
  await nextTick()
  assert.equal(Boolean(byClass(form(), 'draft-images')), false)
  submit()
  assert.deepEqual(actions, ['send'])
  props.composer.locked = true
  props.pendingQuestion = { id: 'request', parentId: null, text: '保留草稿' }
  await nextTick()
  form().props.onDrop(fileDrop)
  assert.deepEqual(actions, ['send'])
  assert.equal(text(byClass(root, 'chat-question')), '保留草稿')
  assert.match(text(byClass(root, 'chat-loading')), /正在发送消息$/)
  assert.equal(Boolean(byClass(root, 'chat-empty-state')), false)
  submit()
  assert.equal(walk(form()).find((item) => item.tag === 'textarea').props.disabled, true)
  assert.equal(searchToggle().props.disabled, true)
  assert.doesNotMatch(text(form()), /生成回复|发送$/)
  const stop = walk(form()).find((item) => item.tag === 'button' && item.props['aria-label'] === '停止')
  assert.equal(byClass(stop, 'stop-icon').props['aria-hidden'], 'true')
  stop.props.onClick()
  assert.deepEqual(actions, ['send', 'stop'])
  props.pendingQuestion = undefined
  props.selectedId = 'saved'
  props.turns = [{ id: 'saved', parentId: null, question: '保留草稿', answer: '', state: 'running', steps: [] }]
  await nextTick()
  assert.equal(walk(root).filter((item) => item.props['aria-label'] === '用户消息').length, 1)
  assert.match(text(byClass(root, 'chat-loading')), /等待模型回复$/)
  globalThis.Document = class Document {}
  globalThis.ShadowRoot = class ShadowRoot {}
  t.after(() => { delete globalThis.Document; delete globalThis.ShadowRoot })
  props.composer.locked = false
  props.modelValue = '  '
  const readyImage = { key: 'only-image', name: '单图.png', url: 'blob:only', state: 'ready' }
  props.composer.draftImages = []
  await nextTick()
  submit()
  props.composer.draftImages = [readyImage, { ...readyImage, key: 'another-image' }]
  await nextTick()
  assert.match(text(form()), /发送多张图片时，请附上文字/)
  submit()
  assert.deepEqual(actions, ['send', 'stop'])
  props.composer.draftImages = [readyImage]
  await nextTick()
  submit()
  assert.deepEqual(actions, ['send', 'stop', 'send'])
})

test('private images show a dedicated loading state until the browser reads the image', async (t) => {
  let finishUpload
  chatApi.image = () => new Promise((resolve) => { finishUpload = resolve })
  const root = node('root')
  const app = renderer.createApp({ render: () => h(ChatPrivateImage, {
    conversationId: 'saved', image: { id: 'photo', name: '照片.png' }, eager: true
  }) })
  app.use(createPinia())
  app.mount(root)
  t.after(() => { app.unmount(); delete chatApi.image })
  const placeholder = () => byClass(root, 'image-load-placeholder')
  assert.match(text(placeholder()), /图片加载中$/)
  assert.equal(byClass(placeholder(), 'chat-loading').props.role, 'status')
  assert.equal(byClass(placeholder(), 'loading-icon').props['aria-hidden'], 'true')
  finishUpload(new Blob(['fixture'], { type: 'image/png' }))
  await Promise.resolve()
  await nextTick()
  const image = walk(root).find(item => item.tag === 'img')
  assert.equal(image.style.display, 'none')
  assert.equal(Boolean(placeholder()), true)
  image.props.onLoad()
  await nextTick()
  assert.equal(Boolean(placeholder()), false)
  assert.notEqual(image.style.display, 'none')
  image.props.onError()
  await nextTick()
  const retry = walk(root).find(item => item.props['aria-label'] === '重试读取图片：照片.png')
  retry.props.onClick()
  await nextTick()
  assert.equal(Boolean(placeholder()), true)
})

test('history shows loading before grouping titles by local date and update time', async (t) => {
  const history = [
    { id: 'a', title: '第一条', updatedAt: new Date(2026, 10, 30, 9, 42).getTime() },
    { id: 'b', title: '第二条', updatedAt: new Date(2026, 10, 30, 8, 12).getTime() },
    { id: 'c', title: '旧会话', updatedAt: new Date(2026, 10, 29, 20, 10).getTime() }
  ]
  const state = reactive({ history: [], loading: true })
  const root = node('root')
  const app = renderer.createApp({
    render: () =>
      h(ChatHistory, {
        ...state,
        selected: 'a',
        locked: false,
        error: '',
        more: false,
        update: async () => true
      })
  })
  app.use(createPinia())
  app.mount(root)
  t.after(() => app.unmount())
  assert.match(text(byClass(root, 'chat-loading')), /正在加载聊天记录/)
  assert.equal(Boolean(byClass(root, 'chat-empty-state')), false)
  state.loading = false
  await nextTick()
  assert.equal(Boolean(byClass(root, 'chat-loading')), false)
  assert.match(text(byClass(root, 'chat-empty-state')), /还没有聊天记录/)
  state.history = history
  await nextTick()
  assert.equal(Boolean(byClass(root, 'chat-empty-state')), false)
  const groups = walk(root).filter((item) => item.props.class === 'history-group')
  assert.equal(groups.length, 2)
  assert.match(text(groups[0]), /11月30日.*第一条09:42.*第二条08:12/)
  assert.match(text(groups[1]), /11月29日.*旧会话20:10/)
  assert.equal(
    walk(groups[0]).find((item) => item.tag === 'time').props.datetime,
    new Date(history[0].updatedAt).toISOString()
  )
})
