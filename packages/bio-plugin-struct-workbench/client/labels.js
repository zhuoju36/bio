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

import { isSurfaceSectionAutoName } from './definitions-model.js'
import { millimetreText } from './units.js'
import { findMemberSection as findMemberSectionOf, sectionLabelOf } from './section-summary.js'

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
  cable: 'workbench.cable',
}

/** 面的刚度行为显示名（`surface.behavior`；缺省 shell）。 */
export const SURFACE_BEHAVIOR_LABELS = {
  shell: 'workbench.surfaceBehavior.shell',
  plate: 'workbench.surfaceBehavior.plate',
  membrane: 'workbench.surfaceBehavior.membrane',
  'tension-membrane': 'workbench.surfaceBehavior.tension-membrane',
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
  // 索复用框架的分类色（不新增裸颜色 token；视觉上仍靠标签「索 #n」区分）。
  if (member?.kind === 'cable') return MEMBER_KIND_TONES.frame
  if (member?.kind === 'solid') return MEMBER_KIND_TONES.solid
  if (member?.kind !== 'surface') return undefined
  const behavior =
    typeof member?.surface?.behavior === 'string' ? member.surface.behavior : 'shell'
  // 张拉膜复用普通膜的紫：色板不新增裸颜色（设计 token 门禁不允许），
  // 视觉区分靠标签「张拉膜（只拉）」本身。
  const toneKey = behavior === 'tension-membrane' ? 'surface:membrane' : `surface:${behavior}`
  return MEMBER_KIND_TONES[toneKey] ?? MEMBER_KIND_TONES['surface:shell']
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
  frequent: 'workbench.frequent',
  'quasi-permanent': 'workbench.quasi-permanent',
  accidental: 'workbench.accidental',
}

