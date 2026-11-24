/**
 * 鼠标交互 profile（Rhino 习惯 / 旧 SAP 习惯）的**纯决策层**。
 *
 * 为什么单独一层：视口 `viewport.js` 依赖 three 与 `/vendor/jsm/**`，Node 测试
 * import 不了；而"哪个键在什么修饰键下旋转/平移/缩放、拖多远才算框选、
 * 框选是窗口还是交叉"全是**决策**，必须能在无浏览器环境里被钉住。视口只做
 * 两件事：把这里返回的动作名换成 `THREE.MOUSE.*` 常量、把事件坐标喂进来。
 *
 * ## 两个 profile
 *
 * | 操作 | `rhino`（默认，Rhino 习惯） | `sap`（旧方案，保留） |
 * |---|---|---|
 * | 左键点击 | 拾取（点空白清空） | 拾取 |
 * | 左键拖拽 | **框选**（不旋转） | 旋转 |
 * | 左键 + Shift | 追加选择 | 平移（沿用旧映射） |
 * | 滚轮 | 缩放 | 缩放 |
 * | 右键拖 | 旋转 | 无（右键=菜单） |
 * | 右键拖 + Shift | 平移 | 无 |
 * | 右键拖 + Ctrl | 缩放（dolly） | 无 |
 * | 中键拖 | 平移 | 平移 |
 * | 右键点击（不拖） | 上下文菜单 | 上下文菜单 |
 *
 * ## 返回值为什么是"动作名"而不是 three 常量
 *
 * `mouseButtonsFor` 返回 `'rotate' | 'pan' | 'dolly' | null`。视口把它映射成
 * `THREE.MOUSE.*` 写进 `controls.mouseButtons`。这样本模块不需要 import three，
 * 测试也不会因为 three 的打包形态（ESM/CJS）而跑不起来。
 *
 * ## 一个必须写下来的坑：OrbitControls 会互换修饰键语义
 *
 * 仓库里 vendored 的 `OrbitControls`（three 0.187）在 `_onMouseDown` 里：
 *
 *  - `mouseButtons.X = ROTATE` 且按住 Shift/Ctrl/Meta → **实际平移**；
 *  - `mouseButtons.X = PAN` 且按住 Shift/Ctrl/Meta → **实际旋转**。
 *
 * 所以"右键拖 + Shift 要平移"不能把 RIGHT 设成 PAN（那样会变成旋转），
 * 必须设成 ROTATE，让 OrbitControls 自己换成平移。`mouseButtonsFor` 返回的是
 * **最终要写进 `controls.mouseButtons` 的值**，这个互换已经算在里面。
 */

/** 允许的 profile；顺序即设置下拉里的顺序（Rhino 在前 = 默认）。 */
export const POINTER_PROFILES = Object.freeze(['rhino', 'sap'])

/** 默认 profile：用户要求"完全参考 Rhino，左键拖拽留给框选"。 */
export const DEFAULT_POINTER_PROFILE = 'rhino'

/** `value` 是否是合法 profile。 */
export function isPointerProfile(value) {
  return value === 'rhino' || value === 'sap'
}

/**
 * profile + 修饰键 → 要写进 `OrbitControls.mouseButtons` 的动作名。
 *
 * `null` = 该键不做任何相机操作（左键留给拾取/框选，右键留给菜单）。
 *
 * @param {unknown} profile 未知值按默认 `rhino` 处理（坏偏好不能把左键弄丢）
 * @param {{ shift?: boolean, ctrl?: boolean, meta?: boolean, drawing?: boolean }} [modifiers]
 * @returns {{ LEFT: 'rotate'|'pan'|'dolly'|null,
 *             MIDDLE: 'rotate'|'pan'|'dolly'|null,
 *             RIGHT: 'rotate'|'pan'|'dolly'|null }}
 */
