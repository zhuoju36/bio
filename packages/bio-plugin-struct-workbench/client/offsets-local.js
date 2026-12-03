/**
 * 端部偏心（`DocumentMember.offsets`）的**局部坐标 ↔ 全局坐标**换算。
 *
 * ## 为什么需要这一层
 *
 * 文档层存的是**全局坐标**（米）：`{ i?: [x,y,z], j?: [x,y,z] }`。
 * 全局坐标是刻意的（见 `DocumentMember.offsets` 的 JSDoc）：局部系随几何转动，
 * 按局部坐标存会让"同样的输入"在构件转向后描述另一个构件。
 *
 * 但用户填偏心时想的是工程习惯：**沿轴 / 截面横向 / 截面竖向**。
 * 所以界面按局部填写，提交前换算成全局；回显时再反算回局部。
 *
 * ## 局部系的约定（与内核 / 派生同式）
 *
 * ```text
 * e1 = (p_j − p_i) / |p_j − p_i|                 // 构件轴 i→j
 * e2 = h > 1e-12 ? (−dy/h, dx/h, 0) : (1,0,0)    // h = hypot(dx, dy)（未归一化）
 * e3 = e1 × e2                                    // 右手基
 * u  = rotate(e2, e1, β)                          // 截面横向（默认即 e2）
 * v  = rotate(e3, e1, β)                          // 截面竖向（默认即 e3）
 *
 * 全局 = lx·e1 + ly·u + lz·v
 * 局部 = [dot(g,e1), dot(g,u), dot(g,v)]
 * ```
 *
 * 这套基**逐位复刻**服务端的两处既有实现：
 *  - `@building-in-one/bio-struct-analysis` 的 `geometry.frameAxes`（`e1/e2/e3`）；
 *  - `@building-in-one/bio-struct-model` 的 `derive.defaultSectionFrame`
 *    （`u = e2`、`v = e3`，再绕 `e1` 按右手定则转 `+β`）。
 *
 * ## 为什么这里有一份而不是直接 import
 *
 * 客户端插件是服务端原样下发的**浏览器 ESM**（`/plugins/<id>/*.js`），只 import
 * 相对路径，不参与仓库的 TS 工程；它无法 import `derive.ts` / `geometry.ts`。
 * 因此这里是一份**公式镜像**，并用 `test/offsets-local.test.js` 与服务端的
 * `defaultSectionFrame` / `frameAxes` 交叉比对钉住：两边对同一批构件算出的
 * `u/v` 必须逐位相等。镜像一旦漂移，那条测试先失败——不要在这里"顺手优化"。
 *
 * ## 约定与退化
 *
 * - `β` 缺省 0；非有限数 → `undefined`（拿不到可解释的局部系，不猜 0）；
 * - 端点不足 / 坐标非有限 / 长度 0 → `undefined`（与 `frameAxes` 抛错同义，
 *   但界面只读打开坏文档时不该崩，所以返回 `undefined` 由调用方显示不可编辑）；
 * - 返回的三个基向量是**单位正交右手基**，往返误差只来自浮点（≤ 1e-15）。
 */

import { memberEndpointPoints } from './nodes.js'

/** 与 `geometry.ts` 的 `FRAME_AXIS_VERTICAL_TOLERANCE` 同值（米）。 */
const FRAME_AXIS_VERTICAL_TOLERANCE = 1e-12

function finitePoint(value) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((component) => typeof component === 'number' && Number.isFinite(component))
  ) {
    return undefined
  }
  return [value[0], value[1], value[2]]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** Rodrigues 旋转：把 `w` 绕单位轴 `axis` 转 `angle`（右手定则）。 */
function rotateVector(w, axis, angle) {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const axisCross = cross(axis, w)
  const scale = dot(axis, w) * (1 - cos)
  return [
    w[0] * cos + axisCross[0] * sin + axis[0] * scale,
    w[1] * cos + axisCross[1] * sin + axis[1] * scale,
    w[2] * cos + axisCross[2] * sin + axis[2] * scale,
  ]
}

