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
 * ## 按楼层过滤（M2 大模型惰性拉取）
 *
 * `GET /api/ifc/geometry` 额外接受 `storey=<楼层 expressID>`（别名
 * `storeyId`）或 `storey=none`（无楼层构件）。过滤后 `offset/limit`、
 * `total` 与响应头 `x-bio-ifc-total` 都按**命中楼层的 chunk 序列**计算；
 * `pending` 仍表示整个后台几何流是否结束。响应头 `x-bio-ifc-storey` 与
 * BIFC2 的 `meta.storey` 回显过滤值。不传该参数时行为与旧协议完全一致。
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
 *
 * ## 多链接（M1）
 *
 * `GET /api/ifc/links` 列链接、`POST /api/ifc/links` 导入、`DELETE
 * /api/ifc/links/:id` 移除；所有读接口额外接受 `?link=<lnk-N>`。不传时按
 * "1 条就用它 / 0 条回退默认会话 / 多条 409 `ifc-link-ambiguous`"处理，保证
 * 旧客户端（单链接、不带参数）行为不变。选会话的规则集中在
 * `resolveIfcSession()`，各读接口只多一行 `await`。
 *
 * `/api/bim/project/*`（项目文档 save/open/probe）也走同一个入口（见
 * `project.ts`）：它们不碰 IFC 会话，只读写 JSON + stat；server 只需多认一个
 * 路径前缀。
 *
 * `POST /api/bim/clash`（M3 碰撞检查）同样在 `handleBimApi` 里分派：它选两条
 * 链接的会话、调 `clash.ts` 的纯计算，返回 `{clashes, stats}`。请求体可带
 * `transformA/transformB`（客户端把 M2 对齐变换传进来），不传按文件世界坐标。
 */

import { IfcParseError } from '@building-in-one/bio-ifc'

import {
  BIM_CLASH_ROUTE,
  CLASH_HARD_MAX_PAIRS,
  CLASH_HARD_MAX_RESULTS,
  CLASH_HARD_TIME_LIMIT_MS,
  computeClashes,
  normalizeClashTransform,
} from './clash.ts'
import type { ClashTransform } from './clash.ts'
import { encodeGeometryPage, encodeGeometryPageV2 } from './geometry.ts'
import { isIfcLinkDiscipline } from './links.ts'
import type { IfcLinkDiscipline, IfcLinkRecord, IfcLinkRegistry } from './links.ts'
import {
  BIM_PROJECT_ROUTE_PREFIX,
  handleBimProjectApi,
  resolveBimProjectPath,
} from './project.ts'
import {
  IfcApiError,
  IFC_PROPERTY_VALUES_DEFAULT_LIMIT,
  IFC_PROPERTY_VALUES_MAX_LIMIT,
} from './service.ts'
import type { IfcViewerService } from './service.ts'

/** 一次 `/api/ifc/*`（或 `/api/bim/project/*`）请求（body 已解析；GET 为 undefined）。 */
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

/**
 * 多 IFC 宿主上下文（M1）。
 *
 * `service` 是**默认单会话**，继续服务旧的 `/api/ifc/open`、`/api/ifc/close`
 * 与"注册表里一条链接都没有"时的读请求——旧客户端不带 `?link=` 也照常工作。
 * `links` 是懒打开的多链接注册表；`workspaceRoot` 是 `bim-project` 相对路径的
 * 解析基准（server 应传当前 default 工作区根）。
 */
export interface IfcApiHost {
  readonly service: IfcViewerService
  readonly links: IfcLinkRegistry
  readonly workspaceRoot?: string
  readonly allowedReadRoots?: readonly string[]
}

/** 兼容两种调用的内部视图：旧宿主只有 `service`。 */
interface ResolvedApiHost {
  readonly service: IfcViewerService
  readonly links: IfcLinkRegistry | undefined
  readonly workspaceRoot: string | undefined
  readonly allowedReadRoots: readonly string[] | undefined
}

