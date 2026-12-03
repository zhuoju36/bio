/**
 * 结构视口的鼠标映射（**纯决策层**，与 CAD3D 视口同一套手感）。
 *
 * 为什么单独一层：视口 `viewport.js` 依赖 three 与 `/vendor/jsm/**`，Node 测试
 * import 不了；而"哪个键旋转/平移/缩放、拖多远才算框选、框选是窗口还是交叉"
 * 全是**决策**，必须能在无浏览器环境里被钉住。视口只做两件事：把这里返回的
 * 动作名换成 `THREE.MOUSE.*` 常量、把事件坐标喂进来。
 *
 * ## 映射以 `bio-plugin-cad3d` 为准（用户裁决：三维建模专业习惯）
 *
 * | 操作 | 行为 |
 * |---|---|
 * | 左键点击 | 拾取（点空白清空选择） |
 * | 左键拖拽 | **框选**（左→右窗口，右→左交叉） |
 * | 左键 + Shift | 追加选择 |
 * | 左键 + Ctrl/Meta | 切换选择 |
 * | 滚轮 | 缩放（`zoomSpeed = 0.9`） |
 * | 中键拖 | 平移 |
 * | 中键拖 + Shift/Ctrl/Meta | 旋转（OrbitControls 的修饰键互换） |
 * | 右键拖 | **旋转** |
 * | 右键拖 + Shift/Ctrl/Meta | 平移（OrbitControls 的修饰键互换） |
 * | 右键点击（不拖） | 上下文菜单 |
 * | 单指触摸 | 旋转 |
 * | 双指触摸 | 缩放 + 平移 |
 * | 阻尼 | 关闭（松手即停） |
 *
 * 这张表与 `packages/bio-plugin-cad3d/client/viewport.js` 的
 * `controls.mouseButtons = { LEFT: null, MIDDLE: PAN, RIGHT: ROTATE }`、
 * `enableDamping = false`、`screenSpacePanning = true`、`zoomSpeed = 0.9`
 * **逐项一致**；`controls.test.js` 有一条源码级对照测试，改一边会红。
 *
 * ## 返回值为什么是"动作名"而不是 three 常量
 *
 * `orbitMouseButtons` 返回 `'rotate' | 'pan' | 'dolly' | null`。视口把它映射成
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
 * 所以映射表里**不按修饰键换动作**：RIGHT 恒为 ROTATE，由 OrbitControls 自己
 * 把 Shift/Ctrl/Meta 换成平移。这与 CAD3D 完全一致（它在
 * `pointerdown` 时也只读这一份固定映射）。绘制态是唯一例外：左键归点画、
 * 右键取消绘制，都不该同时抢相机。
 */

/**
 * 结构视口的鼠标映射：绘制态 + 默认态 → 要写进 `OrbitControls.mouseButtons` 的动作名。
 *
 * `drawing` 为真时左键归点画、右键归"取消绘制"，两者都不抢相机；中键保持平移。
 * 修饰键**故意不参与**：Shift/Ctrl/Meta 的语义由 OrbitControls 自己互换
 * （RIGHT=ROTATE + Shift → 平移），这样与 CAD3D 的固定映射逐项一致。
 *
 * @param {{ drawing?: boolean } | null | undefined} [state]
 * @returns {{ LEFT: 'rotate'|'pan'|'dolly'|null,
 *             MIDDLE: 'rotate'|'pan'|'dolly'|null,
 *             RIGHT: 'rotate'|'pan'|'dolly'|null }}
 */
export function orbitMouseButtons(state = {}) {
  const source = state !== null && typeof state === 'object' ? state : {}
  // 绘制态优先：左键归点画（状态机在 draw.js），右键语义是"取消绘制"。
  if (source.drawing === true) {
    return { LEFT: null, MIDDLE: 'pan', RIGHT: null }
  }
  // 默认态与 CAD3D 同款：左键留给拾取/框选；中键平移；右键旋转。
  return { LEFT: null, MIDDLE: 'pan', RIGHT: 'rotate' }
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
