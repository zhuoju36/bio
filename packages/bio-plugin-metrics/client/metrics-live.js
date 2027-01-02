/**
 * 实时核算控制器（ADR-0067 **M1 §4**：节流 300 ms 合并重算）。
 *
 * 数据链（全部走宿主 facade，不 import 其它插件）：
 *
 * ```text
 * api.viewport.onSceneMeshChange ─┐
 *                                 ├─ request() ──300ms 尾沿合并──> computeNow()
 * api.services('site.context.v1') ┤                                 │
 * api.services('arch-mass.context.v1') ┘                            ▼
 *                    │                         读 sceneMesh() + 两个服务
 *                    │                                   │
 *                    │                                   ▼
 *                    │                 逐层面积（arch-mass getFloorAreas）优先，
 *                    │                 否则回退 AABB 估算 → computeMetrics()
 *                    ▼                                   │
 *                                  state.result（面板/功能区/验收钩子）
 * ```
 *
 * ## 逐层面积优先（M2 联调）
 *
 * 每次重算都先 `api.services.get('arch-mass.context.v1')` 取服务对象，再读
 * `getFloorAreas()`：有正面积层就替换 AABB 估算（`method:'sliced'`、引擎
 * `methods.exact:true`）；服务缺失 / 缓存为 null / 该体块 `enableLevels:false`
 * 则**逐体块回退** AABB 估算，并在 `warnings` 里写明原因（`exact:false`）。
 *
 * ## 节流口径
 *
 * - **首次变化**开启一个 300 ms 的窗口，窗口结束（尾沿）执行**一次**重算；
 *   - 窗口内的后续变化**只合并、不叠加**：`request()` 发现已有 pending 就直接
 *     返回，既不重复计时也不排队第二次重算；
 * - 重算读取的是**执行那一刻**的最新快照，所以"拖动体块连续发事件"只会得到
 *   一次跟手的结果，而不是一串中间值；
 * - 单次延迟上界 = `throttleMs`（默认 300 ms），远小于 ADR 的"1 秒内刷新"
 *   验收线（测试用真实计时钉住）；
 * - `recompute()`（Ribbon 命令 / 验收钩子）**立即**执行并取消 pending，
 *   不让"手动重算 + 已排队的自动重算"算两次。
 *
 * `requestAnimationFrame` 不是必需：宿主也可能在没有渲染循环（后台标签页、
 * Node 测试）时触发变化，`setTimeout` 尾沿是两种环境都确定的一条路径。定时器
 * 可注入（`options.setTimeout` / `options.clearTimeout`），所以单测不需要真的
 * 等 300 ms 也能断言合并次数，而"1 秒内"用真实定时器实测。
 *
 * ## 生命周期（面板关闭 / 插件卸载）
 *
 * - **创建即挂订阅**（`onSceneMeshChange` + `site.context.v1`）：验收钩子
 *   `window.__bioMetrics.recompute()` 在面板没打开时也要能读到场地上下文；
 *   订阅本身不贵，而"算不算"由 `active` 决定——没有消费者时 `request()`
 *   只计数、不排定时器（关着面板拖体块不烧 CPU）；
 * - `activate()`（面板挂载）：确保订阅在位并**立即**重算一次——面板一打开
 *   就有数，不用先等 300 ms；
 * - `deactivate()`（面板卸载）：取消 pending 定时器并**退订**两个来源，之后
 *   再有变化也不会算；
 * - `dispose()`（插件卸载）：等价于 deactivate + 标记终态 + 清空监听方，幂等。
 *
 * 订阅是**幂等**的：重复 attach/activate 不会订阅两次，deactivate 之后再
 * activate 会重新订阅（宿主面板可能换位置重建）。
 *
 * ## 不显示 0 假值
 *
 * 没有视口 / `sceneMesh()` 返回 null / `meshes` 为空 / 全部 body 退化被跳过 →
 * `status` 分别是 `no-viewport` / `no-mesh` / `no-mesh` / `no-mesh`，
 * **`result` 为 null**，面板据此显示"视口未就绪 / 无网格"而不是一排 0。
 * 只有真的算出结果（至少一个建筑）才进入 `ready`。
 *
 * 纯 JS：不碰 DOM、不 import three、不发请求；格式与口径全部来自 M0 引擎。
 */

