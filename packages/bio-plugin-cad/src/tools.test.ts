import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ToolRegistryImpl, runTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor, ToolExecution } from '@building-in-one/bio-sdk'
import type {
  DraftDocument,
  DraftEntity,
  DraftGeometryEntity,
  DraftSaveInput,
} from '@building-in-one/bio-draft'

import { DrawingStore } from './drawings.ts'
import { cadTools } from './tools.ts'
import type { CadFiles, CadGeometry } from './tools.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */


/**
 * 几何替身。
 *
 * 不验证几何语义（那在 draft-geom 的原生测试与集成测试里），
 * 只验证**工具层的接线**：谁传给内核、结果怎么回写到图纸。
 */
function fakeGeometry(): CadGeometry {
  const piece = (entity: DraftGeometryEntity, from: number, to: number) => ({
    kind: 'line' as const,
    layer: entity.layer,
    points: [from, 0, to, 0],
  })
  return {
    intersections(entities) {
      const points: { x: number; y: number; a: number; b: number }[] = []
      for (let index = 0; index < entities.length; index++) {
        points.push({ x: index, y: 0, a: entities[index]?.id ?? 0, b: entities[0]?.id ?? 0 })
      }
      return { points, testedPairs: entities.length, skipped: 0 }
    },
    breakAtIntersections(entities) {
      const splits = entities
        .filter((entity) => entity.kind === 'line')
        .map((entity) => ({
          sourceId: entity.id,
          pieces: [piece(entity, 0, 5), piece(entity, 5, 10)],
        }))
      return { splits, skipped: entities.length - splits.length, intersections: splits.length }
    },
    trimOuter(targets) {
      const splits = targets.map((entity) => ({
        sourceId: entity.id,
        pieces: [piece(entity, 2, 8)],
      }))
      return { splits, skipped: 0 }
    },
    extendEnds(targets) {
      const splits = targets.map((entity) => ({
        sourceId: entity.id,
        pieces: [piece(entity, -1, 11)],
      }))
      return { splits, skipped: 0 }
    },
  }
}

const FAKE_DOCUMENT: DraftDocument = {
  format: 'dxf',
  layers: ['梁', '轴网'],
  layerColors: [
    { name: '梁', rgb: '#ff0000', aci: 1 },
    { name: '轴网', rgb: '#00ff00' },
  ],
  bbox: null,
  skipped: 2,
  insunits: 4,
  blocks: [],
  layouts: [],
  xrefs: [],
  groups: [],
  dimStyles: [
    {
      name: 'Standard',
      textHeight: 2.5,
      arrowSize: 2.5,
      extensionOffset: 0.625,
      extensionExtend: 1.25,
      dimLineGap: 0.625,
      precision: 2,
      scale: 1,
      textStyle: 'Standard',
    },
  ],
  textStyles: [{ name: 'Standard', fontFamily: 'txt', height: 0, widthFactor: 1, oblique: 0 }],
  dimStyleCurrent: 'Standard',
  textStyleCurrent: 'Standard',
  entities: (): readonly DraftEntity[] => [
    { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 1, 0] },
    { kind: 'text', rawType: 'TEXT', layer: '轴网', points: [0, 0], text: 'B1' },
  ],
}

function fakeFiles() {
  const reads: string[] = []
  const writes: { path: string; bytes: Uint8Array }[] = []
  const saves: DraftSaveInput[] = []
  const files: CadFiles = {
    open: () => Promise.resolve(FAKE_DOCUMENT),
    save: (input) => {
      saves.push(input)
      return Promise.resolve(new Uint8Array([1, 2, 3, 4]))
    },
    read: (path) => {
      reads.push(path)
      return Promise.resolve(new Uint8Array([0]))
    },
    write: (path, bytes) => {
      writes.push({ path, bytes })
      return Promise.resolve()
    },
  }
  return { files, reads, writes, saves }
}

