/**
 * 结果面板：每工况的极值 + 规范验算三态。
 *
 * ## 三条硬规则（本文件的核心）
 *
 * 1. **"从未求解"与"结果已过期"必须分开说。** 没有 run 且 `stale` 为假是首次
 *    打开文档的**正常状态**，文案是「尚未求解」+「点「求解」（F5）后这里显示结果」；
 *    只有 `stale` 为真（有 run 但与当前 inputHash 对不上）才说「结果已过期」+
 *    「模型已改，点「求解」（F5）重算」。两者共用一句话会把"还没算"报成"算过又坏了"。
 * 2. **过期结果一个数字都不显示。** `stale` 为真、或 `result()` 为 `undefined` 时，
 *    不显示旧位移、旧反力，也不显示由旧结果算出的规范判据。过期判据里的"通过"
 *    和过期位移一样危险——用户会拿它去写计算书（ADR-0017 §一）。
 * 3. **`verdict: 'none'` 绝不渲染成"通过"。** `none` 表示"没有任何一条判据成立为通过"：
 *    可能是没装规范插件（`total === 0`），也可能是全部跳过（缺指标/缺数据）。
 *    两种都显示黄色"无法判断"提示，文案固定为「未配置规范验算」或
 *    「全部跳过——无法判断，不等于通过」。
 *
 * ## 平动/转动为什么必须分开
 *
 * 结果数组按自由度扁平排列，`AnalysisRun.dofs` 告诉界面每个结点几个自由度
 * （2/3 = 只有平动，6 = 平动+转动）。把 m 与 rad 混成一个"最大值"，
 * 1.5e-3 m 与 1.5e-3 rad 谁大谁小没有工程意义，量纲也已经错了。
 * 分类规则与 `bio-plugin-struct-tools` 一致：`分量下标 % dofs < 3` 是平动，否则转动；
 * 某一类没有分量（如 dofs=3）时**不补 0**，显式说明"没有转动自由度"。
 *
 * 数组长度不是 dofs 整数倍、含 NaN/Infinity、缺数组时**不给极值**并说明原因：
 * 按下标猜读数会读到别的结点/别的量纲，宁可整项不给。
 */

import { createPanel } from './panel.js'
import {
  ALERT_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  NONE_STYLE,
  NOTE_STYLE,
  OK_STYLE,
  SUBHEADING_STYLE,
} from './styles.js'
import { store as defaultStore } from './store.js'
import {
  toDisplayForce,
  toDisplayLength,
  toDisplayMeasure,
  toDisplayMoment,
  toDisplayRotation,
} from './units.js'
import { h } from './vdom.js'

/** 每个结点前 3 个自由度是平动（`ux/uy/uz`），之后才是转动（`rx/ry/rz`）。 */
const TRANSLATION_DOF_COUNT = 3

/** 没有比约定更宽泛的"未知状态"：三态之外一律当 skipped 计数，绝不并入 pass。 */
function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 求扁平结果数组里平动与转动各自绝对值最大的分量。
 *
 * 返回 `{ translation?, rotation?, problem? }`：`problem` 出现时**不返回任何极值**，
 * 因为"给不出"与"值是 0"是两件事，不能用一个 0 遮住。
 *
 * 与 `bio-plugin-struct-tools/src/tools.ts` 的 `splitMaxAbsComponent` 同规则；
 * 界面不能 import 服务端包，所以这里保留一份镜像。规则变化时两处一起改，
 * 测试用同一组决策点钉住（dofs=3 无转动、长度错位、非有限值）。
 */
export function splitMaxAbsComponent(values, dofs, label = '位移') {
  if (values === undefined || values === null) {
    return { problem: `该工况没有${label}结果（求解器未返回数组）。` }
  }
  if (typeof values.length !== 'number') {
    return { problem: `${label}数组形状无法识别，不给出最大值。` }
  }
  if (values.length === 0) {
    return { problem: `${label}数组为空，不给出最大值。` }
  }
  if (!Number.isInteger(dofs) || dofs < 1) {
    return {
      problem: `结果的每结点自由度 dofs=${String(dofs)} 非法，无法把${label}分量分成平动/转动。`,
    }
  }
  if (values.length % dofs !== 0) {
    return {
      problem:
        `${label}数组长度 ${values.length} 不是每结点自由度 dofs=${dofs} 的整数倍，` +
        '按下标归类会错位，因此不给出最大值。',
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
      problem: `${label}数组含 ${nonFinite} 个非有限值（NaN/Infinity），结果本身不可信，不给出最大值。`,
    }
  }
  if (translation === undefined && rotation === undefined) {
    return { problem: `${label}数组没有可用的有限数值。` }
  }
  return {
    ...(translation === undefined ? {} : { translation }),
    ...(rotation === undefined ? {} : { rotation }),
  }
}

