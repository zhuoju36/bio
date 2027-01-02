/**
 * 「结果步 / 阶次」的**纯计算**：当前工况类型 → 下拉里有几步可选。
 *
 * 背景（用户 2026-11-27 裁决）：
 *
 *  - 静力工况（线性静力）只有**一个**结果状态；
 *  - 时程工况有**逐步**位移（每一帧一个状态）；
 *  - 自振模态 / 屈曲工况有**多阶振型**；
 *  - 反应谱（RSA）工况只有**一档幅值**（位移 / 端力 / 反力幅值），不列模态
 *    阶次、帧或荷载步（ADR-0075）；
 *  - 含 RSA 的组合是**组合包络**（min / max / governing），同样只有一档；
 *  - 非线性静力有内核 `step_history` 的**逐荷载步**位移时可逐步看；旧内核
 *    没有该数据时退回「1 步（仅末态）」并说明限制，不按请求步数伪造多步；
 *  - 弧长法 / P-Δ / 施工阶段等其它非线性类型当前不导出同形状的逐步位移。
 *
 * ## 为什么单独一个模块
 *
 * 台阶（resultStep）与阶次（modeOrder）是两种语义，但统一下拉要同时表达两者：
 * 选项、禁用原因、选中值都取决于「数据有没有、是不是时程」；把“有几步 / 几阶”
 * 的判断写成无 DOM、无 store 的纯函数，功能区命令与视口都按同一口径读它；
 * 写成两套分支必然出现「下拉说 5 步、画布只画末态」。选项 label 由
 * `mode-commands.js` 拼（它才认识 i18n 与族前缀），本模块只负责**可用性**与
 * 时程时刻这类可复用数值。
 *
 * ## 数据来源与不变量
 *
 *  - 工况类型来自**文档**（`document.loadCases[].type`）或当前结果条目的
 *    `kind`（文档未到时的同一份每工况结果）；
 *  - 模态/屈曲来自当前工况 `cases[name].modal` / `.buckling`（store 已同步到
 *    `modal`/`buckling` 显示槽）；模态 `modes` 被省略时仍可列出阶次并带原因；
 *  - 时程逐步位移来自当前工况 `cases[name].timeHistory.displacements`
 *    （`time-history.ts` 序列化，超过 2e6 个标量时整条历史不下发）；
 *  - 非线性逐荷载步来自当前工况 `cases[name].stepHistory.steps`
 *    （`nonlinear-steps.ts` 序列化；体积保护触发时没有 `steps`）；
 *  - 缺省 = **没有**，不是「一步」：没有求解结果 / 没有这个工况的时程结果 /
 *    历史被截断，都要给出可操作原因，而不是让下拉显示一个假的「第 1 步」。
 */

import { t } from './i18n.js'
import { modeCount, modeSourceAvailability } from './mode.js'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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
 * 下拉可用性：**唯一口径**，按当前工况的**结果类型**判定，不再依赖结果视图。
 *
 * 选项应当回答“这个工况有哪些结果状态可看”，所以即便是内力/应力视图，
 * 同一工况的阶次/步也应当可列出并可直接切回变形视图；视图适用性由
 * `mode-commands.js` 在选中时决定，不在这里把整个下拉禁掉。
 *
 * 返回：
 *  - `kind`：`'mode'`（阶次）/ `'time'`（时程步）/ `'nonlinear'`（非线性
 *    逐荷载步）/ `'amplitude'`（反应谱幅值）/ `'envelope'`（组合包络）/
 *    `'static'`（单步）/ `'none'`（没有可列出的状态）；
 *  - `modeKind`：`kind === 'mode'` 时是 `'modal'` 还是 `'buckling'`；
 *  - `count`：可选项数量（0 = 禁用）；振型被省略但频率/因子仍在时仍列阶次，
 *    由 `reason` 说明为什么画不出来；
 *  - `reason`：`null` 或可直接显示的原因（禁用原因 / 单步限制说明）。
 *
 * 模态 / 屈曲与静力共用同一张表：一个工况是否有多阶/多步只取决于它的类型
 * 和已到达的结果，不再由两个独立视图各维护一套“能不能开”。
 *
 * @param {{
 *   caseType?: unknown,
 *   timeHistory?: unknown,
 *   modal?: unknown,
 *   buckling?: unknown,
 *   nonlinearSteps?: unknown,
 * }} input
 * @returns {{
 *   kind: 'mode'|'time'|'nonlinear'|'amplitude'|'envelope'|'static'|'none',
 *   modeKind: 'modal'|'buckling'|null,
 *   count: number,
 *   reason: string | null,
 * }}
 */
