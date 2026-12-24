/**
 * 编辑命令表（M7）：选择集合 + 批量变换 + 捕捉开关 + 视图。
 *
 * 与 `geo-commands.js`（建模/创建）、`geo-layer-commands`（图层）分开：
 * 这一组只关心“选什么、怎么变换、怎么取景”，不创建对象、不改图层归属。
 * 命令表仍是**纯描述符**（不碰 DOM/请求）：启用规则与禁用原因在这里单测，
 * 真正的动作（对话框、Gumball、HTTP）由 `index.js` 注入。
 *
 * | 命令 id | 作用 | 启用条件 |
 * |---|---|---|
 * | `cad3d.edit.select-all` | 全选（可见未锁定） | 文档里至少 1 个可选对象 |
 * | `cad3d.edit.select-invert` | 反选 | 同上 |
 * | `cad3d.edit.select-none` | 清空选择 | 有选择 |
 * | `cad3d.edit.move` | 移动…（dx/dy/dz） | 几何文档已加载（选择走 selection 元数据） |
 * | `cad3d.edit.rotate` | 旋转…（绕 Z/选中中心） | 同上 |
 * | `cad3d.edit.scale` | 缩放…（选中中心） | 同上 |
 * | `cad3d.edit.copy` | 复制…（偏移 dx/dy/dz） | 同上 |
 * | `cad3d.snap.toggle` | 捕捉开关 | 几何文档已加载（没有对象就没有几何候选） |
 * | `cad3d.snap.settings` | 捕捉设置…（类型开关 + 半径） | 同上 |
 * | `cad3d.snap.oneshot` | 单次捕捉（下一次拾取后自动关闭） | 同上 |
 * | `cad3d.snap.grid` | 切换网格间距 1 m ↔ 0.1 m | 同上 |
 * | `cad3d.view.zoom-extents` | 缩放全图 | 视口已挂载 |
 * | `cad3d.view.top/front/right` | 顶/前/右标准视图 | 视口已挂载 |
 * | `cad3d.view.screenshot` | 保存当前三维视图 PNG | 视口已挂载 |
 *
 * C1 起变换命令（移动/旋转/缩放/复制）把“选中 ≥1 个可编辑、且不是标注”写进
 * `selection` 元数据：无预设时先在命令行里选对象（`awaitSelection`），预选满足
 * 则和旧行为完全一样直接开对话框。`enabled()` 只看 loaded/busy，不再看选择。
 *
 * “变换后选择规则”：move/rotate/scale 保留选择（对象 id 不变，可以连续操作），
 * copy 选中副本（与原对象区分开）；两边都在成功提示里说明。
 */

import { selectedObjectIds, selectedObjects, isEditableObject } from './geo-commands.js'
import { isAnnotationKind } from './geo-annotation.js'
import { selectableObjectIds } from './geo-select.js'

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  'select-all':
    svg('<path d="M4 7V4h3M17 4h3v3M20 17v3h-3M7 20H4v-3"/><rect x="8" y="8" width="8" height="8"/>'),
  'select-invert':
    svg('<rect x="3" y="3" width="11" height="11"/><rect x="10" y="10" width="11" height="11" fill="currentColor" fill-opacity="0.25"/>'),
  'select-none':
    svg('<rect x="4" y="4" width="16" height="16" stroke-dasharray="3 3"/><path d="M8 8l8 8M16 8l-8 8"/>'),
  move: svg('<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>'),
  rotate:
    svg('<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>'),
  scale:
    svg('<path d="M4 20L20 4"/><path d="M4 14v6h6"/><path d="M20 10V4h-6"/>'),
  copy:
    svg('<rect x="4" y="4" width="11" height="11"/><path d="M9 20h11V9"/><path d="M13 15h4M15 13v4"/>'),
  snapshot:
    svg('<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><circle cx="12" cy="12" r="4"/>'),
  // 捕捉设置：方框 + 十字准星表示“吸附点”；单次捕捉：方框 + 数字 1。
  'snap-settings':
    svg('<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M12 2v6M12 16v6M2 12h6M16 12h6"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>'),
  'snap-oneshot':
    svg('<rect x="4" y="4" width="13" height="13" rx="2"/><path d="M14 14l6 6M17 11h4v4"/><path d="M8 9h2l-1 6"/>'),
  'view-top': svg('<path d="M4 8l8-4 8 4-8 4-8-4z"/><path d="M4 8v8l8 4 8-4V8"/><path d="M12 12v8"/>'),
  'view-front': svg('<path d="M4 6h16v12H4z"/><path d="M4 6l4-2h12l-4 2M20 6v12l-4 2M4 18l4 2"/>'),
  'view-right': svg('<path d="M8 5l8-2 4 3-8 2-4-3z"/><path d="M8 5v14l8 2V7M20 6v14l-8 2"/>'),
  'view-screenshot':
    svg('<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.2"/>'),
}

