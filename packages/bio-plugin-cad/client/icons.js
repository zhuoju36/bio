/**
 * Ribbon 图标。
 *
 * 内联 SVG 字符串：插件不该强迫宿主引入图标库或外部资源。
 * 风格统一为 **1.6px 描边、无填充**——细线稿，与 AutoCAD 的工具栏一致。
 */

const svg = (body) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ` +
  `stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`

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
  /** 导出：向下箭头到托盘 */
  export: svg('<path d="M12 3v10M8 9l4 4 4-4M4 17v3h16v-3"/>'),
}

/** 取图标；未知 id 返回一个占位方框（宁可显示空框，也不要崩）。 */
export function iconOf(id) {
  return ICONS[id] ?? svg('<rect x="5" y="5" width="14" height="14" stroke-dasharray="2 2"/>')
}
