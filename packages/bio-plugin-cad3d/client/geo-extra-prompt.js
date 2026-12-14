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
  'surface-trim-curve',
  'surface-edge',
  'surface-sweep2',
  'surface-extend',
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
  if (kind === 'surface-trim-curve') return '按曲线修剪'
  if (kind === 'surface-edge') return '边缘曲面'
  if (kind === 'surface-sweep2') return '双轨扫掠'
  if (kind === 'surface-extend') return '延伸曲面'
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
 * @param {() => {ok:boolean, surfaceId?:string, surfaceLabel?:string, cutterLabels?:string[], message?:string}} [options.resolveTrimCurveTarget]
 * @param {(values:{keep:'inside'|'outside'}) => Promise<object>} [options.applySurfaceTrimCurve]
 * @param {() => {ok:boolean, curveIds?:string[], labels?:string[], spec?:object, message?:string}} [options.resolveEdgeSurfaceTarget]
 * @param {() => Promise<object>} [options.applyEdgeSurface]
 * @param {() => {ok:boolean, railLabels?:string[], sectionLabels?:string[], message?:string}} [options.resolveSweep2Target]
 * @param {(values:{reverseRail2:boolean}) => Promise<object>} [options.applySurfaceSweep2]
 * @param {() => {ok:boolean, object?:object, objectKind?:string, surfaceLabel?:string, message?:string}} [options.resolveExtendSurfaceTarget]
 * @param {(values:{side:string, distance:number}) => Promise<object>} [options.applySurfaceExtend]
 * @param {(preview:object|null) => void} [options.setSurfacePreview]
 * @param {(kind:string, targetMeta:object, values:object) => Promise<object>} [options.previewSurfacePrompt]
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
  const resolveTrimCurveTarget =
    typeof options.resolveTrimCurveTarget === 'function'
      ? options.resolveTrimCurveTarget
      : () => ({ ok: false, message: '未配置按曲线修剪目标解析入口。' })
  const applySurfaceTrimCurve =
    typeof options.applySurfaceTrimCurve === 'function'
      ? options.applySurfaceTrimCurve
      : async () => ({ ok: false, message: '未配置按曲线修剪执行入口。' })
  const resolveEdgeSurfaceTarget =
    typeof options.resolveEdgeSurfaceTarget === 'function'
      ? options.resolveEdgeSurfaceTarget
      : () => ({ ok: false, message: '未配置边缘曲面目标解析入口。' })
  const applyEdgeSurface =
    typeof options.applyEdgeSurface === 'function'
      ? options.applyEdgeSurface
      : async () => ({ ok: false, message: '未配置边缘曲面执行入口。' })
  const resolveSweep2Target =
    typeof options.resolveSweep2Target === 'function'
      ? options.resolveSweep2Target
      : () => ({ ok: false, message: '未配置双轨扫掠目标解析入口。' })
  const applySurfaceSweep2 =
    typeof options.applySurfaceSweep2 === 'function'
      ? options.applySurfaceSweep2
      : async () => ({ ok: false, message: '未配置双轨扫掠执行入口。' })
  const resolveExtendSurfaceTarget =
    typeof options.resolveExtendSurfaceTarget === 'function'
      ? options.resolveExtendSurfaceTarget
      : () => ({ ok: false, message: '未配置延伸曲面目标解析入口。' })
  const applySurfaceExtend =
    typeof options.applySurfaceExtend === 'function'
      ? options.applySurfaceExtend
      : async () => ({ ok: false, message: '未配置延伸曲面执行入口。' })
  const setSurfacePreview =
    typeof options.setSurfacePreview === 'function' ? options.setSurfacePreview : () => {}
  const previewSurfacePrompt =
    typeof options.previewSurfacePrompt === 'function' ? options.previewSurfacePrompt : null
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
  let generation = 0
  let previewPending = null
  let previewRunning = false
  let previewError = ''
  let provisionalValues = null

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
    if (nextKind === 'surface-trim-curve') {
      return [
        {
          id: 'keep',
          kind: 'trimKeep',
          label: '保留侧',
          defaultValue: 'inside',
        },
      ]
    }
    if (nextKind === 'surface-edge' || nextKind === 'surface-sweep2') {
      return []
    }
    if (nextKind === 'surface-extend') {
      return [
        {
          id: 'distance',
          kind: 'number',
          label: '延伸距离（m，> 0）',
          defaultValue: 1,
          chips: [0.5, 1, 2, 5],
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
    if (step.kind === 'trimKeep') {
      return values.keep === 'outside' ? '保留边界外部 outside' : '保留边界内部 inside'
    }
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
    if (kind === 'surface-trim-curve') {
      opts.push({
        label: '保留内部',
        value: 'inside',
        active: values.keep !== 'outside',
        title: '保留闭合边界圈出的内部区域（并更新预览）',
        run: () => void submitInput('inside'),
      })
      opts.push({
        label: '保留外部',
        value: 'outside',
        active: values.keep === 'outside',
        title: '保留闭合边界外部区域（并更新预览）',
        run: () => void submitInput('outside'),
      })
      opts.push({
        label: '切换保留侧',
        value: 'flip',
        title: '在保留内部与保留外部之间切换',
        run: () => void submitInput('flip'),
      })
      opts.push({
        label: '确认修剪 Enter',
        value: '',
        title: '按当前保留侧生成 trimmed-surface（一条 undo）',
        run: () => void submitInput(''),
      })
    } else if (kind === 'surface-edge') {
      opts.push({
        label: '创建 Enter',
        value: '',
        title: '生成 patch-surface（一条 undo）',
        run: () => void submitInput(''),
      })
    } else if (kind === 'surface-sweep2') {
      opts.push({
        label: `反转第二轨${values.reverseRail2 === true ? '（已反转）' : ''}`,
        value: 'reverse-rail2',
        active: values.reverseRail2 === true,
        title: '调换第 2 条轨道方向并刷新预览（避免斜扭）',
        run: () => void submitInput('reverse-rail2'),
      })
      opts.push({
        label: '创建 Enter',
        value: '',
        title: '生成双轨扫掠 polysurface（一条 undo）',
        run: () => void submitInput(''),
      })
    } else if (kind === 'surface-extend' && targetMeta.objectKind === 'nurbs-surface') {
      for (const side of ['u0', 'u1', 'v0', 'v1']) {
        opts.push({
          label: side.toUpperCase(),
          value: side,
          active: values.side === side,
          title: `选择延伸控制网边界 ${side}`,
          run: () => void submitInput(side),
        })
      }
    }
    if (kind === 'surface-extend' && Array.isArray(step?.chips)) {
      for (const n of step.chips) {
        opts.push({
          label: `${n} m`,
          value: String(n),
          title: `延伸 ${n} m`,
          run: () => void submitInput(String(n)),
        })
      }
    } else if (step?.kind === 'sdfObject') {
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

  function surfaceSummarySuffix() {
    if (kind === 'surface-trim-curve') {
      const sLabel = targetMeta.surfaceLabel ?? '选中曲面'
      const cLabels = Array.isArray(targetMeta.cutterLabels) ? targetMeta.cutterLabels.join('、') : ''
      return cLabels ? `${sLabel}；边界 ${cLabels}` : sLabel
    }
    if (kind === 'surface-edge') {
      const labels = Array.isArray(targetMeta.labels) ? targetMeta.labels.join(' → ') : ''
      return labels ? `边界 ${labels}` : ''
    }
    if (kind === 'surface-sweep2') {
      const rLabels = Array.isArray(targetMeta.railLabels) ? targetMeta.railLabels.join('、') : ''
      const sLabels = Array.isArray(targetMeta.sectionLabels) ? targetMeta.sectionLabels.join('、') : ''
      const rev = values.reverseRail2 === true ? '（第 2 轨已反转）' : ''
      return `轨道 ${rLabels}；截面 ${sLabels}${rev}`
    }
    if (kind === 'surface-extend') {
      const sideText =
        targetMeta.objectKind === 'nurbs-surface' ? `；边界 ${String(values.side ?? 'u1').toUpperCase()}` : ''
      return `${targetMeta.surfaceLabel ?? '选中曲面'}${sideText}`
    }
    return ''
  }

  function render() {
    if (!active) {
      promptText = ''
      return
    }
    const step = currentStep()
    const summary = surfaceSummarySuffix()
    const previewNote = previewError !== '' ? `；预览异常：${previewError}` : ''
    if (error !== '') {
      promptText = `${titleOf(kind)}：${error}（原地重试，Esc 取消）`
    } else if (committing) {
      promptText = `${titleOf(kind)}：正在应用…`
    } else if (kind === 'surface-trim-curve' && step !== null) {
      promptText =
        `${titleOf(kind)}（${summary}）：${step.label} <${stepDefaultLabel(step)}>（输入 inside/outside 或 flip 切换并预览，Enter 创建，Esc 取消${previewNote}）`
    } else if (step === null) {
      const tail = summary !== '' ? `${summary}；` : ''
      promptText = `${titleOf(kind)}：确认创建（${tail}Enter 创建，Esc 取消${previewNote}）`
    } else if (step !== null) {
      const tail = stepIndex + 1 >= steps.length ? 'Enter 执行' : 'Enter 下一步'
      promptText = `${titleOf(kind)}（第 ${stepIndex + 1}/${steps.length} 步）${step.label} <${stepDefaultLabel(step)}>（${tail}，Esc 取消${previewNote}）`
    }
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // headless
    }
  }

  function clearSurfacePreviewSafe() {
    previewPending = null
    previewError = ''
    try {
      setSurfacePreview(null)
    } catch {
      // ignore
    }
  }

  function isSurfacePreviewKind(k) {
    return (
      k === 'surface-offset' ||
      k === 'surface-shell' ||
      k === 'surface-trim-curve' ||
      k === 'surface-edge' ||
      k === 'surface-sweep2' ||
      k === 'surface-extend'
    )
  }

  function triggerSurfacePreview() {
    if (!active || committing || previewSurfacePrompt === null || !isSurfacePreviewKind(kind)) {
      previewPending = null
      return
    }
    const effective = provisionalValues === null ? { ...values } : { ...values, ...provisionalValues }
    previewPending = { kind, targetMeta, values: effective, generation }
    if (!previewRunning) void runSurfacePreviewLoop()
  }

  async function runSurfacePreviewLoop() {
    previewRunning = true
    try {
      while (previewPending !== null) {
        const job = previewPending
        previewPending = null
        let res
        try {
          res = await previewSurfacePrompt(job.kind, job.targetMeta, job.values)
        } catch (err) {
          res = { ok: false, message: err instanceof Error ? err.message : String(err) }
        }
        if (!active || job.generation !== generation) continue
        if (res?.ok === true && res.mesh !== null && typeof res.mesh === 'object') {
          previewError = ''
          try {
            setSurfacePreview({
              kind: job.kind,
              mesh: res.mesh,
              area: Number.isFinite(res.area) ? res.area : null,
              faceCount: Number.isFinite(res.faceCount) ? res.faceCount : null,
            })
          } catch {
            // ignore
          }
        } else if (res?.ok === false) {
          previewError =
            typeof res.message === 'string' && res.message !== '' ? res.message : '预览失败。'
          try {
            setSurfacePreview(null)
          } catch {
            // ignore
          }
        }
      }
    } finally {
      previewRunning = false
      if (active && previewError !== '' && error === '') render()
    }
  }

  function finish() {
    active = false
    committing = false
    error = ''
    provisionalValues = null
    clearSurfacePreviewSafe()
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

    if (kind === 'surface-trim-curve') {
      const result = await applySurfaceTrimCurve({ keep: values.keep === 'outside' ? 'outside' : 'inside' })
      if (result?.ok !== true) {
        committing = false
        return inlineError(result?.message ?? '按曲线修剪失败。')
      }
      finish()
      return { ok: true, id: result.id, executed: true, close: false }
    }

    if (kind === 'surface-edge') {
      const result = await applyEdgeSurface()
      if (result?.ok !== true) {
        committing = false
        return inlineError(result?.message ?? '边缘曲面创建失败。')
      }
      finish()
      return { ok: true, id: result.id, executed: true, close: false }
    }

    if (kind === 'surface-sweep2') {
      const result = await applySurfaceSweep2({ reverseRail2: values.reverseRail2 === true })
      if (result?.ok !== true) {
        committing = false
        return inlineError(result?.message ?? '双轨扫掠失败。')
      }
      finish()
      return { ok: true, id: result.id, executed: true, close: false }
    }

    if (kind === 'surface-extend') {
      const result = await applySurfaceExtend({
        side: values.side ?? 'u1',
        distance: values.distance,
      })
      if (result?.ok !== true) {
        committing = false
        return inlineError(result?.message ?? '延伸曲面失败。')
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
    provisionalValues = null
    previewError = ''
    previewPending = null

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
    } else if (nextKind === 'surface-trim-curve') {
      const target = resolveTrimCurveTarget()
      if (target?.ok !== true) return { ok: false, message: target?.message ?? '请选择 1 个曲面与 ≥1 条闭合边界曲线。' }
      targetMeta = {
        surfaceId: target.surfaceId,
        surfaceLabel: target.surfaceLabel,
        cutterIds: target.cutterIds ?? [],
        cutterLabels: target.cutterLabels ?? [],
        cutterPolygons: target.cutterPolygons ?? [],
      }
      values = { keep: 'inside' }
    } else if (nextKind === 'surface-edge') {
      const target = resolveEdgeSurfaceTarget()
      if (target?.ok !== true) return { ok: false, message: target?.message ?? '请选择 2–4 条开放边界曲线。' }
      targetMeta = {
        curveIds: target.curveIds ?? [],
        labels: target.labels ?? [],
        spec: target.spec ?? null,
      }
      values = {}
    } else if (nextKind === 'surface-sweep2') {
      const target = resolveSweep2Target()
      if (target?.ok !== true) return { ok: false, message: target?.message ?? '请选择 2 条开放轨道与 1–2 条截面曲线。' }
      targetMeta = {
        railLabels: target.railLabels ?? [],
        sectionLabels: target.sectionLabels ?? [],
      }
      values = { reverseRail2: false }
    } else if (nextKind === 'surface-extend') {
      const target = resolveExtendSurfaceTarget()
      if (target?.ok !== true) return { ok: false, message: target?.message ?? '请选择 1 张拉伸面或 NURBS 曲面。' }
      targetMeta = {
        object: target.object ?? null,
        objectId: target.object?.id,
        objectKind: target.objectKind ?? target.object?.kind,
        surfaceLabel: target.surfaceLabel ?? target.object?.id,
      }
      values = { side: 'u1', distance: 1 }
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

    generation += 1
    kind = nextKind
    active = true
    committing = false
    error = ''
    steps = buildSteps(nextKind)
    stepIndex = 0
    // 如果单变换 SDF 已经有当前选中且用户是直接敲命令，可让第 1 步支持 Enter 直接默认选中并前进
    render()
    triggerSurfacePreview()
    return {
      ok: true,
      active: true,
      kind,
      stepCount: steps.length,
      awaitSelection: true,
      prompt: promptText,
    }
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
      const trimTokens = [
        'inside', 'in', 'outside', 'out', 'flip', 'f', 'invert',
        'confirm', 'ok', '确定', '创建', '内部', '外部', '反转', '切换', '切换保留侧', '保留内部', '保留外部',
      ]
      const sweep2Tokens = ['reverse-rail2', 'reverse', 'rev', 'confirm', 'ok', '确定', '创建', '反转', '反转第二轨']
      const extendTokens = ['u0', 'u1', 'v0', 'v1']
      const lower = raw.toLowerCase()
      const isObj = sdfObjects().some((o) => o.id === raw || o.name === raw)
      const isTrimToken =
        currentStep()?.kind === 'trimKeep' && trimTokens.includes(lower)
      const isSweep2Token =
        kind === 'surface-sweep2' && sweep2Tokens.includes(lower)
      const isExtendToken =
        kind === 'surface-extend' && extendTokens.includes(lower)
      if (!dirs.includes(lower) && !isTrimToken && !isSweep2Token && !isExtendToken && !isObj) {
        cancel({ silent: true })
        return null
      }
    }

    error = ''
    const step = currentStep()
    if (step === null) {
      if (kind === 'surface-edge' && raw === '') return commit()
      if (kind === 'surface-sweep2') {
        const lower = raw.toLowerCase()
        if (raw === '' || lower === 'confirm' || lower === 'ok' || lower === '确定' || lower === '创建') {
          return commit()
        }
        if (
          lower === 'reverse-rail2' ||
          lower === 'reverse' ||
          lower === 'rev' ||
          raw === '反转' ||
          raw === '反转第二轨'
        ) {
          values.reverseRail2 = values.reverseRail2 !== true
          render()
          triggerSurfacePreview()
          return {
            ok: true,
            output: `第 2 条轨道方向已${values.reverseRail2 ? '反转' : '恢复'}。`,
            close: false,
            executed: false,
          }
        }
        return inlineError('双轨扫掠已就绪：按 Enter 创建，或输入 reverse-rail2 反转第 2 条轨道。')
      }
      return null
    }

    if (kind === 'surface-extend' && targetMeta.objectKind === 'nurbs-surface') {
      const lower = raw.toLowerCase()
      if (['u0', 'u1', 'v0', 'v1'].includes(lower)) {
        values.side = lower
        render()
        triggerSurfacePreview()
        return {
          ok: true,
          output: `已选择延伸边界 ${lower.toUpperCase()}；请输入距离或 Enter 延伸 ${formatPromptScalar(values.distance)} m。`,
          close: false,
          executed: false,
        }
      }
    }

    if (step.kind === 'trimKeep') {
      const lower = raw.toLowerCase()
      if (raw === '' || lower === 'confirm' || raw === 'ok' || raw === '确定' || raw === '创建') {
        return commit()
      }
      if (lower === 'flip' || lower === 'f' || lower === 'invert' || raw === '反转' || raw === '切换' || raw === '切换保留侧') {
        values.keep = values.keep === 'outside' ? 'inside' : 'outside'
        render()
        triggerSurfacePreview()
        return {
          ok: true,
          output: `保留侧已切换为：${values.keep === 'outside' ? '保留边界外部' : '保留边界内部'}。`,
          close: false,
          executed: false,
        }
      }
      if (lower === 'inside' || lower === 'in' || raw === '内部' || raw === '保留内部') {
        values.keep = 'inside'
        render()
        triggerSurfacePreview()
        return { ok: true, output: '保留侧已设为：保留边界内部（Enter 创建）。', close: false, executed: false }
      }
      if (lower === 'outside' || lower === 'out' || raw === '外部' || raw === '保留外部') {
        values.keep = 'outside'
        render()
        triggerSurfacePreview()
        return { ok: true, output: '保留侧已设为：保留边界外部（Enter 创建）。', close: false, executed: false }
      }
      return inlineError('请输入 inside/内部、outside/外部 或 flip/切换；Enter 创建。')
    }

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

  function inputPreview(rawText) {
    if (!active || committing || !isSurfacePreviewKind(kind)) return false
    const step = currentStep()
    if (step === null || step.kind !== 'number') return false
    const raw = String(rawText ?? '').trim()
    if (raw === '') {
      provisionalValues = null
      triggerSurfacePreview()
      return true
    }
    const parsed = parsePromptNumber(raw)
    if (!parsed.ok) return false
    if (step.positive === true && !(parsed.value > 0)) return false
    if (step.nonZero === true && Math.abs(parsed.value) <= 1e-12) return false
    provisionalValues = { [step.id]: parsed.value }
    triggerSurfacePreview()
    return true
  }

  return {
    start,
    cancel,
    backspace,
    pickSdf,
    submitInput,
    inputPreview,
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
