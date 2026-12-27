/**
 * 当前项目的**文本文件 AI 工具**（ADR-0084 L2）。
 *
 * `file.list` / `file.read` / `file.write` / `file.delete` 只在宿主网关收到
 * 带 `projectId` 的请求时才可能执行；真正写哪个项目来自
 * `ToolExecution.projectId`（宿主校验后的项目上下文），绝不从模型参数读取。
 *
 * 安全边界：
 *  - 词法层用 `normalizeProjectRelativePath`：拒绝绝对路径、`..`、反斜杠、
 *    空字节、隐藏目录与 `node_modules`；
 *  - 真实层对项目目录、父目录与已存在目标做 `realpath` / `lstat`，拒绝符号
 *    链接逃逸、符号链接目标与目录写入；
 *  - `project.json` 由 `struct.*` 工具管理，任何文件工具都不得读写或删除它；
 *  - 所有写入先写同目录临时文件再 rename；文本读取有大小上限，二进制文件
 *    直接拒绝，不把任意字节塞进模型上下文。
 */

import { randomBytes } from 'node:crypto'
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'

import {
  PROJECT_FILE_NAME,
  WorkspaceProjectError,
  normalizeProjectRelativePath,
} from './workspace-projects.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'

/** 一次读取最多交给模型的文本字节数。 */
export const PROJECT_FILE_READ_LIMIT = 128 * 1024
/** 一次写入最多接受的文本字节数。 */
export const PROJECT_FILE_WRITE_LIMIT = 256 * 1024
/** 单次目录列表最多返回的条目数。 */
export const PROJECT_FILE_LIST_LIMIT = 500

export interface ProjectFileToolDeps {
  /** 工作区项目解析器；没有时所有文件工具都给出可操作错误。 */
  readonly projects: () => WorkspaceProjectResolver | undefined
}

