/**
 * 允许 BiO 主窗口使用麦克风录音；其余权限保留 Electron 的默认策略。
 *
 * 与 DSH 桌面端相同的原则：只放行主窗口、主 frame、同源的 audio 请求；
 * macOS 上先确认/请求系统麦克风授权。这样语音输入可用，同时不会让任意
 * iframe 或页面拿到媒体权限。
 */

export interface PermissionCheckDetails {
  readonly isMainFrame?: boolean
  readonly mediaType?: string
}

export interface PermissionRequestDetails {
  readonly isMainFrame?: boolean
  readonly requestingUrl?: string
  readonly mediaTypes?: readonly string[]
}

export type PermissionCheckHandler = (
  webContents: unknown,
  permission: string,
  requestingOrigin: string,
  details: PermissionCheckDetails,
) => boolean

export type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
  details: PermissionRequestDetails,
) => void

/** 只需要这两个 Electron session 方法；便于在 Node 单测里用替身。 */
export interface MicrophoneSessionLike {
  setPermissionCheckHandler(handler: PermissionCheckHandler): void
  setPermissionRequestHandler(handler: PermissionRequestHandler): void
}

export interface MicrophonePermissionOptions {
  /** 当前主窗口的 webContents；没有窗口时返回 undefined。 */
  readonly primary: () => unknown
  /** 主窗口的 origin，例如 `http://127.0.0.1:5199`。 */
  readonly appOrigin: string
  readonly platform?: NodeJS.Platform
  readonly getMediaAccessStatus?: (mediaType: 'microphone') => string
  readonly askForMediaAccess?: (mediaType: 'microphone') => Promise<boolean>
}

function originOf(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined
  try {
    return new URL(raw).origin
  } catch {
    return undefined
  }
}

function normalizedOrigin(appOrigin: string): string | undefined {
  return originOf(appOrigin)
}

/**
 * 安装麦克风权限处理器。
 *
 * - `check`：只在主窗口、主 frame、同源、audio 时返回 true；macOS 还必须已授权；
 * - `request`：同样的约束，macOS 上通过 `askForMediaAccess` 弹系统授权；
 * - 非 `media` 权限直接交还 Electron 默认行为（返回 true / callback(true)）。
 */
export function installMicrophonePermissions(
  session: MicrophoneSessionLike,
  options: MicrophonePermissionOptions,
): void {
  const appOrigin = normalizedOrigin(options.appOrigin)
  const platform = options.platform ?? process.platform
  const checkAllowed = (
    contents: unknown,
    permission: string,
    requestingOrigin: string,
    details: PermissionCheckDetails,
  ): boolean => {
    if (permission !== 'media') return true
    if (appOrigin === undefined) return false
    if (contents === null || contents === undefined || contents !== options.primary()) return false
    if (details.isMainFrame !== true) return false
    if (details.mediaType !== 'audio') return false
    if (originOf(requestingOrigin) !== appOrigin) return false
    if (platform === 'darwin' && options.getMediaAccessStatus?.('microphone') !== 'granted') {
      return false
    }
    return true
  }

  session.setPermissionCheckHandler(checkAllowed)
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'media') {
      callback(true)
      return
    }
    const mediaTypes = details.mediaTypes
    const allowed =
      appOrigin !== undefined &&
      contents !== null &&
      contents !== undefined &&
      contents === options.primary() &&
      details.isMainFrame === true &&
      originOf(details.requestingUrl) === appOrigin &&
      Array.isArray(mediaTypes) &&
      mediaTypes.length === 1 &&
      mediaTypes[0] === 'audio'
    if (!allowed) {
      callback(false)
      return
    }
    if (platform !== 'darwin') {
      callback(true)
      return
    }
    const ask = options.askForMediaAccess
    if (typeof ask !== 'function') {
      callback(false)
      return
    }
    void ask('microphone').then(
      (granted) => callback(granted === true),
      () => callback(false),
    )
  })
}
