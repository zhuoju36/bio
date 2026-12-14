/**
 * 桌面壳原生文件对话框的**纯参数构造**（M3）。
 *
 * Electron 的主进程代码在 `main.ts`；这里只负责把渲染进程传进来的请求
 * 归一化成可交给 `dialog.showOpenDialog / showSaveDialog` 的选项，便于在
 * 没有 Electron 的 node --test 里验证：
 *
 * - accept 支持 `.json,.dxf` / `*.json` / MIME（`application/json`）；
 * - 保存建议名只取最后一段并去掉控制字符（不能借 `suggestedName` 指定目录）；
 * - 所有字段都有长度上限，renderer 传来的畸形值不会原样落进原生对话框。
 */

export const FILE_DIALOG_CHANNELS = {
  open: 'bio:file-dialog:open',
  save: 'bio:file-dialog:save',
  openDirectory: 'bio:file-dialog:open-directory',
} as const

export interface FileDialogFilter {
  readonly name: string
  readonly extensions: readonly string[]
}

export interface OpenDialogOptions {
  readonly title: string
  readonly properties: readonly ['openFile']
  readonly filters?: readonly FileDialogFilter[]
  readonly defaultPath?: string
}

export interface OpenDirectoryDialogOptions {
  readonly title: string
  readonly properties: readonly ['openDirectory', 'createDirectory']
  readonly defaultPath?: string
}

export interface SaveDialogOptions {
  readonly title: string
  readonly properties: readonly ['createDirectory', 'showOverwriteConfirmation']
  readonly filters?: readonly FileDialogFilter[]
  readonly defaultPath: string
}

/** 常见 MIME → 默认扩展名（只在建议名没有扩展名时兜底）。 */
const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'application/json': 'json',
  'text/json': 'json',
  'text/csv': 'csv',
  'text/plain': 'txt',
  'application/dxf': 'dxf',
  'image/vnd.dxf': 'dxf',
  'image/svg+xml': 'svg',
  'model/stl': 'stl',
  'application/octet-stream': 'bin',
}

const EXTENSION_RE = /^[A-Za-z0-9][A-Za-z0-9_+-]*$/u
const DEFAULT_OPEN_TITLE = '选择文件'
const DEFAULT_SAVE_TITLE = '保存文件'
const DEFAULT_DIRECTORY_TITLE = '选择工作区目录'
const DEFAULT_SAVE_NAME = 'export.bin'
const MAX_TITLE_LENGTH = 200
const MAX_NAME_LENGTH = 255

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  // 去掉控制字符（含 NUL）；原生对话框标题/文件名不需要它们。
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLength)
}

/** 只取最后一段（同时按 POSIX / Windows 分隔符切），保留扩展名。 */
export function baseNameOf(value: unknown): string {
  const text = cleanText(value, 4096)
  if (text === '') return ''
  const parts = text.split(/[\\/]+/u).filter((part) => part !== '')
  return parts.length === 0 ? '' : parts[parts.length - 1]!
}

/** `file.bio.json` → `json`；没有点 / 点结尾 → 空串。 */
export function extensionOfName(name: string): string {
  const index = name.lastIndexOf('.')
  if (index <= 0 || index === name.length - 1) return ''
  return name.slice(index + 1).toLowerCase()
}

/**
 * 把 `accept` / MIME 归一化成 Electron filter 的 extensions（不含点）。
 *
 * 解析不了的 token 直接忽略（宁可不给过滤器，也不把畸形字符串交给原生
 * 对话框）。`*` 表示"所有文件"→ 返回 `undefined`（Electron 的省略
 * 语义）。多个来源去重并保持出现顺序。
 */
export function acceptExtensions(accept: unknown, mime?: unknown): string[] {
  const tokens: string[] = []
  const collect = (value: unknown) => {
    if (typeof value === 'string') {
      for (const part of value.split(/[,;]+/u)) tokens.push(part.trim())
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') {
          for (const part of item.split(/[,;]+/u)) tokens.push(part.trim())
        }
      }
    }
  }
  collect(accept)
  collect(mime)

  const out: string[] = []
  const seen = new Set<string>()
  const add = (raw: string) => {
    const cleaned = raw.trim().replace(/^\*?\./u, '').toLowerCase()
    if (cleaned === '' || !EXTENSION_RE.test(cleaned) || seen.has(cleaned)) return
    seen.add(cleaned)
    out.push(cleaned)
  }
  for (const token of tokens) {
    if (token === '' || token === '*' || token === '*/*') continue
    if (token.includes('/')) {
      const mapped = MIME_EXTENSIONS[token.toLowerCase()]
      if (mapped !== undefined) add(mapped)
      continue
    }
    if (token.startsWith('.') || token.startsWith('*.')) add(token)
  }
  return out
}

function filtersOf(extensions: readonly string[]): readonly FileDialogFilter[] | undefined {
  return extensions.length === 0
    ? undefined
    : [{ name: '支持的文件', extensions: [...extensions] }]
}

/** 打开文件对话框选项（`null` 表示用户取消由 IPC 层转换）。 */
export function buildOpenDialogOptions(raw: unknown): OpenDialogOptions {
  const request =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const title = cleanText(request['title'], MAX_TITLE_LENGTH) || DEFAULT_OPEN_TITLE
  const extensions = acceptExtensions(request['accept'])
  const defaultPath = cleanText(request['defaultPath'], 4096)
  const filters = filtersOf(extensions)
  return {
    title,
    properties: ['openFile'],
    ...(filters === undefined ? {} : { filters }),
    ...(defaultPath === '' ? {} : { defaultPath }),
  }
}

/** 打开目录对话框选项（工作区目录入口）。 */
export function buildOpenDirectoryDialogOptions(raw: unknown): OpenDirectoryDialogOptions {
  const request =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const title = cleanText(request['title'], MAX_TITLE_LENGTH) || DEFAULT_DIRECTORY_TITLE
  const defaultPath = cleanText(request['defaultPath'], 4096)
  return {
    title,
    properties: ['openDirectory', 'createDirectory'],
    ...(defaultPath === '' ? {} : { defaultPath }),
  }
}

/**
 * 保存对话框选项。
 *
 * `suggestedName` 只留最后一段：renderer 不能通过 `../x` 把保存框默认目录
 * 指到别处；MIME 只在建议名没有扩展名时补一个。
 */
export function buildSaveDialogOptions(raw: unknown): SaveDialogOptions {
  const request =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const title = cleanText(request['title'], MAX_TITLE_LENGTH) || DEFAULT_SAVE_TITLE
  const baseName = baseNameOf(request['suggestedName'])
  const hasExplicitName = baseName !== ''
  let name = baseName === '' ? DEFAULT_SAVE_NAME : baseName.slice(0, MAX_NAME_LENGTH)
  if (extensionOfName(name) === '') {
    const fallback = acceptExtensions('', request['mime'])[0]
    if (fallback !== undefined) name = `${name}.${fallback}`
  }
  const extensions = acceptExtensions('', request['mime'])
  const nameExtension = extensionOfName(name)
  if (
    hasExplicitName &&
    nameExtension !== '' &&
    !extensions.includes(nameExtension)
  ) {
    extensions.push(nameExtension)
  }
  const filters = filtersOf(extensions)
  return {
    title,
    properties: ['createDirectory', 'showOverwriteConfirmation'],
    defaultPath: name,
    ...(filters === undefined ? {} : { filters }),
  }
}
