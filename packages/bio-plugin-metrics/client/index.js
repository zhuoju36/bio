/**
 * `@building-in-one/bio-plugin-metrics` 的客户端模块（ADR-0067 **M1 + M2**）。
 *
 * 注册的东西全部走宿主 facade（不 import `bio-ui`、不 import 其它插件）：
 *
 * | 贡献 | 内容 |
 * |---|---|
 * | Ribbon 页签 | `metrics`「指标」，`order: 93`（场地 92 之后、日照 95 之前） |
 * | 命令 | `metrics.dashboard`（打开看板）/ `metrics.recompute`（立即重算）/ `metrics.export`（导出 Markdown 指标表） |
 * | 面板 | `bio-plugin-metrics.dashboard`（汇总 / 分业态 / 约束 / 快照比选 / 导出 / 口径脚注） |
 * | 快照 | `createSnapshotStore()`：会话内 localStorage 快照（最多 10 个，不写文档、不进 undo） |
 * | AI 工具 | `metrics.get_kpis` / `diagnose_over_limit` / `save_snapshot` / `compare_snapshots` / `export_report` |
 * | 实时输入 | `api.viewport.onSceneMeshChange` + `api.services('site.context.v1')`，300 ms 节流合并重算 |
 * | 验收钩子 | `window.__bioMetrics = { state, lastResult, recompute, exportReport, snapshots }` |
 *
 * ## 数据链（一条，不例外）
 *
 * ```text
 * sceneMesh / 场地 context 变化 ──节流 300ms──> metrics-live.computeNow()
 *                                                     │  读 sceneMesh() + site.context.v1
 *                                                     ▼
 *                                             M0 引擎 computeMetrics()
 *                                                     │
 *              ┌──────────────────────────────────────┼──────────────────────────┐
 *              ▼                                      ▼                          ▼
 *      面板（metrics-dashboard）            功能区命令标题（FAR 2.60）   导出 / 快照 / AI 工具
 * ```
 *
 * 面板、命令标题、导出与五条 AI 工具读的是**同一个** `live.getState().result`：
 * 屏幕上的数与 `window.__bioMetrics.lastResult`、导出的报表不会出现两份口径，
 * 导出也**不重算**。
 *
 * ## 导出（M2 §4）
 *
 * `metrics.export` 命令真正生成并下载一份 **Markdown** 指标表（文件名带城市/日期）；
 * CSV / HTML 在「指标看板 → 导出」里选格式。没有 DOM / Blob / `URL.createObjectURL`
 * 的宿主（Node、旧宿主）**不假装下载成功**，`notify` 给可读原因；AI 工具
 * `metrics.export_report` 只回文本、不落盘。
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
 * - 没有 `api.tools`（旧宿主）：`metrics.*` AI 工具不注册，`notify` 说清楚，
 *   面板/命令/快照不受影响；
 * - 没有 `api.shell.openPanel`：命令给可读提示，不假装打开了面板；
 * - 没有 `localStorage`（Node/隐私模式）：保存快照给 `{ok:false, reason}`，面板
 *   提示行说明原因，**不静默丢**。
 */

import { MISSING_TEXT, formatFar, formatPercent } from './metrics/index.js'
import { createMetricsLive } from './metrics-live.js'
import { METRICS_PANEL_ID, createMetricsDashboardPanel } from './metrics-dashboard.js'
import { METRICS_STYLE_ID, METRICS_STYLES } from './metrics-styles.js'
import { createSnapshotStore } from './metrics-snapshots.js'
import { buildMetricsReport } from './metrics-report.js'
import { downloadReport } from './metrics-download.js'
import { METRICS_TOOL_NAMES, createMetricsClientTools } from './tools.js'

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

/** 指标看板：KPI 仪表盘。 */
const ICON_DASHBOARD = svg(
  '<path d="M4 17a8 8 0 1 1 16 0"/>' +
    '<path d="M12 17l4.2-5"/>' +
    '<circle cx="12" cy="17" r="1.2"/>' +
    '<path d="M4.5 17h2M17.5 17h2"/>',
)

