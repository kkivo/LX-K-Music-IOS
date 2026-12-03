/**
 * sim-ci-release-workflow.js
 *
 * 用户反馈回归契约（2026-12-03）：为什么构建都不打 tag，一直往 latest 里堆包？
 *
 * 背景：此前 ios-ipa.yml 只有手动推 v* tag 才会产生带版本号的正式 release，
 * 日常修复全推 master 分支，于是所有安装包都塞进 rolling 的 latest 里，
 * 而且 --clobber 只能覆盖同名文件、包名带分钟级版本号，旧包无限堆积（堆到 5 个）。
 * 用户既看不到版本节点，也容易下错包。
 *
 * 修复后又踩了两个真实的坑（run 47065968075 直接失败），本契约守护全部四条：
 *
 *   一、清理循环不能用 `gh release view latest --json assets`。
 *       latest 这条 release 是 --prerelease 发布的，而 GitHub 的 /releases/latest
 *       端点只返回「正式发布版」，在此仓库恒为 404。gh 把 latest 当普通 tag 名解析，
 *       失败后回退 GraphQL 查草稿，两者都落空就抛 `gh: Not Found (HTTP 404)`，
 *       配合 shell 的 -e 直接把「发布到 latest」整个步骤带崩。
 *       → 必须显式走 REST 的 /releases/tags/<tag>。
 *
 *   二、`gh release view --json assets` 输出的 .id 是 GraphQL node id（RA_kwDO...），
 *       而 REST 的 /releases/assets/<id> 只认数字 databaseId。混用必然 404。
 *       → 用 gh api（REST）取 .id，天然是数字。
 *
 *   三、不能用文件名全等来排除本次产物。上传时 GitHub 会把文件名里的空格替换成点：
 *       本地 `LX-K Music-v...ipa` 存成 `LX-K.Music-v...ipa`，全等比较永远不成立，
 *       结果会把刚传上去的包也一起删掉。
 *       → 按版本号 token（v${PACKAGE_VERSION}）做 contains 匹配。
 *
 *   四、master 分支构建必须自动打 tag 并发布正式 release，latest 只留一个包。
 *
 * 本契约守护的五条不变量：
 *   A. 清理循环禁止出现 `gh release view` / `/releases/latest` 端点。
 *   B. 清理循环必须走 `gh api .../releases/tags/latest` 且过滤掉本次版本号。
 *   C. 清理循环必须有存在性守卫，release 不存在时静默跳过而不是失败。
 *   D. 不得用 IPA_NAME 全名比较来排除本次产物（空格→点 的坑）。
 *   E. master 分支必须存在自动打 tag 的发布步骤，且带 --target。
 *
 * 【为什么所有判定都先剥注释】
 *   源码注释里详细写了这三个坑（含 `gh release view` 这种字样），
 *   不剥注释就会把说明文字当成违规代码。反向对照 N2 专门守护这一点。
 *
 * 运行：node scripts/sim-ci-release-workflow.js
 * 退出码：全部通过 0，否则 1。
 */

/* eslint-disable no-template-curly-in-string -- 契约断言的锚点必须与 workflow 的 ${...} 字面量逐字一致 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const abs = (rel) => path.join(ROOT, rel)
const exists = (rel) => fs.existsSync(abs(rel))

const stripComments = (src) => {
  let out = ''
  let i = 0
  const n = src.length

  while (i < n) {
    const ch = src[i]

    // YAML 注释：只在行首（允许前导空白）或空白之后出现时才算注释，
    // 避免把 URL 里的 // 和 gh 参数里的 # 误剥。
    if (ch === '#') {
      let k = i - 1
      while (k >= 0 && (src[k] === ' ' || src[k] === '\t')) k--
      if (k < 0 || src[k] === '\n') {
        while (i < n && src[i] !== '\n') { out += ' '; i++ }
        continue
      }
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      out += ch; i++
      while (i < n) {
        if (src[i] === '\\') { out += src[i] + (src[i + 1] ?? ''); i += 2; continue }
        out += src[i]
        if (src[i] === quote) { i++; break }
        i++
      }
      continue
    }
    out += ch
    i++
  }
  return out
}

const rawRead = (rel) => fs.readFileSync(abs(rel), 'utf8').replace(/\r\n/g, '\n')

const WORKFLOW = '.github/workflows/ios-ipa.yml'

/**
 * 取「发布到 latest」这一步 run 块的正文。
 * 定位到步骤名，再截到下一个顶层 `- name:` 之前。
 */
