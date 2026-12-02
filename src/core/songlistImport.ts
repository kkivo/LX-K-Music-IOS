import { httpFetch } from '@/utils/request'
import { getListDetail } from '@/core/songlist'

/**
 * 导入外部分享歌单：把用户粘贴的「链接 / 纯 ID / 酷狗码」解析成
 * { source, id }，供歌单详情页用正确的音源加载。
 *
 * 历史背景：原来的弹窗有一个音源选择器，被移除后 songlistInfoRef.current.source
 * 恒为 'kw'，于是 QQ / 网易的歌单被拿去酷我接口查 —— 列表必然为空。
 * 用户要求「不恢复选择器，改成自动识别」，所以这里按链接域名 + 正则判定来源，
 * 纯数字 ID 才退化成逐个音源试探。
 */

export interface ResolvedSonglist {
  source: LX.OnlineSource
  id: string
  /** 歌单名（探测成功时带回，失败为空串） */
  name: string
  /** 探测时拿到的歌曲总数，仅用于提示 */
  total: number
}

interface HostRule {
  source: LX.OnlineSource
  hosts: RegExp[]
  patterns: RegExp[]
}

/** 判定顺序：先看域名，命中直接定源；纯数字才需要挨个试 */
const HOST_RULES: HostRule[] = [
  {
    source: 'wy',
    hosts: [/(^|\.)music\.163\.com$/, /(^|\.)163\.com$/, /(^|\.)163cn\.tv$/, /(^|\.)126\.net$/],
    patterns: [/[?&]id=(\d+)/, /\/playlist\/(\d+)/, /\/m\/playlist\/(\d+)/],
  },
  {
    source: 'tx',
    hosts: [/(^|\.)y\.qq\.com$/, /(^|\.)qq\.com$/],
    patterns: [/\/playlist\/(\d+)/, /[?&]id=(\d+)/, /[?&]disstid=(\d+)/],
  },
  {
    source: 'kw',
    hosts: [/(^|\.)kuwo\.cn$/, /(^|\.)kuwo\.com$/],
    patterns: [/\/playlist_detail\/(\d+)/, /\/playlist\/(\d+)/, /[?&]id=(\d+)/],
  },
  {
    source: 'kg',
    hosts: [/(^|\.)kugou\.com$/, /(^|\.)kgmusic\.cn$/],
    patterns: [/\/songlist\/(\w+)/, /\/(\d+)\.html/, /[?&]specialid=(\w+)/],
  },
  {
    source: 'mg',
    hosts: [/(^|\.)music\.migu\.cn$/, /(^|\.)migu\.cn$/],
    patterns: [/\/playlist\/(\w+)/, /[?&]id=(\w+)/],
  },
]

/** 纯数字 ID 的试探顺序：先网易 / QQ（最常见的分享来源），再酷我 / 酷狗 */
const PROBE_ORDER: LX.OnlineSource[] = ['wy', 'tx', 'kw', 'kg']

const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i
/** 短链域名：链接里取不到 ID 时必须跟一次跳转才能拿到真实 ID */
const SHORT_HOST_RE = /(^|\.)163cn\.tv$|(^|\.)163\.lu$/

const getHost = (link: string) => {
  const matched = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(link)
  if (!matched) return ''
  return matched[1].replace(/:\d+$/, '').toLowerCase()
}

const extractId = (link: string, patterns: RegExp[]): string => {
  for (const pattern of patterns) {
    const matched = pattern.exec(link)
    if (matched?.[1]) return matched[1]
  }
  return ''
}

/** 跟随一次跳转，拿到重定向后的最终地址；失败则原样返回 */
const followRedirect = async(link: string): Promise<string> => {
  try {
    const requestObj = httpFetch(link)
    const { url, headers } = await requestObj.promise
    const location = headers?.location
    if (typeof location === 'string' && URL_RE.test(location)) return location
    if (url && url !== link) return url
  } catch {
    // 短链服务偶尔超时，忽略即可，交给后面按原串解析
  }
  return link
}

/** 用「第一页能否拿到歌」来确认这次识别是否成立 */
const probe = async(id: string, source: LX.OnlineSource): Promise<ResolvedSonglist | null> => {
  try {
    // 不传 isRefresh：探测拉到的第一页会留在 songlist 内存缓存里，
    // 紧接着打开歌单详情页时可以直接命中，省掉一次重复请求
    const detail = await getListDetail(id, source, 1)
    if (!detail?.list?.length) return null
    return {
      source,
      id,
      name: detail.info?.name ?? '',
      total: Number(detail.total) || detail.list.length,
    }
  } catch {
    return null
  }
}

/**
 * 解析用户输入。
 * @returns 识别成功返回 ResolvedSonglist；完全识别不出来返回 null
 */
export const resolveSonglistInput = async(rawInput: string): Promise<ResolvedSonglist | null> => {
  const input = rawInput.trim()
  if (!input) return null

  if (URL_RE.test(input)) {
    let link = input
    let host = getHost(link)
    const rule = HOST_RULES.find((item) => item.hosts.some((re) => re.test(host)))

    // 短链或域名已知但取不到 ID：跟一次跳转再解析
    let id = rule ? extractId(link, rule.patterns) : ''
    if (rule && (!id || SHORT_HOST_RE.test(host))) {
      const finalLink = await followRedirect(link)
      if (finalLink !== link) {
        link = finalLink
        host = getHost(link)
        const recheck = HOST_RULES.find((item) => item.hosts.some((re) => re.test(host))) ?? rule
        id = extractId(link, recheck.patterns) || id
      }
    }
    if (rule && id) {
      const result = await probe(id, rule.source)
      if (result) return result
    }

    // 域名没命中规则（或规则给的 ID 查不到歌）：把所有音源的正则都试一遍
    for (const item of HOST_RULES) {
      const guessed = extractId(link, item.patterns)
      if (!guessed || (rule && item.source === rule.source && guessed === id)) continue
      const result = await probe(guessed, item.source)
      if (result) return result
    }
    return null
  }

  // 纯 ID / 酷狗码：没有域名可依据，只能按顺序试探
  const bare = input.replace(/^id_/, '')
  for (const source of PROBE_ORDER) {
    const result = await probe(bare, source)
    if (result) return result
  }
  return null
}
