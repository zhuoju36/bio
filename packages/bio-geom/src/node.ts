/**
 * `@building-in-one/bio-geom/node` —— Node 专属出口：`geom-sidecar` 发现与
 * 批量三角化（spawn 进程、文件系统、PATH）。
 *
 * 主入口（`.`）保持零依赖、浏览器可 import；需要真三角化求值的服务端从这里
 * 导入。用法：
 *
 * ```ts
 * import { runGeomTessellate } from '@building-in-one/bio-geom/node'
 * const { results, stats } = await runGeomTessellate(breps, { maxTriangles: 200_000 })
 * ```
 */

export {
  GEOM_SIDECAR_BINARY_NAME,
  GEOM_SIDECAR_BIN_ENV,
  GEOM_SIDECAR_ERROR_CODES,
  GEOM_SIDECAR_INSTALL_STEPS,
  GeomSidecarError,
  formatGeomSidecarFailure,
  geomSidecarCandidates,
  planGeomSidecarResolution,
  resolveGeomSidecarBin,
  runGeomTessellate,
} from './sidecar.ts'
export type {
  GeomSidecarCandidate,
  GeomSidecarCandidateSpec,
  GeomSidecarErrorCode,
  GeomSidecarResolution,
  GeomSidecarStats,
  GeomTessellateRunResult,
  RunGeomTessellateOptions,
} from './sidecar.ts'

/**
 * 显示网格磁盘缓存（M3）：`brepMeshCacheKey` 为键，LRU 容量上限，坏条目删除。
 *
 * ```ts
 * import { createBrepMeshDiskCache, defaultBrepMeshCacheDir } from '@building-in-one/bio-geom/node'
 * const cache = createBrepMeshDiskCache({ dir: defaultBrepMeshCacheDir() })
 * await cache.set(key, mesh, { tier: 'coarse' })
 * ```
 */
export {
  BREP_MESH_CACHE_FORMAT_VERSION,
  BREP_MESH_CACHE_HEADER_BYTES,
  BREP_MESH_CACHE_MAGIC,
  BREP_MESH_CACHE_SUFFIX,
  DEFAULT_BREP_MESH_CACHE_MAX_BYTES,
  DEFAULT_BREP_MESH_CACHE_MAX_ENTRIES,
  DEFAULT_BREP_MESH_CACHE_MEMORY_BYTES,
  brepMeshCacheFilePath,
  createBrepMeshDiskCache,
  defaultBrepMeshCacheDir,
  resolveBrepMeshCacheMaxBytes,
} from './mesh-cache.ts'
export type {
  BrepMeshCacheEntryMeta,
  BrepMeshCacheOptions,
  BrepMeshCacheStats,
  BrepMeshDiskCache,
} from './mesh-cache.ts'
