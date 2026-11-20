import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createMemoryBackend, createDraftService } from '@zhuoju36/bio-draft'
import type { DraftDocument, DraftEntity } from '@zhuoju36/bio-draft'
import { createHost } from '@zhuoju36/bio-sdk'

import StructPlugin from './index.ts'
import type { StructService } from './index.ts'

/**
 * 结构插件的**配置 → 定义 → 提取 → 派生**链路。
 *
 * 这个包在 T4 之前零测试；这里钉住三件最容易漂移的事：
 *  1. 配置的毫米截面生成 `SectionDef`（米），id 与提取出的构件引用一致；
 *  2. 提取可从调用方给的 `firstId` 续号，不会二次提取时重复发号；
 *  3. `derive()` 的 fallback 不会把"调用方截面 + 插件材料"拼成混合文档。
 */

/** 一张最小结构平面图：一根梁、一根柱。 */
const ENTITIES: DraftEntity[] = [
  { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 6, 0] },
  { kind: 'circle', rawType: 'CIRCLE', layer: '柱', points: [0, 0, 0.2] },
]

async function openDraft(): Promise<DraftDocument> {
  const service = createDraftService(createMemoryBackend({ entities: ENTITIES }))
  return service.open(new Uint8Array([1]))
}

/** 起一个真实宿主并装上结构插件；femrs 只配置路径，不加载。 */
async function startStruct(): Promise<{
  host: ReturnType<typeof createHost>
  struct: StructService
}> {
  const host = createHost()
  await host.start()
  await host.use(StructPlugin, { femrsModule: '/nonexistent/femrs.js' })
  const struct = host.ctx.struct
  assert.ok(struct, 'ctx.struct 应可用')
  return { host, struct }
}

test('插件：配置截面生成米制 SectionDef，材料生成 MaterialDef', async () => {
  const { host, struct } = await startStruct()
  try {
    assert.deepEqual(
      struct.definitions.sections.map((section) => section.id),
      [2, 3],
      '梁截面 2、柱截面 3；材料占 1',
    )
    const beam = struct.definitions.sections[0]!
    assert.equal(beam.shape, 'rect')
    assert.deepEqual(beam.params, { b: 0.3, h: 0.6 }, '300x600 mm → 0.3×0.6 m')
    const column = struct.definitions.sections[1]!
    assert.deepEqual(column.params, { b: 0.4, h: 0.4 })

    const material = struct.definitions.materials[0]!
    assert.equal(material.id, 1)
    assert.equal(material.name, 'C30')
    assert.equal(material.E, 3.0e10)
  } finally {
    await host.stop()
  }
})

test('插件：提取出的构件引用 definitions 里的 id，没有悬空引用', async () => {
  const { host, struct } = await startStruct()
  try {
    const result = struct.extract(await openDraft())
    const sectionIds = new Set(struct.definitions.sections.map((section) => section.id))
    const materialIds = new Set(struct.definitions.materials.map((material) => material.id))

    assert.equal(result.members.length, 2)
    for (const member of result.members) {
      assert.ok(member.sectionId !== undefined && sectionIds.has(member.sectionId))
      assert.ok(member.materialId !== undefined && materialIds.has(member.materialId))
    }
    assert.deepEqual(
      result.members.map((member) => member.id),
      [4, 5],
      '构件从定义之后开始发号',
    )
    assert.deepEqual(result.notes, [], '引用齐全时不应有"缺定义"说明')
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

test('插件：derive 在调用方完全没给定义时用插件生成的定义', async () => {
  const { host, struct } = await startStruct()
  try {
    const { members } = struct.extract(await openDraft())
    const derived = struct.derive({ name: '来自图纸', members: [...members] })

    assert.equal(derived.model.elements.length, 2)
    const beam = derived.model.elements.find((element) => element.id === 1)!
    assert.equal(beam.props?.['E'], 3.0e10)
    assert.equal(beam.props?.['b'], 0.3)
    assert.equal(beam.props?.['h'], 0.6)
  } finally {
    await host.stop()
  }
})

test('插件：derive 不把调用方截面与插件材料拼成混合文档', async () => {
  const { host, struct } = await startStruct()
  try {
    const { members } = struct.extract(await openDraft())
    // 只给 sections、不给 materials：缺的一边必须留空并显式失败，
    // 而不是悄悄拿插件的 C30 补上。
    assert.throws(
      () =>
        struct.derive({
          name: '混合',
          members: [...members],
          sections: [
            { id: 2, name: '调用方梁截面', shape: 'rect', params: { b: 0.5, h: 0.9 } },
            { id: 3, name: '调用方柱截面', shape: 'rect', params: { b: 0.5, h: 0.5 } },
          ],
        }),
      /不存在的材料 1/,
    )
  } finally {
    await host.stop()
  }
})
