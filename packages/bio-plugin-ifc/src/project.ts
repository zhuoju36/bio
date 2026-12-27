/**
 * `bim-project` 项目文档的保存 / 打开 / 探测（M1 宿主侧）。
 *
 * ## 为什么放在 `bio-plugin-ifc` 而不是 `bio-plugin-bim`
 *
 * `bio-plugin-bim` 的宿主入口刻意是**零依赖空组件**（真正的界面在
 * `client/*.js`，由浏览器加载），它没有服务、也不该为了写一个 JSON 去碰
 * `node:fs`。项目文档的内容是 IFC 链接清单，天然属于 IFC 宿主插件的职责，
 * 所以实现放在这里；`bio-plugin-bim` 只保留客户端与元数据。
 *
 * ## 文档形状（version 1）
 *
 * ```json
 * {
 *   "kind": "bim-project",
 *   "version": 1,
 *   "name": "示例项目",
 *   "links": [
 *     { "id": "lnk-1", "path": "/abs/建筑.ifc", "displayName": "建筑",
 *       "discipline": "arch", "size": 123, "mtimeMs": 1700000000000,
 *       "sha256": "…64 hex…" }
 *   ]
 * }
 * ```
 *
 * 必填：`kind`、`version`、`links`，以及每条链接的 `id` / `path` /
 * `displayName` / `discipline`；`size` / `mtimeMs` / `sha256` 是**探测快照**，
 * 可选但给了就必须类型正确。未知字段忽略（v1 就是这些；加字段请升 version，
 * 不要让读端猜"多出来的字段要不要信"）。
 *
 * ## 路径安全
 *
 * 路由参数与链接路径都走 {@link resolveBimProjectPath}：
 *
 *  - 绝对路径原样接受（项目文档本来就可以指向任意磁盘位置）；
 *  - 相对路径按**工作区根**解析（server 传 `workspaceRoot`，缺省 `process.cwd()`），
 *    词法上拒绝 `..` 段，并再次确认解析结果不跳出根目录。
 *
 * 这里不做 realpath：目标文件可能还没创建（保存新文档），而 realpath 在
 * 不存在时没有可靠语义。绝对路径允许任意位置，说明 realpath 不是本接口的
 * 安全边界（真正防的是"相对路径把写入引到工作区外"）。
 *
 * ## 探测不打开 IFC 会话
 *
 * 打开项目只返回 doc + 每条链接的 stat 结果（存在 / 缺失 / size、mtime 是否
 * 与记录一致）；打开 IFC 解析器由客户端在用户确认后按需发起。sha256 不在
 * 这里重算：探测的语义是"文件还是不是同一个"，size+mtime 足够，重算 148 MiB
 * 的哈希会让"打开项目"多等几百毫秒。
 */

