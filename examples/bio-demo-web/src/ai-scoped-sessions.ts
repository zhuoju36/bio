/**
 * AI 会话、图片与"当前会话"指针的项目内存储。
 *
 * 三类数据都跟着磁盘项目走，放在项目的 `<project>/.bio/` 下：
 *
 * - `.bio/ai-sessions/<id>.json`：会话与事件日志（复用 `AiSessionStore`）；
 * - `.bio/ai-images/<sha256>.<ext>`：用户上传的图片原始字节；
 * - `.bio/ai-current/<profileId>.json`：该专业在这个项目里最后打开的会话 id。
 *
 * 夹具工作区没有磁盘目录，落到 `DATA_DIR/ai-scopes/` 下；没有任何工作区时
 * 使用 `unfiled`。这样即使当前工作区不是磁盘项目，AI 仍可用，只是不写进
 * 某个项目。旧版的 `DATA_DIR/ai-sessions` 与 `DATA_DIR/ai-images` 不迁移，
 * 由 `removeLegacyStorage()` 在启动时移除。
 *
 * 安全边界：磁盘项目的真实目录来自宿主的工作区解析器；写 `.bio` 之前会
 * 再次确认它及子目录都是项目目录内的真实目录，避免项目里的符号链接把
 * 会话/图片写到项目之外。读取时同样不跟随逃出项目的目录链接。
 */

import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'

import { AI_IMAGE_DIR } from './ai-images.ts'
import { AiSessionStore, isValidProfileId, isValidSessionId } from './ai-sessions.ts'
import type { AiSessionSnapshot } from './ai-sessions.ts'

/** 磁盘项目里的 AI 数据目录名。以 `.` 开头，文件管理器默认隐藏。 */
export const AI_PROJECT_DATA_DIR = '.bio'
/** 项目内的会话目录名。 */
export const AI_SESSION_DIR = 'ai-sessions'
/** 项目内的“当前会话”指针目录名。 */
export const AI_CURRENT_DIR = 'ai-current'
/** 夹具 / 未归档工作区的中央存储目录名。 */
export const AI_SCOPES_DIR = 'ai-scopes'

type AiScopeKind = 'project' | 'fixture' | 'unfiled'

export interface AiSessionScope {
  readonly kind: AiScopeKind
  /** 进程内缓存与日志用的稳定键。 */
  readonly key: string
  /** 传给会话/图片存储的基目录（`.bio` 或中央作用域目录）。 */
  readonly baseDir: string
  /** 磁盘项目的真实目录；其它作用域为 null。 */
  readonly projectDir: string | null
  /** 用户看到的工作区 id；unfiled 为 null。 */
  readonly projectId: string | null
}

/** 本模块只需要工作区解析器的两个能力（便于测试替身）。 */
export interface AiProjectAccess {
  readonly isProjectId: (id: unknown) => boolean
  readonly locate: (id: string) => { readonly rootPath: string; readonly relPath: string }
}

export interface AiScopedSessionManagerOptions {
  readonly dataDir: string
  readonly projectAccess?: AiProjectAccess
  readonly fixtureIds?: ReadonlySet<string>
  readonly warn?: (message: string) => void
}

/** 带 HTTP 语义的作用域/指针错误。 */
export class AiScopeError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'AiScopeError'
    this.code = code
    this.status = status
  }
}

interface ResolvedDirectories {
  readonly baseDir: string
  readonly dir: string
}

interface PointerRecord {
  readonly sessionId: string
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function inside(parent: string, candidate: string): boolean {
  const rest = relative(parent, candidate)
  return (
    rest === '' ||
    (rest !== '..' && !rest.startsWith('../') && !rest.startsWith('..\\') && !isAbsolute(rest))
  )
}

/** 读取 lstat 并区分“不存在”与其它错误。 */
function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
}

function safeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 60)
  return cleaned === '' ? 'scope' : cleaned
}

/**
 * 管理多个项目作用域内的会话存储与当前指针。
 *
 * 会话存储按目录懒加载；每个项目自己的 `.bio` 只有在真正创建/恢复会话或
 * 上传图片时才会按需建立。全新项目仅被打开、还没用过 AI 时不会出现 `.bio`。
 */
export class AiScopedSessionManager {
  private readonly dataDir: string
  private readonly projectAccess: AiProjectAccess | undefined
  private readonly fixtureIds: ReadonlySet<string>
  private readonly warn: (message: string) => void
  private readonly stores = new Map<string, Promise<AiSessionStore>>()

  constructor(options: AiScopedSessionManagerOptions) {
    this.dataDir = options.dataDir
    this.projectAccess = options.projectAccess
    this.fixtureIds = options.fixtureIds ?? new Set<string>()
    this.warn = options.warn ?? ((message) => console.warn(`[bio-ai-session] ${message}`))
  }