const execution: ToolExecution = { callId: 'test', caller: 'agent' }

function makeRegistry(options: { readonly files?: boolean } = {}) {
  const store = new DrawingStore()
  const geometry = fakeGeometry()
  const fake = fakeFiles()
  const registry = new ToolRegistryImpl()
  const deps = options.files === true ? { store, geometry, files: fake.files } : { store, geometry }
  for (const tool of cadTools(deps)) registry.register(tool)
  return { registry, store, geometry, fake }
}

function toolOf(registry: ToolRegistryImpl, name: string): ToolDescriptor {
  const tool = registry.get(name)
  if (tool === undefined) throw new Error(`工具不存在：${name}`)
  return tool
}

async function call(
  registry: ToolRegistryImpl,
  name: string,
  args: unknown = {},
  options: { readonly confirmed?: boolean } = {},
): Promise<Record<string, any>> {
  const outcome = await runTool(toolOf(registry, name), args, {
    ...execution,
    ...(options.confirmed === true ? { confirmed: true } : {}),
  })
  if (!outcome.ok) {
    throw new Error(`${name} 失败：${outcome.error} ${JSON.stringify(outcome.issues ?? [])}`)
  }
  return outcome.value as Record<string, any>
}

async function callFail(
  registry: ToolRegistryImpl,
  name: string,
  args: unknown,
): Promise<{ error: string; issues?: readonly string[] }> {
  const outcome = await runTool(toolOf(registry, name), args, execution)
  assert.equal(outcome.ok, false, `${name} 本应失败却成功了`)
  return outcome.ok ? { error: '' } : { error: outcome.error, ...(outcome.issues ? { issues: outcome.issues } : {}) }
}

/** 建一张两条相交线 + 一条文字的图。 */
async function sampleDrawing(registry: ToolRegistryImpl): Promise<string> {
  const created = await call(registry, 'cad.create_drawing', {
    name: '样例',
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [5, -5, 5, 5] },
      { kind: 'text', layer: '轴网', points: [1, 1], text: 'B1' },
    ],
  })
  return created['drawingId'] as string
}

/* ────────────────────────────── 工具表 ────────────────────────────── */

test('无文件能力时 8 个工具，有文件能力时 10 个', () => {
  const withoutFiles = makeRegistry().registry
  assert.equal(withoutFiles.list().length, 8)
  assert.equal(withoutFiles.get('cad.open_dxf'), undefined)
  assert.equal(withoutFiles.get('cad.save_dxf'), undefined)

  const withFiles = makeRegistry({ files: true }).registry
  assert.equal(withFiles.list().length, 10)
  assert.ok(withFiles.get('cad.save_dxf'))
})

test('工具名全部点分小写、实现位置在服务端、顺序稳定', () => {
  const { registry } = makeRegistry({ files: true })
  const names = registry.list().map((tool) => tool.name)
  assert.deepEqual(names, [
    'cad.create_drawing',
    'cad.list_drawings',
    'cad.describe_drawing',
    'cad.query',
    'cad.intersections',
    'cad.break_at_intersections',
    'cad.trim',
    'cad.extend',
    'cad.open_dxf',
    'cad.save_dxf',
  ])
  for (const name of names) assert.match(name, /^cad\.[a-z_]+$/)
  assert.equal(registry.listByExecution('server').length, names.length)
  assert.equal(registry.listByExecution('client').length, 0)
})

test('每个工具都能投影成模型的 function schema', async () => {
  const { registry } = makeRegistry({ files: true })
  const { argsJsonSchema } = await import('@building-in-one/bio-sdk')
  for (const tool of registry.list()) {
    const schema = argsJsonSchema(tool.parameters)
    assert.equal(schema['type'], 'object')
    assert.ok(tool.description.length > 10, `${tool.name} 的描述太短，模型读不懂`)
  }
})

