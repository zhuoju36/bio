/**
 * BIM 剖切（ADR-0058 M2）的**领域状态**与平面推导。
 *
 * 分工：
 *  - 数学与裁剪生命周期复用 `@building-in-one/bio-viewport` 的 `section.ts`
 *    （`sectionPlaneFromPlane` / `createSection`），本文件不重写平面数学；
 *  - 这里只定义 BIM 侧可持久化的最小状态 `{ enabled, axis, offset, flipped }`，
 *    并把它映射成内核的 `SectionState`。视图面板用 `createSection` 把状态落成
 *    `THREE.Plane[]` 并挂到模型材质上（见 `viewport-section.js`）。
 *
 * ## 坐标口径（重要）
 *
 * IFC 几何是 web-ifc 模型系 **Y-up**（`bio-ifc` 契约；视口 `up: [0, 1, 0]`，
 * GridHelper 在 XZ 平面）。因此“水平剖切”的法向是 **Y**（沿建筑高度），
 * 不是 CAD3D 的 Z-up 口径。X/Y/Z 三个轴向都支持，只是默认 `axis = 'y'`。
 *
 * ## offset 口径
 *
 * `offset` 是**项目坐标**下沿剖切轴的位置（米）：对 `axis='y'` 就是剖切高度
 * `y`，对 `x` / `z` 同理。与「对齐」对话框的平移单位（米）完全一致，不做
 * 单位换算，也不做相对模型中心的隐式偏移——保存、打开、再次开启都读同一个
 * 数，不会出现单位/基准漂移。
 */

import { t } from './i18n.js'
import { sectionPlaneFromPlane } from '@building-in-one/bio-viewport'

/** 可持久化剖切状态。 */
export const SECTION_CUT_AXES = Object.freeze(['y', 'x', 'z'])

/** 默认轴：BIM/IFC 是 Y-up，Y 才是“水平”方向。 */
export const DEFAULT_SECTION_CUT_AXIS = 'y'

const AXIS_NORMALS = Object.freeze({
  x: Object.freeze([1, 0, 0]),
  y: Object.freeze([0, 1, 0]),
  z: Object.freeze([0, 0, 1]),
})

const AXIS_LABELS = Object.freeze({
  y: t("bim.horizontal-y-axis-model-up"),
  x: t("bim.x-direction-x-axis"),
  z: t("bim.z-direction-z-axis"),
})

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 轴是否受支持（接受大小写，内部一律小写）。 */
export function normalizeSectionAxis(value) {
  if (typeof value !== 'string') return DEFAULT_SECTION_CUT_AXIS
  const axis = value.trim().toLowerCase()
  return SECTION_CUT_AXES.includes(axis) ? axis : DEFAULT_SECTION_CUT_AXIS
}

/** 轴向 → 单位法向（未翻转）。 */
export function sectionAxisNormal(axis) {
  return AXIS_NORMALS[normalizeSectionAxis(axis)]
}

/** 轴向 → 中文标签（UI / 状态文本）。 */
export function sectionAxisLabel(axis) {
  return AXIS_LABELS[normalizeSectionAxis(axis)]
}

/** 默认状态：关闭、水平 Y、位置 0、不翻转（保留 offset/flip 供再次开启）。 */
export function createSectionCut() {
  return {
    enabled: false,
    axis: DEFAULT_SECTION_CUT_AXIS,
    offset: 0,
    flipped: false,
  }
}

/**
 * 宽松归一化（项目文档 / store 快照 / 测试夹具）。
 *
 * 损坏的字段回退缺省值而不抛异常：剖切只是显示状态，不该让一份项目文档
 * 因为一个手改坏的 `view.section` 整份打不开。需要严格校验时用
 * {@link applySectionCutPatch}。
 */
export function normalizeSectionCut(value) {
  if (!isPlainObject(value)) return createSectionCut()
  return {
    enabled: value.enabled === true,
    axis: normalizeSectionAxis(value.axis),
    offset: isFiniteNumber(value.offset) ? (Object.is(value.offset, -0) ? 0 : value.offset) : 0,
    flipped: value.flipped === true,
  }
}

/** 复制成新对象（store/文档序列化时避免调用方改到内部状态）。 */
export function cloneSectionCut(value) {
  const cut = normalizeSectionCut(value)
  return { ...cut }
}

