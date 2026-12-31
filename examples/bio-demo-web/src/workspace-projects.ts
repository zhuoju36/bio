/**
 * **磁盘项目工作区**：把 `WORKSPACE_ROOT` 下的一个目录（含 `project.json`）
 * 当成可打开/可保存的工作区。
 *
 * ## 为什么需要一个新的工作区形态
 *
 * 之前 `/api/workspaces` 只返回演示夹具（portal-frame / plate …），文档只活
 * 在服务进程里。用户点「保存」只能得到浏览器下载的一份 JSON，下次还得从文件
 * 里选回来——项目没有"住在磁盘哪个目录"的概念。本模块把这件事补成最小闭环：
 *
 * ```
 * 目录 + project.json（当前 v10 文档）  ←→  工作区 id `fs:<相对路径>`
 * ```
 *
 * 工作区 id 用**相对 POSIX 路径**而不是绝对路径：id 会出现在 URL、左栏下拉
 * 与求解请求里，绝对路径既泄露机器目录结构，也让"同一份项目换机器打开"失效。
 * 绝对根目录由服务端在每次请求时给出。
 *
 * 磁盘 `project.json` **只写当前 v10**（材料/截面对象化、joints 一等实体）；
 * 打开时 v9 经 `normalizeOpenDocument` 唯一迁移为 v10，v8 及更早版本显式拒绝
 * （`format-version-unsupported`，ADR-0099）。首次把 v9 原文写成 v10 前保留
 * 只读备份 `project.v9.bak.json`。
 *
 * ## 安全边界（与 `workspace-files.ts` 同一口径，但这里是**写**）
 *
 *  - 词法层拒绝绝对路径、`..`、反斜杠、空字节；父路径按 POSIX 规范化；
 *  - 真实层用 `realpath` 比较目标与根：符号链接可以把 `root/link` 指向 root
 *    之外，字符串前缀判断挡不住；
 *  - 创建只允许在**已存在**的父目录下新建**一个**目录，不递归建父目录、
 *    不覆盖任何已存在条目；
 *  - 保存只写该项目的 `project.json`（临时文件 + rename），不碰其它文件。
 *
 * 隐藏目录与 `node_modules` 不参与发现，也不允许把项目建在里面：否则
 * "创建成功但列表里永远找不到"就是静默失败。`project.json` 里的内容不做业务
 * 校验——版本门与完整性校验仍由 `normalizeOpenDocument` / 工作台 `open` 负责，
 * 这里只回答"文件在不在、能不能读成 JSON"。
 */

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, isAbsolute, join, posix, relative, resolve } from 'node:path'

import type {
  CableSection,
  DocumentLoadCase,
  FrameSection,
  LoadPattern,
  SolidSection,
  StructMaterial,
  ProjectDocumentV8,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'
import { migrateDocumentToCurrent } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  cableSectionOf,
  iFrameSection,
  materialOf,
  rectFrameSection,
  solidSectionOf,
  surfaceSectionOf,
} from './struct-v8.ts'

/** 项目文件固定名（在目录里就是"这是一个工作区"的标记）。 */
export const PROJECT_FILE_NAME = 'project.json'

/**
 * 首次把 v9 项目升级写为 v10 前保留的只读备份（ADR-0099 D3）。
 *
 * 只在 `project.json` 仍是 v9 时生成一次；已存在则**不覆盖**，保留最早的
 * v9 原件。备份内容是从磁盘直接读到的原始字节，不是内存里的迁移结果。
 */
export const PROJECT_V9_BACKUP_NAME = 'project.v9.bak.json'

/** 磁盘工作区 id 前缀。 */
export const WORKSPACE_PROJECT_PREFIX = 'fs:'

/** 发现扫描的最大目录层级（根目录的子目录算第 1 层）。 */
export const PROJECT_SCAN_MAX_DEPTH = 3

/** 项目名最大长度（按 Unicode 码点，不是 UTF-16 码元）。 */
export const PROJECT_NAME_MAX_LENGTH = 80

/** Windows / POSIX 文件系统都不接受的名字字符（与服务端导出清洗同一张表）。 */
const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|]/u

/** 控制字符（含空字节）：即便文件系统允许，也不该出现在项目名里。 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u

/** 不参与发现、也不允许把项目建进去的目录名。 */
const SKIPPED_DIRECTORY_NAMES = new Set(['node_modules'])

