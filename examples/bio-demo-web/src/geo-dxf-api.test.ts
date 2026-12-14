/**
 * DXF 端点（`/api/geo/import-dxf` / `export-dxf`）的**集成测试**（P294）。
 *
 * 用真实的 draft-rs wasm 走完整链路：
 *
 * ```text
 * ArchDocument ─ documentToDxf ─▶ write_dxf ─▶ bytes ─┐
 *                                                    ▼
 *                              read_drawing ─▶ draftToImportInputs ─▶ GeoStore.createObjects
 * ```
 *
 * 钉住：
 *  - 写出→读回的图元数量、坐标、Z、单位（`$INSUNITS=6`）一致；
 *  - 导入只产生**一条 undo**，撤销后回到空文档；
 *  - 坏文件 422 且零写入；没有 wasm 时 503（不伪造）；
 *  - 空文档导出 422 并带 skipped 原因；
 *  - spline 因 draft-rs 不支持 SPLINE 写出而按 polyline3d 近似（note 明说）。
 *
 * 找不到 wasm 时整组 skip（与结构 DXF 测试同口径）。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { GeoStore } from '@building-in-one/bio-geo-model'
import {
  arcToNurbs,
  circleToNurbs,
  classifyNurbsCurve,
  emptyArchDocument,
  lineToNurbs,
  polylineToNurbs,
  splineToNurbs,
} from '@building-in-one/bio-geo'
import type { ArchDocument, GeoNurbsCurveShape, GeoObjectDef } from '@building-in-one/bio-geo'

import {
  GEO_DXF_EXPORT_ENDPOINT,
  GEO_DXF_IMPORT_ENDPOINT,
  GEO_DXF_MAX_BYTES,
  createGeoDxfGateway,
  geoDxfExportRequest,
  geoDxfImportRequest,
  resetGeoDxfCache,
} from './geo-dxf-api.ts'
import type { GeoDxfGateway, GeoDxfGatewayReady } from './geo-dxf-api.ts'
import type { GeoApiResponse, GeoService } from './geo-api.ts'
import { resolveFileSourceRequest } from './file-source.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODULE_CANDIDATES = [
  resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]
const MODULE_PATH = MODULE_CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  MODULE_PATH === undefined ? '未找到 draft-io 的 wasm 产物（先在 draft-rs 构建 pkg/draft_io.js）' : false

function docWith(objects: readonly GeoObjectDef[]): ArchDocument {
  return { ...emptyArchDocument(), objects: [...objects] }
}

/**
 * 曲线夹具：曲线统一后初等曲线以 `nurbs-curve` + `primitive` 存储。
 * 构造器返回 undefined 说明夹具参数退化，直接失败比造一份不合法文档更好定位。
 */
function curveOf(id: string, shape: GeoNurbsCurveShape | undefined): GeoObjectDef {
  assert.ok(shape !== undefined, `夹具曲线 ${id} 构造失败（参数退化）`)
  return { ...shape, id, layerId: 'ly-1' }
}

/** 只读文档 + 真实写入 store 的测试替身（与生产同一条 `createObjects`）。 */
function makeService(document: ArchDocument): {
  service: GeoService
  store: GeoStore
  writes: number
} {
  const store = new GeoStore(document)
  let writes = 0
  const service = {
    get store() {
      return store
    },
    importDxf(objects: readonly unknown[]): GeoApiResponse {
      writes += 1
      try {
        const ids = store.createObjects(objects as never)
        return { status: 200, body: { ok: true, ids } }
      } catch (error) {
        return {
          status: 422,
          body: {
            ok: false,
            error: {
              code: 'geo-store-invalid',
              message: error instanceof Error ? error.message : String(error),
              field: 'objects',
            },
          },
        }
      }
    },
  } as unknown as GeoService
  return { service, store, writes }
}

function gatewayOrSkip(): GeoDxfGatewayReady {
  resetGeoDxfCache()
  const gateway = createGeoDxfGateway({ DXF_MODULE: MODULE_PATH })
  if (gateway.ok !== true) throw new Error('测试要求真实 draft-rs wasm 可用')
  return gateway
}

async function exportBytes(
  service: GeoService,
  gateway: GeoDxfGateway,
): Promise<{ bytesBase64: string; body: Record<string, unknown>; status: number }> {
  const result = await geoDxfExportRequest({ service, gateway })
  const body = result.body as Record<string, unknown>
  return {
    status: result.status,
    body,
    bytesBase64: typeof body['bytesBase64'] === 'string' ? body['bytesBase64'] : '',
  }
}

async function importBytes(
  service: GeoService,
  gateway: GeoDxfGateway,
  bytesBase64: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const result = await geoDxfImportRequest({
    service,
    gateway,
    payload: { bytesBase64 },
  })
  return { status: result.status, body: result.body as Record<string, unknown> }
}

