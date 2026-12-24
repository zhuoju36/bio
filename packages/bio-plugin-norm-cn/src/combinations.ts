/**
 * `gb50068-auto` —— GB 50068 / GB 50009 / GB 50011 常用系数的**参考**自动组合生成器。
 *
 * 这是"自动组合生成"契约（`bio-struct-analysis/combinations.ts`）的第一个真实实现：
 * 按荷载**样式种类**给出一套常用的承载能力/正常使用/抗震组合，供规范插件后续版本替换
 * 或扩展。它只做**能确定的部分**——不能确定系数的地方写 `notes` 并跳过，
 * 绝不编一个看起来合理的数（ADR-0017 §三：核心不含条文，系数归规范插件）。
 *
 * ## 系数表：**常用值，不是完整规范表**
 *
 * | 符号 | 取值 | 用途 | 来源口径 |
 * |---|---|---|---|
 * | γG | 1.3 | 非抗震基本组合的永久荷载分项系数（不利） | GB 50068-2018 |
 * | γQ | 1.5 | 非抗震基本组合的可变荷载分项系数 | GB 50068-2018 |
 * | γG(GE) | 1.3 | 抗震基本组合的重力荷载代表值分项系数 | GB 50011-2010（2024 年版）表 5.4.1 |
 * | γEh | 1.4 | 抗震基本组合的水平地震作用分项系数 | GB 50011-2010（2024 年版）表 5.4.1 |
 * | ψc(活) | 默认 0.7 | 活载作为**伴随**可变荷载 / 标准组合里的伴随活载 | GB 50009-2012 表 5.1.1 常见取值 |
 * | ψc(风) | 默认 0.6 | 风作为伴随可变荷载 / 标准组合里的风 | GB 50009-2012 |
 * | ψc(雪) | 默认 0.7 | 雪作为伴随可变荷载（只进非抗震基本组合） | GB 50009-2012 常用 |
 * | ψq(活) | 默认 0.6，可按类别覆盖 | 准永久组合里的活载 | GB 50009-2012 表 5.1.1 |
 * | ψge(活) | 默认沿用 ψq，可覆盖 | 抗震基本组合重力荷载代表值里的活载 | 本期近似口径，见下 |
 *
 * **这是常用值不是规范表。** 真实工程要按结构类型、工程类别、地区取值：
 * GB 50009-2012 的楼面活荷载按类别分档、雪压按分区、风压按重现期，
 * 都会改变 ψc / ψq。**按工程类别取值请用规范插件或本生成器的覆盖机制**；
 * 本生成器的作用是把"样式 → 组合"的机制跑通并用一组可复核的常用值固定下来，
 * 不是替代条文。
 *
 * 系数乘积一律写成**精确十进制字面量**（例如 `γQ × ψc` 会按 1e-10 舍入后再写进
 * `factors`），不直接暴露 `1.5 * 0.7 = 1.0499999999999998` 这类尾差：
 * 文档里出现无法解释的尾差，计算书与对拍都不好核对。
 *
 * ## ψ 覆盖：文档没有分类字段，因此用样式名里的显式标签
 *
 * `LoadPatternV7` 没有"使用类别"字段。最低侵入的约定是**把标签写进样式名**，
 * 生成器只读这个名字，不改文档、不依赖全局状态：
 *
 *  - 数值覆盖：`[ψq=0.4]`、`[ψc=0.7]`、`[ψge=0.5]`（也接受 `psiq` / `psic` / `psige`，
 *    多个字段用逗号分隔，例如 `活载 [ψc=0.7,ψq=0.4]`）；
 *  - 类别覆盖：`[类别=旅馆]`，按内置的 GB 50009 表 5.1.1 常见类别人工归类；
 *  - 不写标签时，按样式名中的类别词推断（如"旅馆""会议""密集走廊""看台""厨房"），
 *    推断不到就用缺省值（活载 ψc=0.7、ψq=0.6）；
 *  - 非法值（非数、负数、>1）不静默采用：记一条 `notes` 并沿用默认/已推断值。
 *
 * 限制要说清：类别来自**样式名**而不是文档字段，因此改样式名会改变推断；
 * 推断表只覆盖常见民用建筑楼面活荷载，不是完整的 GB 50009 表 5.1.1，
 * 工业厂房、屋顶活载、特殊设备荷载等请用显式标签覆盖。ψge 默认沿用 ψq，
 * 而 GB 50011 表 5.1.3 的"重力荷载组合值系数"与 ψq 不是同一套系数，
 * 精确设计时请用 `[ψge=...]` 覆盖或人工复核。
 *
 * ## 生成口径
 *
 * 设 D = 全部 `dead` 样式、V = 全部 `live`/`wind`/`snow` 样式：
 *
 *  - **基本组合（fundamental）**：每个 V 中的样式 Vₗ 各一条
 *    `1.3·D + 1.5·Vₗ + Σ_{V≠Vₗ} 1.5·ψc(V)·V`；
 *  - **标准组合（characteristic）**：按每个活载样式各主导一条
 *    `1.0·D + 1.0·活ₗ + Σ_{活≠活ₗ} ψc(活)·活 + Σ ψc(风)·风`；
 *    单活载且风为默认 0.6 时保持原来的名称 `标准组合：恒+活（+0.6 风）`，
 *    单活载且没有风时名称是 `标准组合：恒+活`；
 *    雪荷载本期仍不进入标准组合，会记 `notes`；
 *  - **准永久组合（quasi-permanent）**：`1.0·D + Σ ψq(V)·V`，至少一个活载样式；
 *    缺省只计活载，风/雪只有显式给出 `[ψq=...]` 时才计入；
 *  - **抗震基本组合（fundamental，seismic）**：
 *    `1.3·(D + Σ ψge(活)·活) + 1.4·V_E`；
 *    `V_E` 可以是 `response-spectrum` 工况（反应谱），也可以是对应 `seismic`
 *    样式的线性静力工况（等效地震力）。反应谱结果的方向正负包络由结果层对
 *    含 RSA 的 `linear-add` 组合取 `S−R / S+R`（ADR-0075），所以只生成一条；
 *    静力等效地震力则分别生成 +1.4 与 −1.4 两条。
 *
 * ## 工况从哪来
 *
 * 组合引用的是**工况名**（v9 `factors` 的 key），不是工况 id、也不是样式。
 * 所以生成前先找"只引用这个样式、系数为 1"的工况（`findSinglePatternCase`）。
 * 找不到就记 notes 并跳过引用它的组合——猜一个"引用多个样式、其中一个是 1"的
 * 工况会把别的荷载一起带进组合，改一个样式就在用户不知情时改变组合内容。
 * 反应谱工况不需要样式配对，直接按工况名引用。
 *
 * ## 不做什么（本期）
 *
 *  - **不做方向组合系数**：若把 X/Y 方向拆成多条反应谱工况，生成器不会自动
 *    施加 0.85 / 0.3 等 GB 50011 方向组合系数；请把方向写进同一工况的
 *    `directions`，或人工后处理；
 *  - **不做时程抗震组合**：带地面运动的 `time-history` 工况不能参与 `linear-add`
 *    （时程/非线性结果叠加在物理上无效），会记 `notes` 而不是静默跳过；
 *  - **不做包络**：包络属于结果层（ADR-0020 §九），生成器只产出文档层组合；
 *  - **不做偶然组合**：偶然荷载与 `accidental` 系数本期没有可确定的取值。
 *
 * 许可证：本文件只写常用系数与组合口径，不抄规范表格正文（ADR-0004）。
 */

