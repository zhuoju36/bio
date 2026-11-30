/**
 * 曲线编辑命令的 Rhino 式命令行逐步提示（P298）。
 *
 * 覆盖六类：定数等分 / 定距等分 / 相交 / 打断 / 修剪 / 延伸。
 *
 * 交互骨架与 P289 曲面、P297 网格提示同构：
 *
 *   命令启动（选择交给 awaitSelection；预选直接通过）
 *     → 参数/选项步骤（Enter 接受默认并前进；键入数值或选项名同步刷新预览）
 *     → 目标拾取（修剪/延伸：在视口里点目标段/曲线端部）
 *     → 确认（Enter 应用 = 一条 undo，Esc 取消 = 零写入）
 *
 * 设计要点：
 *  - **只做状态机与纯规划**：dock 提示、视口预览、内核请求、文档写入全部通过
 *    注入接口；Node 里可以直接断言步骤、默认值、零写入；
 *  - 精确几何优先走内核（圆/弧/椭圆/样条/NURBS/trimmed/offset 的等分、求交、
 *    投影），line/polyline 走 `geo-curve-edit.js` 的解析几何；
 *  - 失败口径：非法输入/非法选择**原地报错、会话不关**；Esc 零写入；应用失败
 *    留在会话里让用户改参数重试；
 *  - 选择非模态：会话期间改选会按新选择重新校验并刷新预览。
 */

import { formatNumber, sampleCurveObject } from './geo-model.js'
import {
  analyticDivision,
  analyticIntersections,
  analyticSegmentsOf,
  arcSamplePoints,
  divisionPointPayloads,
  extendPlan,
  flatPolylineOf,
  isAnalyticCurveObject,
  isClosedCurveObject,
  isKernelCurveObject,
  nearestCurveEnd,
  nearestOnAnalyticCurve,
  piecesForIntervals,
  splitCurvePayloads,
  trimIntervals,
} from './geo-curve-edit.js'

/** 本会话覆盖的曲线命令。 */
export const CURVE_PROMPT_KINDS = Object.freeze([
  'divide',
  'divideDistance',
  'intersect',
  'split',
  'trim',
  'extend',
])

/** 命令 → 中文名（提示行/通知共用）。 */
export const CURVE_PROMPT_LABELS = Object.freeze({
  divide: '定数等分',
  divideDistance: '定距等分',
  intersect: '相交',
  split: '打断',
  trim: '修剪',
  extend: '延伸',
})

const CANCEL_TOKENS = Object.freeze(['x', 'esc', 'cancel', '取消', '退出'])
const RESELECT_TOKENS = Object.freeze(['select', 'sel', '选择', '重选', '重新选择'])

/** 打断模式别名。 */
const SPLIT_MODE_ALIASES = Object.freeze({
  point: 'point',
  p: 'point',
  点: 'point',
  拾取点: 'point',
  intersection: 'intersection',
  i: 'intersection',
  交点: 'intersection',
  parameter: 'parameter',
  param: 'parameter',
  t: 'parameter',
  参数: 'parameter',
})

const YES_TOKENS = Object.freeze(['yes', 'y', 'on', 'true', '1', '是', '开'])
const NO_TOKENS = Object.freeze(['no', 'n', 'off', 'false', '0', '否', '关'])

/** 等分段数上限（与内核 `GEO_CURVE_DIVIDE_MAX_SEGMENTS` 同口径）。 */
export const CURVE_DIVIDE_MAX_SEGMENTS = 10000

function formatScalar(value) {
  if (!Number.isFinite(value)) return '—'
  return String(Number(value.toFixed(6)))
}

/** 解析数字，接受 `2`、`0.5m`、`1.2 米`。 */
export function parseCurveNumber(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return { ok: false, message: '需要一个数字。' }
  const stripped = raw.replace(/\s*(m|米)\s*$/i, '').trim()
  const value = Number(stripped)
  if (!Number.isFinite(value)) return { ok: false, message: `「${raw}」不是有效数字。` }
  return { ok: true, value }
}

/** 定数等分段数：整数 2–10000。 */
export function parseDivideSegments(text) {
  const parsed = parseCurveNumber(text)
  if (!parsed.ok) return parsed
  if (!Number.isInteger(parsed.value)) {
    return { ok: false, message: '段数必须是整数（NumberOfSegments）。' }
  }
  if (parsed.value < 2) {
    return { ok: false, message: '段数至少为 2；1 段就是整条曲线。' }
  }
  if (parsed.value > CURVE_DIVIDE_MAX_SEGMENTS) {
    return { ok: false, message: `段数最多 ${CURVE_DIVIDE_MAX_SEGMENTS}。` }
  }
  return parsed
}

/** 定距等分间距：>0 的有限米数。 */
export function parseDivideDistance(text) {
  const parsed = parseCurveNumber(text)
  if (!parsed.ok) return parsed
  if (!(parsed.value > 0)) return { ok: false, message: '间距必须大于 0（米）。' }
  return parsed
}

/** `x,y,z` 坐标。 */
export function parseCurvePoint(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return { ok: false, message: '需要一个坐标 x,y,z。' }
  const parts = raw.split(',').map((part) => part.trim())
  if (parts.length !== 3) {
    return { ok: false, message: '坐标格式是 x,y,z（三个数）。' }
  }
  const values = parts.map((part) => Number(part))
  if (!values.every((value) => Number.isFinite(value))) {
    return { ok: false, message: `「${raw}」不是有效的 x,y,z 坐标。` }
  }
  return { ok: true, point: values }
}

/** 逗号分隔的归一化参数（保留 legacy 参数打断）。 */
export function parseCurveParameters(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return { ok: false, message: '参数不能为空；例如 0.25,0.5。' }
  const values = []
  for (const part of raw.split(',').map((entry) => entry.trim())) {
    if (part === '') return { ok: false, message: '参数里有空项。' }
    const value = Number(part)
    if (!Number.isFinite(value)) return { ok: false, message: `参数「${part}」不是有效数字。` }
    if (!(value > 0 && value < 1)) {
      return { ok: false, message: `参数必须在 (0,1) 内（0/1 是端点），当前 ${part}。` }
    }
    values.push(value)
  }
  return { ok: true, parameters: [...new Set(values)].sort((left, right) => left - right) }
}

/** 是/否别名。 */
export function parseCurveYesNo(text) {
  const raw = typeof text === 'string' ? text.trim().toLowerCase() : ''
  if (YES_TOKENS.includes(raw)) return true
  if (NO_TOKENS.includes(raw)) return false
  return undefined
}

/** 打断模式别名。 */
export function parseSplitMode(text) {
  const raw = typeof text === 'string' ? text.trim().toLowerCase() : ''
  return SPLIT_MODE_ALIASES[raw]
}

/**
 * 各 kind 的参数步骤（目标拾取不占参数步骤：由 `stage` 表达）。
 *
 * 顺序即 Rhino 提问顺序：等分先问段数/间距；打断先问方式；相交只有 Split 选项。
 */
export function curvePromptSteps(kind) {
  if (kind === 'divide') {
    return [{ id: 'segments', kind: 'number', label: '段数 NumberOfSegments', hint: '≥2 的整数' }]
  }
  if (kind === 'divideDistance') {
    return [{ id: 'distance', kind: 'number', label: '间距 Distance（m）', hint: '>0 的米数' }]
  }
  if (kind === 'split') {
    return [
      {
        id: 'mode',
        kind: 'choice',
        label: '打断方式',
        hint: 'point 按拾取点 / intersection 按交点 / parameter 按参数',
        choices: [
          { value: 'point', label: '按拾取点' },
          { value: 'intersection', label: '按交点' },
          { value: 'parameter', label: '按参数（legacy）' },
        ],
      },
    ]
  }
  return []
}

function labelOf(kind) {
  return CURVE_PROMPT_LABELS[kind] ?? '曲线命令'
}

