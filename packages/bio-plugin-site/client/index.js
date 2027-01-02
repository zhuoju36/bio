/**
 * `@building-in-one/bio-plugin-site` 的客户端模块（ADR-0065 **M2**）。
 *
 * 注册的东西全部走宿主 facade（不 import `bio-ui`、不 import 其它插件）：
 *
 * | 贡献 | 内容 |
 * |---|---|
 * | Ribbon 页签 | `site`「场地」，`order: 92`（体块 91 之后、指标 93 之前） |
 * | 命令 | `site.locate` / `site.boundary` / `site.setback` / `site.envelope` / `site.report` |
 * | 面板 | `bio-plugin-site.panel`（场地参数 / 红线 / 退距 / 控高包络 / 摘要） |
 * | 场景 provider | 控高包络棱柱 + 超界体块红色高亮 + 退界线 + 周边遮挡体线框 + 地形地面网格 |
 * | 只读服务 | `site.context.v1`（M0 契约；写成功后推送新值，不轮询） |
 * | AI 工具（M2） | `site.get_context` / `site.set_location` / `site.bind_boundary` / `site.generate_setback` / `site.check_envelope` |
 *
 * ## 装配顺序与降级
 *
 * facade 上的 `api.viewport` / `api.registerPanel` / `api.registerRibbonTab` /
 * `api.registerRibbonCommand` / `api.services` 都是**可选**契约（旧宿主可能没有），
 * 每一种缺失都 `api.notify` 一次可读原因并继续注册其余能力——不装出一个
 * "点了没反应"的按钮，也不让旧的宿主因为缺一个 API 就整体装配失败。
 *
 * 唯一的硬前置是 `fetch`：没有它连文档都读不到，面板与命令都没有意义，
 * 因此如实提示并直接返回空卸载函数（与 M0 同口径）。
 *
 * ## 服务联动（不轮询）
 *
 * ```text
 * 面板/命令写文档 ──> site-session 写成功 ──> session.emit ──> site.context.v1 订阅方
 * ```
 *
 * 只有**本插件自己的写操作成功**才会推送；外部改文档不会自动推送（M2 接
 * cad3d 文档变更事件，见 README「已知限制」）。M1 **不轮询**。
 *
 * ## AI 工具（M2）
 *
 * 五条 `site.*` 工具经 `api.tools.register(tool)` 登记（与 cad3d / 日照同形）；
 * 旧宿主没有 `api.tools` 时只 console.warn 一次，面板/命令照常工作。工具与
 * 面板共用同一个 `site-session`，所以 AI 写完后已打开的面板会立刻看到新值。
 */

import { t } from './i18n.js'
import {
  SITE_CONTEXT_SERVICE_ID,
  SITE_ROLES,
  SITE_STRING_KEYS,
} from '@building-in-one/bio-site-context'
import { createSiteSession } from './site-session.js'
import { createSitePanel, SITE_PANEL_ID, SITE_SECTIONS } from './site-panel.js'
import { createSiteSceneProvider, SITE_SCENE_PROVIDER_ID } from './scene-provider.js'
import { cityIdOfContext, createSiteState, describeSiteState } from './site-state.js'
import { createSiteClientTools, SITE_TOOL_NAMES } from './tools.js'
import { SITE_STYLES, SITE_STYLE_ID } from './styles.js'

/**
 * Ribbon 图标：内联 SVG（24×24、currentColor 描边、不引外部资源）。
 * 缺少 icon 时宿主会退化为标题首字，按钮看起来像"文字当图标"；这里按
 * 命令语义各画一个线稿图标，且不依赖图标字体。
 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  body +
  '</svg>'

/** 场地参数：定位针 + 真北罗盘。 */
const ICON_LOCATE = svg(
  '<path d="M12 21s6-5.4 6-10a6 6 0 1 0-12 0c0 4.6 6 10 6 10z"/>' +
    '<path d="M12 8l2.2 2.8L12 14l-2.2-3.2z"/>',
)

