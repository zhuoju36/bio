#!/usr/bin/env node
/**
 * 串行按拓扑顺序发布公开 workspace 包到 npm，内置：
 *  1. 拓扑排序（基础包永远先于依赖它的包发布）；
 *  2. 查询 registry 自动跳过已发布的同版本包（幂等断点续发）；
 *  3. 包间固定间隔（默认 3s，防触发突发限流）；
 *  4. 遇到 HTTP 429 / rate limit 自动指数退避重试。
 *
 * 用法：
 *   node scripts/publish-npm.mjs --tag latest [--dry-run] [--provenance] [--delay 3]
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const workspaceRoots = [join(repoRoot, 'packages'), join(repoRoot, 'examples')]
const REGISTRY = (process.env.NPM_REGISTRY || 'https://registry.npmjs.org').replace(/\/+$/, '')

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const provenance = args.includes('--provenance') && !dryRun

function getFlagValue(flag, fallback) {
  const idx = args.indexOf(flag)
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback
}

const distTag = getFlagValue('--tag', 'latest')
const delaySec = Number(getFlagValue('--delay', dryRun ? '0' : '3'))
const retryDelaysSec = [30, 60, 120, 180]

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function loadPublishablePackages() {
  const byName = new Map()
  for (const rootDir of workspaceRoots) {
    if (!existsSync(rootDir)) continue
    for (const dirName of readdirSync(rootDir).sort()) {
      const dir = join(rootDir, dirName)
      const pkgPath = join(dir, 'package.json')
      if (!existsSync(pkgPath)) continue
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
      if (pkg.private === true) continue
      byName.set(pkg.name, { name: pkg.name, version: pkg.version, dir, pkg })
    }
  }

  // Kahn 拓扑排序（同层按包名字母序保证确定性）
  const inDegree = new Map()
  const dependents = new Map()
  for (const name of byName.keys()) {
    inDegree.set(name, 0)
    dependents.set(name, [])
  }

  for (const [name, entry] of byName.entries()) {
    const allDeps = {
      ...entry.pkg.dependencies,
      ...entry.pkg.peerDependencies,
      ...entry.pkg.optionalDependencies,
    }
    for (const depName of Object.keys(allDeps)) {
      if (byName.has(depName) && depName !== name) {
        inDegree.set(name, (inDegree.get(name) ?? 0) + 1)
        dependents.get(depName).push(name)
      }
    }
  }

  const queue = [...inDegree.entries()]
    .filter(([, deg]) => deg === 0)
    .map(([name]) => name)
    .sort()

  const ordered = []
  while (queue.length > 0) {
    const current = queue.shift()
    ordered.push(byName.get(current))
    for (const next of dependents.get(current)) {
      const deg = inDegree.get(next) - 1
      inDegree.set(next, deg)
      if (deg === 0) {
        queue.push(next)
        queue.sort()
      }
    }
  }

  if (ordered.length !== byName.size) {
    const remaining = [...byName.keys()].filter((n) => !ordered.some((o) => o.name === n))
    throw new Error(`检测到包循环依赖，无法拓扑排序：${remaining.join(', ')}`)
  }
  return ordered
}

async function isAlreadyPublished(name, version) {
  const url = `${REGISTRY}/${encodeURIComponent(name)}`
  const maxAttempts = 3
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/vnd.npm.install-v1+json' },
      })
      if (res.status === 404) return false
      if (res.ok) {
        const data = await res.json()
        return Boolean(
          data.versions && Object.prototype.hasOwnProperty.call(data.versions, version),
        )
      }
      // 5xx / 429 属于瞬态故障，不能误判为"包不存在"而盲目发布。
      if (attempt < maxAttempts && (res.status >= 500 || res.status === 429)) {
        await sleep(attempt * 2000)
        continue
      }
      throw new Error(`查询 npm registry 失败（HTTP ${res.status}）：${name}@${version}`)
    } catch (error) {
      if (attempt < maxAttempts) {
        await sleep(attempt * 2000)
        continue
      }
      throw new Error(
        `查询 npm registry 网络异常（${name}@${version}）：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return false
}

function runPublish(entry) {
  const cmdArgs = [
    '--dir',
    entry.dir,
    'publish',
    '--access',
    'public',
    '--tag',
    distTag,
    '--no-git-checks',
  ]
  if (dryRun) cmdArgs.push('--dry-run')
  if (provenance) cmdArgs.push('--provenance')

  const result = spawnSync('pnpm', cmdArgs, {
    cwd: repoRoot,
    encoding: 'utf8',
    env: process.env,
  })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)

  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
  const isRateLimited =
    /E429|429 Too Many Requests|rate limit/i.test(combined)
  return { status: result.status ?? 1, isRateLimited }
}

async function main() {
  const packages = loadPublishablePackages()
  console.log(
    `[publish-npm] 共 ${packages.length} 个公开包，模式=${dryRun ? 'dry-run' : 'publish'}，tag=${distTag}，间隔=${delaySec}s`,
  )

  let published = 0
  let skipped = 0

  for (let i = 0; i < packages.length; i++) {
    const entry = packages[i]
    const label = `[${i + 1}/${packages.length}] ${entry.name}@${entry.version}`

    if (await isAlreadyPublished(entry.name, entry.version)) {
      console.log(`⏭️  ${label} 已在 npm 存在，跳过`)
      skipped++
      continue
    }

    let ok = false
    for (let attempt = 0; attempt <= retryDelaysSec.length; attempt++) {
      console.log(`📦 ${label}${attempt > 0 ? `（第 ${attempt} 次重试）` : ''}`)
      const res = runPublish(entry)
      if (res.status === 0) {
        ok = true
        published++
        break
      }
      if (res.isRateLimited && attempt < retryDelaysSec.length) {
        const waitSec = retryDelaysSec[attempt]
        console.warn(`⏳ ${label} 触发 npm 429 限流，等待 ${waitSec}s 后重试...`)
        await sleep(waitSec * 1000)
        continue
      }
      console.error(`❌ ${label} 发布失败（exit=${res.status}）`)
      process.exit(res.status || 1)
    }

    if (ok && delaySec > 0 && i < packages.length - 1) {
      await sleep(delaySec * 1000)
    }
  }

  console.log(
    `\n✅ [publish-npm] 完成：本次${dryRun ? '演练' : '发布'} ${published} 个，跳过已存在 ${skipped} 个，总计 ${packages.length} 个。`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