/**
 * 三态判据的汇总。
 *
 * 与 `bio-struct-analysis` 的 `summarizeChecks` **逐条同规则**：
 * `every(...)` 对空数组返回 true，是这类界面最经典的静默通过；
 * 所以必须由知道总数的函数判定，`total === 0` / 全 skipped 一律 `none`。
 */
export function summarizeChecks(results) {
  let pass = 0
  let fail = 0
  let skipped = 0
  for (const result of asArray(results)) {
    if (result?.verdict === 'pass') pass += 1
    else if (result?.verdict === 'fail') fail += 1
    else skipped += 1
  }
  const total = pass + fail + skipped
  let verdict
  if (total === 0) verdict = 'none'
  else if (fail > 0) verdict = 'fail'
  else if (pass > 0) verdict = 'pass'
  else verdict = 'none'
  return { total, pass, fail, skipped, verdict }
}

/** 判据目标的显示名：优先用文档里的分组/构件名，查不到只用 id。 */
export function resolveTargetName(document, target) {
  const kind = target?.kind
  const id = finiteNumber(target?.id)
  if (kind === 'group') {
    const group = asArray(document?.groups).find((item) => finiteNumber(item?.id) === id)
    return group === undefined
      ? `分组 #${String(id ?? '?')}`
      : `${String(group.name ?? '未命名分组')} #${String(id)}`
  }
  if (kind === 'member') {
    const member = asArray(document?.members).find((item) => finiteNumber(item?.id) === id)
    return member === undefined
      ? `构件 #${String(id ?? '?')}`
      : `${String(member.name ?? '未命名构件')} #${String(id)}`
  }
  return target === undefined ? '' : `${String(kind)} #${String(id ?? '?')}`
}

function extremumText(extrema, kind) {
  const value = extrema.value
  const formatted =
    kind === 'displacementTranslation'
      ? toDisplayLength(value)
      : kind === 'displacementRotation'
        ? toDisplayRotation(value)
        : kind === 'reactionTranslation'
          ? toDisplayForce(value)
          : toDisplayMoment(value)
  return `${formatted}（分量下标 ${extrema.componentIndex}）`
}

function buildCaseView(name, caseResult, dofs) {
  const displacement = splitMaxAbsComponent(caseResult?.displacements, dofs, '位移')
  const reaction = splitMaxAbsComponent(caseResult?.reactions, dofs, '反力')

  return {
    name,
    displacement: {
      translation:
        displacement.translation === undefined
          ? undefined
          : extremumText(displacement.translation, 'displacementTranslation'),
      rotation:
        displacement.rotation === undefined
          ? undefined
          : extremumText(displacement.rotation, 'displacementRotation'),
      problem: displacement.problem,
    },
    reaction: {
      translation:
        reaction.translation === undefined
          ? undefined
          : extremumText(reaction.translation, 'reactionTranslation'),
      rotation:
        reaction.rotation === undefined
          ? undefined
          : extremumText(reaction.rotation, 'reactionRotation'),
      problem: reaction.problem,
    },
    /** 问题去重：位移与反力可能同时报同一类数组问题。 */
    problems: [...new Set([displacement.problem, reaction.problem].filter((item) => item !== undefined))],
  }
}

function buildCheckItem(result, document) {
  const verdict = result?.verdict
  const verdictLabel = verdict === 'pass' ? '通过' : verdict === 'fail' ? '不通过' : '跳过'
  const demand = finiteNumber(result?.demand)
  const capacity = finiteNumber(result?.capacity)
  const unit = typeof result?.unit === 'string' ? result.unit : undefined
  return {
    checkId: typeof result?.checkId === 'string' ? result.checkId : '（未知验算）',
    criterion: typeof result?.criterion === 'string' ? result.criterion : '（未给出判据说明）',
    verdict: verdict === 'pass' || verdict === 'fail' ? verdict : 'skipped',
    verdictLabel,
    fail: verdict === 'fail',
    skipReason: typeof result?.skipReason === 'string' ? result.skipReason : undefined,
    codeVersion: typeof result?.codeVersion === 'string' ? result.codeVersion : undefined,
    caseName: typeof result?.caseName === 'string' ? result.caseName : undefined,
    targetName: resolveTargetName(document, result?.target),
    demand: demand === undefined ? undefined : toDisplayMeasure(demand, unit),
    capacity: capacity === undefined ? undefined : toDisplayMeasure(capacity, unit),
    unit,
  }
}

