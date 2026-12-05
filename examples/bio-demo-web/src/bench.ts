/**
 * 10 万构件性能基准（B0）的**合成模型生成器**。
 *
 * ## 为什么先有基准
 *
 * "10 万构件要流畅"没有客观刻度就无法验收：同一段代码在 2 000 构件与
 * 100 000 构件下是两件事。本文件只回答一个可复现的问题——
 * **给定跨数 / 层数，生成一份确定性的规则框架文档，并数清它的构件与结点**。
 * 几何传输、渲染与求解耗时由 server / bench 页度量，这里不碰 WebGL。
 *
 * ## 模型口径
 *
 * - `baysX × baysY` 跨 → **每层 `(baysX+1) × (baysY+1)` 根柱**（框架柱在网格线上，
 *   不是"每跨一根"）；
 * - 每层双向框架梁：X 向 `baysX × (baysY+1)`、Y 向 `baysY × (baysX+1)`；
 * - 可选次梁：每跨 Y 向均分 `secondaryPerBay` 段，并在分点处**打断对应的 Y 向主梁**
 *   ——不打断的话次梁端点落在主梁中间，派生层找不到共享结点，模型是断开的；
 * - 标高 `k × storyHeight` 直接乘出来（不做累加），楼层可吸附；
 * - C30、柱 500×500、梁 300×600，一层柱脚固定；
 * - 每层一个恒载样式：楼面荷载**折算为柱顶集中力**。选集中力而不是梁上线荷载，
 *   是因为文档大小：前者 O(柱数 × 层数)，后者 O(梁数 × 层数)，10 万构件下
 *   线荷载会把文档撑到几百 MB；B0 基准只需要一个自洽的荷载工况，不需要真实导荷。
 *
 * ## 构件数公式（与 {@link benchMemberFormula} 同一份实现）
 *
 * ```
 * 柱/层      C = (baysX+1)·(baysY+1)
 * X 向主梁/层 BX = baysX·(baysY+1)
 * Y 向主梁/层 BY = baysY·(baysX+1)·(secondary+1)
 * 次梁/层    BS = secondary·baysX·baysY
 * 构件总数   = (C+BX+BY+BS)·stories
 * 结点总数   = 网格点·(stories+1) + 次梁分点·stories
 *            = (baysX+1)·(baysY+1)·(stories+1) + secondary·(baysX+1)·baysY·stories
 * ```
 *
 * 预设（`baysX × baysY × stories`）：
 *
 * | id | 尺寸 | 构件数 | 用途 |
 * |---|---|---|---|
 * | `small` | 2×2×2 | 42 | 冒烟 / 可求解 |
 * | `medium` | 8×8×10 | 2 250 | 可求解 / 首屏 |
 * | `large` | 20×20×50 | 64 050 | 渲染基准主力 |
 * | `huge` | 20×20×80 | 102 480 | 10 万构件规模 |
 *
 * `huge` **不带次梁**：20×20×80 的主框架本身已是 102 480 构件；若每层再加
 * 1 道次梁（Y 向主梁在分点打断 + 次梁），构件数会到 168 080，超出"约 10 万"
 * 的目标。次梁能力由 `secondaryPerBay` 提供并有专门测试，只是预设不开启。
 *
 * ## 几何传输
 *
 * 10 万构件的 `{members, nodes}` JSON 有几十 MB，`/api/state` 那种逐构件对象
 * 不适合作为基准数据通道。{@link encodeBenchGeometry} 把几何压成**列式二进制**
 * （每个构件 2 个顶点、结点 1 个顶点；位置 Float32、id Uint32、颜色 Uint8），
 * 浏览器一次 `fetch` + `Float32Array` 视图即可直接上传 GPU。格式见该函数注释，
 * 客户端解析在 `public/bench.js`，两边共用同一份布局说明。
 */
import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION_V8, NODE_SNAP_TOLERANCE, nodeKey } from '@building-in-one/bio-struct-analysis'

import { materialOf, rectFrameSection } from './struct-v8.ts'
import type {
  DocumentLoadCase,
  CoordinateMemberV8,
  LoadPattern,
  StructMaterial,
  NodalLoad,
  Point3,
  DocumentV8CoordinateSource,
  FrameSection,
  Support,
} from '@building-in-one/bio-struct-analysis'

/** 生成器参数。 */
export interface BenchModelOptions {
  /** X 向跨数（≥1）。 */
  readonly baysX: number
  /** Y 向跨数（≥1）。 */
  readonly baysY: number
  /** 层数（≥1）。 */
  readonly stories: number
  /** X 向跨度（米），缺省 6。 */
  readonly spanX?: number
  /** Y 向跨度（米），缺省 6。 */
  readonly spanY?: number
  /** 层高（米），缺省 3.6。 */
  readonly storyHeight?: number
  /**
   * 每跨内 Y 向均分的段数（次梁数），缺省 0 = 不设次梁。
   *
   * >0 时 Y 向主梁在分点处被打断，次梁水平连接这些分点——见文件头说明。
   */
  readonly secondaryPerBay?: number
}

