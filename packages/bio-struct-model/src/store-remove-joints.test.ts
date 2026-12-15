/**
 * 批量删除节点（`StructModelStore.removeJoints`）的契约测试——v7 口径。
 *
 * 锁的是本次需求真正新增的东西：
 *
 *  - **一次扫描、一步撤销**：N 个节点 + 全部引用修正只压一条历史，撤销一次恢复；
 *  - **自动修正引用**（行为变更）：编组节点成员、节点荷载 / 强制位移行、
 *    刚性连接整条、时程荷载行；响应 `cascaded` 能逐项断言；
 *  - **构件引用仍然拒绝**：构件端点 / 内部连接点无法"自动修正"（构件不能没有
 *    结点），整批拒绝并列全；`cascade:false` 把非构件引用也当拒绝理由；
 *  - **性能**：1000 孤立 + 500 带支座节点删除 < 500 ms（一次派生 / 一次写入，
 *    不是 N 次全文档扫描）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  CoordinateMemberV8,
  DocumentTimeSeriesTarget,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'
import { rectFrameSection, materialOf } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

/** 一份可派生的空文档骨架（v6 坐标形状；材料 E + 矩形框架截面齐全）。 */
function baseDocumentV6(overrides: Partial<TestDocument> = {}): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '批量删除节点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: [],
    frameSections: [rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
}

function baseDocument(overrides: Partial<TestDocument> = {}): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6(overrides)).document
}

function createStore(document: ProjectDocumentV8 = baseDocument()): StructModelStore {
  // 夹具故意含"孤立结点上的刚性连接 / 支座 / 节点荷载"：v6 只读投影会报
  // `*-anchor-missing`（它们是 v7 才合法的形状）。用 editable 打开才是在测
  // "坏文档也能编辑修引用"的真实路径，而不是被打开守卫挡在门外。
  return StructModelStore.open(document, { mode: 'editable' }).store
}

function documentOf(store: StructModelStore): ProjectDocumentV8 {
  return structuredClone(store.documentV8())
}

function jointIdAt(document: ProjectDocumentV8, point: Point3): number {
  const joint = document.joints.find(
    (candidate) =>
      candidate.coords[0] === point[0] &&
      candidate.coords[1] === point[1] &&
      candidate.coords[2] === point[2],
  )
  assert.notEqual(joint, undefined, `夹具里应有坐标 ${JSON.stringify(point)} 的结点`)
  return joint?.id ?? 0
}

function errorMessage(run: () => void): string {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

/**
 * 三个"孤立但被非构件对象引用"的节点（10,0,0）/（12,0,0）/（14,0,0）：
 *
 *  - 节点 A：编组 30 的节点成员 + 荷载样式 20 的节点荷载行 + 强制位移行；
 *  - 节点 B：刚性连接 40 的 slave 端（master 端 A）；
 *  - 节点 C：时程工况 `spec.loads[].target.joint`（防御性清理形状）。
 *
 * 支座：A 带 pinned——支座是节点属性，删节点即删支座，不拦删除。
 */
function referencedJointsDocument(): ProjectDocumentV8 {
  const v7 = baseDocument({
    nextId: 41,
    isolatedNodes: [
      [10, 0, 0],
      [12, 0, 0],
      [14, 0, 0],
    ],
    groups: [
      {
        id: 30,
        kind: 'point',
        name: '锚点组',
        membership: 'explicit',
        nodeRefs: [[10, 0, 0]],
        attributes: {},
      },
    ],
    rigidLinks: [{ id: 40, positions: [[10, 0, 0], [12, 0, 0]], dofs: 7 }],
  })
  const a = jointIdAt(v7, [10, 0, 0])
  const c = jointIdAt(v7, [14, 0, 0])
  const bearings = v7.joints.map((joint) =>
    joint.id === a ? { ...joint, support: { preset: 'pinned' as const } } : joint,
  )
  return {
    ...v7,
    joints: bearings,
    patterns: [
      {
        id: 20,
        name: '恒载样式',
        kind: 'dead',
        loads: [
          { kind: 'nodal', joint: a, components: { fz: -1000 } },
          { kind: 'displacement', joint: a, components: { uz: -0.01 } },
        ],
      },
    ],
    loadCases: [
      {
        name: '地震时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 10,
          // 当前文档契约里 time-series 的 target 是 {member,end}；这里故意写成
          // {joint} 覆盖"手工改坏 / 未来形状"的防御清理路径。
          loads: [
            {
              target: { joint: c } as unknown as DocumentTimeSeriesTarget,
              dof: 0,
              kind: 'const',
              a: 1000,
            },
          ],
        },
      },
    ],
  }
}

test('removeJoints：一批节点 = 一步撤销，undo 逐字段恢复（含支座属性）', () => {
  const store = createStore(referencedJointsDocument())
  const before = documentOf(store)
  const commandsBefore = store.commands.size
  const ids = store.joints().map((joint) => joint.id)

  const summary = store.removeJoints(ids)

  assert.equal(store.joints().length, 0)
  assert.equal(store.commands.size, commandsBefore + 1, 'N 个节点只压一步历史')
  assert.match(store.commands.history().at(-1)?.label ?? '', /^删除结点 3 个/)
  // 三处非构件引用都被自动修正。
  assert.deepEqual(summary.patternLoads, [
    { patternId: 20, loadIndex: 0 },
    { patternId: 20, loadIndex: 1 },
  ])
  assert.deepEqual(summary.groups, [30])
  assert.deepEqual(summary.rigidLinks, [40])
  assert.equal(summary.notes?.length, 1, 'notes 说明删了哪条刚性连接')
  assert.match(summary.notes?.[0] ?? '', /刚性连接 40/)
  assert.deepEqual(summary.timeSeriesLoads, [{ caseName: '地震时程', loadIndex: 0, dof: 0 }])

  assert.equal(store.undo(), true)
  assert.deepEqual(documentOf(store), before, '一次撤销逐字段恢复节点 / 编组 / 荷载 / 刚性连接')
  assert.equal(store.commands.size, commandsBefore)
})

