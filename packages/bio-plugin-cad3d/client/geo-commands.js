/**
 * 几何命令表 + 点选（pick）控制器。
 *
 * 命令表是**纯描述符**：`enabled` / `disabledReason` 只看会话快照，验收脚本
 * 可以直接调用；真正的动作由 `index.js` 注入（对话框、拾取、HTTP）。
 *
 * 拾取模式（直线 / 多段线 / 矩形面）也在这里，因为它和命令的"可用性"共用
 * 同一套点数量规则：命令说"至少需要 3 个点"，控制器就只接受点对象，
 * 并在点数不足时给出同一句话。视口只负责把点中的对象交给
 * {@link createGeoPickController}，不判断命令语义。
 *
 * 拾取规则：
 *  - 只接受 `kind === 'point'` 的命中，否则提示「请点选点对象」；
 *  - 多段线连续点选，Enter / 双击结束（≥2 点），Esc 取消；
 *  - 直线/矩形面达到点数立刻提交，服务端错误原文显示；
 *  - 双击结束多段线时，第二次点击会落在同一个点上——同一个末点重复出现时
 *    静默忽略，避免"双击结束"先弹一条重复点错误。
 */

import { GEO_KIND_LABELS } from './geo-model.js'

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  point: svg('<circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>'),
  line: svg('<path d="M5 19L19 5"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/>'),
  polyline: svg('<path d="M4 18l5-9 5 5 6-8"/><circle cx="4" cy="18" r="1.6"/><circle cx="9" cy="9" r="1.6"/><circle cx="14" cy="14" r="1.6"/><circle cx="20" cy="6" r="1.6"/>'),
  surface: svg('<path d="M4 16l4-9 12 3-4 9-12-3z"/><path d="M8 7l12 3M4 16l12 3"/>'),
  delete: svg('<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/><path d="M10 11v6M14 11v6"/>'),
  undo: svg('<path d="M9 7L4 12l5 5"/><path d="M4 12h9a6 6 0 0 1 0 12h-2"/>'),
  redo: svg('<path d="M15 7l5 5-5 5"/><path d="M20 12h-9a6 6 0 0 0 0 12h2"/>'),
  save: svg('<path d="M5 3h11l3 3v15H5V3z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>'),
  open: svg('<path d="M3 7h7l2 2h9v11H3V7z"/><path d="M3 12h18"/>'),
  new: svg('<path d="M6 3h8l4 4v14H6V3z"/><path d="M14 3v4h4M12 11v6M9 14h6"/>'),
}

const POINT_COUNT_NEEDED = Object.freeze({
  line: 2,
  polyline: 2,
  surface: 3,
})

function pointObjects(state) {
  const objects = state?.document?.objects
  if (!Array.isArray(objects)) return []
  return objects.filter((object) => object?.kind === 'point')
}

/** 当前文档里的点数量（命令可用性与拾取提示共用）。 */
export function geoPointCount(state) {
  return pointObjects(state).length
}

function baseStateReason(state) {
  if (state?.busy === true) return '正在执行几何操作，请稍候。'
  if (state?.loaded !== true) {
    if (typeof state?.lastError === 'string' && state.lastError !== '') return state.lastError
    return '几何文档尚未加载。'
  }
  return ''
}

/**
 * 构造几何命令表（建模页「几何」组）。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{
 *   pointDialog: () => Promise<object>,
 *   startLine: () => object,
 *   startPolyline: () => object,
 *   startSurface: () => object,
 *   deleteSelected: () => Promise<object>,
 *   undo: () => Promise<object>,
 *   redo: () => Promise<object>,
 *   save: () => Promise<object>,
 *   open: () => Promise<object>,
 *   newDocument: () => Promise<object>,
 * }} options.actions
 */
