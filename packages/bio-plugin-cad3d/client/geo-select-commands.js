/**
 * 选择命令表（P200）：选择过滤器 / 按图层选 / 按类型选 / 子对象模式 +
 * 隐藏 / 显示全部 / 隔离 / 显示选中。
 *
 * 与 `geo-edit-commands.js` 同一定位：**纯描述符**，`run` 只调用 index 注入的
 * actions，不 import three、不碰 DOM、不发请求。启用条件与禁用原因在这里
 * 单测，真正的对话框/`updateBatch`/视口高亮由 `index.js` 注入。
 *
 * | 命令 id | 作用 | 启用条件 |
 * |---|---|---|
 * | `cad3d.select.filter` | 选择过滤器…（类型 + 图层） | 几何文档已加载 |
 * | `cad3d.select.by-layer` | 按当前过滤器的图层选中该层对象 | 已加载且过滤器指定了图层 |
 * | `cad3d.select.by-type` | 按当前过滤器的类型选择（只看类型，不看图层） | 已加载 |
 * | `cad3d.select.subobject` | 子对象模式（网格面）切换 | 已加载且视口就绪 |
 * | `cad3d.edit.hide` | 隐藏选中 | 已加载（选择走 selection 元数据） |
 * | `cad3d.edit.show-all` | 显示全部（恢复对象级 visible） | 有对象级隐藏对象 |
 * | `cad3d.edit.isolate` | 隔离选中（隐藏其它对象） | 已加载（选择走 selection 元数据） |
 * | `cad3d.edit.show-selected` | 显示最近一次隐藏/隔离掉的对象 | 有可恢复的隐藏记录 |
 *
 * 隐藏/隔离从 P242/C1 起不再把“有选择”写进 `enabled()`：无选择时命令先启动，
 * 在命令行里进入 `awaitSelection`（Enter 完成 / Esc 取消）。「显示全部」
 * 「显示选中」保持原口径——它们的前置条件是**隐藏记录**，不是当前选择。
 *
 * 「显示选中」的语义：被隐藏的对象**不可选中**（ByLayer 可见性同时是选择
 * 闸门），因此它恢复的是“最近一次隐藏/隔离所隐藏的对象集合”，见 index 的
 * `lastHiddenIds`。让「隐藏 → 显示选中」成为一对自然的往返操作。
 */

import { selectedObjectIds } from './geo-commands.js'
import { hiddenObjectCount } from './geo-visibility.js'

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  filter:
    svg('<path d="M3 5h18l-7 8v6l-4 2v-8L3 5z"/><path d="M7 9h10M9 12h6"/>'),
  byLayer:
    svg('<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 16l9 5 9-5"/>'),
  byType:
    svg('<circle cx="7" cy="7" r="3"/><rect x="14" y="4" width="6" height="6"/><path d="M7 14v6M4 20h6"/><path d="M14 17h6"/>'),
  subobject:
    svg('<path d="M4 5h16v14H4z"/><path d="M4 5l16 14M20 5L4 19"/><path d="M9 9l6 6"/>'),
  hide: svg('<path d="M3 12s3-7 9-7 9 7 9 7-3 7-9 7-9-7-9-7z"/><path d="M4 4l16 16"/>'),
  showAll:
    svg('<path d="M3 12s3-7 9-7 9 7 9 7-3 7-9 7-9-7-9-7z"/><circle cx="12" cy="12" r="3"/>'),
  isolate:
    svg('<rect x="4" y="4" width="7" height="7"/><rect x="13" y="13" width="7" height="7"/><path d="M12 12l-4 4M12 12l4-4" stroke-dasharray="2 2"/>'),
  showSelected:
    svg('<path d="M4 8V4h4M16 4h4v4"/><path d="M4 16v4h4M16 20h4v-4"/><rect x="9" y="9" width="6" height="6"/>'),
}

/** 选择类命令的统一前提：忙/未加载。 */
export function selectStateReason(state) {
  if (state?.busy === true) return '正在执行几何操作，请稍候。'
  if (state?.loaded !== true) {
    if (typeof state?.lastError === 'string' && state.lastError !== '') return state.lastError
    return '几何文档尚未加载。'
  }
  return ''
}

/**
 * 「有选择」类命令（隐藏/隔离）的旧口径前提。
 *
 * C1 起命令表的可用性只看 loaded/busy，选择改由 `selection` 元数据描述；
 * 这个纯函数保留给单测与旧调用方（隐藏/隔离在“真的没有候选”时给出的
 * 可读理由仍然以它为准）。
 */
export function selectionRequiredReason(state) {
  const base = selectStateReason(state)
  if (base !== '') return base
  return selectedObjectIds(state).length === 0 ? '先选择要操作的几何对象。' : null
}

/** 「按图层选择」：过滤器必须指定一个图层（空 = 全部，无法回答“哪一层”）。 */
export function byLayerReason(state, layerId) {
  const base = selectStateReason(state)
  if (base !== '') return base
  if (typeof layerId !== 'string' || layerId === '') {
    return '先在「选择过滤器…」里指定一个图层。'
  }
  return null
}

/** 「显示全部」：至少有一个对象级隐藏对象，否则无事可做。 */
export function showAllReason(state) {
  const base = selectStateReason(state)
  if (base !== '') return base
  return hiddenObjectCount(state?.document) === 0 ? '当前没有隐藏的对象。' : null
}

/**
 * 「显示选中」：要能恢复“最近一次隐藏/隔离”的对象。
 *
 * @param {object} state 几何会话快照
 * @param {readonly string[]} lastHiddenIds 命令层记录的最近隐藏集合
 */
