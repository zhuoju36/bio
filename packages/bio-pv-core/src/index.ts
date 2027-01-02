export {
  PV_MAX_MODULE_COUNT,
  PV_PROJECT_FORMAT_VERSION,
} from './types.ts'
export type {
  PvArrayBlock,
  PvDerivedLayout,
  PvDerivedSurface,
  PvInspection,
  PvIssue,
  PvLayoutSummary,
  PvLocation,
  PvModuleInstance,
  PvModuleOrientation,
  PvModuleSpec,
  PvParseResult,
  PvPlane,
  PvPoint2,
  PvProject,
  PvRoof,
  PvRoofSurface,
  PvVec3,
} from './types.ts'
export { createDefaultPvProject } from './defaults.ts'
export type { DefaultPvProjectOptions } from './defaults.ts'
export { derivePvProject } from './derive.ts'
export {
  computeRingBounds,
  computeSurfaceBounds,
  holeInOutline,
  holesOverlap,
  isSimplePolygon2d,
  moduleRect2d,
  moduleSizeMm,
  planeNormal,
  planePoint,
  pointInRing,
  pointInSurface,
  polygonArea2d,
  rectInSurface,
  rectsOverlapStrict,
} from './geometry.ts'
export type { PvRect2, PvSurfaceBounds } from './geometry.ts'
export {
  PV_MAX_ARRAYS,
  PV_MAX_COORD_MM,
  PV_MAX_GAP_MM,
  PV_MAX_HOLES_PER_SURFACE,
  PV_MAX_MODULE_DIM_MM,
  PV_MAX_MODULE_SPECS,
  PV_MAX_RATED_POWER_W,
  PV_MAX_RING_VERTICES,
  PV_MAX_ROOFS,
  PV_MAX_SURFACES_PER_ROOF,
  PV_MAX_TOTAL_VERTICES,
  parsePvProject,
  validatePvProject,
} from './parse.ts'
