/**
 * 曲面命令的 Rhino 式命令行会话（P289）。
 *
 * 背景：P238/P244/P257 的曲面创建命令用非模态对话框收参数。对话框能用，但与
 * 「命令启动 → 命令行逐步提示」的 Rhino 习惯不一致：用户要先点按钮、再在弹窗
 * 里填表，Esc/Enter 的语义也和 dock 里已有的绘制（P236）/选择（P242）会话对不上。
 *
 * 本模块把六种「按曲线创建」命令改成一条命令行状态机：
 *
 *   命令启动（选曲线由 awaitSelection 负责，C0/C2 预选直接通过）
 *     → 参数步骤（方向/距离/轴起点/轴方向/角度：每步都有默认值，
 *        Enter 接受默认并前进；键入数值或选项名同步更新预览）
 *     → 确认（Enter 创建；chips 可点选项/常用值）
 *
 * 设计要点：
 *  - **只做状态机与纯解析**：dock 提示、视口预览、内核请求、文档写入全部通过
 *    注入接口，因此可以在 Node 里直接断言步骤、默认值、选项解析、零写入取消；
 *  - 预览走注入的 `previewSpec(spec)`（内核临时面 → 网格 → dispose）：每次参数
 *    变化后刷新，请求串行化且「最新的赢」，连续输入不会堆请求；
 *  - 失败口径：非法输入/非法选择**原地报错、会话不关**；Esc 是零写入取消；
 *    服务端创建失败同样留在会话里让用户改参数重试。
 */

import { formatNumber } from './geo-model.js'
import {
  SURFACE_CREATE_LABELS,
  buildSurfaceCreatePayload,
  buildSurfacePreviewSpec,
  resolveSurfaceCreateSelection,
} from './geo-surface-commands.js'

/** 本会话覆盖的六种「按曲线创建」命令。 */
export const SURFACE_PROMPT_KINDS = Object.freeze([
  'planar',
  'extrude',
  'revolve',
  'loft',
  'sweep',
  'patch',
])

/**
 * 各 kind 的**必填参数步骤**（选项不占步骤：选项在提示行里随时可点/可键入）。
 *
 * 顺序即 Rhino 的提问顺序：
 *  - extrude：方向 → 距离；
 *  - revolve：轴起点 → 轴方向 → 角度；
 *  - 其余四种的参数就是选中的曲线，启动即到「确认」。
 */
const STEP_TABLES = Object.freeze({
  planar: Object.freeze([]),
  extrude: Object.freeze([
    Object.freeze({
      id: 'direction',
      kind: 'direction',
      label: '拉伸方向',
      hint: '输入 X / Y / Z / CPlane 法向，或 x,y,z 向量',
    }),
    Object.freeze({
      id: 'distance',
      kind: 'number',
      label: '拉伸距离（m）',
      hint: '大于 0 的米数',
    }),
  ]),
  revolve: Object.freeze([
    Object.freeze({
      id: 'axis-origin',
      kind: 'point',
      label: '旋转轴起点（x,y,z）',
      hint: '默认原点',
    }),
    Object.freeze({
      id: 'axis',
      kind: 'direction',
      label: '旋转轴方向',
      hint: '输入 X / Y / Z / CPlane 法向，或 x,y,z 向量',
    }),
    Object.freeze({
      id: 'angle',
      kind: 'number',
      label: '旋转角（°）',
      hint: '0–360°，360 表示整圈',
    }),
  ]),
  loft: Object.freeze([]),
  sweep: Object.freeze([]),
  patch: Object.freeze([]),
})

/** 取消/退出命令行的键入别名（与选择/绘制会话同一套习惯）。 */
const CANCEL_TOKENS = Object.freeze(['x', 'esc', 'cancel', '取消', '退出'])

/** 重选（只用于「选择非法」状态；清空选择后重新进入 awaitSelection）。 */
const RESELECT_TOKENS = Object.freeze(['select', 'sel', '选择', '重选', '重新选择'])

/**
 * 「实体/闭合」两个 v4 options 键的键入别名。
 *
 * 刻意**不**收 `s` / `c` 这种单字母：命令行的 `c`/`s` 已经是圆/样条的别名，
 * 抢过来会让「想执行命令却切换了选项」成为静默错误。
 */
const OPTION_TOKENS = Object.freeze({
  solid: 'solid',
  entity: 'solid',
  实体: 'solid',
  closed: 'closed',
  闭合: 'closed',
  封盖: 'closed',
})

/** 方向步骤的轴别名。 */
const AXIS_ALIASES = Object.freeze({
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
  '-x': [-1, 0, 0],
  '-y': [0, -1, 0],
  '-z': [0, 0, -1],
})

/** `1` 而不是 `1.000`；`2.5` 保留小数。命令行的默认值要短。 */
function formatScalar(value) {
  if (!Number.isFinite(value)) return '—'
  return String(Number(value.toFixed(6)))
}

/** `0, 0, 1`。 */
function formatVec(vector) {
  if (!Array.isArray(vector) || vector.length < 3) return '—'
  return `${formatScalar(vector[0])}, ${formatScalar(vector[1])}, ${formatScalar(vector[2])}`
}

