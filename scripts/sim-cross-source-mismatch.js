/**
 * sim-cross-source-mismatch.js
 *
 * 用户反馈回归契约（2026-12-03）：「本来是首日语歌，下载下来的音频是英文歌」。
 *
 * 取证结论（真机数据实测）：
 *   歌曲《Keep on keeping on》（瑞葵(mizuki)、SawanoHiroyuki[nZk]，专辑 A/Z|aLIEz）
 *   在网易云已下架，取链必然失败并触发换源；换源时的模糊匹配在候选里没有「合适」的条目时
 *   直接返回搜索结果的第一条 —— 而该平台根本没有这首日文原曲，第一条是 Curtis Mayfield /
 *   Seasick Steve 等人的英文同名歌。更严重的是换源拿到的地址不看身份就被写进原曲的
 *   缓存键 music_url(wy_29307043_320k)（缓存无 TTL），于是之后每次播放和下载都命中那首
 *   错歌（实测手机上的文件就是咪咕的 Seasick Steve 版），但文件名仍按原曲生成。
 *
 * 本契约守护的五条不变量：
 *   A. findMusic 不得再存在「返回第一个结果作为近似值」的兜底。
 *   B. 歌名不完全相等的候选（优先级 4 / 5）必须再用歌手或时长交叉验证；
 *      交叉验证函数必须同时参考歌手与时长，不能只看其一。
 *   C. 换源结果不得无条件写进原曲缓存：必须先用 source + id 判断是不是同一首歌。
 *   D. 必须有一次性的历史缓存清理，并在启动流程里真正被调用
 *      （已经落盘的坏缓存不会自己消失，不清就等于没修）。
 *   E. 清理必须走 getAllKeys + musicUrl 前缀 + removeDataMultiple，且用一次性版本标记
 *      避免每次启动都全量删除。
 *
 * 【为什么所有判定都先剥注释】
 *   源码注释里会解释旧实现（「以前这里还有优先级6：返回第一个结果作为近似值」），
 *   不剥注释就会把说明文字当成违规代码。反向对照 N2 专门守护这一点。
 *
 * 运行：node scripts/sim-cross-source-mismatch.js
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

const SDK = 'src/utils/musicSdk/index.js'
const ONLINE = 'src/core/music/online.ts'
const DATA = 'src/utils/data.ts'
const DATA_INIT = 'src/core/init/dataInit.ts'
const CONSTANT = 'src/config/constant.ts'

/** 取以 anchor 起始、花括号配对截断的函数体 */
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

/**
 * 取箭头函数体。
 * 注意：不能直接对 anchor 之后第一个 { 做配对 —— 像 resolveMusicUrl 的签名里就有
 * `Promise<{ url: string, quality: LX.Quality }>` 这样的类型字面量，会把配对提前截断，
 * 导致整段函数体被判为空、规则全部误报。这里先找 `=> {` 再从那里配对。
 */
const arrowBodyRegion = (src, anchor) => {
  const start = src.indexOf(anchor)
  if (start < 0) return ''
  // 先跳到参数列表结束（括号配对），再从那之后找 箭头 + 函数体左花括号。
  // 不能直接找第一个 '{'：签名里既有 `onToggleSource = () => {}` 这样的默认参数，
  // 也有 `Promise<{ url: string, quality: LX.Quality }>` 这样的类型字面量，都会把配对提前截断。
  const parenOpen = src.indexOf('(', start)
  if (parenOpen < 0) return src.slice(start, start + 200)
  let parenDepth = 0
  let i = parenOpen
  for (; i < src.length; i++) {
    if (src[i] === '(') parenDepth++
    else if (src[i] === ')') {
      parenDepth--
      if (parenDepth === 0) { i++; break }
    }
  }
  const arrow = src.indexOf('=>', i)
  if (arrow < 0) return src.slice(start, start + 200)
  const open = src.indexOf('{', arrow)
  if (open < 0) return src.slice(start, start + 200)
  let depth = 0
  for (let j = open; j < src.length; j++) {
    const ch = src[j]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(start, j + 1)
    }
  }
  return src.slice(start, start + 200)
}

