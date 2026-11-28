/**
 * 右栏「几何对象」面板：对象列表 + 选中属性。
 *
 * 列表按 **点 / 曲线 / 面** 分组（行是 `[data-geo-object][data-geo-id]`，
 * 验收脚本按这两个属性定位）；点击一行调 `session.select(id)`，视口覆盖层订阅
 * 同一份会话，因此列表与画布的选择天然双向同步。
 *
 * 面板不自己 fetch、不 import three：没有文档时显示等待/错误原文，
 * 有文档时只从 `describeObject` 取属性。颜色/间距全部来自 `--bio-*` token，
 * 样式由 `index.js` 用 `injectStylesOnce` 注入（本文件只导出字符串）。
 */

import {
  GEO_KIND_LABELS,
  describeObject,
  formatAngleDegrees,
  formatArea,
  formatLength,
  formatVec3,
  groupObjects,
} from './geo-model.js'

/** 列表中每种对象的行图标（纯文本，不引图标库；颜色仍来自 token）。 */
const ROW_ICONS = Object.freeze({
  point: '●',
  line: '／',
  polyline: '⌇',
  circle: '○',
  arc: '◠',
  ellipse: '⬭',
  spline: '∿',
  'planar-surface': '▭',
})

/** 面板稳定 id（`<plugin-id>.<name>`）。 */
export const GEO_OBJECTS_PANEL_ID = 'bio-plugin-cad3d.geo-objects'

/** 面板样式；只使用 token，不含色值。 */
export const GEO_PANEL_STYLES = `
.bio-geo-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--bio-text);
  font: 12px/1.5 ui-sans-serif, system-ui, sans-serif;
}
.bio-geo-panel-head {
  flex: none;
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2) var(--bio-space-3);
  border-bottom: 1px solid var(--bio-line);
}
.bio-geo-panel-title {
  font-weight: 600;
}
.bio-geo-panel-count {
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-geo-panel-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--bio-space-2) var(--bio-space-2) var(--bio-space-3);
}
.bio-geo-panel-empty {
  padding: var(--bio-space-3);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-geo-group {
  margin-top: var(--bio-space-2);
}
.bio-geo-group:first-child {
  margin-top: 0;
}
.bio-geo-group-title {
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-1);
  padding: var(--bio-space-1) var(--bio-space-2);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  letter-spacing: 0.04em;
}
.bio-geo-group-count {
  margin-left: auto;
  color: var(--bio-muted);
}
.bio-geo-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  width: 100%;
  min-height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.bio-geo-row:hover {
  background: var(--bio-hover);
}
.bio-geo-row.is-selected {
  background: var(--bio-sel);
  color: var(--bio-accent-text-strong);
}
.bio-geo-row:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--bio-focus-ring);
}
.bio-geo-row-icon {
  flex: none;
  width: 14px;
  color: var(--bio-muted);
  text-align: center;
}
.bio-geo-row.is-selected .bio-geo-row-icon {
  color: var(--bio-accent);
}
.bio-geo-row-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-geo-row-kind {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-geo-row-name {
  margin-left: auto;
  max-width: 45%;
  overflow: hidden;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-geo-props {
  flex: none;
  max-height: 46%;
  overflow: auto;
  padding: var(--bio-space-2) var(--bio-space-3) var(--bio-space-3);
  border-top: 1px solid var(--bio-line);
}
.bio-geo-props-title {
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
}
.bio-geo-props-list {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--bio-space-1) var(--bio-space-2);
  margin: 0;
  font-size: var(--bio-font-xs);
}
.bio-geo-props-list dt {
  color: var(--bio-muted);
}
.bio-geo-props-list dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.bio-geo-props-hint {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
`

function setText(element, text) {
  element.textContent = text
}