/** `POST /api/ifc/open` 请求体上限（base64 文本）；server 读 body 时用它。 */
export const IFC_OPEN_BODY_LIMIT_BYTES = 256 * 1024 * 1024

/** 构件分页默认/上限。 */
export const IFC_ELEMENTS_DEFAULT_LIMIT = 200
export const IFC_ELEMENTS_MAX_LIMIT = 1000

/** 几何 chunk 分页默认/上限。 */
export const IFC_GEOMETRY_DEFAULT_LIMIT = 64
export const IFC_GEOMETRY_MAX_LIMIT = 512

/**
 * 处理一个 `/api/ifc/*`（以及 `/api/bim/project/*`）请求。
 *
 * 第一个参数有两种形态：
 *
 *  - {@link IfcApiHost}（推荐，`bio-plugin-bim` 客户端配的就是它）：启用多链接
 *    注册表、`?link=` 与 `bim-project` 路由；
 *  - 裸 {@link IfcViewerService}（M1 之前的宿主调用）：保持单会话旧行为，
 *    链接路由回 503 `ifc-links-unavailable`，读接口与 `/open` 完全不变。
 *
 * 不抛异常：业务错误映射成 4xx（带可操作消息），未知错误 500。未装配插件由
 * 调用方（server）先判 503——这里拿到的 service 一定存在。
 */