/** 荷载方向（`LoadDirection`）。 */
export const LOAD_DIRECTION_LABELS = {
  'local-u': 'workbench.local-u',
  'local-v': 'workbench.local-v',
  'local-w': 'workbench.local-w',
  'global-X': 'workbench.global-x',
  'global-Y': 'workbench.global-y',
  'global-Z': 'workbench.global-z',
  gravity: 'workbench.gravity',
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
 * 体块顶点数（v7 `joints` 长度；缺 / 非数组记 0，不抛异常）。
 *
 * 4 → `tet4`、8 → `hex8`，由派生层按点数决定；界面只**展示**这个事实，
 * 不另算一遍几何。v7 起几何唯一来源是 joint 引用，`vertices` 坐标已不存在。
 */
export function solidVertexCount(member) {
  return Array.isArray(member?.joints) ? member.joints.length : 0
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

/** 面构件的角点个数（v7 `joints` 长度；缺省 / 畸形时 0）。 */
export function surfaceCornerCountOf(member) {
  return Array.isArray(member?.joints) ? member.joints.length : 0
}

/**
 * 是否是**三角面**（3 个角点，P6.2）——派生 3 结点单元。
 *
 * 与契约包 `isTriangleSurface` 同一判据；浏览器面板不 import 服务端 TS 包，
 * 所以这里是镜像，由标签 / 表格 / 树三处的断言共同钉住。
 */
export function isTriangleSurfaceMember(member) {
  return member?.kind === 'surface' && surfaceCornerCountOf(member) === 3
}

/**
 * 构件的单元类型短文本：体块给 `hex8` / `tet4`，面给 `shell3` / `shell4` /
 * `plate3` / `plate4` / `membrane3` / `membrane4`；其余（框架、只导荷面）不给
 * （调用方显示 —）。
 *
 * 面的单元类型由**角点数 + 刚度行为**共同决定（3 个角点按行为分 shell3 /
 * plate3 / membrane3；4 个角点分 shell4 / plate4 / membrane4）——这是"这块面
 * 会派生成什么"的第一手信息，放在类型列旁边比让人点开属性面板猜要好。
 * 这里按**线性 / 模态**口径显示（非线性时板 / 膜会换成共旋版，属性面板按本次
 * 工况显示实际类型）。
 */
export function elementTypeLabel(member) {
  if (member?.kind === 'solid') return solidElementTypeOf(member)
  if (member?.kind !== 'surface') return undefined
  const corners = surfaceCornerCountOf(member)
  const behavior = typeof member?.surface?.behavior === 'string' ? member.surface.behavior : 'shell'
  if (behavior === 'none') return undefined
  // 张拉膜（P4-B）：只有非线性静力、只有四边形；类型与角点数无关（3 个角点
  // 不允许，校验 / 派生会拒绝，这里仍给类型名以便一眼看出"它会派生成什么"）。
  if (behavior === 'tension-membrane') return 'tension-membrane4'
  if (corners === 3) {
    if (behavior === 'plate') return 'plate3'
    if (behavior === 'membrane') return 'membrane3'
    return 'shell3'
  }
  if (corners !== 4) return undefined
  if (behavior === 'plate') return 'plate4'
  if (behavior === 'membrane') return 'membrane4'
  return 'shell4'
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

/**
 * 截面 `params.thickness` 的**原始**正值（米），不区分用途。
 *
 * 单独一层是为了"面构件引用框架截面"的历史兼容：那种截面的 thickness 是给
 * 面用的附加键，构件行仍应显示厚度，而定义行显示 b×h。
 */
/** 面截面的**厚度**（米）；不是面截面 / 缺厚度时返回 `undefined`。 */
export function surfaceSectionThickness(section) {
  if (section === null || typeof section !== 'object') return undefined
  if (section.family !== 'surface') return undefined
  const thickness = finiteNumber(section.thickness)
  return thickness !== undefined && thickness > 0 ? thickness : undefined
}

/** 是否是面截面（v8 按 `family` 判断；v7 的 kind 推断已删除）。 */
export function isSurfaceSectionDefinition(section) {
  return section !== null && typeof section === 'object' && section.family === 'surface'
}

/**
 * 面截面的短标签：`t=150 mm`，自定义名带在厚度的前面。
 *
 * 自动名（`面 150`）不再重复一遍：信息量完全由厚度提供。`thickness` 允许显式
 * 传入，供"面构件引用了别的族截面"这种畸形数据仍显示厚度。
 */
export function surfaceSectionLabel(section, thickness = surfaceSectionThickness(section)) {
  const thicknessText = thickness === undefined ? 't=—' : `t=${millimetreText(thickness)} mm`
  const name = textOf(section?.name)
  if (name === undefined) return thicknessText
  const autoName = thickness !== undefined && isSurfaceSectionAutoName(name)
  return autoName ? thicknessText : `${name} · ${thicknessText}`
}

/** 按构件 `kind` 取截面集合（v8 三族）。`link` / 未知返回 `undefined`。 */
export function sectionCollectionOf(document, kind) {
  if (kind === 'frame') return document?.frameSections
  if (kind === 'surface') return document?.surfaceSections
  if (kind === 'solid') return document?.solidSections
  if (kind === 'cable') return document?.cableSections
  return undefined
}

/** 取构件引用的截面定义（按 `kind` 选集合，再跨三族兜底；只负责显示）。 */
export function findMemberSection(document, member) {
  return findMemberSectionOf(document, member)
}

/**
 * 表格 / 树里的截面短标签：
 * - 框架：`400×600 · C30`；
 * - 面：`t=150 mm · C30`；
 * - 体块：`体块 · C30`（体块没有 A/I，尺寸列不适用）。
 */
export function sectionLabel(document, member) {
  // 体块在 v8 有 sectionId（SolidSection）。旧注释说的"体块没有截面"是 v7 的
  // 口径；现在体块也必须引用 SolidSection 才能取材料。
  const sectionId = typeof member?.sectionId === 'string' ? member.sectionId : undefined
  if (sectionId === undefined || sectionId === '') {
    if (member?.kind === 'solid') return t('workbench.properties.solid.section-na')
    return t('workbench.unspecified')
  }
  const section = findMemberSectionOf(document, member)
  if (section === undefined) return t('workbench.label.not-in-document', { id: sectionId })
  return sectionLabelOf(section, document?.materials)
}

/** 材料短标签：按 id 取材料名；缺定义时写明"不在文档中"。 */
export function materialLabel(document, materialId) {
  const id = typeof materialId === 'string' ? materialId : undefined
  if (id === undefined || id === '') return t('workbench.unspecified')
  const material = (Array.isArray(document?.materials) ? document.materials : []).find(
    (item) => String(item?.id) === id,
  )
  if (material === undefined) return t('workbench.label.not-in-document', { id })
  return textOf(material?.name) ?? `#${String(material?.id ?? id)}`
}

/** 一条**定义**（不是构件）的截面短标签；与构件行同一写法。 */
export function sectionDefinitionLabel(document, sectionId, category) {
  const wanted = String(sectionId)
  const collections =
    category === 'surface'
      ? [document?.surfaceSections]
      : category === 'solid'
        ? [document?.solidSections]
        : category === 'cable'
          ? [document?.cableSections]
          : category === 'frame'
            ? [document?.frameSections]
            : [
                document?.frameSections,
                document?.surfaceSections,
                document?.solidSections,
                document?.cableSections,
              ]
  for (const list of collections) {
    const found = (Array.isArray(list) ? list : []).find((item) => String(item?.id) === wanted)
    if (found !== undefined) return sectionLabelOf(found, document?.materials)
  }
  return t('workbench.label.not-in-document', { id: wanted })
}

/** 一条**定义**（不是构件）的材料短标签；与构件行的材料列同一写法。 */
export function materialDefinitionLabel(document, materialId) {
  return materialLabel(document, materialId)
}