const publishStepRegion = (src) => {
  const anchor = 'name: Publish unsigned IPA to rolling'
  const start = src.indexOf(anchor)
  if (start < 0) return ''
  const nextStep = src.indexOf('\n      - name:', start)
  return nextStep < 0 ? src.slice(start) : src.slice(start, nextStep)
}

/**
 * 取「Release unsigned IPA」步骤正文（手动推 tag 时走的那条）。
 */
const tagTriggerRegion = (src) => {
  const anchor = 'name: Release unsigned IPA'
  const start = src.indexOf(anchor)
  if (start < 0) return ''
  const nextStep = src.indexOf('\n      - name:', start)
  return nextStep < 0 ? src.slice(start) : src.slice(start, nextStep)
}

/**
 * 取「Tag and release this build」步骤正文。
 */
const tagStepRegion = (src) => {
  const anchor = 'name: Tag and release this build'
  const start = src.indexOf(anchor)
  if (start < 0) return ''
  const nextStep = src.indexOf('\n      - name:', start)
  return nextStep < 0 ? src.slice(start) : src.slice(start, nextStep)
}

/**
 * 行为模型：把清理循环的判定语义在 JS 里重实现一遍，
 * 用来证明「哪些包会被删」符合预期。
 *
 * @param {string[]} assetNames latest release 里的资产名（注意 GitHub 存的是带点的名字）
 * @param {string} version 本次构建的版本号
 */
const simulateCleanup = (assetNames, version) => {
  const token = 'v' + version
  return assetNames.filter((name) => !name.includes(token))
}

