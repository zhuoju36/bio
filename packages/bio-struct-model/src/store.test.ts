import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  hashAnalysisModel,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  DocumentLoadCase,
  DocumentMember,
  LoadPattern,
  MaterialDef,
  MemberEnd,
  Point3,
  ProjectDocument,
  Restraint,
  FrameSectionDef,
  SixDof,
  Support,
  SupportAxes,
  SupportPreset,
} from '@building-in-one/bio-struct-analysis'

import type { DerivationResult } from './derive.ts'
import type { StructModel } from './model.ts'
import type { OpenOptions } from './store.ts'
import { NODES, StructModelStore } from './store.ts'

/**
 * 仓库 ↔ 文档：往返、id 分配、截面/材料/分组 CRUD、依赖图失效。
 *
 * 每个用例都用一份**可派生的完整文档**（构件引用齐全的截面/材料），
 * 这样依赖图的 `member → element → result` 边是真实建起来的，
 * 而不是靠"派生失败就跳过"蒙混过去。
 */

const COLUMN_SECTION: FrameSectionDef = {
  id: 4,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const BEAM_SECTION: FrameSectionDef = {
  id: 5,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const C30: MaterialDef = { id: 6, name: 'C30', kind: 'concrete', E: 3.0e10 }

function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '门式刚架',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: ['multistory'],
    codes: ['GB50010-2010'],
    nextId: 9,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 4,
        materialId: 6,
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'C2',
        sectionId: 4,
        materialId: 6,
        points: [
          [6, 0, 0],
          [6, 4, 0],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        name: 'B1',
        sectionId: 5,
        materialId: 6,
        points: [
          [0, 4, 0],
          [6, 4, 0],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [
      { id: 7, kind: 'storey', name: '首层', order: 0, attributes: {} },
      { id: 8, kind: 'storey', name: '二层', parentId: 7, order: 4, attributes: {} },
    ],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
}

function createStore(): StructModelStore {
  return StructModelStore.from(baseDocument())
}

/** 一个只有单条线荷载的样式（id 由仓库分配）。 */
function newPattern(name = '恒载样式'): Omit<LoadPattern, 'id'> {
  return {
    name,
    kind: 'dead',
    loads: [{ kind: 'line', member: 3, direction: 'local-z', q: -30_000 }],
  }
}

/** 引用给定**样式名**的线性静力工况（v4 按名字引用，没有实体 id）。 */
function newCase(
  name: string,
  patternNames: readonly string[],
  factors: readonly number[] = [],
): DocumentLoadCase {
  return {
    name,
    type: 'linear-static',
    loads: patternNames.map((pattern, index) => ({
      pattern,
      ...(factors[index] === undefined ? {} : { factor: factors[index] }),
    })),
    spec: { type: 'linear-static' },
  }
}

/** 一份与文档无关的新截面定义（id 由仓库分配）。 */
function newSection(name = '新截面'): Omit<FrameSectionDef, 'id'> {
  return { name, shape: 'rect', params: { b: 0.2, h: 0.4 } }
}

/** 一份与文档无关的新构件定义（id 由仓库分配）；默认一根落在屋面层的新梁。 */
function newMember(
  overrides: Partial<Omit<DocumentMember, 'id'>> = {},
): Omit<DocumentMember, 'id'> {
  return {
    kind: 'frame',
    name: '新梁',
    sectionId: 5,
    materialId: 6,
    points: [
      [0, 0, 4],
      [6, 0, 4],
    ],
    ...overrides,
  }
}

/** 一份与文档无关的新支座定义（id 由仓库分配）；默认固定端。 */
function newSupport(overrides: Partial<Omit<Support, 'id'>> = {}): Omit<Support, 'id'> {
  return {
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'fixed',
    ...overrides,
  }
}

/** 取出一次调用的错误消息；没有抛错时返回空串（用于断言消息内容）。 */
function errorMessage(run: () => void): string {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

/** IR 的 `restraints` 是可选字段；派生当前总会给出，这里收窄供断言使用。 */
function restraintsOf(derived: DerivationResult): readonly Restraint[] {
  return derived.model.restraints ?? []
}

test('往返：from(JSON 往返后的 snapshot) 与原仓库等价', () => {
  const store = createStore()
  const snapshot = store.snapshot()

  // 只比"同一对象自己"会恒真：把 snapshot 改成夹带 IR 也测不出来。
  // 走一遍 JSON 文本（存盘的真实形态）再打开。
  const wire: unknown = JSON.parse(JSON.stringify(snapshot))
  const reopened = StructModelStore.from(wire)

  assert.deepEqual(reopened.snapshot(), JSON.parse(JSON.stringify(snapshot)))
  assert.notEqual(store.snapshot(), store.snapshot(), 'snapshot 必须返回新对象，而不是内部引用')
})

test('往返：派生不写回文档，二次 snapshot 完全一致', () => {
  const store = createStore()
  const before = store.snapshot()

  store.derive()
  const after = store.snapshot()

  assert.deepEqual(after, before, '派生是纯计算，快照不得变化')
  assert.equal(store.derived?.model.elements.length, 3)
})

test('打开：v5 文档自动迁移到 v6（sections → 两个集合，id 不变）', () => {
  const current = baseDocument()
  const { frameSections, surfaceSections, ...rest } = current
  const legacy = {
    ...rest,
    formatVersion: 5,
    nextId: 13,
    sections: [
      ...frameSections,
      // 一条旧面截面（v5 用可选 kind 表达，迁移按 kind 拆走）。
      { id: 12, name: '板 t=200', kind: 'surface', shape: 'rect', params: { thickness: 0.2 } },
    ],
  }
  const result = StructModelStore.open(legacy as unknown as ProjectDocument)
  const snapshot = result.store.snapshot()
  assert.equal(snapshot.formatVersion, FORMAT_VERSION)
  assert.equal(snapshot.frameSections.length, frameSections.length)
  assert.deepEqual(
    snapshot.frameSections.map((section) => section.id),
    frameSections.map((section) => section.id),
    'v5 → v6 不改框架截面 id',
  )
  assert.deepEqual(snapshot.surfaceSections, [{ id: 12, name: '板 t=200', params: { thickness: 0.2 } }])
  assert.equal('sections' in snapshot, false, '迁移后不再有 sections')
  assert.ok(
    result.issues.some((issue) => issue.code === 'document-migrated'),
    '自动迁移要暴露汇总 issue',
  )
})

test('往返：snapshot 只含文档字段，不含 IR / 结果 / 派生缓存', () => {
  const store = createStore()
  store.derive()

  const snapshot = store.snapshot()
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'analysisConfig',
    'codes',
    'conventions',
    'formatVersion',
    'frameSections',
    'groups',
    'guid',
    'loadCases',
    'loadCombinations',
    'materials',
    'members',
    'name',
    'nextId',
    'patterns',
    'specializations',
    'supports',
    'surfaceSections',
    'units',
  ])
  // 结果与派生缓存不进文档（ADR-0017 §一）。
  for (const forbidden of ['derived', 'ir', 'results', 'analysisModel']) {
    assert.equal(forbidden in snapshot, false, `文档快照不得含 ${forbidden}`)
  }
})

test('新建：StructModel 补齐文档默认值，nextId 顶到现有最大 id + 1', () => {
  const source = baseDocument()
  const store = new StructModelStore({
    name: '新建工程',
    members: source.members,
    frameSections: source.frameSections,
    materials: source.materials,
  })
  const snapshot = store.snapshot()

  assert.equal(snapshot.formatVersion, FORMAT_VERSION)
  assert.equal(snapshot.units, 'SI')
  assert.equal(snapshot.conventions, CONVENTIONS)
  assert.equal(snapshot.guid.length, 22, '新建文档会生成一个 IFC GlobalId')
  assert.equal(snapshot.nextId, 7, 'max(members 1–3, sections 4–5, material 6) + 1')
  assert.deepEqual(snapshot.groups, [])
  assert.deepEqual(snapshot.supports, [])
  // v4 的 analysisConfig 只剩与具体分析无关的公共设置（类型随工况走）。
  assert.deepEqual(snapshot.analysisConfig, {
    discretization: {},
    assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
  })
})

test('新建：显式给出的 nextId / guid 不被补齐逻辑覆盖', () => {
  const source = baseDocument()
  const store = new StructModelStore({
    name: '带身份的新建',
    members: source.members,
    frameSections: source.frameSections,
    materials: source.materials,
    // 故意高于 max+1：调用方可能保留了更大的高水位。
    nextId: 100,
    guid: source.guid,
  })
  const snapshot = store.snapshot()

  assert.equal(snapshot.guid, source.guid)
  assert.equal(snapshot.nextId, 100)
})

test('往返：from 原样保留 guid / nextId / 约定 / 特化 / 规范 / 分析设置', () => {
  const original = baseDocument()
  const snapshot = StructModelStore.from(original).snapshot()

  assert.equal(snapshot.guid, original.guid)
  assert.equal(snapshot.nextId, 9)
  assert.equal(snapshot.conventions, CONVENTIONS)
  assert.deepEqual(snapshot.specializations, ['multistory'])
  assert.deepEqual(snapshot.codes, ['GB50010-2010'])
  assert.deepEqual(snapshot.analysisConfig, original.analysisConfig)
})

test('id：新建截面从 nextId 发号并推进计数器', () => {
  const store = createStore()
  const id = store.addFrameSection(newSection())

  assert.equal(id, 9)
  assert.equal(store.getFrameSection(9)?.name, '新截面')
  assert.equal(store.snapshot().nextId, 10)
})

test('id：删除实体不回退 nextId，已删除的编号不再复用', () => {
  const store = createStore()
  const first = store.addFrameSection(newSection())
  store.removeFrameSection(first)

  assert.equal(store.snapshot().nextId, 10, '删除不得回退高水位')

  const second = store.addFrameSection(newSection())
  assert.equal(second, 10, '下一次分配必须越过已删除的编号')
  assert.equal(store.getFrameSection(9), undefined)
})

test('id：跨类实体共用同一条高水位，不会撞号', () => {
  const store = createStore()
  const sectionId = store.addFrameSection(newSection())
  const materialId = store.addMaterial({ name: 'C35', kind: 'concrete', E: 3.15e10 })
  const groupId = store.addGroup({ kind: 'storey', name: '三层', attributes: {} })

  assert.deepEqual([sectionId, materialId, groupId], [9, 10, 11])
  assert.equal(store.snapshot().nextId, 12)
})

test('id：撤销"新建"会把 nextId 一并退回，重做得到同一个 id', () => {
  const store = createStore()
  const id = store.addFrameSection(newSection())
  assert.equal(store.snapshot().nextId, 10)

  assert.equal(store.undo(), true)
  assert.equal(store.getFrameSection(id), undefined)
  assert.equal(store.snapshot().nextId, 9, '撤销一次创建应恢复创建前的状态')

  assert.equal(store.redo(), true)
  assert.ok(store.getFrameSection(id), '重做必须恢复同一个 id，而不是重新发号')
  assert.equal(store.snapshot().nextId, 10)
})

test('编辑：改截面定义可撤销', () => {
  const store = createStore()
  const before = store.getFrameSection(5)!

  store.updateFrameSection(5, { name: '梁 300×800', shape: 'rect', params: { b: 0.3, h: 0.8 } })
  assert.deepEqual(store.getFrameSection(5)?.params, { b: 0.3, h: 0.8 })

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getFrameSection(5), before)
})

test('编辑：改分析设置可撤销（只换 analysisConfig，不动其它字段）', () => {
  const store = createStore()
  const before = store.snapshot()
  const next = {
    ...before.analysisConfig,
    type: 'modal' as const,
    modal: { numModes: 6 },
  }

  store.setAnalysisConfig(next)
  const after = store.snapshot()
  assert.deepEqual(after.analysisConfig, next)
  assert.equal(after.members.length, before.members.length, '改分析设置不应碰构件')
  assert.equal(after.guid, before.guid)

  assert.equal(store.undo(), true)
  assert.deepEqual(store.snapshot().analysisConfig, before.analysisConfig)
  assert.equal(store.redo(), true)
  assert.deepEqual(store.snapshot().analysisConfig, next)
})

test('编辑：删截面定义可撤销（未被引用时）', () => {
  const store = createStore()
  const id = store.addFrameSection(newSection())
  const count = store.frameSections().length

  store.removeFrameSection(id)
  assert.equal(store.frameSections().length, count - 1)

  assert.equal(store.undo(), true)
  assert.equal(store.frameSections().length, count)
  assert.ok(store.getFrameSection(id))
})

test('编辑：材料增删改都可撤销', () => {
  const store = createStore()
  const id = store.addMaterial({ name: 'C35', kind: 'concrete', E: 3.15e10 })
  assert.ok(store.getMaterial(id))

  store.updateMaterial(id, { name: 'C40', kind: 'concrete', E: 3.25e10 })
  assert.equal(store.getMaterial(id)?.name, 'C40')

  store.undo()
  assert.equal(store.getMaterial(id)?.name, 'C35')

  store.removeMaterial(id)
  assert.equal(store.getMaterial(id), undefined)

  store.undo()
  assert.ok(store.getMaterial(id))
})

test('编辑：分组增删改都可撤销', () => {
  const store = createStore()
  const id = store.addGroup({ kind: 'storey', name: '三层', parentId: 7, attributes: { level: 8 } })
  assert.equal(store.getGroup(id)?.parentId, 7)

  store.updateGroup(id, { kind: 'storey', name: '屋面', parentId: 8, attributes: { level: 8 } })
  assert.equal(store.getGroup(id)?.name, '屋面')

  store.undo()
  assert.equal(store.getGroup(id)?.name, '三层')

  store.removeGroup(id)
  assert.equal(store.getGroup(id), undefined)

  store.undo()
  assert.ok(store.getGroup(id))
})

test('编辑：改构件截面引用可撤销，且只失效该构件', () => {
  const store = createStore()
  const sectionId = store.addFrameSection(newSection())
  store.clearInvalidation()

  store.setSection(1, sectionId)
  assert.equal(store.get(1)?.sectionId, sectionId)

  const affected = store.affected()
  assert.deepEqual(affected, [NODES.member(1), NODES.element(1), NODES.result])
  assert.ok(!affected.includes(NODES.element(2)), '柱 2 的单元不应失效')
  assert.ok(!affected.includes(NODES.element(3)), '梁的单元不应失效')

  store.undo()
  assert.equal(store.get(1)?.sectionId, 4)
})

test('编辑：改构件材料引用可撤销', () => {
  const store = createStore()
  const materialId = store.addMaterial({ name: 'C35', kind: 'concrete', E: 3.15e10 })

  store.setMaterial(1, materialId)
  assert.equal(store.get(1)?.materialId, materialId)

  store.undo()
  assert.equal(store.get(1)?.materialId, 6)
})

test('编辑：引用不存在的截面/材料时显式失败，不写坏引用', () => {
  const store = createStore()
  assert.throws(() => store.setSection(1, 999), /不存在的框架截面 999/)
  assert.throws(() => store.setMaterial(1, 999), /不存在的材料 999/)
  assert.equal(store.get(1)?.sectionId, 4, '失败不得改动构件')
  assert.equal(store.get(1)?.materialId, 6)
})

test('删除：仍被构件引用的截面拒绝删除，错误可操作', () => {
  const store = createStore()
  const count = store.frameSections().length

  assert.throws(() => store.removeFrameSection(5), /仍被 1 个构件引用：3（B1）/)
  assert.match(
    (() => {
      try {
        store.removeFrameSection(5)
        return ''
      } catch (error) {
        return (error as Error).message
      }
    })(),
    /先把这些构件的 sectionId 改到别的截面或清除/,
  )
  assert.equal(store.frameSections().length, count, '拒绝删除后定义必须原样保留')
  assert.equal(store.getFrameSection(5)?.id, 5)
})

test('删除：仍被构件引用的材料拒绝删除，错误可操作', () => {
  const store = createStore()

  assert.throws(() => store.removeMaterial(6), /仍被 3 个构件引用/)
  assert.equal(store.getMaterial(6)?.id, 6)
  assert.throws(
    () => store.removeMaterial(6),
    /先把这些构件的 materialId 改到别的材料或清除/,
  )
})

test('删除：仍有子分组的分组拒绝删除', () => {
  const store = createStore()

  assert.throws(() => store.removeGroup(7), /仍有子分组：8（二层）/)
  assert.ok(store.getGroup(7))
})

test('编辑：把父分组改成自己的后代时显式失败，不成环', () => {
  const store = createStore()

  assert.throws(
    () =>
      store.updateGroup(7, { kind: 'storey', name: '首层', parentId: 8, attributes: {} }),
    /会形成环/,
  )
  assert.equal(store.getGroup(7)?.parentId, undefined, '失败不得改动分组')
})

test('编辑：父分组不存在时拒绝新建/修改', () => {
  const store = createStore()

  assert.throws(
    () => store.addGroup({ kind: 'storey', name: '孤层', parentId: 999, attributes: {} }),
    /父分组 999 不存在/,
  )
  assert.throws(
    () => store.updateGroup(8, { kind: 'storey', name: '二层', parentId: 999, attributes: {} }),
    /父分组 999 不存在/,
  )
})

test('依赖图：改截面使引用它的构件 → 单元 → 结果失效', () => {
  const store = createStore()
  store.clearInvalidation()

  store.updateFrameSection(5, { name: '梁 300×800', shape: 'rect', params: { b: 0.3, h: 0.8 } })

  const affected = store.affected()
  assert.ok(affected.includes(NODES.member(3)))
  assert.ok(affected.includes(NODES.element(3)))
  assert.equal(affected.at(-1), NODES.result, '结果必须排在最后（拓扑序）')
  assert.ok(!affected.includes(NODES.element(1)), '未被引用的柱不应失效')
})

test('依赖图：改材料使引用它的全部构件与结果失效', () => {
  const store = createStore()
  store.clearInvalidation()

  store.updateMaterial(6, { ...C30, E: 3.5e10 })

  const affected = store.affected()
  for (const id of [1, 2, 3]) {
    assert.ok(affected.includes(NODES.member(id)), `构件 ${id} 应失效`)
  }
  assert.ok(affected.includes(NODES.result))
})

test('依赖图：改材料后重新派生会用到新的 E', () => {
  const store = createStore()
  assert.equal(store.derive().model.elements[0]!.props?.['E'], 3.0e10)

  store.updateMaterial(6, { ...C30, E: 3.5e10 })

  assert.equal(store.derive().model.elements[0]!.props?.['E'], 3.5e10)
})

test('往返：编辑之后 from(snapshot) 仍等价，nextId 继续生效', () => {
  const store = createStore()
  const sectionId = store.addFrameSection(newSection())
  store.updateFrameSection(sectionId, { name: '改名截面', shape: 'rect', params: { b: 0.25, h: 0.5 } })
  store.addGroup({ kind: 'span', name: '第一跨', attributes: {} })

  const snapshot = store.snapshot()
  const reopened = StructModelStore.from(snapshot)

  assert.deepEqual(reopened.snapshot(), snapshot)
  const next = reopened.addFrameSection(newSection('再新建'))
  assert.equal(next, snapshot.nextId, '重开后的分配应接着持久化的 nextId')
})

test('打开：拒绝不支持的 formatVersion（带实际值与期望值）', () => {
  const source = baseDocument()
  for (const bad of [1, 999, '2']) {
    assert.throws(
      () => StructModelStore.from({ ...source, formatVersion: bad }),
      new RegExp(`format-version-unsupported: 文档格式版本 .*${String(bad)}.*不受支持`),
    )
  }
})

test('打开：拒绝非 SI 单位，避免按 SI 静默算错 1000 倍', () => {
  const source = baseDocument()
  for (const bad of ['mm', 'kN-mm']) {
    assert.throws(
      () => StructModelStore.from({ ...source, units: bad }),
      /units-unsupported: 文档单位制为 ".*"，文档层只接受 SI/,
    )
  }
})

test('打开：非对象根 / 缺字段给出可操作错误，不是原生 TypeError', () => {
  for (const bad of [null, undefined, 5, 'doc', []]) {
    assert.throws(
      () => StructModelStore.from(bad),
      /document-malformed: 文档根必须是对象/,
    )
  }
  assert.throws(() => StructModelStore.from({}), /format-version-unsupported/)
  assert.throws(
    () => StructModelStore.from({ formatVersion: FORMAT_VERSION, units: 'SI' }),
    /document-malformed: 文档字段 members 必须是数组/,
  )
})

test('打开：顶层集合不是数组时拒绝并指出字段名', () => {
  const source = baseDocument()
  assert.throws(
    () => StructModelStore.from({ ...source, members: null }),
    /document-malformed: 文档字段 members 必须是数组/,
  )
  assert.throws(
    () => StructModelStore.from({ ...source, frameSections: {} }),
    /document-malformed: 文档字段 frameSections 必须是数组/,
  )
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        members: [{ ...source.members[0]!, points: null }],
      }),
    /points 必须是数组/,
  )
})

