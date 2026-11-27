/**
 * `POST /api/struct/import-dxf` 的**服务端逻辑**（与 HTTP 帧分开，便于直接测试）。
 *
 * ```
 * { action:'preview'|'apply', file:{ name, dataBase64 }, rules }
 * ```
 *
 * ## 两步：先预览、再应用，但**只信服务端**
 *
 * `preview` 只算不写；`apply` 用**同一份 payload 重新计算**（不信任客户端上
 * 一次预览的结果），再校验候选文档、一次 `edit()` 写入。预览与写入必须走
 * 同一个纯函数 `planDxfImport`：两份实现漂移时，用户按"预览 26 根"确认，
 * 实际写进去的却是别的数字——而且没有任何报错。
 *
 * ## 校验在写入之前
 *
 * 写入前把"当前文档 + 新增构件 / 连接"组成**候选文档**交给
 * `validateProjectDocument`。有 error 就 **422 并列出 issues，一个字节都不写**。
 * 这比"先写进去、失败再撤"安全：撤销栈不会被一次失败的导入占掉一步，用户
 * 也不会看到文档闪一下又复原。
 *
 * ## 一步撤销
 *
 * 通过后用**一次** `service.edit()` 包住 `store.transaction(...)`：N 根构件 +
 * M 条连接落在同一条命令里（`transaction` 的语义就是"一次撤销全撤"），路由层
 * 也只在写入成功后压一步历史（`recordEditRequest`）。
 *
 * ## 内核缺失不影响启动
 *
 * DXF 解析需要 draft-rs 的 WASM 产物（`draft_io.js`）。路径按
 * `DXF_MODULE` → `DRAFT_MODULE` 读取，**在请求时才解析**：没配置时 struct
 * profile 照常启动，只有这条命令返回 503 并说明怎么构建 / 怎么配。
 */

import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

import { createDraftNodeBackend, createDraftService } from '@zhuoju36/bio-draft'
import type { DraftDocument } from '@zhuoju36/bio-draft'
import {
  StructSpecializationRegistry,
  allocateEntityId,
  validateProjectDocument,
} from '@zhuoju36/bio-struct-analysis'
import type {
  DocumentIssue,
  DocumentLink,
  DocumentMember,
  Point3,
  ProjectDocument,
  SixDof,
} from '@zhuoju36/bio-struct-analysis'
import { DxfRulesError, planDxfImport } from '@zhuoju36/bio-struct-from-draft'
import type { DxfImportPlan, DxfImportRules } from '@zhuoju36/bio-struct-from-draft'
import type { StructModelStore } from '@zhuoju36/bio-struct-model'

/** 端点路径（与 `src/document-api.ts` 的其它端点同风格）。 */
export const DXF_IMPORT_ENDPOINT = '/api/struct/import-dxf'

/** 原始 DXF 字节上限：20 MB（超过直接 413，不进 JSON 解析）。 */
export const MAX_DXF_BYTES = 20 * 1024 * 1024

/** 主环境变量：DXF 解析内核（draft-rs 的 `draft_io.js`）。 */
export const DXF_MODULE_ENV = 'DXF_MODULE'

/** 兼容回退：CAD 插件已经在用的 draft 内核变量。 */
export const DXF_MODULE_FALLBACK_ENV = 'DRAFT_MODULE'

/** 本模块真正用到的服务面（`ctx.structAnalysis` 与测试替身都满足）。 */
export interface DxfImportService {
  /** 当前文档（深副本）。未打开时抛可操作错误。 */
  document(): ProjectDocument
  /** 一次可撤销编辑；回调里抛错时不吞异常。 */
  edit(mutate: (store: StructModelStore) => void): void
}

/** 打开图纸的入口（真实实现是 draft-io WASM；测试注入替身）。 */
export interface DxfDrawingOpener {
  readonly ok: true
  readonly modulePath: string
  open(bytes: Uint8Array): Promise<DraftDocument>
}

