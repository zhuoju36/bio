/**
 * `@building-in-one/bio-plugin-arch-mass` 的客户端模块（ADR-0066 **M1**）。
 *
 * 注册的东西全部走宿主 facade（不 import `bio-ui`、不 import 其它插件）：
 *
 * | 贡献 | 内容 |
 * |---|---|
 * | Ribbon 页签 | `mass`「体块」，`order: 91`（变换 90 之后、场地 92 之前） |
 * | 命令 | `mass.levels` / `mass.buildings` / `mass.grids` / `mass.sync` |
 * | 面板 | `bio-plugin-arch-mass.panel`（标高 / 体块标注 / 轴网 + 摘要） |
 * | 场景 provider | 标高线 + 正交轴网 + 派生楼板线（M0 切片） |
 * | AI 工具 | `arch_mass.get_context` / `set_levels` / `assign_building` / `compute_floor_areas` / `shape_coefficient` / `set_wwr` |
 * | 只读服务 | `arch-mass.context.v1`（`{get, subscribe, getFloorAreas}`；文档变化或逐层面积缓存更新后推送） |
 *
 * ## 装配顺序与降级
 *
 * facade 上的 `api.viewport` / `api.registerPanel` / `api.registerRibbonTab` /
 * `api.registerRibbonCommand` / `api.services` 都是**可选**契约（旧宿主可能没有），
 * 每一种缺失都 `api.notify` 一次可读原因并继续注册其余能力——不装出一个
 * "点了没反应"的按钮，也不让旧宿主因为缺一个 API 就整体装配失败。
 *
 * 唯一的硬前置是 `fetch`：没有它连文档都读不到，面板与命令都没有意义，
 * 因此如实提示并直接返回空卸载函数（与场地插件同口径）。
 *
 * ## 服务联动（不轮询）
 *
 * ```text
 * 面板/命令写文档 ──> document-store 写成功 ──> emit ──> arch-mass.context.v1 订阅方
 *                                                └──> 叠加层节流重建
 * ```
 *
 * **启动读成功也通知一次**（订阅方第一次拿到文档语义的时机）。外部改文档不会
 * 自动推送；`mass.sync` 命令显式重读。
 *
 * ## M2 增补（ADR-0066 最后一个里程碑）
 *
 * - 窗墙比按朝向 / 立面分段（`BuildingSpec.wwrByOrientation` / `facades`）；
 * - 面板「立面 / 窗墙比」与「体形系数」两段；
 * - `arch_mass.*` 六条 AI 工具（`api.tools.register`）；
 * - `arch-mass.context.v1` 增加 **`getFloorAreas()` 同步缓存**（M1 叠加层已算过
 *   切片，这里复用；没有缓存返回 `null`），指标插件只读该服务，**不 import 本插件**。
 *
 * 半透明表皮仍未做（不属于 M2 验收）。
 */

import {
  DOC_CONTEXT_SERVICE_ID,
  DOC_STORE_KEY,
  createDocumentStore,
} from './semantics/document-store.js'
import { createFloorAreaCache } from './mass-floor-cache.js'
import { createMassPanel, MASS_PANEL_ID } from './mass-panel.js'
import { createMassSceneProvider, MASS_SCENE_PROVIDER_ID } from './mass-overlay.js'
import { createMassState, MASS_SECTIONS } from './mass-state.js'
import { createArchMassClientTools, ARCH_MASS_TOOL_NAMES } from './tools.js'
import { MASS_STYLES, MASS_STYLE_ID } from './styles.js'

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

/** 标高：基准线 + 倒三角标高符号（建筑制图的标高记号）。 */
const ICON_LEVELS = svg(
  '<path d="M3 19h18"/>' +
    '<path d="M8 9h8l-4 10z"/>',
)

/** 体块标注：建筑体块 + 标签牌。 */
const ICON_BUILDINGS = svg(
  '<path d="M3 20V9l5-3 5 3v11z"/>' +
    '<path d="M13 13h8v5h-8l-2-2.5z"/>' +
    '<circle cx="17" cy="15.5" r="0.9"/>',
)

/** 轴网：正交轴线 + 轴号圆圈。 */
const ICON_GRIDS = svg(
  '<path d="M5 6v14M11 6v14M17 6v14M3 11h18M3 17h18"/>' +
    '<circle cx="5" cy="4" r="1.5"/>' +
    '<circle cx="11" cy="4" r="1.5"/>' +
    '<circle cx="17" cy="4" r="1.5"/>',
)

