/**
 * 变换 / 复制 / 镜像 / 阵列的 Rhino 式命令行逐步提示会话（P360）。
 *
 * 覆盖六条命令：
 *  - `move` / `copy`：第 1 步指定基点（拾取/输坐标/Enter 包围盒中心）→
 *    第 2 步指定目标点（拾取/输坐标/`@dx,dy,dz`/输入距离沿当前方向），支持橡皮筋引导线；
 *  - `rotate`：第 1 步旋转中心（拾取/坐标/Enter 包围盒中心）→ 第 2 步旋转角度（度）与旋转轴选项；
 *  - `scale`：第 1 步缩放基点（拾取/坐标/Enter 包围盒中心）→ 第 2 步比例系数（> 0，或拾取参考距离）；
 *  - `mirror`：Copy=是/否 开关 + 预设镜像面（CPlane/XY/YZ/ZX）或视口两点定对称平面；
 *  - `array`：矩形（X/Y/Z 数量与间距）或环形（中心 + 数量 + 总角度 + 轴）逐步确认。
 *
 * 零 DOM / 零 three 依赖：视口取点激活/预览与文档写入均由注入回调完成，
 * 可在 Node 单测直接覆盖完整状态机与零写入取消。
 */

import { ARRAY_MAX_ITEMS, ARRAY_RECT_COUNT_MAX, ARRAY_RECT_COUNT_MIN, ARRAY_RING_COUNT_MAX, ARRAY_RING_COUNT_MIN } from './geo-mirror-array.js'
import {
  formatPromptPoint,
  formatPromptScalar,
  isPromptCancelToken,
  isPromptReselectToken,
  parsePromptDirection,
  parsePromptNumber,
  parsePromptPoint,
} from './geo-prompt-utils.js'

export const TRANSFORM_PROMPT_KINDS = Object.freeze([
  'move',
  'copy',
  'rotate',
  'scale',
  'mirror',
  'array',
])

export const TRANSFORM_PROMPT_LABELS = Object.freeze({
  move: '移动',
  copy: '复制',
  rotate: '旋转',
  scale: '缩放',
  mirror: '镜像',
  array: '阵列',
})

const MIRROR_PRESET_LABELS = Object.freeze({
  cplane: '当前 CPlane',
  'world-xy': '世界 XY',
  'world-yz': '世界 YZ',
  'world-zx': '世界 ZX',
})

function samePoint(a, b) {
  return (
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-12
  )
}

function mirrorPresetFromToken(raw) {
  const token = String(raw ?? '').trim().toLowerCase()
  if (token === 'cplane' || token === 'cp' || token === '当前工作平面') return 'cplane'
  if (token === 'xy' || token === 'world-xy' || token === 'worldxy') return 'world-xy'
  if (token === 'yz' || token === 'world-yz' || token === 'worldyz') return 'world-yz'
  if (token === 'zx' || token === 'xz' || token === 'world-zx' || token === 'worldzx') {
    return 'world-zx'
  }
  return null
}

/**
 * 创建变换命令行提示会话。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState
 * @param {() => object|null} [options.getCPlane]
 * @param {(ids:string[]) => {error?:string, ids?:string[], center?:number[]}} options.resolveTargets
 * @param {(ids:string[], op:object) => Promise<object>} options.applyTransformOp
 * @param {(ids:string[], delta:number[]) => Promise<object>} options.applyCopy
 * @param {(ids:string[], plane:string|object, mode:string) => Promise<object>} options.applyMirror
 * @param {(ids:string[], values:object) => Promise<object>} options.applyArray
 * @param {(on:boolean) => void} [options.setDrawActive]
 * @param {(preview:object|null) => void} [options.setPreview]
 * @param {(prompt:object|null) => void} [options.setPrompt]
 * @param {() => void} [options.clearPrompt]
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {(kind:string, text:string) => void} [options.record]
 * @param {() => void} [options.refreshRibbon]
 * @param {(text:string) => boolean} [options.isCommandToken]
 * @param {(kind:string) => unknown} [options.reselect]
 */
