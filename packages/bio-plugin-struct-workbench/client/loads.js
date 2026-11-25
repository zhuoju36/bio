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

import { t } from './i18n.js'
import { blockedNotice, canEditModel } from './model-lock.js'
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
  if (load === null || load === undefined) return t('workbench.loads.empty-entry')
  if (load.kind === 'nodal') {
    const components = load.components ?? {}
    const parts = []
    for (const key of ['fx', 'fy', 'fz']) {
      if (components[key] !== undefined) parts.push(`${key}=${toDisplayForce(components[key])}`)
    }
    for (const key of ['mx', 'my', 'mz']) {
      if (components[key] !== undefined) parts.push(`${key}=${toDisplayMoment(components[key])}`)
    }
    const point = t('workbench.loads.point-target', {
      member: String(load.member ?? '?'),
      end: String(load.end ?? '?'),
    })
    return `${point} · ${
      parts.length === 0 ? t('workbench.loads.no-component') : parts.join(' · ')
    }`
  }
  if (load.kind === 'line') {
    return (
      t('workbench.loads.line-target', {
        member: String(load.member ?? '?'),
        direction: labelFor(LOAD_DIRECTION_LABELS, load.direction),
      }) + toDisplayLineLoad(load.q)
    )
  }
  if (load.kind === 'surface') {
    return (
      t('workbench.loads.line-target', {
        member: String(load.member ?? '?'),
        direction: labelFor(LOAD_DIRECTION_LABELS, load.direction),
      }) + toDisplaySurfaceLoad(load.q)
    )
  }
  return t('workbench.loads.unknown-kind', { kind: String(load.kind) })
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
      message: view?.documentError ?? t('workbench.loads.no-document'),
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
    summary: t('workbench.loads.summary', {
      patterns: patterns.length,
      cases: loadCases.length,
      combinations: combinations.length,
    }),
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
      t('workbench.loads.require-source', { feature, method }),
    )
    return undefined
  }
  return source
}

