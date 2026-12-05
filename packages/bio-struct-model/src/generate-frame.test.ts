/**
 * 规则框架参数化生成：数量、几何、缺省定义复用、撤销、失败回滚与规模冒烟。
 *
 * 数量断言刻意用**独立公式**算，不抄生成器的实现：
 * 结点 `nx·ny·(层数+1)`、柱 `nx·ny·层数`、梁 `(ny·(nx−1) + nx·(ny−1))·层数`、
 * 板 `(nx−1)·(ny−1)·层数`、支座 `nx·ny`。公式与生成器同时写错才会一起"通过"，
 * 因此再叠一层几何断言（柱脚标高、顶层标高、板角点顺序、梁轴向）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { validateProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentMemberV8,
  Joint,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import type { FrameGenerationOptions } from './generate-frame.ts'
import { generateFrame, previewFrameGeneration } from './generate-frame.ts'
import { StructModelStore } from './store.ts'
import { materialOf, rectFrameSection, rectSurfaceSection } from './test-support.ts'

/** 空仓库：生成器要能把规则框架加进一份还没有任何实体的文档。 */
function emptyStore(): StructModelStore {
  return new StructModelStore({ name: '生成测试', members: [] })
}

/**
 * 测试里要改 options 的字段（构造非法输入、调标高）。
 *
 * 生产类型是 `readonly`（生成器不改调用方的对象），所以这里用映射类型去掉
 * 只读，而不是在每个用例里写一遍 `as any`——`as any` 会让"改错字段名"也通过。
 */
type Mutable<T> = {
  -readonly [K in keyof T]: T[K] extends readonly (infer U)[]
    ? U[]
    : T[K] extends object
      ? Mutable<T[K]>
      : T[K]
}

/** 任务书里的验证参数：4×3 轴网、3 层 3.6 m、带楼板与楼面恒载。 */
function baseOptions(): Mutable<FrameGenerationOptions> {
  return {
    axisX: { spans: [6, 6, 6] },
    axisY: { spans: [5, 5] },
    stories: { heights: [3.6, 3.6, 3.6] },
    defaults: {},
    want: { slabs: true },
    load: { floorDead: 5000 },
  }
}

function membersOfKind(
  document: ProjectDocumentV8,
  kind: DocumentMemberV8['kind'],
): readonly DocumentMemberV8[] {
  return document.members.filter((member) => member.kind === kind)
}

/** 按 id 取 v7 结点；缺失时给出可读断言消息。 */
function jointOf(document: ProjectDocumentV8, jointId: number): Joint {
  const joint = document.joints.find((candidate) => candidate.id === jointId)
  assert.ok(joint, `文档缺少构件引用的 joint ${jointId}`)
  return joint
}

/** 构件的全部结点坐标（v7 几何来源：`member.joints` → `joints[].coords`）。 */
function pointsOfMember(document: ProjectDocumentV8, member: DocumentMemberV8): readonly Point3[] {
  return member.joints.map((jointId) => jointOf(document, jointId).coords)
}

/** 竖向框架（原先靠 `kind: 'column'` 区分；现在只能按几何判断，P1 的生成器角色）。 */
function columnsOf(document: ProjectDocumentV8): readonly DocumentMemberV8[] {
  return membersOfKind(document, 'frame').filter((member) => {
    const bottom = pointOf(document, member, 0)
    const top = pointOf(document, member, 1)
    return bottom[0] === top[0] && bottom[1] === top[1] && top[2] > bottom[2]
  })
}

/** 取构件第 index 个结点坐标；越界时给出可读断言消息（noUncheckedIndexedAccess 下也安全）。 */
function pointOf(
  document: ProjectDocumentV8,
  member: DocumentMemberV8,
  index: number,
): Point3 {
  const jointId = member.joints[index]
  assert.ok(jointId !== undefined, `构件 ${member.id}（${member.kind}）缺少第 ${index + 1} 个结点`)
  return jointOf(document, jointId).coords
}

/** 取第 index 个角点；越界时给出可读断言消息。 */
function cornerOf(corners: readonly Point3[], index: number): Point3 {
  const corner = corners[index]
  assert.ok(corner, `板缺少第 ${index + 1} 个角点`)
  return corner
}

/** 文档里全部带支座的结点（v7 支座是 joint 属性，没有独立实体数组）。 */
function supportedJoints(document: ProjectDocumentV8): readonly Joint[] {
  return document.joints.filter((joint) => joint.support !== undefined)
}

/** 文档里全部构件端点坐标（按 1e-6 去重，与派生容差同口径）。 */
function uniqueEndpointCount(document: ProjectDocumentV8): number {
  const keys = new Set<string>()
  for (const member of document.members) {
    for (const point of pointsOfMember(document, member)) {
      keys.add(point.map((value) => Math.round(value / 1e-6)).join(','))
    }
  }
  return keys.size
}

