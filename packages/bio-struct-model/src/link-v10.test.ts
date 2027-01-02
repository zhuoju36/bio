/**
 * v10 Link 能力：属性库 CRUD、Link 派生（属性 / 局部轴 / fixed / 1-joint 落地 /
 * 同坐标不同 joint / 2D 拒绝 / 非线性 Link 线性工况 warning）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  FORMAT_VERSION_COORDINATE,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  LinkPropertyDef,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { DEFAULT_RULES, deriveAnalysisModelV8 } from './derive.ts'
import { StructModelStore } from './store.ts'
import { materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const SECTION = rectFrameSection('sec-4', '梁 300×600', 'mat-5', 0.3, 0.6)
const C30 = materialOf({ id: 'mat-5', name: 'C30', kind: 'concrete', E: 3e10 })

function baseDocumentV6(): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: 'v10 Link',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 9,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: SECTION.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function baseDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6()).document
}

function linearProperty(id = 'linkprop-1', name = '线性连接'): LinkPropertyDef {
  return {
    id,
    name,
    type: 'linear',
    directions: {
      U1: { effectiveStiffness: 1e6, effectiveDamping: 20 },
      U2: { effectiveStiffness: 2e6 },
      U3: { effectiveStiffness: 3e6 },
      R1: { effectiveStiffness: 1e4 },
    },
  }
}

function addLinkMember(
  store: StructModelStore,
  coords: readonly Point3[],
  attributes: Record<string, unknown>,
  options: { readonly snap?: boolean } = {},
): number {
  let id = 0
  store.transaction('新建 Link', (tx) => {
    const joints = tx
      .addJoints(coords, { snap: options.snap ?? true })
      .map((joint) => joint.id)
    id = tx.addMemberV8({ kind: 'link', joints, ...attributes } as never, {
      refresh: false,
    })
  })
  return id
}

function linkProps(store: StructModelStore, memberId: number): Record<string, unknown> {
  void memberId
  const result = deriveAnalysisModelV8(store.documentV8())
  // Link 单元不在 memberToElements 里（保持既有口径）；测试里每个 store 只有一条 Link。
  const element = result.model.elements.find((candidate) => candidate.type === 'link')
  return (element?.props ?? {}) as Record<string, unknown>
}

test('Link 属性库：add / update / remove 可撤销，name 唯一，引用保护', () => {
  const store = StructModelStore.from(baseDocument())
  const commandsBefore = store.commands.size

  const property = linearProperty()
  const id = store.addLinkProperty(property)
  assert.equal(id, 'linkprop-1')
  assert.deepEqual(store.getLinkProperty('linkprop-1'), property)
  assert.equal(store.commands.size, commandsBefore + 1)

  // 重复 id / name 被 v10 校验器拒绝，且不入撤销栈。
  assert.throws(() => store.addLinkProperty(linearProperty()), /link-property-id-duplicate/)
  assert.throws(
    () => store.addLinkProperty(linearProperty('linkprop-2', '线性连接')),
    /link-property-name-duplicate/,
  )
  assert.equal(store.commands.size, commandsBefore + 1)

  // 非法字段（缺少 effectiveStiffness）拒绝。
  assert.throws(
    () =>
      store.addLinkProperty({
        id: 'bad',
        name: '坏属性',
        type: 'linear',
        directions: { U1: {} as never },
      }),
    /effectiveStiffness/,
  )
  assert.equal(store.commands.size, commandsBefore + 1)

  // 无 id 时自动分配 linkprop-N。
  const autoId = store.addLinkProperty({ ...linearProperty('', '自动 id') })
  assert.equal(autoId, 'linkprop-2')

  const { id: _ignoredId, ...renamed } = linearProperty('ignored', '改名')
  void _ignoredId
  store.updateLinkProperty('linkprop-1', renamed)
  assert.equal(store.getLinkProperty('linkprop-1')?.name, '改名')

  // 撤销 / 重做（新增）——一次命令一步。
  const beforeUndo = store.documentV8()
  store.undo()
  assert.equal(store.getLinkProperty('linkprop-1')?.name, '线性连接')
  store.redo()
  assert.deepEqual(store.documentV8(), beforeUndo)

  // 被 Link 引用时拒绝删除并列出构件。
  const linkId = addLinkMember(store, [
    [0, 0, 4],
    [1, 0, 4],
  ], { linkPropertyId: 'linkprop-1' })
  assert.throws(
    () => store.removeLinkProperty('linkprop-1'),
    new RegExp(`仍被 1 根 Link 构件引用.*构件 ${linkId}`),
  )

  // 不允许把唯一属性引用清成内联六刚度。
  assert.throws(
    () =>
      store.updateMemberV8(
        linkId,
        { linkPropertyId: null, stiffness: [0, 0, 1e6, 0, 0, 0] } as never,
        'patch',
      ),
    /stiffness/,
  )

  // 改引用到另一条属性后才可删，并撤销恢复。
  store.updateMemberV8(linkId, { linkPropertyId: 'linkprop-2' }, 'patch')
  store.removeLinkProperty('linkprop-1')
  assert.equal(store.getLinkProperty('linkprop-1'), undefined)
  store.undo()
  assert.ok(store.getLinkProperty('linkprop-1') !== undefined)
})

test('Link 派生：linkPropertyId 生成 k/c、属性类型、方向与局部轴', () => {
  const store = StructModelStore.from(baseDocument())
  store.addLinkProperty(linearProperty())
  // 两个不同 joint 同坐标 = 合法零长 Link；linkAxes 定义局部轴。
  const linkId = addLinkMember(
    store,
    [
      [2, 0, 4],
      [2, 0, 4],
    ],
    {
      linkPropertyId: 'linkprop-1',
      linkAxes: { x: [0, 1, 0], y: [0, 0, 1] },
      beta: 0.1,
    },
    { snap: false },
  )
  const props = linkProps(store, linkId)
  assert.equal(props['k1'], 1e6)
  assert.equal(props['k2'], 2e6)
  assert.equal(props['k3'], 3e6)
  assert.equal(props['k4'], 1e4)
  assert.equal(props['k5'], 0)
  assert.equal(props['c1'], 20)
  assert.equal(props['linkPropertyId'], 'linkprop-1')
  assert.equal(props['linkPropertyType'], 'linear')
  assert.equal(props['beta'], 0.1)
  const axes = props['axes'] as readonly number[][]
  assert.deepEqual(axes[0], [0, 1, 0])
  assert.deepEqual(axes[1], [0, 0, 1])
  assert.deepEqual(axes[2], [1, 0, 0])
  assert.deepEqual((props['directions'] as Record<string, unknown>)['U1'], {
    effectiveStiffness: 1e6,
    effectiveDamping: 20,
  })

  // 两个不同 joint 同坐标不得合并成自连接。
  const result = deriveAnalysisModelV8(store.documentV8())
  const element = result.model.elements.find((candidate) => candidate.type === 'link')
  assert.deepEqual(element?.nodes.length, 2)
  assert.notEqual(element?.nodes[0], element?.nodes[1])
  assert.ok(!result.warnings.some((warning) => warning.code === 'link-self-connection'))
})

test('Link 派生：fixed 方向、1-joint 落地 Link（虚拟固定结点）、2D 拒绝', () => {
  const store = StructModelStore.from(baseDocument())
  store.addLinkProperty({
    id: 'fixed-prop',
    name: '固定方向',
    type: 'linear',
    directions: {
      U1: { effectiveStiffness: 0, fixed: true },
      U2: { effectiveStiffness: 1e6 },
    },
  })
  const fixedLinkId = addLinkMember(
    store,
    [
      [1, 0, 4],
      [2, 0, 4],
    ],
    { linkPropertyId: 'fixed-prop' },
  )
  assert.deepEqual(linkProps(store, fixedLinkId)['fixed'], [true, false, false, false, false, false])

  const groundLinkId = addLinkMember(store, [[3, 0, 4]], {
    linkPropertyId: 'fixed-prop',
    linkGround: true,
  })
  const result = deriveAnalysisModelV8(store.documentV8())
  void groundLinkId
  const groundElement = result.model.elements.find(
    (element) => element.type === 'link' && element.props?.['linkGround'] === true,
  )
  assert.ok(groundElement !== undefined)
  assert.equal(groundElement.props?.['linkGround'], true)
  const groundNode = groundElement.nodes[1]!
  assert.ok(result.model.nodes.some((node) => node.id === groundNode))
  assert.ok(
    (result.model.restraints ?? []).some(
      (restraint) => restraint.node === groundNode && restraint.fixed === 0b111111,
    ),
  )

  // 2D（dofs < 6）含 Link 前置报可操作错误，不到内核 DIMENSION_MISMATCH。
  assert.throws(
    () => deriveAnalysisModelV8(store.documentV8(), { ...DEFAULT_RULES, dofs: 3 }),
    /link-2d-unsupported/,
  )
})

test('Link 派生：不存在的属性 fail-closed；非线性 Link + 线性工况给 effective warning', () => {
  const store = StructModelStore.from(baseDocument())
  store.addLinkProperty({
    id: 'nl',
    name: '非线性',
    type: 'multi-linear-plastic',
    directions: {
      U1: {
        effectiveStiffness: 1e6,
        nonlinear: true,
        stiffness: 1e6,
        curve: [
          { displacement: 0, force: 0 },
          { displacement: 0.01, force: 10000 },
        ],
      },
    },
  })
  const linkId = addLinkMember(
    store,
    [
      [1, 0, 4],
      [2, 0, 4],
    ],
    { linkPropertyId: 'nl' },
  )
  const doc = store.documentV8()
  // 手工把引用改坏并跳过校验，派生必须显式失败而不是静默。
  const broken = {
    ...doc,
    members: doc.members.map((member) =>
      member.id === linkId ? { ...member, linkPropertyId: 'missing' } : member,
    ),
  }
  assert.throws(
    () => deriveAnalysisModelV8(broken, DEFAULT_RULES, { skipValidation: true }),
    /link-property-missing/,
  )

  // 带线性模态工况时给一条模型级汇总 warning（非重复刷屏）。
  const withModal = {
    ...doc,
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 1, method: 'eigen' },
      },
    ],
  } as unknown as ProjectDocumentV8
  const result = deriveAnalysisModelV8(withModal, DEFAULT_RULES, { skipValidation: true })
  const warnings = result.warnings.filter(
    (warning) => warning.code === 'link-effective-stiffness-used',
  )
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!.message, /effectiveStiffness/)
  assert.match(warnings[0]!.message, /"模态"/)
})

test('Link：当前 v10 不再接受内联六刚度，存储与派生都 fail-closed', () => {
  const store = StructModelStore.from(baseDocument())
  assert.throws(
    () =>
      addLinkMember(
        store,
        [
          [1, 0, 4],
          [2, 0, 4],
        ],
        { stiffness: [0, 0, 1e6, 0, 0, 0] },
      ),
    /stiffness/,
  )

  // 绕过 store、直接给派生一个手写内联 Link：也必须拒绝，不能回退到旧 addLink 路径。
  const doc = store.documentV8()
  const inline = {
    ...doc,
    members: [
      ...doc.members,
      {
        id: 99,
        kind: 'link',
        joints: doc.joints.slice(0, 2).map((joint) => joint.id),
        stiffness: [0, 0, 1e6, 0, 0, 0],
      },
    ],
  } as unknown as ProjectDocumentV8
  assert.throws(
    () => deriveAnalysisModelV8(inline, DEFAULT_RULES, { skipValidation: true }),
    /link-property-required/,
  )
})

test('v10 版本门：v9 文档经 migrate 无损迁移后可打开，v8 仍拒绝', () => {
  const current = baseDocument()
  const v9 = { ...current, formatVersion: 9 } as unknown as ProjectDocumentV8
  const store = StructModelStore.from(v9)
  assert.equal(store.documentV8().formatVersion, FORMAT_VERSION)

  assert.throws(
    () => StructModelStore.from({ ...current, formatVersion: 8 }),
    /format-version-unsupported/,
  )
})
