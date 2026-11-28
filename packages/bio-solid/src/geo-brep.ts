/**
 * B-rep 编辑操作的解析与校验（纯函数，零依赖）。
 *
 * 与 `geo-shape.ts` / `geo-surface.ts` 同一口径：worker 收到的是跨线程的
 * `unknown`，结构非法（缺 kind / bodyId、非正半径/距离/厚度、faceIds 不是
 * 非负整数、section 两边同一个对象）必须在进 OCCT 之前判掉，映射成
 * `solid-invalid-parameter`（HTTP 400）并带精确 `field`。
 *
 * 刻意**不**在这里判几何可行性（圆角半径是否大于构件、抽壳厚度是否穿透）：
 * 这些只有拿到 B-Rep 才能知道，失败时是 `solid-operation-failed`（422），
 * 不能把"内核做不了"错报成"用户参数非法"。
 *
 * 按 AGENTS §3.3：面对畸形输入只返回错误，绝不抛异常。
 */

import { solidError } from './errors.ts'
import { isFiniteNumber } from './geometry.ts'
import type { GeoBrepOp, SolidKernelError } from './types.ts'

/** `GeoBrepOp.kind` 的取值（错误信息与解析共用）。 */
export const GEO_BREP_KINDS = [
  'fillet',
  'chamfer',
  'shell',
  'offset',
  'thicken',
  'section',
] as const

/** 解析结果：成功给出规范化后的操作，失败给出契约错误。 */
export type GeoBrepOpParseResult =
  | { readonly ok: true; readonly spec: GeoBrepOp }
  | { readonly ok: false; readonly error: SolidKernelError }

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SolidKernelError }

function invalid<T>(message: string, field: string): Parsed<T> {
  return { ok: false, error: solidError('solid-invalid-parameter', message, field) }
}

function fail(error: SolidKernelError): { readonly ok: false; readonly error: SolidKernelError } {
  return { ok: false, error }
}

/**
 * 会话对象 id：非空字符串。
 *
 * 不在这里查存在性——存在性属于内核状态，解析器是纯函数；worker 查不到时
 * 报 `solid-body-not-found`（404）。空白串是明显的调用方 bug，直接 400。
 */
function parseId(value: unknown, field: string): Parsed<string> {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return invalid(`${field} 必须是非空字符串`, field)
  }
  return { ok: true, value }
}

/** 非正数字段：半径 / 距离 / 厚度共用。 */
function parsePositive(value: unknown, field: string, what: string): Parsed<number> {
  if (!isFiniteNumber(value)) return invalid(`${field} 必须是有限数`, field)
  if (value <= 0) return invalid(`${what}必须大于 0（当前 ${value}）`, field)
  return { ok: true, value }
}

/**
 * 开口面编号：非负整数、不允许重复。
 *
 * 重复编号没有几何意义（同一面加进闭合面列表两次会让 OCCT 列表去重/行为
 * 不确定），按参数错误拒掉，避免"看起来成功但少开一个口"。
 */
function parseFaceIds(value: unknown): Parsed<number[]> {
  if (!Array.isArray(value)) {
    return invalid('shell.faceIds 必须是面序号数组', 'faceIds')
  }
  const faceIds: number[] = []
  const seen = new Set<number>()
  for (let index = 0; index < value.length; index += 1) {
    const current = value[index]
    if (!isFiniteNumber(current) || !Number.isInteger(current) || current < 0) {
      return invalid(
        `faceIds[${index}] 必须是非负整数（当前 ${String(current)}）`,
        `faceIds[${index}]`,
      )
    }
    if (seen.has(current)) {
      return invalid(`faceIds 不能重复（faceIds[${index}] = ${current}）`, `faceIds[${index}]`)
    }
    seen.add(current)
    faceIds.push(current)
  }
  return { ok: true, value: faceIds }
}

/**
 * 解析并校验一个未知值。
 *
 * 返回的操作只含白名单字段，可选字段只在调用方真的给了时才出现（与
 * `exactOptionalPropertyTypes` 的语义一致）。调用方可以直接送进 OCCT。
 */
export function parseGeoBrepOp(value: unknown): GeoBrepOpParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(solidError('solid-invalid-parameter', 'brep op 必须是对象且带 kind', 'spec'))
  }
  const record = value as Record<string, unknown>
  const kind = record.kind
  if (kind === 'fillet') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const radius = parsePositive(record.radius, 'radius', 'radius ')
    if (!radius.ok) return fail(radius.error)
    return { ok: true, spec: { kind: 'fillet', bodyId: bodyId.value, radius: radius.value } }
  }
  if (kind === 'chamfer') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const distance = parsePositive(record.distance, 'distance', 'distance ')
    if (!distance.ok) return fail(distance.error)
    return {
      ok: true,
      spec: { kind: 'chamfer', bodyId: bodyId.value, distance: distance.value },
    }
  }
  if (kind === 'shell') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const thickness = parsePositive(record.thickness, 'thickness', 'thickness ')
    if (!thickness.ok) return fail(thickness.error)
    if (record.faceIds === undefined) {
      return {
        ok: true,
        spec: { kind: 'shell', bodyId: bodyId.value, thickness: thickness.value },
      }
    }
    const faceIds = parseFaceIds(record.faceIds)
    if (!faceIds.ok) return fail(faceIds.error)
    return {
      ok: true,
      spec: {
        kind: 'shell',
        bodyId: bodyId.value,
        thickness: thickness.value,
        faceIds: faceIds.value,
      },
    }
  }
  if (kind === 'offset') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const distance = parsePositive(record.distance, 'distance', 'distance ')
    if (!distance.ok) return fail(distance.error)
    return { ok: true, spec: { kind: 'offset', bodyId: bodyId.value, distance: distance.value } }
  }
  if (kind === 'thicken') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const thickness = parsePositive(record.thickness, 'thickness', 'thickness ')
    if (!thickness.ok) return fail(thickness.error)
    return {
      ok: true,
      spec: { kind: 'thicken', bodyId: bodyId.value, thickness: thickness.value },
    }
  }
  if (kind === 'section') {
    const bodyId = parseId(record.bodyId, 'bodyId')
    if (!bodyId.ok) return fail(bodyId.error)
    const otherBodyId = parseId(record.otherBodyId, 'otherBodyId')
    if (!otherBodyId.ok) return fail(otherBodyId.error)
    if (otherBodyId.value === bodyId.value) {
      return fail(
        solidError(
          'solid-invalid-parameter',
          'section 的两个对象不能相同（自己和自己求交恒为空）',
          'otherBodyId',
        ),
      )
    }
    return {
      ok: true,
      spec: { kind: 'section', bodyId: bodyId.value, otherBodyId: otherBodyId.value },
    }
  }
  return fail(
    solidError(
      'solid-invalid-parameter',
      `未知的 brep op kind：${String(kind)}（可选 ${GEO_BREP_KINDS.join(' / ')}）`,
      'spec.kind',
    ),
  )
}
