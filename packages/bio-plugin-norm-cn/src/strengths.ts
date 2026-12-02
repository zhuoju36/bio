/**
 * 材料强度设计值表 —— **规范对材料的解读**，不是材料自身的属性。
 *
 * 文档层的 `MaterialDef` 只有 `E/nu/density/alphaT`（见 `bio-struct-analysis`
 * 的 `document.ts`）：同一个 `C30` 在 GB 与 EN 下强度不同，钢材 `fy` 还随板厚
 * 分组变化，把强度钉进材料定义等于把规范钉进数据。本文件是规范插件里
 * **唯一**提供 `f_y / f / fv / fc / ft` 的地方；`capacity.ts` 的承载力函数与
 * `checks.ts` 的判据都从这里取值，不各自抄一份数。
 *
 * ## 数值来源（改数之前必须核对原表）
 *
 *  - **钢**：GB 50017-2017《钢结构设计标准》**表 4.4.1「钢材的设计用强度指标」**。
 *    表中 `f` = 抗拉/抗压/抗弯强度设计值、`fv` = 抗剪强度设计值、
 *    `fy` = 屈服强度。厚度/直径分档为 ≤16、>16~40、>40~63、>63~80、>80~100 mm
 *    （Q235 只有 ≤16 / >16~40 / >40~100 三档；Q390/Q420/Q460 的最后一档是
 *    >63~100，没有 80 的切分，与表中一致）。
 *
 *    **Q345 → Q355**：GB 50017-2017 于 2017 年发布时列的是 Q345（GB/T 1591-2008
 *    的下屈服强度牌号）。GB/T 1591-2018 取消 Q345、改为 Q355，并以**上屈服强度**
 *    命名；2019 年 7 月发布的《钢结构设计标准》勘误把表 4.4.1 的 Q345 行改为
 *    Q355、`fy` 相应提高 10 MPa，而 `f / fv / fce / fu` 与分档保持原值。
 *    本表按勘误收录 Q355，同时保留 Q345 原行（旧图纸仍会写 Q345）；两行共用
 *    同一组 `f / fv`，只有 `fy` 相差 10 MPa —— 这不是"四舍五入"，是勘误原文。
 *
 *  - **混凝土**：GB 50010-2010《混凝土结构设计规范》**表 4.1.4-1**（轴心抗压
 *    强度设计值 `fc`）与**表 4.1.4-2**（轴心抗拉强度设计值 `ft`），C20–C60。
 *    材料分项系数 γc = 1.40 已含在表值里，这里不再除。
 *
 * ## 单位
 *
 * 全部 SI（Pa）。规范表以 N/mm² 给出，本文件只在表里写 N/mm²、读取时乘 1e6；
 * 文档层禁止混入工程单位（一处 mm 会让全模型的量级差 1000 倍且不报错）。
 *
 * ## 厚度分组：默认值不是"最优值"
 *
 * `SteelStrength.fy/f/fv` 是**某一厚度分组**的值。`steelStrength(grade)` 在调用方
 * 没给厚度时按 **≤16 mm 档**返回，并置 `thicknessAssumed: true`——这是
 * "最常见的板厚"，**不是**保守值；厚板必须显式给厚度，或改用
 * {@link steelStrengthConservative}（取最厚一档，`fv/f` 最低）。
 * 不静默选最优：返回值里带 `thicknessRange` 与 `thicknessAssumed`，调用方
 * 能把它写进计算书输入快照。`capacity.ts` / `checks.ts` 一律先按截面几何
 * 推出厚度；推不出时走保守档。
 *
 * ## 查不到就 `undefined`，不猜
 *
 * 牌号不在表里（包括拼错、规范未收录的高强钢、把 `C30` 传给钢表）一律返回
 * `undefined`，由调用方给出可操作的 `skipped` 原因（见 `checks.ts`）。
 * 本文件不做"最接近牌号"匹配：`Q345` 与 `Q355` 差 10 MPa 是真实差异，
 * 猜错会让 M_pl 偏大或偏小，而结果看起来完全正常。
 */

