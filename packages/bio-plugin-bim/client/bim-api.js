/**
 * `/api/ifc/*` 与 `/api/bim/project/*` 的**浏览器侧客户端**。
 *
 * 只做三件事：拼 URL（含多链接的 `?link=`）、解析 JSON 错误、把几何
 * ArrayBuffer 交给解码器。不 import three，也不认识面板；store 用注入的
 * client 就能在 Node 里单测（见 `client/*.test.js`）。
 *
 * ## 多链接（M1）
 *
 * 宿主把所有读接口扩展成接受 `?link=<id>`：不传时"1 条链接就用它 / 多条
 * 回 409 `ifc-link-ambiguous`"。客户端**总是**按链接取：每个链接一个
 * `createIfcClient({ link })`，URL 自带 `?link=`，所以不会踩到 409，也不会
 * 出现"两个链接读同一个会话"的串台。
 *
 * 链接管理走 `/api/ifc/links`（GET 列表 / POST 导入 / DELETE 移除）；项目
 * 文档走 `/api/bim/project/{save,open,probe}`。项目文档只存链接与视图状态，
 * 绝不经过 IFC 几何接口。
 */

import { decodeGeometryPage } from './geometry-codec.js'

/** IFC HTTP 端点（与 `bio-plugin-ifc/src/http.ts` 的路由一一对应）。 */
export const IFC_ENDPOINTS = Object.freeze({
  links: '/api/ifc/links',
  link: (id) => `/api/ifc/links/${encodeURIComponent(id)}`,
  tree: '/api/ifc/tree',
  properties: (id) => `/api/ifc/properties/${encodeURIComponent(id)}`,
  propertyCatalog: '/api/ifc/property-catalog',
  propertyValues: '/api/ifc/property-values',
  geometry: '/api/ifc/geometry',
  geometryStatus: '/api/ifc/geometry/status',
})

/** 项目文档端点（与 `bio-plugin-ifc/src/project.ts` 的路由一一对应）。 */
export const BIM_PROJECT_ENDPOINTS = Object.freeze({
  save: '/api/bim/project/save',
  open: '/api/bim/project/open',
  probe: '/api/bim/project/probe',
})

/** 碰撞检查端点（M3；与 `bio-plugin-ifc/src/http.ts` 的 `BIM_CLASH_ROUTE` 一致）。 */
export const BIM_CLASH_ENDPOINTS = Object.freeze({
  clash: '/api/bim/clash',
})

/** 服务端返回的业务错误（保留 code/status，UI 不解析 message 判断类型）。 */
export class BimApiError extends Error {
  constructor(message, code = 'bim-api-error', status = 0) {
    super(message)
    this.name = 'BimApiError'
    this.code = code
    this.status = status
  }
}

/**
 * 拼查询串：`?a=1&b=2`；空参数返回空串。
 *
 * 用 `URLSearchParams` 而不是手拼，保证链接 id/路径里的特殊字符被转义；
 * 参数顺序固定（调用方给数组），验收脚本/测试可以按字符串断言。
 */
function queryString(params) {
  const search = new URLSearchParams()
  for (const [key, value] of params) {
    if (value === undefined || value === null || value === '') continue
    search.set(key, String(value))
  }
  const text = search.toString()
  return text === '' ? '' : `?${text}`
}

/**
 * 共享的 JSON 请求器：注入 `fetchImpl` 以便 Node 单测。
 *
 * 失败统一抛 {@link BimApiError}：网络错误 `network-error`、非 JSON
 * `invalid-json`、业务错误带服务端 `code`。调用方只按 code 分支。
 */