test('打开：重复 id 拒绝打开，消息列出 validateProjectDocument 的 code', () => {
  const source = baseDocument()
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        // 同一个截面 id 5 出现两次：updateSection(5) 会同时改两条。
        frameSections: [...source.frameSections, { ...BEAM_SECTION }],
        surfaceSections: [],
      }),
    /section-duplicate: 框架截面 id 重复: 5/,
  )
})

test('打开：多个 error 一次性列出，而不是只报第一个', () => {
  const source = baseDocument()
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        nextId: 1,
        frameSections: [...source.frameSections, { ...BEAM_SECTION }],
        surfaceSections: [],
      }),
    (error: unknown) => {
      const message = (error as Error).message
      assert.match(message, /section-duplicate/)
      assert.match(message, /next-id-too-small/)
      return true
    },
  )
})

test('打开：nextId 不大于现有最大 id 时拒绝，避免发出撞号的新实体', () => {
  const source = baseDocument()
  assert.throws(
    () => StructModelStore.from({ ...source, nextId: 1 }),
    /next-id-too-small/,
  )
})

test('打开：悬空截面/材料引用拒绝打开', () => {
  const source = baseDocument()
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        members: [{ ...source.members[0]!, sectionId: 999 }],
      }),
    /frame-section-missing/,
  )
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        members: [{ ...source.members[0]!, materialId: 999 }],
      }),
    /material-missing/,
  )
})

test('打开：缺特化插件只是 warning，不阻止打开（ADR-0017 §五）', () => {
  const source = baseDocument()
  // 项目声明的 multistory 未装配、分组种类未注册，都应是 warning。
  const store = StructModelStore.from(source)
  assert.ok(store.getGroup(7), '数据仍可只读查看')
})

test('新建：显式传入过小的 nextId 时，add* 拒绝发号而不是撞号', () => {
  const source = baseDocument()
  const store = new StructModelStore({
    name: '坏水位',
    members: source.members,
    frameSections: source.frameSections,
    materials: source.materials,
    nextId: 1,
  })
  const expected = /nextId=1 不大于现有最大实体 id 6.*nextId 提到 7 以上/
  assert.throws(() => store.addFrameSection(newSection()), expected)
  assert.throws(
    () => store.addMaterial({ name: 'C35', kind: 'concrete', E: 3.15e10 }),
    expected,
  )
  assert.throws(
    () => store.addGroup({ kind: 'storey', name: '三层', attributes: {} }),
    expected,
  )
})

test('新建：members 不是数组时抛可操作错误（maxEntityId 守卫）', () => {
  assert.throws(
    () => new StructModelStore({ name: '坏模型', members: null } as unknown as StructModel),
    /document-malformed: 文档字段 members 必须是数组/,
  )
  assert.throws(
    () => new StructModelStore(null as unknown as StructModel),
    /document-malformed: 工程模型必须是对象/,
  )
})

test('依赖图：构造时派生失败不留下永久零边，修好后重新派生会重建失效链', () => {
  const store = new StructModelStore({
    name: '带悬空引用',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 999, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  })
  assert.throws(() => store.derive(), /不存在的框架截面 999/)
  assert.equal(store.graph.size, 0, '派生失败时依赖图为空——但不应是永久状态')

  store.setSection(1, 5)
  store.clearInvalidation()
  assert.equal(store.derive().model.elements.length, 1)
  assert.ok(store.graph.size > 0, '成功派生必须重建 member → element → result 的边')

  store.clearInvalidation()
  store.updateFrameSection(5, { name: '梁 300×800', shape: 'rect', params: { b: 0.3, h: 0.8 } })
  assert.equal(store.affected().at(-1), NODES.result)
})

test('仓库：未知构件与未知定义都显式失败', () => {
  const store = createStore()
  assert.throws(() => store.setSection(999, 4), /未知构件: 999/)
  assert.throws(() => store.setMaterial(999, 6), /未知构件: 999/)
  assert.throws(() => store.updateFrameSection(999, newSection('x')), /未知框架截面: 999/)
  assert.throws(() => store.updateMaterial(999, C30), /未知材料: 999/)
  assert.throws(() => store.removeGroup(999), /未知分组: 999/)
})


/* ─────────────────── 荷载样式 / 工况 / 组合 CRUD（v2） ─────────────────── */

