/**
 * `@building-in-one/bio-plugin-sunlight` 的客户端模块（M1 + M2，ADR-0064）。
 *
 * 注册的东西全部走宿主 facade（不 import `bio-ui`、不 import 其它插件）：
 *
 * | 贡献 | 内容 |
 * |---|---|
 * | Ribbon 页签 | `sunlight`「日照」，`order: 95`（变换 90 之后、工具 1000 之前） |
 * | 命令 | `sunlight.toggle` / `sunlight.now` / `sunlight.date` / `sunlight.shadow` |
 * | 面板 | `bio-plugin-sunlight.settings`（M1 参数）+ `bio-plugin-sunlight.analysis`（M2 累计日照） |
 * | 场景 provider | 太阳方向光（含阴影）+ 太阳轨迹 `LineSegments` + 太阳小球 |
 * | 场景 provider（M2/M3） | 累计日照热力云图：默认顶点着色副本网格 `THREE.Mesh`，回退 `THREE.Points`（`bio-plugin-sunlight.analysis.heatmap`） |
 * | AI 工具（M3） | `sunlight.get_state` / `sunlight.set_city` / `sunlight.run_analysis` / `sunlight.export_report` |
 * | 场地联动（ADR-0065 M2） | 只读 `site.context.v1`：经纬度/真北默认值与来源、地形高程基准、周边遮挡体计数 |
 *
 * ## M2 的接线
 *
 * ```text
 * analysis 面板 ── runner（worker/inline）──> minutes
 *      │                                        │
 *      │ setResult                              │
 *      ▼                                        ▼
 * heatmap provider（自有 Points）        colorbar（createColorbar，面板内）
 * ```
 *
 * 云图 provider 与 M1 的太阳光 provider 是两个独立注册项：云图关掉/清空
 * 不影响太阳光，反之亦然。两者都遵守"先注册后 attach"（M0 视口服务），
 * 所以这里同样不检查 `attached`。
 *
 * ## 装配顺序与降级
 *
 * arch-scheme 的装配是 AI → 命令 → 视口 → 三维 CAD → 日照（addon 层最后），
 * 但**不能**假设 `bio-plugin-cad3d` 已经建好三维视口宿主：`api.viewport`
 * 是"注册与附着解耦"的服务（M0），provider 先排队、宿主 `attachHost()` 后
 * 才 build。因此这里注册 provider 不检查 `attached`。
 *
 * 降级口径（`api.viewport` / 页签 API / 命令 API 都是可选契约）：
 *
 *  - 没有 `api.viewport`：**不注册** provider，面板顶部显示「三维视口未就绪」，
 *    四条命令 `enabled=false` 且 tooltip 写明原因；`api.notify` 提示一次；
 *  - 没有 `registerRibbonTab` / `registerRibbonCommand`：`api.notify` 明确说
 *    缺的是哪个 API，不假装成功（命令/页签不会出现）；
 *  - provider 建场景失败（宿主给的不是 three 场景）：异常交给宿主，面板仍可用
 *    （用户能看到太阳位置读数），不吞错。
 *
 * ## three 从哪来
 *
 * `scene-provider.js` 用 `import * as THREE from 'three'`，与
 * `bio-plugin-cad3d/client/viewport.js` 相同：import map 把 `three` 指到
 * `/vendor/three.module.js`。本文件不 import three。
 */

import { createSunlightSettingsPanel, SUNLIGHT_PANEL_ID } from './panel.js'
import {
  createSunlightAnalysisPanel,
  SUNLIGHT_ANALYSIS_PANEL_ID,
} from './analysis-panel.js'
import { createSunlightAnalysisSession } from './analysis-session.js'
import { createSunlightClientTools } from './tools.js'
import {
  createSunlightHeatmapProvider,
  SUNLIGHT_HEATMAP_PROVIDER_ID,
} from './analysis/heatmap-provider.js'
import {
  createSunlightSceneProvider,
  SUNLIGHT_SCENE_PROVIDER_ID,
} from './scene-provider.js'
import {
  SOLAR_DAY_PRESETS,
  createViewerState,
  localCalendarOf,
  solarDayPresetIdOf,
} from './viewer-state.js'
import { SUNLIGHT_STYLES } from './styles.js'
import { createSiteDefaultsBridge, createSiteLink } from './site-linkage.js'
import { t } from './i18n.js'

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

