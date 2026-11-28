/**
 * 几何命令表 + 点选（pick）控制器。
 *
 * 命令表是**纯描述符**：`enabled` / `disabledReason` 只看会话快照，验收脚本
 * 可以直接调用；真正的动作由 `index.js` 注入（对话框、拾取、HTTP）。
 *
 * 拾取模式（直线 / 多段线 / 矩形面 / 圆 / 弧 / 椭圆 / 样条）也在这里，因为它和
 * 命令的"可用性"共用同一套点数量规则：命令说"至少需要 3 个点"，控制器就只接受
 * 点对象，并在点数不足时给出同一句话。视口只负责把点中的对象交给
 * {@link createGeoPickController}，不判断命令语义。
 *
 * 拾取规则：
 *  - 只接受 `kind === 'point'` 的命中，否则提示「请点选点对象」；
 *  - 多段线/样条连续点选，Enter / 双击结束（≥2 点），Esc 取消；
 *  - 直线/弧/矩形面达到点数立刻提交，服务端错误原文显示；
 *  - 圆/椭圆：点选 1 个点（圆心/中心）后**打开参数对话框**，由对话框发创建请求
 *    （半径/半轴是数值，不能靠点选给出）；
 *  - 双击结束多段线/样条时，第二次点击会落在同一个点上——同一个末点重复出现时
 *    静默忽略，避免"双击结束"先弹一条重复点错误。
 */

import { GEO_KIND_LABELS, currentLayer, effectiveGeoStyle, findLayer, layersOf } from './geo-model.js'

/** 拾取模式 → 中文名（点数不足时拼进同一句话）。 */
const MODE_LABELS = Object.freeze({
  line: '直线',
  polyline: '多段线',
  surface: '矩形面',
  'extrude-surface': '拉伸面',
  'revolve-surface': '旋转面',
  circle: '圆',
  arc: '弧',
  ellipse: '椭圆',
  spline: '样条',
})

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
  circle: svg('<circle cx="12" cy="12" r="7"/>'),
  arc: svg('<path d="M4 17a9 9 0 0 1 16 0"/><circle cx="4" cy="17" r="1.8"/><circle cx="20" cy="17" r="1.8"/>'),
  ellipse: svg('<ellipse cx="12" cy="12" rx="8" ry="5"/>'),
  spline: svg('<path d="M3 17c3-9 5 3 9-3s5 4 9-1"/>'),
  move: svg('<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>'),
  surface: svg('<path d="M4 16l4-9 12 3-4 9-12-3z"/><path d="M8 7l12 3M4 16l12 3"/>'),
  extrude: svg('<path d="M4 15l4-8h9l-4 8H4z"/><path d="M8 7v8M17 7v8M4 15l3-2M17 7l-3 2"/>'),
  revolve: svg('<path d="M12 3v18"/><path d="M7 7c4-2 8-2 10 0M7 17c4 2 8 2 10 0"/><path d="M17 5l2 2-2 2M17 15l2 2-2 2"/>'),
  delete: svg('<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/><path d="M10 11v6M14 11v6"/>'),
  undo: svg('<path d="M9 7L4 12l5 5"/><path d="M4 12h9a6 6 0 0 1 0 12h-2"/>'),
  redo: svg('<path d="M15 7l5 5-5 5"/><path d="M20 12h-9a6 6 0 0 0 0 12h2"/>'),
  save: svg('<path d="M5 3h11l3 3v15H5V3z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>'),
  open: svg('<path d="M3 7h7l2 2h9v11H3V7z"/><path d="M3 12h18"/>'),
  new: svg('<path d="M6 3h8l4 4v14H6V3z"/><path d="M14 3v4h4M12 11v6M9 14h6"/>'),
  layer:
    svg('<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>'),
  rename:
    svg('<path d="M4 20h4l10-10-4-4L4 16v4z"/><path d="M13 6l4 4"/>'),
  palette:
    svg('<path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-1 2-2 0-1.3-1-1.6-1-2.6 0-.8.7-1.4 1.6-1.4H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>'),
  current:
    svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>'),
  assign:
    svg('<path d="M3 7h7l2 2h9v10H3V7z"/><path d="M3 12h18"/><path d="M12 4v8M9 9l3 3 3-3"/>'),
}

