/**
 * AI 助手的**宿主侧项目权限存储**（ADR-0084）。
 *
 * 授权记录只写 `DATA_DIR/ai-permissions.json`：
 *  - 不写项目 `.bio` / 项目文件 / 工作区文件，避免项目内容给自己扩权；
 *  - 绑定 `projectId + canonical projectDir`，路径变化后自动回落 L1；
 *  - 没有当前项目、演示夹具与未归档会话不开放 L2，也不写入记录。
 *
 * 为什么用同步小文件：设置页点击频率极低，文件只有几行；同步写入可以保证
 * 临时文件 + rename 的原子性，且不会在并发点击留下两份状态。所有异常都在
 * 边界上转成可操作错误，不把最后半次写入当成已保存。
 */

import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'

import {
  AI_PERMISSION_LEVEL_DEFAULT,
  AI_PERMISSION_LEVELS,
  isAiPermissionLevel,
} from '@building-in-one/bio-core'
import type { AiPermissionLevel } from '@building-in-one/bio-core'

import type { AiSessionScope } from './ai-scoped-sessions.ts'

/** 宿主权限文件里的版本号；未来格式变化时按版本拒绝而不是猜字段。 */
export const AI_PERMISSIONS_FILE_VERSION = 1

/** 权限文件建议文件名（宿主拼在 `DATA_DIR` 下）。 */
export const AI_PERMISSIONS_FILE_NAME = 'ai-permissions.json'

/** 权限 API / 设置 UI 使用的一段状态。 */
export interface AiPermissionState {
  readonly projectId: string | null
  readonly kind: 'project' | 'fixture' | 'unfiled'
  readonly level: AiPermissionLevel
  readonly canSetLevel: boolean
  /** 不能设置 / 为什么只能读当前状态的原因（可展示给用户）。 */
  readonly reason?: string
  /** 当前级别是否来自宿主侧持久化记录（默认 L1 时为 false）。 */
  readonly persisted: boolean
}

interface StoredEntry {
  readonly level: AiPermissionLevel
  readonly projectDir: string
  readonly updatedAt: string
}

interface PermissionFile {
  readonly version: number
  readonly entries: Record<string, StoredEntry>
}

/** 带 HTTP 语义的权限操作错误（路由据此给出 4xx 而不是 500）。 */
export class AiPermissionError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'AiPermissionError'
    this.code = code
    this.status = status
  }
}

export interface AiPermissionStoreOptions {
  readonly filePath: string
  /** `projectId → 作用域`；由宿主 `AiScopedSessionManager.resolve` 提供。 */
  readonly resolveProject: (projectId: unknown) => AiSessionScope
  readonly warn?: (message: string) => void
  readonly now?: () => Date
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function storedEntryOf(value: unknown): StoredEntry | null {
  if (!isRecord(value)) return null
  if (!isAiPermissionLevel(value['level'])) return null
  if (typeof value['projectDir'] !== 'string' || value['projectDir'] === '') return null
  if (typeof value['updatedAt'] !== 'string') return null
  return {
    level: value['level'],
    projectDir: value['projectDir'],
    updatedAt: value['updatedAt'],
  }
}

/**
 * 读一个项目/夹具/未归档作用域的权限。
 *
 * 默认 L1（`edit`）：即使用户从未配置过，现有“可 undo 文档写”的安全行为
 * 也保持不变。只有 `kind === 'project'` 才允许写入 L2；路径不一致时按默认
 * L1 处理（旧记录保留，但不再生效）。
 */
export class AiPermissionStore {
  private readonly filePath: string
  private readonly resolveProject: (projectId: unknown) => AiSessionScope
  private readonly warn: (message: string) => void
  private readonly now: () => Date
  private entries: Record<string, StoredEntry> = {}

  constructor(options: AiPermissionStoreOptions) {
    this.filePath = options.filePath
    this.resolveProject = options.resolveProject
    this.warn = options.warn ?? ((message) => console.warn(`[bio-ai-permission] ${message}`))
    this.now = options.now ?? (() => new Date())
    this.load()
  }

  /** 读取宿主权限文件；损坏/版本不符时退回空表并告警，不影响服务启动。 */
  private load(): void {
    if (!existsSync(this.filePath)) return
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf8'))
    } catch (error) {
      this.warn(`读取 ${this.filePath} 失败：${messageOf(error)}；继续使用默认 L1。`)
      return
    }
    if (!isRecord(parsed) || parsed['version'] !== AI_PERMISSIONS_FILE_VERSION) {
      this.warn(`${this.filePath} 的版本不受支持；继续使用默认 L1。`)
      return
    }
    const rawEntries = parsed['entries']
    if (!isRecord(rawEntries)) {
      this.warn(`${this.filePath} 的 entries 不是对象；继续使用默认 L1。`)
      return
    }
    const next: Record<string, StoredEntry> = {}
    for (const [projectId, raw] of Object.entries(rawEntries)) {
      const entry = storedEntryOf(raw)
      if (entry === null) {
        this.warn(`${this.filePath} 里有无效项目权限记录，已忽略。`)
        continue
      }
      next[projectId] = entry
    }
    this.entries = next
  }