export async function handleIfcApi(
  viewer: IfcViewerService | IfcApiHost,
  request: IfcApiRequest,
): Promise<IfcApiResponse> {
  const host = resolveApiHost(viewer)
  try {
    const { method, pathname, search, body } = request

    // bim-project 是"项目文档"而不是 IFC 路由，但共用同一个纯函数入口：
    // server 只需要多认一个前缀，不必再装第二个 handler。
    if (isBimProjectRoute(pathname)) {
      return await handleBimProjectApi(
        {
          ...(host.workspaceRoot === undefined ? {} : { workspaceRoot: host.workspaceRoot }),
          ...(host.allowedReadRoots === undefined
            ? {}
            : { allowedReadRoots: host.allowedReadRoots }),
        },
        request,
      )
    }

    if (pathname === BIM_CLASH_ROUTE) {
      return await handleBimClashApi(host, request)
    }

    if (pathname === '/api/ifc/links') {
      return await handleLinksCollection(host, request)
    }
    const linkRemoval = /^\/api\/ifc\/links\/(.+)$/.exec(pathname)
    if (linkRemoval !== null) {
      return handleLinkRemoval(host, request, linkRemoval[1])
    }

    if (pathname === '/api/ifc/open') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/ifc/open 只接受 POST。')
      }
      // open/close 永远作用于**默认单会话**：它们是旧客户端（以及"先用路径
      // 打开、再决定要不要导入为链接"的工作流）的入口，不参与 ?link= 选择。
      const input = readOpenInput(body)
      const result = input.kind === 'path'
        ? await host.service.openPath(input.path)
        : await host.service.openBytes(input.bytes, input.name)
      return ok(result)
    }

    if (pathname === '/api/ifc/summary') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/summary 只接受 GET。')
      }
      return ok((await resolveIfcSession(host, search)).summary())
    }

    if (pathname === '/api/ifc/tree') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/tree 只接受 GET。')
      }
      return ok({ tree: (await resolveIfcSession(host, search)).tree() })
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
      const session = await resolveIfcSession(host, search)
      return ok(session.elements(paging.offset, paging.limit))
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
      const storey = readStoreyFilter(search)
      const session = await resolveIfcSession(host, search)
      if (wantsV2) {
        const normals = readFlag(search, 'normals', 0)
        const merge = readFlag(search, 'merge', 1)
        const page = await session.geometryPageV2(paging.offset, paging.limit, {
          normals: normals === 1,
          ...(storey === undefined ? {} : { storey }),
        })
        const encoded = encodeGeometryPageV2(page, {
          normals: normals === 1,
          merge: merge === 1,
          ...(storey === undefined ? {} : { storey }),
        })
        return { status: 200, binary: encoded.body, headers: encoded.headers }
      }
      const page = await session.geometryPage(
        paging.offset,
        paging.limit,
        storey === undefined ? {} : { storey },
      )
      const encoded = encodeGeometryPage(page, storey === undefined ? {} : { storey })
      return { status: 200, binary: encoded.body, headers: encoded.headers }
    }

    if (pathname === '/api/ifc/geometry/status') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/geometry/status 只接受 GET。')
      }
      return ok(await (await resolveIfcSession(host, search)).geometryStatus())
    }

    if (pathname === '/api/ifc/close') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/ifc/close 只接受 POST。')
      }
      return ok(host.service.close())
    }

    const elementMatch = /^\/api\/ifc\/element\/(.+)$/.exec(pathname)
    if (elementMatch !== null) {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/element/:id 只接受 GET。')
      }
      const session = await resolveIfcSession(host, search)
      return ok({ element: session.element(decodeId(elementMatch[1])) })
    }

    const propertiesMatch = /^\/api\/ifc\/properties\/(.+)$/.exec(pathname)
    if (propertiesMatch !== null) {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/properties/:id 只接受 GET。')
      }
      const session = await resolveIfcSession(host, search)
      const result = await session.properties(decodeId(propertiesMatch[1]))
      return ok({
        element: result.element,
        propertySets: result.propertySets,
        // M2：后台索引是否已就绪 + 本次请求耗时，客户端可据此显示"索引构建中"。
        elapsedMs: result.elapsedMs,
        indexReady: result.indexReady,
      })
    }

    if (pathname === '/api/ifc/property-catalog') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/property-catalog 只接受 GET。')
      }
      const session = await resolveIfcSession(host, search)
      return ok(await session.propertyCatalog())
    }

    if (pathname === '/api/ifc/property-values') {
      if (method !== 'GET') {
        return failure(405, 'method-not-allowed', '/api/ifc/property-values 只接受 GET。')
      }
      const paging = readPaging(
        search,
        IFC_PROPERTY_VALUES_DEFAULT_LIMIT,
        IFC_PROPERTY_VALUES_MAX_LIMIT,
        'property values',
      )
      const propertySet = search.get('propertySet') ?? ''
      const propertyName = search.get('propertyName') ?? ''
      if (propertySet.trim() === '' || propertyName.trim() === '') {
        throw new IfcApiError(
          'property-values 需要非空查询参数 propertySet 与 propertyName。',
          'ifc-query-invalid',
          400,
        )
      }
      const session = await resolveIfcSession(host, search)
      return ok(
        await session.propertyValues({
          propertySet,
          propertyName,
          offset: paging.offset,
          limit: paging.limit,
        }),
      )
    }

    return failure(404, 'ifc-route-not-found', `没有这个 IFC 路由：${pathname}`)
  } catch (error) {
    return failureFor(error)
  }
}

/**
 * 多 IFC 宿主入口（M1 起推荐）。
 *
 * 类型上要求完整的 {@link IfcApiHost}（`service` + `links`），避免 server 忘了
 * 传注册表却以为 `/api/ifc/links` 已生效。行为与 `handleIfcApi(host, …)` 完全
 * 相同；保留单独名字是为了让接线处一眼看出"这是多链接宿主"。
 */
export function handleBimApi(
  host: IfcApiHost,
  request: IfcApiRequest,
): Promise<IfcApiResponse> {
  return handleIfcApi(host, request)
}

function resolveApiHost(viewer: IfcViewerService | IfcApiHost): ResolvedApiHost {
  if ('service' in viewer) {
    return {
      service: viewer.service,
      links: viewer.links,
      workspaceRoot: viewer.workspaceRoot,
      allowedReadRoots: viewer.allowedReadRoots,
    }
  }
  return {
    service: viewer,
    links: undefined,
    workspaceRoot: undefined,
    allowedReadRoots: undefined,
  }
}