/** 磁盘工作区的列表项（与 `model.ts` 的 `WorkspaceInfo` 结构一致）。 */
export interface ProjectWorkspaceInfo {
  /** `fs:<相对 POSIX 路径>`。 */
  readonly id: string
  /** 目录名（发现口径的显示名）。 */
  readonly name: string
  /** 相对路径（界面/提示里用来告诉用户项目在哪）。 */
  readonly description: string
}

/** 创建成功的结果。`path` 是相对根目录的 POSIX 路径。 */
export interface CreatedProjectWorkspace {
  readonly id: string
  readonly name: string
  readonly path: string
}

/** 读到的磁盘项目：原始 JSON（未过版本门）+ 列表信息。 */
export interface LoadedProjectWorkspace {
  readonly info: ProjectWorkspaceInfo
  readonly path: string
  readonly raw: unknown
}

/** 对外可读的错误码；HTTP 层按 `status` 映射状态码。 */
export type WorkspaceProjectErrorCode =
  | 'workspace-project-invalid'
  | 'workspace-project-exists'
  | 'workspace-project-parent-missing'
  | 'workspace-project-outside'
  | 'workspace-project-not-found'
  | 'workspace-project-unreadable'
  | 'workspace-project-save-failed'

/** 创建/读取/保存失败。`message` 是**可操作**的中文原因（界面原样显示）。 */
export class WorkspaceProjectError extends Error {
  readonly code: WorkspaceProjectErrorCode
  readonly status: number
  readonly field: string | undefined

  constructor(
    code: WorkspaceProjectErrorCode,
    message: string,
    status: number,
    field?: string,
  ) {
    super(message)
    this.name = 'WorkspaceProjectError'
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

/** `node` 的 errno → 可读原因；不是已知 errno 时保留原始 message。 */
function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function invalid(message: string, field = 'name'): WorkspaceProjectError {
  return new WorkspaceProjectError('workspace-project-invalid', message, 400, field)
}

function outside(message: string, field = 'parent'): WorkspaceProjectError {
  return new WorkspaceProjectError('workspace-project-outside', message, 400, field)
}

/** 根目录必须存在且可 realpath；不存在直接报可操作错误（不是空列表）。 */
function realRootOf(root: string): string {
  const absolute = resolve(root)
  try {
    return realpathSync(absolute)
  } catch (error) {
    throw new WorkspaceProjectError(
      'workspace-project-not-found',
      `工作区根目录不存在或无法访问：${absolute}（${messageOf(error)}）；` +
        '请用 BIO_WORKSPACE_DIR 指向一个已存在的目录。',
      500,
      'root',
    )
  }
}

/** 目标是否真的在（**已 realpath** 的）根目录之内（精确路径段判定，不误拒 `..foo`）。 */
function isInsideRoot(realRoot: string, realTarget: string): boolean {
  const rest = relative(realRoot, realTarget)
  return (
    rest === '' ||
    (rest !== '..' && !rest.startsWith('../') && !rest.startsWith('..\\') && !isAbsolute(rest))
  )
}

/**
 * 校验并规范化"相对根目录"的 POSIX 路径。
 *
 * 只做**词法**判定；真实位置由调用方再 `realpath` 一次。两层都要：词法层挡
 * "目标不存在但路径本身就越界"，realpath 层挡符号链接。
 */
export function normalizeProjectRelativePath(
  raw: unknown,
  options: { readonly label: string; readonly allowEmpty: boolean },
): string {
  if (typeof raw !== 'string') {
    throw outside(`${options.label}必须是字符串形式的相对 POSIX 路径。`)
  }
  if (raw.includes('\0')) throw outside(`${options.label}包含空字节，已拒绝。`)
  if (isAbsolute(raw)) throw outside(`${options.label}只接受相对路径，拒绝绝对路径：${raw}`)
  // 反斜杠在 POSIX 上只是普通字符，但它几乎总是 Windows 绝对路径/分隔符的
  // 残留；放行会造出 "a\b" 这种在另一个平台上被解释成子目录的名字。
  if (raw.includes('\\')) {
    throw outside(`${options.label}只接受 POSIX 路径（用 / 分隔），拒绝反斜杠：${raw}`)
  }
  const trimmed = raw.replace(/\/+$/u, '')
  if (trimmed === '') {
    if (options.allowEmpty) return ''
    throw outside(`${options.label}不能为空。`)
  }
  const normalized = posix.normalize(trimmed)
  if (normalized === '.' || normalized === '') {
    if (options.allowEmpty) return ''
    throw outside(`${options.label}不能是当前目录。`)
  }
  if (normalized === '..' || normalized.startsWith('../')) {
    throw outside(`${options.label}逃出工作区根目录：${raw}`)
  }
  if (isAbsolute(normalized)) {
    throw outside(`${options.label}只接受相对路径，拒绝绝对路径：${raw}`)
  }
  for (const segment of normalized.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment.startsWith('.')) {
      throw outside(`${options.label}不能进入隐藏目录（以 . 开头）：${segment}`)
    }
    if (SKIPPED_DIRECTORY_NAMES.has(segment)) {
      throw outside(`${options.label}不能进入系统目录：${segment}`)
    }
  }
  return normalized
}

/** `fs:` 前缀判定（语法层）。 */
export function isProjectWorkspaceId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(WORKSPACE_PROJECT_PREFIX)
}

