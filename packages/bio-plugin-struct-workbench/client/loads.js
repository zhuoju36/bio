/**
 * 荷载面板：**三级** 样式 → 工况 → 组合，**可编辑**。
 *
 * 为什么必须分三级显示：ADR-0017 把荷载拆成三层，正是为了让"同一批风荷载
 * 在风载工况、标准组合、施工工况里按不同系数复用"。只显示工况里的展开结果，
 * 用户就看不出来那几份荷载其实是**同一个样式**——改样式时以为只改了一处。
 *
 * 因此每个样式都列出"被哪些工况、以什么系数引用"；引用数为 2 以上时标出
 * 「被 N 个工况复用」。这是本面板的核心信息，不是附加说明。
 *
 * ## 本版：从只读变为可编辑
 *
 * 此前面板只回答"现在有哪些荷载"；现在每一层都有入口：
 *
 * | 位置 | 按钮 | 落点 |
 * |---|---|---|
 * | 样式标题行 | `+ 新建样式` / `复制样式` / `删除样式` | `POST /api/struct/patterns` |
 * | 每条荷载 | `编辑` / `删除` | `POST /api/struct/loads` |
 * | 工况行 | `新建工况` / `编辑` / `删除` | `POST /api/struct/load-cases` |
 * | 组合行 | `新建组合` / `编辑` / `删除` | `POST /api/struct/load-combinations` |
 *
 * 所有写操作最终都由服务端 `edit()` 执行（可撤销、发 `struct/document-changed`），
 * 面板只负责发请求、显示服务端返回的中文错误、成功后重读快照。
 *
 * ## 删除的确认与保护
 *
 * 每条荷载 / 每个样式 / 工况 / 组合删除前都问一句（`options.confirm` 可注入，
 * 测试因此不依赖 `window.confirm`）。**仍被上层引用时由服务端拒绝**并给引用数
 * 与引用者清单——面板不做第二套判断：两套判断迟早给出不同答案。
 *
 * 所有引用都可能悬空（文档被外部编辑/截断）：悬空时显示
 * 「样式 #99（不在文档中）」，**不静默丢**——静默丢会让用户以为组合里没有这一项。
 */

import { createPanel } from './panel.js'
import { store as defaultStore } from './store.js'
import { LIST_STYLE, NOTE_STYLE, SUBHEADING_STYLE } from './styles.js'
import {
  LOAD_CASE_KIND_LABELS,
  LOAD_COMBINATION_KIND_LABELS,
  LOAD_DIRECTION_LABELS,
  labelFor,
} from './labels.js'
import { openLoadEditorDialog, openPatternDialog } from './load-editor-dialog.js'
// 工况 / 组合对话框在 P3 换成了 v4 版本（`case-dialog.js` / `combination-dialog.js`）。
// 旧 `load-editor-dialog.js` 的 `openCaseDialog` 写的是 v3 的 `patterns` 字段——
// 从右栏「荷载」面板进去会产出 v4 不合法的文档（P4 时被发现）。
import { openCaseDialog } from './case-dialog.js'
import { openCombinationDialog } from './combination-dialog.js'
import {
  toDisplayForce,
  toDisplayLineLoad,
  toDisplayMoment,
  toDisplaySurfaceLoad,
} from './units.js'
import { h } from './vdom.js'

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
      `构件 #${String(load.member ?? '?')} · ${labelFor(LOAD_DIRECTION_LABELS, load.direction)} · ` +
      toDisplayLineLoad(load.q)
    )
  }
  if (load.kind === 'surface') {
    return (
      `构件 #${String(load.member ?? '?')} · ${labelFor(LOAD_DIRECTION_LABELS, load.direction)} · ` +
      toDisplaySurfaceLoad(load.q)
    )
  }
  return `未知荷载类型「${String(load.kind)}」`
}

/**
 * 纯函数：视图状态 → 三级荷载视图数据。
 *
 * `allEmpty`（三级都是 0 条）单独给出来，让渲染层把三段"各说一遍没有"的
 * 空态收成一句提示 + 一个入口（审计条目 ⑤）；只要有任何一层非空，
 * 仍按 ①/②/③ 三段显示——那时"哪几层还缺"才是有效信息。
 *
 * 反向索引（样式 → 引用的工况）与正向解析（工况/组合 → 被引用实体）都在这里算，
 * 渲染层只负责摆位置；测试因此可以断言"哪个样式被哪几个工况复用"。
 * `loadEntries` 额外带**下标**：荷载按下标寻址，编辑/删除按钮必须知道位置。
 */