function isBimProjectRoute(pathname: string): boolean {
  return (
    pathname === BIM_PROJECT_ROUTE_PREFIX ||
    pathname.startsWith(`${BIM_PROJECT_ROUTE_PREFIX}/`)
  )
}

/**
 * 选"这次读哪个会话"（M1 的核心兼容规则）：
 *
 *  - 带 `?link=<id>`：用注册表里的那条；找不到 404 `ifc-link-not-found`；
 *  - 不带 `?link=` 且注册表恰好 1 条：用它（单链接项目旧调用照常工作）；
 *  - 不带且 0 条：回到默认单会话（旧 `/api/ifc/open` 打开的那个），没有会话
 *    时还是原来的 `no-session` 409；
 *  - 不带且多条：409 `ifc-link-ambiguous`，消息里列出可选的 id 与名称。
 */
async function resolveIfcSession(
  host: ResolvedApiHost,
  search: URLSearchParams,
): Promise<IfcViewerService> {
  const raw = search.get('link')
  if (raw !== null) {
    if (host.links === undefined) {
      throw new IfcApiError(
        '当前宿主没有装配多链接注册表（ctx.ifcLinks），?link= 不可用；' +
          '请改用 handleBimApi 并把 { service, links } 传给路由。',
        'ifc-links-unavailable',
        503,
      )
    }
    const id = raw.trim()
    if (id === '') {
      throw new IfcApiError(
        'link 参数不能为空；请传链接 id（如 lnk-1），或去掉该参数使用单链接。',
        'ifc-query-invalid',
        400,
      )
    }
    return host.links.session(id)
  }

  if (host.links === undefined) return host.service
  const records = host.links.list()
  if (records.length === 0) return host.service
  if (records.length === 1) {
    const only = records[0]
    if (only !== undefined) return host.links.session(only.id)
  }
  const available = records.map((record) => `${record.id}（${record.displayName}）`).join('、')
  throw new IfcApiError(
    `当前有 ${records.length} 个 IFC 链接，未指定 ?link=，无法确定读哪一个；` +
      `可选：${available}。请指定其中一条后重试。`,
    'ifc-link-ambiguous',
    409,
  )
}

/** `GET /api/ifc/links`（列表）与 `POST /api/ifc/links`（导入）。 */
async function handleLinksCollection(
  host: ResolvedApiHost,
  request: IfcApiRequest,
): Promise<IfcJsonResponse> {
  const links = requireLinkRegistry(host)
  if (request.method === 'GET') return ok({ links: links.list() })
  if (request.method === 'POST') {
    const input = readLinkAddInput(request.body)
    // 相对路径必须按 host.workspaceRoot（与 probeLinks 同口径）解析，不依赖 process.cwd()（ADR-0083 P2-5）。
    const resolvedLinkPath = resolveBimProjectPath(input.path, host.workspaceRoot)
    const link = await links.add(
      resolvedLinkPath,
      {
        ...(input.discipline === undefined ? {} : { discipline: input.discipline }),
        ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
        ...(input.reuseExisting ? { reuseExisting: true } : {}),
      },
    )
    return ok({ link })
  }
  return failure(
    405,
    'method-not-allowed',
    '/api/ifc/links 只接受 GET（列表）或 POST（导入）。',
  )
}

/** `DELETE /api/ifc/links/:id`。 */
function handleLinkRemoval(
  host: ResolvedApiHost,
  request: IfcApiRequest,
  segment: string | undefined,
): IfcJsonResponse {
  if (request.method !== 'DELETE') {
    return failure(405, 'method-not-allowed', '/api/ifc/links/:id 只接受 DELETE。')
  }
  const id = decodeLinkId(segment)
  requireLinkRegistry(host).remove(id)
  return ok({ removed: true })
}