/** 钢材强度设计值的一行（某牌号 × 某厚度分组）。 */
export interface SteelStrength {
  /** 牌号，如 `Q355`（规范化后的基牌号，不含质量等级后缀）。 */
  readonly grade: string
  /**
   * 屈服强度 `fy`（Pa）。
   *
   * 塑性铰容量 `M_pl = W_pl·fy` 用它。注意：这是**规范表里的屈服强度**
   * （Q355 按勘误取自 GB/T 1591-2018 的上屈服强度 +10 MPa），不是材料试验值。
   */
  readonly fy: number
  /** 抗拉/抗压/抗弯强度设计值 `f`（Pa）。 */
  readonly f: number
  /** 抗剪强度设计值 `fv`（Pa）。 */
  readonly fv: number
  /**
   * 本行适用的厚度/直径区间（mm，左开右闭，首档下界为 0）。
   *
   * 例：`[0, 16]` 表示 ≤16 mm，`[16, 40]` 表示 >16 且 ≤40 mm。
   * 调用方把它写进 `CheckResult.inputs`，计算书才能说明"用的是哪一档"。
   */
  readonly thicknessRange: readonly [number, number]
  /**
   * 是否因为调用方没给厚度而假定了分组。
   *
   * `true` 时 `thicknessRange` 是默认档（≤16 mm），**不代表**该构件真的 ≤16 mm。
   * 判据/容量函数应优先按截面几何推出厚度；推不出时才使用并记录这个标记。
   */
  readonly thicknessAssumed: boolean
}

/** 混凝土强度设计值的一行（某强度等级）。 */
export interface ConcreteStrength {
  /** 强度等级，如 `C30`。 */
  readonly grade: string
  /** 轴心抗压强度设计值 `fc`（Pa），已含 γc = 1.40。 */
  readonly fc: number
  /** 轴心抗拉强度设计值 `ft`（Pa），已含 γc = 1.40。 */
  readonly ft: number
}

/** 钢表出处（写进计算书与 `CheckResult.inputs`）。 */
export const STEEL_STRENGTH_TABLE_SOURCE =
  'GB 50017-2017 表 4.4.1（2019-07 勘误：Q345→Q355，fy 相应 +10 MPa；f/fv/fce/fu 不变）'

/** 混凝土表出处。 */
export const CONCRETE_STRENGTH_TABLE_SOURCE =
  'GB 50010-2010 表 4.1.4-1（fc）/ 表 4.1.4-2（ft）'

/** 规范表以 N/mm² 给出；本文件统一乘成 Pa。 */
const MPA = 1_000_000

/**
 * 一行钢表（内部表示）。
 *
 * 元组顺序固定为 `[上限厚度 mm, fy, f, fv]`，数值单位 N/mm²。下标在
 * `noUncheckedIndexedAccess` 下需要断言，所以全部在模块初始化时转成具名对象，
 * 查询路径不再碰裸数组。
 */
interface SteelRow {
  readonly maxThicknessMm: number
  readonly fy: number
  readonly f: number
  readonly fv: number
}

const ROWS_235: readonly SteelRow[] = [
  { maxThicknessMm: 16, fy: 235, f: 215, fv: 125 },
  { maxThicknessMm: 40, fy: 225, f: 205, fv: 120 },
  { maxThicknessMm: 100, fy: 215, f: 200, fv: 115 },
]

const ROWS_345: readonly SteelRow[] = [
  { maxThicknessMm: 16, fy: 345, f: 305, fv: 175 },
  { maxThicknessMm: 40, fy: 335, f: 295, fv: 170 },
  { maxThicknessMm: 63, fy: 325, f: 290, fv: 165 },
  { maxThicknessMm: 80, fy: 315, f: 280, fv: 160 },
  { maxThicknessMm: 100, fy: 305, f: 270, fv: 155 },
]

/** Q355 = 勘误后的 Q345 行：f/fv 不变，fy 每档 +10 MPa。 */
const ROWS_355: readonly SteelRow[] = [
  { maxThicknessMm: 16, fy: 355, f: 305, fv: 175 },
  { maxThicknessMm: 40, fy: 345, f: 295, fv: 170 },
  { maxThicknessMm: 63, fy: 335, f: 290, fv: 165 },
  { maxThicknessMm: 80, fy: 325, f: 280, fv: 160 },
  { maxThicknessMm: 100, fy: 315, f: 270, fv: 155 },
]

