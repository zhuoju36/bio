/**
 * 荷载面板：**三级** 样式 → 工况 → 组合。
 *
 * 为什么必须分三级显示：ADR-0017 把荷载拆成三层，正是为了让"同一批风荷载
 * 在风载工况、标准组合、施工工况里按不同系数复用"。只显示工况里的展开结果，
 * 用户就看不出来那几份荷载其实是**同一个样式**——改样式时以为只改了一处。
 *
 * 因此每个样式都列出"被哪些工况、以什么系数引用"；引用数为 2 以上时标出
 * 「被 N 个工况复用」。这是本面板的核心信息，不是附加说明。
 *
 * 所有引用都可能悬空（文档被外部编辑/截断）：悬空时显示
 * 「样式 #99（不在文档中）」，**不静默丢**——静默丢会让用户以为组合里没有这一项。
 */

import { createPanel } from './panel.js'
import { store as defaultStore } from './store.js'
import { HEADING_STYLE, LIST_STYLE, NOTE_STYLE, SUBHEADING_STYLE } from './styles.js'
import {
  toDisplayForce,
  toDisplayLineLoad,
  toDisplayMoment,
  toDisplaySurfaceLoad,
} from './units.js'
import { h } from './vdom.js'

const LOAD_CASE_KIND_LABELS = {
  dead: '恒载',
  live: '活载',
  wind: '风载',
  snow: '雪载',
  seismic: '地震',
  temperature: '温度',
  prestress: '预应力',
  moving: '移动荷载',
}

const LOAD_COMBINATION_KIND_LABELS = {
  fundamental: '基本组合',
  characteristic: '标准组合',
  'quasi-permanent': '准永久组合',
  accidental: '偶然组合',
}

const DIRECTION_LABELS = {
  'local-x': '局部 X',
  'local-y': '局部 Y',
  'local-z': '局部 Z',
  'global-X': '整体 X',
  'global-Y': '整体 Y',
  'global-Z': '整体 Z',
}