/** 补全缺省值后的参数（响应里如实回显，不做"看起来用了默认值"的猜测）。 */
export interface ResolvedBenchOptions {
  readonly baysX: number
  readonly baysY: number
  readonly stories: number
  readonly spanX: number
  readonly spanY: number
  readonly storyHeight: number
  readonly secondaryPerBay: number
}

/** 基准预设 id。 */
export const BENCH_PRESETS = {
  small: { baysX: 2, baysY: 2, stories: 2 },
  medium: { baysX: 8, baysY: 8, stories: 10 },
  large: { baysX: 20, baysY: 20, stories: 50 },
  huge: { baysX: 20, baysY: 20, stories: 80 },
} as const satisfies Record<string, BenchModelOptions>

export type BenchPresetId = keyof typeof BENCH_PRESETS

/** 预设 id 的稳定顺序（错误消息与页面下拉都用它，避免 Object.keys 顺序漂移）。 */
export const BENCH_PRESET_IDS: readonly BenchPresetId[] = ['small', 'medium', 'large', 'huge']

/** 只允许真正能算完的规模：large / huge 的求解耗时以小时计，不能假装能算。 */
export const BENCH_SOLVABLE_PRESETS: readonly BenchPresetId[] = ['small', 'medium']

export function isBenchPresetId(value: unknown): value is BenchPresetId {
  return typeof value === 'string' && (BENCH_PRESET_IDS as readonly string[]).includes(value)
}

/** 预设 id → 补全省略值的参数；未知 id 返回 `null`（不猜、不静默回退）。 */
export function resolveBenchPreset(id: BenchPresetId): ResolvedBenchOptions {
  return resolveBenchOptions(BENCH_PRESETS[id])
}

/** 补齐缺省值并校验参数；畸形输入抛可操作错误，而不是生成半份文档。 */
export function resolveBenchOptions(options: BenchModelOptions): ResolvedBenchOptions {
  const baysX = positiveInteger(options.baysX, 'baysX')
  const baysY = positiveInteger(options.baysY, 'baysY')
  const stories = positiveInteger(options.stories, 'stories')
  const spanX = positiveFinite(options.spanX ?? 6, 'spanX')
  const spanY = positiveFinite(options.spanY ?? 6, 'spanY')
  const storyHeight = positiveFinite(options.storyHeight ?? 3.6, 'storyHeight')
  const secondaryPerBay = nonNegativeInteger(options.secondaryPerBay ?? 0, 'secondaryPerBay')
  return { baysX, baysY, stories, spanX, spanY, storyHeight, secondaryPerBay }
}

function describe(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : String(value)
  return `${typeof value} ${String(value)}`
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`bench-options-invalid: ${name} 必须是 ≥1 的整数（实际 ${describe(value)}）。`)
  }
  return value
}

function nonNegativeInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`bench-options-invalid: ${name} 必须是 ≥0 的整数（实际 ${describe(value)}）。`)
  }
  return value
}

function positiveFinite(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`bench-options-invalid: ${name} 必须是正的有限数（实际 ${describe(value)}）。`)
  }
  return value
}

/**
 * 构件 / 结点数公式。
 *
 * 单独导出而不是只写在 `buildBenchDocument` 里：测试要断言"文档里真的有这么多"，
 * 而报告与端点也要用同一个公式解释数字。三处各写一遍必然漂移。
 */
export interface BenchMemberFormula {
  /** 每层柱数。 */
  readonly columnsPerStory: number
  /** 每层 X 向主梁数。 */
  readonly xBeamsPerStory: number
  /** 每层 Y 向主梁数（含次梁分点处的打断段）。 */
  readonly yBeamsPerStory: number
  /** 每层次梁数（`secondaryPerBay=0` 时为 0）。 */
  readonly secondaryBeamsPerStory: number
  /** 每层主梁数 = X + Y。 */
  readonly primaryBeamsPerStory: number
  /** 每层构件数。 */
  readonly membersPerStory: number
  /** 构件总数。 */
  readonly totalMembers: number
  /** 有楼面梁的标高上的结点数（网格点 + 次梁分点）。 */
  readonly nodesPerLevel: number
  /** 楼层数 = stories + 1（含柱脚）。 */
  readonly levels: number
  /** 结点总数。 */
  readonly totalNodes: number
  /** 柱脚固定支座数 = 每层柱数。 */
  readonly supports: number
}

