#!/usr/bin/env node
/**
 * Bundle / 插件真实安装生命周期 E2E。
 *
 * 这个脚本补的是 0.1.1 真实事故留下的测试缺口：
 *   - 现有测试只覆盖本地 drop-in、假 npm、mock SSE 或"扫描仓库源码目录"；
 *   - 0.1.1 的 `@building-in-one/bio-bundle-struct` 真实 npm 安装后缺少
 *     `@building-in-one/fem-wasm`，服务端切到 struct 时求解器 fiber 构造失败；
 *   - 这些只有"真 npm 安装 → 真子进程服务端 → 真 HTTP API 激活"才能挡住。
 *
 * 脚本做的事情（不碰产品代码行为）：
 *   1. 用 `pnpm pack` 把当前 workspace 的 Bundle / 插件及其依赖闭包打成 tarball；
 *      起一个仅本机可访问的临时 npm registry，只提供这些 tarball，其余外部
 *      依赖（cordis / three / web-ifc / @building-in-one/fem-wasm …）按原样
 *      代理到上游 registry。**不会**从公网 npm 取同名的 Bio workspace 包；
 *   2. 用 `bio bundle install`（CLI，真实 npm 子进程）安装 bootstrap Bundle；
 *   3. 起一个隔离的、只带 `bio-server` production dependencies 的临时服务端
 *      （不暴露仓库 examples/bio-demo-web 的 devDependencies，也不让仓库同级
 *      fem-rs 目录被候选路径扫到），用真实 HTTP API 完成：
 *        安装 Bundle（SSE）→ /api/bundles → /api/profile/switch →
 *        /api/solve 冒烟 → 重启服务验证持久化 → 移除 / 回退；
 *      `@building-in-one/bio-bundle-struct` 必须从已安装 Bundle 树中解析出
 *      `@building-in-one/fem-wasm`；cad / struct Bundle 必须携带并解析出
 *      `@building-in-one/draft-wasm` 的 io/geom 内核（不依赖本地 draft-rs）；
 *   4. 用真实 npm 安装 `@building-in-one/bio-example-hello-plugin`（workspace
 *      本地 pack），走 `/api/plugins/install`、`/api/plugins`、`/api/plugins/toggle`、
 *      `/api/plugins/remove`，并验证 node_modules 与 package.json 的清理。
 *   5. 验证移除「当前激活且唯一可用的 Bundle」被 409 拦截（不会清空 profile 后
 *      让旧 runtime 继续跑），以及 Bundle 携带 draft-wasm 时 cad 可真实激活；
 *      另用不含 draft-wasm 的 Bundle 视图验证缺失时显式 409 且运行时保持不变。
 *
 * 与发布预检的区别：本脚本验证"装完能不能跑起来"，不是"发布物是否齐全"。
 * 因此默认会为 5 个官方 Base Bundle 一起打包；Bundle 依赖闭包里仍有 private
 * workspace 包时，脚本会明确打印发布缺口，但不把它当成本 E2E 的失败。
 *
 * 用法：
 *   node scripts/e2e-bundle-plugin-lifecycle.mjs
 *   node scripts/e2e-bundle-plugin-lifecycle.mjs --bundles struct
 *   node scripts/e2e-bundle-plugin-lifecycle.mjs --bundles struct,modeling,bim
 *   node scripts/e2e-bundle-plugin-lifecycle.mjs --keep
 *   node scripts/e2e-bundle-plugin-lifecycle.mjs --no-build
 *
 * 需要：Node >= 24、pnpm、npm、tar。除本地 workspace 包外，还需要能访问
 * 当前 npm registry 以安装外部依赖（fem-wasm / cordis / three / web-ifc 等）。
 * 不支持完全离线（除非 `--npm-cache` 指向已经预热好的共享缓存并加 `--offline`）。
 */

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const appDir = join(repoRoot, 'examples', 'bio-demo-web')
const cliEntry = join(repoRoot, 'packages', 'bio-cli', 'dist', 'cli.js')

export const PLUGIN_TARGET = '@building-in-one/bio-example-hello-plugin'
export const PLUGIN_ID = 'bio-example-hello-plugin'
const BOOTSTRAP_BUNDLE = 'struct'
const SWITCH_AWAY_BUNDLE = 'modeling'

export const BUNDLE_DEFS = {
  cad: {
    id: 'cad',
    packageName: '@building-in-one/bio-bundle-cad',
    profileId: 'cad-only',
    requiresDraftWasm: true,
  },
  modeling: {
    id: 'modeling',
    packageName: '@building-in-one/bio-bundle-modeling',
    profileId: 'modeling',
  },
  'arch-scheme': {
    id: 'arch-scheme',
    packageName: '@building-in-one/bio-bundle-arch-scheme',
    profileId: 'arch-scheme',
  },
  struct: {
    id: 'struct',
    packageName: '@building-in-one/bio-bundle-struct',
    profileId: 'struct',
    requiresFemrs: true,
    requiresDraftWasm: true,
  },
  bim: {
    id: 'bim',
    packageName: '@building-in-one/bio-bundle-bim',
    profileId: 'bim',
  },
}
const ALL_BUNDLE_IDS = Object.keys(BUNDLE_DEFS)
export const FEMRS_NATIVE_PACKAGES = {
  'linux-x64': '@building-in-one/fem-native-linux-x64',
  'win32-x64': '@building-in-one/fem-native-win32-x64',
  'darwin-arm64': '@building-in-one/fem-native-darwin-arm64',
}
const FEMRS_WASM_PACKAGE = '@building-in-one/fem-wasm'
export function expectedFemrsKernelPackage(
  platform = process.platform,
  arch = process.arch,
) {
  return FEMRS_NATIVE_PACKAGES[`${platform}-${arch}`] ?? FEMRS_WASM_PACKAGE
}
const DRAFT_WASM_PACKAGE = '@building-in-one/draft-wasm'

// ── CLI 参数 ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2)
const keep = argv.includes('--keep')
const noBuild = argv.includes('--no-build')
const offline = argv.includes('--offline')
const skipPlugins = argv.includes('--skip-plugins')
const skipSolve = argv.includes('--skip-solve')
const verbose = argv.includes('--verbose')
const help = argv.includes('--help') || argv.includes('-h')

function flagValue(flag) {
  const idx = argv.indexOf(flag)
  return idx >= 0 ? argv[idx + 1] : undefined
}

const bundlesFlag = flagValue('--bundles')
const requestedBundleIds =
  bundlesFlag === undefined || bundlesFlag === 'all'
    ? [...ALL_BUNDLE_IDS]
    : bundlesFlag
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '')
export const npmCacheOption = flagValue('--npm-cache')
const upstreamOption = flagValue('--upstream-registry')
const serverEntryOption = flagValue('--server-entry')
export const tempRootOption = flagValue('--temp-root')

if (help) {
  console.log(`用法: node scripts/e2e-bundle-plugin-lifecycle.mjs [选项]

  --bundles <all|id,id>        额外覆盖的 Bundle（cad / modeling / arch-scheme / struct / bim）
                              struct 与 modeling 始终运行：前者是启动 bootstrap，
                              后者用于"切走→卸载→重装→回退"的完整生命周期
  --keep                      保留临时目录（失败时也保留更便于排查）
  --temp-root <dir>           在指定目录下创建随机临时目录（默认系统 tmpdir；CI 用于上传诊断）
  --no-build                  缺构建产物直接失败，不自动执行 pnpm run build
  --offline                   给 npm 传 --offline（配合 --npm-cache 预热缓存）
  --npm-cache <dir>           使用指定 npm 缓存；默认本次运行独立临时缓存
  --upstream-registry <url>   代理外部包时使用的上游 registry
  --server-entry <file>       覆盖 bootstrap CLI 看到的服务端入口
  --skip-plugins              跳过插件安装/启停/卸载
  --skip-solve                跳过求解冒烟（仍验证 Bundle 内核与装配）
  --verbose                   打印 npm / 子进程更多细节
`)
  process.exit(0)
}

for (const id of requestedBundleIds) {
  if (!Object.hasOwn(BUNDLE_DEFS, id)) {
    console.error(
      `[e2e] 未知 Bundle ${JSON.stringify(id)}；可选：${ALL_BUNDLE_IDS.join(' / ')}`,
    )
    process.exit(2)
  }
}

// struct 用于启动与求解，modeling 用于切走后卸载/重装；两者是不可省略的测试骨架。
const testedBundleIds = [...new Set([BOOTSTRAP_BUNDLE, SWITCH_AWAY_BUNDLE, ...requestedBundleIds])]
const packRoots = [
  ...testedBundleIds.map((id) => BUNDLE_DEFS[id].packageName),
  ...(skipPlugins ? [] : [PLUGIN_TARGET]),
]

// ── 通用日志 / 子进程辅助 ────────────────────────────────────────────────

const startedAt = Date.now()
const timings = []
const warnings = []
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const useShell = process.platform === 'win32'

function log(message) {
  console.log(`[e2e] ${message}`)
}

function vlog(message) {
  if (verbose) console.log(`[e2e:debug] ${message}`)
}

function warn(message) {
  warnings.push(message)
  console.warn(`[e2e] ⚠ ${message}`)
}

function tail(text, maxLines = 40) {
  if (!text) return ''
  const lines = text.trimEnd().split('\n')
  return lines.slice(-maxLines).join('\n')
}

function runCapture(command, args, options = {}) {
  const started = Date.now()
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 20 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
    shell: useShell,
    ...options,
  })
  result.elapsedMs = Date.now() - started
  return result
}

/**
 * 异步版本：CLI / npm 的子进程必须与本地 registry 同进程并发运行，
 * 不能用 spawnSync 把事件循环堵死（否则 registry 收不到 npm 的元数据请求）。
 */
function runCaptureAsync(command, args, options = {}) {
  const { timeout = 20 * 60 * 1000, ...spawnOptions } = options
  return new Promise((resolveResult) => {
    const started = Date.now()
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: useShell,
      windowsHide: true,
      ...spawnOptions,
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const timer = setTimeout(() => {
      timedOut = true
      if (child.exitCode === null) {
        try {
          child.kill('SIGTERM')
        } catch {
          // ignore
        }
        setTimeout(() => {
          if (child.exitCode === null) {
            try {
              child.kill('SIGKILL')
            } catch {
              // ignore
            }
          }
        }, 5000).unref?.()
      }
    }, timeout)
    const finish = (status, signal, error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveResult({
        status,
        signal,
        stdout,
        stderr,
        elapsedMs: Date.now() - started,
        ...(error === undefined ? {} : { error }),
      })
    }
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.once('error', (error) => finish(null, null, error))
    child.once('close', (code, signal) => {
      finish(
        code,
        signal,
        timedOut ? new Error(`子进程超时（${timeout}ms）：${command}`) : undefined,
      )
    })
  })
}

