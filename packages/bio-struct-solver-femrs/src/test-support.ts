/**
 * **测试专用**：把 v4 的判别联合结果投影成"按工况名索引的静力结果 + 顶层
 * modal / buckling / …"的旧式视图，供既有数值回归测试原样读取。
 *
 * ## 它做什么、**不**做什么
 *
 * - 只做**结果形状**的投影：`SolveResult.cases`（`CaseOutcome` 判别联合）与
 *   `SolveResult.combinations` → `LegacySolveResult.cases`（`CaseResult` 表）；
 *   没有静力结果的工况（模态 / 屈曲 / 时程 / 反应谱 / 阶段）只进各自的顶层槽。
 * - **不构造、也不推断任何工况 spec**：工况必须由测试自己写成
 *   `{ name, type, spec, … }` 的显式字面量，求解入口是生产入口
 *   （`solver.solve` / `solver.solveCase` / `solver.solveStaged`）。
 *   ADR-0024 §3 记录的"启发式合成 spec"适配层已随本任务删除。
 *
 * ## 为什么还保留这层投影
 *
 * 这些数值测试的断言逐条对应内核数值（端力 12 元组、频率、积分步长……）。
 * 迁移只改"工况怎么构造"，不改"钉住什么"；保留一份纯投影能让断言行逐字不变，
 * 从而让 `git diff` 里"数值期望没有被改动"是可机械核对的。
 */
import type { CaseOutcome, CaseResult, SolveResult } from '@building-in-one/bio-struct-analysis'
import {
  firstOutcomeOfKind,
  isEnvelopeCaseResult,
  staticResultOf,
} from '@building-in-one/bio-struct-analysis'

/** 旧式结果视图（测试断言按它读）。 */
export interface LegacySolveResult {
  readonly cases: Readonly<Record<string, CaseResult>>
  readonly modal?: NonNullable<Extract<CaseOutcome, { kind: 'modal' }>['modal']>
  readonly buckling?: NonNullable<Extract<CaseOutcome, { kind: 'buckling' }>['buckling']>
  readonly timeHistory?: NonNullable<Extract<CaseOutcome, { kind: 'time-history' }>['timeHistory']>
  readonly responseSpectrum?: NonNullable<
    Extract<CaseOutcome, { kind: 'response-spectrum' }>['responseSpectrum']
  >
  readonly nonlinear?: NonNullable<Extract<CaseOutcome, { kind: 'nonlinear' }>['nonlinear']>
  readonly pDelta?: NonNullable<Extract<CaseOutcome, { kind: 'p-delta' }>['pDelta']>
  readonly arcLength?: NonNullable<Extract<CaseOutcome, { kind: 'arc-length' }>['arcLength']>
  readonly provenance: SolveResult['provenance']
}

