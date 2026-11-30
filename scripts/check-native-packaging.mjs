#!/usr/bin/env node
/**
 * K4 原生 sidecar 发布边界的机器检查。
 *
 * 背景：`native/occt-sidecar` 是**唯一**一个需要"二进制产物但不入库"的目录。
 * 只靠约定，迟早会有人 `git add -f` 一个 `.so` / 一个 300 MB 的构建目录，或者
 * 把发布包塞进 npm tarball。这些错误在 review 里不一定看得见（二进制不会
 * 出现在 diff 文本里），所以固定成回归检查。
 *
 * 检查项：
 *  1. `native/occt-sidecar` 的**已跟踪文件**里没有二进制/归档/构建产物；
 *  2. 打包脚本存在且可执行；打包文档存在（CI workflow 可选）；
 *  3. npm 客户端包（`@zhuoju36/bio-occt-native`）的 `files` 不含原生目录/
 *     二进制/归档（npm 只发布 JS 客户端，二进制走 release 附件）；
 *  4. `THIRD_PARTY_LICENSES.md` 记录 OCCT 7.9.1 与 nlohmann/json，并链接
 *     打包文档；`NOTICE` 提到原生 sidecar；
 *  5. `.gitignore` 忽略 tar.gz/zip 归档；
 *  6. 发布意图清单包含 `@zhuoju36/bio-occt-native`（发布边界写在案）；
 *  7. 若提供 workflow：只能手动触发（`workflow_dispatch`），不得在 push/PR 上自动
 *     下载 OCCT 源码构建（网络行为必须显式）；
 *  8. 打包文档覆盖关键事实：MANIFEST.json、SHA256SUMS、BIO_OCCT_NATIVE_BIN、
 *     linux-x64、LGPL 可替换性。
 *
 * 约定（与仓库其它校验脚本一致）：不抛异常，收集问题后统一 exit 1。
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const problems = []

function readText(relativePath) {
  try {
    return readFileSync(join(repoRoot, relativePath), 'utf8')
  } catch (error) {
    problems.push(`读不到 ${relativePath}：${String(error)}`)
    return null
  }
}

function exists(relativePath) {
  try {
    statSync(join(repoRoot, relativePath))
    return true
  } catch {
    return false
  }
}

function isExecutable(relativePath) {
  try {
    return (statSync(join(repoRoot, relativePath)).mode & 0o111) !== 0
  } catch {
    return false
  }
}

// ── 1. 已跟踪文件不含二进制/归档 ───────────────────────────────────
const BANNED_EXTENSIONS =
  /\.(so(\..*)?|a|o|obj|dll|dylib|exe|tar\.gz|tgz|zip|7z|bin)$/i
let tracked = []
try {
  tracked = execFileSync('git', ['ls-files', 'native/occt-sidecar'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((line) => line.trim() !== '')
} catch (error) {
  problems.push(`git ls-files 失败：${String(error)}（脚本需要在仓库工作树里运行）`)
}
if (tracked.length === 0) {
  problems.push('native/occt-sidecar 下没有任何已跟踪文件：脚本路径可能不对。')
}
for (const path of tracked) {
  if (BANNED_EXTENSIONS.test(path)) {
    problems.push(
      `${path}: 二进制/归档产物不能入库（OCCT LGPL + 体积）；用 scripts/package-sidecar.mjs 输出到 dist/native。`,
    )
  }
  const base = path.split('/').pop() ?? ''
  if (base === 'bio-occt-sidecar') {
    problems.push(`${path}: sidecar 可执行文件不能入库；发布走 release 附件。`)
  }
}
console.log(`检查 1/8：已跟踪 ${tracked.length} 个 native 源文件，无二进制/归档。`)

// ── 2. 脚本 / 文档 / workflow ──────────────────────────────────────
const PACKAGING_SCRIPT = 'native/occt-sidecar/scripts/package-sidecar.mjs'
if (!exists(PACKAGING_SCRIPT)) {
  problems.push(`缺少打包脚本 ${PACKAGING_SCRIPT}。`)
} else if (!isExecutable(PACKAGING_SCRIPT)) {
  problems.push(`${PACKAGING_SCRIPT} 不可执行（chmod +x）。`)
}
const PACKAGING_DOC = 'docs/native-occt-packaging.md'
if (!exists(PACKAGING_DOC)) problems.push(`缺少打包/发布文档 ${PACKAGING_DOC}。`)
const WORKFLOW = '.github/workflows/native-occt-package.yml'
// 该 workflow 是**可选**的：仓库默认不联网构建，d3b4a73f 也已移除需要 workflow
// scope 的打包 workflow。存在时在 §7 校验"手动触发 + 调用打包脚本"，缺失不阻塞。
if (exists(WORKFLOW)) {
  console.log(`检查 2/8：打包脚本/文档存在；发现可选 workflow ${WORKFLOW}。`)
} else {
  console.log('检查 2/8：打包脚本/文档存在；未提供可选打包 workflow（不阻塞）。')
}

// ── 3. npm 包的发布边界 ────────────────────────────────────────────
const PACKAGE_JSON = 'packages/bio-occt-native/package.json'
const packageText = readText(PACKAGE_JSON)
if (packageText !== null) {
  let packageJson
  try {
    packageJson = JSON.parse(packageText)
  } catch (error) {
    problems.push(`${PACKAGE_JSON} 不是合法 JSON：${String(error)}`)
  }
  if (packageJson !== undefined) {
    const files = Array.isArray(packageJson.files) ? packageJson.files : []
    if (files.length === 0) problems.push(`${PACKAGE_JSON} 缺少 files（npm 打包范围不明）。`)
    const bannedFilePatterns = [
      /^native$/i,
      /^native\//i,
      /^bin$/i,
      /^vendor$/i,
      /\.(node|so|dll|dylib|exe|tar|tgz|gz|zip)$/i,
    ]
    for (const entry of files) {
      if (bannedFilePatterns.some((pattern) => pattern.test(entry))) {
        problems.push(
          `${PACKAGE_JSON}: files 含 ${JSON.stringify(entry)}；npm 包只发布 JS 客户端，` +
            '原生二进制走 release 附件（docs/native-occt-packaging.md §5）。',
        )
      }
    }
    if (packageJson.private !== true) {
      // 发布前要去掉 private；这里只提示，不失败（与 check-legal 口径一致）。
      console.log(
        `提示：${PACKAGE_JSON} 已不是 private；确认发布前已跑过 check-native-packaging 与许可副本检查。`,
      )
    }
  }
}
console.log('检查 3/8：npm 客户端包 files 不含原生二进制。')

// ── 4. 第三方清单与 NOTICE ────────────────────────────────────────
const thirdParty = readText('THIRD_PARTY_LICENSES.md')
if (thirdParty !== null) {
  for (const needle of ['OpenCASCADE Technology (OCCT)', '7.9.1', 'nlohmann/json']) {
    if (!thirdParty.includes(needle)) {
      problems.push(`THIRD_PARTY_LICENSES.md 缺少 ${JSON.stringify(needle)}（第三方清单漂移）。`)
    }
  }
  if (!thirdParty.includes('native-occt-packaging.md')) {
    problems.push('THIRD_PARTY_LICENSES.md 没有链接 docs/native-occt-packaging.md。')
  }
}
const notice = readText('NOTICE')
if (notice !== null && !/occt-sidecar|原生 sidecar/.test(notice)) {
  problems.push('NOTICE 没有提到原生 sidecar（分发说明与第三方清单不一致）。')
}
console.log('检查 4/8：THIRD_PARTY_LICENSES / NOTICE 覆盖 OCCT 与 nlohmann。')

// ── 5. .gitignore 忽略归档 ───────────────────────────────────────
const gitignore = readText('.gitignore')
if (gitignore !== null) {
  for (const pattern of ['*.tar.gz', '*.zip']) {
    if (!gitignore.includes(pattern)) {
      problems.push(`.gitignore 没有忽略 ${pattern}：打包产物可能被误提交。`)
    }
  }
}
console.log('检查 5/8：.gitignore 忽略 tar.gz/zip 归档。')

// ── 6. 发布意图清单 ──────────────────────────────────────────────
const intent = readText('docs/legal/publish-intent.json')
if (intent !== null) {
  try {
    const parsed = JSON.parse(intent)
    if (!Array.isArray(parsed.packages) || !parsed.packages.includes('@zhuoju36/bio-occt-native')) {
      problems.push(
        'docs/legal/publish-intent.json 没有列 @zhuoju36/bio-occt-native：' +
          '"npm 只发 JS 客户端"的发布边界没有写进案。',
      )
    }
  } catch (error) {
    problems.push(`docs/legal/publish-intent.json 不是合法 JSON：${String(error)}`)
  }
}
console.log('检查 6/8：发布意图清单声明 npm 发布边界。')

// ── 7. workflow 只能手动触发 ──────────────────────────────────────
const workflow = exists(WORKFLOW) ? readText(WORKFLOW) : null
if (workflow !== null) {
  if (!workflow.includes('workflow_dispatch')) {
    problems.push(`${WORKFLOW} 缺少 workflow_dispatch（打包会下载 OCCT，必须显式触发）。`)
  }
  if (/^\s*push:\s*$/m.test(workflow) || /^\s*pull_request:\s*$/m.test(workflow)) {
    problems.push(
      `${WORKFLOW} 在 push/pull_request 上自动运行：会每次下载并编译 OCCT（约 10 分钟 + 网络），` +
        '必须改成手动/workflow_call 触发。',
    )
  }
  if (!workflow.includes('package-sidecar.mjs')) {
    problems.push(`${WORKFLOW} 没有调用 ${PACKAGING_SCRIPT}（workflow 与打包流程脱节）。`)
  }
}
console.log('检查 7/8：workflow 手动触发且调用打包脚本。')

// ── 8. 打包文档覆盖关键事实 ───────────────────────────────────────
const doc = readText(PACKAGING_DOC)
if (doc !== null) {
  for (const needle of [
    'MANIFEST.json',
    'SHA256SUMS',
    'BIO_OCCT_NATIVE_BIN',
    'linux-x64',
    'LGPL',
    'SOURCE_DATE_EPOCH',
  ]) {
    if (!doc.includes(needle)) {
      problems.push(`${PACKAGING_DOC} 缺少关键内容 ${JSON.stringify(needle)}。`)
    }
  }
}
console.log('检查 8/8：打包文档覆盖清单/校验/发现/许可/可复现。')

if (problems.length > 0) {
  console.error(`\n原生 sidecar 发布边界检查失败（${problems.length} 项）：`)
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}
console.log(
  '原生 sidecar 发布边界检查通过：源文件不入库二进制、npm 只发 JS 客户端、' +
    '文档/许可/CI 边界齐备。',
)
