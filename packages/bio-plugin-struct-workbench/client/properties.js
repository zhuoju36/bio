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
  beam: '梁',
  column: '柱',
  brace: '支撑',
  wall: '墙',
  slab: '板',
  foundation: '基础',
  truss: '桁架杆',
}

const MATERIAL_KIND_LABELS = {
  concrete: '混凝土',
  steel: '钢',
  composite: '组合',
}

const GROUP_KIND_LABELS = {
  storey: '楼层',
  span: '跨',
  panel: '节间',
  array: '阵列',
}

/** 构件行为（`DocumentMember.behavior`）的可读说明。缺省参与刚度。 */
const MEMBER_BEHAVIOR_LABELS = {
  structural: '参与刚度',
  'load-only': '虚面（只导荷，不参与刚度）',
}

function labelFor(map, kind) {
  return map[kind] ?? (typeof kind === 'string' ? kind : '未知')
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
    row('构件', `${memberIds.length} 个`),
    row('节点', `${nodeIds.length} 个`),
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
    rows.push(row('共同截面', '未指定'))
  } else if (sectionRef.state === 'same') {
    const section = findById(document.sections, sectionRef.id)
    rows.push(
      row(
        '共同截面',
        section === undefined
          ? `#${String(sectionRef.id)}（不在文档中）`
          : `${String(section.name ?? '未命名截面')} #${String(section.id)}`,
      ),
    )
  } else if (sectionRef.state === 'different') {
    rows.push(row('共同截面', '不一致（多根构件引用不同截面）'))
  }
  const materialRef = commonRef('materialId')
  if (materialRef.state === 'missing') {
    rows.push(row('共同材料', '未指定'))
  } else if (materialRef.state === 'same') {
    const material = findById(document.materials, materialRef.id)
    rows.push(
      row(
        '共同材料',
        material === undefined
          ? `#${String(materialRef.id)}（不在文档中）`
          : `${String(material.name ?? '未命名材料')} #${String(material.id)}`,
      ),
    )
  } else if (materialRef.state === 'different') {
    rows.push(row('共同材料', '不一致（多根构件引用不同材料）'))
  }

  const count = memberIds.length + nodeIds.length
  return {
    empty: false,
    message:
      `已选 ${memberIds.length} 个构件` +
      (nodeIds.length > 0 ? `（${nodeIds.length} 个节点）` : '') +
      '。要看单根的全部字段，请在模型树或构件表里点它。',
    title: `已选 ${count} 个（${memberIds.length} 构件 / ${nodeIds.length} 节点）`,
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
  if (origin === undefined || origin === null) return '手工填写（未记录来源）'
  const kind = origin.kind
  if (kind === 'manual') {
    return typeof origin.note === 'string' && origin.note.length > 0
      ? `手工填写（${origin.note}）`
      : '手工填写'
  }
  if (kind === 'library') {
    const libraryId =
      typeof origin.libraryId === 'string' && origin.libraryId.length > 0
        ? origin.libraryId
        : '未知库'
    const libraryVersion =
      typeof origin.libraryVersion === 'string' && origin.libraryVersion.length > 0
        ? origin.libraryVersion
        : '版本未知'
    const entryId =
      typeof origin.entryId === 'string' && origin.entryId.length > 0 ? origin.entryId : '未知'
    return `库 ${libraryId} ${libraryVersion} · 条目 ${entryId}`
  }
  return `未知来源（${String(kind)}）`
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
  if (entries.length === 0) return '未给出尺寸'

  const b = finiteNumber(params['b'])
  const height = finiteNumber(params['h'])
  if (section?.shape === 'rect' && b !== undefined && height !== undefined) {
    return `宽 ${toDisplayLength(b)} × 高 ${toDisplayLength(height)}`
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
      message: view?.documentError ?? '尚未打开项目文档，无法显示属性。',
      title: '属性',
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
      message: '未选中实体：在模型树中点击构件，或选择截面/材料。',
      title: '属性',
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
        message: `选中的构件 #${String(id ?? '?')} 不在当前文档中（可能已被删除），请重新选择。`,
        title: '属性',
        rows: [],
      }
    }

    const section = findById(document.sections, member.sectionId)
    const material = findById(document.materials, member.materialId)
    const rows = [
      row('实体', `构件 #${String(member.id)}`),
      row('名称', typeof member.name === 'string' && member.name.length > 0 ? member.name : '—'),
      row('种类', labelFor(MEMBER_KIND_LABELS, member.kind)),
    ]

    // NaN/Infinity 的引用 id 与"没填"同义：显示"未指定"，不显示 #NaN。
    const sectionId = finiteNumber(member.sectionId)
    const materialId = finiteNumber(member.materialId)
    if (sectionId === undefined) {
      rows.push(row('截面', '未指定'))
    } else if (section === undefined) {
      rows.push(row('截面', `#${String(sectionId)}（不在文档中）`))
    } else {
      rows.push(row('截面', `${String(section.name ?? '未命名截面')} #${String(section.id)}`))
      rows.push(row('尺寸', sectionDimensions(section)))
      rows.push(row('截面来源', formatOrigin(section.origin)))
    }

    if (materialId === undefined) {
      rows.push(row('材料', '未指定'))
    } else if (material === undefined) {
      rows.push(row('材料', `#${String(materialId)}（不在文档中）`))
    } else {
      rows.push(row('材料', `${String(material.name ?? '未命名材料')} #${String(material.id)}`))
      rows.push(row('弹性模量 E', toDisplayModulus(material.E)))
      rows.push(row('密度', toDisplayDensity(material.density)))
      rows.push(row('材料来源', formatOrigin(material.origin)))
    }

    // 设计稿 01 的五个高频项：截面 / 材料 / β / 偏心 / 行为。
    // 释放（releases）当前**没有文档字段**（见 `DocumentMember` 注释：随 T4 落地），
    // 所以这里不显示"释放"这一行——显示"两端固接"会把"文档里没有这个字段"
    // 说成一个已知事实。
    rows.push(row('β', member.beta === undefined ? '0°' : toDisplayAngle(member.beta)))
    rows.push(row('偏心', formatOffsets(member.offsets)))
    rows.push(row('行为', labelFor(MEMBER_BEHAVIOR_LABELS, member.behavior ?? 'structural')))

    const highLabels = ['截面', '材料', 'β', '偏心', '行为']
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
      title: `构件 #${String(member.id)}${memberName}`,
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
        message:
          `选中的节点 #${String(id ?? '?')} 不在当前文档的节点视图中（几何可能已变），请重新选择。`,
        title: '属性',
        rows: [],
      }
    }
    const connected = node.memberIds
      .map((memberId) => findById(document.members, memberId))
      .filter((item) => item !== undefined)
    const rows = [
      row('实体', `节点 #${String(node.id)}`),
      row('坐标', `${toDisplayPoint(node.point)} m`),
      row('关联构件', `${node.memberIds.length} 根`),
      row('关联支座', `${node.supportIds.length} 个`),
      ...(node.linkIds.length === 0 ? [] : [row('关联连接', `${node.linkIds.length} 个`)]),
      ...(connected.length === 0
        ? []
        : [
            row(
              '构件列表',
              connected
                .map((member) => `#${String(member.id)} ${labelFor(MEMBER_KIND_LABELS, member.kind)}`)
                .join('、'),
            ),
          ]),
    ]
    return {
      empty: false,
      message: '',
      title: `节点 #${String(node.id)}`,
      rows,
      highRows: rows.filter((item) => ['坐标', '关联构件', '关联支座'].includes(item.label)),
      moreRows: rows.filter((item) => !['坐标', '关联构件', '关联支座'].includes(item.label)),
    }
  }

  if (kind === 'section') {
    const section = findById(document.sections, id)
    if (section === undefined) {
      return {
        empty: false,
        message: `选中的截面 #${String(id ?? '?')} 不在当前文档中（可能已被删除），请重新选择。`,
        title: '属性',
        rows: [],
      }
    }
    return {
      empty: false,
      message: '',
      title: `截面 ${String(section.name ?? `#${section.id}`)}`,
      rows: [
        row('实体', `截面 #${String(section.id)}`),
        row('名称', String(section.name ?? '—')),
        row('形状', String(section.shape ?? '未知')),
        row('尺寸', sectionDimensions(section)),
        row('来源', formatOrigin(section.origin)),
      ],
    }
  }

  if (kind === 'material') {
    const material = findById(document.materials, id)
    if (material === undefined) {
      return {
        empty: false,
        message: `选中的材料 #${String(id ?? '?')} 不在当前文档中（可能已被删除），请重新选择。`,
        title: '属性',
        rows: [],
      }
    }
    const nu = finiteNumber(material.nu)
    const alphaT = finiteNumber(material.alphaT)
    return {
      empty: false,
      message: '',
      title: `材料 ${String(material.name ?? `#${material.id}`)}`,
      rows: [
        row('实体', `材料 #${String(material.id)}`),
        row('名称', String(material.name ?? '—')),
        row('种类', labelFor(MATERIAL_KIND_LABELS, material.kind)),
        row('弹性模量 E', toDisplayModulus(material.E)),
        row('密度', toDisplayDensity(material.density)),
        row('泊松比 ν', nu === undefined ? '未给出' : String(nu)),
        row('线膨胀系数 αT', alphaT === undefined ? '未给出' : `${alphaT} 1/K`),
        row('来源', formatOrigin(material.origin)),
      ],
    }
  }

  if (kind === 'link') {
    const link = findById(document.links, id)
    if (link === undefined) {
      return {
        empty: false,
        message: t('workbench.link.missing', { id: String(id ?? '?') }),
        title: '属性',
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
        message: `选中的分组 #${String(id ?? '?')} 不在当前文档中（可能已被删除），请重新选择。`,
        title: '属性',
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
      title: `分组 ${String(group.name ?? `#${group.id}`)}`,
      rows: [
        row('实体', `分组 #${String(group.id)}`),
        row('名称', String(group.name ?? '—')),
        row('种类', labelFor(GROUP_KIND_LABELS, group.kind)),
        ...(order === undefined ? [] : [row('排序 order', String(order))]),
        ...(elevation === undefined ? [] : [row('标高', toDisplayElevation(elevation))]),
        ...(height === undefined ? [] : [row('层高', toDisplayElevation(height))]),
        row('属性', JSON.stringify(attributes)),
      ],
    }
  }

  return {
    empty: false,
    message:
      `未知的选中类型「${String(kind)}」：界面只认识 member / section / material / group / node。`,
    title: '属性',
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
    h('h3', { style: HEADING_STYLE }, '属性'),
    h(
      'p',
      { style: NOTE_STYLE },
      properties.title === '属性' ? '当前选中实体的只读字段' : properties.title,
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
      ? h('div', null, h('p', { style: SUBHEADING_STYLE }, '更多属性'), renderRows(moreRows))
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
          expanded ? '收起更多属性' : `更多属性…（${moreRows.length} 项）`,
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
    title: '属性',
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
