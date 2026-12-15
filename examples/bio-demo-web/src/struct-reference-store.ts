/**
 * **结构参照的持久化与 HTTP 请求逻辑**（workspace 作用域）。
 *
 * 参照是结构项目里的只读显示层，不属于结构模型：
 *
 *  - **不写 `project.json`**、不改结构文档版本、不参与派生 / 求解 / inputHash；
 *  - 磁盘项目（`fs:` 或 `<rootId>:<relPath>`）的清单放在项目目录的
 *    `references.json` sidecar 里，绑定文件放在 `references-files/` 下；
 *  - 内存工作台（夹具等非磁盘 id）只保留**会话级**参照，响应里明确给出
 *    `persistent:false`，不假装持久化。
 *
 * ## 文件来源
 *
 * 链接模式（`link`）保存外部文件的绝对路径，导入时经 `readFileSource`
 * 的允许根校验，后续读取 / 重解析也每次都过同一层校验（允许根变了不会
 * 绕过边界）。绑定模式（`bind`）把字节复制到项目目录并保存相对路径。
 * 上传 / 本机路径双模沿用 `file-source.ts`，不另写一套安全规则。
 *
 * ## 原子性
 *
 * sidecar 用「同目录临时文件 + rename」原子替换；绑定文件也用临时文件 +
 * rename。同一 workspace 的读改写（导入 / 改显隐 / 删除）在进程内排队，
 * 避免两个并发请求各自读到旧清单再写回导致丢一条。写失败必须明确返回
 * （不会静默当成成功）。
 *
 * ## 解析
 *
 * 解析器与单位换算复用 `struct-axes-import.ts` 的导出（同一套 draft-rs
 * wasm / sidecar 探测）；几何转换在 `struct-reference-geometry.ts`。本模块
 * 只负责文件读取 / 清单 / 变换选项 / 错误帧。
 */

import { randomUUID, randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, isAbsolute, join, posix, relative, resolve } from 'node:path'

import type { DraftDocument } from '@building-in-one/bio-draft'

import { readFileSource, checkLocalFilePath } from './file-source.ts'
import type { FileCapabilities } from './file-source.ts'
import {
  MAX_AXES_IMPORT_ENTITIES,
  parseAxesDrawing,
  resolveAxesDrawingParser,
  unitScaleFromInsunits,
} from './struct-axes-import.ts'
import type { AxesDrawingParser } from './struct-axes-import.ts'
import {
  DEFAULT_REFERENCE_COLOR,
  MAX_REFERENCE_SEGMENTS,
  ReferenceGeometryError,
  buildReferenceGeometry,
} from './struct-reference-geometry.ts'
import type {
  ReferenceGeometryResult,
  ReferenceGeometrySkipped,
  ReferenceLayerGeometry,
  ReferenceTransform,
} from './struct-reference-geometry.ts'
import { PROJECT_FILE_NAME, WorkspaceProjectError } from './workspace-projects.ts'
import { WorkspaceRootError } from './workspace-roots.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'

/* ─────────────────────────── 端点 / 持久化常量 ─────────────────────────── */

/** 参照清单端点（GET 列表；PATCH / DELETE 走 `/api/struct/references/:id`）。 */
export const REFERENCES_ENDPOINT = '/api/struct/references'

/** 参照几何端点（GET；按图层合并的线段）。 */
export const REFERENCES_GEOMETRY_ENDPOINT = '/api/struct/references/geometry'

/** 导入端点（POST；body 是 `{ source, mode, options? }` JSON）。 */
export const REFERENCES_IMPORT_ENDPOINT = '/api/struct/references/import'

/** 项目目录里的参照清单文件名（不写 `project.json`）。 */
export const REFERENCES_SIDECAR_FILE_NAME = 'references.json'

/** 项目目录里的绑定文件目录。 */
export const REFERENCES_FILES_DIR = 'references-files'

/** sidecar 版本（结构变化时递增；读到别的版本明确报错）。 */
export const REFERENCES_SIDECAR_VERSION = 1

/** 单个参照文件的上限（200 MB，与轴线导入同口径）。 */
export const MAX_REFERENCE_BYTES = 200 * 1024 * 1024

/** 参照显示名最大长度（按 Unicode 码点）。 */
export const REFERENCE_NAME_MAX_LENGTH = 200

/** 文件来源与格式。 */
export type ReferenceFormat = 'dxf' | 'dwg'
export type ReferenceMode = 'link' | 'bind'

/** 解析后的参照显示几何（HTTP 响应里的形状）。 */
export interface ReferenceGeometryItem {
  readonly id: string
  readonly name: string
  readonly format: ReferenceFormat
  readonly visible: boolean
  readonly color: string
  /** `ok` = 有几何；`hidden` = 隐藏（未解析）；`error` = 缺文件 / 解析失败等。 */
  readonly status: 'ok' | 'hidden' | 'error'
  readonly code?: string
  readonly message?: string
  readonly hints?: readonly string[]
  readonly layers: readonly ReferenceLayerGeometry[]
  readonly segmentCount: number
  readonly skipped: ReferenceGeometrySkipped
  readonly warnings: readonly string[]
}

/* ─────────────────────────── 清单记录 ─────────────────────────── */

/** 参照文件来源：链接保存绝对路径，绑定保存项目内相对路径。 */
export interface ReferenceSource {
  readonly mode: ReferenceMode
  readonly path: string
}

/** 一条参照的持久化记录（sidecar 原文；不进入结构文档）。 */
export interface ReferenceRecord {
  readonly id: string
  readonly name: string
  readonly format: ReferenceFormat
  readonly source: ReferenceSource
  readonly visible: boolean
  readonly color: string
  readonly transform: ReferenceTransform
  readonly createdAt: string
}

/** 列表里的参照（记录 + 当前文件状态）。 */
export interface ReferenceListItem extends ReferenceRecord {
  /** 是否持久化（磁盘项目 true；内存工作台 false）。 */
  readonly persisted: boolean
  /** 文件当前是否可读。 */
  readonly exists: boolean
  /** 不可读原因（缺失 / 越界 / 权限等）。 */
  readonly missingReason?: string
}

/* ─────────────────────────── 会话级存储（内存工作台） ─────────────────────────── */

/** 内存工作台的参照会话存储（仅本进程；不写盘）。 */
export interface ReferenceSessionStore {
  readonly list: (workspace: string) => ReferenceRecord[]
  readonly replace: (workspace: string, records: readonly ReferenceRecord[]) => void
  readonly saveFile: (workspace: string, id: string, bytes: Uint8Array) => void
  readonly readFile: (workspace: string, id: string) => Uint8Array | undefined
  readonly deleteFile: (workspace: string, id: string) => void
}

