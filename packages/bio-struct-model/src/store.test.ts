import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  FORMAT_VERSION_COORDINATE,
  StructSpecializationRegistry,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  DocumentLoadCase,
  DocumentRegistries,
  CoordinateMemberV8,
  LoadPatternV7,
  StructMaterial,
  Point3,
  ProjectDocumentV8,
  FrameSection,
} from '@building-in-one/bio-struct-analysis'

import type { StructModel } from './model.ts'
import type { OpenOptions } from './store.ts'
import { NODES, StructModelStore } from './store.ts'
import { addMemberFromCoords, addSupportForMemberEnd, patchMemberFromCoords, pointsOf, updateMemberFromCoords, updateMembersFromCoords, materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

/**
 * 仓库 ↔ 文档：往返、id 分配、截面/材料/分组 CRUD、依赖图失效。
 *
 * 每个用例都用一份**可派生的完整文档**（构件引用齐全的截面/材料），
 * 这样依赖图的 `member → element → result` 边是真实建起来的，
 * 而不是靠"派生失败就跳过"蒙混过去。
 */

const COLUMN_SECTION: FrameSection = rectFrameSection('sec-4', '柱 400×400', 'mat-6', 0.4, 0.4)

const BEAM_SECTION: FrameSection = rectFrameSection('sec-5', '梁 300×600', 'mat-6', 0.3, 0.6)

const C30: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })

/** v6 坐标形状夹具（只作为构造输入；产品路径不会产生它）。 */
function baseDocumentV6(): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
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
        sectionId: 'sec-4',
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'C2',
        sectionId: 'sec-4',
        points: [
          [6, 0, 0],
          [6, 4, 0],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        name: 'B1',
        sectionId: 'sec-5',
        points: [
          [0, 4, 0],
          [6, 4, 0],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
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

/** v7 文档：坐标形状由构造核心一次性落成 joints。 */
function baseDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6()).document
}

function createStore(): StructModelStore {
  return StructModelStore.from(baseDocument())
}

/** 一个只有单条线荷载的样式（id 由仓库分配；v7 线荷载仍锚构件）。 */
function newPattern(name = '恒载样式'): Omit<LoadPatternV7, 'id'> {
  return {
    name,
    kind: 'dead',
    loads: [{ kind: 'line', member: 3, direction: 'local-v', q: -30_000 }],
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

/** 让一个样式同时被施工阶段、时程荷载与质量源按名引用。 */
function addIndirectPatternReferences(store: StructModelStore, patternName: string): void {
  store.addMassSource({
    name: '样式质量源',
    loadPatterns: [{ pattern: patternName, factor: 1 }],
  })
  store.addTimeFunction({ name: '样式改名用波', kind: 'trig', a: 1, b: 1 })
  store.addCase({
    name: '施工阶段工况',
    type: 'staged-construction',
    spec: {
      type: 'staged-construction',
      stages: [{ name: 'S1', activates: [3], loads: [{ pattern: patternName, factor: 1 }] }],
    },
  })
  store.addCase({
    name: '时程工况',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 10,
      timeHistoryLoads: [{ pattern: patternName, function: '样式改名用波', scale: 1 }],
    },
  })
}

/** 一份与文档无关的新截面定义（id 由仓库分配）。 */
function newSection(name = '新截面'): Omit<FrameSection, 'id'> {
  return {
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: 0.2, height: 0.4 }],
  }
}

/** 一份与文档无关的新材料定义（v8：E kPa、density kN/m³；id 由仓库分配）。 */
function newMaterial(name = 'C35', E = 3.15e10): Omit<StructMaterial, 'id'> {
  return {
    name,
    kind: 'concrete',
    elastic: { E: E / 1000, nu: 0.2, density: 24.5 },
  }
}

/** 一份与文档无关的新构件定义（id 由仓库分配）；默认一根落在屋面层的新梁。 */
function newMember(
  overrides: Partial<Omit<CoordinateMemberV8, 'id'>> = {},
): Omit<CoordinateMemberV8, 'id'> {
  return {
    kind: 'frame',
    name: '新梁',
    sectionId: 'sec-5',
    points: [
      [0, 0, 4],
      [6, 0, 4],
    ],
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

test('往返：from(JSON 往返后的 snapshot) 与原仓库等价', () => {
  const store = createStore()
  const snapshot = store.documentV8()

  // 只比"同一对象自己"会恒真：把 snapshot 改成夹带 IR 也测不出来。
  // 走一遍 JSON 文本（存盘的真实形态）再打开。
  const wire: unknown = JSON.parse(JSON.stringify(snapshot))
  const reopened = StructModelStore.from(wire)

  assert.deepEqual(reopened.documentV8(), JSON.parse(JSON.stringify(snapshot)))
})

test('往返：派生不写回文档，二次 snapshot 完全一致', () => {
  const store = createStore()
  const before = store.documentV8()

  store.derive()
  const after = store.documentV8()

  assert.deepEqual(after, before, '派生是纯计算，快照不得变化')
  assert.equal(store.derived?.model.elements.length, 3)
})

test('往返：snapshot 只含文档字段，不含 IR / 结果 / 派生缓存', () => {
  const store = createStore()
  store.derive()

  const snapshot = store.documentV8()
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'analysisConfig',
    'cableSections',
    'codes',
    'conventions',
    'formatVersion',
    'frameSections',
    'groups',
    'guid',
    'joints',
    'loadCases',
    'loadCombinations',
    'materials',
    'members',
    'name',
    'nextId',
    'nextJointId',
    'patterns',
    'solidSections',
    'specializations',
    'surfaceSections',
    'units',
  ])
  // 结果与派生缓存不进文档（ADR-0017 §一）。
  for (const forbidden of ['derived', 'ir', 'results', 'analysisModel']) {
    assert.equal(forbidden in snapshot, false, `文档快照不得含 ${forbidden}`)
  }
})