test('荷载样式：新建从 nextId 发号，snapshot 带 patterns，撤销时 id 一并退回', () => {
  const store = createStore()
  const patternId = store.addPattern(newPattern())

  assert.equal(patternId, 9)
  assert.equal(store.getPattern(9)?.name, '恒载样式')
  assert.deepEqual(store.patterns().map((pattern) => pattern.id), [9])
  assert.equal(store.snapshot().nextId, 10)

  assert.equal(store.undo(), true)
  assert.equal(store.getPattern(9), undefined)
  assert.equal(store.snapshot().nextId, 9)

  assert.equal(store.redo(), true)
  assert.equal(store.getPattern(9)?.id, 9)
})

test('荷载样式：整体替换可撤销，改的是同一批荷载的共享定义', () => {
  const store = createStore()
  const id = store.addPattern(newPattern())
  const before = store.getPattern(id)!
  const q = (before.loads[0] as { q: number }).q

  store.updatePattern(id, {
    ...newPattern('恒载样式（改）'),
    loads: [{ kind: 'line', member: 3, direction: 'local-z', q: q * 2 }],
  })
  assert.equal(store.getPattern(id)?.name, '恒载样式（改）')
  assert.equal((store.getPattern(id)?.loads[0] as { q: number }).q, q * 2)

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getPattern(id), before)
})

test('新建样式：名字为空 / 自重系数非法在入口就拒绝写入', () => {
  const store = createStore()

  assert.throws(() => store.addPattern(newPattern('')), /缺少名字/)
  assert.throws(
    () => store.addPattern({ ...newPattern(), selfWeightMultiplier: -1 }),
    /必须是有限且 ≥ 0/,
  )
  assert.throws(
    () => store.addPattern({ ...newPattern(), selfWeightMultiplier: Number.NaN }),
    /必须是有限且 ≥ 0/,
  )
  assert.deepEqual(store.patterns(), [], '拒绝的编辑不得留下任何样式')
})

test('改样式：非法定义拒绝写入，且原定义保持不变', () => {
  const store = createStore()
  const id = store.addPattern(newPattern())
  const before = store.getPattern(id)!

  assert.throws(() => store.updatePattern(id, newPattern('')), /缺少名字/)
  assert.throws(
    () => store.updatePattern(id, { ...newPattern(), selfWeightMultiplier: -1 }),
    /必须是有限且 ≥ 0/,
  )
  assert.deepEqual(store.getPattern(id), before, '失败的编辑不得改动样式')
})

test('未被工况引用的自重样式不阻止打开（自重口径与派生一致）', () => {
  const store = createStore()
  // C30 没有 density；这个自重样式没有被任何工况引用，派生不会施加它。
  const orphanId = store.addPattern({
    ...newPattern('未引用的自重样式'),
    selfWeightMultiplier: 1,
  })

  const reopened = StructModelStore.from(store.snapshot())
  assert.ok(reopened.getPattern(orphanId), '未被引用的自重样式不该让 from() 拒绝打开')
})

test('删除守卫：仍被工况引用的样式拒绝删除并列出工况', () => {
  const store = createStore()
  const patternId = store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式']))

  assert.throws(
    () => store.removePattern(patternId),
    /仍被 1 个荷载工况引用：.*恒载/,
  )
  assert.ok(store.getPattern(patternId), '拒绝删除后样式必须原样保留')

  // 先把工况删掉，才能删样式；删除后撤销要能恢复全部内容。
  store.removeCase('恒载')
  store.removePattern(patternId)
  assert.equal(store.getPattern(patternId), undefined)

  store.undo()
  assert.ok(store.getPattern(patternId), '撤销删除样式必须恢复定义')
  store.undo()
  assert.ok(store.getCase('恒载'), '再撤销一次应恢复工况')
})

test('工况：新建引用样式名，不占 id 计数器，可撤销', () => {
  const store = createStore()
  const beforeNextId = store.snapshot().nextId
  store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式'], [1.2]))

  // v4 的工况按名字识别，**不参与** nextId 发号。
  assert.deepEqual(store.getCase('恒载')?.loads, [{ pattern: '恒载样式', factor: 1.2 }])
  assert.equal(store.snapshot().nextId, beforeNextId + 1, '只有样式占用了一个 id')

  store.undo()
  assert.equal(store.getCase('恒载'), undefined)
})

test('工况：引用不存在的样式 / 系数为 0 / 重复引用都拒绝写入', () => {
  const store = createStore()
  store.addPattern(newPattern())

  assert.throws(
    () => store.addCase(newCase('坏工况', ['不存在的样式'])),
    /不能引用不存在的荷载样式 "不存在的样式"/,
  )
  assert.throws(
    () => store.addCase(newCase('零系数', ['恒载样式'], [0])),
    /参与系数是 0/,
  )
  assert.throws(
    () => store.addCase(newCase('重复引用', ['恒载样式', '恒载样式'])),
    /重复引用样式/,
  )
  assert.throws(() => store.addCase(newCase('空工况', [])), /必须至少引用一个荷载样式/)
  assert.deepEqual(store.cases(), [], '拒绝的编辑不得留下任何工况')
})

test('工况：整体替换可撤销；改名与悬空样式引用都拒绝', () => {
  const store = createStore()
  store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式']))

  store.updateCase('恒载', newCase('恒载', ['恒载样式'], [2]))
  const afterUpdate = store.getCase('恒载')!
  assert.deepEqual(afterUpdate.loads, [{ pattern: '恒载样式', factor: 2 }])

  assert.throws(
    () => store.updateCase('恒载', newCase('恒载', ['不存在的样式'])),
    /不能引用不存在的荷载样式/,
  )
  assert.throws(
    () => store.updateCase('恒载', newCase('改名', ['恒载样式'])),
    /不支持直接改工况名/,
  )
  assert.deepEqual(store.getCase('恒载'), afterUpdate, '失败的编辑不得改动工况')

  store.updateCase('恒载', newCase('恒载', ['恒载样式'], [3]))
  store.undo()
  assert.deepEqual(store.getCase('恒载'), afterUpdate, '撤销恢复上一次成功写入的内容')
})

test('删除守卫：仍被组合 / 其它工况引用的工况拒绝删除并列出引用', () => {
  const store = createStore()
  store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式']))
  store.addCombination({
    name: '基本组合',
    kind: 'linear-add',
    factors: { 恒载: 1.2 },
  })

  assert.throws(
    () => store.removeCase('恒载'),
    /仍被 1 个荷载组合：.*基本组合/,
  )
  assert.ok(store.getCase('恒载'))

  store.removeCombination('基本组合')
  store.removeCase('恒载')
  assert.equal(store.getCase('恒载'), undefined)

  store.undo()
  assert.ok(store.getCase('恒载'), '撤销删除工况必须恢复它')
  store.undo()
  assert.ok(store.getCombination('基本组合'), '再撤销一次应恢复组合')
})

test('组合：增删改都可撤销，引用悬空工况 / 非有限系数 / 空分项都拒绝', () => {
  const store = createStore()
  store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式']))

  assert.throws(
    () => store.addCombination({ name: '坏组合', kind: 'linear-add', factors: { 不存在: 1 } }),
    /不存在的荷载工况 "不存在"/,
  )
  assert.throws(
    () =>
      store.addCombination({
        name: '坏组合',
        kind: 'linear-add',
        factors: { 恒载: Number.NaN },
      }),
    /不是有限数值/,
  )
  assert.throws(
    () => store.addCombination({ name: '空组合', kind: 'linear-add', factors: {} }),
    /必须至少有一个工况分项/,
  )

  store.addCombination({ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2 } })
  assert.deepEqual(store.getCombination('基本组合')?.factors, { 恒载: 1.2 })

  store.updateCombination('基本组合', {
    name: '标准组合',
    kind: 'linear-add',
    factors: { 恒载: 1 },
  })
  assert.equal(store.getCombination('标准组合')?.name, '标准组合')
  assert.equal(store.getCombination('基本组合'), undefined, '改名后旧名字不再存在')

  store.undo()
  assert.deepEqual(store.getCombination('基本组合')?.factors, { 恒载: 1.2 })

  store.removeCombination('基本组合')
  assert.equal(store.getCombination('基本组合'), undefined)
  store.undo()
  assert.ok(store.getCombination('基本组合'))
})

test('依赖图：样式/工况/组合的编辑让结果失效（荷载层不在 member → element 链上）', () => {
  const store = createStore()
  const patternId = store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式']))
  store.clearInvalidation()
  store.addCombination({ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2 } })
  assert.deepEqual(store.affected(), [NODES.result], '组合变化必须让结果失效')

  store.clearInvalidation()
  store.updatePattern(patternId, newPattern())
  assert.deepEqual(store.affected(), [NODES.result])

  store.clearInvalidation()
  store.updateCase('恒载', newCase('恒载', ['恒载样式'], [2]))
  assert.deepEqual(store.affected(), [NODES.result])
})

test('往返：带 patterns / cases / combinations 的 snapshot 经 JSON 往返后 from 仍等价', () => {
  const store = createStore()
  store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式'], [1.2]))
  store.addCombination({ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.35 } })

  const snapshot = store.snapshot()
  assert.equal(snapshot.patterns.length, 1)
  assert.equal(snapshot.loadCases.length, 1)

  const wire: unknown = JSON.parse(JSON.stringify(snapshot))
  const reopened = StructModelStore.from(wire)

  assert.deepEqual(reopened.snapshot(), JSON.parse(JSON.stringify(snapshot)))
  assert.deepEqual(reopened.patterns(), snapshot.patterns)
  assert.deepEqual(reopened.cases(), snapshot.loadCases)
  assert.deepEqual(reopened.combinations(), snapshot.loadCombinations)
})

test('往返：改样式后重新派生，工况展开出的 IR 荷载随之变化', () => {
  const store = createStore()
  const patternId = store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式']))
  const before = store.derive().model.cases?.[0]?.elementLoads?.[0]?.components?.[2]
  assert.equal(before, -30_000)

  store.updatePattern(patternId, {
    ...newPattern(),
    loads: [{ kind: 'line', member: 3, direction: 'local-z', q: -60_000 }],
  })
  const after = store.derive().model.cases?.[0]?.elementLoads?.[0]?.components?.[2]
  assert.equal(after, -60_000, '改样式必须改变引用它的工况派生结果')
})

/* ───────────────────────────── 构件 CRUD ───────────────────────────── */

test('构件：新建从 nextId 发号，撤销退回计数器，重做复用同一个 id', () => {
  const store = createStore()
  const id = store.addMember(newMember())

  assert.equal(id, 9)
  assert.equal(store.get(id)?.name, '新梁')
  assert.equal(store.members().length, 4)
  assert.equal(store.snapshot().nextId, 10)

  assert.equal(store.undo(), true)
  assert.equal(store.get(id), undefined)
  assert.equal(store.snapshot().nextId, 9, '撤销一次创建应恢复创建前的计数器')

  assert.equal(store.redo(), true)
  assert.equal(store.get(id)?.id, id, '重做必须恢复同一个 id，而不是重新发号')
  assert.equal(store.snapshot().nextId, 10)
})

test('构件：整体替换几何可撤销，撤销后逐字段恢复', () => {
  const store = createStore()
  const before = store.get(1)!

  store.updateMember(1, {
    ...before,
    name: 'C1 加高',
    points: [
      [0, 0, 0],
      [0, 5, 0],
    ],
  })
  assert.equal(store.get(1)?.name, 'C1 加高')
  assert.deepEqual(store.get(1)?.points, [
    [0, 0, 0],
    [0, 5, 0],
  ])

  assert.equal(store.undo(), true)
  assert.deepEqual(store.get(1), before)
})

test('构件：patch 模式只覆盖给出的键，beta/offsets 不被静默抹掉', () => {
  const store = createStore()
  // 先写入一份带转角与偏心的构件（模拟导入文档 / 手工编辑）。
  store.updateMember(1, {
    ...store.get(1)!,
    beta: 0.5236,
    offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] },
  })
  const withOrientation = store.get(1)!
  assert.equal(withOrientation.beta, 0.5236)
  assert.deepEqual(withOrientation.offsets, { i: [0.1, 0, 0], j: [0, 0.2, 0] })

  // 界面"只改截面"：补丁里没有 beta / offsets。
  store.updateMember(1, { sectionId: 5 }, 'patch')
  const patched = store.get(1)!
  assert.equal(patched.sectionId, 5)
  // 逐位相等（不是"差不多"）：这正是数据丢失 bug 的判别断言。
  assert.equal(patched.beta, 0.5236)
  assert.deepEqual(patched.offsets, { i: [0.1, 0, 0], j: [0, 0.2, 0] })
  assert.equal(patched.kind, withOrientation.kind)
  assert.deepEqual(patched.points, withOrientation.points)
  assert.equal(patched.name, withOrientation.name)

  // 一次撤销回到 patch 之前（仍带着 beta/offsets），再撤销才回到最初。
  assert.equal(store.undo(), true)
  assert.deepEqual(store.get(1), withOrientation)
  assert.equal(store.undo(), true)
  assert.equal(store.get(1)?.beta, undefined)
  assert.equal(store.get(1)?.offsets, undefined)
})

