/**
 * v4 → v5 迁移的**物理不变性**测试（ADR-0028 §3.3 的 P1 验收）。
 *
 * ## 能证明什么、不能证明什么
 *
 * 分支里已经没有 v4 的派生规则，所以无法在测试里"用旧代码再 derive 一次"。
 * 这里能证明的是迁移本身的**结构不变量**：
 *
 *  1. **纯改名**（beam/column → frame、wall/slab → surface）不改变派生结果：
 *     迁移后的文档与"按映射表手写的 v5 文档"派生出的 IR / `inputHash` 逐位相同；
 *  2. 迁移不会丢几何（`corners` / `points` / 引用）——丢一个角点哈希就会变；
 *  3. **语义补充**（brace/truss 补 ry+rz）*会*改变 IR 与 `inputHash`：同一根构件
 *     带释放与不带释放的哈希不同，且迁移 issue 已点名；
 *  4. `DEFAULT_RULES.fingerprint` 当前是 `default/v30`（迁移不改变 IR；版本号随 P6.2 的三角面升到这里）。
 *
 * 仓库里另有**钉住哈希字面量**的测试（`derive.test.ts` 的 `2eb7d811` /
 * `497674b6` / `faa7f9ac`）——它们在本次改名后仍通过，是对"纯改名 IR 不变"
 * 最强的回归证据：那些数字是改名**之前**的代码算出来的。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FORMAT_VERSION_V7,
  hashAnalysisModel,
  migrateProjectDocument,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentMember,
  ProjectDocument,
  FrameSectionDef,
} from '@building-in-one/bio-struct-analysis'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import { StructModelStore } from './store.ts'

const BEAM_SECTION: FrameSectionDef = {
  id: 1,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

/** v5 里的面截面：显式 `kind: 'surface'`，只有厚度（迁移会把它拆到 surfaceSections）。 */
const SHELL_SECTION = {
  id: 2,
  name: '面 t=200',
  kind: 'surface',
  shape: 'rect',
  params: { thickness: 0.2 },
} as const

const MATERIAL = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10, density: 2500 }

/** v4 文档：两根一维构件 + 一块面（有面荷载才需要工况，这里不需要）。 */
function v4Document(): ProjectDocument {
  return {
    formatVersion: 4,
    guid: 'vvvvvvvvvvvvvvvvvvvvvv' as ProjectDocument['guid'],
    name: '纯改名等价性',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 10,
    members: [
      { id: 1, kind: 'beam', sectionId: 1, materialId: 1, points: [[0, 0, 4], [6, 0, 4]] },
      { id: 2, kind: 'column', sectionId: 1, materialId: 1, points: [[0, 0, 0], [0, 0, 4]] },
      {
        id: 3,
        kind: 'slab',
        sectionId: 2,
        materialId: 1,
        points: [[0, 0, 0], [6, 4, 0]],
        corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]],
      },
    ],
    // v4/v5 是**单一** sections 数组（含两种用途）；v6 才拆成两个集合。
    sections: [BEAM_SECTION, SHELL_SECTION],
    materials: [MATERIAL],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  } as unknown as ProjectDocument
}

/**
 * 按 v6 契约手写的等价文档（不经过迁移函数）。
 *
 * 与迁移结果的差别只是"谁写的"：迁移必须得到同一个 IR / inputHash。
 */
function referenceV6(): ProjectDocument {
  const base = v4Document()
  const members: DocumentMember[] = [
    { id: 1, kind: 'frame', sectionId: 1, materialId: 1, points: [[0, 0, 4], [6, 0, 4]] },
    { id: 2, kind: 'frame', sectionId: 1, materialId: 1, points: [[0, 0, 0], [0, 0, 4]] },
    {
      id: 3,
      kind: 'surface',
      sectionId: 2,
      materialId: 1,
      points: [[0, 0, 0], [6, 4, 0]],
      corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]],
    },
  ]
  const { sections: _oldSections, ...rest } = base as unknown as Record<string, unknown>
  void _oldSections
  return {
    ...rest,
    formatVersion: 6,
    members,
    frameSections: [BEAM_SECTION],
    surfaceSections: [{ id: 2, name: '面 t=200', params: { thickness: 0.2 } }],
  } as unknown as ProjectDocument
}

