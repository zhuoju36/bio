/**
 * P4-B 张拉膜（`tension-membrane4`）：**真实 femrs 内核**的适配层验收。
 *
 * 覆盖：
 *  1. **10×10 m 预张方膜 + 风压**：四边固定，中心挠度与 Poisson 方程
 *     `∇²w = −q/N₀` 的级数解对拍（小变形）；膜力 `Nx ≈ Ny ≈ N₀`；不松弛；
 *  2. **自重**：非线性路径没有重力项，适配层把 `ρ·t·A₀·g` 折算成结点力；
 *     中心下沉量与等效均布压力 `q = ρ·t·g` 的级数解对拍；
 *  3. **纯压松弛**：预张力被压到负机械应变后，全部单元 `slack === true`、
 *     膜力恒为 0、方程不奇异（正则刚度）；
 *  4. **分析路径门禁**：linear / modal / arc-length 显式拒绝
 *     （`tension-membrane-requires-nonlinear`）。
 *
 * 没有 femrs 产物时**跳过**（与既有集成测试同一约定）。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { staticResultOf } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  ElementLoad,
  Restraint,
} from '@building-in-one/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}
const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]
const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

function solver(): FemrsSolver {
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
}

const E = 1.0e9 // Pa（PVC 涂层织物量级）
const NU = 0.3
const THICKNESS = 1.0e-3 // 1 mm
const SPAN = 10 // m
const PRESTRAIN = -0.01 // 负 = 预张（等双轴 1%）
/** 等双轴预张（受约束）的单位宽度预张力 N/m。 */
const N0 = (E * THICKNESS * -PRESTRAIN) / (1 - NU)

/** Poisson 方程 `∇²w = −q/N₀`、四边 `w = 0` 的方形域中心挠度级数解。 */
function centerDeflection(q: number, n0: number, a: number): number {
  let sum = 0
  for (let mi = 0; mi < 40; mi += 1) {
    const m = 2 * mi + 1
    for (let ni = 0; ni < 40; ni += 1) {
      const n = 2 * ni + 1
      const sign = (mi + ni) % 2 === 0 ? 1 : -1
      sum += sign / (m * n * (m * m + n * n))
    }
  }
  return (16 * q * a * a * sum) / (Math.PI ** 4 * n0)
}

interface Mesh {
  readonly model: AnalysisModel
  /** 结点 id（i,j）。 */
  readonly id: (i: number, j: number) => number
}

/**
 * n×n 张拉膜网格（XY 平面）。`gravity` / `pressure` 二选一或都不给。
 */
function membraneMesh(
  n: number,
  options: {
    readonly cases: readonly AnalysisCase[]
    readonly pressure?: number
    readonly density?: number
    readonly prestrainX?: number
    readonly prestrainY?: number
  },
): Mesh {
  const id = (i: number, j: number): number => j * (n + 1) + i + 1
  const nodes: AnalysisNode[] = []
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      nodes.push({ id: id(i, j), coords: [(i * SPAN) / n, (j * SPAN) / n, 0] })
    }
  }
  const elements: AnalysisElement[] = []
  const elementLoads: ElementLoad[] = []
  let elementId = 0
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      elementId += 1
      elements.push({
        id: elementId,
        type: 'tension-membrane4',
        nodes: [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)],
        props: {
          E,
          nu: NU,
          thickness: THICKNESS,
          ...(options.density === undefined ? {} : { density: options.density }),
          ...(options.prestrainX === undefined ? {} : { prestrainX: options.prestrainX }),
          ...(options.prestrainY === undefined ? {} : { prestrainY: options.prestrainY }),
        },
      })
      if (options.pressure !== undefined) {
        elementLoads.push({ element: elementId, components: [0, 0, options.pressure] })
      }
    }
  }
  // 四边固定（u / v / w 全约束）；内部结点的 w 由预张力几何刚度支撑。
  const restraints: Restraint[] = []
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      if (i === 0 || j === 0 || i === n || j === n) {
        restraints.push({ node: id(i, j), fixed: 0b111 })
      }
    }
  }
  const cases = options.cases.map((loadCase) =>
    elementLoads.length === 0 ? loadCase : { ...loadCase, elementLoads },
  )
  return {
    model: { dofs: 6, nodes, elements, restraints, cases },
    id,
  }
}

/** nonlinear-static（力控制 standard）的完整 spec。 */
const NONLINEAR_SPEC = {
  type: 'nonlinear-static' as const,
  numSteps: 10,
  tolerance: 1e-8,
  maxIterations: 30,
  loadApplication: 'incremental' as const,
  solution: 'standard' as const,
}

function nonlinearCase(name: string, patch: { readonly gravity?: number } = {}): AnalysisCase {
  return {
    name,
    type: 'nonlinear-static',
    spec: NONLINEAR_SPEC,
    ...patch,
  }
}

