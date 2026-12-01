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
  erase: 'cmd:delete',
  delete: 'cmd:delete',
  del: 'cmd:delete',
  e: 'cmd:delete',
  删除: 'cmd:delete',
  undo: 'cmd:undo',
  u: 'cmd:undo',
  撤销: 'cmd:undo',
  redo: 'cmd:redo',
  r: 'cmd:redo',
  重做: 'cmd:redo',
  explode: 'cmd:explode',
  x: 'cmd:explode',
  炸开: 'cmd:explode',
  array: 'cmd:array',
  ar: 'cmd:array',
  阵列: 'cmd:array',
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
export function parsePointInput(text, lastPoint = null) {
  if (typeof text !== 'string') return null
  let value = text.trim().replace(/[，、]/g, ',')
  let relative = false
  if (value.startsWith('@')) {
    relative = true
    value = value.slice(1).trim()
  }
  const parts = value.split(',').map((part) => part.trim())
  if (parts.length !== 2) return null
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
 * @returns {{kind:'empty'}|{kind:'text',text:string}|{kind:'point',point:[number,number]}
 *   |{kind:'command',commandId:string}|{kind:'unknown',text:string}}
 */
export function resolveCommandInput(text, context = {}) {
  const raw = typeof text === 'string' ? text : ''
  const trimmed = raw.trim()
  if (trimmed === '') return { kind: 'empty' }
  if (context.awaitingText === true) return { kind: 'text', text: raw }
  const point = parsePointInput(trimmed, context.lastPoint ?? null)
  if (point !== null) return { kind: 'point', point }
  const key = trimmed.toLowerCase()
  const commandId = COMMAND_ALIASES[key] ?? COMMAND_ALIASES[trimmed]
  if (commandId !== undefined) return { kind: 'command', commandId }
  // 也接受注册表里的原 id（`tool:line` / `cmd:delete`），便于脚本/验收直接驱动。
  if (/^(tool|cmd|snap):[A-Za-z][A-Za-z0-9]*$/.test(trimmed)) {
    return { kind: 'command', commandId: trimmed }
  }
  return { kind: 'unknown', text: trimmed }
}

/** 命令名补全候选（Tab 用；按名字前缀匹配别名，返回别名而不是命令 id）。 */
export function completionCandidates(prefix, limit = 8) {
  const key = typeof prefix === 'string' ? prefix.trim().toLowerCase() : ''
  if (key === '') return []
  const found = []
  for (const alias of Object.keys(COMMAND_ALIASES)) {
    if (!alias.startsWith(key)) continue
    found.push(alias)
    if (found.length >= limit) break
  }
  return found
}

/** 命令栏历史消息的环形缓冲（最近 `limit` 条，纯逻辑可单测）。 */
export function createCommandHistory(limit = 100) {
  let entries = []
  const size = Number.isInteger(limit) && limit > 0 ? limit : 100
  return {
    push(kind, text) {
      const value = typeof text === 'string' ? text : ''
      if (value.trim() === '') return [...entries]
      entries.push({ kind, text: value })
      if (entries.length > size) entries = entries.slice(entries.length - size)
      return [...entries]
    },
    entries: () => [...entries],
    clear() {
      entries = []
    },
    get size() {
      return entries.length
    },
  }
}
