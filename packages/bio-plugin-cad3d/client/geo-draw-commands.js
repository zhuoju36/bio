/**
 * 交互式绘制命令描述符（P236/P267）：直线、多段线、点、圆、椭圆、弧、样条、
 * 控制点曲线。
 *
 * 与 `geo-commands.js` 里的旧点选命令分开成文件，是为了让“点选已有点”和
 * “交互式取点”两套入口各自演进、互不改写：
 *  - 旧命令（`cad3d.geo.line` / `cad3d.geo.polyline` / 先建点再选点）已从
 *    命令表与功能区移除，不再作为主入口；
 *  - 本文件的命令走 `createGeoDrawController`，不要求文档里已有点对象，
 *    创建的是 v4 坐标直写几何（一条 undo）。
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

const DRAW_POINT_ICON = svg(
  '<circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/>' +
    '<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>',
)

const DRAW_CIRCLE_ICON = svg(
  '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/>' +
    '<path d="M12 5v3M12 12h7"/>',
)

const DRAW_ARC_ICON = svg(
  '<path d="M4 17a9 9 0 0 1 16 0"/><circle cx="4" cy="17" r="1.8"/>' +
    '<circle cx="20" cy="17" r="1.8"/><circle cx="12" cy="8" r="1.4" fill="currentColor" stroke="none"/>',
)

const DRAW_ELLIPSE_ICON = svg(
  '<ellipse cx="12" cy="12" rx="8" ry="5"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/>' +
    '<path d="M4 12h3M20 12h-3"/>',
)

const DRAW_SPLINE_ICON = svg(
  '<path d="M3 17c3-9 5 3 9-3s5 4 9-1"/><circle cx="3" cy="17" r="1.5"/>' +
    '<circle cx="12" cy="14" r="1.5"/><circle cx="21" cy="13" r="1.5"/>',
)

const DRAW_NURBS_ICON = svg(
  '<path d="M3 18c3-10 6-10 9-6s6 4 9-6"/><circle cx="3" cy="18" r="1.4" fill="currentColor" stroke="none"/>' +
    '<circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none"/>' +
    '<circle cx="14" cy="12" r="1.4" fill="currentColor" stroke="none"/>' +
    '<circle cx="21" cy="6" r="1.4" fill="currentColor" stroke="none"/>',
)

/**
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {(message:string, kind?:string) => void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{
 *   startDrawLine?: Function,
 *   startDrawPolyline?: Function,
 *   startDrawPoint?: Function,
 *   startDrawCircle?: Function,
 *   startDrawArc?: Function,
 *   startDrawEllipse?: Function,
 *   startDrawSpline?: Function,
 *   startDrawNurbs?: Function,
 * }} options.actions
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
      '连续取点；每段实时预览，Enter 结束 / Backspace 撤上一点 / C 闭合 / Esc 取消（零写入）',
    ),
    command(
      'cad3d.geo.point',
      '点（绘制）',
      17,
      DRAW_POINT_ICON,
      () => start.startDrawPoint?.(),
      '单击视口或输入 x,y,z 放置点对象；实时预览、Esc 取消零写入、一条 undo',
    ),
    command(
      'cad3d.geo.circle',
      '圆（绘制）',
      18,
      DRAW_CIRCLE_ICON,
      () => start.startDrawCircle?.(),
      '点击/输入圆心，再点击/输入半径点；实时圆形预览、半径 = 两点平面距离（一条 undo）',
    ),
    command(
      'cad3d.geo.arc',
      '弧（绘制）',
      19,
      DRAW_ARC_ICON,
      () => start.startDrawArc?.(),
      '三点弧（起点/经过点/终点）或圆心起终点（C 切换）；实时预览、Esc 取消零写入',
    ),
    command(
      'cad3d.geo.ellipse',
      '椭圆（绘制）',
      20,
      DRAW_ELLIPSE_ICON,
      () => start.startDrawEllipse?.(),
      '点击/输入中心、长轴端点、短轴端点；半轴由三点距离确定（一条 undo）',
    ),
    command(
      'cad3d.geo.spline',
      '样条（绘制）',
      21,
      DRAW_SPLINE_ICON,
      () => start.startDrawSpline?.(),
      '连续指定拟合点；实时样条预览，Enter 结束 / Backspace 撤上一点 / Esc 取消',
    ),
    command(
      'cad3d.geo.nurbs',
      '控制点曲线（绘制）',
      22,
      DRAW_NURBS_ICON,
      () => start.startDrawNurbs?.(),
      '连续指定极点；实时 NURBS 预览，Enter 结束（次数按极点数自动 1–3）/ Esc 取消',
    ),
  ]
}
