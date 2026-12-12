/**
 * **只读三角网格快照**契约（M0，[ADR-0064](../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §3）。
 *
 * 为什么需要它：日照/声学这类分析插件要拿到"当前视口里**真实渲染**的三角网格"
 * 去做射线求交，但不允许反向 import `bio-plugin-cad3d` 的源码（跨插件红线，
 * 见 ADR-0015）。于是把"几何生产者 → 几何消费者"抽成这里的**纯数据契约**：
 *
 * ```text
 * bio-plugin-cad3d            bio-plugin-sunlight（M1）
 *      │  SceneMeshSource            │ 订阅 snapshot()
 *      └──────────┬──────────────────┘
 *                 ▼
 *   bio-viewport/scene-mesh.ts（本文件：类型 + 多来源注册表）
 * ```
 *
 * 边界（与 `contracts.ts` 同一口径，但**更严格**）：
 *  - 本文件**零第三方依赖**：不 import `three`（连 `import type` 都没有），
 *    也不 import 任何工作区包——三角网格用裸 `Float32Array` / `Uint32Array`
 *    表示，`SceneMeshSource` 的实现方（领域插件）自己负责把 three 对象拍平；
 *  - 纯同步：没有 Promise / 定时器 / 事件循环假设，`snapshot()` 必须是
 *    "现在就有答案"的读取（拿不到就返回 `null`，不许假装空快照）；
 *  - 快照是**只读**的：消费方不得写回 `positions` / `indices`，也不得要求
 *    生产方把顶点数据复制进文档（网格只活在内存与 GPU 里，ADR-0054）。
 *
 * 单位：`lengthUnit` 沿用 `ViewportUnits.length`（例如 `'m'` / `'mm'`）；
 * 内核不做单位推断，也不替生产方换算——跨来源单位不一致时由本文件在
 * `note` 里如实标注。
 */

/**
 * 只读三角网格快照里的一条（世界坐标、米/毫米按 `lengthUnit`；`positions`
 * 是 3 floats/顶点，`indices` 是 3 个索引/三角形）。
 *
 * `bodyId` 是**领域层的不透明 id**：内核不解释它，也不假设它来自哪份文档。
 * M0 的 CAD3D 用实体的 `bodyId`；未来按批处理组导出时允许是组 id，但生产方
 * 必须在 `note` 里说明粒度（不要用一个看起来像实体 id 的字符串冒充）。
 */
export interface SceneMeshEntry {
  readonly bodyId: string
  /** 世界坐标顶点位置：`[x0,y0,z0, x1,y1,z1, …]`。 */
  readonly positions: Float32Array
  /**
   * 世界坐标顶点法向（可选）：长度与 `positions` 相同。
   *
   * 生产方**没有**就不带：契约不允许为了填这个字段现算法向（`computeVertexNormals`
   * 是渲染管线的事，不是分析输入的事）。
   */
  readonly normals?: Float32Array
  /** 三角形索引：长度是 3 的整数倍，取值 `< positions.length / 3`。 */
  readonly indices: Uint32Array
}

/** 一次**完整的**场景网格快照（不是增量）。 */
export interface SceneMeshSnapshot {
  /** 单调递增的修订号；多来源合并时取各来源的最大值。 */
  readonly revision: number
  /** 长度单位，沿用 `ViewportUnits.length`（例如 `'m'`）。 */
  readonly lengthUnit: string
  /** 每条对应一个可分析对象；隐藏对象不出现在这里。 */
  readonly meshes: readonly SceneMeshEntry[]
  /**
   * 提供方自述的截断/口径情况（例如"只导出可见对象"、"按批处理组导出"）。
   * 没有额外说明就省略——不要用空字符串占位。
   */
  readonly note?: string
}

/** 变更种类（一次变更可以同时命中多个，例如"加了一个体且单位变了"）。 */
export type SceneMeshChangeKind =
  | 'added'
  | 'removed'
  | 'geometry'
  | 'visibility'
  | 'units'

/** `SceneMeshChangeKind` 的运行时镜像（穷举校验 / 生产方使用）。 */
export const SCENE_MESH_CHANGE_KINDS: readonly SceneMeshChangeKind[] = [
  'added',
  'removed',
  'geometry',
  'visibility',
  'units',
]

/** 一次场景网格变更通知（**不是**增量数据；消费方收到后重新 `snapshot()`）。 */
export interface SceneMeshChange {
  readonly revision: number
  readonly kinds: readonly SceneMeshChangeKind[]
}

/**
 * 只读三角网格来源：由**几何生产者**（M0 = `bio-plugin-cad3d`）实现。
 *
 * 生命周期：注册进 `SceneMeshRegistry`（或 `ViewportService`）后，注册表会在
 * 注册时调用一次 `subscribe()`；退订时调用它返回的函数。`snapshot()` 是
 * 拉取式读取——消费方按需调用，生产方**不应**为每次订阅预先烘焙快照。
 */
export interface SceneMeshSource {
  /** 来源 id（同一注册表内唯一；重复注册抛错，不静默覆盖）。 */
  readonly id: string
  /** 当前快照；无法交付时返回 `null`（不要假装空快照）。 */
  snapshot(): SceneMeshSnapshot | null
  /** 订阅变更；返回退订函数。 */
  subscribe(listener: (change: SceneMeshChange) => void): () => void
}