export function mouseButtonsFor(profile, modifiers = {}) {
  const source = modifiers !== null && typeof modifiers === 'object' ? modifiers : {}
  const shift = source.shift === true
  const ctrl = source.ctrl === true
  const meta = source.meta === true
  const drawing = source.drawing === true

  // Ctrl 与 Meta 同义：macOS 上习惯用 Command。两者都按"缩放/切换选择"处理。
  const accel = ctrl || meta

  // 绘制态优先：左键归点画（状态机在 draw.js），相机一律不抢。
  // 右键也置空：绘制时右键语义是"取消绘制"，不该同时转视角。
  if (drawing) {
    return { LEFT: null, MIDDLE: 'pan', RIGHT: null }
  }

  if (profile === 'sap') {
    // 旧方案逐字保留：Shift+左键原本就把 LEFT 改成 PAN。
    // （OrbitControls 会再把它换成旋转，这是既有行为，本任务不改旧手感。）
    return {
      LEFT: shift ? 'pan' : 'rotate',
      MIDDLE: 'pan',
      RIGHT: null,
    }
  }

  // rhino（默认）：左键恒不做相机操作——点击拾取、拖拽框选。
  // 右键：Ctrl/Meta = dolly（缩放）；裸右键 = 旋转；Shift+右键也要写 ROTATE，
  // 由 OrbitControls 的"ROTATE + Shift → 平移"规则换成平移（见文件头）。
  return {
    LEFT: null,
    MIDDLE: 'pan',
    RIGHT: accel ? 'dolly' : 'rotate',
  }
}

/**
 * 该事件是否算"拖拽"（超过像素阈值）。
 *
 * 阈值存在的理由：右键菜单靠"按下与抬起位移 ≤ 4px"区分点击与拖拽；左键
 * 框选也要先超过阈值才画矩形，否则手一抖就闪一个零面积选框。
 *
 * @param {{x:number, y:number}|null|undefined} start
 * @param {{x:number, y:number}|null|undefined} end
 * @param {number} [thresholdPx=4] 严格大于才算拖拽
 * @returns {boolean} 缺坐标/非有限数一律 false（不能因为坏事件开始框选）
 */
export function isDrag(start, end, thresholdPx = 4) {
  if (start === null || start === undefined || end === null || end === undefined) return false
  const x0 = Number(start.x)
  const y0 = Number(start.y)
  const x1 = Number(end.x)
  const y1 = Number(end.y)
  if (![x0, y0, x1, y1].every(Number.isFinite)) return false
  const threshold = Number.isFinite(thresholdPx) && thresholdPx >= 0 ? thresholdPx : 4
  return Math.hypot(x1 - x0, y1 - y0) > threshold
}

/**
 * 框选模式：左→右 `window`（完全包含），右→左 `crossing`（碰到就选）。
 *
 * 这正是 Rhino/AutoCAD 的方向约定。等宽（`startX === endX`，只有垂直拖动）
 * 归 `window`：方向不能判断时选择更严格的语义，避免误选。
 *
 * @param {number} startX 按下时的画布 x（CSS px）
 * @param {number} endX 抬起/移动时的画布 x
 * @returns {'window'|'crossing'}
 */
export function boxMode(startX, endX) {
  const from = Number(startX)
  const to = Number(endX)
  // 非有限数没有方向可言：按 window 处理（不会因坏坐标变成"全选"）。
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 'window'
  return to < from ? 'crossing' : 'window'
}

/**
 * 选择模式：Ctrl/Meta 切换 > Shift 追加 > 无修饰替换。
 *
 * 同时接受两种输入形态：`{ shift, ctrl, meta }`（单元测试/程序调用）与
 * DOM 事件（`{ shiftKey, ctrlKey, metaKey }`）。视口直接把 pointer 事件
 * 传进来；如果这里只认前者，事件里的修饰键会被静默忽略——"Shift+框选"
 * 就变成了替换（实测踩过）。
 *
 * @param {{shift?:boolean, ctrl?:boolean, meta?:boolean,
 *          shiftKey?:boolean, ctrlKey?:boolean, metaKey?:boolean} | null | undefined} input
 * @returns {'replace'|'add'|'toggle'}
 */
export function selectionModeFor(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const shift = source.shift === true || source.shiftKey === true
  const ctrl = source.ctrl === true || source.ctrlKey === true
  const meta = source.meta === true || source.metaKey === true
  if (ctrl || meta) return 'toggle'
  if (shift) return 'add'
  return 'replace'
}