/** 太阳轨迹：太阳 + 下方轨迹弧线。 */
const ICON_SUN_PATH = svg(
  '<path d="M3 20c3-8 15-8 18 0" stroke-dasharray="2 3"/>' +
    '<circle cx="12" cy="8" r="3"/>' +
    '<path d="M12 2v1.8M6.9 4.9l1.3 1.3M17.1 4.9l-1.3 1.3"/>',
)

/** 当前时刻：时钟。 */
const ICON_NOW = svg(
  '<circle cx="12" cy="12" r="8"/>' +
    '<path d="M12 7.5V12l3.5 2"/>',
)

/** 计算日：日历 + 太阳（预设计算日）。 */
const ICON_DATE = svg(
  '<rect x="4" y="5" width="16" height="16" rx="1"/>' +
    '<path d="M4 10h16M8 3v4M16 3v4"/>' +
    '<circle cx="12" cy="15.5" r="2.2"/>' +
    '<path d="M12 11.6v1M12 18.4v1M8.1 15.5h1M14.9 15.5h1"/>',
)

/** 阴影：太阳 + 建筑体块 + 地面投射的阴影。 */
const ICON_SHADOW = svg(
  '<path d="M3 20h18"/>' +
    '<path d="M7 20V7h7v13z"/>' +
    '<path d="M14 20l7-4v4z"/>' +
    '<path d="M16 20l4-2.3"/>' +
    '<circle cx="4.5" cy="4.5" r="1.7"/>' +
    '<path d="M4.5 1.3v1M1.5 4.5h1M2.4 2.4l.7.7M6.6 2.4l-.7.7"/>',
)

/** 插件 id（与 profile 清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-sunlight'

/** 「日照」页签描述；`order: 95` 是 ADR-0064 §2 的产品位次。 */
export const SUNLIGHT_TAB = Object.freeze({
  id: 'sunlight',
  title: () => t('sunlight.tab.title'),
  order: 95,
  empty: {
    title: () => t('sunlight.tab.empty-title'),
    hint: () => t('sunlight.tab.empty-hint'),
  },
})

/** 功能区四个分组（稳定 id；标题走 i18n 函数，切语言时重新求值）。 */
export const SUNLIGHT_GROUPS = Object.freeze({
  site: Object.freeze({ id: 'sunlight-site', label: () => t('sunlight.group.site') }),
  time: Object.freeze({ id: 'sunlight-time', label: () => t('sunlight.group.time') }),
})

/** 命令 id（验收/测试按它取按钮）。 */
export const SUNLIGHT_COMMAND_IDS = Object.freeze({
  toggle: 'sunlight.toggle',
  now: 'sunlight.now',
  date: 'sunlight.date',
  shadow: 'sunlight.shadow',
})

/** 当前 `sunlight.date` 对应的预设（自定义日期 → null）。 */
function currentDayPreset(state) {
  const presetId = solarDayPresetIdOf(state.get())
  return SOLAR_DAY_PRESETS.find((preset) => preset.id === presetId) ?? null
}

/**
 * 插件默认导出。`apply(api)` 返回卸载函数（注销命令/面板/provider 并退订状态）。
 */
