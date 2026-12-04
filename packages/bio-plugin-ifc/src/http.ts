/**
 * `/api/ifc/*` 的**纯函数路由层**（与 HTTP 框架解耦）。
 *
 * 与 `bio-plugin-steel-design/src/http.ts` 同一分层：输入是 method / pathname /
 * search / body，输出是 `{status, json}` 或 `{status, binary, headers}`；
 * `examples/bio-demo-web/server.ts` 只负责读请求体与写响应。好处是路由契约
 * 可以在 Node 里直接单测（用真实 fixture），不必起浏览器或 HTTP 服务。
 *
 * ## 响应约定
 *
 *  - 成功 JSON：`{ ok: true, ... }`；
 *  - 失败一律 `{ ok: false, error: { code, message } }`，`code` 稳定可编程；
 *  - 几何：`application/octet-stream`，容器格式见 `geometry.ts`；只把少量分页
 *    元数据（offset/limit/total/pending/cached/耗时）放响应头，chunk 元数据在
 *    body 前置段。理由见该文件头（大头会撞 Node 的响应头上限）。
 *
 * ## 分页语义
 *
 *  - `elements` 的单位是**构件**；`offset` 默认 0，`limit` 默认 200、最大 1000。
 *  - `geometry` 的单位是 **chunk**（placed geometry；一个构件可能多 chunk），
 *    `offset` 默认 0，`limit` 默认 64、最大 512。
 *
 * ## BIFC1 / BIFC2 的协商（M2）
 *
 * M2 起宿主在后台流式三角化，几何页是"当前缓存了多少给多少"。为了不破坏
 * M1 客户端，格式按下面规则选择：
 *
 *  - `format=bifc1` → **一定** BIFC1（旧语义：等整模型三角化完再分页）；
 *  - `format=bifc2`，或没写 `format` 但带了 `merge`/`normals` → BIFC2
 *    （新契约：`pending` 表示后台未完成，客户端从 `offset + chunks.length` 续拉）；
 *  - 什么都没带 → BIFC1（M1 客户端就是不带任何新参数）。
 *
 * 这个规则让"旧客户端无感"和"新客户端按文档 URL 使用"同时成立；响应头
 * `x-bio-ifc-geometry-format` 会明确写出实际格式。
 *
 * 非整数、负数、超上限都回 400，而不是静默钳制——静默钳制会让客户端以为
 * "还有更多"，翻页循环停不下来。
 */

import { IfcParseError } from '@building-in-one/bio-ifc'

import { encodeGeometryPage, encodeGeometryPageV2 } from './geometry.ts'
import { IfcApiError } from './service.ts'
import type { IfcViewerService } from './service.ts'

/** 一次 `/api/ifc/*` 请求（body 已解析；GET 为 undefined）。 */
export interface IfcApiRequest {
  readonly method: string
  readonly pathname: string
  readonly search: URLSearchParams
  readonly body: unknown
}

/** JSON 响应。 */
export interface IfcJsonResponse {
  readonly status: number
  readonly json: unknown
}

/** 二进制响应（目前只有 geometry）。 */
export interface IfcBinaryResponse {
  readonly status: number
  readonly binary: Uint8Array
  readonly headers: Readonly<Record<string, string>>
}

export type IfcApiResponse = IfcJsonResponse | IfcBinaryResponse

/** `POST /api/ifc/open` 请求体上限（base64 文本）；server 读 body 时用它。 */
export const IFC_OPEN_BODY_LIMIT_BYTES = 256 * 1024 * 1024

/** 构件分页默认/上限。 */
export const IFC_ELEMENTS_DEFAULT_LIMIT = 200
export const IFC_ELEMENTS_MAX_LIMIT = 1000

/** 几何 chunk 分页默认/上限。 */
export const IFC_GEOMETRY_DEFAULT_LIMIT = 64
export const IFC_GEOMETRY_MAX_LIMIT = 512

/**
 * 处理一个 `/api/ifc/*` 请求。
 *
 * 不抛异常：业务错误映射成 4xx（带可操作消息），未知错误 500。未装配插件由
 * 调用方（server）先判 503——这里拿到的 service 一定存在。
 */