const findMusicRegion = (src) => arrowBodyRegion(src, 'export const findMusic = async(')
const resolveRegion = (src) => arrowBodyRegion(src, 'export const resolveMusicUrl = async(')

/** 语义模型：按契约要求复算「交叉验证」判定，用来锁住规则语义而不是字面量 */
const makeGuard = () => {
  const filterStr = (str) => String(str || '').replace(/[\s'.,，&"、()（）`~<>|/\][!!-]/g, '').toLowerCase()
  const toIntv = (interval) => {
    if (!interval) return 0
    const arr = String(interval).split(':')
    let intv = 0
    let unit = 1
    while (arr.length) {
      intv += parseInt(arr.pop(), 10) * unit
      unit *= 60
    }
    return intv
  }
  const splitSingers = (singer) => String(singer || '')
    .split(/[、&;；/|,，]/)
    .map(item => filterStr(item))
    .filter(item => item.length >= 2)
  return {
    /**
     * 按契约复算 isTrustworthy：
     *   歌手有交集 → 可信；两侧都缺歌手信息时才允许用时长相符兜底。
     * 注意这里刻意不把「仅时长相同」当作可信依据 —— Seasick Steve 那首英文同名曲
     * 时长同样是 03:53，只看时长会原样重现线上 bug。
     */
    isTrustworthy: (own, candidate) => {
      const fSingerTokens = splitSingers(own.singer)
      const fSinger = filterStr(own.singer)
      const fInterval = toIntv(own.interval)
      const tokens = splitSingers(candidate.singer)
      const sameSinger = fSinger && filterStr(candidate.singer) &&
        (filterStr(candidate.singer) === fSinger ||
          filterStr(candidate.singer).includes(fSinger) ||
          fSinger.includes(filterStr(candidate.singer)))
      const hasCommon = tokens.length > 0 && fSingerTokens.length > 0 &&
        tokens.some(token => fSingerTokens.some(other =>
          other === token || other.includes(token) || token.includes(other)))
      if (hasCommon || sameSinger) return true
      const sideMissingSinger = !fSingerTokens.length || !tokens.length
      const intv = toIntv(candidate.interval)
      return Boolean(sideMissingSinger && fInterval && intv && Math.abs(fInterval - intv) < 5)
    },
  }
}

const checkAll = ({ sdkRaw, onlineRaw, dataRaw, dataInitRaw, constantRaw }) => {
  const sdk = stripComments(sdkRaw ?? '')
  const online = stripComments(onlineRaw ?? '')
  const data = stripComments(dataRaw ?? '')
  const dataInit = stripComments(dataInitRaw ?? '')
  const constant = stripComments(constantRaw ?? '')
  const violations = []
  const add = (rule, where, detail) => violations.push({ rule, where, detail })

  const find = findMusicRegion(sdk)
  if (!find) add('match-no-fallback', SDK, '找不到 findMusic 实现')

  // ---- A. 不得再有「返回第一个结果作为近似值」 ----
  if (find) {
    if (/firstValidItem/.test(find) || /source\.list\.find\(/.test(find)) {
      add('match-no-fallback', SDK, '仍保留「取搜索第一条凑数」的兜底，同名不同曲会被当成原曲')
    }
    if (/近似值/.test(find)) {
      add('match-no-fallback', SDK, '仍存在「近似值」分支')
    }
  }

  // ---- B. 歌名不完全相等的候选必须交叉验证 ----
  if (find) {
    if (!/const isTrustworthy = \(item\) =>/.test(find)) {
      add('match-cross-check', SDK, '缺少 isTrustworthy 交叉验证函数')
    }
    if (!/const isSameSinger = \(singer\) =>/.test(find)) {
      add('match-cross-check', SDK, 'isTrustworthy 未参考歌手')
    }
    if (!/const isNearInterval = \(intv\) =>/.test(find)) {
      add('match-cross-check', SDK, 'isTrustworthy 未参考时长')
    }
    if (!/const hasCommonSinger = \(singer\) =>/.test(find)) {
      add('match-cross-check', SDK, '缺少歌手交集判定 hasCommonSinger')
    }
    if (!/const isTrustworthy = \(item\) => \{/.test(find) ||
        !/if \(hasCommonSinger\(item\.singer\) \|\| isSameSinger\(item\.fSinger\)\) return true/.test(find)) {
      add('match-cross-check', SDK, 'isTrustworthy 必须优先按歌手交集判定')
    }
    if (!/sideMissingSinger && isNearInterval\(item\.fInterval\)/.test(find)) {
      add('match-cross-check', SDK, '时长只允许在「一侧没有歌手信息」时兜底')
    }
    const guards = find.match(/isTrustworthy\(item\)/g) ?? []
    if (guards.length < 2) {
      add('match-cross-check', SDK,
        '优先级 4（歌名相等）与优先级 5（歌名包含）都必须交叉验证，实际只用了 ' + guards.length + ' 处')
    }
  }

  // ---- C. 换源结果不得无条件写原曲缓存 ----
  const resolve = resolveRegion(online)
  if (!resolve) add('cache-no-cross-write', ONLINE, '找不到 resolveMusicUrl 实现')
  else {
    if (!/const isSameSong = targetMusicInfo\.source === currentMusicInfo\.source/.test(resolve)) {
      add('cache-no-cross-write', ONLINE, '换源后未判断是否为同一首歌就直接写原曲缓存')
    }
    if (!/targetMusicInfo\.id === currentMusicInfo\.id/.test(resolve)) {
      add('cache-no-cross-write', ONLINE, '同曲判定未比较 id')
    }
    if (/if \(targetMusicInfo\.id != currentMusicInfo\.id && !isFromCache\)/.test(resolve)) {
      add('cache-no-cross-write', ONLINE, '仍存在按「id 不同即写入」的跨曲缓存写入')
    }
  }

  // ---- D. 一次性清理存在且被调用 ----
  if (!/export const cleanPollutedMusicUrlCache = async/.test(data)) {
    add('cache-purge-missing', DATA, '缺少 cleanPollutedMusicUrlCache 一次性清理')
  }
  // 必须真的调用一次。只 import 名字不算 —— 那样清理永远不会执行，
  // 已落盘的坏缓存会一直留在设备上，表现为「修了但还是那首错歌」。
  if (!/cleanPollutedMusicUrlCache\(\)/.test(dataInit)) {
    add('cache-purge-missing', DATA_INIT, '启动流程未调用缓存清理，已落盘的坏缓存不会消失')
  }

  // ---- E. 清理实现方式 ----
  if (data) {
    const purge = fnRegion(data, 'export const cleanPollutedMusicUrlCache = async')
    if (purge) {
      if (!/getAllKeys\(\)/.test(purge)) add('cache-purge-shape', DATA, '清理未枚举存储键')
      if (!/startsWith\(storageDataPrefix\.musicUrl\)/.test(purge)) {
        add('cache-purge-shape', DATA, '清理未限定 musicUrl 前缀（会误删歌单等无关数据）')
      }
      if (!/removeDataMultiple\(keys\)/.test(purge)) add('cache-purge-shape', DATA, '清理未真正删除')
      if (!/MUSIC_URL_PURGE_VERSION/.test(purge)) {
        add('cache-purge-shape', DATA, '缺少一次性版本标记，每次启动都会全量删缓存')
      }
      if (!/if \(\(await getData<number>\(musicUrlPurgeVersionKey\)\) === MUSIC_URL_PURGE_VERSION\) return/.test(purge)) {
        add('cache-purge-shape', DATA, '缺少「已清理过就直接返回」的守卫，每次启动都会重复全量删除')
      }
      if (!/saveData\(musicUrlPurgeVersionKey, MUSIC_URL_PURGE_VERSION\)/.test(purge)) {
        add('cache-purge-shape', DATA, '清理后未写入版本标记，下次启动会再删一次')
      }
    }
  }
  if (!/musicUrlPurgeVersion: '@music_url_purge_version'/.test(constant)) {
    add('cache-purge-shape', CONSTANT, '缺少 musicUrlPurgeVersion 存储键定义')
  }

  return violations
}

const base = () => ({
  sdkRaw: exists(SDK) ? rawRead(SDK) : '',
  onlineRaw: exists(ONLINE) ? rawRead(ONLINE) : '',
  dataRaw: exists(DATA) ? rawRead(DATA) : '',
  dataInitRaw: exists(DATA_INIT) ? rawRead(DATA_INIT) : '',
  constantRaw: exists(CONSTANT) ? rawRead(CONSTANT) : '',
})

const violations = checkAll(base())

// ---------------------------------------------------------------------------
// 行为模型：正向断言
// ---------------------------------------------------------------------------
const models = [
  ['findMusic 不再有「取搜索第一条凑数」的兜底',
    !/firstValidItem/.test(findMusicRegion(read(SDK))) &&
      !/近似值/.test(findMusicRegion(read(SDK)))],

  ['歌名相等（优先级4）与歌名包含（优先级5）都要交叉验证',
    (() => {
      const find = findMusicRegion(read(SDK))
      return (find.match(/isTrustworthy\(item\)/g) ?? []).length >= 2 &&
        /isSameSinger/.test(find) && /isNearInterval/.test(find)
    })()],

  ['换源结果先按 source + id 判定同曲，才允许写原曲缓存',
    /const isSameSong = targetMusicInfo\.source === currentMusicInfo\.source/.test(
      resolveRegion(read(ONLINE))) &&
      !/if \(targetMusicInfo\.id != currentMusicInfo\.id && !isFromCache\)/.test(
        resolveRegion(read(ONLINE)))],

  ['启动时执行一次性缓存清理（含 musicUrl 前缀 + 版本标记）',
    (() => {
      const purge = fnRegion(read(DATA), 'export const cleanPollutedMusicUrlCache = async')
      return /cleanPollutedMusicUrlCache/.test(read(DATA_INIT)) &&
        /startsWith\(storageDataPrefix\.musicUrl\)/.test(purge) &&
        /MUSIC_URL_PURGE_VERSION/.test(purge)
    })()],

  ['语义模型：英文同名曲（Seasick Steve，时长同为 03:53）必须被拒',
    (() => {
      const g = makeGuard()
      // 目标：Keep on keeping on / 瑞葵 (mizuki)、SawanoHiroyuki[nZk] / 03:53
      const own = { singer: '瑞葵 (mizuki)、SawanoHiroyuki[nZk]', interval: '03:53' }
      const seasick = { name: 'Keep On Keeping On', singer: 'Seasick Steve', interval: '03:53' }
      // 关键：时长完全一样，只靠时长会认错 —— 必须靠歌手交集拒掉
      return !g.isTrustworthy(own, seasick)
    })()],

  ['语义模型：英文同名曲（Curtis Mayfield / 05:47）同样被拒',
    (() => {
      const g = makeGuard()
      const own = { singer: '瑞葵 (mizuki)、SawanoHiroyuki[nZk]', interval: '03:53' }
      return !g.isTrustworthy(own, { name: 'Keep on Keeping On', singer: 'Curtis Mayfield', interval: '05:47' })
    })()],

  ['语义模型：真正的原曲（歌手有交集）能通过',
    (() => {
      const g = makeGuard()
      const own = { singer: '瑞葵 (mizuki)、SawanoHiroyuki[nZk]', interval: '03:53' }
      return g.isTrustworthy(own, { name: 'Keep on keeping on', singer: '瑞葵(mizuki)', interval: '03:53' })
    })()],

  ['语义模型：一侧没有歌手信息时仍允许用时长兜底（本地文件场景）',
    (() => {
      const g = makeGuard()
      return g.isTrustworthy({ singer: '', interval: '03:53' }, { name: 'x', singer: '某人', interval: '03:54' })
    })()],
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

expectCaught('C1 把「取第一条凑数」的兜底加回来', 'match-no-fallback', () => ({
  sdkRaw: rawRead(SDK).replace(
    '      console.log(`[在线匹配] [${source.source}] 没有可信候选，跳过该平台`)',
    '      const firstValidItem = source.list.find(item => item.name != null)\n' +
    '      if (firstValidItem) return firstValidItem\n' +
    '      console.log(`[在线匹配] [${source.source}] 没有可信候选，跳过该平台`)',
  ),
}))

expectCaught('C2 让优先级 5 恢复「只看歌名包含」', 'match-cross-check', () => ({
  sdkRaw: rawRead(SDK).replace(
    'if (isIncludesName(item.fMusicName) && isTrustworthy(item))',
    'if (isIncludesName(item.fMusicName))',
  ),
}))

expectCaught('C3 交叉验证退化成「只看时长」（重演英文同名曲误配）', 'match-cross-check', () => ({
  sdkRaw: rawRead(SDK).replace(
    '    if (hasCommonSinger(item.singer) || isSameSinger(item.fSinger)) return true',
    '    if (isNearInterval(item.fInterval)) return true',
  ),
}))

expectCaught('C4 让换源结果无条件写原曲缓存', 'cache-no-cross-write', () => ({
  onlineRaw: rawRead(ONLINE).replace(
    'const isSameSong = targetMusicInfo.source === currentMusicInfo.source &&',
    'const isSameSong = true || targetMusicInfo.source === currentMusicInfo.source &&',
  ),
}))

expectCaught('C5 删掉同曲判定的 id 比较', 'cache-no-cross-write', () => ({
  onlineRaw: rawRead(ONLINE).replace(
    'targetMusicInfo.id === currentMusicInfo.id',
    'true',
  ),
}))

expectCaught('C6 删掉启动时的缓存清理调用', 'cache-purge-missing', () => ({
  dataInitRaw: rawRead(DATA_INIT).replace(
    /  void cleanPollutedMusicUrlCache\(\)[^\n]*\n/,
    '',
  ),
}))

expectCaught('C7 让清理不再限定 musicUrl 前缀', 'cache-purge-shape', () => ({
  // 锚点带缩进：clearMusicUrl 里也有一模一样的片段，不带缩进会替换到那个函数上
  dataRaw: rawRead(DATA).replace(
    '  const keys = (await getAllKeys()).filter((key) => key.startsWith(storageDataPrefix.musicUrl))',
    '  const keys = (await getAllKeys()).filter(() => true)',
  ),
}))

expectCaught('C8 去掉「已清理过就返回」的守卫', 'cache-purge-shape', () => ({
  dataRaw: rawRead(DATA).replace(
    'if ((await getData<number>(musicUrlPurgeVersionKey)) === MUSIC_URL_PURGE_VERSION) return',
    'void 0',
  ),
}))

expectCaught('C9 清理后不写版本标记（每次启动都重删）', 'cache-purge-shape', () => ({
  dataRaw: rawRead(DATA).replace(
    '  await saveData(musicUrlPurgeVersionKey, MUSIC_URL_PURGE_VERSION)\n',
    '',
  ),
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

expectNotCaught('N2 注释里解释旧实现不误报', () => ({
  sdkRaw: rawRead(SDK).replace(
    '  const isTrustworthy = (item) =>',
    '  // 旧实现：const firstValidItem = source.list.find(item => item.name != null) —— 使用第一个结果作为近似值\n' +
    '  const isTrustworthy = (item) =>',
  ),
  onlineRaw: rawRead(ONLINE).replace(
    '    const isSameSong = targetMusicInfo.source',
    '    // 旧实现：if (targetMusicInfo.id != currentMusicInfo.id && !isFromCache) { void saveMusicUrl(...) }\n' +
    '    const isSameSong = targetMusicInfo.source',
  ),
}))

expectNotCaught('N3 其它模块提到 musicUrl 缓存不误报', () => ({
  dataRaw: rawRead(DATA).replace(
    'export const cleanPollutedMusicUrlCache = async',
    '// 说明：clearMusicUrl 也会按 storageDataPrefix.musicUrl 前缀清理\nexport const _docMusicUrl = \'storageDataPrefix.musicUrl\'\nexport const cleanPollutedMusicUrlCache = async',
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
  console.error('FAIL  换源错配契约未通过：违例 ' + violations.length +
    ' 项、模型失败 ' + failedModels.length + ' 例、反例漏检 ' + missed.length +
    ' 例、误报 ' + falsePositives.length + ' 例')
  process.exit(1)
}
console.log('PASS  换源错配：不再取第一条凑数、候选须交叉验证、换源不污染原曲缓存、历史坏缓存一次性清理' +
  '（模型 ' + models.length + ' 例 + 反例 ' + counterExamples.length + ' 例 + 反向对照 ' + negativeControls.length + ' 例）')
process.exit(0)
