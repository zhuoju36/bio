import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createMemoryBackend, createDraftService } from '@building-in-one/bio-draft'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'
import { createHost } from '@building-in-one/bio-sdk'

import StructPlugin from './index.ts'
import type { StructService } from './index.ts'

/**
 * 结构插件的**配置 → 定义 → 提取**链路。
 *
 * 这个包在 T4 之前零测试；这里钉住四件最容易漂移的事：
 *  1. 配置的毫米截面生成 `FrameSectionDef`（米），id 与提取出的构件引用一致；
 *  2. 提取可从调用方给的 `firstId` 续号，不会二次提取时重复发号；
 *  3. 提取规则只认构件图层，其余图元如实进 `skipped`；
 *  4. **服务面只剩提取**：`derive` / `solve` 已删除（T7c），不得悄悄长回来。
 */

/** 一张最小结构平面图：一根梁、一根柱，外加一条不参与提取的轴网线。 */
const ENTITIES: DraftEntity[] = [
  { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 6, 0] },
  { kind: 'circle', rawType: 'CIRCLE', layer: '柱', points: [0, 0, 0.2] },
  { kind: 'line', rawType: 'LINE', layer: '轴网', points: [0, 0, 0, 6] },
]

async function openDraft(): Promise<DraftDocument> {
  const service = createDraftService(createMemoryBackend({ entities: ENTITIES }))
  return service.open(new Uint8Array([1]))
}

/** 起一个真实宿主并装上结构插件；提取不需要任何 wasm 内核。 */
async function startStruct(): Promise<{
  host: ReturnType<typeof createHost>
  struct: StructService
}> {
  const host = createHost()
  await host.start()
  await host.use(StructPlugin, {})
  const struct = host.ctx.struct
  assert.ok(struct, 'ctx.struct 应可用')
  return { host, struct }
}

test('插件：配置截面生成米制 v8 FrameSection（parts），材料生成 StructMaterial', async () => {
  const { host, struct } = await startStruct()
  try {
    assert.deepEqual(
      struct.definitions.frameSections.map((section) => section.id),
      ['sec-1', 'sec-2'],
      '梁截面 sec-1、柱截面 sec-2；材料 mat-1',
    )
    const beam = struct.definitions.frameSections[0]!
    assert.equal(beam.family, 'frame')
    assert.equal(beam.kind, 'uniform')
    const beamPart = beam.parts[0]!
    assert.equal(beamPart.shape, 'rect')
    if (beamPart.shape !== 'rect') throw new Error('unreachable')
    assert.deepEqual(
      [beamPart.width, beamPart.height],
      [0.3, 0.6],
      '300x600 mm → 0.3×0.6 m 的 rect part',
    )
    const column = struct.definitions.frameSections[1]!
    const columnPart = column.parts[0]!
    assert.equal(columnPart.shape, 'rect')
    if (columnPart.shape !== 'rect') throw new Error('unreachable')
    assert.deepEqual([columnPart.width, columnPart.height], [0.4, 0.4])
    // 材料在 part 里（v8 的构件没有 materialId）。
    assert.equal(beam.parts[0]!.materialId, 'mat-1')
    assert.equal(column.parts[0]!.materialId, 'mat-1')

    const material = struct.definitions.materials[0]!
    assert.equal(material.id, 'mat-1')
    assert.equal(material.name, 'C30')
    assert.equal(material.elastic.E, 3.0e7, '3.0e10 Pa → 3.0e7 kPa')
    assert.equal(material.elastic.nu, 0.2)
    assert.ok(material.elastic.density > 0, 'v8 材料必须有密度（自重 / 质量源）')
  } finally {
    await host.stop()
  }
})

