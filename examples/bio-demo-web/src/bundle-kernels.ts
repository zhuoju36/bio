/**
 * 官方 Bundle 自带的图纸内核（`@building-in-one/draft-wasm`）发现与采纳。
 *
 * Bundle 安装在 `~/.bio/bundles`，不在服务端自身的 Node 解析链里；`cad` / `struct`
 * Bundle 把 `@building-in-one/draft-wasm` 声明为依赖后，服务端需要在启动和 Bundle
 * 安装刷新时从已安装 Bundle 目录补查 `./io` 与 `./geom` 入口。
 *
 * 优先级与既有 femrs 发现保持同一口径：
 *   显式环境变量（`DRAFT_MODULE` / `BIO_DRAFT_MODULE` / `DRAFT_GEOM_MODULE`）
 *   → 服务端自身解析链 / 仓库候选路径 → 已安装 Bundle 目录。
 * 本模块只在环境变量**未设置**时写入，绝不覆盖显式配置（包括指向错误路径的
 * 显式配置：错配置应当明确报错，而不是被静默替换）。
 */

import { DRAFT_MODULE_ALIAS_ENV, DRAFT_MODULE_ENV } from './draft-module.ts'
import { resolveOptionalPackageEntryFromDir } from './runtime-paths.ts'

export const DRAFT_GEOM_MODULE_ENV = 'DRAFT_GEOM_MODULE'
export const DRAFT_WASM_IO_SPECIFIER = '@building-in-one/draft-wasm/io'
export const DRAFT_WASM_GEOM_SPECIFIER = '@building-in-one/draft-wasm/geom'

export type OptionalEntryResolver = (specifier: string, dir: string) => string | undefined

export interface InstalledBundleDraftKernels {
  /** 从 Bundle 目录解析到的 `draft_io.js` 绝对路径。 */
  readonly io?: string
  /** 从 Bundle 目录解析到的 `draft_geom.js` 绝对路径。 */
  readonly geom?: string
}

function hasValue(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim() !== ''
}

/**
 * 按 roots 顺序（具体 Bundle 根目录优先于 `bundlesDir` 聚合目录）查找两个内核入口。
 * 找不到返回空对象，不抛异常；命中第一个即停止。
 */
export function discoverInstalledBundleDraftKernels(
  roots: readonly string[],
  resolveEntry: OptionalEntryResolver = resolveOptionalPackageEntryFromDir,
): InstalledBundleDraftKernels {
  const find = (specifier: string): string | undefined => {
    for (const root of roots) {
      const found = resolveEntry(specifier, root)
      if (found !== undefined) return found
    }
    return undefined
  }
  const io = find(DRAFT_WASM_IO_SPECIFIER)
  const geom = find(DRAFT_WASM_GEOM_SPECIFIER)
  return {
    ...(io !== undefined ? { io } : {}),
    ...(geom !== undefined ? { geom } : {}),
  }
}

/**
 * 从已安装 Bundle 补全**未显式配置**的 draft 内核环境变量。
 *
 * 返回本次实际采纳的路径（供调用方打印清晰日志）；显式配置的变量保持原值，
 * 不会被覆盖，也不会出现在返回结果里。
 */
export function adoptInstalledBundleDraftKernels(options: {
  readonly roots: readonly string[]
  readonly env: NodeJS.ProcessEnv
  readonly resolveEntry?: OptionalEntryResolver
}): InstalledBundleDraftKernels {
  const { roots, env, resolveEntry } = options
  const ioConfigured = hasValue(env[DRAFT_MODULE_ENV]) || hasValue(env[DRAFT_MODULE_ALIAS_ENV])
  const geomConfigured = hasValue(env[DRAFT_GEOM_MODULE_ENV])
  if (ioConfigured && geomConfigured) return {}

  const discover = (specifier: string): string | undefined => {
    for (const root of roots) {
      const found = (resolveEntry ?? resolveOptionalPackageEntryFromDir)(specifier, root)
      if (found !== undefined) return found
    }
    return undefined
  }

  const adopted: { io?: string; geom?: string } = {}
  if (!ioConfigured) {
    const io = discover(DRAFT_WASM_IO_SPECIFIER)
    if (io !== undefined) {
      env[DRAFT_MODULE_ENV] = io
      adopted.io = io
    }
  }
  if (!geomConfigured) {
    const geom = discover(DRAFT_WASM_GEOM_SPECIFIER)
    if (geom !== undefined) {
      env[DRAFT_GEOM_MODULE_ENV] = geom
      adopted.geom = geom
    }
  }
  return adopted
}
