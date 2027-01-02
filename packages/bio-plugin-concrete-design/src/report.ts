/**
 * 设计报告导出：CSV / Markdown / HTML。
 *
 * 报告不是「截图式结论」：每行都带构件、站、组合、N/M/V、所需 As/Asv-s、
 * 配筋率、D/C、控制判据与条文号；报告头原样保留 `ConcreteDesignResult.notes`
 * （规范依据、限制、绑定 inputHash）。这样别人拿到报告能复核，而不是只看到
 * 一个「通过」。
 *
 * 单位：结果数据 SI；报告按调用方给的显示单位系统换算（缺省 kN-m，力 kN / 弯矩 kN·m /
 * 长度 m / 面积 mm² / Asv/s mm²/m / 配筋率 %）。单位只在导出这一层换算，结果数据本身仍是 SI。
 */

import type { ConcreteDesignResult, ConcreteMemberResult } from './types.ts'

/** 报告格式。 */
export type ReportFormat = 'csv' | 'markdown' | 'html'

/** 报告显示单位（力 + 长度；缺省 kN-m）。 */
export interface ReportUnits {
  readonly force: 'kN' | 'N'
  readonly length: 'm' | 'mm'
}

/** 缺省报告单位（kN-m）。 */
export const DEFAULT_REPORT_UNITS: ReportUnits = Object.freeze({ force: 'kN', length: 'm' })

function unitFactors(units: ReportUnits): {
  readonly force: number
  readonly length: number
  readonly moment: number
} {
  const force = units.force === 'N' ? 1 : 1 / 1000
  const length = units.length === 'mm' ? 1000 : 1
  return { force, length, moment: force * length }
}

function unitLabels(units: ReportUnits): {
  readonly force: string
  readonly length: string
  readonly moment: string
} {
  return {
    force: units.force,
    length: units.length,
    moment: `${units.force}·${units.length}`,
  }
}

/** 导出结果。 */
export interface ReportFile {
  readonly format: ReportFormat
  readonly filename: string
  readonly content: string
  readonly mime: string
}

function number(value: number, digits = 3): string {
  return Number.isFinite(value) ? value.toFixed(digits) : 'NaN'
}

function mm2(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : value.toFixed(0)
}

function mm2PerM(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : (value * 1e6).toFixed(0)
}

function percent(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : value.toFixed(3)
}

function statusLabel(status: string): string {
  return status === 'pass' ? '通过' : status === 'fail' ? '失败' : status === 'skipped' ? '跳过' : status
}

/** 每个构件/站/组合的**控制判据**（D/C 最大）——结果表的行的来源。 */
interface Row {
  readonly member: ConcreteMemberResult
  readonly station: number
  readonly ratio: number
  readonly combination: string
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vz: number
  readonly asRequired: number | null
  readonly asRequiredTotal: number | null
  readonly asvRequired: number | null
  readonly rho: number | null
  readonly dc: number | null
  readonly checkId: string | null
  readonly provision: string | null
  readonly status: string
  readonly seismic: boolean
  readonly gammaRE: number
}

function rowsOf(result: ConcreteDesignResult): readonly Row[] {
  const rows: Row[] = []
  for (const member of result.members) {
    for (const station of member.stations) {
      for (const combination of station.combinations) {
        let governing: (typeof combination.checks)[number] | null = null
        for (const check of combination.checks) {
          if (check.dc === null) continue
          if (governing === null || check.dc > (governing.dc ?? -Infinity)) governing = check
        }
        rows.push({
          member,
          station: station.station,
          ratio: station.ratio,
          combination: combination.combination,
          N: combination.N,
          Mx: combination.Mx,
          My: combination.My,
          Vz: combination.Vz,
          asRequired: combination.asRequired,
          asRequiredTotal: combination.asRequiredTotal,
          asvRequired: combination.asvRequired,
          rho: combination.rho,
          dc: governing?.dc ?? null,
          checkId: governing?.id ?? null,
          provision: governing?.provision ?? null,
          status: governing?.status ?? 'skipped',
          seismic: combination.seismic,
          gammaRE: combination.gammaRE,
        })
      }
    }
  }
  return rows
}

