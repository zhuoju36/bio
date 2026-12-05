/**
 * 真机验收：**结点局部坐标系下的节点荷载 / 强制位移**（ADR-0057 §2/§4）。
 *
 * 覆盖的是"文档 → 派生 → 内核"整链，而不是 IR 单点：
 *
 *  1. 结点 `csys` 下写的节点荷载分量，派生旋转到全局之后，必须与"同一个全局力、
 *     无局部系"的模型给出**逐位接近**的全局位移。这是"派生是唯一换算点"的
 *     端到端判据——忘了旋转会让方向错一次，旋转两次会让方向错两次。
 *  2. **负向对照**：把同一组局部分量当作全局分量直接施加，结果必须明显不同。
 *     没有这一条，第 1 条在"派生根本没旋转、但两个模型恰好相同"时也会通过。
 *  3. `direction: 'gravity'` 与坐标系无关：结点有没有 `csys`，反力/位移相同。
 *  4. 强制节点位移**不旋转**（内核 `setConstraint` 按结点局部系解释），
 *     所以全局位移必须恰好是 `δ·x'`（局部 x 轴在全局中的方向余弦）。
 *
 * 与其它集成测试一样：找不到 femrs 的 WASM 产物时跳过（`FEMRS_MODULE` 优先）。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentV8CoordinateSource,
  Load,
  LocalAxes,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { materialOf, rectFrameSection, toLegacyResult } from './test-support.ts'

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
    ? '未找到 femrs 的 WASM 产物（先在其仓库 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

const P = 1000
/** 45° 绕 Z 的右手局部基：局部 x 沿 (1,1,0)/√2。 */
const CSYS_45: LocalAxes = {
  x: [Math.SQRT1_2, Math.SQRT1_2, 0],
  y: [-Math.SQRT1_2, Math.SQRT1_2, 0],
  z: [0, 0, 1],
}
/** 局部 `fy = −√2·P` 经 `v_global = c_x·x + c_y·y` 旋转后 = `(P, −P, 0)`。 */
const LOCAL_FY = -Math.SQRT2 * P

/**
 * 一根 6 m 的悬臂梁（i 端固接），可选的结点 2 局部坐标系与荷载。
 *
 * 夹具用 v8 坐标构造输入书写（可读性最好），再经 `documentV8FromCoordinates`
 * 落成 joints；`csys` 是结点属性，所以构造之后再挂到结点 2 上。
 */
function cantileverDocument(loads: readonly Load[], csys?: LocalAxes): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
    formatVersion: 6,
    guid: 'node-csys-load' as DocumentV8CoordinateSource['guid'],
    name: '结点局部坐标系节点荷载',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 10,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: '悬臂',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
        sectionId: 'sec-1',
      },
    ],
    frameSections: [rectFrameSection('sec-1', '400×400', 'mat-1', 0.4, 0.4, 'steel')],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-1', name: 'Q355', kind: 'steel', E: 2.1e11, nu: 0.3, density: 7850 })],
    groups: [],
    supports: [{ id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }],
    patterns: [{ id: 1, name: 'P', kind: 'dead', loads }],
    loadCases: [
      {
        name: 'C1',
        type: 'linear-static',
        loads: [{ pattern: 'P', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  const document = documentV8FromCoordinates(source).document
  if (csys === undefined) return document
  return {
    ...document,
    joints: document.joints.map((joint) => (joint.id === 2 ? { ...joint, csys } : joint)),
  }
}

/** 派生 + 真机求解，返回结点 2 的 6 个全局位移分量。 */
async function node2Displacements(document: ProjectDocumentV8): Promise<readonly number[]> {
  assert.ok(FEMRS_PATH !== undefined)
  const store = new StructModelStore(document)
  const derived = store.derive()
  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH }),
    derivationFingerprint: derived.fingerprint,
  })
  const result = await solver.solve(derived.model).then(toLegacyResult)
  const outcome = result.cases['C1']
  assert.ok(outcome?.displacements !== undefined, '必须解出工况 C1 的位移')
  const index = derived.model.nodes.findIndex((node) => node.id === 2)
  assert.ok(index >= 0, '派生模型里必须有结点 2')
  const base = index * derived.model.dofs
  return Array.from(outcome.displacements.slice(base, base + 6))
}

/** 两组分量的最大绝对差。 */
function maxAbsDiff(left: readonly number[], right: readonly number[]): number {
  return Math.max(...left.map((value, index) => Math.abs(value - (right[index] ?? 0))))
}