import { lstat, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import type { IfcApiRequest, IfcJsonResponse } from './http.ts'
import { isIfcLinkDiscipline } from './links.ts'
import type { IfcLinkDiscipline } from './links.ts'

/** 项目文档的 kind 标识，写死在文件里作为"这是 bim-project 而不是普通 JSON"的凭证。 */
export const BIM_PROJECT_KIND = 'bim-project'

/** 当前文档版本；结构变化时递增。 */
export const BIM_PROJECT_VERSION = 1

/** 项目文档路由前缀（server 需要把该前缀分派给 `handleBimProjectApi`）。 */
export const BIM_PROJECT_ROUTE_PREFIX = '/api/bim/project'

/** 一条项目链接。字段与 {@link import('./links.ts').IfcLinkRecord} 对齐，去掉 summary。 */
export interface BimProjectLink {
  readonly id: string
  readonly path: string
  readonly displayName: string
  readonly discipline: IfcLinkDiscipline
  readonly size?: number
  readonly mtimeMs?: number
  readonly sha256?: string
}

/** `bim-project` 文档（校验通过后的稳定形状）。 */
export interface BimProjectDoc {
  readonly kind: typeof BIM_PROJECT_KIND
  readonly version: typeof BIM_PROJECT_VERSION
  /** 项目显示名；可选，空串不落盘。 */
  readonly name?: string
  /**
   * 视图状态（隐藏构件、隔离、楼层过滤、相机等）：**不透明 JSON**。
   *
   * 为什么宿主不校验内部字段：视图状态是客户端（bio-plugin-bim）的显示偏好，
   * 宿主只负责原样保存/读回；宿主若按自己的 schema 裁剪，客户端的可见性恢复
   * 就会丢失（M1 真机验收发现的契约偏差）。
   */
  readonly view?: unknown
  readonly links: readonly BimProjectLink[]
}

/** 一条校验问题。`path` 是字段路径（如 `links[0].path`），便于客户端定位。 */
export interface BimProjectProblem {
  readonly path: string
  readonly message: string
}

/** 校验结果：失败时只给问题清单，不抛异常（AGENTS：检查类函数对畸形输入不崩）。 */
export type BimProjectValidation =
  | { readonly ok: true; readonly doc: BimProjectDoc }
  | { readonly ok: false; readonly problems: readonly BimProjectProblem[] }

/** 保存 / 打开 / 探测的路径解析选项。 */
export interface BimProjectPathOptions {
  /** 工作区根（绝对路径）；相对路径按它解析。缺省 `process.cwd()`。 */
  readonly workspaceRoot?: string
  /** 允许 `probeLinks` 只读探测的根目录白名单；未提供时不限制（仅单测/兼容旧调用）。 */
  readonly allowedReadRoots?: readonly string[]
}

/** 链接探测状态：文件在且记录一致 / 不存在 / 存在但记录对不上。 */
export type BimProjectLinkStatus = 'ok' | 'missing' | 'changed'

/** 单条链接的探测结果（`POST /api/bim/project/open|probe` 的 links[]）。 */
export interface BimProjectLinkProbe {
  readonly id: string
  /** 文档里记录的路径（原样返回，便于客户端对回 doc）。 */
  readonly path: string
  /** 按工作区根解析后的绝对路径。 */
  readonly resolvedPath: string
  readonly exists: boolean
  /** 磁盘当前大小（存在时才给）。 */
  readonly size?: number
  /** 磁盘当前 mtime（存在时才给）。 */
  readonly mtimeMs?: number
  /** doc 记录过 size 时给出是否一致；没记录就是 `'unknown'`。 */
  readonly sizeMatches: boolean | 'unknown'
  /** doc 记录过 mtimeMs 时给出是否一致；没记录就是 `'unknown'`。 */
  readonly mtimeMatches: boolean | 'unknown'
  readonly status: BimProjectLinkStatus
  /** 不可读 / 不存在时的可读原因。 */
  readonly error?: string
}

/** `POST /api/bim/project/save` 的结果。 */
export interface BimProjectSaveResult {
  /** 实际写入的绝对路径。 */
  readonly path: string
  /** 落盘的规范化文档（读回来应当逐字段一致）。 */
  readonly doc: BimProjectDoc
}

/** `POST /api/bim/project/open` 的结果。 */
export interface BimProjectOpenResult extends BimProjectSaveResult {
  /** 每条链接的磁盘探测结果（不打开 IFC 会话）。 */
  readonly links: readonly BimProjectLinkProbe[]
}

/** 从上传文本打开项目文档的结果（没有磁盘路径）。 */
export interface BimProjectTextOpenResult {
  /** 校验后的项目文档。 */
  readonly doc: BimProjectDoc
  /** 每条链接的磁盘探测结果（不打开 IFC 会话）。 */
  readonly links: readonly BimProjectLinkProbe[]
}

/** 项目文档路由的业务错误：`code` 稳定，`status` 是 HTTP 建议状态码。 */
export class BimProjectError extends Error {
  readonly code: string
  readonly status: number

  constructor(message: string, code: string, status: number) {
    super(message)
    this.name = 'BimProjectError'
    this.code = code
    this.status = status
  }
}

// ── 校验 ────────────────────────────────────────────────────────────

/**
 * 校验一份 `bim-project` 文档。
 *
 * 不抛异常：任何畸形输入（null、数组、NaN、未知枚举、坏 sha256、路径穿越）
 * 都变成问题清单里的一条，调用方可以一次把"哪里坏了"展示给用户。
 */
export function validateBimProjectDoc(
  value: unknown,
  options: BimProjectPathOptions = {},
): BimProjectValidation {
  const problems: BimProjectProblem[] = []
  if (!isPlainObject(value)) {
    return {
      ok: false,
      problems: [{ path: '', message: '项目文档必须是 JSON 对象。' }],
    }
  }

  const kind = value['kind']
  if (kind !== BIM_PROJECT_KIND) {
    problems.push({
      path: 'kind',
      message: `kind 必须是 "${BIM_PROJECT_KIND}"（实际 ${describeValue(kind)}）。`,
    })
  }
  const version = value['version']
  if (version !== BIM_PROJECT_VERSION) {
    problems.push({
      path: 'version',
      message: `version 必须是 ${BIM_PROJECT_VERSION}（实际 ${describeValue(version)}）。`,
    })
  }

  let name: string | undefined
  const rawName = value['name']
  if (rawName !== undefined) {
    if (typeof rawName !== 'string') {
      problems.push({ path: 'name', message: 'name 必须是字符串。' })
    } else if (rawName.trim() !== '') {
      name = rawName.trim()
    }
  }

  let view: unknown
  const rawView = value['view']
  if (rawView !== undefined) {
    if (!isPlainObject(rawView)) {
      problems.push({ path: 'view', message: 'view 必须是 JSON 对象。' })
    } else {
      view = rawView
    }
  }
  const links = readLinks(value['links'], options.workspaceRoot, problems)
  if (problems.length > 0) return { ok: false, problems }

  return {
    ok: true,
    doc: {
      kind: BIM_PROJECT_KIND,
      version: BIM_PROJECT_VERSION,
      ...(name === undefined ? {} : { name }),
      ...(view === undefined ? {} : { view }),
      links,
    },
  }
}

/** 读 links 数组；逐条收集问题，能构造出的合法链接照常返回。 */
function readLinks(
  raw: unknown,
  workspaceRoot: string | undefined,
  problems: BimProjectProblem[],
): BimProjectLink[] {
  if (!Array.isArray(raw)) {
    problems.push({ path: 'links', message: 'links 必须是数组。' })
    return []
  }
  const links: BimProjectLink[] = []
  const seenIds = new Map<string, number>()
  const seenPaths = new Map<string, number>()
  raw.forEach((item, index) => {
    const at = `links[${index}]`
    if (!isPlainObject(item)) {
      problems.push({ path: at, message: '链接必须是 JSON 对象。' })
      return
    }
    let valid = true

    const id = readRequiredString(item['id'], `${at}.id`, 'id', problems)
    if (id !== undefined) {
      const previous = seenIds.get(id)
      if (previous !== undefined) {
        problems.push({
          path: `${at}.id`,
          message: `id「${id}」与 links[${previous}] 重复；链接 id 必须唯一。`,
        })
        valid = false
      } else {
        seenIds.set(id, index)
      }
    } else {
      valid = false
    }

    const pathText = readRequiredString(item['path'], `${at}.path`, 'path', problems)
    let canonicalPath: string | undefined
    if (pathText !== undefined) {
      try {
        canonicalPath = resolveBimProjectPath(pathText, workspaceRoot)
      } catch (error) {
        problems.push({
          path: `${at}.path`,
          message: error instanceof Error ? error.message : String(error),
        })
        valid = false
      }
      if (canonicalPath !== undefined) {
        const previous = seenPaths.get(canonicalPath)
        if (previous !== undefined) {
          problems.push({
            path: `${at}.path`,
            message:
              `路径「${pathText}」与 links[${previous}] 指向同一个文件；` +
              '同一文件只能作为一条链接出现（换路径请先确认不是同一份文件）。',
          })
          valid = false
        } else {
          seenPaths.set(canonicalPath, index)
        }
      }
    } else {
      valid = false
    }

    const displayName = readRequiredString(
      item['displayName'],
      `${at}.displayName`,
      'displayName',
      problems,
    )
    if (displayName === undefined) valid = false

    const disciplineRaw = item['discipline']
    let discipline: IfcLinkDiscipline | undefined
    if (!isIfcLinkDiscipline(disciplineRaw)) {
      problems.push({
        path: `${at}.discipline`,
        message:
          `discipline 必须是 arch / struct / mep / site / other（实际 ${describeValue(disciplineRaw)}）。`,
      })
      valid = false
    } else {
      discipline = disciplineRaw
    }

    const size = readOptionalSize(item['size'], `${at}.size`, problems)
    const mtimeMs = readOptionalMtime(item['mtimeMs'], `${at}.mtimeMs`, problems)
    const sha256 = readOptionalSha256(item['sha256'], `${at}.sha256`, problems)

    if (valid && id !== undefined && pathText !== undefined && displayName !== undefined && discipline !== undefined) {
      links.push({
        id,
        path: pathText,
        displayName,
        discipline,
        ...(size === undefined ? {} : { size }),
        ...(mtimeMs === undefined ? {} : { mtimeMs }),
        ...(sha256 === undefined ? {} : { sha256 }),
      })
    }
  })
  return links
}

function readRequiredString(
  raw: unknown,
  at: string,
  field: string,
  problems: BimProjectProblem[],
): string | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') {
    problems.push({ path: at, message: `${field} 必须是非空字符串（实际 ${describeValue(raw)}）。` })
    return undefined
  }
  return raw.trim()
}

