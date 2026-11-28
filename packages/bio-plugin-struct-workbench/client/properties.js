/**
 * 属性面板：当前选中实体的只读字段。
 *
 * 支持五类选中：构件、节点、截面、材料、分组。选中构件时**同时展开它引用的截面与材料**
 * （ADR-0017 §六：截面/材料是定义引用），否则用户要在三个面板之间来回跳
 * 才能回答"这根梁的 E 是多少"。
 *
 * ## 单位只在这里换算一次
 *
 * 文档层全部 SI；尺寸通过 `toDisplayLength` 显示为 mm，`E` 通过
 * `toDisplayModulus` 显示为 kN/m²，密度本来就按 kg/m³ 存。面板自己**不乘 1000**。
 *
 * ## 只读
 *
 * 这里没有输入框、没有"保存"：编辑走编排层的 `edit()` 命令栈，
 * 界面的职责是把当前状态说清楚（ADR-0017 §七）。
 */

import { t } from './i18n.js'
import {
  SURFACE_BEHAVIOR_LABELS,
  isFrameKind,
  isSurfaceKind,
  isSurfaceSectionDefinition,
  memberKindLabel,
  solidElementTypeOf,
  solidVertexCount,
  surfaceSectionThickness,
} from './labels.js'
import { solidIssueCodeText, solidIssuesFrom } from './solid-diagnostics.js'
import {
  formatLinkPoint,
  linkStiffnessRows,
  linkTreeLabel,
  linkWarnings,
  requestLinkEdit,
} from './link-model.js'
import {
  effectiveRigidLinkMask,
  formatRigidLinkPoint,
  requestRigidLinkEdit,
  rigidLinkDofSummary,
  rigidLinkTreeLabel,
  rigidLinkWarnings,
} from './rigid-link-model.js'
import { blockedNotice, canEditModel } from './model-lock.js'
import { openGroupColorDialog, normalizeGroupColorInput } from './group-dialog.js'
import { openGroupBatchAssignDialog } from './group-batch-dialog.js'
import { deriveNodes, findNode, nodeKey } from './nodes.js'
import {
  SUPPORT_DOF_NAMES,
  SUPPORT_PRESET_MASKS as SUPPORT_PRESET_MASKS_LOCAL,
  supportFixedMaskOf,
  supportSpringDofNamesOf,
} from './support-display.js'
import {
  localOffsetToGlobal,
  memberLocalFrame,
  memberLocalOffsets,
} from './offsets-local.js'
import { createPanel } from './panel.js'
import { store as defaultStore } from './store.js'
import { HEADING_STYLE, NOTE_STYLE, SUBHEADING_STYLE } from './styles.js'
import {
  millimetreText,
  parseDisplayNumber,
  toDisplayAngle,
  toDisplayDensity,
  toDisplayLength,
  toDisplayModulus,
  toDisplayPoint,
} from './units.js'
import { h } from './vdom.js'
// 端部释放的界面规则与模型树共用一份（见 releases.js）。属性面板的测试/调用方
// 历史上从这里取常量；保留同名再导出，不复制实现。
import {
  RELEASE_DOFS,
  RELEASE_MECHANISM_DOFS,
  isFrameMemberKind,
  memberReleaseDofs,
  releaseDocumentValue,
} from './releases.js'

export {
  RELEASE_DOFS,
  RELEASE_MECHANISM_DOFS,
  hasMemberReleases,
  isFrameMemberKind,
  memberReleaseDofs,
  releaseDocumentValue,
} from './releases.js'

/** 属性面板写构件局部朝向/偏心的 HTTP 端点（与点画同一个编辑端点）。 */
export const MEMBER_ORIENTATION_ENDPOINT = '/api/struct/members'

const MATERIAL_KIND_LABELS = {
  concrete: 'workbench.material.concrete',
  steel: 'workbench.material.steel',
  composite: 'workbench.material.composite',
}

/**
 * 取显示名：表里存 i18n key，调用时才翻译（语言切换只重画不重新 import）。
 */