/** 创建一份隔离的会话存储（生产一个进程一份；测试每例一份）。 */
export function createReferenceSessionStore(): ReferenceSessionStore {
  const records = new Map<string, ReferenceRecord[]>()
  const files = new Map<string, Uint8Array>()
  const fileKey = (workspace: string, id: string): string => `${workspace}\u0000${id}`
  return {
    list: (workspace) => [...(records.get(workspace) ?? [])],
    replace: (workspace, next) => {
      records.set(workspace, [...next])
    },
    saveFile: (workspace, id, bytes) => {
      files.set(fileKey(workspace, id), bytes)
    },
    readFile: (workspace, id) => files.get(fileKey(workspace, id)),
    deleteFile: (workspace, id) => {
      files.delete(fileKey(workspace, id))
    },
  }
}

/* ─────────────────────────── 错误 / 请求上下文 ─────────────────────────── */

/** 可预期失败（workspace / sidecar / 绑定文件 / 参数）；HTTP 层按 status 映射。 */
export class StructReferenceError extends Error {
  readonly code: string
  readonly status: number
  readonly field: string | undefined

  constructor(code: string, message: string, status: number, field?: string) {
    super(message)
    this.name = 'StructReferenceError'
    this.code = code
    this.status = status
    this.field = field
  }
}

/** 服务端请求上下文：注入访问面、能力、会话与解析器（测试用）。 */
export interface ReferenceRequestContext {
  /** 磁盘项目访问面；缺省 / 非磁盘项目时按内存工作台处理。 */
  readonly access?: WorkspaceProjectResolver
  readonly capabilities: FileCapabilities
  /** 内存工作台使用的会话存储（磁盘项目不读写它）。 */
  readonly session: ReferenceSessionStore
  /** 测试注入的解析器（只用于与其 format 相符的参照）。 */
  readonly parser?: AxesDrawingParser
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly now?: () => string
  readonly idFactory?: () => string
}

export interface ReferenceIssue {
  readonly code: string
  readonly message: string
  readonly field: string
}

export interface ReferenceFailureBody {
  readonly ok: false
  readonly error: ReferenceIssue
  readonly hints?: readonly string[]
  readonly issues?: readonly ReferenceIssue[]
  readonly warnings?: readonly string[]
}

export interface ReferenceListSuccessBody {
  readonly ok: true
  readonly workspace: string
  readonly persistent: boolean
  readonly sidecar?: string
  readonly references: readonly ReferenceListItem[]
}

export interface ReferenceImportSuccessBody {
  readonly ok: true
  readonly workspace: string
  readonly persistent: boolean
  readonly reference: ReferenceListItem
  readonly warnings: readonly string[]
  readonly segmentCount: number
  readonly layerCount: number
  readonly skipped: ReferenceGeometrySkipped
  readonly sidecar?: string
}

export interface ReferenceUpdateSuccessBody {
  readonly ok: true
  readonly workspace: string
  readonly persistent: boolean
  readonly reference: ReferenceListItem
}

export interface ReferenceDeleteSuccessBody {
  readonly ok: true
  readonly workspace: string
  readonly persistent: boolean
  readonly id: string
  readonly removed: true
  readonly warnings?: readonly string[]
}

export interface ReferenceGeometrySuccessBody {
  readonly ok: true
  readonly workspace: string
  readonly persistent: boolean
  readonly references: readonly ReferenceGeometryItem[]
}

