import { t } from './i18n.js'
/**
 * 「验算流程图」的**通用布局与 SVG 渲染**（P337）。
 *
 * 基础结构插件只提供**通用能力**，不知道"钢/混凝土验算"是什么：
 *  - `layoutDesignFlow(flow)` 把 `{nodes, edges, path}` 排成 4 列
 *    （输入/内力 → 判据 → 控制 D/C → 结论）的像素坐标；
 *  - `renderDesignFlow(flow, options)` 只负责把布局画成 SVG（纯 DOM，不引图表库）。
 *
 * 数据由专业插件（钢/混凝土）的 `/detail` 返回；节点语义、条件、条文、
 * 实际路径判断都在插件侧，本模块**不推断**任何工程口径，也不伪造节点。
 *
 * 纯函数布局放在这里（不 import three / DOM），`node --test` 可直接钉住
 * 节点数、列坐标、边折线与横向宽度；渲染函数只在浏览器里调用。
 */

/** 单列节点宽度（px）。 */
export const FLOW_NODE_WIDTH = 232
/** 列间距。 */
export const FLOW_COLUMN_GAP = 58
/** 同列节点间距。 */
export const FLOW_ROW_GAP = 14
/** 画布内边距。 */
export const FLOW_PADDING = 20
/** 节点文本换行宽度（按字符数；中文/英文混排的近似口径）。 */
export const FLOW_LABEL_CHARS = 19
export const FLOW_CONDITION_CHARS = 26
export const FLOW_PROVISION_CHARS = 28

/** 节点状态 → CSS 后缀（渲染与测试共用）。 */
export const FLOW_STATUS_CLASSES = Object.freeze({
  pass: 'is-pass',
  fail: 'is-fail',
  skipped: 'is-skipped',
  'not-run': 'is-idle',
  'not-applicable': 'is-idle',
})

/** 按字符数折行（保留完整词不现实，中文按字断行即可）。 */
export function wrapFlowText(text, maxChars) {
  if (typeof text !== 'string' || text === '') return []
  const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : 24
  const lines = []
  for (const paragraph of text.split('\n')) {
    if (paragraph === '') {
      lines.push('')
      continue
    }
    for (let index = 0; index < paragraph.length; index += limit) {
      lines.push(paragraph.slice(index, index + limit))
    }
  }
  return lines
}

/** 一个节点的全部文本行（布局与渲染必须用同一份，否则会重叠/截断）。 */
export function flowNodeLines(node) {
  const label = wrapFlowText(node?.label, FLOW_LABEL_CHARS)
  const condition = wrapFlowText(node?.condition, FLOW_CONDITION_CHARS)
  const provision = wrapFlowText(node?.provision, FLOW_PROVISION_CHARS)
  return { label, condition, provision }
}

/** 节点高度：标题 + 条件 + 条文 + 状态行，随行数增长。 */
export function flowNodeHeight(node) {
  const lines = flowNodeLines(node)
  return 16 + lines.label.length * 16 + (lines.condition.length > 0 ? 6 + lines.condition.length * 13 : 0) + (lines.provision.length > 0 ? 4 + lines.provision.length * 12 : 0) + 22
}

/** 节点是否是实际路径（优先用 `path`，节点自身的 `active` 只作兜底）。 */
function activeIdSet(flow) {
  if (Array.isArray(flow?.path) && flow.path.length > 0) return new Set(flow.path)
  const set = new Set()
  for (const node of flow?.nodes ?? []) if (node?.active === true) set.add(node.id)
  return set
}

/** 按 kind 分列：第一列输入/内力/类型，第二列判据，第三列控制，第四列结论。 */
const COLUMN_OF_KIND = Object.freeze({
  input: 0,
  forces: 0,
  role: 0,
  classification: 0,
  check: 1,
  control: 2,
  conclusion: 3,
})

/**
 * 计算流程图布局。
 *
 * @param {{nodes?: ReadonlyArray<object>, edges?: ReadonlyArray<object>, path?: ReadonlyArray<string>}} flow
 * @returns {{
 *   width:number, height:number,
 *   nodes: ReadonlyArray<{id:string,node:object,x:number,y:number,width:number,height:number,column:number,lines:object}>,
 *   edges: ReadonlyArray<{from:string,to:string,active:boolean,points:ReadonlyArray<readonly [number,number]>}>,
 *   byId: Map<string, object>,
 * }}
 */
