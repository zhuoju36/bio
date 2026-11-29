#!/usr/bin/env node
/**
 * 合规/开源治理的机器检查（P223）。
 *
 * 为什么需要这个脚本：许可证是"声明 + 文本 + 元数据"三件套，缺一件就变成
 * 无依据的授权（本仓库就出现过 `NOTICE` 写双许可、`LICENSE` 只有 MIT、所有
 * `package.json` 写 MIT 的三方矛盾）。靠人盯着 31 个 package.json 迟早漂移，
 * 所以把能机器判定的部分固定成回归检查。
 *
 * 检查项：
 *  1. 三份许可文本存在且非空：LICENSE、LICENSE-MIT、LICENSE-APACHE；
 *  2. 文本内容自洽：LICENSE 含双许可说明与 MIT 正文；LICENSE-MIT 与 LICENSE 的
 *     MIT 正文逐字一致；LICENSE-APACHE 是 Apache-2.0 全文且不含 MIT 正文；
 *  3. 治理文档存在：NOTICE、DISCLAIMER.md、SECURITY.md、CONTRIBUTING.md、
 *     CODE_OF_CONDUCT.md、PRIVACY.md、THIRD_PARTY_LICENSES.md、
 *     docs/legal/{license-decision.md,standards-data.md,contribution-audit.md,publish-intent.json}；
 *  4. 根与所有 workspace 包的 `license` 字段 === 根 `license`（SPDX 表达式），
 *     且必须是 `MIT OR Apache-2.0`（改许可时同步改这里的期望值）；
 *  5. NOTICE 与 README 都写了双许可；README 链到 LICENSE / NOTICE /
 *     DISCLAIMER / THIRD_PARTY_LICENSES；
 *  6. 发布意图包（docs/legal/publish-intent.json）的 `files` 含
 *     LICENSE、LICENSE-MIT、LICENSE-APACHE、NOTICE，且 repository（含
 *     directory）、homepage、bugs 齐备；
 *  7. 防漂移：包目录里**已有**的许可副本必须与根逐字一致（未来的 publish 副本）。
 *
 * 不检查（脚本的局限，写在这里免得被误解为"已覆盖"）：
 *  - 第三方组件的版本与许可证字段（要解析 lockfile 并逐包读上游 license），
 *    升级依赖时按 THIRD_PARTY_LICENSES.md §9 手工同步；
 *  - 各包是否真的把许可文件复制进目录（本轮不发布，复制是发布前的人工步骤，
 *    见 docs/legal/license-decision.md §7）。
 *
 * 约定（与仓库其它校验脚本一致）：面对畸形输入不抛异常，报问题并继续。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')

/** 当前期望的 SPDX 表达式。改许可时先改这里，再改全部 package.json。 */
const EXPECTED_SPDX = 'MIT OR Apache-2.0'

/** 发布意图包里必须出现在 `files` 的许可文件。 */
const PACKAGE_LEGAL_FILES = ['LICENSE', 'LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE']

/** 根目录必须存在的文件。 */
const REQUIRED_ROOT_FILES = [
  'LICENSE',
  'LICENSE-MIT',
  'LICENSE-APACHE',
  'NOTICE',
  'DISCLAIMER.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'PRIVACY.md',
  'THIRD_PARTY_LICENSES.md',
  'docs/legal/license-decision.md',
  'docs/legal/standards-data.md',
  'docs/legal/contribution-audit.md',
  'docs/legal/publish-intent.json',
]

const problems = []
const notes = []

/** 读文件，失败返回 null（畸形/缺失都归到问题清单，不抛）。 */
function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** 读 JSON，失败返回 null。 */
function readJson(path) {
  const text = readText(path)
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch (error) {
    problems.push(`${relative(repoRoot, path)}: 不是合法 JSON（${String(error)}）。`)
    return null
  }
}

