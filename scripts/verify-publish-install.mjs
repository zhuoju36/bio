#!/usr/bin/env node
/**
 * 发布预检：**先装一遍再发布**。
 *
 * ## 为什么需要这个脚本
 *
 * 0.1.0 的真实事故：`scripts/publish-npm.mjs` 对"registry 上已存在同名同版本"
 * 直接跳过，而版本号没有 bump。于是同一批发布里，先发的几个包是新代码，后发的
 * 包因为在 npm 上已有 0.1.0 被跳过、仍是旧代码——bio-server 的 0.1.0 tarball
 * import 了 bio-struct-analysis 在 0.1.0 里并不存在的导出，安装后启动即崩。
 * npm 版本不可覆盖，0.1.0 永久坏掉。
 *
 * 这类问题只靠 `pnpm pack --dry-run` 看不出来：manifest 合法、tarball 能生成，
 * 坏在"这些 tarball 互相装起来还能不能 import"。所以本脚本把发布物**真装进一个
 * 干净项目**，再按用户安装后的路径跑 CLI 与逐包 import。
 *
 * ## 检查项
 *
 *  1. publishable workspace 包（`packages/` 与 `examples/` 下非 private，判定与
 *     `publish-npm.mjs` 一致）的 version 必须都等于 root version；
 *  2. 构建产物齐全（缺 `dist/` 时自动 `pnpm run build`，可用 `--no-build` 禁止）；
 *  3. `pnpm pack` 每个包，读 tarball 内的 package.json：
 *       - 不允许残留 `workspace:` 依赖（pnpm 应已替换为具体版本）；
 *       - tarball 必须包含各 exports / bin 指向的入口文件；
 *  4. 在临时干净项目里 `npm install` 全部 tarball；
 *  5. 用安装后的路径验证：
 *       a) `node node_modules/@building-in-one/bio/dist/cli.js --version` exit 0；
 *       b) 逐包 `import()` 入口（bio-server 没有 "." 导出，改加载其集成入口
 *          `dist/src/definitions.js`——0.1.0 事故正是这个模块 import 了缺失导出；
 *          直接 import `dist/server.js` 会真的监听端口，不能用于预检）；
 *  6. 任一步失败都打印缺失导出 / 堆栈，exit 1。
 *
 * ## 用法
 *
 *   node scripts/verify-publish-install.mjs
 *   node scripts/verify-publish-install.mjs --keep      # 保留临时目录便于排查
 *   node scripts/verify-publish-install.mjs --offline   # npm install --offline（用本地缓存）
 *   node scripts/verify-publish-install.mjs --no-build  # 缺构建产物直接失败，不自动 build
 *
 * 依赖：Node >= 24、pnpm、npm、`tar`（解 tarball 读 manifest；CI ubuntu 自带）。
 * 网络：需要 npm registry 解析外部依赖（three / cordis / opencascade.js 等）；
 * 受限环境用 `--offline`，前提是这些包已在 npm 缓存里。
 */

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const workspaceRoots = [join(repoRoot, 'packages'), join(repoRoot, 'examples')]

const argv = process.argv.slice(2)
const keep = argv.includes('--keep')
const offline = argv.includes('--offline')
const noBuild = argv.includes('--no-build')

/**
 * `@building-in-one/bio-server` 没有 "." 导出，且它的 `dist/server.js` 顶层就会
 * `server.listen()`。预检要验证的是**安装后的模块链接**，不是启动服务，所以改
 * 加载它的集成入口：0.1.0 的缺失导出正是从 `dist/src/definitions.js` 抛出来的。
 */
const INTEGRATION_HUB = {
  '@building-in-one/bio-server': 'dist/src/definitions.js',
}

const failures = []

function fail(message) {
  failures.push(message)
}

function printFailures(title) {
  if (failures.length === 0) return false
  console.error(`\n❌ ${title}（${failures.length} 项）`)
  for (const failure of failures) {
    console.error(`\n---\n${failure}`)
  }
  return true
}

