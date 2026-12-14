/**
 * **工作区根目录注册表**：用户可添加 / 改名 / 移除的"根命名空间"。
 *
 * ## 为什么需要多个根
 *
 * 之前磁盘项目只有**一个**根（`BIO_WORKSPACE_DIR`）：文件管理器只能浏览它，
 * 新建项目只能建在它里面。真实工作里"项目"分散在几个盘位（工作盘、资料盘、
 * 临时验收目录），只有一个根就意味着要不断改环境变量、重启服务。
 *
 * 本模块把它拆成两层：
 *
 *  1. **注册表**（服务端权威）：`{ id, name, path }` 的列表，持久化在
 *     `DATA_DIR/workspace-roots.json`；增删改都经服务端校验，写盘是原子的；
 *  2. **id 命名空间**：磁盘项目 id 从 `fs:<相对路径>` 变成
 *     `<根 id>:<相对 POSIX 路径>`（如 `default:测试项目`、`work:子目录/项目`）。
 *
 * 旧 id `fs:<相对路径>` **仍然可用**，一律解析到 default 根——这是"旧项目不丢"
 * 的落点：项目文件没动、`project.json` 没动，只是列表里显示的新 id 带根前缀。
 *
 * ## 默认根与 `BIO_WORKSPACE_DIR` 的语义
 *
 * - 没有配置文件时，用 `BIO_WORKSPACE_DIR`（已设置）或 `~/bio-projects`
 *   **播种**一个 `id=default` 的根；目录不存在就 `mkdir -p`。
 * - **有配置文件时不再看环境变量**：环境变量只影响"第一次播种"。否则运维改一次
 *   env 就会把用户自己加的根覆盖掉——那是静默的数据丢失。
 * - 播种目录创建失败**不崩进程**：根照常登记，接口返回 `exists:false` 与可读
 *   原因，用户可以在设置里改路径或手动创建。
 *
 * ## 安全边界
 *
 * - 根路径必须真实存在、是目录、可写；`realpath` 之后不允许是文件系统根 `/`
 *   或用户主目录本身（明显危险的误操作）；
 * - 同一个 canonical 路径只能登记一次（否则一份项目会被列出两次）；
 * - **移除根只取消挂载，绝不删除文件**（本模块没有任何删除目录的调用）；
 * - default 根不允许移除：旧 `fs:` id 的解析锚在它上面，删掉会让"旧项目仍然
 *   能打开"这条兼容契约失效。改名 / 改路径仍然可以。
 *
 * ## 嵌套
 *
 * 允许一个根在另一个根里面（例如 `~/bio-projects` 与 `~/bio-projects/2026`
 * 各登记一次）。代价是同一个项目会在两条扫描路径下出现，所以发现时按
 * **canonical 路径去重**（先到先得）并给出 warning，而不是悄悄列两遍。
 */

import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'

import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import {
  WorkspaceProjectError,
  PROJECT_FILE_NAME,
  discoverProjectWorkspaces,
  isProjectWorkspaceId,
  normalizeProjectRelativePath,
  projectRelativePathOf,
  projectWorkspaceId,
  readProjectWorkspace,
  saveProjectWorkspace,
} from './workspace-projects.ts'
import type { LoadedProjectWorkspace, ProjectWorkspaceInfo } from './workspace-projects.ts'

/** 根配置文件名（在 `DATA_DIR` 下）。 */
export const WORKSPACE_ROOTS_FILE_NAME = 'workspace-roots.json'

/** 配置文件版本（改结构时递增；读到别的版本按"不认识"处理）。 */
export const WORKSPACE_ROOTS_VERSION = 1

/** 默认根 id：旧 `fs:` id 的解析锚点，也是没配根时的兜底。 */
export const DEFAULT_ROOT_ID = 'default'

/** 默认根显示名。 */
export const DEFAULT_ROOT_NAME = '项目'

/** 根 id 形状：小写字母开头，字母 / 数字 / `-`，≤ 32 字符。 */
export const ROOT_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u

/** 根显示名最大长度（按 Unicode 码点）。 */
export const ROOT_NAME_MAX_LENGTH = 60

/** 控制字符（含空字节）：显示名里不允许。 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u

/** 保留 id：`fs` 与旧 id 前缀冲突，不能当根 id。 */
const RESERVED_ROOT_IDS = new Set(['fs'])

/** 一个根目录。`path` 是 **canonical 绝对路径**（新增/改路径时 realpath 过）。 */
export interface WorkspaceRoot {
  readonly id: string
  readonly name: string
  readonly path: string
}

/** 某个根目录的运行时状态（接口返给设置页 / 文件管理器）。 */
export interface WorkspaceRootStatus extends WorkspaceRoot {
  /** 是不是 default 根（界面据此显示"默认"徽标并禁止移除）。 */
  readonly isDefault: boolean
  /** 目录当前是否存在（配置里登记过、后来被删掉也会是 false）。 */
  readonly exists: boolean
  /** 目录当前是否可写（只读挂载 / 权限不足时为 false）。 */
  readonly writable: boolean
  /** 该根下发现的磁盘项目数（发现失败时为 0，原因见 `error`）。 */
  readonly projectCount: number
  /** 不可用时的可读原因（设置页原样显示）。 */
  readonly error?: string
}

/** 注册表快照：接口 `/api/workspace/roots` 的响应主体。 */
export interface WorkspaceRootsSnapshot {
  readonly roots: readonly WorkspaceRootStatus[]
  /** default 根的 id；理论上恒为 {@link DEFAULT_ROOT_ID}（default 根不可移除）。 */
  readonly defaultRootId: string | undefined
  /** 初始化 / 扫描 / 嵌套等问题的可读说明。 */
  readonly warnings: readonly string[]
  /** 配置文件路径（设置页显示"改到哪去了"）。 */
  readonly configPath: string
}