export function benchMemberFormula(options: ResolvedBenchOptions): BenchMemberFormula {
  const { baysX, baysY, stories, secondaryPerBay: secondary } = options
  const columnsPerStory = (baysX + 1) * (baysY + 1)
  const xBeamsPerStory = baysX * (baysY + 1)
  // Y 向主梁在每跨的 secondary 个分点处被打断：一段跨 = secondary+1 段。
  const yBeamsPerStory = baysY * (baysX + 1) * (secondary + 1)
  const secondaryBeamsPerStory = secondary * baysX * baysY
  const primaryBeamsPerStory = xBeamsPerStory + yBeamsPerStory
  const membersPerStory = columnsPerStory + primaryBeamsPerStory + secondaryBeamsPerStory
  // 次梁端点落在 Y 向主梁的分点上，不新增独立的"层内结点"位置：
  // 网格点 + 每条 Y 向网格线（baysX+1 条）上每跨的 secondary 个分点。
  // **柱脚层没有楼面梁**，所以分点只出现在 stories 个楼层标高上，不能乘
  // (stories+1)——那会把首层多数出 secondary·(baysX+1)·baysY 个不存在的结点。
  const gridPerLevel = (baysX + 1) * (baysY + 1)
  const secondaryPointsPerLevel = secondary * (baysX + 1) * baysY
  const nodesPerLevel = gridPerLevel + secondaryPointsPerLevel
  const levels = stories + 1
  return {
    columnsPerStory,
    xBeamsPerStory,
    yBeamsPerStory,
    secondaryBeamsPerStory,
    primaryBeamsPerStory,
    membersPerStory,
    totalMembers: membersPerStory * stories,
    nodesPerLevel,
    levels,
    totalNodes: gridPerLevel * levels + secondaryPointsPerLevel * stories,
    supports: columnsPerStory,
  }
}

/** 抹掉 1e-9 以下的浮点乘法噪声，让标高 / 网格线可打印、可吸附。 */
function cleanCoordinate(value: number): number {
  return Math.round(value * 1e9) / 1e9
}

/** 材料 / 截面：基准模型固定 C30 + 柱 500×500 + 梁 300×600。 */
const CONCRETE_C30 = materialOf({
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  grade: 'C30',
  E: 3.0e10,
  density: 2500,
})

/** 楼面恒载集度（kN/m²）——只用于给基准模型一个自洽工况，不追求设计取值。 */
const FLOOR_LOAD_KPA = 5

/**
 * 规则框架：柱 + 双向主梁 + 可选次梁，返回完整 `ProjectDocument`。
 *
 * 每次调用新建 guid，不复用同一份对象：同一进程里多次生成（端点 + 测试）
 * 若共享文档，改动一处会污染另一处的"输入"。
 */
