/**
 * 几何命令表 + 点选（pick）控制器。
 *
 * 命令表是**纯描述符**：`enabled` / `disabledReason` 只看会话快照，验收脚本
 * 可以直接调用；真正的动作由 `index.js` 注入（对话框、拾取、HTTP）。
 *
 * 拾取模式（直线 / 多段线 / 矩形面 / 圆 / 弧 / 椭圆 / 样条 / 拉伸/旋转/放样/
 * 扫掠/补面）也在这里，因为它和命令的"可用性"共用同一套点数量规则：命令说
 * "至少需要 3 个点"，控制器就只接受点对象，并在点数不足时给出同一句话。视口
 * 只负责把点中的对象交给 {@link createGeoPickController}，不判断命令语义。
 *
 * 拾取规则：
 *  - 只接受 `kind === 'point'` 的命中，否则提示「请点选点对象」；
 *  - 多段线/样条连续点选，Enter / 双击结束（≥2 点），Esc 取消；
 *  - 直线/弧/矩形面达到点数立刻提交，服务端错误原文显示；
 *  - 圆/椭圆：点选 1 个点（圆心/中心）后**打开参数对话框**，由对话框发创建请求
 *    （半径/半轴是数值，不能靠点选给出）；
 *  - 放样/扫掠/四边补面：**分段点选**，进入下段/段间提示写「第 n/N 段…」，
 *    Esc 取消整条命令；最后一段结束时组装请求体（`build*Payload`）并提交；
 *  - 双击结束连续点选时，第二次点击会落在同一个点上——同一个末点重复出现时
 *    静默忽略，避免"双击结束"先弹一条重复点错误。
 */

import {
  GEO_CURVE_KINDS,
  GEO_KERNEL_CURVE_KINDS,
  GEO_KIND_LABELS,
  arcPrimitiveFromPoints,
  baseCurveKind,
  currentLayer,
  distance,
  effectiveGeoStyle,
  findLayer,
  findObject,
  formatNumber,
  formatVolume,
  layersOf,
} from './geo-model.js'
import { nurbsWeightsOf } from './geo-nurbs.js'
import { curveCreateSpec, curvePrimitive } from './geo-curve-primitive.js'
import { curveShapeIsClosed, curveShapeOf } from './geo-typed-curve.js'

/** 拾取模式 → 中文名（点数不足时拼进同一句话）。 */
const MODE_LABELS = Object.freeze({
  line: '直线',
  polyline: '多段线',
  surface: '矩形面',
  'extrude-surface': '拉伸面',
  'revolve-surface': '旋转面',
  'loft-surface': '放样面',
  'sweep-surface': '扫掠面',
  'patch-surface': '四边补面',
  circle: '圆',
  arc: '弧',
  ellipse: '椭圆',
  spline: '样条',
  nurbs: 'NURBS 曲线',
  // 注释/测量（P217）：都属于“按点引用创建/计算”，复用同一个拾取控制器。
  'annotation-dimension': '线性尺寸',
  'annotation-text': '文字',
  'annotation-leader': '引线',
  'annotation-level': '标高',
  'measure-distance': '距离',
  'measure-angle': '角度',
  'measure-area': '面积',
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
  nurbs: svg('<path d="M3 18c3-10 6-10 9-6s6 4 9-6"/><circle cx="3" cy="18" r="1.4" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none"/><circle cx="14" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="21" cy="6" r="1.4" fill="currentColor" stroke="none"/>'),
  'nurbs-weight': svg('<path d="M3 17c4-1 6-8 9-8s5 7 9 8"/><path d="M12 4v6M9 7l3 3 3-3"/><circle cx="12" cy="13" r="2" fill="currentColor" stroke="none"/>'),
  'nurbs-info': svg('<circle cx="12" cy="12" r="8"/><path d="M12 11v6M12 7.5v.5"/>'),
  'nurbs-knot-insert': svg('<path d="M3 18c3-9 6-9 9-5s6 4 9-6"/><path d="M12 2v6M9 5h6"/><circle cx="12" cy="13" r="1.6" fill="currentColor" stroke="none"/>'),
  'nurbs-knot-remove': svg('<path d="M3 18c3-9 6-9 9-5s6 4 9-6"/><path d="M9 5h6"/><circle cx="12" cy="13" r="1.6" fill="currentColor" stroke="none"/>'),
  move: svg('<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>'),
  surface: svg('<path d="M4 16l4-9 12 3-4 9-12-3z"/><path d="M8 7l12 3M4 16l12 3"/>'),
  extrude: svg('<path d="M4 15l4-8h9l-4 8H4z"/><path d="M8 7v8M17 7v8M4 15l3-2M17 7l-3 2"/>'),
  revolve: svg('<path d="M12 3v18"/><path d="M7 7c4-2 8-2 10 0M7 17c4 2 8 2 10 0"/><path d="M17 5l2 2-2 2M17 15l2 2-2 2"/>'),
  loft: svg('<path d="M4 8h8l4 3H8L4 8z"/><path d="M4 8v10h8v-7M12 8l4 3v10l-4-3M8 18l4 3 4-3"/>'),
  sweep: svg('<path d="M3 17c4-1 5-9 9-9s5 6 9 5"/><path d="M8 13l-2 4 4 1M16 8l3-1 1 4"/>'),
  patch: svg('<path d="M4 18c2-8 6-12 16-14"/><path d="M4 18c6 1 12 0 16-14"/><path d="M12 3v15"/>'),
  delete: svg('<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/><path d="M10 11v6M14 11v6"/>'),
  undo: svg('<path d="M9 7L4 12l5 5"/><path d="M4 12h9a6 6 0 0 1 0 12h-2"/>'),
  redo: svg('<path d="M15 7l5 5-5 5"/><path d="M20 12h-9a6 6 0 0 0 0 12h2"/>'),
  save: svg('<path d="M5 3h11l3 3v15H5V3z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>'),
  'save-as':
    svg('<path d="M5 3h11l3 3v15H5V3z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/><path d="M16.5 14.5l4 4M20.5 14.5l-4 4"/>'),
  open: svg('<path d="M3 7h7l2 2h9v11H3V7z"/><path d="M3 12h18"/>'),
  new: svg('<path d="M6 3h8l4 4v14H6V3z"/><path d="M14 3v4h4M12 11v6M9 14h6"/>'),
  // 3dm 交换：文件箭头向下=导入、向上=导出（与网格/STEP 的语义一致）。
  'import-3dm':
    svg('<path d="M6 3h8l4 4v7H6V3z"/><path d="M14 3v4h4"/><path d="M12 11v7M9 15l3 3 3-3"/><path d="M4 21h16"/>'),
  'export-3dm':
    svg('<path d="M6 3h8l4 4v7H6V3z"/><path d="M14 3v4h4"/><path d="M12 18v-7M9 14l3-3 3 3"/><path d="M4 21h16"/>'),
  // DXF 曲线交换（P294）：与 3dm 同一套文件箭头语义，虚线边框区分"曲线交换"。
  'import-dxf':
    svg('<path d="M4 3h9l4 4v7H4V3z" stroke-dasharray="3 2"/><path d="M13 3v4h4"/><path d="M10 11v7M7 15l3 3 3-3"/><path d="M3 21h15"/>'),
  'export-dxf':
    svg('<path d="M4 3h9l4 4v7H4V3z" stroke-dasharray="3 2"/><path d="M13 3v4h4"/><path d="M10 18v-7M7 14l3-3 3 3"/><path d="M3 21h15"/>'),
  // 脚本/AI（M8/P185）：`>_` 表示可执行脚本，星点表示 AI。
  script:
    svg('<path d="M9 7l-5 5 5 5"/><path d="M15 7l5 5-5 5"/><path d="M13 4l-2 16"/>'),
  ai:
    svg('<path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z"/><path d="M18 17l.8 2.2L21 20l-2.2.8L18 23l-.8-2.2L15 20l2.2-.8L18 17z"/>'),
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
  'curve-offset':
    svg('<path d="M5 19a10 10 0 0 1 14 0"/><path d="M2 19a13 13 0 0 1 20 0"/><path d="M12 6v3"/>'),
  'curve-trim':
    svg('<path d="M4 18c4-1 6-6 8-6s4 5 8 6"/><path d="M5 5l6 6M19 5l-6 6"/><circle cx="12" cy="13" r="1.4" fill="currentColor" stroke="none"/>'),
  'curve-split':
    svg('<path d="M4 18c4-1 6-6 8-6s4 5 8 6"/><path d="M12 4v6M9 8l3 3 3-3"/>'),
  'curve-intersect':
    svg('<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/><path d="M12 8.2v7.6"/>'),
  // P298：定数/定距等分（曲线 + 均分刻度点）。
  'curve-divide':
    svg('<path d="M3 18c4-1 7-8 9-8s5 7 9 8"/><circle cx="7" cy="14" r="1.4"/><circle cx="12" cy="11" r="1.4"/><circle cx="17" cy="14" r="1.4"/>'),
  // P298：延伸（曲线末端沿切线伸出虚线箭头）。
  'curve-extend':
    svg('<path d="M3 16c4-2 7-8 11-8"/><path d="M14 8l6-2" stroke-dasharray="3 2"/><path d="M18 3l3 2-2 3"/>'),
  // M2b 收尾：连接（两条线段在端点对接成一条折线）与投影（点落到曲线上）。
  join:
    svg('<path d="M3 17l6-9 4 5 4-6 4 7"/><circle cx="3" cy="17" r="1.6"/><circle cx="9" cy="8" r="1.6"/><circle cx="17" cy="7" r="1.6"/><circle cx="21" cy="14" r="1.6"/>'),
  'curve-project':
    svg('<path d="M4 19c5-1 8-7 16-11"/><circle cx="10" cy="5" r="2"/><path d="M10 7v7" stroke-dasharray="2 2"/><circle cx="10" cy="15" r="1.6" fill="currentColor" stroke="none"/>'),
  'mesh-import':
    svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/><path d="M12 3v4"/>'),
  'mesh-boolean':
    svg('<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/><path d="M12 8.2v7.6"/><path d="M3 20h18"/>'),
  'mesh-simplify':
    svg('<path d="M4 18L20 6M4 6l16 12"/><circle cx="4" cy="6" r="1.6"/><circle cx="20" cy="6" r="1.6"/><circle cx="4" cy="18" r="1.6"/><circle cx="20" cy="18" r="1.6"/><path d="M10 12h4"/>'),
  'mesh-remesh':
    svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/><path d="M8 4.8l8 9M16 4.8l-8 9"/>'),
  // P288：四边重网格（quad 格子 + 一个 n-gon 角点），与三角重建区分。
  'mesh-quadremesh':
    svg('<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4z"/><path d="M13 20l3.5-7L20 20h-7z"/><path d="M4 4l16 16" stroke-dasharray="2 2"/>'),
  'mesh-repair':
    svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M8 13l3 3 5-6"/>'),
  'mesh-measure':
    svg('<path d="M3 14l11-11 4 4-11 11H3v-4z"/><path d="M7 10l2 2M10 7l2 2M13 4l2 2"/>'),
  'mesh-export':
    svg('<path d="M12 3v12"/><path d="M8 11l4 4 4-4"/><path d="M4 17v3h16v-3"/>'),
  // P246/M1 编辑：焊接（两点并一）、拆分（一点分多）、清理（扫）、法向（箭头）、
  // 补洞（破面闭合）、边界（虚线圈）。
  'mesh-weld':
    svg('<path d="M4 12h5M15 12h5"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="12" r="2"/><path d="M11 5h2M11 19h2"/>'),
  'mesh-unweld':
    svg('<path d="M4 12h6M14 12h6"/><circle cx="10" cy="12" r="2"/><circle cx="14" cy="12" r="2"/><path d="M12 4v4M12 16v4"/>'),
  'mesh-cleanup':
    svg('<path d="M4 18l7-14 9 6"/><path d="M6 21h12"/><path d="M14 3l2 3M10 6l2 3"/>'),
  'mesh-normals':
    svg('<path d="M5 19L19 5"/><path d="M19 9V5h-4"/><path d="M9 19h.5M13 19h.5M17 19h.5"/>'),
  'mesh-fill-holes':
    svg('<path d="M4 6h16v12H4z"/><path d="M9 11h6v4H9z" stroke-dasharray="2 2"/><path d="M12 8v1M12 17v1"/>'),
  'mesh-boundary':
    svg('<path d="M5 7h14v10H5z" stroke-dasharray="3 2"/><path d="M5 17l3-3M19 7l-3 3"/><circle cx="5" cy="7" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="17" r="1.4" fill="currentColor" stroke="none"/>'),
  // P250/M3：分割（一刀两半）、修剪（保留一侧）、合并（两件并一件）、
  // 边线（虚线边界环）。
  'mesh-split':
    svg('<path d="M12 3v8M9 8l3 3 3-3"/><path d="M4 15h16" stroke-dasharray="3 2"/><path d="M7 15l-3 6M17 15l3 6"/>'),
  'mesh-trim':
    svg('<path d="M4 19c4-1 7-6 8-6s4 5 8 6"/><path d="M6 5l5 5M18 5l-5 5"/><path d="M13 13l4 6" stroke-dasharray="2 2"/>'),
  'mesh-join':
    svg('<path d="M3 7h6v10H3zM15 7h6v10h-6z"/><path d="M9 12h6M12 9l3 3-3 3"/>'),
  // P253/M5 分析/显示：曲率（色带曲面）、拔模（斜面带方向箭头）、边分析
  // （高亮边界）、统计（表格数字）、显示开关（眼睛+线框）。
  'mesh-curvature':
    svg('<path d="M3 15c4-1 6-6 9-6s5 5 9 6"/><path d="M3 19c4-1 6-5 9-5s5 4 9 5"/><path d="M3 11c4-1 6-4 9-4s5 3 9 4"/><circle cx="12" cy="9" r="1.4" fill="currentColor" stroke="none"/>'),
  'mesh-draft':
    svg('<path d="M5 19l7-12 7 12"/><path d="M12 3v5M9 6l3 3 3-3"/><path d="M7 17h10" stroke-dasharray="2 2"/>'),
  'mesh-analysis-edges':
    svg('<path d="M5 7h14v10H5z"/><path d="M5 7l3 3M19 7l-3 3M5 17l3-3M19 17l-3-3"/><path d="M5 7h14v10H5z" stroke-dasharray="3 2"/>'),
  'mesh-stats':
    svg('<path d="M4 4h16v16H4z"/><path d="M8 9h8M8 12h5M8 15h7"/><path d="M16 5v3M8 16v3"/>'),
  'mesh-display':
    svg('<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/><path d="M3 21L21 3" stroke-dasharray="3 2"/>'),
  'mesh-extract-edges':
    svg('<path d="M5 7h14v10H5z" stroke-dasharray="2 2"/><circle cx="5" cy="7" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="7" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="17" r="1.4" fill="currentColor" stroke="none"/><circle cx="5" cy="17" r="1.4" fill="currentColor" stroke="none"/>'),
  'mesh-extrude-face':
    svg('<path d="M5 14h10v6H5zM9 4h10v6H9z"/><path d="M5 14l4-4M15 14l4-4M15 20l4-4M19 4v6"/>'),
  'mesh-merge-faces':
    svg('<path d="M4 6h16v12H4z"/><path d="M12 6v12" stroke-dasharray="2 2"/><path d="M9 12h6"/>'),
  'mesh-explode':
    svg('<path d="M4 5h6v6H4zM14 13h6v6h-6z"/><path d="M11 11l3-3M14 8h-2.5M14 8v2.5"/>'),
  'mesh-split-face':
    svg('<path d="M4 5h16v14H4z"/><path d="M4 5l16 14"/><circle cx="4" cy="5" r="1.4" fill="currentColor" stroke="none"/><circle cx="20" cy="19" r="1.4" fill="currentColor" stroke="none"/>'),
  'mesh-loop-cut':
    svg('<path d="M4 5h16v14H4z"/><path d="M4 12h16" stroke-dasharray="3 2"/><circle cx="4" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="20" cy="12" r="1.4" fill="currentColor" stroke="none"/>'),
  'mesh-collapse-edge':
    svg('<path d="M4 6l8 6 8-6M4 18l8-6 8 6"/><circle cx="12" cy="12" r="2"/>'),
}

const POINT_COUNT_NEEDED = Object.freeze({
  line: 2,
  polyline: 2,
  surface: 3,
  'extrude-surface': 3,
  'revolve-surface': 3,
  // 剩余曲面（P172/M3 第二批）按"两段/两段/四段"的最小点数给门槛：
  // loft 两截面各 ≥3、sweep 轮廓 ≥3 + 路径 ≥2、patch 四条边界各 ≥2。
  'loft-surface': 6,
  'sweep-surface': 5,
  'patch-surface': 8,
  circle: 1,
  arc: 3,
  ellipse: 1,
  spline: 2,
  nurbs: 2,
  // 注释与只读测量：全部按点引用，点数门槛与功能区命令共用同一口径。
  'annotation-dimension': 2,
  'annotation-text': 1,
  'annotation-leader': 2,
  'annotation-level': 1,
  'measure-distance': 2,
  'measure-angle': 3,
  'measure-area': 3,
})

/**
 * 分段拾取规格（P172/M3 第二批）：每段一个点序列，段末 Enter/双击结束。
 *
 * v1 只做最小可用形态：loft 固定两截面；sweep 轮廓+路径；patch 恰好四条边界。
 * `minPoints` 与服务端校验、命令启用门槛保持同一口径。
 */
const SEGMENT_SPECS = Object.freeze({
  'loft-surface': {
    count: 2,
    minPoints: [3, 3],
    labels: ['第 1 个截面', '第 2 个截面'],
  },
  'sweep-surface': {
    count: 2,
    minPoints: [3, 2],
    labels: ['闭合轮廓', '路径'],
  },
  'patch-surface': {
    count: 4,
    minPoints: [2, 2, 2, 2],
    labels: ['第 1 条边界', '第 2 条边界', '第 3 条边界', '第 4 条边界'],
  },
})

function pointObjects(state) {
  const objects = state?.document?.objects
  if (!Array.isArray(objects)) return []
  return objects.filter((object) => object?.kind === 'point')
}

/** 点对象坐标（`[x,y,z]`，缺字段/非有限数时 undefined）。 */
function pointPositionOf(object) {
  const point = object?.point
  if (!Array.isArray(point) || point.length < 3) return undefined
  if (!point.slice(0, 3).every((value) => Number.isFinite(value))) return undefined
  return [point[0], point[1], point[2]]
}

/**
 * 找一个**坐标重合、尚未被本命令使用**的点。
 *
 * 为什么需要：patch 的相邻边界在坐标上必须相接，但文档不允许跨边界复用点 id，
 * 因此用户要在同一个角点建两个点。两点的屏幕位置完全重合，射线拾取永远只会返回
 * 其中一个；第二次点到同一个 id 时，这里换成同坐标的另一个未用点，patch 才能
 * 用鼠标完成（否则第二条边界一开始就报重复点）。loft 同理：两截面若重合，也应
 * 换用另一个点。
 *
 * 只换"已在前序段使用"的点；同一段内重复仍按重复点报错，避免双击被悄悄改成
 * 追加一个重合点。
 */
function findCoincidentUnusedPoint(state, id, used) {
  const document = state?.document
  const objects = Array.isArray(document?.objects) ? document.objects : []
  const anchor = pointPositionOf(objects.find((object) => object?.id === id))
  if (anchor === undefined) return null
  const tolerance =
    Number.isFinite(document?.tolerance) && document.tolerance > 0 ? document.tolerance : 1e-6
  for (const object of objects) {
    if (object?.kind !== 'point' || object.id === id || used.has(object.id)) continue
    const candidate = pointPositionOf(object)
    if (candidate === undefined) continue
    const style = effectiveGeoStyle(document, object)
    if (!style.visible || style.locked) continue
    if (distance(anchor, candidate) <= tolerance) return object.id
  }
  return null
}

/** 当前文档里**可点选**的点数量（隐藏/锁定层的点不参与，命令可用性与拾取提示共用）。 */
export function geoPointCount(state) {
  return pointObjects(state).filter((object) => {
    const style = effectiveGeoStyle(state?.document, object)
    return style.visible && !style.locked
  }).length
}

/**
 * 一段点引用（截面/轮廓/边界）的校验：非数组、空段、点数不足、段内重复。
 *
 * 纯函数、不抛异常：UI 和测试都直接调它，坏输入要返回可读原因而不是 TypeError。
 */
function readPointSegment(value, label, minimum) {
  if (!Array.isArray(value)) {
    return { ok: false, message: `${label}必须是点引用数组。` }
  }
  if (value.length === 0) {
    return { ok: false, message: `${label}不能为空。` }
  }
  if (value.length < minimum) {
    return { ok: false, message: `${label}至少需要 ${minimum} 个点（当前 ${value.length} 个）。` }
  }
  const ids = []
  const seen = new Set()
  for (const id of value) {
    if (typeof id !== 'string' || id === '') {
      return { ok: false, message: `${label}包含无效的点引用。` }
    }
    if (seen.has(id)) {
      return { ok: false, message: `${label}里点 ${id} 重复。` }
    }
    seen.add(id)
    ids.push(id)
  }
  return { ok: true, ids, seen }
}

/**
 * 放样面创建请求体：v1 固定两截面（文档/内核都支持更多，但 UI 先只做两段）。
 *
 * 服务端同一次 loft 内不允许点 id 跨截面复用（M3 不做共享边拓扑），这里先按同一
 * 口径拦下，避免发一条必然 400 的请求；两截面点数必须一致（按顺序一一对应）。
 *
 * @param {string[]} sectionA 第 1 个截面点 id
 * @param {string[]} sectionB 第 2 个截面点 id
 * @returns {{ok:true, payload:{kind:'loft-surface', sections:string[][]}} | {ok:false, message:string}}
 */
export function buildLoftPayload(sectionA, sectionB) {
  const first = readPointSegment(sectionA, '第 1 个截面', 3)
  if (!first.ok) return first
  const second = readPointSegment(sectionB, '第 2 个截面', 3)
  if (!second.ok) return second
  const reused = second.ids.find((id) => first.seen.has(id))
  if (reused !== undefined) {
    return {
      ok: false,
      message: `两个截面不能复用同一个点 ${reused}；请为第 2 个截面另建点。`,
    }
  }
  if (first.ids.length !== second.ids.length) {
    return {
      ok: false,
      message:
        `两个截面的点数必须一致（第 1 个 ${first.ids.length} 点，` +
        `第 2 个 ${second.ids.length} 点）。`,
    }
  }
  return { ok: true, payload: { kind: 'loft-surface', sections: [first.ids, second.ids] } }
}

/**
 * 扫掠面创建请求体：闭合轮廓（≥3）沿路径（≥2）扫出。
 *
 * 轮廓与路径各自去重，但**允许交叉复用**同一个点（服务端语义如此：两者是独立的
 * 点序列，没有拓扑含义），因此这里不查跨数组重复。
 *
 * @param {string[]} profile 轮廓点 id
 * @param {string[]} path 路径点 id
 * @returns {{ok:true, payload:{kind:'sweep-surface', profile:string[], path:string[]}} | {ok:false, message:string}}
 */
export function buildSweepPayload(profile, path) {
  const outline = readPointSegment(profile, '扫掠轮廓', 3)
  if (!outline.ok) return outline
  const spine = readPointSegment(path, '扫掠路径', 2)
  if (!spine.ok) return spine
  return {
    ok: true,
    payload: { kind: 'sweep-surface', profile: outline.ids, path: spine.ids },
  }
}

/**
 * 四边补面创建请求体：恰好 4 条边界折线，每条 ≥2 点。
 *
 * 服务端要求四条边界之间点 id 互不重复（M3 的 patch 不做修剪/共享边，相邻边界的
 * 共享角点要另建 point）。相邻边界在**坐标**上重合即可，填充由内核按容差闭合。
 *
 * @param {string[][]} boundaries 4 条边界的点 id
 * @returns {{ok:true, payload:{kind:'patch-surface', boundaries:string[][]}} | {ok:false, message:string}}
 */
export function buildPatchPayload(boundaries) {
  if (!Array.isArray(boundaries)) {
    return { ok: false, message: '四边补面需要 4 条边界折线（点引用数组的数组）。' }
  }
  if (boundaries.length !== 4) {
    return { ok: false, message: `四边补面需要恰好 4 条边界（当前 ${boundaries.length} 条）。` }
  }
  const used = new Set()
  const result = []
  for (let index = 0; index < boundaries.length; index += 1) {
    const segment = readPointSegment(boundaries[index], `第 ${index + 1} 条边界`, 2)
    if (!segment.ok) return segment
    const reused = segment.ids.find((id) => used.has(id))
    if (reused !== undefined) {
      return {
        ok: false,
        message: `第 ${index + 1} 条边界复用了已使用的点 ${reused}；请另建点。`,
      }
    }
    for (const id of segment.ids) used.add(id)
    result.push(segment.ids)
  }
  return { ok: true, payload: { kind: 'patch-surface', boundaries: result } }
}

/* ─────────────────────────── 网格命令（P176/M5b） ─────────────────────────── */

/** 网格布尔运算的展示名（对话框与提示共用一份，避免中英文两套口径）。 */
export const MESH_BOOLEAN_OP_OPTIONS = Object.freeze([
  { value: 'union', label: '并集 union' },
  { value: 'difference', label: '差集 difference（a − b）' },
  { value: 'intersection', label: '交集 intersection' },
])

/** 网格交换格式（与 `/api/mesh/export` 白名单一致）。 */
export const MESH_EXPORT_FORMATS = Object.freeze(['obj', 'stl', 'ply'])

/** 从 `select[data-geo-param="op"]` 的文本收窄成内核 op；非法值返回 undefined。 */
export function parseMeshBooleanOp(text) {
  if (typeof text !== 'string') return undefined
  return MESH_BOOLEAN_OP_OPTIONS.some((option) => option.value === text) ? text : undefined
}

/** 从导出格式选择框收窄；非法值返回 undefined。 */
export function parseMeshExportFormat(text) {
  if (typeof text !== 'string') return undefined
  return MESH_EXPORT_FORMATS.includes(text) ? text : undefined
}

/**
 * 减面比例文本 → 数字（0.05–0.95）。
 *
 * 对话框先用这一条拦下越界值（零请求）；内核 `simplify` 自己的范围是 (0,1]，
 * UI 收窄到 5%–95% 是因为低于 5% 的网格在建筑场景里没有可用性，高于 95% 又
 * 几乎没减。越界时返回 `{ok:false,message}` 让表单内联报错。
 */
export function parseMeshSimplifyRatio(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, message: '减面比例不能为空；请输入 0.05–0.95 之间的小数。' }
  }
  const value = Number(text.trim())
  if (!Number.isFinite(value)) {
    return { ok: false, message: `减面比例「${text.trim()}」不是有效数字。` }
  }
  if (value < 0.05 || value > 0.95) {
    return {
      ok: false,
      message: `减面比例必须在 0.05–0.95 之间（当前 ${value}）；0.5 表示三角数减半。`,
    }
  }
  return { ok: true, value }
}

