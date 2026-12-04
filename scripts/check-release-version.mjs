#!/usr/bin/env node
/**
 * 发布版本闸门：**内容变了就必须 bump 版本**。
 *
 * ## 为什么需要这个脚本
 *
 * 0.1.0 的坏包之所以会发出去，是因为版本号停在 0.1.0，而 `publish-npm.mjs`
 * 把"registry 上已有 0.1.0"当成"已发布、跳过"。同一次发布里各包代码并不在同
 * 一个提交上，部分包是旧 tarball、部分是新 tarball，互相 import 就炸。npm 版本
 * 不可覆盖，坏版本永久留在 registry。
 *
 * 这个脚本在打 tag 之前回答一个问题：**相对最近一个 `v*` tag，publishable 包
 * 的内容有没有变？变了而版本号没动，就失败。**
 *
 * ## 判定口径
 *
 * - 基线：`git describe --tags --abbrev=0 --match 'v[0-9]*'`（最近可达 tag）；
 * - 变化：`git diff --name-only <tag> HEAD` 中位于 publishable 包目录（与
 *   `publish-npm.mjs` 相同判定：`packages/`、`examples/` 下非 private）的文件；
 * - 排除不随包发布的内容：`node_modules/`、`dist/`、`coverage/`、测试文件
 *   （`*.test.*` / `test/` / `tests/` / `__tests__/`）、`tsconfig.test.json`；
 * - 有变化且 root version === tag 版本 → exit 1，提示 bump；
 * - 版本已变但所有包没有一起变，或版本号比 tag 更小 → exit 1；
 * - `git describe` 拿不到 tag（典型：CI shallow clone）→ 打 warning 后 exit 0，
 *   不把"没有基线"伪装成"检查通过"；tag push 场景由 workflow 的 tag 校验兜底。
 *
 * ## 用法
 *
 *   node scripts/check-release-version.mjs
 *   node scripts/check-release-version.mjs --base HEAD   # 只校验版本一致性 / 自测
 *   node scripts/check-release-version.mjs --base v0.1.1 # 指定基线（默认最近 tag）
 *
 * 退出码：0 = 无需 bump / 已 bump / 无基线；1 = 需要 bump 或版本不一致。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const workspaceRoots = [join(repoRoot, 'packages'), join(repoRoot, 'examples')]

const argv = process.argv.slice(2)
const baseIndex = argv.indexOf('--base')
if (baseIndex !== -1 && !argv[baseIndex + 1]) {
  console.error('[release-version] --base 需要一个 git ref 参数')
  process.exit(2)
}
const explicitBase = baseIndex !== -1 ? argv[baseIndex + 1] : undefined

/** 运行 git，成功返回 stdout.trim()，失败返回 undefined（不抛异常）。 */
function git(args) {
  const result = spawnSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30_000,
    env: process.env,
  })
  if (result.status !== 0) return undefined
  return result.stdout.trim()
}

function skip(message) {
  console.warn(`[release-version] ⚠️  ${message}`)
  console.warn('[release-version] 跳过版本闸门（exit 0）——没有基线不等于检查通过。')
  process.exit(0)
}

function fail(message) {
  console.error(`[release-version] ❌ ${message}`)
  process.exit(1)
}

if (git(['rev-parse', '--is-inside-work-tree']) !== 'true') {
  skip('当前目录不是 git 仓库，无法读取 tag / diff。')
}

const shallow = git(['rev-parse', '--is-shallow-repository']) === 'true'

// ---- 选基线 -----------------------------------------------------------------
const describeAlways = git(['describe', '--tags', '--always'])
const nearestTag = git(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'])

let base
if (explicitBase) {
  base = explicitBase
} else {
  if (!nearestTag) {
    const hint = shallow ? '（CI shallow clone 没有 tag）' : ''
    skip(
      `找不到可达的 v* tag${hint}：git describe --tags --always → ${describeAlways ?? '不可用'}。` +
        '发布前请在完整克隆里运行，或先创建 tag。',
    )
  }
  base = nearestTag
}

if (git(['rev-parse', '--verify', `${base}^{commit}`]) === undefined) {
  if (explicitBase) fail(`--base 指定的 git ref 不存在：${base}`)
  skip(`最近 tag ${base} 无法解析为 commit（浅克隆历史不完整？）。`)
}

const baseRootJson = git(['show', `${base}:package.json`])
let baseVersion
if (baseRootJson) {
  try {
    baseVersion = JSON.parse(baseRootJson).version
  } catch {
    baseVersion = undefined
  }
}
if (!baseVersion && /^v\d+\.\d+\.\d+/.test(base)) baseVersion = base.slice(1)
if (!baseVersion) {
  skip(`无法从 ${base} 读取 workspace 版本（package.json 缺失或不可解析）。`)
}

// ---- 读取当前版本 -----------------------------------------------------------
const rootVersion = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version
const packages = []
for (const rootDir of workspaceRoots) {
  if (!existsSync(rootDir)) continue
  for (const dirName of readdirSync(rootDir).sort()) {
    const dir = join(rootDir, dirName)
    const pkgPath = join(dir, 'package.json')
    if (!existsSync(pkgPath)) continue
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    if (pkg.private === true) continue
    packages.push({ name: pkg.name, version: pkg.version, dir })
  }
}
packages.sort((a, b) => a.name.localeCompare(b.name))

console.log(
  `[release-version] 基线 ${base}（workspace ${baseVersion}）→ HEAD（workspace ${rootVersion}），publishable 包 ${packages.length} 个`,
)

const versionMismatches = packages.filter((entry) => entry.version !== rootVersion)
if (versionMismatches.length > 0) {
  fail(
    `以下包 version 与 root (${rootVersion}) 不一致——发布前必须全部 bump 到同一版本：\n` +
      versionMismatches.map((entry) => `  - ${entry.name}@${entry.version}`).join('\n'),
  )
}

// ---- 收集 publishable 包内容变化 --------------------------------------------
/** 不随 npm 包发布、因此不要求 bump 的文件。 */
const NON_RELEASE_PATTERNS = [
  /(^|\/)node_modules\//,
  /(^|\/)dist\//,
  /(^|\/)coverage\//,
  /(^|\/)__tests__\//,
  /(^|\/)test\//,
  /(^|\/)tests\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)tsconfig\.test\.json$/,
]

