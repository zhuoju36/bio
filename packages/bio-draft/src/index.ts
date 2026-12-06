/**
 * `@building-in-one/bio-draft` —— 图纸契约（L2 基础专业）。
 *
 * CAD 编辑是**基础专业**：一个有自己文档模型、零依赖、
 * 可被所有工程专业依赖的插件（见 ADR-0011）。
 *
 * 本包只有**契约 + 内存实现**，不含任何格式解析：
 * 真实解析由 `draft-io`（Rust → WASM，基于 acadrust）等后端提供，
 * 通过 {@link DraftBackend} 注入。
 *
 * 两条硬约束：
 *  1. 契约不暴露第三方类型（换后端不改契约）；
 *  2. 图元没有专业语义——"线怎么变成梁柱"是专业插件的规则。
 */
export * from './types.ts'
export {
  createDocumentFromJson,
  createDocumentFromRaw,
  createDraftService,
  createMemoryBackend,
  normalizeStyleReferences,
  resolveCurrentStyle,
  toDimStyles,
  toTextStyles,
} from './document.ts'
export { createDraftNodeBackend } from './node-backend.ts'
export type { DraftIoModule } from './node-backend.ts'
export {
  createDraftNativeSidecarBackend,
  DRAFT_SIDECAR_PROTOCOL_VERSION,
  parseSidecarBlockNames,
  parseSidecarDone,
  parseSidecarGroup,
  parseSidecarHeader,
  parseSidecarStats,
} from './native-sidecar-backend.ts'
export type {
  DraftNativeSidecarBackend,
  DraftNativeSidecarBlocks,
  DraftNativeSidecarRunOptions,
  DraftSidecarBlock,
  DraftSidecarBlockName,
  DraftSidecarCounts,
  DraftSidecarDone,
  DraftSidecarEntity,
  DraftSidecarGroup,
  DraftSidecarHandlers,
  DraftSidecarHeader,
  DraftSidecarLayer,
  DraftSidecarLayout,
  DraftSidecarStats,
  DraftSidecarWarning,
  DraftSidecarXref,
} from './native-sidecar-backend.ts'
export {
  DRAFT_BLOCKS_MODES,
  DRAFT_DEFAULT_MAX_ENTITIES,
  DRAFT_FILE_EXTENSIONS,
  DRAFT_FILE_FORMATS,
  DRAFT_LARGE_FILE_BYTES,
  DRAFT_SIDECAR_INSTALL_STEPS,
  draftDefaultBlocksMode,
  planDraftOpen,
  resolveDraftBlocksMode,
  resolveDraftFileName,
  resolveDraftGroups,
  resolveDraftLayers,
  resolveDraftMaxEntities,
  resolveDraftSidecarBinaryPath,
} from './draft-open-plan.ts'
export type {
  DraftBlocksMode,
  DraftFileFormat,
  DraftFileNameOptions,
  DraftFileNameResult,
  DraftOpenLimits,
  DraftOpenPlan,
  DraftOpenPlanInput,
  DraftOpenRoute,
  DraftSidecarBinaryInput,
  DraftSidecarBinaryResolution,
} from './draft-open-plan.ts'
export { createGeomNodeBackend } from './geom-backend.ts'
export type { DraftGeomModule } from './geom-backend.ts'
