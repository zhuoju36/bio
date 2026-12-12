/**
 * 扩展 Rhino 式命令行逐步提示会话（P363）：
 *  - 曲线偏移（`curve-offset`）：支持 R4 保型偏移与回落 `offset-curve`；
 *  - 曲面标量编辑（`surface-offset` / `surface-shell`）：预览链校验通过再落文档；
 *  - SDF 全套命令（`sdf:*`）：6 种基元、4 种布尔组合、4 种变换与分辨率设置，
 *    支持默认参数 Enter 一步步前进、常用 chips、矢量快速输入（如 `2,3,4`）
 *    与视口点击拾取 SDF 对象。
 *
 * 零 DOM / 零 three 依赖，可在 Node 单测直接验证。
 */

import {
  SDF_COMBINE_LABELS,
  SDF_PRIMITIVE_LABELS,
  SDF_RESOLUTION_MAX,
  SDF_RESOLUTION_MIN,
  SDF_TRANSFORM_LABELS,
  parseSdfResolution,
  sdfPrimitiveDefaults,
  sdfTransformDefaults,
} from './geo-sdf-model.js'
import { offsetCurveShape, typedCurveCreateSpec } from './geo-typed-curve.js'
import { findObject } from './geo-model.js'
import { curveShapeOf } from './geo-typed-curve.js'
import {
  formatPromptScalar,
  isPromptCancelToken,
  parsePromptDirection,
  parsePromptNumber,
} from './geo-prompt-utils.js'

export const EXTRA_PROMPT_KINDS = Object.freeze([
  'curve-offset',
  'surface-offset',
  'surface-shell',
  'sdf:sphere',
  'sdf:box',
  'sdf:cylinder',
  'sdf:cone',
  'sdf:torus',
  'sdf:plane',
  'sdf:union',
  'sdf:smoothUnion',
  'sdf:subtract',
  'sdf:intersect',
  'sdf:translate',
  'sdf:rotate',
  'sdf:scale',
  'sdf:offset',
  'sdf:resolution',
])

function titleOf(kind) {
  if (kind === 'curve-offset') return '偏移曲线'
  if (kind === 'surface-offset') return '偏移曲面'
  if (kind === 'surface-shell') return '壳曲面'
  if (kind === 'sdf:resolution') return 'SDF 分辨率'
  if (kind?.startsWith('sdf:')) {
    const op = kind.slice(4)
    return `SDF ${SDF_PRIMITIVE_LABELS[op] ?? SDF_COMBINE_LABELS[op] ?? SDF_TRANSFORM_LABELS[op] ?? op}`
  }
  return '命令'
}

function parseVector3(raw) {
  const parts = String(raw ?? '')
    .trim()
    .split(/[,\s]+/)
    .filter(Boolean)
  if (parts.length !== 3) return null
  const nums = parts.map(Number)
  return nums.every((n) => Number.isFinite(n)) ? nums : null
}

/**
 * 创建扩展命令的命令行提示会话。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState
 * @param {() => object} options.getSdfState
 * @param {() => object|null} [options.getCPlane]
 * @param {(id:string) => {ok:boolean, object?:object, message?:string}} [options.resolveCurveTarget]
 * @param {(sourceId:string, distance:number) => Promise<object>} [options.applyCurveOffset]
 * @param {(kind:'surface-offset'|'surface-shell') => {error?:string, object?:object}} [options.resolveSurfaceTarget]
 * @param {(kind:'surface-offset'|'surface-shell', objectId:string, value:number) => Promise<object>} [options.applySurfaceScalar]
 * @param {object} [options.sdfSession]
 * @param {(prompt:object|null) => void} [options.setPrompt]
 * @param {() => void} [options.clearPrompt]
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {(kind:string, text:string) => void} [options.record]
 * @param {() => void} [options.refreshRibbon]
 * @param {(text:string) => boolean} [options.isCommandToken]
 */
