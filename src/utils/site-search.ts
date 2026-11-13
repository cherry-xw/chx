import {
  directory,
  type DirectoryCategory,
  type DirectorySite,
  type DirectoryTopicId
} from '../data/directory.ts'
import {
  serviceCategories,
  serviceLinks,
  visiblePersonalServices,
  type PersonalService
} from '../data/personal-services.ts'

export type SiteSearchItemKind = 'site' | 'service'

export interface SiteSearchItem {
  id: string
  kind: SiteSearchItemKind
  name: string
  description: string
  url: string
  /** 该条目关联的全部入口键（如个人服务的多个外网/FRP/隧道/局域网链接），用于跨入口聚合使用热度 */
  heatKeys?: ReadonlyArray<string>
  mark: string
  color: string
  icon?: string
  groupName: string
  topic?: DirectoryTopicId
}

export interface SiteSearchMatch {
  item: SiteSearchItem
  score: number
}

// GB2312 一级汉字按读音排布边界（经典 23 个拼音声母分界字，配合 Intl.Collator('zh-CN-u-co-pinyin')）
const PINYIN_BOUNDARIES: ReadonlyArray<readonly [string, string]> = [
  ['阿', 'a'],
  ['芭', 'b'],
  ['擦', 'c'],
  ['搭', 'd'],
  ['蛾', 'e'],
  ['发', 'f'],
  ['噶', 'g'],
  ['哈', 'h'],
  ['击', 'j'],
  ['喀', 'k'],
  ['垃', 'l'],
  ['妈', 'm'],
  ['拿', 'n'],
  ['哦', 'o'],
  ['啪', 'p'],
  ['期', 'q'],
  ['然', 'r'],
  ['撒', 's'],
  ['塌', 't'],
  ['挖', 'w'],
  ['昔', 'x'],
  ['压', 'y'],
  ['匝', 'z']
]

