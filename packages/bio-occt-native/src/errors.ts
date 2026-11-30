/**
 * sidecar 客户端错误（K2）。
 *
 * 与 `bio-solid` 的 `SolidKernelError` 分开：这里是**传输/进程边界**的错误，
 * 包含 `sidecar-crashed`、`sidecar-timeout` 这类不属于几何契约的状态。K3 把
 * 完整 `SolidKernel` 适配上去时，再由适配层翻译成契约错误码；K2 的客户端
 * 使用者拿到的是可判断的 `code` 与可直接展示的中文 `message`。
 */

/** 客户端错误码（稳定英文标识）。 */
export const NATIVE_SIDECAR_ERROR_CODES = [
  /** sidecar 可执行文件不存在。 */
  'sidecar-missing',
  /** spawn 失败 / 握手前退出 / 握手超时。 */
  'sidecar-start-failed',
  /** ready 之后意外退出（崩溃 / 被外部杀掉）。 */
  'sidecar-crashed',
  /** 单次调用超时；进程已被终止（OCCT 同步段无法协作取消）。 */
  'sidecar-timeout',
  /** 输出不符合 NDJSON 协议（非 JSON、未知字段、超长行）。 */
  'sidecar-protocol-invalid',
  /** 还没 handshake 就调用操作（客户端保证不会发生，留给直接写协议的实现）。 */
  'sidecar-handshake-required',
  /** sessionId 不存在 / 已随重启失效。 */
  'sidecar-session-not-found',
  /** shapeId / surfaceId 不存在。 */
  'sidecar-shape-not-found',
  /** 超过 sidecar 资源上限（session 数 / 形状数 / 三角形数）。 */
  'sidecar-limit-exceeded',
  /** 参数非法（客户端在发请求前也能判，协议层再兜一次）。 */
  'sidecar-invalid-parameter',
  /** 握手成功的 sidecar 构建未声明该能力（旧 binary；方法不会发出去）。 */
  'sidecar-capability-missing',
  /** 握手的协议/OCCT 版本不满足部署方期望（K4 版本闸门）。 */
  'sidecar-version-mismatch',
  /** OCCT 计算失败（不是传输问题）。 */
  'sidecar-operation-failed',
  /** 导入失败（文件损坏 / 不是 BREP 文本）。 */
  'sidecar-import-failed',
  /** 导出失败（序列化 / 三角化失败）。 */
  'sidecar-export-failed',
  /** 该 sidecar 构建没有编译这个格式（STEP/IGES 需要 DataExchange）。 */
  'sidecar-unsupported-format',
  /** sidecar 内部错误（未预期异常）。 */
  'sidecar-internal-error',
] as const

export type NativeSidecarErrorCode = (typeof NATIVE_SIDECAR_ERROR_CODES)[number]

/** 协议里的稳定错误码是否属于本客户端清单。 */
export function isNativeSidecarErrorCode(value: unknown): value is NativeSidecarErrorCode {
  return (
    typeof value === 'string' &&
    (NATIVE_SIDECAR_ERROR_CODES as readonly string[]).includes(value)
  )
}

/** sidecar 客户端错误：`code` 可分支，`detail` 放 stderr 摘要等诊断信息。 */
export class NativeOcctSidecarError extends Error {
  readonly code: NativeSidecarErrorCode
  /** 诊断细节（stderr 末尾 / 原始协议错误），不保证存在。 */
  readonly detail: string | undefined

  constructor(code: NativeSidecarErrorCode, message: string, detail?: string) {
    super(message)
    this.name = 'NativeOcctSidecarError'
    this.code = code
    this.detail = detail
  }
}

/** 判断一个值是否是本客户端的错误（跨模块边界不依赖 instanceof）。 */
export function isNativeOcctSidecarError(
  value: unknown,
): value is NativeOcctSidecarError {
  if (value === null || typeof value !== 'object') return false
  const record = value as { code?: unknown; message?: unknown }
  return (
    typeof record.message === 'string' &&
    typeof record.code === 'string' &&
    (NATIVE_SIDECAR_ERROR_CODES as readonly string[]).includes(record.code)
  )
}