function makeRow(doc, definition) {
  const row = doc.createElement('button')
  row.type = 'button'
  row.className = 'bio-geo-row'
  row.setAttribute('data-geo-object', '')
  row.setAttribute('data-geo-id', definition.id)
  row.setAttribute('data-geo-kind', definition.kind)
  row.title = `${definition.id} · ${GEO_KIND_LABELS[definition.kind] ?? definition.kind}`

  const icon = doc.createElement('span')
  icon.className = 'bio-geo-row-icon'
  icon.textContent = ROW_ICONS[definition.kind] ?? '／'
  icon.setAttribute('aria-hidden', 'true')

  const label = doc.createElement('span')
  label.className = 'bio-geo-row-label'
  setText(label, definition.id)

  // 曲线族都叫 cv-N，只有图标不够分辨"圆/弧/椭圆/样条"；类型名同时进 DOM
  // 属性（脚本可读）与可见文本（人可读）。
  const kindLabel = GEO_KIND_LABELS[definition.kind] ?? definition.kind
  row.setAttribute('data-geo-kind-label', kindLabel)
  const kind = doc.createElement('span')
  kind.className = 'bio-geo-row-kind'
  setText(kind, kindLabel)

  row.append(icon, label, kind)

  const style = definition.style !== null && typeof definition.style === 'object' ? definition.style : {}
  if (typeof style.name === 'string' && style.name.trim() !== '') {
    const name = doc.createElement('span')
    name.className = 'bio-geo-row-name'
    setText(name, style.name.trim())
    row.append(name)
  }
  return row
}

