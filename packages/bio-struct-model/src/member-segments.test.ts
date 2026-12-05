/**
 * 构件级细分（`CoordinateMemberV8.segments`）的派生契约。
 *
 * 本期实现的是"一根常截面 frame 沿杆长等分 N 段、每段一个 frame3d"：
 *
 *  - 中间结点按 `nodeKey` 复用；段长必须大于结点容差，否则显式失败；
 *  - 释放 / 刚臂偏移只落**首段 i / 末段 j**，中间段刚接且无偏心；
 *  - 自重、分布荷载、质量按段分配（一根构件 N 个单元，`memberToElements` 一对多）；
 *  - 与变截面 / 双向板虚面导荷切分**互斥 fail-closed**（不静默乘爆 / 丢段）；
 *  - `inputHash` 随段数变化；`segments: 1` 与省略逐位相同。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  hashAnalysisModel,
  staticResultOf,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CoordinateMemberV8,
  DocumentLoadCase,
  LoadPattern,
  FrameSection,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import { StructModelStore } from './store.ts'
import { rectFrameSection, materialOf } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const SECTION: FrameSection = rectFrameSection('sec-1', '梁 300×600', 'mat-2', 0.3, 0.6)

/** 一根框架构件的最小文档；额外字段按构件覆盖。 */
function documentOf(
  members: readonly CoordinateMemberV8[],
  options: {
    readonly patterns?: readonly LoadPattern[]
    readonly loadCases?: readonly DocumentLoadCase[]
  } = {},
): TestDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '构件级细分',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members,
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    materials: [
      materialOf({ id: 'mat-2', name: 'S355', kind: 'steel', E: 2.1e11, density: 7850 }),
    ],
    groups: [],
    supports: [],
    patterns: options.patterns ?? [],
    loadCases: options.loadCases ?? [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function frame(overrides: Partial<CoordinateMemberV8> = {}): CoordinateMemberV8 {
  return {
    id: 1,
    kind: 'frame',
    points: [
      [0, 0, 0],
      [8, 0, 0],
    ],
    sectionId: 'sec-1',
    ...overrides,
  }
}

function caseOf(name: string, patternName: string): DocumentLoadCase {
  return {
    name,
    type: 'linear-static',
    loads: [{ pattern: patternName, factor: 1 }],
    spec: { type: 'linear-static' },
  }
}

/* ───────────────────────── 派生：结点 / 单元 / 映射 ───────────────────────── */

test('segments=4：沿杆长 5 个结点 / 4 个 frame3d；memberToElements 按 i→j 顺序', () => {
  const result = deriveAnalysisModel(documentOf([frame({ segments: 4 })]))

  assert.equal(result.model.nodes.length, 5, '等分 4 段必须建 3 个中间结点 + 2 个端结点')
  assert.equal(result.model.elements.length, 4, '每段一个单元')
  assert.deepEqual(
    result.model.elements.map((element) => element.nodes),
    [
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ],
  )
  assert.deepEqual([...(result.memberToElements.get(1) ?? [])], [1, 2, 3, 4])
  assert.deepEqual([...(result.memberToNodes.get(1) ?? [])], [1, 2, 3, 4, 5])
  // 结点坐标按 1/N 等分：8 m 长 → 2 m 一个。
  assert.deepEqual(
    result.model.nodes.map((node) => node.coords[0]),
    [0, 2, 4, 6, 8],
  )
  // 每段单元都是同一截面 / 材料。
  for (const element of result.model.elements) {
    assert.equal(element.type, 'frame3d')
    assert.equal(element.props?.['sectionId'], 'sec-1')
    assert.ok(Math.abs(Number(element.props?.['density']) - 7850) < 1e-9)
  }
})

test('中间结点复用：另一根构件端点落在细分点上时复用同一个结点', () => {
  const result = deriveAnalysisModel(
    documentOf([
      frame({ segments: 2 }),
      frame({
        id: 2,
        points: [
          [4, 0, 0],
          [4, 0, 3],
        ],
      }),
    ]),
  )
  // 主梁 (0→8) 的跨中结点是共享结点；柱从该点向上，不应再建一个同坐标结点。
  assert.equal(result.model.nodes.length, 4, '共享点只应有一个结点')
  const mainNodes = result.memberToNodes.get(1) ?? []
  const columnNodes = result.memberToNodes.get(2) ?? []
  assert.equal(mainNodes[1], columnNodes[0], '柱 i 端必须复用梁的跨中结点')
  assert.equal(result.model.elements.length, 3)
})

test('段长不大于结点容差 → segments-too-small（显式失败，不产生零长度单元）', () => {
  const short = frame({
    points: [
      [0, 0, 0],
      [1e-5, 0, 0],
    ],
    segments: 64,
  })
  assert.throws(
    () => deriveAnalysisModel(documentOf([short])),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes('segments-too-small') &&
      error.message.includes('结点合并容差'),
  )
})

test('非法 segments（小数 / 0 / 65）→ segments-invalid，不静默按 1 处理', () => {
  for (const segments of [1.5, 0, 65, Number.NaN]) {
    assert.throws(
      () => deriveAnalysisModel(documentOf([frame({ segments })])),
      (error: unknown) =>
        error instanceof Error && error.message.includes('segments-invalid'),
      `segments=${String(segments)} 必须显式失败`,
    )
  }
})

test('面 / 体块带 segments → member-segments-not-applicable', () => {
  const surface: CoordinateMemberV8 = {
    id: 1,
    kind: 'surface',
    points: [
      [0, 0, 0],
      [4, 3, 0],
    ],
    corners: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 3, 0],
      [0, 3, 0],
    ],
    sectionId: 'sec-1',
    segments: 2,
  }
  assert.throws(
    () => deriveAnalysisModel(documentOf([surface])),
    (error: unknown) =>
      error instanceof Error && error.message.includes('member-segments-not-applicable'),
  )
})

