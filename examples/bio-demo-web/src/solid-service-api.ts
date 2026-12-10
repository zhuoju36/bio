/**
 * `/api/solid/*` 的服务层（纯函数，可单测；不碰 request/response）。
 *
 * ## 为什么从 `server.ts` 抽出来
 *
 * 这层只做两件 HTTP 边界必须做的事：base64 解码与请求体上限；字段级校验交给
 * 内核（它才知道 box 要 3 个正尺寸、cone 的第二半径可以为 0）。把这些规则
 * 留在 `server.ts` 的巨型分发里，换后端（wasm / native / geom）时只能靠整机
 * HTTP 验收，无法在单测里对拍体积。抽出来之后，`handleSolidOperation(kernel,
 * operation, body)` 对任意 {@link SolidKernel} 实现都成立——P316 的第四运行时
 * `geom` 用同一套测试验证"服务层返回的体积正确"。
 *
 * ## 契约
 *
 * 成功返回 `{ ok: true, ... }`（HTTP 层原样回 200）；失败**抛出**契约错误，
 * 由 HTTP 层按 `httpStatusOf` 映射 4xx/5xx（与既有行为一致）。这里不 catch，
 * 避免把"参数错误"和"内核失败"混成同一种返回。
 */

import {
  SOLID_MAX_IMPORT_BYTES,
  base64LengthWithin,
  decodeBase64,
  encodeBase64,
  solidError,
} from '@building-in-one/bio-solid'
import type {
  BodyId,
  BooleanOp,
  CreateBodySpec,
  ImportFormat,
  IoFormat,
  MassProperties,
  SolidKernel,
  SolidQuery,
  SolidRay,
  TessellationOptions,
  TransformSpec,
} from '@building-in-one/bio-solid'

import { checkCapability } from './solid-capability-api.ts'
import { meshToJson } from './geo-shape-api.ts'

/**
 * 质量属性的 HTTP 形态。
 *
 * 契约里叫 `bounds`（与 `bio-solid` 的 `MassProperties` 一致）；并行开发的
 * `bio-plugin-cad3d` 最初按 `bbox` 命名，这里两者都给，避免客户端字段假设
 * 不同而拿不到包围盒。两键同值，后续可只保留一个。
 */
export function massToJson(mass: MassProperties): MassProperties & { bbox: MassProperties['bounds'] } {
  return { ...mass, bbox: mass.bounds }
}

/**
 * `/api/solid/*` 的 operation 分发。
 *
 * `operation` 是路径最后一段（create / boolean / …）。未知操作以
 * `solid-invalid-parameter` 拒绝，消息里列出可选值（与既有行为一致）。
 */
