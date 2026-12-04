/**
 * `@building-in-one/bio-3dm-native` —— 原生 3dm 导入 sidecar（B 原型）。
 *
 * 对外只有一个入口：`import3dmFromPath(path, options)`。它 spawn Python
 * `rhino3dm`（MIT）读文件，把 NDJSON 映射成与 `bio-3dm` 相同的 `ArchDocument`。
 *
 * 边界：不依赖 `rhino3dm` wasm、不碰 UI/HTTP；文件路径读取交给
 * `tools/rhino3dm-sidecar/import_3dm.py`，本包只负责进程管理与文档映射。
 * 没有 Brep 三角化能力（原生 `rhino3dm` 没有 `Mesh.CreateFromBrep`），
 * Brep/Extrusion 一律跳过并聚合告警——这是**能力限制**，不是静默降级。
 */

export { import3dmFromPath } from './import.ts'
export {
  defaultSidecarPath,
  probeNative3dm,
  pythonCandidates,
} from './sidecar.ts'
export {
  BIO_3DM_NATIVE_ERROR_CODES,
  BIO_3DM_NATIVE_PROTOCOL_VERSION,
  Bio3dmNativeError,
  DEFAULT_SIDECAR_TIMEOUT_MS,
} from './types.ts'
export type {
  Bio3dmNativeErrorCode,
  Import3dmFromPathOptions,
  Import3dmNativeResult,
  Import3dmNativeStats,
  Native3dmAvailability,
  Native3dmDoneRecord,
  Native3dmErrorRecord,
  Native3dmHeaderRecord,
  Native3dmLayerRecord,
  Native3dmObjectRecord,
  Native3dmProgress,
  Native3dmRecord,
} from './types.ts'