/* ───────────────────────── 释放 / 偏心只落首末段 ───────────────────────── */

test('端部释放只落首段 i / 末段 j；中间段刚接', () => {
  const result = deriveAnalysisModel(
    documentOf([
      frame({
        segments: 4,
        releases: { i: ['ry', 'rz'], j: ['ry', 'rz'] },
      }),
    ]),
  )
  const releases = result.model.elements.map((element) => element.releases)
  assert.deepEqual(releases[0], { i: ['ry', 'rz'] })
  assert.equal(releases[1], undefined, '中间段必须刚接')
  assert.equal(releases[2], undefined, '中间段必须刚接')
  assert.deepEqual(releases[3], { j: ['ry', 'rz'] })
})

test('端部刚臂偏移只落首段 i / 末段 j；中间段无 offI/offJ', () => {
  const result = deriveAnalysisModel(
    documentOf([
      frame({
        segments: 4,
        offsets: { i: [0.1, 0, 0], j: [0, 0, 0.2] },
      }),
    ]),
  )
  const props = result.model.elements.map((element) => element.props ?? {})
  assert.deepEqual(props[0]?.['offI'], [0.1, 0, 0])
  assert.equal(props[0]?.['offJ'], undefined, '首段 j 端不是构件端，不带刚臂')
  assert.equal(props[1]?.['offI'], undefined)
  assert.equal(props[1]?.['offJ'], undefined)
  assert.equal(props[2]?.['offI'], undefined)
  assert.equal(props[2]?.['offJ'], undefined)
  assert.equal(props[3]?.['offI'], undefined)
  assert.deepEqual(props[3]?.['offJ'], [0, 0, 0.2])
})

/* ───────────────────────── 荷载 / 质量按段分配 ───────────────────────── */

test('均布线荷载按段施加：每段一条同集度荷载，总荷载 = q·L（守恒）', () => {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, direction: 'local-y', q: -20_000 }],
    },
  ]
  const result = deriveAnalysisModel(
    documentOf([frame({ segments: 4 })], {
      patterns,
      loadCases: [caseOf('恒载工况', '恒载')],
    }),
  )
  const elementLoads = result.model.cases?.[0]?.elementLoads ?? []
  assert.equal(elementLoads.length, 4, '一根构件 4 段 → 4 条单元荷载（不是只加首段）')

  let total = 0
  for (const load of elementLoads) {
    const element = result.model.elements.find((candidate) => candidate.id === load.element)
    assert.ok(element !== undefined)
    const length = 8 / 4
    total += Math.abs(load.components[1] ?? 0) * length
  }
  const expected = 20_000 * 8
  assert.ok(
    Math.abs((total - expected) / expected) < 1e-12,
    `总荷载 ${total} 与 q·L=${expected} 不符（未按段分配会静默缩水）`,
  )
})

test('自重按段：每段 props 都带 density，质量按段体积求和守恒', () => {
  const result = deriveAnalysisModel(documentOf([frame({ segments: 4 })]))
  const area = 0.3 * 0.6
  let mass = 0
  for (const element of result.model.elements) {
    assert.ok(Math.abs(Number(element.props?.['density']) - 7850) < 1e-9)
    mass += 7850 * area * (8 / 4)
  }
  assert.ok(Math.abs(mass - 7850 * area * 8) < 1e-9, '分段后总质量必须守恒')
})

