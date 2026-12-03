/**
 * sim-toast-nonblocking.js
 *
 * 用户反馈回归契约（2026-12-03）：点下载后一直有提示信息，界面操作不了。
 *
 * 根因（两条叠加，缺一不可）：
 *   一、浮层根视图吞触摸。Toast 组件的根 View 是 flex:1 铺满全屏的普通视图，没有关掉触摸响应，
 *       命中测试会稳定落在它身上。RNN 的 overlay.interceptTouchOutside=false 只让 RCTRootView
 *       的 passThroughTouches 生效，而 passThroughTouches 仅在命中的视图就是根内容视图本身时才返回 nil
 *       （RCTRootContentView.m / RCTRootView.m 的 hitTest:），所以对「命中了全屏子视图」无效。
 *       加 pointerEvents="none" 后该视图 userInteractionEnabled=NO，命中逐层穿透，
 *       最终由 RNNOverlayWindow.hitTest: 判定为 UIWindow 本身并返回 nil，触摸正常下发主窗口。
 *   二、浮层窗口反复建销。旧实现每条提示都 dismissOverlay 旧窗口 + showOverlay 新窗口，
 *       RNNOverlayManager.detachOverlayWindow 里会执行 [previousWindow makeKeyWindow]，
 *       批量下载 1s 一条提示时窗口不断切换，反复打断用户操作。
 *
 * 本契约守护的六条不变量：
 *   A. 根视图（显示态与隐藏态）都必须 pointerEvents="none"。
 *   B. 提示展示期间不得新建/销毁浮层窗口：toast 函数内不得出现 dismissOverlay，必须走 updateProps 复用。
 *   C. 复用前必须校验浮层存活（toastHost 标记），因为 Store.updateProps 对失效 id 是静默 no-op。
 *   D. Toast 组件自己计时隐藏，且 tick / message 变化要能重置计时（同一句文案连发也能重新显示）。
 *   E. Android 分支保持系统 Toast 不变。
 *   F. 浮层选项保持透明背景 + interceptTouchOutside=false。
 *
 * 【为什么所有判定都先剥注释】
 *   源码注释里会解释「旧实现每次 dismissOverlay」「passThroughTouches 为什么不够」等历史原因，
 *   不剥注释就会把这些说明文字当成违规代码。反向对照 N1/N2 专门守护这一点。
 *
 * 运行：node scripts/sim-toast-nonblocking.js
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

const TOAST_JS = 'src/navigation/components/Toast.js'
const TOOLS = 'src/utils/tools.ts'
const HOST = 'src/utils/toastHost.ts'

/**
 * 取 toast 函数的完整函数体（含箭头函数外层大括号）。
 * 必须做花括号配对，而不是「到下一个顶层 export 之前」：
 * 后者会把函数后面其它 export 的代码也算进来，导致误报（反向对照 N3）。
 */
const toastFnRegion = (src) => {
  const start = src.indexOf('export const toast = (')
  if (start < 0) return ''
  const open = src.indexOf('{', start)
  if (open < 0) return src.slice(start, start + 2000)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  return src.slice(start, start + 2000)
}

/** 取所有「全屏根视图」的 JSX 开始标签 */
const rootViewTags = (src) => {
  const re = /<View\s+style=\{(?:styles\.root|rootStyle)\}[^>]*>/g
  const out = []
  for (let m = re.exec(src); m != null; m = re.exec(src)) out.push(m[0])
  return out
}

const HIDDEN_ROOT = 'if (!visible) return <View style={styles.root} pointerEvents="none" />'
const SHOWN_ROOT = '<View style={rootStyle} pointerEvents="none">'
const UPDATE_PROPS = 'Navigation.updateProps(currentToastId, props)'
const ALIVE_GUARD = 'if (currentToastId && isToastHostAlive())'
const TICK = 'tick: ++currentToastTick'

