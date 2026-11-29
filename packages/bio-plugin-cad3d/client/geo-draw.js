/**
 * 交互式绘制 Line/Polyline（P236）：**纯逻辑 + 命令会话**。
 *
 * 与旧点选命令（`cad3d.geo.line` / `cad3d.geo.polyline`）的区别：
 *  - 旧命令要求先建两个/多个点对象，再点选那些点；
 *  - 本命令直接在视口点击或输入坐标取点，创建的是 v4 曲线的**坐标直写**
 *    形态（`{kind:'line', start:[x,y,z], end:[x,y,z]}` /
 *    `{kind:'polyline', points:[[x,y,z],…], closed}`），不产生点对象。
 *
 * 分工：
 *  - 文本/数值层是纯函数（坐标解析、payload 组装、提示文案、轴锁），可以在
 *    Node 里单测；
 *  - 会话层只依赖几何会话、视口与 dock 的**注入接口**（不 import three/DOM），
 *    视口负责橡皮筋与捕捉，dock 负责提示/选项，本文件负责状态机；
 *  - 写入只在命令结束时走一次 `geoSession.create`——服务端一条 create 就是
 *    一条 undo；Esc/取消/取点失败都**零写入**。
 *
 * 坐标口径（与 Rhino/AutoCAD 一致）：
 *  - `x,y,z` 是**当前工作平面**坐标（u,v,w），默认 World XY 下就是世界坐标；
 *  - `@dx,dy` / `@dx,dy,dz` 相对上一点，方向沿当前工作平面的 X/Y/法向；
 *  - 视口点击用光标射线与工作平面求交（捕捉命中时优先用捕捉点），因此切到
 *    Front/Right 时点出来的线落在竖起来的平面上。
 */

import { distance } from './geo-model.js'
import { normalizeCPlane } from './geo-cplane.js'

/** 两个取点之间的最小距离（m）：重合点会让 line/closed polyline 退化。 */
export const DRAW_MIN_POINT_DISTANCE = 1e-6

/** 支持的命令模式。 */
export const DRAW_MODES = Object.freeze(['line', 'polyline'])

function isPoint3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

function copyPoint(point) {
  return [point[0], point[1], point[2]]
}

function clean(value) {
  return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value
}

function modeLabel(mode) {
  return mode === 'polyline' ? '多段线' : '直线'
}

/** 焦点在输入框/对话框里时，键盘属于文本编辑，绘制快捷键不抢。 */
function isEditableTarget(target) {
  if (target === null || target === undefined || typeof target !== 'object') return false
  const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  return target.isContentEditable === true
}

/**
 * 坐标文本 → 世界点。
 *
 * 接受 2–3 个用逗号/空白分隔的有限数；`@` 前缀表示相对上一点。解析失败返回
 * `{ok:false,message}`（**不抛异常**）——命令行会原样显示这句可操作提示。
 *
 * @param {unknown} text
 * @param {{lastPoint?:unknown, cplane?:unknown}} [options]
 * @returns {{ok:true, point:[number,number,number], relative:boolean, values:number[]}
 *   | {ok:false, message:string}}
 */
export function parseDrawPoint(text, options = {}) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') {
    return { ok: false, message: '请输入坐标：x,y,z 或相对坐标 @dx,dy。' }
  }
  const relative = raw.startsWith('@')
  const body = (relative ? raw.slice(1) : raw).trim()
  if (body === '') {
    return { ok: false, message: '「@」后面要跟 dx,dy（相对上一点的增量）。' }
  }
  const tokens = body.split(/[\s,]+/).filter((token) => token !== '')
  if (tokens.length < 2 || tokens.length > 3) {
    return {
      ok: false,
      message: `坐标需要 2–3 个数（当前 ${tokens.length} 个）；写法：x,y,z 或 @dx,dy。`,
    }
  }
  const values = []
  for (const token of tokens) {
    const value = Number(token)
    if (!Number.isFinite(value)) {
      return { ok: false, message: `「${token}」不是有效数字；坐标只接受有限数值。` }
    }
    values.push(clean(value))
  }
  const plane = normalizeCPlane(options.cplane)
  const u = values[0]
  const v = values[1]
  const w = values[2] ?? 0
  if (relative) {
    if (!isPoint3(options.lastPoint)) {
      return {
        ok: false,
        message: '当前没有上一点，不能用 @ 相对坐标；请先输入绝对坐标 x,y,z。',
      }
    }
    const point = [
      clean(options.lastPoint[0] + plane.xAxis[0] * u + plane.yAxis[0] * v + plane.normal[0] * w),
      clean(options.lastPoint[1] + plane.xAxis[1] * u + plane.yAxis[1] * v + plane.normal[1] * w),
      clean(options.lastPoint[2] + plane.xAxis[2] * u + plane.yAxis[2] * v + plane.normal[2] * w),
    ]
    return { ok: true, point, relative: true, values }
  }
  const point = [
    clean(plane.origin[0] + plane.xAxis[0] * u + plane.yAxis[0] * v + plane.normal[0] * w),
    clean(plane.origin[1] + plane.xAxis[1] * u + plane.yAxis[1] * v + plane.normal[1] * w),
    clean(plane.origin[2] + plane.xAxis[2] * u + plane.yAxis[2] * v + plane.normal[2] * w),
  ]
  return { ok: true, point, relative: false, values }
}