export function formatDuration(ms) {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

function recordTiming(label, ms) {
  timings.push({ label, ms, at: new Date().toISOString() })
  log(`${label}：${formatDuration(ms)}`)
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function realOrSelf(path) {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function isInsideDir(baseDir, targetPath) {
  const rel = relative(realOrSelf(baseDir), realOrSelf(targetPath))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * 造一个「没有 @building-in-one/draft-wasm」的 Bundle 目录视图，用于验证缺失内核时
 * 服务端显式失败（409）而不是静默继续。
 *
 * Bundle 包本身必须复制为真实目录：`scanBundles` 会 realpath Bundle 根目录，
 * 若根目录仍是指向原树的软链，内核发现就会沿真实路径摸回原 Bundle 树。其余依赖
 * （插件/运行时）软链即可，唯独排除 draft-wasm。
 */
function createBundlesViewWithoutDraftWasm(sourceDir, destDir) {
  const sourceNodeModules = join(sourceDir, 'node_modules')
  const destScopeDir = join(destDir, 'node_modules', '@building-in-one')
  mkdirSync(destScopeDir, { recursive: true })
  const sourcePkgJson = join(sourceDir, 'package.json')
  if (existsSync(sourcePkgJson)) {
    writeFileSync(join(destDir, 'package.json'), readFileSync(sourcePkgJson))
  }
  const linkEntry = (source, dest) => {
    mkdirSync(dirname(dest), { recursive: true })
    const type =
      process.platform === 'win32' ? (lstatSync(source).isDirectory() ? 'junction' : 'file') : 'dir'
    symlinkSync(realpathSync(source), dest, type)
  }
  for (const entry of readdirSync(sourceNodeModules)) {
    if (entry === '@building-in-one') continue
    linkEntry(join(sourceNodeModules, entry), join(destDir, 'node_modules', entry))
  }
  for (const entry of readdirSync(join(sourceNodeModules, '@building-in-one'))) {
    if (entry === 'draft-wasm') continue
    const source = join(sourceNodeModules, '@building-in-one', entry)
    const dest = join(destScopeDir, entry)
    if (existsSync(join(source, 'bundle.json'))) {
      cpSync(source, dest, { recursive: true })
    } else {
      linkEntry(source, dest)
    }
  }
}

function slugifyPackageName(name) {
  return name.replace(/^@/, '').replace(/\//g, '-')
}

function unique(values) {
  return [...new Set(values)]
}

// ── 环境探测（npm 缓存 / 上游 registry）────────────────────────────────

function npmConfigGet(key) {
  const result = runCapture(npmBin, ['config', 'get', key], {
    cwd: repoRoot,
    env: { ...process.env, npm_config_loglevel: 'silent' },
    timeout: 60 * 1000,
  })
  if (result.status !== 0) return undefined
  const value = result.stdout.trim().split('\n').filter(Boolean).at(-1)?.trim()
  return value && value !== 'undefined' ? value : undefined
}

const originalHome = homedir()
export const originalNpmrc = process.env['npm_config_userconfig'] ?? join(originalHome, '.npmrc')
export const upstreamRegistry = (
  upstreamOption ??
  process.env['BIO_E2E_UPSTREAM_REGISTRY'] ??
  npmConfigGet('registry') ??
  'https://registry.npmjs.org'
).replace(/\/+$/, '')
const defaultNpmCache = npmConfigGet('cache') ?? join(originalHome, '.npm', '_cacache')

if (!/^https?:\/\//.test(upstreamRegistry)) {
  console.error(`[e2e] 上游 registry 必须是 http(s) URL：${upstreamRegistry}`)
  process.exit(2)
}
if (/127\.0\.0\.1|localhost/.test(upstreamRegistry)) {
  console.error(
    `[e2e] 上游 registry 不能指向本机（${upstreamRegistry}）；请用 --upstream-registry 指定公网 registry。`,
  )
  process.exit(2)
}

// ── 工作区与依赖闭包 ─────────────────────────────────────────────────────

function loadWorkspacePackages() {
  const byName = new Map()
  for (const group of ['packages', 'examples']) {
    const groupDir = join(repoRoot, group)
    if (!existsSync(groupDir)) continue
    for (const dirName of readdirSync(groupDir).sort()) {
      const dir = join(groupDir, dirName)
      const pkgPath = join(dir, 'package.json')
      if (!existsSync(pkgPath)) continue
      let pkg
      try {
        pkg = readJson(pkgPath)
      } catch (error) {
        throw new Error(`读取 ${pkgPath} 失败：${error instanceof Error ? error.message : String(error)}`)
      }
      if (typeof pkg.name !== 'string' || pkg.name === '') continue
      byName.set(pkg.name, {
        name: pkg.name,
        version: pkg.version,
        dir,
        pkg,
        private: pkg.private === true,
      })
    }
  }
  return byName
}

function collectWorkspaceClosure(byName, roots) {
  const names = new Set()
  const visit = (name) => {
    if (names.has(name)) return
    const entry = byName.get(name)
    if (entry === undefined) return
    names.add(name)
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      const deps = entry.pkg[field]
      if (!deps || typeof deps !== 'object') continue
      for (const depName of Object.keys(deps)) {
        if (byName.has(depName)) visit(depName)
      }
    }
  }
  for (const root of roots) visit(root)
  return [...names].sort()
}

const workspaceByName = loadWorkspacePackages()
export const workspaceNames = new Set(workspaceByName.keys())
const closureNames = collectWorkspaceClosure(workspaceByName, packRoots)
const closure = closureNames.map((name) => workspaceByName.get(name))

// ── 构建产物检查 / 自动构建 ──────────────────────────────────────────────

function missingBuildArtifacts() {
  const missing = []
  const requiredFiles = [
    [join(appDir, 'dist', 'server.js'), 'examples/bio-demo-web/dist/server.js'],
    [join(appDir, 'public', 'index.html'), 'examples/bio-demo-web/public/index.html'],
    [cliEntry, 'packages/bio-cli/dist/cli.js'],
  ]
  for (const [file, label] of requiredFiles) {
    if (!existsSync(file)) missing.push(label)
  }
  for (const entry of closure) {
    if (!existsSync(join(entry.dir, 'dist', 'index.js'))) {
      missing.push(`${entry.name}: dist/index.js`)
    }
  }
  for (const id of testedBundleIds) {
    const bundle = join(repoRoot, 'packages', `bio-bundle-${id}`, 'bundle.json')
    if (!existsSync(bundle)) missing.push(`${BUNDLE_DEFS[id].packageName}: bundle.json`)
  }
  return missing
}

export function ensureBuild() {
  const missing = missingBuildArtifacts()
  if (missing.length === 0) {
    log('构建产物齐全')
    return
  }
  if (noBuild) {
    throw new Error(
      `缺少构建产物且指定了 --no-build：\n${missing.map((item) => `  - ${item}`).join('\n')}\n` +
        '请先执行 `pnpm run build`。',
    )
  }
  log(`缺少 ${missing.length} 个构建产物，先执行 pnpm run build`)
  const buildStarted = Date.now()
  const build = spawnSync(pnpmBin, ['run', 'build'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
    shell: useShell,
    timeout: 30 * 60 * 1000,
  })
  recordTiming('pnpm run build', Date.now() - buildStarted)
  if (build.status !== 0) {
    throw new Error(`pnpm run build 失败（exit=${build.status ?? 'null'}）`)
  }
  const stillMissing = missingBuildArtifacts()
  if (stillMissing.length > 0) {
    throw new Error(
      `pnpm run build 之后仍缺少：\n${stillMissing.map((item) => `  - ${item}`).join('\n')}`,
    )
  }
}

// ── 打包 workspace 包 ────────────────────────────────────────────────────

function listTarballFiles(tarball) {
  const listed = runCapture('tar', ['-tzf', tarball], { cwd: repoRoot })
  if (listed.status !== 0) {
    throw new Error(`tar -tzf 失败（${tarball}）：\n${tail(`${listed.stdout}\n${listed.stderr}`)}`)
  }
  return new Set(
    listed.stdout
      .split('\n')
      .map((line) => line.trim().replace(/^\.\//, ''))
      .filter(Boolean),
  )
}

function readPackedManifest(tarball) {
  const extracted = runCapture('tar', ['-xOzf', tarball, 'package/package.json'], { cwd: repoRoot })
  if (extracted.status !== 0) {
    throw new Error(
      `读取 tarball 内 package.json 失败（${tarball}）：\n${tail(`${extracted.stdout}\n${extracted.stderr}`)}`,
    )
  }
  return JSON.parse(extracted.stdout)
}

function dependencyFields(pkg) {
  return [
    ['dependencies', pkg.dependencies],
    ['optionalDependencies', pkg.optionalDependencies],
    ['peerDependencies', pkg.peerDependencies],
  ]
}

function collectEntryTargets(pkg) {
  const targets = new Set()
  const add = (value) => {
    if (typeof value !== 'string') return
    if (!value.startsWith('./') || value.includes('*')) return
    targets.add(value.slice(2))
  }
  const walk = (value) => {
    if (typeof value === 'string') return add(value)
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

export function packWorkspacePackages(tarballDir) {
  const packed = new Map()
  mkdirSync(tarballDir, { recursive: true })
  const started = Date.now()
  log(`打包 ${closure.length} 个 workspace 包（pnpm pack）`)
  for (const entry of closure) {
    const filename = `${slugifyPackageName(entry.name)}-${entry.version}.tgz`
    const tarball = join(tarballDir, filename)
    const result = runCapture(pnpmBin, ['pack', '--out', tarball], {
      cwd: entry.dir,
      env: process.env,
      timeout: 5 * 60 * 1000,
    })
    if (result.status !== 0) {
      throw new Error(
        `pnpm pack 失败：${entry.name}@${entry.version}（exit=${result.status ?? 'null'}）\n` +
          tail(`${result.stdout}\n${result.stderr}`, 80),
      )
    }
    if (!existsSync(tarball)) {
      throw new Error(`pnpm pack 报告成功但找不到 tarball：${tarball}`)
    }
    const manifest = readPackedManifest(tarball)
    if (manifest.name !== entry.name || manifest.version !== entry.version) {
      throw new Error(
        `${entry.name}@${entry.version} 的 tarball manifest 是 ${manifest.name}@${manifest.version}`,
      )
    }
    for (const [field, deps] of dependencyFields(manifest)) {
      if (!deps || typeof deps !== 'object') continue
      for (const [depName, spec] of Object.entries(deps)) {
        if (typeof spec === 'string' && spec.startsWith('workspace:')) {
          throw new Error(
            `${entry.name} 的 tarball 仍有 ${field}.${depName}=${spec}；发布包无法安装`,
          )
        }
      }
    }
    const files = listTarballFiles(tarball)
    for (const target of collectEntryTargets(manifest)) {
      if (!files.has(`package/${target}`)) {
        throw new Error(`${entry.name} 的 tarball 缺少入口文件 ${target}`)
      }
    }
    const buffer = readFileSync(tarball)
    packed.set(entry.name, {
      name: entry.name,
      version: entry.version,
      private: entry.private,
      dir: entry.dir,
      tarball,
      filename,
      buffer,
      manifest,
    })
  }
  recordTiming(`pnpm pack × ${closure.length}`, Date.now() - started)
  return packed
}

// ── 本地 npm registry（workspace 包 + 外部包代理）─────────────────────────

export function createLocalRegistry({ packages, upstream, workspacePackageNames }) {
  const packuments = new Map()
  const tarballs = new Map()
  const proxyCache = new Map()
  const stats = {
    metadata: new Map(),
    tarballs: new Map(),
    proxied: new Map(),
    proxiedTarballs: new Map(),
    proxyErrors: new Map(),
    notFound: new Map(),
  }
  let baseUrl = ''

  const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1)

  function sendJson(res, status, value) {
    const body = JSON.stringify(value)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
    })
    res.end(body)
  }

  function sendNotFound(res, key) {
    bump(stats.notFound, key)
    sendJson(res, 404, { error: `E2E local registry: ${key} not found` })
  }

  async function proxy(req, res, packageName) {
    const upstreamUrl = new URL(req.url ?? '/', `${upstream}/`)
    const cacheKey = upstreamUrl.href
    const isTarball = upstreamUrl.pathname.includes('/-/')
    const cached = proxyCache.get(cacheKey)
    if (cached !== undefined) {
      bump(stats.proxied, packageName)
      if (isTarball) bump(stats.proxiedTarballs, packageName)
      res.writeHead(cached.status, {
        'content-type': cached.contentType,
        'content-length': cached.body.length,
      })
      res.end(req.method === 'HEAD' ? undefined : cached.body)
      return
    }
    const headers = {}
    if (typeof req.headers.accept === 'string') headers.accept = req.headers.accept
    let upstreamResponse
    try {
      upstreamResponse = await fetch(upstreamUrl, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(120 * 1000),
      })
    } catch (error) {
      bump(stats.proxyErrors, packageName)
      sendJson(res, 502, {
        error: `E2E registry 代理 ${upstreamUrl.href} 失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      })
      return
    }
    bump(stats.proxied, packageName)
    if (isTarball) bump(stats.proxiedTarballs, packageName)
    const contentType = upstreamResponse.headers.get('content-type') ?? 'application/octet-stream'
    if (
      upstreamResponse.ok &&
      req.method !== 'HEAD' &&
      !upstreamUrl.pathname.includes('/-/')
    ) {
      const body = Buffer.from(await upstreamResponse.arrayBuffer())
      proxyCache.set(cacheKey, { status: upstreamResponse.status, contentType, body })
      res.writeHead(upstreamResponse.status, {
        'content-type': contentType,
        'content-length': body.length,
      })
      res.end(body)
      return
    }
    res.writeHead(upstreamResponse.status, { 'content-type': contentType })
    if (upstreamResponse.body === null || req.method === 'HEAD') {
      res.end()
      return
    }
    Readable.fromWeb(upstreamResponse.body).pipe(res)
  }

  async function handle(req, res) {
    try {
      const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (requestUrl.pathname === '/-/ping') {
        sendJson(res, 200, {})
        return
      }
      let decoded
      try {
        decoded = decodeURIComponent(requestUrl.pathname)
      } catch {
        sendJson(res, 400, { error: 'malformed request path' })
        return
      }
      const rawPath = decoded.replace(/^\/+/, '')
      if (rawPath === '') {
        sendJson(res, 200, { registry: 'bio-e2e', packages: [...packuments.keys()].sort() })
        return
      }
      const slashDash = rawPath.indexOf('/-/')
      const packagePart = slashDash >= 0 ? rawPath.slice(0, slashDash) : rawPath
      const filePart = slashDash >= 0 ? rawPath.slice(slashDash + 3) : undefined
      if (filePart !== undefined) {
        const tarball = tarballs.get(`${packagePart}/${filePart}`)
        if (tarball === undefined) {
          if (workspacePackageNames.has(packagePart)) {
            sendNotFound(res, packagePart)
            return
          }
          await proxy(req, res, packagePart)
          return
        }
        bump(stats.tarballs, packagePart)
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': tarball.buffer.length,
        })
        res.end(req.method === 'HEAD' ? undefined : tarball.buffer)
        return
      }
      const packument = packuments.get(packagePart)
      if (packument !== undefined) {
        bump(stats.metadata, packagePart)
        sendJson(res, 200, packument)
        return
      }
      if (workspacePackageNames.has(packagePart)) {
        // 关键：workspace 包没被本地打包时必须失败，绝不能静默回退到公网旧版本。
        sendNotFound(res, packagePart)
        return
      }
      await proxy(req, res, packagePart)
    } catch (error) {
      try {
        sendJson(res, 500, {
          error: `E2E registry 内部错误：${error instanceof Error ? error.message : String(error)}`,
        })
      } catch {
        // ignore
      }
    }
  }

  const server = createServer((req, res) => {
    void handle(req, res)
  })

  // baseUrl 必须在监听后确定，但 packument 里的 tarball URL 又需要端口；
  // 所以先 listen，再填充 packuments。这里返回一个 ready promise 给 main。
  const ready = new Promise((resolveReady, rejectReady) => {
    server.once('error', rejectReady)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        rejectReady(new Error('无法获取本地 registry 端口'))
        return
      }
      baseUrl = `http://127.0.0.1:${address.port}`
      // 填充 packuments / tarball URL（见上面的循环抽成函数）
      fill()
      resolveReady({
        baseUrl,
        server,
        stats,
        getStats() {
          return {
            metadata: Object.fromEntries([...stats.metadata].sort()),
            tarballs: Object.fromEntries([...stats.tarballs].sort()),
            proxied: Object.fromEntries([...stats.proxied].sort()),
            proxiedTarballs: Object.fromEntries([...stats.proxiedTarballs].sort()),
            proxyErrors: Object.fromEntries([...stats.proxyErrors].sort()),
            notFound: Object.fromEntries([...stats.notFound].sort()),
          }
        },
        async close() {
          await new Promise((resolveClose) => {
            server.closeAllConnections?.()
            server.close(() => resolveClose())
          })
        },
      })
    })
  })

  // 把填充逻辑放进闭包，监听后调用（这样 tarball URL 能拿到实际端口）。
  function fill() {
    for (const pkg of packages.values()) {
      const integrity = `sha512-${createHash('sha512').update(pkg.buffer).digest('base64')}`
      const shasum = createHash('sha1').update(pkg.buffer).digest('hex')
      const tarballUrl = `${baseUrl}/${pkg.name}/-/${pkg.filename}`
      packuments.set(pkg.name, {
        name: pkg.name,
        'dist-tags': { latest: pkg.version },
        versions: {
          [pkg.version]: {
            ...pkg.manifest,
            dist: { tarball: tarballUrl, integrity, shasum },
          },
        },
        time: { [pkg.version]: new Date().toISOString() },
      })
      tarballs.set(`${pkg.name}/${pkg.filename}`, pkg)
    }
  }

  return ready
}

// ── 隔离的服务端目录（只暴露 production dependencies）──────────────────

export function prepareIsolatedServerRoot(serverRoot) {
  mkdirSync(serverRoot, { recursive: true })
  cpSync(join(appDir, 'dist'), join(serverRoot, 'dist'), { recursive: true })
  cpSync(join(appDir, 'public'), join(serverRoot, 'public'), { recursive: true })
  cpSync(join(appDir, 'assets'), join(serverRoot, 'assets'), { recursive: true })
  writeFileSync(
    join(serverRoot, 'package.json'),
    readFileSync(join(appDir, 'package.json')),
  )

  const serverPkg = readJson(join(serverRoot, 'package.json'))
  const appNodeModules = join(appDir, 'node_modules')
  mkdirSync(join(serverRoot, 'node_modules'), { recursive: true })
  for (const depName of Object.keys(serverPkg.dependencies ?? {})) {
    const source = join(appNodeModules, ...depName.split('/'))
    if (!existsSync(source)) {
      throw new Error(
        `隔离服务端缺少 production 依赖 ${depName}（${source}）；请先在仓库执行 pnpm install`,
      )
    }
    const dest = join(serverRoot, 'node_modules', ...depName.split('/'))
    mkdirSync(dirname(dest), { recursive: true })
    symlinkSync(
      realpathSync(source),
      dest,
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  }
  return join(serverRoot, 'dist', 'server.js')
}

// ── 子进程服务端 ─────────────────────────────────────────────────────────

async function freePort() {
  return new Promise((resolvePort, rejectPort) => {
    const probe = createServer()
    probe.once('error', rejectPort)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = address !== null && typeof address === 'object' ? address.port : undefined
      probe.close(() => {
        if (port === undefined) rejectPort(new Error('无法获取空闲端口'))
        else resolvePort(port)
      })
    })
  })
}

function killProcessTree(child, signal) {
  if (child.pid === undefined || child.exitCode !== null) return
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal)
      return
    } catch {
      // 进程组可能已退出，退回直接 kill
    }
  }
  try {
    child.kill(signal)
  } catch {
    // ignore
  }
}

