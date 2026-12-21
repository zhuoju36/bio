/**
 * 右栏「结果」面板：只显示**唯一选中的单个构件或单个结点**的结果（P158）。
 *
 * ## 三条硬规则（本文件的核心）
 *
 * 1. **选择不唯一就没有结果数字。** 0 个 / 多个 / 构件与结点混选时只给提示，
 *    旧的"每工况极值 / 模态频率表 / 时程曲线 / 规范验算判据"一律不再渲染：
 *    那些数字没有"属于哪根构件 / 哪个结点"的上下文，用户会把 A 的极值读成
 *    当前选中的 B（P158 用户裁决）。
 * 2. **"从未求解"与"结果已过期"必须分开说。** 没有 run 且 `stale` 为假是首次
 *    打开文档的**正常状态**，文案是「尚未求解」+「点「求解」（F5）后这里显示结果」；
 *    只有 `stale` 为真（有 run 但与当前 inputHash 对不上）才说「结果已过期」+
 *    「模型已改，点「求解」（F5）重算」。两者共用一句话会把"还没算"报成"算过又坏了"。
 * 3. **过期 / 坏结果一个数字都不显示。** 显示旧位移、旧内力与由旧结果算出的判据
 *    一样危险——用户会拿它去写计算书（ADR-0017 §一）。
 *
 * 数据口径与选择规则全部在纯函数 `selected-result.js` 里（Node 可测、不碰 DOM）；
 * 本文件只负责把视图模型画成 vnode。**不要在这里读 `run.result` 算任何数值**：
 * 一旦有第二条取数路径，上面的规则早晚会被绕过。
 */

import { t } from './i18n.js'

import { createPanel } from './panel.js'
import { buildSelectedResult } from './selected-result.js'
import {
  ALERT_STYLE,
  NONE_STYLE,
  NOTE_STYLE,
  SUBHEADING_STYLE,
} from './styles.js'
import { store as defaultStore } from './store.js'
import { h } from './vdom.js'

/** 每个结点前 3 个自由度是平动（`ux/uy/uz`），之后才是转动（`rx/ry/rz`）。 */
const TRANSLATION_DOF_COUNT = 3

/** 结果表的观感（与底栏表格同一套变量；结果面板只有摘要卡片，不引表格组件）。 */
const TABLE_STYLE = 'width:100%;border-collapse:collapse;font:12px system-ui,sans-serif'
const TABLE_HEAD_STYLE =
  'text-align:right;padding:4px 6px;border-bottom:1px solid var(--bio-table-line);' +
  'color:var(--bio-muted);font-weight:600;white-space:nowrap'
const TABLE_CELL_STYLE =
  'text-align:right;padding:3px 6px;border-bottom:1px solid var(--bio-table-line);' +
  'color:var(--bio-text)'

/**
 * 求扁平结果数组里平动与转动各自绝对值最大的分量。
 *
 * 返回 `{ translation?, rotation?, problem? }`：`problem` 出现时**不返回任何极值**，
 * 因为"给不出"与"值是 0"是两件事，不能用一个 0 遮住。
 *
 * 与 `bio-plugin-struct-tools/src/tools.ts` 的 `splitMaxAbsComponent` 同规则；
 * 界面不能 import 服务端包，所以这里保留一份镜像。规则变化时两处一起改，
 * 测试用同一组决策点钉住（dofs=3 无转动、长度错位、非有限值）。
 *
 * 结果面板本身已不再用极值，但底栏结果表仍用它判断"该工况有没有可用位移"，
 * 所以这个纯函数保留在导出的公共面上。
 */
export function splitMaxAbsComponent(values, dofs, label = t('workbench.displacement')) {
  if (values === undefined || values === null) {
    return { problem: t('workbench.results.problem.no-array', { label }) }
  }
  if (typeof values.length !== 'number') {
    return { problem: t('workbench.results.problem.bad-shape', { label }) }
  }
  if (values.length === 0) {
    return { problem: t('workbench.results.problem.empty', { label }) }
  }
  if (!Number.isInteger(dofs) || dofs < 1) {
    return {
      problem: t('workbench.results.problem.bad-dofs', { dofs: String(dofs), label }),
    }
  }
  if (values.length % dofs !== 0) {
    return {
      problem: t('workbench.results.problem.misaligned', {
        label,
        length: values.length,
        dofs,
      }),
    }
  }

  let translation
  let rotation
  let nonFinite = 0
  for (let position = 0; position < values.length; position += 1) {
    const value = values[position]
    if (value === undefined) continue
    if (!Number.isFinite(value)) {
      nonFinite += 1
      continue
    }
    const magnitude = Math.abs(value)
    if (position % dofs < TRANSLATION_DOF_COUNT) {
      // `>` 而不是 `>=`：并列时保留先出现的分量，输出稳定、可复现。
      if (translation === undefined || magnitude > translation.value) {
        translation = { value: magnitude, componentIndex: position }
      }
    } else if (rotation === undefined || magnitude > rotation.value) {
      rotation = { value: magnitude, componentIndex: position }
    }
  }

  if (nonFinite > 0) {
    return {
      problem: t('workbench.results.problem.non-finite', { label, count: nonFinite }),
    }
  }
  if (translation === undefined && rotation === undefined) {
    return { problem: t('workbench.results.problem.no-finite', { label }) }
  }
  return {
    ...(translation === undefined ? {} : { translation }),
    ...(rotation === undefined ? {} : { rotation }),
  }
}

