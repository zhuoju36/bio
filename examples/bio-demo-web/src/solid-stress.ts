/**
 * 实体单元应力（`ElementSolidStress`）→ **JSON 安全的普通数组 / 对象**。
 *
 * 与 `end-forces.ts` 同一理由：同一条规则被两条通道用——
 *
 *  - `solve.ts`（`POST /api/solve` 的响应）；
 *  - `struct-snapshot.ts`（`GET /api/struct/state` 的快照；界面「实体应力」
 *    结果视图从 `run.result.cases[*].solidStresses` 读）。
 *
 * 两份手写序列化必然漂移：某天有人给一条通道加了字段、忘了另一条，界面就会
 * 出现"接口有应力、面板全是 —"。所以规则只写一份。
 *
 * ## 两条必须守住的边界
 *
 * 1. **缺省 = 没有这结果，不是"应力为零"。** 求解器只在单工况线性静力结果里
 *    导出该字段；组合结果不叠加应力，也没有该字段。输入 `undefined` 就返回
 *    `undefined`，由调用方条件展开**省略**整个键，而不是补 `[]`。
 * 2. **口径原样保留。** 每单元带 `kind`（hex8 / tet4）、`points`（积分点）与
 *    `centroid`（参数原点）；界面只消费 `maxVonMises` 与 `centroid.sigma`，
 *    但序列化不裁剪——诊断与将来的 P5.2 云图需要完整点位。
 */

import type {
  ElementSolidStress,
  ElementSolidStressSkip,
} from '@building-in-one/bio-struct-analysis'

/** 单点应力：`sigma` 顺序 `[σxx, σyy, σzz, τxy, τyz, τzx]`（Pa，拉为正）。 */
export interface SolvedSolidStressPoint {
  readonly xi: number
  readonly eta: number
  readonly zeta: number
  readonly sigma: readonly number[]
  readonly vonMises: number
  /** 等效塑性应变 εp（无量纲）；只由 `hex8_j2` 给出。 */
  readonly equivalentPlasticStrain?: number
  /** 该点是否进入塑性；只由 `hex8_j2` 给出。 */
  readonly plastic?: boolean
}

/** 一个实体单元的应力恢复结果（与 `ElementSolidStress` 逐字段相同）。 */
export interface SolvedSolidStress {
  readonly element: number
  readonly kind: string
  readonly maxVonMises: number
  /** 全部点 / 重心中的最大 εp；只由 `hex8_j2` 给出。 */
  readonly maxEquivalentPlasticStrain?: number
  /** 是否有任一塑性点；只由 `hex8_j2` 给出。 */
  readonly plastic?: boolean
  readonly points: readonly SolvedSolidStressPoint[]
  readonly centroid: SolvedSolidStressPoint
}

function pointOf(point: ElementSolidStress['centroid']): SolvedSolidStressPoint {
  return {
    xi: point.xi,
    eta: point.eta,
    zeta: point.zeta,
    // `sigma` 是长度 6 的元组：`Array.from` 收在传输边界上（普通数组进 JSON）。
    sigma: Array.from(point.sigma),
    vonMises: point.vonMises,
    // 塑性字段只在存在时透出：线性实体（hex8 / tet4）的结果逐位不变。
    ...(point.equivalentPlasticStrain === undefined
      ? {}
      : { equivalentPlasticStrain: point.equivalentPlasticStrain }),
    ...(point.plastic === undefined ? {} : { plastic: point.plastic }),
  }
}

/**
 * 实体应力表 → 普通对象数组；**缺省时返回 `undefined`**。
 *
 * 调用方拿到 `undefined` 必须让字段整个消失（条件展开），不能补 `[]`：
 * "没有应力结果"与"应力为零"是两件事，见文件头。
 */
export function solidStressesOf(
  table: readonly ElementSolidStress[] | undefined,
): readonly SolvedSolidStress[] | undefined {
  if (!Array.isArray(table)) return undefined
  return table.map((element) => ({
    element: element.element,
    kind: element.kind,
    maxVonMises: element.maxVonMises,
    ...(element.maxEquivalentPlasticStrain === undefined
      ? {}
      : { maxEquivalentPlasticStrain: element.maxEquivalentPlasticStrain }),
    ...(element.plastic === undefined ? {} : { plastic: element.plastic }),
    points: element.points.map(pointOf),
    centroid: pointOf(element.centroid),
  }))
}

/** 没有应力恢复结果的实体单元（P5.2：当前只有 `hex8-tl`）。 */
export interface SolvedSolidStressSkip {
  readonly element: number
  readonly kind: string
  readonly reason: string
}

/**
 * 应力恢复跳过清单 → 普通对象数组；缺省时返回 `undefined`（字段整个消失）。
 *
 * 与 {@link solidStressesOf} 同时出现：`solidStresses` 覆盖能恢复的线性实体，
 * 本清单列出不能恢复的单元与原因。**不要把 skipped 当成应力 0**。
 */
export function solidStressSkipsOf(
  table: readonly ElementSolidStressSkip[] | undefined,
): readonly SolvedSolidStressSkip[] | undefined {
  if (!Array.isArray(table)) return undefined
  return table.map((entry) => ({
    element: entry.element,
    kind: entry.kind,
    reason: entry.reason,
  }))
}