const POINT_COUNT_NEEDED = Object.freeze({
  line: 2,
  polyline: 2,
  surface: 3,
  'extrude-surface': 3,
  'revolve-surface': 3,
  circle: 1,
  arc: 3,
  ellipse: 1,
  spline: 2,
})

function pointObjects(state) {
  const objects = state?.document?.objects
  if (!Array.isArray(objects)) return []
  return objects.filter((object) => object?.kind === 'point')
}

/** 当前文档里**可点选**的点数量（隐藏/锁定层的点不参与，命令可用性与拾取提示共用）。 */
export function geoPointCount(state) {
  return pointObjects(state).filter((object) => {
    const style = effectiveGeoStyle(state?.document, object)
    return style.visible && !style.locked
  }).length
}

/** 当前选中的对象定义；没有选择/对象不存在时 undefined。 */
export function selectedObject(state) {
  const id = state?.selectedId
  if (typeof id !== 'string' || id === '') return undefined
  const objects = state?.document?.objects
  if (!Array.isArray(objects)) return undefined
  return objects.find((object) => object?.id === id)
}

/** 当前全部选中的对象 id（多选；旧快照没有 selectedIds 时退回单选的 selectedId）。 */
export function selectedObjectIds(state) {
  if (Array.isArray(state?.selectedIds) && state.selectedIds.length > 0) {
    return state.selectedIds.filter((id) => typeof id === 'string' && id !== '')
  }
  const id = state?.selectedId
  return typeof id === 'string' && id !== '' ? [id] : []
}

/** 对象是否可编辑：ByLayer 可见且未锁定（锁定层/对象不允许移动/删除）。 */
export function isEditableObject(state, object) {
  if (object === undefined || object === null) return false
  const style = effectiveGeoStyle(state?.document, object)
  return style.visible && !style.locked
}

/** 当前选中的是否是一个可编辑点对象（「移动点」命令的启用条件）。 */
function hasSelectedPoint(state) {
  const object = selectedObject(state)
  return object?.kind === 'point' && isEditableObject(state, object)
}

/** 当前选中的对象是否可编辑（「删除」命令的启用条件）。 */
function hasEditableSelection(state) {
  const id = state?.selectedId
  if (typeof id !== 'string' || id === '') return false
  const object = selectedObject(state)
  // 快照里有 id 但对象数组缺失（旧测试桩/半加载态）时按“有选择”处理：
  // 真正的合法性由服务端写闸门兜底，命令层不在这里制造第二种判定。
  if (object === undefined) return true
  return isEditableObject(state, object)
}

/**
 * 图层命令的目标层：优先图层面板里选中的层，其次文档当前层。
 * P171 的两条入口共用这一条规则，命令的 disabledReason 也据此解释“为什么点不了”。
 */