export function createGeoTransformPromptSession(options = {}) {
  const getCPlane = typeof options.getCPlane === 'function' ? options.getCPlane : () => null
  const resolveTargets =
    typeof options.resolveTargets === 'function'
      ? options.resolveTargets
      : () => ({ error: '未配置目标解析入口。' })
  const applyTransformOp =
    typeof options.applyTransformOp === 'function'
      ? options.applyTransformOp
      : async () => ({ ok: false, message: '未配置变换执行入口。' })
  const applyCopy =
    typeof options.applyCopy === 'function'
      ? options.applyCopy
      : async () => ({ ok: false, message: '未配置复制执行入口。' })
  const applyMirror =
    typeof options.applyMirror === 'function'
      ? options.applyMirror
      : async () => ({ ok: false, message: '未配置镜像执行入口。' })
  const applyArray =
    typeof options.applyArray === 'function'
      ? options.applyArray
      : async () => ({ ok: false, message: '未配置阵列执行入口。' })
  const setDrawActive = typeof options.setDrawActive === 'function' ? options.setDrawActive : () => {}
  const setPreview = typeof options.setPreview === 'function' ? options.setPreview : () => {}
  const setDockPrompt = typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt = typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const recordEvent = typeof options.record === 'function' ? options.record : () => {}
  const refresh = typeof options.refreshRibbon === 'function' ? options.refreshRibbon : () => {}
  const isCommandToken =
    typeof options.isCommandToken === 'function' ? options.isCommandToken : null
  const reselect = typeof options.reselect === 'function' ? options.reselect : () => ({})

  let active = false
  let kind = null
  let targetIds = []
  let defaultCenter = [0, 0, 0]
  let stepIndex = 0
  let steps = []
  let values = {}
  let cursorPoint = null
  let error = ''
  let committing = false
  let promptText = ''

  const label = () => TRANSFORM_PROMPT_LABELS[kind] ?? '变换'

  function buildSteps() {
    if (kind === 'move' || kind === 'copy') {
      return [
        { id: 'base', kind: 'point', label: '指定基点（拾取点 / x,y,z）' },
        { id: 'target', kind: 'targetPoint', label: '指定第二点（拾取点 / @dx,dy,dz / 距离）' },
      ]
    }
    if (kind === 'rotate') {
      return [
        { id: 'center', kind: 'point', label: '指定旋转中心（拾取点 / x,y,z）' },
        { id: 'angle', kind: 'angle', label: '输入旋转角度（度）' },
      ]
    }
    if (kind === 'scale') {
      return [
        { id: 'center', kind: 'point', label: '指定缩放基点（拾取点 / x,y,z）' },
        { id: 'factor', kind: 'factor', label: '输入缩放系数（> 0）' },
      ]
    }
    if (kind === 'mirror') {
      return [
        {
          id: 'firstPoint',
          kind: 'mirrorStart',
          label: '指定镜像轴第一点（或选 CPlane / XY / YZ / ZX）',
        },
        {
          id: 'secondPoint',
          kind: 'mirrorSecond',
          label: '指定镜像轴第二点（确定对称面）',
        },
      ]
    }
    if (kind === 'array') {
      if (values.arrayMode === 'ring') {
        return [
          { id: 'arrayMode', kind: 'arrayMode', label: '阵列类型（矩形 rect / 环形 ring）' },
          { id: 'center', kind: 'point', label: '指定旋转中心（拾取点 / x,y,z）' },
          { id: 'count', kind: 'ringCount', label: '环形数量（2–200）' },
          { id: 'ringAngle', kind: 'ringAngle', label: '总填充角度（度，默认 360）' },
        ]
      }
      return [
        { id: 'arrayMode', kind: 'arrayMode', label: '阵列类型（矩形 rect / 环形 ring）' },
        { id: 'countX', kind: 'rectCount', axis: 'X', label: 'X 向数量（1–50）' },
        { id: 'countY', kind: 'rectCount', axis: 'Y', label: 'Y 向数量（1–50）' },
        { id: 'countZ', kind: 'rectCount', axis: 'Z', label: 'Z 向数量（1–50）' },
        { id: 'spacingX', kind: 'rectSpacing', axis: 'X', label: 'X 向间距（m）' },
        { id: 'spacingY', kind: 'rectSpacing', axis: 'Y', label: 'Y 向间距（m）' },
        { id: 'spacingZ', kind: 'rectSpacing', axis: 'Z', label: 'Z 向间距（m）' },
      ]
    }
    return []
  }

  function currentStep() {
    return steps[stepIndex] ?? null
  }

  function stepUsesViewportPick(step) {
    if (step === null) return false
    return (
      step.kind === 'point' ||
      step.kind === 'targetPoint' ||
      step.kind === 'mirrorStart' ||
      step.kind === 'mirrorSecond'
    )
  }

  function syncViewportDrawState() {
    const needPick = active && !committing && stepUsesViewportPick(currentStep())
    try {
      setDrawActive(needPick)
    } catch {
      // headless / test
    }
  }

  function updateGuidePreview() {
    if (!active) {
      setPreview(null)
      return
    }
    const step = currentStep()
    if (
      (kind === 'move' || kind === 'copy') &&
      step?.id === 'target' &&
      Array.isArray(values.basePoint) &&
      Array.isArray(cursorPoint)
    ) {
      setPreview({
        points: [values.basePoint, cursorPoint],
        paths: [[values.basePoint, cursorPoint]],
        mode: 'transform',
      })
      return
    }
    if (
      kind === 'mirror' &&
      step?.id === 'secondPoint' &&
      Array.isArray(values.firstPoint) &&
      Array.isArray(cursorPoint)
    ) {
      setPreview({
        points: [values.firstPoint, cursorPoint],
        paths: [[values.firstPoint, cursorPoint]],
        mode: 'transform',
      })
      return
    }
    setPreview(null)
  }

  function stepDefaultLabel(step) {
    if (step.id === 'base' || step.id === 'center') {
      const p = step.id === 'center' && kind === 'array' ? [0, 0, 0] : defaultCenter
      return formatPromptPoint(p)
    }
    if (step.id === 'target') return '0,0,0'
    if (step.id === 'angle') return `${formatPromptScalar(values.angleDeg)}°`
    if (step.id === 'factor') return `${formatPromptScalar(values.factor)}`
    if (step.id === 'firstPoint') return MIRROR_PRESET_LABELS[values.mirrorPreset] ?? '当前 CPlane'
    if (step.id === 'secondPoint') return '拾取第二点'
    if (step.id === 'arrayMode') return values.arrayMode === 'ring' ? 'ring 环形' : 'rect 矩形'
    if (step.id === 'count') return String(values.ringCount)
    if (step.kind === 'ringAngle') return `${formatPromptScalar(values.ringAngle)}°`
    if (step.kind === 'rectCount') return String(values[`count${step.axis}`])
    if (step.kind === 'rectSpacing') return `${formatPromptScalar(values[`spacing${step.axis}`])} m`
    return ''
  }

  function promptOptions() {
    const opts = []
    const step = currentStep()
    if (kind === 'mirror') {
      opts.push({
        label: `复制=${values.mirrorMode === 'copy' ? '是' : '否'}`,
        value: 'copy',
        active: values.mirrorMode === 'copy',
        title: '切换镜像时保留源对象（Copy）还是直接移动（Move）',
        run: () => {
          values.mirrorMode = values.mirrorMode === 'copy' ? 'move' : 'copy'
          error = ''
          render()
        },
      })
      if (step?.id === 'firstPoint') {
        for (const [key, title] of Object.entries(MIRROR_PRESET_LABELS)) {
          opts.push({
            label: title,
            value: key,
            active: values.mirrorPreset === key,
            title: `直接关于「${title}」镜像`,
            run: () => void commitMirrorPreset(key),
          })
        }
      }
    }
    if (kind === 'rotate') {
      for (const [axisKey, text] of [
        ['z', '轴=Z'],
        ['x', '轴=X'],
        ['y', '轴=Y'],
        ['cplane', '轴=CPlane'],
      ]) {
        opts.push({
          label: text,
          value: `axis=${axisKey}`,
          active: values.axisKey === axisKey,
          title: `绕 ${text.slice(2)} 旋转`,
          run: () => {
            values.axisKey = axisKey
            error = ''
            render()
          },
        })
      }
      if (step?.id === 'angle') {
        for (const deg of [45, 90, 180, -90]) {
          opts.push({
            label: `${deg}°`,
            value: String(deg),
            title: `旋转 ${deg}°`,
            run: () => void submitInput(String(deg)),
          })
        }
      }
    }
    if (kind === 'scale' && step?.id === 'factor') {
      for (const factor of [0.5, 1.5, 2, 3]) {
        opts.push({
          label: `×${factor}`,
          value: String(factor),
          title: `按 ${factor} 倍等比缩放`,
          run: () => void submitInput(String(factor)),
        })
      }
    }
    if ((kind === 'move' || kind === 'copy') && step?.id === 'base') {
      opts.push({
        label: '包围盒中心',
        value: formatPromptPoint(defaultCenter),
        title: '以选中对象包围盒中心作为基点',
        run: () => void submitInput(formatPromptPoint(defaultCenter)),
      })
      opts.push({
        label: '原点',
        value: '0,0,0',
        title: '以世界原点 (0,0,0) 作为基点',
        run: () => void submitInput('0,0,0'),
      })
    }
    if (kind === 'array' && step?.id === 'arrayMode') {
      opts.push({
        label: '矩形 (rect)',
        value: 'rect',
        active: values.arrayMode === 'rect',
        title: '按 X/Y/Z 行列矩形阵列',
        run: () => void submitInput('rect'),
      })
      opts.push({
        label: '环形 (ring)',
        value: 'ring',
        active: values.arrayMode === 'ring',
        title: '绕指定轴环形阵列',
        run: () => void submitInput('ring'),
      })
    }
    if (kind === 'array' && values.arrayMode === 'ring') {
      for (const [axisKey, text] of [
        ['cplane', '轴=CPlane'],
        ['z', '轴=Z'],
        ['x', '轴=X'],
        ['y', '轴=Y'],
      ]) {
        opts.push({
          label: text,
          value: `axis=${axisKey}`,
          active: values.ringAxis === axisKey,
          title: `环形阵列旋转轴设为 ${text.slice(2)}`,
          run: () => {
            values.ringAxis = axisKey
            error = ''
            render()
          },
        })
      }
    }
    opts.push({
      label: '重选',
      value: 'select',
      title: '清空当前选择并重新选取对象',
      run: () => {
        const currentKind = kind
        cancel({ silent: true })
        return reselect(currentKind)
      },
    })
    opts.push({
      label: '取消 Esc',
      value: '',
      title: '取消本次命令（零写入）',
      run: () => cancel(),
    })
    return opts
  }

  function render() {
    if (!active) {
      promptText = ''
      return
    }
    const step = currentStep()
    const summary = `已选 ${targetIds.length} 个对象`
    if (error !== '') {
      promptText = `${label()}：${error}（原地重试，Esc 取消）`
    } else if (committing) {
      promptText = `${label()}：正在应用…`
    } else if (step !== null) {
      const def = stepDefaultLabel(step)
      const tail = stepIndex + 1 >= steps.length ? 'Enter 执行' : 'Enter 下一步'
      promptText = `${label()}（第 ${stepIndex + 1}/${steps.length} 步）${step.label} <${def}>（${summary}；${tail}，Esc 取消）`
    }
    syncViewportDrawState()
    updateGuidePreview()
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // dock unmounted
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

  function axisVector(key) {
    if (key === 'x') return [1, 0, 0]
    if (key === 'y') return [0, 1, 0]
    if (key === 'cplane') {
      const n = getCPlane()?.normal
      if (Array.isArray(n) && n.length >= 3) {
        const len = Math.hypot(n[0], n[1], n[2])
        if (len > 1e-12) return [n[0] / len, n[1] / len, n[2] / len]
      }
    }
    return [0, 0, 1]
  }

  async function commitMoveOrCopy(delta) {
    if (Math.hypot(delta[0], delta[1], delta[2]) <= 1e-12) {
      return inlineError('位移长度为 0（原点与目标点重合），请指定非零位移或目标点。')
    }
    committing = true
    render()
    const result =
      kind === 'copy'
        ? await applyCopy(targetIds, delta)
        : await applyTransformOp(targetIds, { kind: 'move', delta })
    if (result?.ok !== true) {
      committing = false
      return inlineError(result?.message ?? `${label()}失败。`)
    }
    recordEvent('info', `${label()}完成（Δ=${formatPromptPoint(delta)}）。`)
    finish()
    return { ok: true, output: '', executed: true, close: false, result }
  }

  async function commitRotate(angleDeg) {
    if (!Number.isFinite(angleDeg) || Math.abs(angleDeg) <= 1e-12) {
      return inlineError('旋转角度不能为 0（请输入非零度数，如 90 或 -45）。')
    }
    committing = true
    render()
    const center = values.centerPoint ?? defaultCenter
    const axis = axisVector(values.axisKey)
    const result = await applyTransformOp(targetIds, {
      kind: 'rotate',
      angle: (angleDeg * Math.PI) / 180,
      axis,
      center,
    })
    if (result?.ok !== true) {
      committing = false
      return inlineError(result?.message ?? '旋转失败。')
    }
    recordEvent('info', `旋转完成（${formatPromptScalar(angleDeg)}°）。`)
    finish()
    return { ok: true, output: '', executed: true, close: false, result }
  }

  async function commitScale(factor) {
    if (!(factor > 0) || Math.abs(factor - 1) <= 1e-12) {
      return inlineError('缩放系数必须大于 0 且不等于 1（如 2 或 0.5）。')
    }
    committing = true
    render()
    const center = values.centerPoint ?? defaultCenter
    const result = await applyTransformOp(targetIds, { kind: 'scale', factor, center })
    if (result?.ok !== true) {
      committing = false
      return inlineError(result?.message ?? '缩放失败。')
    }
    recordEvent('info', `缩放完成（×${formatPromptScalar(factor)}）。`)
    finish()
    return { ok: true, output: '', executed: true, close: false, result }
  }

  async function commitMirrorPreset(presetKey) {
    committing = true
    render()
    const result = await applyMirror(targetIds, presetKey, values.mirrorMode)
    if (result?.ok !== true) {
      committing = false
      return inlineError(result?.message ?? '镜像失败。')
    }
    recordEvent('info', `镜像完成（${MIRROR_PRESET_LABELS[presetKey] ?? presetKey}）。`)
    finish()
    return { ok: true, output: '', executed: true, close: false, result }
  }

  async function commitMirrorTwoPoints(p1, p2) {
    const dx = p2[0] - p1[0]
    const dy = p2[1] - p1[1]
    const dz = p2[2] - p1[2]
    if (Math.hypot(dx, dy, dz) <= 1e-9) {
      return inlineError('镜像轴两点重合，请指定不同的第二点。')
    }
    const cNormal = axisVector('cplane')
    // 法向 = 镜像轴向量 × 工作平面法向（垂直于镜像线与当前平面法向）
    const nx = dy * cNormal[2] - dz * cNormal[1]
    const ny = dz * cNormal[0] - dx * cNormal[2]
    const nz = dx * cNormal[1] - dy * cNormal[0]
    const len = Math.hypot(nx, ny, nz)
    if (!(len > 1e-9)) {
      return inlineError('镜像轴与当前工作平面法向平行，无法唯一确定对称面。')
    }
    committing = true
    render()
    const result = await applyMirror(
      targetIds,
      { origin: p1, normal: [nx / len, ny / len, nz / len], label: '两点定义平面' },
      values.mirrorMode,
    )
    if (result?.ok !== true) {
      committing = false
      return inlineError(result?.message ?? '镜像失败。')
    }
    recordEvent('info', '镜像完成（两点对称平面）。')
    finish()
    return { ok: true, output: '', executed: true, close: false, result }
  }

  async function commitArray() {
    const payload =
      values.arrayMode === 'ring'
        ? {
            mode: 'ring',
            count: values.ringCount,
            angle: values.ringAngle,
            axis: values.ringAxis,
            centerX: values.ringCenter[0],
            centerY: values.ringCenter[1],
            centerZ: values.ringCenter[2],
          }
        : {
            mode: 'rect',
            countX: values.countX,
            countY: values.countY,
            countZ: values.countZ,
            spacingX: values.spacingX,
            spacingY: values.spacingY,
            spacingZ: values.spacingZ,
          }
    committing = true
    render()
    const result = await applyArray(targetIds, payload)
    if (result?.ok !== true) {
      committing = false
      return inlineError(result?.message ?? '阵列失败。')
    }
    recordEvent('info', '阵列完成。')
    finish()
    return { ok: true, output: '', executed: true, close: false, result }
  }

  function start(nextKind) {
    if (!TRANSFORM_PROMPT_KINDS.includes(nextKind)) {
      return { ok: false, message: `不支持的变换提示类型：${String(nextKind)}` }
    }
    if (active) cancel({ silent: true })
    const resolved = resolveTargets(nextKind)
    if (resolved?.error !== undefined) {
      return { ok: false, message: resolved.error }
    }
    targetIds = Array.isArray(resolved.ids) ? [...resolved.ids] : []
    defaultCenter = Array.isArray(resolved.center) ? [...resolved.center] : [0, 0, 0]
    kind = nextKind
    active = true
    committing = false
    error = ''
    cursorPoint = null
    stepIndex = 0
    values = {
      basePoint: [...defaultCenter],
      centerPoint: [...defaultCenter],
      angleDeg: 90,
      axisKey: 'z',
      factor: 2,
      mirrorMode: 'copy',
      mirrorPreset: 'cplane',
      firstPoint: null,
      arrayMode: 'rect',
      countX: 3,
      countY: 1,
      countZ: 1,
      spacingX: 2,
      spacingY: 2,
      spacingZ: 2,
      ringCenter: [...defaultCenter],
      ringCount: 6,
      ringAngle: 360,
      ringAxis: 'cplane',
    }
    steps = buildSteps()
    render()
    return { ok: true, active: true, kind, ids: [...targetIds] }
  }

  function cancel(opts = {}) {
    if (!active) return false
    const labelText = label()
    finish()
    if (opts.silent !== true) {
      say(`已取消「${labelText}」（零写入）。`, 'info')
    }
    return true
  }

  function backspace() {
    if (!active || committing) return false
    if (stepIndex === 0) return false
    error = ''
    stepIndex -= 1
    render()
    return true
  }

  function pickMove(point) {
    if (!active || committing) return false
    if (!Array.isArray(point) || point.length < 3) {
      cursorPoint = null
    } else {
      cursorPoint = [point[0], point[1], point[2]]
    }
    updateGuidePreview()
    return true
  }

  async function pickPoint(point) {
    if (!active || committing) return false
    if (!Array.isArray(point) || point.length < 3) return false
    const step = currentStep()
    if (!stepUsesViewportPick(step)) return false
    error = ''
    const coords = [point[0], point[1], point[2]]
    if (step.id === 'base') {
      values.basePoint = coords
      stepIndex += 1
      render()
      return { ok: true, step: step.id, point: coords }
    }
    if (step.id === 'target') {
      const base = values.basePoint ?? defaultCenter
      return commitMoveOrCopy([coords[0] - base[0], coords[1] - base[1], coords[2] - base[2]])
    }
    if (step.id === 'center') {
      if (kind === 'array') values.ringCenter = coords
      else values.centerPoint = coords
      stepIndex += 1
      render()
      return { ok: true, step: step.id, point: coords }
    }
    if (step.id === 'firstPoint') {
      values.firstPoint = coords
      cursorPoint = coords
      stepIndex += 1
      render()
      return { ok: true, step: step.id, point: coords }
    }
    if (step.id === 'secondPoint') {
      return commitMirrorTwoPoints(values.firstPoint, coords)
    }
    return false
  }

  function handleAxisOption(raw) {
    const token = String(raw ?? '').trim().toLowerCase()
    const match = /^(?:axis|轴)\s*=\s*(x|y|z|cplane|cp)$/i.exec(token)
    if (!match) return false
    const key = match[1] === 'cp' ? 'cplane' : match[1]
    if (kind === 'rotate') {
      values.axisKey = key
      error = ''
      render()
      return true
    }
    if (kind === 'array' && values.arrayMode === 'ring') {
      values.ringAxis = key
      error = ''
      render()
      return true
    }
    return false
  }

  async function submitInput(rawText) {
    if (!active) return null
    const raw = String(rawText ?? '').trim()
    if (committing) return { ok: false, output: '正在应用变换，请稍候。', close: false, executed: false }
    if (isPromptCancelToken(raw)) {
      cancel()
      return { ok: true, output: '', close: false, executed: true }
    }
    if (isPromptReselectToken(raw)) {
      const currentKind = kind
      cancel({ silent: true })
      reselect(currentKind)
      return { ok: true, output: '', close: false, executed: true }
    }
    // 裸新命令直接退出当前提示让新命令接管
    if (raw !== '' && !/^[-+@0-9]/.test(raw) && !raw.includes(',') && !raw.includes('<') && isCommandToken?.(raw)) {
      const parsedPreset = mirrorPresetFromToken(raw)
      const isAxisWord = ['x', 'y', 'z', 'cplane', 'cp', 'rect', 'ring', 'copy', 'move'].includes(raw.toLowerCase())
      if (parsedPreset === null && !isAxisWord) {
        cancel({ silent: true })
        return null
      }
    }

    error = ''
    if (handleAxisOption(raw)) {
      return { ok: true, output: '', close: false, executed: true }
    }

    const step = currentStep()
    if (step === null) return null

    // Move / Copy
    if (step.id === 'base') {
      if (raw === '') {
        values.basePoint = [...defaultCenter]
        stepIndex += 1
        render()
        return { ok: true, output: '', close: false, executed: true }
      }
      const parsed = parsePromptPoint(raw, { basePoint: defaultCenter, cplane: getCPlane() })
      if (!parsed.ok) return inlineError(parsed.message)
      values.basePoint = parsed.point
      stepIndex += 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    if (step.id === 'target') {
      if (raw === '') {
        return inlineError('请输入目标点坐标、@dx,dy,dz 或在视口点击第二点。')
      }
      const base = values.basePoint ?? defaultCenter
      // 先看是不是单一距离数（沿当前光标方向或工作平面 X 方向）
      if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) {
        const dist = Number(raw)
        if (!Number.isFinite(dist) || Math.abs(dist) <= 1e-12) {
          return inlineError('请输入非零位移距离或 x,y,z / @dx,dy,dz。')
        }
        let dir = [1, 0, 0]
        if (Array.isArray(cursorPoint) && !samePoint(cursorPoint, base)) {
          const vx = cursorPoint[0] - base[0]
          const vy = cursorPoint[1] - base[1]
          const vz = cursorPoint[2] - base[2]
          const len = Math.hypot(vx, vy, vz)
          if (len > 1e-12) dir = [vx / len, vy / len, vz / len]
        } else {
          const cpX = getCPlane()?.xAxis
          if (Array.isArray(cpX) && cpX.length >= 3) dir = [cpX[0], cpX[1], cpX[2]]
        }
        return commitMoveOrCopy([dir[0] * dist, dir[1] * dist, dir[2] * dist])
      }
      const parsed = parsePromptPoint(raw, { basePoint: base, cplane: getCPlane() })
      if (!parsed.ok) return inlineError(parsed.message)
      return commitMoveOrCopy([
        parsed.point[0] - base[0],
        parsed.point[1] - base[1],
        parsed.point[2] - base[2],
      ])
    }

    // Center (Rotate / Scale / Array Ring)
    if (step.id === 'center') {
      if (raw === '') {
        if (kind === 'array') values.ringCenter = [0, 0, 0]
        else values.centerPoint = [...defaultCenter]
        stepIndex += 1
        render()
        return { ok: true, output: '', close: false, executed: true }
      }
      const parsed = parsePromptPoint(raw, { basePoint: defaultCenter, cplane: getCPlane() })
      if (!parsed.ok) return inlineError(parsed.message)
      if (kind === 'array') values.ringCenter = parsed.point
      else values.centerPoint = parsed.point
      stepIndex += 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    // Rotate angle
    if (kind === 'rotate' && step.id === 'angle') {
      if (raw === '') return commitRotate(values.angleDeg)
      const parsed = parsePromptNumber(raw)
      if (!parsed.ok) return inlineError(parsed.message)
      return commitRotate(parsed.value)
    }

    // Scale factor
    if (step.id === 'factor') {
      if (raw === '') return commitScale(values.factor)
      const parsed = parsePromptNumber(raw)
      if (!parsed.ok) return inlineError(parsed.message)
      return commitScale(parsed.value)
    }

    // Mirror
    if (step.id === 'firstPoint') {
      const lower = raw.toLowerCase()
      if (lower === 'copy' || lower === 'c' || lower === '复制') {
        values.mirrorMode = values.mirrorMode === 'copy' ? 'move' : 'copy'
        render()
        return { ok: true, output: '', close: false, executed: true }
      }
      if (raw === '') {
        return commitMirrorPreset(values.mirrorPreset)
      }
      const preset = mirrorPresetFromToken(raw)
      if (preset !== null) {
        values.mirrorPreset = preset
        return commitMirrorPreset(preset)
      }
      const parsed = parsePromptPoint(raw, { basePoint: defaultCenter, cplane: getCPlane() })
      if (!parsed.ok) return inlineError(parsed.message)
      values.firstPoint = parsed.point
      stepIndex += 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    if (step.id === 'secondPoint') {
      if (raw === '') return inlineError('请输入镜像轴第二点或点击视口。')
      const parsed = parsePromptPoint(raw, {
        basePoint: values.firstPoint ?? defaultCenter,
        cplane: getCPlane(),
      })
      if (!parsed.ok) return inlineError(parsed.message)
      return commitMirrorTwoPoints(values.firstPoint, parsed.point)
    }

    // Array
    if (step.id === 'arrayMode') {
      const lower = raw.toLowerCase()
      if (raw === '' || lower === 'rect' || lower === 'r' || lower === '矩形') {
        values.arrayMode = 'rect'
      } else if (lower === 'ring' || lower === 'polar' || lower === 'p' || lower === '环形') {
        values.arrayMode = 'ring'
      } else {
        return inlineError('请选择阵列类型：rect（矩形）或 ring（环形）。')
      }
      steps = buildSteps()
      stepIndex = 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    if (step.kind === 'rectCount') {
      const val = raw === '' ? values[`count${step.axis}`] : Number(raw)
      if (!Number.isInteger(val) || val < ARRAY_RECT_COUNT_MIN || val > ARRAY_RECT_COUNT_MAX) {
        return inlineError(
          `${step.axis} 向数量必须是 ${ARRAY_RECT_COUNT_MIN}–${ARRAY_RECT_COUNT_MAX} 的整数。`,
        )
      }
      values[`count${step.axis}`] = val
      const total = values.countX * values.countY * values.countZ
      if (total > ARRAY_MAX_ITEMS) {
        return inlineError(`阵列总数 ${total} 超过上限 ${ARRAY_MAX_ITEMS}，请减小各向数量。`)
      }
      stepIndex += 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    if (step.kind === 'rectSpacing') {
      const parsed = raw === '' ? { ok: true, value: values[`spacing${step.axis}`] } : parsePromptNumber(raw)
      if (!parsed.ok) return inlineError(parsed.message)
      values[`spacing${step.axis}`] = parsed.value
      if (stepIndex + 1 >= steps.length) {
        if (values.countX * values.countY * values.countZ <= 1) {
          return inlineError('矩形阵列至少有一向数量 > 1（当前总数仅 1）。')
        }
        return commitArray()
      }
      stepIndex += 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    if (step.kind === 'ringCount') {
      const val = raw === '' ? values.ringCount : Number(raw)
      if (!Number.isInteger(val) || val < ARRAY_RING_COUNT_MIN || val > ARRAY_RING_COUNT_MAX) {
        return inlineError(
          `环形数量必须是 ${ARRAY_RING_COUNT_MIN}–${ARRAY_RING_COUNT_MAX} 的整数。`,
        )
      }
      values.ringCount = val
      stepIndex += 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    if (step.kind === 'ringAngle') {
      const parsed = raw === '' ? { ok: true, value: values.ringAngle } : parsePromptNumber(raw)
      if (!parsed.ok) return inlineError(parsed.message)
      if (Math.abs(parsed.value) <= 1e-12 || Math.abs(parsed.value) > 360) {
        return inlineError('环形角度必须在 (-360, 0) 或 (0, 360] 度之间。')
      }
      values.ringAngle = parsed.value
      return commitArray()
    }

    return null
  }

  function inputPreview(rawText) {
    if (!active || committing) return false
    const step = currentStep()
    if (step === null) return false
    const raw = String(rawText ?? '').trim()
    if (raw === '') {
      cursorPoint = null
      updateGuidePreview()
      return false
    }
    if (step.id === 'target' && Array.isArray(values.basePoint)) {
      const parsed = parsePromptPoint(raw, { basePoint: values.basePoint, cplane: getCPlane() })
      if (parsed.ok) {
        cursorPoint = parsed.point
        updateGuidePreview()
        return true
      }
    }
    return false
  }

  return {
    start,
    cancel,
    backspace,
    pickMove,
    pickPoint,
    submitInput,
    inputPreview,
    isActive: () => active,
    state: () => ({
      active,
      kind,
      ids: [...targetIds],
      stepIndex,
      stepCount: steps.length,
      stepId: currentStep()?.id ?? null,
      values: { ...values },
      promptText,
      error,
      committing,
    }),
  }
}