export type ReferenceResponse<T> = { readonly status: number; readonly body: T | ReferenceFailureBody }

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function failure(
  status: number,
  code: string,
  message: string,
  field: string,
  extra: {
    readonly hints?: readonly string[]
    readonly issues?: readonly ReferenceIssue[]
    readonly warnings?: readonly string[]
  } = {},
): ReferenceResponse<never> {
  return {
    status,
    body: {
      ok: false,
      error: { code, message, field },
      ...(extra.hints === undefined ? {} : { hints: extra.hints }),
      ...(extra.issues === undefined || extra.issues.length === 0 ? {} : { issues: extra.issues }),
      ...(extra.warnings === undefined || extra.warnings.length === 0
        ? {}
        : { warnings: extra.warnings }),
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function baseNameOfPath(path: string): string {
  const parts = String(path).split(/[\\/]+/u).filter((part) => part !== '')
  return parts.length === 0 ? '' : parts[parts.length - 1]!
}

function formatOfName(name: string): ReferenceFormat | null {
  const extension = extname(name).toLowerCase()
  if (extension === '.dxf') return 'dxf'
  if (extension === '.dwg') return 'dwg'
  return null
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/u.test(value)
}

/** 路径 `candidate` 是否在 `parent` 内（含 parent 本身；精确路径段判定）。 */
function isInside(parent: string, candidate: string): boolean {
  const rest = relative(parent, candidate)
  return (
    rest === '' ||
    (rest !== '..' && !rest.startsWith('../') && !rest.startsWith('..\\') && !isAbsolute(rest))
  )
}

/* ─────────────────────────── workspace / sidecar ─────────────────────────── */

interface DiskWorkspace {
  readonly kind: 'disk'
  readonly dir: string
  readonly workspace: string
}

interface MemoryWorkspace {
  readonly kind: 'memory'
  readonly workspace: string
}

type ResolvedWorkspace = DiskWorkspace | MemoryWorkspace

function resolveWorkspace(ctx: ReferenceRequestContext, workspace: string): ResolvedWorkspace {
  const access = ctx.access
  if (access === undefined || !access.isProjectId(workspace)) {
    return { kind: 'memory', workspace }
  }
  let located
  try {
    located = access.locate(workspace)
  } catch (error) {
    if (error instanceof WorkspaceProjectError || error instanceof WorkspaceRootError) {
      throw new StructReferenceError(error.code, error.message, error.status, error.field)
    }
    throw error
  }
  let realRoot: string
  try {
    realRoot = realpathSync(located.rootPath)
  } catch (error) {
    throw new StructReferenceError(
      'reference-workspace-not-found',
      `工作区根目录不可访问：${located.rootPath}（${messageOf(error)}）。`,
      404,
      'workspace',
    )
  }
  const projectDir = resolve(realRoot, located.relPath)
  let realDir: string
  try {
    realDir = realpathSync(projectDir)
  } catch (error) {
    throw new StructReferenceError(
      'reference-workspace-not-found',
      `工作区项目目录不存在：${projectDir}（${messageOf(error)}）。`,
      404,
      'workspace',
    )
  }
  if (!isInside(realRoot, realDir)) {
    throw new StructReferenceError(
      'reference-workspace-outside-root',
      `工作区项目目录 ${realDir} 不在根目录 ${realRoot} 内。`,
      400,
      'workspace',
    )
  }
  if (!existsSync(join(realDir, PROJECT_FILE_NAME))) {
    throw new StructReferenceError(
      'reference-workspace-not-found',
      `目录 ${located.relPath} 里没有 ${PROJECT_FILE_NAME}，不是磁盘工作区项目。`,
      404,
      'workspace',
    )
  }
  return { kind: 'disk', dir: realDir, workspace }
}

function sidecarPathOf(dir: string): string {
  return join(dir, REFERENCES_SIDECAR_FILE_NAME)
}

function sidecarError(dir: string, detail: string): StructReferenceError {
  return new StructReferenceError(
    'references-sidecar-invalid',
    `参照清单 ${sidecarPathOf(dir)} 损坏：${detail}`,
    422,
    'references.json',
  )
}

function readSidecarRecords(dir: string): ReferenceRecord[] {
  const file = sidecarPathOf(dir)
  if (!existsSync(file)) return []
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    throw new StructReferenceError(
      'references-sidecar-unreadable',
      `读取参照清单失败（${file}）：${messageOf(error)}`,
      500,
      'references.json',
    )
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw sidecarError(dir, `不是合法 JSON（${messageOf(error)}）。`)
  }
  return parseSidecarRecords(dir, raw)
}

function parseSidecarRecords(dir: string, raw: unknown): ReferenceRecord[] {
  if (!isRecord(raw)) throw sidecarError(dir, '顶层必须是对象。')
  if (raw['version'] !== REFERENCES_SIDECAR_VERSION) {
    throw sidecarError(
      dir,
      `version=${JSON.stringify(raw['version'])} 不被支持（当前只认 ${REFERENCES_SIDECAR_VERSION}）。`,
    )
  }
  if (!Array.isArray(raw['references'])) throw sidecarError(dir, 'references 必须是数组。')
  const records: ReferenceRecord[] = []
  const ids = new Set<string>()
  for (let index = 0; index < raw['references'].length; index += 1) {
    const record = parseSidecarRecord(dir, raw['references'][index], index)
    if (ids.has(record.id)) throw sidecarError(dir, `references[${index}].id 重复：${record.id}。`)
    ids.add(record.id)
    records.push(record)
  }
  return records
}

function parseSidecarRecord(dir: string, raw: unknown, index: number): ReferenceRecord {
  const label = `references[${index}]`
  if (!isRecord(raw)) throw sidecarError(dir, `${label} 必须是对象。`)
  if (typeof raw['id'] !== 'string' || raw['id'].trim() === '') {
    throw sidecarError(dir, `${label}.id 必须是非空字符串。`)
  }
  if (typeof raw['name'] !== 'string' || raw['name'].trim() === '') {
    throw sidecarError(dir, `${label}.name 必须是非空字符串。`)
  }
  if (raw['format'] !== 'dxf' && raw['format'] !== 'dwg') {
    throw sidecarError(dir, `${label}.format 只能是 dxf / dwg。`)
  }
  if (raw['visible'] !== true && raw['visible'] !== false) {
    throw sidecarError(dir, `${label}.visible 必须是布尔值。`)
  }
  if (!isHexColor(raw['color'])) {
    throw sidecarError(dir, `${label}.color 必须是 #rrggbb。`)
  }
  const source = raw['source']
  if (!isRecord(source)) throw sidecarError(dir, `${label}.source 必须是对象。`)
  const mode = source['mode']
  if (mode !== 'link' && mode !== 'bind') {
    throw sidecarError(dir, `${label}.source.mode 只能是 link / bind。`)
  }
  const path = source['path']
  if (typeof path !== 'string' || path.trim() === '') {
    throw sidecarError(dir, `${label}.source.path 必须是非空字符串。`)
  }
  const normalizedPath = path.trim()
  let storedPath = normalizedPath
  if (mode === 'bind') {
    const normalized = posix.normalize(normalizedPath.replace(/\\/gu, '/'))
    if (
      isAbsolute(normalizedPath) ||
      normalized === '..' ||
      normalized.startsWith('../') ||
      !normalized.startsWith(`${REFERENCES_FILES_DIR}/`)
    ) {
      throw sidecarError(
        dir,
        `${label}.source.path 不是 ${REFERENCES_FILES_DIR}/ 下的相对路径：${normalizedPath}。`,
      )
    }
    storedPath = normalized
  } else if (!isAbsolute(normalizedPath)) {
    throw sidecarError(dir, `${label}.source.path 必须是普通绝对路径（链接模式）：${normalizedPath}。`)
  }
  const transform = raw['transform']
  if (!isRecord(transform)) throw sidecarError(dir, `${label}.transform 必须是对象。`)
  if (!isFiniteNumber(transform['unitScale']) || !(transform['unitScale'] > 0)) {
    throw sidecarError(dir, `${label}.transform.unitScale 必须是 > 0 的有限数。`)
  }
  if (!isFiniteNumber(transform['rotation'])) {
    throw sidecarError(dir, `${label}.transform.rotation 必须是有限数。`)
  }
  const origin = transform['origin']
  if (
    !Array.isArray(origin) ||
    origin.length !== 3 ||
    !origin.every((value) => isFiniteNumber(value))
  ) {
    throw sidecarError(dir, `${label}.transform.origin 必须是 3 个有限数 [x,y,z]。`)
  }
  if (typeof raw['createdAt'] !== 'string') {
    throw sidecarError(dir, `${label}.createdAt 必须是字符串。`)
  }
  return {
    id: raw['id'],
    name: raw['name'],
    format: raw['format'],
    source: { mode, path: storedPath },
    visible: raw['visible'],
    color: raw['color'],
    transform: {
      unitScale: transform['unitScale'],
      origin: [origin[0] as number, origin[1] as number, origin[2] as number],
      rotation: transform['rotation'],
    },
    createdAt: raw['createdAt'],
  }
}

function serializeSidecar(records: readonly ReferenceRecord[]): string {
  return `${JSON.stringify({ version: REFERENCES_SIDECAR_VERSION, references: records }, null, 2)}\n`
}

/**
 * 原子写 sidecar：同目录隐藏临时文件 + rename；失败删除临时文件并抛出
 * `references-write-failed`（HTTP 500），不留下半份 JSON。
 */
function writeSidecarRecords(dir: string, records: readonly ReferenceRecord[]): string {
  const file = sidecarPathOf(dir)
  const tmp = join(
    dir,
    `.${REFERENCES_SIDECAR_FILE_NAME}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`,
  )
  try {
    writeFileSync(tmp, serializeSidecar(records), 'utf8')
    renameSync(tmp, file)
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // 清理失败不能盖住原始错误：下面报的是为什么没保存成功。
    }
    throw new StructReferenceError(
      'references-write-failed',
      `保存参照清单失败（${file}）：${messageOf(error)}`,
      500,
      'references.json',
    )
  }
  return file
}

/* ─────────────────────────── 绑定文件 / 文件来源 ─────────────────────────── */

function safeFileNameOf(originalName: string, format: ReferenceFormat): string {
  const base = baseNameOfPath(originalName)
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/gu, '')
    .replace(/[\\/:*?"<>|]/gu, '_')
    .replace(/^\.+/u, '')
    .trim()
  const fallback = cleaned === '' ? `drawing.${format}` : cleaned
  const chars = Array.from(fallback)
  return chars.length > 80 ? chars.slice(0, 80).join('') : fallback
}

function boundFileNameOf(id: string, originalName: string, format: ReferenceFormat): string {
  const safe = safeFileNameOf(originalName, format)
  const withoutExt = extname(safe) === '' ? safe : safe.slice(0, -extname(safe).length)
  const ext = format === 'dwg' ? '.dwg' : '.dxf'
  const name = `${id}-${withoutExt === '' ? 'drawing' : withoutExt}${ext}`
  return name.replace(/[^A-Za-z0-9._\-\u0080-\uffff]/gu, '_')
}

function ensureFilesDir(dir: string): string {
  const target = join(dir, REFERENCES_FILES_DIR)
  try {
    mkdirSync(target, { recursive: true })
    const realTarget = realpathSync(target)
    if (!isInside(dir, realTarget)) {
      throw new StructReferenceError(
        'reference-path-outside-project',
        `绑定文件目录 ${target} 解析后不在项目目录内。`,
        400,
        'file',
      )
    }
    return realTarget
  } catch (error) {
    if (error instanceof StructReferenceError) throw error
    throw new StructReferenceError(
      'reference-bind-failed',
      `创建绑定文件目录失败（${target}）：${messageOf(error)}`,
      500,
      'file',
    )
  }
}

function writeBoundFile(dir: string, relativePath: string, bytes: Uint8Array): void {
  const filesDir = ensureFilesDir(dir)
  const fileName = relativePath.startsWith(`${REFERENCES_FILES_DIR}/`)
    ? relativePath.slice(REFERENCES_FILES_DIR.length + 1)
    : relativePath
  const target = join(filesDir, fileName)
  const tmp = join(
    filesDir,
    `.${fileName}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`,
  )
  try {
    writeFileSync(tmp, bytes)
    renameSync(tmp, target)
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // 同上：清理失败不遮住原始原因。
    }
    throw new StructReferenceError(
      'reference-bind-failed',
      `写入绑定文件失败（${target}）：${messageOf(error)}`,
      500,
      'file',
    )
  }
}

function readBoundFile(dir: string, record: ReferenceRecord): Uint8Array {
  const target = resolve(dir, record.source.path)
  let real: string
  try {
    real = realpathSync(target)
  } catch (error) {
    throw new StructReferenceError(
      'reference-file-missing',
      `绑定文件不存在：${record.source.path}（${messageOf(error)}）。`,
      404,
      'file',
    )
  }
  if (!isInside(dir, real)) {
    throw new StructReferenceError(
      'reference-path-outside-project',
      `绑定文件解析后不在项目目录内：${record.source.path}。`,
      400,
      'file',
    )
  }
  let stats
  try {
    stats = statSync(real)
  } catch (error) {
    throw new StructReferenceError(
      'reference-file-missing',
      `无法读取绑定文件状态：${record.source.path}（${messageOf(error)}）。`,
      404,
      'file',
    )
  }
  if (!stats.isFile()) {
    throw new StructReferenceError(
      'reference-file-not-regular',
      `绑定路径不是普通文件：${record.source.path}。`,
      400,
      'file',
    )
  }
  if (stats.size > MAX_REFERENCE_BYTES) {
    throw new StructReferenceError(
      'reference-file-too-large',
      `绑定文件 ${(stats.size / 1024 / 1024).toFixed(1)} MB，超过上限 ${MAX_REFERENCE_BYTES / 1024 / 1024} MB。`,
      413,
      'file',
    )
  }
  try {
    return new Uint8Array(readFileSync(real))
  } catch (error) {
    throw new StructReferenceError(
      'reference-file-unreadable',
      `读取绑定文件失败（${record.source.path}）：${messageOf(error)}`,
      500,
      'file',
    )
  }
}

/** 读一个参照的字节（链接每次过允许根校验；绑定读项目内副本）。 */
async function readReferenceBytes(
  ctx: ReferenceRequestContext,
  resolved: ResolvedWorkspace,
  record: ReferenceRecord,
): Promise<
  { readonly ok: true; readonly bytes: Uint8Array; readonly realPath?: string } |
  { readonly ok: false; readonly code: string; readonly message: string; readonly status: number }
> {
  if (record.source.mode === 'link') {
    const read = await readFileSource(
      { kind: 'path', path: record.source.path },
      { capabilities: ctx.capabilities, maxBytes: MAX_REFERENCE_BYTES },
    )
    if (read.ok !== true) {
      return { ok: false, code: read.error.code, message: read.error.message, status: read.error.status }
    }
    return {
      ok: true,
      bytes: read.bytes,
      ...(read.path === undefined ? {} : { realPath: read.path }),
    }
  }
  if (resolved.kind === 'memory') {
    const bytes = ctx.session.readFile(resolved.workspace, record.id)
    if (bytes === undefined) {
      return {
        ok: false,
        code: 'reference-file-missing',
        message: `会话里的绑定文件已不存在：${record.source.path}。`,
        status: 404,
      }
    }
    return { ok: true, bytes }
  }
  try {
    return { ok: true, bytes: readBoundFile(resolved.dir, record) }
  } catch (error) {
    if (error instanceof StructReferenceError) {
      return { ok: false, code: error.code, message: error.message, status: error.status }
    }
    throw error
  }
}

/* ─────────────────────────── 文件状态 / 视图 ─────────────────────────── */

async function referenceAvailability(
  ctx: ReferenceRequestContext,
  resolved: ResolvedWorkspace,
  record: ReferenceRecord,
): Promise<{ readonly exists: boolean; readonly missingReason?: string }> {
  if (record.source.mode === 'link') {
    const checked = await checkLocalFilePath(record.source.path, {
      capabilities: ctx.capabilities,
    })
    if (checked.valid) return { exists: true }
    return {
      exists: false,
      missingReason: `${checked.code}: ${checked.message}`,
    }
  }
  if (resolved.kind === 'memory') {
    const exists = ctx.session.readFile(resolved.workspace, record.id) !== undefined
    return exists
      ? { exists: true }
      : { exists: false, missingReason: '会话里的绑定文件已不存在（内存工作台不持久化）。' }
  }
  try {
    const file = resolve(resolved.dir, record.source.path)
    const real = realpathSync(file)
    if (!isInside(resolved.dir, real)) {
      return { exists: false, missingReason: `绑定路径越出项目目录：${record.source.path}。` }
    }
    const stats = statSync(real)
    if (!stats.isFile()) {
      return { exists: false, missingReason: `绑定路径不是普通文件：${record.source.path}。` }
    }
    return { exists: true }
  } catch (error) {
    return {
      exists: false,
      missingReason: `绑定文件不存在或不可读：${record.source.path}（${messageOf(error)}）。`,
    }
  }
}

async function referenceViewOf(
  ctx: ReferenceRequestContext,
  resolved: ResolvedWorkspace,
  record: ReferenceRecord,
): Promise<ReferenceListItem> {
  const availability = await referenceAvailability(ctx, resolved, record)
  return {
    ...record,
    persisted: resolved.kind === 'disk',
    exists: availability.exists,
    ...(availability.missingReason === undefined
      ? {}
      : { missingReason: availability.missingReason }),
  }
}

/* ─────────────────────────── 导入选项 ─────────────────────────── */

interface NormalizedImportOptions {
  readonly name?: string
  readonly visible?: boolean
  readonly color?: string
  readonly unitScale?: number
  readonly origin?: readonly [number, number, number]
  readonly rotation?: number
}

type NormalizedImportOptionsResult =
  | { readonly ok: true; readonly options: NormalizedImportOptions }
  | { readonly ok: false; readonly response: ReferenceResponse<never> }

function normalizeImportOptions(raw: unknown): NormalizedImportOptionsResult {
  if (raw === undefined || raw === null) return { ok: true, options: {} }
  if (!isRecord(raw)) {
    return {
      ok: false,
      response: failure(
        400,
        'reference-options-invalid',
        'options 必须是对象：{ name?, visible?, color?, unitScale?, origin?, rotation? }。',
        'options',
      ),
    }
  }
  const allowed = new Set(['name', 'visible', 'color', 'unitScale', 'origin', 'rotation'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-options-invalid',
          `options.${key} 不是支持的字段；可用：name / visible / color / unitScale / origin / rotation。`,
          `options.${key}`,
        ),
      }
    }
  }
  const options: {
    name?: string
    visible?: boolean
    color?: string
    unitScale?: number
    origin?: readonly [number, number, number]
    rotation?: number
  } = {}
  if (raw['name'] !== undefined) {
    if (typeof raw['name'] !== 'string' || raw['name'].trim() === '') {
      return {
        ok: false,
        response: failure(400, 'reference-options-invalid', 'options.name 必须是非空字符串。', 'options.name'),
      }
    }
    const name = raw['name'].trim()
    if (Array.from(name).length > REFERENCE_NAME_MAX_LENGTH) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-options-invalid',
          `options.name 超过 ${REFERENCE_NAME_MAX_LENGTH} 个字符。`,
          'options.name',
        ),
      }
    }
    options.name = name
  }
  if (raw['visible'] !== undefined) {
    if (typeof raw['visible'] !== 'boolean') {
      return {
        ok: false,
        response: failure(400, 'reference-options-invalid', 'options.visible 必须是布尔值。', 'options.visible'),
      }
    }
    options.visible = raw['visible']
  }
  if (raw['color'] !== undefined) {
    if (!isHexColor(raw['color'])) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-options-invalid',
          'options.color 必须是 #rrggbb 形式的不透明颜色。',
          'options.color',
        ),
      }
    }
    options.color = raw['color']
  }
  if (raw['unitScale'] !== undefined) {
    if (!isFiniteNumber(raw['unitScale']) || !(raw['unitScale'] > 0)) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-options-invalid',
          'options.unitScale 必须是 > 0 的有限数（1 个图纸单位 = 多少米）。',
          'options.unitScale',
        ),
      }
    }
    options.unitScale = raw['unitScale']
  }
  if (raw['origin'] !== undefined) {
    const origin = raw['origin']
    if (
      !Array.isArray(origin) ||
      origin.length !== 3 ||
      !origin.every((value) => isFiniteNumber(value))
    ) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-options-invalid',
          'options.origin 必须是 3 个有限数 [x,y,z]（米）。',
          'options.origin',
        ),
      }
    }
    options.origin = [origin[0] as number, origin[1] as number, origin[2] as number]
  }
  if (raw['rotation'] !== undefined) {
    if (!isFiniteNumber(raw['rotation'])) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-options-invalid',
          'options.rotation 必须是有限数（弧度，绕世界 Z 轴逆时针）。',
          'options.rotation',
        ),
      }
    }
    options.rotation = raw['rotation']
  }
  return { ok: true, options }
}