function labelFor(map, kind) {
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

function findById(list, id) {
  const wanted = finiteNumber(id)
  if (wanted === undefined) return undefined
  return asArray(list).find((item) => finiteNumber(item?.id) === wanted)
}

/**
 * 按文档 + 集合名查实体（P2 性能）。
 *
 * 为什么需要缓存：单根构件的属性刷新要按 id 找构件。100 000 根时
 * `Array.find` 是 O(n)，而面板在**每次选择变化 / SSE 刷新**都会重画。
 * 文档快照在 store 里是**整体替换**的（`state.document = payload.document`），
 * 所以按文档对象身份缓存索引是安全的；这里再按集合数组身份校验一次，
 * 防止调用方在同一个文档对象里替换了数组。
 *
 * 索引只在第一次查这个集合时建（O(n) 一次），之后 O(1)。畸形输入
 * （非数组、非正数 id）照旧返回 `undefined`，不抛异常。
 */
const documentIndexCache = new WeakMap()

function findDocumentById(document, collection, id) {
  const list = asArray(document?.[collection])
  let byCollection = documentIndexCache.get(document)
  if (byCollection === undefined) {
    byCollection = new Map()
    documentIndexCache.set(document, byCollection)
  }
  let cached = byCollection.get(collection)
  if (cached === undefined || cached.list !== list) {
    const ids = new Map()
    for (const item of list) {
      const itemId = finiteNumber(item?.id)
      if (itemId !== undefined && !ids.has(itemId)) ids.set(itemId, item)
    }
    cached = { list, ids }
    byCollection.set(collection, cached)
  }
  const wanted = finiteNumber(id)
  return wanted === undefined ? undefined : cached.ids.get(wanted)
}

/**
 * 取一条构件引用的截面定义。
 *
 * 按构件 `kind` 选集合（ADR-0045）：框架构件只看 frameSections、面构件只看
 * surfaceSections；找不到（畸形 / 旧快照）再跨集合兜底——属性面板只负责展示，
 * 不能因为数据坏就整块显示 `#id`。
 */
function findMemberSectionDefinition(document, member) {
  const sectionId = finiteNumber(member?.sectionId)
  if (sectionId === undefined) return undefined
  const scopedKey = member?.kind === 'surface' ? 'surfaceSections' : 'frameSections'
  return (
    findDocumentById(document, scopedKey, sectionId) ??
    findDocumentById(document, 'frameSections', sectionId) ??
    findDocumentById(document, 'surfaceSections', sectionId)
  )
}

/** 按 id 在两类截面里找一条定义（选中一条截面行时用；共享 id 空间）。 */
function findSectionDefinitionById(document, id) {
  return (
    findDocumentById(document, 'frameSections', id) ??
    findDocumentById(document, 'surfaceSections', id)
  )
}

/**
 * 派生结点按文档快照缓存（P2 性能）。
 *
 * `deriveNodes` 会遍历全部构件/支座/Link 并按容差合并结点；10 万构件时它是
 * 属性面板里最贵的一次扫描。结点选择 + SSE 刷新同一份文档时结果不会变，
 * 所以按文档对象身份缓存；文档被整体替换后自然失效。
 */
const derivedNodesCache = new WeakMap()

function derivedNodesOf(document) {
  const cached = derivedNodesCache.get(document)
  if (cached !== undefined) return cached
  const result = deriveNodes(document)
  derivedNodesCache.set(document, result)
  return result
}

/**
 * 行内状态目标：旧 DOM 路径写 textContent/dataset/颜色；原语路径传
 * `{ setStatus(text, tone) }` 适配器（更新 Field error / StatusChip）。
 *
 * 兼容分支保留内联颜色是有意的：旧宿主没有注入 `bio-properties-status`
 * 样式，去掉颜色会把"保存失败"和"已保存"显示成同一行灰字。
 */
function applyStatus(target, text, tone = 'info') {
  if (target === null || target === undefined) return
  if (typeof target.setStatus === 'function') {
    target.setStatus(text, tone)
    return
  }
  // 颜色交给注入的 `.bio-properties [data-tone]` 规则（token）；旧宿主没有
  // 注入器时至少还有 `data-tone` 这个语义标记与状态文字本身。
  target.textContent = text
  target.dataset.tone = tone
}

/**
 * 标红一个控件：原语路径交给 TextInput 的 `invalid` 状态（原语自己的样式），
 * 旧 DOM 路径仍写边框色。`__bioSetInvalid` 由原语渲染层挂在原生 input 上。
 */
function markControlInvalid(element, invalid) {
  if (element === null || element === undefined) return
  element.dataset.invalid = invalid ? 'true' : 'false'
  if (typeof element.__bioSetInvalid === 'function') {
    element.__bioSetInvalid(invalid)
    return
  }
  // 旧路径只留语义标记；红色边框由注入的 `[data-invalid="true"]` 规则给。
}

/** 端部释放的紧凑文本：`i: ry,rz · j: —`（空端写 —，不把"没释放"说成缺失）。 */
function formatReleaseEnd(dofs) {
  const list = Array.isArray(dofs) ? dofs : []
  return list.length === 0 ? '—' : list.join(',')
}

/** 单根框架的端部释放行（只读；编辑在「指定」页）。 */
function formatMemberReleases(member) {
  const releases = memberReleaseDofs(member)
  return t('workbench.properties.releases.value', {
    i: formatReleaseEnd(releases.i),
    j: formatReleaseEnd(releases.j),
  })
}

/**
 * 多选框架的**共同**释放：两端各自比较全部构件；不一致写"多个值"。
 *
 * 不把"多数构件"当成共同值：一次批量指定前，用户需要知道这 N 根现在
 * 到底是不是同一个状态。
 */
function formatCommonReleases(members) {
  const list = Array.isArray(members) ? members : []
  const parts = []
  for (const end of ['i', 'j']) {
    const keys = new Set(
      list.map((member) => formatReleaseEnd(memberReleaseDofs(member)[end])),
    )
    parts.push(`${end}: ${keys.size === 1 ? [...keys][0] : t('workbench.properties.segments.multi-different')}`)
  }
  return parts.join(' · ')
}

/**
 * 多选摘要：视口框选/Shift 追加后，属性面板不再假装只有一根。
 *
 * 显示"已选 N 个构件（M 个结点）" + **共同**的截面/材料（全部一致时才写，
 * 否则写"多个截面/材料"）。单根详情仍由点树/表得到——多根时把 N 根的全部
 * 字段摊平反而看不出重点。
 *
 * @param {object} document
 * @param {{members: readonly number[], nodes: readonly number[]}} selectionSet
 * @param {object} view 面板视图（判断模型锁；端部释放编辑要读 `locked`）
 */
function buildMultiSelectionProperties(document, selectionSet, view) {
  const memberIds = selectionSet.members
  const nodeIds = selectionSet.nodes
  const members = memberIds.map((id) => findDocumentById(document, 'members', id)).filter(Boolean)

  const rows = [
    row(t('workbench.selected-members'), t('workbench.count-items', { count: memberIds.length })),
    row(t('workbench.tree.nodes'), t('workbench.count-items', { count: nodeIds.length })),
  ]

  // 共同截面/材料：只在**全部构件都存在且引用一致**时给出具体名字。
  const commonRef = (field) => {
    // 有构件已不在文档里：谈不上"共同值"，也不该说"不一致"。
    if (members.length !== memberIds.length || members.length === 0) return { state: 'unknown' }
    const ids = new Set(members.map((member) => finiteNumber(member[field])))
    if (ids.size !== 1) return { state: 'different' }
    const value = [...ids][0]
    return value === undefined ? { state: 'missing' } : { state: 'same', id: value }
  }
  const sectionRef = commonRef('sectionId')
  if (sectionRef.state === 'missing') {
    rows.push(row(t('workbench.common-section'), t('workbench.unspecified')))
  } else if (sectionRef.state === 'same') {
    const section = findMemberSectionDefinition(document, { kind: members[0]?.kind, sectionId: sectionRef.id })
    rows.push(
      row(
        t('workbench.common-section'),
        section === undefined
          ? `#${String(sectionRef.id)}${t('workbench.not-in-document')}`
          : `${String(section.name ?? t('workbench.unnamed-section'))} #${String(section.id)}`,
      ),
    )
  } else if (sectionRef.state === 'different') {
    rows.push(row(t('workbench.common-section'), t('workbench.inconsistent-sections')))
  }
  const materialRef = commonRef('materialId')
  if (materialRef.state === 'missing') {
    rows.push(row(t('workbench.common-material'), t('workbench.unspecified')))
  } else if (materialRef.state === 'same') {
    const material = findDocumentById(document, 'materials', materialRef.id)
    rows.push(
      row(
        t('workbench.common-material'),
        material === undefined
          ? `#${String(materialRef.id)}${t('workbench.not-in-document')}`
          : `${String(material.name ?? t('workbench.unnamed-material'))} #${String(material.id)}`,
      ),
    )
  } else if (materialRef.state === 'different') {
    rows.push(row(t('workbench.common-material'), t('workbench.inconsistent-materials')))
  }

  // 多选时的共同状态：全部选中构件都是 frame、且都仍在文档里，才谈得上
  // "释放 / 细分段数"的公共值；混入板 / 墙 / 已删除构件时整块隐藏。
  const allFrameMembers =
    members.length === memberIds.length &&
    members.length > 0 &&
    members.every((member) => isFrameMemberKind(member.kind))

  // 构件级细分段数：多选只显示公共值（不同 → "多个值"），不在多选状态下编辑。
  // 这是本期的简化（报告里写明）：批量改段数要走脚本 / 后续的批量编辑入口。
  if (allFrameMembers) {
    const values = new Set(members.map((member) => effectiveSegments(member)))
    rows.push(
      row(
        t('workbench.properties.segments'),
        values.size === 1
          ? t('workbench.properties.segments.unit', {
              count: String([...values][0]),
            })
          : t('workbench.properties.segments.multi-different'),
      ),
    )
  }

  // 端部释放：只显示**全部选中构件共同**的状态（不同写"多个值"）。
  if (allFrameMembers) {
    rows.push(row(t('workbench.properties.releases'), formatCommonReleases(members)))
  }

  const count = memberIds.length + nodeIds.length
  return {
    empty: false,
    message:
      t('workbench.properties.selected-members', { members: memberIds.length }) +
      (nodeIds.length > 0
        ? t('workbench.properties.selected-nodes', { nodes: nodeIds.length })
        : '') +
      t('workbench.properties.selection-hint'),
    title: t('workbench.properties.selection-title', {
      count,
      members: memberIds.length,
      nodes: nodeIds.length,
    }),
    rows,
    guidance: memberIds.length + nodeIds.length > 0,
  }
}

/**
 * 来源（`origin`）的可读说明。
 *
 * 省略 `origin` 按契约视为手工填写；库来源把库 id / 版本 / 条目一起显示——
 * "这份数据从哪版库来"是几年后回看计算书时必须能回答的问题（ADR-0019 §二）。
 * 缺字段时如实写"未知"，不拼一个看起来完整的假来源。
 */
export function formatOrigin(origin) {
  if (origin === undefined || origin === null) return t('workbench.manual-origin')
  const kind = origin.kind
  if (kind === 'manual') {
    return typeof origin.note === 'string' && origin.note.length > 0
      ? t('workbench.manual-origin-note', { note: origin.note })
      : t('workbench.manual-origin-short')
  }
  if (kind === 'library') {
    const libraryId =
      typeof origin.libraryId === 'string' && origin.libraryId.length > 0
        ? origin.libraryId
        : t('workbench.unknown-library')
    const libraryVersion =
      typeof origin.libraryVersion === 'string' && origin.libraryVersion.length > 0
        ? origin.libraryVersion
        : t('workbench.unknown-version')
    const entryId =
      typeof origin.entryId === 'string' && origin.entryId.length > 0
        ? origin.entryId
        : t('workbench.unknown')
    return t('workbench.library-origin', {
      library: libraryId,
      version: libraryVersion,
      entry: entryId,
    })
  }
  return t('workbench.unknown-origin', { kind: String(kind) })
}

/**
 * 截面尺寸的可读写法（米 → mm）。
 *
 * 矩形按"宽 × 高"显示，其余形状按键值展开：形状决定 `params` 里有哪些键，
 * 解释权在派生层，界面不替它猜哪个是"高"。
 */
export function sectionDimensions(section) {
  const params = section?.params ?? {}
  const entries = Object.entries(params).filter(([, value]) => finiteNumber(value) !== undefined)
  if (entries.length === 0) return t('workbench.dimensions-missing')

  const b = finiteNumber(params['b'])
  const height = finiteNumber(params['h'])
  if (section?.shape === 'rect' && b !== undefined && height !== undefined) {
    return t('workbench.rect-dimensions', {
      width: toDisplayLength(b),
      height: toDisplayLength(height),
    })
  }

  return entries.map(([key, value]) => `${key} ${toDisplayLength(value)}`).join(' · ')
}

function row(label, value) {
  return { label, value }
}

/**
 * 构件端面偏心（刚臂偏移）的可读写法：`i (10, 0, 0) mm · j (0, 0, 0) mm`。
 *
 * 文档存全局坐标、单位米；界面按 mm 显示（与尺寸列一致）。缺省 = 端面即控制点。
 */
export function formatOffsets(offsets) {
  if (offsets === null || offsets === undefined || typeof offsets !== 'object') return '0, 0, 0'
  const parts = []
  for (const end of ['i', 'j']) {
    const value = offsets[end]
    if (!Array.isArray(value)) continue
    parts.push(`${end} (${value.map((item) => millimetreText(item)).join(', ')}) mm`)
  }
  return parts.length === 0 ? '0, 0, 0' : parts.join(' · ')
}

/* ─────────────── 构件 β / 端部偏心：局部坐标编辑 ─────────────── */

/**
 * β 输入框里的度数文本：`toDisplayAngle` 的反向格式（去掉单位符号）。
 *
 * 面板内部一律弧度；只有输入框的可读文本走这里，避免"面板自己 ×180/π"
 * 与 units.js 的显示规则各算一份。
 */
export function angleInputText(radians) {
  const display = toDisplayAngle(radians)
  return display === '—' ? '' : display.replace(/°$/, '')
}

/** 偏心输入框里的 mm 文本（面板内部一律米）。 */
export function millimetreInputText(metres) {
  const text = millimetreText(metres)
  return text === '—' ? '' : text
}

/** 输入框的度数文本 → 弧度；空 / 非数字 → `undefined`（不折 0）。 */
export function parseAngleInput(text) {
  const degrees = parseDisplayNumber(text)
  return degrees === undefined ? undefined : (degrees * Math.PI) / 180
}

/** 输入框的 mm 文本 → 米；空 / 非数字 → `undefined`。 */
export function parseMillimetreInput(text) {
  const millimetres = parseDisplayNumber(text)
  return millimetres === undefined ? undefined : millimetres / 1000
}

/** 局部偏心（米）的可读写法（沿用 {@link formatOffsets} 的 mm 口径）。 */
export function formatLocalOffsets(local) {
  if (local === null || typeof local !== 'object') return '0, 0, 0'
  return formatOffsets({ i: local.i, j: local.j })
}

/** 三个分量是否都小于阈值（`1e-12 m` = 1 pm，远低于工程分辨率）。 */
function isZeroOffset(components) {
  return (
    Array.isArray(components) &&
    components.every((value) => typeof value === 'number' && Math.abs(value) <= 1e-12)
  )
}

/** 全局偏移的核对显示：`X 0.000 / Y 0.000 / Z −0.100 m`。 */
export function formatGlobalOffsetPreview(global) {
  if (!Array.isArray(global) || global.length !== 3) return '—'
  const text = global.map((value) => (Math.abs(value) < 1e-12 ? 0 : value).toFixed(3))
  return t('workbench.properties.orientation.global-preview', {
    x: text[0],
    y: text[1],
    z: text[2],
  })
}

/* ─────────────── 支座局部坐标轴（ADR-0027） ─────────────── */

/** 支座更新端点（与点画/删除同一个入口；patch 语义见 demo 的 struct-edit.ts）。 */
export const SUPPORT_EDIT_ENDPOINT = '/api/struct/restraints'

/**
 * 「模型几何变了」的跨插件窗口事件（工作台 → 结构视口）。
 *
 * 视口的节点/构件/支座来自 `/api/state`，与工作台快照是**两条通道**；属性面板
 * 改完支座轴后如果不广播，树里已经是新值、画布上的三轴箭头却要等下次打开工作区
 * 才出现。事件只让视口**重拉几何**（`store.refreshGeometry`，不自动重新求解，
 * 编辑不自动重算的边界不变），与新画构件/删除后视口自己的刷新同一语义。
 */
export const GEOMETRY_CHANGED_EVENT = 'bio:struct-geometry-changed'

/** 广播几何变化（Node 测试没有 window 时安静跳过）。 */
function broadcastGeometryChanged() {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  const detail = { reason: 'support-axes' }
  const event =
    typeof CustomEvent === 'function'
      ? new CustomEvent(GEOMETRY_CHANGED_EVENT, { detail })
      : new Event(GEOMETRY_CHANGED_EVENT)
  window.dispatchEvent(event)
}

// 预设 → 掩码与自由度名的只读镜像放在 `support-display.js`（模型树也用它），
// 这里 re-export 保持既有导入路径不变；与服务端 `SUPPORT_PRESET_FIXED` 的
// 对拍测试仍在 `properties-axes.test.js`，漂移先红。
export { SUPPORT_PRESET_MASKS } from './support-display.js'

const SUPPORT_PRESET_LABELS = {
  fixed: 'workbench.support.fixed',
  pinned: 'workbench.support.pinned',
  roller: 'workbench.support.roller',
  spring: 'workbench.support.spring',
  'one-way': 'workbench.support.one-way',
  custom: 'workbench.support.custom',
}

/** 三行轴名与六个自由度标签：符号，不翻译。 */
const AXIS_NAMES = Object.freeze(['x', 'y', 'z'])
const DOF_LABELS = Object.freeze(['uX', 'uY', 'uZ', 'θX', 'θY', 'θZ'])

/** 与数据层 `SUPPORT_AXES_TOLERANCE` 同值：界面生成的基必须能过校验器。 */
const AXES_UNIT_TOLERANCE = 1e-9
/**
 * 竖直判据：与 `geometry.frameAxes` / `offsets-local.memberLocalFrame` 的同名
 * 常量同值。方向余弦口径下 1e-12 只挡"数值上就是竖直"的输入；再大的阈值会
 * 把"接近竖直但仍是合法斜轴"也折成退化分支，轴系出现肉眼可见的跳变。
 */
const AXES_VERTICAL_TOLERANCE = 1e-12

/** 缺省（无 axes）时的全局基：编辑器用它做初值，也用于"没改动"判定。 */
export const GLOBAL_AXES = Object.freeze({
  x: Object.freeze([1, 0, 0]),
  y: Object.freeze([0, 1, 0]),
  z: Object.freeze([0, 0, 1]),
})

function isFiniteVector3(value) {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/** 单位化；零向量 / 非有限 → `undefined`（不返回 NaN 向量）。 */
function normalize3(vector) {
  if (!isFiniteVector3(vector)) return undefined
  const length = Math.hypot(vector[0], vector[1], vector[2])
  if (!Number.isFinite(length) || length <= 0) return undefined
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/**
 * 形状 + 几何是否都是合法右手单位正交基（容差同数据层 1e-9）。
 *
 * 显示坏轴时要敢说"读不出来"：把左手/非单位基当正常轴画出去，用户会以为
 * 约束真的在那个方向。
 */
export function isValidSupportAxes(axes) {
  if (axes === null || typeof axes !== 'object') return false
  const rows = [axes.x, axes.y, axes.z]
  if (!rows.every((row) => isFiniteVector3(row))) return false
  for (const row of rows) {
    if (Math.abs(Math.hypot(row[0], row[1], row[2]) - 1) > AXES_UNIT_TOLERANCE) return false
  }
  for (const [a, b] of [
    [rows[0], rows[1]],
    [rows[1], rows[2]],
    [rows[2], rows[0]],
  ]) {
    if (Math.abs(dot3(a, b)) > AXES_UNIT_TOLERANCE) return false
  }
  const determinant = dot3(rows[0], cross3(rows[1], rows[2]))
  return determinant > AXES_UNIT_TOLERANCE
}

/**
 * 由**局部 X 轴方向**生成右手单位正交基（工程习惯的输入法）。
 *
 * 约定与仓库既有 `frameAxes` / `defaultSectionFrame` / `offsets-local` 同式：
 * ```text
 * x = normalize(direction)
 * y = h > 1e-12 ? (−x_y/h, x_x/h, 0) : (1,0,0)   // h = hypot(x_x, x_y)
 * z = x × y                                       // 右手基，z 尽量贴近全局 +Z
 * ```
 * `y` 取全局 Z 与 x 的叉积，所以 z 落在 x 与全局 Z 张成的竖直平面内、+Z 分量为正
 * （motion: `x × (Z × x) = Z − x·(x·Z)`）。x 竖直时该平面退化，按 `frameAxes`
 * 的既有约定把 y 取全局 +X。**任何输入都不会生成左手基**。
 *
 * @returns {{x: number[], y: number[], z: number[]} | undefined} 零向量 / 非有限 → undefined
 */
export function supportAxesFromDirection(direction) {
  const normalized = normalize3(direction)
  if (normalized === undefined) return undefined
  const h = Math.hypot(normalized[0], normalized[1])
  const y =
    h > AXES_VERTICAL_TOLERANCE
      ? [-normalized[1] / h, normalized[0] / h, 0]
      : [1, 0, 0]
  const z = cross3(normalized, y)
  // 清掉 `-0`：它经 JSON 会变成 0，但深比较 / 界面文本会暴露"负零"这种噪音。
  const clean = (value) => (Object.is(value, -0) ? 0 : value)
  return {
    x: normalized.map(clean),
    y: y.map(clean),
    z: z.map(clean),
  }
}

/**
 * 快捷输入：绕全局 Z 转 α（度）→ 局部 X 轴方向 `(cosα, sinα, 0)`。
 *
 * 这只是**方向输入的一种**：生成的轴基里局部 z 仍是全局 Z（因为 z = x × y）。
 * 想表达"斜屋面法向"这类 z 也倾斜的支座，请直接填局部 X 轴方向。
 *
 * @returns {{x: number[], y: number[], z: number[]} | undefined}
 */
export function supportAxesFromAlpha(degrees) {
  if (typeof degrees !== 'number' || !Number.isFinite(degrees)) return undefined
  const radians = (degrees * Math.PI) / 180
  return supportAxesFromDirection([Math.cos(radians), Math.sin(radians), 0])
}

/**
 * 当前轴基对应的 α（度，[0, 360)）：局部 X 轴在全局 XY 平面内的方位角。
 *
 * 局部 X 轴接近竖直（水平分量 ≤ 1e-12）时方位角没有定义 → `undefined`，
 * 输入框留空而不是写一个看起来像"0°"的假值。
 */
export function supportAxesAlphaDegrees(axes) {
  if (!isValidSupportAxes(axes)) return undefined
  const [x, y] = axes.x
  if (Math.hypot(x, y) <= AXES_VERTICAL_TOLERANCE) return undefined
  const degrees = (Math.atan2(y, x) * 180) / Math.PI
  return Object.is(degrees, -0) ? 0 : ((degrees % 360) + 360) % 360
}

/** 输入框文本：最多 6 位小数、去掉末尾 0；`-0` 写成 `0`。 */
function inputText(value) {
  const rounded = Math.abs(value) < 1e-9 ? 0 : value
  return rounded
    .toFixed(6)
    .replace(/0+$/, '')
    .replace(/\.$/, '')
}

/** 方向输入框的初值（无轴 = 全局基的 X 行）。 */
export function supportAxesDirectionTexts(axes) {
  const source = isValidSupportAxes(axes) ? axes.x : GLOBAL_AXES.x
  return source.map(inputText)
}

/** α 输入框的初值；方位角无定义时给空串（不冒充 0°）。 */
export function supportAxesAlphaText(axes) {
  const degrees = supportAxesAlphaDegrees(axes)
  return degrees === undefined ? '' : inputText(degrees)
}

/** 只读展示的一行：`x  [0.7071, 0.7071, 0.0000]`（4 位小数，负零归一）。 */
function axesRowText(name, row) {
  const text = row.map((value) => {
    const normalized = Math.abs(value) < 5e-5 ? 0 : value
    return normalized.toFixed(4)
  })
  return `${name}  [${text.join(', ')}]`
}

/**
 * 三行只读文本（4 位小数）。坏轴 / 缺行 → `undefined`：宁可不显示，也不把
 * 一个读不出来的基画成"看起来正常"的三行数字。
 */
export function formatSupportAxesRows(axes) {
  if (!isValidSupportAxes(axes)) return undefined
  return AXIS_NAMES.map((name) => axesRowText(name, axes[name]))
}

/** 两个轴基是否在容差内相同（用于"没有改动"判定，避免压空撤销步）。 */
export function supportAxesClose(a, b, tolerance = 1e-9) {
  if (!isValidSupportAxes(a) || !isValidSupportAxes(b)) return false
  return AXIS_NAMES.every((name) =>
    [0, 1, 2].every((index) => Math.abs(a[name][index] - b[name][index]) <= tolerance),
  )
}

/** 固定自由度掩码 → 可读分量清单；0 = 无固定分量。 */
export function formatSupportDofs(mask) {
  if (!Number.isInteger(mask) || mask < 0 || mask > 0b111111) return '—'
  const fixed = DOF_LABELS.filter((_label, index) => (mask & (1 << index)) !== 0)
  return fixed.length === 0 ? t('workbench.properties.support.no-dofs') : fixed.join(' · ')
}

/** 6 个分量（弹簧 / 沉降）的可读写法。 */
function formatSixDof(values) {
  if (!Array.isArray(values) || values.length !== 6) return '—'
  return values
    .map((value) => (typeof value === 'number' && Number.isFinite(value) ? inputText(value) : '—'))
    .join(' / ')
}

/**
 * 属性面板给一个支座准备的编辑数据（纯函数，不碰 DOM）。
 *
 * 当前状态与草稿分开：`current*` 是文档里**已保存**的轴基，输入框是待应用的
 * 草稿。用户切走再回来看到的仍是文档真相，不是上次没保存的输入。
 */
export function buildSupportAxes(support) {
  const axes = support?.axes
  const custom = isValidSupportAxes(axes)
  const invalid = axes !== undefined && !custom
  return {
    supportId: support?.id,
    hasAxes: axes !== undefined,
    axes: custom ? axes : undefined,
    currentLabel:
      axes === undefined
        ? t('workbench.properties.axes.global')
        : custom
          ? t('workbench.properties.axes.custom')
          : t('workbench.properties.axes.invalid'),
    currentRows: custom ? formatSupportAxesRows(axes) : [],
    directionTexts: supportAxesDirectionTexts(axes),
    // 无轴 = 全局基，方位角 0°（用户看到的初值就是"当前方向"）；
    // 轴坏掉时留空，不把"读不出来"装成 0°。
    alphaText: custom
      ? supportAxesAlphaText(axes)
      : axes === undefined
        ? supportAxesAlphaText(GLOBAL_AXES)
        : '',
    invalid,
    linearOnlyNote: t('workbench.properties.axes.linear-only'),
  }
}

/**
 * 属性面板给一个支座准备的**六自由度**编辑数据（纯函数，不碰 DOM）。
 *
 * `mask` 是文档当前的**有效**掩码（显式 fixed 优先，否则按预设解析）；
 * `presetDefault` 用于"手改后又勾回预设默认组合时不要无意义地改预设"。
 * 弹簧自由度只读展示：刚度输入在新建对话框里，属性面板不重复一套入口。
 */
export function buildSupportDofsEdit(support) {
  const preset = typeof support?.preset === 'string' ? support.preset : undefined
  const presetDefault =
    preset !== undefined && Object.hasOwn(SUPPORT_PRESET_MASKS_LOCAL, preset)
      ? SUPPORT_PRESET_MASKS_LOCAL[preset]
      : undefined
  const springDofs = supportSpringDofNamesOf(support)
  return {
    supportId: support?.id,
    preset,
    mask: supportFixedMaskOf(support),
    presetDefault,
    springDofs,
    names: [...SUPPORT_DOF_NAMES],
    title: t('workbench.properties.support.dofs-edit'),
    hint: t('workbench.properties.support.dofs-hint'),
    springSummary:
      springDofs.length === 0
        ? ''
        : t('workbench.properties.support.spring-dofs') + ' ' + springDofs.join(' '),
  }
}

/**
 * `POST /api/struct/restraints { action:'update', id, patch:{ axes } }`。
 *
 * 与构件 β/偏心同一个理由：写文档的唯一入口在服务端 `edit()`（撤销、事件、
 * 与求解互斥都在那一侧），客户端插件直接 fetch。patch 只带 `axes`——服务端按
 * **patch 语义**合并，preset / fixed / springs / settlement 原样保留。
 *
 * @returns {Promise<{ ok: true, payload: object } |
 *   { ok: false, issues: readonly object[], error: { code: string, message: string } }>}
 */
export async function submitSupportPatch(view, supportId, patch) {
  // 模型锁：写文档的入口统一走判定；锁定期间**连 fetch 都不发**。
  if (!canEditModel(view, 'property-apply')) {
    return {
      ok: false,
      issues: [],
      error: { code: 'model-locked', message: blockedNotice('property-apply') },
    }
  }
  const fetchImpl = typeof view?.api?.fetch === 'function' ? view.api.fetch : globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      issues: [],
      error: { code: 'fetch-unavailable', message: t('workbench.properties.orientation.no-fetch') },
    }
  }
  let response
  try {
    response = await fetchImpl(SUPPORT_EDIT_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'update', id: supportId, patch }),
    })
  } catch (error) {
    return {
      ok: false,
      issues: [],
      error: {
        code: 'network-error',
        message: t('workbench.properties.orientation.network-error', {
          message: error instanceof Error ? error.message : String(error),
        }),
      },
    }
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok || payload?.ok === false) {
    const issues = Array.isArray(payload?.issues) ? payload.issues : []
    const message =
      issues
        .map((candidate) => (typeof candidate?.message === 'string' ? candidate.message : ''))
        .filter((text) => text !== '')
        .join('\n') ||
      t('workbench.properties.orientation.http-error', { status: String(response.status) })
    return {
      ok: false,
      issues,
      error: {
        code: typeof issues[0]?.code === 'string' ? issues[0].code : 'http-error',
        message,
      },
    }
  }
  return { ok: true, payload }
}

