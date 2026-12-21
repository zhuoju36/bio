/**
 * 批量删除构件（`StructModelStore.removeMembers`）的契约测试——v7 口径。
 *
 * 锁的是"批量"这件事真正省掉的东西：
 *
 *  - **一次派生**：删 50 根与删 1 根付同样一次 `derive()`；撤销同样只付一次；
 *  - **一步撤销**：N 根删除只入栈一条命令，`undo()` 一次即逐字段恢复；
 *  - **整批校验**：缺 id / 非级联遇引用都在写入前拒绝——文档与撤销栈都不动；
 *  - **汇总顺序**：按输入 id 顺序拼接、每根内部按文档顺序，与逐根
 *    `removeMember` 再拼接逐项一致（对拍锁住，防止批量化后顺序漂移）。
 *
 * P21 删除了 v6 编辑视图与 `snapshot()`：状态比较读 `documentV8()`（先
 * `structuredClone`，因为 `documentV8()` 交出的是内部对象）。
 *
 * v7 的引用口径与 v6 不同，本文件按新口径锁：
 *  - 支座锚在 **joint** 上，删构件不会让支座悬空，所以**不算构件引用**、
 *    也不进级联汇总（汇总里没有支座一类）；带支座的 joint 保留；
 *  - 结点荷载迁移后锚 joint（同样不算构件引用）；只有构件级荷载行
 *    （`line` / `surface` / `temperature` / `strain`）和时程荷载
 *    （`target.member`）会被级联剥离；
 *  - 删构件新留下的无约束孤立 joint 随同一步清理（见本文件末尾的专项用例）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  CoordinateMemberV8,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'
import { rectFrameSection, rectSurfaceSection, materialOf } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const EMPTY_SUMMARY = { patternLoads: [], timeSeriesLoads: [] } as const

/** 一份可派生的空文档骨架（v6 坐标形状；材料 E + 矩形框架截面齐全）。 */
function baseDocumentV6(overrides: Partial<TestDocument> = {}): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '批量删除',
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

/** v7 文档（坐标形状由构造核心落成 joints）。 */
function baseDocument(overrides: Partial<TestDocument> = {}): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6(overrides)).document
}

/** `count` 根互不重合、端点唯一的平行框架梁：id 1..count。 */
function frameMembers(count: number): CoordinateMemberV8[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    kind: 'frame' as const,
    sectionId: 'sec-1',
    points: [
      [0, index, 0],
      [6, index, 0],
    ] as Point3[],
  }))
}

function createStore(document: ProjectDocumentV8 = baseDocument()): StructModelStore {
  return StructModelStore.from(document)
}

