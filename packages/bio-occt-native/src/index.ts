/**
 * `@building-in-one/bio-occt-native`：原生 OCCT sidecar 的线协议与 Node 客户端（K2/K3）。
 *
 * K2 提供 **handshake + session + 最小几何**（箱/球网格化、B 样条控制网读写、
 * 未修剪面重建、整箱倒圆角）。K3 在传输之上把 {@link NativeOcctKernel} 扩成
 * `SolidKernel` 的**核心 body 契约**：create（箱/球/柱/锥）、布尔、变换、
 * 网格化、查询、BREP/STL IO 与 dispose；控制网/未修剪面继续走
 * `GeoSurfaceControlNetKernel`。STEP/IGES 需要 DataExchange，最小构建明确
 * 报 `solid-unsupported-format`；曲线/曲面构造/B-rep 编辑仍不绑定。
 */

export {
  NATIVE_SIDECAR_DEFAULT_STARTUP_TIMEOUT_MS,
  NATIVE_SIDECAR_DEFAULT_TIMEOUT_MS,
  NATIVE_SIDECAR_MAX_LINE_CHARS,
  NATIVE_SIDECAR_MAX_MESH_TO_BREP_TRIANGLES,
  NATIVE_SIDECAR_MAX_NETWORK_CURVE_POINTS,
  NATIVE_SIDECAR_MAX_STL_EXPORT_TRIANGLES,
  NATIVE_MESH_BREP_MAX_BYTES,
  NATIVE_BODY_IMPORT_MAX_BYTES,
  NATIVE_SIDECAR_METHODS,
  NATIVE_SIDECAR_PROTOCOL_VERSION,
  encodeRequestLine,
  encodeResponseLine,
  parseBodyInfoResult,
  parseBodyQueryResult,
  parseBodyTessellationResult,
  parseBrepBlendEdgeResult,
  parseBrepBlendSurfaceResult,
  parseBrepFilletResult,
  parseBrepImportResult,
  parseBrepUntrimResult,
  parseControlNet,
  parseDisposedResult,
  parseExportResult,
  parseFaceResult,
  parseHandshakeResult,
  parseMatchSurfaceResult,
  parseMeshBrepResult,
  parseNetworkSurfaceResult,
  parseRequestLine,
  parseResponseLine,
  parseSessionResult,
  parseStatusResult,
  parseSurfaceResult,
  parseTessellationResult,
} from './protocol.ts'
export type {
  NativeBodyInfo,
  NativeBodyQueryResult,
  NativeBodyTessellation,
  NativeBlendRadiusMode,
  NativeBrepBlendEdgeResult,
  NativeBrepBlendSurfaceResult,
  NativeBrepFilletResult,
  NativeBrepImportEdgeInfo,
  NativeBrepImportFaceInfo,
  NativeBrepImportOptions,
  NativeBrepImportResult,
  NativeBrepImportSpec,
  NativeBrepSurface,
  NativeBrepCurve2d,
  NativeBrepCurve3d,
  NativeBrepFace,
  NativeBrepLoop,
  NativeBrepTrim,
  NativeBrepFilletTopology,
  NativeBrepUntrimResult,
  NativeControlNet,
  NativeExportResult,
  NativeFaceResult,
  NativeMeshBrepEdge,
  NativeMeshBrepResult,
  NativeMatchSurfaceContinuity,
  NativeMatchSurfaceDeviation,
  NativeMatchSurfaceOrientation,
  NativeMatchSurfaceResult,
  NativeMatchSurfaceSide,
  NativeMeshBrepTopology,
  NativeNetworkSurfaceMode,
  NativeNetworkSurfaceResult,
  NativeSidecarCapabilities,
  NativeSidecarErrorResponse,
  NativeSidecarHandshake,
  NativeSidecarLimits,
  NativeSidecarMethod,
  NativeSidecarOkResponse,
  NativeSidecarRequest,
  NativeSidecarResponse,
  NativeSidecarStatus,
  NativeSurfaceResult,
  NativeTessellation,
  NativeWireMesh,
} from './protocol.ts'