/* ─────────────────────────── 数量与几何 ─────────────────────────── */

test('生成 4×3 轴网 × 3 层：结点/柱/梁/板/支座数量与公式一致', () => {
  const store = emptyStore()
  const report = generateFrame(store, baseOptions())
  const document = store.documentV8()
  const nx = 4
  const ny = 3
  const stories = 3

  assert.deepEqual(
    {
      nodes: report.nodes,
      stories: report.stories,
      supports: report.supports,
      slabs: report.slabs,
      members: report.members,
    },
    {
      nodes: nx * ny * (stories + 1),
      stories,
      supports: nx * ny,
      slabs: (nx - 1) * (ny - 1) * stories,
      members: nx * ny * stories + (ny * (nx - 1) + nx * (ny - 1)) * stories + (nx - 1) * (ny - 1) * stories,
    },
  )
  assert.equal(report.nodes, 48)
  assert.equal(report.members, 105)
  assert.equal(report.slabs, 18)
  assert.equal(report.supports, 12)

  assert.equal(columnsOf(document).length, 36)
  const frameMembers = membersOfKind(document, 'frame')
  assert.equal(frameMembers.length - columnsOf(document).length, 51)
  assert.equal(membersOfKind(document, 'surface').length, 18)

  // 梁按轴向拆分：X 向 ny·(nx−1)·层数 = 27，Y 向 nx·(ny−1)·层数 = 24。
  const beams = membersOfKind(document, 'frame')
  const alongX = beams.filter((beam) => {
    const a = pointOf(document, beam, 0)
    const b = pointOf(document, beam, 1)
    return a[1] === b[1] && a[2] === b[2] && b[0] > a[0]
  })
  const alongY = beams.filter((beam) => {
    const a = pointOf(document, beam, 0)
    const b = pointOf(document, beam, 1)
    return a[0] === b[0] && a[2] === b[2] && b[1] > a[1]
  })
  assert.equal(alongX.length, ny * (nx - 1) * stories)
  assert.equal(alongY.length, nx * (ny - 1) * stories)

  // 柱是竖直线。
  for (const column of columnsOf(document)) {
    const bottom = pointOf(document, column, 0)
    const top = pointOf(document, column, 1)
    assert.equal(bottom[0], top[0], `柱 ${column.id} 不是竖直线（x 不同）`)
    assert.equal(bottom[1], top[1], `柱 ${column.id} 不是竖直线（y 不同）`)
    assert.ok(top[2] > bottom[2], `柱 ${column.id} 的顶端标高不高于底端`)
  }

  // 结点复用：全部梁柱板端点只落在 48 个不同坐标上。
  assert.equal(uniqueEndpointCount(document), 48)
})

test('柱脚在 baseElevation、顶层在 baseElevation + Σ层高；支座固定 6 向', () => {
  const store = emptyStore()
  const options = baseOptions()
  options.stories.baseElevation = 2.5
  const report = generateFrame(store, options)
  assert.equal(report.members, 105)
  const document = store.documentV8()

  // 顶层标高按与生成器相同的累加方式算：`base + 3.6 * 3` 与逐层累加的结果
  // 在浮点下不是逐位相同（13.299999999999999 vs 13.3），测试不能假设可交换。
  let top = 2.5
  for (const height of options.stories.heights) top += height
  for (const member of document.members) {
    for (const point of pointsOfMember(document, member)) {
      assert.ok(point[2] >= 2.5 - 1e-12, `构件 ${member.id} 有低于首层标高的控制点`)
      assert.ok(point[2] <= top + 1e-12, `构件 ${member.id} 有高于顶层的控制点`)
    }
  }

  // 首层柱脚：柱 i 端在 baseElevation（梁/板只在楼层顶面，没有 z = baseElevation 的梁）。
  const columns = columnsOf(document)
  const baseColumns = columns.filter((column) => pointOf(document, column, 0)[2] === 2.5)
  assert.equal(baseColumns.length, 12)
  const topColumns = columns.filter((column) => Math.abs(pointOf(document, column, 1)[2] - top) < 1e-12)
  assert.equal(topColumns.length, 12)

  // 支座：每个首层柱脚一个，写在柱 i 端 joint 的 `support` 上，preset=fixed（6 向）。
  const supported = supportedJoints(document)
  assert.equal(supported.length, 12)
  for (const joint of supported) {
    assert.equal(joint.support?.preset, 'fixed')
    assert.equal(joint.coords[2], 2.5, `结点 ${joint.id} 的支座没有锚在首层柱脚`)
    const column = document.members.find(
      (member) => member.kind === 'frame' && member.joints[0] === joint.id,
    )
    assert.ok(column, `结点 ${joint.id} 的支座不是任何框架的 i 端`)
    assert.equal(pointOf(document, column, 0)[2], 2.5)
  }
})