test('构件：patch 模式显式 undefined 删除可选键（不留值为 undefined 的键）', () => {
  const store = createStore()
  store.updateMember(1, {
    ...store.get(1)!,
    beta: 0.1,
    offsets: { i: [0, 0.1, 0] },
    name: 'C1 改名',
  })

  store.updateMember(1, { beta: undefined, offsets: undefined, name: undefined }, 'patch')
  const after = store.get(1)!
  assert.equal(Object.prototype.hasOwnProperty.call(after, 'beta'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(after, 'offsets'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(after, 'name'), false)
  // 其余字段还在。
  assert.equal(after.kind, 'frame')
  assert.deepEqual(after.points, [
    [0, 0, 0],
    [0, 4, 0],
  ])
})

test('构件：patch 模式合并后仍走入口守卫，非法引用拒绝且不改文档', () => {
  const store = createStore()
  const before = store.get(1)!
  assert.throws(
    () => store.updateMember(1, { sectionId: 999 }, 'patch'),
    /不存在的框架截面 999/,
  )
  assert.deepEqual(store.get(1), before)
  // 补丁给出非法几何同样被合并后的守卫拦住。
  assert.throws(
    () => store.updateMember(1, { points: [[0, 0, 0]] }, 'patch'),
    /至少需要 2 个控制点/,
  )
  assert.deepEqual(store.get(1), before)
})

test('批量更新构件：N 个构件共用一个撤销步，撤销后逐字段恢复（含 plasticHinge）', () => {
  const store = createStore()
  const before1 = store.get(1)!
  const before3 = store.get(3)!
  const commandsBefore = store.commands.size

  store.updateMembers([
    {
      id: 1,
      definition: {
        ...before1,
        plasticHinge: { i: { my: 1e5, mz: 2e4 }, j: { my: 1e5, mz: 2e4 } },
      },
    },
    {
      id: 3,
      definition: {
        ...before3,
        plasticHinge: { i: { my: 3e5, mz: 4e4 }, alpha: 0.02 },
      },
    },
  ])

  assert.equal(store.commands.size, commandsBefore + 1, '一批更新只占一个撤销步')
  assert.deepEqual(store.get(1)?.plasticHinge, {
    i: { my: 1e5, mz: 2e4 },
    j: { my: 1e5, mz: 2e4 },
  })
  assert.deepEqual(store.get(3)?.plasticHinge, { i: { my: 3e5, mz: 4e4 }, alpha: 0.02 })
  assert.deepEqual(store.get(2), { ...before1, id: 2, name: 'C2', points: [[6, 0, 0], [6, 4, 0]] }, '未更新的构件不动')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.get(1), before1, '撤销后 plasticHinge 整键消失，而不是留一个空对象')
  assert.deepEqual(store.get(3), before3)
})

test('批量更新构件：重复 id / 未知构件 / 非法定义一次列全，一条都不写、不占撤销步', () => {
  const store = createStore()
  const before1 = store.get(1)!
  const before3 = store.get(3)!
  const commandsBefore = store.commands.size

  const message = errorMessage(() =>
    store.updateMembers([
      { id: 1, definition: { ...before1, sectionId: 999 } },
      { id: 1, definition: before1 },
      { id: 99, definition: before1 },
    ]),
  )
  assert.match(message, /批量更新构件被拒绝（3 项问题，一条都没有写入）/)
  assert.match(message, /updates\[0\]\.definition 非法：.*不存在的框架截面 999/)
  assert.match(message, /updates\[1\]\.id=1 与同一批的另一条重复/)
  assert.match(message, /updates\[2\]\.id=99 在文档里找不到对应构件/)

  assert.equal(store.commands.size, commandsBefore, '失败的批量不占撤销步')
  assert.deepEqual(store.get(1), before1, '拒绝的批量不得改任何构件')
  assert.deepEqual(store.get(3), before3)
})

test('批量更新构件：空数组被拒绝（不占撤销步），依赖图让结果失效', () => {
  const store = createStore()
  assert.throws(() => store.updateMembers([]), /updates 不能是空数组/)

  const before3 = store.get(3)!
  store.updateMembers([
    {
      id: 3,
      definition: {
        ...before3,
        plasticHinge: { i: { my: 1, mz: 1 } },
      },
    },
  ])
  const affected = store.affected()
  assert.ok(affected.includes(NODES.member(3)), '被改的构件必须进入失效集合')
  assert.ok(affected.includes(NODES.result), '改构件必须让结果过期')
})

test('构件：引用的截面/材料不存在时拒绝写入，失败不改文档', () => {
  const store = createStore()
  const before = store.get(1)!

  assert.throws(() => store.addMember(newMember({ sectionId: 999 })), /不存在的框架截面 999/)
  assert.throws(() => store.addMember(newMember({ materialId: 999 })), /不存在的材料 999/)
  assert.throws(
    () => store.updateMember(1, { ...before, sectionId: 999 }),
    /不存在的框架截面 999/,
  )
  assert.equal(store.members().length, 3, '拒绝的新建不得留下构件')
  assert.deepEqual(store.get(1), before, '拒绝的修改不得改动构件')
})

test('构件几何：控制点不足 / 非 3 分量 / NaN / Infinity 都拒绝', () => {
  const store = createStore()

  assert.throws(
    () => store.addMember(newMember({ points: [[0, 0, 0]] })),
    /至少需要 2 个控制点/,
  )
  assert.throws(
    () =>
      store.addMember(
        newMember({ points: [[0, 0, 0], [1, 0]] as unknown as readonly Point3[] }),
      ),
    /第 2 个控制点必须是 3 个有限数值/,
  )
  assert.throws(
    () =>
      store.addMember(
        newMember({ points: [[0, 0, Number.NaN], [1, 0, 0]] }),
      ),
    /第 1 个控制点必须是 3 个有限数值/,
  )
  assert.throws(
    () =>
      store.addMember(
        newMember({ points: [[0, 0, 0], [Number.POSITIVE_INFINITY, 0, 0]] }),
      ),
    /第 2 个控制点必须是 3 个有限数值/,
  )
  assert.throws(
    () => store.addMember(newMember({ points: null as unknown as readonly Point3[] })),
    /points 必须是控制点数组/,
  )
  assert.equal(store.members().length, 3, '几何非法的新建不得写入')
})

test('构件几何：首尾重合（精确或容差内）拒绝，超过容差才接受', () => {
  const store = createStore()

  assert.throws(
    () =>
      store.addMember(
        newMember({ points: [[1, 2, 3], [1, 2, 3]] }),
      ),
    /在结点合并容差/,
  )
  assert.throws(
    () =>
      store.addMember(
        // 4e-7 m 小于 NODE_SNAP_TOLERANCE（1e-6 m）：派生会把它合并成同一个结点。
        newMember({ points: [[0, 0, 0], [4e-7, 0, 0]] }),
      ),
    /在结点合并容差/,
  )

  const accepted = store.addMember(newMember({ points: [[0, 0, 0], [1e-3, 0, 0]] }))
  assert.ok(store.get(accepted), '超过合并容差的两端点必须允许')
  assert.equal(store.members().length, 4)
})

test('构件：sectionId / materialId 可缺省，派生显式说明缺什么', () => {
  const store = createStore()
  // exactOptionalPropertyTypes 下不能显式传 undefined，用解构真正"省略"这两个键。
  const { sectionId: _sectionId, materialId: _materialId, ...withoutRefs } = newMember()
  const id = store.addMember(withoutRefs)

  assert.ok(store.get(id), '编辑入口只拦引用悬空，不替派生规则要求必须给出截面/材料')
  assert.equal(store.get(id)?.sectionId, undefined)
  assert.throws(() => store.derive(), /构件 9（frame）没有 sectionId/)
})

test('构件：删除未被引用的构件成功可撤销，且不回退 nextId', () => {
  const store = createStore()
  const before = store.get(3)!

  store.removeMember(3)
  assert.equal(store.get(3), undefined)
  assert.equal(store.members().length, 2)
  assert.equal(store.snapshot().nextId, 9, '删除实体不得回退高水位')
  assert.equal(store.derive().model.elements.length, 2, '删构件后派生单元数应减少')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.get(3), before, '撤销删除必须恢复构件的全部字段')
  assert.equal(store.members().length, 3)
})

test('删除构件：被支座引用时拒绝并列出支座 id 与端点', () => {
  const store = createStore()
  const supportId = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 1, end: 'i' } }),
  )

  const message = errorMessage(() => store.removeMember(1))
  assert.match(message, new RegExp(`仍被 1 处引用：支座 ${supportId}（构件 1 的 i 端）`))
  assert.match(message, /请先删除这些支座/)
  assert.ok(store.get(1), '拒绝删除后构件必须原样保留')

  // 先删支座再删构件：走得通，且两者都能撤销恢复。
  store.removeSupport(supportId)
  store.removeMember(1)
  assert.equal(store.get(1), undefined)
  store.undo()
  assert.ok(store.get(1))
})

test('删除构件：被结点/线/面荷载引用时拒绝，消息给出样式名与荷载类型', () => {
  const store = createStore()
  const patternId = store.addPattern({
    name: '恒载样式',
    kind: 'dead',
    loads: [
      { kind: 'nodal', member: 3, end: 'i', components: { fz: -1000 } },
      { kind: 'line', member: 3, direction: 'local-z', q: -30_000 },
      { kind: 'surface', member: 3, direction: 'global-Z', q: -5000 },
    ],
  })

  const message = errorMessage(() => store.removeMember(3))
  assert.match(message, /仍被 3 处引用/)
  assert.match(
    message,
    new RegExp(`荷载样式 恒载样式（id ${patternId}）的结点荷载（i 端）`),
  )
  assert.match(message, /的线荷载/)
  assert.match(message, /的面荷载/)
  assert.ok(store.get(3))
})

test('删除构件：被温度荷载引用时给出"温度荷载"标签，而不是露出原始枚举值', () => {
  const store = createStore()
  const patternId = store.addPattern({
    name: '温度样式',
    kind: 'temperature',
    loads: [{ kind: 'temperature', member: 3, dtUniform: 20 }],
  })

  const message = errorMessage(() => store.removeMember(3))
  assert.match(message, /仍被 1 处引用/)
  assert.match(message, new RegExp(`荷载样式 温度样式（id ${patternId}）的温度荷载`))
  // 回归点：此前 loadKindLabel 没有 temperature 分支，提示里是
  // `种类为 "temperature" 的荷载`——用户读不出这是温度，也不知道该改哪个样式。
  assert.doesNotMatch(message, /种类为 "temperature" 的荷载/)
  assert.ok(store.get(3), '拒绝删除后构件必须原样保留')
})

test('删除构件：未知荷载种类不抛异常，提示保留原始值（畸形文档仍可编辑）', () => {
  // 文档可能来自更新版本或被手工改坏；删除提示不是校验器，不能因此崩掉，
  // 否则用户连"改到别的构件再删"这条路都走不了。
  const store = createStore()
  store.addPattern({
    name: '未知样式',
    kind: 'dead',
    loads: [{ kind: 'seismic', member: 3 }] as unknown as LoadPattern['loads'],
  })

  const message = errorMessage(() => store.removeMember(3))
  assert.match(message, /种类为 "seismic" 的荷载/)
})

test('删除构件：支座与荷载同时引用时一次列全，不只报第一个', () => {
  const store = createStore()
  const supportId = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'pinned' }),
  )
  const patternId = store.addPattern({
    name: '恒载样式',
    kind: 'dead',
    loads: [{ kind: 'line', member: 3, direction: 'local-z', q: -1 }],
  })

  const message = errorMessage(() => store.removeMember(3))
  assert.match(message, /仍被 2 处引用/)
  assert.match(message, new RegExp(`支座 ${supportId}（构件 3 的 j 端）`))
  assert.match(message, new RegExp(`荷载样式 恒载样式（id ${patternId}）的线荷载`))
})

test('依赖图：新建构件后 member → element 边与派生结点/单元数正确', () => {
  const store = createStore()
  const beforeNodes = store.derive().model.nodes.length

  const id = store.addMember(
    newMember({
      points: [
        [0, 0, 4],
        [6, 0, 4],
      ],
    }),
  )

  // 增删构件会让 element id 整体挪位，命令内部必须已经按新映射重建边。
  assert.deepEqual(store.graph.dependents(NODES.member(id)), [NODES.element(4)])

  const derived = store.derive()
  assert.equal(derived.model.nodes.length, beforeNodes + 2, '新构件带来两个新结点')
  assert.equal(derived.model.elements.length, 4)
  assert.deepEqual(derived.memberToElements.get(id), [4])
})

