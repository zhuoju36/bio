/**
 * 命令栏解析（纯逻辑）：把用户敲进命令标签的一行文本变成"要做什么"。
 *
 * 三类输入：
 *
 *  1. **命令 / 别名**：`line`、`l`、`直线`、`正交`…与 AutoCAD 的别名习惯对齐；
 *  2. **点坐标**：`100,200` 绝对、`@100,0` 相对上一个点——逐步输入时不必
 *     每次都用鼠标；
 *  3. **文字内容**：文字/引线标注在"等文字"状态下，整行都是内容（含空格）。
 *
 * 这里只做解析，不碰视口状态：`resolveCommandInput(text, context)` 的
 * `context` 由调用方给（是否在等文字、上一个点），所以能直接单测。
 */

/** AutoCAD 风格命令别名（小写；中文命令名同时接受）。 */
export const COMMAND_ALIASES = Object.freeze({
  // 绘制
  line: 'tool:line',
  l: 'tool:line',
  直线: 'tool:line',
  线段: 'tool:line',
  circle: 'tool:circle',
  c: 'tool:circle',
  圆: 'tool:circle',
  arc: 'tool:arc',
  a: 'tool:arc',
  圆弧: 'tool:arc',
  rectangle: 'tool:rectangle',
  rectang: 'tool:rectangle',
  rec: 'tool:rectangle',
  矩形: 'tool:rectangle',
  polyline: 'tool:polyline',
  pline: 'tool:polyline',
  pl: 'tool:polyline',
  多段线: 'tool:polyline',
  point: 'tool:point',
  po: 'tool:point',
  点: 'tool:point',
  // 注释
  text: 'tool:text',
  dtext: 'tool:text',
  dt: 'tool:text',
  文字: 'tool:text',
  dimlinear: 'tool:dimLinear',
  dimlin: 'tool:dimLinear',
  dli: 'tool:dimLinear',
  线性标注: 'tool:dimLinear',
  dimaligned: 'tool:dimAligned',
  dal: 'tool:dimAligned',
  对齐标注: 'tool:dimAligned',
  dimradius: 'tool:dimRadius',
  dra: 'tool:dimRadius',
  半径标注: 'tool:dimRadius',
  dimdiameter: 'tool:dimDiameter',
  ddi: 'tool:dimDiameter',
  直径标注: 'tool:dimDiameter',
  dimangular: 'tool:dimAngular',
  dan: 'tool:dimAngular',
  角度标注: 'tool:dimAngular',
  leader: 'tool:leader',
  le: 'tool:leader',
  引线: 'tool:leader',
  // 注释样式（标注 / 文字）
  dimstyle: 'cmd:dimStyleManager',
  dst: 'cmd:dimStyleManager',
  标注样式: 'cmd:dimStyleManager',
  dimstylecurrent: 'cmd:dimStyleCurrent',
  dstc: 'cmd:dimStyleCurrent',
  当前标注样式: 'cmd:dimStyleCurrent',
  textstyle: 'cmd:textStyleManager',
  st: 'cmd:textStyleManager',
  文字样式: 'cmd:textStyleManager',
  textstylecurrent: 'cmd:textStyleCurrent',
  stc: 'cmd:textStyleCurrent',
  当前文字样式: 'cmd:textStyleCurrent',
  // 修改
  select: 'tool:select',
  选择: 'tool:select',
  move: 'tool:move',
  m: 'tool:move',
  移动: 'tool:move',
  copy: 'tool:copy',
  co: 'tool:copy',
  cp: 'tool:copy',
  复制: 'tool:copy',
  mirror: 'tool:mirror',
  mi: 'tool:mirror',
  镜像: 'tool:mirror',
  rotate: 'tool:rotate',
  ro: 'tool:rotate',
  旋转: 'tool:rotate',
  scale: 'tool:scale',
  sc: 'tool:scale',
  缩放: 'tool:scale',
  break: 'tool:break',
  br: 'tool:break',
  打断: 'tool:break',
  trim: 'tool:trim',
  tr: 'tool:trim',
  修剪: 'tool:trim',
  extend: 'tool:extend',
  ex: 'tool:extend',
  延伸: 'tool:extend',
  fillet: 'tool:fillet',
  f: 'tool:fillet',
  圆角: 'tool:fillet',
  chamfer: 'tool:chamfer',
  cha: 'tool:chamfer',
  倒角: 'tool:chamfer',
  divide: 'tool:divide',
  div: 'tool:divide',
  定数等分: 'tool:divide',
  measure: 'tool:measure',
  me: 'tool:measure',
  定距等分: 'tool:measure',
  offset: 'tool:offset',
  o: 'tool:offset',
  偏移: 'tool:offset',
  erase: 'tool:erase',
  delete: 'tool:erase',
  del: 'tool:erase',
  e: 'tool:erase',
  删除: 'tool:erase',
  undo: 'cmd:undo',
  u: 'cmd:undo',
  撤销: 'cmd:undo',
  redo: 'cmd:redo',
  r: 'cmd:redo',
  重做: 'cmd:redo',
  explode: 'tool:explode',
  x: 'tool:explode',
  炸开: 'tool:explode',
  array: 'tool:array',
  ar: 'tool:array',
  阵列: 'tool:array',
  // 视图 / 状态
  fit: 'cmd:fit',
  zoom: 'cmd:fit',
  ze: 'cmd:fit',
  适应窗口: 'cmd:fit',
  grid: 'cmd:grid',
  栅格: 'cmd:grid',
  ortho: 'cmd:ortho',
  or: 'cmd:ortho',
  正交: 'cmd:ortho',
  osnap: 'cmd:osnap',
  snap: 'cmd:osnap',
  捕捉: 'cmd:osnap',
  // 文件 / 布局 / 参照 / 图层
  save: 'cmd:fileSave',
  qsave: 'cmd:fileSave',
  保存: 'cmd:fileSave',
  saveas: 'cmd:fileSaveAs',
  另存为: 'cmd:fileSaveAs',
  open: 'cmd:fileOpen',
  打开: 'cmd:fileOpen',
  xref: 'cmd:xrefManage',
  外部参照: 'cmd:xrefManage',
  layout: 'cmd:layoutManager',
  布局: 'cmd:layoutManager',
  mspace: 'cmd:spaceModel',
  model: 'cmd:spaceModel',
  模型空间: 'cmd:spaceModel',
  pspace: 'cmd:spaceLayout',
  布局空间: 'cmd:spaceLayout',
  layer: 'cmd:layerManager',
  la: 'cmd:layerManager',
  图层: 'cmd:layerManager',
  properties: 'cmd:properties',
  props: 'cmd:properties',
  pr: 'cmd:properties',
  特性: 'cmd:properties',
  clipcopy: 'cmd:clipboardCopy',
  clippaste: 'cmd:clipboardPaste',
  clipcut: 'cmd:clipboardCut',
  // 块
  blockmanager: 'cmd:blockManager',
  bmanager: 'cmd:blockManager',
  块管理器: 'cmd:blockManager',
  blockedit: 'cmd:blockEdit',
  bedit: 'cmd:blockEdit',
  编辑块: 'cmd:blockEdit',
  blocksave: 'cmd:blockEditSave',
  bsave: 'cmd:blockEditSave',
  保存块: 'cmd:blockEditSave',
  blockcancel: 'cmd:blockEditCancel',
  bcancel: 'cmd:blockEditCancel',
  取消块编辑: 'cmd:blockEditCancel',
})

