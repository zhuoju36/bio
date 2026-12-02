/**
 * 结构视口的 **SceneProvider 适配层**（Phase 5）。
 *
 * 为什么不把 8000 行 `rebuildModel` / `rebuildResults` 全搬进来：那会重写
 * 结构视口的重建顺序、云图烘焙、性能路径，风险远大于收益（见
 * `docs/viewport-provider-architecture.md` 的"未迁移/残留"）。这里交付的是
 * **契约适配层**：
 *
 *  - 结构视口按域拆成两个场景 provider：
 *      `struct-model`   节点 / 框架 / 面 / 体块 / 支座 / 连接 / 标签；
 *      `struct-results` 荷载 / 变形 / 内力 / 振型 / 结果复用批次；
 *  - provider 在 `build()` 里把自有 `THREE.Group` 挂进宿主场景，在
 *    `dispose()` 里摘掉并释放自己那部分几何（共享材质不碰）；
 *  - `update(change)` 只处理**自己关心的 change kind**，把重建细节委托给
 *    视口注入的 `rebuild(detail, change)`。一次 sync 只 `dispatch` 一次
 *    `{kind:'rebuild', detail:plan}`，两个 provider 按注册顺序各跑一次；
 *  - 生命周期幂等：宿主只 `build` 一次、`dispose` 一次；重复调用是 no-op。
 *
 * 纯 JS、不 import three/DOM，所以 Node 单测可以直接用假 `mount`/`unmount`
 * 钉住生命周期与批次语义。
 */

/** 模型场景 provider 的稳定 id（诊断/验收按它断言）。 */
export const STRUCT_MODEL_PROVIDER_ID = 'struct-model'

/** 结果/荷载场景 provider 的稳定 id。 */
export const STRUCT_RESULTS_PROVIDER_ID = 'struct-results'

/**
 * @typedef {object} StructSceneProviderOptions
 * @property {string} [id] provider id
 * @property {string[]} [owns] 该 provider 拥有的场景组名（只用于诊断）
 * @property {string[]} [kinds] 关心的 `SceneChange.kind`；默认 `['rebuild']`
 * @property {(context: {scene: unknown, ownership: object, requestRender: () => void}) => void} mount
 *   把自有对象挂进宿主场景（`build` 时调用一次）
 * @property {(detail: unknown, change: {kind: string, detail?: unknown}) => void} rebuild
 *   领域重建（`update` 命中 kind 时调用）
 * @property {() => void} [unmount] 摘对象/释放自有几何（`dispose` 时调用一次）
 */

/**
 * 创建结构场景 provider。
 *
 * @param {StructSceneProviderOptions} options
 */
export function createStructSceneProvider(options) {
  const {
    id,
    owns = [],
    kinds = ['rebuild'],
    mount,
    rebuild,
    unmount = () => {},
  } = options
  if (typeof id !== 'string' || id.length === 0) {
    throw new TypeError('createStructSceneProvider 需要非空 id。')
  }
  if (typeof mount !== 'function') {
    throw new TypeError(`${id} 的 mount 必须是函数。`)
  }
  if (typeof rebuild !== 'function') {
    throw new TypeError(`${id} 的 rebuild 必须是函数。`)
  }

  let built = false
  let disposed = false
  let buildCount = 0
  let updateCount = 0
  let skippedUpdates = 0
  let lastChangeKind = null

  return {
    id,
    /** 宿主调用一次：挂自有场景对象。 */
    build(context) {
      if (built || disposed) return
      built = true
      buildCount += 1
      mount(context)
    },
    /** 场景变更：只处理自己关心的 kind，其余计数后跳过。 */
    update(change) {
      if (!built || disposed) return
      if (change === null || typeof change !== 'object') return
      if (!kinds.includes(change.kind)) {
        skippedUpdates += 1
        return
      }
      updateCount += 1
      lastChangeKind = change.kind
      rebuild(change.detail, change)
    },
    /** 宿主移除/销毁时调用一次：摘对象、释放自有几何。 */
    dispose() {
      if (!built || disposed) return
      disposed = true
      unmount()
    },
    /** 只读诊断（真机验收/日志用）。 */
    stats() {
      return {
        id,
        owns: [...owns],
        kinds: [...kinds],
        built,
        disposed,
        buildCount,
        updateCount,
        skippedUpdates,
        lastChangeKind,
      }
    },
  }
}
