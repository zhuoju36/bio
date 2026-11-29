/**
 * `@zhuoju36/bio-occt-native`：原生 OCCT sidecar 的线协议与 Node 客户端（K2）。
 *
 * K2 的边界：只承诺 **handshake + session + 最小几何**（箱/球网格化、B 样条
 * 控制网读写、未修剪面重建、整箱倒圆角）。完整 `SolidKernel` 适配在 K3；
 * 本包不返回"接口全有但假成功"的内核。
 */

export {
  NATIVE_SIDECAR_DEFAULT_STARTUP_TIMEOUT_MS,
  NATIVE_SIDECAR_DEFAULT_TIMEOUT_MS,
  NATIVE_SIDECAR_MAX_LINE_CHARS,
  NATIVE_SIDECAR_METHODS,
  NATIVE_SIDECAR_PROTOCOL_VERSION,
  encodeRequestLine,
  encodeResponseLine,
  parseControlNet,
  parseDisposedResult,
  parseFaceResult,
  parseHandshakeResult,
  parseRequestLine,
  parseResponseLine,
  parseSessionResult,
  parseStatusResult,
  parseSurfaceResult,
  parseTessellationResult,
} from './protocol.ts'
export type {
  NativeControlNet,
  NativeFaceResult,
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
  NativeOcctSidecarOptions,
  NativeSidecarProbeResult,
  TessellateBoxSpec,
  TessellateSphereSpec,
} from './client.ts'