import { Service } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'
import { findSinglePatternCase } from '@building-in-one/bio-struct-analysis'
import type {
  CombinationGeneration,
  CombinationGeneratorSpec,
  DocumentLoadCase,
  DocumentLoadCombination,
  LoadCaseKind,
  LoadPatternV7,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
// 空类型导入：`ctx.structCombinationGenerators` 的类型由 workbench 的
// `declare module 'cordis'` 提供。`import type` 在运行时被擦除，所以本插件
// **不**在运行时依赖 workbench——装配时槽位由装配根创建，本插件只 inject 名字。
import type {} from '@building-in-one/bio-plugin-struct-workbench'

/** 生成器 id（调用方 `generateCombinations('gb50068-auto')`）。 */
export const GB50068_AUTO_GENERATOR_ID = 'gb50068-auto'

/** 可变荷载种类（参与非抗震组合的三类）。 */
const VARIABLE_KINDS = ['live', 'wind', 'snow'] as const
type VariableKind = (typeof VARIABLE_KINDS)[number]

/** 非抗震基本组合的分项系数。 */
const PERMANENT_FACTOR = 1.3
const VARIABLE_FACTOR = 1.5

/** 抗震基本组合的分项系数（GB 50011-2010 2024 年版表 5.4.1，不是旧 1.2/1.3）。 */
const SEISMIC_PERMANENT_FACTOR = 1.3
const SEISMIC_ACTION_FACTOR = 1.4

/** 缺省 ψc（组合值系数）。 */
const DEFAULT_PSI_C: Readonly<Record<VariableKind, number>> = {
  live: 0.7,
  wind: 0.6,
  snow: 0.7,
}

/** 缺省 ψq（准永久值系数）；活载无类别信息时偏保守地取住宅/办公常用值 0.6。 */
const DEFAULT_LIVE_PSI_Q = 0.6

/**
 * 内置的 GB 50009-2012 表 5.1.1 常见楼面活荷载类别。
 *
 * 顺序就是匹配优先级：更具体/更危险的人员密集类别必须排在通用的"住宅/办公"
 * 之前，否则"密集走廊"会被"走廊"或"办公"先截走。只收常见民用建筑类别，
 * 不追求覆盖整张表——覆盖不到的类别应显式写 `[ψq=...]`，而不是猜。
 */
interface LivePreset {
  readonly key: string
  readonly label: string
  readonly keywords: readonly string[]
  readonly psiC: number
  readonly psiQ: number
}

const LIVE_PRESETS: readonly LivePreset[] = [
  {
    key: 'dense',
    label: '人员密集（看台/密集走廊/剧场等）',
    keywords: ['看台', '密集走廊', '教学楼', '消防疏散', '运动场', '舞厅', '礼堂', '剧场', '影院'],
    psiC: 0.7,
    psiQ: 0.3,
  },
  {
    key: 'kitchen',
    label: '厨房（餐厅）',
    keywords: ['厨房'],
    psiC: 0.7,
    psiQ: 0.7,
  },
  {
    key: 'storage',
    label: '书库/档案库/贮藏室/机房',
    keywords: ['密集柜书库', '书库', '档案库', '贮藏室', '通风机房', '电梯机房'],
    psiC: 0.9,
    psiQ: 0.8,
  },
  {
    key: 'residential',
    label: '住宅/宿舍/旅馆/办公楼/病房',
    keywords: ['住宅', '宿舍', '旅馆', '办公楼', '办公', '医院病房', '病房', '托儿所', '幼儿园'],
    psiC: 0.7,
    psiQ: 0.4,
  },
  {
    key: 'meeting',
    label: '会议/教室/餐厅/门诊',
    keywords: ['会议室', '会议', '教室', '实验室', '试验室', '阅览室', '食堂', '餐厅', '医院门诊室', '门诊'],
    psiC: 0.7,
    psiQ: 0.5,
  },
  {
    key: 'public',
    label: '商店/展览/车站/机场大厅',
    keywords: ['商店', '展览厅', '展览', '车站', '港口', '机场', '候车', '候机', '大厅'],
    psiC: 0.7,
    psiQ: 0.5,
  },
  {
    key: 'gym',
    label: '健身房/演出舞台',
    keywords: ['健身房', '舞台', '演出'],
    psiC: 0.7,
    psiQ: 0.5,
  },
  {
    key: 'wet',
    label: '浴室/卫生间/盥洗室',
    keywords: ['浴室', '卫生间', '盥洗室', '盥洗'],
    psiC: 0.7,
    psiQ: 0.5,
  },
  {
    key: 'balcony',
    label: '阳台',
    keywords: ['阳台'],
    psiC: 0.7,
    psiQ: 0.5,
  },
]

/** 一个可变样式最终采用的 ψ 值；`undefined` 表示本期不采用该系数。 */
interface PatternPsi {
  readonly psiC: number
  readonly psiQ: number | undefined
  readonly psiGe: number | undefined
}

/** 样式名标签解析出来的覆盖（只含合法项）。 */
interface ParsedPsiOverrides {
  readonly psiC?: number
  readonly psiQ?: number
  readonly psiGe?: number
  readonly category?: LivePreset
}

/**
 * 写进每次 `notes` 的系数声明。
 *
 * 用户看到组合时最该知道的不是"生成了几条"，而是"用了哪组系数、它是不是规范表、
 * 怎么覆盖"。这句话必须随结果走，而不是只躺在源码注释里。
 */
const COEFFICIENT_NOTE =
  '系数取值（默认值，**不是规范表**）：γG=1.3、γQ=1.5、' +
  'γG(GE)=1.3、γEh=1.4（GB 50011-2010 2024 年版表 5.4.1；旧版 1.2/1.3 不再采用）、' +
  'ψc(活)=0.7、ψc(风)=0.6、ψc(雪)=0.7、ψq(活)=0.6（缺省）；' +
  '可按样式名里的 [ψq=0.4]/[ψc=0.7]/[ψge=0.5] 或 [类别=旅馆] 覆盖，' +
  '按工程类别/地区取精确值时请复核或使用规范插件。'

/** 可变荷载种类守卫。 */
function isVariableKind(kind: LoadCaseKind): kind is VariableKind {
  return (VARIABLE_KINDS as readonly string[]).includes(kind)
}

/** 把系数按 1e-10 舍入，避免 1.5×0.7 这类 IEEE-754 尾差写进文档。 */
function roundCoefficient(value: number): number {
  return Math.round(value * 1e10) / 1e10
}

/** 系数的精确乘积（乘法后再舍入；不直接把未舍入的乘积写进 factors）。 */
function coefficientProduct(...values: readonly number[]): number {
  let result = 1
  for (const value of values) result *= value
  return roundCoefficient(result)
}

/** 系数在组合名里的可读形式。 */
function formatCoefficient(value: number): string {
  return String(roundCoefficient(value))
}

/** 样式名里的标签键归一化。 */
function normalizePsiKey(key: string): 'psiC' | 'psiQ' | 'psiGe' | 'category' | undefined {
  const cleaned = key
    .trim()
    .toLowerCase()
    .replace(/[\s_]/g, '')
    .replace(/ψ/g, 'psi')
  switch (cleaned) {
    case 'psic':
    case 'c':
      return 'psiC'
    case 'psiq':
    case 'q':
      return 'psiQ'
    case 'psige':
    case 'ge':
      return 'psiGe'
    case 'category':
    case '类别':
      return 'category'
    default:
      return undefined
  }
}

/** 按类别词/类别标签匹配内置预设；匹配不到返回 undefined，由缺省值兜底。 */
function matchLivePreset(text: string): LivePreset | undefined {
  const normalized = text.trim()
  if (normalized.length === 0) return undefined
  for (const preset of LIVE_PRESETS) {
    if (preset.key === normalized || preset.label === normalized) return preset
    if (preset.keywords.some((keyword) => normalized.includes(keyword))) return preset
  }
  return undefined
}

/**
 * 解析样式名中的 ψ 标签。
 *
 * 只识别方括号里的 `key=value`；其它方括号内容（如 `[LL-1]`）原样忽略，
 * 避免把普通命名当成配置。非法覆盖记 notes，绝不静默采用坏值。
 */
function parsePsiOverrides(name: string, notes: string[]): ParsedPsiOverrides {
  const overrides: {
    psiC?: number
    psiQ?: number
    psiGe?: number
    category?: LivePreset
  } = {}

  for (const tag of name.matchAll(/[\[［]([^\]］]+)[\]］]/g)) {
    const content = tag[1]
    if (content === undefined) continue
    for (const piece of content.split(/[,，;；]+/)) {
      const text = piece.trim()
      if (text.length === 0 || !text.includes('=')) continue
      const equals = text.indexOf('=')
      const rawKey = text.slice(0, equals).trim()
      const rawValue = text.slice(equals + 1).trim()
      const key = normalizePsiKey(rawKey)
      if (key === undefined) continue

      if (key === 'category') {
        const preset = matchLivePreset(rawValue)
        if (preset === undefined) {
          notes.push(
            `样式 ${name} 的类别标记「${text}」未匹配内置活载类别，已忽略该标记；` +
              `可用类别包括 ${LIVE_PRESETS.map((item) => item.label).join('、')}，` +
              '也可以直接用 [ψq=...] 显式给值。',
          )
          continue
        }
        overrides.category = preset
        continue
      }

      const value = rawValue.length === 0 ? Number.NaN : Number(rawValue)
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        notes.push(
          `样式 ${name} 的系数覆盖「${text}」必须是 0–1 的有限数，已忽略该覆盖并沿用默认值；` +
            '请改成如 [ψq=0.4] 的形式。',
        )
        continue
      }
      overrides[key] = roundCoefficient(value)
    }
  }

  return overrides
}