function readOptionalSize(
  raw: unknown,
  at: string,
  problems: BimProjectProblem[],
): number | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
    problems.push({ path: at, message: `size 必须是 ≥0 的整数（实际 ${describeValue(raw)}）。` })
    return undefined
  }
  return raw
}

function readOptionalMtime(
  raw: unknown,
  at: string,
  problems: BimProjectProblem[],
): number | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    problems.push({ path: at, message: `mtimeMs 必须是 ≥0 的有限数（实际 ${describeValue(raw)}）。` })
    return undefined
  }
  return raw
}

function readOptionalSha256(
  raw: unknown,
  at: string,
  problems: BimProjectProblem[],
): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string' || !/^[0-9a-f]{64}$/iu.test(raw.trim())) {
    problems.push({
      path: at,
      message: `sha256 必须是 64 位十六进制字符串（实际 ${describeValue(raw)}）。`,
    })
    return undefined
  }
  return raw.trim().toLowerCase()
}

// ── 路径 ────────────────────────────────────────────────────────────

/**
 * 解析路由参数 / 链接路径：绝对路径原样接受；相对路径按工作区根解析并拒绝
 * `..` 穿越。非法路径抛 {@link BimProjectError}（`bim-project-invalid`, 400）。
 */
export function resolveBimProjectPath(
  raw: unknown,
  workspaceRoot: string | undefined,
): string {
  if (typeof raw !== 'string') {
    throw new BimProjectError(
      `路径必须是字符串（实际 ${describeValue(raw)}）。`,
      'bim-project-invalid',
      400,
    )
  }
  const text = raw.trim()
  if (text === '') {
    throw new BimProjectError('路径不能为空。', 'bim-project-invalid', 400)
  }
  if (text.includes('\u0000')) {
    throw new BimProjectError('路径不能包含空字节。', 'bim-project-invalid', 400)
  }
  if (isAbsolute(text)) return resolve(text)

  const root = resolve(workspaceRoot ?? process.cwd())
  // 词法拒绝 `..`：即使最终解析结果仍在根内（如 `a/../b`）也不接受——项目文档
  // 里的相对路径是给人读的，出现 `..` 基本意味着调用方在尝试越界或写错了。
  const segments = text.split(/[\\/]+/u)
  if (segments.includes('..')) {
    throw new BimProjectError(
      `相对路径不允许包含 ".."（收到 ${JSON.stringify(raw)}）；` +
        `请写工作区内的相对路径，或用绝对路径。`,
      'bim-project-invalid',
      400,
    )
  }
  const absolute = resolve(root, text)
  const rest = relative(root, absolute)
  if (rest === '..' || rest.startsWith(`..${sep}`) || isAbsolute(rest)) {
    throw new BimProjectError(
      `路径「${raw}」跳出了工作区根「${root}」；相对路径只能指向工作区内。`,
      'bim-project-invalid',
      400,
    )
  }
  return absolute
}

