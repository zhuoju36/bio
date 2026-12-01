/**
 * `bio-sdf` 测试辅助：断言内核错误、量体积/面积、检查流形。
 *
 * 度量一律用 `@building-in-one/bio-mesh` 的纯函数（与生产下游同一套公式），避免测试
 * 自己重写体积/边计数后"测试通过但产品算错"。
 */

import assert from 'node:assert/strict'

import { computeVolume, countBoundaryEdges, countNonManifoldEdges } from '@building-in-one/bio-mesh'
import type { MeshData } from '@building-in-one/bio-mesh'

import { isSdfKernelError } from './types.ts'
import type {
  SdfBounds,
  SdfErrorCode,
  SdfKernelError,
  SdfNode,
} from './types.ts'

/** 单位球（r = 1）。 */
export const SPHERE: SdfNode = { op: 'sphere', r: 1 }

/** 2×2×2 盒。 */
export const BOX: SdfNode = { op: 'box', size: [2, 2, 2] }

/** `[-1,1]³`，与球的精确包围盒相同。 */
export const UNIT_BOUNDS: SdfBounds = {
  min: [-1, -1, -1],
  max: [1, 1, 1],
}

/** 每个轴外扩 `padding` 的包围盒。 */
export function boxBounds(half: number, padding = 0): SdfBounds {
  const extent = half + padding
  return {
    min: [-extent, -extent, -extent],
    max: [extent, extent, extent],
  }
}

/** 等宽非均匀包围盒（用于非均匀 scale 的用例）。 */
export function nonUniformBounds(
  x: number,
  y: number,
  z: number,
  padding = 0,
): SdfBounds {
  return {
    min: [-x - padding, -y - padding, -z - padding],
    max: [x + padding, y + padding, z + padding],
  }
}

/** 浮点近似断言；`label` 便于在批量用例里定位。 */
export function close(
  actual: number,
  expected: number,
  tolerance = 1e-6,
  label = '值',
): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}：期望 ${expected} ± ${tolerance}，实际 ${actual}`,
  )
}

/** 断言 Promise 以指定错误码拒绝，并返回结构化错误。 */
export async function expectSdfError(
  code: SdfErrorCode,
  run: () => Promise<unknown>,
): Promise<SdfKernelError> {
  try {
    await run()
  } catch (error) {
    assert.ok(isSdfKernelError(error), `期望 SdfKernelError，实际 ${String(error)}`)
    assert.equal(error.code, code, `${error.code} ≠ ${code}（${error.message}）`)
    return error
  }
  assert.fail(`期望拒绝 ${code}，实际成功`)
}

/** 网格体积（有符号体积绝对值由 bio-mesh 处理）。 */
export function volumeOf(mesh: MeshData): number {
  return computeVolume(mesh)
}

/** 断言闭合流形：边界边 0、非流形边 0。 */
export function assertWatertight(mesh: MeshData, label = '网格'): void {
  assert.equal(countBoundaryEdges(mesh), 0, `${label}：存在边界边（网格不封闭）`)
  assert.equal(countNonManifoldEdges(mesh), 0, `${label}：存在非流形边`)
}

/** 生成 `depth` 层 `translate` 包裹的链（根节点深度 0，叶子深度 = depth）。 */
export function deepChain(depth: number, leaf: SdfNode = SPHERE): SdfNode {
  let node: SdfNode = leaf
  for (let index = 0; index < depth; index += 1) {
    node = { op: 'translate', by: [0, 0, 0], child: node }
  }
  return node
}

/** 生成 `count` 个球子节点的并集（总节点数 = count + 1）。 */
export function wideUnion(count: number): SdfNode {
  const children: SdfNode[] = []
  for (let index = 0; index < count; index += 1) children.push({ op: 'sphere', r: 1 })
  return { op: 'union', children }
}
