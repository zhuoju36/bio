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

import { t } from './i18n.js'

import { millimetreText } from './units.js'

/**
 * 构件种类显示名：按**几何维度**（框架 / 面 / 体块，ADR-0028）。
 *
 * 梁 / 柱 / 支撑 / 墙 / 板是特化插件里的角色，不出现在通用层标签里。
 * 未知种类原样显示，不猜。
 */
export const MEMBER_KIND_LABELS = {
  frame: 'workbench.frame',
  surface: 'workbench.surface',
  solid: 'workbench.solid',
}

/** 面的刚度行为显示名（`surface.behavior`；缺省 shell）。 */
export const SURFACE_BEHAVIOR_LABELS = {
  shell: 'workbench.surfaceBehavior.shell',
  plate: 'workbench.surfaceBehavior.plate',
  membrane: 'workbench.surfaceBehavior.membrane',
  none: 'workbench.surfaceBehavior.none',
}

/**
 * 维度 / 面行为的**分类色**（最小视觉区分，不重做配色体系）。
 *
 * 模型树给行标签加一条 2px 左边线、构件表给"类型"单元格上色：颜色只回答
 * "这是什么维度、这个面是什么行为"，不承担其它含义。数量/选中/警告仍用
 * 原来的颜色，所以读图习惯不变。
 */
const MEMBER_KIND_TONES = {
  frame: '#4cc2ff',
  solid: '#c0a080',
  'surface:shell': '#7bd88f',
  'surface:plate': '#e0b06a',
  'surface:membrane': '#c792ea',
  'surface:none': '#9aa7b4',
}

/**
 * 构件的分类色：框架蓝、面按行为（壳绿 / 板琥珀 / 膜紫 / 只导荷灰）、体块棕。
 * 未知种类返回 `undefined`（调用方不涂色，不猜）。
 */
export function memberKindTone(member) {
  if (member?.kind === 'frame') return MEMBER_KIND_TONES.frame
  if (member?.kind === 'solid') return MEMBER_KIND_TONES.solid
  if (member?.kind !== 'surface') return undefined
  const behavior =
    typeof member?.surface?.behavior === 'string' ? member.surface.behavior : 'shell'
  return MEMBER_KIND_TONES[`surface:${behavior}`] ?? MEMBER_KIND_TONES['surface:shell']
}

/** 荷载样式的种类（`LoadCaseKind`）。 */
export const LOAD_CASE_KIND_LABELS = {
  dead: 'workbench.dead',
  live: 'workbench.live',
  wind: 'workbench.wind',
  snow: 'workbench.snow',
  seismic: 'workbench.seismic',
  temperature: 'workbench.temperature',
  prestress: 'workbench.prestress',
  moving: 'workbench.moving-load',
}

/** 荷载组合的种类（`LoadCombinationKind`）。 */
export const LOAD_COMBINATION_KIND_LABELS = {
  fundamental: 'workbench.fundamental',
  characteristic: 'workbench.characteristic',
  'quasi-permanent': 'workbench.quasi-permanent',
  accidental: 'workbench.accidental',
}

/** 荷载方向（`LoadDirection`）。 */
export const LOAD_DIRECTION_LABELS = {
  'local-x': 'workbench.local-x',
  'local-y': 'workbench.local-y',
  'local-z': 'workbench.local-z',
  'global-X': 'workbench.global-x',
  'global-Y': 'workbench.global-y',
  'global-Z': 'workbench.global-z',
}

/**
 * 取显示名：表里存的是 **i18n key**，调用时才翻译。
 *
 * 为什么不在模块顶层 t()：语言切换只重画、不重新 import，顶层求值会让
 * 构件种类名永远停在启动时的语言上。表只存 key，翻译跟着渲染走。
 */