/** 重新读取文档：文档 + 环形重读箭头。 */
const ICON_SYNC = svg(
  '<path d="M5 3h8l5 5v13H5z"/>' +
    '<path d="M13 3v5h5"/>' +
    '<path d="M14.7 15.5a3.2 3.2 0 1 1-1.08-2.4"/>' +
    '<path d="M14.7 12.3v2h-2"/>',
)

/** 插件 id（与 profile 清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-arch-mass'

export {
  DOC_CONTEXT_SERVICE_ID,
  DOC_STORE_KEY,
  MASS_PANEL_ID,
  MASS_SCENE_PROVIDER_ID,
  ARCH_MASS_TOOL_NAMES,
}

/** 「体块」页签描述；`order: 91` 是 ADR-0066 §4 的产品位次。 */
export const MASS_TAB = Object.freeze({
  id: 'mass',
  title: () => '体块',
  order: 91,
  empty: {
    title: () => '暂无可用体块命令',
    hint: () => '当前宿主没有功能区命令 API；体块面板仍可打开。',
  },
})

/** 功能区分组（稳定 id；标题是函数，便于将来接 i18n）。 */
export const MASS_GROUPS = Object.freeze({
  levels: Object.freeze({ id: 'mass-levels', label: () => '标高' }),
  buildings: Object.freeze({ id: 'mass-buildings', label: () => '体块标注' }),
  grids: Object.freeze({ id: 'mass-grids', label: () => '轴网' }),
})

/** 命令 id（验收/测试按它取按钮）。 */
export const MASS_COMMAND_IDS = Object.freeze({
  levels: 'mass.levels',
  buildings: 'mass.buildings',
  grids: 'mass.grids',
  sync: 'mass.sync',
})

/** 真机验收钩子的全局键（与 `__bioSite` / `__bioMetrics` 同一约定）。 */
const DEBUG_KEY = '__bioArchMass'

/** 一条可读的文档语义摘要（命令提示用）。 */
function describeDocStore(value) {
  if (value === null || typeof value !== 'object') {
    return `文档还没有体块语义（${DOC_STORE_KEY}）`
  }
  const levelCount = Array.isArray(value.levels?.levels) ? value.levels.levels.length : 0
  const buildingCount =
    value.buildings !== null && typeof value.buildings === 'object'
      ? Object.keys(value.buildings).length
      : 0
  const xCount = Array.isArray(value.grids?.x?.values) ? value.grids.x.values.length : 0
  const yCount = Array.isArray(value.grids?.y?.values) ? value.grids.y.values.length : 0
  return `标高 ${levelCount} 层 / 单体 ${buildingCount} 个 / 轴网 X ${xCount} · Y ${yCount}`
}

/**
 * 插件默认导出。`apply(api)` 返回卸载函数（撤销命令/面板/provider/服务）。
 */
