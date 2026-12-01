/**
 * 面几何质量标准的**模型包入口**。
 *
 * 实现只有一份，住在 `@building-in-one/bio-struct-analysis` 的 `surface-quality.ts`：
 * 契约包是依赖方向最低的一层，`bio-struct-model`（派生）本来已经依赖它，而
 * `bio-struct-analysis` 不能反向依赖 `bio-struct-model`。把实现放在模型包会让
 * 文档校验 / IR 校验不得不反向 import，形成依赖环。
 *
 * 本文件把同一组常量、类型与函数从模型包透出，调用方（编辑入口 / 派生 / 验收）
 * 可以只依赖 `@building-in-one/bio-struct-model` 拿到标准，不需要知道它住在哪一层。
 * 这里**不复制任何实现**，数值只有一份。
 */

export {
  SURFACE_DEGENERATE_AREA_RELATIVE_TOLERANCE,
  SURFACE_MAX_CORNER_ANGLE_DEGREES,
  SURFACE_MAX_EDGE_LENGTH_RATIO,
  SURFACE_MIN_CORNER_ANGLE_DEGREES,
  SURFACE_MODELING_PLANARITY_TOLERANCE,
  SURFACE_SHELL_WARNING_PLANARITY_TOLERANCE,
  SURFACE_SOLVER_PLANARITY_TOLERANCE,
  describeSurfacePlanarity,
  inspectSurface,
  surfaceMeasure,
  surfacePlanarity,
  surfacePlanarityExceedsModelingTolerance,
  surfacePlanarityExceedsSolverTolerance,
} from '@building-in-one/bio-struct-analysis'
export type {
  SurfaceMeasure,
  SurfacePathology,
  SurfacePlanarity,
  SurfacePoint,
  SurfaceQuality,
  SurfaceQualityOptions,
} from '@building-in-one/bio-struct-analysis'