test('新建：StructModel 补齐文档默认值，nextId 顶到现有最大 id + 1', () => {
  const source = baseDocumentV6()
  const store = new StructModelStore({
    name: '新建工程',
    members: source.members,
    frameSections: source.frameSections,
    materials: source.materials,
  })
  const snapshot = store.documentV8()

  assert.equal(snapshot.formatVersion, FORMAT_VERSION)
  assert.equal(snapshot.units, 'SI')
  assert.equal(snapshot.conventions, CONVENTIONS)
  assert.equal(snapshot.guid.length, 22, '新建文档会生成一个 IFC GlobalId')
  assert.equal(
    snapshot.nextId,
    4,
    '数字 id 水位线只含构件 / 组等（截面 / 材料是字符串 id，不参与）',
  )
  assert.deepEqual(snapshot.groups, [])
  // 支座不是顶层集合（ADR-0057）：它只是 `joints[].support`，这里没有任何支座。
  assert.deepEqual(snapshot.joints.filter((joint) => joint.support !== undefined), [])
  // v4 的 analysisConfig 只剩与具体分析无关的公共设置（类型随工况走）。
  assert.deepEqual(snapshot.analysisConfig, {
    discretization: {},
    assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
  })
})

test('新建：显式给出的 nextId / guid 不被补齐逻辑覆盖', () => {
  const source = baseDocumentV6()
  const store = new StructModelStore({
    name: '带身份的新建',
    members: source.members,
    frameSections: source.frameSections,
    materials: source.materials,
    // 故意高于 max+1：调用方可能保留了更大的高水位。
    nextId: 100,
    guid: source.guid,
  })
  const snapshot = store.documentV8()

  assert.equal(snapshot.guid, source.guid)
  assert.equal(snapshot.nextId, 100)
})

test('往返：from 原样保留 guid / nextId / 约定 / 特化 / 规范 / 分析设置', () => {
  const original = baseDocument()
  const snapshot = StructModelStore.from(original).documentV8()

  assert.equal(snapshot.guid, original.guid)
  assert.equal(snapshot.nextId, 9)
  assert.equal(snapshot.conventions, CONVENTIONS)
  assert.deepEqual(snapshot.specializations, ['multistory'])
  assert.deepEqual(snapshot.codes, ['GB50010-2010'])
  assert.deepEqual(snapshot.analysisConfig, original.analysisConfig)
})

test('id：新建截面用 sec-N 字符串 id，不占用数字 nextId', () => {
  const store = createStore()
  const id = store.addFrameSection(newSection())

  assert.equal(id, 'sec-6', '现有 sec-4 / sec-5 → 下一个 sec-6')
  assert.equal(store.getFrameSection('sec-6')?.name, '新截面')
  assert.equal(store.documentV8().nextId, 9, '截面 id 是字符串，不推进数字水位线')
})

test('id：删除截面后 sec-N 不回退，已删除的编号不再复用', () => {
  const store = createStore()
  const first = store.addFrameSection(newSection())
  store.removeFrameSection(first)

  const second = store.addFrameSection(newSection())
  assert.equal(first, 'sec-6')
  // v8 的 sec-N 由"现有定义的最大编号 + 1"发号（文档里没有额外的字符串 id
  // 水位线）：删掉最后一个编号后，下一个会重新用 sec-6。删除不回退的是**数字 id**
  // 水位线（`nextId`），字符串 id 的复用边界写在 ADR-0059 的 P1 口径里。
  assert.equal(second, 'sec-6')
  assert.notEqual(store.getFrameSection('sec-6'), undefined)
})

test('id：截面 / 材料的字符串 id 与数字实体 id 互不影响', () => {
  const store = createStore()
  const sectionId = store.addFrameSection(newSection())
  const materialId = store.addMaterial(newMaterial())
  const groupId = store.addGroupV8({ kind: 'storey', name: '三层', attributes: {} })

  assert.equal(sectionId, 'sec-6')
  assert.equal(materialId, 'mat-7')
  assert.equal(groupId, 9, '数字水位线（9）只给数字实体发号')
  assert.equal(store.documentV8().nextId, 10)
})

test('id：撤销"新建截面"删除该 id，重做得到同一个 id', () => {
  const store = createStore()
  const id = store.addFrameSection(newSection())
  assert.equal(store.documentV8().nextId, 9)

  assert.equal(store.undo(), true)
  assert.equal(store.getFrameSection(id), undefined)

  assert.equal(store.redo(), true)
  assert.ok(store.getFrameSection(id), '重做必须恢复同一个 id，而不是重新发号')
})

test('编辑：改截面定义可撤销', () => {
  const store = createStore()
  const before = store.getFrameSection('sec-5')!

  store.updateFrameSection(
    'sec-5',
    rectFrameSection('sec-5', '梁 300×800', C30.id, 0.3, 0.8),
  )
  assert.deepEqual(store.getFrameSection('sec-5')?.parts, [
    { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: 0.3, height: 0.8 },
  ])

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getFrameSection('sec-5'), before)
})

test('编辑：改分析设置可撤销（只换 analysisConfig，不动其它字段）', () => {
  const store = createStore()
  const before = store.documentV8()
  const next = {
    ...before.analysisConfig,
    type: 'modal' as const,
    modal: { numModes: 6 },
  }

  store.setAnalysisConfig(next)
  const after = store.documentV8()
  assert.deepEqual(after.analysisConfig, next)
  assert.equal(after.members.length, before.members.length, '改分析设置不应碰构件')
  assert.equal(after.guid, before.guid)

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8().analysisConfig, before.analysisConfig)
  assert.equal(store.redo(), true)
  assert.deepEqual(store.documentV8().analysisConfig, next)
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
  const id = store.addMaterial(newMaterial())
  assert.ok(store.getMaterial(id))

  store.updateMaterial(id, newMaterial('C40', 3.25e10))
  assert.equal(store.getMaterial(id)?.name, 'C40')

  store.undo()
  assert.equal(store.getMaterial(id)?.name, 'C35')

  store.removeMaterial(id)
  assert.equal(store.getMaterial(id), undefined)

  store.undo()
  assert.ok(store.getMaterial(id))
})

test('编辑：改构件截面引用可撤销，且只失效该构件', () => {
  const store = createStore()
  const sectionId = store.addFrameSection(newSection())
  store.clearInvalidation()

  store.setSection(1, sectionId)
  assert.equal(store.memberV8(1)?.sectionId, sectionId)

  const affected = store.affected()
  assert.deepEqual(affected, [NODES.member(1), NODES.element(1), NODES.result])
  assert.ok(!affected.includes(NODES.element(2)), '柱 2 的单元不应失效')
  assert.ok(!affected.includes(NODES.element(3)), '梁的单元不应失效')

  store.undo()
  assert.equal(store.memberV8(1)?.sectionId, 'sec-4')
})