/**
 * 计算一个可变样式的 ψc / ψq / ψge。
 *
 * 优先级：缺省值 → 样式名中的类别词 → `[类别=...]` → 数值标签。
 * 这样显式数值永远压过推断，用户不必为了改一个数字再猜类别名。
 */
function effectivePsi(
  pattern: LoadPatternV7,
  kind: VariableKind,
  notes: string[],
): PatternPsi {
  const overrides = parsePsiOverrides(pattern.name, notes)
  let psiC = DEFAULT_PSI_C[kind]
  let psiQ: number | undefined = kind === 'live' ? DEFAULT_LIVE_PSI_Q : undefined
  let psiGe: number | undefined = psiQ

  if (kind === 'live') {
    // 去标签后再按名称推断类别，避免 [类别=...] 里的词被优先匹配到别的类别。
    const plainName = pattern.name.replace(/[\[［][^\]］]*[\]］]/g, '')
    const inferred = matchLivePreset(plainName)
    if (inferred !== undefined) {
      psiC = inferred.psiC
      psiQ = inferred.psiQ
      psiGe = inferred.psiQ
    }
    if (overrides.category !== undefined) {
      psiC = overrides.category.psiC
      psiQ = overrides.category.psiQ
      psiGe = overrides.category.psiQ
    }
  } else {
    if (overrides.category !== undefined) {
      notes.push(
        `样式 ${pattern.name} 是 ${kind} 样式，[类别=...] 只对活载样式生效，已忽略该标记。`,
      )
    }
    if (overrides.psiGe !== undefined) {
      notes.push(
        `样式 ${pattern.name} 是 ${kind} 样式，ψge 目前只用于活载的重力荷载代表值，已忽略该覆盖。`,
      )
    }
  }

  if (overrides.psiC !== undefined) psiC = overrides.psiC
  if (overrides.psiQ !== undefined) {
    psiQ = overrides.psiQ
    // ψge 的缺省值是 ψq；只在用户没有另外给 ψge 时跟随 ψq。
    if (kind === 'live' && overrides.psiGe === undefined) psiGe = overrides.psiQ
  }
  if (kind === 'live' && overrides.psiGe !== undefined) psiGe = overrides.psiGe

  return { psiC, psiQ, psiGe }
}