export {
  NATIVE_SIDECAR_ERROR_CODES,
  NativeOcctSidecarError,
  isNativeOcctSidecarError,
  isNativeSidecarErrorCode,
} from './errors.ts'
export type { NativeSidecarErrorCode } from './errors.ts'

export { NativeOcctSidecar, probeNativeSidecar } from './client.ts'
export type {
  CreateBsplineSurfaceSpec,
  FilletBoxSpec,
  NativeBodyTessellationOptions,
  NativeBlendRadiusLaw,
  NativeBrepBlendEdgeSpec,
  NativeBrepBlendSurfaceSpec,
  NativeBrepFilletSpec,
  NativeBrepUntrimSpec,
  NativeMatchSurfaceNet,
  NativeMatchSurfaceSpec,
  NativeMeshBrepSpec,
  NativeNetworkSurfaceSpec,
  NativeOcctSidecarOptions,
  NativeOcctSidecarState,
  NativeSidecarProbeResult,
  TessellateBoxSpec,
  TessellateSphereSpec,
} from './client.ts'

export { NativeOcctKernel } from './kernel.ts'
export type {
  NativeOcctKernelStatus,
  NativeOcctKernelTransport,
} from './kernel.ts'

/* ─────────────────────── K4：打包 / 运行时发现 ─────────────────────── */

export {
  NATIVE_BIN_ENV,
  NATIVE_DISCOVERY_HINT,
  NATIVE_SIDECAR_BINARY_NAME,
  checkNativeSidecarVersions,
  defaultPackageRoot,
  formatNativeDiscoveryFailure,
  nativeSidecarCandidates,
  nativeTargetOf,
  planNativeSidecarResolution,
  resolveNativeSidecarBinary,
} from './discovery.ts'
export type {
  NativeDiscoveryProbe,
  NativeDiscoverySpec,
  NativeSidecarAttempt,
  NativeSidecarAttemptProblem,
  NativeSidecarCandidate,
  NativeSidecarResolution,
  NativeSidecarSource,
  NativeSidecarVersionCheck,
  NativeSidecarVersionCheckInput,
  NativeVersionProblem,
  NativeVersionProblemCode,
} from './discovery.ts'

export {
  NATIVE_PACKAGE_CHECKSUMS_FILE,
  NATIVE_PACKAGE_FORMAT,
  NATIVE_PACKAGE_MANIFEST_FILE,
  NATIVE_PACKAGE_MAX_ARCHIVE_BYTES,
  NATIVE_PACKAGE_MAX_UNPACKED_BYTES,
  NATIVE_PACKAGE_SCHEMA_VERSION,
  NATIVE_PACKAGE_TARGETS,
  NATIVE_SIDECAR_EXECUTABLE,
  buildNativePackageManifest,
  checkNativePackageCompatibility,
  checkNativePackageSize,
  formatByteSize,
  formatSha256Sums,
  isSafePackagePath,
  isSha256Hex,
  nativePackageTotalBytes,
  parseNativePackageManifest,
  parseSha256Sums,
  sha256Hex,
  verifyNativePackageChecksums,
  verifyNativePackageFiles,
} from './packaging.ts'
export type {
  NativePackageActualFile,
  NativePackageBuildInfo,
  NativePackageChecksumEntry,
  NativePackageCompatibilitySpec,
  NativePackageFileEntry,
  NativePackageManifestInput,
  NativePackageProblem,
  NativePackageSizeLimits,
  NativePackageSizes,
  NativePackageTarget,
  NativePackageVerification,
  NativeSidecarPackageManifest,
} from './packaging.ts'

export {
  compareOcctVersions,
  formatOcctVersion,
  occtVersionMatches,
  parseOcctVersion,
} from './version.ts'
export type { OcctVersion } from './version.ts'