/**
 * `fs:<相对路径>` → 规范化的相对路径。
 *
 * 不是 `fs:` 前缀返回 `undefined`（调用方据此走夹具路径）；前缀对但路径非法
 * **抛错**而不是返回 undefined——把拼错的项目 id 静默当成夹具，用户会打开一份
 * 完全无关的演示模型。
 */
export function projectRelativePathOf(id: unknown): string | undefined {
  if (!isProjectWorkspaceId(id)) return undefined
  const raw = (id as string).slice(WORKSPACE_PROJECT_PREFIX.length)
  if (raw === '') {
    throw invalid('磁盘工作区 id 缺少项目路径：fs: 后面必须跟相对目录。', 'workspace')
  }
  return normalizeProjectRelativePath(raw, {
    label: `工作区 id（${String(id)}）里的项目路径`,
    allowEmpty: false,
  })
}

/** 相对路径 → `fs:` 工作区 id。 */
export function projectWorkspaceId(relPath: string): string {
  return `${WORKSPACE_PROJECT_PREFIX}${relPath}`
}

/** 目录名 → 列表项。 */
function infoOf(relPath: string): ProjectWorkspaceInfo {
  return { id: projectWorkspaceId(relPath), name: basename(relPath), description: relPath }
}

/**
 * 扫描根目录下的项目（深度 ≤ {@link PROJECT_SCAN_MAX_DEPTH}）。
 *
 * 规则：
 *  - 目录里**有 `project.json`（普通文件）**即项目，不再向下递归；
 *  - 跳过隐藏目录、`node_modules` 与符号链接（不跟随，避免把 root 之外的目录
 *    列出来）；
 *  - 单个子目录读失败只跳过它，不让整个列表不可用（一个无权限目录不该让
 *    用户看不到其它项目）。
 *
 * 返回按相对路径排序，保证同一棵目录树的列表稳定（不依赖 readdir 顺序）。
 */
export function discoverProjectWorkspaces(root: string): readonly ProjectWorkspaceInfo[] {
  const realRoot = realRootOf(root)
  const found: ProjectWorkspaceInfo[] = []

  const walk = (dirAbsolute: string, relPath: string, depth: number): void => {
    let dirents
    try {
      dirents = readdirSync(dirAbsolute, { withFileTypes: true })
    } catch {
      return
    }
    const names = dirents
      .filter((dirent) => dirent.isDirectory() && !dirent.isSymbolicLink())
      .map((dirent) => dirent.name)
      .filter(
        (name) =>
          !name.startsWith('.') && !SKIPPED_DIRECTORY_NAMES.has(name),
      )
      .sort()

    for (const name of names) {
      const nextRel = relPath === '' ? name : `${relPath}/${name}`
      const nextAbsolute = join(dirAbsolute, name)
      let nextReal: string
      try {
        nextReal = realpathSync(nextAbsolute)
      } catch {
        continue
      }
      // realpath 之后仍越界只可能是符号链接（上面已跳过 dirent 的 symlink，
      // 这里兜住"目录里的某个祖先被替换成链接"的竞态）。
      if (!isInsideRoot(realRoot, nextReal)) continue

      const projectFile = join(nextReal, PROJECT_FILE_NAME)
      let isProject = false
      try {
        // 必须是普通文件：同名目录 / 符号链接都不算（不跟随链接）。
        isProject = lstatSync(projectFile).isFile()
      } catch {
        isProject = false
      }
      if (isProject) {
        found.push(infoOf(nextRel))
        continue
      }
      if (depth < PROJECT_SCAN_MAX_DEPTH) walk(nextReal, nextRel, depth + 1)
    }
  }

  walk(realRoot, '', 1)
  found.sort((left, right) =>
    left.description < right.description ? -1 : left.description > right.description ? 1 : 0,
  )
  return found
}

