/**
 * **项目级 AI 工具**（保存 / 打开 / 新建工作区 / 导出结果 / 导出模型）——服务端执行。
 *
 * ## 为什么这组工具住在宿主而不是结构工具表插件
 *
 * 保存要写"当前项目"的磁盘路径，打开要换掉工作台里的文档并清历史/结果，新建要
 * 在工作区根下建目录，导出要把 CSV 写进当前项目目录——四件事都依赖宿主独有的状态：
 * `DocumentSession`（当前文档属于哪个磁盘项目、撤销历史）与工作区根
 * （`WorkspaceProjectResolver` / `WorkspaceRootsRegistry`）。结构工具表插件只拿到
 * 编排服务面（`ctx.structAnalysis`），刻意不持有这些宿主状态。
 *
 * ## 不复用 HTTP 是**故意**的
 *
 * 复用 HTTP 端点意味着进程内回环请求自己：单线程 Node 上，一个正在处理
 * `/api/tools/call` 的请求去等自己另一个端点的响应，遇到同步求解会直接死锁。
 * 因此这里调用的是**端点背后的同一批函数**，而不是端点本身：
 *
 * | 动作 | 复用的实现 | 与哪个 HTTP 端点同源 |
 * |---|---|---|
 * | 保存 | {@link saveWorkspaceDocument} | `POST /api/workspace/save` |
 * | 打开 | {@link resolveCurrentDocument} + {@link openRequest} + `session.recordOpen` | `GET /api/state` + `POST /api/struct/open` |
 * | 新建 | {@link resolveRequestedRoot} + {@link createProjectWorkspace} | `POST /api/workspace/create` |
 * | 导出 | {@link buildStructSnapshot} / {@link modelCsv} / {@link resultsCsv} | `GET /api/struct/export/{results,model}.csv` |
 *
 * 序列化、版本门、派生、CSV 格式化都只有一份实现：工具不另写"AI 专用"的
 * 保存格式或 CSV 列。
 *
 * ## 影响面与确认（ADR-0016 §二）
 *
 * 五个工具都是 `impact: 'irreversible'`：写盘 / 覆盖文件 / 建目录，用户拿不回旧内容。
 * 网关要求请求体顶层 `confirmed: true`（提案卡被用户应用），工具本身**不信任**
 * 任何来自 `arguments` 的确认标志。`struct.open` 在"当前有未保存修改"时还要求
 * `arguments.discard === true`——这是第二道**服务端**闸门，不能只靠客户端弹窗：
 * 打开会清空历史与结果，静默丢弃未保存修改是不可接受的默认行为。
 * `struct.create_workspace` 只建目录 + 空白 `project.json`，**不自动打开**新项目。
 *
 * ## 磁盘安全边界（导出）
 *
 * 路径一律相对**当前项目目录**解释：
 *
 *  - 词法层用 {@link normalizeProjectRelativePath}：拒绝绝对路径、`..`、反斜杠、
 *    空字节、隐藏目录与 `node_modules`；
 *  - 真实层对父目录与项目目录都做 `realpath`，并比较"是否仍在项目目录内"——
 *    字符串前缀挡不住符号链接；
 *  - 目标已存在时必须是**普通文件**（不是目录、不是符号链接）；
 *  - 不允许覆盖项目自己的 `project.json`（把 CSV 写进工程文件是数据损毁）；
 *  - 写入走"同目录临时文件 + rename"，失败清理临时文件，不留半份 CSV。
 *
 * ## 并发与状态
 *
 * 工具执行体是**同步**的（Node 单线程下与其它请求不会交错），真正的并发风险
 * 来自"求解进行中换文档 / 写盘"：两个动作都先查 `analysis.solving` 并拒绝，
 * 文案与 HTTP 写路由的 409 一致（见 `solve-in-progress.ts`）。跨进程/多实例
 * 的互斥锁不在本阶段范围内（验收报告「遗留」如实记录）。
 */