export function buildLoads(view) {
  const document = view?.document
  if (document === null || document === undefined) {
    return {
      empty: true,
      allEmpty: false,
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
    const loads = asArray(pattern?.loads)
    return {
      pattern,
      id,
      loads,
      loadEntries: loads.map((load, index) => ({ load, index })),
      selfWeightMultiplier: finiteNumber(pattern?.selfWeightMultiplier),
      reusedBy: id === undefined ? [] : (reuse.get(id) ?? []),
    }
  })

  const caseViews = loadCases.map((loadCase) => ({
    loadCase,
    id: finiteNumber(loadCase?.id),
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
    id: finiteNumber(combination?.id),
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
    allEmpty: patterns.length === 0 && loadCases.length === 0 && combinations.length === 0,
    message: '',
    summary: `${patterns.length} 个样式 · ${loadCases.length} 个工况 · ${combinations.length} 个组合`,
    patterns: patternViews,
    cases: caseViews,
    combinations: combinationViews,
  }
}

/* ─────────────────────── 写操作（服务端 edit()） ─────────────────────── */

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function notifyError(view, message) {
  view?.api?.notify?.(message, 'error')
}

/** 删除/覆盖前的确认；测试可注入 `view.confirm`，没有界面时默认允许。 */
function requestConfirm(view, message) {
  if (typeof view?.confirm === 'function') return view.confirm(message) === true
  if (typeof globalThis.confirm === 'function') return globalThis.confirm(message) === true
  return true
}

/** 写成功后重读快照并重画（SSE 也会来一次，但不等它）。 */
async function afterMutation(view) {
  const source = view?.source
  if (source !== null && source !== undefined && typeof source.reload === 'function') {
    try {
      await source.reload()
    } catch {
      // 写已成功；刷新失败由下一次事件补偿，不把成功报成失败。
    }
  }
  view?.refresh?.()
}

function requireSource(view, method, feature) {
  const source = view?.source
  if (source === null || source === undefined || typeof source[method] !== 'function') {
    notifyError(
      view,
      `${feature}需要宿主提供 ${method} 接口；当前数据源没有升级端点，编辑按钮不可用。`,
    )
    return undefined
  }
  return source
}

async function removeLoad(view, patternId, loadIndex, label) {
  if (!requestConfirm(view, `确定删除${label}？`)) return
  const source = requireSource(view, 'saveLoad', '删除荷载')
  if (source === undefined) return
  let result
  try {
    result = await source.saveLoad({ action: 'remove', patternId, loadIndex })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result?.ok !== true) {
    notifyError(view, result?.error?.message ?? '删除荷载失败，但服务端没有给出原因。')
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.('荷载已删除（Ctrl+Z 撤销）')
}

async function removePattern(view, pattern) {
  const label = `荷载样式「${String(pattern?.name ?? '未命名样式')}」`
  if (!requestConfirm(view, `确定删除${label}？`)) return
  const source = requireSource(view, 'savePattern', '删除荷载样式')
  if (source === undefined) return
  let result
  try {
    result = await source.savePattern({ action: 'remove', patternId: pattern?.id })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result?.ok !== true) {
    // 被工况引用时消息里带引用数与工况名；面板原样显示，不自己判断。
    notifyError(view, result?.error?.message ?? '删除荷载样式失败，但服务端没有给出原因。')
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(`已删除${label}（Ctrl+Z 撤销）`)
}

async function removeCase(view, loadCase) {
  const label = `荷载工况「${String(loadCase?.name ?? '未命名工况')}」`
  if (!requestConfirm(view, `确定删除${label}？`)) return
  const source = requireSource(view, 'saveCase', '删除荷载工况')
  if (source === undefined) return
  let result
  try {
    result = await source.saveCase({ action: 'remove', caseId: loadCase?.id })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result?.ok !== true) {
    notifyError(view, result?.error?.message ?? '删除荷载工况失败，但服务端没有给出原因。')
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(`已删除${label}（Ctrl+Z 撤销）`)
}

async function removeCombination(view, combination) {
  const label = `荷载组合「${String(combination?.name ?? '未命名组合')}」`
  if (!requestConfirm(view, `确定删除${label}？`)) return
  const source = requireSource(view, 'saveCombination', '删除荷载组合')
  if (source === undefined) return
  let result
  try {
    result = await source.saveCombination({ action: 'remove', combinationId: combination?.id })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result?.ok !== true) {
    notifyError(view, result?.error?.message ?? '删除荷载组合失败，但服务端没有给出原因。')
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(`已删除${label}（Ctrl+Z 撤销）`)
}

/* ─────────────────────────── 渲染 ─────────────────────────── */

function smallButton(className, text, onClick, title) {
  return h(
    'button',
    {
      class: `bio-load-action ${className}`,
      title: title ?? text,
      style:
        'height:20px;padding:0 6px;border:1px solid #26313d;border-radius:3px;' +
        'background:#121922;color:#d8e2ec;font-size:11px;cursor:pointer',
      onClick,
    },
    text,
  )
}

/** 打开「施加荷载」窗口的公共入口（预填目标 / 编辑既有条目）。 */
function openLoadDialog(view, options = {}) {
  const api = view?.api
  if (api === null || api === undefined || typeof api.openDialog !== 'function') {
    notifyError(view, '当前宿主没有提供对话框能力（api.openDialog），无法打开荷载编辑窗口。')
    return
  }
  try {
    openLoadEditorDialog(api, {
      source: view.source,
      target:
        options.target ??
        (view.selection?.kind === 'member' ? { kind: 'member', id: view.selection.id } : undefined),
      initial: options.initial,
      confirm: view.confirm,
      onChanged: () => view?.refresh?.(),
    })
  } catch (error) {
    notifyError(view, `荷载编辑窗口打不开：${messageOf(error)}`)
  }
}

function renderPatternItem(view, entry) {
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
    h(
      'div',
      {
        class: 'bio-load-pattern-head',
        style: 'display:flex;align-items:center;gap:4px;flex-wrap:wrap',
      },
      h('h5', { style: `${SUBHEADING_STYLE};flex:1 1 auto;margin:0` }, heading),
      smallButton('bio-load-pattern-new', '+ 新建样式', () => {
        openPatternDialog(view.api, {
          source: view.source,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-pattern-copy', '复制样式', () => {
        openPatternDialog(view.api, {
          source: view.source,
          copyOf: pattern,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-pattern-delete', '删除样式', () => {
        void removePattern(view, pattern)
      }),
    ),
    h('p', { style: NOTE_STYLE }, meta.join(' · ')),
    h(
      'ul',
      { style: LIST_STYLE },
      ...entry.loadEntries.map((entryLoad) =>
        h(
          'li',
          {
            class: `bio-load-item${
              view?.loadSelection?.kind === 'load' &&
              view.loadSelection.patternId === entry.id &&
              view.loadSelection.loadIndex === entryLoad.index
                ? ' is-selected'
                : ''
            }`,
            // 选中态用底色标出来：Ribbon「删除荷载」删的就是这一条，
            // 没有可见反馈时用户无法确认命令会删哪一行。
            style:
              'display:flex;align-items:center;gap:4px;flex-wrap:wrap;' +
              (view?.loadSelection?.kind === 'load' &&
              view.loadSelection.patternId === entry.id &&
              view.loadSelection.loadIndex === entryLoad.index
                ? 'background:#17384a;border-radius:3px;padding:1px 3px'
                : ''),
            dataset: {
              patternId: String(entry.id),
              loadIndex: String(entryLoad.index),
            },
            onClick: (event) => {
              // 点「编辑 / 删除」按钮是按钮自己的动作，不该顺带切换选中。
              if (event?.target?.tagName === 'BUTTON') return
              view?.onSelectLoad?.({
                kind: 'load',
                patternId: entry.id,
                loadIndex: entryLoad.index,
              })
            },
          },
          h('span', { style: 'flex:1 1 auto' }, describeLoad(entryLoad.load)),
          smallButton('bio-load-edit', '编辑', () => {
            openLoadDialog(view, {
              initial: {
                patternId: entry.id,
                loadIndex: entryLoad.index,
                load: entryLoad.load,
              },
            })
          }),
          smallButton('bio-load-remove', '删除', () => {
            void removeLoad(view, entry.id, entryLoad.index, describeLoad(entryLoad.load))
          }),
        ),
      ),
    ),
    entry.loads.length === 0
      ? h(
          'p',
          { style: NOTE_STYLE },
          '该样式还没有荷载。点该样式行的「编辑」入口或使用功能区「施加荷载」添加一条。',
        )
      : null,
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

function renderCaseItem(view, entry) {
  const loadCase = entry.loadCase
  const id = finiteNumber(loadCase?.id) ?? '?'
  return h(
    'section',
    { class: 'bio-load-case', dataset: { caseId: String(id) } },
    h(
      'div',
      { style: 'display:flex;align-items:center;gap:4px;flex-wrap:wrap' },
      h(
        'h5',
        { style: `${SUBHEADING_STYLE};flex:1 1 auto;margin:0` },
        `${String(loadCase?.name ?? '未命名工况')} #${id}`,
      ),
      smallButton('bio-load-case-new', '+ 新建工况', () => {
        openCaseDialog(view.api, {
          source: view.source,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-case-edit', '编辑', () => {
        openCaseDialog(view.api, {
          source: view.source,
          loadCase,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-case-delete', '删除', () => {
        void removeCase(view, loadCase)
      }),
    ),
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

function renderCombinationItem(view, entry) {
  const combination = entry.combination
  const id = finiteNumber(combination?.id) ?? '?'
  return h(
    'section',
    { class: 'bio-load-combination', dataset: { combinationId: String(id) } },
    h(
      'div',
      { style: 'display:flex;align-items:center;gap:4px;flex-wrap:wrap' },
      h(
        'h5',
        { style: `${SUBHEADING_STYLE};flex:1 1 auto;margin:0` },
        `${String(combination?.name ?? '未命名组合')} · ${entry.kindLabel} #${id}`,
      ),
      smallButton('bio-load-combination-new', '+ 新建组合', () => {
        openCombinationDialog(view.api, {
          source: view.source,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-combination-edit', '编辑', () => {
        openCombinationDialog(view.api, {
          source: view.source,
          combination,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-combination-delete', '删除', () => {
        void removeCombination(view, combination)
      }),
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
      h('p', { style: NOTE_STYLE }, loads.message),
    )
  }

  // 三级全空：三段"各说一遍没有"占满右栏，信息量却只有一句话。收成
  // 一句可操作的提示 + 唯一有意义的入口（审计条目 ⑤）。
  if (loads.allEmpty) {
    return h(
      'section',
      { class: 'bio-loads' },
      h('p', { style: NOTE_STYLE }, '还没有荷载数据：先建一个荷载样式，再建工况和组合。'),
      h(
        'div',
        { class: 'bio-loads-pattern-actions' },
        smallButton('bio-load-new-pattern', '+ 新建样式', () => {
          openPatternDialog(view.api, {
            source: view.source,
            confirm: view.confirm,
            onSaved: () => view?.refresh?.(),
          })
        }),
      ),
    )
  }

  return h(
    'section',
    { class: 'bio-loads' },
    // 不写内容区标题「荷载」：右栏「分析」段的组内选择器已经写着面板名，
    // 内容区再写一遍是同一层级说两次（审计条目 ③）。
    h('p', { style: NOTE_STYLE }, loads.summary),

    h('h4', { style: SUBHEADING_STYLE }, `① 荷载样式（${loads.patterns.length}）`),
    h(
      'div',
      { class: 'bio-loads-pattern-actions' },
      smallButton('bio-load-new-pattern', '+ 新建样式', () => {
        openPatternDialog(view.api, {
          source: view.source,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
    ),
    loads.patterns.length === 0
      ? h(
          'p',
          { style: NOTE_STYLE },
          '没有荷载样式。点「+ 新建样式」创建，再用「施加荷载」给它加一条荷载。',
        )
      : h('div', null, ...loads.patterns.map((entry) => renderPatternItem(view, entry))),

    h('h4', { style: SUBHEADING_STYLE }, `② 荷载工况（${loads.cases.length}）`),
    loads.cases.length === 0
      ? h('p', { style: NOTE_STYLE }, '没有荷载工况。点「新建工况」选择它要引用哪些样式。')
      : h('div', null, ...loads.cases.map((entry) => renderCaseItem(view, entry))),

    h('h4', { style: SUBHEADING_STYLE }, `③ 荷载组合（${loads.combinations.length}）`),
    loads.combinations.length === 0
      ? h('p', { style: NOTE_STYLE }, '没有荷载组合。点「新建组合」给工况分项系数。')
      : h('div', null, ...loads.combinations.map((entry) => renderCombinationItem(view, entry))),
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