/**
 * 校验项目名并返回**规范化后的名字**（去掉首尾空白）。
 *
 * 拒绝：空、超过 80 个码点、Windows 非法字符 `/ \ : * ? " < > |`、以 `.` 开头、
 * 控制字符、`node_modules`。最后一条是因为它会被发现扫描跳过——建出来也永远
 * 不出现在列表里。
 */
export function validateProjectName(raw: unknown): string {
  if (typeof raw !== 'string') throw invalid('项目名必须是字符串。')
  const name = raw.trim()
  if (name === '') throw invalid('项目名不能为空。')
  if ([...name].length > PROJECT_NAME_MAX_LENGTH) {
    throw invalid(`项目名最多 ${PROJECT_NAME_MAX_LENGTH} 个字符（当前 ${[...name].length} 个）。`)
  }
  if (ILLEGAL_NAME_CHARS.test(name)) {
    throw invalid('项目名不能包含 / \\ : * ? " < > | 这些字符。')
  }
  if (CONTROL_CHARS.test(name)) {
    throw invalid('项目名不能包含控制字符。')
  }
  if (name.startsWith('.')) {
    throw invalid('项目名不能以 . 开头（隐藏目录不会出现在工作区列表里）。')
  }
  if (SKIPPED_DIRECTORY_NAMES.has(name)) {
    throw invalid(`项目名不能是 ${name}（该目录不参与工作区发现）。`)
  }
  return name
}

/**
 * 新建项目的**默认模板**：空模型 + 一套能直接开工的定义（用户需求 6）。
 *
 * 默认模板覆盖**每一类材料**与**每一种截面族**：六类材料各一条（混凝土、
 * 钢材、钢筋、铝合金、木材、其它）；框架截面两条（矩形 / H 形）、索截面、
 * 体块截面、面截面各一条；另有恒载和活荷载的基本样式与工况。
 *
 * ## 为什么带定义却不带构件
 *
 * 构件 / 节点是**用户要画的东西**，预置出来只会让"新建"变成一个需要先删东西
 * 的空架子；材料 / 截面 / 荷载样式与工况是**可复用的定义**，先备好一套常用值，
 * 用户画第一根梁时下拉里就有东西可选。所以 `members` 是空数组。
 *
 * ## 数值口径（全部 SI，米）
 *
 * | 定义 | 值 |
 * |---|---|
 * | 混凝土 | C30：`elastic.E = 3.0e7 kPa`、ν = 0.2、`density = 24.5166 kN/m³`、α = 1e-5 /K |
 * | 钢材 | Q355：`elastic.E = 2.06e8 kPa`、ν = 0.3、`density = 76.9822 kN/m³`、α = 1.2e-5 /K |
 * | 钢筋 | HRB400：`elastic.E = 2.0e8 kPa`、ν = 0.3、`density = 76.9822 kN/m³`、α = 1.2e-5 /K |
 * | 铝合金 | 6061-T6：`elastic.E = 7.0e7 kPa`、ν = 0.3、`density = 26.478 kN/m³`、α = 2.3e-5 /K |
 * | 木材 | TC17：`elastic.E = 1.0e7 kPa`、ν = 0.3、`density = 4.903 kN/m³`、α = 5.0e-6 /K |
 * | 其它 | 通用占位材料：`elastic.E = 3.0e7 kPa`、ν = 0.2、`density = 24.517 kN/m³`、α = 1e-5 /K |
 * | 矩形框架截面 | 400×400 mm（uniform 单 part：`shape: 'rect'`，`width/height` 存米） |
 * | H 形框架截面 | H 400×400×12×20（uniform 单 part：`shape: 'I'`） |
 * | 索截面 | 索 Φ20（`area = π·0.01² m²`，材料 Q355） |
 * | 体块截面 | 体块 C30（材料 C30） |
 * | 面截面 | 板 120：单 rect part + `thickness = 0.12` |
 * | 荷载样式 | 恒载（`kind: 'dead'`）、活载（`kind: 'live'`），各空荷载行，待施加 |
 * | 工况 | 恒载工况 / 活载工况，`linear-static`，各引用对应样式、系数 1 |
 *
 * **连接（link）不使用截面**：v8 中 link 的力学参数是成员上的 6 个对角刚度
 * 分量，校验器也禁止 link 引用 `sectionId`，所以这里不伪造连接截面。
 *
 * 用 `StructModelStore` 而不是手写 JSON 字面量：仓库会补齐
 * `formatVersion` / `units` / `conventions` / `nextId` / `analysisConfig` 等
 * 一套必填字段，手写清单必然随 schema 漂移。这里**不**自己发 guid 之外的身份。
 */
