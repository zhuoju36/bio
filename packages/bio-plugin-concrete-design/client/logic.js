/**
 * 混凝土客户端**纯函数**：格式化、结果表行展开、D/C 云图投影、状态色。
 *
 * 不碰 DOM、不发请求：这些函数由 `dialogs.js` / `panel.js` / `index.js` 调用，
 * 也可以在 `node --test client/*.test.js` 里直接测。
 */

import { t } from './i18n.js'
import { utilizationTone } from '../bio-plugin-struct/result-color.js'

/** 数字格式化；非有限数写 `—`（不把 NaN 当 0 展示）。 */
export function formatNumber(value, digits = 3) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—'
}

/** D/C 展示：4 位小数；null/NaN 写 `—`。 */
export function formatDc(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(4) : '—'
}

/** 面积（m² → mm²）。 */
export function formatAreaM2(value) {
  return typeof value === 'number' && Number.isFinite(value) ? (value * 1e6).toFixed(0) : '—'
}

/** Asv/s（m²/m → mm²/m）。 */
export function formatAsv(value) {
  return typeof value === 'number' && Number.isFinite(value) ? (value * 1e6).toFixed(0) : '—'
}

/** 三态中文。 */
export function statusLabel(status) {
  switch (status) {
    case 'pass':
      return t('concrete.ui.pass')
    case 'fail':
      return t('concrete.ui.fail')
    case 'skipped':
      return t('concrete.ui.skipped')
    default:
      return '—'
  }
}

/**
 * D/C 的语义色：`>=1` 红、`>=0.8` 黄、其余绿、null 灰。
 *
 * 阈值与云图的固定 0–1 色阶共用基础插件的 `utilizationTone`（P337）：
 * 两处各写一套会出现"云图 1.0 是红、表格 1.0 却是黄"的口径分裂。
 */
export function dcTone(value) {
  return utilizationTone(value)
}

/** 控制判据（每个站/组合 D/C 最大）。 */
function governingCheckOf(combination) {
  let best = null
  for (const check of combination.checks ?? []) {
    if (typeof check.dc !== 'number' || !Number.isFinite(check.dc)) continue
    if (best === null || check.dc > best.dc) best = check
  }
  return best
}

/**
 * 把结果展平成结果表行：构件/站/组合/N/M/V/As/Asv-s/ρ/D-C/控制/条文/状态。
 *
 * @param {object|null} result `ConcreteDesignResult`
 * @returns {Array<object>}
 */
export function flattenRows(result) {
  if (result === null || typeof result !== 'object' || !Array.isArray(result.members)) return []
  const rows = []
  for (const member of result.members) {
    for (const station of member.stations ?? []) {
      for (const combination of station.combinations ?? []) {
        const governing = governingCheckOf(combination)
        rows.push({
          memberId: member.memberId,
          memberName: member.name,
          role: member.role,
          section: member.sectionLabel,
          concreteGrade: member.concreteGrade,
          longitudinalGrade: member.longitudinalGrade,
          stirrupGrade: member.stirrupGrade,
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
          dc: governing === null ? null : governing.dc,
          checkId: governing === null ? null : governing.id,
          checkLabel: governing === null ? null : governing.label,
          provision: governing === null ? null : governing.provision,
          status: governing === null ? 'skipped' : governing.status,
          seismic: combination.seismic === true,
          gammaRE: combination.gammaRE,
        })
      }
    }
  }
  return rows
}

/** 过滤结果表行。 */
export function filterRows(rows, filters = {}) {
  const memberId = filters.memberId === undefined || filters.memberId === '' ? null : Number(filters.memberId)
  const status = filters.status === undefined || filters.status === '' ? null : filters.status
  const combination = filters.combination === undefined || filters.combination === '' ? null : filters.combination
  const text = typeof filters.query === 'string' ? filters.query.trim().toLowerCase() : ''
  return rows.filter((row) => {
    if (memberId !== null && row.memberId !== memberId) return false
    if (status !== null && row.status !== status) return false
    if (combination !== null && row.combination !== combination) return false
    if (text !== '') {
      const haystack = (
        `${row.memberName} ${row.section} ${row.concreteGrade} ${row.longitudinalGrade} ` +
        `${row.combination} ${row.checkId ?? ''} ${row.provision ?? ''}`
      ).toLowerCase()
      if (!haystack.includes(text)) return false
    }
    return true
  })
}

/** 结果表里出现的组合（保持文档顺序）。 */
export function combinationsOf(result) {
  if (result === null || typeof result !== 'object' || !Array.isArray(result.combinations)) return []
  return [...result.combinations]
}

