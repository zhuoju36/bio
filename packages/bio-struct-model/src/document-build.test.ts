/**
 * 最小工程模型 → v7 文档的**构造**路径（`normalizeDocumentV8`）。
 *
 * 锁住的决策点：
 *
 *  1. 缺省字段按同一份默认值补齐（guid / SI / 约定 / nextId 高水位），
 *     但**显式给出**的 guid / nextId / 约定 / 特化 / 规范一字不改；
 *  2. 几何只认坐标输入：构件控制点按 1 µm 容差落成 joint（与派生同一 `nodeKey`），
 *     面用 corners、实体用 vertices；同一坐标只发一个 joint；
 *  3. v6 的引用形状全部改写成 joint id：支座 `{member,end}` → `joint`、
 *     编组 `nodeRefs` → `jointIds`、`links[]` → `members[kind:'link']`、
 *     刚性连接 `positions` → `master` / `slave`、`isolatedNodes` → 无引用 joint；
 *  4. 产出直接是 v7（`formatVersion === 7`、有 `joints` / `nextJointId`、没有
 *     `links` / `isolatedNodes`），并且能通过 `validateProjectDocumentV8`；
 *  5. `StructModelStore` 的最小模型分支与它同源：`new StructModelStore(model)`
 *     的 `documentV8()` 与 `normalizeDocumentV8(model)` 逐位一致。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLink,
  CoordinateMemberV8,
  DocumentRigidLink,
  FrameSection,
  Group,
  StructMaterial,
  Support,
} from '@building-in-one/bio-struct-analysis'

import { normalizeDocumentV8 } from './document-build.ts'
import { StructModelStore } from './store.ts'
import { rectFrameSection, materialOf } from './test-support.ts'

const SECTION: FrameSection = rectFrameSection('sec-3', '300×600', 'mat-4', 0.3, 0.6)
const C30: StructMaterial = materialOf({ id: 'mat-4', name: 'C30', kind: 'concrete', E: 3e10 })

function frame(id: number, points: readonly (readonly [number, number, number])[]): CoordinateMemberV8 {
  return { id, kind: 'frame', sectionId: SECTION.id, points }
}

const SUPPORT: Support = {
  id: 7,
  target: { kind: 'member-end', member: 1, end: 'i' },
  preset: 'fixed',
}

const GROUP: Group = {
  id: 8,
  name: '一层',
  kind: 'storey',
  attributes: {},
  nodeRefs: [[0, 0, 0]],
}

const LINK: DocumentLink = {
  id: 9,
  positions: [
    [6, 0, 0],
    [6, 0, -1],
  ],
  stiffness: [0, 0, 1e6, 0, 0, 0],
}

const RIGID: DocumentRigidLink = {
  id: 10,
  positions: [
    [0, 0, 0],
    [6, 0, 0],
  ],
  dofs: 0b111111,
}

test('构造：缺省字段补齐，产出是 v7（joints / nextJointId / 无 links、isolatedNodes）', () => {
  const document = normalizeDocumentV8({
    name: '构造测试',
    members: [frame(1, [[0, 0, 0], [6, 0, 0]])],
    frameSections: [SECTION],
    materials: [C30],
  })

  assert.equal(document.formatVersion, FORMAT_VERSION)
  assert.equal(document.units, 'SI')
  assert.equal(document.conventions, CONVENTIONS)
  assert.equal(document.guid.length, 22, '缺省 guid 是 IFC GlobalId')
  assert.equal(document.name, '构造测试')
  // 最大实体 id = 4（材料），高水位 = 5；joint 高水位独立从 1 起。
  assert.equal(document.nextId, 2)
  assert.equal(document.nextJointId, 3)
  assert.deepEqual(document.groups, [])
  // 支座不再是顶层集合（ADR-0057）：它只是 `joints[].support`，缺省为无。
  assert.deepEqual(
    document.joints.filter((joint) => joint.support !== undefined),
    [],
  )
  assert.deepEqual(document.patterns, [])
  assert.deepEqual(document.loadCases, [])
  assert.deepEqual(document.loadCombinations, [])
  assert.equal('links' in document, false)
  assert.equal('isolatedNodes' in document, false)
  assert.deepEqual(
    document.members.map((member) => member.joints),
    [[1, 2]],
  )
  assert.deepEqual(
    document.joints.map((joint) => joint.coords),
    [
      [0, 0, 0],
      [6, 0, 0],
    ],
  )
})

test('构造：显式给出的 guid / nextId / 约定 / 特化 / 规范原样保留', () => {
  const guid = newGuid()
  const document = normalizeDocumentV8({
    name: '显式字段',
    guid,
    nextId: 42,
    conventions: 'bio/v-test',
    specializations: ['multistory'],
    codes: ['GB50010-2010'],
    members: [],
  })

  assert.equal(document.guid, guid)
  assert.equal(document.nextId, 42)
  assert.equal(document.conventions, 'bio/v-test')
  assert.deepEqual(document.specializations, ['multistory'])
  assert.deepEqual(document.codes, ['GB50010-2010'])
})

test('构造：同一坐标只发一个 joint（1 µm 容差），面用 corners、实体用 vertices', () => {
  const document = normalizeDocumentV8({
    name: '几何来源',
    frameSections: [SECTION],
    materials: [C30],
    members: [
      // 两根柱共享 (0,0,0)；梁与柱共享 (0,0,4)。
      frame(1, [[0, 0, 0], [0, 0, 4]]),
      frame(2, [[0, 0, 0], [0, 0, 4]]),
      {
        id: 3,
        kind: 'surface',
        sectionId: 'sec-5',
        points: [[0, 0, 4], [6, 0, 4]],
        corners: [
          [0, 0, 4],
          [6, 0, 4],
          [6, 0, 0],
          [0, 0, 0],
        ],
      },
      {
        id: 6,
        kind: 'solid',
        points: [[0, 0, 0], [1, 0, 0]],
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [0, 1, 0],
        ],
      },
    ],
  })

  const jointOf = (id: number): readonly number[] =>
    document.members.find((member) => member.id === id)?.joints ?? []
  // 共享坐标不重复发号：1=(0,0,0)、2=(0,0,4)、3=(6,0,4)、4=(6,0,0)、5=(1,0,0)…
  assert.deepEqual(jointOf(1), [1, 2])
  assert.deepEqual(jointOf(2), [1, 2])
  assert.deepEqual(jointOf(3), [2, 3, 4, 1])
  assert.equal(jointOf(6).length, 4, 'solid 用 4 个 vertices')
  assert.equal(new Set(jointOf(6)).size, 4)
})

test('构造：v6 引用形状改写成 joint id（支座 / 编组 / Link / 刚性连接 / 孤立结点）', () => {
  const document = normalizeDocumentV8({
    name: '引用改写',
    members: [frame(1, [[0, 0, 0], [6, 0, 0]])],
    frameSections: [SECTION],
    materials: [C30],
    supports: [SUPPORT],
    groups: [GROUP],
    links: [LINK],
    rigidLinks: [RIGID],
    isolatedNodes: [[8, 0, 0]],
    nextId: 11,
  })

  const jointOf = (id: number): readonly number[] =>
    document.members.find((member) => member.id === id)?.joints ?? []
  const beam = jointOf(1)
  // v6 的 `supports[]` 折叠成目标 joint 的 `support` 属性（ADR-0057 §8）。
  assert.deepEqual(document.joints.find((joint) => joint.id === beam[0])?.support, {
    preset: 'fixed',
  })
  assert.deepEqual(document.groups, [{ id: 8, name: '一层', kind: 'storey', attributes: {}, jointIds: [beam[0]] }])

  const jointAt = (x: number, z: number): number => {
    const joint = document.joints.find((candidate) => candidate.coords[0] === x && candidate.coords[2] === z)
    assert.ok(joint, `找不到坐标为 (${x},0,${z}) 的 joint`)
    return joint.id
  }
  const link = document.members.find((member) => member.id === 9)
  assert.equal(link?.kind, 'link')
  assert.deepEqual(link?.joints, [beam[1], jointAt(6, -1)], 'Link 起点吸附到梁端 joint')
  assert.equal(link?.linkPropertyId, 'linkprop-9')
  const property = document.linkProperties?.find((entry) => entry.id === 'linkprop-9')
  assert.equal(property?.type, 'linear')
  assert.equal(property?.directions.U3?.effectiveStiffness, 1e6)
  assert.equal(property?.directions.U1?.effectiveStiffness, 0)

  assert.deepEqual(document.rigidLinks, [
    { id: 10, master: beam[0], slave: beam[1], dofs: 0b111111 },
  ])
  // 孤立结点进 joint 表，但没有任何构件引用它。
  const isolated = document.joints.find((joint) => joint.coords[0] === 8)
  assert.ok(isolated)
  assert.equal(
    document.members.some((member) => member.joints.includes(isolated.id)),
    false,
  )
  assert.equal('links' in document, false)
  assert.equal('isolatedNodes' in document, false)

  const report = validateProjectDocumentV8(document)
  assert.equal(report.ok, true, report.issues.map((issue) => `${issue.code}: ${issue.message}`).join('\n'))
})

test('构造：segments: 1 与省略等价，写出时删除该键', () => {
  const document = normalizeDocumentV8({
    name: '规范化',
    members: [{ ...frame(1, [[0, 0, 0], [6, 0, 0]]), segments: 1 }],
    frameSections: [SECTION],
    materials: [C30],
  })
  assert.equal('segments' in document.members[0]!, false)
})

test('构造：StructModelStore 最小模型分支与 normalizeDocumentV8 逐位一致', () => {
  const model = {
    name: '同源',
    guid: newGuid(),
    members: [frame(1, [[0, 0, 0], [6, 0, 0]])],
    frameSections: [SECTION],
    materials: [C30],
    supports: [SUPPORT],
    groups: [GROUP],
  }
  const store = new StructModelStore(model)
  assert.deepEqual(store.documentV8(), normalizeDocumentV8(model))
})

test('构造：缺 members / members 不是数组时报可操作错误，不是原生 TypeError', () => {
  assert.throws(
    () => normalizeDocumentV8({ name: '坏输入' } as never),
    /document-malformed: 文档字段 members 必须是数组/,
  )
})