/** v7 文档的独立副本：`documentV8()` 交出内部对象，比较前必须克隆。 */
function documentOf(store: StructModelStore): ReturnType<StructModelStore['documentV8']> {
  return structuredClone(store.documentV8())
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

test('批量删除：50 根只占一步撤销，undo 逐字段恢复、redo 结果一致', () => {
  const store = createStore(baseDocument({ members: frameMembers(60) }))
  const before = documentOf(store)
  const commandsBefore = store.commands.size
  // 6..55：既不是开头也不是结尾，能验出"其余构件原样保留"。
  const ids = Array.from({ length: 50 }, (_, index) => index + 6)

  const summary = store.removeMembers(ids)

  assert.deepEqual(summary, EMPTY_SUMMARY, '没有级联时返回空汇总')
  assert.deepEqual(
    store.membersV8().map((member) => member.id),
    [1, 2, 3, 4, 5, 56, 57, 58, 59, 60],
    '只删请求的 50 根，其余构件与顺序不变',
  )
  assert.equal(store.commands.size, commandsBefore + 1, 'N 根删除只压一步历史')
  assert.equal(store.commands.history().at(-1)?.label, '删构件 50 根')
  const after = documentOf(store)

  assert.equal(store.undo(), true)
  assert.deepEqual(documentOf(store), before, '一次撤销必须与删除前逐字段一致')
  assert.equal(store.commands.size, commandsBefore, '撤销后撤销栈回到删除前')

  assert.equal(store.redo(), true)
  assert.deepEqual(documentOf(store), after, '重做结果必须与删除后的文档一致')
})

test('批量删除：删除与撤销各只支付一次 derive()', () => {
  const store = createStore(baseDocument({ members: frameMembers(60) }))
  const originalDerive = store.derive.bind(store)
  let calls = 0
  // 只统计 `#refreshAfterV7MemberEdit` 走的那次 `this.derive()`；构造函数里的派生
  // 已在 createStore 时发生，不在这段计数里。
  store.derive = () => {
    calls += 1
    return originalDerive()
  }

  store.removeMembers(Array.from({ length: 50 }, (_, index) => index + 6))
  assert.equal(calls, 1, '批量删除必须只派生一次（不是每根一次）')

  calls = 0
  store.undo()
  assert.equal(calls, 1, '撤销必须只派生一次（不是每根 revert 一次）')
})

test('删除构件：新产生的无约束孤立节点随同一条命令清理，撤销恢复', () => {
  const store = createStore(baseDocument({ members: frameMembers(2) }))
  const before = documentOf(store)
  const [firstJoint, secondJoint] = store.membersV8()[0]!.joints
  assert.equal(store.documentV8().joints.length, 4, '两根独立梁共 4 个端点 joint')

  store.removeMember(1)
  const after = store.documentV8()
  assert.equal(after.joints.length, 2, '只留下仍被构件 2 引用的两个端点')
  assert.equal(after.joints.some((joint) => joint.id === firstJoint), false)
  assert.equal(after.joints.some((joint) => joint.id === secondJoint), false)
  assert.equal(after.members.length, 1)

  assert.equal(store.undo(), true)
  assert.deepEqual(documentOf(store), before, '一步撤销把构件和随之清理的节点一起恢复')
})

test('删除构件：有支座 / 已有孤立节点不被清理', () => {
  const store = createStore(baseDocument({ members: frameMembers(1) }))
  const [firstJoint, secondJoint] = store.membersV8()[0]!.joints
  assert.ok(firstJoint !== undefined && secondJoint !== undefined)
  store.setJointSupport(firstJoint, { preset: 'fixed' })
  const preexistingIsolated = store.addJoint([20, 0, 0])
  const before = documentOf(store)

  store.removeMember(1)
  const after = store.documentV8()
  assert.equal(after.joints.some((joint) => joint.id === firstJoint), true, '带支座的节点保留')
  assert.equal(after.joints.some((joint) => joint.id === secondJoint), false, '无约束端点被清理')
  assert.equal(
    after.joints.some((joint) => joint.id === preexistingIsolated),
    true,
    '并非本次删除造成的既有孤立节点不碰',
  )
  assert.equal(store.undo(), true)
  assert.deepEqual(documentOf(store), before)
})

test('删除构件：与其它构件共享的节点保留，只有彻底断开的端点被清理', () => {
  const sharedMembers: CoordinateMemberV8[] = [
    { id: 1, kind: 'frame', sectionId: 'sec-1', points: [[0, 0, 0], [6, 0, 0]] },
    { id: 2, kind: 'frame', sectionId: 'sec-1', points: [[6, 0, 0], [12, 0, 0]] },
  ]
  const store = createStore(baseDocument({ members: sharedMembers }))
  const [left, shared] = store.membersV8()[0]!.joints
  const [sharedAgain, right] = store.membersV8()[1]!.joints
  assert.equal(shared, sharedAgain, '两根梁在 6,0,0 共用同一个 joint')

  store.removeMember(1)
  const after = store.documentV8()
  assert.equal(after.joints.some((joint) => joint.id === left), false, '左端彻底断开，清理')
  assert.equal(after.joints.some((joint) => joint.id === shared), true, '共享节点仍被构件 2 引用，保留')
  assert.equal(after.joints.some((joint) => joint.id === right), true)
})

test('删除构件：清理节点时剥离节点荷载与编组节点成员，不留悬空引用', () => {
  const store = createStore(baseDocument({ members: frameMembers(1) }))
  const [firstJoint] = store.membersV8()[0]!.joints
  assert.ok(firstJoint !== undefined)
  const groupId = store.addGroupV8({
    kind: 'group',
    name: '端点组',
    membership: 'explicit',
    jointIds: [firstJoint],
    attributes: {},
  })
  const patternId = store.addPattern({ name: '恒载样式', kind: 'dead', loads: [] })
  store.addLoadV7(patternId, { kind: 'nodal', joint: firstJoint, components: { fx: 1 } })

  store.removeMember(1)
  const after = store.documentV8()
  assert.equal(after.joints.some((joint) => joint.id === firstJoint), false)
  const group = after.groups.find((candidate) => candidate.id === groupId)
  assert.ok(group)
  assert.equal(group.jointIds, undefined, '空节点成员按规范省略')
  const pattern = after.patterns.find((candidate) => candidate.id === patternId)
  assert.ok(pattern)
  assert.equal(pattern.loads.length, 0, '锚在清理节点上的节点荷载一并移除')
})

/**
 * 一份"真实模型"形状的级联夹具：
 *
 *  - 6 根框架构件；
 *  - 支座：11 锚在构件 2 的 j 端、12 锚在构件 1 的 i 端、13 锚在构件 4 的 i 端；
 *    v7 里它们迁移成 joint 锚点，删构件**不会**删除支座（joint 保留）；
 *  - 荷载样式 21：行 0→构件 1（结点荷载）、行 1→构件 2（结点荷载）、
 *    行 2→构件 4（线荷载，构件级引用）；
 *  - 荷载样式 22：行 0→构件 4（面荷载，构件级引用）、行 1→构件 5（线荷载）；
 *  - 时程工况：行 0→构件 2、行 1→构件 1、行 2→构件 4（锚点仍是构件端点）。
 *
 * 删除 `[4, 2]`（**倒序**）能同时验出：汇总按输入 id 顺序、每根内部按文档顺序。
 * 结点荷载迁移后锚 joint，不是构件引用；所以构件 4 有 2 条构件级荷载行 + 1 条
 * 时程荷载 = 3 处引用，构件 2 只有 1 条时程荷载。
 */
function cascadeDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6({
    members: frameMembers(6),
    supports: [
      { id: 11, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'pinned' },
      { id: 12, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 13, target: { kind: 'member-end', member: 4, end: 'i' }, preset: 'pinned' },
    ],
    patterns: [
      {
        id: 21,
        name: '恒载样式',
        kind: 'dead',
        loads: [
          { kind: 'nodal', member: 1, end: 'i', components: { fz: -1000 } },
          { kind: 'nodal', member: 2, end: 'j', components: { fz: -2000 } },
          { kind: 'line', member: 4, direction: 'local-v', q: -30_000 },
        ],
      },
      {
        id: 22,
        name: '活载样式',
        kind: 'live',
        loads: [
          { kind: 'surface', member: 4, direction: 'global-Z', q: -5000 },
          { kind: 'line', member: 5, direction: 'local-v', q: -1000 },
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
          loads: [
            { target: { member: 2, end: 'i' }, dof: 0, kind: 'const', a: 1000 },
            { target: { member: 1, end: 'i' }, dof: 2, kind: 'const', a: 500 },
            { target: { member: 4, end: 'j' }, dof: 1, kind: 'const', a: 800 },
          ],
        },
      },
    ],
  })).document
}