// 针对目录与服务中常见汉字、多音字与高频词的精确全拼字典（零外部依赖，首屏体积零负担）
const HANZI_PINYIN_MAP: Readonly<Record<string, string>> = {
  哔: 'bi',
  哩: 'li',
  番: 'fan',
  剧: 'ju',
  漫: 'man',
  画: 'hua',
  动: 'dong',
  直: 'zhi',
  播: 'bo',
  萌: 'meng',
  娘: 'niang',
  百: 'bai',
  科: 'ke',
  米: 'mi',
  游: 'you',
  社: 'she',
  腾: 'teng',
  讯: 'xun',
  视: 'shi',
  频: 'pin',
  爱: 'ai',
  奇: 'qi',
  艺: 'yi',
  优: 'you',
  酷: 'ku',
  芒: 'mang',
  果: 'guo',
  抖: 'dou',
  音: 'yin',
  斗: 'dou',
  鱼: 'yu',
  虎: 'hu',
  牙: 'ya',
  必: 'bi',
  应: 'ying',
  度: 'du',
  搜: 'sou',
  狗: 'gou',
  知: 'zhi',
  乎: 'hu',
  之: 'zhi',
  家: 'jia',
  快: 'kuai',
  看: 'kan',
  网: 'wang',
  易: 'yi',
  云: 'yun',
  乐: 'yue',
  东: 'dong',
  方: 'fang',
  東: 'dong',
  导: 'dao',
  航: 'hang',
  维: 'wei',
  基: 'ji',
  智: 'zhi',
  谱: 'pu',
  清: 'qing',
  言: 'yan',
  豆: 'dou',
  包: 'bao',
  通: 'tong',
  义: 'yi',
  千: 'qian',
  问: 'wen',
  元: 'yuan',
  宝: 'bao',
  文: 'wen',
  心: 'xin',
  飞: 'fei',
  星: 'xing',
  火: 'huo',
  阶: 'jie',
  跃: 'yue',
  商: 'shang',
  量: 'liang',
  开: 'kai',
  放: 'fang',
  平: 'ping',
  台: 'tai',
  月: 'yue',
  暗: 'an',
  面: 'mian',
  阿: 'a',
  里: 'li',
  炼: 'lian',
  山: 'shan',
  舟: 'zhou',
  硅: 'gui',
  流: 'liu',
  辰: 'chen',
  司: 'si',
  南: 'nan',
  天: 'tian',
  秤: 'cheng',
  竞: 'jing',
  技: 'ji',
  场: 'chang',
  模: 'mo',
  型: 'xing',
  对: 'dui',
  比: 'bi',
  排: 'pai',
  行: 'hang',
  榜: 'bang',
  国: 'guo',
  内: 'nei',
  版: 'ban',
  灵: 'ling',
  码: 'ma',
  可: 'ke',
  工: 'gong',
  具: 'ju',
  集: 'ji',
  档: 'dang',
  手: 'shou',
  册: 'ce',
  规: 'gui',
  范: 'fan',
  翻: 'fan',
  译: 'yi',
  阮: 'ruan',
  一: 'yi',
  峰: 'feng',
  络: 'luo',
  日: 'ri',
  志: 'zhi',
  壳: 'ke',
  廖: 'liao',
  雪: 'xue',
  官: 'guan',
  站: 'zhan',
  张: 'zhang',
  鑫: 'xin',
  旭: 'xu',
  博: 'bo',
  客: 'ke',
  少: 'shao',
  数: 'shu',
  派: 'pai',
  美: 'mei',
  团: 'tuan',
  术: 'shu',
  队: 'dui',
  者: 'zhe',
  区: 'qu',
  掘: 'jue',
  金: 'jin',
  园: 'yuan',
  中: 'zhong',
  氪: 'ke',
  澎: 'peng',
  湃: 'pai',
  新: 'xin',
  闻: 'wen',
  年: 'nian',
  服: 'fu',
  务: 'wu',
  桌: 'zhuo',
  临: 'lin',
  时: 'shi',
  打: 'da',
  印: 'yin',
  机: 'ji',
  安: 'an',
  全: 'quan',
  代: 'dai',
  理: 'li',
  媒: 'mei',
  体: 'ti',
  下: 'xia',
  载: 'zai',
  运: 'yun',
  远: 'yuan',
  程: 'cheng',
  居: 'ju',
  硬: 'ying',
  件: 'jian',
  设: 'she',
  计: 'ji',
  戏: 'xi',
  在: 'zai',
  线: 'xian',
  部: 'bu',
  署: 'shu',
  后: 'hou',
  端: 'duan',
  调: 'diao',
  试: 'shi',
  检: 'jian',
  查: 'cha',
  界: 'jie',
  感: 'gan',
  素: 'su',
  材: 'cai',
  色: 'se',
  彩: 'cai',
  标: 'biao',
  准: 'zhun',
  础: 'chu',
  前: 'qian',
  框: 'kuang',
  架: 'jia',
  语: 'yu',
  图: 'tu',
  片: 'pian',
  处: 'chu',
  本: 'ben',
  协: 'xie',
  作: 'zuo',
  效: 'xiao',
  率: 'lv',
  独: 'du',
  立: 'li',
  海: 'hai',
  外: 'wai',
  写: 'xie',
  阅: 'yue',
  读: 'du',
  长: 'chang',
  发: 'fa',
  创: 'chuang',
  资: 'zi',
  插: 'cha',
  电: 'dian',
  同: 'tong',
  人: 'ren',
  合: 'he',
  测: 'ce',
  评: 'ping'
}

const pinyinCollator =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator('zh-CN-u-co-pinyin')
    : undefined

function getHanziInitialFallback(char: string): string {
  if (!pinyinCollator) return ''
  if (pinyinCollator.compare(char, '阿') < 0) return ''
  let matched = ''
  for (const [boundary, letter] of PINYIN_BOUNDARIES) {
    if (pinyinCollator.compare(char, boundary) >= 0) {
      matched = letter
    } else {
      break
    }
  }
  return matched
}

const HANZI_REGEX = /[\u4e00-\u9fff]/

export function extractPinyinTokens(text: string): { full: string; initials: string } {
  let full = ''
  let initials = ''
  for (const char of text) {
    const mapped = HANZI_PINYIN_MAP[char]
    if (mapped) {
      full += mapped
      initials += mapped[0]
    } else if (HANZI_REGEX.test(char)) {
      const initial = getHanziInitialFallback(char)
      if (initial) {
        full += initial
        initials += initial
      }
    } else if (/[a-zA-Z0-9]/.test(char)) {
      const lower = char.toLowerCase()
      full += lower
      initials += lower
    }
  }
  return { full, initials }
}

