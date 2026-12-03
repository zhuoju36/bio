/**
 * 求解状态的**唯一模型与呈现口径**（P0：只做前端状态呈现）。
 *
 * 为什么把状态从"状态栏最后一句文本"里抽出来：
 *
 *  - 通知条会被下一条盖掉，状态栏又会被锁定/模型检查等消息覆盖；
 *  - 底栏胶囊、功能区按钮、结果面板 banner 若各自把"上次求解怎么了"记在
 *    自己的闭包里，三处迟早给出不同答案（一处说完成、一处说失败）。
 *
 * 所以这里只做两件事：
 *
 *  1. `emptyAnalysisStatus()` 定义状态字段（存进 store，任何面板可读）；
 *  2. `describeAnalysisStatus()` 把状态翻成**同一套**文案/颜色/图标/aria。
 *
 * 状态机本身在 `store.js`（beginSolve / completeSolve / failSolve / markStale /
 * resetAnalysisStatus），因为它要和文档事件、结果快照一起原子地更新。
 *
 * 这是**呈现层**状态：不改文档、不改求解器、不伪造百分比。求解中只报不确定
 * 进度（`progress: true`），因为没有拿到逐工况进度——P1 的结构化日志/SSE
 * 进度另做。
 */

import { formatDisplayNumber } from './display-number.js'
import { t } from './i18n.js'

/**
 * 六个用户能区分的阶段。`done` 允许同时有 warning（不等于失败）；
 * `cancelled` 是**用户主动停止**（P9 取消），不是失败。
 */
export const ANALYSIS_PHASES = Object.freeze([
  'idle',
  'solving',
  'done',
  'failed',
  'stale',
  'cancelled',
])

/** 图标：与文案同源，读屏通过 `iconLabel` 得到同一句话。 */
const PHASE_ICONS = Object.freeze({
  idle: '○',
  solving: '…',
  done: '✓',
  failed: '✕',
  stale: '◷',
  cancelled: '⊘',
})

/** 状态色只用外壳已有的深色主题变量（见 bio-ui 的 `--bio-ok` 等）。 */
const PHASE_TONES = Object.freeze({
  idle: 'muted',
  solving: 'info',
  done: 'ok',
  failed: 'error',
  stale: 'muted',
  cancelled: 'warn',
})

/** 有限数字；字符串 / NaN / Infinity 一律视为"不知道"。 */
function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 非负整数计数；非法值归 0（计数只是展示，不让坏数据把状态搞崩）。 */
function count(value) {
  const number = finiteNumber(value)
  return number === undefined ? 0 : Math.max(0, Math.trunc(number))
}

/**
 * 初始状态。
 *
 * `updatedAt` 用 0 而不是 `Date.now()`：模块加载时求值一次会污染测试，
 * 而"什么时候变过"只由状态迁移写入。
 */
export function emptyAnalysisStatus() {
  return {
    phase: 'idle',
    /** 本次请求开始时刻（ms epoch）；idle 时为 null。 */
    startedAt: null,
    /** 最近一次成功求解的耗时；失败/过期时为 null（不展示旧数字）。 */
    elapsedMs: null,
    /** 数据源能告诉我们的工况总数；拿不到就是 null，不编造。 */
    totalCases: null,
    /** 已拿到结果的工况数；P0 没有逐工况进度，成功时等于 totalCases。 */
    completedCases: null,
    /** 文档校验问题里的 warning / error 计数；`issuesKnown` 为假时两者仅供参考。 */
    warnings: 0,
    errors: 0,
    issuesKnown: false,
    /** 失败原文（服务端消息）或过期原因；不改写。 */
    message: null,
    /** 单工况求解时的工况名（给 aria / tooltip 补充上下文）。 */
    caseName: null,
    updatedAt: 0,
  }
}

/** 状态语义是否相同（忽略 `updatedAt`，否则"同一状态"永远不等）。 */
export function analysisStatusEquals(left, right) {
  if (left === right) return true
  if (left === null || right === null || left === undefined || right === undefined) return false
  return (
    left.phase === right.phase &&
    left.startedAt === right.startedAt &&
    left.elapsedMs === right.elapsedMs &&
    left.totalCases === right.totalCases &&
    left.completedCases === right.completedCases &&
    left.warnings === right.warnings &&
    left.errors === right.errors &&
    left.issuesKnown === right.issuesKnown &&
    left.message === right.message &&
    left.caseName === right.caseName
  )
}

