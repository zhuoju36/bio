#!/usr/bin/env node
/**
 * 发布依赖闭包门禁：publishable 包的运行时依赖不能指向 private workspace 包。
 *
 * 原因：`publish-npm.mjs` 只发布非 private 包；如果公开运行包含的
 * `dependencies` / `peerDependencies` / `optionalDependencies` 里引用了
 * 一个 private workspace 包，`pnpm pack` 会把 `workspace:*` 改写成该 private
 * 包的版本，但 npm 上并不存在这个版本，用户安装即 404。仅 bump private 包
 * 版本号不会修复发布闭包。
 *
 * devDependencies 不检查：npm 消费者不会安装它们（例如 server 的开发/测试
 * 依赖里有 private 插件，但这不是发布包的可安装依赖）。
 *
 * 用法：
 *   node scripts/check-publish-dependencies.mjs
 *   node scripts/check-publish-dependencies.mjs --root <repo-root>
 *
 * 退出码：0 = 依赖闭包含法；1 = 存在违规；2 = 参数/目录错误。
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const argv = process.argv.slice(2)
const rootIndex = argv.indexOf('--root')
if (rootIndex !== -1 && argv[rootIndex + 1] === undefined) {
  console.error('[publish-deps] --root 需要一个目录参数')
  process.exit(2)
}
const repoRoot = resolve(
  rootIndex === -1
    ? fileURLToPath(new URL('..', import.meta.url))
    : argv[rootIndex + 1],
)
const workspaceRoots = [join(repoRoot, 'packages'), join(repoRoot, 'examples')]
const runtimeFields = ['dependencies', 'peerDependencies', 'optionalDependencies']

/** 读取一个 workspace 根的顶层包；与 publish-npm / 版本门禁使用同一口径。 */
function loadPackages(rootDir) {
  const entries = []
  if (!existsSync(rootDir)) return entries
  for (const dirName of readdirSync(rootDir).sort()) {
    const file = join(rootDir, dirName, 'package.json')
    if (!existsSync(file)) continue
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof pkg.name !== 'string' || pkg.name === '') {
      throw new Error(`包缺少 name：${relative(repoRoot, file)}`)
    }
    entries.push({ name: pkg.name, pkg, file: relative(repoRoot, file) })
  }
  return entries
}

let allPackages
try {
  allPackages = workspaceRoots.flatMap(loadPackages)
} catch (error) {
  console.error(`[publish-deps] 读取包清单失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

const byName = new Map()
for (const entry of allPackages) {
  if (byName.has(entry.name)) {
    console.error(`[publish-deps] workspace 包名重复：${entry.name}（${byName.get(entry.name).file} 与 ${entry.file}）`)
    process.exit(1)
  }
  byName.set(entry.name, entry)
}

const publishable = allPackages.filter((entry) => entry.pkg.private !== true)
const privateNames = new Set(
  allPackages.filter((entry) => entry.pkg.private === true).map((entry) => entry.name),
)
const offenders = []

for (const entry of publishable) {
  for (const field of runtimeFields) {
    const dependencies = entry.pkg[field]
    if (dependencies === null || typeof dependencies !== 'object' || Array.isArray(dependencies)) continue
    for (const [dependencyName, specifier] of Object.entries(dependencies)) {
      const target = byName.get(dependencyName)
      if (target === undefined) {
        // workspace: 指向一个不存在的本地包：pack 后也不会变成可安装依赖。
        if (typeof specifier === 'string' && specifier.startsWith('workspace:')) {
          offenders.push({
            kind: 'missing-workspace-target',
            package: entry,
            field,
            dependencyName,
            specifier,
          })
        }
        continue
      }
      if (privateNames.has(dependencyName)) {
        offenders.push({
          kind: 'private-runtime-dependency',
          package: entry,
          field,
          dependencyName,
          specifier,
          target,
        })
      }
    }
  }
}

if (offenders.length === 0) {
  console.log(
    `[publish-deps] ✓ publishable 包 ${publishable.length} 个，运行时依赖闭包未引用 private workspace 包` +
      `（另有 ${allPackages.length - publishable.length} 个 private 包）`,
  )
  process.exit(0)
}

console.error('[publish-deps] ❌ publishable 包存在不可发布的运行时依赖：')
for (const item of offenders) {
  if (item.kind === 'missing-workspace-target') {
    console.error(
      `  - ${item.package.name}@${item.package.pkg.version} 的 ${item.field}.${item.dependencyName}` +
        ` = ${item.specifier}，但 workspace 中没有这个包`,
    )
    continue
  }
  console.error(
    `  - ${item.package.name}@${item.package.pkg.version} 的 ${item.field}.${item.dependencyName}` +
      ` → ${item.target.name}@${item.target.pkg.version}（private）`,
  )
}
console.error(
  '\n修复方向：让目标包可发布并在 npm 上先发布（去掉 private、版本对齐、加入发布清单），' +
    '或从公开包移除对该 private 包的运行时依赖。仅 bump private 版本号不够。',
)
process.exit(1)