test('removeJoints：支座是节点属性，随节点删除；不作为拒绝理由', () => {
  const store = createStore(referencedJointsDocument())
  const a = jointIdAt(store.documentV8(), [10, 0, 0])
  assert.equal(store.getJoint(a)?.support?.preset, 'pinned')

  store.removeJoints([a])
  assert.equal(store.getJoint(a), undefined)
  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(a)?.support?.preset, 'pinned', '撤销把支座属性一起恢复')
})

test('removeJoint：缺省自动修正；cascade:false 维持旧口径拒绝并列全', () => {
  const store = createStore(referencedJointsDocument())
  const before = documentOf(store)
  const a = jointIdAt(store.documentV8(), [10, 0, 0])

  const message = errorMessage(() => store.removeJoint(a, { cascade: false }))
  assert.match(message, /仍被 4 处引用/)
  assert.match(message, /荷载样式「恒载样式」的 loads\[0\]/)
  assert.match(message, /编组 30/)
  assert.match(message, /刚性连接 40/)
  assert.deepEqual(documentOf(store), before, 'cascade:false 拒绝时零改动')
  assert.equal(store.undo(), false, '拒绝不占撤销步')

  // 缺省 = 自动修正（行为变更）：同一个节点现在删得掉，引用一并清。
  const summary = store.removeJoint(a)
  assert.equal(store.getJoint(a), undefined)
  assert.deepEqual(summary.groups, [30])
  assert.deepEqual(summary.rigidLinks, [40])
  assert.equal(store.documentV8().patterns[0]?.loads.length, 0)
  assert.equal(store.commands.size, 1)
})

test('removeJoints：构件端点 / 内部连接点命中时整批拒绝（构件不能没有结点）', () => {
  const member: CoordinateMemberV8 = {
    id: 1,
    kind: 'frame',
    sectionId: 'sec-1',
    points: [
      [0, 0, 0],
      [6, 0, 0],
    ],
  }
  const store = createStore(baseDocument({ nextId: 2, members: [member] }))
  const before = documentOf(store)
  const ids = store.joints().map((joint) => joint.id)

  const message = errorMessage(() => store.removeJoints([...ids, 999]))
  // 未知 id 先整批拒绝（一次列全）。
  assert.match(message, /未知结点: 999/)
  assert.deepEqual(documentOf(store), before)

  const blocked = errorMessage(() => store.removeJoints(ids))
  assert.match(blocked, /仍被 2 处构件引用/)
  assert.match(blocked, /构件 1 的 i 端点/)
  assert.match(blocked, /构件 1 的 j 端点/)
  assert.deepEqual(documentOf(store), before, '拒绝时文档零改动')
  assert.equal(store.undo(), false)
})

test('removeJoints：去重保序、非正整数忽略、空数组不占撤销步', () => {
  const store = createStore(referencedJointsDocument())
  const commandsBefore = store.commands.size
  const ids = store.joints().map((joint) => joint.id)
  const second = ids[1]
  assert.notEqual(second, undefined)
  if (second === undefined) return

  assert.deepEqual(store.removeJoints([]), { patternLoads: [], timeSeriesLoads: [] })
  assert.equal(store.commands.size, commandsBefore, '空数组不产生撤销步')

  // 重复 id 只删一次；顺序只影响标签，不影响结果。
  store.removeJoints([second, second, -1, 0, 1.5, Number.NaN])
  assert.equal(store.joints().some((joint) => joint.id === second), false)
  assert.equal(store.commands.size, commandsBefore + 1)
})

test('removeJoints：1000 孤立 + 500 带支座节点删除 < 500 ms，一次写入、一步撤销', () => {
  const count = 1500
  const isolatedNodes: Point3[] = Array.from({ length: count }, (_, index) => [
    index * 0.5,
    0,
    0,
  ])
  const v7 = baseDocument({ isolatedNodes })
  assert.equal(v7.joints.length, count, '夹具必须真的有 1500 个 joint')
  // 后 500 个带支座：支座是节点属性，删除时随节点消失（不影响批量路径）。
  const supportedFrom = count - 500
  const document: ProjectDocumentV8 = {
    ...v7,
    joints: v7.joints.map((joint, index) =>
      index >= supportedFrom ? { ...joint, support: { preset: 'pinned' as const } } : joint,
    ),
  }
  const store = createStore(document)
  const ids = store.joints().map((joint) => joint.id)
  const commandsBefore = store.commands.size
  const jointsBefore = store.joints().length

  const started = performance.now()
  const summary = store.removeJoints(ids)
  const elapsed = performance.now() - started

  assert.equal(store.joints().length, 0)
  assert.equal(store.commands.size, commandsBefore + 1, '1500 个节点仍只占一步撤销')
  assert.deepEqual(summary, { patternLoads: [], timeSeriesLoads: [] }, '没有任何引用需要修正')
  // 量级断言（不是脆断言）：一次文档扫描 + 一次写入应在毫秒级；500 ms 是
  // "退化成逐节点全文档扫描"时才会触碰的上限。
  assert.ok(
    elapsed < 500,
    `1500 个节点批量删除耗时 ${elapsed.toFixed(1)} ms，超过 500 ms 量级上限（批量路径可能退化成逐节点扫描）`,
  )

  assert.equal(store.undo(), true)
  assert.equal(store.joints().length, jointsBefore, '一次撤销恢复全部 1500 个节点')
})