  /**
   * 解析 projectId → 作用域（纯路径判定，不创建目录）。
   *
   * 空值表示“没有工作区”，使用 unfiled；未知项目 id 返回 400，而不是悄悄
   * 写进中央兜底目录——否则用户会以为会话保存在项目里。
   */
  resolve(projectId: unknown): AiSessionScope {
    if (projectId === null || projectId === undefined) return this.unfiledScope()
    if (typeof projectId !== 'string') {
      throw new AiScopeError('ai-project-invalid', 'projectId 必须是字符串。')
    }
    if (projectId.trim() === '') return this.unfiledScope()

    if (this.projectAccess !== undefined) {
      let isDiskProject = false
      try {
        isDiskProject = this.projectAccess.isProjectId(projectId)
      } catch {
        isDiskProject = false
      }
      if (isDiskProject) return this.diskScope(projectId)
    }

    if (this.fixtureIds.has(projectId)) return this.fixtureScope(projectId)

    throw new AiScopeError(
      'ai-project-unknown',
      `未知的工作区 ${projectId}：无法定位项目目录，AI 会话不会写入其它位置。`,
      400,
    )
  }

  /**
   * 取项目作用域内的会话存储；目录按需创建并懒加载已有会话。
   *
   * 同一路径的并发请求共用一次加载，避免两个存储实例互相覆盖内存状态。
   */
  async store(projectId: unknown): Promise<AiSessionStore> {
    return this.storeFor(this.resolve(projectId))
  }

  /**
   * 读“当前会话”：先读指针，再在对应项目的会话存储里找。
   *
   * 指针缺失、损坏、指向不存在的会话、或专业不匹配时都当作没有当前会话；
   * 坏指针会被清理。读之前不创建任何目录，因此不会因为打开面板就生成 `.bio`。
   */
  async current(projectId: unknown, profileId: unknown): Promise<AiSessionSnapshot | null> {
    const profile = this.requireProfile(profileId)
    const scope = this.resolve(projectId)
    const dirs = await this.ensureDirectory(scope, AI_CURRENT_DIR, false)
    if (dirs === null) return null
    const target = join(dirs.dir, `${profile}.json`)
    const pointer = await this.readPointer(target, profile)
    if (pointer === null) return null

    const store = await this.storeFor(scope)
    const snapshot = store.get(pointer.sessionId)
    if (snapshot === undefined) {
      await this.removePointer(target)
      return null
    }
    if (snapshot.profileId !== undefined && snapshot.profileId !== profile) {
      await this.removePointer(target)
      return null
    }
    return snapshot
  }

  /**
   * 删除“当前会话”指针（`/clear`）。没有指针、没有 `.bio` 时都是空操作。
   */
  async clearCurrent(projectId: unknown, profileId: unknown): Promise<void> {
    const profile = this.requireProfile(profileId)
    const scope = this.resolve(projectId)
    const dirs = await this.ensureDirectory(scope, AI_CURRENT_DIR, false)
    if (dirs === null) return
    await rm(join(dirs.dir, `${profile}.json`), { force: true })
  }

  /**
   * 创建（或按 id 恢复）会话；显式提供 profileId 时把它设为当前会话。
   *
   * 指针写盘失败只告警、不影响创建结果：会话本身已经可继续，刷新后恢复
   * 不了总比整轮对话失败好。
   */
  async create(
    projectId: unknown,
    profileId: unknown,
    id?: string,
  ): Promise<AiSessionSnapshot> {
    if (profileId !== undefined && profileId !== null && !isValidProfileId(profileId)) {
      throw new AiScopeError(
        'ai-profile-invalid',
        'profileId 只能包含字母、数字、下划线与短横线（1–32 位）。',
      )
    }
    const profile = typeof profileId === 'string' ? profileId : null
    const scope = this.resolve(projectId)
    const store = await this.storeFor(scope)
    const snapshot = store.create(id, profile ?? undefined)
    if (profile !== null) {
      // 复用已有 id 时不能把别的专业的会话挂到当前专业的指针上。
      if (snapshot.profileId === undefined || snapshot.profileId === profile) {
        try {
          await this.writePointer(scope, profile, snapshot.id)
        } catch (error) {
          this.warn(`写入当前会话指针失败：${messageOf(error)}`)
        }
      }
    }
    return snapshot
  }

  /**
   * 取项目内图片目录对应的存储基目录（传给 `saveAiImage` / `readAiImage`）。
   *
   * 返回 null 表示目录不存在且不创建（读取场景）；写入时用 `create: true`。
   */
  async imagesBaseDir(projectId: unknown, options: { readonly create: boolean }): Promise<string | null> {
    const scope = this.resolve(projectId)
    const dirs = await this.ensureDirectory(scope, AI_IMAGE_DIR, options.create)
    return dirs === null ? null : dirs.baseDir
  }

