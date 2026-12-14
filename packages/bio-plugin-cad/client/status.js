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

/** 捕捉项：key 与 `snap.js` 的选项同名。 */
export const SNAP_ITEMS = Object.freeze([
  { key: 'endpoint', label: '端点', hint: '线段端点、顶点' },
  { key: 'midpoint', label: '中点', hint: '线段与多段线中点' },
  { key: 'intersection', label: '交点', hint: '两图元的交点' },
  { key: 'center', label: '圆心', hint: '圆/弧的圆心' },
  { key: 'quadrant', label: '象限点', hint: '圆/弧的 0/90/180/270°' },
  { key: 'perpendicular', label: '垂足', hint: '从上一个点作垂线' },
  { key: 'tangent', label: '切点', hint: '从上一个点作切线' },
  { key: 'nearest', label: '最近点', hint: '图元上离光标最近的点（默认关）' },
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
      notify('图纸视口尚未就绪：请先打开一张图纸再设置捕捉', 'error')
      return
    }
    viewport.setSnapOption(key, value)
  }
  const setSnapEnabled = (enabled) => {
    const viewport = viewportOf()
    if (viewport === null || typeof viewport.setSnapEnabled !== 'function') {
      notify('图纸视口尚未就绪：请先打开一张图纸再设置捕捉', 'error')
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
    title.textContent = '对象捕捉（F3）'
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

    row('对象捕捉总开关', 'F3', enabled, (checked) => setSnapEnabled(checked), 'is-master')
    for (const item of SNAP_ITEMS) {
      row(item.label, item.hint, options[item.key] === true, (checked) =>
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
        if (load === null || load === undefined) return '图纸 未打开'
        const format = load.format === 'dwg' ? 'DWG' : 'DXF'
        if (load.truncated === true) {
          return `图纸 ${format} 只读 · ${countText(load.emittedEntities)}/${countText(load.totalEntities)}`
        }
        return `图纸 ${format}${load.readOnly === true ? ' 只读' : ''}`
      },
      title: () => {
        const load = stateOf(viewportOf)?.loadState
        if (load === null || load === undefined) return '还没有打开图纸'
        const lines = [
          `格式：${load.format === 'dwg' ? 'DWG（只读，不写回）' : 'DXF'}`,
          `实体：${countText(load.emittedEntities)} / ${countText(load.totalEntities)}`,
        ]
        if (typeof load.maxEntities === 'number') {
          lines.push(`首屏上限：${countText(load.maxEntities)} 个实体`)
        }
        if (load.truncated === true) {
          lines.push('当前为截断显示：可按图层重开，或在后台补全全量索引。')
        }
        if (Array.isArray(load.layersRequested) && load.layersRequested.length > 0) {
          lines.push(`图层过滤：${load.layersRequested.join('、')}`)
        }
        return lines.join('\n')
      },
      tone: () =>
        stateOf(viewportOf)?.loadState?.truncated === true ? 'warn' : undefined,
      onClick: () => {
        const load = stateOf(viewportOf)?.loadState
        if (load?.truncated === true) {
          notify(
            `已截断显示 ${countText(load.emittedEntities)} / ${countText(load.totalEntities)} 个实体；` +
              '可用「打开」填写图层只加载需要的部分。',
            'warn',
          )
          return
        }
        if (load !== null && load !== undefined) {
          notify(
            `${load.format === 'dwg' ? 'DWG（只读）' : 'DXF'}：` +
              `${countText(load.emittedEntities)} 个实体`,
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
        if (snapshot?.drawingLoaded !== true) return '块 -'
        const count = snapshot.missingBlocks ?? 0
        return count > 0 ? `块 ${countText(count)} 未加载` : '块 全部已加载'
      },
      title: () => {
        const snapshot = stateOf(viewportOf)
        const rows = snapshot?.missingBlockRows ?? []
        if (rows.length === 0) return '当前图纸的块定义都在文档里'
        const names = rows.slice(0, 5).map((row) => row.name).join('、')
        return (
          `${rows.length} 个块未加载（${names}${rows.length > 5 ? '…' : ''}）。` +
          '点击打开块管理器按需加载。'
        )
      },
      tone: () => ((stateOf(viewportOf)?.missingBlocks ?? 0) > 0 ? 'warn' : undefined),
      onClick: () => {
        const snapshot = stateOf(viewportOf)
        const count = snapshot?.missingBlocks ?? 0
        if (count === 0) {
          notify('没有未加载的块：当前图纸的块定义都在文档里', 'info')
          return
        }
        const opened = globalThis.window?.__draftCadUi?.openBlockManager?.('missing')
        if (opened === false) {
          notify(`${count} 个块未加载；块管理器在当前宿主不可用`, 'warn')
        }
      },
    },
    {
      id: 'bio-plugin-cad.osnap',
      commandId: 'cad.status.osnap',
      order: 10,
      text: () => {
        const snapshot = stateOf(viewportOf)
        return snapshot?.snapEnabled === false ? '捕捉 关' : '捕捉 开'
      },
      title: () => '对象捕捉（F3）：点击选择端点/中点/交点/圆心/象限/垂足/切点/最近点',
      tone: () => (stateOf(viewportOf)?.snapEnabled === false ? 'muted' : undefined),
      onClick: () => openSnapPopover(),
    },
    {
      id: 'bio-plugin-cad.ortho',
      commandId: 'cad.status.ortho',
      order: 20,
      text: () => (stateOf(viewportOf)?.orthoEnabled === true ? '正交 开' : '正交 关'),
      title: () => '正交模式（F8）：绘图/移动只走水平或垂直',
      tone: () => (stateOf(viewportOf)?.orthoEnabled === true ? 'ok' : undefined),
      onClick: () => {
        const viewport = viewportOf()
        if (viewport === null) {
          notify('图纸视口尚未就绪：请先打开一张图纸再切换正交', 'error')
          return
        }
        viewport.setOrtho?.(stateOf(viewportOf)?.orthoEnabled !== true)
      },
    },
    {
      id: 'bio-plugin-cad.grid',
      commandId: 'cad.status.grid',
      order: 30,
      text: () => (stateOf(viewportOf)?.gridEnabled === true ? '栅格 开' : '栅格 关'),
      title: () => '栅格显示（F7）',
      tone: () => (stateOf(viewportOf)?.gridEnabled === true ? 'ok' : undefined),
      onClick: () => {
        const viewport = viewportOf()
        if (viewport === null) {
          notify('图纸视口尚未就绪：请先打开一张图纸再切换栅格', 'error')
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
        stateOf(viewportOf)?.dynamicInputEnabled === false ? '动态输入 关' : '动态输入 开',
      title: () => '动态输入：光标旁显示相对参考点的长度/角度与正在输入的数值',
      tone: () => (stateOf(viewportOf)?.dynamicInputEnabled === false ? 'muted' : 'ok'),
      onClick: () => {
        const viewport = viewportOf()
        if (viewport === null || typeof viewport.setDynamicInput !== 'function') {
          notify('图纸视口尚未就绪：请先打开一张图纸再切换动态输入', 'error')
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
        if (snapshot?.drawingLoaded !== true) return '标注样式 -'
        return `标注 ${snapshot?.dimStyleCurrent ?? 'Standard'}`
      },
      title: () => {
        const snapshot = stateOf(viewportOf)
        return (
          `当前标注样式：${snapshot?.dimStyleCurrent ?? 'Standard'}（共 ${snapshot?.dimStyleCount ?? 0} 个）\n` +
          '点击下拉切换（选中即生效）；「标注样式管理器」可新建/编辑参数。'
        )
      },
      onClick: () => {
        const opened = globalThis.window?.__draftCadUi?.openDimStyleCurrent?.()
        if (opened === false) notify('标注样式下拉在当前宿主不可用', 'warn')
      },
    },
    {
      id: 'bio-plugin-cad.textstyle',
      commandId: 'cad.status.textstyle',
      order: 60,
      text: () => {
        const snapshot = stateOf(viewportOf)
        if (snapshot?.drawingLoaded !== true) return '文字样式 -'
        return `文字 ${snapshot?.textStyleCurrent ?? 'Standard'}`
      },
      title: () => {
        const snapshot = stateOf(viewportOf)
        return (
          `当前文字样式：${snapshot?.textStyleCurrent ?? 'Standard'}（共 ${snapshot?.textStyleCount ?? 0} 个）\n` +
          '点击下拉切换（选中即生效）；「文字样式管理器」可改字体/高度/宽高比。'
        )
      },
      onClick: () => {
        const opened = globalThis.window?.__draftCadUi?.openTextStyleCurrent?.()
        if (opened === false) notify('文字样式下拉在当前宿主不可用', 'warn')
      },
    },
    {
      id: 'bio-plugin-cad.space',
      commandId: 'cad.status.space',
      order: 40,
      text: () => {
        const snapshot = stateOf(viewportOf)
        if (snapshot?.space === 'layout') {
          return `布局：${snapshot.spaceName ?? '布局'}`
        }
        return '模型空间'
      },
      title: () => '点击在模型空间 / 布局空间之间切换（布局只在当前会话，不写 DXF）',
      onClick: () => {
        const viewport = viewportOf()
        if (viewport === null) {
          notify('图纸视口尚未就绪：请先打开一张图纸再切换空间', 'error')
          return
        }
        viewport.toggleSpace?.()
      },
    },
  ]
}
