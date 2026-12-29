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
 * | ψc(温度) | 默认 0.6 | 温度作为伴随可变荷载 / 标准组合里的温度 | GB 50009-2012 第 9.1.3 条 |
 * | ψq(活) | 默认 0.6，可按类别覆盖 | 准永久组合里的活载 | GB 50009-2012 表 5.1.1 |
 * | ψq(温度) | 默认 0.4 | 准永久组合里的温度 | GB 50009-2012 第 9.1.3 条 |
 * | ψge(活/雪) | 楼面 0.5、书库/档案库 0.8、按实际 1.0、屋面 0、雪 0.5 | 抗震基本组合重力荷载代表值 | GB 50011-2010（2024 年版）表 5.1.3，**独立于 ψq** |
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
 *  - 不写标签时，按样式名中的类别词推断（如"旅馆""会议""密集走廊""看台""厨房（餐厅）"），
 *    推断不到就用缺省值（活载 ψc=0.7、ψq=0.6）；推断/回退采用的 ψ 会逐样式写进
 *    `notes`，歧义名称（裸"走廊""楼梯""屋面活载""厨房"）不会强行猜子类；
 *  - 非法值（非数、负数、>1）不静默采用：记一条 `notes` 并沿用默认/已推断值。
 *
 * 限制要说清：类别来自**样式名**而不是文档字段，因此改样式名会改变推断；
 * 推断表只覆盖常见民用建筑楼面活荷载，不是完整的 GB 50009 表 5.1.1，
 * 工业厂房、特殊设备荷载等请用显式标签覆盖。ψge **不沿用 ψq**：它按
 * GB 50011 表 5.1.3 独立归类；归类不了时跳过整条抗震组合并写 `notes`，
 * 需要时用 `[ψge=...]` 显式覆盖。
 *
 * ## 生成口径
 *
 * 设 D = 全部 `dead` 样式、V = 全部 `live`/`wind`/`snow`/`temperature` 样式：
 *
 *  - **基本组合（fundamental）**：每个 V 中的样式 Vₗ 各一条
 *    `1.3·D + 1.5·Vₗ + Σ_{V≠Vₗ} 1.5·ψc(V)·V`；
 *  - **标准组合（characteristic）**：按每个活载样式各主导一条
 *    `1.0·D + 1.0·活ₗ + Σ_{活≠活ₗ} ψc(活)·活 + Σ ψc(风)·风
 *    + Σ ψc(温度)·温度`；
 *    单活载且风为默认 0.6 时保持原来的名称 `标准组合：恒+活（+0.6 风）`，
 *    单活载且没有风时名称是 `标准组合：恒+活`；
 *    雪荷载本期仍不进入标准组合，会记 `notes`；
 *  - **准永久组合（quasi-permanent）**：`1.0·D + Σ ψq(V)·V`，至少一个活载样式；
 *    缺省计活载与温度（活 ψq=0.6、温度 ψq=0.4），风/雪只有显式给出
 *    `[ψq=...]` 时才计入；
 *  - **抗震基本组合（fundamental，seismic）**：
 *    `1.3·(D + Σ ψge·(楼面活/屋面活/雪)) + 1.4·V_E`；
 *    温度不是重力荷载，不进入 GE，也不进入抗震基本组合（与风相同）；
 *    `V_E` 可以是 `response-spectrum` 工况（反应谱），也可以是对应 `seismic`
 *    样式的线性静力工况（等效地震力）。反应谱结果的方向正负包络由结果层对
 *    含 RSA 的 `linear-add` 组合取 `S−R / S+R`（ADR-0075），所以只生成一条；
 *    静力等效地震力则分别生成 +1.4 与 −1.4 两条。任何一个活载/雪载的 ψge
 *    无法按表 5.1.3 归类时（且没有显式 `[ψge=...]`），全部抗震组合跳过并记录，
 *    不会用 ψq 顶替。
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
 *    施加 0.85 / 0.3 等 GB 50011 方向组合系数；B-09 起可在组合上显式写
 *    `responseSpectrumRule: 'srss-0.85'` / `'srss'` 表达方向组合（需要单方向
 *    RSA 工况），但本生成器不产出该字段，仍需人工补上或后处理；
 *  - **不做同类样式互斥**：多个风样式或多个温度样式都按独立可变作用参与组合；
 *    生成器不推断 WIND±X/Y 或 T+/T− 的互斥关系，需要互斥时请拆工况 / 样式或
 *    在生成后调整组合；
 *  - **不做时程抗震组合**：带地面运动的 `time-history` 工况不能参与 `linear-add`
 *    （时程/非线性结果叠加在物理上无效），会记 `notes` 而不是静默跳过；
 *  - **不做频遇组合 / ψf**：文档契约已提供 `frequent` 类别（B-09），但本生成器
 *    仍不产出频遇组合（ψf 的取值口径未在本生成器实现）；需要频遇组合时请显式
 *    建组合并标 `category: 'frequent'`；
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
  LoadPatternV7,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
// 空类型导入：`ctx.structCombinationGenerators` 的类型由 workbench 的
// `declare module 'cordis'` 提供。`import type` 在运行时被擦除，所以本插件
// **不**在运行时依赖 workbench——装配时槽位由装配根创建，本插件只 inject 名字。
import type {} from '@building-in-one/bio-plugin-struct-workbench'

/** 生成器 id（调用方 `generateCombinations('gb50068-auto')`）。 */
export const GB50068_AUTO_GENERATOR_ID = 'gb50068-auto'

/** 可变作用种类（参与非抗震组合的四类；温度不计入 GE）。 */
const VARIABLE_KINDS = ['live', 'wind', 'snow', 'temperature'] as const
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
  temperature: 0.6,
}

/** 缺省 ψq（准永久值系数）；活载无类别信息时偏保守地取住宅/办公常用值 0.6。 */
const DEFAULT_LIVE_PSI_Q = 0.6

