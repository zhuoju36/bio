/**
 * 「Gumball」命令组（P270）：打开 / 关闭 / 切换。
 *
 * 命令层只做描述符：真正的开关状态、持久化与视口重建在 `index.js` 的动作里；
 * 与其它命令表一样不 import three / 视口，也不读几何文档——Gumball 是纯客户端
 * 交互偏好，文档未加载时也能切换（加载后按同一份状态重建手柄）。
 *
 * 关闭只隐藏“选中对象的三轴手柄”，**不**取消选择、**不**清空高亮，也**不**禁用
 * 移动/旋转/缩放命令；子对象模式下 Gumball 本来就不显示，开关值不改变该规则。
 */

const svg = (body) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS = {
  /** 三轴箭头 + 中心方块（与视口里的 Gumball 手柄同形）。 */
  gumball: svg(
    '<path d="M12 12V3M12 3l-2.2 2.2M12 3l2.2 2.2"/>' +
      '<path d="M12 12l7.8 4.5M19.8 16.5l-3-.2M19.8 16.5l.2-3"/>' +
      '<path d="M12 12L4.2 16.5M4.2 16.5l3-.2M4.2 16.5l-.2-3"/>' +
      '<rect x="10.2" y="10.2" width="3.6" height="3.6" fill="currentColor" stroke="none"/>',
  ),
  'gumball-on': svg(
    '<path d="M12 12V4M12 4l-2 2M12 4l2 2"/><path d="M12 12l7 4M19 16l-2.6-.2M19 16l.2-2.6"/>' +
      '<path d="M12 12L5 16M5 16l2.6-.2M5 16l-.2-2.6"/>' +
      '<rect x="10.4" y="10.4" width="3.2" height="3.2" fill="currentColor" stroke="none"/>',
  ),
  'gumball-off': svg(
    '<path d="M12 12V4M12 4l-2 2M12 4l2 2" opacity="0.45"/>' +
      '<path d="M12 12l7 4M19 16l-2.6-.2M19 16l.2-2.6" opacity="0.45"/>' +
      '<path d="M12 12L5 16M5 16l2.6-.2M5 16l-.2-2.6" opacity="0.45"/>' +
      '<path d="M4 4l16 16"/>',
  ),
}

/**
 * @param {{
 *   isGumballEnabled: () => boolean,
 *   notify?: (message:string, kind?:string) => void,
 *   refreshRibbon?: () => void,
 *   actions: { toggle:Function, on:Function, off:Function },
 * }} options
 */
export function createGeoGumballCommands({
  isGumballEnabled,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const enabledNow = typeof isGumballEnabled === 'function' ? isGumballEnabled : () => true

  /** 统一动作包装：失败原文 notify；无论成败都让功能区重算勾选态。 */
  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : 'Gumball 操作失败。',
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
      tab: 'view',
      group: 'cad3d-gumball',
      groupLabel: 'Gumball',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => true,
      disabledReason: () => '',
      run: () => run(action),
      ...options,
    }
  }

  return [
    command(
      'cad3d.gumball.toggle',
      'Gumball',
      10,
      'gumball',
      () => actions.toggle(),
      {
        checked: () => enabledNow() === true,
        hint:
          '显示/隐藏选中对象的三轴手柄；关闭只隐藏手柄，选择高亮和移动/旋转/缩放命令不受影响',
      },
    ),
    command('cad3d.gumball.on', '打开 Gumball', 20, 'gumball-on', () => actions.on(), {
      hint: '按本机偏好重新显示选中对象的三轴手柄（与「Gumball」同一个开关）',
    }),
    command('cad3d.gumball.off', '关闭 Gumball', 30, 'gumball-off', () => actions.off(), {
      hint: '隐藏三轴手柄；选择保持高亮，移动/旋转/缩放命令仍可用',
    }),
  ]
}
