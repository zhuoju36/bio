/**
 * `@building-in-one/bio-3dm-native` —— 原生 3dm 导入 sidecar。
 *
 * 对外只有一个入口：`import3dmFromPath(path, options)`。它优先 spawn C++
 * `3dm-sidecar`（OpenNURBS）读文件，找不到二进制时回退 Python `rhino3dm`
 * （MIT）；两者输出同一份 NDJSON（protocol 1），本包把它映射成与 `bio-3dm`
 * 相同的 `ArchDocument`。`stats.backend` 标明这次实际用了哪个后端。
 *
 * 边界：不依赖 `rhino3dm` wasm、不碰 UI/HTTP；文件解析交给
 * `tools/3dm-sidecar`（C++）或 `tools/rhino3dm-sidecar/import_3dm.py`
 * （Python），本包只负责进程管理、二进制发现与文档映射。
 * 没有 Brep 三角化能力（OpenNURBS/rhino3dm 都没有 `Mesh.CreateFromBrep`），
 * Brep 一律跳过并聚合告警——这是**能力限制**，不是静默降级。Extrusion 不跳过：
 * 外层轮廓 + 向量落成“曲线 + extrude-surface”，封盖/洞聚合告警。
 */

export { import3dmFromPath } from './import.ts'
export {
  collectBrepExports,
  export3dmWithBreps,
  writeBrepsTo3dm,
} from './export.ts'
export type {
  BrepExportInput,
  Export3dmWithBrepsResult,
  WriteBreps3dmOptions,
  WriteBreps3dmResult,
} from './export.ts'
export {
  NATIVE_3DM_BINARY_NAME,
  NATIVE_3DM_BIN_ENV,
  NATIVE_3DM_DISCOVERY_HINT,
  defaultRepoRoot,
  defaultSidecarPath,
  formatNative3dmBinaryFailure,
  native3dmBinaryCandidates,
  planNative3dmBinaryResolution,
  probeNative3dm,
  pythonCandidates,
  resolveNative3dmBinary,
  runNative3dmSidecar,
  runSidecar,
} from './sidecar.ts'
export type {
  Native3dmBinaryAttempt,
  Native3dmBinaryAttemptProblem,
  Native3dmBinaryCandidate,
  Native3dmBinaryCandidateSpec,
  Native3dmBinaryProbe,
  Native3dmBinaryResolution,
  Native3dmBinarySource,
  RunNative3dmSidecarOptions,
  RunSidecarOptions,
  SidecarOutcome,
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
  Native3dmBackend,
  Native3dmBinaryDiscoveryInput,
  Native3dmDoneRecord,
  Native3dmErrorRecord,
  Native3dmHeaderRecord,
  Native3dmLayerRecord,
  Native3dmObjectRecord,
  Native3dmProgress,
  Native3dmRecord,
} from './types.ts'
