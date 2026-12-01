/**
 * 图层面板（P314：**左栏**）。
 *
 * 为什么在左栏：AutoCAD / Revit 的图层/对象浏览器都在左侧，右侧留给
 * **选中图元的属性**（`properties.js`）。P314 之前正好反过来——图层在右栏，
 * 用户要先切右栏才能开关图层。
 *
 * 图纸的图层是"跨专业共享"的最小单位：轴网、柱、梁、标注分属不同图层，
 * 各专业按图层取用（§7 "提取规则归专业" 的入口）。面板除显示外还提供：
 *
 *  - 可见性开关（隐藏的层不参与绘制、选择与捕捉）；
 *  - **当前图层**（新图元落到哪一层；点击图层名切换）；
 *  - 新建图层（名称去重，空名/重复名行内报错，不弹原生对话框）。
 *
 * 所有状态都在视口里；本面板只读 `viewport.layers()` 并调它的写方法，
 * 不维护第二份图层表。
 */

/** 图层面板的样式（只使用 token）。 */
export const DRAFT_LAYERS_STYLES = `
.bio-cad-layers {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2);
  min-height: 0;
  overflow: auto;
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.5 system-ui, sans-serif;
}
.bio-cad-layers-title {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-layers-create {
  display: flex;
  gap: var(--bio-space-1);
}
.bio-cad-layers-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 22px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
}
.bio-cad-layers-input:focus {
  border-color: var(--bio-focus-ring);
}
.bio-cad-layers-button {
  flex: 0 0 auto;
  height: 22px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  cursor: pointer;
}
.bio-cad-layers-button:hover {
  background: var(--bio-hover);
}
.bio-cad-layers-error {
  margin: 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
}
.bio-cad-layers-error[hidden] {
  display: none;
}
.bio-cad-layers-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bio-cad-layer-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 3px var(--bio-space-1);
  border: 1px solid transparent;
  border-radius: var(--bio-radius-md);
}
.bio-cad-layer-row:hover {
  background: var(--bio-hover);
}
.bio-cad-layer-row.is-current {
  border-color: var(--bio-accent-border);
  background: var(--bio-sel);
}
.bio-cad-layer-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.bio-cad-layer-count {
  flex: 0 0 auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-layer-swatch {
  flex: 0 0 auto;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  background: var(--bio-text-dim);
}
.bio-cad-layer-swatch.is-color-0 { background: var(--bio-muted); }
.bio-cad-layer-swatch.is-color-1 { background: var(--bio-accent); }
.bio-cad-layer-swatch.is-color-2 { background: var(--bio-ok); }
.bio-cad-layer-swatch.is-color-3 { background: var(--bio-warn); }
.bio-cad-layer-swatch.is-color-4 { background: var(--bio-error); }
.bio-cad-layer-swatch.is-color-5 { background: var(--bio-text-dim); }
.bio-cad-layers-note {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-layers-dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px var(--bio-space-2);
  margin: 0;
}
.bio-cad-layers-dt {
  color: var(--bio-muted);
}
.bio-cad-layers-dd {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
`

/** 图层颜色序号：按图层在列表里的位置循环取 token 色板（不硬编码色值）。 */
/** 图层色块语义色（与旧 `is-color-0..5` 的六个 token 一一对应）。 */
const LAYER_SWATCH_TONES = ['muted', 'accent', 'ok', 'warn', 'error', 'text-dim']

/**
 * 图层色块：有 `api.ui.ColorSwatch` 时用统一原语（语义色走 `--bio-*` token），
 * 旧宿主退回原来的 class 色块。色块是**装饰**，可读名称由 aria-label 给出。
 */
function createLayerSwatch(api, layer, index, doc = document) {
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  if (ui !== null && typeof ui === 'object' && typeof ui.ColorSwatch === 'function') {
    const tone = LAYER_SWATCH_TONES[layerColorIndex(index) % LAYER_SWATCH_TONES.length]
    const swatch = ui.ColorSwatch({
      tone,
      size: 'sm',
      label: `${layer.name} 图层颜色`,
      title: '图层颜色（按图层序号着色）',
    })
    return swatch.element
  }
  const span = doc.createElement('span')
  span.className = `bio-cad-layer-swatch is-color-${layerColorIndex(index)}`
  return span
}

export function layerColorIndex(index) {
  return ((index % 6) + 6) % 6
}

/**
 * 建图层面板。
 *
 * @param {object} api 客户端插件 facade（可选；面板不依赖它也能工作）
 */
