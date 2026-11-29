/**
 * 工作平面（CPlane）命令表（M7/P198）。
 *
 * 与其它命令模块一样是**纯描述符**：`run` 只调用 index 注入的 actions，
 * 不 import 视口/three，也不读文档状态（切平面与几何文档是否加载无关）。
 *
 * 九个命令，全部同组（`cad3d-cplane`）：四个预设 +「重置平面」+
 * 「三点设置」+「保存」+「管理」+「列表」。三点几何在纯函数层
 * （`geo-cplane.js` 的 cplaneFromPoints），拾取状态机在 `geo-cplane-pick.js`，
 * 存储在 `geo-cplane-store.js`；命令表只做入口，不伪造交互。
 */

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

/** 工作平面图标：平面方框 + 法向箭头（四方向用同一枚，避免图标本身撒谎）。 */
const ICONS = {
  plane: svg(
    '<path d="M4 15l6-9 10 3-6 9-10-3z"/><path d="M12 12V3M9.5 5.5L12 3l2.5 2.5"/>',
  ),
  reset: svg('<path d="M4 15l6-9 10 3-6 9-10-3z"/><path d="M4 20h16"/><path d="M6 20v-2M18 20v-2"/>'),
  /** 三点：三个点 + 由它们张开的平面。 */
  set: svg(
    '<path d="M4 17l7-10 9 4-7 8-9-2z"/><circle cx="4" cy="17" r="1.4"/>' +
      '<circle cx="11" cy="7" r="1.4"/><circle cx="20" cy="11" r="1.4"/>',
  ),
  /** 保存：磁盘。 */
  save: svg(
    '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v6h8V4"/><path d="M8 20v-6h8v6"/>',
  ),
  /** 管理：列表 + 操作点。 */
  manage: svg(
    '<path d="M4 6h10M4 12h10M4 18h7"/>' +
      '<circle cx="18" cy="6" r="1.4"/><circle cx="18" cy="12" r="1.4"/>',
  ),
  /** 列表：只读清单。 */
  list: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
}

/**
 * @param {{
 *   notify?: (message:string, kind?:string) => void,
 *   actions: {
 *     world:Function, top:Function, front:Function, right:Function, reset:Function,
 *     set:Function, save:Function, manage:Function, list:Function,
 *   },
 * }} options
 */
export function createGeoCPlaneCommands({ notify, actions }) {
  const report = typeof notify === 'function' ? notify : () => {}

  /** 与其它命令模块同一口径：失败原文 notify，成功由 action 自己提示。 */
  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const message =
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '切换工作平面失败。'
        report(message, 'error')
      }
      return result
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
      return { ok: false }
    }
  }

  function command(id, title, order, icon, action, hint) {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-cplane',
      groupLabel: '工作平面',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => true,
      disabledReason: () => '',
      run: () => run(action),
      ...(hint === undefined ? {} : { hint }),
    }
  }

  return [
    command(
      'cad3d.cplane.world',
      'World XY',
      700,
      'plane',
      () => actions.world(),
      '工作平面回到世界 XY（Z=0）；网格/拾取/捕捉都落在该平面上',
    ),
    command(
      'cad3d.cplane.top',
      'Top',
      710,
      'plane',
      () => actions.top(),
      '俯视工作平面（与 World XY 同向，状态栏显示 Top）',
    ),
    command(
      'cad3d.cplane.front',
      'Front',
      720,
      'plane',
      () => actions.front(),
      '前视工作平面：X 向右、Z 向上，法向 −Y',
    ),
    command(
      'cad3d.cplane.right',
      'Right',
      730,
      'plane',
      () => actions.right(),
      '右视工作平面：Y 向右、Z 向上，法向 +X',
    ),
    command(
      'cad3d.cplane.reset',
      '重置平面',
      740,
      'reset',
      () => actions.reset(),
      '恢复默认 World XY 工作平面（等价于点 World XY）',
    ),
    command(
      'cad3d.cplane.set',
      '设置工作平面…',
      750,
      'set',
      () => actions.set(),
      '三点（原点 / X 方向点 / Y 方向点）定义工作平面；空白处取当前平面交点，Esc 取消',
    ),
    command(
      'cad3d.cplane.save',
      '保存工作平面…',
      760,
      'save',
      () => actions.save(),
      '把当前工作平面命名保存到本机浏览器（localStorage）；重名先确认再覆盖',
    ),
    command(
      'cad3d.cplane.manage',
      '管理工作平面…',
      770,
      'manage',
      () => actions.manage(),
      '列出本机保存的工作平面，可加载到当前视口或删除',
    ),
    command(
      'cad3d.cplane.list',
      '工作平面列表',
      780,
      'list',
      () => actions.list(),
      '只读列出本机保存的工作平面名称与数量',
    ),
  ]
}