export function createGeoCommands({ getState, notify, refreshRibbon, actions }) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const message =
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '几何操作失败。'
        report(message, 'error')
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  function command(id, title, order, icon, action, options = {}) {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-geo',
      groupLabel: '几何',
      order,
      size: options.size ?? 'small',
      icon: ICONS[icon],
      enabled: () => {
        const state = getState()
        if (state?.busy === true || state?.loaded !== true) return false
        return options.extraEnabled === undefined ? true : options.extraEnabled(state)
      },
      disabledReason: () => {
        const state = getState()
        const reason = baseStateReason(state)
        if (reason !== '') return reason
        if (options.extraEnabled !== undefined && options.extraEnabled(state) === false) {
          return options.extraReason === undefined ? '' : options.extraReason(state)
        }
        return ''
      },
      run: () => run(action),
    }
  }

  return [
    command('cad3d.geo.point', '点…', 10, 'point', () => actions.pointDialog(), {
      size: 'large',
      hint: '输入 X/Y/Z（米）创建点对象',
    }),
    command('cad3d.geo.line', '直线', 20, 'line', () => actions.startLine(), {
      extraEnabled: (state) => geoPointCount(state) >= 2,
      extraReason: () => '至少需要 2 个点对象才能创建直线。',
      hint: '依次点选两个已有点创建直线',
    }),
    command('cad3d.geo.polyline', '多段线', 30, 'polyline', () => actions.startPolyline(), {
      extraEnabled: (state) => geoPointCount(state) >= 2,
      extraReason: () => '至少需要 2 个点对象才能创建多段线。',
      hint: '连续点选已有点，Enter / 双击结束',
    }),
    command('cad3d.geo.surface', '矩形面', 40, 'surface', () => actions.startSurface(), {
      extraEnabled: (state) => geoPointCount(state) >= 3,
      extraReason: () => '至少需要 3 个点对象才能创建矩形面。',
      hint: '依次点选 origin / u 方向点 / v 方向点',
    }),
    command('cad3d.geo.delete', '删除', 50, 'delete', () => actions.deleteSelected(), {
      extraEnabled: (state) => typeof state?.selectedId === 'string' && state.selectedId !== '',
      extraReason: () => '先选择一个几何对象。',
      hint: '删除当前选择；被引用时先删引用者',
    }),
    command('cad3d.geo.undo', '撤销', 60, 'undo', () => actions.undo(), {
      extraEnabled: (state) => state?.history?.canUndo === true,
      extraReason: () => '没有可撤销的几何操作。',
    }),
    command('cad3d.geo.redo', '重做', 70, 'redo', () => actions.redo(), {
      extraEnabled: (state) => state?.history?.canRedo === true,
      extraReason: () => '没有可重做的几何操作。',
    }),
    command('cad3d.geo.save', '保存', 80, 'save', () => actions.save(), {
      hint: '把几何文档保存到服务端数据目录',
    }),
    command('cad3d.geo.open', '打开', 90, 'open', () => actions.open(), {
      hint: '读取上次保存的几何文档',
    }),
    command('cad3d.geo.new', '新建', 100, 'new', () => actions.newDocument(), {
      hint: '新建空几何文档（清空撤销历史）',
    }),
  ]
}

function isEditableTarget(target) {
  if (target === null || target === undefined || typeof target.closest !== 'function') return false
  return target.closest('input, textarea, select, [contenteditable="true"], .bio-dialog') !== null
}

/**
 * 点选控制器。
 *
 * @param {object} options
 * @param {object} options.session `createGeoSession` 返回值
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {() => object|null} [options.getViewport] 当前视口（有 `setPicking` 时切换十字光标）
 */