test('纯改名 + 截面拆分：迁移后的 IR 与手写 v6 文档逐位相同（同一 inputHash）', () => {
  const migrated = migrateProjectDocument(v4Document()).document
  const reference = referenceV6()

  const fromMigration = deriveAnalysisModel(migrated)
  const fromReference = deriveAnalysisModel(reference)

  assert.deepEqual(fromMigration.model, fromReference.model)
  assert.equal(
    hashAnalysisModel(fromMigration.model),
    hashAnalysisModel(fromReference.model),
    '同一几何的 v4→v5 纯改名必须得到同一 inputHash',
  )
  // 单元类型也逐条对上：2 个 frame3d + 1 个 shell4。
  assert.deepEqual(
    fromMigration.model.elements.map((element) => element.type).sort(),
    ['frame3d', 'frame3d', 'shell4'],
  )
})

test('迁移不丢几何：corners 原样保留，删掉角点则派生显式失败', () => {
  const migrated = migrateProjectDocument(v4Document()).document
  assert.equal(migrated.members[2]?.corners?.length, 4, 'corners 必须原样保留')

  const broken = {
    ...migrated,
    members: migrated.members.map((member) =>
      member.id === 3 ? { ...member, corners: undefined } : member,
    ),
  } as unknown as ProjectDocument
  assert.throws(() => deriveAnalysisModel(broken), /shell-corners-missing/)
})

test('语义补充：brace/truss → frame + ry/rz 释放会改变 IR 与 inputHash', () => {
  const brace = {
    ...v4Document(),
    members: [
      { id: 1, kind: 'brace', sectionId: 1, materialId: 1, points: [[0, 0, 0], [6, 0, 0]] },
    ],
  } as unknown as ProjectDocument
  const migrated = migrateProjectDocument(brace).document

  // 迁移确实补了释放。
  assert.deepEqual(migrated.members[0]?.releases, { i: ['ry', 'rz'], j: ['ry', 'rz'] })
  // 迁移 issue 点名"IR / inputHash 改变、旧结果需重算"。
  const warning = migrateProjectDocument(brace).issues.find(
    (issue) => issue.code === 'member-kind-brace-to-frame-releases',
  )
  assert.ok(warning)
  assert.match(warning.message, /inputHash/)

  const withReleases = deriveAnalysisModel(migrated)
  assert.deepEqual(withReleases.model.elements[0]?.releases, { i: ['ry', 'rz'], j: ['ry', 'rz'] })
  // 同一根 frame 不补释放：派生结果不同——这正是"不能直接改名"的原因。
  const plain = {
    ...migrated,
    members: migrated.members.map((member) => ({ ...member, releases: undefined })),
  } as unknown as ProjectDocument
  assert.notEqual(
    hashAnalysisModel(withReleases.model),
    hashAnalysisModel(deriveAnalysisModel(plain).model),
    '补释放必须改变 inputHash，旧结果按新输入失效',
  )
})

test('DEFAULT_RULES.fingerprint 当前是 default/v30（迁移规则本身不改变它）', () => {
  assert.equal(DEFAULT_RULES.fingerprint, 'default/v30')
})

test('StructModelStore.open(v4) 自动迁移并暴露迁移 issue；derive() 可用', () => {
  const result = StructModelStore.open(v4Document())
  const issues = result.issues.map((issue) => issue.code)
  assert.ok(issues.includes('document-migrated'), '打开路径必须暴露迁移汇总')
  // v4 打开即迁移到 v7（store 只保留一种文档表示），格式版本升到 7。
  assert.equal(result.store.documentV7().formatVersion, FORMAT_VERSION_V7)
  assert.equal(result.store.documentV7().members[0]?.kind, 'frame')
  assert.doesNotThrow(() => result.store.derive())
})
