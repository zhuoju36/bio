/**
 * 结构编排的工具表（ADR-0016）。
 *
 * 把 `ctx.structAnalysis` 的编排能力暴露成**模型与脚本可调用**的三个工具：
 * `struct.run`（跑一遍）、`struct.check`（规范验算）、`struct.query_result`（查当前结果状态）。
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
 * ## 三个工具都是 `impact: 'read'`
 *
 * 它们不改文档：`run` 是幂等重算（结果不入文档，ADR-0017 §一），
 * `check` 只读结果，`query_result` 只读状态。因此**都不需要确认闸门**——
 * 确认只该为"用户拿不回来的操作"而弹（ADR-0016 §八）。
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
 * ## 端力也走同一原则：只给"绝对值最大"的弯矩/轴力，并注明分量下标
 *
 * 端力是**逐单元、逐分量**的数组（即使只有一个单元，frame3d 也有 12 个分量），
 * 原样吐出来同样塞不下、也没法读。因此每个工况只带：
 *
 *  - `maxBendingMoment`：局部端弯矩（frame3d 分量 4/5/10/11）里**绝对值最大**者；
 *  - `maxAxialForce`：局部轴力（分量 6，内核约定 `+local[6]` 为拉力）里绝对值最大者。
 *
 * 两者都带 `componentIndex` 与 `elementId`：摘要要能回到原始数组核对，也要能说清
 * "是哪根构件"。**具体的分量含义不在这里猜**：端力表是逐单元带口径的
 * （`bases` / `types`），摘要只对 `basis === 'local' && type === 'frame3d'` 的单元
 * 按 4/5/10/11 与 6 号分量取极值；其余单元（如 shell4 的全局 24 元组）跳过并在
 * `elementForcesNote` 里列出，**不把别的口径/单元类型的分量硬标成弯矩/轴力**。
 */

import { defineTool } from '@zhuoju36/bio-sdk'
import type { ToolDescriptor } from '@zhuoju36/bio-sdk'
import { summarizeChecks } from '@zhuoju36/bio-struct-analysis'
import type {
  CheckResult,
  CheckSummary,
  CaseResult,
  ElementLocalEndForces,
  LocalEndForcesOmission,
} from '@zhuoju36/bio-struct-analysis'
import type { AnalysisRun, StructAnalysisService } from '@zhuoju36/bio-plugin-struct-workbench'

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

/* ────────────────────────────── 端力极值摘要 ────────────────────────────── */

/** frame3d 的单元类型标识（摘要只对它按 4/5/10/11 与 6 号分量取端力极值）。 */
const FRAME3D_TYPE = 'frame3d'

/**
 * frame3d 的局部端力元组长度：每端 `[u, v, w, rx, ry, rz]`，共 12。
 *
 * 工具层**不**对其它长度硬套这组下标：段长不是 12 时给不出端力极值并说明原因
 * （宁可缺一项，也不把别的单元类型的分量标成弯矩/轴力）。
 */
const FRAME3D_END_FORCE_COMPONENTS = 12

/** frame3d 的端弯矩分量下标：i 端绕局部 y/z（4/5）、j 端绕局部 y/z（10/11）。 */
const FRAME3D_BENDING_COMPONENT_INDICES = [4, 5, 10, 11] as const

/**
 * frame3d 的轴力分量下标取 **6**（j 端）。
 *
 * 内核约定 `N = −local[0] = +local[6]`（拉正）；`|local[6]| === |local[0]|`，
 * 按绝对值取最大时两者等价，取 6 是为了让摘要直接给出**拉正**的符号。
 */
const FRAME3D_AXIAL_COMPONENT_INDEX = 6

/** 弯矩与轴力的单位（工具摘要自带量纲，不让调用方猜）。 */
const BENDING_MOMENT_UNIT = 'N·m'
const AXIAL_FORCE_UNIT = 'N'

/** 一个端力分量的极值：值 + 它在 12 元组里的下标 + 所属单元。 */
interface EndForceExtremum {
  readonly value: number
  readonly componentIndex: number
  readonly elementId: number
  readonly unit: string
}