export function labelFor(map, kind) {
  const key = map[kind]
  if (key !== undefined) return t(key)
  return typeof kind === 'string' ? kind : t('workbench.unknown')
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 是否是面构件（需要四角点 / 厚度；`surface.behavior` 决定派生什么）。 */
export function isSurfaceKind(kind) {
  return kind === 'surface'
}

/** 是否是框架构件（端部释放 / 截面朝向 / 刚臂偏移只对它有语义）。 */
export function isFrameKind(kind) {
  return kind === 'frame'
}

/**
 * 体块顶点数（`vertices` 长度；缺 / 非数组记 0，不抛异常）。
 *
 * 4 → `tet4`、8 → `hex8`，由派生层按点数决定；界面只**展示**这个事实，
 * 不另算一遍几何。
 */
export function solidVertexCount(member) {
  return Array.isArray(member?.vertices) ? member.vertices.length : 0
}

/**
 * 体块的实体单元类型；点数不是 4 / 8 时返回 `undefined`。
 *
 * 与契约包 `solidElementTypeForVertexCount` 同一映射（4 → tet4、8 → hex8）。
 * 浏览器面板不 import 服务端 TS 包，所以这里是镜像；由 `member-anchors.test.js`
 * 的交叉比对与树行断言共同钉住，漂移会先红。
 */
export function solidElementTypeOf(member) {
  const count = solidVertexCount(member)
  if (count === 4) return 'tet4'
  if (count === 8) return 'hex8'
  return undefined
}

/** 构件的单元类型短文本：体块给 `hex8` / `tet4`，其余不给（调用方显示 —）。 */
export function elementTypeLabel(member) {
  if (member?.kind !== 'solid') return undefined
  return solidElementTypeOf(member)
}

/**
 * 构件种类显示名（含面的刚度行为后缀）。
 *
 * 缺省 `shell` 只显示"面"；`none` 显示"面（只导荷）"，`plate` / `membrane`
 * 显示"面（板）/ 面（膜）"。P1 先给最小文案，P2 再做面板重设计。
 */
export function memberKindLabel(member) {
  const kind = labelFor(MEMBER_KIND_LABELS, member?.kind)
  if (member?.kind !== 'surface') return kind
  const behavior = member?.surface?.behavior
  if (behavior === undefined || behavior === 'shell') return kind
  const behaviorLabel = labelFor(SURFACE_BEHAVIOR_LABELS, behavior)
  return `${kind}（${behaviorLabel}）`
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
  const kind = memberKindLabel(member)
  const name = textOf(member?.name)
  const head = id === undefined ? `${kind} #?` : `${kind} #${id}`
  return name === undefined ? head : `${head} · ${name}`
}

/** 表格/树里的截面短标签：矩形给 `300×600`，其余用名称。 */
export function sectionLabel(document, member) {
  // 体块没有截面：刚度只由材料与 vertices 几何决定。显示"未指定"会让人
  // 以为补一个截面就能改刚度（校验器对带 sectionId 的体块报 member-section-ignored）。
  if (member?.kind === 'solid') return t('workbench.properties.solid.section-na')
  const sectionId = finiteNumber(member?.sectionId)
  if (sectionId === undefined) return t('workbench.unspecified')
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
  if (materialId === undefined) return t('workbench.unspecified')
  const material = findById(document?.materials, materialId)
  if (material === undefined) return `#${String(materialId)}（不在文档中）`
  return textOf(material?.name) ?? `#${String(material?.id ?? materialId)}`
}

/**
 * 一条**定义**（不是构件）的截面短标签。
 *
 * 复用 `sectionLabel` 的格式（矩形给 `300×600`、其余给名称）：树里的截面组
 * 与构件行的截面徽标必须同一写法，两处各拼一份必然漂移。传一个只有
 * `sectionId` 的临时对象，是在沿用同一个"取标签"入口，不是另造数据形状。
 */
export function sectionDefinitionLabel(document, sectionId) {
  return sectionLabel(document, { sectionId })
}

/** 一条**定义**（不是构件）的材料短标签；与构件行的材料列同一写法。 */
export function materialDefinitionLabel(document, materialId) {
  return materialLabel(document, { materialId })
}
