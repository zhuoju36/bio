/**
 * 结构编排的工具表（ADR-0016）。
 *
 * 把 `ctx.structAnalysis` 的编排能力暴露成**模型与脚本可调用**的工具表：
 * `struct.run`（跑一遍）、`struct.check`（规范验算）、`struct.query_result`（查当前结果状态）、
 * `struct.validate`（只读校验当前文档、返回 issues）等。
 *
 * ## 这里**不含**结构计算
 *
 * 检查、派生、选求解器、求解、验算全在编排服务里（ADR-0017 §十）。
 * 本文件只做三件事：
 *
 *  1. **参数校验**——交给工具契约的 DSL（`defineTool` 的参数表）；
 *  2. **结果摘要**——位移/反力是几万个数，模型需要的是"每个工况的最大值"，
 *     而不是整条 `Float64Array`（既塞不下上下文，也没法读）；
 *  3. **可操作错误**——"还没求解"就告诉它先 `struct.run`，"结果过期"就说明
 *     为什么不能拿旧结果凑合；编排层拒绝的消息**原样透传**（并发、工况名拼错、
 *     未登记的验算 id 都已自带修法，改写只会丢信息）。
 *
 * ## 影响面：读工具不需要确认，自动组合生成需要
 *
 * 除 `struct.generate_combinations` 外都只读：`run` 是幂等重算（结果不入文档，
 * ADR-0017 §一），`check` 只读结果，`query_result` 只读状态，`validate` 只读
 * 文档自洽性，`list_combination_generators` 只读注册表——都**不需要确认闸门**。
 *
 * `struct.generate_combinations` 会新增文档里的荷载组合。它走 workbench 的一次
 * 可撤销编辑，但**本包的工具表拿不到宿主的 `DocumentSession`**，这一步不会被
 * 记成宿主的 `struct.undo`；若标 `reversible`，AI 运行时会自动应用，用户事后
 * 没法从应用里撤回。因此按 ADR-0016 §八"用户拿不回来就要确认"，标为
 * `irreversible` 走确认闸门：未确认时 `runTool` 拒绝且文档不变。等宿主把
 * 生成动作接进自己的撤销栈后，才可以把它改回 `reversible`。
 *
 * ## 一条刻意的取舍：不返回原始数组，但**分平动/转动**
 *
 * `cases[].maxDisplacement` / `maxReaction` 只给"绝对值最大的那个分量"及其下标，
 * 并且按 `AnalysisRun.dofs` 拆成 `translation`（m / N）与 `rotation`（rad / N·m）两类。
 * 结果数组是**按自由度扁平排列**的；平动与转动差着量纲，混成一个数交给调用方
 * 等于让每个使用方自己再去猜 `dofs`——工具摘要应当自带量纲，否则它就只是
 * 一条"看起来能用"的原始数据。某一类没有分量（例如 `dofs=3` 的桁架没有转动）时
 * 该字段省略，而不是补一个 0。
 *
 * ## 端力也走同一原则：按"内力类别"给绝对值最大者，并注明分量下标
 *
 * 端力是**逐单元、逐分量**的数组（即使只有一个单元，frame3d 也有 12 个分量），
 * 原样吐出来同样塞不下、也没法读。因此每个工况带两组字段：
 *
 *  - `endForces`：六类内力各一个极值——`axial`（轴力，局部 0/6 取绝对值大者）、
 *    `shearY`（剪力，1/7）、`shearZ`（2/8）、`torsion`（扭矩，3/9）、
 *    `momentY`（端弯矩，4/10）、`momentZ`（5/11）。每项带 `component` 与
 *    `elementId`，**标明用的是哪个分量**；
 *  - `maxBendingMoment` / `maxAxialForce`：改造前就有的两个字段，原样保留
 *    （分别是 4/5/10/11 的绝对最大者、分量 6 的绝对最大者），**向后兼容**。
 *
 * 只给弯矩/轴力不够：抗剪设计要看剪力、抗扭要看扭矩。旧字段之所以不直接扩成
 * 六项，是因为"最大端弯矩"与"绕哪个轴的弯矩"在既有调用方那里是同一个名字，
 * 改语义会让旧结果看起来没变、实际换了含义——新增分组、老字段不动，两者都带
 * 位置，调用方能自己选。
 *
 * **具体的分量含义不在这里猜**：端力表是逐单元带口径的（`bases` / `types`），
 * 摘要经统一入口 `localBasisEndForces` 取端力——线性结果取 `localEndForces`
 * 的局部段、非线性参考工况取 `globalEndForces` 里集中塑性铰的局部段——再对
 * `local + (frame3d | frame3d-plastic)` 的单元按上面十一个分量取极值；其余单元
 * （如 shell4、共旋的全局分量）跳过并在 `elementForcesNote` 里列出，
 * **不把别的口径/单元类型的分量硬标成内力**。
 *
 * ## 质量也要有出口：总量与有质量的自由度数
 *
 * `CaseResult.mass` 是**集中质量数组**（内核 `lumped_mass`：材料密度 × 体积，
 * 每个结点的每个平动方向各存一份，转动方向为 0）。摘要给 `mass.total`（kg）与
 * `mass.activeCount`（非 0 分量的个数）：
 *
 *  - `total` = 沿**分量 0**（第一个平动方向）逐结点求和，**不是**把整条对角阵
 *    加起来——后者会按平动方向数（3D 是 3、2D 是 2）重复计数；
 *  - 缺 `mass` = 求解器没有导出该字段，此时**不给 `mass`、也不在 note 里提"质量"**，
 *    与弹簧反力的缺省语义一致；
 *  - 数组全 0 = 模型没有赋质量（`activeCount: 0`），不是"求解器没给"；
 *  - **组合结果的质量与单工况相同**：质量是模型固有属性，求解器不让它参与组合
 *    的线性叠加（`1.2 恒载 + 1.4 风载` 的组合仍是 5900 kg，不是 2.6 × 5900 kg）。
 *    摘要只是如实读结果里的数组，不会自己按系数缩放。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import { getDocumentTool } from './get-document.ts'
import {
  getDocumentSampleTool,
  getDocumentStatsTool,
  queryDocumentTool,
} from './document-queries.ts'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import {
  firstOutcomeOfKind,
  isEnvelopeCaseResult,
  localBasisEndForces,
  staticResultOf,
  summarizeChecks,
} from '@building-in-one/bio-struct-analysis'
import type {
  CheckResult,
  CheckSummary,
  CaseResult,
  CombinationGeneratorSpec,
  DocumentIssue,
  ElementLocalEndForces,
  EnvelopeCaseResult,
  SolveResult,
  SpectrumOutcome,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisRun,
  CombinationGenerationResult,
  StagedAnalysisRun,
  StagedStageResult,
  StructAnalysisService,
} from '@building-in-one/bio-plugin-struct-workbench'

/* ────────────────────────────── 依赖 ────────────────────────────── */

/**
 * 工具表的依赖：**只要编排服务面**。
 *
 * 刻意不接收文档、注册表或求解器：工具层若自己持有这些东西，
 * "结果对应哪份输入"就会出现第二个答案，而过期判定恰恰只该由编排层回答。
 */
export interface StructToolDeps {
  readonly analysis: StructAnalysisService
}

/* ────────────────────────────── 常量 ────────────────────────────── */

/**
 * 四类分量的单位。
 *
 * 平动与转动是**不同量纲**，不能混在一个数里报：1.5e-3 米与 1.5e-3 弧度
 * 差着数量级。`AnalysisRun.dofs` 让工具层能按 `componentIndex % dofs` 把
 * 分量归到正确的一类，于是每条摘要都自带单位（ADR-0016：摘要要能直接读）。
 */
const DISPLACEMENT_TRANSLATION_UNIT = 'm'
const DISPLACEMENT_ROTATION_UNIT = 'rad'
const REACTION_TRANSLATION_UNIT = 'N'
const REACTION_ROTATION_UNIT = 'N·m'
/** 每个结点前 3 个自由度是平动（`ux/uy/uz`），之后才是转动（`rx/ry/rz`）。 */
const TRANSLATION_DOF_COUNT = 3

/** 错误消息里"先跑一次"的统一说法；两处提示用同一个词，避免模型对不上。 */
const RUN_TOOL = 'struct.run'

/** 反应谱摘要里 X/Y/Z 的展示名（与 IR 的 dir 0/1/2 一一对应）。 */
const SPECTRUM_DIR_NAMES = ['X', 'Y', 'Z'] as const

/** 容量提案工具名；错误消息与定义处用同一份。 */
const CAPACITY_TOOL_NAME = 'struct.capacity'

/** 阶段化求解工具名。 */
const RUN_STAGED_TOOL = 'struct.run_staged'

/** 文档校验工具名（错误文案与定义处用同一份）。 */
const VALIDATE_TOOL = 'struct.validate'

/**
 * `struct.validate` 最多回多少条 issues。
 *
 * 一份被批量改坏的文档可能有几百条 error；全塞进上下文既挤掉后续推理，
 * 也读不出重点。200 条足以覆盖"先修哪几类"的决策，其余用 `truncated` +
 * `total` 如实说明，不把截断伪装成"只有这些"。
 */
const VALIDATE_ISSUE_LIMIT = 200

/* ────────────────────────────── 极值摘要 ────────────────────────────── */

/** 一个分量极值：下标原样给出（便于回到原始数组核对），单位由分类决定。 */
interface ComponentExtremum {
  readonly value: number
  readonly componentIndex: number
}

/** 按量纲拆开的极值；某类没有分量时省略（模型没有转动自由度就没有 rotation）。 */
interface ExtremumPair {
  readonly translation?: ComponentExtremum
  readonly rotation?: ComponentExtremum
}

/** 极值的求取结果：要么给出各类极值，要么给出**为什么给不出**。 */
interface ExtremumResult {
  readonly extrema?: ExtremumPair
  /** 缺数组 / 空数组 / 长度与 dofs 不符 / 含非有限值时的可读原因。 */
  readonly problem?: string
}

/**
 * 求扁平结果数组里**平动与转动各自**绝对值最大的分量。
 *
 * 结果数组按自由度扁平排列（`values[i * dofs + k]` 是第 i 个结点的第 k 个分量），
 * 因此要按 `dofs` 取模来分类：`模 < 3` 是平动，`>= 3` 是转动。
 *
 * 四条刻意规则：
 *
 *  - **缺数组与空数组都要说明**，不能当成 0：0 是一个合法位移
 *    （完全约束的结点），"没算"与"不动"必须可区分；
 *  - **长度不是 `dofs` 的整数倍时不猜**：数组被截断或 layout 不同时，
 *    按下标归类会读到别的结点/别的量纲，宁可整项不给，也不给一个错位的数；
 *  - 出现 `NaN` / `Infinity` 时**不给极值**：数组里混入非有限值说明结果本身
 *    不可信，跳过它再报一个"看起来正常"的最大值，等于把坏结果洗白；
 *  - 越界下标不读（`noUncheckedIndexedAccess` 已要求判 `undefined`），
 *    畸形数组宁可少读一个分量，也不抛 TypeError。
 */
function splitMaxAbsComponent(
  values: Float64Array | undefined | null,
  dofs: number,
  label: '位移' | '反力',
): ExtremumResult {
  if (values === undefined || values === null) {
    return { problem: `该工况没有${label}结果（求解器未返回数组）` }
  }
  if (values.length === 0) {
    return { problem: `${label}数组为空` }
  }
  if (!Number.isInteger(dofs) || dofs < 1) {
    return {
      problem: `结果的每结点自由度 dofs=${String(dofs)} 非法，无法把${label}分量分成平动/转动`,
    }
  }
  if (values.length % dofs !== 0) {
    return {
      problem:
        `${label}数组长度 ${values.length} 不是每结点自由度 dofs=${dofs} 的整数倍，` +
        '按下标归类会错位，因此不给出最大值',
    }
  }

  let translation: ComponentExtremum | undefined
  let rotation: ComponentExtremum | undefined
  let nonFinite = 0
  for (let position = 0; position < values.length; position++) {
    const value = values[position]
    if (value === undefined) continue
    if (!Number.isFinite(value)) {
      nonFinite += 1
      continue
    }
    const magnitude = Math.abs(value)
    if (position % dofs < TRANSLATION_DOF_COUNT) {
      // `>` 而不是 `>=`：同一量级时保留**先出现**的分量，输出稳定、可复现。
      if (translation === undefined || magnitude > translation.value) {
        translation = { value: magnitude, componentIndex: position }
      }
    } else if (rotation === undefined || magnitude > rotation.value) {
      rotation = { value: magnitude, componentIndex: position }
    }
  }

  if (nonFinite > 0) {
    return {
      problem: `${label}数组含 ${nonFinite} 个非有限值（NaN/Infinity），结果本身不可信，不给出最大值`,
    }
  }
  if (translation === undefined && rotation === undefined) {
    return { problem: `${label}数组没有可用的有限数值` }
  }
  return {
    extrema: {
      ...(translation === undefined ? {} : { translation }),
      ...(rotation === undefined ? {} : { rotation }),
    },
  }
}

/** 给极值补上它所属量纲的单位。 */
function withUnit(extremum: ComponentExtremum, unit: string): { value: number; componentIndex: number; unit: string } {
  return { value: extremum.value, componentIndex: extremum.componentIndex, unit }
}

/** 把极值对投影成输出字段；两类都没有时返回 `undefined`（省略该字段 + note 说明原因）。 */
function toExtremumSummary(
  result: ExtremumResult,
  translationUnit: string,
  rotationUnit: string,
): { translation?: { value: number; componentIndex: number; unit: string }; rotation?: { value: number; componentIndex: number; unit: string } } | undefined {
  const extrema = result.extrema
  if (extrema === undefined) return undefined
  if (extrema.translation === undefined && extrema.rotation === undefined) return undefined
  return {
    ...(extrema.translation === undefined
      ? {}
      : { translation: withUnit(extrema.translation, translationUnit) }),
    ...(extrema.rotation === undefined ? {} : { rotation: withUnit(extrema.rotation, rotationUnit) }),
  }
}

/* ────────────────────────── 弹簧反力极值摘要 ────────────────────────── */

/**
 * 一个弹簧反力极值：值 + 结点 + 分量 + 单位。
 *
 * `value` 保留**符号**，与位移/反力摘要只报绝对值不同：`springForces = k·u`，
 * 弹簧受压还是受拉本身就是设计信息（且与 `reactions` 反号），抹掉符号等于再丢一层口径。
 */
interface SpringExtremum {
  readonly value: number
  /** 结点序号（1 起）；摘要总能从扁平下标算出，但按契约保持可选。 */
  readonly node?: number
  readonly component: number
  readonly unit: 'N' | 'N·m'
}

/** 弹簧反力摘要：`activeCount` 必有；`max` 只在确有非零分量时给。 */
interface SpringSummary {
  readonly max?: SpringExtremum
  readonly activeCount: number
}

/** 弹簧反力摘要结果：要么给出摘要，要么给出**为什么给不出**。 */
interface SpringResult {
  readonly summary?: SpringSummary
  readonly problem?: string
}

/**
 * 弹簧反力摘要：绝对值最大的弹簧力 + 参与的弹簧自由度个数。
 *
 * 与位移/反力同一套"只给极值 + 位置"原则，但有两条**必须单独区分**的语义：
 *
 *  - **缺 `springForces` ≠ 模型里没有弹簧**：缺省表示求解器没有导出该字段
 *    （旧产物 / 替身模块），此时**不给 `spring`、也不写任何 note**——把"没算"
 *    写成"没弹簧"是最危险的静默错误，而这种区分只能靠"字段缺省"表达；
 *    （端力摘要对 `localEndForcesOmission` 也是同一思路。）
 *  - **数组全 0 = 没有参与受力的弹簧自由度**：给 `activeCount: 0` 且不给 `max`。
 *
 * 另外三条沿用现有极值摘要的规矩：
 *  - 长度不是 `dofs` 的整数倍时不猜：`node` / `component` 会整体错位，
 *    宁可整项不给，也不给一组对不上的位置；
 *  - 含 `NaN` / `Infinity` 时不给摘要：结果本身不可信，跳过它再报一个
 *    "看起来正常"的最大值，等于把坏结果洗白；
 *  - `>` 而不是 `>=`：并列时保留**先出现**者，输出稳定可复现。
 *
 * `node` 是**结点序号**（1 起，按结果数组的自由度分块：
 * `(node − 1)·dofs + component`），`component` 是该结点内的分量号
 * （0/1/2 平动、3/4/5 转动），单位随分量取 N / N·m（与 `Support.springs` 一致）。
 */
function summarizeSpringForces(
  springForces: Float64Array | undefined | null,
  dofs: number,
): SpringResult {
  if (springForces === undefined || springForces === null) {
    // 缺字段 = 求解器没导出（不是"没有弹簧"）：不给 spring、也不写 note。
    // 这个区分是整个摘要里最容易被写错的一处，所以单独留在这里说明。
    return {}
  }
  if (springForces.length === 0) {
    // 数组存在但为空：不能当成"没有弹簧"（那会把畸形结果洗成结论），给可读原因。
    return {
      problem:
        '弹簧反力数组为空，无法判断模型里有没有弹簧支座' +
        '（注意：缺这个字段才表示"求解器未返回"，两者不能混为一谈）',
    }
  }
  if (!Number.isInteger(dofs) || dofs < 1) {
    return {
      problem: `结果的每结点自由度 dofs=${String(dofs)} 非法，无法把弹簧反力分到结点/分量`,
    }
  }
  if (springForces.length % dofs !== 0) {
    return {
      problem:
        `弹簧反力数组长度 ${springForces.length} 不是每结点自由度 dofs=${dofs} 的整数倍，` +
        '按自由区分块会把 node/component 标错，因此不给出弹簧反力摘要',
    }
  }

  let max: { readonly value: number; readonly position: number } | undefined
  let activeCount = 0
  let nonFinite = 0
  for (let position = 0; position < springForces.length; position++) {
    const value = springForces[position]
    if (value === undefined) continue
    if (!Number.isFinite(value)) {
      nonFinite += 1
      continue
    }
    // `value === 0` 同时排除 +0 与 −0：没有弹簧力的自由度不算"参与"。
    if (value === 0) continue
    activeCount += 1
    if (max === undefined || Math.abs(value) > Math.abs(max.value)) {
      max = { value, position }
    }
  }

  if (nonFinite > 0) {
    return {
      problem:
        `弹簧反力数组含 ${nonFinite} 个非有限值（NaN/Infinity），结果本身不可信，` +
        '不给出弹簧反力摘要',
    }
  }
  if (max === undefined) {
    // 全 0：模型里没有参与受力的弹簧自由度。这是**结论**，不是"求解器没给"。
    return { summary: { activeCount: 0 } }
  }
  const component = max.position % dofs
  return {
    summary: {
      max: {
        value: max.value,
        node: Math.floor(max.position / dofs) + 1,
        component,
        unit: component < TRANSLATION_DOF_COUNT ? REACTION_TRANSLATION_UNIT : REACTION_ROTATION_UNIT,
      },
      activeCount,
    },
  }
}

/* ────────────────────────────── 质量摘要 ────────────────────────────── */

/** 质量摘要：总量（kg）+ 有质量的自由度数。 */
interface MassSummary {
  readonly total: number
  readonly activeCount: number
}

/** 质量摘要结果：要么给出摘要，要么给出**为什么给不出**。 */
interface MassResult {
  readonly summary?: MassSummary
  readonly problem?: string
}

/**
 * 质量数组摘要：物理总质量 + 有质量的自由度个数。
 *
 * ## `total` 为什么是"分量 0 逐结点求和"，而不是整条对角阵求和
 *
 * `CaseResult.mass` 是 femrs 的**集中质量对角阵**（`lumped_mass`：材料密度 ×
 * 体积）。它对每个结点的**每个平动方向各存一份完整质量**（3D 单元每端
 * `m/2`，分到 3 个平动分量；转动分量为 0）。所以：
 *
 *  - `Σ mass[dof]` 会按平动方向数重复计数：3D 是 3 倍、2D 是 2 倍；
 *  - 只沿**分量 0**（每个结点的第一个平动方向）求和，恰好等于
 *    `Σ density · V`——定集中质量时每个方向都分到同一份质量。
 *
 * 这个口径对 frame3d / frame2d / truss / shell4 / 平面连续体都成立（内核的
 * `lumped_mass` 在每个平动方向上等分）。
 *
 * **组合结果的质量与单工况相同**：质量是模型的固有属性（材料密度 × 体积），
 * 求解器不让它参与组合的线性叠加（`1.2 恒载 + 1.4 风载` 的组合仍报 5900 kg，
 * 而**不是** 2.6 × 5900 kg）。摘要只读结果里的数组，不自己乘组合系数——
 * 若某求解器仍给出被缩放的组合质量，那是求解器的问题，必须在求解层修，
 * 摘要不会替它"猜"回原值（那会让摘要与结果数组脱节）。
 *
 * ## 三条与弹簧反力相同的缺省/畸形规矩
 *
 *  - **缺 `mass` ≠ 模型没有质量**：缺省表示求解器没有导出该字段，此时不给
 *    `mass`、也**不在 note 里提"质量"**——把"没算"写成"没质量"是最危险的
 *    静默错误；
 *  - **数组全 0 = 模型没有赋质量**：给 `{ total: 0, activeCount: 0 }`（这是
 *    结论，不是"求解器没给"）；
 *  - **空数组 / 长度与 dofs 不成整块 / 含非有限值时不猜**：给可读原因，
 *    并拒绝把错位或坏值洗成一个"看起来正常"的总质量。
 */
function summarizeMass(mass: Float64Array | undefined | null, dofs: number): MassResult {
  if (mass === undefined || mass === null) {
    // 缺字段 = 求解器没导出（不是"没有质量"）：不给 mass、也不写 note。
    return {}
  }
  if (mass.length === 0) {
    return {
      problem:
        '质量数组为空，无法判断模型有没有质量' +
        '（注意：缺这个字段才表示"求解器未返回"，两者不能混为一谈）',
    }
  }
  if (!Number.isInteger(dofs) || dofs < 1) {
    return {
      problem: `结果的每结点自由度 dofs=${String(dofs)} 非法，无法把质量数组分到结点/分量`,
    }
  }
  if (mass.length % dofs !== 0) {
    return {
      problem:
        `质量数组长度 ${mass.length} 不是每结点自由度 dofs=${dofs} 的整数倍，` +
        '按自由区分块会把分量 0 标错，因此不给出质量摘要',
    }
  }

  let total = 0
  let activeCount = 0
  let nonFinite = 0
  for (let position = 0; position < mass.length; position++) {
    const value = mass[position]!
    if (!Number.isFinite(value)) {
      nonFinite += 1
      continue
    }
    // `value === 0` 同时排除 +0 与 −0：没有质量的自由度不算"参与"。
    if (value === 0) continue
    activeCount += 1
    // 只累加分量 0（每个结点的第一个平动方向），见上文"为什么不是整条对角阵"。
    if (position % dofs === 0) total += value
  }

  if (nonFinite > 0) {
    return {
      problem:
        `质量数组含 ${nonFinite} 个非有限值（NaN/Infinity），结果本身不可信，` +
        '不给出质量摘要',
    }
  }
  return { summary: { total, activeCount } }
}

/* ────────────────────────────── 端力极值摘要 ────────────────────────────── */

/** frame3d 的单元类型标识（摘要只对它按六类内力的分量表取端力极值）。 */
const FRAME3D_TYPE = 'frame3d'

/** 集中塑性铰的单元类型标识：局部 12 元组，与 frame3d 同分量语义。 */
const FRAME3D_PLASTIC_TYPE = 'frame3d-plastic'

/** 能否按 frame3d 的局部 12 元组分量下标做端力摘要。 */
function isFrame3dLocalType(type: string): boolean {
  return type === FRAME3D_TYPE || type === FRAME3D_PLASTIC_TYPE
}

/**
 * frame3d 的局部端力元组长度：每端 `[u, v, w, rx, ry, rz]`，共 12。
 *
 * 工具层**不**对其它长度硬套这组下标：段长不是 12 时给不出端力极值并说明原因
 * （宁可缺一项，也不把别的单元类型的分量标成轴力/剪力/扭矩/弯矩）。
 */
const FRAME3D_END_FORCE_COMPONENTS = 12

