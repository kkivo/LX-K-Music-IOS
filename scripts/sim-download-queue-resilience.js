/**
 * sim-download-queue-resilience.js
 *
 * 用户反馈回归契约（2026-12-03）：批量下载到某一首时整条队列卡死、且下载任务取消不掉；
 * 另外下载入口只有一次进入的机会，需要在「本地与下载」页提供常驻入口。
 *
 * 根因（三处，共同造成「卡死 + 取消无效」）：
 *   一、取链阶段无超时。自定义音源脚本或平台接口在网络异常时会永久挂起，而队列用
 *       `isProcessing` 做串行锁、只在 startDownload 的 finally 释放，取链挂住后锁再也不释放。
 *   二、取消路径反而被这把锁挡住。取链阶段任务还没拿到原生 jobId，`currentDownloadTask`
 *       是 null，removeTask 判定 isRunning=false 于是调 processQueue()，又被 isProcessing
 *       挡回 —— 用户怎么点取消都救不回来。
 *   三、原生「取消下载」可能不结算 Promise。RNFS 的 stopDownload 只在拿不到 resumeData 时
 *       调 errorCallback；拿到 resumeData 时走 resumableCallback，既不 resolve 也不 reject，
 *       于是 JS 侧永远等不到结果。另外服务端发完响应头就断流时，progress 也不再回调。
 *
 * 本契约守护的六条不变量：
 *   A. 每一处取链（Cookie / bilibili / 本地 / 在线标准）都必须被 withResolveTimeout 包裹。
 *   B. 传输阶段必须有看门狗：进度回调刷新活跃时间，且 finally 里清理定时器。
 *   C. 不得裸 await 原生下载 promise，必须带 watchdogFired / cancelled 轮询兜底。
 *   D. 取消后要能推进队列：removeTask 不得在下载途中把 isProcessing 置 false（会导致并行收尾），
 *      推进只能由 processQueue 的 finally 完成。
 *   E. 「本地与下载」页必须有进入下载管理页的常驻导航入口（本页只列已完成任务，
 *      进行中的任务在没有入口的情况下无处可看、也无法取消）。
 *
 * 注意：下载悬浮球的显示与点击逻辑**不在本契约的守护范围**内——它属于既有交互，
 * 本次只新增入口页面，不改动悬浮球行为。
 *
 * 【为什么所有判定都先剥注释】
 *   源码注释里会解释旧实现（「旧实现 point 一下就把自己隐藏」等历史原因），
 *   不剥注释就会把这些说明文字当成违规代码。反向对照 N2 专门守护这一点。
 *
 * 运行：node scripts/sim-download-queue-resilience.js
 * 退出码：全部通过 0，否则 1。
 */