import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import type { DocumentRegistries, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { canonicalizeIr } from '@building-in-one/bio-struct-analysis'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import type { DocumentSession } from './current-document.ts'
import { readWorkbenchDocument, resolveCurrentDocument } from './current-document.ts'
import { normalizeOpenDocument } from './document.ts'
import { exportableCasesOf, modelCsv, resultsCsv } from './export-csv.ts'
import { listWorkspaces } from './model.ts'
import { solveInProgressMessage } from './solve-in-progress.ts'
import { buildStructSnapshot } from './struct-snapshot.ts'
import { openRequest } from './struct-open.ts'
import { saveWorkspaceDocument } from './workspace-save.ts'
import {
  PROJECT_FILE_NAME,
  WorkspaceProjectError,
  createProjectWorkspace,
  normalizeProjectRelativePath,
} from './workspace-projects.ts'
import {
  WorkspaceRootError,
  resolveRequestedRoot,
  workspaceProjectIdOf,
} from './workspace-roots.ts'
import type { WorkspaceProjectResolver, WorkspaceRootsRegistry } from './workspace-roots.ts'

/* ────────────────────────────── 依赖 ────────────────────────────── */

/**
 * 工具表的依赖：**取当前服务 / 会话 / 项目解析器的函数**，而不是实例。
 *
 * profile 切换会重建 `ctx.structAnalysis` 与 `DocumentSession`（见 `server.ts`），
 * 工具只在启动时登记一次；调用时现取才能用到当前装配，与编辑类工具同一口径。
 */
export interface StructProjectToolDeps {
  /** 当前结构编排服务；未装配时返回 `undefined`（工具给出可操作错误）。 */
  readonly analysis: () => StructAnalysisService | undefined
  /** 当前会话（当前文档归属 + 撤销历史）。 */
  readonly session: () => DocumentSession
  /** 工作区根解析器（磁盘项目 id → 根 + 相对路径）。 */
  readonly projects: () => WorkspaceProjectResolver | undefined
  /** 宿主文档校验注册表（B-05 / ADR-0079 A-18）。 */
  readonly registries?: () => DocumentRegistries | undefined
  /**
   * 工作区**根注册表**（新建项目要按根 id 解析出真实目录）。
   *
   * 与 {@link projects} 分开：解析器只做"已有项目 id → 路径"，不包含"根列表 /
   * 默认根"；新建项目必须知道根在哪，而这只属于宿主设置。
   */
  readonly roots: () => WorkspaceRootsRegistry | undefined
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

/** 领域失败：消息会经 `runTool` 变成 200 + `{ ok:false, error }`。 */
class ToolDomainError extends Error {
  override readonly name = 'ToolDomainError'
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/** 当前服务；未装配时给出可操作错误。 */
function requireAnalysis(deps: StructProjectToolDeps): StructAnalysisService {
  const analysis = deps.analysis()
  if (analysis === undefined) {
    throw new ToolDomainError(
      '当前装配没有结构工作台（ctx.structAnalysis），无法保存 / 打开 / 导出；' +
        '请先切到 struct profile 并打开一个工作区。',
    )
  }
  return analysis
}

/** `analysis.solving` 的安全读取（插件版本错配时按"没在求解"处理，不抛）。 */
function isSolving(analysis: StructAnalysisService): boolean {
  try {
    return analysis.solving === true
  } catch {
    return false
  }
}

/** 求解进行中拒绝保存 / 打开：与 HTTP 写路由同一句话（`solve-in-progress.ts`）。 */
function assertNotSolving(analysis: StructAnalysisService, action: string): void {
  if (isSolving(analysis)) throw new ToolDomainError(solveInProgressMessage(action))
}

/**
 * 当前磁盘项目（写盘类工具的共同前置）。
 *
 * 判定顺序刻意是"先有没有项目，再是不是磁盘项目，最后有没有根解析器"：
 * 三者的修法不同（打开项目 / 换成磁盘项目 / 配置工作区根），混在一起报
 * "无法保存"会让模型反复重试同一个错误。
 */
function requireDiskProject(deps: StructProjectToolDeps): {
  readonly access: WorkspaceProjectResolver
  readonly projectId: string
} {
  const projectId = deps.session().active?.workspaceId
  if (projectId === undefined || projectId === '') {
    throw new ToolDomainError(
      '没有当前项目：请先打开一个磁盘工作区项目（左栏或 struct.open），' +
        '再保存 / 导出。演示夹具与外部打开的文件没有磁盘路径。',
    )
  }
  const access = deps.projects()
  if (access === undefined) {
    throw new ToolDomainError(
      '服务端没有配置工作区根目录（BIO_WORKSPACE_DIR / /api/workspace/roots），' +
        '无法把工作区 id 解析成磁盘目录；请先在「设置 → 工作区根目录」里添加一个根。',
    )
  }
  if (!access.isProjectId(projectId)) {
    throw new ToolDomainError(
      `当前文档不是磁盘项目（工作区 id：${projectId}；演示夹具或外部打开的文件没有磁盘目录），` +
        '不能保存 / 导出到项目。请先打开一个磁盘工作区项目（id 形如 default:项目名）。',
    )
  }
  return { access, projectId }
}

/** 路径 `candidate` 是否在 `root` 之内（两者都应是 realpath 过的绝对路径；精确路径段判定）。 */
function isInside(root: string, candidate: string): boolean {
  const rest = relative(root, candidate)
  return (
    rest === '' ||
    (rest !== '..' && !rest.startsWith('../') && !rest.startsWith('..\\') && !isAbsolute(rest))
  )
}

/** `WorkspaceProjectError` / `WorkspaceRootError` → 可操作文本；其它异常原样。 */
function workspaceErrorText(error: unknown): string {
  if (error instanceof WorkspaceProjectError || error instanceof WorkspaceRootError) {
    return error.message
  }
  return messageOf(error)
}

/** 当前项目的真实目录（已 realpath，且确认仍在根目录内）。 */
function projectDirectoryOf(
  access: WorkspaceProjectResolver,
  projectId: string,
): { readonly rootPath: string; readonly relPath: string; readonly realDir: string } {
  let ref
  try {
    ref = access.locate(projectId)
  } catch (error) {
    throw new ToolDomainError(`无法定位磁盘项目 ${projectId}：${workspaceErrorText(error)}`)
  }
  let realRoot: string
  try {
    realRoot = realpathSync(ref.rootPath)
  } catch {
    // 根目录在注册后被删掉：下面 realpath 项目目录会给出更具体的原因。
    realRoot = resolve(ref.rootPath)
  }
  let realDir: string
  try {
    realDir = realpathSync(resolve(realRoot, ref.relPath))
  } catch (error) {
    throw new ToolDomainError(
      `项目目录不可访问：${ref.relPath}（${messageOf(error)}）；请刷新工作区列表，` +
        '或在文件浏览器里确认该目录仍然存在。',
    )
  }
  if (!isInside(realRoot, realDir)) {
    throw new ToolDomainError(
      `项目目录经符号链接逃出工作区根目录：${ref.relPath}；拒绝写盘，请检查该目录里的符号链接。`,
    )
  }
  return { rootPath: realRoot, relPath: ref.relPath, realDir }
}

/* ────────────────────────────── 未保存判定 ────────────────────────────── */

/** 一次"当前文档有没有未保存修改"的结论。 */
interface UnsavedState {
  readonly dirty: boolean
  /** 给模型/用户看的具体原因（dirty=false 时也会写，便于诊断）。 */
  readonly reason: string
}

/**
 * 当前文档有没有**会因打开另一个项目而丢失**的修改。
 *
 * 两种口径，都来自服务端已经知道的**事实**，不猜内容差异：
 *
 *  1. 当前属于磁盘项目 → 与 `project.json` 的**规范化序列化**比较
 *     （{@link canonicalizeIr}：键排序、数字 `toPrecision(12)`）。与
 *     `hashAnalysisModel` 同一套规范化规则，不手维护字段清单；
 *  2. 当前不是磁盘项目（夹具 / 生成结果 / 外部打开）→ 看服务端历史里有没有
 *     可撤销的编辑。夹具本来就存不到磁盘，但内存里的编辑同样会在打开时被丢弃。
 *
 * 读不出磁盘项目文件时按**脏**处理：内存里的那份可能是唯一副本，宁可要求
 * 显式 `discard:true`，也不静默覆盖。
 */
function unsavedStateOf(
  analysis: StructAnalysisService,
  session: DocumentSession,
  access: WorkspaceProjectResolver | undefined,
): UnsavedState {
  const current = readWorkbenchDocument({ structAnalysis: analysis })
  if (current === undefined) return { dirty: false, reason: '当前没有打开文档' }

  const workspaceId = session.active?.workspaceId
  if (workspaceId !== undefined && access !== undefined && access.isProjectId(workspaceId)) {
    let onDisk: ProjectDocumentV8
    try {
      const loaded = access.read(workspaceId)
      onDisk = normalizeOpenDocument(loaded.raw)
    } catch (error) {
      return {
        dirty: true,
        reason:
          `当前项目 ${workspaceId} 的 project.json 读不出来（${workspaceErrorText(error)}），` +
          '内存里的文档可能是唯一副本',
      }
    }
    let same: boolean
    try {
      same = canonicalizeIr(onDisk) === canonicalizeIr(current)
    } catch {
      // 规范化失败 = 无法证明两份相同；按脏处理（安全方向）。
      same = false
    }
    if (same) return { dirty: false, reason: '当前文档与磁盘上的 project.json 一致' }
    return {
      dirty: true,
      reason: `当前项目 ${workspaceId} 有未保存到磁盘的修改（与 project.json 不一致）`,
    }
  }

  const history = session.historyState()
  if (history.canUndo) {
    return {
      dirty: true,
      reason:
        `当前文档不是磁盘项目（工作区 id：${workspaceId ?? '未知'}，无法保存到 project.json），` +
        `但内存里有 ${history.undoSteps} 步未保存的编辑`,
    }
  }
  return { dirty: false, reason: '当前文档不是磁盘项目，但内存里没有未保存的编辑' }
}

/* ────────────────────────────── 导出路径 ────────────────────────────── */

/** 一个已校验的导出目标。 */
interface ExportTarget {
  /** 绝对路径（已 realpath 的父目录 + 文件名）。 */
  readonly absolutePath: string
  /** 相对**项目目录**的 POSIX 路径（返回给模型 / 界面显示）。 */
  readonly relativePath: string
  /** 是否覆盖了已存在的文件。 */
  readonly overwritten: boolean
}

/** 导出允许的相对路径：词法校验 + 真实目录校验，见文件头「磁盘安全边界」。 */
function resolveExportTarget(options: {
  readonly access: WorkspaceProjectResolver
  readonly projectId: string
  readonly requested: unknown
  readonly fallbackName: string
}): ExportTarget {
  const project = projectDirectoryOf(options.access, options.projectId)

  let relativePath: string
  if (options.requested === undefined) {
    relativePath = options.fallbackName
  } else if (typeof options.requested !== 'string') {
    throw new ToolDomainError(
      'path 必须是字符串形式的相对 POSIX 路径（例如 exports/results.csv）；' +
        '省略时自动用时间戳文件名。',
    )
  } else if (options.requested.trim() === '') {
    relativePath = options.fallbackName
  } else {
    try {
      relativePath = normalizeProjectRelativePath(options.requested, {
        label: '导出路径 path',
        allowEmpty: false,
      })
    } catch (error) {
      throw new ToolDomainError(
        `${workspaceErrorText(error)}；导出路径必须相对**当前项目目录**（例如 results.csv、` +
          'exports/results.csv），不允许绝对路径、`..`、反斜杠或隐藏目录。',
      )
    }
  }

  const fileName = posix.basename(relativePath)
  if (fileName.toLowerCase() === PROJECT_FILE_NAME) {
    throw new ToolDomainError(
      `导出路径不能是项目文件 ${PROJECT_FILE_NAME}；请换一个文件名（例如 results-<时间戳>.csv）。`,
    )
  }

  const parentRel = posix.dirname(relativePath)
  const parentAbsolute = parentRel === '.' ? project.realDir : resolve(project.realDir, parentRel)
  let realParent: string
  try {
    realParent = realpathSync(parentAbsolute)
  } catch (error) {
    throw new ToolDomainError(
      `导出目录不存在或不可访问：${parentRel === '.' ? '.' : parentRel}（${messageOf(error)}）；` +
        '请先在文件浏览器里创建该目录，或改用项目根目录下的路径。',
    )
  }
  if (!isInside(project.realDir, realParent)) {
    throw new ToolDomainError(
      `导出路径经符号链接逃出项目目录：${relativePath}；拒绝写盘，请检查该目录里的符号链接。`,
    )
  }
  let isDirectory = false
  try {
    isDirectory = lstatSync(realParent).isDirectory()
  } catch {
    isDirectory = false
  }
  if (!isDirectory) {
    throw new ToolDomainError(`导出路径的父级不是目录：${parentRel === '.' ? '.' : parentRel}。`)
  }

  const absolutePath = join(realParent, fileName)
  let overwritten = false
  try {
    const stat = lstatSync(absolutePath)
    // 目标已存在：只允许覆盖普通文件。符号链接可能指向项目之外（realpath 校验
    // 过的是父目录，不是链接指向），目录则会让 rename 以难懂的方式失败。
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new ToolDomainError(
        `导出目标已存在但不是普通文件：${relativePath}；请换一个文件名，或先手动处理它。`,
      )
    }
    overwritten = true
  } catch (error) {
    if (error instanceof ToolDomainError) throw error
    // ENOENT：目标不存在，正常写入。
  }

  return { absolutePath, relativePath, overwritten }
}

/**
 * 原子写文本：同目录临时文件 + `rename`。
 *
 * 临时文件用隐藏名（`.xxx.tmp-…`）：工作区发现扫描跳过隐藏项，写到一半不会
 * 被当成项目；失败时删掉临时文件，目标文件保持原样。
 */
function writeTextAtomically(target: string, text: string, relativePath: string): number {
  const tmp = join(
    dirname(target),
    `.${basename(target)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, target)
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // 清理失败不能盖住"为什么没写成"。
    }
    throw new ToolDomainError(
      `写出 ${relativePath} 失败：${messageOf(error)}；目标文件未被修改` +
        '（临时文件已尽量清理）。',
    )
  }
  return Buffer.byteLength(text, 'utf8')
}

/** 默认文件名里的时间戳（UTC，压缩成 `YYYYMMDDhhmmss-mmm`，排序即时间序）。 */
function timestampName(date = new Date()): string {
  const iso = date.toISOString()
  return `${iso.slice(0, 19).replace(/[-:T]/gu, '')}-${iso.slice(20, 23)}`
}

/* ────────────────────────────── struct.save ────────────────────────────── */

function saveProjectTool(deps: StructProjectToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.save',
    impact: 'irreversible',
    description:
      '把**当前打开的项目**写回它在磁盘上的 project.json（与界面「保存」同一套原子写：' +
      '同目录临时文件 + rename；只覆盖该项目自己的 project.json，不碰其它文件）。' +
      '不可撤销：会覆盖磁盘上的旧内容，需要用户确认（网关要求请求体顶层 confirmed:true）。' +
      '前置：当前文档必须来自磁盘工作区项目（id 形如 default:项目名）；演示夹具 / ' +
      '外部打开的文件没有可保存路径，会返回可操作错误。求解进行中拒绝保存。' +
      '成功返回相对路径、保存时间、字节数与回读磁盘内容算出的 SHA-256。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', required: true, description: '项目工作区 id' },
          path: {
            type: 'string',
            required: true,
            description: '相对工作区根目录的项目文件路径（形如 项目名/project.json）',
          },
          savedAt: { type: 'string', required: true, description: '保存时间（ISO 8601，UTC）' },
          bytes: { type: 'number', required: true, description: '写入文件的字节数（UTF-8）' },
          sha256: {
            type: 'string',
            required: true,
            description: '写入后回读磁盘内容的 SHA-256（十六进制），用于核对磁盘状态',
          },
          members: { type: 'number', required: true, description: '保存时的构件总数' },
          note: { type: 'string', required: true, description: '一句话结论' },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已保存「${value.workspace}」→ ${value.path}` +
            `（${value.bytes} 字节，${value.members} 个构件；${value.savedAt}）`,
        },
      ],
    },
    execute() {
      const analysis = requireAnalysis(deps)
      assertNotSolving(analysis, '保存项目')
      const { access, projectId } = requireDiskProject(deps)
      const project = projectDirectoryOf(access, projectId)

      const outcome = saveWorkspaceDocument({
        root: access,
        session: deps.session(),
        // 与 HTTP 路由传 host.ctx 等价：保存只读 `structAnalysis.document()`。
        workbench: { structAnalysis: analysis },
      })
      if (!outcome.ok) {
        throw new ToolDomainError(`${outcome.code}：${outcome.message}`)
      }
      if (!outcome.saved) {
        // requireDiskProject 已经挡掉非磁盘项目；走到这里只可能是会话在两次判定
        // 之间变了（当前实现是同步代码，不会发生，但消息仍然可操作）。
        throw new ToolDomainError(
          '当前文档不是磁盘项目（夹具或外部打开的文件），没有可保存的 project.json；' +
            '请先打开一个磁盘工作区项目。',
        )
      }

      const savedAt = new Date().toISOString()
      const absolutePath = join(project.realDir, PROJECT_FILE_NAME)
      let text: string
      try {
        // 回读而不是复用内存里的序列化：报告的哈希必须描述**磁盘上真正写的字节**。
        text = readFileSync(absolutePath, 'utf8')
      } catch (error) {
        throw new ToolDomainError(
          `project.json 已写入（${outcome.path}），但回读失败：${messageOf(error)}；` +
            '保存本身已完成，请检查磁盘后再决定是否重试（重试是安全的）。',
        )
      }
      const document = readWorkbenchDocument({ structAnalysis: analysis })
      const members = document === undefined ? 0 : document.members.length
      return {
        workspace: projectId,
        path: outcome.path,
        savedAt,
        bytes: Buffer.byteLength(text, 'utf8'),
        sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
        members,
        note:
          `已保存到 ${outcome.path}（${members} 个构件）；` +
          '磁盘上现在就是当前文档的状态。旧求解结果仍按 inputHash 判定是否过期。',
      }
    },
  })
}

