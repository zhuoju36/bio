/**
 * 注释与点测量的 Rhino 式命令行逐步取点会话（P362）。
 *
 * 解决旧流程“必须先在文档里建独立 point 对象才能测量/标注”的痛点：
 *  - 覆盖 7 条命令：`dimension` / `text` / `leader` / `level` /
 *    `measure-distance` / `measure-angle` / `measure-area`；
 *  - 支持在视口直接鼠标点击（含对象捕捉/当前工作平面）或命令行敲坐标（x,y,z /
 *    @dx,dy,dz / 极坐标），不再要求预先存在 `pt-*` 点对象；
 *  - 测量类命令（`measure-*`）零文档写入，并在鼠标移动/输入中实时显示距离（含 Δx/Δy/Δz）、
 *    夹角或闭合多边形面积；
 *  - 标注类命令（`dimension`/`text`/`leader`/`level`）支持命令行直接输入标注文字、
 *    尺寸线偏移距离/默认值 Enter 提交；在一次 `createBatch` 中连同锚点创建（一条 undo），
 *    如果拾取命中已有点对象则直接复用其 id 不重复造点。
 *
 * 零 DOM / 零 three 依赖：可在 Node 单测直接验证。
 */

import { predictCreatedIdsFromCounters } from './geo-transform.js'
import {
  formatMeasurement,
  GEO_ANNOTATION_DEFAULT_PRECISION,
  measurePointAngle,
  measurePointDistance,
  measurePolygonArea,
} from './geo-annotation.js'
import {
  formatPromptPoint,
  formatPromptScalar,
  isPromptCancelToken,
  parsePromptNumber,
  parsePromptPoint,
} from './geo-prompt-utils.js'

export const ANNOTATION_PROMPT_KINDS = Object.freeze([
  'dimension',
  'text',
  'leader',
  'level',
  'measure-distance',
  'measure-angle',
  'measure-area',
])

export const ANNOTATION_PROMPT_LABELS = Object.freeze({
  dimension: '线性尺寸',
  text: '文字',
  leader: '引线',
  level: '标高',
  'measure-distance': '距离测量',
  'measure-angle': '角度测量',
  'measure-area': '面积测量',
})

/**
 * 基于原始三维坐标列表计算只读测量结果（零文档引用要求）。
 *
 * @param {'distance'|'angle'|'area'} kind
 * @param {number[][]} points
 */
export function measurementFromPoints(kind, points) {
  if (!Array.isArray(points) || points.length === 0) {
    return { ok: false, message: '测量需要先拾取点坐标。' }
  }
  if (kind === 'distance') {
    if (points.length < 2) return { ok: false, message: '距离测量需要 2 个点。' }
    const [a, b] = points
    const value = measurePointDistance(a, b)
    if (value === undefined) return { ok: false, message: '距离测量坐标无效。' }
    const dx = formatPromptScalar(b[0] - a[0])
    const dy = formatPromptScalar(b[1] - a[1])
    const dz = formatPromptScalar(b[2] - a[2])
    return {
      ok: true,
      kind,
      value,
      unit: 'm',
      text: `距离 ${formatMeasurement(kind, value)}（Δx=${dx}, Δy=${dy}, Δz=${dz}）`,
      points: points.map((p) => [...p]),
    }
  }
  if (kind === 'angle') {
    if (points.length < 3) return { ok: false, message: '角度测量需要 3 个点（第 2 点为顶点）。' }
    const value = measurePointAngle(points[0], points[1], points[2])
    if (value === undefined) {
      return { ok: false, message: '角度测量失败：存在重合点，请换三个不重合的点。' }
    }
    return {
      ok: true,
      kind,
      value,
      unit: '°',
      text: `角度 ${formatMeasurement(kind, value)}`,
      points: points.map((p) => [...p]),
    }
  }
  if (kind === 'area') {
    if (points.length < 3) return { ok: false, message: '面积测量至少需要 3 个点。' }
    const value = measurePolygonArea(points)
    return {
      ok: true,
      kind,
      value,
      unit: 'm²',
      text: `面积 ${formatMeasurement(kind, value)}`,
      points: points.map((p) => [...p]),
    }
  }
  return { ok: false, message: `未知的测量类型：${String(kind)}。` }
}

function measureKindOf(promptKind) {
  if (promptKind === 'measure-distance') return 'distance'
  if (promptKind === 'measure-angle') return 'angle'
  if (promptKind === 'measure-area') return 'area'
  return null
}