export function extractHostnameTokens(rawUrl: string): { host: string; mainDomain: string } {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '')
    const parts = hostname.split('.').filter(Boolean)
    const commonSubdomains = new Set([
      'www',
      'cn',
      'zh',
      'en',
      'app',
      'chat',
      'platform',
      'rank',
      'arena',
      'code',
      'store',
      'docs',
      'dev',
      'hub',
      'live',
      'manga',
      'music',
      'open',
      'assets',
      'v',
      'y',
      'ac'
    ])
    let mainDomain = parts[0] || hostname
    if (parts.length >= 2 && commonSubdomains.has(parts[0])) {
      mainDomain = parts[1]
    }
    return { host: hostname, mainDomain }
  } catch {
    const cleaned = rawUrl.toLowerCase().replace(/^https?:\/\/(www\.)?/, '')
    return { host: cleaned, mainDomain: cleaned.split(/[./:]/)[0] || cleaned }
  }
}

function isWordBoundary(target: string, index: number): boolean {
  if (index === 0) return true
  const prev = target[index - 1]
  return /[\s\-_./·:()]/.test(prev)
}

/**
 * 计算 query 在 target 中的子序列 / 子串匹配得分。
 * 返回 null 表示不匹配；返回正数表示匹配分值（越高越优）。
 */
export function scoreTargetMatch(
  query: string,
  target: string,
  options: {
    baseWeight: number
    exactBonus?: number
    prefixBonus?: number
    boundaryBonus?: number
    substringBonus?: number
  }
): number | null {
  if (!query || !target) return null
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  if (q.length > t.length) return null

  const {
    baseWeight,
    exactBonus = 60,
    prefixBonus = 40,
    boundaryBonus = 24,
    substringBonus = 28
  } = options

  if (t === q) {
    return baseWeight + exactBonus + prefixBonus + substringBonus + q.length * 6
  }

  if (t.startsWith(q)) {
    const lengthPenalty = Math.min(15, Math.max(0, t.length - q.length))
    return baseWeight + prefixBonus + substringBonus + q.length * 5 - lengthPenalty * 0.4
  }

  const subIdx = t.indexOf(q)
  let bestSubstringScore: number | null = null
  if (subIdx > 0) {
    const atBoundary = isWordBoundary(t, subIdx)
    bestSubstringScore =
      baseWeight +
      substringBonus +
      (atBoundary ? boundaryBonus : 0) +
      q.length * 4 -
      Math.min(18, subIdx * 1.2)
  }

  // 子序列匹配（支持如 bb -> bilibili / bbc, bl -> bilibili, gh -> github）
  let bestSubseqScore: number | null = null

  // 尝试从每个可能的起点匹配 query[0] 以寻找最优子序列路径
  for (let start = 0; start < t.length; start++) {
    if (t[start] !== q[0]) continue
    const positions: number[] = [start]
    let searchFrom = start + 1
    let ok = true
    for (let qi = 1; qi < q.length; qi++) {
      const ch = q[qi]
      // 优先找单词边界的字符，否则找最近出现的字符
      let found = -1
      let boundaryFound = -1
      for (let ti = searchFrom; ti < t.length; ti++) {
        if (t[ti] === ch) {
          if (found === -1) found = ti
          if (isWordBoundary(t, ti)) {
            boundaryFound = ti
            break
          }
        }
      }
      const chosen = boundaryFound !== -1 ? boundaryFound : found
      if (chosen === -1) {
        ok = false
        break
      }
      positions.push(chosen)
      searchFrom = chosen + 1
    }

    if (!ok) continue

    let score = baseWeight + q.length * 3
    if (positions[0] === 0) {
      score += prefixBonus * 0.65
    } else if (isWordBoundary(t, positions[0])) {
      score += boundaryBonus * 0.75
    } else {
      score -= Math.min(20, positions[0] * 1.5)
    }

    let consecutiveCount = 0
    let gapTotal = 0
    for (let i = 1; i < positions.length; i++) {
      const gap = positions[i] - positions[i - 1] - 1
      if (gap === 0) {
        consecutiveCount++
        score += 7
      } else {
        gapTotal += gap
        if (isWordBoundary(t, positions[i])) {
          score += 6
        }
      }
    }
    score -= Math.min(25, gapTotal * 1.8)
    if (consecutiveCount === q.length - 1 && q.length > 1) {
      score += 10
    }

    if (bestSubseqScore === null || score > bestSubseqScore) {
      bestSubseqScore = score
    }
  }

  if (bestSubstringScore !== null && bestSubseqScore !== null) {
    return Math.max(bestSubstringScore, bestSubseqScore)
  }
  return bestSubstringScore ?? bestSubseqScore
}