class ServerHandle {
  constructor({ child, port, logFile, label }) {
    this.child = child
    this.port = port
    this.logFile = logFile
    this.label = label
    this.baseUrl = `http://127.0.0.1:${port}`
    this.exited = false
    this.exitPromise = new Promise((resolveExit) => {
      child.once('exit', (code, signal) => {
        this.exited = true
        this.exitCode = code
        this.exitSignal = signal
        resolveExit({ code, signal })
      })
    })
  }

  logTail(maxLines = 80) {
    try {
      return tail(readFileSync(this.logFile, 'utf8'), maxLines)
    } catch {
      return ''
    }
  }

  async waitReady(timeoutMs) {
    const deadline = Date.now() + timeoutMs
    let lastError = ''
    while (Date.now() < deadline) {
      if (this.exited) {
        throw new Error(
          `服务端（${this.label}）提前退出（code=${this.exitCode}, signal=${this.exitSignal}）\n` +
            this.logTail(120),
        )
      }
      try {
        const response = await fetch(`${this.baseUrl}/api/health`, {
          signal: AbortSignal.timeout(2000),
        })
        if (response.ok) {
          await response.arrayBuffer()
          return
        }
        lastError = `HTTP ${response.status}`
        await response.arrayBuffer()
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error(
      `服务端（${this.label}）在 ${timeoutMs}ms 内未就绪（最后错误：${lastError}）\n${this.logTail(120)}`,
    )
  }

  async stop(timeoutMs = 15_000) {
    if (this.exited) return
    killProcessTree(this.child, 'SIGTERM')
    const exited = await Promise.race([
      this.exitPromise.then(() => true),
      new Promise((r) => setTimeout(() => r(false), timeoutMs)),
    ])
    if (!exited) {
      killProcessTree(this.child, 'SIGKILL')
      await Promise.race([
        this.exitPromise,
        new Promise((r) => setTimeout(r, 5000)),
      ])
    }
  }
}

export async function startIsolatedServer({ serverRoot, serverEntry, env, label, logFile }) {
  const port = await freePort()
  const child = spawn(process.execPath, [serverEntry], {
    cwd: serverRoot,
    env: { ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  })
  const prefix = `[${label}] `
  child.stdout.on('data', (chunk) => appendFileSync(logFile, prefix + chunk.toString()))
  child.stderr.on('data', (chunk) => appendFileSync(logFile, prefix + chunk.toString()))
  child.once('error', (error) => {
    appendFileSync(logFile, `${prefix}spawn error: ${error.message}\n`)
  })
  const handle = new ServerHandle({ child, port, logFile, label })
  await handle.waitReady(90_000)
  return handle
}

// ── HTTP / SSE 辅助 ──────────────────────────────────────────────────────

export async function requestJson(baseUrl, pathname, options = {}) {
  const { method = 'GET', body, timeoutMs = 60_000 } = options
  const headers = { accept: 'application/json' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let parsed
  try {
    parsed = text === '' ? undefined : JSON.parse(text)
  } catch {
    parsed = undefined
  }
  return { status: response.status, ok: response.ok, text, json: parsed }
}

export async function expectJsonOk(baseUrl, pathname, options = {}) {
  const result = await requestJson(baseUrl, pathname, options)
  if (!result.ok) {
    throw new Error(
      `${options.method ?? 'GET'} ${pathname} 失败：HTTP ${result.status}\n${tail(result.text, 30)}`,
    )
  }
  if (result.json === undefined) {
    throw new Error(`${options.method ?? 'GET'} ${pathname} 返回的不是 JSON：${tail(result.text, 20)}`)
  }
  return result.json
}

function parseSse(text) {
  const events = []
  for (const block of text.split(/\n\n+/)) {
    const trimmed = block.trim()
    if (trimmed === '') continue
    let event = 'message'
    const dataLines = []
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event:')) event = line.slice('event:'.length).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice('data:'.length).trim())
    }
    let data
    try {
      data = dataLines.length > 0 ? JSON.parse(dataLines.join('\n')) : undefined
    } catch {
      data = dataLines.join('\n')
    }
    events.push({ event, data })
  }
  return events
}

export async function installViaApi(baseUrl, kind, target, { timeoutMs = 15 * 60 * 1000 } = {}) {
  const pathname = `/api/${kind}/install`
  const started = Date.now()
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ target, confirm: true }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  const elapsedMs = Date.now() - started
  if (!response.ok && !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error(`POST ${pathname} ${target} 失败：HTTP ${response.status}\n${tail(text, 40)}`)
  }
  const events = parseSse(text)
  const errorEvent = events.find((event) => event.event === 'error')
  const resultEvent = events.find((event) => event.event === 'result')
  if (errorEvent !== undefined) {
    throw new Error(
      `POST ${pathname} ${target} 返回 error 事件：${JSON.stringify(errorEvent.data)}\n` +
        `progress: ${JSON.stringify(events.filter((e) => e.event === 'progress').map((e) => e.data))}`,
    )
  }
  if (resultEvent === undefined) {
    throw new Error(
      `POST ${pathname} ${target} 没有 result 事件：HTTP ${response.status}\n${tail(text, 60)}`,
    )
  }
  const outcome = resultEvent.data
  if (!outcome || outcome.ok !== true) {
    throw new Error(
      `POST ${pathname} ${target} 安装失败：${outcome?.message ?? JSON.stringify(outcome)}`,
    )
  }
  return {
    elapsedMs,
    outcome,
    progress: events.filter((event) => event.event === 'progress').map((event) => event.data),
    events,
  }
}

function describeSwitchFailure(result) {
  return `HTTP ${result.status}\n${tail(result.text, 30)}`
}

async function switchProfile(baseUrl, profileId) {
  const result = await requestJson(baseUrl, '/api/profile/switch', {
    method: 'POST',
    body: { profileId, confirm: true },
    timeoutMs: 120_000,
  })
  if (result.ok) {
    assert.equal(result.json?.profile?.id, profileId, '切换后的 profile.id 必须匹配')
    assert.ok(
      result.json.availableProfiles.some((profile) => profile.id === profileId),
      'availableProfiles 应包含新 profile',
    )
    return { switched: true, result }
  }
  throw new Error(`切换到 ${profileId} 失败：${describeSwitchFailure(result)}`)
}

// ── 安装树断言 ───────────────────────────────────────────────────────────

function findPackageRoot(resolvedEntry, expectedName) {
  let dir = dirname(realOrSelf(resolvedEntry))
  for (let depth = 0; depth < 12; depth += 1) {
    const pkgPath = join(dir, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        const pkg = readJson(pkgPath)
        if (pkg.name === expectedName) return dir
      } catch {
        // ignore
      }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return undefined
}

function packageRootNameOf(specifier) {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/')
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier
  }
  return specifier.split('/')[0]
}

function resolvePackageFrom(
  requireFromFile,
  packageName,
  expectedRootName = packageRootNameOf(packageName),
) {
  const require = createRequire(requireFromFile)
  const resolved = require.resolve(packageName)
  const root = findPackageRoot(resolved, expectedRootName)
  if (root === undefined) {
    throw new Error(
      `解析到 ${packageName} 的入口 ${resolved}，但找不到包根 package.json（期望包名 ${expectedRootName}）`,
    )
  }
  return { resolved, root }
}

/**
 * 有些依赖只导出子路径（如 `@building-in-one/draft-wasm` 的 `./io` / `./geom`），
 * 没有 `.` 主入口，`require.resolve(pkg)` 必然报 ERR_PACKAGE_PATH_NOT_EXPORTED。
 * 依赖存在性检查退回按 Node 搜索路径定位包目录；具体入口由专门断言验证。
 */
function resolveDependencyDirectory(requireFromFile, packageName) {
  const require = createRequire(requireFromFile)
  for (const base of require.resolve.paths(packageName) ?? []) {
    const candidate = join(base, ...packageName.split('/'))
    if (existsSync(join(candidate, 'package.json'))) return candidate
  }
  return undefined
}

function assertPackageInside(baseDir, packageName, root) {
  assert.ok(
    isInsideDir(baseDir, root),
    `${packageName} 必须从安装目录 ${baseDir} 解析，实际解析到 ${root}（可能被仓库依赖掩盖）`,
  )
}

function verifyBundleInstallTree({
  bundleId,
  bundlesDir,
  packed,
  installedManifest,
}) {
  const def = BUNDLE_DEFS[bundleId]
  const bundleRoot = join(bundlesDir, 'node_modules', ...def.packageName.split('/'))
  assert.ok(existsSync(bundleRoot), `Bundle ${def.packageName} 未安装到 ${bundleRoot}`)
  const manifest = readJson(join(bundleRoot, 'package.json'))
  assert.equal(manifest.name, def.packageName)
  assert.ok(isInsideDir(bundlesDir, bundleRoot), `Bundle 包根必须在 ${bundlesDir} 内`)
  if (installedManifest !== undefined) {
    assert.equal(manifest.version, installedManifest.version, '安装到的 Bundle 版本必须来自本地 pack')
  }
  const expected = packed.get(def.packageName)
  if (expected !== undefined) {
    assert.equal(manifest.version, expected.version, '安装后的 Bundle 版本应与本地 pack 一致')
  }
  const bundlePath = join(bundleRoot, 'bundle.json')
  assert.ok(existsSync(bundlePath), `Bundle ${bundleId} 缺 bundle.json`)
  const bundle = readJson(bundlePath)
  const requireFromBundle = join(bundleRoot, 'package.json')

  // 1) bundle 声明的插件入口必须全部从安装树解析（不允许被仓库目录补足）
  let entryCount = 0
  for (const layer of bundle.layers ?? []) {
    for (const item of layer.manifests ?? []) {
      const entry = item.entry
      if (typeof entry !== 'string' || entry === '') continue
      entryCount += 1
      if (entry === '.' || entry.startsWith('./') || entry.startsWith('../')) {
        const target = resolve(bundleRoot, entry)
        assert.ok(existsSync(target), `Bundle ${bundleId} 的插件 ${item.id} 入口不存在：${target}`)
        assert.ok(isInsideDir(bundleRoot, target), `插件 ${item.id} 入口越出了 Bundle 根目录`)
      } else {
        const { root } = resolvePackageFrom(requireFromBundle, entry)
        assertPackageInside(bundlesDir, entry, root)
      }
    }
  }
  assert.ok(entryCount > 0, `Bundle ${bundleId} 的 bundle.json 没有声明任何插件入口`)

  // 2) Bundle 声明的直接依赖 + 依赖闭包内 workspace 包都必须来自安装树
  const closureNamesForBundle = collectWorkspaceClosure(workspaceByName, [def.packageName])
  for (const depName of closureNamesForBundle) {
    const { root } = resolvePackageFrom(requireFromBundle, depName)
    assertPackageInside(bundlesDir, depName, root)
    const expectedEntry = packed.get(depName)
    if (expectedEntry !== undefined) {
      const installed = readJson(join(root, 'package.json'))
      assert.equal(
        installed.version,
        expectedEntry.version,
        `${depName} 应从本地 pack 安装（期望 ${expectedEntry.version}，实际 ${installed.version}）`,
      )
    }
  }

  // 3) 依赖清单里的每个 dependency 都要能从安装树解析；外部依赖（cordis/three/web-ifc…）
  //    也必须在安装目录里，不能借用仓库 node_modules。
  for (const pkgName of closureNamesForBundle) {
    const { root } = resolvePackageFrom(requireFromBundle, pkgName)
    const installed = readJson(join(root, 'package.json'))
    const pkgRequire = join(root, 'package.json')
    for (const [depName, range] of Object.entries(installed.dependencies ?? {})) {
      // 依赖清单里的可选依赖允许缺失；普通依赖必须解析成功。
      let depRoot
      try {
        depRoot = resolvePackageFrom(pkgRequire, depName).root
      } catch (error) {
        if (error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error
        depRoot = resolveDependencyDirectory(pkgRequire, depName)
        assert.ok(depRoot !== undefined, `依赖 ${depName} 未安装到 ${bundlesDir}`)
      }
      assertPackageInside(bundlesDir, depName, depRoot)
      if (depName.startsWith('@building-in-one/') && !depName.startsWith('@building-in-one/bio-')) {
        vlog(`${pkgName} → ${depName}@${range} → ${depRoot}`)
      }
    }
  }

  // 4) 已知内核（ADR-0080）：struct 默认通过 optionalDependencies 携带当前平台的原生
  //    femrs sidecar 二进制，并将 @building-in-one/fem-wasm 声明为 optional peerDependency。
  let kernelRoot
  let kernelBinary
  let kernelPackageName
  let draftKernelRoots
  if (def.requiresFemrs) {
    assert.equal(
      manifest.dependencies?.['@building-in-one/fem-wasm'],
      undefined,
      'struct Bundle 不应再将 @building-in-one/fem-wasm 放在强依赖 dependencies 中（ADR-0080）',
    )
    for (const nativePkg of Object.values(FEMRS_NATIVE_PACKAGES)) {
      assert.ok(
        manifest.optionalDependencies && manifest.optionalDependencies[nativePkg],
        `struct Bundle 的 package.json 必须声明 optionalDependencies.${nativePkg}`,
      )
    }
    assert.ok(
      manifest.peerDependencies && manifest.peerDependencies[FEMRS_WASM_PACKAGE],
      `struct Bundle 的 package.json 必须声明 optional peerDependency ${FEMRS_WASM_PACKAGE}`,
    )
    assert.equal(
      manifest.peerDependenciesMeta?.[FEMRS_WASM_PACKAGE]?.optional,
      true,
      `${FEMRS_WASM_PACKAGE} 的 peerDependenciesMeta.optional 必须为 true`,
    )

    const nativePkg = FEMRS_NATIVE_PACKAGES[`${process.platform}-${process.arch}`]
    if (nativePkg !== undefined) {
      const { root } = resolvePackageFrom(requireFromBundle, `${nativePkg}/package.json`, nativePkg)
      assertPackageInside(bundlesDir, nativePkg, root)
      const binName = process.platform === 'win32' ? 'femrs.exe' : 'femrs'
      const binPath = join(root, 'bin', binName)
      assert.ok(existsSync(binPath), `${nativePkg} 缺原生二进制：${binPath}`)
      assert.ok(
        !isInsideDir(join(repoRoot, 'node_modules'), root),
        `${nativePkg} 解析到了仓库根 node_modules（${root}），测试隔离失效`,
      )
      // 默认安装不应自动拉取可选的 @building-in-one/fem-wasm。
      const installedWasmDir = resolveDependencyDirectory(requireFromBundle, FEMRS_WASM_PACKAGE)
      assert.ok(
        installedWasmDir === undefined || !isInsideDir(bundlesDir, installedWasmDir),
        `ADR-0080：默认安装 struct Bundle 不应自动把可选 ${FEMRS_WASM_PACKAGE} 安装进 ${bundlesDir}（实际发现于 ${installedWasmDir}）`,
      )
      kernelRoot = root
      kernelBinary = binPath
      kernelPackageName = nativePkg
    }
  }

  // 5) cad / struct Bundle 必须携带 draft-wasm（io + geom），且从安装树解析。
  if (def.requiresDraftWasm) {
    assert.ok(
      manifest.dependencies && manifest.dependencies[DRAFT_WASM_PACKAGE],
      `${bundleId} Bundle 的 package.json 必须声明 ${DRAFT_WASM_PACKAGE}`,
    )
    const io = resolvePackageFrom(requireFromBundle, `${DRAFT_WASM_PACKAGE}/io`, DRAFT_WASM_PACKAGE)
    const geom = resolvePackageFrom(
      requireFromBundle,
      `${DRAFT_WASM_PACKAGE}/geom`,
      DRAFT_WASM_PACKAGE,
    )
    assertPackageInside(bundlesDir, DRAFT_WASM_PACKAGE, io.root)
    assert.equal(geom.root, io.root, `${DRAFT_WASM_PACKAGE} 的 io/geom 应来自同一个包根`)
    const draftManifest = readJson(join(io.root, 'package.json'))
    for (const [label, entry] of [
      ['io', io.resolved],
      ['geom', geom.resolved],
    ]) {
      assert.ok(
        existsSync(entry),
        `${DRAFT_WASM_PACKAGE}@${draftManifest.version} 缺少 ${label} 入口：${entry}`,
      )
      assert.ok(
        isInsideDir(io.root, entry),
        `${DRAFT_WASM_PACKAGE} 的 ${label} 入口越出了包目录：${entry}`,
      )
      const wasm = entry.replace(/\.js$/, '_bg.wasm')
      assert.ok(existsSync(wasm), `${DRAFT_WASM_PACKAGE} 缺 ${label} wasm 产物：${wasm}`)
    }
    draftKernelRoots = {
      root: io.root,
      io: io.resolved,
      geom: geom.resolved,
      version: draftManifest.version,
    }
  }

  const kernelSummary = [
    `${entryCount} 个插件入口`,
    `${closureNamesForBundle.length} 个 workspace 依赖`,
    ...(kernelRoot !== undefined && kernelPackageName !== undefined
      ? [`${kernelPackageName}@${readJson(join(kernelRoot, 'package.json')).version}`]
      : []),
    ...(draftKernelRoots !== undefined ? [`${DRAFT_WASM_PACKAGE}@${draftKernelRoots.version}`] : []),
  ].join('、')
  log(`✓ ${bundleId} Bundle 树：${kernelSummary}`)
  return {
    bundleRoot,
    manifest,
    bundle,
    ...(kernelRoot === undefined ? {} : { kernelRoot }),
    ...(kernelBinary === undefined ? {} : { kernelBinary }),
    ...(kernelPackageName === undefined ? {} : { kernelPackageName }),
    ...(draftKernelRoots === undefined ? {} : { draftKernelRoots }),
  }
}

function assertProfileHealthy(profileInfo, bundleId) {
  const def = BUNDLE_DEFS[bundleId]
  assert.equal(profileInfo.profile?.id, def.profileId, '当前激活 profile.id 不符')
  assert.deepEqual(
    profileInfo.failed ?? [],
    [],
    `profile ${def.profileId} 存在装配失败：${JSON.stringify(profileInfo.failed)}`,
  )
  assert.ok(
    (profileInfo.plugins ?? []).length > 0,
    `profile ${def.profileId} 没有装配任何插件`,
  )
}

function verifyInstalledBundlesApi(bundlesResponse, installedIds) {
  const installed = new Set(bundlesResponse.installedBundles.map((bundle) => bundle.id))
  for (const id of installedIds) {
    assert.ok(installed.has(id), `/api/bundles 未列出已安装 Bundle ${id}`)
    const entry = bundlesResponse.installedBundles.find((bundle) => bundle.id === id)
    assert.ok(entry, `找不到已安装 Bundle ${id} 的元数据`)
    assert.ok(
      entry.source === 'user-package',
      `Bundle ${id} 来源应为 user-package（真实 npm 安装），实际 ${entry.source}`,
    )
  }
}

function assertBuiltinProfilesNotInstalled(bundlesResponse) {
  for (const id of ALL_BUNDLE_IDS) {
    const profileId = BUNDLE_DEFS[id].profileId
    const builtin = bundlesResponse.builtInProfiles.find((profile) => profile.id === profileId)
    if (builtin !== undefined) {
      assert.equal(
        builtin.installed,
        false,
        `隔离服务端不应能解析内置 profile ${profileId}（否则安装测试会被仓库 devDependencies 掩盖）`,
      )
    }
  }
}

// ── 插件树断言 ───────────────────────────────────────────────────────────

function verifyPluginInstallTree({ pluginsDir, packed }) {
  const expected = packed.get(PLUGIN_TARGET)
  assert.ok(expected !== undefined, `本地 pack 缺少插件包 ${PLUGIN_TARGET}`)
  const pluginRoot = join(pluginsDir, 'node_modules', ...PLUGIN_TARGET.split('/'))
  assert.ok(existsSync(pluginRoot), `插件未安装到 ${pluginRoot}`)
  assert.ok(isInsideDir(pluginsDir, pluginRoot), `插件包根必须在 ${pluginsDir} 内`)
  const manifest = readJson(join(pluginRoot, 'package.json'))
  assert.equal(manifest.name, PLUGIN_TARGET)
  assert.equal(manifest.version, expected.version)
  assert.equal(
    manifest.bioPlugin?.id,
    PLUGIN_ID,
    '安装后的 package.json 必须携带 bioPlugin 清单（外部插件识别依据）',
  )
  const pluginRequire = join(pluginRoot, 'package.json')
  for (const depName of Object.keys(manifest.dependencies ?? {})) {
    const { root } = resolvePackageFrom(pluginRequire, depName)
    assertPackageInside(pluginsDir, depName, root)
  }
  const workspacesRequire = join(pluginsDir, 'package.json')
  assert.ok(existsSync(workspacesRequire), `${pluginsDir}/package.json 不存在`)
  const managed = readJson(workspacesRequire)
  assert.ok(
    managed.dependencies && managed.dependencies[PLUGIN_TARGET],
    `${pluginsDir}/package.json 未记录插件依赖 ${PLUGIN_TARGET}`,
  )
  log(`✓ 插件树：${pluginRoot} → bioPlugin.id=${PLUGIN_ID}@${manifest.version}`)
  return { pluginRoot, manifest }
}

function verifyPluginRemovedTree(pluginsDir) {
  const pluginRoot = join(pluginsDir, 'node_modules', ...PLUGIN_TARGET.split('/'))
  assert.ok(!existsSync(pluginRoot), `卸载后插件目录仍存在：${pluginRoot}`)
  const managed = readJson(join(pluginsDir, 'package.json'))
  assert.ok(
    !managed.dependencies || !managed.dependencies[PLUGIN_TARGET],
    `${pluginsDir}/package.json 仍记录 ${PLUGIN_TARGET}`,
  )
}

// ── npm / CLI 安装辅助 ───────────────────────────────────────────────────

export function writeProjectNpmrc(dir, registryUrl) {
  writeFileSync(
    join(dir, '.npmrc'),
    [
      `registry=${registryUrl}`,
      `@building-in-one:registry=${registryUrl}`,
      'audit=false',
      'fund=false',
      '',
    ].join('\n'),
    'utf8',
  )
}

export function writeManagedPackageJson(dir, name) {
  const pkgPath = join(dir, 'package.json')
  if (!existsSync(pkgPath)) {
    writeFileSync(
      pkgPath,
      `${JSON.stringify(
        { name, version: '0.1.0', private: true, description: 'BiO E2E managed workspace' },
        null,
        2,
      )}\n`,
      'utf8',
    )
  }
}

export async function runCliJsonAsync(args, env, label) {
  const result = await runCaptureAsync(process.execPath, [cliEntry, ...args], {
    cwd: repoRoot,
    env,
    timeout: 15 * 60 * 1000,
  })
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `${label}失败（exit=${result.status ?? 'null'}${result.error ? `，${result.error.message}` : ''}）\n` +
        tail(`${result.stdout}\n${result.stderr}`, 80),
    )
  }
  const text = result.stdout.trim()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${label}输出不是 JSON：\n${tail(text, 40)}`)
  }
}

// ── 主流程 ───────────────────────────────────────────────────────────────

async function main() {
  log(`仓库：${repoRoot}`)
  log(`测试 Bundle：${testedBundleIds.join(', ')}（bootstrap=${BOOTSTRAP_BUNDLE}）`)
  log(`上游 registry（仅外部依赖）：${upstreamRegistry}`)
  if (offline) log('offline 模式：npm 将使用 --offline（需要 --npm-cache 已预热）')

  const tempRootBase = tempRootOption !== undefined ? resolve(tempRootOption) : tmpdir()
  if (tempRootOption !== undefined) mkdirSync(tempRootBase, { recursive: true })
  const tempRoot = mkdtempSync(join(tempRootBase, 'bio-e2e-bundle-plugin-'))
  const dirs = {
    tempRoot,
    tarballs: join(tempRoot, 'tarballs'),
    unpacked: join(tempRoot, 'unpacked'),
    server: join(tempRoot, 'server'),
    bundles: join(tempRoot, 'bundles'),
    plugins: join(tempRoot, 'plugins'),
    data: join(tempRoot, 'data'),
    logs: join(tempRoot, 'logs'),
    npmCache: npmCacheOption !== undefined ? resolve(npmCacheOption) : join(tempRoot, 'npm-cache'),
  }
  for (const dir of [dirs.tarballs, dirs.server, dirs.bundles, dirs.plugins, dirs.data, dirs.logs]) {
    mkdirSync(dir, { recursive: true })
  }
  mkdirSync(dirs.npmCache, { recursive: true })

  let registry
  let server
  let registryStats
  let serverCount = 0
  let solveVerified = false
  let cadActivation = 'not-tested'
  const serverLogFiles = []
  // 图纸内核由 cad / struct Bundle 依赖 @building-in-one/draft-wasm 提供，不再依赖
  // 本地 draft-rs 构建产物；BIO_E2E_DISABLE_DRAFT_DISCOVERY 因此不再影响本脚本。
  const serverEnvBase = () => {
    const env = {
      ...process.env,
      HOME: tempRoot,
      USERPROFILE: tempRoot,
      APPDATA: tempRoot,
      npm_config_cache: dirs.npmCache,
      npm_config_registry: registry.baseUrl,
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_update_notifier: 'false',
      NPM_REGISTRY: registry.baseUrl,
      BIO_AUTO_UPDATE_CHECK: '0',
      BIO_DATA_DIR: dirs.data,
      BIO_BUNDLES_DIR: dirs.bundles,
      BIO_PLUGINS_DIR: dirs.plugins,
      // 关键隔离：空串 + 隔离 HOME/APPDATA 让 server 跳过宿主环境与用户缓存，
      // 只从已安装 Bundle 补查原生 femrs sidecar / draft-wasm。
      FEMRS_MODULE: '',
      FEMRS_SIDECAR_BIN: '',
      DRAFT_MODULE: '',
      BIO_DRAFT_MODULE: '',
      DRAFT_GEOM_MODULE: '',
      ...(existsSync(originalNpmrc) ? { npm_config_userconfig: originalNpmrc } : {}),
    }
    return env
  }

  try {
    ensureBuild()
    if (!existsSync(cliEntry)) {
      throw new Error(`CLI 构建产物不存在：${cliEntry}`)
    }
    const packed = packWorkspacePackages(dirs.tarballs)

    // 报告真实发布缺口，但不阻止本地安装生命周期测试。
    const bundleClosure = unique(
      testedBundleIds.flatMap((id) => collectWorkspaceClosure(workspaceByName, [BUNDLE_DEFS[id].packageName])),
    )
    const privateBundleDependencies = bundleClosure
      .map((name) => workspaceByName.get(name))
      .filter((entry) => entry?.private === true)
      .map((entry) => entry.name)
    if (privateBundleDependencies.length > 0) {
      warn(
        `Bundle 依赖闭包里有 private 包（真实 npm 安装不会包含）：${privateBundleDependencies.join(', ')}。` +
          '发布前必须先取消这些包的 private、对齐版本并发布，同时补进 docs/legal/publish-intent.json。' +
          '详见 docs/release-checklist.md。',
      )
    }

    const pluginPrivate =
      packed.get(PLUGIN_TARGET)?.private === true
        ? '（测试插件本身是 examples 下的 private 包，本地 pack 仅用于 E2E）'
        : ''
    if (pluginPrivate !== '') vlog(`插件 ${PLUGIN_TARGET} ${pluginPrivate}`)

    const registryHandle = await createLocalRegistry({
      packages: packed,
      upstream: upstreamRegistry,
      workspacePackageNames: workspaceNames,
    })
    registry = registryHandle
    log(`本地 registry：${registry.baseUrl}（workspace 包 ${packed.size} 个）`)

    writeProjectNpmrc(dirs.bundles, registry.baseUrl)
    writeProjectNpmrc(dirs.plugins, registry.baseUrl)
    writeManagedPackageJson(dirs.bundles, 'bio-e2e-bundles')
    writeManagedPackageJson(dirs.plugins, 'bio-e2e-plugins')

    // 隔离服务端 root：只含 production dependencies，避免仓库 devDependencies 掩盖 Bundle 缺包。
    const serverEntry = prepareIsolatedServerRoot(dirs.server)
    const bootstrapEnv = serverEnvBase()
    const cliServerEntry = serverEntryOption ?? serverEntry

    // 1) CLI 真实安装 bootstrap Bundle（同样是 npm 安装，且有 bootstrap 所需的最小 profile）。
    const bootstrapStarted = Date.now()
    const bootstrapResult = await runCliJsonAsync(
      [
        'bundle',
        'install',
        `${BUNDLE_DEFS[BOOTSTRAP_BUNDLE].packageName}@${packed.get(BUNDLE_DEFS[BOOTSTRAP_BUNDLE].packageName).version}`,
        '--bundles-dir',
        dirs.bundles,
        '--registry',
        registry.baseUrl,
        '--json',
      ],
      { ...bootstrapEnv, BIO_SERVER_ENTRY: cliServerEntry },
      'CLI 安装 bootstrap Bundle',
    )
    assert.equal(bootstrapResult.ok, true, `CLI 安装 bootstrap Bundle 失败：${bootstrapResult.message}`)
    recordTiming('CLI npm 安装 bio-bundle-struct（bootstrap）', Date.now() - bootstrapStarted)
    const bootstrapTree = verifyBundleInstallTree({
      bundleId: BOOTSTRAP_BUNDLE,
      bundlesDir: dirs.bundles,
      packed,
      installedManifest: packed.get(BUNDLE_DEFS[BOOTSTRAP_BUNDLE].packageName),
    })

    // 2) 启动隔离服务端（用已安装的 struct Bundle 启动，复现"装完激活"路径）。
    const startServer = async (label, profile, envOverrides = {}) => {
      serverCount += 1
      const logFile = join(dirs.logs, `server-${serverCount}-${label}.log`)
      serverLogFiles.push(logFile)
      const env = { ...serverEnvBase(), ...envOverrides }
      if (profile === undefined) delete env.BIO_PROFILE
      else env.BIO_PROFILE = profile
      const handle = await startIsolatedServer({
        serverRoot: dirs.server,
        serverEntry,
        env,
        label,
        logFile,
      })
      log(`服务端 #${serverCount} 已启动（${handle.baseUrl}，profile=${profile ?? 'persisted/default'}）`)
      return handle
    }

