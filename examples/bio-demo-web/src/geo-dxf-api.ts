/**
 * `POST /api/geo/import-dxf` / `POST /api/geo/export-dxf` 的**服务端逻辑**。
 *
 * ## 与结构 DXF 端点的关系
 *
 * 结构工作台的 `/api/struct/import-dxf` 把图纸**转成结构模型**（梁柱墙板）；
 * 这里的 DXF 是**几何曲线交换**：当前 CAD3D 文档 ↔ DXF 曲线，不经过任何专业
 * 语义。两条端点共用同一个 draft-rs wasm 产物（`read_drawing` / `write_dxf`），
 * 但转换层、错误码与响应体是各自的一份，互不影响（需求明确"不改结构 DXF
 * 端点/行为"）。
 *
 * ## 无 wasm → 503，不伪造
 *
 * 路径按 `DXF_MODULE` → `DRAFT_MODULE` 在**请求时**解析（与结构导出同一口径）。
 * 缺失/不是绝对路径/不是普通文件 → 503；产物存在但缺 `write_dxf` → 503 并
 * 说明"重新生成 wasm"。绝不返回一段自己拼的 DXF。
 *
 * ## 一条 undo / 零写入
 *
 * 导入先把整份 DXF 解析完、转换成创建输入，再交 `GeoStore.createObjects`
 * 一次提交；解析失败、单位不支持、没有可导入曲线时**一个对象都不写**。
 */

import { createDraftNodeBackend, createDraftService } from '@building-in-one/bio-draft'
import type { DraftBackend, DraftService } from '@building-in-one/bio-draft'

import { resolveDxfModule } from './dxf-module.ts'
import { documentToDxf, draftToImportInputs, toDraftWriteJson } from './geo-dxf.ts'
import type { GeoApiResponse, GeoService } from './geo-api.ts'

/** 导出端点（POST；返回 base64 供浏览器下载）。 */
export const GEO_DXF_EXPORT_ENDPOINT = '/api/geo/export-dxf'
/** 导入端点（POST；body `{bytesBase64, filename?}`）。 */
export const GEO_DXF_IMPORT_ENDPOINT = '/api/geo/import-dxf'

/** 解码后的大小上限：DXF 是文本，32 MB 已经远超普通建筑图纸。 */
export const GEO_DXF_MAX_BYTES = 32 * 1024 * 1024

/** 内核可用：读与写共用同一个 backend / DraftService。 */
export interface GeoDxfGatewayReady {
  readonly ok: true
  readonly modulePath: string
  readonly backend: DraftBackend
  readonly draft: DraftService
}

/** 内核不可用：503 + 可操作文案（HTTP 帧直接用 status/body）。 */
export interface GeoDxfGatewayFailure {
  readonly ok: false
  readonly status: 503
  readonly body: {
    readonly ok: false
    readonly error: {
      readonly code: string
      readonly message: string
      readonly field: string
    }
  }
}

export type GeoDxfGateway = GeoDxfGatewayReady | GeoDxfGatewayFailure

/** 同一路径只加载一次 wasm（导入与导出共用一个 DraftService 即可）。 */
const services = new Map<string, { backend: DraftBackend; draft: DraftService }>()

/** 清空模块级缓存（测试用）。 */
export function resetGeoDxfCache(): void {
  services.clear()
}

function failure(status: number, code: string, message: string, field: string): {
  status: number
  body: {
    ok: false
    error: { code: string; message: string; field: string }
    skipped?: readonly unknown[]
  }
} {
  return { status, body: { ok: false, error: { code, message, field } } }
}

/**
 * 构造 DXF 读写入口；路径规则/错误文案复用 `resolveDxfModule`。
 *
 * @param env 环境变量表（测试可注入；默认 `process.env`）
 */
export function createGeoDxfGateway(
  env: Readonly<Record<string, string | undefined>> = process.env,
): GeoDxfGateway {
  const resolved = resolveDxfModule(env)
  if (!resolved.ok) {
    return {
      ok: false,
      status: 503,
      body: {
        ok: false,
        error: {
          code: resolved.code,
          message: resolved.message,
          field: 'dxf',
        },
      },
    }
  }
  let entry = services.get(resolved.path)
  if (entry === undefined) {
    const backend = createDraftNodeBackend({ modulePath: resolved.path })
    entry = { backend, draft: createDraftService(backend) }
    services.set(resolved.path, entry)
  }
  return { ok: true, modulePath: resolved.path, backend: entry.backend, draft: entry.draft }
}

/**
 * 导出：当前文档 → DXF 字节（base64）。
 *
 * 只读文档、不占撤销栈；`draft_io` 的写出失败（例如旧产物缺 `write_dxf`）按
 * 503 返回，因为它不是用户的模型问题，重建 wasm 即可。
 */
