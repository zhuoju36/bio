/*!
 * BiO IFC 查看契约（bio-ifc）
 *
 * 为什么单独成包：解析器（当前是 web-ifc / WASM，将来可能换 ifcopenshell
 * sidecar 或浏览器内实现）与视图逻辑（bio-bim-view、插件、AI 工具）之间需要
 * 一个稳定的数据形状。换解析器时只换实现，调用方不改。
 *
 * 本包是**纯契约**：只有类型与一个错误类，不 import three、不碰 DOM、
 * 不做文件 I/O（Node fs 也不行）。任何"读 IFC 文件"的能力都属于适配器包。
 *
 * 两个影响调用方的语义约定（ADR-0058 M0 固定）：
 *
 * 1. **id 用 IFC expressID 的十进制字符串**（如 `"40"`），不是 GUID。
 *    expressID 在一个模型内唯一且稳定，适合作为路由/选择集的键；
 *    GUID 是交换世界的业务标识，可能重复或缺失，不适合做内部键。
 *    需要按 GUID 查构件时，实现方必须同时建立 GUID 索引：
 *    `IfcSession.element(id)` 同时接受 expressID 字符串和 22 字符 GUID。
 *
 * 2. **几何坐标是"世界坐标 + 米"**：实现方负责（a）把 IFC 单位换算到米，
 *    （b）把构件自身的 placement 烘焙进顶点。因此 `IfcMeshChunk.matrix`
 *    在 M0 的实现里总是省略（省略 = 单位矩阵），保留字段是给将来的
 *    "局部几何 + 实例矩阵"优化留位。坐标轴系沿用 web-ifc 的模型系
 *    （Y 轴向上），不是 IFC 文件里的 Z 轴向上——M1 的视口按 Y-up 直接使用。
 *
 *    大坐标（场地坐标系里动辄几十万米）M0 **不做原点重定**，原样带回来，
 *    最多在诊断里记录；重定是 M2 的任务（ADR-0058 §6）。
 *
 * 3. **几何是"后台流式生产、前端按页读缓存"（M2 起）**：`geometry()` 只读
 *    已经流出来的 chunk，**绝不**再触发一次整模型三角化；生产由
 *    `streamGeometry()` 这个单消费者异步流负责。这样宿主可以把消费端放进
 *    Worker，HTTP 线程任何时候都不会被 20 s 的 WASM 三角化堵住。
 *
 * 4. **三角化可以分区并行（M3-L 起）**：`streamGeometry({ partition })` 只做
 *    一个分区的活，N 个进程各开一次同一份文件就能把 17–20 s 的单线程三角化压
 *    到 ~5 s。分区只切"三角化范围"，解析结果不变；合并顺序的稳定排序键是
 *    `geometryProductIDs()` 给出的全局产品序号（见该方法注释）。
 *
 * 5. **元数据可以只要几何（M3-L2 起）**：`open(bytes, { metadata: false })` 跳过
 *    空间树/构件列表/属性索引的构建，只保留 `summary()` 所需的最小信息。分区
 *    辅助进程只三角化自己那份、从不对外提供元数据，因此一律用它换掉一次
 *    "读 2.4 万条产品行"的开销；几何流（含分区）在任何模式下完全一致。
 */

/** IFC 版本。会话只接受这三个；其他（如 IFC4X3_ADD2）会被归一化到主版本。 */
export type IfcSchema = 'IFC2X3' | 'IFC4' | 'IFC4X3'