test('板角点沿周边 1→2→3→4、joints 取角点顺序，法向朝 +Z', () => {
  const store = emptyStore()
  generateFrame(store, baseOptions())
  const document = store.documentV8()
  const slabs = membersOfKind(document, 'surface')
  assert.equal(slabs.length, 18)
  for (const slab of slabs) {
    // v7 的 surface 用 `joints` 保存四角，顺序即原 `corners` 的周边顺序。
    const corners = pointsOfMember(document, slab)
    assert.equal(corners.length, 4)
    assert.deepEqual(pointOf(document, slab, 0), corners[0])
    assert.deepEqual(pointOf(document, slab, 2), corners[2])

    const c0 = cornerOf(corners, 0)
    const c1 = cornerOf(corners, 1)
    const c2 = cornerOf(corners, 2)
    const c3 = cornerOf(corners, 3)
    // 相邻角点沿两条互相垂直的轴：c0→c1 与 c0→c3 叉积必须朝 +Z。
    const cross =
      (c1[0] - c0[0]) * (c3[1] - c0[1]) - (c1[1] - c0[1]) * (c3[0] - c0[0])
    assert.ok(cross > 0, `板 ${slab.id} 的角点顺序不是绕 +Z 的周边顺序（叉积 ${cross}）`)
    // 矩形与轴网对齐：c0→c1 沿 X、c0→c3 沿 Y，c2 是 (c1.x, c3.y)。
    assert.equal(c1[1], c0[1])
    assert.equal(c3[0], c0[0])
    assert.equal(c2[0], c1[0])
    assert.equal(c2[1], c3[1])
    assert.equal(c0[2], c1[2])
    assert.equal(c2[2], c3[2])
  }
})

/* ─────────────────────────── 生成后文档自洽 ─────────────────────────── */

test('生成后 check() 无 error、可派生、派生结果与报告数量一致', () => {
  const store = emptyStore()
  const report = generateFrame(store, baseOptions())
  const check = validateProjectDocumentV8(store.documentV8())
  const errors = check.issues.filter((issue) => issue.severity === 'error')
  assert.deepEqual(
    errors.map((issue) => `${issue.code}: ${issue.message}`),
    [],
    '生成出来的文档必须是可分析的自洽文档',
  )

  // 批量写入不立即派生（十万级一次派生要数秒）：派生缓存必须是"还没派生"，
  // 而不是上一份与当前文档对不上的 IR。
  assert.equal(store.derived, undefined)
  const derived = store.derive()
  assert.equal(derived.model.nodes.length, report.nodes)
  assert.equal(derived.model.elements.length, report.members)
  assert.deepEqual(
    derived.warnings.map((warning) => warning.code),
    [],
  )
})

/* ─────────────────────────── 缺省定义与荷载 ─────────────────────────── */

test('缺省材料/截面只建一次，再生成时按名复用；楼面恒载追加到同一样式', () => {
  const store = emptyStore()
  generateFrame(store, baseOptions())
  const first = store.documentV8()
  assert.deepEqual(
    first.materials.map((material) => material.name),
    ['C30'],
  )
  assert.deepEqual(
    first.frameSections.map((section) => section.name),
    ['竖向框架 400×400', '水平框架 300×600'],
  )
  assert.deepEqual(
    first.surfaceSections.map((section) => section.name),
    ['面 150'],
  )
  assert.equal(first.patterns.length, 1)
  const pattern = first.patterns[0]
  assert.ok(pattern)
  assert.equal(pattern.kind, 'dead')
  assert.equal(pattern.name, '恒载')
  assert.equal(pattern.loads.length, 18)
  for (const load of pattern.loads) {
    assert.equal(load.kind, 'surface')
    if (load.kind !== 'surface') continue
    assert.equal(load.direction, 'global-Z')
    // floorDead 正值向下 → q = −floorDead（SurfaceLoad 沿 direction 正向为正）。
    assert.equal(load.q, -5000)
    assert.equal(first.members.find((member) => member.id === load.member)?.kind, 'surface')
  }

  const second = generateFrame(store, baseOptions())
  assert.equal(second.members, 105)
  assert.equal(second.supports, 0, '已有支座占用的结点必须跳过而不是重复创建')
  assert.ok(
    second.notes.some((note) => note.includes('首层框架底端已经有支座')),
    '跳过支座必须如实写进 notes',
  )
  const after = store.documentV8()
  assert.equal(after.materials.length, 1)
  assert.equal(after.frameSections.length, 2)
  assert.equal(after.surfaceSections.length, 1)
  assert.equal(after.patterns.length, 1)
  assert.equal(after.patterns[0]?.loads.length, 36)
})