/**
 * 解析坐标输入。
 *
 * 支持：
 *  - `x,y`（绝对）
 *  - `@dx,dy`（相对上一个点）
 *  - 全角逗号/顿号也接受（中文输入法下很常见）
 *
 * @param {string} text
 * @param {[number, number] | null} lastPoint 相对坐标的基准
 * @returns {[number, number] | null} 非法时 null
 */
const OPTION_ALIASES = {
  c: 'c',
  close: 'c',
  闭合: 'c',
  copy: 'c',
  复制: 'c',
  u: 'u',
  undo: 'u',
  放弃: 'u',
  d: 'd',
  diameter: 'd',
  直径: 'd',
  dimensions: 'd',
  dimension: 'd',
  尺寸: 'd',
  distance: 'd',
  距离: 'd',
  r: 'r',
  radius: 'r',
  半径: 'r',
  reference: 'r',
  参照: 'r',
  y: 'y',
  yes: 'y',
  是: 'y',
  n: 'n',
  no: 'n',
  否: 'n',
  t: 't',
  through: 't',
  通过: 't',
  p: 'p',
  polar: 'p',
  环形: 'p',
  rect: 'r',
  rectangular: 'r',
  矩形: 'r',
}

/**
 * 将命令行短字母、英文或中文选项规范化为标准键。
 *
 * @param {string} text
 * @returns {string | null}
 */
export function normalizeOptionInput(text) {
  if (typeof text !== 'string') return null
  const key = text.trim().toLowerCase()
  if (key === '') return null
  return OPTION_ALIASES[key] ?? null
}

/**
 * 解析极坐标输入：`@distance<angle` 或 `distance<angle`。
 *
 * @param {string} text
 * @param {[number, number] | null} lastPoint
 * @returns {[number, number] | null}
 */