/**
 * 兼容入口：局部轴编辑器只发 `{axes}` / `{axes:null}`。
 *
 * 真正的请求体构造在 {@link submitSupportPatch}——六自由度编辑器发
 * `{preset, fixed}`，两者共用同一套端点、锁定判定与错误折叠，不各写一遍。
 */
export async function submitSupportAxes(view, supportId, axesPatch) {
  return submitSupportPatch(view, supportId, axesPatch)
}

/**
 * `POST /api/struct/members { action:'update', id, member:{ beta?, offsets? } }`。
 *
 * 为什么客户端插件直接 fetch：写文档的唯一入口在服务端 `service.edit()`（撤销栈、
 * `struct/document-changed`、与求解互斥都在那一侧）；工作台插件没有编辑命令
 * 通道，与 `file-commands.js` 同一做法。失败**不抛**：对话框/行内编辑器要在原地
 * 显示服务端的中文原因并保留用户输入。
 *
 * @param {object} view 面板视图（`view.api.fetch` 可注入测试替身）
 * @returns {Promise<{ ok: true, payload: object } |
 *   { ok: false, issues: readonly object[], error: { code: string, message: string } }>}
 */
export async function submitMemberOrientation(view, memberId, patch) {
  // 模型锁：属性应用是**写文档**的入口，锁定期间连 fetch 都不发。
  // 面板的行内状态会显示同一句原因（`view.locked` 来自工作台 store 快照）。
  if (!canEditModel(view, 'property-apply')) {
    return {
      ok: false,
      issues: [],
      error: { code: 'model-locked', message: blockedNotice('property-apply') },
    }
  }
  const fetchImpl =
    typeof view?.api?.fetch === 'function' ? view.api.fetch : globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      issues: [],
      error: { code: 'fetch-unavailable', message: t('workbench.properties.orientation.no-fetch') },
    }
  }
  let response
  try {
    response = await fetchImpl(MEMBER_ORIENTATION_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'update', id: memberId, member: patch }),
    })
  } catch (error) {
    return {
      ok: false,
      issues: [],
      error: {
        code: 'network-error',
        message: t('workbench.properties.orientation.network-error', {
          message: error instanceof Error ? error.message : String(error),
        }),
      },
    }
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok || payload?.ok === false) {
    const issues = Array.isArray(payload?.issues) ? payload.issues : []
    const message =
      issues
        .map((candidate) => (typeof candidate?.message === 'string' ? candidate.message : ''))
        .filter((text) => text !== '')
        .join('\n') ||
      t('workbench.properties.orientation.http-error', {
        status: String(response.status),
      })
    return {
      ok: false,
      issues,
      error: {
        code: typeof issues[0]?.code === 'string' ? issues[0].code : 'http-error',
        message,
      },
    }
  }
  return { ok: true, payload }
}

/**
 * 生成一次用户动作的批量历史键（`historyGroup`）。
 *
 * 多选批量编辑在服务端是 N 个单实体请求（端点只有单实体入口）。带上同一个
 * `historyGroup`，服务端把它合并成**一步**历史：撤销一次回到整批动作之前，
 * 而不是只撤掉最后改的那根。随机源不可用时退回时间戳 + 随机数——
 * 键只要在一次动作内唯一即可，不需要密码学强度。
 *
 * @returns {string}
 */