/**
 * 重网格目标边长文本 → 数字或 `undefined`（自动）。
 *
 * 对话框约定：**0 或留空 = 自动**（内核缺省取输入网格的平均边长）；负值/
 * 非数字在客户端先拦下（零请求），错误文案说明怎么改。返回的数字单位是米。
 */
export function parseMeshRemeshTargetEdgeLength(text) {
  if (text === undefined || text === null) return { ok: true, value: undefined }
  if (typeof text !== 'string') {
    return { ok: false, message: `目标边长「${String(text)}」必须是数字（单位 m）。` }
  }
  const trimmed = text.trim()
  if (trimmed === '') return { ok: true, value: undefined }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `目标边长「${trimmed}」不是有效数字。` }
  }
  if (value === 0) return { ok: true, value: undefined }
  if (value < 0) {
    return {
      ok: false,
      message: `目标边长必须大于 0（当前 ${value}）；填 0 或留空表示按当前网格平均边长自动。`,
    }
  }
  return { ok: true, value }
}

/**
 * 重网格迭代次数文本 → 1–100 的整数。
 *
 * 与 `/api/mesh/remesh` 的 HTTP 校验同一范围；空值/小数/越界都在客户端先拦下。
 */
export function parseMeshRemeshIterations(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, message: '迭代次数不能为空；请输入 1–100 的整数。' }
  }
  const trimmed = text.trim()
  const value = Number(trimmed)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `迭代次数「${trimmed}」不是有效数字。` }
  }
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    return { ok: false, message: `迭代次数必须是 1–100 的整数（当前 ${value}）。` }
  }
  return { ok: true, value }
}

/**
 * 四边重网格目标边长文本 → 正数（**必填**，与三角重建的「0=自动」不同）。
 *
 * p288 的契约是 `targetEdgeLength`：没有目标边长就无法规划，所以这里不做
 * “留空=自动”，空值直接给出可读错误（零请求）。
 */
export function parseMeshQuadRemeshEdgeLength(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, message: '四边重网格需要目标边长（米，> 0）。' }
  }
  const trimmed = text.trim()
  const value = Number(trimmed)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `目标边长「${trimmed}」不是有效数字。` }
  }
  if (value <= 0) {
    return { ok: false, message: `目标边长必须大于 0（当前 ${value}）。` }
  }
  return { ok: true, value }
}

/**
 * 目标面数提示文本 → 正整数或 `undefined`（可留空）。
 *
 * 只用于与结果对照，不是合同：不参与规划，也不换算成边长。
 */
export function parseMeshQuadRemeshHint(text) {
  if (text === undefined || text === null) return { ok: true, value: undefined }
  if (typeof text !== 'string') {
    return { ok: false, message: `目标面数提示「${String(text)}」必须是整数。` }
  }
  const trimmed = text.trim()
  if (trimmed === '') return { ok: true, value: undefined }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `目标面数提示「${trimmed}」不是有效数字。` }
  }
  if (!Number.isInteger(value) || value < 1) {
    return { ok: false, message: `目标面数提示必须是 ≥1 的整数（当前 ${value}）。` }
  }
  return { ok: true, value }
}

/** 四边重网格成功提示（对话框与命令共用）：覆盖质量关键项，不堆整份报告。 */
export function formatMeshQuadRemeshNotice(result) {
  const after = Number.isFinite(result?.triangleCount)
    ? result.triangleCount
    : Number.isFinite(result?.info?.triangleCount)
      ? result.info.triangleCount
      : undefined
  const before = Number.isFinite(result?.beforeTriangleCount)
    ? result.beforeTriangleCount
    : undefined
  const quality = result?.quality ?? null
  const quad =
    Number.isFinite(quality?.quadCount) && Number.isFinite(quality?.faceCount)
      ? `四边 ${quality.quadCount}/${quality.faceCount}（${((quality.quadRatio ?? 0) * 100).toFixed(1)}%）`
      : ''
  const elapsed = Number.isFinite(quality?.elapsedMs)
    ? `，耗时 ${Math.round(quality.elapsedMs)} ms`
    : ''
  const edge = Number.isFinite(quality?.targetEdgeLength)
    ? `目标边长 ${Number(quality.targetEdgeLength.toFixed(4))} m`
    : ''
  const counts =
    before !== undefined && after !== undefined
      ? `三角 ${before} → ${after}`
      : after !== undefined
        ? `${after} 三角`
        : '完成'
  const warnings = Array.isArray(result?.warnings) ? result.warnings : []
  const warningText =
    warnings.length === 0 ? '' : `；质量提示 1/${warnings.length}：${warnings[0]}`
  return `四边重网格${edge === '' ? '' : `（${edge}`}${edge === '' ? '' : '）'}：${counts}${quad === '' ? '' : `；${quad}`}${elapsed}${warningText}`
}