/** 打开模型后可以立刻得到的摘要（M1 的 `/api/ifc/summary` 直接返回它）。 */
export interface IfcSummary {
  schema: IfcSchema
  /** IfcProject.Name；文件没写就是 undefined，不编造空串。 */
  projectName?: string
  /**
   * 会话输出数据的单位：`length` 恒为 `'m'`（几何已换算），
   * `force` 是 IfcProject.UnitsInContext 里声明的力单位（如 `'kN'`）。
   * 原始长度单位（可能是 `'mm'` / `'ft'`）见 `sourceLengthUnit`。
   */
  units: {
    length: string
    force?: string
  }
  /** 文件里声明的原始长度单位符号，例如 `'mm'`、`'m'`；用于给用户显示"模型单位"。 */
  sourceLengthUnit?: string
  /** 楼层（IfcBuildingStorey），按文件中的顺序。 */
  storeys: readonly IfcStorey[]
  /** 构件数（不含 project/site/building/storey 这些空间容器）。 */
  elementCount: number
}

/** 楼层摘要（IfcBuildingStorey 的轻量投影）。 */
export interface IfcStorey {
  /** IfcBuildingStorey 的 expressID 字符串。 */
  id: string
  name: string
  guid?: string
}

/** 空间树节点。树是只读的；调用方不应修改数组。 */
export interface IfcSpatialNode {
  /** expressID 字符串；element 节点与 IfcElement.id 一致。 */
  id: string
  kind: 'project' | 'site' | 'building' | 'storey' | 'element' | 'other'
  name?: string
  /**
   * IFC 实体名（大写的 STEP 名，如 `'IFCWALL'`）。
   * 放在节点上让树 UI 不必再为每个节点查一次类型。
   */
  type?: string
  guid?: string
  /** 子节点；没有子节点时是空数组，不是 undefined。 */
  children: readonly IfcSpatialNode[]
}

/** 构件（IfcProduct 的轻量投影，足够做列表、搜索、选择）。 */
export interface IfcElement {
  id: string
  /** IFC 实体名，大写 STEP 名，如 `'IFCWALL'`、`'IFCSLAB'`。 */
  type: string
  name?: string
  guid?: string
  /** 所属楼层（IfcBuildingStorey）的 expressID 字符串；构件不在任何楼层下则省略。 */
  storeyId?: string
}

/** 一个属性集（IfcPropertySet）。M0 只展开 IfcPropertySingleValue。 */
export interface IfcPropertySet {
  name: string
  properties: readonly IfcProperty[]
}

/** 单个属性。`value` 一律字符串化，避免把 IFC 的 measure/枚举类型泄漏到 UI 层。 */
export interface IfcProperty {
  name: string
  value: string
  /** 属性的显式单位名（如 `'kN'`）；IFC 多数属性不带单位，此时省略。 */
  unit?: string
}

/**
 * 一段可直接提交给渲染器的三角网格。
 * 同一个构件可能有多个 chunk（多个 representation item / 多个材质），
 * `elementId` 会重复，这是正常的。
 */
export interface IfcMeshChunk {
  /** 构件 expressID 字符串，与 IfcElement.id 一致。 */
  elementId: string
  /** 世界坐标（米），每 3 个数一个顶点。 */
  positions: Float32Array
  /** 与 positions 顶点一一对应的法线；解析器拿不到法线时省略。 */
  normals?: Float32Array
  /** 三角形索引，每 3 个组成一个三角形。 */
  indices: Uint32Array
  /** 颜色（线性 0..1）；IFC 没有显式样式时省略，由渲染器用默认材质。 */
  color?: readonly [number, number, number]
  /** 省略表示 positions 已经是世界坐标（M0 的实现即如此）。 */
  matrix?: readonly number[]
}