function requireLinkRegistry(host: ResolvedApiHost): IfcLinkRegistry {
  if (host.links === undefined) {
    throw new IfcApiError(
      '当前宿主没有装配多链接注册表（ctx.ifcLinks），/api/ifc/links 不可用；' +
        '请改用 handleBimApi 并把 { service, links } 传给路由。',
      'ifc-links-unavailable',
      503,
    )
  }
  return host.links
}

/**
 * `POST /api/bim/clash`：选两条链接的会话，调宿主碰撞引擎。
 *
 * 请求：`{ linkA, linkB, clearance?, maxResults?, maxPairs?, timeLimitMs?,
 * transformA?, transformB? }`；响应：`{ ok, clashes, stats }`。
 * 错误码：`ifc-link-not-found`（404）、`bim-clash-invalid`（400）、
 * `bim-clash-budget`（400，预算超过宿主硬上限）。
 */
async function handleBimClashApi(
  host: ResolvedApiHost,
  request: IfcApiRequest,
): Promise<IfcJsonResponse> {
  if (request.method !== 'POST') {
    return failure(405, 'method-not-allowed', '/api/bim/clash 只接受 POST。')
  }
  const links = requireLinkRegistry(host)
  const input = readClashInput(request.body)
  const recordA = requireClashLink(links, input.linkA)
  const recordB = requireClashLink(links, input.linkB)
  // 串行取会话：注册表默认最多 3 个活跃会话，同时打开两条是安全水位
  // （maxActiveSessions=1 的极端配置下第二条会挤掉第一条，碰撞会因会话被回收
  // 而失败——那条限制写在 links.ts，不在本路由里偷偷提高上限）。
  const serviceA = await links.session(recordA.id)
  const serviceB = await links.session(recordB.id)
  const report = await computeClashes({
    linkA: {
      id: recordA.id,
      service: serviceA,
      ...(input.transformA === undefined ? {} : { transform: input.transformA }),
    },
    linkB: {
      id: recordB.id,
      service: serviceB,
      ...(input.transformB === undefined ? {} : { transform: input.transformB }),
    },
    clearance: input.clearance,
    ...(input.maxPairs === undefined ? {} : { maxPairs: input.maxPairs }),
    ...(input.maxResults === undefined ? {} : { maxResults: input.maxResults }),
    ...(input.timeLimitMs === undefined ? {} : { timeLimitMs: input.timeLimitMs }),
  })
  return ok({ clashes: report.clashes, stats: report.stats })
}

/** 按 id 取链接记录；不存在时列出可用链接（与注册表的 404 文案同口径）。 */
function requireClashLink(links: IfcLinkRegistry, id: string): IfcLinkRecord {
  const record = links.get(id)
  if (record !== undefined) return record
  const available = links
    .list()
    .map((item) => `${item.id}（${item.displayName}）`)
    .join('、')
  throw new IfcApiError(
    `碰撞检查找不到 IFC 链接「${id}」；当前已导入的链接：${available === '' ? '（无）' : available}。`,
    'ifc-link-not-found',
    404,
  )
}

/** `POST /api/bim/clash` 的请求体（内部形状；校验后所有字段都已就绪）。 */
interface ClashInput {
  readonly linkA: string
  readonly linkB: string
  readonly clearance: number
  readonly maxPairs?: number
  readonly maxResults?: number
  readonly timeLimitMs?: number
  readonly transformA?: ClashTransform
  readonly transformB?: ClashTransform
}