  /**
   * 移除旧版集中存储（会话 + 图片）。用户明确要求旧会话不迁移，升级后直接
   * 丢弃；新的中央兜底在 `ai-scopes/` 下，不会被这里删到。
   */
  async removeLegacyStorage(): Promise<void> {
    for (const name of [AI_SESSION_DIR, AI_IMAGE_DIR]) {
      try {
        await rm(join(this.dataDir, name), { recursive: true, force: true })
      } catch (error) {
        this.warn(`移除旧 AI 存储 ${name} 失败：${messageOf(error)}`)
      }
    }
  }

  private requireProfile(profileId: unknown): string {
    if (!isValidProfileId(profileId)) {
      throw new AiScopeError(
        'ai-profile-invalid',
        'profileId 只能包含字母、数字、下划线与短横线（1–32 位）。',
      )
    }
    return profileId
  }

  private unfiledScope(): AiSessionScope {
    return {
      kind: 'unfiled',
      key: 'unfiled',
      baseDir: join(this.dataDir, AI_SCOPES_DIR, 'unfiled'),
      projectDir: null,
      projectId: null,
    }
  }

  private fixtureScope(projectId: string): AiSessionScope {
    const hash = createHash('sha256').update(projectId).digest('hex').slice(0, 8)
    return {
      kind: 'fixture',
      key: `fixture:${projectId}`,
      baseDir: join(this.dataDir, AI_SCOPES_DIR, `fixture-${safeSegment(projectId)}-${hash}`),
      projectDir: null,
      projectId,
    }
  }

  private diskScope(projectId: string): AiSessionScope {
    const access = this.projectAccess
    if (access === undefined) {
      throw new AiScopeError('ai-project-unknown', `无法定位项目 ${projectId} 的目录。`)
    }
    let located: { readonly rootPath: string; readonly relPath: string }
    try {
      located = access.locate(projectId)
    } catch (error) {
      throw new AiScopeError(
        'ai-project-unavailable',
        `无法定位项目 ${projectId}：${messageOf(error)}`,
        404,
      )
    }

    let realRoot: string
    try {
      realRoot = realpathSync(located.rootPath)
    } catch (error) {
      throw new AiScopeError(
        'ai-project-unavailable',
        `项目所属工作区根目录不可访问：${messageOf(error)}`,
        404,
      )
    }
    let realDir: string
    try {
      realDir = realpathSync(resolve(realRoot, located.relPath))
    } catch (error) {
      throw new AiScopeError(
        'ai-project-unavailable',
        `项目目录不可访问（${located.relPath}）：${messageOf(error)}`,
        404,
      )
    }
    if (!inside(realRoot, realDir)) {
      throw new AiScopeError(
        'ai-project-unsafe',
        `项目目录经符号链接逃出工作区根目录：${located.relPath}；拒绝保存 AI 数据。`,
      )
    }
    try {
      if (!statSyncIsDirectory(realDir)) {
        throw new AiScopeError(
          'ai-project-unavailable',
          `项目路径不是目录：${located.relPath}`,
          404,
        )
      }
    } catch (error) {
      if (error instanceof AiScopeError) throw error
      throw new AiScopeError(
        'ai-project-unavailable',
        `项目目录不可访问（${located.relPath}）：${messageOf(error)}`,
        404,
      )
    }
    let projectFile: ReturnType<typeof lstatSync> | null
    try {
      projectFile = lstatOrNull(join(realDir, 'project.json'))
    } catch (error) {
      throw new AiScopeError(
        'ai-project-unavailable',
        `无法读取项目标记 project.json：${messageOf(error)}`,
        404,
      )
    }
    if (projectFile === null) {
      throw new AiScopeError(
        'ai-project-unavailable',
        `项目目录缺少 project.json：${located.relPath}；拒绝保存 AI 数据。`,
        404,
      )
    }
    return {
      kind: 'project',
      key: `project:${realDir}`,
      baseDir: join(realDir, AI_PROJECT_DATA_DIR),
      projectDir: realDir,
      projectId,
    }
  }

  private async storeFor(scope: AiSessionScope): Promise<AiSessionStore> {
    const cached = this.stores.get(scope.key)
    if (cached !== undefined) return cached
    const pending = (async () => {
      const dirs = await this.ensureDirectory(scope, AI_SESSION_DIR, true)
      if (dirs === null) {
        throw new AiScopeError('ai-scope-unavailable', '会话目录无法创建。', 500)
      }
      const store = new AiSessionStore({ dir: dirs.dir, warn: this.warn })
      await store.load()
      return store
    })()
    this.stores.set(scope.key, pending)
    try {
      return await pending
    } catch (error) {
      if (this.stores.get(scope.key) === pending) this.stores.delete(scope.key)
      throw error
    }
  }

