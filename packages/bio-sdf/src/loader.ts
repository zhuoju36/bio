/**
 * libfive wasm 模块装载器（Node）。
 *
 * ## 为什么自己写这一层
 *
 * Emscripten 的 `-sMODULARIZE=1 -sEXPORT_ES6=1` 产物默认通过 `import.meta.url`
 * + `fetch` 找 `.wasm`，在 worker / 打包后的 `dist` / 测试的 `src` 三种位置下
 * 路径都可能指错（`bio-solid` 的 OCCT 装载器踩过同一个坑）。这里改为：
 *
 *  - **模块**用 `new URL('../vendor/libfive/dist/libfive_sdf.mjs', import.meta.url)`
 *    动态 import，`src/loader.ts` 与 `dist/loader.js` 都能解析到包根的 vendor；
 *  - **wasm** 在 Node 下用 `readFileSync` 读成 `wasmBinary` 交给 Emscripten，
 *    完全绕开 `locateFile` / fetch。
 *
 * ## 单例
 *
 * wasm 编译一次约 40 ms，但 wasm 线性内存只能增长、不能归还；一个进程里每个
 * worker 只应该有一份。`loadLibfive()` 缓存**成功**的 Promise（失败会清空，
 * 允许调用方重试一次坏路径）。
 *
 * ## 浏览器
 *
 * 本包第一版只实现 Node worker；但资产定位已经用 `new URL` 写好，浏览器侧
 * 后续只需传 `wasmBinary`（例如从 `?url` 资源 fetch）或实现自己的
 * `readWasmBinary`。当前浏览器传 `wasmUrl` 会得到明确的 `sdf-kernel-error`
 * （`field: 'wasm'`），不会静默加载失败。
 */

import { readFileSync } from 'node:fs'

import { sdfError, sdfErrorFromUnknown } from './types.ts'

/** wasm 返回的网格原始数据（已去掉 libfive 的 0 号占位顶点）。 */
export interface LibfiveMesh {
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly vertexCount: number
  readonly triangleCount: number
  /** 有效最小特征尺寸（最长边 / resolution，米）。 */
  readonly minFeature: number
  /** wasm 内部计时（毫秒）。 */
  readonly meshMs: number
  /** `[minX,minY,minZ,maxX,maxY,maxZ]`，已含 padding。 */
  readonly bounds: readonly number[]
  /** libfive 实际每轴 octree cell 数（2 的幂）。 */
  readonly cells: number
}

/** Emscripten 模块面（与 `vendor/libfive/libfive_sdf.d.ts` 对应）。 */
export interface LibfiveModule {
  createTree(json: string): number
  eval(handle: number, x: number, y: number, z: number): number
  mesh(
    handle: number,
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    resolution: number,
  ): LibfiveMesh | null
  dispose(handle: number): void
  lastError(): string
  version(): string
  heapBytes(): number
}

/** Emscripten 工厂的入参。 */
export interface LibfiveModuleOptions {
  readonly locateFile?: (path: string, prefix: string) => string
  readonly wasmBinary?: ArrayBuffer | Uint8Array
  readonly print?: (text: string) => void
  readonly printErr?: (text: string) => void
}

/** `createLibfiveSdf(options?) => Promise<Module>`。 */
type LibfiveFactory = (options?: LibfiveModuleOptions) => Promise<LibfiveModule>

/** 装载参数。默认值指向包内 vendor 产物；测试/自定义构建可覆盖。 */
export interface LoadLibfiveOptions {
  /** 覆盖 Emscripten glue 的 URL。 */
  readonly moduleUrl?: URL | string
  /** 覆盖 `.wasm` 的 URL（仍是 Node 文件 URL）。 */
  readonly wasmUrl?: URL | string
  /** 覆盖 `.wasm` 的本地路径（字符串，优先于 `wasmUrl`）。 */
  readonly wasmPath?: string
  /** 直接给二进制（浏览器 / 预读场景）；给了就完全不碰磁盘。 */
  readonly wasmBinary?: ArrayBuffer | Uint8Array
}

/** 包内 wasm 资产位置；`scripts/check-wasm.mjs` 与 README 也以此为准。 */
export function libfiveAssetUrls(): { readonly moduleUrl: URL; readonly wasmUrl: URL } {
  return {
    moduleUrl: new URL('../vendor/libfive/dist/libfive_sdf.mjs', import.meta.url),
    wasmUrl: new URL('../vendor/libfive/dist/libfive_sdf.wasm', import.meta.url),
  }
}

