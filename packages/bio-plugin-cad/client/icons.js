/**
 * Ribbon 图标。
 *
 * 内联 SVG 字符串：插件不该强迫宿主引入图标库或外部资源。
 * 风格统一为 **1.6px 描边、无填充**——细线稿，与 AutoCAD 的工具栏一致。
 */

const svg = (body) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ` +
  `stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`

/** 标注样式底图：尺寸标注（样式/当前样式共用，靠下方附加符号区分）。 */
const DIM_STYLE_BASE =
  '<path d="M4 5v6M20 5v6"/>' +
  '<path d="M4 8h16"/>' +
  '<path d="M7 5.5 4 8l3 2.5M17 5.5 20 8l-3 2.5"/>'

/** 文字样式底图：文字 T（样式/当前样式共用，靠下方附加符号区分）。 */
const TEXT_STYLE_BASE = '<path d="M5 4h14v3M12 4v8M8.5 12h7"/>'

/** 样式参数滑杆（表示"样式管理"）。 */
const STYLE_SLIDERS =
  '<path d="M5 16h14M5 20h14"/>' +
  '<circle cx="9" cy="16" r="1.4"/>' +
  '<circle cx="15" cy="20" r="1.4"/>'

/** 当前值勾选（表示"当前样式"）。 */
const STYLE_CURRENT_CHECK = '<path d="M8 17l3 3 5-6"/>'

export const ICONS = {
  // ── 绘制 ────────────────────────────────────────────────
  /** 点：一个实心点加十字准线 */
  point: svg('<circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>' +
    '<path d="M12 3v5M12 16v5M3 12h5M16 12h5"/>'),
  /** 线段：斜线，两端点 */
  line: svg('<path d="M5 19 19 5"/>' +
    '<circle cx="5" cy="19" r="1.6" fill="currentColor" stroke="none"/>' +
    '<circle cx="19" cy="5" r="1.6" fill="currentColor" stroke="none"/>'),
  /** 圆：圆 + 圆心 */
  circle: svg('<circle cx="12" cy="12" r="8"/>' +
    '<circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>'),
  /** 圆弧：上半圆 + 端点 */
  arc: svg('<path d="M4 17a8 8 0 0 1 16 0"/>' +
    '<circle cx="4" cy="17" r="1.6" fill="currentColor" stroke="none"/>' +
    '<circle cx="20" cy="17" r="1.6" fill="currentColor" stroke="none"/>'),
  /** 矩形：矩形 + 对角点 */
  rectangle: svg('<rect x="4" y="6" width="16" height="12" rx="0.5"/>' +
    '<circle cx="4" cy="18" r="1.4" fill="currentColor" stroke="none"/>' +
    '<circle cx="20" cy="6" r="1.4" fill="currentColor" stroke="none"/>'),
  /** 多段线：折线 + 顶点 */
  polyline: svg('<path d="M3 18l5-8 5 5 8-9"/>' +
    '<circle cx="3" cy="18" r="1.4" fill="currentColor" stroke="none"/>' +
    '<circle cx="8" cy="10" r="1.4" fill="currentColor" stroke="none"/>' +
    '<circle cx="13" cy="15" r="1.4" fill="currentColor" stroke="none"/>' +
    '<circle cx="21" cy="6" r="1.4" fill="currentColor" stroke="none"/>'),

  // ── 捕捉 ────────────────────────────────────────────────
  /** 端点捕捉：方框标记（AutoCAD 的记号） */
  snapEndpoint: svg('<rect x="7" y="7" width="10" height="10"/>' +
    '<path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'),
  /** 中点捕捉：三角标记（AutoCAD 的记号） */
  snapMidpoint: svg('<path d="M12 6l7 12H5z"/>'),
  /** 交点捕捉：叉标记（AutoCAD 的记号） */
  snapIntersection: svg('<path d="M7 7l10 10M17 7L7 17"/>'),

  // ── 编辑 ────────────────────────────────────────────────
  /** 选择：箭头光标 */
  select: svg('<path d="M5 3l14 8-6 1.5L10 19z"/>'),
  /** 删除：垃圾桶 */
  delete: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'),
  /** 炸开：一个整体裂成几段 */
  explode: svg('<path d="M12 12 4 5M12 12l9-4M12 12l-6 8"/>' +
    '<circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>'),
  /** 打断：一条线中间裂开，两个断口 */
  break: svg('<path d="M3 12h6M15 12h6"/><path d="M9 8v8M15 8v8"/>'),
  /** 交点打断：交叉处留缺口（X 的四条笔画都不画到中心） */
  intersectBreak: svg('<path d="M3 3l6 6M15 15l6 6M21 3l-6 6M9 15l-6 6"/>'),
  /** 修剪：左侧是保留的实线，右侧是被剪掉的虚线 */
  trim: svg('<path d="M3 4v16"/><path d="M3 12h8"/><path d="M14 12h7" stroke-dasharray="2 3"/>'),
  /** 延伸：线朝右侧边界伸出箭头 */
  extend: svg('<path d="M21 4v16"/><path d="M3 12h9"/><path d="M10 8l4 4-4 4"/>'),
  /** 批量修剪：两条线一起剪掉外侧 */
  batchTrim: svg('<path d="M3 4v16"/><path d="M3 9h8M3 15h8"/>' +
    '<path d="M14 9h6M14 15h6" stroke-dasharray="2 3"/>'),
  /** 移动：四向箭头 */
  move: svg('<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>'),
  /** 复制：两张叠放的纸 */
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="1"/><path d="M15 9V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h4"/>'),
  /** 镜像：形状与它的镜像，中间一条轴 */
  mirror: svg('<path d="M12 3v18" stroke-dasharray="2 3"/>' +
    '<path d="M9 6L4 12l5 6zM15 6l5 6-5 6z"/>'),
  /** 旋转：环形箭头 */
  rotate: svg('<path d="M20 12a8 8 0 1 1-2.7-6"/><path d="M20 4v5h-5"/>'),
  /** 缩放：从角落放大 */
  scale: svg('<rect x="3" y="3" width="8" height="8"/>' +
    '<path d="M13 21h8v-8"/><path d="M11 11l10 10"/>'),
  /** 定数等分：一条线上均匀的点 */
  divide: svg('<path d="M3 12h18"/>' +
    '<circle cx="9" cy="12" r="1.6" fill="currentColor" stroke="none"/>' +
    '<circle cx="15" cy="12" r="1.6" fill="currentColor" stroke="none"/>' +
    '<path d="M9 8v8M15 8v8" stroke-dasharray="1 2"/>'),
  /** 定距等分：尺子刻度 */
  measure: svg('<rect x="3" y="9" width="18" height="6" rx="0.5"/>' +
    '<path d="M7 9v3M11 9v3M15 9v3M19 9v3"/>'),
  /** 圆心捕捉：圆 + 中心点 */
  snapCenter: svg('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>'),
  /** 象限点捕捉：菱形 */
  snapQuadrant: svg('<path d="M12 4l6 8-6 8-6-8z"/>'),
  /** 垂足捕捉：直角符号 */
  snapPerpendicular: svg('<path d="M5 6v13h13"/><path d="M5 13h6v6" stroke-dasharray="2 3"/>'),
  /** 切点捕捉：圆 + 切线 */
  snapTangent: svg('<circle cx="11" cy="13" r="5"/><path d="M4 5l16 6"/>'),
  /** 最近点捕捉：沙漏 */
  snapNearest: svg('<path d="M6 4h12l-6 8 6 8H6l6-8z"/>'),
  /** 对象捕捉总开关：靶心 + 方点 */
  osnap: svg('<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>' +
    '<path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'),
  /** 正交：直角 */
  ortho: svg('<path d="M5 19V6h13"/><path d="M5 13h7v6" stroke-dasharray="2 3"/>'),
  /** 栅格：点阵 */
  grid: svg('<path d="M4 9h16M4 15h16M9 4v16M15 4v16"/>'),
  /** 环形阵列：圆心周围一圈副本 */
  arrayPolar: svg('<circle cx="12" cy="12" r="2"/>' +
    '<circle cx="12" cy="4" r="1.6" fill="currentColor" stroke="none"/>' +
    '<circle cx="19.5" cy="16" r="1.6" fill="currentColor" stroke="none"/>' +
    '<circle cx="4.5" cy="16" r="1.6" fill="currentColor" stroke="none"/>' +
    '<path d="M13 7a7 7 0 0 1 5.6 4" stroke-dasharray="2 3"/>'),
  /** 阵列：网格 */
  array: svg('<rect x="4" y="4" width="5" height="5"/><rect x="15" y="4" width="5" height="5"/>' +
    '<rect x="4" y="15" width="5" height="5"/><rect x="15" y="15" width="5" height="5"/>'),
  /** 圆角：圆角过的角 */
  fillet: svg('<path d="M4 20V12a8 8 0 0 1 8-8h8"/>'),
  /** 倒角：切掉一角的斜边 */
  chamfer: svg('<path d="M4 20V13l9-9h7"/>'),
  /** 批量延伸：两条线一起伸向边界 */
  batchExtend: svg('<path d="M21 4v16"/><path d="M3 9h9M3 15h9"/>' +
    '<path d="M13 6l3 3-3 3M13 12l3 3-3 3"/>'),
  /** 撤销：左弯箭头 */
  undo: svg('<path d="M9 7H5V3"/><path d="M5 7a9 9 0 1 1 3 15"/>'),
  /** 重做：右弯箭头 */
  redo: svg('<path d="M15 7h4V3"/><path d="M19 7a9 9 0 1 0-3 15"/>'),

  // ── 视图 / 文件 ─────────────────────────────────────────
  /** 适应窗口：四向展开 */
  fit: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>' +
    '<rect x="9" y="9" width="6" height="6"/>'),
  /** 导出：向上箭头离开托盘 */
  export: svg('<path d="M12 13V3M8 7l4-4 4 4M4 17v3h16v-3"/>'),
  /** 打开：文件夹 */
  open: svg('<path d="M3 7h7l2 2h9v10H3z"/><path d="M3 7V5h6l2 2"/>'),
  /** 保存：软盘 */
  save: svg('<path d="M4 4h13l3 3v13H4z"/><path d="M8 4v6h8V4M8 14h8v6H8z"/>'),
  /** 另存为：软盘 + 铅笔 */
  saveAs: svg('<path d="M4 4h10l2 2v13H4z"/><path d="M8 4v5h6V4"/><path d="M13 21l7-7 2 2-7 7-3 1z"/>'),
  /** 图层：叠放的层 */
  layers: svg('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  /** 新建图层：层 + 加号 */
  layerNew: svg('<path d="M12 3l8 4.5-8 4.5-8-4.5z"/><path d="M3 12l8 4.5 4-2.3"/><path d="M18 15v6M15 18h6"/>'),
  /** 当前图层：层 + 勾 */
  layerCurrent: svg('<path d="M12 3l8 4.5-8 4.5-8-4.5z"/><path d="M3 12l8 4.5 3-1.7"/><path d="M15 17l2 2 4-4"/>'),
  /** 更改图层：层 + 箭头 */
  layerAssign: svg('<path d="M12 3l8 4.5-8 4.5-8-4.5z"/><path d="M3 12l8 4.5"/><path d="M15 14v6M12 17l3 3 3-3"/>'),
  /** 显示/隐藏：眼睛 */
  layerVisibility: svg('<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/>'),
  /** 块：立方体 */
  blockCreate: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12L4 7.5M12 12v9"/>'),
  blockInsert: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12L4 7.5M12 12v9"/><path d="M18 17l2 2 4-4"/>'),
  /** 块管理器：立方体 + 列表线（定义与实例分开看） */
  blockManager: svg('<path d="M11 3l6 3.4v6.8L11 16.6 5 13.2V6.4z"/><path d="M11 10l6-3.4M11 10 5 6.6M11 10v6.6"/>' +
    '<path d="M13 17h8M13 20h8"/>'),
  /** 编辑块：立方体 + 铅笔 */
  blockEdit: svg('<path d="M10 3l6 3.4v6.8L10 16.6 4 13.2V6.4z"/><path d="M10 10l6-3.4M10 10 4 6.6M10 10v6.6"/>' +
    '<path d="M14 21l5-5 2 2-5 5-3 1z"/>'),
  /** 保存块编辑：立方体 + 勾 */
  blockEditSave: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12L4 7.5M12 12v9"/>' +
    '<path d="M14 17l2 2 4-4"/>'),
  /** 取消块编辑：立方体 + 叉 */
  blockEditCancel: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12L4 7.5M12 12v9"/>' +
    '<path d="M14 15l5 5M19 15l-5 5"/>'),
  /** 组：两个方框 + 括线 */
  groupCreate: svg('<rect x="4" y="4" width="6" height="6"/><rect x="14" y="14" width="6" height="6"/><path d="M4 14v6h6M20 10V4h-6"/>'),
  groupSelect: svg('<rect x="3" y="3" width="18" height="18" rx="1"/><rect x="7" y="7" width="10" height="10"/>'),
  groupUngroup: svg('<rect x="3" y="3" width="8" height="8"/><rect x="13" y="13" width="8" height="8"/><path d="M15 3l6 6M21 3l-6 6"/>'),
  groupManager: svg('<rect x="3" y="5" width="18" height="14" rx="1"/><path d="M3 9h18M9 9v10"/>'),
  /** 特性：滑块 */
  properties: svg('<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="7" cy="17" r="2"/>'),
  matchProperties: svg('<path d="M4 5h8v8H4z"/><path d="M12 19h8v-8"/><path d="M14 12l6-6"/>'),
  /** 复制（剪贴板）：两张纸 */
  clone: svg('<rect x="9" y="9" width="11" height="11" rx="1"/><path d="M15 9V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h4"/>'),
  paste: svg('<path d="M9 4h6v3H9z"/><path d="M9 5H6v16h12V5h-3"/><path d="M9 13h6M9 17h4"/>'),
  /** 标注：尺寸线 */
  dimLinear: svg('<path d="M4 8v8M20 8v8"/><path d="M4 12h16"/><path d="M7 9l-3 3 3 3M17 9l3 3-3 3"/>'),
  dimAligned: svg('<path d="M5 19L19 5"/><path d="M3 15l2 2M17 7l2-2"/><path d="M6 12l3 3M12 6l3 3"/>'),
  dimRadius: svg('<circle cx="12" cy="12" r="8"/><path d="M12 12l5-5"/><path d="M12 12h4v-4"/>'),
  dimDiameter: svg('<circle cx="12" cy="12" r="8"/><path d="M5 19L19 5"/><path d="M5 15l4 4M15 5l4 4"/>'),
  dimAngular: svg('<path d="M4 19l7-12 9 12"/><path d="M8 19a5 5 0 0 1 6 0"/>'),
  /** 标注样式：尺寸标注 + 样式参数（滑杆） */
  dimStyle: svg(DIM_STYLE_BASE + STYLE_SLIDERS),
  /** 当前标注样式：尺寸标注 + 勾选（当前值） */
  dimStyleCurrent: svg(DIM_STYLE_BASE + STYLE_CURRENT_CHECK),
  /** 文字：T */
  text: svg('<path d="M5 5h14v3M12 5v14M8 19h8"/>'),
  /** 文字样式：文字 T + 样式参数（滑杆） */
  textStyle: svg(TEXT_STYLE_BASE + STYLE_SLIDERS),
  /** 当前文字样式：文字 T + 勾选（当前值） */
  textStyleCurrent: svg(TEXT_STYLE_BASE + STYLE_CURRENT_CHECK),
  /** 引线：折线 + 文字块 */
  leader: svg('<path d="M3 19l6-8 4 2 6-7"/><circle cx="3" cy="19" r="1.4"/><path d="M14 16h7v4h-7z"/>'),
  /** 布局：页面 + 视口 */
  layoutNew: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><rect x="6" y="7" width="12" height="10"/><path d="M14 18v-4M12 16h4v4"/>'),
  layoutRename: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M6 8h7M6 12h5"/><path d="M14 17l5-5 2 2-5 5-3 1z"/>'),
  layoutDelete: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M8 8h8M12 8v8M8 12h8"/>'),
  layoutManager: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 8h18M9 8v12M9 12h12"/>'),
  viewportNew: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><rect x="7" y="8" width="10" height="8"/><path d="M17 12h4M19 10v4"/>'),
  viewportDelete: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><rect x="7" y="8" width="10" height="8"/><path d="M17 9l4 4M21 9l-4 4"/>'),
  viewportScale: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><rect x="7" y="8" width="10" height="8"/><path d="M17 15l4-4M18 11h3v3"/>'),
  viewportFit: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M7 9V7h2M17 15v2h-2M7 15v2h2M17 9V7h-2"/>'),
  spaceModel: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12L4 7.5M12 12v9"/>'),
  spaceLayout: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 8h18"/>'),
  spaceToggle: svg('<path d="M4 12h16"/><path d="M4 6h7M4 18h7M13 6h7M13 18h7"/>'),
  /** 外部参照：文件 + 箭头 */
  xrefAttach: svg('<path d="M5 3h9l5 5v13H5z"/><path d="M14 3v5h5"/><path d="M8 14l4-3 4 3-4 3z"/>'),
  xrefManage: svg('<path d="M5 3h9l5 5v13H5z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>'),
  xrefReload: svg('<path d="M5 3h9l5 5v13H5z"/><path d="M14 3v5h5"/><path d="M10 13a3 3 0 1 1-1 5"/><path d="M8 15v3h3"/>'),
  xrefUnload: svg('<path d="M5 3h9l5 5v13H5z"/><path d="M14 3v5h5"/><path d="M9 12h6M9 16h6"/>'),
  /** 偏移：双平行曲线 + 间距箭头 */
  offset: svg('<path d="M5 17a12 12 0 0 1 12-12"/><path d="M9 19a10 10 0 0 1 10-10" stroke-dasharray="2.5 2"/><path d="M10 10l4 4"/>'),
}

/** 取图标；未知 id 返回一个占位方框（宁可显示空框，也不要崩）。 */
export function iconOf(id) {
  return ICONS[id] ?? svg('<rect x="5" y="5" width="14" height="14" stroke-dasharray="2 2"/>')
}