/** frame3d 的端弯矩分量下标：i 端绕局部 v/w（4/5）、j 端绕局部 v/w（10/11）。 */
const FRAME3D_BENDING_COMPONENT_INDICES = [4, 5, 10, 11] as const

/**
 * frame3d 的轴力分量下标取 **6**（j 端），这是旧的 `maxAxialForce` 口径。
 *
 * 内核约定 `N = −local[0] = +local[6]`（拉正）；`|local[6]| === |local[0]|`，
 * 按绝对值取最大时两者等价，取 6 是为了让摘要直接给出**拉正**的符号。
 */
const FRAME3D_AXIAL_COMPONENT_INDEX = 6

/** 轴力的 i 端分量：新的 `endForces.axial` 要拿它和 6 比绝对值（见下文）。 */
const FRAME3D_AXIAL_I_COMPONENT_INDEX = 0

/** 弯矩与轴力的单位（工具摘要自带量纲，不让调用方猜）。 */
const BENDING_MOMENT_UNIT = 'N·m'
const AXIAL_FORCE_UNIT = 'N'

/**
 * 一个内力分量的极值：值 + 它在 12 元组里的下标 + 所属单元。
 *
 * 与端弯矩的旧字段（`EndForceExtremum`）分开放：旧字段叫 `componentIndex`，
 * 新分组按契约叫 `component`。名字不同不是笔误——旧字段已经在调用方那里
 * 固定下来了，改名字就是破坏兼容。
 */
interface InternalForceExtremum {
  readonly value: number
  readonly component: number
  readonly elementId: number
  readonly unit: 'N' | 'N·m'
}

/** 六类内力的极值；某一类在该工况里连一个可摘要单元都没有时才缺省（几乎不会发生）。 */
interface InternalForceExtrema {
  readonly axial?: InternalForceExtremum
  readonly shearY?: InternalForceExtremum
  readonly shearZ?: InternalForceExtremum
  readonly torsion?: InternalForceExtremum
  readonly momentY?: InternalForceExtremum
  readonly momentZ?: InternalForceExtremum
}

/**
 * 一类内力在 frame3d 局部 12 元组里对应的分量下标。
 *
 * 每类都**同时给 i 端与 j 端**：单元力平衡保证两端的力等值反号，但端弯矩是
 * 各自截面的值（差一个剪力 × 跨度）；轴力在有轴向分布荷载时也可能两端不等。
 * 因此不能只读一端，必须两端都参与绝对最大值的比较。
 *
 * `axial` 先比 6 再比 0：两者数值通常等值反号，`>` 保留先出现者，于是并列时
 * 仍取 6（内核约定**拉正**），与旧字段 `maxAxialForce` 的符号口径一致。
 */
const INTERNAL_FORCE_GROUPS: readonly {
  readonly key: keyof InternalForceExtrema
  readonly components: readonly number[]
  readonly unit: 'N' | 'N·m'
}[] = [
  {
    key: 'axial',
    components: [FRAME3D_AXIAL_COMPONENT_INDEX, FRAME3D_AXIAL_I_COMPONENT_INDEX],
    unit: AXIAL_FORCE_UNIT,
  },
  // 剪力：i 端沿局部 y / z 是 1 / 2，j 端是 7 / 8。
  { key: 'shearY', components: [1, 7], unit: AXIAL_FORCE_UNIT },
  { key: 'shearZ', components: [2, 8], unit: AXIAL_FORCE_UNIT },
  // 扭矩：`T = −local[3] = +local[9]`，两端等值反号，取绝对最大。
  { key: 'torsion', components: [3, 9], unit: BENDING_MOMENT_UNIT },
  // 端弯矩：i 端 4/5、j 端 10/11（绕局部 y / z）。
  { key: 'momentY', components: [4, 10], unit: BENDING_MOMENT_UNIT },
  { key: 'momentZ', components: [5, 11], unit: BENDING_MOMENT_UNIT },
]

/** 一个端力分量的极值：值 + 它在 12 元组里的下标 + 所属单元。 */
interface EndForceExtremum {
  readonly value: number
  readonly componentIndex: number
  readonly elementId: number
  readonly unit: string
}

/** 端力极值的求取结果：要么给出极值，要么给出原因。 */
interface EndForceSummary {
  /** 旧字段（向后兼容）：4/5/10/11 的绝对最大者。 */
  readonly maxBendingMoment?: EndForceExtremum
  /** 旧字段（向后兼容）：分量 6 的绝对最大者（拉正）。 */
  readonly maxAxialForce?: EndForceExtremum
  /** 新增：六类内力各自的绝对最大者（每类都带分量下标，标明用的是 0 还是 6、i 端还是 j 端）。 */
  readonly extrema?: InternalForceExtrema
  /** 给不出端力极值时的可读原因（求解器没给、组合整条跳过、分量长度不认得……）。 */
  readonly problem?: string
  /** 给得出极值、但有单元因口径/类型被跳过时的说明（跳过不等于通过）。 */
  readonly note?: string
}

/**
 * 端力数组里"六类内力各自的绝对最大值"，外加两个向后兼容的旧字段。
 *
 * 与位移/反力的摘要同一套原则（见文件头）：只给极值 + 位置，不吐整条数组。
 * 几条刻意规则：
 *
 *  - **缺端力与端力为零要分开**：两个来源都没有可做局部元组解释的段时不给极值
 *    并说明原因，绝不补 0（0 是一个合法的内力值）；
 *  - **端力有两个来源**：线性结果在 `localEndForces`、非线性参考工况在
 *    `globalEndForces`。集中塑性铰的端力在后者、但 `bases=local`（局部 12 元组），
 *    摘要必须能读到它——只读 `localEndForces` 会把它误报成"没有端力"；
 *  - **逐单元看口径/类型**：统一入口已过滤全局分量段；这里只对
 *    `types[i] ∈ {frame3d, frame3d-plastic}` 的单元按 {@link INTERNAL_FORCE_GROUPS}
 *    的分量取极值；其余单元（如 shell4、共旋）跳过并在 `note` 里列出来。
 *    **不假设整表都是局部 12 元组**；
 *  - **畸形 CSR / 口径标记不猜**：统一入口已经拒绝结构不可信的来源；这里仍逐段
 *    检查段长与有限值，不按下标硬读——读错的量纲比缺一项更糟。
 *
 * 选取规则是 `>`（不是 `>=`）：并列时保留**先出现**的分量，输出稳定可复现。
 * 旧字段 `maxBendingMoment`（4/5/10/11 的绝对最大者）与 `maxAxialForce`
 * （分量 6，拉正）的算法**一点没改**：新分组是加法，不是替换。
 */
function summarizeEndForces(caseResult: CaseResult): EndForceSummary {
  // 统一入口：localEndForces 的局部段 + globalEndForces 里塑性铰的局部段，
  // 过滤全局分量并按 elementId 合并（详见 solver.ts 的 localBasisEndForces）。
  const access = localBasisEndForces(caseResult)
  const endForces = access.table
  if (endForces === undefined) {
    const omission = caseResult.localEndForcesOmission
    return {
      problem:
        '该工况没有局部端力（localEndForces 与 globalEndForces 里都没有可做局部元组解释的段），' +
        '给不出轴力/剪力/扭矩/端弯矩极值' +
        (access.missing === undefined ? '' : `：${access.missing}`) +
        (omission === undefined ? '' : `；${omission.reason}`),
    }
  }

  const { values, offsets, elementIds, bases, types } = endForces
  const elementCount = elementIds.length

  let maxBendingMoment: EndForceExtremum | undefined
  let maxAxialForce: EndForceExtremum | undefined
  // 六类内力的累加器；`InternalForceExtrema` 的字段全可选，只在确有可摘要单元时填充。
  const extrema: {
    axial?: InternalForceExtremum
    shearY?: InternalForceExtremum
    shearZ?: InternalForceExtremum
    torsion?: InternalForceExtremum
    momentY?: InternalForceExtremum
    momentZ?: InternalForceExtremum
  } = {}
  // 被统一入口过滤掉的段（全局节点分量、两表冲突段）：原因原样带进摘要，
  // 保证工具与结果层（应力/包络）对同一份结果给出同一套解释。
  // 已经被摘要的单元不再列进 skipped：两表同时存在时（理论上不该有），同一 id
  // 可能在 localEndForces 标 global、又在 globalEndForces 标 local，统一入口会
  // 把后者收进表——对摘要来说"有数值"才是结论。
  const summarizedIds = new Set<number>()
  // 非 frame3d 类型（壳 / 共旋 / 桁架）的单元跳过原因；与统一入口过滤的原因一起汇总。
  const tableSkips: string[] = []

  for (let elementIndex = 0; elementIndex < elementCount; elementIndex++) {
    // 布局由统一入口保证：offsets.length === elementCount + 1、末元素 = values.length，
    // 下面的下标都在界内；`!` 只为收窄 noUncheckedIndexedAccess。
    const start = offsets[elementIndex]!
    const end = offsets[elementIndex + 1]!
    const elementId = elementIds[elementIndex]!
    const elementType = types[elementIndex]!
    if (!isFrame3dLocalType(elementType)) {
      // 跳过是**有意的**：梁板混合是常态，整表拒绝会让端力摘要不可用；
      // 但跳过必须可见（见 `note`），不能悄悄把板/共旋的分量当成梁的内力。
      tableSkips.push(
        `单元 ${String(elementId)}（类型「${elementType}」、口径「${bases[elementIndex]!}」）：` +
          '该单元类型的分量含义与 frame3d 不同，不能按 0/1/2/3/4/5/6/7/8/9/10/11 号分量取极值',
      )
      continue
    }
    summarizedIds.add(elementId)
    if (end - start !== FRAME3D_END_FORCE_COMPONENTS) {
      return {
        problem:
          `单元 ${String(elementId)} 是 frame3d / frame3d-plastic 局部端力，但有 ${end - start} 个分量，` +
          `不是 ${FRAME3D_END_FORCE_COMPONENTS} 个；分量含义无法确定，` +
          '因此不给出轴力/剪力/扭矩/端弯矩极值（不按下标硬猜）',
      }
    }

    // 六类内力合起来正好覆盖 12 个分量里的 0..11。先整体查一遍有限值：
    // 只要有一个分量是 NaN/Infinity，这份端力就不可信，整项不给。这比旧实现更
    // 严格（旧实现只检查当时读取的 4/5/10/11 与 6），但"同一条端力里混着坏值"
    // 本就不该被摘成一份看起来正常的内力表。
    for (let componentIndex = 0; componentIndex < FRAME3D_END_FORCE_COMPONENTS; componentIndex++) {
      if (!Number.isFinite(values[start + componentIndex]!)) {
        return {
          problem: `端力含非有限值（单元 ${String(elementId)} 分量 ${componentIndex}），不给出端力极值`,
        }
      }
    }

    // 旧字段：端弯矩（4/5/10/11）与轴力（6）——算法保持原样。
    for (const componentIndex of FRAME3D_BENDING_COMPONENT_INDICES) {
      const value = values[start + componentIndex]!
      if (maxBendingMoment === undefined || Math.abs(value) > Math.abs(maxBendingMoment.value)) {
        maxBendingMoment = { value, componentIndex, elementId, unit: BENDING_MOMENT_UNIT }
      }
    }
    const axial = values[start + FRAME3D_AXIAL_COMPONENT_INDEX]!
    if (maxAxialForce === undefined || Math.abs(axial) > Math.abs(maxAxialForce.value)) {
      maxAxialForce = {
        value: axial,
        componentIndex: FRAME3D_AXIAL_COMPONENT_INDEX,
        elementId,
        unit: AXIAL_FORCE_UNIT,
      }
    }

    // 新分组：逐类在 i/j 两端（分量表）里取绝对最大，`>` 保留先出现者。
    for (const group of INTERNAL_FORCE_GROUPS) {
      for (const componentIndex of group.components) {
        const value = values[start + componentIndex]!
        const best = extrema[group.key]
        if (best === undefined || Math.abs(value) > Math.abs(best.value)) {
          extrema[group.key] = {
            value,
            component: componentIndex,
            elementId,
            unit: group.unit,
          }
        }
      }
    }
  }

  // 去掉句末句号：下面会用「；」拼接并统一补句号，否则会出现「。。」。
  const filteredSkips = access.skipped
    .filter((skip) => !summarizedIds.has(skip.elementId))
    .map((skip) => skip.reason.replace(/。$/, ''))
  const skipped = [...filteredSkips, ...tableSkips]

  if (maxBendingMoment === undefined && maxAxialForce === undefined) {
    return {
      problem:
        '端力表里没有可摘要的局部 12 元组单元，给不出轴力/剪力/扭矩/端弯矩极值：' +
        (skipped.length === 0
          ? '端力表为空。'
          : `已跳过 ${skipped.length} 个不能按局部 12 元组解释的单元：${skipped.join('；')}。`) +
        '全局节点分量或其它单元类型不能用 frame3d 的分量下标解释。',
    }
  }

  return {
    ...(maxBendingMoment === undefined ? {} : { maxBendingMoment }),
    ...(maxAxialForce === undefined ? {} : { maxAxialForce }),
    // 只要摘过一个单元，六类就全部有值（每类都会在第一个单元上初始化）；
    // 仍按"有值才给"的写法，避免把空对象当成"没有内力"的断言。
    ...(Object.keys(extrema).length === 0 ? {} : { extrema }),
    ...(skipped.length === 0
      ? {}
      : {
          note:
            `已跳过 ${skipped.length} 个不能按局部 12 元组解释的单元：${skipped.join('；')}。` +
            '内力极值（轴力/剪力/扭矩/双向弯矩）只统计局部坐标下的 frame3d / frame3d-plastic 分量',
        }),
  }
}

/** 一个工况的摘要。字段缺省 = "给不出"，原因写在 `note` / `elementForcesNote` 里。 */
interface ExtremumSummary {
  translation?: { value: number; componentIndex: number; unit: string }
  rotation?: { value: number; componentIndex: number; unit: string }
}

interface CaseSummary {
  caseName: string
  maxDisplacement?: ExtremumSummary
  maxReaction?: ExtremumSummary
  spring?: SpringSummary
  endForces?: InternalForceExtrema
  mass?: MassSummary
  maxBendingMoment?: EndForceExtremum
  maxAxialForce?: EndForceExtremum
  note?: string
  /** 给不出端力极值的原因。与位移/反力的 `note` 分开：两类结论互不掩盖。 */
  elementForcesNote?: string
}

/**
 * 结果里的**静力类**结果（位移 / 反力 / 端力）——工具摘要是按它逐条归纳的。
 *
 * v4 的 `cases` 是按类型判别的联合（ADR-0024 §1）：模态 / 屈曲 / 时程 / 反应谱 /
 * 阶段结果没有"某条工况的位移场"，不能混进静力摘要（否则会读到 undefined 然后
 * 补 0）。这里只挑出静力类结果，其余由各自的摘要函数处理。
 *
 * **组合也在 `combinations` 里**（ADR-0024 §2）：组合没有"工况状态"、不能被续算，
 * 但对工具输出而言它和静力工况一样是一条可摘要的结果。旧形状把它们混在 `cases`，
 * 用户可见的"逐工况摘要"一直包含组合；v4 拆分后必须显式合并回来，否则
 * "未指定 caseName 时覆盖全部工况与组合"会静默少掉组合。
 *
 * 顺序：工况在前、组合在后（与旧 `solve()` 的追加顺序一致）。
 */
function staticCasesOf(result: SolveResult): Readonly<Record<string, CaseResult>> {
  const cases: Record<string, CaseResult> = {}
  for (const [caseName, outcome] of Object.entries(result.cases ?? {})) {
    const staticResult = staticResultOf(outcome)
    if (staticResult !== undefined) cases[caseName] = staticResult
  }
  for (const [combinationName, combination] of Object.entries(result.combinations ?? {})) {
    // ADR-0075 的含 RSA 组合是双值包络：不能在这里当单值 CaseResult 读
    // （否则会读到不存在的单值位移/端力）；由 `envelopeSummariesOf` 单独给出
    // min/max/governing 三支摘要。
    if (isEnvelopeCaseResult(combination)) continue
    cases[combinationName] = combination
  }
  return cases
}

/**
 * 逐工况归纳摘要。
 *
 * 工况顺序按 `SolveResult.cases` 的键序（求解器给的顺序）：编排层没有重排，
 * 工具层也不该重排——"同一个模型两次导出的工况顺序不同"会让 diff 失去意义。
 */
function summarizeCases(run: AnalysisRun): readonly CaseSummary[] {
  // 类型上 `cases` 必有；第三方求解器的畸形结果不保证，退化成"没有工况"
  // 而不是 `Object.entries(null)` 的 TypeError。
  const cases = staticCasesOf(run.result)
  const summaries: CaseSummary[] = []

  for (const [caseName, caseResult] of Object.entries(cases)) {
    const displacement = splitMaxAbsComponent(caseResult.displacements, run.dofs, '位移')
    const reaction = splitMaxAbsComponent(caseResult.reactions, run.dofs, '反力')
    const maxDisplacement = toExtremumSummary(
      displacement,
      DISPLACEMENT_TRANSLATION_UNIT,
      DISPLACEMENT_ROTATION_UNIT,
    )
    const maxReaction = toExtremumSummary(
      reaction,
      REACTION_TRANSLATION_UNIT,
      REACTION_ROTATION_UNIT,
    )
    const spring = summarizeSpringForces(caseResult.springForces, run.dofs)
    const mass = summarizeMass(caseResult.mass, run.dofs)
    const problems = [displacement.problem, reaction.problem, spring.problem, mass.problem].filter(
      (problem): problem is string => problem !== undefined,
    )
    const endForces = summarizeEndForces(caseResult)
    const endForcesNote = endForces.problem ?? endForces.note

    summaries.push({
      caseName,
      ...(maxDisplacement === undefined ? {} : { maxDisplacement }),
      ...(maxReaction === undefined ? {} : { maxReaction }),
      ...(spring.summary === undefined ? {} : { spring: spring.summary }),
      ...(endForces.extrema === undefined ? {} : { endForces: endForces.extrema }),
      ...(mass.summary === undefined ? {} : { mass: mass.summary }),
      ...(endForces.maxBendingMoment === undefined
        ? {}
        : { maxBendingMoment: endForces.maxBendingMoment }),
      ...(endForces.maxAxialForce === undefined ? {} : { maxAxialForce: endForces.maxAxialForce }),
      ...(problems.length === 0 ? {} : { note: problems.join('；') }),
      ...(endForcesNote === undefined ? {} : { elementForcesNote: endForcesNote }),
    })
  }

  return summaries
}

/* ────────────────────────── 反应谱幅值摘要（ADR-0075） ────────────────────────── */

/** 反应谱幅值的固定语义说明：所有出口都要带上，避免被误读成带符号静力结果。 */
const SPECTRUM_AMPLITUDE_SEMANTICS =
  '幅值、无符号：位移与端力/反力都是模态及方向组合后的正幅值；' +
  '不对应任何单一时刻或方向，不能当作带符号静力结果使用。'

interface SpectrumAmplitudeOmissionSummary {
  readonly quantity: 'end-forces' | 'reactions'
  readonly reason: string
  readonly elementId?: number
  readonly type?: string
}

interface SpectrumAmplitudeSummary {
  readonly semantics: string
  /** 端力幅值（无符号）六类极值；缺省 = 给不出（原因见 endForcesNote / omissions）。 */
  readonly endForces?: InternalForceExtrema
  readonly endForcesNote?: string
  readonly reactions?: {
    readonly max?: { readonly value: number; readonly dof: number; readonly unit: string }
    readonly activeCount: number
    readonly validDofCount: number
  }
  readonly reactionsNote?: string
  readonly omissions: readonly SpectrumAmplitudeOmissionSummary[]
}

/**
 * 反应谱正幅值端力 / 反力 → AI 摘要。
 *
 * 摘要只给极值（同静力摘要：不吐整条数组），但必须明确：
 *  - 这些数值是**幅值、无符号**；端力分量下标只用于定位原始 12 元组分量，
 *    不代表拉压/正负；反力只统计有效自由度（`reactionDofs` / 省略的 DOF 不算 0）；
 *  - 内核未提供某类幅值时，原因进入 `omissions`，**不**补空数组或 0。
 */
function spectrumAmplitudeSummaryOf(
  spectrum: SpectrumOutcome,
  dofs: number,
): SpectrumAmplitudeSummary {
  const amplitude = (spectrum as unknown as {
    readonly amplitude?: SpectrumOutcome['amplitude']
  }).amplitude
  const omissions: SpectrumAmplitudeOmissionSummary[] = []
  const pushOmission = (omission: SpectrumAmplitudeOmissionSummary): void => {
    if (
      omissions.some(
        (existing) =>
          existing.quantity === omission.quantity &&
          existing.reason === omission.reason &&
          existing.elementId === omission.elementId &&
          existing.type === omission.type,
      )
    ) {
      return
    }
    omissions.push(omission)
  }
  if (amplitude === undefined) {
    const reason =
      '该反应谱结果缺少 amplitude（旧版本或求解器未提供正幅值端力/反力）；不按 0 补。'
    pushOmission({ quantity: 'end-forces', reason })
    pushOmission({ quantity: 'reactions', reason })
    return {
      semantics: SPECTRUM_AMPLITUDE_SEMANTICS,
      endForcesNote: '端力幅值未提供：' + reason,
      reactionsNote: '反力幅值未提供：' + reason,
      omissions,
    }
  }
  for (const omission of Array.isArray(amplitude.omissions) ? amplitude.omissions : []) {
    pushOmission({
      quantity: omission.quantity,
      reason: omission.reason,
      ...(omission.elementId === undefined ? {} : { elementId: omission.elementId }),
      ...(omission.type === undefined ? {} : { type: omission.type }),
    })
  }

  let endForces: InternalForceExtrema | undefined
  let endForcesNote: string | undefined
  if (amplitude.endForces === undefined) {
    if (!omissions.some((item) => item.quantity === 'end-forces')) {
      pushOmission({
        quantity: 'end-forces',
        reason: '该反应谱结果未提供正幅值端力（内核未恢复或旧结果缺字段）；不按 0 补。',
      })
    }
    endForcesNote = '端力幅值未提供（原因见 omissions）；不代表端力为 0。'
  } else {
    // 幅值端力与静力端力同形（CSR + bases/types），但 values 是正幅值。
    // 统一入口只摘要局部 frame3d 段；其余口径给出原因，不硬套六分量语义。
    const summary = summarizeEndForces({
      localEndForces: amplitude.endForces as unknown as ElementLocalEndForces,
    })
    if (summary.extrema !== undefined) endForces = summary.extrema
    const note = summary.problem ?? summary.note
    if (note !== undefined) endForcesNote = note
  }

  let reactions:
    | {
        readonly max?: { readonly value: number; readonly dof: number; readonly unit: string }
        readonly activeCount: number
        readonly validDofCount: number
      }
    | undefined
  let reactionsNote: string | undefined
  if (amplitude.reactions === undefined) {
    if (!omissions.some((item) => item.quantity === 'reactions')) {
      pushOmission({
        quantity: 'reactions',
        reason: '该反应谱结果未提供正幅值支座反力（内核未恢复或旧结果缺字段）；不按 0 补。',
      })
    }
    reactionsNote = '反力幅值未提供（原因见 omissions）；不代表反力为 0。'
  } else {
    const omitted = new Set<number>(
      Array.from(amplitude.omittedReactionDofs ?? [], (value) => Number(value)),
    )
    const validDofs =
      amplitude.reactionDofs === undefined
        ? undefined
        : new Set<number>(Array.from(amplitude.reactionDofs, (value) => Number(value)))
    let max:
      | { readonly value: number; readonly dof: number; readonly unit: string }
      | undefined
    let activeCount = 0
    let validDofCount = 0
    for (let dof = 0; dof < amplitude.reactions.length; dof += 1) {
      if (omitted.has(dof)) continue
      if (validDofs !== undefined && !validDofs.has(dof)) continue
      validDofCount += 1
      const magnitude = Math.abs(amplitude.reactions[dof] ?? 0)
      if (magnitude !== 0) activeCount += 1
      if (max === undefined || magnitude > max.value) {
        max = { value: magnitude, dof, unit: reactionUnitOf(dof, dofs) }
      }
    }
    reactions = {
      ...(max === undefined ? {} : { max }),
      activeCount,
      validDofCount,
    }
    if (validDofCount === 0) {
      reactionsNote = '没有有效的反力幅值自由度（见 omissions）；不代表反力为 0。'
    } else if (omitted.size > 0) {
      reactionsNote =
        `有 ${omitted.size} 个约束自由度未纳入反力幅值（反应谱输出用占位值）；` +
        '摘要只统计有效自由度，省略分量不代表反力为 0。'
    }
  }

  return {
    semantics: SPECTRUM_AMPLITUDE_SEMANTICS,
    ...(endForces === undefined ? {} : { endForces }),
    ...(endForcesNote === undefined ? {} : { endForcesNote }),
    ...(reactions === undefined ? {} : { reactions }),
    ...(reactionsNote === undefined ? {} : { reactionsNote }),
    omissions,
  }
}