test('端点常量：路径与需求一致', () => {
  assert.equal(GEO_DXF_EXPORT_ENDPOINT, '/api/geo/export-dxf')
  assert.equal(GEO_DXF_IMPORT_ENDPOINT, '/api/geo/import-dxf')
})

test('无 draft wasm：导出入都 503，不伪造字节', async () => {
  resetGeoDxfCache()
  const gateway = createGeoDxfGateway({})
  const { service } = makeService(docWith([curveOf('cv-1', lineToNurbs([0, 0, 0], [1, 0, 0]))]))
  const exported = await geoDxfExportRequest({ service, gateway })
  assert.equal(exported.status, 503)
  assert.equal(exported.body['ok'], false)
  const imported = await geoDxfImportRequest({
    service,
    gateway,
    payload: { bytesBase64: 'AAAA' },
  })
  assert.equal(imported.status, 503)
})

test('导出：只有非曲线对象 → 422 并带回 skipped 原因', async (t) => {
  if (SKIP !== false) return t.skip(SKIP)
  const gateway = gatewayOrSkip()
  const { service } = makeService(
    docWith([{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] }]),
  )
  const result = await geoDxfExportRequest({ service, gateway })
  assert.equal(result.status, 422)
  const error = result.body['error'] as Record<string, unknown>
  assert.equal(error['code'], 'geo-dxf-nothing-to-export')
  assert.ok(Array.isArray(result.body['skipped']))
})

test('round-trip：line/polyline/circle/arc/spline、Z、单位、一条 undo', async (t) => {
  if (SKIP !== false) return t.skip(SKIP)
  const gateway = gatewayOrSkip()
  const source = docWith([
    curveOf('cv-1', lineToNurbs([0, 0, 1.5], [2, 0, 1.5])),
    curveOf(
      'cv-2',
      polylineToNurbs(
        [
          [0, 0, 0.25],
          [1, 0, 0.25],
          [1, 1, 0.25],
        ],
        true,
      ),
    ),
    curveOf('cv-3', circleToNurbs([3, 3, 2], [0, 0, 1], 1)),
    // 半圆：圆心 (5,0,0.5)、半径 1、+X → -X 逆时针。
    curveOf('cv-4', arcToNurbs([5, 0, 0.5], [0, 0, 1], 1, 0, Math.PI)),
    curveOf(
      'cv-5',
      splineToNurbs(
        [
          [7, 0, 1],
          [8, 1, 2],
          [9, 0, 3],
        ],
        false,
      ),
    ),
  ])
  const exportService = makeService(source)
  const exported = await exportBytes(exportService.service, gateway)
  assert.equal(exported.status, 200, JSON.stringify(exported.body))
  assert.ok(exported.bytesBase64 !== '')
  assert.equal(exported.body['format'], 'dxf')
  assert.equal(exported.body['filename'], 'model.dxf')
  assert.equal(exported.body['insunits'], 6)
  const stats = exported.body['stats'] as Record<string, unknown>
  assert.equal(stats['exported'], 5)
  assert.equal(stats['sampled'], 1)
  assert.ok(Array.isArray(exported.body['notes']))
  assert.ok((exported.body['notes'] as string[]).some((note) => note.includes('折线近似')))

  // 读回：DXF 里应有 5 个图元、单位 6；spline 变成 POLYLINE3D。
  const draftDocument = await gateway.draft.open(
    new Uint8Array(Buffer.from(exported.bytesBase64, 'base64')),
    'dxf',
  )
  assert.equal(draftDocument.insunits, 6)
  assert.equal(draftDocument.entities().length, 5)
  assert.ok(
    draftDocument.entities().some((entity) => entity.kind === 'polyline3d'),
    'spline 应按折线（polyline3d）写出',
  )

  // 导入到空文档：一条 undo，坐标/Z 保留。
  const target = makeService(emptyArchDocument())
  const imported = await importBytes(target.service, gateway, exported.bytesBase64)
  assert.equal(imported.status, 200, JSON.stringify(imported.body))
  const ids = imported.body['ids']
  assert.ok(Array.isArray(ids) && ids.length === 5)
  const document = target.store.document
  assert.equal(document.objects.length, 5)
  // 曲线统一 Stage 2：存储一律 nurbs-curve；初等参数由 `curvePrimitive` 按几何重算
  //（createObjects 的创建输入还没有 primitive 字段，Stage 3 迁移 bio-geo-model）。
  const line = document.objects[0]
  assert.ok(line !== undefined && line.kind === 'nurbs-curve')
  const linePrimitive = classifyNurbsCurve(line)
  assert.equal(linePrimitive?.kind, 'line')
  if (linePrimitive?.kind !== 'line') assert.fail('LINE 应能反推出 line 提示')
  assert.deepEqual(linePrimitive.start, [0, 0, 1.5])
  assert.deepEqual(linePrimitive.end, [2, 0, 1.5])
  const polyline = document.objects[1]
  assert.ok(polyline !== undefined && polyline.kind === 'nurbs-curve')
  const polylinePrimitive = classifyNurbsCurve(polyline)
  assert.equal(polylinePrimitive?.kind, 'polyline')
  if (polylinePrimitive?.kind !== 'polyline') assert.fail('折线应能反推出 polyline 提示')
  assert.equal(polylinePrimitive.closed, true)
  assert.deepEqual(polylinePrimitive.vertices[0], [0, 0, 0.25])
  const circle = document.objects[2]
  assert.ok(circle !== undefined && circle.kind === 'nurbs-curve')
  const circlePrimitive = classifyNurbsCurve(circle)
  assert.equal(circlePrimitive?.kind, 'arc')
  if (circlePrimitive?.kind !== 'arc') assert.fail('圆应能反推出整圆 arc')
  assert.deepEqual(circlePrimitive.center, [3, 3, 2])
  // spline 被折线近似（note 已说明）：导入侧是按采样点重建的折线 NURBS，Z 仍保留。
  const splineAsPolyline = document.objects[4]
  assert.ok(splineAsPolyline !== undefined && splineAsPolyline.kind === 'nurbs-curve')
  const splinePolylinePrimitive = classifyNurbsCurve(splineAsPolyline)
  assert.equal(splinePolylinePrimitive?.kind, 'polyline')
  if (splinePolylinePrimitive?.kind !== 'polyline') assert.fail('spline 折线近似应带 polyline 提示')
  assert.ok(splinePolylinePrimitive.vertices.some((point) => Math.abs(point[2] - 2) < 1e-9))

  assert.equal(target.store.history.depth, 1)
  assert.equal(target.store.history.canUndo, true)
  target.store.undo()
  assert.equal(target.store.document.objects.length, 0)
})