/** 编辑命令的统一状态门槛：忙/未加载。 */
export function editStateReason(state) {
  if (state?.busy === true) return '正在执行几何操作，请稍候。'
  if (state?.loaded !== true) {
    if (typeof state?.lastError === 'string' && state.lastError !== '') return state.lastError
    return '几何文档尚未加载。'
  }
  return ''
}

/**
 * 变换命令（移动/旋转/缩放/复制）为什么不可用；可用时返回 null。
 *
 * 复用 `geo-commands.js` 的 `selectedObjects/isEditableObject`：选择过滤规则
 * 只有一份（隐藏/锁定对象从不出现在选择里，这里再兜底一次“中途被锁定”）。
 */
export function transformSelectionReason(state) {
  const base = editStateReason(state)
  if (base !== '') return base
  const ids = selectedObjectIds(state)
  if (ids.length === 0) return '先选择要变换的几何对象。'
  const objects = selectedObjects(state)
  if (objects.length !== ids.length) return '选中的对象已不存在，请重新选择。'
  for (const object of objects) {
    if (!isEditableObject(state, object)) {
      return `选中的 ${object.id} 在锁定图层上，不能变换。`
    }
    // 注释没有自己的可变换几何：移引用点后自动跟随，直接移动标注会让人
    // 误以为“标注被搬走了、测量值还指向原点”。
    if (isAnnotationKind(object.kind)) {
      return `选中的 ${object.id} 是标注对象，不能直接变换；请移动被引用的点（注释自动跟随）。`
    }
  }
  return null
}

/**
 * 变换命令的选择元数据（C1）：≥1 个可编辑几何对象，标注对象不算。
 *
 * `enabled()` 不再看选择；元数据负责“在命令行里点什么”以及“点到标注时留在
 * 选择阶段并要求重选”。`transformSelectionReason` 仍是提交前的最后一道闸门
 * （对话框打开后对象被锁/被删时兜底），两处规则对标注/锁定/隐藏口径一致。
 *
 * @param {string} action 动作名（移动/旋转/缩放/复制/镜像/阵列）
 */
export function transformSelectionSpec(action) {
  return {
    label: '几何对象',
    min: 1,
    action,
    check: (state, object) =>
      isAnnotationKind(object?.kind)
        ? `选中的 ${object?.id} 是标注对象，不能${action}；请重新选择几何对象。`
        : null,
  }
}

/** 全选/反选的启用条件：文档里至少有一个可选对象。 */
export function selectableReason(state) {
  const base = editStateReason(state)
  if (base !== '') return base
  return selectableObjectIds(state?.document).length === 0 ? '文档里没有可选对象。' : null
}

/** 清空选择的启用条件：当前确实有选择。 */
export function clearSelectionReason(state) {
  const base = editStateReason(state)
  if (base !== '') return base
  return selectedObjectIds(state).length === 0 ? '当前没有选择。' : null
}

/**
 * 构造编辑命令表。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {() => object|null} [options.getView] 当前视口（`fit`/`setView`）
 * @param {() => object} [options.getSnap] 捕捉状态（`get`/`toggle`/`cycleGridSize`）
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{
 *   selectAll: () => object,
 *   selectInvert: () => object,
 *   selectNone: () => object,
 *   move: () => Promise<object>|object,
 *   rotate: () => Promise<object>|object,
 *   scale: () => Promise<object>|object,
 *   copy: () => Promise<object>|object,
 *   toggleSnap: () => object,
 *   snapSettings: () => object,
 *   snapOneShot: () => object,
 *   cycleGridSize: () => object,
 *   zoomExtents: () => object,
 *   viewTop: () => object,
 *   viewFront: () => object,
 *   viewRight: () => object,
 *   screenshot: () => Promise<object>|object,
 * }} options.actions
 */