test('依赖图：删除构件后 element 编号重排，图跟着重排而不是指向旧单元', () => {
  const store = createStore()
  store.derive()

  store.removeMember(2)
  // 旧图会留下 member:3 → element:3；删掉 C2 后 B1 实际是 element:2。
  assert.deepEqual(store.graph.dependents(NODES.member(3)), [NODES.element(2)])
  assert.deepEqual(store.derive().memberToElements.get(3), [2])
})

test('依赖图：改构件几何后结果失效，且不波及别的构件', () => {
  const store = createStore()
  store.derive()
  store.clearInvalidation()

  store.updateMember(1, {
    ...store.get(1)!,
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
  })

  const affected = store.affected()
  assert.ok(affected.includes(NODES.member(1)))
  assert.ok(affected.includes(NODES.element(1)))
  assert.equal(affected.at(-1), NODES.result, '结果必须排在最后（拓扑序）')
  assert.ok(!affected.includes(NODES.member(3)), '未改动的梁不应失效')
})

test('依赖图：新建与删除构件都会让结果失效', () => {
  const store = createStore()
  store.derive()
  store.clearInvalidation()

  const added = store.addMember(newMember())
  assert.ok(store.affected().includes(NODES.result), '新增构件必须让结果过期')

  store.clearInvalidation()
  store.removeMember(added)
  assert.ok(store.affected().includes(NODES.result), '删除构件必须让结果过期')
})

test('新建：构件与支座也走同一条 nextId 高水位守卫', () => {
  const source = baseDocument()
  const store = new StructModelStore({
    name: '坏水位',
    members: source.members,
    frameSections: source.frameSections,
    materials: source.materials,
    nextId: 1,
  })
  const expected = /nextId=1 不大于现有最大实体 id 6.*nextId 提到 7 以上/

  assert.throws(() => store.addMember(newMember()), expected)
  assert.throws(() => store.addSupport(newSupport()), expected)
})

/* ───────────────────────────── 支座 CRUD ───────────────────────────── */

test('支座：新建从 nextId 发号，撤销退回计数器，重做复用同一个 id', () => {
  const store = createStore()
  const id = store.addSupport(newSupport())

  assert.equal(id, 9)
  assert.equal(store.getSupport(id)?.preset, 'fixed')
  assert.deepEqual(store.supports().map((support) => support.id), [9])
  assert.equal(store.snapshot().nextId, 10)

  assert.equal(store.undo(), true)
  assert.equal(store.getSupport(id), undefined)
  assert.equal(store.snapshot().nextId, 9)

  assert.equal(store.redo(), true)
  assert.equal(store.getSupport(id)?.id, id)
})

test('支座：未知 preset 拒绝写入，并列出可用值', () => {
  const store = createStore()

  const message = errorMessage(() =>
    store.addSupport(newSupport({ preset: 'clamped' as unknown as SupportPreset })),
  )
  assert.match(message, /预设 "clamped" 不被识别/)
  assert.match(message, /可用值：fixed \/ pinned \/ roller/)
  assert.match(message, /one-way/)
  assert.equal(store.supports().length, 0, '拒绝的新建不得留下支座')
})

test('支座：fixed 与 preset 不一致、越界、非整数都拒绝', () => {
  const store = createStore()

  const mismatch = errorMessage(() =>
    store.addSupport(newSupport({ preset: 'pinned', fixed: 0b111111 })),
  )
  assert.match(mismatch, /按唯一映射应为 7/)
  assert.match(mismatch, /实际 fixed=63/)

  assert.throws(
    () => store.addSupport(newSupport({ preset: 'fixed', fixed: 64 })),
    /超出 6 位范围/,
  )
  assert.throws(
    () => store.addSupport(newSupport({ preset: 'fixed', fixed: 1.5 })),
    /超出 6 位范围/,
  )
  assert.equal(store.supports().length, 0)
})

test('支座：fixed 与 preset 一致时接受，派生 restraints 用该掩码', () => {
  const store = createStore()
  const id = store.addSupport(newSupport({ preset: 'pinned', fixed: 0b111 }))

  assert.equal(store.getSupport(id)?.fixed, 0b111)
  const restraints = restraintsOf(store.derive())
  assert.equal(restraints.length, 1)
  assert.equal(restraints[0]?.fixed, 0b111)
})

test('支座：custom 接受任意掩码，缺 fixed / 空组合拒绝', () => {
  const store = createStore()
  const arbitrary = store.addSupport(
    newSupport({ preset: 'custom', fixed: 0b100001 }),
  )
  assert.equal(store.getSupport(arbitrary)?.fixed, 0b100001)
  assert.equal(restraintsOf(store.derive())[0]?.fixed, 0b100001)

  const missing = errorMessage(() => store.addSupport(newSupport({ preset: 'custom' })))
  assert.match(missing, /没有给出 fixed 掩码/)
  assert.match(missing, /没有预设默认映射/)

  const empty = errorMessage(() =>
    store.addSupport(newSupport({ preset: 'custom', fixed: 0 })),
  )
  assert.match(empty, /fixed=0/)
  assert.match(empty, /空支座/)

  // 自定义弹簧组合（fixed=0 + 正弹簧）合法；同一自由度固定 + 弹簧拒绝。
  const springStore = createStore()
  springStore.addSupport(
    newSupport({ preset: 'custom', fixed: 0, springs: [0, 0, 1e6, 0, 0, 0] }),
  )
  const conflict = errorMessage(() =>
    createStore().addSupport(
      newSupport({ preset: 'custom', fixed: 0b000001, springs: [1e6, 0, 0, 0, 0, 0] }),
    ),
  )
  assert.match(conflict, /自由度 0/)
  assert.match(conflict, /既约束又加弹簧/)
})

test('支座：updateSupport 可把旧预设改成 custom 并保留另一条', () => {
  const store = createStore()
  const firstId = store.addSupport(newSupport({ preset: 'pinned' }))
  const secondId = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'custom', fixed: 0b101 }),
  )
  store.updateSupport(secondId, {
    target: { kind: 'member-end', member: 3, end: 'j' },
    preset: 'custom',
    fixed: 0b010010,
  })
  assert.equal(store.getSupport(secondId)?.fixed, 0b010010)
  assert.equal(store.getSupport(firstId)?.preset, 'pinned')
  assert.equal(store.undo(), true)
  assert.equal(store.getSupport(secondId)?.fixed, 0b101)
})

test('支座：target 只接受存在的构件端点，非法 kind / end / member 都拒绝', () => {
  const store = createStore()

  assert.throws(
    () =>
      store.addSupport(
        newSupport({ target: { kind: 'member-end', member: 999, end: 'i' } }),
      ),
    /锚定在不存在的构件 999/,
  )
  assert.throws(
    () =>
      store.addSupport(
        newSupport({
          target: { kind: 'member-end', member: 1, end: 'k' as unknown as MemberEnd },
        }),
      ),
    /端部 end="k"/,
  )
  assert.throws(
    () =>
      store.addSupport(
        newSupport({ target: { kind: 'joint' } as unknown as Support['target'] }),
      ),
    /只支持 member-end/,
  )
  assert.throws(
    () =>
      store.addSupport(
        newSupport({ target: { kind: 'member-end', member: 0, end: 'i' } }),
      ),
    /不是正整数 id/,
  )
  assert.equal(store.supports().length, 0)
})

test('支座：弹簧刚度必须 6 个非负有限值，spring 预设必须给出', () => {
  const store = createStore()

  assert.throws(
    () =>
      store.addSupport(
        newSupport({ springs: [1, 2, 3, 4, 5] as unknown as SixDof }),
      ),
    /必须是 6 个有限数值/,
  )
  assert.throws(
    () =>
      store.addSupport(
        newSupport({ springs: [1, 2, 3, 4, 5, Number.NaN] as unknown as SixDof }),
      ),
    /必须是 6 个有限数值/,
  )
  assert.throws(
    () =>
      store.addSupport(
        newSupport({ springs: [-1, 0, 0, 0, 0, 0] as unknown as SixDof }),
      ),
    /含负值/,
  )
  assert.throws(
    () => store.addSupport(newSupport({ preset: 'spring' })),
    /必须给出弹簧刚度 springs/,
  )

  const id = store.addSupport(
    newSupport({ preset: 'spring', springs: [1e6, 1e6, 1e6, 0, 0, 0] }),
  )
  const restraints = restraintsOf(store.derive())
  assert.equal(restraints[0]?.fixed, 0)
  assert.deepEqual(restraints[0]?.springs, [1e6, 1e6, 1e6, 0, 0, 0])
  assert.ok(store.getSupport(id))
})

test('支座：不同构件的端点落在同一物理结点时拒绝并列出冲突支座', () => {
  const store = createStore()
  // 柱 C1 的 j 端与梁 B1 的 i 端都是 (0, 4, 0)。
  const first = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 1, end: 'j' } }),
  )

  const message = errorMessage(() =>
    store.addSupport(
      newSupport({ target: { kind: 'member-end', member: 3, end: 'i' }, preset: 'pinned' }),
    ),
  )
  assert.match(message, new RegExp(`上已有支座：支座 ${first}（构件 1 的 j 端）`))
  assert.match(message, /不能再在构件 3 的 i 端加支座/)
  assert.match(message, /ADR-0017 §七/)
  assert.equal(store.supports().length, 1, '冲突的新建不得写入')
})

test('支座：同一构件同一端点重复加支座也拒绝', () => {
  const store = createStore()
  const first = store.addSupport(newSupport())

  const message = errorMessage(() => store.addSupport(newSupport({ preset: 'pinned' })))
  assert.match(message, new RegExp(`上已有支座：支座 ${first}（构件 1 的 i 端）`))
  assert.equal(store.supports().length, 1)
})

test('支座：容差内不同坐标视为同一结点，同样拒绝', () => {
  const store = createStore()
  // 与 C1 的 i 端 (0, 0, 0) 相差 4e-7 m，小于结点合并容差。
  const added = store.addMember(
    newMember({
      points: [
        [4e-7, 0, 0],
        [4e-7, 0, 4],
      ],
    }),
  )
  const first = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: added, end: 'i' } }),
  )

  const message = errorMessage(() => store.addSupport(newSupport({ preset: 'pinned' })))
  assert.match(
    message,
    new RegExp(`上已有支座：支座 ${first}（构件 ${added} 的 i 端）`),
  )
})

test('支座：原地改预设不会与自己冲突，且可撤销', () => {
  const store = createStore()
  const id = store.addSupport(newSupport())
  const before = store.getSupport(id)!

  store.updateSupport(id, newSupport({ preset: 'pinned' }))
  assert.equal(store.getSupport(id)?.preset, 'pinned')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getSupport(id), before)
})

test('支座：改成与已有支座抢同一结点时拒绝，失败不改文档', () => {
  const store = createStore()
  const first = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 1, end: 'j' } }),
  )
  const second = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' }),
  )
  const before = store.getSupport(second)!

  const message = errorMessage(() =>
    store.updateSupport(
      second,
      newSupport({ target: { kind: 'member-end', member: 3, end: 'i' }, preset: 'pinned' }),
    ),
  )
  assert.match(message, new RegExp(`上已有支座：支座 ${first}（构件 1 的 j 端）`))
  assert.deepEqual(store.getSupport(second), before, '失败的修改不得改动支座')
})

test('支座：删除成功可撤销，删除不回退 nextId，未知 id 显式失败', () => {
  const store = createStore()
  const id = store.addSupport(newSupport())
  const before = store.getSupport(id)!

  store.removeSupport(id)
  assert.equal(store.getSupport(id), undefined)
  assert.equal(store.supports().length, 0)
  assert.equal(store.snapshot().nextId, 10, '删除实体不回退高水位')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getSupport(id), before)

  assert.throws(() => store.removeSupport(999), /未知支座: 999/)
  assert.throws(() => store.updateSupport(999, newSupport()), /未知支座: 999/)
})

test('依赖图：支座增删改都让结果失效（支座不在 member → element 链上）', () => {
  const store = createStore()
  store.clearInvalidation()

  const id = store.addSupport(newSupport())
  assert.deepEqual(store.affected(), [NODES.result])

  store.clearInvalidation()
  store.updateSupport(id, newSupport({ preset: 'pinned' }))
  assert.deepEqual(store.affected(), [NODES.result])

  store.clearInvalidation()
  store.removeSupport(id)
  assert.deepEqual(store.affected(), [NODES.result])
})

test('支座：多个不同结点上的支座派生为对应 restraints', () => {
  const store = createStore()
  store.addSupport(newSupport({ target: { kind: 'member-end', member: 1, end: 'i' } }))
  store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' }),
  )

  const restraints = restraintsOf(store.derive())
  assert.equal(restraints.length, 2)
  assert.deepEqual(
    restraints.map((restraint) => restraint.fixed),
    [0b111111, 0b111],
  )
})