test('未勾选面时 floorDead 不施加，不建工况，并写 note 说明原因', () => {
  const store = emptyStore()
  const options = baseOptions()
  options.want = { slabs: false }
  const report = generateFrame(store, options)
  assert.equal(report.slabs, 0)
  assert.equal(report.members, 87)
  const document = store.documentV8()
  assert.equal(document.patterns.length, 0)
  // 没有样式就没有工况 / 组合：求解器没有可解的东西，必须让用户知道原因。
  assert.equal(document.loadCases.length, 0)
  assert.equal(document.loadCombinations.length, 0)
  assert.deepEqual(report.created.cases, [])
  assert.deepEqual(report.created.combinations, [])
  assert.ok(report.notes.some((note) => note.includes('未勾选面')))
  assert.ok(
    report.notes.some(
      (note) => note === '未生成荷载，因此不建工况；求解会得到空结果。',
    ),
    '不建工况时必须说明"求解会得到空结果"，否则用户只能对着空结果猜',
  )
})

/* ─────────────────────────── 荷载 → 工况 → 组合 ─────────────────────────── */

test('生成楼板 + 恒载：同时建静力工况（1.0 × 样式）与基本组合（1.0 × 工况）', () => {
  const store = emptyStore()
  const report = generateFrame(store, baseOptions())
  const document = store.documentV8()

  const pattern = document.patterns[0]
  assert.ok(pattern, '应先生成荷载样式')
  assert.equal(document.loadCases.length, 1)
  const loadCase = document.loadCases[0]
  assert.ok(loadCase, '有荷载样式却没有工况：求解器会没有可解的工况')
  assert.equal(loadCase.name, '恒载')
  assert.deepEqual(loadCase.loads, [{ pattern: pattern.name, factor: 1 }])
  assert.equal(loadCase.type, 'linear-static')

  assert.equal(document.loadCombinations.length, 1)
  const combination = document.loadCombinations[0]
  assert.ok(combination)
  assert.equal(combination.name, '基本组合')
  assert.equal(combination.kind, 'linear-add')
  assert.deepEqual(combination.factors, { 恒载: 1 })

  assert.deepEqual(report.created, {
    materials: ['C30'],
    sections: ['竖向框架 400×400', '水平框架 300×600', '面 150'],
    patterns: ['恒载'],
    cases: ['恒载'],
    combinations: ['基本组合'],
  })

  // 派生必须能吃下这条工况（结果按工况名索引，重名会在派生阶段失败）。
  const derived = store.derive()
  assert.deepEqual(
    derived.model.cases?.map((item) => item.name),
    ['恒载'],
  )
  assert.deepEqual(
    derived.model.combinations?.map((item) => item.name),
    ['基本组合'],
  )
})

test('连续生成两次：工况与组合按名复用，各仍只有 1 个；第二次 created 为空', () => {
  const store = emptyStore()
  const first = generateFrame(store, baseOptions())
  const second = generateFrame(store, baseOptions())
  const document = store.documentV8()

  assert.deepEqual(first.created.cases, ['恒载'])
  assert.deepEqual(first.created.combinations, ['基本组合'])
  // 构件仍会叠加（生成器"追加模型"的既有语义），但定义不能重复创建。
  assert.equal(second.members, 105)
  assert.equal(document.members.length, 210)
  assert.equal(document.patterns.length, 1)
  assert.equal(document.loadCases.length, 1)
  assert.equal(document.loadCombinations.length, 1)
  assert.deepEqual(second.created, {
    materials: [],
    sections: [],
    patterns: [],
    cases: [],
    combinations: [],
  })
  // 复用而不是复制：第二次追加的面荷载仍挂在同一个样式上。
  assert.equal(document.patterns[0]?.loads.length, 36)
})

test('自定义工况名 / 组合名：按给定名字建，连续生成仍复用', () => {
  const store = emptyStore()
  const options = baseOptions()
  options.load = { floorDead: 5000, caseName: '恒载工况', combinationName: '组合 A' }

  const first = generateFrame(store, options)
  const document = store.documentV8()
  assert.deepEqual(
    document.loadCases.map((loadCase) => loadCase.name),
    ['恒载工况'],
  )
  assert.deepEqual(
    document.loadCombinations.map((combination) => combination.name),
    ['组合 A'],
  )
  assert.deepEqual(first.created.cases, ['恒载工况'])
  assert.deepEqual(first.created.combinations, ['组合 A'])

  const second = generateFrame(store, options)
  assert.deepEqual(second.created.cases, [])
  assert.deepEqual(second.created.combinations, [])
  assert.equal(store.documentV8().loadCases.length, 1)
  assert.equal(store.documentV8().loadCombinations.length, 1)
})