/** 当前工作平面法向；缺失/畸形回退世界 +Z（命令不能因为 CPlane 坏掉而崩）。 */
function cplaneNormal(cplane) {
  const normal = cplane?.normal
  if (
    Array.isArray(normal) &&
    normal.length >= 3 &&
    normal.every((entry) => Number.isFinite(entry)) &&
    Math.hypot(normal[0], normal[1], normal[2]) > 1e-9
  ) {
    return [normal[0], normal[1], normal[2]]
  }
  return [0, 0, 1]
}

/**
 * 各 kind 的初始值：方向/轴缺省取**当前 CPlane 法向**（Rhino 的 Normal 方向），
 * 距离 1 m、角度 360°、轴起点原点——都是建筑里最常用的默认。
 */
export function createSurfacePromptValues(kind, cplane) {
  const normal = cplaneNormal(cplane)
  const values = { closed: false, solid: false }
  if (kind === 'extrude') {
    values.dx = normal[0]
    values.dy = normal[1]
    values.dz = normal[2]
    values.distance = 1
  }
  if (kind === 'revolve') {
    values.ox = 0
    values.oy = 0
    values.oz = 0
    values.dx = normal[0]
    values.dy = normal[1]
    values.dz = normal[2]
    values.angleDegrees = 360
  }
  return values
}

/** 步骤表（测试/验收读；返回浅拷贝，调用方改不到常量）。 */
export function surfacePromptSteps(kind) {
  const table = STEP_TABLES[kind]
  if (table === undefined) return []
  return table.map((step) => ({ ...step }))
}

/**
 * 解析一个数字：接受 `2`、`2.5`、`180°`、`2m`、`2 米`。
 *
 * @returns {{ok:true, value:number} | {ok:false, message:string}}
 */
export function parseSurfaceNumber(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return { ok: false, message: '需要一个数字。' }
  // 单位是用户输入习惯，不是契约：去掉常见后缀再解析，避免“2m 不是数字”。
  const stripped = raw.replace(/[°度]\s*$/, '').replace(/\s*(m|米)\s*$/i, '').trim()
  const value = Number(stripped)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `「${raw}」不是有效数字。` }
  }
  return { ok: true, value }
}

/**
 * 解析一个世界坐标点：`x,y,z` / `x y z` / `(x,y,z)` / `[x y z]`。
 *
 * @returns {{ok:true, point:[number,number,number]} | {ok:false, message:string}}
 */
export function parseSurfacePoint(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return { ok: false, message: '需要一个坐标点（x,y,z）。' }
  const cleaned = raw.replace(/^[([{]\s*/, '').replace(/\s*[)\]}]$/, '')
  const parts = cleaned.includes(',') ? cleaned.split(',') : cleaned.split(/\s+/)
  const numbers = parts.map((part) => Number(part.trim()))
  if (numbers.length !== 3 || numbers.some((value) => !Number.isFinite(value))) {
    return { ok: false, message: `「${raw}」不是有效的 x,y,z 坐标。` }
  }
  return { ok: true, point: [numbers[0], numbers[1], numbers[2]] }
}

/**
 * 解析方向：轴名（x/y/z/±）→ 单位轴；`cplane`/法向 → 当前工作平面法向；
 * 其余按 `x,y,z` 向量（零向量拒绝）。
 *
 * @param {string} text
 * @param {object|null} cplane
 * @returns {{ok:true, direction:[number,number,number], label:string} | {ok:false, message:string}}
 */
export function parseSurfaceDirection(text, cplane) {
  const raw = typeof text === 'string' ? text.trim() : ''
  const lower = raw.toLowerCase()
  if (lower === '') return { ok: false, message: '需要一个方向（X / Y / Z / CPlane 法向，或 x,y,z）。' }
  if (lower === 'cplane' || lower === 'cp' || lower === 'n' || lower === 'normal' || raw === '法向') {
    return { ok: true, direction: cplaneNormal(cplane), label: 'CPlane 法向' }
  }
  const axis = AXIS_ALIASES[lower]
  if (axis !== undefined) return { ok: true, direction: [...axis], label: `${lower.toUpperCase()} 轴` }
  const point = parseSurfacePoint(raw)
  if (!point.ok) {
    return {
      ok: false,
      message: `「${raw}」不是方向：输入 X / Y / Z / CPlane 法向，或 x,y,z 向量。`,
    }
  }
  const [dx, dy, dz] = point.point
  if (!(Math.hypot(dx, dy, dz) > 0)) {
    return { ok: false, message: '方向向量不能为零。' }
  }
  return { ok: true, direction: [dx, dy, dz], label: formatVec([dx, dy, dz]) }
}

/** 当前步骤的默认值展示（提示行里的 `<…>`）。 */
function stepDefault(step, values) {
  if (step.kind === 'number') {
    return step.id === 'angle' ? `${formatScalar(values.angleDegrees)}°` : `${formatScalar(values.distance)}`
  }
  if (step.kind === 'point') {
    return `${formatVec([values.ox, values.oy, values.oz])}`
  }
  return formatVec([values.dx, values.dy, values.dz])
}

