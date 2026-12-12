/**
 * `client/semantics/` 的唯一公开入口（ADR-0066 M0）。
 *
 * M1 的面板/命令、M2 的 AI 工具与指标联动都只 import 这里，不直接深入各文件：
 * 语义模型（LevelTable / BuildingSpec）与切片内核（slice）是稳定契约，
 * 内部文件可以重组而不破坏调用方。
 */

export {
  LEVEL_TABLE_VERSION,
  LEVEL_STRING_KEY,
  normalizeLevelTable,
  serializeLevelTable,
  parseLevelTable,
  levelAtElevation,
  totalHeight,
} from './level-table.js'

export {
  BUILDING_STRING_KEY,
  BUILDING_SPEC_VERSION,
  BUILDING_USE_TYPES,
  DEFAULT_BUILDING_USE_TYPE,
  WWR_ORIENTATIONS,
  FACADE_ORIENTATIONS,
  normalizeBuildingSpec,
  serializeBuildingSpec,
  parseBuildingSpec,
} from './building-spec.js'

export {
  DEFAULT_TOLERANCE,
  DEFAULT_SAMPLE_RATIO,
  OPEN_CHAIN_REASON,
  readMeshData,
  sliceMeshAtZ,
  sliceMeshLevels,
  meshSliceRange,
} from './slice.js'

export {
  FACADE_DIRECTIONS,
  FACADE_NORMAL_COS_THRESHOLD,
  computeFacadeAreas,
} from './facades.js'

export { meshSurfaceArea, meshVolume, shapeCoefficient } from './shape.js'

export {
  DOC_STORE_KEY,
  DOC_STORE_VERSION,
  DOC_CONTEXT_SERVICE_ID,
  GRID_AXES,
  defaultLevelTable,
  emptyGrids,
  defaultDocStore,
  normalizeGrids,
  normalizeDocStore,
  serializeDocStore,
  parseDocStore,
  parseGridValueList,
  createDocumentStore,
} from './document-store.js'