    server = await startServer('bootstrap', BUNDLE_DEFS[BOOTSTRAP_BUNDLE].profileId)
    let bundlesInfo = await expectJsonOk(server.baseUrl, '/api/bundles')
    assertBuiltinProfilesNotInstalled(bundlesInfo)
    verifyInstalledBundlesApi(bundlesInfo, [BOOTSTRAP_BUNDLE])
    let profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
    assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
    assert.equal(profileInfo.capabilities?.structAnalysis, true, 'struct profile 必须装配结构分析能力')
    const serverLog = readFileSync(serverLogFiles[0], 'utf8')
    assert.match(
      serverLog,
      /从已安装 Bundle 发现原生 femrs sidecar/,
      '服务端必须从已安装 Bundle 树发现原生 femrs sidecar（FEMRS_SIDECAR_BIN/FEMRS_MODULE 已清空）',
    )
    assert.ok(bootstrapTree.kernelBinary, 'struct Bundle 树中应解析出原生 femrs sidecar 二进制')
    assert.ok(
      serverLog.includes(realpathSync(bootstrapTree.kernelBinary)),
      `服务端发现的原生 femrs sidecar 应来自 Bundle 安装树（${bootstrapTree.kernelBinary}）`,
    )
    assert.match(
      serverLog,
      /从已安装 Bundle 发现 draft-wasm\/io 内核/,
      '服务端必须从已安装 Bundle 树发现 draft-wasm/io 内核（DRAFT_MODULE 已清空）',
    )
    assert.match(
      serverLog,
      /从已安装 Bundle 发现 draft-wasm\/geom 内核/,
      '服务端必须从已安装 Bundle 树发现 draft-wasm/geom 内核（DRAFT_GEOM_MODULE 已清空）',
    )
    assert.ok(
      bootstrapTree.draftKernelRoots,
      'struct Bundle 树中应解析出 draft-wasm 内核',
    )
    for (const [label, file] of [
      ['io', bootstrapTree.draftKernelRoots.io],
      ['geom', bootstrapTree.draftKernelRoots.geom],
    ]) {
      assert.ok(
        serverLog.includes(realpathSync(file)),
        `服务端发现的 draft-wasm/${label} 内核应来自 Bundle 安装树（${file}）`,
      )
    }
    log(
      '✓ 启动即从已安装 struct Bundle 激活（无仓库 devDependencies / 无仓库内核候选路径；' +
        'fem-wasm 与 draft-wasm 均来自 Bundle 树）',
    )