/* ────────────────────────────── struct.open ────────────────────────────── */

/** 打开失败的诊断文本：把"未知工作区 / 磁盘项目错误 / 其它"都说清楚。 */
function describeOpenFailure(workspace: string, error: unknown): string {
  const detail = workspaceErrorText(error)
  if (error instanceof WorkspaceProjectError || error instanceof WorkspaceRootError) {
    return `无法打开 ${workspace}：${detail}`
  }
  const fixtures = listWorkspaces()
    .map((item) => item.id)
    .join('、')
  return (
    `无法打开 ${workspace}：${detail}。` +
    (fixtures === ''
      ? '磁盘项目 id 见 /api/workspaces（形如 default:项目名）。'
      : `演示夹具可用 id：${fixtures}；磁盘项目 id 见 /api/workspaces（形如 default:项目名）。`)
  )
}

function openProjectTool(deps: StructProjectToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.open',
    impact: 'irreversible',
    description:
      '打开一个工作区项目并把它交给结构工作台（与界面打开工作区**同一条链**：' +
      '读文档 → 版本门 → 宽松打开 editable → 登记归属）。' +
      '参数 workspace 是工作区 id：磁盘项目为 `<根 id>:<相对路径>`（如 default:项目A、' +
      'work:子目录/项目），演示夹具直接用名字（如 portal-frame）；完整列表见 /api/workspaces。' +
      '副作用：整份替换当前文档，**清空撤销/重做历史与当前求解结果**（不跨项目撤销）。' +
      '不可撤销，需要用户确认。当前项目有未保存修改（与 project.json 不一致，或非磁盘项目' +
      '但内存里有编辑）时**拒绝打开**，除非参数里显式传 discard:true——那是"我确认丢弃"的' +
      '第二道服务端闸门，不能只靠客户端弹窗。求解进行中拒绝打开。',
    parameters: {
      workspace: {
        type: 'string',
        required: true,
        description:
          '要打开的工作区 id：磁盘项目 `<根 id>:<相对路径>`（如 default:项目A），' +
          '或演示夹具名（如 portal-frame）。空字符串 / 未知 id 会被显式拒绝。',
      },
      discard: {
        type: 'boolean',
        description:
          '当前项目有未保存修改时必须显式传 true 才允许丢弃（缺省 / false 时拒绝并说明）。' +
          '打开本身不可撤销：历史与旧结果都会被清空。',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', required: true, description: '规范化的工作区 id' },
          name: { type: 'string', required: true, description: '工作区显示名' },
          members: { type: 'number', required: true, description: '打开后的构件总数' },
          mode: {
            type: 'string',
            required: true,
            enum: ['strict', 'editable'],
            description: '打开模式；本工具固定 editable（坏文档也能进编辑器修）',
          },
          editable: {
            type: 'boolean',
            required: true,
            description: '是否以 editable（可编辑修复）模式打开；本工具恒为 true',
          },
          analysisBlocked: {
            type: 'boolean',
            required: true,
            description:
              'true = 只能编辑、不能分析（打开时存在 error 级问题）；修好后需重新打开才能求解',
          },
          issueCount: {
            type: 'number',
            required: true,
            description:
              '打开决策口径（打开时刻的宿主特化注册表快照）的问题条数；0 表示没有 error/warning',
          },
          clearedHistory: {
            type: 'boolean',
            required: true,
            description: '是否清空了撤销/重做历史（打开项目恒为 true）',
          },
          note: { type: 'string', required: true, description: '一句话结论' },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已打开「${value.name}」（${value.workspace}）：${value.members} 个构件` +
            `${value.analysisBlocked ? '，只能编辑（存在 error 级问题）' : ''}；` +
            '撤销历史与旧结果已清空',
        },
      ],
    },
    execute(args) {
      const raw = args.workspace
      const workspace = typeof raw === 'string' ? raw.trim() : ''
      if (workspace === '') {
        throw new ToolDomainError(
          '缺少 workspace：需要工作区 id（磁盘项目形如 default:项目名，演示夹具如 portal-frame）；' +
            '可用列表见 /api/workspaces。',
        )
      }
      const analysis = requireAnalysis(deps)
      assertNotSolving(analysis, '切换项目')
      const session = deps.session()
      const access = deps.projects()

      const previous = readWorkbenchDocument({ structAnalysis: analysis })
      const unsaved = unsavedStateOf(analysis, session, access)
      if (unsaved.dirty && args.discard !== true) {
        throw new ToolDomainError(
          `拒绝打开「${workspace}」：${unsaved.reason}。打开会丢弃这些修改且不可撤销；` +
            '请先调用 struct.save 保存，或确认丢弃后在参数里显式传 discard:true 重新调用' +
            '（提案会再次要求用户确认）。',
        )
      }

      // `ctx` 传 undefined：打开必须读**磁盘 / 夹具的最新版本**，而不是工作台里
      // 可能被编辑过的内存文档（否则 discard:true 会"打开"回同一份脏文档）。
      let resolved
      try {
        resolved = resolveCurrentDocument(undefined, workspace, {}, session, access)
      } catch (error) {
        throw new ToolDomainError(describeOpenFailure(workspace, error))
      }

      const canonicalId = resolved.info.id
      const attempt = openRequest(
        analysis,
        { document: resolved.document, mode: 'editable', workspace: canonicalId },
        {
          // 打开是**换工程**：清空两栈，旧项目的编辑不能"撤"到新项目。
          opened: (document) =>
            session.recordOpen(previous, document, canonicalId, { clear: true }),
        },
        deps.registries?.(),
      )
      if (!attempt.ok) {
        const issues = attempt.issues
          .slice(0, 5)
          .map((issue) => `${issue.code}: ${issue.message}`)
          .join('；')
        throw new ToolDomainError(
          `打开「${workspace}」被拒绝：${attempt.error}` +
            (issues === '' ? '' : `（${issues}）`),
        )
      }

      const opened = readWorkbenchDocument({ structAnalysis: analysis }) ?? resolved.document
      const members = Array.isArray(opened.members) ? opened.members.length : 0
      const issueCount = attempt.issues.length
      const analysisBlocked = attempt.analysisBlocked
      return {
        workspace: canonicalId,
        name: resolved.info.name,
        members,
        mode: attempt.mode,
        editable: attempt.mode === 'editable',
        analysisBlocked,
        issueCount,
        clearedHistory: true,
        note:
          `已打开「${resolved.info.name}」（${canonicalId}）：${members} 个构件；` +
          '撤销历史与旧求解结果已清空。' +
          (analysisBlocked
            ? `打开时存在 ${issueCount} 条问题，文档只能编辑、不能分析；修好后重新 struct.open 才能求解。`
            : `打开决策口径有 ${issueCount} 条问题（warning 不阻止求解）。`),
      }
    },
  })
}

/* ────────────────────────────── 导出 ────────────────────────────── */

function exportResultsTool(deps: StructProjectToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.export_results',
    impact: 'irreversible',
    description:
      '把**当前求解结果**导出成 CSV（与「文件 → 导出结果」同一份格式化：BOM + CRLF + ' +
      '12 位有效数字）。静态工况/静力组合仍是位移 / 端力 / 反力 / 平衡四张表；' +
      '独立反应谱工况导出正幅值的位移 / 端力 / 反力表并标明“幅值、无符号”；' +
      '含 RSA 的 linear-add 组合导出逐分量 min/max/governing 包络表，并在包络字段/覆盖' +
      '不完整时返回可操作错误（不截断、不补零，也不把 governing 冒充普通静力组合）。' +
      '不可撤销：会写盘并可能覆盖同名文件，需要用户确认。' +
      '参数 path 相对**当前项目目录**（例如 results.csv、exports/结果.csv）：不允许绝对路径、' +
      '`..`、反斜杠、隐藏目录，父目录必须已存在，且不能覆盖 project.json；' +
      '省略时写到项目根目录的 results-<时间戳>.csv。' +
      '前置：已打开磁盘项目、且有一份**未过期**的求解结果；没有结果 / 结果过期 / 多工况未指定 ' +
      'case 都会返回可操作错误（不导出旧数值，也不替用户猜工况）。',
    parameters: {
      path: {
        type: 'string',
        description:
          '相对当前项目目录的 POSIX 路径（如 results.csv、exports/results.csv）；' +
          '省略时用 results-<时间戳>.csv。不能是绝对路径 / 含 .. / 隐藏目录 / project.json。',
      },
      case: {
        type: 'string',
        description:
          '工况或组合名（可为静力工况、独立反应谱工况或组合包络）。' +
          '只有一个可导出结果时可省略；多个必须指定，否则返回可用列表。',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', required: true, description: '项目工作区 id' },
          path: {
            type: 'string',
            required: true,
            description: '相对当前项目目录的 CSV 路径',
          },
          case: { type: 'string', required: true, description: '实际导出的工况 / 组合名' },
          bytes: { type: 'number', required: true, description: '写入文件的字节数（UTF-8）' },
          exportedAt: { type: 'string', required: true, description: '导出时间（ISO 8601，UTC）' },
          overwritten: {
            type: 'boolean',
            required: true,
            description: '是否覆盖了已存在的同名文件',
          },
          note: { type: 'string', required: true, description: '一句话结论' },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已导出结果到 ${value.path}（工况「${value.case}」，${value.bytes} 字节` +
            `${value.overwritten ? '；覆盖了同名文件' : ''}）`,
        },
      ],
    },
    execute(args) {
      const analysis = requireAnalysis(deps)
      const { access, projectId } = requireDiskProject(deps)
      const caseName = typeof args.case === 'string' ? args.case : ''

      // 走与 `/api/struct/state` 相同的 `(工作区, revision)` 派生缓存：同一份
      // 文档刚被界面读过时，导出不再全量重派生一次（10 万构件 1.84 s）。
      const snapshot = buildStructSnapshot(analysis, undefined, { workspaceId: projectId })
      const generated = resultsCsv(snapshot, caseName)
      if (!generated.ok) {
        // 领域错误码原样带上：模型能据此区分"还没算"与"指定了不存在的工况"。
        throw new ToolDomainError(`${generated.error.code}：${generated.error.message}`)
      }
      const names = Object.keys(exportableCasesOf(snapshot.run?.result))
      const selectedCase = caseName === '' ? (names[0] ?? '') : caseName

      const target = resolveExportTarget({
        access,
        projectId,
        requested: args.path,
        fallbackName: `results-${timestampName()}.csv`,
      })
      const bytes = writeTextAtomically(target.absolutePath, generated.csv, target.relativePath)
      return {
        workspace: projectId,
        path: target.relativePath,
        case: selectedCase,
        bytes,
        exportedAt: new Date().toISOString(),
        overwritten: target.overwritten,
        note:
          `已导出结果到 ${target.relativePath}（${bytes} 字节，工况「${selectedCase}」）` +
          `${target.overwritten ? '，覆盖了同名文件' : ''}。`,
      }
    },
  })
}