test('批量删除（级联）：荷载行 / 时程荷载各剥离一次，汇总顺序与逐根拼接一致', () => {
  const document = cascadeDocument()
  const store = createStore(document)
  // 用独立副本做逐根删除，最后对拍**整个文档**：顺序与内容都不能有偏差。
  const sequentialStore = StructModelStore.from(JSON.parse(JSON.stringify(document)) as unknown)
  const before = documentOf(store)
  const commandsBefore = store.commands.size

  const first = sequentialStore.removeMember(4, { cascade: true })
  const second = sequentialStore.removeMember(2, { cascade: true })
  assert.ok(first && second, '逐根级联删除必须返回明细')
  const expected = {
    patternLoads: [...first.patternLoads, ...second.patternLoads],
    timeSeriesLoads: [...first.timeSeriesLoads, ...second.timeSeriesLoads],
  }

  const summary = store.removeMembers([4, 2], { cascade: true })
  assert.deepEqual(summary, expected, '汇总必须与逐根 removeMember 再拼接逐项一致')
  assert.deepEqual(documentOf(store), documentOf(sequentialStore), '最终文档必须与逐根删除一致')

  // 顺序：输入 [4, 2] → 构件 4 的桶在前，构件 2 的桶在后。
  assert.deepEqual(summary.patternLoads, [
    { patternId: 21, loadIndex: 2 },
    { patternId: 22, loadIndex: 0 },
  ])
  assert.deepEqual(summary.timeSeriesLoads, [
    { caseName: '地震时程', loadIndex: 2, dof: 1 },
    { caseName: '地震时程', loadIndex: 0, dof: 0 },
  ])

  assert.deepEqual(store.membersV8().map((member) => member.id), [1, 3, 5, 6])
  // 支座是结点属性（ADR-0057）：删构件不会删 joint，所以三个支座原样都在。
  assert.deepEqual(
    store
      .joints()
      .filter((joint) => joint.support !== undefined)
      .map((joint) => joint.support?.preset)
      .sort(),
    ['fixed', 'pinned', 'pinned'],
    '支座在 joint 上：删构件不会让 joint 消失，对照支座与目标构件上的支座都保留',
  )
  // 样式 21 的构件级线荷载被剥离；两条结点荷载迁移后锚 joint，内容与顺序不变。
  assert.deepEqual(
    store.documentV8().patterns[0]?.loads.map((load) => load.kind),
    ['nodal', 'nodal'],
    '只剥离构件级线荷载行，结点荷载行保留',
  )
  const [keptFirst, keptSecond] = store.documentV8().patterns[0]?.loads ?? []
  assert.ok(keptFirst?.kind === 'nodal' && keptSecond?.kind === 'nodal')
  assert.deepEqual(
    [keptFirst.components, keptSecond.components],
    [{ fz: -1000 }, { fz: -2000 }],
    '保留行的内容与顺序不变',
  )
  assert.deepEqual(
    [store.getJoint(keptFirst.joint)?.coords, store.getJoint(keptSecond.joint)?.coords],
    [
      [0, 0, 0],
      [6, 1, 0],
    ],
    '结点荷载仍锚在构件 1 的 i 端 / 构件 2 的 j 端',
  )
  assert.deepEqual(store.documentV8().patterns[1]?.loads, [
    { kind: 'line', member: 5, direction: 'local-v', q: -1000 },
  ])
  const loadCase = store.documentV8().loadCases[0]
  assert.equal(loadCase?.type, 'time-history')
  if (loadCase?.type !== 'time-history') throw new Error('夹具必须是时程工况')
  assert.deepEqual(loadCase.spec.loads, [
    { target: { member: 1, end: 'i' }, dof: 2, kind: 'const', a: 500 },
  ])

  assert.equal(store.commands.size, commandsBefore + 1, '整批级联只占一步撤销')
  assert.equal(store.undo(), true)
  assert.deepEqual(documentOf(store), before, '一次撤销恢复被剥离的荷载行 / 时程荷载')
})