/** 目标边长文案：0.250 → `0.25 m`（去掉无意义的尾零，与验收文案一致）。 */
function formatRemeshTarget(value) {
  return `${Number(value.toFixed(4))} m`
}

/**
 * 重网格成功提示（对话框 onSuccess 与测试共用一份文案）。
 *
 * 形如 `重网格 12 → 240 三角，目标 0.25 m，体积 0.998 m³`；有 warnings 时追加
 * `；警告 1/2：首条`。内核 HTTP 响应目前不带 warnings（只有纯函数有），所以
 * 这里按可选字段处理：没有就不编一条。
 */
export function formatMeshRemeshNotice(result) {
  const before = Number.isFinite(result?.beforeTriangleCount)
    ? result.beforeTriangleCount
    : undefined
  const after = Number.isFinite(result?.triangleCount)
    ? result.triangleCount
    : Number.isFinite(result?.info?.triangleCount)
      ? result.info.triangleCount
      : undefined
  const triangleText =
    before !== undefined && after !== undefined
      ? `${before} → ${after} 三角`
      : after !== undefined
        ? `${after} 三角`
        : '完成'
  const target =
    Number.isFinite(result?.targetEdgeLength) && result.targetEdgeLength > 0
      ? `目标 ${formatRemeshTarget(result.targetEdgeLength)}`
      : '目标 自动'
  const volume = Number.isFinite(result?.info?.volume)
    ? `，体积 ${formatVolume(result.info.volume)}`
    : ''
  const warnings = Array.isArray(result?.warnings)
    ? result.warnings.filter((entry) => typeof entry === 'string' && entry.trim() !== '')
    : []
  const warningText =
    warnings.length === 0 ? '' : `；警告 1/${warnings.length}：${warnings[0].trim()}`
  return `重网格 ${triangleText}，${target}${volume}${warningText}。`
}

/**
 * 网格布尔请求的文档对象校验：恰两个不同的网格对象。
 *
 * 内核布尔用的是 kernel meshId，不是文档 id；这里只校验**文档侧**的前置条件，
 * 真正的 meshId 由 `geo-mesh-session` 建/取。顺序由调用方按对象列表排好
 * （a = 列表里第一个），不在这一层重排，避免两处口径不同。
 */
export function buildMeshBooleanPayload(a, b, op) {
  if (typeof a !== 'string' || a === '') {
    return { ok: false, message: '网格布尔需要对象 a。' }
  }
  if (typeof b !== 'string' || b === '') {
    return { ok: false, message: '网格布尔需要对象 b。' }
  }
  if (a === b) return { ok: false, message: '网格布尔的 a 与 b 不能是同一个对象。' }
  const normalized = typeof op === 'string' ? op : 'union'
  if (!MESH_BOOLEAN_OP_OPTIONS.some((option) => option.value === normalized)) {
    return {
      ok: false,
      message: `未知的布尔运算「${String(op)}」；只支持 union / difference / intersection。`,
    }
  }
  return { ok: true, payload: { a, b, op: normalized } }
}

/** 选中对象里的网格（按选择顺序）。 */
export function selectedMeshObjects(state) {
  return selectedObjects(state).filter((object) => object?.kind === 'mesh')
}

/**
 * 选中网格按**文档对象列表顺序**返回（布尔的 a/b 语义："第一个/第二个"指列表顺序，
 * 不是用户 Ctrl 点选的先后）。只返回确实在文档里的网格；其它 id 忽略。
 */
export function selectedMeshesInDocumentOrder(state) {
  const ids = new Set(selectedObjectIds(state))
  const objects = state?.document?.objects
  if (!Array.isArray(objects)) return []
  return objects.filter((object) => object?.kind === 'mesh' && ids.has(object.id))
}

function meshStateReason(state) {
  if (state?.busy === true) return '正在执行几何操作，请稍候。'
  if (state?.loaded !== true) {
    if (typeof state?.lastError === 'string' && state.lastError !== '') return state.lastError
    return '几何文档尚未加载。'
  }
  return ''
}

/**
 * 网格命令为什么不可用；可用时返回 null。
 *
 * 「恰选 N 个网格」是布尔(2) / 减面、修复、测量、导出(1) 的共同门槛；返回的文案
 * 直接进 `disabledReason`，说明差在哪、怎么改，而不是泛泛的“不可用”。
 */
export function meshSelectionReason(state, required) {
  const base = meshStateReason(state)
  if (base !== '') return base
  const ids = selectedObjectIds(state)
  const objects = selectedObjects(state)
  if (ids.length !== required) {
    return ids.length === 0
      ? `先选中 ${required} 个网格。`
      : `需要恰好 ${required} 个网格（当前选中 ${ids.length} 个对象）。`
  }
  if (objects.length !== required) return '选中的对象已不存在，请重新选择。'
  for (const object of objects) {
    if (object.kind !== 'mesh') {
      return (
        `选中的 ${object.id} 是${GEO_KIND_LABELS[object.kind] ?? object.kind}，不是网格；` +
        '请只选网格。'
      )
    }
    if (!isEditableObject(state, object)) {
      return `选中的 ${object.id} 在锁定图层上，不能编辑。`
    }
  }
  return null
}

/** 闭合折线提示（曲线统一后是 nurbs-curve + polyline primitive）。 */
function isClosedPolylineObject(object) {
  const primitive = curvePrimitive(object)
  return primitive !== undefined && primitive.kind === 'polyline' && primitive.closed === true
}

/**
 * 修剪的选择门槛（M3/P250）：1 个网格 + 至多 1 条**闭合**多段线（边界模式用）。
 *
 * 只选网格 = 平面模式；网格 + 闭合多段线 = 可按边界修剪。其它组合给出具体原因，
 * 不让「修剪…」按钮在选错对象时无解释地灰掉。
 */
export function meshTrimSelectionReason(state) {
  const base = meshStateReason(state)
  if (base !== '') return base
  const objects = selectedObjects(state)
  if (objects.length === 0) return '先选中 1 个网格（按边界修剪时再选中 1 条闭合多段线）。'
  const meshes = []
  const boundaries = []
  for (const object of objects) {
    if (object?.kind === 'mesh') {
      meshes.push(object)
      if (!isEditableObject(state, object)) {
        return `选中的 ${object.id} 在锁定图层上，不能编辑。`
      }
      continue
    }
    if (isClosedPolylineObject(object)) {
      boundaries.push(object)
      continue
    }
    return (
      `选中的 ${object?.id ?? '对象'} 是${GEO_KIND_LABELS[object?.kind] ?? object?.kind}；` +
      '修剪只接受 1 个网格，或 1 个网格 + 1 条闭合多段线（边界）。'
    )
  }
  if (meshes.length !== 1) {
    return `修剪一次只处理 1 个网格（当前选中 ${meshes.length} 个网格）。`
  }
  if (boundaries.length > 1) {
    return `按边界修剪只能选 1 条闭合多段线（当前 ${boundaries.length} 条）。`
  }
  return null
}

/**
 * 合并的选择门槛（M3/P250）：≥2 个网格，不能混入非网格。
 *
 * Join 会把输入对象替换成一条合并结果（一条 undo），所以选择里出现点/线/曲面
 * 时必须明确拒绝，而不是悄悄只合并其中的网格。
 */
export function meshJoinSelectionReason(state) {
  const base = meshStateReason(state)
  if (base !== '') return base
  const objects = selectedObjects(state)
  if (objects.length < 2) {
    return `先选中至少 2 个网格（当前选中 ${objects.length} 个对象）。`
  }
  for (const object of objects) {
    if (object?.kind !== 'mesh') {
      return (
        `选中的 ${object?.id ?? '对象'} 是${GEO_KIND_LABELS[object?.kind] ?? object?.kind}，` +
        '不是网格；合并只接受网格。'
      )
    }
    if (!isEditableObject(state, object)) {
      return `选中的 ${object.id} 在锁定图层上，不能编辑。`
    }
  }
  return null
}

/**
 * 构造**网格命令表**（建模页「网格」组，P176/M5b）。
 *
 * 与几何/图层命令分开：网格命令只认 `kind:'mesh'` 的对象，数量门槛固定（布尔 2 个、
 * 其余 1 个），对话框与内核流程由 `index.js` 注入。既有 15 条几何命令与 6 条图层
 * 命令的 id/顺序都不动，验收脚本不受影响。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{
 *   importMesh: () => Promise<object>,
 *   booleanMeshes: () => Promise<object>,
 *   simplifyMesh: () => Promise<object>,
 *   remeshMesh: () => Promise<object>,
 *   repairMesh: () => Promise<object>,
 *   weldMesh: () => Promise<object>,
 *   unweldMesh: () => Promise<object>,
 *   cleanupMesh: () => Promise<object>,
 *   normalsMesh: () => Promise<object>,
 *   fillHolesMesh: () => Promise<object>,
 *   boundaryMesh: () => Promise<object>,
 *   measureMesh: () => Promise<object>,
 *   exportMesh: () => Promise<object>,
 * }} options.actions
 */
