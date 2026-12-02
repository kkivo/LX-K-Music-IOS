/**
 * sim-announcement-removed-and-download-chain.js
 *
 * 两个用户反馈的回归契约（2026-12-03）。
 *
 * 一、「欢迎使用 / 加入 QQ 群」公告弹窗已整体删除。
 *   该弹窗是签署许可协议之后弹出的原生 overlay，链路为
 *   PactModal → core/announcement.checkAnnouncement → navigation.showAnnouncementModal
 *   → AnnouncementModal overlay。整条链路连同 store/announcement、utils/announcement、
 *   local_announcement_id 存储键全部移除。本契约守护「不许复活」：
 *   - 相关文件/目录不得存在（防「只删引用、留死文件」）；
 *   - 源码里不得再出现公告链路标识与存储键；
 *   - 例外：src/components/home/AnnouncementCard.tsx 是首页卡片组件，与弹窗无关，
 *     且全仓无引用（既有死代码），不在本次删除范围。
 *
 * 二、一键下载必须与单曲下载走完全相同的取链链路。
 *   历史 bug：batchDownload 给网易云歌曲注入 isForceCookie=true，startDownload 对应分支
 *   直接 wySdk.cookie.getMusicUrl 取链 —— 没有自定义音源回退、没有音质降级、没有缓存重取。
 *   接口回「VIP 歌曲或无版权，无法通过 Cookie 获取」时整首失败，而同一首歌单曲下载
 *   （走标准 resolveMusicUrl）却能成功。
 *   守护：batchDownload 的 addTask 第三参必须是字面量 false；不得再出现
 *   「wy 源 + 有 cookie」按源注入；isForceCookie 兼容分支失败后必须记录原因并回退到
 *   getMusicUrlWithQuality，不得 toast + removeTask 直接收工。
 *
 * 三、网易云 Cookie 登录态体检。
 *   用户给的 Cookie 缺 MUSIC_U（网易云唯一登录凭证），属于匿名会话：歌单能读、
 *   部分歌能放，但 VIP 歌曲必然 code:-110。这不是 App 的 VIP 判断 bug，
 *   但旧版本毫无提示，用户只会在下载时看到一句「VIP 歌曲或无版权」。
 *   守护 src/utils/wyCookie.ts 的 MUSIC_U 检查存在，且 Cookie 设置页保存时调用它。
 *
 * 【为什么所有判定都先剥注释】
 *   本文件修复后的源码里，注释会解释「以前写的是
 *   addTask(musicInfo, quality, musicInfo.source === 'wy' && !!cookie, true)」
 *   以及「AnnouncementModal 已移除」。不剥注释就会把说明文字当成违规代码 ——
 *   第一版脚本正是因此产生了 4 个误报。注释里出现这些字样属于正常文档行为，
 *   用户不可见也不可执行，必须跳过（反例 N1/N2 守护这一点）。
 *
 * 运行：node scripts/sim-announcement-removed-and-download-chain.js
 * 退出码：全部通过 0，否则 1。
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const abs = (rel) => path.join(ROOT, rel)
const exists = (rel) => fs.existsSync(abs(rel))

/**
 * 剥掉 // 行注释、块注释、JSX {/* *\/} 注释，保留字符串/模板串/regex 字面量原样。
 * 注释内容替换为空格并保留换行，避免把两行粘成一行而产生假的相邻匹配。
 */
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

const DOWNLOAD = 'src/core/download.ts'
const WY_COOKIE = 'src/utils/wyCookie.ts'
const WY_COOKIE_UI = 'src/screens/Home/Views/Setting/settings/Basic/WyCookie.tsx'
const PACT = 'src/navigation/components/PactModal.tsx'

/** 公告弹窗遗留标识：源码（剥注释后）里出现即视为复活 */
const ANNOUNCEMENT_TOKENS = [
  'AnnouncementModal',
  'checkAnnouncement',
  'showAnnouncementModal',
  'getAnnouncementInfo',
  'dismissAnnouncement',
  'announcementUpdated',
  'local_announcement_id',
  'localAnnouncementId',
]

/** 首页卡片组件与弹窗无关，不在本契约守护范围 */
const ALLOWED = ['src/components/home/AnnouncementCard.tsx']

/** 必须已删除的公告链路文件 */
const DELETED_FILES = [
  'src/core/announcement.ts',
  'src/utils/announcement.js',
  'src/navigation/components/AnnouncementModal.tsx',
  'src/store/announcement',
]

const walk = (dir, out = []) => {
  if (!exists(dir)) return out
  for (const name of fs.readdirSync(abs(dir))) {
    if (name === 'node_modules' || name === '.git') continue
    const rel = dir + '/' + name
    if (fs.statSync(abs(rel)).isDirectory()) walk(rel, out)
    else if (/\.(ts|tsx|js|jsx)$/.test(name)) out.push(rel)
  }
  return out
}