/**
 * 几何分区（M3-L）：把"需要三角化的产品列表"切成 `total` 份，
 * 一个进程/Worker 只三角化其中一份。
 *
 * 划分规则：`weights` 缺省时是按下标取模的均分（`ids[i % total === index]`）；
 * 给 `weights` 时按权重做**平滑加权轮询**（smooth weighted round-robin）——
 * 权重都是 1 时恰好退化成均分，`[1,2,2,2]` 则是"主分区 1/7、每个辅助分区
 * 2/7"。两个不变量（单测锁死）：N 个分区的并集恰好是全量、两两不相交；
 * 每个分区的长度与它的权重成比例（偏差 ≤1）。
 *
 * 为什么按**下标轮询**而不是按 expressID 区间：区间切分会让"同一个楼层/同一类
 * 构件"整片落进一个分区，真实模型里几何量极不均匀（一个分区全是幕墙、另一个
 * 全是家具），墙钟会被最重的分区拖住；轮询把重构件打散到各分区。
 *
 * 为什么需要权重（M3-L2）：主进程除了三角化，还要解析元数据并合并 N 份产物，
 * 它天然比辅助进程晚开始；让主进程拿更小的一份（1/7）才能把"主进程的关键路径"
 * （open 6.9 s + 三角化）压下来。实测总时长从 14.0 s 降到 ~11 s。
 *
 * 约定：`index ∈ [0, total)`、`total ≥ 1`，都必须是整数；`weights` 一旦给出，
 * 长度必须等于 `total`、每项必须是正的有限数。实现方对非法值抛
 * `IfcParseError('geometry-partition-invalid')`。
 *
 * 分区只影响**三角化范围**，不影响解析结果：每个进程都要完整 `OpenModel`
 * 同一份文件（web-ifc 没有"只解析一部分实体"的入口），因此
 * `summary()/tree()/elements()/properties()` 在任何分区下都与不分区的会话一致。
 */
export interface IfcGeometryPartition {
  /** 本分区在 `total` 份里的序号，从 0 开始。 */
  readonly index: number
  /** 分区总数；1 等价于不分区的旧行为。 */
  readonly total: number
  /**
   * 每个分区分到的权重；省略 = 全 1（均分，与 M3-L 行为完全一致）。
   *
   * 宿主的生产配置是 `[1, 2, 2, …]`（主进程 1、辅助进程各 2）：主进程要额外
   * 解析元数据、合并产物并写缓存，少分一点才不成为关键路径。
   */
  readonly weights?: readonly number[]
}

/**
 * 后台流式三角化的进度统计（M2）。
 *
 * 为什么把它和 `IfcGeometryStatus` 分开：状态是"现在能不能读"，统计是"已经
 * 做了多少活"。HTTP 头/日志只带统计，客户端翻页逻辑只看状态，两者互不干扰。
 */
export interface IfcGeometryStats {
  /** 已缓存 chunk 数。 */
  readonly chunkCount: number
  /** 已缓存顶点数（positions.length / 3 之和）。 */
  readonly vertexCount: number
  /** 已缓存三角形数（indices.length / 3 之和）。 */
  readonly triangleCount: number
  /** 从开始三角化到"现在"（未完成）或"完成时"的毫秒数。 */
  readonly elapsedMs: number
  /** 是否已完成，等价于 `geometryStatus().complete`。 */
  readonly complete: boolean
}

/**
 * 几何缓存的当前状态。
 *
 * 语义约定：`ready` 是"已经有东西可渲染"，不是"全部就绪"；客户端应在
 * `ready:true` 后边画边等，用 `complete` 判断还要不要继续翻页。
 */
export interface IfcGeometryStatus {
  /** 是否已经产出至少一个 chunk（有的模型确实没有几何，此时恒为 false）。 */
  readonly ready: boolean
  /** 已缓存 chunk 数（= `geometry()` 当前能给出的总条数）。 */
  readonly cached: number
  /** 后台流式三角化是否已结束（结束后 `cached` 不会再增长）。 */
  readonly complete: boolean
  /** 还没开始三角化时为 undefined。 */
  readonly stats?: IfcGeometryStats
}

/** 一条可展示给用户的诊断。解析失败不静默：失败项逐条记录在这里。 */
export interface IfcDiagnostic {
  /** 稳定的机器码，例如 `'geometry.empty'`；UI/AI 可以据此分类。 */
  code: string
  message: string
  severity: 'error' | 'warning'
}

