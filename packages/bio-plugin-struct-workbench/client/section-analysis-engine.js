/**
 * 浏览器侧的**截面分析引擎**注入点（工作台客户端）。
 *
 * 截面分析（纤维离散 / M-φ / PM）的唯一实现是
 * `@building-in-one/bio-struct-analysis` 的 `fiber-section.ts` /
 * `moment-curvature.ts`。浏览器不能直接 import 服务端 TypeScript 源码，
 * 所以由宿主把该包 **dist** 的入口模块（`/vendor/bio-struct-analysis/index.js`）
 * 注入这里；对话框只认这层接口，不 import 服务端包（与
 * `section-shape-registry.js` 同一套做法）。
 *
 * ## 为什么要有这一层（而不是在对话框里直接 `import()`）
 *
 *  - **一处缓存**：连续打开对话框不重复加载；失败不缓存（下次重试）；
 *  - **可测**：Node 测试通过 {@link setSectionAnalysisEngine} 注入替身，
 *    断言"对话框真的调用了引擎、真的拿到点"，不依赖真实构建产物；
 *  - **失败可解释**：加载失败/接口缺方法时给可操作错误（"请先 pnpm run build"），
 *    而不是让对话框弹一个空图。
 *
 * ## 引擎契约（只要这三个函数）
 *
 * ```js
 * {
 *   fiberSection(input) -> FiberSection,      // 纤维离散 + A/Iu/Iv 汇总
 *   momentCurvature(input) -> result,         // { points, yieldMoment?, ... }
 *   pmInteraction(input) -> result,           // { points, ... }
 * }
 * ```
 *
 * 输入/输出字段以 `packages/bio-struct-analysis/src/fiber-section.ts` 与
 * `moment-curvature.ts` 的 JSDoc 为准。客户端只消费 `points` 与几个特征值，
 * 不重算力学量。
 */

/** 引擎契约里必须存在的方法名。 */
export const SECTION_ANALYSIS_ENGINE_METHODS = Object.freeze([
  'fiberSection',
  'momentCurvature',
  'pmInteraction',
])

/** @type {{ fiberSection: Function, momentCurvature: Function, pmInteraction: Function } | null} */
let engine = null
/** @type {Promise<object | null> | null} */
let pending = null

/**
 * 当前引擎；`null` = 尚未就绪。
 *
 * 返回 `null` 而不是抛错：调用方据此显示"加载中/不可用"，而不是把"还没加载"
 * 当成"算不出来"。
 */
export function sectionAnalysisEngine() {
  return engine
}

/** 引擎是否满足契约（三个方法都是函数）。 */
export function isSectionAnalysisEngine(value) {
  if (value === null || typeof value !== 'object') return false
  for (const name of SECTION_ANALYSIS_ENGINE_METHODS) {
    if (typeof value[name] !== 'function') return false
  }
  return true
}

/**
 * 注入引擎（测试替身 / 宿主直接给模块命名空间）。
 *
 * @param {unknown} value 模块命名空间或满足契约的对象
 * @returns {boolean} 是否接受
 */
export function setSectionAnalysisEngine(value) {
  if (!isSectionAnalysisEngine(value)) return false
  engine = value
  pending = null
  return true
}

/** 测试 / 宿主重置（不影响已打开的对话框：它们持有自己的引用）。 */
export function resetSectionAnalysisEngine() {
  engine = null
  pending = null
}

/** 默认加载器：动态 import 服务端下发的构建产物。 */
export function loadSectionAnalysisFromVendor(
  specifier = '/vendor/bio-struct-analysis/index.js',
) {
  return import(specifier).then((module) => {
    if (!isSectionAnalysisEngine(module)) {
      throw new Error(
        `下发的 bio-struct-analysis 构建产物缺少截面分析接口（需要 ${SECTION_ANALYSIS_ENGINE_METHODS.join(
          ' / ',
        )}）：请确认 pnpm run build 之后重启演示服务。`,
      )
    }
    return module
  })
}

/**
 * 确保引擎已就绪。
 *
 * @param {Function} [loader] 返回模块命名空间或契约对象的（可异步）函数；
 *   缺省用 {@link loadSectionAnalysisFromVendor}
 * @returns {Promise<object | null>} 成功返回引擎；失败返回 `null` 并**不缓存失败**
 */
export function ensureSectionAnalysisEngine(loader) {
  if (engine !== null) return Promise.resolve(engine)
  if (pending !== null) return pending
  const load = typeof loader === 'function' ? loader : loadSectionAnalysisFromVendor
  pending = Promise.resolve()
    .then(() => load())
    .then((value) => {
      if (!setSectionAnalysisEngine(value)) {
        throw new Error(
          `截面分析引擎不满足接口契约（需要 ${SECTION_ANALYSIS_ENGINE_METHODS.join(
            ' / ',
          )} 三个函数）。`,
        )
      }
      return engine
    })
    .catch((error) => {
      pending = null
      console.warn('[bio-workbench-client] 截面分析引擎加载失败', error)
      return null
    })
  return pending
}