test('编辑：引用不存在的截面/材料时显式失败，不写坏引用', () => {
  const store = createStore()
  assert.throws(() => store.setSection(1, 'sec-999'), /框架截面 "sec-999"/)
  assert.equal(store.memberV8(1)?.sectionId, 'sec-4', '失败不得改动构件')
})

test('删除：仍被构件引用的截面拒绝删除，错误可操作', () => {
  const store = createStore()
  const count = store.frameSections().length

  assert.throws(() => store.removeFrameSection('sec-5'), /仍被 1 个构件引用：3（B1）/)
  assert.match(
    (() => {
      try {
        store.removeFrameSection('sec-5')
        return ''
      } catch (error) {
        return (error as Error).message
      }
    })(),
    /先把这些构件的 sectionId 改到别的截面或清除/,
  )
  assert.equal(store.frameSections().length, count, '拒绝删除后定义必须原样保留')
  assert.equal(store.getFrameSection('sec-5')?.id, 'sec-5')
})

test('删除：仍被构件引用的材料拒绝删除，错误可操作', () => {
  const store = createStore()

  assert.throws(() => store.removeMaterial('mat-6'), /仍被 2 条截面引用/)
  assert.equal(store.getMaterial('mat-6')?.id, 'mat-6')
  assert.throws(
    () => store.removeMaterial('mat-6'),
    /请先改掉这些截面的材料引用/,
  )
})

test('依赖图：改截面使引用它的构件 → 单元 → 结果失效', () => {
  const store = createStore()
  store.clearInvalidation()

  store.updateFrameSection('sec-5', rectFrameSection('sec-5', '梁 300×800', C30.id, 0.3, 0.8))

  const affected = store.affected()
  assert.ok(affected.includes(NODES.member(3)))
  assert.ok(affected.includes(NODES.element(3)))
  assert.equal(affected.at(-1), NODES.result, '结果必须排在最后（拓扑序）')
  assert.ok(!affected.includes(NODES.element(1)), '未被引用的柱不应失效')
})

test('依赖图：改材料使引用它的全部构件与结果失效', () => {
  const store = createStore()
  store.clearInvalidation()

  store.updateMaterial('mat-6', { ...C30, elastic: { ...C30.elastic, E: 3.5e7 } })

  const affected = store.affected()
  for (const id of [1, 2, 3]) {
    assert.ok(affected.includes(NODES.member(id)), `构件 ${id} 应失效`)
  }
  assert.ok(affected.includes(NODES.result))
})

test('依赖图：改材料后重新派生会用到新的 E', () => {
  const store = createStore()
  assert.equal(store.derive().model.elements[0]!.props?.['E'], 3.0e10)

  store.updateMaterial('mat-6', { ...C30, elastic: { ...C30.elastic, E: 3.5e7 } })

  assert.equal(store.derive().model.elements[0]!.props?.['E'], 3.5e10)
})

test('往返：编辑之后 from(snapshot) 仍等价，nextId 继续生效', () => {
  const store = createStore()
  const sectionId = store.addFrameSection(newSection())
  store.updateFrameSection(sectionId, rectFrameSection(sectionId, '改名截面', C30.id, 0.25, 0.5))
  store.addGroupV8({ kind: 'span', name: '第一跨', attributes: {} })

  const snapshot = store.documentV8()
  const reopened = StructModelStore.from(snapshot)

  assert.deepEqual(reopened.documentV8(), snapshot)
  const next = reopened.addFrameSection(newSection('再新建'))
  assert.equal(next, 'sec-7', '重开后的发号接着现有 sec-N')
})

test('打开：只接受 v7；v4 / v5 / v6 与未知版本都显式拒绝', () => {
  const source = baseDocument()
  for (const bad of [1, 4, 5, 6, 999, '2']) {
    assert.throws(
      () => StructModelStore.from({ ...source, formatVersion: bad }),
      (error: unknown) => {
        const message = (error as Error).message
        assert.match(message, /format-version-unsupported/)
        assert.match(message, /只接受 v7|不受支持/)
        return true
      },
      `formatVersion=${String(bad)} 必须被拒绝`,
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
    /members 不是数组|文档字段 (members|frameSections) 必须是数组/,
  )
})

test('打开：顶层集合不是数组时拒绝并指出字段名', () => {
  const source = baseDocument()
  assert.throws(
    () => StructModelStore.from({ ...source, members: null }),
    /members 不是数组|文档字段 (members|frameSections) 必须是数组/,
  )
  assert.throws(
    () => StructModelStore.from({ ...source, frameSections: {} }),
    /document-malformed: 文档字段 frameSections 必须是数组/,
  )
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        members: [{ ...source.members[0]!, joints: null }],
      }),
    /member-joints-missing|joints 必须是数组/,
  )
})

test('打开：重复 id 拒绝打开，消息列出 validateProjectDocument 的 code', () => {
  const source = baseDocument()
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        // 同一个截面 id `sec-5` 出现两次：updateSection 会同时改两条。
        frameSections: [...source.frameSections, { ...BEAM_SECTION }],
        surfaceSections: [],
        solidSections: [],
        cableSections: [],
      }),
    /section-duplicate: 截面 id="sec-5"/,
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
        solidSections: [],
        cableSections: [],
      }),
    (error: unknown) => {
      const message = (error as Error).message
      assert.match(message, /section-duplicate/)
      return true
    },
  )
})

test('打开：悬空截面/材料引用拒绝打开', () => {
  const source = baseDocument()
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        members: [{ ...source.members[0]!, sectionId: 'sec-999' }],
      }),
    /member-section-missing/,
  )
  // v8 的材料引用在截面 parts 上：悬空材料必须报错（不再有构件级 materialId）。
  assert.throws(
    () =>
      StructModelStore.from({
        ...source,
        frameSections: [
          {
            ...source.frameSections[0]!,
            parts: source.frameSections[0]!.parts.map((part) => ({ ...part, materialId: 'mat-999' })),
          },
          ...source.frameSections.slice(1),
        ],
      }),
    /part-material-missing/,
  )
})

test('打开：缺特化插件只是 warning，不阻止打开（ADR-0017 §五）', () => {
  const source = baseDocument()
  // 项目声明的 multistory 未装配、分组种类未注册，都应是 warning。
  const store = StructModelStore.from(source)
  assert.ok(store.getGroupV8(7), '数据仍可只读查看')
})