export function createEmptyProjectDocument(name: string): ProjectDocumentV8 {
  // v8：材料是对象（E kPa / density kN/m³）、截面是 parts 组合。输入仍按
  // 工程习惯（Pa / kg/m³、毫米记号）给，换算只在 `struct-v8.ts` 里发生一次。
  const concrete: StructMaterial = materialOf({
    id: 'mat-1',
    name: 'C30',
    kind: 'concrete',
    grade: 'C30',
    E: 3.0e10,
    nu: 0.2,
    // 密度给上：后续做模态/时程时不用再被"材料缺 density"挡住（与夹具同值）。
    density: 2500,
    // 温度荷载对话框的"alpha 留空 = 取材料 alpha"需要它，否则新建项目
    // 一加温度荷载就派生失败。
    alphaT: 1.0e-5,
    fc: 14.3e6,
    ft: 1.43e6,
  })
  const steel: StructMaterial = materialOf({
    id: 'mat-2',
    name: 'Q355',
    kind: 'steel',
    grade: 'Q355',
    E: 2.06e11,
    nu: 0.3,
    density: 7850,
    alphaT: 1.2e-5,
    fy: 355e6,
  })
  const rebar: StructMaterial = materialOf({
    id: 'mat-3',
    name: 'HRB400',
    kind: 'rebar',
    grade: 'HRB400',
    E: 2.0e11,
    nu: 0.3,
    density: 7850,
    alphaT: 1.2e-5,
  })
  const aluminum: StructMaterial = materialOf({
    id: 'mat-4',
    name: '6061-T6',
    kind: 'aluminum',
    grade: '6061-T6',
    E: 7.0e10,
    nu: 0.3,
    density: 2700,
    alphaT: 2.3e-5,
  })
  const timber: StructMaterial = materialOf({
    id: 'mat-5',
    name: 'TC17',
    kind: 'timber',
    grade: 'TC17',
    E: 1.0e10,
    nu: 0.3,
    density: 500,
    alphaT: 5.0e-6,
  })
  // 「其它」是用户自定义材料的占位默认：给一组中性的弹性和质量参数，避免
  // 新建项目后该类材料为空；用户可以按实际材料改写。
  const other: StructMaterial = materialOf({
    id: 'mat-6',
    name: '其他',
    kind: 'other',
    E: 3.0e10,
    nu: 0.2,
    density: 2500,
    alphaT: 1.0e-5,
  })
  const rectSection: FrameSection = rectFrameSection(
    'sec-1',
    '矩形 400×400',
    concrete.id,
    0.4,
    0.4,
    'concrete',
  )
  const hSection: FrameSection = iFrameSection(
    'sec-2',
    'H 400×400×12×20',
    steel.id,
    { height: 0.4, flangeWidth: 0.4, webThickness: 0.012, flangeThickness: 0.02 },
    'steel',
  )
  const surfaceSection: SurfaceSection = surfaceSectionOf(
    'sec-3',
    '板 120',
    concrete.id,
    0.12,
  )
  const cableSection: CableSection = cableSectionOf(
    'sec-4',
    '索 Φ20',
    steel.id,
    Math.PI * 0.01 * 0.01,
  )
  const solidSection: SolidSection = solidSectionOf('sec-5', '体块 C30', concrete.id)
  // 样式 / 工况的 id 与名字都固定：新建项目后用户能直接「施加荷载」，
  // 也能在工况对话框里看到"恒载 / 活载"两条现成的线性静力工况。
  const patterns: LoadPattern[] = [
    { id: 6, name: '恒载', kind: 'dead', loads: [] },
    { id: 7, name: '活载', kind: 'live', loads: [] },
  ]
  const loadCases: DocumentLoadCase[] = [
    {
      name: '恒载工况',
      type: 'linear-static',
      loads: [{ pattern: '恒载', factor: 1 }],
      spec: { type: 'linear-static' },
    },
    {
      name: '活载工况',
      type: 'linear-static',
      loads: [{ pattern: '活载', factor: 1 }],
      spec: { type: 'linear-static' },
    },
  ]
  return new StructModelStore({
    name,
    members: [],
    frameSections: [rectSection, hSection],
    surfaceSections: [surfaceSection],
    solidSections: [solidSection],
    cableSections: [cableSection],
    materials: [concrete, steel, rebar, aluminum, timber, other],
    patterns,
    loadCases,
  }).documentV8()
}

