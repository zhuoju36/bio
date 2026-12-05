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
} from './document.ts'
export { createDraftNodeBackend } from './node-backend.ts'
export type { DraftIoModule } from './node-backend.ts'
export {
  createDraftNativeSidecarBackend,
  DRAFT_SIDECAR_PROTOCOL_VERSION,
  parseSidecarDone,
  parseSidecarHeader,
} from './native-sidecar-backend.ts'
export type {
  DraftNativeSidecarBackend,
  DraftNativeSidecarRunOptions,
  DraftSidecarBlock,
  DraftSidecarCounts,
  DraftSidecarDone,
  DraftSidecarEntity,
  DraftSidecarHandlers,
  DraftSidecarHeader,
  DraftSidecarLayer,
  DraftSidecarLayout,
  DraftSidecarWarning,
  DraftSidecarXref,
} from './native-sidecar-backend.ts'
export { createGeomNodeBackend } from './geom-backend.ts'
export type { DraftGeomModule } from './geom-backend.ts'
