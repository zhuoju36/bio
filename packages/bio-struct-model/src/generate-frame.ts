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
 * 用 `addJoints` 建结点、用 `addMemberV8` 写构件（梁 / 柱 / 板都是构件）、
 * 用 `setJointSupport` 写结点支座、用 `addPattern` / `updatePattern` 写楼面荷载、
 * 用 `addMaterial` / `addFrameSection` / `addSurfaceSection` 补齐缺省定义。
 * 派生、校验、撤销、合并都复用现有实现，没有第二套真相。
 *
 * ## 结点是文档实体（v7）
 *
 * v7 的 `joints[]` 是一等实体：有持久 id，构件只存 `joints`（joint id）而不是
 * 坐标（ADR-0056）。生成器不自己造 id，而是把"按轴网算出的坐标"交给
 * `addJoints`——它按 1 µm 容差复用已有 joint（用户画过的端点也在此列），最后
 * 把每个引用点的坐标换成 joint id。所以：
 *
 *  - 同一个坐标只会得到一个 joint 身份：生成器先用 {@link NODE_INDEX_TOLERANCE}
 *    把同一 grid 点的 `Point3` 去重，`addJoints` 再按 1 µm 容差与文档里已有的
 *    joint 对齐；"梁与柱在结点处连接"由 joint id 相同保证，而不是靠派生容差
 *    碰巧合并；
 *  - 报告里的 `nodes` 是**本次生成涉及的结点数**（按 `NODE_INDEX_TOLERANCE`
 *    去重），只数真正被构件用到的楼层（首层地面只有柱脚时也算一层；不生成柱
 *    时就没有首层地面结点）。重复生成同一轴网会把构件叠加两份，但 `addJoints`
 *    复用同一批 joint，不会凭空多出结点身份——这是"joint 是文档实体"的直接
 *    后果，不是生成器覆盖了旧模型。
 *
 * ## 生成什么、生成在哪一层
 *
 *  - **柱**：首层柱脚在 `baseElevation`，每层一根竖直线（`stories` 段）；
 *  - **梁**：每层（楼层**顶面**，不含首层地面）双向框架梁：沿 X 的每根 Y 轴线
 *    ×（`nx−1` 跨），沿 Y 同理。首层地面通常没有梁，所以梁的层数 = `stories`；
 *  - **板**：每层楼面每跨一块（`(nx−1)·(ny−1)·stories`），四角点按周边顺序
 *    1→2→3→4 给出（v7 的 `joints` 顺序即原 corners），`points` 取对角两点
 *    （`points[0] → joints[0]`、`points[last] → joints[2]`，派生会核对）；
 *  - **支座**：首层柱脚固定（6 向，`preset: 'fixed'`）。支座锚在**首层柱脚的
 *    joint** 上（ADR-0056），所以每根首层柱的 `i` 端结点一个；同一 joint 若已有
 *    支座，**跳过而不是重复创建**（文档层禁止同结点多支座），并在 report 里说明；
 *  - **荷载**：只有生成楼板且给了 `load.floorDead` 时才写。楼面恒载按
 *    `SurfaceLoad { direction: 'global-Z', q: −floorDead }` 施加——`floorDead`
 *    约定为**正值向下**，而 `SurfaceLoad.q` 是"沿 `direction` 正向为正"，
 *    global-Z 正向朝上，所以向下荷载写作负值。样式按名字复用，已存在则把
 *    本批面荷载**追加**进去。
 *
 * ## 荷载 → 工况 → 组合：为什么生成器要一起建
 *
 * 荷载样式只是"一组可复用的荷载"，**求解器算的是工况**：只有样式、没有工况时
 * 派生出的 IR 里没有工况（`AnalysisModel.loadCases` 为空），求解器没有任何可解
 * 的对象，结果面板一片空、内力列全是 `—`，而文档看起来"荷载已经加上了"——
 * 这正是本模块要消灭的"能看不能算"。所以只要本次生成了荷载样式，就必须同时
 * 建一条静力工况引用它。
 *
 *  - **工况**：名字 `options.load.caseName ?? '恒载'`，以系数 `1.0` 引用样式。
 *    样式与工况是两类实体、各有命名空间，同名（缺省都叫 `恒载`）不冲突；
 *    但**工况之间不能重名**（IR 与结果按工况名索引，派生会报
 *    `loadcase-duplicate`），所以同名时**复用**已有工况，而不是再建一条。
 *    复用且它没有引用本次样式时，追加一条 `1.0` 引用——否则本次荷载不在
 *    任何工况里，等于没加。
 *  - **组合**：名字 `options.load.combinationName ?? '基本组合'`，
 *    `1.0 × 工况`，种类 `fundamental`。已有同名组合则复用；**不往里加本次
 *    工况**——组合是规范权重，擅自加项会把既有组合结果改大。它是否包含本次
 *    工况只在 `notes` 里说明，由用户在组合页确认。
 *  - 本次**没有任何荷载样式**（没勾楼板 / 没给 `floorDead`）时不建工况、
 *    不建组合，并在 `report.notes` 里说明"求解会得到空结果"，而不是让用户
 *    对着空结果猜原因。
 *  - **幂等**：同一份 options 连续生成两次，材料 / 截面 / 样式 / 工况 / 组合
 *    都按名复用（构件仍会叠加，那是生成器的既有语义）；`report.created` 只列
 *    **本次新建**的名字，对话框据此显示"将新建 / 已复用"。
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
  nodeKey,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  DocumentLoadCombination,
  FrameSection,
  Joint,
  LoadPatternV7,
  Point3,
  ProjectDocumentV8,
  StructMaterial,
  SurfaceLoad,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