function labelFor(map, key) {
  return map[key] ?? (typeof key === 'string' ? key : '未知')
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 引用系数：**缺省**按契约视为 1；但给了非法值（NaN/Infinity）时原样保留，
 * 不能替它改成 1——那会把坏数据洗成"合法的 1 倍荷载"。
 */
function factorOf(reference) {
  return reference?.factor === undefined ? 1 : reference.factor
}

/**
 * 系数文本。`fallback` 区分两类字段：
 *  - 工况对样式的引用：`factor` 可省略（缺省 1）；
 *  - 组合对工况的分项系数：`factor` 必填，缺失显示破折号。
 */
function factorText(value, fallback) {
  const factor = finiteNumber(value)
  if (factor !== undefined) return String(factor)
  return value === undefined ? fallback : '—'
}

/** 一条荷载的可读摘要（单位在 units.js 里换算）。 */
export function describeLoad(load) {
  if (load === null || load === undefined) return '空荷载条目'
  if (load.kind === 'nodal') {
    const components = load.components ?? {}
    const parts = []
    for (const key of ['fx', 'fy', 'fz']) {
      if (components[key] !== undefined) parts.push(`${key}=${toDisplayForce(components[key])}`)
    }
    for (const key of ['mx', 'my', 'mz']) {
      if (components[key] !== undefined) parts.push(`${key}=${toDisplayMoment(components[key])}`)
    }
    const point = `构件 #${String(load.member ?? '?')} ${String(load.end ?? '?')} 端`
    return `${point} · ${parts.length === 0 ? '无分量' : parts.join(' · ')}`
  }
  if (load.kind === 'line') {
    return (
      `构件 #${String(load.member ?? '?')} · ${labelFor(DIRECTION_LABELS, load.direction)} · ` +
      toDisplayLineLoad(load.q)
    )
  }
  if (load.kind === 'surface') {
    return (
      `构件 #${String(load.member ?? '?')} · ${labelFor(DIRECTION_LABELS, load.direction)} · ` +
      toDisplaySurfaceLoad(load.q)
    )
  }
  return `未知荷载类型「${String(load.kind)}」`
}

/**
 * 纯函数：视图状态 → 三级荷载视图数据。
 *
 * 反向索引（样式 → 引用的工况）与正向解析（工况/组合 → 被引用实体）都在这里算，
 * 渲染层只负责摆位置；测试因此可以断言"哪个样式被哪几个工况复用"。
 */
export function buildLoads(view) {
  const document = view?.document
  if (document === null || document === undefined) {
    return {
      empty: true,
      message: view?.documentError ?? '尚未打开项目文档，无法显示荷载。',
      summary: '',
      patterns: [],
      cases: [],
      combinations: [],
    }
  }

  const patterns = asArray(document.patterns)
  const loadCases = asArray(document.loadCases)
  const combinations = asArray(document.loadCombinations)

  const patternById = new Map()
  for (const pattern of patterns) {
    const id = finiteNumber(pattern?.id)
    if (id !== undefined) patternById.set(id, pattern)
  }
  const caseById = new Map()
  for (const loadCase of loadCases) {
    const id = finiteNumber(loadCase?.id)
    if (id !== undefined) caseById.set(id, loadCase)
  }

  /** 样式 id → 引用它的工况（文档顺序）。 */
  const reuse = new Map()
  for (const loadCase of loadCases) {
    for (const reference of asArray(loadCase?.patterns)) {
      const patternId = finiteNumber(reference?.patternId)
      if (patternId === undefined) continue
      const list = reuse.get(patternId) ?? []
      list.push({
        caseId: finiteNumber(loadCase?.id),
        caseName: String(loadCase?.name ?? `#${String(loadCase?.id ?? '?')}`),
        factor: factorOf(reference),
      })
      reuse.set(patternId, list)
    }
  }

  const patternViews = patterns.map((pattern) => {
    const id = finiteNumber(pattern?.id)
    return {
      pattern,
      loads: asArray(pattern?.loads),
      selfWeightMultiplier: finiteNumber(pattern?.selfWeightMultiplier),
      reusedBy: id === undefined ? [] : (reuse.get(id) ?? []),
    }
  })

  const caseViews = loadCases.map((loadCase) => ({
    loadCase,
    references: asArray(loadCase?.patterns).map((reference) => {
      const patternId = finiteNumber(reference?.patternId)
      return {
        reference,
        patternId,
        pattern: patternId === undefined ? undefined : patternById.get(patternId),
        factor: factorOf(reference),
      }
    }),
  }))

  const combinationViews = combinations.map((combination) => ({
    combination,
    kindLabel: labelFor(LOAD_COMBINATION_KIND_LABELS, combination?.kind),
    factors: asArray(combination?.factors).map((factor) => {
      const caseId = finiteNumber(factor?.caseId)
      return {
        factor,
        caseId,
        loadCase: caseId === undefined ? undefined : caseById.get(caseId),
        value: factor?.factor,
      }
    }),
  }))

  return {
    empty: false,
    message: '',
    summary: `${patterns.length} 个样式 · ${loadCases.length} 个工况 · ${combinations.length} 个组合`,
    patterns: patternViews,
    cases: caseViews,
    combinations: combinationViews,
  }
}

function renderPatternItem(entry) {
  const pattern = entry.pattern
  const id = finiteNumber(pattern?.id) ?? '?'
  const reused = entry.reusedBy.length
  const heading = `${String(pattern?.name ?? '未命名样式')} · ${labelFor(
    LOAD_CASE_KIND_LABELS,
    pattern?.kind,
  )} #${id}`

  const meta = [`${entry.loads.length} 条荷载`]
  if (entry.selfWeightMultiplier !== undefined && entry.selfWeightMultiplier !== 0) {
    meta.push(`自重系数 ${String(entry.selfWeightMultiplier)}`)
  }

  return h(
    'section',
    {
      class: `bio-load-pattern${reused > 1 ? ' is-reused' : ''}`,
      dataset: { patternId: String(id) },
    },
    h('h5', { style: SUBHEADING_STYLE }, heading),
    h('p', { style: NOTE_STYLE }, meta.join(' · ')),
    h(
      'ul',
      { style: LIST_STYLE },
      ...entry.loads.map((load) => h('li', { style: NOTE_STYLE }, describeLoad(load))),
    ),
    reused === 0
      ? h('p', { style: NOTE_STYLE }, '未被任何工况引用。')
      : h(
          'p',
          { style: NOTE_STYLE },
          `被 ${reused} 个工况引用：` +
            entry.reusedBy.map((item) => `${item.caseName} ×${factorText(item.factor, '1')}`).join('、'),
        ),
  )
}

function renderCaseItem(entry) {
  const loadCase = entry.loadCase
  const id = finiteNumber(loadCase?.id) ?? '?'
  return h(
    'section',
    { class: 'bio-load-case', dataset: { caseId: String(id) } },
    h('h5', { style: SUBHEADING_STYLE }, `${String(loadCase?.name ?? '未命名工况')} #${id}`),
    h('p', { style: NOTE_STYLE }, `引用 ${entry.references.length} 个荷载样式`),
    h(
      'ul',
      { style: LIST_STYLE },
      ...entry.references.map((item) => {
        const name =
          item.pattern === undefined
            ? `样式 #${String(item.patternId ?? '?')}（不在文档中）`
            : `${String(item.pattern.name ?? '未命名样式')} #${String(item.pattern.id)}`
        return h('li', { style: NOTE_STYLE }, `${name} ×${factorText(item.factor, '1')}`)
      }),
    ),
  )
}

function renderCombinationItem(entry) {
  const combination = entry.combination
  const id = finiteNumber(combination?.id) ?? '?'
  return h(
    'section',
    { class: 'bio-load-combination', dataset: { combinationId: String(id) } },
    h(
      'h5',
      { style: SUBHEADING_STYLE },
      `${String(combination?.name ?? '未命名组合')} · ${entry.kindLabel} #${id}`,
    ),
    h('p', { style: NOTE_STYLE }, `${entry.factors.length} 个工况`),
    h(
      'ul',
      { style: LIST_STYLE },
      ...entry.factors.map((item) => {
        const name =
          item.loadCase === undefined
            ? `工况 #${String(item.caseId ?? '?')}（不在文档中）`
            : `${String(item.loadCase.name ?? '未命名工况')} #${String(item.loadCase.id)}`
        return h('li', { style: NOTE_STYLE }, `${name} ×${factorText(item.value, '—')}`)
      }),
    ),
  )
}

/** 纯函数：视图状态 → 荷载面板 vnode。 */
export function renderLoads(view) {
  const loads = buildLoads(view)
  if (loads.empty) {
    return h(
      'section',
      { class: 'bio-loads' },
      h('h3', { style: HEADING_STYLE }, '荷载'),
      h('p', { style: NOTE_STYLE }, loads.message),
    )
  }

  return h(
    'section',
    { class: 'bio-loads' },
    h('h3', { style: HEADING_STYLE }, '荷载（样式 → 工况 → 组合）'),
    h('p', { style: NOTE_STYLE }, loads.summary),

    h('h4', { style: SUBHEADING_STYLE }, `① 荷载样式（${loads.patterns.length}）`),
    loads.patterns.length === 0
      ? h('p', { style: NOTE_STYLE }, '没有荷载样式。')
      : h('div', null, ...loads.patterns.map(renderPatternItem)),

    h('h4', { style: SUBHEADING_STYLE }, `② 荷载工况（${loads.cases.length}）`),
    loads.cases.length === 0
      ? h('p', { style: NOTE_STYLE }, '没有荷载工况。')
      : h('div', null, ...loads.cases.map(renderCaseItem)),

    h('h4', { style: SUBHEADING_STYLE }, `③ 荷载组合（${loads.combinations.length}）`),
    loads.combinations.length === 0
      ? h('p', { style: NOTE_STYLE }, '没有荷载组合。')
      : h('div', null, ...loads.combinations.map(renderCombinationItem)),
  )
}

/** 造一个绑定指定 store 的荷载面板（测试用）。 */
export function createLoadsPanel(store) {
  return createPanel({
    id: 'struct-workbench.loads',
    title: '荷载',
    slot: 'right',
    group: 'analysis',
    order: 20,
    icon: '≡',
    store,
    render: renderLoads,
  })
}

/** 客户端插件注册的荷载面板（右栏"分析"组）。 */
export const loadsPanel = createLoadsPanel(defaultStore)