export function createGeoPickController({ session, notify, refreshRibbon, getViewport } = {}) {
  const say = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const viewport = typeof getViewport === 'function' ? getViewport : () => null
  // 命令提示写视口窄条（不堆 toast）；错误与结果仍走 notify。
  const hint = (text) => {
    try {
      viewport()?.setHint?.(text)
    } catch {
      // 视口未挂载时静默；拾取逻辑本身不依赖提示。
    }
  }

  let mode = null
  let picked = []
  let committing = false
  let listening = false
  let disposed = false

  function setPicking(on) {
    try {
      viewport()?.setPicking?.(on)
    } catch {
      // 视口还没挂载（命令来自脚本）时不阻塞拾取逻辑。
    }
  }

  function stopListening() {
    if (!listening) return
    listening = false
    globalThis.removeEventListener?.('keydown', onKeyDown)
  }

  function finish() {
    const wasActive = mode !== null
    mode = null
    picked = []
    committing = false
    stopListening()
    setPicking(false)
    hint('')
    return wasActive
  }

  function cancel() {
    if (!finish()) return { ok: true, cancelled: true }
    say('已取消几何创建。', 'info')
    refresh()
    return { ok: true, cancelled: true }
  }

  function begin(nextMode) {
    if (disposed) return { ok: false, message: '几何拾取器已释放。' }
    const state = session.getState()
    if (state.busy === true) return { ok: false, message: '正在执行其它几何操作，请稍候。' }
    if (state.loaded !== true) return { ok: false, message: '几何文档尚未加载。' }
    const needed = POINT_COUNT_NEEDED[nextMode]
    const available = geoPointCount(state)
    if (available < needed) {
      const label = nextMode === 'surface' ? '矩形面' : nextMode === 'line' ? '直线' : '多段线'
      return {
        ok: false,
        message: `创建${label}至少需要 ${needed} 个点对象，当前只有 ${available} 个。`,
      }
    }
    finish()
    mode = nextMode
    picked = []
    committing = false
    setPicking(true)
    if (!listening) {
      listening = true
      globalThis.addEventListener?.('keydown', onKeyDown)
    }
    if (nextMode === 'line') {
      hint('直线：点选起点，再点终点（Esc 取消）')
    } else if (nextMode === 'polyline') {
      hint('多段线：连续点选已有点，Enter / 双击结束（Esc 取消）')
    } else {
      hint('矩形面：依次点选 origin、u 方向点、v 方向点（Esc 取消）')
    }
    refresh()
    return { ok: true, mode }
  }

  function startLine() {
    return begin('line')
  }

  function startPolyline() {
    return begin('polyline')
  }

  function startSurface() {
    return begin('surface')
  }

  async function commit(payload, label) {
    committing = true
    let result
    try {
      result = await session.create(payload)
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) }
    } finally {
      committing = false
    }
    if (!result.ok) {
      say(result.message, 'error')
      finish()
      refresh()
      return result
    }
    hint('')
    const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
    say(`已创建${label}${created}。`, 'info')
    finish()
    refresh()
    return result
  }

  function progressText() {
    if (mode === 'line') {
      return picked.length === 1
        ? `已选起点 ${picked[0]}，请点选终点（Esc 取消）。`
        : '请点选直线端点。'
    }
    if (mode === 'surface') {
      if (picked.length === 1) return `已选 origin ${picked[0]}，请点选 u 方向点。`
      if (picked.length === 2) return `已选 origin ${picked[0]}、u ${picked[1]}，请点选 v 方向点（还差 1 个）。`
      return '请点选矩形面的三个点。'
    }
    return `已选 ${picked.length} 个点；Enter 或双击结束，Esc 取消。`
  }

  /**
   * 视口点击回调。
   *
   * 不在拾取模式时它等价于"点击选择"（空白清空）；在拾取模式时只接受点，
   * 达到点数立即提交。
   *
   * @param {{id:string, kind:string}|null} hit
   */
  function handlePick(hit) {
    if (mode === null) {
      session.select(hit !== null && typeof hit?.id === 'string' ? hit.id : null)
      return { ok: true, selected: session.getSelectedId() }
    }
    if (committing) return { ok: false, busy: true }
    if (hit === null || hit === undefined || hit.kind !== 'point') {
      say('请点选点对象。', 'error')
      return { ok: false, message: '请点选点对象。' }
    }
    const id = hit.id
    if (picked.includes(id)) {
      // 双击结束多段线时，第二次点击必然落在同一个末点：静默忽略，
      // 让随后的 dblclick 正常结束，而不是先弹一条"重复点"错误。
      if (mode === 'polyline' && picked[picked.length - 1] === id) return { ok: true, duplicate: true }
      say(`点 ${id} 已被选中，请换一个点。`, 'error')
      return { ok: false, message: '重复点。' }
    }
    picked.push(id)

    if (mode === 'line' && picked.length === 2) {
      return commit({ kind: 'line', start: picked[0], end: picked[1] }, '直线')
    }
    if (mode === 'surface' && picked.length === 3) {
      return commit(
        { kind: 'planar-surface', origin: picked[0], u: picked[1], v: picked[2] },
        '矩形面',
      )
    }
    hint(progressText())
    return { ok: true, picked: [...picked] }
  }

  /** 双击：只有多段线把双击当"结束"。 */
  function handleDoubleClick() {
    if (mode !== 'polyline' || committing) return { ok: false }
    return endPolyline()
  }

  function endPolyline() {
    if (mode !== 'polyline') return { ok: false, message: '当前不在多段线拾取模式。' }
    if (picked.length < 2) {
      say('多段线至少需要 2 个点。', 'warn')
      return { ok: false, message: '多段线至少需要 2 个点。' }
    }
    return commit({ kind: 'polyline', points: [...picked], closed: false }, '多段线')
  }

  function onKeyDown(event) {
    if (mode === null) return
    if (event?.defaultPrevented === true) return
    if (isEditableTarget(event?.target)) return
    if (event.key === 'Escape') {
      event.preventDefault?.()
      event.stopPropagation?.()
      cancel()
      return
    }
    if (event.key === 'Enter' && mode === 'polyline') {
      event.preventDefault?.()
      event.stopPropagation?.()
      void endPolyline()
    }
  }

  function isActive() {
    return mode !== null
  }

  function dispose() {
    disposed = true
    hint('')
    finish()
  }

  return {
    startLine,
    startPolyline,
    startSurface,
    handlePick,
    handleDoubleClick,
    endPolyline,
    cancel,
    isActive,
    getMode: () => mode,
    getPicked: () => [...picked],
    dispose,
  }
}
