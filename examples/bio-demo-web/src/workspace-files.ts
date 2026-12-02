/**
 * 工作区目录的**只读**列举。
 *
 * 这个模块是文件管理器面板的唯一数据来源，刻意不含 HTTP 帧：路由只负责
 * 取 `?path=`、调用这里、把结果/异常翻译成状态码。把安全判定放在纯函数里，
 * 才能用 mkdtemp 造真实目录树来测（符号链接逃逸、`..`、空字节都不是
 * "读代码时看起来对"，而是必须跑出来的用例）。
 *
 * ## 路径口径
 *
 * `path` 是**相对 POSIX 路径**，空串表示根目录。拒绝绝对路径、空字节与
 * 任何规范化后仍以 `..` 开头的路径；通过后还要用 `realpath` 比较目标与根的
 * 真实位置——符号链接可以把 `root/link` 解析到 root 之外，纯字符串前缀
 * 判断挡不住。
 *
 * ## 只读
 *
 * 本模块只有 `readdir` / `realpath` / `lstat`。没有写入、删除、重命名、
 * 上传、下载的入口；目录项也不跟随符号链接（`kind` 用 `readdir` 的 dirent
 * 判定），因此界面不会通过一个软链接把 root 之外的元数据展示出来。
 *
 * ## 500 项上限
 *
 * `node_modules` 这类目录的真实内容就是真实内容，不做特殊隐藏；规模由
 * 单目录 500 项的硬上限与界面懒加载控制。超过时返回前 500 项并置
 * `truncated: true`，不抛错——目录能读、只是没全列，界面必须如实说明。
 */

import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, posix, relative, resolve } from 'node:path'

/** 单目录最多返回的条目数（超出置 `truncated`，不抛错）。 */
export const WORKSPACE_FILES_MAX_ENTRIES = 500

/** 目录项的粗分类：界面据此决定"能否展开"。 */
export type WorkspaceEntryKind = 'dir' | 'file' | 'other'

/** 一个目录项。`size` / `mtimeMs` 来自 `lstat`（不跟随符号链接）。 */
export interface WorkspaceEntry {
  readonly name: string
  readonly kind: WorkspaceEntryKind
  readonly size: number
  readonly mtimeMs: number
}

/** 一次列举的结果。`root` 是绝对路径，原样给界面显示。 */
export interface WorkspaceDirectoryListing {
  readonly root: string
  /** 规范化后的相对 POSIX 路径；根目录是空串。 */
  readonly path: string
  readonly entries: readonly WorkspaceEntry[]
  readonly truncated: boolean
}

/** 对外可读的错误码；路由按 `status` 映射状态码。 */
export type WorkspaceFilesErrorCode =
  | 'workspace-path-outside'
  | 'workspace-not-directory'
  | 'workspace-read-failed'

/** 列举失败。`message` 是给人看的中文原因（界面会显示在错误态里）。 */
export class WorkspaceFilesError extends Error {
  readonly code: WorkspaceFilesErrorCode
  readonly status: number

  constructor(code: WorkspaceFilesErrorCode, message: string, status: number) {
    super(message)
    this.name = 'WorkspaceFilesError'
    this.code = code
    this.status = status
  }
}

/** 条目排序权重：目录在前，再文件，最后其它（未知类型）。 */
const KIND_RANK: Readonly<Record<WorkspaceEntryKind, number>> = {
  dir: 0,
  file: 1,
  other: 2,
}

/**
 * 把用户给的 `path` 规范成安全的相对 POSIX 路径。
 *
 * 只做**词法**判定；是否真的落在 root 内由 `realpath` 再确认一次。两层都要，
 * 因为第二层挡符号链接，第一层挡"目标不存在但路径本身就越界"（那种情况
 * `realpath` 只会报 ENOENT，错误码会误导成"读失败"）。
 */
function normalizeRequestedPath(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new WorkspaceFilesError(
      'workspace-path-outside',
      '路径必须是字符串形式的相对 POSIX 路径。',
      400,
    )
  }
  if (raw.includes('\0')) {
    throw new WorkspaceFilesError('workspace-path-outside', '路径包含空字节，已拒绝。', 400)
  }
  if (raw === '') return ''
  if (isAbsolute(raw)) {
    throw new WorkspaceFilesError(
      'workspace-path-outside',
      `只接受相对路径，拒绝绝对路径：${raw}`,
      400,
    )
  }
  const normalized = posix.normalize(raw)
  // `posix.normalize` 保留前导 `/`；先判绝对再判逃逸，错误原因才准确。
  if (isAbsolute(normalized)) {
    throw new WorkspaceFilesError(
      'workspace-path-outside',
      `只接受相对路径，拒绝绝对路径：${raw}`,
      400,
    )
  }
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new WorkspaceFilesError(
      'workspace-path-outside',
      `路径逃出工作区根目录：${raw}`,
      400,
    )
  }
  return normalized === '.' ? '' : normalized.replace(/\/+$/, '')
}