/**
 * 统计问题清单的严重度。
 *
 * 只有 `error` / `warning` / `info` 三个已知级别；未知级别计入 `other`
 * **不并入任何一档**——把未知显示成 info 会让"新增了一个更严重的级别"
 * 看起来像零问题。畸形条目（`null` / 字符串 / 缺 severity）同样只计入 other。
 *
 * 放在本模块而不是 `analysis-commands.js`：store 也要读它（文档一变就要更新
 * 警告计数），而 store 不能反过来 import 命令层（那会形成环）。
 *
 * @param {unknown} issues
 * @returns {{ error: number, warning: number, info: number, other: number }}
 */
export function countIssueSeverities(issues) {
  const counts = { error: 0, warning: 0, info: 0, other: 0 }
  for (const issue of Array.isArray(issues) ? issues : []) {
    const severity = issue !== null && typeof issue === 'object' ? issue.severity : undefined
    if (severity === 'error' || severity === 'warning' || severity === 'info') {
      counts[severity] += 1
    } else {
      counts.other += 1
    }
  }
  return counts
}

/**
 * 耗时文案：短求解用 ms，长求解用 s。
 *
 * 不在这里做 i18n：单位是工程习惯的一部分（ms/s 在中英文里都这样写），
 * 而"0.42s"与"420 ms"是同一个数，没必要为它多两条词条。
 */
export function formatElapsed(elapsedMs) {
  const ms = finiteNumber(elapsedMs)
  if (ms === undefined || ms < 0) return ''
  if (ms < 1000) return `${formatDisplayNumber(Math.round(ms))} ms`
  // 秒级耗时最多 3 位有效数字：1.23 s / 123 s，避免 123.456789 s 撑开状态栏。
  return `${formatDisplayNumber(ms / 1000, { significantDigits: 3 })} s`
}

/** 从结果里取"总工况数/完成工况数"；形状不认识就返回 null（不知道）。 */
export function runCaseTotals(run) {
  const cases = run?.result?.cases
  if (cases === null || cases === undefined || typeof cases !== 'object') {
    return { totalCases: null, completedCases: null }
  }
  const total = Object.keys(cases).length
  return { totalCases: total, completedCases: total }
}

/**
 * 状态 → 呈现数据（文案、图标、颜色、aria、点击提示）。
 *
 * 所有界面（底栏胶囊 / 功能区按钮 / 结果 banner）都读这一份，避免各处
 * 自己拼"求解完成"还是"完成"。
 *
 * @param {object|undefined|null} status `store.state.analysisStatus`
 */