function fileExists(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

// ── 1. 根文件存在性 ────────────────────────────────────────────────
const rootTexts = new Map()
for (const name of REQUIRED_ROOT_FILES) {
  const path = join(repoRoot, name)
  if (!fileExists(path)) {
    problems.push(`缺少根文件 ${name}（治理文件是发布的必要条件，不能只有代码）。`)
    continue
  }
  const text = readText(path)
  if (text === null || text.trim() === '') {
    problems.push(`${name} 是空文件。`)
    continue
  }
  rootTexts.set(name, text)
}

// ── 2. 许可文本自洽 ────────────────────────────────────────────────
const license = rootTexts.get('LICENSE') ?? ''
const licenseMit = rootTexts.get('LICENSE-MIT') ?? ''
const licenseApache = rootTexts.get('LICENSE-APACHE') ?? ''

if (license !== '') {
  if (!license.includes(EXPECTED_SPDX)) {
    problems.push(`LICENSE 没有写明双许可表达式 "${EXPECTED_SPDX}"：下游无法确定授权范围。`)
  }
  if (!license.includes('MIT License')) {
    problems.push('LICENSE 里找不到 MIT 正文（文件名是 LICENSE 但内容不是双许可说明 + MIT 全文）。')
  }
  if (!license.includes('LICENSE-APACHE')) {
    problems.push('LICENSE 没有指向 LICENSE-APACHE：双许可的另一支没有著落。')
  }
}

const MIT_BODY_START = 'Permission is hereby granted'
if (licenseMit !== '') {
  if (!licenseMit.startsWith('MIT License')) {
    problems.push('LICENSE-MIT 不是 MIT 全文（应以 "MIT License" 开头）。')
  }
  const mitBody = licenseMit.slice(licenseMit.indexOf(MIT_BODY_START))
  if (!mitBody.startsWith(MIT_BODY_START)) {
    problems.push(`LICENSE-MIT 缺少 "${MIT_BODY_START}" 段落。`)
  } else if (license !== '' && !license.includes(mitBody)) {
    problems.push('LICENSE 里的 MIT 正文与 LICENSE-MIT 不一致（两份文本漂移了）。')
  }
}

if (licenseApache !== '') {
  if (!/Apache License\s*\n?\s*Version 2\.0, January 2004/.test(licenseApache)) {
    problems.push('LICENSE-APACHE 不是 Apache License 2.0 全文（缺标题行）。')
  }
  if (!licenseApache.includes('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION')) {
    problems.push('LICENSE-APACHE 缺 Apache-2.0 的条款正文（可能被截断或替换成摘要）。')
  }
  if (licenseApache.includes(MIT_BODY_START)) {
    problems.push('LICENSE-APACHE 里混进了 MIT 正文：两份许可不能混写，否则条款含义不清。')
  }
  if (licenseApache.length < 10000) {
    problems.push(`LICENSE-APACHE 长度异常（${licenseApache.length} 字符，Apache-2.0 全文约 11k）。`)
  }
}

// ── 3. NOTICE / README 的许可表述 ─────────────────────────────────
const noticeText = rootTexts.get('NOTICE') ?? ''
if (noticeText !== '' && !noticeText.includes(EXPECTED_SPDX)) {
  problems.push(`NOTICE 没有写 "${EXPECTED_SPDX}"：分发说明与实际授权不一致。`)
}

const readmeText = rootTexts.get('README.md') ?? readText(join(repoRoot, 'README.md')) ?? ''
if (readmeText === '') {
  problems.push('缺少 README.md。')
} else {
  if (!readmeText.includes(EXPECTED_SPDX)) {
    problems.push(`README 没有写明 "${EXPECTED_SPDX}"：用户从 README 看到的许可与仓库不一致。`)
  }
  for (const link of ['(LICENSE)', '(NOTICE)', '(DISCLAIMER.md)', '(THIRD_PARTY_LICENSES.md)']) {
    if (!readmeText.includes(link)) {
      problems.push(`README 缺少指向 ${link.slice(1, -1)} 的链接（许可/免责/第三方声明必须可点开）。`)
    }
  }
}

// ── 4. 根与各包的 license 字段 ────────────────────────────────────
const rootPkg = readJson(join(repoRoot, 'package.json'))
if (rootPkg === null) {
  problems.push('根 package.json 读不出来。')
} else if (rootPkg.license !== EXPECTED_SPDX) {
  problems.push(`根 package.json 的 license 是 ${JSON.stringify(rootPkg.license)}，期望 "${EXPECTED_SPDX}"。`)
}

/** 收集 workspace 包：[{file, dir, json}]。 */
function collectWorkspacePackages() {
  const out = []
  for (const group of ['packages', 'examples']) {
    let entries
    try {
      entries = readdirSync(join(repoRoot, group))
    } catch {
      problems.push(`没有 ${group}/ 目录：工作区结构变了，检查脚本需要同步。`)
      continue
    }
    for (const entry of entries.sort()) {
      const dir = join(repoRoot, group, entry)
      try {
        if (!statSync(dir).isDirectory()) continue
      } catch {
        continue
      }
      const file = join(dir, 'package.json')
      if (!fileExists(file)) continue
      const json = readJson(file)
      // 坏 JSON 已经在 readJson 里记过问题，这里只跳过它的字段检查。
      out.push({ file, dir, json })
    }
  }
  return out
}

const workspacePackages = collectWorkspacePackages()
if (workspacePackages.length === 0) {
  problems.push('没有找到任何 workspace 包；脚本路径可能不对。')
}

const rootLicense = rootPkg === null ? EXPECTED_SPDX : rootPkg.license
for (const { file, json } of workspacePackages) {
  if (json === null) continue
  const label = relative(repoRoot, file)
  if (json.license !== rootLicense) {
    problems.push(`${label}: license 是 ${JSON.stringify(json.license)}，与根 ${JSON.stringify(rootLicense)} 不一致。`)
  }
}

// ── 5. 发布意图包的文件清单与仓库元数据 ──────────────────────────
const intentPath = join(repoRoot, 'docs/legal/publish-intent.json')
const intent = readJson(intentPath)
const intentNames = new Set()
if (intent === null) {
  problems.push('docs/legal/publish-intent.json 读不出来：无法判断哪些包要发布。')
} else if (!Array.isArray(intent.packages) || intent.packages.length === 0) {
  problems.push('docs/legal/publish-intent.json 的 "packages" 必须是非空数组（哪怕暂不发布，也要写清意图）。')
} else {
  for (const name of intent.packages) intentNames.add(name)
}

const byName = new Map()
for (const entry of workspacePackages) {
  if (entry.json !== null && typeof entry.json.name === 'string') byName.set(entry.json.name, entry)
}
for (const name of intentNames) {
  if (!byName.has(name)) {
    problems.push(`publish-intent.json 列了 ${name}，但工作区里找不到这个包（清单过期）。`)
  }
}

const publicPackages = []
/** 仍是 private 的发布意图包（只提示，不失败：本轮不发布）。 */
const privateStill = new Set()
for (const entry of workspacePackages) {
  const { json, file } = entry
  if (json === null) continue
  const wantsPublish = intentNames.has(json.name) || json.private !== true
  if (!wantsPublish) continue
  publicPackages.push(entry)
  const label = relative(repoRoot, file)

  const files = Array.isArray(json.files) ? json.files : null
  if (files === null) {
    problems.push(`${label}: 发布意图包必须有 "files"，且包含 ${PACKAGE_LEGAL_FILES.join(' / ')}。`)
  } else {
    for (const wanted of PACKAGE_LEGAL_FILES) {
      if (!files.includes(wanted)) {
        problems.push(
          `${label}: "files" 缺 "${wanted}"；npm 只会打包列出的内容，漏了它下游就拿不到许可文本。`,
        )
      }
    }
  }

  if (json.repository === undefined) {
    problems.push(`${label}: 缺 "repository"（含 directory），npm 页面会指不回源码位置。`)
  } else {
    if (typeof json.repository !== 'object' || json.repository === null) {
      problems.push(`${label}: "repository" 必须是对象（这样才能写 directory）。`)
    } else if (typeof json.repository.directory !== 'string' || json.repository.directory === '') {
      problems.push(`${label}: "repository.directory" 缺失（monorepo 里必须指明包目录）。`)
    }
  }
  if (json.homepage === undefined) problems.push(`${label}: 缺 "homepage"。`)
  if (json.bugs === undefined) problems.push(`${label}: 缺 "bugs"。`)

  if (json.private === true) privateStill.add(label)
}

// ── 6. 防漂移：已存在的包内许可副本必须与根一致 ──────────────────
const rootLicenseFiles = new Map()
for (const name of ['LICENSE', 'LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE']) {
  const text = rootTexts.get(name) ?? readText(join(repoRoot, name))
  if (text !== null && text !== undefined) rootLicenseFiles.set(name, text)
}
for (const { dir } of workspacePackages) {
  for (const name of rootLicenseFiles.keys()) {
    const copyPath = join(dir, name)
    if (!fileExists(copyPath)) continue
    const copy = readText(copyPath)
    if (copy !== rootLicenseFiles.get(name)) {
      problems.push(`${relative(repoRoot, copyPath)}: 与根 ${name} 不一致（发布副本必须逐字复制）。`)
    }
  }
}

// ── 输出 ──────────────────────────────────────────────────────────
for (const note of notes) console.log(`提示：${note}`)
if (privateStill.size > 0) {
  console.log(
    `提示：${privateStill.size} 个发布意图包仍是 "private": true（发布前需去掉，本轮不发布）。`,
  )
}

if (problems.length > 0) {
  console.error(`\n合规检查失败（${problems.length} 项）：`)
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}

console.log(
  `合规检查通过：3 份许可文本 + ${REQUIRED_ROOT_FILES.length - 3} 个治理文件，` +
    `${workspacePackages.length} 个 workspace 包的 license 与根一致（${EXPECTED_SPDX}），` +
    `${publicPackages.length} 个发布意图包的 files/repository 齐备。`,
)
