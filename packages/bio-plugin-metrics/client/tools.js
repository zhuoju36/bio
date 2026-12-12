/**
 * 指标的**客户端 AI 工具表**（ADR-0067 **M2 §5**：`metrics.*` 只读工具 + 快照）。
 *
 * 注册方式与 `bio-plugin-site/client/tools.js` / `sunlight` / `cad3d` 一致：插件
 * 在 `apply()` 时把这份描述符数组逐条交给 `api.tools.register(tool)`，AI 插件把
 * 客户端表与服务端 `/api/tools` 合成一张 function 表。**不需要改 AI 插件**。
 *
 * ## 五条工具
 *
 * | 工具 | impact | 干什么 |
 * |---|---|---|
 * | `metrics.get_kpis` | `read` | 读当前总量/净用地/FAR/密度/限高、达标状态、口径与分业态 |
 * | `metrics.diagnose_over_limit` | `read` | 逐项超限诊断：哪项、当前值、限值、超出多少、可能原因 |
 * | `metrics.save_snapshot` | `reversible` | 把当前指标存成会话快照（不写文档、不进 undo） |
 * | `metrics.compare_snapshots` | `read` | 两个快照 / 快照 vs 当前 的差异表 |
 * | `metrics.export_report` | `read` | 生成 Markdown / CSV / HTML 报表**文本**（不写服务器文件） |
 *
 * `save_snapshot` 归 `reversible`：它改变的是**会话内快照清单**（可 `remove`），
 * 不写 `ArchDocument`、不占撤销栈；其余四条只读。
 *
 * ## 口径必须写给模型看
 *
 * 1. **面积优先用 arch-mass 逐层切片**（`arch-mass.context.v1.getFloorAreas()`，
 *    方法 sliced）；没有服务/缓存/该体块 `enableLevels:false` 时回退 AABB 估算
 *    （方法 estimated），`caliber.floorAreaSource` 明确标注来源；
 * 2. **基底仍是 AABB 估算**：每个 body 顶点在 XY 的轴对齐包围盒 → 4 点矩形；旋转/
 *    异形体块会被放大，所以密度可能偏高（精确轮廓留给 arch-mass 切分）；
 * 2. **净用地来自场地**：`site.context.v1` → `siteBoundary.netArea`（文档单位
 *    mm²，工具同时给 m²）；没有场地服务时 FAR/密度是 `null`（`unbound`），
 *    **不编造默认用地面积**；
 * 3. **超限判定是边界敏感的**：`当前值 > 限值` 才超限，`当前值 ≤ 限值` 算达标
 *    ——正好落在限值上**不**报超限；
 * 4. **面积口径**：未切分层楼的建筑按 `height ÷ 参考层高（3000 mm）四舍五入`
 *    取层数 × 基底面积估算，`methods.exact` 为 `false` 时不得当精确值用。
 *
 * ## 纯逻辑、可直接单测
 *
 * 本文件不 import three / DOM / fetch；所有读数都经注入的 `live`（`metrics-live`）
 * 与 `snapshots`（`metrics-snapshots`）。Node 测试用假实现断言"算了什么、返回什么"。
 */

import {
  DEFAULT_REFERENCE_FLOOR_HEIGHT,
  MISSING_TEXT,
  formatArea,
  formatFar,
  formatHeight,
  formatPercent,
} from './metrics/index.js'
import {
  buildMetricsReport,
  compareMetrics,
  comparisonRows,
  describeCaliber,
  formatDelta,
  normalizeMetricsInput,
} from './metrics-report.js'
import { snapshotLabel } from './metrics-snapshots.js'

/** 五条工具的真实注册名（手册、验收与测试都按它取）。 */
export const METRICS_TOOL_NAMES = Object.freeze({
  getKpis: 'metrics.get_kpis',
  diagnoseOverLimit: 'metrics.diagnose_over_limit',
  saveSnapshot: 'metrics.save_snapshot',
  compareSnapshots: 'metrics.compare_snapshots',
  exportReport: 'metrics.export_report',
})

/** 工具命名空间（与 `ClientToolDescriptor.namespace` 一致）。 */
export const METRICS_TOOL_NAMESPACE = 'metrics'