export function targetLayer(state) {
  if (state?.loaded !== true) return undefined
  const document = state?.document
  const selected = findLayer(document, state?.selectedLayerId)
  if (selected !== undefined) return selected
  return currentLayer(document)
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
 *   startExtrudeSurface: () => object,
 *   startRevolveSurface: () => object,
 *   startCircle: () => object,
 *   startArc: () => object,
 *   startEllipse: () => object,
 *   startSpline: () => object,
 *   movePoint: () => Promise<object>,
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
    command('cad3d.geo.circle', '圆…', 40, 'circle', () => actions.startCircle(), {
      extraEnabled: (state) => geoPointCount(state) >= 1,
      extraReason: () => '至少需要 1 个点对象才能创建圆（圆心必须是已有点）。',
      hint: '点选圆心后输入半径（m）；M2a 固定在 XY 平面',
    }),
    command('cad3d.geo.arc', '弧', 50, 'arc', () => actions.startArc(), {
      extraEnabled: (state) => geoPointCount(state) >= 3,
      extraReason: () => '至少需要 3 个点对象才能创建弧（起点/经过点/终点）。',
      hint: '依次点选起点、经过点、终点',
    }),
    command('cad3d.geo.ellipse', '椭圆…', 60, 'ellipse', () => actions.startEllipse(), {
      extraEnabled: (state) => geoPointCount(state) >= 1,
      extraReason: () => '至少需要 1 个点对象才能创建椭圆（中心必须是已有点）。',
      hint: '点选中心后输入长/短半轴（m）与旋转角（°）',
    }),
    command('cad3d.geo.spline', '样条', 70, 'spline', () => actions.startSpline(), {
      extraEnabled: (state) => geoPointCount(state) >= 2,
      extraReason: () => '至少需要 2 个点对象才能创建样条。',
      hint: '连续点选拟合点，Enter / 双击结束（≥2 点）',
    }),
    command('cad3d.geo.surface', '矩形面', 80, 'surface', () => actions.startSurface(), {
      extraEnabled: (state) => geoPointCount(state) >= 3,
      extraReason: () => '至少需要 3 个点对象才能创建矩形面。',
      hint: '依次点选 origin / u 方向点 / v 方向点',
    }),
    // 生成曲面（P172/M3）：先连续点选闭合轮廓，再在对话框里给向量/轴参数。
    // 轮廓拾取与矩形面共用"点对象"门槛，但结束条件是 Enter/双击且 ≥3 点。
    command(
      'cad3d.geo.extrude-surface',
      '拉伸面…',
      85,
      'extrude',
      () => actions.startExtrudeSurface(),
      {
        extraEnabled: (state) => geoPointCount(state) >= 3,
        extraReason: () => '至少需要 3 个点对象才能创建拉伸面（闭合轮廓）。',
        hint: '连续点选闭合轮廓（≥3 点），Enter / 双击结束后输入 dx/dy/dz（m）',
      },
    ),
    command(
      'cad3d.geo.revolve-surface',
      '旋转面…',
      86,
      'revolve',
      () => actions.startRevolveSurface(),
      {
        extraEnabled: (state) => geoPointCount(state) >= 3,
        extraReason: () => '至少需要 3 个点对象才能创建旋转面（闭合轮廓）。',
        hint: '连续点选闭合轮廓（≥3 点），Enter / 双击结束后输入轴与角度（°）',
      },
    ),
    command('cad3d.geo.move', '移动点…', 90, 'move', () => actions.movePoint(), {
      extraEnabled: (state) => hasSelectedPoint(state),
      extraReason: (state) =>
        selectedObject(state) !== undefined && !isEditableObject(state, selectedObject(state))
          ? '选中的对象在锁定图层上，不能编辑。'
          : '先选中一个点对象。',
      hint: '输入移动后的绝对坐标（m）；引用它的对象自动跟随',
    }),
    command('cad3d.geo.delete', '删除', 100, 'delete', () => actions.deleteSelected(), {
      extraEnabled: (state) => hasEditableSelection(state),
      extraReason: (state) =>
        selectedObject(state) !== undefined && !isEditableObject(state, selectedObject(state))
          ? '选中的对象在锁定图层上，不能编辑。'
          : '先选择一个几何对象。',
      hint: '删除当前选择；被引用时先删引用者',
    }),
    command('cad3d.geo.undo', '撤销', 110, 'undo', () => actions.undo(), {
      extraEnabled: (state) => state?.history?.canUndo === true,
      extraReason: () => '没有可撤销的几何操作。',
    }),
    command('cad3d.geo.redo', '重做', 120, 'redo', () => actions.redo(), {
      extraEnabled: (state) => state?.history?.canRedo === true,
      extraReason: () => '没有可重做的几何操作。',
    }),
    command('cad3d.geo.save', '保存', 130, 'save', () => actions.save(), {
      hint: '把几何文档保存到服务端数据目录',
    }),
    command('cad3d.geo.open', '打开', 140, 'open', () => actions.open(), {
      hint: '读取上次保存的几何文档',
    }),
    command('cad3d.geo.new', '新建', 150, 'new', () => actions.newDocument(), {
      hint: '新建空几何文档（清空撤销历史）',
    }),
  ]
}