/**
 * 纯函数：视图状态 → 结果视图数据。
 *
 * 三态先于一切：`unsolved`（没有 run、也不 stale）/ `expired`（stale）/
 * `ready`（有可用 run）。判断完直接返回，不构造 cases/checks——只要有一条路径
 * 能拿到旧数字，这条规则早晚会被绕过。
 *
 * `state: 'invalid'` 是第四种**防御**状态（run 存在但形状坏掉），不属于用户
 * 视角的三态；它同样不给数字。
 */
export function buildResults(view) {
  const stale = view?.stale === true
  const run = view?.run

  // 首次打开文档、还没点过求解：这是正常状态，不能套"过期"的告警。
  // 有 `resultError` 时把它附在后面——读结果失败与"从未求解"是两件事。
  if (run === undefined && !stale) {
    const readError =
      typeof view?.resultError === 'string' && view.resultError.length > 0
        ? ` 读取结果失败：${view.resultError}`
        : ''
    return {
      state: 'unsolved',
      message: '尚未求解',
      detail: `点「求解」（F5）后这里显示结果。${readError}`,
      run: null,
      cases: [],
      checks: null,
      notices: [],
    }
  }

  if (stale || run === undefined) {
    const reason =
      typeof view?.resultError === 'string' && view.resultError.length > 0
        ? ` 原因：${view.resultError}`
        : ''
    return {
      state: 'expired',
      message: '结果已过期',
      detail:
        '模型已改，点「求解」（F5）重算。' +
        '界面不显示任何旧数值，也不显示由旧结果算出的规范判据。' +
        reason,
      run: null,
      cases: [],
      checks: null,
      notices: [],
    }
  }

  const result = run.result
  if (result === null || result === undefined || typeof result !== 'object') {
    return {
      state: 'invalid',
      message: '结果数据不完整：求解器没有返回 result。',
      detail: '没有可显示的数字；请重新运行分析。',
      run: null,
      cases: [],
      checks: null,
      notices: [],
    }
  }

  const casesRecord = result.cases
  if (casesRecord === null || casesRecord === undefined || typeof casesRecord !== 'object') {
    return {
      state: 'invalid',
      message: '结果数据不完整：求解器没有返回 cases。',
      detail: '没有可显示的数字；请重新运行分析。',
      run: null,
      cases: [],
      checks: null,
      notices: [],
    }
  }

  const cases = Object.entries(casesRecord).map(([name, caseResult]) =>
    buildCaseView(name, caseResult, run.dofs),
  )

  const notices = []
  if (cases.length === 0) {
    notices.push('求解器没有返回任何工况结果；不能据此认为"没有位移/反力"。')
  }
  if (run.caseName !== undefined) {
    notices.push(`本次只求解工况「${String(run.caseName)}」；其余工况与组合未包含在这份结果里。`)
  }
  if (Array.isArray(run.skippedCombinations) && run.skippedCombinations.length > 0) {
    for (const skipped of run.skippedCombinations) {
      notices.push(
        `荷载组合「${String(skipped?.name ?? '?')}」已跳过：${String(skipped?.reason ?? '未说明原因')}`,
      )
    }
  }

  return {
    state: 'ready',
    message: '',
    detail: '',
    run: {
      solverId: typeof run.solverId === 'string' ? run.solverId : '（未知求解器）',
      dofs: run.dofs,
      elapsedMs: finiteNumber(run.elapsedMs),
      inputHash: typeof run.inputHash === 'string' ? run.inputHash : undefined,
      ranAt: typeof run.ranAt === 'string' ? run.ranAt : undefined,
    },
    cases,
    checks: buildChecksView(view),
    notices,
  }
}