/** 与 publish-npm.mjs 相同的判定：packages/、examples/ 下非 private 的 package.json。 */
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
      if (typeof pkg.name !== 'string' || pkg.name.length === 0) {
        fail(`${pkgPath}: 缺少 package name，无法发布/安装`)
        continue
      }
      byName.set(pkg.name, { name: pkg.name, version: pkg.version, dir, pkg })
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** 递归收集 exports / types / bin 里的文件入口（跳过通配符目标）。 */
function collectEntryTargets(pkg) {
  const targets = new Set()
  const add = (value) => {
    if (typeof value !== 'string') return
    if (!value.startsWith('./')) return
    if (value.includes('*')) return
    targets.add(value.slice(2))
  }
  const walk = (value) => {
    if (typeof value === 'string') {
      add(value)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) walk(item)
    }
  }

  walk(pkg.exports)
  walk(pkg.types)
  if (typeof pkg.bin === 'string') add(pkg.bin)
  else if (pkg.bin && typeof pkg.bin === 'object') walk(pkg.bin)
  return [...targets].sort()
}

function requiredArtifacts(entry) {
  const targets = new Set(collectEntryTargets(entry.pkg))
  const hub = INTEGRATION_HUB[entry.name]
  if (hub) targets.add(hub)
  return [...targets].sort()
}

function missingArtifacts(packages) {
  const missing = []
  for (const entry of packages) {
    for (const target of requiredArtifacts(entry)) {
      if (!existsSync(join(entry.dir, target))) missing.push(`${entry.name}: ${target}`)
    }
  }
  return missing
}

function runCapture(command, args, options) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 15 * 60 * 1000,
    ...options,
  })
}

function tail(text, maxLines = 40) {
  if (!text) return ''
  const lines = text.trimEnd().split('\n')
  return lines.slice(-maxLines).join('\n')
}