test('批量删除（显式 cascade:false）：任一构件仍有引用 → 整批拒绝，文档与撤销栈都不变', () => {
  const store = createStore(cascadeDocument())
  const before = documentOf(store)
  const commandsBefore = store.commands.size

  const message = errorMessage(() => store.removeMembers([4, 2], { cascade: false }))
  // 按输入顺序报第一根有引用的构件：构件 4 有 2 条构件级荷载行 + 1 条时程荷载。
  assert.match(message, /构件 4（frame）仍被 3 处引用/)
  assert.match(message, /荷载样式 恒载样式（id 21）的线荷载/)
  assert.match(message, /荷载工况「地震时程」的时程荷载/)
  assert.match(message, /删除（含引用）/)
  assert.doesNotMatch(message, /支座/, 'v7 支座锚 joint，不是构件引用，不能误导用户先删支座')
  assert.deepEqual(documentOf(store), before, '拒绝时文档零改动（不接受"删了前几根"）')
  assert.equal(store.commands.size, commandsBefore, '拒绝时不得压撤销点')
  assert.equal(store.undo(), false)

  // 换一个输入顺序，报的就是第一根（构件 2），仍整批拒绝。
  const otherMessage = errorMessage(() => store.removeMembers([2, 4], { cascade: false }))
  assert.match(otherMessage, /构件 2（frame）仍被 1 处引用/)
})

test('批量删除（默认）：引用自动修正，不再因为"仍有引用"拒绝', () => {
  const store = createStore(cascadeDocument())
  const before = documentOf(store)
  const commandsBefore = store.commands.size

  // 缺省 = 自动修正（本次行为变更）：荷载行 / 时程荷载随构件删除，一步撤销。
  const summary = store.removeMembers([4, 2])
  assert.deepEqual(store.membersV8().map((member) => member.id), [1, 3, 5, 6])
  assert.deepEqual(summary.patternLoads, [
    { patternId: 21, loadIndex: 2 },
    { patternId: 22, loadIndex: 0 },
  ])
  assert.deepEqual(summary.timeSeriesLoads, [
    { caseName: '地震时程', loadIndex: 2, dof: 1 },
    { caseName: '地震时程', loadIndex: 0, dof: 0 },
  ])
  assert.equal(store.commands.size, commandsBefore + 1)
  assert.equal(store.undo(), true)
  assert.deepEqual(documentOf(store), before, '一次撤销恢复构件与全部被剥离的引用')
})