test('已有同名工况但没引用本次样式：追加 1.0 引用并写 note，不覆盖原有引用', () => {
  const store = emptyStore()
  // 用户先手建了一个同名工况，引用的是另一组样式（空荷载的样式足够表达"引用关系"）。
  store.addPattern({ name: '别的恒载', kind: 'dead', loads: [] })
  store.addCase({
    name: '恒载',
    type: 'linear-static',
    loads: [{ pattern: '别的恒载', factor: 1 }],
    spec: { type: 'linear-static' },
  })

  const report = generateFrame(store, baseOptions())
  const document = store.documentV8()
  assert.equal(document.loadCases.length, 1, '同名工况必须复用，不能建第二条')
  const loadCase = document.loadCases[0]
  assert.ok(loadCase)
  assert.equal(loadCase.name, '恒载')
  assert.equal(loadCase.loads?.length, 2)
  assert.deepEqual(loadCase.loads?.[0], { pattern: '别的恒载', factor: 1 })
  assert.deepEqual(loadCase.loads?.[1], { pattern: '恒载', factor: 1 })
  assert.deepEqual(report.created.cases, [], '复用的工况不算新建')
  assert.ok(
    report.notes.some((note) => note.includes('没有引用荷载样式')),
    '改了已有工况必须写 note 说明',
  )
})

test('已有同名组合但不含本次工况：复用组合、不修改它，并写 note 提示确认', () => {
  const store = emptyStore()
  // 模拟"用户已有自己的基本组合"：一条恒载样式 + 工况，另一条活载工况进了组合。
  store.addPattern({ name: '恒载', kind: 'dead', loads: [] })
  store.addCase({
    name: '恒载',
    type: 'linear-static',
    loads: [{ pattern: '恒载', factor: 1 }],
    spec: { type: 'linear-static' },
  })
  store.addPattern({ name: '活载', kind: 'live', loads: [] })
  store.addCase({
    name: '活载',
    type: 'linear-static',
    loads: [{ pattern: '活载', factor: 1 }],
    spec: { type: 'linear-static' },
  })
  store.addCombination({ name: '基本组合', kind: 'linear-add', factors: { 活载: 1 } })

  const report = generateFrame(store, baseOptions())
  const document = store.documentV8()
  assert.equal(document.loadCombinations.length, 1, '同名组合必须复用')
  const combination = document.loadCombinations[0]
  assert.ok(combination)
  assert.deepEqual(
    combination.factors,
    { 活载: 1 },
    '组合是规范权重：生成器不能擅自把本次工况加进去',
  )
  assert.deepEqual(report.created.combinations, [])
  assert.ok(
    report.notes.some((note) => note.includes('没有包含本次工况')),
    '复用的组合不覆盖本次工况时必须写 note',
  )
  // 工况自己被复用，并且已经引用了本次样式（seed 里已有该引用，不重复追加）。
  const loadCase = document.loadCases.find((candidate) => candidate.name === '恒载')
  assert.ok(loadCase)
  assert.equal(loadCase.name, '恒载')
  assert.equal(loadCase.loads?.length, 1)
})


test('自定义定义名必须已存在：复用既有材料/截面，不从名字解析尺寸', () => {
  const store = emptyStore()
  const steel = store.addMaterial(
    materialOf({ id: 'unused', name: 'Q355', kind: 'steel', E: 2.06e11, density: 7850 }),
  )
  const custom = store.addFrameSection(
    rectFrameSection('unused', '柱 500×500', steel, 0.5, 0.5),
  )
  const options = baseOptions()
  options.defaults = { materialName: 'Q355', columnSection: '柱 500×500' }
  generateFrame(store, options)
  const document = store.documentV8()
  assert.equal(document.materials.length, 1)
  // 柱 500×500 + 缺省梁（面 150 在 surfaceSections 里，单独计）
  assert.equal(document.frameSections.length, 2)
  assert.equal(document.surfaceSections.length, 1)
  for (const column of columnsOf(document)) {
    assert.equal(column.sectionId, custom)
    const section = store.getFrameSection(custom)
    assert.ok(section !== undefined)
    assert.equal(section.parts[0]?.materialId, steel)
  }
})

/* ─────────────────────────── 幂等叠加、撤销、回滚 ─────────────────────────── */

test('再生成一次：构件叠加两份、id 不冲突；结点是派生产物（坐标合并）', () => {
  const store = emptyStore()
  const first = generateFrame(store, baseOptions())
  const firstIds = new Set(store.documentV8().members.map((member) => member.id))

  const second = generateFrame(store, baseOptions())
  const after = store.documentV8()
  assert.equal(after.members.length, 210)
  assert.equal(new Set(after.members.map((member) => member.id)).size, 210)
  const secondIds = after.members.map((member) => member.id).filter((id) => !firstIds.has(id))
  assert.equal(secondIds.length, 105, '第二次生成必须发新 id，不能覆盖第一份')

  // 文档层没有结点表：report.nodes 是"本次生成的结点坐标数"，两次各 48；
  // 派生的结点仍只有 48 个——同坐标构件共用结点，这正是结点复用的证明。
  assert.equal(first.nodes, 48)
  assert.equal(second.nodes, 48)
  assert.equal(first.nodes + second.nodes, 96)
  assert.equal(uniqueEndpointCount(after), 48)
  assert.equal(store.derive().model.nodes.length, 48)
  assert.equal(store.derive().model.elements.length, 210)
})

