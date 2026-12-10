/**
 * `@building-in-one/bio-solid` —— 三维实体内核契约（L2 基础专业）。
 *
 * 与 `bio-draft` 同一定位（ADR-0011 / ADR-0054）：**零运行时依赖**，
 * 只有类型、纯函数与 SPI；具体内核（OCCT wasm worker / 原生 sidecar）
 * 通过 {@link SolidKernelFactory} 注入，换后端不改上层。
 *
 * 边界：
 * - 不 import three / OCCT / DOM / Node 内置模块；
 * - 字节只在 import/export 的 `Uint8Array` 上出现，base64 由本包工具处理；
 * - 错误是值（`{code,message,field?}`），不是 `Error` 子类。
 */
export * from './types.ts'
export {
  httpStatusOf,
  errorFromUnknown,
  isSolidKernelError,
  messageOf,
  solidError,
} from './errors.ts'
export {
  geomKernelCapabilities,
  isKernelFeature,
  isNativeOnlyFeature,
  kernelFeatureAvailable,
  kernelFeatureLabel,
  kernelFeatureTable,
  nativeKernelCapabilities,
  requireKernelFeature,
  wasmKernelCapabilities,
} from './capabilities.ts'
export type { KernelFeatureStatus, NativeKernelBindings } from './capabilities.ts'
export {
  addVec3,
  boundsOfPoints,
  boxVolume,
  crossVec3,
  dotVec3,
  isFiniteNumber,
  isVec3,
  lengthVec3,
  mergeBounds,
  normalizeVec3,
  raycastMesh,
  rayTriangleIntersection,
  scaleVec3,
  subtractVec3,
  triangleNormal,
  volumeOfBounds,
} from './geometry.ts'
export type { RayTriangleHit } from './geometry.ts'
export {
  MESH_ISSUE_CODES,
  TESSELLATION_PRESETS,
  meshBounds,
  meshTriangleCount,
  resolveTessellationOptions,
  validateMesh,
  writeStlAscii,
} from './mesh.ts'
export type { MeshIssue, MeshIssueCode, ResolvedTessellation } from './mesh.ts'
export { GEO_SHAPE_KINDS, parseGeoShapeSpec } from './geo-shape.ts'
export type { GeoShapeSpecParseResult } from './geo-shape.ts'
export { GEO_SURFACE_KINDS, parseGeoSurfaceSpec } from './geo-surface.ts'
export type { GeoSurfaceSpecParseResult } from './geo-surface.ts'
export {
  brepCodecError,
  brepDataCorruptionError,
  brepGeometryInvalidError,
  brepRestoreInput,
  brepSnapshotImportError,
  GEO_BREP_KINDS,
  OCCT_BREP_CODEC,
  parseGeoBrepChain,
  parseGeoBrepOp,
  parseGeoBrepSew,
  parseGeoBrepTrim,
  parseGeoBrepTrimCurves,
} from './geo-brep.ts'
export type {
  GeoBrepChainParseResult,
  GeoBrepChainSpec,
  GeoBrepOpParseResult,
  GeoBrepSewParseResult,
  GeoBrepSewSpec,
  GeoBrepTrimCurvesParseResult,
  GeoBrepTrimCurvesSpec,
  GeoBrepTrimParseResult,
  GeoBrepTrimSpec,
} from './geo-brep.ts'
export {
  GEO_CURVE_KINDS,
  NURBS_MAX_DEGREE,
  SPLINE_MAX_FIT_POINTS,
  GEO_CURVE_DIVIDE_MAX_SEGMENTS,
  parseGeoCurveDivideRequest,
  parseGeoCurveOffsetDistance,
  parseGeoCurveKnotInsert,
  parseGeoCurveKnotRemoval,
  parseGeoCurvePoleEdits,
  parseGeoCurveSpec,
  parseGeoCurveSplitParameters,
  parseGeoCurveTrimRange,
  parseGeoCurveWeightEdits,
  parseGeoNurbsCurveSpec,
} from './geo-curve.ts'
export type {
  GeoCurveDivideParseResult,
  GeoCurveKnotInsertParameters,
  GeoCurveKnotRemovalParameters,
  GeoCurveParametersParseResult,
  GeoCurveSpecParseResult,
  GeoNurbsCurveSpecParseResult,
} from './geo-curve.ts'
export { base64LengthWithin, decodeBase64, encodeBase64 } from './base64.ts'
export {
  SOLID_DEFAULT_TIMEOUT_MS,
  SOLID_MAX_BODIES,
  SOLID_MAX_HEAP_BYTES,
  SOLID_MAX_IMPORT_BYTES,
} from './limits.ts'