test('批量删除（默认）：构件侧编组成员关系随构件消失，组 id 进 groups 汇总', () => {
  // v7 的成员关系只存在构件一侧（members[].groupIds）：删构件即解除，
  // 不需要改写 groups；汇总里的 groups 让界面能说清"顺带从哪些组移除了成员"。
  const document = baseDocumentV6({
    members: frameMembers(3).map((member, index) =>
      index < 2 ? { ...member, groupIds: [5, 7] } : member,
    ),
    groups: [
      { id: 5, kind: 'storey', name: '一层', membership: 'explicit', attributes: {} },
      { id: 7, kind: 'storey', name: '二层', membership: 'explicit', attributes: {} },
    ],
  })
  const store = createStore(documentV8FromCoordinates(document).document)
  const summary = store.removeMembers([1, 2])
  assert.deepEqual(summary.groups, [5, 7], '组 id 升序去重、可断言')
  assert.deepEqual(summary.patternLoads, [])
  assert.deepEqual(summary.timeSeriesLoads, [])
  assert.deepEqual(store.membersV8().map((member) => member.id), [3])
})

test('批量删除：未知 id 一次列全并整批拒绝；空数组不占撤销步', () => {
  const store = createStore(baseDocument({ members: frameMembers(10) }))
  const before = documentOf(store)
  const commandsBefore = store.commands.size

  assert.throws(() => store.removeMembers([999, 3, 998]), /未知构件: 999、998/)
  assert.deepEqual(documentOf(store), before, '缺 id 时不得删掉任何存在的构件')
  assert.equal(store.commands.size, commandsBefore, '缺 id 时不得压撤销点')

  assert.deepEqual(store.removeMembers([]), EMPTY_SUMMARY, '空数组返回空汇总')
  assert.equal(store.commands.size, commandsBefore, '空数组不产生撤销步')
})

test('批量删除：重复 id 去重且保持首次出现顺序，只删一根一次', () => {
  const store = createStore(baseDocument({ members: frameMembers(10) }))
  const commandsBefore = store.commands.size

  store.removeMembers([3, 1, 3, 1, 2])
  assert.deepEqual(store.membersV8().map((member) => member.id), [4, 5, 6, 7, 8, 9, 10])
  assert.equal(store.commands.size, commandsBefore + 1, '重复 id 仍只占一步撤销')
})

test('批量删除：非正整数 id 被归一化忽略；只剩非法 id 时不占撤销步', () => {
  const store = createStore(baseDocument({ members: frameMembers(10) }))
  const commandsBefore = store.commands.size

  const summary = store.removeMembers([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])
  assert.deepEqual(summary, EMPTY_SUMMARY)
  assert.equal(store.commands.size, commandsBefore, '没有合法 id 时不产生撤销步')
  assert.equal(store.membersV8().length, 10)

  store.removeMembers([2.0, 3, Number.NaN])
  assert.deepEqual(store.membersV8().map((member) => member.id), [1, 4, 5, 6, 7, 8, 9, 10])
})

test('批量删除：混合框架 + 面构件一批删除，一次命令、撤销恢复、派生仍可算', () => {
  const document = baseDocument({
    members: [
      ...frameMembers(2),
      {
        id: 3,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [
          [0, 0, 0],
          [6, 4, 0],
        ],
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 4, 0],
          [0, 4, 0],
        ],
      },
    ],
    surfaceSections: [rectSurfaceSection('sec-7', '板 t=200', 'mat-1', 0.2)],
    solidSections: [],
    cableSections: [],
  })
  const store = createStore(document)
  assert.ok(store.derived, '夹具必须可派生（否则测不出"混合构件"的真实路径）')
  const before = documentOf(store)
  const elementsBefore = store.derive().model.elements.length

  store.removeMembers([3, 2], { cascade: true })
  assert.deepEqual(store.membersV8().map((member) => member.id), [1])
  assert.equal(store.commands.size, 1, '一批删除只占一步撤销')
  const elementsAfter = store.derive().model.elements.length
  assert.ok(elementsAfter < elementsBefore, '删掉面构件与一根框架后派生单元应减少')

  assert.equal(store.undo(), true)
  assert.deepEqual(documentOf(store), before)
  assert.equal(store.derive().model.elements.length, elementsBefore, '撤销后派生单元数恢复')
})