/** 构件控制项（结果面板每行）。 */
export function memberGoverningRows(result) {
  if (result === null || typeof result !== 'object' || !Array.isArray(result.members)) return []
  return result.members.map((member) => {
    const governing = member.governing
    return {
      memberId: member.memberId,
      name: member.name,
      role: member.role,
      section: member.sectionLabel,
      concreteGrade: member.concreteGrade,
      longitudinalGrade: member.longitudinalGrade,
      stirrupGrade: member.stirrupGrade,
      seismicGrade: member.seismicGrade,
      rhoMin: member.rhoMin,
      rhoMax: member.rhoMax,
      station: governing === null ? null : governing.station,
      combination: governing === null ? null : governing.combination,
      checkId: governing === null ? null : governing.checkId,
      checkLabel: governing === null ? null : governing.checkLabel,
      provision: governing === null ? null : governing.provision,
      dc: governing === null ? null : governing.dc,
      status: governing === null ? 'skipped' : governing.dc > 1 ? 'fail' : 'pass',
      longitudinalBars: member.longitudinalBars,
      stirrups: member.stirrups,
    }
  })
}

/**
 * D/C 云图投影：返回屏幕坐标（0–1 归一化）与 D/C。
 *
 * 三种视图：
 *  - `elevation-x`：XZ 平面（沿 X 看，Z 向上）；
 *  - `elevation-y`：YZ 平面（沿 Y 看，Z 向上）；
 *  - `plan`：XY 平面。
 *
 * 构件两端点在投影平面里可能重合（例如沿视线方向的构件），此时仍画一个点；
 * 不伪造长度。归一化用**全部构件**的包围盒，保持相对位置。
 *
 * @param {object|null} result
 * @param {'elevation-x'|'elevation-y'|'plan'} view
 */
export function projectCloud(result, view = 'elevation-x') {
  if (result === null || typeof result !== 'object' || !Array.isArray(result.members)) {
    return { lines: [], bounds: null }
  }
  const pick = (point) => {
    if (view === 'elevation-y') return [point[1], point[2]]
    if (view === 'plan') return [point[0], point[1]]
    return [point[0], point[2]]
  }
  const segments = []
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const member of result.members) {
    const points = member.points
    if (!Array.isArray(points) || points.length !== 2) continue
    const a = pick(points[0])
    const b = pick(points[1])
    const governing = member.governing
    const dc = governing === null ? null : governing.dc
    segments.push({
      memberId: member.memberId,
      name: member.name,
      role: member.role,
      x1: a[0],
      y1: a[1],
      x2: b[0],
      y2: b[1],
      dc,
      status: dc === null ? 'skipped' : dc > 1 ? 'fail' : 'pass',
      combination: governing === null ? null : governing.combination,
      checkId: governing === null ? null : governing.checkId,
    })
    for (const point of [a, b]) {
      minX = Math.min(minX, point[0])
      maxX = Math.max(maxX, point[0])
      minY = Math.min(minY, point[1])
      maxY = Math.max(maxY, point[1])
    }
  }
  if (segments.length === 0) return { lines: [], bounds: null }
  const spanX = maxX - minX
  const spanY = maxY - minY
  const scale = Math.max(spanX, spanY)
  const normalize = (value, min, span) => {
    if (!(scale > 1e-9)) return 0.5
    return span <= 1e-12 ? 0.5 : (value - min) / span
  }
  return {
    lines: segments.map((segment) => ({
      ...segment,
      u1: normalize(segment.x1, minX, spanX),
      v1: normalize(segment.y1, minY, spanY),
      u2: normalize(segment.x2, minX, spanX),
      v2: normalize(segment.y2, minY, spanY),
    })),
    bounds: { minX, maxX, minY, maxY },
  }
}

/** 云图颜色（用 token 名，不写死色值）。 */
export function dcColor(value) {
  const tone = dcTone(value)
  if (tone === 'ok') return 'var(--bio-ok)'
  if (tone === 'warn') return 'var(--bio-warn)'
  if (tone === 'error') return 'var(--bio-error)'
  return 'var(--bio-muted)'
}

function nonNegativeCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * "没有得到验算结果"的构件总数：整根跳过 + 在结果里但没有可用控制判据。
 *
 * 旧结果没有 `noResultMemberCount` 时用 `memberCount - checkedMemberCount`
 * 回退（同为"有构件但算不出控制项"的口径）；完全缺字段才返回 null。
 */