test('支座：settlement 校验形状，派生原样写进 IR 的 Restraint（符号不翻转）', () => {
  const store = createStore()

  assert.throws(
    () =>
      store.addSupport(
        newSupport({ settlement: [1, 2, 3] as unknown as SixDof }),
      ),
    /沉降必须是 6 个有限数值/,
  )

  // 沉降是契约里的合法字段；派生把它写进 `Restraint.settlement`，
  // 且不替用户翻转符号（向下沉降 δ → 文档层 -δ，IR 也是 -δ）。
  const id = store.addSupport(newSupport({ settlement: [0, 0, -0.01, 0, 0, 0] }))
  assert.ok(store.getSupport(id))
  const restraint = restraintsOf(store.derive())[0]
  assert.ok(restraint)
  assert.deepEqual(restraint.settlement, [0, 0, -0.01, 0, 0, 0])
})

test('往返：带支座的 snapshot 经 JSON 往返后 from 仍等价且可派生', () => {
  const store = createStore()
  store.addSupport(newSupport({ target: { kind: 'member-end', member: 1, end: 'i' } }))
  store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' }),
  )

  const snapshot = store.snapshot()
  const wire: unknown = JSON.parse(JSON.stringify(snapshot))
  const reopened = StructModelStore.from(wire)

  assert.deepEqual(reopened.snapshot(), JSON.parse(JSON.stringify(snapshot)))
  assert.equal(reopened.supports().length, 2)
  assert.equal(restraintsOf(reopened.derive()).length, 2, '重开后支座仍参与派生')
})

/* ─────────────── 支座局部坐标轴：设置 / 替换 / 清除（ADR-0027）─────────────── */

/** 绕全局 Z 转 `theta` 的右手单位正交基（行 = 局部轴在全局中的方向余弦）。 */
function axesAboutZ(theta: number): SupportAxes {
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  return { x: [c, s, 0], y: [-s, c, 0], z: [0, 0, 1] }
}

test('支座 axes：新建可设、更新整体替换、省略即删键（clear），且都可撤销', () => {
  const store = createStore()
  const firstAxes = axesAboutZ(Math.PI / 4)
  const id = store.addSupport(newSupport({ axes: firstAxes }))
  assert.deepEqual(store.getSupport(id)?.axes, firstAxes, '新建支座必须原样保存 axes')

  // 更新是**整条定义替换**（与 store 现有 patch 约定一致）：换轴 = 给新值，
  // 不是把两份轴合并；新轴覆盖旧轴。
  const secondAxes = axesAboutZ(Math.PI / 6)
  store.updateSupport(id, newSupport({ preset: 'pinned', axes: secondAxes }))
  assert.deepEqual(store.getSupport(id)?.axes, secondAxes, '换轴必须整体替换')
  assert.equal(store.getSupport(id)?.preset, 'pinned')

  // 清除 = 定义里**省略 axes**（不是写 `axes: undefined`）：键必须真的消失，
  // 否则 snapshot 往返会多出一个 `"axes"` 键，与 withSection 的约定不一致。
  store.updateSupport(id, newSupport({ preset: 'pinned' }))
  assert.equal(store.getSupport(id)?.axes, undefined)
  assert.equal(
    Object.hasOwn(store.getSupport(id)!, 'axes'),
    false,
    '清除 axes 必须删掉键，而不是留 axes: undefined',
  )

  // 撤销清除 → 轴回到上一次的值；再撤销换轴 → 回到初始轴。
  assert.equal(store.undo(), true)
  assert.deepEqual(store.getSupport(id)?.axes, secondAxes)
  assert.equal(store.undo(), true)
  assert.deepEqual(store.getSupport(id)?.axes, firstAxes, '撤销换轴必须逐位恢复旧轴基')
})

test('支座 axes：非单位 / 非正交 / 左手 / 形状错都拒绝写入，文档不变', () => {
  const store = createStore()
  const validAxes = axesAboutZ(Math.PI / 4)
  const id = store.addSupport(newSupport({ axes: validAxes }))
  const before = store.getSupport(id)!

  // 非单位：x 行长度 2。
  assert.throws(
    () =>
      store.updateSupport(
        id,
        newSupport({ axes: { x: [2, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } }),
      ),
    /不是单位基/,
  )
  // 非正交：x·y = 1/√2（y 用全局 Y）。
  assert.throws(
    () =>
      store.updateSupport(
        id,
        newSupport({ axes: { ...validAxes, y: [0, 1, 0] } }),
      ),
    /不是正交基/,
  )
  // 左手：右手基把 y 取反。
  assert.throws(
    () =>
      store.updateSupport(
        id,
        newSupport({ axes: { ...validAxes, y: [Math.SQRT1_2, -Math.SQRT1_2, 0] } }),
      ),
    /不是右手基/,
  )
  // 形状：x 只有两个分量。
  assert.throws(
    () =>
      store.updateSupport(
        id,
        newSupport({
          axes: { x: [1, 0], y: [0, 1, 0], z: [0, 0, 1] } as unknown as SupportAxes,
        }),
      ),
    /axes 必须是 \{ x, y, z \} 三个长度为 3 的有限数值向量/,
  )

  assert.deepEqual(store.getSupport(id), before, '失败的编辑不得改动已存支座')
  assert.equal(store.supports().length, 1)
})

test('往返：带 axes 的支座经 JSON 往返后轴保留，派生结果与 inputHash 不漂移', () => {
  const store = createStore()
  const axes = axesAboutZ(Math.PI / 3)
  const id = store.addSupport(newSupport({ axes }))
  const derived = store.derive()
  const beforeHash = hashAnalysisModel(derived.model)

  // 走一遍 JSON 文本（存盘的真实形态）再打开。
  const wire: unknown = JSON.parse(JSON.stringify(store.snapshot()))
  const reopened = StructModelStore.from(wire)

  assert.deepEqual(reopened.getSupport(id)?.axes, axes, '重开后支座轴必须逐位保留')
  const reopenedDerived = reopened.derive()
  assert.deepEqual(restraintsOf(reopenedDerived)[0]?.axes, axes, '重开后派生仍带轴')
  assert.equal(
    hashAnalysisModel(reopenedDerived.model),
    beforeHash,
    '同一份文档经存盘往返后 inputHash 必须一致',
  )
})

/* ─────────────────────────── 组合不变式 ─────────────────────────── */

test('不变式：构件/支座混合编辑后 from(JSON 往返 snapshot) 仍等价且可派生', () => {
  const store = createStore()
  const sectionId = store.addFrameSection(newSection('新柱截面'))
  const materialId = store.addMaterial({ name: 'C35', kind: 'concrete', E: 3.15e10 })
  const memberId = store.addMember(
    newMember({
      kind: 'frame',
      name: 'C3',
      sectionId,
      materialId,
      points: [
        [8, 0, 0],
        [8, 4, 0],
      ],
    }),
  )
  const supportId = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: memberId, end: 'j' } }),
  )
  store.updateMember(memberId, {
    ...store.get(memberId)!,
    points: [
      [8, 0, 0],
      [8, 5, 0],
    ],
  })
  store.updateSupport(
    supportId,
    newSupport({
      target: { kind: 'member-end', member: memberId, end: 'j' },
      preset: 'pinned',
    }),
  )

  const snapshot = store.snapshot()
  const wire: unknown = JSON.parse(JSON.stringify(snapshot))
  const reopened = StructModelStore.from(wire)

  assert.deepEqual(reopened.snapshot(), JSON.parse(JSON.stringify(snapshot)))
  assert.equal(reopened.members().length, 4)
  assert.equal(reopened.supports().length, 1)
  assert.equal(reopened.derive().model.elements.length, 4)
})

test('不变式：undo 全链回到初始快照，redo 全链回到操作后快照', () => {
  const store = createStore()
  const initial = store.snapshot()

  const sectionId = store.addFrameSection(newSection('新柱截面'))
  const materialId = store.addMaterial({ name: 'C35', kind: 'concrete', E: 3.15e10 })
  const memberId = store.addMember(
    newMember({ kind: 'frame', name: 'C3', sectionId, materialId, points: [[8, 0, 0], [8, 4, 0]] }),
  )
  const supportId = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: memberId, end: 'i' } }),
  )
  store.updateSupport(
    supportId,
    newSupport({ target: { kind: 'member-end', member: memberId, end: 'i' }, preset: 'pinned' }),
  )
  store.removeSupport(supportId)
  store.updateMember(memberId, {
    ...store.get(memberId)!,
    points: [
      [8, 0, 0],
      [8, 6, 0],
    ],
  })
  store.removeMember(memberId)
  store.addGroup({ kind: 'storey', name: '三层', parentId: 7, attributes: {} })

  const edited = store.snapshot()

  while (store.undo()) {
    // 一路撤销到底
  }
  assert.deepEqual(store.snapshot(), initial, '全链撤销后必须逐字段回到初始文档')

  while (store.redo()) {
    // 一路重做到底
  }
  assert.deepEqual(store.snapshot(), edited, '全链重做后必须逐字段回到操作后的文档')
})

test('依赖图：删除构件后不残留已删除构件的节点与失效标记', () => {
  const store = createStore()
  store.derive()
  store.updateMember(3, {
    ...store.get(3)!,
    points: [
      [0, 4, 0],
      [7, 4, 0],
    ],
  })

  store.removeMember(3)
  const affected = store.affected()
  assert.ok(!affected.includes(NODES.member(3)), '已删除构件不应出现在受影响集合里')
  assert.ok(affected.includes(NODES.result))
  assert.deepEqual(store.graph.dependents(NODES.member(3)), [], '旧边必须随节点一起清掉')
})

/* ──────────────────────── 宽松打开（editable） ──────────────────────── */

/** `issues` 里的 error 码，保持出现顺序。 */
function errorCodes(issues: readonly DocumentIssue[]): string[] {
  return issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)
}

/** 内容层 error：构件 1 引用了不存在的截面 999（editable 下可用 `setSection` 修好）。 */
function documentWithMissingSection(): ProjectDocument {
  const source = baseDocument()
  return { ...source, members: [{ ...source.members[0]!, sectionId: 999 }] }
}

test('open：严格模式（缺省 / 显式）与 from 的拒绝消息逐字一致', () => {
  const source = baseDocument()
  const broken = {
    ...source,
    // 两个 error 一起给，顺便钉住"一次列出全部"而不是只报第一个。
    nextId: 1,
    frameSections: [...source.frameSections, { ...BEAM_SECTION }],
    surfaceSections: [],
  }

  const fromMessage = errorMessage(() => StructModelStore.from(broken))
  assert.equal(errorMessage(() => StructModelStore.open(broken)), fromMessage, '缺省 mode 必须等价于 from')
  assert.equal(
    errorMessage(() => StructModelStore.open(broken, { mode: 'strict' })),
    fromMessage,
    '显式 strict 必须与 from 逐字一致',
  )
  assert.match(fromMessage, /文档不可自洽，拒绝打开（\d+ 项 error）/)
  assert.match(fromMessage, /section-duplicate/)
  assert.match(fromMessage, /next-id-too-small/)
})

test('open：editable 允许打开含 error 的文档，issues 与 analysisBlocked 如实反映', () => {
  const source = documentWithMissingSection()
  const result = StructModelStore.open(source, { mode: 'editable' })

  assert.equal(result.analysisBlocked, true)
  assert.deepEqual(errorCodes(result.issues), ['frame-section-missing'], 'issues 必须带上打开时的 error')
  assert.deepEqual(result.store.snapshot(), source, '打开不得补齐或改写文档')
  assert.equal(result.store.members().length, 1, '仓库确实打开了，构件可读')
})

test('open：editable 不放宽文件层 error（units / formatVersion / 集合形状）', () => {
  const source = baseDocument()
  assert.throws(
    () => StructModelStore.open({ ...source, units: 'mm' }, { mode: 'editable' }),
    /units-unsupported/,
  )
  assert.throws(
    () => StructModelStore.open({ ...source, formatVersion: 1 }, { mode: 'editable' }),
    /format-version-unsupported/,
  )
  assert.throws(
    () => StructModelStore.open({ ...source, members: null }, { mode: 'editable' }),
    /document-malformed: 文档字段 members 必须是数组/,
  )
})

test('open：editable 对校验器报出的 document-malformed 同样拒绝（白名单看 code 不看 severity）', () => {
  const source = baseDocument()
  // `assertOpenable` 不查 analysisConfig，这条 error 由 validateProjectDocument 报出：
  // 它必须命中 code 白名单，而不是因为"只有一条 error"就被当成内容层问题放行。
  assert.throws(
    () => StructModelStore.open({ ...source, analysisConfig: undefined }, { mode: 'editable' }),
    (error: unknown) => {
      const message = (error as Error).message
      assert.match(message, /文件层 error/)
      assert.match(message, /document-malformed/)
      assert.match(message, /editable 模式同样拒绝/)
      return true
    },
  )
})

