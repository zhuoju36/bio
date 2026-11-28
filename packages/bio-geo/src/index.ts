export type {
  ArchDocument,
  GeoCounters,
  GeoLineDef,
  GeoObjectDef,
  GeoObjectId,
  GeoObjectKind,
  GeoPlanarSurfaceDef,
  GeoPointDef,
  GeoPolylineDef,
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
  documentBounds,
  findGeoObject,
  lineEndpoints,
  nextGeoObjectId,
  polylineLength,
  polylineVertices,
  referrersOf,
  refsOf,
  resolvePoint,
  surfaceArea,
  surfaceCorners,
  surfaceNormal,
  withCounterBumped,
} from './query.ts'
