/**
 * 三点设置工作平面的**拾取状态机**（纯函数层）。
 *
 * 为什么单独一层：
 *  - 命令层（`index.js`）负责把鼠标命中/射线交点翻译成世界坐标，视口负责渲染；
 *    但“现在该点第几个点、失败后回到哪个点”是**可测的业务规则**，不该埋在
 *    两三百行的 index 里只能靠真机点三下验证。
 *  - 与 `cplaneFromPoints` 的分工：三点几何校验仍由纯函数层做，这里只维护
 *    已收点的进度，并把失败翻译成“回到第 N 点重拾”，不重复一套共线判断。
 *
 * 对畸形输入不抛异常：拾取来自鼠标，一次 NaN 不能让整条交互卡死。
 */

import { cplaneFromPoints } from './geo-cplane.js'

/** 三个拾取步骤的文案（与命令提示同一口径）。 */
export const CPLANE_PICK_STEP_LABELS = Object.freeze(['原点', 'X 方向点', 'Y 方向点'])

/** 与 geo-cplane 同一量级的长度容差（米制）。 */
const EPS = 1e-9

/** 读一个三维点：[x,y,z] 或 {x,y,z}；其它返回 null。 */
function readPoint(value) {
  if (Array.isArray(value)) {
    if (value.length < 3) return null
    const [x, y, z] = value
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [x, y, z]
  }
  if (value !== null && typeof value === 'object') {
    const { x, y, z } = value
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [x, y, z]
  }
  return null
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/**
 * 某个步骤的提示。`stage` 是**下一个**要拾取的步骤索引：0=原点、1=X、2=Y。
 *
 * @param {unknown} stage
 * @returns {string}
 */
export function cplanePickHint(stage) {
  const index = Number.isInteger(stage) && stage >= 0 && stage <= 2 ? stage : 0
  const label = CPLANE_PICK_STEP_LABELS[index]
  const extra =
    index === 0
      ? '已有点对象取其坐标，空白处取当前工作平面交点（不创建构造点）'
      : index === 1
        ? '须与原点不重合'
        : '三点不得共线'
  return `工作平面（${index + 1}/3）：点选${label}（${extra}；Esc 取消）`
}

/**
 * 创建三点拾取状态机。
 *
 * 返回的 `add(point)` 契约：
 *  - 收下第 1/2 点时 `{ok:true, complete:false, stage, hint}`；
 *  - 第 3 点构造成功 `{ok:true, complete:true, cplane, points, stage:3}`；
 *  - 退化/非法 `{ok:false, stage, points, message}`，**不收下这个点**，调用方
 *    照着 `stage` 重新提示即可（已收的点保留，用户不用从头再来）。
 */
export function createCPlanePointPicker() {
  let points = []

  function reset() {
    points = []
  }

  function state() {
    return {
      active: points.length > 0,
      stage: points.length,
      points: points.map((point) => [...point]),
      hint: cplanePickHint(points.length),
    }
  }

  function fail(stage, message) {
    return {
      ok: false,
      complete: false,
      stage,
      points: points.map((point) => [...point]),
      message,
      hint: cplanePickHint(stage),
    }
  }

  function add(value) {
    const point = readPoint(value)
    if (point === null) {
      return fail(points.length, '工作平面点需要有限的三维坐标（x / y / z）。')
    }
    if (points.length === 0) {
      points.push(point)
      return {
        ok: true,
        complete: false,
        stage: points.length,
        points: points.map((entry) => [...entry]),
        hint: cplanePickHint(points.length),
      }
    }
    if (points.length === 1) {
      // 原点与 X 点重合时 X 轴方向未定义；这里提前拦，不等到第 3 点才报共线
      // （那样用户会误以为“Y 点选错了”）。
      if (distance(points[0], point) <= EPS) {
        return fail(1, '原点与 X 方向点重合，无法确定工作平面的 X 轴；请重新点选 X 方向点。')
      }
      points.push(point)
      return {
        ok: true,
        complete: false,
        stage: points.length,
        points: points.map((entry) => [...entry]),
        hint: cplanePickHint(points.length),
      }
    }
    const built = cplaneFromPoints(points[0], points[1], point)
    if (!built.ok) {
      return fail(2, `${built.message} 请重新点选 Y 方向点。`)
    }
    const completed = [...points, point]
    points = []
    return {
      ok: true,
      complete: true,
      stage: 3,
      cplane: built.cplane,
      points: completed,
      hint: '',
    }
  }

  /** 取消整条拾取：返回已收点（调试/验收可见），并复位。 */
  function cancel() {
    const cancelled = points.length > 0
    const collected = points.map((point) => [...point])
    reset()
    return { ok: true, cancelled, points: collected }
  }

  return {
    add,
    reset,
    cancel,
    state,
    getPoints: () => points.map((point) => [...point]),
  }
}