export function layoutDesignFlow(flow) {
  const nodes = Array.isArray(flow?.nodes) ? flow.nodes.filter((node) => node !== null && typeof node === 'object') : []
  const columns = [[], [], [], []]
  for (const node of nodes) {
    const column = COLUMN_OF_KIND[node.kind] ?? 1
    columns[column].push(node)
  }
  const heights = columns.map(
    (column) => column.reduce((sum, node) => sum + flowNodeHeight(node), 0) + Math.max(0, column.length - 1) * FLOW_ROW_GAP,
  )
  const bodyHeight = Math.max(1, ...heights)
  const width = FLOW_PADDING * 2 + FLOW_NODE_WIDTH * 4 + FLOW_COLUMN_GAP * 3
  const height = bodyHeight + FLOW_PADDING * 2

  const placed = []
  const byId = new Map()
  columns.forEach((column, columnIndex) => {
    const columnHeight =
      column.reduce((sum, node) => sum + flowNodeHeight(node), 0) + Math.max(0, column.length - 1) * FLOW_ROW_GAP
    let y = FLOW_PADDING + (bodyHeight - columnHeight) / 2
    const x = FLOW_PADDING + columnIndex * (FLOW_NODE_WIDTH + FLOW_COLUMN_GAP)
    for (const node of column) {
      const nodeHeight = flowNodeHeight(node)
      const entry = {
        id: node.id,
        node,
        x,
        y,
        width: FLOW_NODE_WIDTH,
        height: nodeHeight,
        column: columnIndex,
        lines: flowNodeLines(node),
      }
      placed.push(entry)
      byId.set(node.id, entry)
      y += nodeHeight + FLOW_ROW_GAP
    }
  })

  const active = activeIdSet(flow)
  const edges = []
  for (const edge of Array.isArray(flow?.edges) ? flow.edges : []) {
    if (edge === null || typeof edge !== 'object') continue
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (from === undefined || to === undefined) continue
    const fromX = from.x + from.width
    const fromY = from.y + from.height / 2
    const toX = to.x
    const toY = to.y + to.height / 2
    let points
    if (to.x > from.x && to.x >= from.x + from.width) {
      const midX = (fromX + toX) / 2
      points = fromY === toY ? [[fromX, fromY], [toX, toY]] : [[fromX, fromY], [midX, fromY], [midX, toY], [toX, toY]]
    } else if (to.column === from.column) {
      // 同列向下（输入 → 内力 → 类型闸门）。
      const startX = from.x + from.width / 2
      points = [[startX, from.y + from.height], [startX, to.y]]
    } else {
      const startY = from.y + from.height / 2
      points = [[from.x, startY], [to.x + to.width, to.y + to.height / 2]]
    }
    edges.push({ from: edge.from, to: edge.to, active: active.has(edge.from) && active.has(edge.to), points })
  }

  return { width, height, nodes: placed, edges, byId }
}

/** 取 Document；Node 下没有 document 时返回 null。 */
function documentOf(options) {
  if (options?.doc !== undefined) return options.doc
  return typeof globalThis.document === 'object' ? globalThis.document : null
}

/**
 * 把流程图渲染进一个容器（替换原有内容）。
 *
 * @param {HTMLElement} container
 * @param {object} flow
 * @param {{
 *   doc?: Document,
 *   onNodeClick?: (node: object) => void,
 * }} [options]
 * @returns {{layout: ReturnType<typeof layoutDesignFlow>, svg: SVGElement, destroy: () => void} | null}
 */