/**
 * 结果表的原语帧（P319）：每次绘制销毁上一帧的 Table 句柄。
 *
 * 结果面板的重绘由 store 通知驱动，视图函数仍是纯函数；句柄生命周期只能放在
 * 「这一次挂载」的帧里。与属性面板不同，结果表是**临时**的（选择变化就换
 * 一组行），不做跨绘制缓存：缓存只会留下上一根构件的表。
 */
function createResultsPrimitiveFrame() {
  let frame = []
  return {
    beginPaint() {
      for (const instance of frame) {
        try {
          instance?.destroy?.()
        } catch (error) {
          console.warn('[bio-workbench-client] primitive dispose failed (results)', error)
        }
      }
      frame = []
    },
    mount(build, slot) {
      const instance = build(slot.ownerDocument)
      frame.push(instance)
      slot.append(instance.element)
    },
  }
}

/** 结果表的列定义：第一列是分量名（左对齐、不排序），数值列右对齐、可排序。 */
function resultTableColumns(headers) {
  return headers.map((label, index) => ({
    key: `c${index}`,
    label,
    value: (row) => row[index],
    align: index === 0 ? 'left' : 'right',
    numeric: index > 0,
    sortable: index > 0,
  }))
}

/**
 * 结果表：表头写清量纲；数字由 `units.js` 负责归零 / 缺值。
 *
 * 宿主提供 `api.ui.Table` 时走统一表格（排序/语义/空态由原语给），否则退回
 * 原来的 vnode `<table>`——旧宿主与单测替身不需要这个原语。
 */
function renderTable(view, headers, rows) {
  const frame = view?.ui?.primitives
  const ui = view?.api?.ui
  if (frame !== undefined && typeof ui?.Table === 'function') {
    return h('div', {
      class: 'bio-ui-slot',
      ref: (slot) =>
        frame.mount(
          (doc) =>
            ui.Table(
              {
                columns: resultTableColumns(headers),
                rows,
                rowKey: (_row, index) => `row-${index}`,
                ariaLabel: headers.join(' / '),
                state: rows.length === 0 ? 'empty' : 'ready',
                emptyTitle: t('workbench.selected-results.no-end-forces'),
                stickyHeader: false,
                className: 'bio-result-table',
              },
              { doc },
            ),
          slot,
        ),
    })
  }
  return h(
    'table',
    { class: 'bio-result-table', style: TABLE_STYLE },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        ...headers.map((text) => h('th', { style: TABLE_HEAD_STYLE }, text)),
      ),
    ),
    h(
      'tbody',
      null,
      ...rows.map((row) =>
        h(
          'tr',
          null,
          ...row.map((text) => h('td', { style: TABLE_CELL_STYLE }, text)),
        ),
      ),
    ),
  )
}

/** 选中的目标行：`构件 #3 · B1` / `结点 #12`；到工况前都算"当前目标"。 */
function renderTarget(target) {
  return h(
    'p',
    {
      class: 'bio-selected-target',
      style: SUBHEADING_STYLE,
      dataset: { targetKind: target.kind, targetId: String(target.id) },
    },
    target.label,
  )
}

/** 类型 + 当前工况的一行小字；两者都可能缺省（缺就不写，不编）。 */
function renderTargetMeta(target, caseName, caseKind) {
  const parts = []
  if (target.kind === 'member' && target.type !== undefined) {
    parts.push(`${t('workbench.selected-results.type')}：${target.type}`)
  }
  if (typeof caseName === 'string' && caseName !== '') {
    const title = t('workbench.results.case-title', { name: caseName })
    if (caseKind === 'envelope') {
      parts.push(`${title}（${t('workbench.selected-results.envelope-kind')}）`)
    } else if (caseKind === 'response-spectrum') {
      parts.push(`${title}（${t('workbench.selected-results.spectrum-kind')}）`)
    } else {
      parts.push(title)
    }
  }
  if (parts.length === 0) return null
  return h('p', { class: 'bio-selected-meta', style: NOTE_STYLE }, parts.join(' · '))
}