/** 温度作用准永久值系数（GB 50009-2012 第 9.1.3 条）。 */
const DEFAULT_TEMPERATURE_PSI_Q = 0.4

/**
 * GB 50009-2012 表 5.1.1 的常见楼面/屋面活荷载类别，以及 GB 50011-2010
 * 表 5.1.3 的重力荷载代表值组合值系数（ψge）。
 *
 * ψq 与 ψge 是两套系数：前者用于准永久组合，后者用于抗震重力荷载代表值，
 * 不能互相回落。两者放在同一个类别上，是为了让 notes 能明确说出"采用了什么、
 * 依据哪张表"，而不是让用户看到一串无来源的数字。
 *
 * `psiQ: undefined` 表示名称本身不足以确定该子类（如裸"走廊""楼梯""屋面活载"），
 * 此时 ψq 走缺省并记 notes；`ge` 仍可确定时继续用于抗震组合（如走廊/屋面已能
 * 判断属于哪张表的哪一行）。`ge: undefined` 表示连重力荷载代表值也无法归类。
 */
interface LoadCategory {
  readonly key: string
  readonly label: string
  readonly psiC: number
  readonly psiQ: number | undefined
  readonly ge: number | undefined
}

const CATEGORY = {
  corridorDense: {
    key: 'corridor-dense',
    label: '人员密集走廊/门厅（教学楼等）',
    psiC: 0.7,
    psiQ: 0.3,
    ge: 0.5,
  },
  corridorOffice: {
    key: 'corridor-office',
    label: '办公楼/餐厅/门诊走廊、门厅',
    psiC: 0.7,
    psiQ: 0.5,
    ge: 0.5,
  },
  corridorResidential: {
    key: 'corridor-residential',
    label: '住宅/宿舍/旅馆/病房走廊、门厅',
    psiC: 0.7,
    psiQ: 0.4,
    ge: 0.5,
  },
  corridorUnknown: {
    key: 'corridor-unknown',
    label: '走廊/门厅（建筑类型未明）',
    psiC: 0.7,
    psiQ: undefined,
    ge: 0.5,
  },
  stairResidential: {
    key: 'stair-residential',
    label: '多层住宅楼梯',
    psiC: 0.7,
    psiQ: 0.4,
    ge: 0.5,
  },
  stairOther: {
    key: 'stair-other',
    label: '其他楼梯',
    psiC: 0.7,
    psiQ: 0.3,
    ge: 0.5,
  },
  stairUnknown: {
    key: 'stair-unknown',
    label: '楼梯（建筑类型未明）',
    psiC: 0.7,
    psiQ: undefined,
    ge: 0.5,
  },
  roofUnoccupied: {
    key: 'roof-unoccupied',
    label: '不上人屋面',
    psiC: 0.7,
    psiQ: 0,
    ge: 0,
  },
  roofOccupied: {
    key: 'roof-occupied',
    label: '上人屋面',
    psiC: 0.7,
    psiQ: 0.4,
    ge: 0,
  },
  roofGarden: {
    key: 'roof-garden',
    label: '屋顶花园',
    psiC: 0.7,
    psiQ: 0.5,
    ge: 0,
  },
  roofSports: {
    key: 'roof-sports',
    label: '屋顶运动场',
    psiC: 0.7,
    psiQ: 0.4,
    ge: 0,
  },
  roofUnknown: {
    key: 'roof-unknown',
    label: '屋面活荷载（具体类型未明）',
    psiC: 0.7,
    psiQ: undefined,
    ge: 0,
  },
  kitchenDining: {
    key: 'kitchen-dining',
    label: '厨房（餐厅）',
    psiC: 0.7,
    psiQ: 0.7,
    ge: 0.5,
  },
  kitchenOther: {
    key: 'kitchen-other',
    label: '厨房（其他）',
    psiC: 0.7,
    psiQ: 0.5,
    ge: 0.5,
  },
  kitchenUnknown: {
    key: 'kitchen-unknown',
    label: '厨房（餐厅/其他未明）',
    psiC: 0.7,
    psiQ: undefined,
    ge: 0.5,
  },
  archive: {
    key: 'archive',
    label: '书库/档案库',
    psiC: 0.9,
    psiQ: 0.8,
    ge: 0.8,
  },
  archiveAmbiguous: {
    key: 'archive-ambiguous',
    label: '档案室（一般资料档案室/档案库未明）',
    psiC: 0.7,
    psiQ: undefined,
    ge: undefined,
  },
  storageRoom: {
    key: 'storage-room',
    label: '贮藏室',
    psiC: 0.9,
    psiQ: 0.8,
    ge: 0.5,
  },
  machineRoom: {
    key: 'machine-room',
    label: '通风机房/电梯机房',
    psiC: 0.9,
    psiQ: 0.8,
    ge: 0.5,
  },
  dense: {
    key: 'dense',
    label: '看台/礼堂/剧场/影院/运动场/舞厅',
    psiC: 0.7,
    psiQ: 0.3,
    ge: 0.5,
  },
  public: {
    key: 'public',
    label: '商店/展览/车站/机场大厅',
    psiC: 0.7,
    psiQ: 0.5,
    ge: 0.5,
  },
  residential: {
    key: 'residential',
    label: '住宅/宿舍/旅馆/办公楼/病房',
    psiC: 0.7,
    psiQ: 0.4,
    ge: 0.5,
  },
  meeting: {
    key: 'meeting',
    label: '会议/教室/餐厅/一般资料档案室/门诊',
    psiC: 0.7,
    psiQ: 0.5,
    ge: 0.5,
  },
  gym: {
    key: 'gym',
    label: '健身房/演出舞台',
    psiC: 0.7,
    psiQ: 0.5,
    ge: 0.5,
  },
  wet: {
    key: 'wet',
    label: '浴室/卫生间/盥洗室',
    psiC: 0.7,
    psiQ: 0.5,
    ge: 0.5,
  },
  balcony: {
    key: 'balcony',
    label: '阳台',
    psiC: 0.7,
    psiQ: 0.5,
    ge: 0.5,
  },
} as const satisfies Record<string, LoadCategory>