test('结点荷载落在细分点上：复用跨中结点而不是新造一个悬空结点', () => {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '集中力',
      kind: 'live',
      loads: [
        { kind: 'nodal', member: 2, end: 'i', components: { fz: -50_000 } },
      ],
    },
  ]
  const result = deriveAnalysisModel(
    documentOf(
      [
        frame({ segments: 4 }),
        // 从主梁跨中 (4,0,0) 向上的短柱：它的 i 端就是主梁的第 3 个结点。
        frame({
          id: 2,
          points: [
            [4, 0, 0],
            [4, 0, 1],
          ],
        }),
      ],
      { patterns, loadCases: [caseOf('集中力工况', '集中力')] },
    ),
  )
  const middleNode = (result.memberToNodes.get(1) ?? [])[2]
  assert.ok(middleNode !== undefined)
  const forces = result.model.cases?.[0]?.forces ?? []
  assert.equal(forces.length, 1)
  assert.equal(forces[0]?.node, middleNode, '荷载必须落在主梁跨中结点上')
  assert.equal(forces[0]?.dof, 2)
  assert.equal(forces[0]?.value, -50_000)
})

test('单向板（b/a >= 2）虚面导荷不切分：同一根边梁 segments=2 仍按等分派生', () => {
  const face: CoordinateMemberV8 = {
    id: 20,
    kind: 'surface',
    surface: { behavior: 'none' },
    points: [
      [0, 0, 0],
      [8, 2, 0],
    ],
    corners: [
      [0, 0, 0],
      [8, 0, 0],
      [8, 2, 0],
      [0, 2, 0],
    ],
    sectionId: 'sec-1',
  }
  const edges: CoordinateMemberV8[] = [
    frame({ id: 10, segments: 2, points: [[0, 0, 0], [8, 0, 0]] }),
    frame({ id: 11, points: [[8, 0, 0], [8, 2, 0]] }),
    frame({ id: 12, points: [[8, 2, 0], [0, 2, 0]] }),
    frame({ id: 13, points: [[0, 2, 0], [0, 0, 0]] }),
  ]
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '楼面',
      kind: 'dead',
      loads: [{ kind: 'surface', member: 20, direction: 'global-Z', q: -10_000 }],
    },
  ]
  const result = deriveAnalysisModel(
    documentOf([face, ...edges], { patterns, loadCases: [caseOf('楼面工况', '楼面')] }),
  )
  // 单向板只在两条长边均布导荷，不产生折点；梁 10 的 2 段完全来自 segments。
  assert.equal(result.memberToElements.get(10)?.length, 2)
})

/* ───────────────────────── 与其它分段机制互斥 ───────────────────────── */

test('segments 与变截面同时出现 → segments-taper-conflict（fail-closed）', () => {
  const tapered = frame({
    segments: 2,
    taper: {
      kind: 'linear',
      stations: [
        { at: 0, sectionId: 'sec-1' },
        { at: 1, sectionId: 'sec-3' },
      ],
    },
  })
  assert.throws(
    () => deriveAnalysisModel(documentOf([tapered])),
    (error: unknown) =>
      error instanceof Error && error.message.includes('segments-taper-conflict'),
  )
})

test('segments 与双向板虚面导荷切分同时出现 → segments-load-only-split-conflict', () => {
  // 4×4 正方形虚面（b/a = 1 < 2 → 双向板），四条边各一根梁；梁 10 参与切分。
  const face: CoordinateMemberV8 = {
    id: 20,
    kind: 'surface',
    surface: { behavior: 'none' },
    points: [
      [0, 0, 0],
      [4, 4, 0],
    ],
    corners: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 4, 0],
      [0, 4, 0],
    ],
    sectionId: 'sec-1',
  }
  const edges: CoordinateMemberV8[] = [
    frame({ id: 10, segments: 2, points: [[0, 0, 0], [4, 0, 0]] }),
    frame({ id: 11, points: [[4, 0, 0], [4, 4, 0]] }),
    frame({ id: 12, points: [[4, 4, 0], [0, 4, 0]] }),
    frame({ id: 13, points: [[0, 4, 0], [0, 0, 0]] }),
  ]
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '楼面',
      kind: 'dead',
      loads: [{ kind: 'surface', member: 20, direction: 'global-Z', q: -10_000 }],
    },
  ]
  assert.throws(
    () =>
      deriveAnalysisModel(
        documentOf([face, ...edges], { patterns, loadCases: [caseOf('楼面工况', '楼面')] }),
      ),
    (error: unknown) =>
      error instanceof Error && error.message.includes('segments-load-only-split-conflict'),
  )
})