import { t } from './i18n.js'
import { computeMetrics } from './metrics/index.js'
import {
  buildingsFromSceneMesh,
  siteInputFromContext,
  SITE_SOURCE_NONE,
  SITE_SOURCE_SERVICE,
} from './metrics-input.js'
import {
  FLOOR_AREA_SOURCE_AABB,
  METRICS_MASS_SERVICE_ID,
  applyMassContext,
  readMassInputs,
  readMassService,
} from './metrics-mass.js'

/** 节流窗口（ms）：ADR-0067 M1 §4 的 300 ms。 */
export const METRICS_THROTTLE_MS = 300

/** 场地只读服务 id（与 `bio-plugin-site` 的 `SITE_CONTEXT_SERVICE_ID` 一致）。 */
export const METRICS_SITE_SERVICE_ID = 'site.context.v1'

/** 还没有算过（插件刚装配、面板还没挂载）。 */
export const METRICS_STATUS_IDLE = 'idle'

/** 算出了结果（至少一个建筑）。 */
export const METRICS_STATUS_READY = 'ready'

/** 没有可用的三维视口（宿主没有 `api.viewport`，或它没有 `sceneMesh()`）。 */
export const METRICS_STATUS_NO_VIEWPORT = 'no-viewport'

/** 有视口但没有网格 / 网格里没有可用建筑。 */
export const METRICS_STATUS_NO_MESH = 'no-mesh'

/** 读取或核算失败（视口抛错、快照结构非法）。 */
export const METRICS_STATUS_ERROR = 'error'

/**
 * `site.context.v1` 里的城市名——**只用于报表标题/文件名**（ADR-0067 M2）。
 *
 * 取不到就是 `null`（报表写「未指定城市」），不从经纬度反推城市、不猜。
 *
 * @param {unknown} context 场地上下文（或 null）
 * @returns {string | null}
 */
function cityNameOfContext(context) {
  if (context === null || typeof context !== 'object' || Array.isArray(context)) return null
  const location = context.location
  if (location === null || typeof location !== 'object' || Array.isArray(location)) return null
  const name = location.cityName
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : null
}

/**
 * 创建实时核算控制器。
 *
 * @param {{
 *   viewport?: object | null,
 *   services?: object | null,
 *   notify?: ((message: string, kind?: string) => void) | null,
 *   throttleMs?: number,
 *   referenceFloorHeight?: number,
 *   setTimeout?: (handler: () => void, ms: number) => unknown,
 *   clearTimeout?: (handle: unknown) => void,
 *   now?: () => number,
 * }} [options]
 */
