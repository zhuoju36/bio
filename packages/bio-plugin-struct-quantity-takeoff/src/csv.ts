/**
 * 工程量统计 CSV 导出（ADR-0105）。
 *
 * 与仓库现有导出同一口径：UTF-8 BOM、CRLF 行尾、RFC 4180 转义、数值保留
 * 12 位有效数字、NaN/Infinity 留空。HTTP、界面下载与 AI 导出共用这份文本，
 * 不允许各自拼表。
 */
import type { QuantityTakeoffResult, QuantityTakeoffSummaryRow } from './quantity.ts'
import { describeQuantityTakeoffFilters } from './quantity.ts'

export type QuantityTakeoffCsvView = 'summary' | 'details'

const PRECISION = 12
const BOM = '\uFEFF'

export function formatQuantityTakeoffNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  const rounded = Number(value.toPrecision(PRECISION))
  if (Object.is(rounded, -0)) return '0'
  return String(rounded)
}

export function quantityCsvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return formatQuantityTakeoffNumber(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const raw = typeof value === 'string' ? value : String(value)
  if (raw === '') return ''
  const text = /^[\t\r\n]*[=+\-@]/.test(raw) ? `'${raw}` : raw
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function csvRow(values: readonly unknown[]): string {
  return values.map(quantityCsvCell).join(',')
}

function csvSection(title: string, header: readonly unknown[], rows: readonly (readonly unknown[])[]): string {
  return [`# ${title}`, csvRow(header), ...rows.map(csvRow)].join('\r\n')
}

function csvFile(sections: readonly string[]): string {
  return `${BOM}${sections.join('\r\n\r\n')}\r\n`
}

export const QUANTITY_TAKEOFF_SUMMARY_HEADER = [
  '组ID',
  '组名称',
  '构件数',
  '外表面积(m²)',
  '内表面积(m²)',
  '表面积是否完整',
  '体积(m³)',
  '重量(kN)',
  '质量(t)',
  '重量/质量是否可用',
] as const

export const QUANTITY_TAKEOFF_TOTALS_HEADER = [
  '构件数',
  '外表面积(m²)',
  '内表面积(m²)',
  '表面积是否完整',
  '体积(m³)',
  '重量(kN)',
  '质量(t)',
  '重量/质量是否可用',
] as const

export const QUANTITY_TAKEOFF_DETAIL_HEADER = [
  '构件ID',
  '构件名称',
  '构件种类',
  '截面ID',
  '截面IDs',
  '截面名称',
  '材料IDs',
  '材料名称',
  '长度(m)',
  '外表面积(m²)',
  '内表面积(m²)',
  '表面积是否可用',
  '体积(m³)',
  '重量(kN)',
  '质量(t)',
  '质量是否可用',
  '组ID',
  '组名称',
] as const

function summaryRowValues(row: QuantityTakeoffSummaryRow): readonly unknown[] {
  return [
    row.groupId ?? '',
    row.groupName,
    row.memberCount,
    row.outerSurfaceArea,
    row.innerSurfaceArea,
    row.surfaceAreaAvailable,
    row.volume,
    row.weight,
    row.mass,
    row.massAvailable,
  ]
}

/** 生成 CSV 文本（含 BOM 与末尾 CRLF）。 */
export function quantityTakeoffCsv(
  result: QuantityTakeoffResult,
  view: QuantityTakeoffCsvView,
): string {
  const { meta } = result
  const metaRows: readonly (readonly unknown[])[] = [
    ['视图', view === 'summary' ? '按组汇总' : '按构件明细'],
    ['文档名称', meta.documentName],
    ['文档 GUID', meta.documentGuid],
    ['文档 revision', meta.revision === null ? '不可用' : meta.revision],
    ['文档 hash', meta.documentHash],
    ['生成时间', meta.generatedAt],
    ['单位', '长度 m；面积 m²；体积 m³；重量 kN；质量 t；重度 kN/m³'],
    ['重量换算', meta.units.weightFormula],
    ['质量换算', meta.units.massFormula],
    ['过滤条件', describeQuantityTakeoffFilters(meta.filters)],
    ['纳入口径', meta.scope.included.join('；')],
    ['排除口径', meta.scope.excluded.join('；')],
    ['范围说明', meta.scope.notes.join('；')],
    ['表面积不可用构件数', meta.counts.surfaceUnavailableMembers],
    ['未统计 / 警告项', meta.counts.skipped],
  ]
  const sections: string[] = [csvSection('元数据', ['项', '值'], metaRows)]
  if (view === 'summary') {
    sections.push(
      csvSection(
        '当前范围合计',
        QUANTITY_TAKEOFF_TOTALS_HEADER,
        [
          [
            result.totals.memberCount,
            result.totals.outerSurfaceArea,
            result.totals.innerSurfaceArea,
            result.totals.surfaceAreaAvailable,
            result.totals.volume,
            result.totals.weight,
            result.totals.mass,
            result.totals.massAvailable,
          ],
        ],
      ),
    )
    sections.push(
      csvSection('按组汇总', QUANTITY_TAKEOFF_SUMMARY_HEADER, result.summary.map(summaryRowValues)),
    )
  } else {
    sections.push(
      csvSection(
        '按构件明细',
        QUANTITY_TAKEOFF_DETAIL_HEADER,
        result.details.map((row) => [
          row.memberId,
          row.memberName,
          row.memberKind,
          row.sectionId,
          row.sectionIds.join(','),
          row.sectionName,
          row.materialIds.join(','),
          row.materialNames.join(' / '),
          row.length,
          row.outerSurfaceArea,
          row.innerSurfaceArea,
          row.surfaceAreaAvailable,
          row.volume,
          row.weight,
          row.mass,
          row.massAvailable,
          row.groupIds.join(','),
          row.groupNames.join(' / '),
        ]),
      ),
    )
  }
  return csvFile(sections)
}

/** CSV 下载 / 默认文件名（稳定 ASCII，避免 Content-Disposition 编码歧义）。 */
export function quantityTakeoffCsvFileName(view: QuantityTakeoffCsvView): string {
  return view === 'summary' ? 'quantity-takeoff-summary.csv' : 'quantity-takeoff-details.csv'
}
