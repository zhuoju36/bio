/**
 * `@building-in-one/bio-plugin-metrics` 的客户端模块（ADR-0067 **M1**）。
 *
 * 注册的东西全部走宿主 facade（不 import `bio-ui`、不 import 其它插件）：
 *
 * | 贡献 | 内容 |
 * |---|---|
 * | Ribbon 页签 | `metrics`「指标」，`order: 93`（场地 92 之后、日照 95 之前） |
 * | 命令 | `metrics.dashboard`（打开看板）/ `metrics.recompute`（立即重算）/ `metrics.export`（M1 只给可读提示） |
 * | 面板 | `bio-plugin-metrics.dashboard`（汇总 / 分业态 / 约束与超限 / 口径脚注） |
 * | 实时输入 | `api.viewport.onSceneMeshChange` + `api.services('site.context.v1')`，300 ms 节流合并重算 |
 * | 验收钩子 | `window.__bioMetrics = { state, lastResult, recompute }`（与 `__bioSite` / `__bioSunlight` 同约定） |
 *
 * ## 数据链（一条，不例外）
 *
 * ```text
 * sceneMesh / 场地 context 变化 ──节流 300ms──> metrics-live.computeNow()
 *                                                     │  读 sceneMesh() + site.context.v1
 *                                                     ▼
 *                                             M0 引擎 computeMetrics()
 *                                                     │
 *                         ┌───────────────────────────┴───────────────────────┐
 *                         ▼                                                   ▼
 *                 面板（metrics-dashboard）                          功能区命令标题（FAR 2.60）
 * ```
 *
 * 面板与命令标题读的是**同一个** `live.getState().result`：屏幕上的数与
 * `window.__bioMetrics.lastResult` 不会出现两份口径。
 *
 * ## 降级（facade 字段全是可选的）
 *
 * - 没有 `api.viewport` / `sceneMesh()`：仍然注册页签/命令/面板；面板顶部显示
 *   「视口未就绪」，命令照常可点（点了得到同一句可读原因），`notify` 提示一次；
 * - 没有 `api.registerRibbonTab` / `registerRibbonCommand`：`notify` 明确说
 *   缺的是哪个 API，面板仍可打开；
 * - 没有 `api.registerPanel`：功能区命令仍注册，`metrics.dashboard` 给可读提示；
 * - 没有 `api.services`（旧宿主）：`site` 不传，引擎给 `unbound`，面板显示
 *   「净用地来源：未绑定」——**不编造**默认用地面积；
 * - 没有 `api.shell.openPanel`：命令给可读提示，不假装打开了面板。
 *
 * ## M1 的边界（不做的部分）
 *
 * 导出（`metrics.export`）、快照比选、`metrics.*` AI 工具、arch-mass 精确切片
 * 都是 M2/M0 之外的后续里程碑；本文件**不生成文件**、不注册 AI 工具
 * （`check:ai-tools` 保持 290 工具 / 18 主题）。
 */

import { MISSING_TEXT, formatFar, formatPercent } from './metrics/index.js'
import { createMetricsLive } from './metrics-live.js'
import { METRICS_PANEL_ID, createMetricsDashboardPanel } from './metrics-dashboard.js'
import { METRICS_STYLE_ID, METRICS_STYLES } from './metrics-styles.js'

/** 插件 id（与 profile 清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-metrics'

export { METRICS_PANEL_ID, METRICS_STYLE_ID }

/** 「指标」页签描述；`order: 93` 是 ADR-0067 §4 的产品位次。 */
export const METRICS_TAB = Object.freeze({
  id: 'metrics',
  title: () => '指标',
  order: 93,
  empty: {
    title: () => '暂无可用指标命令',
    hint: () => '当前宿主没有功能区命令 API；指标看板仍可打开。',
  },
})

