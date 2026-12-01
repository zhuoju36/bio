/**
 * `@building-in-one/bio-mesh` —— 网格内核契约与纯函数（M5a / P173）。
 *
 * 与 `bio-solid` 同一定位：**零运行时依赖**，只有类型、纯函数与 SPI；具体内核
 * （manifold-3d wasm / 原生布尔库）通过 {@link MeshKernel} 注入，换后端不改上层。
 *
 * 边界：
 * - 不 import three / wasm / DOM / Node 内置模块；
 * - 字节只在 import/export 的 `Uint8Array` 上出现，base64 由 HTTP 层处理；
 * - 错误是值（`{code,message,field?}`），不是 `Error` 子类。
 */
export * from './types.ts'
export {
  errorFromUnknown,
  httpStatusOf,
  isMeshKernelError,
  meshError,
  messageOf,
} from './errors.ts'
export { MESH_ISSUE_CODES, validateMeshData } from './validate.ts'
export type { MeshIssue, MeshIssueCode } from './validate.ts'
export {
  collectEdgeUses,
  computeArea,
  computeBounds,
  computeCenter,
  computeTriangleArea,
  computeVertexNormals,
  computeVolume,
  checkWatertight,
  countBoundaryEdges,
  countNonManifoldEdges,
  isFiniteNumber,
  isManifold,
  readVertex,
} from './geometry.ts'
export type { EdgeUse } from './geometry.ts'
export {
  cloneMesh,
  compactMesh,
  orientTriangles,
  removeDegenerateTriangles,
  repairMesh,
  weldVertices,
} from './repair.ts'
export { remeshMesh } from './remesh.ts'
export type { RemeshOptions, RemeshResult } from './remesh.ts'
export {
  buildBoundaryCutter,
  readMeshPlane,
  splitMeshByPlane,
  trimMeshByPlane,
} from './plane.ts'
export type { BoundaryCutterOutcome, MeshTrimOutcome } from './plane.ts'
export { joinMeshes } from './join.ts'
export type { MeshJoinOutcome } from './join.ts'
export { DEFAULT_FEATURE_ANGLE, extractEdgeLines } from './edges.ts'
export {
  DEFAULT_SMOOTH_FACTOR,
  DEFAULT_SMOOTH_FEATURE_ANGLE,
  DEFAULT_SMOOTH_ITERATIONS,
  DEFAULT_SMOOTH_METHOD,
  MAX_SMOOTH_ITERATIONS,
  MESH_SMOOTH_METHODS,
  smoothMesh,
} from './smooth.ts'
export type {
  MeshSmoothMethod,
  MeshSmoothOutcome,
  MeshSmoothResult,
  MeshSmoothStats,
  SmoothOptions,
} from './smooth.ts'
export {
  DEFAULT_FILL_MAX_EDGES,
  DEFAULT_UNWELD_ANGLE,
  DEFAULT_WELD_ANGLE,
  MAX_FILL_EDGES,
  cleanupMesh,
  editMeshNormals,
  extractBoundary,
  fillMeshHoles,
  flipMeshNormals,
  unifyMeshNormals,
  unweldMeshByAngle,
  unweldMeshEdges,
  weldMeshByAngle,
} from './edit.ts'
export type { CleanupOutcome, FillHolesOutcome, MeshEditOutcome } from './edit.ts'
export {
  DEFAULT_QUAD_REMESH_MAX_QUADS,
  QUAD_MESH_ISSUE_CODES,
  QUAD_MESH_MAX_FACE_SIZE,
  QUAD_MESH_MIN_FACE_SIZE,
  QUAD_REMESH_OPTION_ISSUE_CODES,
  QUAD_REMESH_SYMMETRY_AXES,
  planQuadRemesh,
  quadMeshStats,
  triangulateQuadMesh,
  validateQuadMesh,
  validateQuadRemeshOptions,
} from './quad.ts'
export type {
  QuadMeshData,
  QuadMeshIssue,
  QuadMeshIssueCode,
  QuadMeshStats,
  QuadMeshValenceBucket,
  QuadRemeshBackend,
  QuadRemeshOptionIssue,
  QuadRemeshOptionIssueCode,
  QuadRemeshOptions,
  QuadRemeshPlan,
  QuadRemeshResult,
  QuadRemeshSymmetryAxis,
} from './quad.ts'
export {
  AUTOREMESHER_WASM_BACKEND,
  DEFAULT_QUAD_REMESH_LIMITS,
  createAutoRemesherQuadBackend,
  estimateQuadRemeshCost,
} from './quad-autoremesher.ts'
export type {
  AutoRemesherQuadRemeshBackend,
  AutoRemesherQuadRemeshResult,
  AutoRemesherWasmModule,
  CreateAutoRemesherQuadBackendOptions,
  QuadRemeshCostEstimate,
  QuadRemeshLimits,
} from './quad-autoremesher.ts'
export {
  QUAD_REMESH_QUALITY_REFERENCE,
  createQuadRemeshQualityReport,
  quadRemeshInputArea,
  quadRemeshQualityWarnings,
} from './quad-quality.ts'
export type {
  QuadRemeshQualityCheck,
  QuadRemeshQualityInput,
  QuadRemeshQualityReport,
} from './quad-quality.ts'
export {
  QUAD_PROBE_FIXTURE_IDS,
  QUAD_PROBE_GATE_THRESHOLDS,
  createQuadProbeFixture,
  createQuadProbeFixtures,
  evaluateQuadProbeGate,
  measureQuadProbe,
  sameQuadMesh,
  writePolygonObj,
} from './quad-probe.ts'
export type {
  QuadProbeFaceSizeBucket,
  QuadProbeFixture,
  QuadProbeFixtureId,
  QuadProbeGateCheck,
  QuadProbeGateResult,
  QuadProbeMeasureInput,
  QuadProbeMetrics,
  QuadProbeModelType,
} from './quad-probe.ts'
export type {
  DegenerateResult,
  OrientResult,
  RepairMeshResult,
  RepairStats,
  WeldResult,
} from './repair.ts'
export {
  buildMeshData,
  decodeText,
  encodeText,
  parseObj,
  parsePly,
  parseStl,
  writeObj,
  writePly,
  writeStlAscii,
} from './io.ts'
export {
  DEFAULT_DRAFT_TOLERANCE_DEG,
  MESH_CURVATURE_KINDS,
  analyzeMeshCurvature,
  analyzeMeshDraft,
  analyzeMeshEdges,
  computeMeshStatistics,
} from './analysis.ts'
export { readSectionPlane, sectionMeshByPlane } from './section.ts'
export type { MeshSectionPlane, MeshSectionResult } from './section.ts'
export type {
  MeshAnalysisInput,
  MeshCurvatureAnalysis,
  MeshCurvatureKind,
  MeshDraftAnalysis,
  MeshEdgeAnalysis,
  MeshInertia,
  MeshMassProperties,
  MeshStatistics,
} from './analysis.ts'