/** 没有唯一目标 / 已过期 / 尚未求解 / 坏结果的提示页。 */
function renderStateNotice(results) {
  const expired = results.state === 'expired'
  const invalid = results.state === 'invalid'
  const isSelection = results.state === 'no-selection' || results.state === 'multi-selection'
  const messageStyle = expired || invalid ? ALERT_STYLE : isSelection ? NONE_STYLE : NOTE_STYLE
  return h(
    'section',
    {
      class: 'bio-results',
      dataset: {
        state: results.state,
        ...(results.selectionKind === undefined ? {} : { selection: results.selectionKind }),
      },
    },
    results.target === null ? null : renderTarget(results.target),
    h(
      'div',
      {
        class:
          expired || invalid
            ? 'bio-result-stale'
            : isSelection
              ? 'bio-result-selection'
              : 'bio-result-unsolved',
        style: messageStyle,
      },
      results.message,
    ),
    results.detail === undefined || results.detail === ''
      ? null
      : h('p', { style: NOTE_STYLE }, results.detail),
    // 求解抛错时没有新 run，但错误原文必须留在面板上（服务端消息不改写）。
    results.solveError === null || results.solveError === undefined
      ? null
      : h(
          'p',
          { class: 'bio-result-solve-error', style: ALERT_STYLE },
          t('workbench.results.solve-failed', { error: results.solveError }),
        ),
  )
}

/** 一个派生单元的局部端力表：分量 × i 端 / j 端。 */
function renderFrameElement(view, element) {
  return h(
    'section',
    {
      class: 'bio-selected-element',
      dataset: { elementId: String(element.elementId) },
    },
    h(
      'h4',
      { style: SUBHEADING_STYLE },
      t('workbench.selected-results.element-title', { id: String(element.elementId) }),
    ),
    h(
      'p',
      { style: NOTE_STYLE, class: 'bio-selected-element-meta' },
      `${element.type} · ${element.basis}`,
    ),
    renderTable(
      view,
      [
        t('workbench.selected-results.component'),
        t('workbench.selected-results.i-end'),
        t('workbench.selected-results.j-end'),
      ],
      element.components.map((component) => [component.label, component.i, component.j]),
    ),
  )
}

/** 面构件摘要：不把全局 24 分量硬凑成梁端 6 分量。 */
function renderSurfaceRows(view, rows) {
  if (rows.length === 0) return null
  return h(
    'div',
    { class: 'bio-selected-surface' },
    h(
      'h4',
      { style: SUBHEADING_STYLE },
      t('workbench.selected-results.surface-summary'),
    ),
    renderTable(
      view,
      [
        t('workbench.selected-results.element'),
        t('workbench.selected-results.type'),
        t('workbench.selected-results.component-count'),
        t('workbench.selected-results.max-abs'),
      ],
      rows.map((row) => [
        `#${String(row.elementId)}`,
        row.type,
        row.componentCount,
        row.maxAbs,
      ]),
    ),
  )
}

/** 结点位移 / 反力两段；缺数据时只写原因，不补 0。 */
function renderNodeBlock(view, title, block, note) {
  const rows = block === undefined || !Array.isArray(block.rows) ? [] : block.rows
  const isEnvelope =
    block?.envelope === true || rows.some((row) => row.min !== undefined || row.max !== undefined)
  if (rows.length === 0) {
    const text = note ?? block?.problem
    // 没有数值也说明不了原因（例如反力问题已经进 results.problems）时不画空框。
    if (text === undefined || text === '') return null
    return h(
      'section',
      { class: 'bio-selected-node-block' },
      h('h4', { style: SUBHEADING_STYLE }, title),
      h(
        'p',
        {
          style: note === undefined ? ALERT_STYLE : NOTE_STYLE,
          class: 'bio-selected-node-note',
        },
        text,
      ),
    )
  }
  return h(
    'section',
    { class: 'bio-selected-node-block' },
    h('h4', { style: SUBHEADING_STYLE }, title),
    isEnvelope
      ? renderTable(
          view,
          [
            t('workbench.selected-results.component'),
            t('workbench.selected-results.min'),
            t('workbench.selected-results.max'),
            t('workbench.selected-results.governing'),
          ],
          rows.map((row) => [row.label, row.min, row.max, row.governing]),
        )
      : renderTable(
          view,
          [t('workbench.selected-results.component'), t('workbench.selected-results.value')],
          rows.map((row) => [row.label, row.value]),
        ),
    typeof block?.note === 'string' && block.note !== ''
      ? h('p', { style: NOTE_STYLE, class: 'bio-selected-node-note' }, block.note)
      : null,
  )
}

