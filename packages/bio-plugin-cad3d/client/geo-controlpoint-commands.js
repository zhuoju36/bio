/**
 * 「控制点」命令组（阶段 A）：打开/关闭/切换 + 插入/删除控制点。
 *
 * 命令层只判断“能不能做”（是否加载/忙/模式开/选中目标是否可增删），
 * 真正的规格计算与写文档在 `index.js` 的动作里；失败原文由命令包装器
 * `notify`，不在这里加工。命令 id 与 Rhino 的 PointsOn/PointsOff 对应，
 * 但不加原生 prompt（宿主不允许）。
 */

import { controlPointFocus } from './geo-controlpoints.js'

const svg = (body) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`

const ICONS = {
  'control-points-on': svg(
    '<path d="M4 18l5-9 6 6 5-9" stroke-dasharray="2.5 2.5"/><rect x="2.5" y="16.5" width="3" height="3" fill="currentColor" stroke="none"/><rect x="7.5" y="7.5" width="3" height="3" fill="currentColor" stroke="none"/><rect x="13.5" y="13.5" width="3" height="3" fill="currentColor" stroke="none"/><rect x="18.5" y="4.5" width="3" height="3" fill="currentColor" stroke="none"/>',
  ),
  'control-points-off': svg(
    '<path d="M4 18l5-9 6 6 5-9" stroke-dasharray="2.5 2.5" opacity="0.45"/><path d="M4 4l16 16"/>',
  ),
  'control-points-toggle': svg(
    '<path d="M4 18l5-9 6 6 5-9" stroke-dasharray="2.5 2.5"/><rect x="7.5" y="7.5" width="3" height="3"/><rect x="13.5" y="13.5" width="3" height="3"/>',
  ),
  'control-point-insert': svg(
    '<path d="M3 17c4-1 7-7 9-7s5 6 9 5"/><circle cx="3" cy="17" r="1.6"/><circle cx="12" cy="10" r="1.6"/><circle cx="21" cy="15" r="1.6"/><path d="M12 4v5" stroke-dasharray="2 2"/><rect x="10.6" y="12" width="2.8" height="2.8" fill="currentColor" stroke="none"/>',
  ),
  'control-point-delete': svg(
    '<path d="M3 17c4-1 7-7 9-7s5 6 9 5"/><circle cx="3" cy="17" r="1.6"/><circle cx="12" cy="10" r="1.6"/><circle cx="21" cy="15" r="1.6"/><path d="M9.5 4.5l5 5M14.5 4.5l-5 5"/>',
  ),
  'control-point-move': svg(
    '<path d="M12 3v18M3 12h18" stroke-dasharray="2 2"/><path d="M8 7l4-4 4 4M8 17l4 4 4-4M7 8l-4 4 4 4M17 8l4 4-4 4"/><rect x="9.5" y="9.5" width="5" height="5" fill="currentColor" stroke="none"/>',
  ),
}

/** 命令组的统一前提：忙/未加载。 */
function baseStateReason(state) {
  if (state?.busy === true) return '正在执行几何操作，请稍候。'
  if (state?.loaded !== true) {
    if (typeof state?.lastError === 'string' && state.lastError !== '') return state.lastError
    return '几何文档尚未加载。'
  }
  return ''
}

/**
 * 「插入/删除」的启用原因：模式开 + 有控制点目标 + 目标可增删。
 *
 * 这里只做可读预判（与动作里的校验同一份纯函数）；动作仍会重新校验，
 * 不把“按钮亮着”当成写入合法性依据。
 */
export function controlPointEditReason(state, enabled) {
  const base = baseStateReason(state)
  if (base !== '') return base
  if (enabled !== true) return '先打开控制点（命令「打开控制点」）。'
  const focus = controlPointFocus(
    state.document,
    state.selectedIds,
    state.controlPointSelection ?? null,
  )
  if (focus.ok !== true) return focus.reason
  if (focus.editable !== true) return focus.reason || `${focus.kind} 不支持增删控制点。`
  if (focus.pointIndex === null) {
    return '先选中一个控制点（控制点模式下单击控制点标记），再用「删除控制点」。'
  }
  return ''
}

export function createGeoControlPointCommands({
  getState,
  getControlPoints,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const mode = typeof getControlPoints === 'function' ? getControlPoints : () => ({ enabled: false })

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : result.reason !== undefined && result.reason !== ''
              ? String(result.reason)
              : '控制点操作失败。',
          'error',
        )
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
      group: 'cad3d-controlpoints',
      groupLabel: '控制点',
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
        const base = baseStateReason(state)
        if (base !== '') return base
        if (options.extraEnabled !== undefined && options.extraEnabled(state) === false) {
          return options.extraReason === undefined ? '' : options.extraReason(state)
        }
        return ''
      },
      run: () => run(action),
    }
  }

  /** 插入需要对象级目标（没有选具体控制点时默认第 1 组第 1 段）。 */
  const insertReason = (state) => {
    const base = baseStateReason(state)
    if (base !== '') return base
    if (mode().enabled !== true) return '先打开控制点（命令「打开控制点」）。'
    const focus = controlPointFocus(
      state.document,
      state.selectedIds,
      state.controlPointSelection ?? null,
    )
    if (focus.ok !== true) return focus.reason
    if (focus.editable !== true) return focus.reason || '该对象不支持增删控制点。'
    return ''
  }

  const deleteReason = (state) => controlPointEditReason(state, mode().enabled)
  const moveReason = (state) => {
    const base = baseStateReason(state)
    if (base !== '') return base
    if (mode().enabled !== true) return '先打开控制点（命令「打开控制点」）。'
    if (Array.isArray(state.controlPointSelectionSet) && state.controlPointSelectionSet.length > 0) {
      return ''
    }
    const focus = controlPointFocus(
      state.document,
      state.selectedIds,
      state.controlPointSelection ?? null,
    )
    if (focus.ok === true && focus.pointIndex !== null) return ''
    return '先选中一个或多个控制点，再执行「移动控制点」。'
  }

  return [
    command('cad3d.controlpoints.on', '打开控制点', 10, 'control-points-on', () =>
      actions.pointsOn(),
    ),
    command('cad3d.controlpoints.off', '关闭控制点', 20, 'control-points-off', () =>
      actions.pointsOff(),
    ),
    command('cad3d.controlpoints.toggle', '切换控制点', 30, 'control-points-toggle', () =>
      actions.toggle(),
    ),
    command('cad3d.controlpoints.move', '移动控制点', 35, 'control-point-move', () =>
      actions.move(),
    {
      // P292：多选/单点都可，坐标从命令栏输入（dx,dy,dz / @dx,dy / w x,y,z）。
      extraEnabled: (state) => moveReason(state) === '',
      extraReason: moveReason,
    }),
    command('cad3d.controlpoints.insert', '插入控制点', 40, 'control-point-insert', () =>
      actions.insert(),
    {
      extraEnabled: (state) => insertReason(state) === '',
      extraReason: insertReason,
    }),
    command('cad3d.controlpoints.delete', '删除控制点', 50, 'control-point-delete', () =>
      actions.delete(),
    {
      extraEnabled: (state) => deleteReason(state) === '',
      extraReason: deleteReason,
    }),
  ]
}