export function showSelectedReason(state, lastHiddenIds) {
  const base = selectStateReason(state)
  if (base !== '') return base
  const document = state?.document
  const objects = Array.isArray(document?.objects) ? document.objects : []
  const restorable = Array.isArray(lastHiddenIds)
    ? lastHiddenIds.filter((id) => objects.some((object) => object?.id === id))
    : []
  return restorable.length === 0 ? '最近没有隐藏过对象。' : null
}

/** 「子对象模式」：需要文档 + 视口（面拾取由视口 Raycaster 提供）。 */
export function subObjectReason(state, view) {
  const base = selectStateReason(state)
  if (base !== '') return base
  return view === null || view === undefined ? '三维视口尚未就绪。' : null
}

/**
 * @param {{
 *   getState: () => object,
 *   getFilters: () => {types:string[], layerId:string|null},
 *   isSubObjectMode: () => boolean,
 *   getLastHiddenIds: () => string[],
 *   getView: () => object|null,
 *   notify?: (message:string, kind?:string) => void,
 *   refreshRibbon?: () => void,
 *   actions: {
 *     filterDialog: Function,
 *     byLayer: Function,
 *     byType: Function,
 *     toggleSubObject: Function,
 *     hide: Function,
 *     showAll: Function,
 *     isolate: Function,
 *     showSelected: Function,
 *   },
 * }} options
 */
export function createGeoSelectCommands({
  getState,
  getFilters,
  isSubObjectMode,
  getLastHiddenIds,
  getView,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const filters = typeof getFilters === 'function' ? getFilters : () => ({ types: [], layerId: null })
  const lastHidden = typeof getLastHiddenIds === 'function' ? getLastHiddenIds : () => []
  const view = typeof getView === 'function' ? getView : () => null
  const subMode = typeof isSubObjectMode === 'function' ? isSubObjectMode : () => false

  /** 动作包装：失败原文 notify；无论成败都让功能区重算启用/勾选。 */
  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '选择操作失败。',
          'error',
        )
      }
      return result
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
      return { ok: false }
    } finally {
      refresh()
    }
  }

  function command(id, title, order, icon, action, options = {}) {
    return {
      id,
      title,
      tab: 'model',
      group: options.group ?? 'cad3d-select',
      groupLabel: options.groupLabel ?? '选择',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => {
        const state = getState()
        if (options.reason === undefined) return selectStateReason(state) === ''
        return options.reason(state) === null
      },
      disabledReason: () => {
        const state = getState()
        const reason = options.reason === undefined ? selectStateReason(state) : options.reason(state)
        return typeof reason === 'string' ? reason : ''
      },
      run: () => run(action),
      ...(options.hint === undefined ? {} : { hint: options.hint }),
      ...(options.checked === undefined ? {} : { checked: options.checked }),
      // P242：选择元数据与 enabled 分离；无选择时命令进入 awaitSelection。
      ...(options.selection === undefined ? {} : { selection: options.selection }),
    }
  }

  return [
    command(
      'cad3d.select.filter',
      '选择过滤器…',
      280,
      'filter',
      () => actions.filterDialog(),
      {
        hint: '12 类对象 + 图层过滤器；保存立即生效，单击/框选/全选/反选都只选匹配对象',
      },
    ),
    command('cad3d.select.by-layer', '按图层选择', 290, 'byLayer', () => actions.byLayer(), {
      reason: (state) => byLayerReason(state, filters().layerId),
      hint: '选中过滤器指定图层上全部可见、未锁定对象（未指定图层时先打开过滤器）',
    }),
    command('cad3d.select.by-type', '按类型选择', 300, 'byType', () => actions.byType(), {
      hint: '选中当前过滤器启用类型、且属于可见未锁定的全部对象；其余对象不受影响',
    }),
    command(
      'cad3d.select.subobject',
      '子对象模式',
      310,
      'subobject',
      () => actions.toggleSubObject(),
      {
        reason: (state) => subObjectReason(state, view()),
        checked: () => subMode() === true,
        hint: '开启后单击网格选中一个面（高亮）；再点同一面取消，Esc 清空；只选择不改几何',
      },
    ),
    // P242/C1：无选择不再禁用；预选满足直接隐藏/隔离，否则进入选择阶段。
    command('cad3d.edit.hide', '隐藏', 640, 'hide', () => actions.hide(), {
      group: 'cad3d-edit-visible',
      groupLabel: '隐藏/隔离',
      selection: { label: '几何对象', min: 1, action: '隐藏' },
      hint: '隐藏选中对象（一条 undo）；无选择时进入选择（Shift 加选、Ctrl 减选）',
    }),
    command('cad3d.edit.isolate', '隔离', 642, 'isolate', () => actions.isolate(), {
      group: 'cad3d-edit-visible',
      groupLabel: '隐藏/隔离',
      selection: { label: '几何对象', min: 1, action: '隔离' },
      hint: '只显示选中对象，其它对象对象级隐藏；不改图层可见性；一条 undo；无选择时进入选择',
    }),
    command('cad3d.edit.show-all', '显示全部', 644, 'showAll', () => actions.showAll(), {
      group: 'cad3d-edit-visible',
      groupLabel: '隐藏/隔离',
      reason: (state) => showAllReason(state),
      hint: '恢复全部对象级隐藏对象（visible=true）；图层隐藏不受影响',
    }),
    command(
      'cad3d.edit.show-selected',
      '显示选中',
      646,
      'showSelected',
      () => actions.showSelected(),
      {
        group: 'cad3d-edit-visible',
        groupLabel: '隐藏/隔离',
        reason: (state) => showSelectedReason(state, lastHidden()),
        hint: '恢复最近一次「隐藏 / 隔离」掉的对象（隐藏对象不可选，所以恢复的是最近隐藏集合）',
      },
    ),
  ]
}
