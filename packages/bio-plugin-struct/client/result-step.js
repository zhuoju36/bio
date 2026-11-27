/**
 * 「结果步 / 阶次」的**纯计算**：当前工况类型 → 下拉里有几步可选。
 *
 * 背景（用户 2026-11-27 裁决）：
 *
 *  - 静力工况（线性静力）只有**一个**结果状态；
 *  - 时程工况有**逐步**位移（每一帧一个状态）；
 *  - 自振模态工况有**多阶振型**；
 *  - 非线性静力在界面上也应当能逐步看——但当前内核只导出**末态**位移
 *    （`NonlinearOutcome.displacements` 只有最终构形，`loadSteps` 只是
 *    诊断计数）。这里如实给「1 步（仅末态）」并在标题里写明限制，不拿
 *    诊断计数伪造多步。
 *
 * ## 为什么单独一个模块
 *
 * 台阶（resultStep）与阶次（modeOrder）是两种语义，但**共用同一个下拉**：
 * 下拉的选项、禁用原因、标题、选中值都取决于「当前结果视图 + 当前工况类型」。
 * 把这套判断写成无 DOM、无 store 的纯函数，功能区命令与视口都按同一口径
 * 读它；写成两套分支必然出现「下拉说 5 步、画布只画末态」。
 *
 * ## 数据来源与不变量
 *
 *  - 工况类型来自**文档**（`document.loadCases[].type`），不是求解响应：
 *    响应里没有工况声明，只有结果；
 *  - 时程逐步位移来自 `timeHistories[工况名].displacements`（`time-history.ts`
 *    序列化，超过 2e6 个标量时整条历史不下发，只给 `peak` + `truncated`）；
 *  - 缺省 = **没有**，不是「一步」：没有求解结果 / 没有这个工况的时程结果 /
 *    历史被截断，都要给出可操作原因，而不是让下拉显示一个假的「第 1 步」。
 */

import { modeAvailability, modeCount, modeOptions } from './mode.js'
import { t } from './i18n.js'

/** 结果视图里**用得到**步 / 阶次下拉的两个视图。 */
const STEP_VIEWS = new Set(['deformation', 'mode'])

/** `timeHistories` 里的一条历史是不是可用对象。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * `timeHistories`（按工况名索引）→ 只保留形状合法的条目。
 *
 * 读侧与写侧同源：`/api/solve` 与 `/api/struct/state` 共用
 * `time-history.ts` 的序列化器。这里**不做单位换算**（已是 SI），只把
 * 不可信 JSON 收敛成「可读 / 不可读」两态：缺 `displacements` 是
 * **合法**状态（体积保护），不算畸形。
 *
 * @param {unknown} value
 * @returns {Record<string, object> | null} 没有合法条目时返回 `null`
 */
export function normalizeTimeHistories(value) {
  if (!isRecord(value)) return null
  const out = {}
  for (const [name, raw] of Object.entries(value)) {
    if (name.trim() === '' || !isRecord(raw)) continue
    const steps = Number.isInteger(raw.steps) && raw.steps >= 0 ? raw.steps : undefined
    const dt = typeof raw.dt === 'number' && Number.isFinite(raw.dt) && raw.dt > 0 ? raw.dt : undefined
    const frames = Array.isArray(raw.displacements)
      ? raw.displacements.filter((frame) => Array.isArray(frame) || ArrayBuffer.isView(frame))
      : undefined
    out[name] = {
      caseName: typeof raw.caseName === 'string' ? raw.caseName : name,
      ...(dt === undefined ? {} : { dt }),
      ...(steps === undefined ? {} : { steps }),
      ...(frames === undefined ? {} : { displacements: frames }),
      ...(isRecord(raw.peak) ? { peak: raw.peak } : {}),
      ...(raw.truncated === true ? { truncated: true } : {}),
      ...(typeof raw.truncatedReason === 'string' ? { truncatedReason: raw.truncatedReason } : {}),
    }
  }
  return Object.keys(out).length === 0 ? null : out
}

/**
 * 从工况名取时程历史；不存在时 `null`。
 *
 * @param {unknown} timeHistories `store.timeHistories`
 * @param {unknown} caseName
 * @returns {object | null}
 */
export function timeHistoryOf(timeHistories, caseName) {
  if (!isRecord(timeHistories) || typeof caseName !== 'string' || caseName === '') return null
  const history = timeHistories[caseName]
  return isRecord(history) ? history : null
}

/**
 * 时程历史的**帧数**（含 t = 0）。
 *
 * 优先按 `displacements.length`；缺历史（被截断）时用 `steps + 1` 只作
 * 「请求了几步」的说明，**不作为可画状态数**——调用方要配合
 * {@link timeHistoryFramesOf} 判断。
 *
 * @param {unknown} history
 * @returns {number} 非负整数
 */
export function timeHistoryFrameCount(history) {
  if (!isRecord(history)) return 0
  if (Array.isArray(history.displacements)) return history.displacements.length
  const steps = Number.isInteger(history.steps) && history.steps >= 0 ? history.steps : 0
  return steps + 1
}

/**
 * 可逐步查看的位移帧；没有（未下发 / 截断 / 空）时 `null`。
 *
 * @param {unknown} history
 * @returns {readonly unknown[] | null}
 */