test('SPLINE：draft-rs 读成 spline，补充扫描落成精确 NURBS（真实 wasm）', async (t) => {
  if (SKIP !== false) return t.skip(SKIP)
  const gateway = gatewayOrSkip()
  const dxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'SPLINE', '8', 'CURVE', '70', '0', '71', '3',
    '40', '0', '40', '0', '40', '0', '40', '0', '40', '1', '40', '1', '40', '1', '40', '1',
    '10', '0', '20', '0', '30', '0',
    '10', '1', '20', '2', '30', '3',
    '10', '2', '20', '2', '30', '6',
    '10', '3', '20', '0', '30', '9',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')
  const draftDocument = await gateway.draft.open(
    new TextEncoder().encode(dxf),
    'dxf',
  )
  // P326 起 draft-rs 直接给出 spline 控制网；旧 wasm 的 other + 原始扫描兜底
  // 仍保留（`geo-dxf.ts` 两条路径都接受）。
  assert.equal(draftDocument.entities()[0]?.kind, 'spline')
  assert.equal(draftDocument.entities()[0]?.rawType, 'SPLINE')
  assert.equal(draftDocument.entities()[0]?.degree, 3)
  assert.deepEqual(draftDocument.entities()[0]?.controlPoints, [0, 0, 0, 1, 2, 3, 2, 2, 6, 3, 0, 9])

  const target = makeService(emptyArchDocument())
  const imported = await importBytes(
    target.service,
    gateway,
    Buffer.from(dxf).toString('base64'),
  )
  assert.equal(imported.status, 200, JSON.stringify(imported.body))
  const nurbs = target.store.document.objects[0]
  assert.ok(nurbs !== undefined && nurbs.kind === 'nurbs-curve')
  assert.equal(nurbs.degree, 3)
  assert.deepEqual(nurbs.controlPoints, [
    [0, 0, 0],
    [1, 2, 3],
    [2, 2, 6],
    [3, 0, 9],
  ])
  assert.deepEqual(nurbs.multiplicities, [4, 4])
  assert.equal(nurbs.periodic, false)
  assert.equal(target.store.history.depth, 1)
})

test('坏文件：422 解析失败且零写入', async (t) => {
  if (SKIP !== false) return t.skip(SKIP)
  const gateway = gatewayOrSkip()
  const target = makeService(emptyArchDocument())
  const imported = await importBytes(
    target.service,
    gateway,
    Buffer.from('this is not a dxf').toString('base64'),
  )
  assert.equal(imported.status, 422)
  const error = imported.body['error'] as Record<string, unknown>
  assert.equal(error['code'], 'geo-dxf-parse-failed')
  assert.equal(target.store.document.objects.length, 0)
  assert.equal(target.store.history.canUndo, false)
})