export function renderDesignFlow(container, flow, options = {}) {
  if (container === null || typeof container !== 'object') return null
  const doc = documentOf(options)
  if (doc === null || typeof doc.createElementNS !== 'function') return null
  const NS = 'http://www.w3.org/2000/svg'
  const layout = layoutDesignFlow(flow)
  const svg = doc.createElementNS(NS, 'svg')
  svg.setAttribute('class', 'bio-design-flow-svg')
  svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`)
  svg.setAttribute('width', String(layout.width))
  svg.setAttribute('height', String(layout.height))
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', t('struct.auto.7300e78fd7'))

  // 边先画，节点盖在上面。
  const edgeLayer = doc.createElementNS(NS, 'g')
  edgeLayer.setAttribute('class', 'bio-design-flow-edges')
  for (const edge of layout.edges) {
    const path = doc.createElementNS(NS, 'polyline')
    path.setAttribute('class', `bio-design-flow-edge${edge.active ? ' is-active' : ' is-idle'}`)
    path.setAttribute('points', edge.points.map(([x, y]) => `${x},${y}`).join(' '))
    path.setAttribute('fill', 'none')
    edgeLayer.append(path)
  }
  svg.append(edgeLayer)

  const nodeLayer = doc.createElementNS(NS, 'g')
  nodeLayer.setAttribute('class', 'bio-design-flow-nodes')
  for (const entry of layout.nodes) {
    const { node } = entry
    const group = doc.createElementNS(NS, 'g')
    const active = layout.edges.some((edge) => edge.active && (edge.from === node.id || edge.to === node.id)) || (flow.path ?? []).includes(node.id)
    const statusClass = FLOW_STATUS_CLASSES[node.status] ?? ''
    group.setAttribute(
      'class',
      `bio-design-flow-node is-${node.kind ?? 'check'}${active ? ' is-active' : ' is-idle'}${statusClass === '' ? '' : ` ${statusClass}`}`,
    )
    group.setAttribute('data-node-id', node.id)
    group.setAttribute('tabindex', '0')
    group.setAttribute('role', 'button')

    const rect = doc.createElementNS(NS, 'rect')
    rect.setAttribute('x', String(entry.x))
    rect.setAttribute('y', String(entry.y))
    rect.setAttribute('width', String(entry.width))
    rect.setAttribute('height', String(entry.height))
    rect.setAttribute('rx', '6')
    group.append(rect)

    const title = doc.createElementNS(NS, 'title')
    title.textContent = [node.label, node.condition, node.provision, node.reason, node.summary]
      .filter((text) => typeof text === 'string' && text !== '')
      .join('\n')
    group.append(title)

    let lineY = entry.y + 20
    for (const line of entry.lines.label) {
      const text = doc.createElementNS(NS, 'text')
      text.setAttribute('class', 'bio-design-flow-label')
      text.setAttribute('x', String(entry.x + 10))
      text.setAttribute('y', String(lineY))
      text.textContent = line
      group.append(text)
      lineY += 16
    }
    if (entry.lines.condition.length > 0) lineY += 4
    for (const line of entry.lines.condition) {
      const text = doc.createElementNS(NS, 'text')
      text.setAttribute('class', 'bio-design-flow-condition')
      text.setAttribute('x', String(entry.x + 10))
      text.setAttribute('y', String(lineY))
      text.textContent = line
      group.append(text)
      lineY += 13
    }
    if (entry.lines.provision.length > 0) lineY += 3
    for (const line of entry.lines.provision) {
      const text = doc.createElementNS(NS, 'text')
      text.setAttribute('class', 'bio-design-flow-provision')
      text.setAttribute('x', String(entry.x + 10))
      text.setAttribute('y', String(lineY))
      text.textContent = line
      group.append(text)
      lineY += 12
    }
    const statusText =
      node.status === 'pass'
        ? t('struct.auto.cf8fb707d7')
        : node.status === 'fail'
          ? t('struct.auto.ec084989a6')
          : node.status === 'skipped'
            ? t('struct.auto.f3d538ff5d')
            : node.status === 'not-run'
              ? t('struct.auto.4fa775ca5f')
              : node.status === 'not-applicable'
                ? t('struct.auto.3dbb9ae491')
                : null
    if (statusText !== null) {
      const badge = doc.createElementNS(NS, 'text')
      badge.setAttribute('class', `bio-design-flow-status is-${node.status}`)
      badge.setAttribute('x', String(entry.x + entry.width - 12))
      badge.setAttribute('y', String(entry.y + entry.height - 8))
      badge.setAttribute('text-anchor', 'end')
      badge.textContent =
        (node.status === 'pass' || node.status === 'fail') && typeof node.dc === 'number'
          ? `${statusText} D/C ${node.dc.toFixed(3)}`
          : statusText
      group.append(badge)
    }

    if (typeof options.onNodeClick === 'function') {
      const activate = (event) => {
        event?.preventDefault?.()
        options.onNodeClick(node)
      }
      group.addEventListener('click', activate)
      group.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') activate(event)
      })
    }
    nodeLayer.append(group)
  }
  svg.append(nodeLayer)

  container.replaceChildren(svg)
  return {
    layout,
    svg,
    destroy() {
      svg.remove()
    },
  }
}