/** 组合名（带主导样式名，便于用户核对"哪条是哪条"）。 */
function fundamentalName(leading: LoadPatternV7): string {
  return `基本组合：${leading.name} 主导`
}

/**
 * 标准组合名。
 *
 * 单活载 + 默认 0.6 风时沿用旧名字，避免既有结果/报告措辞大范围变化；
 * 多活载时把主导活载写进名字，否则两条组合同名会互相覆盖。
 */
function characteristicName(
  leading: LoadPatternV7,
  liveCount: number,
  windPatterns: readonly LoadPatternV7[],
  psiByPattern: ReadonlyMap<number, PatternPsi>,
): string {
  if (liveCount > 1) return `标准组合：${leading.name} 主导`
  const winds = windPatterns
    .map((pattern) => psiByPattern.get(pattern.id)?.psiC)
    .filter((value): value is number => value !== undefined && value !== 0)
  if (winds.length === 0) return '标准组合：恒+活'
  const first = winds[0]
  if (first !== undefined && winds.every((value) => value === first)) {
    return `标准组合：恒+活（+${formatCoefficient(first)} 风）`
  }
  return `标准组合：${leading.name} 主导`
}

/** 恒载/可变/地震荷载的分组结果。 */
interface PatternGroups {
  readonly dead: readonly LoadPatternV7[]
  readonly variables: readonly (LoadPatternV7 & { readonly kind: VariableKind })[]
  readonly seismic: readonly LoadPatternV7[]
}