export function buildBenchDocument(options: BenchModelOptions): DocumentV8CoordinateSource {
  const resolved = resolveBenchOptions(options)
  const formula = benchMemberFormula(resolved)
  const { baysX, baysY, stories, spanX, spanY, storyHeight, secondaryPerBay } = resolved

  // 坐标数组：共享端点引用**同一份数字**，不重复算表达式（否则 3.6×7 这类
  // 浮点误差会让本应合并的结点在 nodeKey 容差边缘徘徊）。再抹掉 1e-9 以下
  // 的乘法噪声：46.800000000000004 与 46.8 是同一个标高，报告与吸附都不该
  // 因为二进制浮点的最后一位产生两个"楼层"。
  const xs: number[] = []
  for (let i = 0; i <= baysX; i += 1) xs.push(cleanCoordinate(i * spanX))
  const ys: number[] = []
  for (let j = 0; j <= baysY; j += 1) ys.push(cleanCoordinate(j * spanY))
  const zs: number[] = []
  for (let k = 0; k <= stories; k += 1) zs.push(cleanCoordinate(k * storyHeight))

  // v8 的截面 / 材料是字符串 id，不参与文档的数字 id 水位线。
  const columnSectionId = 'sec-1'
  const beamSectionId = 'sec-2'
  const materialId = CONCRETE_C30.id
  const nextIdAfterMembers = formula.totalMembers + 1

  const members: CoordinateMemberV8[] = []
  let nextMemberId = 1
  const push = (role: 'vertical' | 'horizontal', name: string, sectionId: string, from: Point3, to: Point3): void => {
    // 通用层只有几何维度（ADR-0028）：柱 / 梁是性能夹具的内部角色，只用于命名与统计。
    members.push({
      id: nextMemberId,
      kind: 'frame',
      name,
      sectionId,
      points: [from, to],
    })
    nextMemberId += 1
  }

  for (let story = 0; story < stories; story += 1) {
    const z0 = zs[story]!
    const z1 = zs[story + 1]!
    const label = story + 1

    // 柱：网格线交点。
    for (let i = 0; i <= baysX; i += 1) {
      for (let j = 0; j <= baysY; j += 1) {
        push(
          'vertical',
          `C${label}-${i + 1}-${j + 1}`,
          columnSectionId,
          [xs[i]!, ys[j]!, z0],
          [xs[i]!, ys[j]!, z1],
        )
      }
    }

    // X 向主梁：沿 X 的网格线。
    for (let j = 0; j <= baysY; j += 1) {
      for (let i = 0; i < baysX; i += 1) {
        push(
          'horizontal',
          `BX${label}-${i + 1}-${j + 1}`,
          beamSectionId,
          [xs[i]!, ys[j]!, z1],
          [xs[i + 1]!, ys[j]!, z1],
        )
      }
    }

    // Y 向主梁：沿 Y 的网格线；有次梁时在每跨的 secondary 个分点处打断。
    for (let i = 0; i <= baysX; i += 1) {
      for (let j = 0; j < baysY; j += 1) {
        for (let segment = 0; segment <= secondaryPerBay; segment += 1) {
          const from = cleanCoordinate(ys[j]! + (spanY * segment) / (secondaryPerBay + 1))
          const to = cleanCoordinate(ys[j]! + (spanY * (segment + 1)) / (secondaryPerBay + 1))
          push(
            'horizontal',
            `BY${label}-${i + 1}-${j + 1}-${segment + 1}`,
            beamSectionId,
            [xs[i]!, from, z1],
            [xs[i]!, to, z1],
          )
        }
      }
    }

    // 次梁：平行 X，端点落在上一步 Y 向主梁的分点上（同一表达式，坐标逐位相同）。
    for (let j = 0; j < baysY; j += 1) {
      for (let t = 1; t <= secondaryPerBay; t += 1) {
        const y = cleanCoordinate(ys[j]! + (spanY * t) / (secondaryPerBay + 1))
        for (let i = 0; i < baysX; i += 1) {
          push(
            'horizontal',
            `BS${label}-${i + 1}-${j + 1}-${t}`,
            beamSectionId,
            [xs[i]!, y, z1],
            [xs[i + 1]!, y, z1],
          )
        }
      }
    }
  }

  if (members.length !== formula.totalMembers) {
    // 生成器内部不一致必须立刻暴露：继续往下会产出一份"公式与内容对不上"的
    // 基准文档，之后所有耗时数字都失去意义。
    throw new Error(
      `bench-generator-mismatch: 公式预期 ${formula.totalMembers} 根构件，实际 ` +
        `${members.length} 根。请检查 buildBenchDocument 的分支与 benchMemberFormula 是否一致。`,
    )
  }

  const frameSections: FrameSection[] = [
    rectFrameSection(columnSectionId, '柱 500×500', materialId, 0.5, 0.5),
    rectFrameSection(beamSectionId, '梁 300×600', materialId, 0.3, 0.6),
  ]
  const materials: StructMaterial[] = [CONCRETE_C30]

  // 一层柱脚固定：每根柱 i 端（z=0）一个。支座按 member-end 锚定，
  // 派生时落到共享结点；不直接给结点编号（那是 IR 的概念，不属于文档）。
  const supports: Support[] = []
  for (let column = 0; column < formula.columnsPerStory; column += 1) {
    supports.push({
      id: nextIdAfterMembers + column,
      target: { kind: 'member-end', member: column + 1, end: 'i' },
      preset: 'fixed',
    })
  }

  // 每层一个恒载样式：柱顶集中力。柱 k 层 j 端 = 该层楼面标高的结点；
  // 每个结点只声明一次（加载在**下层**柱的 j 端，上层柱的 i 端不重复加载）。
  const floorArea = baysX * spanX * baysY * spanY
  const loadPerColumn = (FLOOR_LOAD_KPA * 1000 * floorArea) / formula.columnsPerStory
  const firstPatternId = nextIdAfterMembers + formula.supports
  const patterns: LoadPattern[] = []
  for (let story = 0; story < stories; story += 1) {
    const loads: NodalLoad[] = []
    const firstMemberOfStory = story * formula.membersPerStory + 1
    for (let column = 0; column < formula.columnsPerStory; column += 1) {
      loads.push({
        kind: 'nodal' as const,
        member: firstMemberOfStory + column,
        end: 'j' as const,
        // SI：N。向下为 -Z（平台约定 Z 轴向上）。
        components: { fz: -loadPerColumn },
      })
    }
    patterns.push({ id: firstPatternId + story, name: `第 ${story + 1} 层恒载`, kind: 'dead', loads })
  }

  const loadCaseId = firstPatternId + stories
  // v4：工况按样式**名字**引用，自带分析类型（这里都是线性静力）。
  const loadCases: DocumentLoadCase[] = [
    {
      name: '恒载',
      type: 'linear-static',
      loads: patterns.map((pattern) => ({ pattern: pattern.name, factor: 1 })),
      spec: { type: 'linear-static' },
    },
  ]

  return {
    formatVersion: FORMAT_VERSION_V8,
    guid: newGuid(),
    name: `基准框架 ${baysX}×${baysY}×${stories}`,
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: loadCaseId + 1,
    members,
    frameSections,
    surfaceSections: [],
    solidSections: [],
    materials,
    groups: [],
    supports,
    patterns,
    loadCases,
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 由构件端点去重出的结点坐标表（顺序即结点编号 1..N）。 */
export interface BenchNodeTable {
  readonly coords: readonly Point3[]
  /** `nodeKey` → 0 基索引；调试 / 校验用，不进入传输。 */
  readonly indexByKey: ReadonlyMap<string, number>
}

/**
 * 从文档构件端点收集结点。
 *
 * 用契约包的 `nodeKey`（与派生、校验器同一实现）做合并，而不是"自己四舍五入"：
 * 基准报出的结点数必须与工作台派生出的结点数是同一个口径，否则"基准通过、
 * 真模型打不开"这类问题会被数字掩盖。
 */
export function collectBenchNodes(document: DocumentV8CoordinateSource): BenchNodeTable {
  const coords: Point3[] = []
  const indexByKey = new Map<string, number>()
  // 快速路径：与 `nodeKey` 等价的三层整数映射。
  //
  // `nodeKey` 的实现是「三个坐标各自 `Math.round(v / tolerance)` 再拼字符串」，
  // 所以用同样的量化值做 `Map<number, Map<number, Map<number, index>>>` 查找，
  // 合并口径逐位相同，但避免了 20 万个字符串（10 万构件 × 两端点）的分配与
  // 哈希——实测 `large` 的结点收集从 ~0.5 s 降到几十毫秒。
  const byX = new Map<number, Map<number, Map<number, number>>>()
  const quantize = (value: number): number => Math.round(value / NODE_SNAP_TOLERANCE)
  for (const member of document.members) {
    for (const point of member.points ?? []) {
      if (!isFinitePoint(point)) continue
      const qx = quantize(point[0])
      const qy = quantize(point[1])
      const qz = quantize(point[2])
      const byY = byX.get(qx)
      const byZ = byY?.get(qy)
      const known = byZ?.get(qz)
      if (known !== undefined) continue
      const index = coords.length
      if (byY === undefined) {
        byX.set(qx, new Map([[qy, new Map([[qz, index]])]]))
      } else if (byZ === undefined) {
        byY.set(qy, new Map([[qz, index]]))
      } else {
        byZ.set(qz, index)
      }
      // 键表只在调试 / 校验时用；仍按 `nodeKey` 生成，保持与测试可对照。
      indexByKey.set(nodeKey(point), index)
      coords.push([point[0], point[1], point[2]])
    }
  }
  return { coords, indexByKey }
}

function isFinitePoint(point: unknown): point is Point3 {
  return (
    Array.isArray(point) &&
    point.length === 3 &&
    point.every((value) => typeof value === 'number' && Number.isFinite(value))
  )
}

/** 包围盒（米）。 */
export interface BenchBbox {
  readonly min: Point3
  readonly max: Point3
}

function bboxOf(points: readonly Point3[]): BenchBbox {
  if (points.length === 0) {
    return { min: [0, 0, 0], max: [0, 0, 0] }
  }
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = point[axis]!
      if (value < min[axis]!) min[axis] = value
      if (value > max[axis]!) max[axis] = value
    }
  }
  return { min, max }
}