/** 根注册表对外可读的错误码；HTTP 层按 `status` 映射状态码。 */
export type WorkspaceRootErrorCode =
  | 'workspace-root-invalid'
  | 'workspace-root-unknown'
  | 'workspace-root-not-found'
  | 'workspace-root-duplicate'
  | 'workspace-root-in-use'
  | 'workspace-root-default-protected'
  | 'workspace-roots-write-failed'

/** 根注册表的失败。`message` 是可操作的中文原因（界面原样显示）。 */
export class WorkspaceRootError extends Error {
  readonly code: WorkspaceRootErrorCode
  readonly status: number
  readonly field: string | undefined

  constructor(
    code: WorkspaceRootErrorCode,
    message: string,
    status: number,
    field?: string,
  ) {
    super(message)
    this.name = 'WorkspaceRootError'
    this.code = code
    this.status = status
    this.field = field
  }
}

/** 任意异常 → 一行可读文本（`String` 对畸形对象可能抛）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function rootInvalid(message: string, field = 'path'): WorkspaceRootError {
  return new WorkspaceRootError('workspace-root-invalid', message, 400, field)
}

/** 路径是否在（已 realpath 的）目录内（含目录本身；精确路径段判定，不误拒 `..foo`）。 */
function isInside(realParent: string, candidate: string): boolean {
  const rest = relative(realParent, candidate)
  return (
    rest === '' ||
    (rest !== '..' && !rest.startsWith('../') && !rest.startsWith('..\\') && !isAbsolute(rest))
  )
}