const checkAll = ({ workflow: wfRaw }) => {
  const wf = stripComments(wfRaw ?? '')
  const violations = []
  const add = (rule, where, detail) => violations.push({ rule, where, detail })

  const publish = publishStepRegion(wf)
  if (!publish) {
    add('ci-publish-step', WORKFLOW, '找不到「Publish unsigned IPA to rolling "latest" release」步骤')
    return violations
  }

  // ---- A. 禁止 gh release view / /releases/latest 端点 ----
  if (/gh release view/.test(publish)) {
    add('ci-no-release-view', WORKFLOW,
      '清理循环仍在用 gh release view（latest 是预发布版，/releases/latest 恒 404，会把整步带崩）')
  }
  if (/releases\/latest/.test(publish)) {
    add('ci-no-release-view', WORKFLOW,
      '清理循环仍在访问 /releases/latest 端点（只返回正式发布版，此处恒 404）')
  }

  // ---- B. 必须走 REST tags 路径 + 版本号过滤 ----
  if (!/gh api "repos\/\$\{\{ github\.repository \}\}\/releases\/tags\/latest"/.test(publish)) {
    add('ci-cleanup-tags-path', WORKFLOW,
      '清理循环未走 gh api .../releases/tags/latest（REST 才给数字 id，也才找得到预发布版）')
  }
  if (!/contains\("v'"\$\{PACKAGE_VERSION\}"'"\)/.test(publish)) {
    add('ci-cleanup-version-token', WORKFLOW,
      '清理循环未按版本号 token 过滤本次产物，可能把刚上传的包也删掉')
  }

  // ---- C. 存在性守卫 ----
  if (!/if gh api "repos\/\$\{\{ github\.repository \}\}\/releases\/tags\/latest" >\/dev\/null 2>&1; then/.test(publish)) {
    add('ci-cleanup-guard', WORKFLOW,
      '清理循环缺少存在性守卫：latest release 不存在时会让整个发布步骤失败')
  }

  // ---- D. 不得用 IPA_NAME 全名比较排除本次产物 ----
  // GitHub 把文件名里的空格存成点，全等比较永远不成立。
  const nameCompare = /select\([^)]*IPA_NAME[^)]*\)/.test(publish)
  if (nameCompare) {
    add('ci-cleanup-no-fullname', WORKFLOW,
      '清理循环用 IPA_NAME 全名比较排除本次产物（空格被存成点，永远不相等，会连本次包一起删）')
  }

  // ---- E. master 必须自动打 tag 发布 ----
  const tagStep = tagStepRegion(wf)
  if (!tagStep) {
    add('ci-tag-on-master', WORKFLOW, '缺少「Tag and release this build」步骤，主干构建不会产生版本节点')
  } else {
    if (!/if: github\.ref == 'refs\/heads\/master'/.test(tagStep)) {
      add('ci-tag-on-master', WORKFLOW, '打 tag 步骤的 if 条件不是 master 分支')
    }
    if (!/TAG_NAME="v\$\{PACKAGE_VERSION\}"/.test(tagStep)) {
      add('ci-tag-on-master', WORKFLOW, '打 tag 步骤未使用 v${PACKAGE_VERSION} 作为 tag 名')
    }
    if (!/--target "\$\{\{ github\.sha \}\}"/.test(tagStep)) {
      add('ci-tag-on-master', WORKFLOW, '打 tag 步骤缺少 --target，tag 会指到默认分支最新提交而非本次构建')
    }
    if (!/gh release create "\$\{TAG_NAME\}"/.test(tagStep) || !/gh release upload "\$\{TAG_NAME\}"/.test(tagStep)) {
      add('ci-tag-on-master', WORKFLOW, '打 tag 步骤缺少 create/upload 兜底组合')
    }

    // ---- F. tag 触发的发布步骤也必须带 --target ----
    const tagTriggerStep = tagTriggerRegion(wf)
    if (tagTriggerStep && !/--target "\$\{\{ github\.sha \}\}"/.test(tagTriggerStep)) {
      add('ci-tag-target', WORKFLOW,
        'tag 触发的发布步骤缺少 --target：checkout 里有同名本地 tag 而远端未同步时，gh 会拒绝创建 release')
    }
  }

  return violations
}

const base = () => ({
  workflow: exists(WORKFLOW) ? rawRead(WORKFLOW) : '',
})

const violations = checkAll(base())

// ---------------------------------------------------------------------------
// 行为模型：清理循环的判定语义
// ---------------------------------------------------------------------------
const models = []

