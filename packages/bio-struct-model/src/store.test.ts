import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@zhuoju36/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@zhuoju36/bio-struct-analysis'
import type { MaterialDef, ProjectDocument, SectionDef } from '@zhuoju36/bio-struct-analysis'

import type { StructModel } from './model.ts'
import { NODES, StructModelStore } from './store.ts'

/**
 * 仓库 ↔ 文档：往返、id 分配、截面/材料/分组 CRUD、依赖图失效。
 *
 * 每个用例都用一份**可派生的完整文档**（构件引用齐全的截面/材料），
 * 这样依赖图的 `member → element → result` 边是真实建起来的，
 * 而不是靠"派生失败就跳过"蒙混过去。
 */

const COLUMN_SECTION: SectionDef = {
  id: 4,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const BEAM_SECTION: SectionDef = {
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
        kind: 'column',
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
        kind: 'column',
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
        kind: 'beam',
        name: 'B1',
        sectionId: 5,
        materialId: 6,
        points: [
          [0, 4, 0],
          [6, 4, 0],
        ],
      },
    ],
    sections: [COLUMN_SECTION, BEAM_SECTION],
    materials: [C30],
    groups: [
      { id: 7, kind: 'storey', name: '首层', order: 0, attributes: {} },
      { id: 8, kind: 'storey', name: '二层', parentId: 7, order: 4, attributes: {} },
    ],
    supports: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      type: 'linear',
      discretization: { segmentsPerMember: 1 },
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

/** 一份与文档无关的新截面定义（id 由仓库分配）。 */
function newSection(name = '新截面'): Omit<SectionDef, 'id'> {
  return { name, shape: 'rect', params: { b: 0.2, h: 0.4 } }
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

test('往返：snapshot 只含文档字段，不含 IR / 结果 / 派生缓存', () => {
  const store = createStore()
  store.derive()

  const snapshot = store.snapshot()
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'analysisConfig',
    'codes',
    'conventions',
    'formatVersion',
    'groups',
    'guid',
    'loadCases',
    'loadCombinations',
    'materials',
    'members',
    'name',
    'nextId',
    'sections',
    'specializations',
    'supports',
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
    sections: source.sections,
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
  assert.equal(snapshot.analysisConfig.type, 'linear')
})

test('新建：显式给出的 nextId / guid 不被补齐逻辑覆盖', () => {
  const source = baseDocument()
  const store = new StructModelStore({
    name: '带身份的新建',
    members: source.members,
    sections: source.sections,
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
  const id = store.addSection(newSection())

  assert.equal(id, 9)
  assert.equal(store.getSection(9)?.name, '新截面')
  assert.equal(store.snapshot().nextId, 10)
})

test('id：删除实体不回退 nextId，已删除的编号不再复用', () => {
  const store = createStore()
  const first = store.addSection(newSection())
  store.removeSection(first)

  assert.equal(store.snapshot().nextId, 10, '删除不得回退高水位')

  const second = store.addSection(newSection())
  assert.equal(second, 10, '下一次分配必须越过已删除的编号')
  assert.equal(store.getSection(9), undefined)
})

test('id：跨类实体共用同一条高水位，不会撞号', () => {
  const store = createStore()
  const sectionId = store.addSection(newSection())
  const materialId = store.addMaterial({ name: 'C35', kind: 'concrete', E: 3.15e10 })
  const groupId = store.addGroup({ kind: 'storey', name: '三层', attributes: {} })

  assert.deepEqual([sectionId, materialId, groupId], [9, 10, 11])
  assert.equal(store.snapshot().nextId, 12)
})

test('id：撤销"新建"会把 nextId 一并退回，重做得到同一个 id', () => {
  const store = createStore()
  const id = store.addSection(newSection())
  assert.equal(store.snapshot().nextId, 10)

  assert.equal(store.undo(), true)
  assert.equal(store.getSection(id), undefined)
  assert.equal(store.snapshot().nextId, 9, '撤销一次创建应恢复创建前的状态')

  assert.equal(store.redo(), true)
  assert.ok(store.getSection(id), '重做必须恢复同一个 id，而不是重新发号')
  assert.equal(store.snapshot().nextId, 10)
})

test('编辑：改截面定义可撤销', () => {
  const store = createStore()
  const before = store.getSection(5)!

  store.updateSection(5, { name: '梁 300×800', shape: 'rect', params: { b: 0.3, h: 0.8 } })
  assert.deepEqual(store.getSection(5)?.params, { b: 0.3, h: 0.8 })

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getSection(5), before)
})

test('编辑：删截面定义可撤销（未被引用时）', () => {
  const store = createStore()
  const id = store.addSection(newSection())
  const count = store.sections().length

  store.removeSection(id)
  assert.equal(store.sections().length, count - 1)

  assert.equal(store.undo(), true)
  assert.equal(store.sections().length, count)
  assert.ok(store.getSection(id))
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
  const sectionId = store.addSection(newSection())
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
  assert.throws(() => store.setSection(1, 999), /不存在的截面 999/)
  assert.throws(() => store.setMaterial(1, 999), /不存在的材料 999/)
  assert.equal(store.get(1)?.sectionId, 4, '失败不得改动构件')
  assert.equal(store.get(1)?.materialId, 6)
})

test('删除：仍被构件引用的截面拒绝删除，错误可操作', () => {
  const store = createStore()
  const count = store.sections().length

  assert.throws(() => store.removeSection(5), /仍被 1 个构件引用：3（B1）/)
  assert.match(
    (() => {
      try {
        store.removeSection(5)
        return ''
      } catch (error) {
        return (error as Error).message
      }
    })(),
    /先把这些构件的 sectionId 改到别的截面或清除/,
  )
  assert.equal(store.sections().length, count, '拒绝删除后定义必须原样保留')
  assert.equal(store.getSection(5)?.id, 5)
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

  store.updateSection(5, { name: '梁 300×800', shape: 'rect', params: { b: 0.3, h: 0.8 } })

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
  const sectionId = store.addSection(newSection())
  store.updateSection(sectionId, { name: '改名截面', shape: 'rect', params: { b: 0.25, h: 0.5 } })
  store.addGroup({ kind: 'span', name: '第一跨', attributes: {} })

  const snapshot = store.snapshot()
  const reopened = StructModelStore.from(snapshot)

  assert.deepEqual(reopened.snapshot(), snapshot)
  const next = reopened.addSection(newSection('再新建'))
  assert.equal(next, snapshot.nextId, '重开后的分配应接着持久化的 nextId')
})

test('打开：拒绝不支持的 formatVersion（带实际值与期望值）', () => {
  const source = baseDocument()
  for (const bad of [2, 999, '1']) {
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
    () => StructModelStore.from({ ...source, sections: {} }),
    /document-malformed: 文档字段 sections 必须是数组/,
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
        sections: [...source.sections, { ...BEAM_SECTION }],
      }),
    /section-duplicate: 截面 id 重复: 5/,
  )
})

