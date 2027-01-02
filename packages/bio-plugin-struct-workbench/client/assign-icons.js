/**
 * 「指定」页命令图标（P7.3.2 后续）。
 *
 * 这些按钮默认落回"标题首字"图标（截/材/端…），同组里五个按钮全是汉字，
 * 扫视时很难区分。这里用 24×24 描边图标，一条命令一个语义：
 * 节点轴 / 约束 / 坐标、框架截面 / 材料 / 释放 / 局部轴 / 细分 / 变截面 /
 * 反转连接、连接弹簧、面截面 / 厚度 / 行为 / 反转局部轴、体块材料 / 分析提示。
 *
 * 只用 `currentColor` 描边，不写 hex，交给功能区按 enabled/disabled 状态
 * 继承颜色；图标本身不参与布局宽度（ribbon 给固定 22/24px 槽）。
 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round">${body}</svg>`

export const ASSIGN_ICONS = Object.freeze({
  // 节点局部轴：中心结点 + X/Y/Z 三支轴。
  nodeAxes: svg(
    '<circle cx="8" cy="16" r="1.6"/><path d="M8 16V5"/><path d="M8 16l9 4"/>' +
      '<path d="M8 16l7-9"/><path d="M5 7l3-3 3 3"/><path d="M14 7l3 3"/>',
  ),
  // 节点坐标：十字准星 + 中心方块（"按数值改一个坐标点"）。
  nodeCoordinates: svg(
    '<path d="M3 12h6M15 12h6M12 3v6M12 15v6"/>' +
      '<rect x="9" y="9" width="6" height="6" rx="1"/>',
  ),
  // 节点约束：支座三角 + 基础阴影线。
  nodeConstraints: svg(
    '<path d="M12 4v7"/><path d="M5 11h14l-7 7z"/><path d="M4 21h16"/><path d="M7 18l3-3M12 18l3-3M17 18l3-3"/>',
  ),
  // 节点弹簧：结点 + 上盖板 + 锯齿弹簧 + 下基础线（与支座图标明显区分）。
  jointSpring: svg(
    '<circle cx="12" cy="3.5" r="1.6"/><path d="M12 5.1V7"/><path d="M7 7h10"/>' +
      '<path d="M9 7l2 2-4 2 8 2-6 2 3 2"/><path d="M6 19h12"/>',
  ),
  // 节点附加质量：结点下挂一块附加质量（与弹簧的锯齿线区分）。
  jointMass: svg(
    '<circle cx="12" cy="3.5" r="1.6"/><path d="M12 5.1V8"/>' +
      '<path d="M7 8h10l2 9H5z"/><path d="M8 20h8"/>',
  ),
  // 框架截面：空心矩形 + 尺寸十字。
  frameSection: svg('<path d="M5 4h14v16H5z"/><path d="M5 12h14M12 4v16"/>'),
  // 材料：三层叠合（物理属性/密度/非线性）。
  material: svg(
    '<path d="M4 8l8-4 8 4-8 4z"/><path d="M4 12l8 4 8-4"/><path d="M4 16l8 4 8-4"/>',
  ),
  // 端部释放：梁两端空心铰。
  releases: svg(
    '<path d="M4 12h5M15 12h5"/><circle cx="11" cy="12" r="2"/><circle cx="13" cy="12" r="2"/>',
  ),
  // 局部轴/β：梁轴 + 转角弧。
  orientation: svg(
    '<path d="M4 18h16"/><path d="M8 18l5-9"/><path d="M13 9a6 6 0 0 1 5 3"/><path d="M16 7l2 2-2 2"/>',
  ),
  // 反转连接：两端节点 + 方向相反的两支箭头（交换 i / j）。
  reverseConnection: svg(
    '<circle cx="4" cy="8" r="1.5"/><circle cx="20" cy="16" r="1.5"/>' +
      '<path d="M7 8h11"/><path d="M15 5l3 3-3 3"/>' +
      '<path d="M17 16H6"/><path d="M9 13l-3 3 3 3"/>',
  ),
  // 反转局部轴：板片 + 回绕箭头 + 法向（提醒朝向由角点绕序决定）。
  reverseSurfaceAxes: svg(
    '<path d="M3 16l5-6h13l-5 6z"/>' +
      '<path d="M8 7a7 7 0 0 1 8 1"/><path d="M16 5v3h-3"/>' +
      '<path d="M12 12v6"/><path d="M9 15l3 3 3-3"/>',
  ),
  // 变截面：一端细、一端粗的梯形杆 + 杆轴。
  variableSection: svg('<path d="M3 10v4l18 5V5z"/><path d="M3 12h18"/>'),
  // 细分：一根梁被分成三段。
  segments: svg(
    '<path d="M3 12h18"/><path d="M7 8v8M12 8v8M17 8v8"/><path d="M3 8v8M21 8v8"/>',
  ),
  // 连接刚度：两个节点之间一根弹簧。
  linkStiffness: svg(
    '<circle cx="4" cy="12" r="1.5"/><circle cx="20" cy="12" r="1.5"/>' +
      '<path d="M6 12h2l1-3 2 6 2-6 2 6 1-3h2"/>',
  ),
  // 面截面：平行四边形板 + 厚度双线。
  surfaceSection: svg(
    '<path d="M3 15l6-7h12l-6 7z"/><path d="M6 18l6-7h12"/>',
  ),
  // 面厚度：侧视板 + 上下尺寸箭头。
  thickness: svg(
    '<path d="M6 4v16M18 4v16"/><path d="M6 8h12M6 16h12"/><path d="M12 4v4M12 16v4"/>',
  ),
  // 面行为：曲面网格（壳/板/膜）。
  surfaceBehavior: svg(
    '<path d="M3 15c4-6 8-8 18-6"/><path d="M3 19c4-6 8-8 18-6"/>' +
      '<path d="M8 8v12M13 6v12M18 7v12"/>',
  ),
  // 体块：等轴立方体。
  solid: svg(
    '<path d="M12 3l8 4v10l-8 4-8-4V7z"/><path d="M4 7l8 4 8-4"/><path d="M12 11v10"/>',
  ),
  // 体块分析提示：立方体 + 信息圆点。
  solidHint: svg(
    '<path d="M10 3l6 3v7l-6 3-6-3V6z"/><path d="M4 6l6 3 6-3"/><path d="M10 9v7"/>' +
      '<circle cx="19" cy="17" r="3"/><path d="M19 15.5v.2M19 17.5v1.5"/>',
  ),
})
