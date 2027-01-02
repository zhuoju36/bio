#!/usr/bin/env node
/**
 * 打包准备脚本：
 *  1. 清理并生成 `packages/bio-desktop/stage/` 暂存目录；
 *  2. 装配极简 Electron 主进程壳子到 `stage/app/`（`dist/` + `build/` + 扁平化的本体更新依赖）；
 *  3. 通过 `pnpm deploy --prod --legacy` 展平并部署 `@building-in-one/bio-server` 到 `stage/resources/server/`；
 *  4. 同样方式预置默认三维建模 Bundle `@building-in-one/bio-bundle-modeling` 到 `stage/resources/bundled-bundles/`，
 *     保证无网首次双开即可直接工作，同时后续仍可在「设置 → Bundle」按需增删更新。
 */

import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(scriptDir, '..')
const repoRoot = resolve(packageRoot, '../..')

/**
 * 为 Windows `cmd.exe` 引用单个参数。
 *
 * `execFileSync(..., { shell: true })` 在 Windows 上会把参数直接用空格拼接后交给
 * cmd.exe，带空格的路径（例如用户名含空格时的仓库路径）会被拆成多个参数。
 * 这里按需整体加双引号；`"`、换行、NUL 与 `%` 在 cmd.exe 中无法在引号内安全
 * 传递，直接拒绝而不是冒险拼出错误命令。
 */
export function quoteWindowsShellArg(value) {
  if (typeof value !== 'string') throw new TypeError('Windows shell 参数必须是字符串')
  if (/["\r\n\0%]/.test(value)) {
    throw new Error(`拒绝向 cmd.exe 传递含不安全字符的参数：${JSON.stringify(value)}`)
  }
  if (value === '') return '""'
  if (!/[\s&|<>^()!]/.test(value)) return value
  return `"${value}"`
}

/** 返回当前平台下安全调用 pnpm 的命令与参数。 */
export function pnpmInvocation(args, platform = process.platform) {
  if (platform !== 'win32') {
    return { command: 'pnpm', args: [...args], shell: false }
  }
  return {
    command: 'pnpm.cmd',
    args: args.map((arg) => quoteWindowsShellArg(arg)),
    shell: true,
  }
}

function main() {
const argv = process.argv.slice(2)
const versionIndex = argv.indexOf('--version')
const versionOverride =
  (versionIndex !== -1 ? argv[versionIndex + 1] : undefined)?.trim() ||
  process.env['BIO_DESKTOP_VERSION']?.trim()

const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
const version = versionOverride || pkg.version

const distDir = join(packageRoot, 'dist')
if (!existsSync(join(distDir, 'main.js')) || !existsSync(join(distDir, 'preload.cjs'))) {
  throw new Error('[bio-desktop] 缺少构建产物，请先执行 `pnpm run build`。')
}

const stageRoot = join(packageRoot, 'stage')
const appStage = join(stageRoot, 'app')
const serverStage = join(stageRoot, 'resources', 'server')
const bundleStage = join(
  stageRoot,
  'resources',
  'bundled-bundles',
  'node_modules',
  '@building-in-one',
  'bio-bundle-modeling',
)

rmSync(stageRoot, { recursive: true, force: true })
mkdirSync(appStage, { recursive: true })
mkdirSync(dirname(bundleStage), { recursive: true })

cpSync(distDir, join(appStage, 'dist'), { recursive: true })
cpSync(join(packageRoot, 'build'), join(appStage, 'build'), { recursive: true })

for (const legalFile of ['LICENSE', 'LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE', 'THIRD_PARTY_LICENSES.md']) {
  const src = join(repoRoot, legalFile)
  if (existsSync(src)) {
    cpSync(src, join(appStage, legalFile))
  }
}

writeFileSync(
  join(appStage, 'package.json'),
  `${JSON.stringify(
    {
      name: 'bio-desktop-app',
      productName: 'BiO',
      version,
      private: true,
      description: pkg.description,
      license: pkg.license,
      author: pkg.author,
      type: 'module',
      main: 'dist/main.js',
      dependencies: pkg.dependencies,
    },
    null,
    2,
  )}\n`,
  'utf8',
)

const runPnpm = (args) => {
  const invocation = pnpmInvocation(args)
  execFileSync(invocation.command, invocation.args, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: invocation.shell,
  })
}

/**
 * 清理 `.bin`/`.pnpm` 残留并校验阶段目录内不存在符号链接（Windows NSIS/extraResources
 * 会丢失或损坏 pnpm 符号链接，必须保持全量扁平真实目录）。
 */
const sanitizeAndVerifyStageDir = (stageDir, requiredRelativeFiles) => {
  const nodeModulesDir = join(stageDir, 'node_modules')
  rmSync(join(nodeModulesDir, '.pnpm'), { recursive: true, force: true })
  // npm 的 bundledDependencies 会带上 node_modules/.bin 符号链接；Windows 上
  // 这些 shim 没有意义且会被 NSIS 解包破坏。清掉所有层级 node_modules/.bin，
  // 运行时代码只通过 require 使用依赖，不依赖这些开发期 shim。
  const removeBins = (dir) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const fullPath = join(dir, entry.name)
      if (entry.name === '.bin' && basename(dir) === 'node_modules') {
        rmSync(fullPath, { recursive: true, force: true })
      } else {
        removeBins(fullPath)
      }
    }
  }
  removeBins(nodeModulesDir)

  const findSymlinks = (dir) => {
    if (!existsSync(dir)) return []
    const hits = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        hits.push(fullPath)
      } else if (entry.isDirectory()) {
        hits.push(...findSymlinks(fullPath))
      }
    }
    return hits
  }

  const symlinks = findSymlinks(stageDir)
  if (symlinks.length > 0) {
    throw new Error(
      `[bio-desktop] ${stageDir} 仍存在未展平的符号链接（Windows 打包会失效）：\n${symlinks.slice(0, 10).join('\n')}`,
    )
  }

  for (const rel of requiredRelativeFiles) {
    const abs = join(stageDir, rel)
    if (!existsSync(abs)) {
      throw new Error(`[bio-desktop] 阶段校验失败，缺少必要文件：${abs}`)
    }
  }
}