/* ─────────────────────────── 解析器 / 几何 ─────────────────────────── */

function parserFor(
  ctx: ReferenceRequestContext,
  format: ReferenceFormat,
): ReturnType<typeof resolveAxesDrawingParser> {
  if (ctx.parser !== undefined && ctx.parser.format === format) {
    return { ok: true, parser: ctx.parser }
  }
  return resolveAxesDrawingParser(format, ctx.env ?? process.env)
}

function skippedEmpty(): ReferenceGeometrySkipped {
  return { total: 0, byKind: {}, byReason: {} }
}

async function geometryItemOf(
  ctx: ReferenceRequestContext,
  resolved: ResolvedWorkspace,
  record: ReferenceRecord,
): Promise<ReferenceGeometryItem> {
  const base = {
    id: record.id,
    name: record.name,
    format: record.format,
    visible: record.visible,
    color: record.color,
  }
  if (!record.visible) {
    return {
      ...base,
      status: 'hidden',
      layers: [],
      segmentCount: 0,
      skipped: skippedEmpty(),
      warnings: [],
    }
  }
  const bytes = await readReferenceBytes(ctx, resolved, record)
  if (bytes.ok !== true) {
    return {
      ...base,
      status: 'error',
      code: bytes.code,
      message: bytes.message,
      layers: [],
      segmentCount: 0,
      skipped: skippedEmpty(),
      warnings: [bytes.message],
    }
  }
  const parserResolution = parserFor(ctx, record.format)
  if (parserResolution.ok !== true) {
    return {
      ...base,
      status: 'error',
      code: parserResolution.code,
      message: parserResolution.message,
      hints: parserResolution.hints,
      layers: [],
      segmentCount: 0,
      skipped: skippedEmpty(),
      warnings: [parserResolution.message],
    }
  }
  const parsed = await parseAxesDrawing(bytes.bytes, parserResolution.parser)
  if (parsed.ok !== true) {
    const code =
      parsed.body.error.code === 'import-parse-failed'
        ? 'reference-parse-failed'
        : parsed.body.error.code === 'import-entity-limit'
          ? 'reference-entity-limit'
          : parsed.body.error.code
    return {
      ...base,
      status: 'error',
      code,
      message: parsed.body.error.message,
      layers: [],
      segmentCount: 0,
      skipped: skippedEmpty(),
      warnings: [parsed.body.error.message],
    }
  }
  let geometry: ReferenceGeometryResult
  try {
    geometry = buildReferenceGeometry(parsed.value.document, record.transform)
  } catch (error) {
    if (error instanceof ReferenceGeometryError) {
      return {
        ...base,
        status: 'error',
        code: error.code,
        message: error.message,
        layers: [],
        segmentCount: 0,
        skipped: skippedEmpty(),
        warnings: [error.message],
      }
    }
    throw error
  }
  if (geometry.segmentCount === 0) {
    return {
      ...base,
      status: 'error',
      code: 'reference-empty-geometry',
      message: '参照文件里没有可显示的线框几何。',
      layers: geometry.layers,
      segmentCount: 0,
      skipped: geometry.skipped,
      warnings: geometry.warnings,
    }
  }
  return {
    ...base,
    status: 'ok',
    layers: geometry.layers,
    segmentCount: geometry.segmentCount,
    skipped: geometry.skipped,
    warnings: geometry.warnings,
  }
}

