/**
 * Phase 4：`StructModelStore.deriveReadOnly()` —— 只读派生出口。
 *
 * 要锁住的是"读路径不提交派生"这件事的**可观察后果**：
 *
 *  1. 直接用内部 v7 文档派生，结果与构造时 `derive()` 的 v7 结果一致
 *     （分析结点 id == joint id，`jointToAnalysisNodes` / `elementToMember` 齐全）；
 *  2. **不写仓库状态**：`derived` 引用、`revision`、`joints()`、依赖图都不变；
 *  3. **不经过 v6 视图**：`deriveReadOnly()` 期间 `snapshot()` 调用次数为 0。
 *
 * 第 3 条是本次改动的唯一性能判据：读路径（`/api/state` / `/api/struct/state` /
 * `derivedModel()` / 框架应力）不再为了派生而整份投影一次 v6（10 万构件约 0.35 s）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisConfig,
  DocumentMember,
  FrameSectionDef,
  MaterialDef,
  ProjectDocument,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'

const SECTION: FrameSectionDef = {
  id: 1,
  name: '300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const C30: MaterialDef = { id: 1, name: 'C30', kind: 'concrete', E: 3e10 }

const ANALYSIS_CONFIG: AnalysisConfig = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

function frame(
  id: number,
  points: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
  ],
): DocumentMember {
  return { id, kind: 'frame', sectionId: SECTION.id, materialId: C30.id, points }
}

/** 两根首尾相接的梁（3 个物理结点）——能派生、能区分 joint id 与 v6 发号。 */
function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '只读派生',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 4,
    members: [frame(1, [[0, 0, 0], [3, 0, 0]]), frame(2, [[3, 0, 0], [6, 0, 0]])],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: ANALYSIS_CONFIG,
    ...overrides,
  }
}

/** 统计 `snapshot()` 调用：返回计数对象与恢复函数。 */
function countSnapshots(store: StructModelStore): {
  readonly count: () => number
  readonly restore: () => void
} {
  const original = store.snapshot
  let calls = 0
  store.snapshot = function (this: StructModelStore) {
    calls += 1
    return original.call(this)
  }
  return { count: () => calls, restore: () => (store.snapshot = original) }
}

test('deriveReadOnly：结果与构造时的 v7 派生一致，分析结点 id == joint id', () => {
  const store = new StructModelStore(baseDocument())
  const committed = store.derived
  assert.ok(committed !== undefined, '构造时已经派生过一次')

  const readOnly = store.deriveReadOnly()

  assert.deepEqual(readOnly.model, committed.model, '同一份文档的 IR 必须逐字段一致')
  assert.equal(readOnly.fingerprint, committed.fingerprint, '派生规则指纹必须一致')
  assert.deepEqual(readOnly.memberToElements, committed.memberToElements)
  assert.deepEqual(
    readOnly.model.nodes.map((node) => node.id),
    store.joints().map((joint) => joint.id),
    '只读派生直接消费 joints：分析结点 id 必须与 joint id 完全一致',
  )
  // v7 额外的映射表：读路径（结果绑定 / 构件 → 单元）会用到。
  assert.equal(readOnly.jointToAnalysisNodes.size, store.joints().length)
  assert.equal(readOnly.elementToMember.size, readOnly.model.elements.length)
})

test('deriveReadOnly：不写 derived、不换 revision、不改 joints / 依赖图', () => {
  const store = new StructModelStore(baseDocument())
  const committed = store.derived
  const revision = store.revision
  const joints = store.joints()
  const affected = store.affected()

  store.deriveReadOnly()
  store.deriveReadOnly()

  assert.equal(store.derived, committed, 'derived 仍是上一次 derive() 的结果（不写缓存）')
  assert.equal(store.revision, revision, '只读派生不是文档变更，不能换 revision')
  assert.equal(store.joints(), joints, 'joints 数组引用不变')
  assert.deepEqual(store.affected(), affected, '依赖图的失效面不变')
})

test('deriveReadOnly：不经过 v6 视图（snapshot() 调用 0 次）', () => {
  const store = new StructModelStore(baseDocument())
  // 构造器已经做过一次派生；先清掉视图缓存再断言，确保计数不会因为
  // "视图早已被别处投影过"而失去意义。
  store.snapshot()
  const { count, restore } = countSnapshots(store)
  try {
    store.deriveReadOnly()
    assert.equal(count(), 0, '只读派生必须直接消费内部 v7 文档，不得投影 v6 视图')
  } finally {
    restore()
  }
})

test('deriveReadOnly：分析禁令下与 derive() 同一判据（显式拒绝，不静默派生）', () => {
  const opened = StructModelStore.open(
    baseDocument({
      materials: [{ id: 1, name: 'C30', kind: 'concrete', E: -1 }],
    }),
    { mode: 'editable' },
  )
  assert.equal(opened.analysisBlocked, true)
  assert.throws(() => opened.store.deriveReadOnly(), /analysis-blocked|不能分析|只能编辑/)
})
