/**
 * 剖切平面（M7）的命令层包装：**数学唯一实现已搬进 `@building-in-one/bio-viewport`
 * 的 `section.ts`**（Phase 3）。
 *
 * 分工与边界：
 *  - 内核只做数学与生命周期，不 import 领域；`createSectionState` /
 *    `sectionPlaneFromPlane` / `sectionOffsetLimits` 是纯函数；
 *    `geo-viewport.js` 用 `createSection` 把状态落成 `THREE.Plane[]`、材质裁剪
 *    与剖切面示意；
 *  - 这里保留 CAD3D 的命令层入口（`index.js` 已经按这些名字 import），
 *    `formatSectionState` 是**界面文案**（中文），仍留在领域层；
 *  - 剖切面始终来自当前工作平面：由 `sectionPlaneFromCPlane` 归一化后交给
 *    内核，offset/flip 的语义与旧实现逐位一致。
 *
 * 坐标系与 `geo-cplane.js` 一致：Z 向上、右手系。
 */

import {
  SECTION_OFFSET_LIMIT,
  createSectionState,
  sectionOffsetLimits as kernelSectionOffsetLimits,
  sectionPlaneFromPlane,
} from '@building-in-one/bio-viewport'

export { SECTION_OFFSET_LIMIT, createSectionState }

/**
 * 由工作平面 + offset + flip 构造剖切面。
 *
 * offset 沿**未翻转**的平面法向平移：翻转只改变保留哪一侧，不改变切口位置。
 * `normal` 始终单位化；`constant = -(normal · origin)`，与 three.js 的
 * `Plane` 一致（负侧被裁掉）。
 *
 * @param {unknown} cplane 工作平面（缺省/畸形时按 World XY 处理）
 * @param {unknown} offset 沿法向的偏移（米，非有限值按 0 处理）
 * @param {unknown} flipped 是否翻转保留侧
 * @returns {{enabled:true, origin:[number,number,number], normal:[number,number,number], constant:number, offset:number, flipped:boolean}}
 */
export function sectionPlaneFromCPlane(cplane, offset, flipped) {
  return sectionPlaneFromPlane(
    cplane !== null && typeof cplane === 'object' ? cplane : null,
    Number.isFinite(offset) ? offset : 0,
    flipped === true,
  )
}

/**
 * 模型包围盒给出的"有效 offset 参考范围"。
 *
 * @param {{min?:unknown, max?:unknown}|null|undefined} bounds
 * @returns {{min:number, max:number}}
 */
export function sectionOffsetLimits(bounds) {
  return kernelSectionOffsetLimits(bounds)
}

/**
 * 状态栏文案：「剖切：关」/「剖切：开（0.50 m）」。
 *
 * 只报 enabled 与 offset；法向/翻转属于对话框内容，状态栏保持一行可读。
 *
 * @param {unknown} state
 * @returns {string}
 */
export function formatSectionState(state) {
  if (state === null || typeof state !== 'object' || state.enabled !== true) return '剖切：关'
  const offset = Number.isFinite(state.offset) ? state.offset : 0
  return `剖切：开（${offset.toFixed(2)} m）`
}
