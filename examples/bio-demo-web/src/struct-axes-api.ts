/**
 * 一等轴线对象的 **HTTP 端点纯函数**（ADR-0070 M1）。
 *
 * 四条路由的判定与响应体都在这里（可单测），`server.ts` 只做 HTTP 适配
 * （读 body、调用本模块、按 `status` 写响应）。与构件 / 结点端点同一约定：
 *
 * ```
 * GET    /api/struct/axes        → { ok:true, axes, nextAxisId, issues }
 * POST   /api/struct/axes        { axes:[{ name?, curve, visible? }, …] } 批量追加
 * PATCH  /api/struct/axes/:id    { name?, curve?, visible? }               改一条
 * DELETE /api/struct/axes/:id                                              删一条
 * ```
 *
 * ## 为什么 id 由服务端分配
 *
 * 轴线的 id 来自文档水位线 `nextAxisId`（ADR-0070 §1：删除不回退、撤销连水位线
 * 一起回退）。让客户端自带 id 会把"谁决定编号"变成两个来源：客户端按旧水位线
 * 算出的号在并发编辑后可能已经撞号。所以批量追加的请求项是**创建项**（不含
 * id）；请求里若带 id，只接受"正好等于本次会分配到的号"（脚本按当前水位线
 * 预演时可以带上），否则 422——**不静默改号**，否则撤销后客户端手里那份 id
 * 与文档对不上。
 *
 * ## 一条请求 = 一条 undo
 *
 * 批量追加在 `store.transaction` 里完成（N 次 `addAxis` 合成一条撤销步）；
 * PATCH / DELETE 各调一次 store 方法。HTTP 层在写入前读一份操作前文档交给
 * `recordEditRequest` 记撤销点（`server.ts` 的既有约定）。
 *
 * ## 错误码（稳定）
 *
 * | 码 | 状态 | 条件 |
 * |---|---|---|
 * | `axes-invalid` / `axis-entry-invalid` | 400 | 请求体形状坏（不是对象 / `axes` 不是非空数组 / 条目不是对象） |
 * | `axis-id-invalid` | 422 | 请求里带的 id 非正整数或重复 |
 * | `axis-id-mismatch` | 422 | 请求里的 id 不等于本次分配到的号 |
 * | `axis-curve-unsupported` / `axis-curve-invalid` / `axis-name-invalid` | 422 | 与打开文档同一份 `validateAxes` 判据 |
 * | `axis-visible-invalid` | 422 | `visible` 存在但不是布尔 |
 * | `axis-patch-empty` / `axis-patch-unknown-field` | 422 | PATCH 没有可改字段 / 带了不认识的字段 |
 * | `axis-not-found` | 404 | PATCH / DELETE 的 id 不在文档里 |
 * | `document-missing` | 400 | 还没有打开文档 |
 * | `axis-write-failed` | 422 | store 在写入边界拒绝（兜底：预校验漏掉的判据） |
 *
 * 内容级失败一律 422 而不是 400：请求语法没错，只是内容不可处理；脚本与日志
 * 据此区分"请求写坏了"与"轴线定义不合法"（与支座端点同口径）。
 *
 * ## 采样口径（`axesGeometry`）
 *
 * 视口与真机验收不重复实现曲线采样：快照里直接给出渲染用折线点。
 *
 *  - **曲线种类**：`line` / `polyline` / `arc` / `ellipse` / `nurbs-curve` /
 *    `polycurve`，全部经 `@building-in-one/bio-geo` 的 `sampleCurveShape`；
 *  - **点数上限 256**：`sampleCurveShape(curve, 255)` 对弧线 / 椭圆 / NURBS 给出
 *    256 点；折线 / 复合曲线（按顶点数返回）与任何超限结果再按**等步长抽样**
 *    收敛到 256（保留首尾），所以客户端拿到的点数上限是硬约束；
 *  - **闭合**：`curveShapeIsClosed(curve, 1e-6)`；闭合曲线首尾重合时去掉重复
 *    末点（客户端用 `closed` 补最后一段），避免画一条零长度线段；
 *  - **排序**：按 `id` 升序。文档里的 `axes` 顺序不做契约（导入可能乱序），
 *    按 id 排序让快照、诊断、截图都稳定。
 *
 * 坏曲线（editable 打开的旧文档可能带着）**不拖垮整份快照**：该条跳过，
 * `axes` 本身仍在 GET 里原样返回。
 */