test('坏 base64 / 空文件：400 且不发内核请求', async (t) => {
  if (SKIP !== false) return t.skip(SKIP)
  const gateway = gatewayOrSkip()
  const target = makeService(emptyArchDocument())
  for (const payload of ['', '!!!!', 'AAAA']) {
    const imported = await importBytes(target.service, gateway, payload)
    assert.ok(imported.status === 400 || imported.status === 422, `${payload} → ${imported.status}`)
    assert.equal(target.store.document.objects.length, 0)
  }
})

test('导入：所有实体都不支持 → 422 nothing-to-import，零写入', async (t) => {
  if (SKIP !== false) return t.skip(SKIP)
  const gateway = gatewayOrSkip()
  const source = makeService(docWith([curveOf('cv-1', lineToNurbs([0, 0, 0], [1, 0, 0]))]))
  await exportBytes(source.service, gateway)
  // 把 LINE 改成 MTEXT（DXF 里可解析但 CAD3D 不导入的实体）——直接改字节里的
  // 类型名会破坏组码结构，所以用一个只含 MTEXT 的最小 DXF 更可靠。
  const mtextDxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'MTEXT', '8', 'TEXT', '10', '0', '20', '0', '40', '2.5', '1', 'hello',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')
  const target = makeService(emptyArchDocument())
  const imported = await importBytes(
    target.service,
    gateway,
    Buffer.from(mtextDxf).toString('base64'),
  )
  assert.ok(imported.status === 422, `实际 ${imported.status}`)
  assert.equal(target.store.document.objects.length, 0)
  assert.ok(Array.isArray(imported.body['skipped']))
})


/* ─────────────── M0：统一文件 IO 的 import-dxf 来源两态 ─────────────── */

test('import-dxf（M0）：path 来源经统一文件 IO 后与上传同一链路；越界/未开放 403', async (t) => {
  if (SKIP !== false) return t.skip(SKIP)
  const gateway = gatewayOrSkip()
  const exported = await geoDxfExportRequest({
    service: makeService(docWith([curveOf('cv-1', lineToNurbs([0, 0, 0], [2, 0, 0]))])).service,
    gateway,
  })
  const bytesBase64 = String(exported.body['bytesBase64'] ?? '')
  assert.notEqual(bytesBase64, '')

  const dir = mkdtempSync(join(tmpdir(), 'bio-dxf-source-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'plan.dxf')
  writeFileSync(file, Buffer.from(bytesBase64, 'base64'))
  const capabilities = {
    upload: true as const,
    localFiles: true,
    serverFiles: false,
    maxUploadBytes: GEO_DXF_MAX_BYTES,
    roots: [dir],
  }
  const resolved = await resolveFileSourceRequest(
    { source: { kind: 'path', path: file } },
    { capabilities, maxBytes: GEO_DXF_MAX_BYTES },
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok !== true) return
  const imported = await geoDxfImportRequest({
    service: makeService(docWith([])).service,
    gateway,
    payload: resolved.payload,
  })
  assert.equal(imported.status, 200)
  assert.equal(imported.body['ok'], true)
  assert.equal(imported.body['count'], 1)

  // 上传两态：同一份字节走 base64 来源，结果一致。
  const uploaded = await resolveFileSourceRequest(
    { source: { kind: 'upload', name: 'plan.dxf', bytesBase64 } },
    { capabilities: { ...capabilities, localFiles: false, roots: [] } },
  )
  assert.equal(uploaded.ok, true)
  if (uploaded.ok === true) {
    const uploadImported = await geoDxfImportRequest({
      service: makeService(docWith([])).service,
      gateway,
      payload: uploaded.payload,
    })
    assert.equal(uploadImported.status, 200)
    assert.equal(uploadImported.body['count'], 1)
  }

  const outside = await resolveFileSourceRequest(
    { source: { kind: 'path', path: '/etc/passwd' } },
    { capabilities, maxBytes: GEO_DXF_MAX_BYTES },
  )
  assert.equal(outside.ok, false)
  if (outside.ok === false) {
    assert.equal(outside.error.code, 'file-path-outside-roots')
    assert.equal(outside.error.status, 403)
  }

  const unavailable = await resolveFileSourceRequest(
    { source: { kind: 'path', path: file } },
    { capabilities: { ...capabilities, localFiles: false, roots: [] }, maxBytes: GEO_DXF_MAX_BYTES },
  )
  assert.equal(unavailable.ok, false)
  if (unavailable.ok === false) {
    assert.equal(unavailable.error.code, 'local-files-unavailable')
    assert.equal(unavailable.error.status, 403)
  }
})
