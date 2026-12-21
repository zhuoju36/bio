/** 语音识别失败的分类；`status` 直接作为 HTTP 路由的响应码。 */
export type SpeechErrorCode =
  | 'not-configured'
  | 'cancelled'
  | 'invalid-audio'
  | 'auth-failed'
  | 'quota-exceeded'
  | 'rate-limited'
  | 'timeout'
  | 'unavailable'
  | 'invalid-response'

/**
 * 语音识别可预期的失败。
 *
 * 只携带可展示的原因；不携带录音内容、API Key 或上游原始响应正文。
 * `status` 供宿主路由直接映射 HTTP 状态码，避免每个调用方重新分类。
 */
export class SpeechError extends Error {
  readonly code: SpeechErrorCode
  readonly status: number

  constructor(code: SpeechErrorCode, status: number, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SpeechError'
    this.code = code
    this.status = status
  }
}
