/**
 * `/api/ifc/*` 的**浏览器侧客户端**。
 *
 * 只做三件事：拼 URL、解析 JSON 错误、把几何 ArrayBuffer 交给解码器。
 * 不 import three，也不认识面板；store 用注入的 client 就能在 Node 里单测
 * （见 `client/bim-store.test.js`）。
 */

import { decodeGeometryPage } from './geometry-codec.js'

/** IFC HTTP 端点（与 `bio-plugin-ifc/src/http.ts` 的路由一一对应）。 */
export const IFC_ENDPOINTS = Object.freeze({
  open: '/api/ifc/open',
  summary: '/api/ifc/summary',
  tree: '/api/ifc/tree',
  elements: '/api/ifc/elements',
  element: (id) => `/api/ifc/element/${encodeURIComponent(id)}`,
  properties: (id) => `/api/ifc/properties/${encodeURIComponent(id)}`,
  geometry: '/api/ifc/geometry',
  close: '/api/ifc/close',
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
 * 创建 IFC 客户端。
 *
 * `fetchImpl` 可注入：测试用一个返回固定 JSON/ArrayBuffer 的假 fetch，
 * 不必起 HTTP 服务；浏览器缺省用全局 fetch。
 */
export function createIfcClient(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis)
  if (typeof fetchImpl !== 'function') {
    throw new Error('bio-plugin-bim: 当前环境没有 fetch，无法访问 /api/ifc。')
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
          : `IFC 请求失败（HTTP ${response.status}）`,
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

  return {
    /** 按路径打开。 */
    openPath(path) {
      return postJson(IFC_ENDPOINTS.open, { path })
    },
    /** 按 base64 字节打开（浏览器拖拽）。 */
    openBase64(bytesBase64, name) {
      const payload = name === undefined || name === '' ? { bytesBase64 } : { bytesBase64, name }
      return postJson(IFC_ENDPOINTS.open, payload)
    },
    summary() {
      return requestJson(IFC_ENDPOINTS.summary)
    },
    tree() {
      return requestJson(IFC_ENDPOINTS.tree)
    },
    elements(offset = 0, limit = 200) {
      return requestJson(`${IFC_ENDPOINTS.elements}?offset=${offset}&limit=${limit}`)
    },
    element(id) {
      return requestJson(IFC_ENDPOINTS.element(id))
    },
    properties(id) {
      return requestJson(IFC_ENDPOINTS.properties(id))
    },
    /**
     * 几何分页。
     *
     * ## M2-A v2 参数
     *
     * 默认带 `merge=1&normals=0`：新服务端返回 BIFC2（整页合并、不带法线），
     * 旧服务端不认识这两个参数会忽略它们并返回 BIFC1——客户端按魔数自动
     * 分流（见 `geometry-codec.js`），所以可以先发版客户端、后升级服务端。
     *
     * 返回值里的 `meta` 来自服务端 JSON 前缀（与响应头同值，但以 body 为准：
     * 响应头只是为了日志/代理可读，不参与客户端判断）。
     *
     * @param {number} offset chunk 偏移
     * @param {number} limit 页大小（服务端 v2 上限 512）
     * @param {{ merge?: boolean, normals?: boolean }} [options]
     */
    async geometry(offset = 0, limit = 512, options = {}) {
      const merge = options.merge !== false
      const normals = options.normals === true
      const query = `offset=${offset}&limit=${limit}` +
        (merge ? '&merge=1' : '') +
        (normals ? '' : '&normals=0')
      const url = `${IFC_ENDPOINTS.geometry}?${query}`
      const response = await fetchOrThrow(url)
      if (response.ok === false) {
        // 错误响应仍然是 JSON：用同一份响应解析 code/message，不再发第二次请求。
        return readJson(response)
      }
      const arrayBuffer = await response.arrayBuffer()
      const decoded = decodeGeometryPage(arrayBuffer)
      return { ...decoded, headers: response.headers }
    },
    close() {
      return postJson(IFC_ENDPOINTS.close, {})
    },
  }
}