/**
 * 按种类分组；**不认识的种类不丢声音**：记一条 notes 说明它不参与本期组合。
 *
 * 地震样式单独成组：它只进入抗震基本组合，不混进非抗震组合（否则普通组合会
 * 悄悄带上地震作用，γG/γQ 口径也被污染）。
 *
 * 运行时 `doc.patterns` 可能来自手改 JSON（不是数组）——生成器不能因此抛异常
 * （契约要求纯函数、不抛业务异常），按空表处理即可。
 */
function groupPatterns(
  patterns: readonly LoadPatternV7[],
  notes: string[],
): PatternGroups {
  const dead: LoadPatternV7[] = []
  const variables: (LoadPatternV7 & { readonly kind: VariableKind })[] = []
  const seismic: LoadPatternV7[] = []
  const ignored: LoadPatternV7[] = []

  for (const pattern of patterns) {
    if (pattern.kind === 'dead') {
      dead.push(pattern)
    } else if (isVariableKind(pattern.kind)) {
      // 断言说明：`isVariableKind` 是类型守卫，运行时已确认 kind 属于三类之一；
      // 这里把"已确认的事实"还给 TypeScript，避免在调用处反复断言 `kind as VariableKind`。
      variables.push(pattern as LoadPatternV7 & { readonly kind: VariableKind })
    } else if (pattern.kind === 'seismic') {
      seismic.push(pattern)
    } else {
      ignored.push(pattern)
    }
  }

  if (ignored.length > 0) {
    notes.push(
      '本期只处理恒载 / 活载 / 风载 / 雪载 / 地震样式；以下样式不参与自动组合：' +
        ignored
          .map((pattern) => `${pattern.name}（${String(pattern.kind)}，id ${pattern.id}）`)
          .join('、') +
        '。',
    )
  }
  if (seismic.length > 0) {
    notes.push(
      '地震样式 ' +
        seismic.map((pattern) => `${pattern.name}（id ${pattern.id}）`).join('、') +
        ' 只进入抗震基本组合（γG(GE)=1.3 + γEh=1.4），不进入非抗震基本组合、标准组合与准永久组合。',
    )
  }
  return { dead, variables, seismic }
}

/**
 * 一条组合的构造器：把缺失的样式收集起来，**任何缺失都不生成半条组合**。
 *
 * 生成器不抛异常，所以"缺工况"必须表现为"这条组合没有生成 + 一条可读 notes"，
 * 而不是一条引用了 `undefined` 的分项（那会让 `validateCombinationGeneration`
 * 在调用方边界上失败，错误却指向生成器内部）。
 */
class CombinationBuilder {
  readonly #factors: Record<string, number> = {}
  readonly #missing: LoadPatternV7[] = []
  readonly #caseOf: ReadonlyMap<number, string>

  constructor(caseOf: ReadonlyMap<number, string>) {
    this.#caseOf = caseOf
  }

  /** 加入一个样式的分项；没有对应工况时记下来，不写分项。 */
  add(pattern: LoadPatternV7, factor: number): this {
    // 系数 0 表示"不参与"：不能写成 0 分项（契约拒绝零系数），
    // 也不该因为这种样式缺工况而把整条组合判成不完整。
    if (factor === 0) return this
    const caseName = this.#caseOf.get(pattern.id)
    if (caseName === undefined) {
      this.#missing.push(pattern)
      return this
    }
    return this.addCase(caseName, factor)
  }

  /** 直接按工况名加一个分项（反应谱工况没有对应样式）。 */
  addCase(caseName: string, factor: number): this {
    if (factor === 0) return this
    // 同一工况被两个样式映射到时系数相加：v9 的组合是"工况名 → 系数"，
    // 重复键会互相覆盖，所以必须先合并。
    this.#factors[caseName] = (this.#factors[caseName] ?? 0) + factor
    return this
  }

  /** 缺失的样式（调用方据此写 notes 并跳过整条组合）。 */
  get missing(): readonly LoadPatternV7[] {
    return this.#missing
  }

  /** 构造分项；没有缺失时才有意义。 */
  get factors(): Readonly<Record<string, number>> {
    return this.#factors
  }
}

/** 缺失样式的可读清单。 */
function describeMissing(missing: readonly LoadPatternV7[]): string {
  return missing.map((pattern) => `${pattern.name}（id ${pattern.id}）`).join('、')
}

/**
 * 抗震基本组合的重力荷载代表值：`1.3·(D + Σ ψge(活)·活)`。
 *
 * 只计恒载与活载：风不是重力荷载，雪的重力组合值系数本期没有可靠输入；
 * 这里只把能解释的部分写进组合，并在 notes 里说明口径与限制。
 */
function addGravityRepresentative(
  builder: CombinationBuilder,
  dead: readonly LoadPatternV7[],
  variables: readonly (LoadPatternV7 & { readonly kind: VariableKind })[],
  psiByPattern: ReadonlyMap<number, PatternPsi>,
): void {
  for (const pattern of dead) builder.add(pattern, SEISMIC_PERMANENT_FACTOR)
  for (const pattern of variables) {
    if (pattern.kind !== 'live') continue
    const psiGe = psiByPattern.get(pattern.id)?.psiGe
    if (psiGe === undefined) continue
    builder.add(pattern, coefficientProduct(SEISMIC_PERMANENT_FACTOR, psiGe))
  }
}