/** 内核不可用：HTTP 503 + 可操作文案。 */
export interface DxfOpenerFailure {
  readonly ok: false
  readonly code: string
  readonly message: string
}

export type DxfOpener = DxfDrawingOpener | DxfOpenerFailure

/** 一条可操作问题（与编辑端点同形：`{ code, message, field, severity }`）。 */
export interface DxfImportIssue {
  readonly code: string
  readonly message: string
  readonly field: string
  readonly severity?: DocumentIssue['severity']
}

/** 跳过的图元按原因**分类**（界面折叠明细用）。 */
export interface DxfSkipGroup {
  readonly code: string
  readonly count: number
  /** 涉及的图层（排序、去重）。 */
  readonly layers: readonly string[]
  /** 涉及的原始图元类型（排序、去重）。 */
  readonly rawTypes: readonly string[]
  /** 该类原因的说明（取第一条出现的原因，已包含可操作建议）。 */
  readonly reason: string
}

/** 按图层统计（与转换层同形，HTTP 层不再加工）。 */
export interface DxfLayerSummary {
  readonly name: string
  readonly entities: number
  readonly kinds: Readonly<Record<string, number>>
  readonly target: 'frame' | 'link' | 'surface' | 'ignore'
  readonly frames: number
  readonly links: number
  /** 该层产出的面数（三角面 + 四角面）。 */
  readonly faces: number
  readonly triangles: number
  readonly quads: number
  /** 该层由 n>4 轮廓三角化出来的面数。 */
  readonly triangulated: number
  readonly skipped: number
  readonly duplicates: number
}

/** 预览 / 应用共用的报告。 */
export interface DxfImportReport {
  readonly entities: number
  readonly frames: number
  readonly links: number
  /** 面总数（三角面 + 四角面）。 */
  readonly faces: number
  readonly triangles: number
  readonly quads: number
  /** 由 n>4 轮廓三角化出来的面数（"三角化数"）。 */
  readonly triangulated: number
  readonly duplicates: number
  readonly snapPairs: number
  /** 圆弧 / 圆离散的最大弦高误差（米）。 */
  readonly maxChordHeight: number
  readonly skippedTotal: number
  /** 本次实际使用的图纸单位（显式给出，或由图纸 `$INSUNITS` 预填）。 */
  readonly units: string
  /** 图纸的 `$INSUNITS`（缺失时不写）。 */
  readonly insunits?: number
  readonly layers: readonly DxfLayerSummary[]
  readonly skipped: readonly DxfSkipGroup[]
  readonly notes: readonly string[]
}

/** 写入结果（apply 才有）。 */
export interface DxfImportApplied {
  readonly frames: number
  readonly links: number
  /** 本次写入的面数（三角面 + 四角面）。 */
  readonly faces: number
  readonly triangles: number
  readonly quads: number
  readonly membersBefore: number
  readonly membersAfter: number
  readonly linksBefore: number
  readonly linksAfter: number
  /** 各实体分配到的 id（与计划顺序一致；界面回填引用用）。 */
  readonly memberIds: readonly number[]
  readonly linkIds: readonly number[]
  /** 面构件的 id（与 `plan.faces` 顺序一致）。 */
  readonly faceIds: readonly number[]
}

export interface DxfImportSuccessBody {
  readonly ok: true
  readonly action: 'preview' | 'apply'
  readonly report: DxfImportReport
  readonly applied?: DxfImportApplied
  /** 写入后文档的剩余问题（warning / error；apply 才有）。 */
  readonly issues?: readonly DxfImportIssue[]
}

export interface DxfImportFailureBody {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly field: string
  }
  readonly issues?: readonly DxfImportIssue[]
}

export type DxfImportStatus = 200 | 400 | 409 | 413 | 422 | 500 | 503

export interface DxfImportResponse {
  readonly status: DxfImportStatus
  readonly body: DxfImportSuccessBody | DxfImportFailureBody
}