test('真机：csys 下写的节点荷载 ≡ 同一全局力（派生旋转后逐位接近）', { skip: SKIP }, async () => {
  const local = await node2Displacements(
    cantileverDocument([
      { kind: 'nodal', member: 1, end: 'j', components: { fy: LOCAL_FY } },
    ], CSYS_45),
  )
  const global = await node2Displacements(
    cantileverDocument([{ kind: 'nodal', member: 1, end: 'j', components: { fx: P, fy: -P } }]),
  )
  const scale = Math.max(...global.map(Math.abs))
  assert.ok(scale > 0, '基准位移不能全为零')
  const relative = maxAbsDiff(local, global) / scale
  assert.ok(
    relative < 1e-12,
    `局部系节点荷载旋转后必须与同一全局力等价：相对误差 ${relative.toExponential(3)} ≥ 1e-12\n` +
      `局部 ${local.map((value) => value.toExponential(6)).join(', ')}\n` +
      `全局 ${global.map((value) => value.toExponential(6)).join(', ')}`,
  )
})

test('真机（负向对照）：把局部分量当全局分量直接施加，结果必须明显不同', { skip: SKIP }, async () => {
  const global = await node2Displacements(
    cantileverDocument([{ kind: 'nodal', member: 1, end: 'j', components: { fx: P, fy: -P } }]),
  )
  const naive = await node2Displacements(
    cantileverDocument([{ kind: 'nodal', member: 1, end: 'j', components: { fy: LOCAL_FY } }]),
  )
  const scale = Math.max(...global.map(Math.abs))
  const relative = maxAbsDiff(naive, global) / scale
  // 45° 下"不旋转"与"旋转"的差别量级是 O(1)，用 1e-3 作判别下限足够宽。
  assert.ok(
    relative > 1e-3,
    `负向对照失效：未旋转口径与全局口径相对差只有 ${relative.toExponential(3)}，这条测试没有判别力`,
  )
})

test('真机：gravity 方向形式与结点 csys 无关（重力恒全局）', { skip: SKIP }, async () => {
  const withCsys = await node2Displacements(
    cantileverDocument(
      [{ kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: P }],
      CSYS_45,
    ),
  )
  const withoutCsys = await node2Displacements(
    cantileverDocument([{ kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: P }]),
  )
  const scale = Math.max(...withoutCsys.map(Math.abs))
  assert.ok(scale > 0, '基准位移不能全为零')
  const relative = maxAbsDiff(withCsys, withoutCsys) / scale
  assert.ok(
    relative < 1e-12,
    `gravity 形式不应被 csys 旋转：相对误差 ${relative.toExponential(3)} ≥ 1e-12`,
  )
})

test('真机：强制位移按局部系解释——位移沿局部 x 的投影等于 δ', { skip: SKIP }, async () => {
  const delta = 0.001
  // 注意判据：约束只钉住**局部 x 分量**，另外 5 个局部自由度仍自由（结构会侧向变形），
  // 所以全局位移向量并不等于 δ·x'。不变量是"沿局部 x 的投影 = δ"。
  const displacements = await node2Displacements(
    cantileverDocument(
      [{ kind: 'displacement', member: 1, end: 'j', components: { ux: delta } }],
      CSYS_45,
    ),
  )
  const projection =
    displacements[0]! * CSYS_45.x[0] + displacements[1]! * CSYS_45.x[1] + displacements[2]! * CSYS_45.x[2]
  const relative = Math.abs(projection - delta) / delta
  assert.ok(
    relative < 1e-12,
    `强制位移必须沿局部 x 轴：u·x' = ${projection.toExponential(6)}，期望 ${delta}（相对误差 ${relative.toExponential(3)}）`,
  )
  // 对照组：同一份荷载、结点无 csys 时钉住的是**全局 X**，投影到 x' 会差一半。
  const globalDisplacements = await node2Displacements(
    cantileverDocument([{ kind: 'displacement', member: 1, end: 'j', components: { ux: delta } }]),
  )
  assert.ok(
    Math.abs(globalDisplacements[0]! - delta) / delta < 1e-12,
    `无 csys 时必须钉住全局 X：ux = ${globalDisplacements[0]!.toExponential(6)}，期望 ${delta}`,
  )
  const globalProjection =
    globalDisplacements[0]! * CSYS_45.x[0] +
    globalDisplacements[1]! * CSYS_45.x[1] +
    globalDisplacements[2]! * CSYS_45.x[2]
  assert.ok(
    Math.abs(globalProjection - delta) / delta > 1e-3,
    '对照组失效：全局 X 约束投影到 x\' 竟然也等于 δ，这条测试没有判别力',
  )
})