/** 端力极值的求取结果：要么给出两项极值（可能只有其中一项），要么给出原因。 */
interface EndForceSummary {
  readonly maxBendingMoment?: EndForceExtremum
  readonly maxAxialForce?: EndForceExtremum
  /** 给不出端力极值时的可读原因（求解器没给、组合整条跳过、分量长度不认得……）。 */
  readonly problem?: string
  /** 给得出极值、但有单元因口径/类型被跳过时的说明（跳过不等于通过）。 */
  readonly note?: string
}

/**
 * 端力数组里"绝对值最大的端弯矩 / 轴力"。
 *
 * 与位移/反力的摘要同一套原则（见文件头）：只给一个分量 + 下标，不吐整条数组。
 * 四条刻意规则：
 *
 *  - **缺端力与端力为零要分开**：没有 `localEndForces` 时不给极值并说明原因，
 *    绝不补 0（0 是一个合法的内力值）；
 *  - **非线性端力口径逐单元看**：只有 `globalEndForces`（非线性参考工况）时，
 *    明说"该字段当前不摘要"，不能写成"求解器未返回"——后者是错的。
 *    **也不要一律说成"全局节点分量"**：共旋单元是全局、集中塑性铰单元是局部（12 元组），
 *    口径由逐单元的 `bases/types` 决定；
 *  - **逐单元看口径/类型**：只对 `bases[i] === 'local' && types[i] === 'frame3d'`
 *    的单元按 4/5/10/11 与 6 号分量取极值；其余单元（如 shell4 的全局 24 元组）
 *    跳过并在 `note` 里列出来。**不假设整表都是局部 12 元组**；
 *  - **畸形 CSR / 口径标记不猜**：偏移、`bases/types` 与单元 id 对不上时不按下标硬读——
 *    读错的量纲比缺一项更糟；段长不是 12 时也不做分量推断。
 *
 * 选取规则是 `>`（不是 `>=`）：并列时保留**先出现**的分量，输出稳定可复现。
 */