function appendProps(doc, root, summary) {
  const title = doc.createElement('p')
  title.className = 'bio-geo-props-title'
  setText(title, '选中对象')
  root.append(title)

  const list = doc.createElement('dl')
  list.className = 'bio-geo-props-list'
  const add = (key, value) => {
    const dt = doc.createElement('dt')
    setText(dt, key)
    const dd = doc.createElement('dd')
    setText(dd, value)
    list.append(dt, dd)
  }

  add('ID', summary.id)
  add('类型', summary.kindLabel)
  add('名称', summary.name === '' ? '—' : summary.name)
  add('可见', summary.visible ? '是' : '否')

  if (summary.kind === 'point') {
    add('坐标', summary.position === undefined ? '—' : `(${formatVec3(summary.position)}) m`)
  } else if (summary.kind === 'line') {
    if (summary.start !== undefined && summary.end !== undefined) {
      add('起点', `(${formatVec3(summary.start)}) m`)
      add('终点', `(${formatVec3(summary.end)}) m`)
    }
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'polyline') {
    add('顶点', `${summary.vertexCount ?? 0} 个`)
    add('闭合', summary.closed === true ? '是' : '否')
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'circle') {
    add('中心', summary.center === undefined ? '—' : `(${formatVec3(summary.center)}) m`)
    add('半径', summary.radius === undefined ? '—' : formatLength(summary.radius))
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'arc') {
    add('起点', summary.start === undefined ? '—' : `(${formatVec3(summary.start)}) m`)
    add('经过点', summary.through === undefined ? '—' : `(${formatVec3(summary.through)}) m`)
    add('终点', summary.end === undefined ? '—' : `(${formatVec3(summary.end)}) m`)
    add('半径', summary.radius === undefined ? '—' : formatLength(summary.radius))
    add('圆心角', summary.sweep === undefined ? '—' : formatAngleDegrees(summary.sweep))
    add('弧长', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'ellipse') {
    add('中心', summary.center === undefined ? '—' : `(${formatVec3(summary.center)}) m`)
    add('长半轴', summary.majorRadius === undefined ? '—' : formatLength(summary.majorRadius))
    add('短半轴', summary.minorRadius === undefined ? '—' : formatLength(summary.minorRadius))
    add('旋转角', summary.rotation === undefined ? '—' : formatAngleDegrees(summary.rotation))
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'spline') {
    add('拟合点', `${summary.fitPointCount ?? 0} 个`)
    add('闭合', summary.closed === true ? '是' : '否')
    add('长度', summary.length === undefined ? '—' : formatLength(summary.length))
  } else if (summary.kind === 'planar-surface') {
    if (Array.isArray(summary.corners)) {
      add('角点', `${summary.corners.length} 个`)
      add('origin', `(${formatVec3(summary.corners[0])}) m`)
    }
    add('面积', summary.area === undefined ? '—' : formatArea(summary.area))
    if (Array.isArray(summary.normal)) {
      add('法向', `(${formatVec3(summary.normal)})`)
    }
  }

  root.append(list)
}

function appendPropsHint(doc, root) {
  const title = doc.createElement('p')
  title.className = 'bio-geo-props-title'
  setText(title, '选中对象')
  root.append(title)
  const hint = doc.createElement('p')
  hint.className = 'bio-geo-props-hint'
  setText(hint, '点击视口对象或上方列表项查看属性。')
  root.append(hint)
}

/**
 * 造右栏几何对象面板。
 *
 * @param {object} session `createGeoSession` 返回值
 */
export function createGeoObjectsPanel(session) {
  return {
    id: GEO_OBJECTS_PANEL_ID,
    title: '几何对象',
    slot: 'right',
    order: 24,
    icon: '◇',
    mount(container) {
      const doc = container.ownerDocument ?? globalThis.document
      const root = doc.createElement('div')
      root.className = 'bio-geo-panel'
      root.setAttribute('data-role', 'geo-objects')
      container.append(root)

      const head = doc.createElement('div')
      head.className = 'bio-geo-panel-head'
      const title = doc.createElement('span')
      title.className = 'bio-geo-panel-title'
      setText(title, '几何对象')
      const count = doc.createElement('span')
      count.className = 'bio-geo-panel-count'
      head.append(title, count)
      root.append(head)

      const scroll = doc.createElement('div')
      scroll.className = 'bio-geo-panel-scroll'
      root.append(scroll)

      const props = doc.createElement('div')
      props.className = 'bio-geo-props'
      root.append(props)

      function render() {
        const state = session.getState()
        count.textContent = state.loaded ? `${state.objectCount} 个对象` : '未加载'

        scroll.textContent = ''
        props.textContent = ''

        if (!state.loaded) {
          const empty = doc.createElement('p')
          empty.className = 'bio-geo-panel-empty'
          setText(
            empty,
            state.status === 'loading'
              ? '正在读取几何文档…'
              : state.lastError !== null
                ? state.lastError
                : '尚未加载几何文档。',
          )
          scroll.append(empty)
          appendPropsHint(doc, props)
          return
        }

        const groups = groupObjects(state.document)
        const sections = [
          ['点', groups.points],
          ['曲线', groups.curves],
          ['面', groups.surfaces],
        ]
        let rendered = 0
        for (const [groupTitle, definitions] of sections) {
          if (definitions.length === 0) continue
          rendered += definitions.length
          const group = doc.createElement('div')
          group.className = 'bio-geo-group'
          const heading = doc.createElement('div')
          heading.className = 'bio-geo-group-title'
          const name = doc.createElement('span')
          setText(name, groupTitle)
          const groupCount = doc.createElement('span')
          groupCount.className = 'bio-geo-group-count'
          setText(groupCount, String(definitions.length))
          heading.append(name, groupCount)
          group.append(heading)

          for (const definition of definitions) {
            const row = makeRow(doc, definition)
            if (definition.id === state.selectedId) {
              row.classList.add('is-selected')
              row.setAttribute('aria-current', 'true')
            }
            row.addEventListener('click', () => {
              session.select(definition.id)
            })
            group.append(row)
          }
          scroll.append(group)
        }

        if (rendered === 0) {
          const empty = doc.createElement('p')
          empty.className = 'bio-geo-panel-empty'
          setText(empty, '文档中还没有几何对象。用「点…」创建第一个点。')
          scroll.append(empty)
        }

        const summary =
          state.selectedId === null ? null : describeObject(state.document, state.selectedId)
        if (summary === null) {
          appendPropsHint(doc, props)
        } else {
          appendProps(doc, props, summary)
        }
      }

      const unsubscribe = session.subscribe(render)
      render()

      return () => {
        unsubscribe()
        root.remove()
      }
    },
  }
}