function createJsonRequester(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis)
  if (typeof fetchImpl !== 'function') {
    throw new Error('bio-plugin-bim: 当前环境没有 fetch，无法访问 /api/ifc 与 /api/bim/project。')
  }

  async function fetchOrThrow(url, init) {
    try {
      return await fetchImpl(url, init)
    } catch (error) {
      throw new BimApiError(
        `无法连接本地服务：${error instanceof Error ? error.message : String(error)}`,
        'network-error',
        0,
      )
    }
  }

  /** 解析响应：成功返回 body，失败抛带 code/status 的 BimApiError。 */
  async function readJson(response) {
    const text = await response.text()
    let body
    try {
      body = text === '' ? null : JSON.parse(text)
    } catch {
      throw new BimApiError(
        `服务端返回的不是 JSON（HTTP ${response.status}）：${text.slice(0, 160)}`,
        'invalid-json',
        response.status,
      )
    }
    if (response.status < 200 || response.status >= 300 || body?.ok !== true) {
      const error = body?.error
      throw new BimApiError(
        typeof error?.message === 'string' && error.message !== ''
          ? error.message
          : `请求失败（HTTP ${response.status}）`,
        typeof error?.code === 'string' ? error.code : 'http-error',
        response.status,
      )
    }
    return body
  }

  async function requestJson(url, init) {
    const response = await fetchOrThrow(url, init)
    return readJson(response)
  }

  function postJson(url, payload) {
    return requestJson(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    })
  }

  function deleteJson(url) {
    return requestJson(url, { method: 'DELETE' })
  }

  return { fetchOrThrow, readJson, requestJson, postJson, deleteJson }
}

/**
 * 创建 IFC 客户端。
 *
 * `fetchImpl` 可注入：测试用一个返回固定 JSON/ArrayBuffer 的假 fetch，
 * 不必起 HTTP 服务；浏览器缺省用全局 fetch。`link` 是链接 id（`lnk-N`）；
 * 指定后所有**读接口**都带 `?link=`，几何 URL 也一样。
 */
export function createIfcClient(options = {}) {
  const link = typeof options.link === 'string' && options.link !== '' ? options.link : null
  const requester = createJsonRequester(options)
  const linkParam = link === null ? [] : [['link', link]]

  const withLink = (url) => `${url}${queryString(linkParam)}`

  async function geometry(offset = 0, limit = 512, geometryOptions = {}) {
    const merge = geometryOptions.merge !== false
    const normals = geometryOptions.normals === true
    const storey =
      typeof geometryOptions.storey === 'string' && geometryOptions.storey !== ''
        ? geometryOptions.storey
        : null
    const url = `${IFC_ENDPOINTS.geometry}${queryString([
      ['offset', offset],
      ['limit', limit],
      ['merge', merge ? 1 : ''],
      ['normals', normals ? '' : 0],
      ...(storey === null ? [] : [['storey', storey]]),
      ...linkParam,
    ])}`
    const response = await requester.fetchOrThrow(url)
    if (response.ok === false) {
      // 错误响应仍然是 JSON：用同一份响应解析 code/message，不再发第二次请求。
      return requester.readJson(response)
    }
    const arrayBuffer = await response.arrayBuffer()
    const decoded = decodeGeometryPage(arrayBuffer)
    return { ...decoded, headers: response.headers }
  }

  return {
    /** 当前绑定的链接 id；未绑定为 null。 */
    link,
    /** 同参数但绑定另一个链接（项目文档加载时按链接创建）。 */
    withLink(nextLink) {
      return createIfcClient({ ...options, link: nextLink })
    },
    /** 链接列表（项目打开时按路径复用已有记录）。 */
    listLinks() {
      return requester.requestJson(IFC_ENDPOINTS.links)
    },
    /** 导入链接：同路径去重由宿主保证。 */
    addLink(path, meta = {}) {
      return requester.postJson(IFC_ENDPOINTS.links, {
        path,
        ...(meta.discipline === undefined ? {} : { discipline: meta.discipline }),
        ...(meta.displayName === undefined ? {} : { displayName: meta.displayName }),
      })
    },
    /**
     * 用统一文件 IO 的上传来源导入链接（Web 端没有本机路径可选）。
     *
     * 宿主在 IO 边界把字节落到数据目录再转成路径，插件仍按真实路径导入；
     * 同内容重复上传因内容寻址落到同一路径，去重语义与路径导入一致。
     */
    addLinkSource(source, meta = {}) {
      return requester.postJson(IFC_ENDPOINTS.links, {
        source,
        // 上传来源没有"先按路径查列表"的机会：宿主落的路径是内容寻址的，
        // 重复上传同内容应复用已有记录，而不是因默认显示名/专业不同回 409。
        reuseExisting: true,
        ...(meta.discipline === undefined ? {} : { discipline: meta.discipline }),
        ...(meta.displayName === undefined ? {} : { displayName: meta.displayName }),
      })
    },
    /** 移除链接：宿主同时关闭该链接的 IFC 会话。 */
    removeLink(id) {
      return requester.deleteJson(IFC_ENDPOINTS.link(id))
    },
    tree() {
      return requester.requestJson(withLink(IFC_ENDPOINTS.tree))
    },
    /** 几何流进度（只读；不会触发三角化）。 */
    geometryStatus() {
      return requester.requestJson(withLink(IFC_ENDPOINTS.geometryStatus))
    },
    properties(id) {
      return requester.requestJson(withLink(IFC_ENDPOINTS.properties(id)))
    },
    /**
     * 属性目录：全模型不同的 `(属性集, 属性名)` 及覆盖构件数。
     *
     * 按属性着色的选择器用它填充选项；不返回逐构件属性集。
     */
    propertyCatalog() {
      return requester.requestJson(withLink(IFC_ENDPOINTS.propertyCatalog))
    },
    /**
     * 一页属性值：每个构件在该 `(属性集, 属性名)` 下的原始值列表。
     *
     * `offset`/`limit` 是页面边界（服务端 limit 上限 1000）；缺失属性也有条目
     * （`values: []`），调用方无需猜。
     */
    propertyValues(options = {}) {
      const propertySet = typeof options.propertySet === 'string' ? options.propertySet : ''
      const propertyName = typeof options.propertyName === 'string' ? options.propertyName : ''
      const offset = Number.isFinite(options.offset) ? options.offset : 0
      const limit = Number.isFinite(options.limit) ? options.limit : 500
      return requester.requestJson(
        `${IFC_ENDPOINTS.propertyValues}${queryString([
          ['propertySet', propertySet],
          ['propertyName', propertyName],
          ['offset', offset],
          ['limit', limit],
          ...linkParam,
        ])}`,
      )
    },
    geometry,
  }
}