function newHistoryGroup() {
  const cryptoObject = globalThis.crypto
  if (cryptoObject && typeof cryptoObject.randomUUID === 'function') {
    return cryptoObject.randomUUID()
  }
  return `h-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 读入端部释放提交的可选批量历史键 / 标签。
 *
 * 单独抽出来是为了让请求体拼装保持一行：没有批量（单根）时**不写**这两个
 * 字段，服务端按逐请求一步记账。
 *
 * @param {object|undefined} options
 * @returns {{ historyGroup?: string, historyLabel?: string }}
 */
function historyFieldsOf(options) {
  const group = options?.historyGroup
  const label = options?.historyLabel
  return {
    ...(typeof group === 'string' && group !== '' ? { historyGroup: group } : {}),
    ...(typeof label === 'string' && label !== '' ? { historyLabel: label } : {}),
  }
}

/**
 * `POST /api/struct/members { action:'update', id, member:{ releases } }`。
 *
 * 与 {@link submitMemberOrientation} 走**同一个**编辑命令（可撤销、
 * `struct/document-changed`、与求解互斥都在服务端 `edit()` 那一侧），
 * 所以这里也只负责发请求并把服务端的中文原因原样带回。
 *
 * `releases === null` = 显式清空（服务端删除该字段），不写空数组。
 *
 * @param {object} view 面板视图（`view.api.fetch` 可注入测试替身）
 * @param {number} memberId
 * @param {{i?: string[], j?: string[]} | null} releases
 * @returns {Promise<{ ok: true, payload: object } |
 *   { ok: false, issues: readonly object[], error: { code: string, message: string } }>}
 */
export async function submitMemberReleases(view, memberId, releases, options) {
  // 模型锁：写文档的入口，锁定期间连 fetch 都不发（与 β / 偏心同一道闸）。
  if (!canEditModel(view, 'property-apply')) {
    return {
      ok: false,
      issues: [],
      error: { code: 'model-locked', message: blockedNotice('property-apply') },
    }
  }
  const fetchImpl =
    typeof view?.api?.fetch === 'function' ? view.api.fetch : globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      issues: [],
      error: { code: 'fetch-unavailable', message: t('workbench.properties.releases.no-fetch') },
    }
  }
  let response
  try {
    response = await fetchImpl(MEMBER_ORIENTATION_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        action: 'update',
        id: memberId,
        member: { releases },
        ...historyFieldsOf(options),
      }),
    })
  } catch (error) {
    return {
      ok: false,
      issues: [],
      error: {
        code: 'network-error',
        message: t('workbench.properties.releases.network-error', {
          message: error instanceof Error ? error.message : String(error),
        }),
      },
    }
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok || payload?.ok === false) {
    const issues = Array.isArray(payload?.issues) ? payload.issues : []
    const message =
      issues
        .map((candidate) => (typeof candidate?.message === 'string' ? candidate.message : ''))
        .filter((text) => text !== '')
        .join('\n') ||
      t('workbench.properties.releases.http-error', {
        status: String(response.status),
      })
    return {
      ok: false,
      issues,
      error: {
        code: typeof issues[0]?.code === 'string' ? issues[0].code : 'http-error',
        message,
      },
    }
  }
  return { ok: true, payload }
}

/**
 * `POST /api/struct/members { action:'update', id, member:{ segments } }`。
 *
 * 与 β / 偏心 / 释放走**同一个**编辑命令（可撤销、`struct/document-changed`、
 * 与求解互斥都在服务端 `edit()` 那一侧）。`segments = 1` 由 store 规范化删除
 * （与省略等价），客户端照常发送数字即可。
 *
 * @param {object} view 面板视图（`view.api.fetch` 可注入测试替身）
 * @returns {Promise<{ ok: true, payload: object } |
 *   { ok: false, issues: readonly object[], error: { code: string, message: string } }>}
 */
export async function submitMemberSegments(view, memberId, segments) {
  // 模型锁：写文档的入口，锁定期间连 fetch 都不发（与 β / 偏心同一道闸）。
  if (!canEditModel(view, 'property-apply')) {
    return {
      ok: false,
      issues: [],
      error: { code: 'model-locked', message: blockedNotice('property-apply') },
    }
  }
  const fetchImpl =
    typeof view?.api?.fetch === 'function' ? view.api.fetch : globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      issues: [],
      error: { code: 'fetch-unavailable', message: t('workbench.properties.segments.no-fetch') },
    }
  }
  let response
  try {
    response = await fetchImpl(MEMBER_ORIENTATION_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'update', id: memberId, member: { segments } }),
    })
  } catch (error) {
    return {
      ok: false,
      issues: [],
      error: {
        code: 'network-error',
        message: t('workbench.properties.segments.network-error', {
          message: error instanceof Error ? error.message : String(error),
        }),
      },
    }
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok || payload?.ok === false) {
    const issues = Array.isArray(payload?.issues) ? payload.issues : []
    const message =
      issues
        .map((candidate) => (typeof candidate?.message === 'string' ? candidate.message : ''))
        .filter((text) => text !== '')
        .join('\n') ||
      t('workbench.properties.segments.http-error', { status: String(response.status) })
    return {
      ok: false,
      issues,
      error: {
        code: typeof issues[0]?.code === 'string' ? issues[0].code : 'http-error',
        message,
      },
    }
  }
  return { ok: true, payload }
}

/** 细分段数的合法区间（与文档契约 `MEMBER_SEGMENTS_MIN/MAX` 同值，客户端只做行内提示）。 */
export const MEMBER_SEGMENTS_MIN = 1
export const MEMBER_SEGMENTS_MAX = 64

/** 输入框文本 → 细分段数；非整数 / 越界 / 空值 → `undefined`（不猜 0 或 1）。 */
export function parseSegmentsInput(text) {
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  if (!/^[0-9]+$/.test(trimmed)) return undefined
  const value = Number(trimmed)
  if (!Number.isInteger(value)) return undefined
  if (value < MEMBER_SEGMENTS_MIN || value > MEMBER_SEGMENTS_MAX) return undefined
  return value
}

/** 构件当前生效的细分段数（缺失 / 非法 → 1，与派生缺省一致）。 */
function effectiveSegments(member) {
  const value = member?.segments
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MEMBER_SEGMENTS_MIN &&
    value <= MEMBER_SEGMENTS_MAX
    ? value
    : 1
}

/**
 * 构件级细分段数区块的渲染数据（纯函数，不碰 DOM）。
 *
 * 只对 frame 出现：面（shell4 / 只导荷）与体块没有"沿杆长"的语义，显示一个
 * 永远不能保存的输入框比不显示更糟。变截面构件也显示区块，但输入被**禁止**
 * 并给出原因（本期边界：变截面自带分段，不支持叠加）。
 *
 * @returns {object | undefined} 非 frame / 构件缺失 → `undefined`
 */
export function buildMemberSegmentsEdit(view, member) {
  if (member === undefined || member === null || !isFrameMemberKind(member.kind)) {
    return undefined
  }
  const id = finiteNumber(member.id)
  if (id === undefined) return undefined
  return {
    memberId: id,
    value: effectiveSegments(member),
    taper: member.taper !== undefined,
  }
}

/**
 * 端部释放区块的渲染数据（纯函数，不碰 DOM）。
 *
 * ## 状态口径
 *
 * - `checked`：**所有**选中构件在该端都释放了该分量；
 * - `mixed`：部分释放（多选 indeterminate；单选不会出现）；
 * - `disabled`：锁定，或对端已释放同名机构分量（机构规则前置）。
 *
 * 机构规则的判据与 `releaseMechanismIssues` 一致：只有平动 `ux/uy/uz` 与扭转
 * `rx` 会因为"两端同时释放"构成机构；`ry`/`rz` 两端同时释放是标准铰。
 * 多选时**任一**构件满足"对端已释放"就禁用：宁可少给一个可点项，也不允许
 * 一次操作把某根杆件写成机构（服务端还会再拒一次）。
 *
 * @param {object} view
 * @param {readonly object[]} members 选中的构件（调用方保证全部存在）
 * @returns {object | undefined} 非 frame / 空集合 → `undefined`（区块不出现）
 */
export function buildMemberReleasesEdit(view, members) {
  if (!Array.isArray(members) || members.length === 0) return undefined
  if (!members.every((member) => isFrameMemberKind(member?.kind))) return undefined
  const editable = canEditModel(view, 'property-apply')
  const locked = !editable
  const perMember = members.map((member) => memberReleaseDofs(member))
  const lockTitle = blockedNotice('property-apply')

  const ends = { i: {}, j: {} }
  for (const end of ['i', 'j']) {
    const other = end === 'i' ? 'j' : 'i'
    for (const dof of RELEASE_DOFS) {
      const count = perMember.filter((release) => release[end].includes(dof)).length
      const checked = count === perMember.length
      const mixed = count > 0 && count < perMember.length
      const otherEndReleased = perMember.some((release) => release[other].includes(dof))
      const mechanism =
        RELEASE_MECHANISM_DOFS.includes(dof) && otherEndReleased
      const cell = { checked, mixed, disabled: locked || mechanism }
      if (mechanism) {
        cell.title = t('workbench.properties.releases.mechanism-tip')
      } else if (locked) {
        cell.title = lockTitle
      }
      ends[end][dof] = cell
    }
  }

  return {
    memberIds: members.map((member) => member.id),
    members,
    ends,
    editable,
    locked,
    memberCount: members.length,
    note: locked
      ? lockTitle
      : members.length > 1
        ? t('workbench.properties.releases.multi-note')
        : undefined,
  }
}

/**
 * 选中杆件时的 β / 偏心编辑数据（纯函数，不碰 DOM）。
 *
 * - 局部系来自 {@link memberLocalFrame}（与服务端派生同式）；
 * - 回显值是把文档里的**全局** offsets 反算回局部（`局部 = Rᵀ·全局`），
 *   所以用户看到的仍是当初填的数；
 * - 构件几何 / β 变化后反算值与当初提交的不同时，`ui.orientationNote` 给出说明
 *   ——**照实显示新值**，不折成 0（折 0 会让"偏心丢了"变成看不见的静默错误）。
 *
 * @returns {object | undefined} 板 / 墙 / 只读实体没有这个编辑块
 */
export function buildMemberOrientation(view, member) {
  if (!isFrameKind(member?.kind)) return undefined
  const frame = memberLocalFrame(member)
  const local = memberLocalOffsets(member)
  const analysisType = view?.document?.analysisConfig?.type
  const nonlinear = analysisType === 'nonlinear-static' || analysisType === 'arc-length'
  const beta = typeof member?.beta === 'number' && Number.isFinite(member.beta) ? member.beta : 0
  const localI = local?.i
  const localJ = local?.j
  const hasNonzeroOffsets =
    localI !== undefined &&
    localJ !== undefined &&
    (!isZeroOffset(localI) || !isZeroOffset(localJ))

  const unavailable =
    frame === undefined ||
    local === undefined ||
    (member?.beta !== undefined && !Number.isFinite(member.beta))
      ? t('workbench.properties.orientation.unavailable')
      : undefined

  return {
    memberId: member.id,
    member,
    frame,
    beta,
    // 文档里的**当前**值（只读回显）。输入框是草稿；两者分开，用户能对照
    // "已保存的是什么"与"我正在改成什么"。几何 / β 不可解释时显示 "—"，
    // 不拿 0° 冒充"当前就是 0"。
    betaDisplay: unavailable === undefined ? toDisplayAngle(beta) : '—',
    betaText: angleInputText(beta),
    local,
    localInputs:
      local === undefined
        ? undefined
        : {
            i: local.i.map((value) => millimetreInputText(value)),
            j: local.j.map((value) => millimetreInputText(value)),
          },
    // 按**当前输入**的局部系显示换算后的全局值；输入变化时由输入事件重写。
    globalPreview:
      local === undefined || frame === undefined
        ? undefined
        : {
            i: formatGlobalOffsetPreview(localOffsetToGlobal(local.i, frame)),
            j: formatGlobalOffsetPreview(localOffsetToGlobal(local.j, frame)),
          },
    unavailable,
    nonlinearWarning: nonlinear ? t('workbench.properties.orientation.nonlinear-warning') : undefined,
    // 只在"文档里已有非零偏心 + 当前反算与上次提交不一致"时出现（跨页面刷新无法
    // 保留上次提交值，这一点在报告里说明，不假装能检测历史编辑）。
    staleNote:
      member?.offsets !== undefined && hasNonzeroOffsets
        ? view?.ui?.orientationNote?.(member, view?.document?.guid) ?? undefined
        : undefined,
  }
}

/** `dl` 行：值可能是很长的字符串，右对齐交给宿主样式。 */
function renderRows(rows) {
  return h(
    'dl',
    // 第二列用 minmax(0,1fr)：默认的 `1fr` 其 min-width 是 auto（min-content），
    // 长串（来源串、局部轴三行）会把整张表撑出面板宽度，右边缘被裁掉。
    { class: 'bio-kv', style: 'grid-template-columns:auto minmax(0,1fr)' },
    ...rows.flatMap((item) => [h('dt', null, item.label), h('dd', null, item.value)]),
  )
}

export const SURFACE_BEHAVIOR_OPTIONS = ['shell', 'plate', 'membrane', 'none']

/** 把文档里的值收敛到可选项；未知值按缺省 shell（与 `surfaceBehaviorOf` 同义）。 */
function normalizeSurfaceBehavior(value) {
  return typeof value === 'string' && SURFACE_BEHAVIOR_OPTIONS.includes(value)
    ? value
    : 'shell'
}

/** 读取构件的面行为（缺省 / 未知 = shell，与服务端同义）；非面构件返回 undefined。 */
function memberSurfaceBehaviorOf(member) {
  if (!isSurfaceKind(member?.kind)) return undefined
  const surface = member?.surface
  return normalizeSurfaceBehavior(
    surface !== null && typeof surface === 'object' ? surface.behavior : undefined,
  )
}

/** 角点个数（非数组按 0；只用于区分三角面 / 四角面）。 */
function surfaceCornerCountOf(member) {
  return Array.isArray(member?.corners) ? member.corners.length : 0
}

/**
 * 本次分析是否走几何非线性（纯板 / 纯膜据此显示共旋单元类型）。
 *
 * **以工况类型为准**：派生按 `loadCases[].type` 选单元（nonlinear-static /
 * arc-length → 共旋版）。`analysisConfig.type` 是旧字段，可能缺省 / 与工况
 * 不一致；只作兜底，不能反过来盖过工况。
 */
function analysisIsNonlinear(view) {
  const cases = Array.isArray(view?.document?.loadCases) ? view.document.loadCases : []
  if (cases.some((loadCase) => loadCase?.type === 'nonlinear-static' || loadCase?.type === 'arc-length')) {
    return true
  }
  const type = view?.document?.analysisConfig?.type
  return type === 'nonlinear-static' || type === 'arc-length'
}

/**
 * 当前文档是否声明了**材料非线性**（P5.2b）：任一 nonlinear-static 工况的
 * `spec.nonlinearity === 'material'`。
 *
 * 它决定体块派生的是 `hex8-j2` 而不是 `hex8` / `hex8-tl`——属性面板必须如实显示
 * "这会派生成什么"，用户改完工况后能当场看到，而不是等求解报错。
 */
function analysisUsesMaterialNonlinearity(view) {
  const cases = Array.isArray(view?.document?.loadCases) ? view.document.loadCases : []
  return cases.some(
    (loadCase) =>
      loadCase?.type === 'nonlinear-static' && loadCase?.spec?.nonlinearity === 'material',
  )
}

/**
 * 体块在当前文档下会派生的单元类型。
 *
 * 8 顶点：材料非线性 → `hex8_j2`；几何非线性 → `hex8-tl`；否则线性 `hex8`。
 * 4 顶点只有 `tet4`（两种非线性都会在派生期显式拒绝，面板仍显示 `tet4`）。
 * 与派生选型同一口径；浏览器面板不 import 服务端 TS 包，所以这里是镜像。
 */
function solidElementTypeForView(member, view) {
  const base = solidElementTypeOf(member)
  if (base !== 'hex8') return base
  if (analysisUsesMaterialNonlinearity(view)) return 'hex8_j2'
  if (analysisIsNonlinear(view)) return 'hex8-tl'
  return base
}

/**
 * 面行为编辑块的数据（纯函数）：只有单选的**面**才有。
 *
 * 锁定态也返回（渲染层禁用并给可操作原因），与释放 / 细分段数同一语义：
 * 藏起来会让用户以为功能缺失。
 *
 * `serverError` 只取**指向本构件**的派生原文（`derive.ts` 的文案以
 * `构件 {id} ` 开头）：同一份文档里别的构件也可能让派生失败，不能把别人的
 * 原因说成这个面行为的。P4/P5 接通后这里会自动变回 `undefined`，
 * 界面不需要再改一句硬编码文案。
 */
export function buildSurfaceBehaviorEdit(view, member) {
  if (!isSurfaceKind(member?.kind)) return undefined
  const memberId = finiteNumber(member.id)
  const derivationError =
    typeof view?.derivationError === 'string' && view.derivationError.length > 0
      ? view.derivationError
      : undefined
  const serverError =
    derivationError !== undefined &&
    memberId !== undefined &&
    derivationError.includes(`构件 ${String(memberId)} `)
      ? derivationError
      : undefined
  const corners = Array.isArray(member?.corners) ? member.corners.length : 0
  const triangle = corners === 3
  const orientation = surfaceOrientationInfo(member)
  return {
    memberId,
    value: normalizeSurfaceBehavior(member?.surface?.behavior),
    // 倾斜面：纯板 / 纯膜的结点局部基由内核自动生成（P4.2），界面据此提示；
    // 三角形 / 坐标不合法时为 false（不编造朝向）。
    inclined: orientation?.inclined === true,
    locked: !canEditModel(view, 'property-apply'),
    // 三角面（P4.2b）：shell / plate / membrane 都合法（分别派生 shell3 /
    // plate3 / membrane3）；只有 `none`（只导荷）仍然拒绝——45° 屈服线按矩形
    // 四边推导，三角面没有对应规则。下拉里给一个"选了就报错"的选项不是"可编辑"，
    // 是把文档校验的错误提前变成一个更远的错误。服务端仍会兜底（ADR-0046）。
    options: triangle
      ? SURFACE_BEHAVIOR_OPTIONS.filter((behavior) => behavior !== 'none')
      : SURFACE_BEHAVIOR_OPTIONS,
    triangle,
    ...(serverError === undefined ? {} : { serverError }),
    ...(derivationError === undefined ? {} : { derivationError }),
  }
}

/**
 * 三角面的**只读几何**信息（P6.2）。
 *
 * 为什么只读：三角面的几何来自图纸（HATCH / 3DFACE / 闭合多段线的三角化），
 * 改它等于换一条轮廓——用户应回 CAD 改轮廓后重导，或等 P6.3 的面网格编辑器。
 * 这里显示角点坐标，是为了让"这块面到底建在哪"可核对（导入后的第一件事），
 * 而不是让用户在这里拖点。
 */
/**
 * 面的**朝向**信息（P4.2）：法向是否沿全局轴（轴对齐），供界面提示
 * 「倾斜面由内核自动生成结点局部基」。
 *
 * 与内核 / 派生层同一判据：四边形 `e3 = normalize((p3−p1)×(p4−p2))`、
 * 三角形 `e3 = normalize((p2−p1)×(p3−p1))`，非主分量 ≤ 1e-9 即轴对齐。
 * 3 / 4 角点且坐标合法时给出；三角面的板 / 膜同样由内核自动生成结点局部基
 * （P4.2b），所以倾斜提示必须覆盖三角形。
 */
/**
 * 面行为区块的只读说明（派生契约 / 倾斜 / 三角面 / 服务端原文）。
 *
 * 编辑已迁到「指定」页，但这些**判断依据**必须留在属性面板：用户看到
 * "只导荷"时要能确认它派生什么、倾斜面为什么允许、服务端为什么拒绝。
 * 文案只引用真实来源（`buildSurfaceBehaviorEdit` 的 serverError / inclined /
 * triangle），不在这里另造规则。
 */
function surfaceBehaviorNotices(edit) {
  if (edit.serverError !== undefined) {
    return [{ role: 'surface-behavior-server-detail', text: edit.serverError, error: true }]
  }
  if (edit.triangle === true) {
    const notices = [
      { role: 'surface-behavior-triangle', text: t('workbench.properties.surfaceBehavior.triangle'), error: false },
    ]
    if ((edit.value === 'plate' || edit.value === 'membrane') && edit.inclined === true) {
      notices.push({
        role: 'surface-behavior-inclined',
        text: t('workbench.properties.surfaceBehavior.inclined'),
        error: false,
      })
    }
    return notices
  }
  if (edit.value === 'plate' || edit.value === 'membrane') {
    const notices = [
      {
        role: 'surface-behavior-plate-membrane',
        text: t('workbench.properties.surfaceBehavior.plate-membrane'),
        error: false,
      },
    ]
    if (edit.inclined === true) {
      notices.push({
        role: 'surface-behavior-inclined',
        text: t('workbench.properties.surfaceBehavior.inclined'),
        error: false,
      })
    }
    return notices
  }
  if (edit.value === 'none') {
    return [
      {
        role: 'surface-behavior-load-only',
        text: t('workbench.properties.surfaceBehavior.load-only'),
        error: false,
      },
    ]
  }
  return [
    { role: 'surface-behavior-shell', text: t('workbench.properties.surfaceBehavior.shell'), error: false },
  ]
}

export function surfaceOrientationInfo(member) {
  if (!isSurfaceKind(member?.kind)) return undefined
  const corners = Array.isArray(member?.corners) ? member.corners : []
  if (corners.length !== 3 && corners.length !== 4) return undefined
  const points = []
  for (const corner of corners) {
    if (!Array.isArray(corner) || corner.length !== 3) return undefined
    if (!corner.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      return undefined
    }
    points.push(corner)
  }
  const [p1, p2, p3, p4] = points
  const d1 =
    corners.length === 3
      ? [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]]
      : [p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]]
  const d2 =
    corners.length === 3
      ? [p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]]
      : [p4[0] - p2[0], p4[1] - p2[1], p4[2] - p2[2]]
  const normal = [
    d1[1] * d2[2] - d1[2] * d2[1],
    d1[2] * d2[0] - d1[0] * d2[2],
    d1[0] * d2[1] - d1[1] * d2[0],
  ]
  const length = Math.hypot(normal[0], normal[1], normal[2])
  if (!Number.isFinite(length) || length <= 0) return undefined
  const e3 = normal.map((value) => value / length)
  const tolerance = 1e-9
  const axisAligned = [0, 1, 2].some((axis) => {
    if (Math.abs(e3[axis]) < 1 - tolerance) return false
    return [0, 1, 2].every(
      (other) => other === axis || Math.abs(e3[other]) <= tolerance,
    )
  })
  return {
    inclined: !axisAligned,
    normal: e3,
  }
}

export function buildSurfaceGeometryInfo(member) {
  if (!isSurfaceKind(member?.kind)) return undefined
  const corners = Array.isArray(member?.corners) ? member.corners : []
  const points = corners.map((corner) =>
    Array.isArray(corner)
      ? corner.map((value) => (Number.isFinite(value) ? String(value) : '?')).join(', ')
      : '?',
  )
  return {
    cornerCount: corners.length,
    triangle: corners.length === 3,
    points,
    locked: true,
    lockedReason: t('workbench.properties.surfaceGeometry.readonly'),
  }
}

/* ───────────── 面厚度（SectionDef.params.thickness）就地编辑 ───────────── */

/**
 * 定义编辑端点（与服务端 `POST /api/struct/definitions/section` 同一入口）。
 *
 * 厚度属于**截面定义**而不是构件：同一块板引用同一个截面时，改厚度是"改这条
 * 定义"，所有引用它的面一起变。所以这里走定义端点（可撤销、发文档事件、
 * 与求解互斥与定义对话框完全一样），而不是构件编辑端点。
 */
export const SECTION_DEFINITION_ENDPOINT = '/api/struct/definitions/surface-section'

/**
 * 面构件厚度编辑块的数据（纯函数）。
 *
 * 只有**面构件**（`kind: 'surface'`）才有这一块：厚度是面的刚度参数，框架
 * 构件没有它。数据分三种状态：
 *  - 引用的截面是面截面（显式 `kind: 'surface'`，或旧文档只带 thickness）→
 *    可编辑（`editable: true`），就地改厚度；
 *  - 引用的截面是框架截面（有 b×h）或没有厚度 → 显示 `—` 并**说明去哪改**
 *    （定义对话框），而不是静默禁用；
 *  - 模型锁定 → 可编辑但禁用，原因走 `blockedNotice`（与释放/细分段数同一语义）。
 *
 * `value` 是**米**（文档层 SI），界面按 mm 显示/输入。
 */
export function buildSurfaceThicknessEdit(view, member, section) {
  if (!isSurfaceKind(member?.kind)) return undefined
  const memberId = finiteNumber(member.id)
  const sectionId = finiteNumber(section?.id)
  const thickness = surfaceSectionThickness(section)
  const editable = sectionId !== undefined && isSurfaceSectionDefinition(section)
  const locked = !canEditModel(view, 'property-apply')
  let reason
  if (sectionId === undefined) {
    reason = t('workbench.properties.thickness.section-missing')
  } else if (!editable) {
    reason = t('workbench.properties.thickness.not-surface')
  } else if (locked) {
    reason = blockedNotice('property-apply')
  }
  return {
    memberId,
    sectionId,
    sectionName: typeof section?.name === 'string' ? section.name : `#${String(sectionId ?? '?')}`,
    sectionShape: typeof section?.shape === 'string' ? section.shape : 'rect',
    sectionParams:
      section?.params !== null && typeof section?.params === 'object' ? section.params : {},
    value: thickness,
    editable,
    locked,
    ...(reason === undefined ? {} : { reason }),
  }
}

/**
 * `POST /api/struct/definitions/section { action:'update', id, section:{...} }`。
 *
 * 请求体保留截面的名字 / 形状 / 其它参数，只替换 `thickness`；并显式带
 * `kind: 'surface'`：
 *  - 对已是面截面的定义，这是"保留原值"；
 *  - 对旧文档里"只带 thickness 的截面"，这是把它**显式标成**面截面——否则
 *    服务端按"未提交 = 保留"拿不到 kind，就退回框架截面的参数校验（要求 b/h），
 *    一次改厚度会被拒。本任务正是要让这类旧截面可保存。
 */
