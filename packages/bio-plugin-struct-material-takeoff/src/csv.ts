/**
 * 材料统计 CSV 导出（ADR-0086 §3 / 文件 I/O 契约）。
 *
 * 与现有结果 / 模型 CSV 同一约定：UTF-8 BOM、CRLF 行尾、RFC 4180 单元格转义、
 * 数值 `toPrecision(12)` 稳定格式、NaN/Infinity 留空。下载与落盘（`sink`）使用
 * 同一份文本/字节；HTTP 路由返回的就是这里的 UTF-8 字节。
 */
import type { MaterialTakeoffResult, MaterialTakeoffSummaryRow } from './takeoff.ts'
import { describeMaterialTakeoffFilters } from './takeoff.ts'

export type MaterialTakeoffCsvView = 'summary' | 'details'

const PRECISION = 12
const BOM = '\uFEFF'

/** 数学数值 → 稳定十进制文本；非有限值 → 空串（与现有导出同口径）。 */
export function formatTakeoffNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  const rounded = Number(value.toPrecision(PRECISION))
  if (Object.is(rounded, -0)) return '0'
  return String(rounded)
}

/** 单个 CSV 单元格（RFC 4180）。 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return formatTakeoffNumber(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const text = typeof value === 'string' ? value : String(value)
  if (text === '') return ''
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function csvRow(values: readonly unknown[]): string {
  return values.map(csvCell).join(',')
}

function csvSection(title: string, header: readonly unknown[], rows: readonly (readonly unknown[])[]): string {
  return [`# ${title}`, csvRow(header), ...rows.map(csvRow)].join('\r\n')
}

function csvFile(sections: readonly string[]): string {
  return `${BOM}${sections.join('\r\n\r\n')}\r\n`
}

export const MATERIAL_TAKEOFF_SUMMARY_HEADER = [
  '材料ID',
  '材料名称',
  '材料种类',
  '体积(m³)',
  '质量(t)',
  '质量是否可用',
  '重度(kN/m³)',
  '贡献构件数',
  '明细行数',
] as const

export const MATERIAL_TAKEOFF_DETAIL_HEADER = [
  '构件ID',
  '构件名称',
  '构件种类',
  '截面ID',
  '截面IDs',
  '截面名称',
  'part ID',
  'part 角色',
  '材料ID',
  '材料名称',
  '材料种类',
  '长度(m)',
  '面积(m²)',
  '体积(m³)',
  '质量(t)',
  '质量是否可用',
  '重度(kN/m³)',
  '组ID',
  '组名称',
] as const

function summaryRowValues(row: MaterialTakeoffSummaryRow): readonly unknown[] {
  return [
    row.materialId,
    row.materialName,
    row.materialKind,
    row.volume,
    row.mass,
    row.massAvailable,
    row.density,
    row.memberCount,
    row.partCount,
  ]
}

/** 生成 CSV 文本（含 BOM 与末尾 CRLF）。 */
export function materialTakeoffCsv(
  result: MaterialTakeoffResult,
  view: MaterialTakeoffCsvView,
): string {
  const { meta } = result
  const metaRows: readonly (readonly unknown[])[] = [
    ['视图', view === 'summary' ? '按材料汇总' : '按构件明细'],
    ['文档名称', meta.documentName],
    ['文档 GUID', meta.documentGuid],
    ['文档 revision', meta.revision === null ? '不可用' : meta.revision],
    ['文档 hash', meta.documentHash],
    ['生成时间', meta.generatedAt],
    ['单位', '长度 m；面积 m²；体积 m³；质量 t；重度 kN/m³'],
    ['质量换算', meta.units.massFormula],
    ['过滤条件', describeMaterialTakeoffFilters(meta.filters)],
    ['纳入口径', meta.scope.included.join('；')],
    ['排除口径', meta.scope.excluded.join('；')],
    ['范围说明', meta.scope.notes.join('；')],
    ['未统计 / 警告项', meta.counts.skipped],
  ]
  const sections: string[] = [csvSection('元数据', ['项', '值'], metaRows)]
  if (view === 'summary') {
    sections.push(
      csvSection(
        '按材料汇总',
        MATERIAL_TAKEOFF_SUMMARY_HEADER,
        result.summary.map(summaryRowValues),
      ),
    )
  } else {
    sections.push(
      csvSection(
        '按构件明细',
        MATERIAL_TAKEOFF_DETAIL_HEADER,
        result.details.map((row) => [
          row.memberId,
          row.memberName,
          row.memberKind,
          row.sectionId,
          row.sectionIds.join(','),
          row.sectionName,
          row.partId,
          row.partRole,
          row.materialId,
          row.materialName,
          row.materialKind,
          row.length,
          row.area,
          row.volume,
          row.mass,
          row.massAvailable,
          row.density,
          row.groupIds.join(','),
          row.groupNames.join(' / '),
        ]),
      ),
    )
  }
  return csvFile(sections)
}

/** CSV 下载 / 默认文件名（稳定 ASCII，避免 Content-Disposition 编码歧义）。 */
export function materialTakeoffCsvFileName(view: MaterialTakeoffCsvView): string {
  return view === 'summary' ? 'material-takeoff-summary.csv' : 'material-takeoff-details.csv'
}
