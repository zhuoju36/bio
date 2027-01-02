/**
 * 屋顶光伏项目的契约类型（ADR-0108 M0）。
 *
 * 单位口径：
 * - 几何与组件尺寸：毫米；
 * - 面积输出：平方米；
 * - 直流容量输出：kWp；
 * - 角度：度；平面基向量 `u` / `v` 是单位向量，且相互正交。
 *
 * 平面屋面的局部坐标为 `(x, y)`：`x` 沿 `u`，`y` 沿 `v`。组件阵列块
 * 首版只做顺屋面布置，所以不保存独立倾角或方位角；坡屋面由屋面平面自身
 * 表达，后续固定倾角支架另加支架参数。
 */

export const PV_PROJECT_FORMAT_VERSION = 1

/** 单项目允许派生的组件实例上限。 */
export const PV_MAX_MODULE_COUNT = 20000

export type PvPoint2 = readonly [number, number]
export type PvVec3 = readonly [number, number, number]

export interface PvLocation {
  readonly lat: number
  readonly lng: number
  /** 输入允许 [-360, 360]；归一化结果为 (-180, 180]。 */
  readonly trueNorthDeg: number
}

/** 屋面局部坐标到模型坐标的平面基。 */
export interface PvPlane {
  readonly origin: PvVec3
  readonly u: PvVec3
  readonly v: PvVec3
}

export interface PvRoofSurface {
  readonly id: string
  readonly name: string
  readonly plane: PvPlane
  readonly outline: readonly PvPoint2[]
  readonly holes: readonly (readonly PvPoint2[])[]
}

export interface PvRoof {
  readonly id: string
  readonly name: string
  readonly surfaces: readonly PvRoofSurface[]
}

export interface PvModuleSpec {
  readonly id: string
  readonly name: string
  readonly widthMm: number
  readonly heightMm: number
  readonly ratedPowerW: number
}

export type PvModuleOrientation = 'portrait' | 'landscape'

/**
 * 参数化组件阵列块。
 *
 * `origin` 是第一块组件在屋面平面内的左下角；列沿 `u`、行沿 `v` 递增。
 * 组件实例由尺寸、间距、行列数与朝向派生，不单独落盘。
 */
export interface PvArrayBlock {
  readonly id: string
  readonly name: string
  readonly roofId: string
  readonly surfaceId: string
  readonly moduleSpecId: string
  readonly origin: PvPoint2
  readonly columns: number
  readonly rows: number
  readonly orientation: PvModuleOrientation
  readonly columnGapMm: number
  readonly rowGapMm: number
}

export interface PvProject {
  readonly formatVersion: typeof PV_PROJECT_FORMAT_VERSION
  readonly id: string
  readonly name: string
  readonly location: PvLocation
  readonly moduleSpecs: readonly PvModuleSpec[]
  readonly roofs: readonly PvRoof[]
  readonly arrays: readonly PvArrayBlock[]
}

export interface PvIssue {
  /** 稳定诊断码，供界面 / 测试判断；文案可随版本调整。 */
  readonly code: string
  readonly path: string
  readonly message: string
}

export type PvParseResult =
  | { readonly ok: true; readonly value: PvProject; readonly issues: readonly [] }
  | { readonly ok: false; readonly issues: readonly PvIssue[] }

export interface PvDerivedSurface {
  readonly roofId: string
  readonly surfaceId: string
  readonly name: string
  readonly outline: readonly PvVec3[]
  readonly holes: readonly (readonly PvVec3[])[]
  readonly normal: PvVec3
}

export interface PvModuleInstance {
  readonly id: string
  readonly arrayId: string
  readonly roofId: string
  readonly surfaceId: string
  readonly moduleSpecId: string
  readonly row: number
  readonly column: number
  /** 左下、右下、右上、左上，模型坐标 mm。 */
  readonly corners: readonly [PvVec3, PvVec3, PvVec3, PvVec3]
  readonly center: PvVec3
  readonly normal: PvVec3
  readonly widthMm: number
  readonly heightMm: number
  readonly ratedPowerW: number
}

export interface PvLayoutSummary {
  readonly roofCount: number
  readonly surfaceCount: number
  readonly arrayCount: number
  readonly moduleSpecCount: number
  readonly moduleCount: number
  readonly dcCapacityKWp: number
  readonly moduleAreaM2: number
}

export interface PvDerivedLayout {
  readonly surfaces: readonly PvDerivedSurface[]
  readonly modules: readonly PvModuleInstance[]
  readonly summary: PvLayoutSummary
}

export interface PvInspection {
  readonly project: PvProject
  readonly derived: PvDerivedLayout
}
