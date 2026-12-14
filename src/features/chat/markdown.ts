import MarkdownIt from 'markdown-it'
import { publicSourceHref } from './conversation'

const markdown = new MarkdownIt({ html: false, linkify: false })
markdown.renderer.rules.table_open = () => '<div class="chat-table"><table>\n'
markdown.renderer.rules.table_close = () => '</table></div>\n'
markdown.validateLink = value => Boolean(publicSourceHref(value))
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content)
markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  const url = publicSourceHref(tokens[index].attrGet('href') ?? undefined)
  if (env.locked || !url) return '<span>'
  tokens[index].attrSet('href', url)
  tokens[index].attrSet('target', '_blank')
  tokens[index].attrSet('rel', 'noopener noreferrer')
  return renderer.renderToken(tokens, index, options)
}
markdown.renderer.rules.link_close = (tokens, index, options, env, renderer) => {
  return env.locked ? '</span>' : renderer.renderToken(tokens, index, options)
}

for (const name of ['fence', 'code_block'] as const) {
  const render = markdown.renderer.rules[name]!
  markdown.renderer.rules[name] = (tokens, index, options, env, renderer) => {
    const code = render(tokens, index, options, env, renderer)
    return env.locked ? code : `<div class="chat-code">${code}<button type="button" data-copy-code aria-label="复制代码"></button></div>`
  }
}

export function renderChatMarkdown(source: string, locked: boolean) {
  const html = markdown.render(source, { locked })
  return html === `<p>${markdown.utils.escapeHtml(source)}</p>\n` ? '' : html
}