function summarizeEndForces(
  endForces: ElementLocalEndForces | undefined,
  omission: LocalEndForcesOmission | undefined,
  globalEndForces: ElementLocalEndForces | undefined,
): EndForceSummary {
  if (endForces === undefined) {
    if (globalEndForces !== undefined) {
      return {
        problem:
          '非线性参考工况的端力（CaseResult.globalEndForces）当前不摘要：' +
          '该字段的口径逐单元不同（共旋单元为全局节点分量、集中塑性铰单元为局部 12 元组），' +
          '需按 bases/types 分别解释；需要逐单元极值请用结果层 API（envelopeElementForces / 应力恢复）。\n' +
          '共旋单元的全局分量需要内核按变形后构形给出局部坐标后才能做局部元组解释',
      }
    }
    return {
      problem:
        omission === undefined
          ? '该工况没有局部端力（求解器未返回），给不出最大端弯矩/最大轴力'
          : `该组合没有局部端力：${omission.reason}`,
    }
  }

  const { values, offsets, elementIds, bases, types } = endForces
  const elementCount = elementIds.length

  // 口径/类型是逐单元的权威解释：长度错位等于把 A 单元的口径标到 B 单元上。
  // 这属于"表不可信"，不是"跳过某个异口径单元"能兜住的，因此整表不给极值。
  // 旧缓存/第三方结果可能没有这两个字段：先判数组，给出可读原因而不是 TypeError。
  const basesLength = Array.isArray(bases) ? bases.length : undefined
  const typesLength = Array.isArray(types) ? types.length : undefined
  if (basesLength !== elementCount) {
    return {
      problem:
        `端力表的 bases 长度 ${String(basesLength)} 与单元数 ${elementCount} 不符` +
        '（字段缺失也按不符处理；契约要求逐单元一个口径标记），' +
        '无法判断各段坐标，不给出端力极值',
    }
  }
  if (typesLength !== elementCount) {
    return {
      problem:
        `端力表的 types 长度 ${String(typesLength)} 与单元数 ${elementCount} 不符` +
        '（字段缺失也按不符处理；契约要求逐单元一个类型标记），' +
        '无法判断分量含义，不给出端力极值',
    }
  }
  if (offsets.length !== elementCount + 1) {
    return { problem: `端力偏移长度 ${offsets.length} 与单元数 ${elementCount} 不符（应为单元数 + 1），不给出端力极值` }
  }
  if (offsets[0] !== 0) {
    return { problem: `端力偏移首元素为 ${String(offsets[0])}（应为 0），不给出端力极值` }
  }
  if (offsets[elementCount] !== values.length) {
    return {
      problem:
        `端力数组长度 ${values.length} 与偏移末元素 ${String(offsets[elementCount])} 不符，` +
        '不给出端力极值',
    }
  }

  let maxBendingMoment: EndForceExtremum | undefined
  let maxAxialForce: EndForceExtremum | undefined
  const skipped: string[] = []

  for (let elementIndex = 0; elementIndex < elementCount; elementIndex++) {
    // 已确认 offsets.length === elementCount + 1 且末元素 = values.length，
    // 下面的下标都在界内；`!` 只为收窄 noUncheckedIndexedAccess。
    const start = offsets[elementIndex]!
    const end = offsets[elementIndex + 1]!
    const elementId = elementIds[elementIndex]!
    const basis: unknown = bases[elementIndex]
    const elementType: unknown = types[elementIndex]
    if (basis !== 'local' && basis !== 'global') {
      return {
        problem:
          `端力表在单元 ${String(elementId)} 处的 bases[${elementIndex}] = ${String(basis)} 非法` +
          "（只允许 'local' / 'global'），口径不可判定，不给出端力极值",
      }
    }
    if (typeof elementType !== 'string' || elementType.length === 0) {
      return {
        problem:
          `端力表在单元 ${String(elementId)} 处的 types[${elementIndex}] 不是非空字符串` +
          '（没有单元类型就无法判断分量含义），不给出端力极值',
      }
    }
    if (start > end || end > values.length) {
      return { problem: `端力偏移在单元 ${String(elementId)} 处不自洽，不给出端力极值` }
    }
    if (basis !== 'local' || elementType !== FRAME3D_TYPE) {
      // 跳过是**有意的**：梁板混合是常态，整表拒绝会让端力摘要不可用；
      // 但跳过必须可见（见 `note`），不能悄悄把板的分量当成梁的弯矩。
      skipped.push(`单元 ${String(elementId)}（类型「${elementType}」、口径「${basis}」）`)
      continue
    }
    if (end - start !== FRAME3D_END_FORCE_COMPONENTS) {
      return {
        problem:
          `单元 ${String(elementId)} 是 frame3d / 局部端力，但有 ${end - start} 个分量，` +
          `不是 frame3d 的 ${FRAME3D_END_FORCE_COMPONENTS} 个；分量含义无法确定，` +
          '因此不给出最大端弯矩/最大轴力（不按下标硬猜）',
      }
    }

    for (const componentIndex of FRAME3D_BENDING_COMPONENT_INDICES) {
      const value = values[start + componentIndex]!
      if (!Number.isFinite(value)) {
        return { problem: `端力含非有限值（单元 ${String(elementId)} 分量 ${componentIndex}），不给出端力极值` }
      }
      if (maxBendingMoment === undefined || Math.abs(value) > Math.abs(maxBendingMoment.value)) {
        maxBendingMoment = { value, componentIndex, elementId, unit: BENDING_MOMENT_UNIT }
      }
    }

    const axial = values[start + FRAME3D_AXIAL_COMPONENT_INDEX]!
    if (!Number.isFinite(axial)) {
      return {
        problem: `端力含非有限值（单元 ${String(elementId)} 分量 ${FRAME3D_AXIAL_COMPONENT_INDEX}），不给出端力极值`,
      }
    }
    if (maxAxialForce === undefined || Math.abs(axial) > Math.abs(maxAxialForce.value)) {
      maxAxialForce = {
        value: axial,
        componentIndex: FRAME3D_AXIAL_COMPONENT_INDEX,
        elementId,
        unit: AXIAL_FORCE_UNIT,
      }
    }
  }

  if (maxBendingMoment === undefined && maxAxialForce === undefined) {
    return {
      problem:
        '端力表里没有可摘要的 frame3d 局部端力单元，给不出最大端弯矩/最大轴力：' +
        `已跳过 ${skipped.length} 个异口径/异类型单元（${skipped.join('、')}）。` +
        '全局节点分量或其它单元类型不能用 frame3d 的分量下标解释。',
    }
  }

  return {
    ...(maxBendingMoment === undefined ? {} : { maxBendingMoment }),
    ...(maxAxialForce === undefined ? {} : { maxAxialForce }),
    ...(skipped.length === 0
      ? {}
      : {
          note:
            `已跳过 ${skipped.length} 个非 frame3d 局部端力单元（${skipped.join('、')}）：` +
            '端弯矩/轴力极值只统计局部坐标下的 frame3d 分量',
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
  maxBendingMoment?: EndForceExtremum
  maxAxialForce?: EndForceExtremum
  note?: string
  /** 给不出端力极值的原因。与位移/反力的 `note` 分开：两类结论互不掩盖。 */
  elementForcesNote?: string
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
  const cases: Readonly<Record<string, CaseResult>> = run.result.cases ?? {}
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
    const problems = [displacement.problem, reaction.problem].filter(
      (problem): problem is string => problem !== undefined,
    )
    const endForces = summarizeEndForces(
      caseResult.localEndForces,
      caseResult.localEndForcesOmission,
      caseResult.globalEndForces,
    )
    const endForcesNote = endForces.problem ?? endForces.note

    summaries.push({
      caseName,
      ...(maxDisplacement === undefined ? {} : { maxDisplacement }),
      ...(maxReaction === undefined ? {} : { maxReaction }),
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

/** 跑一遍之后给模型看的一句话结论。 */
function describeRun(
  run: AnalysisRun,
  cases: readonly CaseSummary[],
  stale: boolean,
): string {
  const analysisType = runAnalysisType(run)
  const runtime = `求解器 ${run.solverId}，耗时 ${run.elapsedMs} ms，inputHash ${run.inputHash}`
  const parts: string[] = []

  if (analysisType === 'modal' && run.result.modal !== undefined) {
    const modal = run.result.modal
    const lowest = modal.frequencies[0]
    parts.push(
      `模态分析：提取 ${modal.frequencies.length} 阶` +
        (lowest === undefined ? '（没有返回频率）' : `，最低频率 ${formatNumber(lowest)} Hz`) +
        (modal.converged ? '（已收敛）' : '（未收敛，频率只能作为参考）') +
        `（${runtime}）`,
    )
  } else if (analysisType === 'buckling' && run.result.buckling !== undefined) {
    const factors = run.result.buckling.factors
    const lowest = factors[0]
    parts.push(
      '屈曲分析：' +
        (lowest === undefined ? '没有返回屈曲因子' : `最低屈曲因子 ${formatNumber(lowest)}`) +
        `（临界荷载 = 因子 × 参考工况荷载；${runtime}）`,
    )
  } else if (analysisType === 'time-history') {
    const timeHistory = run.result.timeHistory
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
    const nonlinear = run.result.nonlinear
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
      // 非线性参考工况的端力是**全局节点分量**：求解器确实返回了，只是不在
      // localEndForces 里。这里必须说清"没摘要"与"没返回"的区别，否则会被误读成
      // "求解器不支持端力"（审计发现 5）。
      const hasGlobalEndForces = Object.values(run.result.cases ?? {}).some(
        (caseResult) => caseResult.globalEndForces !== undefined,
      )
      if (hasGlobalEndForces) {
        parts.push(
          '端力在 globalEndForces（非线性参考工况），当前不摘要：' +
            '该字段口径逐单元不同（共旋=全局节点分量、集中塑性铰=局部 12 元组），' +
            '要局部内力请按 bases/types 分别解释；共旋单元需内核按变形后构形给局部坐标',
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
    const pDelta = run.result.pDelta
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
  } else {
    parts.push(`已求解 ${cases.length} 个工况/组合（${runtime}）`)
  }

  if (run.caseName !== undefined) {
    parts.push(
      analysisType === 'buckling'
        ? `参考荷载工况「${run.caseName}」`
        : analysisType === 'nonlinear-static'
          ? `参考荷载工况「${run.caseName}」（几何非线性只按这一条工况加载）`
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
  if (analysisType === 'linear' && cases.length === 0) {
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
        '因此不能得出"通过"结论。请装配规范插件（如 @zhuoju36/bio-plugin-norm-cn）后重试。'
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
 * 只有一项时只说一项；两项都没有时返回空串（原因走 `elementForcesNote`）。
 * 带出分量下标与单元 id：摘要要能回到原始数组核对。
 */
function describeEndForceExtrema(item: CaseSummary): string {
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
  maxBendingMoment: {
    type: 'object',
    description:
      '局部端弯矩（frame3d 分量 4/5/10/11）里**按绝对值取最大、符号保留**者；只统计 ' +
      "basis='local' 且 type='frame3d' 的单元。没有端力、端力是全局节点分量、组合被整条跳过、" +
      '或分量长度不是 12 时省略（原因见 elementForcesNote）',
    properties: END_FORCE_EXTREMUM_PROPERTIES,
  },
  maxAxialForce: {
    type: 'object',
    description:
      '局部轴力（frame3d 分量 6，拉正）里绝对值最大者；只统计 basis=\'local\' 且 type=\'frame3d\' 的单元；' +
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
      '返回 inputHash、派生指纹与分析类型；静力给各工况的最大位移/最大反力/最大端弯矩/最大轴力' +
      '（摘要，不含原始数组），模态给各阶固有频率，屈曲给屈曲因子，时程给 dt/steps/峰值，' +
      '几何非线性静力给载荷因子/收敛/迭代数与末 3 个残差，P-Δ 给迭代数/收敛/近临界与末 3 个' +
      '相对位移变化。' +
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
            description: '每个工况/组合一条摘要；不含原始位移/反力数组。模态/屈曲时为空数组',
            items: { type: 'object', properties: CASE_FIELDS },
          },
          analysisType: {
            type: 'string',
            required: true,
            enum: ['linear', 'nonlinear-static', 'p-delta', 'modal', 'buckling', 'time-history'],
            description:
              '本次求解的分析类型。linear 时其余字段与以前完全一致；' +
              'modal/buckling/time-history 时 cases 为空、结果在对应字段里；' +
              'nonlinear-static 时 cases 只有一条参考工况、增量/收敛摘要在 nonlinear 里；' +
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
        for (const item of value.cases) {
          const displacement = describeExtremumPair(item.maxDisplacement, '位移最大值缺失')
          const reaction = describeExtremumPair(item.maxReaction, '反力最大值缺失')
          const endForces = describeEndForceExtrema(item)
          const notes = [item.note, item.elementForcesNote].filter(
            (note): note is string => note !== undefined,
          )
          const note = notes.length === 0 ? '' : `（${notes.join('；')}）`
          lines.push(`${item.caseName}：位移 ${displacement}；反力 ${reaction}${endForces}${note}`)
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
      return {
        solverId: run.solverId,
        inputHash: run.inputHash,
        derivedFingerprint: run.derivedFingerprint,
        elapsedMs: run.elapsedMs,
        ranAt: run.ranAt,
        stale,
        analysisType,
        note: describeRun(run, cases, stale),
        ...(run.caseName === undefined ? {} : { caseName: run.caseName }),
        ...(run.skippedCombinations === undefined
          ? {}
          : { skippedCombinations: run.skippedCombinations }),
        ...(modal === undefined ? {} : { modal }),
        ...(buckling === undefined ? {} : { buckling }),
        ...(timeHistory === undefined ? {} : { timeHistory }),
        ...(nonlinear === undefined ? {} : { nonlinear }),
        ...(pDelta === undefined ? {} : { pDelta }),
        cases,
      }
    },
  })
}

type ReportedAnalysisType =
  | 'linear'
  | 'nonlinear-static'
  | 'p-delta'
  | 'modal'
  | 'buckling'
  | 'time-history'

/**
 * 工具输出里的分析类型。
 *
 * 只接受已实现的六类：结果由成功求解产生，理论上不可能出现别的值；
 * 真出现时**显式失败**而不是折成 linear——把 modal 结果标成静力会误导调用方。
 */
function runAnalysisType(run: AnalysisRun): ReportedAnalysisType {
  const type = run.analysisType ?? 'linear'
  if (
    type === 'linear' ||
    type === 'nonlinear-static' ||
    type === 'p-delta' ||
    type === 'modal' ||
    type === 'buckling' ||
    type === 'time-history'
  ) {
    return type
  }
  throw new Error(
    `求解结果的分析类型 ${type} 超出本工具的输出契约` +
      '（只支持 linear / nonlinear-static / p-delta / modal / buckling / time-history）：' +
      '这是求解器与工具表不一致，请先更新工具表。',
  )
}

/** 模态摘要；只保留频率与收敛性，**不吐振型数组**。 */
function modalSummaryOf(
  run: AnalysisRun,
  analysisType: ReportedAnalysisType,
): { frequencies: number[]; numModes: number; converged: boolean } | undefined {
  if (analysisType !== 'modal') return undefined
  const modal = run.result.modal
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
  const buckling = run.result.buckling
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
  const timeHistory = run.result.timeHistory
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
  const nonlinear = run.result.nonlinear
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
  const pDelta = run.result.pDelta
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

/** 峰值里绝对值最大的一个；空数组返回 `undefined`（不是补一个 0）。 */
function topPeakValue(
  peak: readonly { readonly dof: number; readonly value: number; readonly time: number }[],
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
            description: '总体结论；none 表示没有结论（零规格或全部跳过），不等于通过',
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

function queryResultTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.query_result',
    impact: 'read',
    description:
      '查当前结果状态：有没有可用结果、是否已过期（stale）、inputHash/耗时/求解器。' +
      '不知道要不要重新 struct.run、或想确认上次算的是哪份输入时先调它。' +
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
      // 先取结果再读 stale：两者都是同步读、中间不会插进编辑，
      // 因此不会出现"读到结果却报过期"的自相矛盾组合。
      const run = analysis.result()
      if (run !== undefined) {
        const caseName = run.caseName === undefined ? '' : `，本次只解了工况「${run.caseName}」`
        return {
          hasResult: true,
          stale: false,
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
          note:
            '最近一次求解结果已过期（当前文档与它绑定的 inputHash 不一致），' +
            '因此不提供旧数值；请重新调用 struct.run 得到与当前模型一致的结果。',
        }
      }

      return {
        hasResult: false,
        stale: false,
        note:
          '还没有可用结果：请先调用 struct.run 完成一次求解。' +
          '若尚未打开结构项目，请让应用先打开一个；若一次求解刚刚发起、仍在进行中，请等它结束后再查。',
      }
    },
  })
}

/* ────────────────────────────── 组装 ────────────────────────────── */

/**
 * 组装结构工具表。
 *
 * 顺序是**稳定**的（`run` → `check` → `query_result`）：模型侧的工具定义一变，
 * KV 缓存就从第一个变化的 schema token 起失效（ADR-0016 §七），
 * 因此同一组依赖每次必须给出同样的顺序。
 */
export function structTools(deps: StructToolDeps): readonly ToolDescriptor[] {
  return [runTool(deps), checkTool(deps), queryResultTool(deps)]
}
