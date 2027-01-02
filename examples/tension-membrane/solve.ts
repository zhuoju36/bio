/**
 * **P4-B 张拉膜小算例**：10×10 m 预张方膜（四边固定）+ 风压 / 自重 / 纯压松弛。
 *
 * 运行（在 bio 仓库根目录，先 `tsc -b` 让各包 dist 最新）：
 *
 * ```bash
 * node examples/tension-membrane/solve.ts
 * ```
 *
 * 需要的 femrs WASM 产物路径由 `FEMRS_MODULE` 给出，缺省按仓库相对位置找
 * `../fem-rs/crates/fem-wasm/pkg/femrs.js`。
 *
 * 链路：StructModel（坐标几何）→ normalizeDocumentV8（当前 v10 文档）→
 * validateProjectDocumentV8（validate=0）→ deriveAnalysisModelV8（IR）→
 * FemrsSolver.solve（非线性静力，真内核）→ 打印位移 / 膜力 / 松弛。
 *
 * 只生成示例文档、不跑求解：`node examples/tension-membrane/solve.ts --docs-only`
 */
import { existsSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 直接用各包构建产物（dist）：本目录不是 workspace 包，Node 的包名解析到不了
// 各包自带的 node_modules 链接；同时这也让脚本与"浏览器里加载同一份 dist"一致。
import { staticResultOf, validateProjectDocumentV8 } from '../../packages/bio-struct-analysis/dist/index.js'
import type {
  Load,
  ProjectDocumentV8,
  StructMaterial,
  SurfaceSection,
} from '../../packages/bio-struct-analysis/dist/index.js'
import { deriveAnalysisModelV8, normalizeDocumentV8 } from '../../packages/bio-struct-model/dist/index.js'
import type { StructMember, StructModel } from '../../packages/bio-struct-model/dist/index.js'
import { FemrsSolver, createNodeLoader } from '../../packages/bio-struct-solver-femrs/dist/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const CANDIDATES = [
  ...(ENV_MODULE === undefined || ENV_MODULE === '' ? [] : [resolve(process.cwd(), ENV_MODULE)]),
  resolve(HERE, '../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]
const DOCUMENTS_ONLY = process.argv.includes('--docs-only')

function requireFemrsPath(): string {
  const found = CANDIDATES.find((candidate) => existsSync(candidate))
  if (found === undefined) {
    throw new Error(
      '找不到 femrs 的 WASM 产物：请先在 fem-rs 仓库执行\n' +
        '  cd crates/fem-wasm && wasm-pack build --target nodejs --release --no-opt --out-dir pkg --out-name femrs\n' +
        '或用 FEMRS_MODULE 指向 femrs.js。',
    )
  }
  return found
}

/* ─────────────────────────── 参数 ─────────────────────────── */

const SPAN = 10 // m
const N = 12 // 每边单元数
const E_PA = 1.0e9 // 膜材弹性模量（PVC 涂层织物量级）
const NU = 0.3
const THICKNESS = 1.0e-3 // 1 mm
const DENSITY_KG_M3 = 1.2e3
const DENSITY_KN_M3 = (DENSITY_KG_M3 * 9.80665) / 1000 // 文档材料密度单位 kN/m³
const PRESTRAIN = -0.01 // 无应力应变：负 = 预张（等双轴 1%）
const WIND = 50 // Pa（风压，沿 +Z）
const G = 9.80665

/** 等双轴预张（受约束）的单位宽度预张力 N/m：N₀ = E·t·ε/(1−ν)。 */
const N0 = (E_PA * THICKNESS * -PRESTRAIN) / (1 - NU)

/* ─────────────────────── 一个方膜模型 ─────────────────────── */

const MATERIAL: StructMaterial = {
  id: 'mat-1',
  name: 'PVC 膜材',
  kind: 'other',
  elastic: {
    E: E_PA / 1000, // 文档 E 单位 kPa
    nu: NU,
    density: DENSITY_KN_M3,
  },
}

function surfaceSection(prestrainX: number, prestrainY: number): SurfaceSection {
  return {
    id: 'sec-1',
    name: `张拉膜 t=${THICKNESS * 1000}mm`,
    family: 'surface',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'other',
        materialId: MATERIAL.id,
        shape: 'rect',
        width: THICKNESS,
        height: THICKNESS,
      },
    ],
    thickness: THICKNESS,
    ...(prestrainX === 0 ? {} : { prestrainX }),
    ...(prestrainY === 0 ? {} : { prestrainY }),
  }
}

