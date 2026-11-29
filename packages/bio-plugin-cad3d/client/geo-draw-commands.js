/**
 * 交互式绘制命令描述符（P236）：`cad3d.draw.line` / `cad3d.draw.polyline`。
 *
 * 与 `geo-commands.js` 里的旧点选命令分开成文件，是为了让“点选已有点”和
 * “交互式取点”两套入口各自演进、互不改写：
 *  - 旧命令 `cad3d.geo.line` / `cad3d.geo.polyline` 保持原样（先建点再选点）；
 *  - 本文件的两条命令走 `createGeoDrawController`，不要求文档里已有点对象。
 *
 * 命令描述符仍是**纯数据**：`enabled` 只看会话快照，真正动作由 `index.js`
 * 注入（与功能区按钮、命令行执行共用同一个 `run`）。
 */

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const DRAW_LINE_ICON = svg(
  '<path d="M5 19L19 5"/><circle cx="5" cy="19" r="2"/>' +
    '<circle cx="19" cy="5" r="2"/><path d="M14 11l3-3M7 15l3-3"/>',
)

const DRAW_POLYLINE_ICON = svg(
  '<path d="M4 18l5-9 5 5 6-8"/><circle cx="4" cy="18" r="1.6"/>' +
    '<circle cx="9" cy="9" r="1.6"/><circle cx="14" cy="14" r="1.6"/>' +
    '<circle cx="20" cy="6" r="1.6"/><path d="M17 11l3-3M8 14l2 2"/>',
)

/**
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {(message:string, kind?:string) => void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{startDrawLine: Function, startDrawPolyline: Function}} options.actions
 */
export function createGeoDrawCommands({ getState, notify, refreshRibbon, actions } = {}) {
  const say = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const start = actions !== null && typeof actions === 'object' ? actions : {}

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const message =
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '交互式绘制失败。'
        say(message, 'error')
      }
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      say(message, 'error')
      return { ok: false, message }
    } finally {
      refresh()
    }
  }

  function command(id, title, order, icon, action, hint) {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-geo',
      groupLabel: '几何',
      order,
      size: 'small',
      icon,
      hint,
      enabled: () => {
        const state = getState?.()
        return state?.loaded === true && state?.busy !== true
      },
      disabledReason: () => {
        const state = getState?.()
        if (state?.loaded !== true) return '几何文档尚未加载。'
        if (state?.busy === true) return '正在执行其它几何操作，请稍候。'
        return ''
      },
      run: () => run(action),
    }
  }

  return [
    command(
      'cad3d.draw.line',
      '直线（绘制）',
      15,
      DRAW_LINE_ICON,
      () => start.startDrawLine?.(),
      '点击视口或输入坐标取两点；实时橡皮筋、捕捉、工作平面投影，生成坐标直写直线（一条 undo）',
    ),
    command(
      'cad3d.draw.polyline',
      '多段线（绘制）',
      16,
      DRAW_POLYLINE_ICON,
      () => start.startDrawPolyline?.(),
      '连续取点；Enter 结束 / Backspace 撤上一点 / C 闭合 / Esc 取消（零写入）',
    ),
  ]
}
