/**
 * 跨平台目录解析、WASM 依赖探测与浏览器启动命令构造。
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 默认用户数据目录：
 * - Windows 优先 `%APPDATA%\BiO\data`（避免写入只读程序目录）；
 * - macOS / Linux 使用 `~/.bio/data`。
 */
export function resolveDefaultDataDir(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  if (platform === 'win32') {
    const appData = env['APPDATA']?.trim()
    if (appData) return join(appData, 'BiO', 'data')
    return join(home, 'AppData', 'Roaming', 'BiO', 'data')
  }
  return join(home, '.bio', 'data')
}

/** 构造各平台打开浏览器命令（始终用数组传参，不拼 shell）。 */
export function buildOpenBrowserCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
): { readonly command: string; readonly args: readonly string[] } {
  if (platform === 'win32') {
    return { command: 'cmd', args: ['/c', 'start', '', url] }
  }
  if (platform === 'darwin') {
    return { command: 'open', args: [url] }
  }
  return { command: 'xdg-open', args: [url] }
}

/** 安全解析可选 npm 包入口；不存在时返回 undefined。 */
export function resolveOptionalNpmEntry(
  specifier: string,
  fromUrl: string = import.meta.url,
): string | undefined {
  try {
    const require = createRequire(fromUrl)
    const found = require.resolve(specifier)
    return existsSync(found) ? found : undefined
  } catch {
    return undefined
  }
}

const FEMRS_NATIVE_PACKAGE_BY_TARGET: Readonly<Record<string, string>> = Object.freeze({
  'linux-x64': '@building-in-one/fem-native-linux-x64',
  'win32-x64': '@building-in-one/fem-native-win32-x64',
  'darwin-arm64': '@building-in-one/fem-native-darwin-arm64',
})

/**
 * 解析随包分发的内核环境变量补丁（原生 femrs sidecar + 可选 WASM）：仅在用户未显式设置时注入。
 */
export function resolveBundledWasmEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fromUrl: string = import.meta.url,
): Record<string, string> {
  const extra: Record<string, string> = {}

  if (!env['FEMRS_SIDECAR_BIN']?.trim()) {
    const pkgName = FEMRS_NATIVE_PACKAGE_BY_TARGET[`${process.platform}-${process.arch}`]
    if (pkgName !== undefined) {
      const pkgJson = resolveOptionalNpmEntry(`${pkgName}/package.json`, fromUrl)
      if (pkgJson !== undefined) {
        const binName = process.platform === 'win32' ? 'femrs.exe' : 'femrs'
        const binPath = join(dirname(pkgJson), 'bin', binName)
        if (existsSync(binPath)) extra['FEMRS_SIDECAR_BIN'] = binPath
      }
    }
  }
  if (!env['FEMRS_MODULE']?.trim()) {
    const fem = resolveOptionalNpmEntry('@building-in-one/fem-wasm', fromUrl)
    if (fem !== undefined) extra['FEMRS_MODULE'] = fem
  }
  if (!env['DRAFT_MODULE']?.trim() && !env['BIO_DRAFT_MODULE']?.trim()) {
    const draftIo = resolveOptionalNpmEntry('@building-in-one/draft-wasm/io', fromUrl)
    if (draftIo !== undefined) extra['DRAFT_MODULE'] = draftIo
  }
  if (!env['DRAFT_GEOM_MODULE']?.trim()) {
    const draftGeom = resolveOptionalNpmEntry('@building-in-one/draft-wasm/geom', fromUrl)
    if (draftGeom !== undefined) extra['DRAFT_GEOM_MODULE'] = draftGeom
  }

  return extra
}

/**
 * 定位 BiO Web 服务端入口（优先显式 `BIO_SERVER_ENTRY`，其次 npm 包，其次 monorepo 相对路径）。
 */
export function resolveServerEntry(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fromUrl: string = import.meta.url,
): string | undefined {
  const explicit = env['BIO_SERVER_ENTRY']?.trim()
  if (explicit) {
    const abs = resolve(explicit)
    return existsSync(abs) ? abs : undefined
  }

  for (const specifier of [
    '@building-in-one/bio-server/dist/server.js',
    '@building-in-one/bio-example-demo-web/dist/server.js',
  ]) {
    const found = resolveOptionalNpmEntry(specifier, fromUrl)
    if (found !== undefined) return found
  }

  // Monorepo 开发回退：packages/bio-cli/{src,dist} -> ../../examples/bio-demo-web/{dist/server.js,server.ts}
  const here = dirname(fileURLToPath(fromUrl))
  for (const rel of [
    '../../../examples/bio-demo-web/dist/server.js',
    '../../../examples/bio-demo-web/server.ts',
    '../../examples/bio-demo-web/dist/server.js',
    '../../examples/bio-demo-web/server.ts',
  ]) {
    const candidate = resolve(here, rel)
    if (existsSync(candidate)) return candidate
  }

  return undefined
}
