import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createDraftNodeBackend, createDraftService } from '@zhuoju36/bio-draft'

import { extractMembers } from './extract.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODULE_CANDIDATES = [
  resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]
const MODULE_PATH = MODULE_CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  MODULE_PATH === undefined
    ? '未找到 draft-io 的 wasm 产物（先在 draft-rs 构建）'
    : false
const PLAN = resolve(HERE, '../../bio-draft/test-fixtures/plan.dxf')

test('端到端：真实结构平面图 → 结构模型', { skip: SKIP }, async () => {
  const service = createDraftService(createDraftNodeBackend({ modulePath: MODULE_PATH! }))
  const document = await service.open(readFileSync(PLAN))
  const result = extractMembers(document)

  const beams = result.members.filter((m) => m.kind === 'beam')
  const columns = result.members.filter((m) => m.kind === 'column')

  assert.equal(beams.length, 22, '平面上应有 22 根梁')
  assert.equal(columns.length, 15, '平面上应有 15 根柱')
  assert.equal(result.used, 37)

  // 轴网（16）与标注（10）不参与提取，但必须如实计入 skipped
  assert.equal(result.skipped.length, document.entities().length - 37)
  assert.ok(
    result.skipped.every((entry) => entry.reason.length > 0),
    '每条跳过都要有原因',
  )

  // 柱从 0 到 4 m
  assert.deepEqual(columns[0]!.points[0]![2], 0)
  assert.deepEqual(columns[0]!.points[1]![2], 4)
  // 梁在 4 m 标高
  assert.equal(beams[0]!.points[0]![2], 4)
})

test('端到端：提取出的构件可被结构模型接受', { skip: SKIP }, async () => {
  const { StructModelStore, DEFAULT_RULES } = await import('@zhuoju36/bio-struct-model')
  const service = createDraftService(createDraftNodeBackend({ modulePath: MODULE_PATH! }))
  const document = await service.open(readFileSync(PLAN))
  const { members } = extractMembers(document)

  // 提取器只给材料**代号**（C30），不给弹性模量 E——
  // 这是平台的刻意设计：猜一个 E 会给出看起来正常、实际完全错误的位移。
  // E 来自材料库，由专业在派生规则里提供。
  const store = new StructModelStore(
    { name: '来自图纸', members: [...members] },
    {
      ...DEFAULT_RULES,
      materialProps: (material) => (material === 'C30' ? { E: 3.0e10 } : {}),
    },
  )
  const derived = store.derive()

  assert.equal(derived.model.elements.length, 37, '37 个构件应派生 37 个单元')
  // 柱脚与梁柱交点应被合并：15 根柱各有 2 个结点，但梁把它们连起来
  assert.ok(derived.model.nodes.length < 37 * 2, '结点应被合并而不是重复')
})
