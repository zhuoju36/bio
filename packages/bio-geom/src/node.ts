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
