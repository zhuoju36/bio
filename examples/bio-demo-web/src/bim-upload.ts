/**
 * 上传的 IFC 落地（BIM 查看工作台的 Web 打开 / 导入，M4 统一文件 IO；ADR-0083 P1-5 加固）。
 *
 * 为什么需要落盘：IFC 链接的会话、磁盘缓存、探测与后续懒重开都以**真实
 * 文件路径**为准（`IfcLinkRegistry` 按真实路径去重，`IfcViewerService.openPath`
 * 读文件，项目文档里也存的是路径）。浏览器的 `<input type=file>` 只能拿到
 * 字节，所以宿主在 IO 边界把字节内容寻址地存进数据目录，再把真实路径交给
 * 插件——插件侧不需要知道"上传"这件事。
 *
 * 内容寻址（`<sha256>.ifc`）让同一份文件无论上传时显示名如何都只存一份：
 * 原始显示名通过 `displayName` 元数据传递，不参与磁盘去重键，杜绝重复副本；
 * 同 hash 并发写入通过 in-flight 合并与 Windows `rename` 竞态兜底保证原子安全，
 * 并通过目录配额 LRU 与启动残留 `.tmp-*` 清理防止磁盘无限增长。
 */

import { createHash } from 'node:crypto'
import { access, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

/** 数据目录下的上传目录名（相对 `~/.bio` / `BIO_DATA_DIR`）。 */
export const IFC_UPLOAD_DIR = 'ifc-uploads'

/** 上传目录默认总字节配额（2 GiB，可通过 `BIO_IFC_UPLOADS_MAX_BYTES` 覆盖）。 */
export const DEFAULT_IFC_UPLOADS_MAX_BYTES = 2 * 1024 * 1024 * 1024

/** 同目录 + 同 sha256 的在途写入去重表（防 Windows 并发 rename EPERM/EBUSY）。 */
const inFlightUploads = new Map<string, Promise<{ readonly path: string; readonly created: boolean }>>()

/** 上传文件名的安全段：basename、去控制字符、保留扩展名并限长。 */
export function safeUploadBaseName(name: unknown, fallback = 'upload.ifc'): string {
  const raw = typeof name === 'string' ? name : ''
  // 只取 basename：上传来源的 name 是浏览器给的，不能借它写目录。
  const base = basename(raw.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f]/gu, '').trim()
  const text = base === '' ? fallback : base
  const MAX = 120
  if (text.length <= MAX) return text
  const dot = text.lastIndexOf('.')
  const ext = dot > 0 && text.length - dot <= 16 ? text.slice(dot) : ''
  return `${text.slice(0, MAX - ext.length)}${ext}`
}

export interface PersistedIfcUpload {
  /** 落盘后的绝对路径（交给 IFC 链接注册表）。 */
  readonly path: string
  /** 安全化后的原始显示文件名（不含目录，用作默认 `displayName`）。 */
  readonly name: string
  /** 本次调用是否新建了磁盘文件（false 表示复用了已有内容寻址文件）。 */
  readonly created: boolean
}

export interface PersistIfcUploadOptions {
  /** 服务端数据目录（与 `BIO_DATA_DIR` / `~/.bio` 同口径）。 */
  readonly dataDir: string
  /** 客户端上传的文件名（只取 basename，用作显示名）。 */
  readonly name: string
  /** 上传字节。 */
  readonly bytes: Uint8Array
  /** 上传目录总字节配额上限（缺省 2 GiB，传 0 或 Infinity 表示不限）。 */
  readonly maxDirBytes?: number
}

/** 清理上次异常退出遗留的 `.tmp-*` 临时文件（启动时调用，不抛出）。 */
export async function cleanupStaleIfcUploadTemps(dataDir: string): Promise<number> {
  const dir = join(dataDir, IFC_UPLOAD_DIR)
  let removed = 0
  try {
    const entries = await readdir(dir)
    for (const entry of entries) {
      if (!entry.includes('.tmp-')) continue
      await rm(join(dir, entry), { force: true }).catch(() => {})
      removed += 1
    }
  } catch {
    // 目录尚未创建或不可读时静默跳过
  }
  return removed
}

