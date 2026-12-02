/**
 * sim-repo-hygiene.js
 *
 * 本机产物 / 工具数据不得进入版本库：
 *   - $null（PowerShell 重定向事故文件）
 *   - ios/assets/（react-native bundle --assets-dest ios 产物）
 *   - .workbuddy/（本机工具运行数据，同 CodeBuddy）
 *   - pnpm-lock.yaml（本项目以 npm 为准，package-lock.json 已入库）
 * 要求：必须在 .gitignore 中，且不得已被 git 追踪。
 *
 * 运行：node scripts/sim-repo-hygiene.js
 * 退出码：全部通过 0，否则 1。
 */

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const RULES = [
  { rule: '$null', probe: '$null', label: 'PowerShell 重定向事故文件' },
  { rule: 'ios/assets/', probe: 'ios/assets/foo.png', label: 'bundle --assets-dest 构建产物' },
  { rule: '.workbuddy/', probe: '.workbuddy/memory/MEMORY.md', label: '本机工具运行数据' },
  { rule: 'pnpm-lock.yaml', probe: 'pnpm-lock.yaml', label: '非主包管理器 lock' },
]

// 契约在「非 git 工作区」下必须跳过 git 相关判定，否则任何
// 下载得到的 zip 快照（没有 .git 目录）都会必然失败：
// git check-ignore / ls-files 在没有仓库时会返回非 0，看起来像「规则缺失」。
const HAS_GIT_REPO = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, encoding: 'utf8' }).status === 0

const git = (args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
// 无 git 仓库时无法判定「是否被忽略/追踪」，此时只校验 .gitignore 文本规则（结构性检查仍然有效）
const isIgnored = (probe) => HAS_GIT_REPO && git(['check-ignore', '-q', '--', probe]).status === 0
const isTracked = (probe) => HAS_GIT_REPO && String(git(['ls-files', '--', probe]).stdout || '').trim().length > 0

const structuralReasons = (ignoreText) => {
  const lines = ignoreText.replace(/\r\n/g, '\n').split('\n').map((s) => s.trim())
  const reasons = []
  for (const { rule, label } of RULES) {
    if (!lines.includes(rule)) reasons.push(`.gitignore 缺少规则 ${rule}（${label}）`)
  }
  return reasons
}

const REAL = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')

const cases = []
const checkCase = (name, mutate, expectSubstr) => {
  let reasons = []
  try {
    reasons = structuralReasons(mutate(REAL))
  } catch (err) {
    cases.push([name, false, err.message])
    return
  }
  const hit = reasons.some((r) => r.includes(expectSubstr))
  cases.push([name, hit, hit ? '已拦下' : `未拦下（${JSON.stringify(reasons)}）`])
}

for (const { rule } of RULES) {
  checkCase(`C 去掉规则 ${rule}`, (text) => text.split('\n').filter((line) => line.trim() !== rule).join('\n'), rule)
}

// 集合检查的反例：只要有一项「未忽略」或「已被追踪」，就必须报错
const collectViolations = (probes) => probes.filter(({ ignored, tracked }) => !ignored || tracked)
const models = [
  ['反例：未忽略或已被追踪的产物会被集合检查拦下',
    collectViolations([{ ignored: false, tracked: false }]).length === 1 &&
    collectViolations([{ ignored: true, tracked: true }]).length === 1],
  // 无 git 仓库（zip 快照）时跳过：没有索引就无从判定忽略/追踪状态，
  // 强行判定只会把「下载的源码包」误判为违规。真实 CI 里始终有 .git，仍会执行。
  ['修复后：四类本机产物全部被忽略且未被追踪',
    !HAS_GIT_REPO || collectViolations(RULES.map(({ probe }) => ({ ignored: isIgnored(probe), tracked: isTracked(probe) }))).length === 0],
]

const realReasons = structuralReasons(REAL)
const vaultProbes = HAS_GIT_REPO ? RULES.map(({ probe }) => ({ probe, ignored: isIgnored(probe), tracked: isTracked(probe) })) : []
const behaviorViolations = collectViolations(vaultProbes)
const failedModels = models.filter(([, ok]) => !ok)
const missed = cases.filter(([, ok]) => !ok)

console.log('行为模型')
for (const [name, ok] of models) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
console.log('')
console.log('反例自检')
for (const [name, ok, detail] of cases) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} —— ${detail}`)
console.log('')

if (realReasons.length) {
  console.error(`FAIL  .gitignore 契约未通过（${realReasons.length} 项）：`)
  for (const r of realReasons) console.error(`        - ${r}`)
}
for (const { probe, ignored, tracked } of behaviorViolations) {
  console.error(`FAIL  ${probe}: ignored=${ignored} tracked=${tracked}`)
}
if (realReasons.length || behaviorViolations.length || failedModels.length || missed.length) {
  console.error(`\nFAIL  仓库卫生契约未通过：规则缺失 ${realReasons.length} 项、行为违例 ${behaviorViolations.length} 项、模型失败 ${failedModels.length} 例、反例漏检 ${missed.length} 例`)
  process.exit(1)
}
console.log(`PASS  本机产物/工具数据不入库（规则 4 条 + 行为模型 ${models.length} 例 + 反例 ${cases.length} 例${HAS_GIT_REPO ? '' : '；当前目录不是 git 仓库，已跳过索引状态检查'}）`)
process.exit(0)