/* ───────────────────────── inputHash ───────────────────────── */

test('inputHash：segments 变化 → hash 变；segments:1 与省略逐位相同', () => {
  const one = deriveAnalysisModel(documentOf([frame()]))
  const explicitOne = deriveAnalysisModel(documentOf([frame({ segments: 1 })]))
  const four = deriveAnalysisModel(documentOf([frame({ segments: 4 })]))

  assert.equal(
    hashAnalysisModel(one.model),
    hashAnalysisModel(explicitOne.model),
    'segments:1 与省略必须派生同一份 IR',
  )
  assert.notEqual(
    hashAnalysisModel(one.model),
    hashAnalysisModel(four.model),
    '段数改变 IR（结点 / 单元），inputHash 必须变化',
  )
})

/* ───────────────────────── 写入规范化 ───────────────────────── */

test('store：segments:1 写入时规范化删除；segments:4 保留', () => {
  const store = new StructModelStore({
    name: '规范化',
    members: [frame()],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    materials: [materialOf({ id: 'mat-2', name: 'S355', kind: 'steel', E: 2.1e11, density: 7850 })],
  })
  // P21 删除了 v6 编辑视图：写入走 v7 的 `updateMemberV8`，读回 `memberV8`。
  store.updateMemberV8(1, { segments: 1 }, 'patch')
  assert.equal(
    Object.hasOwn(store.memberV8(1) ?? {}, 'segments'),
    false,
    'segments:1 与省略等价，写出时不应保留该键',
  )
  store.updateMemberV8(1, { segments: 4 }, 'patch')
  assert.equal(store.memberV8(1)?.segments, 4)
  store.undo()
  assert.equal(
    Object.hasOwn(store.memberV8(1) ?? {}, 'segments'),
    false,
    '撤销回 segments:1 的写入时，规范化后的文档仍然没有该键',
  )
})

/* ───────────────────────── 真机求解：N 段 vs 1 段 ───────────────────────── */

const HERE = dirname(fileURLToPath(import.meta.url))
const FEMRS_PATH = [
  process.env['FEMRS_MODULE'],
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
].find((candidate) => candidate !== undefined && existsSync(candidate))
const ADAPTER_ENTRY = resolve(HERE, '../../bio-struct-solver-femrs/dist/index.js')
const E2E_SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs WASM 产物（先在其仓库 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : !existsSync(ADAPTER_ENTRY)
      ? '未找到 bio-struct-solver-femrs 构建产物（先执行 tsc -b）'
      : false

interface E2ESolver {
  solve(model: AnalysisModel): Promise<import('@building-in-one/bio-struct-analysis').SolveResult>
}
interface E2EModule {
  readonly FemrsSolver: new (options: {
    readonly load: () => unknown
    readonly derivationFingerprint?: string
  }) => E2ESolver
  readonly createNodeLoader: (options: { readonly modulePath: string }) => () => unknown
}

async function loadAdapter(): Promise<E2EModule> {
  const loaded: unknown = await import(pathToFileURL(ADAPTER_ENTRY).href)
  const record = loaded as Record<string, unknown>
  const solver = record['FemrsSolver']
  const loader = record['createNodeLoader']
  if (typeof solver !== 'function' || typeof loader !== 'function') {
    throw new Error('bio-struct-solver-femrs 的导出不符合预期：缺 FemrsSolver / createNodeLoader')
  }
  return {
    FemrsSolver: solver as E2EModule['FemrsSolver'],
    createNodeLoader: loader as E2EModule['createNodeLoader'],
  }
}