/** 绑红线：闭合用地边界 + 顶点。 */
const ICON_BOUNDARY = svg(
  '<path d="M3 8l8-4 8 4v9l-8 4-8-4z"/>' +
    '<circle cx="3" cy="8" r="1.1" fill="currentColor" stroke="none"/>' +
    '<circle cx="11" cy="4" r="1.1" fill="currentColor" stroke="none"/>' +
    '<circle cx="19" cy="8" r="1.1" fill="currentColor" stroke="none"/>' +
    '<circle cx="19" cy="17" r="1.1" fill="currentColor" stroke="none"/>' +
    '<circle cx="11" cy="21" r="1.1" fill="currentColor" stroke="none"/>' +
    '<circle cx="3" cy="17" r="1.1" fill="currentColor" stroke="none"/>',
)

/** 生成退界线：外红线实线 + 内退界虚线。 */
const ICON_SETBACK = svg(
  '<path d="M3 8l8-4 8 4v9l-8 4-8-4z"/>' +
    '<path d="M7 10l4-2 4 2v5l-4 2-4-2z" stroke-dasharray="2 2"/>',
)

/** 控高包络：建筑体块 + 上方控高虚线 + 限高箭头。 */
const ICON_ENVELOPE = svg(
  '<path d="M4 20h16"/>' +
    '<path d="M7 20V10h10v10z"/>' +
    '<path d="M3 6h18" stroke-dasharray="2 3"/>' +
    '<path d="M12 10V6M9.5 8.5L12 6l2.5 2.5"/>',
)

/** 场地摘要：文档 + 场地定位针 + 摘要行。 */
const ICON_REPORT = svg(
  '<path d="M5 3h9l5 5v13H5z"/>' +
    '<path d="M14 3v5h5"/>' +
    '<path d="M12 8.5c1.6 0 2.9 1.3 2.9 2.8 0 2.1-2.9 4.6-2.9 4.6s-2.9-2.5-2.9-4.6c0-1.5 1.3-2.8 2.9-2.8z"/>' +
    '<circle cx="12" cy="11.4" r="0.9"/>' +
    '<path d="M8 18h8M8 20.5h5"/>',
)

/** 插件 id（与配置清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-site'

export { SITE_CONTEXT_SERVICE_ID, SITE_STRING_KEYS, SITE_ROLES }

export { SITE_PANEL_ID, SITE_SCENE_PROVIDER_ID, SITE_TOOL_NAMES }

/** 「场地」页签描述；`order: 92` 是 ADR-0065 §3 的产品位次。 */
export const SITE_TAB = Object.freeze({
  id: 'site',
  title: () => t("site.site"),
  order: 92,
  empty: {
    title: () => t("site.no-site-commands-available"),
    hint: () => t("site.this-host-has-no-ribbon-command-api-the-site"),
  },
})

/** 功能区分组（稳定 id；标题是函数，便于将来接 i18n）。 */
export const SITE_GROUPS = Object.freeze({
  location: Object.freeze({ id: 'site-location', label: () => t("site.location-and-orientation") }),
  boundary: Object.freeze({ id: 'site-redline', label: () => t("site.boundary-and-setbacks") }),
  envelope: Object.freeze({ id: 'site-envelope', label: () => t("site.height-limit") }),
})

/** 命令 id（验收/测试按它取按钮）。 */
export const SITE_COMMAND_IDS = Object.freeze({
  locate: 'site.locate',
  boundary: 'site.boundary',
  setback: 'site.setback',
  envelope: 'site.envelope',
  report: 'site.report',
})

/** 真机验收钩子的全局键（与 `__bioViewport` / `__bioSunlight` 同一约定）。 */
const DEBUG_KEY = '__bioSite'