test('open：editable 同时有文件层与内容层 error 时优先拒（文件层不因可修内容而放行）', () => {
  const source = baseDocument()
  const message = errorMessage(() =>
    StructModelStore.open(
      {
        ...source,
        analysisConfig: undefined,
        members: [{ ...source.members[0]!, sectionId: 999 }],
      },
      { mode: 'editable' },
    ),
  )
  assert.match(message, /文件层 error/)
  assert.match(message, /document-malformed/)
  assert.doesNotMatch(message, /frame-section-missing/, '文件层拒绝时不必再列可编辑的内容层问题')
})

test('open：editable 且无 error 时与 strict 等价（analysisBlocked=false，可派生）', () => {
  const source = baseDocument()
  const strict = StructModelStore.open(source, { mode: 'strict' })
  const editable = StructModelStore.open(source, { mode: 'editable' })

  assert.equal(strict.analysisBlocked, false)
  assert.equal(editable.analysisBlocked, false)
  assert.deepEqual(editable.issues, strict.issues)
  assert.deepEqual(editable.store.snapshot(), strict.store.snapshot())
  assert.equal(editable.store.derive().model.elements.length, 3)
  assert.ok(editable.store.derived, 'editable 但可分析时派生缓存照常建立')
})

test('open：strict 也返回打开时的问题清单（只可能剩 warning）', () => {
  const result = StructModelStore.open(baseDocument(), { mode: 'strict' })

  assert.equal(result.analysisBlocked, false)
  assert.deepEqual(errorCodes(result.issues), [])
  assert.ok(
    result.issues.some((issue) => issue.code === 'specialization-missing'),
    '缺特化插件是 warning，仍应出现在清单里',
  )
})

test('open：editable 下 derive 显式失败，消息含"只能编辑"与全部 error 码', () => {
  const source = baseDocument()
  const broken = {
    ...source,
    nextId: 1,
    members: [{ ...source.members[0]!, sectionId: 999 }],
  }
  const { store, issues, analysisBlocked } = StructModelStore.open(broken, { mode: 'editable' })

  assert.equal(analysisBlocked, true)
  const errors = issues.filter((issue) => issue.severity === 'error')
  assert.deepEqual(errors.map((issue) => issue.code).sort(), ['frame-section-missing', 'next-id-too-small'])

  const message = errorMessage(() => store.derive())
  assert.match(message, /^analysis-blocked:/)
  assert.match(message, /这份文档目前只能编辑；修好后再分析/)
  for (const error of errors) {
    assert.ok(message.includes(error.code), `消息必须列出 error 码 ${error.code}`)
    assert.ok(message.includes(error.message), `消息必须带上 ${error.code} 的原文`)
  }
  assert.equal(store.derived, undefined, '被拒绝的派生不得留下缓存')
  assert.equal(store.graph.size, 0, '被拒绝的派生不得建立依赖边')
})

test('open：editable 的仓库不保留构造函数那次成功派生的残留（nextId 坏但可派生）', () => {
  // 这份文档本身能派生：如果只加"derive() 抛错"的守卫而不清构造残留，
  // `derived` 会留着一份按错误 nextId 打开时算出的结果。
  const { store, analysisBlocked } = StructModelStore.open(
    { ...baseDocument(), nextId: 1 },
    { mode: 'editable' },
  )

  assert.equal(analysisBlocked, true)
  assert.equal(store.derived, undefined)
  assert.equal(store.graph.size, 0)
  assert.deepEqual(store.affected(), [])
})

test('open：editable 下编辑 API 照常可用（改回已有截面引用，可撤销/重做）', () => {
  const { store } = StructModelStore.open(documentWithMissingSection(), { mode: 'editable' })

  store.setSection(1, 4)
  assert.equal(store.get(1)?.sectionId, 4)
  assert.equal(store.undo(), true, '编辑照样进撤销栈')
  assert.equal(store.get(1)?.sectionId, 999)
  assert.equal(store.redo(), true)
  assert.equal(store.get(1)?.sectionId, 4)
})

test('open：editable 下增删构件照常可用，不因 analysisBlocked 被拒', () => {
  const { store } = StructModelStore.open(documentWithMissingSection(), { mode: 'editable' })

  const created = store.addMember({
    kind: 'frame',
    sectionId: 4,
    materialId: 6,
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
  })
  assert.ok(store.get(created), '新构件已写入文档')
  store.removeMember(created)
  assert.equal(store.get(created), undefined)
})

test('open：editable 修好 error 后重新打开，analysisBlocked 恢复 false 且可派生', () => {
  const first = StructModelStore.open(documentWithMissingSection(), { mode: 'editable' })
  first.store.setSection(1, 4)

  const reopened = StructModelStore.open(first.store.snapshot(), { mode: 'editable' })
  assert.equal(reopened.analysisBlocked, false)
  assert.deepEqual(errorCodes(reopened.issues), [])
  assert.equal(reopened.store.derive().model.elements.length, 1)

  // 修好的文档严格模式也必须能打开：editable 不是另一套文档语义。
  const strict = StructModelStore.from(reopened.store.snapshot())
  assert.equal(strict.derive().model.elements.length, 1)
})

test('open：未知 mode 显式失败，不静默按 strict 处理', () => {
  // 运行时调用方（插件 / 手写 JSON）可能给出类型之外的 mode：刻意越过类型构造非法输入。
  const options = { mode: 'readonly' } as unknown as OpenOptions
  assert.throws(
    () => StructModelStore.open(baseDocument(), options),
    /打开模式 "readonly" 不受支持/,
  )
})

test('open：选项不是对象时给出可操作错误，而不是原生 TypeError', () => {
  const options = null as unknown as OpenOptions
  assert.throws(
    () => StructModelStore.open(baseDocument(), options),
    /打开选项必须是对象/,
  )
})

/* ─────────────────────────── 荷载条目 CRUD（下标寻址） ─────────────────────────── */

/**
 * 荷载条目没有全局 id：下标就是身份。
 *
 * 这组用例锁三件事：
 *  1. 一次编辑 = 一步撤销（add / update / remove 各自可撤销）；
 *  2. 删除后**后面的条目前移**（下标语义），撤销恢复整份数组；
 *  3. 目标/数值/下标错误在**入口**就报，且消息带得出具体 id / 分量。
 */

test('荷载条目：追加到指定样式并返回下标，撤销回到原状', () => {
  const store = createStore()
  const deadId = store.addPattern(newPattern('恒载样式'))
  const windId = store.addPattern({ name: '风载样式', kind: 'wind', loads: [] })

  const index = store.addLoad(windId, {
    kind: 'line',
    member: 1,
    direction: 'global-X',
    q: 5_000,
  })
  assert.equal(index, 0, '新荷载追加在末尾，返回它的下标')
  assert.equal(store.getPattern(windId)?.loads.length, 1)
  assert.equal(store.getPattern(deadId)?.loads.length, 1, '别的样式不受影响')
  assert.deepEqual(store.getPattern(windId)?.loads[0], {
    kind: 'line',
    member: 1,
    direction: 'global-X',
    q: 5_000,
  })

  assert.equal(store.undo(), true, '施加荷载是一步可撤销编辑')
  assert.equal(store.getPattern(windId)?.loads.length, 0)
  assert.equal(store.getPattern(deadId)?.loads.length, 1)
  assert.equal(store.redo(), true)
  assert.equal(store.getPattern(windId)?.loads.length, 1)
})

test('荷载条目：gravity 的点 / 线 / 面写法可写入；坏形式在入口显式拒绝', () => {
  const store = createStore()
  const id = store.addPattern({ name: '重力样式', kind: 'dead', loads: [] })

  store.addLoad(id, { kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: 1000 })
  store.addLoad(id, { kind: 'line', member: 1, direction: 'gravity', q: 10_000 })
  store.addLoad(id, { kind: 'surface', member: 2, direction: 'gravity', q: 2000 })
  assert.deepEqual(store.getPattern(id)?.loads, [
    { kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: 1000 },
    { kind: 'line', member: 1, direction: 'gravity', q: 10_000 },
    { kind: 'surface', member: 2, direction: 'gravity', q: 2000 },
  ])

  // 结点荷载：direction 只接受 gravity；components 与 gravity 互斥；q=0 无作用。
  assert.throws(
    () => store.addLoad(id, { kind: 'nodal', member: 1, end: 'i', direction: 'local-z', q: 1 } as never),
    /方向 direction="local-z"/,
  )
  assert.throws(
    () =>
      store.addLoad(id, {
        kind: 'nodal',
        member: 1,
        end: 'i',
        direction: 'gravity',
        q: 1,
        components: { fz: -1 },
      } as never),
    /两种形式互斥/,
  )
  assert.throws(
    () => store.addLoad(id, { kind: 'nodal', member: 1, end: 'i', direction: 'gravity', q: 0 }),
    /集度 q 是 0/,
  )
})

test('荷载条目：按下标替换只改目标条目，其它条目与顺序不动', () => {
  const store = createStore()
  const id = store.addPattern({
    name: '恒载样式',
    kind: 'dead',
    loads: [
      { kind: 'line', member: 3, direction: 'local-z', q: -30_000 },
      { kind: 'line', member: 3, direction: 'local-z', q: -10_000 },
      { kind: 'nodal', member: 3, end: 'i', components: { fz: -60_000 } },
    ],
  })
  const before = store.getPattern(id)!.loads

  store.updateLoad(id, 1, {
    kind: 'nodal',
    member: 1,
    end: 'j',
    components: { fx: 12_000 },
  })
  const after = store.getPattern(id)!.loads
  assert.equal(after.length, 3)
  assert.deepEqual(after[0], before[0], '下标 0 不动')
  assert.deepEqual(after[2], before[2], '下标 2 不动')
  assert.deepEqual(after[1], {
    kind: 'nodal',
    member: 1,
    end: 'j',
    components: { fx: 12_000 },
  })

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getPattern(id)!.loads, before, '撤销恢复整份数组')
})

test('荷载条目：删除后后面的条目前移（下标语义），撤销可恢复', () => {
  const store = createStore()
  const id = store.addPattern({
    name: '恒载样式',
    kind: 'dead',
    loads: [
      { kind: 'line', member: 3, direction: 'local-z', q: -30_000 },
      { kind: 'line', member: 3, direction: 'local-z', q: -10_000 },
      { kind: 'line', member: 3, direction: 'local-z', q: -5_000 },
    ],
  })
  const before = store.getPattern(id)!.loads

  store.removeLoad(id, 0)
  const after = store.getPattern(id)!.loads
  assert.equal(after.length, 2)
  assert.deepEqual(after[0], before[1], '原来的第 2 条前移到下标 0')
  assert.deepEqual(after[1], before[2], '原来的第 3 条前移到下标 1')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getPattern(id)!.loads, before, '撤销恢复原顺序与内容')
})