export function createMetricsLive(options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  const viewport =
    settings.viewport !== null && typeof settings.viewport === 'object' ? settings.viewport : null
  const services =
    settings.services !== null && typeof settings.services === 'object'
      ? settings.services
      : null
  const notify =
    typeof settings.notify === 'function' ? settings.notify : () => {}
  const throttleMs =
    Number.isFinite(settings.throttleMs) && settings.throttleMs >= 0
      ? settings.throttleMs
      : METRICS_THROTTLE_MS
  const setTimeoutImpl =
    typeof settings.setTimeout === 'function'
      ? settings.setTimeout
      : (handler, ms) => setTimeout(handler, ms)
  const clearTimeoutImpl =
    typeof settings.clearTimeout === 'function'
      ? settings.clearTimeout
      : (handle) => clearTimeout(handle)
  const now = typeof settings.now === 'function' ? settings.now : () => Date.now()
  const referenceFloorHeight = settings.referenceFloorHeight

  const listeners = new Set()
  /** 场地上下文（`site.context.v1` 的最新值；没发布过是 null）。 */
  let siteContext = null
  /** arch-mass 服务对象（`arch-mass.context.v1`；没发布过是 null）。 */
  let massServiceValue = null
  let state = blankState()
  let disposed = false
  let active = false
  let timer = null
  let sceneOff = null
  let siteOff = null
  let massOff = null
  let massServiceOff = null
  let sourcesAttached = false
  let requestCount = 0
  let rejectedWhileInactive = 0

  function blankState() {
    return {
      status: METRICS_STATUS_IDLE,
      /** 引擎结果（`computeMetrics` 的 `{ok:true}` 产物）；没有结果时 null。 */
      result: null,
      /** 不可用原因（面板顶部提示；`ready` 时为 null）。 */
      reason: null,
      /** 全部可读 warning（采集跳过的 body + 场地坏值 + 引擎超限/warnings）。 */
      warnings: [],
      /** 只来自采集层（body 退化 / 场地坏值）的 warning，面板可单独标"输入"段。 */
      inputWarnings: [],
      /** 净用地状态（面板脚注"净用地来源：场地 / 未绑定"）。 */
      site: describeSite(),
      meshCount: 0,
      skippedCount: 0,
      buildingCount: 0,
      /** 引擎口径对象（`footprintUnion` / `hasEstimated` / `exact`）；没算过是 null。 */
      methods: null,
      /** 基底口径：M1 恒为包围盒（逐层面积来自 arch-mass 时仍然如此）。 */
      footprintMethod: 'aabb-bbox',
      /** 面积来源：'arch-mass'（逐层切片）/ 'aabb-bbox'（估算回退）/ null（没算）。 */
      floorAreaSource: null,
      /** 是否发布了 arch-mass.context.v1（服务在 = true）。 */
      massContextAvailable: false,
      /** 逐层面积不可用的可读原因（服务缺失 / getFloorAreas 返回 null）。 */
      massReason: null,
      /** 用了逐层切片的体块数 / 回退估算的体块数。 */
      slicedBuildingCount: 0,
      estimatedBuildingCount: 0,
      computeCount: 0,
      lastComputedAt: null,
      /** 每次状态变化 +1（面板/验收可据此判断"要不要重画"）。 */
      revision: 0,
    }
  }

  /** 净用地来源描述（不依赖是否算过，脚注任何时候都能读）。 */
  function describeSite() {
    const read = siteInputFromContext(siteContext)
    return {
      bound: read.bound,
      netArea: read.bound ? read.site.netArea : null,
      source: read.bound ? SITE_SOURCE_SERVICE : SITE_SOURCE_NONE,
      hasServices: services !== null,
      serviceId: METRICS_SITE_SERVICE_ID,
      // 城市只用于**报表标题**（ADR-0067 M2：导出文件名带城市）；缺失时 null，
      // 面板/报表写「未指定城市」，不猜。
      cityName: cityNameOfContext(siteContext),
    }
  }

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch (error) {
        console.error('[bio-plugin-metrics] 状态订阅方抛错：', error)
      }
    }
  }

  function apply(patch) {
    state = { ...state, ...patch, revision: state.revision + 1 }
    emit()
    return state
  }

  /* ── 读取输入 ─────────────────────────────────────────────────── */

  /** 读视口快照；区分"没有视口" / "没有网格" / "读失败"（都不伪装成空场景）。 */
  function readSnapshot() {
    if (viewport === null || typeof viewport.sceneMesh !== 'function') {
      return {
        ok: false,
        status: METRICS_STATUS_NO_VIEWPORT,
        reason:
          t('metrics.3d-viewport-not-ready-host-has-no-api-viewport') +
          t('metrics.zero-values-are-not-shown-as-metrics'),
      }
    }
    let snapshot
    try {
      snapshot = viewport.sceneMesh()
    } catch (error) {
      return {
        ok: false,
        status: METRICS_STATUS_ERROR,
        reason: t('metrics.failed-to-read-the-viewport-mesh-0', { 0: error instanceof Error ? error.message : String(error) }),
      }
    }
    if (snapshot === null || snapshot === undefined) {
      return {
        ok: false,
        status: METRICS_STATUS_NO_MESH,
        reason: t('metrics.the-viewport-has-no-mesh-snapshot-yet-scenemesh'),
      }
    }
    return { ok: true, snapshot }
  }

  /**
   * 同步重算一次（取消已排队的自动重算，保证不重复计算）。
   *
   * @returns 最新状态快照
   */
  function computeNow() {
    cancelPending()
    if (disposed) return state
    const at = now()
    const computeCount = state.computeCount + 1

    const read = readSnapshot()
    if (!read.ok) {
      return apply({
        status: read.status,
        result: null,
        reason: read.reason,
        warnings: [],
        inputWarnings: [],
        meshCount: 0,
        skippedCount: 0,
        buildingCount: 0,
        methods: null,
        floorAreaSource: null,
        massContextAvailable: false,
        massReason: null,
        slicedBuildingCount: 0,
        estimatedBuildingCount: 0,
        computeCount,
        lastComputedAt: at,
        site: describeSite(),
      })
    }

    const parsed = buildingsFromSceneMesh(read.snapshot)
    if (parsed.ok !== true) {
      return apply({
        status: METRICS_STATUS_ERROR,
        result: null,
        reason: parsed.reason,
        warnings: [],
        inputWarnings: [],
        meshCount: 0,
        skippedCount: 0,
        buildingCount: 0,
        methods: null,
        floorAreaSource: null,
        massContextAvailable: false,
        massReason: null,
        slicedBuildingCount: 0,
        estimatedBuildingCount: 0,
        computeCount,
        lastComputedAt: at,
        site: describeSite(),
      })
    }

    const mass = readMassInputs(readMassService(services))
    const massApplied = applyMassContext(parsed.buildings, mass)
    const siteRead = siteInputFromContext(siteContext)
    const site = describeSite()
    const inputWarnings = [...parsed.warnings, ...massApplied.warnings, ...siteRead.warnings]
    const massPatch = {
      floorAreaSource: massApplied.source,
      massContextAvailable: mass.contextAvailable,
      massReason: mass.floorAreasReason ?? mass.reason ?? null,
      slicedBuildingCount: massApplied.slicedBodyIds.length,
      estimatedBuildingCount: massApplied.estimatedBodyIds.length,
    }

    if (parsed.buildings.length === 0) {
      // 没有建筑 → 引擎会给出全 0；那会被读成"指标是 0"，所以这里停在
      // no-mesh 并显式说明。空场景 / 全退化是两种不同的原因。
      const reason =
        parsed.meshCount === 0
          ? t('metrics.the-viewport-has-no-mesh-scenemesh-meshes-is')
          : t('metrics.no-usable-buildings-in-the-mesh-0-1-degenerate', { 0: parsed.skippedCount, 1: parsed.meshCount }) +
            t('metrics.zero-values-are-not-shown-as-metrics')
      return apply({
        status: METRICS_STATUS_NO_MESH,
        result: null,
        reason,
        warnings: inputWarnings,
        inputWarnings: parsed.warnings,
        meshCount: parsed.meshCount,
        skippedCount: parsed.skippedCount,
        buildingCount: 0,
        methods: null,
        ...massPatch,
        computeCount,
        lastComputedAt: at,
        site,
      })
    }

    const engineInput = { buildings: massApplied.buildings, site: siteRead.site }
    if (referenceFloorHeight !== undefined) {
      engineInput.referenceFloorHeight = referenceFloorHeight
    }
    const computed = computeMetrics(engineInput)
    if (computed.ok !== true) {
      return apply({
        status: METRICS_STATUS_ERROR,
        result: null,
        reason: computed.reason,
        warnings: inputWarnings,
        inputWarnings: parsed.warnings,
        meshCount: parsed.meshCount,
        skippedCount: parsed.skippedCount,
        buildingCount: 0,
        methods: null,
        ...massPatch,
        computeCount,
        lastComputedAt: at,
        site,
      })
    }

    // 口径字段随结果一起走：报表/快照/AI 工具读同一份 methods。
    computed.methods = { ...computed.methods, floorAreaSource: massApplied.source }
    return apply({
      status: METRICS_STATUS_READY,
      result: computed,
      reason: null,
      warnings: [...inputWarnings, ...computed.warnings],
      inputWarnings: [...parsed.warnings, ...massApplied.warnings],
      meshCount: parsed.meshCount,
      skippedCount: parsed.skippedCount,
      buildingCount: massApplied.buildings.length,
      methods: computed.methods,
      ...massPatch,
      computeCount,
      lastComputedAt: at,
      site,
    })
  }

  /* ── 节流 ─────────────────────────────────────────────────────── */

  function cancelPending() {
    if (timer === null) return
    try {
      clearTimeoutImpl(timer)
    } catch (error) {
      console.error('[bio-plugin-metrics] 取消 pending 重算失败', error)
    }
    timer = null
  }

  /**
   * 请求一次**合并后的**重算（尾沿 300 ms）。
   *
   * 已经有 pending 时直接返回：不叠加定时器，也不排队第二次重算——下一次
   * 执行读的是那一刻的最新快照，中间态不会被算出来。
   */
  function request() {
    if (disposed) return
    if (!active) {
      // 面板没打开（没有消费者）：只记次数，不排 CPU。面板 activate() 时
      // 会立刻重算一次，所以"关着面板拖体块"不会丢结果。
      rejectedWhileInactive += 1
      return
    }
    requestCount += 1
    if (timer !== null) return
    timer = setTimeoutImpl(() => {
      timer = null
      if (disposed) return
      computeNow()
    }, throttleMs)
  }

  /* ── 订阅 ─────────────────────────────────────────────────────── */

  function handleSceneChange() {
    request()
  }

  /**
   * `site.context.v1` 的发布值是**只读服务对象**（`{get(), subscribe()}`，见
   * ADR-0065 §2），不是 context 本身。早先版本把服务对象直接当 context 用，
   * 结果 netArea 永远读不到（真机验收发现）。这里统一归一化：
   *  - 服务对象：立刻 `get()` 取当前值，并订阅它的变更（场地写成功后推送）；
   *  - 普通对象：直接当 context（兼容只发布快照的宿主）。
   */
  let siteServiceOff = null
  let siteServiceValue = null
  function applySiteValue(value) {
    if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
      if (value !== siteServiceValue) {
        if (typeof siteServiceOff === 'function') {
          try { siteServiceOff() } catch { /* 退订失败不影响取值 */ }
          siteServiceOff = null
        }
        siteServiceValue = value
        if (typeof value.subscribe === 'function') {
          try {
            siteServiceOff = value.subscribe((next) => {
              siteContext = next !== null && typeof next === 'object' ? next : null
              request()
            })
          } catch {
            siteServiceOff = null
          }
        }
      }
      let context = null
      try { context = value.get() } catch { context = null }
      siteContext = context !== null && typeof context === 'object' ? context : null
      return
    }
    siteServiceValue = null
    siteContext = value !== null && typeof value === 'object' ? value : null
  }

  /**
   * `arch-mass.context.v1` 的发布值有两种形状：服务对象（`{get, subscribe,
   * getFloorAreas}`）或普通快照。服务对象要**订阅它自己的变更**（文档写成功 /
   * 逐层面积缓存更新），否则指标插件会一直停在"服务刚发布时的旧面积"。
   */
  function applyMassValue(value) {
    if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
      if (value !== massServiceValue) {
        if (typeof massServiceOff === 'function') {
          try { massServiceOff() } catch { /* 退订失败不影响取值 */ }
          massServiceOff = null
        }
        massServiceValue = value
        if (typeof value.subscribe === 'function') {
          try {
            massServiceOff = value.subscribe(() => request())
          } catch {
            massServiceOff = null
          }
        }
      }
      return
    }
    if (typeof massServiceOff === 'function') {
      try { massServiceOff() } catch { /* 退订失败不影响取值 */ }
      massServiceOff = null
    }
    massServiceValue = value !== null && typeof value === 'object' ? value : null
  }

  function attachSources() {
    if (sourcesAttached || disposed) return
    sourcesAttached = true
    if (viewport !== null && typeof viewport.onSceneMeshChange === 'function') {
      try {
        sceneOff = viewport.onSceneMeshChange(handleSceneChange)
      } catch (error) {
        sceneOff = null
        notify(
          t('metrics.failed-to-subscribe-to-viewport-mesh-changes-0', { 0: error instanceof Error ? error.message : String(error) }),
          'warn',
        )
      }
    }
    if (services === null) return
    if (typeof services.subscribe === 'function') {
      try {
        // PluginServices.subscribe：已发布时**立即**回调一次当前值，发布/撤销
        // 时也会通知。所以场地 addon 比指标 addon 晚装配也不会漏。
        siteOff = services.subscribe(METRICS_SITE_SERVICE_ID, (value) => {
          applySiteValue(value)
          request()
        })
      } catch (error) {
        siteOff = null
        notify(
          t('metrics.failed-to-subscribe-to-0-1', { 0: METRICS_SITE_SERVICE_ID, 1: error instanceof Error ? error.message : String(error) }),
          'warn',
        )
      }
      try {
        massOff = services.subscribe(METRICS_MASS_SERVICE_ID, (value) => {
          applyMassValue(value)
          request()
        })
      } catch (error) {
        massOff = null
        notify(
          t('metrics.failed-to-subscribe-to-0-1', { 0: METRICS_MASS_SERVICE_ID, 1: error instanceof Error ? error.message : String(error) }),
          'warn',
        )
      }
    } else if (typeof services.get === 'function') {
      // 精简替身（没有 subscribe）：只能读一次当前值，行为如实降级为"未绑定"。
      siteContext = services.get(METRICS_SITE_SERVICE_ID) ?? null
      const massValue = services.get(METRICS_MASS_SERVICE_ID) ?? null
      applyMassValue(massValue)
    }
  }

  function detachSources() {
    if (!sourcesAttached) return
    sourcesAttached = false
    if (sceneOff !== null) {
      try {
        sceneOff()
      } catch (error) {
        console.error('[bio-plugin-metrics] 退订视口网格变更失败', error)
      }
      sceneOff = null
    }
    if (siteOff !== null) {
      try {
        siteOff()
      } catch (error) {
        console.error('[bio-plugin-metrics] 退订场地服务失败', error)
      }
      siteOff = null
    }
    if (massOff !== null) {
      try {
        massOff()
      } catch (error) {
        console.error('[bio-plugin-metrics] 退订体块服务失败', error)
      }
      massOff = null
    }
    if (typeof massServiceOff === 'function') {
      try {
        massServiceOff()
      } catch (error) {
        console.error('[bio-plugin-metrics] 退订体块服务变更失败', error)
      }
      massServiceOff = null
    }
    massServiceValue = null
  }

  /* ── 生命周期 ─────────────────────────────────────────────────── */

  /** 面板挂载：挂订阅 + 立即重算（首屏就有数，不用等 300 ms）。 */
  function activate() {
    if (disposed) return state
    active = true
    attachSources()
    return computeNow()
  }

  /** 面板卸载：取消 pending + 退订（之后的变化不再触发计算）。 */
  function deactivate() {
    active = false
    cancelPending()
    detachSources()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    active = false
    cancelPending()
    detachSources()
    listeners.clear()
  }

  /* ── 装配即挂订阅（不需要等面板挂载） ─────────────────────────
   *
   * 订阅本身不贵（两个回调），而"装配后立刻能读到场地上下文"让验收钩子
   * `window.__bioMetrics.recompute()` 在面板没打开时也能算出正确 FAR。
   * 真正排 CPU 的重算仍然只在 `active`（面板挂载）时发生，见 request()。
   */
  attachSources()

  return {
    throttleMs,
    getState() {
      return state
    },
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError(t('metrics.metrics-live-subscribe-listener-needs-a-function'))
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    activate,
    deactivate,
    dispose,
    /** 请求一次节流重算（合并窗口内的多次调用）。 */
    request,
    /** 立即重算一次（Ribbon「立即重算」/ 验收钩子）。 */
    recompute() {
      return computeNow()
    },
    /** 是否有已排队、未执行的重算（测试/验收用）。 */
    hasPending() {
      return timer !== null
    },
    /** 只读计数（测试/验收用，不参与界面）。 */
    counters() {
      return {
        requestCount,
        computeCount: state.computeCount,
        rejectedWhileInactive,
        pending: timer !== null,
        active,
        disposed,
        sourcesAttached,
      }
    },
  }
}