/* ─────────────────────────── workspace 写串行化 ─────────────────────────── */

const writeQueues = new Map<string, Promise<void>>()

/**
 * 同一 workspace 的读改写串行化（进程内）。
 *
 * sidecar 是「读旧 → 改 → 写回」；并发导入 / 改显隐 / 删除若不排队，后写者
 * 会覆盖先写者。文件自身的原子写只保证不出现半份 JSON，不保证不丢条目。
 */
async function serializeWorkspace<T>(workspace: string, task: () => Promise<T> | T): Promise<T> {
  const previous = writeQueues.get(workspace) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate
  })
  const queued = previous.then(() => gate)
  writeQueues.set(workspace, queued)
  await previous.catch(() => {})
  try {
    return await task()
  } finally {
    release()
    if (writeQueues.get(workspace) === queued) writeQueues.delete(workspace)
  }
}

/* ─────────────────────────── 请求函数 ─────────────────────────── */

function workspaceParam(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null
}

function caughtFailure(error: unknown): ReferenceResponse<never> {
  if (error instanceof StructReferenceError) {
    return failure(error.status, error.code, error.message, error.field ?? 'workspace')
  }
  if (error instanceof WorkspaceProjectError || error instanceof WorkspaceRootError) {
    return failure(error.status, error.code, error.message, error.field ?? 'workspace')
  }
  throw error
}