test('打开：多个 error 一次性列出，而不是只报第一个', () => {
  const source = baseDocument()
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        nextId: 1,
        sections: [...source.sections, { ...BEAM_SECTION }],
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
    /section-missing/,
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
    sections: source.sections,
    materials: source.materials,
    nextId: 1,
  })
  const expected = /nextId=1 不大于现有最大实体 id 6.*nextId 提到 7 以上/
  assert.throws(() => store.addSection(newSection()), expected)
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
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 999, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  })
  assert.throws(() => store.derive(), /不存在的截面 999/)
  assert.equal(store.graph.size, 0, '派生失败时依赖图为空——但不应是永久状态')

  store.setSection(1, 5)
  store.clearInvalidation()
  assert.equal(store.derive().model.elements.length, 1)
  assert.ok(store.graph.size > 0, '成功派生必须重建 member → element → result 的边')

  store.clearInvalidation()
  store.updateSection(5, { name: '梁 300×800', shape: 'rect', params: { b: 0.3, h: 0.8 } })
  assert.equal(store.affected().at(-1), NODES.result)
})

test('仓库：未知构件与未知定义都显式失败', () => {
  const store = createStore()
  assert.throws(() => store.setSection(999, 4), /未知构件: 999/)
  assert.throws(() => store.setMaterial(999, 6), /未知构件: 999/)
  assert.throws(() => store.updateSection(999, newSection('x')), /未知截面: 999/)
  assert.throws(() => store.updateMaterial(999, C30), /未知材料: 999/)
  assert.throws(() => store.removeGroup(999), /未知分组: 999/)
})