interface SpectrumCaseSummary {
  readonly caseName: string
  readonly method: 'SRSS' | 'CQC' | 'ABS'
  readonly dampingRatio: number
  readonly modesUsed: number
  readonly massRatioByDir: number[]
  readonly targetMassRatio: number
  readonly periodRange: { readonly min: number; readonly max: number }
  readonly combinedMax: number
  readonly combinedDof: number
  readonly amplitude: SpectrumAmplitudeSummary
  readonly warnings?: string[]
}

/** 一个反应谱工况的摘要主体（不含 caseName）；供单数/复数两个出口复用。 */
function summarizeSpectrumOutcome(
  spectrum: SpectrumOutcome,
  dofs: number,
  label: string,
): Omit<SpectrumCaseSummary, 'caseName'> {
  const combined = (spectrum as unknown as { readonly combined?: Float64Array }).combined
  if (combined === undefined || combined.length === 0) {
    throw new Error(
      `${label}的 combined 位移幅值数组为空：模型至少有结点，响应不该是空数组。` +
        '这是求解器契约缺陷，请检查实现。',
    )
  }
  let combinedMax = 0
  let combinedDof = 0
  for (let index = 0; index < combined.length; index++) {
    const magnitude = Math.abs(combined[index] ?? 0)
    if (magnitude > combinedMax) {
      combinedMax = magnitude
      combinedDof = index
    }
  }
  return {
    method: spectrum.method,
    dampingRatio: spectrum.dampingRatio,
    modesUsed: spectrum.modesUsed,
    massRatioByDir: [...spectrum.massRatioByDir],
    targetMassRatio: spectrum.targetMassRatio,
    periodRange: {
      min: spectrum.periodRange.min,
      max: spectrum.periodRange.max,
    },
    combinedMax,
    combinedDof,
    amplitude: spectrumAmplitudeSummaryOf(spectrum, dofs),
    ...(spectrum.warnings.length > 0 ? { warnings: [...spectrum.warnings] } : {}),
  }
}

/**
 * 所有反应谱工况的摘要（按 `cases` 键序）。
 *
 * **不依赖主导分析类型**：模型同时有静力工况与反应谱工况时，`analysisType`
 * 可能是 linear（主分析类型不唯一），但反应谱结果仍必须出现在摘要里，否则
 * 用户/AI 会以为只有静力结果。调用方不得用 `staticCasesOf` 过滤掉它。
 */
function responseSpectraSummaryOf(run: AnalysisRun): readonly SpectrumCaseSummary[] {
  const summaries: SpectrumCaseSummary[] = []
  for (const [caseName, outcome] of Object.entries(run.result.cases ?? {})) {
    if (outcome.kind !== 'response-spectrum') continue
    const spectrum = outcome.responseSpectrum
    if (spectrum === undefined) {
      throw new Error(
        `反应谱工况「${caseName}」缺少 responseSpectrum 字段：求解器没有按契约返回谱组合结果，` +
          '请检查求解器实现；这里不会用全 0 位移假装"算完了"。',
      )
    }
    summaries.push({
      caseName,
      ...summarizeSpectrumOutcome(spectrum, run.dofs, `反应谱工况「${caseName}」`),
    })
  }
  return summaries
}

/* ────────────────────────── 含 RSA 组合包络摘要（ADR-0075） ────────────────────────── */

const ENVELOPE_SEMANTICS =
  '逐分量包络：min = S − R，max = S + R；governing 逐分量取 |min| 与 |max| 较大者' +
  '（绝对值相等取 max）。三支都不代表单一时刻或单一受力状态，不是普通静力组合。'

interface EnvelopeBranchSummary {
  readonly maxDisplacement?: ExtremumSummary
  readonly maxReaction?: ExtremumSummary
  readonly endForces?: InternalForceExtrema
  readonly note?: string
}

interface EnvelopeSummary {
  readonly caseName: string
  readonly kind: 'envelope'
  readonly combinationKind: 'linear-add'
  readonly semantics: string
  readonly sources: readonly {
    readonly name: string
    readonly factor: number
    readonly kind: 'static' | 'response-spectrum'
  }[]
  readonly omissions: readonly {
    readonly quantity: 'displacements' | 'reactions' | 'end-forces'
    readonly reason: string
    readonly source?: string
  }[]
  readonly displacements?: {
    readonly min?: ExtremumSummary
    readonly max?: ExtremumSummary
    readonly governing?: ExtremumSummary
  }
  readonly reactions?: {
    readonly min?: ExtremumSummary
    readonly max?: ExtremumSummary
    readonly governing?: ExtremumSummary
  }
  readonly endForces?: {
    readonly min?: InternalForceExtrema
    readonly max?: InternalForceExtrema
    readonly governing?: InternalForceExtrema
  }
  readonly note?: string
}

/**
 * 把按绝对值取最大的摘要还原成原始符号。
 *
 * 既有静力摘要只报绝对值（`splitMaxAbsComponent` 的实现就是 `Math.abs`）；但包络的
 * min/max 三支必须能读出符号差（例如 `min=-0.002` 与 `max=+0.004`），否则
 * `governing` 与另一支会被显示成同一量级，丢掉包络语义。这里按摘要记录的
 * `componentIndex` 回原始数组取带符号值——不改变绝对值比较规则，只补回符号。
 */
function signedExtremumResult(
  result: ExtremumResult,
  values: Float64Array | undefined,
): ExtremumResult {
  if (result.extrema === undefined || values === undefined) return result
  const sign = (entry: ComponentExtremum | undefined): ComponentExtremum | undefined => {
    if (entry === undefined) return undefined
    const value = values[entry.componentIndex]
    return value === undefined || !Number.isFinite(value) ? entry : { ...entry, value }
  }
  const translation = sign(result.extrema.translation)
  const rotation = sign(result.extrema.rotation)
  return {
    ...result,
    extrema: {
      ...(translation === undefined ? {} : { translation }),
      ...(rotation === undefined ? {} : { rotation }),
    },
  }
}

/** 包络的一支（min / max / governing）→ 与普通工况相同的极值摘要。 */
function summarizeEnvelopeBranch(
  branch: CaseResult | undefined,
  run: AnalysisRun,
): EnvelopeBranchSummary {
  if (branch === undefined) return { note: '该支缺失' }
  const displacement = signedExtremumResult(
    splitMaxAbsComponent(branch.displacements, run.dofs, '位移'),
    branch.displacements,
  )
  const reaction = signedExtremumResult(
    splitMaxAbsComponent(branch.reactions, run.dofs, '反力'),
    branch.reactions,
  )
  const maxDisplacement = toExtremumSummary(
    displacement,
    DISPLACEMENT_TRANSLATION_UNIT,
    DISPLACEMENT_ROTATION_UNIT,
  )
  const maxReaction = toExtremumSummary(
    reaction,
    REACTION_TRANSLATION_UNIT,
    REACTION_ROTATION_UNIT,
  )
  const endForces = summarizeEndForces(branch)
  const problems = [displacement.problem, reaction.problem].filter(
    (problem): problem is string => problem !== undefined,
  )
  const notes = [problems.join('；'), endForces.problem ?? endForces.note].filter(
    (note): note is string => note !== undefined && note !== '',
  )
  return {
    ...(maxDisplacement === undefined ? {} : { maxDisplacement }),
    ...(maxReaction === undefined ? {} : { maxReaction }),
    ...(endForces.extrema === undefined ? {} : { endForces: endForces.extrema }),
    ...(notes.length === 0 ? {} : { note: notes.join('；') }),
  }
}

function branchFieldOf<T>(
  branches: Readonly<Record<'min' | 'max' | 'governing', EnvelopeBranchSummary>>,
  pick: (branch: EnvelopeBranchSummary) => T | undefined,
): { readonly min?: T; readonly max?: T; readonly governing?: T } | undefined {
  const min = pick(branches.min)
  const max = pick(branches.max)
  const governing = pick(branches.governing)
  if (min === undefined && max === undefined && governing === undefined) return undefined
  return {
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(governing === undefined ? {} : { governing }),
  }
}

/**
 * 所有含 RSA 的 `linear-add` 组合 → 包络摘要。
 *
 * 必须与 `staticCasesOf` **并行**读取 `combinations`：后者刻意跳过包络（不能
 * 把它当单值静力组合读），这里则明确给出 min/max/governing 三支与缺项，二者
 * 合起来才不会把包络漏掉或误标成静力组合。
 */
function envelopeSummariesOf(run: AnalysisRun): readonly EnvelopeSummary[] {
  const summaries: EnvelopeSummary[] = []
  const branchOf = (value: unknown): CaseResult | undefined =>
    typeof value === 'object' && value !== null ? (value as CaseResult) : undefined
  for (const [caseName, combination] of Object.entries(run.result.combinations ?? {})) {
    if (!isEnvelopeCaseResult(combination)) continue
    const envelope = combination as EnvelopeCaseResult
    const branches = {
      min: summarizeEnvelopeBranch(branchOf(envelope.min), run),
      max: summarizeEnvelopeBranch(branchOf(envelope.max), run),
      governing: summarizeEnvelopeBranch(branchOf(envelope.governing), run),
    }
    const omissions = (Array.isArray(envelope.omissions) ? envelope.omissions : []).map(
      (omission) => ({
        quantity: omission.quantity,
        reason: omission.reason,
        ...(omission.source === undefined ? {} : { source: omission.source }),
      }),
    )
    const sources = (Array.isArray(envelope.sources) ? envelope.sources : []).map((source) => ({
      name: source.name,
      factor: source.factor,
      kind: source.kind,
    }))
    const notes = [
      branches.min.note === undefined ? undefined : `min 支：${branches.min.note}`,
      branches.max.note === undefined ? undefined : `max 支：${branches.max.note}`,
      branches.governing.note === undefined
        ? undefined
        : `governing 支：${branches.governing.note}`,
    ].filter((note): note is string => note !== undefined)
    const displacements = branchFieldOf(branches, (branch) => branch.maxDisplacement)
    const reactions = branchFieldOf(branches, (branch) => branch.maxReaction)
    const endForces = branchFieldOf(branches, (branch) => branch.endForces)
    summaries.push({
      caseName,
      kind: 'envelope',
      combinationKind: 'linear-add',
      semantics: ENVELOPE_SEMANTICS,
      sources,
      omissions,
      ...(displacements === undefined ? {} : { displacements }),
      ...(reactions === undefined ? {} : { reactions }),
      ...(endForces === undefined ? {} : { endForces }),
      ...(notes.length === 0 ? {} : { note: notes.join('；') }),
    })
  }
  return summaries
}

/** 六类端力极值 → 人话（符号保留或幅值无符号由调用方在文案里标明）。 */
function describeInternalForceGroups(groups: InternalForceExtrema): string {
  const parts: string[] = []
  const push = (label: string, extremum: InternalForceExtremum | undefined): void => {
    if (extremum === undefined) return
    parts.push(
      `${label} ${formatNumber(extremum.value)} ${extremum.unit}` +
        `（分量 ${String(extremum.component)}，单元 ${String(extremum.elementId)}）`,
    )
  }
  push('轴力', groups.axial)
  push('剪力 y', groups.shearY)
  push('剪力 z', groups.shearZ)
  push('扭矩', groups.torsion)
  push('弯矩 y', groups.momentY)
  push('弯矩 z', groups.momentZ)
  return parts.join('、')
}

/** 反应谱幅值摘要 → 人话：必须带上“幅值、无符号”与缺项原因。 */
function describeSpectrumAmplitude(amplitude: SpectrumAmplitudeSummary): string {
  const parts: string[] = [amplitude.semantics]
  if (amplitude.endForces !== undefined) {
    parts.push(
      `端力幅值极值（无符号）${describeInternalForceGroups(amplitude.endForces)}`,
    )
  }
  if (amplitude.endForcesNote !== undefined) {
    parts.push(`端力幅值说明：${amplitude.endForcesNote}`)
  }
  if (amplitude.reactions?.max !== undefined) {
    parts.push(
      `反力最大幅值 ${formatNumber(amplitude.reactions.max.value)} ${amplitude.reactions.max.unit}` +
        `（dof ${String(amplitude.reactions.max.dof)}，有效自由度 ${String(amplitude.reactions.validDofCount)}，` +
        `非零 ${String(amplitude.reactions.activeCount)}；无符号）`,
    )
  }
  if (amplitude.reactionsNote !== undefined) {
    parts.push(`反力幅值说明：${amplitude.reactionsNote}`)
  }
  if (amplitude.omissions.length > 0) {
    const details = amplitude.omissions
      .map((omission) => {
        const element =
          omission.elementId === undefined
            ? ''
            : `（单元 ${String(omission.elementId)}${omission.type === undefined ? '' : `/${omission.type}`}）`
        return `${omission.quantity}: ${omission.reason}${element}`
      })
      .join('；')
    parts.push(`缺项：${details}`)
  }
  return parts.join('；')
}

/** 一个反应谱工况的完整摘要（混合静力+RSA 模型中也会出现）。 */
function describeSpectrumCase(summary: SpectrumCaseSummary): string {
  const ratios = summary.massRatioByDir
    .map((ratio, dir) => `${SPECTRUM_DIR_NAMES[dir] ?? String(dir)}=${formatNumber(ratio)}`)
    .join('、')
  const warnings =
    summary.warnings === undefined ? '' : `；警告：${summary.warnings.join('；')}`
  return (
    `反应谱工况「${summary.caseName}」（幅值、无符号）：` +
    `${summary.method} 组合，用 ${summary.modesUsed} 阶` +
    `（周期 ${formatNumber(summary.periodRange.min)}–${formatNumber(summary.periodRange.max)} s），` +
    `累计质量参与比 ${ratios}（目标 ${formatNumber(summary.targetMassRatio)}）；` +
    `合成最大位移幅值 ${formatNumber(summary.combinedMax)}（dof ${String(summary.combinedDof)}，无符号）；` +
    describeSpectrumAmplitude(summary.amplitude) +
    warnings
  )
}

/** 含 RSA 组合包络 → 人话：明确标注组合包络、逐分量 min/max/governing。 */
function describeEnvelopeSummary(envelope: EnvelopeSummary): string {
  const sources =
    envelope.sources.length === 0
      ? '未记录来源'
      : envelope.sources
          .map(
            (source) =>
              `${source.name}（${source.kind}×${formatNumber(source.factor)}）`,
          )
          .join('、')
  const describeExtrema = (
    label: string,
    value: ExtremumSummary | undefined,
  ): string => `${label} ${describeExtremumPair(value, '缺失')}`
  const displacement =
    envelope.displacements === undefined
      ? '位移包络缺失'
      : `位移：${describeExtrema('min', envelope.displacements.min)}；` +
        `${describeExtrema('max', envelope.displacements.max)}；` +
        `${describeExtrema('governing', envelope.displacements.governing)}`
  const reaction =
    envelope.reactions === undefined
      ? '反力包络缺失'
      : `反力：${describeExtrema('min', envelope.reactions.min)}；` +
        `${describeExtrema('max', envelope.reactions.max)}；` +
        `${describeExtrema('governing', envelope.reactions.governing)}`
  const describeForces = (
    label: string,
    groups: InternalForceExtrema | undefined,
  ): string =>
    groups === undefined
      ? `${label} 缺失`
      : `${label} ${describeInternalForceGroups(groups) || '无局部 frame3d 端力可取'}`
  const endForces =
    envelope.endForces === undefined
      ? '端力包络缺失'
      : `端力：${describeForces('min', envelope.endForces.min)}；` +
        `${describeForces('max', envelope.endForces.max)}；` +
        `${describeForces('governing', envelope.endForces.governing)}`
  const omissions =
    envelope.omissions.length === 0
      ? ''
      : `；缺项：${envelope.omissions
          .map(
            (omission) =>
              `${omission.quantity}${omission.source === undefined ? '' : `（${omission.source}）`}：${omission.reason}`,
          )
          .join('；')}`
  const note = envelope.note === undefined ? '' : `；说明：${envelope.note}`
  return (
    `组合包络「${envelope.caseName}」（含 RSA 的 linear-add；逐分量 min/max/governing，` +
    `不是普通静力组合）：来源 ${sources}；${displacement}；${reaction}；${endForces}${omissions}${note}`
  )
}

/** 跑一遍之后给模型看的一句话结论。 */
function describeRun(
  run: AnalysisRun,
  cases: readonly CaseSummary[],
  responseSpectra: readonly SpectrumCaseSummary[],
  envelopes: readonly EnvelopeSummary[],
  stale: boolean,
): string {
  const analysisType = runAnalysisType(run)
  const runtime = `求解器 ${run.solverId}，耗时 ${run.elapsedMs} ms，inputHash ${run.inputHash}`
  const parts: string[] = []

  const modalOutcome = firstOutcomeOfKind(run.result, 'modal')?.modal
  if (analysisType === 'modal' && modalOutcome !== undefined) {
    const modal = modalOutcome
    const lowest = modal.frequencies[0]
    parts.push(
      `模态分析：提取 ${modal.frequencies.length} 阶` +
        (lowest === undefined ? '（没有返回频率）' : `，最低频率 ${formatNumber(lowest)} Hz`) +
        (modal.converged ? '（已收敛）' : '（未收敛，频率只能作为参考）') +
        `（${runtime}）`,
    )
  } else if (analysisType === 'buckling' && firstOutcomeOfKind(run.result, 'buckling') !== undefined) {
    const factors = firstOutcomeOfKind(run.result, 'buckling')?.buckling.factors ?? []
    const lowest = factors[0]
    parts.push(
      '屈曲分析：' +
        (lowest === undefined ? '没有返回屈曲因子' : `最低屈曲因子 ${formatNumber(lowest)}`) +
        `（临界荷载 = 因子 × 参考工况荷载；${runtime}）`,
    )
  } else if (analysisType === 'time-history') {
    const timeHistory = firstOutcomeOfKind(run.result, 'time-history')?.timeHistory
    if (timeHistory === undefined) {
      // 走到这里说明 `timeHistorySummaryOf` 之外还有调用路径；如实说明，
      // 不把它说成"已求解 0 个工况"——那会让人以为模型本来就没有工况。
      parts.push(`时程分析：求解结果没有 timeHistory 字段（${runtime}）`)
    } else {
      const top = topPeakValue(timeHistory.peak)
      parts.push(
        '时程分析：' +
          `${timeHistory.steps} 步 × dt=${formatNumber(timeHistory.dt)} s` +
          `（总时长 ${formatNumber(timeHistory.dt * timeHistory.steps)} s）` +
          (top === undefined
            ? '，没有可报告的位移峰值'
            : `，最大位移 ${formatNumber(top.value)} ${displacementUnitOf(top.dof, run.dofs)}` +
              `（dof ${top.dof}，t=${formatNumber(top.time)} s）`) +
          `（${runtime}）`,
      )
    }
  } else if (analysisType === 'nonlinear-static') {
    const nonlinear = firstOutcomeOfKind(run.result, 'nonlinear')?.nonlinear
    if (nonlinear === undefined) {
      // 同 time-history：走到这里说明摘要函数之外还有调用路径，如实说明。
      parts.push(`几何非线性静力：求解结果没有 nonlinear 字段（${runtime}）`)
    } else {
      const lastSeries = nonlinear.residualHistory.at(-1) ?? []
      const lastResidual = lastSeries.at(-1)
      parts.push(
        '几何非线性静力：' +
          `${nonlinear.loadSteps} 个载荷增量步、Newton 迭代 ${nonlinear.iterations} 次，` +
          `载荷因子 ${formatNumber(nonlinear.loadFactor)}` +
          (nonlinear.converged
            ? '（已收敛）'
            : '（**未收敛，结果不可用**——载荷没有加到 1）') +
          (lastResidual === undefined ? '' : `，末步残差 ${formatNumber(lastResidual)}`) +
          `（${runtime}）`,
      )
      // 非线性参考工况的端力在 globalEndForces 里，但口径**逐单元不同**：
      // 集中塑性铰是局部 12 元组（已按局部元组摘要），共旋单元是全局节点分量
      // （不能按局部元组解释）。既不能说"当前不摘要"，也不能说成"求解器未返回"。
      const hasGlobalEndForces = Object.values(run.result.cases ?? {}).some(
        (outcome) => staticResultOf(outcome)?.globalEndForces !== undefined,
      )
      if (hasGlobalEndForces) {
        parts.push(
          '端力在 globalEndForces（非线性参考工况）：口径逐单元不同——' +
            '集中塑性铰为局部 12 元组（已按局部元组摘要），' +
            '共旋单元为全局节点分量（不能按局部元组解释，需内核按变形后构形给局部坐标）',
        )
      }
      // 稳定性诊断是"能算但算错"的关键标记：摘要里必须与收敛性并列出现，
      // 不能因为 `converged=true` 就让读摘要的人以为结果一定可用。
      if (nonlinear.snapThroughSuspected === true) {
        parts.push(
          '稳定性诊断：**疑似落在跳跃后的分支**（snapThroughSuspected=true），' +
            '位移/内力不能作为该荷载下的静力设计结果',
        )
      } else if (nonlinear.instabilityDetected === true) {
        parts.push(
          '稳定性诊断：已越过极限点、当前为峰后段（位移控制下路径连续），' +
            '设计使用前应复核承载力与稳定性',
        )
      } else if (nonlinear.snapThroughSuspected === undefined) {
        parts.push(
          '稳定性诊断：当前内核未提供 snapThroughSuspected，无法确认结果是否落在跳跃后分支',
        )
      }
    }
  } else if (analysisType === 'p-delta') {
    const pDelta = firstOutcomeOfKind(run.result, 'p-delta')?.pDelta
    if (pDelta === undefined) {
      // 同 nonlinear / time-history：走到这里说明摘要函数之外还有调用路径，如实说明。
      parts.push(`P-Δ（二阶）分析：求解结果没有 pDelta 字段（${runtime}）`)
    } else {
      const lastChange = pDelta.iterationHistory?.at(-1)
      parts.push(
        'P-Δ（二阶）分析：' +
          `几何刚度回代 ${pDelta.iterations} 轮，` +
          (pDelta.converged
            ? '已收敛'
            : '（**未收敛，结果不可用**——位移不是该荷载下的平衡解）') +
          `，nearCritical=${String(pDelta.nearCritical)}` +
          (lastChange === undefined
            ? ''
            : `，末轮相对位移变化 ${formatNumber(lastChange)}`) +
          `（${runtime}）`,
      )
      // 近临界是"能算但不该用"的关键标记：不能因为 converged=true 就让摘要读者
      // 以为结果一定可作设计依据。
      if (pDelta.nearCritical) {
        parts.push(
          '二阶效应诊断：**位移放大接近临界，结果精度不足**，' +
            '建议做屈曲分析确认临界荷载；降低轴压或增大截面后重算',
        )
      }
    }
  } else if (analysisType === 'arc-length') {
    const arcLength = firstOutcomeOfKind(run.result, 'arc-length')?.arcLength
    if (arcLength === undefined) {
      // 同 nonlinear / time-history：走到这里说明摘要函数之外还有调用路径，如实说明。
      parts.push(`弧长法：求解结果没有 arcLength 字段（${runtime}）`)
    } else {
      const finalLoadFactor = arcLength.path.at(-1)?.loadFactor
      parts.push(
        '弧长法：' +
          `${arcLength.steps} 个增量步（路径点 ${arcLength.path.length} 个），` +
          (arcLength.converged ? '已完成请求的步数' : '**未走完请求的步数**') +
          `，末态载荷因子 ${finalLoadFactor === undefined ? '未知' : formatNumber(finalLoadFactor)}` +
          `（${runtime}）`,
      )
      // 极限点是弧长法的核心产出，必须与"末态"并列出现：末态是峰后构形时，
      // 只报位移/内力会让读者把后屈曲路径当成设计荷载下的静力解。
      if (arcLength.limitPointDetected === true && arcLength.limitPoint !== undefined) {
        parts.push(
          `载荷极限点：λ=${formatNumber(arcLength.limitPoint.loadFactor)}` +
            `（位移范数 ${formatNumber(arcLength.limitPoint.displacementNorm)}）；` +
            '极限荷载 = 该 λ × 参考工况荷载',
        )
      } else if (arcLength.limitPointDetected === false) {
        parts.push('未检测到载荷极限点（注意：可能只是步数不够，不代表结构没有极限点）')
      }
    }
  } else if (analysisType === 'response-spectrum') {
    const spectrum = firstOutcomeOfKind(run.result, 'response-spectrum')?.responseSpectrum
    if (spectrum === undefined) {
      // 同其它非静力分支：走到这里说明摘要函数之外还有调用路径，如实说明。
      parts.push(`反应谱：求解结果没有 responseSpectrum 字段（${runtime}）`)
    } else {
      const ratios = spectrum.massRatioByDir
        .map((ratio, dir) => `${SPECTRUM_DIR_NAMES[dir] ?? String(dir)}=${formatNumber(ratio)}`)
        .join('、')
      parts.push(
        '反应谱：' +
          `${spectrum.method} 组合，用 ${spectrum.modesUsed} 阶` +
          `（周期 ${formatNumber(spectrum.periodRange.min)}–${formatNumber(spectrum.periodRange.max)} s），` +
          `累计质量参与比 ${ratios}（目标 ${formatNumber(spectrum.targetMassRatio)}）` +
          `（${runtime}）`,
      )
      // 最大位移是"结论"；同时给出自由度下标，让读的人能对上分量（平动 m / 转动 rad）。
      let maxValue = 0
      let maxDof = 0
      for (let index = 0; index < spectrum.combined.length; index++) {
        const magnitude = Math.abs(spectrum.combined[index] ?? 0)
        if (magnitude > maxValue) {
          maxValue = magnitude
          maxDof = index
        }
      }
      parts.push(
        `合成最大位移 ${formatNumber(maxValue)} ${displacementUnitOf(maxDof, run.dofs)}` +
          `（dof ${maxDof}；组合结果是幅值、无符号）`,
      )
      const amplitudeSummary = responseSpectra[0]?.amplitude
      if (amplitudeSummary !== undefined) {
        parts.push(`反应谱幅值：${describeSpectrumAmplitude(amplitudeSummary)}`)
      }
    }
  } else {
    parts.push(`已求解 ${cases.length} 个工况/组合（${runtime}）`)
  }

  // 混合模型（静力 + RSA）的 analysisType 可能是 linear（主分析类型不唯一）：
  // 反应谱工况不能因主导类型判断而漏掉；这里按 cases 里的实际结果补摘要。
  const spectraToMention =
    analysisType === 'response-spectrum' ? responseSpectra.slice(1) : responseSpectra
  for (const summary of spectraToMention) {
    parts.push(describeSpectrumCase(summary))
  }
  // 含 RSA 的组合包络与静力组合分开表述：既不漏掉，也不把 governing 当普通组合。
  for (const envelope of envelopes) {
    parts.push(describeEnvelopeSummary(envelope))
  }

  if (run.caseName !== undefined) {
    parts.push(
      analysisType === 'buckling'
        ? `参考荷载工况「${run.caseName}」`
        : analysisType === 'nonlinear-static'
          ? `参考荷载工况「${run.caseName}」（几何非线性只按这一条工况加载）`
          : analysisType === 'arc-length'
            ? `参考荷载工况「${run.caseName}」（弧长法把这条工况的荷载按 λ 缩放成整条路径）`
            : analysisType === 'p-delta'
              ? `参考荷载工况「${run.caseName}」（P-Δ 二阶只按这一条工况加载）`
              : `本次只解了工况「${run.caseName}」`,
    )
  }
  if (run.skippedCombinations !== undefined) {
    parts.push(
      `已跳过 ${run.skippedCombinations.length} 个荷载组合（原因见 skippedCombinations：` +
        '引用了未求解的工况，或该分析类型不按组合叠加；不是静默丢弃）',
    )
  }
  // "没有工况"只对静力是一句告警：模态/屈曲本来就不按工况出结果，cases 为空是契约。
  if (
    analysisType === 'linear' &&
    cases.length === 0 &&
    responseSpectra.length === 0 &&
    envelopes.length === 0
  ) {
    parts.push('结果里没有任何工况：求解器没有返回工况结果，不能据此认为"没有位移/反力"')
  }
  if (cases.some((item) => item.maxDisplacement === undefined || item.maxReaction === undefined)) {
    parts.push('部分工况给不出位移/反力最大值，原因见各工况的 note')
  }
  // 编排层的非致命警告（峰后段 / 旧内核无法确认稳定性）必须随摘要一起读出，
  // 否则"结果可用"的人读描述会盖过"前提已被突破"这个更重要的信息。
  for (const warning of run.warnings ?? []) parts.push(`警告：${warning}`)
  if (stale) {
    // 正常不可能发生（run 刚成功、期间文档不可编辑）；真发生时如实报告，
    // 不假装结果有效——这正是 ADR-0017 §一 要守的那条线。
    parts.push('⚠️ 返回时结果已被判定为过期，请重新调用 struct.run')
  }
  return `${parts.join('；')}。`
}

