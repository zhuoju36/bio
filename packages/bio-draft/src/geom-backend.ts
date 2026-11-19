import { createRequire } from 'node:module'
import { isAbsolute, resolve } from 'node:path'

import type {
  DraftBreakResult,
  DraftGeomBackend,
  DraftGeometryEntity,
  DraftIntersectionResult,
  DraftPoint,
  DraftSplitResult,
} from './types.ts'

/** `draft-geom` wasm 模块的结构化类型（只声明用到的那部分）。 */
export interface DraftGeomModule {
  /** 批量求交，返回约定的 JSON。 */
  intersections(json: string): string
  /** 按点批量切分，返回约定的 JSON。 */
  split_at_points(json: string): string
  /** 批量修剪（剪掉两端伸出边界的部分）。 */
  trim_outer(json: string): string
  /** 批量延伸（两端延伸到最近的边界）。 */
  extend_ends(json: string): string
  /** 求交并切分（一次调用）。 */
  break_at_intersections(json: string): string
  /** 求交并切分（列式二进制进出）。 */
  break_at_intersections_bytes(bytes: Uint8Array): Uint8Array
  /** 建立场景（parcel 图元）。 */
  scene_create(bytes: Uint8Array): number
  scene_drop(handle: number): boolean
  scene_break_at_intersections(handle: number): Uint8Array
  scene_trim_outer(handle: number, targetIds: Uint32Array, boundaryIds: Uint32Array): Uint8Array
  scene_extend_ends(handle: number, targetIds: Uint32Array, boundaryIds: Uint32Array): Uint8Array
  /** 内核版本。 */
  version(): string
}

/**
 * 从文件路径加载 `draft-geom` 的 **Node 目标** wasm 产物。
 *
 * 与 `createDraftNodeBackend` 同一模式：平台不硬编码对 Rust 仓库的
 * npm 依赖，由调用方给出路径；也没有包名依赖可以产生版本漂移。
 *
 * > 仅限 Node 环境。浏览器请用 `--target web` 的产物自行加载。
 */
export function createGeomNodeBackend(options: { readonly modulePath: string }): DraftGeomBackend {
  const path = isAbsolute(options.modulePath)
    ? options.modulePath
    : resolve(process.cwd(), options.modulePath)
  const require = createRequire(import.meta.url)

  let cached: DraftGeomModule | undefined
  const load = (): DraftGeomModule => {
    if (cached) return cached
    const loaded = require(path) as DraftGeomModule & { default?: DraftGeomModule }
    const candidate = loaded.default ?? loaded
    const expected = [
      'intersections',
      'split_at_points',
      'trim_outer',
      'extend_ends',
      'break_at_intersections',
      'break_at_intersections_bytes',
      'scene_create',
      'scene_drop',
      'scene_break_at_intersections',
      'scene_trim_outer',
      'scene_extend_ends',
    ] as const
    if (expected.some((name) => typeof candidate[name] !== 'function')) {
      throw new Error(
        `该模块不是 draft-geom 的 WASM 产物（缺少 ${expected.join(' / ')}）: ${path}`,
      )
    }
    cached = candidate
    return candidate
  }

  return {
    get name() {
      return 'draft-geom'
    },
    get version() {
      return load().version()
    },
    intersections(entities: readonly DraftGeometryEntity[]): DraftIntersectionResult {
      const json = JSON.stringify({ entities })
      return JSON.parse(load().intersections(json)) as DraftIntersectionResult
    },
    splitAtPoints(
      entities: readonly DraftGeometryEntity[],
      points: readonly DraftPoint[],
      tolerance = 1e-6,
    ): DraftSplitResult {
      // Rust 侧期望 [[x, y], ...]：契约用 {x, y}，跨边界时换成扁平对
      const json = JSON.stringify({
        entities,
        points: points.map((point) => [point.x, point.y]),
        tolerance,
      })
      return JSON.parse(load().split_at_points(json)) as DraftSplitResult
    },
    trimOuter(
      targets: readonly DraftGeometryEntity[],
      boundaries: readonly DraftGeometryEntity[],
    ): DraftSplitResult {
      const json = JSON.stringify({ targets, boundaries })
      return JSON.parse(load().trim_outer(json)) as DraftSplitResult
    },
    extendEnds(
      targets: readonly DraftGeometryEntity[],
      boundaries: readonly DraftGeometryEntity[],
    ): DraftSplitResult {
      const json = JSON.stringify({ targets, boundaries })
      return JSON.parse(load().extend_ends(json)) as DraftSplitResult
    },
    breakAtIntersections(entities: readonly DraftGeometryEntity[]): DraftBreakResult {
      const json = JSON.stringify({ entities })
      return JSON.parse(load().break_at_intersections(json)) as DraftBreakResult
    },
    breakAtIntersectionsBytes(parcel: Uint8Array): Uint8Array {
      return load().break_at_intersections_bytes(parcel)
    },
    createScene(parcel: Uint8Array): number {
      return load().scene_create(parcel)
    },
    dropScene(handle: number): boolean {
      return load().scene_drop(handle)
    },
    sceneBreakAtIntersections(handle: number): Uint8Array {
      return load().scene_break_at_intersections(handle)
    },
    sceneTrimOuter(
      handle: number,
      targetIds: readonly number[],
      boundaryIds: readonly number[],
    ): Uint8Array {
      return load().scene_trim_outer(handle, Uint32Array.from(targetIds), Uint32Array.from(boundaryIds))
    },
    sceneExtendEnds(
      handle: number,
      targetIds: readonly number[],
      boundaryIds: readonly number[],
    ): Uint8Array {
      return load().scene_extend_ends(handle, Uint32Array.from(targetIds), Uint32Array.from(boundaryIds))
    },
  }
}