function buildChecksView(view) {
  const checkSpecs = Array.isArray(view?.checkSpecs) ? view.checkSpecs : undefined
  const registered = checkSpecs === undefined ? 0 : checkSpecs.length
  const results = Array.isArray(view?.checks) ? view.checks : undefined

  if (typeof view?.checksError === 'string' && view.checksError.length > 0) {
    return {
      status: 'unavailable',
      text: `规范验算未执行：${view.checksError}`,
      counts: null,
      items: [],
    }
  }

  if (results === undefined) {
    return {
      status: registered === 0 ? 'unconfigured' : 'none',
      text:
        registered === 0
          ? '未配置规范验算：当前 profile 没有登记任何验算规格，因此不能得出"通过"结论。请装配规范插件后重试。'
          : `没有执行任何规范验算：已登记 ${registered} 条规格，但没有产出判据——无法判断，不等于通过。`,
      counts: null,
      items: [],
    }
  }

  const summary = summarizeChecks(results)
  const counts = summary

  if (summary.total === 0) {
    return {
      status: registered === 0 ? 'unconfigured' : 'none',
      text:
        registered === 0
          ? '未配置规范验算：当前 profile 没有登记任何验算规格，因此不能得出"通过"结论。请装配规范插件后重试。'
          : `没有执行任何规范验算：已登记 ${registered} 条规格，但没有产出判据——无法判断，不等于通过。`,
      counts,
      items: [],
    }
  }

  const items = results.map((result) => buildCheckItem(result, view?.document))

  if (summary.verdict === 'none') {
    return {
      status: 'none',
      text: '全部跳过——无法判断，不等于通过',
      counts,
      items,
    }
  }

  if (summary.verdict === 'fail') {
    return {
      status: 'fail',
      text:
        `不通过：${summary.fail} 项判据不满足` +
        `（共 ${summary.total} 项：${summary.pass} 通过、${summary.fail} 不通过、${summary.skipped} 跳过）。`,
      counts,
      items,
    }
  }

  return {
    status: 'pass',
    text:
      summary.skipped === 0
        ? `通过：${summary.total} 项判据全部通过。`
        : `通过：${summary.total} 项判据中 ${summary.pass} 项通过、${summary.skipped} 项跳过（跳过不等于通过）。`,
    counts,
    items,
  }
}

/**
 * 非 ready 三态（尚未求解 / 已过期 / 结果数据不完整）的渲染。
 *
 * 只有「已过期」用告警色：还没求解不是错误，把它画成红色会让人以为
 * 求解失败了。类别名分开（`bio-result-stale` / `bio-result-unsolved`），
 * 宿主想区分样式时不必解析文案。
 */
function renderStateNotice(results) {
  const expired = results.state === 'expired'
  return h(
    'section',
    { class: 'bio-results', dataset: { state: results.state } },
    h('h3', { style: HEADING_STYLE }, '结果'),
    h(
      'div',
      {
        style: expired ? ALERT_STYLE : NOTE_STYLE,
        class: expired ? 'bio-result-stale' : 'bio-result-unsolved',
      },
      results.message,
    ),
    h('p', { style: NOTE_STYLE }, results.detail),
  )
}

function renderCase(item, dofs) {
  const rows = []
  if (item.displacement.translation !== undefined) {
    rows.push(h('dt', null, '平动最大值'), h('dd', null, item.displacement.translation))
  }
  if (item.displacement.rotation !== undefined) {
    rows.push(h('dt', null, '转动最大值'), h('dd', null, item.displacement.rotation))
  }
  if (item.reaction.translation !== undefined) {
    rows.push(h('dt', null, '最大反力（平动）'), h('dd', null, item.reaction.translation))
  }
  if (item.reaction.rotation !== undefined) {
    rows.push(h('dt', null, '最大反力（转动）'), h('dd', null, item.reaction.rotation))
  }

  const rotationMissing =
    item.displacement.problem === undefined &&
    item.reaction.problem === undefined &&
    item.displacement.rotation === undefined

  return h(
    'section',
    { class: 'bio-result-case' },
    h('h4', { style: SUBHEADING_STYLE }, `工况「${item.name}」`),
    rows.length === 0 ? null : h('dl', { class: 'bio-kv' }, ...rows),
    rotationMissing
      ? h(
          'p',
          { style: NOTE_STYLE },
          `本结果每结点 ${String(dofs)} 个自由度，没有转动自由度；不补 0。`,
        )
      : null,
    ...item.problems.map((problem) => h('p', { style: NOTE_STYLE }, problem)),
  )
}

