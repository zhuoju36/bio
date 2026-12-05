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

export {
  BIO_GEOM_MESH_FORMAT,
  BIO_GEOM_MESH_VERSION,
  BREP_TESSELLATE_TIER_DEFAULTS,
  BREP_TESSELLATION_TIERS,
  DEFAULT_COARSE_TESSELLATE_ANGLE,
  DEFAULT_COARSE_TESSELLATE_DEFLECTION,
  DEFAULT_COARSE_TESSELLATE_MAX_TRIANGLES,
  DEFAULT_FINE_TESSELLATE_ANGLE,
  DEFAULT_FINE_TESSELLATE_DEFLECTION,
  DEFAULT_FINE_TESSELLATE_MAX_TRIANGLES,
  DEFAULT_TESSELLATE_ANGLE,
  DEFAULT_TESSELLATE_BATCH_SIZE,
  DEFAULT_TESSELLATE_DEFLECTION,
  DEFAULT_TESSELLATE_ENDPOINT,
  DEFAULT_TESSELLATE_MAX_TRIANGLES,
  DEFAULT_TESSELLATE_TIMEOUT_MS,
  brepMeshCacheKey,
  brepTessellationKey,
  createTessellationCache,
  hashTessellationText,
  isBrepTessellationTier,
  meshByteSize,
  normalizeTessellateParams,
  parseMeshLine,
  parseMeshPayload,
  tessellateBrep,
  tessellateBreps,
  tessellateParamsKey,
  tessellationTierParams,
} from './tessellate.ts'
export type {
  BioGeomMesh,
  BioGeomMeshStats,
  BioGeomTessellateParams,
  BrepTessellationTier,
  NormalizedTessellateParams,
  TessellateBatchEntry,
  TessellateBrepInput,
  TessellateBrepResult,
  TessellateClientOptions,
  TessellateError,
  TessellationCache,
  TessellationCacheOptions,
  TessellationCacheStats,
  TessellationFetch,
  TessellationFetchInit,
  TessellationFetchResponse,
} from './tessellate.ts'