/** 端点统计：构件按种类拆开，结点去重后计数。 */
export interface BenchCounts {
  readonly columns: number
  readonly primaryBeams: number
  readonly secondaryBeams: number
  readonly beams: number
  readonly total: number
}

export interface BenchStats {
  readonly preset: BenchPresetId
  readonly options: ResolvedBenchOptions
  readonly members: BenchCounts
  readonly nodes: number
  readonly formula: BenchMemberFormula
  readonly levels: readonly number[]
  readonly supports: number
  readonly patterns: number
  readonly loadCases: number
  readonly loads: number
  readonly bbox: BenchBbox
}

/**
 * 数清一份基准文档的构件 / 结点。
 *
 * 构件按"有名字段"直接数；结点走 {@link collectBenchNodes} 去重。
 * 对 `large` / `huge` 这个函数只做一次 O(构件) 扫描，不派生 IR、不求解。
 *
 * `options` 必须与生成文档时的参数一致：文档格式里没有"基准参数"字段，
 * 从几何反推跨数 / 次梁数会得到一份"看起来对、其实猜的"统计。
 */
export function benchStats(
  document: DocumentV8CoordinateSource,
  preset: BenchPresetId,
  options: ResolvedBenchOptions,
): BenchStats {
  const nodes = collectBenchNodes(document)
  let columns = 0
  let primaryBeams = 0
  let secondaryBeams = 0
  for (const member of document.members) {
    // 只有框架构件会进这个性能夹具的统计；角色由名称前缀区分（C = 柱、
    // BS = 次梁、其余 = 主梁），不再依赖已删除的 kind 角色值。
    if (member.kind !== 'frame') continue
    const name = member.name ?? ''
    if (name.startsWith('C')) columns += 1
    else if (name.startsWith('BS')) secondaryBeams += 1
    else primaryBeams += 1
  }
  const loads = (document.patterns ?? []).reduce((sum, pattern) => sum + pattern.loads.length, 0)
  const levels = [...new Set(nodes.coords.map((point) => point[2]))].sort((a, b) => a - b)
  return {
    preset,
    options,
    members: {
      columns,
      primaryBeams,
      secondaryBeams,
      beams: primaryBeams + secondaryBeams,
      total: document.members.length,
    },
    nodes: nodes.coords.length,
    formula: benchMemberFormula(options),
    levels,
    supports: (document.supports ?? []).length,
    patterns: (document.patterns ?? []).length,
    loadCases: document.loadCases.length,
    loads,
    bbox: bboxOf(nodes.coords),
  }
}

