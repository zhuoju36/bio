/**
 * 最小可交互 UI 的后端。
 *
 * 一个 Node HTTP 服务，三件事：
 *  1. 静态文件：页面、UI 外壳、three.js（都从本地依赖取，不依赖 CDN）；
 *  2. 计算 API：工作区列表、几何、求解——一切数值来自真实链路
 *     （工程模型 → 派生 → femrs WASM → 带溯源的结果）；
 *  3. 前端只负责画和点，不做任何结构计算。
 */
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { constants as zlibConstants, createGzip } from 'node:zlib'
import { basename, dirname, extname, isAbsolute, join, normalize, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cpus, homedir, loadavg } from 'node:os'

import {
  DRAFT_SIDECAR_INSTALL_STEPS,
  normalizeStyleReferences,
  planDraftOpen,
  resolveDraftFileName,
  type DraftGeometryEntity,
  type DraftSidecarDone,
} from '@building-in-one/bio-draft'
import { documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  CoordinateMemberV8,
  ProjectDocumentV8,
  Provenance,
} from '@building-in-one/bio-struct-analysis'
import type {} from '@building-in-one/bio-plugin-ai'
import { prepareAiSettingsUpdate } from '@building-in-one/bio-plugin-ai'
import type { SpeechService } from '@building-in-one/bio-plugin-speech'
import type {} from '@building-in-one/bio-plugin-speech'
import type {} from '@building-in-one/bio-plugin-cad'
import type {} from '@building-in-one/bio-plugin-struct'
// `ctx.structAnalysis` 等插件槽位的仅类型增强（编译期擦除，零运行时静态包耦合）。
import type {} from '@building-in-one/bio-plugin-struct-workbench'
import type {} from '@building-in-one/bio-plugin-steel-design'
import type {} from '@building-in-one/bio-plugin-concrete-design'
import type {} from '@building-in-one/bio-plugin-aluminum-design'
import type {} from '@building-in-one/bio-plugin-timber-design'
import { resolveFemrsSidecarBinary } from '@building-in-one/bio-struct-solver-femrs'
import type { PythonSandboxService } from '@building-in-one/bio-plugin-python-sandbox'
import type {} from '@building-in-one/bio-plugin-python-sandbox'
import { pluginContext } from '@building-in-one/bio-sdk'
import type { AnalysisRun, SolveLogEntry, StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'
import { composeProfile, runTool } from '@building-in-one/bio-core'
import type { BioBundleManifest } from '@building-in-one/bio-bundle'
import type { BioProfile, ToolDescriptor } from '@building-in-one/bio-core'
import { createFileStore } from '@building-in-one/bio-settings'
import { createManifoldMeshKernel } from '@building-in-one/bio-mesh-manifold'
import { createSdfKernel } from '@building-in-one/bio-sdf'
import { createHost, createPlatformIfcProfileSetup } from '@building-in-one/bio-host'
import {
  createProfileRuntime,
  installLoader,
  resolvePluginClient,
  resolvePluginEntry,
} from '@building-in-one/bio-host'
import { createSettingsFromRuntime } from '@building-in-one/bio-host'
import type { DiscoveredBundle } from '@building-in-one/bio-host'
import { RESTART_EXIT_CODE } from '@building-in-one/bio-updater'
import type { PackageUpdateSpec } from '@building-in-one/bio-updater'
import { SystemUpdateController } from './src/system-update.ts'
import type { GuardFailure } from './src/system-update.ts'
import { UserPluginManagerController } from './src/user-plugin-controller.ts'
import { PluginCatalogClient, BundleCatalogClient } from './src/plugin-catalog.ts'
import type { UserPluginAppliedEvent, UserPluginAppliedOutcome } from './src/user-plugin-controller.ts'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import {
  allowAgentSolveFromEnv,
  listServerTools,
  resolveToolCall,
  toGatewayResponse,
} from './src/tool-gateway.ts'
import {
  createBuiltinPythonSandboxCoordinator,
  createWorkbenchPythonContextProvider,
  pythonSandboxClearCacheResponse,
  pythonSandboxStatusResponse,
  runWithPythonSelection,
} from './src/python-context.ts'
import { createWorkbenchPythonBatchExecutor } from './src/python-batch.ts'
import { withForcedKeyReentry } from './src/ai-settings.ts'
import {
  AI_PERMISSIONS_FILE_NAME,
  AiPermissionError,
  AiPermissionStore,
} from './src/ai-permissions.ts'
import {
  InvalidJsonBodyError,
  RequestBodyTooLargeError,
  readJsonBody,
  readRequestBody,
} from './src/body-limit.ts'
import {
  draftBlockCatalog,
  draftBlocksNotFoundMessage,
  draftBlocksRequest,
  selectDraftBlocks,
} from './src/draft-blocks.ts'
import { checkCatalogUrlRequest, checkLocalMutationRequest } from './src/local-request-guard.ts'
import {
  checkHeadlessBearerAuth,
  classifyHeadlessBlockedRoute,
  isLoopbackBindHost,
  publicHeadlessPolicySummary,
  resolveHeadlessPolicy,
  stripHeadlessExcludedPlugins,
  type HeadlessPolicy,
} from './src/headless.ts'
import { HeadlessJobManager, type HeadlessJobStatus } from './src/headless-jobs.ts'
import {
  HeadlessSessionManager,
  SESSION_ID_HEADER,
  resolveRequestSessionId,
  type HeadlessSessionStateSnapshot,
  type SessionSwapHooks,
} from './src/headless-sessions.ts'
import { acceptsGzip, finishResponseQuietly, writeJsonResponse } from './src/http-reply.ts'

import { caseResultsSuccess, parseCaseResultsRequest } from './src/case-results.ts'
import { createResultPersistence } from './src/result-persistence.ts'
import { resolveResultQuota, resolveResultsRoot } from './src/result-store.ts'
import { defaultDerivationResultCache } from './src/derivation-cache.ts'
import { buildHealthResponse } from './src/health.ts'
import { buildOpenApiDocument } from './src/openapi.ts'
import { createRequestActivityTracker } from './src/request-activity.ts'
import { listWorkspaces } from './src/model.ts'
import {
  BENCH_PRESET_IDS,
  BENCH_SOLVABLE_PRESETS,
  benchMemberFormula,
  benchStats,
  buildBenchDocument,
  buildBenchGeometry,
  encodeBenchGeometry,
  isBenchPresetId,
  resolveBenchPreset,
} from './src/bench.ts'
import type { BenchPresetId } from './src/bench.ts'
import { generateRequest, previewGenerationRequest } from './src/generate-endpoint.ts'
import type { GenerateRequestBody } from './src/generate-endpoint.ts'
import {
  createGeoCurveService,
  createGeoService,
  dispatchGeoCurveAction,
  resolveGeoCurveRoute,
} from './src/geo-api.ts'
import type { GeoApiResponse, GeoWriteOptions } from './src/geo-api.ts'
import {
  createGeoShapeService,
  dispatchGeoShapeAction,
} from './src/geo-shape-api.ts'
import type { GeoShapeApiResponse } from './src/geo-shape-api.ts'
import {
  createGeoSurfaceService,
  dispatchGeoSurfaceAction,
  resolveGeoSurfaceRoute,
} from './src/geo-surface-api.ts'
import {
  GEO_DXF_MAX_BYTES,
  createGeoDxfGateway,
  geoDxfExportRequest,
  geoDxfImportRequest,
} from './src/geo-dxf-api.ts'
/**
 * Brep 显示三角化（M2-B）：`geom-sidecar --tessellate` 的服务端薄封装。
 * 只在请求时 spawn；sidecar 缺失是 503 能力缺失，不阻塞服务启动。
 */
import {
  MAX_TESSELLATE_BODY_BYTES,
  createGeoBrepTessellateService,
  createGeomSidecarTessellateKernel,
  resolveGeoBrepTessellateRoute,
} from './src/geo-brep-tessellate-api.ts'
import {
  createBrepMeshDiskCache,
  resolveBrepMeshCacheMaxBytes,
} from '@building-in-one/bio-geom/node'
import { surfaceAnalysisResponse } from './src/surface-analysis.ts'
// 原生 3dm sidecar（B 原型）：按路径读大文件，绕开 wasm 的 4 GB 地址空间。
// 这里的 import 只是装配；Python/rhino3dm 是否可用由 `probeNative3dm` 在
// 请求时判定，缺失时回 503 安装说明，不阻塞服务启动。
import {
  Bio3dmNativeError,
  export3dmWithBreps,
  import3dmFromPath,
  probeNative3dm,
} from '@building-in-one/bio-3dm-native'
import type { Native3dmAvailability } from '@building-in-one/bio-3dm-native'
import {
  NATIVE_BREP_PATH,
  NATIVE_SURFACE_PATH,
  createNativeSurfaceService,
} from './src/native-surface-api.ts'
import {
  GEO_BREP_PATH,
  createGeoBrepService,
  dispatchGeoBrepAction,
  resolveGeoBrepRoute,
} from './src/geo-brep-api.ts'
import type { GeoBrepApiResponse } from './src/geo-brep-api.ts'
import {
  MESH_PATH,
  createLazyMeshKernel,
  createMeshService,
  dispatchMeshAction,
  resolveMeshRoute,
} from './src/mesh-api.ts'
import type { MeshApiResponse } from './src/mesh-api.ts'
import { createQuadRemeshBackendProvider } from './src/quadremesh-wasm.ts'
import {
  SDF_PATH,
  createLazySdfKernel,
  createSdfService,
  dispatchSdfAction,
  resolveSdfRoute,
} from './src/sdf-api.ts'
import { aiVerifyResponse } from './src/ai-verify.ts'
import { createAiCatalogCache } from './src/ai-catalog.ts'
import { chatSelectionFor, validateModelSelection } from './src/ai-model-selection.ts'
import { createNdjsonWriter, parseChatStreamBody, runChatStream } from './src/ai-chat-stream.ts'
import {
  AI_IMAGE_ACCEPT,
  AI_IMAGE_LIMITS,
  gcAiImages,
  latestUserMessageHasImages,
  materializeChatMessages,
  messagesHaveImages,
  readAiImage,
  saveAiImage,
} from './src/ai-images.ts'
import type { AiImageFailure } from './src/ai-images.ts'
import { AiSessionError, isValidSessionId, isValidProfileId } from './src/ai-sessions.ts'
import type { AiSessionStore } from './src/ai-sessions.ts'
import { AiScopeError, AiScopedSessionManager } from './src/ai-scoped-sessions.ts'
import { projectFileTools } from './src/project-file-tools.ts'
import { aiRulesResponse, createAiRulesLoader } from './src/ai-rules.ts'
import type { PlanToolInfo } from './src/ai-plan.ts'
import {
  definitionsSnapshot,
  importDefinitionRequest,
  librariesSnapshot,
  massSourceDefinitionRequest,
  responseSpectrumDefinitionRequest,
  materialDefinitionRequest,
  sectionDefinitionRequest,
  timeFunctionDefinitionRequest,
} from './src/definitions.ts'
import { linkPropertyRequest } from './src/link-properties.ts'
import {
  DEFAULT_PROFILE_ID,
  NO_CAPABILITIES,
  ProfileSwitchController,
  appendProfileSwitchHint,
  createActiveProfileStore,
  profileUnavailableResponse,
  resolveStartupProfile,
} from './src/profile-switch.ts'
import type {
  ProfileCapabilities,
  ProfileEnvironment,
  ProfileSwitchRuntime,
} from './src/profile-switch.ts'
import { PROFILES } from './src/profiles.ts'
import {
  EMPTY_PLUGIN_OVERRIDES,
  PLUGIN_OVERRIDES_FILE,
  applyOverrides,
  cascadeDisable,
  disabledIdsForProfile,
  enableConflicts,
  normalizeOverrides,
  pluginList,
  profilePluginIds,
  readPluginOverrides,
  setDisabled,
  writePluginOverrides,
} from './src/plugin-overrides.ts'
import type { PluginOverrides } from './src/plugin-overrides.ts'
import {
  composeProfileWithUserPlugins,
  loadExternalUserPlugins,
  resolveSafePluginStaticFile,
  userPluginIdsInProfile,
} from './src/user-plugins.ts'
import {
  builtInBaseBundlesOf,
  evaluateBundleRemoval,
  filterRunnableBuiltInProfiles,
  loadInstalledBundles,
  mergeProfilesWithInstalledBundles,
} from './src/user-bundles.ts'
import {
  readPackageVersion,
  resolveBundledOrDocsDir,
  resolveDraftFixturesDir,
  resolveOptionalPackageEntry,
  resolveOptionalPackageEntryFromDir,
  resolvePackageDistDir,
  resolvePackageRoot,
} from './src/runtime-paths.ts'
import {
  DRAFT_MODULE_ENV,
  adoptDraftModulePath,
  preflightDraftModule,
} from './src/draft-module.ts'
import {
  DRAFT_GEOM_MODULE_ENV,
  DRAFT_WASM_GEOM_SPECIFIER,
  DRAFT_WASM_IO_SPECIFIER,
  adoptInstalledBundleDraftKernels,
} from './src/bundle-kernels.ts'
import {
  encodeSolveResponse,
  openSolveDocument,
  prepareSolveRequest,
  solveRequest,
  solveResponseOf,
} from './src/solve.ts'
import type { PreparedSolveRequest } from './src/solve.ts'
import type { SerializedStructSpecialization } from './src/solve-worker-protocol.ts'
import { solveFailureCode } from './src/solve-errors.ts'
import { solveToolAnalysisView } from './src/solve-tool-backend.ts'
import {
  cancelSolveJobOnResponseClose,
  handleAgentSolveToolCall,
} from './src/solve-tool-gateway.ts'
import {
  defaultStateWorkspace,
  prioritizeActiveWorkspace,
  activeDiskWorkspaceOf,
} from './src/workspace-default.ts'
import {
  combinationGenerateRequest,
  combinationGeneratorsRequest,
  combinationRecomputeRequest,
  combinationResultRequest,
} from './src/struct-combinations-api.ts'
import { projectStagedRun, stagedCaseNamesOf } from './src/staged-run-projection.ts'
import {
  SOLVE_CANCELLED,
  SOLVE_TIMEOUT,
  SOLVE_WORKER_DOCUMENT_INVALID,
  SOLVE_WORKER_SOLVE_FAILED,
  SOLVE_WORKER_WASM_MISSING,
  serializeStructSpecialization,
} from './src/solve-worker-protocol.ts'
import type { SolveNativeStatus } from './src/solve-worker-protocol.ts'
import { SOLVE_SIDECAR_MISSING, SOLVE_SIDECAR_START_FAILED } from './src/solve-sidecar-protocol.ts'
import {
  SolveBackendError,
  resolveSolveRuntime,
  solveRuntimeLabel,
  solveRuntimeProcessLabel,
} from './src/solve-backend.ts'
import type { SolveBackend, SolveBackendJob, SolveRuntime } from './src/solve-backend.ts'
import { SolveWorkerRegistry } from './src/solve-worker-runner.ts'
import { SolveSidecarBackend } from './src/solve-sidecar-runner.ts'
import {
  isSolveInProgressError,
  solveInProgressBody,
  writeSolveInProgress,
} from './src/solve-in-progress.ts'
import { buildStateResponse, createStateResponseCache } from './src/state.ts'
import { createInFlight } from './src/in-flight.ts'
import {
  DocumentSession,
  UnknownWorkspaceError,
  readWorkbenchDocument,
  resolveWorkspaceDocumentForOpen,
} from './src/current-document.ts'
import { WorkspaceProjectError, createProjectWorkspace } from './src/workspace-projects.ts'
import {
  DEFAULT_ROOT_ID,
  WorkspaceRootError,
  createWorkspaceProjectResolver,
  discoverWorkspaceProjectIndex,
  openWorkspaceRoots,
  resolveRequestedRoot,
  workspaceIdForLocalFilePath,
  workspaceProjectIdOf,
} from './src/workspace-roots.ts'
import { saveWorkspaceDocument } from './src/workspace-save.ts'
import {
  DXF_IMPORT_ENDPOINT,
  MAX_DXF_BYTES,
  createDxfOpener,
  dxfImportRequest,
} from './src/dxf-import.ts'
import {
  DXF_EXPORT_ENDPOINT,
  createDxfWriter,
  dxfExportRequest,
} from './src/dxf-export.ts'
import {
  MAX_S2K_BYTES,
  S2K_IMPORT_ENDPOINT,
  s2kImportRequest,
} from './src/s2k-import.ts'
import { S2K_EXPORT_ENDPOINT, s2kExportRequest } from './src/s2k-export.ts'
import { FRAME_STRESS_ENDPOINT, frameStressRequest } from './src/frame-stress.ts'
import {
  SOLID_MAX_IMPORT_BYTES,
  httpStatusOf,
  solidError,
} from '@building-in-one/bio-solid'
import type {
  GeoBrepKernel,
  GeoCurveKernel,
  GeoCurveSelfIntersectKernel,
  GeoShapeKernel,
  GeoSurfaceKernel,
  SolidKernel,
  SolidKernelError,
} from '@building-in-one/bio-solid'
import { NativeOcctKernel } from '@building-in-one/bio-occt-native'
import { GeomRustKernel } from '@building-in-one/bio-geom-kernel'
import { SolidKernelClient, asSolidError } from './src/solid-kernel.ts'
import { handleSolidOperation } from './src/solid-service-api.ts'
import { unavailableSubKernel } from './src/solid-sub-kernel.ts'
import { solidStatusBody } from './src/solid-capability-api.ts'
import { selectGeometryKernel } from './src/solid-runtime.ts'
import {
  documentJsonResponse,
  documentOpenFromSourceResponse,
  documentOpenResponse,
  documentSaveAsResponse,
  documentSaveResponse,
  documentValidateResponse,
  modelCsvResponse,
  resultsCsvResponse,
} from './src/document-api.ts'
import type { ApiResponse } from './src/document-api.ts'
import { openRequest } from './src/struct-open.ts'
import type { OpenRequestBody } from './src/struct-open.ts'
import { validationRegistriesFromContext } from './src/validation-registries.ts'
import { buildStructSnapshot, serializeAnalysisRun, serializeCheckSpecs } from './src/struct-snapshot.ts'
import {
  collectStructStateCacheKey,
  createStructStateResponseCache,
  sameStructStateBaseKey,
  sameStructStateCacheKey,
} from './src/struct-state-cache.ts'
import type { StructStateCacheKey, StructStateChecksSnapshot } from './src/struct-state-cache.ts'
import {
  arrayRequest,
  cloneRequest,
  createMember,
  groupLockedError,
  groupsRequest,
  jointPatchRequest,
  jointRemoveRequest,
  jointSplitRequest,
  jointsCreateRequest,
  jointsBatchPatchRequest,
  jointsBatchRemoveRequest,
  linksRequest,
  jointsJoinRequest,
  jointsListRequest,
  memberReferencesBatchRequest,
  memberReferencesRequest,
  membersBatchCreateRequest,
  membersBatchPatchRequest,
  membersBatchRemoveRequest,
  membersBatchUpdateRequest,
  membersReverseRequest,
  membersRequest,
  mirrorRequest,
  rigidLinksRequest,
  transformRequest,
} from './src/struct-edit.ts'
import { redoRequest, undoRequest } from './src/struct-undo.ts'
import {
  axesAppendRequest,
  axesBatchRemoveRequest,
  axesBatchUpdateRequest,
  axesListRequest,
  axesRemoveRequest,
  axesUpdateRequest,
} from './src/struct-axes-api.ts'
import {
  AXES_IMPORT_ENDPOINT,
  AXES_IMPORT_OPTIONS_HEADER,
  AXES_IMPORT_SCAN_ENDPOINT,
  MAX_AXES_IMPORT_BYTES,
  axesImportApplyRequest,
  axesImportScanRequest,
} from './src/struct-axes-import.ts'
import {
  MAX_REFERENCE_BYTES,
  REFERENCES_ENDPOINT,
  REFERENCES_GEOMETRY_ENDPOINT,
  REFERENCES_IMPORT_ENDPOINT,
  REFERENCES_SCAN_ENDPOINT,
  createReferenceSessionStore,
  referenceDeleteRequest,
  referenceGeometryRequest,
  referenceImportRequest,
  referenceListRequest,
  referenceReloadRequest,
  referenceScanRequest,
  referenceUpdateRequest,
} from './src/struct-reference-store.ts'
import {
  base64JsonBodyLimit,
  checkLocalFilePath,
  checkLocalWritePath,
  readFileSource,
  resolveFileCapabilities,
  resolveFileSink,
  resolveFileSinkQuery,
  resolveFileSourceRequest,
} from './src/file-source.ts'
import type { FileCapabilities, FileSink, FileSourceError } from './src/file-source.ts'
import {
  IFC_UPLOAD_DIR,
  cleanupStaleIfcUploadTemps,
  persistUploadedIfc,
} from './src/bim-upload.ts'
import { respondExportWithSink } from './src/export-target.ts'
import {
  recordEditRequest,
  recordHistoryStep,
  sameDocument,
  stateWithHistory,
} from './src/struct-history.ts'
import {
  multistoryHistoryLabel,
  multistoryLockedError,
  multistoryToolHistoryLabel,
} from './src/multistory-host.ts'
import { structDefinitionTools } from './src/struct-tools-definitions.ts'
import { structEditTools } from './src/struct-tools-edit.ts'
import { structGroupStageTools } from './src/struct-tools-groups.ts'
import { structProjectTools } from './src/struct-tools-project.ts'
import { structSessionTools } from './src/struct-tools-session.ts'
import { DEFAULT_MANUAL_DIR, helpTools, listManualTopics } from './src/struct-tools-help.ts'
import {
  STRUCT_EVENT_NAMES,
  StructEventHub,
  bridgeStructEvents,
  serializeLockChanged,
} from './src/struct-events.ts'
import {
  WorkspaceFilesError,
  listWorkspaceDirectory,
} from './src/workspace-files.ts'


const HERE = resolvePackageRoot(import.meta.url)
const PUBLIC = join(HERE, 'public')
/**
 * AI 工具手册目录：优先 `BIO_AI_TOOLS_DIR` / 包内 `assets/ai-tools`，
 * 仓库开发态回落到 `docs/ai-tools`。
 */
const AI_MANUAL_DIR = DEFAULT_MANUAL_DIR
const DRAFT_FIXTURES_DIR = resolveDraftFixturesDir(HERE, import.meta.url)

/**
 * 手册主题数（动态上下文的一行提示用）。
 *
 * 读不到目录时返回 0，而不是让 `/api/ai/status` 失败：状态接口是 AI 面板的
 * 基础设施，手册只影响“提示里多一句可查”，不该连模型状态都拿不到。
 */
function manualTopicCount(): number {
  try {
    return listManualTopics(AI_MANUAL_DIR).length
  } catch {
    return 0
  }
}

/**
 * AI 规则包目录：优先 `BIO_AI_RULES_DIR` / 包内 `assets/ai-rules`，
 * 仓库开发态回落到 `docs/ai-rules`。
 */
const AI_RULES_DIR = resolveBundledOrDocsDir(HERE, 'ai-rules', 'BIO_AI_RULES_DIR')
const aiRulesLoader = createAiRulesLoader({ dir: AI_RULES_DIR })
const PORT = Number(process.env['PORT'] ?? 5199)
/** 实例数据目录（ADR-0012 §七：设置是实例数据，不在仓库里）。 */
const DATA_DIR =
  process.env['BIO_DATA_DIR']?.trim() ||
  process.env['DATA_DIR']?.trim() ||
  join(homedir(), '.bio')

/**
 * 统一文件 IO 能力（M0）：启动时按环境变量解析一次。
 *
 * Web 部署默认 `localFiles=false`（`BIO_LOCAL_FILE_ROOTS` 为空时）；根目录在
 * 启动时 `realpath` 并去重，之后不再变化——请求路径的安全层见
 * `src/file-source.ts`。
 */
const fileIoBaseCapabilities = resolveFileCapabilities(process.env, {
  warn: (message) => console.warn(`[bio-demo] 文件 IO：${message}`),
})
let fileIoCapabilities = fileIoBaseCapabilities
// 启动时异步清理异常退出残留的 IFC 上传临时文件与 AI 孤儿图片（ADR-0083 P1-5 / P2-11）。
void cleanupStaleIfcUploadTemps(DATA_DIR)
void gcAiImages({ dataDir: DATA_DIR }).catch(() => {})
console.log(
  `[bio-demo] 文件 IO：upload=on，localFiles=${fileIoCapabilities.localFiles}` +
    `，roots=${fileIoCapabilities.roots.length} 个` +
    `，serverFiles=${fileIoCapabilities.serverFiles}` +
    `，单文件上限 ${(fileIoCapabilities.maxUploadBytes / 1024 / 1024).toFixed(0)} MB`,
)

/**
 * 求解结果的**服务端权威**存储（P150）。
 *
 * 目录：`BIO_RESULTS_DIR` 优先，否则 `<DATA_DIR>/struct-results`；一个
 * `<guid>/<inputHash>.bin.gz` 存一份合并后的结果（见 `src/result-store.ts`）。
 * 这里只创建门面：写/读/GC 的顺序与失败回滚都在 `src/result-persistence.ts`，
 * 路由只负责"什么时候调用"。
 */
/**
 * 最近一次成功求解的**实际口径**（后端 + 内核版本，进程内状态）。
 *
 * 只用于结果缓存采纳前的兼容性检查：本进程已经用某个后端 / 内核算过，之后
 * 打开文档时若缓存来自另一个后端或内核版本，就不静默复用（见
 * `result-persistence.ts` 的 `cachedResultCompatibility`）。进程刚启动时没有
 * 期望，此时保持既有恢复语义（缓存仍可恢复；结果自身带 provenance 可查）。
 */
let lastSolvedProvenance: Provenance | undefined
/** 最近一次求解宿主上报的原生 femrs 后端状态（含 PID / 协议版本 / 能力）。 */
let lastNativeStatus: SolveNativeStatus | undefined
/** 是否见过原生后端 READY：用于区分"首次握手失败"与"已就绪会话被废弃/重启中"。 */
let nativeReadySeen = false
const resultPersistence = createResultPersistence({
  resultsRoot: resolveResultsRoot(DATA_DIR),
  quota: resolveResultQuota(),
  warn: (message) => console.warn(`[bio-demo] ${message}`),
  cacheExpectation: () =>
    lastSolvedProvenance === undefined
      ? undefined
      : {
          ...(lastSolvedProvenance.backend === undefined
            ? {}
            : { backend: lastSolvedProvenance.backend }),
          ...(lastSolvedProvenance.kernelVersion === undefined
            ? {}
            : { kernelVersion: lastSolvedProvenance.kernelVersion }),
        },
})

/**
 * 三维几何对象服务（P169 M1a）：内存单例 + `DATA_DIR/arch-geo.json` 持久化。
 *
 * **不随配置切换重建**：M1 的几何文档是进程级会话状态，切换配置只改变
 * 能力门禁（`capabilities.cad3d`），不清空用户正在编辑的几何。要做到"每个
 * profile 一份几何文档"，得先有文档归属模型（M2 的图层/项目），现在提前清空
 * 只会让一次误切专业丢掉未保存的几何。
 */
const geoService = createGeoService({ dataDir: DATA_DIR })
/**
 * 中性 Brep 显示三角化服务（M2-B）：**不碰文档**，mesh 只回给客户端做显示缓存。
 * 进程级单例，内部限制同时 2 个 geom-sidecar；二进制路径/超时可用
 * `GEOM_SIDECAR_BIN` / `BIO_GEOM_TESS_TIMEOUT_MS` 覆盖。
 */
/**
 * 显示网格磁盘缓存（M3）：`<DATA_DIR>/brep-mesh-cache`（`BIO_BREP_MESH_CACHE_DIR`
 * 可覆盖），容量缺省 2 GiB（`BIO_BREP_MESH_CACHE_BYTES` 可覆盖）。
 *
 * 缓存是**纯优化**：`BIO_BREP_MESH_CACHE=off` 可整体关闭（用于对比冷启动/
 * 排障），关闭时行为与 M2-B 完全一致。目录创建/扫描都在第一次读写时进行，
 * 不阻塞服务启动。
 */
const brepMeshCache =
  process.env['BIO_BREP_MESH_CACHE']?.trim().toLowerCase() === 'off'
    ? null
    : createBrepMeshDiskCache({
        dir:
          process.env['BIO_BREP_MESH_CACHE_DIR']?.trim() || join(DATA_DIR, 'brep-mesh-cache'),
        maxBytes: resolveBrepMeshCacheMaxBytes(),
      })
const geoBrepTessellateService = createGeoBrepTessellateService(
  createGeomSidecarTessellateKernel({
    ...(process.env['BIO_GEOM_TESS_TIMEOUT_MS'] === undefined
      ? {}
      : { timeoutMs: Number(process.env['BIO_GEOM_TESS_TIMEOUT_MS']) }),
  }),
  brepMeshCache === null ? {} : { cache: brepMeshCache },
)
/**
 * 工作区根注册表（服务端权威，持久化在 `DATA_DIR/workspace-roots.json`）。
 *
 * `BIO_WORKSPACE_DIR` **只用于首次播种** default 根：没有配置文件时用它，
 * 否则用 `~/bio-projects`。已有配置文件后不再看环境变量——否则改一次部署
 * 环境变量就会把用户自己添加的根覆盖掉（静默数据丢失）。
 *
 * 播种目录创建失败不阻塞启动：注册表把原因带进快照，设置页原样显示。
 */
const workspaceRoots = openWorkspaceRoots({
  dataDir: DATA_DIR,
  // exactOptionalPropertyTypes：没设环境变量时**不传** seedPath（而不是传 undefined），
  // 语义上"没有播种路径 → 用 ~/bio-projects"。
  ...(process.env['BIO_WORKSPACE_DIR'] === undefined
    ? {}
    : { seedPath: process.env['BIO_WORKSPACE_DIR'] }),
})
/** 磁盘项目访问面：`default:项目` / 旧 `fs:项目` / `work:子/项目` 都由它解析。 */
const workspaceProjects = createWorkspaceProjectResolver(workspaceRoots)
/**
 * 内存工作台的参照会话存储（夹具等非磁盘工作区；仅本进程、明确不持久化）。
 * 磁盘项目的参照清单在各自项目目录的 `references.json` sidecar 里。
 */
const referenceSession = createReferenceSessionStore()

/**
 * M3：`BIO_SERVER_FILES=1` 的演示模式把已登记的工作区根并入文件 IO 允许根。
 *
 * 这样「打开目录…」/自动提升登记的工作区目录立刻能当本机文件来源读写，
 * 而不必再重启服务把路径写进 `BIO_LOCAL_FILE_ROOTS`。Web 默认关闭该模式，
 * 根集合仍只认启动时的环境变量；根被移除 / 改路径时重新计算，旧根不残留。
 */
function syncFileIoRoots(): void {
  if (fileIoBaseCapabilities.serverFiles !== true) {
    fileIoCapabilities = fileIoBaseCapabilities
    return
  }
  const roots = [
    ...new Set([
      ...fileIoBaseCapabilities.roots,
      ...workspaceRoots.roots().map((root) => root.path),
    ]),
  ]
  fileIoCapabilities = {
    ...fileIoBaseCapabilities,
    roots,
    localFiles: fileIoBaseCapabilities.localFiles || roots.length > 0,
  }
}
syncFileIoRoots()

for (const warning of workspaceRoots.warnings()) {
  console.warn(`[bio-demo] 工作区根：${warning}`)
}
const defaultRoot = workspaceRoots.defaultRoot()
console.log(
  `[bio-demo] 工作区根 ${workspaceRoots.roots().length} 个` +
    (defaultRoot === undefined ? '' : `；默认根 ${defaultRoot.path}`) +
    `；配置 ${workspaceRoots.configPath}`,
)
const require = createRequire(import.meta.url)

// three 的 exports 不暴露 ./package.json，从入口文件反推包根
const THREE_ROOT = dirname(dirname(require.resolve('three')))
const THREE_BUILD = join(THREE_ROOT, 'build')
const THREE_JSM = join(THREE_ROOT, 'examples/jsm')

/** UI 外壳：优先通过包依赖解析，仓库未单独声明时回退到工作区包目录。 */
const BIO_UI_DIST = resolvePackageDistDir(
  '@building-in-one/bio-ui',
  import.meta.url,
  resolve(HERE, '../../packages/bio-ui'),
)
/** 核心包：浏览器侧复用 core 的 CommandStack，不重写撤销栈。 */
const BIO_CORE_DIST = resolvePackageDistDir(
  '@building-in-one/bio-core',
  import.meta.url,
  resolve(HERE, '../../packages/bio-core'),
)
/**
 * 国际化包：bio-ui 与客户端插件都按裸模块名 `@building-in-one/bio-i18n` import，
 * 页面 importmap 把它映射到 `/vendor/bio-i18n/index.js`。这里下发**同一份**
 * 构建产物——浏览器里只有一个 catalog 实例，`registerCatalog` 注册的插件词条
 * 与 `setLocale` 才是同一份状态（各下发一份会让切语言只影响一半界面）。
 */
const BIO_I18N_DIST = resolvePackageDistDir(
  '@building-in-one/bio-i18n',
  import.meta.url,
  resolve(HERE, '../../packages/bio-i18n'),
)
/**
 * 命令运行时包：`bio-ui` 的 CommandService 按裸模块名
 * `@building-in-one/bio-command` import（`rewriteRelativeImportExtensions` 只
 * 重写相对路径，裸名保持原样）。页面 importmap 把它映射到
 * `/vendor/bio-command/index.js`，与 bio-ui 用同一份构建产物——浏览器里只有
 * 一个命令注册表实例。
 */
const BIO_COMMAND_DIST = resolvePackageDistDir(
  '@building-in-one/bio-command',
  import.meta.url,
  resolve(HERE, '../../packages/bio-command'),
)
/**
 * 结构分析包：截面形状注册表（`SectionShapeSpec.params` + `compute()`）的**唯一来源**。
 *
 * 定义对话框要按 schema 生成参数行、并在每次输入后即时算特性，因此浏览器必须
 * 拿到同一份形状公式。这里把它按 `/vendor/bio-struct-analysis/` 静态下发：
 * 该包的 dist 只依赖 `@building-in-one/bio-core`（页面 importmap 已映射），没有
 * Node 专用导入，可以直接在浏览器里跑。**不能让前端自己写一套公式**——
 * 预览数字与派生结果必须出自同一份代码。
 */
const BIO_STRUCT_ANALYSIS_DIST = resolvePackageDistDir(
  '@building-in-one/bio-struct-analysis',
  import.meta.url,
  resolve(HERE, '../../packages/bio-struct-analysis'),
)
/**
 * 三维视口内核（Phase 1）：结构视口按裸模块名
 * `@building-in-one/bio-viewport` import 真实宿主。页面 importmap 把它映射到
 * `/vendor/bio-viewport/index.js`；该包把 `three` 作为 peerDependency，运行时
 * 仍用页面 importmap 的 `three` → `/vendor/three.module.js`，浏览器里只有一份
 * three 实例（否则会出现两个 WebGLRenderer/两套 Object3D 类型）。
 */
const BIO_VIEWPORT_DIST = resolvePackageDistDir(
  '@building-in-one/bio-viewport',
  import.meta.url,
  resolve(HERE, '../../packages/bio-viewport'),
)
/**
 * BIM 视图纯逻辑（ADR-0058 §2）：`bio-plugin-bim` 的客户端模块按裸模块名
 * `@building-in-one/bio-bim-view` import。页面 importmap 把它映射到
 * `/vendor/bio-bim-view/index.js`；该包没有 three/DOM/Node 依赖，构建产物
 * 可以直接在浏览器里跑，树/过滤/着色规则只有这一份实现。
 */
const BIO_BIM_VIEW_DIST = resolvePackageDistDir(
  '@building-in-one/bio-bim-view',
  import.meta.url,
  resolve(HERE, '../../packages/bio-bim-view'),
)
/**
 * 三维几何对象层与中性 B-Rep 契约：结构分析包的轴网曲线会按裸模块名
 * `@building-in-one/bio-geo` import（其内部再 import `@building-in-one/bio-geom`）。
 * 这两个包没有 Node 专用入口依赖，按同一份构建产物下发即可；否则浏览器在
 * 加载 `/vendor/bio-struct-analysis/index.js` 时会在轴网模块上解析失败，
 * 连带截面形状注册表也无法就绪。
 */
const BIO_GEO_DIST = resolvePackageDistDir(
  '@building-in-one/bio-geo',
  import.meta.url,
  resolve(HERE, '../../packages/bio-geo'),
)
const BIO_GEOM_DIST = resolvePackageDistDir(
  '@building-in-one/bio-geom',
  import.meta.url,
  resolve(HERE, '../../packages/bio-geom'),
)
/**
 * 场地上下文纯契约：建筑场地插件与光伏基础包按裸模块名
 * `@building-in-one/bio-site-context` import，浏览器使用同一份校验/序列化实现。
 */
const BIO_SITE_CONTEXT_DIST = resolvePackageDistDir(
  '@building-in-one/bio-site-context',
  import.meta.url,
  resolve(HERE, '../../packages/bio-site-context'),
)
/**
 * 太阳几何与遮挡纯计算：日照插件与后续光伏插件共用，避免两条独立的太阳
 * 位置/阴影实现漂移。
 */
const BIO_SOLAR_DIST = resolvePackageDistDir(
  '@building-in-one/bio-solar',
  import.meta.url,
  resolve(HERE, '../../packages/bio-solar'),
)

/** femrs WASM 产物：构建物，不入库，按多个候选路径探测。 */
const FEMRS_CANDIDATES = [
  resolve(HERE, '../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]

for (const [label, path] of [
  ['three 的浏览器构建', join(THREE_BUILD, 'three.module.js')],
  ['UI 外壳构建产物', join(BIO_UI_DIST, 'index.js')],
  ['命令运行时构建产物', join(BIO_COMMAND_DIST, 'index.js')],
  ['结构分析构建产物', join(BIO_STRUCT_ANALYSIS_DIST, 'index.js')],
  ['国际化构建产物', join(BIO_I18N_DIST, 'index.js')],
  ['视口内核构建产物', join(BIO_VIEWPORT_DIST, 'index.js')],
  ['BIM 视图纯逻辑构建产物', join(BIO_BIM_VIEW_DIST, 'index.js')],
  ['场地上下文构建产物', join(BIO_SITE_CONTEXT_DIST, 'index.js')],
  ['太阳几何构建产物', join(BIO_SOLAR_DIST, 'index.js')],
] as const) {
  if (!existsSync(path)) {
    console.error(`找不到${label}：${path}\n请先在仓库根目录执行 pnpm run build`)
    process.exit(1)
  }
}

let femrsPath =
  process.env['FEMRS_MODULE'] ??
  FEMRS_CANDIDATES.find((p) => existsSync(p)) ??
  resolveOptionalPackageEntry('@building-in-one/fem-wasm', import.meta.url)
if (femrsPath) {
  // 探测到的路径要写回环境变量：femrs 求解器插件按约定「配置留空 → 读 FEMRS_MODULE」，
  // 不写回的话，装配出来的求解器会因缺内核而起不来。
  // （图纸提取插件不再持有求解器，它不需要这个路径；这里只服务于求解器插件。）
  process.env['FEMRS_MODULE'] = femrsPath
}

/**
 * 原生 femrs sidecar 二进制（`femrs --sidecar-v2`）：启动时按
 * `femrsSidecarBin` 配置 / `FEMRS_SIDECAR_BIN` / 默认安装目录 / npm 平台包解析。
 * 找到后即允许原生优先求解（未安装可选 WASM 时亦可独立工作，见 ADR-0080）；
 * 若同时安装了 WASM，则在握手失败或能力不足时回退 WASM 并在 provenance 记录原因。
 */
let femrsSidecarResolution = resolveFemrsSidecarBinary()
let femrsSidecarPath = femrsSidecarResolution.binaryPath
if (femrsSidecarPath !== null) {
  process.env['FEMRS_SIDECAR_BIN'] = femrsSidecarPath
  console.log(
    `[bio-demo] 检测到原生 femrs sidecar（${femrsSidecarResolution.source}）：${femrsSidecarPath}`,
  )
}

/**
 * 几何内核（draft-geom）：**可选**。
 *
 * 没有它，图纸读写、编辑、导出全都正常，只有「交点打断」不可用——
 * 因此探测不到只提示，不退出。这与 femrs 这种必需依赖区别对待。
 */
let geomPath =
  process.env[DRAFT_GEOM_MODULE_ENV] ??
  [
    resolve(HERE, '../../../draft-rs/pkg-geom/draft_geom.js'),
    resolve(HERE, '../../../../draft-rs/pkg-geom/draft_geom.js'),
    resolve(process.cwd(), '../draft-rs/pkg-geom/draft_geom.js'),
  ].find((candidate) => existsSync(candidate)) ??
  resolveOptionalPackageEntry(DRAFT_WASM_GEOM_SPECIFIER, import.meta.url)
if (geomPath) {
  process.env[DRAFT_GEOM_MODULE_ENV] = geomPath
}

/**
 * 图纸目录（P314）：打开 / 保存 / 另存为 / 外部参照的真实文件都放在这里。
 *
 * 只接受**纯文件名**（不含路径分隔符、不以 . 开头、不带 ..）：把任意路径
 * 暴露成 HTTP 文件读写接口不是演示服务该做的事；需要跨目录时先把文件拷进来。
 */
const DRAFT_DIR = join(DATA_DIR, 'drafts')

/** 图纸目录内的绝对路径（调用方已通过 `resolveDraftFileName` 白名单）。 */
function draftFilePath(name: string): string {
  return join(DRAFT_DIR, name)
}

/** 文件缺失时的可操作提示：说清目录与两种格式，而不是只报 404。 */
function draftMissingMessage(kind: 'open' | 'xref', filePath: string): string {
  if (kind === 'xref') {
    return (
      `外部参照不存在：${filePath}。请确认文件未被移动/删除，` +
      `或把参照 DXF/DWG 放进图纸目录（${DRAFT_DIR}）后重新附着。`
    )
  }
  return (
    `图纸不存在：${filePath}。请把 DXF/DWG 放进图纸目录（${DRAFT_DIR}），` +
    '或先用「另存为」保存一张。'
  )
}

/** DWG 解析失败时追加的排查方向（错误原文仍由 sidecar 的一部分）。 */
const DWG_SIDECAR_HINT =
  'DWG 由原生 draft-sidecar 解析。如果本机刚构建/移动过 draft-sidecar，' +
  '请确认 DRAFT_SIDECAR_BIN 指向可执行文件后重试；DXF 不受影响。'

/**
 * 后台全量索引：首屏返回之后，用 `stream` 把整张图**只计数**地跑一遍。
 *
 * 为什么本任务只做到"计数"：真正的按需块索引要 sidecar 支持 `--blocks`
 * （见 draft-rs README 的下一步），本次先把协议/入口/状态留好——
 * UI 首屏不阻塞，后续接块索引时复用同一条后台任务。
 *
 * 注意：全量解析仍需要 sidecar 自己的 ~3.7 GiB 峰值内存，但**不组装
 * DraftDocument**，所以不占 Node 堆；这是 `stream` 与 `openFile` 的区别。
 */
type DraftIndexStatus = 'running' | 'done' | 'failed'

interface DraftIndexJob {
  readonly name: string
  status: DraftIndexStatus
  readonly startedAt: string
  finishedAt: string | null
  done: DraftSidecarDone | null
  peakRssBytes: number | null
  error: string | null
}

const draftIndexJobs = new Map<string, DraftIndexJob>()

function draftIndexSnapshot(job: DraftIndexJob): Record<string, unknown> {
  return {
    name: job.name,
    status: job.status,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    done: job.done,
    peakRssBytes: job.peakRssBytes,
    error: job.error,
  }
}

/** 启动后台全量索引（幂等：同一文件已在跑就不重复起进程）。 */
function startDraftBackgroundIndex(name: string, filePath: string): DraftIndexJob {
  const previous = draftIndexJobs.get(name)
  if (previous?.status === 'running') return previous
  const job: DraftIndexJob = {
    name,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    done: null,
    peakRssBytes: null,
    error: null,
  }
  draftIndexJobs.set(name, job)
  // 让当前 HTTP 响应先写回浏览器，再起解析进程（首屏不被后台任务拖住）。
  setTimeout(() => {
    void host.ctx.cad
      .streamDwgFile(filePath, {})
      .then((result) => {
        job.status = 'done'
        job.done = result.done
        job.peakRssBytes = result.stats?.peakRssBytes ?? null
      })
      .catch((error: unknown) => {
        job.status = 'failed'
        job.error = error instanceof Error ? error.message : String(error)
      })
      .finally(() => {
        job.finishedAt = new Date().toISOString()
      })
  }, 0).unref?.()
  return job
}

/** 可打开的图纸。真实产品里来自用户选文件，这里先固定两张夹具。 */
const DRAFT_FIXTURES = {
  plan: { file: 'plan.dxf', title: '结构平面图' },
  minimal: { file: 'minimal.dxf', title: '最小夹具' },
} as const

/**
 * 几何后端选择（K1/K3/P316，ADR-0054）：
 * `BIO_GEOMETRY_RUNTIME=auto|wasm|native|geom`。
 *
 * - `auto`（缺省）：原生探测通过才用 native，否则 wasm（原因写启动日志）；
 *   **auto 不选 geom**（geom 是显式实验后端）；
 * - `wasm`：显式 wasm，不探测原生；
 * - `native`：原生不可用时**不回退**，以 `geometry-native-unavailable` 退出；
 * - `geom`：geom-rs 的 `geom-sidecar --model`；二进制在首次请求时发现/启动，
 *   不可用时该请求回 503，不回退 wasm。
 *
 * 选择放在模块顶层（TLA）而不是放进工厂：服务端只有一份内核实例要交给
 * shape/surface/curve/brep 四个服务，先定后端再构造，避免"先建 wasm 客户端、
 * 再发现配置要 native"的两套状态。
 *
 * ## 内核类型放宽为契约 `SolidKernel`
 *
 * `/api/solid/*` 的实体路径只依赖 `bio-solid` 契约（create/boolean/transform/
 * tessellate/query/import/export/dispose/status），三个后端都实现它。之前这里
 * 写死 `SolidKernelClient`，导致 native / geom 一选中就整进程退出——P316 拆掉
 * 了这个卡点。shape/surface/curve/brep 是**内核的扩展能力**，由
 * `wasmExtensions` / `geomExtensions` 判型：两种后端都没有实现的接口才把服务
 * 装配成"明确 503"的替身（见 `src/solid-sub-kernel.ts`），路由语义不变，也不会
 * 假装这些功能可用。
 */
const geometrySelection = await selectGeometryKernel().catch((error: unknown) => {
  const failure = asSolidError(error)
  console.error(`[bio-demo] 几何后端不可用（${failure.code}）：${failure.message}`)
  process.exit(1)
})
/**
 * 三维实体内核（ADR-0054，P8.0 + P316）。
 *
 * 懒启动：构造时不 spawn worker / sidecar，第一次 `/api/solid/*` 请求才启动。
 * 能力缺失（缺包 / wasm 加载失败 / sidecar 不可用 / `BIO_SOLID_DISABLE=1`）→
 * 503，不拖垮配置与其余 demo 功能。
 */
const solidKernel: SolidKernel = await geometrySelection.factory.create()
console.log(
  `[bio-demo] 几何后端：${geometrySelection.backend}（${geometrySelection.reason}）`,
)
/**
 * 内核扩展面（shape/surface/curve/brep）。
 *
 * - **wasm**：`SolidKernelClient` 实现四个接口（shape/surface/curve/brep）；
 * - **geom**：`GeomRustKernel` 实现四个接口（shape/surface/curve/brep），与 body
 *   共用同一个 `geom-sidecar --model` 会话 / 串行队列，id 命名空间由 sidecar
 *   隔离；
 * - **native / 其它**：四个接口都走"明确 503"的替身。
 *
 * 用 `instanceof` 而不是 `backend === 'wasm'`：后端名与具体实现类不必一一对应
 * （测试也会注入别的实现）。
 *
 * 注意：geom 的 `capabilities.curve/surface` 本轮仍为 false（用户决定不翻能力
 * 位），但方法已绑定，`/api/geo/curve|surface|shape` 与 `/api/solid/brep/*`
 * 路由不再被替身拦成 503。`/api/solid/capability` 预检仍按能力表回 503——两者
 * 口径不同，不要混用。
 */
const wasmExtensions: SolidKernelClient | null =
  solidKernel instanceof SolidKernelClient ? solidKernel : null
const geomExtensions: GeomRustKernel | null =
  solidKernel instanceof GeomRustKernel ? solidKernel : null
const backend = solidKernel.capabilities.backend
/**
 * shape / surface / curve / brep 共用的扩展实现：wasm 或 geom；两者都不是时由
 * 各服务装配 `unavailableSubKernel` 替身（native / 未知后端）。
 */
const geometryExtensions = wasmExtensions ?? geomExtensions
/**
 * 几何 shape 服务（P170/M1b）：shape 与实体 body 共用同一个 worker / 串行队列，
 * 所以这里把同一个 `solidKernel` 实例交给它。请求校验与错误映射在
 * `src/geo-shape-api.ts`（纯函数，可单测），本文件只做 HTTP 适配。
 */
const geoShapeService = createGeoShapeService(
  geometryExtensions ?? unavailableSubKernel<GeoShapeKernel>(backend, 'shape'),
)
/**
 * 几何曲面服务（M3）：surface 与实体 body / shape 共用同一个 worker 的串行通道
 * （三者 id 命名空间独立），所以同样把 `solidKernel` 实例交给它。请求校验、
 * 错误映射与路由判定在 `src/geo-surface-api.ts`（纯函数，可单测），
 * 本文件只做读 body / 写帧。
 */
const geoSurfaceService = createGeoSurfaceService(
  geometryExtensions ?? unavailableSubKernel<GeoSurfaceKernel>(backend, 'surface'),
)
/**
 * 原生曲面控制网服务（S5/P258）：
 *
 * - 当 `solidKernel` 已是 `NativeOcctKernel`（`BIO_GEOMETRY_RUNTIME=native` 或 `auto` 选中
 *   native）时直接复用同一内核实例，避免重复 spawn 第二个 `bio-occt-sidecar` 常驻进程；
 * - 文档后端是 wasm / geom 时仍按懒加载起独立的 sidecar（仅在 `BIO_OCCT_NATIVE_BIN` 存在
 *   且收到原生操作请求时开启）。
 */
const nativeSurfaceService = createNativeSurfaceService({
  env: process.env,
  ...(solidKernel instanceof NativeOcctKernel ? { sharedKernel: solidKernel } : {}),
})
/**
 * 曲线自交检测（P5）：**可选接口**，只有 geom 后端绑定
 * （`capabilities.curveSelfIntersect` 为 true）。wasm/native 没有该方法，
 * 服务在进内核前按能力位回 503，不给每个后端写一个“抛不支持”的桩。
 *
 * `typeof` 判型而不是 `instanceof GeomRustKernel`：结构上实现接口的后端
 * （测试替身、未来的别的内核）也能被装配，服务层不复制后端名单。
 */
const curveSelfIntersectKernel: GeoCurveSelfIntersectKernel | undefined =
  geometryExtensions !== null &&
  typeof (geometryExtensions as Partial<GeoCurveSelfIntersectKernel>)
    .selfIntersectGeoCurve === 'function'
    ? (geometryExtensions as GeoCurveSelfIntersectKernel)
    : undefined
/**
 * 曲线内核服务（P174/M2b）：trimmed/offset 的求交要真正调 OCCT，而文档层只
 * 保存“源 + 参数”。与 shape/surface 共用同一个 worker；请求校验、错误映射与
 * 路由判定在 `src/geo-api.ts`（纯函数，可单测），本文件只做读 body / 写帧。
 *
 * 自交检测（P5）走同一个服务但受独立能力位 `curveSelfIntersect` 门禁：
 * 能力表来自 `solidKernel.capabilities`，保证 HTTP 503 与 `/api/solid/status`
 * 是同一份声明。
 */
const geoCurveService = createGeoCurveService(
  geometryExtensions ?? unavailableSubKernel<GeoCurveKernel>(backend, 'curve'),
  {
    capabilities: solidKernel.capabilities,
    ...(curveSelfIntersectKernel === undefined
      ? {}
      : { selfIntersect: curveSelfIntersectKernel }),
  },
)
/**
 * B-rep 编辑服务（M4）：圆角/倒角/抽壳/偏移/加厚/截面与 body/shape/surface/curve
 * 共用同一个 worker 的串行通道（`brep-N` 是独立命名空间）。请求校验（复用
 * `parseGeoBrepOp`）、错误映射与路由判定在 `src/geo-brep-api.ts`（纯函数，可单测）。
 *
 * geom 后端已绑定 BREP 编辑（协议 §11）：与 shape/surface/curve 一样直接复用
 * `GeomRustKernel` 的同一个 sidecar 会话；`section` 语义不兼容时由适配层回
 * 503（`solid-kernel-unavailable`），不把 body 的布尔能力误当成 brep 编辑能力。
 *
 * `backendCodec` 必须与后端一致：geom 写 `geom-brep@1`，wasm/native 写
 * `occt-brep@1`。HTTP 层在进内核之前先判 codec，传错会把刚从 `/snapshot`
 * 捕获的快照拒成"跨后端"422。
 */
const geoBrepService = createGeoBrepService(
  geometryExtensions ?? unavailableSubKernel<GeoBrepKernel>(backend, 'brep'),
  { backendCodec: backend === 'geom' ? ['geom-brep@2', 'geom-brep@1'] : 'occt-brep@1' },
)
/**
 * 网格内核单例（M5a）：**第一次 `/api/mesh/*` 请求**才装载 manifold-3d wasm。
 *
 * 与实体内核分开：网格布尔/减面用 manifold-3d + meshoptimizer，不碰 OCCT；
 * 两者各自 lazy，缺一个不影响另一个。装载失败回 503 `mesh-unavailable`，
 * 不缓存失败（修好部署后下一次请求可重试）。
 */
// 四边形重网格（P288）：wasm 产物不入库；找不到时只禁用 `mesh.quadremesh`，
// 其它网格命令不受影响（/api/mesh/quadremesh 回 503 并给出构建方法）。
const quadRemeshBackend = createQuadRemeshBackendProvider()
const meshService = createMeshService(
  createLazyMeshKernel(createManifoldMeshKernel),
  quadRemeshBackend,
)
/**
 * SDF 内核单例（P245）：**第一次 `/api/sdf/mesh` 请求**才启动 Node worker 并
 * 装载 libfive wasm。与实体（OCCT）/网格（manifold）并列，各自 lazy，互不拖累。
 *
 * 为什么走服务端而不是浏览器 wasm：与 ADR-0054 同一口径（工作线程 + wasm 在
 * 内核侧，浏览器只收网格），也避免让 `bio-sdf` 的 Node loader/worker 在浏览器
 * 里另做一套适配。SDF 树仍只存在客户端会话，服务端不落任何状态。
 */
const sdfService = createSdfService(createLazySdfKernel(async () => createSdfKernel()))
/** 验收/运维用重启端点，只在显式打开时存在（生产不暴露）。 */
const SOLID_DEV_ENDPOINTS = process.env['BIO_SOLID_DEV_ENDPOINTS'] === '1'
/**
 * 请求体上限：base64 膨胀 4/3，外加 JSON 字段与 padding 余量。
 * 真正的原始字节上限在解码前按 `SOLID_MAX_IMPORT_BYTES` 再判一次。
 */
const SOLID_MAX_BODY_BYTES = Math.ceil(SOLID_MAX_IMPORT_BYTES / 3) * 4 + 1024 * 1024


// 包根 `package.json` 的 version（`HERE` 已按入口位置向上定位，源码直跑与
// `dist/server.js` 发布入口读的是同一份）。读不到时显式抛错，不再静默回退到
// 写死的旧版本号——health / 更新检查必须看到真实版本。
const BIO_SERVER_VERSION = readPackageVersion(HERE)

let headlessPolicy: HeadlessPolicy
try {
  headlessPolicy = resolveHeadlessPolicy(process.env)
} catch (error) {
  console.error(`[bio-headless] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

const builtInProfileCandidates = headlessPolicy.enabled
  ? PROFILES.map(stripHeadlessExcludedPlugins)
  : PROFILES
const runnableBuiltInProfiles = filterRunnableBuiltInProfiles(builtInProfileCandidates, [HERE])
const BUILTIN_PROFILE_IDS = new Set(runnableBuiltInProfiles.map((candidate) => candidate.id))
/**
 * 内置 base 配置的合成清单（ADR-0085）：用真实配置的 layers 配官方
 * bundle 元数据，供外部扩展包按 `extends` 叠加。必须用 runnable 的配置，
 * 这样本地 adapter 入口（femrs / norm-cn-combinations）与纯净启动一模一样。
 */
const builtInBaseBundles: readonly BioBundleManifest[] = builtInBaseBundlesOf(
  runnableBuiltInProfiles,
  BIO_SERVER_VERSION,
)
let installedBundleState = loadInstalledBundles({
  extraPluginRoots: [HERE],
  builtInProfileIds: BUILTIN_PROFILE_IDS,
  builtInBases: builtInBaseBundles,
  bioVersion: BIO_SERVER_VERSION,
  warn: (message) => console.warn(`[bio-demo] ${message}`),
})
/**
 * 已安装的安装包可能携带自己的 WASM 内核（例如 bio-bundle-struct 携带 fem-wasm）。
 * 安装包位于 `~/.bio/bundles`，不在服务端自身的 Node 解析链里，因此启动与
 * 安装包刷新时都要从安装包目录补查一次内核路径。
 */
function adoptInstalledBundleFemrsPath(): void {
  const roots = [
    ...installedBundleState.bundles.map((bundle) => bundle.rootDir),
    installedBundleState.bundlesDir,
  ]
  if (femrsSidecarPath !== null && !existsSync(femrsSidecarPath)) {
    femrsSidecarPath = null
    femrsSidecarResolution = { source: 'missing', binaryPath: null }
    delete process.env['FEMRS_SIDECAR_BIN']
  }
  if (femrsSidecarPath === null && roots.length > 0) {
    const resolved = resolveFemrsSidecarBinary({ searchDirs: roots })
    if (resolved.binaryPath !== null) {
      femrsSidecarResolution = resolved
      femrsSidecarPath = resolved.binaryPath
      process.env['FEMRS_SIDECAR_BIN'] = resolved.binaryPath
      console.log(
        `[bio-demo] 从已安装的安装包发现原生 femrs sidecar（${resolved.source}）：${resolved.binaryPath}`,
      )
    }
  }
  if (femrsPath) return
  for (const root of roots) {
    const found = resolveOptionalPackageEntryFromDir('@building-in-one/fem-wasm', root)
    if (!found) continue
    femrsPath = found
    process.env['FEMRS_MODULE'] = found
    console.log(`[bio-demo] 从已安装的安装包发现 femrs 内核：${found}`)
    return
  }
}
adoptInstalledBundleFemrsPath()
/**
 * 已安装的安装包也可能携带 `@building-in-one/draft-wasm`（cad / struct Bundle）。
 * 只补**未显式配置**的内核变量；优先级与 femrs 一致：
 * 显式环境变量 → 服务端自身解析链 / 仓库候选 → 已安装的安装包目录。
 */
function adoptInstalledBundleDraftKernelPaths(): void {
  const roots = [
    ...installedBundleState.bundles.map((bundle) => bundle.rootDir),
    installedBundleState.bundlesDir,
  ]
  const adopted = adoptInstalledBundleDraftKernels({ roots, env: process.env })
  if (adopted.io !== undefined) {
    console.log(`[bio-demo] 从已安装的安装包发现 draft-wasm/io 内核：${adopted.io}`)
  }
  if (adopted.geom !== undefined) {
    geomPath = adopted.geom
    console.log(`[bio-demo] 从已安装的安装包发现 draft-wasm/geom 内核：${adopted.geom}`)
  }
}
if (!femrsPath && femrsSidecarPath === null) {
  // 允许无 femrs 内核启动（Option A：三维建模 / 建筑方案 / 图纸 / 结构建模与钢结构面板照常可用；
  // 真正触发结构求解时再通过 FEMRS_SIDECAR_BIN / FEMRS_MODULE 给出明确缺失提示）。
  console.warn(
    '[bio-server] 未检测到 femrs 原生 sidecar 或可选 WASM 产物：三维建模与建筑方案可正常使用；' +
      '如需结构有限元求解，请安装原生侧车包 @building-in-one/fem-native-*（或设置 FEMRS_SIDECAR_BIN），' +
      '或按需安装可选 WASM 回退包 @building-in-one/fem-wasm（FEMRS_MODULE）。',
  )
}
function refreshInstalledBundleState(): void {
  installedBundleState = loadInstalledBundles({
    bundlesDir: installedBundleState.bundlesDir,
    extraPluginRoots: [HERE],
    builtInProfileIds: BUILTIN_PROFILE_IDS,
    builtInBases: builtInBaseBundles,
    bioVersion: BIO_SERVER_VERSION,
    warn: (message) => console.warn(`[bio-demo] ${message}`),
  })
  adoptInstalledBundleFemrsPath()
  adoptInstalledBundleDraftKernelPaths()
}
const allProfiles = (): readonly BioProfile[] =>
  mergeProfilesWithInstalledBundles(runnableBuiltInProfiles, installedBundleState.profiles)
if (installedBundleState.bundles.length > 0 || installedBundleState.errors.length > 0) {
  console.log(
    `[bio-demo] 外部安装包扫描（${installedBundleState.bundlesDir}）：发现 ${installedBundleState.bundles.length} 个` +
      `（已合成配置 ${installedBundleState.profiles.length} 个，跳过异常 ${installedBundleState.errors.length} 个）`,
  )
}

// ── 从配置装配 ───────────────────────────────────────────
//
// 这是 ADR-0012 / ADR-0071 落地的地方：**应用从配置装配，而不是硬编码插件**。
// 换配置就是换一套能力；运行期还可以经 `POST /api/profile/switch`
// 受控切换（方案 A：服务端 dispose/apply + 客户端整页重载，见
// `src/profile-switch.ts` 文件头）。
//
// 启动优先级：**BIO_PROFILE > 持久化选择 > struct**。
// 显式环境变量是部署方意图，不被上一次的界面选择悄悄绕过；反过来会让
// "设了 env 却还是旧配置" 更难排查。
const activeProfileStore = createActiveProfileStore(DATA_DIR, {
  warn: (message) => console.warn(`[bio-demo] ${message}`),
})
let startup: ReturnType<typeof resolveStartupProfile>
try {
  startup = resolveStartupProfile({
    envProfile: process.env['BIO_PROFILE'],
    store: activeProfileStore,
    profiles: allProfiles(),
    warn: (message) => console.warn(`[bio-demo] ${message}`),
  })
} catch (error) {
  // 原来这里会抛到顶层（堆栈 + 非 0）；语义不变（启动失败），但补上 DRAFT
  // 预检说明：配置都确定不了，就无法判断目标是否需要 CAD。
  console.error(
    `[bio-demo] 无法确定启动配置：${error instanceof Error ? error.message : String(error)}`,
  )
  console.error(
    '[bio-demo] 提示：配置未确定时不做 DRAFT 预检；' +
      `若目标配置含 CAD（如 cad-only），启动后仍需 ${DRAFT_MODULE_ENV} 指向 draft_io.js。`,
  )
  process.exit(1)
}
const profile = startup.profile

// ── 插件开关（设置页「插件管理」）─────────────────────────────
//
// 开关是**实例数据**：`DATA_DIR/plugin-overrides.json` 按配置 id 记禁用
// 集合。启动时读一次、规范化一次；之后每次成功切换/重建后写回。
//
// 为什么启动就要过滤：`preflightDraftModule` 按"实际要装的插件"判断是否需要
// CAD。用户可以在 cad-only 里关掉 CAD——此时再拿基础配置做预检会要求
// 一个根本不会被装配的内核，服务就白起不来。
const pluginOverrideWarnings: string[] = []
const warnPluginOverride = (message: string): void => {
  if (!pluginOverrideWarnings.includes(message)) {
    pluginOverrideWarnings.push(message)
  }
  console.warn(`[bio-demo] ${message}`)
}

// ── 外部用户插件目录扫描（Phase 2 / Phase 3）──────────────────
let userPluginState = loadExternalUserPlugins({ warn: warnPluginOverride })
function refreshUserPluginState(): void {
  userPluginState = loadExternalUserPlugins({
    pluginsDir: userPluginState.pluginsDir,
    warn: warnPluginOverride,
  })
}
const withUserPlugins = (base: BioProfile): BioProfile =>
  composeProfileWithUserPlugins(base, userPluginState.plugins, warnPluginOverride)
if (userPluginState.plugins.length > 0 || userPluginState.errors.length > 0) {
  console.log(
    `[bio-demo] 外部插件扫描（${userPluginState.pluginsDir}）：发现 ${userPluginState.plugins.length} 个` +
      `（跳过异常 ${userPluginState.errors.length} 个）`,
  )
}

/** 当前生效的插件开关（内存镜像；成功写入磁盘后才替换）。 */
let pluginOverrides: PluginOverrides = EMPTY_PLUGIN_OVERRIDES
{
  const loaded = readPluginOverrides(DATA_DIR, { warn: warnPluginOverride })
  const normalized = normalizeOverrides(loaded, allProfiles().map(withUserPlugins))
  for (const message of normalized.warnings) warnPluginOverride(message)
  pluginOverrides = normalized.overrides
  const disabled = disabledIdsForProfile(pluginOverrides, profile.id)
  if (disabled.length > 0 || pluginOverrideWarnings.length > 0) {
    console.log(
      `[bio-demo] 插件开关：profile ${profile.id} 禁用 ${disabled.length} 个` +
        `（${disabled.join(', ') || '无'}）；文件 ${join(DATA_DIR, PLUGIN_OVERRIDES_FILE)}`,
    )
  }
}
/**
 * 启动实际装配的配置：基础配置合入外部用户插件并过滤掉用户关掉的插件。
 *
 * 后续所有"从命名组合取 profile"的地方（切专业 / 开关）都必须从 `PROFILES`
 * 里的**基础**对象重新组合并过滤，不能在已过滤的配置上再删/加——被删掉的
 * manifest 拿不回来。
 */
function prepareRuntimeProfile(base: BioProfile): BioProfile {
  const filtered = applyOverrides(
    withUserPlugins(base),
    disabledIdsForProfile(pluginOverrides, base.id),
  ).profile
  return headlessPolicy.enabled ? stripHeadlessExcludedPlugins(filtered) : filtered
}

const startupProfile = prepareRuntimeProfile(profile)

// ── 启动预检：当前配置需要 CAD 吗？ ─────────────────────
//
// 必须在 createHost/apply 之前：否则 struct 启动看似正常，切 cad-only 才在
// dispose 之后暴露「插件构造失败（fiber 未进入 ACTIVE）」。失败只打印**一次**
// 完整诊断（缺什么、为什么这个配置需要、怎么补）并以非 0 退出。
// 若未显式配置 DRAFT_MODULE / BIO_DRAFT_MODULE，回退探测随包分发的 @building-in-one/draft-wasm/io。
if (!process.env[DRAFT_MODULE_ENV]?.trim() && !process.env['BIO_DRAFT_MODULE']?.trim()) {
  const npmDraftIo = resolveOptionalPackageEntry(DRAFT_WASM_IO_SPECIFIER, import.meta.url)
  // 开发/源码运行：服务器自身没有安装 @building-in-one/draft-wasm 时，
  // draft-rs 的构建产物就在仓库的同级目录。夹具/测试不经过这条启动路径；
  // 运行期导入 DXF 仍只在显式环境变量与这个启动回退之间取一个真实文件。
  const repoDraftIo =
    npmDraftIo === undefined
      ? [
          resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
          resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
          resolve(process.cwd(), 'draft-rs/pkg/draft_io.js'),
          resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
        ].find((candidate) => existsSync(candidate))
      : undefined
  const draftIo = npmDraftIo ?? repoDraftIo
  if (draftIo !== undefined) {
    process.env[DRAFT_MODULE_ENV] = draftIo
    if (npmDraftIo === undefined) {
      console.log(`[bio-demo] 从仓库发现 draft_io：${draftIo}`)
    }
  }
}
// 安装包目录是最后一级回退：只在上面所有显式/本机解析都没命中时才补。
adoptInstalledBundleDraftKernelPaths()
if (!geomPath) {
  console.warn(
    '未找到 draft-geom 的 WASM 产物——「交点打断」将不可用（其余功能不受影响）',
  )
}

const startupDraft = preflightDraftModule({ profile: startupProfile, phase: 'startup' })
if (!startupDraft.ok) {
  console.error(`[bio-demo] 启动预检失败：${startupDraft.message}`)
  process.exit(1)
}
// 别名命中时写回主变量：CAD 插件只认 DRAFT_MODULE 或 manifest 配置。
// 显式设置的主变量不会被覆盖（见 adoptDraftModulePath）。
adoptDraftModulePath(startupDraft)
if (startupDraft.required) {
  console.log(
    `[bio-demo] DRAFT 预检通过：profile ${startupProfile.id} 需要 CAD，` +
      `内核 ${startupDraft.path}（来源 ${startupDraft.source}）`,
  )
}

// 平台内置 struct/arch IFC profile：始终注册；外部 IDS 校验器由部署方通过
// BIO_IDS_VALIDATOR_* / BIO_IDS_BASE_DIR 显式启用，未配置时保持 fail-closed。
const ifcProfileSetup = createPlatformIfcProfileSetup(process.env)
if (ifcProfileSetup.configError !== undefined) {
  console.warn(
    `[bio-demo] 外部 IDS 校验器配置无效：${ifcProfileSetup.configError}` +
      '；struct/arch 配置已注册，但 IDS 校验将保持 fail-closed。',
  )
} else if (ifcProfileSetup.validatorEnabled) {
  console.log('[bio-demo] 外部 IDS 校验器已启用（BIO_IDS_VALIDATOR_COMMAND）')
}
const host = createHost({ ifcProfiles: ifcProfileSetup.registrations })
await host.start()

// baseUrl 必须在挂 Loader 之前设好（ADR-0014：顺序反了条目会静默不挂载）
installLoader(host, { root: HERE })
await new Promise((resolve) => setTimeout(resolve, 50))
const runtime = createProfileRuntime(host, { root: HERE })
const bootReport = await runtime.apply(startupProfile)

// DWG 原生 sidecar 的启动可见性：桌面端打包/开发态差异必须一眼能看出来。
// 缺失不影响 DXF；只有打开 DWG 时返回可操作 503（见 /api/draft/open）。
{
  const cad = (host.ctx as { cad?: import('@building-in-one/bio-plugin-cad').CadService }).cad
  if (cad !== undefined) {
    if (cad.dwgSidecarAvailable === true) {
      console.log(`[bio-demo] DWG 原生 sidecar：${cad.dwgSidecarPath ?? '(未知路径)'}`)
    } else {
      console.warn(
        '[bio-demo] 未检测到 DWG 原生 sidecar：DXF 不受影响；打开 DWG 会返回可读错误。' +
          '桌面端应随包携带，开发环境设置 DRAFT_SIDECAR_BIN 或构建 draft-rs。',
      )
    }
  }
}

const settings = createSettingsFromRuntime(runtime, createFileStore(DATA_DIR))
// 设置页保存过的配置不只在当前进程内生效：重启后先应用磁盘上的用户层，
// 否则 API Key / provider / contextWindow 等会回到配置基线，直到用户
// 再保存一次。单个命名空间校验失败不阻断其余设置应用（错误汇总为一条日志）。
try {
  await settings.applyAll()
} catch (error) {
  console.warn(`[bio-demo] 应用已保存设置失败：${error instanceof Error ? error.message : String(error)}`)
}

/**
 * AI 会话与事件日志（ADR-0039）按工作区隔离：
 *
 * - 磁盘项目：`<项目>/.bio/ai-sessions`、`<项目>/.bio/ai-images`、
 *   `<项目>/.bio/ai-current/<profileId>.json`；
 * - 夹具工作区：`DATA_DIR/ai-scopes/fixture-…`；
 * - 没有工作区：`DATA_DIR/ai-scopes/unfiled`。
 *
 * 会话存储按项目懒加载，只有真正用到 AI 时才建立 `.bio`。旧版集中存储
 * （`DATA_DIR/ai-sessions` 与 `DATA_DIR/ai-images`）按用户要求不迁移，启动时
 * 直接移除。新中央兜底在 `DATA_DIR/ai-scopes/` 下，不会被误删。
 */
const aiSessionScopes = new AiScopedSessionManager({
  dataDir: DATA_DIR,
  projectAccess: workspaceProjects,
  fixtureIds: new Set(listWorkspaces().map((workspace) => workspace.id)),
  warn: (message) => console.warn(`[bio-demo] ${message}`),
})
await aiSessionScopes.removeLegacyStorage()

/**
 * 当前服务商的共享模型目录缓存：设置页、“选择模型”菜单和写入校验读同一份
 * `/models` 结果；设置更新 / profile 切换时失效。
 */
const aiCatalog = createAiCatalogCache()

/**
 * AI 项目权限（ADR-0084）：项目 id + canonical 项目目录绑定，只存宿主 DATA_DIR。
 * 夹具与未归档会话由作用域解析器返回 kind，不写入权限记录。
 */
const aiPermissions = new AiPermissionStore({
  filePath: join(DATA_DIR, AI_PERMISSIONS_FILE_NAME),
  resolveProject: (projectId) => aiSessionScopes.resolve(projectId),
  warn: (message) => console.warn(`[bio-demo] ${message}`),
})

// ── 可变激活态 ────────────────────────────────────────────────
//
// 路由不再闭包引用启动时的配置：`switchController.onChange` 会把最新
// 装配环境**同步**镜像到下面三个变量。切换期间（active=null）它们是清空态，
// 且 HTTP 层在进入具体路由之前就会用 503 兜底，因此不会有人拿旧能力去访问
// 已 dispose 的服务。
let profileId = profile.id
let capabilities: ProfileCapabilities = NO_CAPABILITIES
/** 插件 id → 客户端模块目录；静态服务 `/plugins/<id>/…` 按它取文件。 */
let clientDirs: ReadonlyMap<string, string> = new Map()

/**
 * 结构工作台的事件桥。
 *
 * `ctx.structAnalysis` 的两条事件是**服务端 Cordis 事件**，浏览器收不到。
 * 这里接一个扇出 Hub，HTTP 层再把它写成 SSE。事件载荷只带元数据
 * （见 `src/struct-events.ts`），完整数据仍由 `/api/struct/state` 提供。
 *
 * 切换时先 `detach()` 再按新配置决定是否重挂：旧插件的订阅不能留到新
 * 装配里（否则同一事件会被推两遍，旧连接也会收到新服务的事件）。
 */
const structEvents = new StructEventHub()
let detachStructEvents: (() => void) | undefined

/**
 * "工作台里现在是哪份文档、属于哪个工作区、从哪来"的会话登记。
 *
 * 每个进程一个，但切换配置时**换成全新实例**：旧文档、撤销栈、夹具 guid
 * 表都属于旧配置，不能带进新环境。引用它的路由都读这个 `let` 绑定，
 * 因此换实例即等效于整体清空。
 */
let documentSession = new DocumentSession()
const headlessJobManager = new HeadlessJobManager()
const headlessSessionManager = new HeadlessSessionManager(documentSession)

function captureActiveSessionSnapshot(): HeadlessSessionStateSnapshot {
  const service = currentStructAnalysis()
  let structDocument: ProjectDocumentV8 | undefined
  let structAnalysisRun: AnalysisRun | undefined
  let structOpenMode: 'strict' | 'editable' | undefined
  if (service !== undefined) {
    try {
      structDocument = service.document()
      structAnalysisRun = service.result()
      structOpenMode = service.analysisBlocked() ? 'editable' : 'strict'
    } catch {
      // 当前会话尚未打开结构文档
    }
  }
  return {
    documentSession,
    ...(structDocument !== undefined ? { structDocument } : {}),
    ...(structAnalysisRun !== undefined ? { structAnalysisRun } : {}),
    ...(structOpenMode !== undefined ? { structOpenMode } : {}),
    ...(lastSolvedProvenance !== undefined ? { lastSolvedProvenance } : {}),
  }
}

const sessionSwapHooks: SessionSwapHooks = {
  isBusy: () =>
    solveBackend.isRunning() ||
    currentStructAnalysis()?.solving === true ||
    headlessJobManager.hasActiveJob(),
  captureCurrent: captureActiveSessionSnapshot,
  restoreTarget: (snapshot) => {
    documentSession = snapshot.documentSession
    lastSolvedProvenance = snapshot.lastSolvedProvenance
    const service = currentStructAnalysis()
    if (service === undefined) return
    if (snapshot.structDocument !== undefined) {
      try {
        service.open(
          snapshot.structDocument,
          snapshot.structOpenMode === 'editable' ? { mode: 'editable' } : undefined,
        )
        if (snapshot.structAnalysisRun !== undefined && !service.analysisBlocked()) {
          try {
            service.adoptRun(snapshot.structAnalysisRun)
          } catch {
            // 旧缓存与当前文档不匹配时安全跳过
          }
        }
      } catch {
        service.closeDocument?.()
      }
    } else {
      service.closeDocument?.()
    }
  },
}

// ── 求解后端选择（P164 阶段 A）────────────────────────────────
//
// 环境变量显式选择：`SOLVE_RUNTIME=worker`（默认）或 `sidecar`（本地 Node 子进程）。
// 非法值在启动时直接失败，而不是悄悄退回 worker。
//
// `server.ts` 只依赖 `SolveBackend` 接口：`/api/solve*`、取消端点、并发 409 与
// 无泄漏断言都不知道底下是线程还是子进程。如果 sidecar 启动失败，请求返回
// 可操作的 503，**不会**自动改跑 worker——部署方显式选了 sidecar，就应当看到
// 真实的失败原因。
let solveRuntime: SolveRuntime
try {
  solveRuntime = resolveSolveRuntime()
} catch (error) {
  console.error(`[bio-demo] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

/**
 * 求解后端（每请求一个 worker 线程 / sidecar 子进程，主线程只转发）。
 *
 * - **并发判据**：`isRunning()` 即"有在途求解"——求解搬出主线程后
 *   `structAnalysis.solving` 恒为 false，旧判据会让 409 永远触发不了；
 * - **取消**：`POST /api/solve/cancel { solveId }` 按 id 找到后端并终止；
 * - **无泄漏**：请求结束（结果 / 错误 / 取消 / 超时 / 断开）都会从表里删掉，
 *   `activeCount` 归零是可断言的证据（测试直接读它）。
 */
const solveBackend: SolveBackend =
  solveRuntime === 'sidecar' ? new SolveSidecarBackend() : new SolveWorkerRegistry()
console.log(`[bio-demo] 求解运行时：${solveRuntimeLabel(solveRuntime)}`)

/**
 * 当前配置装配的特化 id（求解后端启动时逐项核对）。
 *
 * 求解在后端里也走 `check()`，而特化注册表决定分组种类与"项目声明的特化
 * 是否已装配"。主线程装了、后端没装 → 诊断不同、日志不同，就不是等价。
 * 拿不到注册表（没有工作台）时给空数组：求解路由在此之前已经 503 了。
 */
function activeSpecializationIds(): readonly string[] {
  try {
    const registry = host.ctx.structSpecializations
    return typeof registry?.list === 'function'
      ? registry.list().map((spec) => spec.id)
      : []
  } catch {
    return []
  }
}

/**
 * 当前配置特化的**纯数据描述符**（ADR-0085）。与 id 列表一起交给
 * worker / sidecar，让后端不必 import 特化插件也能重建校验元数据。
 */
function activeSpecializationDescriptors(): readonly SerializedStructSpecialization[] {
  try {
    const registry = host.ctx.structSpecializations
    return typeof registry?.list === 'function'
      ? registry.list().map(serializeStructSpecialization)
      : []
  } catch {
    return []
  }
}

/**
 * 进行中的 `/api/*` 请求（切换与安装包/插件写操作的 409 保护）。
 *
 * 只统计会结束的请求：SSE（`/api/struct/events`）是长连接，算进去会让切换
 * 永远被拒绝；切换端点本身也不算（否则它自己就 409）。
 *
 * 切换看「所有请求」，安装包/插件写操作只看「写请求」：只读 GET（例如首次
 * `/api/solid/status` 初始化 OCCT wasm 要 ~2 s）不是后台任务，不应让用户
 * 打开设置页后点安装被误报 409。
 */
const requestActivity = createRequestActivityTracker()

/** 工具调用序号：写进执行上下文，审计/日志里能对上"第几次调用"。 */
let toolCallSequence = 0

/**
 * 当前结构编排服务；未装配 / 切换中返回 `undefined`。
 *
 * 编辑类与项目级工具都**调用时现取**（tool 在启动时登记一次，配置切换会
 * 重建 `ctx.structAnalysis`），所以这里只放在一处，避免两份取法漂移。
 */
function currentStructAnalysis(): StructAnalysisService | undefined {
  try {
    return host.ctx.structAnalysis
  } catch {
    // 未装配 / 切换中：返回 undefined，工具给出可操作错误而不是崩溃。
    return undefined
  }
}

function currentPythonSandbox(): PythonSandboxService | undefined {
  try {
    return pluginContext(host.ctx).pythonSandbox
  } catch {
    return undefined
  }
}

function currentSpeech(): SpeechService | undefined {
  try {
    return pluginContext(host.ctx).speech
  } catch {
    return undefined
  }
}

/** 面板要的语音能力快照；不下发任何密钥。 */
function speechStatusOf(): {
  readonly available: boolean
  readonly provider: string | null
  readonly providerLabel: string | null
  readonly model: string | null
  readonly reason?: string
  readonly maxDurationSeconds?: number
  readonly maxBytes?: number
} {
  const speech = currentSpeech()
  if (speech === undefined) {
    return {
      available: false,
      provider: null,
      providerLabel: null,
      model: null,
      reason: `当前配置（${profileId}）没有装配语音识别插件。`,
    }
  }
  return {
    available: speech.configured,
    provider: speech.provider,
    providerLabel: speech.providerLabel,
    model: speech.model,
    ...(speech.unavailableReason === undefined ? {} : { reason: speech.unavailableReason }),
    maxDurationSeconds: speech.maxDurationSeconds,
    maxBytes: speech.maxBytes,
  }
}

/** 图片输入能力快照（不下发密钥；限制与前端校验同源）。 */
function aiImagesStatusOf(): {
  readonly enabled: boolean
  readonly maxBytes: number
  readonly maxCount: number
  readonly maxDimension: number
  readonly accept: readonly string[]
  readonly reason?: string
} {
  const limits = {
    maxBytes: AI_IMAGE_LIMITS.maxBytes,
    maxCount: AI_IMAGE_LIMITS.maxCount,
    maxDimension: AI_IMAGE_LIMITS.maxDimension,
    accept: AI_IMAGE_ACCEPT,
  }
  if (!capabilities.ai) {
    return { enabled: false, ...limits, reason: `当前配置（${profileId}）没有装配 AI 插件。` }
  }
  if (!host.ctx.ai.imageInput) {
    return { enabled: false, ...limits, reason: '「图片输入」已在设置中关闭。' }
  }
  if (!host.ctx.ai.configured) {
    return { enabled: false, ...limits, reason: '配置模型 API Key 后才能上传图片。' }
  }
  return { enabled: true, ...limits }
}

/** 图片路由错误帧：`{ok:false,error:{code,message}}`（与文件 IO 端点同形）。 */
function writeAiImageFailure(
  response: import('node:http').ServerResponse,
  failure: AiImageFailure,
): void {
  json(response, failure.status, {
    ok: false,
    error: { code: failure.code, message: failure.message },
  })
}

/** 项目作用域错误 → 路由可直接使用的 `{status, code, message}`；其它错误返回 null。 */
function aiScopeFailureOf(
  error: unknown,
): { readonly status: number; readonly code: string; readonly message: string } | null {
  if (!(error instanceof AiScopeError)) return null
  return { status: error.status, code: error.code, message: error.message }
}

/** 项目权限错误（含未知项目）→ 路由可直接使用的 4xx/5xx。 */
function aiPermissionFailureOf(
  error: unknown,
): { readonly status: number; readonly code: string; readonly message: string } | null {
  if (error instanceof AiPermissionError) {
    return { status: error.status, code: error.code, message: error.message }
  }
  return aiScopeFailureOf(error)
}

/**
 * 请求里的 `projectId` → 宿主权限状态。
 *
 * 没有 projectId 返回 undefined（外部/headless 语义）；空串表示“没有项目”；
 * 其它非字符串是 400。未知项目由作用域解析器抛错，不能悄悄按默认 L1 处理。
 */
function aiPermissionForRequestProject(projectId: unknown) {
  if (projectId === undefined || projectId === null) return undefined
  if (typeof projectId !== 'string') {
    throw new AiPermissionError(
      'ai-permission-project-invalid',
      'projectId 必须是字符串；没有项目上下文时不要传该字段。',
      400,
    )
  }
  if (projectId.trim() === '') return undefined
  return aiPermissions.get(projectId)
}

function isStructSolving(): boolean {
  try {
    return solveBackend.isRunning() || host.ctx.structAnalysis.solving === true
  } catch {
    // 装配切换中：读不到就按"没在求解"处理，与 respondSolveInProgress 的
    // read 路径保持一致；真正的写入口仍会在服务层再拒绝一次。
    return false
  }
}

const workbenchPythonContextProvider = createWorkbenchPythonContextProvider({
  analysis: currentStructAnalysis,
  session: () => documentSession,
  profileId: () => profileId,
})

const workbenchPythonBatchExecutor = createWorkbenchPythonBatchExecutor({
  analysis: currentStructAnalysis,
  session: () => documentSession,
  isSolving: isStructSolving,
  tools: () => host.bio.tools.list(),
  capabilities: () => capabilities,
})

let pythonInstallInFlight = false
const pythonSandboxCoordinator = createBuiltinPythonSandboxCoordinator({
  mount: async () => {
    const mod = await import('@building-in-one/bio-plugin-python-sandbox')
    return await host.use(mod.default)
  },
  getService: currentPythonSandbox,
  contextProvider: workbenchPythonContextProvider,
  batchExecutor: workbenchPythonBatchExecutor,
})

const coordinatedRuntime: ProfileSwitchRuntime = {
  async apply(targetProfile) {
    // 若目标配置已启用同 id 外部插件，先卸载内置句柄避免工具名冲突。
    await pythonSandboxCoordinator.prepareForTarget(targetProfile)
    return await runtime.apply(targetProfile)
  },
  dispose: () => runtime.dispose(),
}

/**
 * 编辑类 AI 工具（构件 / 荷载 / 撤销 / 重做）**在宿主登记**。
 *
 * 为什么不放进 `bio-plugin-struct-tools`：这组工具要与**应用内**撤销/重做共享
 * 同一份 `DocumentSession` 历史，而历史属于宿主（见 `src/struct-tools-edit.ts`
 * 文件头）。工具只登记一次；配置切换不会重置 `host.bio.tools`，而
 * `/api/tools` 与 `/api/tools/call` 每次都用当前 `capabilities` 过滤，所以
 * cad-only 下它们不可见也不可调。
 *
 * 句柄保留：进程内没有注销场景，但把句柄留着让"以后要热卸载"有一个明确入口，
 * 而不是再猜工具是从哪登记的。
 */
const structEditToolHandles = structEditTools({
  analysis: currentStructAnalysis,
  session: () => documentSession,
}).map((tool) => host.bio.tools.register(tool))

/**
 * 定义层 AI 工具（材料 / 截面 / 荷载样式 / 工况 / 组合）与编辑类工具同源：
 * 都要与宿主 `DocumentSession` 共用撤销栈，因此同样在宿主登记。
 * 依赖（`analysis` / `session`）与编辑类工具完全一致，见
 * `src/struct-tools-definitions.ts` 文件头。
 */
const structDefinitionToolHandles = structDefinitionTools({
  analysis: currentStructAnalysis,
  session: () => documentSession,
}).map((tool) => host.bio.tools.register(tool))

/**
 * 编组 / 施工阶段 AI 工具与编辑类、定义类工具同源：都要与宿主
 * `DocumentSession` 共用撤销栈，因此同样在宿主登记（见
 * `src/struct-tools-groups.ts` 文件头）。依赖完全一致：
 * `analysis` / `session` 都由宿主现取，配置切换后仍指向当前装配。
 */
const structGroupStageToolHandles = structGroupStageTools({
  analysis: currentStructAnalysis,
  session: () => documentSession,
}).map((tool) => host.bio.tools.register(tool))

/**
 * 项目级 AI 工具（保存 / 打开 / 新建工作区 / 导出结果 / 导出模型）也在宿主登记。
 *
 * 它们读写的是**磁盘项目**，依赖宿主的 `DocumentSession` 归属与工作区根
 * （`workspaceProjects` / `workspaceRoots`），见 `src/struct-tools-project.ts` 文件头。
 * 能力过滤口径与编辑类相同：`struct.*` 命名空间，cad-only 下不可见、不可调。
 */
const structProjectToolHandles = structProjectTools({
  analysis: currentStructAnalysis,
  session: () => documentSession,
  projects: () => workspaceProjects,
  roots: () => workspaceRoots,
  registries: () => validationRegistriesFromContext(host.ctx),
}).map((tool) => host.bio.tools.register(tool))

/**
 * 当前项目文件工具（ADR-0084 L2）：`file.list` / `file.read` / `file.write` /
 * `file.delete`。项目身份来自宿主网关校验后写进 `ToolExecution.projectId`，
 * 不由模型参数决定。它们只在 AI 能力下暴露；L2 与逐次确认由网关判定。
 */
const projectFileToolHandles = projectFileTools({
  projects: () => workspaceProjects,
}).map((tool) => host.bio.tools.register(tool))

/**
 * 模型锁 AI 工具（`struct.set_model_lock` / `struct.unlock_model`）在宿主登记。
 *
 * 锁态与结果清空都是宿主能力：`setLock` 注入唯一写锁入口 `setServerModelLock`
 * （顺带推 `struct/lock-changed`），`clearResults` 复用结果持久化门面（内存 + 磁盘
 * 一起删，与 `POST /api/struct/results/clear` 同源）。`isSolving` 与
 * `respondSolveInProgress` 同一判据，避免工具只看到主线程求解、漏掉 worker/sidecar
 * 在途时与解锁竞争。见 `src/struct-tools-session.ts` 文件头。
 */
const structSessionToolHandles = structSessionTools({
  analysis: currentStructAnalysis,
  session: () => documentSession,
  setLock: (locked) => setServerModelLock(locked),
  clearResults: (analysis) => resultPersistence.clearResults(analysis),
  isSolving: isStructSolving,
}).map((tool) => host.bio.tools.register(tool))

/**
 * 使用手册只读工具（P7.6，ADR-0044）：`help.list` / `help.get`。
 *
 * 手册内容从仓库 `docs/ai-tools/*.md` 现读，不打包进客户端；工具名挂 `help.*`
 * 命名空间，由网关按 `structAnalysis` 能力过滤。它们不依赖文档会话，所以**不**
 * 用 `currentStructAnalysis` 之类的懒取：文件路径在启动时确定一次。
 */
for (const tool of helpTools({ docsDir: AI_MANUAL_DIR })) host.bio.tools.register(tool)

/**
 * 把 controller 发布的装配环境镜像到路由读取的变量。
 *
 * 关键点：`environment = null`（切换中 / 彻底失败）必须**立刻**清空能力表，
 * 不能等 dispose 完成——旧服务可能正在被卸载，任何"还看到能力"的窗口都会
 * 让并发请求打到已销毁的服务上。
 */
function applyEnvironment(environment: ProfileEnvironment | null): void {
  aiCatalog.invalidate()
  profileId = environment?.active.profile.id ?? '（无）'
  capabilities = environment?.active.capabilities ?? NO_CAPABILITIES
  clientDirs = environment?.clientDirs ?? new Map()
  detachStructEvents?.()
  detachStructEvents = undefined
  if (environment?.active.capabilities.structAnalysis === true) {
    detachStructEvents = bridgeStructEvents(host.ctx, structEvents)
  }
  const pythonSandbox = currentPythonSandbox()
  if (pythonSandbox !== undefined) {
    pythonSandbox.setContextProvider(
      environment !== null ? workbenchPythonContextProvider : undefined,
    )
    pythonSandbox.setBatchExecutor?.(
      environment !== null ? workbenchPythonBatchExecutor : undefined,
    )
  }
}

/**
 * 配置切换状态机（HTTP 层只做请求体解析与状态码映射）。
 *
 * `resetSession` 里清的是**应用层内存缓存**：文档会话、基准模型/几何缓存。
 * 求解缓存属于工作台插件，`runtime.dispose()` 会连同插件一起销毁。
 */
const switchController = new ProfileSwitchController({
  runtime: coordinatedRuntime,
  store: activeProfileStore,
  getProfiles: allProfiles,
  resolveClientDir: (manifest) => {
    if (headlessPolicy.enabled) return undefined
    try {
      const path = resolvePluginClient(manifest, HERE)
      return path === undefined ? undefined : dirname(path)
    } catch (error) {
      console.error(`[bio-demo] 解析 ${manifest.id} 的客户端模块失败:`, error)
      return undefined
    }
  },
  hasActiveDocument: () => documentSession.active !== undefined,
  isBusy: () => requestActivity.hasActiveRequests(),
  // 重建运行时只看求解与写请求：只读 GET（能力探测/轮询）不应让插件开关与
  // 安装包操作被 409 profile-reconfigure-busy 误伤。切换配置仍看全部请求。
  isReconfigureBusy: () =>
    solveBackend.isRunning() ||
    currentStructAnalysis()?.solving === true ||
    requestActivity.hasActiveMutations(),
  resetSession: () => {
    documentSession = new DocumentSession()
    headlessSessionManager.resetAllForProfileSwitch(documentSession)
    benchModelCache.clear()
    benchGeometryCache.clear()
  },
  onChange: (environment) => applyEnvironment(environment),
  // 目标配置也要套用**它自己的**插件开关：从 cad-only 切回 struct 时，
  // struct 上次关掉的插件不能因为换了一次专业就复活。永远从 `PROFILES` 里的
  // 基础对象过滤，不能在已经过滤过的 active.profile 上再删/加。
  resolveProfile: (base) => prepareRuntimeProfile(base),
  // 切换前预检：目标配置需要 CAD 时先校验 DRAFT_MODULE，失败直接 4xx。
  // 这里**在 dispose 之前**返回，控制器的状态机不会 publish null；成功时把
  // 解析到的路径写回 DRAFT_MODULE（别名场景），再交给 apply。
  preflight: (target) => {
    const result = preflightDraftModule({ profile: target, phase: 'switch' })
    if (result.ok) {
      adoptDraftModulePath(result)
      return undefined
    }
    return { status: result.status, code: result.code, message: result.message }
  },
  warn: (message) => console.log(`[bio-demo] ${message}`),
})

// 首次装配：把启动配置的完整环境发布给路由（与切换成功走同一条路径，
// 避免"启动时一套变量、切换后另一套"的双轨状态）。
switchController.initialize(startupProfile, bootReport)
await pythonSandboxCoordinator.reconcile(switchController.active?.active.profile)

/* ────────────────── 插件管理（P154）辅助函数 ────────────────── */

/**
 * 当前激活环境对应的**基础 profile**（`PROFILES` 里的原始命名组合）。
 *
 * 不能从 `switchController.active.active.profile` 取：那已经是过滤后的版本，
 * 被禁用的 manifest 不在里面——启用时拿不到它，只能从基础清单里改禁用集合。
 */
function activeBaseProfile(): BioProfile | undefined {
  const id = switchController.active?.active.profile.id
  if (id === undefined) return undefined
  const base = allProfiles().find((candidate) => candidate.id === id)
  return base === undefined ? undefined : withUserPlugins(base)
}

/** 清单里的显示名（未知 id 原样返回；只用于错误/确认文案）。 */
function pluginName(base: BioProfile, id: string): string {
  for (const layer of base.layers) {
    for (const manifest of layer.manifests) {
      if (manifest.id === id) return manifest.name ?? id
    }
  }
  return id
}

/**
 * `GET /api/plugins` 与 toggle 成功响应共用的快照。
 *
 * `plugins` 是**基础配置的完整清单**（含禁用项），`disabled` 是当前
 * 实际生效的禁用集合，`warnings` 是读文件/规范化阶段的告警（例如旧文件里
 * 有未知 id）。三者都来自服务端，客户端不自行推导开关状态。
 */
function pluginManagerPayload(base: BioProfile, environment: ProfileEnvironment) {
  const disabled = disabledIdsForProfile(pluginOverrides, base.id)
  const activeUserPluginIds = userPluginIdsInProfile(base)
  const userPluginsById = new Map(userPluginState.plugins.map((p) => [p.manifest.id, p]))
  return {
    ok: true as const,
    profile: {
      id: base.id,
      name: base.name,
      ...(base.description === undefined ? {} : { description: base.description }),
    },
    plugins: pluginList(base, disabled, environment.active.bootReport).map((entry) => {
      const isUser = activeUserPluginIds.has(entry.id)
      const userPlugin = isUser ? userPluginsById.get(entry.id) : undefined
      return {
        ...entry,
        source: isUser ? ('user' as const) : ('built-in' as const),
        ...(userPlugin !== undefined
          ? {
              pluginSource: userPlugin.source,
              ...(userPlugin.packageName !== undefined ? { packageName: userPlugin.packageName } : {}),
              ...(userPlugin.version !== undefined ? { version: userPlugin.version } : {}),
            }
          : {}),
      }
    }),
    userPluginsDir: userPluginState.pluginsDir,
    userPluginErrors: userPluginState.errors,
    disabled,
    warnings: [...pluginOverrideWarnings],
  }
}

/** 进程退出时解除事件订阅、取消在途求解并释放原生子进程（防孤儿进程与 Windows 文件锁）。 */
let shutdownPromise: Promise<void> | null = null
function shutdown(exitProcess = false): Promise<void> {
  if (shutdownPromise !== null) return shutdownPromise
  shutdownPromise = (async () => {
    detachStructEvents?.()
    structEvents.close()
    for (const handle of structEditToolHandles) handle()
    for (const handle of structDefinitionToolHandles) handle()
    for (const handle of structGroupStageToolHandles) handle()
    for (const handle of structProjectToolHandles) handle()
    for (const handle of projectFileToolHandles) handle()
    for (const handle of structSessionToolHandles) handle()
    server.close()
    server.closeAllConnections?.()
    // 在途求解 worker / sidecar 与原生控制网 sidecar 必须在退出前等待释放，避免 Windows 孤儿进程锁住安装目录（ADR-0083 P0-2）。
    const cleanupTasks: Promise<unknown>[] = []
    if (solveBackend.isRunning()) {
      cleanupTasks.push(solveBackend.cancel('服务正在关闭，终止在途求解任务。').catch(() => {}))
    }
    cleanupTasks.push(
      headlessJobManager.cancelAll('服务正在关闭，终止在途异步任务。').catch(() => {}),
      nativeSurfaceService.close().catch(() => {}),
      pythonSandboxCoordinator.dispose().catch(() => {}),
    )
    const sandbox = currentPythonSandbox()
    if (sandbox) cleanupTasks.push(sandbox.dispose().catch(() => {}))
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.allSettled(cleanupTasks),
      new Promise<void>((resolveWait) => {
        timeoutHandle = setTimeout(resolveWait, 3_000)
        timeoutHandle.unref()
      }),
    ])
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle)
    if (exitProcess) process.exit(0)
  })()
  return shutdownPromise
}
process.once('SIGINT', () => {
  void shutdown()
})
process.once('SIGTERM', () => {
  void shutdown()
})
// Windows 上父进程无法发送 POSIX SIGTERM，通过 Electron/Node IPC 消息触发同一套优雅清理。
process.on('message', (message: unknown) => {
  if (
    message !== null &&
    typeof message === 'object' &&
    (message as { type?: unknown }).type === 'bio:shutdown'
  ) {
    void shutdown(true)
  }
})

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
}

/**
 * 读文本请求体（默认 32 MiB 流式上限）。
 *
 * `limit` 给本来就允许大载荷的路由（DXF / S2K）传自己的上限；上限逐块累计，
 * **不依赖 Content-Length**——chunked 请求同样会被截住。
 */
async function readBody(
  request: import('node:http').IncomingMessage,
  limit?: number,
): Promise<string> {
  return (await readBodyBytes(request, limit)).toString('utf8')
}

/** 普通对象守卫（排除 null / 数组）；路由层解析请求体后判 action 用。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 原始字节：列式二进制通道用；默认 32 MiB 流式上限。 */
async function readBodyBytes(
  request: import('node:http').IncomingMessage,
  limit?: number,
): Promise<Buffer> {
  return readRequestBody(request, limit === undefined ? {} : { limit })
}

/**
 * `FileSourceError` → HTTP 帧：统一 `{ ok:false, error:{ code, message, field } }`。
 *
 * 三个「打开 / 导入」端点共用同一份错误体，客户端只按 `error.code` 分支。
 */
function fileSourceFailure(error: FileSourceError): {
  readonly status: number
  readonly body: Record<string, unknown>
} {
  return {
    status: error.status,
    body: {
      ok: false,
      error: { code: error.code, message: error.message, field: 'source' },
    },
  }
}

/**
 * 导出目标（M1）解析失败 → HTTP 帧：与 `fileSourceFailure` 同一形状，
 * `field` 换成 `sink`（客户端据它区分是"读的来源"还是"写的目标"错了）。
 */
function fileSinkFailure(error: FileSourceError): {
  readonly status: number
  readonly body: Record<string, unknown>
} {
  return {
    status: error.status,
    body: {
      ok: false,
      error: { code: error.code, message: error.message, field: 'sink' },
    },
  }
}

/**
 * 请求体里的可选 `sink`：缺省 = 下载；形状不对直接给错误帧。
 *
 * `{ sink }` 是 POST 导出的统一位置；GET 导出用 query（`resolveFileSinkQuery`）。
 */
function sinkFromBody(payload: unknown):
  | { readonly ok: true; readonly sink: FileSink | undefined }
  | { readonly ok: false; readonly status: number; readonly body: Record<string, unknown> } {
  if (!isRecord(payload)) return { ok: true, sink: undefined }
  const parsed = resolveFileSink(payload['sink'])
  if (parsed.ok !== true) {
    const frame = fileSinkFailure(parsed.error)
    return { ok: false, status: frame.status, body: frame.body }
  }
  return { ok: true, sink: parsed.sink }
}

/**
 * 导出响应 + 可选目标 → 最终帧：路径写盘 / 下载两态的唯一分叉点。
 *
 * `bytes` 显式给 CSV（它的响应体是文本而不是 JSON）；其余端点从响应体的
 * `bytesBase64` / `text` 里取同一份字节。失败不写盘、错误帧原样返回。
 */
async function exportFrameWithSink(
  result: { readonly status: number; readonly body: unknown },
  sink: FileSink | undefined,
  extras: { readonly bytes?: Uint8Array; readonly filename?: string; readonly maxBytes?: number } = {},
): Promise<{ readonly status: number; readonly body: unknown }> {
  return respondExportWithSink({
    sink,
    status: result.status,
    body: result.body,
    capabilities: fileIoCapabilities,
    ...(extras.bytes === undefined ? {} : { bytes: extras.bytes }),
    ...(extras.filename === undefined ? {} : { filename: extras.filename }),
    ...(extras.maxBytes === undefined ? {} : { maxBytes: extras.maxBytes }),
  })
}

/**
 * 读可能含 `source` 的 JSON 请求体（base64 载荷比文件本身大约 4/3）。
 *
 * 请求体本身超限时也映射成 `file-too-large`（而不是全局的
 * `request-body-too-large`）：对用户而言事实就是"这个文件太大"。
 */
async function readFileIoJsonBody(
  request: import('node:http').IncomingMessage,
  limit: number,
): Promise<
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly status: number; readonly body: Record<string, unknown> }
> {
  let text: string
  try {
    text = await readBody(request, limit)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return {
        ok: false,
        status: 413,
        body: {
          ok: false,
          error: {
            code: 'file-too-large',
            message:
              `请求体超过 ${(limit / 1024 / 1024).toFixed(1)} MB（base64 包装后的上限）；` +
              '请缩小文件，或在允许的部署里用 {kind:"path"} 方式交给服务端读取。',
            field: 'source',
          },
        },
      }
    }
    throw error
  }
  return { ok: true, text }
}

/** 请求体里是否带 `source`（旧载荷形态不经过统一文件 IO）。 */
function hasFileSource(payload: unknown): payload is Record<string, unknown> {
  return isRecord(payload) && payload['source'] !== undefined
}

/**
 * 每个响应对象的 `accept-encoding`（请求进入时登记，`json()` 按 response 取）。
 *
 * 为什么用 WeakMap 而不是给 `json()` 加参数：本文件有近 400 个 `json(response, …)`
 * 调用点，逐个改签名只会制造无意义的 diff；而模块级变量在 `await` 之间会被
 * 并发请求覆盖，不可用。`ServerResponse` 对象本身是"这个请求"的身份，
 * 在 `handleRequest` 入口（第一个 `await` 之前）登记一次即可。
 */
const responseAcceptEncodings = new WeakMap<
  import('node:http').ServerResponse,
  string | undefined
>()

function json(response: import('node:http').ServerResponse, status: number, payload: unknown): void {
  // 能力缺失类 503 统一追加"怎么换专业"的下一步指引（见 src/profile-switch.ts）；
  // 其它 503（求解器缺内核、切换中）原样透出，不改写服务端原文。
  const body = status === 503 ? appendProfileSwitchHint(payload) : payload
  if (
    !writeJsonResponse(response, status, body, {
      acceptEncoding: responseAcceptEncodings.get(response),
    })
  ) {
    // 流式接口已经写出 200 后异常：不再写第二个状态行，只记录并收尾。
    console.warn('[bio-demo] 响应头已发送，忽略后续 JSON 写入')
  }
}

/** 二进制响应（IFC 几何）：只在这里写状态行，避免 JSON 的 gzip 路径误处理。 */
function binary(
  response: import('node:http').ServerResponse,
  status: number,
  body: Uint8Array,
  headers: Readonly<Record<string, string>>,
): void {
  if (response.headersSent) {
    response.end()
    return
  }
  response.writeHead(status, {
    'content-type': 'application/octet-stream',
    'cache-control': 'no-store',
    'content-length': String(body.byteLength),
    ...headers,
  })
  response.end(body)
}

/** `/api/geo/*` 的响应帧：判定与响应体在 `src/geo-api.ts`（可单测），这里只写 HTTP。 */
function writeGeoApiResponse(
  response: import('node:http').ServerResponse,
  result: GeoApiResponse,
): void {
  json(response, result.status, result.body)
}

/**
 * 增量文档协议（P1）的请求开关：统一用 `X-Bio-Delta: 1` 请求头（不用查询参数，
 * 避免 URL 缓存/日志里出现两种开关）。只认精确值 `1`，其它值一律按普通全量
 * 响应——宁可多传一份 document，也不要让拼错的头静默改变语义。
 */
function wantsGeoDelta(request: import('node:http').IncomingMessage): boolean {
  const raw = request.headers['x-bio-delta']
  const value = Array.isArray(raw) ? raw[0] : raw
  return value === '1'
}

/**
 * `/api/geo/*` 带 body 的 POST action → 服务方法。
 *
 * 判定与响应体都在 `src/geo-api.ts`（可单测）；返回 undefined 表示“不是带 body 的
 * action”，由路由末尾统一回 404，而不是在这里猜一个 200。
 */
/**
 * 保存载荷里的图纸单位（DXF `$INSUNITS`）。
 *
 * 缺省 = 不写该变量（旧客户端兼容）；给了就必须是规范里的 0..20 整数。
 * 单位只是解释语义，不缩放几何，所以这里只做范围校验，不碰图元。
 */
function parseDraftInsunits(
  value: unknown,
): { readonly ok: true; readonly value: number | undefined } | { readonly ok: false; readonly message: string } {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 20) {
    return {
      ok: false,
      message:
        '图纸单位无效：只支持标准图纸单位。',
    }
  }
  return { ok: true, value }
}

function geoBodyResponse(
  action: string,
  body: unknown,
  writeOptions?: GeoWriteOptions,
): GeoApiResponse | undefined {
  switch (action) {
    case 'objects':
      return geoService.create(body, writeOptions)
    case 'objects/batch':
      return geoService.createBatch(body, writeOptions)
    case 'update':
      return geoService.update(body, writeOptions)
    // 多重曲面重建（P266）：{id, brep:{codec, dataBase64}, topology, mesh, area, bounds, valid}。
    // 面级编辑后把内核重新捕获的快照整体写回，一条 undo；几何字段只在这里可写。
    case 'polysurfaces/recapture':
      return geoService.recapturePolySurface(body, writeOptions)
    // M7：批量更新（一次变换 = 一条 undo）。必须排在单条 update 之后，二者
    // 路径不同（`update/batch` 不会被 `update` 前缀误吃，靠的是精确匹配）。
    case 'update/batch':
      return geoService.updateBatch(body, writeOptions)
    // 阶段 2：文档级元数据（userStrings/userData），一次调用 = 一条 undo。
    case 'document':
      return geoService.updateDocument(body, writeOptions)
    // R6：几何组 / 命名选择集（一次动作数组 = 一条 undo）。组/选择集不是
    // GeoObject，增量响应表达不了，服务端固定回 full document。
    case 'groups':
      return geoService.groupBatch(body, writeOptions)
    case 'selection-sets':
      return geoService.selectionSetBatch(body, writeOptions)
    case 'delete':
      return geoService.remove(body, writeOptions)
    case 'layers':
      return geoService.createLayer(body, writeOptions)
    case 'layers/update':
      return geoService.updateLayer(body, writeOptions)
    case 'layers/delete':
      return geoService.deleteLayer(body, writeOptions)
    case 'layers/current':
      return geoService.setCurrentLayer(body, writeOptions)
    case 'layers/assign':
      return geoService.assignLayer(body, writeOptions)
    // 块实例炸开（P237/B1）：{id}，展开 + 删除实例在 store 里一次提交。
    case 'block/explode':
      return geoService.explodeBlock(body, writeOptions)
    // 块定义编辑（P251/B3）：打开/保存/取消。进入后活动文档换成定义内部几何；
    // 保存 = 真实文档的一条 undo，取消不产生历史。嵌套定义明确 422。
    case 'block/edit/open':
      return geoService.beginBlockEdit(body, writeOptions)
    case 'block/edit/save':
      return geoService.saveBlockEdit(body, writeOptions)
    case 'block/edit/cancel':
      return geoService.cancelBlockEdit(writeOptions)
    // 3dm 交换（M6/P183）：导入体是 `{bytesBase64}`；导出没有载荷，空 body
    // 已被解析成 `{}`，服务方法不读它。两条都在 cad3d 能力门禁之后。
    case 'import-3dm':
      return geoService.import3dm(body, writeOptions)
    case 'export-3dm':
      return geoService.export3dm()
    // 脚本事务（M8/P185）：{actions:[...]}，原子执行、一条 undo。
    case 'script':
      return geoService.script(body, writeOptions)
    // AI 工具调用（M8/P185）：{tool,args,confirm?}；destructive 未确认时 409。
    case 'ai/call':
      return geoService.aiCall(body, writeOptions)
    default:
      return undefined
  }
}

/**
 * `/api/geo/*` 动作的 JSON body：空 body 视为 `{}`，坏 JSON 回 400。
 *
 * shape / surface 两条路由共用同一份读法，避免某天一条接受空 body、另一条报错
 * 的口径漂移；错误码与 `/api/geo` 的 objects/update/delete 一致。
 */
async function readGeoActionBody(
  request: import('node:http').IncomingMessage,
): Promise<
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly response: GeoShapeApiResponse }
> {
  const text = await readBody(request)
  try {
    return { ok: true, body: text.trim() === '' ? {} : JSON.parse(text) }
  } catch {
    return {
      ok: false,
      response: {
        status: 400,
        body: {
          ok: false,
          error: {
            code: 'geo-invalid-parameter',
            message: '请求体不是合法 JSON',
            field: 'body',
          },
        },
      },
    }
  }
}

/**
 * `/api/geo/shape/*` 的 HTTP 适配：读 body → 交给 `src/geo-shape-api.ts` 的 action 分发。
 *
 * 路径/方法判定留在路由里（这里不碰 URL）；body 的 JSON 解析是传输层的事，失败回
 * 400 `geo-invalid-parameter`（与 `/api/geo` 的 objects/update/delete 同一口径）。
 * 形状判定与内核错误映射都在纯函数模块，单测无需启动 HTTP 服务。
 */
async function geoShapeResponse(
  request: import('node:http').IncomingMessage,
  action: string,
): Promise<GeoShapeApiResponse> {
  const parsed = await readGeoActionBody(request)
  if (!parsed.ok) return parsed.response
  return dispatchGeoShapeAction(geoShapeService, action, parsed.body)
}

/**
 * `/api/geo/surface/*` 的 HTTP 适配：读 body → 交给 `src/geo-surface-api.ts` 分发。
 *
 * 与 `geoShapeResponse` 同一定位：只做传输层（读 body、写帧），路径/方法判定在
 * `resolveGeoSurfaceRoute`（纯函数），体校验与内核错误映射在 service 里。
 */
async function geoSurfaceResponse(
  request: import('node:http').IncomingMessage,
  action: string,
): Promise<GeoShapeApiResponse> {
  const parsed = await readGeoActionBody(request)
  if (!parsed.ok) return parsed.response
  return dispatchGeoSurfaceAction(geoSurfaceService, action, parsed.body)
}

/**
 * `POST /api/geo/export-3dm`（M1-B2）：文档含 `brep` 时先用原生 sidecar 写
 * Brep，再由 `bio-3dm` 合并普通几何。无 brep 时保持原 wasm 导出路径。
 *
 * 失败显式：没有 sidecar/writer 时 503 `geo-3dm-native-unavailable`（带安装
 * 步骤），其它写失败 422 `geo-3dm-export-failed`——绝不返回“成功但少了 brep”。
 */
async function geoExport3dmResponse(): Promise<GeoApiResponse> {
  const document = geoService.documentRef()
  const hasBrep = document.objects.some((object) => object.kind === 'brep')
  if (!hasBrep) return geoService.export3dm()
  try {
    const exported = await export3dmWithBreps(document)
    return {
      status: 200,
      body: {
        ok: true,
        filename: 'model.3dm',
        bytesBase64: Buffer.from(exported.bytes).toString('base64'),
        warnings: exported.warnings,
        stats: exported.stats,
      },
    }
  } catch (error) {
    if (error instanceof Bio3dmNativeError && error.code === 'bio-3dm-native-unavailable') {
      return {
        status: 503,
        body: {
          ok: false,
          error: {
            code: 'geo-3dm-native-unavailable',
            message: error.message,
            install: [...NATIVE_3DM_INSTALL_STEPS],
          },
        },
      }
    }
    return {
      status: 422,
      body: {
        ok: false,
        error: {
          code: 'geo-3dm-export-failed',
          message:
            error instanceof Error ? error.message : `导出 3dm 失败：${String(error)}`,
        },
      },
    }
  }
}

/* ─────────────────── 原生 3dm 路径导入（B 原型） ─────────────────── */

/** 探测结果里“装什么/怎么指”的固定说明，与 tools/rhino3dm-sidecar/README.md 一致。 */
const NATIVE_3DM_INSTALL_STEPS = [
  'bash tools/3dm-sidecar/build.sh（构建原生 C++ sidecar，推荐：无需 Python 运行时）',
  '或：python3 -m venv /tmp/bio-3dm-native-venv && /tmp/bio-3dm-native-venv/bin/pip install rhino3dm',
  'BIO_3DM_NATIVE_BIN=/path/to/3dm-sidecar node server.ts（或用 BIO_3DM_NATIVE_PYTHON 指定 Python）',
] as const

/**
 * 最近一次探测**成功**的结果。
 *
 * 只缓存成功：用户装好 venv 之后不需要重启服务；失败时每次请求重新探测，
 * 代价是几条 `python -c "import rhino3dm"`（<1 s）。探测失败会在 503 里给出
 * 安装步骤，而不是把“没装 Python”伪装成“文件坏了”。
 */
let native3dmAvailable: Native3dmAvailability | undefined

async function resolveNative3dm(): Promise<Native3dmAvailability> {
  if (native3dmAvailable?.available === true) return native3dmAvailable
  const probed = await probeNative3dm()
  if (probed.available) native3dmAvailable = probed
  return probed
}

/** 原生 sidecar 错误 → HTTP 帧；与 `/api/geo/import-3dm` 的错误码口径对齐。 */
function native3dmErrorResponse(error: unknown): GeoApiResponse {
  if (error instanceof Bio3dmNativeError) {
    switch (error.code) {
      case 'bio-3dm-native-unavailable':
        return {
          status: 503,
          body: {
            ok: false,
            error: {
              code: 'geo-3dm-native-unavailable',
              message: error.message,
              install: [...NATIVE_3DM_INSTALL_STEPS],
            },
          },
        }
      case 'bio-3dm-native-invalid-path':
        return {
          status: 400,
          body: {
            ok: false,
            error: { code: 'geo-invalid-parameter', message: error.message, field: 'path' },
          },
        }
      case 'bio-3dm-native-timeout':
        return {
          status: 504,
          body: {
            ok: false,
            error: { code: 'geo-3dm-native-timeout', message: error.message },
          },
        }
      case 'bio-3dm-native-sidecar-error':
        // 坏文件/不支持的 3dm 版本：与 base64 导入的 `geo-3dm-invalid` 同一出口。
        return {
          status: 400,
          body: {
            ok: false,
            error: { code: 'geo-3dm-invalid', message: error.message },
          },
        }
      case 'bio-3dm-native-invalid-document':
        return {
          status: 422,
          body: {
            ok: false,
            error: { code: 'geo-3dm-invalid', message: error.message },
          },
        }
      default:
        return {
          status: 502,
          body: {
            ok: false,
            error: { code: 'geo-3dm-native-failed', message: error.message },
          },
        }
    }
  }
  return {
    status: 500,
    body: {
      ok: false,
      error: {
        code: 'geo-3dm-native-failed',
        message: `原生 3dm 导入失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      },
    },
  }
}

/**
 * `POST /api/geo/import-3dm-path`：`{path}`。
 *
 * 为什么有这条路由：base64 接口必须先把整份文件读进内存再 base64，64 MiB
 * 上限与浏览器 UX 都不适合 1.73 GiB 的 Rhino 文件；原生 sidecar 按路径读，
 * Node 只接收对象层 NDJSON。原 base64 接口保持不变。
 *
 * 替换语义与 `geoService.import3dm` 一致：先完整解析并校验 → 再整体
 * `store.replaceDocument`（清空撤销历史）。任何一步失败都不碰当前文档。
 */
async function geoImport3dmPathResponse(
  body: unknown,
  writeOptions?: GeoWriteOptions,
): Promise<GeoApiResponse> {
  const blockEdit = geoService.blockEdit
  if (blockEdit !== null) {
    return {
      status: 409,
      body: {
        ok: false,
        error: {
          code: 'geo-block-edit-active',
          message:
            `正在编辑块定义「${blockEdit.name}」（${blockEdit.definitionId}）；` +
            '请先保存或取消块编辑，再导入 3dm。',
        },
      },
    }
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return {
      status: 400,
      body: {
        ok: false,
        error: { code: 'geo-invalid-parameter', message: '请求体必须是 JSON 对象', field: 'body' },
      },
    }
  }
  const record = body as Record<string, unknown>
  const unknownKey = Object.keys(record).find((key) => key !== 'path')
  if (unknownKey !== undefined) {
    return {
      status: 400,
      body: {
        ok: false,
        error: {
          code: 'geo-invalid-parameter',
          message: `按路径导入 3dm 不接受字段 ${unknownKey}；只接受 path`,
          field: unknownKey,
        },
      },
    }
  }
  const path = record['path']
  if (typeof path !== 'string' || path.trim() === '') {
    return {
      status: 400,
      body: {
        ok: false,
        error: {
          code: 'geo-invalid-parameter',
          message: '缺少 path（3dm 文件的绝对路径）',
          field: 'path',
        },
      },
    }
  }

  const availability = await resolveNative3dm()
  // 可用性不再只看 Python：原生 C++ 二进制可用（`backend='native-cpp'`）时
  // 即使没装 Python 也应该放行——Electron 目标形态正是只带二进制。
  if (!availability.available) {
    return {
      status: 503,
      body: {
        ok: false,
        error: {
          code: 'geo-3dm-native-unavailable',
          message: availability.reason ?? '3dm sidecar 不可用（原生二进制与 Python 都未探测到）',
          install: [...NATIVE_3DM_INSTALL_STEPS],
        },
      },
    }
  }

  try {
    const imported = await import3dmFromPath(path, {
      ...(availability.pythonPath === undefined ? {} : { pythonPath: availability.pythonPath }),
    })
    // 交给 service 的写入终点：revision +1、diff 缓存更新、可选 delta 一次做完；
    // 不要在这里直接 store.replaceDocument（会绕开增量协议的会话状态）。
    const importedResponse = geoService.importParsedDocument(imported.document, writeOptions)
    if (importedResponse.status !== 200 || importedResponse.body['ok'] !== true) {
      return importedResponse
    }
    return {
      status: 200,
      body: {
        ...importedResponse.body,
        warnings: imported.warnings,
        stats: {
          ...imported.stats,
          // 服务端进程 RSS（sidecar 自己的峰值在 stats.sidecarRssBytes）。
          serverRssBytes: process.memoryUsage().rss,
        },
      },
    }
  } catch (error) {
    // 解释器在探测成功后消失（venv 被移走/镜像重装）时清掉缓存，让下一次
    // 请求重新探测并给出“装什么/怎么指”的完整 503，而不是只报一条 ENOENT。
    if (error instanceof Bio3dmNativeError && error.code === 'bio-3dm-native-unavailable') {
      native3dmAvailable = undefined
    }
    return native3dmErrorResponse(error)
  }
}

/* ─────────────────────────── 三维实体（/api/solid/*） ─────────────────────────── */

/*
 * 网格的 TypedArray → JSON 数组、质量属性的 HTTP 形态（`bounds` + `bbox`）都在
 * `src/solid-service-api.ts`（实体路由的纯函数层）。
 */

/**
 * 读 `/api/solid/*` 的 JSON 请求体，在**解码 base64 之前**按声明/累计长度回 413。
 *
 * 64 MB 的 STEP base64 后约 85 MB；先把超大请求拦在门外，避免演示进程
 * 先分配 85 MB 字符串再报错。
 */
async function readSolidJsonBody(
  request: import('node:http').IncomingMessage,
): Promise<Record<string, unknown>> {
  const declared = Number(request.headers['content-length'] ?? Number.NaN)
  if (Number.isFinite(declared) && declared > SOLID_MAX_BODY_BYTES) {
    throw solidError(
      'solid-too-large',
      `请求体 ${(declared / 1024 / 1024).toFixed(1)} MB 超过上限 ` +
        `${(SOLID_MAX_BODY_BYTES / 1024 / 1024).toFixed(1)} MB（导入原始文件 ≤ 64 MB，base64 约 85 MB）。`,
      'dataBase64',
    )
  }
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buffer = chunk as Buffer
    total += buffer.length
    if (total > SOLID_MAX_BODY_BYTES) {
      throw solidError(
        'solid-too-large',
        `请求体超过上限 ${(SOLID_MAX_BODY_BYTES / 1024 / 1024).toFixed(1)} MB。`,
        'dataBase64',
      )
    }
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.length === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw solidError('solid-invalid-parameter', '请求体不是合法 JSON', 'body')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw solidError('solid-invalid-parameter', '请求体必须是 JSON 对象', 'body')
  }
  return parsed as Record<string, unknown>
}

/** 统一错误响应：`{ok:false,error:{code,message,field?}}`，状态码按错误码映射。 */
function writeSolidError(
  response: import('node:http').ServerResponse,
  error: SolidKernelError,
): void {
  json(response, httpStatusOf(error.code), { ok: false, error })
}

/**
 * `/api/solid/brep/*` 的 HTTP 适配：路由判定（含非 POST / 未知子路径的 404）在
 * `resolveGeoBrepRoute`，body 读取复用 `/api/solid/*` 的 413/400 口径，字段判定与
 * 内核错误映射在 `src/geo-brep-api.ts` 的 service 里。
 */
async function geoBrepResponse(
  request: import('node:http').IncomingMessage,
  pathname: string,
): Promise<GeoBrepApiResponse> {
  const route = resolveGeoBrepRoute(request.method ?? 'GET', pathname)
  if (route.kind === 'response') return route.response
  try {
    const body = await readSolidJsonBody(request)
    return await dispatchGeoBrepAction(geoBrepService, route.action, body)
  } catch (error) {
    const failure = asSolidError(error)
    return { status: httpStatusOf(failure.code), body: { ok: false, error: failure } }
  }
}

/**
 * `/api/mesh/*` 的 HTTP 适配：路由判定在 `resolveMeshRoute`，读 body 的错误族是
 * `mesh-invalid-parameter`（与 service 内一致），字段/内核错误映射在 `src/mesh-api.ts`。
 *
 * 空 body 视为 `{}`（随后由字段校验回 400 并指明缺哪个字段），坏 JSON 直接 400：
 * 不把"JSON 语法错误"混成"网格结构错误"。
 */
async function meshResponse(
  request: import('node:http').IncomingMessage,
  pathname: string,
): Promise<MeshApiResponse> {
  const route = resolveMeshRoute(request.method ?? 'GET', pathname)
  if (route.kind === 'response') return route.response
  const text = await readBody(request)
  let body: unknown
  try {
    body = text.trim() === '' ? {} : JSON.parse(text)
  } catch {
    return {
      status: 400,
      body: {
        ok: false,
        error: {
          code: 'mesh-invalid-parameter',
          message: '请求体不是合法 JSON',
          field: 'body',
        },
      },
    }
  }
  return dispatchMeshAction(meshService, route.action, body)
}

/**
 * `/api/sdf/mesh` 的 HTTP 适配：路由判定在 `resolveSdfRoute`，body 解析的错误族
 * 统一是 `sdf-invalid-tree`（与 service 内一致），字段/内核错误映射在 `src/sdf-api.ts`。
 *
 * 空 body 视为 `{}`（随后字段校验回 400 并指明缺哪个字段）；坏 JSON 直接 400，
 * 不把"JSON 语法错误"混成"树结构错误"。
 */
async function sdfResponse(
  request: import('node:http').IncomingMessage,
  pathname: string,
): Promise<GeoShapeApiResponse> {
  const route = resolveSdfRoute(request.method ?? 'GET', pathname)
  if (route.kind === 'response') return route.response
  const text = await readBody(request)
  let body: unknown
  try {
    body = text.trim() === '' ? {} : JSON.parse(text)
  } catch {
    return {
      status: 400,
      body: {
        ok: false,
        error: {
          code: 'sdf-invalid-tree',
          message: '请求体不是合法 JSON',
          field: 'body',
        },
      },
    }
  }
  return dispatchSdfAction(sdfService, route.action, body)
}

/**
 * 服务端锁的 HTTP 兜底：锁定态下写文档路由默认 409；P7.5 的几何移动
 * （`nodes.move` / `members.translate`）用 422（与 groups / dxf-apply 同约定）。
 *
 * 与 AI 工具里的 `model-locked` 同一口径（可操作文案）。409 而非 403：请求
 * 本身合法，只是当前状态不允许；解锁后重试即可。
 *
 * @returns 是否已经写出拒绝响应（true = 调用方应直接 return）。
 */
function respondModelLocked(
  response: import('node:http').ServerResponse,
  session: DocumentSession,
  action: string,
  status: 409 | 422 = 409,
): boolean {
  if (!session.locked) return false
  json(response, status, {
    error: {
      code: 'model-locked',
      message:
        `模型已锁定：解锁后才能${action}。` +
        '请在「模型」页解锁（有结果时会先确认删除结果）；查看与求解不受影响。',
      field: 'document',
    },
  })
  return true
}

/**
 * 写服务端模型锁，并在**状态真的变化**时推送 `struct/lock-changed`。
 *
 * 只有这里改 `DocumentSession.locked`：显式 `POST /api/struct/lock` 与打开/
 * 替换文档后释放锁。推送让所有已连接的客户端（含另一个窗口、AI 面板之外的
 * 界面）无需刷新就看到锁状态；同值重复调用不推——SSE 是"变化"通知，不是轮询。
 *
 * 推送失败只记日志：锁已经写进服务端，客户端下次 `/api/struct/state` 会校准，
 * 不能因为一个断开的 SSE 连接把锁回滚。
 *
 * @returns 状态是否真的改变
 */
function setServerModelLock(locked: boolean): boolean {
  const changed = documentSession.setLocked(locked)
  if (!changed) return false
  try {
    structEvents.publish({
      event: STRUCT_EVENT_NAMES.lockChanged,
      // `at` 由服务端生成：客户端的时间不可信，跨窗口排查要同一口时钟。
      data: serializeLockChanged({ locked, at: new Date().toISOString() }),
    })
  } catch (error) {
    console.error('[bio-demo] 推送模型锁变化失败（界面会在下次快照读取时校准）', error)
  }
  return true
}

/**
 * 打开/替换文档成功后释放模型锁。
 *
 * 锁属于**被替换的那份模型**：新文档不是用户锁住的那份，继续锁着会让界面
 * 看起来"刚打开就不能编辑"。这也是验收里"切工作区 → 锁复位"的落点——工作区
 * 切换走 `/api/struct/open`，服务端在这里释放并推送。
 *
 * ## 刷新页面为什么不能解锁
 *
 * 宿主每次页面加载都会重开默认工作区（`opener.open`），那是一次**同一工作区
 * 的重新打开**，不是"换了模型"。如果一律释放，锁会在刷新时被自己的初始化
 * 打开流程冲掉——正是 P104 要修的"刷新即解锁"。所以只有在目标工作区与当前
 * 归属**不同**时才释放；没有 `workspaceId`（生成替换 / 文件页打开）仍释放。
 * 磁盘项目与夹具同一套规则：同一 `workspaceId` 就是同一次会话的重新打开。
 *
 * 只对成功的 open 调用（由 `openRequest` 的 `observer.opened` 触发），打开失败
 * 不释放：用户还在原模型上，锁必须还在。**必须在 `recordOpen` 之前调用**——
 * `recordOpen` 会把 `active` 更新成新工作区，之后就分不清"刷新重开同一工作区"
 * 与"真的切了工作区"。
 *
 * @param workspaceId 这次 open 声明的目标工作区；缺省 = 调用方不表达工作区归属
 */
function releaseLockAfterDocumentReplaced(workspaceId?: string): void {
  if (documentSession.locked !== true) return
  // 同一工作区的重新打开 = 刷新/首屏重载（夹具与磁盘项目都一样）：锁保留。
  if (documentSession.isSameWorkspaceOpen(workspaceId)) return
  setServerModelLock(false)
}

/**
 * 求解进行中：任何写路由都应**先**回 409，而不是等 `edit()` 抛错再包成 400。
 *
 * 前置判定的好处是文案统一、脚本拿到的错误码稳定（`solve-in-progress`）；
 * 服务端 `edit()` 自己仍会拒绝，所以这里漏判也只会退化成"服务层原文 + 400"，
 * 不会真的写进去。`host.ctx.structAnalysis.solving` 是只读观测位。
 *
 * @returns 是否已经写出拒绝响应（true = 调用方应直接 return）。
 */
function respondSolveInProgress(
  response: import('node:http').ServerResponse,
  action: string,
): boolean {
  // 两个判据取"或"：
  //  - `structAnalysis.solving`：主线程路径（基准端点 / 工具）真的在跑；
  //  - `solveBackend.isRunning()`：worker / sidecar 求解在途（主线程本身空闲）。
  // 状态码 / 错误体只在 `src/solve-in-progress.ts` 里写一份（单测与真机 harness 共用）。
  const running = solveBackend.isRunning() || host.ctx.structAnalysis.solving === true
  return writeSolveInProgress(response, running, action)
}

/**
 * 求解后端失败的状态码映射。
 *
 * 与旧路径的区别只有"错误带稳定 code"：脚本据此区分
 * "这份文档算不了"（422）与"环境没装好"（503）/ "超时"（504）。
 * sidecar 的 `sidecar-missing` / `sidecar-start-failed` 与缺 wasm 同属
 * **环境没装好**（503），不会自动改跑 worker；崩溃 / 协议错误是 500。
 */
function respondBackendSolveError(
  response: import('node:http').ServerResponse,
  error: unknown,
): void {
  // 客户端已断开 / 响应已结束：写不出去，也没人接收；清理已经在后端登记表里做完了。
  if (response.writableEnded || response.destroyed) return
  if (isSolveInProgressError(error)) {
    json(response, 409, solveInProgressBody('求解'))
    return
  }
  if (error instanceof SolveBackendError) {
    // 稳定错误码：后端已带码时保留，`solve-failed` 再按消息细分常见失败
    // （B-12②：case-not-found / analysis-model-invalid / modal-not-converged /
    // sidecar-timeout）。状态码随细分后的码走，超时不再被误报成 422。
    const code = solveFailureCode(error)
    const status =
      code === SOLVE_WORKER_WASM_MISSING ||
      code === SOLVE_SIDECAR_MISSING ||
      code === SOLVE_SIDECAR_START_FAILED
        ? 503
        : code === SOLVE_TIMEOUT || code === 'sidecar-timeout'
          ? 504
          : code === SOLVE_CANCELLED
            ? 409
            : code === SOLVE_WORKER_DOCUMENT_INVALID ||
                code === SOLVE_WORKER_SOLVE_FAILED ||
                code === 'case-not-found' ||
                code === 'analysis-model-invalid' ||
                code === 'modal-not-converged'
              ? 422
              : 500
    json(response, status, { error: { code, message: error.message } })
    return
  }
  // 非后端错误（打开文档失败 / 会话归属 / 序列化…）：沿用 422 口径。
  respondSolveError(response, error, 422, '求解')
}

/**
 * 从请求体里挑出 `prepareSolveRequest` 认的字段。
 *
 * 非字符串 `caseName` 一律不传（由 `prepareSolveRequest` 决定跑全部），不在
 * HTTP 层猜；`caseNames` 原样交给 `prepareSolveRequest` 校验（不能在 HTTP 层
 * 静默丢弃，否则畸形批量选择会退化成"跑全部"）；`mode` 只透传已知的两个值
 * （未知值同样不猜）。
 */
function solveRequestOfPayload(payload: {
  workspace?: string
  sections?: Record<string, string>
  document?: unknown
  mode?: unknown
  caseName?: unknown
  caseNames?: unknown
}): {
  workspace?: string
  sections?: Record<string, string>
  document?: unknown
  mode?: 'strict' | 'editable'
  caseName?: string
  caseNames?: readonly string[]
} {
  const mode =
    payload.mode === 'editable' || payload.mode === 'strict' ? payload.mode : undefined
  return {
    ...(payload.workspace === undefined ? {} : { workspace: payload.workspace }),
    ...(payload.sections === undefined ? {} : { sections: payload.sections }),
    ...(payload.document === undefined ? {} : { document: payload.document }),
    ...(mode === undefined ? {} : { mode }),
    ...(typeof payload.caseName === 'string' && payload.caseName !== ''
      ? { caseName: payload.caseName }
      : {}),
    // 边界断言：运行期形状由 prepareSolveRequest 的 resolveCaseSelection 校验。
    ...(payload.caseNames === undefined
      ? {}
      : { caseNames: payload.caseNames as readonly string[] }),
  }
}

/**
 * 启动一次后端求解。
 *
 * 输入是"主线程已解析好的文档"：后端不再解析工作区 / 会话归属（那些只有
 * 主线程知道），只做 `open()` + `run()`。`specializationIds` 用于核对等价性。
 *
 * 就绪回调统一写一条服务端日志：运维与验收可以据此确认实际跑的是 worker 还是
 * sidecar，并读到启动耗时（sidecar 的启动含 Node 进程创建，天然比线程慢）。
 */
function startBackendSolve(
  prepared: PreparedSolveRequest,
  hooks: {
    readonly onLog?: (entry: SolveLogEntry) => void
    readonly onReady?: (info: { readonly loadMs: number }) => void
    readonly onNative?: (status: SolveNativeStatus) => void
  } = {},
): SolveBackendJob {
  if (!femrsPath && femrsSidecarPath === null) {
    throw new SolveBackendError(
      SOLVE_WORKER_WASM_MISSING,
      '未检测到 femrs 求解内核（未找到原生 sidecar，也未配置可选 WASM 内核 FEMRS_MODULE）。' +
        '三维建模与建筑方案可正常使用；如需结构求解，请安装对应平台的 @building-in-one/fem-native-*（或设置 FEMRS_SIDECAR_BIN），' +
        '或按需安装可选 WASM 回退包 @building-in-one/fem-wasm。',
    )
  }
  return solveBackend.start(
    {
      document: prepared.document,
      workspaceId: prepared.workspaceId,
      ...(prepared.caseName === undefined ? {} : { caseName: prepared.caseName }),
      ...(prepared.caseNames === undefined ? {} : { caseNames: prepared.caseNames }),
      // 原生 sidecar 与可选 WASM 至少存在其一（ADR-0080）。
      ...(femrsPath ? { femrsModule: femrsPath } : {}),
      ...(femrsSidecarPath === null ? {} : { femrsSidecarBin: femrsSidecarPath }),
      specializationIds: activeSpecializationIds(),
      specializations: activeSpecializationDescriptors(),
    },
    {
      ...(hooks.onLog === undefined ? {} : { onLog: hooks.onLog }),
      onNative: (status) => {
        lastNativeStatus = status
        if (status.configured) {
          if (status.ready) {
            nativeReadySeen = true
            console.log(
              `[bio-demo] 原生 femrs 后端：协议 v${String(status.protocolVersion)}，` +
                `内核 ${status.kernelVersion ?? 'unknown'}，pid ${String(status.pid)}`,
            )
          } else if (nativeReadySeen) {
            // 原生会话请求超时 / 崩溃后的自动重启中间态：不是"本次回退 WASM"。
            console.log(
              '[bio-demo] 原生 femrs 后端会话已废弃 / 等待下一次请求重启（当前无活动 pid）' +
                (status.error === null ? '' : `：${status.error}`),
            )
          } else {
            // 首次握手失败；是否有 WASM 回退由本次结果 provenance 决定，这里不武断宣称。
            console.log(
              `[bio-demo] 原生 femrs 后端首次握手未成功：${status.error ?? '未知原因'}` +
                '（是否回退 WASM 以求解结果 provenance 为准）',
            )
          }
        }
        try {
          hooks.onNative?.(status)
        } catch (error) {
          console.warn('[bio-demo] 原生后端状态回调失败（不影响求解）', error)
        }
      },
      onReady: (info) => {
        console.log(
          `[bio-demo] 求解后端就绪：${solveRuntimeProcessLabel(solveRuntime)}，` +
            `启动 ${Math.round(info.loadMs)} ms`,
        )
        try {
          hooks.onReady?.(info)
        } catch (error) {
          console.warn('[bio-demo] 求解就绪回调失败（不影响求解）', error)
        }
      },
    },
  )
}

/**
 * 求解类错误的状态码映射：并发拒绝 → 409，其余保持调用方给的兜底码
 * （`/api/solve` 一直是 422）。这样脚本能区分"现在不能算"与"这份文档算不了"。
 */
function respondSolveError(
  response: import('node:http').ServerResponse,
  error: unknown,
  fallbackStatus: number,
  action: string,
): void {
  if (isSolveInProgressError(error)) {
    json(response, 409, solveInProgressBody(action))
    return
  }
  json(response, fallbackStatus, {
    // 非后端错误（参数 / 工况引用 / 打开文档失败）同样补稳定码；认不出时
    // 退 `solve-failed`，脚本至少能按一个码分支，而不是只能匹配中文消息。
    error: {
      code: solveFailureCode(error),
      message: error instanceof Error ? error.message : String(error),
    },
  })
}

/**
 * 工作区根 / 磁盘项目的错误统一形状：`{ error: { code, message, field? } }`。
 *
 * `message` 是可操作的中文原因（缺什么、怎么补），界面原样显示——HTTP 层不
 * 改写它，改写只会让用户看到"出错了"这种不可行动的信息。
 */
function respondWorkspaceError(
  response: import('node:http').ServerResponse,
  error: WorkspaceProjectError | WorkspaceRootError,
): void {
  json(response, error.status, {
    error: {
      code: error.code,
      message: error.message,
      ...(error.field === undefined ? {} : { field: error.field }),
    },
  })
}

/**
 * 发送一个由 `src/document-api.ts` 构造好的响应。
 *
 * 下载端点（JSON / CSV）的响应头里带 `Content-Disposition`，不能走上面的
 * `json()`（它会覆盖 content-type）；这里只做 HTTP 帧，判定/序列化都在纯函数里。
 */
function respond(
  response: import('node:http').ServerResponse,
  result: ApiResponse,
): void {
  response.writeHead(result.status, result.headers)
  response.end(result.body)
}

/** 基准端点的规模参数：`?preset=` 只认四个预设，不猜。 */
function benchPresetFromQuery(url: URL): { readonly id: BenchPresetId; readonly members: number } | null {
  const value = url.searchParams.get('preset')
  if (!isBenchPresetId(value)) return null
  const options = resolveBenchPreset(value)
  // 构件数用公式算：解析预设不该为了报错消息生成一份 10 万构件的文档。
  return { id: value, members: benchMemberFormula(options).totalMembers }
}

/** 毫秒保留 3 位小数：基准数字不需要 `0.30000000000000004`。 */
function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * 基准结果缓存。
 *
 * 预设是确定性的（除 guid 外），统计与几何字节可以跨请求复用；缓存的是
 * **数字与字节**，不缓存文档——否则一个 `/api/bench/model?preset=huge`
 * 就会让进程一直持有几十 MB 的模型。几何缓存上限约 6.5 MB（四组合计）。
 */
const benchModelCache = new Map<BenchPresetId, { readonly payload: Record<string, unknown> }>()
interface BenchGeometryCacheEntry {
  readonly bytes: Uint8Array
  readonly memberCount: number
  readonly nodeCount: number
  readonly bbox: { readonly min: readonly number[]; readonly max: readonly number[] }
  readonly serverMs: number
}
const benchGeometryCache = new Map<BenchPresetId, BenchGeometryCacheEntry>()

/**
 * `GET /api/state` 的**在飞去重**：同 URL 的并发请求只构建一次（见
 * `src/in-flight.ts` 文件头）。打开一个工作区时宿主与视口会各拉一次同一个
 * `/api/state?workspace=`，并发窗口内共享一份结果；构建完成即删除。
 *
 * 串行重复请求由**响应缓存**兜住（键 = 工作区 + 工作台文档 revision，见
 * `src/state.ts` 的 `createStateResponseCache`）：文档没变时直接返回上一次构建
 * 好的响应对象，不再派生、也不再拼 10 万行构件表；编辑 / 撤销 / 换工作区都会
 * 换 revision，下一次请求必然重建（不会读到旧几何）。
 *
 * key 只含 `workspace`：本端点不读 `sections`（恒传 `{}`，与基线一致）。
 * 若以后加了 `sections` 查询参数，必须把它一起编进 key。
 *
 * 日志：每次真正构建打一行（含耗时与累计序号）。p69 验收靠它数"构建了几次"，
 * 也是现场排查"为什么打开慢"的第一条线索。
 */
const stateResponseCache = createStateResponseCache()
let stateBuildCount = 0
const stateResponses = createInFlight((workspaceId: string) => {
  const started = performance.now()
  // CPU 时间与墙钟一起记：本机常有其它重任务（loadavg 20+），墙钟会被调度延迟
  // 放大好几倍；只看墙钟会把"机器忙"误判成"代码慢"，两个数字放在一起才看得清。
  const cpuStarted = process.cpuUsage()
  const before = stateResponseCache.stats
  const payload = buildStateResponse(
    workspaceId,
    {
      workbench: host.ctx,
      session: documentSession,
      workspaceRoot: workspaceProjects,
    },
    stateResponseCache,
  )
  const cpu = process.cpuUsage(cpuStarted)
  const after = stateResponseCache.stats
  const hit = after.hits > before.hits
  stateBuildCount += 1
  console.log(
    `[bio-demo] /api/state 构建 #${stateBuildCount} workspace=${workspaceId} ` +
      `${hit ? '（revision 命中，未重新派生/拼表）' : ''}` +
      `${Math.round(performance.now() - started)} ms` +
      `（cpu ${Math.round((cpu.user + cpu.system) / 1000)} ms）`,
  )
  return payload
})

/**
 * `GET /api/struct/state` 的同样去重：快照构造要派生一次（9800 构件约 1–5 s）
 * 并把 1.5 MB 结果序列化。端点无查询参数，key 恒为一条。
 *
 * 派生走与 `/api/state` 共用的 revision 缓存（`workspaceId` + 工作台
 * `derivation()`）：同一版文档只算一次。语义不变：仍然每次请求返回**当前**
 * 文档/结果；只在并发窗口内共享同一份快照构造，构建完成即删除。
 */
function buildCurrentStructSnapshot() {
  // 派生走服务面的 `derivation()`（按 revision 缓存）：`buildStructSnapshot`
  // 在 revision 模式下默认就用它，这里只提供工作区 id 组缓存键。
  return buildStructSnapshot(host.ctx.structAnalysis, undefined, {
    workspaceId: documentSession.active?.workspaceId ?? '',
  })
}

/**
 * CSV 导出专用快照：组合是导出这一"按需使用"场景的一部分。
 *
 * 状态/求解响应只带工况；导出结果表时把当前组合临时物化后序列化，避免
 * 导出悄悄少掉组合。物化不写回工作台缓存，也不改变 `/api/struct/state`。
 */
function buildCurrentStructSnapshotForResultsCsv() {
  const snapshot = buildCurrentStructSnapshot()
  const service = host.ctx.structAnalysis
  if (
    snapshot.stale === true ||
    snapshot.run === undefined ||
    service === undefined ||
    typeof service.resultWithCombinations !== 'function'
  ) {
    return snapshot
  }
  try {
    const materialized = service.resultWithCombinations()
    return {
      ...snapshot,
      run: serializeAnalysisRun(
        { ...materialized, combinationsDeferred: false },
        readWorkbenchDocument(host.ctx),
      ),
    }
  } catch {
    return snapshot
  }
}
const structSnapshots = createInFlight(() => buildCurrentStructSnapshot())
/**
 * `/api/struct/state` 的响应对象缓存（单条目，状态见 `struct-state-cache.ts`）。
 *
 * 存量代码只在**同时到达**的请求间共享快照；打开工作区时几次请求是串行的，
 * 每次都重做整份快照。这里的键覆盖 revision / 结果 / 会话状态，且只在没有
 * 验算规格（无活表依赖）时缓存；状态一变就清掉。
 */
const structStateResponseCache = createStructStateResponseCache<object>()

/**
 * 当前验算输入（规格元数据 + 判据结果），供状态响应缓存的键比较。
 *
 * 这里与 `buildStructSnapshot` 采用同一套"何时能跑验算"的判定，避免前后
 * 口径不同：没有结果 / 结果过期时不调用 `runChecks`，其余错误则作为
 * `checksError` 进键（错误状态相同仍可复用，恢复后键会变化）。
 *
 * 每个状态请求会先算一次这里；缓存命中时这是唯一的验算成本，未命中时
 * `buildStructSnapshot` 会再算一次（及其结果用于 before/after 键比较）。
 */
function structStateChecksSnapshot(
  service: StructAnalysisService,
): StructStateChecksSnapshot {
  let checkSpecs: readonly unknown[] | undefined
  try {
    checkSpecs = serializeCheckSpecs(service.checkSpecs())
  } catch {
    checkSpecs = undefined
  }

  let rawRun: AnalysisRun | undefined
  try {
    rawRun = service.result()
  } catch {
    rawRun = undefined
  }
  let hasStagedRun = false
  try {
    hasStagedRun = service.stagedResult?.() !== undefined
  } catch {
    hasStagedRun = false
  }
  let checks: readonly unknown[] | undefined
  let checksError: string | null = null
  if (rawRun !== undefined || hasStagedRun) {
    let stale = true
    try {
      stale = service.stale === true
    } catch {
      stale = true
    }
    if (!stale) {
      try {
        checks = service.runChecks()
      } catch (error) {
        checksError = error instanceof Error ? error.message : String(error)
      }
    }
  }
  return { checkSpecs, checks, checksError }
}

/**
 * 当前打开的项目属于哪个根（不是磁盘项目 / 还没打开时 `undefined`）。
 *
 * 两根根目录管理要用它做保护：移除根会让项目从列表消失，改路径会把保存目标
 * 静默重定向——两者都应当在"当前正开着该项目"时被阻止。
 */
function activeProjectRootId(): string | undefined {
  const activeWorkspace = documentSession.active?.workspaceId
  if (activeWorkspace === undefined) return undefined
  try {
    return workspaceProjects.locate(activeWorkspace).rootId
  } catch {
    // 夹具 / 生成文档 / 旧 id 解析失败：与根变更无关。
    return undefined
  }
}

/**
 * 单个请求的处理（HTTP 帧 + 请求串联；判定与状态机在 `src/`）。
 *
 * 注意：**所有** `/api/*` 在进入具体路由前先过一次"服务是否可用"的兜底，
 * 否则切换期间（`active = null`）会有 handler 去访问已 dispose 的服务。
 */
const AUTO_UPDATE_CHECK_ENABLED = process.env['BIO_AUTO_UPDATE_CHECK'] !== '0'
const UPDATE_TARGET_DIR = process.env['BIO_UPDATE_TARGET_DIR']?.trim() || process.cwd()

const systemUpdater = new SystemUpdateController({
  packageName: '@building-in-one/bio',
  currentVersion: BIO_SERVER_VERSION,
  dataDir: DATA_DIR,
  targetDir: UPDATE_TARGET_DIR,
  defaultAutoCheck: AUTO_UPDATE_CHECK_ENABLED,
  desktopManaged: process.env['BIO_DESKTOP'] === '1',
  ...(process.env['NPM_REGISTRY']?.trim() ? { registry: process.env['NPM_REGISTRY'].trim() } : {}),
  isBusy: () => solveBackend.isRunning() || host.ctx.structAnalysis?.solving === true,
  hasUnsavedChanges: () =>
    documentSession.active !== undefined && documentSession.historyState().canUndo,
})

function cleanupRemovedPluginOverrides(ids: readonly (string | undefined)[]): void {
  const targets = new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))
  if (targets.size === 0) return
  let changed = false
  const nextProfiles: Record<string, readonly string[]> = {}
  for (const [pid, list] of Object.entries(pluginOverrides.profiles)) {
    const filtered = list.filter((id) => !targets.has(id))
    if (filtered.length !== list.length) changed = true
    if (filtered.length > 0) nextProfiles[pid] = filtered
  }
  if (!changed) return
  const nextOverrides: PluginOverrides = {
    version: pluginOverrides.version,
    profiles: nextProfiles,
  }
  try {
    writePluginOverrides(DATA_DIR, nextOverrides)
    pluginOverrides = nextOverrides
  } catch (error) {
    console.warn(
      `[bio-demo] 清理已卸载插件的开关记录失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

async function applyUserPluginChange(event: UserPluginAppliedEvent): Promise<UserPluginAppliedOutcome> {
  const previousUserPluginState = userPluginState
  refreshUserPluginState()
  if (event.action === 'remove') {
    cleanupRemovedPluginOverrides([event.removedId, event.plugin?.manifest.id])
  }
  const base = activeBaseProfile()
  if (base === undefined || switchController.active === null) {
    return { reload: false, restartRequired: true }
  }
  const filtered = applyOverrides(base, disabledIdsForProfile(pluginOverrides, base.id))
  let reconfig
  try {
    reconfig = await switchController.reconfigure(filtered.profile, { confirm: true })
  } finally {
    await pythonSandboxCoordinator.reconcile(switchController.active?.active.profile)
  }
  if (!reconfig.ok) {
    if (reconfig.status === 500) {
      userPluginState = previousUserPluginState
    }
    return { reload: false, restartRequired: true }
  }
  return { reload: true, restartRequired: false }
}

async function applyInstalledBundleChange(
  event: UserPluginAppliedEvent<DiscoveredBundle>,
): Promise<UserPluginAppliedOutcome> {
  // addon 的 extends 目标在卸载后从扫描结果里消失：刷新前先认出来，
  // 否则卸载扩展时无法判断它叠加的是不是当前激活的内置 base（ADR-0085）。
  const changedBundleBefore =
    event.plugin ??
    installedBundleState.bundles.find(
      (bundle) =>
        bundle.bundle.id === event.removedId ||
        bundle.packageName === event.removedId ||
        basename(bundle.rootDir) === event.removedId,
    )
  const addonTarget =
    changedBundleBefore?.bundle.extends === undefined
      ? undefined
      : typeof changedBundleBefore.bundle.extends === 'string'
        ? changedBundleBefore.bundle.extends
        : changedBundleBefore.bundle.extends.bundle
  refreshInstalledBundleState()
  const activeProfile = switchController.active?.active.profile
  if (activeProfile === undefined) {
    return { reload: false, restartRequired: false }
  }
  const changedId = event.removedId ?? event.plugin?.manifest.id
  if (event.action === 'remove' && changedId === activeProfile.id) {
    const candidates = allProfiles()
    const fallback =
      candidates.find((profile) => profile.id === DEFAULT_PROFILE_ID) ?? candidates[0]
    if (fallback === undefined) {
      // 前置检查应已拦住「无可回退 profile」；留作防御，不假装成功。
      return { reload: false, restartRequired: true }
    }
    const switched = await switchController.switchTo(fallback.id, { confirm: true })
    if (!switched.ok) {
      return { reload: false, restartRequired: true }
    }
    await pythonSandboxCoordinator.reconcile(switchController.active?.active.profile)
    return { reload: true, restartRequired: false }
  }
  // 内置 base 的扩展包安装 / 卸载不改变 base 配置的 id，但会改变它的
  // 叠加结果：同样需要 reconfigure，让卸载后立即恢复纯净 struct（ADR-0085）。
  if (
    (changedId !== undefined && changedId === activeProfile.id) ||
    addonTarget === activeProfile.id
  ) {
    const base = activeBaseProfile()
    if (base === undefined) return { reload: false, restartRequired: true }
    const prepared = prepareRuntimeProfile(base)
    let reconfig
    try {
      reconfig = await switchController.reconfigure(prepared, { confirm: true })
    } finally {
      await pythonSandboxCoordinator.reconcile(switchController.active?.active.profile)
    }
    return reconfig.ok ? { reload: true, restartRequired: false } : { reload: false, restartRequired: true }
  }
  return { reload: false, restartRequired: false }
}

/**
 * 安装包卸载前置检查：不允许把当前激活且唯一可用的安装包移除后清空全部配置。
 *
 * 目标可以是 bundle id、包名或安装目录名（`removeUserPlugin` 都接受），先归一化
 * 到安装包提供的配置 id 再判断；非激活安装包/存在回退配置的移除保持原行为。
 */
function bundleRemovalPrecheck(id: string): GuardFailure | undefined {
  refreshInstalledBundleState()
  const target = installedBundleState.bundles.find(
    (bundle) =>
      bundle.bundle.id === id ||
      bundle.packageName === id ||
      basename(bundle.rootDir) === id,
  )
  const evaluation = evaluateBundleRemoval({
    activeProfileId: switchController.active?.active.profile.id,
    removingProfileId: target?.bundle.id ?? id,
    builtInProfileIds: runnableBuiltInProfiles.map((profile) => profile.id),
    installedProfileIds: installedBundleState.profiles.map((profile) => profile.id),
  })
  if (evaluation.ok) return undefined
  return {
    ok: false,
    status: 409,
    code: evaluation.code,
    message: evaluation.message,
  }
}

const userPluginController = new UserPluginManagerController({
  pluginsDir: userPluginState.pluginsDir,
  ...(process.env['NPM_REGISTRY']?.trim() ? { registry: process.env['NPM_REGISTRY'].trim() } : {}),
  isBusy: () =>
    solveBackend.isRunning() ||
    currentStructAnalysis()?.solving === true ||
    requestActivity.hasActiveMutations(),
  hasUnsavedChanges: () =>
    documentSession.active !== undefined && documentSession.historyState().canUndo,
  onApplied: (event) => applyUserPluginChange(event),
})

const userBundleController = new UserPluginManagerController<DiscoveredBundle>({
  pluginsDir: installedBundleState.bundlesDir,
  ...(process.env['NPM_REGISTRY']?.trim() ? { registry: process.env['NPM_REGISTRY'].trim() } : {}),
  scanFn: (bundlesDir) => {
    const state = loadInstalledBundles({
      bundlesDir,
      extraPluginRoots: [HERE],
      builtInProfileIds: BUILTIN_PROFILE_IDS,
      builtInBases: builtInBaseBundles,
      bioVersion: BIO_SERVER_VERSION,
    })
    return {
      pluginsDir: state.bundlesDir,
      exists: state.exists,
      plugins: state.bundles,
      errors: state.errors,
    }
  },
  isBusy: () =>
    solveBackend.isRunning() ||
    currentStructAnalysis()?.solving === true ||
    requestActivity.hasActiveMutations(),
  hasUnsavedChanges: () =>
    documentSession.active !== undefined && documentSession.historyState().canUndo,
  precheckRemove: (id) => bundleRemovalPrecheck(id),
  onApplied: (event) => applyInstalledBundleChange(event),
})

const allowLocalCatalogHttp =
  process.env['BIO_CATALOG_ALLOW_LOCAL_HTTP'] === '1' ||
  process.env['BIO_CATALOG_ALLOW_LOCAL_HTTP'] === 'true'

const pluginCatalogClient = new PluginCatalogClient({
  ...(process.env['BIO_PLUGIN_CATALOG_URL']?.trim()
    ? { defaultUrl: process.env['BIO_PLUGIN_CATALOG_URL'].trim() }
    : {}),
  allowLocalHttp: allowLocalCatalogHttp,
})

const bundleCatalogClient = new BundleCatalogClient({
  ...(process.env['BIO_BUNDLE_CATALOG_URL']?.trim()
    ? { defaultUrl: process.env['BIO_BUNDLE_CATALOG_URL'].trim() }
    : {}),
  allowLocalHttp: allowLocalCatalogHttp,
})

type StructToolsFactory = (deps: {
  readonly analysis: StructAnalysisService
}) => readonly ToolDescriptor[]

/**
 * 动态按需加载 `@building-in-one/bio-plugin-struct-tools` 并构造 `struct.run` 工具描述。
 *
 * 该包属于结构基础包（在 `examples/bio-demo-web/package.json` 里是 `devDependencies`），
 * 不能在 `server.ts` 顶层静态导入——否则桌面端（`pnpm deploy --prod`）与独立 npm
 * 安装的 `@building-in-one/bio-server` 在未安装结构基础包时启动即抛 `ERR_MODULE_NOT_FOUND`。
 *
 * 解析顺序：优先使用当前激活配置中 `bio-plugin-struct-tools` 清单项的 `entry`
 * （用户从 `~/.bio/bundles/` 安装的结构基础包已将其解析为 `file://` URL），再退回按包名在
 * 宿主根目录下解析（monorepo 开发环境）。
 */
async function resolveStructRunToolDescriptor(
  run: AnalysisRun,
  service: StructAnalysisService,
): Promise<ToolDescriptor | undefined> {
  const activeProfile = switchController.active?.active.profile
  const manifest =
    activeProfile === undefined
      ? undefined
      : composeProfile(activeProfile).manifests.find(
          (plugin) => plugin.id === 'bio-plugin-struct-tools',
        )
  const entry = manifest?.entry ?? '@building-in-one/bio-plugin-struct-tools'
  let specifier: string
  try {
    specifier = resolvePluginEntry(entry, HERE)
  } catch {
    return undefined
  }
  const importTarget = specifier.startsWith('file:')
    ? specifier
    : isAbsolute(specifier)
      ? pathToFileURL(specifier).href
      : specifier
  try {
    const loaded = (await import(importTarget)) as {
      readonly structTools?: StructToolsFactory
    }
    if (typeof loaded.structTools !== 'function') return undefined
    return loaded
      .structTools({ analysis: solveToolAnalysisView(service, run) })
      .find((candidate) => candidate.name === 'struct.run')
  } catch {
    return undefined
  }
}

async function handleRequest(
  request: import('node:http').IncomingMessage,
  response: import('node:http').ServerResponse,
): Promise<void> {
  // 大 JSON 响应的 gzip 依据（见 `json()` 与 `src/http-reply.ts`）。必须在任何
  // `await` 之前登记：之后事件循环可能切到别的请求，模块级变量不再可信。
  responseAcceptEncodings.set(response, request.headers['accept-encoding'])
  // URL 构造也放在 try 里：畸形 Host（DNS rebinding 的第一跳）或坏 URL 不能
  // 抛到 createServer 的回调之外变成未处理拒绝。
  let url: URL
  try {
    url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)
  } catch {
    json(response, 400, {
      error: { code: 'invalid-request-url', message: '请求 URL / Host 不合法。' },
    })
    return
  }

  if (headlessPolicy.enabled) {
    const blockedRoute = classifyHeadlessBlockedRoute(url.pathname)
    if (blockedRoute !== null) {
      json(response, blockedRoute.status, {
        error: { code: blockedRoute.code, message: blockedRoute.message },
      })
      return
    }
    const auth = checkHeadlessBearerAuth(
      { method: request.method, pathname: url.pathname, headers: request.headers },
      headlessPolicy,
    )
    if (!auth.ok) {
      response.setHeader('www-authenticate', 'Bearer realm="bio-headless"')
      json(response, auth.status, {
        error: { code: auth.code, message: auth.message },
      })
      return
    }
  }

  // 本地变更接口的来源守卫：Host / Origin / Sec-Fetch-Site / Content-Type。
  // 只对回环绑定生效；headless 绑定非回环地址时已由上面的强制 Bearer Token 鉴权保护。
  if (!headlessPolicy.enabled || isLoopbackBindHost(headlessPolicy.host)) {
    const localGuard = checkLocalMutationRequest({
      method: request.method,
      pathname: url.pathname,
      headers: request.headers,
    })
    if (!localGuard.ok) {
      json(response, localGuard.status, {
        error: { code: localGuard.code, message: localGuard.message },
      })
      return
    }
  }

  const currentToolGatewayOptions = () => ({
    allowAgentSolve: headlessPolicy.allowSolve || allowAgentSolveFromEnv(),
    confirmPolicy: headlessPolicy.confirmPolicy,
    headless: headlessPolicy.enabled,
    pythonSandboxEnabled: headlessPolicy.enabled && currentPythonSandbox() !== undefined,
  })

  try {
    // ── 健康检查与系统更新端点（供 CLI / 桌面端 / 设置页调用）────
    if (url.pathname === '/api/health') {
      // `ok` / `version` / `profile` 保持原样；`caches` 是本轮新增的诊断字段
      // （派生 / 校验缓存计数），老客户端忽略即可。未装配结构工作台时校验统计
      // 按零返回（形状稳定，见 src/health.ts）。
      json(
        response,
        200,
        buildHealthResponse({
          version: BIO_SERVER_VERSION,
          profile: activeBaseProfile()?.id ?? null,
          derivation: defaultDerivationResultCache.stats,
          validation: currentStructAnalysis()?.validationCacheStats?.(),
          ...(headlessPolicy.enabled
            ? { headlessPolicy: publicHeadlessPolicySummary(headlessPolicy) }
            : {}),
        }),
      )
      return
    }

    // ── 多会话隔离管理端点（ADR-0078 M3：/api/sessions）────
    if (url.pathname === '/api/sessions') {
      if (request.method === 'GET') {
        json(response, 200, {
          ok: true,
          activeSessionId: headlessSessionManager.activeSessionId,
          sessions: headlessSessionManager.list(captureActiveSessionSnapshot()),
        })
        return
      }
      if (request.method === 'POST') {
        const raw = await readBody(request)
        let payload: unknown = {}
        try {
          payload = raw.trim() === '' ? {} : JSON.parse(raw)
        } catch {
          json(response, 400, {
            error: { code: 'invalid-json', message: '请求体不是合法 JSON。', field: 'body' },
          })
          return
        }
        if (!isRecord(payload)) {
          json(response, 400, {
            error: { code: 'invalid-parameter', message: '请求体必须是 JSON 对象。', field: 'body' },
          })
          return
        }
        const created = headlessSessionManager.create({
          ...(typeof payload['id'] === 'string' ? { id: payload['id'] } : {}),
          ...(typeof payload['label'] === 'string' ? { label: payload['label'] } : {}),
        })
        if (!created.ok) {
          json(response, created.status, {
            error: { code: created.code, message: created.message },
          })
          return
        }
        json(response, 201, { ok: true, session: created.session })
        return
      }
      json(response, 405, {
        error: { code: 'method-not-allowed', message: '/api/sessions 只接受 GET / POST。', field: 'method' },
      })
      return
    }

    if (url.pathname.startsWith('/api/sessions/')) {
      const targetSessionId = decodeURIComponent(url.pathname.slice('/api/sessions/'.length))
      if (request.method === 'GET') {
        const found = headlessSessionManager.get(targetSessionId, captureActiveSessionSnapshot())
        if (found === undefined) {
          json(response, 404, {
            error: { code: 'session-not-found', message: `会话不存在：${targetSessionId}。` },
          })
          return
        }
        json(response, 200, { ok: true, session: found })
        return
      }
      if (request.method === 'DELETE') {
        const removed = headlessSessionManager.delete(targetSessionId, sessionSwapHooks)
        if (!removed.ok) {
          json(response, removed.status, {
            error: { code: removed.code, message: removed.message },
          })
          return
        }
        json(response, 200, {
          ok: true,
          deletedId: removed.deletedId,
          activeSessionId: removed.activeSessionId,
        })
        return
      }
      json(response, 405, {
        error: { code: 'method-not-allowed', message: '/api/sessions/:id 只接受 GET / DELETE。', field: 'method' },
      })
      return
    }

    // ── 异步长任务只读查询与取消端点（ADR-0078 M3：不阻塞求解中轮询与中止）────
    if (url.pathname === '/api/jobs' && request.method === 'GET') {
      const statusParam = url.searchParams.get('status')?.trim()
      const allowedStatuses = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled'])
      if (statusParam && !allowedStatuses.has(statusParam)) {
        json(response, 400, {
          error: {
            code: 'invalid-parameter',
            message: `非法 status 过滤值：${statusParam}（允许：queued | running | succeeded | failed | cancelled）。`,
            field: 'status',
          },
        })
        return
      }
      const sessionFilter = url.searchParams.get('sessionId')?.trim() || undefined
      json(response, 200, {
        ok: true,
        jobs: headlessJobManager.list({
          ...(statusParam ? { status: statusParam as HeadlessJobStatus } : {}),
          ...(sessionFilter ? { sessionId: sessionFilter } : {}),
        }),
      })
      return
    }

    if (url.pathname.startsWith('/api/jobs/')) {
      const rest = url.pathname.slice('/api/jobs/'.length)
      if (rest.endsWith('/cancel')) {
        if (request.method !== 'POST') {
          json(response, 405, {
            error: { code: 'method-not-allowed', message: '/api/jobs/:id/cancel 只接受 POST。', field: 'method' },
          })
          return
        }
        const jobId = decodeURIComponent(rest.slice(0, -'/cancel'.length))
        const raw = await readBody(request)
        let reason: string | undefined
        if (raw.trim() !== '') {
          try {
            const parsed = JSON.parse(raw) as unknown
            if (isRecord(parsed) && typeof parsed['reason'] === 'string' && parsed['reason'].trim() !== '') {
              reason = parsed['reason'].trim()
            }
          } catch {
            // 取消理由可省略；坏 JSON 不阻断取消意图
          }
        }
        const cancelled = await headlessJobManager.cancel(jobId, reason)
        if (!cancelled.ok) {
          json(response, cancelled.status, {
            error: { code: cancelled.code, message: cancelled.message },
            ...(cancelled.job !== undefined ? { job: cancelled.job } : {}),
          })
          return
        }
        json(response, 200, { ok: true, job: cancelled.job })
        return
      }
      if (request.method === 'GET') {
        const jobId = decodeURIComponent(rest)
        const job = headlessJobManager.get(jobId)
        if (job === undefined) {
          json(response, 404, {
            error: { code: 'job-not-found', message: `任务不存在：${jobId}。` },
          })
          return
        }
        json(response, 200, { ok: true, job })
        return
      }
      json(response, 405, {
        error: { code: 'method-not-allowed', message: '/api/jobs/:id 只接受 GET（取消请用 POST /api/jobs/:id/cancel）。', field: 'method' },
      })
      return
    }

    // ── 请求级会话激活（X-Bio-Session-Id；缺省走 default，与既有单会话完全兼容）────
    if (url.pathname.startsWith('/api/')) {
      const parsedSession = resolveRequestSessionId(request.headers)
      if (!parsedSession.ok) {
        json(response, parsedSession.status, {
          error: { code: parsedSession.code, message: parsedSession.message },
        })
        return
      }
      const activated = headlessSessionManager.activate(parsedSession.sessionId, sessionSwapHooks)
      if (!activated.ok) {
        json(response, activated.status, {
          error: { code: activated.code, message: activated.message },
        })
        return
      }
      if (headlessPolicy.enabled || request.headers[SESSION_ID_HEADER] !== undefined) {
        response.setHeader(SESSION_ID_HEADER, activated.sessionId)
      }
    }

    // ── 异步长任务提交端点（ADR-0078 M3：POST /api/jobs，返回 202 Accepted）────
    if (url.pathname === '/api/jobs') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: '/api/jobs 只接受 GET / POST。', field: 'method' },
        })
        return
      }
      const raw = await readBody(request)
      let payload: unknown
      try {
        payload = raw.trim() === '' ? {} : JSON.parse(raw)
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON。', field: 'body' },
        })
        return
      }
      if (!isRecord(payload)) {
        json(response, 400, {
          error: { code: 'invalid-parameter', message: '请求体必须是 JSON 对象。', field: 'body' },
        })
        return
      }
      const kind = payload['kind']
      const activeSessionId = headlessSessionManager.activeSessionId

      if (kind === 'solve') {
        if (!capabilities.structAnalysis) {
          json(response, 503, {
            error: {
              code: 'struct-analysis-unavailable',
              message: `当前配置（${profileId}）没有装配结构工作台，无法提交求解任务。`,
            },
          })
          return
        }
        if (respondSolveInProgress(response, '提交异步求解任务')) return
        let prepared: PreparedSolveRequest
        try {
          prepared = prepareSolveRequest(
            host.ctx.structAnalysis,
            solveRequestOfPayload(payload as {
              workspace?: string
              sections?: Record<string, string>
              document?: unknown
              mode?: unknown
              caseName?: unknown
              caseNames?: unknown
            }),
            { session: documentSession, workspaceRoot: workspaceProjects },
          )
          openSolveDocument(host.ctx.structAnalysis, prepared, documentSession)
        } catch (error) {
          respondBackendSolveError(response, error)
          return
        }
        const job = headlessJobManager.submit({
          kind: 'solve',
          sessionId: activeSessionId,
          label:
            prepared.caseName !== undefined
              ? `solve:${prepared.caseName}`
              : prepared.caseNames !== undefined
                ? `solve:所选 ${prepared.caseNames.length} 个工况`
                : 'solve',
          run: async (ctx) => {
            const solveJob = startBackendSolve(prepared)
            ctx.onCancel(async (reason) => {
              await solveJob.cancel(reason)
            })
            const run = await solveJob.promise
            lastSolvedProvenance = run.result.provenance
            const adopted = host.ctx.structAnalysis.adoptRun(run)
            await resultPersistence.persistSolvedRun(host.ctx.structAnalysis, adopted)
            return solveResponseOf(prepared, adopted)
          },
        })
        response.setHeader('location', `/api/jobs/${encodeURIComponent(job.id)}`)
        json(response, 202, { ok: true, job })
        return
      }

      if (kind === 'tool') {
        const gatewayOptions = currentToolGatewayOptions()
        const resolved = resolveToolCall(
          payload,
          host.bio.tools.list(),
          capabilities,
          gatewayOptions,
        )
        if (!resolved.ok) {
          json(response, resolved.status, {
            error: {
              code: resolved.code,
              message: resolved.message,
              ...(resolved.field === undefined ? {} : { field: resolved.field }),
            },
          })
          return
        }
        if (
          resolved.name.startsWith('struct.') &&
          resolved.tool.impact !== 'read' &&
          respondSolveInProgress(response, `异步执行工具 ${resolved.name}`)
        ) {
          return
        }
        const transientSelection =
          resolved.name.startsWith('python.') && payload['selection'] !== undefined
            ? payload['selection']
            : undefined
        const job = headlessJobManager.submit({
          kind: 'tool',
          sessionId: activeSessionId,
          label: resolved.name,
          run: async (ctx) => {
            const agentSolve = await handleAgentSolveToolCall({
              allowAgentSolve: gatewayOptions.allowAgentSolve,
              name: resolved.name,
              args: resolved.args,
              parameters: resolved.tool.parameters,
              service: host.ctx.structAnalysis,
              isSolving: () =>
                solveBackend.isRunning() || host.ctx.structAnalysis.solving === true,
              prepare: (document, caseName) =>
                prepareSolveRequest(host.ctx.structAnalysis, {
                  document,
                  ...(caseName === undefined ? {} : { caseName }),
                }),
              start: (prepared) => startBackendSolve(prepared),
              persist: (run) =>
                resultPersistence.persistSolvedRun(host.ctx.structAnalysis, run),
              onRun: (run) => {
                lastSolvedProvenance = run.result.provenance
              },
              onJob: (solveJob) => {
                ctx.onCancel(async (reason) => {
                  await solveJob.cancel(reason)
                })
              },
              solveToolDescriptor: (run, service) =>
                resolveStructRunToolDescriptor(run, service),
              callId: `async-job-${ctx.jobId}`,
            })
            if (agentSolve.handled) {
              return agentSolve.body
            }
            const exec = () =>
              runTool(resolved.tool, resolved.args, {
                callId: `async-job-${ctx.jobId}`,
                caller: 'agent',
                confirmed: resolved.confirmed,
              })
            const outcome =
              transientSelection !== undefined
                ? await runWithPythonSelection(transientSelection, exec)
                : await exec()
            return toGatewayResponse(resolved.name, outcome)
          },
        })
        response.setHeader('location', `/api/jobs/${encodeURIComponent(job.id)}`)
        json(response, 202, { ok: true, job })
        return
      }

      json(response, 400, {
        error: {
          code: 'invalid-job-kind',
          message: 'POST /api/jobs 必须指定 kind: "solve" 或 "tool"。',
          field: 'kind',
        },
      })
      return
    }

    if (url.pathname === '/api/system/update') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: '/api/system/update 只接受 GET。' },
        })
        return
      }
      const status = await systemUpdater.getStatus(false)
      json(response, 200, status)
      return
    }

    if (url.pathname === '/api/system/update/check') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: '/api/system/update/check 只接受 POST。' },
        })
        return
      }
      const status = await systemUpdater.getStatus(true)
      json(response, 200, status)
      return
    }

    if (url.pathname === '/api/system/update/preferences') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/system/update/preferences 只接受 POST。',
          },
        })
        return
      }
      const raw = await readBody(request)
      let body: Record<string, unknown>
      try {
        body = (raw.trim() === '' ? {} : JSON.parse(raw)) as Record<string, unknown>
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON。' },
        })
        return
      }
      if (typeof body['autoCheckEnabled'] !== 'boolean') {
        json(response, 400, {
          error: {
            code: 'invalid-parameter',
            message: 'autoCheckEnabled 必须是布尔值。',
            field: 'autoCheckEnabled',
          },
        })
        return
      }
      const status = await systemUpdater.setAutoCheck(body['autoCheckEnabled'])
      json(response, 200, status)
      return
    }

    if (url.pathname === '/api/system/update/apply') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: '/api/system/update/apply 只接受 POST。' },
        })
        return
      }
      const raw = await readBody(request)
      let body: Record<string, unknown>
      try {
        body = (raw.trim() === '' ? {} : JSON.parse(raw)) as Record<string, unknown>
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON。' },
        })
        return
      }
      const rawPackages = Array.isArray(body['packages']) ? body['packages'] : undefined
      const packages: PackageUpdateSpec[] | undefined = rawPackages
        ?.filter(
          (item): item is Record<string, unknown> =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as Record<string, unknown>)['name'] === 'string' &&
            typeof (item as Record<string, unknown>)['version'] === 'string',
        )
        .map((item) => ({ name: String(item['name']), version: String(item['version']) }))
      const confirm = body['confirm'] === true

      const precheck = systemUpdater.validateApply({
        ...(packages !== undefined ? { packages } : {}),
        confirm,
      })
      if (!precheck.ok) {
        json(response, precheck.status, {
          error: { code: precheck.code, message: precheck.message },
        })
        return
      }

      // 通过前置守卫后进入 SSE 进度流，实时推送 backup / install / rollback / done 事件。
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      const sendEvent = (event: string, data: unknown): void => {
        if (response.writableEnded || response.destroyed) return
        response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }
      sendEvent('progress', { stage: 'start', detail: '已通过前置检查，准备执行更新…' })
      const attempt = await systemUpdater.apply({
        packages: precheck.packages,
        confirm,
        onProgress: (stage, detail) => sendEvent('progress', { stage, detail }),
      })
      if (!attempt.ok) {
        sendEvent('error', { code: attempt.code, message: attempt.message })
      } else {
        sendEvent('result', attempt.result)
      }
      if (!response.writableEnded) response.end()
      return
    }

    if (url.pathname === '/api/system/update/rollback') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/system/update/rollback 只接受 POST。',
          },
        })
        return
      }
      const attempt = systemUpdater.rollback()
      if (!attempt.ok) {
        json(response, attempt.status, {
          error: { code: attempt.code, message: attempt.message },
        })
        return
      }
      json(response, 200, {
        ok: attempt.rolledBack,
        rolledBack: attempt.rolledBack,
        message: attempt.message,
      })
      return
    }

    if (url.pathname === '/api/system/update/restart') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: '/api/system/update/restart 只接受 POST。' },
        })
        return
      }
      json(response, 202, { ok: true, restarting: true, exitCode: RESTART_EXIT_CODE })
      setTimeout(() => {
        // 统一走 shutdown() 释放 SSE、在途求解与原生 sidecar；3 秒兜底防长连接阻塞重启。
        const forceExit = setTimeout(() => process.exit(RESTART_EXIT_CODE), 3000)
        forceExit.unref()
        shutdown()
        server.once('close', () => process.exit(RESTART_EXIT_CODE))
      }, 100)
      return
    }

    // ── 配置切换（必须放在通用 503 兜底之前）────────────────
    //
    // 切换端点自己会制造 `profile-switching` 状态；若它也被兜底拦住，第二次
    // 切换就只能得到笼统 503，而不是可判定的 409。
    if (url.pathname === '/api/profile/switch') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/profile/switch 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      if (headlessPolicy.enabled && !headlessPolicy.allowProfileSwitch) {
        json(response, 403, {
          error: {
            code: 'headless-profile-switch-disabled',
            message:
              '当前 Headless 实例已禁用运行时配置切换（--no-profile-switch / BIO_HEADLESS_ALLOW_PROFILE_SWITCH=0）。',
          },
        })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: {
            code: 'invalid-json',
            message: '请求体不是合法 JSON；需要 {"profileId":"…","confirm":true}。',
            field: 'body',
          },
        })
        return
      }
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        json(response, 400, {
          error: {
            code: 'profile-switch-invalid',
            message: '请求体必须是 JSON 对象：{"profileId":"…","confirm":true}。',
            field: 'body',
          },
        })
        return
      }
      const fields = payload as { readonly profileId?: unknown; readonly confirm?: unknown }
      if (typeof fields.profileId !== 'string' || fields.profileId === '') {
        json(response, 400, {
          error: {
            code: 'profile-switch-invalid',
            message:
              `缺少 profileId；需要 {"profileId":"${switchController
                .availableProfiles()
                .map((profile) => profile.id)
                .join('|')}","confirm":true}。` +
              'confirm 只在当前有打开文档时必需。',
            field: 'profileId',
          },
        })
        return
      }
      let result
      try {
        result = await switchController.switchTo(fields.profileId, {
          ...(fields.confirm === true ? { confirm: true } : {}),
        })
      } finally {
        await pythonSandboxCoordinator.reconcile(switchController.active?.active.profile)
      }
      if (headlessPolicy.enabled && result.status === 200 && isRecord(result.body)) {
        const nextTools = listServerTools(
          host.bio.tools.list(),
          capabilities,
          currentToolGatewayOptions(),
        )
        json(response, result.status, {
          ...result.body,
          toolCount: nextTools.length,
          hint: '配置已切换，请重新调用 GET /api/tools 获取当前配置可用工具表。',
        })
        return
      }
      json(response, result.status, result.body)
      return
    }

    // ── 切换中 / 彻底失败：所有 /api/* 一律 503 ────────────────
    //
    // 覆盖范围包括 `/api/profile`（此时返回的是"正在切换"而不是旧配置，
    // 客户端不会拿半旧状态继续装配）与所有专业端点。只有静态文件不受影响，
    // 因为旧页面可能正在加载新页面所需的 JS。
    if (url.pathname.startsWith('/api/')) {
      const fallback = profileUnavailableResponse(switchController.unavailableReason())
      if (fallback !== null) {
        json(response, fallback.status, fallback.body)
        return
      }
    }

    // ── API ──────────────────────────────────────────────────

    /* ────────────────── 统一文件 IO 能力（M0） ────────────────── */

    /*
     * `GET /api/file-io`：客户端据此决定「本机路径」入口是否出现。
     *
     * 只回显**允许根**（启动时 realpath 过的目录），不回传任何其它服务端
     * 信息；Web 部署默认 `localFiles=false`。能力是启动时的常量，不做缓存头
     * 之外的优化——`cache-control: no-store` 由 `json()` 统一设置。
     */
    if (url.pathname === '/api/file-io') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/file-io 只接受 GET。',
            field: 'method',
          },
        })
        return
      }
      json(response, 200, { ok: true, capabilities: fileIoCapabilities })
      return
    }

    /**
     * M3：最近文件失效校验。
     *
     * 客户端把 localStorage 里的路径批量发来，这里按与打开相同的安全规则
     * （能力 / `..` / 绝对路径 / `realpath` / roots / 普通文件 / 上限）逐条
     * stat，**不读文件内容**。单条失效不影响其它路径；客户端据此显示
     * “失效”并一键清除。没有本机文件能力时也会逐条给出
     * `local-files-unavailable`，而不是让整张最近列表空掉。
     */
    if (url.pathname === '/api/file-io/check-paths') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/file-io/check-paths 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body.trim() === '' ? undefined : JSON.parse(body)
      } catch {
        json(response, 400, {
          error: {
            code: 'file-source-invalid',
            message: '请求体不是合法 JSON；需要 {"paths":["绝对路径", ...]}。',
            field: 'body',
          },
        })
        return
      }
      const paths =
        payload !== null && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as { readonly paths?: unknown }).paths
          : undefined
      if (
        !Array.isArray(paths) ||
        paths.length > 200 ||
        paths.some((item) => typeof item !== 'string') ||
        paths.some((item) => (item as string).length > 4096)
      ) {
        json(response, 400, {
          error: {
            code: 'file-source-invalid',
            message: 'paths 必须是字符串数组（最多 200 条、单条最多 4096 字符）。',
            field: 'paths',
          },
        })
        return
      }
      const results = await Promise.all(
        (paths as readonly string[]).map((item) =>
          checkLocalFilePath(item, { capabilities: fileIoCapabilities }),
        ),
      )
      json(response, 200, { ok: true, results })
      return
    }

    /* ────────────────── 插件管理（P154） ────────────────── */

    /*
     * 插件开关 = **当前配置的实例数据**，不是"安装/卸载插件"：
     *  - 只能启用/禁用 `profiles.ts` 里已有的条目；
     *  - 变更立即 dispose/apply 当前配置的过滤版本，成功响应 `reload:true`，
     *    由客户端整页重载（与切换配置同一条"整页重载丢弃旧界面"的保证）；
     *  - 禁用集合按配置 id 持久化到 `DATA_DIR/plugin-overrides.json`。
     *
     * 两个端点都在通用 503 兜底**之后**：切换/重建期间 active=null，连
     * 插件表都不该被读到（旧能力可能正在销毁）。
     */

    if (url.pathname === '/api/plugins') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/plugins 只接受 GET；启用/禁用用 POST /api/plugins/toggle。',
            field: 'method',
          },
        })
        return
      }
      const environment = switchController.active
      if (environment === null) {
        json(response, 503, {
          error: {
            code: 'profile-unavailable',
            message: '当前没有可用的配置；插件清单不可用，请重启演示服务。',
          },
        })
        return
      }
      const base = activeBaseProfile()
      if (base === undefined) {
        json(response, 500, {
          error: {
            code: 'plugin-profile-unknown',
            message: `当前激活配置（${environment.active.profile.id}）不在内置清单里，无法列出插件。`,
          },
        })
        return
      }
      json(response, 200, pluginManagerPayload(base, environment))
      return
    }

    if (url.pathname === '/api/plugins/catalog') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/plugins/catalog 只接受 GET。',
            field: 'method',
          },
        })
        return
      }
      const catalogUrl = url.searchParams.get('url') ?? undefined
      if (catalogUrl !== undefined && catalogUrl.trim() !== '') {
        const catalogGuard = checkCatalogUrlRequest({
          headers: request.headers,
          enforceLoopbackHost: !headlessPolicy.enabled || isLoopbackBindHost(headlessPolicy.host),
        })
        if (!catalogGuard.ok) {
          json(response, catalogGuard.status, {
            error: { code: catalogGuard.code, message: catalogGuard.message },
          })
          return
        }
      }
      const forceRefresh = url.searchParams.get('refresh') === '1'
      const catalog = await pluginCatalogClient.fetchCatalog({
        ...(catalogUrl !== undefined && catalogUrl.trim() !== '' ? { url: catalogUrl } : {}),
        forceRefresh,
      })

      const installedById = new Map<
        string,
        {
          readonly source: 'builtin' | 'user-package' | 'user-dropin'
          readonly version?: string
          readonly enabled: boolean
        }
      >()
      const environment = switchController.active
      const base = activeBaseProfile()
      if (environment !== null && base !== undefined) {
        const snapshot = pluginManagerPayload(base, environment)
        for (const item of snapshot.plugins) {
          installedById.set(item.id, {
            source: item.source === 'user' ? (item.pluginSource ?? 'user-package') : 'builtin',
            ...(item.version !== undefined ? { version: item.version } : {}),
            enabled: item.enabled,
          })
        }
      }

      json(response, 200, {
        ...catalog,
        plugins: catalog.plugins.map((entry) => {
          const match = installedById.get(entry.id)
          return {
            ...entry,
            installed: match !== undefined,
            ...(match !== undefined
              ? {
                  installedSource: match.source,
                  ...(match.version !== undefined ? { installedVersion: match.version } : {}),
                  enabled: match.enabled,
                }
              : {}),
          }
        }),
      })
      return
    }

    if (url.pathname === '/api/plugins/toggle') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message:
              '/api/plugins/toggle 只接受 POST（请求体 {"id":"…","enabled":true,"confirm":true}）。',
            field: 'method',
          },
        })
        return
      }
      const environment = switchController.active
      if (environment === null) {
        json(response, 503, {
          error: {
            code: 'profile-unavailable',
            message: '当前没有可用的配置；插件开关不可用，请重启演示服务。',
          },
        })
        return
      }
      const base = activeBaseProfile()
      if (base === undefined) {
        json(response, 500, {
          error: {
            code: 'plugin-profile-unknown',
            message: `当前激活配置（${environment.active.profile.id}）不在内置清单里，无法管理插件。`,
          },
        })
        return
      }

      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: {
            code: 'invalid-json',
            message:
              '请求体不是合法 JSON；需要 {"id":"bio-plugin-ai","enabled":false,"confirm":true}。',
            field: 'body',
          },
        })
        return
      }
      if (!isRecord(payload)) {
        json(response, 400, {
          error: {
            code: 'plugin-toggle-invalid',
            message: '请求体必须是 JSON 对象：{"id":"…","enabled":true,"confirm":true}。',
            field: 'body',
          },
        })
        return
      }
      const fields = payload as {
        readonly id?: unknown
        readonly enabled?: unknown
        readonly confirm?: unknown
      }
      if (typeof fields.id !== 'string' || fields.id === '') {
        json(response, 400, {
          error: {
            code: 'plugin-toggle-invalid',
            message: '缺少 id；需要 {"id":"…","enabled":true,"confirm":true}。',
            field: 'id',
          },
        })
        return
      }
      if (typeof fields.enabled !== 'boolean') {
        json(response, 400, {
          error: {
            code: 'plugin-toggle-invalid',
            message: '缺少 enabled（布尔）；true=启用，false=禁用。',
            field: 'enabled',
          },
        })
        return
      }
      const id = fields.id
      const wantsEnabled = fields.enabled
      if (!profilePluginIds(base).includes(id)) {
        json(response, 400, {
          error: {
            code: 'plugin-unknown',
            message:
              `当前配置「${base.name}」没有插件「${id}」；` +
              `可用：${profilePluginIds(base).join(' / ')}。`,
            field: 'id',
          },
        })
        return
      }

      const currentDisabled = disabledIdsForProfile(pluginOverrides, base.id)
      const noChange = () => ({
        ...pluginManagerPayload(base, environment),
        reload: false,
        unchanged: true,
        dependents: [] as const,
      })
      // 幂等：状态已经是目标值就不重建运行时（避免重复点/重放请求导致无意义整页重载）。
      if (wantsEnabled === !currentDisabled.includes(id)) {
        json(response, 200, noChange())
        return
      }

      let newDisabled: readonly string[]
      let dependents: { readonly id: string; readonly name: string }[] = []
      if (wantsEnabled) {
        const conflicts = enableConflicts(base, currentDisabled, id)
        if (conflicts.length > 0) {
          json(response, 409, {
            error: {
              code: 'plugin-toggle-needs-dependency',
              message:
                `启用「${pluginName(base, id)}」（${id}）前必须先启用它依赖的插件：` +
                `${conflicts.map((item) => `${item.name}（${item.id}）`).join('、')}。` +
                '按依赖顺序逐个启用后重试。',
              field: 'id',
            },
          })
          return
        }
        newDisabled = currentDisabled.filter((candidate) => candidate !== id)
      } else {
        const cascade = cascadeDisable(base, currentDisabled, id)
        if (!cascade.ok) {
          json(response, cascade.code === 'plugin-unknown' ? 400 : 409, {
            error: {
              code: cascade.code === 'last-plugin' ? 'plugin-last-enabled' : 'plugin-unknown',
              message: cascade.message,
              ...(cascade.code === 'plugin-unknown' ? { field: 'id' } : {}),
            },
          })
          return
        }
        newDisabled = cascade.disabled
        dependents = [...cascade.dependents]
        if (documentSession.active !== undefined && fields.confirm !== true) {
          const dependentText =
            dependents.length === 0
              ? ''
              : `会同时禁用依赖它的插件：${dependents
                  .map((item) => `${item.name}（${item.id}）`)
                  .join('、')}。`
          json(response, 409, {
            error: {
              code: 'plugin-toggle-needs-confirm',
              message:
                `禁用「${pluginName(base, id)}」（${id}）会重建运行时并重载页面；${dependentText}` +
                '当前打开的项目会关闭，未保存的修改会丢失。' +
                '确认请带 confirm: true 重试。',
            },
          })
          return
        }
      }

      // 先算目标环境、再动运行时；失败时 overrides 不落盘，旧环境由控制器回滚。
      const filtered = applyOverrides(base, newDisabled)
      const previousProfile = environment.active.profile
      let result
      try {
        result = await switchController.reconfigure(filtered.profile, { confirm: true })
      } finally {
        await pythonSandboxCoordinator.reconcile(switchController.active?.active.profile)
      }
      if (!result.ok) {
        json(response, result.status, result.body)
        return
      }

      // 运行时已经切到新组合；持久化失败必须把运行时**再切回去**，否则会出现
      // "界面显示已禁用、重启后插件又回来"的假成功。
      const next = setDisabled(pluginOverrides, base, newDisabled)
      try {
        writePluginOverrides(DATA_DIR, next.overrides)
      } catch (error) {
        let rollback
        try {
          rollback = await switchController.reconfigure(previousProfile, { confirm: true })
        } finally {
          await pythonSandboxCoordinator.reconcile(switchController.active?.active.profile)
        }
        if (!rollback.ok) {
          // 回滚也失败：控制器已经发布 unavailable / 最坏状态，按它的语义回答。
          json(response, rollback.status, rollback.body)
          return
        }
        json(response, 500, {
          error: {
            code: 'plugin-toggle-persist-failed',
            message:
              `${error instanceof Error ? error.message : String(error)} ` +
              '已恢复变更前的插件组合；请修复数据目录写入后重试' +
              '（否则这次开关在重启后会丢失）。',
          },
        })
        return
      }
      pluginOverrides = next.overrides

      const updated = switchController.active
      if (updated === null) {
        json(response, 500, {
          error: {
            code: 'profile-unavailable',
            message: '插件组合已保存，但服务端没有可用环境；请重启演示服务。',
          },
        })
        return
      }
      json(response, 200, {
        ...pluginManagerPayload(base, updated),
        warnings: [...next.warnings, ...pluginOverrideWarnings],
        reload: true,
        unchanged: false,
        dependents,
      })
      return
    }

    if (url.pathname === '/api/bundles') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/bundles 只接受 GET。',
            field: 'method',
          },
        })
        return
      }
      refreshInstalledBundleState()
      json(response, 200, {
        ok: true,
        bundlesDir: installedBundleState.bundlesDir,
        builtInProfiles: PROFILES.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          source: 'built-in' as const,
          installed: BUILTIN_PROFILE_IDS.has(p.id),
        })),
        installedBundles: installedBundleState.bundles.map((bundle) => ({
          id: bundle.bundle.id,
          kind: bundle.bundle.kind,
          name: bundle.bundle.name,
          version: bundle.bundle.version,
          description: bundle.description,
          officialVerified: bundle.officialVerified,
          source: bundle.source,
          ...(bundle.packageName !== undefined ? { packageName: bundle.packageName } : {}),
          ...(bundle.bundle.extends !== undefined ? { extends: bundle.bundle.extends } : {}),
        })),
        availableProfiles: switchController.availableProfiles(),
        errors: installedBundleState.errors,
        warnings: installedBundleState.warnings,
      })
      return
    }

    if (url.pathname === '/api/bundles/catalog') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/bundles/catalog 只接受 GET。',
            field: 'method',
          },
        })
        return
      }
      const catalogUrl = url.searchParams.get('url') ?? undefined
      if (catalogUrl !== undefined && catalogUrl.trim() !== '') {
        const catalogGuard = checkCatalogUrlRequest({
          headers: request.headers,
          enforceLoopbackHost: !headlessPolicy.enabled || isLoopbackBindHost(headlessPolicy.host),
        })
        if (!catalogGuard.ok) {
          json(response, catalogGuard.status, {
            error: { code: catalogGuard.code, message: catalogGuard.message },
          })
          return
        }
      }
      const forceRefresh = url.searchParams.get('refresh') === '1'
      const catalog = await bundleCatalogClient.fetchCatalog({
        ...(catalogUrl !== undefined && catalogUrl.trim() !== '' ? { url: catalogUrl } : {}),
        forceRefresh,
      })
      refreshInstalledBundleState()
      const activeProfileId = switchController.active?.active.profile.id
      const installedById = new Map<
        string,
        {
          readonly source: 'builtin' | 'user-package' | 'user-dropin'
          readonly version?: string
          readonly packageName?: string
        }
      >()
      for (const builtIn of runnableBuiltInProfiles) {
        installedById.set(builtIn.id, { source: 'builtin' })
      }
      for (const bundle of installedBundleState.bundles) {
        installedById.set(bundle.bundle.id, {
          source: bundle.source,
          ...(bundle.version !== undefined ? { version: bundle.version } : {}),
          ...(bundle.packageName !== undefined ? { packageName: bundle.packageName } : {}),
        })
      }

      json(response, 200, {
        ...catalog,
        bundles: catalog.bundles.map((entry) => {
          const match = installedById.get(entry.id)
          return {
            ...entry,
            installed: match !== undefined,
            active: activeProfileId === entry.id,
            ...(match !== undefined
              ? {
                  installedSource: match.source,
                  ...(match.version !== undefined ? { installedVersion: match.version } : {}),
                  ...(match.packageName !== undefined ? { installedPackageName: match.packageName } : {}),
                }
              : {}),
          }
        }),
      })
      return
    }

    if (
      url.pathname === '/api/plugins/check-updates' ||
      url.pathname === '/api/plugins/install' ||
      url.pathname === '/api/plugins/update' ||
      url.pathname === '/api/plugins/remove' ||
      url.pathname === '/api/bundles/check-updates' ||
      url.pathname === '/api/bundles/install' ||
      url.pathname === '/api/bundles/update' ||
      url.pathname === '/api/bundles/remove'
    ) {
      const isBundleRoute = url.pathname.startsWith('/api/bundles/')
      const action = url.pathname.slice(isBundleRoute ? '/api/bundles/'.length : '/api/plugins/'.length)
      const controller = isBundleRoute ? userBundleController : userPluginController
      const targetLabel = isBundleRoute ? '外部安装包' : '外部插件'
      const errorTag = isBundleRoute ? 'bundle' : 'plugin'

      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: `${url.pathname} 只接受 POST。`,
            field: 'method',
          },
        })
        return
      }
      if (headlessPolicy.enabled && !headlessPolicy.allowBundleManage && action !== 'check-updates') {
        json(response, 403, {
          error: {
            code: 'headless-bundle-manage-disabled',
            message:
              `Headless 模式默认禁止通过 HTTP 执行${targetLabel}${action}操作；` +
              '请使用 CLI（`bio bundle install`）预装，或在受控环境下显式开启 `--allow-bundle-manage`（BIO_HEADLESS_ALLOW_BUNDLE_MANAGE=1）。',
          },
        })
        return
      }
      const raw = await readBody(request)
      let payload: unknown
      try {
        payload = raw.trim() === '' ? {} : JSON.parse(raw)
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON。', field: 'body' },
        })
        return
      }
      if (!isRecord(payload)) {
        json(response, 400, {
          error: { code: 'invalid-parameter', message: '请求体必须是 JSON 对象。', field: 'body' },
        })
        return
      }

      const rawRegistry = payload['registry']
      if (rawRegistry !== undefined && typeof rawRegistry !== 'string') {
        json(response, 400, {
          error: { code: 'invalid-parameter', message: 'registry 必须是字符串。', field: 'registry' },
        })
        return
      }

      if (action === 'check-updates') {
        const checked = await controller.checkUpdates({
          ...(rawRegistry !== undefined ? { registry: rawRegistry } : {}),
        })
        if (!checked.ok) {
          json(response, checked.status, {
            error: { code: checked.code, message: checked.message },
          })
          return
        }
        json(response, 200, {
          ok: true,
          pluginsDir: checked.pluginsDir,
          ...(isBundleRoute ? { bundlesDir: checked.pluginsDir } : {}),
          updates: checked.updates,
          errors: checked.errors,
        })
        return
      }

      const confirm = payload['confirm'] === true

      if (action === 'remove') {
        const rawId = payload['id']
        if (typeof rawId !== 'string') {
          json(response, 400, {
            error: {
              code: 'invalid-plugin-id',
              message: `缺少${targetLabel}标识 id。`,
              field: 'id',
            },
          })
          return
        }
        const removed = await controller.removePlugin({ id: rawId, confirm })
        if (!removed.ok) {
          json(response, removed.status, {
            error: { code: removed.code, message: removed.message },
          })
          return
        }
        json(response, 200, {
          ok: true,
          removedId: removed.removedId,
          reload: removed.reload,
          restartRequired: removed.restartRequired,
          message: removed.message,
        })
        return
      }

      const startLifecycleSse = (
        startDetail: string,
        errorCode: string,
        run: (onProgress: (stage: string, detail: string) => void) => Promise<
          | { readonly ok: true; readonly result: unknown }
          | { readonly ok: false; readonly code: string; readonly message: string }
        >,
      ): Promise<void> => {
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        })
        const sendEvent = (event: string, data: unknown): void => {
          if (response.writableEnded || response.destroyed) return
          response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        }
        sendEvent('progress', { stage: 'start', detail: startDetail })
        return run((stage, detail) => sendEvent('progress', { stage, detail }))
          .then((attempt) => {
            if (!attempt.ok) {
              sendEvent('error', { code: attempt.code, message: attempt.message })
            } else {
              sendEvent('result', attempt.result)
            }
          })
          .catch((error: unknown) => {
            sendEvent('error', {
              code: errorCode,
              message: error instanceof Error ? error.message : String(error),
            })
          })
          .finally(() => {
            if (!response.writableEnded) response.end()
          })
      }

      if (action === 'install') {
        const rawTarget = payload['target']
        if (typeof rawTarget !== 'string') {
          json(response, 400, {
            error: {
              code: 'invalid-package-spec',
              message: '缺少合法 npm 包说明 target。',
              field: 'target',
            },
          })
          return
        }
        const installReq = {
          target: rawTarget,
          ...(rawRegistry !== undefined ? { registry: rawRegistry } : {}),
          confirm,
        }
        const precheck = controller.validateInstall(installReq)
        if (!precheck.ok) {
          json(response, precheck.status, {
            error: { code: precheck.code, message: precheck.message },
          })
          return
        }
        await startLifecycleSse(
          `已通过前置检查，准备安装${targetLabel}…`,
          `${errorTag}-install-error`,
          (onProgress) => controller.installNpmPlugin(installReq, onProgress),
        )
        return
      }

      const rawId = payload['id']
      if (rawId !== undefined && typeof rawId !== 'string') {
        json(response, 400, {
          error: { code: 'invalid-plugin-id', message: 'id 必须是字符串。', field: 'id' },
        })
        return
      }
      const updateReq = {
        ...(rawId !== undefined ? { id: rawId } : {}),
        ...(rawRegistry !== undefined ? { registry: rawRegistry } : {}),
        confirm,
      }
      const precheck = controller.validateUpdate(updateReq)
      if (!precheck.ok) {
        json(response, precheck.status, {
          error: { code: precheck.code, message: precheck.message },
        })
        return
      }
      await startLifecycleSse(
        `已通过前置检查，准备更新${targetLabel}…`,
        `${errorTag}-update-error`,
        (onProgress) => controller.updatePlugins(updateReq, onProgress),
      )
      return
    }

    /* ────────────────── 工具网关（P2） ────────────────── */

    /*
     * 工具是**服务端权威**：客户端只声明自己那半边（浏览器注册表），
     * 服务端这半边按当前配置能力过滤并执行。客户端不得自己声称"这个工具能用"——
     * 能力判定只用 `capabilities`（由装配报告推导，切换期间已被 503 兜底清空）。
     *
     * 工具表从 `host.bio.tools` **实时**读取：配置切换会 dispose/重建插件，
     * 旧配置的工具随注销消失，因此网关不会把上一个配置的工具漏给新配置。
     */
    if (url.pathname === '/api/tools') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/tools 只接受 GET；调用工具用 POST /api/tools/call。',
            field: 'method',
          },
        })
        return
      }
      const baseGatewayOptions = currentToolGatewayOptions()
      let projectPermission: ReturnType<typeof aiPermissionForRequestProject>
      try {
        projectPermission = aiPermissionForRequestProject(url.searchParams.get('projectId'))
      } catch (error) {
        const failure = aiPermissionFailureOf(error)
        if (failure !== null) {
          json(response, failure.status, {
            error: { code: failure.code, message: failure.message },
          })
          return
        }
        throw error
      }
      const tools = listServerTools(
        host.bio.tools.list(),
        capabilities,
        projectPermission === undefined
          ? baseGatewayOptions
          : {
              ...baseGatewayOptions,
              aiPermissionLevel: projectPermission.level,
              allowAgentSolve: projectPermission.level === 'project',
            },
      )
      json(response, 200, { ok: true, profile: profileId, tools })
      return
    }

    if (url.pathname === '/api/openapi.json') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/openapi.json 只接受 GET。',
            field: 'method',
          },
        })
        return
      }
      const activeProfile = switchController.active?.active.profile
      const tools = listServerTools(
        host.bio.tools.list(),
        capabilities,
        currentToolGatewayOptions(),
      )
      const serverUrl = `${url.protocol}//${url.host}`
      const doc = buildOpenApiDocument({
        version: BIO_SERVER_VERSION,
        serverUrl,
        profile: {
          id: activeProfile?.id ?? profileId,
          name: activeProfile?.name ?? profileId,
          ...(activeProfile?.description === undefined
            ? {}
            : { description: activeProfile.description }),
        },
        capabilities,
        tools,
        ...(headlessPolicy.enabled
          ? { headlessPolicy: publicHeadlessPolicySummary(headlessPolicy) }
          : {}),
      })
      json(response, 200, doc)
      return
    }

    if (url.pathname === '/api/tools/call') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/tools/call 只接受 POST（请求体 {"name":"…","arguments":{}}）。',
            field: 'method',
          },
        })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: {
            code: 'invalid-json',
            message: '请求体不是合法 JSON；需要 {"name":"struct.run","arguments":{}}。',
            field: 'body',
          },
        })
        return
      }
      // **每次调用都重新校验**：即使 GET 刚刚列过，也不能把"客户端看到过"当成授权。
      const baseGatewayOptions = currentToolGatewayOptions()
      let projectPermission: ReturnType<typeof aiPermissionForRequestProject>
      try {
        const requestProjectId =
          payload !== null && typeof payload === 'object' && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)['projectId']
            : undefined
        projectPermission = aiPermissionForRequestProject(requestProjectId)
      } catch (error) {
        const failure = aiPermissionFailureOf(error)
        if (failure !== null) {
          json(response, failure.status, {
            error: { code: failure.code, message: failure.message },
          })
          return
        }
        throw error
      }
      const gatewayOptions =
        projectPermission === undefined
          ? baseGatewayOptions
          : {
              ...baseGatewayOptions,
              aiPermissionLevel: projectPermission.level,
              allowAgentSolve: projectPermission.level === 'project',
            }
      const allowAgentSolve = gatewayOptions.allowAgentSolve
      const executionProjectId = projectPermission?.projectId ?? undefined
      const resolved = resolveToolCall(
        payload,
        host.bio.tools.list(),
        capabilities,
        gatewayOptions,
      )
      if (!resolved.ok) {
        json(response, resolved.status, {
          error: {
            code: resolved.code,
            message: resolved.message,
            ...(resolved.field === undefined ? {} : { field: resolved.field }),
          },
        })
        return
      }
      // B-12①（审计修订）：开关打开后的 `struct.run` 不能就在主线程调
      // `ctx.structAnalysis.run()`——那会绕过 /api/solve 的 worker/sidecar 后端、
      // 并发 409、取消与结果落盘。分支判定在 `src/solve-tool-gateway.ts`：
      // `struct.run` 走同一条合法求解管线，再把后端算出的本批次结果交给工具层
      // 生成摘要（不重复求解、不伪造）；`struct.run_staged` 补并发守卫。
      const agentSolve = await handleAgentSolveToolCall({
        allowAgentSolve,
        name: resolved.name,
        args: resolved.args,
        parameters: resolved.tool.parameters,
        service: host.ctx.structAnalysis,
        isSolving: () =>
          solveBackend.isRunning() || host.ctx.structAnalysis.solving === true,
        prepare: (document, caseName) =>
          prepareSolveRequest(host.ctx.structAnalysis, {
            document,
            ...(caseName === undefined ? {} : { caseName }),
          }),
        start: (prepared) => startBackendSolve(prepared),
        persist: (run) =>
          resultPersistence.persistSolvedRun(host.ctx.structAnalysis, run),
        onRun: (run) => {
          lastSolvedProvenance = run.result.provenance
        },
        onJob: (job) =>
          cancelSolveJobOnResponseClose(
            response,
            job,
            `客户端在工具求解结束前断开了连接：已终止后台求解（${solveRuntimeProcessLabel(solveRuntime)}）。`,
          ),
        solveToolDescriptor: (run, service) =>
          resolveStructRunToolDescriptor(run, service),
        callId: `http-tool-${++toolCallSequence}`,
      })
      if (agentSolve.handled) {
        json(response, agentSolve.status ?? 200, agentSolve.body)
        return
      }
      // 写类结构 AI 工具在后台 worker/sidecar 求解期间禁止并发修改当前文档（ADR-0079 A-16）。
      if (
        resolved.name.startsWith('struct.') &&
        resolved.tool.impact !== 'read' &&
        respondSolveInProgress(response, `执行工具 ${resolved.name}`)
      ) {
        return
      }
      // ADR-0085：多高层写工具（struct.set_storey_groups / struct.propose_storeys）
      // 与 HTTP 写路由同一契约：锁定态 422、成功变化后与宿主 DocumentSession 共享
      // 一步可撤销历史。插件拿不到宿主会话，因此在这里包一层。
      const isMultistoryWriteTool =
        resolved.name === 'struct.set_storey_groups' ||
        resolved.name === 'struct.propose_storeys'
      let multistoryToolPrevious: ProjectDocumentV8 | undefined
      if (isMultistoryWriteTool) {
        if (documentSession.locked) {
          json(response, 422, { error: multistoryLockedError() })
          return
        }
        multistoryToolPrevious = readWorkbenchDocument(host.ctx)
      }
      const executeTool = () =>
        runTool(resolved.tool, resolved.args, {
          callId: `http-tool-${++toolCallSequence}`,
          caller: 'agent',
          // 确认是**请求体顶层的事实**（用户点过提案），由网关校验后原样带给
          // 执行层；它不会从 `arguments` 里读，模型无法自己放行（ADR-0016 §二）。
          confirmed: resolved.confirmed,
          ...(executionProjectId === undefined ? {} : { projectId: executionProjectId }),
        })
      const transientSelection =
        resolved.name.startsWith('python.') &&
        isRecord(payload) &&
        payload['selection'] !== undefined
          ? payload['selection']
          : undefined
      const outcome =
        transientSelection !== undefined
          ? await runWithPythonSelection(transientSelection, executeTool)
          : await executeTool()
      // 多高层写工具成功且文档变化：记一步撤销（与编辑路由同一条会话历史）。
      if (isMultistoryWriteTool && outcome.ok && multistoryToolPrevious !== undefined) {
        const after = readWorkbenchDocument(host.ctx)
        if (after !== undefined && !sameDocument(multistoryToolPrevious, after)) {
          recordHistoryStep(
            documentSession,
            multistoryToolPrevious,
            multistoryToolHistoryLabel(resolved.name),
            { scope: 'edit' },
          )
        }
      }
      // 领域失败（参数问题 / 未求解 / 结果过期）走 200：AI 循环要读 issues 自修正。
      json(response, 200, toGatewayResponse(resolved.name, outcome))
      return
    }

    if (url.pathname === '/api/python-sandbox/status') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/python-sandbox/status 只接受 GET。',
            field: 'method',
          },
        })
        return
      }
      const result = pythonSandboxStatusResponse(currentPythonSandbox(), {
        aiEnabled: capabilities.ai || headlessPolicy.enabled,
        profileId,
      })
      json(response, result.status, result.body)
      return
    }

    if (url.pathname === '/api/solver/sidecar') {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/solver/sidecar 只接受 GET。',
            field: 'method',
          },
        })
        return
      }
      const resolved = femrsSidecarResolution
      json(response, 200, {
        ok: true,
        sidecar: {
          available: resolved.binaryPath !== null,
          source: resolved.source,
          binaryPath: resolved.binaryPath,
          backend: resolved.binaryPath !== null ? 'native-sidecar' : 'wasm-fallback',
          // 协议 v2 握手（由最近一次求解宿主上报；未握手时为 null）：
          protocolVersion: lastNativeStatus?.protocolVersion ?? null,
          kernelVersion: lastNativeStatus?.kernelVersion ?? null,
          sessionId: lastNativeStatus?.sessionId ?? null,
          capabilities: lastNativeStatus?.capabilities ?? null,
          // 最近一次求解的实际后端 / 内核版本 / 回退原因（provenance 口径）。
          lastSolveBackend: lastSolvedProvenance?.backend ?? null,
          lastSolveKernelVersion: lastSolvedProvenance?.kernelVersion ?? null,
          fallback: lastSolvedProvenance?.backendFallback ?? null,
          // 宿主报告的完整状态（含 PID、握手失败原因），供诊断/运维使用；不启动进程。
          native: lastNativeStatus ?? null,
        },
      })
      return
    }

    if (url.pathname === '/api/python-sandbox/clear-cache') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/python-sandbox/clear-cache 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      const result = pythonSandboxClearCacheResponse(currentPythonSandbox(), {
        aiEnabled: capabilities.ai || headlessPolicy.enabled,
        profileId,
      })
      json(response, result.status, result.body)
      return
    }

    if (url.pathname === '/api/python-sandbox/install') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/python-sandbox/install 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      const statusCheck = pythonSandboxStatusResponse(currentPythonSandbox(), {
        aiEnabled: capabilities.ai || headlessPolicy.enabled,
        profileId,
      })
      if (statusCheck.status !== 200) {
        json(response, statusCheck.status, statusCheck.body)
        return
      }
      if (pythonInstallInFlight) {
        json(response, 409, {
          error: {
            code: 'python-install-in-flight',
            message: 'Pyodide 运行时正在下载中，请稍候完成。',
          },
        })
        return
      }
      let rawBody: unknown = {}
      try {
        rawBody = await readJsonBody(request)
      } catch {
        rawBody = {}
      }
      const reqBody = isRecord(rawBody) ? rawBody : {}
      const includeNumpy = reqBody['includeNumpy'] !== false

      pythonInstallInFlight = true
      const abortController = new AbortController()
      request.on('close', () => {
        if (!response.writableEnded) abortController.abort()
      })

      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      const sendSse = (eventName: string, data: unknown): void => {
        if (response.writableEnded) return
        response.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
      }

      try {
        const { installPyodideRuntime } = await import('@building-in-one/bio-plugin-python-sandbox')
        const installed = await installPyodideRuntime({
          version: statusCheck.body.status.version,
          includeNumpy,
          signal: abortController.signal,
          onProgress: (progress) => sendSse('progress', progress),
        })
        const refreshed = currentPythonSandbox()?.getRuntimeStatus() ?? installed.status
        sendSse('result', {
          ok: true,
          version: installed.version,
          targetDir: installed.targetDir,
          totalBytes: installed.totalBytes,
          filesCount: installed.files.length,
          status: refreshed,
        })
      } catch (error) {
        sendSse('error', {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        })
      } finally {
        pythonInstallInFlight = false
        if (!response.writableEnded) response.end()
      }
      return
    }

    /**
     * 提案预览（P7.5）：`POST /api/tools/preview { name, arguments }`。
     *
     * 只读：调用工具的 `preview(args)` 拿"会改什么"（目标 / 逐项变更 / 影响文案），
     * **不执行工具、不写文档、不占撤销步**。确认闸门在这里不适用——预览本身没有
     * 副作用；它只借用 `resolveToolCall` 的工具存在性 / 能力 / 参数形状校验。
     * 没有声明 preview 的工具返回 `preview:null`，客户端退化为按参数罗列。
     */
    if (url.pathname === '/api/tools/preview') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/tools/preview 只接受 POST（请求体 {"name":"…","arguments":{}}）。',
            field: 'method',
          },
        })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: {
            code: 'invalid-json',
            message: '请求体不是合法 JSON；需要 {"name":"struct.translate_members","arguments":{}}。',
            field: 'body',
          },
        })
        return
      }
      const base = isRecord(payload) ? payload : {}
      // 预览不是执行：`confirmed:true` 只用于绕过"变更类必须先确认"这道闸门，
      // 让只读的 preview 能拿到参数；工具的执行体不会被调用。
      const resolved = resolveToolCall({ ...base, confirmed: true }, host.bio.tools.list(), capabilities, {
        allowAgentSolve: allowAgentSolveFromEnv(),
      })
      if (!resolved.ok) {
        json(response, resolved.status, {
          error: {
            code: resolved.code,
            message: resolved.message,
            ...(resolved.field === undefined ? {} : { field: resolved.field }),
          },
        })
        return
      }
      if (resolved.tool.preview === undefined) {
        json(response, 200, { ok: true, name: resolved.name, preview: null })
        return
      }
      let preview: unknown
      try {
        preview = resolved.tool.preview(resolved.args) ?? null
      } catch (error) {
        json(response, 200, {
          ok: false,
          name: resolved.name,
          error: { code: 'preview-failed', message: error instanceof Error ? error.message : String(error) },
        })
        return
      }
      json(response, 200, { ok: true, name: resolved.name, preview })
      return
    }

    /**
     * 工作区根目录注册表：`GET` 读快照，`POST` 做 add / update / remove。
     *
     * 根是**服务端权威**：设置页只表达"想做什么"，路径合法性、重复 canonical
     * 路径、默认根保护、当前打开项目是否占用都在这边判定。请求体里的路径不会被
     * 直接写盘——必须先过 `realpath` + 目录 + 可写校验。
     */
    if (url.pathname === '/api/workspace/roots' && request.method === 'GET') {
      json(response, 200, { ok: true, ...workspaceRoots.snapshot() })
      return
    }

    if (url.pathname === '/api/workspace/roots' && request.method === 'POST') {
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: {
            code: 'workspace-root-invalid',
            message: '请求体不是合法 JSON；需要 {"action":"add|update|remove", ...}。',
            field: 'body',
          },
        })
        return
      }
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        json(response, 400, {
          error: {
            code: 'workspace-root-invalid',
            message: '请求体必须是 JSON 对象：{"action":"add|update|remove", ...}。',
            field: 'body',
          },
        })
        return
      }
      const fields = payload as {
        readonly action?: unknown
        readonly id?: unknown
        readonly name?: unknown
        readonly path?: unknown
      }
      try {
        if (fields.action === 'add') {
          workspaceRoots.add({ id: fields.id, name: fields.name, path: fields.path })
          syncFileIoRoots()
        } else if (fields.action === 'update') {
          // 改**路径**会改变该根内所有项目的保存目标：当前打开的项目属于该根时
          // 阻止，避免"根变了，保存悄悄写到另一处"。改名不影响路径，放行。
          const changesPath = typeof fields.path === 'string' && fields.path !== ''
          const activeRootId = activeProjectRootId()
          if (
            changesPath &&
            activeRootId !== undefined &&
            typeof fields.id === 'string' &&
            activeRootId === fields.id
          ) {
            const root = workspaceRoots.get(fields.id)
            const activeWorkspace = documentSession.active?.workspaceId
            throw new WorkspaceRootError(
              'workspace-root-in-use',
              `当前打开的项目「${activeWorkspace ?? '未知'}」属于根「${root?.name ?? fields.id}」；` +
                '改路径会把它的保存目标重定向到新目录。请先保存并切换到其它工作区' +
                '（或关闭当前项目）再改路径；只改名不受影响。',
              409,
              'id',
            )
          }
          workspaceRoots.update({ id: fields.id, name: fields.name, path: fields.path })
          syncFileIoRoots()
        } else if (fields.action === 'remove') {
          if (typeof fields.id !== 'string' || fields.id === '') {
            throw new WorkspaceRootError('workspace-root-invalid', '移除根需要 id。', 400, 'id')
          }
          // 当前打开的项目属于该根时**阻止移除**：移除后项目会从列表消失，
          // 而工作台里还开着它——保存目标与显示列表会立刻不一致。用户要做的
          // 是先保存、切到别的项目，再回来移除。
          if (fields.id !== DEFAULT_ROOT_ID && activeProjectRootId() === fields.id) {
            const root = workspaceRoots.get(fields.id)
            const activeWorkspace = documentSession.active?.workspaceId
            throw new WorkspaceRootError(
              'workspace-root-in-use',
              `当前打开的项目「${activeWorkspace ?? '未知'}」属于根「${root?.name ?? fields.id}」；` +
                '请先保存，然后切换到其它工作区（或关闭当前项目）再移除。' +
                '移除根只取消显示，不会删除任何文件。',
              409,
              'id',
            )
          }
          workspaceRoots.remove(fields.id)
          syncFileIoRoots()
        } else {
          throw new WorkspaceRootError(
            'workspace-root-invalid',
            '未知操作：action 只能是 add / update / remove。',
            400,
            'action',
          )
        }
        json(response, 200, { ok: true, ...workspaceRoots.snapshot() })
      } catch (error) {
        if (error instanceof WorkspaceRootError) {
          respondWorkspaceError(response, error)
          return
        }
        throw error
      }
      return
    }

    if (url.pathname === '/api/workspaces') {
      // 夹具 + **全部根**下的磁盘项目：夹具是演示数据；磁盘项目 id 为
      // `<根 id>:<相对路径>`。跨根按 canonical 路径去重（先到先得）并带 warning，
      // 嵌套根 / 符号链接重叠时同一份项目不会出现两次。
      // 发现失败只影响磁盘部分——夹具仍要能打开，所以记日志后返回夹具，
      // 而不是让整个列表 500。
      let projects: readonly unknown[] = []
      let warnings: readonly string[] = []
      try {
        const index = discoverWorkspaceProjectIndex(workspaceRoots.roots())
        projects = index.projects
        warnings = index.warnings
      } catch (error) {
        console.warn(
          `[bio-demo] 扫描磁盘工作区失败：` +
            (error instanceof Error ? error.message : String(error)),
        )
      }
      // B-12④：新浏览器没有最近记录时会以列表第一项作为默认工作区。服务端
      // 当前打开的磁盘项目应排在最前，否则根 URL 会落回 portal-frame 示例，
      // 与已打开的项目 / 结果对不上。夹具仍保留在列表里（"示例库"入口）。
      const listed = prioritizeActiveWorkspace(
        [...listWorkspaces(), ...projects],
        (item) =>
          item !== null && typeof item === 'object'
            ? Object.getOwnPropertyDescriptor(item, 'id')?.value
            : undefined,
        activeDiskWorkspaceOf(documentSession.active),
      )
      json(response, 200, {
        workspaces: listed,
        ...(warnings.length === 0 ? {} : { warnings }),
      })
      return
    }

    /**
     * 新建磁盘项目：`parent/name` 目录 + `project.json`。
     *
     * 只有 POST；返回 `{ id, name, path }`，失败按 `WorkspaceProjectError` 的
     * `status` 映射，message 原样给界面（可操作：同名/非法名/父目录不存在/越界）。
     */
    if (url.pathname === '/api/workspace/create' && request.method === 'POST') {
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: {
            code: 'workspace-project-invalid',
            message: '请求体不是合法 JSON；需要 {"parent":"相对路径","name":"项目名","root":"根 id（可选）"}。',
            field: 'body',
          },
        })
        return
      }
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        json(response, 400, {
          error: {
            code: 'workspace-project-invalid',
            message: '请求体必须是 JSON 对象：{"parent":"相对路径","name":"项目名","root":"根 id（可选）"}。',
            field: 'body',
          },
        })
        return
      }
      const fields = payload as {
        readonly parent?: unknown
        readonly name?: unknown
        readonly root?: unknown
      }
      try {
        // 根缺省 = default（旧客户端不带 root 字段仍然可用）。
        const root = resolveRequestedRoot(workspaceRoots, fields.root)
        const created = createProjectWorkspace(root.path, {
          parent: fields.parent,
          name: fields.name,
        })
        // 返回的 id 必须是新命名空间：客户端拿它调 `/api/state` / 打开工作台。
        json(response, 200, {
          ...created,
          id: workspaceProjectIdOf(root.id, created.path),
          rootId: root.id,
        })
      } catch (error) {
        if (error instanceof WorkspaceProjectError || error instanceof WorkspaceRootError) {
          respondWorkspaceError(response, error)
          return
        }
        throw error
      }
      return
    }

    /**
     * 把工作台当前文档写回**当前磁盘项目**的 `project.json`。
     *
     * 非磁盘项目（夹具 / 外部打开的文件）返回 200 + `{ saved:false, reason }`：
     * 这不是错误，客户端据此走既有的 picker/下载回落。真正的失败（没有文档、
     * 磁盘写失败）才用 400/500 + 可读 message。
     */
    if (url.pathname === '/api/workspace/save' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），没有可保存的文档。',
            field: 'document',
          },
        })
        return
      }
      if (respondSolveInProgress(response, '保存工作区')) return
      const outcome = saveWorkspaceDocument({
        root: workspaceProjects,
        session: documentSession,
        workbench: host.ctx,
      })
      if (outcome.ok) {
        json(
          response,
          200,
          outcome.saved
            ? { saved: true, path: outcome.path }
            : { saved: false, reason: outcome.reason },
        )
        return
      }
      json(response, outcome.status, {
        error: {
          code: outcome.code,
          message: outcome.message,
          ...(outcome.field === undefined ? {} : { field: outcome.field }),
        },
      })
      return
    }

    /**
     * 工作区文件列表（**只读**，只认 GET）。
     *
     * 这是文件管理器面板的唯一数据端点：没有上传/下载/删除/重命名端点，
     * 也没有把 `node_modules` 之类目录特殊隐藏——真实内容就是真实内容，
     * 规模由单目录 500 项上限与界面懒加载控制。
     *
     * 非 GET 的请求不匹配这个分支，落到静态文件处理并得到 404；
     * 不存在"用 POST 触发一次列目录"的入口。
     */
    if (url.pathname === '/api/workspace/files' && request.method === 'GET') {
      try {
        // `?root=` 缺省 = default 根（旧客户端仍然工作）；路径 realpath 校验在
        // 该根内，跨根浏览只能通过切换 root 参数，不能靠 `..`。
        const root = resolveRequestedRoot(workspaceRoots, url.searchParams.get('root') ?? '')
        const listing = await listWorkspaceDirectory({
          root: root.path,
          path: url.searchParams.get('path') ?? '',
        })
        json(response, 200, {
          ok: true,
          rootId: root.id,
          rootName: root.name,
          ...listing,
        })
      } catch (error) {
        if (error instanceof WorkspaceFilesError) {
          json(response, error.status, {
            ok: false,
            error: { code: error.code, message: error.message },
          })
          return
        }
        if (error instanceof WorkspaceRootError) {
          json(response, error.status, {
            ok: false,
            error: { code: error.code, message: error.message },
          })
          return
        }
        throw error
      }
      return
    }

    // ── 性能基准（B0）：**显式标注的基准端点，不属于正常业务 API** ────────
    //
    // 这三个端点只服务 `public/bench.html` 与 10 万构件基准报告：
    //  - `/api/bench/model`    只回构件 / 结点**数量**，不回完整文档
    //    （10 万构件的文档 JSON 有几十 MB，浏览器也不需要它）；
    //  - `/api/bench/geometry` 列式二进制几何（布局见 `src/bench.ts`
    //    的 `encodeBenchGeometry`），前端一次 fetch 直接上传 GPU；
    //  - `/api/bench/solve`    只允许 small / medium；large / huge 的求解
    //    耗时以小时计，返回 501 而不是假装能算。
    //
    // 响应统一带 `benchmark: true`，避免被误当成产品接口。
    const BENCH_PURPOSE =
      'B0 性能基准：合成规则框架，只用于度量几何生成 / 传输 / 渲染，不代表真实工程模型。'

    if (url.pathname === '/api/bench/model') {
      const preset = benchPresetFromQuery(url)
      if (preset === null) {
        json(response, 400, {
          benchmark: true,
          error: `缺少或未知的 preset；可用值：${BENCH_PRESET_IDS.join(', ')}。`,
        })
        return
      }
      const cached = benchModelCache.get(preset.id)
      if (cached !== undefined) {
        json(response, 200, cached.payload)
        return
      }
      const started = performance.now()
      const options = resolveBenchPreset(preset.id)
      const document = buildBenchDocument(options)
      const stats = benchStats(document, preset.id, options)
      const payload = {
        benchmark: true,
        purpose: BENCH_PURPOSE,
        preset: preset.id,
        options: stats.options,
        counts: stats.members,
        nodes: stats.nodes,
        formula: stats.formula,
        levels: stats.levels,
        supports: stats.supports,
        patterns: stats.patterns,
        loadCases: stats.loadCases,
        loads: stats.loads,
        bbox: stats.bbox,
        buildMs: roundMs(performance.now() - started),
      }
      // 预设文档是确定性的（除 guid 外），统计结果可以复用；缓存的是**数字**，
      // 不是文档——不会让一次基准请求把几十 MB 的模型留在进程里。
      benchModelCache.set(preset.id, { payload })
      json(response, 200, payload)
      return
    }

    if (url.pathname === '/api/bench/geometry') {
      const preset = benchPresetFromQuery(url)
      if (preset === null) {
        json(response, 400, {
          benchmark: true,
          error: `缺少或未知的 preset；可用值：${BENCH_PRESET_IDS.join(', ')}。`,
        })
        return
      }
      let entry = benchGeometryCache.get(preset.id)
      if (entry === undefined) {
        const started = performance.now()
        const options = resolveBenchPreset(preset.id)
        const document = buildBenchDocument(options)
        const geometry = buildBenchGeometry(document)
        const bytes = encodeBenchGeometry(geometry)
        entry = {
          bytes,
          memberCount: geometry.memberCount,
          nodeCount: geometry.nodeCount,
          bbox: geometry.bbox,
          serverMs: roundMs(performance.now() - started),
        }
        benchGeometryCache.set(preset.id, entry)
      }
      const bbox = [...entry.bbox.min, ...entry.bbox.max].join(',')
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(entry.bytes.byteLength),
        'cache-control': 'no-store',
        // 基准标记放在响应头里：二进制载荷本身没有地方写 JSON 元数据。
        'x-benchmark': '1',
        'x-bench-preset': preset.id,
        'x-bench-members': String(entry.memberCount),
        'x-bench-nodes': String(entry.nodeCount),
        'x-bench-bbox': bbox,
        'x-bench-build-ms': String(entry.serverMs),
        // 环境指纹随几何一起下发：HUD 必须让读者看到"这台机器当时在干什么"。
        // fps 受宿主负载影响，只看数字不看出处等于把机器状态当成代码性能。
        'x-bench-cpu-count': String(cpus().length),
        'x-bench-loadavg': loadavg().map((value) => value.toFixed(2)).join(','),
      })
      // 用 Buffer 视图包一层，避免 `response.end(Uint8Array)` 再复制一次。
      response.end(Buffer.from(entry.bytes.buffer, entry.bytes.byteOffset, entry.bytes.byteLength))
      return
    }

    if (url.pathname === '/api/bench/solve' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          benchmark: true,
          error:
            `当前配置（${profileId}）没有装配结构工作台，无法跑基准求解；` +
            '渲染基准仍可用 /api/bench/geometry。',
        })
        return
      }
      const preset = benchPresetFromQuery(url)
      if (preset === null) {
        json(response, 400, {
          benchmark: true,
          error: `缺少或未知的 preset；可求解的预设：${BENCH_SOLVABLE_PRESETS.join(', ')}。`,
        })
        return
      }
      if (!BENCH_SOLVABLE_PRESETS.includes(preset.id)) {
        // 501 不是"服务器坏了"，而是"这个请求在当前规模下没有可接受的服务"：
        // 10 万构件的直接求解会跑很久，返回一个假耗时会污染基准结论。
        json(response, 501, {
          benchmark: true,
          error:
            `preset=${preset.id}（${preset.members} 构件）不提供求解基准：` +
            'large / huge 的直接求解耗时过长，B0 只度量几何与渲染。' +
            `可求解预设：${BENCH_SOLVABLE_PRESETS.join(', ')}。`,
          allowed: BENCH_SOLVABLE_PRESETS,
        })
        return
      }
      const options = resolveBenchPreset(preset.id)
      const started = performance.now()
      const document = buildBenchDocument(options)
      const buildMs = performance.now() - started
      // 单独测一次派生：`solveRequest` 内部还会再派生一次（工作台的唯一入口），
      // 所以下面的 `solveMs` 包含它自己的派生，两个数字不能相加当总耗时。
      const deriveStarted = performance.now()
      const derived = StructModelStore.from(documentV8FromCoordinates(document).document).derive()
      const deriveMs = performance.now() - deriveStarted
      const solveStarted = performance.now()
      try {
        // 基准文档仍按坐标形状书写；求解入口只认 v7（ADR-0056），这里一次性落成 joints。
      const solved = await solveRequest(host.ctx.structAnalysis, {
        document: documentV8FromCoordinates(document).document,
      })
        const solveMs = performance.now() - solveStarted
        json(response, 200, {
          benchmark: true,
          purpose: BENCH_PURPOSE,
          preset: preset.id,
          members: document.members.length,
          nodes: derived.model.nodes.length,
          // 与 /api/solve 同口径：dofs 是**每结点**自由度数；总自由度另给。
          dofs: solved.dofs,
          totalDofs: derived.model.nodes.length * solved.dofs,
          dofsNote: 'dofs 是每结点自由度数（与 /api/solve 同口径）；totalDofs = 结点数 × dofs。',
          buildMs: roundMs(buildMs),
          deriveMs: roundMs(deriveMs),
          solveMs: roundMs(solveMs),
          workbenchElapsedMs: solved.elapsedMs,
          solverId: solved.solverId,
          inputHash: solved.inputHash,
          cases: Object.keys(solved.cases),
          timingNote:
            'deriveMs 是一次独立派生；solveMs 是工作台 open→derive→solve 的整段耗时（含它自己的派生）。',
        })
      } catch (error) {
        // 求解失败要如实透出（例如内核缺失），不能给出一个看起来成功的空结果。
        json(response, 422, {
          benchmark: true,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      return
    }


    if (url.pathname === '/api/profile') {
      // 读**当前激活**环境（切换后就是新配置）；`availableProfiles` 恒为全部。
      // `active = null` 的分支理论上被上面的 503 兜底拦住，这里再防御一次：
      // 宁可返回可读原因，也不能把 `profile.id` 拼成 "undefined" 下发。
      const environment = switchController.active
      if (environment === null) {
        json(response, 503, {
          error: {
            code: 'profile-unavailable',
            message: '当前没有可用的配置；请重启演示服务。',
          },
        })
        return
      }
      const active = environment.active
      json(response, 200, {
        profile: {
          id: active.profile.id,
          name: active.profile.name,
          description: active.profile.description,
        },
        availableProfiles: switchController.availableProfiles(),
        plugins: active.bootReport.applied.map((entry) => entry.pluginId),
        clientModules: active.clientModules,
        degraded: active.bootReport.degraded,
        disabled: active.bootReport.disabled,
        failed: active.bootReport.failed,
        capabilities: active.capabilities,
      })
      return
    }

    /* ── 三维实体内核（ADR-0054；本期只暴露 HTTP 能力，不做视口/功能区） ── */
    if (url.pathname === '/api/solid/status' && request.method === 'GET') {
      try {
        const status = await solidKernel.status()
        // 响应体带 backend + capabilities + 有序能力表（K1 能力协商）。
        json(response, 200, solidStatusBody(status, solidKernel.capabilities))
      } catch (error) {
        writeSolidError(response, asSolidError(error))
      }
      return
    }

    if (url.pathname === '/api/solid/_restart' && request.method === 'POST') {
      if (!SOLID_DEV_ENDPOINTS) {
        json(response, 404, {
          error: {
            code: 'api-route-not-found',
            message: '接口不存在：/api/solid/_restart（需要 BIO_SOLID_DEV_ENDPOINTS=1）。',
          },
        })
        return
      }
      if (!(solidKernel instanceof SolidKernelClient)) {
        // `/api/solid/_restart` 的语义是"丢掉 wasm worker 重载"；geom / native
        // 的 sidecar 由各自会话管理，没有这条热重启路径，明确拒绝而不是假装重启。
        writeSolidError(
          response,
          solidError(
            'solid-kernel-unavailable',
            `后端 ${solidKernel.capabilities.backend} 不支持热重启（/api/solid/_restart 只对 wasm worker 有效）。`,
          ),
        )
        return
      }
      await solidKernel.restart()
      json(response, 200, { ok: true, restarted: true })
      return
    }

    /*
     * B-rep 编辑（M4）：/api/solid/brep、/brep/tessellate、/brep/dispose。
     *
     * 必须排在下面 `/api/solid/*` 的通用 POST 分发**之前**：否则 `brep` 会被当成
     * 未知的 solid operation（400 solid-invalid-parameter），路由不存在的语义就丢了。
     * 能力门禁与 `/api/geo/*` 一致：没装 cad3d 的配置回 503 `geo-disabled`。
     */
    if (url.pathname === GEO_BREP_PATH || url.pathname.startsWith(`${GEO_BREP_PATH}/`)) {
      if (capabilities.cad3d !== true) {
        json(response, 503, {
          ok: false,
          error: {
            code: 'geo-disabled',
            message: '当前配置没有装配三维 CAD 插件。',
          },
        })
        return
      }
      const result = await geoBrepResponse(request, url.pathname)
      json(response, result.status, result.body)
      return
    }

    /*
     * SDF 内核（P245）：/api/sdf/mesh。
     *
     * 与 /api/solid、/api/mesh 并列，共用一个 cad3d 门禁；libfive 的 Node
     * worker 懒加载。SDF 树由客户端会话持有，服务端每次请求都是无状态的。
     */
    if (url.pathname === SDF_PATH || url.pathname.startsWith(`${SDF_PATH}/`)) {
      if (capabilities.cad3d !== true) {
        json(response, 503, {
          ok: false,
          error: {
            code: 'geo-disabled',
            message: '当前配置没有装配三维 CAD 插件。',
          },
        })
        return
      }
      const result = await sdfResponse(request, url.pathname)
      json(response, result.status, result.body)
      return
    }

    /*
     * 网格内核（M5a）：/api/mesh 与其子路径。
     *
     * 与 `/api/solid/*` 并列而不是嵌在它下面：网格用 manifold-3d + meshoptimizer，
     * 是独立的能力（同一套 cad3d 门禁）。wasm 懒加载，第一个请求才装载。
     */
    if (url.pathname === MESH_PATH || url.pathname.startsWith(`${MESH_PATH}/`)) {
      if (capabilities.cad3d !== true) {
        json(response, 503, {
          ok: false,
          error: {
            code: 'geo-disabled',
            message: '当前配置没有装配三维 CAD 插件。',
          },
        })
        return
      }
      const result = await meshResponse(request, url.pathname)
      json(response, result.status, result.body)
      return
    }

    if (url.pathname.startsWith('/api/solid/') && request.method === 'POST') {
      const operation = url.pathname.slice('/api/solid/'.length)
      try {
        const body = await readSolidJsonBody(request)
        json(response, 200, await handleSolidOperation(solidKernel, operation, body))
      } catch (error) {
        writeSolidError(response, asSolidError(error))
      }
      return
    }

    if (url.pathname === '/api/drafts') {
      json(response, 200, {
        available: capabilities.cad,
        drafts: Object.entries(DRAFT_FIXTURES).map(([id, spec]) => ({ id, title: spec.title })),
      })
      return
    }

    /* ── P314：图纸目录（真实文件读写）与外部参照 ───────────────
     *
     * 图纸目录 `<DATA_DIR>/drafts`：打开/保存/另存为与外部参照都只认这个
     * 目录里的文件名（不接受路径，避免把任意文件读写暴露成 HTTP 接口）。
     * 目录不存在时按需创建；列表接口让「打开」对话框能选真实文件。
     */
    if (url.pathname === '/api/draft/files' && request.method === 'GET') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件。` })
        return
      }
      try {
        mkdirSync(DRAFT_DIR, { recursive: true })
        const files = readdirSync(DRAFT_DIR, { withFileTypes: true })
          // 扩展名白名单与 `resolveDraftFileName` 同一口径：DXF + DWG。
          .filter((entry) => entry.isFile() && /\.(dxf|dwg)$/i.test(entry.name))
          .map((entry) => {
            const path = join(DRAFT_DIR, entry.name)
            const stats = statSync(path)
            const format: 'dxf' | 'dwg' = /\.dwg$/i.test(entry.name) ? 'dwg' : 'dxf'
            return {
              name: entry.name,
              path,
              format,
              // DWG 只读（本任务不做写回）；前端据此标"只读"。
              readOnly: format === 'dwg',
              bytes: stats.size,
              mtime: stats.mtime.toISOString(),
            }
          })
          .sort((left, right) => left.name.localeCompare(right.name))
        json(response, 200, {
          dir: DRAFT_DIR,
          files,
          // 让客户端知道这个服务有没有 DWG 原生通道（桌面端打包/开发态探测）。
          dwgSidecar: {
            available: host.ctx.cad.dwgSidecarAvailable,
            path: host.ctx.cad.dwgSidecarPath,
          },
        })
      } catch (error) {
        json(response, 500, {
          error: `读取图纸目录失败：${DRAFT_DIR}；原始错误：${error instanceof Error ? error.message : String(error)}`,
        })
      }
      return
    }

    /*
     * 后台全量索引状态（`open` 时传 `backgroundFullIndex: true` 启动）。
     *
     * 本任务只把它跑到"统计"（sidecar `--stats` 式的一次全量流式扫描），
     * 真正的按块索引等 sidecar 的 `--blocks` 支持；入口先留好，不阻塞首屏。
     */
    if (url.pathname === '/api/draft/index' && request.method === 'GET') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件。` })
        return
      }
      const name = resolveDraftFileName(url.searchParams.get('name'))
      if (name.ok !== true) {
        json(response, 400, { error: name.message })
        return
      }
      const job = draftIndexJobs.get(name.name)
      if (job === undefined) {
        json(response, 404, {
          error:
            `没有「${name.name}」的后台索引任务。打开图纸时传 ` +
            '{"backgroundFullIndex":true} 才会启动（首屏不受影响）。',
          index: null,
        })
        return
      }
      json(response, 200, { index: draftIndexSnapshot(job) })
      return
    }

    if (url.pathname === '/api/draft/open' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件，无法打开图纸。` })
        return
      }
      const body = await readBody(request)
      let payload: {
        name?: unknown
        maxEntities?: unknown
        layers?: unknown
        backgroundFullIndex?: unknown
        blocksMode?: unknown
        groups?: unknown
        source?: unknown
      } = {}
      try {
        payload = body ? (JSON.parse(body) as typeof payload) : {}
      } catch {
        json(response, 400, {
          error:
            '请求体不是合法 JSON；打开图纸需要 {"name":"<文件名>",' +
            '"maxEntities"?:200000,"layers"?:["Part"],"backgroundFullIndex"?:false}。',
        })
        return
      }
      // M3：统一文件 IO。`{source}` 允许从本机路径 / 上传打开，而不再要求
      // 文件先放进图纸目录；没有 source 时保持按 DRAFT_DIR 文件名打开的原行为。
      let name: { readonly ok: true; readonly name: string; readonly format: 'dxf' | 'dwg' }
      let filePath: string
      let fileStats: { readonly size: number; readonly mtime: Date }
      let preloadedBytes: Buffer | undefined
      let responsePath: string | null
      let mtimeIso: string | null
      let tempUploadPath: string | undefined
      let backgroundFullIndex = payload.backgroundFullIndex
      if (payload.source !== undefined) {
        const resolved = await resolveFileSourceRequest(payload, {
          capabilities: fileIoCapabilities,
          maxBytes: fileIoCapabilities.maxUploadBytes,
        })
        if (resolved.ok !== true) {
          const frame = fileSourceFailure(resolved.error)
          json(response, frame.status, frame.body)
          return
        }
        const label = resolved.path === undefined ? resolved.name : basename(resolved.path)
        const resolvedName = resolveDraftFileName(label)
        if (resolvedName.ok !== true) {
          json(response, 400, { error: resolvedName.message })
          return
        }
        name = resolvedName
        preloadedBytes = Buffer.from(resolved.bytes)
        responsePath = resolved.path ?? null
        mtimeIso = resolved.path === undefined ? null : statSync(resolved.path).mtime.toISOString()
        fileStats = {
          size: preloadedBytes.byteLength,
          mtime: resolved.path === undefined ? new Date(0) : statSync(resolved.path).mtime,
        }
        if (name.format === 'dwg' && resolved.path === undefined) {
          // 上传的 DWG 没有可交给 sidecar 的路径：落到图纸目录的临时文件，
          // 打开完成后立即删除；这种来源不支持后台全量索引（临时路径会先消失）。
          tempUploadPath = join(
            DRAFT_DIR,
            `.bio-upload-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.dwg`,
          )
          // `/api/draft/files` 尚未被访问时 DRAFT_DIR 可能还不存在；临时上传
          // 文件必须自己保证目录存在，不能依赖列表接口先被调用。
          mkdirSync(DRAFT_DIR, { recursive: true })
          writeFileSync(tempUploadPath, preloadedBytes)
          filePath = tempUploadPath
          backgroundFullIndex = false
        } else {
          filePath = resolved.path ?? ''
        }
      } else {
        const resolvedName = resolveDraftFileName(payload.name)
        if (resolvedName.ok !== true) {
          json(response, 400, { error: resolvedName.message })
          return
        }
        name = resolvedName
        filePath = draftFilePath(name.name)
        if (!existsSync(filePath)) {
          json(response, 404, { error: draftMissingMessage('open', filePath) })
          return
        }
        const stats = statSync(filePath)
        fileStats = { size: stats.size, mtime: stats.mtime }
        responsePath = filePath
        mtimeIso = stats.mtime.toISOString()
      }
      const cleanupTempUpload = () => {
        if (tempUploadPath === undefined) return
        try {
          unlinkSync(tempUploadPath)
        } catch {
          // 临时文件清理失败不覆盖原始结果；它不参与任何图纸索引。
        }
      }
      const plan = planDraftOpen({
        endpoint: 'open',
        name: name.name,
        format: name.format,
        bytes: fileStats.size,
        sidecarAvailable: host.ctx.cad.dwgSidecarAvailable,
        maxEntities: payload.maxEntities,
        layers: payload.layers,
        backgroundFullIndex,
        blocksMode: payload.blocksMode,
        groups: payload.groups,
      })
      if (plan.ok !== true) {
        cleanupTempUpload()
        // 缺 sidecar 是"环境未配置"，不是文件错误：503 + 安装步骤；
        // 参数错误是 400。两者都保留原文，前端直接显示。
        json(response, plan.code === 'draft-sidecar-unavailable' ? 503 : 400, {
          error: plan.message,
          code: plan.code,
          ...(plan.install === undefined ? {} : { install: plan.install }),
        })
        return
      }

      if (plan.route === 'wasm') {
        // DXF：保持既有 wasm 路径（读字节 → draft_io）。
        try {
          const bytes = preloadedBytes ?? (await readFile(filePath))
          const started = Date.now()
          const document = await host.ctx.cad.open(bytes)
          json(response, 200, {
            name: name.name,
            title: name.name,
            path: responsePath,
            mtime: mtimeIso,
            bytes: fileStats.size,
            backend: host.ctx.cad.backend,
            version: host.ctx.cad.version,
            source: 'wasm',
            elapsedMs: Date.now() - started,
            format: document.format,
            insunits: document.insunits,
            fileFormat: 'dxf',
            readOnly: document.format === 'dwg',
            truncated: false,
            totalEntities: document.entities().length,
            emittedEntities: document.entities().length,
            maxEntities: null,
            layersRequested: [],
            notice: null,
            layers: document.layers,
            // P325：图层颜色是文档数据（图表层颜色），随图纸一起交给客户端。
            layerColors: document.layerColors,
            bbox: document.bbox,
            skipped: document.skipped,
            entities: document.entities(),
            // P317：块 / 布局 / 外部参照 / 编组随图纸一起返回，客户端据此复原
            // 真实 DXF 结构（而不是把它们当成会话状态）。
            blocks: document.blocks,
            layouts: document.layouts,
            xrefs: document.xrefs,
            groups: document.groups,
            // 样式表 + 当前样式：browser 打开后新建标注/文字按当前样式，渲染按
            // 各图元的样式名查表（缺失回退 Standard）。
            dimStyles: document.dimStyles,
            textStyles: document.textStyles,
            dimStyleCurrent: document.dimStyleCurrent,
            textStyleCurrent: document.textStyleCurrent,
            // 2D-B：DXF 走 wasm，块定义整份读入（旧路径不变），这里给同形字段，
            // 客户端不需要按格式分支。
            blocksMode: 'all',
            blockEntitiesSkipped: 0,
            blockCatalog: draftBlockCatalog(document.blocks, document.entities()),
            groupImport: null,
          })
        } catch (error) {
          json(response, 422, {
            error: `打开图纸失败：${filePath}；原始错误：${error instanceof Error ? error.message : String(error)}`,
          })
        }
        return
      }

      // DWG：**把路径交给 sidecar**，不把 218MB 读进 Node。
      try {
        const started = Date.now()
        const loaded = await host.ctx.cad.openDwgFile(filePath, {
          // maxEntities = null 表示不设上限（全量），此时不传参数。
          ...(plan.limits.maxEntities === null
            ? {}
            : { maxEntities: plan.limits.maxEntities }),
          ...(plan.limits.layers.length === 0 ? {} : { layers: plan.limits.layers }),
          // 2D-B：块模式与编组是显式参数（默认策略已在 planDraftOpen 决定）。
          blocksMode: plan.limits.blocksMode,
          groups: plan.limits.groups,
          stats: true,
        })
        const document = loaded.document
        const done = loaded.done
        // 后台全量索引：只把入口/状态留好，本任务不把它做成真正的块索引。
        const background = plan.limits.backgroundFullIndex
          ? (() => {
              const job = startDraftBackgroundIndex(name.name, filePath)
              return {
                requested: true,
                status: job.status,
                startedAt: job.startedAt,
                statusUrl: `/api/draft/index?name=${encodeURIComponent(name.name)}`,
              }
            })()
          : { requested: false, status: 'not-requested' }
        json(response, 200, {
          name: name.name,
          title: name.name,
          path: responsePath,
          mtime: mtimeIso,
          bytes: fileStats.size,
          backend: 'native-sidecar',
          version: host.ctx.cad.version,
          source: 'sidecar',
          elapsedMs: Math.round(done.elapsedMs),
          serverElapsedMs: Date.now() - started,
          parseMs: Math.round(done.parseMs),
          format: document.format,
          insunits: document.insunits,
          fileFormat: 'dwg',
          // 只有解析结果真的是 DWG 才只读；扩展名是 .dwg、内容是 DXF 时按实际格式。
          readOnly: document.format === 'dwg',
          truncated: done.truncated,
          totalEntities: done.totalEntities,
          emittedEntities: done.emittedEntities,
          topLevelEntities: done.entities,
          blockEntities: done.blockEntities,
          maxEntities: plan.limits.maxEntities,
          layersRequested: plan.limits.layers,
          backgroundFullIndex: background,
          notice: plan.notice,
          serverRssBytes: process.memoryUsage().rss,
          sidecar: loaded.stats ?? null,
          layers: document.layers,
          layerColors: document.layerColors,
          bbox: document.bbox,
          skipped: document.skipped,
          entities: document.entities(),
          blocks: document.blocks,
          layouts: document.layouts,
          xrefs: document.xrefs,
          groups: document.groups,
          dimStyles: document.dimStyles,
          textStyles: document.textStyles,
          dimStyleCurrent: document.dimStyleCurrent,
          textStyleCurrent: document.textStyleCurrent,
          // 2D-B：块模式 / 跳过的块内图元 / 块名清单 / 编组导入报告。
          blocksMode: plan.limits.blocksMode,
          groupsRequested: plan.limits.groups,
          blockEntitiesSkipped: done.blockEntitiesSkipped,
          blockCatalog: done.blockNames,
          groupImport: loaded.groups ?? null,
        })
      } catch (error) {
        json(response, 422, {
          error:
            `打开 DWG 失败：${responsePath ?? name.name}；原始错误：` +
            `${error instanceof Error ? error.message : String(error)}`,
          hint: DWG_SIDECAR_HINT,
        })
      } finally {
        cleanupTempUpload()
      }
      return
    }

    /*
     * 按需加载块定义（2D-B）：`blocksMode:"top-level"` 首屏之后，客户端按名字
     * 拉 1–3 个块。DWG 走 sidecar `--block-names`（只收集 block 行、不组装整图）；
     * DXF 保持既有 wasm 路径（读整份再筛选），旧行为不变。
     *
     * 请求：{"name":"图纸文件名","blocks":["B1","B2"]}（`names` 也接受）。
     * 部分找到返回 200 + missing；一个都没找到才 404（带候选清单）。
     */
    if (url.pathname === '/api/draft/blocks' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, {
          error: `当前配置（${profileId}）没有装配 CAD 插件，无法按需加载块定义。`,
        })
        return
      }
      const body = await readBody(request)
      let payload: { name?: unknown; blocks?: unknown; names?: unknown } = {}
      try {
        payload = body ? (JSON.parse(body) as typeof payload) : {}
      } catch {
        json(response, 400, {
          error:
            '请求体不是合法 JSON；按需加载块需要 {"name":"<文件名>",' +
            '"blocks":["块名"]}（`names` 也接受）。',
        })
        return
      }
      const requested = draftBlocksRequest(payload)
      if (requested.ok !== true) {
        json(response, 400, { error: requested.message })
        return
      }
      const name = resolveDraftFileName(payload.name)
      if (name.ok !== true) {
        json(response, 400, { error: name.message })
        return
      }
      const filePath = draftFilePath(name.name)
      if (!existsSync(filePath)) {
        json(response, 404, { error: draftMissingMessage('open', filePath) })
        return
      }
      const started = Date.now()

      // DXF：既有 wasm 路径（块定义本来就整份读入），按名字筛选即可。
      if (name.format === 'dxf') {
        try {
          const bytes = await readFile(filePath)
          const document = await host.ctx.cad.open(bytes)
          const selected = selectDraftBlocks(document.blocks, requested.names)
          const blockCatalog = draftBlockCatalog(document.blocks, document.entities())
          if (selected.blocks.length === 0) {
            json(response, 404, {
              error: draftBlocksNotFoundMessage(name.name, selected.missing, blockCatalog),
              missing: selected.missing,
              blockCatalog,
            })
            return
          }
          json(response, 200, {
            name: name.name,
            path: filePath,
            source: 'wasm',
            format: document.format,
            insunits: document.insunits,
            elapsedMs: Date.now() - started,
            blocks: selected.blocks,
            missing: selected.missing,
            blockCatalog,
            blockEntitiesSkipped: 0,
          })
        } catch (error) {
          json(response, 422, {
            error:
              `按需加载块失败：${filePath}；原始错误：` +
              `${error instanceof Error ? error.message : String(error)}`,
          })
        }
        return
      }

      if (host.ctx.cad.dwgSidecarAvailable !== true) {
        json(response, 503, {
          error:
            '按需加载 DWG 的块定义需要原生 draft-sidecar：未找到可执行文件' +
            '（DRAFT_SIDECAR_BIN 与随包路径都没有）。不会回退到 wasm。',
          install: [...DRAFT_SIDECAR_INSTALL_STEPS],
        })
        return
      }
      try {
        const loaded = await host.ctx.cad.loadDwgBlocks(filePath, requested.names)
        const blockCatalog = loaded.done.blockNames
        if (loaded.blocks.length === 0) {
          json(response, 404, {
            error: draftBlocksNotFoundMessage(name.name, loaded.missing, blockCatalog),
            missing: loaded.missing,
            blockCatalog,
          })
          return
        }
        json(response, 200, {
          name: name.name,
          path: filePath,
          source: 'sidecar',
          format: 'dwg',
          elapsedMs: Date.now() - started,
          parseMs: Math.round(loaded.done.parseMs),
          blocks: loaded.blocks,
          missing: loaded.missing,
          blockCatalog,
          blockEntitiesSkipped: loaded.done.blockEntitiesSkipped,
          truncated: loaded.done.truncated,
        })
      } catch (error) {
        json(response, 422, {
          error:
            `按需加载块失败：${filePath}；原始错误：` +
            `${error instanceof Error ? error.message : String(error)}`,
          hint: DWG_SIDECAR_HINT,
        })
      }
      return
    }

    if (
      (url.pathname === '/api/draft/save-as' || url.pathname === '/api/draft/save-to') &&
      request.method === 'POST'
    ) {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件，无法保存图纸。` })
        return
      }
      const body = await readBody(request)
      let payload: {
        name?: unknown
        layers?: unknown
        layerColors?: unknown
        insunits?: unknown
        entities?: unknown
        blocks?: unknown
        layouts?: unknown
        xrefs?: unknown
        groups?: unknown
        dimStyles?: unknown
        textStyles?: unknown
        dimStyleCurrent?: unknown
        textStyleCurrent?: unknown
        /** M2：可选保存目标（本机路径 / 下载）；缺省保持图纸目录行为。 */
        sink?: unknown
      } = {}
      try {
        payload = body ? (JSON.parse(body) as typeof payload) : {}
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON；保存需要 {"name":"<文件名>","layers":[…],"entities":[…]}。' })
        return
      }
      // M2：`sink` 只在 save-as 上生效（save-to 是内部图纸目录写回，不接目标）。
      const sinkParsed =
        url.pathname === '/api/draft/save-as'
          ? resolveFileSink(payload.sink)
          : { ok: true as const, sink: undefined }
      if (sinkParsed.ok !== true) {
        const frame = fileSinkFailure(sinkParsed.error)
        json(response, frame.status, frame.body)
        return
      }
      const sink = sinkParsed.sink
      // 写回只支持 DXF（DWG 只读）：白名单收窄在这里，错误原文给用户。
      // 路径目标时文件名以目标路径为准（用户可能选了不同的名字）。
      const requestedName =
        typeof payload.name === 'string' && payload.name.trim() !== ''
          ? payload.name
          : sink?.kind === 'path'
            ? basename(sink.path)
            : payload.name
      const name = resolveDraftFileName(requestedName, { formats: ['dxf'] })
      if (name.ok !== true) {
        json(response, 400, { error: name.message })
        return
      }
      if (!Array.isArray(payload.entities) || payload.entities.length === 0) {
        json(response, 400, { error: '没有可写出的图元' })
        return
      }
      const insunits = parseDraftInsunits(payload.insunits)
      if (insunits.ok !== true) {
        json(response, 400, { error: insunits.message })
        return
      }
      const started = Date.now()
      let bytes: Uint8Array
      // 悬空样式引用 → 回退 Standard + warning（不因一条坏引用丢掉整张图）。
      const styleReport = normalizeStyleReferences({
        layers: Array.isArray(payload.layers) ? (payload.layers as string[]) : [],
        entities: payload.entities as never,
        ...(Array.isArray(payload.dimStyles)
          ? { dimStyles: payload.dimStyles as never }
          : {}),
        ...(Array.isArray(payload.textStyles)
          ? { textStyles: payload.textStyles as never }
          : {}),
        ...(typeof payload.dimStyleCurrent === 'string'
          ? { dimStyleCurrent: payload.dimStyleCurrent }
          : {}),
        ...(typeof payload.textStyleCurrent === 'string'
          ? { textStyleCurrent: payload.textStyleCurrent }
          : {}),
      })
      try {
        bytes = await host.ctx.cad.save({
          layers: styleReport.input.layers,
          ...(Array.isArray(payload.layerColors)
            ? { layerColors: payload.layerColors as never }
            : {}),
          ...(insunits.value === undefined ? {} : { insunits: insunits.value }),
          entities: styleReport.input.entities as never,
          ...(Array.isArray(payload.blocks) ? { blocks: payload.blocks as never } : {}),
          ...(Array.isArray(payload.layouts) ? { layouts: payload.layouts as never } : {}),
          ...(Array.isArray(payload.xrefs) ? { xrefs: payload.xrefs as never } : {}),
          ...(Array.isArray(payload.groups) ? { groups: payload.groups as never } : {}),
          dimStyles: styleReport.input.dimStyles,
          textStyles: styleReport.input.textStyles,
          dimStyleCurrent: styleReport.input.dimStyleCurrent,
          textStyleCurrent: styleReport.input.textStyleCurrent,
        })
      } catch (error) {
        // 未支持的图元类型必须把错误透出去，不能假装保存成功
        json(response, 422, {
          error: error instanceof Error ? error.message : String(error),
        })
        return
      }
      // M2：带目标时不再写服务器图纸目录（路径 = roots 内原子写；下载 = 回字节）。
      const draftPayload = {
        name: name.name,
        bytes: bytes.length,
        elapsedMs: Date.now() - started,
        ...(styleReport.warnings.length === 0 ? {} : { warnings: styleReport.warnings }),
        dimStyleCurrent: styleReport.input.dimStyleCurrent,
        textStyleCurrent: styleReport.input.textStyleCurrent,
        dimStyleCount: styleReport.input.dimStyles?.length ?? 0,
        textStyleCount: styleReport.input.textStyles?.length ?? 0,
      }
      if (sink !== undefined && sink.kind === 'path') {
        const frame = await respondExportWithSink({
          sink,
          status: 200,
          body: draftPayload,
          bytes,
          filename: name.name,
          capabilities: fileIoCapabilities,
        })
        json(response, frame.status, frame.body)
        return
      }
      if (sink !== undefined && sink.kind === 'download') {
        // 用户明确选下载：与 `/api/draft/save` 同一形状（base64 字节，客户端落盘）。
        json(response, 200, {
          ...draftPayload,
          data: Buffer.from(bytes).toString('base64'),
        })
        return
      }
      const targetPath = join(DRAFT_DIR, name.name)
      try {
        mkdirSync(DRAFT_DIR, { recursive: true })
        // 同目录临时文件 + rename：写入一半被杀不会留下半个 DXF。
        const tempPath = `${targetPath}.${process.pid}-${Date.now()}.tmp`
        try {
          writeFileSync(tempPath, bytes)
          renameSync(tempPath, targetPath)
        } catch (error) {
          try {
            unlinkSync(tempPath)
          } catch {
            // 临时文件可能根本没创建
          }
          throw error
        }
        json(response, 200, {
          ...draftPayload,
          path: targetPath,
        })
      } catch (error) {
        json(response, 422, {
          error:
            `保存图纸失败：${targetPath}；原始错误：` +
            `${error instanceof Error ? error.message : String(error)}`,
        })
      }
      return
    }

    // 外部参照：真实读取磁盘上的 DXF/DWG，返回图元让客户端只读渲染。
    // 缺失时给"文件在哪、怎么办"的可操作错误（不伪造参照）。
    if (url.pathname === '/api/draft/xref' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件，无法附着外部参照。` })
        return
      }
      const body = await readBody(request)
      let payload: {
        name?: unknown
        maxEntities?: unknown
        layers?: unknown
        blocksMode?: unknown
        groups?: unknown
      } = {}
      try {
        payload = body ? (JSON.parse(body) as typeof payload) : {}
      } catch {
        json(response, 400, {
          error:
            '请求体不是合法 JSON；外部参照需要 {"name":"<文件名>",' +
            '"maxEntities"?:200000,"layers"?:["Part"],"blocksMode"?:"top-level","groups"?:true}。',
        })
        return
      }
      const name = resolveDraftFileName(payload.name)
      if (name.ok !== true) {
        json(response, 400, { error: name.message })
        return
      }
      const filePath = draftFilePath(name.name)
      if (!existsSync(filePath)) {
        json(response, 404, { error: draftMissingMessage('xref', filePath) })
        return
      }
      const fileStats = statSync(filePath)
      const plan = planDraftOpen({
        endpoint: 'xref',
        name: name.name,
        format: name.format,
        bytes: fileStats.size,
        sidecarAvailable: host.ctx.cad.dwgSidecarAvailable,
        maxEntities: payload.maxEntities,
        layers: payload.layers,
        blocksMode: payload.blocksMode,
        groups: payload.groups,
      })
      if (plan.ok !== true) {
        json(response, plan.code === 'draft-sidecar-unavailable' ? 503 : 400, {
          error: plan.message,
          code: plan.code,
          ...(plan.install === undefined ? {} : { install: plan.install }),
        })
        return
      }

      if (plan.route === 'wasm') {
        try {
          const bytes = await readFile(filePath)
          const started = Date.now()
          const document = await host.ctx.cad.open(bytes)
          json(response, 200, {
            name: name.name,
            path: filePath,
            mtime: fileStats.mtime.toISOString(),
            bytes: fileStats.size,
            backend: host.ctx.cad.backend,
            version: host.ctx.cad.version,
            source: 'wasm',
            elapsedMs: Date.now() - started,
            format: document.format,
            insunits: document.insunits,
            fileFormat: 'dxf',
            readOnly: document.format === 'dwg',
            truncated: false,
            totalEntities: document.entities().length,
            emittedEntities: document.entities().length,
            maxEntities: null,
            layersRequested: [],
            notice: null,
            layers: document.layers,
            layerColors: document.layerColors,
            skipped: document.skipped,
            entities: document.entities(),
            blocks: document.blocks,
            layouts: document.layouts,
            xrefs: document.xrefs,
            groups: document.groups,
            blocksMode: 'all',
            blockEntitiesSkipped: 0,
            blockCatalog: draftBlockCatalog(document.blocks, document.entities()),
            groupImport: null,
          })
        } catch (error) {
          json(response, 422, {
            error:
              `读取外部参照失败：${filePath}；原始错误：` +
              `${error instanceof Error ? error.message : String(error)}`,
          })
        }
        return
      }

      // DWG 参照：同一套 sidecar 与默认截断策略（首屏不阻塞）。
      try {
        const started = Date.now()
        const loaded = await host.ctx.cad.openDwgFile(filePath, {
          ...(plan.limits.maxEntities === null
            ? {}
            : { maxEntities: plan.limits.maxEntities }),
          ...(plan.limits.layers.length === 0 ? {} : { layers: plan.limits.layers }),
          blocksMode: plan.limits.blocksMode,
          groups: plan.limits.groups,
          stats: true,
        })
        const document = loaded.document
        const done = loaded.done
        json(response, 200, {
          name: name.name,
          path: filePath,
          mtime: fileStats.mtime.toISOString(),
          bytes: fileStats.size,
          backend: 'native-sidecar',
          version: host.ctx.cad.version,
          source: 'sidecar',
          elapsedMs: Math.round(done.elapsedMs),
          serverElapsedMs: Date.now() - started,
          parseMs: Math.round(done.parseMs),
          format: document.format,
          insunits: document.insunits,
          fileFormat: 'dwg',
          readOnly: document.format === 'dwg',
          truncated: done.truncated,
          totalEntities: done.totalEntities,
          emittedEntities: done.emittedEntities,
          topLevelEntities: done.entities,
          blockEntities: done.blockEntities,
          maxEntities: plan.limits.maxEntities,
          layersRequested: plan.limits.layers,
          notice: plan.notice,
          serverRssBytes: process.memoryUsage().rss,
          sidecar: loaded.stats ?? null,
          layers: document.layers,
          layerColors: document.layerColors,
          skipped: document.skipped,
          entities: document.entities(),
          blocks: document.blocks,
          layouts: document.layouts,
          xrefs: document.xrefs,
          groups: document.groups,
          blocksMode: plan.limits.blocksMode,
          groupsRequested: plan.limits.groups,
          blockEntitiesSkipped: done.blockEntitiesSkipped,
          blockCatalog: done.blockNames,
          groupImport: loaded.groups ?? null,
        })
      } catch (error) {
        json(response, 422, {
          error:
            `读取外部参照失败：${filePath}；原始错误：` +
            `${error instanceof Error ? error.message : String(error)}`,
          hint: DWG_SIDECAR_HINT,
        })
      }
      return
    }

    if (url.pathname === '/api/draft') {
      if (!capabilities.cad) {
        json(response, 503, {
          error: `当前配置（${profileId}）没有装配 CAD 插件，无法读取图纸。`,
        })
        return
      }
      const name = url.searchParams.get('name') ?? 'plan'
      const fixture = DRAFT_FIXTURES[name as keyof typeof DRAFT_FIXTURES]
      if (!fixture) {
        json(response, 404, { error: `未知图纸：${name}` })
        return
      }
      const bytes = await readFile(join(DRAFT_FIXTURES_DIR, fixture.file))
      const started = Date.now()
      const document = await host.ctx.cad.open(bytes)
      json(response, 200, {
        name,
        title: fixture.title,
        backend: host.ctx.cad.backend,
        version: host.ctx.cad.version,
        elapsedMs: Date.now() - started,
        format: document.format,
        insunits: document.insunits,
        layers: document.layers,
        layerColors: document.layerColors,
        bbox: document.bbox,
        skipped: document.skipped,
        entities: document.entities(),
        blocks: document.blocks,
        layouts: document.layouts,
        xrefs: document.xrefs,
        groups: document.groups,
        dimStyles: document.dimStyles,
        textStyles: document.textStyles,
        dimStyleCurrent: document.dimStyleCurrent,
        textStyleCurrent: document.textStyleCurrent,
      })
      return
    }

    if (url.pathname === '/api/draft/save' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件，无法写出图纸。` })
        return
      }
      const payload = (await readJsonBody(request)) as {
        layers?: string[]
        layerColors?: unknown[]
        insunits?: unknown
        entities?: unknown[]
        blocks?: unknown[]
        layouts?: unknown[]
        xrefs?: unknown[]
        groups?: unknown[]
        dimStyles?: unknown[]
        textStyles?: unknown[]
        dimStyleCurrent?: unknown
        textStyleCurrent?: unknown
        /** M2：可选保存目标（本机路径 / 下载）；缺省仍是"回字节给客户端下载"。 */
        sink?: unknown
      }
      // M2：sink 形状错误在生成 DXF 之前就拒绝（不白算一遍字节）。
      const sinkParsed = resolveFileSink(payload.sink)
      if (sinkParsed.ok !== true) {
        const frame = fileSinkFailure(sinkParsed.error)
        json(response, frame.status, frame.body)
        return
      }
      const sink = sinkParsed.sink
      if (!Array.isArray(payload.entities) || payload.entities.length === 0) {
        json(response, 400, { error: '没有可写出的图元' })
        return
      }
      const insunits = parseDraftInsunits(payload.insunits)
      if (insunits.ok !== true) {
        json(response, 400, { error: insunits.message })
        return
      }
      const started = Date.now()
      const styleReport = normalizeStyleReferences({
        layers: payload.layers ?? [],
        entities: payload.entities as never,
        ...(Array.isArray(payload.dimStyles)
          ? { dimStyles: payload.dimStyles as never }
          : {}),
        ...(Array.isArray(payload.textStyles)
          ? { textStyles: payload.textStyles as never }
          : {}),
        ...(typeof payload.dimStyleCurrent === 'string'
          ? { dimStyleCurrent: payload.dimStyleCurrent }
          : {}),
        ...(typeof payload.textStyleCurrent === 'string'
          ? { textStyleCurrent: payload.textStyleCurrent }
          : {}),
      })
      try {
        const bytes = await host.ctx.cad.save({
          layers: styleReport.input.layers,
          ...(Array.isArray(payload.layerColors)
            ? { layerColors: payload.layerColors as never }
            : {}),
          ...(insunits.value === undefined ? {} : { insunits: insunits.value }),
          entities: styleReport.input.entities as never,
          ...(Array.isArray(payload.blocks) ? { blocks: payload.blocks as never } : {}),
          ...(Array.isArray(payload.layouts) ? { layouts: payload.layouts as never } : {}),
          ...(Array.isArray(payload.xrefs) ? { xrefs: payload.xrefs as never } : {}),
          ...(Array.isArray(payload.groups) ? { groups: payload.groups as never } : {}),
          dimStyles: styleReport.input.dimStyles,
          textStyles: styleReport.input.textStyles,
          dimStyleCurrent: styleReport.input.dimStyleCurrent,
          textStyleCurrent: styleReport.input.textStyleCurrent,
        })
        // M2：路径目标是写盘（原子、roots 内），其余仍是"回字节给客户端下载"。
        const draftBody = {
          bytes: bytes.length,
          elapsedMs: Date.now() - started,
          ...(styleReport.warnings.length === 0 ? {} : { warnings: styleReport.warnings }),
          dimStyleCurrent: styleReport.input.dimStyleCurrent,
          textStyleCurrent: styleReport.input.textStyleCurrent,
          dimStyleCount: styleReport.input.dimStyles?.length ?? 0,
          textStyleCount: styleReport.input.textStyles?.length ?? 0,
        }
        if (sink !== undefined && sink.kind === 'path') {
          const frame = await respondExportWithSink({
            sink,
            status: 200,
            body: draftBody,
            bytes,
            filename: 'drawing.dxf',
            capabilities: fileIoCapabilities,
          })
          json(response, frame.status, frame.body)
          return
        }
        json(response, 200, {
          ...draftBody,
          /** base64：避免在 JSON 里塞二进制数组 */
          data: Buffer.from(bytes).toString('base64'),
        })
      } catch (error) {
        // 未支持的图元类型必须把错误透出去，不能假装成功
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    // 求交 + 切分（列式二进制）：服务端只转发字节，不做任何解析
    if (url.pathname === '/api/draft/break-at-intersections-bytes' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件。` })
        return
      }
      const body = await readBodyBytes(request)
      if (body.length === 0) {
        json(response, 400, { error: '没有收到图元数据' })
        return
      }
      try {
        const result = host.ctx.cad.breakAtIntersectionsBytes(new Uint8Array(body))
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
        })
        response.end(Buffer.from(result))
      } catch (error) {
        json(response, 503, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    // ── 场景会话：图元留在 wasm 内存里，后续调用只传句柄 ──
    if (url.pathname === '/api/draft/scene' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件。` })
        return
      }
      const body = await readBodyBytes(request)
      if (body.length === 0) {
        json(response, 400, { error: '没有收到图元数据' })
        return
      }
      try {
        const handle = host.ctx.cad.createScene(new Uint8Array(body))
        json(response, 200, { handle })
      } catch (error) {
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (url.pathname === '/api/draft/scene/drop' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件。` })
        return
      }
      const payload = (await readJsonBody(request)) as { handle?: number }
      if (typeof payload.handle !== 'number') {
        json(response, 400, { error: '缺少 handle' })
        return
      }
      json(response, 200, { dropped: host.ctx.cad.dropScene(payload.handle) })
      return
    }

    if (url.pathname === '/api/draft/scene/break' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件。` })
        return
      }
      const payload = (await readJsonBody(request)) as { handle?: number }
      if (typeof payload.handle !== 'number') {
        json(response, 400, { error: '缺少 handle' })
        return
      }
      const started = Date.now()
      try {
        const result = host.ctx.cad.sceneBreakAtIntersections(payload.handle)
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
          'x-elapsed-ms': String(Date.now() - started),
        })
        response.end(Buffer.from(result))
      } catch (error) {
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    for (const [endpoint, kind] of [
      ['/api/draft/scene/trim', 'trim'],
      ['/api/draft/scene/extend', 'extend'],
    ] as const) {
      if (url.pathname !== endpoint || request.method !== 'POST') continue
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件。` })
        return
      }
      const payload = (await readJsonBody(request)) as {
        handle?: number
        targets?: number[]
        boundaries?: number[]
      }
      if (typeof payload.handle !== 'number') {
        json(response, 400, { error: '缺少 handle' })
        return
      }
      if (!Array.isArray(payload.targets) || payload.targets.length === 0) {
        json(response, 400, { error: '没有目标图元' })
        return
      }
      if (!Array.isArray(payload.boundaries) || payload.boundaries.length === 0) {
        json(response, 400, { error: '没有边界图元' })
        return
      }
      const started = Date.now()
      try {
        const result =
          kind === 'trim'
            ? host.ctx.cad.sceneTrimOuter(payload.handle, payload.targets, payload.boundaries)
            : host.ctx.cad.sceneExtendEnds(payload.handle, payload.targets, payload.boundaries)
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
          'x-elapsed-ms': String(Date.now() - started),
        })
        response.end(Buffer.from(result))
      } catch (error) {
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    // 求交 + 切分（一次调用）：省掉一整趟实体序列化，客户端少一个往返
    if (url.pathname === '/api/draft/break-at-intersections' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件。` })
        return
      }
      const payload = (await readJsonBody(request)) as { entities?: unknown[] }
      if (!Array.isArray(payload.entities) || payload.entities.length === 0) {
        json(response, 400, { error: '没有可求交的图元' })
        return
      }
      const started = Date.now()
      try {
        const result = host.ctx.cad.breakAtIntersections(payload.entities as DraftGeometryEntity[])
        json(response, 200, { ...result, elapsedMs: Date.now() - started })
      } catch (error) {
        json(response, 503, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    // ── AI 项目权限（ADR-0084）：按项目 id + canonical 路径存宿主侧 ──
    if (url.pathname === '/api/ai/permission') {
      if (request.method === 'GET') {
        try {
          const state = aiPermissions.get(url.searchParams.get('projectId'))
          json(response, 200, { ok: true, ...state })
        } catch (error) {
          const failure = aiPermissionFailureOf(error)
          if (failure !== null) {
            json(response, failure.status, {
              error: { code: failure.code, message: failure.message },
            })
            return
          }
          throw error
        }
        return
      }
      if (request.method === 'POST') {
        let payload: unknown
        try {
          const body = await readBody(request)
          payload = body === '' ? {} : JSON.parse(body)
        } catch (error) {
          json(response, 400, {
            error: {
              code: 'ai-permission-invalid-json',
              message: `请求体不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
            },
          })
          return
        }
        if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
          json(response, 400, {
            error: {
              code: 'ai-permission-body-invalid',
              message: '请求体必须是 JSON 对象：{"projectId":"…","level":"read|edit|project"}。',
            },
          })
          return
        }
        const record = payload as Record<string, unknown>
        try {
          const state = aiPermissions.set(record['projectId'], record['level'])
          json(response, 200, { ok: true, ...state })
        } catch (error) {
          const failure = aiPermissionFailureOf(error)
          if (failure !== null) {
            json(response, failure.status, {
              error: { code: failure.code, message: failure.message },
            })
            return
          }
          throw error
        }
        return
      }
      json(response, 405, {
        error: {
          code: 'method-not-allowed',
          message: '/api/ai/permission 只接受 GET（读取）与 POST（设置）。',
          field: 'method',
        },
      })
      return
    }

    // ── AI 助手：密钥只在服务端，浏览器拿不到 ──
    if (url.pathname === '/api/ai/status') {
      if (!capabilities.ai) {
        json(response, 200, {
          configured: false,
          provider: null,
          providerLabel: null,
          model: null,
          reason: `当前配置（${profileId}）没有装配 AI 插件。`,
          speech: speechStatusOf(),
          images: aiImagesStatusOf(),
        })
        return
      }
      json(response, 200, {
        configured: host.ctx.ai.configured,
        provider: host.ctx.ai.provider,
        providerLabel: host.ctx.ai.providerLabel,
        model: host.ctx.ai.model,
        ...(host.ctx.ai.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: host.ctx.ai.reasoningEffort }),
        ...(host.ctx.ai.contextWindow === undefined
          ? {}
          : { contextWindow: host.ctx.ai.contextWindow }),
        // 坏 baseUrl 的原因直接下发（不含密钥）：面板不用等“测试连接”才提示。
        ...(host.ctx.ai.baseUrlError === undefined
          ? {}
          : { baseUrlError: host.ctx.ai.baseUrlError }),
        // 手册篇数：面板把它塞进动态上下文（“手册主题：N 个”），不写死静态提示词。
        manualTopics: manualTopicCount(),
        speech: speechStatusOf(),
        images: aiImagesStatusOf(),
      })
      return
    }

    // 语音输入：AI 面板把录好的规范 WAV 发到这里，转写后只返回文本。
    // 音频不落盘，ASR 的密钥/提供方配置只存在于服务端。
    if (url.pathname === '/api/ai/transcribe' && request.method === 'POST') {
      if (!capabilities.ai) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 AI 插件。` })
        return
      }
      const speech = currentSpeech()
      if (speech === undefined) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配语音识别插件。` })
        return
      }
      if (!speech.configured) {
        json(response, 503, { error: speech.unavailableReason ?? '语音识别尚未配置。' })
        return
      }
      const mediaType = String(request.headers['content-type'] ?? '')
        .split(';')[0]
        ?.trim()
        .toLowerCase()
      if (mediaType !== 'audio/wav') {
        json(response, 415, { error: '语音输入只接受 audio/wav 录音。' })
        return
      }

      let body: Buffer
      try {
        body = await readBodyBytes(request, speech.maxBytes)
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
          json(response, 413, { error: '录音超过语音输入的大小上限。' })
          return
        }
        throw error
      }
      if (body.byteLength === 0) {
        json(response, 400, { error: '录音为空。' })
        return
      }

      const abort = new AbortController()
      const onClose = () => {
        if (response.writableEnded !== true) abort.abort()
      }
      response.on('close', onClose)
      request.on('aborted', onClose)
      try {
        const result = await speech.transcribe(body, { signal: abort.signal })
        json(response, 200, {
          text: result.text,
          ...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
          audioSeconds: result.audioSeconds,
        })
      } catch (error) {
        if (response.writableEnded === true) return
        const classified =
          error instanceof Error && typeof (error as { status?: unknown }).status === 'number'
            ? (error as Error & { status: number; code?: unknown })
            : null
        if (classified !== null) {
          json(response, classified.status, {
            error: classified.message,
            ...(typeof classified.code === 'string' ? { code: classified.code } : {}),
          })
        } else {
          json(response, 502, { error: '语音识别失败，请稍后重试。' })
        }
      } finally {
        response.removeListener('close', onClose)
        request.removeListener('aborted', onClose)
      }
      return
    }

    // 图片输入：浏览器把选中图片的原始字节 POST 上来，服务端嗅探格式/尺寸后
    // 按 sha256 内容寻址存到当前项目（或夹具/未归档作用域）的 ai-images/，
    // 只返回附件引用。会话与每轮 chat 请求里因此只出现 id，base64 只在服务端
    // 拼给供应商时生成。
    if (url.pathname === '/api/ai/images' && request.method === 'POST') {
      if (!capabilities.ai) {
        writeAiImageFailure(response, {
          ok: false,
          status: 503,
          code: 'ai-unavailable',
          message: `当前配置（${profileId}）没有装配 AI 插件。`,
        })
        return
      }
      if (!host.ctx.ai.imageInput) {
        writeAiImageFailure(response, {
          ok: false,
          status: 403,
          code: 'ai-image-input-disabled',
          message: '「图片输入」已在设置中关闭；开启后再上传图片。',
        })
        return
      }
      if (!host.ctx.ai.configured) {
        writeAiImageFailure(response, {
          ok: false,
          status: 502,
          code: 'ai-not-configured',
          message: '缺少模型 API Key：请先在设置里配置模型，再上传图片。',
        })
        return
      }
      let body: Buffer
      try {
        body = await readBodyBytes(request, AI_IMAGE_LIMITS.maxBytes)
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
          writeAiImageFailure(response, {
            ok: false,
            status: 413,
            code: 'ai-image-too-large',
            message: `图片超过单张上限 ${Math.floor(AI_IMAGE_LIMITS.maxBytes / (1024 * 1024))} MB。`,
          })
          return
        }
        throw error
      }
      const name = url.searchParams.get('name')
      const projectId = url.searchParams.get('projectId')
      let imagesBaseDir: string | null
      try {
        imagesBaseDir = await aiSessionScopes.imagesBaseDir(projectId, { create: true })
      } catch (error) {
        const failure = aiScopeFailureOf(error)
        if (failure !== null) {
          writeAiImageFailure(response, {
            ok: false,
            status: failure.status,
            code: failure.code,
            message: failure.message,
          })
          return
        }
        throw error
      }
      if (imagesBaseDir === null) {
        writeAiImageFailure(response, {
          ok: false,
          status: 500,
          code: 'ai-scope-unavailable',
          message: '无法创建项目内的 AI 图片目录。',
        })
        return
      }
      const saved = await saveAiImage({
        dataDir: imagesBaseDir,
        bytes: new Uint8Array(body),
        ...(name === null ? {} : { name }),
      })
      if (!saved.ok) {
        writeAiImageFailure(response, saved)
        return
      }
      json(response, 200, { ok: true, image: saved.image })
      return
    }

    if (url.pathname.startsWith('/api/ai/images/') && request.method === 'GET') {
      if (!capabilities.ai) {
        writeAiImageFailure(response, {
          ok: false,
          status: 503,
          code: 'ai-unavailable',
          message: `当前配置（${profileId}）没有装配 AI 插件。`,
        })
        return
      }
      const id = url.pathname.slice('/api/ai/images/'.length)
      const projectId = url.searchParams.get('projectId')
      let imagesBaseDir: string | null
      try {
        imagesBaseDir = await aiSessionScopes.imagesBaseDir(projectId, { create: false })
      } catch (error) {
        const failure = aiScopeFailureOf(error)
        if (failure !== null) {
          writeAiImageFailure(response, {
            ok: false,
            status: failure.status,
            code: failure.code,
            message: failure.message,
          })
          return
        }
        throw error
      }
      if (imagesBaseDir === null) {
        writeAiImageFailure(response, {
          ok: false,
          status: 404,
          code: 'ai-image-not-found',
          message: `图片已不存在（${id}）；请重新选择图片。`,
        })
        return
      }
      const image = await readAiImage(imagesBaseDir, id)
      if (!image.ok) {
        writeAiImageFailure(response, image)
        return
      }
      binary(response, 200, image.bytes, {
        'content-type': image.mime,
        'x-content-type-options': 'nosniff',
        'content-disposition': 'inline',
        'cross-origin-resource-policy': 'same-origin',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, max-age=86400',
      })
      return
    }

    // AI 规则包（P291）：按配置选 common + 专业包，带 mtime/sha256 缓存。
    // 规则读取失败不能让 AI 整体不可用：返回空规则 + 可读错误，面板退回“只有
    // 通用规则/领域段”也能工作；但错误必须可见，不能静默假装没有规则。
    if (url.pathname === '/api/ai/rules' && request.method === 'GET') {
      // 校验/兜底在 `aiRulesResponse`：规则读不到也返回 200 + errors，不让 AI
      // 因为一个配置目录不可读就整体不可用；配置形状非法才 400。
      const result = await aiRulesResponse(aiRulesLoader, url.searchParams.get('profile') ?? '')
      json(response, result.status, result.body)
      return
    }

    if (url.pathname === '/api/ai/chat' && request.method === 'POST') {
      if (!capabilities.ai) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 AI 插件。` })
        return
      }
      let parsed: ReturnType<typeof parseChatStreamBody>
      try {
        parsed = parseChatStreamBody(await readBody(request))
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON' })
        return
      }
      if (!parsed.ok) {
        json(response, 400, { error: parsed.error })
        return
      }
      const chatHasImages = messagesHaveImages(parsed.request.messages)
      const latestHasImages = latestUserMessageHasImages(parsed.request.messages)
      if (!host.ctx.ai.imageInput && latestHasImages) {
        json(response, 403, {
          error: '「图片输入」已在设置中关闭；开启后再发送图片。',
          code: 'ai-image-input-disabled',
        })
        return
      }
      // 图片字节存在各自项目的 `.bio/ai-images` 下；没有图片，或图片输入关闭且
      // 只含历史图片（下面会降级）时，不需要解析项目，纯文本对话不会因为工作区失效而被打断。
      let chatImagesBaseDir: string | null = null
      if (chatHasImages && host.ctx.ai.imageInput) {
        try {
          chatImagesBaseDir = await aiSessionScopes.imagesBaseDir(parsed.projectId, {
            create: false,
          })
        } catch (error) {
          const failure = aiScopeFailureOf(error)
          if (failure !== null) {
            json(response, failure.status, { error: failure.message, code: failure.code })
            return
          }
          throw error
        }
        // 当前轮新图找不到目录必须报错；历史图目录缺失交给 materialize 降级。
        if (chatImagesBaseDir === null && latestHasImages) {
          json(response, 404, {
            error: '图片已不存在或已被清理；请重新选择图片。',
            code: 'ai-image-not-found',
          })
          return
        }
      }
      // 逻辑消息（attachments 引用）→ 供应商消息（content parts + data URL）；
      // 关闭图片输入时历史轮次自动降级为占位文本，避免锁死整条会话（ADR-0083 P1-7）。
      const materialized = await materializeChatMessages({
        messages: parsed.request.messages,
        dataDir: chatImagesBaseDir ?? DATA_DIR,
        allowHistoricalImages: host.ctx.ai.imageInput,
      })
      if (!materialized.ok) {
        json(response, materialized.status, {
          error: materialized.message,
          code: materialized.code,
        })
        return
      }
      try {
        let selection: ReturnType<typeof chatSelectionFor>
        if (parsed.sessionId !== undefined) {
          try {
            const sessionStore = await aiSessionScopes.store(parsed.projectId)
            selection = chatSelectionFor(
              host.ctx.ai.provider,
              sessionStore.get(parsed.sessionId)?.modelSelection,
            )
          } catch {
            // 会话查找失败不阻断请求：没有可用覆盖时跟随设置页默认值。
          }
        }
        const reply = await host.ctx.ai.chat(
          {
            messages: materialized.messages,
            ...(parsed.request.tools === undefined ? {} : { tools: parsed.request.tools }),
          },
          selection === undefined ? {} : { selection },
        )
        json(response, 200, reply)
      } catch (error) {
        const errObj = error as { status?: unknown; code?: unknown }
        const status =
          typeof errObj?.status === 'number' && errObj.status >= 400 && errObj.status <= 599
            ? errObj.status
            : 502
        const code = typeof errObj?.code === 'string' && errObj.code !== '' ? errObj.code : undefined
        json(response, status, {
          error: error instanceof Error ? error.message : String(error),
          ...(code === undefined ? {} : { code }),
        })
      }
      return
    }

    // 服务商模型目录：供设置页在选择服务商后自动填充模型、思考强度与最大上下文。
    // 与测试连接共用同一次 `GET /models` 探针，但语义是读取目录、不扣费。
    if (url.pathname === '/api/ai/models' && request.method === 'GET') {
      if (!capabilities.ai) {
        json(response, 503, {
          ok: false,
          error: `当前配置（${profileId}）没有装配 AI 插件。`,
        })
        return
      }
      const result = await aiCatalog.load(host.ctx.ai, {
        refresh: url.searchParams.get('refresh') === '1',
      })
      if (!result.ok) {
        json(response, result.status, { ok: false, error: result.error })
        return
      }
      json(response, 200, {
        ok: true,
        provider: result.catalog.provider,
        providerLabel: result.catalog.providerLabel,
        model: result.catalog.defaultModel,
        latencyMs: result.catalog.latencyMs,
        models: result.catalog.models,
      })
      return
    }

    // 测试连接：真的打一次 `GET {baseUrl}/models`（不调用 /chat，不扣费）
    if (url.pathname === '/api/ai/verify' && request.method === 'POST') {
      if (!capabilities.ai) {
        json(response, 503, {
          ok: false,
          latencyMs: 0,
          error: `当前配置（${profileId}）没有装配 AI 插件。`,
        })
        return
      }
      const result = await aiVerifyResponse(host.ctx.ai)
      json(response, result.status, result.body)
      return
    }

    // ── AI 会话运行时（ADR-0039）：先建会话，再流式对话 ──
    //
    // 设计取舍：模型返回一次 = 一个 step；step 之间由浏览器决定要不要继续
    // （工具在浏览器 / Node 两侧执行，服务端看不到完整循环）。因此服务端只存
    // 事件与快照，不驱动循环；停止由 `POST .../stop` abort 在途 provider。
    //
    // 会话、图片与当前指针都按 `projectId` 归属到项目目录（见
    // `src/ai-scoped-sessions.ts`）。不带 projectId 的旧调用仍落到 unfiled
    // 中央作用域，兼容既有验收脚本；面板会带上当前工作区 id。
    if (url.pathname === '/api/ai/session-current') {
      if (request.method !== 'GET' && request.method !== 'DELETE') {
        json(response, 404, { error: `未知的会话端点：${url.pathname}` })
        return
      }
      const requestedProfile = url.searchParams.get('profileId')
      if (!isValidProfileId(requestedProfile)) {
        json(response, 400, { error: 'profileId 形状不合法' })
        return
      }
      const projectId = url.searchParams.get('projectId')
      try {
        if (request.method === 'GET') {
          json(response, 200, {
            session: await aiSessionScopes.current(projectId, requestedProfile),
          })
        } else {
          await aiSessionScopes.clearCurrent(projectId, requestedProfile)
          json(response, 200, { ok: true })
        }
      } catch (error) {
        const failure = aiScopeFailureOf(error)
        if (failure !== null) {
          json(response, failure.status, { error: failure.message, code: failure.code })
          return
        }
        throw error
      }
      return
    }

    if (url.pathname === '/api/ai/session' && request.method === 'POST') {
      let payload: { id?: unknown; profileId?: unknown; projectId?: unknown } = {}
      try {
        payload = JSON.parse(await readBody(request)) as {
          id?: unknown
          profileId?: unknown
          projectId?: unknown
        }
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON' })
        return
      }
      if (payload.profileId !== undefined && !isValidProfileId(payload.profileId)) {
        json(response, 400, { error: 'profileId 只能包含字母、数字、下划线与短横线（1–32 位）' })
        return
      }
      if (
        payload.projectId !== undefined &&
        payload.projectId !== null &&
        typeof payload.projectId !== 'string'
      ) {
        json(response, 400, { error: 'projectId 必须是字符串' })
        return
      }
      const projectId =
        typeof payload.projectId === 'string'
          ? payload.projectId
          : payload.projectId === null
            ? null
            : url.searchParams.get('projectId')
      try {
        const snapshot = await aiSessionScopes.create(
          projectId,
          typeof payload.profileId === 'string' ? payload.profileId : undefined,
          typeof payload.id === 'string' && payload.id !== '' ? payload.id : undefined,
        )
        json(response, 200, { session: snapshot })
      } catch (error) {
        if (error instanceof AiSessionError) {
          json(response, 400, { error: error.message, code: error.code })
          return
        }
        const failure = aiScopeFailureOf(error)
        if (failure !== null) {
          json(response, failure.status, { error: failure.message, code: failure.code })
          return
        }
        throw error
      }
      return
    }

    const aiSessionRest = url.pathname.startsWith('/api/ai/session/')
      ? url.pathname.slice('/api/ai/session/'.length)
      : null
    if (aiSessionRest !== null) {
      const [rawId, action] = aiSessionRest.split('/')
      if (!isValidSessionId(rawId)) {
        json(response, 400, { error: '会话 id 形状不合法' })
        return
      }
      const sessionId = rawId
      let store: AiSessionStore
      try {
        store = await aiSessionScopes.store(url.searchParams.get('projectId'))
      } catch (error) {
        const failure = aiScopeFailureOf(error)
        if (failure !== null) {
          json(response, failure.status, { error: failure.message, code: failure.code })
          return
        }
        throw error
      }
      if (!store.has(sessionId)) {
        json(response, 404, { error: `会话 ${sessionId} 不存在或已过期。` })
        return
      }
      // 会话按专业隔离：请求带的 profileId 必须与创建时一致，否则按“不存在”
      // 处理（不回显“这是别的专业的会话”，避免跨专业探测）。
      const requestedProfile = url.searchParams.get('profileId')
      if (requestedProfile !== null) {
        if (!isValidProfileId(requestedProfile)) {
          json(response, 400, { error: 'profileId 形状不合法' })
          return
        }
        const sessionProfile = store.get(sessionId)?.profileId
        if (sessionProfile !== undefined && sessionProfile !== requestedProfile) {
          json(response, 404, { error: `会话 ${sessionId} 不存在或已过期。` })
          return
        }
      }

      if (action === undefined && request.method === 'GET') {
        const snapshot = store.get(sessionId)
        if (snapshot === undefined) {
          json(response, 404, { error: `会话 ${sessionId} 不存在。` })
          return
        }
        json(response, 200, { session: snapshot })
        return
      }

      if (action === 'events' && request.method === 'GET') {
        const after = Number(url.searchParams.get('after') ?? '0')
        const limit = Number(url.searchParams.get('limit') ?? '500')
        json(
          response,
          200,
          store.events(
            sessionId,
            Number.isFinite(after) ? after : 0,
            Number.isFinite(limit) ? limit : 500,
          ),
        )
        return
      }

      if (action === 'messages' && request.method === 'POST') {
        let payload: { messages?: unknown } = {}
        try {
          payload = JSON.parse(await readBody(request)) as { messages?: unknown }
        } catch {
          json(response, 400, { error: '请求体不是合法 JSON' })
          return
        }
        if (!Array.isArray(payload.messages)) {
          json(response, 400, { error: 'messages 必须是数组' })
          return
        }
        json(response, 200, { session: store.setMessages(sessionId, payload.messages) })
        return
      }

      if (action === 'events' && request.method === 'POST') {
        let payload: { events?: unknown } = {}
        try {
          payload = JSON.parse(await readBody(request)) as { events?: unknown }
        } catch {
          json(response, 400, { error: '请求体不是合法 JSON' })
          return
        }
        if (!Array.isArray(payload.events)) {
          json(response, 400, { error: 'events 必须是数组' })
          return
        }
        try {
          const accepted = store.appendClientEvents(sessionId, payload.events)
          json(response, 200, { accepted, cursor: accepted.at(-1)?.seq ?? store.events(sessionId, 0).cursor })
        } catch (error) {
          if (error instanceof AiSessionError) {
            json(response, 400, { error: error.message, code: error.code })
            return
          }
          throw error
        }
        return
      }

      if (action === 'model' && request.method === 'POST') {
        let raw: unknown
        try {
          raw = JSON.parse(await readBody(request)) as unknown
        } catch {
          json(response, 400, { error: '请求体不是合法 JSON' })
          return
        }
        if (
          raw === null ||
          typeof raw !== 'object' ||
          Array.isArray(raw) ||
          !('selection' in raw)
        ) {
          json(response, 400, { error: '请求体必须包含 selection（对象或 null）。' })
          return
        }
        const payload = raw as { selection?: unknown }
        // selection:null = 清除本会话覆盖，回到设置页全局默认值；不需要读目录。
        if (payload.selection === null) {
          json(response, 200, { session: store.setModelSelection(sessionId, null) })
          return
        }
        if (!capabilities.ai) {
          json(response, 503, { error: `当前配置（${profileId}）没有装配 AI 插件。` })
          return
        }
        const ai = host.ctx.ai
        const catalog = await aiCatalog.load(ai)
        if (!catalog.ok) {
          json(response, catalog.status, {
            error: `读取模型目录失败：${catalog.error}`,
            code: 'ai-catalog-unavailable',
          })
          return
        }
        if (
          !capabilities.ai ||
          host.ctx.ai?.provider !== ai.provider ||
          catalog.catalog.provider !== ai.provider
        ) {
          json(response, 409, {
            error: 'AI 服务商配置在加载模型目录期间已变更，请重试。',
            code: 'ai-provider-changed',
          })
          return
        }
        const checked = validateModelSelection(
          ai.provider,
          catalog.catalog.models,
          payload.selection,
        )
        if (!checked.ok) {
          json(response, 422, { error: checked.error, code: 'ai-selection-invalid' })
          return
        }
        try {
          json(response, 200, { session: store.setModelSelection(sessionId, checked.selection) })
        } catch (error) {
          if (error instanceof AiSessionError) {
            json(response, 400, { error: error.message, code: error.code })
            return
          }
          throw error
        }
        return
      }

      if (action === 'stop' && request.method === 'POST') {
        json(response, 200, { session: store.stop(sessionId) })
        return
      }

      if (action === 'plan' && request.method === 'POST') {
        let payload: {
          action?: unknown
          plan?: unknown
          reason?: unknown
          availableTools?: unknown
        } = {}
        try {
          payload = JSON.parse(await readBody(request)) as typeof payload
        } catch {
          json(response, 400, { error: '请求体不是合法 JSON' })
          return
        }
        const tools: PlanToolInfo[] = []
        if (Array.isArray(payload.availableTools)) {
          for (const item of payload.availableTools) {
            if (item === null || typeof item !== 'object') continue
            const record = item as Record<string, unknown>
            if (typeof record['name'] !== 'string' || record['name'] === '') continue
            tools.push({
              name: record['name'],
              impact: typeof record['impact'] === 'string' ? record['impact'] : 'unknown',
            })
          }
        }
        const result =
          payload.action === 'propose'
            ? store.proposePlan(sessionId, payload.plan, tools)
            : payload.action === 'approve'
              ? store.approvePlan(sessionId, tools)
              : payload.action === 'return'
                ? store.returnPlan(sessionId, payload.reason)
                : payload.action === 'resume'
                  ? store.resumePlan(sessionId)
                  : null
        if (result === null) {
          json(response, 400, { error: 'action 只能是 propose / approve / return / resume' })
          return
        }
        if (!result.ok) {
          json(response, result.status, {
            error: result.error,
            code: result.code,
            ...(result.issues === undefined ? {} : { issues: result.issues }),
          })
          return
        }
        json(response, 200, { session: result.snapshot })
        return
      }

      json(response, 404, { error: `未知的会话端点：${url.pathname}` })
      return
    }

    if (url.pathname === '/api/ai/chat/stream' && request.method === 'POST') {
      if (!capabilities.ai) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 AI 插件。` })
        return
      }
      if (!host.ctx.ai.configured) {
        json(response, 502, {
          error:
            '缺少模型 API Key：请在设置里填「API Key」，或设置 DEEPSEEK_API_KEY / MOONSHOT_API_KEY 环境变量。',
        })
        return
      }
      let parsed: ReturnType<typeof parseChatStreamBody>
      try {
        parsed = parseChatStreamBody(await readBody(request))
      } catch {
        json(response, 400, { error: '请求体读取失败' })
        return
      }
      if (!parsed.ok) {
        json(response, 400, { error: parsed.error })
        return
      }
      const sessionId = parsed.sessionId
      let sessionStore: AiSessionStore | null = null
      if (sessionId !== undefined) {
        try {
          sessionStore = await aiSessionScopes.store(parsed.projectId)
        } catch (error) {
          const failure = aiScopeFailureOf(error)
          if (failure !== null) {
            json(response, failure.status, { error: failure.message, code: failure.code })
            return
          }
          throw error
        }
        if (!sessionStore.has(sessionId)) {
          json(response, 404, { error: `会话 ${sessionId} 不存在；先 POST /api/ai/session。` })
          return
        }
      }
      const activeSession =
        sessionId !== undefined && sessionStore !== null ? { id: sessionId, store: sessionStore } : null
      const streamHasImages = messagesHaveImages(parsed.request.messages)
      const streamLatestHasImages = latestUserMessageHasImages(parsed.request.messages)
      if (!host.ctx.ai.imageInput && streamLatestHasImages) {
        json(response, 403, {
          error: '「图片输入」已在设置中关闭；开启后再发送图片。',
          code: 'ai-image-input-disabled',
        })
        return
      }
      let streamImagesBaseDir: string | null = null
      if (streamHasImages && host.ctx.ai.imageInput) {
        try {
          streamImagesBaseDir = await aiSessionScopes.imagesBaseDir(parsed.projectId, {
            create: false,
          })
        } catch (error) {
          const failure = aiScopeFailureOf(error)
          if (failure !== null) {
            json(response, failure.status, { error: failure.message, code: failure.code })
            return
          }
          throw error
        }
        if (streamImagesBaseDir === null && streamLatestHasImages) {
          json(response, 404, {
            error: '图片已不存在或已被清理；请重新选择图片。',
            code: 'ai-image-not-found',
          })
          return
        }
      }
      // 必须在 writeHead(200) 之前转成供应商消息：缺图/坏附件要能回正常 HTTP
      // 错误，而不是流已经开了再写一条 error 事件。关闭图片输入时历史轮次自动降级为文本占位。
      const materialized = await materializeChatMessages({
        messages: parsed.request.messages,
        dataDir: streamImagesBaseDir ?? DATA_DIR,
        allowHistoricalImages: host.ctx.ai.imageInput,
      })
      if (!materialized.ok) {
        json(response, materialized.status, {
          error: materialized.message,
          code: materialized.code,
        })
        return
      }

      response.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        // 反向代理 / 浏览器不要缓冲：停止语义依赖 delta 真的逐段到达
        'x-accel-buffering': 'no',
      })
      const writer = createNdjsonWriter(response)
      const abort = new AbortController()
      // 客户端断开（关页面 / AbortController）→ abort provider。用 response 的
      // close 而不是 request 的：POST body 读完后 request 也会 close。
      const onClose = () => {
        if (response.writableEnded !== true) abort.abort()
      }
      response.on('close', onClose)
      request.on('aborted', onClose)
      if (activeSession !== null) activeSession.store.registerStream(activeSession.id, abort)
      try {
        const chatSelection =
          activeSession === null
            ? undefined
            : chatSelectionFor(
                host.ctx.ai.provider,
                activeSession.store.get(activeSession.id)?.modelSelection,
              )
        const outcome = await runChatStream({
          ai: host.ctx.ai,
          request: {
            messages: materialized.messages,
            ...(parsed.request.tools === undefined ? {} : { tools: parsed.request.tools }),
          },
          ...(parsed.role === undefined ? {} : { role: parsed.role }),
          ...(chatSelection === undefined
            ? {}
            : { model: chatSelection.model, selection: chatSelection }),
          ...(activeSession === null ? {} : { sessionId: activeSession.id }),
          signal: abort.signal,
          emit: (event) => writer.emit(event),
          ...(activeSession === null
            ? {}
            : {
                lifecycle: {
                  begin: () => {
                    activeSession.store.beginStep(activeSession.id, parsed.role)
                  },
                  delta: (text: string) => {
                    activeSession.store.recordAssistantText(activeSession.id, parsed.role, text)
                  },
                  finish: (detail: { finishReason?: string; aborted?: boolean }) => {
                    activeSession.store.finishStep(activeSession.id, parsed.role, detail)
                  },
                },
              }),
        })
        if (outcome.status === 'error') {
          // 流已经开始（HTTP 200），错误只能写事件；日志留一份便于排障。
          console.warn(`[bio-demo] AI 流失败：${outcome.error ?? '未知错误'}`)
        }
      } finally {
        if (activeSession !== null) activeSession.store.unregisterStream(activeSession.id, abort)
        response.off('close', onClose)
        writer.end()
      }
      return
    }

    if (url.pathname === '/api/settings') {
      json(response, 200, { entries: await settings.describe() })
      return
    }

    if (url.pathname === '/api/settings/update' && request.method === 'POST') {
      const payload = (await readJsonBody(request)) as {
        ns?: string
        patch?: Record<string, unknown>
        expectedRevision?: number
        acknowledgePrivateNetwork?: unknown
      }
      if (typeof payload.ns !== 'string') {
        json(response, 400, { error: '缺少 ns' })
        return
      }
      // AI 模型地址可以指向私网 / 本机（例如局域网私有模型），但提交时必须由
      // 用户确认风险并按来源持久化（`privateNetworkApprovedOrigin`）；链路本地 /
      // 元数据 / 保留地址始终拒绝；`BIO_AI_FORBID_PRIVATE_NETWORK=1` 时禁止私网。
      let sanitizedPatch: unknown = payload.patch
      if (payload.ns === 'bio-plugin-ai') {
        const prepared = await prepareAiSettingsUpdate({
          patch: payload.patch,
          acknowledgePrivateNetwork: payload.acknowledgePrivateNetwork,
          env: process.env,
        })
        if (!prepared.ok) {
          json(response, prepared.status, {
            error: prepared.error,
            code: prepared.code,
            ...(prepared.risk !== undefined ? { risk: prepared.risk } : {}),
            ...(prepared.host !== undefined ? { host: prepared.host } : {}),
            ...(prepared.origin !== undefined ? { origin: prepared.origin } : {}),
          })
          return
        }
        sanitizedPatch = prepared.patch
      }
      try {
        await settings.update(
          payload.ns,
          withForcedKeyReentry(payload.ns, sanitizedPatch) as never,
          payload.expectedRevision,
        )
        // 目录可能随 provider / baseUrl / key 改变；下一次读取重新打 /models。
        aiCatalog.invalidate()
        json(response, 200, { entries: await settings.describe() })
      } catch (error) {
        // 校验失败与版本冲突都要如实透出，不能假装保存成功
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (url.pathname === '/api/settings/reset' && request.method === 'POST') {
      const payload = (await readJsonBody(request)) as { ns?: string }
      if (typeof payload.ns !== 'string') {
        json(response, 400, { error: '缺少 ns' })
        return
      }
      await settings.reset(payload.ns)
      aiCatalog.invalidate()
      json(response, 200, { entries: await settings.describe() })
      return
    }

    // 批量修剪 / 批量延伸：目标是"要动的图元"，边界是"尺子"
    for (const [endpoint, label] of [
      ['/api/draft/trim', '修剪'],
      ['/api/draft/extend', '延伸'],
    ] as const) {
      if (url.pathname !== endpoint || request.method !== 'POST') continue
      if (!capabilities.cad) {
        json(response, 503, { error: `当前配置（${profileId}）没有装配 CAD 插件。` })
        return
      }
      const payload = (await readJsonBody(request)) as {
        targets?: unknown[]
        boundaries?: unknown[]
      }
      if (!Array.isArray(payload.targets) || payload.targets.length === 0) {
        json(response, 400, { error: `没有要${label}的图元（请先选中）` })
        return
      }
      if (!Array.isArray(payload.boundaries) || payload.boundaries.length === 0) {
        json(response, 400, { error: `没有可作边界的图元（选中之外至少需要一条${label === '修剪' ? '边界线' : '边界'}）` })
        return
      }
      const started = Date.now()
      try {
        const targets = payload.targets as DraftGeometryEntity[]
        const boundaries = payload.boundaries as DraftGeometryEntity[]
        const result =
          label === '修剪'
            ? host.ctx.cad.trimOuter(targets, boundaries)
            : host.ctx.cad.extendEnds(targets, boundaries)
        json(response, 200, { ...result, elapsedMs: Date.now() - started })
      } catch (error) {
        json(response, 503, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (url.pathname === '/api/draft/extract' && request.method === 'POST') {
      if (!capabilities.cad || !capabilities.struct) {
        // 图纸提取需要**两件事**：打开图纸（CAD/图纸能力）+ 提取规则（结构插件）。
        // struct 配置故意不装 CAD，所以这里要如实说"缺图纸能力"，并给出
        // 下一步（切配置）；不能说成"求解/建模不可用"——手工建模与求解照常。
        const missing = !capabilities.cad
          ? 'CAD/图纸插件（bio-plugin-cad）'
          : '结构插件（bio-plugin-struct）'
        json(response, 503, {
          error:
            `当前配置（${profileId}）没有装配${missing}，无法从图纸提取构件。` +
            // 切换路径由 appendProfileSwitchHint 统一追加，这里只说清缺什么、
            // 以及"不装 CAD 不等于结构功能不可用"。
            (capabilities.cad ? '' : '手工建模与求解不受影响。'),
        })
        return
      }
      const payload = (await readJsonBody(request)) as { name?: string }
      const fixture = DRAFT_FIXTURES[(payload.name ?? 'plan') as keyof typeof DRAFT_FIXTURES]
      if (!fixture) {
        json(response, 404, { error: `未知图纸：${payload.name}` })
        return
      }
      const started = Date.now()
      const bytes = await readFile(join(DRAFT_FIXTURES_DIR, fixture.file))
      const document = await host.ctx.cad.open(bytes)

      if (!capabilities.struct) {
        json(response, 503, {
          error: `当前配置（${profileId}）没有装配结构插件，无法提取构件。`,
        })
        return
      }

      // 提取规则由**结构专业插件**决定（ADR-0011 §七），平台不知道
      // "梁图层上的线是梁"。规则取值来自该插件的设置。
      const result = host.ctx.struct.extract(document)
      // 派生属于 store（`ctx.struct.derive` 曾经存在，T7c 已删除）：提取结果只带
      // 引用，所以要显式把插件生成的定义一起交给 store。
      // P1-G 起插件直接产出 v8 定义（材料对象 + 截面 parts + 字符串 sectionId），
      // 这里不再做 v6 → v8 的边界换算。
      const store = new StructModelStore({
        name: `来自图纸：${fixture.title}`,
        members: result.members as unknown as CoordinateMemberV8[],
        frameSections: host.ctx.struct.definitions.frameSections,
        surfaceSections: host.ctx.struct.definitions.surfaceSections,
        solidSections: host.ctx.struct.definitions.solidSections,
        cableSections: host.ctx.struct.definitions.cableSections,
        materials: host.ctx.struct.definitions.materials,
      })
      const derived = store.derive()
      const extracted = store.documentV8()

      json(response, 200, {
        formatVersion: extracted.formatVersion,
        documentEntities: document.entities().length,
        members: result.members.length,
        // 通用层只有几何维度（ADR-0028）：图纸提取产出的都是 frame。
        // 梁 / 柱是提取规则里的角色，不再体现在 kind 统计上。
        frames: result.members.filter((m) => m.kind === 'frame').length,
        skipped: result.skipped.length,
        skippedSample: result.skipped.slice(0, 5),
        nodes: derived.model.nodes.length,
        elements: derived.model.elements.length,
        levels: [...new Set(derived.model.nodes.map((n) => n.coords[2]))].sort((a, b) => a - b),
        elapsedMs: Date.now() - started,
      })
      return
    }

    // ── 三维几何对象（P169 M1a）────────────────────────────────
    //
    // 与 `/api/struct/*` 并列：路由只做 HTTP 适配（读 body、调用纯函数、写
    // JSON），对象/撤销/保存的契约与错误码全在 `src/geo-api.ts`。
    //
    /*
     * 原生 MeshToNURBS（P262）：/api/native/brep/mesh-to-nurbs。
     *
     * 与原生曲面共用同一个 sidecar 内核/可用性视图（无 binary 时同样是 503
     * geometry-native-unavailable）；这里只多一条"三角网格 → BRep 快照"的入口。
     * 结果字节可直接交给 /api/solid/brep/restore 落成 P259 的 polysurface。
     */
    if (url.pathname === NATIVE_BREP_PATH || url.pathname.startsWith(`${NATIVE_BREP_PATH}/`)) {
      if (capabilities.cad3d !== true) {
        json(response, 503, {
          ok: false,
          error: { code: 'geo-disabled', message: '当前配置没有装配三维 CAD 插件。' },
        })
        return
      }
      // 可用性视图（200，不可用是值）：UI 据此启用/禁用「边圆角」并显示原因。
      if (url.pathname === `${NATIVE_BREP_PATH}/status` && request.method === 'GET') {
        const status = await nativeSurfaceService.status()
        json(response, 200, { ok: true, ...status })
        return
      }
      const brepAction =
        url.pathname === `${NATIVE_BREP_PATH}/mesh-to-nurbs`
          ? 'meshToBrep'
          : url.pathname === `${NATIVE_BREP_PATH}/fillet-edges`
            ? 'filletEdges'
            : url.pathname === `${NATIVE_BREP_PATH}/untrim-face`
              ? 'untrimFace'
              : url.pathname === `${NATIVE_BREP_PATH}/blend-edges`
                ? 'blendEdges'
                : url.pathname === `${NATIVE_BREP_PATH}/blend-surfaces`
                  ? 'blendSurfaces'
                  : null
      if (request.method !== 'POST' || brepAction === null) {
        json(response, 404, {
          ok: false,
          error: {
            code: 'native-brep-unknown-route',
            message:
              `接口不存在：${request.method} ${url.pathname}。` +
              '原生 B-rep 只提供 GET /api/native/brep/status、' +
              'POST /api/native/brep/mesh-to-nurbs、POST /api/native/brep/fillet-edges、' +
              'POST /api/native/brep/untrim-face、POST /api/native/brep/blend-edges、' +
              'POST /api/native/brep/blend-surfaces。',
          },
        })
        return
      }
      const text = await readBody(request)
      let nativeBody: unknown
      try {
        nativeBody = text.trim() === '' ? {} : JSON.parse(text)
      } catch {
        json(response, 400, {
          ok: false,
          error: {
            code: 'native-brep-invalid',
            message: '请求体不是合法 JSON',
            field: 'body',
          },
        })
        return
      }
      const nativeResult =
        brepAction === 'meshToBrep'
          ? await nativeSurfaceService.meshToBrep(nativeBody)
          : brepAction === 'filletEdges'
            ? await nativeSurfaceService.filletEdges(nativeBody)
            : brepAction === 'untrimFace'
              ? await nativeSurfaceService.untrimFace(nativeBody)
              : brepAction === 'blendEdges'
                ? await nativeSurfaceService.blendEdges(nativeBody)
                : await nativeSurfaceService.blendSurfaces(nativeBody)
      json(response, nativeResult.status, nativeResult.body)
      return
    }

    /*
     * 原生曲面控制网（S5/P258）：/api/native/surface 与其子路径。
     *
     * 独立于 `/api/geo/*` 与 `/api/solid/*` 的后端选择：它只要求
     * `BIO_OCCT_NATIVE_BIN` 指向一个握手成功、声明了控制网能力的 sidecar。
     * 没有 binary → 503 `geometry-native-unavailable`（原因可读）；GET /status
     * 是 200 的可用性视图，UI 据此禁用命令并显示原因。
     */
    if (
      url.pathname === NATIVE_SURFACE_PATH ||
      url.pathname.startsWith(`${NATIVE_SURFACE_PATH}/`)
    ) {
      if (capabilities.cad3d !== true) {
        json(response, 503, {
          ok: false,
          error: { code: 'geo-disabled', message: '当前配置没有装配三维 CAD 插件。' },
        })
        return
      }
      if (url.pathname === `${NATIVE_SURFACE_PATH}/status` && request.method === 'GET') {
        const status = await nativeSurfaceService.status()
        json(response, 200, { ok: true, ...status })
        return
      }
      if (request.method !== 'POST') {
        json(response, 404, {
          ok: false,
          error: {
            code: 'native-surface-unknown-route',
            message:
              `接口不存在：${request.method} ${url.pathname}。` +
              '原生曲面只提供 GET /status 与 POST /api/native/surface、/read、/pole、/untrim、/network、/match、/close。',
          },
        })
        return
      }
      const action =
        url.pathname === NATIVE_SURFACE_PATH
          ? 'create'
          : url.pathname.slice(`${NATIVE_SURFACE_PATH}/`.length)
      const text = await readBody(request)
      let nativeBody: unknown
      try {
        nativeBody = text.trim() === '' ? {} : JSON.parse(text)
      } catch {
        json(response, 400, {
          ok: false,
          error: {
            code: 'native-surface-invalid',
            message: '请求体不是合法 JSON',
            field: 'body',
          },
        })
        return
      }
      const nativeResult =
        action === 'create'
          ? await nativeSurfaceService.create(nativeBody)
          : action === 'read'
            ? await nativeSurfaceService.read(nativeBody)
            : action === 'pole'
              ? await nativeSurfaceService.pole(nativeBody)
              : action === 'untrim'
                ? await nativeSurfaceService.untrim(nativeBody)
                : action === 'network'
                  ? await nativeSurfaceService.networkSurface(nativeBody)
                  : action === 'match'
                    ? await nativeSurfaceService.matchSurface(nativeBody)
                    : action === 'close'
                    ? await nativeSurfaceService.close()
                    : {
                        status: 404,
                        body: {
                          ok: false,
                          error: {
                            code: 'native-surface-unknown-route',
                            message:
                              `未知的原生曲面操作：${action}。` +
                              '只提供 /read、/pole、/untrim、/network、/match、/close。',
                          },
                        },
                      }
      json(response, nativeResult.status, nativeResult.body)
      return
    }

    // 能力门禁**先于路由**：没有 cad3d 的配置上，连未知的 `/api/geo/*`
    // 也应回 `geo-disabled`，而不是让客户端把"路由不存在"误读成"服务端是旧
    // 版本"（`/api/geo` 是 P169 才出现的接口）。
    if (url.pathname === '/api/geo' || url.pathname.startsWith('/api/geo/')) {
      if (capabilities.cad3d !== true) {
        json(response, 503, {
          ok: false,
          error: {
            code: 'geo-disabled',
            message: '当前配置没有装配三维 CAD 插件。',
          },
        })
        return
      }
      if (url.pathname === '/api/geo/state' && request.method === 'GET') {
        writeGeoApiResponse(response, geoService.state())
        return
      }
      // AI 工具表（M8/P185）：只读，客户端对话框据此填 select；必须在下面的
      // 通用 POST 分发与 404 之前消费掉（GET 请求不会命中 POST 分支，但早返回
      // 能避免它落到“未知路由”的兜底）。
      if (url.pathname === '/api/geo/ai/tools' && request.method === 'GET') {
        writeGeoApiResponse(response, geoService.aiTools())
        return
      }
      // DXF 曲线交换（P294）：导入/导出共用同一个 draft-rs wasm 产物。
      // 无 wasm 时 `createGeoDxfGateway` 返回 503（不伪造 DXF）；请求体解析
      // 与转换在 `src/geo-dxf-api.ts`，这里只读 body 并写帧。
      if (url.pathname === '/api/geo/import-dxf' || url.pathname === '/api/geo/export-dxf') {
        if (request.method !== 'POST') {
          json(response, 405, {
            ok: false,
            error: {
              code: 'geo-dxf-method-not-allowed',
              message: 'DXF 导入/导出只接受 POST。',
            },
          })
          return
        }
        // import-dxf 的载荷可以是 `{bytesBase64}`（旧）或 `{source}`（M0）：
        // 后者 base64 包装会到 ~43 MB，按统一上限读 body；export-dxf 无载荷。
        const text =
          url.pathname === '/api/geo/import-dxf'
            ? await (async () => {
                const bodyRead = await readFileIoJsonBody(
                  request,
                  base64JsonBodyLimit(GEO_DXF_MAX_BYTES),
                )
                if (!bodyRead.ok) {
                  json(response, bodyRead.status, bodyRead.body)
                  return null
                }
                return bodyRead.text
              })()
            : await readBody(request)
        if (text === null) return
        let dxfBody: unknown
        try {
          dxfBody = text.trim() === '' ? {} : JSON.parse(text)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'geo-invalid-parameter',
              message: '请求体不是合法 JSON',
              field: 'body',
            },
          })
          return
        }
        // 统一文件 IO：路径来源先经 `readFileSource` 读成字节，再折叠回
        // `{bytesBase64}`（转换层完全不感知来源形态）。
        if (hasFileSource(dxfBody)) {
          const resolved = await resolveFileSourceRequest(dxfBody, {
            capabilities: fileIoCapabilities,
            maxBytes: GEO_DXF_MAX_BYTES,
          })
          if (resolved.ok !== true) {
            const frame = fileSourceFailure(resolved.error)
            json(response, frame.status, frame.body)
            return
          }
          dxfBody = resolved.payload
        }
        // M1：导出目标（下载 / 本机路径）；导入请求没有 `sink`，解析结果是
        // `undefined`，不影响任何行为。
        const sinkBody = sinkFromBody(dxfBody)
        if (sinkBody.ok !== true) {
          json(response, sinkBody.status, sinkBody.body)
          return
        }
        const gateway = createGeoDxfGateway()
        const result =
          url.pathname === '/api/geo/export-dxf'
            ? await geoDxfExportRequest({ service: geoService, gateway })
            : await geoDxfImportRequest({
                service: geoService,
                gateway,
                payload: dxfBody,
                delta: wantsGeoDelta(request),
              })
        const frame = await exportFrameWithSink(result, sinkBody.sink)
        json(response, frame.status, frame.body)
        return
      }
      // 原生 3dm 按路径导入（B 原型）：绕开 base64 接口的 64 MiB 上限与
      // 浏览器内存；请求体只有 `{path}`。判定在 `geoImport3dmPathResponse`，
      // 这里只做 HTTP 帧（与 import-dxf 同一定位）。
      if (url.pathname === '/api/geo/import-3dm-path') {
        if (request.method !== 'POST') {
          json(response, 405, {
            ok: false,
            error: {
              code: 'geo-3dm-native-method-not-allowed',
              message: '3dm 按路径导入只接受 POST。',
            },
          })
          return
        }
        const parsed = await readGeoActionBody(request)
        if (!parsed.ok) {
          json(response, parsed.response.status, parsed.response.body)
          return
        }
        const result = await geoImport3dmPathResponse(
          parsed.body,
          wantsGeoDelta(request) ? { delta: true } : undefined,
        )
        json(response, result.status, result.body)
        return
      }
      // 曲面文档对象 → 内核 spec（P172）：只读查询，判定与响应体在 `src/geo-api.ts`。
      // `surface-spec` 与 `/api/geo/surface/*` 是两条路由（前者是文档层，后者是内核），
      // 必须在下面的 `shape` / `surface` 前缀分发之前消费掉。
      if (url.pathname === '/api/geo/surface-spec' && request.method === 'GET') {
        writeGeoApiResponse(
          response,
          geoService.surfaceSpec(url.searchParams.get('objectId')),
        )
        return
      }
      // 曲线链 spec（P173）：trimmed/offset 的来源链 → 内核可执行步骤。只读，
      // 同样必须在 `shape` / `surface` 前缀分发与 POST 分发之前消费。
      if (url.pathname === '/api/geo/curve-spec' && request.method === 'GET') {
        writeGeoApiResponse(
          response,
          geoService.curveSpec(url.searchParams.get('objectId')),
        )
        return
      }
      // 曲线内核（P174/M2b）：POST /api/geo/curve、/trim、/offset、/intersect、
      // /project、/dispose。与 surface 同构：路径/方法判定在纯函数
      // `resolveGeoCurveRoute`，体校验与内核错误映射在 `src/geo-api.ts`，
      // 这里只读 body 并写帧。
      // 注意 `curve-spec`（上面）不匹配 `/api/geo/curve/` 前缀，两者不会混。
      if (url.pathname === '/api/geo/curve' || url.pathname.startsWith('/api/geo/curve/')) {
        const route = resolveGeoCurveRoute(request.method ?? 'GET', url.pathname)
        if (route.kind === 'response') {
          json(response, route.response.status, route.response.body)
          return
        }
        const parsed = await readGeoActionBody(request)
        if (!parsed.ok) {
          json(response, parsed.response.status, parsed.response.body)
          return
        }
        const result = await dispatchGeoCurveAction(geoCurveService, route.action, parsed.body)
        json(response, result.status, result.body)
        return
      }
      // 三维几何 shape（P170/M1b）：与 body 路由并列，但请求判定全在
      // `src/geo-shape-api.ts`（纯函数 + GeoShapeKernel），这里只切 action 并写帧。
      // 必须排在下面的 `/api/geo/*` POST 分发之前：否则 `shape` 会被当成未知 action。
      if (url.pathname === '/api/geo/shape' || url.pathname.startsWith('/api/geo/shape/')) {
        const action =
          url.pathname === '/api/geo/shape'
            ? 'create'
            : url.pathname.slice('/api/geo/shape/'.length)
        if (request.method !== 'POST') {
          json(response, 404, {
            ok: false,
            error: {
              code: 'geo-shape-unknown-route',
              message:
                `接口不存在：${request.method} ${url.pathname}。` +
                '/api/geo/shape/* 只提供 POST /api/geo/shape、/update、/tessellate、/ray、/dispose。',
            },
          })
          return
        }
        const result = await geoShapeResponse(request, action)
        json(response, result.status, result.body)
        return
      }
      // 曲面只读分析（S5/P258）：必须在 `surface` 前缀分发之前消费，否则
      // `analyze` 会被当成未知的 surface 操作。请求体带网格（无状态），
      // 分析公式全部来自 `bio-mesh`，只读、不产生内核对象。
      if (url.pathname === '/api/geo/surface/analyze' && request.method === 'POST') {
        const text = await readBody(request)
        let analysisBody: unknown
        try {
          analysisBody = text.trim() === '' ? {} : JSON.parse(text)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'geo-invalid-parameter',
              message: '请求体不是合法 JSON',
              field: 'body',
            },
          })
          return
        }
        const analysisResult = surfaceAnalysisResponse(analysisBody)
        json(response, analysisResult.status, analysisResult.body)
        return
      }
      // 几何曲面（M3）：同样要排在下面的 `/api/geo/*` POST 分发之前，否则
      // `surface` 会被当成未知 action。路径/方法判定（非 POST、未知子路径 →
      // 404 `geo-surface-unknown-route`）在 `resolveGeoSurfaceRoute` 里，
      // 这里只把判定结果写帧，保持与 shape 路由同构。
      if (
        url.pathname === '/api/geo/surface' ||
        url.pathname.startsWith('/api/geo/surface/')
      ) {
        const route = resolveGeoSurfaceRoute(request.method ?? 'GET', url.pathname)
        if (route.kind === 'response') {
          json(response, route.response.status, route.response.body)
          return
        }
        const result = await geoSurfaceResponse(request, route.action)
        json(response, result.status, result.body)
        return
      }
      // 中性 Brep 三角化（M2-B）：几何文档只读，mesh 是显示缓存。
      // 路径/方法判定在 `resolveGeoBrepTessellateRoute`（纯函数），这里只读
      // body（16 MiB 上限）并写帧；sidecar 缺失/超时由服务映射成 503/504。
      if (
        url.pathname === '/api/geo/brep/tessellate' ||
        url.pathname === '/api/geo/brep/tessellate/cache' ||
        url.pathname === '/api/geo/brep/tessellate/cache/clear'
      ) {
        const route = resolveGeoBrepTessellateRoute(request.method ?? 'GET', url.pathname)
        if (route.kind === 'response') {
          json(response, route.response.status, route.response.body)
          return
        }
        if (route.kind === 'cache-stats') {
          json(response, 200, { ok: true, cache: geoBrepTessellateService.cacheStats() })
          return
        }
        if (route.kind === 'cache-clear') {
          await readBody(request)
          json(response, 200, { ok: true, cache: await geoBrepTessellateService.clearCache() })
          return
        }
        const text = await readBody(request, MAX_TESSELLATE_BODY_BYTES)
        let tessellateBody: unknown
        try {
          tessellateBody = text.trim() === '' ? {} : JSON.parse(text)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'geo-invalid-parameter',
              message: '请求体不是合法 JSON',
              field: 'body',
            },
          })
          return
        }
        const result = await geoBrepTessellateService.tessellate(tessellateBody)
        json(response, result.status, result.body)
        return
      }
      // 3dm 导出（M1-B2）：含 brep 的文档需要原生 writer，先于通用分发处理；
      // 无 brep 时仍走原来的同步 wasm 导出。M1 起请求体可带 `{sink}`。
      if (url.pathname === '/api/geo/export-3dm' && request.method === 'POST') {
        const text = await readBody(request)
        let sinkPayload: unknown = {}
        if (text.trim() !== '') {
          try {
            sinkPayload = JSON.parse(text)
          } catch {
            json(response, 400, {
              ok: false,
              error: {
                code: 'geo-invalid-parameter',
                message: '请求体不是合法 JSON',
                field: 'body',
              },
            })
            return
          }
        }
        const sinkBody = sinkFromBody(sinkPayload)
        if (sinkBody.ok !== true) {
          json(response, sinkBody.status, sinkBody.body)
          return
        }
        const result = await geoExport3dmResponse()
        const frame = await exportFrameWithSink(result, sinkBody.sink)
        if (sinkBody.sink?.kind === 'path') {
          json(response, frame.status, frame.body)
          return
        }
        writeGeoApiResponse(response, result)
        return
      }
      if (url.pathname.startsWith('/api/geo/') && request.method === 'POST') {
        const action = url.pathname.slice('/api/geo/'.length)
        // 增量文档协议：一个请求头决定本次写响应是“整份 document”还是 delta。
        // 读接口（state / ai/tools / *-spec）忽略这个头；save/save-as 不改变
        // 文档与 revision，保持原 full 响应（客户端只读 path）。
        const writeOptions: GeoWriteOptions | undefined = wantsGeoDelta(request)
          ? { delta: true }
          : undefined
        // 一律先读完 body：undo/redo/save/open/new 没有载荷，但排空请求流才能让
        // keep-alive 连接干净复用（与 `/api/struct/undo` 的处理同口径）。
        // import-3dm 允许 `{source}`（base64 包装约 4/3），按统一上限读；
        // 其它 action 保持默认 32 MiB。
        const text =
          action === 'import-3dm'
            ? await (async () => {
                const bodyRead = await readFileIoJsonBody(
                  request,
                  base64JsonBodyLimit(fileIoCapabilities.maxUploadBytes),
                )
                if (!bodyRead.ok) {
                  json(response, bodyRead.status, bodyRead.body)
                  return null
                }
                return bodyRead.text
              })()
            : await readBody(request)
        if (text === null) return
        switch (action) {
          case 'undo':
            writeGeoApiResponse(response, geoService.undo(writeOptions))
            return
          case 'redo':
            writeGeoApiResponse(response, geoService.redo(writeOptions))
            return
          case 'new':
            writeGeoApiResponse(response, geoService.reset(writeOptions))
            return
          case 'save':
            writeGeoApiResponse(response, geoService.save())
            return
          case 'save-as': {
            // 另存为需要文件名：与其它“无载荷”动作不同，这里要先解析 JSON。
            let body: unknown
            try {
              body = text.trim() === '' ? {} : JSON.parse(text)
            } catch {
              json(response, 400, {
                ok: false,
                error: {
                  code: 'geo-invalid-parameter',
                  message: '请求体不是合法 JSON；另存为需要 {"name":"<文件名>"}。',
                  field: 'body',
                },
              })
              return
            }
            writeGeoApiResponse(response, geoService.saveAs(body))
            return
          }
          case 'open':
            writeGeoApiResponse(response, geoService.open(writeOptions))
            return
        }
        let body: unknown
        try {
          body = text.trim() === '' ? {} : JSON.parse(text)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'geo-invalid-parameter',
              message: '请求体不是合法 JSON',
              field: 'body',
            },
          })
          return
        }
        // 统一文件 IO（M0）：`{ source }` → 字节 → `{bytesBase64}`，转换层
        // （`geoService.import3dm`）完全不感知来源形态。旧 `{bytesBase64}`
        // 与 `import-3dm-path`（原生按路径）保持兼容。
        if (action === 'import-3dm' && hasFileSource(body)) {
          const resolved = await resolveFileSourceRequest(body, {
            capabilities: fileIoCapabilities,
            maxBytes: fileIoCapabilities.maxUploadBytes,
          })
          if (resolved.ok !== true) {
            const frame = fileSourceFailure(resolved.error)
            json(response, frame.status, frame.body)
            return
          }
          body = resolved.payload
        }
        const result = geoBodyResponse(action, body, writeOptions)
        if (result !== undefined) {
          writeGeoApiResponse(response, result)
          return
        }
      }
      // 未命中的路径/方法名统一按"没有这个接口"处理：`/api/geo/*` 只登记了
      // 上面这些组合，方法写错也拿不到 200 的空壳响应。
      json(response, 404, {
        ok: false,
        error: {
          code: 'geo-unknown-route',
          message:
            `接口不存在：${url.pathname}。` +
            '/api/geo/* 只提供 state、surface-spec、curve-spec、objects、objects/batch、update、update/batch、document、' +
        'polysurfaces/recapture、delete、' +
            'layers、layers/update、layers/delete、layers/current、layers/assign、block/explode、' +
            'block/edit/open、block/edit/save、block/edit/cancel、save-as、' +
            'import-3dm、import-3dm-path、export-3dm、import-dxf、export-dxf、script、ai/tools、ai/call、' +
            'curve、curve/trim、curve/offset、curve/intersect、curve/project、curve/divide、curve/dispose、' +
            'undo、redo、save、open、new。',
        },
      })
      return
    }

    // ── 插件自注册 HTTP 路由统一分发（ADR-0071 M2）──────────────
    // 钢结构（/api/steel/*）、混凝土（/api/concrete/*）、BIM/IFC（/api/bim/*、/api/ifc/*）
    // 等均在各自插件 apply(ctx) 时注册到 host.bio.http，卸载时自动移除。
    const pluginHttpRoute = host.bio.http.match(url.pathname)
    if (pluginHttpRoute !== undefined) {
      // ADR-0085：多高层写路由的模型锁 422、求解中 409 与撤销记账由宿主统一
      // 负责。插件拿不到宿主 DocumentSession，不能在插件里另造一份锁/历史；
      // 这里包一层等价于其它 struct 编辑端点（groups / stages）的契约。
      const isMultistoryRoute = url.pathname.startsWith('/api/struct/multistory')
      let multistoryPrevious: ProjectDocumentV8 | undefined
      if (isMultistoryRoute) {
        if (!capabilities.structAnalysis) {
          json(response, 503, {
            error: {
              code: 'capability-missing',
              message:
                `当前配置（${profileId}）没有装配结构工作台` +
                '（bio-plugin-struct-workbench），无法处理多高层请求。',
              field: 'document',
            },
          })
          return
        }
        if (request.method !== 'GET') {
          if (documentSession.locked) {
            json(response, 422, { error: multistoryLockedError() })
            return
          }
          if (respondSolveInProgress(response, '编辑楼层')) return
          multistoryPrevious = readWorkbenchDocument(host.ctx)
        }
      }
      let body: unknown
      // `/api/ifc/*` 允许上传 maxUploadBytes 的 Base64 JSON，对齐上限避免 192–200 MiB 被误报 413（ADR-0083 P1-4）。
      const effectiveMaxBodyBytes = url.pathname.startsWith('/api/ifc')
        ? Math.max(
            pluginHttpRoute.maxBodyBytes ?? 0,
            base64JsonBodyLimit(fileIoCapabilities.maxUploadBytes),
          )
        : pluginHttpRoute.maxBodyBytes
      if (request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH') {
        const text = await readBody(request, effectiveMaxBodyBytes)
        if (text.trim() !== '') {
          try {
            body = JSON.parse(text)
          } catch {
            const invalidJson = pluginHttpRoute.invalidJsonError ?? {
              code: 'invalid-json',
              message: '请求体不是合法 JSON。',
              field: 'body',
            }
            json(response, 400, { ok: false, error: invalidJson })
            return
          }
        } else {
          body = {}
        }
      }

      const workspaceRoot = workspaceRoots.defaultRoot()?.path
      const ifcUploadsDir = resolve(DATA_DIR, IFC_UPLOAD_DIR)
      const allowedReadRoots = fileIoCapabilities.localFiles
        ? [...fileIoCapabilities.roots, ifcUploadsDir]
        : [ifcUploadsDir]
      const ifcReadCapabilities: FileCapabilities = {
        ...fileIoCapabilities,
        localFiles: true,
        roots: allowedReadRoots,
      }
      const IFC_MAX_LOCAL_FILE_BYTES = Math.max(
        fileIoCapabilities.maxUploadBytes,
        512 * 1024 * 1024,
      )
      const resolveRelativeCandidate = (rawPath: unknown): unknown => {
        if (typeof rawPath !== 'string') return rawPath
        const trimmed = rawPath.trim()
        if (trimmed === '' || isAbsolute(trimmed) || trimmed.includes('\u0000')) return trimmed
        if (trimmed.split(/[\\/]+/u).includes('..')) return trimmed
        return workspaceRoot !== undefined ? resolve(workspaceRoot, trimmed) : trimmed
      }
      const mapLegacyIfcReadError = (check: {
        readonly status: number
        readonly code: string
        readonly message: string
      }) => {
        if (!fileIoCapabilities.localFiles && check.code === 'file-path-outside-roots') {
          return {
            status: 403,
            body: {
              ok: false,
              error: {
                code: 'local-files-unavailable',
                message: '当前部署禁止直接读取服务器本机路径（localFiles=false）；请通过浏览器上传文件。',
              },
            },
          }
        }
        return { status: check.status, body: { ok: false, error: { code: check.code, message: check.message } } }
      }

      // ── 统一文件 IO 与路径安全收口（ADR-0083 P0-4 / P1-4 / P1-5）──────────
      // 所有接收路径的 BIM/IFC 路由（包括旧 `{path}` 与 `{source}`）一律经 `fileIoCapabilities`
      // 校验；本机 IFC 链接走 stat-only 校验不再全量读入主线程内存；上传落盘在路由校验/解析失败时回收。
      let newlyPersistedIfcPath: string | null = null
      if (
        request.method === 'POST' &&
        body !== null &&
        typeof body === 'object' &&
        !Array.isArray(body)
      ) {
        const record = body as Record<string, unknown>
        if (url.pathname === '/api/bim/project/open') {
          if (hasFileSource(record)) {
            const read = await readFileSource(record['source'], {
              capabilities: fileIoCapabilities,
              maxBytes: fileIoCapabilities.maxUploadBytes,
            })
            if (read.ok !== true) {
              const frame = fileSourceFailure(read.error)
              json(response, frame.status, frame.body)
              return
            }
            const rest: Record<string, unknown> = { ...record }
            delete rest['source']
            body =
              read.path === undefined
                ? { ...rest, text: Buffer.from(read.bytes).toString('utf8'), name: read.name }
                : { ...rest, path: read.path, name: read.name }
          } else if ((body as Record<string, unknown>)['path'] !== undefined) {
            const legacyBody = body as Record<string, unknown>
            const checked = await checkLocalFilePath(resolveRelativeCandidate(legacyBody['path']), {
              capabilities: fileIoCapabilities,
              maxBytes: fileIoCapabilities.maxUploadBytes,
            })
            if (checked.valid !== true) {
              json(response, checked.status, {
                ok: false,
                error: { code: checked.code, message: checked.message },
              })
              return
            }
            body = { ...legacyBody, path: checked.realPath }
          }
        } else if (url.pathname === '/api/bim/project/save' && record['path'] !== undefined) {
          const checked = await checkLocalWritePath(resolveRelativeCandidate(record['path']), {
            capabilities: fileIoCapabilities,
          })
          if (checked.ok !== true) {
            const frame = fileSourceFailure(checked.error)
            json(response, frame.status, frame.body)
            return
          }
          body = { ...record, path: checked.realPath }
        } else if (url.pathname === '/api/ifc/links') {
          if (hasFileSource(record)) {
            const rawSource = record['source']
            const isPathSource =
              rawSource !== null &&
              typeof rawSource === 'object' &&
              !Array.isArray(rawSource) &&
              (rawSource as Record<string, unknown>)['kind'] === 'path'
            const rest: Record<string, unknown> = { ...record }
            delete rest['source']
            let persistedPath: string
            let defaultDisplayName: string
            if (isPathSource) {
              const srcObj = rawSource as Record<string, unknown>
              // 本机路径来源只做 realpath/stat 校验，不把数百 MiB IFC 读入主线程并重编码 Base64（ADR-0083 P1-4）。
              const checked = await checkLocalFilePath(resolveRelativeCandidate(srcObj['path']), {
                capabilities: ifcReadCapabilities,
                maxBytes: IFC_MAX_LOCAL_FILE_BYTES,
              })
              if (checked.valid !== true) {
                const frame = mapLegacyIfcReadError(checked)
                json(response, frame.status, frame.body)
                return
              }
              persistedPath = checked.realPath
              const rawName = srcObj['name']
              defaultDisplayName =
                typeof rawName === 'string' && rawName.trim() !== ''
                  ? rawName.trim()
                  : checked.name
            } else {
              const read = await readFileSource(rawSource, {
                capabilities: fileIoCapabilities,
                maxBytes: fileIoCapabilities.maxUploadBytes,
              })
              if (read.ok !== true) {
                const frame = fileSourceFailure(read.error)
                json(response, frame.status, frame.body)
                return
              }
              try {
                const persisted = await persistUploadedIfc({
                  dataDir: DATA_DIR,
                  name: read.name,
                  bytes: read.bytes,
                })
                persistedPath = persisted.path
                defaultDisplayName = persisted.name
                if (persisted.created) newlyPersistedIfcPath = persisted.path
              } catch (error) {
                json(response, 500, {
                  ok: false,
                  error: {
                    code: 'file-write-failed',
                    message: `保存上传的 IFC 文件失败：${error instanceof Error ? error.message : String(error)}`,
                  },
                })
                return
              }
            }
            const requestedName = rest['displayName']
            const displayName = typeof requestedName === 'string' ? requestedName.trim() : ''
            body = {
              ...rest,
              path: persistedPath,
              ...(displayName === '' ? { displayName: defaultDisplayName } : {}),
            }
          } else if ((body as Record<string, unknown>)['path'] !== undefined) {
            const legacyBody = body as Record<string, unknown>
            const checked = await checkLocalFilePath(resolveRelativeCandidate(legacyBody['path']), {
              capabilities: ifcReadCapabilities,
              maxBytes: IFC_MAX_LOCAL_FILE_BYTES,
            })
            if (checked.valid !== true) {
              const frame = mapLegacyIfcReadError(checked)
              json(response, frame.status, frame.body)
              return
            }
            body = { ...legacyBody, path: checked.realPath }
          }
        } else if (url.pathname === '/api/ifc/open' && record['path'] !== undefined) {
          const checked = await checkLocalFilePath(resolveRelativeCandidate(record['path']), {
            capabilities: ifcReadCapabilities,
            maxBytes: IFC_MAX_LOCAL_FILE_BYTES,
          })
          if (checked.valid !== true) {
            const frame = mapLegacyIfcReadError(checked)
            json(response, frame.status, frame.body)
            return
          }
          body = { ...record, path: checked.realPath }
        }
      }

      // 工程量统计（ADR-0105）的 CSV 导出复用统一文件 I/O：
      // `?format=csv` 正常返回 CSV 字节；带 `sink=path&path=` 时由下面的
      // `respondExportWithSink` 写盘并回 JSON（路径安全 / 原子写 / 覆盖口径都在
      // 既有实现里，插件不另造）。
      let takeoffSink: { readonly sink: FileSink | undefined; readonly prefix: 'quantity-takeoff' } | undefined
      if (
        url.pathname === '/api/struct/quantity-takeoff' &&
        request.method === 'GET' &&
        url.searchParams.get('format') === 'csv'
      ) {
        const sinkQuery = resolveFileSinkQuery(url.searchParams)
        if (sinkQuery.ok !== true) {
          const frame = fileSinkFailure(sinkQuery.error)
          json(response, frame.status, frame.body)
          return
        }
        takeoffSink = {
          sink: sinkQuery.sink,
          prefix: 'quantity-takeoff',
        }
      }
      let routeResult
      try {
        routeResult = await pluginHttpRoute.handle({
          method: request.method ?? 'GET',
          pathname: url.pathname,
          search: url.searchParams,
          body,
          ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
          allowedReadRoots,
        })
      } catch (error) {
        if (newlyPersistedIfcPath !== null) {
          await rm(newlyPersistedIfcPath, { force: true }).catch(() => {})
        }
        throw error
      }
      // 校验或 IFC 解析失败时立即回收本次新建的上传文件，不留永久孤儿文件（ADR-0083 P1-5）。
      if (newlyPersistedIfcPath !== null && routeResult.status >= 400) {
        await rm(newlyPersistedIfcPath, { force: true }).catch(() => {})
      }
      // 多高层写路由：成功且文档真的变化才记一步撤销（标签按动作）。
      if (
        isMultistoryRoute &&
        request.method !== 'GET' &&
        routeResult.status < 400 &&
        multistoryPrevious !== undefined
      ) {
        const after = readWorkbenchDocument(host.ctx)
        if (after !== undefined && !sameDocument(multistoryPrevious, after)) {
          recordHistoryStep(
            documentSession,
            multistoryPrevious,
            multistoryHistoryLabel(body),
            { scope: 'edit' },
          )
        }
      }
      if (
        takeoffSink?.sink?.kind === 'path' &&
        routeResult.status === 200 &&
        'binary' in routeResult
      ) {
        const rawView = url.searchParams.get('view')
        const view = rawView === 'details' || rawView === 'detail' ? 'details' : 'summary'
        const frame = await respondExportWithSink({
          sink: takeoffSink.sink,
          status: routeResult.status,
          body: { ok: true, format: 'csv', view },
          bytes: routeResult.binary,
          filename: `${takeoffSink.prefix}-${view}.csv`,
          capabilities: fileIoCapabilities,
        })
        json(response, frame.status, frame.body)
        return
      }
      if ('binary' in routeResult) {
        binary(response, routeResult.status, routeResult.binary, routeResult.headers ?? {})
      } else {
        json(response, routeResult.status, routeResult.json)
      }
      return
    }

    // ── 未装配专业插件时的显式 503 提示（无编译期包依赖）──────────
    if (url.pathname === '/api/steel' || url.pathname.startsWith('/api/steel/')) {
      json(response, 503, {
        ok: false,
        error: {
          code: 'steel-design-unavailable',
          message:
            `当前配置（${profileId}）没有装配钢结构设计插件` +
            '（bio-plugin-steel-design）；请在配置清单里启用它，或切换到含钢结构的配置。',
        },
      })
      return
    }

    if (url.pathname === '/api/concrete' || url.pathname.startsWith('/api/concrete/')) {
      json(response, 503, {
        ok: false,
        error: {
          code: 'concrete-design-unavailable',
          message:
            `当前配置（${profileId}）没有装配混凝土设计插件` +
            '（bio-plugin-concrete-design）；请在配置清单里启用它，或切换到含混凝土设计的配置。',
        },
      })
      return
    }

    if (url.pathname === '/api/aluminum' || url.pathname.startsWith('/api/aluminum/')) {
      json(response, 503, {
        ok: false,
        error: {
          code: 'aluminum-design-unavailable',
          message:
            `当前配置（${profileId}）没有装配铝合金设计插件` +
            '（bio-plugin-aluminum-design）；请在配置清单里启用它，或切换到含铝合金设计的配置。',
        },
      })
      return
    }

    if (url.pathname === '/api/timber' || url.pathname.startsWith('/api/timber/')) {
      json(response, 503, {
        ok: false,
        error: {
          code: 'timber-design-unavailable',
          message:
            `当前配置（${profileId}）没有装配木结构设计插件` +
            '（bio-plugin-timber-design）；请在配置清单里启用它，或切换到含木结构设计的配置。',
        },
      })
      return
    }

    if (
      url.pathname === '/api/bim/project' ||
      url.pathname.startsWith('/api/bim/project/') ||
      url.pathname === '/api/bim/clash'
    ) {
      json(response, 503, {
        ok: false,
        error: {
          code: 'capability-missing',
          message:
            `当前配置（${profileId}）没有装配 BIM 项目文档能力` +
            '（bio-plugin-ifc 的 ifcLinks）；请切换到 bim 配置。',
        },
      })
      return
    }

    if (url.pathname === '/api/ifc' || url.pathname.startsWith('/api/ifc/')) {
      json(response, 503, {
        ok: false,
        error: {
          code: 'capability-missing',
          message:
            `当前配置（${profileId}）没有装配 IFC 查看插件` +
            '（bio-plugin-ifc）；请切换到 bim 配置再打开 IFC。',
        },
      })
      return
    }

    // ── 结构工作台：浏览器只读快照 + 事件流 ─────────────────────
    //
    // `GET` 只读：不打开文档、不求解、不发事件。若在这里"顺手打开默认工作区"，
    // 一次轮询就会把用户正在看的结果换成另一份文档的结果。
    if (url.pathname === '/api/struct/state') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error:
            `当前配置（${profileId}）没有装配结构工作台` +
            '（bio-plugin-struct-workbench），没有可显示的结构文档与结果。',
        })
        return
      }
      // 历史属于**会话**而不是文档，所以拼在快照上（`stateWithHistory`）：
      // 每次请求都读当前栈顶，不会被快照的并发去重缓存拖成旧值。
      // M2 的 `documentIdentity` 同理：它是会话里"这份文档写回哪"的唯一答案。
      //
      // 响应对象按状态缓存（见 `src/struct-state-cache.ts`）：打开工作区时同一
      // 状态的请求会串行重复几次；复用一个对象还能让 HTTP 层复用 JSON / gzip。
      // 验算规格与当前判据也先现读并进键（活表变化会让键不同），状态键前后
      // 一致时复用同一响应对象，避免重复构建 90 MB 级快照和重新 gzip。
      const service = host.ctx.structAnalysis
      let beforeBase: StructStateCacheKey | undefined
      let beforeFull: StructStateCacheKey | undefined
      try {
        beforeBase = collectStructStateCacheKey(service, documentSession)
      } catch {
        beforeBase = undefined
      }
      if (beforeBase === undefined) {
        // 读状态本身失败：不拿旧响应冒险，走下面的现算。
        structStateResponseCache.clear()
      } else if (structStateResponseCache.matchesBaseKey(beforeBase)) {
        // 仅在便宜键可能命中时才提前跑一次 runChecks 验证活表；
        // 冷未命中（首开 / 编辑 / 求解后）直接走 buildStructSnapshot，避免单次请求跑两次 runChecks。
        try {
          beforeFull = collectStructStateCacheKey(
            service,
            documentSession,
            structStateChecksSnapshot(service),
          )
        } catch {
          beforeFull = undefined
        }
        if (beforeFull !== undefined) {
          const cached = structStateResponseCache.get(beforeFull)
          if (cached !== undefined) {
            json(response, 200, cached)
            return
          }
        } else {
          structStateResponseCache.clear()
        }
      } else {
        structStateResponseCache.clear()
      }

      const payload = {
        ...stateWithHistory(await structSnapshots('struct/state'), documentSession),
        documentIdentity: documentSession.documentIdentity(),
      }
      // 构建期间状态可能变化（尤其是异步 25 ms 合并窗口里）：键不一致就不把
      // 这份结果记入缓存。响应本身与未加缓存时同一份。
      let after: StructStateCacheKey | undefined
      try {
        after = collectStructStateCacheKey(service, documentSession, {
          checkSpecs: payload.checkSpecs,
          checks: payload.checks,
          checksError: payload.checksError,
        })
      } catch {
        after = undefined
      }
      const keyStable =
        beforeBase !== undefined &&
        after !== undefined &&
        (beforeFull !== undefined
          ? sameStructStateCacheKey(beforeFull, after)
          : sameStructStateBaseKey(beforeBase, after))
      if (keyStable && after !== undefined) {
        structStateResponseCache.set(after, payload)
      } else {
        structStateResponseCache.clear()
      }
      json(response, 200, payload)
      return
    }

    // ── 框架应力云图（P148）──────────────────────────────────────
    //
    //   GET /api/struct/frame-stress?case=<工况名>
    //     → 200 { ok:true, caseName, units:'Pa', members, skipped, notes }
    //
    // 只读、**允许锁定态**（与导出/检查一致）：只读工作台缓存
    // （`derivedModel()` 含 memberToElements + `result()`），不写文档/结果，
    // 不占撤销栈。状态码口径在 `src/frame-stress.ts`（纯函数，可测）：
    // 503 没有结构工作台 / 409 无文档或无结果 / 422 工况不存在或非静力。
    if (url.pathname === FRAME_STRESS_ENDPOINT) {
      if (request.method !== 'GET') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/struct/frame-stress 只接受 GET。',
            field: 'method',
          },
        })
        return
      }
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法读取框架应力。',
            field: 'document',
          },
        })
        return
      }
      const service = host.ctx.structAnalysis
      const result = await frameStressRequest({
        ...(service === undefined ? {} : { service }),
        caseName: url.searchParams.get('case') ?? '',
      })
      json(response, result.status, result.body)
      return
    }

    // SSE：`event:` 直接用 Cordis 的事件名，浏览器 EventSource 按同名监听。
    // 载荷只有元数据（见 src/struct-events.ts），完整快照仍走 /api/struct/state。
    if (url.pathname === '/api/struct/events') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: `当前配置（${profileId}）没有装配结构工作台，没有事件可推。`,
        })
        return
      }
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      })
      // 先写一行注释：让浏览器立刻把连接视为已建立，而不是等第一条事件。
      response.write(': connected\n\n')
      const unsubscribe = structEvents.subscribe((event) => {
        try {
          response.write(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`)
        } catch (error) {
          // 单个连接写失败（浏览器已关标签页等）不应影响其他连接。
          console.error('[bio-demo] 结构事件推送失败', error)
          cleanup()
        }
      })
      // 心跳：代理会掐掉长时间无数据的连接；注释行不触发浏览器事件。
      const heartbeat = setInterval(() => {
        response.write(': ping\n\n')
      }, 15_000)
      heartbeat.unref()

      let closed = false
      /** 关闭清理可重入：request close 与 response error 可能都触发。 */
      function cleanup(): void {
        if (closed) return
        closed = true
        clearInterval(heartbeat)
        unsubscribe()
      }
      request.once('close', cleanup)
      // 已断开的 socket 上写数据会触发 response 的 'error'（如 EPIPE）；
      // 不监听会让整个演示进程因一个关掉的标签页而崩掉。
      response.once('error', (error) => {
        console.error('[bio-demo] 结构事件连接出错，已关闭', error)
        cleanup()
      })
      return
    }

    // 打开文档（编辑入口）：唯一能拿到 `editable` 宽松打开的地方。
    //
    // `/api/solve` 恒严格打开（求解是"这份文档能不能算"的最终判定）；
    // 坏文档要能进编辑器修，就必须有第二个入口。这里**不**放宽 solve。
    //
    // 响应同时给两个问题口径：`issues` 是打开时刻的决策（打开时宿主特化注册表
    // 的快照），`documentIssues` 是展示（当前配置注入的特化注册表）。打开后
    // 特化插件后装/卸载时二者会不同；客户端不能用后者里的 error 反推可算性，
    // 详见 src/struct-open.ts。
    //
    // 状态码口径：
    //  - 200：打开成功（editable 下内容层 error 也算成功，`analysisBlocked: true`）；
    //  - 400：请求不可解释（缺 document / mode 未知）、文件层 error、或 strict 下的
    //    内容层 error。文档层判定全部交给服务，HTTP 层不按 error code 数量猜。
    if (url.pathname === '/api/struct/open' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error:
            `当前配置（${profileId}）没有装配结构工作台` +
            '（bio-plugin-struct-workbench），无法打开文档。',
        })
        return
      }
      const body = await readBody(request)
      let payload: OpenRequestBody
      try {
        payload = body ? (JSON.parse(body) as OpenRequestBody) : {}
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON' })
        return
      }
      if (respondSolveInProgress(response, '打开新文档')) return
      // 磁盘项目由服务端直接取正文：`/api/state` 已经把这个工作区的正文发给
      // 客户端，打开再原样 POST 回来一次（大项目十几 MB）只是白搬一遍。
      // 夹具/生成文档不走这条（每次读取都是新 guid，必须打开客户端看到的那一份）。
      if (payload.fromWorkspace === true && (payload.document === undefined || payload.document === null)) {
        const workspaceId = payload.workspace
        if (typeof workspaceId !== 'string' || workspaceId === '') {
          json(response, 400, { error: 'fromWorkspace 需要同时提供 workspace' })
          return
        }
        try {
          const document = resolveWorkspaceDocumentForOpen(
            host.ctx,
            workspaceId,
            documentSession,
            workspaceProjects,
          )
          if (document === undefined) {
            json(response, 400, {
              error: `工作区 ${workspaceId} 不是磁盘项目，不能由服务端按 workspace 打开`,
            })
            return
          }
          payload = { ...payload, document }
        } catch (error) {
          const status = error instanceof UnknownWorkspaceError ? 400 : 500
          json(response, status, { error: error instanceof Error ? error.message : String(error) })
          return
        }
      }
      // 打开会**换掉**工作台里的文档：先留一份旧的，供"替换模型后 Ctrl+Z"恢复
      // （撤销点的判定在 `DocumentSession.recordOpen` 里：切工作区不留撤销点）。
      const previous = readWorkbenchDocument(host.ctx)
      // 请求里的 workspace 只用于归属登记（openRequest 本身不读它）：宿主打开
      // 磁盘项目时靠它把「工作台里这份文档属于哪个工作区」告诉会话，否则
      // /api/workspace/save 只能沿用上一次的归属，可能写错项目目录。
      const requestedWorkspace =
        typeof payload.workspace === 'string' && payload.workspace !== ''
          ? payload.workspace
          : undefined
      const attempt = openRequest(
        host.ctx.structAnalysis,
        payload,
        {
          opened: (document) => {
            // 先判断"是不是换了工作区"再记账：`recordOpen` 会把归属改成新工作区，
            // 之后就分不清"刷新重开同一工作区"与"真的切了工作区"。
            releaseLockAfterDocumentReplaced(requestedWorkspace)
            documentSession.recordOpen(previous, document, requestedWorkspace)
          },
        },
        validationRegistriesFromContext(host.ctx),
      )
      // 打开成功后按**当前派生 hash** 恢复持久化结果（P150）：重启 / 重新打开
      // 项目后不点求解也能看到上次结果。恢复必须发生在响应之前——客户端随后
      // 拉 `/api/struct/state` 时工作台里已经有 run。失败只 warning，不破坏打开。
      if (attempt.ok) {
        await resultPersistence.restoreForOpen(host.ctx.structAnalysis)
      }
      // 失败响应已经带 `{ ok: false, error, issues }`，与 solve 的错误风格一致：
      // 错误消息原样透出，不在这里改写成笼统的 500。
      json(response, attempt.ok ? 200 : 400, attempt)
      return
    }

    // ── 文件页（Ribbon「文件」）：打开 / 下载 / 导出 ──────────────
    //
    // 全部只读或走既有写路径：
    //  - document.json 只读当前工作台文档；
    //  - document/open 就是宽松打开（`open({mode:'editable'})`），不新增写路径；
    //  - validate 只校验、不调用 open（不替换文档、不发事件）；
    //  - 两个 CSV 只读快照/文档，不求解、不缓存。
    //
    // 响应构造在 `src/document-api.ts`（可单测）；这里只做能力检查与 HTTP 帧。
    if (url.pathname === '/api/struct/document.json' && request.method === 'GET') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台（bio-plugin-struct-workbench），` +
              '没有可下载的文档。',
            field: 'document',
          },
        })
        return
      }
      respond(response, documentJsonResponse(readWorkbenchDocument(host.ctx)))
      return
    }

    if (url.pathname === '/api/struct/document/open' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台（bio-plugin-struct-workbench），` +
              '无法打开文档。',
            field: 'document',
          },
        })
        return
      }
      const bodyRead = await readFileIoJsonBody(
        request,
        base64JsonBodyLimit(fileIoCapabilities.maxUploadBytes),
      )
      if (!bodyRead.ok) {
        json(response, bodyRead.status, bodyRead.body)
        return
      }
      const body = bodyRead.text
      if (respondSolveInProgress(response, '打开文档')) return
      // 打开会换掉工作台里的文档：与 `/api/struct/open` 一样先留旧文档，
      // 供"替换模型后 Ctrl+Z"恢复（见 `DocumentSession.recordOpen`）。
      const previous = readWorkbenchDocument(host.ctx)
      // 统一文件 IO（M0）：`{ source: FileSource }` 时服务端读文件，再走完全
      // 相同的 parse → validate → open（不新增第二条打开路径）。
      let sourceText: string | null = null
      // M2：路径来源要记住真实路径，之后「保存」直接写回它（工作区来源清空）。
      let sourcePath: string | undefined
      let sourceName: string | undefined
      if (body.trim() !== '') {
        let parsedBody: unknown
        try {
          parsedBody = JSON.parse(body)
        } catch {
          // 坏 JSON 交给 `documentOpenResponse` 给出稳定 `invalid-json` 错误。
          parsedBody = undefined
        }
        if (hasFileSource(parsedBody)) {
          const resolved = await resolveFileSourceRequest(parsedBody, {
            capabilities: fileIoCapabilities,
            maxBytes: fileIoCapabilities.maxUploadBytes,
          })
          if (resolved.ok !== true) {
            const frame = fileSourceFailure(resolved.error)
            json(response, frame.status, frame.body)
            return
          }
          sourceText = Buffer.from(resolved.bytes).toString('utf8')
          sourcePath = resolved.path
          sourceName = resolved.name
        }
      }
      const observer = {
        // 文件页"打开"是**换工程**：按任务默认值清空历史，不产生撤销步
        // （生成替换走 `/api/struct/open`，那条会记一步，见 recordOpen）。
        opened: (document: ProjectDocumentV8) => {
          // M3：路径若位于某个已注册根的项目目录内，同时带上 workspaceId
          // （文件路径身份 + 工作区身份合并）；保存仍写回该文件本身。
          const sourceWorkspaceId =
            sourcePath === undefined
              ? undefined
              : workspaceIdForLocalFilePath(workspaceRoots.roots(), sourcePath)
          documentSession.recordOpen(previous, document, sourceWorkspaceId, {
            clear: true,
            ...(sourcePath === undefined ? {} : { sourcePath }),
            ...(sourceName === undefined ? {} : { sourceName }),
          })
          // 文件页「打开」同样是换模型：释放服务端锁并推送。
          releaseLockAfterDocumentReplaced()
        },
      }
      const opened =
        sourceText === null
          ? documentOpenResponse(
              host.ctx.structAnalysis,
              body,
              observer,
              validationRegistriesFromContext(host.ctx),
            )
          : documentOpenFromSourceResponse(
              host.ctx.structAnalysis,
              sourceText,
              observer,
              validationRegistriesFromContext(host.ctx),
            )
      // 文件页打开与 `/api/struct/open` 同一条恢复契约（P150）：响应前恢复，
      // 保证随后拉状态的面板能看到结果。
      if (opened.status === 200) {
        await resultPersistence.restoreForOpen(host.ctx.structAnalysis)
      }
      respond(response, opened)
      return
    }

    // 只校验不打开：不需要能力检查（纯校验器 + 宿主特化注册表），也不改任何状态。
    if (url.pathname === '/api/struct/document/validate' && request.method === 'POST') {
      respond(
        response,
        documentValidateResponse(await readBody(request), validationRegistriesFromContext(host.ctx)),
      )
      return
    }

    // ── M2：保存 / 另存为（统一文件 IO 的"写"入口）──────────────────
    //
    // 与导出（M1）对称：目标既有下载态也有本机路径态，写盘复用同一个
    // `writeFileSink`（同目录临时文件 + rename、roots 校验、覆盖口径）。
    // 判定/错误码全部在 `src/document-api.ts`（可单测）；这里只做能力检查、
    // 求解互斥与 HTTP 帧。
    if (
      (url.pathname === '/api/struct/document/save' ||
        url.pathname === '/api/struct/document/save-as') &&
      request.method === 'POST'
    ) {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台（bio-plugin-struct-workbench），` +
              '没有可保存的文档。',
            field: 'document',
          },
        })
        return
      }
      const savingAs = url.pathname === '/api/struct/document/save-as'
      if (respondSolveInProgress(response, savingAs ? '另存为' : '保存文档')) return
      const bodyText = await readBody(request)
      let payload: unknown = {}
      if (bodyText.trim() !== '') {
        try {
          payload = JSON.parse(bodyText)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'invalid-json',
              message: savingAs
                ? '请求体不是合法 JSON；另存为需要 { "sink": <FileSink> }。'
                : '请求体不是合法 JSON；保存的请求体形如 { "sink"?: <FileSink> }。',
              field: 'body',
            },
          })
          return
        }
      }
      const sink = isRecord(payload) ? payload['sink'] : undefined
      const document = readWorkbenchDocument(host.ctx)
      const frame = savingAs
        ? await documentSaveAsResponse({
            document,
            session: documentSession,
            sink,
          capabilities: fileIoCapabilities,
          allowIssues: isRecord(payload) && payload['allowIssues'] === true,
          workspaceIdForPath: (path) =>
            workspaceIdForLocalFilePath(workspaceRoots.roots(), path),
          registries: validationRegistriesFromContext(host.ctx),
          })
        : await documentSaveResponse({
            document,
            session: documentSession,
            sink,
            capabilities: fileIoCapabilities,
            workspaceIdForPath: (path) =>
              workspaceIdForLocalFilePath(workspaceRoots.roots(), path),
            // 工作区身份的保存沿用既有实现：是磁盘项目才写 `project.json`。
            saveWorkspace: () =>
              saveWorkspaceDocument({
                root: workspaceProjects,
                session: documentSession,
                workbench: host.ctx,
              }),
          })
      respond(response, frame)
      return
    }

    if (url.pathname === '/api/struct/export/results.csv' && request.method === 'GET') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台（bio-plugin-struct-workbench），` +
              '没有可导出的结果。',
            field: 'case',
          },
        })
        return
      }
      // M1：`?sink=path&path=` / `?savePath=` 时服务端写盘；否则维持 CSV 字节。
      const sinkQuery = resolveFileSinkQuery(url.searchParams)
      if (sinkQuery.ok !== true) {
        const frame = fileSinkFailure(sinkQuery.error)
        json(response, frame.status, frame.body)
        return
      }
      // 与 `/api/struct/state` 同一份快照：导出的数字必须就是界面正在显示的那一份。
      const result = resultsCsvResponse(
        buildCurrentStructSnapshotForResultsCsv(),
        url.searchParams.get('case') ?? '',
      )
      if (sinkQuery.sink?.kind === 'path' && result.status === 200) {
        const frame = await exportFrameWithSink(result, sinkQuery.sink, {
          // CSV 的响应体是文本；BOM 在字符串里，按 UTF-8 原样编码。
          bytes: Buffer.from(result.body, 'utf8'),
          filename: 'results.csv',
        })
        json(response, frame.status, frame.body)
        return
      }
      respond(response, result)
      return
    }

    if (url.pathname === '/api/struct/export/model.csv' && request.method === 'GET') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台（bio-plugin-struct-workbench），` +
              '没有可导出的模型。',
            field: 'document',
          },
        })
        return
      }
      const sinkQuery = resolveFileSinkQuery(url.searchParams)
      if (sinkQuery.ok !== true) {
        const frame = fileSinkFailure(sinkQuery.error)
        json(response, frame.status, frame.body)
        return
      }
      const result = modelCsvResponse(readWorkbenchDocument(host.ctx))
      if (sinkQuery.sink?.kind === 'path' && result.status === 200) {
        const frame = await exportFrameWithSink(result, sinkQuery.sink, {
          bytes: Buffer.from(result.body, 'utf8'),
          filename: 'model.csv',
        })
        json(response, frame.status, frame.body)
        return
      }
      respond(response, result)
      return
    }

    // ── 服务端模型锁：`GET` 读状态，`POST` 设置 ─────────────────
    //
    // P104 起界面锁与服务端锁是**同一把**：workbench 的锁定/解锁先 `POST`
    // 到这里，成功后才改本地；求解后自动锁也走同一端点。服务端态
    // `DocumentSession.locked` 供编辑路由（409）与 AI 工具兜底，并在此推送
    // `struct/lock-changed` 给所有 SSE 连接。
    //
    // 边界：这是**进程级**会话态，不是多用户鉴权；同一进程的所有连接共享。
    // 锁不随文档保存，打开/替换文档与换配置时由服务端释放/重置。
    if (url.pathname === '/api/struct/lock') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），没有可锁定的模型。',
            field: 'document',
          },
        })
        return
      }
      if (request.method === 'GET') {
        json(response, 200, {
          ok: true,
          locked: documentSession.locked,
          history: documentSession.historyState(),
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: '/api/struct/lock 只接受 GET / POST。', field: 'method' },
        })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const locked =
        payload !== null && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)['locked']
          : undefined
      if (typeof locked !== 'boolean') {
        json(response, 400, {
          error: {
            code: 'lock-invalid',
            message: '请求体必须是 {"locked": true|false}；缺字段或非布尔值一律拒绝。',
            field: 'locked',
          },
        })
        return
      }
      // 写锁 + 推 SSE：所有连接的客户端、AI 面板旁边的界面都跟着变。
      const changed = setServerModelLock(locked)
      json(response, 200, {
        ok: true,
        locked: documentSession.locked,
        changed,
        history: documentSession.historyState(),
      })
      return
    }

    // 撤销"用生成结果替换当前模型"这一步（生成对话框承诺的 Ctrl+Z）。
    //
    // 为什么是文档级撤销、边界在哪，见 `src/struct-undo.ts` 文件头：在当前文件
    // 所有权下改不了工作台的命令栈（`edit()` 不做事务分组、`transaction()`
    // 不允许嵌套，而生成器自带一个事务）。这里只是 HTTP 帧。
    //
    // 409 而不是 400：请求本身合法，只是"此刻没有可撤销的替换"。
    if (
      (url.pathname === '/api/struct/undo' || url.pathname === '/api/struct/redo') &&
      request.method === 'POST'
    ) {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），没有可撤销 / 重做的文档。',
            field: 'document',
          },
        })
        return
      }
      // 锁的判定分两处：请求体可选的 `locked`（给绕过界面的脚本）与服务端
      // `DocumentSession.locked`（`POST /api/struct/lock` 显式设置）。任一为真
      // 都拒绝——服务端锁是真的，不因为请求体没写 `locked` 就被绕过。
      // 空体 / 非法 JSON 按"没锁定"处理：撤销请求本身没有别的载荷。
      const body = await readBody(request)
      let payload: Record<string, unknown> = {}
      if (body !== '') {
        try {
          const parsed: unknown = JSON.parse(body)
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            payload = parsed as Record<string, unknown>
          }
        } catch {
          json(response, 400, {
            error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
          })
          return
        }
      }
      if (respondSolveInProgress(response, url.pathname === '/api/struct/undo' ? '撤销' : '重做')) {
        return
      }
      const options = { locked: payload['locked'] === true || documentSession.locked }
      const attempt =
        url.pathname === '/api/struct/undo'
          ? undoRequest(host.ctx.structAnalysis, documentSession, options)
          : redoRequest(host.ctx.structAnalysis, documentSession, options)
      // 409：请求合法，只是"此刻不能撤 / 重做"（栈空 / 锁定 / 正在求解）。
      json(response, attempt.ok ? 200 : 409, attempt)
      return
    }

    // ── 构件引用清单（删除前的只读查询）──
    //
    //   GET /api/struct/member-references?id=N
    //     → 200 { ok:true, member, references:{ supports, patternLoads, timeSeriesLoads, total } }
    //     → 400 { ok:false, issues }
    //
    // 为什么单独一条 GET：界面要在弹"删除确认框"之前拿到"会一并删掉什么"。
    // 让客户端去 `/api/struct/state` 里自己扫荷载样式与时程工况等于把引用规则
    // 抄第二份（支座锚 `member-end`、时程锚 `target.member`），迟早与删除守卫漂移。
    // 复用 `src/struct-edit.ts` 的纯函数 → store 的 `collectMemberReferences`。
    // POST 变体：大选择集（框选几千根构件）时 `?ids=` 会把 URL 撑到
    // 服务器/代理的请求头上限（实测 9600 根 → HTTP 431），删除流程直接中断。
    // 批量删除的引用清单改走 body，形状与 GET 批量完全一致。
    if (url.pathname === '/api/struct/member-references' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），读不到构件引用。',
            field: 'document',
          },
        })
        return
      }
      let body: unknown
      try {
        body = await readJsonBody(request)
      } catch {
        json(response, 400, {
          ok: false,
          error: {
            code: 'invalid-json',
            message: '/api/struct/member-references 的请求体必须是 { ids:[正整数] }。',
            field: 'ids',
          },
        })
        return
      }
      const rawIds =
        typeof body === 'object' && body !== null && Array.isArray((body as { ids?: unknown }).ids)
          ? (body as { ids: unknown[] }).ids
          : null
      if (rawIds === null) {
        json(response, 400, {
          ok: false,
          error: {
            code: 'invalid-parameter',
            message: '/api/struct/member-references 的请求体必须是 { ids:[正整数] }。',
            field: 'ids',
          },
        })
        return
      }
      const ids = rawIds.map((part) => (typeof part === 'string' && /^\d+$/.test(part) ? Number(part) : part))
      const result = memberReferencesBatchRequest(host.ctx.structAnalysis, ids)
      json(response, result.ok ? 200 : 400, result)
      return
    }

    if (url.pathname === '/api/struct/member-references' && request.method === 'GET') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），读不到构件引用。',
            field: 'document',
          },
        })
        return
      }
      // 批量形态：`?ids=1,2,3` → `{ ok:true, entries:[…] }`（一次读文档）。
      //
      // 批量删除前逐根 GET 会是 N 次网络 + N 次文档扫描；这里一条请求拿全。
      // 单条 `?id=N` 的响应形状保持不变（旧客户端 / 脚本继续可用）。
      const rawIds = url.searchParams.get('ids')
      if (rawIds !== null) {
        const ids = rawIds
          .split(',')
          .map((part) => part.trim())
          .map((part) => (/^\d+$/.test(part) ? Number(part) : part))
        const result = memberReferencesBatchRequest(host.ctx.structAnalysis, ids)
        json(response, result.ok ? 200 : 400, result)
        return
      }
      // query 里的一切都是字符串：纯数字串转成 number（"02" 也接受），
      // 其余原样交给纯函数，让它给出「实际 "abc"」这种可操作错误。
      const rawId = url.searchParams.get('id')
      const idParam =
        rawId === null ? undefined : /^\d+$/.test(rawId) ? Number(rawId) : rawId
      const result = memberReferencesRequest(host.ctx.structAnalysis, idParam)
      json(response, result.ok ? 200 : 400, result)
      return
    }

    // ── DXF 导入（P6.1，ADR-0031）──────────────────────────────────
    //
    //   POST /api/struct/import-dxf
    //        { action:'preview'|'apply', file:{ name, dataBase64 }, rules }
    //
    // 两步（与 SAP2000 的 DXF 导入同一范式）：
    //   1. preview：只算不写，返回构件 / 连接数、按层统计、skipped 分类、
    //      吸附对数、重复段、notes —— 用户先看清会发生什么；
    //   2. apply：**用同一份 payload 重新计算**，校验候选文档（有 error 就
    //      422 列 issues，一个字节都不写），通过后一次 `edit()` 写入
    //      （构件 + 连接共用一个撤销步）。
    //
    // 内核（draft-rs 的 `draft_io.js`）按 `DXF_MODULE` → `DRAFT_MODULE` 在
    // **请求时**解析：没配置时 struct 配置照常启动，只有这条命令 503 并
    // 说明怎么构建 / 怎么配。逻辑与状态码在 `src/dxf-import.ts`（纯函数，可测）。
    if (url.pathname === DXF_IMPORT_ENDPOINT) {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/struct/import-dxf 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      // 先按 Content-Length 挡掉明显超限的请求体（原始 DXF 上限 20 MB，
      // base64 后约 27 MB；这里只留 JSON 包装的余量）。
      const declaredLength = Number(request.headers['content-length'] ?? 0)
      const maxBodyBytes = Math.ceil((MAX_DXF_BYTES * 4) / 3) + 1024 * 1024
      if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
        json(response, 413, {
          error: {
            code: 'dxf-file-too-large',
            message:
              `请求体 ${(declaredLength / 1024 / 1024).toFixed(1)} MB 超过上限：` +
              `原始 DXF 不能大于 ${(MAX_DXF_BYTES / 1024 / 1024).toFixed(0)} MB。请拆分图纸。`,
            field: 'file.dataBase64',
          },
        })
        return
      }
      const body = await readBody(request, maxBodyBytes)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      // 预览与写入的守卫不同：预览只读文档（求解期间也能看计划），写入要过
      // 求解互斥与模型锁。action 从运行时对象里取，畸形值交给纯函数报 400。
      const requestedAction =
        payload !== null && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)['action']
          : undefined
      const wantsWrite = requestedAction === 'apply'
      const service = host.ctx.structAnalysis
      if (wantsWrite && service !== undefined && respondSolveInProgress(response, '导入 DXF')) return
      // 撤销点用**写入前一刻**的 v7 快照（解析 DXF 是 await，提前读会记错文档）。
      let writePrevious: ProjectDocumentV8 | undefined
      const result = await dxfImportRequest({
        payload,
        ...(service === undefined ? {} : { service }),
        opener: createDxfOpener(),
        locked: documentSession.locked,
        registries: validationRegistriesFromContext(host.ctx),
        ...(wantsWrite
          ? {
              onWillWrite: (documentV7) => {
                // 撤销点直接记 v7 快照：v6 投影装不下 joints 身份 / nextJointId，
                // 撤销会变成"重新迁移一份等价文档"而不是全量恢复（P23）。
                writePrevious = documentV7
              },
            }
          : {}),
      })
      // 只有真的写入成功才压撤销点（失败时文档没变，压了会让 Ctrl+Z 撤掉空气）。
      if (result.body.ok && result.body.action === 'apply') {
        recordEditRequest(documentSession, DXF_IMPORT_ENDPOINT, payload, writePrevious, true)
      }
      json(response, result.status, result.body)
      return
    }

    // ── SAP2000 .s2k 导入（P7.17，ADR-0053）────────────────────────
    //
    //   POST /api/struct/import-s2k
    //        { action:'preview'|'apply', file:{ name, dataBase64 } }
    //     → 200 { ok:true, report, applied?, issues?, session? }
    //
    // 与 DXF 导入同一范式、**不同的写入语义**：
    //  - preview 只算不写（锁定 / 求解期间也能看计划）；
    //  - apply 构建一份**全新 v7 文档**（joints 一等实体）并 `service.open()`——
    //    整份替换当前模型，不合并、不 append；路由层把替换前后记成**一步**
    //    替换历史（Ctrl+Z 回导入前，joints / nextJointId 全量恢复）。
    //  - 写入前用 `validateDocumentForOpen`（= v7 校验器 + 内容层）校验候选文档；
    //    有 error 就 422 列 issues，一个字节都不写。
    //  - 原始文件上限 64 MB；先按 Content-Length 挡掉明显超限的请求体
    //    （base64 后约 86 MB），避免为超限文件先读入内存。
    //  - `service.open` 自身发 `struct/document-changed`（换文档），路由不再另发。
    if (url.pathname === S2K_IMPORT_ENDPOINT) {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/struct/import-s2k 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法导入 SAP2000 .s2k。',
            field: 'document',
          },
        })
        return
      }
      const declaredLength = Number(request.headers['content-length'] ?? 0)
      const maxBodyBytes = Math.ceil((MAX_S2K_BYTES * 4) / 3) + 1024 * 1024
      if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
        json(response, 413, {
          error: {
            code: 's2k-file-too-large',
            message:
              `请求体 ${(declaredLength / 1024 / 1024).toFixed(1)} MB 超过上限：` +
              `原始 S2K 不能大于 ${(MAX_S2K_BYTES / 1024 / 1024).toFixed(0)} MB。`,
            field: 'file.dataBase64',
          },
        })
        return
      }
      const body = await readBody(request, maxBodyBytes)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const requestedAction =
        isRecord(payload) ? payload['action'] : undefined
      const wantsWrite = requestedAction === 'apply'
      const service = host.ctx.structAnalysis
      // 替换前 / 后的 v7 文档快照：成功时记**一步**替换历史（Ctrl+Z 回导入前），
      // 失败时不碰历史。快照用 v7 才能全量恢复 joints / nextJointId。
      let replaced: ProjectDocumentV8 | undefined
      let replacedPrevious: ProjectDocumentV8 | undefined
      const result = await s2kImportRequest({
        payload,
        ...(service === undefined ? {} : { service }),
        locked: documentSession.locked,
        solving: solveBackend.isRunning() || host.ctx.structAnalysis?.solving === true,
        registries: validationRegistriesFromContext(host.ctx),
        ...(wantsWrite
          ? {
              onWillReplace: (
                candidate: ProjectDocumentV8,
                previous: ProjectDocumentV8,
              ) => {
                replaced = candidate
                replacedPrevious = previous
              },
            }
          : {}),
      })
      // 替换成功：登记归属，并把替换前后记成一步 `replacement` 历史。
      // 失败时文档没变，历史必须原样保留。
      let responseBody: unknown = result.body
      if (
        result.body.ok &&
        result.body.action === 'apply' &&
        replaced !== undefined &&
        replacedPrevious !== undefined
      ) {
        documentSession.recordOpen(
          replacedPrevious,
          replaced,
          documentSession.active?.workspaceId,
          { label: '导入 S2K' },
        )
        responseBody = {
          ...result.body,
          session: { ...(result.body.session ?? { undo: 'one-step', reason: '' }), history: 'kept' },
        }
      }
      json(response, result.status, responseBody)
      return
    }

    // ── DXF 导出（P6.4，ADR-0037）──────────────────────────────────
    //
    //   POST /api/struct/export-dxf
    //        { scope:'all'|'selection', memberIds?, units:'m'|'mm',
    //          layerMode:'kind'|'section'|'group',
    //          includeLinks?, includeSupports?, includeNodes? }
    //     → 200 { ok:true, bytesBase64, filename, stats, layers, bbox, skipped, notes }
    //
    // **只读命令**：不写文档、不占撤销栈、不因模型锁/求解中被拒绝（锁定态照常
    // 允许导出）。内核（draft-rs 的 `draft_io.js`）在请求时解析：缺失时 503 并
    // 说明怎么构建 / 怎么配；struct 配置启动不依赖它。逻辑与状态码在
    // `src/dxf-export.ts`（纯函数，可测）。
    if (url.pathname === DXF_EXPORT_ENDPOINT) {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/struct/export-dxf 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法导出 DXF。',
            field: 'document',
          },
        })
        return
      }
      // 请求体只有选项（几百字节）：1 MB 上限只用于挡住畸形 / 恶意请求，
      // 不是对模型规模的限制（输出规模由模型决定）。
      const declaredLength = Number(request.headers['content-length'] ?? 0)
      const maxBodyBytes = 1024 * 1024
      if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
        json(response, 413, {
          error: {
            code: 'dxf-export-request-too-large',
            message: `请求体 ${(declaredLength / 1024).toFixed(0)} KB 超过上限 1 MB；导出选项本身只有几百字节，请检查请求。`,
            field: 'body',
          },
        })
        return
      }
      const body = await readBody(request, maxBodyBytes)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      // M1：请求体里的 `{sink}` 决定"写本机路径"还是"回字节给客户端下载"。
      const sinkBody = sinkFromBody(payload)
      if (sinkBody.ok !== true) {
        json(response, sinkBody.status, sinkBody.body)
        return
      }
      // 导出只消费 v7：`document()` 就是唯一出口，不再经 v6 只读投影。
      const service = host.ctx.structAnalysis
      // bind 保住方法里的 `this`（工作台实现依赖 `#store`）。
      const exportService =
        service === undefined ? undefined : { document: service.document.bind(service) }
      const result = await dxfExportRequest({
        payload,
        ...(exportService === undefined ? {} : { service: exportService }),
        writer: createDxfWriter(),
        locked: documentSession.locked,
      })
      const frame = await exportFrameWithSink(result, sinkBody.sink)
      json(response, frame.status, frame.body)
      return
    }

    // ── SAP2000 .s2k 导出（P7.18，ADR-0055）──────────────────────
    //
    //   POST /api/struct/export-s2k
    //        { units?: 'm'|'mm' }
    //     → 200 { ok:true, format:'s2k', filename, text, bytes, stats, bbox,
    //             warnings, skipped, notes }
    //
    // 与 DXF 导出同一范式、**只读语义**：不写文档、不占撤销栈、不因模型锁 /
    // 求解中被拒绝（锁定态照常导出）。逻辑与状态码在 `src/s2k-export.ts`
    // （纯函数，可测）：400 选项非法 / 409 无文档 / 422 空模型 / 503 能力缺失。
    // 请求体只是选项（几百字节）：1 MB 上限只用于挡住畸形 / 恶意请求。
    if (url.pathname === S2K_EXPORT_ENDPOINT) {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/struct/export-s2k 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法导出 SAP2000 .s2k。',
            field: 'document',
          },
        })
        return
      }
      const declaredLength = Number(request.headers['content-length'] ?? 0)
      const maxBodyBytes = 1024 * 1024
      if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
        json(response, 413, {
          error: {
            code: 's2k-export-request-too-large',
            message: `请求体 ${(declaredLength / 1024).toFixed(0)} KB 超过上限 1 MB；导出选项本身只有几百字节，请检查请求。`,
            field: 'body',
          },
        })
        return
      }
      const body = await readBody(request, maxBodyBytes)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      // M1：`{sink}` 与 DXF 导出同一口径（下载 / 本机路径）。
      const sinkBody = sinkFromBody(payload)
      if (sinkBody.ok !== true) {
        json(response, sinkBody.status, sinkBody.body)
        return
      }
      // 导出只消费 v7：`document()` 就是唯一出口，不再经 v6 只读投影。
      // bind 保住方法里的 `this`（工作台实现依赖 `this.#store`）。
      const service = host.ctx.structAnalysis
      const exportService =
        service === undefined ? undefined : { document: service.document.bind(service) }
      const result = await s2kExportRequest({
        payload,
        ...(exportService === undefined ? {} : { service: exportService }),
        locked: documentSession.locked,
      })
      const frame = await exportFrameWithSink(result, sinkBody.sink)
      json(response, frame.status, frame.body)
      return
    }

    // ── 批量新建构件（自动成面一次提交）────────────────────────────
    //
    //   POST /api/struct/members/batch-create
    //   { members:[{kind, joints, sectionId, surface?, name?}, …], historyLabel? }
    //
    // 一次请求 = 一条命令 = 一步撤销：由 `membersBatchCreateRequest` 全量校验后
    // 在 `store.addMembersV8` 一次写入。自动成面客户端不再逐条 POST 单条 create
    // —— 那会 N 次文档校验、N 次几何重建；批量后只重建一次。
    if (url.pathname === '/api/struct/members/batch-create') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法批量新建构件。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: `${url.pathname} 只接受 POST。`, field: 'method' },
        })
        return
      }
      if (respondModelLocked(response, documentSession, '批量新建构件', 409)) return
      if (respondSolveInProgress(response, '批量新建构件')) return
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const previous = readWorkbenchDocument(host.ctx)
      const result = membersBatchCreateRequest(host.ctx.structAnalysis, payload)
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      json(response, result.ok ? 200 : 400, result)
      return
    }

    // ── 批量指定（「指定」页，P7.3.2）──────────────────────────────
    //
    //   POST /api/struct/members/batch-update
    //   { ids:[1,2], member:{sectionId:3} } | { updates:[{id, member}, …] }
    //
    // 一次确认 = **一条命令 = 一步撤销**：N 条 updateMember 包在
    // `store.transaction` 里；字段校验与单条 update 同一套（parseMemberUpdate），
    // 任一构件失败整批拒绝、零写入。`updates` 形态用于"每根构件的补丁不同"
    // （局部轴 β + 局部偏心要按各自局部系换算成全局偏移）。
    //
    // 与其它编辑端点同一约定：锁定 409、求解中拒绝、成功后压一步撤销。
    if (url.pathname === '/api/struct/members/batch-update') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法批量指定属性。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: `${url.pathname} 只接受 POST。`, field: 'method' },
        })
        return
      }
      if (respondModelLocked(response, documentSession, '批量指定', 409)) return
      const service = host.ctx.structAnalysis
      if (respondSolveInProgress(response, '批量指定')) return
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const previous = readWorkbenchDocument(host.ctx)
      const result =
        isRecord(payload) && Array.isArray(payload['updates'])
          ? membersBatchPatchRequest(service, payload)
          : membersBatchUpdateRequest(service, payload)
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      json(response, result.ok ? 200 : 400, result)
      return
    }

    // ── 批量删除构件（P358）──────────────────────────────────────
    //
    //   POST /api/struct/members/batch-remove   { ids:[1,2], cascade?:true }
    //
    // 一次请求 = 一条事务 = 一步撤销：N 条 removeMember 包在
    // `store.transaction` 里，任一失败**整批回滚**（不会出现"删了前几根"）。
    // 客户端据此只发一个请求 —— 也就只触发一次 `document-changed` /
    // 一次 `/api/state` 重建（逐根 POST 会让 1000 根构件重建 1000 次）。
    //
    // 校验与单条删除同一套（`membersBatchRemoveRequest`）：锁定 409、
    // 求解中拒绝、成功后才压撤销点；内容级失败 400 + issues。
    if (url.pathname === '/api/struct/members/batch-remove') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法批量删除构件。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: `${url.pathname} 只接受 POST。`, field: 'method' },
        })
        return
      }
      if (respondModelLocked(response, documentSession, '批量删除', 409)) return
      if (respondSolveInProgress(response, '批量删除')) return
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const previous = readWorkbenchDocument(host.ctx)
      const result = membersBatchRemoveRequest(host.ctx.structAnalysis, payload)
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      json(response, result.ok ? 200 : 400, result)
      return
    }

    // ── 反转构件节点顺序（面局部轴 / 框架与索连接方向）────────────────
    //
    //   POST /api/struct/members/reverse   { ids:[1,2] }
    //
    // 一条请求 = 一条命令 = 一步撤销：由 `membersReverseRequest` 一次校验后
    // 在 `store.updateMembersV8` 里整体替换。面反转角点绕序，框架 / 索交换
    // i ↔ j；框架的端部释放 / 偏心 / 塑性铰随端交换，变截面桩号反序。
    // 任一 id 非法或构件是 link / solid → 整批拒绝、零写入、不占撤销步。
    if (url.pathname === '/api/struct/members/reverse') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法反转构件节点顺序。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: `${url.pathname} 只接受 POST。`, field: 'method' },
        })
        return
      }
      if (respondModelLocked(response, documentSession, '反转节点顺序', 409)) return
      if (respondSolveInProgress(response, '反转节点顺序')) return
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const previous = readWorkbenchDocument(host.ctx)
      const result = membersReverseRequest(host.ctx.structAnalysis, payload)
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      json(response, result.ok ? 200 : 400, result)
      return
    }

    // ── 3D 点画：构件 / 孤立结点 / 支座 / Link 的编辑端点 ───────────
    //
    //   POST /api/struct/members     { action:'create'|'update'|'remove'|'translate', member?, id?, ids?, delta? }
    //   POST /api/struct/rigid-links { action:'create'|'update'|'remove', rigidLink?, id?, patch? }
    //
    // v7 硬切：旧的 /nodes、/restraints、/links 已删除——建点走 /joints，
    // 连接（Link）走 members（kind:'link' + joints）；支座是结点属性
    // （`joints[].support`，ADR-0057），走 PATCH /api/struct/joints/:id。
    //
    // 全部走工作台 `edit()`（可撤销、发 `struct/document-changed`、与求解互斥）；
    // 校验与端点复用写在 `src/struct-edit.ts`（纯函数，可直接测）。HTTP 层只做
    // 请求体解析与状态码映射：200 成功、400 `{ ok:false, issues }`；支座端点
    // 的内容级拒绝（局部轴坏形状 / 非单位 / 左手等）用 **422**——请求语法没错，
    // 只是内容不可处理，脚本与日志据此区分两类失败。
    //
    // **编辑不自动重算**：求解仍由用户显式触发（见 ADR-0017 §一）。视口通过
    // 重新读 `/api/state` 更新几何，不在这里 cast 一份旧结果。
    //
    // 在 `edit()` 之前留一份文档快照，供 Ctrl+Z（`/api/struct/undo`）撤销：
    // 工作台服务面没有暴露命令栈的 undo()，边界见 `src/struct-undo.ts`。
    if (
      url.pathname === '/api/struct/members' ||
      url.pathname === '/api/struct/links' ||
      url.pathname === '/api/struct/rigid-links'
    ) {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法编辑模型。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: `${url.pathname} 只接受 POST。`, field: 'method' },
        })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      // 服务端锁兜底：即使客户端漏了守卫，也不能在锁定态写文档。
      //
      // P7.5 的几何移动按「参数合法、只是会话不可写」的约定返回 **422**
      // （与 groups / dxf-apply 一致）；原有 create/update/remove 保持 409
      // （P89 契约，p104 验收钉住）。同一个路由因此要先解析 action 再判锁。
      const action = isRecord(payload) ? payload['action'] : undefined
      const geometryMove =
        url.pathname === '/api/struct/members' && action === 'translate'
      if (respondModelLocked(response, documentSession, '编辑模型', geometryMove ? 422 : 409)) {
        return
      }
      const service = host.ctx.structAnalysis
      if (respondSolveInProgress(response, '编辑模型')) return
      const previous = readWorkbenchDocument(host.ctx)
      // v7：`members` 的 create 由 `createMember` 统一分派两条几何来源
      // （`joints` 按身份引用；`points / corners / vertices` 由服务端建点后
      // 写 joint 引用）；其它 action 仍是成员编辑端点。连接（Link）是 `members[].kind:'link'`，但创建 / 改刚度带
      // 2 个 joint id 与刚度，仍走专用 `linksRequest`（只收 v7 请求体）。
      const result =
        url.pathname === '/api/struct/members'
          ? action === 'create'
            ? createMember(service, payload, { allowCoordinates: true })
            : membersRequest(service, payload)
          : url.pathname === '/api/struct/links'
            ? linksRequest(service, payload)
            : rigidLinksRequest(service, payload)
      // 只有真的写入成功才压撤销点：失败时文档没变，压了会让 Ctrl+Z "撤掉空气"。
      // 记账规则（标签、批量合并、上限）统一在 `src/struct-history.ts`。
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      const failureStatus = result.ok
        ? 200
        : 'status' in result && result.status !== undefined
          ? result.status
          : 400
      json(response, failureStatus, result)
      return
    }

    // ── 批量指定节点属性（一条命令 = 一步撤销）────────────────────────
    //
    //   POST /api/struct/joints/batch-update
    //   { updates:[{id, patch}, …] }   patch 字段同 PATCH joints/:id
    //
    // 与 `members/batch-update` 同一套约定：一次请求 = 一条命令 = 一步撤销；
    // 全部补丁先校验，再在一次 `store.transaction` 里写入，任一失败零写入。
    // 必须放在动态 `/api/struct/joints/:id` 路由之前，否则 "batch-update"
    // 会被当成节点 id（沿用 joints 的锁定态 422 约定）。
    if (url.pathname === '/api/struct/joints/batch-update') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法批量指定节点属性。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: `${url.pathname} 只接受 POST。`,
            field: 'method',
          },
        })
        return
      }
      if (respondModelLocked(response, documentSession, '批量指定节点属性', 422)) return
      if (respondSolveInProgress(response, '批量指定节点属性')) return
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const previous = readWorkbenchDocument(host.ctx)
      const result = jointsBatchPatchRequest(host.ctx.structAnalysis, payload)
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      const status = result.ok
        ? 200
        : 'status' in result && result.status !== undefined
          ? result.status
          : 400
      json(response, status, result)
      return
    }

    // ── 批量删除节点（一条命令 = 一步撤销）────────────────────────────
    //
    //   POST /api/struct/joints/batch-remove   { ids:[1,2], cascade?:false }
    //
    // 与 `members/batch-remove` 同一套约定：一次请求 = 一条命令 = 一步撤销；
    // 批量原语在写入前整批校验（缺 id / 构件引用 / cascade:false 的引用），
    // 任一失败零写入——不会出现"删了前几个"。
    //
    // 缺省 `cascade` = **自动修正引用**（本次行为变更）：节点荷载 / 强制位移行、
    // 编组节点成员、刚性连接、时程荷载行随节点删除一起清掉，响应里的 `cascaded`
    // 列出顺带删了什么；构件端点 / 内部连接点仍拒绝（构件不能没有结点）。
    // `cascade:false` 保留旧的"列出引用并拒绝"，供确认对话框先给清单。
    if (url.pathname === '/api/struct/joints/batch-remove') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法批量删除结点。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: `${url.pathname} 只接受 POST。`,
            field: 'method',
          },
        })
        return
      }
      // 锁定态 422：与 joints 的其它写端点同一约定（请求语法 / 内容都合理，
      // 只是当前会话不可写）。
      if (respondModelLocked(response, documentSession, '批量删除节点', 422)) return
      if (respondSolveInProgress(response, '批量删除节点')) return
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const previous = readWorkbenchDocument(host.ctx)
      const result = jointsBatchRemoveRequest(host.ctx.structAnalysis, payload)
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      const status = result.ok
        ? 200
        : 'status' in result && result.status !== undefined
          ? result.status
          : 400
      json(response, status, result)
      return
    }

    // ── joints（v7 编辑路径，Phase 7）────────────────────────────────
    //
    //   GET    /api/struct/joints                → 结点清单（坐标 + 引用数）
    //   POST   /api/struct/joints                { coords:[[x,y,z]...], snap?:false }
    //   POST   /api/struct/joints/join           { target, source }
    //   POST   /api/struct/joints/:id/split
    //   PATCH  /api/struct/joints/:id            { name?, coords?, csys?, support? }（null = 清除）
    //   DELETE /api/struct/joints/:id            （缺省自动修正非构件引用；构件引用 → 409）
    //   POST   /api/struct/joints/batch-remove   { ids:[1,2], cascade?:false }（见上）
    //
    // 与构件端点同一套约定：写操作走工作台 `edit()`（可撤销 / 发 document-changed /
    // 与求解互斥），成功后 `recordEditRequest` 压一步撤销；锁定态 422（与几何移动
    // / groups 一致）。端点内部直接操作 store 的 v7 文档，不做整份 v6→v7 换算。
    {
      const jointIdMatch = /^\/api\/struct\/joints\/([^/]+)(\/split)?$/.exec(url.pathname)
      const isJointsRoute =
        url.pathname === '/api/struct/joints' ||
        url.pathname === '/api/struct/joints/join' ||
        jointIdMatch !== null
      if (isJointsRoute) {
        if (!capabilities.structAnalysis) {
          json(response, 503, {
            error: {
              code: 'capability-missing',
              message:
                `当前配置（${profileId}）没有装配结构工作台` +
                '（bio-plugin-struct-workbench），无法编辑结点。',
              field: 'document',
            },
          })
          return
        }
        const method = request.method ?? 'GET'
        const readOnly = method === 'GET' && url.pathname === '/api/struct/joints'
        if (!readOnly && method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') {
          json(response, 405, {
            error: {
              code: 'method-not-allowed',
              message: `${url.pathname} 不接受 ${method}；可用 GET / POST / PATCH / DELETE。`,
              field: 'method',
            },
          })
          return
        }
        if (!readOnly && respondModelLocked(response, documentSession, '编辑模型', 422)) return
        if (!readOnly && respondSolveInProgress(response, '编辑模型')) return
        let payload: unknown = {}
        if (method === 'POST' || method === 'PATCH') {
          const body = await readBody(request)
          try {
            payload = body ? JSON.parse(body) : {}
          } catch {
            json(response, 400, {
              error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
            })
            return
          }
        }
        const service = host.ctx.structAnalysis
        // 撤销点要记**操作前**的文档：必须在端点写入之前读，否则 Ctrl+Z 会"恢复成编辑后的状态"。
        const previousBeforeEdit = readOnly ? undefined : readWorkbenchDocument(host.ctx)
        let jointResult:
          | ReturnType<typeof jointsListRequest>
          | ReturnType<typeof jointsCreateRequest>
          | ReturnType<typeof jointsJoinRequest>
          | ReturnType<typeof jointPatchRequest>
          | ReturnType<typeof jointRemoveRequest>
          | ReturnType<typeof jointSplitRequest>
          | { readonly ok: false; readonly issues: readonly { readonly code: string; readonly message: string; readonly field: string; readonly severity: 'error' | 'warning' }[] }
        if (readOnly) {
          jointResult = jointsListRequest(service)
        } else if (url.pathname === '/api/struct/joints') {
          jointResult = jointsCreateRequest(service, payload)
        } else if (url.pathname === '/api/struct/joints/join') {
          if (method !== 'POST') {
            json(response, 405, {
              error: { code: 'method-not-allowed', message: '/api/struct/joints/join 只接受 POST。', field: 'method' },
            })
            return
          }
          jointResult = jointsJoinRequest(service, payload)
        } else if (jointIdMatch !== null) {
          const id = Number(jointIdMatch[1])
          if (!Number.isInteger(id) || id <= 0) {
            json(response, 400, {
              ok: false,
              issues: [
                {
                  code: 'joint-id-invalid',
                  message: `路径里的结点 id ${JSON.stringify(jointIdMatch[1])} 不是正整数。`,
                  field: 'id',
                  severity: 'error',
                },
              ],
            })
            return
          }
          if (jointIdMatch[2] === '/split') {
            if (method !== 'POST') {
              json(response, 405, {
                error: {
                  code: 'method-not-allowed',
                  message: `/api/struct/joints/${String(id)}/split 只接受 POST。`,
                  field: 'method',
                },
              })
              return
            }
            jointResult = jointSplitRequest(service, id)
          } else if (method === 'PATCH') {
            jointResult = jointPatchRequest(service, id, payload)
          } else if (method === 'DELETE') {
            jointResult = jointRemoveRequest(service, id)
          } else {
            json(response, 405, {
              error: {
                code: 'method-not-allowed',
                message: `/api/struct/joints/:id 只接受 PATCH / DELETE（拆分裂点用 POST …/split）。`,
                field: 'method',
              },
            })
            return
          }
        } else {
          json(response, 405, {
            error: { code: 'method-not-allowed', message: `${url.pathname} 的请求方法不受支持。`, field: 'method' },
          })
          return
        }
        if (!readOnly) {
          recordEditRequest(documentSession, url.pathname, payload, previousBeforeEdit, jointResult.ok)
        }
        const status = jointResult.ok
          ? 200
          : 'status' in jointResult && jointResult.status !== undefined
            ? jointResult.status
            : 400
        json(response, status, jointResult)
        return
      }
    }

    // ── 参照（DXF / DWG 只读显示层，workspace 作用域）────────────────
    //
    //   GET    /api/struct/references?workspace=…          列出参照（含缺失状态）
    //   POST   /api/struct/references/scan                  扫描预览（{source}，不持久化）
    //   POST   /api/struct/references/import?workspace=…   导入 { source, mode, options? }
    //   GET    /api/struct/references/geometry?workspace=… 每个参照的按图层线段 + 文字
    //   PATCH  /api/struct/references/:id?workspace=…      改显隐 / 名称 / 颜色 / 图层 / 变换
    //   POST   /api/struct/references/:id/reload?workspace=… 重新读取 / 解析文件
    //   DELETE /api/struct/references/:id?workspace=…      删除（绑定模式一并删副本）
    //
    // 参照清单在**项目目录**的 `references.json` sidecar（磁盘项目）或进程内
    // 会话（内存工作台）；**不写 `project.json`、不进结构文档 / 派生 / 求解**。
    // 判定与持久化在 `src/struct-reference-store.ts`（可直接单测）；这里只做
    // HTTP 帧：方法检查、读 JSON、把当前 workspace 访问面与文件能力传进去。
    if (
      url.pathname === REFERENCES_ENDPOINT ||
      url.pathname === REFERENCES_GEOMETRY_ENDPOINT ||
      url.pathname === REFERENCES_IMPORT_ENDPOINT ||
      url.pathname.startsWith(`${REFERENCES_ENDPOINT}/`)
    ) {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          ok: false,
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法管理结构参照。',
            field: 'document',
          },
        })
        return
      }
      const referenceContext = {
        access: workspaceProjects,
        capabilities: fileIoCapabilities,
        session: referenceSession,
      }
      const workspace = url.searchParams.get('workspace') ?? ''
      const methodNotAllowed = (message: string): void => {
        json(response, 405, {
          ok: false,
          error: { code: 'method-not-allowed', message, field: 'method' },
        })
      }
      if (url.pathname === REFERENCES_ENDPOINT) {
        if (request.method !== 'GET') {
          methodNotAllowed('/api/struct/references 只接受 GET（导入用 /api/struct/references/import）。')
          return
        }
        const result = await referenceListRequest(referenceContext, { workspace })
        json(response, result.status, result.body)
        return
      }
      if (url.pathname === REFERENCES_GEOMETRY_ENDPOINT) {
        if (request.method !== 'GET') {
          methodNotAllowed('/api/struct/references/geometry 只接受 GET。')
          return
        }
        const result = await referenceGeometryRequest(referenceContext, { workspace })
        json(response, result.status, result.body)
        return
      }
      if (url.pathname === REFERENCES_IMPORT_ENDPOINT) {
        if (request.method !== 'POST') {
          methodNotAllowed('/api/struct/references/import 只接受 POST（body 是 { source, mode, options? } JSON）。')
          return
        }
        const bodyRead = await readFileIoJsonBody(
          request,
          base64JsonBodyLimit(MAX_REFERENCE_BYTES),
        )
        if (!bodyRead.ok) {
          json(response, bodyRead.status, bodyRead.body)
          return
        }
        let payload: unknown
        try {
          payload = bodyRead.text.trim() === '' ? {} : JSON.parse(bodyRead.text)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'invalid-json',
              message: '请求体不是合法 JSON；需要 { source: FileSource, mode, options? }。',
              field: 'body',
            },
          })
          return
        }
        const result = await referenceImportRequest(referenceContext, { workspace, payload })
        json(response, result.status, result.body)
        return
      }
      if (url.pathname === REFERENCES_SCAN_ENDPOINT) {
        if (request.method !== 'POST') {
          methodNotAllowed('/api/struct/references/scan 只接受 POST（body 是 { source } JSON）。')
          return
        }
        const bodyRead = await readFileIoJsonBody(
          request,
          base64JsonBodyLimit(MAX_REFERENCE_BYTES),
        )
        if (!bodyRead.ok) {
          json(response, bodyRead.status, bodyRead.body)
          return
        }
        let payload: unknown
        try {
          payload = bodyRead.text.trim() === '' ? {} : JSON.parse(bodyRead.text)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'invalid-json',
              message: '请求体不是合法 JSON；需要 { source: FileSource }。',
              field: 'body',
            },
          })
          return
        }
        const result = await referenceScanRequest(referenceContext, { payload })
        json(response, result.status, result.body)
        return
      }
      const rawTail = url.pathname.slice(REFERENCES_ENDPOINT.length + 1)
      const tailSegments = rawTail.split('/')
      if (
        tailSegments.length === 0 ||
        tailSegments.length > 2 ||
        (tailSegments.length === 2 && tailSegments[1] !== 'reload')
      ) {
        json(response, 404, {
          ok: false,
          error: {
            code: 'reference-not-found',
            message: `未知的参照端点：${url.pathname}。`,
            field: 'id',
          },
        })
        return
      }
      let id: string
      try {
        id = decodeURIComponent(tailSegments[0] ?? '')
      } catch {
        json(response, 400, {
          ok: false,
          error: { code: 'reference-id-invalid', message: '参照 id 不是合法的 URL 编码。', field: 'id' },
        })
        return
      }
      if (id === '') {
        json(response, 404, {
          ok: false,
          error: {
            code: 'reference-not-found',
            message: `未知的参照端点：${url.pathname}。`,
            field: 'id',
          },
        })
        return
      }
      if (tailSegments.length === 2) {
        if (request.method !== 'POST') {
          methodNotAllowed(`/api/struct/references/${id}/reload 只接受 POST。`)
          return
        }
        const result = await referenceReloadRequest(referenceContext, { workspace, id })
        json(response, result.status, result.body)
        return
      }
      if (request.method === 'DELETE') {
        const result = await referenceDeleteRequest(referenceContext, { workspace, id })
        json(response, result.status, result.body)
        return
      }
      if (request.method === 'PATCH') {
        let text: string
        try {
          text = await readBody(request)
        } catch (error) {
          if (error instanceof RequestBodyTooLargeError) {
            json(response, 413, {
              ok: false,
              error: { code: error.code, message: error.message, field: 'body' },
            })
            return
          }
          throw error
        }
        let payload: unknown
        try {
          payload = text.trim() === '' ? {} : JSON.parse(text)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'invalid-json',
              message: '请求体不是合法 JSON；需要 { visible?, name?, color?, layers?, unitScale?, origin?, rotation? }。',
              field: 'body',
            },
          })
          return
        }
        const result = await referenceUpdateRequest(referenceContext, {
          workspace,
          id,
          patch: payload,
        })
        json(response, result.status, result.body)
        return
      }
      methodNotAllowed(`/api/struct/references/${id} 只接受 PATCH / DELETE。`)
      return
    }

    // ── 轴线导入（DXF / DWG 原始字节，ADR-0070 之后的用户需求）────────
    //
    //   POST /api/struct/axes/import/scan?name=x.dxf   解析 + 按图层/类型统计
    //   POST /api/struct/axes/import?name=x.dxf        过滤 + 一次批量写轴线
    //
    // struct 配置 **不装** bio-plugin-cad，`/api/draft/*` 在这里 503，
    // 所以这两条路由直接调 `@building-in-one/bio-draft` 的后端解析器（wasm /
    // DXF，原生 sidecar / DWG）。文件用**原始字节**上传（body），文件名放
    // query；导入选项是 JSON，放请求头 `x-struct-axes-import-options` 或
    // query `options`（请求头优先）。这样不需要 multipart 解析依赖。
    //
    // 判定与响应体在 `src/struct-axes-import.ts`（纯函数，可直接测）；这里
    // 只做 HTTP 帧：读字节、选选项、模型锁 / 求解互斥、撤销点记账。解析器
    // 缺失 → 503 `import-parser-unavailable` + 构建 / 配置步骤；解析失败
    // → 400 `import-parse-failed` + 解析器原文；文件/图元超限 → 400。
    if (
      url.pathname === AXES_IMPORT_SCAN_ENDPOINT ||
      url.pathname === AXES_IMPORT_ENDPOINT
    ) {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: `${url.pathname} 只接受 POST（body 是图纸原始字节）。`,
            field: 'method',
          },
        })
        return
      }
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法导入轴线。',
            field: 'document',
          },
        })
        return
      }
      // 两种载荷形态：
      //  - 旧：body = 图纸原始字节，文件名在 `?name=`（保持不变）；
      //  - 新（M0）：`content-type: application/json` + `{ source: FileSource, options? }`，
      //    路径来源在同一处经 `readFileSource` 校验（不允许端点各写一套）。
      const jsonBody = String(request.headers['content-type'] ?? '')
        .toLowerCase()
        .includes('application/json')
      let name = url.searchParams.get('name') ?? ''
      let bytes: Uint8Array
      let options: unknown = undefined
      if (jsonBody) {
        const bodyRead = await readFileIoJsonBody(
          request,
          base64JsonBodyLimit(MAX_AXES_IMPORT_BYTES),
        )
        if (!bodyRead.ok) {
          json(response, bodyRead.status, bodyRead.body)
          return
        }
        let payload: unknown
        try {
          payload = bodyRead.text.trim() === '' ? {} : JSON.parse(bodyRead.text)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'invalid-json',
              message: '请求体不是合法 JSON；需要 { source: FileSource, options? }。',
              field: 'body',
            },
          })
          return
        }
        if (!isRecord(payload)) {
          json(response, 400, {
            ok: false,
            error: {
              code: 'invalid-body',
              message: '请求体必须是 JSON 对象：{ source: FileSource, options? }。',
              field: 'body',
            },
          })
          return
        }
        const resolved = await resolveFileSourceRequest(payload, {
          capabilities: fileIoCapabilities,
          maxBytes: MAX_AXES_IMPORT_BYTES,
        })
        if (resolved.ok !== true) {
          const frame = fileSourceFailure(resolved.error)
          json(response, frame.status, frame.body)
          return
        }
        bytes = resolved.bytes
        name = resolved.name
        // 选项随 source 一起放在 JSON 体里；旧的请求头 / query 形态仍可用。
        if (payload['options'] !== undefined) options = payload['options']
      } else {
        // 先按 Content-Length 挡掉明显超限的请求体：不为一个 200MB+ 的上传
        // 先读进内存再拒绝。
        const declaredLength = Number(request.headers['content-length'] ?? 0)
        if (Number.isFinite(declaredLength) && declaredLength > MAX_AXES_IMPORT_BYTES) {
          json(response, 400, {
            error: {
              code: 'import-file-too-large',
              message:
                `上传文件 ${(declaredLength / 1024 / 1024).toFixed(1)} MB，超过上限 ` +
                `${MAX_AXES_IMPORT_BYTES / 1024 / 1024} MB。请拆分图纸或先清理无关图元。`,
              field: 'file',
            },
          })
          return
        }
        try {
          bytes = await readBodyBytes(request, MAX_AXES_IMPORT_BYTES)
        } catch (error) {
          // `readBodyBytes` 的超限错误是全局 413 约定；本端点契约是 400
          // （与 dxf-import 的 413 不同：这里是原始字节，不是 base64 包装）。
          if (error instanceof RequestBodyTooLargeError) {
            json(response, 400, {
              error: {
                code: 'import-file-too-large',
                message: error.message,
                field: 'file',
              },
            })
            return
          }
          throw error
        }
      }

      if (url.pathname === AXES_IMPORT_SCAN_ENDPOINT) {
        const scan = await axesImportScanRequest({ name, bytes })
        json(response, scan.status, scan.body)
        return
      }

      // 导入选项（旧形态）：请求头优先，其次 query `options`（都只能是 JSON 字符串）。
      const headerOptions = request.headers[AXES_IMPORT_OPTIONS_HEADER]
      const queryOptions = url.searchParams.get('options')
      const rawOptions =
        typeof headerOptions === 'string'
          ? headerOptions
          : queryOptions === null
            ? undefined
            : queryOptions
      if (options === undefined && typeof rawOptions === 'string' && rawOptions.trim() !== '') {
        try {
          options = JSON.parse(rawOptions)
        } catch {
          json(response, 400, {
            ok: false,
            error: {
              code: 'import-options-invalid',
              message:
                '导入选项不是合法 JSON：请放在请求头 ' +
                `\`${AXES_IMPORT_OPTIONS_HEADER}\` 或 query \`options\` 里。`,
              field: 'options',
            },
          })
          return
        }
      }
      if (respondModelLocked(response, documentSession, '导入轴线', 409)) return
      if (respondSolveInProgress(response, '导入轴线')) return
      const service = host.ctx.structAnalysis
      // 撤销点用**写入前一刻**的文档快照：解析是 await，提前读会与并发编辑
      // 不一致。`onWillWrite` 由导入函数在真正写之前同步调用。
      let previous: ProjectDocumentV8 | undefined
      const imported = await axesImportApplyRequest({
        service,
        name,
        bytes,
        ...(options === undefined ? {} : { options }),
        onWillWrite: (document) => {
          previous = document
        },
      })
      if (imported.body.ok) {
        recordEditRequest(
          documentSession,
          AXES_IMPORT_ENDPOINT,
          { name, historyLabel: `导入轴网（${name}）` },
          previous,
          true,
        )
      }
      json(response, imported.status, imported.body)
      return
    }

    // ── 一等轴线对象（ADR-0070 M1）──────────────────────────────────
    //
    //   GET    /api/struct/axes        → { ok:true, axes, nextAxisId, issues }
    //   POST   /api/struct/axes        { axes:[{ name?, curve, visible? }, …] } 批量追加
    //   PATCH  /api/struct/axes        { updates:[{ id, patch:{…} }, …] }       批量修改
    //   DELETE /api/struct/axes        { ids:[1, 2, …] }                        批量删除
    //   PATCH  /api/struct/axes/:id    { name?, curve?, visible? }               改一条
    //   DELETE /api/struct/axes/:id                                              删一条
    //
    // 与构件 / 结点端点同一套约定：写操作走工作台 `edit()`（可撤销 / 发
    // `struct/document-changed` / 与求解互斥），锁定态 409，求解中拒绝，
    // 成功后 `recordEditRequest` 压一步撤销；判定与响应体在
    // `src/struct-axes-api.ts`（纯函数，可直接测）。批量追加 / 修改 / 删除都在
    // store 事务里合成**一条**撤销步；单条 PATCH / DELETE 各一条。内容级失败
    // 用 422 + 稳定码（`axis-curve-invalid` / `axis-id-mismatch` /
    // `axis-patch-empty` …），批量端点全有或全无。
    {
      const axisIdMatch = /^\/api\/struct\/axes(?:\/([^/]+))?$/.exec(url.pathname)
      if (axisIdMatch !== null) {
        if (!capabilities.structAnalysis) {
          json(response, 503, {
            error: {
              code: 'capability-missing',
              message:
                `当前配置（${profileId}）没有装配结构工作台` +
                '（bio-plugin-struct-workbench），无法读写轴线。',
              field: 'document',
            },
          })
          return
        }
        const method = request.method ?? 'GET'
        const collection = axisIdMatch[1] === undefined
        const readOnly = method === 'GET' && collection
        if (!readOnly && method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') {
          json(response, 405, {
            error: {
              code: 'method-not-allowed',
              message: `${url.pathname} 不接受 ${method}；可用 GET / POST / PATCH / DELETE。`,
              field: 'method',
            },
          })
          return
        }
        if (!collection && method === 'POST') {
          json(response, 405, {
            error: {
              code: 'method-not-allowed',
              message: '/api/struct/axes/:id 只接受 PATCH / DELETE（批量追加用 POST /api/struct/axes）。',
              field: 'method',
            },
          })
          return
        }
        if (!collection && method === 'GET') {
          json(response, 405, {
            error: {
              code: 'method-not-allowed',
              message: '/api/struct/axes/:id 只接受 PATCH / DELETE（清单用 GET /api/struct/axes）。',
              field: 'method',
            },
          })
          return
        }
        if (!readOnly && respondModelLocked(response, documentSession, '编辑轴线', 409)) return
        if (!readOnly && respondSolveInProgress(response, '编辑轴线')) return
        let payload: unknown = {}
        // 集合级 DELETE 也带 body（`{ids:[…]}`）；单条 DELETE 没有 body。
        if (method === 'POST' || method === 'PATCH' || (collection && method === 'DELETE')) {
          const body = await readBody(request)
          try {
            payload = body ? JSON.parse(body) : {}
          } catch {
            json(response, 400, {
              error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
            })
            return
          }
        }
        const service = host.ctx.structAnalysis
        // 撤销点要记**操作前**的文档：必须在端点写入之前读。
        const previous = readOnly ? undefined : readWorkbenchDocument(host.ctx)
        const axisResult = readOnly
          ? axesListRequest(service)
          : collection
            ? method === 'POST'
              ? axesAppendRequest(service, payload)
              : method === 'PATCH'
                ? axesBatchUpdateRequest(service, payload)
                : axesBatchRemoveRequest(service, payload)
            : (() => {
                const rawId = axisIdMatch[1] ?? ''
                const id = Number(rawId)
                if (!Number.isInteger(id) || id <= 0) {
                  return {
                    ok: false as const,
                    issues: [
                      {
                        code: 'axis-id-invalid',
                        message: `路径里的轴线 id ${JSON.stringify(rawId)} 不是正整数。`,
                        field: 'id',
                        severity: 'error' as const,
                      },
                    ],
                  }
                }
                return method === 'PATCH'
                  ? axesUpdateRequest(service, id, payload)
                  : axesRemoveRequest(service, id)
              })()
        if (!readOnly) {
          recordEditRequest(documentSession, url.pathname, payload, previous, axisResult.ok)
        }
        const status = axisResult.ok
          ? 200
          : 'status' in axisResult && axisResult.status !== undefined
            ? axisResult.status
            : 400
        json(response, status, axisResult)
        return
      }
    }

    // ── 三维变换（P7.9，设计文档 §4.2）──────────────────────────────
    //
    //   POST /api/struct/transform
    //   { kind:'translate'|'rotate', targets:{memberIds?|linkIds?|points?|all?},
    //     mode?:'auto'|'linked'|'detach', delta?, pivot?, axis?, angle?, dryRun? }
    //
    // 与其他编辑端点走同一条路径：`edit()`（可撤销 / 发
    // `struct/document-changed` / 与求解互斥）+ 成功后 `recordEditRequest` 压一步
    // 撤销。`dryRun: true` 只算影响预览（不写文档、不占撤销步、不发事件），
    // 供数值面板在用户改参数时刷新"移动 N 构件 / 拆开 M 节点 / 与 K 节点合并"。
    //
    // 锁定态 422（与 P7.5 几何移动、groups、dxf-apply 同约定）：请求语法与内容
    // 都合理，只是当前会话不可写。内容级失败（参数 / 目标不存在 / 变换后新出现
    // 文档 error）一律 400 + `{ ok:false, issues }`，消息原样来自 store。
    // ── 复制 / 阵列 / 镜像复制（P7.10 / P7.11，设计文档 §10/§12、ADR-0048/0050）──
    //
    //   POST /api/struct/clone        { targets:{memberIds?|linkIds?}, transform?, options?, dryRun? }
    //   POST /api/struct/array        { memberIds, kind:'linear'|'circular', …, options?, dryRun? }
    //   POST /api/struct/mirror-copy  { targets, plane:{point,normal}, options?, dryRun? }
    //
    // 与 transform 同一套约定：`edit()` 写入（可撤销 / 发 document-changed /
    // 与求解互斥），成功后 `recordEditRequest` 压一步撤销；`dryRun: true` 只算
    // 影响预览（不写文档、不占撤销步、不发事件），锁定 / 求解期间也允许。
    // 真正写入的锁定态返回 **422**（请求本身合理，只是会话不可写）；内容级失败
    // （未知 id / 数量超限 / 参数非法 / 新引入文档 error / 实体内镜像）返回 400 + issues。
    // 镜像**只是复制方式**：原件不动，手性处理只作用于副本。
    if (
      url.pathname === '/api/struct/clone' ||
      url.pathname === '/api/struct/array' ||
      url.pathname === '/api/struct/mirror-copy'
    ) {
      const endpoint = url.pathname
      const actionName =
        endpoint === '/api/struct/clone'
          ? '复制'
          : endpoint === '/api/struct/array'
            ? '阵列'
            : '镜像复制'
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              `（bio-plugin-struct-workbench），无法${actionName}模型。`,
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: `${endpoint} 只接受 POST。`, field: 'method' },
        })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const dryRun = isRecord(payload) && payload['dryRun'] === true
      if (!dryRun) {
        if (respondModelLocked(response, documentSession, `${actionName}模型`, 422)) return
        if (respondSolveInProgress(response, `${actionName}模型`)) return
      }
      const service = host.ctx.structAnalysis
      const previous = readWorkbenchDocument(host.ctx)
      const result =
        endpoint === '/api/struct/clone'
          ? cloneRequest(service, payload)
          : endpoint === '/api/struct/array'
            ? arrayRequest(service, payload)
            : mirrorRequest(service, payload)
      // 预览不是编辑：不压撤销点（压了 Ctrl+Z 会"撤掉空气"）。
      if (!dryRun) {
        recordEditRequest(documentSession, endpoint, payload, previous, result.ok)
      }
      json(response, result.ok ? 200 : 400, result)
      return
    }

    if (url.pathname === '/api/struct/transform') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法变换模型。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: '/api/struct/transform 只接受 POST。', field: 'method' },
        })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      // `dryRun` 只算影响预览：**不写文档**，因此锁定 / 求解期间也允许（预览不是
      // 编辑）。真正写入仍受锁与求解互斥约束。
      const dryRun = isRecord(payload) && payload['dryRun'] === true
      if (!dryRun) {
        if (respondModelLocked(response, documentSession, '变换模型', 422)) return
        if (respondSolveInProgress(response, '变换模型')) return
      }
      const service = host.ctx.structAnalysis
      const previous = readWorkbenchDocument(host.ctx)
      const result = transformRequest(service, payload)
      // 预览不是编辑：不压撤销点（压了 Ctrl+Z 会"撤掉空气"）。
      if (!dryRun) {
        recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      }
      json(response, result.ok ? 200 : 400, result)
      return
    }

    // ── 通用编组（P7.1 / ADR-0035）─────────────────────────────────
    //
    //   POST /api/struct/groups { action:'create'|'update'|'remove'|'assign'|'unassign', … }
    //
    // 通用编组 = **用户显式定义的构件集合**（管理与选择、批量操作、后续分步施工
    // 按组激活）。成员关系只存在 `DocumentMember.groupIds`，组里没有 memberIds
    // 镜像（单一真相源）。与特化分组（membership: resolved，成员由 resolve()
    // 派生）是两套语义，本端点只操作 explicit 组。
    //
    // 与其它编辑端点同一条路径：`edit()`（可撤销 / 发 document-changed / 与
    // 求解互斥）+ 成功后 `recordEditRequest` 压一步撤销。**成功响应带整份文档**
    // （见 groupsRequest），客户端不必自己猜规范化后的成员关系。
    //
    // 锁定态返回 **422**（而不是其它编辑端点的 409）：请求语法与内容都合理，
    // 只是当前会话不可写；文案给出解锁路径，脚本据此区分"参数写坏"与"模型锁"。
    if (url.pathname === '/api/struct/groups') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法编辑编组。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: `${url.pathname} 只接受 POST。`, field: 'method' },
        })
        return
      }
      if (documentSession.locked) {
        json(response, 422, { error: groupLockedError() })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const service = host.ctx.structAnalysis
      if (respondSolveInProgress(response, '编辑编组')) return
      const previous = readWorkbenchDocument(host.ctx)
      const result = groupsRequest(service, payload)
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      json(response, result.ok ? 200 : 400, result)
      return
    }

    // ── 施工阶段（P7.2 / ADR-0024 / ADR-0036）─────────────────────
    //
    //   POST /api/struct/stages { action:'add'|'update'|'remove', caseName?, stageName?, stage? }
    //
    // 阶段是 `staged-construction` 工况的 `spec.stages`。此前只有工况对话框
    // 整条替换 spec 一条写入口；本端点只改阶段序列里的一个阶段，与编组端点
    // 同一粒度，AI 工具与（将来的）界面共用同一套校验 / 一步撤销。
    //
    // 校验在写入口前做**候选文档**检查（`newDocumentErrors`）：未知组、resolved
    // 组、空组、含连接 / 节点引用的组、构件不存在、跨阶段重复激活、阶段重名……
    // 全部由 `validateProjectDocument` 给出；拒绝时一个字节都不写。
    //
    // 锁定态 422（与 groups 端点同一约定）：请求本身合法，只是会话不可写。
    if (url.pathname === '/api/struct/stages') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法编辑施工阶段。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: `${url.pathname} 只接受 POST。`, field: 'method' },
        })
        return
      }
      if (documentSession.locked) {
        const lockedErr = host.ctx.structAnalysis.loadsApi?.stageLockedError() ?? {
          code: 'model-locked',
          message: '模型已锁定：解锁后才能编辑施工阶段。',
          field: 'stage',
        }
        json(response, 422, { error: lockedErr })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const service = host.ctx.structAnalysis
      if (respondSolveInProgress(response, '编辑施工阶段')) return
      const previous = readWorkbenchDocument(host.ctx)
      const result = service.loadsApi!.stageRequest(payload)
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      json(response, result.ok ? 200 : 400, result)
      return
    }

    // 轴网生成：**参数化生成 → 3D 点画**的第一个真实建模入口。
    //
    // 两个端点都只返回数据，不自动求解（与"编辑不自动重算"一致）：
    //  - preview-generate：只回统计与轴网坐标，不写任何状态；
    //  - generate：回 `{ document, report, analysisBlocked }`，由调用方决定
    //    什么时候把它交给工作台打开（演示里由桥接层 `generate()` 立即打开并
    //    刷新面板，见 public/struct-workbench-bridge.js）。
    //
    // 错误一律 400 + `{ error: { code, message, field } }`：message 原样使用
    // 生成器的中文可操作文本，不在 HTTP 层改写。
    if (
      (url.pathname === '/api/struct/preview-generate' || url.pathname === '/api/struct/generate') &&
      request.method === 'POST'
    ) {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法生成轴网。',
            field: 'options',
          },
        })
        return
      }
      const body = await readBody(request)
      let payload: GenerateRequestBody
      try {
        payload = body ? (JSON.parse(body) as GenerateRequestBody) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }

      // 预览是纯计算，不写文档；只有 generate 会产出要交给 open 的新文档，
      // 但生成后的 open 在求解期间同样会被拒绝——这里提前说清。
      if (url.pathname === '/api/struct/generate' && respondSolveInProgress(response, '生成模型')) {
        return
      }

      if (url.pathname === '/api/struct/preview-generate') {
        const attempt = previewGenerationRequest(payload)
        if (attempt.ok) json(response, 200, { preview: attempt.preview })
        else json(response, 400, { error: attempt.error })
        return
      }

      // `append` 缺省追加到**当前已打开文档**：只有 HTTP 层知道进程内工作台的
      // 状态，所以把读取方式注入纯函数，而不是让 src/generate-endpoint.ts 反向
      // 依赖服务面。
      const validationRegistries = validationRegistriesFromContext(host.ctx)
      const attempt = generateRequest(payload, {
        ...(validationRegistries === undefined ? {} : { registries: validationRegistries }),
        currentDocument: () => {
          try {
            // 生成器只消费 v7；`document()` 就是唯一出口。
            return host.ctx.structAnalysis.document()
          } catch {
            // 未打开文档：纯函数会把它翻成 missing-document 的可操作错误。
            return undefined
          }
        },
      })
      if (attempt.ok) {
        // 生成端点本身不写工作台状态；真正替换文档的是随后的 /api/struct/open。
        // 记下"这份文档是刚生成的"，open 才能把历史标签写成「轴网生成」。
        documentSession.noteGenerated(attempt.document)
        json(response, 200, {
          document: attempt.document,
          report: attempt.report,
          analysisBlocked: attempt.analysisBlocked,
        })
      } else {
        json(response, 400, { error: attempt.error })
      }
      return
    }

    // ── 按需计算一条荷载组合（查看内力 / 变形）────────────────────────
    //
    // 求解结果只含工况；组合在用户选中 / 查看时才合成。只计算请求的一条，
    // 不写回主结果、不落盘、不发事件——与 `recompute`（显式全量补算并落盘）
    // 是两条不同的语义。
    if (url.pathname === '/api/struct/combinations/result') {
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/struct/combinations/result 只接受 POST。',
            field: 'name',
          },
        })
        return
      }
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法按需计算荷载组合。',
            field: 'name',
          },
        })
        return
      }
      if (respondSolveInProgress(response, '按需计算荷载组合')) return
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body.trim() === '' ? {} : JSON.parse(body)
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      if (respondSolveInProgress(response, '按需计算荷载组合')) return
      const service = host.ctx.structAnalysis
      const result = combinationResultRequest(service, payload)
      json(response, result.status, result.body)
      return
    }

    // ── 自动组合生成 / 组合补算（B-10 / B-03） ─────────────────────
    //
    // `POST /api/struct/combinations/generate { generatorId, dryRun? }`
    //   dryRun=true 只预览（校验生成器/契约/重名，不写文档）；缺省 false 时
    //   通过 workbench 的一次可撤销编辑写入。生成器 id 未知返回 404 + 可用列表。
    // `POST /api/struct/combinations/recompute`
    //   用已有工况结果补算组合（不调用求解器）；成功且结果变化时按现有口径
    //   落盘，重启/重开后仍能恢复补算出的组合。
    if (
      url.pathname === '/api/struct/combinations/generators' ||
      url.pathname === '/api/struct/combinations/generate' ||
      url.pathname === '/api/struct/combinations/recompute'
    ) {
      const listing = url.pathname === '/api/struct/combinations/generators'
      if (request.method !== (listing ? 'GET' : 'POST')) {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: `${url.pathname} 只接受 ${listing ? 'GET' : 'POST'}。`,
            field: 'method',
          },
        })
        return
      }
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法生成、补算或列出组合生成器。',
            field: 'document',
          },
        })
        return
      }
      if (listing) {
        const result = combinationGeneratorsRequest(host.ctx.structAnalysis)
        json(response, result.status, result.body)
        return
      }
      const generating = url.pathname === '/api/struct/combinations/generate'
      // 生成组合是文档编辑（可撤销）：锁定态拒绝；补算组合只改结果缓存，
      // 不碰文档，因此锁定态也允许（与删除工况结果同一口径）。
      if (generating && respondModelLocked(response, documentSession, '生成荷载组合', 422)) {
        return
      }
      if (respondSolveInProgress(response, generating ? '生成荷载组合' : '补算荷载组合')) return
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body.trim() === '' ? {} : JSON.parse(body)
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      // 读完请求体后同步复检求解锁，消除 await readBody 期间的 TOCTOU 竞态（ADR-0079 A-16）。
      if (respondSolveInProgress(response, generating ? '生成荷载组合' : '补算荷载组合')) return
      if (generating) {
        const dryRun = isRecord(payload) && payload['dryRun'] === true
        const previous = dryRun ? undefined : readWorkbenchDocument(host.ctx)
        const result = combinationGenerateRequest(host.ctx.structAnalysis, payload)
        const addedCount =
          isRecord(result.body) && Array.isArray(result.body['added'])
            ? result.body['added'].length
            : 0
        if (result.status === 200 && !dryRun && addedCount > 0) {
          recordEditRequest(documentSession, url.pathname, payload, previous, true)
        }
        json(response, result.status, result.body)
        return
      }
      const result = combinationRecomputeRequest(host.ctx.structAnalysis)
      // 补算改了结果就必须落盘：否则进程重启后补算出的组合会消失，
      // 磁盘与内存再次分叉（B-03 要消灭的正是两套真相）。
      if (result.persistRun !== undefined) {
        await resultPersistence.persistSolvedRun(host.ctx.structAnalysis, result.persistRun)
      }
      json(response, result.status, result.body)
      return
    }

    // ── SAP U2F 面导荷转换（ADR-0098）───────────────────────────────
    //
    //   POST /api/struct/load-transfer/u2f-convert
    //        { dryRun?: boolean（缺省 true）, patternNames?: string[], sectionNames?: string[] }
    //     → 200 { ok:true, dryRun, changed, summary, warnings, applied? }
    //
    // dryRun=true（缺省）只算计划不写文档、不受模型锁限制；dryRun=false 走工作台
    // 一次可撤销事务写入（`loadsApi.u2fConvertRequest`），受模型锁（422）与求解期互斥保护，
    // 成功后按一次文档编辑登记历史快照（Ctrl+Z 一步回退转换前全部荷载与面行为）。
    if (url.pathname === '/api/struct/load-transfer/u2f-convert') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法执行 U2F 导荷转换。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/struct/load-transfer/u2f-convert 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      const wantsApply = isRecord(payload) && payload['dryRun'] === false
      if (wantsApply && respondModelLocked(response, documentSession, 'U2F 导荷转换', 422)) {
        return
      }
      if (wantsApply && respondSolveInProgress(response, 'U2F 导荷转换')) {
        return
      }
      const previous = wantsApply ? readWorkbenchDocument(host.ctx) : undefined
      const result = host.ctx.structAnalysis.loadsApi!.u2fConvertRequest(payload)
      const changedApplied =
        result.ok && result.body['changed'] === true
      if (wantsApply) {
        recordEditRequest(
          documentSession,
          url.pathname,
          { ...(isRecord(payload) ? payload : {}), historyLabel: 'U2F 导荷转换' },
          previous,
          changedApplied,
        )
      }
      json(response, result.status, result.body)
      return
    }

    // ── 荷载 / 荷载样式：编辑端点（手动建模的最后一个缺口） ───────────
    //
    // 此前用户只能在轴网生成时勾"楼板 + 恒载"造荷载，给已有模型补一条风荷载
    // 必须重跑生成器。这里补上"给任意样式加/改/删一条荷载"与样式本身的 CRUD：
    //
    //   GET  /api/struct/loads     → { patterns:[{id,name,kind,selfWeightMultiplier,loads}] }
    //   POST /api/struct/loads     { action:'add'|'update'|'remove', patternId, loadIndex?, load? }
    //   POST /api/struct/patterns  { action:'create'|'update'|'remove', patternId?, pattern? }
    //   POST /api/struct/load-cases        { action:'create'|'update'|'remove', caseId?, loadCase? }
    //   POST /api/struct/load-combinations { action:'create'|'update'|'remove', combinationId?, combination? }
    //
    // 全部走工作台 `edit()`（可撤销、发 struct/document-changed、与求解互斥）；
    // 校验与删除保护在 `src/loads.ts` / store（HTTP 无关、可直接测）。HTTP 层只做
    // 请求体解析与状态码映射：200 成功、400 `{ error:{ code, message, field } }`。
    if (
      url.pathname === '/api/struct/loads' ||
      url.pathname === '/api/struct/patterns' ||
      url.pathname === '/api/struct/load-cases' ||
      url.pathname === '/api/struct/load-combinations' ||
      // 删除单条工况结果（不是文档编辑：不进撤销栈、不发 document-changed，
      // 只改工作台缓存里的 AnalysisRun 并级联失效下游，ADR-0024 §2 规则 4）。
      url.pathname === '/api/struct/case-results'
    ) {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），读不到 / 改不了荷载。',
            field: 'document',
          },
        })
        return
      }
      if (url.pathname === '/api/struct/loads' && request.method === 'GET') {
        try {
          json(response, 200, host.ctx.structAnalysis.loadsApi!.loadsSnapshot())
        } catch (error) {
          json(response, 400, {
            error: {
              code: 'document-missing',
              message:
                `读取荷载失败：${error instanceof Error ? error.message : String(error)}。` +
                '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
              field: 'document',
            },
          })
        }
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: { code: 'method-not-allowed', message: `${url.pathname} 只接受 POST。`, field: 'method' },
        })
        return
      }
      // 删除单条工况结果不是**文档**编辑（ADR-0024 §2 规则 4），锁定态也允许；
      // 其余改荷载 / 样式 / 工况 / 组合的写操作一律被服务端锁拦住。
      if (
        url.pathname !== '/api/struct/case-results' &&
        respondModelLocked(response, documentSession, '编辑荷载', 422)
      ) {
        return
      }
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      if (
        url.pathname !== '/api/struct/case-results' &&
        respondSolveInProgress(response, '编辑荷载')
      ) {
        return
      }
      // 删除工况结果不是文档编辑（ADR-0024 §2 规则 4）：不进历史、不受锁限制；
      // P150 起它还要与磁盘结果文件保持事务顺序（先删/重写文件，成功后再删
      // 内存；失败回滚），所以交给结果持久化门面，而不是直接调服务。
      if (url.pathname === '/api/struct/case-results') {
        const parsed = parseCaseResultsRequest(payload)
        if (!parsed.ok) {
          json(response, 400, { error: parsed.error })
          return
        }
        const attempt = await resultPersistence.deleteCaseResults(
          host.ctx.structAnalysis,
          parsed.caseNames,
        )
        if (attempt.ok) {
          json(response, 200, caseResultsSuccess(parsed.caseNames, attempt.run))
        } else {
          json(response, attempt.status, { error: attempt.error })
        }
        return
      }
      // 编辑前快照：历史步记的是"操作前的文档"。读失败（未打开文档）时
      // `previous` 为 undefined，编辑函数随后会给出可操作错误，不压撤销点。
      const previous = readWorkbenchDocument(host.ctx)
      const loadsApi = host.ctx.structAnalysis.loadsApi!
      const result =
        url.pathname === '/api/struct/loads'
          ? loadsApi.loadsRequest(payload)
          : url.pathname === '/api/struct/patterns'
            ? loadsApi.patternRequest(payload)
            : url.pathname === '/api/struct/load-cases'
              ? loadsApi.caseRequest(payload)
              : loadsApi.combinationRequest(payload)
      recordEditRequest(documentSession, url.pathname, payload, previous, result.ok)
      if (result.ok) json(response, 200, result)
      else json(response, 400, { error: result.error })
      return
    }

    // ── 清空全部求解结果：解锁模型时用户**确认后**调用 ─────────────
    //
    // 与 `/api/struct/case-results` 的分工：那条删一条/几条工况结果、保留
    // run 槽；这条把结果整体丢掉（含模态 / 屈曲 / 阶段结果）。两者都不是文档
    // 编辑：不清文档、不进撤销栈、不发 document-changed（ADR-0017 §一）。
    if (url.pathname === '/api/struct/results/clear') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法清空求解结果。',
            field: 'document',
          },
        })
        return
      }
      if (request.method !== 'POST') {
        json(response, 405, {
          error: {
            code: 'method-not-allowed',
            message: '/api/struct/results/clear 只接受 POST。',
            field: 'method',
          },
        })
        return
      }
      if (respondSolveInProgress(response, '清空求解结果')) return
      // P150：清空结果 = 内存 + 磁盘一起删。门面先删当前 inputHash 的持久文件，
      // 成功后才清内存；删文件失败返回 500 且内存/锁定状态不动（客户端随后
      // 保持锁定，见 `model-lock.js` 的解锁流程）。
      const attempt = await resultPersistence.clearResults(host.ctx.structAnalysis)
      if (attempt.ok) json(response, 200, attempt)
      else json(response, attempt.status, { error: attempt.error })
      return
    }

    if (url.pathname === '/api/state') {
      // 这份数据是**结构几何 + 结构文档**（`src/state.ts` 的夹具/工作台文档
      // 都是结构专业数据）：cad-only 下没有工作台，也没有任何结构客户端会来
      // 读它。返回 503 而不是"用夹具假装还能用"，否则旧页面/脚本会看到一份
      // 不属于当前配置的模型。
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），没有可显示的结构几何。',
            field: 'workspace',
          },
        })
        return
      }
      // B-12④：不带 `?workspace=` 时优先回到服务端**当前打开的磁盘工作区**，
      // 而不是固定示例夹具——新浏览器打开根 URL 应看到用户正在做的项目。
      // 没有磁盘项目打开（或只开了夹具 / 生成文档）时仍退回 `portal-frame`，
      // 保持原有"示例库"入口的行为。
      const workspaceId = defaultStateWorkspace(
        url.searchParams.get('workspace'),
        documentSession.active,
      )
      // 响应构造放在 `src/state.ts`：完整文档（`projectDocument`）与显示摘要
      // 各是什么口径、为什么两个都要，注释在那边。这里只负责 HTTP 帧。
      //
      // 数据来源是 `src/current-document.ts`：工作台打开了**当前工作区**的文档
      // 就用它（生成后的 105 构件因此会出现在画布上），否则退回该工作区的夹具。
      // 并发去重见 `stateResponses`（宿主与视口各拉一次同一个 URL）。
      try {
        json(response, 200, await stateResponses(workspaceId))
      } catch (error) {
        // 未知工作区是**请求**问题（400）；其余（工作台文档无法派生等）是 500。
        const status = error instanceof UnknownWorkspaceError ? 400 : 500
        json(response, status, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (url.pathname === '/api/solve' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error:
            `当前配置（${profileId}）没有装配结构工作台` +
            '（bio-plugin-struct-workbench），无法求解。',
        })
        return
      }
      // 并发求解：先 409。判据是后端登记表（主线程求解已不再占用 pending）。
      if (respondSolveInProgress(response, '求解')) return
      const body = await readBody(request)
      let payload: {
        workspace?: string
        sections?: Record<string, string>
        document?: unknown
        mode?: unknown
        caseName?: unknown
        caseNames?: unknown
      }
      try {
        payload = body ? (JSON.parse(body) as typeof payload) : {}
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON' })
        return
      }
      if (respondSolveInProgress(response, '求解')) return

      let prepared: PreparedSolveRequest
      let job: SolveBackendJob
      try {
        // 求解链路的唯一入口：**文档**（P9 起文档在主线程解析，求解在后端）。
        // 请求体里的 `document` 走同一道版本门（只接受 v7；旧格式显式拒绝）；
        // `mode` 不改变求解路径（永远严格打开），由 prepare 忽略并在 notes 里说明。
        prepared = prepareSolveRequest(
          host.ctx.structAnalysis,
          solveRequestOfPayload(payload),
          // 与 `/api/state` 共用同一份归属登记：求解读的文档必须就是画布/面板
          // 正在显示的那份，否则"生成后求解还是旧模型"会从另一条路回来。
          { session: documentSession, workspaceRoot: workspaceProjects },
        )
        // 主线程仍要打开这份文档：`/api/state`、结果面板、导出读的是工作台当前
        // 文档与结果缓存。这一步只做严格打开/检查，不求解。
        openSolveDocument(host.ctx.structAnalysis, prepared, documentSession)
        job = startBackendSolve(prepared)
      } catch (error) {
        respondBackendSolveError(response, error)
        return
      }
      // 客户端断开（关闭页面 / 取消 fetch）→ 终止后端：否则后台会继续为一份
      // 没人接收的结果占满 CPU，且在途登记会让后续请求一直 409。
      response.on('close', () => {
        if (response.writableEnded) return
        void job.cancel(
          `客户端在求解结束前断开了连接：已终止后台求解（${solveRuntimeProcessLabel(solveRuntime)}）。`,
        )
      })
      try {
        const run = await job.promise
        lastSolvedProvenance = run.result.provenance
        // 把后端的结果登记进主线程的工作台（按 inputHash 校验归属）。
        // 局部求解会与同一 inputHash 的旧结果合并、并补算依赖已满足的组合
        // （B-03）；落盘与响应都用合并后的结果，保证内存 / 磁盘 / 返回值一致。
        const adopted = host.ctx.structAnalysis.adoptRun(run)
        // P150：求解成功即落盘（服务端权威）。保存失败只 warning，不改变本次
        // 求解响应——结果仍在内存与响应里，只是重启后不能恢复。
        await resultPersistence.persistSolvedRun(host.ctx.structAnalysis, adopted)
        const solved = solveResponseOf(prepared, adopted)
        // 求解响应可能很大（网架 8.8 MB）；只在这里做传输压缩，其它端点
        // 仍走 `json()`——压缩只影响字节，解压后就是同一个 JSON。
        const encoded = encodeSolveResponse(solved, request.headers['accept-encoding'])
        response.writeHead(200, encoded.headers)
        response.end(encoded.body)
      } catch (error) {
        // 文档不自洽 / 求解器报错 → 422；缺内核 → 503；超时 → 504；取消 → 409。
        // 消息原样透给界面（可操作），脚本按 `error.code` 区分。
        respondBackendSolveError(response, error)
      }
      return
    }

    // ── 逐阶段求解端点（P?）：施工阶段工况只能由阶段入口推进 ─────────────
    //
    // 单工况 `/api/solve` 对 staged-construction 工况显式失败：阶段之间要传递
    // 状态与安装构形，不能拆成独立静力工况。这里把工作台编排层的 `runStaged()`
    // 暴露给浏览器；返回仍用 `SolveResponse` 为外壳，但 `cases` 是每个阶段末的
    // **累计**结果，并额外带 `stages` / 默认 `caseName` 供结果页选择。
    // 阶段结果不落一次性结果槽，本端点也不把 `runStaged` 的阶段结果写进
    // `service.result()`；快照仍按阶段结果槽投影，避免两种运行模式互相顶替。
    if (url.pathname === '/api/solve/staged' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error:
            `当前配置（${profileId}）没有装配结构工作台` +
            '（bio-plugin-struct-workbench），无法逐阶段求解。',
        })
        return
      }
      if (respondSolveInProgress(response, '求解')) return
      const body = await readBody(request)
      let payload: {
        workspace?: string
        sections?: Record<string, string>
        document?: unknown
        mode?: unknown
        caseName?: unknown
        caseNames?: unknown
      }
      try {
        payload = body ? (JSON.parse(body) as typeof payload) : {}
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON' })
        return
      }
      if (respondSolveInProgress(response, '求解')) return
      if (payload.caseNames !== undefined) {
        json(response, 400, {
          error:
            '逐阶段求解按施工阶段顺序推进，不支持 caseNames 批量选择；' +
            '请从批量选择中排除施工阶段工况。',
        })
        return
      }
      let prepared: PreparedSolveRequest
      try {
        // 与 `/api/solve` 同一条文档解析/严格打开路径：阶段求解也必须落在
        // 工作台当前这份文档上，不能用另一份模型的结果去投影。
        prepared = prepareSolveRequest(
          host.ctx.structAnalysis,
          solveRequestOfPayload(payload),
          { session: documentSession, workspaceRoot: workspaceProjects },
        )
        openSolveDocument(host.ctx.structAnalysis, prepared, documentSession)
      } catch (error) {
        respondBackendSolveError(response, error)
        return
      }
      const runStaged = host.ctx.structAnalysis.runStaged
      if (typeof runStaged !== 'function') {
        json(response, 503, {
          error:
            `当前结构工作台没有逐阶段求解能力（runStaged 不存在），无法求解包含施工阶段的文档。`,
        })
        return
      }
      try {
        const staged = await runStaged.call(host.ctx.structAnalysis)
        const projection = projectStagedRun(staged, stagedCaseNamesOf(prepared.document))
        const solved = solveResponseOf(prepared, projection.run)
        json(response, 200, {
          ...solved,
          caseName: projection.stageNames[projection.stageNames.length - 1],
          stages: projection.stageNames,
        })
      } catch (error) {
        respondBackendSolveError(response, error)
      }
      return
    }

    // ── 求解**取消**端点（P9）：按 solveId 终止在途求解 ────────────
    //
    // 取消 = 终止 worker 线程 / sidecar 子进程（WASM 求解是同步的，没有协作式
    // 中断点，见 ADR-0034）。
    // 在途请求因此**没有部分结果**：流式端点写一行 `{type:'cancelled'}` 后结束，
    // 非流式请求以 409 + `solve-cancelled` 失败。
    //
    // 未知 / 已结束的 id 回 404 而不是静默 200：客户端据此知道"这次取消没有生效"，
    // 不会误以为它停了。
    if (url.pathname === '/api/solve/cancel' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），没有可取消的求解。',
            field: 'workspace',
          },
        })
        return
      }
      const body = await readBody(request)
      let payload: { solveId?: unknown }
      try {
        payload = body ? (JSON.parse(body) as typeof payload) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      if (typeof payload.solveId !== 'string' || payload.solveId === '') {
        json(response, 400, {
          error: {
            code: 'invalid-request',
            message:
              '取消求解需要 {solveId}：它是流式响应首行 {type:"start", solveId} 给出的 id。' +
              '没有 id 就无法确定要终止哪一个求解。',
            field: 'solveId',
          },
        })
        return
      }
      const cancelled = await solveBackend.cancel(
        payload.solveId,
        `用户取消了本次求解：后台${solveRuntimeProcessLabel(solveRuntime)}已终止。`,
      )
      if (!cancelled) {
        json(response, 404, {
          error: {
            code: 'solve-not-found',
            message:
              `没有正在进行、id 为「${payload.solveId}」的求解：` +
              '它可能已经结束（结果 / 失败 / 已被取消），或 id 来自上一次页面会话。' +
              '请刷新页面后重试；若仍在求解中，取消按钮应携带本次请求首行的 solveId。',
            field: 'solveId',
          },
        })
        return
      }
      json(response, 200, { ok: true, solveId: payload.solveId })
      return
    }

    // ── 求解**流式**端点（P93/P9）：NDJSON，首行 start，然后日志，最后结果 ──
    //
    // 与 `/api/solve` 共用 `prepareSolveRequest` / 会话归属 / 能力守卫 / 后端
    // 启动，只是把每条日志逐行写出去，并在首行给出 `solveId`（取消用）。
    //
    // 为什么是 NDJSON 而不是 SSE：SSE 是**平台事件**通道（`struct/events`），
    // 本次明确不改它的事件表；求解日志是**一次请求**的过程数据，随请求结束而
    // 结束，用 HTTP 流最直接，也不需要断线重连语义。
    //
    // 事件类型（客户端按 `type` 区分）：
    //  - `start`：`{ solveId }`，**唯一新增的首行**；
    //  - `log`：与原契约逐字段相同（`{type:'log', ...entry}`）；
    //  - `result`：原结果行；
    //  - `error`：`{ error: { code?, message } }`；
    //  - `cancelled`：用户取消后的一行（无 error 字段），随后流结束。
    //
    // 失败有两种：能力缺失 / 请求体非法在**写头之前**用 4xx JSON；求解失败
    //（含并发 / 取消 / 超时）写 `{type:'error'|'cancelled'}` 后正常结束
    // （HTTP 200 + 流内错误），客户端按 `type` 区分，不会把错误行当成结果。
    if (url.pathname === '/api/solve/stream' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法求解。',
            field: 'workspace',
          },
        })
        return
      }
      // 并发求解：在写流头之前就拒绝，客户端能像 `/api/solve` 一样按 409 处理。
      if (respondSolveInProgress(response, '求解')) return
      const body = await readBody(request)
      let payload: {
        workspace?: string
        sections?: Record<string, string>
        document?: unknown
        mode?: unknown
        caseName?: unknown
        caseNames?: unknown
      }
      try {
        payload = body ? (JSON.parse(body) as typeof payload) : {}
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON' })
        return
      }
      if (respondSolveInProgress(response, '求解')) return
      // B-12②：请求级校验（参数 / 工况引用 / 文档能否打开）必须在写 200 头之前
      // 完成——失败时返回与非流式 `/api/solve` 一致的 4xx + JSON，脚本用
      // `raise_for_status()` 就能立刻捕获，而不是拿到 200 再去解析末行。
      // 首行 start 之前仍要缓冲日志，避免 start 被日志挤到第二行。
      let buffered: SolveLogEntry[] = []
      let prepared: PreparedSolveRequest
      try {
        prepared = prepareSolveRequest(
          host.ctx.structAnalysis,
          solveRequestOfPayload(payload),
          {
            session: documentSession,
            workspaceRoot: workspaceProjects,
            onLog: (entry) => {
              buffered.push(entry)
            },
          },
        )
        openSolveDocument(host.ctx.structAnalysis, prepared, documentSession)
      } catch (error) {
        respondBackendSolveError(response, error)
        return
      }
      // 启动后端的同步失败（如缺 femrs 内核）也走 4xx/5xx JSON，而不是先写 200。
      let job: SolveBackendJob
      const earlyLogs: SolveLogEntry[] = []
      let streaming = false
      let connected = false
      /**
       * 客户端接受 gzip 时，整个 NDJSON 流按 gzip 传输。
       *
       * 最终 result 行可能几十 MB（6 工况网架的位移/端力），未压缩在浏览器
       * 路径上要传十几秒；边算边压缩也兼容"日志先到、结果后到"，每条日志都
       * 显式 flush，不把求解进度憋到压缩块填满才出现。
       */
      let gzipStream: ReturnType<typeof createGzip> | undefined
      const writeLine = (line: unknown): void => {
        if (!connected || response.writableEnded) return
        const text = `${JSON.stringify(line)}\n`
        if (gzipStream === undefined) {
          response.write(text)
          return
        }
        if (gzipStream.destroyed) return
        gzipStream.write(text)
        gzipStream.flush(zlibConstants.Z_SYNC_FLUSH)
      }
      try {
        job = startBackendSolve(prepared, {
          onLog: (entry) => {
            // 头还没写出来前先攒着；否则日志会抢在 start 前面。
            if (streaming) writeLine({ type: 'log', ...entry })
            else earlyLogs.push(entry)
          },
        })
      } catch (error) {
        respondBackendSolveError(response, error)
        return
      }
      const compressStream = acceptsGzip(request.headers['accept-encoding'])
      response.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        vary: 'accept-encoding',
        ...(compressStream ? { 'content-encoding': 'gzip' } : {}),
        // 反向代理不要缓冲：日志要边算边到（演示页直连也不受影响）。
        'x-accel-buffering': 'no',
      })
      connected = true
      streaming = true
      if (compressStream) {
        // 级别 4：75 MB 级求解结果实测只比级别 6 大约 1.8%，压缩 CPU 少约
        // 1.3 s；省下的时间直接体现在求解结果首字节 / 完成时刻上。
        gzipStream = createGzip({ level: 4 })
        gzipStream.on('error', (error) => {
          connected = false
          if (!response.destroyed) response.destroy(error)
        })
        gzipStream.pipe(response)
      }
      // 首行 start → 冲掉缓冲的请求级日志 → 再发启动期间攒下的日志。
      // 这几步在同一段同步代码里，后端的日志事件不可能插进来。
      writeLine({ type: 'start', solveId: job.solveId })
      for (const entry of buffered) writeLine({ type: 'log', ...entry })
      for (const entry of earlyLogs) writeLine({ type: 'log', ...entry })
      buffered = []

      const activeJob = job
      response.on('close', () => {
        connected = false
        if (gzipStream !== undefined && !gzipStream.destroyed && !response.writableEnded) {
          gzipStream.destroy()
        }
        // 客户端断开 → 终止后端（与取消同一条路径，只是没人接收那行 cancelled）。
        void activeJob.cancel(
          `客户端在求解结束前断开了连接：已终止后台求解（${solveRuntimeProcessLabel(solveRuntime)}）。`,
        )
      })

      try {
        const run = await activeJob.promise
        lastSolvedProvenance = run.result.provenance
        // 先登记进主线程工作台再写结果行：客户端收到结果后立刻读 `/api/state`
        // 时，快照里必须已经有这次结果（否则会看到"结果已过期/没有结果"）。
        // `adoptRun` 会与同一 inputHash 的旧结果合并并补算跨批次组合（B-03），
        // 后续落盘 / 响应都必须用这份合并后的结果。
        const adopted = host.ctx.structAnalysis.adoptRun(run)
        // P150：流式端点也是真实 UI 的求解入口（solve-dialog 走这里），
        // 必须与 `/api/solve` 一样先落盘再回结果行；否则界面求解成功但重启后
        // 结果丢失（p150 首版只覆盖非流式端点，真实流程漏了）。
        await resultPersistence.persistSolvedRun(host.ctx.structAnalysis, adopted)
        writeLine({ type: 'result', result: solveResponseOf(prepared, adopted) })
      } catch (error) {
        if (error instanceof SolveBackendError && error.code === SOLVE_CANCELLED) {
          // 取消是**用户意图**，不是失败：单独一行，客户端据此解除阻塞并显示"已取消"。
          writeLine({ type: 'cancelled' })
        } else {
          writeLine({
            type: 'error',
            error: {
              code: isSolveInProgressError(error)
                ? 'solve-in-progress'
                : solveFailureCode(error),
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
      } finally {
        connected = false
        if (gzipStream !== undefined) {
          if (!gzipStream.writableEnded) gzipStream.end()
        } else if (!response.writableEnded) {
          response.end()
        }
      }
      return
    }

    // ── 材料 / 截面**定义**：编辑端点（建模闭环的最后一块） ────────────
    //
    // 与"改构件引用哪个定义"不同，这里改的是定义本身（材料的 E、截面的 b×h）。
    // 全部走 `service.edit()`：可撤销、发 `struct/document-changed`、与求解互斥。
    // 具体校验/删除保护在 `src/definitions.ts`（HTTP 无关、可直接测）；这里只做
    // 请求体解析与状态码映射：
    //
    //  - 200：`{ kind, action, id }`（导入是 `{ kind, id }`）；
    //  - 400：`{ error: { code, message, field } }`，message 是中文可操作文本，
    //    field 指到具体输入（material.E / section.params.b / id…）。
    if (url.pathname === '/api/struct/definitions' || url.pathname === '/api/struct/libraries') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），读不到定义。',
            field: 'document',
          },
        })
        return
      }
      if (url.pathname === '/api/struct/libraries') {
        // 库注册表由同一个 workbench 插件 provide；理论上与 structAnalysis 同生同灭，
        // 但仍按"读不到就是没有"处理，而不是让一次属性访问把进程带崩。
        let registry: import('@building-in-one/bio-struct-analysis').LibraryRegistry | undefined
        try {
          registry = host.ctx.structLibraries
        } catch {
          registry = undefined
        }
        json(response, 200, librariesSnapshot(registry))
        return
      }
      try {
        json(response, 200, definitionsSnapshot(host.ctx.structAnalysis))
      } catch (error) {
        json(response, 400, {
          error: {
            code: 'document-missing',
            message:
              `读取定义失败：${error instanceof Error ? error.message : String(error)}。` +
              '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
            field: 'document',
          },
        })
      }
      return
    }

    for (const endpoint of [
      '/api/struct/definitions/material',
      // 截面按类别拆成两个资源（ADR-0045）：编辑时不可能把面截面挂到框架构件上。
      '/api/struct/definitions/frame-section',
      '/api/struct/definitions/surface-section',
      // v8 体块截面（只有 materialId）：第三族，不能塞进 frame / surface 资源。
      '/api/struct/definitions/solid-section',
      // P4-A 索截面（材料 + 面积，无 I / J）：第四族。
      '/api/struct/definitions/cable-section',
      '/api/struct/definitions/time-function',
      '/api/struct/definitions/mass-source',
      '/api/struct/definitions/response-spectrum',
      // v10 Link 属性库（ADR-0100）：create / update / delete（remove 别名）。
      '/api/struct/definitions/link-property',
      '/api/struct/definitions/import',
    ] as const) {
      if (url.pathname !== endpoint || request.method !== 'POST') continue
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: {
            code: 'capability-missing',
            message:
              `当前配置（${profileId}）没有装配结构工作台` +
              '（bio-plugin-struct-workbench），无法编辑定义。',
            field: 'document',
          },
        })
        return
      }
      if (respondModelLocked(response, documentSession, '编辑材料 / 截面定义')) return
      const body = await readBody(request)
      let payload: unknown
      try {
        payload = body ? JSON.parse(body) : {}
      } catch {
        json(response, 400, {
          error: { code: 'invalid-json', message: '请求体不是合法 JSON', field: 'body' },
        })
        return
      }
      if (respondSolveInProgress(response, '编辑材料 / 截面定义')) return
      const previous = readWorkbenchDocument(host.ctx)
      const attempt =
        endpoint === '/api/struct/definitions/material'
          ? materialDefinitionRequest(host.ctx.structAnalysis, payload)
          : endpoint === '/api/struct/definitions/frame-section'
            ? sectionDefinitionRequest(host.ctx.structAnalysis, 'frame', payload)
            : endpoint === '/api/struct/definitions/surface-section'
              ? sectionDefinitionRequest(host.ctx.structAnalysis, 'surface', payload)
              : endpoint === '/api/struct/definitions/solid-section'
                ? sectionDefinitionRequest(host.ctx.structAnalysis, 'solid', payload)
                : endpoint === '/api/struct/definitions/cable-section'
                  ? sectionDefinitionRequest(host.ctx.structAnalysis, 'cable', payload)
                  : endpoint === '/api/struct/definitions/time-function'
              ? timeFunctionDefinitionRequest(host.ctx.structAnalysis, payload)
              : endpoint === '/api/struct/definitions/mass-source'
                ? massSourceDefinitionRequest(host.ctx.structAnalysis, payload)
                : endpoint === '/api/struct/definitions/response-spectrum'
                  ? responseSpectrumDefinitionRequest(host.ctx.structAnalysis, payload)
                  : endpoint === '/api/struct/definitions/link-property'
                  ? linkPropertyRequest(host.ctx.structAnalysis, payload)
                  : undefined
      if (attempt !== undefined) {
        // 材料 / 截面（含删除）都是文档编辑：成功后记一步，标签由
        // `describeOperation` 给出（`修改材料 C30（#2）`）。
        // Link 属性还没有登记到 describeOperation，这里显式给一步可读标签。
        let historyPayload = payload
        if (
          endpoint === '/api/struct/definitions/link-property' &&
          attempt.ok &&
          'linkProperty' in attempt &&
          isRecord(payload) &&
          payload['historyLabel'] === undefined
        ) {
          const verb =
            attempt.action === 'create' ? '新建' : attempt.action === 'update' ? '修改' : '删除'
          historyPayload = {
            ...payload,
            historyLabel: `${verb} Link 属性「${attempt.linkProperty.name}」（#${attempt.id}）`,
          }
        }
        recordEditRequest(documentSession, endpoint, historyPayload, previous, attempt.ok)
        if (attempt.ok) {
          // Link 属性编辑返回写后的定义 + 文档校验 issues（供 UI / AI 当场
          // 刷新列表与提示）；其余定义端点保持原有 `{ kind, action, id }`。
          if (endpoint === '/api/struct/definitions/link-property') {
            json(response, 200, attempt)
          } else {
            json(response, 200, { kind: attempt.kind, action: attempt.action, id: attempt.id })
          }
        } else {
          json(response, 400, { error: attempt.error })
        }
      } else {
        const imported = importDefinitionRequest(host.ctx.structAnalysis, payload)
        recordEditRequest(documentSession, endpoint, payload, previous, imported.ok)
        if (imported.ok) json(response, 200, { kind: imported.kind, id: imported.id })
        else json(response, 400, { error: imported.error })
      }
      return
    }

    // ── 静态文件 ─────────────────────────────────────────────
    const resolveStatic = (pathname: string): string | null => {
      const safe = (text: string): string | null => (text.includes('..') ? null : normalize(text))

      if (pathname.startsWith('/vendor/jsm/')) {
        const name = safe(pathname.slice('/vendor/jsm/'.length))
        return name === null ? null : join(THREE_JSM, name)
      }
      if (pathname.startsWith('/vendor/bio-ui/')) {
        const name = safe(pathname.slice('/vendor/bio-ui/'.length))
        return name === null ? null : join(BIO_UI_DIST, name)
      }
      // 截面形状注册表（定义对话框的 schema 与实时预览用）。与 bio-ui 同样是
      // "构建产物由服务端下发"，浏览器不参与 TypeScript 工程。
      if (pathname.startsWith('/vendor/bio-i18n/')) {
        const name = safe(pathname.slice('/vendor/bio-i18n/'.length))
        return name === null ? null : join(BIO_I18N_DIST, name)
      }
      if (pathname.startsWith('/vendor/bio-command/')) {
        const name = safe(pathname.slice('/vendor/bio-command/'.length))
        return name === null ? null : join(BIO_COMMAND_DIST, name)
      }
      if (pathname.startsWith('/vendor/bio-struct-analysis/')) {
        const name = safe(pathname.slice('/vendor/bio-struct-analysis/'.length))
        return name === null ? null : join(BIO_STRUCT_ANALYSIS_DIST, name)
      }
      // 视口内核构建产物：结构视口按裸模块名 import 真实宿主。
      if (pathname.startsWith('/vendor/bio-viewport/')) {
        const name = safe(pathname.slice('/vendor/bio-viewport/'.length))
        return name === null ? null : join(BIO_VIEWPORT_DIST, name)
      }
      // BIM 视图纯逻辑：与插件客户端、Node 测试共用同一份构建产物。
      if (pathname.startsWith('/vendor/bio-bim-view/')) {
        const name = safe(pathname.slice('/vendor/bio-bim-view/'.length))
        return name === null ? null : join(BIO_BIM_VIEW_DIST, name)
      }
      if (pathname.startsWith('/vendor/bio-geo/')) {
        const name = safe(pathname.slice('/vendor/bio-geo/'.length))
        return name === null ? null : join(BIO_GEO_DIST, name)
      }
      if (pathname.startsWith('/vendor/bio-geom/')) {
        const name = safe(pathname.slice('/vendor/bio-geom/'.length))
        return name === null ? null : join(BIO_GEOM_DIST, name)
      }
      if (pathname.startsWith('/vendor/bio-site-context/')) {
        const name = safe(pathname.slice('/vendor/bio-site-context/'.length))
        return name === null ? null : join(BIO_SITE_CONTEXT_DIST, name)
      }
      if (pathname.startsWith('/vendor/bio-solar/')) {
        const name = safe(pathname.slice('/vendor/bio-solar/'.length))
        return name === null ? null : join(BIO_SOLAR_DIST, name)
      }
      if (pathname.startsWith('/plugins/')) {
        // /plugins/<id>/<任意相对路径> → 该插件客户端目录下的文件（含软链越界检查）
        const match = /^\/plugins\/([^/]+)\/(.+)$/.exec(pathname)
        if (match === null) return null
        let decodedId: string
        try {
          decodedId = decodeURIComponent(match[1]!)
        } catch {
          return null
        }
        const dir = clientDirs.get(decodedId)
        if (dir === undefined) return null
        return resolveSafePluginStaticFile(dir, match[2]!)
      }
      if (pathname.startsWith('/vendor/bio-core/')) {
        const name = safe(pathname.slice('/vendor/bio-core/'.length))
        return name === null ? null : join(BIO_CORE_DIST, name)
      }
      if (pathname.startsWith('/vendor/')) {
        const name = safe(pathname.slice('/vendor/'.length))
        return name === null ? null : join(THREE_BUILD, name)
      }
      const name = safe(pathname === '/' ? 'index.html' : pathname.slice(1))
      return name === null ? null : join(PUBLIC, name)
    }

    const filePath = resolveStatic(url.pathname)
    if (!filePath) {
      response.writeHead(403).end('forbidden')
      return
    }

    const content = await readFile(filePath)
    response.writeHead(200, {
      'content-type': MIME[extname(filePath)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    })
    response.end(content)
  } catch (error) {
    // 请求体超限：流式读 body 时抛出的可判定错误 → 413，不是 500。
    if (error instanceof RequestBodyTooLargeError) {
      json(response, 413, {
        error: { code: error.code, message: error.message, field: 'body' },
      })
      return
    }
    // 请求体不是 JSON：11 处路由共用同一入口后，统一 400（不再漏成 500）。
    if (error instanceof InvalidJsonBodyError) {
      json(response, 400, {
        error: { code: error.code, message: error.message, field: 'body' },
      })
      return
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // API 路由未命中：返回可读 JSON，而不是纯文本 'not found'。
      // 典型场景：服务端进程跑的是旧版本（新接口尚未加载），客户端只能显示
      // “HTTP 404，没有可读原因”。这里给出 code/message/提示，客户端可直接展示。
      if (url.pathname.startsWith('/api/')) {
        json(response, 404, {
          error: {
            code: 'api-route-not-found',
            message:
              `接口不存在：${url.pathname}。` +
              '如果这是新功能，服务端可能仍在运行旧版本，请重启/升级后重试。',
            path: url.pathname,
          },
        })
        return
      }
      response.writeHead(404).end('not found')
      return
    }
    // 只记录错误消息，不打印请求头 / body：避免 Authorization、API Key、
    // 密码类字段随日志落盘。
    console.error('[bio-demo]', error instanceof Error ? error.message : String(error))
    if (response.headersSent) {
      // SSE / NDJSON 已经写出 200：再 writeHead(500) 会抛 ERR_HTTP_HEADERS_SENT。
      finishResponseQuietly(response)
      return
    }
    json(response, 500, { error: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * 请求入口：维护"进行中的请求"计数（切换保护要用）。
 *
 * 只统计会结束的 `/api/*`：SSE 长连接与切换端点本身排除，见
 * `requestActivity` 的注释。计数在 `finally` 里释放，即使 handler 抛错也不会
 * 泄漏（否则一次异常就会让切换永远 409）。
 */
const server = createServer(async (request, response) => {
  const pathname = (request.url ?? '/').split('?')[0] ?? '/'
  const tracked =
    pathname.startsWith('/api/') &&
    pathname !== '/api/profile/switch' &&
    // 插件开关端点本身会调用 `reconfigure`；若把它也算进进行中请求，
    // `isBusy()` 会一直看到"自己"，开关永远 409。与切换端点同一口径。
    pathname !== '/api/plugins/toggle' &&
    pathname !== '/api/plugins/catalog' &&
    pathname !== '/api/plugins/check-updates' &&
    pathname !== '/api/plugins/install' &&
    pathname !== '/api/plugins/update' &&
    pathname !== '/api/plugins/remove' &&
    pathname !== '/api/bundles/catalog' &&
    pathname !== '/api/bundles/check-updates' &&
    pathname !== '/api/bundles/install' &&
    pathname !== '/api/bundles/update' &&
    pathname !== '/api/bundles/remove' &&
    pathname !== '/api/struct/events'
  const endRequest = tracked ? requestActivity.begin(request.method) : undefined
  try {
    await handleRequest(request, response)
  } finally {
    endRequest?.()
  }
})

const listenHost = headlessPolicy.enabled ? headlessPolicy.host : '127.0.0.1'
server.listen(PORT, listenHost, () => {
  if (headlessPolicy.enabled) {
    const publicPolicy = publicHeadlessPolicySummary(headlessPolicy)
    console.log(
      `BiO Headless HTTP 服务已启动: http://${listenHost}:${PORT} ` +
        `(auth=${publicPolicy.authRequired ? 'bearer' : 'none'}, ` +
        `allowSolve=${publicPolicy.allowSolve}, confirmPolicy=${publicPolicy.confirmPolicy}, ` +
        `allowProfileSwitch=${publicPolicy.allowProfileSwitch}, allowBundleManage=${publicPolicy.allowBundleManage})`,
    )
  } else {
    console.log(`BiO 最小 UI 已启动: http://127.0.0.1:${PORT}`)
  }
  console.log(`求解结果目录: ${resolveResultsRoot(DATA_DIR)}`)
  // 启动时按配额清一次旧结果（每 guid 保留 N 个 inputHash、全局字节上限）。
  // 异步执行：GC 失败不该阻塞监听，也不该让服务起不来（失败在门面里 warning）。
  void resultPersistence.prune().then((report) => {
    if (report.deleted.length > 0) {
      console.log(
        `结果缓存 GC：删除 ${report.deleted.length} 个旧文件，` +
          `释放 ${report.freedBytes} 字节，保留 ${report.keptHashes} 个。`,
      )
    }
  })
  console.log(
    `profile: ${profile.id}（${profile.name}）；来源 ${startup.source}` +
      '（BIO_PROFILE > DATA_DIR/active-profile.json > struct）',
  )
  console.log(
    `装配: ${bootReport.applied.map((entry) => entry.pluginId).join(', ') || '（空）'}`,
  )
  if (bootReport.failed.length > 0) {
    for (const failure of bootReport.failed) {
      console.error(`  装配失败 ${failure.id}: ${failure.reason}`)
    }
  }
  if (bootReport.degraded.length > 0) {
    for (const item of bootReport.degraded) {
      console.warn(`  降级 ${item.id}: 缺 ${item.missing.join(', ')}`)
    }
  }
})