/** 方膜：n×n 面构件（四边形，逆时针，法向 +Z），四边固定。 */
function buildModel(options: {
  readonly prestrainX: number
  readonly prestrainY: number
  readonly wind: number
  readonly selfWeight: boolean
}): StructModel {
  const id = (i: number, j: number): number => j * N + i + 1
  const corner = (i: number, j: number): readonly [number, number, number] => [
    (i * SPAN) / N,
    (j * SPAN) / N,
    0,
  ]
  const members: StructMember[] = []
  const windLoads: Load[] = []
  for (let j = 0; j < N; j += 1) {
    for (let i = 0; i < N; i += 1) {
      const memberId = id(i, j)
      members.push({
        id: memberId,
        kind: 'surface',
        sectionId: 'sec-1',
        points: [corner(i, j), corner(i + 1, j + 1)],
        corners: [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)],
        surface: { behavior: 'tension-membrane' },
      })
      if (options.wind !== 0) {
        windLoads.push({ kind: 'surface', member: memberId, direction: 'local-z', q: options.wind })
      }
    }
  }
  return {
    name: '10×10 预张方膜',
    materials: [MATERIAL],
    surfaceSections: [surfaceSection(options.prestrainX, options.prestrainY)],
    members,
    patterns: [
      { id: 1, name: '风压', kind: 'wind', loads: windLoads },
      ...(options.selfWeight
        ? [{ id: 2, name: '自重', kind: 'dead' as const, selfWeightMultiplier: 1, loads: [] }]
        : []),
    ],
    loadCases: [
      {
        name: '风压',
        type: 'nonlinear-static',
        loads: [{ pattern: '风压' }],
        spec: { type: 'nonlinear-static', solution: 'standard' },
      },
      ...(options.selfWeight
        ? [
            {
              name: '自重',
              type: 'nonlinear-static' as const,
              loads: [{ pattern: '自重' }],
              spec: { type: 'nonlinear-static' as const, solution: 'standard' as const },
            },
          ]
        : []),
    ],
  }
}

/**
 * 把四条边上的 joint 设成完全固定。
 *
 * 当前文档的支座是**结点属性**（`joints[].support`），不是独立数组（ADR-0057）。
 * 方膜的边界 joint 坐标就在 x/y 的 0 或 SPAN 上。
 */
function fixBoundary(document: ProjectDocumentV8): ProjectDocumentV8 {
  const tolerance = 1e-9
  const onEdge = (value: number): boolean =>
    Math.abs(value) <= tolerance || Math.abs(value - SPAN) <= tolerance
  return {
    ...document,
    joints: document.joints.map((joint) =>
      onEdge(joint.coords[0]) || onEdge(joint.coords[1])
        ? { ...joint, support: { preset: 'fixed' as const } }
        : joint,
    ),
  }
}

/** Poisson 方程 `∇²w = −q/N₀`、四边 `w=0` 的方形域中心挠度级数解。 */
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

let solverInstance: FemrsSolver | null = null
function requireSolver(): FemrsSolver {
  if (solverInstance === null) {
    solverInstance = new FemrsSolver({ load: createNodeLoader({ modulePath: requireFemrsPath() }) })
  }
  return solverInstance
}