/* eslint-disable no-template-curly-in-string -- 反例锚点必须与源码里的 ${...} 字面量逐字一致 */
/* eslint-disable no-regex-spaces -- 反例锚点依赖源码的多级缩进，必须按原样匹配 */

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
      i += 2
      out += '  '
      continue
    }
    // JSX 注释 {/* ... */}
    if (ch === '{' && next === '/' && src[i + 2] === '*') {
      i += 3
      out += '   '
      while (i < n && !(src[i] === '*' && src[i + 1] === '/' && src[i + 2] === '}')) {
        out += src[i] === '\n' ? '\n' : ' '
        i++
      }
      i += 3
      out += '   '
      continue
    }
    if (ch === '/' && (prevSig === '' || /[=(,:;[!&|?{}]/.test(prevSig))) {
      // regex 字面量：原样保留，避免把里面的 // 当注释
      out += ch
      i++
      while (i < n) {
        const c = src[i]
        if (c === '\\') {
          out += src[i] + src[i + 1]
          i += 2
          continue
        }
        if (c === '/') {
          out += c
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

const DOWNLOAD = 'src/core/download.ts'
const LOCAL = 'src/screens/Home/Views/LocalDownload/index.tsx'

/** 取 startDownload 的完整函数体（花括号配对，避免把后面的函数算进来） */
const fnRegion = (src, anchor) => {
  const start = src.indexOf(anchor)
  if (start < 0) return ''
  const open = src.indexOf('{', start)
  if (open < 0) return src.slice(start, start + 200)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  return src.slice(start, start + 200)
}

const startDownloadRegion = (src) => fnRegion(src, 'const startDownload = async(')
const removeTaskRegion = (src) => fnRegion(src, 'export const removeTask = (')
const processQueueRegion = (src) => fnRegion(src, 'const processQueue = async() =>')

const checkAll = ({ downloadRaw, localRaw }) => {
  const download = stripComments(downloadRaw ?? '')
  const local = stripComments(localRaw ?? '')
  const violations = []
  const add = (rule, where, detail) => violations.push({ rule, where, detail })

  const start = startDownloadRegion(download)
  if (!start) {
    add('download-url-timeout', DOWNLOAD, '找不到 startDownload 实现')
  }

  // ---- A. 每一处取链都被 withResolveTimeout 包裹 ----
  if (!/const URL_RESOLVE_TIMEOUT = \d/.test(download)) {
    add('download-url-timeout', DOWNLOAD, '缺少 URL_RESOLVE_TIMEOUT 常量')
  }
  if (!/const withResolveTimeout = async/.test(download)) {
    add('download-url-timeout', DOWNLOAD, '缺少 withResolveTimeout 工具')
  }
  if (start) {
    const wrapped = start.match(/await withResolveTimeout\(/g) ?? []
    if (wrapped.length < 4) {
      add('download-url-timeout', DOWNLOAD,
        '取链分支未全部套上超时（应 ≥4 处，实际 ' + wrapped.length + ' 处；Cookie / bilibili / 本地 / 在线标准各一处）')
    }
  }
  // 取链工具本身必须真的会 reject（而不是静默 resolve），否则队列照样推不动
  if (!/reject\(new Error\(`\$\{label\}超时/.test(download)) {
    add('download-url-timeout', DOWNLOAD, 'withResolveTimeout 超时后未 reject，调用方拿不到失败信号')
  }
  if (!/promise\.catch\(\(\) => \{\}\)/.test(download)) {
    add('download-url-timeout', DOWNLOAD, '缺少 promise.catch 兜底，超时后迟到的 reject 会变成 unhandled rejection 打红屏')
  }

  // ---- B. 传输看门狗 ----
  if (!/const TRANSFER_IDLE_TIMEOUT = \d/.test(download)) {
    add('download-transfer-watchdog', DOWNLOAD, '缺少 TRANSFER_IDLE_TIMEOUT 常量')
  }
  if (start) {
    if (!/setInterval\(/.test(start)) {
      add('download-transfer-watchdog', DOWNLOAD, 'startDownload 内没有看门狗定时器')
    }
    if (!/if \(cancelled\(\)\) return[\s\S]{0,300}?lastActivityAt = Date\.now\(\)/.test(start)) {
      add('download-transfer-watchdog', DOWNLOAD, '进度回调未刷新活跃时间，停流无法被检测到')
    }
    if (!/clearInterval\(watchdog\)/.test(start)) {
      add('download-transfer-watchdog', DOWNLOAD, '定时器未在收尾处清理（任务结束后仍会误停下一个任务）')
    }
    if (!/stopDownload\(currentDownloadTask\.jobId\)/.test(start)) {
      add('download-transfer-watchdog', DOWNLOAD, '看门狗判定停滞时未调用 stopDownload 中止原生下载')
    }
  }

  // ---- C. 不得裸 await 原生下载 promise ----
  if (start) {
    if (/const result = await downloadTask\.promise/.test(start)) {
      add('download-native-promise', DOWNLOAD,
        '仍裸 await 原生下载 promise：原生取消时可能永不结算，整个队列会卡死')
    }
    if (!/watchdogFired/.test(start) || !/cancelled\(\)/.test(start)) {
      add('download-native-promise', DOWNLOAD, '等待原生下载时缺少 watchdogFired / cancelled 轮询兜底')
    }
  }

  // ---- D. 取消后队列能推进 ----
  const removeTask = removeTaskRegion(download)
  if (!removeTask) {
    add('download-queue-progress', DOWNLOAD, '找不到 removeTask 实现')
  } else if (/isProcessing = false/.test(removeTask)) {
    add('download-queue-progress', DOWNLOAD,
      'removeTask 直接改了 isProcessing：会让下一个任务与仍在收尾的上一个并行')
  }
  const processQueue = processQueueRegion(download)
  if (!processQueue) {
    add('download-queue-progress', DOWNLOAD, '找不到 processQueue 实现')
  } else if (!/finally \{[\s\S]*isProcessing = false[\s\S]*processQueue\(\)/.test(processQueue)) {
    add('download-queue-progress', DOWNLOAD, 'processQueue 的 finally 未释放串行锁并继续推进队列')
  }

  // ---- F. 本地与下载页的常驻入口 ----
  if (!local) {
    add('download-page-entry', LOCAL, '缺少本地与下载页')
  } else {
    if (!/pushDownloadManagerScreen/.test(local)) {
      add('download-page-entry', LOCAL, '本地与下载页缺少进入下载管理页的导航入口')
    }
    if (!/activeTaskCount/.test(local)) {
      add('download-page-entry', LOCAL, '入口按钮未展示未完成任务数量')
    }
    if (!/status === 'downloading'/.test(local) || !/status === 'waiting'/.test(local)) {
      add('download-page-entry', LOCAL, '未完成任务判定未包含 downloading / waiting')
    }
  }

  return violations
}

// 基准取「未剥注释」的原文，由 checkAll 内部统一剥，
// 这样反向对照可以直接往原文里注入注释来验证不误报
const base = () => ({
  downloadRaw: exists(DOWNLOAD) ? rawRead(DOWNLOAD) : '',
  localRaw: exists(LOCAL) ? rawRead(LOCAL) : '',
})

const violations = checkAll(base())

// ---------------------------------------------------------------------------
// 行为模型：正向断言
// ---------------------------------------------------------------------------
const models = [
  ['四处取链（Cookie / bilibili / 本地 / 在线标准）都套上了 45s 超时',
    (() => {
      const src = read(DOWNLOAD)
      const start = startDownloadRegion(src)
      return /const URL_RESOLVE_TIMEOUT = 45_000/.test(src) &&
        (start.match(/await withResolveTimeout\(/g) ?? []).length >= 4
    })()],
  ['超时工具真的会 reject，且对迟到 reject 做了兜底',
    /reject\(new Error\(`\$\{label\}超时/.test(read(DOWNLOAD)) &&
      /promise\.catch\(\(\) => \{\}\)/.test(read(DOWNLOAD))],
  ['传输看门狗：进度刷新活跃时间 + 停滞主动 stopDownload + finally 清理定时器',
    (() => {
      const start = startDownloadRegion(read(DOWNLOAD))
      return /if \(cancelled\(\)\) return[\s\S]{0,300}?lastActivityAt = Date\.now\(\)/.test(start) &&
        /stopDownload\(currentDownloadTask\.jobId\)/.test(start) &&
        /clearInterval\(watchdog\)/.test(start) &&
        /TRANSFER_IDLE_TIMEOUT/.test(read(DOWNLOAD))
    })()],
  ['不再裸 await 原生 promise，改为带轮询兜底的等待',
    !/const result = await downloadTask\.promise/.test(startDownloadRegion(read(DOWNLOAD))) &&
      /watchdogFired/.test(startDownloadRegion(read(DOWNLOAD)))],
  ['队列推进只由 processQueue 的 finally 负责，removeTask 不抢锁',
    !/isProcessing = false/.test(removeTaskRegion(read(DOWNLOAD))) &&
      /finally \{[\s\S]*isProcessing = false[\s\S]*processQueue\(\)/.test(processQueueRegion(read(DOWNLOAD)))],
  ['本地与下载页有「下载任务 N」入口按钮',
    /pushDownloadManagerScreen/.test(read(LOCAL)) && /activeTaskCount/.test(read(LOCAL))],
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

expectCaught('C1 让取链回到无超时的裸 await', 'download-url-timeout', () => ({
  downloadRaw: rawRead(DOWNLOAD).replace(/await withResolveTimeout\(/g, 'await Promise.resolve('),
}))

expectCaught('C2 去掉超时后迟到 reject 的 catch 兜底', 'download-url-timeout', () => ({
  downloadRaw: rawRead(DOWNLOAD).replace(': Promise<T> => {\n  promise.catch(() => {})', ': Promise<T> => {'),
}))

expectCaught('C3 让超时静默 resolve（队列推不动）', 'download-url-timeout', () => ({
  downloadRaw: rawRead(DOWNLOAD).replace(
    'finish(() => { reject(new Error(`' + '${label}超时（${URL_RESOLVE_TIMEOUT / 1000}s 无响应）' + '`)) })',
    'finish(() => { resolve(undefined as unknown as T) })',
  ),
}))

expectCaught('C4 进度回调不再刷新活跃时间', 'download-transfer-watchdog', () => ({
  downloadRaw: rawRead(DOWNLOAD).replace('        if (cancelled()) return\n        // 有字节进来就刷新看门狗\n        lastActivityAt = Date.now()\n', ''),
}))

expectCaught('C5 收尾时不清理看门狗', 'download-transfer-watchdog', () => ({
  downloadRaw: rawRead(DOWNLOAD).replace('    if (watchdog) clearInterval(watchdog)\n', ''),
}))

expectCaught('C6 改回裸 await 原生下载 promise', 'download-native-promise', () => ({
  downloadRaw: rawRead(DOWNLOAD).replace(
    /    const result = await new Promise<any>\(\(resolve, reject\) => \{[\s\S]*?\n    \}\)\n/.exec(rawRead(DOWNLOAD))?.[0] ?? '',
    '    const result = await downloadTask.promise\n',
  ),
}))

expectCaught('C7 让 removeTask 自己抢串行锁', 'download-queue-progress', () => ({
  downloadRaw: rawRead(DOWNLOAD).replace(
    '  if (!isRunning) processQueue()',
    '  isProcessing = false\n  if (!isRunning) processQueue()',
  ),
}))

expectCaught('C8 删掉本地与下载页的入口按钮', 'download-page-entry', () => ({
  localRaw: rawRead(LOCAL).replace(/navigations\.pushDownloadManagerScreen\([^)]*\)/g, 'void 0'),
}))

expectCaught('C9 入口按钮不再显示未完成数量', 'download-page-entry', () => ({
  localRaw: rawRead(LOCAL).replace(/activeTaskCount/g, 'zeroTaskCount'),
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

expectNotCaught('N2 注释里解释旧写法不误报', () => ({
  downloadRaw: rawRead(DOWNLOAD).replace(
    'const URL_RESOLVE_TIMEOUT = 45_000',
    '// 旧实现：const result = await downloadTask.promise（裸 await，原生取消时不结算）\n// 旧实现：isProcessing = false 写在 removeTask 里\nconst URL_RESOLVE_TIMEOUT = 45_000',
  ),
}))

expectNotCaught('N3 下载悬浮球与本地页之外提到 pushDownloadManagerScreen 不误报', () => ({
  localRaw: rawRead(LOCAL).replace(
    'const AUDIO_EXTS',
    '// 说明：入口按钮调用 navigations.pushDownloadManagerScreen\nexport const _doc = \'pushDownloadManagerScreen\'\nconst AUDIO_EXTS',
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
  console.error('FAIL  下载队列韧性契约未通过：违例 ' + violations.length +
    ' 项、模型失败 ' + failedModels.length + ' 例、反例漏检 ' + missed.length +
    ' 例、误报 ' + falsePositives.length + ' 例')
  process.exit(1)
}
console.log('PASS  下载队列韧性：取链超时、传输看门狗、取消可推进、入口常驻' +
  '（模型 ' + models.length + ' 例 + 反例 ' + counterExamples.length + ' 例 + 反向对照 ' + negativeControls.length + ' 例）')
process.exit(0)