export function timeHistoryFramesOf(history) {
  if (!isRecord(history)) return null
  if (history.truncated === true) return null
  if (!Array.isArray(history.displacements) || history.displacements.length === 0) return null
  return history.displacements
}

/** `t = k × dt` 的短标签（秒，最多 3 位小数，去掉多余的 0）。 */
export function stepTimeText(history, index) {
  if (!isRecord(history)) return ''
  const dt = typeof history.dt === 'number' && Number.isFinite(history.dt) && history.dt > 0 ? history.dt : 0
  const value = Number((index * dt).toFixed(3))
  return String(value)
}

/**
 * 下拉可用性：**唯一口径**。
 *
 * 返回：
 *  - `kind`：`'mode'`（阶次）/ `'time'`（时程步）/ `'static'`（单步）/
 *    `'none'`（当前视图不用这个下拉）；
 *  - `count`：可选项数量（0 = 禁用）；
 *  - `reason`：`null` 或可直接显示的原因（禁用原因 / 单步限制说明）。
 *
 * 单步（线性静力）`count = 1` 且 `reason = null`：下拉可用但只有一项，
 * 这正是「只有一步可选」。非线性/施工阶段 `count = 1` 且带 `reason`——
 * 标题会写「步（仅末态）」，说明为什么不是多步。
 *
 * @param {{
 *   resultView?: unknown,
 *   caseType?: unknown,
 *   caseName?: unknown,
 *   timeHistory?: unknown,
 *   modal?: unknown,
 * }} input
 * @returns {{ kind: 'mode'|'time'|'static'|'none', count: number, reason: string | null }}
 */
export function stepAvailability(input = {}) {
  const { resultView, caseType, timeHistory, modal } = input
  if (resultView === 'mode') {
    const reason = modeAvailability(modal)
    return { kind: 'mode', count: reason === null ? modeCount(modal) : 0, reason }
  }
  if (resultView !== 'deformation') {
    return { kind: 'none', count: 0, reason: '步 / 阶次只用于变形与振型视图' }
  }

  // 模态工况：结果在 `modal` 里，变形视图没有按工况的位移向量。
  if (caseType === 'modal') {
    return { kind: 'none', count: 0, reason: '模态工况请用「振型」视图查看' }
  }

  // 先认「当前工况真的有逐帧历史」：求解响应可能先于文档快照到达，此时
  // `caseType` 还是 null，但帧已经在 `timeHistories` 里；按类型判会把可画的
  // 时程结果误判成"没有结果"。
  const frames = timeHistoryFramesOf(timeHistory)
  if (frames !== null) return { kind: 'time', count: frames.length, reason: null }

  if (caseType === 'time-history') {
    if (frames === null) {
      if (isRecord(timeHistory) && timeHistory.truncated === true) {
        return {
          kind: 'none',
          count: 0,
          reason:
            typeof timeHistory.truncatedReason === 'string' && timeHistory.truncatedReason !== ''
              ? timeHistory.truncatedReason
              : '时程结果过大，未下发逐步位移（只有峰值）',
        }
      }
      return { kind: 'none', count: 0, reason: '当前工况没有时程结果（先求解这条时程工况）' }
    }
    return { kind: 'time', count: frames.length, reason: null }
  }

  if (caseType === 'nonlinear-static' || caseType === 'arc-length' || caseType === 'p-delta' || caseType === 'pushover') {
    // 内核只返回末态位移：如实显示 1 步，并在标题/原因里写明，不伪造多步。
    return {
      kind: 'static',
      count: 1,
      reason: '非线性静力只导出末态位移（内核限制），无法逐步查看',
    }
  }

  if (caseType === 'staged-construction') {
    return {
      kind: 'static',
      count: 1,
      reason: '施工阶段结果尚未接入逐步查看（当前只画末阶段）',
    }
  }

  // linear-static / gravity / 组合 / 未知：静力结果只有一个终态。
  return { kind: 'static', count: 1, reason: null }
}

/**
 * 下拉选项（`value` 是字符串化的 1 起序号，与功能区下拉契约一致）。
 *
 * 时程工况的标签带时间 `t = k × dt`：只给「第 N 步」时，用户无法把画面
 * 与时间轴对上。501 帧会有 501 个选项——这是时程结果的真实粒度，不抽样，
 * 否则「第 300 步」可能不存在。
 *
 * @param {ReturnType<typeof stepAvailability>} availability
 * @param {{ modal?: unknown, timeHistory?: unknown }} [context]
 * @returns {{ value: string, label: string }[]}
 */
export function stepOptionsOf(availability, { modal, timeHistory } = {}) {
  if (availability === null || typeof availability !== 'object') return []
  if (availability.kind === 'mode') return modeOptions(modal)
  if (availability.count <= 0) return []
  if (availability.kind === 'time') {
    const options = []
    for (let index = 0; index < availability.count; index += 1) {
      options.push({
        value: String(index + 1),
        label: t('struct.result.stepOption.time', {
          n: index + 1,
          t: stepTimeText(timeHistory, index),
        }),
      })
    }
    return options
  }
  return [{ value: '1', label: t('struct.result.stepOption.final') }]
}

/** 把下拉的字符串值收成 1 起整数；非法返回 `null`。 */
export function parseStepValue(value) {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null
}