/** 写项目文件（内容已是完整 JSON 文本）。失败统一转成可操作错误。 */
function writeProjectFile(projectFile: string, text: string): void {
  try {
    writeFileSync(projectFile, text, 'utf8')
  } catch (error) {
    throw new WorkspaceProjectError(
      'workspace-project-save-failed',
      `写入 ${PROJECT_FILE_NAME} 失败：${messageOf(error)}`,
      500,
      'project.json',
    )
  }
}

/**
 * 新建磁盘项目：`parent/name` 目录 + 其中的 `project.json`。
 *
 * @param parent 相对根目录的 POSIX 路径；`''` 表示根目录。
 * @throws {@link WorkspaceProjectError}：名字非法 / 已存在 / 父目录不存在 / 越界 /
 *         写入失败（含"目录建了但项目文件没写成"的清理说明）。
 */
export function createProjectWorkspace(
  root: string,
  options: { readonly parent?: unknown; readonly name?: unknown },
): CreatedProjectWorkspace {
  const realRoot = realRootOf(root)
  const name = validateProjectName(options.name)
  const parentRel = normalizeProjectRelativePath(options.parent ?? '', {
    label: '父目录',
    allowEmpty: true,
  })

  const parentAbsolute = parentRel === '' ? realRoot : resolve(realRoot, parentRel)
  let realParent: string
  try {
    realParent = realpathSync(parentAbsolute)
  } catch (error) {
    const code = errnoCode(error)
    if (code === 'ENOENT') {
      throw new WorkspaceProjectError(
        'workspace-project-parent-missing',
        `父目录不存在：${parentRel === '' ? '.' : parentRel}；请先在文件浏览器里进入一个已存在的目录。`,
        400,
        'parent',
      )
    }
    throw new WorkspaceProjectError(
      'workspace-project-unreadable',
      `无法访问父目录：${parentRel === '' ? '.' : parentRel}（${messageOf(error)}）`,
      500,
      'parent',
    )
  }
  if (!isInsideRoot(realRoot, realParent)) {
    throw outside(
      `父目录经符号链接逃出工作区根目录：${parentRel === '' ? '.' : parentRel}`,
      'parent',
    )
  }
  try {
    if (!lstatSync(realParent).isDirectory()) {
      throw invalid(`父路径不是目录：${parentRel === '' ? '.' : parentRel}`, 'parent')
    }
  } catch (error) {
    if (error instanceof WorkspaceProjectError) throw error
    throw new WorkspaceProjectError(
      'workspace-project-parent-missing',
      `父目录不存在或无法访问：${parentRel === '' ? '.' : parentRel}`,
      400,
      'parent',
    )
  }

  const targetAbsolute = join(realParent, name)
  try {
    lstatSync(targetAbsolute)
    throw new WorkspaceProjectError(
      'workspace-project-exists',
      `目录已存在：${parentRel === '' ? name : `${parentRel}/${name}`}；` +
        '请换一个项目名，或进入该目录打开已有项目。',
      400,
      'name',
    )
  } catch (error) {
    if (error instanceof WorkspaceProjectError) throw error
    if (errnoCode(error) !== 'ENOENT') {
      throw new WorkspaceProjectError(
        'workspace-project-unreadable',
        `无法检查目标目录：${messageOf(error)}`,
        500,
        'name',
      )
    }
  }

  // 先建目录、再写文件：任何一步失败都不留下"半成品项目"。
  try {
    mkdirSync(targetAbsolute)
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') {
      throw new WorkspaceProjectError(
        'workspace-project-exists',
        `目录已存在：${parentRel === '' ? name : `${parentRel}/${name}`}`,
        400,
        'name',
      )
    }
    throw new WorkspaceProjectError(
      'workspace-project-save-failed',
      `创建项目目录失败：${messageOf(error)}`,
      500,
      'name',
    )
  }

  const relPath = parentRel === '' ? name : `${parentRel}/${name}`
  const projectFile = join(targetAbsolute, PROJECT_FILE_NAME)
  try {
    // 新建与保存写同一当前格式（v10）。打开时 v9 由 `normalizeOpenDocument`
    // 一次性迁移，v8 及更早版本不做迁移。
    writeProjectFile(projectFile, `${JSON.stringify(createEmptyProjectDocument(name), null, 2)}\n`)
  } catch (error) {
    // 清理"刚建的空目录"：只删自己刚创建的这一层，且不递归删别的目录。
    // 写文件可能已留下 project.json（部分写入），先删它再 rmdir；清理失败时
    // 明确告诉用户目录可能残留，而不是假装回滚成功。
    let cleanupNote = ''
    try {
      if (existsSync(projectFile)) unlinkSync(projectFile)
      rmdirSync(targetAbsolute)
    } catch (cleanupError) {
      cleanupNote =
        `；自动清理 ${relPath} 失败（${messageOf(cleanupError)}），该目录可能残留，` +
        '请手动确认后删除。'
    }
    const message = error instanceof Error ? error.message : messageOf(error)
    throw new WorkspaceProjectError(
      'workspace-project-save-failed',
      `${message}${cleanupNote}`,
      500,
      'name',
    )
  }

  return { id: projectWorkspaceId(relPath), name, path: relPath }
}