/** 目录/文件当前是否可写（用 `access` 而不是尝试写文件：只读挂载上写测试会有副作用）。 */
function isWritableNow(path: string): boolean {
  try {
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 是否文件系统根目录：POSIX 的 `/`、Windows 的盘根 `C:\`、UNC 共享根
 * `\\server\share\`。不要用 `sep` 比较——Windows 的 `sep` 是 `\`，而盘根是 `C:\`，
 * 只比 `\` 会漏掉真正危险的盘根。
 */
function isFilesystemRoot(candidate: string): boolean {
  return parse(candidate).root === candidate
}

/** realpath；失败时退回 `resolve` 后的字面路径（只用于比较，不用于返回给界面）。 */
function canonicalOrSelf(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** 根 id 是否合法（语法层）。 */
export function isWorkspaceRootId(value: unknown): boolean {
  if (typeof value !== 'string') return false
  if (!ROOT_ID_PATTERN.test(value)) return false
  return !RESERVED_ROOT_IDS.has(value)
}

/**
 * 工作区 id 是不是"磁盘项目 id"（新 `<根 id>:<相对路径>` 或旧 `fs:<相对路径>`）。
 *
 * 只做语法判断：根是否**存在**由 `locate` 回答。夹具 id（`portal-frame` 等）
 * 不含冒号，因此不会被误判。
 */
export function isWorkspaceProjectId(id: unknown): boolean {
  if (typeof id !== 'string') return false
  if (isProjectWorkspaceId(id)) return true
  const index = id.indexOf(':')
  if (index <= 0) return false
  return isWorkspaceRootId(id.slice(0, index))
}

/** `<根 id>:<相对路径>` → 根 id / 相对路径；不是该形状返回 `undefined`。 */
export function splitWorkspaceProjectId(
  id: unknown,
): { readonly rootId: string; readonly relPath: string } | undefined {
  if (typeof id !== 'string') return undefined
  if (isProjectWorkspaceId(id)) return undefined
  const index = id.indexOf(':')
  if (index <= 0) return undefined
  const rootId = id.slice(0, index)
  if (!isWorkspaceRootId(rootId)) return undefined
  return { rootId, relPath: id.slice(index + 1) }
}

/** 根 id + 相对路径 → 规范工作区 id。 */
export function workspaceProjectIdOf(rootId: string, relPath: string): string {
  return `${rootId}:${relPath}`
}

/** 相对路径是否在根外（空串表示根本身；`..` 开头表示逃出根）。 */
function pathEscapesRoot(relPath: string): boolean {
  return (
    relPath === '' ||
    relPath === '..' ||
    relPath.startsWith('../') ||
    relPath.startsWith('..\\') ||
    isAbsolute(relPath)
  )
}

/**
 * M3：本机文件路径 → 它所属的磁盘项目工作区 id。
 *
 * 只在文件位于某个已注册根下、且与它同目录有 `project.json`（即它属于一个
 * 真实磁盘项目）时返回 `<rootId>:<项目相对路径>`；其它情况返回 `undefined`。
 * 这样"按本机路径打开项目里的文件"得到的文档身份可以同时带上文件路径与
 * `workspaceId`（保存仍写回原文件路径，不会悄悄改成写 project.json）。
 *
 * 根本身不作为项目（与 `discoverProjectWorkspaces` 的发现口径一致）。
 */
export function workspaceIdForLocalFilePath(
  roots: readonly WorkspaceRoot[],
  filePath: string,
): string | undefined {
  for (const root of roots) {
    const relFile = relative(root.path, filePath)
    if (relFile === '' || pathEscapesRoot(relFile)) continue
    const dir = dirname(filePath)
    const relDir = relative(root.path, dir)
    if (relDir === '' || pathEscapesRoot(relDir)) continue
    if (!existsSync(join(dir, PROJECT_FILE_NAME))) continue
    const projectRel = relDir.replace(/\\/gu, '/')
    return workspaceProjectIdOf(root.id, projectRel)
  }
  return undefined
}

/** 校验根显示名并返回去空白后的名字。 */
export function validateRootName(raw: unknown): string {
  if (typeof raw !== 'string') throw rootInvalid('根目录名称必须是字符串。', 'name')
  const name = raw.trim()
  if (name === '') throw rootInvalid('根目录名称不能为空。', 'name')
  if ([...name].length > ROOT_NAME_MAX_LENGTH) {
    throw rootInvalid(
      `根目录名称最多 ${ROOT_NAME_MAX_LENGTH} 个字符（当前 ${[...name].length} 个）。`,
      'name',
    )
  }
  if (CONTROL_CHARS.test(name)) throw rootInvalid('根目录名称不能包含控制字符。', 'name')
  return name
}

/** 校验根 id；`undefined` / 空串表示"自动生成"。 */
function validateRootIdInput(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') throw rootInvalid('根 id 必须是字符串。', 'id')
  const id = raw.trim()
  if (id === '') return undefined
  if (!isWorkspaceRootId(id)) {
    throw rootInvalid(
      `根 id 不合法：${id}；只允许小写字母开头的字母 / 数字 / -（最多 32 个字符），` +
        '且不能是保留字 fs。',
      'id',
    )
  }
  return id
}

/**
 * 把用户输入的根路径校验成 canonical 绝对路径。
 *
 * 拒绝顺序有讲究：先词法（绝对路径、空字节），再存在性 / 目录，最后危险位置与
 * 可写性。错误消息告诉用户**下一步做什么**，而不只是"无效"。
 */
function validateRootPath(raw: unknown, homeDir: string): string {
  if (typeof raw !== 'string') throw rootInvalid('根目录路径必须是字符串。')
  const input = raw.trim()
  if (input === '') throw rootInvalid('根目录路径不能为空。')
  if (input.includes('\0')) throw rootInvalid('根目录路径包含空字节，已拒绝。')
  if (!isAbsolute(input)) {
    throw rootInvalid(`根目录必须是绝对路径：${input}；例如 /home/用户名/bio-projects。`)
  }
  const absolute = resolve(input)
  let canonical: string
  try {
    canonical = realpathSync(absolute)
  } catch (error) {
    throw new WorkspaceRootError(
      'workspace-root-not-found',
      `根目录不存在或无法访问：${absolute}（${messageOf(error)}）；` +
        '请先创建该目录，或选择一个已存在的文件夹。',
      400,
      'path',
    )
  }
  let isDirectory = false
  try {
    isDirectory = statSync(canonical).isDirectory()
  } catch (error) {
    throw new WorkspaceRootError(
      'workspace-root-not-found',
      `无法访问根目录：${absolute}（${messageOf(error)}）。`,
      400,
      'path',
    )
  }
  if (!isDirectory) {
    throw rootInvalid(`根目录必须是文件夹，而不是文件：${absolute}。`)
  }
  if (isFilesystemRoot(canonical)) {
    throw rootInvalid(
      `不能把文件系统根目录（${canonical}）作为工作区根；请选择一个具体的工作目录。`,
    )
  }
  const home = canonicalOrSelf(homeDir)
  if (canonical === home) {
    throw rootInvalid(
      `不能把用户主目录本身作为工作区根：${canonical}；请使用它的子目录（例如 ~/bio-projects）。`,
    )
  }
  if (!isWritableNow(canonical)) {
    throw rootInvalid(
      `根目录不可写：${canonical}；请在系统里给它写权限（或换一个有写权限的目录）。`,
    )
  }
  return canonical
}

/** 名字 → 根 id（ASCII 名字直接 slug；中文名等退回 `root-<n>`）。 */
function slugFromName(name: string): string | undefined {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  if (ascii === '' || !/^[a-z]/u.test(ascii)) return undefined
  if (!isWorkspaceRootId(ascii)) return undefined
  return ascii
}

/**
 * 在现有 id 集合里找一个没用过的自动 id。
 *
 * 数字从 2 起：`root-1` 容易被误读成"默认根"（默认根的 id 是 `default`），
 * 从 2 开始对用户更不容易产生歧义。
 */
function nextAutoRootId(existing: ReadonlySet<string>): string {
  let index = 2
  while (existing.has(`root-${index}`)) index += 1
  return `root-${index}`
}

/* ───────────────────────── 默认根播种 ───────────────────────── */

interface SeededRoot {
  readonly root: WorkspaceRoot
  readonly warnings: readonly string[]
}

/**
 * 播种默认根：`BIO_WORKSPACE_DIR` 优先，否则 `~/bio-projects`；目录不存在则建。
 *
 * 创建失败**不抛**：默认根仍然登记（`exists:false`），接口把原因返回给设置页。
 * 直接让进程起不来会让"用户把 env 指到一个已删除目录"这种小事变成停机事故。
 */
function seedDefaultRoot(seedPath: string | undefined, homeDir: string): SeededRoot {
  const warnings: string[] = []
  const rawPath =
    typeof seedPath === 'string' && seedPath.trim() !== ''
      ? resolve(seedPath.trim())
      : join(homeDir, 'bio-projects')

  let canonical = rawPath
  try {
    canonical = realpathSync(rawPath)
  } catch {
    // 不存在（或不可访问）：尝试按需创建。`mkdir -p` 语义，允许父目录不存在。
    try {
      mkdirSync(rawPath, { recursive: true })
      canonical = realpathSync(rawPath)
    } catch (error) {
      warnings.push(
        `默认根目录创建失败（${rawPath}）：${messageOf(error)}；` +
          '根已登记但当前不可用，请在「设置 → 工作区根目录」里改路径，或手动创建该目录。',
      )
    }
  }

  // 已在磁盘上但不是目录（例如同名文件）：保留登记、明确报告，不删用户的东西。
  try {
    if (existsSync(canonical) && !statSync(canonical).isDirectory()) {
      warnings.push(
        `默认根路径存在但不是文件夹：${canonical}；请在设置里改到一个目录（不会自动删除该文件）。`,
      )
    }
  } catch {
    // 刚刚 realpath 成功；这里失败只可能是竞态，交给接口的 exists 状态呈现。
  }

  return {
    root: { id: DEFAULT_ROOT_ID, name: DEFAULT_ROOT_NAME, path: canonical },
    warnings,
  }
}

/* ───────────────────────── 持久化 ───────────────────────── */

/** 写配置文件（同目录临时文件 + rename，失败时删临时文件）。 */
function writeRootsFile(configPath: string, roots: readonly WorkspaceRoot[]): void {
  const dir = dirname(configPath)
  const tmpFile = join(
    dir,
    `.${basename(configPath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  const text = `${JSON.stringify({ version: WORKSPACE_ROOTS_VERSION, roots }, null, 2)}\n`
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(tmpFile, text, 'utf8')
    renameSync(tmpFile, configPath)
  } catch (error) {
    try {
      if (existsSync(tmpFile)) unlinkSync(tmpFile)
    } catch {
      // 清理失败不能盖住原始错误：下面报的是"为什么没写进去"。
    }
    throw new WorkspaceRootError(
      'workspace-roots-write-failed',
      `写入工作区根配置失败（${configPath}）：${messageOf(error)}；本次改动未生效。`,
      500,
      'roots',
    )
  }
}

/** 配置文件坏到无法使用时的备份路径（保留现场，不静默丢弃）。 */
function backupBrokenConfig(configPath: string, warnings: string[]): void {
  const backup = `${configPath}.bad-${Date.now()}`
  try {
    renameSync(configPath, backup)
    warnings.push(
      `工作区根配置文件损坏或不支持的版本，已备份为 ${backup}，` +
        '并使用默认根重新初始化。如需恢复旧配置，请修好后改回原文件名。',
    )
  } catch (error) {
    warnings.push(
      `工作区根配置文件损坏（${messageOf(error)}），且无法备份；` +
        '已在内存中使用默认根继续运行，改动根目录时会尝试写入。',
    )
  }
}

interface LoadedRootsConfig {
  readonly roots: readonly WorkspaceRoot[]
  readonly warnings: readonly string[]
  /** 是否真的读到了文件（false = 首次播种）。 */
  readonly loaded: boolean
}

/** 解析配置文件里的一个根条目；形状不对返回 `undefined` 并记 warning。 */
function parseRootEntry(
  raw: unknown,
  warnings: string[],
  seenIds: Set<string>,
  seenPaths: Set<string>,
  homeDir: string,
): WorkspaceRoot | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push('工作区根配置里有一个条目不是对象，已跳过。')
    return undefined
  }
  const fields = raw as { readonly id?: unknown; readonly name?: unknown; readonly path?: unknown }
  if (typeof fields.id !== 'string' || !isWorkspaceRootId(fields.id)) {
    warnings.push(`工作区根配置里的 id 不合法（${String(fields.id)}），该条目已跳过。`)
    return undefined
  }
  if (seenIds.has(fields.id)) {
    warnings.push(`工作区根配置里 id 重复（${fields.id}），后一个条目已跳过。`)
    return undefined
  }
  if (typeof fields.name !== 'string' || fields.name.trim() === '') {
    warnings.push(`工作区根「${fields.id}」缺少显示名，该条目已跳过。`)
    return undefined
  }
  if (typeof fields.path !== 'string' || !isAbsolute(fields.path)) {
    warnings.push(`工作区根「${fields.id}」的路径不是绝对路径，该条目已跳过。`)
    return undefined
  }
  const path = canonicalOrSelf(fields.path)
  if (isFilesystemRoot(path) || path === canonicalOrSelf(homeDir)) {
    warnings.push(`工作区根「${fields.id}」指向危险位置（${path}），该条目已跳过。`)
    return undefined
  }
  if (seenPaths.has(path)) {
    warnings.push(`工作区根「${fields.id}」与另一个根指向同一路径（${path}），该条目已跳过。`)
    return undefined
  }
  seenIds.add(fields.id)
  seenPaths.add(path)
  return { id: fields.id, name: fields.name.trim(), path }
}