function isReleaseRelevant(file) {
  if (NON_RELEASE_PATTERNS.some((pattern) => pattern.test(file))) return false
  return true
}

/** file 是否位于某个 publishable 包目录内；是则返回包。 */
function owningPackage(file) {
  for (const entry of packages) {
    const rel = relative(repoRoot, entry.dir).split('\\').join('/')
    if (file === rel || file.startsWith(`${rel}/`)) return entry
  }
  return undefined
}

const diffOutput = git(['diff', '--name-only', base, 'HEAD'])
if (diffOutput === undefined) {
  skip(`git diff ${base} HEAD 失败（浅克隆历史不完整？）。`)
}

const changedByPackage = new Map()
const changedFiles = []
for (const file of diffOutput.length === 0 ? [] : diffOutput.split('\n')) {
  if (!isReleaseRelevant(file)) continue
  const entry = owningPackage(file)
  if (!entry) continue
  changedFiles.push(file)
  if (!changedByPackage.has(entry.name)) changedByPackage.set(entry.name, [])
  changedByPackage.get(entry.name).push(file)
}

if (changedFiles.length === 0) {
  console.log(
    `✓ 自 ${base} 以来 publishable 包内容没有变化（workspace ${rootVersion}，无需 bump）`,
  )
  process.exit(0)
}

const packageNames = [...changedByPackage.keys()].sort()
console.log(
  `[release-version] 自 ${base} 以来 publishable 包有 ${changedFiles.length} 个文件变化，涉及 ${packageNames.length} 个包：`,
)
for (const file of changedFiles.slice(0, 20)) console.log(`  - ${file}`)
if (changedFiles.length > 20) console.log(`  … 其余 ${changedFiles.length - 20} 个文件省略`)

if (rootVersion === baseVersion) {
  fail(
    `publishable 包内容变了，但 workspace 版本仍是 ${rootVersion}（自 ${base} 以来未 bump）。\n` +
      'npm 版本不可覆盖：同版本重发会跳过已存在的包，导致新旧代码混装（0.1.0 事故）。\n' +
      '请把 root package.json 与全部 publishable 包的 version 一起 bump，重新构建后再打 vX.Y.Z tag。',
  )
}

const compared = compareSemver(rootVersion, baseVersion)
if (compared !== undefined && compared <= 0) {
  fail(
    `workspace 版本 ${rootVersion} 不大于基线 ${baseVersion}（自 ${base} 以来有内容变化）；` +
      '版本号必须严格递增。',
  )
}

console.log(
  `✓ 版本已从 ${baseVersion} bump 到 ${rootVersion}（${packageNames.length} 个包有内容变化，全部包版本一致）`,
)
process.exit(0)

/** 语义化版本比较；解析失败返回 undefined（不阻塞，交给人工判断）。 */
function compareSemver(left, right) {
  const parse = (value) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value)
    if (!match) return undefined
    return {
      core: [Number(match[1]), Number(match[2]), Number(match[3])],
      pre: match[4] === undefined ? undefined : match[4].split('.'),
    }
  }
  const a = parse(left)
  const b = parse(right)
  if (!a || !b) return undefined
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] - b.core[index]
  }
  if (a.pre === undefined && b.pre === undefined) return 0
  if (a.pre === undefined) return 1
  if (b.pre === undefined) return -1
  const length = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < length; index += 1) {
    const leftId = a.pre[index]
    const rightId = b.pre[index]
    if (leftId === undefined) return -1
    if (rightId === undefined) return 1
    if (leftId === rightId) continue
    const leftNumeric = /^\d+$/.test(leftId)
    const rightNumeric = /^\d+$/.test(rightId)
    if (leftNumeric && rightNumeric) return Number(leftId) - Number(rightId)
    if (leftNumeric) return -1
    if (rightNumeric) return 1
    return leftId < rightId ? -1 : 1
  }
  return 0
}