const ROWS_390: readonly SteelRow[] = [
  { maxThicknessMm: 16, fy: 390, f: 345, fv: 200 },
  { maxThicknessMm: 40, fy: 370, f: 330, fv: 190 },
  { maxThicknessMm: 63, fy: 350, f: 310, fv: 180 },
  { maxThicknessMm: 100, fy: 330, f: 295, fv: 170 },
]

const ROWS_420: readonly SteelRow[] = [
  { maxThicknessMm: 16, fy: 420, f: 375, fv: 215 },
  { maxThicknessMm: 40, fy: 400, f: 355, fv: 205 },
  { maxThicknessMm: 63, fy: 380, f: 320, fv: 185 },
  { maxThicknessMm: 100, fy: 360, f: 305, fv: 175 },
]

const ROWS_460: readonly SteelRow[] = [
  { maxThicknessMm: 16, fy: 460, f: 410, fv: 235 },
  { maxThicknessMm: 40, fy: 440, f: 390, fv: 225 },
  { maxThicknessMm: 63, fy: 420, f: 355, fv: 205 },
  { maxThicknessMm: 100, fy: 400, f: 340, fv: 195 },
]

/** 牌号 → 行表。键是规范化后的基牌号（大写、无质量等级后缀）。 */
const STEEL_ROWS: ReadonlyMap<string, readonly SteelRow[]> = new Map([
  ['Q235', ROWS_235],
  ['Q345', ROWS_345],
  ['Q355', ROWS_355],
  ['Q390', ROWS_390],
  ['Q420', ROWS_420],
  ['Q460', ROWS_460],
])

/** 混凝土表（N/mm²，按等级升序）。来源见文件头。 */
const CONCRETE_ROWS: readonly { readonly grade: string; readonly fc: number; readonly ft: number }[] = [
  { grade: 'C20', fc: 9.6, ft: 1.10 },
  { grade: 'C25', fc: 11.9, ft: 1.27 },
  { grade: 'C30', fc: 14.3, ft: 1.43 },
  { grade: 'C35', fc: 16.7, ft: 1.57 },
  { grade: 'C40', fc: 19.1, ft: 1.71 },
  { grade: 'C45', fc: 21.1, ft: 1.80 },
  { grade: 'C50', fc: 23.1, ft: 1.89 },
  { grade: 'C55', fc: 25.3, ft: 1.96 },
  { grade: 'C60', fc: 27.5, ft: 2.04 },
]

const CONCRETE_BY_GRADE: ReadonlyMap<string, ConcreteStrength> = new Map(
  CONCRETE_ROWS.map((row) => [
    row.grade,
    { grade: row.grade, fc: row.fc * MPA, ft: row.ft * MPA },
  ]),
)

/** 钢表允许出现的基牌号，按强度由低到高（也是 `listSteelGrades()` 的顺序）。 */
const STEEL_GRADE_ORDER: readonly string[] = [...STEEL_ROWS.keys()]

/**
 * 把用户写的牌号规范化成基牌号；**这是全插件唯一的钢牌号解析入口**。
 *
 * 允许 `Q355`、`q355`、`Q355B`、`Q355D` 这类常见写法：质量等级后缀 A–E
 * 不影响强度设计值，但拼错（如 `Q356`）**不**做近似匹配，直接查不到。
 *
 * 调用方（`strength-checks.ts` 从材料名取牌号、`capacity-proposals.ts` 从
 * 显式 `gradeByMaterial` 取牌号）必须共用这一份规则：两处各写一个正则，
 * 迟早会出现"同一段文案在一处认得、在另一处认不得"。来源可以不同（材料名是
 * 文案、显式映射是规范标注），但**解析口径只有一份**。
 *
 * 为什么不用"去掉所有非数字再拼 Q"的宽松解析：`Q345B` 与 `Q355` 只差 10 MPa，
 * 宽松解析把 `Q345` 误当成 `Q355` 时，M_pl 会偏大 2.9%，而界面毫无提示。
 */