function csvCell(value: string | number | null): string {
  if (value === null) return ''
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function csvOf(result: ConcreteDesignResult, units: ReportUnits): string {
  const factors = unitFactors(units)
  const labels = unitLabels(units)
  const header = [
    '构件编号',
    '构件名',
    '类型',
    '截面',
    '混凝土',
    '纵筋',
    '箍筋',
    `站(${labels.length})`,
    '相对位置',
    '组合',
    `N(${labels.force})`,
    `Mx(${labels.moment})`,
    `My(${labels.moment})`,
    `Vz(${labels.force})`,
    'As(mm²)',
    'As总(mm²)',
    'Asv/s(mm²/m)',
    'ρ(%)',
    'D/C',
    '控制判据',
    '条文',
    '状态',
    '含地震',
    'γRE',
  ]
  const lines = [header.map(csvCell).join(',')]
  for (const row of rowsOf(result)) {
    lines.push(
      [
        row.member.memberId,
        row.member.name,
        row.member.role === 'beam' ? '梁' : '柱',
        row.member.sectionLabel,
        row.member.concreteGrade,
        row.member.longitudinalGrade,
        row.member.stirrupGrade,
        number(row.station * factors.length, 3),
        number(row.ratio, 3),
        row.combination,
        number(row.N * factors.force, 2),
        number(row.Mx * factors.moment, 3),
        number(row.My * factors.moment, 3),
        number(row.Vz * factors.force, 2),
        mm2(row.asRequired === null ? null : row.asRequired * 1e6),
        mm2(row.asRequiredTotal === null ? null : row.asRequiredTotal * 1e6),
        mm2PerM(row.asvRequired),
        percent(row.rho),
        row.dc === null ? '' : number(row.dc, 4),
        row.checkId,
        row.provision,
        statusLabel(row.status),
        row.seismic ? '是' : '否',
        number(row.gammaRE, 2),
      ]
        .map(csvCell)
        .join(','),
    )
  }
  lines.push('')
  lines.push(csvCell('汇总'))
  lines.push(
    ['构件', '站数', '组合数', '判据', '通过', '失败', '跳过', '最大D/C', '控制构件', '控制组合', '整根跳过']
      .map(csvCell)
      .join(','),
  )
  lines.push(
    [
      result.summary.memberCount,
      result.summary.stationCount,
      result.summary.combinationCount,
      result.summary.checkCount,
      result.summary.passCount,
      result.summary.failCount,
      result.summary.skipCount,
      result.summary.maxDc === null ? '' : number(result.summary.maxDc, 4),
      result.summary.maxDcMemberId ?? '',
      result.summary.maxDcCombination ?? '',
      result.summary.skippedMemberCount,
    ]
      .map(csvCell)
      .join(','),
  )
  lines.push('')
  lines.push(csvCell('依据与限制'))
  for (const note of result.notes) lines.push(csvCell(note))
  return lines.join('\n')
}

function markdownOf(result: ConcreteDesignResult, units: ReportUnits): string {
  const factors = unitFactors(units)
  const labels = unitLabels(units)
  const lines: string[] = []
  lines.push('# 混凝土结构设计验算报告')
  lines.push('')
  lines.push(`- 文档：${result.documentGuid}`)
  lines.push(`- 生成时间：${result.generatedAt}`)
  lines.push(`- 求解结果 inputHash：\`${result.inputHash}\``)
  lines.push(`- 规范：${result.preferences.codeVersion}（另见 GB 55008-2021 / GB/T 50011-2010 / JGJ 3-2010）`)
  lines.push('')
  lines.push('## 1 汇总')
  lines.push('')
  lines.push('| 构件 | 站 | 组合 | 判据 | 通过 | 失败 | 跳过 | 最大 D/C | 控制构件 | 控制组合 |')
  lines.push('|---|---|---|---|---|---|---|---|---|---|')
  lines.push(
    `| ${result.summary.memberCount} | ${result.summary.stationCount} | ${result.summary.combinationCount} | ` +
      `${result.summary.checkCount} | ${result.summary.passCount} | ${result.summary.failCount} | ` +
      `${result.summary.skipCount} | ${result.summary.maxDc === null ? '—' : number(result.summary.maxDc, 4)} | ` +
      `${result.summary.maxDcMemberId ?? '—'} | ${result.summary.maxDcCombination ?? '—'} |`,
  )
  lines.push('')
  lines.push('## 2 构件控制项')
  lines.push('')
  lines.push(`| 构件 | 类型 | 截面 | 混凝土/钢筋 | 控制站(${labels.length}) | 组合 | 控制判据 | 条文 | D/C | 推荐纵筋 | 推荐箍筋 |`)
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|')
  for (const member of result.members) {
    const g = member.governing
    lines.push(
      `| #${member.memberId} ${member.name} | ${member.role === 'beam' ? '梁' : '柱'} | ${member.sectionLabel} | ` +
        `${member.concreteGrade}/${member.longitudinalGrade} | ${g === null ? '—' : number(g.station * factors.length, 2)} | ` +
        `${g?.combination ?? '—'} | ${g?.checkLabel ?? '—'} | ${g?.provision ?? '—'} | ` +
        `${g === null ? '—' : number(g.dc, 4)} | ${member.longitudinalBars?.note ?? '—'} | ` +
        `${member.stirrups?.note ?? '—'} |`,
    )
  }
  lines.push('')
  lines.push('## 3 逐站/组合结果')
  lines.push('')
  lines.push(
    `| 构件 | 站(${labels.length}) | 组合 | N(${labels.force}) | Mx(${labels.moment}) | Vz(${labels.force}) | ` +
      'As(mm²) | As总(mm²) | Asv/s(mm²/m) | ρ(%) | D/C | 控制判据 | 条文 | 状态 | γRE |',
  )
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const row of rowsOf(result)) {
    lines.push(
      `| #${row.member.memberId} ${row.member.name} | ${number(row.station * factors.length, 2)} | ${row.combination} | ` +
        `${number(row.N * factors.force, 1)} | ${number(row.Mx * factors.moment, 1)} | ${number(row.Vz * factors.force, 1)} | ` +
        `${mm2(row.asRequired === null ? null : row.asRequired * 1e6)} | ` +
        `${mm2(row.asRequiredTotal === null ? null : row.asRequiredTotal * 1e6)} | ` +
        `${mm2PerM(row.asvRequired)} | ${percent(row.rho)} | ${row.dc === null ? '—' : number(row.dc, 4)} | ` +
        `${row.checkId ?? '—'} | ${row.provision ?? '—'} | ${statusLabel(row.status)} | ${number(row.gammaRE, 2)} |`,
    )
  }
  if (result.skippedMembers.length > 0) {
    lines.push('')
    lines.push('## 4 整根跳过的构件')
    lines.push('')
    for (const skipped of result.skippedMembers) {
      lines.push(`- 构件 #${skipped.memberId} ${skipped.name}：${skipped.reason}`)
    }
  }
  lines.push('')
  lines.push('## 5 依据与限制')
  lines.push('')
  for (const note of result.notes) lines.push(`- ${note}`)
  lines.push('')
  for (const check of result.systemChecks) {
    lines.push(`- [${statusLabel(check.status)}] ${check.label}（${check.provision}）：${check.reason ?? ''}`)
  }
  return lines.join('\n')
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function htmlOf(result: ConcreteDesignResult, units: ReportUnits): string {
  const factors = unitFactors(units)
  const labels = unitLabels(units)
  const rows = rowsOf(result)
  const memberRows = result.members
    .map((member) => {
      const g = member.governing
      return `<tr><td>#${member.memberId} ${escapeHtml(member.name)}</td><td>${member.role === 'beam' ? '梁' : '柱'}</td>
<td>${escapeHtml(member.sectionLabel)}</td><td>${escapeHtml(member.concreteGrade)} / ${escapeHtml(member.longitudinalGrade)}</td>
<td>${g === null ? '—' : number(g.station * factors.length, 2)}</td><td>${escapeHtml(g?.combination ?? '—')}</td>
<td>${escapeHtml(g?.checkLabel ?? '—')}</td><td>${escapeHtml(g?.provision ?? '—')}</td>
<td>${g === null ? '—' : number(g.dc, 4)}</td><td>${escapeHtml(member.longitudinalBars?.note ?? '—')}</td>
<td>${escapeHtml(member.stirrups?.note ?? '—')}</td></tr>`
    })
    .join('\n')
  const detailRows = rows
    .map(
      (row) =>
        `<tr><td>#${row.member.memberId} ${escapeHtml(row.member.name)}</td><td>${number(row.station * factors.length, 2)}</td>
<td>${escapeHtml(row.combination)}</td><td>${number(row.N * factors.force, 1)}</td><td>${number(row.Mx * factors.moment, 1)}</td>
<td>${number(row.Vz * factors.force, 1)}</td><td>${mm2(row.asRequired === null ? null : row.asRequired * 1e6)}</td>
<td>${mm2(row.asRequiredTotal === null ? null : row.asRequiredTotal * 1e6)}</td><td>${mm2PerM(row.asvRequired)}</td>
<td>${percent(row.rho)}</td><td>${row.dc === null ? '—' : number(row.dc, 4)}</td>
<td>${escapeHtml(row.checkId ?? '—')}</td><td>${escapeHtml(row.provision ?? '—')}</td>
<td>${statusLabel(row.status)}</td><td>${number(row.gammaRE, 2)}</td></tr>`,
    )
    .join('\n')
  const skippedSection =
    result.skippedMembers.length === 0
      ? ''
      : `\n<h2>4 整根跳过的构件</h2>\n<ul>${result.skippedMembers
          .map(
            (skipped) =>
              `<li>构件 #${skipped.memberId} ${escapeHtml(skipped.name)}：${escapeHtml(skipped.reason)}</li>`,
          )
          .join('')}</ul>`
  const notesHeading = result.skippedMembers.length === 0 ? '4 依据与限制' : '5 依据与限制'
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>混凝土结构设计验算报告</title>
<style>
.bio-concrete-report{font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:black;margin:24px;max-width:1400px}
.bio-concrete-report h1{font-size:22px}
.bio-concrete-report h2{font-size:17px;margin-top:28px}
.bio-concrete-report table{border-collapse:collapse;width:100%;font-size:12px;margin:8px 0}
.bio-concrete-report th,.bio-concrete-report td{border:1px solid silver;padding:4px 6px;text-align:left;vertical-align:top}
.bio-concrete-report th{background:whitesmoke;font-weight:600}
.bio-concrete-report .note{color:dimgray;font-size:12px}
</style></head><body><div class="bio-concrete-report">
<h1>混凝土结构设计验算报告</h1>
<p class="note">文档：${escapeHtml(result.documentGuid)} · 生成时间：${escapeHtml(result.generatedAt)} · inputHash：<code>${escapeHtml(result.inputHash)}</code></p>
<p class="note">规范：${escapeHtml(result.preferences.codeVersion)}；GB 55008-2021；GB/T 50011-2010（2024年版）；JGJ 3-2010。</p>
<h2>1 汇总</h2>
<table><tr><th>构件</th><th>站</th><th>组合</th><th>判据</th><th>通过</th><th>失败</th><th>跳过</th><th>最大 D/C</th></tr>
<tr><td>${result.summary.memberCount}</td><td>${result.summary.stationCount}</td><td>${result.summary.combinationCount}</td>
<td>${result.summary.checkCount}</td><td>${result.summary.passCount}</td><td>${result.summary.failCount}</td>
<td>${result.summary.skipCount}</td><td>${result.summary.maxDc === null ? '—' : number(result.summary.maxDc, 4)}</td></tr></table>
<h2>2 构件控制项</h2>
<table><tr><th>构件</th><th>类型</th><th>截面</th><th>混凝土/钢筋</th><th>控制站(${labels.length})</th><th>组合</th><th>控制判据</th><th>条文</th><th>D/C</th><th>推荐纵筋</th><th>推荐箍筋</th></tr>
${memberRows}</table>
<h2>3 逐站/组合结果</h2>
<table><tr><th>构件</th><th>站(${labels.length})</th><th>组合</th><th>N(${labels.force})</th><th>Mx(${labels.moment})</th><th>Vz(${labels.force})</th><th>As(mm²)</th><th>As总(mm²)</th><th>Asv/s(mm²/m)</th><th>ρ(%)</th><th>D/C</th><th>控制判据</th><th>条文</th><th>状态</th><th>γRE</th></tr>
${detailRows}</table>${skippedSection}
<h2>${notesHeading}</h2>
<ul>${result.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul>
<ul>${result.systemChecks
    .map((check) => `<li>[${statusLabel(check.status)}] ${escapeHtml(check.label)}（${escapeHtml(check.provision)}）：${escapeHtml(check.reason ?? '')}</li>`)
    .join('')}</ul>
</div></body></html>`
}

/** 生成报告文件。 */
export function buildReport(
  result: ConcreteDesignResult,
  format: ReportFormat,
  units: ReportUnits = DEFAULT_REPORT_UNITS,
): ReportFile {
  if (format === 'csv') {
    return {
      format,
      filename: `concrete-design-${result.documentGuid.slice(0, 8)}.csv`,
      content: csvOf(result, units),
      mime: 'text/csv;charset=utf-8',
    }
  }
  if (format === 'html') {
    return {
      format,
      filename: `concrete-design-${result.documentGuid.slice(0, 8)}.html`,
      content: htmlOf(result, units),
      mime: 'text/html;charset=utf-8',
    }
  }
  return {
    format: 'markdown',
    filename: `concrete-design-${result.documentGuid.slice(0, 8)}.md`,
    content: markdownOf(result, units),
    mime: 'text/markdown;charset=utf-8',
  }
}