/** 目标是否真的在（**已 realpath** 的）根目录之内（精确路径段判定，不误拒 `..foo` 合法文件名）。 */
function isInsideRoot(realRoot: string, realTarget: string): boolean {
  const rest = relative(realRoot, realTarget)
  return (
    rest === '' ||
    (rest !== '..' && !rest.startsWith('../') && !rest.startsWith('..\\') && !isAbsolute(rest))
  )
}

/** `node` 的 errno → 可读原因；不是已知 errno 时保留原始 message。 */
function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function readFailure(label: string, error: unknown): WorkspaceFilesError {
  const code = errnoCode(error)
  if (code === 'ENOENT') {
    return new WorkspaceFilesError(
      'workspace-read-failed',
      `目录不存在：${label}`,
      404,
    )
  }
  if (code === 'ENOTDIR') {
    return new WorkspaceFilesError(
      'workspace-not-directory',
      `不是目录：${label}`,
      404,
    )
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new WorkspaceFilesError(
      'workspace-read-failed',
      `无法读取目录（权限不足）：${label}`,
      404,
    )
  }
  const detail = error instanceof Error ? error.message : String(error)
  return new WorkspaceFilesError(
    'workspace-read-failed',
    `无法读取目录：${label}（${detail}）`,
    404,
  )
}

/**
 * 列一个目录（只读）。
 *
 * @param options.root 工作区根目录（绝对或相对当前工作目录）。
 * @param options.path 相对 POSIX 路径，空串/缺省表示根目录。
 */
export async function listWorkspaceDirectory(options: {
  readonly root: string
  readonly path?: string
}): Promise<WorkspaceDirectoryListing> {
  const rootAbsolute = resolve(options.root)
  const requested = normalizeRequestedPath(options.path ?? '')

  let realRoot: string
  try {
    realRoot = await realpath(rootAbsolute)
  } catch (error) {
    throw readFailure(rootAbsolute, error)
  }

  const target = requested === '' ? rootAbsolute : resolve(rootAbsolute, requested)

  let realTarget: string
  try {
    realTarget = await realpath(target)
  } catch (error) {
    throw readFailure(requested === '' ? '.' : requested, error)
  }

  // 在 root 内（含 root 本身）。realpath 之后还越界只可能是符号链接。
  if (!isInsideRoot(realRoot, realTarget)) {
    throw new WorkspaceFilesError(
      'workspace-path-outside',
      `路径经符号链接逃出工作区根目录：${requested}`,
      400,
    )
  }

  let targetIsDirectory = false
  try {
    targetIsDirectory = (await lstat(realTarget)).isDirectory()
  } catch (error) {
    throw readFailure(requested === '' ? '.' : requested, error)
  }
  if (!targetIsDirectory) {
    throw new WorkspaceFilesError(
      'workspace-not-directory',
      `不是目录：${requested}（只有文件夹可以展开）`,
      404,
    )
  }

  let dirents
  try {
    dirents = await readdir(realTarget, { withFileTypes: true })
  } catch (error) {
    throw readFailure(requested === '' ? '.' : requested, error)
  }

  const entries: WorkspaceEntry[] = []
  for (const dirent of dirents) {
    // 符号链接不跟随：kind 记 other，界面不会把它当文件夹展开，
    // 也就不会通过软链接把 root 外的目录列出来。
    const kind: WorkspaceEntryKind = dirent.isDirectory()
      ? 'dir'
      : dirent.isFile()
        ? 'file'
        : 'other'
    let size = 0
    let mtimeMs = 0
    try {
      const stats = await lstat(resolve(realTarget, dirent.name))
      size = stats.size
      mtimeMs = stats.mtimeMs
    } catch {
      // 列举期间被删除 / 无权限：仍列出名字（用户能看到它存在过），
      // 大小与时间给 0，而不是让整个目录因为一项失败而不可读。
    }
    entries.push({ name: dirent.name, kind, size, mtimeMs })
  }

  // 排序必须在截断之前：否则返回的是 readdir 的偶然顺序，而不是"前 500 项"。
  entries.sort((left, right) => {
    const rank = KIND_RANK[left.kind] - KIND_RANK[right.kind]
    if (rank !== 0) return rank
    // 不依赖 locale：`<` 是稳定且跨机器一致的码位比较。
    if (left.name < right.name) return -1
    if (left.name > right.name) return 1
    return 0
  })

  const truncated = entries.length > WORKSPACE_FILES_MAX_ENTRIES
  return {
    root: rootAbsolute,
    path: requested,
    entries: truncated ? entries.slice(0, WORKSPACE_FILES_MAX_ENTRIES) : entries,
    truncated,
  }
}