/**
 * 多来源注册表（M0 只有一个来源，但契约从一开始就按"多来源合并"设计）。
 *
 * 合并规则：
 *  - 无来源 → `null`；所有来源都交不出快照 → `null`；
 *  - `meshes` 按**注册顺序**拼接（同一 `bodyId` 不做去重/覆盖：那是消费方的
 *    业务判断，内核不替它选赢家）；
 *  - `revision` 取各来源最大值——它只是"变了没有"的单调标记，不是全局事件号；
 *  - `lengthUnit` 取第一个交得出快照的来源；来源之间不一致时在 `note` 里标注。
 */
export interface SceneMeshRegistry {
  /** 注册来源，返回**幂等**退订函数（第二次调用不重复退订/不报错）。 */
  register(source: SceneMeshSource): () => void
  /** 合并后的当前快照；没有任何来源时返回 `null`。 */
  snapshot(): SceneMeshSnapshot | null
  /** 订阅任何来源的变更，返回幂等退订函数。 */
  subscribe(listener: (change: SceneMeshChange) => void): () => void
  /** 当前来源 id（按注册顺序的只读快照）。 */
  readonly sourceIds: readonly string[]
}

interface RegisteredSource {
  readonly source: SceneMeshSource
  readonly unsubscribe: () => void
}

function isFunction(value: unknown): value is (...args: never[]) => unknown {
  return typeof value === 'function'
}

function assertSource(source: unknown): asserts source is SceneMeshSource {
  if (source === null || typeof source !== 'object') {
    throw new TypeError('SceneMeshSource 必须是对象（含 id / snapshot / subscribe）。')
  }
  const candidate = source as Partial<SceneMeshSource>
  if (typeof candidate.id !== 'string' || candidate.id === '') {
    throw new TypeError('SceneMeshSource.id 必须是非空字符串。')
  }
  if (!isFunction(candidate.snapshot)) {
    throw new TypeError(`SceneMeshSource(${candidate.id}) 缺少 snapshot()。`)
  }
  if (!isFunction(candidate.subscribe)) {
    throw new TypeError(`SceneMeshSource(${candidate.id}) 缺少 subscribe()。`)
  }
}

/**
 * 创建多来源注册表。
 *
 * 重复 id **抛错**（不是静默覆盖）：两个来源抢同一个 id 时，覆盖会让"谁在
 * 供数"变得不可诊断。跨类型（不同注册表实例）同 id 无所谓——每个注册表独立。
 */
export function createSceneMeshRegistry(): SceneMeshRegistry {
  const sources: RegisteredSource[] = []
  const listeners = new Set<(change: SceneMeshChange) => void>()

  /** 广播一次来源变更（监听方抛错不影响其它监听方，与选择变化同一口径）。 */
  function emit(change: SceneMeshChange): void {
    for (const listener of [...listeners]) {
      try {
        listener(change)
      } catch (error) {
        console.error('[bio-viewport] 场景网格变更监听失败', error)
      }
    }
  }

  /** 读取单个来源的快照；来源抛错按"交不出"处理，但不吞掉诊断。 */
  function snapshotOf(entry: RegisteredSource): SceneMeshSnapshot | null {
    try {
      return entry.source.snapshot()
    } catch (error) {
      console.error(`[bio-viewport] 场景网格来源 ${entry.source.id} 的快照读取失败`, error)
      return null
    }
  }

  function snapshot(): SceneMeshSnapshot | null {
    if (sources.length === 0) return null
    const parts: SceneMeshSnapshot[] = []
    for (const entry of sources) {
      const part = snapshotOf(entry)
      if (part === null) continue
      parts.push(part)
    }
    if (parts.length === 0) return null
    const first = parts[0]
    if (first === undefined) return null
    if (parts.length === 1) return first
    const meshes: SceneMeshEntry[] = []
    let revision = 0
    const notes: string[] = []
    const unitMismatch: string[] = []
    for (const part of parts) {
      if (part.revision > revision) revision = part.revision
      for (const mesh of part.meshes) meshes.push(mesh)
      if (typeof part.note === 'string' && part.note !== '') notes.push(part.note)
      if (part.lengthUnit !== first.lengthUnit) {
        unitMismatch.push(`${part.lengthUnit} ≠ ${first.lengthUnit}`)
      }
    }
    if (unitMismatch.length > 0) {
      notes.push(`多个来源的长度单位不一致（${[...new Set(unitMismatch)].join('；')}）`)
    }
    return {
      revision,
      lengthUnit: first.lengthUnit,
      meshes,
      ...(notes.length === 0 ? {} : { note: notes.join('；') }),
    }
  }

  function register(source: SceneMeshSource): () => void {
    assertSource(source)
    const duplicate = sources.find((entry) => entry.source.id === source.id)
    if (duplicate !== undefined) {
      throw new Error(
        `场景网格来源 id 重复：${source.id}。` +
          '同一注册表内 id 必须唯一（注册/退订幂等），不允许静默覆盖已有来源。',
      )
    }
    // 先订阅再入表：subscribe 抛错时注册表不留下半截记录。
    const unsubscribeSource = source.subscribe((change) => {
      emit(change)
    })
    const record: RegisteredSource = { source, unsubscribe: unsubscribeSource }
    sources.push(record)
    let active = true
    return () => {
      if (!active) return
      active = false
      const index = sources.indexOf(record)
      if (index !== -1) sources.splice(index, 1)
      try {
        unsubscribeSource()
      } catch (error) {
        console.error(`[bio-viewport] 场景网格来源 ${source.id} 退订失败`, error)
      }
    }
  }

  function subscribe(listener: (change: SceneMeshChange) => void): () => void {
    if (!isFunction(listener)) return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    register,
    snapshot,
    subscribe,
    get sourceIds() {
      return sources.map((entry) => entry.source.id)
    },
  }
}
