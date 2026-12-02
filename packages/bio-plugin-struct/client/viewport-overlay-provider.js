/**
 * 结构视口的 **OverlayProvider 适配层**（Phase 5）：结果 / 荷载 / 变形 /
 * 色条与"数据问题清单"的 DOM 内容。
 *
 * 三维图元（箭头、变形曲线、内力带）属于场景 provider；这里负责的是**叠加在
 * 画布上的读数列**：
 *
 *  - 右缘竖直色条（`bio-viewport/colorbar`）——标题/刻度/渐变/脚注全部由
 *    结构侧 `getLegend()` 现算（结构语义留在领域），provider 只拥有 DOM 与
 *    生命周期；
 *  - 左下角问题清单（`.bio-viewport-notices`）——行文案由 `getNotes()` 给，
 *    provider 负责建节点、只在内容变化时写 DOM。
 *
 * 性能：`render()` 每帧都会被宿主调用，但 provider 只在 `setLegend()` /
 * `setNotes()`（或 `update()`）把对应内容标脏后才真正碰 DOM；内容签名相同
 * 时直接短路。这样"相机转一圈"不会重写色条。
 *
 * 不 import three/DOM 全局：`createColorbar` 与 `createNotesElement` 都从
 * 参数注入，Node 单测可用假对象覆盖生命周期与增量渲染。
 */

/** 结构覆盖层 provider 的稳定 id（诊断/验收按它断言）。 */
export const STRUCT_OVERLAY_PROVIDER_ID = 'struct-overlay'

/** 容器类名；定位/字体/配色全部在 `bio-ui` 的 `.bio-viewport-notices` 里。 */
function defaultCreateNotesElement() {
  const element = document.createElement('div')
  element.className = 'bio-viewport-notices'
  return element
}

/**
 * 单行问题条目的类名。
 *
 * Phase 5：颜色走 `--bio-viewport-notice-*` token（`bio-ui/src/styles.ts`），
 * 插件不写内联色值——否则样式门禁会把"搬进 provider"当成新增违规。
 */
const NOTE_ITEM_CLASS = 'bio-viewport-notice-item'

/**
 * @typedef {object} StructOverlayProviderOptions
 * @property {string} [id]
 * @property {unknown} parent 色条/问题清单挂载的 DOM 容器
 * @property {(options: {parent: unknown}) => object} createColorbar 内核 `createColorbar`
 * @property {() => ({title: string, ticks: string[], gradient: string, note?: string} | null)} getLegend
 *   当前色条内容；`null` = 隐藏
 * @property {() => string[]} [getNotes] 当前问题清单（空数组 = 不显示）
 * @property {() => {width: number, height: number, windowWidth: number}} layoutInput
 *   色条布局输入（画布尺寸/窗口宽度）
 * @property {() => unknown} [createNotesElement] 可注入的 DOM 工厂（Node 测试用）
 */

/**
 * 创建结构覆盖层 provider。
 *
 * @param {StructOverlayProviderOptions} options
 */