/**
 * 读配置文件；没有文件就播种。
 *
 * 损坏 / 版本不认识 → 备份原文件 + 用默认根重新初始化（配置是用户数据，不能
 * 静默覆盖；备份是唯一既"能继续用"又"能找回"的做法）。
 */
function loadRootsFile(
  configPath: string,
  seedPath: string | undefined,
  homeDir: string,
): LoadedRootsConfig {
  if (!existsSync(configPath)) {
    const seeded = seedDefaultRoot(seedPath, homeDir)
    const roots = [seeded.root]
    const warnings = [...seeded.warnings]
    try {
      writeRootsFile(configPath, roots)
    } catch (error) {
      // 首次写盘失败不阻止服务启动：内存里仍有可用的默认根，设置页会报告原因。
      warnings.push(
        `默认工作区根配置无法写入（${configPath}）：${messageOf(error)}；` +
          '本次运行使用内存中的默认根，重启后会重新播种。',
      )
    }
    return { roots, warnings, loaded: false }
  }

  let text: string
  try {
    text = readFileSync(configPath, 'utf8')
  } catch (error) {
    const warnings: string[] = []
    const seeded = seedDefaultRoot(seedPath, homeDir)
    warnings.push(
      `读取工作区根配置失败（${configPath}）：${messageOf(error)}；` +
        '已使用默认根在内存中继续运行。',
    )
    warnings.push(...seeded.warnings)
    return { roots: [seeded.root], warnings, loaded: false }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    const warnings: string[] = []
    backupBrokenConfig(configPath, warnings)
    const seeded = seedDefaultRoot(seedPath, homeDir)
    warnings.push(`工作区根配置不是合法 JSON：${messageOf(error)}。`)
    warnings.push(...seeded.warnings)
    return { roots: [seeded.root], warnings, loaded: false }
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const warnings: string[] = []
    backupBrokenConfig(configPath, warnings)
    const seeded = seedDefaultRoot(seedPath, homeDir)
    warnings.push('工作区根配置的顶层必须是对象 { version, roots }。')
    warnings.push(...seeded.warnings)
    return { roots: [seeded.root], warnings, loaded: false }
  }

  const fields = parsed as { readonly version?: unknown; readonly roots?: unknown }
  if (fields.version !== WORKSPACE_ROOTS_VERSION) {
    const warnings: string[] = []
    backupBrokenConfig(configPath, warnings)
    const seeded = seedDefaultRoot(seedPath, homeDir)
    warnings.push(
      `工作区根配置版本不受支持（${String(fields.version)}，当前支持 ${WORKSPACE_ROOTS_VERSION}）。`,
    )
    warnings.push(...seeded.warnings)
    return { roots: [seeded.root], warnings, loaded: false }
  }
  if (!Array.isArray(fields.roots)) {
    const warnings: string[] = []
    backupBrokenConfig(configPath, warnings)
    const seeded = seedDefaultRoot(seedPath, homeDir)
    warnings.push('工作区根配置缺少 roots 数组。')
    warnings.push(...seeded.warnings)
    return { roots: [seeded.root], warnings, loaded: false }
  }

  const warnings: string[] = []
  const seenIds = new Set<string>()
  const seenPaths = new Set<string>()
  const roots: WorkspaceRoot[] = []
  for (const entry of fields.roots) {
    const root = parseRootEntry(entry, warnings, seenIds, seenPaths, homeDir)
    if (root !== undefined) roots.push(root)
  }

  // 文件里一个有效根都没有（例如手改坏了）：补默认根，避免"文件管理器一片空白
  // 且没有任何入口"。这与"用户主动移除了所有根"不同——那种情况文件里就是 []，
  // 但 default 根本来就不允许移除，所以空列表只可能来自手改，补默认根是合理的。
  if (roots.length === 0) {
    const seeded = seedDefaultRoot(seedPath, homeDir)
    warnings.push('工作区根配置里没有有效的根，已补充默认根。')
    warnings.push(...seeded.warnings)
    return { roots: [seeded.root], warnings, loaded: true }
  }

  // 已经读到文件时**不看** BIO_WORKSPACE_DIR：env 只负责首次播种。
  return { roots, warnings, loaded: true }
}