    // 任务 A：当前激活且唯一可用的 Bundle 不可移除（409），不能清空 availableProfiles
    // 后把旧 runtime 留到下次重启才失败。
    const blockedActiveRemoval = await requestJson(server.baseUrl, '/api/bundles/remove', {
      method: 'POST',
      body: { id: BUNDLE_DEFS[BOOTSTRAP_BUNDLE].profileId, confirm: true },
    })
    assert.equal(
      blockedActiveRemoval.status,
      409,
      `唯一激活 Bundle 移除应返回 409，实际 HTTP ${blockedActiveRemoval.status}\n` +
        tail(blockedActiveRemoval.text, 20),
    )
    assert.equal(blockedActiveRemoval.json?.error?.code, 'last-active-profile')
    assert.match(
      blockedActiveRemoval.json?.error?.message ?? '',
      /不能移除当前激活的 Bundle/,
      '拦截文案应说明不能移除唯一激活 Bundle',
    )
    bundlesInfo = await expectJsonOk(server.baseUrl, '/api/bundles')
    verifyInstalledBundlesApi(bundlesInfo, [BOOTSTRAP_BUNDLE])
    profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
    assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
    assert.ok(
      existsSync(join(dirs.bundles, 'node_modules', ...BUNDLE_DEFS[BOOTSTRAP_BUNDLE].packageName.split('/'))),
      '被拦截的移除不应删除 Bundle 目录',
    )
    log('✓ 唯一激活 Bundle 移除被 409 拦截，运行时与安装树保持不变')