/**
 * 读一个磁盘项目（不做版本门/业务校验）。
 *
 * @throws {@link WorkspaceProjectError}：id 非法 / 目录或文件不存在 / JSON 坏。
 */
export function readProjectWorkspace(root: string, id: unknown): LoadedProjectWorkspace {
  const relPath = projectRelativePathOf(id)
  if (relPath === undefined) {
    throw invalid(`不是磁盘工作区 id：${String(id)}`, 'workspace')
  }
  const realRoot = realRootOf(root)
  const targetAbsolute = resolve(realRoot, relPath)
  let realTarget: string
  try {
    realTarget = realpathSync(targetAbsolute)
  } catch (error) {
    const code = errnoCode(error)
    if (code === 'ENOENT') {
      throw new WorkspaceProjectError(
        'workspace-project-not-found',
        `磁盘工作区不存在：${relPath}；请刷新工作区列表，或从文件浏览器重新创建。`,
        404,
        'workspace',
      )
    }
    throw new WorkspaceProjectError(
      'workspace-project-unreadable',
      `无法访问磁盘工作区 ${relPath}：${messageOf(error)}`,
      500,
      'workspace',
    )
  }
  if (!isInsideRoot(realRoot, realTarget)) {
    throw outside(`磁盘工作区经符号链接逃出根目录：${relPath}`, 'workspace')
  }
  try {
    if (!lstatSync(realTarget).isDirectory()) {
      throw invalid(`磁盘工作区路径不是目录：${relPath}`, 'workspace')
    }
  } catch (error) {
    if (error instanceof WorkspaceProjectError) throw error
    throw invalid(`磁盘工作区路径不可访问：${relPath}`, 'workspace')
  }

  const projectFile = join(realTarget, PROJECT_FILE_NAME)
  let text: string
  try {
    text = readFileSync(projectFile, 'utf8')
  } catch (error) {
    const code = errnoCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new WorkspaceProjectError(
        'workspace-project-not-found',
        `目录 ${relPath} 里没有 ${PROJECT_FILE_NAME}，它不是工作区项目。`,
        404,
        'workspace',
      )
    }
    throw new WorkspaceProjectError(
      'workspace-project-unreadable',
      `读取 ${relPath}/${PROJECT_FILE_NAME} 失败：${messageOf(error)}`,
      500,
      'workspace',
    )
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new WorkspaceProjectError(
      'workspace-project-unreadable',
      `${relPath}/${PROJECT_FILE_NAME} 不是合法 JSON：${messageOf(error)}；` +
        '请修正该文件，或删除项目后重新创建。',
      500,
      'workspace',
    )
  }
  return { info: infoOf(relPath), path: relPath, raw }
}

/**
 * 若磁盘上的 `project.json` 仍是 v9，则在写回 v10 前保留只读备份
 * `project.v9.bak.json`（ADR-0099 D3）。
 *
 * 备份必须在替换 `project.json` **之前**完成：先把原始字节完整写成备份，
 * 成功后才继续写临时文件 + rename。已存在备份时不覆盖（`wx` 排他创建也挡住
 * 并发保存的竞态）。备份写失败时抛可操作错误，**不**继续写 v10——否则用户会
 * 以为保存成功，却失去了唯一一份 v9 原件。
 */