/**
 * 构造**图层命令表**（建模页「图层」组，P171）。
 *
 * 与几何命令分开是因为两者关注点不同：几何命令看“点够不够/选中谁”，
 * 图层命令看“目标层是谁、这一层能不能删/切”。分开后既有的 15 条几何命令
 * 契约（id/顺序/组）保持不变，验收脚本和旧测试都不用改。
 *
 * 目标层 = 图层面板里选中的层，缺省用文档当前层。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{
 *   newLayer: () => Promise<object>|object,
 *   renameLayer: () => Promise<object>|object,
 *   colorLayer: () => Promise<object>|object,
 *   deleteLayer: () => Promise<object>|object,
 *   setCurrentLayer: () => Promise<object>|object,
 *   assignLayer: () => Promise<object>|object,
 * }} options.actions
 */
export function createGeoLayerCommands({ getState, notify, refreshRibbon, actions }) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '图层操作失败。',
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
      group: 'cad3d-geo-layer',
      groupLabel: '图层',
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

  const needsTarget = (state) => targetLayer(state) !== undefined
  const targetReason = () => '先在图层面板选择一个图层。'

  return [
    command('cad3d.geo.layer-new', '新建图层…', 200, 'layer', () => actions.newLayer(), {
      hint: '输入名称与颜色（#RRGGBB，留空继承主题）新建图层',
    }),
    command('cad3d.geo.layer-rename', '重命名图层…', 210, 'rename', () => actions.renameLayer(), {
      extraEnabled: needsTarget,
      extraReason: targetReason,
      hint: '重命名选中图层或当前图层',
    }),
    command('cad3d.geo.layer-color', '图层颜色…', 220, 'palette', () => actions.colorLayer(), {
      extraEnabled: needsTarget,
      extraReason: targetReason,
      hint: '修改选中图层或当前图层的颜色（#RRGGBB）',
    }),
    command('cad3d.geo.layer-delete', '删除图层…', 230, 'delete', () => actions.deleteLayer(), {
      extraEnabled: (state) => {
        const target = targetLayer(state)
        if (target === undefined) return false
        if (layersOf(state?.document).length <= 1) return false
        return target.id !== state?.document?.currentLayerId
      },
      extraReason: (state) => {
        if (!needsTarget(state)) return targetReason()
        if (layersOf(state?.document).length <= 1) return '文档只有一个图层，不能删除。'
        return '不能删除当前图层；请先切换到其它图层。'
      },
      hint: '删除图层；层上有对象时服务端会列出 objectIds 并提示先用 moveTo 迁移',
    }),
    command(
      'cad3d.geo.layer-current',
      '设为当前图层',
      240,
      'current',
      () => actions.setCurrentLayer(),
      {
        extraEnabled: (state) => {
          const target = targetLayer(state)
          return target !== undefined && target.id !== state?.document?.currentLayerId
        },
        extraReason: () => '已经是当前图层。',
        hint: '新建对象一律进入当前图层',
      },
    ),
    command(
      'cad3d.geo.assign-layer',
      '移到图层…',
      250,
      'assign',
      () => actions.assignLayer(),
      {
        extraEnabled: (state) => selectedObjectIds(state).length > 0,
        extraReason: () => '先选择要移层的几何对象。',
        hint: '把选中对象（支持多选）移到目标图层',
      },
    ),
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
 * @param {{
 *   circle?: (centerId:string)=>object,
 *   ellipse?: (centerId:string)=>object,
 *   extrudeSurface?: (profile:string[])=>object,
 *   revolveSurface?: (profile:string[])=>object,
 * }} [options.dialogs]
 *   参数对话框（拾取中心点/轮廓后调用；index.js 注入，测试可 mock）
 */
export function createGeoPickController({
  session,
  notify,
  refreshRibbon,
  getViewport,
  dialogs,
} = {}) {
  const say = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const viewport = typeof getViewport === 'function' ? getViewport : () => null
  const dialogActions = dialogs !== null && typeof dialogs === 'object' ? dialogs : {}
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
      const label = MODE_LABELS[nextMode] ?? '几何对象'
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
    } else if (nextMode === 'surface') {
      hint('矩形面：依次点选 origin、u 方向点、v 方向点（Esc 取消）')
    } else if (nextMode === 'extrude-surface') {
      hint('拉伸面：连续点选闭合轮廓（≥3 点），Enter / 双击结束后输入向量（Esc 取消）')
    } else if (nextMode === 'revolve-surface') {
      hint('旋转面：连续点选闭合轮廓（≥3 点），Enter / 双击结束后输入轴与角度（Esc 取消）')
    } else if (nextMode === 'circle') {
      hint('圆：点选已有点作圆心（Esc 取消）')
    } else if (nextMode === 'ellipse') {
      hint('椭圆：点选已有点作中心（Esc 取消）')
    } else if (nextMode === 'arc') {
      hint('弧：依次点选起点、经过点、终点（Esc 取消）')
    } else {
      hint('样条：连续点选已有点，Enter / 双击结束（Esc 取消）')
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

  function startExtrudeSurface() {
    return begin('extrude-surface')
  }

  function startRevolveSurface() {
    return begin('revolve-surface')
  }

  function startCircle() {
    return begin('circle')
  }

  function startArc() {
    return begin('arc')
  }

  function startEllipse() {
    return begin('ellipse')
  }

  function startSpline() {
    return begin('spline')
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

  /**
   * 圆/椭圆的中心点已拾取：结束拾取模式，把 centerId 交给参数对话框。
   *
   * 创建请求由对话框提交（半径/半轴只能输入），控制器只负责拾取与提示，
   * 不在两个地方各发一次请求。
   */
  async function openCenterDialog(kind, centerId) {
    const opener = dialogActions[kind]
    finish()
    if (typeof opener !== 'function') {
      const message = `当前环境没有${MODE_LABELS[kind]}参数对话框。`
      say(message, 'error')
      refresh()
      return { ok: false, message }
    }
    let result
    try {
      result = await opener(centerId)
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    if (result?.ok === false) say(result.message ?? `无法打开${MODE_LABELS[kind]}对话框。`, 'error')
    refresh()
    return result ?? { ok: true }
  }

  /**
   * 闭合轮廓已点选完成（≥3 点）：结束拾取，把轮廓 id 交给向量/轴参数对话框。
   *
   * 与圆/椭圆同一分工：控制器只负责拾取与提示，创建请求由对话框提交一次，
   * 不在两个地方各发一遍。
   */
  async function openProfileDialog(kind, profile) {
    const opener = dialogActions[kind === 'extrude-surface' ? 'extrudeSurface' : 'revolveSurface']
    finish()
    if (typeof opener !== 'function') {
      const message = `当前环境没有${MODE_LABELS[kind]}参数对话框。`
      say(message, 'error')
      refresh()
      return { ok: false, message }
    }
    let result
    try {
      result = await opener([...profile])
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    if (result?.ok === false) say(result.message ?? `无法打开${MODE_LABELS[kind]}对话框。`, 'error')
    refresh()
    return result ?? { ok: true }
  }

  /** 连续点选、Enter/双击结束的模式（多段线/样条/曲面轮廓）。 */
  function isContinuousMode() {
    return (
      mode === 'polyline' ||
      mode === 'spline' ||
      mode === 'extrude-surface' ||
      mode === 'revolve-surface'
    )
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
    if (mode === 'arc') {
      if (picked.length === 1) return `已选起点 ${picked[0]}，请点选经过点。`
      if (picked.length === 2) {
        return `已选起点 ${picked[0]}、经过点 ${picked[1]}，请点选终点（还差 1 个）。`
      }
      return '请依次点选弧的起点、经过点、终点。'
    }
    if (mode === 'extrude-surface' || mode === 'revolve-surface') {
      return `已选 ${picked.length} 个轮廓点；≥3 点后 Enter 或双击结束，Esc 取消。`
    }
    if (mode === 'circle') return '请点选已有点作圆心（Esc 取消）。'
    if (mode === 'ellipse') return '请点选已有点作中心（Esc 取消）。'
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
    // 锁定层对象画得出来但点不中：视口把它作为 locked 命中交上来，这里只给提示，
    // 不改选择，也不进入拾取流程。
    if (hit !== null && hit !== undefined && hit.locked === true) {
      const message = `对象 ${hit.id} 所在图层已锁定，无法选择。`
      say(message, 'warn')
      return { ok: false, locked: true, message }
    }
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
      // 双击结束多段线/样条/轮廓拾取时，第二次点击必然落在同一个末点：
      // 静默忽略，让随后的 dblclick 正常结束，而不是先弹一条"重复点"错误。
      if (isContinuousMode() && picked[picked.length - 1] === id) {
        return { ok: true, duplicate: true }
      }
      say(`点 ${id} 已被选中，请换一个点。`, 'error')
      return { ok: false, message: '重复点。' }
    }
    picked.push(id)

    if (mode === 'line' && picked.length === 2) {
      return commit({ kind: 'line', start: picked[0], end: picked[1] }, '直线')
    }
    if (mode === 'arc' && picked.length === 3) {
      return commit(
        { kind: 'arc', start: picked[0], through: picked[1], end: picked[2] },
        '弧',
      )
    }
    if (mode === 'surface' && picked.length === 3) {
      return commit(
        { kind: 'planar-surface', origin: picked[0], u: picked[1], v: picked[2] },
        '矩形面',
      )
    }
    if (mode === 'circle' && picked.length === 1) {
      return openCenterDialog('circle', picked[0])
    }
    if (mode === 'ellipse' && picked.length === 1) {
      return openCenterDialog('ellipse', picked[0])
    }
    hint(progressText())
    return { ok: true, picked: [...picked] }
  }

  /** 双击：连续点选模式把双击当"结束"；其余模式忽略。 */
  function handleDoubleClick() {
    if (committing) return { ok: false }
    if (mode === 'polyline') return endPolyline()
    if (mode === 'spline') return endSpline()
    if (mode === 'extrude-surface' || mode === 'revolve-surface') return endSurfaceProfile()
    return { ok: false }
  }

  function endPolyline() {
    if (mode !== 'polyline') return { ok: false, message: '当前不在多段线拾取模式。' }
    if (picked.length < 2) {
      say('多段线至少需要 2 个点。', 'warn')
      return { ok: false, message: '多段线至少需要 2 个点。' }
    }
    return commit({ kind: 'polyline', points: [...picked], closed: false }, '多段线')
  }

  function endSpline() {
    if (mode !== 'spline') return { ok: false, message: '当前不在样条拾取模式。' }
    if (picked.length < 2) {
      say('样条至少需要 2 个点。', 'warn')
      return { ok: false, message: '样条至少需要 2 个点。' }
    }
    // 命令只创建开放样条；闭合样条留给后续 UI（契约为 closed:false）。
    return commit({ kind: 'spline', fitPoints: [...picked], closed: false }, '样条')
  }

  /**
   * 结束曲面轮廓拾取（Enter / 双击）：≥3 点才打开参数对话框；
   * 不足 3 点时留在拾取模式，用户还能继续点，不用重新开始整条命令。
   */
  function endSurfaceProfile() {
    if (mode !== 'extrude-surface' && mode !== 'revolve-surface') {
      return { ok: false, message: '当前不在曲面轮廓拾取模式。' }
    }
    const label = MODE_LABELS[mode]
    if (picked.length < 3) {
      const message = `${label}至少需要 3 个轮廓点（当前 ${picked.length} 个）。`
      say(message, 'warn')
      return { ok: false, message }
    }
    return openProfileDialog(mode, [...picked])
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
    if (event.key === 'Enter' && isContinuousMode()) {
      event.preventDefault?.()
      event.stopPropagation?.()
      void (mode === 'polyline'
        ? endPolyline()
        : mode === 'spline'
          ? endSpline()
          : endSurfaceProfile())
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
    startExtrudeSurface,
    startRevolveSurface,
    startCircle,
    startArc,
    startEllipse,
    startSpline,
    handlePick,
    handleDoubleClick,
    endPolyline,
    endSpline,
    endSurfaceProfile,
    cancel,
    isActive,
    getMode: () => mode,
    getPicked: () => [...picked],
    dispose,
  }
}