test('荷载条目：样式不存在 / 构件不存在 / 数值非有限 / 下标越界都在入口拒绝', () => {
  const store = createStore()
  const id = store.addPattern(newPattern())

  assert.throws(
    () => store.addLoad(999, { kind: 'line', member: 3, direction: 'local-z', q: -1 }),
    /荷载样式 #999 不存在/,
  )
  // 三类荷载各自的构件引用都要校验（线 / 面 / 结点）。
  assert.throws(
    () => store.addLoad(id, { kind: 'line', member: 999, direction: 'local-z', q: -1 }),
    /构件 #999 不存在/,
  )
  assert.throws(
    () => store.addLoad(id, { kind: 'surface', member: 999, direction: 'global-Z', q: -1 }),
    /构件 #999 不存在/,
  )
  assert.throws(
    () => store.addLoad(id, { kind: 'nodal', member: 999, end: 'i', components: { fz: -1 } }),
    /构件 #999 不存在/,
  )
  // 数值非有限：消息必须指出**哪个分量**，否则用户不知道改哪一格。
  assert.throws(
    () => store.addLoad(id, { kind: 'line', member: 3, direction: 'local-z', q: Number.NaN }),
    /q=NaN/,
  )
  assert.throws(
    () =>
      store.addLoad(id, {
        kind: 'nodal',
        member: 3,
        end: 'i',
        components: { fz: Number.POSITIVE_INFINITY },
      }),
    /components\.fz=Infinity/,
  )
  assert.throws(
    () => store.addLoad(id, { kind: 'temperature', member: 3, dtUniform: 0 }),
    /dtUniform 与 dtGradient 都是 0/,
  )
  // 应变荷载：eps0 非有限 / 0 在入口拒绝；非 frame 构件也拒绝。
  assert.throws(
    () => store.addLoad(id, { kind: 'strain', member: 3, eps0: Number.NaN }),
    /eps0=NaN/,
  )
  assert.throws(
    () => store.addLoad(id, { kind: 'strain', member: 3, eps0: 0 }),
    /eps0 是 0/,
  )
  // 强制节点位移：构件 / 端部 / 分量有限性 / 全零都在入口拒绝。
  assert.throws(
    () => store.addLoad(id, { kind: 'displacement', member: 999, end: 'i', components: { ux: 0.01 } }),
    /构件 #999 不存在/,
  )
  assert.throws(
    () => store.addLoad(id, { kind: 'displacement', member: 3, end: 'x', components: { ux: 0.01 } } as never),
    /端部 end="x" 必须是 i 或 j/,
  )
  assert.throws(
    () =>
      store.addLoad(id, {
        kind: 'displacement',
        member: 3,
        end: 'i',
        components: { ux: Number.NaN },
      }),
    /components\.ux=NaN/,
  )
  assert.throws(
    () =>
      store.addLoad(id, {
        kind: 'displacement',
        member: 3,
        end: 'i',
        components: { ux: 0, ry: 0 },
      }),
    /六个分量全为零/,
  )
  const surfaceDoc = baseDocument()
  const mutableSections = surfaceDoc.surfaceSections as unknown as Array<
    (typeof surfaceDoc.surfaceSections)[number]
  >
  const mutableMembers = surfaceDoc.members as unknown as Array<
    (typeof surfaceDoc.members)[number]
  >
  mutableSections.push({
    id: 6,
    name: '板 150',
    params: { thickness: 0.15 },
  })
  mutableMembers.push({
    id: 4,
    kind: 'surface',
    name: 'S1',
    sectionId: 6,
    materialId: 6,
    points: [
      [0, 4, 0],
      [6, 4, 1],
    ],
    corners: [
      [0, 4, 0],
      [6, 4, 0],
      [6, 4, 1],
      [0, 4, 1],
    ],
  })
  const surfaceStore = StructModelStore.from(surfaceDoc)
  const surfacePattern = surfaceStore.addPattern(newPattern())
  assert.throws(
    () => surfaceStore.addLoad(surfacePattern, { kind: 'strain', member: 4, eps0: -1e-4 }),
    /标量 eps0 只能施加在框架构件（frame）上/,
  )
  assert.throws(
    () =>
      surfaceStore.addLoad(surfacePattern, {
        kind: 'displacement',
        member: 4,
        end: 'i',
        components: { ux: 0.01 },
      }),
    /强制节点位移只能施加在框架构件（frame）的端点上/,
  )
  // 未知方向 / 未知荷载种类也不能写进文档。
  assert.throws(
    () => store.addLoad(id, { kind: 'line', member: 3, direction: 'up', q: -1 } as never),
    /方向 direction="up" 不被本程序识别/,
  )
  assert.throws(
    () => store.addLoad(id, { kind: 'mystery', member: 3 } as never),
    /荷载种类 kind="mystery" 不被本程序识别/,
  )
  // 下标越界：消息里要能看到"该样式有几条"。
  assert.throws(
    () => store.updateLoad(id, 5, { kind: 'line', member: 3, direction: 'local-z', q: -1 }),
    /荷载下标 5 越界（该样式有 1 条）/,
  )
  assert.throws(
    () => store.removeLoad(id, 1),
    /荷载下标 1 越界（该样式有 1 条）/,
  )
  assert.throws(
    () => store.removeLoad(id, -1),
    /荷载下标 -1 越界/,
  )

  assert.equal(store.getPattern(id)?.loads.length, 1, '失败的编辑不得留下条目')
  assert.equal(store.undo(), true, '只有 addPattern 那一步可撤销；失败的编辑没进命令栈')
  assert.equal(store.getPattern(id), undefined)
})

test('强制节点位移：合法条目可写入并撤销（只保存非零分量）', () => {
  const store = createStore()
  const id = store.addPattern(newPattern())
  const index = store.addLoad(id, {
    kind: 'displacement',
    member: 3,
    end: 'j',
    components: { ux: 0.01, rz: -0.002 },
  })
  assert.equal(index, 1)
  assert.deepEqual(store.getPattern(id)?.loads[1], {
    kind: 'displacement',
    member: 3,
    end: 'j',
    components: { ux: 0.01, rz: -0.002 },
  })
  assert.equal(store.undo(), true)
  assert.equal(store.getPattern(id)?.loads.length, 1, '撤销移除刚加的强制位移')
})

test('应变荷载：合法条目可写入并撤销，负值 = 预张', () => {
  const store = createStore()
  const id = store.addPattern(newPattern())
  const index = store.addLoad(id, { kind: 'strain', member: 3, eps0: -5e-4 })
  assert.equal(index, 1)
  assert.deepEqual(store.getPattern(id)?.loads[1], { kind: 'strain', member: 3, eps0: -5e-4 })
  assert.equal(store.undo(), true)
  assert.equal(store.getPattern(id)?.loads.length, 1, '撤销移除刚加的应变荷载')
})

/* ───────────── 删除构件的引用清单与级联删除（P52） ───────────── */

/**
 * 一份"真实模型"形状：构件 3 同时被支座、荷载行（结点/线/面/温度）与时程荷载引用，
 * 另有一条**只引用构件 1** 的同类数据作为"不该被误删"的对照。
 */
function cascadeFixture() {
  const store = createStore()
  const supportId = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'pinned' }),
  )
  // 对照支座：锚在构件 1 上，级联删 3 时不能跟着消失。
  const keepSupportId = store.addSupport(
    newSupport({ target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }),
  )
  const patternId = store.addPattern({
    name: '恒载样式',
    kind: 'dead',
    loads: [
      { kind: 'nodal', member: 3, end: 'j', components: { fz: -1000 } },
      { kind: 'line', member: 3, direction: 'local-z', q: -30_000 },
      { kind: 'surface', member: 3, direction: 'global-Z', q: -5000 },
      { kind: 'temperature', member: 3, dtUniform: 20 },
      { kind: 'line', member: 1, direction: 'local-z', q: -1000 },
    ],
  })
  // 只引用构件 3 的样式：删完荷载行后**样式本身必须保留**（空样式是合法状态）。
  const emptiedPatternId = store.addPattern({
    name: '风载样式',
    kind: 'wind',
    loads: [{ kind: 'line', member: 3, direction: 'global-X', q: 800 }],
  })
  store.addCase({
    name: '地震时程',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 10,
      loads: [
        { target: { member: 3, end: 'j' }, dof: 0, kind: 'const', a: 1000 },
        { target: { member: 1, end: 'i' }, dof: 2, kind: 'const', a: 500 },
      ],
    },
  })
  return { store, supportId, keepSupportId, patternId, emptiedPatternId }
}

test('构件引用清单：支座 / 荷载样式行 / 时程荷载三类都列出，标签可读', () => {
  const { store, supportId, patternId, emptiedPatternId } = cascadeFixture()

  const report = store.memberReferences(3)
  assert.equal(report.memberId, 3)
  assert.equal(report.total, 7, '1 支座 + 5 荷载行 + 1 时程荷载')
  assert.deepEqual(
    report.supports.map((entry) => [entry.supportId, entry.end]),
    [[supportId, 'j']],
  )
  assert.equal(report.patternLoads.length, 5)
  assert.deepEqual(
    report.patternLoads.map((entry) => [entry.patternId, entry.loadIndex, entry.kind]),
    [
      [patternId, 0, 'nodal'],
      [patternId, 1, 'line'],
      [patternId, 2, 'surface'],
      [patternId, 3, 'temperature'],
      [emptiedPatternId, 0, 'line'],
    ],
  )
  assert.match(report.patternLoads[0]!.label, /荷载样式 恒载样式（id \d+）的结点荷载（j 端）/)
  assert.equal(report.patternLoads[0]!.end, 'j', '端别只对结点荷载给出')
  assert.equal(report.patternLoads[1]!.end, undefined, '线荷载没有端别')
  assert.match(report.timeSeriesLoads[0]!.label, /荷载工况「地震时程」的时程荷载（第 1 条，自由度 0）/)
  assert.equal(report.timeSeriesLoads[0]!.caseName, '地震时程')

  // 构件 1 也被引用（对照支座 + 一条线荷载 + 一条时程荷载），清单只报它自己的。
  assert.equal(store.memberReferences(1).total, 3)
  assert.equal(store.memberReferences(2).total, 0, '没有引用的构件给出空清单，而不是报错')
})

test('删除构件（级联）：一条命令删构件 + 支座 + 荷载行 + 时程荷载，一次撤销全部恢复', () => {
  const { store, supportId, keepSupportId, patternId, emptiedPatternId } = cascadeFixture()
  const before = store.snapshot()
  const commandsBefore = store.commands.size

  const cascaded = store.removeMember(3, { cascade: true })

  assert.ok(cascaded, '级联删除必须返回实际移除了哪些引用')
  assert.deepEqual(cascaded.supports, [supportId], '只删锚在构件 3 上的支座')
  assert.deepEqual(
    cascaded.patternLoads.map((entry) => entry.patternId),
    [patternId, patternId, patternId, patternId, emptiedPatternId],
    '返回的明细按原样式列出被删的行（含空样式里那一条）',
  )
  assert.deepEqual(cascaded.timeSeriesLoads, [{ caseName: '地震时程', loadIndex: 0, dof: 0 }])

  assert.equal(store.get(3), undefined)
  assert.equal(store.members().length, 2)
  assert.equal(store.getSupport(supportId), undefined)
  assert.ok(store.getSupport(keepSupportId), '别的构件上的支座不能被级联删掉')
  const pattern = store.getPattern(patternId)!
  assert.deepEqual(
    pattern.loads,
    [{ kind: 'line', member: 1, direction: 'local-z', q: -1000 }],
    '只删指向构件 3 的行，其余行与顺序保持不变',
  )
  assert.ok(store.getPattern(emptiedPatternId), '荷载样式删空后必须保留（删样式是另一个决定）')
  assert.deepEqual(store.getPattern(emptiedPatternId)!.loads, [])
  const loadCase = store.getCase('地震时程')!
  assert.equal(loadCase.type, 'time-history')
  if (loadCase.type !== 'time-history') throw new Error('夹具必须是时程工况')
  assert.deepEqual(
    loadCase.spec.loads?.map((entry) => entry.target),
    [{ member: 1, end: 'i' }],
    '只删 target.member = 3 的时程荷载',
  )
  assert.equal(store.snapshot().nextId, before.nextId, '删除实体不得回退 id 高水位')
  assert.equal(store.commands.size, commandsBefore + 1, '级联只占一个撤销步')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.snapshot(), before, '一次撤销必须把四个集合逐字段恢复到删除前')
  assert.equal(store.members().length, 3)
  assert.equal(store.getSupport(supportId)?.target.member, 3)
  assert.equal(store.getPattern(patternId)!.loads.length, 5)
  const restoredCase = store.getCase('地震时程')!
  if (restoredCase.type !== 'time-history') throw new Error('夹具必须是时程工况')
  assert.equal(restoredCase.spec.loads?.length, 2)

  assert.equal(store.redo(), true)
  assert.equal(store.get(3), undefined)
  assert.deepEqual(store.getPattern(emptiedPatternId)!.loads, [], '重做同样保持空样式')
})

test('删除构件（级联）：无引用时与旧行为一致（可删、返回空明细）', () => {
  const store = createStore()

  const cascaded = store.removeMember(3, { cascade: true })
  assert.deepEqual(cascaded, { supports: [], patternLoads: [], timeSeriesLoads: [] })
  assert.equal(store.get(3), undefined)
  assert.equal(store.undo(), true)
  assert.ok(store.get(3))
})

test('删除构件：只被荷载引用时的提示不写"删除支座"，并指出「删除（含引用）」', () => {
  const store = createStore()
  store.addPattern({
    name: '恒载样式',
    kind: 'dead',
    loads: [{ kind: 'nodal', member: 3, end: 'j', components: { fz: -1000 } }],
  })

  const message = errorMessage(() => store.removeMember(3))
  assert.match(message, /仍被 1 处引用：荷载样式 恒载样式（id \d+）的结点荷载（j 端）/)
  assert.match(message, /请先删除这些荷载，或把荷载改到别的构件/)
  assert.doesNotMatch(message, /请先删除这些支座/, '引用者是荷载时不能指用户去删支座（旧文案的死胡同）')
  assert.match(message, /也可以在界面里选择「删除（含引用）」/)
  assert.ok(store.get(3))
})

test('删除构件（级联）：未知 id 不写入、不占撤销步；引用查询同样报未知构件', () => {
  const store = createStore()
  const before = store.snapshot()
  const commandsBefore = store.commands.size

  assert.throws(() => store.removeMember(999, { cascade: true }), /未知构件: 999/)
  assert.throws(() => store.memberReferences(999), /未知构件: 999/)
  assert.deepEqual(store.snapshot(), before)
  assert.equal(store.commands.size, commandsBefore)
})