test('undo 一次回到生成前，redo 一次完整重建（事务合成一条命令）', () => {
  const store = emptyStore()
  const before = JSON.stringify(store.documentV8())
  const sizeBefore = store.commands.size

  const report = generateFrame(store, baseOptions())
  assert.equal(report.members, 105)
  assert.equal(store.commands.size, sizeBefore + 1, '整个生成必须只占一条撤销步')

  assert.equal(store.undo(), true)
  assert.deepEqual(JSON.parse(JSON.stringify(store.documentV8())), JSON.parse(before))
  assert.equal(store.documentV8().members.length, 0)
  assert.equal(store.documentV8().joints.filter((joint) => joint.support !== undefined).length, 0)
  assert.equal(store.documentV8().loadCases.length, 0, '工况必须随事务一起回滚')

  assert.equal(store.redo(), true)
  const redone = store.documentV8()
  assert.equal(redone.members.length, 105)
  assert.equal(redone.joints.filter((joint) => joint.support !== undefined).length, 12)
  assert.equal(redone.frameSections.length, 2)
  assert.equal(redone.surfaceSections.length, 1)
  assert.equal(redone.materials.length, 1)
  assert.equal(redone.patterns[0]?.loads.length, 18)
  assert.equal(redone.loadCases.length, 1)
  assert.equal(redone.loadCombinations.length, 1)
})

test('非法输入：抛可操作错误、文档与撤销栈都不变（没有半成品）', () => {
  const cases: readonly { readonly label: string; readonly mutate: (options: Mutable<FrameGenerationOptions>) => void; readonly pattern: RegExp }[] = [
    {
      label: '空轴网',
      mutate: (options) => {
        options.axisX.spans = []
      },
      pattern: /X 向轴网至少需要 1 跨/,
    },
    {
      label: '跨度为 0',
      mutate: (options) => {
        options.axisX.spans = [6, 0, 6]
      },
      pattern: /X 向第 2 跨跨度必须为正，当前 0/,
    },
    {
      label: '负跨度',
      mutate: (options) => {
        options.axisX.spans = [6, 6, -6]
      },
      pattern: /X 向第 3 跨跨度必须为正，当前 -6/,
    },
    {
      label: '层数为 0',
      mutate: (options) => {
        options.stories.heights = []
      },
      pattern: /层数至少 1 层/,
    },
    {
      label: '负层高',
      mutate: (options) => {
        options.stories.heights = [3.6, -1, 3.6]
      },
      pattern: /第 2 层高必须为正，当前 -1/,
    },
    {
      label: '自定义截面不存在',
      mutate: (options) => {
        options.defaults = { columnSection: '柱 500×500' }
      },
      pattern: /截面 "柱 500×500" 不存在/,
    },
    {
      label: '支座没有柱',
      mutate: (options) => {
        options.want = { columns: false }
      },
      pattern: /支座需要首层框架底端才能生成/,
    },
    {
      label: 'floorDead 为负',
      mutate: (options) => {
        options.load = { floorDead: -1 }
      },
      pattern: /楼面恒载必须为正，当前 -1/,
    },
  ]

  for (const testCase of cases) {
    const store = emptyStore()
    const options = baseOptions()
    testCase.mutate(options)
    const before = structuredClone(store.documentV8())
    const sizeBefore = store.commands.size
    assert.throws(() => generateFrame(store, options), testCase.pattern, testCase.label)
    assert.deepEqual(store.documentV8(), before, `${testCase.label}：失败后文档必须原封不动`)
    assert.equal(store.commands.size, sizeBefore, `${testCase.label}：失败不应占用撤销步`)
  }
})

test('全部 want 关闭：不写任何实体，也不占用撤销步', () => {
  const store = emptyStore()
  const options = baseOptions()
  options.want = { columns: false, beams: false, slabs: false, supports: false }
  const report = generateFrame(store, options)
  assert.equal(report.nodes, 0, '没有构件就没有结点：首层地面也只在有柱时才算一层')
  assert.equal(report.members, 0)
  assert.equal(report.supports, 0)
  assert.equal(report.slabs, 0)
  assert.equal(store.documentV8().members.length, 0)
  assert.equal(store.commands.size, 0)
  assert.ok(report.notes.some((note) => note.includes('没有勾选任何生成内容')))
})