function renderCheckItem(item) {
  const lines = [`${item.checkId} · ${item.criterion}`]
  const target = item.targetName.length === 0 ? '' : `目标：${item.targetName}`
  const caseName = item.caseName === undefined ? '' : `工况：${item.caseName}`
  const demand =
    item.demand === undefined ? undefined : `作用 ${item.demand}`
  const capacity =
    item.capacity === undefined ? undefined : `抗力 ${item.capacity}`
  return h(
    'li',
    {
      class: `bio-check-item${item.fail ? ' is-fail' : ''}`,
      style:
        'padding:6px 8px;border-radius:4px;border-left:3px solid ' +
        (item.fail ? '#ff6b6b' : '#3a4a5a') +
        ';background:' +
        (item.fail ? '#2a1515' : '#0d1218') +
        ';margin-bottom:6px',
      dataset: { verdict: item.verdict },
    },
    h('p', { style: 'margin:0;font-size:12px;color:#d6e2ee' }, lines[0]),
    h(
      'p',
      { style: NOTE_STYLE },
      `结论：${item.verdictLabel}` +
        (target === '' ? '' : ` · ${target}`) +
        (caseName === '' ? '' : ` · ${caseName}`),
    ),
    demand === undefined && capacity === undefined
      ? null
      : h('p', { style: NOTE_STYLE }, [demand, capacity].filter(Boolean).join(' / ')),
    item.skipReason === undefined
      ? null
      : h('p', { style: NOTE_STYLE }, `跳过原因：${item.skipReason}`),
    item.codeVersion === undefined
      ? null
      : h('p', { style: NOTE_STYLE }, `规范：${item.codeVersion}`),
  )
}

function renderChecks(checks) {
  const statusStyle =
    checks.status === 'fail'
      ? ALERT_STYLE
      : checks.status === 'pass'
        ? OK_STYLE
        : NONE_STYLE
  return h(
    'section',
    { class: `bio-result-checks status-${checks.status}` },
    h('h4', { style: SUBHEADING_STYLE }, '规范验算'),
    h('p', { style: statusStyle, class: 'bio-check-summary' }, checks.text),
    checks.counts === null
      ? null
      : h(
          'p',
          { style: NOTE_STYLE },
          `${checks.counts.total} 项判据：${checks.counts.pass} 通过、` +
            `${checks.counts.fail} 不通过、${checks.counts.skipped} 跳过`,
        ),
    checks.items.length === 0
      ? null
      : h('ul', { style: LIST_STYLE }, ...checks.items.map(renderCheckItem)),
  )
}

/** 纯函数：视图状态 → 结果面板 vnode。 */
export function renderResults(view) {
  const results = buildResults(view)
  if (results.state !== 'ready') return renderStateNotice(results)

  const run = results.run
  const metaParts = [`求解器 ${run.solverId}`]
  if (run.elapsedMs !== undefined) metaParts.push(`${run.elapsedMs} ms`)
  if (Number.isInteger(run.dofs)) metaParts.push(`dofs=${run.dofs}`)
  if (run.inputHash !== undefined) metaParts.push(`输入哈希 ${run.inputHash}`)

  return h(
    'section',
    { class: 'bio-results', dataset: { state: 'ready' } },
    h('h3', { style: HEADING_STYLE }, '结果'),
    h('p', { style: NOTE_STYLE }, metaParts.join(' · ')),
    ...results.notices.map((notice) => h('p', { style: NONE_STYLE }, notice)),
    ...(results.cases.length === 0
      ? [h('p', { style: NOTE_STYLE }, '没有可显示的工况结果。')]
      : results.cases.map((item) => renderCase(item, run.dofs))),
    results.checks === null ? null : renderChecks(results.checks),
  )
}

/**
 * 结果面板暴露的两个**组合点**（别的插件往这里挂界面）。
 *
 * - `results.sections`：结果摘要下方追加"验算 / 配筋 / 对比"等分区（垂直堆叠）；
 * - `results.columns`：为"往结果表格里追加列"预留。v1 的右栏结果面板是摘要卡片、
 *   没有表格，因此它现在只是一个空容器——但**必须声明**：区域名是全局键，
 *   未声明时贡献插件注册到该区域会在 `context.region()` 处抛错。
 *
 * ⚠️ 外壳在 `context.setData()` 时会**卸载并重挂**区域里的所有贡献：写贡献的人
 * 不要依赖跨 setData 存在的 DOM 状态（输入框焦点、展开状态、滚动位置都会丢），
 * 需要保活的状态放到插件自己的 store 里。
 *
 * 造一个绑定指定 store 的结果面板（测试用）。
 */
export function createResultsPanel(store) {
  return createPanel({
    id: 'struct-workbench.results',
    title: '结果',
    slot: 'right',
    group: 'results',
    order: 30,
    icon: '∑',
    regions: ['results.sections', 'results.columns'],
    store,
    render: renderResults,
  })
}

/** 客户端插件注册的结果面板（右栏"结果"组，含两个组合点）。 */
export const resultsPanel = createResultsPanel(defaultStore)