export async function handleIfcApi(
  service: IfcViewerService,
  request: IfcApiRequest,
): Promise<IfcApiResponse> {
  try {
    const { method, pathname, search, body } = request

    if (pathname === '/api/ifc/open') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/ifc/open 只接受 POST。')
      }
      const input = readOpenInput(body)
      const result = input.kind === 'path'
        ? await service.openPath(input.path)
        : await service.openBytes(input.bytes, input.name)
      return ok(result)
    }

    if (pathname === '/api/ifc/summary') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/summary 只接受 GET。')
      }
      return ok(service.summary())
    }

    if (pathname === '/api/ifc/tree') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/tree 只接受 GET。')
      }
      return ok({ tree: service.tree() })
    }

    if (pathname === '/api/ifc/elements') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/elements 只接受 GET。')
      }
      const paging = readPaging(
        search,
        IFC_ELEMENTS_DEFAULT_LIMIT,
        IFC_ELEMENTS_MAX_LIMIT,
        'elements',
      )
      return ok(service.elements(paging.offset, paging.limit))
    }

    if (pathname === '/api/ifc/geometry') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/geometry 只接受 GET。')
      }
      const paging = readPaging(
        search,
        IFC_GEOMETRY_DEFAULT_LIMIT,
        IFC_GEOMETRY_MAX_LIMIT,
        'geometry',
      )
      const format = (search.get('format') ?? '').trim().toLowerCase()
      if (format !== '' && format !== 'bifc1' && format !== 'bifc2') {
        throw new IfcApiError(
          `geometry format 只能是 bifc1 / bifc2（实际 ${JSON.stringify(search.get('format'))}）。`,
          'ifc-query-invalid',
          400,
        )
      }
      const wantsV2 =
        format === 'bifc2' || (format === '' && (search.has('merge') || search.has('normals')))
      if (wantsV2) {
        const normals = readFlag(search, 'normals', 0)
        const merge = readFlag(search, 'merge', 1)
        const page = await service.geometryPageV2(paging.offset, paging.limit, {
          normals: normals === 1,
        })
        const encoded = encodeGeometryPageV2(page, { normals: normals === 1, merge: merge === 1 })
        return { status: 200, binary: encoded.body, headers: encoded.headers }
      }
      const page = await service.geometryPage(paging.offset, paging.limit)
      const encoded = encodeGeometryPage(page)
      return { status: 200, binary: encoded.body, headers: encoded.headers }
    }

    if (pathname === '/api/ifc/geometry/status') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/geometry/status 只接受 GET。')
      }
      return ok(await service.geometryStatus())
    }

    if (pathname === '/api/ifc/close') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/ifc/close 只接受 POST。')
      }
      return ok(service.close())
    }

    const elementMatch = /^\/api\/ifc\/element\/(.+)$/.exec(pathname)
    if (elementMatch !== null) {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/element/:id 只接受 GET。')
      }
      return ok({ element: service.element(decodeId(elementMatch[1])) })
    }

    const propertiesMatch = /^\/api\/ifc\/properties\/(.+)$/.exec(pathname)
    if (propertiesMatch !== null) {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/properties/:id 只接受 GET。')
      }
      const result = await service.properties(decodeId(propertiesMatch[1]))
      return ok({
        element: result.element,
        propertySets: result.propertySets,
        // M2：后台索引是否已就绪 + 本次请求耗时，客户端可据此显示"索引构建中"。
        elapsedMs: result.elapsedMs,
        indexReady: result.indexReady,
      })
    }

    return failure(404, 'ifc-route-not-found', `没有这个 IFC 路由：${pathname}`)
  } catch (error) {
    return failureFor(error)
  }
}

function ok(value: unknown): IfcJsonResponse {
  const record =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : { value }
  return { status: 200, json: { ok: true, ...record } }
}

function failure(status: number, code: string, message: string): IfcJsonResponse {
  return { status, json: { ok: false, error: { code, message } } }
}

/** 已知错误 → 状态码；未知错误不能伪装成 4xx（那是服务端 bug）。 */
function failureFor(error: unknown): IfcJsonResponse {
  if (error instanceof IfcApiError) {
    return failure(error.status, error.code, error.message)
  }
  if (error instanceof IfcParseError) {
    // 会话被关掉后继续读，语义是 409（冲突：状态已经变了）。
    const status = error.code === 'session-closed' ? 409 : 400
    return failure(status, error.code, error.message)
  }
  const message = error instanceof Error ? error.message : String(error)
  return failure(500, 'ifc-internal', `IFC 服务内部错误：${message}`)
}

/** open 输入是二选一，用联合类型让"路径"与"字节"不可能同时为 undefined。 */
type OpenInput =
  | { readonly kind: 'path'; readonly path: string; readonly name?: string }
  | { readonly kind: 'bytes'; readonly bytes: Uint8Array; readonly name?: string }

/**
 * 解析 open 请求体：`{ path }` 或 `{ bytesBase64, name? }`，二选一。
 *
 * 两个都给时明确拒绝，而不是偷偷选一个——那会让调用方以为自己的另一个字段
 * 生效了（尤其拖拽与路径输入共用同一个入口时）。
 */