function preserveV9Backup(
  realTarget: string,
  projectFile: string,
  parsed: unknown,
): void {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
  if ((parsed as { readonly formatVersion?: unknown }).formatVersion !== 9) return

  const backupFile = join(realTarget, PROJECT_V9_BACKUP_NAME)
  if (existsSync(backupFile)) return

  let original: Buffer
  try {
    original = readFileSync(projectFile)
  } catch (error) {
    throw new WorkspaceProjectError(
      'workspace-project-save-failed',
      `保存前备份 v9 原文失败：无法读取 ${PROJECT_FILE_NAME}（${messageOf(error)}）；` +
        '未写入 v10，project.json 保持原样，请确认文件权限后重试。',
      500,
      PROJECT_V9_BACKUP_NAME,
    )
  }
  try {
    // `wx`：文件已存在则失败，避免并发保存/外部建法覆盖最早的 v9 备份。
    writeFileSync(backupFile, original, { flag: 'wx' })
    // 只读：这是恢复用的原件，正常保存路径不应再改它。
    chmodSync(backupFile, 0o444)
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') return
    // 清掉可能已写出的半份备份，再报错；不能让下一次保存误以为备份已存在。
    try {
      if (existsSync(backupFile)) unlinkSync(backupFile)
    } catch {
      // 清理失败不掩盖备份失败的根本原因。
    }
    throw new WorkspaceProjectError(
      'workspace-project-save-failed',
      `保存前备份 v9 原文失败：无法写入 ${PROJECT_V9_BACKUP_NAME}（${messageOf(error)}）；` +
        '未写入 v10，project.json 保持原样，请解决备份路径后重试。',
      500,
      PROJECT_V9_BACKUP_NAME,
    )
  }
}

/**
 * 把工作台当前文档原子写回项目 `project.json`。
 *
 * 原子性：先写同目录的临时文件（隐藏名，发现扫描不会把它当项目），再 `rename`
 * 覆盖目标。失败时删除临时文件，不留半份 JSON。只允许覆盖**已存在**的项目
 * 文件——路径合法性 + `readProjectWorkspace` 已经保证"这个目录是一个已有项目"。
 *
 * 版本门：若磁盘旧文件是 v9，写回前先保留只读备份 `project.v9.bak.json`
 * （内容为旧文件原始字节，ADR-0099 D3）；传入文档若仍是 v9 形状，先经唯一的
 * `migrateDocumentToCurrent` 迁移为 v10 再落盘——本程序不写 v9。
 *
 * @returns 相对根目录的项目文件路径（用于界面提示/日志）。
 */
export function saveProjectWorkspace(
  root: string,
  id: unknown,
  document: ProjectDocumentV8,
): string {
  // 先确认项目存在且可读：避免因为工作区归属过期而在任意目录里凭空造文件。
  const loaded = readProjectWorkspace(root, id)
  const realRoot = realRootOf(root)
  const targetAbsolute = resolve(realRoot, loaded.path)
  const realTarget = realpathSync(targetAbsolute)
  const projectFile = join(realTarget, PROJECT_FILE_NAME)

  // v9 → v10 只在这里的磁盘写入边界兜底一次；正常路径已由打开入口迁移。
  const writeDocument =
    (document as { readonly formatVersion?: unknown }).formatVersion === 9
      ? migrateDocumentToCurrent(document)
      : document

  preserveV9Backup(realTarget, projectFile, loaded.raw)

  const text = `${JSON.stringify(writeDocument, null, 2)}\n`
  const tmpFile = join(
    realTarget,
    `.${PROJECT_FILE_NAME}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  try {
    writeFileSync(tmpFile, text, 'utf8')
    renameSync(tmpFile, projectFile)
  } catch (error) {
    try {
      if (existsSync(tmpFile)) unlinkSync(tmpFile)
    } catch {
      // 清理失败不能盖住原始错误：下面报的是"为什么没保存成功"。
    }
    throw new WorkspaceProjectError(
      'workspace-project-save-failed',
      `保存到项目目录失败（${loaded.path}/${PROJECT_FILE_NAME}）：${messageOf(error)}`,
      500,
      'project.json',
    )
  }
  return `${loaded.path}/${PROJECT_FILE_NAME}`
}