/** 一条"关键词 → 类别"规则；同一次匹配里取命中关键词最长的规则。 */
interface KeywordRule {
  readonly category: LoadCategory
  readonly keywords: readonly string[]
}

/**
 * 常见楼面活荷载的平铺关键词表。
 *
 * 组合名（"办公走廊""厨房（其他）"）在进入这里之前已经过更具体的复合规则；
 * 这张表只处理普通楼面类别（屋面、走廊、楼梯、厨房在更具体的复合规则里）。
 * 匹配时**关键词最长优先**，"密集柜书库"不会
 * 被"书库"先截走，"医院门诊室"不会被"门诊"先截走。
 */
const FLOOR_RULES: readonly KeywordRule[] = [
  { category: CATEGORY.archive, keywords: ['密集柜书库', '档案库', '书库'] },
  { category: CATEGORY.archiveAmbiguous, keywords: ['档案室'] },
  { category: CATEGORY.storageRoom, keywords: ['贮藏室'] },
  { category: CATEGORY.machineRoom, keywords: ['通风机房', '电梯机房'] },
  { category: CATEGORY.dense, keywords: ['看台', '礼堂', '剧场', '影院', '运动场', '舞厅'] },
  {
    category: CATEGORY.public,
    keywords: ['展览厅', '候车室', '候机室', '商店', '展览', '车站', '港口', '机场', '候车', '候机', '大厅'],
  },
  { category: CATEGORY.gym, keywords: ['健身房', '演出舞台', '舞台', '演出'] },
  { category: CATEGORY.wet, keywords: ['卫生间', '盥洗室', '浴室', '盥洗'] },
  { category: CATEGORY.balcony, keywords: ['阳台'] },
  {
    category: CATEGORY.residential,
    keywords: ['医院病房', '办公楼', '托儿所', '幼儿园', '住宅', '宿舍', '旅馆', '病房', '办公'],
  },
  {
    category: CATEGORY.meeting,
    keywords: [
      '医院门诊室',
      '会议室',
      '教学楼',
      '一般资料档案室',
      '资料档案室',
      '实验室',
      '试验室',
      '阅览室',
      '教室',
      '食堂',
      '餐厅',
      '门诊',
      '会议',
    ],
  },
]

/** 名称归一化：去掉标签、空白与括号等分隔符，便于匹配"厨房（餐厅）"这类写法。 */
function normalizeCategoryText(text: string): string {
  return text
    .replace(/[\[［][^\]］]*[\]］]/g, '')
    .replace(/[\s（）()【】\[\]「」『』、，,。.;；:：/\-]/g, '')
}