/** 选择摘要：只写用户需要确认的**顺序**，不把整份选择贴到提示行。 */
function selectionSummary(kind, selection) {
  const ids = (list) => (Array.isArray(list) ? list.map((id) => String(id)) : [])
  if (selection === null) return ''
  switch (kind) {
    case 'planar':
      return `边界 ${ids(selection.boundaries).join('、')}`
    case 'extrude':
    case 'revolve':
      return `轮廓 ${String(selection.profile)}`
    case 'loft':
      return `截面 ${ids(selection.sections).join(' → ')}`
    case 'sweep':
      return `轨道 ${String(selection.rail)} / 轮廓 ${String(selection.profile)}`
    case 'patch':
      return `边界 ${ids(selection.boundaries).join(' → ')}`
    default:
      return ''
  }
}

/** 生成选项的显示文本（planar 没有 options 字段，不显示）。 */
function optionsText(kind, values) {
  if (kind === 'planar') return ''
  return `实体 ${values.solid === true ? '是' : '否'} / 闭合 ${values.closed === true ? '是' : '否'}`
}

/** `cmd` 是否像一个可执行命令：是则让 dock 结束本会话去跑命令（Rhino 习惯）。 */
function isCommandLike(text, isCommandToken) {
  if (typeof isCommandToken !== 'function') return false
  try {
    return isCommandToken(text) === true
  } catch {
    return false
  }
}

/** 视口/body 聚焦时也能收键；输入框聚焦时跳过（交给 dock 的 Enter/Esc）。 */
function isEditableTarget(target) {
  if (target === null || typeof target !== 'object') return false
  const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  return target.isContentEditable === true
}

/**
 * 创建一条曲面命令行会话。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何会话快照
 * @param {() => object|null} [options.getCPlane] 当前工作平面
 * @param {(prompt:object|null) => void} [options.setPrompt] dock 提示/选项
 * @param {() => void} [options.clearPrompt] 清除 dock 提示
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {(kind:string, text:string) => boolean} [options.record] 写命令历史
 * @param {(preview:object|null) => object|null} [options.setPreview] 视口预览
 * @param {(spec:object) => Promise<object>} [options.previewSpec] 内核临时面预览
 * @param {(payload:object) => Promise<object>} [options.createSurface] 一次 create（一条 undo）
 * @param {() => void} [options.refreshRibbon]
 * @param {(listener:(state:object)=>void) => (() => void)} [options.subscribeGeo] 订阅会话变化
 * @param {(text:string) => boolean} [options.isCommandToken] 文本是否是已注册命令
 * @param {(kind:string) => object} [options.reselect] 清空选择并重新进入选择阶段
 */