import type { MemberV8Definition, StructModelStore } from './store.ts'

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
export const DEFAULT_COLUMN_SECTION = '竖向框架 400×400'

/** 缺省梁截面名。 */
export const DEFAULT_BEAM_SECTION = '水平框架 300×600'

/** 缺省荷载样式名。 */
export const DEFAULT_FLOOR_LOAD_PATTERN = '恒载'

/**
 * 缺省静力工况名。
 *
 * 与缺省样式名相同，但这是**巧合而非绑定**：样式与工况是两类实体、各有命名
 * 空间，同名不冲突。工况名进结果的 `cases` 键（IR / 结果都按名字索引），
 * 所以不随 `load.patternName` 改名——样式改名不该让结果键跟着变。要别的
 * 工况名请显式给 `load.caseName`。
 */
export const DEFAULT_FLOOR_LOAD_CASE = '恒载'

/** 缺省荷载组合名（`1.0 × 工况`，种类 `fundamental`）。 */
export const DEFAULT_LOAD_COMBINATION = '基本组合'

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
   * 自动新建只对**缺省名**生效（材料 `C30`、竖向框架截面 `竖向框架 400×400`、
   * 水平框架截面 `水平框架 300×600`、面截面按厚度生成 `面 150` 这类名字）：生成器不知道
   * `竖向框架 500×500` 到底该配什么尺寸，**从名字里解析尺寸**会制造一套隐式约定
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
    /**
     * 静力工况名，缺省 `恒载`（{@link DEFAULT_FLOOR_LOAD_CASE}）。
     *
     * 工况只引用样式、系数 `1.0`，**不持有荷载**：同一组荷载要在多个工况里
     * 以不同系数出现时，改工况引用即可，不必复制荷载。
     * 已有同名工况时**复用**（工况之间不能重名：结果按工况名索引）；若它还没
     * 引用本样式，会追加一条 `1.0` 引用并写 note。
     */
    readonly caseName?: string
    /**
     * 荷载组合名，缺省 `基本组合`（{@link DEFAULT_LOAD_COMBINATION}）。
     *
     * 组合是 `1.0 × 工况` 的线性组合（种类 `fundamental`）。已有同名组合时
     * **复用，不往里追加本次工况**：组合是规范权重，擅自加项会改变既有组合的
     * 结果。它是否包含本次工况只写进 `notes`。
     */
    readonly combinationName?: string
  }
}

/**
 * 本次生成**新建**了哪些定义（按实体种类分组）。
 *
 * 复用的同名定义**不算**：连续生成两次时第二次各数组应为空（构件仍会叠加，
 * 那是生成器"追加模型"的既有语义，不属于"定义被重复创建"）。对话框用它把
 * "将新建"与"已复用"分开显示。
 *
 * 名字而不是 id：id 由 store 的 `nextId` 分配，预演阶段还不知道；而用户识别
 * 这些定义也正是靠名字。
 */
export interface FrameGenerationCreated {
  readonly materials: readonly string[]
  readonly sections: readonly string[]
  readonly patterns: readonly string[]
  readonly cases: readonly string[]
  readonly combinations: readonly string[]
}

/**
 * 生成 / 预演过程中**收集**新建名字用的可变版本（对外只暴露
 * {@link FrameGenerationCreated}）。
 *
 * 收集必须是可变的（边解析边 push），而报告一旦返回就不该再被改，
 * 所以出口类型只读、内部类型可变。用映射类型而不是两份手写接口：
 * 给 `FrameGenerationCreated` 加一个字段时这里自动跟上。
 */
type MutableCreated = { -readonly [K in keyof FrameGenerationCreated]: string[] }

function emptyCreated(): MutableCreated {
  return { materials: [], sections: [], patterns: [], cases: [], combinations: [] }
}