function slugify(name) {
  return name.replace(/^@/, '').replace(/\//g, '-')
}

function readPackedManifest(tarball, extractRoot) {
  mkdirSync(extractRoot, { recursive: true })
  const tar = runCapture('tar', ['-xzf', tarball, '-C', extractRoot], { cwd: repoRoot })
  if (tar.status !== 0) {
    throw new Error(`解 tarball 失败（${tarball}）：\n${tail(`${tar.stdout}\n${tar.stderr}`)}`)
  }
  return JSON.parse(readFileSync(join(extractRoot, 'package', 'package.json'), 'utf8'))
}

function dependencyFields(pkg) {
  return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
}

function checkPackedManifest(entry, manifest, extractedPackageDir) {
  const problems = []
  if (manifest.name !== entry.name) {
    problems.push(`tarball manifest name=${manifest.name}，期望 ${entry.name}`)
  }
  if (manifest.version !== entry.version) {
    problems.push(`tarball manifest version=${manifest.version}，期望 ${entry.version}`)
  }

  for (const field of dependencyFields(manifest)) {
    const deps = manifest[field]
    if (!deps || typeof deps !== 'object') continue
    for (const [depName, spec] of Object.entries(deps)) {
      if (typeof spec === 'string' && spec.startsWith('workspace:')) {
        problems.push(
          `${field}.${depName}=${spec} 残留 workspace: 协议——发布包在 npm 上无法安装`,
        )
      }
    }
  }

  for (const target of requiredArtifacts(entry)) {
    if (!existsSync(join(extractedPackageDir, target))) {
      problems.push(`tarball 缺少入口文件 ${target}（files 白名单或构建产物缺失？）`)
    }
  }

  return problems
}

function buildIfNeeded(packages) {
  let missing = missingArtifacts(packages)
  if (missing.length === 0) {
    console.log('✓ 构建产物齐全')
    return true
  }

  if (noBuild) {
    fail(
      `构建产物缺失 ${missing.length} 个，且指定了 --no-build：\n` +
        missing.map((item) => `  - ${item}`).join('\n') +
        '\n请先运行 `pnpm run build`。',
    )
    return false
  }

  console.log(`… 构建产物缺失 ${missing.length} 个，先执行 pnpm run build`)
  const build = spawnSync('pnpm', ['run', 'build'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  })
  if (build.status !== 0) {
    fail(`pnpm run build 失败（exit=${build.status ?? 'null'}）`)
    return false
  }

  missing = missingArtifacts(packages)
  if (missing.length > 0) {
    fail(
      `pnpm run build 之后仍有构建产物缺失：\n` +
        missing.map((item) => `  - ${item}`).join('\n'),
    )
    return false
  }
  console.log('✓ 构建产物齐全')
  return true
}

/**
 * 安装后逐包 import 的目标。
 *
 * - 有 "." 导出：直接 import 包名——同时验证 exports 映射与安装位置；
 * - bio-server：按文件路径加载集成入口（见 INTEGRATION_HUB 注释）；
 * - 其它没有 "." 导出的包：加载第一个导出目标文件（当前只有 bio-server 属于
 *   这一类，保留兜底分支是为了新增包时不会静默跳过）。
 */
function importTarget(entry, consumerDir) {
  const pkg = entry.pkg
  const hasRootExport =
    pkg.exports !== null &&
    typeof pkg.exports === 'object' &&
    Object.prototype.hasOwnProperty.call(pkg.exports, '.')
  if (hasRootExport) return entry.name

  const hub = INTEGRATION_HUB[entry.name]
  if (hub) {
    return pathToFileURL(join(consumerDir, 'node_modules', entry.name, hub)).href
  }

  const targets = collectEntryTargets(pkg)
  if (targets.length > 0) {
    return pathToFileURL(join(consumerDir, 'node_modules', entry.name, targets[0])).href
  }
  return entry.name
}

function runImportProbe(specifier, consumerDir) {
  // 用子进程隔离：单个包的模块级副作用 / 未释放句柄不会污染其它包，也能超时。
  // fs.writeSync 保证失败堆栈在 process.exit() 前落盘（管道上的 console 可能丢）。
  const script = `
    import { writeSync } from 'node:fs'
    try {
      await import(${JSON.stringify(specifier)})
    } catch (error) {
      writeSync(2, (error && error.stack ? error.stack : String(error)) + '\\n')
      process.exit(1)
    }
    process.exit(0)
  `
  return runCapture(process.execPath, ['--input-type=module', '-e', script], {
    cwd: consumerDir,
    env: process.env,
    timeout: 2 * 60 * 1000,
  })
}

function main() {
  const rootPkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
  const rootVersion = rootPkg.version
  const packages = loadPublishablePackages()

  console.log(
    `[verify-publish] workspace ${rootVersion}，publishable 包 ${packages.length} 个（packages/ + examples/，非 private）`,
  )

  // ---- 1. 版本一致 -----------------------------------------------------------
  const versionMismatches = packages.filter((entry) => entry.version !== rootVersion)
  if (versionMismatches.length > 0) {
    fail(
      `以下包 version 与 root (${rootVersion}) 不一致——发布前必须全部 bump 到同一版本：\n` +
        versionMismatches
          .map((entry) => `  - ${entry.name}@${entry.version}`)
          .join('\n'),
    )
    printFailures('版本一致性检查失败')
    return 1
  }
  console.log(`✓ 版本一致：全部 ${packages.length} 个包 == ${rootVersion}`)

  // ---- 2. 构建产物 -----------------------------------------------------------
  if (!buildIfNeeded(packages)) {
    printFailures('构建产物检查失败')
    return 1
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'bio-verify-publish-'))
  const packDir = join(tempRoot, 'tarballs')
  const unpackDir = join(tempRoot, 'unpacked')
  const consumerDir = join(tempRoot, 'consumer')
  mkdirSync(packDir, { recursive: true })
  mkdirSync(unpackDir, { recursive: true })
  mkdirSync(consumerDir, { recursive: true })

  const tarballs = []
  try {
    // ---- 3. pack + tarball manifest ----------------------------------------
    console.log(`… 打包 ${packages.length} 个包到临时目录`)
    for (const entry of packages) {
      const slug = slugify(entry.name)
      const tarball = join(packDir, `${slug}-${entry.version}.tgz`)
      const packed = runCapture('pnpm', ['pack', '--out', tarball], {
        cwd: entry.dir,
        env: process.env,
      })
      if (packed.status !== 0) {
        fail(
          `pnpm pack 失败：${entry.name}@${entry.version}（exit=${packed.status ?? 'null'}）\n` +
            tail(`${packed.stdout}\n${packed.stderr}`),
        )
        continue
      }
      if (!existsSync(tarball)) {
        fail(`pnpm pack 报告成功但找不到 tarball：${tarball}`)
        continue
      }

      let manifest
      try {
        manifest = readPackedManifest(tarball, join(unpackDir, slug))
      } catch (error) {
        fail(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }

      const problems = checkPackedManifest(entry, manifest, join(unpackDir, slug, 'package'))
      if (problems.length > 0) {
        fail(
          `${entry.name}@${entry.version} 的 tarball 不合法：\n` +
            problems.map((problem) => `  - ${problem}`).join('\n'),
        )
        continue
      }
      tarballs.push(tarball)
    }

    if (failures.length > 0) {
      printFailures('tarball 检查失败')
      return 1
    }
    console.log(`✓ ${tarballs.length} 个 tarball：无 workspace: 依赖，入口文件齐全`)

    // ---- 4. 干净项目安装 ----------------------------------------------------
    console.log('… 在临时干净项目里安装全部 tarball')
    writeFileSync(
      join(consumerDir, 'package.json'),
      `${JSON.stringify(
        { name: 'bio-publish-verify-consumer', private: true, version: '0.0.0', type: 'module' },
        null,
        2,
      )}\n`,
    )
    const installArgs = [
      'install',
      '--no-audit',
      '--no-fund',
      '--ignore-scripts',
      '--no-save',
      '--loglevel=error',
    ]
    if (offline) installArgs.push('--offline')
    installArgs.push(...tarballs)
    const installed = runCapture('npm', installArgs, {
      cwd: consumerDir,
      env: process.env,
      timeout: 20 * 60 * 1000,
    })
    if (installed.status !== 0) {
      fail(
        `npm install 失败（exit=${installed.status ?? 'null'}）：\n` +
          tail(`${installed.stdout}\n${installed.stderr}`, 80),
      )
      printFailures('干净项目安装失败')
      return 1
    }

    const installMismatches = []
    for (const entry of packages) {
      const installedPkgPath = join(consumerDir, 'node_modules', entry.name, 'package.json')
      if (!existsSync(installedPkgPath)) {
        installMismatches.push(`${entry.name}: 安装后不存在`)
        continue
      }
      const installedPkg = JSON.parse(readFileSync(installedPkgPath, 'utf8'))
      if (installedPkg.version !== rootVersion) {
        installMismatches.push(
          `${entry.name}: 安装到 ${installedPkg.version}，期望 ${rootVersion}（是否从 registry 装了旧版？）`,
        )
      }
    }
    if (installMismatches.length > 0) {
      fail(
        `安装结果与本地 tarball 不一致：\n` +
          installMismatches.map((item) => `  - ${item}`).join('\n'),
      )
      printFailures('安装结果校验失败')
      return 1
    }
    console.log(`✓ npm install 成功，${packages.length} 个包均为 ${rootVersion}`)

    // ---- 5a. CLI 冒烟 -------------------------------------------------------
    const cliEntry = join(consumerDir, 'node_modules', '@building-in-one', 'bio', 'dist', 'cli.js')
    const cli = runCapture(process.execPath, [cliEntry, '--version'], {
      cwd: consumerDir,
      env: process.env,
      timeout: 60 * 1000,
    })
    if (cli.status !== 0) {
      fail(
        `安装后的 CLI --version 失败（exit=${cli.status ?? 'null'}）：\n` +
          tail(`${cli.stdout}\n${cli.stderr}`),
      )
    } else if (!cli.stdout.includes(rootVersion)) {
      fail(
        `安装后的 CLI --version 输出不含 ${rootVersion}（stdout=${JSON.stringify(cli.stdout.trim())}）`,
      )
    } else {
      console.log(`✓ CLI 冒烟：bio --version → ${cli.stdout.trim()}`)
    }

    // ---- 5b. 逐包 import ----------------------------------------------------
    console.log(`… 逐个 import ${packages.length} 个包的入口`)
    for (const entry of packages) {
      const specifier = importTarget(entry, consumerDir)
      const probe = runImportProbe(specifier, consumerDir)
      if (probe.status !== 0) {
        fail(
          `import 入口失败：${entry.name} → ${specifier}` +
            (probe.error ? `（${probe.error.message}）` : '') +
            `\n${tail(`${probe.stdout}\n${probe.stderr}`)}`,
        )
      }
    }
    if (failures.length > 0) {
      printFailures('入口加载失败')
      return 1
    }
    console.log(`✓ 入口加载：${packages.length}/${packages.length} 个包可 import`)

    console.log(
      `\n✅ [verify-publish] 全部通过：${packages.length} 个 tarball 可安装、CLI 可运行、入口可加载（workspace ${rootVersion}）`,
    )
    return 0
  } finally {
    if (keep) {
      console.log(`\n[verify-publish] --keep：临时目录保留在 ${tempRoot}`)
    } else {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  }
}

let exitCode = 1
try {
  exitCode = main()
} catch (error) {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error))
  exitCode = 1
}
process.exit(exitCode)