/** 取 batchDownload 函数体（剥注释后），从函数名到下一个顶层 export 之前 */
const batchRegion = (download) => {
  const start = download.indexOf('export const batchDownload')
  if (start < 0) return ''
  const rest = download.slice(start + 'export const batchDownload'.length)
  const end = rest.indexOf('\nexport ')
  return end > -1 ? rest.slice(0, end) : rest
}

/** 取 isForceCookie 兼容分支的正文（到 if (!url) 之前） */
const forceCookieRegion = (download) => {
  const start = download.indexOf("if (task.isForceCookie && task.musicInfo.source === 'wy')")
  if (start < 0) return ''
  const end = download.indexOf('if (!url)', start)
  return end > -1 ? download.slice(start, end) : download.slice(start, start + 1600)
}

const checkAll = ({ files, srcOf, download, wyCookie, wyCookieUi, pact }) => {
  const violations = []
  const add = (rule, where, detail) => violations.push({ rule, where, detail })

  // ---- 一、公告弹窗 ----
  for (const rel of DELETED_FILES) {
    if (exists(rel)) add('announcement-file', rel, '公告链路文件仍然存在（用户要求删除该弹窗）')
  }
  for (const rel of files) {
    if (ALLOWED.includes(rel)) continue
    const src = srcOf(rel)
    for (const token of ANNOUNCEMENT_TOKENS) {
      if (src.includes(token)) add('announcement-token', rel, '仍引用已删除的公告标识「' + token + '」')
    }
  }
  if (pact.includes('checkAnnouncement')) {
    add('announcement-pact', PACT, '许可协议弹窗仍在调度公告检查')
  }

  // ---- 二、下载链路口径一致 ----
  const region = batchRegion(download)
  if (!region) {
    add('download-batch', DOWNLOAD, '找不到 batchDownload 实现')
  } else {
    if (!/addTask\(\s*musicInfo\s*,\s*quality\s*,\s*false\s*,\s*true\s*\)/.test(region)) {
      add('download-batch', DOWNLOAD, 'batchDownload 的 addTask 不是 addTask(musicInfo, quality, false, true)')
    }
    const thirdArg = region.match(/addTask\(\s*musicInfo\s*,\s*quality\s*,\s*([^,()]+?)\s*,\s*true\s*\)/)
    if (thirdArg && thirdArg[1].trim() !== 'false') {
      add('download-batch', DOWNLOAD, 'batchDownload 仍给任务注入非 false 的 isForceCookie（会绕过标准取链链路）：' + thirdArg[1].trim())
    }
    if (/source\s*===\s*'wy'\s*&&\s*!!\s*cookie/.test(region)) {
      add('download-batch', DOWNLOAD, 'batchDownload 仍按「wy 源 + 有 cookie」注入强制 Cookie 分支')
    }
  }
  if (!download.includes('getMusicUrlWithQuality')) {
    add('download-chain', DOWNLOAD, 'startDownload 未使用标准取链链路 getMusicUrlWithQuality')
  }

  const force = forceCookieRegion(download)
  if (force) {
    if (!/cookieFailureReason/.test(force)) {
      add('download-fallback', DOWNLOAD, 'Cookie 专用分支失败后没有记录原因并回退到标准链路')
    }
    if (/toast\([^)]*\)[\s\S]{0,200}?removeTask\(task\.id\)[\s\S]{0,40}?return/.test(force)) {
      add('download-fallback', DOWNLOAD, 'Cookie 专用分支失败后仍 toast + removeTask 直接收工，没有回退')
    }
  }

  // ---- 三、Cookie 登录态体检 ----
  if (!wyCookie) {
    add('wy-cookie-file', WY_COOKIE, '缺少 Cookie 登录态体检工具')
  } else {
    if (!wyCookie.includes('MUSIC_U')) {
      add('wy-cookie-login', WY_COOKIE, '体检逻辑没有检查 MUSIC_U（网易云唯一登录凭证）')
    }
    if (!/export const checkWyCookie/.test(wyCookie)) {
      add('wy-cookie-api', WY_COOKIE, '缺少 checkWyCookie 导出')
    }
  }
  if (!wyCookieUi.includes('checkWyCookie')) {
    add('wy-cookie-ui', WY_COOKIE_UI, 'Cookie 设置页保存时没有调用登录态体检')
  }

  return violations
}

const files = walk('src')
const diskCache = new Map()
const srcOf = (rel) => {
  if (!diskCache.has(rel)) diskCache.set(rel, read(rel))
  return diskCache.get(rel)
}