/** 一次生成的结果统计。 */
export interface FrameGenerationReport {
  /**
   * 本次生成涉及的**结点数**（按 {@link NODE_INDEX_TOLERANCE} 去重）。
   *
   * v7 的 joint 是文档实体：这是"这次生成涉及多少个不同的节点位置"，不是
   * "新建了多少 joint"——`addJoints` 会按 1 µm 容差复用文档里已有的 joint。
   * 只数真正被构件用到的楼层：生成柱时含首层地面，不生成柱时只有楼层顶面。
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
  /** 本次**新建**的定义名（按种类分组）；复用的同名定义不计入。 */
  readonly created: FrameGenerationCreated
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
  /**
   * 会新建的定义（**扁平**列表，按生成顺序：材料 → 柱截面 → 梁截面 →
   * 板截面 → 荷载样式 → `工况 <名>` → `组合 <名>`）。
   *
   * 工况 / 组合带类型前缀是因为它们与样式常常同名（缺省都是 `恒载`），
   * 不前缀就分不清"将新建一个样式"还是"再建一个同名工况"。
   */
  readonly creates: readonly string[]
  /**
   * 会新建的定义（**分组**版，与 {@link FrameGenerationReport.created} 同构）。
   *
   * 与 {@link creates} 同源、不重复计算：`creates` 是给"一行一条"的既有对话框
   * 用的扁平展示，`created` 是给"按种类分组 / 做差"的调用方用的。两者名字
   * 集合相同（工况 / 组合在 `creates` 里多一个类型前缀）。
   */
  readonly created: FrameGenerationCreated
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
  readonly caseName: string
  readonly combinationName: string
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
    throw new Error('层数至少 1 层（stories.heights 不能为空）：没有楼层就没有可生成的竖向框架与楼面。')
  }
  const elevations: number[] = [baseElevation]
  let total = baseElevation
  for (const [index, value] of heights.entries()) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new Error(
        `第 ${index + 1} 层高必须为正，当前 ${show(value)}（单位：米）；` +
          '零 / 负 / NaN 层高会让竖向框架长度为零或方向反向。',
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
      `面厚度必须为正，当前 ${show(slabThickness)}（单位：米，defaults.slabThickness）；` +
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
      '支座需要首层框架底端才能生成：want.supports = true 但 want.columns = false。' +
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
  const caseName = optionalString(load['caseName'], 'load.caseName') ?? DEFAULT_FLOOR_LOAD_CASE
  const combinationName =
    optionalString(load['combinationName'], 'load.combinationName') ?? DEFAULT_LOAD_COMBINATION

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
    caseName,
    combinationName,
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
function planFrame(document: ProjectDocumentV8, config: ValidatedOptions): FramePlan {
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
function findMaterial(document: ProjectDocumentV8, name: string): StructMaterial | undefined {
  return document.materials.find((material) => material.name === name)
}

/** 按名字找框架截面；同名多条时取第一条（文档校验会报重名）。 */
function findFrameSection(document: ProjectDocumentV8, name: string): FrameSection | undefined {
  return document.frameSections.find((section) => section.name === name)
}

/** 按名字找面截面；同名多条时取第一条（文档校验会报重名）。 */
function findSurfaceSection(
  document: ProjectDocumentV8,
  name: string,
): SurfaceSection | undefined {
  return document.surfaceSections.find((section) => section.name === name)
}

/** 按名字找荷载样式；同名多条时取第一条。 */
function findPattern(document: ProjectDocumentV8, name: string): LoadPatternV7 | undefined {
  return document.patterns.find((pattern) => pattern.name === name)
}

/** 按名字找荷载工况；同名多条时取第一条（派生会报 `loadcase-duplicate`）。 */
function findCase(document: ProjectDocumentV8, name: string): DocumentLoadCase | undefined {
  return document.loadCases.find((loadCase) => loadCase.name === name)
}

/** 按名字找荷载组合；同名多条时取第一条（结果按组合名索引）。 */
function findCombination(
  document: ProjectDocumentV8,
  name: string,
): DocumentLoadCombination | undefined {
  return document.loadCombinations.find((combination) => combination.name === name)
}

/**
 * 缺省材料 C30 的物理量（v8 单位：E kPa、density kN/m³）。
 *
 * 30 GPa = 3.0e7 kPa；2500 kg/m³ = 2500×9.80665/1000 = 24.516625 kN/m³。
 * 数值刻意保持与 v7 缺省（E=3e10 Pa、ρ=2500 kg/m³）**等价**：换版本的
 * 生成结果在 SI 下逐位同值，不会因为单位改写而变重 / 变刚。
 */
const DEFAULT_MATERIAL_PHYSICS: Omit<StructMaterial, 'id' | 'name'> = {
  kind: 'concrete',
  elastic: { E: 3.0e7, nu: 0.2, density: 24.516625 },
}

/** 缺省柱截面：400×400 矩形（米）。materialId 在写入时按本次生成的材料绑定。 */
const DEFAULT_COLUMN_SECTION_DEFINITION: Omit<FrameSection, 'id'> = {
  name: DEFAULT_COLUMN_SECTION,
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: '', shape: 'rect', width: 0.4, height: 0.4 }],
}