/**
 * 项目文档客户端（保存 / 打开 / 探测）。
 *
 * 与 IFC 客户端分开：项目文档路由不碰 IFC 会话，失败时返回
 * `bim-project-*` 错误码；项目 store 用同一套错误展示（toast + 对话框内联）。
 */
export function createBimProjectClient(options = {}) {
  const requester = createJsonRequester(options)
  return {
    saveProject(path, doc) {
      return requester.postJson(BIM_PROJECT_ENDPOINTS.save, { path, doc })
    },
    openProject(path) {
      return requester.postJson(BIM_PROJECT_ENDPOINTS.open, { path })
    },
    /** 打开上传的项目文档：宿主解析 `{source}`，响应不带磁盘路径。 */
    openProjectSource(source) {
      return requester.postJson(BIM_PROJECT_ENDPOINTS.open, { source })
    },
    probeLinks(links) {
      return requester.postJson(BIM_PROJECT_ENDPOINTS.probe, { links })
    },
  }
}

/**
 * 碰撞检查客户端（M3）。
 *
 * 请求体由项目 store 组装（含两条链接当前的 M2 对齐变换）；这里只负责把
 * `POST /api/bim/clash` 的 JSON 送出去。服务端错误（`ifc-link-not-found` /
 * `bim-clash-invalid` / `bim-clash-budget`）统一抛 {@link BimApiError}，UI 按
 * code 提示而不是解析 message。
 */
export function createBimClashClient(options = {}) {
  const requester = createJsonRequester(options)
  return {
    /** @param {{linkA:string,linkB:string,clearance?:number,transformA?:object,
     *   transformB?:object,maxResults?:number,maxPairs?:number}} request */
    run(request = {}) {
      return requester.postJson(BIM_CLASH_ENDPOINTS.clash, request)
    },
  }
}
