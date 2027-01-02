/**
 * CAD 状态栏状态项：**捕捉 / 正交 / 栅格 / 动态输入 / 空间**（P314）。
 *
 * 为什么捕捉改到状态栏：AutoCAD 的 F3 与"对象捕捉"开关在状态栏上，用户
 * 一眼看到当前开着哪些捕捉。原来把 8 个捕捉按钮塞进功能区「开始」页，
 * 既占满了绘图组旁边的位置，也把"开关"当成了"命令"。
 *
 * 交互口径：
 *  - 点「捕捉」弹出捕捉项清单（总开关 + 端点/中点/交点/圆心/象限/垂足/切点/最近点），
 *    勾选即生效；
 *  - 点「正交」「栅格」直接切换（AutoCAD 的 F8/F7 同一语义）；
 *  - 点「动态输入」切换光标旁的长度/角度/输入回显 HUD（ADR-0068 M3）；
 *  - 点「模型/布局」在模型空间与当前布局之间切换（P314 的布局功能入口之一）。
 *
 * 状态项只读视口的 `commandState()`，所有写入都走 `viewport.set*`，不维护
 * 第二份开关状态——否则功能区的勾选态与状态栏很快会漂移。
 */

import { t } from './i18n.js'

/** 捕捉项：key 与 `snap.js` 的选项同名。 */
export const SNAP_ITEMS = Object.freeze([
  { key: 'endpoint', labelKey: 'cad.snap.endpoint.label', hintKey: 'cad.snap.endpoint.hint' },
  { key: 'midpoint', labelKey: 'cad.snap.midpoint.label', hintKey: 'cad.snap.midpoint.hint' },
  { key: 'intersection', labelKey: 'cad.snap.intersection.label', hintKey: 'cad.snap.intersection.hint' },
  { key: 'center', labelKey: 'cad.snap.center.label', hintKey: 'cad.snap.center.hint' },
  { key: 'quadrant', labelKey: 'cad.snap.quadrant.label', hintKey: 'cad.snap.quadrant.hint' },
  { key: 'perpendicular', labelKey: 'cad.snap.perpendicular.label', hintKey: 'cad.snap.perpendicular.hint' },
  { key: 'tangent', labelKey: 'cad.snap.tangent.label', hintKey: 'cad.snap.tangent.hint' },
  { key: 'nearest', labelKey: 'cad.snap.nearest.label', hintKey: 'cad.snap.nearest.hint' },
])

/** 状态项与弹出层的样式（只使用 token）。 */
export const CAD_STATUS_STYLES = `
.bio-cad-snap-pop {
  position: fixed;
  left: var(--bio-cad-pop-x, 0);
  top: var(--bio-cad-pop-y, 0);
  z-index: 45;
  min-width: 208px;
  padding: var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  box-shadow: var(--bio-shadow);
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.5 system-ui, sans-serif;
}
.bio-cad-snap-title {
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-snap-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 2px var(--bio-space-1);
  border-radius: var(--bio-radius-md);
  cursor: pointer;
}
.bio-cad-snap-row:hover {
  background: var(--bio-hover);
}
.bio-cad-snap-row.is-master {
  border-bottom: 1px solid var(--bio-line);
  margin-bottom: var(--bio-space-1);
  padding-bottom: var(--bio-space-1);
}
.bio-cad-snap-row-hint {
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
`

/** 当前状态快照；视口不在时给一份"全部关闭"的安全默认。 */
function stateOf(viewportOf) {
  const viewport = typeof viewportOf === 'function' ? viewportOf() : null
  if (viewport === null || typeof viewport.commandState !== 'function') return null
  try {
    return viewport.commandState()
  } catch {
    return null
  }
}