/**
 * 创建注释/测量命令行拾取会话。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState
 * @param {() => object|null} [options.getCPlane]
 * @param {(payloads:object[]) => Promise<object>} options.createBatch
 * @param {() => Promise<unknown>} [options.undo]
 * @param {(id:string) => void} [options.selectObject]
 * @param {(measurement:object) => void} options.recordMeasurement
 * @param {(on:boolean) => void} [options.setDrawActive]
 * @param {(preview:object|null) => void} [options.setPreview]
 * @param {(text:string|null) => void} [options.setHint]
 * @param {(prompt:object|null) => void} [options.setPrompt]
 * @param {() => void} [options.clearPrompt]
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {(kind:string, text:string) => void} [options.record]
 * @param {() => void} [options.refreshRibbon]
 * @param {(text:string) => boolean} [options.isCommandToken]
 */
export function createGeoAnnotationPromptSession(options = {}) {
  const getGeoState = typeof options.getGeoState === 'function' ? options.getGeoState : () => ({})
  const getCPlane = typeof options.getCPlane === 'function' ? options.getCPlane : () => null
  const createBatch =
    typeof options.createBatch === 'function'
      ? options.createBatch
      : async () => ({ ok: false, message: '未配置批量创建入口。' })
  const undo = typeof options.undo === 'function' ? options.undo : async () => {}
  const selectObject = typeof options.selectObject === 'function' ? options.selectObject : () => {}
  const recordMeasurement =
    typeof options.recordMeasurement === 'function' ? options.recordMeasurement : () => {}
  const setDrawActive = typeof options.setDrawActive === 'function' ? options.setDrawActive : () => {}
  const setPreview = typeof options.setPreview === 'function' ? options.setPreview : () => {}
  const setHint = typeof options.setHint === 'function' ? options.setHint : () => {}
  const setDockPrompt = typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt = typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const recordEvent = typeof options.record === 'function' ? options.record : () => {}
  const refresh = typeof options.refreshRibbon === 'function' ? options.refreshRibbon : () => {}
  const isCommandToken =
    typeof options.isCommandToken === 'function' ? options.isCommandToken : null

  let active = false
  let kind = null
  /** 已拾取的点列表：`{ point: [x,y,z], pointId: string|null }` */
  let picked = []
  let cursorPoint = null
  let stage = 'pick' // 'pick' | 'param'
  let paramValues = {}
  let error = ''
  let committing = false
  let promptText = ''

  const label = () => ANNOTATION_PROMPT_LABELS[kind] ?? '标注'

  function isMeasurement() {
    return measureKindOf(kind) !== null
  }

  function pointConstraint() {
    if (kind === 'text' || kind === 'level') return { min: 1, max: 1 }
    if (kind === 'dimension' || kind === 'measure-distance') return { min: 2, max: 2 }
    if (kind === 'measure-angle') return { min: 3, max: 3 }
    if (kind === 'leader') return { min: 2, max: 12 }
    if (kind === 'measure-area') return { min: 3, max: 64 }
    return { min: 1, max: 1 }
  }

  function liveMeasurementPreviewText() {
    const mk = measureKindOf(kind)
    if (mk === null) return ''
    const pts = picked.map((p) => p.point)
    const previewPts = cursorPoint !== null ? [...pts, cursorPoint] : pts
    if (mk === 'distance' && previewPts.length >= 2) {
      const res = measurementFromPoints('distance', previewPts.slice(0, 2))
      return res.ok ? res.text : ''
    }
    if (mk === 'angle' && previewPts.length >= 3) {
      const res = measurementFromPoints('angle', previewPts.slice(0, 3))
      return res.ok ? res.text : ''
    }
    if (mk === 'area' && previewPts.length >= 3) {
      const res = measurementFromPoints('area', previewPts)
      return res.ok ? res.text : ''
    }
    return ''
  }

  function syncViewportDrawState() {
    const needPick = active && !committing && stage === 'pick'
    try {
      setDrawActive(needPick)
    } catch {
      // headless
    }
  }

  function updateGuidePreview() {
    if (!active || stage !== 'pick') {
      setPreview(null)
      return
    }
    const pts = picked.map((entry) => entry.point)
    const previewPts = cursorPoint !== null ? [...pts, cursorPoint] : pts
    if (previewPts.length === 0) {
      setPreview(null)
      return
    }
    const paths = previewPts.length >= 2 ? [previewPts] : []
    setPreview({
      points: previewPts,
      paths,
      closed: kind === 'measure-area' && previewPts.length >= 3,
      mode: 'annotate',
    })
  }

  function promptOptions() {
    const opts = []
    if (stage === 'pick') {
      const { min } = pointConstraint()
      if ((kind === 'leader' || kind === 'measure-area') && picked.length >= min) {
        opts.push({
          label: '完成 Enter',
          value: '',
          title: `结束选点（已取 ${picked.length} 点）`,
          run: () => void submitInput(''),
        })
      }
      if (picked.length > 0) {
        opts.push({
          label: '撤销上一点',
          value: 'undo',
          title: '撤销最后拾取的点',
          run: () => {
            backspace()
          },
        })
      }
    } else if (stage === 'param') {
      if (kind === 'dimension') {
        for (const offsetZ of [0, 0.5, 1.0]) {
          opts.push({
            label: `偏移 Z=${offsetZ}`,
            value: `0,0,${offsetZ}`,
            title: `尺寸线偏移设为 [0,0,${offsetZ}] 并创建`,
            run: () => void submitInput(`0,0,${offsetZ}`),
          })
        }
      } else if (kind === 'text' || kind === 'leader') {
        opts.push({
          label: '使用默认文字',
          value: '',
          title: `使用「${paramValues.text}」创建`,
          run: () => void submitInput(''),
        })
      } else if (kind === 'level') {
        opts.push({
          label: '自动标高值',
          value: '',
          title: '按 Z 坐标自动格式化标高',
          run: () => void submitInput(''),
        })
      }
    }
    opts.push({
      label: '取消 Esc',
      value: '',
      title: `取消${label()}`,
      run: () => cancel(),
    })
    return opts
  }

  function render() {
    if (!active) {
      promptText = ''
      return
    }
    if (error !== '') {
      promptText = `${label()}：${error}（原地重试，Esc 取消）`
    } else if (committing) {
      promptText = `${label()}：正在写入文档…`
    } else if (stage === 'pick') {
      const { min, max } = pointConstraint()
      const nextIdx = picked.length + 1
      const stepLabel =
        kind === 'measure-angle' && nextIdx === 2
          ? '第 2/3 点（角顶点）'
          : max === min
            ? `第 ${nextIdx}/${min} 点`
            : `第 ${nextIdx} 点（已取 ${picked.length} 点，至少 ${min} 点）`
      const live = liveMeasurementPreviewText()
      const livePart = live !== '' ? ` · 实时：${live}` : ''
      const enterHint =
        max > min && picked.length >= min ? 'Enter 完成，' : ''
      promptText = `${label()}：在视口点击或输入 ${stepLabel} 坐标${livePart}（${enterHint}Backspace 退回，Esc 取消）`
    } else {
      if (kind === 'dimension') {
        promptText = `${label()}：输入尺寸线偏移向量 dx,dy,dz <${formatPromptPoint(paramValues.offset)}>（Enter 创建，Esc 取消）`
      } else if (kind === 'text' || kind === 'leader') {
        promptText = `${label()}：输入文字内容 <${paramValues.text}>（Enter 创建，Esc 取消）`
      } else if (kind === 'level') {
        const z = picked[0]?.point?.[2] ?? 0
        promptText = `${label()}：输入标高覆盖文字（留空按 Z=${formatPromptScalar(z)}m 自动生成；Enter 创建，Esc 取消）`
      }
    }
    syncViewportDrawState()
    updateGuidePreview()
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // headless
    }
  }

  function finish() {
    active = false
    committing = false
    error = ''
    cursorPoint = null
    try {
      setDrawActive(false)
    } catch {
      // ignore
    }
    try {
      setPreview(null)
    } catch {
      // ignore
    }
    try {
      clearDockPrompt()
    } catch {
      // ignore
    }
    refresh()
  }

  function inlineError(message) {
    error = typeof message === 'string' && message !== '' ? message : '输入无效。'
    render()
    return { ok: false, output: error, close: false, executed: false }
  }

  function commitMeasurement() {
    const mk = measureKindOf(kind)
    const result = measurementFromPoints(
      mk,
      picked.map((entry) => entry.point),
    )
    if (result.ok !== true) {
      return inlineError(result.message)
    }
    recordMeasurement(result)
    setHint(result.text)
    say(result.text, 'info')
    recordEvent('info', result.text)
    finish()
    return { ...result, executed: true, close: false }
  }

  async function commitAnnotation() {
    const state = getGeoState()
    const doc = state?.document
    const newPoints = []
    const resolvedRefs = []

    for (const entry of picked) {
      if (typeof entry.pointId === 'string' && entry.pointId !== '') {
        resolvedRefs.push(entry.pointId)
      } else {
        resolvedRefs.push({ newPointIndex: newPoints.length })
        newPoints.push({ kind: 'point', point: [...entry.point] })
      }
    }

    let predictedIds = []
    if (newPoints.length > 0) {
      const pointKinds = newPoints.map(() => 'point')
      predictedIds = predictCreatedIdsFromCounters(doc?.counters, pointKinds)
      if (!Array.isArray(predictedIds) || predictedIds.length !== pointKinds.length) {
        return inlineError('无法预测文档新点 id（文档计数器不可用）。')
      }
    }

    const finalRefs = resolvedRefs.map((ref) =>
      typeof ref === 'string' ? ref : predictedIds[ref.newPointIndex],
    )

    let annPayload
    if (kind === 'dimension') {
      annPayload = {
        kind: 'linear-dimension',
        start: finalRefs[0],
        end: finalRefs[1],
        offset: [...(paramValues.offset ?? [0, 0.5, 0])],
        precision: GEO_ANNOTATION_DEFAULT_PRECISION,
      }
    } else if (kind === 'text') {
      annPayload = {
        kind: 'text',
        position: finalRefs[0],
        text: paramValues.text,
        height: 0.35,
        rotation: 0,
      }
    } else if (kind === 'leader') {
      annPayload = {
        kind: 'leader',
        points: finalRefs,
        text: paramValues.text,
        height: 0.35,
      }
    } else if (kind === 'level') {
      annPayload = {
        kind: 'level',
        point: finalRefs[0],
        precision: GEO_ANNOTATION_DEFAULT_PRECISION,
        ...(paramValues.textOverride ? { textOverride: paramValues.textOverride } : {}),
      }
    } else {
      return inlineError(`未知标注类型：${String(kind)}`)
    }

    const payloads = [...newPoints, annPayload]
    committing = true
    render()
    const created = await createBatch(payloads)
    if (created?.ok !== true) {
      committing = false
      return inlineError(created?.message ?? `创建${label()}失败。`)
    }

    if (newPoints.length > 0 && Array.isArray(created.ids)) {
      const mismatch =
        created.ids.length < predictedIds.length ||
        predictedIds.some((id, idx) => created.ids[idx] !== id)
      if (mismatch) {
        await undo()
        committing = false
        return inlineError('创建标注期间文档被并发修改，已自动撤销，请重试。')
      }
    }

    const annId = Array.isArray(created.ids) ? created.ids.at(-1) : undefined
    if (typeof annId === 'string' && annId !== '') selectObject(annId)
    say(`已创建${label()}${annId ? ` ${annId}` : ''}（一条 undo）。`, 'info')
    recordEvent('info', `已创建${label()}${annId ? ` ${annId}` : ''}。`)
    finish()
    return { ok: true, id: annId, ids: created.ids, executed: true, close: false }
  }

  function advanceAfterPointsReady() {
    if (isMeasurement()) {
      return commitMeasurement()
    }
    stage = 'param'
    cursorPoint = null
    render()
    return { ok: true, stage: 'param' }
  }

  function start(nextKind) {
    if (!ANNOTATION_PROMPT_KINDS.includes(nextKind)) {
      return { ok: false, message: `不支持的注释/测量命令：${String(nextKind)}` }
    }
    const state = getGeoState()
    if (state?.busy === true) {
      return { ok: false, message: '正在执行几何操作，请稍候。' }
    }
    if (state?.loaded !== true) {
      return {
        ok: false,
        message:
          typeof state?.lastError === 'string' && state.lastError !== ''
            ? state.lastError
            : '几何文档尚未加载。',
      }
    }
    if (active) cancel({ silent: true })
    kind = nextKind
    active = true
    committing = false
    picked = []
    cursorPoint = null
    stage = 'pick'
    error = ''
    paramValues = {
      offset: [0, 0.5, 0],
      text: nextKind === 'leader' ? '引线标注' : '标注文字',
      textOverride: '',
    }
    render()
    return { ok: true, active: true, kind, stage }
  }

  function cancel(opts = {}) {
    if (!active) return false
    const title = label()
    finish()
    if (opts.silent !== true) {
      say(`已取消「${title}」（零写入）。`, 'info')
    }
    return true
  }

  function backspace() {
    if (!active || committing) return false
    error = ''
    if (stage === 'param') {
      stage = 'pick'
      picked.pop()
      render()
      return true
    }
    if (picked.length > 0) {
      picked.pop()
      render()
      return true
    }
    return false
  }

  function pickMove(point) {
    if (!active || committing || stage !== 'pick') return false
    cursorPoint = Array.isArray(point) && point.length >= 3 ? [point[0], point[1], point[2]] : null
    if (cursorPoint !== null && isMeasurement()) {
      const live = liveMeasurementPreviewText()
      if (live !== '') setHint(live)
      render()
      return true
    }
    updateGuidePreview()
    return true
  }

  function pickPoint(point, extra = {}) {
    if (!active || committing || stage !== 'pick') return false
    if (!Array.isArray(point) || point.length < 3) return false
    error = ''
    const coords = [point[0], point[1], point[2]]
    const pointId = typeof extra?.pointId === 'string' && extra.pointId !== '' ? extra.pointId : null
    picked.push({ point: coords, pointId })
    const { min, max } = pointConstraint()
    if (picked.length >= max || (max === min && picked.length >= min)) {
      return advanceAfterPointsReady()
    }
    render()
    return { ok: true, count: picked.length }
  }

  async function submitInput(rawText) {
    if (!active) return null
    const raw = String(rawText ?? '').trim()
    if (committing) return { ok: false, output: '正在写入文档，请稍候。', close: false, executed: false }
    if (isPromptCancelToken(raw)) {
      cancel()
      return { ok: true, output: '', close: false, executed: true }
    }
    if (stage === 'pick' && raw !== '' && !/^[-+@0-9]/.test(raw) && !raw.includes(',') && !raw.includes('<') && isCommandToken?.(raw)) {
      cancel({ silent: true })
      return null
    }

    error = ''
    if (stage === 'pick') {
      const { min } = pointConstraint()
      if (raw === '') {
        if (picked.length >= min) {
          const res = advanceAfterPointsReady()
          return res?.then ? await res : { ok: res?.ok !== false, output: res?.text ?? '', close: false, executed: true }
        }
        return inlineError(`还需拾取或输入第 ${picked.length + 1} 个点（至少 ${min} 个点）。`)
      }
      const basePoint = picked.at(-1)?.point ?? [0, 0, 0]
      const parsed = parsePromptPoint(raw, { basePoint, cplane: getCPlane() })
      if (!parsed.ok) return inlineError(parsed.message)
      const res = pickPoint(parsed.point)
      const awaited = res?.then ? await res : res
      return {
        ok: awaited?.ok !== false,
        output: awaited?.text ?? '',
        close: false,
        executed: true,
        result: awaited,
      }
    }

    // stage === 'param'
    if (kind === 'dimension') {
      if (raw !== '') {
        const parsed = parsePromptPoint(raw, { cplane: getCPlane() })
        if (!parsed.ok) {
          const single = parsePromptNumber(raw)
          if (single.ok) {
            paramValues.offset = [0, single.value, 0]
          } else {
            return inlineError('请输入尺寸线偏移向量 dx,dy,dz 或单个偏移距离。')
          }
        } else {
          paramValues.offset = parsed.point
        }
      }
      return commitAnnotation()
    }
    if (kind === 'text' || kind === 'leader') {
      if (raw !== '') paramValues.text = raw
      if (paramValues.text.trim() === '') return inlineError('文字内容不能为空。')
      return commitAnnotation()
    }
    if (kind === 'level') {
      paramValues.textOverride = raw
      return commitAnnotation()
    }
    return null
  }

  return {
    start,
    cancel,
    backspace,
    pickMove,
    pickPoint,
    submitInput,
    isActive: () => active,
    state: () => ({
      active,
      kind,
      stage,
      pickedCount: picked.length,
      picked: picked.map((p) => ({ point: [...p.point], pointId: p.pointId })),
      paramValues: { ...paramValues },
      promptText,
      error,
      committing,
    }),
  }
}