/**
 * 打开后的只读会话。
 *
 * `open()` 已经完成模型解析与空间树/构件索引构建；属性索引与几何三角化是
 * **惰性/后台**的：
 *
 *  - 几何：调用方（宿主 Worker）消费 `streamGeometry()`，chunk 边产出边进入
 *    缓存；`geometry()` 只读缓存，任何时刻都可以安全调用。
 *  - 属性：`primeProperties()` 幂等预建索引，宿主可以在 open 成功后用
 *    `setImmediate` 调一次，避免用户第一次点构件时卡 1.4 s。
 *
 * **`metadata: false` 会话（M3-L2）**：`tree()`/`elements()`/`element()`/
 * `properties()` 一律返回空结果（树是空节点、列表是 `[]`、查不到构件、
 * 属性是 `[]`），`primeProperties()` 是空操作——这类会话只承诺 `summary()`
 * 与几何流可用。分区辅助进程只做三角化，不需要元数据，用它可以省掉一次
 * 全产品行遍历。
 */
export interface IfcSession {
  summary(): IfcSummary
  tree(): IfcSpatialNode
  /** 分页取构件；`offset` 默认 0，`limit` 省略表示取到结尾。 */
  elements(offset?: number, limit?: number): readonly IfcElement[]
  /** 按 expressID 字符串或 GUID 查单个构件；查不到返回 undefined。 */
  element(id: string): IfcElement | undefined
  /** 构件挂的属性集；没有则返回空数组。索引没建好时会就地建（同步）。 */
  properties(id: string): readonly IfcPropertySet[]
  /**
   * **只读**已缓存的 chunk；绝不触发三角化。
   *
   * 这是 M2 的语义变更：M0/M1 的 `geometry()` 第一次调用会同步跑完整模型
   * 三角化（20 s 级），M2 改成后台流式生产，读接口只负责切片。
   */
  geometry(offset?: number, limit?: number): readonly IfcMeshChunk[]
  /**
   * 按楼层过滤的**只读**几何分页（M2 大模型按楼层惰性拉取）。
   *
   * `storey` 是 `IfcElement.storeyId`；空字符串表示没有楼层归属的构件。
   * `offset/limit` 落在过滤后的序列上，`cached` 是过滤后的已缓存 chunk 数。
   * 可选实现：内存会话可以忽略（调用方扫描 `geometry()` 即可）；磁盘缓存
   * 会话应只读取命中楼层的数据，避免为了过滤把整个 `.bin` 载入内存。
   */
  geometryByStorey?(
    storey: string,
    offset?: number,
    limit?: number,
  ): { readonly chunks: readonly IfcMeshChunk[]; readonly cached: number }
  /**
   * 逐块流式三角化。
   *
   * 契约：
   *  - **单消费者**：会话生命周期内只允许启动一次；第二个并发调用抛
   *    `IfcParseError('geometry-already-streaming')`。
   *  - **背压**：生成器在 `yield` 处暂停，消费者不取下一个值就不再往下
   *    三角化，因此慢消费者不会把内存撑爆。
   *  - **顺序稳定**：同一份模型重复打开，产出的 chunk 顺序一致。
   *  - 消费者提前 `break` 时流即结束（`complete` 置位），剩余几何不再产出。
   *
   * `options.partition`（M3-L）：只三角化划分给本分区的产品。划分默认按下标
   * 取模均分，给了 `partition.weights` 则按权重做平滑加权轮询（见
   * `IfcGeometryPartition`）。**跳过规则、批大小策略、诊断口径与不分区的流
   * 完全一致**，差别只有"产品列表被筛过一遍"。因此把 `total` 个分区的产物按
   * （全局产品序号 → 构件内 chunk 顺序）归并，就得到与不分区的流**逐块相同**的
   * 序列——这是分区结果可以等价替换单进程结果、并且能写进同一份磁盘缓存的基础。
   *
   * 分区流与普通流的两个语义差别：
   *  - **不写会话缓存**：chunk 只交给调用方，`geometry()/geometryStatus()` 仍反映
   *    会话自己的缓存（分区模式下恒为空），合并结果由宿主持有；
   *  - **可按分区多次调用**（"单消费者"只约束那条写缓存的普通流）：主进程除了
   *    自己的分区，还可能要给崩溃的辅助进程补做别的分区。
   */
  streamGeometry(options?: {
    readonly partition?: IfcGeometryPartition
  }): AsyncIterable<IfcMeshChunk>
  /**
   * 需要三角化的产品 expressID 列表（M3-L）。
   *
   * 为什么放进契约：分区与合并都依赖"全局产品序号"这个稳定排序键，而序号只有
   * 解析器自己知道（`GetLineIDsWithType(IFCPRODUCT, true)` 的枚举顺序 + 跳过
   * 规则）。调用方拿到这张表才能给每个 chunk 算出排序键，从而把 N 个分区的
   * 产物归并成与单进程一致的顺序。
   *
   *  - 顺序稳定：同一份字节重复打开，列表完全相同；
   *  - 不触发三角化（只做一次枚举），可以在 `streamGeometry()` 之前调用；
   *  - 可选：磁盘缓存会话等"没有解析器"的实现可以不提供（返回 undefined 的
   *    能力），调用方必须先判存在再使用。
   */
  geometryProductIDs?(): readonly number[]
  /** 读几何缓存进度；不会触发三角化。 */
  geometryStatus(): IfcGeometryStatus
  /**
   * 同步预建属性索引（幂等）。
   *
   * 为什么是同步：索引构建本身是一次 WASM 遍历，在宿主 Worker 里跑不会挡
   * HTTP；接口做成同步是为了让调用方用 `setImmediate` 或定时器"排到后台"，
   * 而不必为它再造一套 Promise 生命周期。
   */
  primeProperties(): void
  /** 解析过程中的非致命问题 + 几何失败；只读快照。 */
  diagnostics(): readonly IfcDiagnostic[]
  /** 释放 WASM 侧模型；重复调用无副作用。之后调用其它方法会抛 IfcParseError('session-closed')。 */
  close(): void
}

