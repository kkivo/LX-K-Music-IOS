/**
 * sim-wy-web-login-cookie.js
 *
 * 用户反馈回归契约（2026-12-03）：点「网易登录」一直弹 Cookie 验证失败，且弹窗页面点不动，
 * 手机号登录进不了下一步。
 *
 * 根因（两条叠加，缺一不可）：
 *   一、登录判据错。旧 LOGIN_COOKIE_FLAGS 是 ['MUSIC_U=', 'S_INFO=', 'MUSIC_A=', '__csrf=', 'NMTID=']，
 *       命中任意一个就算已登录。但网易云对**未登录访客**同样下发 __csrf / NMTID / S_INFO 等匿名 Cookie，
 *       于是 1.5s 轮询每次都判定通过 → 立刻 getUid → 必然失败（account:null）→ 重试 3 次，
 *       每次重试都 toast 一次 → 用户看到「一直弹 Cookie 验证失败」。
 *   二、取凭证的通道错。MUSIC_U 是 HttpOnly Cookie，WebView 里 document.cookie 永远读不到它，
 *       而旧实现正是注入 JS 读 document.cookie。即使真登录成功也拿不到凭证。
 *
 * 「页面点不动」的直接原因：src/utils/tools.ts 的 toast 每次调用都会 showOverlay 新建一个 RNN 浮层窗口
 * 并 dismiss 上一个，iOS 上窗口切换会重新 makeKeyAndVisible，WebView 所在的 Modal 失去 key window，
 * 触摸事件不再投递。所以「静默轮询」不只是体验问题，而是页面还能不能操作的问题。
 *
 * 本契约守护的四条不变量：
 *   A. 登录判据只认 MUSIC_U，匿名 Cookie 不得进入判据。
 *   B. 取凭证必须走原生 Cookie 存储（CookieManager.get / getAll，useWebKit=true），
 *      不得再用 document.cookie。
 *   C. 轮询必须静默：轮询路径上不得出现任何 toast；失败提示只能在 manual=true 时发。
 *   D. 同一份无效凭证不重复请求（lastFailedCookieRef 守卫），getUid 支持 silent 且失败不重试。
 *
 * 【为什么所有判定都先剥注释】
 *   源码注释里会解释「旧实现把 __csrf / NMTID / S_INFO 当成判据」「注入 JS 读 document.cookie 拿不到」。
 *   不剥注释就会把这些说明文字当成违规代码。反例 N1/N2 专门守护这一点。
 *
 * 运行：node scripts/sim-wy-web-login-cookie.js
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
  // 上一个有效字符，用于判断 '/' 是除号还是 regex 起始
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
      // JSX 注释 {/* ... */}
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
      // regex 字面量：跳到未转义的结束 '/'，跳过字符类 [...] 内的 '/'
      push(ch); i++
      let inClass = false
      while (i < n) {
        const c = src[i]
        if (c === '\\') { out += c + (src[i + 1] ?? ''); i += 2; continue }
        out += c
        if (c === '[') {
          inClass = true
        } else if (c === ']') {
          inClass = false
        } else if (c === '/' && !inClass) {
          i++
          break
        } else if (c === '\n') {
          break
        }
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

const WEB_LOGIN = 'src/components/login/WebLoginModal.tsx'
const WY_USER = 'src/utils/musicSdk/wy/user.js'
const REQUEST = 'src/utils/request.js'

/** 取某个 const 声明的区域（从声明名到下一个顶层 const / export 之前） */
const declRegion = (src, name) => {
  const start = src.indexOf('const ' + name)
  if (start < 0) return ''
  const rest = src.slice(start + ('const ' + name).length)
  const end = rest.search(/\n\s*(?:const |export |\}\})/)
  return end > -1 ? rest.slice(0, end) : rest
}

/** 取轮询 body：setInterval 回调区域 */
const pollingRegion = (src) => {
  const start = src.indexOf('pollingIntervalRef.current = setInterval(')
  if (start < 0) return ''
  const end = src.indexOf('}, 1500)', start)
  return end > -1 ? src.slice(start, end + '}, 1500)'.length) : src.slice(start, start + 600)
}

