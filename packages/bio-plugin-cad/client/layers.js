import { t } from './i18n.js'
/**
 * 图层面板（P314：**左栏**；P316：行内编辑）。
 *
 * 为什么在左栏：AutoCAD / Revit 的图层/对象浏览器都在左侧，右侧留给
 * **选中图元的属性**（`properties.js`）。P314 之前正好反过来——图层在右栏，
 * 用户要先切右栏才能开关图层。
 *
 * 图纸的图层是"跨专业共享"的最小单位：轴网、柱、梁、标注分属不同图层，
 * 各专业按图层取用（§7 "提取规则归专业" 的入口）。面板除显示外还提供：
 *
 *  - 行内 **重命名**（双击图层名，Enter/blur 提交、Esc 取消，错误原地提示）；
 *  - 行内 **颜色**（点色块弹出小色板，不弹模态框；P325 起颜色是**图纸数据**
 *    ——随 DXF 图层表保存/重开，见 `viewport.js` 的 `setLayerColor`）；
 *  - 行内颜色按当前值显示（文档给的颜色优先，没有才用默认色板）；
 *  - 可见性 eye、当前图层（点击图层名或 ◎ 按钮）；
 *  - 新建图层（名称去重，空名/重复名行内报错，不弹原生对话框）。
 *
 * 所有状态都在视口里；本面板只读 `viewport.layers()` 并调它的写方法，
 * 不维护第二份图层表。编辑态存在本面板的闭包里，视口 emit 触发重绘后由
 * `render()` 原位恢复输入框、光标与滚动位置——用户不会"点一下闪一下"。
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
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-width: 0;
  padding: 2px var(--bio-space-1);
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
.bio-cad-layer-eye {
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  line-height: 1;
  cursor: pointer;
}
.bio-cad-layer-eye:hover {
  background: var(--bio-control-bg);
  color: var(--bio-text);
}
.bio-cad-layer-eye[aria-pressed="true"] {
  color: var(--bio-accent-text);
}
.bio-cad-layer-swatch {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  padding: 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-layer-color, var(--bio-text-dim));
  cursor: pointer;
}
.bio-cad-layer-swatch:hover {
  border-color: var(--bio-line-hover);
}
.bio-cad-layer-swatch.is-color-0 { background: var(--bio-muted); }
.bio-cad-layer-swatch.is-color-1 { background: var(--bio-accent); }
.bio-cad-layer-swatch.is-color-2 { background: var(--bio-ok); }
.bio-cad-layer-swatch.is-color-3 { background: var(--bio-warn); }
.bio-cad-layer-swatch.is-color-4 { background: var(--bio-error); }
.bio-cad-layer-swatch.is-color-5 { background: var(--bio-text-dim); }
.bio-cad-layer-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.bio-cad-layer-name-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 22px;
  padding: 0 var(--bio-space-1);
  border: 1px solid var(--bio-focus-ring);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
}
.bio-cad-layer-name-input.is-invalid {
  border-color: var(--bio-error);
}
.bio-cad-layer-count {
  flex: 0 0 auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-layer-current {
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  line-height: 1;
  cursor: pointer;
}
.bio-cad-layer-current:hover {
  border-color: var(--bio-line);
  color: var(--bio-text);
}
.bio-cad-layer-current[disabled] {
  color: var(--bio-accent);
  cursor: default;
}
.bio-cad-layer-error {
  margin: 0;
  padding: 0 var(--bio-space-1) 2px 26px;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
}
.bio-cad-layer-error[hidden] {
  display: none;
}
.bio-cad-layer-palette {
  position: absolute;
  z-index: 6;
  top: calc(100% - 2px);
  left: 20px;
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  width: 138px;
  padding: 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-field);
  box-shadow: 0 6px 18px var(--bio-shadow-strong);
}
.bio-cad-layer-palette.is-up {
  top: auto;
  bottom: calc(100% - 2px);
}
.bio-cad-palette-swatch {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-swatch-color, var(--bio-text-dim));
  cursor: pointer;
}
.bio-cad-palette-swatch:hover {
  border-color: var(--bio-accent-border);
}
.bio-cad-palette-custom {
  width: 100%;
  height: 22px;
  margin-top: 3px;
  padding: 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  cursor: pointer;
}
.bio-cad-palette-label {
  width: 100%;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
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
      label: t("cad.layers.p0-layer-color", { p0: String(layer.name) }),
      title: t("cad.layers.layer-color-color-by-layer-number"),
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

/** 色板预设：读当前主题的 token 值（不写死色值，深浅色自动跟随）。 */
const PALETTE_TOKENS = [
  ['--bio-accent', t("cad.layers.accent")],
  ['--bio-ok', t("cad.layers.green")],
  ['--bio-warn', t("cad.layers.yellow")],
  ['--bio-error', t("cad.layers.red")],
  ['--bio-text-dim', t("cad.layers.dark-gray")],
  ['--bio-muted', t("cad.layers.gray")],
]