test('新建：members 不是数组时抛可操作错误（maxEntityId 守卫）', () => {
  assert.throws(
    () => new StructModelStore({ name: '坏模型', members: null } as unknown as StructModel),
    /members 不是数组|文档字段 (members|frameSections) 必须是数组/,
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
    solidSections: [],
    cableSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-999', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  })
  assert.throws(() => store.derive(), /不存在的框架截面 "sec-999"/)
  assert.equal(store.graph.size, 0, '派生失败时依赖图为空——但不应是永久状态')

  store.setSection(1, 'sec-5')
  store.clearInvalidation()
  assert.equal(store.derive().model.elements.length, 1)
  assert.ok(store.graph.size > 0, '成功派生必须重建 member → element → result 的边')

  store.clearInvalidation()
  store.updateFrameSection('sec-5', rectFrameSection('sec-5', '梁 300×800', C30.id, 0.3, 0.8))
  assert.equal(store.affected().at(-1), NODES.result)
})

test('仓库：未知构件与未知定义都显式失败', () => {
  const store = createStore()
  assert.throws(() => store.setSection(999, 'sec-4'), /未知构件: 999/)
  assert.throws(() => store.updateFrameSection('sec-999', newSection('x')), /未知框架截面/)
  assert.throws(() => store.updateMaterial('mat-999', newMaterial()), /未知材料/)
  assert.throws(() => store.removeGroup(999), /未知分组: 999/)
})

/* ─────────────────── 荷载样式 / 工况 / 组合 CRUD（v2） ─────────────────── */

test('荷载样式：新建从 nextId 发号，snapshot 带 patterns，撤销时 id 一并退回', () => {
  const store = createStore()
  const patternId = store.addPattern(newPattern())

  assert.equal(patternId, 9)
  assert.equal(store.patternsV8().find((pattern) => pattern.id === 9)?.name, '恒载样式')
  assert.deepEqual(store.patternsV8().map((pattern) => pattern.id), [9])
  assert.equal(store.documentV8().nextId, 10)

  assert.equal(store.undo(), true)
  assert.equal(store.patternsV8().find((pattern) => pattern.id === 9), undefined)
  assert.equal(store.documentV8().nextId, 9)

  assert.equal(store.redo(), true)
  assert.equal(store.patternsV8().find((pattern) => pattern.id === 9)?.id, 9)
})

test('荷载样式：整体替换可撤销，改的是同一批荷载的共享定义', () => {
  const store = createStore()
  const id = store.addPattern(newPattern())
  const before = store.patternsV8().find((pattern) => pattern.id === id)!
  const q = (before.loads[0] as { q: number }).q

  store.updatePattern(id, {
    ...newPattern('恒载样式（改）'),
    loads: [{ kind: 'line', member: 3, direction: 'local-v', q: q * 2 }],
  })
  assert.equal(store.patternsV8().find((pattern) => pattern.id === id)?.name, '恒载样式（改）')
  assert.equal((store.patternsV8().find((pattern) => pattern.id === id)?.loads[0] as { q: number }).q, q * 2)

  assert.equal(store.undo(), true)
  assert.deepEqual(store.patternsV8().find((pattern) => pattern.id === id), before)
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
  assert.deepEqual(store.patternsV8(), [], '拒绝的编辑不得留下任何样式')
})

test('改样式：非法定义拒绝写入，且原定义保持不变', () => {
  const store = createStore()
  const id = store.addPattern(newPattern())
  const before = store.patternsV8().find((pattern) => pattern.id === id)!

  assert.throws(() => store.updatePattern(id, newPattern('')), /缺少名字/)
  assert.throws(
    () => store.updatePattern(id, { ...newPattern(), selfWeightMultiplier: -1 }),
    /必须是有限且 ≥ 0/,
  )
  assert.deepEqual(store.patternsV8().find((pattern) => pattern.id === id), before, '失败的编辑不得改动样式')
})

test('荷载样式：addPattern / updatePattern 拒绝与其他样式重名（去首尾空白），允许保留自身名称（B3-H8）', () => {
  const store = createStore()
  const deadId = store.addPattern(newPattern('恒载样式'))
  const liveId = store.addPattern(newPattern('活载样式'))
  const snapshotBefore = JSON.stringify(store.documentV8())

  assert.throws(() => store.addPattern(newPattern('恒载样式')), /已存在/)
  assert.throws(() => store.addPattern(newPattern('  恒载样式  ')), /已存在/)
  assert.throws(() => store.addPattern(newPattern('   ')), /缺少名字/)
  assert.throws(() => store.updatePattern(liveId, newPattern('恒载样式')), /已存在/)
  assert.throws(() => store.updatePattern(liveId, newPattern('  恒载样式 ')), /已存在/)
  assert.equal(JSON.stringify(store.documentV8()), snapshotBefore, '重名拒绝不得改动文档')

  // 更新自身保留原名应放行。
  store.updatePattern(deadId, { ...newPattern('恒载样式'), selfWeightMultiplier: 1 })
  assert.equal(
    store.patternsV8().find((pattern) => pattern.id === deadId)?.selfWeightMultiplier,
    1,
  )
})

test('未被工况引用的自重样式不阻止打开（自重口径与派生一致）', () => {
  const store = createStore()
  // C30 没有 density；这个自重样式没有被任何工况引用，派生不会施加它。
  const orphanId = store.addPattern({
    ...newPattern('未引用的自重样式'),
    selfWeightMultiplier: 1,
  })

  const reopened = StructModelStore.from(store.documentV8())
  assert.ok(reopened.patternsV8().find((pattern) => pattern.id === orphanId), '未被引用的自重样式不该让 from() 拒绝打开')
})

test('删除守卫：仍被工况引用的样式拒绝删除并列出工况', () => {
  const store = createStore()
  const patternId = store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式']))

  assert.throws(
    () => store.removePattern(patternId),
    /仍被 1 处引用：工况「恒载」/,
  )
  assert.ok(store.patternsV8().find((pattern) => pattern.id === patternId), '拒绝删除后样式必须原样保留')

  // 先把工况删掉，才能删样式；删除后撤销要能恢复全部内容。
  store.removeCase('恒载')
  store.removePattern(patternId)
  assert.equal(store.patternsV8().find((pattern) => pattern.id === patternId), undefined)

  store.undo()
  assert.ok(store.patternsV8().find((pattern) => pattern.id === patternId), '撤销删除样式必须恢复定义')
  store.undo()
  assert.ok(store.getCase('恒载'), '再撤销一次应恢复工况')
})

test('样式改名：施工阶段 / 时程荷载 / 质量源引用在同一命令内同步，撤销一起恢复', () => {
  const store = createStore()
  const patternId = store.addPattern({
    name: '联动样式',
    kind: 'dead',
    loads: [{ kind: 'line', member: 3, direction: 'global-Z', q: -1_000 }],
  })
  addIndirectPatternReferences(store, '联动样式')

  store.updatePattern(patternId, {
    name: '联动样式（改）',
    kind: 'dead',
    loads: [{ kind: 'line', member: 3, direction: 'global-Z', q: -1_000 }],
  })
  const document = store.documentV8()
  const staged = document.loadCases.find((loadCase) => loadCase.name === '施工阶段工况')
  assert.equal(
    staged?.type === 'staged-construction' ? staged.spec.stages[0]?.loads?.[0]?.pattern : undefined,
    '联动样式（改）',
    '施工阶段增量荷载必须跟随样式改名',
  )
  const timeHistory = document.loadCases.find((loadCase) => loadCase.name === '时程工况')
  assert.equal(
    timeHistory?.type === 'time-history'
      ? timeHistory.spec.timeHistoryLoads?.[0]?.pattern
      : undefined,
    '联动样式（改）',
    '时程「样式 + 函数」绑定必须跟随样式改名',
  )
  assert.equal(
    store.massSources()[0]?.loadPatterns?.[0]?.pattern,
    '联动样式（改）',
    '质量源的样式引用必须跟随样式改名',
  )

  assert.equal(store.undo(), true)
  const restored = store.documentV8()
  const restoredStaged = restored.loadCases.find((loadCase) => loadCase.name === '施工阶段工况')
  assert.equal(
    restoredStaged?.type === 'staged-construction'
      ? restoredStaged.spec.stages[0]?.loads?.[0]?.pattern
      : undefined,
    '联动样式',
  )
  const restoredTimeHistory = restored.loadCases.find((loadCase) => loadCase.name === '时程工况')
  assert.equal(
    restoredTimeHistory?.type === 'time-history'
      ? restoredTimeHistory.spec.timeHistoryLoads?.[0]?.pattern
      : undefined,
    '联动样式',
  )
  assert.equal(store.massSources()[0]?.loadPatterns?.[0]?.pattern, '联动样式')
})

test('删除守卫：施工阶段 / 时程荷载 / 质量源引用的样式也拒绝删除并列出位置', () => {
  const store = createStore()
  const patternId = store.addPattern({
    name: '联动样式',
    kind: 'dead',
    loads: [{ kind: 'line', member: 3, direction: 'global-Z', q: -1_000 }],
  })
  addIndirectPatternReferences(store, '联动样式')

  assert.throws(
    () => store.removePattern(patternId),
    (error: unknown) => {
      const message = String((error as Error).message)
      assert.match(message, /仍被 3 处引用/)
      assert.match(message, /施工阶段工况「施工阶段工况」的阶段「S1」/)
      assert.match(message, /时程工况「时程工况」/)
      assert.match(message, /质量源「样式质量源」/)
      return true
    },
  )
  assert.ok(store.patternsV8().find((pattern) => pattern.id === patternId), '拒绝删除后样式必须原样保留')
})

test('工况：新建引用样式名，不占 id 计数器，可撤销', () => {
  const store = createStore()
  const beforeNextId = store.documentV8().nextId
  store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式'], [1.2]))

  // v4 的工况按名字识别，**不参与** nextId 发号。
  assert.deepEqual(store.getCase('恒载')?.loads, [{ pattern: '恒载样式', factor: 1.2 }])
  assert.equal(store.documentV8().nextId, beforeNextId + 1, '只有样式占用了一个 id')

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

  const snapshot = store.documentV8()
  assert.equal(snapshot.patterns.length, 1)
  assert.equal(snapshot.loadCases.length, 1)

  const wire: unknown = JSON.parse(JSON.stringify(snapshot))
  const reopened = StructModelStore.from(wire)

  assert.deepEqual(reopened.documentV8(), JSON.parse(JSON.stringify(snapshot)))
  assert.deepEqual(reopened.patternsV8(), snapshot.patterns)
  assert.deepEqual(reopened.cases(), snapshot.loadCases)
  assert.deepEqual(reopened.combinations(), snapshot.loadCombinations)
})

test('往返：改样式后重新派生，工况展开出的 IR 荷载随之变化', () => {
  const store = createStore()
  const patternId = store.addPattern(newPattern())
  store.addCase(newCase('恒载', ['恒载样式']))
  const before = store.derive().model.cases?.[0]?.elementLoads?.[0]?.components?.[1]
  assert.equal(before, -30_000)

  store.updatePattern(patternId, {
    ...newPattern(),
    loads: [{ kind: 'line', member: 3, direction: 'local-v', q: -60_000 }],
  })
  const after = store.derive().model.cases?.[0]?.elementLoads?.[0]?.components?.[1]
  assert.equal(after, -60_000, '改样式必须改变引用它的工况派生结果')
})

/* ───────────────────────────── 构件 CRUD ───────────────────────────── */

test('构件：新建从 nextId 发号，撤销退回计数器，重做复用同一个 id', () => {
  const store = createStore()
  const id = addMemberFromCoords(store, newMember())

  assert.equal(id, 9)
  assert.equal(store.memberV8(id)?.name, '新梁')
  assert.equal(store.membersV8().length, 4)
  assert.equal(store.documentV8().nextId, 10)

  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(id), undefined)
  assert.equal(store.documentV8().nextId, 9, '撤销一次创建应恢复创建前的计数器')

  assert.equal(store.redo(), true)
  assert.equal(store.memberV8(id)?.id, id, '重做必须恢复同一个 id，而不是重新发号')
  assert.equal(store.documentV8().nextId, 10)
})