export interface DxfImportRequestOptions {
  /** 请求体（JSON.parse 的结果，运行时不可信）。 */
  readonly payload: unknown
  /** 结构工作台服务面；未装配时 503。 */
  readonly service?: DxfImportService | undefined
  /** 图纸解析入口（内核缺失时是 503 failure）。 */
  readonly opener: DxfOpener
  /** 服务端模型锁。 */
  readonly locked?: boolean
  /**
   * **写入前一刻**的回调：拿到即将被改的那份文档快照（深副本由服务面给）。
   *
   * 路由层用它压撤销点。为什么不在路由里提前读：预览 / 解析 DXF 是 await，
   * 期间别的请求可能已经改过文档；提前读到的快照与真正被改的文档不一致，
   * 撤销会连同那次并发编辑一起回退。这个回调在 `edit()` 之前同步调用，
   * 与写入之间没有 await。
   */
  readonly onWillWrite?: (previous: ProjectDocument) => void
}

/* ───────────────────────────── 内核解析 ───────────────────────────── */

/** 已加载的 draft 服务（同一路径只加载一次 wasm）。 */
const openers = new Map<string, DxfDrawingOpener>()

/** 清空模块级缓存（测试用；生产进程不需要）。 */
export function resetDxfOpenerCache(): void {
  openers.clear()
}

function failure(code: string, message: string): DxfOpenerFailure {
  return { ok: false, code, message }
}

/**
 * 解析 DXF 内核路径并构造打开入口。
 *
 * 优先级 `DXF_MODULE` → `DRAFT_MODULE`（CAD 插件已在用后者，同一个 wasm 产物）。
 * **不 import 模块**：只检查路径存在且是文件；真正的加载失败（产物损坏）
 * 会在第一次 `open()` 时以 422 报出来，而不是让进程在启动时崩掉。
 */