/** 功能区分组（稳定 id；标题是函数，便于将来接 i18n）。 */
export const METRICS_GROUPS = Object.freeze({
  dashboard: Object.freeze({ id: 'metrics-dashboard', label: () => '看板' }),
  compute: Object.freeze({ id: 'metrics-compute', label: () => '核算' }),
})

/** 命令 id（验收/测试按它取按钮）。 */
export const METRICS_COMMAND_IDS = Object.freeze({
  dashboard: 'metrics.dashboard',
  recompute: 'metrics.recompute',
  export: 'metrics.export',
})

/** 真机验收钩子的全局键（与 `__bioViewport` / `__bioSite` 同一约定）。 */
const DEBUG_KEY = '__bioMetrics'

/** 命令标题里的 KPI 摘要：`FAR 2.60` / `FAR —`（未绑定/未算）。 */
export function kpiSummary(state) {
  const result = state?.result ?? null
  if (result === null) return `FAR ${MISSING_TEXT}`
  return `FAR ${formatFar(result.site.far)}`
}

/**
 * 插件默认导出。`apply(api)` 返回卸载函数（撤销命令/面板/页签/订阅，摘掉钩子）。
 */
const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object') {
      throw new Error('bio-plugin-metrics: host facade must be an object')
    }
    const notify = (message, kind) => {
      if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
    }
    const refreshRibbon = () => {
      if (typeof api.refreshRibbon === 'function') api.refreshRibbon()
    }
    const viewport =
      api.viewport !== null && typeof api.viewport === 'object' ? api.viewport : null
    const disposers = []

    /* ── 实时核算控制器（M1 的唯一数据入口） ───────────────────── */
    const live = createMetricsLive({
      viewport,
      services: api.services ?? null,
      notify,
    })

    if (viewport === null) {
      notify(
        '宿主没有 api.viewport：指标看板会显示「视口未就绪」，无法从网格核算面积与 FAR。',
        'warn',
      )
    } else if (typeof viewport.sceneMesh !== 'function') {
      notify(
        'api.viewport 没有 sceneMesh()：指标看板会显示「视口未就绪」，无法从网格核算面积与 FAR。',
        'warn',
      )
    }
    if (
      api.services === null ||
      api.services === undefined ||
      typeof api.services.subscribe !== 'function'
    ) {
      // 没有场地服务不是错误（可以只看建筑指标），但净用地/FAR 会一直是 unbound，
      // 说清楚是"没有服务"而不是"红线没绑"。
      notify(
        '宿主没有 api.services.subscribe（旧宿主）：收不到 site.context.v1，' +
          '净用地与 FAR 会显示「未绑定用地红线」。',
        'warn',
      )
    }

    /* ── 面板 ─────────────────────────────────────────────────── */
    if (typeof api.registerPanel === 'function') {
      disposers.push(
        api.registerPanel(
          createMetricsDashboardPanel({
            live,
            injectStylesOnce:
              typeof api.injectStylesOnce === 'function' ? api.injectStylesOnce : null,
            styles: METRICS_STYLES,
          }),
        ),
      )
    } else {
      notify('宿主没有 api.registerPanel（旧宿主）：「指标看板」面板未注册。', 'warn')
    }

    /** 打开看板（命令共用入口）。 */
    const openDashboard = () => {
      const shell = api.shell
      if (shell === null || typeof shell !== 'object' || typeof shell.openPanel !== 'function') {
        notify('宿主没有 api.shell.openPanel（旧宿主）：无法打开「指标看板」面板。', 'warn')
        return
      }
      try {
        shell.openPanel(METRICS_PANEL_ID)
      } catch (error) {
        notify(
          `打开指标看板失败：${error instanceof Error ? error.message : String(error)}`,
          'warn',
        )
      }
    }

    /* ── Ribbon 页签与命令 ─────────────────────────────────────── */
    if (typeof api.registerRibbonTab === 'function') {
      disposers.push(api.registerRibbonTab(METRICS_TAB))
    } else {
      notify(
        '宿主没有 api.registerRibbonTab（旧宿主）：「指标」页签未注册；指标看板面板仍可用。',
        'warn',
      )
    }

    const commands = [
      {
        id: METRICS_COMMAND_IDS.dashboard,
        tab: METRICS_TAB.id,
        group: METRICS_GROUPS.dashboard.id,
        groupLabel: METRICS_GROUPS.dashboard.label,
        title: () => '指标看板',
        hint: '打开实时指标看板：总建面 / 计容 / 基底 / 建筑密度 / 容积率 FAR / 最高高度',
        order: 10,
        size: 'small',
        run: () => openDashboard(),
      },
      {
        id: METRICS_COMMAND_IDS.recompute,
        tab: METRICS_TAB.id,
        group: METRICS_GROUPS.compute.id,
        groupLabel: METRICS_GROUPS.compute.label,
        // M1 §4：命令标题带 KPI 摘要，状态变化时 refreshRibbon() 重算标题。
        title: () => `立即重算（${kpiSummary(live.getState())}）`,
        hint: '按当前网格与场地上下文立即重算一次（自动重算另有 300 ms 节流）',
        order: 20,
        size: 'small',
        run: () => {
          const state = live.recompute()
          const result = state.result
          if (result === null) {
            notify(`重算完成：${state.reason ?? '没有可核算的结果'}`, 'warn')
          } else {
            const far = result.site.far === null ? '未绑定用地' : formatFar(result.site.far)
            const density =
              result.site.density === null ? '未绑定用地' : formatPercent(result.site.density)
            notify(
              `重算完成：建筑 ${result.totals.buildingCount} 栋，总建面 ${result.totals.grossArea.toFixed(
                1,
              )} m²，计容 ${result.totals.countedArea.toFixed(1)} m²，FAR ${far}，密度 ${density}。`,
              'info',
            )
          }
          refreshRibbon()
        },
      },
      {
        id: METRICS_COMMAND_IDS.export,
        tab: METRICS_TAB.id,
        group: METRICS_GROUPS.compute.id,
        groupLabel: METRICS_GROUPS.compute.label,
        title: () => '导出指标表',
        hint: 'M2 提供：CSV / Markdown / HTML 经济技术指标表导出（M1 不生成文件）',
        order: 30,
        size: 'small',
        run: () => {
          // 不发假文件、不弹假下载框：M1 只说清楚什么时候会有。
          notify(
            '导出将在 M2 提供（ADR-0067 M2：指标快照比选 + CSV / Markdown / HTML 指标表导出）；' +
              'M1 不生成任何文件。',
            'info',
          )
        },
      },
    ]

    if (typeof api.registerRibbonCommand === 'function') {
      for (const command of commands) disposers.push(api.registerRibbonCommand(command))
    } else {
      notify(
        '宿主没有 api.registerRibbonCommand（旧宿主）：三条指标命令未注册；面板仍可用。',
        'warn',
      )
    }

    // 标题/状态灯是读结果的函数：每次重算后让功能区重新求值。
    const offLive = live.subscribe(() => refreshRibbon())

    /* ── 验收钩子（与 `__bioSite` / `__bioSunlight` 同约定） ───── */
    const win = typeof window !== 'undefined' ? window : null
    if (win !== null) {
      win[DEBUG_KEY] = {
        pluginId: PLUGIN_ID,
        tabId: METRICS_TAB.id,
        panelId: METRICS_PANEL_ID,
        styleId: METRICS_STYLE_ID,
        commandIds: Object.values(METRICS_COMMAND_IDS),
        // getter：验收在重算之后直接读，永远是最新一份（不是装配时的空壳）。
        get state() {
          return live.getState()
        },
        get lastResult() {
          return live.getState().result
        },
        recompute: () => live.recompute(),
        live,
      }
    }

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-metrics] 卸载贡献失败', error)
        }
      }
      offLive()
      live.dispose()
      if (win !== null && win[DEBUG_KEY] !== undefined) delete win[DEBUG_KEY]
    }
  },
}

export default plugin