/**
 * 插件默认导出。`apply(api)` 返回卸载函数（撤销命令/面板/provider/服务）。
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
    const refreshRibbon = () => {
      if (typeof api.refreshRibbon === 'function') api.refreshRibbon()
    }
    const openPanel = () => {
      if (api.shell !== null && typeof api.shell === 'object' && typeof api.shell.openPanel === 'function') {
        try {
          api.shell.openPanel(SITE_PANEL_ID)
        } catch (error) {
          notify(
            t("site.failed-to-open-the-site-panel-0", { 0: error instanceof Error ? error.message : String(error) }),
            'warn',
          )
        }
      }
    }

    /* ── 硬前置：fetch ─────────────────────────────────────────── */
    const fetchImpl =
      typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null
    if (fetchImpl === null) {
      notify(
        t("site.this-environment-has-no-fetch-the-site-plugin"),
        'error',
      )
      return () => {}
    }

    const session = createSiteSession({ fetch: fetchImpl, notify })
    const state = createSiteState()
    const disposers = []

    /* ── 服务注册表（可选，旧宿主可以没有） ────────────────────── */
    const services = api.services
    const canProvideService =
      services !== undefined &&
      services !== null &&
      typeof services.provide === 'function'
    if (!canProvideService) {
      // 旧宿主：面板/命令仍然可用，但其它插件（日照/指标）收不到场地上下文。
      notify(
        t("site.the-host-has-no-api-services-old-host-the-site") +
          t("site.the-panel-and-commands-still-work-but-sunlight"),
        'warn',
      )
    }

    /* ── 场景 provider ─────────────────────────────────────────── */
    const viewport =
      api.viewport !== null && typeof api.viewport === 'object' ? api.viewport : null
    const canRegisterProvider =
      viewport !== null && typeof viewport.registerSceneProvider === 'function'
    const provider = createSiteSceneProvider({
      state,
      viewport: canRegisterProvider ? viewport : null,
    })
    if (canRegisterProvider) {
      disposers.push(viewport.registerSceneProvider(provider))
    } else if (viewport === null) {
      notify(
        t("site.the-host-has-no-api-viewport-the-height"),
        'warn',
      )
    } else {
      notify(
        t("site.api-viewport-has-no-registersceneprovider-the"),
        'warn',
      )
    }

    /* ── 面板 ─────────────────────────────────────────────────── */
    if (typeof api.registerPanel === 'function') {
      disposers.push(
        api.registerPanel(
          createSitePanel({
            session,
            state,
            viewport: canRegisterProvider ? viewport : null,
            injectStylesOnce:
              typeof api.injectStylesOnce === 'function' ? api.injectStylesOnce : null,
            styles: SITE_STYLES,
            notify,
          }),
        ),
      )
    } else {
      notify(t("site.the-host-has-no-api-registerpanel-old-host-the"), 'warn')
    }

    /* ── AI 客户端工具（M2）───────────────────────────────────── */
    if (
      api.tools !== undefined &&
      api.tools !== null &&
      typeof api.tools.register === 'function'
    ) {
      const tools = createSiteClientTools({
        session,
        state,
        viewport: viewport !== null ? viewport : null,
      })
      for (const tool of tools) disposers.push(api.tools.register(tool))
    } else {
      console.warn(
        t('site.bio-plugin-site-the-host-has-no-api-tools-old'),
      )
    }

    /* ── 启动读：恢复控件 + 预热服务快照 ───────────────────────── */
    // 失败不弹提示——文档还没配置场地是正常初始状态（不是错误）。
    void session.readContext().then((result) => {
      if (result.ok !== true) return
      state.set({
        context: result.context,
        cityId: cityIdOfContext(result.context),
      })
    })

    /* ── Ribbon 页签与命令 ─────────────────────────────────────── */
    if (typeof api.registerRibbonTab === 'function') {
      disposers.push(api.registerRibbonTab(SITE_TAB))
    } else {
      notify(
        t("site.the-host-has-no-api-registerribbontab-old-host"),
        'warn',
      )
    }

    /** 打开面板并切到某一段（命令共用的入口）。 */
    const openSection = (section) => {
      state.set({ activeSection: section })
      openPanel()
    }

    const commands = [
      {
        id: SITE_COMMAND_IDS.locate,
        tab: SITE_TAB.id,
        group: SITE_GROUPS.location.id,
        groupLabel: SITE_GROUPS.location.label,
        title: () => t("site.site-parameters"),
        hint: t("site.open-the-site-parameters-panel-city-presets"),
        icon: ICON_LOCATE,
        order: 10,
        size: 'small',
        run: () => openSection(SITE_SECTIONS.location),
      },
      {
        id: SITE_COMMAND_IDS.boundary,
        tab: SITE_TAB.id,
        group: SITE_GROUPS.boundary.id,
        groupLabel: SITE_GROUPS.boundary.label,
        title: () => t("site.bind-boundary"),
        hint: t("site.choose-a-closed-curve-in-the-document-as-the"),
        icon: ICON_BOUNDARY,
        order: 20,
        size: 'small',
        run: () => openSection(SITE_SECTIONS.boundary),
      },
      {
        id: SITE_COMMAND_IDS.setback,
        tab: SITE_TAB.id,
        group: SITE_GROUPS.boundary.id,
        groupLabel: SITE_GROUPS.boundary.label,
        title: () => t("site.generate-setback-line"),
        hint: t("site.offset-the-boundary-inward-by-the-default-or"),
        icon: ICON_SETBACK,
        order: 30,
        size: 'small',
        run: () => openSection(SITE_SECTIONS.setback),
      },
      {
        id: SITE_COMMAND_IDS.envelope,
        tab: SITE_TAB.id,
        group: SITE_GROUPS.envelope.id,
        groupLabel: SITE_GROUPS.envelope.label,
        title: () => {
          const on = state.get().envelopeVisible === true
          return t("site.height-envelope-0", { 0: on ? t('site.on') : t('site.off') })
        },
        hint: t("site.show-hide-the-translucent-height-envelope"),
        icon: ICON_ENVELOPE,
        order: 40,
        size: 'small',
        checked: () => state.get().envelopeVisible === true,
        run: () => {
          const next = state.get().envelopeVisible !== true
          state.set({ envelopeVisible: next })
          if (next) {
            const context = state.get().context
            if (!Number.isFinite(context?.constraints?.maxHeight)) {
              notify(t("site.the-envelope-needs-a-planned-height-limit-enter-2"), 'warn')
            }
            openPanel()
          }
          refreshRibbon()
        },
      },
      {
        id: SITE_COMMAND_IDS.report,
        tab: SITE_TAB.id,
        group: SITE_GROUPS.location.id,
        groupLabel: SITE_GROUPS.location.label,
        title: () => t("site.site-summary"),
        hint: t("site.read-only-city-latitude-longitude-true-north"),
        icon: ICON_REPORT,
        order: 50,
        size: 'small',
        run: () => {
          const summary = describeSiteState(state.get())
          if (summary.ok !== true) {
            notify(summary.reason ?? t("site.no-site-context-yet"), 'warn')
            return
          }
          if (typeof api.setStatus === 'function') api.setStatus(summary.lines[0] ?? '')
          notify(summary.text, 'info')
        },
      },
    ]

    if (typeof api.registerRibbonCommand === 'function') {
      for (const command of commands) disposers.push(api.registerRibbonCommand(command))
    } else {
      notify(
        t("site.the-host-has-no-api-registerribboncommand-old"),
        'warn',
      )
    }

    /* ── 只读服务 `site.context.v1` ───────────────────────────── */
    const service = Object.freeze({
      get() {
        return session.get()
      },
      subscribe(listener) {
        if (typeof listener !== 'function') {
          throw new TypeError(t("site.site-context-v1-subscribe-listener-needs-a"))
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

    let disposeService = null
    if (canProvideService) {
      try {
        disposeService = services.provide(SITE_CONTEXT_SERVICE_ID, service)
      } catch (error) {
        // 同 id 被别的插件占用 / 服务注册表坏了：如实告警，不假装已发布。
        notify(
          t('site.the-site-plugin-failed-to-publish-0-1', { 0: SITE_CONTEXT_SERVICE_ID, 1: error instanceof Error ? error.message : String(error) }),
          'error',
        )
      }
    }

    // 勾选态/标题是读状态的函数：状态变了要让功能区重算。
    const offState = state.subscribe(refreshRibbon)

    const win = typeof window !== 'undefined' ? window : null
    if (win !== null) {
      win[DEBUG_KEY] = {
        pluginId: PLUGIN_ID,
        panelId: SITE_PANEL_ID,
        providerId: SITE_SCENE_PROVIDER_ID,
        serviceId: SITE_CONTEXT_SERVICE_ID,
        styleId: SITE_STYLE_ID,
        commandIds: Object.values(SITE_COMMAND_IDS),
        session,
        state,
        provider,
        service,
      }
    }

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-site] 卸载贡献失败', error)
        }
      }
      offState()
      if (typeof disposeService === 'function') {
        try {
          disposeService()
        } catch (error) {
          console.error('[bio-plugin-site] 撤销 SiteContext 服务失败', error)
        }
      }
      // 宿主 remove 会 dispose provider；未 attach 时没人替它释放，这里兜底。
      // dispose 是幂等的：宿主已释放过再调一次是 no-op。
      try {
        provider.dispose()
      } catch (error) {
        console.error('[bio-plugin-site] 释放场地场景 provider 失败', error)
      }
      session.dispose()
      state.dispose()
      if (win !== null && win[DEBUG_KEY] !== undefined) delete win[DEBUG_KEY]
    }
  },
}

export default plugin