export function createDxfOpener(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DxfOpener {
  const dxf = normalize(env[DXF_MODULE_ENV])
  const draft = normalize(env[DXF_MODULE_FALLBACK_ENV])
  const chosen = dxf ?? draft
  if (chosen === undefined) {
    return failure(
      'dxf-module-missing',
      `未配置 DXF 解析内核：请设置 ${DXF_MODULE_ENV}（或复用 ${DXF_MODULE_FALLBACK_ENV}）指向 ` +
        'draft-rs 的 WASM 产物。步骤：① 在 draft-rs 仓库构建 Node 产物' +
        '（`wasm-pack build --target nodejs`，产物是 `pkg/draft_io.js`）；' +
        `② 启动演示服务前设 ${DXF_MODULE_ENV}=/绝对路径/draft-rs/pkg/draft_io.js。` +
        '结构工作台本身不依赖它：只有「导入 DXF」这条命令需要这个内核。',
    )
  }
  if (!isAbsolute(chosen)) {
    return failure(
      'dxf-module-unreadable',
      `${dxf !== undefined ? DXF_MODULE_ENV : DXF_MODULE_FALLBACK_ENV}=${chosen} 不是绝对路径；` +
        '相对路径会按进程工作目录解析，重启后可能指向别处。请改成绝对路径（例如 ' +
        '/opt/draft-rs/pkg/draft_io.js）。',
    )
  }
  if (!existsSync(chosen) || !statSync(chosen).isFile()) {
    return failure(
      'dxf-module-missing',
      `${dxf !== undefined ? DXF_MODULE_ENV : DXF_MODULE_FALLBACK_ENV}=${chosen} 指向的` +
        '文件不存在或不是普通文件。请确认已构建 draft-rs 的 Node 产物，并指向 `pkg/draft_io.js` 本身；' +
        '结构工作台的其余功能不受影响。',
    )
  }

  const cached = openers.get(chosen)
  if (cached !== undefined) return cached

  const service = createDraftService(createDraftNodeBackend({ modulePath: chosen }))
  const opener: DxfDrawingOpener = {
    ok: true,
    modulePath: chosen,
    open: (bytes) => service.open(bytes, 'dxf'),
  }
  openers.set(chosen, opener)
  return opener
}

/* ───────────────────────────── 请求 ───────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function describe(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json.length > 80 ? `${json.slice(0, 77)}…` : json
  } catch {
    // 循环引用 / BigInt。
  }
  return `<${typeof value}>`
}

function normalize(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function failureResponse(
  status: DxfImportStatus,
  code: string,
  message: string,
  field: string,
  issues?: readonly DxfImportIssue[],
): DxfImportResponse {
  return {
    status,
    body: {
      ok: false,
      error: { code, message, field },
      ...(issues === undefined || issues.length === 0 ? {} : { issues }),
    },
  }
}

/** `base64` 的严格形态：标准字母表、长度是 4 的倍数、至多两个 `=` 收尾。 */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

/** 解析请求体里的文件（大小 / base64 形态 / 解码）。 */
function parseFile(
  raw: unknown,
):
  | { readonly ok: true; readonly name: string; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly response: DxfImportResponse } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      response: failureResponse(
        400,
        'dxf-file-missing',
        `缺少 file 对象（实际 ${describe(raw)}）：请求体应形如 ` +
          '{"action":"preview","file":{"name":"plan.dxf","dataBase64":"0\\nSECTION…"},"rules":{…}}。',
        'file',
      ),
    }
  }
  const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : 'import.dxf'
  const dataBase64 = raw.dataBase64
  if (typeof dataBase64 !== 'string' || dataBase64 === '') {
    return {
      ok: false,
      response: failureResponse(
        400,
        'dxf-file-empty',
        `file.dataBase64 必须是非空 base64 字符串（实际 ${describe(dataBase64)}）；` +
          '请重新选择 .dxf 文件。',
        'file.dataBase64',
      ),
    }
  }
  // base64 每 4 个字符对应 3 字节；先按长度估大小，避免为超限文件先解码再拒绝。
  const estimated = Math.floor((dataBase64.length * 3) / 4)
  if (estimated > MAX_DXF_BYTES) {
    return {
      ok: false,
      response: failureResponse(
        413,
        'dxf-file-too-large',
        `DXF 文件过大：约 ${(estimated / 1024 / 1024).toFixed(1)} MB，上限 ` +
          `${(MAX_DXF_BYTES / 1024 / 1024).toFixed(0)} MB。请拆分图纸或先清理无关图元。`,
        'file.dataBase64',
      ),
    }
  }
  if (dataBase64.length % 4 !== 0 || !BASE64.test(dataBase64)) {
    return {
      ok: false,
      response: failureResponse(
        400,
        'dxf-file-base64-invalid',
        'file.dataBase64 不是合法的 base64（长度必须是 4 的倍数，且只含 A–Z a–z 0–9 + / =）；' +
          '请重新选择文件（不要发送 data: 前缀）。',
        'file.dataBase64',
      ),
    }
  }
  const bytes = new Uint8Array(Buffer.from(dataBase64, 'base64'))
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      response: failureResponse(
        400,
        'dxf-file-empty',
        'file.dataBase64 解码后是空文件；请确认选择的是 .dxf 图纸。',
        'file.dataBase64',
      ),
    }
  }
  if (bytes.byteLength > MAX_DXF_BYTES) {
    return {
      ok: false,
      response: failureResponse(
        413,
        'dxf-file-too-large',
        `DXF 文件过大：${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB，` +
          `上限 ${(MAX_DXF_BYTES / 1024 / 1024).toFixed(0)} MB。`,
        'file.dataBase64',
      ),
    }
  }
  return { ok: true, name, bytes }
}

/** 跳过明细 → 按原因分类。 */
function groupSkipped(plan: DxfImportPlan): readonly DxfSkipGroup[] {
  const groups = new Map<string, { count: number; layers: Set<string>; rawTypes: Set<string>; reason: string }>()
  for (const entry of plan.skipped) {
    const existing = groups.get(entry.code)
    if (existing === undefined) {
      groups.set(entry.code, {
        count: 1,
        layers: new Set([entry.layer]),
        rawTypes: new Set([entry.rawType]),
        reason: entry.reason,
      })
    } else {
      existing.count += 1
      existing.layers.add(entry.layer)
      existing.rawTypes.add(entry.rawType)
    }
  }
  return [...groups.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([code, group]) => ({
      code,
      count: group.count,
      layers: [...group.layers].sort(),
      rawTypes: [...group.rawTypes].sort(),
      reason: group.reason,
    }))
}