/* ────────────────────────────── 验算摘要 ────────────────────────────── */

/** 被验算实体的投影：只有种类与 id（`CheckResult.target` 本身就是这两个字段）。 */
interface CheckTargetSummary {
  readonly kind: 'group' | 'member'
  readonly id: number
}

/** 一条判据的可读投影（只带模型用得上的字段，不复制 inputs/目标树）。 */
interface CheckItemSummary {
  checkId: string
  criterion: string
  verdict: 'pass' | 'fail' | 'skipped'
  skipReason?: string
  demand?: number
  capacity?: number
  unit?: string
  caseName?: string
  target?: CheckTargetSummary
  targetName?: string
}

/**
 * 分组 id → 名称。
 *
 * 只在**真的出现分组目标**时才去取文档：`document()` 返回深副本，代价不小，
 * 而多数判据没有 target 或只锚在构件上。取不到名字也不影响判据本身，
 * 因此这里把失败折成 `undefined`，而不是让整次验算失败。
 */
function groupNamesOf(
  analysis: StructAnalysisService,
  results: readonly CheckResult[],
): ReadonlyMap<number, string> | undefined {
  if (!results.some((result) => result.target?.kind === 'group')) return undefined
  try {
    // v7 是唯一文档出口；分组名与几何形状无关，直接读 v7 不再经 v6 投影。
    const document = analysis.document()
    return new Map(document.groups.map((group) => [group.id, group.name]))
  } catch {
    return undefined
  }
}

/**
 * 把一条判据投影成工具输出。
 *
 * `target` 必须带出去：真实多高层里同一条条文会按「楼层 × 工况」各出一条，
 * 只有 `caseName` + `demand` 时 AI 无法回答"哪一层超限"——而那正是这条判据
 * 的全部用处。分组名（`targetName`）能查到就补上，查不到只给 id。
 */
function toCheckItem(
  result: CheckResult,
  groupNames: ReadonlyMap<number, string> | undefined,
): CheckItemSummary {
  const target = result.target
  const targetName =
    target !== undefined && target.kind === 'group' ? groupNames?.get(target.id) : undefined
  return {
    checkId: result.checkId,
    criterion: result.criterion,
    verdict: result.verdict,
    ...(result.skipReason === undefined ? {} : { skipReason: result.skipReason }),
    ...(result.demand === undefined ? {} : { demand: result.demand }),
    ...(result.capacity === undefined ? {} : { capacity: result.capacity }),
    ...(result.unit === undefined ? {} : { unit: result.unit }),
    ...(result.caseName === undefined ? {} : { caseName: result.caseName }),
    ...(target === undefined ? {} : { target: { kind: target.kind, id: target.id } }),
    ...(targetName === undefined ? {} : { targetName }),
  }
}

/**
 * 验算结论的一句话说明。
 *
 * 这里是"没算 ≠ 通过"（ADR-0018 §八）在工具层的落点：
 *
 *  - 零规格 → **明确写"未配置规范验算"**，绝不渲染成通过；
 *  - 全部跳过 → **写"全部跳过"并列出原因**，同样不构成通过；
 *  - 有通过项也有跳过项 → 通过，但把跳过数写出来（跳过不否决通过，但必须可见）。
 */
function describeCheckSummary(
  summary: CheckSummary,
  registered: number,
  checks: readonly CheckItemSummary[],
): string {
  if (summary.total === 0) {
    if (registered === 0) {
      return (
        '未配置规范验算：当前 profile 没有登记任何验算规格（0 条），' +
        '因此不能得出"通过"结论。请装配规范插件（如 @building-in-one/bio-plugin-norm-cn）后重试。'
      )
    }
    return (
      `没有执行任何验算：已登记 ${registered} 条规格，但本次 checkIds 过滤后为 0 条` +
      '（空数组表示显式一条都不跑），没有结论——这不等于"通过"。'
    )
  }

  const counts =
    `${summary.total} 项判据：${summary.pass} 通过、${summary.fail} 不通过、${summary.skipped} 跳过`

  if (summary.verdict === 'fail') {
    // 带出实体：多高层里同一 checkId 会按楼层各出一条，只说 checkId
    // 回答不了"哪一层超限"（而这是这条判据的全部用处）。
    const failed = [
      ...new Set(
        checks
          .filter((item) => item.verdict === 'fail')
          .map((item) => {
            const target = targetText(item)
            return target.length === 0 ? item.checkId : `${item.checkId}（${target}）`
          }),
      ),
    ]
    return `${counts}；不通过：${failed.join('、')}。至少一条判据不满足，不能算通过。`
  }

  if (summary.verdict === 'none') {
    const reasons = [
      ...new Set(
        checks
          .filter((item) => item.verdict === 'skipped')
          .map((item) => item.skipReason ?? '（未说明原因）'),
      ),
    ]
    return (
      `全部跳过（${summary.total} 项判据均未验算——"无法判断"不等于"通过"）：` +
      reasons.join('；')
    )
  }

  const skippedNote =
    summary.skipped === 0
      ? ''
      : `；${summary.skipped} 项跳过（跳过不等于通过，原因见 checks[].skipReason）`
  return `${counts}；未发现不通过项${skippedNote}。`
}

/* ────────────────────────────── 渲染 ────────────────────────────── */

/** 数值的紧凑表示：模型读的是量级，不必吐 17 位有效数字。 */
function formatNumber(value: number): string {
  return Number.isFinite(value) ? value.toPrecision(4) : String(value)
}

/**
 * 一个工况的极值 → 人话。
 *
 * 平动与转动分开写、各带自己的单位；某一类没有分量时只说另一类，
 * **不补 0**——"没有转动自由度"与"转动为零"是两件事。
 */
function describeExtremumPair(summary: ExtremumSummary | undefined, missing: string): string {
  if (summary === undefined) return missing
  const parts: string[] = []
  if (summary.translation !== undefined) {
    parts.push(
      `平动 ${formatNumber(summary.translation.value)} ${summary.translation.unit}` +
        `（分量 ${summary.translation.componentIndex}）`,
    )
  }
  if (summary.rotation !== undefined) {
    parts.push(
      `转动 ${formatNumber(summary.rotation.value)} ${summary.rotation.unit}` +
        `（分量 ${summary.rotation.componentIndex}）`,
    )
  }
  return parts.length === 0 ? missing : parts.join('、')
}

/**
 * 端力极值 → 人话。
 *
 * 有 `endForces` 时按六类内力各报一项（含分量下标与单元 id，摘要要能回到
 * 原始数组核对）；只有向后兼容的旧结果没有 `endForces` 时才退回旧的
 * "最大端弯矩 / 最大轴力"文案。两类都没有时返回空串（原因走 `elementForcesNote`）。
 */
function describeEndForceExtrema(item: CaseSummary): string {
  const groups = item.endForces
  if (groups !== undefined) {
    const parts: string[] = []
    const push = (label: string, extremum: InternalForceExtremum | undefined): void => {
      if (extremum === undefined) return
      parts.push(
        `${label} ${formatNumber(extremum.value)} ${extremum.unit}` +
          `（分量 ${String(extremum.component)}，单元 ${String(extremum.elementId)}）`,
      )
    }
    push('轴力', groups.axial)
    push('剪力 y', groups.shearY)
    push('剪力 z', groups.shearZ)
    push('扭矩', groups.torsion)
    push('弯矩 y', groups.momentY)
    push('弯矩 z', groups.momentZ)
    return parts.length === 0
      ? ''
      : `；内力（按绝对值取最大、符号保留）${parts.join('、')}`
  }

  // 向后兼容：只有旧字段的结果（或第三方拼出来的摘要）仍能渲染。
  const parts: string[] = []
  if (item.maxBendingMoment !== undefined) {
    parts.push(
      `最大端弯矩（按绝对值取最大，符号保留）` +
        ` ${formatNumber(item.maxBendingMoment.value)} ${item.maxBendingMoment.unit}` +
        `（分量 ${item.maxBendingMoment.componentIndex}，单元 ${item.maxBendingMoment.elementId}）`,
    )
  }
  if (item.maxAxialForce !== undefined) {
    parts.push(
      `最大轴力 ${formatNumber(item.maxAxialForce.value)} ${item.maxAxialForce.unit}` +
        `（分量 ${item.maxAxialForce.componentIndex}，单元 ${item.maxAxialForce.elementId}）`,
    )
  }
  return parts.length === 0 ? '' : `；${parts.join('、')}`
}

/**
 * 质量摘要 → 人话。
 *
 * 三种状态写成三种话，与弹簧反力同一套：
 *  - 有质量 → 报总量与有质量的自由度数；
 *  - 全 0（`activeCount: 0`）→ "质量数组全 0"（这是结论：模型没赋质量）；
 *  - 没有 `mass` 字段 → **什么都不说**（缺省 = 求解器没导出，不能写成"没有质量"）。
 */
function describeMass(summary: MassSummary | undefined): string {
  if (summary === undefined) return ''
  if (summary.activeCount === 0) {
    return '；质量 0 kg（质量数组全 0：模型未赋质量）'
  }
  return `；质量 ${formatNumber(summary.total)} kg（${String(summary.activeCount)} 个自由度有质量）`
}

/**
 * 弹簧反力摘要 → 人话。
 *
 * 三种状态必须写成三种话，不能合并：
 *  - 有极值 → 报数值/结点/分量/参与自由度数；
 *  - `activeCount: 0` → "没有参与受力的弹簧自由度"（这是结论）；
 *  - 没有 `spring` 字段 → **什么都不说**（字段缺省 = 求解器没导出，
 *    不能在文案里写成"没有弹簧"——那会把"没算"说成"没弹簧"）。
 */
function describeSpring(summary: SpringSummary | undefined): string {
  if (summary === undefined) return ''
  if (summary.max === undefined) {
    return '；弹簧 无参与受力的自由度（全部为 0）'
  }
  return (
    `；弹簧 ${formatNumber(summary.max.value)} ${summary.max.unit}` +
    `（结点 ${summary.max.node === undefined ? '?' : String(summary.max.node)} ` +
    `分量 ${String(summary.max.component)}；参与 ${String(summary.activeCount)} 个自由度）`
  )
}

/** 判据目标的短文本：`3F #11` / `member #1`；没有 target 时是空串。 */
function targetText(item: CheckItemSummary): string {
  if (item.target === undefined) return ''
  const name = item.targetName
  return name === undefined ? `${item.target.kind} #${item.target.id}` : `${name} #${item.target.id}`
}

/* ────────────────────────────── 输出 schema ────────────────────────────── */

/**
 * 一个分量的极值字段。
 *
 * 写成 `as const` 常量而不是返回 `ValueSpec` 的工厂函数：一旦标注成 `ValueSpec`，
 * `InferOutput` 只能看到那个联合类型，`render` 里的 `value` 就退化成大联合。
 * 保字面量，才能保住 `value.cases[0].maxDisplacement.translation.value` 这种字段访问。
 */
const COMPONENT_PROPERTIES = {
  value: {
    type: 'number',
    required: true,
    description: '该类分量里绝对值最大者（平动 m 与转动 rad 分别取值）',
  },
  componentIndex: {
    type: 'number',
    integer: true,
    required: true,
    description:
      '扁平结果数组下标（从 0 起）。`下标 % 每结点自由度数` 是分量号：0/1/2 平动、3/4/5 转动（frame3d）',
  },
  unit: {
    type: 'string',
    required: true,
    description: '该类的单位：位移平动 m / 转动 rad；反力平动 N / 转动 N·m',
  },
} as const

/** 按量纲拆开的极值；某一类不存在时该字段省略（不是补 0）。 */
const EXTREMUM_PROPERTIES = {
  translation: {
    type: 'object',
    description: '平动分量（`dof % dofs < 3`）里绝对值最大者；没有平动分量时省略',
    properties: COMPONENT_PROPERTIES,
  },
  rotation: {
    type: 'object',
    description: '转动分量（`dof % dofs >= 3`）里绝对值最大者；模型没有转动自由度（如 dofs=3）时省略',
    properties: COMPONENT_PROPERTIES,
  },
} as const

/** 端力极值的字段：值、分量下标、所属单元、单位（量纲由字段带出，不让调用方猜）。 */
const END_FORCE_EXTREMUM_PROPERTIES = {
  value: {
    type: 'number',
    required: true,
    description:
      '该分量的端力值（弯矩 N·m；轴力 N，内核约定 +local[6] 为拉力）。按绝对值取最大，符号保留原值',
  },
  componentIndex: {
    type: 'number',
    integer: true,
    required: true,
    description:
      'frame3d 局部端力 12 元组内的下标：端弯矩 4/5/10/11，轴力 6（拉正）',
  },
  elementId: { type: 'number', integer: true, required: true, description: '所属单元 id' },
  unit: { type: 'string', required: true, description: '单位：端弯矩 N·m / 轴力 N' },
} as const

/**
 * 六类内力极值里**单项**的字段。
 *
 * 与旧的 `END_FORCE_EXTREMUM_PROPERTIES` 分开：下标字段按新契约叫 `component`，
 * 旧字段叫 `componentIndex`（旧名字已经发布，不能改）。
 */
const INTERNAL_FORCE_EXTREMUM_PROPERTIES = {
  value: {
    type: 'number',
    required: true,
    description:
      '该分量的内力值。按绝对值取最大、符号保留原值（轴力约定 +local[6] 为拉力；' +
      '扭矩 +local[9] / 弯矩按局部坐标轴右手定则）',
  },
  component: {
    type: 'number',
    integer: true,
    required: true,
    description:
      'frame3d 局部端力 12 元组内的下标，**标明用的是哪个分量**：' +
      '轴力 0（i 端）/ 6（j 端，拉正）；剪力 (1,7) 局部 y、(2,8) 局部 z；扭矩 (3,9)；' +
      '端弯矩 (4,10) 绕局部 y、(5,11) 绕局部 z；i 端在前、j 端在后',
  },
  elementId: { type: 'number', integer: true, required: true, description: '所属单元 id' },
  unit: {
    type: 'string',
    required: true,
    enum: ['N', 'N·m'],
    description: '单位：轴力/剪力 N，扭矩/端弯矩 N·m',
  },
} as const

/** 六类内力摘要：每类一个绝对最大值（i/j 两端都参与比较）。 */
const END_FORCE_GROUP_PROPERTIES = {
  axial: {
    type: 'object',
    description:
      '轴力：局部分量 6 与 0 取**绝对值大者**，`component` 标明用的是 6（拉正）还是 0；' +
      '两端等值反号时取 6（拉正）。按绝对值取最大、符号保留',
    properties: INTERNAL_FORCE_EXTREMUM_PROPERTIES,
  },
  shearY: {
    type: 'object',
    description: '剪力（局部 y）：i 端 1 / j 端 7 取绝对值大者；按绝对值取最大、符号保留',
    properties: INTERNAL_FORCE_EXTREMUM_PROPERTIES,
  },
  shearZ: {
    type: 'object',
    description: '剪力（局部 z）：i 端 2 / j 端 8 取绝对值大者；按绝对值取最大、符号保留',
    properties: INTERNAL_FORCE_EXTREMUM_PROPERTIES,
  },
  torsion: {
    type: 'object',
    description:
      '扭矩：i 端 3 / j 端 9 取绝对值大者（`T = −local[3] = +local[9]`）；按绝对值取最大、符号保留',
    properties: INTERNAL_FORCE_EXTREMUM_PROPERTIES,
  },
  momentY: {
    type: 'object',
    description:
      '端弯矩（绕局部 y）：i 端 4 / j 端 10 取绝对值大者；按绝对值取最大、符号保留',
    properties: INTERNAL_FORCE_EXTREMUM_PROPERTIES,
  },
  momentZ: {
    type: 'object',
    description:
      '端弯矩（绕局部 z）：i 端 5 / j 端 11 取绝对值大者；按绝对值取最大、符号保留',
    properties: INTERNAL_FORCE_EXTREMUM_PROPERTIES,
  },
} as const

/** 质量摘要字段：总质量（kg）与有质量的自由度数。 */
const MASS_PROPERTIES = {
  total: {
    type: 'number',
    required: true,
    description:
      '总质量（kg）：集中质量数组沿**分量 0**（每个结点的第一个平动方向）逐结点求和' +
      '（不是整条对角阵相加，那会按平动方向数重复计数）。' +
      '组合结果的质量与单工况相同：质量是模型固有属性，不随组合系数缩放',
  },
  activeCount: {
    type: 'number',
    integer: true,
    required: true,
    description:
      '有质量的自由度个数（有限且非 0 的分量数）；0 = 质量数组全 0（模型未赋质量），不是"求解器没给"',
  },
} as const

/** 弹簧反力极值的字段：值（带符号）+ 结点 + 分量 + 单位。 */
const SPRING_EXTREMUM_PROPERTIES = {
  value: {
    type: 'number',
    required: true,
    description:
      '绝对值最大的弹簧力（N 或 N·m），符号保留原值：`springForces = k·u`，' +
      '是结构作用在弹簧/地面上的力（与位移同号、与 reactions 反号）',
  },
  node: {
    type: 'number',
    integer: true,
    description:
      '结点序号（从 1 起，按结果数组的自由度分块：`下标 = (node − 1)·dofs + component`）',
  },
  component: {
    type: 'number',
    integer: true,
    required: true,
    description:
      '结点内的分量号：0/1/2 平动（N）、3/4/5 转动（N·m），与 Support.springs 的 6 分量约定一致',
  },
  unit: {
    type: 'string',
    required: true,
    enum: ['N', 'N·m'],
    description: '单位：平动分量 N / 转动分量 N·m（由 component 决定）',
  },
} as const

/** 弹簧反力摘要：参与受力的弹簧自由度个数 + 绝对值最大者。 */
const SPRING_PROPERTIES = {
  max: {
    type: 'object',
    description:
      '按绝对值取最大、符号保留的弹簧力；数组全 0（模型里没有参与受力的弹簧自由度）时省略',
    properties: SPRING_EXTREMUM_PROPERTIES,
  },
  activeCount: {
    type: 'number',
    integer: true,
    required: true,
    description:
      '参与的弹簧自由度个数（有限且非 0 的分量数）；0 = 模型里没有参与受力的弹簧自由度',
  },
} as const