/* ─────────────────────────── 预演（对话框用） ─────────────────────────── */

test('previewFrameGeneration：数量与轴网坐标，空文档列出全部将新建的定义', () => {
  const store = emptyStore()
  const document = store.documentV8()
  const before = structuredClone(document)

  const preview = previewFrameGeneration(document, baseOptions())
  assert.deepEqual(
    {
      nodes: preview.nodes,
      members: preview.members,
      supports: preview.supports,
      slabs: preview.slabs,
      stories: preview.stories,
    },
    { nodes: 48, members: 105, supports: 12, slabs: 18, stories: 3 },
  )
  assert.deepEqual(preview.axisX, [0, 6, 12, 18])
  assert.deepEqual(preview.axisY, [0, 5, 10])
  // 标高是逐层累加的结果（不是 base + Σ 层高的乘法：两者在浮点下可能差最后一位，
  // 生成器用累加，预演必须给同一组数，对话框画的标高才对得上生成的柱顶）。
  assert.deepEqual(preview.elevations, [0, 3.6, 7.2, 10.8])
  assert.deepEqual(preview.creates, [
    'C30',
    '竖向框架 400×400',
    '水平框架 300×600',
    '面 150',
    '恒载',
    '工况 恒载',
    '组合 基本组合',
  ])
  assert.deepEqual(preview.created, {
    materials: ['C30'],
    sections: ['竖向框架 400×400', '水平框架 300×600', '面 150'],
    patterns: ['恒载'],
    cases: ['恒载'],
    combinations: ['基本组合'],
  })
  assert.deepEqual(document, before, '预演必须是纯函数：文档不能被改')

  // 预演与生成共用同一套计数：生成出来的报告必须与预演逐项相等。
  const report = generateFrame(store, baseOptions())
  assert.deepEqual(
    {
      nodes: report.nodes,
      members: report.members,
      supports: report.supports,
      slabs: report.slabs,
      stories: report.stories,
    },
    {
      nodes: preview.nodes,
      members: preview.members,
      supports: preview.supports,
      slabs: preview.slabs,
      stories: preview.stories,
    },
  )
})

test('previewFrameGeneration：已有 C30 / 已有支座时只报告真正会新建和会新增的部分', () => {
  const store = emptyStore()
  store.addMaterial(materialOf({ id: 'unused', name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }))
  const preview = previewFrameGeneration(store.documentV8(), baseOptions())
  assert.deepEqual(
    preview.creates,
    ['竖向框架 400×400', '水平框架 300×600', '面 150', '恒载', '工况 恒载', '组合 基本组合'],
    '已有 C30 就不该再提示新建材料',
  )

  generateFrame(store, baseOptions())
  const after = previewFrameGeneration(store.documentV8(), baseOptions())
  assert.deepEqual(after.creates, [], '定义与荷载样式都已存在时不应提示新建任何东西')
  assert.equal(after.members, 105, '预演的是"这一次"会新增的构件')
  assert.equal(after.supports, 0, '已有支座占用的柱脚会被跳过：预演必须与生成一致')
})

test('previewFrameGeneration：非法输入抛与生成相同的可操作错误', () => {
  const store = emptyStore()
  const options = baseOptions()
  options.stories.heights = [3.6, 0]
  assert.throws(
    () => previewFrameGeneration(store.documentV8(), options),
    /第 2 层高必须为正，当前 0/,
  )
  assert.equal(store.documentV8().members.length, 0)
})

/* ─────────────────────────── 规模冒烟 ─────────────────────────── */

