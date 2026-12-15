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

import { DRAFT_ENTITY_KINDS } from '@building-in-one/bio-draft'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'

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
  referenceLayerStatsOf,
} from './struct-reference-geometry.ts'
import type {
  ReferenceGeometryResult,
  ReferenceGeometrySkipped,
  ReferenceLayerGeometry,
  ReferenceTextItem,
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

/** 扫描预览端点（POST；body 是 `{ source }` JSON；不持久化）。 */
export const REFERENCES_SCAN_ENDPOINT = '/api/struct/references/scan'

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
export type ReferenceColorMode = 'layer' | 'custom'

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
  readonly texts: readonly ReferenceTextItem[]
  readonly segmentCount: number
  readonly textCount: number
  /** 图纸可用图层名（用于管理器图层开关；隐藏 / 失败时来自 sidecar）。 */
  readonly availableLayers?: readonly string[]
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
  readonly colorMode?: ReferenceColorMode
  /** 选中的图层；缺省 = 全部。 */
  readonly layers?: readonly string[]
  /** 上次解析时图纸里的全部图层名（图层开关 UI 的候选）。 */
  readonly availableLayers?: readonly string[]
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
  readonly textCount?: number
  readonly layerCount: number
  readonly availableLayers?: readonly string[]
  readonly skipped: ReferenceGeometrySkipped
  readonly sidecar?: string
}

export interface ReferenceScanFileInfo {
  readonly name: string
  readonly format: ReferenceFormat
  readonly insunits: number | null
  readonly unitScaleSuggestion: number | null
  readonly entityCount: number
}

export interface ReferenceScanLayerSummary {
  readonly name: string
  readonly color: string
  readonly entityCount: number
  readonly segmentCount: number
  readonly textCount: number
}

export interface ReferenceScanSuccessBody {
  readonly ok: true
  readonly file: ReferenceScanFileInfo
  readonly unitScaleUsed: number
  readonly layers: readonly ReferenceScanLayerSummary[]
  readonly kinds: Readonly<Record<string, number>>
  readonly segmentCount: number
  readonly textCount: number
  readonly skipped: ReferenceGeometrySkipped
  readonly warnings: readonly string[]
}

