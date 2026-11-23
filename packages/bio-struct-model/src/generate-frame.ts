/**
 * **规则框架参数化生成**：轴网 + 层高 → 一次生成整个模型。
 *
 * ## 为什么先做这个
 *
 * 多高层用户 90% 的模型是**规则框架**：几道纵轴、几道横轴、每层层高相同或接近。
 * 对这种模型，"输入轴网与层高生成整个模型"比"在 3D 里逐根点画构件"快**两个数量级**——
 * 一个 4×3 轴网 × 3 层的框架有 48 个结点、87 根梁柱，逐根点画要上百次点击，
 * 而这里只要两个数组。
 *
 * 更关键的是：**它不需要任何新的几何算法**。生成器只是在既有能力上做组合——
 * 用 `addMember` 写构件（梁 / 柱 / 板都是构件）、用 `addSupport` 写支座、
 * 用 `addPattern` / `updatePattern` 写楼面荷载、用 `addMaterial` / `addSection`
 * 补齐缺省定义。派生、校验、撤销、合并都复用现有实现，没有第二套真相。
 *
 * ## 结点不是文档实体
 *
 * 文档层没有结点表：结点是派生时按坐标容差（`NODE_SNAP_TOLERANCE`）合并出来的
 * 派生对象（ADR-0017 §七）。所以生成器**不创建结点**，它只保证：
 *
 *  - 同一个坐标只建一个 `Point3` 实例，梁 / 柱 / 板的端点都引用它（坐标索引容差
 *    {@link NODE_INDEX_TOLERANCE}）；这样"梁与柱在节点处连接"由同一坐标保证，
 *    而不是靠派生容差碰巧把它们合并；
 *  - 报告里的 `nodes` 是**本次生成涉及的结点坐标数**，只数真正被构件用到的楼层
 *    （首层地面只有柱脚时也算一层；不生成柱时就没有首层地面结点）。
 *    重复生成同一轴网会把构件叠加两份，但派生仍按坐标合并成同一批结点——
 *    这是"结点是派生产物"的直接后果，不是生成器覆盖了旧模型。
 *
 * ## 生成什么、生成在哪一层
 *
 *  - **柱**：首层柱脚在 `baseElevation`，每层一根竖直线（`stories` 段）；
 *  - **梁**：每层（楼层**顶面**，不含首层地面）双向框架梁：沿 X 的每根 Y 轴线
 *    ×（`nx−1` 跨），沿 Y 同理。首层地面通常没有梁，所以梁的层数 = `stories`；
 *  - **板**：每层楼面每跨一块（`(nx−1)·(ny−1)·stories`），四角点按周边顺序
 *    1→2→3→4 给出（`Slab.corners` 的契约），`points` 取对角两点
 *    （`points[0] → corners[0]`、`points[last] → corners[2]`，派生会核对）；
 *  - **支座**：首层柱脚固定（6 向，`preset: 'fixed'`）。支座锚在**构件端点**上
 *    （ADR-0017 §七），所以每根首层柱的 `i` 端一个；同一物理结点若已有支座，
 *    **跳过而不是重复创建**（文档层禁止同结点多支座），并在 report 里说明；
 *  - **荷载**：只有生成楼板且给了 `load.floorDead` 时才写。楼面恒载按
 *    `SurfaceLoad { direction: 'global-Z', q: −floorDead }` 施加——`floorDead`
 *    约定为**正值向下**，而 `SurfaceLoad.q` 是"沿 `direction` 正向为正"，
 *    global-Z 正向朝上，所以向下荷载写作负值。样式按名字复用，已存在则把
 *    本批面荷载**追加**进去。
 *
 * ## 确定性
 *
 * 同样的 options 生成同样的坐标与拓扑（构件顺序、id 由 store 的 `nextId` 递增，
 * 调用前文档不同则 id 不同）。坐标只做"跨度累加"，没有随机、没有时间、没有
 * 依赖遍历顺序的容器。
 *
 * ## 预演（对话框用）
 *
 * {@link previewFrameGeneration} 用**同一套内部计划函数**回答"将生成多少、
 * 会新建哪些定义"，不写文档。数量口径与 {@link generateFrame} 必然一致——
 * 两处各写一份计数公式迟早会分叉，"对话框说 105 根、生成出来 87 根"是
 * 用户无法自行诊断的错误。
 *
 * ## 失败不留半成品
 *
 * 生成在 `store.transaction(...)` 里执行：任何一步抛错，已写入的定义 / 构件 /
 * 支座 / 荷载全部按逆序回滚，撤销栈里也不会留下半条命令。输入校验（空轴网、
 * 非正层高、跨度为 0…）在**写文档之前**全部做完，错误信息直接指出是哪一项。
 */

import {
  NODE_SNAP_TOLERANCE,
  SHELL_THICKNESS_PARAM,
  nodeKey,
} from '@zhuoju36/bio-struct-analysis'
import type {
  DocumentMember,
  LoadPattern,
  MaterialDef,
  Point3,
  ProjectDocument,
  SectionDef,
  Support,
  SurfaceLoad,
} from '@zhuoju36/bio-struct-analysis'

import type { StructModelStore } from './store.ts'

/**
 * 结点索引容差（米）。
 *
 * 生成器用一张"坐标 → 同一个 `Point3` 实例"的表，保证同一坐标只建一次。
 * 1e-9 m 比派生容差（`NODE_SNAP_TOLERANCE` = 1e-6 m）**小三个数量级**：
 * 生成器不该替派生决定"多远算同一个结点"，它只负责不让同一段累加出来的坐标
 * 因为对象不同而看起来是两个点。跨 / 层高必须大于这个容差，否则相邻轴线会被
 * 这里合并——生成器会显式报错，而不是生成零长度构件。
 */