/** 计划 → 报告（预览与应用共用同一份，数值不会漂移）。 */
export function reportOfPlan(plan: DxfImportPlan): DxfImportReport {
  return {
    entities: plan.stats.entities,
    frames: plan.stats.frames,
    links: plan.stats.links,
    faces: plan.stats.faces,
    triangles: plan.stats.triangles,
    quads: plan.stats.quads,
    triangulated: plan.stats.triangulated,
    duplicates: plan.stats.duplicates,
    snapPairs: plan.stats.snapPairs,
    maxChordHeight: plan.stats.maxChordHeight,
    skippedTotal: plan.stats.skipped,
    units: plan.stats.units,
    ...(plan.stats.insunits === undefined ? {} : { insunits: plan.stats.insunits }),
    layers: plan.stats.layers.map((layer) => ({
      name: layer.name,
      entities: layer.entities,
      kinds: layer.kinds,
      target: layer.target,
      frames: layer.frames,
      links: layer.links,
      faces: layer.faces,
      triangles: layer.triangles,
      quads: layer.quads,
      triangulated: layer.triangulated,
      skipped: layer.skipped,
      duplicates: layer.duplicates,
    })),
    skipped: groupSkipped(plan),
    notes: plan.notes,
  }
}

/** 计划 → 文档定义（不加 id；id 由 `allocateEntityId` 统一分配）。 */
function memberDefinitionsOf(plan: DxfImportPlan): readonly Omit<DocumentMember, 'id'>[] {
  return plan.frames.map((frame) => ({
    kind: 'frame' as const,
    name: frame.name,
    points: [
      [frame.points[0][0], frame.points[0][1], frame.points[0][2]] as Point3,
      [frame.points[1][0], frame.points[1][1], frame.points[1][2]] as Point3,
    ],
    ...(frame.sectionId === undefined ? {} : { sectionId: frame.sectionId }),
    ...(frame.materialId === undefined ? {} : { materialId: frame.materialId }),
  }))
}

/**
 * 面 → 文档构件定义（`kind: 'surface'`）。
 *
 * **锚点规则与文档契约同一条公式**：`points[0] = corners[0]`、
 * `points[last] = corners[2]`（四角面是"对角角点"，三角面的 corners[2] 就是
 * 最后一点）。锚点写错会让支座 / 结点荷载落在不存在的结点上——这正是
 * `member-corners-inconsistent` 要拦的那类错误，导入没有理由制造它。
 *
 * `surface.behavior` **不写**：缺省就是 `shell`（3 角点 → shell3，4 角点 →
 * shell4）。写下与缺省相同的值只会让同一块面有两种逐位不同的 JSON。
 */
function faceDefinitionsOf(plan: DxfImportPlan): readonly Omit<DocumentMember, 'id'>[] {
  return plan.faces.map((face) => {
    const asPoint = (corner: readonly [number, number, number]): Point3 => [
      corner[0],
      corner[1],
      corner[2],
    ]
    const corners = face.corners.map(asPoint)
    return {
      kind: 'surface' as const,
      name: face.name,
      points: [corners[0]!, corners[2]!],
      // 断言说明：`DxfPlannedFace.corners` 只能是 3 或 4 个点（导入层按
      // `validatePlanarPolygon` 判过），与 `SurfaceCorners` 的联合类型一致。
      corners: corners as unknown as NonNullable<DocumentMember['corners']>,
      ...(face.sectionId === undefined ? {} : { sectionId: face.sectionId }),
      ...(face.materialId === undefined ? {} : { materialId: face.materialId }),
    }
  })
}