export function describeAnalysisStatus(status) {
  const rawPhase = status?.phase
  const phase = ANALYSIS_PHASES.includes(rawPhase) ? rawPhase : 'idle'
  const warnings = count(status?.warnings)
  const errors = count(status?.errors)
  const elapsed = finiteNumber(status?.elapsedMs)
  const elapsedText = formatElapsed(elapsed)
  const message =
    typeof status?.message === 'string' && status.message.length > 0 ? status.message : null
  const totalCases = finiteNumber(status?.totalCases)
  const caseName =
    typeof status?.caseName === 'string' && status.caseName !== '' ? status.caseName : null

  if (phase === 'solving') {
    const casesText =
      totalCases !== null && totalCases > 0
        ? t('workbench.analysis.status.solving-cases', { count: Math.trunc(totalCases) })
        : ''
    const label = caseName
      ? t('workbench.analysis.status.solving-case', { case: caseName })
      : t('workbench.analysis.status.solving')
    return {
      phase,
      tone: PHASE_TONES[phase],
      icon: PHASE_ICONS[phase],
      iconLabel: label,
      label,
      meta: casesText,
      ribbonTitle: casesText
        ? t('workbench.analysis.status.ribbon-solving-cases', { count: Math.trunc(totalCases) })
        : t('workbench.analysis.status.ribbon-solving'),
      ariaLive: 'polite',
      progress: true,
      ariaLabel: label,
      title: casesText === '' ? label : `${label}（${casesText}）`,
      warnings,
      errors,
      message,
      elapsedMs: elapsed,
    }
  }

  if (phase === 'done') {
    const warned = warnings > 0
    const tone = warned ? 'warn' : 'ok'
    const warningText = warned
      ? t('workbench.analysis.status.warning-meta', { count: warnings })
      : ''
    const meta = [warningText, elapsedText].filter((part) => part !== '').join(' · ')
    const label = warned
      ? t('workbench.analysis.status.done-warning', { count: warnings })
      : t('workbench.analysis.status.done')
    return {
      phase,
      tone,
      icon: warned ? '⚠' : PHASE_ICONS.done,
      iconLabel: label,
      label,
      meta,
      ribbonTitle: warned
        ? t('workbench.analysis.status.ribbon-warning', {
            count: warnings,
            time: elapsedText,
          })
        : t('workbench.analysis.status.ribbon-done', { time: elapsedText }),
      ariaLive: 'polite',
      progress: false,
      ariaLabel: [label, meta].filter((part) => part !== '').join('，'),
      title: meta === '' ? label : `${label} · ${meta}`,
      warnings,
      errors,
      message,
      elapsedMs: elapsed,
    }
  }

  if (phase === 'failed') {
    const label = t('workbench.analysis.status.failed')
    return {
      phase,
      tone: PHASE_TONES.failed,
      icon: PHASE_ICONS.failed,
      iconLabel: label,
      label,
      meta: errors > 0 ? t('workbench.analysis.status.error-meta', { count: errors }) : '',
      ribbonTitle: t('workbench.analysis.status.ribbon-failed'),
      ariaLive: 'assertive',
      progress: false,
      ariaLabel: message === null ? label : `${label}：${message}`,
      title: message === null ? label : message,
      warnings,
      errors,
      message,
      elapsedMs: elapsed,
    }
  }

  if (phase === 'cancelled') {
    const label = t('workbench.analysis.status.cancelled')
    // 取消是用户意图：aria-live 用 polite（不是 alert），也没有错误计数。
    return {
      phase,
      tone: PHASE_TONES.cancelled,
      icon: PHASE_ICONS.cancelled,
      iconLabel: label,
      label,
      meta: elapsedText,
      ribbonTitle: t('workbench.analysis.status.ribbon-cancelled'),
      ariaLive: 'polite',
      progress: false,
      ariaLabel: elapsedText === '' ? label : `${label}（${elapsedText}）`,
      title: elapsedText === '' ? label : `${label} · ${elapsedText}`,
      warnings,
      errors,
      message,
      elapsedMs: elapsed,
    }
  }

  if (phase === 'stale') {
    const label = t('workbench.analysis.status.stale')
    const meta = t('workbench.analysis.status.stale-meta')
    return {
      phase,
      tone: PHASE_TONES.stale,
      icon: PHASE_ICONS.stale,
      iconLabel: label,
      label,
      meta,
      ribbonTitle: t('workbench.analysis.status.ribbon-stale'),
      ariaLive: 'polite',
      progress: false,
      ariaLabel: `${label}（${meta}）`,
      title: message === null ? `${label}（${meta}）` : `${label}（${meta}）：${message}`,
      warnings,
      errors,
      message,
      elapsedMs: elapsed,
    }
  }

  const label = t('workbench.analysis.status.idle')
  return {
    phase: 'idle',
    tone: PHASE_TONES.idle,
    icon: PHASE_ICONS.idle,
    iconLabel: label,
    label,
    meta: '',
    ribbonTitle: t('workbench.analysis.status.ribbon-idle'),
    ariaLive: 'polite',
    progress: false,
    ariaLabel: label,
    title: label,
    warnings,
    errors,
    message,
    elapsedMs: elapsed,
  }
}

/**
 * 状态栏状态项的**一行文案**（P7.14：求解状态从功能区搬进状态栏）。
 *
 * 与功能区按钮的区别：状态栏没有图标槽，所以把"发生了什么"与"多久/几条警告"
 * 都压进这一行；`ribbonTitle` 里 idle 是"求解状态"（功能区按钮需要说明自己
 * 是什么），状态栏则需要直接说"尚未求解"——否则用户不知道那一格在讲什么。
 *
 * 文案来源仍是 {@link describeAnalysisStatus}：底栏胶囊、结果 banner 与这里
 * 共用同一套 label/meta，不会出现"一处说完成、一处说失败"。
 *
 * @param {object|undefined|null} status `store.state.analysisStatus`
 * @returns {string}
 */
export function analysisStatusItemText(status) {
  const described = describeAnalysisStatus(status)
  // done + warning：label 已经是「求解完成 · N 条警告」，而 meta 的前半段又是
  // 「N 条警告」——再拼一次会得到"2 条警告 · 2 条警告"。这里只补耗时。
  if (described.phase === 'done' && described.warnings > 0) {
    const elapsedText = formatElapsed(described.elapsedMs)
    return elapsedText === '' ? described.label : `${described.label} · ${elapsedText}`
  }
  return described.meta === '' ? described.label : `${described.label} · ${described.meta}`
}