class ProjectFileError extends Error {
  override readonly name = 'ProjectFileError'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isInside(root: string, candidate: string): boolean {
  const rest = relative(root, candidate)
  return (
    rest === '' ||
    (rest !== '..' && !rest.startsWith('../') && !rest.startsWith('..\\') && !isAbsolute(rest))
  )
}

function existsLstat(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

/** 当前项目的真实目录（canonical，且确认在所属根目录内）。 */
function projectDirectoryOf(
  projects: WorkspaceProjectResolver,
  projectId: string,
): { readonly projectDir: string; readonly rootPath: string } {
  if (projectId === '') {
    throw new ProjectFileError(
      '没有当前项目：文件工具只作用于已打开的磁盘项目；请先打开磁盘项目。',
    )
  }
  if (!projects.isProjectId(projectId)) {
    throw new ProjectFileError(
      '当前工作区不是磁盘项目（演示夹具或未归档会话）；文件工具只对磁盘项目开放。',
    )
  }
  let located
  try {
    located = projects.locate(projectId)
  } catch (error) {
    throw new ProjectFileError(`无法定位磁盘项目 ${projectId}：${messageOf(error)}`)
  }
  let rootPath: string
  try {
    rootPath = realpathSync(located.rootPath)
  } catch {
    rootPath = resolve(located.rootPath)
  }
  let projectDir: string
  try {
    projectDir = realpathSync(resolve(rootPath, located.relPath))
  } catch (error) {
    throw new ProjectFileError(
      `项目目录不可访问：${located.relPath}（${messageOf(error)}）；请刷新工作区列表。`,
    )
  }
  if (!isInside(rootPath, projectDir)) {
    throw new ProjectFileError(
      `项目目录经符号链接逃出工作区根目录：${located.relPath}；已拒绝文件访问。`,
    )
  }
  return { projectDir, rootPath }
}

function projectRootOf(deps: ProjectFileToolDeps, executionProjectId: unknown): string {
  const projects = deps.projects()
  if (projects === undefined) {
    throw new ProjectFileError('宿主没有工作区项目解析器，无法访问项目文件。')
  }
  if (typeof executionProjectId !== 'string' || executionProjectId.trim() === '') {
    throw new ProjectFileError(
      '这次调用没有宿主校验过的 projectId；文件工具必须由 AI 在已打开的项目上下文中调用。',
    )
  }
  return projectDirectoryOf(projects, executionProjectId).projectDir
}

function normalizePath(raw: unknown, label: string, allowEmpty = false): string {
  try {
    return normalizeProjectRelativePath(raw, { label, allowEmpty })
  } catch (error) {
    if (error instanceof WorkspaceProjectError) throw new ProjectFileError(error.message)
    throw error
  }
}

function assertNotProjectDocument(relativePath: string): void {
  if (relativePath === PROJECT_FILE_NAME) {
    throw new ProjectFileError(
      `${PROJECT_FILE_NAME} 是项目文档，不能用文件工具读写或删除；读取用 struct.get_document，保存用 struct.save。`,
    )
  }
}

/** 词法合法路径 → 绝对路径；再确认没有通过中间符号链接逃出项目目录。 */
function targetOf(projectDir: string, relativePath: string): string {
  const absolute = relativePath === '' ? projectDir : resolve(projectDir, relativePath)
  if (!isInside(projectDir, absolute)) {
    throw new ProjectFileError(`路径逃出当前项目：${relativePath}`)
  }
  return absolute
}

/**
 * 找到最近的已存在祖先，确认真实路径在项目内；`createDirs` 为真时创建目录。
 * 任何已存在的符号链接都按 realpath 校验，逃出项目就拒绝。
 */
function ensureDirectoryInside(
  projectDir: string,
  targetDirectory: string,
  createDirs: boolean,
): string {
  let cursor = targetDirectory
  const missing: string[] = []
  while (!existsLstat(cursor)) {
    missing.push(cursor)
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  let realCursor: string
  try {
    realCursor = realpathSync(cursor)
  } catch (error) {
    throw new ProjectFileError(`目录不存在或不可访问：${messageOf(error)}`)
  }
  if (!isInside(projectDir, realCursor)) {
    throw new ProjectFileError(`路径经符号链接逃出当前项目：${cursor}`)
  }
  try {
    if (!statSync(cursor).isDirectory()) {
      throw new ProjectFileError(`父路径不是目录：${cursor}`)
    }
  } catch (error) {
    if (error instanceof ProjectFileError) throw error
    throw new ProjectFileError(`无法访问目录 ${cursor}：${messageOf(error)}`)
  }
  if (missing.length > 0) {
    if (!createDirs) {
      throw new ProjectFileError(
        `父目录不存在：${targetDirectory}；请先在文件管理器中创建，或把 createDirs 设为 true（只会在当前项目内创建目录）。`,
      )
    }
    try {
      mkdirSync(targetDirectory, { recursive: true })
    } catch (error) {
      throw new ProjectFileError(`创建目录失败：${messageOf(error)}`)
    }
  }
  let realTarget: string
  try {
    realTarget = realpathSync(targetDirectory)
  } catch (error) {
    throw new ProjectFileError(`目录不可访问：${messageOf(error)}`)
  }
  if (!isInside(projectDir, realTarget)) {
    throw new ProjectFileError(`目录经符号链接逃出当前项目：${targetDirectory}`)
  }
  return realTarget
}

function listTool(deps: ProjectFileToolDeps): ToolDescriptor {
  return defineTool({
    name: 'file.list',
    impact: 'read',
    description:
      '列出当前磁盘项目内某个目录的条目（不进入隐藏目录与 node_modules）。' +
      'path 相对当前项目，留空列项目根目录。需要 L2 项目受控权限，并会先请用户确认。',
    parameters: {
      path: {
        type: 'string',
        description: '相对当前项目的目录路径，例如 exports；留空列项目根目录。',
      },
    },
    execute(args, execution) {
      const projectDir = projectRootOf(deps, execution.projectId)
      const relativePath = normalizePath(
        args.path === undefined ? '' : args.path,
        '目录 path',
        true,
      )
      const target = targetOf(projectDir, relativePath)
      let info
      try {
        info = lstatSync(target)
      } catch (error) {
        throw new ProjectFileError(`目录不存在：${relativePath === '' ? '.' : relativePath}（${messageOf(error)}）`)
      }
      if (info.isSymbolicLink()) throw new ProjectFileError('拒绝访问符号链接目录。')
      if (!info.isDirectory()) throw new ProjectFileError(`不是目录：${relativePath}`)
      let realTarget: string
      try {
        realTarget = realpathSync(target)
      } catch (error) {
        throw new ProjectFileError(`目录不可访问：${messageOf(error)}`)
      }
      if (!isInside(projectDir, realTarget)) {
        throw new ProjectFileError('目录经符号链接逃出当前项目。')
      }
      let rawEntries
      try {
        rawEntries = readdirSync(realTarget, { withFileTypes: true })
      } catch (error) {
        throw new ProjectFileError(`读取目录失败：${messageOf(error)}`)
      }
      const entries = []
      for (const entry of rawEntries) {
        if (entry.name.startsWith('.')) continue
        if (entry.name === 'node_modules') continue
        const entryPath = relativePath === '' ? entry.name : `${relativePath}/${entry.name}`
        const absolute = join(realTarget, entry.name)
        let kind: 'file' | 'dir' | 'symlink' | 'other' = 'other'
        let bytes: number | undefined
        try {
          const entryInfo = lstatSync(absolute)
          if (entryInfo.isSymbolicLink()) kind = 'symlink'
          else if (entryInfo.isDirectory()) kind = 'dir'
          else if (entryInfo.isFile()) {
            kind = 'file'
            bytes = entryInfo.size
          }
        } catch {
          // 单个条目的竞态失败不阻断整目录列表。
        }
        entries.push({ path: entryPath, name: entry.name, kind, ...(bytes === undefined ? {} : { bytes }) })
        if (entries.length >= PROJECT_FILE_LIST_LIMIT) break
      }
      entries.sort((a, b) => {
        if (a.kind === 'dir' && b.kind !== 'dir') return -1
        if (a.kind !== 'dir' && b.kind === 'dir') return 1
        return a.name.localeCompare(b.name)
      })
      return {
        projectId: execution.projectId,
        path: relativePath === '' ? '.' : relativePath,
        entries,
        truncated: rawEntries.length > PROJECT_FILE_LIST_LIMIT,
      }
    },
  })
}

function readTool(deps: ProjectFileToolDeps): ToolDescriptor {
  return defineTool({
    name: 'file.read',
    impact: 'read',
    description:
      '读取当前磁盘项目内一个 UTF-8 文本文件（最多 128 KB；二进制或超长部分不会塞进上下文）。' +
      '不能读取 project.json。需要 L2 项目受控权限，并会先请用户确认。',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: '相对当前项目的文件路径，例如 exports/results.csv。',
      },
    },
    execute(args, execution) {
      const projectDir = projectRootOf(deps, execution.projectId)
      const relativePath = normalizePath(args.path, '文件 path', false)
      assertNotProjectDocument(relativePath)
      const target = targetOf(projectDir, relativePath)
      let info
      try {
        info = lstatSync(target)
      } catch (error) {
        throw new ProjectFileError(`文件不存在：${relativePath}（${messageOf(error)}）`)
      }
      if (info.isSymbolicLink()) throw new ProjectFileError('拒绝读取符号链接文件。')
      if (!info.isFile()) throw new ProjectFileError(`不是普通文件：${relativePath}`)
      const realTarget = realpathSync(target)
      if (!isInside(projectDir, realTarget)) {
        throw new ProjectFileError('文件经符号链接逃出当前项目。')
      }
      const maxBytes = PROJECT_FILE_READ_LIMIT
      const readSize = Math.min(info.size, maxBytes)
      let buffer: Buffer
      try {
        const fd = openSync(realTarget, 'r')
        const raw = Buffer.alloc(readSize)
        let offset = 0
        try {
          while (offset < readSize) {
            const count = readSync(fd, raw, offset, readSize - offset, offset)
            if (count <= 0) break
            offset += count
          }
        } finally {
          closeSync(fd)
        }
        buffer = raw.subarray(0, offset)
      } catch (error) {
        throw new ProjectFileError(`读取文件失败：${messageOf(error)}`)
      }
      if (buffer.includes(0)) {
        throw new ProjectFileError(`文件 ${relativePath} 看起来是二进制文件；文件工具只读取 UTF-8 文本。`)
      }
      return {
        projectId: execution.projectId,
        path: relativePath,
        bytes: info.size,
        readBytes: buffer.length,
        truncated: info.size > maxBytes,
        content: buffer.toString('utf8'),
      }
    },
  })
}

function writeTool(deps: ProjectFileToolDeps): ToolDescriptor {
  return defineTool({
    name: 'file.write',
    impact: 'irreversible',
    description:
      '在当前磁盘项目内创建或覆盖一个 UTF-8 文本文件（最多 256 KB）。' +
      '覆盖已有文件必须显式 overwrite:true；缺失父目录必须显式 createDirs:true。' +
      '不能写 project.json。需要 L2 项目受控权限，并会先请用户确认。',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: '相对当前项目的文件路径，例如 notes/说明.md。',
      },
      content: { type: 'string', required: true, description: '要写入的 UTF-8 文本内容。' },
      overwrite: {
        type: 'boolean',
        description: '目标已存在时是否允许覆盖；缺省 false（不覆盖）。',
      },
      createDirs: {
        type: 'boolean',
        description: '父目录不存在时是否在当前项目内创建；缺省 false。',
      },
    },
    execute(args, execution) {
      const projectDir = projectRootOf(deps, execution.projectId)
      const relativePath = normalizePath(args.path, '文件 path', false)
      assertNotProjectDocument(relativePath)
      const content = args.content
      const byteLength = Buffer.byteLength(content, 'utf8')
      if (byteLength > PROJECT_FILE_WRITE_LIMIT) {
        throw new ProjectFileError(
          `内容过大（${byteLength} 字节），最多允许 ${PROJECT_FILE_WRITE_LIMIT} 字节。`,
        )
      }
      const overwrite = args.overwrite === true
      const createDirs = args.createDirs === true
      const target = targetOf(projectDir, relativePath)
      const parent = dirname(target)
      const realParent = ensureDirectoryInside(projectDir, parent, createDirs)
      if (!isInside(projectDir, realParent)) {
        throw new ProjectFileError('父目录逃出当前项目。')
      }
      const finalTarget = join(realParent, basename(target))
      if (!isInside(projectDir, finalTarget)) {
        throw new ProjectFileError('目标路径逃出当前项目。')
      }
      let existing = false
      if (existsLstat(finalTarget)) {
        const info = lstatSync(finalTarget)
        if (info.isSymbolicLink()) throw new ProjectFileError('拒绝覆盖符号链接目标。')
        if (!info.isFile()) throw new ProjectFileError(`目标不是普通文件：${relativePath}`)
        if (!overwrite) {
          throw new ProjectFileError(
            `文件已存在：${relativePath}；要覆盖请显式传 overwrite:true。`,
          )
        }
        existing = true
      }
      const temp = join(
        realParent,
        `.bio-ai-write-${process.pid}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.tmp`,
      )
      try {
        writeFileSync(temp, content, { encoding: 'utf8', mode: 0o644 })
        renameSync(temp, finalTarget)
      } catch (error) {
        try {
          unlinkSync(temp)
        } catch {
          // 临时文件清理失败不掩盖写入错误。
        }
        throw new ProjectFileError(`写入文件失败：${messageOf(error)}`)
      }
      return {
        projectId: execution.projectId,
        path: relativePath,
        bytes: byteLength,
        overwritten: existing,
      }
    },
  })
}