test('影响面分类：只有写盘是不可恢复的', () => {
  const { registry } = makeRegistry({ files: true })
  const impacts = Object.fromEntries(
    registry.list().map((tool) => [tool.name, tool.impact]),
  )
  assert.deepEqual(impacts, {
    'cad.create_drawing': 'reversible',
    'cad.list_drawings': 'read',
    'cad.describe_drawing': 'read',
    'cad.query': 'read',
    'cad.intersections': 'read',
    'cad.break_at_intersections': 'reversible',
    'cad.trim': 'reversible',
    'cad.extend': 'reversible',
    'cad.open_dxf': 'reversible',
    'cad.save_dxf': 'irreversible',
  })
})

/* ────────────────────────────── 生命周期 ────────────────────────────── */

test('create_drawing 返回 id 与统计，list_drawings 能列出', async () => {
  const { registry } = makeRegistry()
  const created = await call(registry, 'cad.create_drawing', {
    name: '一层平面',
    entities: [{ kind: 'line', layer: '梁', points: [0, 0, 1, 0] }],
  })
  assert.equal(created['drawingId'], 'd1')
  assert.equal(created['entities'], 1)
  assert.equal(created['layers'], 2) // "0" + "梁"

  const listed = await call(registry, 'cad.list_drawings')
  assert.deepEqual(
    (listed['drawings'] as { id: string }[]).map((item) => item.id),
    ['d1'],
  )
})

test('describe_drawing 给全貌：按数量降序，可截断图层', async () => {
  const { registry } = makeRegistry()
  const drawingId = await sampleDrawing(registry)

  const described = await call(registry, 'cad.describe_drawing', { drawingId })
  assert.equal(described['entities'], 3)
  assert.deepEqual(described['kinds'], [
    { kind: 'line', count: 2 },
    { kind: 'text', count: 1 },
  ])
  // 只列有图元的图层；空图层由 layersTotal 体现
  assert.deepEqual(described['layers'], [
    { layer: '梁', count: 2 },
    { layer: '轴网', count: 1 },
  ])
  assert.equal(described['layersTotal'], 3)

  const capped = await call(registry, 'cad.describe_drawing', { drawingId, topLayers: 1 })
  assert.equal((capped['layers'] as unknown[]).length, 1)
  assert.equal(capped['layersTotal'], 3)
})

test('图纸不存在时报错并列出可用图纸', async () => {
  const { registry } = makeRegistry()
  await sampleDrawing(registry)
  const failure = await callFail(registry, 'cad.describe_drawing', { drawingId: 'd9' })
  assert.match(failure.error, /图纸不存在：d9。当前可用：d1/)
})

test('打开与保存：字节进出、skipped 如实上报', async () => {
  const { registry, fake } = makeRegistry({ files: true })
  const opened = await call(registry, 'cad.open_dxf', { path: '/tmp/a.dxf' })
  assert.equal(opened['format'], 'dxf')
  assert.equal(opened['entities'], 2)
  assert.equal(opened['skipped'], 2)
  assert.deepEqual(fake.reads, ['/tmp/a.dxf'])

  // 缺省 auto
  const tool = toolOf(registry, 'cad.open_dxf')
  const outcome = await runTool(tool, { path: '/tmp/a.dxf' }, execution)
  assert.equal(outcome.ok, true)

  // 写盘不可恢复：未确认时必须被拦下
  const gated = await runTool(
    toolOf(registry, 'cad.save_dxf'),
    { drawingId: opened['drawingId'], path: '/tmp/out.dxf' },
    execution,
  )
  assert.equal(gated.ok, false)
  assert.equal(!gated.ok ? gated.requiresConfirmation : false, true)
  assert.equal(fake.writes.length, 0)

  const saved = await call(
    registry,
    'cad.save_dxf',
    { drawingId: opened['drawingId'], path: '/tmp/out.dxf' },
    { confirmed: true },
  )
  assert.equal(saved['bytes'], 4)
  assert.equal(saved['entities'], 2)
  assert.deepEqual(
    fake.writes.map((write) => write.path),
    ['/tmp/out.dxf'],
  )
  // P325：图层颜色随 open → save 保留（无头图纸也不丢图纸数据）
  assert.deepEqual(fake.saves[0]?.layerColors, FAKE_DOCUMENT.layerColors)
  // 阶段 2：图纸单位同样随 open → save 保留（$INSUNITS=4 不能被无头路径丢掉）
  assert.equal(fake.saves[0]?.insunits, 4)
})

