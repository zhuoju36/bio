/**
 * 文档级 NURBS 曲面命令（P293）**描述符层**：可用性、命令表、参数校验。
 *
 * 与 `geo-control-net-commands.js`（S5 原生临时控制网）的分工：
 *  - 那个会话**不写文档**，结果只在 sidecar 与覆盖层；本组命令写 `nurbs-surface`
 *    文档对象（一条 undo，可保存/重开/撤销）；
 *  - 显示/重建仍走 native sidecar（wasm 曲面内核没有 B 样条构造入口），所以
 *    "控制点编辑"在 native 不可用时禁用并显示原因；**创建**写的是文档数据，
 *    native 缺失时仍然可用，只是面板会显示"暂不显示"的原因（不伪造网格）。
 *
 * 两条命令（功能区「曲面 → NURBS」组）：
 *
 * | 命令 id | 作用 | 可用条件 |
 * |---|---|---|
 * | `cad3d.surface.nurbs` | NURBS 曲面（默认 3×3 控制网，一条 undo） | 文档已加载 |
 * | `cad3d.surface.control-pole-edit` | 选中 1 张 NURBS 曲面 → 控制点编辑（拖极点写文档） | native 可用 |
 */

import {
  NURBS_SURFACE_COMMAND_IDS,
  nurbsSurfaceEditReason,
} from './geo-nurbs-surface.js'

/** 图标（24×24 stroke）。 */
function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  create: svg(
    '<path d="M4 16c3-6 6 6 9 0s4-4 7-8" opacity="0.5"/>' +
      '<path d="M4 20c4-9 8 3 12-4s3-5 4-8"/><circle cx="4" cy="20" r="1.4"/>' +
      '<circle cx="8" cy="14" r="1.4"/><circle cx="12" cy="16" r="1.4"/>' +
      '<circle cx="16" cy="9" r="1.4"/><circle cx="20" cy="8" r="1.4"/>',
  ),
  edit: svg(
    '<path d="M4 6h16M4 12h16M4 18h16" opacity="0.45"/>' +
      '<circle cx="7" cy="6" r="1.6"/><circle cx="12" cy="12" r="1.6"/>' +
      '<circle cx="17" cy="18" r="1.6"/><path d="M7 6l10 12" opacity="0.6"/>',
  ),
}

/** 与其它命令表一致的失败播报：动作返回 `{ok:false,message}` 时原文透出。 */
function runAction(action, report, refresh) {
  return (async () => {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const message =
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : 'NURBS 曲面操作失败。'
        report(message, 'error')
        return
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  })()
}

/**
 * 构造 NURBS 曲面命令表。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何文档会话快照
 * @param {() => object|null} options.getControlState 原生控制网会话快照（能力）
 * @param {() => string|null} options.getEditTarget 当前控制点编辑对象 id（null = 未编辑）
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {{create:Function,edit:Function}} options.actions
 */
export function createGeoNurbsSurfaceCommands({
  getGeoState,
  getControlState,
  getEditTarget,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  const createReason = () => {
    const geo = getGeoState()
    if (geo?.loaded !== true) return '几何文档尚未加载。'
    if (geo?.busy === true) return '正在执行几何操作，请稍候。'
    return null
  }

  /** 控制点编辑原因：文档选择 + native 能力；正在编辑同一对象时可退出。 */
  const editReason = () => {
    const editing = getEditTarget() ?? null
    if (editing !== null) {
      // 已在编辑：允许再点一次退出，不受 native 状态变化影响。
      return null
    }
    const control = getControlState()
    return nurbsSurfaceEditReason(getGeoState(), control?.status ?? null)
  }

  const command = (id, title, order, icon, reason, action, hint, extra = {}) => ({
    id,
    title,
    tab: 'surface',
    group: 'cad3d-surface-nurbs',
    groupLabel: 'NURBS',
    order,
    size: 'small',
    icon: ICONS[icon],
    enabled: () => reason() === null,
    disabledReason: () => reason() ?? '',
    run: () => {
      const disabled = reason()
      if (disabled !== null) {
        report(disabled, 'error')
        return
      }
      return runAction(action, report, refresh)
    },
    ...(hint === undefined ? {} : { hint }),
    ...extra,
  })

  return [
    command(
      NURBS_SURFACE_COMMAND_IDS.create,
      'NURBS 曲面',
      470,
      'create',
      createReason,
      () => actions.create(),
      '新建文档级 NURBS 曲面：默认 3×3 控制网（4 m × 2 m、双 2 度），一条 undo；' +
        '随后用「控制点编辑」拖极点（原生 sidecar 重建面）',
    ),
    command(
      NURBS_SURFACE_COMMAND_IDS.edit,
      '控制点编辑',
      471,
      'edit',
      editReason,
      () => actions.edit(),
      '选中 1 张 NURBS 曲面后进入控制点编辑：显示极点网、点选/Shift 加选/框选极点，' +
        '拖极点写文档（一条 undo）并由 native sidecar 重建面；再点一次退出',
    ),
  ]
}