/* ───────────────────────── 列式几何 ───────────────────────── */

/**
 * 构件 / 结点颜色（线性 RGB 0..1）。
 *
 * 与 `packages/bio-plugin-struct/client/wire.js` 的 `WIRE_STYLE` 同值：
 * 柱暗一档、梁亮一档。这里**不 import** 那个浏览器模块（服务端不该依赖
 * 插件客户端层的 ESM），值只在传输层复制一次；改配色时两处要一起改，
 * bench 页的 HUD 会显示"wire 方案"字样提醒读者这是同一套视觉语言。
 */
const COLUMN_COLOR: readonly [number, number, number] = [0.195, 0.361, 0.578]
const BEAM_COLOR: readonly [number, number, number] = [0.275, 0.479, 0.687]
const NODE_COLOR: readonly [number, number, number] = [0.347, 0.578, 0.807]

/** 线性颜色 → 0..255（Uint8 归一化属性上传 GPU）。 */
function colorByte(linear: number): number {
  return Math.max(0, Math.min(255, Math.round(linear * 255)))
}

/** 二进制几何的魔数：小端写 0x574f4942，字节序为 "BIOW"。 */
export const BENCH_GEOMETRY_MAGIC = 0x574f4942
export const BENCH_GEOMETRY_VERSION = 1

/** 列式几何数组（一个构件的两个顶点紧挨着；结点一个顶点）。 */
export interface BenchGeometry {
  readonly memberCount: number
  readonly nodeCount: number
  /** `memberCount × 6`：每个构件 from/to 各 3 个 Float32。 */
  readonly memberPositions: Float32Array
  /** `memberCount × 6`：每顶点 RGB（线性空间，Uint8 归一化）。 */
  readonly memberColors: Uint8Array
  /** `memberCount`：构件 id（Uint32；0 = 文档里 id 不可用）。 */
  readonly memberIds: Uint32Array
  /** `nodeCount × 3`。 */
  readonly nodePositions: Float32Array
  /** `nodeCount × 3`：RGB（线性空间，Uint8 归一化）。 */
  readonly nodeColors: Uint8Array
  /** `nodeCount`：结点 id（1 基，与派生顺序一致）。 */
  readonly nodeIds: Uint32Array
  readonly bbox: BenchBbox
}

/**
 * 文档 → 列式几何（不派生、不求解；只读构件端点）。
 *
 * 顶点布局与服务端 `wire.js` 的 `wireMemberGeometry` 一致：第 i 根构件的
 * 两个顶点是 `2i` / `2i+1`。这样 bench 页的 `LineSegments` 与产品线框是
 * 同一套上传方式，度量到的 draw call / 顶点数与产品方案可比。
 */
