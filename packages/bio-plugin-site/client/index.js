/**
 * `@building-in-one/bio-plugin-site` 的客户端模块（ADR-0065 **M0**）。
 *
 * M0 只做**契约与持久化**，刻意不做 Ribbon / 面板 / 视口交互（M1 再做）。
 * 客户端模块现在只承担一件事：把文档级 `SiteContext` 以只读服务
 * （`site.context.v1`）发布到宿主 facade 上，供日照（ADR-0064）与指标
 * （ADR-0067）消费。
 *
 * ## 服务契约
 *
 * ```js
 * api.services.provide('site.context.v1', {
 *   get(): SiteContext | null,
 *   subscribe(listener: (context: SiteContext | null) => void): () => void,
 * })
 * ```
 *
 * - `get()`：最近一次读到/写入的快照；还没有则为 `null`（不是空对象，避免
 *   消费者把"没配置"当成"配置为 0"）。
 * - `subscribe()`：订阅时立即回调一次当前值，之后只在**本插件自己的写操作**
 *   成功后回调。外部改文档不会自动推送（M2 接 cad3d 变更事件，见 README）。
 *
 * ## 降级
 *
 * 旧宿主可以没有 `api.services`（facade 上的可选字段）。此时**不伪造服务**：
 * `api.notify` 一次可读原因（服务未发布），`apply` 正常返回、不抛错，避免
 * 因为宿主旧就让整个 profile 装配失败。没有 `fetch`（非浏览器/受限运行环境）
 * 同样如实降级。
 *
 * M0 **不注册** Ribbon 页签、面板、命令或 AI 工具。
 */

import { SITE_CONTEXT_SERVICE_ID } from './site-context.js'
import { createSiteSession } from './site-session.js'

/** 插件 id（与 profile 清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-site'

export { SITE_CONTEXT_SERVICE_ID, SITE_STRING_KEYS, SITE_ROLES } from './site-context.js'

/** 真机验收钩子的全局键（与 `__bioViewport` / `__bioSunlight` 同一约定）。 */
const DEBUG_KEY = '__bioSite'

/**
 * 插件默认导出。`apply(api)` 返回卸载函数（撤销服务、释放会话与调试钩子）。
 */
const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object') {
      throw new Error('bio-plugin-site: host facade must be an object')
    }
    const notify = (message, kind) => {
      if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
    }

    const services = api.services
    if (services === undefined || services === null || typeof services.provide !== 'function') {
      // 旧宿主：facade 上没有服务注册表。不发布空壳服务——订阅方会以为
      // "场地插件在、只是没有值"，而事实是根本没有通道。
      notify(
        '宿主没有 api.services（旧宿主）：场地插件无法发布 SiteContext 只读服务；' +
          'M0 尚不注册 Ribbon 页签，因此本插件没有可见界面。',
        'warn',
      )
      return () => {}
    }

    const fetchImpl =
      typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null
    if (fetchImpl === null) {
      notify(
        '当前运行环境没有 fetch：场地插件无法读写文档级 SiteContext，服务未发布。',
        'error',
      )
      return () => {}
    }

    const session = createSiteSession({ fetch: fetchImpl, notify })

    /** 只读服务：不把写路径（write/bind）暴露给其它插件。 */
    const service = Object.freeze({
      get() {
        return session.get()
      },
      subscribe(listener) {
        if (typeof listener !== 'function') {
          throw new TypeError('site.context.v1 subscribe(listener) 需要函数')
        }
        let closed = false
        const deliver = (value) => {
          if (closed) return
          try {
            listener(value)
          } catch (error) {
            console.error('[bio-plugin-site] site.context.v1 订阅方抛错：', error)
          }
        }
        // 与 PluginServices 同口径：订阅时立即回调一次当前值。
        deliver(session.get())
        const off = session.subscribe(deliver)
        return () => {
          if (closed) return
          closed = true
          off()
        }
      },
    })

    let disposeService
    try {
      disposeService = services.provide(SITE_CONTEXT_SERVICE_ID, service)
    } catch (error) {
      // 同 id 被别的插件占用 / 服务注册表坏了：如实告警，不假装已发布。
      notify(
        `场地插件发布 ${SITE_CONTEXT_SERVICE_ID} 失败：${
          error instanceof Error ? error.message : String(error)
        }`,
        'error',
      )
      session.dispose()
      return () => {}
    }

    // 首次读：M0 没有 UI，消费者可能在任意时刻 `get()`；先预热快照。
    // 失败不弹出提示——文档还没配置场地是正常初始状态（不是错误）。
    void session.readContext()

    const win = typeof window !== 'undefined' ? window : null
    if (win !== null) {
      win[DEBUG_KEY] = {
        pluginId: PLUGIN_ID,
        serviceId: SITE_CONTEXT_SERVICE_ID,
        session,
        service,
      }
    }

    return () => {
      try {
        disposeService()
      } catch (error) {
        console.error('[bio-plugin-site] 撤销 SiteContext 服务失败', error)
      }
      session.dispose()
      if (win !== null && win[DEBUG_KEY] !== undefined) delete win[DEBUG_KEY]
    }
  },
}

export default plugin