export function scoreSiteSearchItem(item: SiteSearchItem, rawQuery: string): number | null {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return 0

  // 支持空格分隔的多词检索：每个词都必须命中，总分为各词得分之和
  const tokens = query.split(/\s+/).filter(Boolean)
  if (!tokens.length) return 0

  const nameLower = item.name.toLowerCase()
  const markLower = item.mark.toLowerCase()
  const descLower = item.description.toLowerCase()
  const groupLower = item.groupName.toLowerCase()
  const { host, mainDomain } = extractHostnameTokens(item.url)
  const namePinyin = extractPinyinTokens(item.name)
  const groupPinyin = extractPinyinTokens(item.groupName)

  let totalScore = 0
  for (const token of tokens) {
    const candidateScores: number[] = []

    const markScore = scoreTargetMatch(token, markLower, {
      baseWeight: 115,
      exactBonus: 70,
      prefixBonus: 45,
      substringBonus: 25
    })
    if (markScore !== null) candidateScores.push(markScore)

    const nameScore = scoreTargetMatch(token, nameLower, {
      baseWeight: 120,
      exactBonus: 65,
      prefixBonus: 45,
      substringBonus: 32
    })
    if (nameScore !== null) candidateScores.push(nameScore)

    const mainDomainScore = scoreTargetMatch(token, mainDomain, {
      baseWeight: 108,
      exactBonus: 55,
      prefixBonus: 40,
      substringBonus: 28
    })
    if (mainDomainScore !== null) candidateScores.push(mainDomainScore)

    const hostScore = scoreTargetMatch(token, host, {
      baseWeight: 92,
      exactBonus: 40,
      prefixBonus: 30,
      substringBonus: 22
    })
    if (hostScore !== null) candidateScores.push(hostScore)

    if (namePinyin.initials) {
      const pyInitialsScore = scoreTargetMatch(token, namePinyin.initials, {
        baseWeight: 112,
        exactBonus: 58,
        prefixBonus: 42,
        substringBonus: 28
      })
      if (pyInitialsScore !== null) candidateScores.push(pyInitialsScore)
    }

    if (namePinyin.full) {
      const pyFullScore = scoreTargetMatch(token, namePinyin.full, {
        baseWeight: 105,
        exactBonus: 52,
        prefixBonus: 38,
        substringBonus: 25
      })
      if (pyFullScore !== null) candidateScores.push(pyFullScore)
    }

    const groupScore = scoreTargetMatch(token, groupLower, {
      baseWeight: 68,
      exactBonus: 30,
      prefixBonus: 20,
      substringBonus: 16
    })
    if (groupScore !== null) candidateScores.push(groupScore)

    if (groupPinyin.initials) {
      const groupPyScore = scoreTargetMatch(token, groupPinyin.initials, {
        baseWeight: 62,
        exactBonus: 24,
        prefixBonus: 18,
        substringBonus: 14
      })
      if (groupPyScore !== null) candidateScores.push(groupPyScore)
    }

    // 描述仅做连续子串匹配，避免长描述里的离散字母造成误匹配噪点
    if (descLower.includes(token)) {
      const idx = descLower.indexOf(token)
      candidateScores.push(55 + token.length * 3 - Math.min(15, idx * 0.4))
    }

    if (!candidateScores.length) return null

    candidateScores.sort((a, b) => b - a)
    // 主命中得分 + 次级字段协同命中微调加分（例如名称拼音 + 域名同时命中 bilibili）
    const primary = candidateScores[0]
    const secondaryBonus = candidateScores.length > 1 ? Math.min(18, candidateScores[1] * 0.08) : 0
    totalScore += primary + secondaryBonus
  }

  return totalScore
}

const SERVICE_CATEGORY_COLORS: Readonly<Record<string, string>> = {
  security: '#ffe600',
  network: '#44d9ff',
  ai: '#b3ff3b',
  media: '#ff83cf',
  downloads: '#bc9aff',
  devops: '#ffb747',
  'remote-desktop': '#5effc1',
  'smart-home': '#ff8c7c',
  devices: '#44d9ff'
}