/** 按最久未修改（mtime）淘汰超配额的旧上传文件，保留刚写入的 `keepPath`。 */
async function enforceIfcUploadQuota(
  dir: string,
  maxDirBytes: number,
  keepPath: string,
): Promise<void> {
  if (!Number.isFinite(maxDirBytes) || maxDirBytes <= 0) return
  try {
    const names = await readdir(dir)
    const items: Array<{ readonly path: string; readonly size: number; readonly mtimeMs: number }> = []
    let total = 0
    for (const entry of names) {
      if (entry.includes('.tmp-')) continue
      const full = join(dir, entry)
      try {
        const info = await stat(full)
        if (!info.isFile()) continue
        total += info.size
        items.push({ path: full, size: info.size, mtimeMs: info.mtimeMs })
      } catch {
        // 并发删除的文件忽略
      }
    }
    if (total <= maxDirBytes) return
    items.sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const item of items) {
      if (total <= maxDirBytes) break
      if (item.path === keepPath) continue
      try {
        await rm(item.path, { force: true })
        total -= item.size
      } catch {
        // Windows 正在被 Worker 打开的文件跳过
      }
    }
  } catch {
    // 配额回收为尽力而为，不阻塞当前上传
  }
}

/**
 * 把上传的 IFC 写入 `dataDir/ifc-uploads/<sha256>.ifc`，返回真实路径与安全显示名。
 *
 * 同内容不同显示名 → 共享同一磁盘 blob（`created: false`）；
 * 写入使用 `flag: 'wx'` 临时文件 + `rename` 原子落盘，失败时一定清理临时文件。
 */
export async function persistUploadedIfc(
  options: PersistIfcUploadOptions,
): Promise<PersistedIfcUpload> {
  const dir = join(options.dataDir, IFC_UPLOAD_DIR)
  await mkdir(dir, { recursive: true })
  const sha256 = createHash('sha256').update(options.bytes).digest('hex')
  const name = safeUploadBaseName(options.name)
  const target = join(dir, `${sha256}.ifc`)
  const key = target

  const existingTask = inFlightUploads.get(key)
  if (existingTask !== undefined) {
    const result = await existingTask
    return { path: result.path, name, created: false }
  }

  const maxDirBytes =
    options.maxDirBytes ??
    (() => {
      const envRaw = Number(process.env['BIO_IFC_UPLOADS_MAX_BYTES'])
      return Number.isFinite(envRaw) && envRaw > 0 ? envRaw : DEFAULT_IFC_UPLOADS_MAX_BYTES
    })()

  const task = (async (): Promise<{ readonly path: string; readonly created: boolean }> => {
    try {
      await access(target)
      return { path: target, created: false }
    } catch {
      // 目标尚不存在：写入临时文件再原子 rename。
    }

    const tmp = `${target}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`
    try {
      await writeFile(tmp, options.bytes, { flag: 'wx', mode: 0o600 })
      try {
        await rename(tmp, target)
      } catch (renameError) {
        // Windows 上目标刚被并发进程创建或占用时，若目标已可读则复用目标并清理临时文件。
        try {
          await access(target)
          await rm(tmp, { force: true }).catch(() => {})
          return { path: target, created: false }
        } catch {
          throw renameError
        }
      }
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {})
      throw error
    }

    await enforceIfcUploadQuota(dir, maxDirBytes, target)
    return { path: target, created: true }
  })()

  inFlightUploads.set(key, task)
  try {
    const result = await task
    return { path: result.path, name, created: result.created }
  } finally {
    if (inFlightUploads.get(key) === task) {
      inFlightUploads.delete(key)
    }
  }
}