/** 模型可读的边界口径（三条工具的描述与返回值都复用同一句）。 */
export const METRICS_OVER_LIMIT_NOTE =
  '超限判定按边界严格比较：`当前值 > 限值` 才超限，`当前值 ≤ 限值`（含正好等于限值）算达标。'

/** 没有结果时的统一可读错误（不抛异常、不返回 0 值）。 */
function noResultError(state) {
  const status = typeof state?.status === 'string' ? state.status : 'idle'
  const reason =
    typeof state?.reason === 'string' && state.reason !== '' ? state.reason : '指标还没有算过'
  return {
    ok: false,
    error:
      `当前没有可用的指标结果（status: ${status}）：${reason}` +
      '先在三维视口里放体块，再打开「指标看板」或调用一次重算。',
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function ok(value) {
  return { ok: true, value }
}

function fail(error, issues) {
  return issues === undefined ? { ok: false, error } : { ok: false, error, issues }
}

/** 参数表 DSL 的最小校验器（语义与 `bio-core` 的 `runTool` 一致：只报问题，不抛）。 */
function validateArgsShape(parameters, args) {
  const issues = []
  const input = isRecord(args) ? args : {}
  for (const [key, shape] of Object.entries(parameters)) {
    const value = input[key]
    if (value === undefined || value === null) {
      if (shape.required === true) issues.push(`${key}：必填`)
      continue
    }
    switch (shape.type) {
      case 'string':
        if (typeof value !== 'string') issues.push(`${key}：应为字符串`)
        else if (Array.isArray(shape.enum) && !shape.enum.includes(value)) {
          issues.push(`${key}：应为 ${shape.enum.join(' / ')} 之一`)
        }
        break
      case 'number':
        if (!isFiniteNumber(value)) issues.push(`${key}：应为有限数字`)
        break
      case 'boolean':
        if (typeof value !== 'boolean') issues.push(`${key}：应为布尔值`)
        break
      case 'array':
        if (!Array.isArray(value)) issues.push(`${key}：应为数组`)
        break
      case 'object':
        if (!isRecord(value)) issues.push(`${key}：应为对象`)
        break
      default:
        break
    }
  }
  return issues
}

/* ─────────────────────────── 读数整形 ─────────────────────────── */

function totalsPayload(result) {
  const totals = isRecord(result.totals) ? result.totals : {}
  return {
    grossArea: finiteOrNull(totals.grossArea),
    countedArea: finiteOrNull(totals.countedArea),
    baseArea: finiteOrNull(totals.baseArea),
    baseAreaComplete: totals.baseAreaComplete !== false,
    buildingCount: finiteOrNull(totals.buildingCount),
    maxHeight: finiteOrNull(totals.maxHeight),
    maxHeightM: finiteOrNull(totals.maxHeightM),
    units: { area: 'm2', height: 'm', inputLength: 'mm' },
  }
}

function sitePayload(result) {
  const site = isRecord(result.site) ? result.site : {}
  const constraints = isRecord(site.constraints) ? site.constraints : {}
  return {
    netAreaM2: finiteOrNull(site.netArea),
    netAreaMm2: finiteOrNull(site.netAreaMm2),
    far: finiteOrNull(site.far),
    density: finiteOrNull(site.density),
    constraints: {
      maxFar: finiteOrNull(constraints.maxFar),
      maxDensity: finiteOrNull(constraints.maxDensity),
      maxHeightMm: finiteOrNull(constraints.maxHeight),
      maxHeightM: finiteOrNull(constraints.maxHeight) === null ? null : constraints.maxHeight / 1000,
    },
    farOverLimit: typeof site.farOverLimit === 'boolean' ? site.farOverLimit : null,
    densityOverLimit: typeof site.densityOverLimit === 'boolean' ? site.densityOverLimit : null,
    heightOverLimit: typeof site.heightOverLimit === 'boolean' ? site.heightOverLimit : null,
    status: typeof site.status === 'string' ? site.status : null,
    netAreaSource:
      finiteOrNull(site.netArea) === null
        ? 'none'
        : 'site（site.context.v1 → siteBoundary.netArea）',
    netAreaSourceKind: finiteOrNull(site.netArea) === null ? 'none' : 'site',
  }
}

function byUseTypePayload(result) {
  const groups = Array.isArray(result.byUseType) ? result.byUseType : []
  return groups.map((group) => ({
    useType: typeof group.useType === 'string' ? group.useType : '未分类',
    grossArea: finiteOrNull(group.grossArea),
    countedArea: finiteOrNull(group.countedArea),
    share: finiteOrNull(group.share),
  }))
}

function finiteOrNull(value) {
  return isFiniteNumber(value) ? value : null
}

/** 余量 = 限值 − 当前值（负数表示已超出）。任一侧缺值 → null（不写 0）。 */
function marginOf(limit, current) {
  if (!isFiniteNumber(limit) || !isFiniteNumber(current)) return null
  return Math.round((limit - current) * 1e6) / 1e6
}

/** 口径摘要（模型最容易搞错的三件事：AABB、净用地来源、边界）。 */
function caliberPayload(result) {
  const view = normalizeMetricsInput(result)
  const caliber = describeCaliber(result)
  return {
    footprint: 'aabb-bbox',
    footprintNote:
      '基底取每个 body 顶点在 XY 的轴对齐包围盒（AABB）→ 4 点矩形；旋转/异形体块会被放大，' +
      '不是精确轮廓。建筑密度按多单体地面正投影并集计算（重叠不重复计）。',
    exact: caliber?.exact === true,
    areaMethod: caliber?.exact === true ? 'exact' : 'estimated',
    areaMethodText: caliber?.areaText ?? null,
    floorAreaSource: caliber?.floorAreaSource ?? 'aabb-bbox',
    floorAreaText:
      caliber?.floorAreaSource === 'arch-mass'
        ? 'arch-mass 逐层切片（arch-mass.context.v1.getFloorAreas，方法 sliced）'
        : 'AABB 估算回退（方法 estimated）',
    netAreaSource: view?.netAreaSource ?? 'none',
    netAreaSourceText: caliber?.netAreaText ?? null,
    referenceFloorHeightMm: view?.referenceFloorHeight ?? DEFAULT_REFERENCE_FLOOR_HEIGHT,
    overLimitRule: METRICS_OVER_LIMIT_NOTE,
    units: { inputLength: 'mm', area: 'm2', height: 'm' },
  }
}

/* ─────────────────────────── 诊断 ─────────────────────────── */

/** 三项限值逐项检查（占位符与面板同一口径：缺值写 `—`）。 */
function checkOverLimit(result) {
  const site = isRecord(result.site) ? result.site : {}
  const constraints = isRecord(site.constraints) ? site.constraints : {}
  const far = finiteOrNull(site.far)
  const density = finiteOrNull(site.density)
  const heightM = finiteOrNull(result.totals?.maxHeightM)

  const checks = []
  const push = (entry) => {
    checks.push(entry)
    return entry
  }

  const build = (key, label, current, limit, unit, over, reason, hints) => {
    if (!isFiniteNumber(limit)) {
      return {
        key,
        label,
        status: 'not-set',
        current,
        limit: null,
        over: null,
        exceed: null,
        exceedText: null,
        unit,
        reason: `未设置${label}限值`,
        hint: null,
      }
    }
    if (!isFiniteNumber(current)) {
      return {
        key,
        label,
        status: 'unavailable',
        current: null,
        limit,
        over: null,
        exceed: null,
        exceedText: null,
        unit,
        reason,
        hint: null,
      }
    }
    const overLimit = over === true || current > limit
    const exceed = overLimit ? current - limit : null
    return {
      key,
      label,
      status: overLimit ? 'over' : 'ok',
      current,
      limit,
      over: overLimit,
      exceed: isFiniteNumber(exceed) ? Math.round(exceed * 1e6) / 1e6 : null,
      exceedText:
        exceed === null
          ? null
          : `${unit === '%' ? formatPercent(exceed) : unit === 'm' ? formatHeight(exceed) : formatFar(exceed)}（超出 ${label}限值）`,
      unit,
      margin: overLimit ? null : Math.round((limit - current) * 1e6) / 1e6,
      reason: null,
      hint: overLimit ? hints : null,
    }
  }

  push(
    build(
      'far',
      '容积率 FAR',
      far,
      finiteOrNull(constraints.maxFar),
      '',
      site.farOverLimit,
      '未绑定用地红线（缺 siteBoundary.netArea），FAR 不可用',
      '若体块未切分楼层，面积按「高度 ÷ 参考层高」四舍五入取层数估算，层数偏多会放大计容面积。',
    ),
  )
  push(
    build(
      'density',
      '建筑密度',
      density,
      finiteOrNull(constraints.maxDensity),
      '%',
      site.densityOverLimit,
      '未绑定用地红线或基底不完整，建筑密度不可用',
      'AABB 估算会放大旋转体块基底（包围盒大于真实轮廓），建筑密度可能偏高；切分精确轮廓后复核。',
    ),
  )
  push(
    build(
      'height',
      '最高建筑高度',
      heightM,
      finiteOrNull(constraints.maxHeight) === null ? null : constraints.maxHeight / 1000,
      'm',
      site.heightOverLimit,
      '没有可用建筑高度',
      '高度取世界坐标顶点 maxZ − minZ；若场景里混入场地/白模等非建筑网格，可能把非建筑体块算进限高。',
    ),
  )
  return checks
}

function diagnosePayload(result) {
  const checks = checkOverLimit(result)
  const overItems = checks.filter((check) => check.status === 'over')
  const okItems = checks.filter((check) => check.status === 'ok')
  const notSetItems = checks.filter((check) => check.status === 'not-set')
  const unavailableItems = checks.filter((check) => check.status === 'unavailable')

  let overLimit = null
  if (overItems.length > 0) overLimit = true
  else if (okItems.length > 0) overLimit = false
  else overLimit = null

  let message
  if (overLimit === true) {
    const parts = overItems.map(
      (item) =>
        `${item.label} ${formatCheckValue(item.current, item.unit)} 超过限值 ` +
        `${formatCheckValue(item.limit, item.unit)}（超出 ${formatCheckValue(item.exceed, item.unit)}）`,
    )
    message = `超限 ${overItems.length} 项：${parts.join('；')}。`
  } else if (overLimit === false && unavailableItems.length === 0) {
    message = `未超限：已设置的 ${okItems.length} 项限值全部达标（${okItems
      .map((item) => `${item.label} ${formatCheckValue(item.current, item.unit)} ≤ ${formatCheckValue(item.limit, item.unit)}`)
      .join('；')}）。`
  } else if (overLimit === false) {
    message =
      `已判定的 ${okItems.length} 项未超限；${unavailableItems.length} 项不可判定：` +
      `${unavailableItems.map((item) => `${item.label}（${item.reason}）`).join('；')}。`
  } else if (notSetItems.length === checks.length) {
    message =
      '未设置规划限值（maxFar / maxDensity / maxHeight 全未设置），' +
      '无法判定是否超限；先在场地上下文里设置限值。'
  } else {
    message =
      '无法判定是否超限：' +
      checks
        .filter((check) => check.status !== 'ok')
        .map((check) => `${check.label}（${check.reason}）`)
        .join('；') +
      '。'
  }

  return {
    overLimit,
    status: typeof result.site?.status === 'string' ? result.site.status : null,
    checks,
    items: overItems,
    overCount: overItems.length,
    message,
    hints: overItems.map((item) => item.hint).filter((hint) => typeof hint === 'string'),
    overLimitRule: METRICS_OVER_LIMIT_NOTE,
    note: '只读诊断：不改几何、不改限值；口径见 caliber。',
  }
}

function formatCheckValue(value, unit) {
  if (!isFiniteNumber(value)) return MISSING_TEXT
  if (unit === '%') return formatPercent(value)
  if (unit === 'm') return formatHeight(value)
  if (unit === 'm2') return formatArea(value)
  return formatFar(value)
}

/* ─────────────────────────── 快照 ─────────────────────────── */

function snapshotSummary(snapshot) {
  const view = normalizeMetricsInput(snapshot)
  if (view === null) return null
  return {
    far: finiteOrNull(view.site.far),
    density: finiteOrNull(view.site.density),
    maxHeightM: finiteOrNull(view.totals.maxHeightM),
    grossArea: finiteOrNull(view.totals.grossArea),
    countedArea: finiteOrNull(view.totals.countedArea),
    status: typeof view.site.status === 'string' ? view.site.status : null,
  }
}

function describeSide(side) {
  if (side === null) return null
  return {
    kind: side.kind,
    id: side.id,
    label: side.label,
    takenAt: side.takenAt,
    summary: side.result === null ? null : snapshotSummary(side.result),
  }
}

/* ─────────────────────────── 工具表 ─────────────────────────── */

/**
 * 创建客户端工具描述符数组。
 *
 * @param {{
 *   live: { getState?: Function, recompute?: Function },
 *   snapshots: object,
 *   meta?: { projectName?: string | null } | null,
 * }} options
 */
export function createMetricsClientTools(options = {}) {
  const settings = isRecord(options) ? options : {}
  const live = settings.live
  if (live === null || typeof live !== 'object') {
    throw new TypeError('createMetricsClientTools 需要 metrics-live 实例。')
  }
  const snapshots = settings.snapshots
  if (snapshots === null || typeof snapshots !== 'object' || typeof snapshots.list !== 'function') {
    throw new TypeError('createMetricsClientTools 需要快照存储（createSnapshotStore 实例）。')
  }
  const meta = isRecord(settings.meta) ? settings.meta : {}

  /** 读当前状态；没有结果时**重算一次**（只读视口网格，不写文档）。 */
  function readState() {
    let state = typeof live.getState === 'function' ? live.getState() : null
    if (state === null || typeof state !== 'object') return null
    if (state.result === null || state.result === undefined) {
      if (typeof live.recompute === 'function') {
        try {
          state = live.recompute()
        } catch {
          // 重算失败保留原状态，由调用方给可读原因。
        }
      }
    }
    return state
  }

  function currentResult() {
    const state = readState()
    const result = isRecord(state?.result) && state.result.ok === true ? state.result : null
    return { state, result }
  }

  function cityNameOf(state) {
    const city = state?.site?.cityName
    return typeof city === 'string' && city !== '' ? city : null
  }

  /** 一条工具：统一参数校验 + 执行体（与 site / cad3d / 日照同形）。 */
  const define = ({ name, title, description, parameters, impact, execute }) => ({
    name,
    namespace: METRICS_TOOL_NAMESPACE,
    title,
    description,
    parameters,
    impact,
    handler: async (args) => {
      const issues = validateArgsShape(parameters, args)
      if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)
      try {
        return execute(args ?? {})
      } catch (error) {
        return fail(
          `执行 ${name} 失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    },
  })

  return [
    define({
      name: METRICS_TOOL_NAMES.getKpis,
      title: '读取经济技术指标',
      description:
        '只读：当前场景的经济技术指标 KPI——总建筑面积、计容建筑面积、建筑基底面积、净用地面积、' +
        '容积率 FAR、建筑密度、最高建筑高度、建筑数量、达标状态（ok / over / unbound），以及分业态（业态 / 总建面 / 计容 / 占比）与各限值余量。' +
        '口径：' +
        '① 基底按每个 body 的 XY **AABB 包围盒**估算（旋转/异形体块会被放大，不是精确轮廓）；' +
        '② 净用地来自场地 `site.context.v1` 的 `siteBoundary.netArea`（文档单位 mm²，另给 m²），' +
        '没有场地时 FAR/密度是 **null（unbound）**，不编造默认用地面积；' +
        '③ 面积**优先**用 arch-mass 插件的逐层切片（只读 `arch-mass.context.v1.getFloorAreas()`，方法 sliced）；' +
        '没有该服务 / 缓存为 null / 体块 `enableLevels:false` 时**回退估算**（未切分楼层按「高度 ÷ 参考层高' +
        `（${DEFAULT_REFERENCE_FLOOR_HEIGHT} mm）四舍五入取整 × 基底面积」，方法 estimated），` +
        '\`methods.exact\` 为 false 时不得当精确值，面积来源见 `caliber.floorAreaSource`。' +
        `④ ${METRICS_OVER_LIMIT_NOTE}` +
        '没有结果时返回可读错误（{ok:false,error}），不抛异常、不返回 0 值。',
      parameters: {},
      impact: 'read',
      execute: () => {
        const { state, result } = currentResult()
        if (result === null) return noResultError(state)
        const margins = {
          far: marginOf(result.site?.constraints?.maxFar, result.site?.far),
          density: marginOf(result.site?.constraints?.maxDensity, result.site?.density),
          heightM: marginOf(
            finiteOrNull(result.site?.constraints?.maxHeight) === null
              ? null
              : result.site.constraints.maxHeight / 1000,
            result.totals?.maxHeightM,
          ),
        }
        return ok({
          status: result.site?.status ?? null,
          totals: totalsPayload(result),
          site: sitePayload(result),
          byUseType: byUseTypePayload(result),
          margins,
          caliber: caliberPayload(result),
          warnings: Array.isArray(result.warnings) ? result.warnings : [],
          note:
            '只读：不改几何、不写文档。margins 为「限值 − 当前值」（负数=已超）；' +
            '任一侧缺值是 null（不是 0）。',
        })
      },
    }),
    define({
      name: METRICS_TOOL_NAMES.diagnoseOverLimit,
      title: '诊断指标超限',
      description:
        '只读：逐项诊断规划限值超限情况——容积率 FAR、建筑密度、最高建筑高度各自给出当前值、限值、' +
        '是否超限、**超出多少**（exceed，只在超限时给）、余量与可能原因提示（hint）。' +
        '边界口径：' +
        METRICS_OVER_LIMIT_NOTE +
        '**没有超限就明确说「未超限」，不编造问题**；未设置限值的项标 not-set、' +
        '未绑定用地红线的 FAR/密度标 unavailable（并说明原因），不会把「无法判定」说成「达标」。' +
        '口径：面积来源见 caliber.floorAreaSource（arch-mass 逐层切片优先，缺服务/缓存时回退 AABB 估算）；' +
        '基底是 AABB 包围盒估算（会放大旋转体块基底）；净用地来自场地 site.context.v1。',
      parameters: {},
      impact: 'read',
      execute: () => {
        const { state, result } = currentResult()
        if (result === null) return noResultError(state)
        return ok({
          ...diagnosePayload(result),
          caliber: caliberPayload(result),
          warnings: Array.isArray(result.warnings) ? result.warnings : [],
        })
      },
    }),
    define({
      name: METRICS_TOOL_NAMES.saveSnapshot,
      title: '保存指标快照',
      description:
        '把**当前**指标结果存成会话内快照（用于多方案比选），返回快照 id、标签、时间与指标摘要。' +
        '快照只存指标数字（总量 / 场地 / 分业态），**不存网格或几何，不写 geo 文档、不占撤销栈**；' +
        '记录的是保存那一刻的结果，口径与 get_kpis 相同（面积来源见 caliber.floorAreaSource：arch-mass 逐层切片优先、' +
        '缺失则 AABB 估算；净用地来自场地 site.context.v1）；' +
        `存在浏览器 localStorage，最多保留 ${snapshots.max ?? 10} 个（超出丢最旧，` +
        '返回值的 evicted 会说明丢了哪个 id）。' +
        '存储不可用或额度满时返回 {ok:false,error}，**不会假装保存成功**。' +
        '`label` 可选（例如「方案 A」），省略时自动命名「方案 N」。',
      parameters: {
        label: {
          type: 'string',
          description: '快照标签（可选，例如「方案 A」；最长 64 字符，省略时自动命名）',
        },
      },
      impact: 'reversible',
      execute: (args) => {
        const { state, result } = currentResult()
        if (result === null) return noResultError(state)
        const outcome = snapshots.save(result, args.label)
        if (outcome.ok !== true) {
          return fail(`快照保存失败：${outcome.reason}`)
        }
        const snapshot = outcome.snapshot
        return ok({
          id: snapshot.id,
          label: snapshotLabel(snapshot),
          takenAt: snapshot.takenAt,
          source: 'session-localStorage',
          evicted: outcome.evicted,
          count: snapshots.list().length,
          max: snapshots.max ?? 10,
          summary: snapshotSummary(snapshot),
          note:
            '快照只在当前浏览器会话的 localStorage 里，不写文档、不进撤销栈；' +
            '导出/对比时用这个 id 引用它。',
        })
      },
    }),
    define({
      name: METRICS_TOOL_NAMES.compareSnapshots,
      title: '对比指标快照',
      description:
        '只读：对比两个侧面的指标差异（差异表）。`a` / `b` 可以是快照 id，也可以是字符串 `current`（当前指标）；' +
        '默认 `a = current`、`b = 最新快照`；只给 `a` 时 `b` 默认为 `current`。' +
        '差值口径：delta = a − b（正数表示 a 更大）。每行给指标名、两侧原始值、差值与单位；' +
        '**任一侧缺值（null）时 delta 为 null、deltaText 写「—」，不写 0**。' +
        '找不到快照 id 时返回 {ok:false,error} 并列出可用 id，不抛异常。' +
        '口径：面积来源见 caliber.floorAreaSource（arch-mass 逐层切片优先，缺失则 AABB 估算）、' +
        '净用地来自场地 site.context.v1；快照里存的是保存那一刻的数值。',
      parameters: {
        a: {
          type: 'string',
          description: '对比左侧：快照 id 或 `current`（默认 current）',
        },
        b: {
          type: 'string',
          description: '对比右侧：快照 id 或 `current`（默认最新快照；只给 a 时默认 current）',
        },
      },
      impact: 'read',
      execute: (args) => {
        const list = snapshots.list()
        const latestId = list.length > 0 ? list[0].id : null
        const rawA = typeof args.a === 'string' && args.a !== '' ? args.a : null
        const rawB = typeof args.b === 'string' && args.b !== '' ? args.b : null
        if (rawA === null && rawB === null && latestId === null) {
          return fail(
            '还没有任何快照：先用 metrics.save_snapshot 保存一个方案快照，' +
              '再调用 metrics.compare_snapshots 对比（也可以显式给 a / b）。',
          )
        }
        const aInput = rawA ?? 'current'
        const bInput =
          rawB ?? (rawA === null ? (latestId ?? 'current') : 'current')
        if (aInput === 'current' && bInput === 'current') {
          return fail(
            'a 和 b 都是 current：没有可对比的两个侧面。' +
              '请把其中一侧设为快照 id（可先用 metrics.save_snapshot 保存当前方案）。',
          )
        }

        const resolve = (value, side) => {
          if (value === 'current') {
            const { state, result } = currentResult()
            if (result === null) {
              return { ok: false, error: noResultError(state).error, side }
            }
            return {
              ok: true,
              side: { kind: 'current', id: null, label: '当前', takenAt: null, result },
            }
          }
          const snapshot = snapshots.get(value)
          if (snapshot === null || snapshot === undefined) {
            const available = list.map((entry) => `${entry.id}（${snapshotLabel(entry)}）`).join('、')
            return {
              ok: false,
              error:
                `找不到快照 id ${JSON.stringify(value)}：` +
                (available === '' ? '当前没有任何快照（先用 metrics.save_snapshot 保存一个）。' : `可用 id：${available}。`),
            }
          }
          return {
            ok: true,
            side: {
              kind: 'snapshot',
              id: snapshot.id,
              label: snapshotLabel(snapshot),
              takenAt: typeof snapshot.takenAt === 'string' ? snapshot.takenAt : null,
              result: snapshot,
            },
          }
        }

        const left = resolve(aInput, 'a')
        if (left.ok !== true) return fail(left.error)
        const right = resolve(bInput, 'b')
        if (right.ok !== true) return fail(right.error)

        if (left.side.id !== null && right.side.id !== null && left.side.id === right.side.id) {
          return fail(
            `a 和 b 是同一份快照 ${left.side.id}：请换一个 id，或与 current 对比。`,
          )
        }

        const comparison = compareMetrics(left.side.result, right.side.result)
        const rows = comparisonRows(comparison).map((row) => ({
          metric: row.label,
          a: row.current,
          b: row.previous,
          delta: row.delta,
          unit: row.key === 'density' ? '%' : row.key === 'maxHeightM' ? 'm' : row.key === 'status' ? '' : row.key.includes('Area') ? 'm2' : '',
          deltaText:
            row.deltaFormat === 'none' || row.delta === null
              ? MISSING_TEXT
              : formatDelta(row.delta, row.deltaFormat),
        }))

        return ok({
          a: describeSide(left.side),
          b: describeSide(right.side),
          deltas: {
            far: comparison.farDelta,
            density: comparison.densityDelta,
            grossArea: comparison.grossAreaDelta,
            countedArea: comparison.countedAreaDelta,
            baseArea: comparison.baseAreaDelta,
            maxHeightM: comparison.maxHeightDelta,
            buildingCount: comparison.buildingCountDelta,
          },
          statusChange: comparison.statusChange,
          rows,
          overLimitRule: METRICS_OVER_LIMIT_NOTE,
          note:
            '只读：不改任何东西。delta = a − b；null 表示任一侧缺值（未绑定用地/未计算），' +
            'deltaText 写「—」而不是 0。',
        })
      },
    }),
    define({
      name: METRICS_TOOL_NAMES.exportReport,
      title: '生成指标报表',
      description:
        '只读：把当前指标（或指定快照）生成经济技术指标表文本，返回 content、fileName、mime 与字节数。' +
        'format 三选一：`markdown`（汇报文档，含口径/汇总/分业态/限值达成/对比表/快照清单）、' +
        '`csv`（表头 metric,value,unit,limit,status，含总量与分业态行）、' +
        '`html`（自包含内联 CSS，可单独打开/打印，含免责声明）。' +
        '**不写服务器文件、不落盘**：内容只作为工具结果返回；要保存请由用户在自己的浏览器里用面板导出按钮。' +
        '`snapshotId` 指定导出某份快照（缺省导出当前结果）；找不到 id 时返回 {ok:false,error}。' +
        '口径：面积来源见 caliber.floorAreaSource（arch-mass 逐层切片优先，缺失则 AABB 估算）、' +
        '净用地来自场地 site.context.v1、超限判定 `当前值 > 限值`（等于限值算达标）。',
      parameters: {
        format: {
          type: 'string',
          required: true,
          enum: ['markdown', 'csv', 'html'],
          description: '报表格式：markdown / csv / html',
        },
        snapshotId: {
          type: 'string',
          description: '要导出的快照 id（可选；缺省导出当前指标结果）',
        },
      },
      impact: 'read',
      execute: (args) => {
        const { state, result } = currentResult()
        const snapshotId = typeof args.snapshotId === 'string' && args.snapshotId !== '' ? args.snapshotId : null
        let source = result
        let sourceText = 'current'
        if (snapshotId !== null) {
          const snapshot = snapshots.get(snapshotId)
          if (snapshot === null || snapshot === undefined) {
            const list = snapshots.list()
            const available = list.map((entry) => `${entry.id}（${snapshotLabel(entry)}）`).join('、')
            return fail(
              `找不到快照 id ${JSON.stringify(snapshotId)}：` +
                (available === '' ? '当前没有任何快照。' : `可用 id：${available}。`),
            )
          }
          source = snapshot
          sourceText = 'snapshot'
        }
        if (source === null) return noResultError(state)

        const built = buildMetricsReport(source, {
          format: args.format,
          snapshots: snapshots.list(),
          meta: {
            cityName: cityNameOf(state),
            projectName: typeof meta.projectName === 'string' ? meta.projectName : null,
          },
        })
        if (built.ok !== true) return fail(built.reason)
        return ok({
          format: built.format,
          fileName: built.fileName,
          mime: built.mime,
          bytes: built.bytes,
          source: sourceText,
          snapshotId,
          content: built.text,
          note:
            '只读：不写服务器文件、不落盘。content 就是报表全文；' +
            '用户要保存文件请用「指标看板 → 导出指标表」（浏览器 Blob 下载）。',
        })
      },
    }),
  ]
}