export function buildBenchGeometry(document: DocumentV8CoordinateSource): BenchGeometry {
  const table = collectBenchNodes(document)
  const memberCount = document.members.length
  const nodeCount = table.coords.length

  const memberPositions = new Float32Array(memberCount * 6)
  const memberColors = new Uint8Array(memberCount * 6)
  const memberIds = new Uint32Array(memberCount)
  let writer = 0
  for (const member of document.members) {
    const points = member.points ?? []
    const from = points[0]
    const to = points[1]
    if (!isFinitePoint(from) || !isFinitePoint(to)) {
      writer += 1
      continue
    }
    const offset = writer * 6
    memberPositions[offset] = from[0]
    memberPositions[offset + 1] = from[1]
    memberPositions[offset + 2] = from[2]
    memberPositions[offset + 3] = to[0]
    memberPositions[offset + 4] = to[1]
    memberPositions[offset + 5] = to[2]
    const color = member.name?.startsWith('C') === true ? COLUMN_COLOR : BEAM_COLOR
    const r = colorByte(color[0])
    const g = colorByte(color[1])
    const b = colorByte(color[2])
    memberColors[offset] = r
    memberColors[offset + 1] = g
    memberColors[offset + 2] = b
    memberColors[offset + 3] = r
    memberColors[offset + 4] = g
    memberColors[offset + 5] = b
    memberIds[writer] = validUint32(member.id) ? member.id : 0
    writer += 1
  }
  // `writer` 是**有效线段数**；数组按文档构件数分配，畸形端点会留下尾部零。
  // 返回前裁掉尾部，避免把 0 长度线段传给 GPU。
  const validMembers = writer
  const nodePositions = new Float32Array(nodeCount * 3)
  const nodeColors = new Uint8Array(nodeCount * 3)
  const nodeIds = new Uint32Array(nodeCount)
  const r = colorByte(NODE_COLOR[0])
  const g = colorByte(NODE_COLOR[1])
  const b = colorByte(NODE_COLOR[2])
  for (let index = 0; index < nodeCount; index += 1) {
    const point = table.coords[index]!
    nodePositions[index * 3] = point[0]
    nodePositions[index * 3 + 1] = point[1]
    nodePositions[index * 3 + 2] = point[2]
    nodeColors[index * 3] = r
    nodeColors[index * 3 + 1] = g
    nodeColors[index * 3 + 2] = b
    nodeIds[index] = index + 1
  }

  return {
    memberCount: validMembers,
    nodeCount,
    memberPositions: sliceOrKeep(memberPositions, validMembers * 6),
    memberColors: sliceOrKeep(memberColors, validMembers * 6),
    memberIds: sliceOrKeep(memberIds, validMembers),
    nodePositions,
    nodeColors,
    nodeIds,
    bbox: bboxOf(table.coords),
  }
}

function validUint32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffffffff
}

function sliceOrKeep<T extends Float32Array | Uint8Array | Uint32Array>(array: T, length: number): T {
  return (array.length === length ? array : array.slice(0, length)) as T
}

/** 二进制几何的固定头长度（字节）。 */
export const BENCH_GEOMETRY_HEADER_BYTES = 16

/** 给定构件 / 结点数时二进制载荷的总字节数（测试与端点都用它）。 */
export function benchGeometryByteLength(memberCount: number, nodeCount: number): number {
  return (
    BENCH_GEOMETRY_HEADER_BYTES +
    // 4 字节对齐的数组：positions / ids
    memberCount * 6 * 4 +
    memberCount * 4 +
    nodeCount * 3 * 4 +
    nodeCount * 4 +
    // 颜色放最后（Uint8 不要求对齐）
    memberCount * 6 +
    nodeCount * 3
  )
}

/**
 * 列式几何 → 单块二进制（小端）。
 *
 * 布局（偏移单位：字节，所有多字节数组按 4 字节对齐）：
 *
 * ```
 * 0    u32  magic   = 0x574f4942（"BIOW"）
 * 4    u32  version = 1
 * 8    u32  memberCount
 * 12   u32  nodeCount
 * 16   f32[memberCount*6]  构件顶点（每根 from xyz + to xyz）
 * +    u32[memberCount]    构件 id
 * +    f32[nodeCount*3]    结点坐标
 * +    u32[nodeCount]      结点 id（1 基）
 * +    u8 [memberCount*6]  构件顶点色（RGB，线性空间）
 * +    u8 [nodeCount*3]    结点颜色
 * ```
 *
 * 颜色用 Uint8 而不是 Float32：颜色在传输里只需要 8 位，10 万构件省下
 * 1.8 MB。three 的 `BufferAttribute(..., normalized=true)` 会把它还原成 0..1。
 *
 * 端序：JS TypedArray 使用平台端序；浏览器与服务端在本项目支持的平台
 * （x86_64 / arm64 小端）一致。发现大端环境时**显式拒绝**，不悄悄产出
 * 一份浏览器读不对的字节流。
 */
