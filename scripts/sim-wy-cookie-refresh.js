/* eslint-disable no-template-curly-in-string -- 契约断言的锚点必须与源码字面量逐字一致 */
/**
 * sim-wy-cookie-refresh.js
 *
 * 用户反馈回归契约（2026-12-03/04）：账号确实是网易云 VIP，明明有会员权益却取不到播放链接；
 * 重新登录后官方源里的会员判断仍然是旧的；担心新 Cookie 覆盖不了旧 Cookie。
 *
 * 根因（三条叠加，缺一不可）：
 *   一、会员等级缓存没有有效期。`getWyUidCache` 存的是 `{ uid, vipType }`，既没有写入时间也没有
 *       过期判断，`getUid` 一旦命中就直接 `setWyVipType(cachedData.vipType)` 并返回。
 *       于是 Cookie 早已失效（服务端按匿名处理、播放地址一律返回 url:null）时，客户端仍然
 *       认为「我是会员」，坚持走需要会员身份的官方取链，一取就失败。
 *   二、新 Cookie 不一定能落盘。设置页的保存逻辑把 `updateSetting` 放在 `syncCookieToNative().then()`
 *       里，原生 Cookie 同步抛错就写不进设置；网页登录得到的 Cookie 又只靠 `wy-cookie-set` 事件，
 *       而该事件的唯一监听者是设置详情页里的 WyCookie 组件 —— 页面没挂载就等于没人接，新 Cookie 丢失。
 *   三、失败原因被混为一谈。取链失败一律报「VIP 歌曲或无版权，无法通过 Cookie 获取」，
 *       分不清「这首歌需要会员」和「你的 Cookie 根本没登录」；而且只拿到 30 秒试听片段时
 *       接口同样会返回 url，客户端会把它当整曲下载。
 *
 * 本契约守护的六条不变量：
 *   A. getUid 提供 forceRefresh 通道，且开启时先清掉该 Cookie 的旧缓存。
 *   B. UID/会员缓存带写入时间与有效期，老格式缓存（无 savedAt）视为过期。
 *   C. 保存 Cookie 时先写设置再同步原生，空值/缺登录凭证时会员等级归零。
 *   D. 网页登录成功后直接写设置项，不依赖事件监听者是否存在。
 *   E. 取链失败区分「Cookie 未登录」与「该曲需会员」，并拦截试听片段。
 *   F. 自定义音源失败后，网易云的歌仍会回落到官方 Cookie 取链。
 *
 * 【为什么所有判定都先剥注释】
 *   源码注释里会解释旧实现（「以前一律报 VIP 歌曲或无版权」「只在 then 里写设置」）。
 *   不剥注释就会把这些说明文字当成违规代码。反向对照 N1/N2 专门守护这一点。
 *
 * 运行：node scripts/sim-wy-cookie-refresh.js
 * 退出码：全部通过 0，否则 1。
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const abs = (rel) => path.join(ROOT, rel)
const exists = (rel) => fs.existsSync(abs(rel))

const stripComments = (src) => {
  let out = ''
  let i = 0
  const n = src.length
  let prevSig = ''
  const push = (ch) => { out += ch; if (!/\s/.test(ch)) prevSig = ch }

  while (i < n) {
    const ch = src[i]
    const next = src[i + 1]

    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') { out += ' '; i++ }
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      out += '  '
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' '
        i++
      }
      if (i < n) { out += '  '; i += 2 }
      continue
    }
    if (ch === '{' && next === '/' && src[i + 2] === '*') {
      i += 3
      out += '   '
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' '
        i++
      }
      if (i < n) { out += '  '; i += 2 }
      if (src[i] === '}') { out += ' '; i++ }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      push(ch); i++
      while (i < n) {
        if (src[i] === '\\') { out += src[i] + (src[i + 1] ?? ''); i += 2; continue }
        out += src[i]
        if (src[i] === quote) { i++; break }
        i++
      }
      continue
    }
    if (ch === '/' && /^$|[(,=:[!&|?{};+\-*%<>~^]$/.test(prevSig)) {
      push(ch); i++
      let inClass = false
      while (i < n) {
        const c = src[i]
        if (c === '\\') { out += c + (src[i + 1] ?? ''); i += 2; continue }
        out += c
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) {
          i++
          break
        } else if (c === '\n') break
        i++
      }
      continue
    }
    out += ch
    if (!/\s/.test(ch)) prevSig = ch
    i++
  }
  return out
}

const rawRead = (rel) => fs.readFileSync(abs(rel), 'utf8').replace(/\r\n/g, '\n')
const read = (rel) => stripComments(rawRead(rel))

const WY_USER = 'src/utils/musicSdk/wy/user.js'
const DATA = 'src/utils/data.ts'
const WY_COOKIE_UI = 'src/screens/Home/Views/Setting/settings/Basic/WyCookie.tsx'
const WEB_LOGIN = 'src/components/login/WebLoginModal.tsx'
const API_COOKIE = 'src/utils/musicSdk/wy/api-cookie.js'
const ONLINE = 'src/core/music/online.ts'

/** 从 anchor 起做花括号配对，取出一段函数/块体（含首尾大括号） */
const braceRegion = (src, anchor) => {
  const start = src.indexOf(anchor)
  if (start < 0) return ''
  const open = src.indexOf('{', start + anchor.length)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  return src.slice(start)
}