/* ───────────────────────── 注册表 ───────────────────────── */

/** 打开注册表的参数。 */
export interface WorkspaceRootsOptions {
  /** 实例数据目录（`BIO_DATA_DIR`）。 */
  readonly dataDir: string
  /** 首次播种路径（`BIO_WORKSPACE_DIR`）；缺省 `~/bio-projects`。 */
  readonly seedPath?: string
  /** 用户主目录（测试注入；缺省 `os.homedir()`）。 */
  readonly homeDir?: string
}

/**
 * 根目录注册表：内存中的权威列表 + 配置文件。
 *
 * 每次变更都**先写盘成功、再改内存**：写失败时用户的界面不会出现"看起来加上了、
 * 刷新就没了"的状态。
 */
export class WorkspaceRootsRegistry {
  /** 配置文件绝对路径。 */
  readonly configPath: string
  readonly #homeDir: string
  #roots: WorkspaceRoot[]
  #warnings: string[]

  constructor(options: WorkspaceRootsOptions) {
    this.configPath = join(options.dataDir, WORKSPACE_ROOTS_FILE_NAME)
    this.#homeDir = options.homeDir ?? homedir()
    const loaded = loadRootsFile(this.configPath, options.seedPath, this.#homeDir)
    this.#roots = [...loaded.roots]
    this.#warnings = [...loaded.warnings]
  }

  /** 只读列表（顺序 = 文件/添加顺序，界面按它显示）。 */
  roots(): readonly WorkspaceRoot[] {
    return this.#roots
  }

  /** default 根；没有时为 `undefined`（只有手改配置才可能出现）。 */
  defaultRoot(): WorkspaceRoot | undefined {
    return this.#roots.find((root) => root.id === DEFAULT_ROOT_ID)
  }

  /** 按 id 取根。 */
  get(id: string): WorkspaceRoot | undefined {
    return this.#roots.find((root) => root.id === id)
  }

  /** 初始化过程中的 warning（损坏配置、默认目录创建失败等）。 */
  warnings(): readonly string[] {
    return this.#warnings
  }

  /**
   * 运行时状态快照：每个根的 exists / writable / projectCount + 嵌套 warning。
   *
   * 项目数用发现扫描现算（≤3 层），不缓存：用户刚在磁盘上建的项目要立刻显示。
   */
  snapshot(): WorkspaceRootsSnapshot {
    const warnings = [...this.#warnings]
    const projectCounts = new Map<string, number>()
    for (const root of this.#roots) {
      try {
        projectCounts.set(root.id, discoverProjectWorkspaces(root.path).length)
      } catch {
        // 根不可用（目录被删 / 无权限）：计数为 0，原因由下面的 status 呈现。
        projectCounts.set(root.id, 0)
      }
    }
    this.#collectNestedWarnings(warnings)

    const roots = this.#roots.map((root): WorkspaceRootStatus => {
      const status = rootRuntimeStatus(root)
      return {
        ...root,
        isDefault: root.id === DEFAULT_ROOT_ID,
        exists: status.exists,
        writable: status.writable,
        projectCount: projectCounts.get(root.id) ?? 0,
        ...(status.error === undefined ? {} : { error: status.error }),
      }
    })

    return {
      roots,
      defaultRootId: this.defaultRoot()?.id,
      warnings,
      configPath: this.configPath,
    }
  }