console.log('[bio-desktop] 装配桌面壳运行时依赖（electron-updater）→ stage/app/node_modules')
const shellDeployRoot = mkdtempSync(join(tmpdir(), 'bio-desktop-shell-'))
try {
  const shellDeployStage = join(shellDeployRoot, 'app')
  runPnpm([
    '--config.node-linker=hoisted',
    '--filter',
    '@building-in-one/bio-desktop',
    'deploy',
    '--prod',
    '--legacy',
    shellDeployStage,
  ])
  cpSync(join(shellDeployStage, 'node_modules'), join(appStage, 'node_modules'), {
    recursive: true,
  })
} finally {
  rmSync(shellDeployRoot, { recursive: true, force: true })
}
sanitizeAndVerifyStageDir(appStage, [
  join('dist', 'main.js'),
  join('dist', 'preload.cjs'),
  join('node_modules', 'electron-updater', 'package.json'),
])

console.log('[bio-desktop] 部署展平 @building-in-one/bio-server → stage/resources/server')
runPnpm([
  '--config.node-linker=hoisted',
  '--filter',
  '@building-in-one/bio-server',
  'deploy',
  '--prod',
  '--legacy',
  serverStage,
])
sanitizeAndVerifyStageDir(serverStage, [
  join('dist', 'server.js'),
  join('node_modules', '@building-in-one', 'bio-draft', 'package.json'),
  join('node_modules', '@building-in-one', 'bio-core', 'package.json'),
  join('node_modules', 'npm', 'bin', 'npm-cli.js'),
])

console.log('[bio-desktop] 预置默认 Bundle @building-in-one/bio-bundle-modeling → stage/resources/bundled-bundles')
runPnpm([
  '--config.node-linker=hoisted',
  '--filter',
  '@building-in-one/bio-bundle-modeling',
  'deploy',
  '--prod',
  '--legacy',
  bundleStage,
])
sanitizeAndVerifyStageDir(bundleStage, [
  'bundle.json',
  join('node_modules', '@building-in-one', 'bio-plugin-cad3d', 'package.json'),
])

console.log(`[bio-desktop] Staging 完成（version=${version}）：${stageRoot}`)
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
}
