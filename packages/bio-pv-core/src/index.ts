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
  moduleRect2d,
  moduleSizeMm,
  planeNormal,
  planePoint,
  pointInRing,
  pointInSurface,
  polygonArea2d,
  rectInSurface,
} from './geometry.ts'
export type { PvRect2 } from './geometry.ts'
export { parsePvProject, validatePvProject } from './parse.ts'