export function createGeoExtraPromptSession(options = {}) {
  const getGeoState = typeof options.getGeoState === 'function' ? options.getGeoState : () => ({})
  const getSdfState = typeof options.getSdfState === 'function' ? options.getSdfState : () => ({})
  const getCPlane = typeof options.getCPlane === 'function' ? options.getCPlane : () => null
  const resolveCurveTarget =
    typeof options.resolveCurveTarget === 'function'
      ? options.resolveCurveTarget
      : () => ({ ok: false, message: '未配置源曲线解析入口。' })
  const applyCurveOffset =
    typeof options.applyCurveOffset === 'function'
      ? options.applyCurveOffset
      : async (sourceId, distance) => defaultCurveOffset(getGeoState(), sourceId, distance, options)
  const resolveSurfaceTarget =
    typeof options.resolveSurfaceTarget === 'function'
      ? options.resolveSurfaceTarget
      : () => ({ error: '未配置曲面目标解析入口。' })
  const applySurfaceScalar =
    typeof options.applySurfaceScalar === 'function'
      ? options.applySurfaceScalar
      : async () => ({ ok: false, message: '未配置曲面标量执行入口。' })
  const sdfSession = options.sdfSession ?? null
  const setDockPrompt = typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt = typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const recordEvent = typeof options.record === 'function' ? options.record : () => {}
  const refresh = typeof options.refreshRibbon === 'function' ? options.refreshRibbon : () => {}
  const isCommandToken =
    typeof options.isCommandToken === 'function' ? options.isCommandToken : null

  let active = false
  let kind = null
  let steps = []
  let stepIndex = 0
  let values = {}
  let targetMeta = {}
  let error = ''
  let committing = false
  let promptText = ''

  async function defaultCurveOffset(geoState, sourceId, distance, opts) {
    const createFn = opts.createGeoObject
    if (typeof createFn !== 'function') {
      return { ok: false, message: '未配置文档创建入口。' }
    }
    const sourceObject = findObject(geoState?.document, sourceId)
    const shape = curveShapeOf(sourceObject)
    if (shape !== undefined && shape.kind !== 'nurbs-curve') {
      const offset = offsetCurveShape(shape, distance)
      if (offset.ok === true) {
        if (offset.warning !== undefined) say(offset.warning, 'warn')
        const spec = typedCurveCreateSpec(offset.shape)
        if (spec === undefined) return { ok: false, message: '偏移结果构造失败。' }
        return createFn(spec)
      }
      if (offset.approximate === true) {
        say(`${offset.message}：已回落 offset-curve（内核近似，非保型）。`, 'warn')
        return createFn({ kind: 'offset-curve', source: sourceId, distance })
      }
      return { ok: false, message: offset.message }
    }
    return createFn({ kind: 'offset-curve', source: sourceId, distance })
  }

  function currentStep() {
    return steps[stepIndex] ?? null
  }

  function sdfObjects() {
    const state = getSdfState()
    return Array.isArray(state?.objects) ? state.objects : []
  }

  function buildSteps(nextKind) {
    if (nextKind === 'curve-offset') {
      return [
        {
          id: 'distance',
          kind: 'number',
          label: '偏移距离（m，正外扩 / 负内缩，非 0）',
          defaultValue: 0.5,
          chips: [-0.5, 0.2, 0.5, 1],
          nonZero: true,
        },
      ]
    }
    if (nextKind === 'surface-offset') {
      return [
        {
          id: 'distance',
          kind: 'number',
          label: '曲面法向偏移距离（m，非 0）',
          defaultValue: 0.5,
          chips: [-0.5, 0.2, 0.5, 1],
          nonZero: true,
        },
      ]
    }
    if (nextKind === 'surface-shell') {
      return [
        {
          id: 'thickness',
          kind: 'number',
          label: '壳厚度（m，> 0）',
          defaultValue: 0.1,
          chips: [0.05, 0.1, 0.2, 0.5],
          positive: true,
        },
      ]
    }
    if (nextKind === 'sdf:sphere') {
      return [{ id: 'r', kind: 'number', label: '半径 r（m，> 0）', defaultValue: values.r, positive: true, chips: [0.5, 1, 2] }]
    }
    if (nextKind === 'sdf:box') {
      return [
        { id: 'x', kind: 'number', label: '全尺寸 X（m，或直接输 x,y,z）', defaultValue: values.x, positive: true, vec3Keys: ['x', 'y', 'z'] },
        { id: 'y', kind: 'number', label: '全尺寸 Y（m）', defaultValue: values.y, positive: true },
        { id: 'z', kind: 'number', label: '全尺寸 Z（m）', defaultValue: values.z, positive: true },
      ]
    }
    if (nextKind === 'sdf:cylinder') {
      return [
        { id: 'r', kind: 'number', label: '圆柱半径 r（m）', defaultValue: values.r, positive: true },
        { id: 'h', kind: 'number', label: '圆柱高 h（m）', defaultValue: values.h, positive: true },
      ]
    }
    if (nextKind === 'sdf:cone') {
      return [
        { id: 'r1', kind: 'number', label: '底半径 r1（m，> 0）', defaultValue: values.r1, positive: true },
        { id: 'r2', kind: 'number', label: '顶半径 r2（m，≥ 0）', defaultValue: values.r2, nonNegative: true },
        { id: 'h', kind: 'number', label: '高 h（m，> 0）', defaultValue: values.h, positive: true },
      ]
    }
    if (nextKind === 'sdf:torus') {
      return [
        { id: 'R', kind: 'number', label: '大半径 R（m）', defaultValue: values.R, positive: true },
        { id: 'r', kind: 'number', label: '管半径 r（m）', defaultValue: values.r, positive: true },
      ]
    }
    if (nextKind === 'sdf:plane') {
      return [
        { id: 'normal', kind: 'direction', label: '法向（X/Y/Z/CPlane 或 nx,ny,nz）' },
        { id: 'offset', kind: 'number', label: '偏移 offset（m）', defaultValue: values.offset },
      ]
    }
    if (
      nextKind === 'sdf:union' ||
      nextKind === 'sdf:smoothUnion' ||
      nextKind === 'sdf:subtract' ||
      nextKind === 'sdf:intersect'
    ) {
      const list = [
        { id: 'a', kind: 'sdfObject', label: '选择第 1 个 SDF 对象（a）' },
        { id: 'b', kind: 'sdfObject', label: '选择第 2 个 SDF 对象（b）' },
      ]
      if (nextKind === 'sdf:smoothUnion') {
        list.push({ id: 'k', kind: 'number', label: '平滑过渡带宽 k（m，> 0）', defaultValue: values.k, positive: true, chips: [0.1, 0.25, 0.5] })
      }
      return list
    }
    if (nextKind === 'sdf:translate') {
      return [
        { id: 'target', kind: 'sdfObject', label: '选择要平移的 SDF 对象' },
        { id: 'dx', kind: 'number', label: '平移 X（m，或直接输 dx,dy,dz）', defaultValue: values.dx, vec3Keys: ['dx', 'dy', 'dz'] },
        { id: 'dy', kind: 'number', label: '平移 Y（m）', defaultValue: values.dy },
        { id: 'dz', kind: 'number', label: '平移 Z（m）', defaultValue: values.dz },
      ]
    }
    if (nextKind === 'sdf:rotate') {
      return [
        { id: 'target', kind: 'sdfObject', label: '选择要旋转的 SDF 对象' },
        { id: 'rx', kind: 'number', label: '绕 X 轴旋转（度，或输 rx,ry,rz）', defaultValue: values.rx, vec3Keys: ['rx', 'ry', 'rz'] },
        { id: 'ry', kind: 'number', label: '绕 Y 轴旋转（度）', defaultValue: values.ry },
        { id: 'rz', kind: 'number', label: '绕 Z 轴旋转（度）', defaultValue: values.rz },
      ]
    }
    if (nextKind === 'sdf:scale') {
      return [
        { id: 'target', kind: 'sdfObject', label: '选择要缩放的 SDF 对象' },
        { id: 'sx', kind: 'number', label: 'X 缩放系数（> 0，或输 sx,sy,sz）', defaultValue: values.sx, positive: true, vec3Keys: ['sx', 'sy', 'sz'] },
        { id: 'sy', kind: 'number', label: 'Y 缩放系数（> 0）', defaultValue: values.sy, positive: true },
        { id: 'sz', kind: 'number', label: 'Z 缩放系数（> 0）', defaultValue: values.sz, positive: true },
      ]
    }
    if (nextKind === 'sdf:offset') {
      return [
        { id: 'target', kind: 'sdfObject', label: '选择要偏移的 SDF 对象' },
        { id: 'amount', kind: 'number', label: '等距偏移量（m，正外扩 / 负内缩）', defaultValue: values.amount, nonZero: true, chips: [-0.2, 0.1, 0.2, 0.5] },
      ]
    }
    if (nextKind === 'sdf:resolution') {
      return [
        {
          id: 'resolution',
          kind: 'sdfResolution',
          label: `体素网格分辨率（${SDF_RESOLUTION_MIN}–${SDF_RESOLUTION_MAX}）`,
          defaultValue: values.resolution,
          chips: [64, 96, 128, 192, 256],
        },
      ]
    }
    return []
  }

  function stepDefaultLabel(step) {
    if (step.kind === 'direction') {
      return `${formatPromptScalar(values.nx)},${formatPromptScalar(values.ny)},${formatPromptScalar(values.nz)}`
    }
    if (step.kind === 'sdfObject') {
      return String(values[step.id] ?? '')
    }
    return formatPromptScalar(values[step.id] ?? step.defaultValue ?? 0)
  }

  function promptOptions() {
    const opts = []
    const step = currentStep()
    if (step?.kind === 'sdfObject') {
      const objs = sdfObjects()
      for (const obj of objs.slice(0, 6)) {
        opts.push({
          label: obj.name ?? obj.id,
          value: obj.id,
          active: values[step.id] === obj.id,
          title: `选择 SDF 对象 ${obj.name ?? obj.id}`,
          run: () => void submitInput(obj.id),
        })
      }
    } else if (step?.kind === 'direction') {
      for (const [text, val] of [
        ['X', 'x'],
        ['Y', 'y'],
        ['Z', 'z'],
        ['法向', 'cplane'],
      ]) {
        opts.push({
          label: text,
          value: val,
          title: `方向设为 ${text}`,
          run: () => void submitInput(val),
        })
      }
    } else if (Array.isArray(step?.chips)) {
      for (const n of step.chips) {
        opts.push({
          label: String(n),
          value: String(n),
          title: `使用 ${n}`,
          run: () => void submitInput(String(n)),
        })
      }
    }
    opts.push({
      label: '取消 Esc',
      value: '',
      title: `取消${titleOf(kind)}（零写入）`,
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
    if (error !== '') {
      promptText = `${titleOf(kind)}：${error}（原地重试，Esc 取消）`
    } else if (committing) {
      promptText = `${titleOf(kind)}：正在应用…`
    } else if (step !== null) {
      const tail = stepIndex + 1 >= steps.length ? 'Enter 执行' : 'Enter 下一步'
      promptText = `${titleOf(kind)}（第 ${stepIndex + 1}/${steps.length} 步）${step.label} <${stepDefaultLabel(step)}>（${tail}，Esc 取消）`
    }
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

  function triggerSdfPreview() {
    if (typeof sdfSession?.preview !== 'function') return
    void sdfSession
      .preview()
      .then((res) => {
        if (res?.ok === false) say(`SDF 预览失败：${String(res.message ?? '未知原因')}`, 'warn')
      })
      .catch((err) => say(`SDF 预览失败：${err instanceof Error ? err.message : String(err)}`, 'warn'))
  }

  async function commit() {
    committing = true
    render()

    if (kind === 'curve-offset') {
      const result = await applyCurveOffset(targetMeta.objectId, values.distance)
      if (result?.ok !== true) {
        committing = false
        return inlineError(result?.message ?? '偏移曲线失败。')
      }
      say(`已创建偏移曲线${result.id ? ` ${result.id}` : ''}。`, 'info')
      finish()
      return { ok: true, id: result.id, executed: true, close: false }
    }

    if (kind === 'surface-offset' || kind === 'surface-shell') {
      const val = kind === 'surface-offset' ? values.distance : values.thickness
      const result = await applySurfaceScalar(kind, targetMeta.objectId, val)
      if (result?.ok !== true) {
        committing = false
        return inlineError(result?.message ?? `${titleOf(kind)}失败。`)
      }
      finish()
      return { ok: true, id: result.id, executed: true, close: false }
    }

    if (kind === 'sdf:resolution') {
      const res = sdfSession?.setResolution?.(values.resolution)
      if (res?.ok !== true) {
        committing = false
        return inlineError(res?.message ?? '设置 SDF 分辨率失败。')
      }
      say(`SDF 分辨率已设为 ${values.resolution}（近似网格，非 B-rep）。`, 'info')
      triggerSdfPreview()
      finish()
      return { ok: true, executed: true, close: false, result: res }
    }

    if (kind.startsWith('sdf:')) {
      const sub = kind.slice(4)
      if (['sphere', 'box', 'cylinder', 'cone', 'torus', 'plane'].includes(sub)) {
        const params =
          sub === 'sphere'
            ? { r: values.r }
            : sub === 'box'
              ? { size: [values.x, values.y, values.z] }
              : sub === 'cylinder'
                ? { r: values.r, h: values.h }
                : sub === 'cone'
                  ? { r1: values.r1, r2: values.r2, h: values.h }
                  : sub === 'torus'
                    ? { R: values.R, r: values.r }
                    : { normal: [values.nx, values.ny, values.nz], offset: values.offset }
        const res = sdfSession?.addPrimitive?.(sub, params)
        if (res?.ok !== true) {
          committing = false
          return inlineError(res?.message ?? '创建 SDF 基元失败。')
        }
        const name = res?.object?.name ?? res?.id ?? ''
        say(`已创建 SDF 对象 ${name}（仅客户端会话，未写入文档）。`, 'info')
        triggerSdfPreview()
        finish()
        return { ok: true, executed: true, close: false, result: res }
      }

      if (['union', 'smoothUnion', 'subtract', 'intersect'].includes(sub)) {
        const extra = sub === 'smoothUnion' ? { k: values.k } : {}
        const res = sdfSession?.addCombine?.(sub, values.a, values.b, extra)
        if (res?.ok !== true) {
          committing = false
          return inlineError(res?.message ?? 'SDF 布尔组合失败。')
        }
        say(`已创建 ${titleOf(kind)} 对象 ${res?.object?.name ?? res?.id ?? ''}。`, 'info')
        triggerSdfPreview()
        finish()
        return { ok: true, executed: true, close: false, result: res }
      }

      if (['translate', 'rotate', 'scale', 'offset'].includes(sub)) {
        const toRad = (deg) => (deg * Math.PI) / 180
        const params =
          sub === 'translate'
            ? { by: [values.dx, values.dy, values.dz] }
            : sub === 'rotate'
              ? { euler: [toRad(values.rx), toRad(values.ry), toRad(values.rz)] }
              : sub === 'scale'
                ? { by: [values.sx, values.sy, values.sz] }
                : { amount: values.amount }
        const res = sdfSession?.applyTransform?.(sub, values.target, params)
        if (res?.ok !== true) {
          committing = false
          return inlineError(res?.message ?? `${titleOf(kind)}失败。`)
        }
        say(`已应用 ${titleOf(kind)}。`, 'info')
        triggerSdfPreview()
        finish()
        return { ok: true, executed: true, close: false, result: res }
      }
    }

    committing = false
    return inlineError(`未知命令：${String(kind)}`)
  }

  function start(nextKind) {
    if (!EXTRA_PROMPT_KINDS.includes(nextKind)) {
      return { ok: false, message: `不支持的命令类型：${String(nextKind)}` }
    }
    if (active) cancel({ silent: true })

    targetMeta = {}
    values = {}

    if (nextKind === 'curve-offset') {
      const target = resolveCurveTarget()
      if (target?.ok !== true) return { ok: false, message: target?.message ?? '请选择 1 条源曲线。' }
      targetMeta = { objectId: target.object?.id ?? target.id }
      values = { distance: 0.5 }
    } else if (nextKind === 'surface-offset' || nextKind === 'surface-shell') {
      const target = resolveSurfaceTarget(nextKind)
      if (target?.error !== undefined) return { ok: false, message: target.error }
      targetMeta = { objectId: target.object?.id }
      values = nextKind === 'surface-offset' ? { distance: 0.5 } : { thickness: 0.1 }
    } else if (nextKind.startsWith('sdf:')) {
      const sub = nextKind.slice(4)
      const objs = sdfObjects()
      const state = getSdfState()
      const selectedId =
        typeof state?.selectedId === 'string' && objs.some((o) => o.id === state.selectedId)
          ? state.selectedId
          : (objs[0]?.id ?? '')
      if (['union', 'smoothUnion', 'subtract', 'intersect'].includes(sub)) {
        if (objs.length < 2) return { ok: false, message: '至少需要 2 个 SDF 对象。' }
        const other = objs.find((o) => o.id !== selectedId)?.id ?? objs[1].id
        values = { a: selectedId, b: other, k: 0.25 }
      } else if (['translate', 'rotate', 'scale', 'offset'].includes(sub)) {
        if (objs.length === 0) return { ok: false, message: '至少需要 1 个 SDF 对象才能变换。' }
        const def = sdfTransformDefaults(sub)
        if (sub === 'translate') values = { target: selectedId, dx: def.by[0], dy: def.by[1], dz: def.by[2] }
        else if (sub === 'rotate') values = { target: selectedId, rx: 0, ry: 0, rz: 45 }
        else if (sub === 'scale') values = { target: selectedId, sx: def.by[0], sy: def.by[1], sz: def.by[2] }
        else values = { target: selectedId, amount: def.amount }
      } else if (sub === 'resolution') {
        values = { resolution: Number.isFinite(state?.resolution) ? state.resolution : 64 }
      } else {
        const def = sdfPrimitiveDefaults(sub)
        if (sub === 'sphere') values = { r: def.r }
        else if (sub === 'box') values = { x: def.size[0], y: def.size[1], z: def.size[2] }
        else if (sub === 'cylinder') values = { r: def.r, h: def.h }
        else if (sub === 'cone') values = { r1: def.r1, r2: def.r2, h: def.h }
        else if (sub === 'torus') values = { R: def.R, r: def.r }
        else if (sub === 'plane') values = { nx: def.normal[0], ny: def.normal[1], nz: def.normal[2], offset: def.offset }
      }
    }

    kind = nextKind
    active = true
    committing = false
    error = ''
    steps = buildSteps(nextKind)
    stepIndex = 0
    // 如果单变换 SDF 已经有当前选中且用户是直接敲命令，可让第 1 步支持 Enter 直接默认选中并前进
    render()
    return { ok: true, active: true, kind, stepCount: steps.length }
  }

  function cancel(opts = {}) {
    if (!active) return false
    const label = titleOf(kind)
    finish()
    if (opts.silent !== true) {
      say(`已取消「${label}」（零写入）。`, 'info')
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

  function pickSdf(sdfId) {
    if (!active || committing || typeof sdfId !== 'string') return false
    const step = currentStep()
    if (step?.kind !== 'sdfObject') return false
    if (!sdfObjects().some((o) => o.id === sdfId)) {
      inlineError(`未找到 SDF 对象 ${sdfId}。`)
      return true
    }
    error = ''
    values[step.id] = sdfId
    if (step.id === 'b' && sdfId === values.a) {
      inlineError('b 对象不能与 a 对象相同，请选择另一个 SDF 对象。')
      return true
    }
    if (stepIndex + 1 >= steps.length) {
      void commit()
      return true
    }
    stepIndex += 1
    render()
    return true
  }

  async function submitInput(rawText) {
    if (!active) return null
    const raw = String(rawText ?? '').trim()
    if (committing) return { ok: false, output: '正在应用，请稍候。', close: false, executed: false }
    if (isPromptCancelToken(raw)) {
      cancel()
      return { ok: true, output: '', close: false, executed: true }
    }
    if (raw !== '' && !/^[-+]?\d/.test(raw) && !raw.includes(',') && isCommandToken?.(raw)) {
      const dirs = ['x', 'y', 'z', 'cplane', 'cp']
      const isObj = sdfObjects().some((o) => o.id === raw || o.name === raw)
      if (!dirs.includes(raw.toLowerCase()) && !isObj) {
        cancel({ silent: true })
        return null
      }
    }

    error = ''
    const step = currentStep()
    if (step === null) return null

    if (step.kind === 'sdfObject') {
      const id = raw === '' ? String(values[step.id] ?? '') : raw
      const matched = sdfObjects().find((o) => o.id === id || o.name === id)
      if (matched === undefined) {
        return inlineError(`未知的 SDF 对象「${id}」。`)
      }
      if (step.id === 'b' && matched.id === values.a) {
        return inlineError('第二个 SDF 对象不能与第一个相同。')
      }
      values[step.id] = matched.id
      if (stepIndex + 1 >= steps.length) return commit()
      stepIndex += 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    if (step.kind === 'direction') {
      if (raw === '') {
        stepIndex += 1
        render()
        return { ok: true, output: '', close: false, executed: true }
      }
      const parsed = parsePromptDirection(raw, getCPlane())
      if (!parsed.ok) return inlineError(parsed.message)
      values.nx = parsed.direction[0]
      values.ny = parsed.direction[1]
      values.nz = parsed.direction[2]
      stepIndex += 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    if (step.kind === 'sdfResolution') {
      const val = raw === '' ? values.resolution : raw
      const parsed = parseSdfResolution(val)
      if (!parsed.ok) return inlineError(parsed.message)
      values.resolution = parsed.value
      return commit()
    }

    // 支持 `2,3,4` 一次性填完三维尺寸/平移/旋转/缩放矢量
    if (Array.isArray(step.vec3Keys) && raw !== '') {
      const vec = parseVector3(raw)
      if (vec !== null) {
        for (let i = 0; i < 3; i += 1) {
          if (step.positive === true && !(vec[i] > 0)) {
            return inlineError('三维正数参数每一维都必须大于 0。')
          }
          values[step.vec3Keys[i]] = vec[i]
        }
        return commit()
      }
    }

    const val = raw === '' ? (values[step.id] ?? step.defaultValue) : parsePromptNumber(raw).value
    if (raw !== '') {
      const parsed = parsePromptNumber(raw)
      if (!parsed.ok) return inlineError(parsed.message)
    }
    if (step.positive === true && !(val > 0)) return inlineError('数值必须大于 0。')
    if (step.nonNegative === true && !(val >= 0)) return inlineError('数值不能小于 0。')
    if (step.nonZero === true && Math.abs(val) <= 1e-12) return inlineError('数值不能为 0。')

    values[step.id] = val
    if (stepIndex + 1 >= steps.length) {
      return commit()
    }
    stepIndex += 1
    render()
    return { ok: true, output: '', close: false, executed: true }
  }

  return {
    start,
    cancel,
    backspace,
    pickSdf,
    submitInput,
    isActive: () => active,
    state: () => ({
      active,
      kind,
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
