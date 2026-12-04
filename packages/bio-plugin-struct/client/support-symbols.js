/**
 * 支座**逐自由度**符号的纯几何（不 import three、不碰 DOM）。
 *
 * 需求：约束状态一眼可读，而不是"一个墩子按预设猜"。因此支座符号不再由
 * `supportKindOf` 的粗分类决定，而是直接由结点支座属性的 `fixed` 掩码与
 * `springs` 生成：
 *
 *  - **平动固定**（掩码位 0–2）：沿对应轴一支直箭头，箭头根部贴一小块挡板
 *    （在 `scene.js` 里补），颜色用 `palette.axisX/Y/Z`。方向约定：
 *    `uX = +x`、`uY = +y`、`uZ = −z`（向下）——与"支座在地面一侧、不能画进
 *    模型里"一致；有局部轴时用**局部轴的方向余弦**，位序不变。
 *  - **转动固定**（掩码位 3–5）：绕对应轴的一段圆弧（约 270°）+ 端部箭头，
 *    圆心沿轴向外错开 `0.35u`，避免三个环在节点处重叠成一团。形状与直箭头
 *    明确不同：直箭头 = 平动，环 = 转动。
 *  - **弹簧自由度**（`springs[dof] > 0`）：沿该自由度轴一段短螺旋，颜色用
 *    `palette.spring`。与固定符号形状、颜色都不同。
 *  - 无约束的自由度**不画**。
 *
 * 坐标：节点坐标是米，`unit` 是随模型尺寸变化的符号尺度（米）。所有尺寸
 * 都乘以 `unit`，模型放大后符号不会缩成一个点。
 *
 * 数据源是**结点属性**（ADR-0057）：输入的 `record = { joint, support, csys }`，
 * 约束掩码 / 弹簧来自 `support`，局部轴来自 `csys`。局部轴只查**形状**
 * （三行长度为 3 的有限数）：单位性 / 正交性 / 右手性由文档校验器负责；
 * 形状坏掉时退回全局轴，绝不把 NaN 带进 three 的矩阵。
 */

/** 六个自由度的短名（与 UI 复选框、图例一致；不翻译）。 */
export const SUPPORT_DOF_NAMES = Object.freeze(['UX', 'UY', 'UZ', 'RX', 'RY', 'RZ'])

/** 六个自由度的轴下标：0–2 = x/y/z 平动，3–5 = x/y/z 转动。 */
const DOF_AXIS_INDEX = Object.freeze([0, 1, 2, 0, 1, 2])

/** 轴下标 → 调色板键（实体模式）与线框色键。 */
const AXIS_COLOR_KEY = Object.freeze(['axisX', 'axisY', 'axisZ'])