/**
 * 建图层面板。
 *
 * @param {object} api 客户端插件 facade（可选；面板不依赖它也能工作）
 */
export function createDraftLayersPanel(api = null) {
  return {
    id: 'bio-plugin-cad.layers',
    title: t("cad.commands.layer"),
    slot: 'left',
    order: 10,
    icon: '≡',
    mount(container) {
      container.textContent = ''
      const root = document.createElement('div')
      root.className = 'bio-cad-layers'
      root.dataset.role = 'cad-layers-panel'

      const createRow = document.createElement('div')
      createRow.className = 'bio-cad-layers-create'
      const input = document.createElement('input')
      input.className = 'bio-cad-layers-input'
      input.placeholder = t("cad.layers.new-layer-name")
      input.setAttribute('aria-label', t("cad.layers.new-layer-name"))
      const createButton = document.createElement('button')
      createButton.type = 'button'
      createButton.className = 'bio-cad-layers-button'
      createButton.textContent = t("cad.commands.new-layer")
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
        t("cad.layers.double-click-the-layer-name-to-rename-enter-to-s") +
        t("cad.layers.click-the-layer-name-or-to-set-it-as-the-current") +
        t("cad.layers.this-is-the-entrance-to-extracting-rules-to-prof")
      root.append(createRow, errorLine, listBox, note)
      container.append(root)

      /**
       * 行内编辑态。`kind: 'name' | 'color'`；`error` 非空时在行下原地提示。
       * 放在闭包里而不是 DOM 上：视口 emit 会整体重绘，编辑框必须能原位重建。
       */
      let editing = null
      /** 编辑控件是否已在 DOM 里：编辑期间外部 emit 不整体重绘（防止输入框被冲掉）。 */
      let editRendered = false
      const viewport = () => globalThis.window?.__draftViewportApi ?? null
      const showCreateError = (message) => {
        errorLine.hidden = message === null
        errorLine.textContent = message ?? ''
      }
      const tokenValue = (name) => {
        try {
          const value = globalThis.getComputedStyle?.(root)?.getPropertyValue(name)?.trim() ?? ''
          return value
        } catch {
          return ''
        }
      }
      const layerRow = (name) => listBox.querySelector(`[data-layer="${cssEscape(name)}"]`)
      const cssEscape = (value) =>
        typeof globalThis.CSS?.escape === 'function'
          ? globalThis.CSS.escape(value)
          : String(value).replace(/["\\]/g, '\\$&')

      /** 在**当前 DOM** 上原地显示编辑错误：不重绘，输入框与光标都留着。 */
      const showInlineError = (message) => {
        if (editing === null) return
        editing.error = message
        const row = layerRow(editing.name)
        if (row === null) return
        // 错误行是列表里的独立元素（行内放不下整句错误），不是行的子节点。
        const error = [...listBox.querySelectorAll('[data-layer-inline-error]')].find(
          (element) => element.dataset.layerErrorFor === editing.name,
        )
        if (error !== undefined) {
          error.hidden = false
          error.textContent = message
        }
        const inputEl = row.querySelector('[data-layer-inline-name]')
        if (inputEl !== null) inputEl.classList.add('is-invalid')
      }

      const clearEditing = () => {
        editing = null
        editRendered = false
        for (const stale of listBox.querySelectorAll('[data-layer-inline-error]')) {
          stale.hidden = true
          stale.textContent = ''
        }
      }

      /** 结束编辑并重绘一次（成功/取消/外点关闭共用）。 */
      const endEditing = () => {
        clearEditing()
        render()
      }

      const render = () => {
        if (editing !== null && editRendered) return
        const view = viewport()
        if (view === null || typeof view.layers !== 'function') {
          listBox.textContent = ''
          const waiting = document.createElement('p')
          waiting.className = 'bio-cad-layers-note'
          waiting.textContent = t("cad.properties.waiting-for-drawings")
          listBox.append(waiting)
          return
        }
        const state = view.layers()
        if (state === null || typeof state !== 'object') return
        // 重绘前记住滚动位置：编辑提交/外部刷新后图层行不"跳回顶部"。
        // 面板自身不一定滚动（左栏槽位 body 也可能承担滚动），两处都记。
        const scrollTop = root.scrollTop
        const parentScrollTop = root.parentElement?.scrollTop ?? 0
        const selectionStart = editing?.selectionStart ?? null
        const selectionEnd = editing?.selectionEnd ?? null
        listBox.textContent = ''
        state.layers.forEach((layer, index) => {
          const isCurrent = layer.name === state.currentLayer || layer.current === true
          const row = document.createElement('div')
          row.className = `bio-cad-layer-row${isCurrent ? ' is-current' : ''}`
          row.dataset.layer = layer.name
          row.dataset.layerName = layer.name

          const eye = document.createElement('button')
          eye.type = 'button'
          eye.className = 'bio-cad-layer-eye'
          eye.setAttribute('data-layer-toggle', 'visible')
          eye.setAttribute('aria-pressed', layer.visible !== false ? 'true' : 'false')
          eye.setAttribute('aria-label', layer.visible !== false ? t("cad.layers.hide-layer") : t("cad.layers.show-layers"))
          eye.title = layer.visible !== false ? t("cad.layers.hide-layer") : t("cad.layers.show-layers")
          eye.textContent = layer.visible !== false ? '◉' : '○'
          eye.addEventListener('click', () => {
            view.setLayerVisible?.(layer.name, layer.visible === false)
          })

          const swatch = document.createElement('button')
          swatch.type = 'button'
          swatch.className = 'bio-cad-layer-swatch'
          swatch.setAttribute('data-layer-action', 'color')
          swatch.title = t("cad.layers.p0-click-to-change-the-display-color", { p0: String(layer.name) })
          if (typeof layer.color === 'string' && layer.color !== '') {
            swatch.style.setProperty('--bio-layer-color', layer.color)
          } else {
            swatch.classList.add(`is-color-${layerColorIndex(index)}`)
          }
          swatch.addEventListener('click', (event) => {
            event.stopPropagation()
            if (editing !== null) clearEditing()
            editRendered = false
            editing = { kind: 'color', name: layer.name, draft: '', error: null }
            render()
          })

          const name = document.createElement('span')
          name.className = 'bio-cad-layer-name'
          name.dataset.layerNameText = ''
          name.textContent = layer.name
          name.title = t("cad.layers.p0-click-to-set-as-current-layer-double-click-to", { p0: String(layer.name) })
          name.addEventListener('click', () => {
            if (editing !== null) return
            view.setCurrentLayer?.(layer.name)
          })
          name.addEventListener('dblclick', (event) => {
            event.preventDefault()
            if (editing !== null) clearEditing()
            editRendered = false
            editing = { kind: 'name', name: layer.name, draft: layer.name, error: null }
            render()
          })

          const count = document.createElement('span')
          count.className = 'bio-cad-layer-count'
          count.textContent = String(layer.count ?? 0)

          const current = document.createElement('button')
          current.type = 'button'
          current.className = 'bio-cad-layer-current'
          current.setAttribute('data-layer-action', 'current')
          current.setAttribute('aria-label', isCurrent ? t("cad.commands.current-layer") : t("cad.layers.set-as-current-layer"))
          current.title = isCurrent ? t("cad.commands.current-layer") : t("cad.layers.set-as-current-layer")
          current.textContent = '◎'
          current.disabled = isCurrent
          current.addEventListener('click', () => {
            view.setCurrentLayer?.(layer.name)
          })

          row.append(eye, swatch, name, count, current)
          listBox.append(row)

          const error = document.createElement('p')
          error.className = 'bio-cad-layer-error'
          error.setAttribute('data-layer-inline-error', layer.name)
          error.setAttribute('data-layer-error-for', layer.name)
          error.hidden = true
          listBox.append(error)

          if (editing !== null && editing.name === layer.name && editing.kind === 'name') {
            row.classList.add('is-editing')
            const nameInput = document.createElement('input')
            nameInput.type = 'text'
            nameInput.className = 'bio-cad-layer-name-input'
            nameInput.setAttribute('data-layer-inline-name', layer.name)
            nameInput.value = editing.draft
            if (editing.error !== null) {
              nameInput.classList.add('is-invalid')
              error.hidden = false
              error.textContent = editing.error
            }
            nameInput.addEventListener('input', () => {
              editing.draft = nameInput.value
              editing.selectionStart = nameInput.selectionStart
              editing.selectionEnd = nameInput.selectionEnd
            })
            nameInput.addEventListener('keydown', (event) => {
              event.stopPropagation()
              if (event.key === 'Enter') {
                event.preventDefault()
                commitRename(nameInput.value)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                endEditing()
              }
            })
            nameInput.addEventListener('blur', () => commitRename(nameInput.value))
            name.replaceWith(nameInput)
            // 重绘后恢复光标：优先用用户最后一次选择，否则全选方便直接改名。
            const start = selectionStart ?? 0
            const end = selectionEnd ?? editing.draft.length
            queueMicrotask(() => {
              if (editing === null || editing.name !== layer.name) return
              nameInput.focus()
              try {
                nameInput.setSelectionRange(start, end)
              } catch {
                // 旧环境不支持 setSelectionRange；不影响提交。
              }
            })
          }

          if (editing !== null && editing.name === layer.name && editing.kind === 'color') {
            const palette = document.createElement('div')
            palette.className = 'bio-cad-layer-palette'
            palette.setAttribute('data-layer-palette', '')
            // 靠底部的行向上弹，避免被面板的 overflow 裁掉。
            if (index >= state.layers.length - 2) palette.classList.add('is-up')
            for (const [token, label] of PALETTE_TOKENS) {
              const color = tokenValue(token)
              if (color === '') continue
              const option = document.createElement('button')
              option.type = 'button'
              option.className = 'bio-cad-palette-swatch'
              option.title = label
              option.setAttribute('aria-label', t('cad.list.pair-paren', { left: String(label), right: String(color) }))
              option.style.setProperty('--bio-swatch-color', color)
              option.addEventListener('click', () => commitColor(color))
              palette.append(option)
            }
            const label = document.createElement('span')
            label.className = 'bio-cad-palette-label'
            label.textContent = t("cad.layers.custom-color")
            const custom = document.createElement('input')
            custom.type = 'color'
            custom.className = 'bio-cad-palette-custom'
            custom.setAttribute('data-layer-inline-color', layer.name)
            custom.title = t("cad.layers.select-layer-display-color")
            const fallback = typeof layer.color === 'string' && layer.color !== '' ? layer.color : tokenValue('--bio-accent')
            if (/^#[0-9a-fA-F]{6}$/.test(fallback)) custom.value = fallback
            custom.addEventListener('change', () => commitColor(custom.value))
            custom.addEventListener('keydown', (event) => {
              event.stopPropagation()
              if (event.key === 'Escape') {
                event.preventDefault()
                endEditing()
              }
            })
            palette.append(label, custom)
            row.append(palette)
            if (editing.error !== null) {
              error.hidden = false
              error.textContent = editing.error
            }
          }
        })
        if (state.layers.length === 0) {
          const empty = document.createElement('p')
          empty.className = 'bio-cad-layers-note'
          empty.textContent = t("cad.layers.there-are-no-layers-yet-create-a-new-layer-and-s")
          listBox.append(empty)
        }
        root.scrollTop = scrollTop
        if (root.parentElement !== null && root.parentElement !== undefined) {
          root.parentElement.scrollTop = parentScrollTop
        }
        editRendered = editing !== null
      }

      /** 提交重命名：校验失败只改原地提示，不调视口、不写文档。 */
      const commitRename = (value) => {
        if (editing === null || editing.kind !== 'name') return
        const name = typeof value === 'string' ? value.trim() : ''
        if (name === editing.name) {
          endEditing()
          return
        }
        const view = viewport()
        if (view === null) {
          showInlineError(t("cad.layers.drawing-viewport-is-not-ready"))
          return
        }
        if (name === '') {
          showInlineError(t("cad.layers.layer-name-cannot-be-empty"))
          return
        }
        if (name.length > 64) {
          showInlineError(t("cad.layers.layer-name-can-be-up-to-64-characters"))
          return
        }
        if (typeof view.renameLayer !== 'function') {
          showInlineError(t("cad.layers.the-current-viewport-does-not-support-renaming-l"))
          return
        }
        const result = view.renameLayer(editing.name, name)
        if (result?.ok !== true) {
          showInlineError(result?.message ?? t("cad.layers.failed-to-rename-layer"))
          return
        }
        endEditing()
      }

      /** 提交颜色：失败原地提示；P325 起写进文档（保存随 DXF 图层表写出）。 */
      const commitColor = (color) => {
        if (editing === null || editing.kind !== 'color') return
        const view = viewport()
        if (view === null || typeof view.setLayerColor !== 'function') {
          showInlineError(t("cad.layers.the-current-viewport-does-not-support-changing-t"))
          return
        }
        const result = view.setLayerColor(editing.name, color)
        if (result?.ok !== true) {
          showInlineError(result?.message ?? t("cad.layers.failed-to-modify-layer-color"))
          return
        }
        endEditing()
      }

      const createFromInput = () => {
        const view = viewport()
        if (view === null) {
          showCreateError(t("cad.tooltable.the-drawing-viewport-is-not-ready-yet-please-ope"))
          return
        }
        const name = input.value.trim()
        if (name === '') {
          showCreateError(t("cad.layers.layer-name-cannot-be-empty"))
          return
        }
        const result = view.createLayer?.(name)
        if (result?.ok === false) {
          showCreateError(result.message ?? t("cad.commands.failed-to-create-layer"))
          return
        }
        showCreateError(null)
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

      /** 色板外点 / Esc 关闭；重命名由输入框自己的 blur/Esc 处理。 */
      const onDocumentPointerDown = (event) => {
        if (editing === null || editing.kind !== 'color') return
        const target = event.target
        const inside =
          typeof target?.closest === 'function'
            ? target.closest('[data-layer-palette],[data-layer-action="color"]')
            : null
        if (inside !== null && inside !== undefined) return
        endEditing()
      }
      const onDocumentKeyDown = (event) => {
        if (event.key !== 'Escape' || editing === null || editing.kind !== 'color') return
        event.preventDefault()
        endEditing()
      }

      const onState = () => render()
      globalThis.window?.addEventListener('bio:draft-state-change', onState)
      globalThis.window?.addEventListener('bio:draft-loaded', onState)
      globalThis.window?.addEventListener('bio:draft-layers-change', onState)
      root.ownerDocument?.addEventListener('pointerdown', onDocumentPointerDown, true)
      root.ownerDocument?.addEventListener('keydown', onDocumentKeyDown, true)

      render()

      return () => {
        globalThis.window?.removeEventListener('bio:draft-state-change', onState)
        globalThis.window?.removeEventListener('bio:draft-loaded', onState)
        globalThis.window?.removeEventListener('bio:draft-layers-change', onState)
        root.ownerDocument?.removeEventListener('pointerdown', onDocumentPointerDown, true)
        root.ownerDocument?.removeEventListener('keydown', onDocumentKeyDown, true)
        root.remove()
      }
    },
  }
}

/** 旧导出（P314 之前 index.js 直接引用的静态面板）：保留但改为左栏。 */
export const draftLayersPanel = createDraftLayersPanel(null)