function readOpenInput(body: unknown): OpenInput {
  if (body === undefined || body === null) {
    throw new IfcApiError(
      '打开 IFC 需要请求体：{"path":"…"} 或 {"bytesBase64":"…","name":"…"}。',
      'ifc-open-input-missing',
      400,
    )
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new IfcApiError('请求体必须是对象。', 'ifc-invalid-body', 400)
  }
  const record = body as Record<string, unknown>
  const path = typeof record['path'] === 'string' ? record['path'].trim() : ''
  const base64 = typeof record['bytesBase64'] === 'string' ? record['bytesBase64'].trim() : ''
  const nameRaw = record['name']
  if (nameRaw !== undefined && typeof nameRaw !== 'string') {
    throw new IfcApiError('name 必须是字符串。', 'ifc-invalid-body', 400)
  }
  const name = typeof nameRaw === 'string' && nameRaw.trim() !== '' ? nameRaw.trim() : undefined

  if (path !== '' && base64 !== '') {
    throw new IfcApiError(
      'path 与 bytesBase64 只能给一个：路径打开与字节打开是两种来源。',
      'ifc-open-input-ambiguous',
      400,
    )
  }
  if (path === '' && base64 === '') {
    throw new IfcApiError(
      '打开 IFC 需要 path 或 bytesBase64（两者都为空）。',
      'ifc-open-input-missing',
      400,
    )
  }
  if (path !== '') {
    return { kind: 'path', path, ...(name === undefined ? {} : { name }) }
  }
  const bytes = decodeBase64(base64)
  return { kind: 'bytes', bytes, ...(name === undefined ? {} : { name }) }
}

/**
 * 严格 base64 解码。
 *
 * `Buffer.from(text, 'base64')` 对坏字符是"尽量解"，会悄悄丢掉一截字节，
 * 最后报成难以定位的 `not-step-ifc`。这里先做字符集与长度校验，把
 * "请求体传坏了"与"文件内容坏了"分开报。
 */
function decodeBase64(text: string): Uint8Array {
  const normalized = text.replace(/\s+/g, '')
  if (normalized.length === 0 || normalized.length % 4 !== 0) {
    throw new IfcApiError(
      'bytesBase64 不是合法 base64：长度必须是 4 的倍数（允许多行/空白）。',
      'ifc-open-base64-invalid',
      400,
    )
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    throw new IfcApiError(
      'bytesBase64 不是合法 base64：包含非 base64 字符。',
      'ifc-open-base64-invalid',
      400,
    )
  }
  const buffer = Buffer.from(normalized, 'base64')
  if (buffer.byteLength === 0) {
    throw new IfcApiError('bytesBase64 解码后是空字节。', 'ifc-open-empty', 400)
  }
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}

interface Paging {
  readonly offset: number
  readonly limit: number
}

function readPaging(
  search: URLSearchParams,
  defaultLimit: number,
  maxLimit: number,
  scope: string,
): Paging {
  const offset = readInt(search.get('offset'), 0, 0, Number.MAX_SAFE_INTEGER, `${scope} offset`)
  const limit = readInt(search.get('limit'), defaultLimit, 1, maxLimit, `${scope} limit`)
  return { offset, limit }
}

/** 读 0/1 开关参数：缺省用 fallback，值只能是 0 或 1。 */
function readFlag(search: URLSearchParams, name: string, fallback: 0 | 1): 0 | 1 {
  const raw = search.get(name)
  if (raw === null || raw.trim() === '') return fallback
  if (raw === '0') return 0
  if (raw === '1') return 1
  throw new IfcApiError(
    `${name} 只能是 0 或 1，实际 ${JSON.stringify(raw)}。`,
    'ifc-query-invalid',
    400,
  )
}

function readInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number {
  if (raw === null || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new IfcApiError(
      `${label} 必须是 ${min}..${max} 的整数，实际 ${JSON.stringify(raw)}。`,
      'ifc-query-invalid',
      400,
    )
  }
  return value
}

/** 路径段里的 id：先 URL 解码；非法编码回 400 而不是 500。 */
function decodeId(segment: string | undefined): string {
  if (segment === undefined) {
    throw new IfcApiError('缺少构件 id。', 'ifc-element-id-invalid', 400)
  }
  let id: string
  try {
    id = decodeURIComponent(segment).trim()
  } catch {
    throw new IfcApiError('构件 id 的 URL 编码不合法。', 'ifc-element-id-invalid', 400)
  }
  if (id === '') {
    throw new IfcApiError('构件 id 不能为空。', 'ifc-element-id-invalid', 400)
  }
  return id
}