/**
 * 找出没有 manual 保护的 toast。
 * 支持两种写法：
 *   if (manual) toast('x')            —— 同行
 *   if (manual) { ... toast('x') }    —— 花括号块内
 * 「登录成功」属于必然成功的终态提示，不受此约束。
 */
const unguardedToasts = (src) => {
  const lines = src.split('\n')
  const bad = []
  // 记录每个手动块：进入块的首行号与结束行号
  const blocks = []
  for (let i = 0; i < lines.length; i++) {
    if (!/if \(manual\)/.test(lines[i])) continue
    if (!/\{\s*$/.test(lines[i])) continue
    let depth = 1
    for (let j = i + 1; j < lines.length; j++) {
      for (const ch of lines[j]) {
        if (ch === '{') depth++
        else if (ch === '}') depth--
      }
      if (depth <= 0) { blocks.push([i, j]); break }
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].match(/toast\('([^']*)'/)
    if (!t) continue
    if (t[1].includes('登录成功')) continue
    if (/if \(manual\)/.test(lines[i])) continue
    if (blocks.some(([a, b]) => i > a && i < b)) continue
    bad.push(t[1])
  }
  return bad
}

const checkAll = ({ webLogin, wyUser, request }) => {
  const violations = []
  const add = (rule, where, detail) => violations.push({ rule, where, detail })

  // ---- A. 登录判据只认 MUSIC_U ----
  const flags = declRegion(webLogin, 'LOGIN_COOKIE_FLAGS')
  if (!flags) {
    add('wy-login-flags', WEB_LOGIN, '找不到 LOGIN_COOKIE_FLAGS 声明')
  } else {
    if (!/MUSIC_U=/.test(flags)) {
      add('wy-login-flags', WEB_LOGIN, '登录判据未包含 MUSIC_U（网易云唯一登录凭证）')
    }
    // 匿名 Cookie 绝不能作为「已登录」的判据
    for (const anon of ['__csrf', 'NMTID', 'S_INFO', 'MUSIC_A', 'JSESSIONID']) {
      if (new RegExp("'" + anon.replace('_', '_') + "='").test(flags) ||
          new RegExp('"' + anon + '="').test(flags)) {
        add('wy-login-anon', WEB_LOGIN, '登录判据把匿名 Cookie「' + anon + '」当成登录凭证')
      }
    }
    const literals = flags.match(/'([^']+)'/g) ?? []
    if (literals.length > 1) {
      add('wy-login-anon', WEB_LOGIN, '登录判据含多个 Cookie 名：' + literals.join(' '))
    }
  }
  if (!/isValidLoginCookie/.test(webLogin)) {
    add('wy-login-check', WEB_LOGIN, '缺少 isValidLoginCookie 判定函数')
  }

  // ---- B. 取凭证必须走原生 Cookie 存储 ----
  if (!/CookieManager\.get\(/.test(webLogin)) {
    add('wy-cookie-native', WEB_LOGIN, '没有通过 CookieManager.get 读取原生 Cookie')
  }
  if (!/CookieManager\.getAll\(/.test(webLogin)) {
    add('wy-cookie-native', WEB_LOGIN, '缺少 CookieManager.getAll 兜底（域名带前导点的 Cookie 会被 get 漏掉）')
  }
  if (/injectJavaScript\(\s*[\s\S]{0,120}document\.cookie/.test(webLogin)) {
    add('wy-cookie-httponly', WEB_LOGIN, '仍注入 JS 读 document.cookie —— MUSIC_U 是 HttpOnly，永远读不到')
  }

  // ---- C. 轮询必须静默 ----
  const polling = pollingRegion(webLogin)
  if (!polling) {
    add('wy-login-polling', WEB_LOGIN, '找不到轮询实现')
  } else if (/toast\(/.test(polling)) {
    add('wy-login-silent', WEB_LOGIN, '轮询路径上出现 toast —— 每次弹浮层都会抢 key window，页面会点不动')
  }
  // 显式传入的 cookie 必须优先：请求层不得无条件覆盖调用方给的 cookie 头。
  // 否则「用刚拿到的新凭证校验一次」在物理上不可能实现。
  if (!request) {
    add('wy-cookie-precedence', REQUEST, '缺少请求层源码')
  } else if (!/if \(!headers\.cookie\)/.test(request)) {
    add('wy-cookie-precedence', REQUEST, '请求层仍无条件覆盖调用方显式传入的 cookie 头')
  }

  // 所有 toast 必须挂在 manual 判断下（同一行或紧随其后的 { } 块内），
  // 只有「登录成功」这一条允许无条件弹出。
  for (const name of unguardedToasts(webLogin)) {
    add('wy-login-silent', WEB_LOGIN, '未受 manual 保护的 toast：「' + name + '」')
  }

  // ---- D. 同一份无效凭证不重复请求 + getUid 静默 ----
  if (!/lastFailedCookieRef/.test(webLogin)) {
    add('wy-login-retry', WEB_LOGIN, '缺少「同一份无效凭证不重复请求」守卫')
  }
  if (wyUser) {
    if (!/getUid\s*\(\s*cookie\s*,\s*retryNum\s*=\s*0\s*,\s*silent\s*=\s*false\s*\)/.test(wyUser)) {
      add('wy-getuid-silent', WY_USER, 'getUid 未提供 silent 参数')
    }
    const toastLine = wyUser.split('\n').find((l) => /toast\('登录已过期或Cookie无效'/.test(l))
    if (toastLine && !/if \(!silent\)/.test(toastLine)) {
      add('wy-getuid-silent', WY_USER, 'getUid 的过期提示未受 silent 保护')
    }
    if (!/noRetry/.test(wyUser)) {
      add('wy-getuid-noretry', WY_USER, '未登录是确定性结果，不应重试（缺 noRetry 短路）')
    }
  } else {
    add('wy-getuid-file', WY_USER, '缺少网易云 user.js')
  }

  return violations
}

const base = () => ({
  webLogin: read(WEB_LOGIN),
  wyUser: exists(WY_USER) ? read(WY_USER) : '',
  request: exists(REQUEST) ? read(REQUEST) : '',
})

const violations = checkAll(base())

// ---------------------------------------------------------------------------
// 行为模型：正向断言
// ---------------------------------------------------------------------------
const models = [
  ['登录判据只有 MUSIC_U，不含匿名 Cookie',
    (() => {
      const flags = declRegion(read(WEB_LOGIN), 'LOGIN_COOKIE_FLAGS')
      return /MUSIC_U=/.test(flags) && !/__csrf|NMTID|S_INFO/.test(flags)
    })()],
  ['凭证从原生 Cookie 存储读取（get + getAll 兜底），不再注入 JS 读 document.cookie',
    /CookieManager\.get\(/.test(read(WEB_LOGIN)) &&
      /CookieManager\.getAll\(/.test(read(WEB_LOGIN)) &&
      !/injectJavaScript\(\s*[\s\S]{0,120}document\.cookie/.test(read(WEB_LOGIN))],
  ['轮询路径静默无 toast',
    !/toast\(/.test(pollingRegion(read(WEB_LOGIN)))],
  ['同一份无效凭证不重复请求',
    /lastFailedCookieRef/.test(read(WEB_LOGIN))],
  ['getUid 支持 silent 且未登录不重试',
    /getUid\s*\(\s*cookie\s*,\s*retryNum\s*=\s*0\s*,\s*silent\s*=\s*false\s*\)/.test(read(WY_USER)) &&
      /noRetry/.test(read(WY_USER))],
  ['三类失败提示（未读到 Cookie / 缺 MUSIC_U / 验证失败）都受 manual 保护',
    unguardedToasts(read(WEB_LOGIN)).length === 0],
  ['请求层保留调用方显式传入的 cookie（不被设置项覆盖）',
    /if \(!headers\.cookie\)/.test(read(REQUEST))],
]

// ---------------------------------------------------------------------------
// 反例自检：把 bug 重新注入，必须被拦下
// ---------------------------------------------------------------------------
const counterExamples = []
const expectCaught = (name, expectRule, mutate) => {
  try {
    const rules = checkAll({ ...base(), ...mutate() }).map((v) => v.rule)
    const hit = rules.includes(expectRule)
    counterExamples.push([name, hit, hit ? '已拦下（' + expectRule + '）' : '未拦下（rules=' + JSON.stringify(rules) + '）'])
  } catch (err) {
    counterExamples.push([name, false, '变异执行失败：' + err.message])
  }
}

expectCaught('C1 把匿名 Cookie 加回登录判据', 'wy-login-anon', () => ({
  webLogin: read(WEB_LOGIN).replace(
    "const LOGIN_COOKIE_FLAGS = ['MUSIC_U=']",
    "const LOGIN_COOKIE_FLAGS = ['MUSIC_U=', '__csrf=', 'NMTID=']",
  ),
}))

expectCaught('C2 去掉 getAll 兜底', 'wy-cookie-native', () => ({
  webLogin: read(WEB_LOGIN).replace(/CookieManager\.getAll\(/g, 'CookieManager.zzzGetAll('),
}))

expectCaught('C3 改回注入 JS 读 document.cookie', 'wy-cookie-httponly', () => ({
  webLogin: read(WEB_LOGIN).replace(
    '    pollingIntervalRef.current = setInterval(() => {',
    '    pollingIntervalRef.current = setInterval(() => {\n      webViewRef.current?.injectJavaScript(\'window.ReactNativeWebView.postMessage(document.cookie);\')',
  ),
}))

expectCaught('C4 让轮询里弹 toast', 'wy-login-silent', () => ({
  webLogin: read(WEB_LOGIN).replace(
    '      void handleMessage(\'\', false)\n    }, 1500)',
    '      toast(\'Cookie 验证失败\', \'long\')\n      void handleMessage(\'\', false)\n    }, 1500)',
  ),
}))

expectCaught('C5 去掉「同一份无效凭证」守卫', 'wy-login-retry', () => ({
  webLogin: read(WEB_LOGIN).replace(/lastFailedCookieRef/g, 'zzzRef'),
}))

expectCaught('C6 去掉 getUid 的 silent 参数', 'wy-getuid-silent', () => ({
  wyUser: read(WY_USER).replace('retryNum = 0, silent = false', 'retryNum = 0'),
}))

expectCaught('C7 去掉 noRetry 短路，未登录仍重试', 'wy-getuid-noretry', () => ({
  wyUser: read(WY_USER).replace(/noRetry/g, 'zzzRetry'),
}))

expectCaught('C8 让请求层重新无条件覆盖显式 cookie', 'wy-cookie-precedence', () => ({
  request: read(REQUEST).replace('if (!headers.cookie) {', 'if (true) {'),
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

expectNotCaught('N2 注释里提到旧判据与 document.cookie 不误报', () => ({
  webLogin: read(WEB_LOGIN).replace(
    'const LOGIN_COOKIE_FLAGS',
    "// 旧实现：LOGIN_COOKIE_FLAGS = ['MUSIC_U=', '__csrf=', 'NMTID=']，并注入 JS 读 document.cookie\nconst LOGIN_COOKIE_FLAGS",
  ),
}))

expectNotCaught('N3 新增一条 manual 保护的失败提示不误报', () => ({
  webLogin: read(WEB_LOGIN).replace(
    "      if (manual) toast('Cookie 验证失败，请确认已完成登录后重试', 'long')",
    '      if (manual) toast(\'Cookie 验证失败，请确认已完成登录后重试\', \'long\')\n      if (manual) toast(\'可稍后重试\', \'long\')',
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
  console.error('FAIL  网易登录 Cookie 契约未通过：违例 ' + violations.length +
    ' 项、模型失败 ' + failedModels.length + ' 例、反例漏检 ' + missed.length +
    ' 例、误报 ' + falsePositives.length + ' 例')
  process.exit(1)
}
console.log('PASS  网易登录只认 MUSIC_U、凭证走原生 Cookie 存储、轮询静默且不重复请求' +
  '（模型 ' + models.length + ' 例 + 反例 ' + counterExamples.length + ' 例 + 反向对照 ' + negativeControls.length + ' 例）')
process.exit(0)
