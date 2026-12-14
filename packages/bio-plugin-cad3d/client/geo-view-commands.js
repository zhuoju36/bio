/**
 * 视图命令表：显示分析（M7）与命名视图（P212）。
 *
 * 与其它命令模块一样是**纯描述符**：`run` 只调用 index 注入的 actions，
 * 不 import three/视口，也不读几何文档（这些命令是纯客户端视图状态，
 * 与文档是否加载、内核是否就绪无关）。
 *
 * 状态表达：
 *  - 斑马线是开关 → `checked`（功能区勾选槽）；
 *  - 显示模式是循环 → `title` 用函数，按钮文字显示当前模式（着色/线框/半透明）；
 *  - 剖切是参数对话框，打开后由对话框里的 checkbox 决定开/关；
 *  - 命名视图是“相机快照 + 本机存储”，保存/管理/列表三条命令都走对话框或提示。
 */

import { displayModeLabel } from './geo-display.js'

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  /** 剖切：一个方框被斜刀切开（切口线更亮）。 */
  section: svg(
    '<path d="M4 5h16v14H4z"/><path d="M4 14l16-6"/><path d="M3 20l18-7"/>',
  ),
  /** 斑马线：球面上三条平行明暗带。 */
  zebra: svg(
    '<circle cx="12" cy="12" r="8"/><path d="M5.5 9.5h13M4.6 12.5h14.8M6.4 15.5h11.2"/>',
  ),
  /** 显示模式：实心/线框/半透明叠在一起。 */
  display: svg(
    '<rect x="3" y="4" width="11" height="9" rx="1"/>' +
      '<rect x="8" y="9" width="13" height="10" rx="1" stroke-dasharray="2 2"/>',
  ),
  /** 保存视图：相机 + 保存箭头（把当前取景存起来）。 */
  'view-save': svg(
    '<path d="M4 7h3l1.2-2h7.6L17 7h3v12H4z"/>' +
      '<circle cx="12" cy="12.5" r="3.2"/><path d="M17 4v4M15 6h4"/>',
  ),
  /** 管理视图：列表 + 齿轮，表示“列表里的加载/删除”。 */
  'view-manage': svg(
    '<path d="M4 6h10M4 12h10M4 18h7"/>' +
      '<circle cx="18" cy="16" r="2.2"/><path d="M18 12v1.5M18 18.5V20M15 16h1.5M19.5 16H21"/>',
  ),
  /** 列出视图：列表行 + 视图方向箭头。 */
  'view-list': svg('<path d="M4 6h16M4 12h16M4 18h10"/><path d="M18 15l3 3-3 3"/>'),
}

/**
 * @param {{
 *   getDisplayMode: () => string,
 *   isZebraEnabled: () => boolean,
 *   notify?: (message:string, kind?:string) => void,
 *   refreshRibbon?: () => void,
 *   actions: { sectionDialog:Function, toggleZebra:Function, cycleDisplay:Function },
 * }} options
 */