/**
 * `GET /api/struct/references?workspace=…`：列出参照（含缺失文件状态）。
 *
 * 读不到 sidecar / 损坏必须明确失败；空项目返回空清单（不是错误）。
 */
export async function referenceListRequest(
  ctx: ReferenceRequestContext,
  input: { readonly workspace: unknown },
): Promise<ReferenceResponse<ReferenceListSuccessBody>> {
  const workspace = workspaceParam(input.workspace)
  if (workspace === null) {
    return failure(400, 'reference-workspace-missing', '缺少 workspace：请用 ?workspace=<工作区 id> 指定。', 'workspace')
  }
  try {
    const resolved = resolveWorkspace(ctx, workspace)
    const records =
      resolved.kind === 'disk'
        ? readSidecarRecords(resolved.dir)
        : ctx.session.list(resolved.workspace)
    const references = await Promise.all(records.map((record) => referenceViewOf(ctx, resolved, record)))
    return {
      status: 200,
      body: {
        ok: true,
        workspace,
        persistent: resolved.kind === 'disk',
        ...(resolved.kind === 'disk' ? { sidecar: REFERENCES_SIDECAR_FILE_NAME } : {}),
        references,
      },
    }
  } catch (error) {
    return caughtFailure(error)
  }
}

/**
 * `POST /api/struct/references/import?workspace=…`
 *
 * body：`{ source: FileSource, mode: 'link' | 'bind', options?: {…} }`。
 * 先校验 / 解析 / 生成几何，确认有可显示的线框几何后才写清单与绑定文件。
 */
