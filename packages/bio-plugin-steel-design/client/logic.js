/**
 * 钢结构客户端**纯函数**：格式化、结果表行展开、D/C 云图投影、状态色。
 *
 * 不碰 DOM、不发请求：这些函数由 `panel.js` / `index.js` 调用，也可以在
 * `node --test client/*.test.js` 里直接测。
 */

import { t } from './i18n.js'
import { utilizationTone } from '../bio-plugin-struct/result-color.js'

/** 数字格式化；非有限数写 `—`（不把 NaN 当 0 展示）。 */
export function formatNumber(value, digits = 3) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—'
}

/**
 * D/C 展示（B-14）：普通值 4 位小数；非有限/越界哨兵禁止 `.toFixed(4)`。
 *
 * `Number.MAX_VALUE.toFixed(4)` 会生成 309 位十进制数字——既污染摘要行也
 * 让用户误以为那是真实 D/C。1e9 及以上标成「越界」，1e6 及以上用科学计数法。
 */
export function formatDc(value) {
  if (typeof value !== 'number' || Number.isNaN(value)) return '—'
  if (!Number.isFinite(value)) return t('steel.ui.out-of-range')
  if (Math.abs(value) >= 1e9) return t('steel.ui.out-of-range')
  if (Math.abs(value) >= 1e6) return value.toExponential(2)
  return value.toFixed(4)
}

/** 三态中文。 */
export function statusLabel(status) {
  switch (status) {
    case 'pass':
      return t('steel.ui.pass')
    case 'fail':
      return t('steel.ui.fail')
    case 'skipped':
      return t('steel.ui.skipped')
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
 * 把结果展平成结果表行：构件/站/组合/N/Mx/My/D-C/控制/条文/状态。
 *
 * @param {object|null} result `SteelDesignResult`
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
          section: member.sectionLabel,
          grade: member.grade,
          station: station.station,
          ratio: station.ratio,
          combination: combination.combination,
          N: combination.N,
          Mx: combination.Mx,
          My: combination.My,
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
      const haystack = `${row.memberName} ${row.section} ${row.grade} ${row.combination} ${row.checkId ?? ''} ${row.provision ?? ''}`.toLowerCase()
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
      section: member.sectionLabel,
      grade: member.grade,
      sectionClass: member.sectionClass,
      lambdaX: member.lambdaX,
      lambdaY: member.lambdaY,
      station: governing === null ? null : governing.station,
      combination: governing === null ? null : governing.combination,
      checkId: governing === null ? null : governing.checkId,
      checkLabel: governing === null ? null : governing.checkLabel,
      provision: governing === null ? null : governing.provision,
      dc: governing === null ? null : governing.dc,
      status: governing === null ? 'skipped' : governing.dc > 1 ? 'fail' : 'pass',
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

/**
 * 摘要文本（B-14）：主指标是**构件级**通过/失败，判据条目数只作次要说明。
 *
 * 旧服务端可能没有 `failedMemberCount` / `failedCheckEntryCount`：退回
 * `memberCount` + 判据条数展示，绝不把 `failCount`（条目数）说成构件失败数。
 */
export function formatSummary(summary, fallbackMemberCount) {
  if (summary === null || typeof summary !== 'object') {
    const count = typeof fallbackMemberCount === 'number' ? fallbackMemberCount : '—'
    return t('steel.ui.count-members-2', { count: count })
  }
  const memberCount =
    typeof summary.memberCount === 'number' ? summary.memberCount : fallbackMemberCount ?? '—'
  // 分母用「有可用判据的构件」（checkedMemberCount），不能拿 memberCount
  // 冒充——后者含整根跳过/不可判定构件，会把"未检"误算成通过或失败（B-14）。
  const checkedCount =
    typeof summary.checkedMemberCount === 'number' ? summary.checkedMemberCount : memberCount
  const uncheckedCount =
    typeof memberCount === 'number' && typeof checkedCount === 'number'
      ? Math.max(0, memberCount - checkedCount)
      : 0
  const failedMembers =
    typeof summary.failedMemberCount === 'number' ? summary.failedMemberCount : null
  const passedMembers =
    typeof summary.passedMemberCount === 'number'
      ? summary.passedMemberCount
      : failedMembers === null
        ? null
        : typeof summary.checkedMemberCount === 'number'
          ? summary.checkedMemberCount - failedMembers
          : null
  const failedEntries =
    typeof summary.failedCheckEntryCount === 'number'
      ? summary.failedCheckEntryCount
      : summary.failCount
  const main =
    failedMembers === null
      ? t('steel.ui.members-membercount', { memberCount: memberCount })
      : t('steel.ui.member-pass-summary', {
          passed: passedMembers ?? '—',
          checked: checkedCount,
          failed: failedMembers,
          unchecked: uncheckedCount > 0 ? t('steel.ui.member-pass-unchecked', { count: uncheckedCount }) : '',
        })
  const outOfDomain =
    typeof summary.outOfDomainCount === 'number' && summary.outOfDomainCount > 0
      ? t('steel.ui.out-of-range-checks-count', { count: summary.outOfDomainCount })
      : ''
  return (
    t('steel.ui.main-stations-stations-combinations-combinations', { main: main, stations: summary.stationCount, combinations: summary.combinationCount }) +
    t('steel.ui.checks-pass-pass-fail-fail-skipped-skipped-outofdomain', { pass: summary.passCount, fail: failedEntries, skipped: summary.skipCount, outOfDomain: outOfDomain }) +
    t('steel.ui.max-d-c-dc', { dc: formatDc(summary.maxDc) })
  )
}

/**
 * 运行响应里的摘要（B-13）：服务端现在直接返回 `summary`，不依赖巨型
 * `result`；旧响应（只有 `result.summary`）仍可兼容读取。
 */
export function responseSummaryOf(response) {
  if (response === null || typeof response !== 'object') return null
  if (response.summary !== undefined && response.summary !== null) return response.summary
  if (response.result !== null && typeof response.result === 'object') {
    return response.result.summary ?? null
  }
  return null
}

/** 摘要行文本（从 result 取 summary；result 可以是旧完整结果或轻量结果）。 */
export function summaryText(result) {
  if (result === null || typeof result !== 'object' || result.summary === undefined) return t('steel.ui.not-checked-yet')
  return formatSummary(result.summary)
}

/** 把云图线转成 SVG path 的 d 属性（相对 0–1 坐标，由调用方缩放）。 */
export function pathOf(line) {
  return `M ${line.u1} ${line.v1} L ${line.u2} ${line.v2}`
}