export function createGeoViewCommands({
  getDisplayMode,
  isZebraEnabled,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  /** 统一的动作包装：失败原文 notify；无论成败都让功能区重算勾选/文字。 */
  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '视图显示操作失败。',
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

  const command = (id, title, order, icon, action, options = {}) => ({
    id,
    title,
    tab: 'view',
    group: 'cad3d-view-display',
    groupLabel: '显示分析',
    order,
    size: 'small',
    icon: ICONS[icon],
    enabled: () => true,
    disabledReason: () => '',
    run: () => run(action),
    ...options,
  })

  return [
    command(
      'cad3d.view.section',
      '剖切…',
      20,
      'section',
      () => actions.sectionDialog(),
      {
        hint: '以当前工作平面为剖切面，开启后隐藏负侧部分；offset 平移切口，flip 反转保留侧',
      },
    ),
    command(
      'cad3d.view.zebra',
      '斑马线',
      30,
      'zebra',
      () => actions.toggleZebra(),
      {
        checked: () => isZebraEnabled() === true,
        hint: '在面/曲面/网格上按世界法向画黑白条纹，检查曲面光顺性；点/线不受影响',
      },
    ),
    {
      ...command(
        'cad3d.surface.zebra',
        '斑马线',
        475,
        'zebra',
        () => actions.toggleZebra(),
        {
          checked: () => isZebraEnabled() === true,
          hint: '实时斑马纹分析：在视口曲面/多重曲面上按世界法向绘制明暗条纹，检查连续性（G0/G1/G2）',
        },
      ),
      tab: 'surface',
      group: 'cad3d-surface-analysis',
      groupLabel: '分析',
    },
    command(
      'cad3d.view.display',
      () => `显示：${displayModeLabel(getDisplayMode())}`,
      40,
      'display',
      () => actions.cycleDisplay(),
      {
        hint: '循环切换显示模式：着色 → 线框 → 半透明 → 着色（新对象继承当前模式）',
      },
    ),
  ]
}

/** 命名视图命令 id（P212；与「显示分析」共用 tab=view，但分组独立）。 */
export const NAMED_VIEW_COMMAND_IDS = Object.freeze({
  save: 'cad3d.view.save',
  manage: 'cad3d.view.manage',
  list: 'cad3d.view.list',
})

/**
 * 命名视图命令表：保存 / 管理 / 列表。
 *
 * 启用规则：
 *  - 保存需要**视口已挂载**（没有相机就存不了快照）；
 *  - 管理/列表只需要本机存储可用（空列表也能打开，里面有空状态提示）。
 *
 * 预设 top/front/right 不写这里：它们只切相机，永远不覆盖命名视图；状态栏的
 * 「视图：<name>」在相机实际漂移后清除（index 比较快照），不会撒谎。
 *
 * @param {{
 *   canSave: () => boolean,
 *   storageAvailable: () => boolean,
 *   notify?: (message:string, kind?:string) => void,
 *   refreshRibbon?: () => void,
 *   actions: { save:Function, manage:Function, list:Function },
 * }} options
 */
export function createGeoNamedViewCommands({
  canSave,
  storageAvailable,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const canSaveNow = typeof canSave === 'function' ? canSave : () => false
  const storageNow = typeof storageAvailable === 'function' ? storageAvailable : () => false

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '命名视图操作失败。',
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

  function command({ id, title, order, icon, enabled, disabledReason, action, hint }) {
    return {
      id,
      title,
      tab: 'view',
      group: 'cad3d-view-named',
      groupLabel: '命名视图',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled,
      disabledReason,
      run: () => run(action),
      ...(hint === undefined ? {} : { hint }),
    }
  }

  return [
    command({
      id: NAMED_VIEW_COMMAND_IDS.save,
      title: '保存视图…',
      order: 10,
      icon: 'view-save',
      enabled: () => storageNow() && canSaveNow(),
      disabledReason: () =>
        !storageNow()
          ? '当前环境无法访问浏览器存储，命名视图不可用。'
          : '三维视口尚未就绪，无法保存视图。',
      action: () => actions.save(),
      hint:
        '把当前相机（位置/目标/up/视场角/缩放）与显示模式存到本机 localStorage；' +
        '名称 1–64 字符，重名会先提示覆盖；不写文档、不占 undo',
    }),
    command({
      id: NAMED_VIEW_COMMAND_IDS.manage,
      title: '管理视图…',
      order: 20,
      icon: 'view-manage',
      enabled: () => storageNow(),
      disabledReason: () => '当前环境无法访问浏览器存储，命名视图不可用。',
      action: () => actions.manage(),
      hint: '列出本机保存的命名视图：加载（恢复相机）或删除；当前加载的视图带「当前」徽标',
    }),
    command({
      id: NAMED_VIEW_COMMAND_IDS.list,
      title: '列出视图',
      order: 30,
      icon: 'view-list',
      enabled: () => storageNow(),
      disabledReason: () => '当前环境无法访问浏览器存储，命名视图不可用。',
      action: () => actions.list(),
      hint: '在提示里列出本机已保存的视图名称；只读，不加载、不修改',
    }),
  ]
}