function readClashInput(body: unknown): ClashInput {
  if (body === undefined || body === null) {
    throw new IfcApiError(
      '碰撞检查需要请求体：{"linkA":"lnk-1","linkB":"lnk-2","clearance":0}（clearance 单位米，可省略）。',
      'bim-clash-invalid',
      400,
    )
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new IfcApiError('碰撞检查的请求体必须是 JSON 对象。', 'bim-clash-invalid', 400)
  }
  const record = body as Record<string, unknown>
  const linkA = readClashLinkId(record['linkA'], 'linkA')
  const linkB = readClashLinkId(record['linkB'], 'linkB')
  if (linkA === linkB) {
    throw new IfcApiError(
      '碰撞检查需要两个**不同**的链接（linkA 与 linkB 相同）。',
      'bim-clash-invalid',
      400,
    )
  }
  const clearanceRaw = record['clearance']
  let clearance = 0
  if (clearanceRaw !== undefined && clearanceRaw !== null) {
    if (
      typeof clearanceRaw !== 'number' ||
      !Number.isFinite(clearanceRaw) ||
      clearanceRaw < 0
    ) {
      throw new IfcApiError(
        `clearance 必须是 ≥0 的有限数（米），实际 ${JSON.stringify(clearanceRaw)}。`,
        'bim-clash-invalid',
        400,
      )
    }
    clearance = clearanceRaw
  }
  const transformA = readClashTransform(record['transformA'], 'transformA')
  const transformB = readClashTransform(record['transformB'], 'transformB')
  const maxPairs = readClashBudget(record['maxPairs'], 'maxPairs', CLASH_HARD_MAX_PAIRS)
  const maxResults = readClashBudget(record['maxResults'], 'maxResults', CLASH_HARD_MAX_RESULTS)
  const timeLimitMs = readClashBudget(
    record['timeLimitMs'],
    'timeLimitMs',
    CLASH_HARD_TIME_LIMIT_MS,
  )
  return {
    linkA,
    linkB,
    clearance,
    ...(maxPairs === undefined ? {} : { maxPairs }),
    ...(maxResults === undefined ? {} : { maxResults }),
    ...(timeLimitMs === undefined ? {} : { timeLimitMs }),
    ...(transformA === undefined ? {} : { transformA }),
    ...(transformB === undefined ? {} : { transformB }),
  }
}

function readClashLinkId(raw: unknown, field: string): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') {
    throw new IfcApiError(
      `碰撞检查需要非空字符串 ${field}（链接 id，如 lnk-1）。`,
      'bim-clash-invalid',
      400,
    )
  }
  return text
}

/** 预算字段：非整数/≤0 是参数错误；超过硬上限是独立的 `bim-clash-budget`。 */
function readClashBudget(
  raw: unknown,
  field: string,
  hardMax: number,
): number | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new IfcApiError(
      `${field} 必须是 ≥1 的整数，实际 ${JSON.stringify(raw)}。`,
      'bim-clash-invalid',
      400,
    )
  }
  if (raw > hardMax) {
    throw new IfcApiError(
      `${field} 超过宿主硬上限 ${hardMax}（实际 ${raw}）；请调小后重试。`,
      'bim-clash-budget',
      400,
    )
  }
  return raw
}

function readClashTransform(raw: unknown, field: string): ClashTransform | undefined {
  if (raw === undefined || raw === null) return undefined
  const normalized = normalizeClashTransform(raw)
  if (!normalized.ok) {
    throw new IfcApiError(
      `碰撞检查请求的 ${field} 不合法：${normalized.message}`,
      'bim-clash-invalid',
      400,
    )
  }
  return normalized.transform
}

/**
 * `POST /api/ifc/links` 的 body：`{path, discipline?, displayName?, reuseExisting?}`。
 *
 * `reuseExisting: true`（上传来源用）：同路径已存在时直接返回已有记录，
 * 不按显示名/专业判冲突。
 */
