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
function rawThickness(section) {
  const params = section?.params
  if (params === null || typeof params !== 'object') return undefined
  const thickness = finiteNumber(params['thickness'])
  return thickness !== undefined && thickness > 0 ? thickness : undefined
}

/**
 * 面截面的**厚度**（米）；不是面截面时返回 `undefined`。
 *
 * 两种都算面截面（与契约层 `SectionDef.kind` 的口径一致）：
 *  1. 显式 `kind: 'surface'`——厚度来自 `params.thickness`；
 *  2. 旧文档（没有 `kind`）：有合法的 `params.thickness` 且**没有** b×h。
 *     "只带 thickness 的截面"就是旧的手建面截面（生成器的 `面 150` 是这种），
 *     它的名字不是尺寸，表格里必须显示厚度而不是名字。
 *
 * `kind: 'frame'` 的截面即使带了 thickness 也**不**按面截面显示：框架截面
 * 展示的是 b×h（它的 A/Iu/Iv/J 由形状决定），thickness 只是给引用它的面用的
 * 附加键——把两者混成一个标签会让"这个截面到底是不是面截面"无法判断。
 */
export function surfaceSectionThickness(section) {
  if (section?.kind === 'frame') return undefined
  const thickness = rawThickness(section)
  if (thickness === undefined) return undefined
  if (section?.kind === 'surface') return thickness
  const b = finiteNumber(section?.params?.['b'])
  const height = finiteNumber(section?.params?.['h'])
  if (b !== undefined && height !== undefined) return undefined
  return thickness
}

/** 是否是（或按旧文档口径推断为）面截面：显式 kind，或有厚度、无 b×h。 */
export function isSurfaceSectionDefinition(section) {
  if (section?.kind === 'surface') return true
  if (section?.kind === 'frame') return false
  return surfaceSectionThickness(section) !== undefined
}

/**
 * 面截面的短标签：`t=150 mm`。
 *
 * 名字**不是自动名**（`面 150`，见生成器 `slabSectionName`）时带上名字：
 * `楼板 150 · t=150 mm`。自动名的信息量完全由厚度提供，再重复一遍名字只会
 * 把树列挤窄；而自定义名往往承载"这是屋面 / 二层楼板"这类用户自己的语义，
 * 丢掉它等于让定义无法辨认。
 *
 * `thickness` 可显式传入：面构件引用框架截面（历史兼容）时，定义行应按 b×h
 * 显示，但构件行仍要显示那个 thickness；差别只在"哪种用途的标签"。
 */
export function surfaceSectionLabel(section, thickness = surfaceSectionThickness(section)) {
  const thicknessText =
    thickness === undefined ? 't=—' : `t=${millimetreText(thickness)} mm`
  const name = textOf(section?.name)
  if (name === undefined) return thicknessText
  const autoName =
    thickness !== undefined && name.trim() === `面 ${millimetreText(thickness)}`
  return autoName ? thicknessText : `${name} · ${thicknessText}`
}

/**
 * 按构件 `kind` 取截面集合（ADR-0045）。
 *
 * 框架构件只可能引用 `frameSections`、面构件只可能引用 `surfaceSections`。
 * `solid` 没有截面（返回 `undefined`）。
 */
export function sectionCollectionOf(document, kind) {
  if (kind === 'frame') return document?.frameSections
  if (kind === 'surface') return document?.surfaceSections
  return undefined
}

/**
 * 取构件引用的截面定义。
 *
 * 先按 `kind` 选集合；若该构件没有 `kind`（畸形 / 旧快照）或找不到，再在
 * **两个集合**里兜底查找——标签只负责显示，不能因为一处数据坏就显示 `#id`。
 */
export function findMemberSection(document, member) {
  const sectionId = finiteNumber(member?.sectionId)
  if (sectionId === undefined) return undefined
  const scoped = findById(sectionCollectionOf(document, member?.kind), sectionId)
  if (scoped !== undefined) return scoped
  return (
    findById(document?.frameSections, sectionId) ?? findById(document?.surfaceSections, sectionId)
  )
}

/** 表格/树里的截面短标签：矩形给 `300×600`，面截面给 `t=150 mm`，其余用名称。 */
export function sectionLabel(document, member) {
  // 体块没有截面：刚度只由材料与 vertices 几何决定。显示"未指定"会让人
  // 以为补一个截面就能改刚度（校验器对带 sectionId 的体块报 member-section-ignored）。
  if (member?.kind === 'solid') return t('workbench.properties.solid.section-na')
  const sectionId = finiteNumber(member?.sectionId)
  if (sectionId === undefined) return t('workbench.unspecified')
  const section = findMemberSection(document, member)
  if (section === undefined) return `#${String(sectionId)}（不在文档中）`
  // 面构件的截面一定是面截面（集合归属）；缺厚度时显示 `t=—`，缺厚度是
  // 文档问题，标签不该把它藏起来。
  if (isSurfaceKind(member?.kind)) return surfaceSectionLabel(section)
  // 面截面定义（上一句话的兜底：调用方只给 sectionId）→ t 标签。
  if (isSurfaceSectionDefinition(section)) return surfaceSectionLabel(section)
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
export function sectionDefinitionLabel(document, sectionId, category) {
  // 定义行已知类别，直接在该集合里查；不靠"猜这段 id 属于谁"。
  const collection =
    category === 'surface'
      ? document?.surfaceSections
      : category === 'frame'
        ? document?.frameSections
        : undefined
  const frameSection = findById(document?.frameSections, sectionId)
  const surfaceSection = findById(document?.surfaceSections, sectionId)
  const section = findById(collection, sectionId) ?? frameSection ?? surfaceSection
  if (section === undefined) return `#${String(sectionId)}（不在文档中）`
  // 未给类别时按**集合归属**判断（过滤条 / 表头只拿 id）：面截面显示 t 标签，
  // 不能退回"当作框架截面读 shape"。
  const surface = category === 'surface' || (category === undefined && surfaceSection !== undefined)
  if (surface) return surfaceSectionLabel(section)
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

/** 一条**定义**（不是构件）的材料短标签；与构件行的材料列同一写法。 */
export function materialDefinitionLabel(document, materialId) {
  return materialLabel(document, { materialId })
}