/** 缺省梁截面：300×600 矩形（米）。 */
const DEFAULT_BEAM_SECTION_DEFINITION: Omit<FrameSection, 'id'> = {
  name: DEFAULT_BEAM_SECTION,
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: '', shape: 'rect', width: 0.3, height: 0.6 }],
}

/**
 * 把截面模板里的**材料占位**换成本次生成解析到的 materialId。
 *
 * 模板在"计划"阶段还不知道材料 id（材料可能复用已有定义、也可能新建），
 * 所以 `parts[].materialId` 先写空串；写入事务时一次性绑定。单纯用 `{...}` 覆盖
 * 会在以后新增 part 类型时漏掉某个 part——统一 map 一遍。
 */
function bindSectionMaterial<T extends FrameSection | SurfaceSection>(
  definition: Omit<T, 'id'>,
  materialId: string,
): Omit<T, 'id'> {
  return {
    ...definition,
    parts: definition.parts.map((part) => ({ ...part, materialId })),
  } as Omit<T, 'id'>
}

/**
 * 定义解析结果：要么复用已有 `id`，要么给出待新建的定义。
 *
 * 两个字段互斥、恰好有一个有值；预演只看 `create` 是否存在来判断
 * "会不会新建"，生成在事务里对 `create` 调 `add*`。
 */
interface DefinitionPlan<T extends { readonly id: string }> {
  readonly id: string | undefined
  readonly create: Omit<T, 'id'> | undefined
  /** 复用同名定义但物理量/尺寸与缺省不同时的说明（生成时写进 notes）。 */
  readonly note: string | undefined
}

function reusePlan<T extends { readonly id: string }>(
  id: string,
  note: string | undefined,
): DefinitionPlan<T> {
  return { id, create: undefined, note }
}

function createPlan<T extends { readonly id: string }>(
  create: Omit<T, 'id'>,
): DefinitionPlan<T> {
  return { id: undefined, create, note: undefined }
}