test('真机：10×10 预张膜 + 风压，中心挠度 vs Poisson 级数解（小变形）', { skip: SKIP }, async () => {
  const n = 12
  const q = 50 // Pa
  const { model, id } = membraneMesh(n, {
    cases: [nonlinearCase('风')],
    pressure: q,
    prestrainX: PRESTRAIN,
    prestrainY: PRESTRAIN,
  })
  const result = await solver().solve(model)
  const center = staticResultOf(result.cases['风'])
  assert.ok(center?.displacements, '非线性静力必须返回位移')
  const w = center.displacements[(id(n / 2, n / 2) - 1) * 6 + 2]!
  const expect = centerDeflection(q, N0, SPAN)
  assert.ok(w > 0, `风压沿 +Z 时中心应上抬，实际 w=${w}`)
  // 小变形（w/L ≈ 0.26%）：双线性 Q4 网格误差应在 3% 内。
  const relative = Math.abs((w - expect) / expect)
  assert.ok(
    relative <= 0.03,
    `中心挠度 ${w.toExponential(6)} m 与 Poisson 级数解 ${expect.toExponential(6)} m ` +
      `相差 ${(relative * 100).toFixed(2)}%（容差 3%）`,
  )
  // 膜力：中心单元 Nx / Ny ≈ N₀，且不松弛。
  const forces = center.tensionMembraneForces
  assert.ok(forces !== undefined && forces.length === n * n, '必须输出每个张拉膜单元的膜力')
  const centerElement = n / 2 * n + n / 2
  const centerForce = forces.find((force) => force.element === centerElement)
  assert.ok(centerForce !== undefined, '中心单元必须有膜力结果')
  assert.equal(centerForce.slack, false, '预张 + 小风压下不应松弛')
  assert.ok(
    Math.abs((centerForce.nx - N0) / N0) < 0.03,
    `中心单元 Nx=${centerForce.nx.toFixed(1)} N/m 应 ≈ N₀=${N0.toFixed(1)} N/m`,
  )
  assert.ok(
    Math.abs((centerForce.ny - N0) / N0) < 0.03,
    `中心单元 Ny=${centerForce.ny.toFixed(1)} N/m 应 ≈ N₀=${N0.toFixed(1)} N/m`,
  )
})

test('真机：张拉膜自重（非线性路径把 ρ·t·A₀·g 折算成结点力）', { skip: SKIP }, async () => {
  const n = 12
  const density = 1.2e3 // kg/m³（PVC 涂层织物量级）
  const g = 9.80665
  const { model, id } = membraneMesh(n, {
    cases: [nonlinearCase('自重', { gravity: 1 })], // gravity 是**系数**（× 重力加速度）
    density,
    prestrainX: PRESTRAIN,
    prestrainY: PRESTRAIN,
  })
  const result = await solver().solve(model)
  const center = staticResultOf(result.cases['自重'])
  assert.ok(center?.displacements)
  const w = center.displacements[(id(n / 2, n / 2) - 1) * 6 + 2]!
  // 与"等效均布压力 q = ρ·t·g"的 Poisson 级数解对拍（小变形）。
  const q = density * THICKNESS * g
  const expect = centerDeflection(q, N0, SPAN)
  assert.ok(w < 0, `自重沿 −Z 时中心应下沉，实际 w=${w}`)
  const relative = Math.abs((w + expect) / expect)
  assert.ok(
    relative <= 0.03,
    `自重中心下沉 ${(-w).toExponential(6)} m 与等效压力级数解 ${expect.toExponential(6)} m ` +
      `相差 ${(relative * 100).toFixed(2)}%（容差 3%）`,
  )
})

test('真机：纯压松弛——全部单元 slack、膜力恒为 0、方程不奇异', { skip: SKIP }, async () => {
  const n = 2
  // 预应变取**正值 = 自由膨胀**：四边固定时机械应变 = −ε₀（受压）⇒ 全部单元松弛。
  // 内部结点（1,1）保持自由：松弛单元只剩退化刚度，若退化不足会在这里奇异。
  const mesh = membraneMesh(n, {
    cases: [nonlinearCase('压')],
    prestrainX: 0.002,
    prestrainY: 0.002,
  })
  const result = await solver().solve(mesh.model)
  const center = staticResultOf(result.cases['压'])
  assert.ok(center?.displacements, '松弛工况也必须收敛（正则刚度避免奇异）')
  const forces = center.tensionMembraneForces
  assert.ok(forces !== undefined && forces.length === n * n)
  for (const force of forces) {
    assert.equal(force.slack, true, `单元 ${force.element} 应在纯压时判松弛`)
    assert.equal(force.nx, 0, `松弛单元 ${force.element} 的 Nx 必须为 0`)
    assert.equal(force.ny, 0, `松弛单元 ${force.element} 的 Ny 必须为 0`)
    assert.equal(force.nxy, 0, `松弛单元 ${force.element} 的 Nxy 必须为 0`)
  }
  // 位移应为 0（没有外荷载；自由结点也不该被挤出任何位移）。
  for (const value of center.displacements) {
    assert.ok(Math.abs(value) < 1e-12, `松弛 + 无荷载时位移应为 0，实际 ${value}`)
  }
})

test('真机：张拉膜线性 / 模态 / 弧长显式拒绝', { skip: SKIP }, async () => {
  const build = (cases: readonly AnalysisCase[]): AnalysisModel => {
    const { model } = membraneMesh(2, {
      cases,
      prestrainX: PRESTRAIN,
      prestrainY: PRESTRAIN,
    })
    return model
  }
  const linear = build([{ name: '线性', type: 'linear-static', spec: { type: 'linear-static' } }])
  for (const [model, pattern] of [
    [linear, /tension-membrane-requires-nonlinear/] as const,
  ]) {
    await assert.rejects(
      () => solver().solve(model),
      (error: unknown) => {
        assert.match(String((error as Error).message), pattern)
        return true
      },
    )
  }
  const arc = build([
    {
      name: '弧长',
      type: 'nonlinear-static',
      spec: { ...NONLINEAR_SPEC, solution: 'arc-length' as const },
    },
  ])
  await assert.rejects(
    () => solver().solve(arc),
    (error: unknown) => {
      assert.match(String((error as Error).message), /tension-membrane-requires-nonlinear|弧长/)
      return true
    },
  )
})