// latest 里堆了 4 个包，本次构建的是最新的那个 → 应删掉其余 3 个
const stacked = [
  'LX-K.Music-v202612030000-ios-unsigned.ipa',
  'LX-K.Music-v202612030600-ios-unsigned.ipa',
  'LX-K.Music-v202612030734-ios-unsigned.ipa',
  'LX-K.Music-v202612030830-ios-unsigned.ipa',
]
{
  const doomed = simulateCleanup(stacked, '202612030830')
  models.push([
    'M1 堆积 4 个包时只删旧的 3 个，保留本次产物',
    doomed.length === 3 && !doomed.some((n) => n.includes('v202612030830')),
  ])
}
{
  // 只有本次一个包时，不得删任何东西
  const doomed = simulateCleanup(['LX-K.Music-v202612030830-ios-unsigned.ipa'], '202612030830')
  models.push(['M2 latest 里只有本次产物时不删任何东西', doomed.length === 0])
}
{
  // 版本号前缀相同的相邻构建不能被误判（20261203083 是 202612030830 的前缀）
  const near = [
    'LX-K.Music-v20261203083-ios-unsigned.ipa',
    'LX-K.Music-v202612030830-ios-unsigned.ipa',
  ]
  const doomed = simulateCleanup(near, '202612030830')
  models.push([
    'M3 不能把版本号前缀相同的其它构建当成本次产物保留',
    doomed.length === 1 && doomed[0].includes('v20261203083-'),
  ])
}
{
  // 证明「用 IPA_NAME 全名比较」为什么会连本次包一起删：
  // 本地文件名带空格，GitHub 存成点，两边永远不相等
  const localName = 'LX-K Music-v202612030830-ios-unsigned.ipa'
  const remoteNames = stacked
  const wouldDelete = remoteNames.filter((n) => n !== localName)
  models.push([
    'M4 IPA_NAME 全名比较会连本次产物一起删（空格被存成点）',
    wouldDelete.length === remoteNames.length,
  ])
}
{
  // .zip 等其它后缀也应按版本号 token 判定，与后缀无关
  const mixed = [
    'LX-K.Music-v202612030830-ios-unsigned.zip',
    'LX-K.Music-v202612030734-ios-unsigned.ipa',
  ]
  const doomed = simulateCleanup(mixed, '202612030830')
  models.push([
    'M5 按版本号 token 判定与文件后缀无关',
    doomed.length === 1 && doomed[0].includes('v202612030734'),
  ])
}
{
  // YAML 剥注释要能去掉行首注释，否则源码里的说明文字会被当成代码
  const sample = [
    '          # 必须用 gh api 走 /releases/tags/<tag>，不能用 gh release view latest。',
    '          gh release upload latest "build/x.ipa" --clobber',
    '          run: curl -fsSL https://example.com/releases/latest',
  ].join('\n')
  const stripped = stripComments(sample)
  models.push([
    'M6 剥注释会去掉行首说明、保留真实命令与 URL',
    !stripped.includes('gh release view') &&
    stripped.includes('gh release upload latest') &&
    stripped.includes('https://example.com/releases/latest'),
  ])
}

// ---------------------------------------------------------------------------
// 反例自检
// ---------------------------------------------------------------------------
const counterExamples = []
const expectCaught = (name, expectRule, mutate) => {
  const v = checkAll({ ...base(), ...mutate() })
  const hit = v.some((x) => x.rule === expectRule)
  counterExamples.push([name, hit, hit ? expectRule : '未命中 ' + expectRule +
    '（实际：' + (v.map((x) => x.rule).join(', ') || '无违例') + '）'])
}

expectCaught('C1 清理循环改回 gh release view', 'ci-no-release-view', () => ({
  workflow: rawRead(WORKFLOW).replace(
    'if gh api "repos/${{ github.repository }}/releases/tags/latest" >/dev/null 2>&1; then',
    'for asset_id in $(gh release view latest --json assets --jq \'.assets[] | .id\'); do :; done\n          if true; then',
  ),
}))

expectCaught('C2 清理循环改回 /releases/latest 端点', 'ci-no-release-view', () => ({
  workflow: rawRead(WORKFLOW).replace(
    'if gh api "repos/${{ github.repository }}/releases/tags/latest" >/dev/null 2>&1; then',
    'if gh api "repos/${{ github.repository }}/releases/latest" >/dev/null 2>&1; then',
  ),
}))

expectCaught('C3 清理循环不走 releases/tags/latest 路径', 'ci-cleanup-tags-path', () => ({
  workflow: rawRead(WORKFLOW).split('releases/tags/latest').join('releases/assets'),
}))

expectCaught('C4 去掉版本号 token 过滤', 'ci-cleanup-version-token', () => ({
  workflow: rawRead(WORKFLOW).replace(
    'select(.name | contains("v\'"${PACKAGE_VERSION}"\'") | not)',
    'select(.name != "")',
  ),
}))