/* ────────────────────────────── 查询 ────────────────────────────── */

test('query 按图层与种类过滤，并分页', async () => {
  const { registry } = makeRegistry()
  const drawingId = await sampleDrawing(registry)

  const all = await call(registry, 'cad.query', { drawingId })
  assert.equal(all['total'], 3)
  assert.equal(all['returned'], 3)

  const beams = await call(registry, 'cad.query', { drawingId, layers: ['梁'] })
  assert.equal(beams['total'], 2)

  const texts = await call(registry, 'cad.query', { drawingId, kinds: ['text'] })
  assert.equal(texts['total'], 1)
  assert.equal((texts['entities'] as { points: number[] }[])[0]?.points?.[0], 1)

  const page = await call(registry, 'cad.query', { drawingId, limit: 2, offset: 2 })
  assert.equal(page['total'], 3)
  assert.equal(page['returned'], 1)
  assert.equal(page['offset'], 2)
})

test('query 的包围盒是粗筛：与矩形相交即命中', async () => {
  const { registry } = makeRegistry()
  const drawingId = await sampleDrawing(registry)
  const hit = await call(registry, 'cad.query', {
    drawingId,
    bbox: { minX: 4, minY: -1, maxX: 6, maxY: 1 },
  })
  // 横线 [0,0]-[10,0] 与竖线 [5,-5]-[5,5] 都穿过该矩形
  assert.equal(hit['total'], 2)

  const miss = await call(registry, 'cad.query', {
    drawingId,
    bbox: { minX: 100, minY: 100, maxX: 200, maxY: 200 },
  })
  assert.equal(miss['total'], 0)
})

test('query 拒绝未知种类，问题清单可读', async () => {
  const { registry } = makeRegistry()
  const drawingId = await sampleDrawing(registry)
  const failure = await callFail(registry, 'cad.query', { drawingId, kinds: ['leader'] })
  assert.deepEqual(failure.issues, [
    'kinds[0]: 只接受 "line" | "circle" | "arc" | "polyline" | "point" | "text" | "mtext" | "polyline3d" | "face3d" | "hatch" | "insert" | "dimension" | "viewport" | "ellipse" | "spline" | "other"，实际是 "leader"',
  ])
})

/* ────────────────────────────── 求交与改动 ────────────────────────────── */

test('intersections 只读，不改版本号', async () => {
  const { registry } = makeRegistry()
  const drawingId = await sampleDrawing(registry)
  const found = await call(registry, 'cad.intersections', { drawingId })
  assert.equal(found['count'], 3)
  assert.equal(found['truncated'], false)
  const after = await call(registry, 'cad.describe_drawing', { drawingId })
  assert.equal(after['version'], 1)
})

test('intersections 结果超过上限时截断并如实标记', async () => {
  const { registry } = makeRegistry()
  const created = await call(registry, 'cad.create_drawing', {
    entities: Array.from({ length: 260 }, (_, index) => ({
      kind: 'line',
      layer: '0',
      points: [index, 0, index, 1],
    })),
  })
  const found = await call(registry, 'cad.intersections', { drawingId: created['drawingId'] })
  assert.equal(found['count'], 260)
  assert.equal(found['returned'], 200)
  assert.equal(found['truncated'], true)
})