/**
 * 取函数体（含首尾大括号）。同时支持写法：
 *   async getUid(a, b = 0) { ... }              方法简写
 *   export const fn = async(a): Promise<{...}> => { ... }  箭头 + 返回类型里带花括号
 *
 * 关键：必须先做参数括号配对拿到 ')'，再往后找 '=>'，从 '=>' 之后的 '{' 才开始配对。
 * 直接找 anchor 之后的第一个 '{' 会命中默认参数 `= () => {}` 或返回类型
 * `Promise<{ url: string }>` 里的花括号，把函数体截成空片段 —— 那样所有规则都会误报。
 */
const fnBodyRegion = (src, anchor) => {
  const start = src.indexOf(anchor)
  if (start < 0) return ''
  let i = src.indexOf('(', start)
  if (i < 0) return ''
  let depth = 0
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') {
      depth--
      if (depth === 0) { i++; break }
    }
  }
  // 从 ')' 之后向后找函数体大括号。返回类型里也可能带花括号
  // （如 `: Promise<{ uid: string } | null> =>`），那种是类型字面量，必须跳过：
  // 判据是配对结束后紧跟的下一个非空白字符是 |> & [ 之一。
  let searchFrom = i
  for (;;) {
    const open = src.indexOf('{', searchFrom)
    if (open < 0) return ''
    let d = 0
    let close = -1
    for (let k = open; k < src.length; k++) {
      if (src[k] === '{') d++
      else if (src[k] === '}') {
        d--
        if (d === 0) { close = k; break }
      }
    }
    if (close < 0) return ''
    const tail = src.slice(close + 1).match(/^\s*([^\s])/)
    const ch = tail ? tail[1] : ''
    if ('|>&['.includes(ch)) {
      searchFrom = close + 1
      continue
    }
    return src.slice(open, close + 1)
  }
}

