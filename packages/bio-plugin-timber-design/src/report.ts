/**
 * 设计报告导出：CSV / Markdown / HTML。
 *
 * 报告不是「截图式结论」：每行都带构件、站、组合、N/Mx/My、D/C、控制判据与
 * 条文号；报告头原样保留 `TimberDesignResult.notes`（规范依据、限制、绑定
 * inputHash）。这样别人拿到报告能复核，而不是只看到一个「通过」。
 *
 * 单位：文档层 SI；报告按**调用方给的显示单位系统**换算（缺省 kN-m，与既有
 * 导出逐字一致）。单位只在导出这一层换算，结果数据本身仍是 SI。
 */

import type { TimberDesignResult, TimberMemberResult } from './types.ts'

/** 报告格式。 */
export type ReportFormat = 'csv' | 'markdown' | 'html'

/**
 * 报告显示单位：只选**力 + 长度**，应力 / 弯矩 / 面荷载按同一规则派生。
 *
 * 缺省 `{ force:'kN', length:'m' }`：与引入单位系统之前的导出逐字一致。
 */
export interface ReportUnits {
  readonly force: 'kN' | 'N'
  readonly length: 'm' | 'mm'
}

/** 缺省报告单位（kN-m）。 */
export const DEFAULT_REPORT_UNITS: ReportUnits = Object.freeze({ force: 'kN', length: 'm' })

/** 单位换算系数（文档 SI → 报告显示）。 */
function unitFactors(units: ReportUnits): {
  readonly force: number
  readonly length: number
  readonly moment: number
} {
  const force = units.force === 'N' ? 1 : 1 / 1000
  const length = units.length === 'mm' ? 1000 : 1
  return { force, length, moment: force * length }
}

/** 表头里的单位名（`N(kN)` / `站(mm)` / `Mx(kN·m)`）。 */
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

function number(value: number, digits = 4): string {
  return Number.isFinite(value) ? value.toFixed(digits) : 'NaN'
}

function engineering(value: number, digits = 3): string {
  return Number.isFinite(value) ? value.toFixed(digits) : 'NaN'
}

/** 每个构件/站/组合的**控制判据**（D/C 最大）——结果表的行的来源。 */
interface Row {
  readonly member: TimberMemberResult
  readonly station: number
  readonly ratio: number
  readonly combination: string
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly dc: number | null
  readonly checkId: string | null
  readonly provision: string | null
  readonly status: string
  readonly seismic: boolean
  readonly gammaRE: number
}