/** 运行时对象守卫：手改 JSON 的 patterns 里可能出现 null / 标量。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 可读的条目类型名（用于畸形输入 notes）。 */
function describePatternEntry(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 是否命中任意关键词。 */
function includesAny(text: string, keywords: readonly string[]): boolean {
  return keywords.some((keyword) => text.includes(keyword))
}

/**
 * 走廊/门厅子类。
 *
 * GB 50009 表 5.1.1 第 11 项按建筑类型分三档；这里先判"走廊/门厅"这个构件
 * 类型，再判建筑类型，避免"办公走廊"被前面的"办公"关键词截成住宅/办公档。
 */
function inferCorridor(name: string): LoadCategory {
  if (includesAny(name, ['教学楼', '消防疏散', '人员密集', '密集'])) {
    return CATEGORY.corridorDense
  }
  if (includesAny(name, ['办公楼', '办公', '餐厅', '门诊'])) return CATEGORY.corridorOffice
  if (includesAny(name, ['宿舍', '旅馆', '病房', '住宅', '托儿所', '幼儿园'])) {
    return CATEGORY.corridorResidential
  }
  return CATEGORY.corridorUnknown
}

/**
 * 楼梯子类。
 *
 * 只有明确写"多层住宅"才认 0.4；写"其他"或带非住宅建筑类型时认 0.3；
 * 裸"楼梯"子类不明，返回 ψq 未定的类别，由调用方走缺省并记 notes。
 */
function inferStair(name: string): LoadCategory {
  if (includesAny(name, ['多层住宅'])) return CATEGORY.stairResidential
  if (includesAny(name, ['其他', '办公', '教学', '医院', '商店', '公共', '消防疏散', '旅馆', '宿舍'])) {
    return CATEGORY.stairOther
  }
  return CATEGORY.stairUnknown
}

/** 屋面活荷载子类；裸"屋面活载"无法判断上人/不上人，ψq 留空。 */
function inferRoof(name: string): LoadCategory {
  if (includesAny(name, ['不上人屋面'])) return CATEGORY.roofUnoccupied
  if (includesAny(name, ['屋顶花园'])) return CATEGORY.roofGarden
  if (includesAny(name, ['屋顶运动场', '屋面运动场', '屋顶运动'])) return CATEGORY.roofSports
  if (includesAny(name, ['上人屋面'])) return CATEGORY.roofOccupied
  return CATEGORY.roofUnknown
}

/** 厨房子类：餐厅与"其他"必须分开，裸"厨房"不猜。 */
function inferKitchen(name: string): LoadCategory {
  if (includesAny(name, ['厨房餐厅', '餐厅厨房'])) return CATEGORY.kitchenDining
  if (includesAny(name, ['厨房其他', '其他厨房'])) return CATEGORY.kitchenOther
  return CATEGORY.kitchenUnknown
}

/** 平铺关键词匹配：取命中关键词最长者（同长按规则表顺序）。 */
function matchLongestKeyword(
  name: string,
  rules: readonly KeywordRule[],
): LoadCategory | undefined {
  let best: { readonly category: LoadCategory; readonly length: number } | undefined
  for (const rule of rules) {
    for (const keyword of rule.keywords) {
      if (!name.includes(keyword)) continue
      if (best === undefined || keyword.length > best.length) {
        best = { category: rule.category, length: keyword.length }
      }
    }
  }
  return best?.category
}

/**
 * 按样式名推断 GB 50009 常见活载类别。
 *
 * 顺序是"更具体优先"：先处理带构件类型/子类的复合名称（走廊/门厅、楼梯、
 * 屋面、厨房），再在普通楼面类别里取最长关键词。教学楼单独出现按教室/会议
 * 0.5，只有"教学楼走廊/门厅"才进入人员密集走廊 0.3。
 */
function inferLiveCategory(text: string): LoadCategory | undefined {
  const name = normalizeCategoryText(text)
  if (name.length === 0) return undefined
  if (includesAny(name, ['走廊', '门厅'])) return inferCorridor(name)
  if (includesAny(name, ['楼梯', '楼梯间'])) return inferStair(name)
  // 机房类（如"屋面电梯机房""屋面通风机房"）属于独立设备间活载，优先于泛屋面规则。
  if (includesAny(name, ['通风机房', '电梯机房'])) return CATEGORY.machineRoom
  if (includesAny(name, ['屋面', '屋顶'])) return inferRoof(name)
  if (includesAny(name, ['厨房'])) return inferKitchen(name)
  return matchLongestKeyword(name, FLOOR_RULES)
}

interface GeInference {
  readonly value: number
  readonly label: string
}

/**
 * GB 50011-2010（2024 年版）表 5.1.3 的重力荷载代表值组合值系数。
 *
 * **这是独立于 ψq 的一套系数**：楼面活按等效均布、其他民用建筑 0.5，书库/档案库
 * 0.8，按实际计算 1.0，屋面活 0（不计入 GE），雪 0.5。未能归类的活载返回
 * `undefined`——宁可跳过抗震组合，也不能拿 ψq 顶上。
 */
function inferGeCoefficient(
  name: string,
  kind: VariableKind,
  category: LoadCategory | undefined,
  categorySource?: 'name' | 'tag',
): GeInference | undefined {
  if (kind === 'wind') return undefined
  // 温度作用属于间接作用，不计入重力荷载代表值。
  if (kind === 'temperature') return undefined
  if (kind === 'snow') return { value: 0.5, label: '雪荷载' }
  // 显式 [类别=...] 标签优先于样式名里的模糊词（例如"屋面设备 [类别=旅馆]"不应被"屋面"截成 GE=0）。
  if (categorySource === 'tag') {
    if (category === undefined || category.ge === undefined) return undefined
    return { value: category.ge, label: category.label }
  }
  // 屋面电梯/通风机房等显式设备间类别保留自身 GE（0.5），不按屋面均布活荷载归零。
  if (category?.key === 'machine-room' && category.ge !== undefined) {
    return { value: category.ge, label: category.label }
  }
  const normalized = normalizeCategoryText(name)
  if (includesAny(normalized, ['屋面', '屋顶'])) {
    return { value: 0, label: '屋面活荷载（不计入 GE）' }
  }
  if (includesAny(normalized, ['按实际', '实际计算'])) {
    return { value: 1, label: '按实际计算' }
  }
  if (includesAny(normalized, ['密集柜书库', '书库', '档案库'])) {
    return { value: 0.8, label: '书库/档案库' }
  }
  if (category === undefined || category.ge === undefined) return undefined
  return { value: category.ge, label: category.label }
}

/** 一个可变样式最终采用的 ψ 值；`undefined` 表示本期不采用该系数。 */
interface PatternPsi {
  readonly psiC: number
  readonly psiQ: number | undefined
  readonly psiGe: number | undefined
  /** 是否属于屋面活荷载（GB 50009 5.3.1 / GB 55001 4.2.5：不与雪荷载同时组合）。 */
  readonly isRoofLive: boolean
}

/** 样式名标签解析出来的覆盖（只含合法项）。 */
interface ParsedPsiOverrides {
  readonly psiC?: number
  readonly psiQ?: number
  readonly psiGe?: number
  readonly category?: string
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
  'ψc(活)=0.7、ψc(风)=0.6、ψc(雪)=0.7、ψc(温度)=0.6、ψq(活)=0.6、' +
  'ψq(温度)=0.4（GB 50009-2012 第 9.1.3 条）；' +
  'GE 组合值系数按 GB 50011 表 5.1.3 独立取值，不沿用 ψq；' +
  '温度作用不计入 GE，也不进入抗震基本组合；' +
  '可按样式名里的 [ψq=0.4]/[ψc=0.7]/[ψge=0.5] 或 [类别=旅馆] 覆盖；' +
  '频遇组合/ψf 尚未实现（frequent 类别已可用，但本生成器未实现 ψf 取值）；' +
  '按工程类别/地区取精确值时请复核或使用规范插件。'

/** 可变荷载种类守卫（接受未知值：手改 JSON 的 kind 可能是任意标量）。 */
function isVariableKind(kind: unknown): kind is VariableKind {
  return typeof kind === 'string' && (VARIABLE_KINDS as readonly string[]).includes(kind)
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

/**
 * 解析样式名中的 ψ 标签。
 *
 * 只识别方括号里的 `key=value`；其它方括号内容（如 `[LL-1]`）原样忽略，
 * 避免把普通命名当成配置。非法覆盖记 notes，绝不静默采用坏值。
 */
function parsePsiOverrides(name: unknown, notes: string[]): ParsedPsiOverrides {
  if (typeof name !== 'string' || name.trim().length === 0) return {}
  const overrides: {
    psiC?: number
    psiQ?: number
    psiGe?: number
    category?: string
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
        if (rawValue.length === 0) {
          notes.push(
            `样式 ${name} 的类别标记「${text}」没有给出类别名，已忽略该标记；` +
              '请改成如 [类别=旅馆] 或 [类别=厨房（餐厅）]。',
          )
          continue
        }
        overrides.category = rawValue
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
 * 计算一个可变样式的 ψc / ψq / ψge，并把"推断/回退用了什么"写进 notes。
 *
 * 优先级：缺省值 → `[类别=...]` → 样式名中的类别词 → 数值标签。
 * ψge 独立按 GB 50011 表 5.1.3 归类，**不从 ψq 回落**；无法归类时保留 undefined，
 * 由抗震组合生成处跳过整条组合并说明。
 */
function effectivePsi(
  pattern: unknown,
  kind: VariableKind,
  notes: string[],
): PatternPsi | undefined {
  if (!isVariableKind(kind)) {
    notes.push('样式 kind 不是活载/风载/雪载/温度，无法计算 ψ，已跳过。')
    return undefined
  }
  if (!isRecord(pattern)) {
    notes.push('可变荷载样式不是对象，无法计算 ψ，已跳过。')
    return undefined
  }
  const rawName = pattern['name']
  if (typeof rawName !== 'string' || rawName.trim().length === 0) {
    notes.push('可变荷载样式缺少非空 name，无法计算 ψ，已跳过。')
    return undefined
  }
  const name = rawName
  const overrides = parsePsiOverrides(name, notes)

  let psiC = DEFAULT_PSI_C[kind]
  let psiQ: number | undefined =
    kind === 'live'
      ? DEFAULT_LIVE_PSI_Q
      : kind === 'temperature'
        ? DEFAULT_TEMPERATURE_PSI_Q
        : undefined
  let category: LoadCategory | undefined
  let categorySource: 'name' | 'tag' | undefined

  if (kind === 'live') {
    if (overrides.category !== undefined) {
      const tagged = inferLiveCategory(overrides.category)
      if (tagged !== undefined) {
        category = tagged
        categorySource = 'tag'
      } else {
        notes.push(
          `样式 ${name} 的 [类别=${overrides.category}] 未识别为 GB 50009 常见活载类别，` +
            '已忽略该标记并按名称推断；可用如 [类别=旅馆]、[类别=厨房（餐厅）]、[类别=走廊（教学楼）] 等。',
        )
      }
    }
    if (category === undefined) {
      const inferred = inferLiveCategory(name)
      if (inferred !== undefined) {
        category = inferred
        categorySource = 'name'
      }
    }
    if (category !== undefined) {
      psiC = category.psiC
      if (category.psiQ !== undefined) psiQ = category.psiQ
    }
    if (category?.key === 'archive-ambiguous') {
      notes.push(
        `样式 ${name} 的「档案室」类别未明：GB 50009 表 5.1.1 第 2 项“一般资料档案室”为 ` +
          'ψc=0.7/ψq=0.5，第 6 项“档案库”为 ψc=0.9/ψq=0.8；ψq 未显式覆盖时走缺省，' +
          'GE 未显式给出 [ψge=...] 时无法归类（抗震组合跳过），请用 [类别=一般资料档案室] 或 [类别=档案库] 明确。',
      )
    }
  } else {
    if (overrides.category !== undefined) {
      notes.push(
        `样式 ${name} 是 ${kind} 样式，[类别=...] 只对活载样式生效，已忽略该标记。`,
      )
    }
  }

  if (overrides.psiC !== undefined) psiC = overrides.psiC
  if (overrides.psiQ !== undefined) psiQ = overrides.psiQ

  // ψge 独立于 ψq：GB 50011 表 5.1.3 的归类结果，没有就留 undefined。
  const geInference = inferGeCoefficient(name, kind, category, categorySource)
  let psiGe: number | undefined = geInference?.value
  let geExplicit = false
  if (overrides.psiGe !== undefined) {
    if (kind === 'wind') {
      notes.push(
        `样式 ${name} 是风载，风不计入 GE（GB 50011 表 5.1.3），已忽略 [ψge=...] 覆盖。`,
      )
    } else if (kind === 'temperature') {
      notes.push(
        `样式 ${name} 是温度样式，温度作用不计入 GE（GB 50011 表 5.1.3 是重力荷载代表值），` +
          '已忽略 [ψge=...] 覆盖。',
      )
    } else {
      psiGe = overrides.psiGe
      geExplicit = true
    }
  }

  const categoryText =
    category === undefined
      ? undefined
      : `${categorySource === 'tag' ? '[类别] 指定' : '按名称推断'}「${category.label}」`
  const psiCNote =
    kind === 'temperature'
      ? overrides.psiC !== undefined
        ? `ψc=${psiC}（显式覆盖）`
        : `ψc=${psiC}（GB 50009-2012 第 9.1.3 条）`
      : overrides.psiC !== undefined
        ? `ψc=${psiC}（显式覆盖）`
        : categoryText !== undefined
          ? `ψc=${psiC}（${categoryText}）`
          : `ψc=${psiC}（缺省）`
  const psiQNote =
    overrides.psiQ !== undefined
      ? `ψq=${psiQ}（显式覆盖）`
      : categoryText !== undefined && category?.psiQ !== undefined
        ? `ψq=${psiQ}（${categoryText}）`
        : `ψq=${psiQ}（缺省；名称不足以确定类别/子类，请用 [ψq=...] 或 [类别=...]）`

  let geNote: string
  if (kind === 'wind') {
    geNote = 'GE 不计入（GB 50011 表 5.1.3 无风荷载项）'
  } else if (kind === 'temperature') {
    geNote = 'GE 不计入（温度作用不是重力荷载，不进入抗震基本组合）'
  } else if (geExplicit) {
    geNote = `GE 组合值系数=${psiGe}（[ψge=...] 显式覆盖）`
  } else if (psiGe === undefined) {
    geNote =
      'GE 组合值系数无法确定（GB 50011 表 5.1.3 无法按样式名归类；' +
      '引用它的抗震基本组合将跳过，请用 [ψge=...] 或明确类别名指定）'
  } else if (kind === 'snow') {
    geNote = `GE 组合值系数=${psiGe}（GB 50011 表 5.1.3 雪荷载）`
  } else {
    geNote = `GE 组合值系数=${psiGe}（GB 50011 表 5.1.3；${geInference?.label ?? '按实际计算'}）`
  }

  const psiSummary =
    kind === 'live'
      ? `${psiCNote}、${psiQNote}`
      : kind === 'temperature'
        ? `${psiCNote}；${
            overrides.psiQ !== undefined
              ? `ψq=${psiQ}（显式覆盖，进入准永久组合）`
              : `ψq=${psiQ}（GB 50009-2012 第 9.1.3 条，进入准永久组合）`
          }`
        : overrides.psiQ !== undefined
          ? `${psiCNote}；ψq=${psiQ}（显式覆盖，进入准永久组合）`
          : `${psiCNote}；ψq 不采用（需显式 [ψq=...] 才进入准永久组合）`
  const kindLabel =
    kind === 'live' ? '活载' : kind === 'wind' ? '风载' : kind === 'snow' ? '雪载' : '温度'
  notes.push(`样式 ${name}（${kindLabel}）：${psiSummary}；${geNote}。`)

  return {
    psiC,
    psiQ,
    psiGe,
    isRoofLive: kind === 'live' && (category?.key.startsWith('roof-') ?? false),
  }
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
  patterns: readonly unknown[],
  notes: string[],
): PatternGroups {
  const dead: LoadPatternV7[] = []
  const variables: (LoadPatternV7 & { readonly kind: VariableKind })[] = []
  const seismic: LoadPatternV7[] = []
  const ignored: LoadPatternV7[] = []

  for (const [index, candidate] of patterns.entries()) {
    if (!isRecord(candidate)) {
      notes.push(
        `patterns[${index}] 不是对象（实际 ${describePatternEntry(candidate)}），已跳过该条目；` +
          '请修正文档里的荷载样式列表。',
      )
      continue
    }

    const rawName = candidate['name']
    if (typeof rawName !== 'string' || rawName.trim().length === 0) {
      const rawId = candidate['id']
      const idText =
        typeof rawId === 'number' && Number.isFinite(rawId) ? `id=${rawId}` : '无有效 id'
      notes.push(
        `patterns[${index}]（${idText}）缺少非空 name，已跳过该样式；` +
          '活载/风载/雪载/温度样式必须有可读名称，否则无法在 notes 和组合中标识它。',
      )
      continue
    }
    const name = rawName

    const rawKind = candidate['kind']
    if (typeof rawKind !== 'string') {
      notes.push(`样式 ${name} 缺少可识别的 kind，已跳过该样式；请把 kind 设为 dead/live/wind/snow/seismic。`)
      continue
    }

    const rawId = candidate['id']
    if (typeof rawId !== 'number' || !Number.isFinite(rawId)) {
      notes.push(`样式 ${name} 缺少有效 id，已跳过该样式；样式 id 必须是非空有限数值。`)
      continue
    }

    // 断言说明：上面已校验生成器实际读取的 name / kind / id；`loads` 不参与组合生成。
    const pattern = candidate as unknown as LoadPatternV7
    if (rawKind === 'dead') {
      dead.push(pattern)
    } else if (isVariableKind(rawKind)) {
      // 断言说明：`isVariableKind` 是类型守卫，运行时已确认 kind 属于三类之一；
      // 这里把"已确认的事实"还给 TypeScript，避免在调用处反复断言 `kind as VariableKind`。
      variables.push(pattern as LoadPatternV7 & { readonly kind: VariableKind })
    } else if (rawKind === 'seismic') {
      seismic.push(pattern)
    } else {
      ignored.push(pattern)
    }
  }

  if (ignored.length > 0) {
    notes.push(
      '本期只处理恒载 / 活载 / 风载 / 雪载 / 温度 / 地震样式；以下样式不参与自动组合：' +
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
    // 重复键会互相覆盖，所以必须先合并并按 1e-10 舍入，抵消归零时删键。
    const next = roundCoefficient((this.#factors[caseName] ?? 0) + factor)
    if (next === 0) {
      delete this.#factors[caseName]
    } else {
      this.#factors[caseName] = next
    }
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

/** 提取反应谱工况方向表（与 bio-struct-analysis/documentResponseSpectrumCaseDirections 同口径）。 */
function rsaCaseDirections(spec: unknown): readonly number[] {
  if (!isRecord(spec)) return []
  const directions = spec['directions']
  if (directions === undefined) return [0]
  if (!Array.isArray(directions) || directions.length === 0) return []
  const dirs: number[] = []
  for (const entry of directions) {
    const dir = isRecord(entry) ? entry['dir'] : undefined
    if (dir === 0 || dir === 1 || dir === 2) dirs.push(dir)
  }
  return dirs
}

/** 缺失样式的可读清单。 */
function describeMissing(missing: readonly LoadPatternV7[]): string {
  return missing.map((pattern) => `${pattern.name}（id ${pattern.id}）`).join('、')
}

/**
 * 抗震基本组合的重力荷载代表值：`1.3·(D + Σ ψge·(活/雪))`。
 *
 * ψge 按 GB 50011-2010（2024 年版）表 5.1.3 独立取值：楼面活 0.5（书库/档案库
 * 0.8、按实际计算 1.0）、屋面活 0（不计入）、雪 0.5。风不是重力荷载，不计入。
 * 调用方在进入这里之前已经确认所有活载/雪载的 ψge 都已确定（否则整条抗震组合
 * 跳过并记 notes），所以这里的 undefined 分支只是防御性跳过。
 */
function addGravityRepresentative(
  builder: CombinationBuilder,
  dead: readonly LoadPatternV7[],
  variables: readonly (LoadPatternV7 & { readonly kind: VariableKind })[],
  psiByPattern: ReadonlyMap<number, PatternPsi>,
): void {
  for (const pattern of dead) builder.add(pattern, SEISMIC_PERMANENT_FACTOR)
  for (const pattern of variables) {
    if (pattern.kind === 'wind' || pattern.kind === 'temperature') continue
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

  const patterns: readonly unknown[] = Array.isArray(doc.patterns) ? doc.patterns : []
  const loadCases: readonly DocumentLoadCase[] = Array.isArray(doc.loadCases)
    ? doc.loadCases
    : []
  const safeLoadCases: DocumentLoadCase[] = []
  for (const [index, candidate] of loadCases.entries()) {
    if (candidate === null || candidate === undefined || typeof candidate !== 'object') {
      notes.push(
        `loadCases[${index}] 不是对象（实际 ${describePatternEntry(candidate)}），已跳过该工况；` +
          '请修正文档里的工况列表。',
      )
      continue
    }
    safeLoadCases.push(candidate)
  }
  const { dead, variables, seismic } = groupPatterns(patterns, notes)

  // 反应谱与本生成器支持的抗震样式都从工况里识别；含地面运动的时程工况
  // 不支持参与 linear-add，但必须留下说明，不能看起来像"文档里没有地震"。
  const rsaCases: { readonly name: string; readonly hasVertical: boolean }[] = []
  const timeHistorySeismicNames: string[] = []
  for (const loadCase of safeLoadCases) {
    if (loadCase.type === 'response-spectrum') {
      if (typeof loadCase.name === 'string' && loadCase.name.trim().length > 0) {
        const dirs = rsaCaseDirections(loadCase.spec)
        rsaCases.push({ name: loadCase.name, hasVertical: dirs.includes(2) })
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
  const rsaCaseNames = rsaCases.map((entry) => entry.name)
  const verticalRsaNames = rsaCases.filter((entry) => entry.hasVertical).map((entry) => entry.name)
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
      '没有可变荷载样式（活载 / 风载 / 雪载 / 温度），也没有可用于抗震基本组合的反应谱工况或 seismic 样式：' +
        '只有恒载无法生成承载能力 / 正常使用 / 抗震组合。' +
        '请先建活载、风载、雪载、温度或地震作用。',
    )
  }
  if (problems.length > 0) {
    return { combinations: [], notes, problems }
  }

  if (variables.length === 0 && hasSeismicIntent) {
    notes.push(
      '没有活载 / 风载 / 雪载 / 温度样式：未生成非抗震基本组合、标准组合与准永久组合；' +
        '本次只尝试生成抗震基本组合。',
    )
  }

  // ── 每种样式找"只引用它、系数为 1"的工况 ────────────────────────
  const caseOf = new Map<number, string>()
  for (const pattern of [...dead, ...variables]) {
    const caseName = findSinglePatternCase(safeLoadCases, pattern.name)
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
    const caseName = findSinglePatternCase(safeLoadCases, pattern.name)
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
    const psi = effectivePsi(pattern, pattern.kind, notes)
    if (psi !== undefined) psiByPattern.set(pattern.id, psi)
  }
  const temperaturePatterns = variables.filter((pattern) => pattern.kind === 'temperature')
  if (temperaturePatterns.length > 0) {
    notes.push(
      '温度样式 ' +
        temperaturePatterns.map((pattern) => `${pattern.name}（id ${pattern.id}）`).join('、') +
        ' 已按可变作用处理（GB 50009-2012 第 9.1.3 条：ψc=0.6、ψq=0.4）；' +
        '不计入 GE，也不进入抗震基本组合。',
    )
  }

  // GE 无法归类的活载不能拿 ψq 顶着：只要有这种样式，全部抗震组合跳过。
  const geUndetermined = variables.filter(
    (pattern) =>
      (pattern.kind === 'live' || pattern.kind === 'snow') &&
      psiByPattern.get(pattern.id)?.psiGe === undefined,
  )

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
  // GB 50009-2012 §5.3.1 / GB 55001-2021 §4.2.5：屋面均布活荷载不与雪荷载同时组合。
  const isRoofLive = (pattern: LoadPatternV7): boolean =>
    psiByPattern.get(pattern.id)?.isRoofLive === true
  const hasRoofLive = variables.some(isRoofLive)
  const hasSnow = variables.some((pattern) => pattern.kind === 'snow')
  const hasRoofSnowExclusion = hasRoofLive && hasSnow
  if (hasRoofSnowExclusion) {
    notes.push(
      '基本组合已按 GB 50009 5.3.1 / GB 55001 4.2.5 对屋面活荷载与雪荷载做互斥处理（不同时组合）：' +
        '屋面活主导时不计雪、雪主导时不计屋面活；其他可变荷载主导时拆为「伴随屋面活」与「伴随雪」两条组合。',
    )
  }

  const buildFundamental = (
    name: string,
    leading: LoadPatternV7 & { readonly kind: VariableKind },
    exclude: 'none' | 'snow' | 'roof-live',
  ): void => {
    const builder = new CombinationBuilder(caseOf)
    for (const pattern of dead) builder.add(pattern, PERMANENT_FACTOR)
    builder.add(leading, VARIABLE_FACTOR)
    for (const other of variables) {
      if (other.id === leading.id) continue
      if (exclude === 'snow' && other.kind === 'snow') continue
      if (exclude === 'roof-live' && isRoofLive(other)) continue
      const psi = psiByPattern.get(other.id)
      if (psi === undefined) continue
      builder.add(other, coefficientProduct(VARIABLE_FACTOR, psi.psiC))
    }

    if (builder.missing.length > 0) {
      notes.push(
        `跳过基本组合「${name}」：它引用的样式 ` +
          `${describeMissing(builder.missing)} 没有单样式工况，缺任何一项都会让组合不完整。`,
      )
      return
    }
    push({
      name,
      kind: 'linear-add',
      // 规范类别：生成器知道这条属于哪种组合——不写的话文档层只会给 warning，
      // 出计算书时无法声明依据（P3 新增字段）。
      category: 'fundamental',
      factors: builder.factors,
    })
  }

  for (const leading of variables) {
    if (hasRoofSnowExclusion && isRoofLive(leading)) {
      buildFundamental(fundamentalName(leading), leading, 'snow')
    } else if (hasRoofSnowExclusion && leading.kind === 'snow') {
      buildFundamental(fundamentalName(leading), leading, 'roof-live')
    } else if (hasRoofSnowExclusion) {
      buildFundamental(`${fundamentalName(leading)}（伴随屋面活）`, leading, 'snow')
      buildFundamental(`${fundamentalName(leading)}（伴随雪）`, leading, 'roof-live')
    } else {
      buildFundamental(fundamentalName(leading), leading, 'none')
    }
  }

  // ── 2. 标准组合：每个活载样式各主导一条 ────────────────────────
  const livePatterns = variables.filter((pattern) => pattern.kind === 'live')
  const windPatterns = variables.filter((pattern) => pattern.kind === 'wind')
  const snowPatterns = variables.filter((pattern) => pattern.kind === 'snow')
  if (livePatterns.length === 0) {
    notes.push(
      '没有活载样式，未生成标准组合（本期标准组合口径为 1.0 恒 + 1.0 主导活载 + ' +
        '伴随活载/风/温度 ψc，主导可变荷载必须是活载）。',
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
      // 温度作用按 GB 50009-2012 第 9.1.3 条以 ψc=0.6 作为伴随可变作用进入标准组合。
      for (const temperature of temperaturePatterns) {
        const psi = psiByPattern.get(temperature.id)
        if (psi === undefined) continue
        builder.add(temperature, psi.psiC)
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
        '标准组合本期口径为 1.0 恒 + 1.0 主导活载 + 伴随活载/风/温度 ψc，**未纳入雪载**：' +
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
        '准永久组合只含恒载与活载（以及温度 ψq=0.4，或显式用 [ψq=...] 指定了准永久系数的风/雪样式）：' +
          `${omitted.map((pattern) => pattern.name).join('、')} 的 ψq 按地区/重现期取值，` +
          '未给覆盖时不编（风的 ψq 通常取 0，雪的 ψq 需按雪压分区）。',
      )
    }
  }

  // ── 4. 抗震基本组合：γG(GE)=1.3 + γEh=1.4 ─────────────────────
  const hasSeismicActions = rsaCaseNames.length > 0 || seismic.length > 0
  const canGenerateSeismic = geUndetermined.length === 0
  if (hasSeismicActions) {
    notes.push(
      '抗震基本组合的重力荷载代表值 GE 按 恒载 + Σ ψge·(楼面活/屋面活/雪) 取；' +
        'ψge 按 GB 50011-2010（2024 年版）表 5.1.3 独立取值，不沿用 ψq：' +
        '其他民用楼面活（等效均布）0.5、书库/档案库 0.8、按实际计算 1.0、' +
        '屋面活 0（不计入 GE）、雪 0.5；可用样式名 [ψge=...] 覆盖。',
    )
  }
  if (hasSeismicActions && !canGenerateSeismic) {
    notes.push(
      '无法生成抗震基本组合：以下样式的 GE 组合值系数无法按 GB 50011 表 5.1.3 归类——' +
        geUndetermined.map((pattern) => `${pattern.name}（id ${pattern.id}）`).join('、') +
        '。已跳过全部抗震基本组合；请用 [ψge=...] 或明确类别名（如 楼面活载-旅馆）指定，不会拿 ψq 代替。',
    )
  }
  if (rsaCaseNames.length > 0 && canGenerateSeismic) {
    notes.push(
      '抗震基本组合（反应谱）：反应谱工况按 γEh=1.4（竖向地震工况对应 γEv=1.4）参与 linear-add；结果层对含 RSA 的组合取 ' +
        'S−R / S+R 包络，因此不再另建负方向组合。若把 X/Y/Z 方向拆成多条反应谱工况，' +
        '本生成器不会自动施加 0.85/0.3/0.4 等方向组合系数；如需双向 0.85 SRSS / 正交 SRSS，' +
        '请在组合上显式写 responseSpectrumRule（srss-0.85 / srss，来源须为单方向 RSA 工况），或人工后处理。',
    )
    if (verticalRsaNames.length > 0) {
      notes.push(
        `检测到含竖向（Z 向）激励的反应谱工况（${verticalRsaNames.join('、')}）：` +
          '该工况按单向竖向地震分项系数 γEv=1.4 生成独立抗震基本组合，请勿与水平地震分项系数 γEh 混同；' +
          '若需按 GB 50011 5.4.1 同时计入水平与竖向地震（1.3GE + 1.4Eh + 0.5×1.4Ev 等），请人工补充多维地震组合。',
      )
    }
  }
  if (variables.length > 0 || (hasSeismicActions && canGenerateSeismic)) {
    notes.push(
      '未自动生成的组合口径提示：对结构有利的永久荷载组合（如抗倾覆/抗拔/风控 1.0D + 1.5W，或抗震 1.0GE + 1.4E，' +
        'GB 50068 8.2.4 / GB 50011 5.4.1）以及风荷载主导的标准组合（1.0D + 1.0W + ψc·L）本期未自动生成，' +
        '存在抗拔/倾覆/风控位移验算需求时请人工补充。',
    )
  }
  if (seismic.length > 0 && canGenerateSeismic) {
    notes.push(
      '抗震基本组合（地震样式）：地震样式是等效静力地震力，已分别生成 +1.4 与 −1.4 两条线性组合；' +
        '若样式本身已含方向，可只保留需要的方向。',
    )
  }

  const rsaCasesToBuild = canGenerateSeismic ? rsaCaseNames : []
  for (const caseName of rsaCasesToBuild) {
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

  const seismicToBuild = canGenerateSeismic ? seismic : []
  for (const pattern of seismicToBuild) {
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