const base = () => ({
  files,
  srcOf,
  download: read(DOWNLOAD),
  wyCookie: exists(WY_COOKIE) ? read(WY_COOKIE) : '',
  wyCookieUi: read(WY_COOKIE_UI),
  pact: read(PACT),
})

const violations = checkAll(base())

// ---------------------------------------------------------------------------
// 行为模型：正向断言
// ---------------------------------------------------------------------------
const models = [
  ['公告弹窗链路文件已全部删除（3 文件 + 1 目录）',
    DELETED_FILES.every((rel) => !exists(rel))],
  ['剥注释后源码里不再出现公告链路标识（首页 AnnouncementCard 除外）',
    (() => {
      for (const rel of files) {
        if (ALLOWED.includes(rel)) continue
        const src = srcOf(rel)
        for (const token of ANNOUNCEMENT_TOKENS) if (src.includes(token)) return false
      }
      return true
    })()],
  ['一键下载的 addTask 不再注入 isForceCookie',
    /addTask\(\s*musicInfo\s*,\s*quality\s*,\s*false\s*,\s*true\s*\)/.test(batchRegion(read(DOWNLOAD)))],
  ['Cookie 兼容分支失败后回退到标准链路（记录失败原因）',
    /cookieFailureReason/.test(forceCookieRegion(read(DOWNLOAD)))],
  ['存在 MUSIC_U 登录态体检且 Cookie 页已接入',
    exists(WY_COOKIE) &&
      read(WY_COOKIE).includes('MUSIC_U') &&
      /export const checkWyCookie/.test(read(WY_COOKIE)) &&
      read(WY_COOKIE_UI).includes('checkWyCookie')],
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

expectCaught('C1 让一键下载重新注入 isForceCookie', 'download-batch', () => ({
  download: read(DOWNLOAD).replace(
    /addTask\(\s*musicInfo\s*,\s*quality\s*,\s*false\s*,\s*true\s*\)/,
    "addTask(musicInfo, quality, musicInfo.source === 'wy' && !!cookie, true)",
  ),
}))

expectCaught('C2 让 Cookie 分支失败后直接放弃（不回退）', 'download-fallback', () => ({
  download: read(DOWNLOAD).replace(
    'cookieFailureReason = error',
    "toast('下载失败', 'short')\n      removeTask(task.id)\n      return\n      cookieFailureReason = error",
  ),
}))

expectCaught('C3 把公告检查调用加回许可协议弹窗', 'announcement-pact', () => ({
  pact: read(PACT) + '\ncheckAnnouncement()\n',
}))

expectCaught('C4 某个文件重新引用 AnnouncementModal', 'announcement-token', () => ({
  srcOf: (rel) => (rel === 'src/navigation/registerScreens.tsx'
    ? srcOf(rel) + "\nimport AnnouncementModal from './components/AnnouncementModal'\n"
    : srcOf(rel)),
}))

expectCaught('C5 删掉 MUSIC_U 检查（体检形同虚设）', 'wy-cookie-login', () => ({
  wyCookie: read(WY_COOKIE).replace(/MUSIC_U/g, 'MUSIC_X'),
}))

expectCaught('C6 让 Cookie 设置页不再调用体检', 'wy-cookie-ui', () => ({
  wyCookieUi: read(WY_COOKIE_UI).replace(/checkWyCookie/g, 'zzzDisabled'),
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

expectNotCaught('N1 真实源码：注释里提到旧写法 AnnouncementModal / 旧 addTask 不误报', () => ({}))

expectNotCaught('N2 注释里新增一行旧 addTask 写法不误报', () => ({
  download: read(DOWNLOAD).replace(
    'export const batchDownload',
    "// 旧实现：addTask(musicInfo, quality, musicInfo.source === 'wy' && !!cookie, true)\nexport const batchDownload",
  ),
}))

expectNotCaught('N3 首页 AnnouncementCard 组件不参与公告弹窗判定', () => ({
  files: files.concat(['src/components/home/AnnouncementCard.tsx']),
  srcOf: (rel) => (rel === 'src/components/home/AnnouncementCard.tsx'
    ? 'export default function AnnouncementCard() {}'
    : srcOf(rel)),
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
  console.error('FAIL  公告弹窗删除 / 一键下载链路一致 / Cookie 登录态体检契约未通过：违例 ' +
    violations.length + ' 项、模型失败 ' + failedModels.length + ' 例、反例漏检 ' +
    missed.length + ' 例、误报 ' + falsePositives.length + ' 例')
  process.exit(1)
}
console.log('PASS  公告弹窗已删除、一键下载与单曲下载共用取链链路、网易云 Cookie 保存时校验 MUSIC_U' +
  '（模型 ' + models.length + ' 例 + 反例 ' + counterExamples.length + ' 例 + 反向对照 ' + negativeControls.length + ' 例）')
process.exit(0)