/**
 * 构件的局部系：`{ e1, u, v, beta }`（单位正交右手基，β 已叠加到 u/v）。
 *
 * v7 的构件只有 joint 引用：端点坐标要经 `document.joints` 解析（`i` / `j`
 * 仍按 v6 锚点口径，与支座 / 荷载 / 派生同一份换算）。
 *
 * @param {object | null | undefined} document
 * @param {{ joints?: readonly unknown[], beta?: unknown }} member
 * @returns {{ e1: readonly number[], u: readonly number[], v: readonly number[], beta: number } | undefined}
 */
export function memberLocalFrame(document, member) {
  const rawPoints = memberEndpointPoints(document, member)
  if (rawPoints === undefined) return undefined
  const first = finitePoint(rawPoints[0])
  const last = finitePoint(rawPoints[1])
  if (first === undefined || last === undefined) return undefined

  const beta = member?.beta === undefined || member?.beta === null ? 0 : member.beta
  if (typeof beta !== 'number' || !Number.isFinite(beta)) return undefined

  const dx = last[0] - first[0]
  const dy = last[1] - first[1]
  const dz = last[2] - first[2]
  const length = Math.hypot(dx, dy, dz)
  if (!Number.isFinite(length) || length <= 0) return undefined
  const e1 = [dx / length, dy / length, dz / length]

  // h 必须用未归一化的 dx / dy：内核阈值是绝对长度（米），不是方向余弦。
  const h = Math.hypot(dx, dy)
  const e2 = h > FRAME_AXIS_VERTICAL_TOLERANCE ? [-dy / h, dx / h, 0] : [1, 0, 0]
  const e3 = cross(e1, e2)

  if (beta === 0) return { e1, u: e2, v: e3, beta }
  return {
    e1,
    u: rotateVector(e2, e1, beta),
    v: rotateVector(e3, e1, beta),
    beta,
  }
}

/** 局部偏移（米）→ 全局偏移（米）。`local = [沿轴 x, 截面横向 y, 截面竖向 z]`。 */
export function localOffsetToGlobal(local, frame) {
  if (!Array.isArray(local) || local.length !== 3) return undefined
  if (local.some((component) => typeof component !== 'number' || !Number.isFinite(component))) {
    return undefined
  }
  if (frame === null || typeof frame !== 'object') return undefined
  const [x, y, z] = local
  return [
    x * frame.e1[0] + y * frame.u[0] + z * frame.v[0],
    x * frame.e1[1] + y * frame.u[1] + z * frame.v[1],
    x * frame.e1[2] + y * frame.u[2] + z * frame.v[2],
  ]
}

/** 全局偏移（米）→ 局部偏移（米）；基是单位正交基，所以直接投影即可。 */
export function globalOffsetToLocal(global, frame) {
  if (!Array.isArray(global) || global.length !== 3) return undefined
  if (global.some((component) => typeof component !== 'number' || !Number.isFinite(component))) {
    return undefined
  }
  if (frame === null || typeof frame !== 'object') return undefined
  return [dot(global, frame.e1), dot(global, frame.u), dot(global, frame.v)]
}

/**
 * 构件两端偏心的**当前局部值**（米）。缺省端 = `[0,0,0]`（端面即控制点）。
 *
 * @returns {{ i: number[], j: number[] } | undefined} 局部系算不出来时 `undefined`
 */
export function memberLocalOffsets(document, member) {
  const frame = memberLocalFrame(document, member)
  if (frame === undefined) return undefined
  const offsets = member?.offsets
  const read = (end) => {
    if (offsets === null || typeof offsets !== 'object') return [0, 0, 0]
    const global = offsets[end]
    if (global === undefined) return [0, 0, 0]
    const local = globalOffsetToLocal(global, frame)
    // 文档里的坏值（非 3 分量 / 非有限）不折成 0：显示成"不可读"由调用方处理。
    return local === undefined ? undefined : local
  }
  const i = read('i')
  const j = read('j')
  if (i === undefined || j === undefined) return undefined
  return { i, j }
}