test('规模冒烟：21×21 轴网 × 50 层（≈8.4 万构件）——单构件成本不超过小模型的 8 倍', (t) => {
  const smallOptions: FrameGenerationOptions = {
    axisX: { spans: [6, 6] },
    axisY: { spans: [6, 6] },
    stories: { heights: [3.6, 3.6] },
    defaults: {},
    want: { slabs: true },
    load: { floorDead: 5000 },
  }
  const bigOptions: FrameGenerationOptions = {
    axisX: { spans: Array.from({ length: 20 }, () => 6) },
    axisY: { spans: Array.from({ length: 20 }, () => 6) },
    stories: { heights: Array.from({ length: 50 }, () => 3.6) },
    defaults: {},
    want: { slabs: true },
    load: { floorDead: 5000 },
  }

  /**
   * 这里**不**断言墙钟秒数，而是断言"**单构件成本没有随规模爆炸**"。
   *
   * 原因：本用例跑在并行测试进程里，而开发机常有别的代理/编译在跑
   * （实测 loadavg 20–30）。直接断言"8.4 万构件 < 2 s"已经随机失败过两次——
   * 随机红灯比没有断言更糟，它会让人开始忽略红灯。
   *
   * 做法：先用小模型（42 构件）在同一台机器、同一时刻测出**每构件成本基线**
   * （取 5 次中位数，剔除 JIT 与模块初始化的首次开销），再测大模型。
   * 机器忙时两者同比例变慢，比值稳定；而真正的病态回归（O(n²) 查找、
   * 每根构件一次全量扫描）会让比值涨到几十倍，仍被抓住。
   */
  const perMember = (options: FrameGenerationOptions): number => {
    const samples: number[] = []
    for (let round = 0; round < 5; round += 1) {
      const store = emptyStore()
      const startedAt = performance.now()
      const report = generateFrame(store, options)
      samples.push((performance.now() - startedAt) / Math.max(report.members, 1))
    }
    samples.sort((left, right) => left - right)
    return samples[2] ?? Infinity
  }

  const smallPerMember = perMember(smallOptions)          // 预热 + 基线
  const bigStore = emptyStore()
  const bigStartedAt = performance.now()
  const report = generateFrame(bigStore, bigOptions)
  const bigElapsed = performance.now() - bigStartedAt
  const bigPerMember = bigElapsed / report.members

  // 21·21·51 = 22 491 结点；21·21·50 = 22 050 柱；(21·20·2)·50 = 42 000 梁；
  // 400·50 = 20 000 板；支座 441。合计 84 050 根构件。
  assert.equal(report.nodes, 21 * 21 * 51)
  assert.equal(report.members, 84_050)
  assert.equal(report.slabs, 20_000)
  assert.equal(report.supports, 441)
  assert.equal(bigStore.documentV8().members.length, 84_050)

  const ratio = bigPerMember / smallPerMember
  t.diagnostic(
    `单构件成本：小模型 ${(smallPerMember * 1000).toFixed(2)} µs / 构件，` +
      `8.4 万构件 ${(bigPerMember * 1000).toFixed(2)} µs / 构件，比值 ${ratio.toFixed(2)}；` +
      `总耗时 ${bigElapsed.toFixed(0)} ms`,
  )
  assert.ok(
    ratio < 8,
    `单构件成本随规模放大了 ${ratio.toFixed(1)} 倍（小模型 ${(smallPerMember * 1000).toFixed(2)} µs → ` +
      `大模型 ${(bigPerMember * 1000).toFixed(2)} µs）；` +
      '这通常意味着某处是 O(n²)（逐条查重、每次全量扫描），请定位后再放宽。',
  )
  // 仍留一个很松的绝对上限：捕捉"几百毫秒 → 几十秒"级别的病态回归。
  assert.ok(bigElapsed < 30_000, `总耗时 ${bigElapsed.toFixed(0)} ms 超过 30 s，疑似病态回归`)
})

/* ─────────────── 面截面：独立集合，只有厚度 ─────────────── */

test('生成楼板：新建的面截面进 surfaceSections，参数只有 thickness（米）', () => {
  const store = emptyStore()
  generateFrame(store, baseOptions())
  const document = store.documentV8()
  const slab = document.surfaceSections.find((section) => section.name === '面 150')
  assert.ok(slab, '应当建出 面 150')
  // 面截面只有厚度口径（ADR-0045）：没有 shape、没有 kind、没有 properties。
  assert.equal(slab.thickness, 0.15)
  assert.equal(
    document.frameSections.some((section) => section.name === '面 150'),
    false,
    '面截面不能落在 frameSections 里',
  )
})

test('生成楼板：已有同名面截面按名复用，不重复建截面', () => {
  const store = emptyStore()
  const oldId = store.addSurfaceSection(rectSurfaceSection('unused', '面 150', 'mat-1', 0.15))
  const report = generateFrame(store, baseOptions())
  const slabs = store.documentV8().surfaceSections.filter((section) => section.name === '面 150')
  assert.equal(slabs.length, 1, '同名面截面必须复用，而不是再建一条')
  assert.equal(slabs[0]?.id, oldId)
  assert.equal(
    report.created?.sections.includes('面 150') ?? false,
    false,
    '复用的截面不应出现在"本次新建"里',
  )
})

test('生成楼板：同名框架截面不会被当面截面复用（两类不能混用）', () => {
  const store = emptyStore()
  store.addFrameSection(rectFrameSection('unused', '面 150', 'mat-1', 0.4, 0.8))
  generateFrame(store, baseOptions())
  const document = store.documentV8()
  // 框架截面原样保留（生成器不去改别人的定义）。
  const frame = document.frameSections.find((section) => section.name === '面 150')
  assert.ok(frame)
  assert.deepEqual(frame.parts, [
    { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.4, height: 0.8 },
  ])
  // 面截面按自己的缺省名新建一条，与框架截面互不干扰。
  const surface = document.surfaceSections.find((section) => section.name === '面 150')
  assert.ok(surface, '应当在 surfaceSections 里新建 面 150')
  assert.equal(surface.thickness, 0.15)
})