export async function geoDxfExportRequest(options: {
  readonly service: GeoService
  readonly gateway: GeoDxfGateway
}): Promise<GeoApiResponse> {
  const { service, gateway } = options
  if (gateway.ok !== true) {
    return { status: gateway.status, body: gateway.body }
  }
  let document
  try {
    document = service.store.document
  } catch (error) {
    return failure(
      500,
      'geo-dxf-export-failed',
      `读取当前几何文档失败：${error instanceof Error ? error.message : String(error)}`,
      'document',
    )
  }
  const exported = documentToDxf(document)
  if (exported.entities.length === 0) {
    return {
      status: 422,
      body: {
        ok: false,
        error: {
          code: 'geo-dxf-nothing-to-export',
          message:
            '当前文档没有可导出的曲线：DXF 交换只支持 line/polyline/circle/arc/spline/ellipse/' +
            'NURBS/修剪/偏移曲线；点、曲面、网格、注释与块不会写进 DXF。',
          field: 'document',
        },
        skipped: exported.skipped,
      },
    }
  }
  let bytes: Uint8Array
  try {
    // 直接走 backend.write：DraftService.save 不转发 $INSUNITS，会在 round-trip
    // 里把"米"变成"无单位"；导出必须保留单位。
    bytes = gateway.backend.write(toDraftWriteJson(exported), 'dxf')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 缺 write_dxf / 产物旧 → 503（部署问题）；其余写出错误 → 500。
    const status = message.includes('write_dxf') ? 503 : 500
    return failure(status, 'geo-dxf-write-failed', message, 'dxf')
  }
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return failure(500, 'geo-dxf-write-failed', 'DXF 写出返回了空字节。', 'dxf')
  }
  return {
    status: 200,
    body: {
      ok: true,
      format: 'dxf',
      filename: exported.filename,
      bytesBase64: Buffer.from(bytes).toString('base64'),
      bytes: bytes.length,
      insunits: exported.insunits,
      stats: exported.stats,
      layers: exported.layers,
      bbox: exported.bbox,
      skipped: exported.skipped,
      notes: exported.notes,
    },
  }
}

/** base64 校验：标准字母表 + 可选 padding；解码后非空且 ≤ 上限。 */
function decodeBase64(value: unknown):
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly message: string } {
  if (typeof value !== 'string' || value === '') {
    return { ok: false, message: '缺少 bytesBase64：请上传 .dxf 文件（base64 编码）。' }
  }
  const cleaned = value.replace(/^data:[^,]*,/, '').replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
    return { ok: false, message: 'bytesBase64 不是合法的标准 base64。' }
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(Buffer.from(cleaned, 'base64'))
  } catch {
    return { ok: false, message: 'bytesBase64 解码失败。' }
  }
  if (bytes.length === 0) return { ok: false, message: 'DXF 文件是空的。' }
  if (bytes.length > GEO_DXF_MAX_BYTES) {
    return {
      ok: false,
      message:
        `DXF 文件解码后 ${bytes.length} 字节，超过 ${GEO_DXF_MAX_BYTES} 字节上限；` +
        '请先在原软件里清理/拆分图纸。',
    }
  }
  return { ok: true, bytes }
}

/**
 * 导入：DXF 字节 → 曲线对象（一条 undo）。
 *
 * 转换失败/单位不支持/没有可导入曲线都**零写入**；成功响应带 `ids`（与创建
 * 顺序一致，客户端据此选中新对象）与 `skipped` 原因清单。
 */
export async function geoDxfImportRequest(options: {
  readonly service: GeoService
  readonly gateway: GeoDxfGateway
  readonly payload: unknown
  /** 增量协议（P1）：透传给 `service.importDxf`，只影响成功响应形状。 */
  readonly delta?: boolean
}): Promise<GeoApiResponse> {
  const { service, gateway, payload } = options
  if (gateway.ok !== true) {
    return { status: gateway.status, body: gateway.body }
  }
  const body = payload !== null && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {}
  const decoded = decodeBase64(body['bytesBase64'])
  if (decoded.ok !== true) {
    return failure(400, 'geo-dxf-file-invalid', decoded.message, 'bytesBase64')
  }
  let draftDocument
  try {
    draftDocument = await gateway.draft.open(decoded.bytes, 'dxf')
  } catch (error) {
    return failure(
      422,
      'geo-dxf-parse-failed',
      `DXF 解析失败：${error instanceof Error ? error.message : String(error)}`,
      'bytesBase64',
    )
  }
  const converted = draftToImportInputs(draftDocument, { bytes: decoded.bytes })
  if (converted.ok !== true) {
    return failure(422, converted.code, converted.message, 'bytesBase64')
  }
  if (converted.objects.length === 0) {
    return {
      status: 422,
      body: {
        ok: false,
        error: {
          code: 'geo-dxf-nothing-to-import',
          message:
            'DXF 里没有可导入的曲线：支持 LINE / LWPOLYLINE / POLYLINE / CIRCLE / ARC / SPLINE；' +
            '其余实体见 skipped 原因（不会静默丢弃）。',
          field: 'bytesBase64',
        },
        skipped: converted.skipped,
        notes: converted.notes,
      },
    }
  }
  const imported = service.importDxf(
    converted.objects,
    options.delta === true ? { delta: true } : undefined,
  )
  if (imported.status !== 200 || imported.body['ok'] !== true) {
    // store 校验失败（例如几何退化）：原文透传，且整批零写入。
    return {
      status: imported.status,
      body: {
        ...imported.body,
        skipped: converted.skipped,
        notes: converted.notes,
      },
    }
  }
  // 字段名冲突提醒：full 响应的 `layers` 一直是“DXF 源图层名”（客户端只用于
  // 提示），而 delta 响应的 `layers` 是**文档的 LayerDef 数组**（协议要求）。
  // delta 模式下把源图层名改放 `sourceLayers`，否则会覆盖客户端刚 patch 的
  // 文档图层，导致图层面板出现 DXF 图层名字符串而不是 LayerDef。
  const deltaBody = imported.body['document'] === undefined
  return {
    status: 200,
    body: {
      ...imported.body,
      ok: true,
      count: converted.objects.length,
      ...(deltaBody ? { sourceLayers: converted.layers } : { layers: converted.layers }),
      insunits: converted.insunits,
      unitFactor: converted.unitFactor,
      stats: converted.stats,
      skipped: converted.skipped,
      notes: converted.notes,
    },
  }
}