const checkAll = ({ toastJs: toastRaw, tools: toolsRaw, host: hostRaw }) => {
  // 所有判定都基于剥注释后的源码：注释里会解释旧实现，不能当成违规代码
  const toastJs = stripComments(toastRaw ?? '')
  const tools = stripComments(toolsRaw ?? '')
  const host = stripComments(hostRaw ?? '')
  const violations = []
  const add = (rule, where, detail) => violations.push({ rule, where, detail })

  // ---- A. 根视图必须关闭触摸（显示态 + 隐藏态） ----
  const roots = rootViewTags(toastJs)
  if (roots.length < 2) {
    add('toast-root-pointer', TOAST_JS, '找不到显示态与隐藏态的根视图（应为 2 处，实际 ' + roots.length + ' 处）')
  }
  for (const tag of roots) {
    if (!/pointerEvents="none"/.test(tag)) {
      add('toast-root-pointer', TOAST_JS, '根视图缺少 pointerEvents="none"，会独占全部触摸：' + tag)
    }
  }
  if (!toastJs.includes(HIDDEN_ROOT)) {
    add('toast-root-pointer', TOAST_JS, '隐藏态根视图未关闭触摸（残留全屏视图会继续吞触摸）')
  }

  // ---- B. 窗口只建一次：toast 函数内不得 dismissOverlay ----
  const fn = toastFnRegion(tools)
  if (!fn) {
    add('toast-single-window', TOOLS, '找不到 toast 实现（模块级 currentToastId 声明缺失）')
  } else {
    if (/dismissOverlay/.test(fn)) {
      add('toast-single-window', TOOLS, 'toast 仍在 dismissOverlay，每条提示都会新建再销毁一个浮层窗口')
    }
    if (!fn.includes(UPDATE_PROPS)) {
      add('toast-reuse', TOOLS, '缺少 Navigation.updateProps 复用常驻浮层')
    }
    if (!fn.includes(ALIVE_GUARD)) {
      add('toast-host-signal', TOOLS, '复用前未校验浮层存活（Store.updateProps 对失效 id 是静默 no-op）')
    }
    if (!fn.includes(TICK)) {
      add('toast-tick', TOOLS, '缺少 tick 自增，重复同一句提示不会重置计时')
    }
    if (!/ToastAndroid\.show\(message, _duration\)/.test(fn)) {
      add('toast-android', TOOLS, 'Android 分支被改动（应保持系统 Toast）')
    }
  }

  // ---- C. 存活信号由 Toast 组件上报 ----
  if (!host) {
    add('toast-host-signal', HOST, '缺少 toastHost 模块')
  } else {
    for (const name of ['markToastHostMounted', 'markToastHostUnmounted', 'isToastHostAlive']) {
      if (!new RegExp('export const ' + name).test(host)) {
        add('toast-host-signal', HOST, '缺少导出 ' + name)
      }
    }
  }
  if (!/markToastHostMounted\(\)/.test(toastJs)) {
    add('toast-host-signal', TOAST_JS, 'Toast 未在挂载时上报存活')
  }
  if (!/markToastHostUnmounted\(\)/.test(toastJs)) {
    add('toast-host-signal', TOAST_JS, 'Toast 未在卸载时清除存活标记')
  }

  // ---- D. 自计时隐藏 + 重置条件 ----
  if (/Navigation\.dismissOverlay/.test(toastJs)) {
    add('toast-single-window', TOAST_JS, 'Toast 组件自行 dismissOverlay 会销毁常驻窗口')
  }
  if (!/setVisible\(false\)/.test(toastJs) || !/setVisible\(true\)/.test(toastJs)) {
    add('toast-self-timer', TOAST_JS, '缺少自计时隐藏实现')
  }
  if (!/\[duration, message, tick\]/.test(toastJs)) {
    add('toast-tick', TOAST_JS, '计时 effect 依赖未包含 message 与 tick')
  }

  // ---- F. 浮层选项 ----
  if (!/interceptTouchOutside: false/.test(toastJs)) {
    add('toast-overlay-option', TOAST_JS, 'overlay.interceptTouchOutside 被改动')
  }
  if (!/componentBackgroundColor: 'transparent'/.test(toastJs)) {
    add('toast-overlay-option', TOAST_JS, 'layout.componentBackgroundColor 被改动')
  }

  return violations
}

// 基准取「未剥注释」的原文，由 checkAll 内部统一剥，
// 这样反向对照可以直接往原文里注入注释来验证不误报
const base = () => ({
  toastJs: exists(TOAST_JS) ? rawRead(TOAST_JS) : '',
  tools: exists(TOOLS) ? rawRead(TOOLS) : '',
  host: exists(HOST) ? rawRead(HOST) : '',
})

const violations = checkAll(base())