// ── 保存 / 打开 / 探测 ──────────────────────────────────────────────

/**
 * 保存项目文档：校验 → 同目录临时文件 → rename 覆盖。
 *
 * 原子性说明：rename 在同一分区上是原子的，进程被杀不会留下半份 JSON；
 * 失败时清理临时文件，但**不删**目标路径上已有的旧文档（写坏了旧文件比
 * 保存失败更糟）。
 *
 * @throws {BimProjectError} `bim-project-invalid`（400/422）或
 *         `bim-project-write-failed`（422）
 */
export async function saveBimProjectDocument(
  path: unknown,
  doc: unknown,
  options: BimProjectPathOptions = {},
): Promise<BimProjectSaveResult> {
  const target = resolveBimProjectPath(path, options.workspaceRoot)
  const validation = validateBimProjectDoc(doc, options)
  if (!validation.ok) {
    throw new BimProjectError(
      `项目文档不合法：${formatProblems(validation.problems)}`,
      'bim-project-invalid',
      422,
    )
  }
  // 拒绝覆盖符号链接目标，避免借符号链接写到工作区/允许根之外（ADR-0083 P0-4）。
  try {
    const existing = await lstat(target)
    if (existing.isSymbolicLink()) {
      throw new BimProjectError(
        `写入目标 ${target} 是符号链接，拒绝覆盖。`,
        'bim-project-invalid',
        403,
      )
    }
    if (!existing.isFile()) {
      throw new BimProjectError(
        `写入目标 ${target} 不是普通文件，拒绝覆盖。`,
        'bim-project-invalid',
        400,
      )
    }
  } catch (error) {
    if (error instanceof BimProjectError) throw error
    if (!isNotFoundError(error)) {
      throw new BimProjectError(
        `无法检查目标路径状态：${target}；${messageOf(error)}。`,
        'bim-project-write-failed',
        422,
      )
    }
  }
  const text = `${JSON.stringify(validation.doc, null, 2)}\n`
  const tmp = join(
    dirname(target),
    `.${basename(target)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  try {
    await writeFile(tmp, text, { encoding: 'utf8', flag: 'wx' })
    await rename(tmp, target)
  } catch (error) {
    try {
      await unlink(tmp)
    } catch {
      // 临时文件可能根本没创建；清理失败不能盖住"为什么没保存成功"。
    }
    throw new BimProjectError(
      `写入项目文档失败：${target}；${messageOf(error)}。` +
        '请确认目标目录存在、且当前用户对它有写权限。',
      'bim-project-write-failed',
      422,
    )
  }
  return { path: target, doc: validation.doc }
}

/**
 * 打开项目文档：读 JSON → 校验 → 逐链接 stat 探测。
 *
 * **不**自动打开任何 IFC 会话：解析 148 MiB 模型要几秒 + 2.4 GB 内存，必须
 * 由用户在确认重链之后再按需触发。
 *
 * @throws {BimProjectError} `bim-project-not-found`（404）/
 *         `bim-project-invalid`（422）
 */
export async function openBimProjectDocument(
  path: unknown,
  options: BimProjectPathOptions = {},
): Promise<BimProjectOpenResult> {
  const target = resolveBimProjectPath(path, options.workspaceRoot)
  let text: string
  try {
    text = await readFile(target, 'utf8')
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new BimProjectError(
        `项目文档不存在：${target}；请检查路径，或先用 /api/bim/project/save 保存一份。`,
        'bim-project-not-found',
        404,
      )
    }
    throw new BimProjectError(
      `读不到项目文档：${target}；${messageOf(error)}。请检查读取权限。`,
      'bim-project-invalid',
      422,
    )
  }
  return { path: target, ...(await openBimProjectText(text, options, target)) }
}

/**
 * 从项目文档文本打开（Web 上传来源：客户端把文件字节交给宿主，不落临时文件）。
 *
 * 与 `openBimProjectDocument` 读盘之后走**完全相同**的 JSON 解析 / 校验 /
 * 链接探测；区别只在没有磁盘路径，错误文案里的位置用 `label`（上传文件名）。
 */
export async function openBimProjectText(
  text: unknown,
  options: BimProjectPathOptions = {},
  label = '项目文档',
): Promise<BimProjectTextOpenResult> {
  if (typeof text !== 'string') {
    throw new BimProjectError(
      `项目文档不是文本（${label}）。`,
      'bim-project-invalid',
      422,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new BimProjectError(
      `项目文档不是合法 JSON：${label}；${messageOf(error)}。`,
      'bim-project-invalid',
      422,
    )
  }

  const validation = validateBimProjectDoc(parsed, options)
  if (!validation.ok) {
    throw new BimProjectError(
      `项目文档不合法（${label}）：${formatProblems(validation.problems)}`,
      'bim-project-invalid',
      422,
    )
  }

  return {
    doc: validation.doc,
    links: await probeLinks(validation.doc.links, options),
  }
}

/**
 * 批量探测链接（给"打开项目后的重链提示"用）。
 *
 * 输入形状与文档 links 一致；形状不合法回 `bim-project-invalid`，文件缺失
 * 不是错误（它是探测结果）。不重算 sha256（见文件头）。
 */
export async function probeBimProjectLinks(
  links: unknown,
  options: BimProjectPathOptions = {},
): Promise<readonly BimProjectLinkProbe[]> {
  const validation = validateBimProjectDoc(
    { kind: BIM_PROJECT_KIND, version: BIM_PROJECT_VERSION, links },
    options,
  )
  if (!validation.ok) {
    throw new BimProjectError(
      `links 不合法：${formatProblems(validation.problems)}`,
      'bim-project-invalid',
      422,
    )
  }
  return probeLinks(validation.doc.links, options)
}

function isInsideAllowedRoot(candidate: string, root: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

async function normalizeAllowedRoots(roots: readonly string[]): Promise<readonly string[]> {
  const resolved: string[] = []
  for (const root of roots) {
    const abs = resolve(root)
    try {
      resolved.push(await realpath(abs))
    } catch {
      resolved.push(abs)
    }
  }
  return resolved
}

async function probeLinks(
  links: readonly BimProjectLink[],
  options: BimProjectPathOptions,
): Promise<readonly BimProjectLinkProbe[]> {
  const allowedRoots =
    options.allowedReadRoots !== undefined
      ? await normalizeAllowedRoots(options.allowedReadRoots)
      : undefined
  const probes: BimProjectLinkProbe[] = []
  for (const link of links) {
    // doc 已经校验过；这里还按工作区根再解析一次，保证 probe 的 resolvedPath
    // 与 save/open 用的是同一套规则。
    const resolvedPath = resolveBimProjectPath(link.path, options.workspaceRoot)
    if (allowedRoots !== undefined) {
      // 先词法再 realpath 双重校验：在允许根外时直接拒绝，绝不向调用方泄漏任意服务器文件的 stat 信息（ADR-0083 P0-4）。
      let realCandidate: string
      try {
        realCandidate = await realpath(resolvedPath)
      } catch {
        realCandidate = resolvedPath
      }
      if (!allowedRoots.some((root) => isInsideAllowedRoot(realCandidate, root))) {
        probes.push({
          id: link.id,
          path: link.path,
          resolvedPath,
          exists: false,
          sizeMatches: 'unknown',
          mtimeMatches: 'unknown',
          status: 'missing',
          error: '路径不在允许访问的目录范围内。',
        })
        continue
      }
    }
    let info
    try {
      info = await stat(resolvedPath)
    } catch (error) {
      const missing = isNotFoundError(error)
      probes.push({
        id: link.id,
        path: link.path,
        resolvedPath,
        exists: false,
        sizeMatches: 'unknown',
        mtimeMatches: 'unknown',
        status: 'missing',
        error: missing ? '文件不存在。' : `读不到文件：${messageOf(error)}`,
      })
      continue
    }
    if (!info.isFile()) {
      probes.push({
        id: link.id,
        path: link.path,
        resolvedPath,
        exists: false,
        sizeMatches: 'unknown',
        mtimeMatches: 'unknown',
        status: 'missing',
        error: '路径不是文件。',
      })
      continue
    }
    const sizeMatches = link.size === undefined ? 'unknown' : info.size === link.size
    const mtimeMatches = link.mtimeMs === undefined ? 'unknown' : info.mtimeMs === link.mtimeMs
    const status: BimProjectLinkStatus =
      sizeMatches === false || mtimeMatches === false ? 'changed' : 'ok'
    probes.push({
      id: link.id,
      path: link.path,
      resolvedPath,
      exists: true,
      size: info.size,
      mtimeMs: info.mtimeMs,
      sizeMatches,
      mtimeMatches,
      status,
    })
  }
  return probes
}

// ── HTTP 路由 ───────────────────────────────────────────────────────

/** 项目文档路由的宿主选项。 */
export interface BimProjectApiOptions {
  /** 工作区根：相对路径的解析基准。server 应传当前 default 根。 */
  readonly workspaceRoot?: string
  /** 允许探测的根目录白名单（ADR-0083 P0-4）。 */
  readonly allowedReadRoots?: readonly string[]
}

/**
 * 处理一个 `/api/bim/project/*` 请求（纯函数，与 HTTP 框架解耦）。
 *
 * 不抛异常：`BimProjectError` 映射成约定状态码，未知异常 500。
 *
 * `/open` 接受两种打开来源：
 *  - `{ path }`：宿主本机 / 工作区内的项目文档路径（原行为）；
 *  - `{ text, name? }`：统一文件 IO 的上传来源——宿主在 IO 边界把 `{source}`
 *    解析成文本后传入，避免为打开一份 JSON 落临时文件。`name` 只用于错误文案
 *    与响应里的显示名，没有磁盘身份（客户端保存时走另存为）。
 */
export async function handleBimProjectApi(
  options: BimProjectApiOptions,
  request: IfcApiRequest,
): Promise<IfcJsonResponse> {
  try {
    const savePath = `${BIM_PROJECT_ROUTE_PREFIX}/save`
    const openPath = `${BIM_PROJECT_ROUTE_PREFIX}/open`
    const probePath = `${BIM_PROJECT_ROUTE_PREFIX}/probe`
    if (
      request.pathname !== savePath &&
      request.pathname !== openPath &&
      request.pathname !== probePath
    ) {
      return failure(
        404,
        'bim-project-route-not-found',
        `没有这个项目文档路由：${request.pathname}（只有 save / open / probe）。`,
      )
    }
    if (request.method !== 'POST') {
      return failure(405, 'method-not-allowed', `${request.pathname} 只接受 POST。`)
    }
    if (request.pathname === savePath) {
      const body = readBody(request.body)
      const result = await saveBimProjectDocument(body['path'], body['doc'], options)
      return ok({ path: result.path, doc: result.doc })
    }
    if (request.pathname === openPath) {
      const body = readBody(request.body)
      const text = body['text']
      if (text !== undefined) {
        const rawName = body['name']
        const name =
          typeof rawName === 'string' && rawName.trim() !== '' ? rawName.trim() : undefined
        const result = await openBimProjectText(
          text,
          options,
          name === undefined ? '上传的项目文档' : name,
        )
        return ok({
          doc: result.doc,
          links: result.links,
          ...(name === undefined ? {} : { name }),
        })
      }
      const result = await openBimProjectDocument(body['path'], options)
      return ok({ path: result.path, doc: result.doc, links: result.links })
    }
    if (request.pathname === probePath) {
      const body = readBody(request.body)
      if (!Array.isArray(body['links'])) {
        throw new BimProjectError(
          'probe 需要 body.links（链接数组）；形状与项目文档的 links 一致。',
          'bim-project-invalid',
          400,
        )
      }
      const links = await probeBimProjectLinks(body['links'], options)
      return ok({ links })
    }
    // 上面已排除未知路由，这里的 return 只为类型完整性保留。
    return failure(404, 'bim-project-route-not-found', `没有这个项目文档路由：${request.pathname}。`)
  } catch (error) {
    return failureFor(error)
  }
}

function readBody(body: unknown): Record<string, unknown> {
  if (body === undefined || body === null) {
    throw new BimProjectError(
      '请求需要 JSON body；save 要 {path, doc}，open 要 {path}，probe 要 {links}。',
      'bim-project-invalid',
      400,
    )
  }
  if (!isPlainObject(body)) {
    throw new BimProjectError('请求体必须是 JSON 对象。', 'bim-project-invalid', 400)
  }
  return body
}

function ok(value: Record<string, unknown>): IfcJsonResponse {
  return { status: 200, json: { ok: true, ...value } }
}

function failure(status: number, code: string, message: string): IfcJsonResponse {
  return { status, json: { ok: false, error: { code, message } } }
}

/** 已知错误 → 状态码；未知错误不能伪装成 4xx（那是服务端 bug）。 */
function failureFor(error: unknown): IfcJsonResponse {
  if (error instanceof BimProjectError) {
    return failure(error.status, error.code, error.message)
  }
  return failure(
    500,
    'bim-project-internal',
    `项目文档服务内部错误：${error instanceof Error ? error.message : String(error)}`,
  )
}

// ── 小工具 ──────────────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 字段值的安全展示：NaN / 对象 / 函数都要能显示，且不能抛。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/** 问题清单 → 一行可读文本（最多 5 条，避免把整个文档塞进错误消息）。 */
function formatProblems(problems: readonly BimProjectProblem[]): string {
  const head = problems
    .slice(0, 5)
    .map((problem) => (problem.path === '' ? problem.message : `${problem.path}：${problem.message}`))
  const more = problems.length > head.length ? `（另有 ${problems.length - head.length} 条）` : ''
  return `${head.join('；')}${more}`
}
