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
  formatLinkPoint,
  linkStiffnessRows,
  linkTreeLabel,
  linkWarnings,
  requestLinkEdit,
} from './link-model.js'
import { deriveNodes, findNode } from './nodes.js'
import { createPanel } from './panel.js'
import { store as defaultStore } from './store.js'
import { HEADING_STYLE, NOTE_STYLE, SUBHEADING_STYLE } from './styles.js'
import {
  millimetreText,
  toDisplayAngle,
  toDisplayDensity,
  toDisplayElevation,
  toDisplayLength,
  toDisplayModulus,
  toDisplayPoint,
} from './units.js'
import { h } from './vdom.js'

const MEMBER_KIND_LABELS = {
  beam: 'workbench.beam',
  column: 'workbench.column',
  brace: 'workbench.brace',
  wall: 'workbench.wall',
  slab: 'workbench.slab',
  foundation: 'workbench.foundation',
  truss: 'workbench.truss',
}

const MATERIAL_KIND_LABELS = {
  concrete: 'workbench.material.concrete',
  steel: 'workbench.material.steel',
  composite: 'workbench.material.composite',
}

const GROUP_KIND_LABELS = {
  storey: 'workbench.group.storey',
  span: 'workbench.group.span',
  panel: 'workbench.group.panel',
  array: 'workbench.group.array',
}