  /** 嵌套根检查：只提示，不阻止（去重由发现层负责）。 */
  #collectNestedWarnings(warnings: string[]): void {
    for (let left = 0; left < this.#roots.length; left += 1) {
      for (let right = left + 1; right < this.#roots.length; right += 1) {
        const a = this.#roots[left]
        const b = this.#roots[right]
        if (a === undefined || b === undefined) continue
        const realA = canonicalOrSelf(a.path)
        const realB = canonicalOrSelf(b.path)
        if (realA === realB) {
          warnings.push(`根「${a.name}」与「${b.name}」指向同一路径（${realA}），项目只会列出一次。`)
          continue
        }
        if (isInside(realA, realB) || isInside(realB, realA)) {
          warnings.push(
            `根「${a.name}」与「${b.name}」是嵌套目录；重叠的项目在列表里只出现一次` +
              '（以排序靠前的根为准）。',
          )
        }
      }
    }
  }

  /**
   * 添加根。
   *
   * @throws {@link WorkspaceRootError}：名称 / id / 路径非法、路径重复、
   *         写盘失败（写盘失败时内存不变）。
   */
  add(input: { readonly id?: unknown; readonly name?: unknown; readonly path?: unknown }): WorkspaceRoot {
    const name = validateRootName(input.name)
    const path = validateRootPath(input.path, this.#homeDir)
    this.#assertPathUnused(path, undefined)

    let id = validateRootIdInput(input.id)
    if (id === undefined) {
      const existing = new Set(this.#roots.map((root) => root.id))
      id = slugFromName(name) ?? nextAutoRootId(existing)
      if (existing.has(id)) {
        throw new WorkspaceRootError(
          'workspace-root-invalid',
          `根 id 已被占用：${id}；请换一个名称，或显式填写一个未使用的 id。`,
          400,
          'id',
        )
      }
    }
    if (this.get(id) !== undefined) {
      throw new WorkspaceRootError(
        'workspace-root-invalid',
        `根 id 已被占用：${id}；请换一个 id。`,
        400,
        'id',
      )
    }

    const root: WorkspaceRoot = { id, name, path }
    const next = [...this.#roots, root]
    writeRootsFile(this.configPath, next)
    this.#roots = next
    return root
  }

  /**
   * 改名 / 改路径（id 不可变：它是工作区 id 的命名空间前缀，改了旧 id 就失效）。
   *
   * @throws {@link WorkspaceRootError} 未知 id / 字段非法 / 路径重复 / 写盘失败。
   */
  update(input: {
    readonly id?: unknown
    readonly name?: unknown
    readonly path?: unknown
  }): WorkspaceRoot {
    const root = this.#requireRoot(input.id)
    const wantsName = input.name !== undefined
    const wantsPath = input.path !== undefined
    if (!wantsName && !wantsPath) {
      throw rootInvalid('没有要修改的字段：请提供 name 或 path。', 'name')
    }
    const name = wantsName ? validateRootName(input.name) : root.name
    const path = wantsPath ? validateRootPath(input.path, this.#homeDir) : root.path
    if (wantsPath) this.#assertPathUnused(path, root.id)

    const updated: WorkspaceRoot = { id: root.id, name, path }
    const next = this.#roots.map((item) => (item.id === root.id ? updated : item))
    writeRootsFile(this.configPath, next)
    this.#roots = next
    return updated
  }

  /**
   * 移除根：**只取消挂载，绝不删除文件**。
   *
   * default 根受保护：旧 `fs:` id 的解析锚在它上面，移除会让"旧项目仍然能打开"
   * 这条兼容契约失效；改名 / 改路径仍然可以。
   *
   * @throws {@link WorkspaceRootError} 未知 id / default 根 / 写盘失败。
   */
  remove(id: unknown): WorkspaceRoot {
    const root = this.#requireRoot(id)
    if (root.id === DEFAULT_ROOT_ID) {
      throw new WorkspaceRootError(
        'workspace-root-default-protected',
        `默认根「${root.name}」不能移除：旧版 fs: 工作区 id 依赖它才能打开。` +
          '你可以给它改名或改路径，或移除其它根；移除根从来不会删除文件。',
        400,
        'id',
      )
    }
    const next = this.#roots.filter((item) => item.id !== root.id)
    writeRootsFile(this.configPath, next)
    this.#roots = next
    return root
  }

  /** 按 id 找根，找不到给可操作错误（列出可用 id）。 */
  #requireRoot(rawId: unknown): WorkspaceRoot {
    if (typeof rawId !== 'string' || rawId === '') {
      throw rootInvalid('缺少根 id。', 'id')
    }
    const root = this.get(rawId)
    if (root === undefined) {
      throw new WorkspaceRootError(
        'workspace-root-unknown',
        `未知的工作区根：${rawId}；当前可用的根：${this.#availableRootsText()}。`,
        404,
        'id',
      )
    }
    return root
  }

  /** 重复 canonical 路径检查（`excludeId` 用于 update 时排除自己）。 */
  #assertPathUnused(path: string, excludeId: string | undefined): void {
    for (const root of this.#roots) {
      if (root.id === excludeId) continue
      if (canonicalOrSelf(root.path) === path) {
        throw new WorkspaceRootError(
          'workspace-root-duplicate',
          `该路径已登记为根「${root.name}」（id=${root.id}）：${path}；` +
            '同一个目录不能登记两次，请直接使用已有根。',
          409,
          'path',
        )
      }
    }
  }

  #availableRootsText(): string {
    if (this.#roots.length === 0) return '（无）'
    return this.#roots.map((root) => `${root.id}（${root.name}）`).join('、')
  }
}

/** 打开注册表（读配置文件或播种默认根）。 */
export function openWorkspaceRoots(options: WorkspaceRootsOptions): WorkspaceRootsRegistry {
  return new WorkspaceRootsRegistry(options)
}

/** 一个根的运行时状态。 */
function rootRuntimeStatus(root: WorkspaceRoot): {
  readonly exists: boolean
  readonly writable: boolean
  readonly error?: string
} {
  try {
    const canonical = realpathSync(root.path)
    let isDirectory = false
    try {
      isDirectory = statSync(canonical).isDirectory()
    } catch {
      isDirectory = false
    }
    if (!isDirectory) {
      return {
        exists: true,
        writable: false,
        error: `根路径存在但不是文件夹：${root.path}`,
      }
    }
    const writable = isWritableNow(canonical)
    return {
      exists: true,
      writable,
      ...(writable ? {} : { error: `根目录不可写：${canonical}；请检查权限或换一个目录。` }),
    }
  } catch (error) {
    return {
      exists: false,
      writable: false,
      error:
        `根目录不存在或无法访问：${root.path}（${messageOf(error)}）；` +
        '文件管理器无法浏览它，请在设置里改路径或重新创建该目录。',
    }
  }
}

/* ───────────────────────── id 解析与发现 ───────────────────────── */

/** 解析后的磁盘项目位置：根 + 相对路径。 */
export interface WorkspaceProjectRef {
  readonly rootId: string
  readonly rootPath: string
  readonly relPath: string
}

/**
 * 磁盘项目访问面：`current-document` / `workspace-save` 只需要这四个能力。
 *
 * 用一个结构类型（而不是直接传注册表）是为了让旧测试继续用"只有根路径"的
 * 调用方式：`projectAccessOf('...')` 会包一个只认旧 `fs:` id 的访问面。
 */
export interface WorkspaceProjectResolver {
  /** 是否磁盘项目 id（语法层）。 */
  readonly isProjectId: (id: unknown) => boolean
  /** id → 根 + 相对路径；未知根 / 非法 id 抛可操作错误。 */
  readonly locate: (id: string) => WorkspaceProjectRef
  /** 读项目（列表信息里的 id 已规范成新命名空间）。 */
  readonly read: (id: string) => LoadedProjectWorkspace
  /** 原子写回项目文件；返回相对根的项目文件路径。 */
  readonly save: (id: string, document: ProjectDocumentV8) => string
}

/** 旧调用方式（只有根路径）→ 只认 `fs:` id 的访问面。 */
function legacyProjectResolver(root: string): WorkspaceProjectResolver {
  return {
    isProjectId: (id) => isProjectWorkspaceId(id),
    locate: (id) => {
      const relPath = projectRelativePathOf(id)
      if (relPath === undefined) {
        throw new WorkspaceProjectError(
          'workspace-project-invalid',
          `不是磁盘工作区 id：${String(id)}`,
          400,
          'workspace',
        )
      }
      return { rootId: 'fs', rootPath: root, relPath }
    },
    read: (id) => readProjectWorkspace(root, id),
    save: (id, document) => saveProjectWorkspace(root, id, document),
  }
}

/**
 * 把"根路径字符串 / 解析器 / 缺省"统一成访问面。
 *
 * 传字符串是既有测试与 `state.ts` 早期调用方式的兼容路径：那种情况下只有
 * `fs:` id 有意义（历史行为），新 id 会被当成夹具 → 明确的"未知工作区"错误，
 * 而不是静默读错目录。
 */
export function projectAccessOf(
  value: string | WorkspaceProjectResolver | undefined,
): WorkspaceProjectResolver | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string') return legacyProjectResolver(value)
  return value
}