/**
 * 生成全部组合；纯函数，返回结果而不写文档。
 *
 * 顺序稳定：非抗震基本组合按**文档里可变样式的顺序**逐条，然后标准组合、
 * 准永久组合，最后抗震基本组合。同样输入给同样顺序，生成结果才能 diff。
 */
function generate(doc: ProjectDocumentV8): CombinationGeneration {
  const notes: string[] = [COEFFICIENT_NOTE]
  const problems: string[] = []

  const patterns: readonly LoadPatternV7[] = Array.isArray(doc.patterns) ? doc.patterns : []
  const loadCases: readonly DocumentLoadCase[] = Array.isArray(doc.loadCases)
    ? doc.loadCases
    : []
  const { dead, variables, seismic } = groupPatterns(patterns, notes)

  // 反应谱与本生成器支持的抗震样式都从工况里识别；含地面运动的时程工况
  // 不支持参与 linear-add，但必须留下说明，不能看起来像"文档里没有地震"。
  const rsaCaseNames: string[] = []
  const timeHistorySeismicNames: string[] = []
  for (const loadCase of loadCases) {
    if (loadCase === null || loadCase === undefined || typeof loadCase !== 'object') continue
    if (loadCase.type === 'response-spectrum') {
      if (typeof loadCase.name === 'string' && loadCase.name.trim().length > 0) {
        rsaCaseNames.push(loadCase.name)
      } else {
        notes.push('存在没有名称的反应谱工况，无法在组合中引用它，已跳过该工况。')
      }
      continue
    }
    if (loadCase.type === 'time-history') {
      const spec = loadCase.spec
      if (
        spec !== null &&
        typeof spec === 'object' &&
        (spec.groundMotion !== undefined || spec.groundMotionFunction !== undefined)
      ) {
        if (typeof loadCase.name === 'string' && loadCase.name.trim().length > 0) {
          timeHistorySeismicNames.push(loadCase.name)
        }
      }
    }
  }
  for (const caseName of timeHistorySeismicNames) {
    notes.push(
      `时程工况「${caseName}」含地面运动（地震作用）：当前抗震基本组合只支持反应谱工况与 seismic 荷载样式；` +
        '时程结果不能参与 linear-add（时程/非线性叠加在物理上无效），未为它生成抗震组合。' +
        '请改用反应谱工况，或人工后处理时程结果。',
    )
  }

  const hasSeismicIntent =
    rsaCaseNames.length > 0 || seismic.length > 0 || timeHistorySeismicNames.length > 0

  if (dead.length === 0) {
    problems.push(
      '没有任何恒载样式（kind === "dead"）：自动组合至少需要一组恒载，' +
        '否则生成的每条组合都缺少永久作用。请先建一组恒载样式（通常带自重系数 1）。',
    )
  }
  if (variables.length === 0 && !hasSeismicIntent) {
    problems.push(
      '没有可变荷载样式（活载 / 风载 / 雪载），也没有可用于抗震基本组合的反应谱工况或 seismic 样式：' +
        '只有恒载无法生成承载能力 / 正常使用 / 抗震组合。' +
        '请先建活载、风载、雪载或地震作用。',
    )
  }
  if (problems.length > 0) {
    return { combinations: [], notes, problems }
  }

  if (variables.length === 0 && hasSeismicIntent) {
    notes.push(
      '没有活载 / 风载 / 雪载样式：未生成非抗震基本组合、标准组合与准永久组合；' +
        '本次只尝试生成抗震基本组合。',
    )
  }

  // ── 每种样式找"只引用它、系数为 1"的工况 ────────────────────────
  const caseOf = new Map<number, string>()
  for (const pattern of [...dead, ...variables]) {
    const caseName = findSinglePatternCase(loadCases, pattern.name)
    if (caseName === undefined) {
      notes.push(
        `没有与样式 ${pattern.name}（id ${pattern.id}）一一对应的工况（只引用它、且系数为 1），` +
          '无法生成引用它的组合。请为该样式单独建一个系数 1 的工况。',
      )
    } else {
      caseOf.set(pattern.id, caseName)
    }
  }
  for (const pattern of seismic) {
    const caseName = findSinglePatternCase(loadCases, pattern.name)
    if (caseName === undefined) {
      notes.push(
        `没有与地震样式 ${pattern.name}（id ${pattern.id}）一一对应的工况（只引用它、且系数为 1），` +
          '无法生成引用它的抗震基本组合。请为该样式单独建一个系数 1 的线性静力工况。',
      )
    } else {
      caseOf.set(pattern.id, caseName)
    }
  }

  // ── 每个可变样式计算 ψ（类别推断 + 显式覆盖）────────────────────
  const psiByPattern = new Map<number, PatternPsi>()
  for (const pattern of variables) {
    psiByPattern.set(pattern.id, effectivePsi(pattern, pattern.kind, notes))
  }

  const combinations: DocumentLoadCombination[] = []
  /** 已用过的组合名：样式重名时生成器自己也要挡住，不能把责任全推给调用方。 */
  const usedNames = new Set<string>()
  const push = (combination: DocumentLoadCombination): void => {
    if (usedNames.has(combination.name)) {
      notes.push(
        `跳过多生成的一条同名组合「${combination.name}」：` +
          '样式名重复会让组合重名，而结果按组合名索引会互相覆盖。请把样式改成不同的名字。',
      )
      return
    }
    usedNames.add(combination.name)
    combinations.push(combination)
  }

  // ── 1. 基本组合：每个可变样式各主导一条 ─────────────────────────
  for (const leading of variables) {
    const builder = new CombinationBuilder(caseOf)
    for (const pattern of dead) builder.add(pattern, PERMANENT_FACTOR)
    builder.add(leading, VARIABLE_FACTOR)
    for (const other of variables) {
      if (other.id === leading.id) continue
      const psi = psiByPattern.get(other.id)
      if (psi === undefined) continue
      builder.add(other, coefficientProduct(VARIABLE_FACTOR, psi.psiC))
    }

    if (builder.missing.length > 0) {
      notes.push(
        `跳过基本组合「${fundamentalName(leading)}」：它引用的样式 ` +
          `${describeMissing(builder.missing)} 没有单样式工况，缺任何一项都会让组合不完整。`,
      )
      continue
    }
    push({
      name: fundamentalName(leading),
      kind: 'linear-add',
      // 规范类别：生成器知道这条属于哪种组合——不写的话文档层只会给 warning，
      // 出计算书时无法声明依据（P3 新增字段）。
      category: 'fundamental',
      factors: builder.factors,
    })
  }

  // ── 2. 标准组合：每个活载样式各主导一条 ────────────────────────
  const livePatterns = variables.filter((pattern) => pattern.kind === 'live')
  const windPatterns = variables.filter((pattern) => pattern.kind === 'wind')
  const snowPatterns = variables.filter((pattern) => pattern.kind === 'snow')
  if (livePatterns.length === 0) {
    notes.push(
      '没有活载样式，未生成标准组合（本期标准组合口径为 1.0 恒 + 1.0 主导活载 + ' +
        '伴随活载/风 ψc，主导可变荷载必须是活载）。',
    )
  } else {
    for (const leading of livePatterns) {
      const builder = new CombinationBuilder(caseOf)
      for (const pattern of dead) builder.add(pattern, 1)
      builder.add(leading, 1)
      for (const other of livePatterns) {
        if (other.id === leading.id) continue
        const psi = psiByPattern.get(other.id)
        if (psi === undefined) continue
        builder.add(other, psi.psiC)
      }
      for (const wind of windPatterns) {
        const psi = psiByPattern.get(wind.id)
        if (psi === undefined) continue
        builder.add(wind, psi.psiC)
      }

      if (builder.missing.length > 0) {
        notes.push(
          `跳过标准组合「${characteristicName(leading, livePatterns.length, windPatterns, psiByPattern)}」：` +
            `它引用的样式 ${describeMissing(builder.missing)} 没有单样式工况。`,
        )
        continue
      }
      push({
        name: characteristicName(leading, livePatterns.length, windPatterns, psiByPattern),
        kind: 'linear-add',
        category: 'characteristic',
        factors: builder.factors,
      })
    }

    if (snowPatterns.length > 0) {
      notes.push(
        '标准组合本期口径为 1.0 恒 + 1.0 主导活载 + 伴随活载/风 ψc，**未纳入雪载**：' +
          `雪样式 ${snowPatterns.map((p) => p.name).join('、')} 需要按规范全量组合时请用后续版本。`,
      )
    }
  }

  // ── 3. 准永久组合：1.0 恒 + Σ ψq·V ────────────────────────────
  if (livePatterns.length === 0) {
    notes.push(
      '没有活载样式，未生成准永久组合（本期准永久组合口径为 1.0 恒 + ψq·活，' +
        '且活载 ψq 缺省为 0.6，可用样式名类别或 [ψq=...] 覆盖）。',
    )
  } else {
    const builder = new CombinationBuilder(caseOf)
    for (const pattern of dead) builder.add(pattern, 1)
    for (const variable of variables) {
      const psiQ = psiByPattern.get(variable.id)?.psiQ
      if (psiQ === undefined) continue
      builder.add(variable, psiQ)
    }

    if (builder.missing.length > 0) {
      notes.push(
        `跳过准永久组合：它引用的样式 ${describeMissing(builder.missing)} 没有单样式工况。`,
      )
    } else {
      push({
        name: '准永久组合：恒+活',
        kind: 'linear-add',
        category: 'quasi-permanent',
        factors: builder.factors,
      })
    }

    const omitted = variables.filter(
      (pattern) => pattern.kind !== 'live' && psiByPattern.get(pattern.id)?.psiQ === undefined,
    )
    if (omitted.length > 0) {
      notes.push(
        '准永久组合只含恒载与活载（以及显式用 [ψq=...] 指定了准永久系数的风/雪样式）：' +
          `${omitted.map((pattern) => pattern.name).join('、')} 的 ψq 按地区/重现期取值，` +
          '未给覆盖时不编（风的 ψq 通常取 0，雪的 ψq 需按雪压分区）。',
      )
    }
  }

  // ── 4. 抗震基本组合：γG(GE)=1.3 + γEh=1.4 ─────────────────────
  if (rsaCaseNames.length > 0 || seismic.length > 0) {
    notes.push(
      '抗震基本组合的重力荷载代表值 GE 按 恒载 + Σ ψge·活载 取（ψge 缺省沿用 ψq，可用 [ψge=...] 覆盖）；' +
        '风、雪不计入 GE。GB 50011 表 5.1.3 的重力荷载组合值系数与 ψq 不是同一套系数，' +
        '精确设计时请复核或用 [ψge=...] 显式给值。',
    )
  }
  if (rsaCaseNames.length > 0) {
    notes.push(
      '抗震基本组合（反应谱）：反应谱工况按 γEh=1.4 参与 linear-add；结果层对含 RSA 的组合取 ' +
        'S−R / S+R 包络，因此不再另建负方向组合。若把 X/Y 方向拆成多条反应谱工况，' +
        '本生成器不会自动施加 0.85/0.3 等方向组合系数，请合并到同一工况的 directions 或人工后处理。',
    )
  }
  if (seismic.length > 0) {
    notes.push(
      '抗震基本组合（地震样式）：地震样式是等效静力地震力，已分别生成 +1.4 与 −1.4 两条线性组合；' +
        '若样式本身已含方向，可只保留需要的方向。',
    )
  }

  for (const caseName of rsaCaseNames) {
    const builder = new CombinationBuilder(caseOf)
    addGravityRepresentative(builder, dead, variables, psiByPattern)
    builder.addCase(caseName, SEISMIC_ACTION_FACTOR)
    if (builder.missing.length > 0) {
      notes.push(
        `跳过抗震基本组合「抗震基本组合：${caseName}（反应谱）」：它引用的重力荷载样式 ` +
          `${describeMissing(builder.missing)} 没有单样式工况，缺任何一项都会让组合不完整。`,
      )
      continue
    }
    push({
      name: `抗震基本组合：${caseName}（反应谱）`,
      kind: 'linear-add',
      category: 'fundamental',
      factors: builder.factors,
    })
  }

  for (const pattern of seismic) {
    const caseName = caseOf.get(pattern.id)
    if (caseName === undefined) continue

    const positive = new CombinationBuilder(caseOf)
    addGravityRepresentative(positive, dead, variables, psiByPattern)
    positive.addCase(caseName, SEISMIC_ACTION_FACTOR)
    if (positive.missing.length > 0) {
      notes.push(
        `跳过抗震基本组合「抗震基本组合：${pattern.name} 正向/反向」：它引用的重力荷载样式 ` +
          `${describeMissing(positive.missing)} 没有单样式工况，缺任何一项都会让组合不完整。`,
      )
      continue
    }

    const negative = new CombinationBuilder(caseOf)
    addGravityRepresentative(negative, dead, variables, psiByPattern)
    negative.addCase(caseName, -SEISMIC_ACTION_FACTOR)

    push({
      name: `抗震基本组合：${pattern.name} 正向`,
      kind: 'linear-add',
      category: 'fundamental',
      factors: positive.factors,
    })
    push({
      name: `抗震基本组合：${pattern.name} 反向`,
      kind: 'linear-add',
      category: 'fundamental',
      factors: negative.factors,
    })
  }

  if (combinations.length === 0) {
    notes.push(
      '本次没有生成任何组合：上面的 notes 已列出每条组合被跳过的原因' +
        '（通常是缺"每种样式一条、系数 1"的工况）。',
    )
  }

  return { combinations, notes, problems }
}