/** 立即重算：双箭头循环（重算）。 */
const ICON_RECOMPUTE = svg(
  '<path d="M4 12a8 8 0 0 1 13.7-5.7L20 8"/>' +
    '<path d="M20 3v5h-5"/>' +
    '<path d="M20 12a8 8 0 0 1-13.7 5.7L4 16"/>' +
    '<path d="M4 21v-5h5"/>',
)

/** 导出指标表：表格 + 向右导出箭头。 */
const ICON_EXPORT = svg(
  '<rect x="3" y="4" width="11" height="16" rx="1"/>' +
    '<path d="M3 9h11M8 4v16"/>' +
    '<path d="M15 12h6M18 9l3 3-3 3"/>',
)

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
  output: Object.freeze({ id: 'metrics-output', label: () => '比选与导出' }),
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
 * 插件默认导出。`apply(api)` 返回卸载函数（撤销命令/面板/页签/工具/订阅，摘掉钩子）。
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

    /* ── 会话内快照存储（M2：localStorage，可按宿主注入） ──────── */
    const snapshots = createSnapshotStore()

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

    /* ── 导出（命令与验收钩子共用一条路径） ───────────────────── */
    const exportReport = (format = 'markdown') => {
      const state = live.getState()
      const result = state.result
      if (result === null) {
        return {
          ok: false,
          reason: `没有可导出的指标结果：${state.reason ?? '指标还没有算过'}`,
        }
      }
      // 导出内容与屏幕同一份 result（不重算）；把快照清单一起写进报表。
      const built = buildMetricsReport(result, {
        format,
        snapshots: snapshots.list(),
        meta: { cityName: state.site?.cityName ?? null },
      })
      if (built.ok !== true) return { ok: false, reason: built.reason }
      const outcome = downloadReport(built)
      if (outcome.ok !== true) return { ok: false, reason: outcome.reason, report: built }
      return {
        ok: true,
        fileName: built.fileName,
        format: built.format,
        bytes: built.bytes,
        text: built.text,
      }
    }

    /* ── 面板 ─────────────────────────────────────────────────── */
    if (typeof api.registerPanel === 'function') {
      disposers.push(
        api.registerPanel(
          createMetricsDashboardPanel({
            live,
            snapshots,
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
        hint: '打开实时指标看板：总建面 / 计容 / 基底 / 建筑密度 / 容积率 FAR / 最高高度 / 快照比选',
        icon: ICON_DASHBOARD,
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
        icon: ICON_RECOMPUTE,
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
        group: METRICS_GROUPS.output.id,
        groupLabel: METRICS_GROUPS.output.label,
        title: () => '导出指标表',
        hint: '导出经济技术指标表（默认 Markdown，文件名带城市与日期）；CSV / HTML 在「指标看板 → 导出」里选格式',
        icon: ICON_EXPORT,
        order: 30,
        size: 'small',
        run: () => {
          const outcome = exportReport('markdown')
          if (outcome.ok !== true) {
            // 没有 DOM/Blob（Node/旧宿主）时也说清楚"为什么没有文件"，不假装成功。
            notify(`导出指标表失败：${outcome.reason}`, 'warn')
            return
          }
          notify(
            `已导出 ${outcome.fileName}（Markdown，${outcome.bytes} 字节）；` +
              'CSV / HTML 在「指标看板 → 导出」里选格式。',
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

    /* ── AI 客户端工具（M2 §5）───────────────────────────────── */
    if (
      api.tools !== undefined &&
      api.tools !== null &&
      typeof api.tools.register === 'function'
    ) {
      const tools = createMetricsClientTools({ live, snapshots })
      for (const tool of tools) disposers.push(api.tools.register(tool))
    } else {
      notify(
        '宿主没有 api.tools（旧宿主）：metrics.* AI 工具未注册；面板、命令与快照不受影响。',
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
        toolNames: Object.values(METRICS_TOOL_NAMES),
        snapshotKey: snapshots.key,
        snapshots,
        // getter：验收在重算之后直接读，永远是最新一份（不是装配时的空壳）。
        get state() {
          return live.getState()
        },
        get lastResult() {
          return live.getState().result
        },
        recompute: () => live.recompute(),
        exportReport,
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