/** 两份状态是否相同（用于跳过无意义 commit/重绘）。 */
export function sameSectionCut(left, right) {
  const a = normalizeSectionCut(left)
  const b = normalizeSectionCut(right)
  return (
    a.enabled === b.enabled &&
    a.axis === b.axis &&
    a.offset === b.offset &&
    a.flipped === b.flipped
  )
}

/**
 * 严格校验一个**部分更新**（store 的 `setSection(patch)`）。
 *
 * 与文档读入不同：用户/脚本主动写入的坏参数必须明确拒绝，而不是悄悄回退。
 * 未出现的字段保留当前值。
 *
 * @returns {{ok:true, state:ReturnType<typeof createSectionCut>}
 *   | {ok:false, problems:string[]}}
 */
export function applySectionCutPatch(current, patch) {
  const base = normalizeSectionCut(current)
  if (!isPlainObject(patch)) {
    return { ok: false, problems: [t("bim.section-cut-parameters-must-be-an-object")] }
  }
  const problems = []
  const next = { ...base }
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') problems.push(t("bim.enabled-must-be-a-boolean"))
    else next.enabled = patch.enabled
  }
  if (patch.axis !== undefined) {
    const axis = typeof patch.axis === 'string' ? patch.axis.trim().toLowerCase() : ''
    if (!SECTION_CUT_AXES.includes(axis)) {
      problems.push(t("bim.axis-must-be-one-of-0-got-1", { 0: SECTION_CUT_AXES.join(' / '), 1: String(patch.axis) }))
    } else {
      next.axis = axis
    }
  }
  if (patch.offset !== undefined) {
    if (!isFiniteNumber(patch.offset)) problems.push(t("bim.offset-must-be-a-finite-number-in-metres"))
    else next.offset = Object.is(patch.offset, -0) ? 0 : patch.offset
  }
  if (patch.flipped !== undefined) {
    if (typeof patch.flipped !== 'boolean') problems.push(t("bim.flipped-must-be-a-boolean"))
    else next.flipped = patch.flipped
  }
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, state: normalizeSectionCut(next) }
}

/**
 * BIM 领域状态 → 内核 `SectionState`。
 *
 * 基准平面是过项目原点的世界轴平面；offset 沿**未翻转**法向平移，翻转只
 * 反转保留侧、不移动切口位置——与内核 `sectionPlaneFromPlane` 口径一致。
 * 关闭时仍返回带 offset/flip 的状态（`enabled:false`），内核据此清掉裁剪
 * 平面但保留参数。
 */
export function sectionCutPlane(value) {
  const cut = normalizeSectionCut(value)
  const plane = sectionPlaneFromPlane(
    { origin: [0, 0, 0], normal: sectionAxisNormal(cut.axis) },
    cut.offset,
    cut.flipped,
  )
  return { ...plane, enabled: cut.enabled }
}

/** 状态栏/通知用中文摘要：「剖切：关」/「剖切：开 · 水平（Y 轴） · 12.50 m」。 */
export function formatSectionCut(value) {
  const cut = normalizeSectionCut(value)
  if (!cut.enabled) return t("bim.section-cut-off")
  const parts = [t("bim.section-cut-on"), sectionAxisLabel(cut.axis), `${cut.offset.toFixed(2)} m`]
  if (cut.flipped) parts.push(t("bim.flipped"))
  return parts.join(' · ')
}

/**
 * 视口调试信息（`__bioBim.getViewportDebug().section`）：
 * 领域状态 + 内核诊断合并成验收脚本可直接断言的形状。
 */
export function sectionCutDebug(value, info = null) {
  const cut = normalizeSectionCut(value)
  const plane = sectionCutPlane(cut)
  return {
    enabled: cut.enabled,
    axis: cut.axis,
    axisLabel: sectionAxisLabel(cut.axis),
    offset: cut.offset,
    flipped: cut.flipped,
    text: formatSectionCut(cut),
    normal: [...plane.normal],
    constant: plane.constant,
    planeCount: info?.planeCount ?? 0,
    clippedMaterialCount: info?.clippedMaterialCount ?? 0,
    helperVisible: info?.helperVisible === true,
  }
}