/**
 * `IfcParser.open()` 的选项（M3-L2）。
 *
 * 默认值刻意选成"元数据可用"：M0–M3-L 的调用方都依赖 `tree()/elements()`，
 * 新增开关不能改变既有行为。
 */
export interface IfcOpenOptions {
  /**
   * 是否构建元数据（空间树、构件列表、GUID 索引、属性索引）。缺省 `true`。
   *
   * `false` 时只保留 `summary()` 需要的最小信息（schema、单位、项目名、
   * 楼层列表、构件数），**几何流（含 `partition`）完全可用**；
   * `tree()` 返回空节点、`elements()` 返回 `[]`、`element()` 恒为 `undefined`、
   * `properties()` 返回 `[]`、`primeProperties()` 是空操作。
   *
   * 语义取舍：这是"省一次全产品行遍历"的性能开关，不是能力降级——需要元数据
   * 的调用方（宿主主 Worker）必须用默认值。辅助几何进程只三角化自己那份，
   * 因此一律传 `false`。
   */
  readonly metadata?: boolean
}

/** 解析入口。一个实例可以反复 open（每次返回独立会话）。 */
export interface IfcParser {
  /**
   * 解析内存中的 IFC 字节。
   * 文件结构坏到无法建立模型时抛 `IfcParseError`（带稳定 code）；
   * 单个构件几何失败不抛，记进 `diagnostics()`。
   *
   * `options.metadata: false` 时跳过元数据构建（见 {@link IfcOpenOptions}），
   * 只保证 `summary()` 与几何流可用。
   */
  open(bytes: Uint8Array, options?: IfcOpenOptions): Promise<IfcSession>
}

/** 解析器/会话的显式错误。`code` 是稳定的机器码（见适配器的错误码表）。 */
export class IfcParseError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'IfcParseError'
    this.code = code
  }
}
