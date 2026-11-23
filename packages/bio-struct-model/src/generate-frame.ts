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
 *  - 报告里的 `nodes` 是**本次生成涉及的结点坐标数**（`nx·ny·(层数+1)`）。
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
   * 节点位置"，不是"文档里存了多少结点"。同一轴网生成两次时这个数不变，
   * 但构件会叠加两份。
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
    throw new Error(`${path} 必须是有限数值（实际 ${show(value)}）；NaN / Infinity 会让整张刚度矩阵失效。`)
  }
  return value
}

function optionalBoolean(value: unknown, path: string, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') {
    throw new Error(`${path} 必须是 true / false（实际 ${show(value)}）。`)
  }
  return value
}

/**
 * 把跨度展开成轴线坐标：`[x0, x0+s0, x0+s0+s1, …]`，起点固定 0。
 *
 * 只做累加、不吸收误差：同样的输入在任何一次调用里得到逐位相同的坐标，
 * 这是"确定性"与"结点能对上"的前提。
 */
function axisCoordinates(spans: unknown, path: string): readonly number[] {
  if (!Array.isArray(spans) || spans.length === 0) {
    throw new Error(
      `${path} 必须是非空数组（实际 ${show(spans)}）：轴网至少需要 1 条轴线，` +
        '也就是至少 1 跨；空轴网没有可生成的构件。',
    )
  }
  const coordinates: number[] = [0]
  let total = 0
  for (const [index, value] of spans.entries()) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new Error(
        `${path}[${index}] = ${show(value)}，必须为正的有限数（米）。` +
          '零跨或负跨会生成重合 / 反向的轴线，层高与跨度都不允许为零。',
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
    throw new Error(
      `stories.heights 必须是非空数组（实际 ${show(heights)}）：至少要有 1 层；` +
        '没有楼层就没有可生成的柱与楼面。',
    )
  }
  const elevations: number[] = [baseElevation]
  let total = baseElevation
  for (const [index, value] of heights.entries()) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new Error(
        `第 ${index + 1} 层高 = ${show(value)}，必须为正的有限数（米）；` +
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
  const xs = axisCoordinates(axisX['spans'], 'axisX.spans')
  const ys = axisCoordinates(axisY['spans'], 'axisY.spans')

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
      `defaults.slabThickness = ${show(slabThickness)}，必须为正（米）；` +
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
      'want.supports = true 但 want.columns = false：支座锚在首层柱脚（构件端点）上，' +
        '没有柱就没有可锚定的端点。请打开 want.columns，或显式关闭 want.supports。',
    )
  }

  const load = optionalRecord(record['load'], 'load')
  const floorDead = optionalFinite(load['floorDead'], 'load.floorDead')
  if (floorDead !== undefined && floorDead <= 0) {
    throw new Error(
      `load.floorDead = ${show(floorDead)}，必须为正（N/m²，正值向下）。` +
        '向下的楼面恒载写正值；生成器内部会转成 q = −floorDead 的 SurfaceLoad。',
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

/* ─────────────────────────── 缺省定义解析 ─────────────────────────── */

/** 按名字找材料；同名多条时取第一条（文档校验会报重名）。 */
function findMaterial(store: StructModelStore, name: string): MaterialDef | undefined {
  return store.materials().find((material) => material.name === name)
}

/** 按名字找截面；同名多条时取第一条（文档校验会报重名）。 */
function findSection(store: StructModelStore, name: string): SectionDef | undefined {
  return store.sections().find((section) => section.name === name)
}

/** 按名字找荷载样式；同名多条时取第一条。 */
function findPattern(store: StructModelStore, name: string): LoadPattern | undefined {
  return store.patterns().find((pattern) => pattern.name === name)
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
 * 解析材料：同名复用，缺省名不存在时新建，自定义名不存在时报错。
 *
 * 复用同名但物理量不同时给一条 note：用户可能以为生成器用的是它文档里那份
 * `C30`，也可能以为是自己填的数——把差异说出来，比静默选一边安全。
 */
function resolveMaterial(
  store: StructModelStore,
  name: string,
  notes: string[],
): number {
  const existing = findMaterial(store, name)
  if (existing !== undefined) {
    if (name === DEFAULT_FRAME_MATERIAL) {
      const differs =
        existing.kind !== DEFAULT_MATERIAL_PHYSICS.kind ||
        existing.E !== DEFAULT_MATERIAL_PHYSICS.E ||
        existing.nu !== DEFAULT_MATERIAL_PHYSICS.nu ||
        existing.density !== DEFAULT_MATERIAL_PHYSICS.density
      if (differs) {
        notes.push(
          `已有材料 ${JSON.stringify(name)} 的物理量与本生成器的缺省值不同` +
            `（E = ${existing.E} Pa，ν = ${String(existing.nu)}，ρ = ${String(existing.density)}）：` +
            '已按文档里的既有定义复用，没有覆盖。',
        )
      }
    }
    return existing.id
  }
  if (name !== DEFAULT_FRAME_MATERIAL) {
    throw new Error(
      `材料 ${JSON.stringify(name)} 不存在：生成器只会按缺省名 ` +
        `${JSON.stringify(DEFAULT_FRAME_MATERIAL)} 自动新建材料，` +
        '自定义材料请先用库导入（importMaterial）或新建该材料定义。',
    )
  }
  return store.addMaterial({ name, ...DEFAULT_MATERIAL_PHYSICS })
}

/** 解析框架截面（梁 / 柱）：同名复用，缺省名不存在时新建，自定义名不存在时报错。 */
function resolveFrameSection(
  store: StructModelStore,
  name: string,
  kind: 'column' | 'beam',
  notes: string[],
): number {
  const fallback =
    kind === 'column' ? DEFAULT_COLUMN_SECTION_DEFINITION : DEFAULT_BEAM_SECTION_DEFINITION
  const existing = findSection(store, name)
  if (existing !== undefined) {
    if (name === fallback.name) {
      const differs =
        existing.shape !== fallback.shape ||
        Object.keys(fallback.params).some(
          (key) => existing.params[key] !== fallback.params[key],
        )
      if (differs) {
        notes.push(
          `已有截面 ${JSON.stringify(name)} 与生成器缺省尺寸不同：已按文档里的既有定义复用，` +
            '没有按名字改尺寸。',
        )
      }
    }
    return existing.id
  }
  if (name !== fallback.name) {
    throw new Error(
      `截面 ${JSON.stringify(name)} 不存在：生成器只会按缺省名 ` +
        `${JSON.stringify(fallback.name)} 自动新建截面，` +
        '自定义截面请先用库导入（importSection）或新建该截面定义。' +
        '生成器不从名字里解析尺寸（改名字就等于改刚度，且不会有任何提示）。',
    )
  }
  return store.addSection(fallback)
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
function resolveSlabSection(
  store: StructModelStore,
  thickness: number,
): number {
  const name = slabSectionName(thickness)
  const existing = findSection(store, name)
  if (existing !== undefined) {
    const stored = existing.params[SHELL_THICKNESS_PARAM]
    if (typeof stored !== 'number' || !Number.isFinite(stored) || stored <= 0) {
      throw new Error(
        `截面 ${JSON.stringify(name)} 已存在，但缺少合法的 params.${SHELL_THICKNESS_PARAM}` +
          `（实际 ${show(stored)}）：它可能不是板截面。请改用另一个 slabThickness，` +
          '或先修正这个截面。',
      )
    }
    if (Math.abs(stored - thickness) > NODE_INDEX_TOLERANCE) {
      throw new Error(
        `截面 ${JSON.stringify(name)} 的 params.${SHELL_THICKNESS_PARAM} = ${stored} m，` +
          `与本次 slabThickness = ${thickness} m 不符：名字按毫米生成，同名不同厚会让` +
          '"板 150" 实际不是 150。请改 slabThickness，或先改掉这个截面的名字。',
      )
    }
    return existing.id
  }
  return store.addSection({ name, shape: 'rect', params: { [SHELL_THICKNESS_PARAM]: thickness } })
}

/* ─────────────────────────── 已有支座占用的结点 ─────────────────────────── */

/**
 * 文档里已有支座锚定的结点键集合（容差与仓库的冲突检测一致）。
 *
 * 生成器用它决定"这个柱脚要不要再建支座"：同一物理结点不允许两个支座
 * （`support-target-duplicate`），重复生成同一轴网时必须**跳过**已有支座，
 * 而不是让整次生成失败。畸形支座（缺 target / 悬空构件）跳过，交给校验器报告。
 */
function occupiedSupportNodes(store: StructModelStore): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const support of store.supports()) {
    const target: unknown = support.target
    if (typeof target !== 'object' || target === null) continue
    const record = target as Record<string, unknown>
    if (record['kind'] !== 'member-end') continue
    const end = record['end']
    if (end !== 'i' && end !== 'j') continue
    const memberId = record['member']
    if (typeof memberId !== 'number' || !Number.isInteger(memberId)) continue
    const member = store.get(memberId)
    if (member === undefined) continue
    const point = end === 'i' ? member.points[0] : member.points[member.points.length - 1]
    if (point === undefined) continue
    keys.add(nodeKey(point, NODE_SNAP_TOLERANCE))
  }
  return keys
}

/* ─────────────────────────── 生成 ─────────────────────────── */

/** 首层柱脚：构件定义在本次批量里的下标 + 柱脚坐标。 */
interface BaseColumnSlot {
  readonly memberIndex: number
  readonly point: Point3
}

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
  const notes: string[] = []
  const nx = config.xs.length
  const ny = config.ys.length
  const levels = config.zs.length
  const storyCount = config.storyCount

  // 支座要跳过"已有支座占用的结点"：必须在事务之前读，事务里新加的支座
  // 都是本批自己的，不会互相冲突（每根柱脚坐标唯一）。
  const occupied = config.wantSupports ? occupiedSupportNodes(store) : new Set<string>()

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
  const expectedNodes = nx * ny * levels
  if (nodeIndex.size !== expectedNodes) {
    throw new Error(
      `结点坐标在 ${NODE_INDEX_TOLERANCE} m 容差内重合：应有 ${expectedNodes} 个结点，` +
        `实际去重后 ${nodeIndex.size} 个。请把跨度 / 层高增大到 ${NODE_INDEX_TOLERANCE} m 以上` +
        '（否则相邻轴线会被当成同一个结点，生成零长度构件）。',
    )
  }
  const nodeAt = (i: number, j: number, k: number): Point3 =>
    requireAt(nodes, (i * ny + j) * levels + k, 'nodes')

  const report = {
    nodes: nodeIndex.size,
    members: 0,
    supports: 0,
    slabs: 0,
    stories: storyCount,
    notes,
  }

  store.transaction(`${config.name}（${nx}×${ny} 轴网 · ${storyCount} 层）`, (editable) => {
    const anyStructuralMember = config.wantColumns || config.wantBeams || config.wantSlabs
    if (!anyStructuralMember) {
      notes.push(
        '没有勾选任何生成内容（want.columns / want.beams / want.slabs 全为 false）：未写入任何实体。',
      )
      return
    }

    const materialId = resolveMaterial(editable, config.materialName, notes)
    const columnSectionId = config.wantColumns
      ? resolveFrameSection(editable, config.columnSectionName, 'column', notes)
      : undefined
    const beamSectionId = config.wantBeams
      ? resolveFrameSection(editable, config.beamSectionName, 'beam', notes)
      : undefined
    const slabSectionId = config.wantSlabs
      ? resolveSlabSection(editable, config.slabThickness)
      : undefined

    const definitions: Omit<DocumentMember, 'id'>[] = []
    const baseColumns: BaseColumnSlot[] = []

    // 柱：从第 k 层楼面到第 k+1 层楼面（首层柱脚在 baseElevation）。
    if (config.wantColumns) {
      if (columnSectionId === undefined) {
        throw new Error('生成规则框架的内部错误：want.columns 为 true 却没有柱截面。')
      }
      for (let k = 0; k < storyCount; k++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            const bottom = nodeAt(i, j, k)
            const top = nodeAt(i, j, k + 1)
            if (k === 0) baseColumns.push({ memberIndex: definitions.length, point: bottom })
            definitions.push({
              kind: 'column',
              points: [bottom, top],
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
    const slabSlots: number[] = []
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
            slabSlots.push(definitions.length)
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
    report.members = memberIds.length
    report.slabs = slabSlots.length

    if (config.wantSupports) {
      const supportDefinitions: Omit<Support, 'id'>[] = []
      let skipped = 0
      for (const slot of baseColumns) {
        if (occupied.has(nodeKey(slot.point, NODE_SNAP_TOLERANCE))) {
          skipped++
          continue
        }
        supportDefinitions.push({
          target: {
            kind: 'member-end',
            member: requireAt(memberIds, slot.memberIndex, 'memberIds'),
            end: 'i',
          },
          preset: 'fixed',
        })
      }
      if (supportDefinitions.length > 0) {
        report.supports = editable.addSupports(supportDefinitions).length
      }
      if (skipped > 0) {
        notes.push(
          `${skipped} 个首层柱脚已经有支座（同一物理结点不允许两个支座）：` +
            '本次跳过这些支座，没有重复创建。',
        )
      }
    }

    // 楼面恒载：只有"生成了楼板 + 给了 floorDead"才写。
    const floorDead = config.floorDead
    if (floorDead !== undefined && config.wantSlabs) {
      const loads: SurfaceLoad[] = slabSlots.map((slot) => ({
        kind: 'surface',
        member: requireAt(memberIds, slot, 'memberIds'),
        direction: 'global-Z',
        // floorDead 约定正值向下；SurfaceLoad.q 沿 global-Z 正向为正，故取负。
        q: -floorDead,
      }))
      const existing = findPattern(editable, config.patternName)
      if (existing === undefined) {
        editable.addPattern({
          name: config.patternName,
          kind: 'dead',
          loads,
        })
      } else if (existing.kind !== 'dead') {
        throw new Error(
          `荷载样式 ${JSON.stringify(config.patternName)} 已存在，但 kind = ${show(existing.kind)} ` +
            '而不是 dead：楼面恒载不能追加到别的荷载种类里（会让"恒载样式"混进活载 / 风载）。' +
            '请改用另一个 load.patternName。',
        )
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

    if (config.floorDead !== undefined && !config.wantSlabs) {
      notes.push(
        `未勾选楼板（want.slabs = false），load.floorDead = ${config.floorDead} 未施加。`,
      )
    } else if (config.wantSlabs && config.floorDead === undefined) {
      notes.push(
        '已生成楼板，但未给 load.floorDead（N/m²）：未施加楼面恒载，也未计入板自重。',
      )
    }
    if (config.wantSlabs && config.floorDead !== undefined) {
      notes.push(
        '楼面恒载已按 SurfaceLoad（direction: global-Z，q = −floorDead）施加；' +
          '生成器不设自重系数（selfWeightMultiplier 缺省 0），需要构件自重时请自行开启。',
      )
    }
  })

  return report
}