expectCaught('C5 去掉存在性守卫', 'ci-cleanup-guard', () => ({
  workflow: rawRead(WORKFLOW).replace(
    'if gh api "repos/${{ github.repository }}/releases/tags/latest" >/dev/null 2>&1; then',
    'if true; then',
  ),
}))

expectCaught('C6 改回用 IPA_NAME 全名比较', 'ci-cleanup-no-fullname', () => ({
  workflow: rawRead(WORKFLOW).replace(
    'select(.name | contains("v\'"${PACKAGE_VERSION}"\'") | not)',
    'select(.name != "\'"${IPA_NAME}"\'")',
  ),
}))

expectCaught('C7 删掉自动打 tag 步骤', 'ci-tag-on-master', () => ({
  workflow: rawRead(WORKFLOW).replace('      - name: Tag and release this build', '      - name: Unused step'),
}))

expectCaught('C8 打 tag 步骤的 if 改成只在 tag 上触发', 'ci-tag-on-master', () => ({
  workflow: rawRead(WORKFLOW).replace(
    "        if: github.ref == 'refs/heads/master'\n        shell: bash\n        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          IPA_NAME=\"LX-K Music-v${PACKAGE_VERSION}-ios-unsigned.ipa\"\n          TAG_NAME=\"v${PACKAGE_VERSION}\"",
    "        if: startsWith(github.ref, 'refs/tags/v')\n        shell: bash\n        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          IPA_NAME=\"LX-K Music-v${PACKAGE_VERSION}-ios-unsigned.ipa\"\n          TAG_NAME=\"v${PACKAGE_VERSION}\"",
  ),
}))

expectCaught('C9 打 tag 步骤去掉 --target', 'ci-tag-on-master', () => ({
  // 只改主干那一步（它的 --target 后面紧跟 --notes），不要连带改到 tag 触发的发布步骤
  workflow: rawRead(WORKFLOW).replace('--target "${{ github.sha }}" --notes', '--notes'),
}))

expectCaught('C10 tag 触发的发布步骤去掉 --target', 'ci-tag-target', () => ({
  workflow: rawRead(WORKFLOW).replace(
    '--prerelease=false --target "${{ github.sha }}" \\\n            || gh release upload',
    '--prerelease=false \\\n            || gh release upload',
  ),
}))

// ---------------------------------------------------------------------------
// 反向对照（不得误报）
// ---------------------------------------------------------------------------
const negativeControls = []
const expectNotCaught = (name, mutate) => {
  const v = checkAll({ ...base(), ...mutate() })
  negativeControls.push([name, v.length === 0,
    v.length === 0 ? '无违例' : v.map((x) => x.rule + ': ' + x.detail).join(' | ')])
}

expectNotCaught('N1 真实源码无违例', () => ({}))

expectNotCaught('N2 注释里出现 gh release view / releases/latest 不误报', () => ({
  workflow: rawRead(WORKFLOW).replace(
    '          # 这里有两个坑，改之前先看清楚：',
    '          # 这里有两个坑，改之前先看清楚：\n|gh| release view latest\n            # 不能访问 /releases/latest 端点',
  ),
}))

expectNotCaught('N3 步骤之外的 gh release view 不误报', () => ({
  workflow: rawRead(WORKFLOW).replace(
    '      - name: Install dependencies',
    '      - name: Some unrelated step\n        run: gh release view latest\n\n      - name: Install dependencies',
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
  console.error('FAIL  CI 发布契约未通过：违例 ' + violations.length +
    ' 项、模型失败 ' + failedModels.length + ' 例、反例漏检 ' + missed.length +
    ' 例、误报 ' + falsePositives.length + ' 例')
  process.exit(1)
}
console.log('PASS  CI 发布契约：清理循环走 REST tags 路径 + 版本号 token 过滤 + 存在性守卫，主干自动打 tag 发布' +
  '（模型 ' + models.length + ' 例 + 反例 ' + counterExamples.length + ' 例 + 反向对照 ' + negativeControls.length + ' 例）')
process.exit(0)