/** 节点坐标是否合法（三行有限数）。 */
function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/** 结点局部坐标系的形状守卫：只查三行是不是三个有限数。 */
export function supportLocalAxes(axes) {
  if (
    axes !== null &&
    typeof axes === 'object' &&
    isVec3(axes.x) &&
    isVec3(axes.y) &&
    isVec3(axes.z)
  ) {
    // 拷贝：调用方（three 的对象）不应持有文档对象引用，避免外部改动串进来。
    return { x: [...axes.x], y: [...axes.y], z: [...axes.z] }
  }
  return { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
}

/** 6 位掩码归一：非整数 / 越界按 0（校验器负责报错，这里只负责画得出来）。 */
export function supportFixedMask(value) {
  return Number.isInteger(value) && value >= 0 && value <= 0b111111 ? value : 0
}

/** 6 个弹簧刚度归一：非有限 / 负数按 0（不可画的刚度不画，不静默改变符号）。 */
export function supportSpringValues(value) {
  return Array.from({ length: 6 }, (_unused, index) => {
    const stiffness = Array.isArray(value) ? value[index] : undefined
    return typeof stiffness === 'number' && Number.isFinite(stiffness) && stiffness > 0
      ? stiffness
      : 0
  })
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(vector, factor) {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor]
}

function negate(vector) {
  // 用 0-v 而不是 -v：避免把 0 变成 -0，深比较 / JSON 里会出现无意义差异。
  return vector.map((value) => (value === 0 ? 0 : -value))
}

/** 与 `direction` 垂直的单位向量（挑一个与它最不平行的坐标轴做叉积）。 */
export function perpendicularUnit(direction) {
  const [x, y, z] = direction
  const axis = Math.abs(x) <= Math.abs(y) && Math.abs(x) <= Math.abs(z) ? [1, 0, 0] : Math.abs(y) <= Math.abs(z) ? [0, 1, 0] : [0, 0, 1]
  const cross = [
    direction[1] * axis[2] - direction[2] * axis[1],
    direction[2] * axis[0] - direction[0] * axis[2],
    direction[0] * axis[1] - direction[1] * axis[0],
  ]
  const length = Math.hypot(...cross)
  return length > 1e-9 ? scale(cross, 1 / length) : [0, 0, -1]
}

/** 圆弧上一点：圆心 + 半径·(cosθ·u + sinθ·v)。 */
export function rotationArcPoint(symbol, theta) {
  const cosine = Math.cos(theta)
  const sine = Math.sin(theta)
  return add(
    symbol.center,
    add(scale(symbol.basisU, symbol.radius * cosine), scale(symbol.basisV, symbol.radius * sine)),
  )
}

/** 圆弧在 θ 处的单位切向量（用于箭头朝向）。 */
export function rotationArcTangent(symbol, theta) {
  const cosine = Math.cos(theta)
  const sine = Math.sin(theta)
  return add(scale(symbol.basisU, -sine), scale(symbol.basisV, cosine))
}

/**
 * 一个支座 → 逐自由度符号列表。
 *
 * @param {{joint?:number, support?:{fixed?:number, springs?:readonly number[]},
 *   csys?:{x:number[],y:number[],z:number[]}}} record
 *   结点支座记录（只读这里声明到的字段）
 * @param {number[]} node 节点坐标（米）
 * @param {number} unit 符号尺度（米）
 * @returns {{
 *   axes: {x:number[],y:number[],z:number[]},
 *   mask: number,
 *   springs: number[],
 *   unit: number,
 *   symbols: object[],
 * }} `symbols` 每项 `kind` ∈ `translation` / `rotation` / `spring`，`dof` 0–5。
 */
export function supportDofSymbols(record, node, unit) {
  const safeUnit = Number.isFinite(unit) && unit > 0 ? unit : 0.3
  const anchor = isVec3(node) ? node : [0, 0, 0]
  // 支座是结点属性：掩码 / 弹簧在 `support` 上，局部轴在 `csys` 上。
  const support = record?.support
  const axes = supportLocalAxes(record?.csys)
  const axisRows = [axes.x, axes.y, axes.z]
  const mask = supportFixedMask(support?.fixed)
  const springs = supportSpringValues(support?.springs)
  const symbols = []

  // ── 平动固定：直箭头沿轴向外；uZ 朝下（−z）───────────────
  for (let dof = 0; dof < 3; dof += 1) {
    if (((mask >> dof) & 1) !== 1) continue
    const axisIndex = DOF_AXIS_INDEX[dof] ?? 0
    const axis = axisRows[axisIndex] ?? [0, 0, 1]
    // 位序 [uX,uY,uZ] 对应 +x/+y/−z：支座在地面一侧，竖向箭头不能画进模型。
    const direction = axisIndex === 2 ? negate(axis) : axis
    symbols.push({
      kind: 'translation',
      dof,
      axisIndex,
      axis: ['x', 'y', 'z'][axisIndex],
      colorKey: AXIS_COLOR_KEY[axisIndex],
      direction,
      // 起点离开节点 0.55u：普通柱截面半宽约 0.5–0.7u，再近会把箭头埋进
      // 构件里，截图/旋转后看不出约束方向。
      origin: add(anchor, scale(direction, 0.55 * safeUnit)),
      length: 1.15 * safeUnit,
      // 端部挡板尺寸：箭头根部一小块，读作"顶住地面/约束面"。
      stopSize: 0.26 * safeUnit,
    })
  }

  // ── 转动固定：绕轴圆弧 + 箭头；圆心沿轴错开，避免三环重叠 ──
  for (let dof = 3; dof < 6; dof += 1) {
    if (((mask >> dof) & 1) !== 1) continue
    const axisIndex = DOF_AXIS_INDEX[dof] ?? 0
    const normal = axisRows[axisIndex] ?? [0, 0, 1]
    // 环平面基：取另外两个局部轴（右手顺序循环），u × v = normal。
    const basisU = axisRows[(axisIndex + 1) % 3] ?? [0, 1, 0]
    const basisV = axisRows[(axisIndex + 2) % 3] ?? [0, 0, 1]
    // 环半径必须大于构件半宽，否则整圈都埋在柱/梁里；圆心再沿轴错开 0.55u。
    const radius = 0.85 * safeUnit
    const symbol = {
      kind: 'rotation',
      dof,
      axisIndex,
      axis: ['x', 'y', 'z'][axisIndex],
      colorKey: AXIS_COLOR_KEY[axisIndex],
      center: add(anchor, scale(normal, 0.55 * safeUnit)),
      normal,
      basisU,
      basisV,
      radius,
      tube: 0.06 * safeUnit,
      startAngle: Math.PI * 0.25,
      arc: Math.PI * 1.5,
    }
    const endAngle = symbol.startAngle + symbol.arc
    symbol.head = {
      position: rotationArcPoint(symbol, endAngle),
      direction: rotationArcTangent(symbol, endAngle),
      length: 0.34 * safeUnit,
    }
    symbols.push(symbol)
  }

  // ── 弹簧自由度：沿轴短螺旋（与固定符号形状、颜色都不同）─────────
  for (let dof = 0; dof < 6; dof += 1) {
    const stiffness = springs[dof] ?? 0
    if (stiffness <= 0) continue
    const axisIndex = DOF_AXIS_INDEX[dof] ?? 0
    const axis = axisRows[axisIndex] ?? [0, 0, 1]
    const direction = dof < 3 && axisIndex === 2 ? negate(axis) : axis
    symbols.push({
      kind: 'spring',
      dof,
      axisIndex,
      axis: ['x', 'y', 'z'][axisIndex],
      colorKey: 'spring',
      direction,
      origin: add(anchor, scale(direction, 0.6 * safeUnit)),
      length: 1.0 * safeUnit,
      radius: 0.16 * safeUnit,
      coils: 5,
      stiffness,
    })
  }

  return { axes, mask, springs, unit: safeUnit, symbols }
}

/**
 * 文档 → 视口要画的**结点支座记录**（ADR-0057）。
 *
 * 支座不再是独立实体：每条记录的身份是 **joint id**，属性在 `support`，
 * 局部轴在 `csys`。只返回真正带支座的结点；坐标由调用方按 joint id 从
 * 派生结点表 / 文档 joint 里取（这里不做几何索引）。
 *
 * @param {{joints?: readonly {id?:number, support?:object, csys?:object}[]} | null | undefined} document
 * @returns {Array<{joint:number, support:object, csys?:object}>}
 */
export function supportJointsOf(document) {
  const joints = Array.isArray(document?.joints) ? document.joints : []
  const records = []
  for (const joint of joints) {
    if (joint === null || typeof joint !== 'object') continue
    if (joint.support === undefined) continue
    if (!Number.isInteger(joint.id) || joint.id <= 0) continue
    records.push({
      joint: joint.id,
      support: joint.support,
      ...(joint.csys === undefined ? {} : { csys: joint.csys }),
    })
  }
  return records
}

/**
 * 符号数量统计（给单测 / 视口诊断用；不参与绘制）。
 *
 * @param {readonly object[]} symbols
 * @returns {{translation:number, rotation:number, spring:number}}
 */
export function countSupportSymbols(symbols) {
  const counts = { translation: 0, rotation: 0, spring: 0 }
  for (const symbol of Array.isArray(symbols) ? symbols : []) {
    const kind = symbol?.kind
    if (kind === 'translation' || kind === 'rotation' || kind === 'spring') counts[kind] += 1
  }
  return counts
}
