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

import { createDraftNodeBackend, createDraftService } from '@building-in-one/bio-draft'
import type { DraftDocument } from '@building-in-one/bio-draft'
import {
  LINK_DOFS,
  allocateEntityId,
  FORMAT_VERSION,
  nodeKey,
  validateDocumentForOpen,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  DocumentRegistries,
  Joint,
  LinkPropertyDef,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { DxfRulesError, planDxfImport } from '@building-in-one/bio-struct-from-draft'
import type { DxfImportPlan, DxfImportRules } from '@building-in-one/bio-struct-from-draft'
import type { MemberV8Definition, StructModelStore } from '@building-in-one/bio-struct-model'

import { resolveDxfModule } from './dxf-module.ts'

export { DXF_MODULE_ENV, DXF_MODULE_FALLBACK_ENV } from './dxf-module.ts'

/** 端点路径（与 `src/document-api.ts` 的其它端点同风格）。 */
export const DXF_IMPORT_ENDPOINT = '/api/struct/import-dxf'

/** 原始 DXF 字节上限：20 MB（超过直接 413，不进 JSON 解析）。 */
export const MAX_DXF_BYTES = 20 * 1024 * 1024

/**
 * 读当前 **v8** 文档（`document()` 是唯一出口）。
 *
 * v4 / v5 / v6 / v7 文件已不再支持读取（ADR-0059），这里不做换算——静默迁移会让
 * DXF 导入基于一份"看起来是当前文档、实际被改写过"的数据做候选判定。
 * 运行时仍检查格式版本：插件版本错配时宁可显式拒绝，也不把旧形状当 v8 用。
 */
function currentV8Document(service: DxfImportService): ProjectDocumentV8 {
  const document: unknown = service.document()
  if (
    document === null ||
    typeof document !== 'object' ||
    (document as { readonly formatVersion?: unknown }).formatVersion !== FORMAT_VERSION
  ) {
    throw new Error(
      `format-version-unsupported: 结构工作台返回的文档不是 v${FORMAT_VERSION}；` +
        `v8 及更早文件已不再支持读取（ADR-0021），请把文档重建 / 导出为 v${FORMAT_VERSION} 后再导入。`,
    )
  }
  return document as ProjectDocumentV8
}

/** 本模块真正用到的服务面（`ctx.structAnalysis` 与测试替身都满足）。 */
export interface DxfImportService {
  /** 当前文档（深副本，**v8**）。旧格式已不再支持读取。 */
  document(): ProjectDocumentV8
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
  /**
   * 计划坐标点按 1 µm 吸附后涉及的 document joint 数（新建 + 复用）。
   *
   * v7 的几何唯一来源是 `joints`：预览与写入都按同一份计划 / 同一份当前文档
   * 算这三个数，用户可按"会新建几个节点"判断这次导入的规模。
   */
  readonly joints: number
  /** 本次会**新建**的 joint 数（坐标不与当前文档任何 joint 重合）。 */
  readonly created: number
  /**
   * 被吸附掉的坐标点数 = 计划坐标点总数 − `joints`。
   *
   * 包含两类：与当前文档已有 joint 重合（复用）与计划内部重复（多根构件共享
   * 端点）。按 1 µm（`NODE_SNAP_TOLERANCE`）判定，与 `addJoints` 的默认吸附
   * 同一口径。
   */
  readonly mergedPoints: number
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
  /** 宿主特化注册表（B-05 / ADR-0079 A-18）。 */
  readonly registries?: DocumentRegistries | undefined
  /**
   * **写入前一刻**的回调：拿到即将被改的那份文档快照（深副本由服务面给）。
   *
   * 路由层用它压撤销点。为什么不在路由里提前读：预览 / 解析 DXF 是 await，
   * 期间别的请求可能已经改过文档；提前读到的快照与真正被改的文档不一致，
   * 撤销会连同那次并发编辑一起回退。这个回调在 `edit()` 之前同步调用，
   * 与写入之间没有 await。
   */
  readonly onWillWrite?: (previous: ProjectDocumentV8) => void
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
  const resolved = resolveDxfModule(env)
  if (!resolved.ok) return failure(resolved.code, resolved.message)

  const cached = openers.get(resolved.path)
  if (cached !== undefined) return cached

  const service = createDraftService(createDraftNodeBackend({ modulePath: resolved.path }))
  const opener: DxfDrawingOpener = {
    ok: true,
    modulePath: resolved.path,
    open: (bytes) => service.open(bytes, 'dxf'),
  }
  openers.set(resolved.path, opener)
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

/** 计划 + 当前文档 → joint 吸附统计（预览与应用共用；1 µm 口径与 `addJoints` 一致）。 */
export interface DxfJointStats {
  readonly joints: number
  readonly created: number
  readonly mergedPoints: number
}

/**
 * 计算一次导入会新建 / 复用多少 joint。
 *
 * 与写入路径共用 {@link plannedSpecs}：预览说"新建 3 个节点"，写入时
 * `tx.addJoints` 在 1 µm 容差内复用已有 joint，新建数必然一致。
 */
export function jointStatsOfPlan(
  plan: DxfImportPlan,
  document: ProjectDocumentV8,
): DxfJointStats {
  const existing = new Set(document.joints.map((joint) => nodeKey(joint.coords)))
  const specs = plannedSpecs(plan, plannedLinkProperties(plan, document).idByLinkIndex)
  const seen = new Set<string>()
  let created = 0
  let total = 0
  for (const spec of [...specs.frames, ...specs.faces, ...specs.links]) {
    for (const point of spec.points) {
      total += 1
      const key = nodeKey(point)
      if (seen.has(key)) continue
      seen.add(key)
      if (!existing.has(key)) created += 1
    }
  }
  return { joints: seen.size, created, mergedPoints: total - seen.size }
}

/** 计划 → 报告（预览与应用共用同一份，数值不会漂移）。 */
export function reportOfPlan(plan: DxfImportPlan, jointStats: DxfJointStats): DxfImportReport {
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
    joints: jointStats.joints,
    created: jointStats.created,
    mergedPoints: jointStats.mergedPoints,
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
/** 一条计划成员：属性 + 几何坐标（joint id 在候选 / 写入时分别解析）。 */
interface PlannedMemberV7 {
  readonly base: Omit<MemberV8Definition, 'joints'>
  readonly points: readonly Point3[]
}

/** DXF 导入时为计划内 Link 物化的 linear 属性（v10 文档的 Link 只认 linkPropertyId）。 */
interface PlannedLinkProperties {
  readonly properties: readonly LinkPropertyDef[]
  /** 与 `plan.links` 同序的 linkPropertyId。 */
  readonly idByLinkIndex: readonly string[]
}

/**
 * 把 DXF 规则的六刚度转换成 v10 的 Link 属性引用。
 *
 * DXF 图层规则的 `stiffness` 是外部导入配置，不是 v10 文档里的 Link 内联字段；
 * 当前 v10 的 Link 必须通过 `linkPropertyId` 引用 `linkProperties`。所以在写入
 * 前按「图层 + 刚度向量」去重，物化一条 linear 属性（六个方向写有效刚度），
 * 同一批 Link 共用它。这样 DXF 弹簧图层导入后仍是确定的本构，候选校验和
 * 撤销事务也只需要处理真正的 v10 文档形状。
 */
function plannedLinkProperties(plan: DxfImportPlan, document: ProjectDocumentV8): PlannedLinkProperties {
  const existing: readonly LinkPropertyDef[] = Array.isArray(document.linkProperties)
    ? document.linkProperties
    : []
  const usedIds = new Set(existing.map((property) => property.id))
  const usedNames = new Set(existing.map((property) => property.name))
  let nextNumber = 1
  for (const property of existing) {
    const match = /^linkprop-(\d+)$/u.exec(property.id)
    if (match === null) continue
    const value = Number(match[1])
    if (Number.isSafeInteger(value)) nextNumber = Math.max(nextNumber, value + 1)
  }
  const byLayerStiffness = new Map<string, string>()
  const properties: LinkPropertyDef[] = []
  const idByLinkIndex: string[] = []
  for (const link of plan.links) {
    const key = JSON.stringify([link.layer, link.stiffness])
    let propertyId = byLayerStiffness.get(key)
    if (propertyId === undefined) {
      do {
        propertyId = `linkprop-${String(nextNumber)}`
        nextNumber += 1
      } while (usedIds.has(propertyId))
      usedIds.add(propertyId)
      const baseName = `DXF ${link.layer} 连接`
      let name = baseName
      let suffix = 2
      while (usedNames.has(name)) {
        name = `${baseName} ${String(suffix)}`
        suffix += 1
      }
      usedNames.add(name)
      const directions: LinkPropertyDef['directions'] = {}
      for (const [index, dof] of LINK_DOFS.entries()) {
        directions[dof] = { effectiveStiffness: link.stiffness[index] ?? 0 }
      }
      properties.push({ id: propertyId, name, type: 'linear', directions })
      byLayerStiffness.set(key, propertyId)
    }
    idByLinkIndex.push(propertyId)
  }
  return { properties, idByLinkIndex }
}

/** 把导入计划拆成 v7 成员规格（几何仍是坐标；joint 是持久身份，写入时才定）。 */
function plannedSpecs(
  plan: DxfImportPlan,
  linkPropertyIds: readonly string[],
): {
  readonly frames: readonly PlannedMemberV7[]
  readonly faces: readonly PlannedMemberV7[]
  readonly links: readonly PlannedMemberV7[]
} {
  const asPoint = (point: readonly [number, number, number]): Point3 => [
    point[0],
    point[1],
    point[2],
  ]
  return {
    frames: plan.frames.map((frame) => ({
      base: {
        kind: 'frame' as const,
        name: frame.name,
        // v8：图层规则给的就是字符串 `sectionId`（`sec-N`），原样带进文档；
        // 规则没给就留空，由用户在属性面板指派（不编一个截面）。
        ...(frame.sectionId === undefined ? {} : { sectionId: frame.sectionId }),
      },
      points: [asPoint(frame.points[0]), asPoint(frame.points[1])],
    })),
    faces: plan.faces.map((face) => {
      const corners = face.corners.map(asPoint)
      return {
        base: {
          kind: 'surface' as const,
          name: face.name,
          ...(face.sectionId === undefined ? {} : { sectionId: face.sectionId }),
        },
        points: corners,
      }
    }),
    links: plan.links.map((link, index) => {
      const linkPropertyId = linkPropertyIds[index]
      if (linkPropertyId === undefined) {
        throw new Error('DXF 导入的内部错误：计划内的 Link 没有对应的 Link 属性；请报告。')
      }
      return {
        base: {
          kind: 'link' as const,
          name: link.name,
          linkPropertyId,
        },
        points: [asPoint(link.positions[0]), asPoint(link.positions[1])],
      }
    }),
  }
}

/** 在给定 v8 文档上按坐标复用 / 新建 joint，并返回解析器与完整 joint 表。 */
function jointResolverV7(document: ProjectDocumentV8): {
  readonly resolve: (point: Point3) => number
  readonly joints: readonly Joint[]
  /** 水位线要**调用时**读：解析过程会继续推高它，提前取值会拿到旧号。 */
  readonly nextJointId: () => number
} {
  const byKey = new Map<string, number>()
  for (const joint of document.joints) {
    const key = nodeKey(joint.coords)
    if (!byKey.has(key)) byKey.set(key, joint.id)
  }
  const joints = [...document.joints]
  let nextJointId = document.nextJointId
  const resolve = (point: Point3): number => {
    const key = nodeKey(point)
    const existing = byKey.get(key)
    if (existing !== undefined) return existing
    const id = nextJointId
    nextJointId += 1
    byKey.set(key, id)
    joints.push({ id, coords: point })
    return id
  }
  return { resolve, joints, nextJointId: () => nextJointId }
}

/** 用 joint 解析器把规格变成 v7 定义（顺序保持）。 */
function definitionsV7(
  specs: readonly PlannedMemberV7[],
  resolve: (point: Point3) => number,
): MemberV8Definition[] {
  return specs.map((spec) => ({ ...spec.base, joints: spec.points.map(resolve) }))
}

/**
 * 候选文档：当前文档（v7）+ 计划新增的构件 / 连接（id 按同一发号器预分配）。
 *
 * 与写入共用 {@link plannedSpecs} / {@link definitionsV7}，几何只解析一次坐标、
 * joint id 只在候选与写入各解析一次（写入时 `addJoints` 会复用已有节点）。
 */
function candidateDocument(
  document: ProjectDocumentV8,
  plan: DxfImportPlan,
  linkProperties: PlannedLinkProperties,
):
  | {
      readonly ok: true
      readonly document: ProjectDocumentV8
      readonly memberIds: readonly number[]
      readonly linkIds: readonly number[]
      readonly faceIds: readonly number[]
    }
  | { readonly ok: false; readonly message: string } {
  const memberIds: number[] = []
  const linkIds: number[] = []
  const faceIds: number[] = []
  try {
    const specs = plannedSpecs(plan, linkProperties.idByLinkIndex)
    const resolver = jointResolverV7(document)
    let cursor: Pick<ProjectDocumentV8, 'nextId'> = { nextId: document.nextId }
    const members = [...document.members]
    for (const definition of definitionsV7(specs.frames, resolver.resolve)) {
      const allocation = allocateEntityId(cursor)
      memberIds.push(allocation.id)
      members.push({ ...definition, id: allocation.id })
      cursor = { nextId: allocation.nextId }
    }
    for (const definition of definitionsV7(specs.faces, resolver.resolve)) {
      const allocation = allocateEntityId(cursor)
      faceIds.push(allocation.id)
      members.push({ ...definition, id: allocation.id })
      cursor = { nextId: allocation.nextId }
    }
    for (const definition of definitionsV7(specs.links, resolver.resolve)) {
      const allocation = allocateEntityId(cursor)
      linkIds.push(allocation.id)
      members.push({ ...definition, id: allocation.id })
      cursor = { nextId: allocation.nextId }
    }
    return {
      ok: true,
      document: {
        ...document,
        nextId: cursor.nextId,
        nextJointId: resolver.nextJointId(),
        joints: resolver.joints,
        members,
        ...(linkProperties.properties.length === 0
          ? {}
          : {
              linkProperties: [
                ...(Array.isArray(document.linkProperties) ? document.linkProperties : []),
                ...linkProperties.properties,
              ],
            }),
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
  // 上面的 `await opener.open()` 期间别的请求可能改了文档：候选文档与写入都
  // 必须基于**最新**快照。这里重新读一次，之后到 `edit()` 之间没有 await，
  // 候选校验的结论与真正写入的是同一份文档。预览也要这份快照——报告里的
  // `joints / created / mergedPoints` 必须与 apply 时真正写入的一致。
  let fresh: ProjectDocumentV8
  try {
    fresh = currentV8Document(service)
  } catch (error) {
    return failureResponse(
      409,
      'document-changed',
      `读取当前文档失败（可能刚被替换 / 关闭）：${messageOf(error)}。请重试导入。`,
      'document',
    )
  }

  const report = reportOfPlan(plan, jointStatsOfPlan(plan, fresh))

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

  const linkProperties = plannedLinkProperties(plan, fresh)
  const candidate = candidateDocument(fresh, plan, linkProperties)
  if (!candidate.ok) {
    return failureResponse(422, 'dxf-id-allocation-failed', candidate.message, 'document')
  }

  // 候选校验同时跑 v7 与 v6 只读投影的校验器：截面 / 材料引用这类"内容层"
  // 规则目前只在 v6 校验器里（v7 校验器负责 joint / 几何 / 计数器），
  // 只用 v7 会放过"引用了不存在的截面"，然后在写入阶段才炸。
  let validation: { readonly ok: boolean; readonly issues: readonly DocumentIssue[] }
  try {
    const issues = validateDocumentForOpen(candidate.document, options.registries)
    validation = { ok: !issues.some((issue) => issue.severity === 'error'), issues }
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

  // 面也是构件（`kind: 'surface'`）、连接是 `kind: 'link'` 的构件：
  // "面 + 框架 + 连接"仍是一次事务、一步撤销。几何先按坐标建点（snap 复用），
  // 再一次性写入 v7 构件定义。
  const specs = plannedSpecs(plan, linkProperties.idByLinkIndex)
  const allPoints: Point3[] = []
  const pointKeys = new Set<string>()
  for (const spec of [...specs.frames, ...specs.faces, ...specs.links]) {
    for (const point of spec.points) {
      const key = nodeKey(point)
      if (pointKeys.has(key)) continue
      pointKeys.add(key)
      allPoints.push(point)
    }
  }
  const membersBefore = fresh.members.filter((member) => member.kind !== 'link').length
  const linksBefore = fresh.members.filter((member) => member.kind === 'link').length
  // 撤销点必须记"真正被改的那份"文档：与 edit() 之间没有 await。
  options.onWillWrite?.(fresh)
  try {
    service.edit((store) => {
      // 一步撤销：N 根构件 + M 条连接落在同一条命令里（transaction 的语义）。
      store.transaction(
        `导入 DXF（${plan.frames.length} 构件 / ${plan.links.length} 连接 / ${plan.faces.length} 面）`,
        (tx) => {
          // Link 属性与 Link 构件必须在同一条事务里：导入是一步撤销，
          // 且 Link 写入时属性引用必须已经存在。
          for (const property of linkProperties.properties) {
            tx.addLinkProperty(property)
          }
          const created = tx.addJoints(allPoints)
          const byKey = new Map(
            created.map((joint) => [nodeKey(joint.coords), joint.id] as const),
          )
          const resolve = (point: Point3): number => {
            const id = byKey.get(nodeKey(point))
            if (id === undefined) {
              throw new Error(
                '导入 DXF 的内部错误：刚创建的节点与计划坐标对不上；请报告。',
              )
            }
            return id
          }
          if (specs.frames.length > 0) {
            tx.addMembersV8(definitionsV7(specs.frames, resolve), { refresh: false })
          }
          if (specs.faces.length > 0) {
            tx.addMembersV8(definitionsV7(specs.faces, resolve), { refresh: false })
          }
          if (specs.links.length > 0) {
            tx.addMembersV8(definitionsV7(specs.links, resolve), { refresh: false })
          }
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

  let after: ProjectDocumentV8
  try {
    after = currentV8Document(service)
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
    membersAfter: after.members.filter((member) => member.kind !== 'link').length,
    linksBefore,
    linksAfter: after.members.filter((member) => member.kind === 'link').length,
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
