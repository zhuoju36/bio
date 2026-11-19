/**
 * 演示用的设置服务。
 *
 * 闭环就在这个文件里体现：
 *
 * ```
 * 设置页改「梁截面」→ 用户层落盘 → 提取构件读当前有效值 → 3D 模型变
 * ```
 *
 * 设置来源是**插件声明的 `Config` schema**（ADR-0013），
 * 界面由 `renderConfigForm` 从 `describe()` 派生——插件不写界面代码。
 */
import { defineConfig } from '@zhuoju36/bio-core'
import { createFileStore, createSettingsService } from '@zhuoju36/bio-settings'
import type { SettingsService } from '@zhuoju36/bio-settings'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 图纸（CAD 基础专业）的设置。 */
export const CAD_SETTINGS = defineConfig({
  label: '图纸',
  description: '2D 图纸编辑器的行为。改动即时生效，不需重启。',
  fields: {
    inkLayer: {
      kind: 'string',
      label: '绘图层',
      default: '梁',
      volatile: true,
      description: '画线工具把新图元放进这个图层',
    },
    filletRadius: {
      kind: 'number',
      label: '圆角半径',
      default: 200,
      min: 0,
      max: 10000,
      step: 10,
      volatile: true,
      description: '「圆角」工具的半径；0 = 只把两条线收到角点',
    },
    chamferDistance: {
      kind: 'number',
      label: '倒角距离',
      default: 200,
      min: 0,
      max: 10000,
      step: 10,
      volatile: true,
      description: '「倒角」工具每条边退让的距离',
    },
    arrayRows: {
      kind: 'number',
      label: '阵列行数',
      default: 2,
      min: 1,
      max: 50,
      step: 1,
      volatile: true,
      description: '「阵列」工具的行数（含原对象）',
    },
    arrayCols: {
      kind: 'number',
      label: '阵列列数',
      default: 2,
      min: 1,
      max: 50,
      step: 1,
      volatile: true,
      description: '「阵列」工具的列数（含原对象）',
    },
    arrayStepX: {
      kind: 'number',
      label: '阵列列距',
      default: 3000,
      min: 0,
      max: 100000,
      step: 100,
      volatile: true,
      description: '图纸单位；列与列之间沿 x 的间距',
    },
    arrayStepY: {
      kind: 'number',
      label: '阵列行距',
      default: 3000,
      min: 0,
      max: 100000,
      step: 100,
      volatile: true,
      description: '图纸单位；行与行之间沿 y 的间距',
    },
    scaleFactor: {
      kind: 'number',
      label: '缩放比例',
      default: 2,
      min: 0.01,
      max: 1000,
      step: 0.1,
      volatile: true,
      description: '「缩放」工具的比例（必须为正；1 = 不变）',
    },
    divideSegments: {
      kind: 'number',
      label: '定数等分段数',
      default: 3,
      min: 2,
      max: 100,
      step: 1,
      volatile: true,
      description: '「定数等分」把图元分成几段（放 N-1 个点；圆放 N 个点）',
    },
    measureDistance: {
      kind: 'number',
      label: '定距等分距离',
      default: 1000,
      min: 1,
      max: 100000,
      step: 50,
      volatile: true,
      description: '图纸单位；「定距等分」每隔这么长放一个点',
    },
  },
})

/** 结构提取（工程专业）的设置。 */
export const EXTRACT_SETTINGS = defineConfig({
  label: '结构提取',
  description: '从图纸提取梁柱的规则。这些是结构专业的判断，平台不知道。',
  fields: {
    beamSection: {
      kind: 'string',
      label: '梁截面',
      default: '300x600',
      pattern: '^\\d+[x×]\\d+$',
      volatile: true,
      description: '格式「宽x高」，单位毫米',
    },
    columnSection: {
      kind: 'string',
      label: '柱截面',
      default: '400x400',
      pattern: '^\\d+[x×]\\d+$',
      volatile: true,
    },
    beamZ: {
      kind: 'number',
      label: '梁标高（m）',
      default: 4,
      min: 0,
      max: 20,
      step: 0.5,
      volatile: true,
    },
    columnBaseZ: { kind: 'number', label: '柱底标高（m）', default: 0, min: -10, max: 10, step: 0.5 },
    columnHeight: { kind: 'number', label: '柱高（m）', default: 4, min: 1, max: 30, step: 0.5 },
    material: {
      kind: 'select',
      label: '材料',
      default: 'C30',
      values: ['C30', 'C35', 'C40', 'C45'],
    },
    includeGridAsBeams: {
      kind: 'boolean',
      label: '把轴网也算作梁',
      default: false,
      volatile: true,
      description: '打开后轴网图层上的线也会变成梁构件——用来验证设置真的影响提取结果',
    },
  },
})

/** 演示用的数据目录（ADR-0012 §七：设置是实例数据，不在仓库里）。 */
export const DATA_DIR = process.env['BIO_DATA_DIR'] ?? join(homedir(), '.bio')

/** 创建演示的设置服务。 */
export function createDemoSettings(): SettingsService {
  return createSettingsService({
    source: {
      entries: () => [
        { ns: 'bio-cad', schema: CAD_SETTINGS },
        {
          ns: 'bio-struct-from-draft',
          schema: EXTRACT_SETTINGS,
          // profile 基线：演示里不给覆盖，全部用默认值
        },
      ],
    },
    store: createFileStore(DATA_DIR),
    // 提取逻辑每次请求都读当前有效值，因此这里不需要额外通知
    apply: async () => {},
  })
}

/** 提取用的规则，从设置的有效值换算。 */
export function extractionRulesFrom(values: Record<string, unknown>): {
  beams: { layer: RegExp; z: number; section: string; material: string }
  columns: { layer: RegExp; baseZ: number; height: number; section: string; material: string }
  extraBeamLayer: RegExp | null
} {
  return {
    beams: {
      layer: /梁/,
      z: Number(values['beamZ'] ?? 4),
      section: String(values['beamSection'] ?? '300x600'),
      material: String(values['material'] ?? 'C30'),
    },
    columns: {
      layer: /柱/,
      baseZ: Number(values['columnBaseZ'] ?? 0),
      height: Number(values['columnHeight'] ?? 4),
      section: String(values['columnSection'] ?? '400x400'),
      material: String(values['material'] ?? 'C30'),
    },
    extraBeamLayer: values['includeGridAsBeams'] === true ? /轴网/ : null,
  }
}