export async function handleSolidOperation(
  kernel: SolidKernel,
  operation: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  switch (operation) {
    case 'create': {
      // payload 原样交给内核校验；这里的断言只用于穿过 TypeScript 的静态类型。
      const spec = {
        kind: body.kind,
        size: body.size,
        ...(body.position === undefined ? {} : { position: body.position }),
      } as unknown as CreateBodySpec
      const result = await kernel.create(spec)
      return { ok: true, ...result, mass: massToJson(result.mass) }
    }
    case 'boolean': {
      const result = await kernel.boolean(
        body.op as BooleanOp,
        body.a as BodyId,
        body.b as BodyId,
      )
      return { ok: true, ...result, mass: massToJson(result.mass) }
    }
    case 'transform': {
      const result = await kernel.transform(body as unknown as TransformSpec)
      return { ok: true, ...result, mass: massToJson(result.mass) }
    }
    case 'tessellate': {
      const options: TessellationOptions = {
        ...(body.chord === undefined ? {} : { chord: body.chord as number }),
        ...(body.angle === undefined ? {} : { angle: body.angle as number }),
        ...(body.lod === undefined ? {} : { lod: body.lod as NonNullable<TessellationOptions['lod']> }),
      }
      const result = await kernel.tessellate(
        body.bodyId as BodyId,
        Object.keys(options).length === 0 ? undefined : options,
      )
      return { ok: true, ...result, mesh: meshToJson(result.mesh) }
    }
    case 'query': {
      const kind = body.kind
      if (kind !== 'mass' && kind !== 'bbox' && kind !== 'valid' && kind !== 'ray') {
        throw solidError(
          'solid-invalid-parameter',
          `未知查询 kind：${String(kind)}（可选 mass / bbox / valid / ray）`,
          'kind',
        )
      }
      const query: SolidQuery =
        kind === 'mass'
          ? { kind: 'mass', ...(body.withInertia === true ? { withInertia: true } : {}) }
          : kind === 'bbox'
            ? { kind: 'bbox' }
            : kind === 'valid'
              ? { kind: 'valid' }
              : { kind: 'ray', ray: body.ray as SolidRay }
      const result = await kernel.query(body.bodyId as BodyId, query)
      return result.kind === 'mass'
        ? { ok: true, ...result, mass: massToJson(result.mass) }
        : { ok: true, ...result }
    }
    case 'import': {
      const format = body.format
      if (format !== 'step' && format !== 'iges' && format !== 'brep') {
        throw solidError(
          'solid-unsupported-format',
          `不支持的导入格式：${String(format)}（本期 STEP / IGES / BREP；STL 只导出）`,
          'format',
        )
      }
      const dataBase64 = body.dataBase64
      if (typeof dataBase64 !== 'string') {
        throw solidError('solid-invalid-parameter', '缺少 dataBase64', 'dataBase64')
      }
      if (!base64LengthWithin(dataBase64.length, SOLID_MAX_IMPORT_BYTES)) {
        throw solidError(
          'solid-too-large',
          `导入数据超过 ${(SOLID_MAX_IMPORT_BYTES / 1024 / 1024).toFixed(0)} MB 原始字节上限。`,
          'dataBase64',
        )
      }
      const bytes = decodeBase64(dataBase64)
      const result = await kernel.import(format as ImportFormat, bytes)
      return { ok: true, ...result, mass: massToJson(result.mass) }
    }
    case 'export': {
      const format = body.format
      if (format !== 'step' && format !== 'iges' && format !== 'stl' && format !== 'brep') {
        throw solidError(
          'solid-invalid-parameter',
          `未知导出格式：${String(format)}（可选 step / iges / stl / brep）`,
          'format',
        )
      }
      const result = await kernel.export(body.bodyId as BodyId, format as IoFormat)
      return {
        ok: true,
        dataBase64: encodeBase64(result.bytes),
        filename: result.filename,
        format,
        bytes: result.bytes.length,
      }
    }
    case 'dispose': {
      const bodyId = body.bodyId
      if (typeof bodyId !== 'string' || bodyId.length === 0) {
        throw solidError('solid-invalid-parameter', '缺少 bodyId', 'bodyId')
      }
      const disposed = await kernel.dispose(bodyId)
      if (!disposed) {
        throw solidError('solid-body-not-found', `body 不存在或已 dispose：${bodyId}`, 'bodyId')
      }
      return { ok: true }
    }
    /*
     * 能力预检（K1）：`{feature}` → 200 或 503 `geometry-native-required`。
     *
     * 放在 `/api/solid/*` 的 operation 分发里（而不是另开路由）：它和
     * status 一样只读能力表、不碰 worker，客户端可在发几何请求前统一预检。
     * 能力表是**同步可读**的，所以后端换成 geom / native 后这条路径不用改。
     */
    case 'capability': {
      const checked = checkCapability(kernel.capabilities, body)
      if (!checked.ok) throw checked.error
      return { ok: true, backend: checked.backend, feature: checked.feature }
    }
    default:
      throw solidError(
        'solid-invalid-parameter',
        `未知的 solid 操作：${operation}（可选 create / boolean / transform / tessellate / query / import / export / dispose / capability）`,
        'operation',
      )
  }
}