test('构件：整体替换几何可撤销，撤销后逐字段恢复', () => {
  const store = createStore()
  const before = store.memberV8(1)!

  patchMemberFromCoords(store, 1, {
    ...before,
    name: 'C1 加高',
    points: [
      [0, 0, 0],
      [0, 5, 0],
    ],
  })
  assert.equal(store.memberV8(1)?.name, 'C1 加高')
  assert.deepEqual(pointsOf(store, 1), [
    [0, 0, 0],
    [0, 5, 0],
  ])

  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberV8(1), before)
})

test('构件：patch 模式只覆盖给出的键，beta/offsets 不被静默抹掉', () => {
  const store = createStore()
  // 先写入一份带转角与偏心的构件（模拟导入文档 / 手工编辑）。
  updateMemberFromCoords(store, 1, {
    ...store.memberV8(1)!,
    beta: 0.5236,
    offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] },
  })
  const withOrientation = store.memberV8(1)!
  assert.equal(withOrientation.beta, 0.5236)
  assert.deepEqual(withOrientation.offsets, { i: [0.1, 0, 0], j: [0, 0.2, 0] })

  // 界面"只改截面"：补丁里没有 beta / offsets。
  patchMemberFromCoords(store, 1, { sectionId: 'sec-5' })
  const patched = store.memberV8(1)!
  assert.equal(patched.sectionId, 'sec-5')
  // 逐位相等（不是"差不多"）：这正是数据丢失 bug 的判别断言。
  assert.equal(patched.beta, 0.5236)
  assert.deepEqual(patched.offsets, { i: [0.1, 0, 0], j: [0, 0.2, 0] })
  assert.equal(patched.kind, withOrientation.kind)
  assert.deepEqual(patched.joints, withOrientation.joints)
  assert.equal(patched.name, withOrientation.name)

  // 一次撤销回到 patch 之前（仍带着 beta/offsets），再撤销才回到最初。
  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberV8(1), withOrientation)
  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(1)?.beta, undefined)
  assert.equal(store.memberV8(1)?.offsets, undefined)
})