function readLinkAddInput(body: unknown): {
  readonly path: string
  readonly discipline: IfcLinkDiscipline | undefined
  readonly displayName: string | undefined
  readonly reuseExisting: boolean
} {
  if (body === undefined || body === null) {
    throw new IfcApiError(
      '导入 IFC 链接需要请求体：{"path":"…","discipline":"arch","displayName":"建筑"}（后两项可选）。',
      'ifc-invalid-body',
      400,
    )
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new IfcApiError('请求体必须是对象。', 'ifc-invalid-body', 400)
  }
  const record = body as Record<string, unknown>
  const path = typeof record['path'] === 'string' ? record['path'].trim() : ''
  if (path === '') {
    throw new IfcApiError(
      '导入 IFC 链接需要非空字符串 path。',
      'ifc-invalid-body',
      400,
    )
  }
  const disciplineRaw = record['discipline']
  let discipline: IfcLinkDiscipline | undefined
  if (disciplineRaw !== undefined) {
    if (!isIfcLinkDiscipline(disciplineRaw)) {
      throw new IfcApiError(
        'discipline 必须是 arch / struct / mep / site / other（省略时按 other）。',
        'ifc-invalid-body',
        400,
      )
    }
    discipline = disciplineRaw
  }
  const displayNameRaw = record['displayName']
  if (displayNameRaw !== undefined && typeof displayNameRaw !== 'string') {
    throw new IfcApiError('displayName 必须是字符串（省略时取文件名）。', 'ifc-invalid-body', 400)
  }
  const displayName =
    typeof displayNameRaw === 'string' && displayNameRaw.trim() !== ''
      ? displayNameRaw.trim()
      : undefined
  const reuseExisting = record['reuseExisting'] === true
  return { path, discipline, displayName, reuseExisting }
}

/** 链接 id 的路径段：先 URL 解码；非法编码回 400 而不是 500。 */
function decodeLinkId(segment: string | undefined): string {
  if (segment === undefined) {
    throw new IfcApiError('缺少链接 id。', 'ifc-query-invalid', 400)
  }
  let id: string
  try {
    id = decodeURIComponent(segment).trim()
  } catch {
    throw new IfcApiError('链接 id 的 URL 编码不合法。', 'ifc-query-invalid', 400)
  }
  if (id === '') {
    throw new IfcApiError('链接 id 不能为空。', 'ifc-query-invalid', 400)
  }
  return id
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

/**
 * 读按楼层过滤参数（M2 惰性拉取）。
 *
 * - 省略：不做过滤（兼容所有旧请求）；
 * - `storey=<id>`（或别名 `storeyId=<id>`）：精确匹配 `IfcElement.storeyId`；
 * - `storey=none`：只返回没有楼层归属的构件；
 * - 两个别名同时出现且值不同 → 400，避免"到底按哪个过滤"的歧义。
 *
 * 返回空字符串表示 `none`；不把空字符串当作"省略"，因为省略与"无楼层"
 * 是两种不同的查询。
 */
function readStoreyFilter(search: URLSearchParams): string | undefined {
  const hasStorey = search.has('storey')
  const hasStoreyId = search.has('storeyId')
  if (!hasStorey && !hasStoreyId) return undefined
  const rawStorey = hasStorey ? (search.get('storey') ?? '') : undefined
  const rawStoreyId = hasStoreyId ? (search.get('storeyId') ?? '') : undefined
  if (rawStorey !== undefined && rawStoreyId !== undefined && rawStorey.trim() !== rawStoreyId.trim()) {
    throw new IfcApiError(
      `storey 与 storeyId 不能同时给出不同的值（${JSON.stringify(rawStorey)} / ${JSON.stringify(rawStoreyId)}）。`,
      'ifc-query-invalid',
      400,
    )
  }
  const raw = rawStorey ?? rawStoreyId ?? ''
  const value = raw.trim()
  if (value === '') {
    throw new IfcApiError(
      'storey 不能为空：用 storey=<楼层 expressID> 或 storey=none（无楼层构件）。',
      'ifc-query-invalid',
      400,
    )
  }
  return value.toLowerCase() === 'none' ? '' : value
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
