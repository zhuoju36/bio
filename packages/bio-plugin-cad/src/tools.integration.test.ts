import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ToolRegistryImpl, runTool } from '@building-in-one/bio-sdk'
import type { ToolExecution } from '@building-in-one/bio-sdk'
import { createGeomNodeBackend } from '@building-in-one/bio-draft'

import { DrawingStore } from './drawings.ts'
import { cadTools } from './tools.ts'
import type { CadGeometry } from './tools.ts'

/**
 * 真实内核上的端到端：工具表 → 容器 → draft-geom → 回写容器。
 *
 * 替身测试锁住接线，这个锁住**跨语言边界**。找不到 wasm 产物就跳过——
 * 几何语义本身由 draft-rs 的原生测试负责。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const CANDIDATES = [
  resolve(HERE, '../../../draft-rs/pkg-geom/draft_geom.js'),
  resolve(HERE, '../../../../draft-rs/pkg-geom/draft_geom.js'),
  resolve(process.cwd(), '../draft-rs/pkg-geom/draft_geom.js'),
]
const MODULE_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  MODULE_PATH === undefined
    ? '未找到 draft-geom 的 WASM 产物（先在 draft-rs 构建 pkg-geom）'
    : false

const execution: ToolExecution = { callId: 'integration', caller: 'script' }

function setup() {
  const backend = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const geometry: CadGeometry = {
    intersections: (entities) => backend.intersections(entities),
    breakAtIntersections: (entities) => backend.breakAtIntersections(entities),
    trimOuter: (targets, boundaries) => backend.trimOuter(targets, boundaries),
    extendEnds: (targets, boundaries) => backend.extendEnds(targets, boundaries),
  }
  const registry = new ToolRegistryImpl()
  for (const tool of cadTools({ store: new DrawingStore(), geometry })) registry.register(tool)
  return registry
}

async function call(registry: ToolRegistryImpl, name: string, args: unknown) {
  const tool = registry.get(name)
  assert.ok(tool !== undefined, `工具不存在：${name}`)
  const outcome = await runTool(tool, args, execution)
  assert.equal(outcome.ok, true, outcome.ok ? '' : `${outcome.error} ${JSON.stringify(outcome.issues)}`)
  return outcome.ok ? (outcome.value as Record<string, any>) : {}
}

test('集成：两条十字线在交点处被打成四段', { skip: SKIP }, async () => {
  const registry = setup()
  const created = await call(registry, 'cad.create_drawing', {
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [5, -5, 5, 5] },
    ],
  })
  const drawingId = created['drawingId'] as string

  const preview = await call(registry, 'cad.intersections', { drawingId })
  assert.equal(preview['count'], 1)
  assert.deepEqual(
    (preview['points'] as { x: number; y: number }[])[0],
    { x: 5, y: 0, a: 1, b: 2 },
  )

  const broken = await call(registry, 'cad.break_at_intersections', { drawingId })
  assert.equal(broken['intersections'], 1)
  assert.equal(broken['removed'], 2)
  assert.equal(broken['created'], 2)

  const queried = await call(registry, 'cad.query', { drawingId })
  assert.equal(queried['total'], 4)
  const ids = (queried['entities'] as { id: number }[]).map((entity) => entity.id)
  assert.deepEqual(ids, [1, 2, 3, 4])
})

test('集成：修剪把目标收到两条边界之间', { skip: SKIP }, async () => {
  const registry = setup()
  const created = await call(registry, 'cad.create_drawing', {
    entities: [
      { kind: 'line', layer: '梁', points: [-5, 0, 15, 0] },
      { kind: 'line', layer: '柱', points: [0, -5, 0, 5] },
      { kind: 'line', layer: '柱', points: [10, -5, 10, 5] },
    ],
  })
  const drawingId = created['drawingId'] as string

  const trimmed = await call(registry, 'cad.trim', { drawingId, targets: [1] })
  assert.equal(trimmed['changed'], true)
  assert.equal(trimmed['removed'], 1)
  assert.equal(trimmed['created'], 0)

  const after = await call(registry, 'cad.query', { drawingId, kinds: ['line'], layers: ['梁'] })
  assert.deepEqual(
    (after['entities'] as { points: number[] }[])[0]?.points,
    [0, 0, 10, 0],
  )
})

test('集成：延伸把目标两端推到边界上', { skip: SKIP }, async () => {
  const registry = setup()
  const created = await call(registry, 'cad.create_drawing', {
    entities: [
      { kind: 'line', layer: '梁', points: [3, 0, 7, 0] },
      { kind: 'line', layer: '柱', points: [0, -5, 0, 5] },
      { kind: 'line', layer: '柱', points: [10, -5, 10, 5] },
    ],
  })
  const drawingId = created['drawingId'] as string

  const extended = await call(registry, 'cad.extend', { drawingId, targets: [1] })
  assert.equal(extended['changed'], true)

  const after = await call(registry, 'cad.query', { drawingId, layers: ['梁'] })
  assert.deepEqual(
    (after['entities'] as { points: number[] }[])[0]?.points,
    [0, 0, 10, 0],
  )
})

test('集成：dryRun 之后图纸一字未动', { skip: SKIP }, async () => {
  const registry = setup()
  const created = await call(registry, 'cad.create_drawing', {
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [5, -5, 5, 5] },
    ],
  })
  const drawingId = created['drawingId'] as string

  const preview = await call(registry, 'cad.break_at_intersections', { drawingId, dryRun: true })
  assert.equal(preview['changed'], false)
  assert.equal(preview['created'], 2)

  const after = await call(registry, 'cad.describe_drawing', { drawingId })
  assert.equal(after['entities'], 2)
  assert.equal(after['version'], 1)
})