export const NODE_INDEX_TOLERANCE = 1e-9

/** 缺省材料名。 */
export const DEFAULT_FRAME_MATERIAL = 'C30'

/** 缺省柱截面名。 */
export const DEFAULT_COLUMN_SECTION = '柱 400×400'

/** 缺省梁截面名。 */
export const DEFAULT_BEAM_SECTION = '梁 300×600'

/** 缺省荷载样式名。 */
export const DEFAULT_FLOOR_LOAD_PATTERN = '恒载'

/** 缺省生成批次名（用于撤销步描述，不改已有文档的 `name`）。 */
export const DEFAULT_FRAME_NAME = '规则框架'

/** 缺省楼板厚度（米）。 */
const DEFAULT_SLAB_THICKNESS = 0.15

/**
 * 轴网跨度。
 *
 * `spans[i]` 是第 `i` 跨的跨度（米），必须 > 0。相邻跨度相同是完全正常的
 * （例如 `[6, 6, 6]` 三个 6 m 开间），不是错误。
 */
export interface AxisSpans {
  /** 各跨跨度（m），必须 > 0；相邻重复无意义但允许（会产生并列轴线）。 */
  readonly spans: readonly number[]
}

/** 生成规则框架的完整参数。 */
export interface FrameGenerationOptions {
  /**
   * 本次生成的名称，用于撤销步描述（如「生成规则框架（4×3 轴网 · 3 层）」）。
   *
   * ⚠️ **不会改已有文档的 `name`**：本函数把模型加进**已有** store，重命名一份
   * 已有工程是另一个决策，不该由"生成一个框架"顺手做掉。缺省
   * {@link DEFAULT_FRAME_NAME}。
   */
  readonly name?: string
  readonly axisX: AxisSpans
  readonly axisY: AxisSpans
  readonly stories: {
    /** 每层层高（m），长度 = 层数；必须 > 0。 */
    readonly heights: readonly number[]
    /** 首层标高（m），缺省 0。 */
    readonly baseElevation?: number
  }
  /**
   * 默认定义：不存在时自动新建，已存在则复用同名。
   *
   * 自动新建只对**缺省名**生效（材料 `C30`、柱截面 `柱 400×400`、梁截面
   * `梁 300×600`、板截面按厚度生成 `板 150` 这类名字）：生成器不知道
   * `柱 500×500` 到底该配什么尺寸，**从名字里解析尺寸**会制造一套隐式约定
   * （改个名字就改刚度，且没有任何地方会报错）。所以自定义名字必须已经存在，
   * 否则显式失败并提示先建该定义。
   */
  readonly defaults: {
    readonly materialName?: string
    readonly columnSection?: string
    readonly beamSection?: string
    /** 楼板厚度（m），缺省 0.15；只有 `want.slabs` 时用。 */
    readonly slabThickness?: number
  }
  /** 生成内容开关。 */
  readonly want?: {
    /** 缺省 true。 */
    readonly columns?: boolean
    /** 缺省 true（双向框架梁）。 */
    readonly beams?: boolean
    /** 缺省 false（每跨一块，4 角点）。 */
    readonly slabs?: boolean
    /** 缺省 true（首层柱脚固定 6 向）。 */
    readonly supports?: boolean
  }
  /** 荷载：只有 `want.slabs` 时才有意义。 */
  readonly load?: {
    /**
     * 楼面恒载（N/m²），**正值向下**。
     *
     * 内部写成 `SurfaceLoad { direction: 'global-Z', q: −floorDead }`：
     * `SurfaceLoad.q` 的约定是"沿 direction 正向为正"，而 global-Z 正向朝上，
     * 所以向下的荷载是负 q。缺省不施加。
     */
    readonly floorDead?: number
    /** 荷载样式名，缺省 `恒载`；已存在则把本批面荷载追加进去。 */
    readonly patternName?: string
  }
}

/** 一次生成的结果统计。 */
export interface FrameGenerationReport {
  /**
   * 本次生成涉及的**结点坐标数**（按 {@link NODE_INDEX_TOLERANCE} 去重）。
   *
   * 结点不是文档实体（由派生按坐标合并），所以这是"这次生成了多少个不同的
   * 节点位置"，不是"文档里存了多少结点"。只数真正被构件用到的楼层：
   * 生成柱时含首层地面，不生成柱时只有楼层顶面。
   */
  readonly nodes: number
  /** 本次新增的构件数。 */
  readonly members: number
  /** 本次新增的支座数（已有支座占用的结点会跳过，不计入）。 */
  readonly supports: number
  /** 本次新增的楼板数（`want.slabs` 关闭时为 0）。 */
  readonly slabs: number
  /** 层数（= `stories.heights.length`）。 */
  readonly stories: number
  /** 说明性告警（不阻断）：例如"未勾选楼板，荷载未施加"。 */
  readonly notes: readonly string[]
}

/**
 * **生成预演**：不写文档，只回答"将生成多少、会新建哪些定义"。
 *
 * 对话框在用户按下"生成"之前展示这些数字；口径与 {@link generateFrame}
 * 共用同一套内部计划函数，不会出现"预演说 105 根、实际 87 根"。
 */
export interface FrameGenerationPreview {
  readonly nodes: number
  readonly members: number
  readonly supports: number
  readonly slabs: number
  readonly stories: number
  /** 轴网平面坐标（m），给对话框画预览小图。 */
  readonly axisX: readonly number[]
  readonly axisY: readonly number[]
  readonly elevations: readonly number[]
  /** 会新建的定义（材料/截面/荷载样式名），用于提示"将自动新建 C30 / 柱 400×400"。 */
  readonly creates: readonly string[]
}

