import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createDraftService } from './document.ts'
import { createDraftNodeBackend } from './node-backend.ts'

/**
 * `draft-io` 的 WASM 产物路径。
 *
 * 它是 Rust 仓库的**构建产物**（不入库），因此探测多个位置；
 * 找不到就**跳过**集成测试——契约测试用内存后端已覆盖，
 * 这里验证的是与真实 DXF 解析器的联调。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const CANDIDATES = [
  // 开发机/CI 显式指定（worktree 布局下 draft-rs 不一定在仓库旁边）。
  ...(typeof process.env.DRAFT_MODULE === 'string' && process.env.DRAFT_MODULE !== ''
    ? [resolve(process.env.DRAFT_MODULE)]
    : []),
  resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]
const MODULE_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP = MODULE_PATH === undefined
  ? '未找到 draft-io 的 WASM 产物（先在 draft-rs 执行 cargo build --target wasm32-unknown-unknown --release 与 wasm-bindgen）'
  : false

const FIXTURE = resolve(HERE, '../test-fixtures/minimal.dxf')

test('集成：读真实 DXF，图元与图层可解析', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const service = createDraftService(backend)
  const document = await service.open(readFileSync(FIXTURE))

  assert.equal(document.format, 'dxf')
  assert.equal(document.skipped, 0, '夹具里只有受支持的类型，不应有跳过项')

  const lines = document.entities({ kinds: ['line'] })
  assert.equal(lines.length, 3, '夹具里有三条线')
  assert.ok(lines.every((line) => line.layer === '梁'))

  const circles = document.entities({ kinds: ['circle'] })
  assert.equal(circles.length, 1)
  assert.equal(circles[0]!.layer, '柱')

  const texts = document.entities({ kinds: ['text'] })
  assert.equal(texts.length, 1)
  assert.equal(texts[0]!.text, 'B1 300x600')
})

test('集成：图层表来自 DXF 的 LAYER 表', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const document = await createDraftService(backend).open(readFileSync(FIXTURE))

  // DXF 必然包含默认图层 "0"，夹具在此基础上定义了三个图层
  const layers = [...document.layers]
  assert.ok(layers.includes('0'), `应含默认图层: ${layers.join(',')}`)
  assert.ok(layers.includes('梁'))
  assert.ok(layers.includes('柱'))
  assert.ok(layers.includes('标注'))
})

test('集成：包围盒覆盖全部图元', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const document = await createDraftService(backend).open(readFileSync(FIXTURE))

  assert.ok(document.bbox)
  // 夹具：线覆盖 (0,0)-(6,4)；圆的圆心在 (6,0)
  assert.ok(document.bbox!.minX <= 0, `minX=${document.bbox!.minX}`)
  assert.ok(document.bbox!.maxX >= 6, `maxX=${document.bbox!.maxX}`)
  assert.ok(document.bbox!.maxY >= 4, `maxY=${document.bbox!.maxY}`)
})

test('集成：读 → 写 → 再读，图元与坐标一致', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const service = createDraftService(backend)
  const original = await service.open(readFileSync(FIXTURE))

  const saved = await service.save({
    layers: original.layers,
    entities: original.entities(),
  })
  assert.ok(saved.length > 0, '应产出 DXF 字节')

  const reloaded = await service.open(saved)
  assert.equal(reloaded.format, 'dxf')
  assert.equal(reloaded.skipped, 0, '往返后不应出现未处理图元')
  assert.equal(
    reloaded.entities().length,
    original.entities().length,
    '往返后图元数量应一致',
  )

  // 逐条比对坐标（浮点容差）
  const before = original.entities()
  const after = reloaded.entities()
  for (let i = 0; i < before.length; i++) {
    assert.equal(after[i]!.kind, before[i]!.kind, `第 ${i} 个图元种类不一致`)
    assert.equal(after[i]!.layer, before[i]!.layer, `第 ${i} 个图元图层不一致`)
    const a = before[i]!.points
    const b = after[i]!.points
    assert.equal(b.length, a.length, `第 ${i} 个图元坐标数量不一致`)
    for (let j = 0; j < a.length; j++) {
      assert.ok(
        Math.abs(a[j]! - b[j]!) < 1e-9,
        `第 ${i} 个图元第 ${j} 个分量往返后变了：${a[j]} != ${b[j]}`,
      )
    }
  }
})

test('集成：图纸单位 $INSUNITS 随 save 写回；DXF 往返后仍为 4 且坐标逐位不变', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const service = createDraftService(backend)
  const original = await service.open(readFileSync(FIXTURE))

  const saved = await service.save({
    layers: original.layers,
    entities: original.entities(),
    insunits: 4,
  })
  const reloaded = await service.open(saved)

  assert.equal(reloaded.insunits, 4, '保存 DXF 后重新打开，$INSUNITS 必须仍是 4（毫米）')
  const before = original.entities().map((entity) => [...entity.points])
  const after = reloaded.entities().map((entity) => [...entity.points])
  assert.deepEqual(after, before, '改单位是解释语义，不应改动任何图元坐标')
})

test('集成：写出的字节可被 real DXF 解析器接受（含中文图层）', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const service = createDraftService(backend)
  const original = await service.open(readFileSync(FIXTURE))

  const saved = await service.save({ layers: original.layers, entities: original.entities() })
  const reloaded = await service.open(saved)

  assert.ok(reloaded.layers.includes('梁'), `中文图层名应保留: ${reloaded.layers.join(',')}`)
})

test('集成：未支持的图元类型必须报错，不能静默丢弃', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const service = createDraftService(backend)

  await assert.rejects(
    () =>
      service.save({
        layers: ['0'],
        entities: [{ kind: 'other', rawType: 'HATCH', layer: '0', points: [] }],
      }),
    /不支持写出/,
  )
})

test('集成：图层颜色随 DXF 往返（P325）', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const service = createDraftService(backend)
  // 夹具里的图层色是索引色（梁 ACI 7 / 柱 ACI 1），读出来应带可显示的 rgb。
  const document = await service.open(readFileSync(FIXTURE))
  const colors = new Map(document.layerColors.map((color) => [color.name, color]))
  assert.ok(colors.has('梁'), `应读出梁的图层色: ${[...colors.keys()].join(',')}`)
  assert.equal(colors.get('梁')!.rgb, '#ffffff')
  assert.equal(colors.get('梁')!.aci, 7, '索引色原样保留');

  // 改一个颜色（自定义 RGB）→ 写回 → 再读：颜色与索引色语义都不丢。
  const updated = [{ name: '梁', rgb: '#12ab34' }, ...document.layerColors.filter((c) => c.name !== '梁')]
  const bytes = await service.save({
    layers: document.layers,
    layerColors: updated,
    entities: document.entities(),
  })
  const reloaded = await service.open(bytes)
  const beam = reloaded.layerColors.find((color) => color.name === '梁')
  assert.deepEqual(beam, { name: '梁', rgb: '#12ab34' }, '真彩色写入后读回一致')
  const pillar = reloaded.layerColors.find((color) => color.name === '柱')
  assert.equal(pillar?.aci, 1, '没改的索引色仍然按索引色写回')
})