/**
 * id → 根 + 相对路径。
 *
 * - 旧 `fs:<相对路径>` → default 根（没有 default 时给可操作错误）；
 * - 新 `<根 id>:<相对路径>` → 对应根；未知根列出可用 id；
 * - 其它形状 → `workspace-project-invalid`。
 */
export function locateWorkspaceProject(
  registry: WorkspaceRootsRegistry,
  rawId: unknown,
): WorkspaceProjectRef {
  if (typeof rawId !== 'string') {
    throw new WorkspaceProjectError('workspace-project-invalid', '工作区 id 必须是字符串。', 400, 'workspace')
  }

  if (isProjectWorkspaceId(rawId)) {
    // `projectRelativePathOf` 内部会做词法校验（空路径 / `..` / 隐藏目录）。
    const relPath = projectRelativePathOf(rawId)
    /* c8 ignore next */
    if (relPath === undefined) {
      throw new WorkspaceProjectError(
        'workspace-project-invalid',
        `不是磁盘工作区 id：${rawId}`,
        400,
        'workspace',
      )
    }
    const root = registry.defaultRoot()
    if (root === undefined) {
      throw new WorkspaceRootError(
        'workspace-root-unknown',
        `旧版磁盘工作区 id（${rawId}）需要 default 根目录才能解析，但当前没有 default 根；` +
          '请在「设置 → 工作区根目录」里把某个根的 id 设为 default，或添加一个默认根。',
        400,
        'root',
      )
    }
    return { rootId: root.id, rootPath: root.path, relPath }
  }

  const index = rawId.indexOf(':')
  if (index <= 0) {
    throw new WorkspaceProjectError(
      'workspace-project-invalid',
      `不是磁盘工作区 id：${rawId}；磁盘项目 id 形如 default:项目名 或 work:子目录/项目。`,
      400,
      'workspace',
    )
  }
  const rootId = rawId.slice(0, index)
  if (!isWorkspaceRootId(rootId)) {
    throw new WorkspaceProjectError(
      'workspace-project-invalid',
      `工作区 id 的根前缀不合法：${rootId}；根 id 只允许小写字母开头的字母 / 数字 / -。`,
      400,
      'workspace',
    )
  }
  const relPath = normalizeProjectRelativePath(rawId.slice(index + 1), {
    label: `工作区 id（${rawId}）里的项目路径`,
    allowEmpty: false,
  })
  const root = registry.get(rootId)
  if (root === undefined) {
    const available =
      registry.roots().length === 0
        ? '（无）'
        : registry
            .roots()
            .map((item) => `${item.id}（${item.name}）`)
            .join('、')
    throw new WorkspaceRootError(
      'workspace-root-unknown',
      `未知的工作区根目录：${rootId}；当前可用的根：${available}。` +
        '请刷新工作区列表，或在「设置 → 工作区根目录」里添加它。',
      400,
      'root',
    )
  }
  return { rootId, rootPath: root.path, relPath }
}