    if (!skipSolve) {
      const solveStarted = Date.now()
      const solveResult = await requestJson(server.baseUrl, '/api/solve', {
        method: 'POST',
        body: { workspace: 'portal-frame' },
        timeoutMs: 5 * 60 * 1000,
      })
      assert.equal(
        solveResult.status,
        200,
        `struct 启动后求解失败：HTTP ${solveResult.status}\n${tail(solveResult.text, 30)}`,
      )
      assert.equal(solveResult.json?.solverId, 'femrs', '求解应由 femrs 适配器完成')
      assert.ok(
        solveResult.json?.cases !== null &&
          typeof solveResult.json?.cases === 'object' &&
          !Array.isArray(solveResult.json.cases) &&
          Object.keys(solveResult.json.cases).length > 0,
        '求解响应应包含工况结果',
      )
      recordTiming('求解冒烟（femrs / portal-frame）', Date.now() - solveStarted)
      solveVerified = true
      log('✓ 求解冒烟通过：solverId=femrs，工况结果非空')
    }

    // 3) API 安装 modeling（真实 npm）→ 切走 → 卸载 struct → 通过 API 重新安装 struct。
    const installBundlesViaApi = async (bundleId) => {
      const def = BUNDLE_DEFS[bundleId]
      const before = await expectJsonOk(server.baseUrl, '/api/bundles')
      assert.ok(
        !before.installedBundles.some((bundle) => bundle.id === def.profileId),
        `安装前 /api/bundles 不应已有 ${def.profileId}`,
      )
      const install = await installViaApi(server.baseUrl, 'bundles', def.packageName)
      recordTiming(`API npm 安装 ${def.packageName}`, install.elapsedMs)
      assert.ok(install.progress.length > 0, '安装 SSE 应至少包含 progress 事件')
      const after = await expectJsonOk(server.baseUrl, '/api/bundles')
      verifyInstalledBundlesApi(after, [def.profileId])
      assert.ok(
        after.availableProfiles.some((profile) => profile.id === def.profileId),
        `安装后 availableProfiles 应包含 ${def.profileId}`,
      )
      verifyBundleInstallTree({
        bundleId,
        bundlesDir: dirs.bundles,
        packed,
        installedManifest: packed.get(def.packageName),
      })
      return { install, bundlesInfo: after }
    }

