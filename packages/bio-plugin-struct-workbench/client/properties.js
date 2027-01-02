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
 * 面板**完全只读**：没有输入框、下拉框、复选框，也没有“编辑 / 保存 / 取消”按钮。
 * 编辑统一在「指定」页（命令 / 对话框），写文档走编排层的 `edit()` 命令栈；
 * 这里的职责只是把当前状态说清楚（ADR-0017 §七）。
 */

import { t } from './i18n.js'
import {
  SURFACE_BEHAVIOR_LABELS,
  isFrameKind,
  isSurfaceKind,
  isSurfaceSectionDefinition,
  memberKindLabel,
  sectionDefinitionLabel,
  sectionLabel,
  solidElementTypeOf,
  solidVertexCount,
  surfaceSectionThickness,
} from './labels.js'
import {
  MATERIAL_KIND_LABEL_KEYS,
  findMemberSection,
  findSectionById,
  formatDerivedValue,
  frameSectionDerived,
  materialSummary,
  partLabel,
  sectionFamilyOfMemberKind,
  sectionLabelOf,
  sectionMaterialIds,
  sectionMaterialsOf,
} from './section-summary.js'
import { solidIssueCodeText, solidIssuesFrom } from './solid-diagnostics.js'
import {
  formatLinkPoint,
  linkAxesText,
  linkBetaText,
  linkGroundText,
  linkJointPoints,
  linkMemberById,
  linkPropertyRowsOf,
  linkStiffnessRows,
  linkTreeLabel,
  linkWarnings,
} from './link-model.js'
import {
  effectiveRigidLinkMask,
  formatRigidLinkPoint,
  rigidLinkDofSummary,
  rigidLinkJointPoints,
  rigidLinkTreeLabel,
  rigidLinkWarnings,
} from './rigid-link-model.js'
import { blockedNotice, canEditModel } from './model-lock.js'
import { normalizeGroupColorInput } from './group-dialog.js'
import {
  documentNodesOf,
  findJoint,
  jointPointOf,
  memberJointIds,
  membersById,
} from './nodes.js'
import { surfaceTransferText } from './surface-transfer.js'
import {
  SUPPORT_DOF_NAMES,
  SUPPORT_PRESET_MASKS as SUPPORT_PRESET_MASKS_LOCAL,
  supportFixedMaskOf,
  supportSpringDofNamesOf,
} from './support-display.js'
import { memberLocalFrame, memberLocalOffsets } from './offsets-local.js'
import { createPanel } from './panel.js'
import { loadTypeLabel } from './load-target.js'
import { store as defaultStore } from './store.js'
import { NOTE_STYLE, SUBHEADING_STYLE } from './styles.js'
import {
  formatNumber,
  lengthUnit,
  millimetreText,
  parseDisplayNumber,
  toDisplayAngle,
  toDisplayDensity,
  toDisplayForce,
  toDisplayLength,
  toDisplayLineLoad,
  toDisplayModulus,
  toDisplayMoment,
  toDisplayPoint,
  toDisplayRotation,
  toDisplaySurfaceLoad,
  toDisplayTemperatureDelta,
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

const MATERIAL_KIND_LABELS = MATERIAL_KIND_LABEL_KEYS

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
  if (typeof id !== 'string' && finiteNumber(id) === undefined) return undefined
  const wanted = String(id)
  return asArray(list).find((item) => String(item?.id) === wanted)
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
      const itemId = item?.id
      if ((typeof itemId === 'string' && itemId !== '') || typeof itemId === 'number') {
        const key = String(itemId)
        if (!ids.has(key)) ids.set(key, item)
      }
    }
    cached = { list, ids }
    byCollection.set(collection, cached)
  }
  if (typeof id !== 'string' && finiteNumber(id) === undefined) return undefined
  return cached.ids.get(String(id))
}

/**
 * 取一条构件引用的截面定义。
 *
 * 按构件 `kind` 选集合（ADR-0045）：框架构件只看 frameSections、面构件只看
 * surfaceSections；找不到（畸形 / 旧快照）再跨集合兜底——属性面板只负责展示，
 * 不能因为数据坏就整块显示 `#id`。
 */
function findMemberSectionDefinition(document, member) {
  return findMemberSection(document, member)
}

/** 按 id 在三族截面里找一条定义（选中一条截面行时用；共享 id 空间）。 */
function findSectionDefinitionById(document, id) {
  return findSectionById(document, id)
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

function intersectEntityRows(entities, multiValue) {
  // 只有一个实体（其余已删除）时没有“交集”可言：不把单根的全部字段
  // 冒充成多选结果，交回空表 + 上面的计数摘要。
  if (entities.length < 2) return []
  const maps = entities.map((entity) => new Map(entity.rows.map((item) => [item.label, item])))
  const rows = []
  for (const candidate of entities[0].rows) {
    // 严格按字段名取交集：某个实体没有的属性直接不显示，不为它造值。
    if (!maps.every((map) => map.has(candidate.label))) continue
    const values = maps.map((map) => map.get(candidate.label).value)
    const same = values.every((value) => value === values[0])
    rows.push({ label: candidate.label, value: same ? values[0] : multiValue })
  }
  return rows
}

/**
 * 多选精确交集的上限（选中 id 总数，含重复 / 缺失 id）。
 *
 * 为什么是 100：小选集逐实体构建完整属性再求交集是用户最需要的精确语义
 * （共同的截面 / 材料 / 释放逐行给出，不同的写「多种」）。实测（GJY-ZJ
 * 实际文档、Node、索引缓存预热后）100 个对象走精确交集约 10ms，仍在一次
 * 重绘可接受的范围内；再往上成本近似线性增长（原实现 1 000 构件 + 1 000
 * 节点约 1.7s、5 000 + 5 000 约 9s），框选时属性面板会明显卡顿。超过阈值
 * 改为 O(选中数) 的摘要统计，不再逐实体构建属性行。
 */
export const MULTI_SELECTION_EXACT_LIMIT = 100

/** 节点视图按文档 + 结点数组身份缓存 id 索引（`findNode` 是 O(n) 线性查找）。 */
const nodeViewIndexCache = new WeakMap()

/**
 * 按 id 找结点视图条目；语义与 `findNode(documentNodesOf(document).nodes, id)`
 * 一致（只认有限数字 id，同 id 取结点表里的那一条），但把每次 O(n) 的线性
 * 扫描换成一次建表 + O(1) 查询。结点表本身已按文档身份缓存。
 */
function findNodeView(document, id) {
  const wanted = finiteNumber(id)
  if (wanted === undefined) return undefined
  const { nodes } = documentNodesOf(document)
  let cached = nodeViewIndexCache.get(document)
  if (cached === undefined || cached.list !== nodes) {
    const ids = new Map()
    for (const node of nodes) ids.set(node.id, node)
    cached = { list: nodes, ids }
    nodeViewIndexCache.set(document, cached)
  }
  return cached.ids.get(wanted)
}

/** 构件引用的截面 id（与单根属性面板同一口径：非空字符串才算引用）。 */
function memberSectionIdOf(member) {
  return typeof member?.sectionId === 'string' && member.sectionId !== ''
    ? member.sectionId
    : undefined
}

const SECTION_COLLECTION_OF_FAMILY = Object.freeze({
  frame: 'frameSections',
  surface: 'surfaceSections',
  solid: 'solidSections',
  cable: 'cableSections',
})

/**
 * 摘要路径取构件引用的截面定义（按族选集合，走文档索引缓存 O(1)）。
 *
 * 只在缓存未命中时才扫描文档：命中优先按构件族查对应集合，跨族兜底保持
 * 与单根属性面板 `findMemberSection` 一致的容错。结果按 `族|id` 在本轮
 * 摘要内复用，同一截面不会被重复解析。
 */
function summarySectionOf(document, member, cache) {
  const sectionId = memberSectionIdOf(member)
  if (sectionId === undefined) return undefined
  const family = sectionFamilyOfMemberKind(member?.kind)
  const collection = SECTION_COLLECTION_OF_FAMILY[family]
  const key = `${collection ?? '*'}|${sectionId}`
  if (cache.has(key)) return cache.get(key)
  let section =
    collection === undefined ? undefined : findDocumentById(document, collection, sectionId)
  if (section === undefined) section = findSectionDefinitionById(document, sectionId)
  cache.set(key, section)
  return section
}

/** 摘要里的截面文本与单根属性面板一致：`名称 #id` / 未指定 / 不在文档中。 */
function summarySectionLabel(section, sectionId) {
  if (sectionId === undefined) return t('workbench.unspecified')
  if (section === undefined) return `#${sectionId}${t('workbench.not-in-document')}`
  return `${String(section.name ?? t('workbench.unnamed-section'))} #${String(section.id)}`
}

/** 摘要里的材料文本与单根属性面板一致：`名称 等级（种类）`。 */
function summaryMaterialLabel(material) {
  const grade =
    typeof material.grade === 'string' && material.grade.trim() !== ''
      ? ` ${material.grade}`
      : ''
  return `${String(material.name ?? t('workbench.unnamed-material'))}${grade}（${labelFor(MATERIAL_KIND_LABELS, material.kind)}）`
}

function bumpSummaryCount(counts, key, label) {
  const entry = counts.get(key)
  if (entry === undefined) {
    counts.set(key, { label, count: 1 })
  } else {
    entry.count += 1
  }
}

/**
 * 截面 / 材料的分布文本：只有一种给具体值；多种给「多种（N 种）：前 3 名 ×次数」。
 *
 * 大选集下不逐实体展开（那正是要避免的成本），但用户仍能看出「大部分是
 * 哪个截面 / 材料」。计数按出现次数（重复 id 也照算，与选中的原始计数一致）。
 */
function summaryDistributedValue(counts) {
  const entries = [...counts.values()].sort(
    (left, right) => right.count - left.count || String(left.label).localeCompare(String(right.label)),
  )
  if (entries.length === 0) return '—'
  if (entries.length === 1) return entries[0].label
  const items = entries
    .slice(0, 3)
    .map((entry) => `${entry.label} ×${entry.count}`)
    .join('、')
  return t('workbench.properties.summary.distributed', { count: entries.length, items })
}

/**
 * 大选集快速摘要：只做 O(选中数) 的计数与分布统计，不逐实体构建属性。
 *
 * 语义：
 *  - 计数按选中的 id 逐条统计（重复 id 记多次、缺失 id 不计入），与现有
 *    `multiCounts` / 消息里的计数口径一致；缺失数由「选中总数 - 命中数」体现。
 *  - 节点存在性与结点视图一致（joint 有可读坐标）；构件走文档索引缓存。
 *  - 截面 / 材料只在命中构件 > 0 时给行；同一截面 / 材料标签只计算一次。
 */
function buildLargeMultiSelectionSummary(document, selectionSet) {
  const memberIds = selectionSet.members
  const nodeIds = selectionSet.nodes
  const selectedCount = memberIds.length + nodeIds.length

  let foundMembers = 0
  let foundNodes = 0
  const kindCounts = new Map()
  const sectionCounts = new Map()
  const materialCounts = new Map()
  const sectionCache = new Map()
  const materialById = new Map()
  for (const material of asArray(document?.materials)) {
    if (material === null || typeof material !== 'object') continue
    materialById.set(String(material.id), material)
  }

  for (const memberId of memberIds) {
    const id = finiteNumber(memberId)
    if (id === undefined) continue
    const member = findDocumentById(document, 'members', id)
    if (member === undefined) continue
    foundMembers += 1
    const kind = typeof member.kind === 'string' && member.kind !== '' ? member.kind : 'other'
    kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1)

    const sectionId = memberSectionIdOf(member)
    const section = summarySectionOf(document, member, sectionCache)
    bumpSummaryCount(
      sectionCounts,
      sectionId === undefined ? 'unspecified' : `section:${sectionId}`,
      summarySectionLabel(section, sectionId),
    )
    if (sectionId === undefined) {
      bumpSummaryCount(materialCounts, 'unspecified', t('workbench.unspecified'))
    } else if (section === undefined) {
      bumpSummaryCount(materialCounts, 'not-in-document', t('workbench.not-in-document'))
    } else {
      let any = false
      for (const materialId of sectionMaterialIds(section)) {
        const material = materialById.get(String(materialId))
        if (material === undefined) continue
        any = true
        bumpSummaryCount(
          materialCounts,
          `material:${String(material.id ?? materialId)}`,
          summaryMaterialLabel(material),
        )
      }
      if (!any) bumpSummaryCount(materialCounts, 'not-in-document', t('workbench.not-in-document'))
    }
  }

  // 结点视图只认坐标可读的 joint；直接复用 nodes.js 的按文档索引，避免
  // 每次框选都扫一遍 73k 个节点视图条目。
  for (const nodeId of nodeIds) {
    const id = finiteNumber(nodeId)
    if (id === undefined) continue
    if (jointPointOf(document, id) === undefined) continue
    foundNodes += 1
  }

  const frames = kindCounts.get('frame') ?? 0
  const surfaces = kindCounts.get('surface') ?? 0
  const solids = kindCounts.get('solid') ?? 0
  const cables = kindCounts.get('cable') ?? 0
  const links = kindCounts.get('link') ?? 0
  const others = foundMembers - frames - surfaces - solids - cables - links

  const rows = [
    row(
      t('workbench.properties.summary.selected'),
      t('workbench.properties.summary.selected-value', {
        count: selectedCount,
        found: foundMembers + foundNodes,
      }),
    ),
    row(t('workbench.properties.summary.nodes'), String(foundNodes)),
    row(t('workbench.properties.summary.frames'), String(frames)),
    row(t('workbench.properties.summary.surfaces'), String(surfaces)),
    row(t('workbench.properties.summary.solids'), String(solids)),
  ]
  if (cables > 0) rows.push(row(t('workbench.properties.summary.cables'), String(cables)))
  if (links > 0) rows.push(row(t('workbench.properties.summary.links'), String(links)))
  if (others > 0) rows.push(row(t('workbench.properties.summary.other'), String(others)))
  if (foundMembers > 0) {
    rows.push(row(t('workbench.section'), summaryDistributedValue(sectionCounts)))
    rows.push(row(t('workbench.material'), summaryDistributedValue(materialCounts)))
  }

  return {
    empty: false,
    message:
      t('workbench.properties.selected-members', { members: memberIds.length }) +
      (nodeIds.length > 0
        ? t('workbench.properties.selected-nodes', { nodes: nodeIds.length })
        : '') +
      t('workbench.properties.multi-summary-hint', { limit: MULTI_SELECTION_EXACT_LIMIT }) +
      t('workbench.properties.selection-hint'),
    title: t('workbench.properties.selection-title', {
      count: selectedCount,
      members: memberIds.length,
      nodes: nodeIds.length,
    }),
    rows,
    guidance: selectedCount > 0,
    multiSelection: true,
    multiSummary: true,
    multiCounts: {
      members: memberIds.length,
      nodes: nodeIds.length,
      found: foundMembers + foundNodes,
      nodesFound: foundNodes,
      frames,
      surfaces,
      solids,
      cables,
      links,
      other: others,
    },
  }
}