import type { GeoCurveShape } from '@building-in-one/bio-geo'
import { curveShapeIsClosed, sampleCurveShape } from '@building-in-one/bio-geo'
import type { ProjectDocumentV8, StructAxis } from '@building-in-one/bio-struct-analysis'
import { axesOf, nextAxisIdOf, validateAxes } from '@building-in-one/bio-struct-analysis'

import type { StructEditService } from './struct-edit.ts'

/* ─────────────────────────── 采样（快照用） ─────────────────────────── */

/** 每条轴线折线的**点数**上限（硬约束；采样段数 = 上限 - 1）。 */
export const AXIS_SAMPLE_POINT_LIMIT = 256

/** 隐式闭合判定的世界容差（米）。与 ADR-0070 §2 的"首尾重合"同一量级。 */
export const AXIS_CLOSED_TOLERANCE = 1e-6

/**
 * 渲染用的一条轴线采样。
 *
 * `visible` 只是文档字段（缺省 true）；全局开关与视图隐藏是客户端状态，
 * 不进文档、不进采样载荷。
 */
export interface StructAxisGeometry {
  readonly id: number
  readonly visible: boolean
  readonly closed: boolean
  readonly points: readonly (readonly [number, number, number])[]
}

function isFinitePoint(value: unknown): value is readonly [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

/**
 * 把采样点收敛到上限：保留首尾、按等步长抽样。
 *
 * `sampleCurveShape` 的 `maxSegments` 只约束弧线 / 椭圆 / NURBS；折线按顶点数
 * 返回，复合曲线把各段拼起来，都可能超过上限。这里做**唯一**的收敛，客户端
 * 不需要再截断（否则两处上限迟早漂移）。
 */
function capPoints(
  points: readonly (readonly [number, number, number])[],
  limit: number,
): (readonly [number, number, number])[] {
  if (points.length <= limit) return points.map((point) => point)
  const output: (readonly [number, number, number])[] = []
  const step = (points.length - 1) / (limit - 1)
  for (let index = 0; index < limit; index += 1) {
    const point = points[Math.round(index * step)]
    if (point !== undefined) output.push(point)
  }
  return output
}

function samePoint(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
  tolerance: number,
): boolean {
  return (
    Math.abs(left[0] - right[0]) <= tolerance &&
    Math.abs(left[1] - right[1]) <= tolerance &&
    Math.abs(left[2] - right[2]) <= tolerance
  )
}

/**
 * 采样一条轴线；坏曲线返回 `undefined`（调用方跳过该条，不拖垮快照）。
 */
export function sampleAxisGeometry(axis: StructAxis): StructAxisGeometry | undefined {
  if (axis === null || typeof axis !== 'object') return undefined
  if (!Number.isInteger(axis.id) || axis.id <= 0) return undefined
  const curve: unknown = axis.curve
  if (curve === null || typeof curve !== 'object') return undefined
  let sampled: readonly (readonly [number, number, number])[]
  let closed: boolean
  try {
    sampled = sampleCurveShape(curve as GeoCurveShape, AXIS_SAMPLE_POINT_LIMIT - 1)
    closed = curveShapeIsClosed(curve as GeoCurveShape, AXIS_CLOSED_TOLERANCE)
  } catch {
    // 畸形 NURBS（控制点/节点向量坏）可能让求值抛错；一条坏轴线不能让整份
    // `/api/struct/state` 变成 500（画布会连结点/构件一起失去）。
    return undefined
  }
  const finite = sampled.filter(isFinitePoint)
  if (finite.length < 2) return undefined
  const capped = capPoints(finite, AXIS_SAMPLE_POINT_LIMIT)
  let points = capped
  if (closed && capped.length > 2) {
    const first = capped[0]
    const last = capped[capped.length - 1]
    if (first !== undefined && last !== undefined && samePoint(first, last, AXIS_CLOSED_TOLERANCE)) {
      points = capped.slice(0, -1)
    }
  }
  return {
    id: axis.id,
    // 只认**明确 false**：缺省 / 旧文档 / 坏值都按显示（与 store 的 visible 语义一致）。
    visible: axis.visible !== false,
    closed,
    points,
  }
}

/**
 * 文档 → 渲染用轴线采样（按 id 升序）。
 *
 * 空文档 / 没有 `axes` 字段返回空数组（不是 undefined）：调用方据此区分
 * "读了、没有轴线"与"没读到文档"。
 */
export function axesGeometryOf(
  document: Pick<ProjectDocumentV8, 'axes'>,
): readonly StructAxisGeometry[] {
  const geometries: StructAxisGeometry[] = []
  for (const axis of axesOf(document)) {
    const geometry = sampleAxisGeometry(axis)
    if (geometry !== undefined) geometries.push(geometry)
  }
  return geometries.sort((left, right) => left.id - right.id)
}

/** `axesGeometry` 的采样点总数（诊断/测试用）。 */
export function axisSamplePointCount(
  geometries: readonly StructAxisGeometry[],
): number {
  let total = 0
  for (const geometry of geometries) total += geometry.points.length
  return total
}

/* ─────────────────────────── 请求 / 响应类型 ─────────────────────────── */

/** 一条可操作问题；形状与 `struct-edit.ts` 的 `StructEditIssue` 对齐。 */
export interface StructAxesIssue {
  readonly code: string
  readonly message: string
  readonly field: string
  readonly severity: 'error' | 'warning'
}

/**
 * 批量追加的**创建项**：id 由服务端分配（请求里可省略）。
 *
 * 写成独立类型而不是 `StructAxis`：`StructAxis.id` 必填，而这里 id 由水位线
 * 决定；把"创建项"与"文档对象"分开，客户端就不会以为能自己选号。
 */
export interface StructAxisCreateDefinition {
  readonly name?: string
  readonly curve: GeoCurveShape
  readonly visible?: boolean
}

export interface StructAxesListResult {
  readonly ok: true
  readonly axes: readonly StructAxis[]
  readonly nextAxisId: number
  readonly issues: readonly StructAxesIssue[]
}

export interface StructAxesAppendResult {
  readonly ok: true
  /** 本次真正分配到的 id（顺序 = 请求顺序）。 */
  readonly createdIds: readonly number[]
  readonly axes: readonly StructAxis[]
  readonly nextAxisId: number
  readonly issues: readonly StructAxesIssue[]
}

export interface StructAxesUpdateResult {
  readonly ok: true
  readonly axis: StructAxis
  readonly issues: readonly StructAxesIssue[]
}

export interface StructAxesRemoveResult {
  readonly ok: true
  readonly removedId: number
  readonly axes: readonly StructAxis[]
  readonly nextAxisId: number
  readonly issues: readonly StructAxesIssue[]
}

/** 失败形状：HTTP 层按 `status ?? 400` 写状态码。 */
export interface StructAxesFailure {
  readonly ok: false
  readonly status?: number
  readonly issues: readonly StructAxesIssue[]
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用：退回类型名。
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

function issue(
  code: string,
  message: string,
  field: string,
  severity: StructAxesIssue['severity'] = 'error',
): StructAxesIssue {
  return { code, message, field, severity }
}

function fail(issues: readonly StructAxesIssue[], status?: number): StructAxesFailure {
  return status === undefined ? { ok: false, issues } : { ok: false, status, issues }
}

/** 读当前文档；未打开时给出可操作错误（与构件端点同一 400 口径）。 */
function currentDocument(
  service: StructEditService,
): { readonly ok: true; readonly document: ProjectDocumentV8 } | { readonly ok: false; readonly result: StructAxesFailure } {
  try {
    return { ok: true, document: service.document() }
  } catch (error) {
    return {
      ok: false,
      result: fail([
        issue(
          'document-missing',
          `还没有打开项目文档：${messageOf(error)}。` +
            '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
          'document',
        ),
      ]),
    }
  }
}

/** 把 `validateAxes` 的问题映射成端点问题（field 指向请求体路径）。 */
function axisIssuesOf(
  document: ProjectDocumentV8,
  fieldPrefix = '',
): readonly StructAxesIssue[] {
  const issues: StructAxesIssue[] = []
  for (const problem of validateAxes(axesOf(document), document.nextAxisId)) {
    issues.push(
      issue(
        problem.code,
        problem.message,
        fieldPrefix === '' ? problem.subject : `${fieldPrefix}.${problem.subject}`,
      ),
    )
  }
  return issues
}

/** 只保留 `validateAxes` 里与曲线 / 名称有关的判据（id 是服务端分配的）。 */
function curveIssuesOf(
  curve: unknown,
  name: unknown,
  visible: unknown,
  fieldPrefix: string,
  probeId: number,
): readonly StructAxesIssue[] {
  const issues: StructAxesIssue[] = []
  if (name !== undefined && typeof name !== 'string') {
    issues.push(
      issue(
        'axis-name-invalid',
        `${fieldPrefix}.name 存在但不是字符串（实际 ${describeValue(name)}）；` +
          'name 只用于显示与溯源，留空请删除该字段。',
        `${fieldPrefix}.name`,
      ),
    )
  }
  if (visible !== undefined && typeof visible !== 'boolean') {
    issues.push(
      issue(
        'axis-visible-invalid',
        `${fieldPrefix}.visible 存在但不是布尔值（实际 ${describeValue(visible)}）；` +
          'visible 只影响显示，缺省为 true。',
        `${fieldPrefix}.visible`,
      ),
    )
  }
  for (const problem of validateAxes(
    [{ id: probeId, curve: curve as GeoCurveShape }],
    undefined,
  )) {
    if (problem.code !== 'axis-curve-unsupported' && problem.code !== 'axis-curve-invalid') {
      continue
    }
    issues.push(
      issue(
        problem.code,
        `${fieldPrefix}.curve 不合法：${problem.message}`,
        `${fieldPrefix}.curve`,
      ),
    )
  }
  return issues
}

/* ─────────────────────────── 端点 ─────────────────────────── */

/** `GET /api/struct/axes`：当前文档的轴线与水位线（只读）。 */
export function axesListRequest(service: StructEditService): StructAxesListResult | StructAxesFailure {
  const current = currentDocument(service)
  if (!current.ok) return current.result
  return {
    ok: true,
    axes: [...axesOf(current.document)],
    nextAxisId: nextAxisIdOf(current.document),
    issues: axisIssuesOf(current.document),
  }
}

/**
 * `POST /api/struct/axes`：批量追加（一条 undo）。
 *
 * 先做**全部**内容校验再写：任一曲线坏、id 撞号或 `visible` 非布尔，整批拒绝、
 * 零写入（不会出现"写进去前两条"）。校验与打开文档共用 `validateAxes`，
 * 所以"端点收下的曲线"一定能被文档重新打开。
 */
export function axesAppendRequest(
  service: StructEditService,
  payload: unknown,
): StructAxesAppendResult | StructAxesFailure {
  if (!isRecord(payload)) {
    return fail([issue('axes-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const rawAxes = payload['axes']
  if (!Array.isArray(rawAxes) || rawAxes.length === 0) {
    return fail([
      issue(
        'axes-invalid',
        `axes 必须是非空数组（每项 { name?, curve, visible? }），实际 ${describeValue(rawAxes)}；` +
          '例如 {"axes":[{"curve":{"kind":"line","start":[0,0,0],"end":[6,0,0]}}]}。',
        'axes',
      ),
    ])
  }
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const startId = nextAxisIdOf(document)

  const definitions: StructAxisCreateDefinition[] = []
  const issues: StructAxesIssue[] = []
  const seenIds = new Set<number>()
  for (const [index, rawAxis] of rawAxes.entries()) {
    const prefix = `axes[${index}]`
    if (!isRecord(rawAxis)) {
      issues.push(
        issue(
          'axis-entry-invalid',
          `${prefix} 必须是对象（实际 ${describeValue(rawAxis)}）；` +
            '每项至少要有 curve。',
          prefix,
        ),
      )
      continue
    }
    const id = rawAxis['id']
    if (id !== undefined) {
      if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
        issues.push(
          issue(
            'axis-id-invalid',
            `${prefix}.id=${describeValue(id)} 不是正整数；轴线 id 由服务端按水位线分配，` +
              '请求里可以省略。',
            `${prefix}.id`,
          ),
        )
      } else if (seenIds.has(id)) {
        issues.push(
          issue(
            'axis-id-invalid',
            `${prefix}.id=${id} 在本批请求里重复；同一 id 指两条轴线会让"选中 / 删除"作用到其中一条。`,
            `${prefix}.id`,
          ),
        )
      } else {
        seenIds.add(id)
        const expected = startId + index
        // 允许脚本按当前水位线预演 id，但**不接受**任意号：与分配序号不一致
        // 会让响应里的 createdIds 与请求里的 id 分叉，撤销后更难解释。
        if (id !== expected) {
          issues.push(
            issue(
              'axis-id-mismatch',
              `${prefix}.id=${id} 与本次将分配的 id ${expected} 不一致；` +
                '轴线 id 由服务端从 nextAxisId 顺序分配，请求里省略 id 最稳。',
              `${prefix}.id`,
            ),
          )
        }
      }
    }
    issues.push(
      ...curveIssuesOf(
        rawAxis['curve'],
        rawAxis['name'],
        rawAxis['visible'],
        prefix,
        startId + index,
      ),
    )
    const curve = rawAxis['curve']
    if (curve !== null && typeof curve === 'object' && !Array.isArray(curve)) {
      definitions.push({
        ...(typeof rawAxis['name'] === 'string' ? { name: rawAxis['name'] } : {}),
        curve: curve as GeoCurveShape,
        ...(typeof rawAxis['visible'] === 'boolean' ? { visible: rawAxis['visible'] } : {}),
      })
    } else {
      definitions.push({ curve: curve as GeoCurveShape })
    }
  }
  if (issues.length > 0) return fail(issues, 422)

  const createdIds: number[] = []
  try {
    service.edit((store) => {
      store.transaction('批量新建轴线', (transaction) => {
        for (const definition of definitions) {
          createdIds.push(transaction.addAxis(definition).id)
        }
      })
    })
  } catch (error) {
    return fail([issue('axis-write-failed', messageOf(error), 'axes')], 422)
  }

  const after = currentDocument(service)
  if (!after.ok) {
    // 写入已经成功；读不回文档时如实给 warning，而不是把成功报成失败
    // （客户端会重拉快照，撤销点也已经记下）。
    return {
      ok: true,
      createdIds,
      axes: [],
      nextAxisId: startId + definitions.length,
      issues: [
        issue(
          'document-readback-failed',
          `轴线已写入，但读回文档失败：${after.result.issues.map((item) => item.message).join('；')}`,
          'document',
          'warning',
        ),
      ],
    }
  }
  return {
    ok: true,
    createdIds,
    axes: [...axesOf(after.document)],
    nextAxisId: nextAxisIdOf(after.document),
    issues: axisIssuesOf(after.document),
  }
}

/**
 * `PATCH /api/struct/axes/:id`：改 `name` / `curve` / `visible`（一条 undo）。
 *
 * 空补丁显式拒绝：没有要改的字段不该占一个撤销步（与 `updateAxis` 的判据
 * 同一口径，但这里先给出稳定的 `axis-patch-empty` 而不是 store 原文）。
 */
export function axesUpdateRequest(
  service: StructEditService,
  id: number,
  payload: unknown,
): StructAxesUpdateResult | StructAxesFailure {
  if (!Number.isInteger(id) || id <= 0) {
    return fail([
      issue('axis-id-invalid', `路径里的轴线 id ${describeValue(id)} 不是正整数。`, 'id'),
    ])
  }
  if (!isRecord(payload)) {
    return fail([issue('axis-patch-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const existing = axesOf(document).find((axis) => axis.id === id)
  if (existing === undefined) {
    return fail(
      [
        issue(
          'axis-not-found',
          `轴线 id ${id} 不在当前文档中，可能已被删除；请先 GET /api/struct/axes 取最新 id。`,
          'id',
        ),
      ],
      404,
    )
  }

  const hasName = payload['name'] !== undefined
  const hasCurve = payload['curve'] !== undefined
  const hasVisible = payload['visible'] !== undefined
  if (!hasName && !hasCurve && !hasVisible) {
    return fail(
      [
        issue(
          'axis-patch-empty',
          '修改轴线至少需要给出 name / curve / visible 之一；没有要改的字段不占撤销步。',
          'body',
        ),
      ],
      422,
    )
  }
  const unknownFields = Object.keys(payload).filter(
    (key) => key !== 'name' && key !== 'curve' && key !== 'visible',
  )
  if (unknownFields.length > 0) {
    return fail(
      [
        issue(
          'axis-patch-unknown-field',
          `请求体含不认识的字段 ${unknownFields.map((key) => JSON.stringify(key)).join('、')}；` +
            '修改轴线只接受 name / curve / visible。',
          unknownFields[0] ?? 'body',
        ),
      ],
      422,
    )
  }

  const issues: StructAxesIssue[] = []
  if (hasName && typeof payload['name'] !== 'string') {
    issues.push(
      issue(
        'axis-name-invalid',
        `name 存在但不是字符串（实际 ${describeValue(payload['name'])}）；name 只用于显示与溯源。`,
        'name',
      ),
    )
  }
  if (hasVisible && typeof payload['visible'] !== 'boolean') {
    issues.push(
      issue(
        'axis-visible-invalid',
        `visible 存在但不是布尔值（实际 ${describeValue(payload['visible'])}）；visible 只影响显示。`,
        'visible',
      ),
    )
  }
  if (hasCurve) {
    for (const problem of validateAxes(
      [{ id, curve: payload['curve'] as GeoCurveShape }],
      undefined,
    )) {
      if (problem.code !== 'axis-curve-unsupported' && problem.code !== 'axis-curve-invalid') {
        continue
      }
      issues.push(issue(problem.code, `curve 不合法：${problem.message}`, 'curve'))
    }
  }
  if (issues.length > 0) return fail(issues, 422)

  let updated: StructAxis | undefined
  try {
    service.edit((store) => {
      updated = store.updateAxis(id, {
        ...(hasName ? { name: payload['name'] as string } : {}),
        ...(hasCurve ? { curve: payload['curve'] as GeoCurveShape } : {}),
        ...(hasVisible ? { visible: payload['visible'] as boolean } : {}),
      })
    })
  } catch (error) {
    return fail([issue('axis-write-failed', messageOf(error), 'axis')], 422)
  }
  if (updated === undefined) {
    return fail([issue('axis-write-failed', '写入没有返回轴线对象。', 'axis')], 422)
  }

  const after = currentDocument(service)
  return {
    ok: true,
    axis: updated,
    issues: after.ok ? axisIssuesOf(after.document) : [],
  }
}

/**
 * `DELETE /api/struct/axes/:id`：删一条（一条 undo，**不级联**构件 / 结点）。
 *
 * 轴线不是构件的几何来源（ADR-0070 §5），删除只动 `axes` 集合；
 * `nextAxisId` 不回退（已删除的编号不复用）。
 */
export function axesRemoveRequest(
  service: StructEditService,
  id: number,
): StructAxesRemoveResult | StructAxesFailure {
  if (!Number.isInteger(id) || id <= 0) {
    return fail([
      issue('axis-id-invalid', `路径里的轴线 id ${describeValue(id)} 不是正整数。`, 'id'),
    ])
  }
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const existing = axesOf(current.document).find((axis) => axis.id === id)
  if (existing === undefined) {
    return fail(
      [
        issue(
          'axis-not-found',
          `轴线 id ${id} 不在当前文档中，可能已被删除；请先 GET /api/struct/axes 取最新 id。`,
          'id',
        ),
      ],
      404,
    )
  }
  try {
    service.edit((store) => {
      store.removeAxis(id)
    })
  } catch (error) {
    return fail([issue('axis-write-failed', messageOf(error), 'id')], 422)
  }
  const after = currentDocument(service)
  if (!after.ok) {
    return {
      ok: true,
      removedId: id,
      axes: [],
      nextAxisId: nextAxisIdOf(current.document),
      issues: [
        issue(
          'document-readback-failed',
          `轴线已删除，但读回文档失败：${after.result.issues.map((item) => item.message).join('；')}`,
          'document',
          'warning',
        ),
      ],
    }
  }
  return {
    ok: true,
    removedId: id,
    axes: [...axesOf(after.document)],
    nextAxisId: nextAxisIdOf(after.document),
    issues: axisIssuesOf(after.document),
  }
}