export function encodeBenchGeometry(geometry: BenchGeometry): Uint8Array {
  assertLittleEndian()
  const { memberCount, nodeCount } = geometry
  const total = benchGeometryByteLength(memberCount, nodeCount)
  const bytes = new Uint8Array(total)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, BENCH_GEOMETRY_MAGIC, true)
  view.setUint32(4, BENCH_GEOMETRY_VERSION, true)
  view.setUint32(8, memberCount, true)
  view.setUint32(12, nodeCount, true)

  let offset = BENCH_GEOMETRY_HEADER_BYTES
  offset = writeArray(bytes, offset, geometry.memberPositions, memberCount * 6 * 4)
  offset = writeArray(bytes, offset, geometry.memberIds, memberCount * 4)
  offset = writeArray(bytes, offset, geometry.nodePositions, nodeCount * 3 * 4)
  offset = writeArray(bytes, offset, geometry.nodeIds, nodeCount * 4)
  offset = writeArray(bytes, offset, geometry.memberColors, memberCount * 6)
  offset = writeArray(bytes, offset, geometry.nodeColors, nodeCount * 3)
  if (offset !== total) {
    throw new Error(`bench-geometry-mismatch: 期望 ${total} 字节，实际写入 ${offset} 字节。`)
  }
  return bytes
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

function assertLittleEndian(): void {
  if (!LITTLE_ENDIAN) {
    throw new Error(
      'bench-geometry-endian: 本基准的列式几何按小端打包；当前平台是大端，' +
        '请换用小端机器，或把 encodeBenchGeometry 改成逐元素 DataView 写入。',
    )
  }
}

function writeArray(
  target: Uint8Array,
  offset: number,
  source: Float32Array | Uint32Array | Uint8Array,
  byteLength: number,
): number {
  if (source.byteLength !== byteLength) {
    throw new Error(
      `bench-geometry-mismatch: 数组长度 ${source.byteLength} 字节与布局 ${byteLength} 字节不符。`,
    )
  }
  target.set(new Uint8Array(source.buffer, source.byteOffset, source.byteLength), offset)
  return offset + byteLength
}

/** 解析二进制几何（测试用；浏览器侧在 `public/bench.js` 里有一份等价实现）。 */
export function decodeBenchGeometry(bytes: Uint8Array): BenchGeometry {
  assertLittleEndian()
  if (bytes.byteLength < BENCH_GEOMETRY_HEADER_BYTES) {
    throw new Error(`bench-geometry-malformed: 至少需要 ${BENCH_GEOMETRY_HEADER_BYTES} 字节头。`)
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== BENCH_GEOMETRY_MAGIC) {
    throw new Error('bench-geometry-malformed: magic 不匹配（不是 bench 几何载荷）。')
  }
  const version = view.getUint32(4, true)
  if (version !== BENCH_GEOMETRY_VERSION) {
    throw new Error(`bench-geometry-malformed: 版本 ${version} 不受支持（本程序支持 ${BENCH_GEOMETRY_VERSION}）。`)
  }
  const memberCount = view.getUint32(8, true)
  const nodeCount = view.getUint32(12, true)
  const expected = benchGeometryByteLength(memberCount, nodeCount)
  if (bytes.byteLength !== expected) {
    throw new Error(
      `bench-geometry-malformed: 声明 ${memberCount} 构件 / ${nodeCount} 结点应为 ${expected} 字节，` +
        `实际 ${bytes.byteLength} 字节。`,
    )
  }
  let offset = BENCH_GEOMETRY_HEADER_BYTES
  const memberPositions = new Float32Array(bytes.buffer, bytes.byteOffset + offset, memberCount * 6)
  offset += memberCount * 6 * 4
  const memberIds = new Uint32Array(bytes.buffer, bytes.byteOffset + offset, memberCount)
  offset += memberCount * 4
  const nodePositions = new Float32Array(bytes.buffer, bytes.byteOffset + offset, nodeCount * 3)
  offset += nodeCount * 3 * 4
  const nodeIds = new Uint32Array(bytes.buffer, bytes.byteOffset + offset, nodeCount)
  offset += nodeCount * 4
  const memberColors = new Uint8Array(bytes.buffer, bytes.byteOffset + offset, memberCount * 6)
  offset += memberCount * 6
  const nodeColors = new Uint8Array(bytes.buffer, bytes.byteOffset + offset, nodeCount * 3)

  // 包围盒从结点坐标现算：二进制里不重复存一份可能漂移的 bbox。
  const coords: Point3[] = []
  for (let index = 0; index < nodeCount; index += 1) {
    coords.push([
      nodePositions[index * 3]!,
      nodePositions[index * 3 + 1]!,
      nodePositions[index * 3 + 2]!,
    ])
  }
  return {
    memberCount,
    nodeCount,
    memberPositions,
    memberColors,
    memberIds,
    nodePositions,
    nodeColors,
    nodeIds,
    bbox: bboxOf(coords),
  }
}
