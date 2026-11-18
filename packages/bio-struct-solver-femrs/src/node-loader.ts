import { createRequire } from 'node:module'
import { isAbsolute, resolve } from 'node:path'

import type { FemrsModule } from './module.ts'

/**
 * 从文件路径加载 femrs 的 **Node 目标**产物。
 *
 * femrs 的 `wasm-pack --target nodejs` 产物是 CommonJS，
 * 因此这里用 `createRequire` 加载——ESM 包无法直接 `import` CJS 的 `.js`。
 *
 * > **为什么用路径而不是包名依赖？**
 * > femrs 尚未发布到 npm（其 ROADMAP 的 P8），且 wasm 产物是构建物、不入库。
 * > 因此平台侧不硬编码对它的 npm 依赖，由调用方给出路径。
 * > 待 femrs 发布后，这里可以换成 `import('femrs')`。
 *
 * 仅限 Node 环境；浏览器请用 `wasm-pack --target web` 的产物自行加载。
 */
export function createNodeLoader(options: {
  /** `femrs.js` 的路径。相对路径按当前工作目录解析。 */
  readonly modulePath: string
}): () => Promise<FemrsModule> {
  const path = isAbsolute(options.modulePath)
    ? options.modulePath
    : resolve(process.cwd(), options.modulePath)
  const require = createRequire(import.meta.url)

  return async () => {
    const loaded = require(path) as FemrsModule
    // CJS 的 default 包装（若存在）优先
    const candidate = (loaded as unknown as { default?: FemrsModule }).default ?? loaded
    if (typeof candidate.FemModel !== 'function') {
      throw new Error(`该模块不是 femrs 的 WASM 产物（缺少 FemModel）: ${path}`)
    }
    return candidate
  }
}