export async function submitSectionThickness(view, edit, thicknessMetres) {
  if (edit === undefined || edit === null) {
    return { ok: false, issues: [], error: { code: 'thickness-missing', message: t('workbench.properties.thickness.invalid') } }
  }
  if (!canEditModel(view, 'property-apply')) {
    return {
      ok: false,
      issues: [],
      error: { code: 'model-locked', message: blockedNotice('property-apply') },
    }
  }
  if (
    typeof thicknessMetres !== 'number' ||
    !Number.isFinite(thicknessMetres) ||
    thicknessMetres <= 0
  ) {
    return {
      ok: false,
      issues: [],
      error: { code: 'section-thickness-invalid', message: t('workbench.properties.thickness.invalid') },
    }
  }
  const fetchImpl = typeof view?.api?.fetch === 'function' ? view.api.fetch : globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      issues: [],
      error: { code: 'fetch-unavailable', message: t('workbench.properties.thickness.no-fetch') },
    }
  }
  const fetchPayload = {
    action: 'update',
    id: edit.sectionId,
    // 面截面资源只认 name + params.thickness（ADR-0045）：不再写 kind / shape。
    section: {
      name: edit.sectionName,
      params: { thickness: thicknessMetres },
    },
  }
  let response
  try {
    response = await fetchImpl(SECTION_DEFINITION_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(fetchPayload),
    })
  } catch (error) {
    return {
      ok: false,
      issues: [],
      error: {
        code: 'network-error',
        message: t('workbench.properties.thickness.network-error', {
          message: error instanceof Error ? error.message : String(error),
        }),
      },
    }
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok || payload?.ok === false) {
    const issues = Array.isArray(payload?.issues) ? payload.issues : []
    const message =
      (typeof payload?.error?.message === 'string' ? payload.error.message : '') ||
      issues
        .map((candidate) => (typeof candidate?.message === 'string' ? candidate.message : ''))
        .filter((text) => text !== '')
        .join('\n') ||
      t('workbench.properties.thickness.http-error', { status: String(response.status) })
    return {
      ok: false,
      issues,
      error: {
        code:
          typeof payload?.error?.code === 'string'
            ? payload.error.code
            : typeof issues[0]?.code === 'string'
              ? issues[0].code
              : 'http-error',
        message,
      },
    }
  }
  return { ok: true, payload }
}

/**
 * `POST /api/struct/members { action:'update', id, member:{ surface:{ behavior } } }`。
 *
 * 与 β / 偏心 / 释放 / 细分段数走**同一个**编辑命令（撤销、文档事件、与求解
 * 互斥都在服务端 `edit()` 那一侧）。`shell` 由服务端规范化成"删除字段"，
 * 客户端照常发送，不自己决定文档里要不要留键。
 */
export async function submitMemberSurfaceBehavior(view, memberId, behavior) {
  if (!canEditModel(view, 'property-apply')) {
    return {
      ok: false,
      issues: [],
      error: { code: 'model-locked', message: blockedNotice('property-apply') },
    }
  }
  if (!SURFACE_BEHAVIOR_OPTIONS.includes(behavior)) {
    return {
      ok: false,
      issues: [],
      error: {
        code: 'surface-behavior-invalid',
        message: t('workbench.properties.surfaceBehavior.invalid'),
      },
    }
  }
  const fetchImpl = typeof view?.api?.fetch === 'function' ? view.api.fetch : globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      issues: [],
      error: { code: 'fetch-unavailable', message: t('workbench.properties.surfaceBehavior.no-fetch') },
    }
  }
  let response
  try {
    response = await fetchImpl(MEMBER_ORIENTATION_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'update', id: memberId, member: { surface: { behavior } } }),
    })
  } catch (error) {
    return {
      ok: false,
      issues: [],
      error: {
        code: 'network-error',
        message: t('workbench.properties.surfaceBehavior.network-error', {
          message: error instanceof Error ? error.message : String(error),
        }),
      },
    }
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok || payload?.ok === false) {
    const issues = Array.isArray(payload?.issues) ? payload.issues : []
    const message =
      issues
        .map((candidate) => (typeof candidate?.message === 'string' ? candidate.message : ''))
        .filter((text) => text !== '')
        .join('\n') ||
      t('workbench.properties.surfaceBehavior.http-error', { status: String(response.status) })
    return {
      ok: false,
      issues,
      error: {
        code: typeof issues[0]?.code === 'string' ? issues[0].code : 'http-error',
        message,
      },
    }
  }
  return { ok: true, payload }
}

/** 属性面板「选择颜色…」：打开编组颜色对话框（写文档走服务端编组命令）。 */
function requestGroupColor(view, group) {
  if (!canEditModel(view, 'dialog-save')) {
    notifyBlocked(view, 'dialog-save')
    return false
  }
  if (typeof view?.source?.saveGroup !== 'function') {
    view?.api?.notify?.(t('workbench.group.save-unavailable'), 'error')
    return false
  }
  openGroupColorDialog(view.api, {
    source: view.source,
    group,
    color: group?.attributes?.color,
    onSaved: () => view?.refresh?.(),
  })
  return true
}

/** 属性面板「按组赋值…」：锁 / 数据源检查后打开对话框（写文档走服务端事务）。 */
function requestGroupBatchAssign(view, group) {
  if (!canEditModel(view, 'dialog-save')) {
    notifyBlocked(view, 'dialog-save')
    return false
  }
  if (typeof view?.source?.batchAssignGroup !== 'function') {
    view?.api?.notify?.(t('workbench.group.batch-unavailable'), 'error')
    return false
  }
  void openGroupBatchAssignDialog(view.api, {
    source: view.source,
    document: view.document,
    group,
    onSaved: () => view?.refresh?.(),
  })
  return true
}

/** 锁定提示（属性面板不单独造文案，与命令/树共用 `blockedNotice`）。 */
function notifyBlocked(view, action) {
  try {
    view?.api?.notify?.(blockedNotice(action), 'info')
  } catch {
    // 通知条不可用：返回值已经告诉调用方"没做"。
  }
}

