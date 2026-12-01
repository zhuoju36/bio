import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDraftService, createMemoryBackend } from '@building-in-one/bio-draft'
import type { DraftEntity } from '@building-in-one/bio-draft'

import { DEFAULT_EXTRACTION_RULES, extractMembers } from './extract.ts'

/** 一张小型结构平面图：两根梁、两根柱、若干非构件图元。 */
const ENTITIES: DraftEntity[] = [
  { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 6, 0] },
  { kind: 'line', rawType: 'LINE', layer: '梁', points: [6, 0, 6, 4] },
  { kind: 'circle', rawType: 'CIRCLE', layer: '柱', points: [0, 0, 0.2] },
  { kind: 'circle', rawType: 'CIRCLE', layer: '柱', points: [6, 4, 0.2] },
  { kind: 'line', rawType: 'LINE', layer: '轴网', points: [-1, 0, 7, 0] },
  { kind: 'text', rawType: 'TEXT', layer: '标注', points: [3, 2], text: 'KL1' },
]

/**
 * 提取规则里的"梁 / 柱"是**角色**，不再写进 kind（通用层只有 frame）。
 * 名称前缀（KL / KZ）是提取器保留的角色标记，测试据此分组。
 */
interface ExtractedMemberShape {
  readonly name?: string
  readonly sectionId?: number
  readonly materialId?: number
  readonly points: readonly (readonly [number, number, number])[]
}

function membersOfRole(
  members: readonly ExtractedMemberShape[],
  role: 'beam' | 'column',
): readonly ExtractedMemberShape[] {
  const prefix = role === 'beam' ? 'KL' : 'KZ'
  return members.filter((member) => (member.name ?? '').startsWith(prefix))
}

async function document() {
  return createDraftService(createMemoryBackend({ entities: ENTITIES })).open(new Uint8Array([1]))
}

test('提取：梁图层上的线 → 梁构件，且抬到指定标高', async () => {
  const { members } = extractMembers(await document())
  const beams = membersOfRole(members, 'beam')

  assert.equal(beams.length, 2)
  assert.deepEqual(beams[0]!.points, [
    [0, 0, 4],
    [6, 0, 4],
  ])
  // 图纸不携带截面定义：默认规则留空，由调用方在文档里指派引用。
  assert.equal(beams[0]!.sectionId, undefined)
  assert.equal(beams[0]!.materialId, undefined)
})

test('提取：未配置截面/材料时在 notes 里如实说明，不编尺寸', async () => {
  const { notes } = extractMembers(await document())

  assert.equal(notes.length, 1)
  assert.match(notes[0]!, /图纸不携带梁截面 \/ 梁材料 \/ 柱截面 \/ 柱材料定义/)
  assert.match(notes[0]!, /FrameSectionDef \/ MaterialDef/)
})

test('提取：规则给出引用时构件带 sectionId/materialId，notes 不再报缺', async () => {
  const result = extractMembers(await document(), {
    beams: { layer: /梁/, z: 4, sectionId: 21, materialId: 22 },
    columns: { layer: /柱/, baseZ: 0, height: 4, sectionId: 23, materialId: 22 },
  })

  for (const member of result.members) {
    assert.ok(member.sectionId, '每个构件都应有截面引用')
    assert.equal(member.materialId, 22)
  }
  assert.equal(membersOfRole(result.members, 'beam')[0]?.sectionId, 21)
  assert.equal(membersOfRole(result.members, 'column')[0]?.sectionId, 23)
  assert.deepEqual(result.notes, [])
})

test('提取：firstId 让构件 id 从定义之后开始（同一文档不跨类重号）', async () => {
  const { members } = extractMembers(await document(), DEFAULT_EXTRACTION_RULES, { firstId: 4 })

  assert.deepEqual(
    members.map((member) => member.id),
    [4, 5, 6, 7],
  )
})

test('提取：非法的 firstId 显式失败，不发可能重号的 id', async () => {
  const doc = await document()
  assert.throws(() => extractMembers(doc, DEFAULT_EXTRACTION_RULES, { firstId: 0 }), /正整数/)
  assert.throws(() => extractMembers(doc, DEFAULT_EXTRACTION_RULES, { firstId: 1.5 }), /正整数/)
})