let singleton: Promise<LibfiveModule> | null = null

/**
 * 装载（或复用）libfive wasm 模块。
 *
 * 单例：第一次调用的 `options` 生效；后续调用直接返回同一实例。需要独立
 * 内存空间时请新开 worker（这也是默认实现的做法）。
 */
export function loadLibfive(options: LoadLibfiveOptions = {}): Promise<LibfiveModule> {
  if (singleton === null) {
    singleton = instantiate(options).catch((error: unknown) => {
      // 失败不缓存：路径写错时下一次请求可以换配置重试，而不是永久 503。
      singleton = null
      throw error
    })
  }
  return singleton
}

async function instantiate(options: LoadLibfiveOptions): Promise<LibfiveModule> {
  const assets = libfiveAssetUrls()
  const moduleUrl =
    options.moduleUrl === undefined ? assets.moduleUrl : new URL(String(options.moduleUrl), import.meta.url)
  const wasmBinary = options.wasmBinary ?? readWasmBinary(options, assets.wasmUrl)

  let factory: LibfiveFactory
  try {
    // 动态 URL：不能写成静态 import（tsc 会把路径解析成相对模块）。
    const imported: unknown = await import(moduleUrl.href)
    factory = defaultFactoryOf(imported)
  } catch (error) {
    throw sdfErrorFromUnknown(
      error,
      'sdf-kernel-error',
      `无法加载 libfive glue（${moduleUrl.href}）`,
      'wasm',
    )
  }

  let module: LibfiveModule
  try {
    module = await factory({ wasmBinary })
  } catch (error) {
    throw sdfErrorFromUnknown(error, 'sdf-kernel-error', 'libfive wasm 实例化失败', 'wasm')
  }
  assertModuleSurface(module)
  return module
}

/** 从动态 import 结果里取默认工厂，并在类型上收紧。 */
function defaultFactoryOf(imported: unknown): LibfiveFactory {
  if (typeof imported !== 'object' || imported === null) {
    throw sdfError('sdf-kernel-error', 'libfive glue 没有导出对象', 'wasm')
  }
  const candidate = (imported as { default?: unknown }).default
  if (typeof candidate !== 'function') {
    throw sdfError('sdf-kernel-error', 'libfive glue 缺少默认工厂函数', 'wasm')
  }
  // 断言安全：上面已确认是函数；Emscripten 工厂的调用面由 assertModuleSurface 兜底。
  return candidate as LibfiveFactory
}

/** 读 wasm 文件；非 file: URL（浏览器）给出可操作的错误。 */
function readWasmBinary(options: LoadLibfiveOptions, defaultUrl: URL): Uint8Array {
  if (options.wasmPath !== undefined) {
    try {
      return readFileSync(options.wasmPath)
    } catch (error) {
      throw sdfErrorFromUnknown(
        error,
        'sdf-kernel-error',
        `无法读取 libfive wasm（${options.wasmPath}）`,
        'wasm',
      )
    }
  }
  const wasmUrl =
    options.wasmUrl === undefined ? defaultUrl : new URL(String(options.wasmUrl), import.meta.url)
  if (wasmUrl.protocol !== 'file:') {
    throw sdfError(
      'sdf-kernel-error',
      '当前是浏览器/非文件环境：请通过 wasmBinary 传入 .wasm 二进制，或使用 Node worker。',
      'wasm',
    )
  }
  try {
    return readFileSync(wasmUrl)
  } catch (error) {
    throw sdfErrorFromUnknown(
      error,
      'sdf-kernel-error',
      `无法读取 libfive wasm（${wasmUrl.href}）`,
      'wasm',
    )
  }
}

/** 模块面完整性检查：缺函数说明构建坏了，直接拒绝而不是等首个请求崩。 */
function assertModuleSurface(module: LibfiveModule): void {
  const required = [
    'createTree',
    'eval',
    'mesh',
    'dispose',
    'lastError',
    'version',
    'heapBytes',
  ] as const
  for (const name of required) {
    if (typeof module[name] !== 'function') {
      throw sdfError('sdf-kernel-error', `libfive wasm 缺少导出函数 ${name}`, 'wasm')
    }
  }
}