export function createDraftLayersPanel(api = null) {
  return {
    id: 'bio-plugin-cad.layers',
    title: '图层',
    slot: 'left',
    order: 10,
    icon: '≡',
    mount(container) {
      container.textContent = ''
      const root = document.createElement('div')
      root.className = 'bio-cad-layers'
      root.dataset.role = 'cad-layers-panel'

      const drawingBox = document.createElement('div')
      const createRow = document.createElement('div')
      createRow.className = 'bio-cad-layers-create'
      const input = document.createElement('input')
      input.className = 'bio-cad-layers-input'
      input.placeholder = '新图层名'
      input.setAttribute('aria-label', '新图层名')
      const createButton = document.createElement('button')
      createButton.type = 'button'
      createButton.className = 'bio-cad-layers-button'
      createButton.textContent = '新建图层'
      createRow.append(input, createButton)
      const errorLine = document.createElement('p')
      errorLine.className = 'bio-cad-layers-error'
      errorLine.hidden = true
      const listBox = document.createElement('div')
      listBox.className = 'bio-cad-layers-list'
      listBox.dataset.role = 'cad-layer-list'
      const note = document.createElement('p')
      note.className = 'bio-cad-layers-note'
      note.textContent =
        '点击图层名设为当前图层（新图元落到该层）；勾选框控制可见性。' +
        '各专业按图层取用自己关心的部分——这是"提取规则归专业"的入口。'
      root.append(drawingBox, createRow, errorLine, listBox, note)
      container.append(root)

      const viewport = () => globalThis.window?.__draftViewportApi ?? null
      const showError = (message) => {
        errorLine.hidden = message === null
        errorLine.textContent = message ?? ''
      }

      const render = () => {
        drawingBox.textContent = ''
        listBox.textContent = ''
        const view = viewport()
        if (view === null || typeof view.layers !== 'function') {
          const waiting = document.createElement('p')
          waiting.className = 'bio-cad-layers-note'
          waiting.textContent = '等待图纸…'
          drawingBox.append(waiting)
          return
        }
        const state = view.layers()
        if (state === null || typeof state !== 'object') return
        if (state.drawing !== null && state.drawing !== undefined) {
          const dl = document.createElement('dl')
          dl.className = 'bio-cad-layers-dl'
          for (const [key, value] of [
            ['图纸', state.drawing.title ?? state.drawing.name ?? '未命名'],
            ['格式', String(state.drawing.format ?? 'dxf').toUpperCase()],
            ['图元', String(state.entityCount ?? 0)],
            ['当前层', state.currentLayer ?? '—'],
          ]) {
            const dt = document.createElement('dt')
            dt.className = 'bio-cad-layers-dt'
            dt.textContent = key
            const dd = document.createElement('dd')
            dd.className = 'bio-cad-layers-dd'
            dd.textContent = value
            dl.append(dt, dd)
          }
          drawingBox.append(dl)
        }
        state.layers.forEach((layer, index) => {
          const row = document.createElement('div')
          row.className = `bio-cad-layer-row${layer.name === state.currentLayer ? ' is-current' : ''}`
          row.dataset.layer = layer.name
          const checkbox = document.createElement('input')
          checkbox.type = 'checkbox'
          checkbox.checked = layer.visible !== false
          checkbox.title = '显示/隐藏图层'
          checkbox.addEventListener('change', () => {
            view.setLayerVisible?.(layer.name, checkbox.checked)
          })
          const swatch = createLayerSwatch(api, layer, index)
          const name = document.createElement('span')
          name.className = 'bio-cad-layer-name'
          name.textContent = layer.name
          name.title = `${layer.name}（点击设为当前图层）`
          name.addEventListener('click', () => {
            view.setCurrentLayer?.(layer.name)
          })
          const count = document.createElement('span')
          count.className = 'bio-cad-layer-count'
          count.textContent = String(layer.count ?? 0)
          row.append(checkbox, swatch, name, count)
          listBox.append(row)
        })
        if (state.layers.length === 0) {
          const empty = document.createElement('p')
          empty.className = 'bio-cad-layers-note'
          empty.textContent = '还没有图层。新建一个图层开始画图。'
          listBox.append(empty)
        }
      }

      const createFromInput = () => {
        const view = viewport()
        if (view === null) {
          showError('图纸视口尚未就绪：请先打开一张图纸')
          return
        }
        const name = input.value.trim()
        if (name === '') {
          showError('图层名不能为空')
          return
        }
        const result = view.createLayer?.(name)
        if (result?.ok === false) {
          showError(result.message ?? '新建图层失败')
          return
        }
        showError(null)
        input.value = ''
        render()
      }
      createButton.addEventListener('click', createFromInput)
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          createFromInput()
        }
      })

      const onState = () => render()
      globalThis.window?.addEventListener('bio:draft-state-change', onState)
      globalThis.window?.addEventListener('bio:draft-loaded', onState)
      globalThis.window?.addEventListener('bio:draft-layers-change', onState)

      render()

      return () => {
        globalThis.window?.removeEventListener('bio:draft-state-change', onState)
        globalThis.window?.removeEventListener('bio:draft-loaded', onState)
        globalThis.window?.removeEventListener('bio:draft-layers-change', onState)
        root.remove()
      }
    },
  }
}

/** 旧导出（P314 之前 index.js 直接引用的静态面板）：保留但改为左栏。 */
export const draftLayersPanel = createDraftLayersPanel(null)