/**
 * 注册表 → 项目访问面。
 *
 * 读 / 保存复用 `workspace-projects.ts` 的路径安全实现：这里只把新 id 翻译成
 * "根 + 相对路径"，写盘规则（realpath 限定、原子 rename、只覆盖已有项目）
 * 仍然只有一份。
 */
export function createWorkspaceProjectResolver(
  registry: WorkspaceRootsRegistry,
): WorkspaceProjectResolver {
  const locate = (id: string): WorkspaceProjectRef => locateWorkspaceProject(registry, id)
  return {
    isProjectId: (id) => isWorkspaceProjectId(id),
    locate,
    read: (id) => {
      const ref = locate(id)
      const loaded = readProjectWorkspace(ref.rootPath, projectWorkspaceId(ref.relPath))
      return {
        ...loaded,
        info: {
          id: workspaceProjectIdOf(ref.rootId, ref.relPath),
          name: loaded.info.name,
          description: ref.relPath,
        },
      }
    },
    save: (id, document) => {
      const ref = locate(id)
      return saveProjectWorkspace(ref.rootPath, projectWorkspaceId(ref.relPath), document)
    },
  }
}

/* ───────────────────────── 跨根发现 ───────────────────────── */

/** 跨根发现结果：列表项（新 id）+ 每个根的项目数 + 可读 warning。 */
export interface WorkspaceProjectIndex {
  readonly projects: readonly ProjectWorkspaceInfo[]
  /** 根 id → 该项目根下发现的项目数（不受跨根去重影响）。 */
  readonly counts: ReadonlyMap<string, number>
  readonly warnings: readonly string[]
}

/**
 * 扫描全部根下的磁盘项目（深度 ≤3），按 canonical 路径去重（先到先得）。
 *
 * 去重必须用 **realpath** 而不是相对路径拼串：两个不同的根可能通过软链接
 * 指向同一棵树，字符串比较会把同一份项目列出两次。
 */
export function discoverWorkspaceProjectIndex(
  roots: readonly WorkspaceRoot[],
): WorkspaceProjectIndex {
  const projects: ProjectWorkspaceInfo[] = []
  const counts = new Map<string, number>()
  const warnings: string[] = []
  const seen = new Map<string, { readonly id: string; readonly rootName: string }>()

  for (const root of roots) {
    let found: readonly ProjectWorkspaceInfo[] = []
    try {
      found = discoverProjectWorkspaces(root.path)
    } catch (error) {
      warnings.push(`根「${root.name}」(${root.path}) 无法扫描：${messageOf(error)}`)
      counts.set(root.id, 0)
      continue
    }
    counts.set(root.id, found.length)
    for (const info of found) {
      const absolute = canonicalOrSelf(join(root.path, info.description))
      const previous = seen.get(absolute)
      if (previous !== undefined) {
        warnings.push(
          `项目 ${info.description} 在根「${previous.rootName}」与「${root.name}」下都可见；` +
            `列表里只显示一次（id 为 ${previous.id}）。`,
        )
        continue
      }
      const id = workspaceProjectIdOf(root.id, info.description)
      seen.set(absolute, { id, rootName: root.name })
      projects.push({ id, name: info.name, description: info.description })
    }
  }

  return { projects, counts, warnings }
}

/* ───────────────────────── 请求层用的小工具 ───────────────────────── */

/**
 * 请求里的 `root` 字段 → 根。
 *
 * 缺省 / 空串 = default 根（旧客户端不带 root 时仍然工作）；未知根给可操作错误。
 */
export function resolveRequestedRoot(
  registry: WorkspaceRootsRegistry,
  rawRoot: unknown,
): WorkspaceRoot {
  if (rawRoot === undefined || rawRoot === null || rawRoot === '') {
    const root = registry.defaultRoot()
    if (root === undefined) {
      throw new WorkspaceRootError(
        'workspace-root-unknown',
        '当前没有 default 工作区根；请在「设置 → 工作区根目录」里添加一个根（或把某个根的 id 设为 default）。',
        400,
        'root',
      )
    }
    return root
  }
  if (typeof rawRoot !== 'string') {
    throw rootInvalid('root 必须是工作区根 id（字符串）。', 'root')
  }
  const root = registry.get(rawRoot)
  if (root === undefined) {
    const available =
      registry.roots().length === 0
        ? '（无）'
        : registry
            .roots()
            .map((item) => `${item.id}（${item.name}）`)
            .join('、')
    throw new WorkspaceRootError(
      'workspace-root-unknown',
      `未知的工作区根目录：${rawRoot}；当前可用的根：${available}。` +
        '请刷新页面，或在「设置 → 工作区根目录」里添加它。',
      400,
      'root',
    )
  }
  return root
}
