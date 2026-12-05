/**
 * `@building-in-one/bio-geom` —— 中性 B-Rep（geom-core schema v1）。
 *
 * 对外：TS 类型、`validateBrep`/`validateBrepDocument`、文档序列化/解析、
 * 3dm sidecar JSON 互转、包围盒/计数。零依赖，Node 与浏览器都能用。
 */

export type {
  BioGeomArcCurve,
  BioGeomBounds,
  BioGeomBrep,
  BioGeomBrepFlags,
  BioGeomConeSurface,
  BioGeomCounts,
  BioGeomCurve,
  BioGeomCylinderSurface,
  BioGeomDocument,
  BioGeomEdge,
  BioGeomExtrusionSurface,
  BioGeomFace,
  BioGeomLineCurve,
  BioGeomLoop,
  BioGeomNurbsCurve,
  BioGeomNurbsSurface,
  BioGeomPlaneSurface,
  BioGeomPolylineCurve,
  BioGeomRevolutionSurface,
  BioGeomShell,
  BioGeomSphereSurface,
  BioGeomSurface,
  BioGeomTorusSurface,
  BioGeomTrim,
  BioGeomVertex,
  LoopKind,
  Vec2,
  Vec3,
} from './types.ts'
export { BIO_GEOM_FORMAT, BIO_GEOM_VERSION } from './types.ts'

export {
  DEFAULT_BREP_TOLERANCE,
  hasBioGeomErrors,
  isBioGeomBrep,
  validateBrep,
  validateBrepDocument,
} from './validate.ts'
export type { BioGeomIssue } from './validate.ts'

export {
  brepBounds,
  brepCounts,
  brepToJsonValue,
  cloneBrep,
  emptyBrep,
  isBrepDocument,
  parseBrepDocument,
  parseBrepDocumentJson,
  serializeBrepDocument,
  serializeBrepLine,
} from './document.ts'

export {
  brepFromThreeDmRecord,
  brepToThreeDmRecord,
  collapseKnots,
  expandKnots,
} from './three-dm.ts'
export type { ThreeDmExportResult, ThreeDmImportResult } from './three-dm.ts'