/* ─────────────────────────── 输入校验 ─────────────────────────── */

/** 校验后的生成参数（坐标已按跨度累加展开）。 */
interface ValidatedOptions {
  readonly name: string
  readonly xs: readonly number[]
  readonly ys: readonly number[]
  readonly zs: readonly number[]
  readonly storyCount: number
  readonly materialName: string
  readonly columnSectionName: string
  readonly beamSectionName: string
  readonly slabThickness: number
  readonly wantColumns: boolean
  readonly wantBeams: boolean
  readonly wantSlabs: boolean
  readonly wantSupports: boolean
  readonly floorDead: number | undefined
  readonly patternName: string
}

function show(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  if (value === undefined) return 'undefined'
  if (Array.isArray(value)) return `数组（${value.length} 项）`
  return typeof value === 'object' ? '对象' : typeof value
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${path} 必须是对象（实际 ${show(value)}）；请按 FrameGenerationOptions 的形状传入。`)
  }
  return value as Record<string, unknown>
}

/** 可选对象：缺省给空对象；给了但不是对象则显式报错（不静默忽略）。 */
function optionalRecord(value: unknown, path: string): Record<string, unknown> {
  if (value === undefined) return {}
  return requireRecord(value, path)
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${path} 必须是非空字符串（实际 ${show(value)}）。`)
  }
  return value
}