const checkAll = ({ wyUser, data, wyCookieUi, webLogin, apiCookie, online }) => {
  const violations = []
  const add = (rule, where, detail) => violations.push({ rule, where, detail })

  // ---- A. getUid 提供 forceRefresh 通道，并先清缓存 ----
  if (!wyUser) {
    add('wy-force-refresh', WY_USER, '缺少网易云 user.js')
  } else {
    const body = fnBodyRegion(wyUser, 'async getUid(') || braceRegion(wyUser, 'async getUid(')
    if (!body) {
      add('wy-force-refresh', WY_USER, '找不到 getUid 实现')
    } else {
      if (!/forceRefresh/.test(body)) {
        add('wy-force-refresh', WY_USER, 'getUid 没有 forceRefresh 通道，重新登录无法绕开旧缓存')
      }
      if (!/if \(forceRefresh\)[\s\S]{0,120}?removeWyUidCache\(/.test(body)) {
        add('wy-force-refresh', WY_USER, 'forceRefresh 时没有先清掉该 Cookie 的旧缓存')
      }
      if (!/return this\.getUid\(cookie, retryNum \+ 1, silent, forceRefresh\)/.test(body)) {
        add('wy-force-refresh', WY_USER, '重试路径丢失了 forceRefresh，第二次请求又会命中旧缓存')
      }
    }
  }

  // ---- B. 缓存带写入时间与有效期 ----
  if (!data) {
    add('wy-cache-ttl', DATA, '缺少 utils/data.ts')
  } else {
    if (!/const WY_UID_CACHE_TTL\s*=/.test(data)) {
      add('wy-cache-ttl', DATA, '缺少会员等级缓存的有效期常量')
    }
    const getter = fnBodyRegion(data, 'export const getWyUidCache =')
    if (!getter) {
      add('wy-cache-ttl', DATA, '找不到 getWyUidCache 实现')
    } else {
      if (!/savedAt/.test(getter)) {
        add('wy-cache-ttl', DATA, 'getWyUidCache 没有检查写入时间，陈旧会员等级会永远生效')
      }
      if (!/WY_UID_CACHE_TTL/.test(getter)) {
        add('wy-cache-ttl', DATA, 'getWyUidCache 没有用有效期判定缓存是否过期')
      }
      if (!/Date\.now\(\) - data\.savedAt > WY_UID_CACHE_TTL/.test(getter)) {
        add('wy-cache-ttl', DATA, 'getWyUidCache 缺少过期比较')
      }
      if (!/if \(typeof data === 'string'\) return null/.test(getter)) {
        add('wy-cache-ttl', DATA, '老格式（只有 uid 字符串）缓存应视为过期重新校验，而不是当成 vipType:0 直接使用')
      }
    }
    const setter = fnBodyRegion(data, 'export const saveWyUidCache =')
    if (!setter || !/savedAt:\s*Date\.now\(\)/.test(setter)) {
      add('wy-cache-ttl', DATA, 'saveWyUidCache 没有写入 savedAt，下次读到的仍是无时间戳的老缓存')
    }
    if (!/export const removeWyUidCache =/.test(data)) {
      add('wy-cache-ttl', DATA, '缺少 removeWyUidCache（forceRefresh 依赖它清缓存）')
    }
  }

  // ---- C. 保存 Cookie 先落设置、失败/清空时会员等级归零 ----
  if (!wyCookieUi) {
    add('wy-cookie-save', WY_COOKIE_UI, '缺少网易云 Cookie 设置项')
  } else {
    const setter = fnBodyRegion(wyCookieUi, 'const setCookie =')
    if (!setter) {
      add('wy-cookie-save', WY_COOKIE_UI, '找不到 setCookie 实现')
    } else {
      const updateIdx = setter.indexOf("updateSetting({ 'common.wy_cookie': val })")
      const syncIdx = setter.indexOf('syncCookieToNative(val)')
      if (updateIdx < 0) {
        add('wy-cookie-save', WY_COOKIE_UI, 'setCookie 没有写入设置项')
      } else if (syncIdx >= 0 && updateIdx > syncIdx) {
        add('wy-cookie-save', WY_COOKIE_UI, 'updateSetting 仍写在原生同步之后，同步失败就会丢掉新 Cookie')
      }
      if (!/if \(forceRefresh\)|forceRefresh/.test(setter) && !/getUid\(text, 0, true, true\)/.test(setter)) {
        add('wy-cookie-save', WY_COOKIE_UI, '保存新 Cookie 后没有强制刷新会员判断')
      }
      if (!/setWyVipType\(0\)/.test(setter)) {
        add('wy-cookie-save', WY_COOKIE_UI, '清空/无效 Cookie 时没有把会员等级归零')
      }
    }
  }

  // ---- D. 网页登录成功后直接写设置 ----
  if (!webLogin) {
    add('wy-login-persist', WEB_LOGIN, '缺少网页登录弹窗')
  } else {
    if (!/updateSetting\(\{ 'common\.wy_cookie': cookie \}\)/.test(webLogin)) {
      add('wy-login-persist', WEB_LOGIN, '登录成功只发事件、没直接写设置；事件没有监听者时新 Cookie 会丢失')
    }
    if (!/getUid\(cookie, 0, true, true\)/.test(webLogin)) {
      add('wy-login-persist', WEB_LOGIN, '登录成功后没有强制刷新 UID/会员等级')
    }
  }

  // ---- E. 取链失败区分未登录与需会员，并拦截试听片段 ----
  if (!apiCookie) {
    add('wy-error-split', API_COOKIE, '缺少网易云 Cookie 取链实现')
  } else {
    if (!/checkWyCookie\(cookie\)/.test(apiCookie)) {
      add('wy-error-split', API_COOKIE, '取链失败时没有检查 Cookie 是否真的带登录凭证')
    }
    if (!/wyCookieInvalid/.test(apiCookie)) {
      add('wy-error-split', API_COOKIE, '没有把「Cookie 未登录」与「该曲需会员」区分开')
    }
    if (!/freeTrialInfo/.test(apiCookie)) {
      add('wy-trial-clip', API_COOKIE, '没有检查 freeTrialInfo，试听片段会被当成整曲下载')
    } else if (!/isTrialClip/.test(apiCookie) || !/wyTrialOnly/.test(apiCookie)) {
      add('wy-trial-clip', API_COOKIE, '试听片段判定不完整（需 isTrialClip 判定 + wyTrialOnly 标记）')
    }
    if (!/err\.wyCookieInvalid \|\| err\.wyTrialOnly/.test(apiCookie)) {
      add('wy-trial-clip', API_COOKIE, '这类确定性失败仍会重试，只会重复报错')
    }
  }

  // ---- F. 自定义音源失败后回落到官方取链 ----
  if (!online) {
    add('wy-api-fallback', ONLINE, '缺少 resolveMusicUrl 实现')
  } else {
    if (!/if \(currentMusicInfo\.source != 'wy' \|\| !settingState\.setting\['common\.wy_cookie'\]\) throw apiError/.test(online)) {
      add('wy-api-fallback', ONLINE, '自定义音源失败后直接抛错，官方 Cookie 取链被整段跳过')
    }
    if (!/error\?\.wyCookieInvalid/.test(online)) {
      add('wy-api-fallback', ONLINE, '凭证失效时仍会继续换源凑合，容易换到同名错歌')
    }
  }

  return violations
}

const base = () => ({
  wyUser: exists(WY_USER) ? read(WY_USER) : '',
  data: exists(DATA) ? read(DATA) : '',
  wyCookieUi: exists(WY_COOKIE_UI) ? read(WY_COOKIE_UI) : '',
  webLogin: exists(WEB_LOGIN) ? read(WEB_LOGIN) : '',
  apiCookie: exists(API_COOKIE) ? read(API_COOKIE) : '',
  online: exists(ONLINE) ? read(ONLINE) : '',
})

const violations = checkAll(base())

// ---------------------------------------------------------------------------
// 行为模型：正向断言
// ---------------------------------------------------------------------------
const models = [
  ['getUid 可强制绕开缓存（重新登录必然刷新会员判断）',
    /forceRefresh/.test(fnBodyRegion(read(WY_USER), 'async getUid('))],
  ['会员等级缓存带写入时间与有效期，老缓存视为过期',
    /WY_UID_CACHE_TTL/.test(read(DATA)) &&
      /savedAt/.test(fnBodyRegion(read(DATA), 'export const getWyUidCache =')) &&
      /if \(typeof data === 'string'\) return null/.test(fnBodyRegion(read(DATA), 'export const getWyUidCache ='))],
  ['保存 Cookie 先写设置再同步原生（同步失败也不丢新值）',
    (() => {
      const body = fnBodyRegion(read(WY_COOKIE_UI), 'const setCookie =')
      const u = body.indexOf("updateSetting({ 'common.wy_cookie': val })")
      const s = body.indexOf('syncCookieToNative(val)')
      return u >= 0 && s >= 0 && u < s
    })()],
  ['清空或缺少登录凭证时会员等级归零',
    /setWyVipType\(0\)/.test(fnBodyRegion(read(WY_COOKIE_UI), 'const setCookie ='))],
  ['网页登录成功后直接写设置，不依赖事件监听者',
    /updateSetting\(\{ 'common\.wy_cookie': cookie \}\)/.test(read(WEB_LOGIN))],
  ['取链失败区分「Cookie 未登录」与「该曲需会员」',
    /wyCookieInvalid/.test(read(API_COOKIE)) && /checkWyCookie\(cookie\)/.test(read(API_COOKIE))],
  ['试听片段不会被当成整曲返回',
    /isTrialClip/.test(read(API_COOKIE)) && /wyTrialOnly/.test(read(API_COOKIE))],
  ['自定义音源失败后回落到官方 Cookie 取链（仅非 wy 或没配 Cookie 时才放弃）',
    /if \(currentMusicInfo\.source != 'wy' \|\| !settingState\.setting\['common\.wy_cookie'\]\) throw apiError/.test(read(ONLINE))],
  ['凭证失效时中止换源，避免换到同名错歌',
    /error\?\.wyCookieInvalid/.test(read(ONLINE))],
]

// ---------------------------------------------------------------------------
// 反例自检：把 bug 重新注入，必须被拦下
// ---------------------------------------------------------------------------
const counterExamples = []
const expectCaught = (name, expectRule, mutate) => {
  try {
    const rules = checkAll({ ...base(), ...mutate() }).map((v) => v.rule)
    const ok = rules.includes(expectRule)
    counterExamples.push([name, ok, ok ? '已拦下（' + expectRule + '）' : '漏检（rules=' + JSON.stringify(rules) + '）'])
  } catch (err) {
    counterExamples.push([name, false, '变异执行失败：' + err.message])
  }
}

expectCaught('C1 去掉 forceRefresh 通道', 'wy-force-refresh', () => ({
  wyUser: read(WY_USER).replace('if (forceRefresh) await removeWyUidCache', 'if (false) await removeWyUidCache'),
}))

expectCaught('C2 forceRefresh 时不清旧缓存', 'wy-force-refresh', () => ({
  wyUser: read(WY_USER).replace('if (forceRefresh) await removeWyUidCache(hashedCookie).catch(() => {})', 'if (forceRefresh) {}'),
}))

expectCaught('C3 重试路径丢掉 forceRefresh', 'wy-force-refresh', () => ({
  wyUser: read(WY_USER).replace('return this.getUid(cookie, retryNum + 1, silent, forceRefresh)', 'return this.getUid(cookie, retryNum + 1, silent)'),
}))

expectCaught('C4 去掉缓存有效期判定', 'wy-cache-ttl', () => ({
  data: read(DATA).replace(/if \(!data\.savedAt \|\| Date\.now\(\) - data\.savedAt > WY_UID_CACHE_TTL\) return null/, ''),
}))

expectCaught('C5 保存时把 updateSetting 放回 then 里', 'wy-cookie-save', () => ({
  wyCookieUi: read(WY_COOKIE_UI)
    .replace("    updateSetting({ 'common.wy_cookie': val })\n    void syncCookieToNative(val)", '    void syncCookieToNative(val)')
    .replace('  const setCookie = (val: string) => {', "  const setCookie = (val: string) => {\n    void syncCookieToNative(val).then(() => { updateSetting({ 'common.wy_cookie': val }) })"),
}))

expectCaught('C6 登录成功只发事件、不写设置', 'wy-login-persist', () => ({
  webLogin: read(WEB_LOGIN).replace("      updateSetting({ 'common.wy_cookie': cookie })\n", ''),
}))

expectCaught('C7 登录成功不强制刷新会员等级', 'wy-login-persist', () => ({
  webLogin: read(WEB_LOGIN).replace('getUid(cookie, 0, true, true)', 'getUid(cookie, 0, true)'),
}))

expectCaught('C8 取链失败回到「一律报 VIP」', 'wy-error-split', () => ({
  apiCookie: read(API_COOKIE).replace(/checkWyCookie\(cookie\)/g, 'zzzNoCheck'),
}))

expectCaught('C9 去掉试听片段拦截', 'wy-trial-clip', () => ({
  apiCookie: read(API_COOKIE).replace(/isTrialClip/g, 'zzzNever'),
}))

expectCaught('C10 自定义音源失败直接放弃', 'wy-api-fallback', () => ({
  online: read(ONLINE).replace("      if (currentMusicInfo.source != 'wy' || !settingState.setting['common.wy_cookie']) throw apiError", '      throw apiError'),
}))

expectCaught('C11 凭证失效时继续换源', 'wy-api-fallback', () => ({
  online: read(ONLINE).replace('if (error?.wyCookieInvalid) {', 'if (false) {'),
}))

// ---------------------------------------------------------------------------
// 反向对照：合法写法不得误报
// ---------------------------------------------------------------------------
const negativeControls = []
const expectNotCaught = (name, mutate) => {
  try {
    const rules = checkAll({ ...base(), ...mutate() }).map((v) => v.rule)
    const ok = rules.length === 0
    negativeControls.push([name, ok, ok ? '未误报' : '误报（rules=' + JSON.stringify(rules) + '）'])
  } catch (err) {
    negativeControls.push([name, false, '变异执行失败：' + err.message])
  }
}

expectNotCaught('N1 真实源码无违例', () => ({}))

expectNotCaught('N2 注释里提到旧写法不误报', () => ({
  apiCookie: read(API_COOKIE).replace(
    '      // 这里必须把两种失败分开说',
    "      // 旧实现：一律 return Promise.reject(new Error('VIP 歌曲或无版权，无法通过 Cookie 获取'))\n      // 这里必须把两种失败分开说",
  ),
  wyCookieUi: read(WY_COOKIE_UI).replace(
    '  const setCookie = (val: string) => {',
    '  // 旧实现：void syncCookieToNative(val).then(() => { updateSetting(...) })\n  const setCookie = (val: string) => {',
  ),
}))

expectNotCaught('N3 多写一条强制刷新注释不误报', () => ({
  webLogin: read(WEB_LOGIN).replace(
    '      updateSetting({',
    '      // forceRefresh 已在上面调用过\n      updateSetting({',
  ),
}))

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------
const failedModels = models.filter(([, ok]) => !ok)
const missed = counterExamples.filter(([, ok]) => !ok)
const falsePositives = negativeControls.filter(([, ok]) => !ok)

console.log('行为模型')
for (const [name, ok] of models) console.log((ok ? 'PASS' : 'FAIL') + '  ' + name)
console.log('')
console.log('反例自检')
for (const [name, ok, detail] of counterExamples) console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + ' —— ' + detail)
console.log('')
console.log('反向对照（不得误报）')
for (const [name, ok, detail] of negativeControls) console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + ' —— ' + detail)
console.log('')

for (const v of violations) console.error('FAIL  [' + v.rule + '] ' + v.where + ' —— ' + v.detail)
if (violations.length || failedModels.length || missed.length || falsePositives.length) {
  console.error('')
  console.error('FAIL  Cookie 刷新契约未通过：违例 ' + violations.length +
    ' 项、模型失败 ' + failedModels.length + ' 例、反例漏检 ' + missed.length +
    ' 例、误报 ' + falsePositives.length + ' 例')
  process.exit(1)
}
console.log('PASS  Cookie 可被新值覆盖、重新登录会刷新官方源会员判断、凭证失效不再换源凑合' +
  '（模型 ' + models.length + ' 例 + 反例 ' + counterExamples.length + ' 例 + 反向对照 ' + negativeControls.length + ' 例）')
process.exit(0)