    const removeBundleViaApi = async (bundleId) => {
      const def = BUNDLE_DEFS[bundleId]
      const removeStarted = Date.now()
      const removed = await expectJsonOk(server.baseUrl, '/api/bundles/remove', {
        method: 'POST',
        body: { id: def.profileId, confirm: true },
      })
      assert.equal(removed.ok, true)
      assert.equal(removed.removedId, def.profileId)
      const after = await expectJsonOk(server.baseUrl, '/api/bundles')
      assert.ok(
        !after.installedBundles.some((bundle) => bundle.id === def.profileId),
        `移除后 /api/bundles 仍包含 ${def.profileId}`,
      )
      assert.ok(
        !after.availableProfiles.some((profile) => profile.id === def.profileId),
        `移除后 availableProfiles 仍包含 ${def.profileId}`,
      )
      assert.ok(
        !existsSync(join(dirs.bundles, 'node_modules', ...def.packageName.split('/'))),
        `移除后 Bundle 目录仍存在：${def.packageName}`,
      )
      return { removed, bundlesInfo: after, elapsedMs: Date.now() - removeStarted }
    }

    await installBundlesViaApi(SWITCH_AWAY_BUNDLE)
    let switched = await switchProfile(server.baseUrl, BUNDLE_DEFS[SWITCH_AWAY_BUNDLE].profileId)
    assert.equal(switched.switched, true)
    profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
    assertProfileHealthy(profileInfo, SWITCH_AWAY_BUNDLE)
    log(`✓ 切换到 ${BUNDLE_DEFS[SWITCH_AWAY_BUNDLE].profileId} 成功`)

    // 卸载非激活 Bundle struct，验证 uninstall 与 /api/bundles 清理
    const removeStruct = await removeBundleViaApi(BOOTSTRAP_BUNDLE)
    recordTiming('API 移除非激活的 struct Bundle', removeStruct.elapsedMs)
    log('✓ 移除非激活 Bundle struct：/api/bundles 与 availableProfiles 已清理')

    // 重新通过 API 安装 struct（这一步专门覆盖 0.1.1 的真实故障路径）
    await installBundlesViaApi(BOOTSTRAP_BUNDLE)
    switched = await switchProfile(server.baseUrl, BUNDLE_DEFS[BOOTSTRAP_BUNDLE].profileId)
    assert.equal(switched.switched, true)
    profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
    assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
    assert.equal(profileInfo.capabilities?.structAnalysis, true)
    log('✓ 通过 HTTP API 重装 struct 并切回成功')

    // 4) 插件真实 npm 安装 / 列表 / 启停 / 卸载；先安装再重启验证二者持久化。
    if (!skipPlugins) {
      const beforePlugins = await expectJsonOk(server.baseUrl, '/api/plugins')
      assert.ok(
        !beforePlugins.plugins.some((plugin) => plugin.id === PLUGIN_ID),
        `安装前 /api/plugins 不应已有 ${PLUGIN_ID}`,
      )
      const pluginInstall = await installViaApi(server.baseUrl, 'plugins', PLUGIN_TARGET)
      recordTiming(`API npm 安装 ${PLUGIN_TARGET}`, pluginInstall.elapsedMs)
      const pluginTree = verifyPluginInstallTree({ pluginsDir: dirs.plugins, packed })
      let pluginsInfo = await expectJsonOk(server.baseUrl, '/api/plugins')
      const pluginEntry = pluginsInfo.plugins.find((plugin) => plugin.id === PLUGIN_ID)
      assert.ok(pluginEntry, `/api/plugins 未列出外部插件 ${PLUGIN_ID}`)
      assert.equal(pluginEntry.source, 'user', '外部插件在 /api/plugins 中 source 应为 user')
      assert.equal(pluginEntry.packageName, PLUGIN_TARGET)
      assert.equal(pluginEntry.enabled, true, `外部插件 ${PLUGIN_ID} 应装配成功并可启用`)
      assert.equal(pluginsInfo.userPluginsDir, dirs.plugins)
      profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
      assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
      log(`✓ 插件安装并装配成功（${PLUGIN_ID}）`)

      // CLI 也读得到同一份插件目录（轻量 CLI 端到端）
      const cliPlugins = await runCliJsonAsync(
        ['plugin', 'list', '--plugins-dir', dirs.plugins, '--json'],
        serverEnvBase(),
        'CLI 列出外部插件',
      )
      assert.ok(
        cliPlugins.plugins.some((plugin) => plugin.manifest.id === PLUGIN_ID),
        `CLI plugin list 未列出 ${PLUGIN_ID}`,
      )
      log('✓ CLI plugin list 读取到同一份真实安装')

      // 5) 重启服务端：Bundle 安装、激活 profile 与外部插件都应持久化。
      await server.stop()
      server = await startServer('restart', undefined)
      bundlesInfo = await expectJsonOk(server.baseUrl, '/api/bundles')
      verifyInstalledBundlesApi(bundlesInfo, [BOOTSTRAP_BUNDLE, SWITCH_AWAY_BUNDLE])
      profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
      assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
      pluginsInfo = await expectJsonOk(server.baseUrl, '/api/plugins')
      const persistedPlugin = pluginsInfo.plugins.find((plugin) => plugin.id === PLUGIN_ID)
      assert.ok(persistedPlugin, '重启后 /api/plugins 未保留已安装的外部插件')
      assert.equal(persistedPlugin.enabled, true, '重启后外部插件应自动启用')
      log('✓ 重启后 Bundle 安装、激活 profile 与外部插件均持久化')
      if (!skipSolve) {
        const solveResult = await requestJson(server.baseUrl, '/api/solve', {
          method: 'POST',
          body: { workspace: 'portal-frame' },
          timeoutMs: 5 * 60 * 1000,
        })
        assert.equal(
          solveResult.status,
          200,
          `重启后求解失败：HTTP ${solveResult.status}\n${tail(solveResult.text, 30)}`,
        )
        assert.equal(solveResult.json?.solverId, 'femrs')
        log('✓ 重启后 struct 求解依然可用')
      }

      // 启用 / 禁用外部插件（真实 reconfigure）
      const disable = await expectJsonOk(server.baseUrl, '/api/plugins/toggle', {
        method: 'POST',
        body: { id: PLUGIN_ID, enabled: false, confirm: true },
      })
      assert.equal(disable.reload, true, '禁用外部插件后应触发运行时重建')
      assert.ok(disable.disabled.includes(PLUGIN_ID), '禁用响应 disabled 应包含外部插件')
      assert.equal(disable.plugins.find((plugin) => plugin.id === PLUGIN_ID)?.enabled, false)
      log('✓ 禁用外部插件成功')
      const enable = await expectJsonOk(server.baseUrl, '/api/plugins/toggle', {
        method: 'POST',
        body: { id: PLUGIN_ID, enabled: true, confirm: true },
      })
      assert.equal(enable.reload, true, '启用外部插件后应触发运行时重建')
      assert.ok(!enable.disabled.includes(PLUGIN_ID), '启用响应 disabled 不应包含外部插件')
      assert.equal(enable.plugins.find((plugin) => plugin.id === PLUGIN_ID)?.enabled, true)
      profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
      assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
      log('✓ 重新启用外部插件成功')

      // 卸载插件：npm uninstall + 清理 /api/plugins 与 package.json
      const pluginRemoved = await expectJsonOk(server.baseUrl, '/api/plugins/remove', {
        method: 'POST',
        body: { id: PLUGIN_ID, confirm: true },
      })
      assert.equal(pluginRemoved.ok, true)
      assert.equal(pluginRemoved.removedId, PLUGIN_ID)
      verifyPluginRemovedTree(dirs.plugins)
      pluginsInfo = await expectJsonOk(server.baseUrl, '/api/plugins')
      assert.ok(
        !pluginsInfo.plugins.some((plugin) => plugin.id === PLUGIN_ID),
        `移除后 /api/plugins 仍包含 ${PLUGIN_ID}`,
      )
      profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
      assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
      log('✓ 卸载外部插件成功，node_modules 与 package.json 已清理')
    } else {
      // skipPlugins 时仍做重启持久化验证
      await server.stop()
      server = await startServer('restart', undefined)
      bundlesInfo = await expectJsonOk(server.baseUrl, '/api/bundles')
      verifyInstalledBundlesApi(bundlesInfo, [BOOTSTRAP_BUNDLE, SWITCH_AWAY_BUNDLE])
      profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
      assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
      log('✓ 重启后 Bundle 安装与激活 profile 持久化')
    }