/**
 * 多选摘要：表格上方只保留“选了多少”，属性表严格取交集。
 *
 * 为什么取交集而不是并集：多选时用户要回答的是“这些对象**共同**是什么”，
 * 而不是把 N 根的全部字段摊平（那会让每根独有的行看起来像共同的）。
 * 值相同给具体值，不同统一写「多种」；缺失的字段整行隐藏。
 *
 * @param {object} document
 * @param {{members: readonly number[], nodes: readonly number[]}} selectionSet
 * @param {object} view 面板视图（判断模型锁；端部释放编辑要读 `locked`）
 */
function buildMultiSelectionProperties(document, selectionSet, view) {
  const memberIds = selectionSet.members
  const nodeIds = selectionSet.nodes
  if (memberIds.length + nodeIds.length > MULTI_SELECTION_EXACT_LIMIT) {
    return buildLargeMultiSelectionSummary(document, { members: memberIds, nodes: nodeIds })
  }
  const entities = []
  for (const memberId of memberIds) {
    const id = finiteNumber(memberId)
    if (id === undefined || findDocumentById(document, 'members', id) === undefined) continue
    entities.push(
      buildPropertiesCore({
        ...view,
        selection: { kind: 'member', id },
        selectionSet: undefined,
      }),
    )
  }
  for (const nodeId of nodeIds) {
    const id = finiteNumber(nodeId)
    if (id === undefined || findNodeView(document, id) === undefined) continue
    entities.push(
      buildPropertiesCore({
        ...view,
        selection: { kind: 'node', id },
        selectionSet: undefined,
      }),
    )
  }
  const rows = intersectEntityRows(entities, t('workbench.properties.multi-value'))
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
    guidance: count > 0,
    multiSelection: true,
    multiCounts: {
      members: memberIds.length,
      nodes: nodeIds.length,
      found: entities.length,
    },
    ...(rows.length === 0 ? { multiEmpty: true } : {}),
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
 * 截面尺寸 / parts 的可读写法（v8）。
 *
 * 单 part 用短标签（`400×600`、`Φ400`、`t=150 mm`）；组合截面用 `SRC · …`，
 * 不套"第一个 part 的尺寸"——那会让人以为整个截面就是那块钢。
 */
export function sectionDimensions(section, materials = []) {
  if (section === null || typeof section !== 'object') return t('workbench.dimensions-missing')
  return sectionLabelOf(section, materials)
}

/** 按材料 id 取显示名（截面 part 行用；找不到给"不在文档中"）。 */
function materialNameOf(materials, materialId) {
  if (typeof materialId !== 'string' || materialId === '') return ''
  const material = asArray(materials).find((item) => String(item?.id) === materialId)
  return material === undefined
    ? `#${materialId}${t('workbench.not-in-document')}`
    : String(material.name ?? materialId)
}

/** 组合截面的参考材料名（缺省 = 混凝土 part）；取不到返回空串。 */
function referenceMaterialName(section, materials) {
  const referenceId =
    section?.composite?.referenceMaterialId ?? asArray(section?.parts)[0]?.materialId
  return materialNameOf(materials, referenceId)
}

/** 组合元数据的可读文本（只显示用户填过的项；留空不占行）。 */
function compositeParameterText(section) {
  const composite = section?.composite
  if (composite === null || typeof composite !== 'object') return ''
  const parts = []
  if (typeof composite.code === 'string' && composite.code.trim() !== '') {
    parts.push(`规范 ${composite.code.trim()}`)
  }
  if (typeof composite.confinement === 'string' && composite.confinement.trim() !== '') {
    parts.push(`约束 ${composite.confinement.trim()}`)
  }
  if (typeof composite.slip === 'string' && composite.slip.trim() !== '') {
    parts.push(`滑移 ${composite.slip.trim()}`)
  }
  return parts.join('；')
}

/** 截面族显示名（v8 三族）。 */
function sectionFamilyLabel(family) {
  if (family === 'frame') return t('workbench.entity-section-family.frame')
  if (family === 'surface') return t('workbench.entity-section-family.surface')
  if (family === 'solid') return t('workbench.entity-section-family.solid')
  if (family === 'cable') return t('workbench.entity-section-family.cable')
  return String(family ?? t('workbench.unknown'))
}

/** v8 材料 E（kPa）→ `30 GPa`（工程单位；存储仍是 kPa）。 */
function modulusMpaText(kPa) {
  if (typeof kPa !== 'number' || !Number.isFinite(kPa)) return '—'
  return `${formatNumber(kPa / 1e6)} GPa`
}

/** v8 材料密度（kN/m³）→ `25 kN/m³`。 */
function densityText(kNPerM3) {
  if (typeof kNPerM3 !== 'number' || !Number.isFinite(kNPerM3)) return '—'
  return `${formatNumber(kNPerM3)} kN/m³`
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

/* ─────────────── 结点属性：支座 / 局部坐标系（ADR-0057） ─────────────── */

/**
 * 结点属性更新端点：`PATCH /api/struct/joints/:id`。
 *
 * 支座（`support`）与局部坐标系（`csys`）都是**结点属性**（ADR-0057），没有
 * 独立的支座实体与 `/api/struct/supports` 端点。patch 语义：字段省略 = 不改，
 * `null` = 清除（`support:null` = 释放约束，`csys:null` = 跟随全局）。
 */
export const JOINT_EDIT_ENDPOINT = '/api/struct/joints'

/** 节点属性批量更新端点：`POST /api/struct/joints/batch-update`（一次事务 = 一步撤销）。 */
export const JOINT_BATCH_UPDATE_ENDPOINT = '/api/struct/joints/batch-update'

/**
 * 「模型几何变了」的跨插件窗口事件（工作台 → 结构视口）。
 *
 * 视口的节点/构件/支座来自 `/api/state`，与工作台快照是**两条通道**；属性面板
 * 改完结点局部坐标系（`joint.csys`）后如果不广播，树里已经是新值、画布上的
 * 三轴箭头却要等下次打开工作区才出现。事件只让视口**重拉几何**（`store.refreshGeometry`，不自动重新求解，
 * 编辑不自动重算的边界不变），与新画构件/删除后视口自己的刷新同一语义。
 */
export const GEOMETRY_CHANGED_EVENT = 'bio:struct-geometry-changed'

/** 广播几何变化（Node 测试没有 window 时安静跳过）。 */
function broadcastGeometryChanged() {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  const detail = { reason: 'joint-attribute' }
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

/**
 * 三行轴名与六个自由度标签：符号，不翻译。
 *
 * 文档字段仍是 x/y/z（`joint.csys` 的键），但**显示名是 u/v/w**（P361
 * 用户裁决：局部轴与全局 X/Y/Z 明显区分）。只读回显按行序映射，不把
 * `axes[name]` 的键也改掉——那会改数据口径。
 */
const AXIS_KEYS = Object.freeze(['x', 'y', 'z'])
const AXIS_LABELS = Object.freeze(['u', 'v', 'w'])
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
export function isValidLocalAxes(axes) {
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
export function localAxesFromDirection(direction) {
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
export function localAxesFromAlpha(degrees) {
  if (typeof degrees !== 'number' || !Number.isFinite(degrees)) return undefined
  const radians = (degrees * Math.PI) / 180
  return localAxesFromDirection([Math.cos(radians), Math.sin(radians), 0])
}

/**
 * 当前轴基对应的 α（度，[0, 360)）：局部 X 轴在全局 XY 平面内的方位角。
 *
 * 局部 X 轴接近竖直（水平分量 ≤ 1e-12）时方位角没有定义 → `undefined`，
 * 输入框留空而不是写一个看起来像"0°"的假值。
 */
export function localAxesAlphaDegrees(axes) {
  if (!isValidLocalAxes(axes)) return undefined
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
export function localAxesDirectionTexts(axes) {
  const source = isValidLocalAxes(axes) ? axes.x : GLOBAL_AXES.x
  return source.map(inputText)
}

/** α 输入框的初值；方位角无定义时给空串（不冒充 0°）。 */
export function localAxesAlphaText(axes) {
  const degrees = localAxesAlphaDegrees(axes)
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
export function formatLocalAxesRows(axes) {
  if (!isValidLocalAxes(axes)) return undefined
  return AXIS_KEYS.map((name, index) => axesRowText(AXIS_LABELS[index], axes[name]))
}

/** 两个轴基是否在容差内相同（用于"没有改动"判定，避免压空撤销步）。 */
export function localAxesClose(a, b, tolerance = 1e-9) {
  if (!isValidLocalAxes(a) || !isValidLocalAxes(b)) return false
  return AXIS_KEYS.every((name) =>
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
 * 属性面板给一个**结点**准备的局部坐标系编辑数据（纯函数，不碰 DOM）。
 *
 * 局部坐标系属结点（`joint.csys`，ADR-0057），不再挂在支座上：没有支座的结点
 * 也能定义局部系，并让节点荷载 / 强制位移按它解释。编辑器沿用旧的轴编辑器：
 * 三行方向余弦 + 方位角 α，保存为 `{ csys }`。
 *
 * 当前状态与草稿分开：`current*` 是文档里**已保存**的轴基，输入框是待应用的
 * 草稿。用户切走再回来看到的仍是文档真相，不是上次没保存的输入。
 */
export function buildJointCsys(joint) {
  const axes = joint?.csys
  const custom = isValidLocalAxes(axes)
  const invalid = axes !== undefined && !custom
  return {
    jointId: joint?.id,
    hasCsys: axes !== undefined,
    axes: custom ? axes : undefined,
    currentLabel:
      axes === undefined
        ? t('workbench.properties.axes.global')
        : custom
          ? t('workbench.properties.axes.custom')
          : t('workbench.properties.axes.invalid'),
    currentRows: custom ? formatLocalAxesRows(axes) : [],
    directionTexts: localAxesDirectionTexts(axes),
    // 无轴 = 全局基，方位角 0°（用户看到的初值就是"当前方向"）；
    // 轴坏掉时留空，不把"读不出来"装成 0°。
    alphaText: custom
      ? localAxesAlphaText(axes)
      : axes === undefined
        ? localAxesAlphaText(GLOBAL_AXES)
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
 * 弹簧自由度只读展示：刚度输入在「节点弹簧」对话框（`struct.assign.joint-spring`）里，
 * 属性面板不重复一套入口（ADR-0057：`springs` 是独立于固定掩码的约束方式）。
 */
export function buildSupportDofsEdit(support) {
  const preset = typeof support?.preset === 'string' ? support.preset : undefined
  const presetDefault =
    preset !== undefined && Object.hasOwn(SUPPORT_PRESET_MASKS_LOCAL, preset)
      ? SUPPORT_PRESET_MASKS_LOCAL[preset]
      : undefined
  const springDofs = supportSpringDofNamesOf(support)
  return {
    preset,
    mask: supportFixedMaskOf(support),
    presetDefault,
    springDofs,
    names: [...SUPPORT_DOF_NAMES],
    title: t('workbench.properties.support.dofs-edit'),
    hint: t('workbench.properties.support.dofs-hint'),
  }
}

/**
 * `PATCH /api/struct/joints/:id`（body = `{ support }` 或 `{ csys }`）。
 *
 * 与构件 β/偏心同一个理由：写文档的唯一入口在服务端 `edit()`（撤销、事件、
 * 与求解互斥都在那一侧），客户端插件直接 fetch。patch 只带本次要改的那个
 * 结点属性——服务端按 **patch 语义**合并，省略的字段原样保留；
 * `null` 表示清除（释放支座 / 跟随全局坐标轴）。
 *
 * @returns {Promise<{ ok: true, payload: object } |
 *   { ok: false, issues: readonly object[], error: { code: string, message: string } }>}
 */
async function requestJointAttribute(view, method, url, body) {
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
    response = await fetchImpl(url, {
      method,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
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

async function patchJointAttribute(view, jointId, body) {
  return requestJointAttribute(
    view,
    'PATCH',
    `${JOINT_EDIT_ENDPOINT}/${String(jointId)}`,
    body,
  )
}

/**
 * 写结点支座：`{ support }` / `{ support: null }`（清除 = 自由结点）。
 *
 * 支座是结点属性（ADR-0057）：请求体里没有支座 id，寻址用 **joint id**。
 */
export async function submitJointSupport(view, jointId, support) {
  return patchJointAttribute(view, jointId, { support })
}

/**
 * 写结点局部坐标系：`{ csys }` / `{ csys: null }`（清除 = 跟随全局）。
 *
 * 局部系与支座共用同一套端点、锁定判定与错误折叠；保存后它同时决定该结点上
 * 支座分量 / 节点荷载分量 / 强制位移分量的坐标系。
 */
export async function submitJointCsys(view, jointId, csys) {
  return patchJointAttribute(view, jointId, { csys })
}

/**
 * 写结点附加质量：`{ mass }` / `{ mass: null }`（清除）。
 *
 * 与支座 / 局部系同属结点属性，寻址用 joint id；6 个分量为 kg / kg·m²。
 */
export async function submitJointMass(view, jointId, mass) {
  return patchJointAttribute(view, jointId, { mass })
}

/**
 * 批量写节点属性：`POST /api/struct/joints/batch-update`
 * （body = `{ updates:[{ id, patch }, …] }`，`patch` 字段同单条 PATCH）。
 *
 * 「指定」页多选保存时用它把 N 个节点合成**一次请求 / 一条事务 / 一步撤销**；
 * 单节点仍走 {@link submitJointSupport} / {@link submitJointCsys} 的 PATCH。
 * 错误折叠与单条完全一致，对话框消费同一个 `{ ok, payload }` / `{ ok:false,
 * issues, error }` 形状；`historyGroup` / `historyLabel` 可选，随请求体透传。
 *
 * @param {object} view 面板视图（`view.api.fetch` 可注入测试替身）
 * @param {readonly { id: number, patch: object }[]} updates
 * @returns {Promise<{ ok: true, payload: object } |
 *   { ok: false, issues: readonly object[], error: { code: string, message: string } }>}
 */
export async function submitJointBatchUpdates(view, updates, options) {
  const list = (Array.isArray(updates) ? updates : []).filter(
    (entry) =>
      entry !== null &&
      typeof entry === 'object' &&
      Number.isInteger(entry.id) &&
      entry.id > 0 &&
      entry.patch !== null &&
      typeof entry.patch === 'object',
  )
  if (list.length === 0) {
    return {
      ok: false,
      issues: [],
      error: { code: 'empty', message: t('workbench.assign.empty-selection') },
    }
  }
  return requestJointAttribute(view, 'POST', JOINT_BATCH_UPDATE_ENDPOINT, {
    updates: list,
    ...historyFieldsOf(options),
  })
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

/**
 * 变截面细分份数的合法区间与缺省值（与文档契约 `TAPER_*_SEGMENTS` 同值）。
 *
 * 客户端镜像这三个常量只用于对话框的行内提示与初值；真正的范围校验在服务端
 * `parseMemberUpdate`（越界 / 小数会被拒绝，不会静默夹到边界）。
 */
export const TAPER_MIN_SEGMENTS = 1
export const TAPER_MAX_SEGMENTS = 64
export const TAPER_DEFAULT_SEGMENTS = 4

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

/** 变截面构件当前生效的 taperSegments（缺失 / 非法 → 文档缺省 4）。 */
function effectiveTaperSegments(member) {
  const value = member?.taperSegments
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= TAPER_MIN_SEGMENTS &&
    value <= TAPER_MAX_SEGMENTS
    ? value
    : TAPER_DEFAULT_SEGMENTS
}

/** 变截面某个端点（at=0 / at=1）的桩号；缺失时按首末桩号兜底显示。 */
function taperStationAt(taper, at) {
  const stations = Array.isArray(taper?.stations) ? taper.stations : []
  const exact = stations.find((station) => finiteNumber(station?.at) === at)
  if (exact !== undefined) return exact
  return at === 0 ? stations[0] : stations[stations.length - 1]
}

/**
 * 变截面在属性面板「几何」页的只读回显。
 *
 * 文案只给**端点桩号**（i / j）与插值方式、每两桩号份数：本期对话框只支持
 * 两端桩号，文档里若有多桩号（导入的 s2k），这里仍如实显示 i/j 两端，不假装
 * 只有两段。没有 taper 时返回 `undefined`——常截面构件不出现这一行。
 */
export function formatMemberTaperValue(member, document) {
  const taper = member?.taper
  if (taper === null || typeof taper !== 'object') return undefined
  const sectionText = (sectionId) => {
    const id = typeof sectionId === 'string' && sectionId !== '' ? sectionId : undefined
    if (id === undefined) return '—'
    const section = findDocumentById(document, 'frameSections', id)
    if (section === undefined) return `#${id}${t('workbench.not-in-document')}`
    return `#${id} ${String(section.name ?? t('workbench.unnamed-section'))}`
  }
  const iStation = taperStationAt(taper, 0)
  const jStation = taperStationAt(taper, 1)
  const kind =
    taper.kind === 'stepped'
      ? t('workbench.assign.taper.kind.stepped')
      : taper.kind === 'linear'
        ? t('workbench.assign.taper.kind.linear')
        : String(taper.kind ?? '—')
  return t('workbench.properties.taper.value', {
    iName: sectionText(iStation?.sectionId),
    jName: sectionText(jStation?.sectionId),
    kind,
    segments: String(effectiveTaperSegments(member)),
  })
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
 * 选中杆件时的 β / 偏心数据（纯函数，不碰 DOM）。
 *
 * - 局部系来自 {@link memberLocalFrame}（与服务端派生同式）；
 * - 回显值是把文档里的**全局** offsets 反算回局部（`局部 = Rᵀ·全局`），
 *   所以用户看到的仍是当初填的数；
 * - 属性面板只读回显它；「指定 → 框架 → 构件局部轴…」对话框复用
 *   `betaText` / `localInputs` 作为输入初值。
 *
 * @returns {object | undefined} 板 / 墙 / 只读实体没有这个块
 */
export function buildMemberOrientation(view, member) {
  if (!isFrameKind(member?.kind)) return undefined
  const frame = memberLocalFrame(view?.document, member)
  const local = memberLocalOffsets(view?.document, member)
  const analysisType = view?.document?.analysisConfig?.type
  const nonlinear = analysisType === 'nonlinear-static' || analysisType === 'arc-length'
  const beta = typeof member?.beta === 'number' && Number.isFinite(member.beta) ? member.beta : 0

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
    unavailable,
    nonlinearWarning: nonlinear ? t('workbench.properties.orientation.nonlinear-warning') : undefined,
  }
}

/* ───────────────── 属性面板的纵向三块（几何 / 物理 / 荷载） ───────────────── */

/**
 * 区块标题的 `id`：三块同时可见，每块用一个**唯一**标题 id 做 `aria-labelledby`。
 *
 * 之前标签页的 `bio-properties-tab-*` / `bio-properties-panel-*` id 已随标签机制
 * 删除——三块同时渲染时那些 id 只有当前标签那一份，留着会让引用了不存在节点的
 * `aria-labelledby` 变成坏引用。
 */
function propertyBlockHeadingId(block) {
  return `bio-properties-block-${normalizePropertyTab(block)}-heading`
}

/**
 * 一块属性区：小标题 + 该块的全部内容（表 / 只读块 / 提示 / 动作）。
 *
 * 即使块内没有行也**不隐藏整块**：标题 + 块内空态让用户知道“这一类的字段确实
 * 没有”，而不是以为面板少画了一块。块的视觉分隔（分隔线 / 间距）在
 * `PROPERTIES_STYLES` 里，用 token 表达。
 */
function renderPropertiesBlock(block, children) {
  const id = normalizePropertyTab(block)
  return h(
    'section',
    {
      class: `bio-properties-block bio-properties-block-${id}`,
      dataset: { block: id },
      ariaLabelledby: propertyBlockHeadingId(id),
    },
    h(
      'h4',
      { class: 'bio-properties-block-title', id: propertyBlockHeadingId(id) },
      propertyTabLabel(id),
    ),
    ...children,
  )
}

/**
 * 块内空态。
 *
 * 多选交集为空时，几何块沿用既有的「所选实体没有共同的属性项」文案；其余情况
 * 用各块自己的“没有可显示的…”文案。空态是块内容，不替代块标题。
 */
function renderPropertiesBlockEmpty(block, properties) {
  const id = normalizePropertyTab(block)
  const key =
    id === 'geometry' && properties?.multiEmpty === true
      ? 'workbench.properties.multi-empty'
      : `workbench.properties.block.${id}-empty`
  return h(
    'p',
    { class: `bio-properties-message bio-properties-block-empty bio-properties-block-${id}-empty` },
    t(key),
  )
}

/**
 * 属性表格：语义 `<table>`，表头「属性 / 值」。
 *
 * 为什么不用 `dl` / 一行一个 FormRow：属性面板要回答“这一类有哪些字段、每项值是
 * 多少”，表格的表头与列对齐正好表达这个语义；读屏也能按行列读出“属性 = 值”。
 * 第二列用固定布局 + anywhere 换行，长来源串不会把右栏撑出宽度。
 */
function renderPropertiesTable(rows, className) {
  return h(
    'table',
    { class: className === undefined ? 'bio-properties-table' : `bio-properties-table ${className}` },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        h('th', { scope: 'col' }, t('workbench.properties.table.field')),
        h('th', { scope: 'col' }, t('workbench.properties.table.value')),
      ),
    ),
    h(
      'tbody',
      null,
      ...rows.map((item) =>
        h(
          'tr',
          null,
          h('th', { scope: 'row', class: 'bio-properties-table-key' }, item.label),
          h('td', { class: 'bio-properties-table-value' }, String(item.value)),
        ),
      ),
    ),
  )
}

/**
 * 荷载标签的表格：一个样式一组（组标题跨两列），组内每条荷载一行。
 *
 * 荷载不是普通属性：多选时它按**并集**列出（每行带构件号），不能套用
 * 几何 / 物理标签的交集规则。空态由调用方显示明确文案，不渲染空表。
 */
function renderLoadTable(loadTab) {
  if (loadTab?.empty === true) {
    return [
      h('p', { class: 'bio-properties-message bio-properties-loads-empty' }, loadTab.message),
      h('p', { class: 'bio-properties-hint' }, loadTab.hint),
    ]
  }
  const bodyRows = []
  for (const group of asArray(loadTab?.groups)) {
    bodyRows.push(
      h(
        'tr',
        { class: 'bio-properties-load-group-row', dataset: { role: 'load-group' } },
        h('th', { scope: 'colgroup', colspan: '2' }, group.title),
      ),
    )
    if (Array.isArray(group.cases) && group.cases.length > 0) {
      bodyRows.push(
        h(
          'tr',
          { class: 'bio-properties-load-cases-row' },
          h(
            'td',
            { colspan: '2', class: 'bio-properties-hint' },
            t('workbench.properties.loads.cases', { cases: group.cases.join('、') }),
          ),
        ),
      )
    }
    for (const item of group.items) {
      bodyRows.push(
        h(
          'tr',
          null,
          h('th', { scope: 'row', class: 'bio-properties-table-key' }, item.label),
          h('td', { class: 'bio-properties-table-value' }, String(item.value)),
        ),
      )
    }
  }
  const children = [
    h(
      'table',
      { class: 'bio-properties-table bio-properties-loads-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', { scope: 'col' }, t('workbench.properties.table.field')),
          h('th', { scope: 'col' }, t('workbench.properties.table.value')),
        ),
      ),
      h('tbody', null, ...bodyRows),
    ),
  ]
  if ((loadTab?.remaining ?? 0) > 0) {
    children.push(
      h(
        'p',
        { class: 'bio-properties-hint bio-properties-loads-more' },
        t('workbench.properties.loads.more', { count: loadTab.remaining }),
      ),
    )
  }
  return children
}

export const SURFACE_BEHAVIOR_OPTIONS = [
  'shell',
  'plate',
  'membrane',
  'tension-membrane',
  'none',
]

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
/** 面的角点坐标（v7 `member.joints` → `document.joints`；坏引用跳过）。 */
function surfaceJointPoints(document, member) {
  const points = []
  for (const jointId of memberJointIds(member)) {
    const point = jointPointOf(document, jointId)
    if (point !== undefined) points.push(point)
  }
  return points
}

function surfaceCornerCountOf(member) {
  return Array.isArray(member?.joints) ? member.joints.length : 0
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
  const corners = surfaceCornerCountOf(member)
  const triangle = corners === 3
  const orientation = surfaceOrientationInfo(view?.document, member)
  return {
    memberId,
    value: normalizeSurfaceBehavior(member?.surface?.behavior),
    // 倾斜面：纯板 / 纯膜的结点局部基由内核自动生成（P4.2），界面据此提示；
    // 三角形 / 坐标不合法时为 false（不编造朝向）。
    inclined: orientation?.inclined === true,
    locked: !canEditModel(view, 'property-apply'),
    // 三角面：shell / plate / membrane / none 都合法（none 按三角形形心划分 /
    // 单向条带导荷）；`tension-membrane`（张拉膜只有四边形 TL 膜）仍不可选。
    // 选了也一定被派生拒绝，不如不给这个选项。
    options: triangle
      ? SURFACE_BEHAVIOR_OPTIONS.filter(
          (behavior) => behavior !== 'tension-membrane',
        )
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
  if (edit.value === 'tension-membrane') {
    return [
      {
        role: 'surface-behavior-tension-membrane',
        text: t('workbench.properties.surfaceBehavior.tension-membrane'),
        error: false,
      },
    ]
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

export function surfaceOrientationInfo(document, member) {
  if (!isSurfaceKind(member?.kind)) return undefined
  // v7：面的角点坐标来自 `member.joints` → `document.joints`。
  const corners = surfaceJointPoints(document, member)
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

export function buildSurfaceGeometryInfo(document, member) {
  if (!isSurfaceKind(member?.kind)) return undefined
  const corners = surfaceJointPoints(document, member)
  if (corners.length !== 3 && corners.length !== 4) return undefined
  const points = corners.map((corner) =>
    Array.isArray(corner)
      ? corner.map((value) => (Number.isFinite(value) ? String(value) : '?')).join(', ')
      : '?',
  )
  // 面积 / 法向与校验器、视口同一算法：Newell 法向模长 = 2 × 面积；
  // 法向取 `surfaceOrientationInfo` 的归一化 e3（倾斜面与内核局部基同口径）。
  const origin = corners[0]
  let doubleArea = 0
  if (origin !== undefined && Array.isArray(origin)) {
    let nx = 0
    let ny = 0
    let nz = 0
    for (const [index, corner] of corners.entries()) {
      const next = corners[(index + 1) % corners.length]
      if (!Array.isArray(corner) || !Array.isArray(next)) continue
      const ax = corner[0] - origin[0]
      const ay = corner[1] - origin[1]
      const az = corner[2] - origin[2]
      const bx = next[0] - origin[0]
      const by = next[1] - origin[1]
      const bz = next[2] - origin[2]
      nx += ay * bz - az * by
      ny += az * bx - ax * bz
      nz += ax * by - ay * bx
    }
    doubleArea = Math.hypot(nx, ny, nz)
  }
  const orientation = surfaceOrientationInfo(document, member)
  return {
    cornerCount: corners.length,
    triangle: corners.length === 3,
    points,
    area: doubleArea / 2,
    normal: orientation?.normal,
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
  const sectionId = typeof section?.id === 'string' && section.id !== '' ? section.id : undefined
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
  const part = Array.isArray(section?.parts) ? section.parts[0] : undefined
  return {
    memberId,
    sectionId,
    sectionName: typeof section?.name === 'string' ? section.name : `#${String(sectionId ?? '?')}`,
    // v8 面截面：一个 part，形状 rect / circle；厚度就是 part 的宽 / 直径。
    partShape: part?.shape === 'circle' ? 'circle' : 'rect',
    partId: typeof part?.id === 'string' ? part.id : 'part-1',
    role: typeof part?.role === 'string' ? part.role : 'concrete',
    materialId: typeof part?.materialId === 'string' ? part.materialId : '',
    value: thickness,
    editable,
    locked,
    ...(reason === undefined ? {} : { reason }),
  }
}

/**
 * `POST /api/struct/definitions/surface-section { action:'update', id, section:{...} }`。
 *
 * 请求体保留截面的名字 / part 形状 / 材料，只替换厚度；v8 的厚度同时是 part
 * 的几何（rect 的 width/height 或 circle 的 diameter），两者必须一致。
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
  const part =
    edit.partShape === 'circle'
      ? {
          id: edit.partId,
          role: edit.role,
          materialId: edit.materialId,
          shape: 'circle',
          diameter: thicknessMetres,
        }
      : {
          id: edit.partId,
          role: edit.role,
          materialId: edit.materialId,
          shape: 'rect',
          width: thicknessMetres,
          height: thicknessMetres,
        }
  const fetchPayload = {
    action: 'update',
    id: edit.sectionId,
    section: {
      name: edit.sectionName,
      family: 'surface',
      kind: 'uniform',
      parts: [part],
      thickness: thicknessMetres,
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

/* ───────────────── 属性分类标签（几何 / 物理 / 荷载） ─────────────────
 *
 * 分类在**数据层**完成，渲染层只负责把当前标签的行画出来。理由：
 *  - 同一份 `buildProperties` 结果同时供原语路径与旧 DOM 路径使用，分类只能
 *    有一处，否则两个宿主的“化学属性在哪一页”会漂移；
 *  - 测试可以直接断言“每一行恰好属于一个标签”，不需要把面板挂起来读样式。
 *
 * 行的分类按**字段语义**而不是选中类型：材料 E 在构件 / 材料 / 多选里都属物理。
 * 唯一按选中类型区分的是“来源”这类行——截面的来源是物理性能的可追溯性，
 * 分组属性只是分组身份，两者都叫“属性”但不能混为一谈。
 */

export const PROPERTY_TABS = Object.freeze(['geometry', 'physical', 'loads'])

export const PROPERTY_TAB_LABEL_KEYS = Object.freeze({
  geometry: 'workbench.properties.tab.geometry',
  physical: 'workbench.properties.tab.physical',
  loads: 'workbench.properties.tab.loads',
})

/** 荷载列表上限：右栏只有约 240px 高，超过一屏的明细没人会逐条读。 */
export const PROPERTY_LOAD_LIMIT = 20

/** 未知 / 缺省一律回几何：标签页永远有一个合法选中项。 */
export function normalizePropertyTab(value) {
  return PROPERTY_TABS.includes(value) ? value : 'geometry'
}

/** 标签显示名（调用时才翻译：切语言只重画，不重新 import）。 */
export function propertyTabLabel(tab) {
  const key = PROPERTY_TAB_LABEL_KEYS[normalizePropertyTab(tab)]
  return t(key)
}

/**
 * 物理标签的字段标签。
 *
 * 为什么按 label 分类而不是在 `row()` 上加参数：行的 label 已经是**用户看到的
 * 同一份文案**，按它分类不会出现“数据层标了 tab、渲染层又按 label 过滤”
 * 的两套真相。新增物理行时把 label 的 i18n key 加进这里即可；漏加会落到几何，
 * 由分类测试兜底（每行必须恰好在一个标签里，且物理集合按预期）。
 */
const PHYSICAL_ROW_LABEL_KEYS = Object.freeze([
  'workbench.material',
  'workbench.elastic-modulus',
  'workbench.density',
  'workbench.poisson-ratio',
  'workbench.thermal-expansion',
  'workbench.section-source',
  'workbench.material-source',
  'workbench.source',
  'workbench.properties.thickness',
  'workbench.surfaceBehavior',
  'workbench.properties.releases',
  'workbench.properties.support.preset',
  'workbench.properties.support.dofs',
  'workbench.properties.support.spring-dofs',
  'workbench.properties.support.springs',
  'workbench.properties.support.settlement',
  'workbench.properties.axes',
  'workbench.rigid-link.dofs',
  'workbench.rigid-link.source-of-mask',
  'workbench.rigid-link.analysis-scope',
  'workbench.rigid-link.limitation',
  'workbench.common-material',
])

function physicalRowLabels() {
  return new Set(PHYSICAL_ROW_LABEL_KEYS.map((key) => t(key)))
}

function isPhysicalRow(row) {
  const label = String(row?.label ?? '')
  if (physicalRowLabels().has(label)) return true
  // 连接刚度的 6 行是动态标签（`平动 UX` / `转动 RX`），按前缀归类，
  // 不去枚举 12 个中英文组合。
  return (
    label.startsWith(`${t('workbench.link.translation')} `) ||
    label.startsWith(`${t('workbench.link.rotation')} `)
  )
}

/* ─────────────────────────── 荷载标签的数据层 ─────────────────────────── */

const NODAL_COMPONENT_SPECS = Object.freeze([
  { key: 'fx', label: 'FX', format: toDisplayForce },
  { key: 'fy', label: 'FY', format: toDisplayForce },
  { key: 'fz', label: 'FZ', format: toDisplayForce },
  { key: 'mx', label: 'MX', format: toDisplayMoment },
  { key: 'my', label: 'MY', format: toDisplayMoment },
  { key: 'mz', label: 'MZ', format: toDisplayMoment },
])

const DISPLACEMENT_COMPONENT_SPECS = Object.freeze([
  { key: 'ux', label: 'UX', format: toDisplayLength },
  { key: 'uy', label: 'UY', format: toDisplayLength },
  { key: 'uz', label: 'UZ', format: toDisplayLength },
  { key: 'rx', label: 'RX', format: toDisplayRotation },
  { key: 'ry', label: 'RY', format: toDisplayRotation },
  { key: 'rz', label: 'RZ', format: toDisplayRotation },
])

const LOAD_DIRECTION_LABEL_KEYS = Object.freeze({
  'global-X': 'workbench.global-x',
  'global-Y': 'workbench.global-y',
  'global-Z': 'workbench.global-z',
  gravity: 'workbench.gravity',
  'local-u': 'workbench.local-u',
  'local-v': 'workbench.local-v',
  'local-w': 'workbench.local-w',
})

function directionText(direction) {
  const key = LOAD_DIRECTION_LABEL_KEYS[direction]
  return key === undefined ? String(direction ?? '—') : t(key)
}

function formatComponents(components, specs) {
  const parts = []
  for (const spec of specs) {
    const value = finiteNumber(components?.[spec.key])
    // 0 分量不占行：文档要求“至少一个非零”，把所有 0 也列出来只会淹没真正的值。
    if (value === undefined || value === 0) continue
    parts.push(`${spec.label} ${spec.format(value)}`)
  }
  return parts.length === 0 ? '—' : parts.join(' · ')
}

/** 加载条目 → 一行可读数字；未知 kind 只报类型，不猜字段。 */
function loadValueText(load, document) {
  if (load === null || typeof load !== 'object') return t('workbench.unknown')
  switch (load.kind) {
    case 'nodal': {
      // 重力形式没有 components：显示方向 + q（q > 0 向下），不要把 q 当成缺失。
      if (load.direction === 'gravity') {
        return `${directionText('gravity')} · q ${toDisplayForce(load.q)}`
      }
      return formatComponents(load.components, NODAL_COMPONENT_SPECS)
    }
    case 'line': {
      const q2 = finiteNumber(load.q2)
      const q = toDisplayLineLoad(load.q)
      const magnitude =
        q2 === undefined || q2 === finiteNumber(load.q) ? `q ${q}` : `q_i ${q} · q_j ${toDisplayLineLoad(q2)}`
      return `${directionText(load.direction)} · ${magnitude}`
    }
    case 'surface': {
      const member = membersById(document).get(load.member)
      return (
        `${directionText(load.direction)} · q ${toDisplaySurfaceLoad(load.q)} · ` +
        t('workbench.properties.loads.transfer', { value: surfaceTransferText(load, member) })
      )
    }
    case 'face-pressure':
      return t('workbench.properties.loads.face-pressure', {
        face: String(finiteNumber(load.face) ?? '—'),
        q: toDisplaySurfaceLoad(load.q),
      })
    case 'temperature': {
      const parts = [t('workbench.properties.loads.temperature', { value: toDisplayTemperatureDelta(load.dtUniform) })]
      const gradient = finiteNumber(load.dtGradient)
      if (gradient !== undefined && gradient !== 0) {
        parts.push(t('workbench.properties.loads.temperature-gradient', {
          value: toDisplayTemperatureDelta(gradient),
        }))
      }
      const alpha = finiteNumber(load.alpha)
      if (alpha !== undefined) {
        parts.push(t('workbench.properties.loads.temperature-alpha', { value: formatNumber(alpha) }))
      }
      return parts.join(' · ')
    }
    case 'strain':
      // 两种形态：面内三分量（eps 数组）或杆系标量（eps0）。
      if (Array.isArray(load.eps)) {
        return t('workbench.properties.loads.strain-surface', {
          ex: formatNumber(load.eps[0]),
          ey: formatNumber(load.eps[1]),
          gxy: formatNumber(load.eps[2]),
        })
      }
      return t('workbench.properties.loads.strain', {
        value: formatNumber(load.eps0),
      })
    case 'displacement':
      return formatComponents(load.components, DISPLACEMENT_COMPONENT_SPECS)
    default:
      return t('workbench.tables.unknown-load-type', { kind: String(load.kind ?? '?') })
  }
}

function memberText(memberId) {
  return t('workbench.properties.loads.member', { id: String(memberId) })
}

/**
 * 荷载是否作用在这个目标上；返回 `{ memberId? , end?, jointId? }` 作为行内说明。
 *
 * - 节点荷载 / 强制位移：只按 **joint id** 精确匹配结点目标（ADR-0057：它们
 *   没有位置概念，不可能"属于构件的某一端"，所以构件行不再显示它们）；
 * - 其余荷载（线 / 面 / 温度 / 应变 / 面压力）：只匹配构件目标。
 */
function matchLoadTarget(targetIndex, load) {
  if (load === null || typeof load !== 'object') return undefined
  if (load.kind === 'nodal' || load.kind === 'displacement') {
    const jointId = finiteNumber(load.joint)
    if (jointId === undefined) return undefined
    return targetIndex.nodes.has(jointId) ? { jointId } : undefined
  }
  const memberId = finiteNumber(load.member)
  if (memberId === undefined) return undefined
  // 线荷载没有端部锚点（`load.end` 是 v6 遗留键，v7 文档里不存在）。
  return targetIndex.members.has(memberId) ? { memberId } : undefined
}

/**
 * 把荷载目标列表折成按 id 查询的索引。
 *
 * 为什么需要：大选集时目标有上万个、文档荷载有 5 万多条，原来的
 * `每条荷载 × 每个目标` 双重循环是 O(L×T)（实测 5k+5k 约 8 秒）。
 * 匹配规则本身只按 id 相等（节点荷载锚 joint、其余锚 member），所以建
 * 索引后每条荷载 O(1) 判定，结果与逐个目标尝试取第一个匹配完全一致。
 */
function indexLoadTargets(targets) {
  const members = new Map()
  const nodes = new Map()
  for (const target of targets) {
    if (target?.kind === 'member' && !members.has(target.memberId)) {
      members.set(target.memberId, target)
    } else if (target?.kind === 'node' && !nodes.has(target.nodeId)) {
      nodes.set(target.nodeId, target)
    }
  }
  return { members, nodes }
}

function loadTargetsOf(view) {
  const document = view?.document
  if (document === null || document === undefined) return []
  const selection = view?.selection
  const selectionSet = view?.selectionSet
  const multiMembers = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  const multiNodes = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
  if (selection?.kind !== 'group' && multiMembers.length + multiNodes.length > 1) {
    const targets = []
    for (const memberId of multiMembers) {
      const id = finiteNumber(memberId)
      if (id !== undefined && findDocumentById(document, 'members', id) !== undefined) {
        targets.push({ kind: 'member', memberId: id })
      }
    }
    for (const nodeId of multiNodes) {
      const target = nodeLoadTarget(document, finiteNumber(nodeId))
      if (target !== undefined) targets.push(target)
    }
    return targets
  }
  if (selection === null || selection === undefined) return []
  const id = finiteNumber(selection.id)
  if (selection.kind === 'member') {
    return id !== undefined && findDocumentById(document, 'members', id) !== undefined
      ? [{ kind: 'member', memberId: id }]
      : []
  }
  if (selection.kind === 'node') {
    const target = nodeLoadTarget(document, id)
    return target === undefined ? [] : [target]
  }
  // 截面 / 材料 / 分组 / 连接 / 刚性连接 / 其它：文档里没有“作用在它们身上”的荷载，
  // 明确返回空，让渲染层显示空态而不是捏造几行。支座也不是一种选择（ADR-0057）：
  // 选中支座行 = 选中结点，走上面的 `selection.kind === 'node'`。
  return []
}

function nodeLoadTarget(document, nodeId) {
  if (nodeId === undefined) return undefined
  // 与结点视图同口径：joint 有可读坐标才算结点视图里的一条。
  const point = jointPointOf(document, nodeId)
  if (point === undefined) return undefined
  // v7 按 joint **身份**匹配：节点荷载只锚 `joint`，不再猜"构件的哪一端"。
  return { kind: 'node', nodeId, point }
}

/** 工况引用样式的两种历史形状：`loads[].pattern`（名字）与 `patterns[].patternId`。 */
function caseRefMatchesPattern(ref, pattern) {
  if (ref === null || typeof ref !== 'object') return false
  const id = finiteNumber(ref.patternId)
  if (id !== undefined) return id === finiteNumber(pattern?.id)
  if (typeof ref.pattern === 'string') return ref.pattern === pattern?.name
  const patternId = finiteNumber(ref.pattern)
  return patternId !== undefined && patternId === finiteNumber(pattern?.id)
}

function caseNamesForPattern(document, pattern) {
  const names = []
  for (const loadCase of asArray(document?.loadCases)) {
    const refs = [...asArray(loadCase?.loads), ...asArray(loadCase?.patterns)]
    if (refs.some((ref) => caseRefMatchesPattern(ref, pattern))) {
      if (typeof loadCase?.name === 'string' && loadCase.name.length > 0) names.push(loadCase.name)
    }
  }
  return [...new Set(names)]
}

/** 顶层 `document.loads`（若宿主提供）按 pattern 名字/编号归组；当前文档模型用 patterns。 */
function topLevelLoadGroups(document) {
  const loads = Array.isArray(document?.loads) ? document.loads : []
  if (loads.length === 0) return []
  const byName = new Map()
  for (const load of loads) {
    const refs = []
    for (const key of ['pattern', 'patternId', 'loadPattern']) {
      if (load?.[key] !== undefined) refs.push(load[key])
    }
    if (Array.isArray(load?.loadPatterns)) refs.push(...load.loadPatterns)
    let pattern
    let name
    for (const ref of refs) {
      if (typeof ref === 'string') {
        pattern = asArray(document.patterns).find((item) => item?.name === ref)
        if (pattern !== undefined) {
          name = pattern.name
          break
        }
        if (name === undefined) name = ref
      } else {
        const refId = finiteNumber(ref)
        if (refId === undefined) continue
        pattern = asArray(document.patterns).find((item) => finiteNumber(item?.id) === refId)
        if (pattern !== undefined) {
          name = pattern.name
          break
        }
      }
    }
    const key = name ?? t('workbench.properties.loads.default-pattern')
    let group = byName.get(key)
    if (group === undefined) {
      group = { key: `document:${key}`, name: key, cases: [], loads: [] }
      byName.set(key, group)
    }
    group.loads.push(load)
    if (pattern !== undefined) group.cases = caseNamesForPattern(document, pattern)
  }
  return [...byName.values()]
}

function loadGroupsOf(document) {
  const groups = []
  for (const pattern of asArray(document?.patterns)) {
    if (pattern === null || typeof pattern !== 'object') continue
    const patternId = finiteNumber(pattern.id)
    const name =
      typeof pattern.name === 'string' && pattern.name.length > 0
        ? pattern.name
        : t('workbench.properties.loads.pattern-label', { id: String(patternId ?? '?') })
    groups.push({
      key: `pattern:${String(patternId ?? groups.length)}`,
      patternId,
      name,
      cases: caseNamesForPattern(document, pattern),
      loads: asArray(pattern.loads),
    })
  }
  groups.push(...topLevelLoadGroups(document))
  return groups
}

function emptyLoadTab() {
  return {
    empty: true,
    message: t('workbench.properties.loads.empty'),
    hint: t('workbench.properties.loads.hint'),
    total: 0,
    shown: 0,
    remaining: 0,
    groups: [],
  }
}

/**
 * 构造荷载标签。
 *
 * 目标规则（与「荷载」页的施加目标同一套文档锚定，ADR-0057）：
 *  - 构件：`load.member === 构件 id`，线 / 面 / 温度 / 应变 / 面压力 5 种 kind；
 *  - 节点：只收锚在该 **joint id** 的 **节点荷载 / 强制节点位移**（它们没有
 *    位置概念，不属于任何构件行）；分布荷载没有“只作用于节点”的文档表达；
 *  - 支座不是独立选择：选中带支座的结点行即 `kind:'node'`，走同一套 joint 匹配；
 *  - 截面 / 材料 / 分组 / 连接：没有荷载目标，返回空态。
 *
 * 多选取并集；同一 `pattern + 下标` 的荷载只出现一次。上限 20 条，剩下只报数量。
 */
export function buildLoadTab(view) {
  const document = view?.document
  const targets = loadTargetsOf(view)
  if (document === null || document === undefined || targets.length === 0) {
    return emptyLoadTab()
  }
  const targetIndex = indexLoadTargets(targets)
  const entries = []
  const seen = new Set()
  for (const group of loadGroupsOf(document)) {
    for (let index = 0; index < group.loads.length; index += 1) {
      const load = group.loads[index]
      const matched = matchLoadTarget(targetIndex, load)
      if (matched === undefined) continue
      const key = `${group.key}:${index}`
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({ group, load, index, matched })
    }
  }
  if (entries.length === 0) return emptyLoadTab()

  const selection = view?.selection
  // 多选、结点必须写清荷载作用在哪一根构件上；单根构件不重复写自己。
  const includeMember = targets.length > 1 || selection?.kind === 'node'
  const shownEntries = entries.slice(0, PROPERTY_LOAD_LIMIT)
  const groups = []
  for (const entry of shownEntries) {
    let group = groups.find((item) => item.key === entry.group.key)
    if (group === undefined) {
      group = {
        key: entry.group.key,
        title: entry.group.name,
        cases: entry.group.cases,
        patternId: entry.group.patternId,
        items: [],
      }
      groups.push(group)
    }
    const parts = [loadValueText(entry.load, document)]
    // 节点荷载的 matched 只有 jointId：它不"落在某根构件上"，不写构件说明。
    if (includeMember && typeof entry.matched.memberId === 'number') {
      parts.push(memberText(entry.matched.memberId))
    }
    group.items.push({
      key: `${entry.group.key}:${entry.index}`,
      label: loadTypeLabel(entry.load.kind),
      value: parts.join(' · '),
      // 编辑入口需要定位到"哪个样式下的第几条"；只读展示不读这两个字段。
      loadIndex: entry.index,
      load: entry.load,
    })
  }
  return {
    empty: false,
    message: '',
    hint: '',
    total: entries.length,
    shown: shownEntries.length,
    remaining: entries.length - shownEntries.length,
    groups,
  }
}

function attachPropertyTabs(properties, view) {
  const rows = Array.isArray(properties?.rows) ? properties.rows : []
  for (const item of rows) item.tab = isPhysicalRow(item) ? 'physical' : 'geometry'
  return {
    ...properties,
    rows,
    tabs: {
      geometry: rows.filter((item) => item.tab === 'geometry'),
      physical: rows.filter((item) => item.tab === 'physical'),
      loads: buildLoadTab(view),
    },
  }
}

function buildPropertiesCore(view) {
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
  // 构件 / 节点 / 编组是数字 id；v8 的截面 / 材料是字符串 id（sec-1 / mat-1）。
  const rawId = selection.id
  const id = finiteNumber(rawId)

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
    // 索（P4-A）：单元类型恒为 cable，只能非线性静力求解；面积 / 预应变是
    // 用户最关心的两个输入。索没有 I / J，属性里不出现"A/Iy/Iz/J"那几行。
    if (member?.kind === 'cable') {
      rows.push(row(t('workbench.properties.cable.element'), 'cable'))
      rows.push(row(t('workbench.properties.cable.analysis'), t('workbench.properties.cable.analysis-value')))
      rows.push(
        row(
          t('workbench.properties.cable.prestrain'),
          typeof member.prestrain === 'number' && Number.isFinite(member.prestrain)
            ? String(member.prestrain)
            : '0',
        ),
      )
    }
    if (isSolid) {
      const vertexCount = solidVertexCount(member)
      const elementType = solidElementTypeForView(member, view)
      rows.push(row(t('workbench.properties.solid.element'), elementType ?? '—'))
      rows.push(row(t('workbench.properties.solid.vertices'), String(vertexCount)))
      const vertices = memberJointIds(member)
      for (let index = 0; index < vertices.length; index += 1) {
        rows.push(
          row(
            t('workbench.properties.solid.vertex', { index: String(index + 1) }),
            toDisplayPoint(jointPointOf(document, vertices[index])),
          ),
        )
      }
    }

    // 面构件：单元类型由**面行为 + 分析类型**决定（P4.1 / P4.2）。
    if (member?.kind === 'surface') {
      const nonlinear = analysisIsNonlinear(view)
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

    // v8：构件只有 sectionId（字符串），材料在截面的 parts 里。悬空 / 未指定
    // 都如实显示——不拿"材料由截面决定"掩盖一条坏引用。
    const sectionId = typeof member.sectionId === 'string' && member.sectionId !== '' ? member.sectionId : undefined
    if (sectionId === undefined) {
      rows.push(row(t('workbench.section'), t('workbench.unspecified')))
    } else if (section === undefined) {
      rows.push(row(t('workbench.section'), `#${sectionId}${t('workbench.not-in-document')}`))
    } else {
      rows.push(
        row(
          t('workbench.section'),
          `${String(section.name ?? t('workbench.unnamed-section'))} #${String(section.id)}`,
        ),
      )
      rows.push(row(t('workbench.properties.section-family'), sectionFamilyLabel(section.family)))
      if (section.family !== 'solid' && section.family !== 'cable') {
        rows.push(row(t('workbench.dimensions'), sectionDimensions(section, document?.materials)))
        const parts = asArray(section.parts).map((part) => partLabel(part))
        if (parts.length > 0) {
          rows.push(row(t('workbench.properties.section-parts'), parts.join('；')))
        }
      }
      if (section.family === 'cable') {
        // 索截面只有面积 A（无 I / J）；面积存 m²，界面按 mm² 显示。
        const area =
          typeof section.area === 'number' && Number.isFinite(section.area)
            ? `${formatNumber(section.area * 1e6)} mm²`
            : '—'
        rows.push(row(t('workbench.properties.cable.area'), area))
        rows.push(
          row(
            t('workbench.properties.cable.axial-stiffness'),
            typeof section.area === 'number' && Number.isFinite(section.area)
              ? `EA=${formatDerivedValue(section.area * (Number(document?.materials?.find((m) => m.id === section.materialId)?.elastic?.E ?? 0) * 1000))} N`
              : '—',
          ),
        )
      }
      if (section.kind === 'composite') {
        const reference = referenceMaterialName(section, document?.materials)
        if (reference !== '') {
          rows.push(row(t('workbench.properties.section-reference-material'), reference))
        }
        const parameters = compositeParameterText(section)
        if (parameters !== '') {
          rows.push(row(t('workbench.properties.section-composite-parameters'), parameters))
        }
      }
      rows.push(row(t('workbench.section-source'), formatOrigin(section.origin)))
    }

    // 张拉膜预张力（P4-B）：只有 behavior=tension-membrane 会读截面的
    // prestrainX/prestrainY。这里只显示应变（无量纲，负值 = 预张）；
    // 换算成单位宽度预张力需要 E / t / ν，属报告口径，不在属性面板重算。
    if (memberSurfaceBehaviorOf(member) === 'tension-membrane') {
      const prestrain = [section?.prestrainX, section?.prestrainY]
        .map((value) =>
          typeof value === 'number' && Number.isFinite(value) ? formatNumber(value) : '0',
        )
        .join(' / ')
      rows.push(row(t('workbench.properties.surface.prestrain'), prestrain))
    }

    // 面构件：所引用截面的**厚度**单独一行。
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

    // 材料：从截面 parts（或体块的 SolidSection.materialId）解析。同一截面引用
    // 多种材料（SRC / CFST）时按 part 顺序列全，不取"第一个"冒充唯一材料。
    const materials = section === undefined ? [] : sectionMaterialsOf(section, document?.materials)
    if (section === undefined) {
      rows.push(row(t('workbench.material'), t('workbench.unspecified')))
    } else if (materials.length === 0) {
      rows.push(row(t('workbench.material'), t('workbench.not-in-document')))
    } else {
      rows.push(
        row(
          t('workbench.material'),
          materials
            .map((material) => {
              const grade =
                typeof material.grade === 'string' && material.grade.trim() !== ''
                  ? ` ${material.grade}`
                  : ''
              return `${String(material.name ?? t('workbench.unnamed-material'))}${grade}（${labelFor(MATERIAL_KIND_LABELS, material.kind)}）`
            })
            .join('；'),
        ),
      )
      rows.push(
        row(
          t('workbench.elastic-modulus'),
          materials
            .map((material) => `${String(material.name ?? '')} ${modulusMpaText(material.elastic?.E)}`)
            .join('；'),
        ),
      )
      rows.push(
        row(
          t('workbench.density'),
          materials
            .map((material) => `${String(material.name ?? '')} ${densityText(material.elastic?.density)}`)
            .join('；'),
        ),
      )
      if (materials.length === 1) {
        rows.push(row(t('workbench.material-source'), formatOrigin(materials[0].origin)))
      }
    }

    // 框架截面的派生量（换算截面法；与属性面板 / 求解同源）。注册表未就绪时
    // 返回 undefined——界面显示 `—`，不按矩形等效猜数。
    if (section !== undefined && section.family === 'frame') {
      const derived = frameSectionDerived(section, document?.materials)
      if (derived !== undefined) {
        rows.push(
          row(
            t('workbench.properties.section-properties'),
            `A=${formatDerivedValue(derived.A)} m² · Iv=${formatDerivedValue(derived.Iv)} m⁴ · ` +
              `Iw=${formatDerivedValue(derived.Iw)} m⁴ · J=${formatDerivedValue(derived.J)} m⁴`,
          ),
        )
        rows.push(
          row(
            t('workbench.properties.section-stiffness'),
            `EA=${formatDerivedValue(derived.EA)} N · EIv=${formatDerivedValue(derived.EIv)} N·m² · ` +
              `EIw=${formatDerivedValue(derived.EIw)} N·m² · GJ=${formatDerivedValue(derived.GJ)} N·m²`,
          ),
        )
        rows.push(
          row(
            t('workbench.properties.section-mass'),
            `${formatDerivedValue(derived.massPerLength)} kN/m`,
          ),
        )
      }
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
      // `key` 是渲染层把这一行换成可编辑行（P330）的稳定标识，不是业务字段。
      rows.push({
        key: 'beta',
        label: 'β',
        value:
          orientation.unavailable === undefined
            ? toDisplayAngle(
                typeof member.beta === 'number' && Number.isFinite(member.beta) ? member.beta : 0,
              )
            : '—',
      })
      rows.push({
        key: 'offsets',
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
      rows.push({
        key: 'surface-behavior',
        label: t('workbench.surfaceBehavior'),
        value: labelFor(SURFACE_BEHAVIOR_LABELS, normalizeSurfaceBehavior(behavior)),
      })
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
    // 变截面只读回显：几何页（label 稳定，多选按既有交集规则得到「多种」/隐藏）。
    const taperValue = isFrameMemberKind(member.kind)
      ? formatMemberTaperValue(member, document)
      : undefined
    if (taperValue !== undefined) {
      rows.push(row(t('workbench.properties.taper'), taperValue))
    }
    // 端部释放只读回显：属性面板不再有复选框，值仍必须看得到（用户改之前
    // 先要确认现在是什么）。编辑在「指定 → 框架 → 端部释放…」。
    if (isFrameMemberKind(member.kind)) {
      rows.push(row(t('workbench.properties.releases'), formatMemberReleases(member)))
    }

    // 三角面的几何只读块（P6.2）：显示角点坐标 + 说明"几何编辑归 P6.3"。
    // 四角面保持原有行为（没有额外的只读块）。
    const surfaceBehaviorEdit = buildSurfaceBehaviorEdit(view, member)
    const surfaceNotes =
      surfaceBehaviorEdit === undefined
        ? undefined
        : surfaceBehaviorNotices(surfaceBehaviorEdit).map((notice) => notice.text)
    const surfaceGeometry = buildSurfaceGeometryInfo(document, member)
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
      guidance: true,
      // 只读数据也带上：对话框 / 测试要按同一口径读"当前值 / 选项 / 服务端原文"，
      // 但它们不参与渲染、也没有任何提交路径。
      ...(surfaceBehaviorEdit === undefined ? {} : { surfaceBehaviorEdit }),
      ...(surfaceThicknessEdit === undefined ? {} : { surfaceThicknessEdit }),
      ...(surfaceNotes === undefined ? {} : { surfaceNotes }),
      ...(surfaceGeometry === undefined ? {} : { surfaceGeometry }),
      ...(solidNotes === undefined ? {} : { solidNotes }),
      ...(solidIssues === undefined ? {} : { solidIssues }),
    }
  }

  if (kind === 'node') {
    // 结点列表直接来自 `document.joints`；没有构件引用的 joint 就是孤立节点，
    // 面板同样显示坐标（用户需要能确认自己点画在哪）。
    const node = findNodeView(document, id)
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
    // 支座 / 局部坐标系是**结点属性**（ADR-0057）：结点页直接显示，不再有
    // "关联支座 N 个"这种独立实体计数（一个结点最多一个支座）。
    const support = node.support
    const csys = buildJointCsys({ id: node.id, csys: node.csys })
    const supportRows =
      support === undefined
        ? [row(t('workbench.node-support'), t('workbench.node-support-free'))]
        : [
            row(t('workbench.node-support'), labelFor(SUPPORT_PRESET_LABELS, support.preset)),
            row(t('workbench.properties.support.dofs'), formatSupportDofs(supportFixedMaskOf(support))),
            ...(supportSpringDofNamesOf(support).length === 0
              ? []
              : [
                  row(
                    t('workbench.properties.support.spring-dofs'),
                    supportSpringDofNamesOf(support).join(' '),
                  ),
                ]),
            ...(support.springs === undefined
              ? []
              : [row(t('workbench.properties.support.springs'), formatSixDof(support.springs))]),
            ...(support.settlement === undefined
              ? []
              : [
                  row(
                    t('workbench.properties.support.settlement'),
                    formatSixDof(support.settlement),
                  ),
                ]),
          ]
    const rows = [
      row(t('workbench.entity'), t('workbench.entity-node', { id: String(node.id) })),
      row(t('workbench.coordinates'), `${toDisplayPoint(node.point)} ${lengthUnit()}`),
      row(t('workbench.node-members'), t('workbench.count-roots', { count: node.memberIds.length })),
      ...supportRows,
      row(
        t('workbench.properties.node-mass'),
        Array.isArray(node.mass)
          ? formatSixDof(node.mass)
          : t('workbench.properties.node-mass-none'),
      ),
      // 局部坐标系只读回显：跟随全局时写明，自定义时逐行给出三行局部基。
      // 编辑走「指定 → 节点 → 节点局部轴…」（写的是 `joint.csys`，不再写支座）。
      row(
        t('workbench.properties.axes'),
        csys.currentRows.length === 0
          ? t('workbench.properties.axes.none')
          : `${csys.currentLabel}  ${csys.currentRows.join(' / ')}`,
      ),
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
    }
  }

  if (kind === 'section') {
    const section = findSectionDefinitionById(document, rawId)
    if (section === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.section-missing', { id: String(rawId ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }
    const materials = document?.materials ?? []
    const rows = [
      row(t('workbench.entity'), t('workbench.entity-section', { id: String(section.id) })),
      row(t('workbench.name'), String(section.name ?? '—')),
      row(t('workbench.properties.section-family'), sectionFamilyLabel(section.family)),
      ...(section.family === 'solid'
        ? []
        : [row(t('workbench.dimensions'), sectionDimensions(section, materials))]),
    ]
    if (section.family === 'solid') {
      const material = materials.find((item) => item?.id === section.materialId)
      rows.push(
        row(
          t('workbench.material'),
          material === undefined
            ? `#${String(section.materialId ?? '')}${t('workbench.not-in-document')}`
            : `${String(material.name ?? '')}（${labelFor(MATERIAL_KIND_LABELS, material.kind)}）`,
        ),
      )
    } else {
      rows.push(
        row(
          t('workbench.properties.section-kind'),
          section.kind === 'composite'
            ? `${t('workbench.properties.section-composite')} ${String(section.composite?.type ?? '')}`.trim()
            : t('workbench.properties.section-uniform'),
        ),
      )
      if (section.kind === 'composite') {
        const reference = referenceMaterialName(section, materials)
        if (reference !== '') {
          rows.push(row(t('workbench.properties.section-reference-material'), reference))
        }
        const parameters = compositeParameterText(section)
        if (parameters !== '') {
          rows.push(row(t('workbench.properties.section-composite-parameters'), parameters))
        }
      }
      for (const part of asArray(section.parts)) {
        rows.push(
          row(
            t('workbench.properties.section-part', {
              id: String(part?.id ?? '?'),
              role: String(part?.role ?? ''),
            }),
            `${partLabel(part)}${part?.materialId === undefined ? '' : ` · ${materialNameOf(materials, part.materialId)}`}`,
          ),
        )
      }
      const materialNames = asArray(section.parts)
        .map((part) => materialNameOf(materials, part?.materialId))
        .filter((text) => text !== '')
      if (materialNames.length > 0) {
        rows.push(row(t('workbench.material'), [...new Set(materialNames)].join('；')))
      }
      if (section.family === 'frame') {
        const derived = frameSectionDerived(section, materials)
        if (derived !== undefined) {
          rows.push(
            row(
              t('workbench.properties.section-properties'),
              `A=${formatDerivedValue(derived.A)} m² · Iv=${formatDerivedValue(derived.Iv)} m⁴ · ` +
                `Iw=${formatDerivedValue(derived.Iw)} m⁴ · J=${formatDerivedValue(derived.J)} m⁴`,
            ),
          )
          rows.push(
            row(
              t('workbench.properties.section-stiffness'),
              `EA=${formatDerivedValue(derived.EA)} N · EIv=${formatDerivedValue(derived.EIv)} N·m² · ` +
                `EIw=${formatDerivedValue(derived.EIw)} N·m² · GJ=${formatDerivedValue(derived.GJ)} N·m²`,
            ),
          )
          rows.push(
            row(
              t('workbench.properties.section-mass'),
              `${formatDerivedValue(derived.massPerLength)} kN/m`,
            ),
          )
        }
      }
      if (section.family === 'surface') {
        rows.push(
          row(
            t('workbench.properties.thickness'),
            typeof section.thickness === 'number'
              ? `${millimetreText(section.thickness)} mm`
              : '—',
          ),
        )
      }
    }
    rows.push(row(t('workbench.source'), formatOrigin(section.origin)))
    return {
      empty: false,
      message: '',
      title: t('workbench.section-title', { name: String(section.name ?? `#${section.id}`) }),
      rows,
    }
  }

  if (kind === 'material') {
    const material = findDocumentById(document, 'materials', rawId)
    if (material === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.material-missing', { id: String(rawId ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }
    const summary = materialSummary(material)
    const design = summary?.design ?? {}
    const designEntries = Object.entries(design)
    return {
      empty: false,
      message: '',
      title: t('workbench.material-title', { name: String(material.name ?? `#${material.id}`) }),
      rows: [
        row(t('workbench.entity'), t('workbench.entity-material', { id: String(material.id) })),
        row(t('workbench.name'), String(material.name ?? '—')),
        row(t('workbench.kind'), labelFor(MATERIAL_KIND_LABELS, material.kind)),
        ...(typeof material.grade === 'string' && material.grade !== ''
          ? [row(t('workbench.properties.grade'), material.grade)]
          : []),
        row(t('workbench.elastic-modulus'), modulusMpaText(material.elastic?.E)),
        row(t('workbench.density'), densityText(material.elastic?.density)),
        row(
          t('workbench.poisson-ratio'),
          typeof material.elastic?.nu === 'number' ? String(material.elastic.nu) : t('workbench.not-given'),
        ),
        row(
          t('workbench.thermal-expansion'),
          typeof material.elastic?.alpha === 'number'
            ? `${material.elastic.alpha} 1/℃`
            : t('workbench.not-given'),
        ),
        ...designEntries.map(([key, value]) =>
          row(t('workbench.properties.design-strength', { key }), `${formatNumber(value)} MPa`),
        ),
        row(t('workbench.source'), formatOrigin(material.origin)),
      ],
    }
  }

  if (kind === 'link') {
    // v7 把 Link 并入 `members`（`kind: 'link'`）；不再有独立的 `document.links`。
    const link = linkMemberById(document, id)
    if (link === undefined) {
      return {
        empty: false,
        message: t('workbench.link.missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
        warnings: [],
      }
    }
    const positions = linkJointPoints(document, link)
    const name = typeof link.name === 'string' && link.name.length > 0 ? link.name : '—'
    const ground = linkGroundText(link)
    const axesText = linkAxesText(link)
    const propertyRows = linkPropertyRowsOf(document, link)
    const rows = [
      row(t('workbench.link.id'), `#${String(finiteNumber(link.id) ?? '?')}`),
      row(t('workbench.link.name'), name),
      row(t('workbench.link.endpoint1'), formatLinkPoint(positions[0])),
      row(
        t('workbench.link.endpoint2'),
        ground === undefined ? formatLinkPoint(positions[1]) : t('workbench.link.ground-label'),
      ),
      row(t('workbench.link.beta'), linkBetaText(link)),
      ...(axesText === undefined
        ? []
        : [row(t('workbench.link.link-axes'), axesText)]),
      ...(ground === undefined ? [] : [row(t('workbench.link.link-ground'), ground)]),
      ...(propertyRows === undefined
        ? linkStiffnessRows(link).map((spec) =>
            row(`${t(`workbench.link.${spec.kind}`)} ${spec.axis}`, spec.value),
          )
        : [
            ...propertyRows.map((entry) => row(entry.label, entry.value)),
            // 并存时以 linkPropertyId 为准；明确告诉用户旧简写被忽略，不静默。
            ...(Array.isArray(link.stiffness)
              ? [
                  row(
                    t('workbench.link.property-legacy-ignored'),
                    t('workbench.link.property-legacy-ignored-value'),
                  ),
                ]
              : []),
          ]),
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
    const positions = rigidLinkJointPoints(document, rigidLink)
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
      // v7 的 Link 也在 members 里；它由下面的 `links` 单独计数，不能算两遍。
      const members = asArray(document.members).filter(
        (member) =>
          member?.kind !== 'link' &&
          Array.isArray(member?.groupIds) &&
          member.groupIds.some((groupId) => finiteNumber(groupId) === group.id),
      )
      const counts = { frame: 0, surface: 0, solid: 0 }
      for (const member of members) {
        if (member?.kind === 'frame' || member?.kind === 'surface' || member?.kind === 'solid') {
          counts[member.kind] += 1
        }
      }
      // 连接成员（P7.4）：v7 把 Link 并入 `members`（`kind: 'link'`），与构件同构。
      const links = asArray(document.members).filter(
        (member) =>
          member?.kind === 'link' &&
          Array.isArray(member?.groupIds) &&
          member.groupIds.some((groupId) => finiteNumber(groupId) === group.id),
      )
      // 节点成员（P7.4）：v7 按 **joint id** 引用（`group.jointIds`）；悬空数 =
      // 引用了文档里不存在的 joint，与校验器同一口径。
      const jointIds = Array.isArray(group.jointIds) ? group.jointIds : []
      let danglingNodes = 0
      for (const jointId of jointIds) {
        if (finiteNumber(jointId) === undefined) {
          danglingNodes += 1
          continue
        }
        if (findJoint(document, jointId) === undefined) danglingNodes += 1
      }
      const totalMembers = members.length + links.length + jointIds.length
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
              nodes: jointIds.length,
            }),
          ),
          row(
            t('workbench.group.node-count'),
            t('workbench.group.node-count-value', {
              count: jointIds.length,
              dangling: danglingNodes,
            }),
          ),
          row(t('workbench.group.color'), color === '' ? t('workbench.group.color-none') : color),
          ...(note === '' ? [] : [row(t('workbench.group.note'), note)]),
        ],
        // 面板里的显示颜色入口（写文档仍走服务端 edit()）。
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

/**
 * 对外入口：在原始字段清单上补分类与荷载标签。
 *
 * 包一层而不是在每个 return 里手工拼 `tabs`：原字段清单的 20 多个返回分支
 * 只要漏一处，某个选中类型就会缺标签；分类是**对整份 rows 的后处理**，
 * 只写一次即可保证“每行恰好一个标签”。
 */
export function buildProperties(view) {
  return attachPropertyTabs(buildPropertiesCore(view), view)
}

/** 派生警告行：红框正文原样显示（例如 `link-dangling-endpoint`）。 */
const WARNING_STYLE =
  'margin:8px 0 0;padding:6px 8px;border:1px solid var(--bio-error);border-radius:var(--bio-radius-md);' +
  'background:var(--bio-row);color:var(--bio-error-text);font-size:11.5px;line-height:1.5;white-space:pre-wrap'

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


/* ─────────────── 只读属性表：交给统一的 PropertyInspector ─────────────── */

/**
 * 检查器能力标记（`api.ui.PropertyInspector.capabilities`）。
 *
 * 只读面板不依赖 editable / validate 能力，但荷载表的“样式 → 工况 → 条目”
 * 三层结构需要 `subgroups`；旧宿主没有这个能力标记时退回平铺 vnode 表。
 * 能力是插件的判据，不猜宿主版本。
 */
function inspectorCapabilities(ui) {
  const caps = ui?.PropertyInspector?.capabilities
  return caps !== null && typeof caps === 'object' ? caps : undefined
}

/** 把一行普通属性映射成只读检查器行。 */
function readonlyInspectorRow(item, index) {
  const id = typeof item?.key === 'string' && item.key !== '' ? item.key : `row-${index}`
  return {
    id,
    label: String(item?.label ?? ''),
    // 值列当前已经按单位格式化好（`3e7 kPa`），检查器只负责显示，不再换算。
    value: item?.value === undefined || item?.value === null ? '' : String(item.value),
    readonly: true,
  }
}

/**
 * 几何 / 物理标签的行集合：**全部只读**。
 *
 * β / 偏心 / 面行为这些字段仍保留在表里（用户需要看到当前值），但不再换成
 * 输入框或下拉框；编辑统一在「指定」页对话框完成，面板自己不写文档。
 */
export function buildInspectorGroups(tab, rows) {
  const list = (Array.isArray(rows) ? rows : []).map((item, index) =>
    readonlyInspectorRow(item, index),
  )
  return [{ id: tab, rows: list }]
}

/** 荷载块：样式 = 跨列分组行，工况 = 跨列备注行，条目 = 只读行。 */
export function buildLoadInspectorGroups(loadTab) {
  const groups = (Array.isArray(loadTab?.groups) ? loadTab.groups : []).map((group) => {
    const cases = Array.isArray(group.cases) ? group.cases : []
    return {
      id: String(group.key ?? group.title ?? 'loads'),
      title: String(group.title ?? ''),
      ...(cases.length > 0
        ? { note: t('workbench.properties.loads.cases', { cases: cases.join('、') }) }
        : {}),
      // 既有业务定位器：p64/p112 等脚本按 data-role="load-group" 找样式行。
      dataset: { role: 'load-group' },
      rows: (Array.isArray(group.items) ? group.items : []).map((item) => ({
        id: String(item.key ?? item.label ?? 'load'),
        label: String(item.label ?? ''),
        value: item.value === undefined || item.value === null ? '' : String(item.value),
        readonly: true,
      })),
    }
  })
  return [{ id: 'loads', subgroups: groups }]
}

/** 选择身份进缓存键：换选中就重建检查器，行数据随下一帧 update 回填。 */
function inspectorSelectionKey(view) {
  const selection = view?.selection
  const kind = typeof selection?.kind === 'string' ? selection.kind : 'none'
  const id = selection?.id === undefined || selection?.id === null ? '' : String(selection.id)
  const members = Array.isArray(view?.selectionSet?.members) ? view.selectionSet.members.length : 0
  const nodes = Array.isArray(view?.selectionSet?.nodes) ? view.selectionSet.nodes.length : 0
  return `${kind}:${id}:${members}:${nodes}`
}

/**
 * 属性检查器槽位（P319）：把"属性 / 值"只读表交给统一的 PropertyInspector。
 *
 * 不放进 `REQUIRED_PRIMITIVES`：旧宿主 / 单测替身没有这个原语时，本函数退回
 * 原来的 vnode 表格（`renderPropertiesTable`），面板照常可用。这与 P318 的
 * "缺一个就整块退回"不同——属性表是面板主体，退回单块比整面板退回更平滑。
 *
 * 缓存键与行内容一起进 `key`：多选交集变了就重建，同一个选择的重绘只 update。
 */
function inspectorSlot(host, ui, tab, rows, view) {
  if (typeof ui?.PropertyInspector !== 'function') return renderPropertiesTable(rows)
  const groups = buildInspectorGroups(tab, rows)
  const selectionKey = inspectorSelectionKey(view)
  return cachedSlot(
    host,
    `inspector:${tab}:${selectionKey}`,
    (doc) =>
      ui.PropertyInspector(
        {
          groups,
          // 三块同时可见：aria 名带上块名，避免三个 role=group 读屏同名。
          ariaLabel: `${t('workbench.properties')} · ${propertyTabLabel(tab)}`,
          fieldLabel: t('workbench.properties.table.field'),
          valueLabel: t('workbench.properties.table.value'),
          tableClassName: 'bio-properties-table',
        },
        { doc },
      ),
    (entry) =>
      entry.update({
        groups,
      }),
  )
}

/**
 * 荷载块内容：有跨列分组能力的检查器时走检查器（样式行 / 工况备注 / 只读条目
 * 行）；旧宿主退回原来的 vnode 表。空态与"还有 N 条"两个收尾段落两条路径共用。
 */
function renderLoadTabContent(view, host, ui, loadTab) {
  const children = []
  const caps = inspectorCapabilities(ui)
  if (loadTab?.empty === true || caps?.subgroups !== true) {
    return renderLoadTable(loadTab)
  }
  children.push(
    cachedSlot(
      host,
      `inspector:loads:${inspectorSelectionKey(view)}`,
      (doc) =>
        ui.PropertyInspector(
          {
            groups: buildLoadInspectorGroups(loadTab),
            ariaLabel: `${t('workbench.properties')} · ${propertyTabLabel('loads')}`,
            fieldLabel: t('workbench.properties.table.field'),
            valueLabel: t('workbench.properties.table.value'),
            tableClassName: 'bio-properties-table bio-properties-loads-table',
          },
          { doc },
        ),
      (entry) =>
        entry.update({
          groups: buildLoadInspectorGroups(loadTab),
        }),
    ),
  )
  if ((loadTab?.remaining ?? 0) > 0) {
    children.push(
      h(
        'p',
        { class: 'bio-properties-hint bio-properties-loads-more' },
        t('workbench.properties.loads.more', { count: loadTab.remaining }),
      ),
    )
  }
  return children
}

/** 面板自己的少量样式（全部 token；不含裸色值、不新增 CSS 文件）。 */
const PROPERTIES_STYLES_ID = 'bio-workbench.properties'
const PROPERTIES_STYLES = `
/* 纵向三块（几何 / 物理 / 荷载）：同时可见，用分隔线 + 间距分段。
 * 块标题用 token 字号/颜色，三块表统一 width:100%（长串在右栏内换行）。 */
.bio-properties {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-3);
  min-width: 0;
}
.bio-properties .bio-ui-slot { min-width: 0; }
.bio-properties-block {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  min-width: 0;
  padding-top: var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
}
.bio-properties-block:first-of-type {
  padding-top: 0;
  border-top: 0;
}
.bio-properties-block-title {
  margin: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
}
.bio-properties-block-empty { margin: 0; }
.bio-properties-block .bio-properties-table,
.bio-properties-block .bio-ui-inspector-table {
  width: 100%;
  table-layout: fixed;
}
/* 属性表：语义表格，表头「属性 / 值」；固定布局让长来源串在右栏内换行。 */
.bio-properties-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}
.bio-properties-table th,
.bio-properties-table td {
  padding: var(--bio-space-1) 0;
  border-bottom: 1px solid var(--bio-line);
  vertical-align: top;
}
.bio-properties-table thead th {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 400;
  text-align: left;
}
.bio-properties-table thead th:last-child { padding-right: var(--bio-space-1); text-align: right; }
.bio-properties-table-key {
  width: 38%;
  padding-right: var(--bio-space-2);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 400;
  text-align: left;
  overflow-wrap: anywhere;
}
.bio-properties-table-value {
  padding-right: var(--bio-space-1);
  color: var(--bio-text);
  font-size: var(--bio-font-xs);
  text-align: right;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
  font-variant-numeric: tabular-nums;
}
.bio-properties-load-group-row th {
  padding-top: var(--bio-space-2);
  color: var(--bio-text);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  text-align: left;
}
.bio-properties-load-cases-row td {
  padding-top: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-align: left;
}
.bio-properties-message,
.bio-properties-hint {
  margin: 2px 0 0;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}
.bio-properties-status {
  margin: 2px 0 0;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  white-space: pre-wrap;
}
.bio-properties-status[data-tone="error"] { color: var(--bio-error-text); }
.bio-properties-status[hidden] { display: none; }
.bio-properties-warning-text {
  margin: 2px 0 0;
  color: var(--bio-warn);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.bio-properties-warning-text.is-error { color: var(--bio-error-text); }
.bio-properties-warning { border-color: var(--bio-error); }
.bio-properties-warning .bio-ui-card-title { color: var(--bio-error-text); }
.bio-properties-warning .bio-ui-card-desc { color: var(--bio-error-text); }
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
      { style: NOTE_STYLE, dataset: { role: 'surface-geometry-shape' } },
      t(
        geometry?.triangle === true
          ? 'workbench.properties.surfaceGeometry.shape-triangle'
          : 'workbench.properties.surfaceGeometry.shape-quad',
        { count: String(geometry?.cornerCount ?? 0) },
      ),
    ),
    h(
      'p',
      { style: NOTE_STYLE, dataset: { role: 'surface-geometry-area' } },
      t('workbench.properties.surfaceGeometry.area', {
        area: Number.isFinite(geometry?.area) ? geometry.area.toFixed(3) : '—',
      }),
    ),
    h(
      'p',
      { style: NOTE_STYLE, dataset: { role: 'surface-geometry-normal' } },
      t('workbench.properties.surfaceGeometry.normal', {
        normal: Array.isArray(geometry?.normal)
          ? geometry.normal.map((value) => value.toFixed(4)).join(', ')
          : '—',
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

/* ── 组合：原语版属性面板 ─────────────────────────────────── */

/*
 * 顶部三分类标签（tablist → tab → tabpanel）已经删除：几何 / 物理 / 荷载三块
 * 现在**同时**可见，纵向排列。`view.ui.activeTab` 不再参与渲染，只保留为兼容
 * 旧调用方的会话状态（见 `createPropertiesUi` 的注释）。
 */

function renderPropertiesWithPrimitives(view, ui, host) {
  host.beginPaint()
  const properties = buildProperties(view)
  const tabs = properties.tabs ?? { geometry: properties.rows ?? [], physical: [], loads: buildLoadTab(view) }
  // P313：去掉面板标题 / 副标题。右栏标签已经是「属性」，再写一遍"属性 +
  // 选中实体"只是重复；空态原因仍由下面的 message / Card 承担。
  const children = []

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
  // 告警不归属任何一个分类标签：它描述的是当前选中能不能算，藏进「物理」
  // 会让默认的「几何」页看起来一切正常。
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

  const geometryChildren = []
  if ((tabs.geometry ?? []).length > 0) {
    geometryChildren.push(inspectorSlot(host, ui, 'geometry', tabs.geometry ?? [], view))
  } else {
    geometryChildren.push(renderPropertiesBlockEmpty('geometry', properties))
  }
  // 三角面的角点坐标只读块：几何块内。
  if (properties.surfaceGeometry !== undefined) {
    geometryChildren.push(renderSurfaceGeometryBlock(properties.surfaceGeometry))
  }
  children.push(renderPropertiesBlock('geometry', geometryChildren))

  const physicalChildren = []
  if ((tabs.physical ?? []).length > 0) {
    physicalChildren.push(inspectorSlot(host, ui, 'physical', tabs.physical ?? [], view))
  } else {
    physicalChildren.push(renderPropertiesBlockEmpty('physical', properties))
  }
  // 体块的连接假定 / 能力边界：纯文本提示（token 类，不占 Card 的整块高度）。
  for (const note of Array.isArray(properties.solidNotes) ? properties.solidNotes : []) {
    physicalChildren.push(h('p', { class: 'bio-properties-hint' }, note))
  }
  // 体块诊断：`code · 人话名` + 服务端原文逐字；code 也可点击跳转到构件。
  for (const issue of Array.isArray(properties.solidIssues) ? properties.solidIssues : []) {
    const error = issue?.severity === 'error'
    physicalChildren.push(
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
    physicalChildren.push(h('p', { class: 'bio-properties-hint' }, note))
  }
  children.push(renderPropertiesBlock('physical', physicalChildren))

  // 荷载块：空态 / 分组表 / “还有 N 条”由既有 renderLoadTabContent 负责。
  children.push(renderPropertiesBlock('loads', renderLoadTabContent(view, host, ui, tabs.loads)))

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
 * 几何 / 物理 / 荷载三块**同时**纵向排列（不再有顶部标签页）：每块自带小标题，
 * 块内是该类的属性/值表与相关只读块；某块没有内容时也保留标题 + 块内空态。
 * `view.ui.activeTab` 不参与渲染（变量保留只为兼容旧调用方）。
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
  const tabs = properties.tabs ?? { geometry: properties.rows ?? [], physical: [], loads: buildLoadTab(view) }
  // P313：去掉面板标题 / 副标题（理由同原语路径）。
  const children = [
    properties.message === ''
      ? null
      : h(
          'p',
          { style: properties.rows.length === 0 ? NOTE_STYLE : SUBHEADING_STYLE },
          properties.message,
        ),
  ]

  // 告警不归属分类标签：见原语路径同一段注释。
  for (const warning of Array.isArray(properties.warnings) ? properties.warnings : []) {
    children.push(
      h(
        'p',
        { class: 'bio-properties-warning', dataset: { code: warning.code }, style: WARNING_STYLE },
        // 先写诊断码再写原文：用户能把界面上的警示与派生/内核的同一码对上。
        `${warning.code}\n${warning.message}`,
      ),
    )
  }

  const geometryChildren = []
  if ((tabs.geometry ?? []).length > 0) {
    geometryChildren.push(renderPropertiesTable(tabs.geometry ?? []))
  } else {
    geometryChildren.push(renderPropertiesBlockEmpty('geometry', properties))
  }
  if (properties.surfaceGeometry !== undefined) {
    geometryChildren.push(renderSurfaceGeometryBlock(properties.surfaceGeometry))
  }
  children.push(renderPropertiesBlock('geometry', geometryChildren))

  const physicalChildren = []
  if ((tabs.physical ?? []).length > 0) {
    physicalChildren.push(renderPropertiesTable(tabs.physical ?? []))
  } else {
    physicalChildren.push(renderPropertiesBlockEmpty('physical', properties))
  }
  for (const note of Array.isArray(properties.solidNotes) ? properties.solidNotes : []) {
    physicalChildren.push(h('p', { class: 'bio-properties-hint' }, note))
  }
  for (const issue of Array.isArray(properties.solidIssues) ? properties.solidIssues : []) {
    physicalChildren.push(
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
    )
  }
  for (const note of Array.isArray(properties.surfaceNotes) ? properties.surfaceNotes : []) {
    physicalChildren.push(h('p', { class: 'bio-properties-hint' }, note))
  }
  children.push(renderPropertiesBlock('physical', physicalChildren))

  // 荷载块：空态 / 分组表 / “还有 N 条”由既有 renderLoadTable 负责。
  children.push(renderPropertiesBlock('loads', renderLoadTable(tabs.loads)))

  return h(
    'section',
    {
      class: 'bio-properties',
      // 旧宿主路径也注入 token 样式：状态色/无效边框改由 CSS 表达，
      // 不再写内联样式。没有注入器的宿主降级为"无声色但有文案"。
      ref: (slot) => ensurePropertiesStyles(view, slot.ownerDocument),
    },
    ...children,
  )
}

/**
 * 属性面板的界面状态：原语句柄宿主 + 旧标签兼容状态。
 *
 * 面板只读，不持有任何“待提交草稿 / 行内错误 / 编辑队列”：没有输入就没有
 * 未保存状态，编辑统一由「指定」页的对话框负责。
 */
export function createPropertiesUi() {
  /**
   * 旧「当前标签」状态。标签机制已删除，`activeTab` 不再影响渲染；保留
   * getter / setter 只为兼容外部调用方与历史验收脚本（它们仍可能读取或写入）。
   * 它不是项目数据，不进文档、不持久化。
   */
  let activeTab = 'geometry'
  /**
   * 原语句柄宿主：跨重绘保留，属性行/区块因此可以只 update 不重建。
   * 旧宿主（没有 api.ui）不会走到它，但对象本身无副作用。
   */
  const primitives = createPrimitiveHost()

  return {
    /** P2 原语句柄宿主（旧 activeTab 的兼容 getter/setter 见下）。 */
    primitives,
    /**
     * 面板切走时释放上一帧的临时句柄。
     *
     * `keepUi` 面板卸载只调 `detach`，不会走 `dispose`；不在这里释放的话，
     * 缓存/临时原语的文档级监听会活到下一次挂载（P324 A7）。
     */
    detach() {
      primitives.beginPaint()
    },
    dispose() {
      primitives.beginPaint()
    },
    get activeTab() {
      return activeTab
    },
    /** 只更新兼容状态；标签不再驱动渲染（write-only 兼容，非法值回几何）。 */
    setActiveTab(tab) {
      activeTab = normalizePropertyTab(tab)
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
    // 右栏标签切换会重挂面板；属性页签（几何/物理/荷载）要保留。
    keepUi: true,
  })
}

/** 客户端插件注册的属性面板（右侧槽位）。 */
export const propertiesPanel = createPropertiesPanel(defaultStore)
