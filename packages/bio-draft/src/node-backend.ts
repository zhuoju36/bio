import { createRequire } from 'node:module'
import { isAbsolute, resolve } from 'node:path'

import type { DraftBackend } from './types.ts'

/** 后端 WASM 模块的结构化类型（只声明用到的那部分）。 */
export interface DraftIoModule {
  /** 读图纸，返回契约约定的扁平 JSON。 */
  read_drawing(bytes: Uint8Array, format: string): string
  /** 内核版本。 */
  version(): string
  /** 把扁平 JSON 写成 DXF，返回字节。 */
  write_dxf?(json: string): Uint8Array
}

/**
 * 从文件路径加载 `draft-io` 的 **Node 目标** WASM 产物。
 *
 * 与 femrs 的 `createNodeLoader` 同一模式：平台不硬编码对 Rust 仓库的
 * npm 依赖，由调用方给出路径；也没有包名依赖可以产生版本漂移。
 *
 * > 仅限 Node 环境。浏览器请用 `--target web` 的产物自行加载。
 */
export function createDraftNodeBackend(options: {
  /** `draft_io.js` 的路径。相对路径按当前工作目录解析。 */
  readonly modulePath: string
}): DraftBackend {
  const path = isAbsolute(options.modulePath)
    ? options.modulePath
    : resolve(process.cwd(), options.modulePath)
  const require = createRequire(import.meta.url)

  let cached: DraftIoModule | undefined
  const load = (): DraftIoModule => {
    if (cached) return cached
    const loaded = require(path) as DraftIoModule & { default?: DraftIoModule }
    const candidate = loaded.default ?? loaded
    if (typeof candidate.read_drawing !== 'function') {
      throw new Error(`该模块不是 draft-io 的 WASM 产物（缺少 read_drawing）: ${path}`)
    }
    cached = candidate
    return candidate
  }

  return {
    get name() {
      return 'draft-io'
    },
    get version() {
      return load().version()
    },
    read(bytes: Uint8Array, format: 'auto' | 'dxf' | 'dwg') {
      return load().read_drawing(bytes, format)
    },
    write(json: string) {
      const module = load()
      if (typeof module.write_dxf !== 'function') {
        throw new Error('draft-io 产物不支持写出（缺少 write_dxf）——请重新生成 wasm')
      }
      return module.write_dxf(json)
    },
  }
}