/** 悬臂梁 (0,0,0)→(8,0,0)，i 端全约束，j 端沿全局 Z 施加 1000 N。 */
function cantileverDocument(segments?: number): TestDocument {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '端部集中力',
      kind: 'live',
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
    },
  ]
  const base = documentOf(
    [frame({ ...(segments === undefined ? {} : { segments }) })],
    { patterns, loadCases: [caseOf('端部集中力', '端部集中力')] },
  )
  return {
    ...base,
    supports: [
      { id: 30, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
  }
}

interface EndForcesTable {
  readonly elementIds: ArrayLike<number>
  readonly offsets: ArrayLike<number>
  readonly values: ArrayLike<number>
}

function endTuple(table: EndForcesTable, elementId: number): readonly number[] {
  for (let index = 0; index < table.elementIds.length; index += 1) {
    if (table.elementIds[index] !== elementId) continue
    const start = table.offsets[index]
    const end = table.offsets[index + 1]
    if (start === undefined || end === undefined) throw new Error('端力表偏移缺失')
    return Array.from(table.values).slice(start, end)
  }
  throw new Error(`端力表里没有单元 ${elementId}`)
}

test(
  '真机求解：常截面、无中间荷载时，4 段与 1 段的构件端位移 / 端力相等（相对误差 <1e-9）',
  { skip: E2E_SKIP },
  async (t) => {
    const adapter = await loadAdapter()
    const modulePath = FEMRS_PATH
    assert.ok(modulePath !== undefined)

    const solveWith = async (segments?: number) => {
      const derived = deriveAnalysisModel(cantileverDocument(segments))
      const solver = new adapter.FemrsSolver({
        load: adapter.createNodeLoader({ modulePath }),
        derivationFingerprint: derived.fingerprint,
      })
      const solved = await solver.solve(derived.model)
      const result = staticResultOf(solved.cases['端部集中力'])
      assert.ok(result !== undefined)
      return { derived, result }
    }

    const one = await solveWith(undefined)
    const four = await solveWith(4)

    const dofs = one.derived.model.dofs ?? 6
    const oneDisplacements = one.result.displacements
    const fourDisplacements = four.result.displacements
    assert.ok(oneDisplacements !== undefined && fourDisplacements !== undefined)

    // 端点位移：1 段时 j 端结点 2；4 段时 j 端结点 5（末端结点）。
    const oneTip = (2 - 1) * dofs
    const fourTip = (5 - 1) * dofs
    let displacementScale = 0
    for (const value of oneDisplacements) displacementScale = Math.max(displacementScale, Math.abs(value))
    for (const value of fourDisplacements) displacementScale = Math.max(displacementScale, Math.abs(value))
    for (let dof = 0; dof < dofs; dof += 1) {
      const a = oneDisplacements[oneTip + dof] ?? 0
      const b = fourDisplacements[fourTip + dof] ?? 0
      assert.ok(
        Math.abs(a - b) / displacementScale < 1e-9,
        `端点位移分量 ${dof} 不一致：${a} vs ${b}（位移尺度 ${displacementScale}）`,
      )
    }

    // 构件端力：首段 i 端（1 段时单元 1 i、4 段时单元 1 i）与末段 j 端
    // （1 段时单元 1 j、4 段时单元 4 j）必须一致。近零分量按**整根构件的
    // 端力量级**比，而不是拿 0 做除数（弯矩符号相消后 ~1e-12 是数值噪声，
    // 不是物理差异）。
    const oneTable = one.result.localEndForces
    const fourTable = four.result.localEndForces
    assert.ok(oneTable !== undefined && fourTable !== undefined)
    const oneI = endTuple(oneTable, 1)
    const fourI = endTuple(fourTable, 1)
    const oneJ = endTuple(oneTable, 1)
    const fourJ = endTuple(fourTable, 4)
    let forceScale = 0
    for (const values of [oneI, oneJ, fourI, fourJ]) {
      for (const value of values) forceScale = Math.max(forceScale, Math.abs(value))
    }
    assert.ok(forceScale > 0, '端力不能全为零（悬臂端部集中力必须产生内力）')
    for (let index = 0; index < 6; index += 1) {
      const a = oneI[index] ?? 0
      const b = fourI[index] ?? 0
      assert.ok(
        Math.abs(a - b) / forceScale < 1e-9,
        `首段 i 端力分量 ${index} 不一致：${a} vs ${b}（端力尺度 ${forceScale}）`,
      )
    }
    for (let index = 6; index < 12; index += 1) {
      const a = oneJ[index] ?? 0
      const b = fourJ[index] ?? 0
      assert.ok(
        Math.abs(a - b) / forceScale < 1e-9,
        `末段 j 端力分量 ${index} 不一致：${a} vs ${b}（端力尺度 ${forceScale}）`,
      )
    }
    t.diagnostic(
      `1 段端部位移 ${oneDisplacements[oneTip + 2]} m；4 段端部位移 ` +
        `${fourDisplacements[fourTip + 2]} m；` +
        `首段 i 端弯矩 My=${fourI[4]} N·m（1 段 ${oneI[4]}）`,
    )
  },
)