function linkDefinitionsOf(plan: DxfImportPlan): readonly Omit<DocumentLink, 'id'>[] {
  return plan.links.map((link) => ({
    name: link.name,
    positions: [
      [link.positions[0][0], link.positions[0][1], link.positions[0][2]] as Point3,
      [link.positions[1][0], link.positions[1][1], link.positions[1][2]] as Point3,
    ],
    stiffness: [
      link.stiffness[0],
      link.stiffness[1],
      link.stiffness[2],
      link.stiffness[3],
      link.stiffness[4],
      link.stiffness[5],
    ] as SixDof,
  }))
}

/**
 * 候选文档：当前文档 + 计划新增的构件 / 连接（id 按同一发号器预分配）。
 *
 * 为什么不交给 `store` 自己算：`addMembers` 会在写入时才发号并校验，而
 * "写入前校验候选文档"必须先有一份带 id 的完整文档。两边用**同一个**
 * `allocateEntityId`，顺序也一致（先构件、后连接），所以写入时拿到的 id
 * 与这里预分配的一一对应。
 */
function candidateDocument(
  document: ProjectDocument,
  plan: DxfImportPlan,
):
  | {
      readonly ok: true
      readonly document: ProjectDocument
      readonly memberIds: readonly number[]
      readonly linkIds: readonly number[]
      readonly faceIds: readonly number[]
    }
  | { readonly ok: false; readonly message: string } {
  const memberIds: number[] = []
  const linkIds: number[] = []
  const faceIds: number[] = []
  try {
    let cursor: Pick<ProjectDocument, 'nextId'> = { nextId: document.nextId }
    const members = [...document.members]
    for (const definition of memberDefinitionsOf(plan)) {
      const allocation = allocateEntityId(cursor)
      memberIds.push(allocation.id)
      members.push({ ...definition, id: allocation.id })
      cursor = { nextId: allocation.nextId }
    }
    // 面与框架一样是**构件**（`kind: 'surface'`），共用同一个 id 发号器；
    // 顺序放在框架 / 连接之后，既有导入的 id 不受影响。
    for (const definition of faceDefinitionsOf(plan)) {
      const allocation = allocateEntityId(cursor)
      faceIds.push(allocation.id)
      members.push({ ...definition, id: allocation.id })
      cursor = { nextId: allocation.nextId }
    }
    const links = [...(document.links ?? [])]
    for (const definition of linkDefinitionsOf(plan)) {
      const allocation = allocateEntityId(cursor)
      linkIds.push(allocation.id)
      links.push({ ...definition, id: allocation.id })
      cursor = { nextId: allocation.nextId }
    }
    return {
      ok: true,
      document: {
        ...document,
        nextId: cursor.nextId,
        members,
        ...(document.links === undefined && links.length === 0 ? {} : { links }),
      },
      memberIds,
      linkIds,
      faceIds,
    }
  } catch (error) {
    return {
      ok: false,
      message:
        `无法为导入的构件分配 id：${messageOf(error)}。` +
        '请先修好当前文档（文件页 / 定义页的问题清单），再重试导入。',
    }
  }
}

/** 文档问题 → 端点问题（保留 code 与 severity，界面按字段定位）。 */
function issuesOfDocument(issues: readonly DocumentIssue[]): readonly DxfImportIssue[] {
  return issues.map((issue) => ({
    code: issue.code,
    message: issue.message,
    field: typeof issue.subject === 'string' ? issue.subject : 'document',
    severity: issue.severity,
  }))
}

/**
 * 处理一次导入请求（纯异步函数，无 HTTP 依赖）。
 *
 * @returns 状态码 + 响应体；**不抛异常**（异常一律折成可读失败）。
 */
