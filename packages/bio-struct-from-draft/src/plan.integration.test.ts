import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createDraftNodeBackend, createDraftService } from '@building-in-one/bio-draft'

import { extractMembers } from './extract.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODULE_CANDIDATES = [
  // 集成分支布局：<repo>/../draft-rs（worktree 与主仓库都覆盖）
  resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  // worktree 布局：仓库在 bio-wt/<task> 下，draft-rs 与本仓库同级（software-automation 根）
  resolve(HERE, '../../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]
const MODULE_PATH = MODULE_CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  MODULE_PATH === undefined
    ? '未找到 draft-io 的 wasm 产物（先在 draft-rs 构建）'
    : false
const PLAN = resolve(HERE, '../../bio-draft/test-fixtures/plan.dxf')

// P1 之后只有 frame 一种维度：梁/柱的区分只能靠几何（竖向 = 柱），不再是 kind。
// 这里按端点高差判定，断言仍钉住"22 梁 + 15 柱"。
const isVertical = (m: {
  points?: readonly (readonly [number, number, number])[]
}): boolean => {
  const [a, b] = m.points ?? []
  return (
    a !== undefined &&
    b !== undefined &&
    Math.abs(a[0] - b[0]) < 1e-9 &&
    Math.abs(a[1] - b[1]) < 1e-9 &&
    Math.abs(a[2] - b[2]) > 1e-9
  )
}

test('端到端：真实结构平面图 → 结构模型', { skip: SKIP }, async () => {
  const service = createDraftService(createDraftNodeBackend({ modulePath: MODULE_PATH! }))
  const document = await service.open(readFileSync(PLAN))
  const result = extractMembers(document)

  const beams = result.members.filter((m) => !isVertical(m))
  const columns = result.members.filter((m) => isVertical(m))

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
  assert.deepEqual(columns[0]!.points![0]![2], 0)
  assert.deepEqual(columns[0]!.points![1]![2], 4)
  // 梁在 4 m 标高
  assert.equal(beams[0]!.points![0]![2], 4)
})

test('端到端：提取出的构件可被结构模型接受', { skip: SKIP }, async () => {
  const { StructModelStore } = await import('@building-in-one/bio-struct-model')
  const service = createDraftService(createDraftNodeBackend({ modulePath: MODULE_PATH! }))
  const document = await service.open(readFileSync(PLAN))
  const { members } = extractMembers(document)

  // 图纸只给出几何；截面是文档层的定义，由专业建好后让构件引用（材料在截面 parts 里）。
  // 提取器不猜 E——猜一个 E 会给出看起来正常、实际完全错误的位移。
  const store = new StructModelStore({
    name: '来自图纸',
    members: members.map((member) => ({
      ...member,
      sectionId: isVertical(member) ? 'sec-101' : 'sec-100',
    })),
    frameSections: [
      {
        id: 'sec-100',
        name: '梁 300×600',
        family: 'frame',
        kind: 'uniform',
        parts: [
          { id: 'part-1', role: 'concrete', materialId: 'mat-102', shape: 'rect', width: 0.3, height: 0.6 },
        ],
      },
      {
        id: 'sec-101',
        name: '柱 400×400',
        family: 'frame',
        kind: 'uniform',
        parts: [
          { id: 'part-1', role: 'concrete', materialId: 'mat-102', shape: 'rect', width: 0.4, height: 0.4 },
        ],
      },
    ],
    surfaceSections: [],
    materials: [
      {
        id: 'mat-102',
        name: 'C30',
        kind: 'concrete',
        grade: 'C30',
        elastic: { E: 3.0e7, nu: 0.2, density: 2500 / 9.80665 },
      },
    ],
  })
  const derived = store.derive()

  assert.equal(derived.model.elements.length, 37, '37 个构件应派生 37 个单元')
  // 柱脚与梁柱交点应被合并：15 根柱各有 2 个结点，但梁把它们连起来
  assert.ok(derived.model.nodes.length < 37 * 2, '结点应被合并而不是重复')
})