const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object' || typeof api.registerPanel !== 'function') {
      // 开发期错误用英文：这是宿主契约缺失，不是终端用户会看到的界面文案。
      throw new Error('bio-plugin-sunlight: host facade must provide api.registerPanel(panel)')
    }
    const notify = (message, kind) => {
      if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
    }
    const refreshRibbon = () => {
      if (typeof api.refreshRibbon === 'function') api.refreshRibbon()
    }

    const state = createViewerState()
    /**
     * M2 场地联动：只读 `site.context.v1`（场地 addon 可能更晚装配，链接会在
     * 服务发布时自动 attach）。没有 `api.services`（旧宿主）时 getContext()
     * 恒为 null，行为与 M1 完全一致。
     */
    const siteLink = createSiteLink({ services: api.services })
    const siteBridge = createSiteDefaultsBridge({ siteLink, state })
    const viewport =
      api.viewport !== null && typeof api.viewport === 'object' ? api.viewport : null
    const canRegisterProvider =
      viewport !== null && typeof viewport.registerSceneProvider === 'function'
    const viewportReady = canRegisterProvider
    const viewportMissingReason = () => t('sunlight.command-needs-viewport')

    const disposers = []
    const provider = createSunlightSceneProvider({ state, viewport: viewportReady ? viewport : null })
    // M2 云图 provider：与太阳光 provider 分开注册/释放（关云图不影响太阳光）。
    const heatmap = createSunlightHeatmapProvider()
    if (canRegisterProvider) {
      disposers.push(viewport.registerSceneProvider(provider))
      disposers.push(viewport.registerSceneProvider(heatmap))
    } else if (viewport === null) {
      // 只提示一次：面板顶部有常驻说明，重复 toast 会变成噪声。
      notify(t('sunlight.viewport-missing'), 'warn')
    } else {
      notify('api.viewport 没有 registerSceneProvider；日照阴影与累计日照云图不会出现在视口里。', 'warn')
    }

    /**
     * 共享分析会话（M3）：面板与 AI 工具走**同一条**执行链，报告导出读同一份
     * `lastRun`。放在面板之前创建，`sunlight.run_analysis` 的结果能立刻出现在
     * 已打开的面板里（面板订阅会话）。
     */
    const analysisSession = createSunlightAnalysisSession({
      state,
      viewport: viewportReady ? viewport : null,
      heatmap,
      site: siteLink,
    })

    /* ── 面板（先于命令：参数面板是用户最先看到的入口） ────────── */
    const injectStylesOnce =
      typeof api.injectStylesOnce === 'function' ? api.injectStylesOnce : null
    disposers.push(
      api.registerPanel(
        createSunlightSettingsPanel({
          state,
          viewport: viewportReady ? viewport : null,
          siteLink,
          injectStylesOnce,
          styles: SUNLIGHT_STYLES,
        }),
      ),
    )
    // M2：累计日照面板（时间窗/步长/执行/结果摘要/colorbar）。
    // 没有 `api.viewport` 时仍然注册：面板会常驻显示可读原因并禁用执行。
    disposers.push(
      api.registerPanel(
        createSunlightAnalysisPanel({
          state,
          viewport: viewportReady ? viewport : null,
          heatmap,
          session: analysisSession,
          siteLink,
          injectStylesOnce,
          styles: SUNLIGHT_STYLES,
        }),
      ),
    )

    /* ── AI 客户端工具（M3）────────────────────────────────────── */
    // 注册方式与 cad3d 相同：`api.tools.register(tool)`。宿主没有 `api.tools`
    // （旧宿主）时**不静默失败**：跳过注册并 warn，面板与命令照常工作。
    const aiToolDisposers = []
    if (
      api.tools !== undefined &&
      api.tools !== null &&
      typeof api.tools.register === 'function'
    ) {
      const tools = createSunlightClientTools({ state, session: analysisSession })
      for (const tool of tools) aiToolDisposers.push(api.tools.register(tool))
      // 工具注销与面板/provider 同一批处理：换 profile/热重载后不留悬空实现。
      disposers.push(...aiToolDisposers)
    } else {
      console.warn(
        '[bio-plugin-sunlight] 宿主没有 api.tools（旧宿主），日照 AI 工具未注册；面板与命令不受影响。',
      )
    }

    /* ── Ribbon 页签与命令 ─────────────────────────────────────── */
    if (typeof api.registerRibbonTab === 'function') {
      disposers.push(api.registerRibbonTab(SUNLIGHT_TAB))
    } else {
      notify(t('sunlight.tab-missing'), 'error')
    }

    const commands = [
      {
        id: SUNLIGHT_COMMAND_IDS.toggle,
        tab: SUNLIGHT_TAB.id,
        group: SUNLIGHT_GROUPS.time.id,
        groupLabel: SUNLIGHT_GROUPS.time.label,
        title: () => t('sunlight.command.toggle'),
        hint: t('sunlight.command.toggle-hint'),
        icon: ICON_SUN_PATH,
        order: 10,
        size: 'small',
        checked: () => state.get().pathVisible,
        enabled: () => viewportReady,
        disabledReason: viewportMissingReason,
        run: () => {
          if (!viewportReady) {
            notify(viewportMissingReason(), 'warn')
            return
          }
          state.set({ pathVisible: !state.get().pathVisible })
        },
      },
      {
        id: SUNLIGHT_COMMAND_IDS.now,
        tab: SUNLIGHT_TAB.id,
        group: SUNLIGHT_GROUPS.time.id,
        groupLabel: SUNLIGHT_GROUPS.time.label,
        title: () => t('sunlight.command.now'),
        hint: t('sunlight.command.now-hint'),
        icon: ICON_NOW,
        order: 20,
        size: 'small',
        enabled: () => viewportReady,
        disabledReason: viewportMissingReason,
        run: () => {
          if (!viewportReady) {
            notify(viewportMissingReason(), 'warn')
            return
          }
          const stateSnapshot = state.get()
          const local = localCalendarOf(Date.now(), stateSnapshot.timeZoneOffsetMinutes)
          state.set(local)
        },
      },
      {
        id: SUNLIGHT_COMMAND_IDS.date,
        tab: SUNLIGHT_TAB.id,
        group: SUNLIGHT_GROUPS.site.id,
        groupLabel: SUNLIGHT_GROUPS.site.label,
        title: () => {
          const preset = currentDayPreset(state)
          return t('sunlight.command.date', { name: preset === null ? t('sunlight.field.custom') : preset.name })
        },
        hint: t('sunlight.command.date-hint'),
        icon: ICON_DATE,
        order: 30,
        size: 'small',
        enabled: () => viewportReady,
        disabledReason: viewportMissingReason,
        run: () => {
          if (!viewportReady) {
            notify(viewportMissingReason(), 'warn')
            return
          }
          const current = currentDayPreset(state)
          const index = current === null ? -1 : SOLAR_DAY_PRESETS.indexOf(current)
          const next = SOLAR_DAY_PRESETS[(index + 1) % SOLAR_DAY_PRESETS.length]
          state.set({ month: next.month, day: next.day })
        },
      },
      {
        id: SUNLIGHT_COMMAND_IDS.shadow,
        tab: SUNLIGHT_TAB.id,
        group: SUNLIGHT_GROUPS.time.id,
        groupLabel: SUNLIGHT_GROUPS.time.label,
        title: () => {
          const on = state.get().shadowEnabled
          return t('sunlight.command.shadow', {
            state: on ? t('sunlight.command.on') : t('sunlight.command.off'),
          })
        },
        hint: t('sunlight.command.shadow-hint'),
        icon: ICON_SHADOW,
        order: 40,
        size: 'small',
        checked: () => state.get().shadowEnabled,
        enabled: () => viewportReady,
        disabledReason: viewportMissingReason,
        run: () => {
          if (!viewportReady) {
            notify(viewportMissingReason(), 'warn')
            return
          }
          state.set({ shadowEnabled: !state.get().shadowEnabled })
        },
      },
    ]

    if (typeof api.registerRibbonCommand === 'function') {
      for (const command of commands) disposers.push(api.registerRibbonCommand(command))
    } else {
      notify(t('sunlight.command-missing'), 'error')
    }

    // 勾选态/标题是读状态的函数：状态变了要让功能区重算，否则按钮上的
    // 「阴影：开」会停在旧值直到下一次无关刷新。
    const offState = state.subscribe(refreshRibbon)

    // 真机验收钩子（与 `window.__bioViewport` / `__bioBim` 同一约定）：
    // 只读暴露状态，供 Playwright 读太阳位置/时刻；卸载时摘掉。
    const debugKey = '__bioSunlight'
    if (typeof window !== 'undefined' && window !== null) {
      window[debugKey] = {
        pluginId: PLUGIN_ID,
        panelId: SUNLIGHT_PANEL_ID,
        analysisPanelId: SUNLIGHT_ANALYSIS_PANEL_ID,
        providerId: SUNLIGHT_SCENE_PROVIDER_ID,
        heatmapProviderId: SUNLIGHT_HEATMAP_PROVIDER_ID,
        state,
        // 验收读运行态（光线位置/castShadow/轨迹）走 stats()，不猜内部字段。
        provider,
        heatmap,
        // M3：验收可直接跑一次分析并读最近结果/工具表。
        session: analysisSession,
        // M2：场地联动（真北/高程/周边标记）。
        siteLink,
      }
    }

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-sunlight] 卸载贡献失败', error)
        }
      }
      offState()
      // 共享会话先释放（取消在跑的任务、摘掉订阅），再释放 three 资源。
      try {
        analysisSession.dispose()
      } catch (error) {
        console.error('[bio-plugin-sunlight] 释放分析会话失败', error)
      }
      // M2：先摘场地默认值订阅，再退服务链接（两个都幂等）。
      try {
        siteBridge.dispose()
        siteLink.dispose()
      } catch (error) {
        console.error('[bio-plugin-sunlight] 释放场地联动失败', error)
      }
      // 宿主 remove 会 dispose provider；未 attach 时没人替它释放，这里兜底。
      // dispose 是幂等的：宿主已释放过再调一次是 no-op。
      try {
        heatmap.dispose()
      } catch (error) {
        console.error('[bio-plugin-sunlight] 释放云图 provider 失败', error)
      }
      if (typeof window !== 'undefined' && window !== null && window[debugKey] !== undefined) {
        delete window[debugKey]
      }
    }
  },
}

export default plugin