export function normalizeSteelGrade(grade: string): string | undefined {
  const text = grade.trim().toUpperCase().replace(/\s+/g, '')
  const base = /^Q(235|345|355|390|420|460)[A-E]?$/.exec(text)
  return base?.[1] === undefined ? undefined : `Q${base[1]}`
}

/** 混凝土等级只接受 `C20`–`C60`（大小写不敏感、允许空格）。 */
function normalizeConcreteGrade(grade: string): string {
  return grade.trim().toUpperCase().replace(/\s+/g, '')
}

/**
 * 查钢材强度设计值。
 *
 * @param grade 牌号（`Q355` / `Q355B` / `q355` 均可）。
 * @param thicknessMm 计算点厚度或直径（mm）。省略时按 **≤16 mm 档**取值并置
 *        `thicknessAssumed = true`——**不是保守值**，见文件头。
 * @returns 牌号未知、或厚度超出表范围（>100 mm 或 ≤0）时 `undefined`。
 */
export function steelStrength(grade: string, thicknessMm?: number): SteelStrength | undefined {
  const base = normalizeSteelGrade(grade)
  if (base === undefined) return undefined
  const rows = STEEL_ROWS.get(base)
  if (rows === undefined || rows.length === 0) return undefined

  if (thicknessMm === undefined) {
    const first = rows[0]
    if (first === undefined) return undefined
    return toSteelStrength(base, first, 0, first.maxThicknessMm, true)
  }

  if (!Number.isFinite(thicknessMm) || thicknessMm <= 0 || thicknessMm > 100) return undefined

  // 表的分档是左开右闭：>16 且 ≤40。浮点边界（如 16.0000000001）按实际值
  // 落档，不做"四舍五入到整毫米"——厚度是几何量，舍入会静默换一档强度。
  let lower = 0
  for (const row of rows) {
    if (thicknessMm <= row.maxThicknessMm) {
      return toSteelStrength(base, row, lower, row.maxThicknessMm, false)
    }
    lower = row.maxThicknessMm
  }
  return undefined
}

/**
 * 取**最厚一档**（表范围内强度最低的一行）。
 *
 * 用途：截面给不出板厚（例如只给 `properties` 的复合/多边形截面）时，
 * 用保守档而不是默认的 ≤16 mm 档。`thicknessAssumed` 置 `true`，
 * 调用方必须把"未区分厚度、取保守档"写进输入快照。
 */
export function steelStrengthConservative(grade: string): SteelStrength | undefined {
  const base = normalizeSteelGrade(grade)
  if (base === undefined) return undefined
  const rows = STEEL_ROWS.get(base)
  if (rows === undefined || rows.length === 0) return undefined
  const last = rows[rows.length - 1]
  if (last === undefined) return undefined
  const lower = rows[rows.length - 2]?.maxThicknessMm ?? 0
  return toSteelStrength(base, last, lower, last.maxThicknessMm, true)
}

function toSteelStrength(
  grade: string,
  row: SteelRow,
  lowerMm: number,
  upperMm: number,
  thicknessAssumed: boolean,
): SteelStrength {
  return {
    grade,
    fy: row.fy * MPA,
    f: row.f * MPA,
    fv: row.fv * MPA,
    thicknessRange: [lowerMm, upperMm],
    thicknessAssumed,
  }
}

/** 查混凝土强度设计值；等级未知返回 `undefined`（不猜）。 */
export function concreteStrength(grade: string): ConcreteStrength | undefined {
  return CONCRETE_BY_GRADE.get(normalizeConcreteGrade(grade))
}

/** 列出全部钢牌号（按强度升序，查询与展示共用同一顺序）。 */
export function listSteelGrades(): readonly string[] {
  return STEEL_GRADE_ORDER
}

/** 列出全部混凝土强度等级（升序）。 */
export function listConcreteGrades(): readonly string[] {
  return CONCRETE_ROWS.map((row) => row.grade)
}