async function removeLoad(view, patternId, loadIndex, label) {
  if (!canEditModel(view, 'tree-delete')) {
    notifyError(view, blockedNotice('tree-delete'))
    return
  }
  if (!requestConfirm(view, t('workbench.loads.confirm-delete', { label }))) return
  const source = requireSource(view, 'saveLoad', t('workbench.loads.delete-pattern'))
  if (source === undefined) return
  let result
  try {
    result = await source.saveLoad({ action: 'remove', patternId, loadIndex })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result?.ok !== true) {
    notifyError(view, result?.error?.message ?? t('workbench.loads.delete-load-failed'))
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(t('workbench.loads.load-deleted'))
}

async function removePattern(view, pattern) {
  if (!canEditModel(view, 'tree-delete')) {
    notifyError(view, blockedNotice('tree-delete'))
    return
  }
  const label = t('workbench.loads.pattern-label', {
    name: String(pattern?.name ?? t('workbench.loads.unnamed-pattern')),
  })
  if (!requestConfirm(view, t('workbench.loads.confirm-delete', { label }))) return
  const source = requireSource(view, 'savePattern', t('workbench.loads.delete-pattern'))
  if (source === undefined) return
  let result
  try {
    result = await source.savePattern({ action: 'remove', patternId: pattern?.id })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result?.ok !== true) {
    // 被工况引用时消息里带引用数与工况名；面板原样显示，不自己判断。
    notifyError(view, result?.error?.message ?? t('workbench.loads.delete-pattern-failed'))
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(t('workbench.loads.deleted', { label }))
}

async function removeCase(view, loadCase) {
  if (!canEditModel(view, 'tree-delete')) {
    notifyError(view, blockedNotice('tree-delete'))
    return
  }
  const label = t('workbench.loads.case-label', {
    name: String(loadCase?.name ?? t('workbench.loads.unnamed-case')),
  })
  if (!requestConfirm(view, t('workbench.loads.confirm-delete', { label }))) return
  const source = requireSource(view, 'saveCase', t('workbench.loads.delete-case'))
  if (source === undefined) return
  let result
  try {
    result = await source.saveCase({ action: 'remove', caseId: loadCase?.id })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result?.ok !== true) {
    notifyError(view, result?.error?.message ?? t('workbench.loads.delete-case-failed'))
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(t('workbench.loads.deleted', { label }))
}

async function removeCombination(view, combination) {
  if (!canEditModel(view, 'tree-delete')) {
    notifyError(view, blockedNotice('tree-delete'))
    return
  }
  const label = t('workbench.loads.combination-label', {
    name: String(combination?.name ?? t('workbench.loads.unnamed-combination')),
  })
  if (!requestConfirm(view, t('workbench.loads.confirm-delete', { label }))) return
  const source = requireSource(view, 'saveCombination', t('workbench.loads.delete-combination'))
  if (source === undefined) return
  let result
  try {
    result = await source.saveCombination({ action: 'remove', combinationId: combination?.id })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result?.ok !== true) {
    notifyError(view, result?.error?.message ?? t('workbench.loads.delete-combination-failed'))
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(t('workbench.loads.deleted', { label }))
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
    notifyError(view, t('workbench.loads.no-dialog'))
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
    notifyError(view, t('workbench.loads.dialog-failed', { message: messageOf(error) }))
  }
}

function renderPatternItem(view, entry) {
  const pattern = entry.pattern
  const id = finiteNumber(pattern?.id) ?? '?'
  const reused = entry.reusedBy.length
  const heading = t('workbench.loads.pattern-heading', {
    name: String(pattern?.name ?? t('workbench.loads.unnamed-pattern')),
    kind: labelFor(LOAD_CASE_KIND_LABELS, pattern?.kind),
    id,
  })

  const meta = [t('workbench.loads.load-count', { count: entry.loads.length })]
  if (entry.selfWeightMultiplier !== undefined && entry.selfWeightMultiplier !== 0) {
    meta.push(t('workbench.loads.self-weight', { value: String(entry.selfWeightMultiplier) }))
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
      smallButton('bio-load-pattern-new', t('workbench.loads.new-pattern'), () => {
        openPatternDialog(view.api, {
          source: view.source,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-pattern-copy', t('workbench.loads.copy-pattern'), () => {
        openPatternDialog(view.api, {
          source: view.source,
          copyOf: pattern,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-pattern-delete', t('workbench.loads.delete-pattern'), () => {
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
          smallButton('bio-load-edit', t('workbench.loads.edit'), () => {
            openLoadDialog(view, {
              initial: {
                patternId: entry.id,
                loadIndex: entryLoad.index,
                load: entryLoad.load,
              },
            })
          }),
          smallButton('bio-load-remove', t('workbench.delete'), () => {
            void removeLoad(view, entry.id, entryLoad.index, describeLoad(entryLoad.load))
          }),
        ),
      ),
    ),
    entry.loads.length === 0
      ? h(
          'p',
          { style: NOTE_STYLE },
          t('workbench.loads.pattern-empty'),
        )
      : null,
    reused === 0
      ? h('p', { style: NOTE_STYLE }, t('workbench.loads.not-referenced'))
      : h(
          'p',
          { style: NOTE_STYLE },
          t('workbench.loads.reused-by', { count: reused }) +
            entry.reusedBy
              .map((item) =>
                t('workbench.loads.pattern-ref', {
                  name: item.caseName,
                  factor: factorText(item.factor, '1'),
                }),
              )
              .join(t('workbench.list-separator')),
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
        t('workbench.loads.case-heading', {
          name: String(loadCase?.name ?? t('workbench.loads.unnamed-case')),
          id,
        }),
      ),
      smallButton('bio-load-case-new', t('workbench.loads.new-case'), () => {
        openCaseDialog(view.api, {
          source: view.source,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-case-edit', t('workbench.loads.edit'), () => {
        openCaseDialog(view.api, {
          source: view.source,
          loadCase,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-case-delete', t('workbench.delete'), () => {
        void removeCase(view, loadCase)
      }),
    ),
    h(
      'p',
      { style: NOTE_STYLE },
      t('workbench.loads.reference-count', { count: entry.references.length }),
    ),
    h(
      'ul',
      { style: LIST_STYLE },
      ...entry.references.map((item) => {
        const name =
          item.pattern === undefined
            ? t('workbench.loads.pattern-missing', { id: String(item.patternId ?? '?') })
            : t('workbench.loads.pattern-named', {
                name: String(item.pattern.name ?? t('workbench.loads.unnamed-pattern')),
                id: String(item.pattern.id),
              })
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
        t('workbench.loads.combination-heading', {
          name: String(combination?.name ?? t('workbench.loads.unnamed-combination')),
          kind: entry.kindLabel,
          id,
        }),
      ),
      smallButton('bio-load-combination-new', t('workbench.loads.new-combination'), () => {
        openCombinationDialog(view.api, {
          source: view.source,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-combination-edit', t('workbench.loads.edit'), () => {
        openCombinationDialog(view.api, {
          source: view.source,
          combination,
          confirm: view.confirm,
          onSaved: () => view?.refresh?.(),
        })
      }),
      smallButton('bio-load-combination-delete', t('workbench.delete'), () => {
        void removeCombination(view, combination)
      }),
    ),
    h('p', { style: NOTE_STYLE }, t('workbench.loads.case-count', { count: entry.factors.length })),
    h(
      'ul',
      { style: LIST_STYLE },
      ...entry.factors.map((item) => {
        const name =
          item.loadCase === undefined
            ? t('workbench.loads.case-missing', { id: String(item.caseId ?? '?') })
            : t('workbench.loads.case-named', {
                name: String(item.loadCase.name ?? t('workbench.loads.unnamed-case')),
                id: String(item.loadCase.id),
              })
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
      h('p', { style: NOTE_STYLE }, t('workbench.loads.no-data')),
      h(
        'div',
        { class: 'bio-loads-pattern-actions' },
        smallButton('bio-load-new-pattern', t('workbench.loads.new-pattern'), () => {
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

    h(
      'h4',
      { style: SUBHEADING_STYLE },
      t('workbench.loads.section-patterns', { count: loads.patterns.length }),
    ),
    h(
      'div',
      { class: 'bio-loads-pattern-actions' },
      smallButton('bio-load-new-pattern', t('workbench.loads.new-pattern'), () => {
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
          t('workbench.loads.empty-patterns'),
        )
      : h('div', null, ...loads.patterns.map((entry) => renderPatternItem(view, entry))),

    h(
      'h4',
      { style: SUBHEADING_STYLE },
      t('workbench.loads.section-cases', { count: loads.cases.length }),
    ),
    loads.cases.length === 0
      ? h('p', { style: NOTE_STYLE }, t('workbench.loads.empty-cases'))
      : h('div', null, ...loads.cases.map((entry) => renderCaseItem(view, entry))),

    h(
      'h4',
      { style: SUBHEADING_STYLE },
      t('workbench.loads.section-combinations', { count: loads.combinations.length }),
    ),
    loads.combinations.length === 0
      ? h('p', { style: NOTE_STYLE }, t('workbench.loads.empty-combinations'))
      : h('div', null, ...loads.combinations.map((entry) => renderCombinationItem(view, entry))),
  )
}

/** 造一个绑定指定 store 的荷载面板（测试用）。 */
export function createLoadsPanel(store) {
  return createPanel({
    id: 'struct-workbench.loads',
    title: () => t('workbench.tree.loads'),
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
