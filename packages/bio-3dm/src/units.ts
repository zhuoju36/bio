/**
 * 3dm 模型单位 → 米。
 *
 * **为什么不直接把单位写进 `document.units`**：`ArchDocument.units` 的契约是
 * 字面量 `'m'`（文档层一律 SI，见 `packages/bio-geo/src/types.ts` 与 AGENTS
 * “文档层一律 SI”）。写 `mm`/`ft` 会直接违反文档契约与校验器。因此 3dm 里的
 * 非米单位在**导入时换算成米**，并把换算写进 warnings（不静默改数值）。
 *
 * 导出方向固定写 `Meters`：文档只有米，导出不需要猜目标单位。
 */

import type { RhinoModule } from './rhino.ts'

/** 一个 3dm 单位对应的米数，以及给用户看的单位名。 */
export interface UnitScale {
  /** 1 个 3dm 单位 = 多少米。 */
  readonly metersPerUnit: number
  /** 单位名（写 warning 用）。 */
  readonly label: string
  /** 是否是米（为 true 时不需要换算，也不产生 warning）。 */
  readonly isMeter: boolean
  /** 是否识别出了单位；false 时按米处理并告警。 */
  readonly recognized: boolean
}

const UNKNOWN_UNIT: UnitScale = {
  metersPerUnit: 1,
  label: '未知单位',
  isMeter: false,
  recognized: false,
}

/**
 * 读取 `File3dmSettings.modelUnitSystem` 并换算到米。
 *
 * rhino3dm 的 `UnitSystem` 是 enum 对象（不是数字），所以这里用**引用相等**
 * 判断；不要改成 `Number(unitSystem)`——那样所有单位都会变成同一个值。
 */
export function unitScaleOf(rhino: RhinoModule, unitSystem: unknown): UnitScale {
  const units = rhino.UnitSystem
  const table: ReadonlyArray<readonly [unknown, number, string]> = [
    [units.Meters, 1, 'm'],
    [units.Millimeters, 0.001, 'mm'],
    [units.Centimeters, 0.01, 'cm'],
    [units.Decimeters, 0.1, 'dm'],
    [units.Dekameters, 10, 'dam'],
    [units.Hectometers, 100, 'hm'],
    [units.Kilometers, 1000, 'km'],
    [units.Megameters, 1e6, 'Mm'],
    [units.Gigameters, 1e9, 'Gm'],
    [units.Microns, 1e-6, 'μm'],
    [units.Nanometers, 1e-9, 'nm'],
    [units.Angstroms, 1e-10, 'Å'],
    [units.Inches, 0.0254, 'in'],
    [units.Feet, 0.3048, 'ft'],
    [units.Yards, 0.9144, 'yd'],
    [units.Miles, 1609.344, 'mi'],
    [units.NauticalMiles, 1852, 'nmi'],
    [units.Microinches, 2.54e-8, 'μin'],
    [units.Mils, 2.54e-5, 'mil'],
    [units.PrinterPoints, 0.0254 / 72, 'pt'],
    [units.PrinterPicas, 0.0254 / 6, 'pica'],
    [units.AstronomicalUnits, 1.495978707e11, 'au'],
    [units.LightYears, 9.4607304725808e15, 'ly'],
    [units.Parsecs, 3.0856775814913673e16, 'pc'],
  ]
  for (const [candidate, metersPerUnit, label] of table) {
    if (unitSystem === candidate) {
      return { metersPerUnit, label, isMeter: metersPerUnit === 1, recognized: true }
    }
  }
  // None / Unset / CustomUnits：Rhino 允许“无单位”，但 ArchDocument 没有这一态，
  // 只能按米解释并明确告警，让调用方知道数值可能不是米。
  return UNKNOWN_UNIT
}