/** 千分位（状态栏里 3,559,845 比 3559845 好读）。 */
function countText(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '?'
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * 建 CAD 的状态栏状态项。
 *
 * @param {object} options
 * @param {() => object | null} options.viewportOf
 * @param {(message: string, kind?: string) => void} [options.notify]
 * @param {Document} [options.doc]
 * @returns {object[]} 可直接交给 `api.registerStatusItem`
 */
export function createCadStatusItems({ viewportOf, notify = () => {}, doc = undefined }) {
  const documentOf = () => doc ?? globalThis.document

  /** 弹出层：同一时刻只开一个，点外部/Esc 关闭。 */
  let popover = null
  const closePopover = () => {
    if (popover === null) return
    popover.remove()
    popover = null
  }

  const toggleSnapOption = (key, value) => {
    const viewport = viewportOf()
    if (viewport === null || typeof viewport.setSnapOption !== 'function') {
      notify(t('cad.status.snap.not-ready'), 'error')
      return
    }
    viewport.setSnapOption(key, value)
  }
  const setSnapEnabled = (enabled) => {
    const viewport = viewportOf()
    if (viewport === null || typeof viewport.setSnapEnabled !== 'function') {
      notify(t('cad.status.snap.not-ready'), 'error')
      return
    }
    viewport.setSnapEnabled(enabled)
  }

  /** 打开捕捉项弹层；按钮位置来自 `[data-command="cad.status.osnap"]`。 */
  const openSnapPopover = () => {
    closePopover()
    const owner = documentOf()
    if (!owner?.body) return
    const button = owner.querySelector?.('[data-command="cad.status.osnap"]')
    const snapshot = stateOf(viewportOf)
    const options = snapshot?.snapOptions ?? {}
    const enabled = snapshot?.snapEnabled !== false

    const pop = owner.createElement('div')
    pop.className = 'bio-cad-snap-pop'
    pop.dataset.role = 'cad-snap-popover'
    const title = owner.createElement('p')
    title.className = 'bio-cad-snap-title'
    title.textContent = t('cad.snap.title')
    pop.append(title)

    const row = (label, hint, checked, onChange, extraClass = '') => {
      const wrap = owner.createElement('label')
      wrap.className = `bio-cad-snap-row${extraClass === '' ? '' : ` ${extraClass}`}`
      const input = owner.createElement('input')
      input.type = 'checkbox'
      input.checked = checked
      input.addEventListener('change', () => onChange(input.checked))
      const text = owner.createElement('span')
      text.textContent = label
      const note = owner.createElement('span')
      note.className = 'bio-cad-snap-row-hint'
      note.textContent = hint
      wrap.append(input, text, note)
      pop.append(wrap)
    }

    row(t('cad.snap.master'), 'F3', enabled, (checked) => setSnapEnabled(checked), 'is-master')
    for (const item of SNAP_ITEMS) {
      row(t(item.labelKey), t(item.hintKey), options[item.key] === true, (checked) =>
        toggleSnapOption(item.key, checked),
      )
    }

    owner.body.append(pop)
    // 位置在挂载后按按钮方框算（fixed 定位，不改变状态栏布局）。
    const rect = button?.getBoundingClientRect?.()
    if (rect !== undefined && Number.isFinite(rect?.left)) {
      const width = 232
      const left = Math.max(8, Math.min(rect.left, (globalThis.innerWidth ?? 0) - width - 8))
      const top = Math.max(8, (rect.top ?? 0) - (SNAP_ITEMS.length + 2) * 24 - 24)
      pop.style.setProperty('--bio-cad-pop-x', `${Math.round(left)}px`)
      pop.style.setProperty('--bio-cad-pop-y', `${Math.round(top)}px`)
    }
    popover = pop

    // 捕获阶段 + 同参数移除：否则反复打开会在 document 上堆监听器。
    const onPointerDown = (event) => {
      if (pop.contains?.(event.target) === true) return
      closePopover()
      owner.removeEventListener?.('pointerdown', onPointerDown, true)
    }
    owner.addEventListener?.('pointerdown', onPointerDown, true)
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      closePopover()
      owner.removeEventListener?.('keydown', onKey, true)
    }
    owner.addEventListener?.('keydown', onKey, true)
  }

  return [
    {
      // P-DWG：当前图纸的格式/只读/截断状态。状态栏是常驻的，正好回答
      // "这张图是 DWG 吗、只读吗、显示了多少实体"——不新增 ribbon 页签。
      id: 'bio-plugin-cad.load',
      commandId: 'cad.status.load',
      order: 5,
      text: () => {
        const load = stateOf(viewportOf)?.loadState
        if (load === null || load === undefined) return t('cad.status.load.unopened')
        const format = load.format === 'dwg' ? 'DWG' : 'DXF'
        if (load.truncated === true) {
          return t('cad.status.load.truncated', {
            format,
            emitted: countText(load.emittedEntities),
            total: countText(load.totalEntities),
          })
        }
        return load.readOnly === true
          ? t('cad.status.load.readonly', { format })
          : t('cad.status.load.ready', { format })
      },
      title: () => {
        const load = stateOf(viewportOf)?.loadState
        if (load === null || load === undefined) return t('cad.status.load.title.none')
        const lines = [
          t('cad.status.load.title.format', {
            format:
              load.format === 'dwg'
                ? t('cad.status.load.format.dwg')
                : t('cad.status.load.format.dxf'),
          }),
          t('cad.status.load.title.entities', {
            emitted: countText(load.emittedEntities),
            total: countText(load.totalEntities),
          }),
        ]
        if (typeof load.maxEntities === 'number') {
          lines.push(
            t('cad.status.load.title.max', { max: countText(load.maxEntities) }),
          )
        }
        if (load.truncated === true) {
          lines.push(t('cad.status.load.title.truncated'))
        }
        if (Array.isArray(load.layersRequested) && load.layersRequested.length > 0) {
          lines.push(
            t('cad.status.load.title.layers', {
              layers: load.layersRequested.join(t('cad.list.separator')),
            }),
          )
        }
        return lines.join('\n')
      },
      tone: () =>
        stateOf(viewportOf)?.loadState?.truncated === true ? 'warn' : undefined,
      onClick: () => {
        const load = stateOf(viewportOf)?.loadState
        if (load?.truncated === true) {
          notify(
            t('cad.status.load.click.truncated', {
              emitted: countText(load.emittedEntities),
              total: countText(load.totalEntities),
            }),
            'warn',
          )
          return
        }
        if (load !== null && load !== undefined) {
          notify(
            t('cad.status.load.click.info', {
              format:
                load.format === 'dwg'
                  ? t('cad.status.load.format.dwg-readonly')
                  : t('cad.status.load.format.dxf'),
              count: countText(load.emittedEntities),
            }),
            'info',
          )
        }
      },
    },
    {
      // 2D-B：未加载的块数（top-level / none 打开后才有意义）。点击直接打开
      // 块管理器的「未加载的块」区域；没有缺失时显示"全部已加载"而不是空按钮。
      id: 'bio-plugin-cad.blocks',
      commandId: 'cad.status.blocks',
      order: 6,
      text: () => {
        const snapshot = stateOf(viewportOf)
        if (snapshot?.drawingLoaded !== true) return t('cad.status.blocks.unopened')
        const count = snapshot.missingBlocks ?? 0
        return count > 0
          ? t('cad.status.blocks.missing', { count: countText(count) })
          : t('cad.status.blocks.all')
      },
      title: () => {
        const snapshot = stateOf(viewportOf)
        const rows = snapshot?.missingBlockRows ?? []
        if (rows.length === 0) return t('cad.status.blocks.title.all')
        const names =
          rows
            .slice(0, 5)
            .map((row) => row.name)
            .join(t('cad.list.separator')) + (rows.length > 5 ? '…' : '')
        return t('cad.status.blocks.title.missing', { count: rows.length, names })
      },
      tone: () => ((stateOf(viewportOf)?.missingBlocks ?? 0) > 0 ? 'warn' : undefined),
      onClick: () => {
        const snapshot = stateOf(viewportOf)
        const count = snapshot?.missingBlocks ?? 0
        if (count === 0) {
          notify(t('cad.status.blocks.click.none'), 'info')
          return
        }
        const opened = globalThis.window?.__draftCadUi?.openBlockManager?.('missing')
        if (opened === false) {
          notify(t('cad.status.blocks.click.unavailable', { count }), 'warn')
        }
      },
    },
    {
      id: 'bio-plugin-cad.osnap',
      commandId: 'cad.status.osnap',
      order: 10,
      text: () => {
        const snapshot = stateOf(viewportOf)
        return snapshot?.snapEnabled === false
          ? t('cad.status.snap.off')
          : t('cad.status.snap.on')
      },
      title: () => t('cad.status.snap.title'),
      tone: () => (stateOf(viewportOf)?.snapEnabled === false ? 'muted' : undefined),
      onClick: () => openSnapPopover(),
    },
    {
      id: 'bio-plugin-cad.ortho',
      commandId: 'cad.status.ortho',
      order: 20,
      text: () =>
        stateOf(viewportOf)?.orthoEnabled === true
          ? t('cad.status.ortho.on')
          : t('cad.status.ortho.off'),
      title: () => t('cad.status.ortho.title'),
      tone: () => (stateOf(viewportOf)?.orthoEnabled === true ? 'ok' : undefined),
      onClick: () => {
        const viewport = viewportOf()
        if (viewport === null) {
          notify(t('cad.status.ortho.not-ready'), 'error')
          return
        }
        viewport.setOrtho?.(stateOf(viewportOf)?.orthoEnabled !== true)
      },
    },
    {
      id: 'bio-plugin-cad.grid',
      commandId: 'cad.status.grid',
      order: 30,
      text: () =>
        stateOf(viewportOf)?.gridEnabled === true
          ? t('cad.status.grid.on')
          : t('cad.status.grid.off'),
      title: () => t('cad.status.grid.title'),
      tone: () => (stateOf(viewportOf)?.gridEnabled === true ? 'ok' : undefined),
      onClick: () => {
        const viewport = viewportOf()
        if (viewport === null) {
          notify(t('cad.status.grid.not-ready'), 'error')
          return
        }
        viewport.setGrid?.(stateOf(viewportOf)?.gridEnabled !== true)
      },
    },
    {
      id: 'bio-plugin-cad.dynamic',
      commandId: 'cad.status.dynamic',
      order: 35,
      text: () =>
        stateOf(viewportOf)?.dynamicInputEnabled === false
          ? t('cad.status.dynamic.off')
          : t('cad.status.dynamic.on'),
      title: () => t('cad.status.dynamic.title'),
      tone: () => (stateOf(viewportOf)?.dynamicInputEnabled === false ? 'muted' : 'ok'),
      onClick: () => {
        const viewport = viewportOf()
        if (viewport === null || typeof viewport.setDynamicInput !== 'function') {
          notify(t('cad.status.dynamic.not-ready'), 'error')
          return
        }
        const enabled = stateOf(viewportOf)?.dynamicInputEnabled !== false
        viewport.setDynamicInput(!enabled)
      },
    },
    {
      // 当前样式常驻可见：不打开管理器也能知道"下一个标注/文字用什么样式"。
      id: 'bio-plugin-cad.dimstyle',
      commandId: 'cad.status.dimstyle',
      order: 50,
      text: () => {
        const snapshot = stateOf(viewportOf)
        if (snapshot?.drawingLoaded !== true) return t('cad.status.dimstyle.unopened')
        return t('cad.status.dimstyle.text', {
          name: snapshot?.dimStyleCurrent ?? 'Standard',
        })
      },
      title: () => {
        const snapshot = stateOf(viewportOf)
        return t('cad.status.dimstyle.title', {
          name: snapshot?.dimStyleCurrent ?? 'Standard',
          count: snapshot?.dimStyleCount ?? 0,
        })
      },
      onClick: () => {
        const opened = globalThis.window?.__draftCadUi?.openDimStyleCurrent?.()
        if (opened === false) notify(t('cad.status.dimstyle.unavailable'), 'warn')
      },
    },
    {
      id: 'bio-plugin-cad.textstyle',
      commandId: 'cad.status.textstyle',
      order: 60,
      text: () => {
        const snapshot = stateOf(viewportOf)
        if (snapshot?.drawingLoaded !== true) return t('cad.status.textstyle.unopened')
        return t('cad.status.textstyle.text', {
          name: snapshot?.textStyleCurrent ?? 'Standard',
        })
      },
      title: () => {
        const snapshot = stateOf(viewportOf)
        return t('cad.status.textstyle.title', {
          name: snapshot?.textStyleCurrent ?? 'Standard',
          count: snapshot?.textStyleCount ?? 0,
        })
      },
      onClick: () => {
        const opened = globalThis.window?.__draftCadUi?.openTextStyleCurrent?.()
        if (opened === false) notify(t('cad.status.textstyle.unavailable'), 'warn')
      },
    },
    {
      id: 'bio-plugin-cad.space',
      commandId: 'cad.status.space',
      order: 40,
      text: () => {
        const snapshot = stateOf(viewportOf)
        if (snapshot?.space === 'layout') {
          return t('cad.status.space.layout', {
            name: snapshot.spaceName ?? t('cad.status.space.layout-fallback'),
          })
        }
        return t('cad.status.space.model')
      },
      title: () => t('cad.status.space.title'),
      onClick: () => {
        const viewport = viewportOf()
        if (viewport === null) {
          notify(t('cad.status.space.not-ready'), 'error')
          return
        }
        viewport.toggleSpace?.()
      },
    },
  ]
}