export interface ReferenceReloadSuccessBody {
  readonly ok: true
  readonly workspace: string
  readonly persistent: boolean
  readonly reference: ReferenceListItem
  readonly geometry: ReferenceGeometryItem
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

/** 已读出的文件来源 → 格式 + 用于显示的文件名（路径的真实文件名优先）。 */
function formatOfSource(read: {
  readonly path?: string
  readonly name: string
}): { readonly format: ReferenceFormat; readonly fileName: string } | null {
  const candidates = [read.path === undefined ? '' : basename(read.path), read.name].filter(
    (name) => name !== '',
  )
  for (const candidate of candidates) {
    const format = formatOfName(candidate)
    if (format !== null) return { format, fileName: candidate }
  }
  return null
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/u.test(value)
}

/** 可选的图层名数组：去重、保持顺序；空数组在 `nonEmpty` 时拒绝。 */
function stringArrayOf(
  value: unknown,
  label: string,
  options: { readonly nonEmpty?: boolean } = {},
): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} 必须是字符串数组。`)
  }
  if (options.nonEmpty === true && value.length === 0) {
    throw new TypeError(`${label} 不能是空数组。`)
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new TypeError(`${label} 的每一项都必须是非空字符串。`)
    }
    const name = item.trim()
    if (seen.has(name)) continue
    seen.add(name)
    result.push(name)
  }
  return result
}

/** 颜色模式：显式值优先；旧记录按颜色是否被改过来推断，保持 M0 自定义色行为。 */
function resolveColorMode(
  explicit: unknown,
  color: string,
): ReferenceColorMode {
  if (explicit === 'layer' || explicit === 'custom') return explicit
  if (explicit !== undefined) {
    throw new TypeError('colorMode 只能是 layer / custom。')
  }
  return color.toLowerCase() === DEFAULT_REFERENCE_COLOR.toLowerCase() ? 'layer' : 'custom'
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
  let layers: readonly string[] | undefined
  let availableLayers: readonly string[] | undefined
  let colorMode: ReferenceColorMode
  try {
    layers = stringArrayOf(raw['layers'], `${label}.layers`, { nonEmpty: true })
    availableLayers = stringArrayOf(raw['availableLayers'], `${label}.availableLayers`)
    colorMode = resolveColorMode(raw['colorMode'], raw['color'])
  } catch (error) {
    throw sidecarError(dir, `${label}: ${messageOf(error)}`)
  }
  return {
    id: raw['id'],
    name: raw['name'],
    format: raw['format'],
    source: { mode, path: storedPath },
    visible: raw['visible'],
    color: raw['color'],
    colorMode,
    ...(layers === undefined ? {} : { layers }),
    ...(availableLayers === undefined ? {} : { availableLayers }),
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
  readonly colorMode?: ReferenceColorMode
  readonly layers?: readonly string[]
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
        'options 必须是对象：{ name?, visible?, color?, colorMode?, layers?, unitScale?, origin?, rotation? }。',
        'options',
      ),
    }
  }
  const allowed = new Set([
    'name',
    'visible',
    'color',
    'colorMode',
    'layers',
    'unitScale',
    'origin',
    'rotation',
  ])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-options-invalid',
          `options.${key} 不是支持的字段；可用：name / visible / color / colorMode / layers / unitScale / origin / rotation。`,
          `options.${key}`,
        ),
      }
    }
  }
  const options: {
    name?: string
    visible?: boolean
    color?: string
    colorMode?: ReferenceColorMode
    layers?: readonly string[]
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
  if (raw['colorMode'] !== undefined) {
    if (raw['colorMode'] !== 'layer' && raw['colorMode'] !== 'custom') {
      return {
        ok: false,
        response: failure(
          400,
          'reference-options-invalid',
          'options.colorMode 只能是 "layer"（按图层色）或 "custom"（统一自定义色）。',
          'options.colorMode',
        ),
      }
    }
    options.colorMode = raw['colorMode']
  }
  if (raw['layers'] !== undefined) {
    try {
      const layers = stringArrayOf(raw['layers'], 'options.layers', { nonEmpty: true })
      if (layers === undefined) throw new TypeError('options.layers 不能为空。')
      options.layers = layers
    } catch (error) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-options-invalid',
          `${messageOf(error)} 至少选择一个图层；不传 layers 表示全部图层。`,
          'options.layers',
        ),
      }
    }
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

/** `$INSUNITS` 建议 / 用户显式单位 → 实际 unitScale + 需要告知的告警。 */
function resolveReferenceUnitScale(
  document: DraftDocument,
  requested: number | undefined,
): { readonly unitScale: number; readonly warnings: readonly string[] } {
  if (requested !== undefined) return { unitScale: requested, warnings: [] }
  const suggestion = unitScaleFromInsunits(document.insunits)
  if (suggestion !== null) return { unitScale: suggestion, warnings: [] }
  return {
    unitScale: 1,
    warnings: [
      document.insunits === undefined || document.insunits === 0
        ? '图纸没有写 $INSUNITS（无单位）：参照缺省按 1 个图纸单位 = 1 米处理，请确认图纸单位。'
        : `图纸的 $INSUNITS=${document.insunits} 没有对应的米制换算：参照缺省按 1 处理，请手动指定单位比例。`,
    ],
  }
}

/** 顶层图元种类计数（只列出现过的 kind，按契约顺序，额外 kind 字典序）。 */
function topLevelKindCounts(entities: readonly DraftEntity[]): Record<string, number> {
  const counts = new Map<string, number>()
  for (const entity of entities) {
    const kind = typeof entity.kind === 'string' ? entity.kind : 'other'
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const result: Record<string, number> = {}
  for (const kind of DRAFT_ENTITY_KINDS) {
    const count = counts.get(kind)
    if (count !== undefined && count > 0) result[kind] = count
  }
  const known = new Set<string>(DRAFT_ENTITY_KINDS)
  for (const kind of [...counts.keys()].filter((name) => !known.has(name)).sort()) {
    result[kind] = counts.get(kind) ?? 0
  }
  return result
}

interface GeometryItemBuild {
  readonly item: ReferenceGeometryItem
  readonly availableLayers?: readonly string[]
  /** 解析成功（即使选中的图层过滤后为空）；用于 reload 更新可用图层清单。 */
  readonly parsed: boolean
}

function geometryItemBase(record: ReferenceRecord) {
  return {
    id: record.id,
    name: record.name,
    format: record.format,
    visible: record.visible,
    color: record.color,
  }
}

function emptyGeometryItemFields() {
  return {
    layers: [] as readonly ReferenceLayerGeometry[],
    texts: [] as readonly ReferenceTextItem[],
    segmentCount: 0,
    textCount: 0,
    skipped: skippedEmpty(),
  }
}

/**
 * 读文件 → 解析 → 生成一个参照的几何条目。
 *
 * `ignoreVisibility` 只给「重新解析」用：隐藏的参照也读文件并报告真实解析
 * 结果（管理器要能确认缺失文件已恢复）；普通几何请求仍然跳过隐藏参照。
 */
async function geometryItemBuildOf(
  ctx: ReferenceRequestContext,
  resolved: ResolvedWorkspace,
  record: ReferenceRecord,
  options: { readonly ignoreVisibility?: boolean } = {},
): Promise<GeometryItemBuild> {
  const base = geometryItemBase(record)
  const storedAvailable =
    record.availableLayers === undefined
      ? {}
      : { availableLayers: record.availableLayers }
  if (options.ignoreVisibility !== true && !record.visible) {
    return {
      item: {
        ...base,
        status: 'hidden',
        ...emptyGeometryItemFields(),
        ...storedAvailable,
        warnings: [],
      },
      ...(record.availableLayers === undefined
        ? {}
        : { availableLayers: record.availableLayers }),
      parsed: false,
    }
  }
  const bytes = await readReferenceBytes(ctx, resolved, record)
  if (bytes.ok !== true) {
    return {
      item: {
        ...base,
        status: 'error',
        code: bytes.code,
        message: bytes.message,
        ...emptyGeometryItemFields(),
        ...storedAvailable,
        warnings: [bytes.message],
      },
      ...(record.availableLayers === undefined
        ? {}
        : { availableLayers: record.availableLayers }),
      parsed: false,
    }
  }
  const parserResolution = parserFor(ctx, record.format)
  if (parserResolution.ok !== true) {
    return {
      item: {
        ...base,
        status: 'error',
        code: parserResolution.code,
        message: parserResolution.message,
        hints: parserResolution.hints,
        ...emptyGeometryItemFields(),
        ...storedAvailable,
        warnings: [parserResolution.message],
      },
      ...(record.availableLayers === undefined
        ? {}
        : { availableLayers: record.availableLayers }),
      parsed: false,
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
      item: {
        ...base,
        status: 'error',
        code,
        message: parsed.body.error.message,
        ...emptyGeometryItemFields(),
        ...storedAvailable,
        warnings: [parsed.body.error.message],
      },
      ...(record.availableLayers === undefined
        ? {}
        : { availableLayers: record.availableLayers }),
      parsed: false,
    }
  }
  let geometry: ReferenceGeometryResult
  try {
    geometry = buildReferenceGeometry(parsed.value.document, record.transform, {
      ...(record.layers === undefined ? {} : { layers: record.layers }),
      colorMode:
        record.colorMode ??
        (record.color.toLowerCase() === DEFAULT_REFERENCE_COLOR.toLowerCase()
          ? 'layer'
          : 'custom'),
      customColor: record.color,
    })
  } catch (error) {
    if (error instanceof ReferenceGeometryError) {
      return {
        item: {
          ...base,
          status: 'error',
          code: error.code,
          message: error.message,
          ...emptyGeometryItemFields(),
          ...storedAvailable,
          warnings: [error.message],
        },
        ...(record.availableLayers === undefined
          ? {}
          : { availableLayers: record.availableLayers }),
        parsed: false,
      }
    }
    throw error
  }
  const availableLayers = geometry.availableLayers.map((layer) => layer.name)
  if (geometry.segmentCount === 0 && geometry.textCount === 0) {
    return {
      item: {
        ...base,
        status: 'error',
        code: 'reference-empty-geometry',
        message: '参照文件里没有可显示的线框几何（当前图层过滤 / 图纸内容为空）。',
        layers: geometry.layers,
        texts: geometry.texts,
        segmentCount: 0,
        textCount: 0,
        availableLayers,
        skipped: geometry.skipped,
        warnings: geometry.warnings,
      },
      availableLayers,
      parsed: true,
    }
  }
  return {
    item: {
      ...base,
      status: 'ok',
      layers: geometry.layers,
      texts: geometry.texts,
      segmentCount: geometry.segmentCount,
      textCount: geometry.textCount,
      availableLayers,
      skipped: geometry.skipped,
      warnings: geometry.warnings,
    },
    availableLayers,
    parsed: true,
  }
}

async function geometryItemOf(
  ctx: ReferenceRequestContext,
  resolved: ResolvedWorkspace,
  record: ReferenceRecord,
): Promise<ReferenceGeometryItem> {
  return (await geometryItemBuildOf(ctx, resolved, record)).item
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
  const sourceFormat = formatOfSource(read)
  if (sourceFormat === null) {
    return failure(
      400,
      'reference-format-unsupported',
      `不支持的文件格式「${extname(basename(read.path ?? read.name)) || '（无扩展名）'}」：只接受 .dxf / .dwg。`,
      'source',
    )
  }
  const { format, fileName: sourceFileName } = sourceFormat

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
  const resolvedUnit = resolveReferenceUnitScale(document, options.unitScale)
  const unitScale = resolvedUnit.unitScale
  const warnings: string[] = [...resolvedUnit.warnings]
  const transform: ReferenceTransform = {
    unitScale,
    origin: options.origin ?? [0, 0, 0],
    rotation: options.rotation ?? 0,
  }
  const color = options.color ?? DEFAULT_REFERENCE_COLOR
  const colorMode = resolveColorMode(options.colorMode, color)
  let geometry: ReferenceGeometryResult
  try {
    geometry = buildReferenceGeometry(document, transform, {
      ...(options.layers === undefined ? {} : { layers: options.layers }),
      colorMode,
      customColor: color,
    })
  } catch (error) {
    if (error instanceof ReferenceGeometryError) {
      return failure(422, error.code, error.message, 'file')
    }
    throw error
  }
  for (const warning of geometry.warnings) {
    if (!warnings.includes(warning)) warnings.push(warning)
  }
  if (options.layers !== undefined) {
    const available = new Set(geometry.availableLayers.map((layer) => layer.name))
    const unknown = options.layers.filter((name) => !available.has(name))
    if (unknown.length > 0) {
      return failure(
        400,
        'reference-layers-unknown',
        `选中的图层在图纸里不存在：${unknown.slice(0, 8).join('、')}${unknown.length > 8 ? '…' : ''}。`,
        'options.layers',
      )
    }
  }
  if (geometry.segmentCount === 0 && geometry.textCount === 0) {
    return failure(
      422,
      'reference-empty-geometry',
      '文件里没有可显示的线框几何（当前图层过滤 / 支持范围下为空）；参照未导入。',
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
    color,
    colorMode,
    ...(options.layers === undefined ? {} : { layers: options.layers }),
    availableLayers: geometry.availableLayers.map((layer) => layer.name),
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
        textCount: geometry.textCount,
        layerCount: geometry.layers.length,
        availableLayers: geometry.availableLayers.map((layer) => layer.name),
        skipped: geometry.skipped,
        ...(resolved.kind === 'disk' ? { sidecar: REFERENCES_SIDECAR_FILE_NAME } : {}),
      },
    }
  } catch (error) {
    return caughtFailure(error)
  }
}

/**
 * `POST /api/struct/references/scan`：解析来源并返回预览事实（**不持久化**）。
 *
 * 预览与导入口径一致：同一解析器、同一单位建议、同一几何 builder（因此
 * 图层 / 线段 / 文字 / 跳过统计不会和确认导入后的结果漂移）。只读来源：
 * 不写 sidecar、不复制绑定文件、不要求 workspace。
 */
export async function referenceScanRequest(
  ctx: ReferenceRequestContext,
  input: { readonly payload: unknown },
): Promise<ReferenceResponse<ReferenceScanSuccessBody>> {
  const payload = input.payload
  if (!isRecord(payload)) {
    return failure(
      400,
      'reference-body-invalid',
      '请求体必须是 JSON 对象：{ source: FileSource }。',
      'body',
    )
  }
  const sourceInput = payload['source']
  if (sourceInput === undefined || sourceInput === null) {
    return failure(400, 'reference-source-missing', '缺少 source：请发送 FileSource。', 'source')
  }
  const read = await readFileSource(sourceInput, {
    capabilities: ctx.capabilities,
    maxBytes: MAX_REFERENCE_BYTES,
  })
  if (read.ok !== true) {
    return failure(read.error.status, read.error.code, read.error.message, 'source')
  }
  if (read.bytes.byteLength === 0) {
    return failure(400, 'reference-file-empty', '文件是空的（0 字节）；请重新选择 .dxf / .dwg 文件。', 'file')
  }
  const sourceFormat = formatOfSource(read)
  if (sourceFormat === null) {
    return failure(
      400,
      'reference-format-unsupported',
      `不支持的文件格式「${extname(basename(read.path ?? read.name)) || '（无扩展名）'}」：只接受 .dxf / .dwg。`,
      'source',
    )
  }
  const { format, fileName } = sourceFormat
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
    return failure(400, code, parsed.body.error.message, 'file')
  }
  const document = parsed.value.document
  const unitSuggestion = unitScaleFromInsunits(document.insunits)
  const unitScaleUsed = unitSuggestion ?? 1
  const warnings: string[] = []
  if (unitSuggestion === null) {
    warnings.push(...resolveReferenceUnitScale(document, undefined).warnings)
  }
  let geometry: ReferenceGeometryResult
  try {
    geometry = buildReferenceGeometry(
      document,
      { unitScale: unitScaleUsed, origin: [0, 0, 0], rotation: 0 },
      { colorMode: 'layer' },
    )
  } catch (error) {
    if (error instanceof ReferenceGeometryError) {
      return failure(422, error.code, error.message, 'file')
    }
    throw error
  }
  for (const warning of geometry.warnings) {
    if (!warnings.includes(warning)) warnings.push(warning)
  }
  if (geometry.segmentCount === 0 && geometry.textCount === 0) {
    return failure(
      422,
      'reference-empty-geometry',
      '文件里没有可显示的线框几何（只支持 line / polyline / circle / arc / ellipse / spline / hatch 边界 / text / mtext / dimension 与块插入）。',
      'file',
      { warnings },
    )
  }
  const entities = document.entities()
  return {
    status: 200,
    body: {
      ok: true,
      file: {
        name: baseNameOfPath(fileName),
        format,
        insunits: document.insunits ?? null,
        unitScaleSuggestion: unitSuggestion,
        entityCount: entities.length,
      },
      unitScaleUsed,
      layers: referenceLayerStatsOf(geometry),
      kinds: topLevelKindCounts(entities),
      segmentCount: geometry.segmentCount,
      textCount: geometry.textCount,
      skipped: geometry.skipped,
      warnings,
    },
  }
}

interface NormalizedPatch {
  readonly visible?: boolean
  readonly name?: string
  readonly color?: string
  readonly colorMode?: ReferenceColorMode
  readonly layers?: readonly string[]
  readonly unitScale?: number
  readonly origin?: readonly [number, number, number]
  readonly rotation?: number
}

function normalizePatch(raw: unknown): { readonly ok: true; readonly patch: NormalizedPatch } | { readonly ok: false; readonly response: ReferenceResponse<never> } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      response: failure(
        400,
        'reference-patch-invalid',
        '请求体必须是对象：{ visible?, name?, color?, colorMode?, layers?, unitScale?, origin?, rotation? }。',
        'body',
      ),
    }
  }
  const allowed = new Set([
    'visible',
    'name',
    'color',
    'colorMode',
    'layers',
    'unitScale',
    'origin',
    'rotation',
  ])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-patch-invalid',
          `字段 ${key} 不支持；参照允许改 visible / name / color / colorMode / layers / unitScale / origin / rotation。`,
          key,
        ),
      }
    }
  }
  const patch: {
    visible?: boolean
    name?: string
    color?: string
    colorMode?: ReferenceColorMode
    layers?: readonly string[]
    unitScale?: number
    origin?: readonly [number, number, number]
    rotation?: number
  } = {}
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
  if (raw['colorMode'] !== undefined) {
    if (raw['colorMode'] !== 'layer' && raw['colorMode'] !== 'custom') {
      return {
        ok: false,
        response: failure(
          400,
          'reference-patch-invalid',
          'colorMode 只能是 "layer"（按图层色）或 "custom"（统一自定义色）。',
          'colorMode',
        ),
      }
    }
    patch.colorMode = raw['colorMode']
  }
  if (raw['layers'] !== undefined) {
    try {
      const layers = stringArrayOf(raw['layers'], 'layers', { nonEmpty: true })
      if (layers === undefined) throw new TypeError('layers 不能为空。')
      patch.layers = layers
    } catch (error) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-patch-invalid',
          `${messageOf(error)} 至少保留一个图层（隐藏整条参照请用 visible:false）。`,
          'layers',
        ),
      }
    }
  }
  if (raw['unitScale'] !== undefined) {
    if (!isFiniteNumber(raw['unitScale']) || !(raw['unitScale'] > 0)) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-patch-invalid',
          'unitScale 必须是 > 0 的有限数（1 个图纸单位 = 多少米）。',
          'unitScale',
        ),
      }
    }
    patch.unitScale = raw['unitScale']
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
          'reference-patch-invalid',
          'origin 必须是 3 个有限数 [x,y,z]（米）。',
          'origin',
        ),
      }
    }
    patch.origin = [origin[0] as number, origin[1] as number, origin[2] as number]
  }
  if (raw['rotation'] !== undefined) {
    if (!isFiniteNumber(raw['rotation'])) {
      return {
        ok: false,
        response: failure(
          400,
          'reference-patch-invalid',
          'rotation 必须是有限数（弧度，绕世界 Z 轴逆时针）。',
          'rotation',
        ),
      }
    }
    patch.rotation = raw['rotation']
  }
  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      response: failure(
        400,
        'reference-patch-empty',
        'patch 不能为空：至少提供 visible / name / color / colorMode / layers / unitScale / origin / rotation 之一。',
        'body',
      ),
    }
  }
  return { ok: true, patch }
}

/** 旧记录没有 colorMode 时按颜色是否改过来推断（与 sidecar 解析同一口径）。 */
function colorModeOfRecord(record: ReferenceRecord): ReferenceColorMode {
  if (record.colorMode !== undefined) return record.colorMode
  return record.color.toLowerCase() === DEFAULT_REFERENCE_COLOR.toLowerCase()
    ? 'layer'
    : 'custom'
}

/** 把校验过的 patch 应用到记录（transform 是嵌套字段，不能直接 spread patch）。 */
function applyReferencePatch(record: ReferenceRecord, patch: NormalizedPatch): ReferenceRecord {
  const color = patch.color ?? record.color
  const colorMode =
    patch.colorMode !== undefined
      ? patch.colorMode
      : patch.color !== undefined
        ? 'custom'
        : colorModeOfRecord(record)
  return {
    ...record,
    ...(patch.visible === undefined ? {} : { visible: patch.visible }),
    ...(patch.name === undefined ? {} : { name: patch.name }),
    color,
    colorMode,
    ...(patch.layers === undefined ? {} : { layers: patch.layers }),
    transform: {
      unitScale: patch.unitScale ?? record.transform.unitScale,
      origin: patch.origin ?? record.transform.origin,
      rotation: patch.rotation ?? record.transform.rotation,
    },
  }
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
        const next: ReferenceRecord = applyReferencePatch(records[index]!, normalized.patch)
        writeSidecarRecords(resolved.dir, [...records.slice(0, index), next, ...records.slice(index + 1)])
        return next
      }
      const records = ctx.session.list(resolved.workspace)
      const index = records.findIndex((record) => record.id === id)
      if (index < 0) {
        throw new StructReferenceError('reference-not-found', `参照不存在：${id}。`, 404, 'id')
      }
      const next: ReferenceRecord = applyReferencePatch(records[index]!, normalized.patch)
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
 * `POST /api/struct/references/:id/reload?workspace=…`：重新读取 / 解析文件。
 *
 * 不依赖「首次导入」：外部文件更新、缺失后恢复都通过这里重新读取。解析成功
 * 时把图纸最新的可用图层写回 sidecar（供图层开关使用），并返回当前几何
 * （复用和 `/geometry` 同一份 builder）；隐藏的参照也解析，管理器可据此确认
 * 恢复情况。文件缺失 / 解析器不可用 / 解析失败以 `geometry.status:'error'`
 * 明确返回（不是静默空白成功）。
 */
export async function referenceReloadRequest(
  ctx: ReferenceRequestContext,
  input: { readonly workspace: unknown; readonly id: unknown },
): Promise<ReferenceResponse<ReferenceReloadSuccessBody>> {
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
    const records =
      resolved.kind === 'disk'
        ? readSidecarRecords(resolved.dir)
        : ctx.session.list(resolved.workspace)
    const record = records.find((item) => item.id === id)
    if (record === undefined) {
      throw new StructReferenceError('reference-not-found', `参照不存在：${id}。`, 404, 'id')
    }
    const build = await geometryItemBuildOf(ctx, resolved, record, {
      ignoreVisibility: true,
    })
    let updated = record
    if (build.parsed && build.availableLayers !== undefined) {
      const availableLayers = build.availableLayers
      updated = await serializeWorkspace(workspace, () => {
        const currentRecords =
          resolved.kind === 'disk'
            ? readSidecarRecords(resolved.dir)
            : ctx.session.list(resolved.workspace)
        const index = currentRecords.findIndex((item) => item.id === id)
        if (index < 0) {
          throw new StructReferenceError('reference-not-found', `参照不存在：${id}。`, 404, 'id')
        }
        const current = currentRecords[index]!
        const next: ReferenceRecord = { ...current, availableLayers }
        if (resolved.kind === 'disk') {
          writeSidecarRecords(resolved.dir, [
            ...currentRecords.slice(0, index),
            next,
            ...currentRecords.slice(index + 1),
          ])
        } else {
          ctx.session.replace(resolved.workspace, [
            ...currentRecords.slice(0, index),
            next,
            ...currentRecords.slice(index + 1),
          ])
        }
        return next
      })
    }
    const view = await referenceViewOf(ctx, resolved, updated)
    return {
      status: 200,
      body: {
        ok: true,
        workspace,
        persistent: resolved.kind === 'disk',
        reference: view,
        geometry: build.item,
        ...(resolved.kind === 'disk' ? { sidecar: REFERENCES_SIDECAR_FILE_NAME } : {}),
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
