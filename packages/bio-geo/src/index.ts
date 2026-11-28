export type {
  ArchDocument,
  GeoArcDef,
  GeoCircleDef,
  GeoCounters,
  GeoCurveDef,
  GeoEllipseDef,
  GeoLineDef,
  GeoObjectDef,
  GeoObjectId,
  GeoObjectKind,
  GeoPlanarSurfaceDef,
  GeoPointDef,
  GeoPolylineDef,
  GeoSplineDef,
  GeoStyle,
  Vec3,
} from './types.ts'

export { GEO_ISSUE_CODES, hasGeoErrors, validateArchDocument } from './validation.ts'
export type { GeoIssue, GeoIssueCode } from './validation.ts'

export {
  cloneArchDocument,
  documentStats,
  emptyArchDocument,
  isArchDocument,
  parseArchDocument,
  serializeArchDocument,
} from './document.ts'

export {
  arcGeometry,
  arcPoints,
  circleCenter,
  curveBounds,
  curveLength,
  documentBounds,
  ellipseParams,
  findGeoObject,
  lineEndpoints,
  nextGeoObjectId,
  polylineLength,
  polylineVertices,
  referrersOf,
  refsOf,
  resolvePoint,
  sampleCurve,
  splineFitPoints,
  surfaceArea,
  surfaceCorners,
  surfaceNormal,
  withCounterBumped,
} from './query.ts'
export type { GeoArcGeometry, GeoEllipseParams } from './query.ts'