export function buildProperties(view) {
  const document = view?.document
  if (document === null || document === undefined) {
    return {
      empty: true,
      message: view?.documentError ?? t('workbench.properties.no-document'),
      title: t('workbench.properties.title'),
      rows: [],
    }
  }

  const selection = view?.selection
  // 多选（框选 / Shift 追加）：显示摘要而不是"只当第一根"。
  // 编组选中是例外：点编组行会同时选中 N 个成员（画布高亮），但属性面板要回答
  // "这个编组是什么"，而不是"N 根构件"——否则点击编组永远看不到组信息。
  const selectionSet = view?.selectionSet
  const multiMembers = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  const multiNodes = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
  if (selection?.kind !== 'group' && multiMembers.length + multiNodes.length > 1) {
    return buildMultiSelectionProperties(
      document,
      {
        members: multiMembers,
        nodes: multiNodes,
      },
      view,
    )
  }

  if (selection === null || selection === undefined) {
    return {
      empty: false,
      message: t('workbench.properties.no-selection'),
      title: t('workbench.properties.title'),
      rows: [],
    }
  }

  const kind = selection.kind
  const id = finiteNumber(selection.id)

  if (kind === 'member') {
    const member = findDocumentById(document, 'members', id)
    if (member === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.member-missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }

    const section = findMemberSectionDefinition(document, member)
    const material = findDocumentById(document, 'materials', member.materialId)
    const isSolid = member?.kind === 'solid'
    const rows = [
      row(t('workbench.entity'), t('workbench.entity-member', { id: String(member.id) })),
      row(
        t('workbench.name'),
        typeof member.name === 'string' && member.name.length > 0 ? member.name : '—',
      ),
      row(t('workbench.kind'), memberKindLabel(member)),
    ]

    // 体块：单元类型由顶点数决定（4 → tet4、8 → hex8），把"这会派生成什么"
    // 与顶点数放在属性最前面。顶点坐标只读、按文档顺序给全（落在"更多属性"
    // 折叠区，8 个顶点不会把高频项挤出 240px 的分区体）。
    if (isSolid) {
      const vertexCount = solidVertexCount(member)
      const elementType = solidElementTypeForView(member, view)
      rows.push(row(t('workbench.properties.solid.element'), elementType ?? '—'))
      rows.push(row(t('workbench.properties.solid.vertices'), String(vertexCount)))
      const vertices = asArray(member.vertices)
      for (let index = 0; index < vertices.length; index += 1) {
        rows.push(
          row(
            t('workbench.properties.solid.vertex', { index: String(index + 1) }),
            toDisplayPoint(vertices[index]),
          ),
        )
      }
    }

    // 面构件：单元类型由**面行为 + 分析类型**决定（P4.1 / P4.2）。把"这会派生成
    // 什么"直接写在属性里：用户改行为 / 改分析类型后能当场看到结果，而不是等
    // 求解报错。倾斜面不改变类型（线性版 / 共旋版都支持任意平面）。
    if (member?.kind === 'surface') {
      const nonlinear = analysisIsNonlinear(view)
      // 三角面（P4.2b）：板 / 膜也有 3 结点版本（plate3 / membrane3 与共旋版）。
      const triangle = surfaceCornerCountOf(member) === 3
      let elementType
      switch (memberSurfaceBehaviorOf(member)) {
        case 'none':
          elementType = t('workbench.properties.member.element-load-only')
          break
        case 'plate':
          elementType = triangle
            ? nonlinear
              ? 'plate3-corotational'
              : 'plate3'
            : nonlinear
              ? 'plate4-corotational'
              : 'plate4'
          break
        case 'membrane':
          elementType = triangle
            ? nonlinear
              ? 'membrane3-corotational'
              : 'membrane3'
            : nonlinear
              ? 'membrane4-corotational'
              : 'membrane4'
          break
        default:
          elementType = triangle ? 'shell3' : nonlinear ? 'shell4-corotational' : 'shell4'
      }
      rows.push(row(t('workbench.properties.solid.element'), elementType))
    }

    // NaN/Infinity 的引用 id 与"没填"同义：显示"未指定"，不显示 #NaN。
    const sectionId = finiteNumber(member.sectionId)
    const materialId = finiteNumber(member.materialId)
    // 体块不引用截面：刚度只由材料（E / ν / density）与 vertices 决定。显示
    // "未指定"会让人以为补一个截面就能改刚度，所以显式写"不适用"。
    if (isSolid) {
      rows.push(row(t('workbench.section'), t('workbench.properties.solid.section-na')))
    } else if (sectionId === undefined) {
      rows.push(row(t('workbench.section'), t('workbench.unspecified')))
    } else if (section === undefined) {
      rows.push(row(t('workbench.section'), `#${String(sectionId)}${t('workbench.not-in-document')}`))
    } else {
      rows.push(
        row(
          t('workbench.section'),
          `${String(section.name ?? t('workbench.unnamed-section'))} #${String(section.id)}`,
        ),
      )
      rows.push(row(t('workbench.dimensions'), sectionDimensions(section)))
      rows.push(row(t('workbench.section-source'), formatOrigin(section.origin)))
    }

    // 面构件：所引用截面的**厚度**单独一行。厚度是参与刚度的量（壳只用 E/ν/t），
    // 而"截面"行只是定义身份；用户在属性面板里要找的是这个数。不可编辑时
    // （引用框架截面 / 锁定）行仍显示，并在下面的编辑块里给出去哪改的原因。
    const surfaceThicknessEdit = buildSurfaceThicknessEdit(view, member, section)
    if (surfaceThicknessEdit !== undefined) {
      rows.push(
        row(
          t('workbench.properties.thickness'),
          surfaceThicknessEdit.value === undefined
            ? '—'
            : `${millimetreText(surfaceThicknessEdit.value)} mm`,
        ),
      )
    }

    if (materialId === undefined) {
      rows.push(row(t('workbench.material'), t('workbench.unspecified')))
    } else if (material === undefined) {
      rows.push(
        row(t('workbench.material'), `#${String(materialId)}${t('workbench.not-in-document')}`),
      )
    } else {
      rows.push(
        row(
          t('workbench.material'),
          `${String(material.name ?? t('workbench.unnamed-material'))} #${String(material.id)}`,
        ),
      )
      rows.push(row(t('workbench.elastic-modulus'), toDisplayModulus(material.E)))
      rows.push(row(t('workbench.density'), toDisplayDensity(material.density)))
      rows.push(row(t('workbench.material-source'), formatOrigin(material.origin)))
    }

    // 设计稿 01 的五个高频项：截面 / 材料 / β / 偏心 / 行为。
    // 释放（releases）当前**没有文档字段**（见 `DocumentMember` 注释：随 T4 落地），
    // 所以这里不显示"释放"这一行——显示"两端固接"会把"文档里没有这个字段"
    // 说成一个已知事实。
    //
    // β / 偏心：杆件行内可编辑（局部坐标，mm / 度）；板 / 墙**不出现**这两行
    // ——schema 对它们报 `member-*-on-shell`，显示一个永远不能保存的输入框
    // 比不显示更糟。
    const orientation = buildMemberOrientation(view, member)
    if (orientation !== undefined) {
      rows.push({
        label: 'β',
        value:
          orientation.unavailable === undefined
            ? toDisplayAngle(
                typeof member.beta === 'number' && Number.isFinite(member.beta) ? member.beta : 0,
              )
            : '—',
      })
      rows.push({
        label: t('workbench.offset'),
        value:
          orientation.unavailable === undefined && orientation.local !== undefined
            ? formatLocalOffsets(orientation.local)
            : '—',
      })
    }
    // 面的刚度行为：只对面显示，缺省 shell 也显式给出，便于用户区分
    // "壳"与"只导荷"。可编辑下拉由 `surfaceBehaviorEdit`（见渲染层）。
    if (isSurfaceKind(member?.kind)) {
      const behavior = member.surface?.behavior
      rows.push(
        row(
          t('workbench.surfaceBehavior'),
          labelFor(SURFACE_BEHAVIOR_LABELS, normalizeSurfaceBehavior(behavior)),
        ),
      )
    }
    // 构件级细分段数：只对 frame 出现（面 / 体块没有"沿杆长"，见
    // `buildMemberSegmentsEdit`）。缺省 1 也显式显示，让用户知道它没被细分过。
    const segmentsEdit = buildMemberSegmentsEdit(view, member)
    if (segmentsEdit !== undefined) {
      rows.push(
        row(
          t('workbench.properties.segments'),
          t('workbench.properties.segments.unit', { count: String(segmentsEdit.value) }),
        ),
      )
    }
    // 端部释放只读回显：属性面板不再有复选框，值仍必须看得到（用户改之前
    // 先要确认现在是什么）。编辑在「指定 → 框架 → 端部释放…」。
    if (isFrameMemberKind(member.kind)) {
      rows.push(row(t('workbench.properties.releases'), formatMemberReleases(member)))
    }

    // 紧凑形态的高频项：类型必须第一眼可见（术语 P2 的验收点）；细分段数 /
    // 面行为各有独立编辑区块，不再重复占一行。
    const highLabels = [
      t('workbench.kind'),
      t('workbench.properties.solid.element'),
      t('workbench.properties.solid.vertices'),
      t('workbench.section'),
      // 面构件的厚度是参与刚度的量，必须首屏可见（与截面 / 材料同级），
      // 不能收进"更多属性"——那等于把面最常改的参数藏起来。
      t('workbench.properties.thickness'),
      t('workbench.material'),
      'β',
      t('workbench.offset'),
    ]
    const highRows = highLabels
      .map((label) => rows.find((item) => item.label === label))
      .filter((item) => item !== undefined)
    const moreRows = rows.filter((item) => !highLabels.includes(item.label))

    // 三角面的几何只读块（P6.2）：显示角点坐标 + 说明"几何编辑归 P6.3"。
    // 四角面保持原有行为（没有额外的只读块）。
    const surfaceBehaviorEdit = buildSurfaceBehaviorEdit(view, member)
    const surfaceNotes =
      surfaceBehaviorEdit === undefined
        ? undefined
        : surfaceBehaviorNotices(surfaceBehaviorEdit).map((notice) => notice.text)
    const surfaceGeometry = buildSurfaceGeometryInfo(member)
    // 体块的能力边界与连接假定：UI 必须写清"实体无转动自由度、共结点是铰接"，
    // 不能让用户按刚接假定读结果。诊断来自同一份 documentIssues（服务端原文
    // 逐字显示，code 经 solid-diagnostics 映射成人话）——不再从派生错误字符串
    // 里"投射"某一行，那条路径只覆盖一次求解、刷新就消失。
    const solidNotes = isSolid
      ? [
          t('workbench.properties.solid.hinged'),
          ...(analysisUsesMaterialNonlinearity(view)
            ? [t('workbench.properties.solid.material-nonlinear')]
            : []),
          t('workbench.properties.solid.boundary'),
          t('workbench.properties.solid.vertices-hint'),
        ]
      : undefined
    // 文档校验（subject）与派生 warning（member）两个口径都要收：模型级的
    // solid-rotational-dof-auto-constrained 只在 warnings 里，且没有构件归属。
    const solidIssues = isSolid
      ? solidIssuesFrom(view?.documentIssues, view?.warnings, member.id)
      : undefined

    const memberName =
      typeof member.name === 'string' && member.name.length > 0 ? ` · ${member.name}` : ''
    return {
      empty: false,
      message: '',
      // 紧凑形态隐藏了"实体"行，标题必须自己带上编号：否则用户看不出选的是哪根。
      // 体块标题写「体块 #id」：紧凑形态隐藏了"实体"行，标题必须自己说清种类，
      // 否则用户只看到「构件 #1」、还得再找"种类"行。
      title:
        (isSolid
          ? t('workbench.solid-title', { id: String(member.id) })
          : t('workbench.member-title', { id: String(member.id) })) + memberName,
      rows,
      highRows,
      moreRows,
      guidance: true,
      // 只读数据也带上：对话框 / 测试要按同一口径读"当前值 / 选项 / 服务端原文"，
      // 但它们不参与渲染、也没有任何提交路径。
      ...(surfaceBehaviorEdit === undefined ? {} : { surfaceBehaviorEdit }),
      ...(surfaceThicknessEdit === undefined ? {} : { surfaceThicknessEdit }),
      ...(surfaceNotes === undefined ? {} : { surfaceNotes }),
      ...(surfaceGeometry === undefined || surfaceGeometry.triangle !== true
        ? {}
        : { surfaceGeometry }),
      ...(solidNotes === undefined ? {} : { solidNotes }),
      ...(solidIssues === undefined ? {} : { solidIssues }),
    }
  }

  if (kind === 'node') {
    const { nodes } = derivedNodesOf(document)
    const node = findNode(nodes, id)
    if (node === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.node-missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }
    const connected = node.memberIds
      .map((memberId) => findDocumentById(document, 'members', memberId))
      .filter((item) => item !== undefined)
    const rows = [
      row(t('workbench.entity'), t('workbench.entity-node', { id: String(node.id) })),
      row(t('workbench.coordinates'), `${toDisplayPoint(node.point)} m`),
      row(t('workbench.node-members'), t('workbench.count-roots', { count: node.memberIds.length })),
      row(t('workbench.node-supports'), t('workbench.count-items', { count: node.supportIds.length })),
      ...(node.linkIds.length === 0
        ? []
        : [row(t('workbench.node-links'), t('workbench.count-items', { count: node.linkIds.length }))]),
      ...(connected.length === 0
        ? []
        : [
            row(
              t('workbench.properties.connected-members'),
              connected
                .map((member) =>
                  t('workbench.properties.member-item', {
                    id: String(member.id),
                    kind: memberKindLabel(member),
                  }),
                )
                .join(t('workbench.list-separator')),
            ),
          ]),
    ]
    return {
      empty: false,
      message: '',
      title: t('workbench.node-title', { id: String(node.id) }),
      rows,
      highRows: rows.filter((item) =>
        [t('workbench.coordinates'), t('workbench.node-members'), t('workbench.node-supports')].includes(
          item.label,
        ),
      ),
      moreRows: rows.filter(
        (item) =>
          ![t('workbench.coordinates'), t('workbench.node-members'), t('workbench.node-supports')].includes(
            item.label,
          ),
      ),
    }
  }

  if (kind === 'support') {
    const support = findDocumentById(document, 'supports', id)
    if (support === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.support-missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }
    const target = support.target
    const targetText =
      target !== undefined && finiteNumber(target.member) !== undefined
        ? t('workbench.tree.support-target', {
            member: String(finiteNumber(target.member)),
            end: String(target.end),
          })
        : t('workbench.tree.support-target-missing')
    const preset = typeof support.preset === 'string' ? support.preset : undefined
    // 文档层的 preset 是唯一真相；掩码缺省 = 由预设解析（与派生同一条映射）。
    // `custom` 没有默认掩码，所以掩码只能取显式 `fixed`（缺失时校验器报错）。
    const mask = supportFixedMaskOf(support)
    const springDofs = supportSpringDofNamesOf(support)
    const rows = [
      row(t('workbench.entity'), t('workbench.entity-support', { id: String(support.id) })),
      row(t('workbench.properties.support.target'), targetText),
      row(t('workbench.properties.support.preset'), labelFor(SUPPORT_PRESET_LABELS, preset)),
      row(t('workbench.properties.support.dofs'), formatSupportDofs(mask)),
    ]
    if (springDofs.length > 0) {
      rows.push(row(t('workbench.properties.support.spring-dofs'), springDofs.join(' ')))
    }
    if (support.springs !== undefined) {
      rows.push(row(t('workbench.properties.support.springs'), formatSixDof(support.springs)))
    }
    if (support.settlement !== undefined) {
      rows.push(row(t('workbench.properties.support.settlement'), formatSixDof(support.settlement)))
    }
    // 局部坐标轴只读回显：跟随全局时写明，自定义时逐行给出三行局部基。
    // 编辑在「指定 → 节点 → 节点局部轴…」（写文档仍在同一端点）。
    const axes = buildSupportAxes(support)
    rows.push(
      row(
        t('workbench.properties.axes'),
        axes.currentRows.length === 0
          ? t('workbench.properties.axes.none')
          : `${axes.currentLabel}  ${axes.currentRows.join(' / ')}`,
      ),
    )
    return {
      empty: false,
      message: '',
      title: t('workbench.properties.support-title', { id: String(support.id) }),
      rows,
      guidance: true,
    }
  }

  if (kind === 'section') {
    const section = findSectionDefinitionById(document, id)
    if (section === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.section-missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }
    return {
      empty: false,
      message: '',
      title: t('workbench.section-title', { name: String(section.name ?? `#${section.id}`) }),
      rows: [
        row(t('workbench.entity'), t('workbench.entity-section', { id: String(section.id) })),
        row(t('workbench.name'), String(section.name ?? '—')),
        row(t('workbench.shape'), String(section.shape ?? t('workbench.unknown-shape'))),
        row(t('workbench.dimensions'), sectionDimensions(section)),
        row(t('workbench.source'), formatOrigin(section.origin)),
      ],
    }
  }

  if (kind === 'material') {
    const material = findDocumentById(document, 'materials', id)
    if (material === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.material-missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }
    const nu = finiteNumber(material.nu)
    const alphaT = finiteNumber(material.alphaT)
    return {
      empty: false,
      message: '',
      title: t('workbench.material-title', { name: String(material.name ?? `#${material.id}`) }),
      rows: [
        row(t('workbench.entity'), t('workbench.entity-material', { id: String(material.id) })),
        row(t('workbench.name'), String(material.name ?? '—')),
        row(t('workbench.kind'), labelFor(MATERIAL_KIND_LABELS, material.kind)),
        row(t('workbench.elastic-modulus'), toDisplayModulus(material.E)),
        row(t('workbench.density'), toDisplayDensity(material.density)),
        row(t('workbench.poisson-ratio'), nu === undefined ? t('workbench.not-given') : String(nu)),
        row(
          t('workbench.thermal-expansion'),
          alphaT === undefined ? t('workbench.not-given') : `${alphaT} 1/K`,
        ),
        row(t('workbench.source'), formatOrigin(material.origin)),
      ],
    }
  }

  if (kind === 'link') {
    const link = findDocumentById(document, 'links', id)
    if (link === undefined) {
      return {
        empty: false,
        message: t('workbench.link.missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
        warnings: [],
      }
    }
    const positions = Array.isArray(link.positions) ? link.positions : []
    const name = typeof link.name === 'string' && link.name.length > 0 ? link.name : '—'
    const rows = [
      row(t('workbench.link.id'), `#${String(finiteNumber(link.id) ?? '?')}`),
      row(t('workbench.link.name'), name),
      row(t('workbench.link.endpoint1'), formatLinkPoint(positions[0])),
      row(t('workbench.link.endpoint2'), formatLinkPoint(positions[1])),
      ...linkStiffnessRows(link).map((spec) =>
        row(`${t(`workbench.link.${spec.kind}`)} ${spec.axis}`, spec.value),
      ),
    ]
    return {
      empty: false,
      message: '',
      title: `${linkTreeLabel(link)}${name === '—' ? '' : ` · ${name}`}`,
      rows,
      // 派生 warning **只读服务端快照**（`view.warnings`，来自
      // `/api/struct/state.warnings`），不按文档几何重算——悬空判定与
      // `derive.ts` 必须只有一份实现。`undefined` = 快照读不到：不展示，
      // 也不假装"没有悬空端点"。
      warnings: linkWarnings(view?.warnings, link.id),
      guidance: true,
    }
  }

  if (kind === 'rigid-link') {
    const rigidLink = findDocumentById(document, 'rigidLinks', id)
    if (rigidLink === undefined) {
      return {
        empty: false,
        message: t('workbench.rigid-link.missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
        warnings: [],
      }
    }
    const positions = Array.isArray(rigidLink.positions) ? rigidLink.positions : []
    const mask = effectiveRigidLinkMask(rigidLink, document)
    const name =
      typeof rigidLink.name === 'string' && rigidLink.name.length > 0 ? rigidLink.name : '—'
    const explicit = typeof rigidLink.dofs === 'number' && Number.isInteger(rigidLink.dofs)
    const rows = [
      row(t('workbench.rigid-link.id'), `#${String(finiteNumber(rigidLink.id) ?? '?')}`),
      row(t('workbench.rigid-link.name'), name),
      row(t('workbench.rigid-link.endpoint1'), formatRigidLinkPoint(positions[0])),
      row(t('workbench.rigid-link.endpoint2'), formatRigidLinkPoint(positions[1])),
      row(t('workbench.rigid-link.dofs'), rigidLinkDofSummary(mask)),
      row(
        t('workbench.rigid-link.source-of-mask'),
        explicit ? t('workbench.rigid-link.mask-explicit') : t('workbench.rigid-link.mask-auto'),
      ),
      row(t('workbench.rigid-link.analysis-scope'), t('workbench.rigid-link.analysis-scope-value')),
      // 能力边界必须可见：实体端没有转动刚度 → 绑了转动也不传弯矩。
      row(t('workbench.rigid-link.limitation'), t('workbench.rigid-link.scope-note')),
    ]
    return {
      empty: false,
      message: '',
      title: `${rigidLinkTreeLabel(rigidLink)}${name === '—' ? '' : ` · ${name}`}`,
      rows,
      warnings: rigidLinkWarnings(view?.warnings, rigidLink.id),
      editRigidLink: rigidLink,
    }
  }

  if (kind === 'group') {
    const group = findDocumentById(document, 'groups', id)
    if (group === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.group-missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }
    const attributes = group.attributes ?? {}
    const order = finiteNumber(group.order)
    if (group.membership === 'explicit') {
      // 通用编组（ADR-0035）：成员是用户显式选择集，面板只回答"组是什么、
      // 有谁、什么类型分布"。不出现「标高 / 层高」这类特化字段——通用层对
      // 分组零语义（ADR-0033 D1）。
      const members = asArray(document.members).filter(
        (member) =>
          Array.isArray(member?.groupIds) &&
          member.groupIds.some((groupId) => finiteNumber(groupId) === group.id),
      )
      const counts = { frame: 0, surface: 0, solid: 0 }
      for (const member of members) {
        if (member?.kind === 'frame' || member?.kind === 'surface' || member?.kind === 'solid') {
          counts[member.kind] += 1
        }
      }
      // 连接成员（P7.4）：与构件同构，挂在连接侧 groupIds。
      const links = asArray(document.links).filter(
        (link) =>
          Array.isArray(link?.groupIds) &&
          link.groupIds.some((groupId) => finiteNumber(groupId) === group.id),
      )
      // 节点成员（P7.4）：按坐标引用。悬空数 = 文档几何锚点 + 孤立结点里都找不到的
      // 条目数——与校验器 `group-node-ref-dangling` 同一口径，面板显示"其中 M 悬空"。
      const nodeRefs = Array.isArray(group.nodeRefs) ? group.nodeRefs : []
      const anchorKeys = new Set(
        derivedNodesOf(document).nodes.map((node) => nodeKey(node.point)),
      )
      for (const point of asArray(document.isolatedNodes)) {
        if (!Array.isArray(point) || point.length < 3) continue
        if (!point.every((value) => typeof value === 'number' && Number.isFinite(value))) continue
        anchorKeys.add(nodeKey([point[0], point[1], point[2]]))
      }
      let danglingNodes = 0
      for (const point of nodeRefs) {
        if (!Array.isArray(point) || point.length !== 3) {
          danglingNodes += 1
          continue
        }
        if (!point.every((value) => typeof value === 'number' && Number.isFinite(value))) {
          danglingNodes += 1
          continue
        }
        if (!anchorKeys.has(nodeKey([point[0], point[1], point[2]]))) danglingNodes += 1
      }
      const totalMembers = members.length + links.length + nodeRefs.length
      const note = typeof attributes['note'] === 'string' ? attributes['note'] : ''
      // 显示颜色（P7.3）：只影响显示；非法值读成"未设置"，报错责任在校验器 /
      // 颜色对话框（属性面板是只读的，不在这里替用户猜一个颜色）。
      const color = normalizeGroupColorInput(attributes['color'])
      return {
        empty: false,
        message: '',
        title: t('workbench.group-title', { name: String(group.name ?? `#${group.id}`) }),
        rows: [
          row(t('workbench.entity'), t('workbench.entity-group', { id: String(group.id) })),
          row(t('workbench.name'), String(group.name ?? '—')),
          row(t('workbench.group.membership'), t('workbench.group.membership-explicit')),
          row(t('workbench.group.member-count'), String(totalMembers)),
          row(
            t('workbench.group.member-kinds'),
            t('workbench.group.member-kinds-value', {
              frame: counts.frame,
              surface: counts.surface,
              solid: counts.solid,
              links: links.length,
              nodes: nodeRefs.length,
            }),
          ),
          row(
            t('workbench.group.node-count'),
            t('workbench.group.node-count-value', {
              count: nodeRefs.length,
              dangling: danglingNodes,
            }),
          ),
          row(t('workbench.group.color'), color === '' ? t('workbench.group.color-none') : color),
          ...(note === '' ? [] : [row(t('workbench.group.note'), note)]),
        ],
        // 面板里的两个入口：选颜色 / 按组赋值（写文档仍走服务端 edit()）。
        groupActions: { group, memberCount: totalMembers },
      }
    }
    return {
      empty: false,
      message: '',
      title: t('workbench.group-title', { name: String(group.name ?? `#${group.id}`) }),
      rows: [
        row(t('workbench.entity'), t('workbench.entity-group', { id: String(group.id) })),
        row(t('workbench.name'), String(group.name ?? '—')),
        // 分组种类与 attributes 的语义由声明它的特化解释：通用面板只原样显示，
        // 不内置「楼层 / 跨 / 面板 / 阵列」这类语义，也不按 kind 特判字段。
        row(t('workbench.kind'), String(group.kind ?? '—')),
        ...(order === undefined ? [] : [row(t('workbench.order'), String(order))]),
        row(t('workbench.properties.title'), JSON.stringify(attributes)),
      ],
    }
  }

  return {
    empty: false,
    message: t('workbench.properties.unknown-selection', { kind: String(kind) }),
    title: t('workbench.properties.title'),
    rows: [],
  }
}

/** 派生警告行：红框正文原样显示（例如 `link-dangling-endpoint`）。 */
const WARNING_STYLE =
  'margin:8px 0 0;padding:6px 8px;border:1px solid var(--bio-error);border-radius:4px;' +
  'background:var(--bio-row);color:var(--bio-error-text);font-size:11.5px;line-height:1.5;white-space:pre-wrap'

/** 「编辑刚度…」按钮（与对话框按钮同一视觉层级）。 */
const EDIT_LINK_STYLE =
  'margin:10px 0 0;height:26px;padding:0 12px;border:1px solid var(--bio-accent-border);border-radius:3px;' +
  'background:var(--bio-sel);color:var(--bio-accent-text);font:12px ui-sans-serif,system-ui,sans-serif;cursor:pointer'

/** "更多属性…" 展开后的提示：值可能来自很长的来源串，展开是用户明确动作。 */
const MORE_STYLE =
  'margin:8px 0 0;padding:4px 8px;border:1px dashed var(--bio-line);border-radius:5px;' +
  'color:var(--bio-muted);font-size:12px;text-align:center;cursor:pointer'

/** β / 偏心行内输入：窄、等宽数字，与面板其它数值列同一视觉密度。 */
const ORIENTATION_INPUT_STYLE =
  'width:44px;height:19px;margin:0 1px;padding:0 2px;border:1px solid var(--bio-line);border-radius:3px;' +
  'background:var(--bio-control-bg);color:var(--bio-text);font:11.5px ui-monospace,SFMono-Regular,Menlo,monospace;text-align:right'

/** 「保存」按钮：与「编辑刚度…」同一层级，但更紧凑（行内）。 */
const ORIENTATION_SAVE_STYLE =
  'height:22px;padding:0 10px;border:1px solid var(--bio-accent-border);border-radius:3px;' +
  'background:var(--bio-sel);color:var(--bio-accent-text);font:11.5px ui-sans-serif,system-ui,sans-serif;cursor:pointer'

const ORIENTATION_END_STYLE =
  'display:flex;align-items:center;gap:2px;margin:0;flex-wrap:wrap;' +
  'font:11.5px ui-sans-serif,system-ui,sans-serif;color:var(--bio-text-dim)'

const ORIENTATION_ACTIONS_STYLE =
  'display:flex;align-items:center;gap:4px;margin-top:2px;text-align:left'

const ORIENTATION_PREVIEW_STYLE =
  'display:block;margin:0 0 1px 14px;color:var(--bio-muted);font:10.5px ui-monospace,SFMono-Regular,Menlo,monospace;line-height:1.25;' +
  'white-space:normal;overflow-wrap:anywhere'

const ORIENTATION_CURRENT_STYLE =
  'margin-right:4px;color:var(--bio-text-dim);font:11.5px ui-monospace,SFMono-Regular,Menlo,monospace'

const ORIENTATION_HINT_STYLE =
  'margin:0 0 2px;color:var(--bio-muted);font-size:11px;line-height:1.35'

const ORIENTATION_WARNING_STYLE =
  'margin:4px 0 0;padding:4px 6px;border:1px solid var(--bio-warn-border);border-radius:3px;' +
  'background:var(--bio-row);color:var(--bio-warn);font-size:11px;line-height:1.5'

const ORIENTATION_NOTE_STYLE =
  'margin:4px 0 0;color:var(--bio-text-dim);font-size:11px;line-height:1.5'


/* ───────────────────── P2：bio-ui 原语渲染 ─────────────────────
 *
 * 面板的**数据层**（buildProperties / 各 build*Edit）与控制器完全复用；这一层
 * 只把"呈现"从内联样式的 vnode 换成 bio-ui 原语（经宿主 `api.ui` 注入）。
 *
 * ## 两条路径
 *
 *  - 宿主提供了 `api.ui`（13 个原语）且界面状态里有原语宿主 → 走本文件；
 *  - 旧宿主没有 `api.ui` → 退回原有 vnode 渲染（`renderProperties` 的旧分支），
 *    行为与视觉保持 P1b 之前的样子。**不半装配**：缺任何一个原语都整块退回。
 *
 * ## 为什么用"槽位 + 句柄"而不是直接替换 vnode
 *
 * 面板的挂载层（`panel.js`）每次状态变化都 `replaceChildren` 重建整棵树，这是
 * 既有约定，P2 不改它。原语是命令式句柄，塞不进 vnode；这里用一个占位
 * `<div class="bio-ui-slot">`，在 `ref` 里把原语的根节点挂进去：
 *
 *  - **cached**：按 key 缓存句柄，下一次重绘只 `update()`（节点身份不变）——
 *    属性行是 DOM 的大头，选择变化 / SSE 刷新时不再重建；
 *  - **ephemeral**：渲染时新建、下一次绘制前 `destroy()`。用于 β/偏心/细分/
 *    面行为/局部轴这些**控制器在渲染时新建**的编辑块：它们的监听器闭包捕获
 *    当次 `view`，缓存会让旧闭包活下来，因此宁可重建（与旧 DOM 行为一致）。
 *
 * ## 样式
 *
 * 原语自带 token 样式；面板只补少量自己的类（值列、状态行、紧凑行高），
 * 走宿主 `api.injectStylesOnce` 注入（与 P0 注入器同一机制），**不使用**
 * 内联样式、不新增 CSS 文件，也不写裸色值。
 */

/** 本层用到的原语；缺一个就整块退回旧 DOM。 */
const REQUIRED_PRIMITIVES = Object.freeze([
  'Button',
  'Card',
  'Checkbox',
  'Field',
  'FormRow',
  'Section',
  'Select',
  'StatusChip',
  'TextInput',
  'Toolbar',
])

/** 从面板视图里取原语集合；旧宿主返回 undefined。 */
function resolvePrimitiveUi(view) {
  const ui = view?.api?.ui
  if (ui === null || typeof ui !== 'object') return undefined
  for (const key of REQUIRED_PRIMITIVES) {
    if (typeof ui[key] !== 'function') return undefined
  }
  return ui
}

function destroyQuietly(instance) {
  try {
    instance?.destroy?.()
  } catch (error) {
    console.warn('[bio-workbench-client] primitive dispose failed (properties)', error)
  }
}

/**
 * 原语宿主（每次面板挂载一个，放进 `view.ui.primitives` 跨重绘保留）。
 *
 * `beginPaint()` 在每次渲染开始时调用：先销毁上一帧的临时句柄，再把上一帧
 * 没被触碰的缓存句柄清掉（缓存句柄在重绘时由 `mountCached` 重新标记 used）。
 */
export function createPrimitiveHost() {
  const cached = new Map()
  let ephemeral = []
  return {
    beginPaint() {
      for (const instance of ephemeral) destroyQuietly(instance)
      ephemeral = []
      for (const [key, entry] of cached) {
        if (entry.used !== true) {
          destroyQuietly(entry.instance)
          cached.delete(key)
        } else {
          entry.used = false
        }
      }
    },
    mountCached(key, build, apply, slot) {
      let entry = cached.get(key)
      if (entry === undefined) {
        entry = { instance: build(slot.ownerDocument), used: false }
        cached.set(key, entry)
      }
      entry.used = true
      apply?.(entry.instance)
      slot.append(entry.instance.element)
    },
    mountEphemeral(build, apply, slot) {
      const instance = build(slot.ownerDocument)
      apply?.(instance)
      ephemeral.push(instance)
      slot.append(instance.element)
    },
  }
}

/** 缓存槽位：`key` 相同则复用句柄，`apply` 每次绘制都会跑（只 update）。 */
function cachedSlot(host, key, build, apply) {
  return h('div', {
    class: 'bio-ui-slot',
    ref: (slot) => host.mountCached(key, build, apply, slot),
  })
}

/** 临时槽位：每次绘制新建，上一次的句柄在下一帧前销毁。 */
function ephemeralSlot(host, build, apply) {
  return h('div', {
    class: 'bio-ui-slot',
    ref: (slot) => host.mountEphemeral(build, apply, slot),
  })
}

/** 面板自己的少量样式（全部 token；不含裸色值、不新增 CSS 文件）。 */
const PROPERTIES_STYLES_ID = 'bio-workbench.properties'
const PROPERTIES_STYLES = `
.bio-properties .bio-ui-slot { min-width: 0; }
.bio-properties .bio-ui-section { gap: var(--bio-space-2); }
.bio-properties .bio-ui-section-head { gap: 2px; }
.bio-properties .bio-ui-section-title { font-size: var(--bio-font-md); }
.bio-properties .bio-ui-section-desc { font-size: var(--bio-font-xs); }
.bio-properties .bio-ui-form-row {
  min-height: 20px;
  padding: 0 2px;
  gap: var(--bio-space-2);
}
/* 面板密度沿用 P1b 的紧凑行高：属性面板在右栏只有约 240px 的可视高度，
   原语默认的 38px FormRow / 32px 输入会把“一屏能看几项”砍掉一半。 */
.bio-properties .bio-ui-field { gap: 1px; }
.bio-properties .bio-ui-field-label { font-size: var(--bio-font-xs); line-height: 1.2; }
.bio-properties .bio-ui-field-hint { font-size: 10px; line-height: 1.3; }
.bio-properties .bio-ui-input-control { height: 22px; font-size: var(--bio-font-xs); }
.bio-properties .bio-ui-select { height: 24px; font-size: var(--bio-font-xs); }
.bio-properties .bio-ui-checkbox { font-size: var(--bio-font-xs); gap: 3px; }
.bio-properties .bio-ui-checkbox-input { width: 14px; height: 14px; }
.bio-properties .bio-ui-btn--sm { height: 22px; padding: 0 var(--bio-space-2); }
.bio-properties .bio-ui-section { gap: var(--bio-space-1); }
.bio-properties .bio-ui-section-body { gap: var(--bio-space-1); }
.bio-properties .bio-ui-section-title { font-size: var(--bio-font-sm); }
.bio-properties .bio-ui-section-desc { font-size: 10px; line-height: 1.3; }
.bio-properties .bio-ui-form-row-label { color: var(--bio-muted); font-size: var(--bio-font-sm); }
.bio-properties .bio-ui-form-row-control { flex: 0 1 auto; }
.bio-properties-value {
  min-width: 0;
  text-align: right;
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.bio-properties-message,
.bio-properties-hint,
.bio-properties-more-title {
  margin: 2px 0 0;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}
.bio-properties-more-title { color: var(--bio-muted); margin-top: var(--bio-space-2); }
.bio-properties-status {
  margin: 2px 0 0;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  white-space: pre-wrap;
}
.bio-properties-status[data-tone="error"] { color: var(--bio-error-text); }
.bio-properties-status[hidden] { display: none; }
.bio-properties-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  flex-wrap: wrap;
  min-width: 0;
}
.bio-properties-row-label { color: var(--bio-muted); font-size: var(--bio-font-xs); }
.bio-properties-arrow { color: var(--bio-muted); font-size: var(--bio-font-xs); }
.bio-properties-input { flex: none; width: 8ch; }
.bio-properties-input.bio-ui-input .bio-ui-input-control {
  height: var(--bio-control-sm);
  font-size: var(--bio-font-xs);
  text-align: right;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-properties-input-wide { width: 13ch; }
.bio-properties-current {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-variant-numeric: tabular-nums;
}
.bio-properties-preview {
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow-wrap: anywhere;
}
.bio-properties-actions {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  flex-wrap: wrap;
  margin-top: var(--bio-space-1);
}
.bio-properties-checkboxes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px var(--bio-space-3);
}
.bio-properties-notice,
.bio-properties-warning-text {
  margin: 2px 0 0;
  color: var(--bio-warn);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.bio-properties-notice.is-error,
.bio-properties-warning-text.is-error { color: var(--bio-error-text); }
.bio-properties [data-tone="error"] { color: var(--bio-error-text); }
.bio-properties [data-tone="info"] { color: var(--bio-text-dim); }
.bio-properties [data-invalid="true"] { border-color: var(--bio-error); }
.bio-properties-warning { border-color: var(--bio-error); }
.bio-properties-warning .bio-ui-card-title { color: var(--bio-error-text); }
.bio-properties-warning .bio-ui-card-desc { color: var(--bio-error-text); }
.bio-properties-releases-table {
  width: 100%;
  border-collapse: collapse;
  margin-top: var(--bio-space-1);
  table-layout: fixed;
}
.bio-properties-releases-table th {
  padding: 2px 0;
  border-bottom: 1px solid var(--bio-line);
  color: var(--bio-muted);
  font-weight: 400;
  font-size: var(--bio-font-xs);
  text-align: center;
}
.bio-properties-releases-table td { padding: 1px 0; text-align: center; }
.bio-properties-releases-table td:first-child {
  padding-right: var(--bio-space-2);
  color: var(--bio-text);
  font-size: var(--bio-font-xs);
  text-align: left;
  white-space: nowrap;
}
.bio-properties-axes-current { color: var(--bio-text-dim); font-size: var(--bio-font-xs); line-height: 1.4; }
.bio-properties-more { width: 100%; }
.bio-properties-edit-link { margin-top: var(--bio-space-1); }
`

const styledDocuments = new WeakSet()

/** 懒注入面板样式；没有 `injectStylesOnce` 的宿主跳过（原语样式仍在）。 */
function ensurePropertiesStyles(view, doc) {
  if (doc === null || doc === undefined || styledDocuments.has(doc)) return
  const inject = view?.api?.injectStylesOnce
  // 面板可能先于 `store.setApi(api)` 挂载：拿不到注入器时不记账，等下一次
  // 带 facade 的重绘再注入（否则这份样式永远不会出现）。
  if (typeof inject !== 'function') return
  try {
    inject(PROPERTIES_STYLES_ID, PROPERTIES_STYLES, { doc })
    styledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] style injection failed (properties)', error)
  }
}

/** 建一个带类名/可选 dataset 的元素。 */
function spanLike(doc, tag, className, text) {
  const element = doc.createElement(tag)
  if (className !== '') element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/** 原语按钮 + 保留旧测试/自动化依赖的 `data-action`。 */
function createActionButton(ui, doc, options) {
  const button = ui.Button(
    {
      label: options.label,
      variant: options.variant ?? 'secondary',
      size: options.size ?? 'sm',
      ...(options.className === undefined ? {} : { className: options.className }),
      ...(options.title === undefined ? {} : { title: options.title }),
      onClick: options.onClick,
    },
    { doc },
  )
  if (options.action !== undefined) button.element.dataset.action = options.action
  return button
}

/** 普通只读行：FormRow(label 左、值右)，缓存后只 update 文本。 */
function buildValueRow(ui, doc) {
  const value = spanLike(doc, 'span', 'bio-properties-value')
  const formRow = ui.FormRow({ label: '', control: value }, { doc })
  return {
    element: formRow.element,
    update(label, text) {
      formRow.update({ label })
      if (value.textContent !== text) value.textContent = text
    },
    destroy() {
      formRow.destroy()
    },
  }
}

/** 面板头：Section（标题 + 选中实体标题/只读提示）。 */
function buildHeaderSection(ui, doc) {
  const section = ui.Section({ title: '', description: '' }, { doc })
  return {
    element: section.element,
    update(title, description) {
      section.update({ title, description })
    },
    destroy() {
      section.destroy()
    },
  }
}

/** 空态/告警卡：Card（标题 + 描述）。 */
function buildCardBlock(ui, doc, className) {
  const card = ui.Card({ title: '', description: '', padding: 'sm', className }, { doc })
  return {
    element: card.element,
    update(title, description) {
      card.update({ title, description })
    },
    destroy() {
      card.destroy()
    },
  }
}

/* ── β / 偏心（临时：控制器每次渲染新建，监听器闭包不能跨帧） ────── */
/**
 * 三角面的只读几何块（P6.2）。
 *
 * 只显示、不可编辑：三角面来自图纸三角化，改它是"换一条轮廓"（回 CAD 改后
 * 重导），不是属性面板该做的事；面网格编辑器归 P6.3。**不隐藏**这块，
 * 是因为导入后用户第一件要核对的事就是"这块面建在哪三个点上"。
 */
function renderSurfaceGeometryBlock(geometry) {
  const items = asArray(geometry?.points).map((point, index) =>
    h(
      'p',
      {
        class: 'bio-properties-geometry-point',
        style: NOTE_STYLE,
        dataset: { role: 'surface-geometry-point', index: String(index + 1) },
      },
      `${index + 1}: (${String(point)})`,
    ),
  )
  return h(
    'section',
    { class: 'bio-properties-surface-geometry', dataset: { role: 'surface-geometry' } },
    h('h4', { style: SUBHEADING_STYLE }, t('workbench.properties.surfaceGeometry.title')),
    h(
      'p',
      { style: NOTE_STYLE },
      t('workbench.properties.surfaceGeometry.shape', {
        count: String(geometry?.cornerCount ?? 0),
      }),
    ),
    ...items,
    h(
      'p',
      { style: NOTE_STYLE, dataset: { role: 'surface-geometry-readonly' } },
      String(geometry?.lockedReason ?? ''),
    ),
  )
}


/**
 * 「去『指定』修改」：属性面板唯一的编辑入口。
 *
 * 面板本身**不写文档**（没有输入框 / 保存按钮）；这里只切功能区选项卡，
 * 让用户到「指定」页按对象改属性。宿主没有功能区时给出可读说明，而不是
 * 让按钮点了没反应。
 */
export function gotoAssignTab(view) {
  const ribbon = view?.api?.shell?.ribbon
  if (ribbon !== null && typeof ribbon === 'object' && typeof ribbon.setActiveTab === 'function') {
    ribbon.setActiveTab('assign')
    return true
  }
  view?.api?.notify?.(t('workbench.properties.goto-assign-unavailable'), 'info')
  return false
}

/* ── 组合：原语版属性面板 ─────────────────────────────────── */

function renderPropertiesWithPrimitives(view, ui, host) {
  host.beginPaint()
  const properties = buildProperties(view)
  const highRows = properties.highRows
  const expanded = view?.ui?.moreExpanded === true
  const moreRows = properties.moreRows ?? []
  const visibleRows = highRows === undefined || highRows.length === 0 ? properties.rows : highRows
  const headerDescription =
    properties.title === t('workbench.properties.title')
      ? t('workbench.properties.readonly-hint')
      : properties.title
  const children = [
    cachedSlot(
      host,
      'header',
      (doc) => buildHeaderSection(ui, doc),
      (entry) => entry.update(t('workbench.properties.title'), headerDescription),
    ),
  ]

  // 只读引导：有可指定的对象时给出唯一的编辑入口（切到「指定」页）。
  if (properties.guidance === true) {
    children.push(
      cachedSlot(
        host,
        'goto-assign',
        (doc) =>
          createActionButton(ui, doc, {
            label: t('workbench.properties.goto-assign'),
            action: 'goto-assign',
            variant: 'secondary',
            onClick: () => {},
          }),
        (entry) => entry.update({ onClick: () => gotoAssignTab(view) }),
      ),
    )
  }

  // 空态：Card（标题 + 因原因）；不再是一行灰色说明。
  if (properties.rows.length === 0 && properties.message !== '') {
    children.push(
      cachedSlot(
        host,
        'empty',
        (doc) => buildCardBlock(ui, doc, 'bio-properties-empty'),
        // 标题留空：面板头已经写了「属性 / 选中实体」，空态卡只需要原因；
        // 再重复一次"属性"只会让 240px 高的分区多一行噪音。
        (entry) => entry.update('', properties.message),
      ),
    )
  } else if (properties.message !== '') {
    children.push(h('p', { class: 'bio-properties-message' }, properties.message))
  }

  // 告警：Card + 错误状态（code 作为标题，原文逐字在描述里）。
  for (const warning of Array.isArray(properties.warnings) ? properties.warnings : []) {
    const code = String(warning?.code ?? '')
    const message = String(warning?.message ?? '')
    children.push(
      cachedSlot(
        host,
        `warning:${code}:${message.slice(0, 32)}`,
        (doc) => buildCardBlock(ui, doc, 'bio-properties-warning'),
        (entry) => entry.update(code, message),
      ),
    )
  }


  for (const item of visibleRows) {
    children.push(
      cachedSlot(
        host,
        `row:${item.label}`,
        (doc) => buildValueRow(ui, doc),
        (entry) => entry.update(item.label, item.value),
      ),
    )
  }

  // 体块的连接假定 / 能力边界：纯文本提示（token 类，不占 Card 的整块高度）。
  for (const note of Array.isArray(properties.solidNotes) ? properties.solidNotes : []) {
    children.push(h('p', { class: 'bio-properties-hint' }, note))
  }
  // 体块诊断：`code · 人话名` + 服务端原文逐字；code 也可点击跳转到构件。
  for (const issue of Array.isArray(properties.solidIssues) ? properties.solidIssues : []) {
    const error = issue?.severity === 'error'
    children.push(
      h(
        'p',
        {
          class: error
            ? 'bio-properties-warning-text is-error'
            : 'bio-properties-warning-text',
          dataset: { code: String(issue?.code ?? '') },
        },
        `${solidIssueCodeText(issue?.code)}\n${String(issue?.message ?? '')}`,
      ),
    )
  }
  for (const note of Array.isArray(properties.surfaceNotes) ? properties.surfaceNotes : []) {
    children.push(h('p', { class: 'bio-properties-hint' }, note))
  }
  if (properties.surfaceGeometry !== undefined) {
    children.push(renderSurfaceGeometryBlock(properties.surfaceGeometry))
  }

  if (properties.editRigidLink !== undefined) {
    const rigidLink = properties.editRigidLink
    children.push(
      cachedSlot(
        host,
        'edit-rigid-link',
        (doc) => {
          const button = createActionButton(ui, doc, {
            label: t('workbench.rigid-link.edit'),
            action: 'edit-rigid-link',
            className: 'bio-properties-edit-rigid-link',
            onClick: () => {},
          })
          return {
            element: button.element,
            update(onClick) {
              button.update({ onClick })
            },
            destroy() {
              button.destroy()
            },
          }
        },
        (entry) => entry.update(() => requestRigidLinkEdit(view, rigidLink)),
      ),
    )
  }

  if (properties.groupActions !== undefined) {
    const actions = properties.groupActions
    children.push(
      cachedSlot(
        host,
        `group-actions:${String(actions.group?.id ?? '')}`,
        (doc) => {
          const wrapper = doc.createElement('div')
          wrapper.className = 'bio-properties-group-actions'
          const colorButton = createActionButton(ui, doc, {
            label: t('workbench.group.color-action'),
            action: 'group-color',
            className: 'bio-properties-group-color',
            onClick: () => {},
          })
          const batchButton = createActionButton(ui, doc, {
            label: t('workbench.group.batch-action'),
            action: 'group-batch-assign',
            className: 'bio-properties-group-batch',
            onClick: () => {},
          })
          wrapper.append(colorButton.element, batchButton.element)
          return {
            element: wrapper,
            update(onClick) {
              colorButton.update({ onClick: onClick.color })
              batchButton.update({ onClick: onClick.batch })
            },
            destroy() {
              colorButton.destroy()
              batchButton.destroy()
            },
          }
        },
        (entry) =>
          entry.update({
            color: () => requestGroupColor(view, actions.group),
            batch: () => requestGroupBatchAssign(view, actions.group),
          }),
      ),
    )
  }

  if (expanded && moreRows.length > 0) {
    children.push(
      h('p', { class: 'bio-properties-more-title' }, t('workbench.properties.more')),
    )
    for (const item of moreRows) {
      children.push(
        cachedSlot(
          host,
          `row:${item.label}`,
          (doc) => buildValueRow(ui, doc),
          (entry) => entry.update(item.label, item.value),
        ),
      )
    }
  }

  if (highRows !== undefined && moreRows.length > 0) {
    children.push(
      cachedSlot(
        host,
        'more-toggle',
        (doc) => {
          const button = createActionButton(ui, doc, {
            label: '',
            action: 'toggle-more',
            variant: 'ghost',
            className: 'bio-properties-more',
            onClick: () => {},
          })
          return {
            element: button.element,
            update(label, onClick) {
              button.update({ label, onClick })
            },
            destroy() {
              button.destroy()
            },
          }
        },
        (entry) =>
          entry.update(
            expanded
              ? t('workbench.properties.collapse-more')
              : t('workbench.properties.more-count', { count: moreRows.length }),
            () => view?.ui?.toggleMore?.(),
          ),
      ),
    )
  }

  return h(
    'section',
    {
      class: 'bio-properties',
      ref: (slot) => ensurePropertiesStyles(view, slot.ownerDocument),
    },
    ...children,
  )
}

/**
 * 纯函数：视图状态 → 属性面板 vnode。
 *
 * 构件/节点默认只显示 **5 个高频项**，其余收进"更多属性…"（设计稿 01 的紧凑形态）；
 * 其它实体没有那么多字段，保持完整列表。展开与否是面板自己的界面状态（`view.ui`），
 * 不进 store、不触发别的面板重画。
 */
export function renderProperties(view) {
  // 宿主提供 `api.ui`（P1a 原语）时走原语渲染；旧宿主保持在下面的 vnode 分支。
  // 两个分支共享 buildProperties 与控制器，行为一致，差异只在呈现层。
  const primitiveUi = resolvePrimitiveUi(view)
  const primitiveHost = view?.ui?.primitives
  if (primitiveUi !== undefined && primitiveHost !== undefined) {
    return renderPropertiesWithPrimitives(view, primitiveUi, primitiveHost)
  }

  const properties = buildProperties(view)
  const highRows = properties.highRows
  const expanded = view?.ui?.moreExpanded === true
  const moreRows = properties.moreRows ?? []

  // 紧凑形态只收"前 5 项"；展开把其余行插在下面，高频项始终在最上面。
  const visibleRows = highRows === undefined || highRows.length === 0 ? properties.rows : highRows

  return h(
    'section',
    {
      class: 'bio-properties',
      // 旧宿主路径也注入 token 样式：状态色/无效边框改由 CSS 表达，
      // 不再写内联样式。没有注入器的宿主降级为"无声色但有文案"。
      ref: (slot) => ensurePropertiesStyles(view, slot.ownerDocument),
    },
    h('h3', { style: HEADING_STYLE }, t('workbench.properties.title')),
    h(
      'p',
      { style: NOTE_STYLE },
      properties.title === t('workbench.properties.title')
        ? t('workbench.properties.readonly-hint')
        : properties.title,
    ),
    properties.message === ''
      ? null
      : h(
          'p',
          { style: properties.rows.length === 0 ? NOTE_STYLE : SUBHEADING_STYLE },
          properties.message,
        ),
    ...(Array.isArray(properties.warnings) ? properties.warnings : []).map((warning) =>
      h(
        'p',
        { class: 'bio-properties-warning', dataset: { code: warning.code }, style: WARNING_STYLE },
        // 先写诊断码再写原文：用户能把界面上的警示与派生/内核的同一码对上。
        `${warning.code}\n${warning.message}`,
      ),
    ),
    // 只读引导：属性面板不再有输入框，唯一的编辑入口是「指定」页。
    properties.guidance === true
      ? h(
          'button',
          {
            type: 'button',
            class: 'bio-properties-goto-assign',
            dataset: { action: 'goto-assign' },
            style: EDIT_LINK_STYLE,
            title: t('workbench.properties.goto-assign-hint'),
            onClick: () => gotoAssignTab(view),
          },
          t('workbench.properties.goto-assign'),
        )
      : null,
    visibleRows.length === 0 ? null : renderRows(visibleRows),
    ...(Array.isArray(properties.solidNotes) ? properties.solidNotes : []).map((note) =>
      h('p', { class: 'bio-properties-hint' }, note),
    ),
    ...(Array.isArray(properties.solidIssues) ? properties.solidIssues : []).map((issue) =>
      h(
        'p',
        {
          class:
            issue?.severity === 'error'
              ? 'bio-properties-warning-text is-error'
              : 'bio-properties-warning-text',
          dataset: { code: String(issue?.code ?? '') },
        },
        `${solidIssueCodeText(issue?.code)}\n${String(issue?.message ?? '')}`,
      ),
    ),
    ...(Array.isArray(properties.surfaceNotes) ? properties.surfaceNotes : []).map((note) =>
      h('p', { class: 'bio-properties-hint' }, note),
    ),
    properties.surfaceGeometry === undefined
      ? null
      : renderSurfaceGeometryBlock(properties.surfaceGeometry),
    properties.editRigidLink === undefined
      ? null
      : h(
          'button',
          {
            type: 'button',
            class: 'bio-rigid-link-edit',
            dataset: { action: 'edit-rigid-link' },
            style: EDIT_LINK_STYLE,
            onClick: () => requestRigidLinkEdit(view, properties.editRigidLink),
          },
          t('workbench.rigid-link.edit'),
        ),
    properties.groupActions === undefined
      ? null
      : h(
          'button',
          {
            type: 'button',
            class: 'bio-properties-group-color',
            dataset: { action: 'group-color' },
            style: EDIT_LINK_STYLE,
            onClick: () => requestGroupColor(view, properties.groupActions.group),
          },
          t('workbench.group.color-action'),
        ),
    properties.groupActions === undefined
      ? null
      : h(
          'button',
          {
            type: 'button',
            class: 'bio-properties-group-batch',
            dataset: { action: 'group-batch-assign' },
            style: EDIT_LINK_STYLE,
            onClick: () => requestGroupBatchAssign(view, properties.groupActions.group),
          },
          t('workbench.group.batch-action'),
        ),
    expanded && moreRows.length > 0
      ? h(
          'div',
          null,
          h('p', { style: SUBHEADING_STYLE }, t('workbench.properties.more')),
          renderRows(moreRows),
        )
      : null,
    highRows === undefined || moreRows.length === 0
      ? null
      : h(
          'div',
          {
            class: 'bio-properties-more',
            style: MORE_STYLE,
            dataset: { action: 'toggle-more' },
            onClick: () => view?.ui?.toggleMore?.(),
          },
          expanded
            ? t('workbench.properties.collapse-more')
            : t('workbench.properties.more-count', { count: moreRows.length }),
        ),
  )
}

/** 偏心局部值变化超过这个量（米）就算"按新的局部轴重新解释"（1 nm）。 */
const ORIENTATION_RECORD_TOLERANCE = 1e-9

/** 属性面板的界面状态："更多属性"是否展开 + 上次提交的局部偏心（会话内）。 */
export function createPropertiesUi(repaint) {
  let moreExpanded = false
  /**
   * memberId → 上次**成功提交**的局部偏心（米）。
   *
   * 为什么需要它：文档只存全局偏移，几何 / β 变了以后，同一个全局值在新的
   * 局部系里是另一组数。界面对"是否变过"的唯一诚实判据是"和上次提交的比"。
   * 这是会话内记忆，刷新页面后没有基线——此时只显示反算值，不编造提示。
   */
  const lastSubmitted = new Map()
  /**
   * 原语句柄宿主：跨重绘保留，属性行/区块因此可以只 update 不重建。
   * 旧宿主（没有 api.ui）不会走到它，但对象本身无副作用。
   */
  const primitives = createPrimitiveHost()

  return {
    /** 面板自己的界面状态（展开）与 P2 原语句柄宿主。 */
    primitives,
    get moreExpanded() {
      return moreExpanded
    },
    toggleMore() {
      moreExpanded = !moreExpanded
      repaint()
    },
    rememberOrientation(memberId, local, documentGuid) {
      if (local === null || typeof local !== 'object') return
      lastSubmitted.set(memberId, {
        // 文档身份一起记：切换工作区后同号构件不是同一根，不能拿旧基线提示"变了"。
        guid: typeof documentGuid === 'string' ? documentGuid : undefined,
        i: Array.isArray(local.i) ? [...local.i] : [0, 0, 0],
        j: Array.isArray(local.j) ? [...local.j] : [0, 0, 0],
      })
    },
    /**
     * 构件几何 / β 变化后，当前反算的局部偏心与上次提交值不一致 → 一句说明。
     *
     * 返回 `undefined` = 没有基线 / 没变 / 算不出局部系（父面板不会显示提示，
     * 也不会把"不知道"说成"没变"）。
     */
    orientationNote(member, documentGuid) {
      const record = lastSubmitted.get(member?.id)
      if (record === undefined) return undefined
      if (record.guid !== documentGuid) return undefined
      const current = memberLocalOffsets(member)
      if (current === undefined) return undefined
      const changed = ['i', 'j'].some((end) =>
        [0, 1, 2].some(
          (index) =>
            Math.abs(current[end][index] - record[end][index]) > ORIENTATION_RECORD_TOLERANCE,
        ),
      )
      return changed ? t('workbench.properties.orientation.reinterpreted') : undefined
    },
  }
}

/** 造一个绑定指定 store 的属性面板（测试用）。 */
export function createPropertiesPanel(store) {
  return createPanel({
    id: 'struct-workbench.properties',
    title: () => t('workbench.properties.panel'),
    slot: 'right',
    group: 'properties',
    order: 10,
    icon: '◧',
    store,
    render: renderProperties,
    createUi: createPropertiesUi,
  })
}

/** 客户端插件注册的属性面板（右侧槽位）。 */
export const propertiesPanel = createPropertiesPanel(defaultStore)