/** 解析材料：同名复用，缺省名不存在时新建，自定义名不存在时报错。 */
function planMaterial(document: ProjectDocumentV8, name: string): DefinitionPlan<StructMaterial> {
  const existing = findMaterial(document, name)
  if (existing !== undefined) {
    let note: string | undefined
    if (name === DEFAULT_FRAME_MATERIAL) {
      const differs =
        existing.kind !== DEFAULT_MATERIAL_PHYSICS.kind ||
        existing.elastic.E !== DEFAULT_MATERIAL_PHYSICS.elastic.E ||
        existing.elastic.nu !== DEFAULT_MATERIAL_PHYSICS.elastic.nu ||
        existing.elastic.density !== DEFAULT_MATERIAL_PHYSICS.elastic.density
      if (differs) {
        note =
          `已有材料 ${JSON.stringify(name)} 的物理量与本生成器的缺省值不同` +
          `（E = ${existing.elastic.E} kPa，ν = ${String(existing.elastic.nu)}，` +
          `ρ = ${String(existing.elastic.density)} kN/m³）：` +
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

/**
 * 解析框架截面（梁 / 柱是**生成器的内部角色**，不是 MemberKind）。
 *
 * 同名复用，缺省名不存在时新建，自定义名不存在时报错。
 */
function planFrameSection(
  document: ProjectDocumentV8,
  name: string,
  role: 'column' | 'beam',
): DefinitionPlan<FrameSection> {
  const fallback =
    role === 'column' ? DEFAULT_COLUMN_SECTION_DEFINITION : DEFAULT_BEAM_SECTION_DEFINITION
  const existing = findFrameSection(document, name)
  if (existing !== undefined) {
    let note: string | undefined
    if (name === fallback.name) {
      const differs =
        existing.kind !== fallback.kind ||
        existing.parts.length !== fallback.parts.length ||
        existing.parts.some((part, index) => {
          const template = fallback.parts[index]
          if (template === undefined) return true
          if (part.shape !== template.shape) return true
          if (part.shape === 'rect' && template.shape === 'rect') {
            return part.width !== template.width || part.height !== template.height
          }
          return false
        })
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

/** 面截面的名字：`面 150`（毫米，界面习惯的写法）。 */
function slabSectionName(thickness: number): string {
  return `面 ${Math.round(thickness * 1000)}`
}

/**
 * 解析面截面：名字由厚度决定（`面 150`），同厚度复用，不同厚度显式失败。
 *
 * 面截面只需要 `params.thickness`（壳只用厚度，不按形状算 A/Iu/Iv/J）。
 * 生成器只查 `surfaceSections`：同名但落在 `frameSections` 的定义**不是**
 * "面截面"，不会被复用——那正是 ADR-0045 要消灭的混用。
 */
function planSlabSection(
  document: ProjectDocumentV8,
  thickness: number,
): DefinitionPlan<SurfaceSection> {
  const name = slabSectionName(thickness)
  const existing = findSurfaceSection(document, name)
  if (existing !== undefined) {
    const stored = existing.thickness
    if (typeof stored !== 'number' || !Number.isFinite(stored) || stored <= 0) {
      throw new Error(
        `面截面 ${JSON.stringify(name)} 已存在，但缺少合法的 thickness，` +
          `当前 ${show(stored)}。请改用另一个 defaults.slabThickness，或先修正这个面截面。`,
      )
    }
    if (Math.abs(stored - thickness) > NODE_INDEX_TOLERANCE) {
      throw new Error(
        `面截面 ${JSON.stringify(name)} 的 thickness = ${stored} m，` +
          `与当前面厚度 ${thickness} m 不符：名字按毫米生成，同名不同厚会让` +
          '"面 150" 实际不是 150。请改 defaults.slabThickness，或先改掉这个截面的名字。',
      )
    }
    return reusePlan(existing.id, undefined)
  }
  return createPlan({
    name,
    family: 'surface',
    kind: 'uniform',
    parts: [
      { id: 'part-1', role: 'concrete', materialId: '', shape: 'rect', width: thickness, height: thickness },
    ],
    thickness,
  })
}

/**
 * 荷载层计划：样式 → 工况 → 组合。
 *
 * `undefined` 表示本次**不写荷载层**（没勾楼板或没给 `floorDead`）。
 * 三个 `existing` 字段是"按名字复用"的判断来源：为 `undefined` 才需要新建，
 * `report.created` / `preview.created` 只看这里，不在事务里另记一份（否则
 * 预演与生成会各有一套"会不会新建"的结论）。
 */
interface LoadLayerPlan {
  /** 要追加荷载的已有样式；`undefined` 表示新建。 */
  readonly existingPattern: LoadPatternV7 | undefined
  readonly caseName: string
  readonly existingCase: DocumentLoadCase | undefined
  readonly combinationName: string
  readonly existingCombination: DocumentLoadCombination | undefined
}

/**
 * 解析荷载层：只有"生成楼板 + 给了 floorDead"才需要。
 *
 * 同名样式已存在时要求它是 `dead`：把恒载追加进活载 / 风载样式会让"恒载样式"
 * 名不副实，而且用户无法从界面看出荷载被算进了哪一类。
 *
 * 工况 / 组合只按名字找已有实体（同名复用）；找到后**怎么用**由写入阶段决定：
 * 工况缺本次样式引用就补一条 1.0 引用（否则本次荷载不在任何工况里），
 * 组合则绝不修改、只在 notes 里说明它是否包含本次工况。
 */
function planLoadLayer(
  document: ProjectDocumentV8,
  config: ValidatedOptions,
): LoadLayerPlan | undefined {
  if (!config.wantSlabs || config.floorDead === undefined) return undefined
  const existingPattern = findPattern(document, config.patternName)
  if (existingPattern !== undefined && existingPattern.kind !== 'dead') {
    throw new Error(
      `荷载样式 ${JSON.stringify(config.patternName)} 已存在，但种类是 ` +
        `${show(existingPattern.kind)} 而不是 dead：楼面恒载不能追加到别的荷载种类里` +
        '（会让"恒载样式"混进活载 / 风载）。请改用另一个 load.patternName。',
    )
  }
  return {
    existingPattern,
    caseName: config.caseName,
    existingCase: findCase(document, config.caseName),
    combinationName: config.combinationName,
    existingCombination: findCombination(document, config.combinationName),
  }
}

/* ─────────────────────────── 已有支座占用的结点 ─────────────────────────── */

/**
 * 文档里已有支座锚定的结点键集合（容差与仓库的冲突检测一致）。
 *
 * 生成器用它决定"这个柱脚要不要再建支座"：同一物理结点不允许两个支座
 * （`support-target-duplicate`），重复生成同一轴网时必须**跳过**已有支座，
 * 而不是让整次生成失败。畸形支座（缺 target / 悬空构件）跳过，交给校验器报告。
 */
function occupiedSupportNodes(document: ProjectDocumentV8): ReadonlySet<string> {
  const keys = new Set<string>()
  // 支座是结点属性（ADR-0057）：没有 `supports` 数组，"已有支座"就是
  // `joints[].support !== undefined`。只看坐标集合即可判断生成时是否跳过。
  for (const joint of document.joints) {
    if (joint.support === undefined) continue
    keys.add(nodeKey(joint.coords, NODE_SNAP_TOLERANCE))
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
  const document = store.documentV8()
  const plan = planFrame(document, config)
  const notes: string[] = []
  /**
   * 本次**新建**的定义名。在事务之前按计划填好：会不会新建由 `plan*` 的
   * `create` / `existing` 决定，事务里不再另判一次（预演与生成必须同一口径）。
   * 事务失败时整个 report 不返回，这份预填不会误报。
   */
  const created = emptyCreated()
  const report = {
    nodes: plan.nodes,
    members: 0,
    supports: 0,
    slabs: 0,
    stories: config.storyCount,
    created,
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
  const loadLayer = planLoadLayer(document, config)
  for (const definitionPlan of [materialPlan, columnPlan, beamPlan, slabSectionPlan]) {
    if (definitionPlan?.note !== undefined) notes.push(definitionPlan.note)
  }

  if (materialPlan.create !== undefined) created.materials.push(materialPlan.create.name)
  for (const sectionPlan of [columnPlan, beamPlan, slabSectionPlan]) {
    if (sectionPlan?.create !== undefined) created.sections.push(sectionPlan.create.name)
  }
  if (loadLayer !== undefined) {
    if (loadLayer.existingPattern === undefined) created.patterns.push(config.patternName)
    if (loadLayer.existingCase === undefined) created.cases.push(loadLayer.caseName)
    if (loadLayer.existingCombination === undefined) {
      created.combinations.push(loadLayer.combinationName)
    }
  } else if (document.loadCases.length === 0) {
    // 没有本次荷载、文档里也没有任何工况：求解器没有可解的工况。
    // 必须说明原因——否则用户只能看到"结果为空"并怀疑软件坏了。
    notes.push('未生成荷载，因此不建工况；求解会得到空结果。')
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
          editable.addFrameSection(
            bindSectionMaterial(requirePlanValue(columnPlan.create, '竖向框架截面'), materialId),
          ))
    const beamSectionId =
      beamPlan === undefined
        ? undefined
        : (beamPlan.id ??
          editable.addFrameSection(
            bindSectionMaterial(requirePlanValue(beamPlan.create, '水平框架截面'), materialId),
          ))
    const slabSectionId =
      slabSectionPlan === undefined
        ? undefined
        : (slabSectionPlan.id ??
          editable.addSurfaceSection(
            bindSectionMaterial(requirePlanValue(slabSectionPlan.create, '面截面'), materialId),
          ))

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

    /**
     * 先按**坐标**建计划，再一次性把坐标换成 joint 引用。
     *
     * 生成器不知道文档里已有结点的编号（同一坐标可能是用户画过的构件端点），
     * 所以几何先以坐标表达，交给 `addJoints` 按容差复用 / 新建，最后才写构件。
     * 这样"重复生成"不会把已有结点挪成新身份。
     */
    const specs: {
      readonly base: Omit<MemberV8Definition, 'joints'>
      readonly points: readonly Point3[]
    }[] = []

    // 柱：从第 k 层楼面到第 k+1 层楼面（首层柱脚在 baseElevation）。
    if (config.wantColumns) {
      if (columnSectionId === undefined) {
        throw new Error('生成规则框架的内部错误：want.columns 为 true 却没有竖向框架截面。')
      }
      for (let k = 0; k < config.storyCount; k++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            specs.push({
              base: { kind: 'frame', sectionId: columnSectionId },
              points: [nodeAt(i, j, k), nodeAt(i, j, k + 1)],
            })
          }
        }
      }
    }

    // 框架梁：只在楼层顶面（k = 1..stories），首层地面没有梁。
    if (config.wantBeams) {
      if (beamSectionId === undefined) {
        throw new Error('生成规则框架的内部错误：want.beams 为 true 却没有水平框架截面。')
      }
      for (let k = 1; k < levels; k++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx - 1; i++) {
            specs.push({
              base: { kind: 'frame', sectionId: beamSectionId },
              points: [nodeAt(i, j, k), nodeAt(i + 1, j, k)],
            })
          }
        }
      }
      for (let k = 1; k < levels; k++) {
        for (let j = 0; j < ny - 1; j++) {
          for (let i = 0; i < nx; i++) {
            specs.push({
              base: { kind: 'frame', sectionId: beamSectionId },
              points: [nodeAt(i, j, k), nodeAt(i, j + 1, k)],
            })
          }
        }
      }
    }

    // 楼板：每层每跨一块。角点顺序 1→2→3→4 沿周边（v7 的 joints 顺序即原 corners）。
    if (config.wantSlabs) {
      if (slabSectionId === undefined) {
        throw new Error('生成规则框架的内部错误：want.slabs 为 true 却没有面截面。')
      }
      for (let k = 1; k < levels; k++) {
        for (let j = 0; j < ny - 1; j++) {
          for (let i = 0; i < nx - 1; i++) {
            const c0 = nodeAt(i, j, k)
            const c1 = nodeAt(i + 1, j, k)
            const c2 = nodeAt(i + 1, j + 1, k)
            const c3 = nodeAt(i, j + 1, k)
            specs.push({
              base: { kind: 'surface', sectionId: slabSectionId },
              points: [c0, c1, c2, c3],
            })
          }
        }
      }
    }

    // 用到的坐标去重后一次建点（snap 缺省 true：复用文档里同一坐标的已有 joint）。
    const usedPoints: Point3[] = []
    const usedKeys = new Set<string>()
    for (const spec of specs) {
      for (const point of spec.points) {
        const key = nodeKey(point)
        if (usedKeys.has(key)) continue
        usedKeys.add(key)
        usedPoints.push(point)
      }
    }
    const createdJoints: readonly Joint[] = editable.addJoints(usedPoints)
    const jointIdByKey = new Map(
      createdJoints.map((joint) => [nodeKey(joint.coords), joint.id] as const),
    )
    const jointIdAt = (point: Point3): number => {
      const id = jointIdByKey.get(nodeKey(point))
      if (id === undefined) {
        throw new Error(
          '生成规则框架的内部错误：结点创建结果里找不到刚写入的坐标；' +
            '这是 addJoints 与生成循环不一致，请报告。',
        )
      }
      return id
    }
    const definitions: MemberV8Definition[] = specs.map((spec) => ({
      ...spec.base,
      joints: spec.points.map(jointIdAt),
    }))

    // 一次批量写入：一条命令、一次撤销步；refresh=false 把派生留到下一次 derive()。
    const memberIds = editable.addMembersV8(definitions, { refresh: false })
    if (memberIds.length !== plan.members) {
      throw new Error(
        `生成规则框架的内部错误：预演 ${plan.members} 根构件、实际写入 ${memberIds.length} 根。` +
          '这是计数函数与写入循环不一致，请报告。',
      )
    }
    report.members = memberIds.length
    report.slabs = plan.slabs

    if (config.wantSupports) {
      for (const slot of plan.baseColumns) {
        // 支座是柱脚 joint 的属性（ADR-0057）：用生成时建好的坐标 → joint 映射
        // 定位，再写 `support`。走 store 的 `setJointSupport` 命令，撤销 / 重做
        // 才能把支座一起重放（生成 = 一步撤销）。
        editable.setJointSupport(jointIdAt(slot.point), { preset: 'fixed' })
        report.supports += 1
      }
      const skipped = nx * ny - plan.supports
      if (skipped > 0) {
        notes.push(
          `${skipped} 个首层框架底端已经有支座（同一物理结点不允许两个支座）：` +
            '本次跳过这些支座，没有重复创建。',
        )
      }
    }

    // 荷载层（样式 → 工况 → 组合）：只有"生成了楼板 + 给了 floorDead"才写。
    const floorDead = config.floorDead
    if (loadLayer !== undefined && floorDead !== undefined) {
      // 楼板是最后写入的一批（柱 → 梁 → 板），所以板 id 就是 memberIds 的末段。
      const slabIds = memberIds.slice(memberIds.length - plan.slabs)
      const loads: SurfaceLoad[] = slabIds.map((member) => ({
        kind: 'surface',
        member,
        direction: 'global-Z',
        // floorDead 约定正值向下；SurfaceLoad.q 沿 global-Z 正向为正，故取负。
        q: -floorDead,
      }))
      // 样式：已有则追加本批面荷载，否则新建。
      const existingPattern = loadLayer.existingPattern
      if (existingPattern === undefined) {
        editable.addPattern({
          name: config.patternName,
          kind: 'dead',
          loads,
        })
      } else {
        editable.updatePattern(existingPattern.id, {
          name: existingPattern.name,
          kind: existingPattern.kind,
          ...(existingPattern.selfWeightMultiplier === undefined
            ? {}
            : { selfWeightMultiplier: existingPattern.selfWeightMultiplier }),
          loads: [...existingPattern.loads, ...loads],
        })
      }

      // 工况：样式本身不进求解，必须有工况引用它才有结果可算。
      // 已有同名工况则复用（工况名是结果键，重名会让派生拒绝）。
      //
      // v4：工况按**名字**引用样式（loads[].pattern），且自带分析类型。
      // 生成器产出的工况一律是 `linear-static`（一次性加载）；
      // 需要非线性 / 时程时，用户应在工况页里改类型并补 spec。
      const existingCase = loadLayer.existingCase
      if (existingCase === undefined) {
        editable.addCase({
          name: loadLayer.caseName,
          type: 'linear-static',
          loads: [{ pattern: config.patternName, factor: 1 }],
          spec: { type: 'linear-static' },
        })
      } else {
        const referencesPattern = (existingCase.loads ?? []).some(
          (reference) => reference.pattern === config.patternName,
        )
        if (!referencesPattern) {
          // 复用的同名工况没引用本次样式：不补这一条，本次荷载就不在任何工况里，
          // 求解器仍然没有可解的东西——那正是要修的缺陷。
          editable.updateCase(existingCase.name, {
            ...existingCase,
            loads: [
              ...(existingCase.loads ?? []),
              { pattern: config.patternName, factor: 1 },
            ],
          })
          notes.push(
            `已有同名工况 ${JSON.stringify(existingCase.name)} 没有引用荷载样式 ` +
              `${JSON.stringify(config.patternName)}：已追加一条 1.0 引用，` +
              '使本次荷载进入可求解的工况（没有覆盖原工况的其它引用）。',
          )
        }
      }

      // 组合：`1.0 × 工况`，只给"分析 → 求解 / 结果"一个明确入口。
      // 已有同名组合则复用，**不往里加本次工况**（理由见 {@link LoadLayerPlan}）。
      const existingCombination = loadLayer.existingCombination
      if (existingCombination === undefined) {
        editable.addCombination({
          name: loadLayer.combinationName,
          kind: 'linear-add',
          // 轴网生成器只做"1.0 × 本次工况"的包装组合，它不声称对应任何规范组合，
          // 所以规范类别写 'other'（未分类），而不是硬塞成"基本组合"。
          category: 'other',
          factors: { [loadLayer.caseName]: 1 },
        })
      } else if (existingCombination.factors[loadLayer.caseName] === undefined) {
        notes.push(
          `已有同名荷载组合 ${JSON.stringify(existingCombination.name)} 没有包含本次工况 ` +
            `${JSON.stringify(loadLayer.caseName)}：已复用该组合、没有修改它。` +
            '请在组合页确认这项荷载是否应参与该组合。',
        )
      }
    }

    if (floorDead !== undefined && !config.wantSlabs) {
      notes.push(`未勾选面（want.slabs = false），load.floorDead = ${floorDead} 未施加。`)
    } else if (config.wantSlabs && floorDead === undefined) {
      notes.push('已生成面，但未给 load.floorDead（N/m²）：未施加楼面恒载，也未计入面自重。')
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
 * 荷载样式 → 工况 → 组合）。已经存在的定义不会出现；自定义名不存在会先抛错，
 * 因此不会把"其实要报错"的项误报成"将新建"。工况 / 组合带类型前缀，因为
 * 它们与荷载样式常常同名（缺省都叫 `恒载`）。
 */
export function previewFrameGeneration(
  document: ProjectDocumentV8,
  options: FrameGenerationOptions,
): FrameGenerationPreview {
  const config = validateOptions(options)
  const plan = planFrame(document, config)
  const creates: string[] = []
  const created = emptyCreated()

  const anyStructuralMember = config.wantColumns || config.wantBeams || config.wantSlabs
  if (anyStructuralMember) {
    const materialPlan = planMaterial(document, config.materialName)
    if (materialPlan.create !== undefined) {
      creates.push(materialPlan.create.name)
      created.materials.push(materialPlan.create.name)
    }
    if (config.wantColumns) {
      const columnPlan = planFrameSection(document, config.columnSectionName, 'column')
      if (columnPlan.create !== undefined) {
        creates.push(columnPlan.create.name)
        created.sections.push(columnPlan.create.name)
      }
    }
    if (config.wantBeams) {
      const beamPlan = planFrameSection(document, config.beamSectionName, 'beam')
      if (beamPlan.create !== undefined) {
        creates.push(beamPlan.create.name)
        created.sections.push(beamPlan.create.name)
      }
    }
    if (config.wantSlabs) {
      const slabPlan = planSlabSection(document, config.slabThickness)
      if (slabPlan.create !== undefined) {
        creates.push(slabPlan.create.name)
        created.sections.push(slabPlan.create.name)
      }
    }
    const loadLayer = planLoadLayer(document, config)
    if (loadLayer !== undefined) {
      if (loadLayer.existingPattern === undefined) {
        creates.push(config.patternName)
        created.patterns.push(config.patternName)
      }
      if (loadLayer.existingCase === undefined) {
        creates.push(`工况 ${loadLayer.caseName}`)
        created.cases.push(loadLayer.caseName)
      }
      if (loadLayer.existingCombination === undefined) {
        creates.push(`组合 ${loadLayer.combinationName}`)
        created.combinations.push(loadLayer.combinationName)
      }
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
    created,
  }
}