export async function referenceImportRequest(
  ctx: ReferenceRequestContext,
  input: { readonly workspace: unknown; readonly payload: unknown },
): Promise<ReferenceResponse<ReferenceImportSuccessBody>> {
  const workspace = workspaceParam(input.workspace)
  if (workspace === null) {
    return failure(400, 'reference-workspace-missing', '缺少 workspace：请用 ?workspace=<工作区 id> 指定。', 'workspace')
  }
  const payload = input.payload
  if (!isRecord(payload)) {
    return failure(400, 'reference-body-invalid', '请求体必须是 JSON 对象：{ source, mode, options? }。', 'body')
  }
  const mode = payload['mode']
  if (mode !== 'link' && mode !== 'bind') {
    return failure(
      400,
      'reference-mode-invalid',
      '缺少或非法 mode：只接受 "link"（链接外部文件）或 "bind"（复制到项目）。',
      'mode',
    )
  }
  const sourceInput = payload['source']
  if (mode === 'link') {
    if (!isRecord(sourceInput) || sourceInput['kind'] !== 'path') {
      return failure(
        400,
        'reference-link-requires-path',
        '链接模式必须使用本机路径来源 {kind:"path", path}；上传字节无法保留外部路径，请改用绑定模式。',
        'source',
      )
    }
  }
  if (sourceInput === undefined || sourceInput === null) {
    return failure(400, 'reference-source-missing', '缺少 source：请发送 FileSource。', 'source')
  }
  const optionResult = normalizeImportOptions(payload['options'])
  if (optionResult.ok !== true) return optionResult.response
  const options = optionResult.options

  let resolved: ResolvedWorkspace
  try {
    resolved = resolveWorkspace(ctx, workspace)
  } catch (error) {
    return caughtFailure(error)
  }

  const read = await readFileSource(
    sourceInput,
    { capabilities: ctx.capabilities, maxBytes: MAX_REFERENCE_BYTES },
  )
  if (read.ok !== true) {
    return failure(read.error.status, read.error.code, read.error.message, 'source')
  }
  if (read.bytes.byteLength === 0) {
    return failure(400, 'reference-file-empty', '文件是空的（0 字节）；请重新选择 .dxf / .dwg 文件。', 'file')
  }
  const candidateNames = [
    read.path === undefined ? '' : basename(read.path),
    read.name,
  ].filter((name) => name !== '')
  let format: ReferenceFormat | null = null
  let sourceFileName = ''
  for (const candidate of candidateNames) {
    const found = formatOfName(candidate)
    if (found !== null) {
      format = found
      sourceFileName = candidate
      break
    }
  }
  if (format === null) {
    return failure(
      400,
      'reference-format-unsupported',
      `不支持的文件格式「${extname(candidateNames[0] ?? '') || '（无扩展名）'}」：只接受 .dxf / .dwg。`,
      'source',
    )
  }

  const parserResolution = parserFor(ctx, format)
  if (parserResolution.ok !== true) {
    return failure(
      503,
      parserResolution.code,
      parserResolution.message,
      'parser',
      { hints: parserResolution.hints },
    )
  }
  const parsed = await parseAxesDrawing(read.bytes, parserResolution.parser)
  if (parsed.ok !== true) {
    const code =
      parsed.body.error.code === 'import-parse-failed'
        ? 'reference-parse-failed'
        : parsed.body.error.code === 'import-entity-limit'
          ? 'reference-entity-limit'
          : parsed.body.error.code
    const status =
      parsed.body.error.code === 'import-entity-limit' ? 400 : parsed.body.error.code === 'import-parse-failed' ? 400 : 400
    return failure(status, code, parsed.body.error.message, 'file')
  }
  const document: DraftDocument = parsed.value.document
  const unitSuggestion = unitScaleFromInsunits(document.insunits)
  const warnings: string[] = []
  let unitScale: number
  if (options.unitScale !== undefined) {
    unitScale = options.unitScale
  } else if (unitSuggestion !== null) {
    unitScale = unitSuggestion
  } else {
    unitScale = 1
    warnings.push(
      document.insunits === undefined || document.insunits === 0
        ? '图纸没有写 $INSUNITS（无单位）：参照缺省按 1 个图纸单位 = 1 米处理，请确认图纸单位。'
        : `图纸的 $INSUNITS=${document.insunits} 没有对应的米制换算：参照缺省按 1 处理，请手动指定单位比例。`,
    )
  }
  const transform: ReferenceTransform = {
    unitScale,
    origin: options.origin ?? [0, 0, 0],
    rotation: options.rotation ?? 0,
  }
  let geometry: ReferenceGeometryResult
  try {
    geometry = buildReferenceGeometry(document, transform)
  } catch (error) {
    if (error instanceof ReferenceGeometryError) {
      return failure(422, error.code, error.message, 'file')
    }
    throw error
  }
  for (const warning of geometry.warnings) {
    if (!warnings.includes(warning)) warnings.push(warning)
  }
  if (geometry.segmentCount === 0) {
    return failure(
      422,
      'reference-empty-geometry',
      '文件里没有可显示的线框几何（只支持 line / polyline / circle / arc / ellipse / spline 与块内这些图元）；参照未导入。',
      'file',
      { warnings },
    )
  }

  const id = ctx.idFactory?.() ?? `ref-${randomUUID()}`
  if (!/^[A-Za-z0-9_-]+$/u.test(id)) {
    throw new Error(`参照 id 不合法：${id}`)
  }
  const defaultName = baseNameOfPath(sourceFileName)
  const displayName =
    options.name ??
    (Array.from(defaultName).length > REFERENCE_NAME_MAX_LENGTH
      ? Array.from(defaultName).slice(0, REFERENCE_NAME_MAX_LENGTH).join('')
      : defaultName)
  if (displayName === '') {
    return failure(400, 'reference-name-missing', '参照缺少显示名：请提供 options.name 或带文件名的来源。', 'name')
  }
  const source: ReferenceSource =
    mode === 'link'
      ? { mode: 'link', path: read.path ?? '' }
      : {
          mode: 'bind',
          path: posix.join(
            REFERENCES_FILES_DIR,
            boundFileNameOf(id, sourceFileName, format),
          ),
        }
  if (mode === 'link' && source.path === '') {
    throw new Error('链接模式缺少真实路径')
  }
  const record: ReferenceRecord = {
    id,
    name: displayName,
    format,
    source,
    visible: options.visible !== false,
    color: options.color ?? DEFAULT_REFERENCE_COLOR,
    transform,
    createdAt: (ctx.now ?? (() => new Date().toISOString()))(),
  }

  try {
    let skippedCleanup: (() => void) | null = null
    if (resolved.kind === 'disk') {
      await serializeWorkspace(workspace, () => {
        const records = readSidecarRecords(resolved.dir)
        if (mode === 'bind') {
          writeBoundFile(resolved.dir, record.source.path, read.bytes)
          skippedCleanup = () => {
            try {
              unlinkSync(resolve(resolved.dir, record.source.path))
            } catch {
              // 回滚失败只是留一个孤儿绑定文件，不遮住清单写失败。
            }
          }
        }
        try {
          writeSidecarRecords(resolved.dir, [...records, record])
        } catch (error) {
          skippedCleanup?.()
          throw error
        }
        skippedCleanup = null
      })
    } else {
      await serializeWorkspace(workspace, () => {
        if (mode === 'bind') ctx.session.saveFile(workspace, id, read.bytes)
        ctx.session.replace(workspace, [...ctx.session.list(workspace), record])
      })
    }
    const view = await referenceViewOf(ctx, resolved, record)
    return {
      status: 200,
      body: {
        ok: true,
        workspace,
        persistent: resolved.kind === 'disk',
        reference: view,
        warnings,
        segmentCount: geometry.segmentCount,
        layerCount: geometry.layers.length,
        skipped: geometry.skipped,
        ...(resolved.kind === 'disk' ? { sidecar: REFERENCES_SIDECAR_FILE_NAME } : {}),
      },
    }
  } catch (error) {
    return caughtFailure(error)
  }
}

interface NormalizedPatch {
  readonly visible?: boolean
  readonly name?: string
  readonly color?: string
}

function normalizePatch(raw: unknown): { readonly ok: true; readonly patch: NormalizedPatch } | { readonly ok: false; readonly response: ReferenceResponse<never> } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      response: failure(400, 'reference-patch-invalid', '请求体必须是对象：{ visible?, name?, color? }。', 'body'),
    }
  }
  const allowed = new Set(['visible', 'name', 'color'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-patch-invalid',
          `字段 ${key} 不支持；参照首版只允许改 visible / name / color（变换与重解析后续再开）。`,
          key,
        ),
      }
    }
  }
  const patch: { visible?: boolean; name?: string; color?: string } = {}
  if (raw['visible'] !== undefined) {
    if (typeof raw['visible'] !== 'boolean') {
      return {
        ok: false,
        response: failure(400, 'reference-patch-invalid', 'visible 必须是布尔值。', 'visible'),
      }
    }
    patch.visible = raw['visible']
  }
  if (raw['name'] !== undefined) {
    if (typeof raw['name'] !== 'string' || raw['name'].trim() === '') {
      return {
        ok: false,
        response: failure(400, 'reference-patch-invalid', 'name 必须是非空字符串。', 'name'),
      }
    }
    if (Array.from(raw['name'].trim()).length > REFERENCE_NAME_MAX_LENGTH) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-patch-invalid',
          `name 超过 ${REFERENCE_NAME_MAX_LENGTH} 个字符。`,
          'name',
        ),
      }
    }
    patch.name = raw['name'].trim()
  }
  if (raw['color'] !== undefined) {
    if (!isHexColor(raw['color'])) {
      return {
        ok: false,
        response: failure(400, 'reference-patch-invalid', 'color 必须是 #rrggbb。', 'color'),
      }
    }
    patch.color = raw['color']
  }
  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      response: failure(400, 'reference-patch-empty', 'patch 不能为空：至少提供 visible / name / color 之一。', 'body'),
    }
  }
  return { ok: true, patch }
}

