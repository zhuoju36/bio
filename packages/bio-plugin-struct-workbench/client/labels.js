/**
 * 构件 / 截面 / 材料的**表格与树共用的短标签**。
 *
 * 为什么单独一个文件：模型树和底栏构件表都要在同一根构件上显示"是什么、
 * 什么截面、什么材料"，两处各写一份必然漂移（一处显示 `300×600`、另一处
 * `KL-1 300×600`，用户会以为看到的是两根不同的构件）。
 *
 * 这里只做**取名**，不做单位换算——尺寸仍是 `millimetreText` 的输出，
 * 换算只在 `units.js` 里做。畸形输入返回可读的"未指定/不在文档中"，
 * 不抛异常、不显示 `#NaN`。
 */

import { millimetreText } from './units.js'

/** 构件种类显示名。未知种类原样显示，不猜。 */
export const MEMBER_KIND_LABELS = {
  beam: '梁',
  column: '柱',
  brace: '支撑',
  wall: '墙',
  slab: '板',
  foundation: '基础',
  truss: '桁架杆',
}

/** 荷载样式的种类（`LoadCaseKind`）。 */
export const LOAD_CASE_KIND_LABELS = {
  dead: '恒载',
  live: '活载',
  wind: '风载',
  snow: '雪载',
  seismic: '地震',
  temperature: '温度',
  prestress: '预应力',
  moving: '移动荷载',
}

/** 荷载组合的种类（`LoadCombinationKind`）。 */
export const LOAD_COMBINATION_KIND_LABELS = {
  fundamental: '基本组合',
  characteristic: '标准组合',
  'quasi-permanent': '准永久组合',
  accidental: '偶然组合',
}

/** 荷载方向（`LoadDirection`）。 */
export const LOAD_DIRECTION_LABELS = {
  'local-x': '局部 X',
  'local-y': '局部 Y',
  'local-z': '局部 Z',
  'global-X': '整体 X',
  'global-Y': '整体 Y',
  'global-Z': '整体 Z',
}

export function labelFor(map, kind) {
  return map[kind] ?? (typeof kind === 'string' ? kind : '未知')
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function isShellKind(kind) {
  return kind === 'slab' || kind === 'wall'
}

/** 按 id 找实体；id 非有限或找不到返回 `undefined`。 */
export function findById(list, id) {
  const wanted = finiteNumber(id)
  if (wanted === undefined) return undefined
  return asArray(list).find((item) => finiteNumber(item?.id) === wanted)
}

/** 一条可显示名称；空串/非字符串返回 `undefined`（调用方决定回退文案）。 */
export function textOf(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 构件的单行名称：`梁 #2 · B1`（种类 + 文档编号 + 可选名称）。 */
export function memberLabel(member) {
  const id = finiteNumber(member?.id)
  const kind = labelFor(MEMBER_KIND_LABELS, member?.kind)
  const name = textOf(member?.name)
  const head = id === undefined ? `${kind} #?` : `${kind} #${id}`
  return name === undefined ? head : `${head} · ${name}`
}

/** 表格/树里的截面短标签：矩形给 `300×600`，其余用名称。 */
export function sectionLabel(document, member) {
  const sectionId = finiteNumber(member?.sectionId)
  if (sectionId === undefined) return '未指定'
  const section = findById(document?.sections, sectionId)
  if (section === undefined) return `#${String(sectionId)}（不在文档中）`
  const params = section?.params ?? {}
  if (section?.shape === 'rect') {
    const b = finiteNumber(params['b'])
    const height = finiteNumber(params['h'])
    if (b !== undefined && height !== undefined) {
      return `${millimetreText(b)}×${millimetreText(height)}`
    }
  }
  return textOf(section?.name) ?? `#${String(section?.id ?? sectionId)}`
}

/** 材料短标签：名称，缺定义时写明"不在文档中"。 */
export function materialLabel(document, member) {
  const materialId = finiteNumber(member?.materialId)
  if (materialId === undefined) return '未指定'
  const material = findById(document?.materials, materialId)
  if (material === undefined) return `#${String(materialId)}（不在文档中）`
  return textOf(material?.name) ?? `#${String(material?.id ?? materialId)}`
}