function renderReady(view, results) {
  const target = results.target
  const header = [
    renderTarget(target),
    renderTargetMeta(target, results.caseName, results.caseKind),
    results.solveError === null || results.solveError === undefined
      ? null
      : h(
          'p',
          { class: 'bio-result-solve-error', style: ALERT_STYLE },
          t('workbench.results.solve-failed', { error: results.solveError }),
        ),
  ]

  // 还没选工况 / 结果是整体分析：只说明下一步，不给任何数字。
  if (results.caseRequired === true) {
    return h(
      'section',
      {
        class: 'bio-results',
        dataset: {
          state: 'ready',
          mode: target.kind,
          ...(results.caseKind === undefined ? {} : { caseKind: results.caseKind }),
        },
      },
      ...header,
      h('div', { class: 'bio-result-selection', style: NONE_STYLE }, results.message),
    )
  }
  if (results.unsupported === true) {
    return h(
      'section',
      { class: 'bio-results', dataset: { state: 'ready', mode: target.kind } },
      ...header,
      h('div', { class: 'bio-result-selection', style: NONE_STYLE }, results.message),
    )
  }

  const body =
    target.kind === 'member'
      ? [
          ...(results.surfaceRows.length === 0
            ? []
            : [renderSurfaceRows(view, results.surfaceRows)]),
          ...results.rows.map((element) => renderFrameElement(view, element)),
        ]
      : [
          renderNodeBlock(
            view,
            t('workbench.selected-results.displacements'),
            results.displacements,
            undefined,
          ),
          renderNodeBlock(
            view,
            t('workbench.selected-results.reactions'),
            results.reactions,
            results.reactions?.note,
          ),
        ]

  return h(
    'section',
    {
      class: 'bio-results',
      dataset: {
        state: 'ready',
        mode: target.kind,
        ...(results.caseKind === undefined ? {} : { caseKind: results.caseKind }),
      },
    },
    ...header,
    // 端力 / 位移都没有时，problems 已经写明原因；这里不补空表。
    ...body,
    ...results.notes.map((note) => h('p', { style: NOTE_STYLE }, note)),
    ...results.problems.map((problem) =>
      h('p', { style: ALERT_STYLE, class: 'bio-result-problem' }, problem),
    ),
  )
}

/** 纯函数：视图状态 → 结果面板 vnode。 */
export function renderResults(view) {
  // 原语帧按绘制批次清理：先销毁上一帧的 Table，再画这一帧。
  view?.ui?.primitives?.beginPaint?.()
  const results = buildSelectedResult(view)
  if (results.state !== 'ready') return renderStateNotice(results)
  return renderReady(view, results)
}

/**
 * 结果面板暴露的两个**组合点**（别的插件往这里挂界面）。
 *
 * - `results.sections`：结果内容下方追加"验算 / 配筋 / 对比"等分区（垂直堆叠）；
 * - `results.columns`：为"往结果表格里追加列"预留。v1 的右栏结果面板是选中
 *   构件 / 结点的摘要卡片，没有可追加列的表格，因此它现在只是一个空容器——
 *   但**必须声明**：区域名是全局键，未声明时贡献插件注册到该区域会在
 *   `context.region()` 处抛错。
 *
 * ⚠️ 外壳在 `context.setData()` 时会**卸载并重挂**区域里的所有贡献：写贡献的人
 * 不要依赖跨 setData 存在的 DOM 状态（输入框焦点、展开状态、滚动位置都会丢），
 * 需要保活的状态放到插件自己的 store 里。
 */
export function createResultsPanel(store) {
  return createPanel({
    id: 'struct-workbench.results',
    title: () => t('workbench.results'),
    slot: 'right',
    group: 'results',
    order: 30,
    icon: '∑',
    // P158 起本面板只渲染唯一选中构件/结点的结果；区域仍声明（别的插件可能
    // 继续挂“配筋/对比”贡献），但「整体平衡校核」已迁到分析面板，避免在
    // 无选择/多选时出现不属于当前目标的旧结果。
    regions: ['results.sections', 'results.columns'],
    store,
    // 面板不再有"当前曲线画哪个自由度"的界面状态：时程曲线已从本面板移除。
    render: renderResults,
    // P319：结果表走统一 Table 时的句柄帧（跨重绘保留，帧内按绘制销毁）。
    keepUi: true,
    createUi: () => {
      const primitives = createResultsPrimitiveFrame()
      return {
        primitives,
        /** 面板切走时释放上一帧句柄（DOM 被 replaceChildren 移走）。 */
        detach() {
          primitives.beginPaint()
        },
        dispose() {
          primitives.beginPaint()
        },
      }
    },
  })
}

/** 客户端插件注册的结果面板（右栏"结果"组，含两个组合点）。 */
export const resultsPanel = createResultsPanel(defaultStore)
