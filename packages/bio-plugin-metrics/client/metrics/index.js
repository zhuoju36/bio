/**
 * `bio-plugin-metrics` 计算内核的入口（ADR-0067 M0）。
 *
 * M1 的 Ribbon/看板只 import 这一个入口；单测可以直接 import 具体模块，
 * 但公开 API 以这里为准。全部是纯函数，零 DOM / 零 three / 零 fetch。
 */

export {
  DEFAULT_SAMPLING_RESOLUTION,
  RECTILINEAR_METHOD,
  SAMPLING_METHOD,
  isRectilinear,
  polygonArea2d,
  polygonsOverlap,
  unionFootprints,
} from './footprint-union.js'

export {
  DEFAULT_REFERENCE_FLOOR_HEIGHT,
  MM2_PER_M2,
  UNSPECIFIED_USE_TYPE,
  computeBuildingAreas,
} from './floor-area.js'

export {
  AREA_UNIT,
  LENGTH_UNIT,
  SITE_STATUS_OK,
  SITE_STATUS_OVER,
  SITE_STATUS_UNBOUND,
  computeMetrics,
} from './metrics-engine.js'

export {
  MISSING_TEXT,
  formatArea,
  formatFar,
  formatHeight,
  formatPercent,
} from './format.js'