test('提取：柱图层的圆 → 从柱底到柱顶的竖向构件', async () => {
  const { members } = extractMembers(await document())
  const columns = membersOfRole(members, 'column')

  assert.equal(columns.length, 2)
  assert.deepEqual(columns[0]!.points, [
    [0, 0, 0],
    [0, 0, 4],
  ])
})

test('提取：非构件图层与图元如实计入 skipped，附原因', async () => {
  const { skipped, used } = extractMembers(await document())

  assert.equal(used, 4, '两根梁 + 两根柱')
  assert.equal(skipped.length, 2)
  assert.ok(
    skipped.every((entry) => entry.reason.length > 0),
    '每条跳过都要有原因',
  )
  assert.ok(
    skipped.some((entry) => entry.layer === '轴网'),
    '轴网上的线应被跳过',
  )
  assert.ok(
    skipped.some((entry) => entry.layer === '标注'),
    '标注文字应被跳过',
  )
})

test('提取：梁图层上的非线图元无法提取，如实报告', async () => {
  const doc = await createDraftService(
    createMemoryBackend({
      entities: [{ kind: 'circle', rawType: 'CIRCLE', layer: '梁', points: [1, 1, 0.5] }],
    }),
  ).open(new Uint8Array([1]))

  const result = extractMembers(doc)
  assert.equal(result.members.length, 0)
  assert.equal(result.skipped.length, 1)
  assert.match(result.skipped[0]!.reason, /不是线或多段线/)
})

test('提取：梁图层的多段线逐段成构件（首末点缺陷已修）', async () => {
  const doc = await createDraftService(
    createMemoryBackend({
      entities: [
        {
          kind: 'polyline',
          rawType: 'LWPOLYLINE',
          layer: '梁',
          // L 形：两段，早期实现只取首末点会得到一根斜梁。
          points: [0, 0, 6, 0, 6, 4],
        },
      ],
    }),
  ).open(new Uint8Array([1]))

  const result = extractMembers(doc)
  const beams = membersOfRole(result.members, 'beam')
  assert.equal(beams.length, 2, '一条 L 形多段线是两根梁')
  assert.equal(beams[0]!.points[0]![0], 0)
  assert.equal(beams[0]!.points[1]![0], 6)
  assert.equal(beams[1]!.points[0]![1], 0)
  assert.equal(beams[1]!.points[1]![1], 4)
  assert.equal(result.used, 2)
})

test('提取：零长度的线不构成构件', async () => {
  const doc = await createDraftService(
    createMemoryBackend({
      entities: [{ kind: 'line', rawType: 'LINE', layer: '梁', points: [1, 1, 1, 1] }],
    }),
  ).open(new Uint8Array([1]))

  const result = extractMembers(doc)
  assert.equal(result.members.length, 0)
  assert.match(result.skipped[0]!.reason, /零长度/)
})

test('提取：规则可替换（专业自己决定图层与截面引用）', async () => {
  const doc = await document()
  const result = extractMembers(doc, {
    beams: { layer: '轴网', z: 3, sectionId: 31, materialId: 32 },
    columns: { layer: '柱', baseZ: -1, height: 5, sectionId: 33, materialId: 34 },
  })

  const beams = membersOfRole(result.members, 'beam')
  assert.equal(beams.length, 1, '轴网图层上只有一条线')
  assert.equal(beams[0]!.sectionId, 31)
  assert.equal(beams[0]!.materialId, 32)
  assert.equal(beams[0]!.points[0]![2], 3)

  const column = membersOfRole(result.members, 'column')[0]
  assert.equal(column!.sectionId, 33)
  assert.equal(column!.materialId, 34)
  assert.deepEqual(column!.points, [
    [0, 0, -1],
    [0, 0, 4],
  ])
})

test('提取：构件 id 唯一且递增', async () => {
  const { members } = extractMembers(await document())
  const ids = members.map((m) => m.id)
  assert.equal(new Set(ids).size, ids.length, 'id 不得重复')
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), 'id 应递增')
})