/**
 * `gb50068-auto` 生成器（规范插件登记进 `ctx.structCombinationGenerators`）。
 *
 * 导出常量而不是在构造函数里内联：让"这个插件提供哪个生成器"成为可 `import`
 * 的事实（测试、profile 清单与文档引用同一份）。
 */
export const GB50068_AUTO_GENERATOR: CombinationGeneratorSpec = {
  id: GB50068_AUTO_GENERATOR_ID,
  label: 'GB 50068 自动组合',
  code: 'GB 50068-2018 / GB 50011-2010（2024 年版）',
  codeVersion: '2018 / 2024',
  generate,
}

/**
 * 中国规范自动组合插件。
 *
 * 与 `NormCnPlugin`（验算）分开成两个插件、而不是塞进同一个：
 *
 *  - `NormCnPlugin` 的既有无障碍契约是"只 inject `structChecks`"（有测试锁定），
 *    组合生成是另一个槽位；改它的注入列表会让只装验算的 profile 也要有生成器表；
 *  - 两者都可以单独装载：只要验算不要自动组合，或反过来。
 *
 * 服务槽位名 `normCnCombinations` 只是"插件实例的占位"，**没有**在 `Context` 上
 * 声明类型：本插件不承诺服务面，唯一真相是 `ctx.structCombinationGenerators` 里
 * 那个生成器（与 `NormCnPlugin` / `LibraryCnPlugin` 同一写法）。
 *
 * 注销必须真的发生：热改配置/重载会重建插件实例，旧实例不注销登记就会撞
 * "组合生成器已登记"，表现为"改完配置插件起不来"，而根因在两轮之前。
 */
export class NormCnCombinationPlugin extends Service {
  static inject = ['structCombinationGenerators']

  constructor(ctx: Context) {
    super(ctx, 'normCnCombinations')

    const registered = ctx.structCombinationGenerators.register(GB50068_AUTO_GENERATOR)
    ctx.effect(() => () => registered())
  }
}

export default NormCnCombinationPlugin