test('break 提交：第一段沿用原 id，其余段分配新 id，版本 +1', async () => {
  const { registry, store } = makeRegistry()
  const drawingId = await sampleDrawing(registry)

  const result = await call(registry, 'cad.break_at_intersections', { drawingId })
  assert.equal(result['changed'], true)
  assert.equal(result['removed'], 2) // 两条线各被替换
  assert.equal(result['created'], 2) // 每条线多出一段
  assert.deepEqual(result['newIds'], [4, 5])
  assert.equal(result['intersections'], 2)
  assert.equal(result['version'], 2)

  const record = store.require(drawingId)
  assert.deepEqual(
    record.entities.map((entity) => entity.id),
    [1, 2, 3, 4, 5],
  )
})

test('break 的 dryRun 只报数：不改图、不分配 id', async () => {
  const { registry, store } = makeRegistry()
  const drawingId = await sampleDrawing(registry)

  const preview = await call(registry, 'cad.break_at_intersections', { drawingId, dryRun: true })
  assert.equal(preview['changed'], false)
  assert.equal(preview['removed'], 2)
  assert.equal(preview['created'], 2)
  assert.equal(preview['newIds'], undefined)
  assert.equal(store.require(drawingId).version, 1)
  assert.equal(store.require(drawingId).entities.length, 3)
})

test('break 指定 ids 时只处理这些图元', async () => {
  const { registry } = makeRegistry()
  const drawingId = await sampleDrawing(registry)
  const result = await call(registry, 'cad.break_at_intersections', {
    drawingId,
    ids: [1],
  })
  assert.equal(result['removed'], 1)
  assert.equal(result['created'], 1)
})

test('图元 id 不存在时给出范围（模型据此改对）', async () => {
  const { registry } = makeRegistry()
  const drawingId = await sampleDrawing(registry)
  const failure = await callFail(registry, 'cad.break_at_intersections', {
    drawingId,
    ids: [1, 99],
  })
  assert.match(failure.error, /图元不存在：99/)
  assert.match(failure.error, /现有 id 范围 1–3/)
})

test('trim：targets 必填；边界缺省为除目标外的全部图元', async () => {
  const { registry, store } = makeRegistry()
  const drawingId = await sampleDrawing(registry)

  const missing = await callFail(registry, 'cad.trim', { drawingId })
  assert.deepEqual(missing.issues, ['targets: 必填'])

  const trimmed = await call(registry, 'cad.trim', { drawingId, targets: [1] })
  assert.equal(trimmed['changed'], true)
  assert.equal(trimmed['removed'], 1)
  assert.equal(trimmed['created'], 0)
  const record = store.require(drawingId)
  assert.deepEqual(record.entities.find((entity) => entity.id === 1)?.points, [2, 0, 8, 0])
})

test('trim 显式给边界时不把其余图元当边界', async () => {
  const { registry } = makeRegistry()
  const drawingId = await sampleDrawing(registry)
  const trimmed = await call(registry, 'cad.trim', { drawingId, targets: [1], boundaries: [2] })
  assert.equal(trimmed['removed'], 1)
})

test('extend 与 trim 同一套收尾语义', async () => {
  const { registry, store } = makeRegistry()
  const drawingId = await sampleDrawing(registry)
  const extended = await call(registry, 'cad.extend', { drawingId, targets: [1] })
  assert.equal(extended['changed'], true)
  assert.equal(extended['version'], 2)
  assert.deepEqual(store.require(drawingId).entities.find((entity) => entity.id === 1)?.points, [-1, 0, 11, 0])
})

test('改动结果被渲染成一句人话（规范值仍可读）', async () => {
  const { registry } = makeRegistry()
  const drawingId = await sampleDrawing(registry)
  const outcome = await runTool(
    toolOf(registry, 'cad.trim'),
    { drawingId, targets: [1, 2] },
    execution,
  )
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  assert.deepEqual(outcome.content, [{ type: 'text', text: '已修剪 2 个，新增 0 段' }])
  assert.equal((outcome.value as { removed: number }).removed, 2)
})