    // 6) 移除激活中的 modeling：应回退到默认 struct（默认 profile 已安装）。
    switched = await switchProfile(server.baseUrl, BUNDLE_DEFS[SWITCH_AWAY_BUNDLE].profileId)
    assert.equal(switched.switched, true)
    profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
    assertProfileHealthy(profileInfo, SWITCH_AWAY_BUNDLE)
    const removeActive = await expectJsonOk(server.baseUrl, '/api/bundles/remove', {
      method: 'POST',
      body: { id: SWITCH_AWAY_BUNDLE, confirm: true },
    })
    assert.equal(removeActive.reload, true, '移除激活 Bundle 应触发回退与重载')
    assert.equal(removeActive.restartRequired, false, '存在可回退 profile 时不应要求重启')
    profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
    assert.equal(profileInfo.profile.id, BUNDLE_DEFS[BOOTSTRAP_BUNDLE].profileId, '应回退到默认 struct')
    bundlesInfo = await expectJsonOk(server.baseUrl, '/api/bundles')
    assert.ok(
      !bundlesInfo.installedBundles.some((bundle) => bundle.id === SWITCH_AWAY_BUNDLE),
      '移除激活 Bundle 后 /api/bundles 仍包含它',
    )
    log('✓ 移除激活 Bundle 后回退到 struct')

    // 7) 其余 Bundle：安装 → 切换（cad 由 Bundle 自带 draft-wasm）→ 切回 → 卸载。
    const extraBundles = testedBundleIds.filter(
      (id) => id !== BOOTSTRAP_BUNDLE && id !== SWITCH_AWAY_BUNDLE,
    )
    for (const bundleId of extraBundles) {
      // Bundle 在 /api/bundles 里的 id 来自 bundle.json（cad 包叫 bio-bundle-cad，但 bundle id 是 cad-only）。
      const bundleApiId = BUNDLE_DEFS[bundleId].profileId
      const beforeInstall = await expectJsonOk(server.baseUrl, '/api/bundles')
      assert.ok(
        !beforeInstall.installedBundles.some((bundle) => bundle.id === bundleApiId),
        `安装前 /api/bundles 不应已有 ${bundleApiId}`,
      )
      const install = await installViaApi(server.baseUrl, 'bundles', BUNDLE_DEFS[bundleId].packageName)
      recordTiming(`API npm 安装 ${BUNDLE_DEFS[bundleId].packageName}`, install.elapsedMs)
      const afterInstall = await expectJsonOk(server.baseUrl, '/api/bundles')
      verifyInstalledBundlesApi(afterInstall, [bundleApiId])
      assert.ok(
        afterInstall.availableProfiles.some((profile) => profile.id === bundleApiId),
        `安装后 availableProfiles 应包含 ${bundleApiId}`,
      )
      verifyBundleInstallTree({
        bundleId,
        bundlesDir: dirs.bundles,
        packed,
        installedManifest: packed.get(BUNDLE_DEFS[bundleId].packageName),
      })
      const switchedNow = await switchProfile(server.baseUrl, bundleApiId)
      assert.equal(switchedNow.switched, true)
      profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
      assertProfileHealthy(profileInfo, bundleId)
      if (bundleId === 'cad') {
        assert.equal(profileInfo.capabilities?.cad, true, 'cad profile 必须装配 CAD 能力')
        assert.ok(
          (profileInfo.plugins ?? []).includes('bio-plugin-cad'),
          'cad profile 必须装配 bio-plugin-cad',
        )
        cadActivation = 'verified'
        log('✓ cad-only 激活成功（draft-wasm 由 Bundle 依赖提供）')
      }
      // 切回 struct，再卸载非激活 Bundle
      await switchProfile(server.baseUrl, BUNDLE_DEFS[BOOTSTRAP_BUNDLE].profileId)

      if (bundleId === 'cad') {
        // 负向覆盖：Bundle 视图缺少 draft-wasm 时，cad 切换应显式 409 且运行时保持
        // struct（不能先 dispose 再发现失败，也不能回退到本地 draft-rs）。
        const bundlesNoDraft = join(tempRoot, 'bundles-no-draft')
        createBundlesViewWithoutDraftWasm(dirs.bundles, bundlesNoDraft)
        await server.stop()
        server = await startServer(
          'no-draft-kernel',
          BUNDLE_DEFS[BOOTSTRAP_BUNDLE].profileId,
          { BIO_BUNDLES_DIR: bundlesNoDraft },
        )
        profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
        assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
        const missingDraft = await requestJson(server.baseUrl, '/api/profile/switch', {
          method: 'POST',
          body: { profileId: bundleApiId, confirm: true },
          timeoutMs: 120_000,
        })
        assert.equal(
          missingDraft.status,
          409,
          `缺 draft-wasm 时切换 cad 应 409，实际 HTTP ${missingDraft.status}\n` +
            tail(missingDraft.text, 20),
        )
        assert.equal(missingDraft.json?.error?.code, 'draft-module-missing')
        profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
        assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
        const noDraftLog = readFileSync(server.logFile, 'utf8')
        assert.doesNotMatch(
          noDraftLog,
          /从已安装 Bundle 发现 draft-wasm/,
          '不含 draft-wasm 的 Bundle 视图不应发现 draft 内核',
        )
        assert.match(noDraftLog, /未找到 draft-geom 的 WASM 产物/)
        log('✓ 缺 draft-wasm 时 cad 切换显式 409，运行时保持 struct 且未发现 Bundle 内核')
        await server.stop()
        server = await startServer('after-no-draft-kernel', BUNDLE_DEFS[BOOTSTRAP_BUNDLE].profileId)
      }
      const removed = await expectJsonOk(server.baseUrl, '/api/bundles/remove', {
        method: 'POST',
        body: { id: bundleApiId, confirm: true },
      })
      assert.equal(removed.ok, true)
      assert.ok(
        !existsSync(join(dirs.bundles, 'node_modules', ...BUNDLE_DEFS[bundleId].packageName.split('/'))),
        `卸载后 Bundle 目录仍存在：${BUNDLE_DEFS[bundleId].packageName}`,
      )
      const afterRemove = await expectJsonOk(server.baseUrl, '/api/bundles')
      assert.ok(
        !afterRemove.installedBundles.some((bundle) => bundle.id === bundleApiId),
        `/api/bundles 卸载后仍包含 ${bundleApiId}`,
      )
      log(`✓ ${bundleId} Bundle 安装、验证与卸载完成`)
    }

    // 8) 最后检查运行时仍健康，再收集统计。
    profileInfo = await expectJsonOk(server.baseUrl, '/api/profile')
    assertProfileHealthy(profileInfo, BOOTSTRAP_BUNDLE)
    registryStats = registry.getStats()
    for (const id of testedBundleIds) {
      const pkgName = BUNDLE_DEFS[id].packageName
      assert.ok(
        (registryStats.tarballs[pkgName] ?? 0) > 0,
        `本地 registry 未记录 ${pkgName} 的 tarball 下载：npm 没有真实安装该包`,
      )
      assert.ok(
        (registryStats.metadata[pkgName] ?? 0) > 0,
        `本地 registry 未记录 ${pkgName} 的 metadata 请求`,
      )
    }
    const expectedFemrsPkg = expectedFemrsKernelPackage()
    assert.ok(
      (registryStats.proxied[expectedFemrsPkg] ?? 0) > 0,
      `本地 registry 未代理请求 ${expectedFemrsPkg}（struct 求解内核）`,
    )
    if (expectedFemrsPkg !== FEMRS_WASM_PACKAGE) {
      // npm 11 会为 optional peerDependency 预读 packument 元数据，但不会下载 tarball 或安装；
      // 结合前面的安装树检查，这里断言 tarball 代理次数为 0。
      assert.equal(
        registryStats.proxiedTarballs[FEMRS_WASM_PACKAGE] ?? 0,
        0,
        `ADR-0080：支持原生 sidecar 的平台默认不应从上游下载可选 ${FEMRS_WASM_PACKAGE} tarball`,
      )
    }
    assert.ok(
      (registryStats.proxied[DRAFT_WASM_PACKAGE] ?? 0) > 0,
      `本地 registry 未代理请求 ${DRAFT_WASM_PACKAGE}（cad/struct 图纸内核）`,
    )
    if (!skipPlugins) {
      assert.ok(
        (registryStats.tarballs[PLUGIN_TARGET] ?? 0) > 0,
        `本地 registry 未记录 ${PLUGIN_TARGET} 的 tarball 下载`,
      )
    }

    console.log('')
    log(`✅ Bundle/插件真实安装生命周期 E2E 通过（总耗时 ${formatDuration(Date.now() - startedAt)}）`)
    log(`  Bundle：${testedBundleIds.join(', ')}；插件：${skipPlugins ? '跳过' : PLUGIN_TARGET}`)
    log(`  求解冒烟：${solveVerified ? '通过' : skipSolve ? '跳过' : '未运行'}`)
    log(`  Bundle 树：${bootstrapTree.manifest.name}@${bootstrapTree.manifest.version}`)
    log(`  cad 激活：${cadActivation}`)
    log(
      `  本地 registry：workspace metadata=${Object.keys(registryStats.metadata).length}，` +
        `tarball=${Object.keys(registryStats.tarballs).length}，` +
        `代理外部包=${Object.keys(registryStats.proxied).length}`,
    )
    if (warnings.length > 0) {
      console.log('')
      log('告警 / 已知发布缺口：')
      for (const message of warnings) log(`  - ${message}`)
    }
    if (keep) log(`--keep：临时目录保留在 ${tempRoot}`)
  } catch (error) {
    console.error('')
    console.error('[e2e] ❌ 失败')
    console.error(error instanceof Error ? error.stack ?? error.message : String(error))
    if (registry !== undefined) {
      console.error('[e2e] 本地 registry 统计：')
      console.error(JSON.stringify(registry.getStats(), null, 2))
    }
    if (server !== undefined) {
      console.error(`[e2e] 服务端日志（tail ${server.label}）：`)
      console.error(server.logTail(120))
    }
    if (serverLogFiles.length > 0) {
      console.error(`[e2e] 服务端日志文件：${serverLogFiles.join(', ')}`)
    }
    console.error(`[e2e] 临时目录：${tempRoot}${keep ? '（保留）' : '（失败后仍会清理）'}`)
    throw error
  } finally {
    if (server !== undefined) {
      try {
        await server.stop()
      } catch {
        // ignore
      }
    }
    if (registry !== undefined) {
      try {
        await registry.close()
      } catch {
        // ignore
      }
    }
    if (!keep) {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (invokedDirectly) {
  let exitCode = 0
  try {
    await main()
  } catch {
    exitCode = 1
  }
  process.exit(exitCode)
}
