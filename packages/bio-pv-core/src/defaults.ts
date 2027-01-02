import { PV_PROJECT_FORMAT_VERSION, type PvProject } from './types.ts'

export interface DefaultPvProjectOptions {
  readonly id?: string
  readonly name?: string
}

/**
 * M0 新建项目的示例：一块 14 m × 9 m 平屋面和一组 6 × 3 顺屋面组件。
 *
 * 默认值只服务最小可启动；它们不是规范默认值，也不包含任何气象或发电量
 * 假设。用户可以移动 / 调整它们，所有数值会经过 `parsePvProject` 校验。
 */
export function createDefaultPvProject(options: DefaultPvProjectOptions = {}): PvProject {
  return {
    formatVersion: PV_PROJECT_FORMAT_VERSION,
    id: options.id ?? 'pv-demo',
    name: options.name ?? '示例屋顶光伏',
    location: {
      lat: 31.2304,
      lng: 121.4737,
      trueNorthDeg: 0,
    },
    moduleSpecs: [
      {
        id: 'module-1',
        name: '示例组件 550 W',
        widthMm: 1134,
        heightMm: 2278,
        ratedPowerW: 550,
      },
    ],
    roofs: [
      {
        id: 'roof-1',
        name: '1# 厂房屋面',
        surfaces: [
          {
            id: 'surface-1',
            name: '平屋面',
            plane: {
              origin: [0, 0, 0],
              u: [1, 0, 0],
              v: [0, 1, 0],
            },
            outline: [
              [0, 0],
              [14000, 0],
              [14000, 9000],
              [0, 9000],
            ],
            holes: [],
          },
        ],
      },
    ],
    arrays: [
      {
        id: 'array-1',
        name: '屋面组件阵列',
        roofId: 'roof-1',
        surfaceId: 'surface-1',
        moduleSpecId: 'module-1',
        origin: [900, 700],
        columns: 6,
        rows: 3,
        orientation: 'portrait',
        columnGapMm: 30,
        rowGapMm: 500,
      },
    ],
  }
}