  /**
   * 校验并（按需）创建作用域下的一个子目录。
   *
   * 磁盘项目必须保证 `.bio` 与子目录的真实路径都在项目真实目录内。项目里
   * 预先放一个指向外部的 `.bio` 或 `.bio/ai-images` 会被拒绝，而不是把数据
   * 写出去。中央兜底作用域由本进程创建，不涉及用户项目的链接。
   */
  private async ensureDirectory(
    scope: AiSessionScope,
    leaf: string,
    create: boolean,
  ): Promise<ResolvedDirectories | null> {
    if (scope.kind !== 'project') {
      const baseDir = scope.baseDir
      const dir = join(baseDir, leaf)
      if (create) {
        await mkdir(dir, { recursive: true })
        return { baseDir, dir }
      }
      try {
        const entry = await stat(dir)
        return entry.isDirectory() ? { baseDir, dir } : null
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') return null
        throw error
      }
    }

    const projectDir = scope.projectDir
    if (projectDir === null) {
      throw new AiScopeError('ai-scope-unavailable', '磁盘项目缺少真实目录。', 500)
    }
    const baseDir = scope.baseDir
    let baseReal: string
    const baseEntry = lstatOrNull(baseDir)
    if (baseEntry === null) {
      if (!create) return null
      await mkdir(baseDir)
      baseReal = realpathSync(baseDir)
    } else {
      try {
        baseReal = realpathSync(baseDir)
      } catch (error) {
        throw new AiScopeError(
          'ai-scope-unsafe',
          `项目 AI 数据目录 .bio 不可访问：${messageOf(error)}`,
        )
      }
    }
    this.assertDirectoryInside(projectDir, baseReal, '.bio')

    const dir = join(baseReal, leaf)
    const dirEntry = lstatOrNull(dir)
    let dirReal: string
    if (dirEntry === null) {
      if (!create) return null
      await mkdir(dir)
      dirReal = realpathSync(dir)
    } else {
      try {
        dirReal = realpathSync(dir)
      } catch (error) {
        throw new AiScopeError(
          'ai-scope-unsafe',
          `项目 AI 数据子目录 ${leaf} 不可访问：${messageOf(error)}`,
        )
      }
    }
    this.assertDirectoryInside(baseReal, dirReal, leaf)
    return { baseDir: baseReal, dir: dirReal }
  }

  private assertDirectoryInside(parent: string, candidate: string, label: string): void {
    if (!inside(parent, candidate)) {
      throw new AiScopeError(
        'ai-scope-unsafe',
        `AI 数据目录 ${label} 经符号链接逃出项目目录；拒绝读写。`,
      )
    }
    if (!statSyncIsDirectory(candidate)) {
      throw new AiScopeError('ai-scope-unsafe', `AI 数据路径 ${label} 不是目录。`)
    }
  }

  private async writePointer(
    scope: AiSessionScope,
    profileId: string,
    sessionId: string,
  ): Promise<void> {
    if (!isValidSessionId(sessionId)) {
      throw new AiScopeError('ai-session-invalid', '会话 id 形状不合法。')
    }
    const dirs = await this.ensureDirectory(scope, AI_CURRENT_DIR, true)
    if (dirs === null) {
      throw new AiScopeError('ai-scope-unavailable', '无法创建当前会话目录。', 500)
    }
    const target = join(dirs.dir, `${profileId}.json`)
    const temp = `${target}.${process.pid}.${Date.now().toString(36)}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(temp, `${JSON.stringify({ version: 1, sessionId })}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    try {
      await rename(temp, target)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
  }

  private async readPointer(target: string, profileId: string): Promise<PointerRecord | null> {
    let text: string
    try {
      text = await readFile(target, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return null
      this.warn(`读取当前会话指针失败（${profileId}）：${messageOf(error)}`)
      return null
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      this.warn(`当前会话指针损坏（${profileId}），已忽略并清理。`)
      await this.removePointer(target)
      return null
    }
    const sessionId =
      parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)['sessionId']
        : undefined
    if (!isValidSessionId(sessionId)) {
      this.warn(`当前会话指针形状不合法（${profileId}），已忽略并清理。`)
      await this.removePointer(target)
      return null
    }
    return { sessionId }
  }

  private async removePointer(target: string): Promise<void> {
    try {
      await rm(target, { force: true })
    } catch (error) {
      this.warn(`清理当前会话指针失败：${messageOf(error)}`)
    }
  }
}

/** 同步检查路径是目录（跟随链接）。调用方已做边界校验。 */
function statSyncIsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