function isEditableTarget(target) {
  if (target === null || target === undefined || typeof target !== 'object') return false
  if (typeof target.closest === 'function') {
    try {
      return (
        target.closest('input, textarea, select, [contenteditable="true"], .bio-dialog') !== null
      )
    } catch {
      return false
    }
  }
  const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
  return tag === 'input' || tag === 'textarea' || tag === 'select'
}

function isCommandLike(text, isCommandToken) {
  if (typeof isCommandToken !== 'function') return false
  try {
    return isCommandToken(text) === true
  } catch {
    return false
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function idsSummary(ids) {
  const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id !== '') : []
  if (list.length === 0) return '未选择'
  if (list.length <= 3) return list.join('、')
  return `${list.slice(0, 3).join('、')} 等 ${list.length} 条`
}

/**
 * 过滤 `splitCurvePayloads` 的结果，只保留 `kept` 区间对应的 pieces。
 *
 * @returns {{ok:true, payloads:object[]} | {ok:false, message:string}}
 */
export function keepPiecesForIntervals(splitResult, kept) {
  if (splitResult?.ok !== true) return splitResult
  const intervals = Array.isArray(splitResult.intervals) ? splitResult.intervals : []
  const wanted = Array.isArray(kept) ? kept : []
  const payloads = []
  for (let index = 0; index < intervals.length; index += 1) {
    const interval = intervals[index]
    const payload = splitResult.payloads[index]
    if (payload === undefined) continue
    if (!wanted.some((entry) => entry[0] === interval[0] && entry[1] === interval[1])) continue
    payloads.push(payload)
  }
  if (payloads.length === 0) {
    return { ok: false, message: '修剪后没有保留段（不能删掉整条曲线）。' }
  }
  return { ok: true, payloads }
}

/**
 * 创建曲线编辑提示会话。
 *
 * 注入接口（全部可选，缺省时对应功能给出可读失败）：
 * - `resolveTarget(kind, state)` → `{ok:true, objectIds}` 或 `{ok:false, message}`；
 * - `getCurve(id)` → 文档曲线对象或 undefined；
 * - `divide(objectId, request)` → 内核/解析等分 `{ok, division}`；
 * - `projectPoint(objectId, point)` → `{ok, point, parameter}`；
 * - `intersect(aId, bId)` → `{ok, intersections}`；
 * - `applyPlan(plan)` → `{ok, ids?}`（一条事务）；
 * - `setPreview(preview|null)`、`clearPreview()`；
 * - `setPrompt/clearPrompt/notify/record/refreshRibbon/subscribeGeo/isCommandToken`。
 */
export function createGeoCurvePromptSession(options = {}) {
  const getGeoState =
    typeof options.getGeoState === 'function' ? options.getGeoState : () => ({})
  const resolveTarget =
    typeof options.resolveTarget === 'function'
      ? options.resolveTarget
      : () => ({ ok: false, message: '没有可用的目标解析入口。' })
  const getCurve =
    typeof options.getCurve === 'function' ? options.getCurve : () => undefined
  const divide =
    typeof options.divide === 'function'
      ? options.divide
      : async () => ({ ok: false, message: '没有可用的等分入口。' })
  const projectPoint =
    typeof options.projectPoint === 'function'
      ? options.projectPoint
      : async () => ({ ok: false, message: '没有可用的投影入口。' })
  const intersect =
    typeof options.intersect === 'function'
      ? options.intersect
      : async () => ({ ok: false, message: '没有可用的求交入口。' })
  const intersectWithAnalytic =
    typeof options.intersectWithAnalytic === 'function'
      ? options.intersectWithAnalytic
      : async () => ({ ok: false, message: '没有可用的混合求交入口。' })
  const applyPlan =
    typeof options.applyPlan === 'function'
      ? options.applyPlan
      : async () => ({ ok: false, message: '没有可用的写入入口。' })
  const setPreview =
    typeof options.setPreview === 'function' ? options.setPreview : () => null
  const clearPreviewInjected =
    typeof options.clearPreview === 'function' ? options.clearPreview : () => {}
  const setDockPrompt =
    typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt =
    typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const recordEvent =
    typeof options.record === 'function' ? options.record : () => false
  const refresh =
    typeof options.refreshRibbon === 'function' ? options.refreshRibbon : () => {}
  const subscribeGeo =
    typeof options.subscribeGeo === 'function' ? options.subscribeGeo : null
  const isCommandToken =
    typeof options.isCommandToken === 'function' ? options.isCommandToken : null
  const reselectInjected =
    typeof options.reselect === 'function' ? options.reselect : () => ({})

  let active = false
  let kind = null
  /** 选中的对象 id（等分 1 条 / 相交 ≥2 条 / 打断首条=目标 / 修剪与延伸=边界）。 */
  let targetIds = []
  let selectionError = ''
  let values = {}
  let steps = []
  let stepIndex = 0
  let error = ''
  let committing = false
  let promptText = ''
  let lastSelectionSignature = ''
  let unsubscribeGeo = null
  let listening = false
  let previewRunning = false
  let previewPending = null
  let previewInfo = null
  let previewError = ''
  let pendingPlan = null
  let pendingSummary = ''
  let generation = 0
  /** 修剪/延伸的目标（点选后才有）。 */
  let pickTargetId = null
  let pickParameter = null
  let pickEnd = null
  let pickPoints = []
  let legacyParameters = []
  let splitMode = 'point'
  let splitYes = false
  /** 最近一次视口拾取（验收/调试）。 */
  let lastPick = null

  const label = () => labelOf(kind)

  function currentStep() {
    return stepIndex < steps.length ? steps[stepIndex] : null
  }

  function atConfirm() {
    return stepIndex >= steps.length
  }

  function recomputeSteps() {
    steps = curvePromptSteps(kind)
    if (stepIndex > steps.length) stepIndex = steps.length
  }

  function selectionSignature(state) {
    const ids = Array.isArray(state?.selectedIds)
      ? state.selectedIds
      : typeof state?.selectedId === 'string'
        ? [state.selectedId]
        : []
    return `${String(kind)}|${ids.join(',')}`
  }

  /* ─────────────────────── 选择 / 重选 ─────────────────────── */

  function validateSelection(state) {
    const review = resolveTarget(kind, state)
    if (review?.ok === true && Array.isArray(review.objectIds) && review.objectIds.length > 0) {
      targetIds = review.objectIds.filter((id) => typeof id === 'string' && id !== '')
      selectionError = ''
      return true
    }
    targetIds = []
    selectionError =
      typeof review?.message === 'string' && review.message !== ''
        ? review.message
        : '选择不可用。'
    return false
  }

  function revalidateSelection(state) {
    if (validateSelection(state) !== true) {
      clearPreview()
      pendingPlan = null
      pendingSummary = ''
      render()
      return false
    }
    // 目标换了：修剪/延伸已点的目标作废，避免把旧点写进新曲线。
    pickTargetId = null
    pickParameter = null
    pickEnd = null
    pickPoints = []
    pendingPlan = null
    pendingSummary = ''
    render()
    requestPreview()
    return true
  }

  /* ─────────────────────── 提示行 ─────────────────────── */

  function stepDefault(step) {
    if (step.id === 'segments') return '2'
    if (step.id === 'distance') return '1'
    if (step.id === 'mode') return splitMode
    return '—'
  }

  function stepChips(step) {
    if (step.id === 'mode') {
      return step.choices.map((choice) => ({
        label: choice.label,
        value: choice.value,
        active: splitMode === choice.value,
        title: `打断方式：${choice.label}`,
        run: () => applyStepValue(step, choice.value),
      }))
    }
    if (step.id === 'segments') {
      return [2, 3, 4, 5, 6, 8, 10, 12].map((value) => ({
        label: String(value),
        value: String(value),
        title: `分为 ${value} 段`,
        run: () => chooseStepValue(step, String(value)),
      }))
    }
    if (step.id === 'distance') {
      return [0.1, 0.2, 0.5, 1, 2, 5].map((value) => ({
        label: `${value} m`,
        value: String(value),
        title: `间距 ${value} m`,
        run: () => chooseStepValue(step, String(value)),
      }))
    }
    return []
  }

  function optionChips() {
    const rows = []
    if (kind === 'intersect') {
      rows.push({
        label: `Split ${splitYes ? 'Yes' : 'No'}`,
        value: 'split',
        active: splitYes,
        title: '相交后是否按交点直接打断曲线（一条 undo）',
        run: () => toggleSplit(),
      })
    }
    if (kind === 'trim') {
      rows.push({
        label: pickTargetId === null ? '点选目标段' : `目标 ${pickTargetId}`,
        value: 'target',
        active: pickTargetId !== null,
        title: '在视口里点选要移除的目标段',
        run: () =>
          say('在视口里点选要移除的目标段（点曲线本身，不是切割边）。', 'info'),
      })
    }
    if (kind === 'extend') {
      rows.push({
        label: pickTargetId === null ? '点选曲线端部' : `目标 ${pickTargetId}`,
        value: 'target',
        active: pickTargetId !== null,
        title: '在视口里点选要延伸的曲线端部（靠哪端就延伸哪端）',
        run: () => say('在视口里点选要延伸的曲线端部。', 'info'),
      })
    }
    if (kind === 'split' && splitMode === 'point') {
      rows.push({
        label: `拾取点 ${pickPoints.length}`,
        value: 'points',
        active: pickPoints.length > 0,
        title: '在视口里点目标曲线，或输入 x,y,z；Enter 应用',
        run: () => say('在视口里点目标曲线，或输入 x,y,z。', 'info'),
      })
    }
    return rows
  }

  function promptOptions() {
    if (selectionError !== '') {
      return [
        {
          label: '重新选择',
          value: '',
          title: '清空当前选择并重新进入选择阶段（不写文档）',
          run: () => reselect(),
        },
        { label: '取消 Esc', value: '', title: '取消（不写文档）', run: () => cancel() },
      ]
    }
    const rows = [...optionChips()]
    const step = currentStep()
    if (step !== null) rows.push(...stepChips(step))
    if (stage() === 'pick') {
      rows.push({
        label: '应用 Enter',
        value: '',
        title: '按当前拾取结果写入（一条 undo）',
        run: () => void apply(),
      })
    }
    if (stage() === 'confirm' && pendingPlan !== null) {
      rows.push({
        label: '应用 Enter',
        value: '',
        title: '应用预览（一条 undo）',
        run: () => void apply(),
      })
    }
    rows.push({ label: '取消 Esc', value: '', title: '取消本次命令（不写文档）', run: () => cancel() })
    return rows
  }

  /** 当前阶段：选择失败/参数/目标拾取/确认。 */
  function stage() {
    if (!active) return 'idle'
    if (selectionError !== '') return 'selection-error'
    if (kind === 'trim' || kind === 'extend') {
      if (pickTargetId === null) return 'pick'
      return 'confirm'
    }
    if (kind === 'split') {
      if (splitMode === 'parameter') return atConfirm() ? 'confirm' : 'prompt'
      return pendingPlan !== null ? 'confirm' : 'pick'
    }
    return atConfirm() ? 'confirm' : 'prompt'
  }

  function render() {
    if (!active) {
      promptText = ''
      return
    }
    if (selectionError !== '') {
      promptText = `${label()}：选择不可用——${selectionError}（点「重新选择」或 Esc 取消）`
    } else if (error !== '') {
      promptText = `${label()}：${error}（原地修改后重试；Esc 取消）`
    } else if (committing) {
      promptText = `${label()}：正在处理…`
    } else if (kind === 'trim' || kind === 'extend') {
      const verbs = kind === 'trim' ? '要移除的目标段' : '要延伸的曲线端部'
      if (pickTargetId === null) {
        promptText =
          `${label()}：已选切割边/边界 ${targetIds.length} 条（${idsSummary(targetIds)}）` +
          `；在视口里点选${verbs}（Enter 应用，Esc 取消）`
      } else {
        const extra =
          kind === 'trim'
            ? `移除 ${formatScalar(pickParameter ?? 0)} 附近一段`
            : `沿 ${pickEnd === 'start' ? '起点' : '终点'}方向延伸`
        promptText =
          `${label()}：目标 ${pickTargetId}（${extra}）` +
          `${previewError !== '' ? `；预览失败：${previewError}` : ''}` +
          `；${pendingSummary === '' ? '计算中…' : pendingSummary}（Enter 应用，Esc 取消）`
      }
    } else if (kind === 'split') {
      if (splitMode === 'parameter' && !atConfirm()) {
        const step = currentStep()
        promptText =
          `${label()}（第 ${stepIndex + 1}/${steps.length} 步）${step?.label ?? '方式'}` +
          ` <${stepDefault(step)}>（Enter 下一步，Backspace 回退，Esc 取消）`
      } else {
        const modeText =
          splitMode === 'point'
            ? `按拾取点（已拾取 ${pickPoints.length} 个）`
            : splitMode === 'intersection'
              ? '按交点'
              : '按参数'
        promptText =
          `${label()}：${modeText}；目标 ${idsSummary(targetIds.slice(0, 1))}` +
          `${previewError !== '' ? `；预览失败：${previewError}` : ''}` +
          `；${pendingSummary === '' ? '尚未生成预览' : pendingSummary}` +
          '（Enter 应用，Esc 取消）'
      }
    } else {
      const step = currentStep()
      if (step === null) {
        promptText =
          `${label()}：${idsSummary(targetIds)}` +
          `${previewError !== '' ? `；预览失败：${previewError}` : ''}` +
          `；${pendingSummary === '' ? '尚未生成预览' : pendingSummary}` +
          '（Enter 应用，Esc 取消）'
      } else {
        promptText =
          `${label()}（第 ${stepIndex + 1}/${steps.length} 步）${step.label} <${stepDefault(step)}>` +
          `（${idsSummary(targetIds)}；Enter 下一步，Backspace 回退，Esc 取消）`
      }
    }
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // dock 未挂载（纯 Node 测试）。
    }
  }

  function inlineError(message) {
    error = typeof message === 'string' ? message : String(message)
    render()
    return { ok: false, output: error, close: false, executed: false }
  }

  function clearInlineError() {
    error = ''
  }

  /* ─────────────────────── 预览 ─────────────────────── */

  function clearPreview() {
    previewInfo = null
    pendingPlan = null
    pendingSummary = ''
    previewError = ''
    try {
      setPreview(null)
    } catch {
      // 视口未挂载。
    }
  }

  function previewSignature() {
    return `${kind}|${targetIds.join(',')}|${stepIndex}|${JSON.stringify(values)}|${pickTargetId}|${pickParameter}|${pickEnd}|${pickPoints.length}|${splitYes}`
  }

  function requestPreview() {
    if (!active || committing || selectionError !== '') return
    // 参数还没填完：不请求预览，也不把“缺参数”写成预览失败（提示行在步骤里）。
    if ((kind === 'divide' || kind === 'divideDistance') && !atConfirm()) {
      clearPreview()
      render()
      return
    }
    if (kind === 'split' && splitMode === 'parameter' && !atConfirm()) {
      clearPreview()
      render()
      return
    }
    if (kind === 'trim' || kind === 'extend') {
      if (pickTargetId === null) {
        clearPreview()
        render()
        return
      }
    }
    if (kind === 'split' && splitMode === 'point' && pickPoints.length === 0) {
      clearPreview()
      render()
      return
    }
    if (previewRunning) {
      previewPending = true
      return
    }
    previewPending = true
    void runPreviewLoop()
  }

  async function runPreviewLoop() {
    previewRunning = true
    try {
      while (previewPending === true) {
        previewPending = false
        const jobGeneration = generation
        let result
        try {
          result = await computePreview()
        } catch (failure) {
          result = {
            ok: false,
            message: failure instanceof Error ? failure.message : String(failure),
          }
        }
        if (!active || jobGeneration !== generation) continue
        if (result?.ok === true) {
          previewError = ''
          previewInfo = result
          pendingPlan = result.plan
          pendingSummary = result.summary
          try {
            setPreview(result.preview ?? null)
          } catch {
            // 视口未挂载。
          }
        } else {
          previewError =
            typeof result?.message === 'string' && result.message !== ''
              ? result.message
              : '预览失败。'
          previewInfo = null
          pendingPlan = null
          pendingSummary = ''
          try {
            setPreview(null)
          } catch {
            // 同上。
          }
        }
        render()
      }
    } finally {
      previewRunning = false
    }
  }

  async function computePreview() {
    if (kind === 'divide' || kind === 'divideDistance') {
      const request =
        kind === 'divide'
          ? { segments: values.segments }
          : { distance: values.distance }
      if (kind === 'divide' && !(Number.isInteger(request.segments) && request.segments >= 2)) {
        return { ok: false, message: '段数必须是 ≥2 的整数（NumberOfSegments）。' }
      }
      if (kind === 'divideDistance' && !(Number.isFinite(request.distance) && request.distance > 0)) {
        return { ok: false, message: '间距必须是 >0 的有限数（米）。' }
      }
      const objectId = targetIds[0]
      const result = await divideObject(objectId, request)
      if (result?.ok !== true) return result
      const division = result.division
      const points = (division.points ?? []).map((entry) => entry.point).filter(Boolean)
      const summary =
        kind === 'divide'
          ? `${division.segments} 段、${points.length} 个等分点（段长 ${formatNumber(
              division.length / Math.max(1, division.segments),
            )} m）`
          : `${division.segments} 个完整间距、${points.length} 个等分点，末端余 ${formatNumber(
              division.remainder,
            )} m（曲线长 ${formatNumber(division.length)} m）`
      const payloads = divisionPointPayloads(division)
      return {
        ok: true,
        summary: payloads.length === 0 ? `${summary}；没有内部分点` : summary,
        plan: {
          actions: payloads.length === 0 ? [] : [{ op: 'create', objects: payloads }],
          selectIds: [],
          summary,
          count: points.length,
        },
        preview: { points, paths: [], closed: false },
      }
    }

    if (kind === 'intersect') {
      const computed = await computeIntersections(targetIds)
      if (computed?.ok !== true) return computed
      const intersections = computed.intersections
      if (intersections.length === 0) {
        return { ok: false, message: '没有交点（未写入文档）。' }
      }
      const pointPayloads = []
      const seen = new Set()
      for (const hit of intersections) {
        if (!Array.isArray(hit.point)) continue
        const key = hit.point.map((value) => Math.round(value * 1e6) / 1e6).join(',')
        if (seen.has(key)) continue
        seen.add(key)
        pointPayloads.push({ kind: 'point', point: hit.point })
      }
      const actions = [{ op: 'create', objects: pointPayloads }]
      let summary = `${intersections.length} 个交点`
      if (splitYes === true) {
        const split = buildIntersectionSplit(targetIds, intersections)
        if (split?.ok !== true) return split
        if (split.actions.length > 0) actions.push(...split.actions)
        summary += `；Split=Yes：打断 ${split.splitIds.length} 条曲线`
      }
      return {
        ok: true,
        summary,
        plan: { actions, selectIds: [], summary, count: intersections.length },
        preview: { points: pointPayloads.map((payload) => payload.point), paths: [], closed: false },
      }
    }

    if (kind === 'split') {
      const targetId = targetIds[0]
      const computed = await computeSplitParameters(targetId)
      if (computed?.ok !== true) return computed
      const split = splitCurvePayloads(
        getGeoState().document,
        getCurve(targetId),
        computed.parameters,
      )
      if (split.ok !== true) return split
      const actions = [
        { op: 'create', objects: split.payloads },
        { op: 'delete', ids: [targetId] },
      ]
      const target = getCurve(targetId)
      const points = [...pickPoints]
      return {
        ok: true,
        summary: `打断为 ${split.payloads.length} 段（一条 undo）`,
        plan: { actions, selectIds: [], summary: `打断为 ${split.payloads.length} 段` },
        preview: {
          points,
          paths: target === undefined ? [] : previewPathsForPieces(target, split.payloads),
          closed: false,
        },
      }
    }

    if (kind === 'trim') {
      const target = getCurve(pickTargetId)
      if (target === undefined) return { ok: false, message: `目标曲线 ${pickTargetId} 已不存在。` }
      const cuts = await intersectionParameters(targetIdFor(target), targetIds)
      if (cuts?.ok !== true) return cuts
      const planned = trimIntervals(cuts.parameters, [pickParameter])
      if (planned.ok !== true) return planned
      const kept = piecesForIntervals(getGeoState().document, target, planned.kept)
      if (kept.ok !== true) return kept
      // 只有 trimmed-curve 段引用源；圆/弧段与直线/折线段都是字面坐标，可以
      // 在同一条脚本里删除源曲线（一条 undo 内完成“替换”）。
      const keepSource = kept.payloads.some((payload) => payload.kind === 'trimmed-curve')
      const actions = [{ op: 'create', objects: kept.payloads }]
      if (keepSource !== true) actions.push({ op: 'delete', ids: [target.id] })
      const summary =
        `移除 1 段、保留 ${kept.payloads.length} 段` +
        `${keepSource ? '（内核曲线源保留；文档引用约束）' : ''}（一条 undo）`
      return {
        ok: true,
        summary,
        plan: {
          actions,
          selectIds: [],
          summary,
        },
        preview: { points: [], paths: previewPathsForPieces(target, kept.payloads), closed: false },
      }
    }

    if (kind === 'extend') {
      const target = getCurve(pickTargetId)
      if (target === undefined) return { ok: false, message: `目标曲线 ${pickTargetId} 已不存在。` }
      const boundaries = targetIds.map((id) => getCurve(id)).filter((object) => object !== undefined)
      const planned = extendPlan(
        getGeoState().document,
        target,
        pickEnd ?? 'end',
        boundaries,
      )
      if (planned.ok !== true) return planned
      const patch = patchForExtend(target, planned.fields)
      return {
        ok: true,
        summary: `延伸 ${formatNumber(planned.extension)} m（交点 ${planned.point
          .map((value) => formatNumber(value))
          .join(', ')}）`,
        plan: {
          actions: [{ op: 'update', patches: [{ id: target.id, patch }] }],
          selectIds: [target.id],
          summary: `延伸 ${formatNumber(planned.extension)} m`,
        },
        preview: { points: [planned.point], paths: previewPathsForExtended(target, planned.fields), closed: false },
      }
    }

    return { ok: false, message: `未知的曲线命令：${String(kind)}。` }
  }

  function targetIdFor(object) {
    return typeof object?.id === 'string' ? object.id : ''
  }

  function patchForExtend(object, fields) {
    if (object.kind === 'polyline') {
      return { points: fields.points, closed: fields.closed === true }
    }
    return { start: fields.start, end: fields.end, ...(fields.through === undefined ? {} : { through: fields.through }) }
  }

  async function divideObject(objectId, request) {
    const object = getCurve(objectId)
    if (object === undefined) return { ok: false, message: `曲线 ${objectId} 已不存在。` }
    if (isAnalyticCurveObject(object)) {
      return analyticDivision(getGeoState().document, object, request)
    }
    if (!isKernelCurveObject(object)) {
      return { ok: false, message: `曲线 ${object.id} 是 ${object.kind}，不能等分。` }
    }
    const result = await divide(objectId, request)
    if (result?.ok !== true) return result
    return { ok: true, division: result.division }
  }

  /** 多曲线两两求交（每对只算一次），内核曲线走内核、直线/折线走解析。 */
  async function computeIntersections(ids) {
    const all = []
    for (let left = 0; left < ids.length; left += 1) {
      for (let right = left + 1; right < ids.length; right += 1) {
        const a = ids[left]
        const b = ids[right]
        const objectA = getCurve(a)
        const objectB = getCurve(b)
        if (objectA === undefined || objectB === undefined) {
          return { ok: false, message: `曲线 ${objectA === undefined ? a : b} 已不存在。` }
        }
        let pair
        if (isAnalyticCurveObject(objectA) && isAnalyticCurveObject(objectB)) {
          pair = analyticIntersections(getGeoState().document, objectA, objectB)
        } else if (isAnalyticCurveObject(objectA)) {
          // 内核对象是 B：mixed 返回的 parameterA 属于 B、parameterB 属于 A。
          const mixed = await mixedIntersections(objectB, objectA)
          if (mixed?.ok !== true) return mixed
          pair = {
            ok: true,
            intersections: mixed.intersections.map((hit) => ({
              point: hit.point,
              parameterA: hit.parameterB,
              parameterB: hit.parameterA,
              separation: hit.separation,
            })),
          }
        } else if (isAnalyticCurveObject(objectB)) {
          pair = await mixedIntersections(objectA, objectB)
        } else {
          pair = await intersect(a, b)
        }
        if (pair?.ok !== true) return pair
        const rows = Array.isArray(pair.intersections) ? pair.intersections : []
        for (const hit of rows) {
          all.push({ ...hit, a, b })
        }
      }
    }
    // 全局去重（同一位置的交点只建一个点对象）。
    const seen = new Set()
    const intersections = []
    for (const hit of all) {
      if (!Array.isArray(hit.point)) continue
      const key = hit.point.map((value) => Math.round(value * 1e6) / 1e6).join(',')
      if (seen.has(key)) continue
      seen.add(key)
      intersections.push(hit)
    }
    return { ok: true, intersections }
  }

  /** Split=Yes：每个曲线对象按自己的交点参数打断（只处理开放曲线）。 */
  function buildIntersectionSplit(ids, intersections) {
    const actions = []
    const splitIds = []
    for (const id of ids) {
      const object = getCurve(id)
      if (object === undefined) continue
      if (isClosedCurveObject(object)) {
        return {
          ok: false,
          message: `曲线 ${id} 是闭合曲线：Split=Yes 需要打断成多段，会跨接缝；请改用 Split=No 只建交点，或先修剪。`,
        }
      }
      const parameters = []
      for (const hit of intersections) {
        if (hit.a === id) parameters.push(hit.parameterA)
        if (hit.b === id) parameters.push(hit.parameterB)
      }
      const unique = [...new Set(parameters)].filter(
        (value) => Number.isFinite(value) && value > 1e-9 && value < 1 - 1e-9,
      )
      if (unique.length === 0) continue
      const split = splitCurvePayloads(getGeoState().document, object, unique)
      if (split.ok !== true) return split
      actions.push({ op: 'create', objects: split.payloads })
      actions.push({ op: 'delete', ids: [id] })
      splitIds.push(id)
    }
    return { ok: true, actions, splitIds }
  }

  async function computeSplitParameters(targetId) {
    if (splitMode === 'parameter') {
      if (legacyParameters.length === 0) {
        return { ok: false, message: '先输入内部分割参数（例如 0.25,0.5）。' }
      }
      return { ok: true, parameters: legacyParameters }
    }
    if (splitMode === 'intersection') {
      const cutters = targetIds.slice(1)
      if (cutters.length === 0) {
        return { ok: false, message: '按交点打断需要至少 1 条切割曲线（选择里除目标外的曲线）。' }
      }
      const params = await intersectionParameters(targetId, cutters)
      if (params?.ok !== true) return params
      if (params.parameters.length === 0) {
        return { ok: false, message: '目标曲线与切割曲线没有交点（未写入文档）。' }
      }
      return params
    }
    // 按点：已拾取/输入的坐标投影到目标曲线得到参数。
    if (pickPoints.length === 0) {
      return { ok: false, message: '先点选目标曲线，或输入 x,y,z 坐标。' }
    }
    const parameters = []
    for (const point of pickPoints) {
      const projected = await projectPoint(targetId, point)
      if (projected?.ok !== true) return projected
      parameters.push(projected.parameter)
    }
    const unique = [...new Set(parameters)].filter(
      (value) => Number.isFinite(value) && value > 1e-9 && value < 1 - 1e-9,
    )
    if (unique.length === 0) {
      return { ok: false, message: '拾取点都落在目标曲线端点上，不能打断。' }
    }
    return { ok: true, parameters: unique.sort((left, right) => left - right) }
  }

  /**
   * 内核曲线 × 解析曲线（line/polyline）的混合求交。
   *
   * 解析曲线按段生成 2 点样条临时内核曲线，参数映射回整条解析曲线；返回值
   * 统一成 `{point, parameterA(B), separation}`：A 属于第一条参数（内核），
   * B 属于第二条（解析）。内核会话失败原文透出，不近似、不伪造交点。
   */
  async function mixedIntersections(kernelObject, analyticObject) {
    const segments = analyticSegmentsOf(getGeoState().document, analyticObject)
    if (segments.ok !== true) return segments
    const result = await intersectWithAnalytic(kernelObject.id, segments.segments)
    if (result?.ok !== true) return result
    const rows = Array.isArray(result.intersections) ? result.intersections : []
    return {
      ok: true,
      intersections: rows.map((hit) => ({
        point: hit.point,
        parameterA: hit.parameterKernel,
        parameterB: hit.parameterAnalytic,
        separation: hit.separation,
      })),
    }
  }

  /** 目标曲线与一组切割曲线的交点参数（目标侧）。 */
  async function intersectionParameters(targetId, cutterIds) {
    const target = getCurve(targetId)
    if (target === undefined) return { ok: false, message: `目标曲线 ${targetId} 已不存在。` }
    const parameters = []
    for (const cutterId of cutterIds) {
      if (cutterId === targetId) continue
      const cutter = getCurve(cutterId)
      if (cutter === undefined) continue
      let pair
      if (isAnalyticCurveObject(target) && isAnalyticCurveObject(cutter)) {
        pair = analyticIntersections(getGeoState().document, target, cutter)
        if (pair?.ok === true) {
          for (const hit of pair.intersections) parameters.push(hit.parameterA)
        }
      } else if (isAnalyticCurveObject(cutter)) {
        const mixed = await mixedIntersections(target, cutter)
        if (mixed?.ok !== true) return mixed
        for (const hit of mixed.intersections) parameters.push(hit.parameterA)
        pair = { ok: true, intersections: mixed.intersections }
      } else if (isAnalyticCurveObject(target)) {
        const mixed = await mixedIntersections(cutter, target)
        if (mixed?.ok !== true) return mixed
        for (const hit of mixed.intersections) parameters.push(hit.parameterB)
        pair = { ok: true, intersections: mixed.intersections }
      } else {
        pair = await intersect(targetId, cutterId)
        if (pair?.ok === true) {
          for (const hit of pair.intersections) parameters.push(hit.parameterA)
        }
      }
      if (pair?.ok !== true) return pair
    }
    const unique = [...new Set(parameters)]
      .filter((value) => Number.isFinite(value) && value > 1e-9 && value < 1 - 1e-9)
      .sort((left, right) => left - right)
    return { ok: true, parameters: unique }
  }

  /** 段 payload → 预览折线（直线两点，折线顶点，trimmed 用源采样近似）。 */
  function previewPathsForPieces(target, payloads) {
    const document = getGeoState().document
    const paths = []
    for (const payload of payloads) {
      if (payload.kind === 'line') {
        paths.push([payload.start, payload.end])
        continue
      }
      if (payload.kind === 'polyline') {
        paths.push(payload.points)
        continue
      }
      if (payload.kind === 'arc') {
        const sampled = arcSamplePoints(payload.start, payload.through, payload.end)
        if (sampled.length >= 2) paths.push(sampled)
        continue
      }
      // trimmed-curve：按源曲线采样近似出预览（不写文档）。
      const source = getCurve(payload.source)
      if (source === undefined) continue
      let points = []
      if (isAnalyticCurveObject(source)) {
        const flat = flatPolylineOf(document, source)
        points = flat?.ok === true ? flat.points : []
      } else {
        const sampled = sampleCurveObject(document, source)
        points = Array.isArray(sampled?.points) ? sampled.points : []
      }
      if (points.length < 2) continue
      const path = []
      for (let index = 0; index < points.length; index += 1) {
        const t = index / (points.length - 1)
        if (t < payload.start - 1e-9) continue
        if (t > payload.end + 1e-9) break
        path.push(points[index])
      }
      if (path.length >= 2) paths.push(path)
    }
    return paths
  }

  function previewPathsForExtended(target, fields) {
    if (target.kind === 'line') return [[fields.start, fields.end]]
    if (target.kind === 'polyline') return [fields.points]
    if (target.kind === 'arc') {
      const sampled = arcSamplePoints(fields.start, fields.through, fields.end)
      return sampled.length >= 2 ? [sampled] : []
    }
    return []
  }

  /* ─────────────────────── 步骤推进 ─────────────────────── */

  function applyStepValue(step, text) {
    if (step.id === 'segments') {
      const parsed = parseDivideSegments(text)
      if (!parsed.ok) return parsed
      values.segments = parsed.value
      return { ok: true, output: `段数 = ${parsed.value}`, advance: true }
    }
    if (step.id === 'distance') {
      const parsed = parseDivideDistance(text)
      if (!parsed.ok) return parsed
      values.distance = parsed.value
      return { ok: true, output: `间距 = ${formatScalar(parsed.value)} m`, advance: true }
    }
    if (step.id === 'mode') {
      const mode = parseSplitMode(text)
      if (mode === undefined) {
        return { ok: false, message: '打断方式要输入 point / intersection / parameter（或 点 / 交点 / 参数）。' }
      }
      splitMode = mode
      if (mode === 'parameter') {
        // 进入参数步骤：在 mode 之后追加一个参数文本步骤。
        steps = [...curvePromptSteps('split'), {
          id: 'parameters',
          kind: 'text',
          label: '分割参数（逗号分隔）',
          hint: '归一化参数，例如 0.25,0.5',
        }]
      } else {
        steps = curvePromptSteps('split')
      }
      if (kind === 'split' && mode !== 'parameter') {
        // “按点/按交点”没有后续参数步骤：直接进入拾取/确认。
        stepIndex = steps.length
      }
      return {
        ok: true,
        output: `打断方式 = ${mode === 'point' ? '按拾取点' : mode === 'intersection' ? '按交点' : '按参数'}`,
        advance: mode === 'parameter',
      }
    }
    if (step.id === 'parameters') {
      const parsed = parseCurveParameters(text)
      if (!parsed.ok) return parsed
      legacyParameters = parsed.parameters
      return { ok: true, output: `参数 = ${parsed.parameters.join(',')}`, advance: true }
    }
    return { ok: false, message: `未知的参数步骤：${String(step.id)}。` }
  }

  function advance() {
    clearInlineError()
    if (stepIndex + 1 >= steps.length) {
      stepIndex = steps.length
    } else {
      stepIndex += 1
    }
    render()
    requestPreview()
    refresh()
  }

  function chooseStepValue(step, text) {
    if (!active || committing || selectionError !== '') return { ok: false }
    const applied = applyStepValue(step, text)
    if (applied.ok !== true) return inlineError(applied.message)
    if (applied.advance === true) {
      advance()
    } else {
      clearInlineError()
      render()
      requestPreview()
    }
    const step2 = currentStep()
    return {
      ok: true,
      output: `${applied.output}；${
        step2 === null
          ? confirmInstruction()
          : `请输入${step2.label}。`
      }`,
      close: false,
      executed: false,
    }
  }

  function confirmInstruction() {
    if (kind === 'trim') return '在视口里点选要移除的目标段；Enter 应用，Esc 取消。'
    if (kind === 'extend') return '在视口里点选要延伸的曲线端部；Enter 应用，Esc 取消。'
    if (kind === 'split' && splitMode === 'point') {
      return '在视口里点目标曲线（或输入 x,y,z）；Enter 应用，Esc 取消。'
    }
    if (pendingPlan !== null) return '预览就绪：Enter 应用（一条 undo），Esc 取消。'
    return '预览计算中：稍候按 Enter 应用，Esc 取消。'
  }

  function submitEnter() {
    if (!active) return null
    if (committing) {
      return { ok: false, output: `${label()}正在处理，请稍候…`, close: false, executed: false }
    }
    if (selectionError !== '') return inlineError(`选择不可用：${selectionError}`)
    const step = currentStep()
    if (step !== null) {
      if (step.id === 'mode') {
        // Enter 接受默认（point）。
        return chooseStepValue(step, splitMode)
      }
      if (step.id === 'parameters') {
        if (legacyParameters.length === 0) {
          return inlineError('输入逗号分隔的归一化参数，例如 0.25,0.5。')
        }
        advance()
        return { ok: true, output: confirmInstruction(), close: false, executed: false }
      }
      const applied = applyStepValue(step, stepDefault(step))
      if (applied.ok !== true) return inlineError(applied.message)
      advance()
      return { ok: true, output: `${applied.output}；${confirmInstruction()}`, close: false, executed: false }
    }
    if (kind === 'trim' || kind === 'extend') {
      if (pickTargetId === null) {
        return inlineError(kind === 'trim' ? '先在视口里点选要移除的目标段。' : '先在视口里点选要延伸的曲线端部。')
      }
    }
    if (pendingPlan === null) {
      requestPreview()
      return {
        ok: true,
        output: previewError !== '' ? previewError : `${label()}：预览计算中…`,
        close: false,
        executed: false,
      }
    }
    void apply()
    return { ok: true, output: `正在应用${label()}…`, close: false, executed: false }
  }

  /* ─────────────────────── 目标拾取（视口点击 / 坐标输入） ─────────────────────── */

  /**
   * 视口点选：修剪/延伸的目标段、端部，或打断的拾取点。
   *
   * `point` 是射线与曲线折线的交点（视口 `pickAt` 带出的坐标）；投影到精确
   * 曲线上由注入的 `projectPoint` 完成。
   *
   * @returns {{ok:boolean, output?:string, message?:string}}
   */
  async function pickAt(objectId, point) {
    if (!active || committing || selectionError !== '') {
      return { ok: false, message: '当前没有等待拾取的曲线命令。' }
    }
    const object = getCurve(objectId)
    if (object === undefined) return { ok: false, message: `曲线 ${objectId} 已不存在。` }
    lastPick = { objectId, point: Array.isArray(point) ? [...point] : null }
    if (kind === 'trim' || kind === 'extend') {
      if (targetIds.includes(objectId)) {
        return {
          ok: false,
          message:
            kind === 'trim'
              ? '这条是切割边；请点选目标曲线本身要移除的那一段。'
              : '这条是边界；请点选要延伸的目标曲线端部。',
        }
      }
      if (kind === 'extend') {
        const end = nearestCurveEnd(getGeoState().document, object, point)
        if (end === null) {
          return {
            ok: false,
            message: `曲线 ${objectId} 是 ${object.kind}：延伸只支持直线/圆弧/开放多段线（样条会改形，明确不支持）。`,
          }
        }
        pickTargetId = objectId
        pickEnd = end
      } else {
        const projected = await projectPoint(objectId, point)
        if (projected?.ok !== true) return projected
        pickTargetId = objectId
        pickParameter = projected.parameter
      }
      clearInlineError()
      render()
      requestPreview()
      return { ok: true, output: `${kind === 'trim' ? '已点选目标段' : '已点选曲线端部'}：${objectId}` }
    }
    if (kind === 'split' && splitMode === 'point') {
      if (isClosedCurveObject(object)) {
        const message =
          '闭合曲线不能按点打断（会跨接缝）；请改用修剪并点选要保留的段，或按交点打断开放曲线。'
        inlineError(message)
        return { ok: false, message }
      }
      const projected = await projectPoint(objectId, point)
      if (projected?.ok !== true) return projected
      if (!(projected.parameter > 1e-9 && projected.parameter < 1 - 1e-9)) {
        return { ok: false, message: '点落在曲线端点上，不能作为内部分割点。' }
      }
      if (objectId !== targetIds[0]) {
        return {
          ok: false,
          message: `按拾取点只打断目标曲线 ${targetIds[0]}；当前点的是 ${objectId}。`,
        }
      }
      pickPoints.push([point?.[0] ?? 0, point?.[1] ?? 0, point?.[2] ?? 0])
      clearInlineError()
      render()
      requestPreview()
      return { ok: true, output: `已拾取第 ${pickPoints.length} 个分割点（参数 ${formatNumber(projected.parameter, 4)}）。` }
    }
    return { ok: false, message: `${label()}不等待视口拾取；请直接在命令行输入。` }
  }

  /* ─────────────────────── 键盘 / 输入 ─────────────────────── */

  function onGlobalKeyDown(event) {
    if (!active || event?.defaultPrevented === true) return
    if (isEditableTarget(event?.target)) return
    const key = event?.key
    if (key === 'Escape') {
      event.preventDefault?.()
      event.stopPropagation?.()
      cancel()
      return
    }
    if (key === 'Enter') {
      event.preventDefault?.()
      event.stopPropagation?.()
      submitEnter()
      return
    }
    if (key === 'Backspace') {
      event.preventDefault?.()
      event.stopPropagation?.()
      backspace()
    }
  }

  function listen(on) {
    if (on === true && listening !== true) {
      listening = true
      try {
        globalThis.addEventListener?.('keydown', onGlobalKeyDown, true)
      } catch {
        listening = false
      }
    } else if (on !== true && listening === true) {
      listening = false
      try {
        globalThis.removeEventListener?.('keydown', onGlobalKeyDown, true)
      } catch {
        // 同上。
      }
    }
  }

  function backspace() {
    if (!active || committing || selectionError !== '') return false
    if (kind === 'trim' || kind === 'extend') {
      if (pickTargetId !== null) {
        pickTargetId = null
        pickParameter = null
        pickEnd = null
        clearPreview()
        render()
        say(`${label()}：已取消目标拾取，请重新点选。`, 'info')
        return true
      }
      say(`${label()}：没有可回退的步骤；Esc 取消。`, 'warn')
      return true
    }
    if (kind === 'split' && splitMode === 'point') {
      if (pickPoints.length > 0) {
        pickPoints.pop()
        clearPreview()
        render()
        requestPreview()
        say(`${label()}：撤回最后一个拾取点（剩 ${pickPoints.length} 个）。`, 'info')
        return true
      }
      if (pickTargetId !== null || atConfirm()) {
        splitMode = 'point'
        stepIndex = 0
        steps = curvePromptSteps('split')
        clearPreview()
        render()
        say(`${label()}：回到「打断方式」。`, 'info')
        return true
      }
      return true
    }
    if (steps.length === 0 || stepIndex === 0) {
      say(`${label()}：已经是第一步；Esc 取消。`, 'warn')
      return true
    }
    stepIndex -= 1
    clearInlineError()
    clearPreview()
    render()
    say(`${label()}：回到「${currentStep()?.label ?? '确认'}」。`, 'info')
    return true
  }

  /**
   * 命令历史/输入。返回 null 表示“不是本会话的输入”，交回 dock。
   */
  function submitInput(text) {
    if (!active) return null
    const raw = typeof text === 'string' ? text.trim() : ''
    if (committing) {
      return { ok: false, output: '正在处理曲线命令，请稍候…', close: false, executed: false }
    }
    if (raw === '') return submitEnter()
    const lower = raw.toLowerCase()
    if (CANCEL_TOKENS.includes(lower)) {
      cancel()
      return { ok: true, output: `已取消${label()}（未写入文档）。`, close: false, executed: false }
    }
    if (raw === '?' || raw === '？') {
      return { ok: true, output: helpText(), close: false, executed: false }
    }
    if (RESELECT_TOKENS.includes(lower) && selectionError !== '') return reselect()
    // 显式选项：split yes|no。
    const words = lower.split(/\s+/)
    const head = words[0] ?? ''
    if (kind === 'intersect' && (head === 'split' || head === 's' || head === '打断')) {
      const wanted = parseCurveYesNo(words[1] ?? '')
      if (wanted === undefined) {
        splitYes = splitYes !== true
      } else {
        splitYes = wanted
      }
      render()
      requestPreview()
      return {
        ok: true,
        output: `Split = ${splitYes ? 'Yes' : 'No'}`,
        close: false,
        executed: false,
      }
    }
    if (isCommandLike(raw, isCommandToken)) {
      cancel({ silent: true })
      return null
    }
    if (selectionError !== '') return inlineError(selectionError)

    // 修剪/延伸：没有文本参数，坐标输入可直接当拾取点。
    if ((kind === 'trim' || kind === 'extend') && pickTargetId === null) {
      const parsed = parseCurvePoint(raw)
      if (parsed.ok !== true) {
        return inlineError(
          kind === 'trim'
            ? '在视口里点选要移除的目标段（或在命令行输入 x,y,z 定位）。'
            : '在视口里点选要延伸的曲线端部（或在命令行输入 x,y,z 定位）。',
        )
      }
      const locate = nearestCurveAtPoint(parsed.point).then((hit) => {
        if (hit === null) return inlineError('没有找到离该坐标足够近的曲线。')
        return pickAt(hit.id, parsed.point)
      })
      return {
        ok: true,
        output: '定位曲线…',
        close: false,
        executed: false,
        pending: locate,
      }
    }

    const step = currentStep()
    if (step === null) {
      // 打断“按点”模式：输入 x,y,z 作为拾取点。
      if (kind === 'split' && splitMode === 'point') {
        const parsed = parseCurvePoint(raw)
        if (!parsed.ok) return inlineError(parsed.message)
        const task = projectPoint(targetIds[0], parsed.point).then((projected) => {
          if (projected?.ok !== true) return inlineError(projected.message ?? '投影失败。')
          if (!(projected.parameter > 1e-9 && projected.parameter < 1 - 1e-9)) {
            return inlineError('点落在曲线端点上，不能作为内部分割点。')
          }
          pickPoints.push(parsed.point)
          clearInlineError()
          render()
          requestPreview()
          return {
            ok: true,
            output: `已拾取第 ${pickPoints.length} 个分割点（参数 ${formatNumber(projected.parameter, 4)}）。`,
            close: false,
            executed: false,
          }
        })
        return { ok: true, output: '投影分割点…', close: false, executed: false, pending: task }
      }
      return inlineError(confirmInstruction())
    }
    return chooseStepValue(step, raw)
  }

  /** 在文档里找离坐标最近的曲线（修剪/延伸命令行坐标定位用）。 */
  async function nearestCurveAtPoint(point) {
    const state = getGeoState()
    const objects = Array.isArray(state?.document?.objects) ? state.document.objects : []
    let best = null
    for (const object of objects) {
      if (kind === 'trim' && targetIds.includes(object.id)) continue
      if (kind === 'extend' && targetIds.includes(object.id)) continue
      if (!isAnalyticCurveObject(object) && !isKernelCurveObject(object)) continue
      let distanceValue
      if (isAnalyticCurveObject(object)) {
        const nearest = nearestOnAnalyticCurve(state.document, object, point)
        if (nearest.ok !== true) continue
        distanceValue = nearest.distance
      } else {
        const projected = await projectPoint(object.id, point)
        if (projected?.ok !== true) continue
        distanceValue = projected.distance
      }
      if (best === null || distanceValue < best.distance) {
        best = { id: object.id, distance: distanceValue }
      }
    }
    const tolerance = Number.isFinite(getGeoState().document?.tolerance)
      ? getGeoState().document.tolerance
      : 1e-6
    return best !== null && best.distance <= Math.max(tolerance, 1e-3) ? best : null
  }

  function helpText() {
    const step = currentStep()
    const parts = [`${label()}：Enter 接受默认/下一步，Backspace 回退，Esc 取消`]
    if (step !== null) parts.push(`当前步骤：${step.label}（${step.hint}）`)
    if (kind === 'intersect') parts.push('选项：split yes|no（相交后直接打断）')
    if (kind === 'split') parts.push('打断方式：point / intersection / parameter')
    if (kind === 'trim') parts.push('先选切割边，再在视口点选要移除的目标段')
    if (kind === 'extend') parts.push('先选边界，再点目标曲线端部；样条/NURBS 不支持')
    return parts.join('；') + '。'
  }

  /* ─────────────────────── 应用 / 取消 ─────────────────────── */

  async function apply() {
    if (!active || committing) return { ok: false, message: `正在处理${label()}。` }
    if (selectionError !== '') return { ok: false, message: selectionError }
    if (pendingPlan === null) {
      const message = previewError !== '' ? previewError : '预览尚未就绪，请稍候。'
      inlineError(message)
      return { ok: false, message }
    }
    if (!Array.isArray(pendingPlan.actions) || pendingPlan.actions.length === 0) {
      const output = `${label()}：没有需要写入的对象（未写入文档）。`
      say(output, 'info')
      recordEvent('info', output)
      reset()
      refresh()
      return { ok: true, output, noWrite: true }
    }
    committing = true
    clearInlineError()
    render()
    let result
    try {
      result = await applyPlan(pendingPlan)
    } catch (failure) {
      result = { ok: false, message: failure instanceof Error ? failure.message : String(failure) }
    }
    committing = false
    if (result?.ok !== true) {
      const message =
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : `${label()}应用失败。`
      inlineError(`应用失败：${message}`)
      requestPreview()
      say(message, 'error')
      return { ok: false, message }
    }
    const summary = pendingSummary !== '' ? pendingSummary : label()
    const output = `已完成${label()}：${summary}（一条 undo，可用 u 撤销）。`
    say(output, 'info')
    recordEvent('info', output)
    reset()
    refresh()
    return { ok: true, output, ...result }
  }

  function reset() {
    active = false
    kind = null
    targetIds = []
    selectionError = ''
    values = {}
    steps = []
    stepIndex = 0
    error = ''
    committing = false
    previewPending = null
    previewInfo = null
    previewError = ''
    pendingPlan = null
    pendingSummary = ''
    pickTargetId = null
    pickParameter = null
    pickEnd = null
    pickPoints = []
    legacyParameters = []
    splitMode = 'point'
    splitYes = false
    lastPick = null
    generation += 1
    lastSelectionSignature = ''
    listening = false
    try {
      globalThis.removeEventListener?.('keydown', onGlobalKeyDown, true)
    } catch {
      // Node 环境没有全局键盘。
    }
    if (typeof unsubscribeGeo === 'function') unsubscribeGeo()
    unsubscribeGeo = null
    clearPreview()
    try {
      clearDockPrompt()
    } catch {
      // dock 未挂载。
    }
    promptText = ''
  }

  function cancel(cancelOptions = {}) {
    if (!active) return false
    const name = label()
    reset()
    refresh()
    try {
      clearPreviewInjected()
    } catch {
      // 视口未挂载。
    }
    if (cancelOptions?.silent !== true) {
      const output = `已取消${name}（未写入文档）。`
      say(output, 'info')
      recordEvent('hint', output)
    }
    return true
  }

  function reselect() {
    if (!active) {
      return { ok: false, output: '当前没有等待参数的曲线命令。', close: false, executed: false }
    }
    const name = label()
    const targetKind = kind
    reset()
    refresh()
    let result
    try {
      result = reselectInjected(targetKind)
    } catch (failure) {
      result = { ok: false, message: failure instanceof Error ? failure.message : String(failure) }
    }
    const failed = result !== null && typeof result === 'object' && result.ok === false
    const output = failed
      ? `重新选择失败：${typeof result.message === 'string' ? result.message : '未知原因'}`
      : `已取消${name}，重新选择曲线。`
    if (failed) say(output, 'error')
    else recordEvent('hint', output)
    return { ok: failed !== true, output, close: false, executed: false, active: false }
  }

  /* ─────────────────────── 启动 / 状态 ─────────────────────── */

  function start(nextKind, startOptions = {}) {
    if (!CURVE_PROMPT_KINDS.includes(nextKind)) {
      return { ok: false, message: `未知的曲线命令：${String(nextKind)}。` }
    }
    const state = getGeoState()
    if (state?.busy === true) {
      return { ok: false, message: '正在执行其它几何操作，请稍候。' }
    }
    if (state?.loaded !== true) {
      const reason =
        typeof state?.lastError === 'string' && state.lastError !== ''
          ? state.lastError
          : '几何文档尚未加载。'
      return { ok: false, message: reason }
    }
    if (active) reset()
    generation += 1
    active = true
    kind = nextKind
    error = ''
    committing = false
    previewPending = null
    previewInfo = null
    previewError = ''
    pendingPlan = null
    pendingSummary = ''
    pickTargetId = null
    pickParameter = null
    pickEnd = null
    pickPoints = []
    legacyParameters = []
    splitMode = 'point'
    splitYes = false
    stepIndex = 0
    values = {}
    if (startOptions.values !== undefined && startOptions.values !== null) {
      for (const [key, value] of Object.entries(startOptions.values)) values[key] = value
    }
    steps = curvePromptSteps(nextKind)
    if (startOptions.skipSteps === true) stepIndex = steps.length
    if (startOptions.split === true) splitYes = true
    lastSelectionSignature = selectionSignature(state)
    validateSelection(state)
    listen(true)
    if (subscribeGeo !== null) {
      unsubscribeGeo = subscribeGeo((snapshot) => {
        if (!active || committing) return
        const signature = selectionSignature(snapshot)
        if (signature === lastSelectionSignature) return
        lastSelectionSignature = signature
        revalidateSelection(snapshot)
      })
    }
    render()
    requestPreview()
    recordEvent(
      'echo',
      selectionError !== ''
        ? `${label()}：选择不可用（Esc 取消）`
        : `${label()}：${steps.length === 0 ? '确认' : `第 1/${steps.length} 步 ${steps[0].label}`}（Esc 取消）`,
    )
    refresh()
    return {
      ok: true,
      active: true,
      kind,
      prompt: promptText,
      ...(selectionError === '' ? {} : { message: selectionError }),
    }
  }

  function state() {
    return {
      active,
      kind,
      label: kind === null ? null : label(),
      stage: stage(),
      stepIndex,
      stepCount: steps.length,
      step: currentStep()?.id ?? null,
      stepLabel: currentStep()?.label ?? null,
      steps: steps.map((step) => ({ id: step.id, label: step.label })),
      values: { ...values },
      target: {
        objectIds: [...targetIds],
        splitMode,
        split: splitYes,
        pickTargetId,
        pickParameter,
        pickEnd,
        pickPoints: pickPoints.map((point) => [...point]),
        lastPick: lastPick === null ? null : { ...lastPick },
      },
      selectionError,
      prompt: promptText,
      error,
      busy: committing,
      preview:
        previewInfo === null
          ? null
          : {
              ok: true,
              summary: previewInfo.summary,
              planActions: pendingPlan?.actions?.length ?? 0,
              paths: Array.isArray(previewInfo.preview?.paths)
                ? previewInfo.preview.paths.length
                : 0,
              points: Array.isArray(previewInfo.preview?.points)
                ? previewInfo.preview.points.length
                : 0,
            },
      previewError,
      pending: pendingPlan !== null,
      summary: pendingSummary,
      chips: active
        ? promptOptions().map((chip) => ({
            label: chip.label,
            value: chip.value ?? '',
            active: chip.active === true,
          }))
        : [],
    }
  }

  function isActive() {
    return active
  }

  return {
    start,
    cancel,
    reselect,
    submitInput,
    submitEnter,
    backspace,
    pickAt,
    inputPreview: () => false,
    state,
    isActive,
    helpText,
  }
}