function exportModelTool(deps: StructProjectToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.export_model',
    impact: 'irreversible',
    description:
      '把**当前模型**导出成 CSV（与「文件 → 导出模型表」同一份格式化：位置 / 构件 / 荷载三张表；' +
      '编号与结果表一一对应）。' +
      '不可撤销：会写盘并可能覆盖同名文件，需要用户确认。' +
      '参数 path 相对**当前项目目录**（例如 model.csv、exports/model.csv）：规则与 ' +
      'struct.export_results 相同（不允许绝对路径 / `..` / 隐藏目录，父目录必须已存在，' +
      '不能覆盖 project.json）；省略时写到项目根目录的 model-<时间戳>.csv。' +
      '前置：已打开磁盘项目与项目文档；没有文档会返回可操作错误。',
    parameters: {
      path: {
        type: 'string',
        description:
          '相对当前项目目录的 POSIX 路径（如 model.csv、exports/model.csv）；' +
          '省略时用 model-<时间戳>.csv。不能是绝对路径 / 含 .. / 隐藏目录 / project.json。',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', required: true, description: '项目工作区 id' },
          path: {
            type: 'string',
            required: true,
            description: '相对当前项目目录的 CSV 路径',
          },
          members: { type: 'number', required: true, description: '导出的构件总数' },
          bytes: { type: 'number', required: true, description: '写入文件的字节数（UTF-8）' },
          exportedAt: { type: 'string', required: true, description: '导出时间（ISO 8601，UTC）' },
          overwritten: {
            type: 'boolean',
            required: true,
            description: '是否覆盖了已存在的同名文件',
          },
          note: { type: 'string', required: true, description: '一句话结论' },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已导出模型到 ${value.path}（${value.members} 个构件，${value.bytes} 字节` +
            `${value.overwritten ? '；覆盖了同名文件' : ''}）`,
        },
      ],
    },
    execute(args) {
      const analysis = requireAnalysis(deps)
      const { access, projectId } = requireDiskProject(deps)
      const document = readWorkbenchDocument({ structAnalysis: analysis })
      if (document === undefined) {
        throw new ToolDomainError(
          '还没有打开文档，无法导出模型表：请先打开一个磁盘工作区项目（struct.open），再导出。',
        )
      }
      let csv: string
      try {
        csv = modelCsv(document)
      } catch (error) {
        throw new ToolDomainError(
          `导出模型表失败：${messageOf(error)}；请先按文档问题清单修正模型再导出。`,
        )
      }

      const target = resolveExportTarget({
        access,
        projectId,
        requested: args.path,
        fallbackName: `model-${timestampName()}.csv`,
      })
      const bytes = writeTextAtomically(target.absolutePath, csv, target.relativePath)
      const members = Array.isArray(document.members) ? document.members.length : 0
      return {
        workspace: projectId,
        path: target.relativePath,
        members,
        bytes,
        exportedAt: new Date().toISOString(),
        overwritten: target.overwritten,
        note:
          `已导出模型到 ${target.relativePath}（${members} 个构件，${bytes} 字节）` +
          `${target.overwritten ? '，覆盖了同名文件' : ''}。`,
      }
    },
  })
}

/* ────────────────────────────── struct.create_workspace ────────────────────────────── */

/**
 * 新建磁盘项目（工作区）：**与界面「文件 → 新建项目」同一条实现**。
 *
 * ## 为什么是 `irreversible` 且不自动应用
 *
 * 它会在磁盘上创建目录与 `project.json`——没有 `struct.undo` 能撤销文件系统写入，
 * 删除也要用户自己确认（AI 工具面刻意没有"删除项目"）。因此与 `struct.save` /
 * `struct.open` 同一语义：`impact: 'irreversible'`，网关要求 `confirmed:true`；
 * P273 的 AI 客户端策略层会拒绝这类调用（"模型只能改可 undo 的文档层"），
 * 不会替用户在磁盘上建目录——由人通过界面/脚本显式执行。
 *
 * ## 为什么只建、不自动打开
 *
 * 创建与打开是两件事：打开会替换当前文档、清空历史与结果（`struct.open` 的
 * 副作用与确认语义），把两者塞进一个工具会让"创建成功、打开失败"留下一个
 * 语义不完整的工具（项目已落盘但当前文档没换）。工具只做一件事并返回
 * `workspace` id；下一步由调用方显式 `struct.open`。
 *
 * ## 失败零副作用
 *
 * 校验（项目名 / 父目录 / 越界 / 同名）全部发生在 `mkdir` 之前；文件写入失败时
 * {@link createProjectWorkspace} 会删除自己刚建的目录与半份 `project.json`
 * （只删这一层，不递归），并在清理失败时明确报告"目录可能残留"。
 */
function createWorkspaceTool(deps: StructProjectToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.create_workspace',
    impact: 'irreversible',
    description:
      '在**工作区根目录**下新建一个磁盘项目：创建一个子目录并写入空白 project.json' +
      '（与界面「文件 → 新建项目」同一实现）。不可撤销：会创建磁盘目录，需要用户确认；' +
      'AI 面板不会自动应用不可恢复操作。创建后**不会自动打开**——用返回的 workspace id 调 ' +
      'struct.open 再开始建模。' +
      '参数：name 项目目录名（不超过 80 个字符，不许 / \\ : * ? " < > | 与控制字符）；' +
      'parent 相对根目录的父路径（缺省 = 根目录本身，父目录必须已存在，不会递归创建）；' +
      'root 工作区根 id（缺省 = default 根）。同名目录、隐藏目录或父目录越界都会被拒绝，' +
      '失败不留下半成品目录。',
    parameters: {
      name: {
        type: 'string',
        required: true,
        description:
          '项目目录名（也是工作区显示名）：≤80 个字符；不能含 / \\ : * ? " < > |、' +
          '控制字符或空字节；不能是 . / .. 或隐藏名。',
      },
      parent: {
        type: 'string',
        description:
          '相对工作区根目录的父路径（POSIX，如 设计/2026）；缺省 / 空字符串 = 根目录。' +
          '父目录必须已经存在（本工具只创建一层），不允许绝对路径、`..`、反斜杠或隐藏目录。',
      },
      root: {
        type: 'string',
        description:
          '工作区根 id（见 /api/workspace/roots 或设置页）；缺省 = default 根。' +
          '根不存在会报可操作错误并列出可用根。',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          workspace: {
            type: 'string',
            required: true,
            description: '新项目的完整工作区 id（形如 default:项目名），可直接交给 struct.open',
          },
          name: { type: 'string', required: true, description: '项目目录名（工作区显示名）' },
          path: {
            type: 'string',
            required: true,
            description: '相对工作区根目录的 POSIX 路径（形如 父目录/项目名）',
          },
          rootId: { type: 'string', required: true, description: '所在工作区根的 id' },
          projectFile: {
            type: 'string',
            required: true,
            description: '相对工作区根目录的项目文件路径（path/project.json）',
          },
          members: {
            type: 'number',
            required: true,
            description: '新空白文档的构件数（恒为 0；用于确认写的是空项目而不是模板）',
          },
          note: { type: 'string', required: true, description: '一句话结论与下一步' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已创建空项目「${value.name}」：${value.projectFile}（工作区 ${value.workspace}）；` +
            '尚未打开，用 struct.open 打开后再建模',
        },
      ],
    },
    execute(args) {
      const roots = deps.roots()
      if (roots === undefined) {
        throw new ToolDomainError(
          '服务端没有配置工作区根目录（BIO_WORKSPACE_DIR / /api/workspace/roots），' +
            '无法新建项目；请先在「设置 → 工作区根目录」里添加一个根。',
        )
      }
      let root
      try {
        root = resolveRequestedRoot(roots, args.root)
      } catch (error) {
        throw new ToolDomainError(workspaceErrorText(error))
      }

      let created
      try {
        created = createProjectWorkspace(root.path, { parent: args.parent, name: args.name })
      } catch (error) {
        if (error instanceof WorkspaceProjectError) {
          throw new ToolDomainError(
            `${error.code}：${error.message}` +
              '（本次没有留下部分项目：创建前的校验失败不写盘；写文件失败会清理刚建的目录）',
          )
        }
        throw new ToolDomainError(workspaceErrorText(error))
      }

      const workspace = workspaceProjectIdOf(root.id, created.path)
      return {
        workspace,
        name: created.name,
        path: created.path,
        rootId: root.id,
        projectFile: `${created.path}/${PROJECT_FILE_NAME}`,
        members: 0,
        note:
          `已在根「${root.id}」下创建空项目 ${created.path}（工作区 ${workspace}）；` +
          '还没有打开它。下一步：struct.open({ workspace })；' +
          '保存用 struct.save（当前文档属于磁盘项目后可用）。',
      }
    },
  })
}

/* ────────────────────────────── 组装 ────────────────────────────── */

/**
 * 组装项目级工具表。
 *
 * 顺序固定（工具定义变动会让模型侧 KV 缓存从第一个变化的 schema token 起失效）：
 * 先"保存 / 打开 / 新建"（项目生命周期），再"导出结果 / 导出模型"（结果与模型）。
 */
export function structProjectTools(deps: StructProjectToolDeps): readonly ToolDescriptor[] {
  return [
    saveProjectTool(deps),
    openProjectTool(deps),
    createWorkspaceTool(deps),
    exportResultsTool(deps),
    exportModelTool(deps),
  ]
}

/** 工具名清单（宿主登记与验收脚本对账用；顺序与 {@link structProjectTools} 相同）。 */
export const STRUCT_PROJECT_TOOL_NAMES = [
  'struct.save',
  'struct.open',
  'struct.create_workspace',
  'struct.export_results',
  'struct.export_model',
] as const
