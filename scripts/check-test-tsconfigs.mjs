#!/usr/bin/env node
/**
 * 防回归：**每个 tsconfig.test.json 都必须真的把测试文件纳入编译**。
 *
 * 背景（2026-11-23 发现）：packages/<pkg>/tsconfig.test.json 通过 extends
 * 继承包的 tsconfig.json，而后者用 exclude 把测试文件排除在 tsc -b 之外。
 * extends 里只覆盖 include **不会**清掉继承来的 exclude——于是
 * pnpm run typecheck 对大多数包的测试文件**什么都不检查**：测试里的类型错误
 * 只在运行时才暴露（node --test 用类型擦除，不做类型检查）。
 *
 * 这个脚本在 pnpm run typecheck 之前跑，断言：
 *  1. 配置存在；
 *  2. exclude 是空数组（显式清掉继承的排除，而不是"碰巧没排除"）；
 *  3. include 非空且覆盖 src 下的 .ts（测试都在 src 下）。
 *
 * 不抛异常之外的副作用、不读网络；路径相对仓库根（脚本所在目录的上一级）。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')

/** 收集根目录下 packages 与 examples 里的 tsconfig.test.json。 */
function collectConfigs() {
  const configs = []
  for (const group of ['packages', 'examples']) {
    const base = join(repoRoot, group)
    let entries
    try {
      entries = readdirSync(base)
    } catch {
      continue
    }
    for (const entry of entries) {
      const dir = join(base, entry)
      try {
        if (!statSync(dir).isDirectory()) continue
      } catch {
        continue
      }
      const configPath = join(dir, 'tsconfig.test.json')
      try {
        if (statSync(configPath).isFile()) configs.push(configPath)
      } catch {
        // 没有测试配置：不是错误（例如纯数据包）。
      }
    }
  }
  return configs.sort()
}

const problems = []
const configs = collectConfigs()
if (configs.length === 0) {
  problems.push('没有找到任何 tsconfig.test.json；脚本路径可能不对。')
}

for (const configPath of configs) {
  const label = relative(repoRoot, configPath)
  let config
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch (error) {
    problems.push(`${label}: 不是合法 JSON（${String(error)}）。`)
    continue
  }
  const exclude = config.exclude
  if (!Array.isArray(exclude) || exclude.length !== 0) {
    problems.push(
      `${label}: "exclude" 必须是空数组（实际 ${JSON.stringify(exclude)}）。` +
        '继承来的 exclude 会静默把测试文件排除出类型检查；' +
        '请显式写 "exclude": []，让测试文件真的被检查。',
    )
  }
  const include = config.include
  if (!Array.isArray(include) || include.length === 0) {
    problems.push(`${label}: "include" 不能为空。`)
    continue
  }
  const joined = include.join(' ')
  if (!joined.includes('src') || !joined.includes('.ts')) {
    problems.push(
      `${label}: "include"=${JSON.stringify(include)} 没有覆盖 src 下的 .ts 文件；` +
        '测试文件都在 src 下，必须被纳入。',
    )
  }
}

try {
  const rootPkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
  const typecheckCmd = typeof rootPkg?.scripts?.typecheck === 'string' ? rootPkg.scripts.typecheck : ''
  for (const configPath of configs) {
    const label = relative(repoRoot, configPath).replaceAll('\\', '/')
    if (!typecheckCmd.includes(label)) {
      problems.push(`package.json: scripts.typecheck 遗漏了 ${label}，导致 CI 跳过该包测试类型检查。`)
    }
  }
} catch (error) {
  problems.push(`package.json: 读取 scripts.typecheck 失败（${String(error)}）。`)
}

if (problems.length > 0) {
  console.error(`tsconfig.test.json 检查失败（${problems.length} 项）：`)
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}

console.log(`tsconfig.test.json 检查通过：${configs.length} 个配置都 include 测试且 exclude 为空。`)