/** 一个工况的摘要字段。 */
const CASE_FIELDS = {
  caseName: { type: 'string', required: true, description: '工况/组合名（原样取自求解结果）' },
  maxDisplacement: {
    type: 'object',
    description:
      '位移的两个量纲各自的最大值；该工况没有位移数组时省略（原因见 note）',
    properties: EXTREMUM_PROPERTIES,
  },
  maxReaction: {
    type: 'object',
    description: '反力的两个量纲各自的最大值；该工况没有反力数组时省略（原因见 note）',
    properties: EXTREMUM_PROPERTIES,
  },
  spring: {
    type: 'object',
    description:
      '弹簧支座反力摘要（`springForces = k·u`，结构→地面，与 reactions 反号）。' +
      '**缺省 = 求解器没有导出 springForces**（不是"没有弹簧"，所以 note 里也不提）；' +
      '数组全 0 时给 activeCount: 0 且不给 max。组合结果按系数线性叠加后同样适用',
    properties: SPRING_PROPERTIES,
  },
  endForces: {
    type: 'object',
    description:
      '六类内力的极值（每类按**绝对值取最大、符号保留**，i/j 两端都参与比较）：' +
      '轴力、剪力 y/z、扭矩、双向端弯矩。只统计 `basis="local"` 且 ' +
      '`type ∈ {frame3d, frame3d-plastic}` 的单元；' +
      '没有端力、端力是全局节点分量、组合被整条跳过、或分量长度不是 12 时**整个字段省略**' +
      '（原因见 elementForcesNote）。每项都带 `component`（12 元组下标）与 `elementId`，' +
      '可回到原始数组核对',
    properties: END_FORCE_GROUP_PROPERTIES,
  },
  mass: {
    type: 'object',
    description:
      '质量摘要：总质量（kg）+ 有质量的自由度数。' +
      '**缺省 = 求解器没有导出 mass**（不是"模型没有质量"，所以 note 里也不提）；' +
      '数组全 0 时给 `total: 0, activeCount: 0`。组合结果的质量与单工况相同（不随组合系数缩放）',
    properties: MASS_PROPERTIES,
  },
  maxBendingMoment: {
    type: 'object',
    description:
      '**向后兼容的旧字段**：局部端弯矩（frame3d 分量 4/5/10/11）里按绝对值取最大、符号保留者。' +
      '要看"绕 y / 绕 z 各自的最大值"请用 `endForces.momentY` / `endForces.momentZ`。' +
      "只统计 basis='local' 且 type ∈ {frame3d, frame3d-plastic} 的单元；没有端力、端力是全局节点分量、" +
      '组合被整条跳过、或分量长度不是 12 时省略（原因见 elementForcesNote）',
    properties: END_FORCE_EXTREMUM_PROPERTIES,
  },
  maxAxialForce: {
    type: 'object',
    description:
      '**向后兼容的旧字段**：局部轴力（frame3d 分量 6，拉正）里绝对值最大者；' +
      '要按 |N| 在 i/j 两端取最大请用 `endForces.axial`（会标明用的是 0 还是 6）。' +
      "只统计 basis='local' 且 type ∈ {frame3d, frame3d-plastic} 的单元；" +
      '缺端力时省略（原因见 elementForcesNote）',
    properties: END_FORCE_EXTREMUM_PROPERTIES,
  },
  elementForcesNote: {
    type: 'string',
    description:
      '端力摘要的说明：给不出极值的原因（求解器未返回 / 端力是全局节点分量 / 组合被整条跳过 / ' +
      '口径或类型标记畸形等），或"有单元因口径/类型被跳过"的提示；正常全部可摘要时省略',
  },
  note: { type: 'string', description: '给不出某项最大值时的原因；正常时省略' },
} as const

/** 反应谱端力幅值（无符号）的单项：值 + 分量下标 + 单元 + 单位。 */
const AMPLITUDE_FORCE_EXTREMUM_PROPERTIES = {
  value: {
    type: 'number',
    required: true,
    description:
      '该分量的端力**幅值（无符号、非负）**；不是带符号静力内力，' +
      '不能用来判断拉压或构件受弯方向',
  },
  component: {
    type: 'number',
    integer: true,
    required: true,
    description:
      'frame3d 局部端力 12 元组内的下标，仅用于定位原始分量：' +
      '轴力 0（i 端）/6（j 端）；剪力 (1,7) 局部 y、(2,8) 局部 z；扭矩 (3,9)；端弯矩 (4,10) 绕局部 y、(5,11) 绕局部 z',
  },
  elementId: { type: 'number', integer: true, required: true, description: '所属单元 id' },
  unit: {
    type: 'string',
    required: true,
    enum: ['N', 'N·m'],
    description: '单位：轴力/剪力 N，扭矩/端弯矩 N·m',
  },
} as const

const AMPLITUDE_FORCE_GROUP_PROPERTIES = {
  axial: {
    type: 'object',
    description: '轴力**幅值**（无符号）：局部 0/6 两端中较大的幅值；component 标明来源分量',
    properties: AMPLITUDE_FORCE_EXTREMUM_PROPERTIES,
  },
  shearY: {
    type: 'object',
    description: '剪力（局部 y）**幅值**（无符号）：1/7 两端中较大者',
    properties: AMPLITUDE_FORCE_EXTREMUM_PROPERTIES,
  },
  shearZ: {
    type: 'object',
    description: '剪力（局部 z）**幅值**（无符号）：2/8 两端中较大者',
    properties: AMPLITUDE_FORCE_EXTREMUM_PROPERTIES,
  },
  torsion: {
    type: 'object',
    description: '扭矩**幅值**（无符号）：3/9 两端中较大者',
    properties: AMPLITUDE_FORCE_EXTREMUM_PROPERTIES,
  },
  momentY: {
    type: 'object',
    description: '端弯矩（绕局部 y）**幅值**（无符号）：4/10 两端中较大者',
    properties: AMPLITUDE_FORCE_EXTREMUM_PROPERTIES,
  },
  momentZ: {
    type: 'object',
    description: '端弯矩（绕局部 z）**幅值**（无符号）：5/11 两端中较大者',
    properties: AMPLITUDE_FORCE_EXTREMUM_PROPERTIES,
  },
} as const

const SPECTRUM_AMPLITUDE_OMISSION_PROPERTIES = {
  quantity: {
    type: 'string',
    required: true,
    enum: ['end-forces', 'reactions'],
    description: '未提供的幅值量：端力幅值 / 支座反力幅值',
  },
  reason: {
    type: 'string',
    required: true,
    description: '缺项原因（内核未恢复、旧结果缺字段、覆盖不完整等）；缺省不是 0',
  },
  elementId: {
    type: 'number',
    integer: true,
    description: '按单元缺端力时给出单元 id',
  },
  type: { type: 'string', description: '按单元缺端力时给出单元类型' },
} as const

const SPECTRUM_AMPLITUDE_PROPERTIES = {
  semantics: {
    type: 'string',
    required: true,
    description:
      '固定语义：幅值、无符号。位移与端力/反力都是模态及方向组合后的正幅值，' +
      '不对应单一时刻/方向，不能当带符号静力结果',
  },
  endForces: {
    type: 'object',
    description:
      '端力幅值（无符号）六类极值。只统计局部 frame3d / frame3d-plastic 段；' +
      '缺省 = 未提供或无法按局部六分量摘要（原因见 endForcesNote / omissions）',
    properties: AMPLITUDE_FORCE_GROUP_PROPERTIES,
  },
  endForcesNote: {
    type: 'string',
    description: '给不出/跳过部分端力幅值时的原因；正常时省略',
  },
  reactions: {
    type: 'object',
    description:
      '支座反力幅值（无符号）摘要。只统计有效自由度（`reactionDofs` 内且不在 ' +
      '`omittedReactionDofs` 中）；省略的 DOF 不代表反力为 0',
    properties: {
      max: {
        type: 'object',
        description: '有效自由度中最大反力幅值（无符号）；没有有效自由度时省略',
        properties: {
          value: {
            type: 'number',
            required: true,
            description: '反力幅值（无符号、非负）',
          },
          dof: {
            type: 'number',
            integer: true,
            required: true,
            description: '最大幅值所在自由度的扁平下标（分量 = dof % run.dofs）',
          },
          unit: {
            type: 'string',
            required: true,
            description: '平动 N / 转动 N·m',
          },
        },
      },
      activeCount: {
        type: 'number',
        integer: true,
        required: true,
        description: '有效自由度中反力幅值非 0 的个数',
      },
      validDofCount: {
        type: 'number',
        integer: true,
        required: true,
        description: '参与统计的有效反力自由度数',
      },
    },
  },
  reactionsNote: {
    type: 'string',
    description: '给不出反力幅值或有自由度未纳入时的原因；正常时省略',
  },
  omissions: {
    type: 'array',
    required: true,
    description: '未提供的幅值量及原因；空数组 = 完整。未提供时不按 0 补',
    items: { type: 'object', properties: SPECTRUM_AMPLITUDE_OMISSION_PROPERTIES },
  },
} as const

const SPECTRUM_SUMMARY_PROPERTIES = {
  method: {
    type: 'string',
    required: true,
    enum: ['SRSS', 'CQC', 'ABS'],
    description: '使用的模态组合方法（原样回写，便于计算书引用）',
  },
  dampingRatio: {
    type: 'number',
    required: true,
    description: 'CQC 实际使用的模态阻尼比（其它方法下只是回写配置，不参与计算）',
  },
  modesUsed: {
    type: 'number',
    integer: true,
    required: true,
    description: '实际使用的模态阶数（所有已分析方向共用同一批模态）',
  },
  massRatioByDir: {
    type: 'array',
    required: true,
    items: { type: 'number' },
    description:
      '用 modesUsed 阶时 X/Y/Z 三向的累计质量参与比（长度恒为 3）。' +
      '任一已分析方向 < targetMassRatio 时 warnings 会说明"结果可能偏小"',
  },
  targetMassRatio: {
    type: 'number',
    required: true,
    description: '目标的累计质量参与比（缺省 0.9；显式值原样回写）',
  },
  periodRange: {
    type: 'object',
    required: true,
    description: '所用模态的周期范围（s）',
    properties: {
      min: { type: 'number', required: true },
      max: { type: 'number', required: true },
    },
  },
  combinedMax: {
    type: 'number',
    required: true,
    description:
      '多方向合成后的**最大位移幅值**（m，无符号；逐自由度组合结果取绝对值最大）',
  },
  combinedDof: {
    type: 'number',
    integer: true,
    required: true,
    description:
      'combinedMax 所在的自由度扁平下标（分量 = dof % run.dofs；平动 m / 转动 rad）',
  },
  amplitude: {
    type: 'object',
    required: true,
    description:
      '正幅值端力 / 反力摘要（无符号）。缺省能力时必须带 omissions 说明，不从位移反推、不补 0',
    properties: SPECTRUM_AMPLITUDE_PROPERTIES,
  },
  warnings: {
    type: 'array',
    items: { type: 'string' },
    description:
      '非致命警告（累计参与比未达目标、谱未覆盖某周期、多方向缺合成系数等）；' +
      '缺省 = 没有警告，不是空字符串',
  },
} as const

const ENVELOPE_SOURCE_PROPERTIES = {
  name: { type: 'string', required: true, description: '组合分项来源的工况名' },
  factor: { type: 'number', required: true, description: '组合系数（原值，可能为负）' },
  kind: {
    type: 'string',
    required: true,
    enum: ['static', 'response-spectrum'],
    description: '来源类型：非反应谱静力来源 / 反应谱来源',
  },
} as const

const ENVELOPE_OMISSION_PROPERTIES = {
  quantity: {
    type: 'string',
    required: true,
    enum: ['displacements', 'reactions', 'end-forces'],
    description: '未形成的响应量',
  },
  reason: { type: 'string', required: true, description: '未形成原因；打包时不得按 0 补' },
  source: { type: 'string', description: '导致缺项的来源工况名（如有）' },
} as const

/** 包络的 min/max/governing 三支各自给出同口径极值；缺省 = 给不出（见 omissions/note）。 */
const ENVELOPE_EXTREMUM_BRANCH_PROPERTIES = {
  min: {
    type: 'object',
    description: 'min 支（逐分量 S − R）在该响应量上的极值；符号保留',
    properties: EXTREMUM_PROPERTIES,
  },
  max: {
    type: 'object',
    description: 'max 支（逐分量 S + R）在该响应量上的极值；符号保留',
    properties: EXTREMUM_PROPERTIES,
  },
  governing: {
    type: 'object',
    description:
      'governing 支（逐分量取 |min| 与 |max| 较大者，相等取 max）在该响应量上的极值；' +
      '不代表单一时刻',
    properties: EXTREMUM_PROPERTIES,
  },
} as const

const ENVELOPE_FORCE_BRANCH_PROPERTIES = {
  min: {
    type: 'object',
    description: 'min 支的局部 frame3d 六类内力极值（符号保留）',
    properties: END_FORCE_GROUP_PROPERTIES,
  },
  max: {
    type: 'object',
    description: 'max 支的局部 frame3d 六类内力极值（符号保留）',
    properties: END_FORCE_GROUP_PROPERTIES,
  },
  governing: {
    type: 'object',
    description: 'governing 支的局部 frame3d 六类内力极值；不代表单一时刻',
    properties: END_FORCE_GROUP_PROPERTIES,
  },
} as const

const ENVELOPE_FIELDS = {
  caseName: { type: 'string', required: true, description: '组合名（原样取自求解结果）' },
  kind: {
    type: 'string',
    required: true,
    enum: ['envelope'],
    description: '包络组合判别键：绝不能当普通静力组合的单值 CaseResult 读取',
  },
  combinationKind: {
    type: 'string',
    required: true,
    enum: ['linear-add'],
    description: '只有含 RSA 的 linear-add 组合才形成这种双值包络',
  },
  semantics: {
    type: 'string',
    required: true,
    description:
      '逐分量公式：min = S − R、max = S + R；governing 逐分量取较大绝对值（相等取 max）；' +
      '三支都不代表单一时刻/受力状态',
  },
  sources: {
    type: 'array',
    required: true,
    description: '分项来源（原顺序）；静力来源与反应谱来源分别标明',
    items: { type: 'object', properties: ENVELOPE_SOURCE_PROPERTIES },
  },
  omissions: {
    type: 'array',
    required: true,
    description: '未形成的分量及原因；空数组 = 完整。缺项不按 0 补',
    items: { type: 'object', properties: ENVELOPE_OMISSION_PROPERTIES },
  },
  displacements: {
    type: 'object',
    description: '结点位移的逐分量 min/max/governing 极值（三支各给绝对值最大分量）',
    properties: ENVELOPE_EXTREMUM_BRANCH_PROPERTIES,
  },
  reactions: {
    type: 'object',
    description: '支座反力的逐分量 min/max/governing 极值（三支各给绝对值最大分量）',
    properties: ENVELOPE_EXTREMUM_BRANCH_PROPERTIES,
  },
  endForces: {
    type: 'object',
    description:
      '端力的逐分量 min/max/governing 极值（六类内力，符号保留）；' +
      '缺省 = 给不出（原因见 omissions/note）',
    properties: ENVELOPE_FORCE_BRANCH_PROPERTIES,
  },
  note: {
    type: 'string',
    description: '某支给不出极值时的原因说明；正常时省略',
  },
} as const

/** 验算输出里单条判据的字段。 */
const CHECK_ITEM_FIELDS = {
  checkId: { type: 'string', required: true, description: '产出这条结论的验算 id' },
  criterion: { type: 'string', required: true, description: '判据说明（能单独读懂）' },
  verdict: {
    type: 'string',
    required: true,
    enum: ['pass', 'fail', 'skipped'],
    description: '三态结论；skipped 既不是通过也不是不通过',
  },
  skipReason: { type: 'string', description: '仅 skipped 时出现：缺什么、怎么补' },
  demand: { type: 'number', description: '作用（需求值）；纯定性判据省略' },
  capacity: { type: 'number', description: '抗力（限值）；与 demand 同单位' },
  unit: { type: 'string', description: 'demand/capacity 的单位' },
  caseName: { type: 'string', description: '观测工况名；与工况无关的判据省略' },
  target: {
    type: 'object',
    description:
      '被验算的实体（楼层分组 / 构件）；与工况无关的判据省略。同一 checkId 会按实体各出一条，靠它区分是哪一层/哪根构件',
    properties: {
      kind: {
        type: 'string',
        required: true,
        enum: ['group', 'member'],
        description: '实体种类：group = 分组（如楼层），member = 构件',
      },
      id: { type: 'number', integer: true, required: true, description: '分组 / 构件 id' },
    },
  },
  targetName: {
    type: 'string',
    description: '分组名（如「3F」）；target.kind=group 且能在当前文档里查到名字时出现',
  },
} as const

/* ────────────────────────────── struct.run ────────────────────────────── */

function runTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.run',
    impact: 'read',
    description:
      '对当前已打开的结构项目跑一遍分析（检查 → 派生 → 选求解器 → 求解 → 缓存），' +
      '返回 inputHash、派生指纹与分析类型；静力给各工况的最大位移/最大反力/弹簧反力/' +
      '质量摘要（总质量 kg + 有质量的自由度数）/' +
      '**六类内力极值**（轴力、剪力 y/z、扭矩、双向端弯矩；按绝对值取最大、符号保留，' +
      '带 12 元组分量下标与单元 id）以及向后兼容的 maxBendingMoment/maxAxialForce' +
      '（摘要，不含原始数组），模态给各阶固有频率，屈曲给屈曲因子，时程给 dt/steps/峰值，' +
      '几何非线性静力给载荷因子/收敛/迭代数与末 3 个残差，P-Δ 给迭代数/收敛/近临界与末 3 个' +
      '相对位移变化，弧长法给步骤数/收敛/极限点/末态载荷因子（不吐整条路径），' +
      '反应谱给用了几阶/三向累计质量参与比/合成后的最大位移幅值（不吐逐自由度响应数组），' +
      '并带正幅值端力/反力摘要（幅值、无符号）；混合静力+RSA 模型也会在 responseSpectra ' +
      '里给出反应谱摘要（不依赖主导分析类型）。含 RSA 的 linear-add 组合在 envelopes 里给出' +
      '逐分量 min/max/governing 包络摘要，绝不把 governing 当普通静力组合。' +
      '弹簧反力与质量摘要的字段缺省表示求解器没导出 springForces / mass，' +
      '不是"模型里没有弹簧 / 质量"；' +
      '改了模型之后旧结果即过期，必须重新调用它；本工具不修改文档，可安全重试。',
    parameters: {
      solverId: {
        type: 'string',
        description:
          '指定求解器 id（对拍时用作基准）；省略则按模型与已登记求解器自动选一个。' +
          '指定的求解器算不了这个模型时会显式失败，不会悄悄换一个',
      },
      caseName: {
        type: 'string',
        description:
          '只解某个工况（调试用）；省略解全部工况与组合。' +
          '工况名不存在会显式失败并列出可用工况；引用了未解工况的组合会被跳过并如实记录',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          solverId: { type: 'string', required: true, description: '实际使用的求解器 id' },
          inputHash: {
            type: 'string',
            required: true,
            description: '完整派生 IR 的哈希：结果与输入的绑定凭据',
          },
          derivedFingerprint: {
            type: 'string',
            required: true,
            description: '派生规则指纹（规则变了但 IR 未变时也能看出来）',
          },
          elapsedMs: { type: 'number', required: true, description: '本次分析耗时（毫秒）' },
          ranAt: { type: 'string', required: true, description: '求解完成时刻（ISO-8601）' },
          stale: {
            type: 'boolean',
            required: true,
            description: '结果是否已过期；刚算完应为 false（若为 true 请重新调用 struct.run）',
          },
          note: { type: 'string', required: true, description: '一句话结论（工况数、跳过项等）' },
          caseName: {
            type: 'string',
            description: '本次只解了某个工况时原样记录；完整求解时省略',
          },
          skippedCombinations: {
            type: 'array',
            description: '只解部分工况时被跳过的荷载组合；完整求解时省略（不是空数组）',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true },
                reason: { type: 'string', required: true },
              },
            },
          },
          cases: {
            type: 'array',
            required: true,
            description:
              '每个静力工况/普通静力组合一条摘要；不含原始位移/反力数组。' +
              '模态/屈曲/时程/反应谱工况不在这里（反应谱看 responseSpectra），' +
              '含 RSA 的组合包络看 envelopes（不把包络当普通组合）',
            items: { type: 'object', properties: CASE_FIELDS },
          },
          analysisType: {
            type: 'string',
            required: true,
            enum: [
              'linear',
              'nonlinear-static',
              'arc-length',
              'p-delta',
              'modal',
              'buckling',
              'time-history',
              'response-spectrum',
            ],
            description:
              '本次求解的分析类型。linear 时其余字段与以前完全一致；' +
              'modal/buckling/time-history/response-spectrum 时 cases 为空、结果在对应字段里；' +
              '线性模型同时含静力工况与反应谱工况时分析类型为 linear，' +
              '反应谱摘要看 responseSpectra、含 RSA 的组合包络看 envelopes；' +
              'nonlinear-static 时 cases 只有一条参考工况、增量/收敛摘要在 nonlinear 里；' +
              'arc-length 时 cases 只有一条参考工况的**末态**、步骤/极限点/末态载荷因子在 arcLength 里；' +
              'p-delta 时 cases 只有一条参考工况、迭代/收敛/近临界摘要在 pDelta 里',
          },
          nonlinear: {
            type: 'object',
            description:
              '几何非线性静力摘要（仅 analysisType=nonlinear-static）：只给载荷因子、收敛性、' +
              '迭代数、末 3 个残差与稳定性诊断，**不吐完整残差序列 / 整条 negativePivots**' +
              '（逐步逐迭代是几千个数，塞不进上下文）',
            properties: {
              loadFactor: {
                type: 'number',
                required: true,
                description: '最终载荷因子（力控制下收敛时 = 1）',
              },
              converged: {
                type: 'boolean',
                required: true,
                description: '是否收敛；false 时结果不可用（工作台 run 会直接失败）',
              },
              iterations: {
                type: 'number',
                integer: true,
                required: true,
                description: 'Newton 迭代总次数（所有增量步之和）',
              },
              loadSteps: {
                type: 'number',
                integer: true,
                required: true,
                description: '实际完成的载荷增量步数（折半重试时会多于请求值）',
              },
              residualTail: {
                type: 'array',
                required: true,
                items: { type: 'number' },
                description:
                  '末步残差序列的最后至多 3 个相对残差 ‖R‖/‖λF‖（收敛诊断用，不是完整历史）',
              },
              instability: {
                type: 'object',
                description:
                  '稳定性诊断（内核提供时才出现；缺省 = 旧内核未提供，**不是**"稳定"）。' +
                  'snapThrough=true 时结果落在跳跃后的分支，不能作为静力设计结果',
                properties: {
                  detected: {
                    type: 'boolean',
                    required: true,
                    description: '加载过程中负主元数增加过（跨过极限点/失稳）',
                  },
                  snapThrough: {
                    type: 'boolean',
                    required: true,
                    description:
                      '疑似跳支：载荷控制越过极限点时 Newton 可能收敛到跳跃后的分支；' +
                      'true 时结果不可用（工作台 run 会直接失败）',
                  },
                  firstUnstableStep: {
                    type: 'number',
                    integer: true,
                    description:
                      '失稳发生的增量步号（negativePivots 首个 ≥1 的下标 + 1）；' +
                      '全程稳定 / 未提供 negativePivots 时缺省。不吐整条数组',
                  },
                  warning: {
                    type: 'string',
                    description: '内核给出的人读警告（首次失稳步号等）；缺省 = 内核没写文案',
                  },
                },
              },
            },
          },
          pDelta: {
            type: 'object',
            description:
              'P-Δ（二阶）摘要（仅 analysisType=p-delta）：只给迭代数、收敛性、近临界标记与' +
              '末 3 个相对位移变化，**不吐完整迭代史**（逐轮变化率读不出更多结论，还挤上下文）。' +
              'nearCritical=true 时结果精度不足，必须做屈曲分析确认临界荷载',
            properties: {
              iterations: {
                type: 'number',
                integer: true,
                required: true,
                description: '几何刚度回代轮数（线性解是第 0 轮起点）',
              },
              converged: {
                type: 'boolean',
                required: true,
                description: '是否收敛；false 时结果不可用（工作台 run 会直接失败）',
              },
              nearCritical: {
                type: 'boolean',
                required: true,
                description:
                  '是否接近/越过临界荷载；true 时位移放大已逼近 1/(1−P/Pcr)，' +
                  '结果不可作为设计依据（工作台 run 会返回结果 + warning）',
              },
              iterationTail: {
                type: 'array',
                required: true,
                items: { type: 'number' },
                description:
                  '末轮迭代的相对位移变化，最多 3 个（收敛诊断用；第 1 项天然可以很大）',
              },
            },
          },
          arcLength: {
            type: 'object',
            description:
              '弧长法摘要（仅 analysisType=arc-length）：只给步骤数、收敛性、极限点与末态载荷因子，' +
              '**不吐整条路径**（每个路径点的完整位移是 (steps+1)×总自由度个数，塞不进上下文）。' +
              'limitPoint=true 时极限荷载 = limitPoint.loadFactor × 参考工况荷载；' +
              '末态不一定对应设计荷载，不能只凭位移/内力下结论',
            properties: {
              steps: {
                type: 'number',
                integer: true,
                required: true,
                description: '成功完成的增量步数（路径点数 = steps + 1，含 λ=0 初始点）',
              },
              converged: {
                type: 'boolean',
                required: true,
                description:
                  '是否走完请求的步数（**不是**"收敛到 λ=1"——弧长法没有目标载荷因子）；' +
                  'false 时工作台 run 会直接失败',
              },
              finalLoadFactor: {
                type: 'number',
                required: true,
                description:
                  '末态（路径最后一点）的载荷因子；不等于 1 很正常：可能还没加载到设计荷载，' +
                  '也可能已越过极限点落在远分支',
              },
              limitPoint: {
                type: 'object',
                description:
                  '载荷极限点（仅当路径上检测到 λ 局部极大时出现）。极限荷载 = loadFactor × 参考工况荷载；' +
                  '缺省 = 没有检测到，**不是**"极限点为零"（也可能只是步数不够）',
                properties: {
                  loadFactor: {
                    type: 'number',
                    required: true,
                    description: '首个局部极大的载荷因子（极限荷载系数）',
                  },
                  displacementNorm: {
                    type: 'number',
                    required: true,
                    description: '极限点的整条自由度位移范数 ‖u‖',
                  },
                },
              },
            },
          },
          responseSpectrum: {
            type: 'object',
            description:
              '反应谱摘要（仅 analysisType=response-spectrum）：给用了多少阶、三向累计质量参与比、' +
              '合成最大位移与警告，并带正幅值端力/反力摘要（幅值、无符号）。' +
              '**不吐逐自由度响应数组 / 逐阶模态响应 / 振型**；缺幅值能力时由 amplitude.omissions 说明',
            properties: SPECTRUM_SUMMARY_PROPERTIES,
          },
          responseSpectra: {
            type: 'array',
            description:
              '**所有**反应谱工况的摘要（按 cases 键序）。混合静力+RSA 模型也会给出，' +
              '不依赖 analysisType；与 responseSpectrum（只在主导分析类型为 response-spectrum 时出现）互补。' +
              '每项都带“幅值、无符号”的位移/端力/反力摘要与缺项说明',
            items: {
              type: 'object',
              properties: {
                caseName: {
                  type: 'string',
                  required: true,
                  description: '反应谱工况名（原样取自求解结果）',
                },
                ...SPECTRUM_SUMMARY_PROPERTIES,
              },
            },
          },
          envelopes: {
            type: 'array',
            description:
              '含 RSA 的 linear-add 组合包络摘要：每项带 min/max/governing 三分支的逐分量极值、' +
              '分项来源与缺项。与 cases 里的静力摘要并行读取，不能把包络当普通静力组合；' +
              '缺项时不在摘要里补 0',
            items: { type: 'object', properties: ENVELOPE_FIELDS },
          },
          modal: {
            type: 'object',
            description:
              '模态摘要（仅 analysisType=modal）：只给频率与收敛性，**不给振型数组**' +
              '（每阶振型长度 = 模型总自由度数，塞不进上下文，也不便于阅读）',
            properties: {
              frequencies: {
                type: 'array',
                required: true,
                items: { type: 'number' },
                description: '固有频率（Hz，按特征值升序）',
              },
              numModes: {
                type: 'number',
                integer: true,
                required: true,
                description: '实际提取的模态数（= frequencies.length；受自由度数限制可能少于请求值）',
              },
              converged: {
                type: 'boolean',
                required: true,
                description: '子空间迭代是否收敛；false 时频率只能当参考、不能写进计算书',
              },
            },
          },
          buckling: {
            type: 'object',
            description:
              '屈曲摘要（仅 analysisType=buckling）：临界荷载 = 因子 × 参考工况荷载；不给振型数组',
            properties: {
              factors: {
                type: 'array',
                required: true,
                items: { type: 'number' },
                description: '屈曲因子（升序，只含正值）',
              },
            },
          },
          timeHistory: {
            type: 'object',
            description:
              '时程摘要（仅 analysisType=time-history）：只给积分参数与**按峰值绝对值排序的前若干**' +
              '自由度峰值，**不吐整条位移历史**（步数 × 总自由度数是几万个数，塞不进上下文）',
            properties: {
              dt: {
                type: 'number',
                required: true,
                description: '时间步长（s）',
              },
              steps: {
                type: 'number',
                integer: true,
                required: true,
                description: '积分步数（历史长度 = steps + 1，含 t=0）',
              },
              peak: {
                type: 'array',
                required: true,
                description:
                  '峰值位移（按绝对值降序，最多 10 条；value 带符号。' +
                  'dof 是结果数组的扁平下标，分量 = dof % dofs，平动 m / 转动 rad）',
                items: {
                  type: 'object',
                  properties: {
                    dof: { type: 'number', integer: true, required: true },
                    value: { type: 'number', required: true },
                    time: { type: 'number', required: true },
                    unit: {
                      type: 'string',
                      required: true,
                      description: '量纲：平动 m、转动 rad（由 run 的每结点自由度数判定）',
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const lines: string[] = [value.note]
        if (value.modal !== undefined) {
          const frequencies = value.modal.frequencies.map(formatNumber).join('、')
          lines.push(
            `模态：${frequencies} Hz（${value.modal.numModes} 阶，` +
              `${value.modal.converged ? '已收敛' : '未收敛'}；振型数组不在摘要里）`,
          )
        }
        if (value.buckling !== undefined) {
          lines.push(
            `屈曲因子：${value.buckling.factors.map(formatNumber).join('、')}` +
              '（临界荷载 = 因子 × 参考工况荷载）',
          )
        }
        if (value.timeHistory !== undefined) {
          const peaks = value.timeHistory.peak
          lines.push(
            `时程：dt=${formatNumber(value.timeHistory.dt)} s，${value.timeHistory.steps} 步` +
              `（总时长 ${formatNumber(value.timeHistory.dt * value.timeHistory.steps)} s）；` +
              (peaks.length === 0
                ? '没有位移峰值'
                : `位移峰值（按绝对值取前 ${peaks.length} 个自由度）：` +
                  peaks
                    .map(
                      (item) =>
                        `dof ${item.dof} ${formatNumber(item.value)} ${item.unit} @ ${formatNumber(item.time)} s`,
                    )
                    .join('；')),
          )
        }
        if (value.nonlinear !== undefined) {
          const nonlinear = value.nonlinear
          lines.push(
            `几何非线性静力：载荷因子 ${formatNumber(nonlinear.loadFactor)}，` +
              `${nonlinear.loadSteps} 个增量步 / Newton 迭代 ${nonlinear.iterations} 次，` +
              `${nonlinear.converged ? '已收敛' : '未收敛（结果不可用）'}；` +
              `末步残差 ${nonlinear.residualTail.map(formatNumber).join(' → ') || '（无残差）'}` +
              '（完整残差序列不在摘要里）',
          )
        }
        if (value.pDelta !== undefined) {
          const pDelta = value.pDelta
          lines.push(
            `P-Δ（二阶）：几何刚度回代 ${pDelta.iterations} 轮，` +
              `${pDelta.converged ? '已收敛' : '未收敛（结果不可用）'}，` +
              `nearCritical=${pDelta.nearCritical ? 'true（精度不足，需做屈曲分析）' : 'false'}；` +
              `末轮相对位移变化 ${pDelta.iterationTail.map(formatNumber).join(' → ') || '（无迭代史）'}` +
              '（完整迭代史不在摘要里）',
          )
        }
        if (value.arcLength !== undefined) {
          const arcLength = value.arcLength
          lines.push(
            `弧长法：${arcLength.steps} 个增量步，` +
              `${arcLength.converged ? '已完成请求的步数' : '未走完请求的步数（结果不可用）'}；` +
              `末态载荷因子 ${formatNumber(arcLength.finalLoadFactor)}` +
              (arcLength.limitPoint === undefined
                ? '；未检测到载荷极限点（可能只是步数不够）'
                : `；极限点 λ=${formatNumber(arcLength.limitPoint.loadFactor)}` +
                  `（载荷范数 ${formatNumber(arcLength.limitPoint.displacementNorm)}；` +
                  '极限荷载 = 该 λ × 参考工况荷载）') +
              '（整条路径不在摘要里）',
          )
        }
        if (value.responseSpectrum !== undefined) {
          const spectrum = value.responseSpectrum
          const ratios = spectrum.massRatioByDir
            .map((ratio, dir) => `${SPECTRUM_DIR_NAMES[dir] ?? String(dir)}=${formatNumber(ratio)}`)
            .join('、')
          lines.push(
            `反应谱：${spectrum.method} 组合，用 ${spectrum.modesUsed} 阶，` +
              `累计质量参与比 ${ratios}（目标 ${formatNumber(spectrum.targetMassRatio)}）；` +
              `合成最大位移 ${formatNumber(spectrum.combinedMax)} m（dof ${spectrum.combinedDof}，` +
              '组合结果是幅值、无符号）' +
              '（逐自由度响应数组与逐阶模态响应不在摘要里）',
          )
          lines.push(`反应谱幅值：${describeSpectrumAmplitude(spectrum.amplitude)}`)
          if (spectrum.warnings !== undefined) {
            lines.push(`反应谱警告：${spectrum.warnings.join('；')}`)
          }
        }
        for (const spectrum of value.responseSpectra ??
          ([]) as readonly SpectrumCaseSummary[]) {
          if (value.analysisType === 'response-spectrum' && value.responseSpectrum !== undefined) {
            // 单数 responseSpectrum 已渲染第一个；复数列表只补其余工况。
            const firstCaseName = value.responseSpectra?.[0]?.caseName
            if (spectrum.caseName === firstCaseName) continue
          }
          lines.push(describeSpectrumCase(spectrum as SpectrumCaseSummary))
        }
        for (const envelope of value.envelopes ?? ([] as readonly EnvelopeSummary[])) {
          lines.push(describeEnvelopeSummary(envelope as EnvelopeSummary))
        }
        for (const item of value.cases) {
          const displacement = describeExtremumPair(item.maxDisplacement, '位移最大值缺失')
          const reaction = describeExtremumPair(item.maxReaction, '反力最大值缺失')
          const spring = describeSpring(item.spring)
          const mass = describeMass(item.mass)
          const endForces = describeEndForceExtrema(item)
          const notes = [item.note, item.elementForcesNote].filter(
            (note): note is string => note !== undefined,
          )
          const note = notes.length === 0 ? '' : `（${notes.join('；')}）`
          lines.push(
            `${item.caseName}：位移 ${displacement}；反力 ${reaction}${spring}${mass}${endForces}${note}`,
          )
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      // 编排层的错误（不是唯一入口 / 并发 / 工况名不存在 / 文档有问题）**原样抛出**：
      // 它们已经写清了"缺什么、怎么补"，在这里包一层"内部错误"只会丢掉修法。
      const run = await deps.analysis.run(args)
      const cases = summarizeCases(run)
      const stale = deps.analysis.stale
      const analysisType = runAnalysisType(run)
      const modal = modalSummaryOf(run, analysisType)
      const buckling = bucklingSummaryOf(run, analysisType)
      const timeHistory = timeHistorySummaryOf(run, analysisType)
      const nonlinear = nonlinearSummaryOf(run, analysisType)
      const pDelta = pDeltaSummaryOf(run, analysisType)
      const arcLength = arcLengthSummaryOf(run, analysisType)
      const responseSpectrum = responseSpectrumSummaryOf(run, analysisType)
      const responseSpectra = responseSpectraSummaryOf(run)
      const envelopes = envelopeSummariesOf(run)
      return {
        solverId: run.solverId,
        inputHash: run.inputHash,
        derivedFingerprint: run.derivedFingerprint,
        elapsedMs: run.elapsedMs,
        ranAt: run.ranAt,
        stale,
        analysisType,
        note: describeRun(run, cases, responseSpectra, envelopes, stale),
        ...(run.caseName === undefined ? {} : { caseName: run.caseName }),
        ...(run.skippedCombinations === undefined
          ? {}
          : { skippedCombinations: run.skippedCombinations }),
        ...(modal === undefined ? {} : { modal }),
        ...(buckling === undefined ? {} : { buckling }),
        ...(timeHistory === undefined ? {} : { timeHistory }),
        ...(nonlinear === undefined ? {} : { nonlinear }),
        ...(pDelta === undefined ? {} : { pDelta }),
        ...(arcLength === undefined ? {} : { arcLength }),
        ...(responseSpectrum === undefined ? {} : { responseSpectrum }),
        ...(responseSpectra.length === 0 ? {} : { responseSpectra }),
        ...(envelopes.length === 0 ? {} : { envelopes }),
        cases,
      }
    },
  })
}

type ReportedAnalysisType =
  | 'linear'
  | 'nonlinear-static'
  | 'arc-length'
  | 'p-delta'
  | 'modal'
  | 'buckling'
  | 'time-history'
  | 'response-spectrum'

/**
 * 工具输出里的分析类型。
 *
 * 只接受已实现的八类：结果由成功求解产生，理论上不可能出现别的值；
 * 真出现时**显式失败**而不是折成 linear——把 modal 结果标成静力会误导调用方。
 */
function runAnalysisType(run: AnalysisRun): ReportedAnalysisType {
  const type = run.analysisType ?? 'linear'
  if (
    type === 'linear' ||
    type === 'nonlinear-static' ||
    type === 'arc-length' ||
    type === 'p-delta' ||
    type === 'modal' ||
    type === 'buckling' ||
    type === 'time-history' ||
    type === 'response-spectrum'
  ) {
    return type
  }
  throw new Error(
    `求解结果的分析类型 ${type} 超出本工具的输出契约` +
      '（只支持 linear / nonlinear-static / arc-length / p-delta / modal / buckling / time-history / response-spectrum）：' +
      '这是求解器与工具表不一致，请先更新工具表。',
  )
}

/** 模态摘要；只保留频率与收敛性，**不吐振型数组**。 */
function modalSummaryOf(
  run: AnalysisRun,
  analysisType: ReportedAnalysisType,
): { frequencies: number[]; numModes: number; converged: boolean } | undefined {
  if (analysisType !== 'modal') return undefined
  const modal = firstOutcomeOfKind(run.result, 'modal')?.modal
  if (modal === undefined) {
    throw new Error(
      '分析类型是 modal，但求解结果没有 modal 字段：求解器没有按契约返回模态结果，' +
        '请检查求解器实现；这里不会用空数组假装"算了 0 阶"。',
    )
  }
  return {
    frequencies: [...modal.frequencies],
    numModes: modal.frequencies.length,
    converged: modal.converged,
  }
}

/** 屈曲摘要；只保留屈曲因子（临界荷载 = 因子 × 参考工况荷载）。 */
function bucklingSummaryOf(
  run: AnalysisRun,
  analysisType: ReportedAnalysisType,
): { factors: number[] } | undefined {
  if (analysisType !== 'buckling') return undefined
  const buckling = firstOutcomeOfKind(run.result, 'buckling')?.buckling
  if (buckling === undefined) {
    throw new Error(
      '分析类型是 buckling，但求解结果没有 buckling 字段：求解器没有按契约返回屈曲结果，' +
        '请检查求解器实现；这里不会用空数组假装"算了 0 阶"。',
    )
  }
  return { factors: [...buckling.factors] }
}

/** 摘要里最多给多少个自由度峰值（按绝对值排序）。 */
const TIME_HISTORY_PEAK_LIMIT = 10

/**
 * 时程摘要里的一条峰值。
 *
 * `value` 是**带符号**的位移（不是绝对值），单位取决于自由度分量
 * （平动 m / 转动 rad）；`dof` 是结果数组的扁平下标。
 */
interface TimeHistoryPeak {
  dof: number
  value: number
  time: number
  /** 量纲：平动 `m`、转动 `rad`（摘要必须自带单位，不能交给调用方猜 `dofs`）。 */
  unit: string
}

/**
 * 时程摘要；**只给 dt / steps / peak**，不吐整条位移历史。
 *
 * 位移历史是 `(steps+1) × 总自由度数` 个数（几万到几十万），塞不进上下文也读不出
 * 结论；工具层只给"哪些自由度动得最多、什么时候"。峰值按绝对值降序取前
 * {@link TIME_HISTORY_PEAK_LIMIT} 个——这不是"完整峰值表"，渲染时会注明。
 */
function timeHistorySummaryOf(
  run: AnalysisRun,
  analysisType: ReportedAnalysisType,
): { dt: number; steps: number; peak: TimeHistoryPeak[] } | undefined {
  if (analysisType !== 'time-history') return undefined
  const timeHistory = firstOutcomeOfKind(run.result, 'time-history')?.timeHistory
  if (timeHistory === undefined) {
    throw new Error(
      '分析类型是 time-history，但求解结果没有 timeHistory 字段：' +
        '求解器没有按契约返回时程结果，请检查求解器实现；' +
        '这里不会用空的峰值表假装"算了 0 步"。',
    )
  }
  const peak = [...timeHistory.peak]
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value) || a.dof - b.dof)
    .slice(0, TIME_HISTORY_PEAK_LIMIT)
    .map((item) => ({
      dof: item.dof,
      value: item.value,
      time: item.time,
      unit: displacementUnitOf(item.dof, run.dofs),
    }))
  return { dt: timeHistory.dt, steps: timeHistory.steps, peak }
}

/** 非线性摘要里残差最多给几个点（末步序列的最后 3 个）。 */
const NONLINEAR_RESIDUAL_TAIL_LIMIT = 3

/**
 * 几何非线性静力摘要；**只给载荷因子 / 收敛 / 迭代数 / 末 3 个残差 / 稳定性诊断**。
 *
 * 完整残差历史是「增量步 × 每步迭代」的二维数组（几千个点数），塞不进上下文，
 * 也读不出结论；收敛诊断真正需要的是**末步最后几个残差**（看它是不是降到目标量级）。
 * `loadSteps` 是内核**实际完成**的增量步数（折半重试时会多于请求值），
 * `stepIterations` / `residualHistory` 的长度与它一致。
 *
 * 稳定性诊断只给**结论**：`detected` / `snapThrough`，以及由 `negativePivots`
 * 首个 ≥1 的下标 +1 得到的 `firstUnstableStep`；**不吐整条 `negativePivots`**
 * （长度 = 增量步数，摘要里读不出更多结论）。`instability` 缺省有且只有一种含义：
 * 内核没提供诊断（旧内核），**不是**"诊断过且稳定"——那种情况 `detected=false`。
 *
 * `converged=false` 时**仍然如实返回**摘要（不抛错）：工具层的职责是报告求解器
 * 给出的真实标记，是否把不收敛当失败由编排层决定（`run()` 会直接抛错）。
 */
function nonlinearSummaryOf(
  run: AnalysisRun,
  analysisType: ReportedAnalysisType,
): {
  loadFactor: number
  converged: boolean
  iterations: number
  loadSteps: number
  residualTail: number[]
  instability?: {
    detected: boolean
    snapThrough: boolean
    firstUnstableStep?: number
    warning?: string
  }
} | undefined {
  if (analysisType !== 'nonlinear-static') return undefined
  const nonlinear = firstOutcomeOfKind(run.result, 'nonlinear')?.nonlinear
  if (nonlinear === undefined) {
    throw new Error(
      '分析类型是 nonlinear-static，但求解结果没有 nonlinear 字段：' +
        '求解器没有按契约返回增量 / 收敛信息，请检查求解器实现；' +
        '这里不会用 0 / 1 之类的占位值假装"收敛了"。',
    )
  }
  // 末步的残差序列（不是把所有步拼成一条）：最后 3 个是收敛诊断的关键。
  const lastSeries = nonlinear.residualHistory.at(-1) ?? []
  // 只有两个布尔标志都存在才给 instability：缺一个就说"稳定/不稳定"是编数据。
  // 旧内核的"未知"由编排层 warnings（会进入 note）显式报告。
  const hasStability =
    nonlinear.instabilityDetected !== undefined && nonlinear.snapThroughSuspected !== undefined
  const firstUnstableIndex = nonlinear.negativePivots?.findIndex((count) => count >= 1) ?? -1
  const instability = hasStability
    ? {
        detected: nonlinear.instabilityDetected === true,
        snapThrough: nonlinear.snapThroughSuspected === true,
        ...(firstUnstableIndex < 0 ? {} : { firstUnstableStep: firstUnstableIndex + 1 }),
        ...(nonlinear.instabilityWarning === undefined
          ? {}
          : { warning: nonlinear.instabilityWarning }),
      }
    : undefined
  return {
    loadFactor: nonlinear.loadFactor,
    converged: nonlinear.converged,
    iterations: nonlinear.iterations,
    loadSteps: nonlinear.loadSteps,
    residualTail: [...lastSeries.slice(-NONLINEAR_RESIDUAL_TAIL_LIMIT)],
    ...(instability === undefined ? {} : { instability }),
  }
}

/** P-Δ 摘要里迭代史最多给几个点（末轮的最后一个 3 项）。 */
const PDELTA_ITERATION_TAIL_LIMIT = 3

/**
 * P-Δ（二阶）摘要；**只给迭代数 / 收敛 / 近临界 / 末 3 个相对位移变化**。
 *
 * 完整迭代史是逐轮一个数（`iterations` 个），读不出比"末项是否降到容差量级"
 * 更多的结论，却会挤占上下文；诊断真正需要的是末轮最后几个变化率。
 * 与非线性摘要同一分工：`converged=false` 时**仍然如实返回**摘要（不抛错），
 * 是否把不收敛当失败由编排层决定（`run()` 会直接抛错）。
 *
 * `nearCritical` 必须出现在摘要里且与 `converged` 并列：`converged=true` 不等于
 * "结果可作设计依据"——放大系数逼近 `1/(1−P/Pcr)` 时精度已不足。
 */
function pDeltaSummaryOf(
  run: AnalysisRun,
  analysisType: ReportedAnalysisType,
): {
  iterations: number
  converged: boolean
  nearCritical: boolean
  iterationTail: number[]
} | undefined {
  if (analysisType !== 'p-delta') return undefined
  const pDelta = firstOutcomeOfKind(run.result, 'p-delta')?.pDelta
  if (pDelta === undefined) {
    throw new Error(
      '分析类型是 p-delta，但求解结果没有 pDelta 字段：' +
        '求解器没有按契约返回迭代 / 收敛信息，请检查求解器实现；' +
        '这里不会用 0 之类的占位值假装"收敛了"。',
    )
  }
  // 全量迭代史只取末轮最后 3 个：收敛性看最后一项是否降到容差量级。
  const history = pDelta.iterationHistory ?? []
  return {
    iterations: pDelta.iterations,
    converged: pDelta.converged,
    nearCritical: pDelta.nearCritical,
    iterationTail: [...history.slice(-PDELTA_ITERATION_TAIL_LIMIT)],
  }
}

/**
 * 弧长法摘要；**只给步骤数 / 收敛 / 极限点 / 末态载荷因子**。
 *
 * 整条路径是 `(steps+1)` 个 `{λ, ‖u‖}` 对（最多几百对），而完整位移路径是
 * `(steps+1) × 总自由度`（几十万个数）——两者都不进摘要。工具层真正需要的是：
 *  - 路径走了多少步、是否走完（`converged`）；
 *  - **有没有越过极限点、极限荷载是多少**（极限荷载 = 极限点 λ × 参考工况荷载）；
 *  - 末态 λ（读者据此判断末态是不是设计荷载下的静力解）。
 *
 * `converged=false` 时**仍然如实返回**摘要（不抛错）：是否把不完整路径当失败
 * 由编排层决定（`run()` 会直接抛错）。`limitPoint` 缺省 = 没有检测到极限点，
 * 不是"极限点为零"。
 */
function arcLengthSummaryOf(
  run: AnalysisRun,
  analysisType: ReportedAnalysisType,
): {
  steps: number
  converged: boolean
  finalLoadFactor: number
  limitPoint?: { loadFactor: number; displacementNorm: number }
} | undefined {
  if (analysisType !== 'arc-length') return undefined
  const arcLength = firstOutcomeOfKind(run.result, 'arc-length')?.arcLength
  if (arcLength === undefined) {
    throw new Error(
      '分析类型是 arc-length，但求解结果没有 arcLength 字段：' +
        '求解器没有按契约返回路径 / 收敛信息，请检查求解器实现；' +
        '这里不会用 0 之类的占位值假装"走完了"。',
    )
  }
  const finalPoint = arcLength.path.at(-1)
  if (finalPoint === undefined) {
    throw new Error(
      '弧长法结果的 path 为空：连 λ=0 的未变形初始点都没有，' +
        '无法报告末态载荷因子。这是求解器契约缺陷，请检查实现。',
    )
  }
  return {
    steps: arcLength.steps,
    converged: arcLength.converged,
    finalLoadFactor: finalPoint.loadFactor,
    ...(arcLength.limitPointDetected === true && arcLength.limitPoint !== undefined
      ? {
          limitPoint: {
            loadFactor: arcLength.limitPoint.loadFactor,
            displacementNorm: arcLength.limitPoint.displacementNorm,
          },
        }
      : {}),
  }
}

/**
 * 反应谱摘要；只给"用了多少阶 / 三向累计参与比 / 合成后最大位移 / 警告"。
 *
 * **不吐**逐自由度响应（长度 = 总自由度数）与逐阶模态响应：那是程序化后处理用的
 * 数组，塞进上下文既读不出结论、也会挤掉真正有用的信息（同 modal/时程的立场）。
 *
 * 组合结果是**幅值**：SRSS/CQC/ABS 都对振型整体变号不变，因此摘要只报最大幅值
 * 及其自由度下标，不假装有"正负方向"。
 */
function responseSpectrumSummaryOf(
  run: AnalysisRun,
  analysisType: ReportedAnalysisType,
): Omit<SpectrumCaseSummary, 'caseName'> | undefined {
  if (analysisType !== 'response-spectrum') return undefined
  const spectrum = firstOutcomeOfKind(run.result, 'response-spectrum')?.responseSpectrum
  if (spectrum === undefined) {
    throw new Error(
      '分析类型是 response-spectrum，但求解结果没有 responseSpectrum 字段：' +
        '求解器没有按契约返回谱组合结果，请检查求解器实现；' +
        '这里不会用全 0 位移假装"算完了"。',
    )
  }
  return summarizeSpectrumOutcome(spectrum, run.dofs, '反应谱结果')
}

/** 峰值里绝对值最大的一个；空数组返回 `undefined`（不是补一个 0）。 */
function topPeakValue(  peak: readonly { readonly dof: number; readonly value: number; readonly time: number }[],
): { dof: number; value: number; time: number } | undefined {
  let top: { dof: number; value: number; time: number } | undefined
  for (const item of peak) {
    if (top === undefined || Math.abs(item.value) > Math.abs(top.value)) {
      top = { dof: item.dof, value: item.value, time: item.time }
    }
  }
  return top
}

/**
 * 位移分量对应的单位：平动 m、转动 rad。
 *
 * `dofs` 是每结点自由度数（3 = 只平动，6 = 平动 + 转动）；分量下标 ≥ 3 才是转动。
 * 缺 `dofs` / 非法值时按平动处理——单位是展示信息，不该让摘要因此失败。
 */
function displacementUnitOf(dof: number, dofs: number): string {
  const perNode = Number.isInteger(dofs) && dofs > 0 ? dofs : 6
  const component = dof % perNode
  return perNode > 3 && component >= 3
    ? DISPLACEMENT_ROTATION_UNIT
    : DISPLACEMENT_TRANSLATION_UNIT
}

/** 反力分量对应的单位：平动 N、转动 N·m（口径同 `displacementUnitOf`）。 */
function reactionUnitOf(dof: number, dofs: number): string {
  const perNode = Number.isInteger(dofs) && dofs > 0 ? dofs : 6
  const component = dof % perNode
  return perNode > 3 && component >= 3
    ? REACTION_ROTATION_UNIT
    : REACTION_TRANSLATION_UNIT
}

/* ────────────────────────────── struct.check ────────────────────────────── */

/** 错误转一行文本：`String(error)` 对 `{ toString: () => '' }` 之类的值会给出空串。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法格式化的错误>'
  }
}

function checkTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.check',
    impact: 'read',
    description:
      '对最近一次成功求解结果跑规范验算，返回三态结论（通过/不通过/跳过）与逐条判据的' +
      '作用/抗力/单位/工况。结果已过期时显式失败（请先重新 struct.run）；' +
      '零规格或全部跳过时 verdict 为 none，并明确写出"未配置"/"全部跳过"——绝不渲染成通过。',
    parameters: {
      checkIds: {
        type: 'array',
        items: { type: 'string' },
        description:
          '只跑指定验算 id；省略跑全部已登记的。' +
          '给了清单就必须全是已登记 id（拼错的会显式失败并列出可用 id）；空数组表示显式一条都不跑',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          verdict: {
            type: 'string',
            required: true,
            enum: ['none', 'pass', 'fail'],
            description:
              '总体结论；none 表示没有结论（零规格或全部跳过），不等于通过。' +
              '映射自逐条 checks[].verdict（pass/fail/skipped）：任一 fail → fail；' +
              '无 fail 且有 pass → pass；没有一条 pass 也没有一条 fail（全部 skipped）→ none',
          },
          total: { type: 'number', integer: true, required: true, description: '实际跑了多少条判据' },
          pass: { type: 'number', integer: true, required: true, description: '通过条数' },
          fail: { type: 'number', integer: true, required: true, description: '不通过条数' },
          skipped: { type: 'number', integer: true, required: true, description: '跳过条数' },
          summary: {
            type: 'string',
            required: true,
            description:
              '一句话结论；verdict 为 none 时**必须**明确写"未配置规范验算"或"全部跳过（原因…）"',
          },
          checks: {
            type: 'array',
            required: true,
            description: '逐条判据；顺序即验算规格的注册顺序（计算书章节顺序）',
            items: { type: 'object', properties: CHECK_ITEM_FIELDS },
          },
        },
      },
      render: (_args, value) => {
        const lines: string[] = [value.summary]
        for (const item of value.checks) {
          const target = targetText(item)
          const label = target.length === 0 ? item.checkId : `[${target}] ${item.checkId}`
          if (item.verdict === 'skipped') {
            lines.push(
              `- 跳过 ${label}：${item.criterion}（${item.skipReason ?? '未说明原因'}）`,
            )
            continue
          }
          if (item.verdict === 'fail') {
            const numbers =
              item.demand === undefined || item.capacity === undefined
                ? ''
                : `；作用 ${formatNumber(item.demand)} / 抗力 ${formatNumber(item.capacity)}` +
                  (item.unit === undefined ? '' : ` ${item.unit}`)
            lines.push(`- 不通过 ${label}：${item.criterion}${numbers}`)
          }
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute(args) {
      const analysis = deps.analysis

      // 过期判定放在最前面：编排层也会拒绝，但它的提示说"重新 run()"，
      // 工具层要说清是哪个工具（struct.run），模型才接得上下一步。
      if (analysis.stale) {
        throw new Error(
          '结果已过期，请重新 struct.run：当前文档与最近一次求解的输入不一致（inputHash 已变），' +
            '用旧结果算出的判据会和眼前的模型对不上，而"通过"二字最容易被当真。',
        )
      }

      const options = args.checkIds === undefined ? {} : { checkIds: args.checkIds }
      let results: readonly CheckResult[]
      try {
        results = analysis.runChecks(options)
      } catch (error) {
        const message = messageOf(error)
        // 只是"还没有结果"这一种情况需要补工具名换算；并发（"首次求解正在进行，
        // 已 X ms"）、未登记 id、规范插件实现错误都**原样透传**——它们自带修法，
        // 而并发那条里的"已 X ms"只有编排层知道。
        //
        // ⚠️ 这里靠 workbench 的错误文案锚定（`还没有成功求解过，无法验算`）。
        // 若 workbench 将来改了这句话，这段追加的"工具表里对应 struct.run"提示
        // 会**消失**，但 workbench 的原文仍会原样透传给用户——不会吞错，只是少一句
        // 工具名换算。解除条件：workbench 导出结构化的错误码（或 `AnalysisRun`
        // 之外的"是否有结果"查询），届时改判错误码，不再匹配字符串。
        if (message.includes('还没有成功求解过，无法验算')) {
          throw new Error(
            `${message}（工具表里对应的就是 ${RUN_TOOL}：跑完再调用 struct.check。）`,
          )
        }
        throw error
      }

      const summary = summarizeChecks(results)
      // 分组名只在确有 group 目标时才查（`document()` 是深副本，代价不小）。
      const groupNames = groupNamesOf(analysis, results)
      const checks = results.map((result) => toCheckItem(result, groupNames))
      return {
        verdict: summary.verdict,
        total: summary.total,
        pass: summary.pass,
        fail: summary.fail,
        skipped: summary.skipped,
        summary: describeCheckSummary(summary, analysis.checkSpecs().length, checks),
        checks,
      }
    },
  })
}

/* ────────────────────────── struct.query_result ────────────────────────── */

/**
 * 当前文档的 error 数（**展示口径**，来自 `documentIssues()`）。
 *
 * 只用于给工具输出带上"文档有多坏"的可读数字；**不能**用来推断能否分析——
 * 那由 `analysisBlocked()`（打开时的判定）回答，两者口径可能不同。
 *
 * 尚未打开文档时返回 0：`documentIssues()` 唯一会抛的情况就是"还没有打开文档"，
 * 此时没有文档可谈"文档问题"。这是状态查询，不该因为没打开而整条失败。
 */
function documentErrorCount(analysis: StructAnalysisService): number {
  try {
    return analysis.documentIssues().filter((issue) => issue.severity === 'error').length
  } catch {
    return 0
  }
}

/**
 * `struct.query_result` 只回答**状态**，不复制任何结果数值。
 *
 * 因此这里**没有** `spring` / `mass` / `endForces` 字段：本工具不输出位移/反力/
 * 端力/质量之类的数值，单独给某一类会破坏"两个工具口径一致"——数值摘要的唯一
 * 出口是 `struct.run`。若将来本工具开始返回逐工况数值，`spring` / `mass` /
 * `endForces` 必须与 `struct.run` 的 `cases[]` **同形状**一起加
 * （缺省语义同样保持：缺字段 = 求解器没给）。
 */
function queryResultTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.query_result',
    impact: 'read',
    description:
      '查当前结果状态：有没有可用结果、是否已过期（stale）、文档是否只能编辑' +
      '（analysisBlocked + error 数）、inputHash/耗时/求解器。' +
      '不知道要不要重新 struct.run、或想确认上次算的是哪份输入时先调它。' +
      'analysisBlocked=true 时界面应禁用求解/验算（修好后需重新打开文档才恢复）；' +
      '结果过期时只报 stale=true，**不返回旧数值**。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          hasResult: {
            type: 'boolean',
            required: true,
            description: '当前是否有**可用**结果；过期结果不算有',
          },
          stale: {
            type: 'boolean',
            required: true,
            description: '最近一次求解是否已过期（true 时不提供旧数值）',
          },
          analysisBlocked: {
            type: 'boolean',
            required: true,
            description:
              '文档是否只能编辑、不能分析（editable 打开时存在内容层 error）。' +
              'true 时求解/验算入口应禁用；编辑修好**不会**自动解除，必须重新打开文档',
          },
          errorCount: {
            type: 'number',
            integer: true,
            required: true,
            description:
              '当前文档的 error 级问题数（展示口径，来自 documentIssues）。' +
              '>0 时求解会被拒绝；它不用于判定 analysisBlocked（两者口径不同）',
          },
          note: { type: 'string', required: true, description: '一句话状态与下一步该做什么' },
          inputHash: { type: 'string', description: '可用结果的完整派生 IR 哈希' },
          elapsedMs: { type: 'number', description: '可用结果的求解耗时（毫秒）' },
          solverId: { type: 'string', description: '可用结果的求解器 id' },
          ranAt: { type: 'string', description: '可用结果的求解完成时刻（ISO-8601）' },
          caseName: { type: 'string', description: '可用结果只解了某个工况时原样给出' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.note }],
    },
    execute() {
      const analysis = deps.analysis
      // 分析禁令先报：此时 result() 也是 undefined、stale 也是 false，
      // 若落到"还没有可用结果：请先 struct.run"就是错误指引——run 只会再被拒。
      const analysisBlocked = analysis.analysisBlocked()
      const errorCount = documentErrorCount(analysis)
      if (analysisBlocked) {
        return {
          hasResult: false,
          stale: false,
          analysisBlocked,
          errorCount,
          note:
            `当前文档只能编辑（${errorCount} 项 error），求解/验算已被禁止：` +
            '请先修正文档问题，然后重新打开文档（重新 open）恢复分析；' +
            '编辑本身不会自动解除禁令，现在调用 struct.run / struct.check 只会被拒绝。',
        }
      }

      // 先取结果再读 stale：两者都是同步读、中间不会插进编辑，
      // 因此不会出现"读到结果却报过期"的自相矛盾组合。
      const run = analysis.result()
      if (run !== undefined) {
        const caseName = run.caseName === undefined ? '' : `，本次只解了工况「${run.caseName}」`
        return {
          hasResult: true,
          stale: false,
          analysisBlocked,
          errorCount,
          note:
            `有可用结果：求解器 ${run.solverId}，耗时 ${run.elapsedMs} ms，` +
            `inputHash ${run.inputHash}${caseName}。`,
          inputHash: run.inputHash,
          elapsedMs: run.elapsedMs,
          solverId: run.solverId,
          ranAt: run.ranAt,
          ...(run.caseName === undefined ? {} : { caseName: run.caseName }),
        }
      }

      if (analysis.stale) {
        return {
          hasResult: false,
          stale: true,
          analysisBlocked,
          errorCount,
          note:
            '最近一次求解结果已过期（当前文档与它绑定的 inputHash 不一致），' +
            '因此不提供旧数值；请重新调用 struct.run 得到与当前模型一致的结果。',
        }
      }

      return {
        hasResult: false,
        stale: false,
        analysisBlocked,
        errorCount,
        note:
          '还没有可用结果：请先调用 struct.run 完成一次求解。' +
          '若尚未打开结构项目，请让应用先打开一个；若一次求解刚刚发起、仍在进行中，请等它结束后再查。',
      }
    },
  })
}