/**
 * `PATCH /api/struct/references/:id?workspace=…`：改显隐 / 显示名 / 颜色。
 *
 * 只写参照 sidecar，不碰 `project.json`，也不占结构文档的撤销栈。
 */
export async function referenceUpdateRequest(
  ctx: ReferenceRequestContext,
  input: { readonly workspace: unknown; readonly id: unknown; readonly patch: unknown },
): Promise<ReferenceResponse<ReferenceUpdateSuccessBody>> {
  const workspace = workspaceParam(input.workspace)
  if (workspace === null) {
    return failure(400, 'reference-workspace-missing', '缺少 workspace：请用 ?workspace=<工作区 id> 指定。', 'workspace')
  }
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (id === '') {
    return failure(400, 'reference-id-missing', '缺少参照 id。', 'id')
  }
  const normalized = normalizePatch(input.patch)
  if (normalized.ok !== true) return normalized.response
  try {
    const resolved = resolveWorkspace(ctx, workspace)
    const updated = await serializeWorkspace(workspace, () => {
      if (resolved.kind === 'disk') {
        const records = readSidecarRecords(resolved.dir)
        const index = records.findIndex((record) => record.id === id)
        if (index < 0) {
          throw new StructReferenceError('reference-not-found', `参照不存在：${id}。`, 404, 'id')
        }
        const next: ReferenceRecord = { ...records[index]!, ...normalized.patch }
        writeSidecarRecords(resolved.dir, [...records.slice(0, index), next, ...records.slice(index + 1)])
        return next
      }
      const records = ctx.session.list(resolved.workspace)
      const index = records.findIndex((record) => record.id === id)
      if (index < 0) {
        throw new StructReferenceError('reference-not-found', `参照不存在：${id}。`, 404, 'id')
      }
      const next: ReferenceRecord = { ...records[index]!, ...normalized.patch }
      ctx.session.replace(resolved.workspace, [
        ...records.slice(0, index),
        next,
        ...records.slice(index + 1),
      ])
      return next
    })
    const view = await referenceViewOf(ctx, resolved, updated)
    return {
      status: 200,
      body: {
        ok: true,
        workspace,
        persistent: resolved.kind === 'disk',
        reference: view,
      },
    }
  } catch (error) {
    return caughtFailure(error)
  }
}

/**
 * `DELETE /api/struct/references/:id?workspace=…`：删参照（绑定模式一并删副本）。
 */
export async function referenceDeleteRequest(
  ctx: ReferenceRequestContext,
  input: { readonly workspace: unknown; readonly id: unknown },
): Promise<ReferenceResponse<ReferenceDeleteSuccessBody>> {
  const workspace = workspaceParam(input.workspace)
  if (workspace === null) {
    return failure(400, 'reference-workspace-missing', '缺少 workspace：请用 ?workspace=<工作区 id> 指定。', 'workspace')
  }
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (id === '') {
    return failure(400, 'reference-id-missing', '缺少参照 id。', 'id')
  }
  try {
    const resolved = resolveWorkspace(ctx, workspace)
    const removed = await serializeWorkspace(workspace, () => {
      if (resolved.kind === 'disk') {
        const records = readSidecarRecords(resolved.dir)
        const index = records.findIndex((record) => record.id === id)
        if (index < 0) {
          throw new StructReferenceError('reference-not-found', `参照不存在：${id}。`, 404, 'id')
        }
        const record = records[index]!
        writeSidecarRecords(resolved.dir, [...records.slice(0, index), ...records.slice(index + 1)])
        return record
      }
      const records = ctx.session.list(resolved.workspace)
      const index = records.findIndex((record) => record.id === id)
      if (index < 0) {
        throw new StructReferenceError('reference-not-found', `参照不存在：${id}。`, 404, 'id')
      }
      const record = records[index]!
      ctx.session.replace(resolved.workspace, [...records.slice(0, index), ...records.slice(index + 1)])
      if (record.source.mode === 'bind') ctx.session.deleteFile(resolved.workspace, id)
      return record
    })
    const warnings: string[] = []
    if (resolved.kind === 'disk' && removed.source.mode === 'bind') {
      try {
        unlinkSync(resolve(resolved.dir, removed.source.path))
      } catch (error) {
        const code = (error as { code?: unknown }).code
        if (code !== 'ENOENT') {
          warnings.push(`删除绑定文件失败（${removed.source.path}）：${messageOf(error)}`)
        }
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        workspace,
        persistent: resolved.kind === 'disk',
        id,
        removed: true,
        ...(warnings.length === 0 ? {} : { warnings }),
      },
    }
  } catch (error) {
    return caughtFailure(error)
  }
}

/**
 * `GET /api/struct/references/geometry?workspace=…`：返回每个参照的图层几何。
 *
 * 隐藏的参照直接返回 `status:'hidden'`（不读文件、不解析）；单条失败放在
 * 该条的 `status:'error'` 里，不把整批成功伪装成空白画面。
 */
export async function referenceGeometryRequest(
  ctx: ReferenceRequestContext,
  input: { readonly workspace: unknown },
): Promise<ReferenceResponse<ReferenceGeometrySuccessBody>> {
  const workspace = workspaceParam(input.workspace)
  if (workspace === null) {
    return failure(400, 'reference-workspace-missing', '缺少 workspace：请用 ?workspace=<工作区 id> 指定。', 'workspace')
  }
  try {
    const resolved = resolveWorkspace(ctx, workspace)
    const records =
      resolved.kind === 'disk'
        ? readSidecarRecords(resolved.dir)
        : ctx.session.list(resolved.workspace)
    const references = await Promise.all(
      records.map((record) => geometryItemOf(ctx, resolved, record)),
    )
    return {
      status: 200,
      body: {
        ok: true,
        workspace,
        persistent: resolved.kind === 'disk',
        references,
      },
    }
  } catch (error) {
    return caughtFailure(error)
  }
}

/** 供 API 层判断/测试的常量（避免魔法数字散落）。 */
export const MAX_REFERENCE_ENTITIES = MAX_AXES_IMPORT_ENTITIES

export { MAX_REFERENCE_SEGMENTS }