  /** 写权限文件：同目录临时文件 + rename；失败清理临时文件。 */
  private persist(): void {
    const dir = dirname(this.filePath)
    mkdirSync(dir, { recursive: true })
    const temp = `${this.filePath}.${process.pid}.${Date.now().toString(36)}.${randomBytes(4).toString('hex')}.tmp`
    const payload: PermissionFile = {
      version: AI_PERMISSIONS_FILE_VERSION,
      entries: this.entries,
    }
    try {
      writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      renameSync(temp, this.filePath)
    } catch (error) {
      try {
        unlinkSync(temp)
      } catch {
        // 临时文件清不掉时保留它，仍把原始写入错误报给调用方。
      }
      throw new AiPermissionError(
        'ai-permission-write-failed',
        `保存 AI 项目权限失败：${messageOf(error)}`,
        500,
      )
    }
  }

  /** 当前项目的权限状态。未知 projectId 会由作用域解析器抛错。 */
  get(projectId: unknown): AiPermissionState {
    const scope = this.resolveProject(projectId)
    return this.stateOf(scope)
  }

  private stateOf(scope: AiSessionScope): AiPermissionState {
    if (scope.kind === 'unfiled') {
      return {
        projectId: null,
        kind: 'unfiled',
        level: AI_PERMISSION_LEVEL_DEFAULT,
        canSetLevel: false,
        reason: '没有打开磁盘项目；AI 保持默认 L1 安全编辑。项目权限只适用于磁盘项目。',
        persisted: false,
      }
    }
    if (scope.kind === 'fixture') {
      return {
        projectId: scope.projectId,
        kind: 'fixture',
        level: AI_PERMISSION_LEVEL_DEFAULT,
        canSetLevel: false,
        reason: '演示夹具不是磁盘项目，不支持项目级权限；AI 保持默认 L1 安全编辑。',
        persisted: false,
      }
    }
    const projectId = scope.projectId
    if (projectId === null) {
      return {
        projectId: null,
        kind: 'unfiled',
        level: AI_PERMISSION_LEVEL_DEFAULT,
        canSetLevel: false,
        reason: '没有打开磁盘项目；AI 保持默认 L1 安全编辑。',
        persisted: false,
      }
    }
    const entry = this.entries[projectId]
    // 只有项目 id 与 canonical 目录都对上时旧授权才生效；项目移动或重建后
    // 自动回落 L1，避免把旧项目的 L2 权限带到一个路径相同但内容不同的目录。
    const matches =
      entry !== undefined &&
      entry.projectDir === scope.projectDir &&
      isAiPermissionLevel(entry.level)
    return {
      projectId,
      kind: 'project',
      level: matches ? entry.level : AI_PERMISSION_LEVEL_DEFAULT,
      canSetLevel: true,
      persisted: matches,
    }
  }

  /**
   * 设置当前项目权限。
   *
   * 只允许磁盘项目（`kind === 'project'`）；夹具/未归档都会得到可读的 400。
   */
  set(projectId: unknown, level: unknown): AiPermissionState {
    if (!isAiPermissionLevel(level) || !AI_PERMISSION_LEVELS.includes(level)) {
      throw new AiPermissionError(
        'ai-permission-level-invalid',
        `未知的 AI 权限级别：${String(level)}（可选 read / edit / project）。`,
        400,
      )
    }
    const scope = this.resolveProject(projectId)
    if (scope.kind !== 'project' || scope.projectId === null || scope.projectDir === null) {
      throw new AiPermissionError(
        'ai-permission-project-only',
        '只有磁盘项目可以设置 AI 项目权限；演示夹具与未归档会话始终使用默认 L1。',
        400,
      )
    }
    const projectIdValue = scope.projectId
    const previous = this.entries
    this.entries = {
      ...this.entries,
      [projectIdValue]: {
        level,
        projectDir: scope.projectDir,
        updatedAt: this.now().toISOString(),
      },
    }
    try {
      this.persist()
    } catch (error) {
      // 写入失败不能留下“内存里已升级、重启后又回落”的假状态。
      this.entries = previous
      throw error
    }
    return this.get(projectIdValue)
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