/* ───────────────────────────── struct.capacity ───────────────────────────── */

/**
 * 容量提案的输出字段（逐构件）。
 *
 * 平铺 `myI/mzI/myJ/mzJ` 而不是塞一个四元组：工具输出要能直接读，
 * 嵌套一层对模型没有额外信息，却更容易读错端。`existing` 保留原值，
 * 才能解释"这条提案会不会覆盖用户填过的数"。
 */
const CAPACITY_PROPOSAL_FIELDS = {
  memberId: { type: 'number', integer: true, required: true, description: '构件 id（输出按它升序）' },
  memberName: { type: 'string', required: true, description: '构件名（可能为空字符串）' },
  sectionName: { type: 'string', required: true, description: '截面名' },
  grade: { type: 'string', required: true, description: '规范化后的钢牌号（如 Q355）' },
  status: {
    type: 'string',
    required: true,
    enum: ['consistent', 'differs', 'unset'],
    description:
      '与文档已有容量的关系：unset 两端都没填；differs 至少一端不同或只填了一端；' +
      'consistent 两端都在 0.1% 容差内（容差与复核判据共用）',
  },
  myI: { type: 'number', required: true, description: 'i 端绕局部 y 的容量（N·m）' },
  mzI: { type: 'number', required: true, description: 'i 端绕局部 z 的容量（N·m）' },
  myJ: { type: 'number', required: true, description: 'j 端绕局部 y 的容量（N·m）' },
  mzJ: { type: 'number', required: true, description: 'j 端绕局部 z 的容量（N·m）' },
  existing: {
    type: 'object',
    description: '文档里已填的容量（只含实际声明了的端）；没有则不出现',
    properties: {
      myI: { type: 'number', description: 'i 端 my（N·m）' },
      mzI: { type: 'number', description: 'i 端 mz（N·m）' },
      myJ: { type: 'number', description: 'j 端 my（N·m）' },
      mzJ: { type: 'number', description: 'j 端 mz（N·m）' },
    },
  },
} as const

/**
 * `struct.capacity`——**只读**：规范插件给出的塑性铰容量提案。
 *
 * 不改文档：回填是 workbench 命令 `fillPlasticHinges` 的事（一次可撤销编辑）。
 * 本工具回答三件事：
 *
 *  - 每根梁/柱的 `M_pl` 规范值是多少（两端 `my/mz`）；
 *  - 文档里已填的容量与规范值是否一致（`status`）；
 *  - 为什么某些构件没有提案（`notes`，如材料非钢 / 没有显式牌号 / 变截面）。
 *
 * `problems` 非空时 `ok: false`：那表示文档数据让提案整体不可信（例如已有
 * `plasticHinge` 是 `NaN`），调用方**不应**据此回填。
 *
 * ## 牌号从哪来
 *
 * `grades` 是**临时的显式入口**：牌号是规范体系里的身份，不从 `material.name`
 * 解析（改文案不该改变承载力）。将来由"规范标注层"（`codeAssignments`，
 * 不进派生 / IR / `inputHash`）承载；届时本参数应改为从文档读取并废弃。
 */
function capacityTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: CAPACITY_TOOL_NAME,
    impact: 'read',
    description:
      '只读：返回规范插件给每根梁/柱算出的塑性铰容量提案（两端 my/mz，N·m）与' +
      '与文档已有容量的一致性（unset/differs/consistent），以及拿不到提案的原因。' +
      '不写文档；回填请用工作台命令 fillPlasticHinges。problems 非空时 ok=false。',
    parameters: {
      grades: {
        type: 'array',
        description:
          '材料 id → 钢牌号，如 [{ materialId: 2, grade: "Q355" }]。' +
          '⚠️ 临时入口：牌号是规范体系里的身份，不从材料名解析；将来由规范标注层提供。' +
          '缺某材料时该材料的构件进 notes，不给提案（不猜）。',
        items: {
          type: 'object',
          properties: {
            materialId: {
              type: 'number',
              integer: true,
              required: true,
              description: '文档 materials[].id',
            },
            grade: {
              type: 'string',
              required: true,
              description: '规范牌号（Q355 / Q355B / q355 均可，按规范表规范化）',
            },
          },
        },
      },
      providerId: {
        type: 'string',
        description:
          '使用哪个容量提案提供者；登记了多个规范插件时必须给，缺省用唯一登记的那个',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: {
            type: 'boolean',
            required: true,
            description: 'problems 为空才为 true；false 表示提案整体不可信，不应回填',
          },
          count: { type: 'number', integer: true, required: true, description: '提案条数' },
          proposals: {
            type: 'array',
            required: true,
            description: '按 memberId 升序；无法提案的构件不在这里（原因在 notes）',
            items: { type: 'object', properties: CAPACITY_PROPOSAL_FIELDS },
          },
          notes: {
            type: 'array',
            required: true,
            items: { type: 'string' },
            description: '单根构件拿不到提案的原因（可操作）',
          },
          problems: {
            type: 'array',
            required: true,
            items: { type: 'string' },
            description: '文档数据问题；非空时 ok=false、不应回填',
          },
          provider: {
            type: 'string',
            description: '实际使用的容量提案提供者 id（由规范插件登记）',
          },
          summary: { type: 'string', required: true, description: '一句话结论' },
        },
      },
      render: (_args, value) => {
        const lines: string[] = [value.summary]
        for (const proposal of value.proposals) {
          lines.push(
            `- 构件 ${proposal.memberId}（${proposal.memberName || '未命名'}，` +
              `${proposal.sectionName}，${proposal.grade}）` +
              `my=${formatNumber(proposal.myI)} / mz=${formatNumber(proposal.mzI)} N·m，` +
              `status=${proposal.status}`,
          )
        }
        for (const note of value.notes) lines.push(`- 注意：${note}`)
        for (const problem of value.problems) lines.push(`- 问题：${problem}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute(args) {
      const analysis = deps.analysis

      const gradeByMaterial: Record<number, string> = {}
      const duplicated = new Set<number>()
      for (const entry of args.grades ?? []) {
        if (Object.hasOwn(gradeByMaterial, entry.materialId)) duplicated.add(entry.materialId)
        gradeByMaterial[entry.materialId] = entry.grade
      }
      if (duplicated.size > 0) {
        throw new Error(
          `grades 里材料 id 重复：${[...duplicated].join('、')}。` +
            '同一材料不能同时给两个牌号——请合并成一条（用哪套规范是调用方的决定，' +
            '工具不会替你挑一个）。',
        )
      }

      if (analysis.plasticHingeProposals === undefined) {
        throw new Error(
          '本次装配的编排服务没有提供塑性铰容量提案能力（plasticHingeProposals）：' +
            '请装配提供它的工作台与规范插件（如 @building-in-one/bio-plugin-struct-workbench + ' +
            '@building-in-one/bio-plugin-norm-cn），或不要调用本工具。',
        )
      }

      let result
      try {
        result = analysis.plasticHingeProposals({
          ...(args.providerId === undefined ? {} : { providerId: args.providerId }),
          ...(args.grades === undefined ? {} : { gradeByMaterial }),
        })
      } catch (error) {
        const message = messageOf(error)
        if (message.includes('没有打开文档')) {
          throw new Error(
            `${message}（工具表里没有打开文档的能力：请让应用先打开结构项目，再调用 ${CAPACITY_TOOL_NAME}。）`,
          )
        }
        throw error
      }

      if (result.provider === undefined) {
        // 没有装配任何 provider（或登记多个却没指定）：这是装配问题，不是"没有提案"。
        // 直接失败并给出修法，绝不返回"0 条提案"让调用方以为模型不需要设铰。
        throw new Error(
          `无法得到塑性铰容量提案：${result.notes.join('；') || '没有装配任何容量提案提供者。'}` +
            '请装配提供它的规范插件（如 @building-in-one/bio-plugin-norm-cn），' +
            '或用 providerId 指定已有的提供者。',
        )
      }

      const proposals = [...result.proposals]
        .sort((left, right) => left.memberId - right.memberId)
        .map((proposal) => ({
          memberId: proposal.memberId,
          memberName: proposal.memberName,
          sectionName: proposal.sectionName,
          grade: proposal.grade,
          status: proposal.status,
          myI: proposal.capacity.myI,
          mzI: proposal.capacity.mzI,
          myJ: proposal.capacity.myJ,
          mzJ: proposal.capacity.mzJ,
          ...(proposal.existing === undefined ? {} : { existing: proposal.existing }),
        }))

      const counts = { unset: 0, differs: 0, consistent: 0 }
      for (const proposal of proposals) counts[proposal.status] += 1
      const summary =
        `${proposals.length} 根构件有容量提案（unset ${counts.unset}、differs ${counts.differs}、` +
        `consistent ${counts.consistent}；提供者 ${result.provider.id}）` +
        (result.problems.length === 0
          ? ''
          : `；${result.problems.length} 项问题使提案整体不可信，不应回填`) +
        (result.proposals.length === 0 ? '。没有提案的原因见 notes。' : '。')

      return {
        ok: result.problems.length === 0,
        count: proposals.length,
        proposals,
        notes: [...result.notes],
        problems: [...result.problems],
        provider: result.provider.id,
        summary,
      }
    },
  })
}

/* ────────────────────────── struct.run_staged ────────────────────────── */

/** 一阶段摘要（工具输出；不吐原始位移/端力数组）。 */
interface StageSummary {
  readonly stageId: number
  readonly name: string
  readonly inputHash: string
  readonly activeMembers: number
  readonly activeElementCount: number
  readonly newElementCount: number
  readonly maxDisplacement?: ExtremumSummary
  readonly maxReaction?: ExtremumSummary
  readonly maxBendingMoment?: EndForceExtremum
  readonly maxAxialForce?: EndForceExtremum
  readonly notes?: string
  readonly warnings?: readonly string[]
}

/** 阶段累计量的极值摘要；端力经统一入口过滤口径（与 struct.run 同一套）。 */
function summarizeStage(stage: StagedStageResult, dofs: number): StageSummary {
  const displacement = splitMaxAbsComponent(stage.cumulative.displacements, dofs, '位移')
  const maxDisplacement = toExtremumSummary(
    displacement,
    DISPLACEMENT_TRANSLATION_UNIT,
    DISPLACEMENT_ROTATION_UNIT,
  )

  const notes: string[] = []
  if (displacement.problem !== undefined) notes.push(displacement.problem)

  let maxReaction: ExtremumSummary | undefined
  if (stage.cumulative.reactions === undefined) {
    notes.push('求解器没有导出本阶段累计反力（缺省 ≠ 0）')
  } else {
    const reaction = splitMaxAbsComponent(stage.cumulative.reactions, dofs, '反力')
    maxReaction = toExtremumSummary(reaction, REACTION_TRANSLATION_UNIT, REACTION_ROTATION_UNIT)
    if (reaction.problem !== undefined) notes.push(reaction.problem)
  }

  let maxBendingMoment: EndForceExtremum | undefined
  let maxAxialForce: EndForceExtremum | undefined
  if (stage.cumulative.endForces === undefined) {
    notes.push('求解器没有导出本阶段累计端力（缺省 ≠ 0）')
  } else {
    // 复用 struct.run 的端力摘要：同一套"只对局部元组取极值、跳过全局分量"的规则。
    const table: ElementLocalEndForces = stage.cumulative.endForces
    const endForces = summarizeEndForces({ localEndForces: table })
    maxBendingMoment = endForces.maxBendingMoment
    maxAxialForce = endForces.maxAxialForce
    const note = endForces.problem ?? endForces.note
    if (note !== undefined) notes.push(note)
  }

  return {
    stageId: stage.stageId,
    name: stage.name,
    inputHash: stage.inputHash,
    activeMembers: stage.members.length,
    activeElementCount: stage.activeElements.length,
    newElementCount: stage.elements.length,
    ...(maxDisplacement === undefined ? {} : { maxDisplacement }),
    ...(maxReaction === undefined ? {} : { maxReaction }),
    ...(maxBendingMoment === undefined ? {} : { maxBendingMoment }),
    ...(maxAxialForce === undefined ? {} : { maxAxialForce }),
    ...(notes.length === 0 ? {} : { notes: notes.join('；') }),
    ...(stage.warnings.length === 0 ? {} : { warnings: [...stage.warnings] }),
  }
}

/**
 * `struct.run_staged`——逐阶段（施工阶段）求解，返回**阶段摘要**。
 *
 * 只读、幂等：结果不入文档，按阶段哈希绑定输入；改了模型之后必须重新调用。
 * 摘要给"阶段数 + 每阶段累计最大位移 / 最大反力 / 最大弯矩 / 最大轴力 +
 * 激活构件数 + 警告"，**不吐**原始位移与端力数组（几万个数塞不进上下文）。
 *
 * 与 `struct.run` 的关系：两者是并列的两条运行路径（ADR-0022 §五），
 * 结果分槽缓存、互不顶替。**阶段结果不喂使用阶段验算**：`struct.check` 对
 * 阶段结果一律返回 `skipped` + 原因，要验算请先 `struct.run`。
 */
function runStagedTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: RUN_STAGED_TOOL,
    impact: 'read',
    description:
      '对当前已打开的结构项目做**逐阶段（施工阶段）**求解（ADR-0022）：每个阶段解一次' +
      '增量问题并把增量累加成阶段末总量（新结点的刚体延伸、端力按单元累加都在编排层完成）。' +
      '返回阶段数、阶段哈希、每阶段的累计最大位移/最大反力/最大弯矩/最大轴力、' +
      '新增激活构件数与警告；不吐原始位移/端力数组。' +
      '与 struct.run 并列：一次性结果与阶段结果分槽缓存、互不顶替；' +
      '文档没有施工阶段、或分析类型不是 linear 时会显式失败（非线性阶段化未实现）。' +
      '**阶段结果不喂使用阶段验算**：struct.check 对它一律 skipped + 原因，要验算请先 struct.run。' +
      '本工具不修改文档，可安全重试。',
    parameters: {
      solverId: {
        type: 'string',
        description:
          '指定求解器 id（对拍时用作基准）；省略则按完整模型与已登记求解器自动选一个。' +
          '整次阶段运行共用一个求解器；指定的求解器算不了时显式失败，不会悄悄换一个',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          stageCount: { type: 'number', integer: true, required: true, description: '阶段数' },
          inputHash: {
            type: 'string',
            required: true,
            description: 'hashStagedAnalysis(阶段子模型)：阶段结果与输入的绑定凭据',
          },
          solverId: { type: 'string', required: true, description: '实际使用的求解器 id' },
          derivedFingerprint: {
            type: 'string',
            required: true,
            description: '派生规则指纹（规则变了但 IR 未变时也能看出来）',
          },
          elapsedMs: { type: 'number', required: true, description: '本次阶段化运行耗时（毫秒）' },
          ranAt: { type: 'string', required: true, description: '完成时刻（ISO-8601）' },
          stale: {
            type: 'boolean',
            required: true,
            description: '阶段结果是否已过期；刚算完应为 false（若为 true 请重新调用它）',
          },
          note: { type: 'string', required: true, description: '一句话结论（阶段数、警告数）' },
          warnings: {
            type: 'array',
            description: '所有阶段的非致命提示（缺省 = 没有提示，不是空数组）',
            items: { type: 'string' },
          },
          stages: {
            type: 'array',
            required: true,
            description: '按施工顺序的阶段摘要；不含原始位移/反力/端力数组',
            items: {
              type: 'object',
              properties: {
                stageId: { type: 'number', integer: true, required: true, description: '文档层阶段 id' },
                name: { type: 'string', required: true, description: '阶段名（结果的键）' },
                inputHash: {
                  type: 'string',
                  required: true,
                  description: '该阶段子 IR 的 hashAnalysisModel（溯源用）',
                },
                activeMembers: {
                  type: 'number',
                  integer: true,
                  required: true,
                  description: '本阶段新增激活的构件数',
                },
                newElementCount: {
                  type: 'number',
                  integer: true,
                  required: true,
                  description: '本阶段新增激活的单元数',
                },
                activeElementCount: {
                  type: 'number',
                  integer: true,
                  required: true,
                  description: '阶段末的累计活动单元数（含前序阶段）',
                },
                maxDisplacement: {
                  type: 'object',
                  description: '**累计**位移的绝对值最大分量（分平动/转动，含单位）',
                  properties: EXTREMUM_PROPERTIES,
                },
                maxReaction: {
                  type: 'object',
                  description: '**累计**反力的绝对值最大分量（分平动/转动，含单位）',
                  properties: EXTREMUM_PROPERTIES,
                },
                maxBendingMoment: {
                  type: 'object',
                  description: '**累计**端力里最大的端弯矩（绝对值；带单元 id 与分量下标）',
                  properties: END_FORCE_EXTREMUM_PROPERTIES,
                },
                maxAxialForce: {
                  type: 'object',
                  description: '**累计**端力里最大的轴力（绝对值；带单元 id 与分量下标）',
                  properties: END_FORCE_EXTREMUM_PROPERTIES,
                },
                notes: {
                  type: 'string',
                  description: '给不出某些摘要时的可读原因（缺省 = 没有原因，不是"都是 0"）',
                },
                warnings: {
                  type: 'array',
                  description: '本阶段的非致命提示',
                  items: { type: 'string' },
                },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const lines: string[] = [value.note]
        for (const stage of value.stages) {
          const displacement =
            stage.maxDisplacement === undefined
              ? '位移最大值缺失'
              : describeExtremumPair(stage.maxDisplacement, '位移最大值缺失')
          const reaction =
            stage.maxReaction === undefined
              ? '反力最大值缺失'
              : describeExtremumPair(stage.maxReaction, '反力最大值缺失')
          const endForces = describeEndForceExtrema({
            caseName: stage.name,
            ...(stage.maxBendingMoment === undefined
              ? {}
              : { maxBendingMoment: stage.maxBendingMoment }),
            ...(stage.maxAxialForce === undefined
              ? {}
              : { maxAxialForce: stage.maxAxialForce }),
          })
          const notes = stage.notes === undefined ? '' : `（${stage.notes}）`
          lines.push(
            `${stage.name}（阶段 ${stage.stageId}，新增构件 ${stage.activeMembers}）：` +
              `累计位移 ${displacement}；累计反力 ${reaction}${endForces}${notes}`,
          )
          for (const warning of stage.warnings ?? []) lines.push(`警告：${warning}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      const analysis = deps.analysis
      const runStaged = analysis.runStaged
      if (runStaged === undefined) {
        throw new Error(
          `本次装配没有阶段化求解能力（上下文服务没有 ${RUN_STAGED_TOOL} 需要的 runStaged）：` +
            '请装配 @building-in-one/bio-plugin-struct-workbench 的工作台服务。' +
            '不会用一次性结果冒充阶段结果。',
        )
      }
      // 编排层的错误（没有阶段 / 非线性 + 阶段 / 派生失败 / 并发）原样透传。
      const run: StagedAnalysisRun = await runStaged.call(analysis, args)
      const stages = run.stages.map((stage) => summarizeStage(stage, run.dofs))
      const stale = analysis.stagedStale ?? false
      const warnings = run.warnings ?? []
      const note =
        `${stages.length} 个施工阶段已求解（求解器 ${run.solverId}，耗时 ${run.elapsedMs} ms，` +
        `阶段哈希 ${run.inputHash}）` +
        (warnings.length === 0 ? '' : `；${warnings.length} 条警告（见 warnings）`) +
        '；阶段结果不喂使用阶段验算（struct.check 会 skipped），要验算请先 struct.run' +
        (stale ? '；⚠️ 返回时阶段结果已被判定为过期，请重新调用它' : '') +
        '。'
      return {
        stageCount: stages.length,
        inputHash: run.inputHash,
        solverId: run.solverId,
        derivedFingerprint: run.derivedFingerprint,
        elapsedMs: run.elapsedMs,
        ranAt: run.ranAt,
        stale,
        note,
        stages,
        ...(warnings.length === 0 ? {} : { warnings: [...warnings] }),
      }
    },
  })
}

/* ────────────────────────────── struct.validate ────────────────────────────── */

/** 工具输出里的问题条目：`subject` 统一成字符串（实体 id 与字段路径都能放）。 */
interface IssueSummary {
  readonly code: string
  readonly severity: 'error' | 'warning'
  readonly message: string
  readonly subject?: string
}

/** `issue.subject` 是 number（实体 id）或 string（字段路径）；统一成可读字符串。 */
function subjectText(subject: DocumentIssue['subject']): string | undefined {
  if (subject === undefined) return undefined
  return typeof subject === 'number' ? `#${subject}` : subject
}

/** 校验报告 → 一句**可操作**的结论（说清"先修什么、修完干什么"）。 */
function validateNote(input: {
  readonly ok: boolean
  readonly errorCount: number
  readonly warningCount: number
  readonly total: number
  readonly shown: number
  readonly analysisBlocked: boolean
}): string {
  const counts =
    `${input.errorCount} 条 error、${input.warningCount} 条 warning` +
    (input.shown < input.total ? `（issues 只列前 ${input.shown}/${input.total} 条）` : '')
  if (input.ok) {
    return (
      `文档自洽：${counts}。可以 struct.run；要判断"满足规范"仍必须 struct.check（计算 ≠ 验算）。` +
      (input.analysisBlocked
        ? '注意：文档是宽松打开的，分析禁令仍在——改完要重新 struct.open 才能求解。'
        : '')
    )
  }
  return (
    `文档有 ${input.errorCount} 条 error：${counts}。` +
    '先按 issues 的 code + subject 逐项修（改完重新 struct.validate 复核）；' +
    '有 error 时 struct.run 会拒绝，不要先跑求解。' +
    (input.analysisBlocked
      ? '当前是宽松打开，分析禁令在打开时就已判定；修好后需重新 struct.open 才能恢复求解。'
      : '')
  )
}

/**
 * `struct.validate`：**只读**校验当前文档，返回 issues。
 *
 * ## 为什么调用 `check()` 而不是读上次事件的 `documentIssues()`
 *
 * `documentIssues()` 是"最近一次 open/edit 之后"的展示口径快照；
 * 而模型问"现在坏在哪"要的是**此刻**的结论。`check()` 用当前注入的特化注册表
 * 现算一份（与 `struct.run` 求解前那次校验同一份实现），不写文档、不发事件、
 * 不进撤销栈。两者平时一致，但特化插件在 open 之后才装载时只有前者是新的。
 *
 * ## 为什么只校验"当前文档"而不接受 document 参数
 *
 * 打开候选文档是 `struct.open`（或 `POST /api/struct/document/open`）的事；
 * 让校验工具也接受整份文档会造出第二条"打开"路径，并让工具参数大到模型放不下。
 * 需要校验磁盘上的文件时先 `struct.open`，校验后再决定是否编辑。
 *
 * ## 为什么只列前 200 条
 *
 * 见 {@link VALIDATE_ISSUE_LIMIT}：`truncated` + `total` 如实说明截断，
 * 不把"没列出来"伪装成"不存在"。计数永远按**全部** issues 统计。
 */
function validateTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: VALIDATE_TOOL,
    impact: 'read',
    execution: 'server',
    description:
      '只读校验**当前已打开**的结构文档：按当前装配的特化插件现算问题清单，' +
      '返回 error / warning 计数与前若干条 issues（code / severity / message / subject）。' +
      '不改文档、不进撤销栈、不需要用户确认。' +
      '用途：改完模型后确认"还有没有 error"、打开坏文档后定位修哪里。' +
      '有 error 时 struct.run 会拒绝；要判断"满足规范"请用 struct.check（计算 ≠ 验算）。' +
      '没有打开文档时返回可操作错误，而不是"没有问题"。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: {
            type: 'boolean',
            required: true,
            description: '是否没有 error 级问题（warning 不影响；与校验器 report.ok 同义）',
          },
          errorCount: { type: 'number', required: true, description: 'error 级问题条数（全量）' },
          warningCount: {
            type: 'number',
            required: true,
            description: 'warning 级问题条数（全量，不阻止只读查看）',
          },
          total: { type: 'number', required: true, description: '问题总条数（全量）' },
          truncated: {
            type: 'boolean',
            required: true,
            description: 'issues 是否被截断（true = 只列了前若干条，计数仍是全量）',
          },
          analysisBlocked: {
            type: 'boolean',
            required: true,
            description: '当前是否为宽松打开（分析被禁止；修好后要重新 struct.open）',
          },
          issues: {
            type: 'array',
            required: true,
            description: '问题清单（最多前 200 条）',
            items: {
              type: 'object',
              properties: {
                code: { type: 'string', required: true, description: '稳定机器码，便于定位与检索' },
                severity: {
                  type: 'string',
                  required: true,
                  enum: ['error', 'warning'],
                  description: 'error 阻止求解；warning 是降级信息',
                },
                message: { type: 'string', required: true, description: '可操作的说明：缺什么、怎么补' },
                subject: {
                  type: 'string',
                  description: '相关对象：实体 id（形如 #12）或字段路径',
                },
              },
            },
          },
          note: { type: 'string', required: true, description: '一句话结论与下一步' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: value.ok
            ? `文档校验通过：0 条 error、${value.warningCount} 条 warning`
            : `文档有 ${value.errorCount} 条 error、${value.warningCount} 条 warning` +
              (value.truncated ? `（issues 只列前 ${value.issues.length}/${value.total} 条）` : ''),
        },
      ],
    },
    execute() {
      let report
      try {
        report = deps.analysis.check()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes('还没有打开文档')) {
          throw new Error(
            `当前没有打开的结构文档，无法校验：请先 struct.open 打开一个工作区项目` +
              `（或从界面打开），再调用 ${VALIDATE_TOOL}；没有文档时"没有问题"不是正确答案。`,
          )
        }
        throw error
      }

      let analysisBlocked = false
      try {
        analysisBlocked = deps.analysis.analysisBlocked() === true
      } catch {
        // 分析禁令是附加信息：读不到不影响校验结果本身，按"未知"报 false。
      }

      const all = report.issues
      let errorCount = 0
      for (const issue of all) {
        if (issue.severity === 'error') errorCount += 1
      }
      const warningCount = all.length - errorCount
      const shown = all.slice(0, VALIDATE_ISSUE_LIMIT)
      const issues: readonly IssueSummary[] = shown.map((issue) => {
        const subject = subjectText(issue.subject)
        return {
          code: issue.code,
          severity: issue.severity,
          message: issue.message,
          ...(subject === undefined ? {} : { subject }),
        }
      })

      return {
        ok: report.ok,
        errorCount,
        warningCount,
        total: all.length,
        truncated: all.length > issues.length,
        analysisBlocked,
        issues,
        note: validateNote({
          ok: report.ok,
          errorCount,
          warningCount,
          total: all.length,
          shown: issues.length,
          analysisBlocked,
        }),
      }
    },
  })
}

/* ────────────────── struct.list_combination_generators ────────────────── */

/**
 * 只读：已登记的自动组合生成器。
 *
 * 生成器由规范插件后装载、后登记，是**活表**（见 workbench 的
 * `combinationGenerators()`）。没有这个读工具，调用方只能靠"故意传错 id 让报错
 * 列出可用项"来发现 id——把错误路径当发现路径用。它不碰文档，因此是 `read`。
 */
function listCombinationGeneratorsTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.list_combination_generators',
    impact: 'read',
    description:
      '列出当前 profile 已登记的自动组合生成器（id、显示名、规范与版本）。只读，' +
      '不生成、不写文档。`struct.generate_combinations` 的 generatorId 必须取这里的 id；' +
      '空表表示没有装配提供生成器的规范插件（如 @building-in-one/bio-plugin-norm-cn），' +
      '不是"当前模型不需要组合"。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          count: { type: 'number', integer: true, required: true, description: '已登记的生成器数量' },
          generators: {
            type: 'array',
            required: true,
            description: '已登记生成器（注册顺序）',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true, description: '生成器 id，传给 struct.generate_combinations' },
                label: { type: 'string', required: true, description: '显示名' },
                code: { type: 'string', required: true, description: '规范标识' },
                codeVersion: { type: 'string', required: true, description: '规范版本/修订号' },
              },
            },
          },
          note: { type: 'string', required: true, description: '一句话结论；空表时说明缺什么插件' },
        },
      },
      render: (_args, value) => {
        const lines: string[] = [value.note]
        for (const generator of value.generators) {
          lines.push(`- ${generator.id}：${generator.label}（${generator.code} ${generator.codeVersion}）`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute() {
      const generators: readonly CombinationGeneratorSpec[] = deps.analysis.combinationGenerators()
      return {
        count: generators.length,
        generators: generators.map((generator) => ({
          id: generator.id,
          label: generator.label,
          code: generator.code,
          codeVersion: generator.codeVersion,
        })),
        note:
          generators.length === 0
            ? '当前 profile 没有登记任何自动组合生成器：请装配提供生成器的规范插件（如 @building-in-one/bio-plugin-norm-cn）。'
            : `当前 profile 已登记 ${generators.length} 个自动组合生成器。`,
      }
    },
  })
}

/* ──────────────────── struct.generate_combinations ──────────────────── */

/**
 * 受控写操作：按规范自动生成荷载组合。
 *
 * **为什么标 `irreversible` 而不是 `reversible`**：写入本身走 workbench 的一次
 * `edit()`，但本包拿不到宿主的 `DocumentSession`，这一步不会出现在宿主的
 * `struct.undo` 里；标成可逆会让 AI 运行时自动应用、用户却撤不回来。确认闸门
 * 是当前所有权下唯一能保证"不静默写"的手段（见文件头）。
 *
 * **不提供 dryRun**：workbench 没有不写入的预览入口，若在工具层复制一遍
 * 生成/校验/重名过滤，就会造出第二份与写入不一致的规则。因此工具如实返回
 * `added` / `skipped` / `notes`，并明确"写入即生效"——不假装能预览。
 */
function generateCombinationsTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.generate_combinations',
    impact: 'irreversible',
    description:
      '用已登记的自动组合生成器（generatorId 见 struct.list_combination_generators）' +
      '按规范生成荷载组合并**立即写入当前文档**。这是写操作：调用前必须由用户确认' +
      '（未确认会被闸门拦下，文档不变）。**不支持 dryRun 预览**——写入即生效。' +
      '生成器 problems 非空时整批拒绝、一条都不写；与已有组合或同批重名会跳过且不覆盖。' +
      '返回 added（实际写入的组合名）/ skipped（跳过项与原因）/ notes（生成器的说明）；' +
      '写入不会自动求解，已有结果会过期，需要用户重新 struct.run。' +
      'generatorId 未登记会失败并列出可用 id。',
    parameters: {
      generatorId: {
        type: 'string',
        required: true,
        description:
          '自动组合生成器 id（先用 struct.list_combination_generators 查看已登记的 id，' +
          '例如 gb50068-auto）；拼错会失败并列出可用 id',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          generatorId: { type: 'string', required: true, description: '本次使用的生成器 id' },
          added: {
            type: 'array',
            required: true,
            items: { type: 'string' },
            description: '实际写入文档的组合名（按写入顺序）',
          },
          skipped: {
            type: 'array',
            required: true,
            description: '生成器建议了但没有写入的组合及原因（重名等）；跳过不等于失败',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true, description: '被跳过的组合名' },
                reason: { type: 'string', required: true, description: '为什么没写入' },
              },
            },
          },
          notes: {
            type: 'array',
            required: true,
            items: { type: 'string' },
            description: '生成器的说明（少了哪类组合、用了哪组系数）；原样转述',
          },
          resultStale: {
            type: 'boolean',
            required: true,
            description: '写入后求解结果是否已过期；没有结果时为 false',
          },
          note: { type: 'string', required: true, description: '一句话结论（写了多少条 / 为什么没写）' },
        },
      },
      render: (_args, value) => {
        const lines: string[] = [value.note]
        if (value.added.length > 0) {
          lines.push(`- 已写入：${value.added.join('、')}`)
        }
        for (const item of value.skipped) {
          lines.push(`- 跳过「${item.name}」：${item.reason}`)
        }
        for (const item of value.notes) {
          lines.push(`- 说明：${item}`)
        }
        if (value.resultStale) {
          lines.push('- 旧求解结果已因本次写入而过期；需要用户重新求解后再读结果/验算。')
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute(args) {
      const generatorId = args.generatorId
      const result: CombinationGenerationResult = deps.analysis.generateCombinations(generatorId)
      const resultStale = deps.analysis.stale
      const added = [...result.added]
      const skipped = result.skipped.map((item) => ({ name: item.name, reason: item.reason }))
      const notes = [...result.notes]
      const skippedNote = skipped.length === 0 ? '' : `，跳过 ${skipped.length} 条（见 skipped）`
      const note =
        added.length > 0
          ? `生成器「${generatorId}」已写入 ${added.length} 条荷载组合${skippedNote}。` +
            '写入不会自动求解；' +
            (resultStale ? '旧结果已过期，需要用户重新求解。' : '当前没有可复用的有效结果。')
          : `生成器「${generatorId}」没有写入任何组合${skippedNote}；文档未改变，原因见 skipped / notes。`
      return { generatorId, added, skipped, notes, resultStale, note }
    },
  })
}

/* ────────────────────────────── 组装 ────────────────────────────── */

/**
 * 组装结构工具表。
 *
 * 顺序是**稳定**的（`get_document` → `run` → `check` → `query_result` → …）：
 * 模型侧的工具定义一变，KV 缓存就从第一个变化的 schema token 起失效
 * （ADR-0016 §七），因此同一组依赖每次必须给出同样的顺序。
 */
export function structTools(deps: StructToolDeps): readonly ToolDescriptor[] {
  return [
    getDocumentTool(deps),
    getDocumentSampleTool(deps),
    getDocumentStatsTool(deps),
    queryDocumentTool(deps),
    runTool(deps),
    checkTool(deps),
    queryResultTool(deps),
    capacityTool(deps),
    runStagedTool(deps),
    validateTool(deps),
    listCombinationGeneratorsTool(deps),
    generateCombinationsTool(deps),
  ]
}