export function createGeoSurfacePromptSession(options = {}) {
  const getGeoState = typeof options.getGeoState === 'function' ? options.getGeoState : () => ({})
  const getCPlane = typeof options.getCPlane === 'function' ? options.getCPlane : () => null
  const setDockPrompt = typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt = typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const recordEvent = typeof options.record === 'function' ? options.record : () => false
  const setViewportPreview =
    typeof options.setPreview === 'function' ? options.setPreview : () => null
  const previewSpec =
    typeof options.previewSpec === 'function' ? options.previewSpec : async () => ({ ok: false })
  const createSurface =
    typeof options.createSurface === 'function'
      ? options.createSurface
      : async () => ({ ok: false, message: '没有可用的创建入口。' })
  const refresh = typeof options.refreshRibbon === 'function' ? options.refreshRibbon : () => {}
  const subscribeGeo = typeof options.subscribeGeo === 'function' ? options.subscribeGeo : null
  const isCommandToken =
    typeof options.isCommandToken === 'function' ? options.isCommandToken : null
  const reselectInjected =
    typeof options.reselect === 'function' ? options.reselect : () => ({})

  let active = false
  let kind = null
  let selection = null
  let loftReversed = false
  let selectionError = ''
  let steps = []
  let stepIndex = 0
  let values = { closed: false, solid: false }
  /** 输入框里的**临时**值（未按 Enter）：只影响预览，不写进会话值。 */
  let provisionalValues = null
  let error = ''
  let committing = false
  let promptText = ''
  let lastSelectionSignature = ''
  let unsubscribeGeo = null
  let listening = false
  let previewRunning = false
  let previewPending = null
  let previewLoopPromise = null
  let previewInfo = null
  let previewError = ''
  /** 每次 start/cancel 自增：迟到的预览结果不能改到新一轮会话。 */
  let generation = 0

  const label = () => SURFACE_CREATE_LABELS[kind] ?? '曲面'

  function currentStep() {
    return steps[stepIndex] ?? null
  }

  function numericValues() {
    const result = {}
    for (const key of ['ox', 'oy', 'oz', 'dx', 'dy', 'dz', 'distance', 'angleDegrees']) {
      if (typeof values[key] === 'number') result[key] = values[key]
    }
    return result
  }

  function payloadValues() {
    const flat = numericValues()
    const extra = {}
    if (values.closed === true) extra.closed = true
    if (values.solid === true) extra.solid = true
    return { ...flat, options: extra }
  }

  function previewValues() {
    return provisionalValues === null ? numericValues() : provisionalValues
  }

  function selectionSignature(state) {
    const ids = Array.isArray(state?.selectedIds)
      ? state.selectedIds
      : typeof state?.selectedId === 'string'
        ? [state.selectedId]
        : []
    return `${String(kind)}|${ids.join(',')}`
  }

  /* ─────────────────────── 提示行 ─────────────────────── */

  function promptOptions() {
    const rows = []
    if (selectionError !== '') {
      rows.push({
        label: '重新选择',
        value: '',
        title: '清空当前选择并重新进入选择阶段（不写文档）',
        run: () => reselect(),
      })
      rows.push({
        label: '取消 Esc',
        value: '',
        title: '取消本次命令（不写文档）',
        run: () => cancel(),
      })
      return rows
    }
    if (kind !== 'planar') {
      rows.push({
        label: `实体 ${values.solid === true ? '是' : '否'}`,
        value: 'solid',
        active: values.solid === true,
        title: '切换 options.solid（随对象保存；v4/内核暂不改变几何）',
        run: () => toggleOption('solid'),
      })
      rows.push({
        label: `闭合 ${values.closed === true ? '是' : '否'}`,
        value: 'closed',
        active: values.closed === true,
        title: '切换 options.closed（随对象保存；v4/内核暂不改变几何）',
        run: () => toggleOption('closed'),
      })
    }
    const step = currentStep()
    if (kind === 'loft' && selection !== null && Array.isArray(selection.sections) && selection.sections.length >= 2) {
      rows.push({
        label: '反转顺序',
        value: 'reverse',
        title: '反转放样截面顺序并刷新预览（不改文档选择）',
        run: () => reverseLoftSections(),
      })
    }
    if (step === null) {
      rows.push({
        label: '创建 Enter',
        value: '',
        title: '按当前参数创建曲面（一条 undo）',
        run: () => commitFromEnter(),
      })
    }
    if (step !== null && step.kind === 'number') {
      const candidates = step.id === 'angle' ? [90, 180, 270, 360] : [1, 2, 5]
      for (const value of candidates) {
        rows.push({
          label: step.id === 'angle' ? `${value}°` : `${value} m`,
          value: String(value),
          title: `设为 ${value} 并${stepIndex + 1 >= steps.length ? '创建' : '进入下一步'}`,
          run: () => chooseStepValue(step, String(value)),
        })
      }
    }
    if (step !== null && step.kind === 'direction') {
      for (const [labelText, value] of [
        ['X', 'x'],
        ['Y', 'y'],
        ['Z', 'z'],
        ['法向', 'cplane'],
      ]) {
        rows.push({
          label: labelText,
          value,
          title: `方向设为 ${labelText === '法向' ? '当前工作平面法向' : `${labelText} 轴`}`,
          run: () => chooseStepValue(step, value),
        })
      }
    }
    if (step !== null && step.kind === 'point') {
      rows.push({
        label: '原点',
        value: '0,0,0',
        title: '起点设为世界原点',
        run: () => chooseStepValue(step, '0,0,0'),
      })
    }
    rows.push({
      label: '取消 Esc',
      value: '',
      title: '取消本次命令（不写文档）',
      run: () => cancel(),
    })
    return rows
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
      promptText = `${label()}：正在创建…`
    } else {
      const step = currentStep()
      const summary = selectionSummary(kind, selection)
      const optionsPart = optionsText(kind, values)
      const tail = [summary, optionsPart].filter((part) => part !== '').join('；')
      if (step === null) {
        promptText = `${label()}：确认创建（${tail}；Enter 创建，Esc 取消）`
      } else {
        const hint = stepIndex + 1 >= steps.length ? 'Enter 创建' : 'Enter 下一步'
        const stepText =
          `（第 ${stepIndex + 1}/${steps.length} 步）${step.label} <${stepDefault(step, values)}>` +
          `（${tail}；${hint}，Esc 取消）`
        promptText = `${label()}${stepText}`
      }
    }
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // dock 未挂载（纯 Node 测试）：状态机照跑。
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
    try {
      setViewportPreview(null)
    } catch {
      // 视口未挂载。
    }
  }

  function requestPreview() {
    if (!active || committing || selectionError !== '') {
      previewPending = null
      return
    }
    const built = buildSurfacePreviewSpec(kind, selection, previewValues())
    if (built.ok !== true) {
      previewPending = null
      return
    }
    // 最新一次参数覆盖旧请求：只保留一份待跑 spec，避免逐字符堆请求。
    previewPending = { spec: built.spec, generation }
    if (!previewRunning) previewLoopPromise = runPreviewLoop()
  }

  async function runPreviewLoop() {
    previewRunning = true
    try {
      while (previewPending !== null) {
        const job = previewPending
        previewPending = null
        let result
        try {
          result = await previewSpec(job.spec)
        } catch (failure) {
          result = {
            ok: false,
            message: failure instanceof Error ? failure.message : String(failure),
          }
        }
        // 会话已结束/重开：迟到结果直接丢弃，不能把预览画到下一轮。
        if (!active || job.generation !== generation) continue
        if (result?.ok === true && result.mesh !== null && typeof result.mesh === 'object') {
          previewError = ''
          try {
            previewInfo =
              setViewportPreview({
                kind,
                mesh: result.mesh,
                area: Number.isFinite(result.area) ? result.area : null,
                faceCount: Number.isFinite(result.faceCount) ? result.faceCount : null,
              }) ?? null
          } catch {
            previewInfo = null
          }
        } else {
          previewError =
            typeof result?.message === 'string' && result.message !== ''
              ? result.message
              : '预览失败。'
          clearPreview()
        }
      }
    } finally {
      previewRunning = false
      previewLoopPromise = null
      // 预览结果只影响提示行的“预览失败”注记；不重绘会漏掉这条信息。
      if (active && previewError !== '' && error === '') render()
    }
  }

  /* ─────────────────────── 步骤推进 ─────────────────────── */

  function applyStepValue(step, text) {
    if (step.kind === 'number') {
      const parsed = parseSurfaceNumber(text)
      if (!parsed.ok) return parsed
      if (step.id === 'distance') {
        if (!(parsed.value > 0)) return { ok: false, message: '拉伸距离必须大于 0（米）。' }
        values.distance = parsed.value
        return { ok: true, output: `拉伸距离 = ${formatScalar(parsed.value)} m` }
      }
      if (!(parsed.value > 0) || parsed.value > 360) {
        return { ok: false, message: '旋转角必须在 (0, 360] 度之间（360 表示整圈）。' }
      }
      values.angleDegrees = parsed.value
      return { ok: true, output: `旋转角 = ${formatScalar(parsed.value)}°` }
    }
    if (step.kind === 'point') {
      const parsed = parseSurfacePoint(text)
      if (!parsed.ok) return parsed
      values.ox = parsed.point[0]
      values.oy = parsed.point[1]
      values.oz = parsed.point[2]
      return { ok: true, output: `旋转轴起点 = ${formatVec(parsed.point)}` }
    }
    if (step.kind === 'direction') {
      const parsed = parseSurfaceDirection(text, getCPlane())
      if (!parsed.ok) return parsed
      values.dx = parsed.direction[0]
      values.dy = parsed.direction[1]
      values.dz = parsed.direction[2]
      const name = step.id === 'axis' ? '旋转轴方向' : '拉伸方向'
      return { ok: true, output: `${name} = ${parsed.label}` }
    }
    return { ok: false, message: `未知的参数步骤：${String(step.id)}。` }
  }

  /** 前进到下一步；已在最后一步则直接创建。返回是否进入了提交。 */
  function advance() {
    provisionalValues = null
    if (stepIndex + 1 >= steps.length) {
      // 不 await：dock 的 pending 机制只覆盖命令包装那一层；这里给回执，
      // 创建结果通过 notify + 提示行反馈（与绘制会话的 commit 口径一致）。
      void commit()
      return { committing: committing === true }
    }
    stepIndex += 1
    clearInlineError()
    render()
    requestPreview()
    refresh()
    return { committing: false }
  }

  function chooseStepValue(step, text) {
    if (!active || committing || selectionError !== '') return { ok: false }
    const applied = applyStepValue(step, text)
    if (applied.ok !== true) return inlineError(applied.message)
    const moved = advance()
    // 提交在 advance 里同步走到“正在创建”，或在校验失败时把原因写回提示行。
    if (moved.committing === true) {
      return { ok: true, output: `${applied.output}；正在创建${label()}…`, close: false, executed: false }
    }
    if (error !== '' || selectionError !== '') {
      return { ok: false, output: error !== '' ? error : selectionError, close: false, executed: false }
    }
    const next = currentStep()
    return {
      ok: true,
      output: `${applied.output}；${next === null ? 'Enter 创建' : `请输入${next.label}`}。`,
      close: false,
      executed: false,
    }
  }

  function submitEnter() {
    if (!active) return null
    if (committing) {
      return { ok: false, output: '正在创建曲面，请稍候…', close: false, executed: false }
    }
    if (selectionError !== '') {
      return inlineError(`选择不可用：${selectionError}`)
    }
    const step = currentStep()
    if (step === null) return commitFromEnter()
    // Enter 接受当前值（默认值或已键入值）：等价于把该值再走一遍校验。
    const applied = applyStepValue(step, stepInputText(step))
    if (applied.ok !== true) return inlineError(applied.message)
    const moved = advance()
    if (moved.committing === true) {
      return { ok: true, output: `${applied.output}；正在创建${label()}…`, close: false, executed: false }
    }
    if (error !== '' || selectionError !== '') {
      return { ok: false, output: error !== '' ? error : selectionError, close: false, executed: false }
    }
    const next = currentStep()
    return {
      ok: true,
      output: `${applied.output}；${next === null ? 'Enter 创建' : `请输入${next.label}`}。`,
      close: false,
      executed: false,
    }
  }

  /** 当前步骤的“已生效值”文本：用于 Enter 接受默认/已输入值。 */
  function stepInputText(step) {
    if (step.kind === 'number') {
      return step.id === 'angle' ? String(values.angleDegrees) : String(values.distance)
    }
    if (step.kind === 'point') return `${values.ox},${values.oy},${values.oz}`
    return `${values.dx},${values.dy},${values.dz}`
  }

  /** 确认态 Enter：开始创建；提交是异步的，完成/失败通过提示行与 notify 反馈。 */
  function commitFromEnter() {
    void commit()
    if (committing === true) {
      return { ok: true, output: `正在创建${label()}…`, close: false, executed: false }
    }
    return {
      ok: false,
      output: error !== '' ? error : selectionError,
      close: false,
      executed: false,
    }
  }

  /* ─────────────────────── 选项 ─────────────────────── */

  function toggleOption(name) {
    if (!active || committing || selectionError !== '') return { ok: false }
    // 平面面的 v4 schema 没有 options 字段：不提供开关，也不允许键入——
    // 否则“设了但发不出”会在提交时才报错，比不提供更糟。
    if (kind === 'planar') {
      return inlineError('平面面 v4 schema 没有 options 字段；实体/闭合对它不适用。')
    }
    const key = name === 'closed' ? 'closed' : 'solid'
    values[key] = values[key] !== true
    provisionalValues = null
    clearInlineError()
    render()
    requestPreview()
    return {
      ok: true,
      output: `${key === 'solid' ? '实体' : '闭合'}：${values[key] === true ? '是' : '否'}（options.${key}，随对象保存）`,
      close: false,
      executed: false,
    }
  }

  function applyLoftDirection(resolvedSelection) {
    if (
      kind !== 'loft' ||
      loftReversed !== true ||
      resolvedSelection === null ||
      !Array.isArray(resolvedSelection.sections)
    ) {
      return resolvedSelection
    }
    return {
      ...resolvedSelection,
      sections: [...resolvedSelection.sections].reverse(),
      polygons: Array.isArray(resolvedSelection.polygons)
        ? [...resolvedSelection.polygons].reverse()
        : resolvedSelection.polygons,
    }
  }

  function reverseLoftSections() {
    if (!active || committing || selectionError !== '' || kind !== 'loft' || selection === null) {
      return { ok: false }
    }
    loftReversed = !loftReversed
    selection = {
      ...selection,
      sections: [...selection.sections].reverse(),
      polygons: [...selection.polygons].reverse(),
    }
    clearInlineError()
    render()
    requestPreview()
    return {
      ok: true,
      output: `已反转放样截面顺序：${selection.sections.join(' → ')}`,
      close: false,
      executed: false,
    }
  }

  /* ─────────────────────── 取消 / 重选 ─────────────────────── */

  function reset() {
    active = false
    kind = null
    selection = null
    loftReversed = false
    selectionError = ''
    steps = []
    stepIndex = 0
    values = { closed: false, solid: false }
    provisionalValues = null
    error = ''
    committing = false
    previewPending = null
    previewError = ''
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
    if (cancelOptions?.silent !== true) {
      const output = `已取消${name}（未写入文档）。`
      say(output, 'info')
      recordEvent('hint', output)
    }
    return true
  }

  function reselect() {
    if (!active) return { ok: false, output: '当前没有等待参数的曲面命令。', close: false, executed: false }
    const name = label()
    // reset() 之后本会话已经忘了自己在跑哪条命令；重新触发命令需要 kind。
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

  /* ─────────────────────── 键盘 ─────────────────────── */

  function onGlobalKeyDown(event) {
    if (!active || event?.defaultPrevented === true) return
    // 输入框聚焦时 Enter/Esc/Backspace 属于 dock 的输入编辑，不能重复消费；
    // 视口/body 聚焦时才由会话接管（与绘制会话同一个取舍）。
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
        // 捕获阶段：命令等待参数时 Esc/Enter 属于命令，不能被 AI 面板先吞掉。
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
    if (stepIndex === 0) {
      say(`${label()}：已经是第一步；Esc 取消。`, 'warn')
      return true
    }
    stepIndex -= 1
    provisionalValues = null
    clearInlineError()
    render()
    requestPreview()
    refresh()
    say(`${label()}：回到「${currentStep()?.label ?? '确认'}」。`, 'info')
    return true
  }

  /* ─────────────────────── 输入 ─────────────────────── */

  /**
   * 命令历史/⌨ 输入。返回 null 表示「这不是本会话的输入」，交回 dock 普通命令解析。
   */
  function submitInput(text) {
    if (!active) return null
    const raw = typeof text === 'string' ? text.trim() : ''
    if (committing) {
      return { ok: false, output: '正在创建曲面，请稍候…', close: false, executed: false }
    }
    if (raw === '') return submitEnter()
    const lower = raw.toLowerCase()
    const step = currentStep()
    // 方向步骤里 `x`/`y`/`z` 是轴名，不能同时当取消别名（`x` 只在非方向步骤取消）。
    const axisWord = step !== null && step.kind === 'direction' && AXIS_ALIASES[lower] !== undefined
    if (CANCEL_TOKENS.includes(lower) && axisWord !== true) {
      cancel()
      return { ok: true, output: `已取消${label()}（未写入文档）。`, close: false, executed: false }
    }
    if (raw === '?' || raw === '？') {
      return { ok: true, output: helpText(), close: false, executed: false }
    }
    // `实体 on` / `solid off` 的显式写法：只认第一个 token，避免误吞数值。
    const words = lower.split(/\s+/)
    const option = OPTION_TOKENS[words[0] ?? '']
    if (option !== undefined) {
      const explicit = words[1]
      if (explicit !== undefined) {
        const on = ['on', 'yes', 'true', '是', '1'].includes(explicit)
        const off = ['off', 'no', 'false', '否', '0'].includes(explicit)
        if (on || off) {
          if (values[option] === on) {
            return { ok: true, output: `${option} 已是 ${on ? '是' : '否'}。`, close: false, executed: false }
          }
          return toggleOption(option)
        }
      }
      return toggleOption(option)
    }
    if (RESELECT_TOKENS.includes(lower)) {
      if (selectionError === '') {
        return inlineError('当前选择有效；如需改选请按 Esc 取消后重新执行命令。')
      }
      return reselect()
    }
    // 输入看起来是已注册命令：静默结束本会话，交回 dock 执行（Rhino 习惯）。
    if (isCommandLike(raw, isCommandToken)) {
      cancel({ silent: true })
      return null
    }
    if (selectionError !== '') return inlineError(selectionError)
    if (step === null) {
      if (
        kind === 'loft' &&
        (lower === 'reverse' || lower === 'rev' || raw === '反转' || raw === '反转顺序')
      ) {
        return reverseLoftSections()
      }
      // 确认态：除选项/取消/帮助外都当非法输入，不能静默创建（避免误触）。
      return inlineError(
        `当前已可创建；Enter 创建 / Esc 取消，或输入选项名（${optionsText(kind, values) || '无'}）。`,
      )
    }
    return chooseStepValue(step, raw)
  }

  /**
   * 输入框逐字符回调（dock 的 input 事件）：只更新**预览**，不推进步骤。
   *
   * 用途：用户键入「3」时曲线/曲面预览立刻变成 3 m，而不是等 Enter 才更新。
   * 解析失败时回到已生效值（不能让半截输入把预览清掉）。
   */
  function inputPreview(text) {
    if (!active || committing || selectionError !== '') return false
    const step = currentStep()
    if (step === null) return false
    const raw = typeof text === 'string' ? text.trim() : ''
    if (raw === '') {
      provisionalValues = null
      requestPreview()
      return true
    }
    let provisional = null
    if (step.kind === 'number') {
      const parsed = parseSurfaceNumber(raw)
      if (!parsed.ok) return false
      if (step.id === 'distance') {
        if (!(parsed.value > 0)) return false
        provisional = { ...numericValues(), distance: parsed.value }
      } else {
        if (!(parsed.value > 0) || parsed.value > 360) return false
        provisional = { ...numericValues(), angleDegrees: parsed.value }
      }
    } else if (step.kind === 'point') {
      const parsed = parseSurfacePoint(raw)
      if (!parsed.ok) return false
      provisional = {
        ...numericValues(),
        ox: parsed.point[0],
        oy: parsed.point[1],
        oz: parsed.point[2],
      }
    } else if (step.kind === 'direction') {
      const parsed = parseSurfaceDirection(raw, getCPlane())
      if (!parsed.ok) return false
      provisional = {
        ...numericValues(),
        dx: parsed.direction[0],
        dy: parsed.direction[1],
        dz: parsed.direction[2],
      }
    } else {
      return false
    }
    provisionalValues = provisional
    requestPreview()
    return true
  }

  function helpText() {
    const step = currentStep()
    const parts = [`${label()}：Enter 接受默认值/创建，Esc 取消，Backspace 回退上一步`]
    if (step !== null) parts.push(`当前步骤：${step.label}（${step.hint}）`)
    if (kind !== 'planar') {
      parts.push(`选项：solid / 实体、closed / 闭合（值切到 options，随对象保存）`)
    }
    return parts.join('；') + '。'
  }

  /* ─────────────────────── 提交 ─────────────────────── */

  async function commit() {
    if (!active || committing) return { ok: false, message: '正在创建曲面。' }
    if (selectionError !== '') {
      inlineError(`选择不可用：${selectionError}`)
      return { ok: false, message: selectionError }
    }
    const state = getGeoState()
    // 命令非模态：选中的曲线可能在会话期间被改选/撤销，提交前按**此刻**复核。
    const review = resolveSurfaceCreateSelection(state, kind)
    if (review.ok !== true) {
      selection = null
      selectionError = review.message
      render()
      return { ok: false, message: review.message }
    }
    selection = applyLoftDirection(review.selection)
    const built = buildSurfaceCreatePayload(kind, selection, payloadValues())
    if (built.ok !== true) {
      inlineError(built.message)
      return { ok: false, message: built.message }
    }
    committing = true
    clearInlineError()
    previewPending = null
    clearPreview()
    render()
    let result
    try {
      result = await createSurface(built.payload)
    } catch (failure) {
      result = {
        ok: false,
        message: failure instanceof Error ? failure.message : String(failure),
      }
    }
    committing = false
    if (result?.ok !== true) {
      const message =
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : '创建曲面失败。'
      // 服务端拒绝也要留在会话里：用户能改参数重试，不必从头再选一遍曲线。
      inlineError(`创建失败：${message}`)
      requestPreview()
      refresh()
      say(message, 'error')
      return { ok: false, message }
    }
    const id = typeof result.id === 'string' && result.id !== '' ? result.id : null
    const output = `已创建${label()}${id === null ? '' : ` ${id}`}（一条 undo）。`
    reset()
    say(output, 'info')
    recordEvent('info', output)
    refresh()
    return { ok: true, id, output }
  }

  /* ─────────────────────── 启动 ─────────────────────── */

  function start(nextKind) {
    if (!SURFACE_PROMPT_KINDS.includes(nextKind)) {
      return { ok: false, message: `未知的曲面命令：${String(nextKind)}。` }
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
    steps = surfacePromptSteps(nextKind)
    stepIndex = 0
    values = createSurfacePromptValues(nextKind, getCPlane())
    provisionalValues = null
    error = ''
    committing = false
    previewPending = null
    previewError = ''
    lastSelectionSignature = selectionSignature(state)
    loftReversed = false
    const review = resolveSurfaceCreateSelection(state, nextKind)
    if (review.ok === true) {
      selection = applyLoftDirection(review.selection)
      selectionError = ''
    } else {
      // 预选不合法（例如开放曲线当拉伸轮廓）：会话照开，原地报错并给「重新选择」，
      // 不退回一条 toast 把用户打回起点。
      selection = null
      selectionError = review.message
    }
    listen(true)
    if (subscribeGeo !== null) {
      unsubscribeGeo = subscribeGeo((snapshot) => {
        if (!active || committing) return
        const signature = selectionSignature(snapshot)
        if (signature === lastSelectionSignature) return
        lastSelectionSignature = signature
        loftReversed = false
        const nextReview = resolveSurfaceCreateSelection(snapshot, kind)
        if (nextReview.ok === true) {
          selection = applyLoftDirection(nextReview.selection)
          selectionError = ''
          if (error !== '') error = ''
          render()
          requestPreview()
        } else {
          selection = null
          selectionError = nextReview.message
          provisionalValues = null
          render()
          clearPreview()
        }
      })
    }
    render()
    if (selectionError === '') requestPreview()
    // 命令历史留一条“命令已启动”：曲面命令从功能区点进来，命令栏没有回显，
    // 没有这一条时历史里只剩结果/取消，用户回溯不出中间问过什么。
    recordEvent(
      'echo',
      selectionError !== ''
        ? `${label()}：选择不可用（Esc 取消）`
        : `${label()}：${steps.length === 0 ? '确认创建' : `第 1/${steps.length} 步 ${steps[0].label}`}（Esc 取消）`,
    )
    refresh()
    return {
      ok: true,
      active: true,
      kind,
      // dock/命令包装据此把「命令已启动、等用户输入」写进回执并保持命令栏打开
      // （与 awaitSelection 同一套收尾：output = 提示行、close = false）。
      awaitSelection: true,
      prompt: promptText,
      ...(selectionError === '' ? {} : { message: selectionError }),
    }
  }

  /** 会话状态（验收/调试：步骤、默认值、预览是否进视口）。 */
  function state() {
    return {
      active,
      kind,
      label: kind === null ? null : label(),
      stage: active ? (selectionError === '' ? 'prompt' : 'selection-error') : 'idle',
      stepIndex,
      stepCount: steps.length,
      step: currentStep()?.id ?? null,
      stepLabel: currentStep()?.label ?? null,
      steps: steps.map((step) => ({ id: step.id, label: step.label })),
      values: {
        ...numericValues(),
        closed: values.closed === true,
        solid: values.solid === true,
      },
      selection: selection === null ? null : { summary: selectionSummary(kind, selection) },
      selectionError,
      prompt: promptText,
      error,
      busy: committing,
      preview: previewInfo,
      previewError,
      canBack: stepIndex > 0,
      chips: promptOptions().map((chip) => ({
        label: chip.label,
        value: chip.value ?? '',
        active: chip.active === true,
      })),
    }
  }

  /** 测试/验收用：等当前预览队列跑完（有界，避免注入实现不收敛时挂死）。 */
  async function flushPreview() {
    for (let guard = 0; guard < 200; guard += 1) {
      if (previewRunning !== true && previewPending === null) return
      if (previewLoopPromise !== null) {
        try {
          await previewLoopPromise
        } catch {
          // 预览失败已经写进 prompt 注记，不让测试因注入实现抛错失败。
        }
      } else {
        await Promise.resolve()
      }
    }
  }

  return {
    start,
    submitInput,
    inputPreview,
    submitEnter,
    backspace,
    cancel,
    reselect,
    isActive: () => active === true,
    getKind: () => kind,
    state,
    flushPreview,
  }
}