function optionalFinite(value: unknown, path: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${path} 必须是有限数值，当前 ${show(value)}；NaN / Infinity 会让整张刚度矩阵失效。`)
  }
  return value
}

function optionalBoolean(value: unknown, path: string, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') {
    throw new Error(`${path} 必须是 true / false，当前 ${show(value)}。`)
  }
  return value
}

/**
 * 把跨度展开成轴线坐标：`[x0, x0+s0, x0+s0+s1, …]`，起点固定 0。
 *
 * 只做累加、不吸收误差：同样的输入在任何一次调用里得到逐位相同的坐标，
 * 这是"确定性"与"结点能对上"的前提。
 */
function axisCoordinates(spans: unknown, path: string, axisLabel: string): readonly number[] {
  if (!Array.isArray(spans) || spans.length === 0) {
    throw new Error(
      `${axisLabel}轴网至少需要 1 跨（${path} 不能为空）：没有跨度就没有轴线，` +
        '也就没有可生成的构件。',
    )
  }
  const coordinates: number[] = [0]
  let total = 0
  for (const [index, value] of spans.entries()) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new Error(
        `${axisLabel}第 ${index + 1} 跨跨度必须为正，当前 ${show(value)}（单位：米）；` +
          '零跨或负跨会生成重合 / 反向的轴线，跨度与层高都不允许为零。',
      )
    }
    total += value
    coordinates.push(total)
  }
  return coordinates
}

/** 校验层高并展开成标高（首层在 `baseElevation`）。 */
function storyElevations(heights: unknown, baseElevation: number): readonly number[] {
  if (!Array.isArray(heights) || heights.length === 0) {
    throw new Error('层数至少 1 层（stories.heights 不能为空）：没有楼层就没有可生成的柱与楼面。')
  }
  const elevations: number[] = [baseElevation]
  let total = baseElevation
  for (const [index, value] of heights.entries()) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new Error(
        `第 ${index + 1} 层高必须为正，当前 ${show(value)}（单位：米）；` +
          '零 / 负 / NaN 层高会让柱子长度为零或方向反向。',
      )
    }
    total += value
    elevations.push(total)
  }
  return elevations
}

function validateOptions(options: FrameGenerationOptions): ValidatedOptions {
  const record = requireRecord(options, 'options')

  const axisX = requireRecord(record['axisX'], 'axisX')
  const axisY = requireRecord(record['axisY'], 'axisY')
  const xs = axisCoordinates(axisX['spans'], 'axisX.spans', 'X 向')
  const ys = axisCoordinates(axisY['spans'], 'axisY.spans', 'Y 向')

  const stories = requireRecord(record['stories'], 'stories')
  const baseElevation = optionalFinite(stories['baseElevation'], 'stories.baseElevation') ?? 0
  const zs = storyElevations(stories['heights'], baseElevation)

  const defaults = optionalRecord(record['defaults'], 'defaults')
  const materialName =
    optionalString(defaults['materialName'], 'defaults.materialName') ?? DEFAULT_FRAME_MATERIAL
  const columnSectionName =
    optionalString(defaults['columnSection'], 'defaults.columnSection') ?? DEFAULT_COLUMN_SECTION
  const beamSectionName =
    optionalString(defaults['beamSection'], 'defaults.beamSection') ?? DEFAULT_BEAM_SECTION
  const slabThickness =
    optionalFinite(defaults['slabThickness'], 'defaults.slabThickness') ?? DEFAULT_SLAB_THICKNESS
  if (slabThickness <= 0) {
    throw new Error(
      `楼板厚度必须为正，当前 ${show(slabThickness)}（单位：米，defaults.slabThickness）；` +
        '壳厚度为零会让膜刚度与弯曲刚度同时退化。',
    )
  }

  const want = optionalRecord(record['want'], 'want')
  const wantColumns = optionalBoolean(want['columns'], 'want.columns', true)
  const wantBeams = optionalBoolean(want['beams'], 'want.beams', true)
  const wantSlabs = optionalBoolean(want['slabs'], 'want.slabs', false)
  const wantSupports = optionalBoolean(want['supports'], 'want.supports', true)
  if (wantSupports && !wantColumns) {
    throw new Error(
      '支座需要首层柱脚才能生成：want.supports = true 但 want.columns = false。' +
        '请打开 want.columns，或显式关闭 want.supports。',
    )
  }

  const load = optionalRecord(record['load'], 'load')
  const floorDead = optionalFinite(load['floorDead'], 'load.floorDead')
  if (floorDead !== undefined && floorDead <= 0) {
    throw new Error(
      `楼面恒载必须为正，当前 ${show(floorDead)}（单位：N/m²，load.floorDead，正值向下）；` +
        '生成器内部会转成 q = −floorDead 的 SurfaceLoad。',
    )
  }
  const patternName =
    optionalString(load['patternName'], 'load.patternName') ?? DEFAULT_FLOOR_LOAD_PATTERN

  const name = optionalString(record['name'], 'name') ?? DEFAULT_FRAME_NAME

  return {
    name,
    xs,
    ys,
    zs,
    storyCount: zs.length - 1,
    materialName,
    columnSectionName,
    beamSectionName,
    slabThickness,
    wantColumns,
    wantBeams,
    wantSlabs,
    wantSupports,
    floorDead,
    patternName,
  }
}

/* ─────────────────────────── 结点索引 ─────────────────────────── */

/**
 * 坐标 → 同一个 `Point3` 实例的索引。
 *
 * 只用于生成过程：构件端点引用同一个元组，"同一坐标只建一次"由它保证。
 * 键用契约包的 `nodeKey`（逐轴量化），与派生层同一个算法——两边各写一份比较
 * 只会制造"生成器认为是一个点、派生认为是两个点"的分裂结论。
 */
class NodeIndex {
  readonly #byKey = new Map<string, Point3>()

  intern(x: number, y: number, z: number): Point3 {
    const key = nodeKey([x, y, z], NODE_INDEX_TOLERANCE)
    const existing = this.#byKey.get(key)
    if (existing !== undefined) return existing
    const point: Point3 = [x, y, z]
    this.#byKey.set(key, point)
    return point
  }

  get size(): number {
    return this.#byKey.size
  }
}

/**
 * 取数组下标处的值；越界时给一条可操作消息。
 *
 * 这不是"防御性编程"：轴网 / 层高的长度来自运行时输入，生成器里的循环边界
 * 一旦与数组长度不一致，越界读会得到 `undefined` 并一路传到 `Point3` 里，
 * 最后表现为"派生时坐标不是数字"，离根因很远。
 */
function requireAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index]
  if (value === undefined) {
    throw new Error(
      `生成规则框架的内部错误：${label}[${index}] 越界（长度 ${values.length}）。` +
        '请把本报告与 options 一起反馈给开发者。',
    )
  }
  return value
}

/** 解析结果必须有一个来源；走到这里说明计划函数被改坏了。 */
function requirePlanValue<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(
      `生成规则框架的内部错误：${label} 既没有可复用的定义、也没有可新建的定义。` +
        '请报告此问题（这是计划函数与写入函数之间的契约被破坏）。',
    )
  }
  return value
}

/* ─────────────────────────── 计划（预演与生成共用） ─────────────────────────── */

/** 需要新建支座的首层柱脚（已排除被已有支座占用的结点）。 */
interface BaseColumnSlot {
  readonly i: number
  readonly j: number
  readonly point: Point3
}

/**
 * 一次生成的**唯一计数来源**。
 *
 * {@link generateFrame} 与 {@link previewFrameGeneration} 都只读这里的结果；
 * 数量公式因此不可能出现"对话框与生成器各算一遍"的分叉。
 */
interface FramePlan {
  readonly nx: number
  readonly ny: number
  readonly levels: number
  readonly nodes: number
  readonly columns: number
  readonly beamsX: number
  readonly beamsY: number
  readonly beams: number
  readonly slabs: number
  readonly members: number
  readonly supports: number
  readonly baseColumns: readonly BaseColumnSlot[]
}

/** 逐轴量化后的不同坐标个数（与 `NodeIndex` 的键同一算法）。 */
function distinctQuantized(values: readonly number[]): number {
  const keys = new Set<number>()
  for (const value of values) keys.add(Math.round(value / NODE_INDEX_TOLERANCE))
  return keys.size
}

/**
 * 计算"将生成什么"：坐标、数量、要写支座的首层柱脚。
 *
 * 与写入无关（纯函数），预演与生成都调它。`document` 只读，用于判断
 * "哪些首层柱脚已经有支座"（同结点不允许两个支座，重复生成时必须跳过）。
 */
function planFrame(document: ProjectDocument, config: ValidatedOptions): FramePlan {
  const nx = config.xs.length
  const ny = config.ys.length
  const levels = config.zs.length
  const stories = config.storyCount

  // 结点键是逐轴量化的三元组：不同坐标数 = 三个轴上不同坐标数的乘积。
  const nxDistinct = distinctQuantized(config.xs)
  const nyDistinct = distinctQuantized(config.ys)
  const nzDistinct = distinctQuantized(config.zs)
  if (nxDistinct !== nx || nyDistinct !== ny || nzDistinct !== levels) {
    throw new Error(
      `轴网 / 层高的相邻距离小于结点索引容差 ${NODE_INDEX_TOLERANCE} m：` +
        `应有 ${nx}×${ny}×${levels} 个不同结点坐标，实际去重后 ` +
        `${nxDistinct}×${nyDistinct}×${nzDistinct} 个。请把跨度 / 层高增大到 ` +
        `${NODE_INDEX_TOLERANCE} m 以上（否则相邻轴线会被当成同一个结点，生成零长度构件）。`,
    )
  }

  // 只数真正被构件用到的楼层：不生成柱时，首层地面没有结点。
  const nodeLevels = config.wantColumns
    ? levels
    : config.wantBeams || config.wantSlabs
      ? stories
      : 0

  const columns = config.wantColumns ? nx * ny * stories : 0
  const beamsX = config.wantBeams ? ny * (nx - 1) * stories : 0
  const beamsY = config.wantBeams ? nx * (ny - 1) * stories : 0
  const slabs = config.wantSlabs ? (nx - 1) * (ny - 1) * stories : 0

  const occupied = config.wantSupports ? occupiedSupportNodes(document) : new Set<string>()
  const baseColumns: BaseColumnSlot[] = []
  if (config.wantSupports) {
    const baseZ = requireAt(config.zs, 0, 'stories')
    for (const [i, x] of config.xs.entries()) {
      for (const [j, y] of config.ys.entries()) {
        const point: Point3 = [x, y, baseZ]
        if (occupied.has(nodeKey(point, NODE_SNAP_TOLERANCE))) continue
        baseColumns.push({ i, j, point })
      }
    }
  }

  return {
    nx,
    ny,
    levels,
    nodes: nx * ny * nodeLevels,
    columns,
    beamsX,
    beamsY,
    beams: beamsX + beamsY,
    slabs,
    members: columns + beamsX + beamsY + slabs,
    supports: baseColumns.length,
    baseColumns,
  }
}

/* ─────────────────────────── 缺省定义解析 ─────────────────────────── */

/** 按名字找材料；同名多条时取第一条（文档校验会报重名）。 */
function findMaterial(document: ProjectDocument, name: string): MaterialDef | undefined {
  return document.materials.find((material) => material.name === name)
}

/** 按名字找截面；同名多条时取第一条（文档校验会报重名）。 */
function findSection(document: ProjectDocument, name: string): SectionDef | undefined {
  return document.sections.find((section) => section.name === name)
}

/** 按名字找荷载样式；同名多条时取第一条。 */
function findPattern(document: ProjectDocument, name: string): LoadPattern | undefined {
  return document.patterns.find((pattern) => pattern.name === name)
}

/** 缺省材料 C30 的物理量：E = 30 GPa、ν = 0.2、ρ = 2500 kg/m³。 */
const DEFAULT_MATERIAL_PHYSICS: Omit<MaterialDef, 'id' | 'name'> = {
  kind: 'concrete',
  E: 3.0e10,
  nu: 0.2,
  density: 2500,
}

/** 缺省柱截面：400×400 矩形（米）。 */
const DEFAULT_COLUMN_SECTION_DEFINITION: Omit<SectionDef, 'id'> = {
  name: DEFAULT_COLUMN_SECTION,
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

/** 缺省梁截面：300×600 矩形（米）。 */
const DEFAULT_BEAM_SECTION_DEFINITION: Omit<SectionDef, 'id'> = {
  name: DEFAULT_BEAM_SECTION,
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

/**
 * 定义解析结果：要么复用已有 `id`，要么给出待新建的定义。
 *
 * 两个字段互斥、恰好有一个有值；预演只看 `create` 是否存在来判断
 * "会不会新建"，生成在事务里对 `create` 调 `add*`。
 */
interface DefinitionPlan<T extends { readonly id: number }> {
  readonly id: number | undefined
  readonly create: Omit<T, 'id'> | undefined
  /** 复用同名定义但物理量/尺寸与缺省不同时的说明（生成时写进 notes）。 */
  readonly note: string | undefined
}

function reusePlan<T extends { readonly id: number }>(
  id: number,
  note: string | undefined,
): DefinitionPlan<T> {
  return { id, create: undefined, note }
}

function createPlan<T extends { readonly id: number }>(
  create: Omit<T, 'id'>,
): DefinitionPlan<T> {
  return { id: undefined, create, note: undefined }
}

/** 解析材料：同名复用，缺省名不存在时新建，自定义名不存在时报错。 */
function planMaterial(document: ProjectDocument, name: string): DefinitionPlan<MaterialDef> {
  const existing = findMaterial(document, name)
  if (existing !== undefined) {
    let note: string | undefined
    if (name === DEFAULT_FRAME_MATERIAL) {
      const differs =
        existing.kind !== DEFAULT_MATERIAL_PHYSICS.kind ||
        existing.E !== DEFAULT_MATERIAL_PHYSICS.E ||
        existing.nu !== DEFAULT_MATERIAL_PHYSICS.nu ||
        existing.density !== DEFAULT_MATERIAL_PHYSICS.density
      if (differs) {
        note =
          `已有材料 ${JSON.stringify(name)} 的物理量与本生成器的缺省值不同` +
          `（E = ${existing.E} Pa，ν = ${String(existing.nu)}，ρ = ${String(existing.density)}）：` +
          '已按文档里的既有定义复用，没有覆盖。'
      }
    }
    return reusePlan(existing.id, note)
  }
  if (name !== DEFAULT_FRAME_MATERIAL) {
    throw new Error(
      `材料 ${JSON.stringify(name)} 不存在：生成器只会按缺省名 ` +
        `${JSON.stringify(DEFAULT_FRAME_MATERIAL)} 自动新建材料，` +
        '自定义材料请先用库导入（importMaterial）或新建该材料定义。',
    )
  }
  return createPlan({ name, ...DEFAULT_MATERIAL_PHYSICS })
}

/** 解析框架截面（梁 / 柱）：同名复用，缺省名不存在时新建，自定义名不存在时报错。 */
function planFrameSection(
  document: ProjectDocument,
  name: string,
  kind: 'column' | 'beam',
): DefinitionPlan<SectionDef> {
  const fallback =
    kind === 'column' ? DEFAULT_COLUMN_SECTION_DEFINITION : DEFAULT_BEAM_SECTION_DEFINITION
  const existing = findSection(document, name)
  if (existing !== undefined) {
    let note: string | undefined
    if (name === fallback.name) {
      const differs =
        existing.shape !== fallback.shape ||
        Object.keys(fallback.params).some((key) => existing.params[key] !== fallback.params[key])
      if (differs) {
        note =
          `已有截面 ${JSON.stringify(name)} 与生成器缺省尺寸不同：已按文档里的既有定义复用，` +
          '没有按名字改尺寸。'
      }
    }
    return reusePlan(existing.id, note)
  }
  if (name !== fallback.name) {
    throw new Error(
      `截面 ${JSON.stringify(name)} 不存在：生成器只会按缺省名 ` +
        `${JSON.stringify(fallback.name)} 自动新建截面，` +
        '自定义截面请先用库导入（importSection）或新建该截面定义。' +
        '生成器不从名字里解析尺寸（改名字就等于改刚度，且不会有任何提示）。',
    )
  }
  return createPlan(fallback)
}

/** 楼板截面的名字：`板 150`（毫米，界面习惯的写法）。 */
function slabSectionName(thickness: number): string {
  return `板 ${Math.round(thickness * 1000)}`
}

/**
 * 解析楼板截面：名字由厚度决定（`板 150`），同厚度复用，不同厚度显式失败。
 *
 * 厚板截面只需要 `params.thickness`（壳只用厚度，不按形状算 A/Iu/Iv/J）；
 * 这里仍给 `shape: 'rect'`，因为契约要求形状必填，而"只被板引用的截面"
 * 校验器不会要求 rect 的 b/h。
 */
function planSlabSection(
  document: ProjectDocument,
  thickness: number,
): DefinitionPlan<SectionDef> {
  const name = slabSectionName(thickness)
  const existing = findSection(document, name)
  if (existing !== undefined) {
    const stored = existing.params[SHELL_THICKNESS_PARAM]
    if (typeof stored !== 'number' || !Number.isFinite(stored) || stored <= 0) {
      throw new Error(
        `截面 ${JSON.stringify(name)} 已存在，但缺少合法的 params.${SHELL_THICKNESS_PARAM}，` +
          `当前 ${show(stored)}：它可能不是板截面。请改用另一个 defaults.slabThickness，` +
          '或先修正这个截面。',
      )
    }
    if (Math.abs(stored - thickness) > NODE_INDEX_TOLERANCE) {
      throw new Error(
        `截面 ${JSON.stringify(name)} 的 params.${SHELL_THICKNESS_PARAM} = ${stored} m，` +
          `与当前楼板厚度 ${thickness} m 不符：名字按毫米生成，同名不同厚会让` +
          '"板 150" 实际不是 150。请改 defaults.slabThickness，或先改掉这个截面的名字。',
      )
    }
    return reusePlan(existing.id, undefined)
  }
  return createPlan({ name, shape: 'rect', params: { [SHELL_THICKNESS_PARAM]: thickness } })
}

/** 荷载样式计划：`undefined` 表示本次不施加楼面荷载。 */
interface LoadPatternPlan {
  /** 要追加荷载的已有样式；`undefined` 表示新建。 */
  readonly existing: LoadPattern | undefined
}

/**
 * 解析荷载样式：只有"生成楼板 + 给了 floorDead"才需要。
 *
 * 同名样式已存在时要求它是 `dead`：把恒载追加进活载 / 风载样式会让"恒载样式"
 * 名不副实，而且用户无法从界面看出荷载被算进了哪一类。
 */
function planLoadPattern(
  document: ProjectDocument,
  config: ValidatedOptions,
): LoadPatternPlan | undefined {
  if (!config.wantSlabs || config.floorDead === undefined) return undefined
  const existing = findPattern(document, config.patternName)
  if (existing !== undefined && existing.kind !== 'dead') {
    throw new Error(
      `荷载样式 ${JSON.stringify(config.patternName)} 已存在，但种类是 ` +
        `${show(existing.kind)} 而不是 dead：楼面恒载不能追加到别的荷载种类里` +
        '（会让"恒载样式"混进活载 / 风载）。请改用另一个 load.patternName。',
    )
  }
  return { existing }
}

/* ─────────────────────────── 已有支座占用的结点 ─────────────────────────── */

/**
 * 文档里已有支座锚定的结点键集合（容差与仓库的冲突检测一致）。
 *
 * 生成器用它决定"这个柱脚要不要再建支座"：同一物理结点不允许两个支座
 * （`support-target-duplicate`），重复生成同一轴网时必须**跳过**已有支座，
 * 而不是让整次生成失败。畸形支座（缺 target / 悬空构件）跳过，交给校验器报告。
 */
function occupiedSupportNodes(document: ProjectDocument): ReadonlySet<string> {
  const keys = new Set<string>()
  if (document.supports.length === 0) return keys
  const byId = new Map<number, DocumentMember>()
  for (const member of document.members) byId.set(member.id, member)

  for (const support of document.supports) {
    const target: unknown = support.target
    if (typeof target !== 'object' || target === null) continue
    const record = target as Record<string, unknown>
    if (record['kind'] !== 'member-end') continue
    const end = record['end']
    if (end !== 'i' && end !== 'j') continue
    const memberId = record['member']
    if (typeof memberId !== 'number' || !Number.isInteger(memberId)) continue
    const member = byId.get(memberId)
    if (member === undefined) continue
    const point = end === 'i' ? member.points[0] : member.points[member.points.length - 1]
    if (point === undefined) continue
    keys.add(nodeKey(point, NODE_SNAP_TOLERANCE))
  }
  return keys
}

/* ─────────────────────────── 生成 ─────────────────────────── */

/**
 * 把规则框架加进**已有** store（不新建文档，id 由 store 分配）。
 *
 * 见文件头的行为说明。失败时抛错并且**不留下半成品**：整个生成是一个事务，
 * 任何一步失败都会把已写入的定义 / 构件 / 支座 / 荷载回滚。
 *
 * @throws 输入非法（空轴网、非正层高 / 跨度、自定义定义不存在、支座缺少柱…）、
 *         或写入文档时违反仓库守卫（此时整次生成回滚）。
 */
export function generateFrame(
  store: StructModelStore,
  options: FrameGenerationOptions,
): FrameGenerationReport {
  const config = validateOptions(options)
  const document = store.snapshot()
  const plan = planFrame(document, config)
  const notes: string[] = []
  const report = {
    nodes: plan.nodes,
    members: 0,
    supports: 0,
    slabs: 0,
    stories: config.storyCount,
    notes,
  }

  const anyStructuralMember = config.wantColumns || config.wantBeams || config.wantSlabs
  if (!anyStructuralMember) {
    notes.push(
      '没有勾选任何生成内容（want.columns / want.beams / want.slabs 全为 false）：未写入任何实体。',
    )
    return report
  }

  // 定义解析在**事务之前**完成：自定义定义不存在 / 板厚冲突 / 荷载样式种类不符
  // 这些错误必须在写任何东西之前抛出（此时文档与撤销栈都还没动）。
  const materialPlan = planMaterial(document, config.materialName)
  const columnPlan = config.wantColumns
    ? planFrameSection(document, config.columnSectionName, 'column')
    : undefined
  const beamPlan = config.wantBeams
    ? planFrameSection(document, config.beamSectionName, 'beam')
    : undefined
  const slabSectionPlan = config.wantSlabs
    ? planSlabSection(document, config.slabThickness)
    : undefined
  const patternPlan = planLoadPattern(document, config)
  for (const definitionPlan of [materialPlan, columnPlan, beamPlan, slabSectionPlan]) {
    if (definitionPlan?.note !== undefined) notes.push(definitionPlan.note)
  }

  const nx = plan.nx
  const ny = plan.ny
  const levels = plan.levels

  store.transaction(`${config.name}（${nx}×${ny} 轴网 · ${config.storyCount} 层）`, (editable) => {
    const materialId =
      materialPlan.id ??
      editable.addMaterial(requirePlanValue(materialPlan.create, '材料'))
    const columnSectionId =
      columnPlan === undefined
        ? undefined
        : (columnPlan.id ??
          editable.addSection(requirePlanValue(columnPlan.create, '柱截面')))
    const beamSectionId =
      beamPlan === undefined
        ? undefined
        : (beamPlan.id ?? editable.addSection(requirePlanValue(beamPlan.create, '梁截面')))
    const slabSectionId =
      slabSectionPlan === undefined
        ? undefined
        : (slabSectionPlan.id ??
          editable.addSection(requirePlanValue(slabSectionPlan.create, '板截面')))

    // 结点坐标表：按 grid（i, j, k）唯一，坐标相同则复用同一个 Point3 实例。
    const nodeIndex = new NodeIndex()
    const nodes: Point3[] = new Array(nx * ny * levels)
    for (const [i, x] of config.xs.entries()) {
      for (const [j, y] of config.ys.entries()) {
        for (const [k, z] of config.zs.entries()) {
          nodes[(i * ny + j) * levels + k] = nodeIndex.intern(x, y, z)
        }
      }
    }
    const nodeAt = (i: number, j: number, k: number): Point3 =>
      requireAt(nodes, (i * ny + j) * levels + k, 'nodes')

    const definitions: Omit<DocumentMember, 'id'>[] = []

    // 柱：从第 k 层楼面到第 k+1 层楼面（首层柱脚在 baseElevation）。
    if (config.wantColumns) {
      if (columnSectionId === undefined) {
        throw new Error('生成规则框架的内部错误：want.columns 为 true 却没有柱截面。')
      }
      for (let k = 0; k < config.storyCount; k++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            definitions.push({
              kind: 'column',
              points: [nodeAt(i, j, k), nodeAt(i, j, k + 1)],
              sectionId: columnSectionId,
              materialId,
            })
          }
        }
      }
    }

    // 框架梁：只在楼层顶面（k = 1..stories），首层地面没有梁。
    if (config.wantBeams) {
      if (beamSectionId === undefined) {
        throw new Error('生成规则框架的内部错误：want.beams 为 true 却没有梁截面。')
      }
      for (let k = 1; k < levels; k++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx - 1; i++) {
            definitions.push({
              kind: 'beam',
              points: [nodeAt(i, j, k), nodeAt(i + 1, j, k)],
              sectionId: beamSectionId,
              materialId,
            })
          }
        }
      }
      for (let k = 1; k < levels; k++) {
        for (let j = 0; j < ny - 1; j++) {
          for (let i = 0; i < nx; i++) {
            definitions.push({
              kind: 'beam',
              points: [nodeAt(i, j, k), nodeAt(i, j + 1, k)],
              sectionId: beamSectionId,
              materialId,
            })
          }
        }
      }
    }

    // 楼板：每层每跨一块。角点顺序 1→2→3→4 沿周边，points 取对角 0→2
    // （与 DocumentMember.corners / points 的契约一致）。
    if (config.wantSlabs) {
      if (slabSectionId === undefined) {
        throw new Error('生成规则框架的内部错误：want.slabs 为 true 却没有板截面。')
      }
      for (let k = 1; k < levels; k++) {
        for (let j = 0; j < ny - 1; j++) {
          for (let i = 0; i < nx - 1; i++) {
            const c0 = nodeAt(i, j, k)
            const c1 = nodeAt(i + 1, j, k)
            const c2 = nodeAt(i + 1, j + 1, k)
            const c3 = nodeAt(i, j + 1, k)
            definitions.push({
              kind: 'slab',
              points: [c0, c2],
              corners: [c0, c1, c2, c3],
              sectionId: slabSectionId,
              materialId,
            })
          }
        }
      }
    }

    // 一次批量写入：一条命令、一次撤销步；refresh=false 把派生留到下一次 derive()。
    const memberIds = editable.addMembers(definitions, { refresh: false })
    if (memberIds.length !== plan.members) {
      throw new Error(
        `生成规则框架的内部错误：预演 ${plan.members} 根构件、实际写入 ${memberIds.length} 根。` +
          '这是计数函数与写入循环不一致，请报告。',
      )
    }
    report.members = memberIds.length
    report.slabs = plan.slabs

    if (config.wantSupports) {
      if (plan.baseColumns.length > 0) {
        const supportDefinitions: Omit<Support, 'id'>[] = plan.baseColumns.map((slot) => ({
          target: {
            kind: 'member-end',
            // 柱按 k → j → i 顺序写入，首层（k=0）第 (j, i) 根的数组下标是 j·nx + i。
            member: requireAt(memberIds, slot.j * nx + slot.i, 'memberIds'),
            end: 'i',
          },
          preset: 'fixed',
        }))
        report.supports = editable.addSupports(supportDefinitions).length
      }
      const skipped = nx * ny - plan.supports
      if (skipped > 0) {
        notes.push(
          `${skipped} 个首层柱脚已经有支座（同一物理结点不允许两个支座）：` +
            '本次跳过这些支座，没有重复创建。',
        )
      }
    }

    // 楼面恒载：只有"生成了楼板 + 给了 floorDead"才写。
    const floorDead = config.floorDead
    if (patternPlan !== undefined && floorDead !== undefined) {
      // 楼板是最后写入的一批（柱 → 梁 → 板），所以板 id 就是 memberIds 的末段。
      const slabIds = memberIds.slice(memberIds.length - plan.slabs)
      const loads: SurfaceLoad[] = slabIds.map((member) => ({
        kind: 'surface',
        member,
        direction: 'global-Z',
        // floorDead 约定正值向下；SurfaceLoad.q 沿 global-Z 正向为正，故取负。
        q: -floorDead,
      }))
      const existing = patternPlan.existing
      if (existing === undefined) {
        editable.addPattern({ name: config.patternName, kind: 'dead', loads })
      } else {
        editable.updatePattern(existing.id, {
          name: existing.name,
          kind: existing.kind,
          ...(existing.selfWeightMultiplier === undefined
            ? {}
            : { selfWeightMultiplier: existing.selfWeightMultiplier }),
          loads: [...existing.loads, ...loads],
        })
      }
    }

    if (floorDead !== undefined && !config.wantSlabs) {
      notes.push(`未勾选楼板（want.slabs = false），load.floorDead = ${floorDead} 未施加。`)
    } else if (config.wantSlabs && floorDead === undefined) {
      notes.push('已生成楼板，但未给 load.floorDead（N/m²）：未施加楼面恒载，也未计入板自重。')
    }
    if (config.wantSlabs && floorDead !== undefined) {
      notes.push(
        '楼面恒载已按 SurfaceLoad（direction: global-Z，q = −floorDead）施加；' +
          '生成器不设自重系数（selfWeightMultiplier 缺省 0），需要构件自重时请自行开启。',
      )
    }
  })

  return report
}

/**
 * **预演**生成结果：不写文档，只回答"将生成多少、会新建哪些定义"。
 *
 * 纯函数：只读 `document`，不碰 store、不占撤销步，可以安全地随对话框输入
 * 每次变化调用。数量与 {@link generateFrame} 共用 {@link planFrame}，定义复用
 * 判断共用同一批 `plan*` 函数——预演与生成不可能各说各话。
 *
 * 与生成一样校验输入与定义：输入非法（层高 0、跨度负、自定义截面不存在…）时
 * 抛同一条可操作错误，对话框直接展示即可。
 *
 * `creates` 是**按生成顺序**列出的名字（材料 → 柱截面 → 梁截面 → 板截面 →
 * 荷载样式）。已经存在的定义不会出现；自定义名不存在会先抛错，因此不会把
 * "其实要报错"的项误报成"将新建"。
 */
export function previewFrameGeneration(
  document: ProjectDocument,
  options: FrameGenerationOptions,
): FrameGenerationPreview {
  const config = validateOptions(options)
  const plan = planFrame(document, config)
  const creates: string[] = []

  const anyStructuralMember = config.wantColumns || config.wantBeams || config.wantSlabs
  if (anyStructuralMember) {
    const materialPlan = planMaterial(document, config.materialName)
    if (materialPlan.create !== undefined) creates.push(materialPlan.create.name)
    if (config.wantColumns) {
      const columnPlan = planFrameSection(document, config.columnSectionName, 'column')
      if (columnPlan.create !== undefined) creates.push(columnPlan.create.name)
    }
    if (config.wantBeams) {
      const beamPlan = planFrameSection(document, config.beamSectionName, 'beam')
      if (beamPlan.create !== undefined) creates.push(beamPlan.create.name)
    }
    if (config.wantSlabs) {
      const slabPlan = planSlabSection(document, config.slabThickness)
      if (slabPlan.create !== undefined) creates.push(slabPlan.create.name)
    }
    const patternPlan = planLoadPattern(document, config)
    if (patternPlan !== undefined && patternPlan.existing === undefined) {
      creates.push(config.patternName)
    }
  }

  return {
    nodes: plan.nodes,
    members: plan.members,
    supports: plan.supports,
    slabs: plan.slabs,
    stories: config.storyCount,
    axisX: config.xs,
    axisY: config.ys,
    elevations: config.zs,
    creates,
  }
}
