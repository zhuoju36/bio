/**
 * 上传的 IFC 落地（BIM 查看套件的 Web 打开 / 导入，M4 统一文件 IO）。
 *
 * 为什么需要落盘：IFC 链接的会话、磁盘缓存、探测与后续懒重开都以**真实
 * 文件路径**为准（`IfcLinkRegistry` 按绝对路径去重，`IfcViewerService.openPath`
 * 读文件，项目文档里也存的是路径）。浏览器的 `<input type=file>` 只能拿到
 * 字节，所以宿主在 IO 边界把字节内容寻址地存进数据目录，再把真实路径交给
 * 插件——插件侧不需要知道"上传"这件事。
 *
 * 内容寻址（`<sha256>-<安全文件名>`）让同一份文件重复上传得到同一个路径：
 * 链接注册表按路径幂等，用户重复导入同一 IFC 不会在数据目录里堆多份。
 */

import { createHash } from 'node:crypto'
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

/** 数据目录下的上传目录名（相对 `~/.bio` / `BIO_DATA_DIR`）。 */
export const IFC_UPLOAD_DIR = 'ifc-uploads'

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
  /** 安全化后的文件名（不含目录）。 */
  readonly name: string
}

export interface PersistIfcUploadOptions {
  /** 服务端数据目录（与 `BIO_DATA_DIR` / `~/.bio` 同口径）。 */
  readonly dataDir: string
  /** 客户端上传的文件名（只取 basename）。 */
  readonly name: string
  /** 上传字节。 */
  readonly bytes: Uint8Array
}

/**
 * 把上传的 IFC 写入 `dataDir/ifc-uploads/`，返回真实路径。
 *
 * 同名同内容 → 同一路径（幂等）；写入用同目录临时文件 + `rename` 原子替换，
 * 失败不会留下半截图（临时文件会被清理）。
 */
export async function persistUploadedIfc(
  options: PersistIfcUploadOptions,
): Promise<PersistedIfcUpload> {
  const dir = join(options.dataDir, IFC_UPLOAD_DIR)
  await mkdir(dir, { recursive: true })
  const sha256 = createHash('sha256').update(options.bytes).digest('hex')
  const name = safeUploadBaseName(options.name)
  const target = join(dir, `${sha256}-${name}`)
  try {
    // 内容哈希已写进文件名：路径存在就等价于同一份内容，直接复用。
    await access(target)
    return { path: target, name }
  } catch {
    // 还没有这份内容：继续写入。
  }
  const tmp = `${target}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`
  await writeFile(tmp, options.bytes, { mode: 0o600 })
  try {
    await rename(tmp, target)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
  return { path: target, name }
}