/**
 * 状态 → 创建请求体。commit 前最后一道校验：点数/闭合/退化都拦在客户端，
 * 避免把一条必然 422 的请求发出去。
 *
 * @param {unknown} mode
 * @param {unknown} points
 * @param {unknown} closed
 * @returns {{ok:true, payload:object} | {ok:false, message:string}}
 */
export function buildDrawPayload(mode, points, closed = false) {
  const list = Array.isArray(points) ? points : []
  if (mode === 'line') {
    if (list.length !== 2 || !list.every(isPoint3)) {
      return { ok: false, message: `直线需要起点和终点（当前 ${list.length} 个点）。` }
    }
    if (distance(list[0], list[1]) <= DRAW_MIN_POINT_DISTANCE) {
      return { ok: false, message: '直线起点与终点重合，请换一个位置。' }
    }
    return {
      ok: true,
      payload: { kind: 'line', start: copyPoint(list[0]), end: copyPoint(list[1]) },
    }
  }
  if (mode === 'polyline') {
    if (list.length < 2 || !list.every(isPoint3)) {
      return { ok: false, message: `多段线至少需要 2 个点（当前 ${list.length} 个）。` }
    }
    for (let index = 1; index < list.length; index += 1) {
      if (distance(list[index - 1], list[index]) <= DRAW_MIN_POINT_DISTANCE) {
        return { ok: false, message: '相邻两个点重合，请删除重复点后再结束。' }
      }
    }
    const closing = closed === true
    if (closing && list.length < 3) {
      return { ok: false, message: '闭合多段线至少需要 3 个点。' }
    }
    return {
      ok: true,
      payload: {
        kind: 'polyline',
        points: list.map(copyPoint),
        closed: closing,
      },
    }
  }
  return { ok: false, message: `未知绘制模式「${String(mode)}」。` }
}

/**
 * 当前步骤提示（dock 提示行）。错误提示由会话层另外拼，不在这里混入。
 *
 * @param {unknown} mode
 * @param {unknown} points
 */
export function drawPromptText(mode, points) {
  const count = Array.isArray(points) ? points.length : 0
  if (mode === 'line') {
    return count === 0
      ? '直线：指定起点（点击视口或输入 x,y,z / @dx,dy；Esc 取消）'
      : '直线：指定终点（点击视口或输入坐标；Esc 取消）'
  }
  if (mode === 'polyline') {
    if (count === 0) {
      return '多段线：指定起点（点击视口或输入 x,y,z / @dx,dy；Esc 取消）'
    }
    return (
      `多段线：已取 ${count} 点，指定下一点` +
      '（Enter 结束 / Backspace 撤上一点 / C 闭合 / Esc 取消）'
    )
  }
  return ''
}

/**
 * 轴锁：Shift 时把光标点约束到相对上一点**位移最大**的世界轴。
 *
 * 与 Gumball 的 `lockControlPointAxis` 同一口径（屏幕轴向锁的简单近似）：
 * 轴锁只是“这次取点”的约束，不改上一点，也不进文档。
 *
 * @param {unknown} point
 * @param {unknown} lastPoint
 * @returns {[number,number,number]}
 */