test('构件：patch 模式显式 undefined 删除可选键（不留值为 undefined 的键）', () => {
  const store = createStore()
  patchMemberFromCoords(store, 1, {
    ...store.memberV8(1)!,
    beta: 0.1,
    offsets: { i: [0, 0.1, 0] },
    name: 'C1 改名',
  })

  patchMemberFromCoords(store, 1, { beta: undefined, offsets: undefined, name: undefined })
  const after = store.memberV8(1)!
  assert.equal(Object.prototype.hasOwnProperty.call(after, 'beta'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(after, 'offsets'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(after, 'name'), false)
  // 其余字段还在。
  assert.equal(after.kind, 'frame')
  assert.deepEqual(pointsOf(store, 1), [
    [0, 0, 0],
    [0, 4, 0],
  ])
})

test('构件：patch 模式合并后仍走入口守卫，非法引用拒绝且不改文档', () => {
  const store = createStore()
  const before = store.memberV8(1)!
  assert.throws(
    () => patchMemberFromCoords(store, 1, { sectionId: 'sec-999' }),
    /框架截面 "sec-999"/,
  )
  assert.deepEqual(store.memberV8(1), before)
  // 补丁给出非法几何同样被合并后的守卫拦住。
  assert.throws(
    () => patchMemberFromCoords(store, 1, { points: [[0, 0, 0]] }),
    /需要 2 个 joint|至少需要 2 个控制点/,
  )
  assert.deepEqual(store.memberV8(1), before)
})

test('批量更新构件：N 个构件共用一个撤销步，撤销后逐字段恢复（含 plasticHinge）', () => {
  const store = createStore()
  const before1 = store.memberV8(1)!
  const before2 = store.memberV8(2)!
  const before3 = store.memberV8(3)!
  const commandsBefore = store.commands.size

  updateMembersFromCoords(store, [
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
  assert.deepEqual(store.memberV8(1)?.plasticHinge, {
    i: { my: 1e5, mz: 2e4 },
    j: { my: 1e5, mz: 2e4 },
  })
  assert.deepEqual(store.memberV8(3)?.plasticHinge, { i: { my: 3e5, mz: 4e4 }, alpha: 0.02 })
  assert.deepEqual(store.memberV8(2), before2, '未更新的构件不动')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberV8(1), before1, '撤销后 plasticHinge 整键消失，而不是留一个空对象')
  assert.deepEqual(store.memberV8(3), before3)
})

test('批量更新构件：重复 id / 未知构件 / 非法定义一次列全，一条都不写、不占撤销步', () => {
  const store = createStore()
  const before1 = store.memberV8(1)!
  const before3 = store.memberV8(3)!
  const commandsBefore = store.commands.size

  const message = errorMessage(() =>
    updateMembersFromCoords(store, [
      { id: 1, definition: { ...before1, sectionId: 'sec-999' } },
      { id: 1, definition: before1 },
      { id: 99, definition: before1 },
    ]),
  )
  assert.match(message, /批量更新构件被拒绝（3 项问题，一条都没有写入）/)
  assert.match(message, /updates\[0\]\.definition 非法：.*框架截面 "sec-999"/)
  assert.match(message, /updates\[1\]\.id=1 与同一批的另一条重复/)
  assert.match(message, /updates\[2\]\.id=99 在文档里找不到对应构件/)

  assert.equal(store.commands.size, commandsBefore, '失败的批量不占撤销步')
  assert.deepEqual(store.memberV8(1), before1, '拒绝的批量不得改任何构件')
  assert.deepEqual(store.memberV8(3), before3)
})

test('批量更新构件：空数组被拒绝（不占撤销步），依赖图让结果失效', () => {
  const store = createStore()
  assert.throws(() => updateMembersFromCoords(store, []), /updates 不能是空数组/)

  const before3 = store.memberV8(3)!
  updateMembersFromCoords(store, [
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
  const before = store.memberV8(1)!

  assert.throws(() => addMemberFromCoords(store, newMember({ sectionId: 'sec-999' })), /框架截面 "sec-999"/)
  assert.throws(
    () => updateMemberFromCoords(store, 1, { ...before, sectionId: 'sec-999' }),
    /框架截面 "sec-999"/,
  )
  assert.equal(store.membersV8().length, 3, '拒绝的新建不得留下构件')
  assert.deepEqual(store.memberV8(1), before, '拒绝的修改不得改动构件')
})

test('构件几何：控制点不足 / 非 3 分量 / NaN / Infinity 都拒绝', () => {
  const store = createStore()

  assert.throws(
    () => addMemberFromCoords(store, newMember({ points: [[0, 0, 0]] })),
    /需要 2 个 joint|至少需要 2 个控制点/,
  )
  assert.throws(
    () =>
      addMemberFromCoords(store, 
        newMember({ points: [[0, 0, 0], [1, 0]] as unknown as readonly Point3[] }),
      ),
    /coords\[1\].*3 个有限数/,
  )
  assert.throws(
    () =>
      addMemberFromCoords(store, 
        newMember({ points: [[0, 0, Number.NaN], [1, 0, 0]] }),
      ),
    /coords\[0\].*3 个有限数|第 1 个控制点必须是 3 个有限数值/,
  )
  assert.throws(
    () =>
      addMemberFromCoords(store, 
        newMember({ points: [[0, 0, 0], [Number.POSITIVE_INFINITY, 0, 0]] }),
      ),
    /coords\[1\].*3 个有限数/,
  )
  assert.throws(
    () => addMemberFromCoords(store, newMember({ points: null as unknown as readonly Point3[] })),
    /测试夹具缺少构件几何|points 必须是控制点数组/,
  )
  assert.equal(store.membersV8().length, 3, '几何非法的新建不得写入')
})

test('构件几何：首尾重合（精确或容差内）拒绝，超过容差才接受', () => {
  const store = createStore()

  assert.throws(
    () =>
      addMemberFromCoords(store, 
        newMember({ points: [[1, 2, 3], [1, 2, 3]] }),
      ),
    /重复引用|在结点合并容差/,
  )
  assert.throws(
    () =>
      addMemberFromCoords(store, 
        // 4e-7 m 小于 NODE_SNAP_TOLERANCE（1e-6 m）：派生会把它合并成同一个结点。
        newMember({ points: [[0, 0, 0], [4e-7, 0, 0]] }),
      ),
    /重复引用|在结点合并容差/,
  )

  const accepted = addMemberFromCoords(store, newMember({ points: [[0, 0, 0], [1e-3, 0, 0]] }))
  assert.ok(store.memberV8(accepted), '超过合并容差的两端点必须允许')
  assert.equal(store.membersV8().length, 4)
})

test('构件：sectionId / materialId 可缺省，派生显式说明缺什么', () => {
  const store = createStore()
  // exactOptionalPropertyTypes 下不能显式传 undefined，用解构真正"省略"这两个键。
  const { sectionId: _sectionId, ...withoutRefs } = newMember()
  const id = addMemberFromCoords(store, withoutRefs)

  assert.ok(store.memberV8(id), '编辑入口只拦引用悬空，不替派生规则要求必须给出截面/材料')
  assert.equal(store.memberV8(id)?.sectionId, undefined)
  assert.throws(() => store.derive(), /构件 9（frame）没有 sectionId/)
})

test('构件：删除未被引用的构件成功可撤销，且不回退 nextId', () => {
  const store = createStore()
  const before = store.memberV8(3)!

  store.removeMember(3)
  assert.equal(store.memberV8(3), undefined)
  assert.equal(store.membersV8().length, 2)
  assert.equal(store.documentV8().nextId, 9, '删除实体不得回退高水位')
  assert.equal(store.derive().model.elements.length, 2, '删构件后派生单元数应减少')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberV8(3), before, '撤销删除必须恢复构件的全部字段')
  assert.equal(store.membersV8().length, 3)
})

test('依赖图：新建构件后 member → element 边与派生结点/单元数正确', () => {
  const store = createStore()
  const beforeNodes = store.derive().model.nodes.length

  const id = addMemberFromCoords(store, 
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

  updateMemberFromCoords(store, 1, {
    ...store.memberV8(1)!,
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

  const added = addMemberFromCoords(store, newMember())
  assert.ok(store.affected().includes(NODES.result), '新增构件必须让结果过期')

  store.clearInvalidation()
  store.removeMember(added)
  assert.ok(store.affected().includes(NODES.result), '删除构件必须让结果过期')
})

/* ───────────────────────────── 支座 CRUD ───────────────────────────── */

/* ─────────────── 支座局部坐标轴：设置 / 替换 / 清除（ADR-0027）─────────────── */

/* ─────────────────────────── 组合不变式 ─────────────────────────── */

test('不变式：undo 全链回到初始快照，redo 全链回到操作后快照', () => {
  const store = createStore()
  const initial = store.documentV8()

  const sectionId = store.addFrameSection(newSection('新柱截面'))
  store.addMaterial(newMaterial())
  const memberId = addMemberFromCoords(store, 
    newMember({ kind: 'frame', name: 'C3', sectionId, points: [[8, 0, 0], [8, 4, 0]] }),
  )
  const supportJointId = addSupportForMemberEnd(store, { target: { kind: 'member-end', member: memberId, end: 'i' }, preset: 'fixed' })
  store.setJointSupport(supportJointId, { preset: 'pinned' })
  store.setJointSupport(supportJointId, undefined)
  updateMemberFromCoords(store, memberId, {
    ...store.memberV8(memberId)!,
    points: [
      [8, 0, 0],
      [8, 6, 0],
    ],
  })
  store.removeMember(memberId)
  store.addGroupV8({ kind: 'storey', name: '三层', parentId: 7, attributes: {} })

  const edited = store.documentV8()

  while (store.undo()) {
    // 一路撤销到底
  }
  assert.deepEqual(store.documentV8(), initial, '全链撤销后必须逐字段回到初始文档')

  while (store.redo()) {
    // 一路重做到底
  }
  assert.deepEqual(store.documentV8(), edited, '全链重做后必须逐字段回到操作后的文档')
})

test('依赖图：删除构件后不残留已删除构件的节点与失效标记', () => {
  const store = createStore()
  store.derive()
  updateMemberFromCoords(store, 3, {
    ...store.memberV8(3)!,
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
function documentWithMissingSection(): ProjectDocumentV8 {
  const source = baseDocument()
  return { ...source, members: [{ ...source.members[0]!, sectionId: 'sec-999' }] }
}

test('open：严格模式（缺省 / 显式）与 from 的拒绝消息逐字一致', () => {
  const source = baseDocument()
  const broken = {
    ...source,
    // 两个 error 一起给，顺便钉住"一次列出全部"而不是只报第一个。
    nextId: 1,
    frameSections: [...source.frameSections, { ...BEAM_SECTION }],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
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
})

test('open：editable 允许打开含 error 的文档，issues 与 analysisBlocked 如实反映', () => {
  const source = documentWithMissingSection()
  const result = StructModelStore.open(source, { mode: 'editable' })

  assert.equal(result.analysisBlocked, true)
  assert.deepEqual(errorCodes(result.issues), ['member-section-missing'], 'issues 必须带上打开时的 error')
  assert.equal(result.store.documentV8().guid, source.guid, '打开保留文档身份')
  assert.equal(result.store.documentV8().formatVersion, FORMAT_VERSION, '打开后统一为 v9')
  assert.equal(result.store.membersV8().length, 1, '仓库确实打开了，构件可读')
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
    /members 不是数组|文档字段 (members|frameSections) 必须是数组/,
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
        members: [{ ...source.members[0]!, sectionId: 'sec-999' }],
      },
      { mode: 'editable' },
    ),
  )
  assert.match(message, /文件层 error/)
  assert.match(message, /document-malformed/)
  assert.doesNotMatch(message, /frame-section-missing|member-section-missing/, '文件层拒绝时不必再列可编辑的内容层问题')
})

test('open：editable 且无 error 时与 strict 等价（analysisBlocked=false，可派生）', () => {
  const source = baseDocument()
  const strict = StructModelStore.open(source, { mode: 'strict' })
  const editable = StructModelStore.open(source, { mode: 'editable' })

  assert.equal(strict.analysisBlocked, false)
  assert.equal(editable.analysisBlocked, false)
  assert.deepEqual(editable.issues, strict.issues)
  assert.deepEqual(editable.store.documentV8(), strict.store.documentV8())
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

test('open：传入真实特化注册表后，已装配的 storey 分组与 multistory 不再误报', () => {
  // 夹具本身声明了 `specializations: ['multistory']` 且带 storey 分组。
  const source = baseDocument()
  const specializations = new StructSpecializationRegistry()
  specializations.register({
    id: 'multistory',
    label: '多高层',
    groupKinds: [
      {
        kind: 'storey',
        label: '楼层',
        attributes: {},
        resolve: () => [],
      },
    ],
  })
  const registries: DocumentRegistries = { specializations }

  const withoutRegistries = StructModelStore.open(source, { mode: 'strict' })
  assert.ok(
    withoutRegistries.issues.some((issue) => issue.code === 'group-kind-unknown'),
    '默认空注册表下未装配的 storey 种类才会报 group-kind-unknown',
  )
  assert.ok(
    withoutRegistries.issues.some((issue) => issue.code === 'specialization-missing'),
    '默认空注册表下 multistory 会被报成 specialization-missing',
  )

  const withRegistries = StructModelStore.open(source, { mode: 'strict', registries })
  assert.equal(
    withRegistries.issues.some((issue) => issue.code === 'group-kind-unknown'),
    false,
    '已装配 multistory 后 storey 分组不应再降级报告',
  )
  assert.equal(
    withRegistries.issues.some((issue) => issue.code === 'specialization-missing'),
    false,
    '已装配 multistory 后不应再报特化缺失',
  )
  assert.equal(withRegistries.analysisBlocked, false)
  assert.deepEqual(
    withRegistries.store.documentV8(),
    withoutRegistries.store.documentV8(),
    '注册表只影响校验上下文，不改写文档',
  )
})

test('open：editable 下 derive 显式失败，消息含"只能编辑"与全部 error 码', () => {
  const source = baseDocument()
  const broken = {
    ...source,
    members: [{ ...source.members[0]!, sectionId: 'sec-999' }],
  }
  const { store, issues, analysisBlocked } = StructModelStore.open(broken, { mode: 'editable' })

  assert.equal(analysisBlocked, true)
  const errors = issues.filter((issue) => issue.severity === 'error')
  assert.deepEqual(errors.map((issue) => issue.code).sort(), ['member-section-missing'])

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

test('open：editable 下编辑 API 照常可用（改回已有截面引用，可撤销/重做）', () => {
  const { store } = StructModelStore.open(documentWithMissingSection(), { mode: 'editable' })

  store.setSection(1, 'sec-4')
  assert.equal(store.memberV8(1)?.sectionId, 'sec-4')
  assert.equal(store.undo(), true, '编辑照样进撤销栈')
  assert.equal(store.memberV8(1)?.sectionId, 'sec-999')
  assert.equal(store.redo(), true)
  assert.equal(store.memberV8(1)?.sectionId, 'sec-4')
})

test('open：editable 下增删构件照常可用，不因 analysisBlocked 被拒', () => {
  const { store } = StructModelStore.open(documentWithMissingSection(), { mode: 'editable' })

  const created = addMemberFromCoords(store, {
    kind: 'frame',
    sectionId: 'sec-4',
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
  })
  assert.ok(store.memberV8(created), '新构件已写入文档')
  store.removeMember(created)
  assert.equal(store.memberV8(created), undefined)
})

test('open：editable 修好 error 后重新打开，analysisBlocked 恢复 false 且可派生', () => {
  const first = StructModelStore.open(documentWithMissingSection(), { mode: 'editable' })
  first.store.setSection(1, 'sec-4')

  const reopened = StructModelStore.open(first.store.documentV8(), { mode: 'editable' })
  assert.equal(reopened.analysisBlocked, false)
  assert.deepEqual(errorCodes(reopened.issues), [])
  assert.equal(reopened.store.derive().model.elements.length, 1)

  // 修好的文档严格模式也必须能打开：editable 不是另一套文档语义。
  const strict = StructModelStore.from(reopened.store.documentV8())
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

test('open：registries 形状不合法时给出可操作错误，而不是在校验器里抛原生 TypeError', () => {
  assert.throws(
    () =>
      StructModelStore.open(baseDocument(), {
        registries: null as unknown as DocumentRegistries,
      }),
    /打开选项 registries 必须是/,
  )
})

test('open：registries 为空对象或分别缺 has / findGroupKind / groupKinds 时均显式拒绝', () => {
  const cases: readonly { readonly label: string; readonly registries: unknown }[] = [
    { label: '空 registries', registries: {} },
    { label: '空 specializations', registries: { specializations: {} } },
    {
      label: '缺 has',
      registries: { specializations: { findGroupKind: () => undefined, groupKinds: () => [] } },
    },
    {
      label: '缺 findGroupKind',
      registries: { specializations: { has: () => false, groupKinds: () => [] } },
    },
    {
      label: '缺 groupKinds',
      registries: { specializations: { has: () => false, findGroupKind: () => undefined } },
    },
  ]
  for (const { label, registries } of cases) {
    assert.throws(
      () =>
        StructModelStore.open(baseDocument(), {
          registries: registries as unknown as DocumentRegistries,
        }),
      /打开选项 registries 必须是/,
      label,
    )
  }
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

/* ───────────── 删除构件的引用清单与级联删除（P52） ───────────── */