test('插件：提取出的构件引用 definitions 里的 id，没有悬空引用', async () => {
  const { host, struct } = await startStruct()
  try {
    const result = struct.extract(await openDraft())
    const frameSections = new Map(
      struct.definitions.frameSections.map((section) => [section.id, section] as const),
    )
    const materialIds = new Set(struct.definitions.materials.map((material) => material.id))

    assert.equal(result.members.length, 2)
    assert.equal(result.used, 2, '梁与柱各算一个参与提取的图元')
    for (const member of result.members) {
      // v8：构件只引用字符串 sectionId，且必须落在**同族**（frame）sections 里。
      assert.ok(member.sectionId !== undefined, '构件必须有截面引用')
      const section = frameSections.get(member.sectionId)
      assert.ok(section !== undefined, `sectionId ${member.sectionId} 应指向已生成的框架截面`)
      assert.equal(section.family, 'frame', 'frame 构件只能引用框架截面')
      // 材料由截面 parts 承载：每个 part 的 materialId 都必须有效。
      assert.ok(section.parts.length > 0, '截面必须有 parts')
      for (const part of section.parts) {
        assert.ok(materialIds.has(part.materialId), `part 材料 ${part.materialId} 必须存在`)
      }
      // v8 已删除构件材料字段：不应再出现 member.materialId。
      assert.equal(
        Object.hasOwn(member as unknown as Record<string, unknown>, 'materialId'),
        false,
        'v8 构件不得再有 materialId',
      )
    }
    assert.deepEqual(
      result.members.map((member) => member.id),
      [4, 5],
      '构件从定义之后开始发号',
    )
    assert.deepEqual(result.notes, [], '引用齐全时不应有"缺定义"说明')

    // 梁与柱各自的规则值要真的落进几何：z 取配置、柱高从 baseZ 起算。
    const [beam, column] = result.members
    assert.equal(beam?.kind, 'frame')
    assert.equal(beam?.name, 'KL1')
    assert.equal(beam?.sectionId, struct.rules.beamSectionId)
    assert.deepEqual(beam?.points, [
      [0, 0, struct.rules.beamZ],
      [6, 0, struct.rules.beamZ],
    ])
    assert.equal(column?.kind, 'frame')
    assert.equal(column?.name, 'KZ1')
    assert.equal(column?.sectionId, struct.rules.columnSectionId)
    assert.deepEqual(column?.points, [
      [0, 0, struct.rules.columnBaseZ],
      [0, 0, struct.rules.columnBaseZ + struct.rules.columnHeight],
    ])

    // 非构件图层不是"丢弃"，而是进 skipped 并说明原因
    assert.equal(result.skipped.length, 1)
    assert.equal(result.skipped[0]?.layer, '轴网')
    assert.match(result.skipped[0]?.reason ?? '', /不属于构件图层/)
  } finally {
    await host.stop()
  }
})

test('插件：includeGridAsBeams 打开后轴网线才变成梁', async () => {
  const host = createHost()
  await host.start()
  try {
    await host.use(StructPlugin, { includeGridAsBeams: true })
    const result = host.ctx.struct.extract(await openDraft())
    assert.equal(result.members.length, 3)
    // 通用层只有 frame（ADR-0028）：轴网梁与图纸梁的区别在提取规则里，不在 kind 上。
    assert.equal(result.members.filter((member) => member.kind === 'frame').length, 3)
    assert.deepEqual(result.skipped, [])
  } finally {
    await host.stop()
  }
})

test('插件：extract 接受 firstId，二次提取可从文档 nextId 续号', async () => {
  const { host, struct } = await startStruct()
  try {
    const draft = await openDraft()
    const first = struct.extract(draft)
    const nextId = Math.max(...first.members.map((member) => member.id)) + 1
    const second = struct.extract(draft, { firstId: nextId })

    const ids = [...first.members, ...second.members].map((member) => member.id)
    assert.equal(new Set(ids).size, ids.length, '二次提取不得重复发号')
    assert.deepEqual(
      second.members.map((member) => member.id),
      [6, 7],
    )
  } finally {
    await host.stop()
  }
})

test('插件：firstId 小于定义区时显式失败，不覆盖 1–3', async () => {
  const { host, struct } = await startStruct()
  try {
    const draft = await openDraft()
    assert.throws(() => struct.extract(draft, { firstId: 1 }), /≥ 4/)
    assert.throws(() => struct.extract(draft, { firstId: 4.5 }), /≥ 4/)
  } finally {
    await host.stop()
  }
})

test('插件：服务面只剩提取，derive / solve 已从服务上删除', async () => {
  const { host, struct } = await startStruct()
  try {
    // 这里刻意的 `as any` 是本仓库唯一允许的用法：要断言的正是"属性不存在"，
    // 类型系统没有"不存在"的表示；不绕过类型就只能写成永远通过的自证。
    // 它只读、不参与任何运行逻辑。
    const legacy = struct as any
    assert.equal(typeof legacy.derive, 'undefined', 'derive 不应再出现在 ctx.struct 上')
    assert.equal(typeof legacy.solve, 'undefined', 'solve 不应再出现在 ctx.struct 上')
    assert.equal(typeof struct.extract, 'function', 'extract 必须保留')
  } finally {
    await host.stop()
  }
})