function deleteTool(deps: ProjectFileToolDeps): ToolDescriptor {
  return defineTool({
    name: 'file.delete',
    impact: 'irreversible',
    description:
      '删除当前磁盘项目内的一个普通文本/数据文件（不能删除目录、符号链接或 project.json）。' +
      '需要 L2 项目受控权限，并会先请用户确认。',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: '相对当前项目的文件路径，例如 exports/旧结果.csv。',
      },
    },
    execute(args, execution) {
      const projectDir = projectRootOf(deps, execution.projectId)
      const relativePath = normalizePath(args.path, '文件 path', false)
      assertNotProjectDocument(relativePath)
      const target = targetOf(projectDir, relativePath)
      let info
      try {
        info = lstatSync(target)
      } catch (error) {
        throw new ProjectFileError(`文件不存在：${relativePath}（${messageOf(error)}）`)
      }
      if (info.isSymbolicLink()) throw new ProjectFileError('拒绝删除符号链接。')
      if (!info.isFile()) throw new ProjectFileError(`不是普通文件：${relativePath}`)
      const realTarget = realpathSync(target)
      if (!isInside(projectDir, realTarget)) {
        throw new ProjectFileError('文件经符号链接逃出当前项目。')
      }
      try {
        unlinkSync(realTarget)
      } catch (error) {
        throw new ProjectFileError(`删除文件失败：${messageOf(error)}`)
      }
      return { projectId: execution.projectId, path: relativePath, deleted: true }
    },
  })
}

/** 组装当前项目文件工具（顺序稳定，便于模型侧 KV 缓存）。 */
export function projectFileTools(deps: ProjectFileToolDeps): readonly ToolDescriptor[] {
  return [listTool(deps), readTool(deps), writeTool(deps), deleteTool(deps)]
}

/** 工具名清单（宿主登记与验收脚本对账用）。 */
export const PROJECT_FILE_TOOL_NAMES = ['file.list', 'file.read', 'file.write', 'file.delete'] as const