export function createGeoMeshCommands({ getState, notify, refreshRibbon, actions }) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '网格操作失败。',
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
    // C3：声明了 `selection` 的命令把“选几个网格”从 enabled() 移到选择阶段：
    // 无选择也可先启动，再由 awaitSelection 提示/拾取；动作内部仍会重新校验，
    // 因此不会把“按钮亮着”当成写入合法性依据。
    const selectInCommand = options.selection !== undefined
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-geo-mesh',
      groupLabel: '网格',
      order,
      size: options.size ?? 'small',
      // P302：命令保留（命令行/别名仍可用），功能区不渲染重复入口。
      ...(options.hidden === true ? { hidden: true } : {}),
      icon: ICONS[icon],
      enabled: () => {
        const state = getState()
        if (state?.busy === true || state?.loaded !== true) return false
        if (selectInCommand) return true
        if (typeof options.reason === 'function') return options.reason(state) === null
        return options.required === undefined
          ? true
          : meshSelectionReason(state, options.required) === null
      },
      disabledReason: () => {
        const state = getState()
        const base = meshStateReason(state)
        if (base !== '') return base
        if (selectInCommand) return ''
        if (typeof options.reason === 'function') return options.reason(state) ?? ''
        if (options.required === undefined) return ''
        return meshSelectionReason(state, options.required) ?? ''
      },
      run: () => run(action),
      ...(selectInCommand ? { selection: options.selection } : {}),
    }
  }

  /**
   * 网格布尔的**两组**选择计划（P254/C2）：第一组/第二组各恰 1 个网格、互斥，
   * 组顺序就是 a/b。预选 2 个网格时直接开对话框（预选优先）；无预选时先选
   * 第一组、Enter，再选第二组、Enter。C3 的其余网格命令仍是单步 meshSpec。
   */
  const MESH_BOOLEAN_SELECTION = Object.freeze([
    Object.freeze({
      label: '网格（第一组）',
      kinds: Object.freeze(['mesh']),
      min: 1,
      max: 1,
      action: '布尔',
    }),
    Object.freeze({
      label: '网格（第二组）',
      kinds: Object.freeze(['mesh']),
      min: 1,
      max: 1,
      action: '布尔',
    }),
  ])

  /**
   * 网格对象选择元数据（C3）：`min/max` 个 `kind:'mesh'`。
   *
   * `max=0` 表示不限上限（对应 normalizeSelectionSpec 的 Infinity 语义），
   * 供合并等“至少 2 个”的命令使用。
   */
  function meshSpec(action, min = 1, max = 1) {
    return {
      label: '网格',
      kinds: ['mesh'],
      min,
      ...(max === 0 ? {} : { max }),
      action,
    }
  }

  return [
    command('cad3d.geo.mesh-import', '导入网格…', 300, 'mesh-import', () =>
      actions.importMesh(),
    {
      hint: '选择 .obj / .stl / .ply 文件，导入为网格文档对象并自动选中',
    }),
    command('cad3d.geo.mesh-boolean', '网格布尔…', 310, 'mesh-boolean', () =>
      actions.booleanMeshes(),
    {
      selection: MESH_BOOLEAN_SELECTION,
      hint:
        '选第一组/第二组各 1 个网格（或预选 2 个），选并集/差集/交集；' +
        'a = 第一组、b = 第二组，输入对象保留',
    }),
    command('cad3d.geo.mesh-split', '分割网格…', 311, 'mesh-split', () =>
      actions.splitMesh(),
    {
      selection: meshSpec('分割', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），按当前工作平面（+偏移）切成两份；先预览，应用后一条 undo',
    }),
    command('cad3d.geo.mesh-trim', '修剪网格…', 312, 'mesh-trim', () =>
      actions.trimMesh(),
    {
      selection: {
        label: '网格或闭合多段线',
        min: 1,
        max: 2,
        action: '修剪',
        check: (state, object) => {
          if (object?.kind === 'mesh') return null
          if (isClosedPolylineObject(object)) return null
          return (
            `选中的 ${object?.id ?? '对象'} 不是网格或闭合多段线；` +
            '修剪只接受 1 个网格，或 1 个网格 + 1 条闭合多段线（边界）。'
          )
        },
      },
      hint:
        '1 个网格：按当前工作平面保留一侧；再加 1 条闭合多段线：按边界修剪。' +
        '无选择时先进入选择；先预览，确认后一条 undo',
    }),
    command('cad3d.geo.mesh-join', '合并网格…', 313, 'mesh-join', () =>
      actions.joinMeshes(),
    {
      selection: meshSpec('合并', 2, 0),
      hint: '选中 ≥2 个网格（无选择时进入选择），焊接重合顶点后合成 1 个网格（一条 undo，输入被替换）',
    }),
    command('cad3d.geo.mesh-extrude-face', '挤出面', 314, 'mesh-extrude-face', () =>
      actions.extrudePolyMeshFaces(),
    {
      selection: {
        ...meshSpec('挤出面', 1, 1),
        subObjects: {
          kinds: ['mesh-face'],
          min: 1,
          required: true,
          label: '多边形面',
          action: '挤出',
        },
      },
      hint: '在网格上选中 1 个或多个多边形面并沿平均法向挤出四边侧壁（一条 undo）',
    }),
    command('cad3d.geo.mesh-merge-faces', '合并面', 315, 'mesh-merge-faces', () =>
      actions.mergePolyMeshFaces(),
    {
      selection: {
        ...meshSpec('合并面', 1, 1),
        subObjects: {
          kinds: ['mesh-face'],
          min: 2,
          required: true,
          label: '多边形面',
          action: '合并',
        },
      },
      hint: '在同一网格上选中至少 2 个相连多边形面合并为单一多边形（一条 undo）',
    }),
    command('cad3d.geo.mesh-explode', '炸开网格', 316, 'mesh-explode', () =>
      actions.explodePolyMesh(),
    {
      selection: meshSpec('炸开', 1, 1),
      hint: '恰选 1 个网格，按连通壳或拆痕边界拆分为独立网格对象（一条 undo）',
    }),
    command('cad3d.geo.mesh-split-face', '劈面', 317, 'mesh-split-face', () =>
      actions.splitPolyMeshFace(),
    {
      selection: {
        ...meshSpec('劈面', 1, 1),
        subObjects: {
          kinds: ['mesh-face'],
          min: 1,
          max: 1,
          required: true,
          label: '多边形面',
          action: '劈面',
        },
      },
      hint: '选中 1 个四边/多边形面，沿对角或选定两顶点连线将其劈开并自动维护邻边不产生 T-junction（一条 undo）',
    }),
    command('cad3d.geo.mesh-loop-cut', '环切边', 318, 'mesh-loop-cut', () =>
      actions.loopCutPolyMesh(),
    {
      selection: {
        ...meshSpec('环切边', 1, 1),
        subObjects: {
          kinds: ['mesh-edge'],
          min: 1,
          max: 1,
          required: true,
          label: '网格边',
          action: '环切',
        },
      },
      hint: '选中 1 条四边环上的网格边，沿对边插入一圈环切边并在端面自动连边（一条 undo）',
    }),
    command('cad3d.geo.mesh-collapse-edge', '坍缩边', 319, 'mesh-collapse-edge', () =>
      actions.collapseEdgePolyMesh(),
    {
      selection: {
        ...meshSpec('坍缩边', 1, 1),
        subObjects: {
          kinds: ['mesh-edge'],
          min: 1,
          max: 1,
          required: true,
          label: '网格边',
          action: '坍缩',
        },
      },
      hint: '选中 1 条网格边执行 Link Condition 安全的边坍缩（一条 undo）',
    }),
    command('cad3d.geo.mesh-simplify', '减面…', 320, 'mesh-simplify', () =>
      actions.simplifyMesh(),
    {
      selection: meshSpec('减面', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），把三角数减到 5%–95%（一条撤销，替换原对象）',
    }),
    command('cad3d.geo.mesh-remesh', '重网格…', 325, 'mesh-remesh', () =>
      actions.remeshMesh(),
    {
      selection: meshSpec('重网格', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），按目标边长重新均匀三角化（一条撤销，替换原对象）',
    }),
    command('cad3d.geo.mesh-quadremesh', '四边重网格…', 326, 'mesh-quadremesh', () =>
      actions.quadRemeshMesh(),
    {
      selection: meshSpec('四边重网格', 1, 1),
      hint:
        '恰选 1 个网格（无选择时进入选择），按目标边长做 quad-dominant 重网格；' +
        '先预览质量报告，应用后一条 undo（替换原对象，保留四边拓扑元数据）',
    }),
    command('cad3d.geo.mesh-repair', '修复网格', 330, 'mesh-repair', () =>
      actions.repairMesh(),
    {
      selection: meshSpec('修复', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），内核焊接重复顶点/删退化三角/统一朝向；有变化才更新文档',
    }),
    command('cad3d.geo.mesh-weld', '焊接网格…', 331, 'mesh-weld', () =>
      actions.weldMesh(),
    {
      selection: meshSpec('焊接', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），按角度合并重合顶点（先预览，确认后一条 undo）',
    }),
    command('cad3d.geo.mesh-unweld', '拆分网格…', 332, 'mesh-unweld', () =>
      actions.unweldMesh(),
    {
      // C3：同时接受“1 个网格”或“网格边子对象”。选边后命令直接按选中边拆分，
      // 动作层用 `meshEditSelectedEdges()` 读同一份子选择。
      selection: {
        ...meshSpec('拆分', 1, 1),
        subObjects: {
          kinds: ['mesh-edge'],
          min: 1,
          required: true,
          label: '网格边',
          action: '拆分',
        },
      },
      hint: '恰选 1 个网格，或点提示行「边」后在网格上选边（按选中边拆分）；先预览，确认后一条 undo',
    }),
    command('cad3d.geo.mesh-cleanup', '清理网格', 333, 'mesh-cleanup', () =>
      actions.cleanupMesh(),
    {
      selection: meshSpec('清理', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），删除退化/重复三角形与孤立顶点（先预览，确认后一条 undo）',
    }),
    command('cad3d.geo.mesh-normals', '网格法向…', 334, 'mesh-normals', () =>
      actions.normalsMesh(),
    {
      selection: meshSpec('翻转法向', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），统一朝向或整体翻转法向（先预览，确认后一条 undo）',
    }),
    command('cad3d.geo.mesh-fill-holes', '补洞…', 335, 'mesh-fill-holes', () =>
      actions.fillHolesMesh(),
    {
      selection: meshSpec('补洞', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），用中心扇形补小边界环（先预览，确认后一条 undo）',
    }),
    command('cad3d.geo.mesh-boundary', '提取边界', 336, 'mesh-boundary', () =>
      actions.boundaryMesh(),
    {
      selection: meshSpec('提取边界', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），只读提取边界边/边界环并在视口高亮（不改几何）',
    }),
    command('cad3d.geo.mesh-extract-edges', '提取边线', 337, 'mesh-extract-edges', () =>
      actions.extractMeshEdges(),
    {
      selection: meshSpec('提取边线', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），提边界环/折痕特征线并创建多段线对象（一条 undo）',
    }),
    command('cad3d.geo.mesh-measure', '测量网格', 340, 'mesh-measure', () =>
      actions.measureMesh(),
    {
      selection: meshSpec('测量', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），内核报告体积/面积/三角数/是否流形',
    }),
    // P253/M5：只读分析/显示入口。分析不写文档、不占 undo；display 只影响显示。
    command('cad3d.geo.mesh-curvature', '曲率分析', 341, 'mesh-curvature', () =>
      actions.analyzeCurvature(),
    {
      selection: meshSpec('分析', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），按高斯曲率着色（离散近似，只读）；再点一次可切平均曲率',
    }),
    command('cad3d.geo.mesh-draft', '拔模角', 342, 'mesh-draft', () =>
      actions.analyzeDraft(),
    {
      selection: meshSpec('分析', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），按 +Z 拉拔方向给三角面上色（红=倒扣、绿=可脱模，只读）',
    }),
    command('cad3d.geo.mesh-analysis-edges', '边界/非流形边', 343, 'mesh-analysis-edges', () =>
      actions.analyzeEdges(),
    {
      selection: meshSpec('分析', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），在视口同时高亮边界边（黄）与非流形边（红），只读',
    }),
    command('cad3d.geo.mesh-stats', '网格统计', 344, 'mesh-stats', () =>
      actions.analyzeStats(),
    {
      selection: meshSpec('统计', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），报告体积/面积/质心/惯性矩（密度 1），只读不写文档',
    }),
    command('cad3d.geo.mesh-display', '网格显示…', 345, 'mesh-display', () =>
      actions.showMeshDisplay(),
    {
      hint: '网格显示开关：法向 / 背面 / 线框 / 平滑着色（只读，不影响文档）',
    }),
    command('cad3d.geo.mesh-export', '导出网格…', 350, 'mesh-export', () =>
      actions.exportMesh(),
    {
      selection: meshSpec('导出', 1, 1),
      hint: '恰选 1 个网格（无选择时进入选择），导出 OBJ / STL / PLY（文件名用内核返回名）',
    }),
  ]
}

/** 当前选中的对象定义；没有选择/对象不存在时 undefined。 */
export function selectedObject(state) {
  const id = state?.selectedId
  if (typeof id !== 'string' || id === '') return undefined
  return findObject(state?.document, id)
}

/** 当前全部选中的对象 id（多选；旧快照没有 selectedIds 时退回单选的 selectedId）。 */
export function selectedObjectIds(state) {
  if (Array.isArray(state?.selectedIds) && state.selectedIds.length > 0) {
    return state.selectedIds.filter((id) => typeof id === 'string' && id !== '')
  }
  const id = state?.selectedId
  return typeof id === 'string' && id !== '' ? [id] : []
}

/** 当前全部选中的对象定义（按选择顺序；找不到的 id 跳过）。 */
export function selectedObjects(state) {
  const document = state?.document
  if (!Array.isArray(document?.objects)) return []
  const result = []
  for (const id of selectedObjectIds(state)) {
    const object = findObject(document, id)
    if (object !== undefined) result.push(object)
  }
  return result
}

/** 对象是否可编辑：ByLayer 可见且未锁定（锁定层/对象不允许移动/删除）。 */
export function isEditableObject(state, object) {
  if (object === undefined || object === null) return false
  const style = effectiveGeoStyle(state?.document, object)
  return style.visible && !style.locked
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
 * 曲线编辑命令为什么不可用；可用时返回 null。
 *
 * 「恰好 N 条曲线」是三条命令（偏移/修剪/分割）与求交共同的启用条件，差异只在
 * `mode` 给出的**可内核化**门槛：
 *  - offset：内核 offset 只支持圆/弧/椭圆，样条/直线/折线即使文档层能存也会 422；
 *  - trim/split：内核支持圆/弧/椭圆/样条（trimmed/offset 链回溯到 base 判断）；
 *  - intersect：两条都必须是内核可建曲线的 kind。
 *
 * 返回的文案直接进 `disabledReason`，解释“差在哪、怎么改”，不是泛泛的“不可用”。
 */
export function curveEditUnavailableReason(state, required, mode) {
  const ids = selectedObjectIds(state)
  const objects = selectedObjects(state)
  if (ids.length !== required) {
    return ids.length === 0
      ? `先选中 ${required} 条曲线。`
      : `需要恰好 ${required} 条曲线（当前选中 ${ids.length} 个对象）。`
  }
  if (objects.length !== required) return '选中的对象已不存在，请重新选择。'
  for (const object of objects) {
    if (!GEO_CURVE_KINDS.includes(object.kind)) {
      return `选中的 ${object.id} 是${GEO_KIND_LABELS[object.kind] ?? object.kind}，不是曲线；请只选曲线。`
    }
    if (!isEditableObject(state, object)) {
      return `选中的 ${object.id} 在锁定图层上，不能编辑。`
    }
  }
  if (mode === 'offset') {
    for (const object of objects) {
      const baseKind = baseCurveKind(state.document, object)
      // 曲线统一后 baseCurveKind 返回提示种类（圆/弧/椭圆/…)或 'nurbs'。
      if (baseKind !== 'circle' && baseKind !== 'arc' && baseKind !== 'ellipse') {
        return (
          `曲线 ${object.id} 的基础曲线是${baseKind === 'nurbs' ? '自由 NURBS' : baseKind}，` +
          '不能偏移（内核 offset 只支持圆/弧/椭圆）。'
        )
      }
    }
  }
  return null
}

/** 选中对象里的曲线（按选择顺序），供命令/对话框取源对象。 */
export function selectedCurveObjects(state) {
  return selectedObjects(state).filter((object) => GEO_CURVE_KINDS.includes(object.kind))
}

/** 分割参数文本：「0.25,0.5」→ 升序去重后的内部分割点；不可解析时给可改文案。 */
export function parseSplitParameters(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, message: '分割参数不能为空；请填逗号分隔的归一化参数，例如 0.25,0.5。' }
  }
  const raw = text.split(',').map((part) => part.trim())
  const values = []
  for (const part of raw) {
    if (part === '') {
      return { ok: false, message: '分割参数里有空项；请用逗号分隔，例如 0.25,0.5。' }
    }
    const value = Number(part)
    if (!Number.isFinite(value)) {
      return { ok: false, message: `分割参数「${part}」不是有效数字。` }
    }
    if (!(value > 0 && value < 1)) {
      return {
        ok: false,
        message: `分割参数必须在 (0,1) 内（0 与 1 是曲线端点），当前 ${part}。`,
      }
    }
    values.push(value)
  }
  const parameters = []
  for (const value of values) {
    if (!parameters.includes(value)) parameters.push(value)
  }
  for (let index = 1; index < parameters.length; index += 1) {
    if (!(parameters[index] > parameters[index - 1])) {
      return {
        ok: false,
        message:
          '分割参数必须按升序给出（重复值会去重）；' +
          `当前第 ${index + 1} 个 ${parameters[index]} 不大于前一个 ${parameters[index - 1]}。`,
      }
    }
  }
  return { ok: true, parameters }
}

/**
 * 分割曲线 → N+1 个 trimmed-curve 创建 spec（区间首尾相接，覆盖 [0,1]）。
 *
 * 批量创建由调用方走 `POST /api/geo/objects/batch`：一次提交 = 一条 undo，
 * 成功后选中第一段。
 */
export function buildSplitPayloads(sourceId, parameters) {
  if (typeof sourceId !== 'string' || sourceId === '') {
    return { ok: false, message: '分割曲线需要源曲线 id。' }
  }
  if (!Array.isArray(parameters) || parameters.length === 0) {
    return { ok: false, message: '分割曲线至少需要 1 个内部分割点（切 2 段）。' }
  }
  const values = []
  for (const value of parameters) {
    if (!Number.isFinite(value) || !(value > 0 && value < 1)) {
      return {
        ok: false,
        message: `分割参数必须在 (0,1) 内，当前 ${String(value)}。`,
      }
    }
    if (!values.includes(value)) values.push(value)
  }
  values.sort((a, b) => a - b)
  const boundaries = [0, ...values, 1]
  const payloads = []
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    payloads.push({
      kind: 'trimmed-curve',
      source: sourceId,
      start: boundaries[index],
      end: boundaries[index + 1],
    })
  }
  return { ok: true, payloads }
}

/** 坐标按 1e-6 取整（交点去重口径）；避免 -0 进入序列化。 */
function roundPointCoordinate(value) {
  const rounded = Math.round(value * 1e6) / 1e6
  return rounded === 0 ? 0 : rounded
}

/**
 * 内核交点 → 批量 point 创建 spec：round 到 1e-6 后按坐标去重。
 *
 * 去重只合并“同一位置”的交点（两条曲线在容差内重复报告），不跨不同位置合并。
 * 无交点时返回空数组，命令据此提示「没有交点」且不写文档。
 */
export function buildIntersectionPointPayloads(intersections) {
  if (!Array.isArray(intersections)) return { ok: true, payloads: [] }
  const payloads = []
  const seen = new Set()
  for (const intersection of intersections) {
    const point = intersection?.point
    if (!Array.isArray(point) || point.length < 3) continue
    const coordinates = point.slice(0, 3).map((value) => Number(value))
    if (!coordinates.every((value) => Number.isFinite(value))) continue
    const rounded = coordinates.map(roundPointCoordinate)
    const key = rounded.join(',')
    if (seen.has(key)) continue
    seen.add(key)
    payloads.push({ kind: 'point', point: rounded })
  }
  return { ok: true, payloads }
}

/* ─────────────────── 点到曲线投影（P190/M2b 收尾） ─────────────────── */

/**
 * 投影点与已有点的判重容差（米）。
 *
 * 任务口径是“严格小于 1e-6 视为同一点”：视觉/文档容差在这个量级，等于容差
 * 仍算两个点，避免把刚好处在边界上的两个点静默合并。
 */
export const PROJECT_COINCIDENCE_TOLERANCE = 1e-6

/** 连接端点判合容差（米）：距离 **≤** 1e-6 视为同一端点（任务口径）。 */
export const JOIN_TOLERANCE = 1e-6

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 三个有限数字的坐标；形状不合法返回 null（坏文档不能抛异常）。 */
function finiteVec3(value) {
  if (!Array.isArray(value) || value.length < 3) return null
  const coordinates = []
  for (let index = 0; index < 3; index += 1) {
    const component = value[index]
    if (typeof component !== 'number' || !Number.isFinite(component)) return null
    coordinates.push(component)
  }
  return coordinates
}

function formatPoint(coordinates) {
  return `[${coordinates.map((component) => formatNumber(component)).join(', ')}]`
}

/**
 * 投影命令的目标：恰好 1 个点 + 1 条内核可建曲线。
 *
 * 返回 `{ok:true, point, curve}` 或 `{ok:false, message}`；命令的 enabled 与
 * 动作共用这一份判定，避免“按钮能点但点了报另一个错”。line/polyline 在
 * `curve-spec` 里就解不出内核曲线，所以这里提前禁用并说明原因。
 */
export function projectToCurveTarget(state) {
  const ids = selectedObjectIds(state)
  const objects = selectedObjects(state)
  if (ids.length !== 2) {
    return {
      ok: false,
      message:
        ids.length === 0
          ? '先选中 1 个点和 1 条曲线。'
          : `需要恰好 2 个对象：1 个点 + 1 条曲线（当前选中 ${ids.length} 个对象）。`,
    }
  }
  if (objects.length !== 2) {
    return { ok: false, message: '选中的对象已不存在，请重新选择。' }
  }
  const points = objects.filter((object) => object.kind === 'point')
  const curves = objects.filter((object) => GEO_CURVE_KINDS.includes(object.kind))
  if (points.length === 0) {
    const other = objects[0]
    return {
      ok: false,
      message:
        `选中的 ${other.id} 是${GEO_KIND_LABELS[other.kind] ?? other.kind}，不是点；` +
        '投影需要 1 个点对象作为待投影点。',
    }
  }
  if (curves.length === 0) {
    if (points.length === 2) {
      return { ok: false, message: '需要 1 个点 + 1 条曲线；当前选中了 2 个点。' }
    }
    const other = objects.find((object) => object.kind !== 'point')
    return {
      ok: false,
      message:
        `选中的 ${other.id} 是${GEO_KIND_LABELS[other.kind] ?? other.kind}，不是曲线；` +
        '投影需要 1 条曲线。',
    }
  }
  const point = points[0]
  const curve = curves[0]
  for (const object of [point, curve]) {
    if (!isEditableObject(state, object)) {
      return { ok: false, message: `选中的 ${object.id} 在锁定图层上，不能编辑。` }
    }
  }
  if (!GEO_KERNEL_CURVE_KINDS.includes(curve.kind)) {
    return {
      ok: false,
      message:
        `选中的 ${curve.id} 是${GEO_KIND_LABELS[curve.kind] ?? curve.kind}：` +
        'M2b 内核没有精确直线/折线曲线，不能投影；' +
        '请改用圆/弧/椭圆/样条/NURBS 曲线（或它们的修剪/偏移结果）。',
    }
  }
  return { ok: true, point, curve }
}

/** 投影命令为什么不可用；可用时返回 null（文案直接进 disabledReason）。 */
export function projectToCurveUnavailableReason(state) {
  const target = projectToCurveTarget(state)
  return target.ok ? null : target.message
}

/**
 * 权重编辑的目标：**恰好 1 条 NURBS 曲线 + 1 个该曲线的极点**。
 *
 * 也接受“只选中一个极点”的路径：在文档里反向找引用它的 NURBS 曲线，恰好
 * 1 条时直接可用；属于多条曲线时必须同时选中目标曲线（否则不知道该改谁）。
 *
 * 返回 `{ok:true, curve, point, pointIndex, weight, rational}` 或
 * `{ok:false, message}`；命令的 enabled 与动作共用同一份判定。
 */
export function nurbsWeightTarget(state) {
  if (state?.loaded !== true) return { ok: false, message: '几何文档尚未加载。' }
  const ids = selectedObjectIds(state)
  const objects = selectedObjects(state)
  if (objects.length !== ids.length) {
    return { ok: false, message: '选中的对象已不存在，请重新选择。' }
  }
  const controlPointSelection = state.controlPointSelection ?? null
  if (objects.length === 0) {
    return { ok: false, message: '先选中 1 条 NURBS 曲线和它的 1 个极点。' }
  }
  let curve = null
  let point = null
  for (const object of objects) {
    if (object.kind === 'nurbs-curve') {
      if (curve !== null) return { ok: false, message: '权重编辑只支持 1 条 NURBS 曲线。' }
      curve = object
      continue
    }
    if (object.kind === 'point') {
      if (point !== null) return { ok: false, message: '权重编辑只支持 1 个极点。' }
      point = object
      continue
    }
    return {
      ok: false,
      message:
        `选中的 ${object.id} 是${GEO_KIND_LABELS[object.kind] ?? object.kind}；` +
        '权重编辑需要 1 条 NURBS 曲线 + 1 个极点。',
    }
  }
  // v3 曲线：控制点是虚拟的，选中态给的是“第几个极点”，不是 point id。
  if (controlPointSelection !== null && typeof controlPointSelection.curveId === 'string') {
    const targetCurve =
      curve !== null && curve.id === controlPointSelection.curveId
        ? curve
        : (Array.isArray(state.document?.objects) ? state.document.objects : []).find(
            (object) => object?.id === controlPointSelection.curveId,
          )
    if (targetCurve === undefined || targetCurve.kind !== 'nurbs-curve') {
      return { ok: false, message: '选中的控制点不属于 NURBS 曲线。' }
    }
    if (curve !== null && curve.id !== targetCurve.id) {
      return { ok: false, message: '权重编辑只支持 1 条 NURBS 曲线。' }
    }
    const controlPoints = Array.isArray(targetCurve.controlPoints)
      ? targetCurve.controlPoints
      : []
    const pointIndex = controlPointSelection.pointIndex
    if (
      !Number.isInteger(pointIndex) ||
      pointIndex < 0 ||
      pointIndex >= controlPoints.length
    ) {
      return { ok: false, message: '选中的控制点已不存在，请重新选择。' }
    }
    if (!isEditableObject(state, targetCurve)) {
      return { ok: false, message: '选中的曲线在锁定图层上，不能编辑权重。' }
    }
    const weights = nurbsWeightsOf(targetCurve, controlPoints.length)
    return {
      ok: true,
      curve: targetCurve,
      point: null,
      pointIndex,
      controlPointSelection: { ...controlPointSelection },
      rational: weights !== undefined,
      weight: weights?.[pointIndex] ?? 1,
    }
  }
  if (curve === null) {
    if (point === null) return { ok: false, message: '先选中 1 条 NURBS 曲线和它的 1 个极点。' }
    // 只选了极点：旧文档按点引用反查；v3 曲线按坐标匹配（曲线不再引用点）。
    const pointCoordinates = Array.isArray(point.point) ? point.point : null
    const match = (object) => {
      if (object?.kind !== 'nurbs-curve' || !Array.isArray(object.controlPoints)) return false
      if (object.controlPoints.includes(point.id)) return true
      if (pointCoordinates === null) return false
      return object.controlPoints.some(
        (entry) =>
          Array.isArray(entry) &&
          Math.hypot(
            entry[0] - pointCoordinates[0],
            entry[1] - pointCoordinates[1],
            entry[2] - pointCoordinates[2],
          ) <= 1e-9,
      )
    }
    const candidates = (Array.isArray(state.document?.objects) ? state.document.objects : []).filter(
      match,
    )
    if (candidates.length === 0) {
      return { ok: false, message: `点 ${point.id} 不是任何 NURBS 曲线的极点。` }
    }
    if (candidates.length > 1) {
      return {
        ok: false,
        message: `点 ${point.id} 同时属于多条 NURBS 曲线，请同时选中目标曲线。`,
      }
    }
    curve = candidates[0]
  }
  if (point === null) {
    return { ok: false, message: `已选中 NURBS 曲线 ${curve.id}，还需要选中它的一个极点。` }
  }
  const controlPoints = Array.isArray(curve.controlPoints) ? curve.controlPoints : []
  let pointIndex = controlPoints.indexOf(point.id)
  if (pointIndex < 0 && Array.isArray(point.point)) {
    pointIndex = controlPoints.findIndex(
      (entry) =>
        Array.isArray(entry) &&
        Math.hypot(
          entry[0] - point.point[0],
          entry[1] - point.point[1],
          entry[2] - point.point[2],
        ) <= 1e-9,
    )
  }
  if (pointIndex < 0) {
    return { ok: false, message: `点 ${point.id} 不是 NURBS 曲线 ${curve.id} 的极点。` }
  }
  if (!isEditableObject(state, curve) || !isEditableObject(state, point)) {
    return { ok: false, message: '选中的曲线或极点在锁定图层上，不能编辑权重。' }
  }
  const weights = nurbsWeightsOf(curve, controlPoints.length)
  return {
    ok: true,
    curve,
    point,
    pointIndex,
    rational: weights !== undefined,
    weight: weights?.[pointIndex] ?? 1,
  }
}

/** 权重命令为什么不可用；可用时 null（文案直接进 disabledReason）。 */
export function nurbsWeightUnavailableReason(state) {
  const target = nurbsWeightTarget(state)
  return target.ok ? null : target.message
}

/** 只读信息命令的目标：恰好 1 条 NURBS 曲线（不要求可编辑）。 */
export function nurbsInfoTarget(state) {
  if (state?.loaded !== true) return { ok: false, message: '几何文档尚未加载。' }
  const ids = selectedObjectIds(state)
  const objects = selectedObjects(state)
  if (ids.length !== 1) {
    return { ok: false, message: `NURBS 信息需要恰好选中 1 条 NURBS 曲线（当前 ${ids.length} 个对象）。` }
  }
  if (objects.length !== 1) return { ok: false, message: '选中的对象已不存在，请重新选择。' }
  const object = objects[0]
  if (object.kind !== 'nurbs-curve') {
    return {
      ok: false,
      message: `选中的 ${object.id} 是${GEO_KIND_LABELS[object.kind] ?? object.kind}，不是 NURBS 曲线。`,
    }
  }
  return { ok: true, curve: object }
}

/** 信息命令为什么不可用；可用时 null。 */
export function nurbsInfoUnavailableReason(state) {
  const target = nurbsInfoTarget(state)
  return target.ok ? null : target.message
}

/**
 * 节点插入/删除的目标：**恰好 1 条可编辑的 `nurbs-curve`**。
 *
 * `operation` 只影响“能不能删”的提示：插入要求曲线有完整节点数据；删除还要
 * 至少有一个内部节点。spline 单独给一句可操作的提示（它的文档语义是拟合点，
 * 内核返回的 NURBS 极点不能直接写回，转换命令本期不存在），其它曲线族明确
 * 说明只支持 NURBS——禁用原因与动作共用这一份判定。
 *
 * @param {object} state 几何会话快照
 * @param {'insert'|'remove'} operation
 * @returns {{ok:true, curve:object}|{ok:false, message:string}}
 */
export function nurbsKnotEditTarget(state, operation = 'insert') {
  if (state?.loaded !== true) return { ok: false, message: '几何文档尚未加载。' }
  const ids = selectedObjectIds(state)
  const objects = selectedObjects(state)
  if (ids.length !== 1) {
    return {
      ok: false,
      message: `节点编辑需要恰好选中 1 条 NURBS 曲线（当前选中 ${ids.length} 个对象）。`,
    }
  }
  if (objects.length !== 1) return { ok: false, message: '选中的对象已不存在，请重新选择。' }
  const object = objects[0]
  if (object.kind !== 'nurbs-curve') {
    return {
      ok: false,
      message:
        `选中的 ${object.id} 是${GEO_KIND_LABELS[object.kind] ?? object.kind}，` +
        '不是 NURBS 曲线；节点编辑只支持 NURBS 曲线。',
    }
  }
  if (!isEditableObject(state, object)) {
    return { ok: false, message: `选中的 ${object.id} 在锁定图层上，不能编辑节点。` }
  }
  const knots = Array.isArray(object.knots) ? object.knots : null
  const multiplicities = Array.isArray(object.multiplicities) ? object.multiplicities : null
  if (knots === null || multiplicities === null || knots.length < 2) {
    return { ok: false, message: `曲线 ${object.id} 的节点数据不完整，无法编辑节点。` }
  }
  if (operation === 'remove' && knots.length <= 2) {
    return {
      ok: false,
      message: `曲线 ${object.id} 只有首尾节点，没有可删除的内部节点。`,
    }
  }
  return { ok: true, curve: object }
}

/** 节点编辑命令为什么不可用；可用时 null（文案直接进 disabledReason）。 */
export function nurbsKnotEditUnavailableReason(state, operation = 'insert') {
  const target = nurbsKnotEditTarget(state, operation)
  return target.ok ? null : target.message
}

/**
 * 内核投影结果 → 批量 point 创建 spec。
 *
 * `point` 原样保留内核坐标（不 round）：去重由 {@link findCoincidentPoint} 按
 * 1e-6 容差做，round 反而会把两个本来可区分的点压到同一格。形状不合法时
 * 返回失败，让命令不写文档（不能带 NaN 进 payload）。
 */
export function buildProjectPointPayload(projection) {
  if (!isPlainObject(projection)) {
    return { ok: false, message: '内核没有返回投影结果；未创建点。' }
  }
  const point = finiteVec3(projection.point)
  if (point === null) {
    return { ok: false, message: '投影结果缺少三维坐标；未创建点。' }
  }
  const distanceValue = projection.distance
  const parameterValue = projection.parameter
  if (typeof distanceValue !== 'number' || !Number.isFinite(distanceValue)) {
    return { ok: false, message: '投影结果缺少有效的距离；未创建点。' }
  }
  if (typeof parameterValue !== 'number' || !Number.isFinite(parameterValue)) {
    return { ok: false, message: '投影结果缺少有效的曲线参数；未创建点。' }
  }
  return {
    ok: true,
    payload: { kind: 'point', point },
    distance: distanceValue,
    parameter: parameterValue,
  }
}

/**
 * 找到与给定坐标重合的已有点（距离 **<** 1e-6）。
 *
 * 返回 `{id, distance}`；没有时 null。文档里的坏点（缺坐标/NaN）直接跳过——
 * 一个坏点不能让整个投影命令抛异常。
 */
export function findCoincidentPoint(
  document,
  point,
  tolerance = PROJECT_COINCIDENCE_TOLERANCE,
) {
  const coordinates = finiteVec3(point)
  if (coordinates === null) return null
  const objects = document?.objects
  if (!Array.isArray(objects)) return null
  for (const object of objects) {
    if (!isPlainObject(object) || object.kind !== 'point' || typeof object.id !== 'string') continue
    const candidate = finiteVec3(object.point)
    if (candidate === null) continue
    const gap = distance(candidate, coordinates)
    if (gap < tolerance) return { id: object.id, distance: gap }
  }
  return null
}

/* ─────────────────── 连接直线/多段线（P190/M2b 收尾） ─────────────────── */

function joinFailure(message, code) {
  return { ok: false, message, code }
}

/** 并查集：把距离 ≤ 容差的端点出现合并成同一个顶点。 */
function createUnionFind(size) {
  const parent = Array.from({ length: size }, (_, index) => index)

  function find(index) {
    let root = index
    while (parent[root] !== root) root = parent[root]
    let current = index
    while (parent[current] !== root) {
      const next = parent[current]
      parent[current] = root
      current = next
    }
    return root
  }

  function union(a, b) {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA !== rootB) parent[rootB] = rootA
  }

  return { find, union }
}

/** 给定若干聚类，找坐标最近的一对（错误文案里的“最近端点距离”）；不足 2 个 null。 */
function nearestClusterPair(clusters, indices) {
  if (indices.length < 2) return null
  let best = null
  for (let first = 0; first < indices.length; first += 1) {
    for (let second = first + 1; second < indices.length; second += 1) {
      const a = clusters[indices[first]]
      const b = clusters[indices[second]]
      const gap = distance(a.point, b.point)
      if (best === null || gap < best.distance) best = { distance: gap, a: a, b: b }
    }
  }
  return best
}

/**
 * 连接顶点：v4 曲线自带坐标，旧文档/旧命令仍可能给 `pt-N` 点 id。
 *
 * 返回 `{ id, point }`：点引用直接用 `pt-N` 当顶点标签；坐标顶点用规范化
 * 坐标串当标签（只用于结果计数/重复检查，不是文档 id）。非法输入返回 null。
 */
function joinVertexOf(value) {
  const coordinates = finiteVec3(value)
  if (coordinates === null) return null
  return { id: `@${coordinates.join(',')}`, point: coordinates }
}

/**
 * 把选中的直线/多段线按端点（距离 ≤ 1e-6）连成一条单链。
 *
 * 纯函数：只读 `defs`（选中的对象定义，按选择顺序）与 `points`（文档对象数组，
 * 用来解析旧点引用），**不写文档**。v4 直线/折线的顶点是 `[x,y,z]` 坐标；
 * v1–v3 的点 id 引用仍兼容（P231 迁移前建立的旧入口/旧文档）。成功返回链顺序
 * 上的顶点标签、坐标与 closed：
 *
 * ```
 * { ok:true, pointIds:[pt-1, pt-2, pt-3], points:[[...]], closed:false }
 * ```
 *
 * `pointIds` 在坐标顶点上是 `@x,y,z` 标签，不是文档对象 id；真正写入文档的是
 * `points`（`buildJoinScriptActions` 只读它）。
 *
 * 失败返回 `{ok:false, code, message}`，message 是可操作的：
 *  - 分叉（同一端点 >2 条线 / 端点落在另一条折线中间）说明位置与条数；
 *  - 断口说明自由端点数与**最近的两个自由端点距离**；
 *  - 闭合折线/首尾自重合/点数不足/引用缺失分别给原因。
 *
 * 方向翻转与链排序都在这里完成：调用方只需按 `points` 顺序建一条 polyline，
 * 闭合时 `closed=true` 且**不重复首点**（bio-geo 的闭合折线自动首尾相接）。
 */
export function joinPolylines(defs, points) {
  if (!Array.isArray(defs) || defs.length < 2) {
    return joinFailure('连接至少需要 2 条直线/多段线。', 'join-too-few')
  }
  // 1. 解析每条边的顶点（线/折线都由 primitive 提示给出坐标）。
  const edges = []
  for (const def of defs) {
    if (!isPlainObject(def) || typeof def.id !== 'string' || def.id === '') {
      return joinFailure('连接需要完整的对象定义（缺 id）。', 'join-invalid-input')
    }
    const primitive = curvePrimitive(def)
    if (
      primitive === undefined ||
      (primitive.kind !== 'line' && primitive.kind !== 'polyline')
    ) {
      return joinFailure(
        `对象 ${def.id} 不是直线/多段线提示，连接只支持直线/多段线；` +
          '圆/弧/椭圆/样条没有端点链（内核无精确 join）。',
        'join-kind',
      )
    }
    let vertexInputs
    if (primitive.kind === 'line') {
      vertexInputs = [primitive.start, primitive.end]
    } else {
      if (primitive.closed === true) {
        return joinFailure(
          `多段线 ${def.id} 是闭合的，没有自由端点，不能与其它对象连接。`,
          'join-closed',
        )
      }
      if (primitive.vertices.length < 2) {
        return joinFailure(`多段线 ${def.id} 的顶点不足（至少 2 个）。`, 'join-invalid-input')
      }
      vertexInputs = primitive.vertices
    }
    const vertices = []
    for (const vertexInput of vertexInputs) {
      const vertex = joinVertexOf(vertexInput)
      if (vertex === null) {
        return joinFailure(
          `对象 ${def.id} 的顶点 ${String(vertexInput)} 不存在或坐标非法；连接前的文档不完整。`,
          'join-missing-point',
        )
      }
      vertices.push(vertex)
    }
    edges.push({ id: def.id, vertices })
  }

  // 2. 端点出现（每条边两个）→ 按容差聚类。
  const occurrences = []
  for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
    const vertices = edges[edgeIndex].vertices
    occurrences.push({
      edgeIndex,
      point: vertices[0].point,
      pointId: vertices[0].id,
    })
    const last = vertices[vertices.length - 1]
    occurrences.push({ edgeIndex, point: last.point, pointId: last.id })
  }
  const unionFind = createUnionFind(occurrences.length)
  for (let first = 0; first < occurrences.length; first += 1) {
    for (let second = first + 1; second < occurrences.length; second += 1) {
      if (distance(occurrences[first].point, occurrences[second].point) <= JOIN_TOLERANCE) {
        unionFind.union(first, second)
      }
    }
  }

  // 3. T 形连接：端点落在另一条多段线的**内部**顶点上，连起来必然分叉。
  for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
    const vertices = edges[edgeIndex].vertices
    if (vertices.length <= 2) continue
    for (let vertexIndex = 1; vertexIndex < vertices.length - 1; vertexIndex += 1) {
      const internal = vertices[vertexIndex]
      for (const occurrence of occurrences) {
        if (occurrence.edgeIndex === edgeIndex) continue
        if (distance(occurrence.point, internal.point) <= JOIN_TOLERANCE) {
          return joinFailure(
            `端点 ${formatPoint(occurrence.point)} 落在多段线 ${edges[edgeIndex].id} 的中间` +
              '（T 形连接），连接会产生分叉；请先拆分该多段线或改用端点。',
            'join-branch',
          )
        }
      }
    }
  }

  // 4. 端点聚类编号（代表点取该聚类里最早出现的点引用）。
  const clusterIndexByRoot = new Map()
  const clusters = []
  const occurrenceCluster = new Array(occurrences.length)
  for (let index = 0; index < occurrences.length; index += 1) {
    const root = unionFind.find(index)
    let clusterIndex = clusterIndexByRoot.get(root)
    if (clusterIndex === undefined) {
      clusterIndex = clusters.length
      clusterIndexByRoot.set(root, clusterIndex)
      clusters.push({ point: occurrences[index].point, pointId: occurrences[index].pointId })
    }
    occurrenceCluster[index] = clusterIndex
  }

  const edgeEnds = edges.map((edge, edgeIndex) => ({
    edgeIndex,
    a: occurrenceCluster[2 * edgeIndex],
    b: occurrenceCluster[2 * edgeIndex + 1],
    id: edge.id,
  }))
  for (const ends of edgeEnds) {
    if (ends.a === ends.b) {
      return joinFailure(
        `对象 ${ends.id} 的首尾端点在容差内重合（本身构成闭环），不能参与连接。`,
        'join-self-loop',
      )
    }
  }

  // 5. 度数检查：>2 分叉；自由端点 >2 断口；=0 闭环。
  const adjacency = clusters.map(() => [])
  for (const ends of edgeEnds) {
    // fromA 表示“从这条边原始顺序的起点 a 出发”，遍历时据此决定是否翻转。
    adjacency[ends.a].push({ edgeIndex: ends.edgeIndex, fromA: true, to: ends.b })
    adjacency[ends.b].push({ edgeIndex: ends.edgeIndex, fromA: false, to: ends.a })
  }
  const looseClusters = []
  let branchCluster = -1
  for (let index = 0; index < adjacency.length; index += 1) {
    if (adjacency[index].length === 1) looseClusters.push(index)
    if (adjacency[index].length > 2 && branchCluster < 0) branchCluster = index
  }
  const nearestLoose = nearestClusterPair(clusters, looseClusters)
  const looseDistanceText =
    nearestLoose === null
      ? ''
      : `最近的两个自由端点相距 ${formatNumber(nearestLoose.distance)} m。`
  if (branchCluster >= 0) {
    return joinFailure(
      `端点 ${formatPoint(clusters[branchCluster].point)} 有 ${adjacency[branchCluster].length} 条线相连（分叉），` +
        '无法连成单链；请先删除多余的线或拆分它们。' +
        looseDistanceText,
      'join-branch',
    )
  }
  if (looseClusters.length !== 0 && looseClusters.length !== 2) {
    return joinFailure(
      `无法连成一条链：有 ${looseClusters.length} 个自由端点（断口）。` +
        `${looseDistanceText}请把端点对上（距离 ≤1e-6 m）或删除多余对象。`,
      'join-gap',
    )
  }

  // 6. 沿边遍历。开放链从自由端点出发；闭环从第一个顶点出发。
  const startCluster = looseClusters.length === 2 ? looseClusters[0] : 0
  const usedEdges = new Set()
  const chain = [
    { id: clusters[startCluster].pointId, point: clusters[startCluster].point, cluster: startCluster },
  ]
  let current = startCluster
  while (true) {
    const step = adjacency[current].find((entry) => !usedEdges.has(entry.edgeIndex))
    if (step === undefined) break
    usedEdges.add(step.edgeIndex)
    const vertices = edges[step.edgeIndex].vertices
    const oriented = step.fromA ? vertices : [...vertices].reverse()
    // 只补内部顶点：首顶点是上一轮已入链的当前顶点，末顶点由下一轮入链。
    for (let index = 1; index < oriented.length - 1; index += 1) {
      chain.push({ id: oriented[index].id, point: oriented[index].point, cluster: -1 })
    }
    current = step.to
    chain.push({ id: clusters[current].pointId, point: clusters[current].point, cluster: current })
  }

  if (usedEdges.size !== edges.length) {
    return joinFailure(
      '选中的对象没有连成一条链（存在互相独立的段或闭环）；请检查断口后重选。',
      'join-disconnected',
    )
  }

  // 7. 闭环：首尾落在同一聚类时去掉重复尾点；closed 折线由 bio-geo 自动闭合。
  let closed = false
  if (chain.length > 1 && chain[chain.length - 1].cluster === chain[0].cluster) {
    chain.pop()
    closed = true
  }
  const pointIds = chain.map((entry) => entry.id)
  if (new Set(pointIds).size !== pointIds.length) {
    return joinFailure('连接结果里有重复点引用，无法生成多段线。', 'join-duplicate-vertex')
  }
  if (pointIds.length < 3) {
    return joinFailure(
      `连接结果只有 ${pointIds.length} 个不重合的点；多段线至少需要 3 个点` +
        '（两条线首尾同时重合只是重复线段）。',
      'join-too-short',
    )
  }
  return {
    ok: true,
    pointIds,
    points: chain.map((entry) => entry.point),
    closed,
  }
}

/**
 * 连接 → `POST /api/geo/script` 的原子动作：**先 create 新 polyline，再 delete
 * 原线/折线**（同一事务 = 一条 undo）。
 *
 * 先建后删的顺序让失败时（例如源线仍被别的对象引用 → 409 `geo-in-use`）整段
 * 回滚，不会出现“线删了、折线没建”的半成品；点对象不在删除列表里，因此保留。
 */
export function buildJoinScriptActions(joined, sourceIds) {
  if (!isPlainObject(joined) || joined.ok !== true) {
    return { ok: false, message: '连接结果无效；未写入文档。' }
  }
  // P231/v3：新折线自带坐标，直接用 joinPolylines 解析好的顶点，不再引用点 id。
  if (!Array.isArray(joined.points) || joined.points.length < 3) {
    return { ok: false, message: '连接结果至少需要 3 个点；未写入文档。' }
  }
  const points = []
  for (const point of joined.points) {
    if (
      !Array.isArray(point) ||
      point.length !== 3 ||
      !point.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
    ) {
      return { ok: false, message: '连接结果里的点坐标不合法；未写入文档。' }
    }
    points.push([point[0], point[1], point[2]])
  }
  if (!Array.isArray(sourceIds) || sourceIds.length < 2) {
    return { ok: false, message: '连接至少需要 2 条源对象；未写入文档。' }
  }
  const ids = []
  for (const id of sourceIds) {
    if (typeof id !== 'string' || id === '') {
      return { ok: false, message: '连接源对象 id 不合法；未写入文档。' }
    }
    if (!ids.includes(id)) ids.push(id)
  }
  if (ids.length < 2) {
    return { ok: false, message: '连接至少需要 2 条不同的源对象；未写入文档。' }
  }
  return {
    ok: true,
    actions: [
      {
        op: 'create',
        objects: [
          curveCreateSpec({
            kind: 'polyline',
            vertices: points,
            closed: joined.closed === true,
          }),
        ],
      },
      { op: 'delete', ids },
    ],
  }
}

/**
 * 连接命令为什么不可用；可用时返回 null。
 *
 * 只允许 line/polyline：生成物是一条折线，圆/弧/椭圆/样条不能折线化后再声称
 * “连接”（内核也没有精确 join），因此选中它们时明确报原因而不是静默转换。
 */
export function joinUnavailableReason(state) {
  const ids = selectedObjectIds(state)
  const objects = selectedObjects(state)
  if (ids.length === 0) return '先选中至少 2 条直线/多段线。'
  if (ids.length < 2) {
    return `连接至少需要 2 条直线/多段线（当前选中 ${ids.length} 个对象）。`
  }
  if (objects.length !== ids.length) return '选中的对象已不存在，请重新选择。'
  // R4：全部是类型化曲线时允许连接（结果是一条 polycurve，每段保留类型；
  // 圆弧/椭圆弧也能参与）。闭合对象仍明确拒绝。
  const typedShapes = objects.map((object) => curveShapeOf(object))
  if (typedShapes.every((shape) => shape !== undefined && shape.kind !== 'nurbs-curve')) {
    for (let index = 0; index < typedShapes.length; index += 1) {
      const shape = typedShapes[index]
      if (curveShapeIsClosed(shape)) {
        return `选中的 ${objects[index].id} 是闭合曲线，没有自由端点，不能连接。`
      }
    }
    return null
  }
  for (const object of objects) {
    const primitive = curvePrimitive(object)
    if (primitive === undefined || (primitive.kind !== 'line' && primitive.kind !== 'polyline')) {
      const label = GEO_KIND_LABELS[object.kind] ?? object.kind
      if (GEO_CURVE_KINDS.includes(object.kind)) {
        return (
          `选中的 ${object.id} 是${label}（提示不是直线/折线）：连接只支持直线/多段线，` +
          '圆/弧/椭圆/样条没有端点链（内核无精确 join）。'
        )
      }
      return `选中的 ${object.id} 是${label}，不是直线/多段线；连接只支持直线/多段线。`
    }
    if (!isEditableObject(state, object)) {
      return `选中的 ${object.id} 在锁定图层上，不能连接。`
    }
  }
  return null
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
 *   startLoftSurface: () => object,
 *   startSweepSurface: () => object,
 *   startPatchSurface: () => object,
 *   startCircle: () => object,
 *   startArc: () => object,
 *   startEllipse: () => object,
 *   startSpline: () => object,
 *   startNurbs: () => object,
 *   nurbsWeight: () => Promise<object>,
 *   nurbsInfo: () => object,
 *   nurbsInsertKnot: () => Promise<object>,
 *   nurbsRemoveKnot: () => Promise<object>,
 *   join: () => Promise<object>,
 *   projectToCurve: () => Promise<object>,
 *   deleteSelected: () => Promise<object>,
 *   undo: () => Promise<object>,
 *   redo: () => Promise<object>,
 *   save: () => Promise<object>,
 *   open: () => Promise<object>,
 *   newDocument: () => Promise<object>,
 *   import3dm: () => Promise<object>,
 *   export3dm: () => Promise<object>,
 *   importDxf: () => Promise<object>,
 *   exportDxf: () => Promise<object>,
 *   scriptDialog: () => Promise<object>|object,
 *   aiToolsDialog: () => Promise<object>|object,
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
      // P302：命令保留（命令行/别名仍可用），功能区不渲染重复入口。
      ...(options.hidden === true ? { hidden: true } : {}),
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
      // P242：选择元数据只描述“需要什么对象”，不进 enabled；
      // 无选择时命令仍可执行，由 index 包装进入 awaitSelection。
      ...(options.selection === undefined ? {} : { selection: options.selection }),
    }
  }

  return [
    // P267：点/直线/多段线/圆/弧/椭圆/样条/控制点曲线改为交互式绘制，
    // 命令表在 `geo-draw-commands.js`；这里不再保留“先建点再选点”的主入口。
    // 曲线编辑（P174/M2b）：都是“选中曲线后给参数”，不再点选新点。
    // 偏移/修剪/分割恰好 1 条，求交恰好 2 条；spline 偏移在客户端先禁用（内核 422）。
    command(
      'cad3d.geo.curve-offset',
      '偏移曲线…',
      71,
      'curve-offset',
      () => actions.curveOffset(),
      {
        extraEnabled: (state) => curveEditUnavailableReason(state, 1, 'offset') === null,
        extraReason: (state) => curveEditUnavailableReason(state, 1, 'offset') ?? '',
        hint: '选中 1 条圆/弧/椭圆，输入偏移距离（m，正=外扩、负=内缩）；样条不支持',
      },
    ),
    // P298：等分/修剪/打断/相交/延伸改为命令行逐步提示（P289 曲面、P297 网格
    // 同一套 Enter/Backspace/Esc 语义）。选择由 `selection` 元数据描述：无预选时
    // 命令先启动、进入 awaitSelection，完成后再由提示会话收参数/拾取/预览。
    command(
      'cad3d.geo.curve-divide',
      '定数等分…',
      71.6,
      'curve-divide',
      () => actions.curveDivide(),
      {
        selection: { label: '曲线', kinds: [...GEO_CURVE_KINDS], min: 1, max: 1, action: '等分' },
        hint: '选中 1 条曲线，输入段数 NumberOfSegments（≥2 整数），生成内部分点（一条撤销）',
      },
    ),
    command(
      'cad3d.geo.curve-divide-distance',
      '定距等分…',
      71.7,
      'curve-divide',
      () => actions.curveDivideDistance(),
      {
        selection: { label: '曲线', kinds: [...GEO_CURVE_KINDS], min: 1, max: 1, action: '等分' },
        hint: '选中 1 条曲线，输入间距 Distance（m，>0），按弧长生成等分点并显示末端余量',
      },
    ),
    command(
      'cad3d.geo.curve-trim',
      '修剪…',
      72,
      'curve-trim',
      () => actions.curveTrim(),
      {
        selection: { label: '切割边', kinds: [...GEO_CURVE_KINDS], min: 1, max: 0, action: '修剪' },
        hint: '先选切割边，再在视口里点选要移除的目标曲线段；多切割边、保留未点选段，一条撤销',
      },
    ),
    command(
      'cad3d.geo.curve-split',
      '打断…',
      73,
      'curve-split',
      () => actions.curveSplit(),
      {
        selection: { label: '曲线', kinds: [...GEO_CURVE_KINDS], min: 1, max: 0, action: '打断' },
        hint: '第 1 条是目标曲线，其余作切割线；可按拾取点、按交点或按参数打断，一条撤销',
      },
    ),
    command(
      'cad3d.geo.curve-intersect',
      '相交…',
      74,
      'curve-intersect',
      () => actions.curveIntersect(),
      {
        selection: { label: '曲线', kinds: [...GEO_CURVE_KINDS], min: 2, max: 0, action: '求交' },
        hint: '选中 ≥2 条曲线，两两精确求交并去重；可选 Split=Yes 直接按交点打断（一条撤销）',
      },
    ),
    command(
      'cad3d.geo.curve-extend',
      '延伸…',
      74.5,
      'curve-extend',
      () => actions.curveExtend(),
      {
        selection: { label: '边界', kinds: [...GEO_CURVE_KINDS], min: 1, max: 0, action: '延伸' },
        hint: '先选边界，再点要延伸的曲线端部；直线/弧/多段线精确延伸到交点，样条/NURBS 明确拒绝',
      },
    ),
    // M2b 收尾（P190）：连接与点到曲线投影。两者都是“选中即执行”，不弹参数框。
    command('cad3d.geo.join', '连接', 75, 'join', () => actions.join(), {
      extraEnabled: (state) => joinUnavailableReason(state) === null,
      extraReason: (state) => joinUnavailableReason(state) ?? '',
      hint: '选中 ≥2 条直线/多段线，按端点（≤1e-6 m）连成一条多段线；一条撤销',
    }),
    command(
      'cad3d.geo.project-to-curve',
      '投影到曲线…',
      76,
      'curve-project',
      () => actions.projectToCurve(),
      {
        extraEnabled: (state) => projectToCurveUnavailableReason(state) === null,
        extraReason: (state) => projectToCurveUnavailableReason(state) ?? '',
        hint: '选中 1 个点 + 1 条圆/弧/椭圆/样条，按最近点投影并创建点（一条撤销）',
      },
    ),
    command('cad3d.geo.nurbs-weight', '编辑权重…', 77, 'nurbs-weight', () => actions.nurbsWeight(), {
      extraEnabled: (state) => nurbsWeightTarget(state).ok === true,
      extraReason: (state) => nurbsWeightTarget(state).message ?? '',
      hint: '选中 1 条 NURBS 曲线 + 1 个极点（或单独选中极点），修改该极点权重（>0）',
    }),
    command('cad3d.geo.nurbs-info', 'NURBS 信息', 78, 'nurbs-info', () => actions.nurbsInfo(), {
      extraEnabled: (state) => nurbsInfoTarget(state).ok === true,
      extraReason: (state) => nurbsInfoTarget(state).message ?? '',
      hint: '选中 1 条 NURBS 曲线，只读显示次数/节点/重数/权重',
    }),
    // 节点插入/删除（P221）：只对文档里的 nurbs-curve 开放；内核在同一个
    // curveId 上重建，客户端再把新极点/节点同步成一条脚本事务（一条 undo）。
    command(
      'cad3d.nurbs.insert-knot',
      '插入节点…',
      79,
      'nurbs-knot-insert',
      () => actions.nurbsInsertKnot(),
      {
        extraEnabled: (state) => nurbsKnotEditTarget(state, 'insert').ok === true,
        extraReason: (state) => nurbsKnotEditTarget(state, 'insert').message ?? '',
        hint: '选中 1 条 NURBS 曲线，输入曲线参数 u（不是归一化 0..1）与插入次数 times（1..次数）',
      },
    ),
    command(
      'cad3d.nurbs.remove-knot',
      '删除节点…',
      79.5,
      'nurbs-knot-remove',
      () => actions.nurbsRemoveKnot(),
      {
        extraEnabled: (state) => nurbsKnotEditTarget(state, 'remove').ok === true,
        extraReason: (state) => nurbsKnotEditTarget(state, 'remove').message ?? '',
        hint: '选中 1 条 NURBS 曲线，输入 1 基节点序号（首尾节点不可删）与次数 times',
      },
    ),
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
    // 剩余曲面（P172/M3 第二批）：都是"分段拾取、每段 Enter/双击结束"，
    // 参数全部来自点引用，因此不需要参数对话框。
    command(
      'cad3d.geo.loft-surface',
      '放样面…',
      87,
      'loft',
      () => actions.startLoftSurface(),
      {
        extraEnabled: (state) => geoPointCount(state) >= 6,
        extraReason: () => '至少需要 6 个点对象才能创建放样面（两个截面各 ≥3 点）。',
        hint: 'v1 只支持两截面：第 1 段点选截面 1（≥3 点）→ Enter，再点选截面 2',
      },
    ),
    command(
      'cad3d.geo.sweep-surface',
      '扫掠面…',
      88,
      'sweep',
      () => actions.startSweepSurface(),
      {
        extraEnabled: (state) => geoPointCount(state) >= 5,
        extraReason: () => '至少需要 5 个点对象才能创建扫掠面（轮廓 ≥3 点、路径 ≥2 点）。',
        hint: '第 1 段点选闭合轮廓（≥3 点）→ Enter，第 2 段点选路径（≥2 点）→ Enter',
      },
    ),
    command(
      'cad3d.geo.patch-surface',
      '四边补面…',
      89,
      'patch',
      () => actions.startPatchSurface(),
      {
        extraEnabled: (state) => geoPointCount(state) >= 8,
        extraReason: () => '至少需要 8 个点对象才能创建四边补面（4 条边界各 ≥2 点）。',
        hint: '分四段依次点选 4 条边界（每条 ≥2 点），每段 Enter / 双击结束',
      },
    ),
    // P242：移动/删除不再因“没选对象”禁用。命令先启动，再进入选择阶段；
    // 预选已满足时直接执行（语义不变），因此这里只保留 selection 元数据。
    command('cad3d.geo.delete', '删除', 100, 'delete', () => actions.deleteSelected(), {
      selection: {
        label: '几何对象',
        min: 1,
        action: '删除',
        // C3：删除也吃网格子对象（顶点/边/面）。子对象通道与对象通道互斥：
        // 子对象模式开着就点网格子对象，否则仍选整个对象。
        subObjects: {
          kinds: ['mesh-vertex', 'mesh-edge', 'mesh-face'],
          min: 1,
          label: '网格子对象',
          action: '删除',
        },
      },
      hint:
        '删除当前选择；无选择时进入选择（Shift 加选、Ctrl 减选）；' +
        '子对象模式下点「顶点/边/面」删除网格子对象；被引用时先删引用者',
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
      hint: '把几何文档保存到服务端数据目录（固定路径 arch-geo.json）',
    }),
    // P302：另存为写服务端数据目录下的**用户命名文件**，返回真实绝对路径；
    // 失败（非法文件名/磁盘写失败）用服务端原文，不伪造“已保存”。
    command('cad3d.geo.save-as', '另存为…', 135, 'save-as', () => actions.saveAs(), {
      hint: '把当前几何文档另存为指定文件名的 JSON；成功后提示真实保存路径',
    }),
    command('cad3d.geo.open', '打开', 140, 'open', () => actions.open(), {
      hint: '读取上次保存的几何文档',
    }),
    // P302：文件页已有宿主「新建」大按钮，小「新建」不再显示；命令本身保留
    // （命令行 `new` 与旧验收仍可用），避免改变命令语义。
    command('cad3d.geo.new', '新建', 150, 'new', () => actions.newDocument(), {
      hint: '新建空几何文档（清空撤销历史）',
      hidden: true,
    }),
    // 3dm 交换（M6/P183）：与保存/打开/新建同一组（cad3d-geo）。
    // 导入会**整体替换**当前文档并清空历史（整份文档交换的语义，不是一次
    // 可撤销编辑）；导出只读当前文档，文件名固定 model.3dm。
    // M1：导出的「下载 / 本机路径」目标由 action 先问 `api.fileIO.save`，选
    // 路径时把 `sink` 交给服务端写盘；命令表本身不需要知道目标。
    command('cad3d.geo.import-3dm', '导入 3dm…', 160, 'import-3dm', () =>
      actions.import3dm(), {
      hint: '选择 .3dm 文件（Rhino/OpenNURBS），替换当前几何文档并清空撤销历史',
    }),
    command('cad3d.geo.export-3dm', '导出 3dm…', 170, 'export-3dm', () =>
      actions.export3dm(), {
      hint: '把当前几何文档导出为 3dm 文件（model.3dm；可选本机路径 / 下载）',
    }),
    // DXF 曲线交换（P294）：导入是**追加曲线**（一条 undo），与 3dm 的整份
    // 替换不同；导出只读当前文档，服务端无 draft wasm 时 503、不伪造 DXF。
    // M1：导出目标（本机路径 / 下载）同样在 action 里先选。
    command('cad3d.geo.import-dxf', '导入 DXF…', 172, 'import-dxf', () =>
      actions.importDxf(), {
      hint:
        '选择 .dxf 文件，把 LINE/LWPOLYLINE/POLYLINE/CIRCLE/ARC/SPLINE 追加为曲线' +
        '（一条 undo；Z 与单位保留；不支持的实体逐条报告）',
    }),
    command('cad3d.geo.export-dxf', '导出 DXF…', 174, 'export-dxf', () =>
      actions.exportDxf(), {
      hint:
        '把当前文档的曲线导出为 model.dxf（保留 Z 与单位；无 draft wasm 时明确报 503；' +
        '可选本机路径 / 下载）',
    }),
    // 脚本事务 + AI 工具（M8/P185）：与“新建/保存/3dm”同组，但打开的是 JSON
    // 对话框；命令的 enable 只看会话是否 loaded/忙闲（与其它几何命令一致）。
    command('cad3d.geo.script', '运行脚本…', 175, 'script', () => actions.scriptDialog(), {
      hint: '一次提交 create/update/delete JSON 动作：原子执行，整次只产生一条撤销',
    }),
    command('cad3d.geo.ai-tools', 'AI 工具…', 180, 'ai', () => actions.aiToolsDialog(), {
      hint: '按工具表调用几何 AI 工具：read 看摘要、create 建对象、删除需勾选确认',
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
 * C1：「移到图层…」的**可用性**只看 loaded/busy，选择写在 `selection` 元数据里
 * （无选择时进入 awaitSelection）；新建图层本来就不需要选择，保持原样。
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
      // C1：选择元数据只描述“需要什么对象”，不进 enabled；
      // 无选择时命令仍可执行，由 index 包装进入 awaitSelection。
      ...(options.selection === undefined ? {} : { selection: options.selection }),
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
      hint: '删除图层；层上有对象时先选迁移目标层，删除后对象归入该层',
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
    // C1：移到图层… 无选择不再禁用；预选满足直接开对话框，否则先选对象。
    command(
      'cad3d.geo.assign-layer',
      '移到图层…',
      250,
      'assign',
      () => actions.assignLayer(),
      {
        selection: { label: '几何对象', min: 1, action: '移到图层' },
        hint: '把选中对象（支持多选）移到目标图层；无选择时进入选择（Shift 加选、Ctrl 减选）',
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
  /** 当前段的点（未结束前）。 */
  let picked = []
  /** 已结束的段（分段模式：放样截面/扫掠轮廓+路径/patch 四条边界）。 */
  let segments = []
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
    segments = []
    committing = false
    stopListening()
    setPicking(false)
    hint('')
    return wasActive
  }

  function segmentSpec() {
    return mode === null ? undefined : SEGMENT_SPECS[mode]
  }

  function isSegmentedMode() {
    return segmentSpec() !== undefined
  }

  /** 当前段提示（段号/点数门槛/结束方式）；段间切换时整句换成下一段。 */
  function segmentHint() {
    const spec = segmentSpec()
    if (spec === undefined) return ''
    const index = Math.min(segments.length, spec.count - 1)
    return (
      `${MODE_LABELS[mode]}（第 ${index + 1}/${spec.count} 段）：` +
      `连续点选${spec.labels[index]}（≥${spec.minPoints[index]} 点），` +
      'Enter / 双击结束本段（Esc 取消整条命令）'
    )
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
      const verb = nextMode.startsWith('measure-') ? '测量' : '创建'
      return {
        ok: false,
        message: `${verb}${label}至少需要 ${needed} 个点对象，当前只有 ${available} 个。`,
      }
    }
    finish()
    mode = nextMode
    picked = []
    segments = []
    committing = false
    setPicking(true)
    if (!listening) {
      listening = true
      globalThis.addEventListener?.('keydown', onKeyDown)
    }
    if (SEGMENT_SPECS[nextMode] !== undefined) {
      hint(segmentHint())
    } else if (nextMode === 'line') {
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
    } else if (nextMode === 'nurbs') {
      hint('NURBS 曲线：连续点选极点，Enter / 双击结束（Esc 取消）')
    } else if (nextMode === 'annotation-dimension') {
      hint('线性尺寸：点选两个已有点作测量端点（Esc 取消）')
    } else if (nextMode === 'annotation-text') {
      hint('文字：点选已有点作锚点（Esc 取消）')
    } else if (nextMode === 'annotation-leader') {
      hint('引线：连续点选 ≥2 个点，Enter / 双击结束（Esc 取消）')
    } else if (nextMode === 'annotation-level') {
      hint('标高：点选已有点，自动取该点 Z 坐标（Esc 取消）')
    } else if (nextMode === 'measure-distance') {
      hint('测量距离：点选两个点（只读，不写文档；Esc 取消）')
    } else if (nextMode === 'measure-angle') {
      hint('测量角度：依次点选第一边点、顶点、第二边点（只读；Esc 取消）')
    } else if (nextMode === 'measure-area') {
      hint('测量面积：连续点选 ≥3 个点，Enter / 双击结束（只读；Esc 取消）')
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

  function startLoftSurface() {
    return begin('loft-surface')
  }

  function startSweepSurface() {
    return begin('sweep-surface')
  }

  function startPatchSurface() {
    return begin('patch-surface')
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

  function startNurbs() {
    return begin('nurbs')
  }

  // 注释/测量（P217）：与其它创建命令共用 begin/handlePick，布局由功能区决定。
  function startAnnotationDimension() {
    return begin('annotation-dimension')
  }

  function startAnnotationText() {
    return begin('annotation-text')
  }

  function startAnnotationLeader() {
    return begin('annotation-leader')
  }

  function startAnnotationLevel() {
    return begin('annotation-level')
  }

  function startMeasureDistance() {
    return begin('measure-distance')
  }

  function startMeasureAngle() {
    return begin('measure-angle')
  }

  function startMeasureArea() {
    return begin('measure-area')
  }

  /** 点对象 id → 坐标（曲线 primitive 只接受坐标，命令层负责解析点 id）。 */
  function pointPositionOf(id) {
    const object = findObject(session.getState().document, id)
    return object?.kind === 'point' && Array.isArray(object.point)
      ? [object.point[0], object.point[1], object.point[2]]
      : null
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

  /**
   * 注释创建：点选够了就结束拾取，把点 id 交给参数对话框。
   *
   * 与圆/椭圆同一分工：控制器只负责拾取与提示，`session.create` 由对话框
   * 提交一次；失败原文由对话框内联显示，控制器不重复报错。
   */
  async function openAnnotationDialog(actionName, pointIds) {
    const opener = dialogActions[actionName]
    finish()
    if (typeof opener !== 'function') {
      const message = '当前环境没有标注参数对话框。'
      say(message, 'error')
      refresh()
      return { ok: false, message }
    }
    let result
    try {
      result = await opener([...pointIds])
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    if (result?.ok === false) say(result.message ?? '无法打开标注对话框。', 'error')
    refresh()
    return result ?? { ok: true }
  }

  /**
   * 只读测量完成：点 id 交给命令层的测量函数（解析点 → 计算 → 写客户端状态
   * + 视口提示），不产生文档写入。
   */
  async function finishMeasurement(actionName, pointIds) {
    const action = dialogActions[actionName]
    finish()
    if (typeof action !== 'function') {
      const message = '当前环境没有测量能力。'
      say(message, 'error')
      refresh()
      return { ok: false, message }
    }
    let result
    try {
      result = await action([...pointIds])
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    if (result?.ok === false) say(result.message ?? '测量失败。', 'error')
    refresh()
    return result ?? { ok: true }
  }

  /** 连续点选、Enter/双击结束的模式（多段线/样条/曲面轮廓/引线/面积）。 */
  function isContinuousMode() {
    return (
      mode === 'polyline' ||
      mode === 'spline' ||
      mode === 'nurbs' ||
      mode === 'extrude-surface' ||
      mode === 'revolve-surface' ||
      mode === 'annotation-leader' ||
      mode === 'measure-area' ||
      isSegmentedMode()
    )
  }

  /**
   * 结束当前段（Enter / 双击）。
   *
   * 段内点数不足时**留在本段**继续点，不丢已选点；最后一段结束才组装请求体。
   * 组装失败（两截面点数不一致、跨段复用点等）说明前序段的形状已经错了，
   * 这里直接取消整条命令并把原因原文交给 notify——让用户从头重选，比卡在一个
   * 无法修正的段里更清楚。
   */
  async function endSegment() {
    const spec = segmentSpec()
    if (spec === undefined) return { ok: false, message: '当前不在分段拾取模式。' }
    const index = segments.length
    const label = spec.labels[index]
    const min = spec.minPoints[index]
    if (picked.length < min) {
      const message = `${label}至少需要 ${min} 个点（当前 ${picked.length} 个）。`
      say(message, 'warn')
      return { ok: false, message }
    }
    segments.push([...picked])
    picked = []
    if (segments.length < spec.count) {
      hint(segmentHint())
      refresh()
      return { ok: true, segment: segments.length, segments: segments.map((item) => [...item]) }
    }

    let built
    if (mode === 'loft-surface') {
      built = buildLoftPayload(segments[0], segments[1])
    } else if (mode === 'sweep-surface') {
      built = buildSweepPayload(segments[0], segments[1])
    } else {
      built = buildPatchPayload(segments)
    }
    if (!built.ok) {
      say(built.message, 'error')
      finish()
      refresh()
      return built
    }
    return commit(built.payload, MODE_LABELS[mode])
  }

  function progressText() {
    if (isSegmentedMode()) {
      const spec = segmentSpec()
      const index = Math.min(segments.length, spec.count - 1)
      return (
        `第 ${index + 1}/${spec.count} 段：已选 ${picked.length} 个点` +
        `（${spec.labels[index]}，≥${spec.minPoints[index]} 点后 Enter / 双击结束，Esc 取消）。`
      )
    }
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
    if (mode === 'annotation-dimension') {
      return picked.length === 1
        ? `已选起点 ${picked[0]}，请点选终点（Esc 取消）。`
        : '请点选线性尺寸的两个测量端点。'
    }
    if (mode === 'annotation-text' || mode === 'annotation-level') {
      return '请点选一个已有点作锚点（Esc 取消）。'
    }
    if (mode === 'annotation-leader') {
      return `已选 ${picked.length} 个引线点；≥2 点后 Enter / 双击结束，Esc 取消。`
    }
    if (mode === 'measure-distance') {
      return picked.length === 1
        ? `已选第一个点 ${picked[0]}，请点选第二个点（只读测量）。`
        : '请点选两个点测量距离。'
    }
    if (mode === 'measure-angle') {
      if (picked.length === 1) return `已选第一个点 ${picked[0]}，请点选顶点（第二点）。`
      if (picked.length === 2) {
        return `已选第一点 ${picked[0]}、顶点 ${picked[1]}，请点选第三点。`
      }
      return '请依次点选第一边点、顶点、第二边点。'
    }
    if (mode === 'measure-area') {
      return `已选 ${picked.length} 个点；≥3 点后 Enter / 双击结束（只读测量），Esc 取消。`
    }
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
    let id = hit.id
    // 双击结束分段拾取时，第二次点击必然落在同一个末点：静默忽略，让随后的
    // dblclick 正常结束，而不是先弹一条"重复点"错误。
    if (isContinuousMode() && picked[picked.length - 1] === id) {
      return { ok: true, duplicate: true }
    }
    // loft/patch 不允许跨段复用一个点 id，但 patch 的相邻边界必须在同一坐标相接，
    // 用户只能在同一位置建两个点；屏幕重合导致拾取永远返回同一个 id，这里换成
    // 同坐标的另一个未用点（详见 findCoincidentUnusedPoint 注释）。
    if (isSegmentedMode() && (mode === 'loft-surface' || mode === 'patch-surface')) {
      const usedBefore = new Set(segments.flat())
      if (usedBefore.has(id)) {
        const replacement = findCoincidentUnusedPoint(
          session.getState(),
          id,
          new Set([...usedBefore, ...picked]),
        )
        if (replacement === null) {
          const message = `点 ${id} 已被本命令使用，请换一个点。`
          say(message, 'error')
          return { ok: false, message: '重复点。' }
        }
        id = replacement
      }
    }
    if (picked.includes(id)) {
      say(`点 ${id} 已被选中，请换一个点。`, 'error')
      return { ok: false, message: '重复点。' }
    }
    picked.push(id)

    if (mode === 'line' && picked.length === 2) {
      const start = pointPositionOf(picked[0])
      const end = pointPositionOf(picked[1])
      if (start === null || end === null) {
        say('直线的端点已不存在，请重新点选。', 'error')
        return { ok: false, message: '端点缺失。' }
      }
      return commit(curveCreateSpec({ kind: 'line', start, end }), '直线')
    }
    if (mode === 'arc' && picked.length === 3) {
      const start = pointPositionOf(picked[0])
      const through = pointPositionOf(picked[1])
      const end = pointPositionOf(picked[2])
      if (start === null || through === null || end === null) {
        say('弧的三个点已不存在，请重新点选。', 'error')
        return { ok: false, message: '端点缺失。' }
      }
      const primitive = arcPrimitiveFromPoints(start, through, end)
      if (primitive === undefined) {
        const message = '三点共线或重合，无法确定弧，请换一个经过点。'
        say(message, 'error')
        return { ok: false, message }
      }
      return commit(curveCreateSpec(primitive), '弧')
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
    // 注释创建（P217）：点数够了就交给对应参数对话框。
    if (mode === 'annotation-dimension' && picked.length === 2) {
      return openAnnotationDialog('annotationDimension', picked)
    }
    if (mode === 'annotation-text' && picked.length === 1) {
      return openAnnotationDialog('annotationText', picked)
    }
    if (mode === 'annotation-level' && picked.length === 1) {
      return openAnnotationDialog('annotationLevel', picked)
    }
    // 只读测量：不写文档，完成后把点 id 交给测量函数。
    if (mode === 'measure-distance' && picked.length === 2) {
      return finishMeasurement('measureDistance', picked)
    }
    if (mode === 'measure-angle' && picked.length === 3) {
      return finishMeasurement('measureAngle', picked)
    }
    hint(progressText())
    return { ok: true, picked: [...picked] }
  }

  /** 双击：连续点选模式把双击当"结束"；其余模式忽略。 */
  function handleDoubleClick() {
    if (committing) return { ok: false }
    if (isSegmentedMode()) return endSegment()
    if (mode === 'polyline') return endPolyline()
    if (mode === 'spline') return endSpline()
    if (mode === 'nurbs') return endNurbs()
    if (mode === 'annotation-leader') return endAnnotationLeader()
    if (mode === 'measure-area') return endMeasureArea()
    if (mode === 'extrude-surface' || mode === 'revolve-surface') return endSurfaceProfile()
    return { ok: false }
  }

  function endPolyline() {
    if (mode !== 'polyline') return { ok: false, message: '当前不在多段线拾取模式。' }
    if (picked.length < 2) {
      say('多段线至少需要 2 个点。', 'warn')
      return { ok: false, message: '多段线至少需要 2 个点。' }
    }
    const vertices = []
    for (const id of picked) {
      const position = pointPositionOf(id)
      if (position === null) {
        say(`点 ${id} 已不存在，请重新点选。`, 'error')
        return { ok: false, message: '顶点缺失。' }
      }
      vertices.push(position)
    }
    return commit(curveCreateSpec({ kind: 'polyline', vertices, closed: false }), '多段线')
  }

  function endSpline() {
    if (mode !== 'spline') return { ok: false, message: '当前不在样条拾取模式。' }
    if (picked.length < 2) {
      say('样条至少需要 2 个点。', 'warn')
      return { ok: false, message: '样条至少需要 2 个点。' }
    }
    // 命令只创建开放样条；闭合样条留给后续 UI（契约为 closed:false）。
    const fitPoints = []
    for (const id of picked) {
      const position = pointPositionOf(id)
      if (position === null) {
        say(`点 ${id} 已不存在，请重新点选。`, 'error')
        return { ok: false, message: '拟合点缺失。' }
      }
      fitPoints.push(position)
    }
    return commit(curveCreateSpec({ kind: 'spline', fitPoints, closed: false }), '样条')
  }

  /**
   * 结束 NURBS 极点拾取（Enter / 双击）：≥2 点后打开次数/周期对话框。
   *
   * 节点不在这里生成——对话框按用户填的次数用 clamped uniform 推导 knots/mults；
   * 次数不足/极点重复由服务端写闸门最终兜底。
   */
  function endNurbs() {
    if (mode !== 'nurbs') return { ok: false, message: '当前不在 NURBS 极点拾取模式。' }
    if (picked.length < 2) {
      say('NURBS 曲线至少需要 2 个极点。', 'warn')
      return { ok: false, message: 'NURBS 曲线至少需要 2 个极点。' }
    }
    const opener = dialogActions.nurbs
    // finish() 会清空 picked：先摘出极点 id 再结束拾取，顺序反了就会把空数组交给对话框。
    const pointIds = [...picked]
    if (typeof opener !== 'function') {
      const message = '当前环境没有 NURBS 参数对话框。'
      say(message, 'error')
      finish()
      return { ok: false, message }
    }
    finish()
    try {
      return Promise.resolve(opener(pointIds)).catch((error) => ({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }))
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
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

  /** 引线结束（Enter/双击）：≥2 点后打开文字/字高对话框；不足留在拾取模式。 */
  function endAnnotationLeader() {
    if (mode !== 'annotation-leader') {
      return { ok: false, message: '当前不在引线拾取模式。' }
    }
    if (picked.length < 2) {
      const message = `引线至少需要 2 个点（当前 ${picked.length} 个）。`
      say(message, 'warn')
      return { ok: false, message }
    }
    return openAnnotationDialog('annotationLeader', [...picked])
  }

  /** 面积测量结束（Enter/双击）：≥3 点后计算并显示，不写文档。 */
  function endMeasureArea() {
    if (mode !== 'measure-area') {
      return { ok: false, message: '当前不在面积测量模式。' }
    }
    if (picked.length < 3) {
      const message = `面积测量至少需要 3 个点（当前 ${picked.length} 个）。`
      say(message, 'warn')
      return { ok: false, message }
    }
    return finishMeasurement('measureArea', [...picked])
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
      void (isSegmentedMode()
        ? endSegment()
        : mode === 'polyline'
          ? endPolyline()
          : mode === 'spline'
            ? endSpline()
            : mode === 'nurbs'
              ? endNurbs()
              : mode === 'annotation-leader'
                ? endAnnotationLeader()
                : mode === 'measure-area'
                  ? endMeasureArea()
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
    startLoftSurface,
    startSweepSurface,
    startPatchSurface,
    startCircle,
    startArc,
    startEllipse,
    startSpline,
    startNurbs,
    // 注释/只读测量（P217）。
    startAnnotationDimension,
    startAnnotationText,
    startAnnotationLeader,
    startAnnotationLevel,
    startMeasureDistance,
    startMeasureAngle,
    startMeasureArea,
    handlePick,
    handleDoubleClick,
    endPolyline,
    endSpline,
    endNurbs,
    endAnnotationLeader,
    endMeasureArea,
    endSurfaceProfile,
    endSegment,
    cancel,
    isActive,
    getMode: () => mode,
    getPicked: () => [...picked],
    getSegments: () => segments.map((segment) => [...segment]),
    dispose,
  }
}