function rowsOf(result: TimberDesignResult): readonly Row[] {
  const rows: Row[] = []
  for (const member of result.members) {
    for (const station of member.stations) {
      for (const combination of station.combinations) {
        const governing = combination.checks.reduce<null | (typeof combination.checks)[number]>(
          (best, check) => {
            if (check.dc === null) return best
            if (best === null) return check
            return check.dc > (best.dc ?? -Infinity) ? check : best
          },
          null,
        )
        rows.push({
          member,
          station: station.station,
          ratio: station.ratio,
          combination: combination.combination,
          N: combination.N,
          Mx: combination.Mx,
          My: combination.My,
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

/** 构件级判据行（如标准组合挠度）。 */
interface MemberRow {
  readonly member: TimberMemberResult
  readonly combination: string
  readonly checkId: string | null
  readonly checkLabel: string | null
  readonly provision: string | null
  readonly status: string
  readonly dc: number | null
  readonly demand: number | null
  readonly capacity: number | null
  readonly unit: string | null
}

function memberRowsOf(result: TimberDesignResult): readonly MemberRow[] {
  const rows: MemberRow[] = []
  for (const member of result.members) {
    for (const memberCheck of member.memberChecks) {
      const governing = memberCheck.checks.reduce<null | (typeof memberCheck.checks)[number]>(
        (best, check) => {
          if (check.dc === null) return best
          if (best === null) return check
          return check.dc > (best.dc ?? -Infinity) ? check : best
        },
        null,
      )
      rows.push({
        member,
        combination: memberCheck.combination,
        checkId: governing?.id ?? null,
        checkLabel: governing?.label ?? null,
        provision: governing?.provision ?? null,
        status: governing?.status ?? 'skipped',
        dc: governing?.dc ?? null,
        demand: governing?.demand ?? null,
        capacity: governing?.capacity ?? null,
        unit: governing?.unit ?? null,
      })
    }
  }
  return rows
}

function csvCell(value: string | number | null): string {
  if (value === null) return ''
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function csvOf(result: TimberDesignResult, units: ReportUnits): string {
  const header = [
    '构件编号',
    '构件名',
    '截面',
    '等级/组别',
    `站(${unitLabels(units).length})`,
    '相对位置',
    '组合',
    `N(${unitLabels(units).force})`,
    `Mx(${unitLabels(units).moment})`,
    `My(${unitLabels(units).moment})`,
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
        row.member.sectionLabel,
        `${row.member.grade}-${row.member.gradeGroup}`,
        number(row.station * unitFactors(units).length, 3),
        engineering(row.ratio),
        row.combination,
        number(row.N * unitFactors(units).force, 2),
        number(row.Mx * unitFactors(units).moment, 3),
        number(row.My * unitFactors(units).moment, 3),
        row.dc === null ? '' : number(row.dc, 4),
        row.checkId,
        row.provision,
        row.status,
        row.seismic ? '是' : '否',
        engineering(row.gammaRE),
      ]
        .map(csvCell)
        .join(','),
    )
  }
  const memberRows = memberRowsOf(result)
  if (memberRows.length > 0) {
    lines.push('')
    lines.push(csvCell('构件级判据'))
    lines.push(
      ['构件编号', '构件名', '截面', '等级/组别', '组合', '判据', '条文', '状态', 'D/C', '需求', '能力', '单位']
        .map(csvCell)
        .join(','),
    )
    for (const row of memberRows) {
      lines.push(
        [
          row.member.memberId,
          row.member.name,
          row.member.sectionLabel,
          `${row.member.grade}-${row.member.gradeGroup}`,
          row.combination,
          row.checkId,
          row.provision,
          row.status,
          row.dc === null ? '' : number(row.dc, 4),
          row.demand === null ? '' : number(row.demand, 6),
          row.capacity === null ? '' : number(row.capacity, 6),
          row.unit,
        ]
          .map(csvCell)
          .join(','),
      )
    }
  }
  // 汇总行（放在末尾，便于 Excel 里筛选后仍能看到总览）。
  lines.push('')
  lines.push(csvCell('汇总'))
  lines.push(
    [
      '构件',
      '站数',
      '组合数',
      '判据',
      '通过',
      '失败',
      '跳过',
      '最大D/C',
      '控制构件',
      '控制组合',
    ]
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
    ]
      .map(csvCell)
      .join(','),
  )
  return `${lines.join('\n')}\n`
}

function markdownOf(result: TimberDesignResult, units: ReportUnits): string {
  const lines: string[] = []
  lines.push(`# 木结构设计验算报告（${result.generatedAt}）`)
  lines.push('')
  lines.push(`- 文档 guid：\`${result.documentGuid}\``)
  lines.push(`- 求解结果 inputHash：\`${result.inputHash}\``)
  lines.push('- 规范：GB 50005-2017《木结构设计标准》（第 4.3 节强度设计指标、第 5 章构件计算）')
  lines.push('')
  lines.push('## 汇总')
  lines.push('')
  lines.push('| 项目 | 值 |')
  lines.push('|---|---|')
  lines.push(`| 构件数 | ${result.summary.memberCount} |`)
  lines.push(`| 有可用判据的构件 | ${result.summary.checkedMemberCount} |`)
  lines.push(`| 站数 | ${result.summary.stationCount} |`)
  lines.push(`| 组合数 | ${result.summary.combinationCount} |`)
  lines.push(`| 判据条数 | ${result.summary.checkCount} |`)
  lines.push(`| 通过 / 失败 / 跳过 | ${result.summary.passCount} / ${result.summary.failCount} / ${result.summary.skipCount} |`)
  lines.push(
    `| 最大 D/C | ${result.summary.maxDc === null ? '—' : number(result.summary.maxDc, 4)}` +
      `${result.summary.maxDcMemberId === null ? '' : `（构件 ${result.summary.maxDcMemberId}，组合 ${result.summary.maxDcCombination ?? '—'}）`} |`,
  )
  lines.push('')
  lines.push('## 控制项（每根构件）')
  lines.push('')
  lines.push(
    `| 构件 | 截面 | 等级/组别 | 控制站(${unitLabels(units).length}) | 组合 | 判据 | 条文 | D/C |`,
  )
  lines.push('|---|---|---|---|---|---|---|---|')
  for (const member of result.members) {
    if (member.governing === null) {
      lines.push(`| ${member.memberId} ${member.name} | ${member.sectionLabel} | ${member.grade}-${member.gradeGroup} | — | — | 无可用判据 | — | — |`)
      continue
    }
    const g = member.governing
    lines.push(
      `| ${member.memberId} ${member.name} | ${member.sectionLabel} | ${member.grade}-${member.gradeGroup} | ${number(g.station * unitFactors(units).length, 3)} | ` +
        `${g.combination} | ${g.checkLabel} (\`${g.checkId}\`) | ${g.provision} | ${number(g.dc, 4)} |`,
    )
  }
  lines.push('')
  if (result.skippedMembers.length > 0) {
    lines.push('## 整根跳过的构件（不适用 / 数据缺失）')
    lines.push('')
    lines.push('| 构件 | 原因 |')
    lines.push('|---|---|')
    for (const skipped of result.skippedMembers) {
      lines.push(`| ${skipped.memberId} ${skipped.name} | ${skipped.reason.replaceAll('|', '\\|')} |`)
    }
    lines.push('')
  }
  lines.push('## 体系级/超范围项')
  lines.push('')
  for (const check of result.systemChecks) {
    lines.push(`- **${check.label}**（${check.provision}）：${check.status}` + (check.reason === undefined ? '' : `：${check.reason}`))
  }
  lines.push('')
  lines.push('## 逐站结果（控制判据）')
  lines.push('')
  lines.push(
    `| 构件 | 站(${unitLabels(units).length}) | 组合 | N(${unitLabels(units).force}) | ` +
      `Mx(${unitLabels(units).moment}) | My(${unitLabels(units).moment}) | D/C | 控制判据 | 条文 | 状态 |`,
  )
  lines.push('|---|---|---|---|---|---|---|---|---|---|')
  for (const row of rowsOf(result)) {
    lines.push(
      `| ${row.member.memberId} | ${number(row.station * unitFactors(units).length, 3)} | ${row.combination} | ` +
        `${number(row.N * unitFactors(units).force, 2)} | ` +
        `${number(row.Mx * unitFactors(units).moment, 3)} | ${number(row.My * unitFactors(units).moment, 3)} | ` +
        `${row.dc === null ? '—' : number(row.dc, 4)} | ` +
        `${row.checkId ?? '—'} | ${row.provision ?? '—'} | ${row.status} |`,
    )
  }
  lines.push('')
  const memberRows = memberRowsOf(result)
  lines.push('## 构件级判据（标准组合挠度）')
  lines.push('')
  if (memberRows.length === 0) {
    lines.push('没有构件级判据（文档中可能没有 category="characteristic" 的标准组合，或均为柱类构件）。')
  } else {
    lines.push(`| 构件 | 组合 | 判据 | 条文 | 需求 | 能力 | D/C | 状态 |`)
    lines.push('|---|---|---|---|---|---|---|---|')
    for (const row of memberRows) {
      lines.push(
        `| ${row.member.memberId} | ${row.combination} | ${row.checkLabel ?? '—'} (\`${row.checkId ?? '—'}\`) | ${row.provision ?? '—'} | ` +
          `${row.demand === null ? '—' : number(row.demand, 6)} | ${row.capacity === null ? '—' : number(row.capacity, 6)} | ` +
          `${row.dc === null ? '—' : number(row.dc, 4)} | ${row.status} |`,
      )
    }
  }
  lines.push('')
  lines.push('## 依据与限制（原样保留）')
  lines.push('')
  for (const note of result.notes) lines.push(`- ${note}`)
  lines.push('')
  return `${lines.join('\n')}\n`
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function htmlOf(result: TimberDesignResult, units: ReportUnits): string {
  const rows = rowsOf(result)
  const memberGoverningRows = result.members
    .map((member) => {
      const g = member.governing
      return (
        `<tr><td>${member.memberId}</td><td>${escapeHtml(member.name)}</td><td>${escapeHtml(member.sectionLabel)}</td>` +
        `<td>${member.grade}-${member.gradeGroup}</td><td>${number(member.lambdaX, 1)} / ${number(member.lambdaY, 1)}</td>` +
        `<td>${g === null ? '—' : number(g.station * unitFactors(units).length, 3)}</td><td>${g === null ? '—' : escapeHtml(g.combination)}</td>` +
        `<td>${g === null ? '—' : escapeHtml(g.checkLabel)}</td><td>${g === null ? '—' : escapeHtml(g.provision)}</td>` +
        `<td class="${g !== null && g.dc > 1 ? 'fail' : 'ok'}">${g === null ? '—' : number(g.dc, 4)}</td></tr>`
      )
    })
    .join('\n')
  const stationRows = rows
    .map(
      (row) =>
        `<tr class="${row.status === 'fail' ? 'fail' : row.status === 'skipped' ? 'skip' : ''}">` +
        `<td>${row.member.memberId}</td><td>${number(row.station * unitFactors(units).length, 3)}</td>` +
        `<td>${escapeHtml(row.combination)}</td>` +
        `<td>${number(row.N * unitFactors(units).force, 2)}</td>` +
        `<td>${number(row.Mx * unitFactors(units).moment, 3)}</td>` +
        `<td>${number(row.My * unitFactors(units).moment, 3)}</td>` +
        `<td>${row.dc === null ? '—' : number(row.dc, 4)}</td><td>${row.checkId ?? '—'}</td><td>${row.provision ?? '—'}</td>` +
        `<td>${row.status}</td></tr>`,
    )
    .join('\n')
  const memberCheckRows = memberRowsOf(result)
    .map(
      (row) =>
        `<tr class="${row.status === 'fail' ? 'fail' : row.status === 'skipped' ? 'skip' : ''}">` +
        `<td>${row.member.memberId}</td><td>${escapeHtml(row.combination)}</td><td>${escapeHtml(row.checkLabel ?? '—')} (${row.checkId ?? '—'})</td>` +
        `<td>${escapeHtml(row.provision ?? '—')}</td><td>${row.demand === null ? '—' : number(row.demand, 6)}</td>` +
        `<td>${row.capacity === null ? '—' : number(row.capacity, 6)}</td><td>${row.dc === null ? '—' : number(row.dc, 4)}</td><td>${row.status}</td></tr>`,
    )
    .join('\n')
  const skipped = result.skippedMembers
    .map((entry) => `<li>构件 ${entry.memberId} ${escapeHtml(entry.name)}：${escapeHtml(entry.reason)}</li>`)
    .join('\n')
  const notes = result.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('\n')
  const system = result.systemChecks
    .map((check) => `<li><b>${escapeHtml(check.label)}</b>（${escapeHtml(check.provision)}）：${check.status}${check.reason === undefined ? '' : `：${escapeHtml(check.reason)}`}</li>`)
    .join('\n')
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>木结构设计验算报告</title>
<style>
.bio-timber-report{font:13px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1b2430;margin:24px;max-width:1200px}
.bio-timber-report h1{font-size:20px;margin:0 0 6px}
.bio-timber-report h2{font-size:15px;margin:22px 0 8px;border-bottom:1px solid #d7dee7;padding-bottom:4px}
.bio-timber-report table{border-collapse:collapse;width:100%;margin:6px 0 14px;font-size:12px}
.bio-timber-report th,.bio-timber-report td{border:1px solid #d7dee7;padding:4px 6px;text-align:left;vertical-align:top}
.bio-timber-report th{background:#f2f5f8;font-weight:600}
.bio-timber-report tr.fail td{background:#fdecec}
.bio-timber-report tr.skip td{color:#8a94a0}
.bio-timber-report .fail{color:#b42318;font-weight:600}
.bio-timber-report .ok{color:#067647}
.bio-timber-report .meta{color:#5b6675;font-size:12px}
.bio-timber-report ul{margin:6px 0 0 18px;padding:0}
</style></head><body><div class="bio-timber-report">
<h1>木结构设计验算报告</h1>
<p class="meta">生成时间：${escapeHtml(result.generatedAt)} · 文档 guid：<code>${escapeHtml(result.documentGuid)}</code> · 求解 inputHash：<code>${escapeHtml(result.inputHash)}</code></p>
<h2>汇总</h2>
<table><tbody>
<tr><th>构件数</th><td>${result.summary.memberCount}</td><th>站数</th><td>${result.summary.stationCount}</td></tr>
<tr><th>组合数</th><td>${result.summary.combinationCount}</td><th>判据条数</th><td>${result.summary.checkCount}</td></tr>
<tr><th>通过 / 失败 / 跳过</th><td>${result.summary.passCount} / ${result.summary.failCount} / ${result.summary.skipCount}</td><th>最大 D/C</th><td>${result.summary.maxDc === null ? '—' : number(result.summary.maxDc, 4)}${result.summary.maxDcMemberId === null ? '' : `（构件 ${result.summary.maxDcMemberId}，组合 ${escapeHtml(result.summary.maxDcCombination ?? '—')}）`}</td></tr>
</tbody></table>
<h2>控制项（每根构件）</h2>
<table><thead><tr><th>构件</th><th>名称</th><th>截面</th><th>等级/组别</th><th>λx / λy</th><th>控制站(${unitLabels(units).length})</th><th>组合</th><th>控制判据</th><th>条文</th><th>D/C</th></tr></thead><tbody>
${memberGoverningRows}
</tbody></table>
${skipped === '' ? '' : `<h2>整根跳过的构件</h2><ul>${skipped}</ul>`}
<h2>体系级/超范围项</h2><ul>${system}</ul>
<h2>逐站结果（控制判据）</h2>
<table><thead><tr><th>构件</th><th>站(${unitLabels(units).length})</th><th>组合</th><th>N(${unitLabels(units).force})</th><th>Mx(${unitLabels(units).moment})</th><th>My(${unitLabels(units).moment})</th><th>D/C</th><th>控制判据</th><th>条文</th><th>状态</th></tr></thead><tbody>
${stationRows}
</tbody></table>
<h2>构件级判据（标准组合挠度）</h2>
<table><thead><tr><th>构件</th><th>组合</th><th>判据</th><th>条文</th><th>需求</th><th>能力</th><th>D/C</th><th>状态</th></tr></thead><tbody>
${memberCheckRows}
</tbody></table>
<h2>依据与限制（原样保留）</h2><ul>${notes}</ul>
</div></body></html>
`
}

/** 构造报告文件。 */
export function buildReport(
  result: TimberDesignResult,
  format: ReportFormat,
  units: ReportUnits = DEFAULT_REPORT_UNITS,
): ReportFile {
  const stamp = result.generatedAt.replaceAll(/[:.]/g, '-')
  if (format === 'csv') {
    return {
      format,
      filename: `timber-design-${stamp}.csv`,
      content: csvOf(result, units),
      mime: 'text/csv; charset=utf-8',
    }
  }
  if (format === 'markdown') {
    return {
      format,
      filename: `timber-design-${stamp}.md`,
      content: markdownOf(result, units),
      mime: 'text/markdown; charset=utf-8',
    }
  }
  return {
    format,
    filename: `timber-design-${stamp}.html`,
    content: htmlOf(result, units),
    mime: 'text/html; charset=utf-8',
  }
}