export async function dxfImportRequest(
  options: DxfImportRequestOptions,
): Promise<DxfImportResponse> {
  const payload = options.payload
  if (!isRecord(payload)) {
    return failureResponse(400, 'request-invalid', '请求体必须是 JSON 对象。', 'body')
  }
  const action = payload['action']
  if (action !== 'preview' && action !== 'apply') {
    return failureResponse(
      400,
      'dxf-action-invalid',
      `action=${describe(action)} 不受支持；可用值：preview（只算不写）/ apply（写入）。`,
      'action',
    )
  }
  const service = options.service
  if (service === undefined) {
    return failureResponse(
      503,
      'capability-missing',
      '当前 profile 没有装配结构工作台（bio-plugin-struct-workbench），无法导入 DXF。',
      'document',
    )
  }
  const file = parseFile(payload['file'])
  if (!file.ok) return file.response

  // 锁定只拦**写入**：preview 不碰文档，锁定期间仍可看计划（与"查看类操作照常"
  // 同一条约定）。对话框里"确认导入"会禁用并说明原因，这里是服务端兜底。
  if (action === 'apply' && options.locked === true) {
    return failureResponse(
      422,
      'model-locked',
      '模型已锁定，导入会改文档，因此被拒绝（文档一个字节都没有改）。' +
        '请先解锁：模型 → 编辑 → 解锁模型（或 POST /api/struct/lock {"locked":false}），' +
        '有求解结果时解锁会先删除结果。预览不受影响。',
      'document',
    )
  }

  const rules = payload['rules']
  if (!isRecord(rules)) {
    return failureResponse(
      400,
      'dxf-rules-invalid',
      `缺少 rules 对象（实际 ${describe(rules)}）：至少要给出图层映射 ` +
        '{"units":"mm","snapTolerance":0.001,"arcSegments":16,"layers":{"梁":{"target":"frame","z":0}}}。',
      'rules',
    )
  }

  if (!options.opener.ok) {
    return failureResponse(503, options.opener.code, options.opener.message, 'file')
  }

  // 先确认"文档已打开"（快速失败）；真正写入前会用**重新读到的**文档拼候选。
  try {
    service.document()
  } catch (error) {
    return failureResponse(
      400,
      'document-missing',
      `还没有打开项目文档，无法导入 DXF：${messageOf(error)}。` +
        '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
      'document',
    )
  }

  let drawing: DraftDocument
  try {
    drawing = await options.opener.open(file.bytes)
  } catch (error) {
    return failureResponse(
      422,
      'dxf-parse-failed',
      `解析 DXF 失败（${file.name}）：${messageOf(error)}。` +
        '请确认文件是 ASCII / DXF R2000 及以上（DWG 需要先另存为 DXF），且没有被截断。',
      'file',
    )
  }

  let plan: DxfImportPlan
  try {
    // `rules` 来自请求体，运行时不可信：`planDxfImport` 内部逐字段校验并抛
    // `DxfRulesError`（这里断言成契约类型只是为了调用签名，安全性由那次校验保证）。
    plan = planDxfImport(drawing, rules as unknown as DxfImportRules)
  } catch (error) {
    if (error instanceof DxfRulesError) {
      return failureResponse(422, error.code, error.message, error.field)
    }
    return failureResponse(
      500,
      'dxf-plan-failed',
      `DXF 导入计划计算失败：${messageOf(error)}。这是程序缺陷，请把该文件与规则一并报告。`,
      'rules',
    )
  }

  const report = reportOfPlan(plan)

  if (action === 'preview') {
    return { status: 200, body: { ok: true, action, report } }
  }

  if (plan.frames.length === 0 && plan.links.length === 0 && plan.faces.length === 0) {
    return failureResponse(
      422,
      'dxf-nothing-to-import',
      '这次导入没有任何构件 / 连接 / 面可写：请检查「图层映射」（未列出的图层默认忽略）与跳过的原因。',
      'rules',
      plan.skipped.length === 0
        ? undefined
        : [
            {
              code: 'dxf-nothing-to-import',
              message:
                `共跳过 ${plan.skipped.length} 个图元：` +
                groupSkipped(plan)
                  .map((group) => `${group.code}×${group.count}`)
                  .join('、'),
              field: 'rules',
              severity: 'error',
            },
          ],
    )
  }

  // 上面的 `await opener.open()` 期间别的请求可能改了文档：候选文档与写入都
  // 必须基于**最新**快照。这里重新读一次，之后到 `edit()` 之间没有 await，
  // 候选校验的结论与真正写入的是同一份文档。
  let fresh: ProjectDocument
  try {
    fresh = service.document()
  } catch (error) {
    return failureResponse(
      409,
      'document-changed',
      `读取当前文档失败（可能刚被替换 / 关闭）：${messageOf(error)}。请重试导入。`,
      'document',
    )
  }

  const candidate = candidateDocument(fresh, plan)
  if (!candidate.ok) {
    return failureResponse(422, 'dxf-id-allocation-failed', candidate.message, 'document')
  }

  let validation: ReturnType<typeof validateProjectDocument>
  try {
    validation = validateProjectDocument(candidate.document, {
      specializations: new StructSpecializationRegistry(),
    })
  } catch (error) {
    return failureResponse(
      422,
      'dxf-candidate-invalid',
      `候选文档无法校验（${messageOf(error)}），已取消写入。请先修好当前文档再导入。`,
      'document',
    )
  }
  const errors = validation.issues.filter((issue) => issue.severity === 'error')
  if (errors.length > 0) {
    return failureResponse(
      422,
      'dxf-candidate-invalid',
      `导入后有 ${errors.length} 个 error：已取消写入，当前文档没有任何改动。` +
        '请先按下面的问题修好模型 / 规则（常见原因：截面或材料 id 指向不存在的定义、' +
        '构件端点重合、id 冲突）。',
      'document',
      issuesOfDocument(errors),
    )
  }

  // 面也是构件（`kind: 'surface'`）：与框架共用同一条 `addMembers`，
  // 因此"面 + 框架 + 连接"仍是一次事务、一步撤销。
  const memberDefinitions = [...memberDefinitionsOf(plan), ...faceDefinitionsOf(plan)]
  const linkDefinitions = linkDefinitionsOf(plan)
  const membersBefore = fresh.members.length
  const linksBefore = fresh.links?.length ?? 0
  // 撤销点必须记"真正被改的那份"文档：与 edit() 之间没有 await。
  options.onWillWrite?.(fresh)
  try {
    service.edit((store) => {
      // 一步撤销：N 根构件 + M 条连接落在同一条命令里（transaction 的语义）。
      store.transaction(
        `导入 DXF（${plan.frames.length} 构件 / ${plan.links.length} 连接 / ${plan.faces.length} 面）`,
        (tx) => {
          tx.addMembers(memberDefinitions)
          if (linkDefinitions.length > 0) tx.addLinks(linkDefinitions)
        },
      )
    })
  } catch (error) {
    return failureResponse(
      422,
      'dxf-write-failed',
      `写入被工作台拒绝：${messageOf(error)}。` +
        '事务已回滚，文档与撤销栈都没有变化（候选校验已通过，这通常说明 store 与校验器口径不一致，请报告）。',
      'document',
    )
  }

  let after: ProjectDocument
  try {
    after = service.document()
  } catch (error) {
    return failureResponse(
      500,
      'dxf-readback-failed',
      `导入已写入，但读回文档失败：${messageOf(error)}。请刷新页面确认结果（撤销可回退这一步）。`,
      'document',
    )
  }

  const applied: DxfImportApplied = {
    frames: plan.frames.length,
    links: plan.links.length,
    faces: plan.faces.length,
    triangles: plan.faces.filter((face) => face.corners.length === 3).length,
    quads: plan.faces.filter((face) => face.corners.length === 4).length,
    membersBefore,
    membersAfter: after.members.length,
    linksBefore,
    linksAfter: after.links?.length ?? 0,
    memberIds: candidate.memberIds,
    linkIds: candidate.linkIds,
    faceIds: candidate.faceIds,
  }

  return {
    status: 200,
    body: {
      ok: true,
      action,
      report,
      applied,
      issues: issuesOfDocument(validation.issues),
    },
  }
}