function buildServiceMark(name: string): string {
  const trimmed = name.trim()
  const upper = trimmed.replace(/[^A-Z]/g, '')
  if (upper.length >= 2 && upper.length <= 3) return upper
  const words = trimmed.split(/[\s\-/]+/).filter(Boolean)
  if (words.length >= 2 && /^[A-Za-z]/.test(words[0]) && /^[A-Za-z]/.test(words[1])) {
    return (words[0][0] + words[1][0]).toUpperCase()
  }
  return Array.from(trimmed).slice(0, 2).join('')
}

export function buildSiteSearchItems(options?: {
  categories?: ReadonlyArray<DirectoryCategory>
  isLoggedIn?: boolean
}): SiteSearchItem[] {
  const categories = options?.categories ?? directory
  const isLoggedIn = options?.isLoggedIn ?? false

  const siteItems: SiteSearchItem[] = categories.flatMap((category) =>
    category.sites.map((site: DirectorySite) => ({
      id: `site:${site.url}`,
      kind: 'site' as const,
      name: site.name,
      description: site.description,
      url: site.url,
      mark: site.mark,
      color: site.color,
      groupName: category.name,
      topic: category.topic
    }))
  )

  const serviceCatMap = new Map(serviceCategories.map((c) => [c.id, c.name]))
  const services = visiblePersonalServices(isLoggedIn)
  const serviceItems: SiteSearchItem[] = services.flatMap((service: PersonalService) => {
    const links = serviceLinks(service, { includeInternal: isLoggedIn })
    const primary = links[0]
    if (!primary) return []
    return [
      {
        id: `service:${service.name}`,
        kind: 'service' as const,
        name: service.name,
        description: `${service.description} (:${service.port})`,
        url: primary.url,
        heatKeys: links.map((link) => link.url),
        mark: buildServiceMark(service.name),
        color: SERVICE_CATEGORY_COLORS[service.category] ?? '#44d9ff',
        icon: service.icon,
        groupName: `个人服务 · ${serviceCatMap.get(service.category) ?? '服务'}`
      }
    ]
  })

  return [...siteItems, ...serviceItems]
}

export function getItemHeatScore(
  item: SiteSearchItem,
  heatScores?: Readonly<Record<string, number>>
): number {
  if (!heatScores) return 0
  let best = heatScores[item.url] ?? 0
  if (item.heatKeys) {
    for (const key of item.heatKeys) {
      const score = heatScores[key] ?? 0
      if (score > best) best = score
    }
  }
  return best
}

/**
 * 将本地使用热度折算为搜索相关性加分：
 * - 单次/偶发使用即可在相近匹配分下优先排前（heat=1 -> +45）
 * - 常用入口（heat >= 3）可跨越缩写/全拼/子序列层级的差距排在首位（heat=3 -> +90，上限 +160）
 */
export function computeSearchHeatBonus(heat: number): number {
  if (heat <= 0) return 0
  return Math.min(160, Math.log2(heat + 1) * 45)
}

export function rankSiteSearchItems(
  items: ReadonlyArray<SiteSearchItem>,
  rawQuery: string,
  heatScores?: Readonly<Record<string, number>>
): SiteSearchItem[] {
  const query = rawQuery.trim()
  if (!query) {
    if (!heatScores) return [...items]
    return items
      .map((item, index) => ({
        item,
        heat: getItemHeatScore(item, heatScores),
        index
      }))
      .sort((a, b) => {
        if (Math.abs(b.heat - a.heat) > 1e-6) return b.heat - a.heat
        return a.index - b.index
      })
      .map((entry) => entry.item)
  }

  const matched: Array<{ item: SiteSearchItem; score: number; heat: number; index: number }> = []
  items.forEach((item, index) => {
    const baseScore = scoreSiteSearchItem(item, query)
    if (baseScore === null) return
    const heat = getItemHeatScore(item, heatScores)
    const heatBonus = computeSearchHeatBonus(heat)
    matched.push({
      item,
      score: baseScore + heatBonus,
      heat,
      index
    })
  })

  matched.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score
    if (Math.abs(b.heat - a.heat) > 1e-6) return b.heat - a.heat
    return a.index - b.index
  })

  return matched.map((entry) => entry.item)
}