export function createGeoEditCommands({
  getState,
  getView,
  getSnap,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const view = typeof getView === 'function' ? getView : () => null
  const snap = typeof getSnap === 'function' ? getSnap : () => null

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '编辑操作失败。',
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
      group: options.group ?? 'cad3d-edit',
      groupLabel: options.groupLabel ?? '编辑',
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
        const reason = editStateReason(state)
        if (reason !== '') return reason
        if (options.extraEnabled !== undefined && options.extraEnabled(state) === false) {
          return options.extraReason === undefined ? '' : options.extraReason(state)
        }
        return ''
      },
      run: () => run(action),
      ...(options.hint === undefined ? {} : { hint: options.hint }),
      // C1：选择元数据只描述“需要什么对象”，不进 enabled；
      // 无选择时命令仍可执行，由 index 包装进入 awaitSelection。
      ...(options.selection === undefined ? {} : { selection: options.selection }),
    }
  }

  /** 视图命令：门槛是“视口已挂载”，与几何文档是否加载无关（空文档也能取景）。 */
  function viewCommand(id, title, order, icon, action, hint) {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-view',
      groupLabel: '视图',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => {
        const current = view()
        return current !== null && typeof current?.fit === 'function'
      },
      disabledReason: () => (view() === null ? '三维视口尚未就绪。' : ''),
      run: () => run(action),
      ...(hint === undefined ? {} : { hint }),
    }
  }

  const selectionCommand = (id, title, order, icon, action, extraEnabled, extraReason, hint) =>
    command(id, title, order, icon, action, {
      extraEnabled,
      extraReason: () => extraReason(getState()) ?? '',
      hint,
    })

  return [
    selectionCommand(
      'cad3d.edit.select-all',
      '全选',
      500,
      'select-all',
      () => actions.selectAll(),
      (state) => selectableReason(state) === null,
      (state) => selectableReason(state),
      '选中全部可见、未锁定、且通过选择过滤器的几何对象（隐藏/锁定对象不参与）',
    ),
    selectionCommand(
      'cad3d.edit.select-invert',
      '反选',
      510,
      'select-invert',
      () => actions.selectInvert(),
      (state) => selectableReason(state) === null,
      (state) => selectableReason(state),
      '在可见、未锁定、且通过选择过滤器的对象里反转当前选择',
    ),
    selectionCommand(
      'cad3d.edit.select-none',
      '清空选择',
      520,
      'select-none',
      () => actions.selectNone(),
      (state) => clearSelectionReason(state) === null,
      (state) => clearSelectionReason(state),
      '清空当前选择（Esc 同效）',
    ),
    // C1：变换不再因“没选对象”禁用；预选满足直接开对话框，否则先进入选择阶段。
    command('cad3d.edit.move', '移动…', 530, 'move', () => actions.move(), {
      selection: transformSelectionSpec('移动'),
      hint:
        '选取要移动的对象：预选直接执行，否则先进入选择；' +
        '输入基点→目标点的偏移 dx/dy/dz（m），一次批量更新 = 一条 undo',
    }),
    command('cad3d.edit.rotate', '旋转…', 540, 'rotate', () => actions.rotate(), {
      selection: transformSelectionSpec('旋转'),
      hint:
        '选取要旋转的对象：预选直接执行，否则先进入选择；' +
        '绕世界 Z 轴、选择范围中心旋转（角度°），一条 undo',
    }),
    command('cad3d.edit.scale', '缩放…', 550, 'scale', () => actions.scale(), {
      selection: transformSelectionSpec('缩放'),
      hint:
        '选取要缩放的对象：预选直接执行，否则先进入选择；' +
        '以选择范围中心等比缩放（系数 > 0），一条 undo',
    }),
    command('cad3d.edit.copy', '复制…', 560, 'copy', () => actions.copy(), {
      selection: transformSelectionSpec('复制'),
      hint:
        '选取要复制的对象：预选直接执行，否则先进入选择；' +
        '复制并偏移 dx/dy/dz（m），一次批量创建 = 一条 undo；副本被选中',
    }),
    // 捕捉：状态唯一事实来源在 `geo-snap.js` 的 createSnapSettings；命令只切换。
    command('cad3d.snap.toggle', '捕捉开关', 570, 'snapshot', () => actions.toggleSnap(), {
      hint: '端点/交点/点/顶点/节点/象限/中心/中点/垂足/切点/最近点 + 网格吸附；状态栏显示「捕捉：开/关」',
    }),
    command(
      'cad3d.snap.settings',
      '捕捉设置…',
      572,
      'snap-settings',
      () => actions.snapSettings(),
      {
        hint: '逐类型开关 + 捕捉半径（5–30 px）；保存后立即生效',
      },
    ),
    command(
      'cad3d.snap.oneshot',
      '单次捕捉',
      574,
      'snap-oneshot',
      () => actions.snapOneShot(),
      {
        hint: '下一次拾取只捕捉一次，命中与否都自动关闭；状态栏显示「捕捉：开（单次）」',
      },
    ),
    command('cad3d.snap.grid', '网格间距', 575, 'snapshot', () => actions.cycleGridSize(), {
      hint: '网格捕捉间距在 1 m 与 0.1 m 之间切换（状态栏提示当前值）',
    }),
    viewCommand(
      'cad3d.view.zoom-extents',
      '缩放全图',
      600,
      'snapshot',
      () => actions.zoomExtents(),
      '按可见对象包围盒取景（等价于视口的“适应窗口”）',
    ),
    viewCommand('cad3d.view.top', '顶视图', 610, 'view-top', () => actions.viewTop(), '从 +Z 俯视'),
    viewCommand(
      'cad3d.view.front',
      '前视图',
      620,
      'view-front',
      () => actions.viewFront(),
      '从 −Y 看 XZ 平面',
    ),
    viewCommand(
      'cad3d.view.right',
      '右视图',
      630,
      'view-right',
      () => actions.viewRight(),
      '从 +X 看 YZ 平面',
    ),
    viewCommand(
      'cad3d.view.screenshot',
      '截图',
      640,
      'view-screenshot',
      () => actions.screenshot(),
      '保存当前三维视图为 PNG（含当前视角、坐标轴与视口叠加层；不含侧栏与功能区）',
    ),
  ]
}