const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object') {
      throw new Error('bio-plugin-arch-mass: host facade must be an object')
    }
    const notify = (message, kind) => {
      if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
    }
    const openPanel = () => {
      if (
        api.shell !== null &&
        typeof api.shell === 'object' &&
        typeof api.shell.openPanel === 'function'
      ) {
        try {
          api.shell.openPanel(MASS_PANEL_ID)
        } catch (error) {
          notify(
            `打开体块面板失败：${error instanceof Error ? error.message : String(error)}`,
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
        '当前运行环境没有 fetch：体块插件无法读写文档级语义（bio.arch-mass.doc.v1），面板与命令未注册。',
        'error',
      )
      return () => {}
    }

    const store = createDocumentStore({ fetch: fetchImpl, notify })
    const state = createMassState()
    const disposers = []

    /* ── 只读服务的订阅方与逐层面积缓存 ──────────────────────────
     *
     * `arch-mass.context.v1` 的订阅者有两类触发源：
     *  1. 文档读/写成功（store 的 emit）；
     *  2. 逐层面积同步缓存更新（M1 叠加层每轮重建后写入）。
     * 两类都广播**当前文档快照**，让指标插件在切片缓存刚就绪时也能重算一次。
     */
    const serviceListeners = new Set()
    function broadcastService() {
      const value = store.get()
      for (const deliver of [...serviceListeners]) {
        try {
          deliver(value)
        } catch (error) {
          console.error('[bio-plugin-arch-mass] arch-mass.context.v1 订阅方抛错：', error)
        }
      }
    }
    const floorAreas = createFloorAreaCache({ onChange: () => broadcastService() })
    const offStoreBroadcast = store.subscribe(() => broadcastService())

    /* ── 服务注册表（可选，旧宿主可以没有） ────────────────────── */
    const services = api.services
    const canProvideService =
      services !== undefined &&
      services !== null &&
      typeof services.provide === 'function'
    if (!canProvideService) {
      notify(
        '宿主没有 api.services（旧宿主）：体块插件无法发布 ArchMassContext 只读服务；' +
          '面板与命令仍可使用，但其它订阅方拿不到体块语义。',
        'warn',
      )
    }

    /* ── 场景 provider ─────────────────────────────────────────── */
    const viewport =
      api.viewport !== null && typeof api.viewport === 'object' ? api.viewport : null
    const canRegisterProvider =
      viewport !== null && typeof viewport.registerSceneProvider === 'function'
    const provider = createMassSceneProvider({
      store,
      state,
      viewport: canRegisterProvider ? viewport : null,
      floorAreas,
    })
    if (canRegisterProvider) {
      disposers.push(viewport.registerSceneProvider(provider))
    } else if (viewport === null) {
      notify(
        '宿主没有 api.viewport：标高线、轴网与楼板线不会出现在视口里；体块语义仍可写回文档。',
        'warn',
      )
    } else {
      notify(
        'api.viewport 没有 registerSceneProvider：标高线、轴网与楼板线不会出现在视口里。',
        'warn',
      )
    }

    /* ── 面板 ─────────────────────────────────────────────────── */
    if (typeof api.registerPanel === 'function') {
      disposers.push(
        api.registerPanel(
          createMassPanel({
            store,
            state,
            viewport: canRegisterProvider ? viewport : null,
            injectStylesOnce:
              typeof api.injectStylesOnce === 'function' ? api.injectStylesOnce : null,
            styles: MASS_STYLES,
            notify,
          }),
        ),
      )
    } else {
      notify('宿主没有 api.registerPanel（旧宿主）：「体块」面板未注册。', 'warn')
    }

    /* ── 启动读：恢复控件 + 预热服务快照（成功即通知订阅方） ───── */
    void store.readDocStore().then((result) => {
      if (result.ok === true) return
      // 坏 JSON 需要可诊断，但不能在首屏把"还没配置"当成错误弹给用户。
      console.warn(
        `[bio-plugin-arch-mass] 启动读取文档体块语义失败：${result.message ?? result.reason ?? '未知原因'}`,
      )
    })

    /* ── arch_mass.* AI 工具（M2 §3）───────────────────────────── */
    if (
      api.tools !== undefined &&
      api.tools !== null &&
      typeof api.tools.register === 'function'
    ) {
      const tools = createArchMassClientTools({ store, viewport, state })
      for (const tool of tools) disposers.push(api.tools.register(tool))
    } else {
      notify(
        '宿主没有 api.tools（旧宿主）：arch_mass.* AI 工具未注册；面板、叠加层与服务不受影响。',
        'warn',
      )
    }

    /* ── Ribbon 页签与命令 ─────────────────────────────────────── */
    if (typeof api.registerRibbonTab === 'function') {
      disposers.push(api.registerRibbonTab(MASS_TAB))
    } else {
      notify(
        '宿主没有 api.registerRibbonTab（旧宿主）：「体块」页签未注册；体块面板仍可用。',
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
        id: MASS_COMMAND_IDS.levels,
        tab: MASS_TAB.id,
        group: MASS_GROUPS.levels.id,
        groupLabel: MASS_GROUPS.levels.label,
        title: () => '标高管理',
        hint: '打开体块面板的标高层：增删楼层、改底标高/层高（mm），视口标高线跟随',
        icon: ICON_LEVELS,
        order: 10,
        size: 'small',
        run: () => openSection(MASS_SECTIONS.levels),
      },
      {
        id: MASS_COMMAND_IDS.buildings,
        tab: MASS_TAB.id,
        group: MASS_GROUPS.buildings.id,
        groupLabel: MASS_GROUPS.buildings.label,
        title: () => '体块标注',
        hint: '把场景里的一个 body 标注为建筑体块：业态/计容/窗墙比/是否逐层切片',
        icon: ICON_BUILDINGS,
        order: 20,
        size: 'small',
        run: () => openSection(MASS_SECTIONS.buildings),
      },
      {
        id: MASS_COMMAND_IDS.grids,
        tab: MASS_TAB.id,
        group: MASS_GROUPS.grids.id,
        groupLabel: MASS_GROUPS.grids.label,
        title: () => '轴网',
        hint: '设置 X / Y 正交轴线坐标（mm），视口叠加正交轴网',
        icon: ICON_GRIDS,
        order: 30,
        size: 'small',
        run: () => openSection(MASS_SECTIONS.grids),
      },
      {
        id: MASS_COMMAND_IDS.sync,
        tab: MASS_TAB.id,
        group: MASS_GROUPS.levels.id,
        groupLabel: MASS_GROUPS.levels.label,
        title: () => '重新读取文档',
        hint: '丢掉会话缓存，重新 GET 文档里的体块语义（不写文档）',
        icon: ICON_SYNC,
        order: 40,
        size: 'small',
        run: () => {
          void store.readDocStore().then((result) => {
            if (result.ok !== true) {
              notify(result.message ?? result.reason ?? '重新读取文档失败', 'warn')
              return
            }
            notify(`已重新读取文档体块语义：${describeDocStore(result.value)}`, 'info')
          })
        },
      },
    ]

    if (typeof api.registerRibbonCommand === 'function') {
      for (const command of commands) disposers.push(api.registerRibbonCommand(command))
    } else {
      notify(
        '宿主没有 api.registerRibbonCommand（旧宿主）：四条体块命令未注册；面板仍可用。',
        'warn',
      )
    }

    /* ── 只读服务 `arch-mass.context.v1` ──────────────────────── */
    const service = Object.freeze({
      /**
       * 当前文档语义快照（可能过时；外部改动不推送，`mass.sync` 显式重读）。
       *
       * @returns {object | null}
       */
      get() {
        return store.get()
      },

      /**
       * 逐层面积**同步缓存**（M2 新增）：
       * `[{bodyId, levels:[{levelId, name, areaM2, ok, reason?}]}] | null`。
       *
       * - 数据与单位：`areaM2` 是 **m²**；层表单位 mm；
       * - `null` = 叠加层还没跑过切片 / 场景无网格 / 文档无层表 / 超过性能阈值；
       *   消费方（指标插件）必须回退 AABB 估算并如实标 `exact:false`；
       * - 同步返回，**不现场计算**：M1 叠加层已经算过环线，这里只读缓存。
       *
       * @returns {Array<object> | null}
       */
      getFloorAreas() {
        return floorAreas.get()
      },

      /** 订阅文档快照变化（订阅时立即回调一次当前值）。 */
      subscribe(listener) {
        if (typeof listener !== 'function') {
          throw new TypeError('arch-mass.context.v1 subscribe(listener) 需要函数')
        }
        let closed = false
        const deliver = (value) => {
          if (closed) return
          try {
            listener(value)
          } catch (error) {
            console.error('[bio-plugin-arch-mass] arch-mass.context.v1 订阅方抛错：', error)
          }
        }
        // 与 PluginServices 同口径：订阅时立即回调一次当前值。
        deliver(store.get())
        serviceListeners.add(deliver)
        return () => {
          if (closed) return
          closed = true
          serviceListeners.delete(deliver)
        }
      },
    })

    let disposeService = null
    if (canProvideService) {
      try {
        disposeService = services.provide(DOC_CONTEXT_SERVICE_ID, service)
      } catch (error) {
        notify(
          `体块插件发布 ${DOC_CONTEXT_SERVICE_ID} 失败：${
            error instanceof Error ? error.message : String(error)
          }`,
          'error',
        )
      }
    }

    const win = typeof window !== 'undefined' ? window : null
    if (win !== null) {
      win[DEBUG_KEY] = {
        pluginId: PLUGIN_ID,
        panelId: MASS_PANEL_ID,
        providerId: MASS_SCENE_PROVIDER_ID,
        serviceId: DOC_CONTEXT_SERVICE_ID,
        styleId: MASS_STYLE_ID,
        commandIds: Object.values(MASS_COMMAND_IDS),
        store,
        state,
        provider,
        service,
        floorAreas,
        toolNames: Object.values(ARCH_MASS_TOOL_NAMES),
      }
    }

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-arch-mass] 卸载贡献失败', error)
        }
      }
      if (typeof disposeService === 'function') {
        try {
          disposeService()
        } catch (error) {
          console.error('[bio-plugin-arch-mass] 撤销 ArchMassContext 服务失败', error)
        }
      }
      // 宿主 remove 会 dispose provider；未 attach 时没人替它释放，这里兜底。
      try {
        provider.dispose()
      } catch (error) {
        console.error('[bio-plugin-arch-mass] 释放体块场景 provider 失败', error)
      }
      offStoreBroadcast()
      serviceListeners.clear()
      floorAreas.clear()
      store.dispose()
      state.dispose()
      if (win !== null && win[DEBUG_KEY] !== undefined) delete win[DEBUG_KEY]
    }
  },
}

export default plugin