export function lockDrawAxis(point, lastPoint) {
  const target = isPoint3(point) ? point : lastPoint
  if (!isPoint3(target) || !isPoint3(lastPoint)) return isPoint3(point) ? copyPoint(point) : [0, 0, 0]
  const delta = [
    target[0] - lastPoint[0],
    target[1] - lastPoint[1],
    target[2] - lastPoint[2],
  ]
  let axis = 0
  for (let index = 1; index < 3; index += 1) {
    if (Math.abs(delta[index]) > Math.abs(delta[axis])) axis = index
  }
  const locked = copyPoint(lastPoint)
  locked[axis] = target[axis]
  return locked
}

/** 坐标 → 一行紧凑显示（提示/结果/测试共用）。 */
export function formatDrawPoint(point) {
  if (!isPoint3(point)) return '—'
  return `(${point.map((value) => value.toFixed(3)).join(', ')}) m`
}

/**
 * 创建绘制会话。
 *
 * @param {object} options
 * @param {object} options.session `createGeoSession` 返回值（create/select/getState）
 * @param {() => object|null} [options.getViewport] 当前视口覆盖层（setDrawActive/
 *   setDrawPreview/setHint/setPicking）
 * @param {(prompt:object|null) => void} [options.setPrompt] dock 提示/选项
 * @param {() => void} [options.clearPrompt] 清除 dock 提示
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {() => object} [options.getCPlane] 当前工作平面
 */
