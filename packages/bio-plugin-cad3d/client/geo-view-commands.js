/**
 * 视图显示分析命令表（M7）：剖切平面 / 斑马线 / 显示模式。
 *
 * 与其它命令模块一样是**纯描述符**：`run` 只调用 index 注入的 actions，
 * 不 import three/视口，也不读几何文档（这三条命令是纯客户端显示状态，
 * 与文档是否加载、内核是否就绪无关）。
 *
 * 状态表达：
 *  - 斑马线是开关 → `checked`（功能区勾选槽）；
 *  - 显示模式是循环 → `title` 用函数，按钮文字显示当前模式（着色/线框/半透明）；
 *  - 剖切是参数对话框，打开后由对话框里的 checkbox 决定开/关。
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