// ---------------------------------------------------------------------------
// 行为模型：正向断言
// ---------------------------------------------------------------------------
const models = [
  ['根视图（显示态与隐藏态）都 pointerEvents="none"，浮层不独占触摸',
    (() => {
      const src = read(TOAST_JS)
      const roots = rootViewTags(src)
      return roots.length >= 2 && roots.every((t) => /pointerEvents="none"/.test(t)) && src.includes(HIDDEN_ROOT)
    })()],
  ['toast 不再 dismissOverlay，改走 Navigation.updateProps 复用常驻浮层',
    !/dismissOverlay/.test(toastFnRegion(read(TOOLS))) && read(TOOLS).includes(UPDATE_PROPS)],
  ['复用前校验浮层存活，存活信号由 Toast 组件上报',
    read(TOOLS).includes(ALIVE_GUARD) &&
      /export const isToastHostAlive/.test(read(HOST)) &&
      /markToastHostMounted\(\)/.test(read(TOAST_JS)) &&
      /markToastHostUnmounted\(\)/.test(read(TOAST_JS))],
  ['Toast 自计时隐藏，且 tick / message 变化重置计时',
    !/Navigation\.dismissOverlay/.test(read(TOAST_JS)) &&
      /setVisible\(true\)/.test(read(TOAST_JS)) &&
      /\[duration, message, tick\]/.test(read(TOAST_JS)) &&
      read(TOOLS).includes(TICK)],
  ['Android 仍走系统 Toast（平台差异保持不变）',
    /ToastAndroid\.show\(message, _duration\)/.test(toastFnRegion(read(TOOLS)))],
  ['浮层选项保持透明背景 + 不拦截触摸',
    /interceptTouchOutside: false/.test(read(TOAST_JS)) &&
      /componentBackgroundColor: 'transparent'/.test(read(TOAST_JS))],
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

expectCaught('C1 去掉隐藏态根视图的 pointerEvents', 'toast-root-pointer', () => ({
  toastJs: read(TOAST_JS).replace(HIDDEN_ROOT, 'if (!visible) return <View style={styles.root} />'),
}))

expectCaught('C2 去掉显示态根视图的 pointerEvents', 'toast-root-pointer', () => ({
  toastJs: read(TOAST_JS).replace(SHOWN_ROOT, '<View style={rootStyle}>'),
}))

expectCaught('C3 改回「先 dismiss 再 show」的老写法', 'toast-single-window', () => ({
  tools: read(TOOLS).replace(
    '  currentToastId = null\n  showOverlay()',
    '  Navigation.dismissOverlay(currentToastId)\n  currentToastId = null\n  showOverlay()',
  ),
}))

expectCaught('C4 去掉 updateProps 复用', 'toast-reuse', () => ({
  tools: read(TOOLS).replace(UPDATE_PROPS, 'Navigation.zzzUpdateProps(currentToastId, props)'),
}))

expectCaught('C5 复用前不校验存活', 'toast-host-signal', () => ({
  tools: read(TOOLS).replace(ALIVE_GUARD, 'if (currentToastId)'),
}))

expectCaught('C6 去掉 tick 自增', 'toast-tick', () => ({
  tools: read(TOOLS).replace(TICK, 'tick: 0'),
}))

expectCaught('C7 让 Toast 组件自己 dismissOverlay', 'toast-single-window', () => ({
  toastJs: read(TOAST_JS).replace(
    '      setVisible(false)\n    }, duration)',
    '      setVisible(false)\n      Navigation.dismissOverlay(componentId)\n    }, duration)',
  ),
}))

expectCaught('C8 让浮层拦截外部触摸', 'toast-overlay-option', () => ({
  toastJs: read(TOAST_JS).replace('interceptTouchOutside: false', 'interceptTouchOutside: true'),
}))

expectCaught('C9 删掉 toastHost 存活模块', 'toast-host-signal', () => ({ host: '' }))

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

expectNotCaught('N2 注释里提到 dismissOverlay 与 pointerEvents 不误报', () => ({
  toastJs: rawRead(TOAST_JS).replace(
    'const Toast = (',
    '// 旧实现：每条提示 Navigation.dismissOverlay 旧窗口再 showOverlay 新窗口，根视图也没加 pointerEvents\nconst Toast = (',
  ),
  tools: rawRead(TOOLS).replace(
    '  const showOverlay = () => {',
    '  // 旧实现：Navigation.dismissOverlay(previousToastId)\n  const showOverlay = () => {',
  ),
}))

expectNotCaught('N3 toast 区域之外调用 dismissOverlay 不误报', () => ({
  tools: rawRead(TOOLS).replace(
    'export const openUrl',
    "Navigation.dismissOverlay('other-overlay')\nexport const openUrl",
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
  console.error('FAIL  Toast 非阻塞契约未通过：违例 ' + violations.length +
    ' 项、模型失败 ' + failedModels.length + ' 例、反例漏检 ' + missed.length +
    ' 例、误报 ' + falsePositives.length + ' 例')
  process.exit(1)
}
console.log('PASS  Toast 不阻塞界面：浮层根视图关闭触摸、窗口常驻只热更新、Android 分支不变' +
  '（模型 ' + models.length + ' 例 + 反例 ' + counterExamples.length + ' 例 + 反向对照 ' + negativeControls.length + ' 例）')
process.exit(0)