export function createGeoDrawController(options = {}) {
  const session = options.session
  const viewportGetter = typeof options.getViewport === 'function' ? options.getViewport : () => null
  const setDockPrompt = typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt = typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const refresh = typeof options.refreshRibbon === 'function' ? options.refreshRibbon : () => {}
  const getCPlane = typeof options.getCPlane === 'function' ? options.getCPlane : () => null

  let mode = null
  /** 已确认的取点（世界坐标，坐标直写；不建点对象）。 */
  let points = []
  let closed = false
  /** 最近一次光标位置（橡皮筋终点）；没有移动过时为 null。 */
  let cursor = null
  let committing = false
  let lastError = ''
  let promptText = ''

  const viewport = () => {
    try {
      return viewportGetter()
    } catch {
      return null
    }
  }

  const lastPoint = () => (points.length > 0 ? points[points.length - 1] : null)

  const isActive = () => mode !== null

  /**
   * 绘制中的全局键盘（Esc/Enter/Backspace）。
   *
   * 用户在视口里点完点后焦点常常落在 canvas/body 上，这时只靠 dock 输入框的
   * keydown 收不到 Enter/Backspace/Esc；拾取控制器也是用全局监听解决同一个
   * 问题。输入框聚焦时这里跳过，避免和 dock 的处理重复触发。
   */
  function onGlobalKeyDown(event) {
    if (!isActive() || event?.defaultPrevented === true) return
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

  function listenGlobalKeys(on) {
    try {
      if (on === true) globalThis.addEventListener?.('keydown', onGlobalKeyDown)
      else globalThis.removeEventListener?.('keydown', onGlobalKeyDown)
    } catch {
      // Node 测试/无 window 环境：没有全局键盘也照样能通过 dock 输入。
    }
  }

  function setPicking(on) {
    try {
      viewport()?.setPicking?.(on === true)
    } catch {
      // 视口未挂载（脚本/测试）时不阻塞状态机。
    }
  }

  function setHint(text) {
    try {
      viewport()?.setHint?.(typeof text === 'string' ? text : '')
    } catch {
      // 同上：提示只是反馈，不参与状态。
    }
  }

  /** 橡皮筋：已取点 + 光标点；没有光标时至少画已取点（单点显示标记）。 */
  function previewPoints() {
    if (points.length === 0) return cursor === null ? [] : [copyPoint(cursor)]
    if (cursor === null) return points.map(copyPoint)
    const list = points.map(copyPoint)
    list.push(copyPoint(cursor))
    return list
  }

  function updatePreview() {
    const list = previewPoints()
    try {
      viewport()?.setDrawPreview?.(
        list.length === 0
          ? null
          : { mode, points: list, closed: false, cursor: cursor === null ? null : copyPoint(cursor) },
      )
    } catch {
      // 预览失败不影响取点/提交。
    }
  }

  function clearPreview() {
    try {
      viewport()?.setDrawPreview?.(null)
    } catch {
      // 同 updatePreview。
    }
  }

  function promptOptions() {
    const rows = []
    if (mode === 'polyline' && points.length >= 2) {
      rows.push({
        label: '结束 Enter',
        value: '',
        title: '结束多段线并创建（一条 undo）',
        run: () => finishPolyline(),
      })
      rows.push({
        label: '闭合 C',
        value: 'close',
        title: '首尾闭合后创建（至少 3 点）',
        run: () => closePolyline(),
      })
    }
    if (points.length > 0) {
      rows.push({
        label: '撤上一点 ⌫',
        value: '',
        title: '撤销最近取点（Backspace）',
        run: () => backspace(),
      })
    }
    rows.push({ label: '取消 Esc', value: '', title: '取消本次绘制（不写文档）', run: () => cancel() })
    return rows
  }

  function renderPrompt(errorText = '') {
    promptText = errorText === '' ? drawPromptText(mode, points) : errorText
    try {
      setDockPrompt({
        text: promptText,
        options: promptOptions(),
      })
    } catch {
      // dock 未挂载（纯 Node 测试）时不阻塞。
    }
  }

  function showError(message) {
    lastError = typeof message === 'string' ? message : String(message)
    setHint(lastError)
    renderPrompt(lastError)
    return lastError
  }

  /** 结束会话（成功/取消共用）：清预览、关拾取、清 dock 提示。 */
  function reset() {
    mode = null
    points = []
    closed = false
    cursor = null
    committing = false
    lastError = ''
    promptText = ''
    setHint('')
    clearPreview()
    setPicking(false)
    listenGlobalKeys(false)
    try {
      clearDockPrompt()
    } catch {
      // dock 未挂载。
    }
  }

  function start(nextMode) {
    if (!DRAW_MODES.includes(nextMode)) {
      return { ok: false, message: `未知绘制命令「${String(nextMode)}」。` }
    }
    const state = session?.getState?.() ?? {}
    if (state.busy === true) {
      return { ok: false, message: '正在执行其它几何操作，请稍候。' }
    }
    if (state.loaded !== true) {
      return { ok: false, message: '几何文档尚未加载。' }
    }
    if (isActive()) reset()
    mode = nextMode
    points = []
    closed = false
    cursor = null
    committing = false
    lastError = ''
    setPicking(true)
    listenGlobalKeys(true)
    try {
      viewport()?.setDrawActive?.(true)
    } catch {
      // 视口未挂载。
    }
    renderPrompt()
    updatePreview()
    refresh()
    return { ok: true, mode, prompt: promptText }
  }

  /**
   * 视口光标移动：更新橡皮筋、轴锁与视口提示。
   *
   * @param {{point?:unknown, snap?:object, shiftKey?:boolean}} move
   */
  function handleMove(move) {
    if (!isActive() || committing) return { ok: false, active: false }
    const incoming = isPoint3(move?.point) ? copyPoint(move.point) : null
    const reference = lastPoint()
    cursor =
      incoming !== null && move?.shiftKey === true && reference !== null
        ? lockDrawAxis(incoming, reference)
        : incoming
    updatePreview()
    if (cursor !== null && reference !== null) {
      const length = distance(reference, cursor)
      const snapLabel = typeof move?.snap?.label === 'string' ? `［捕捉：${move.snap.label}］` : ''
      setHint(
        `${modeLabel(mode)}：${formatDrawPoint(reference)} → ${formatDrawPoint(cursor)}` +
          `（长 ${length.toFixed(3)} m${move?.shiftKey === true ? '，轴锁' : ''}）${snapLabel}`,
      )
    } else if (cursor !== null) {
      setHint(`${modeLabel(mode)}：${formatDrawPoint(cursor)}`)
    }
    return { ok: true, cursor: cursor === null ? null : copyPoint(cursor) }
  }

  function addPoint(point, meta = {}) {
    if (!isPoint3(point)) {
      say('没有取到有效点：请点击视口空白处或输入坐标。', 'warn')
      showError('没有取到有效点：请点击视口空白处或输入坐标。')
      return { ok: false, message: '没有取到有效点。' }
    }
    const reference = lastPoint()
    const candidate =
      meta.shiftKey === true && reference !== null ? lockDrawAxis(point, reference) : copyPoint(point)
    if (reference !== null && distance(reference, candidate) <= DRAW_MIN_POINT_DISTANCE) {
      const message = '与上一点重合，请换一个位置。'
      say(message, 'warn')
      showError(message)
      return { ok: false, message }
    }
    points.push(candidate)
    cursor = copyPoint(candidate)
    closed = false
    lastError = ''
    updatePreview()
    if (mode === 'line' && points.length === 2) {
      void commit('直线')
      return { ok: true, count: 2, committing: true }
    }
    renderPrompt()
    setHint(
      `${modeLabel(mode)}：已取 ${points.length} 点，${formatDrawPoint(candidate)}` +
        (mode === 'polyline' ? '（Enter 结束 / Backspace 撤上一点 / C 闭合）' : ''),
    )
    return { ok: true, count: points.length }
  }

  /** 视口点击取点（index.js 把覆盖层的 onDrawPick 接到这里）。 */
  function handlePick(point, meta = {}) {
    if (!isActive()) return { ok: false, active: false }
    if (committing) return { ok: false, busy: true }
    return addPoint(point, meta)
  }

  /**
   * 命令行输入（dock 的 beforeSubmit/调试钩子）。
   *
   * 返回 `null` 表示“当前没有绘制会话，交回普通命令解析”；否则返回
   * `{ok, output, close:false, executed:false}`——取点/结束/选项都**不**记入
   * “重复上一命令”，空 Enter 也不会重复上一条命令。
   */
  function submitInput(text) {
    if (!isActive()) return null
    if (committing) {
      return { ok: false, output: '正在写入曲线，请稍候…', close: false, executed: false }
    }
    const raw = typeof text === 'string' ? text.trim() : ''
    if (raw === '') return submitEnter()
    const lower = raw.toLowerCase()
    if (lower === 'c' || lower === 'close' || raw === '闭合') return submitClose()
    if (lower === 'e' || lower === 'end' || raw === '结束') return submitEnter()
    if (lower === 'x' || lower === 'esc' || lower === 'cancel' || raw === '取消') {
      cancel()
      return { ok: true, output: '已取消绘制（未写入文档）。', close: false, executed: false }
    }
    const parsed = parseDrawPoint(raw, { lastPoint: lastPoint(), cplane: getCPlane() })
    if (parsed.ok !== true) {
      showError(parsed.message)
      return { ok: false, output: parsed.message, close: false, executed: false }
    }
    const added = addPoint(parsed.point, {})
    if (added.ok !== true) {
      return { ok: false, output: added.message, close: false, executed: false }
    }
    if (mode === 'line' && points.length === 2) {
      return {
        ok: true,
        output: `已取终点 ${formatDrawPoint(points[1])}，正在创建直线…`,
        close: false,
        executed: false,
      }
    }
    const point = points[points.length - 1]
    return {
      ok: true,
      output:
        `已取点 ${points.length}：${formatDrawPoint(point)}（${parsed.relative ? '相对' : '绝对'}坐标）` +
        (mode === 'polyline'
          ? '；继续输入坐标，或 Enter 结束 / C 闭合 / Backspace 撤上一点。'
          : '；请继续输入终点坐标。'),
      close: false,
      executed: false,
    }
  }

  function submitEnter() {
    if (mode === 'polyline') {
      if (points.length < 2) {
        const message = `多段线至少需要 2 个点（当前 ${points.length} 个）。`
        say(message, 'warn')
        showError(message)
        return { ok: false, output: message, close: false, executed: false }
      }
      const started = finishPolyline()
      return {
        ok: true,
        output: started.output ?? '正在创建多段线…',
        close: false,
        executed: false,
      }
    }
    const message = '直线需要起点和终点：请继续取点，或按 Esc 取消。'
    showError(message)
    return { ok: false, output: message, close: false, executed: false }
  }

  function submitClose() {
    if (mode !== 'polyline') {
      const message = '只有多段线支持闭合（C）；直线请指定终点。'
      showError(message)
      return { ok: false, output: message, close: false, executed: false }
    }
    if (points.length < 3) {
      const message = `闭合多段线至少需要 3 个点（当前 ${points.length} 个）。`
      say(message, 'warn')
      showError(message)
      return { ok: false, output: message, close: false, executed: false }
    }
    const started = closePolyline()
    return {
      ok: true,
      output: started.output ?? '正在创建闭合多段线…',
      close: false,
      executed: false,
    }
  }

  function finishPolyline() {
    if (mode !== 'polyline') return { ok: false, message: '当前不在多段线绘制模式。' }
    const built = buildDrawPayload(mode, points, false)
    if (built.ok !== true) {
      say(built.message, 'warn')
      showError(built.message)
      return { ok: false, message: built.message, output: built.message }
    }
    return commit('多段线')
  }

  function closePolyline() {
    if (mode !== 'polyline') return { ok: false, message: '当前不在多段线绘制模式。' }
    const built = buildDrawPayload(mode, points, true)
    if (built.ok !== true) {
      say(built.message, 'warn')
      showError(built.message)
      return { ok: false, message: built.message, output: built.message }
    }
    closed = true
    renderPrompt()
    return commit('闭合多段线')
  }

  /** 一次 create = 一条 undo；成功后清会话并保留服务端选中新曲线。 */
  async function commit(label) {
    if (committing) return { ok: false, busy: true }
    const built = buildDrawPayload(mode, points, closed)
    if (built.ok !== true) {
      say(built.message, 'warn')
      showError(built.message)
      return { ok: false, message: built.message }
    }
    committing = true
    renderPrompt()
    let result
    try {
      result = await session.create(built.payload)
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    committing = false
    if (result?.ok !== true) {
      const message =
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : '创建曲线失败。'
      say(message, 'error')
      showError(`创建失败：${message}`)
      refresh()
      return { ok: false, message }
    }
    const id = typeof result.id === 'string' && result.id !== '' ? result.id : null
    if (id !== null) {
      try {
        session.select(id)
      } catch {
        // create 已经选中服务端返回的新 id；重复选中失败不改变成功事实。
      }
    }
    const output = `已创建${label}${id === null ? '' : ` ${id}`}（${points.length} 点，坐标直写；一条 undo）。`
    reset()
    say(output, 'info')
    refresh()
    return { ok: true, id, output }
  }

  /**
   * Backspace：撤掉最近取点。返回 true 表示事件已被消费（dock 据此拦默认删除）。
   */
  function backspace() {
    if (!isActive() || committing) return false
    if (points.length === 0) {
      showError(`${modeLabel(mode)}还没有取点，没有可撤的点。`)
      return true
    }
    points.pop()
    closed = false
    cursor = lastPoint()
    lastError = ''
    updatePreview()
    renderPrompt()
    setHint(
      points.length === 0
        ? `${modeLabel(mode)}：已撤到起点之前，请重新指定起点。`
        : `${modeLabel(mode)}：已撤销最后一个点（剩余 ${points.length} 点）。`,
    )
    return true
  }

  /**
   * 取消：零写入。`silent:true` 时由调用方（dock）负责提示，避免 toast + 历史
   * 两条同义反馈。
   */
  function cancel(cancelOptions = {}) {
    if (!isActive()) return false
    const hadPoints = points.length
    const label = modeLabel(mode)
    reset()
    refresh()
    if (cancelOptions?.silent !== true) {
      say(`已取消${label}绘制（${hadPoints} 个取点，未写入文档）。`, 'info')
    }
    return true
  }

  /** 视口重挂/重绘后重新挂上预览与拾取状态。 */
  function refreshPreview() {
    if (!isActive()) return false
    setPicking(true)
    try {
      viewport()?.setDrawActive?.(true)
    } catch {
      // 视口未挂载。
    }
    updatePreview()
    renderPrompt()
    return true
  }

  function state() {
    return {
      active: isActive(),
      mode,
      points: points.map(copyPoint),
      closed,
      cursor: cursor === null ? null : copyPoint(cursor),
      preview: previewPoints(),
      committing,
      prompt: promptText,
      error: lastError,
    }
  }

  function dispose() {
    reset()
  }

  return {
    start,
    handleMove,
    handlePick,
    submitInput,
    backspace,
    cancel,
    finishPolyline,
    closePolyline,
    refreshPreview,
    isActive,
    getMode: () => mode,
    getPicked: () => points.map(copyPoint),
    getLastPoint: () => (lastPoint() === null ? null : copyPoint(lastPoint())),
    state,
    dispose,
  }
}