export function stepAvailability(input = {}) {
  const { caseType, timeHistory, modal, buckling, nonlinearSteps } = input

  const modeResult = (modeKind, data) => ({
    kind: 'mode',
    modeKind,
    count: modeCount(data),
    reason: modeSourceAvailability(data, modeKind),
  })

  if (caseType === 'modal') return modeResult('modal', modal)
  if (caseType === 'buckling') return modeResult('buckling', buckling)

  // 反应谱：只有一档正幅值（位移 / 端力 / 反力）。不列模态阶次、帧或荷载步，
  // 也不提供带符号变形；符号包络只存在于含 RSA 的组合里。
  if (caseType === 'response-spectrum') {
    // 工况类型来自文档，未求解时也声明为 `response-spectrum`；没有实际结果时
    // 不能把「幅值」当成一个可选项（否则下拉可选却什么都画不出来）。
    if (Object.hasOwn(input, 'responseSpectrum') && !isRecord(input.responseSpectrum)) {
      return {
        kind: 'amplitude',
        modeKind: null,
        count: 0,
        reason: t('struct.auto.530b80c7ef'),
      }
    }
    return {
      kind: 'amplitude',
      modeKind: null,
      count: 1,
      reason:
        t('struct.auto.ee556429c6') +
        t('struct.auto.083ab46b84'),
    }
  }
  // 含 RSA 的组合包络：同样只有一档，min / max 逐分量取最不利。
  if (caseType === 'envelope') {
    return {
      kind: 'envelope',
      modeKind: null,
      count: 1,
      reason: t('struct.auto.e9db5a4a11'),
    }
  }

  // 时程：文档快照可能还没到，但帧已经先到（求解响应先于文档）；按数据识别，
  // 与旧口径一致。文档明确声明时程但帧缺失则给出可操作原因。
  const frames = timeHistoryFramesOf(timeHistory)
  if (frames !== null) {
    return { kind: 'time', modeKind: null, count: frames.length, reason: null }
  }
  if (caseType === 'time-history') {
    if (isRecord(timeHistory) && timeHistory.truncated === true) {
      return {
        kind: 'time',
        modeKind: null,
        count: 0,
        reason:
          typeof timeHistory.truncatedReason === 'string' && timeHistory.truncatedReason !== ''
            ? timeHistory.truncatedReason
            : t('struct.auto.11d345072a'),
      }
    }
    return { kind: 'time', modeKind: null, count: 0, reason: t('struct.auto.9a2a1ada52') }
  }

  if (caseType === 'nonlinear-static') {
    // 标准非线性静力：内核 `step_history` 已提供每个成功增量步的位移时，
    // 逐荷载步列出；旧内核 / 旧侧车 / 体积保护没给逐步位移时退回末态并
    // 说明原因，绝不按请求步数伪造多步。
    const entry = isRecord(nonlinearSteps) ? nonlinearSteps : null
    const steps = entry !== null && Array.isArray(entry.steps) ? entry.steps : []
    if (steps.length > 0) {
      return { kind: 'nonlinear', modeKind: null, count: steps.length, reason: null }
    }
    const truncatedReason =
      entry !== null && entry.truncated === true
        ? typeof entry.truncatedReason === 'string' && entry.truncatedReason.trim() !== ''
          ? entry.truncatedReason
          : t('struct.auto.e15c37c1a9')
        : null
    return {
      kind: 'static',
      modeKind: null,
      count: 1,
      reason: truncatedReason ?? t('struct.auto.da23d30556'),
    }
  }

  if (caseType === 'arc-length' || caseType === 'p-delta' || caseType === 'pushover') {
    // 弧长法有路径点但当前只投影 λ/范数；P-Δ 与 pushover 也只有末态。显式
    // fallback 到单步并说明，不把不同形状的路径硬塞进同一列表。
    return {
      kind: 'static',
      modeKind: null,
      count: 1,
      reason: t('struct.auto.67f441b959'),
    }
  }

  if (caseType === 'staged-construction') {
    return {
      kind: 'static',
      modeKind: null,
      count: 1,
      reason: t('struct.auto.d221d0a1ae'),
    }
  }

  // linear-static / gravity / 组合 / 未知：静力结果只有一个终态。
  return { kind: 'static', modeKind: null, count: 1, reason: null }
}

/** 把下拉的字符串值收成 1 起整数；非法返回 `null`。 */
export function parseStepValue(value) {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null
}