export function parsePolarInput(text, lastPoint = null) {
  if (typeof text !== 'string') return null
  let value = text.trim().replace(/＜/g, '<')
  if (!value.includes('<')) return null
  let relative = false
  if (value.startsWith('@')) {
    relative = true
    value = value.slice(1).trim()
  }
  const parts = value.split('<')
  if (parts.length !== 2) return null
  const distStr = parts[0].trim()
  const degStr = parts[1].trim()
  if (distStr === '' || degStr === '') return null
  const dist = Number(distStr)
  const deg = Number(degStr)
  if (!Number.isFinite(dist) || !Number.isFinite(deg)) return null
  const origin = relative
    ? (Array.isArray(lastPoint) && lastPoint.length >= 2 ? lastPoint : null)
    : (Array.isArray(lastPoint) && lastPoint.length >= 2 ? lastPoint : [0, 0])
  if (origin === null) return null
  const rad = (deg * Math.PI) / 180
  return [
    origin[0] + dist * Math.cos(rad),
    origin[1] + dist * Math.sin(rad),
  ]
}

/**
 * 直接距离输入：从基点沿当前光标方向（可选正交锁）推进指定距离。
 *
 * @param {[number, number] | null} origin
 * @param {[number, number] | null} cursor
 * @param {number} distance
 * @param {boolean} [orthoEnabled=false]
 * @returns {[number, number] | null}
 */
export function pointFromDistanceDirection(origin, cursor, distance, orthoEnabled = false) {
  if (!Array.isArray(origin) || origin.length < 2) return null
  if (!Number.isFinite(distance) || distance <= 0) return null
  const [ox, oy] = origin
  let dx = Array.isArray(cursor) && cursor.length >= 2 ? cursor[0] - ox : 1
  let dy = Array.isArray(cursor) && cursor.length >= 2 ? cursor[1] - oy : 0
  if (orthoEnabled) {
    if (Math.abs(dx) >= Math.abs(dy)) {
      dx = dx >= 0 ? 1 : -1
      dy = 0
    } else {
      dx = 0
      dy = dy >= 0 ? 1 : -1
    }
  }
  const len = Math.hypot(dx, dy)
  if (len <= 1e-9) return [ox + distance, oy]
  return [ox + (distance * dx) / len, oy + (distance * dy) / len]
}

export function parsePointInput(text, lastPoint = null) {
  if (typeof text !== 'string') return null
  const polar = parsePolarInput(text, lastPoint)
  if (polar !== null) return polar
  let value = text.trim().replace(/[，、]/g, ',')
  let relative = false
  if (value.startsWith('@')) {
    relative = true
    value = value.slice(1).trim()
  }
  const parts = value.split(',').map((part) => part.trim())
  if (parts.length !== 2) return null
  if (parts[0] === '' || parts[1] === '') return null
  const x = Number(parts[0])
  const y = Number(parts[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  if (!relative) return [x, y]
  if (!Array.isArray(lastPoint) || lastPoint.length < 2) return null
  return [lastPoint[0] + x, lastPoint[1] + y]
}

/**
 * 一行输入要做什么。
 *
 * @param {string} text
 * @param {object} context
 * @param {boolean} [context.awaitingText] 文字/引线在等内容
 * @param {[number, number] | null} [context.lastPoint] 上一个已放置点（相对坐标基准）
 * @param {boolean} [context.sessionActive] 是否在点序会话中
 * @param {string[]} [context.toolOptions] 当前步骤允许的子选项标准键
 * @param {boolean} [context.acceptsNumber] 当前步骤是否接收纯数字标量（半径/角度/倍率/距离）
 * @returns {{kind:'empty'}|{kind:'text',text:string}|{kind:'point',point:[number,number]}
 *   |{kind:'option',option:string}|{kind:'number',value:number}
 *   |{kind:'command',commandId:string}|{kind:'unknown',text:string}}
 */
export function resolveCommandInput(text, context = {}) {
  const raw = typeof text === 'string' ? text : ''
  const trimmed = raw.trim()
  if (trimmed === '') return { kind: 'empty' }
  if (context.awaitingText === true) return { kind: 'text', text: raw }
  const point = parsePointInput(trimmed, context.lastPoint ?? null)
  if (point !== null) return { kind: 'point', point }
  if (context.sessionActive === true) {
    if (Array.isArray(context.toolOptions) && context.toolOptions.length > 0) {
      const option = normalizeOptionInput(trimmed)
      if (option !== null && context.toolOptions.includes(option)) {
        return { kind: 'option', option }
      }
    }
    const num = Number(trimmed)
    if (Number.isFinite(num) && (context.acceptsNumber === true || Array.isArray(context.lastPoint))) {
      return { kind: 'number', value: num }
    }
  }
  const key = trimmed.toLowerCase()
  const commandId = COMMAND_ALIASES[key] ?? COMMAND_ALIASES[trimmed]
  if (commandId !== undefined) return { kind: 'command', commandId }
  // 也接受注册表里的原 id（`tool:line` / `cmd:delete`），便于脚本/验收直接驱动。
  if (/^(tool|cmd|snap):[A-Za-z][A-Za-z0-9]*$/.test(trimmed)) {
    return { kind: 'command', commandId: trimmed }
  }
  return { kind: 'unknown', text: trimmed }
}