/** 一个工况的完整链路：文档 → 校验 → 派生 → 求解。 */
async function run(
  label: string,
  model: StructModel,
  caseName: string,
  equivalentPressure: number,
): Promise<void> {
  const document = fixBoundary(normalizeDocumentV8(model))
  const validation = validateProjectDocumentV8(document)
  if (!validation.ok) {
    for (const issue of validation.issues.slice(0, 10)) {
      console.error(`  ${issue.severity} ${issue.code}: ${issue.message}`)
    }
    throw new Error(`${label} 的文档未通过校验（${validation.issues.length} 条）`)
  }
  // 把当前 v10 文档写出来（可直接在应用里打开；也是本算例的可核对输入）。
  writeFileSync(resolve(HERE, `tension-membrane-${label === '风压 50 Pa' ? 'wind' : 'self-weight'}.v10.json`), `${JSON.stringify(document, null, 2)}\n`)
  if (DOCUMENTS_ONLY) {
    console.log(`\n── ${label} ──`)
    console.log(`  文档校验：${validation.issues.length} 条问题（validate.ok = ${validation.ok}）`)
    console.log(`  已写出 v10 文档，跳过求解。`)
    return
  }
  const solver = requireSolver()
  const derived = deriveAnalysisModelV8(document)
  const elementTypes = [...new Set(derived.model.elements.map((element) => element.type))]
  const result = await solver.solve(derived.model)
  const outcome = result.cases[caseName]
  const converged = outcome?.kind === 'nonlinear' ? outcome.nonlinear.converged : undefined
  const solved = staticResultOf(outcome)
  if (solved?.displacements === undefined || solved.tensionMembraneForces === undefined) {
    throw new Error(`${label} 没有位移 / 张拉膜结果`)
  }
  const centerNode = (N / 2) * (N + 1) + N / 2 + 1
  const centerElement = (N / 2) * N + N / 2 + 1
  const w = solved.displacements[(centerNode - 1) * 6 + 2] ?? Number.NaN
  const center = solved.tensionMembraneForces.find((force) => force.element === centerElement)
  const slackCount = solved.tensionMembraneForces.filter((force) => force.slack).length
  const expected = centerDeflection(equivalentPressure, N0, SPAN)
  // 用**幅值**比较：风压向上（+w）、自重向下（−w），解析解只给幅值。
  const relative = expected === 0 ? 0 : Math.abs((Math.abs(w) - expected) / expected)
  console.log(`\n── ${label} ──`)
  console.log(`  文档校验：${validation.issues.length} 条问题（validate.ok = ${validation.ok}）`)
  console.log(`  派生单元：${derived.model.elements.length} 个，类型 ${elementTypes.join(', ')}`)
  console.log(`  非线性收敛：${converged === undefined ? '—' : String(converged)}`)
  console.log(`  预张力 N₀ = E·t·|ε|/(1−ν) = ${N0.toFixed(1)} N/m`)
  console.log(`  中心结点竖向位移 w = ${w.toExponential(6)} m（${(w * 1000).toFixed(3)} mm）`)
  console.log(
    `  等效均布压力 q = ${equivalentPressure.toFixed(4)} Pa → Poisson 级数解 ` +
      `w = ${expected.toExponential(6)} m，相对差 ${(relative * 100).toFixed(2)}%`,
  )
  if (center !== undefined) {
    console.log(
      `  中心单元膜力：Nx = ${center.nx.toFixed(1)} N/m，Ny = ${center.ny.toFixed(1)} N/m，` +
        `Nxy = ${center.nxy.toFixed(2)} N/m，slack = ${String(center.slack)}`,
    )
  }
  console.log(`  松弛单元数：${slackCount} / ${solved.tensionMembraneForces.length}`)
}

async function main(): Promise<void> {
  console.log('P4-B 张拉膜算例：10×10 m 方膜，四边固定，12×12 网格')
  console.log(
    `  材料：E = ${(E_PA / 1e6).toFixed(0)} MPa，ν = ${NU}，t = ${(THICKNESS * 1000).toFixed(2)} mm，` +
      `ρ = ${DENSITY_KG_M3} kg/m³`,
  )
  console.log(`  预张应变 εx = εy = ${PRESTRAIN}（负 = 预张，等双轴 1%）`)

  // 1) 风压 50 Pa（小变形：w/L ≈ 0.26%，可与 Poisson 级数解对拍）
  await run(
    '风压 50 Pa',
    buildModel({ prestrainX: PRESTRAIN, prestrainY: PRESTRAIN, wind: WIND, selfWeight: false }),
    '风压',
    WIND,
  )

  // 2) 自重：非线性路径把 ρ·t·A₀·g 折算成结点力，等效均布压力 q = ρ·t·g
  await run(
    '自重',
    buildModel({ prestrainX: PRESTRAIN, prestrainY: PRESTRAIN, wind: 0, selfWeight: true }),
    '自重',
    DENSITY_KG_M3 * THICKNESS * G,
  )

  if (DOCUMENTS_ONLY) {
    console.log('\n--docs-only：两份 v10 示例文档已写出，未运行求解。')
    return
  }

  // 3) 纯压松弛：预应变取正值（自由膨胀被四边固定约束 ⇒ 机械应变为压）→ 全部松弛
  const compressed = buildModel({ prestrainX: 0.002, prestrainY: 0.002, wind: 0, selfWeight: false })
  const document = fixBoundary(normalizeDocumentV8(compressed))
  const validation = validateProjectDocumentV8(document)
  const derived = deriveAnalysisModelV8(document)
  const result = await requireSolver().solve(derived.model)
  const solved = staticResultOf(result.cases['风压'])
  const forces = solved?.tensionMembraneForces ?? []
  const slack = forces.filter((force) => force.slack).length
  console.log('\n── 纯压松弛（ε₀ = +0.002，四边固定）──')
  console.log(`  文档校验：${validation.issues.length} 条问题（validate.ok = ${validation.ok}）`)
  console.log(`  收敛（不奇异）：${solved?.displacements === undefined ? '否' : '是'}`)
  console.log(
    `  松弛单元数：${slack}/${forces.length}；全部膜力 = ` +
      `${forces.every((force) => force.nx === 0 && force.ny === 0) ? '0（松弛，不产生压力）' : '非零（异常）'}`,
  )
}

await main()
