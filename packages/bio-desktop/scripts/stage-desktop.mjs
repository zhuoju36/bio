#!/usr/bin/env node
/**
 * 打包准备脚本：
 *  1. 清理并生成 `packages/bio-desktop/stage/` 暂存目录；
 *  2. 装配极简 Electron 主进程壳子到 `stage/app/`（`dist/` + `build/` + 无 workspace 依赖的 `package.json`）；
 *  3. 通过 `pnpm deploy --prod --legacy` 展平并部署 `@building-in-one/bio-server` 到 `stage/resources/server/`；
 *  4. 同样方式预置默认三维建模套件 `@building-in-one/bio-suite-modeling` 到 `stage/resources/bundled-suites/`，
 *     保证无网首次双开即可直接工作，同时后续仍可在「设置 → 专业套件」按需增删更新。
 */

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(scriptDir, '..')
const repoRoot = resolve(packageRoot, '../..')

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
const suiteStage = join(
  stageRoot,
  'resources',
  'bundled-suites',
  'node_modules',
  '@building-in-one',
  'bio-suite-modeling',
)

rmSync(stageRoot, { recursive: true, force: true })
mkdirSync(appStage, { recursive: true })
mkdirSync(dirname(suiteStage), { recursive: true })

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
    },
    null,
    2,
  )}\n`,
  'utf8',
)

const runPnpm = (args) => {
  const cmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  execFileSync(cmd, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
}

console.log('[bio-desktop] 部署展平 @building-in-one/bio-server → stage/resources/server')
runPnpm(['--filter', '@building-in-one/bio-server', 'deploy', '--prod', '--legacy', serverStage])

console.log('[bio-desktop] 预置默认套件 @building-in-one/bio-suite-modeling → stage/resources/bundled-suites')
runPnpm([
  '--filter',
  '@building-in-one/bio-suite-modeling',
  'deploy',
  '--prod',
  '--legacy',
  suiteStage,
])

console.log(`[bio-desktop] Staging 完成（version=${version}）：${stageRoot}`)