/** 新结果 → 旧式结果视图（纯投影；不触碰工况 spec）。 */
export function toLegacyResult(result: SolveResult): LegacySolveResult {
  const cases: Record<string, CaseResult> = {}
  // 用 defineProperty 写自有键：工况名可能恰好是 `__proto__`（用户可写），
  // `cases[name] = ...` 会改原型而不是加键，结果表看起来"少了这条工况"。
  const setOwn = (name: string, value: CaseResult): void => {
    Object.defineProperty(cases, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  for (const [name, outcome] of Object.entries(result.cases)) {
    const staticResult = staticResultOf(outcome)
    if (staticResult !== undefined) setOwn(name, staticResult)
  }
  // v4 把组合结果拆到 `combinations`；旧式视图（以及这些数值回归测试）按
  // "工况名可索引的 CaseResult"读，合并回来才是等价投影。
  for (const [name, combination] of Object.entries(result.combinations)) {
    // 旧式视图没有双值包络；这里只投影 governing 供既有数值回归读取，
    // 不是生产语义（ADR-0075 的 min/max 仍留在 SolveResult.combinations）。
    setOwn(name, isEnvelopeCaseResult(combination) ? combination.governing : combination)
  }
  return {
    cases,
    ...(firstOutcomeOfKind(result, 'modal') === undefined
      ? {}
      : { modal: firstOutcomeOfKind(result, 'modal')!.modal }),
    ...(firstOutcomeOfKind(result, 'buckling') === undefined
      ? {}
      : { buckling: firstOutcomeOfKind(result, 'buckling')!.buckling }),
    ...(firstOutcomeOfKind(result, 'time-history') === undefined
      ? {}
      : { timeHistory: firstOutcomeOfKind(result, 'time-history')!.timeHistory }),
    ...(firstOutcomeOfKind(result, 'response-spectrum') === undefined
      ? {}
      : { responseSpectrum: firstOutcomeOfKind(result, 'response-spectrum')!.responseSpectrum }),
    ...(firstOutcomeOfKind(result, 'nonlinear') === undefined
      ? {}
      : { nonlinear: firstOutcomeOfKind(result, 'nonlinear')!.nonlinear }),
    ...(firstOutcomeOfKind(result, 'p-delta') === undefined
      ? {}
      : { pDelta: firstOutcomeOfKind(result, 'p-delta')!.pDelta }),
    ...(firstOutcomeOfKind(result, 'arc-length') === undefined
      ? {}
      : { arcLength: firstOutcomeOfKind(result, 'arc-length')!.arcLength }),
    provenance: result.provenance,
  }
}

/* ─────────────────── v8 夹具构造器（ADR-0059） ───────────────────
 *
 * solver 的集成测试也走"文档 → 派生 → 求解"全链路，因此夹具必须是 v8：
 * 材料是独立对象（E kPa、density kN/m³），截面是 parts 组合，构件只有
 * `sectionId`（字符串）。下面的构造器把工程习惯单位（Pa / kg/m³）换算到 v8
 * 单位，换算只发生在这里；数值断言仍按 SI 写。
 */

import type {
  FrameSection,
  SectionRole,
  SolidSection,
  StructMaterial,
  StructMaterialKind,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

/** Pa → kPa（v8 材料 E 的单位）。 */
export function paToKPa(pascal: number): number {
  return pascal / 1000
}

/** kg/m³ → kN/m³（v8 材料 density 的单位）。 */
export function kgPerM3ToKnPerM3(kilogramPerCubicMetre: number): number {
  return (kilogramPerCubicMetre * 9.80665) / 1000
}

/** 一条 v8 材料（输入 Pa / kg/m³）。 */
export function materialOf(options: {
  readonly id: string
  readonly name: string
  readonly kind?: StructMaterialKind
  readonly E: number
  readonly nu?: number
  readonly density?: number
  readonly grade?: string
  readonly fy?: number
  readonly alphaT?: number
}): StructMaterial {
  return {
    id: options.id,
    name: options.name,
    kind: options.kind ?? 'concrete',
    ...(options.grade === undefined ? {} : { grade: options.grade }),
    elastic: {
      E: paToKPa(options.E),
      nu: options.nu ?? 0.2,
      density: kgPerM3ToKnPerM3(options.density ?? 2500),
      ...(options.alphaT === undefined ? {} : { alpha: options.alphaT }),
    },
    ...(options.fy === undefined ? {} : { design: { fy: paToKPa(options.fy) } }),
  }
}

/** 矩形框架截面（uniform 单 part）。 */
export function rectFrameSection(
  id: string,
  name: string,
  materialId: string,
  width: number,
  height: number,
  role: SectionRole = 'concrete',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'rect', width, height }],
  }
}

/** 圆形框架截面（uniform 单 part）。 */
export function circleFrameSection(
  id: string,
  name: string,
  materialId: string,
  diameter: number,
  role: SectionRole = 'concrete',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'circle', diameter }],
  }
}

/** 矩形面截面（单 rect part，厚度 = 边长）。 */
export function rectSurfaceSection(
  id: string,
  name: string,
  materialId: string,
  thickness: number,
  role: SectionRole = 'concrete',
): SurfaceSection {
  return {
    id,
    name,
    family: 'surface',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'rect', width: thickness, height: thickness }],
    thickness,
  }
}

/** 体块截面（只有 materialId）。 */
export function solidSection(id: string, name: string, materialId: string): SolidSection {
  return { id, name, family: 'solid', materialId }
}