/** 构件行为（`DocumentMember.behavior`）的可读说明。缺省参与刚度。 */
const MEMBER_BEHAVIOR_LABELS = {
  structural: 'workbench.behavior.structural',
  'load-only': 'workbench.behavior.load-only',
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
 * 多选摘要：视口框选/Shift 追加后，属性面板不再假装只有一根。
 *
 * 显示"已选 N 个构件（M 个结点）" + **共同**的截面/材料（全部一致时才写，
 * 否则写"多个截面/材料"）。单根详情仍由点树/表得到——多根时把 N 根的全部
 * 字段摊平反而看不出重点。
 *
 * @param {object} document
 * @param {{members: readonly number[], nodes: readonly number[]}} selectionSet
 */
function buildMultiSelectionProperties(document, selectionSet) {
  const memberIds = selectionSet.members
  const nodeIds = selectionSet.nodes
  const members = memberIds.map((id) => findById(document.members, id)).filter(Boolean)

  const rows = [
    row(t('workbench.tree.members'), t('workbench.count-items', { count: memberIds.length })),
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
    const section = findById(document.sections, sectionRef.id)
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
    const material = findById(document.materials, materialRef.id)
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

/** `dl` 行：值可能是很长的字符串，右对齐交给宿主样式。 */
function renderRows(rows) {
  return h(
    'dl',
    { class: 'bio-kv' },
    ...rows.flatMap((item) => [
      h('dt', null, item.label),
      h('dd', null, item.value),
    ]),
  )
}

/**
 * 纯函数：视图状态 → 属性表数据。
 *
 * @returns {{ empty: boolean, message: string, title: string, rows: readonly
 *   { label: string, value: string }[] }}
 */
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

  // 多选（框选 / Shift 追加）：显示摘要而不是"只当第一根"。
  const selectionSet = view?.selectionSet
  const multiMembers = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  const multiNodes = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
  if (multiMembers.length + multiNodes.length > 1) {
    return buildMultiSelectionProperties(document, {
      members: multiMembers,
      nodes: multiNodes,
    })
  }

  const selection = view?.selection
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
    const member = findById(document.members, id)
    if (member === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.member-missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }

    const section = findById(document.sections, member.sectionId)
    const material = findById(document.materials, member.materialId)
    const rows = [
      row(t('workbench.entity'), t('workbench.entity-member', { id: String(member.id) })),
      row(
        t('workbench.name'),
        typeof member.name === 'string' && member.name.length > 0 ? member.name : '—',
      ),
      row(t('workbench.kind'), labelFor(MEMBER_KIND_LABELS, member.kind)),
    ]

    // NaN/Infinity 的引用 id 与"没填"同义：显示"未指定"，不显示 #NaN。
    const sectionId = finiteNumber(member.sectionId)
    const materialId = finiteNumber(member.materialId)
    if (sectionId === undefined) {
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
    rows.push(row('β', member.beta === undefined ? '0°' : toDisplayAngle(member.beta)))
    rows.push(row(t('workbench.offset'), formatOffsets(member.offsets)))
    rows.push(
      row(t('workbench.behavior'), labelFor(MEMBER_BEHAVIOR_LABELS, member.behavior ?? 'structural')),
    )

    const highLabels = [
      t('workbench.section'),
      t('workbench.material'),
      'β',
      t('workbench.offset'),
      t('workbench.behavior'),
    ]
    const highRows = highLabels
      .map((label) => rows.find((item) => item.label === label))
      .filter((item) => item !== undefined)
    const moreRows = rows.filter((item) => !highLabels.includes(item.label))

    const memberName =
      typeof member.name === 'string' && member.name.length > 0 ? ` · ${member.name}` : ''
    return {
      empty: false,
      message: '',
      // 紧凑形态隐藏了"实体"行，标题必须自己带上编号：否则用户看不出选的是哪根。
      title: t('workbench.member-title', { id: String(member.id) }) + memberName,
      rows,
      highRows,
      moreRows,
    }
  }

  if (kind === 'node') {
    const { nodes } = deriveNodes(document)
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
      .map((memberId) => findById(document.members, memberId))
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
                    kind: labelFor(MEMBER_KIND_LABELS, member.kind),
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

  if (kind === 'section') {
    const section = findById(document.sections, id)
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
    const material = findById(document.materials, id)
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
    const link = findById(document.links, id)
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
      // 面板按钮只负责派发"打开刚度对话框"；写文档仍在视口插件（见 link-model.js）。
      editLink: link,
    }
  }

  if (kind === 'group') {
    const group = findById(document.groups, id)
    if (group === undefined) {
      return {
        empty: false,
        message: t('workbench.properties.group-missing', { id: String(id ?? '?') }),
        title: t('workbench.properties.title'),
        rows: [],
      }
    }
    const attributes = group.attributes ?? {}
    const elevation = finiteNumber(attributes['elevation'])
    const height = finiteNumber(attributes['height'])
    const order = finiteNumber(group.order)
    return {
      empty: false,
      message: '',
      title: t('workbench.group-title', { name: String(group.name ?? `#${group.id}`) }),
      rows: [
        row(t('workbench.entity'), t('workbench.entity-group', { id: String(group.id) })),
        row(t('workbench.name'), String(group.name ?? '—')),
        row(t('workbench.kind'), labelFor(GROUP_KIND_LABELS, group.kind)),
        ...(order === undefined ? [] : [row(t('workbench.order'), String(order))]),
        ...(elevation === undefined
          ? []
          : [row(t('workbench.elevation'), toDisplayElevation(elevation))]),
        ...(height === undefined ? [] : [row(t('workbench.storey-height'), toDisplayElevation(height))]),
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
  'margin:8px 0 0;padding:6px 8px;border:1px solid #7a2f35;border-radius:4px;' +
  'background:rgba(40,16,18,.9);color:#ffb4b8;font-size:11.5px;line-height:1.5;white-space:pre-wrap'

/** 「编辑刚度…」按钮（与对话框按钮同一视觉层级）。 */
const EDIT_LINK_STYLE =
  'margin:10px 0 0;height:26px;padding:0 12px;border:1px solid #2f6b8a;border-radius:3px;' +
  'background:#173244;color:#cfe9ff;font:12px ui-sans-serif,system-ui,sans-serif;cursor:pointer'

/** "更多属性…" 展开后的提示：值可能来自很长的来源串，展开是用户明确动作。 */
const MORE_STYLE =
  'margin:8px 0 0;padding:4px 8px;border:1px dashed #2c3a48;border-radius:5px;' +
  'color:#7d8b9a;font-size:12px;text-align:center;cursor:pointer'

/**
 * 纯函数：视图状态 → 属性面板 vnode。
 *
 * 构件/节点默认只显示 **5 个高频项**，其余收进"更多属性…"（设计稿 01 的紧凑形态）；
 * 其它实体没有那么多字段，保持完整列表。展开与否是面板自己的界面状态（`view.ui`），
 * 不进 store、不触发别的面板重画。
 */
export function renderProperties(view) {
  const properties = buildProperties(view)
  const highRows = properties.highRows
  const expanded = view?.ui?.moreExpanded === true
  const moreRows = properties.moreRows ?? []

  // 紧凑形态只收"前 5 项"；展开把其余行插在下面，高频项始终在最上面。
  const visibleRows = highRows === undefined || highRows.length === 0 ? properties.rows : highRows

  return h(
    'section',
    { class: 'bio-properties' },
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
    visibleRows.length === 0 ? null : renderRows(visibleRows),
    properties.editLink === undefined
      ? null
      : h(
          'button',
          {
            type: 'button',
            class: 'bio-link-edit',
            dataset: { action: 'edit-link' },
            style: EDIT_LINK_STYLE,
            onClick: () => requestLinkEdit(view, properties.editLink),
          },
          t('workbench.link.edit-stiffness'),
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

/** 属性面板的界面状态：只记"更多属性"是否展开。 */
function createPropertiesUi(repaint) {
  let moreExpanded = false
  return {
    get moreExpanded() {
      return moreExpanded
    },
    toggleMore() {
      moreExpanded = !moreExpanded
      repaint()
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