export function createStructOverlayProvider(options) {
  const {
    id = STRUCT_OVERLAY_PROVIDER_ID,
    parent,
    createColorbar,
    getLegend,
    getNotes = () => [],
    layoutInput,
    createNotesElement = defaultCreateNotesElement,
  } = options
  if (typeof createColorbar !== 'function') {
    throw new TypeError('createStructOverlayProvider 需要 createColorbar。')
  }
  if (typeof getLegend !== 'function') {
    throw new TypeError('createStructOverlayProvider 需要 getLegend。')
  }
  if (typeof layoutInput !== 'function') {
    throw new TypeError('createStructOverlayProvider 需要 layoutInput。')
  }

  let colorbar = null
  let notesElement = null
  let attached = false
  let disposed = false
  let requestRender = null
  let legendDirty = false
  let notesDirty = false
  let lastLegendKey = null
  let lastNotesKey = null
  let legendRenders = 0
  let legendHides = 0
  let legendSkips = 0
  let notesUpdates = 0
  let renderCalls = 0

  function requestNextFrame() {
    if (typeof requestRender === 'function') requestRender()
  }

  function applyLegend() {
    if (colorbar === null) return
    const spec = getLegend()
    const key = spec === null || spec === undefined ? 'null' : JSON.stringify(spec)
    if (key === lastLegendKey) {
      legendSkips += 1
      return
    }
    lastLegendKey = key
    if (spec === null || spec === undefined) {
      colorbar.hide()
      legendHides += 1
      return
    }
    colorbar.render(spec, layoutInput())
    legendRenders += 1
  }

  function applyNotes() {
    if (notesElement === null) return
    const lines = (getNotes() ?? []).map((line) => String(line))
    const key = JSON.stringify(lines)
    if (key === lastNotesKey) return
    lastNotesKey = key
    notesUpdates += 1
    notesElement.textContent = ''
    for (const line of lines) {
      const item = (globalThis.document ?? null)?.createElement?.('div') ?? null
      if (item === null) {
        // Node/无 DOM 环境只记录文本，不为测试伪造 DOM。
        notesElement.textContent += `${line}\n`
        continue
      }
      item.textContent = `⚠ ${line}`
      item.className = NOTE_ITEM_CLASS
      notesElement.append(item)
    }
  }

  return {
    id,
    /** 注册时建 DOM；资源登记到宿主所有权作用域，移除时由宿主兜底释放。 */
    attach(context) {
      if (attached || disposed) return
      attached = true
      requestRender =
        typeof context?.requestRender === 'function' ? context.requestRender : null
      const ownership = context?.ownership ?? null
      const colorbarInstance = createColorbar({ parent })
      colorbar = colorbarInstance
      if (ownership !== null && typeof ownership.add === 'function') {
        // 闭包捕获实例本身，而不是读可变的 `colorbar`：provider.dispose()
        // 会先置空字段，作用域随后释放时仍必须能销毁 DOM。
        ownership.add({
          dispose: () => {
            colorbarInstance.destroy?.()
          },
        })
      }
      const notesInstance = createNotesElement()
      notesElement = notesInstance
      if (typeof parent?.append === 'function') parent.append(notesInstance)
      if (ownership !== null && typeof ownership.add === 'function') {
        ownership.add({
          dispose: () => {
            notesInstance.remove?.()
          },
        })
      }
      legendDirty = true
      notesDirty = true
    },
    /** 场景变更（结果/荷载/变形）：标脏，下一帧统一重画。 */
    update(change) {
      if (!attached || disposed) return
      if (change === null || typeof change !== 'object') return
      legendDirty = true
      notesDirty = true
      requestNextFrame()
    },
    /** 每帧（真实 draw 之后）；只有标脏/内容变化时才碰 DOM。 */
    render() {
      if (!attached || disposed) return
      renderCalls += 1
      if (legendDirty) {
        legendDirty = false
        applyLegend()
      }
      if (notesDirty) {
        notesDirty = false
        applyNotes()
      }
    },
    /** 宿主移除/销毁时调用一次；DOM 释放由 ownership 兜底（避免双释放）。 */
    dispose() {
      if (disposed) return
      disposed = true
      attached = false
      requestRender = null
      colorbar = null
      notesElement = null
    },
    /** 结构侧在色条内容将要变化时调用（sync / 切语言 / 结果切换）。 */
    invalidateLegend() {
      legendDirty = true
      requestNextFrame()
    },
    /** 结构侧在问题清单将要变化时调用。 */
    invalidateNotes() {
      notesDirty = true
      requestNextFrame()
    },
    /** 色条只读快照（诊断/验收用；未 attach 时为 null）。 */
    colorbarInfo() {
      if (colorbar === null) return null
      const element = colorbar.element ?? null
      return {
        visible: colorbar.visible === true,
        tickSide: element?.dataset?.tickSide ?? null,
        barHeight: Number(element?.dataset?.barHeight) || 0,
        barWidth: Number(element?.dataset?.barWidth) || 0,
        text: typeof element?.innerText === 'string' ? element.innerText : '',
      }
    },
    /** 诊断：证明"叠加层内容真的走 provider"且没有每帧重写 DOM。 */
    stats() {
      return {
        id,
        attached,
        disposed,
        legendDirty,
        notesDirty,
        legendRenders,
        legendHides,
        legendSkips,
        notesUpdates,
        renderCalls,
        lastLegendKey,
      }
    },
  }
}
