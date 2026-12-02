/**
 * 网易云 Cookie 登录态体检。
 *
 * 背景（用户反馈：一键下载报「VIP 歌曲或无版权，无法通过 Cookie 获取」，但账号确实有 VIP）：
 * 网易云的登录凭证只有一个 —— `MUSIC_U`。从浏览器/抓包工具复制 Cookie 时，
 * 很容易只复制到 `__csrf` / `S_INFO` / `JSESSIONID-WYYY` 这些**匿名会话**字段，
 * 用这种 Cookie 请求 `/weapi/nuser/account/get` 会返回 `{"account":null,"profile":null}`，
 * 播放 VIP 歌曲的接口则回 `code:-110, url:null`。
 *
 * 也就是说：这类 Cookie 能看歌单、能取到部分歌的链接（fee=8/0 的歌照样能播），
 * 唯独 VIP 歌一定失败 —— 表现很容易被误解成「App 的 VIP 判断坏了」。
 * 所以这里在保存时就明确告诉用户缺了什么，而不是等下载时才报一句莫名其妙的「VIP 歌曲」。
 */

/** 登录态必需字段：没有它，任何需要账号身份的接口都会当成未登录。 */
export const WY_LOGIN_COOKIE_KEY = 'MUSIC_U'

const cookiePairs = (cookie: string): Map<string, string> => {
  const map = new Map<string, string>()
  for (const pair of cookie.split(';')) {
    const trimmed = pair.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    if (eq < 0) continue
    map.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim())
  }
  return map
}

export interface WyCookieCheck {
  /** Cookie 文本是否为空 */
  isEmpty: boolean
  /** 是否带登录凭证 MUSIC_U（带值才算） */
  hasLogin: boolean
  /** 是否带 __csrf（取链接口建议带上，缺了部分接口会 400） */
  hasCsrf: boolean
  /** 缺少的关键字段，便于直接拼进提示文案 */
  missing: string[]
}

export const checkWyCookie = (cookie: string | undefined | null): WyCookieCheck => {
  const text = (cookie ?? '').trim()
  if (!text) return { isEmpty: true, hasLogin: false, hasCsrf: false, missing: [WY_LOGIN_COOKIE_KEY, '__csrf'] }

  const pairs = cookiePairs(text)
  const hasLogin = !!pairs.get(WY_LOGIN_COOKIE_KEY)
  const hasCsrf = !!pairs.get('__csrf')
  const missing: string[] = []
  if (!hasLogin) missing.push(WY_LOGIN_COOKIE_KEY)
  if (!hasCsrf) missing.push('__csrf')

  return { isEmpty: false, hasLogin, hasCsrf, missing }
}

/**
 * 保存 Cookie 后给一句明确的体检结论。
 * 返回 true 表示「看起来能登录」，可据此决定是否继续做用户信息同步。
 */
export const tipWyCookieState = (cookie: string, notify: (msg: string) => void): boolean => {
  const state = checkWyCookie(cookie)
  if (state.isEmpty) return false

  if (!state.hasLogin) {
    notify(
      `Cookie 缺少登录凭证 ${WY_LOGIN_COOKIE_KEY}，当前是未登录状态：` +
      '歌单/搜索可用，但 VIP 歌曲与高音质会取不到链接。' +
      '请在「设置 → 基本设置 → 网易登录」里用网页登录自动获取，或重新登录网页版网易云后' +
      '在开发者工具 Application → Cookies 里复制完整 Cookie（必须包含 MUSIC_U）。',
    )
    return false
  }

  if (!state.hasCsrf) {
    notify('Cookie 缺少 __csrf 字段，部分接口可能失败，建议重新复制完整 Cookie。')
  }
  return true
}