export function noResultMemberTotalOf(summary) {
  if (summary === null || summary === undefined || typeof summary !== 'object') return null
  const skipped = nonNegativeCount(summary.skippedMemberCount)
  let noResult = nonNegativeCount(summary.noResultMemberCount)
  if (noResult === null) {
    const memberCount = nonNegativeCount(summary.memberCount)
    const checked = nonNegativeCount(summary.checkedMemberCount)
    if (memberCount !== null && checked !== null) noResult = Math.max(0, memberCount - checked)
  }
  if (skipped === null && noResult === null) return null
  return (skipped ?? 0) + (noResult ?? 0)
}

/** 摘要里的跳过原因分类（过滤掉坏项）。 */
export function skipReasonEntriesOf(summary) {
  if (summary === null || summary === undefined || typeof summary !== 'object') return []
  if (!Array.isArray(summary.skipReasons)) return []
  return summary.skipReasons.filter(
    (item) =>
      item !== null &&
      typeof item === 'object' &&
      nonNegativeCount(item.memberCount) !== null &&
      item.memberCount > 0,
  )
}

/**
 * "没有结果"的显著提示（完成 toast / 结果对话框头部共用）。
 *
 * 只报"通过/失败/跳过检查项"会被误读为"全部通过"：这里优先给出没有
 * 结果的构件数（整根跳过 + 有结果但无可用判据）与主要原因分类，
 * 尤其是梁双向受力与体系 P-Δ。没有无结果构件时仍会报"部分组合/判据
 * 被跳过"；两者都没有才返回空串，避免噪音。
 *
 * @param {object|null|undefined} summary `ConcreteDesignSummary`
 * @param {{maxReasons?: number}} [options]
 */
export function skipSummaryTextOf(summary, options = {}) {
  const total = noResultMemberTotalOf(summary)
  const hasTotal = total !== null && total > 0
  const maxReasons =
    typeof options.maxReasons === 'number' && Number.isFinite(options.maxReasons)
      ? Math.max(0, Math.floor(options.maxReasons))
      : 3
  const reasons = skipReasonEntriesOf(summary)
    .slice(0, maxReasons)
    .map((item) => {
      const label =
        typeof item.label === 'string' && item.label !== '' ? item.label : String(item.category ?? t('concrete.ui.other'))
      return t('concrete.ui.label-count-members', { label: label, count: item.memberCount })
    })
  // 没有整根/整体无结果的构件时，仍可能有部分组合/判据被跳过（例如柱的
  // 双向受力只在个别组合触发）。这些也要如实报，不能被"通过 N"盖掉。
  if (!hasTotal && reasons.length === 0) return ''
  if (!hasTotal) return t('concrete.ui.skipped-combinations-checks-exist-counted-per-member-reasons', { reasons: reasons.join(t('concrete.ui.enum-separator')) })
  const skipped = nonNegativeCount(summary.skippedMemberCount) ?? 0
  const noResult =
    nonNegativeCount(summary.noResultMemberCount) ?? Math.max(0, total - skipped)
  const breakdown =
    noResult > 0
      ? t('concrete.ui.fully-skipped-skipped-has-result-but-no-usable-check-noresult', { skipped: skipped, noResult: noResult })
      : t('concrete.ui.fully-skipped-skipped', { skipped: skipped })
  return (
    t('concrete.ui.no-result-for-total-members-breakdown', { total: total, breakdown: breakdown }) +
    (reasons.length > 0 ? t('concrete.ui.main-reasons-reasons', { reasons: reasons.join(t('concrete.ui.enum-separator')) }) : '')
  )
}

/** 摘要（`result.summary`）→ 单行文本，例如结果对话框头部与完成 toast。 */
export function summaryTextOfSummary(summary) {
  if (summary === null || summary === undefined || typeof summary !== 'object') return t('concrete.ui.not-checked-yet')
  const skip = skipSummaryTextOf(summary)
  return (
    t('concrete.ui.members-members-stations-stations-combinations-combinations', { members: summary.memberCount, stations: summary.stationCount, combinations: summary.combinationCount }) +
    (skip === '' ? '' : `${skip} · `) +
    t('concrete.ui.pass-pass-fail-fail-skipped-skipped', { pass: summary.passCount, fail: summary.failCount, skipped: summary.skipCount }) +
    t('concrete.ui.max-d-c-dc', { dc: formatDc(summary.maxDc) })
  )
}

/** 摘要行文本（`result` → 文本）。 */
export function summaryText(result) {
  if (result === null || typeof result !== 'object' || result.summary === undefined) return t('concrete.ui.not-checked-yet')
  return summaryTextOfSummary(result.summary)
}

/** 把云图线转成 SVG path 的 d 属性（相对 0–1 坐标，由调用方缩放）。 */
export function pathOf(line) {
  return `M ${line.u1} ${line.v1} L ${line.u2} ${line.v2}`
}
