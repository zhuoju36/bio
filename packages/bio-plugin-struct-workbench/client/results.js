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

import { t } from './i18n.js'

import { createPanel } from './panel.js'
import {
  ALERT_STYLE,
  LIST_STYLE,
  NONE_STYLE,
  NOTE_STYLE,
  OK_STYLE,
  SUBHEADING_STYLE,
} from './styles.js'
import { store as defaultStore } from './store.js'
import {
  displayNumber,
  toDisplayForce,
  toDisplayLength,
  toDisplayMeasure,
  toDisplayMoment,
  toDisplayRotation,
} from './units.js'
import { h } from './vdom.js'
import {
  buildTimeHistoryView,
  curveCaption,
  drawTimeHistoryCurve,
  timeHistorySeries,
} from './time-history-view.js'

/** 每个结点前 3 个自由度是平动（`ux/uy/uz`），之后才是转动（`rx/ry/rz`）。 */
const TRANSLATION_DOF_COUNT = 3

/** 结果表的观感（与底栏表格同一套变量；结果面板只有摘要卡片，不引表格组件）。 */
const TABLE_STYLE = 'width:100%;border-collapse:collapse;font:12px system-ui,sans-serif'
const TABLE_HEAD_STYLE =
  'text-align:right;padding:4px 6px;border-bottom:1px solid #26313d;' +
  'color:#9fb3c6;font-weight:600;white-space:nowrap'
const TABLE_CELL_STYLE =
  'text-align:right;padding:3px 6px;border-bottom:1px solid #1c2732;color:#d8e2ec'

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
export function splitMaxAbsComponent(values, dofs, label = t('workbench.displacement')) {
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

/** 一个结点的自由度顺序（`frame3d` 的 6 自由度约定）。 */
const DOF_COMPONENT_LABELS = ['uX', 'uY', 'uZ', 'rX', 'rY', 'rZ']

/**
 * 把扁平结果数组里的下标翻成"结点 + 分量"。
 *
 * `index % dofs` 是分量（uX/uY/uZ/rX/rY/rZ），`floor(index / dofs) + 1` 是
 * 结点序号；这正是用户要的读法——"结点 3 · uZ"能直接回到模型里，而
 * "分量下标 14"只有写过映射的人看得懂（审计条目 ⑦）。
 *
 * `dofs` 不是 3/6 这类已知约定时**退回下标**：宁可给排障用的数字，
 * 也不猜一个可能是错的结点号。
 */
function componentLocationText(componentIndex, dofs) {
  if (!Number.isInteger(dofs) || dofs < 1) return `（分量下标 ${componentIndex}）`
  const component = componentIndex % dofs
  if (component >= DOF_COMPONENT_LABELS.length) return `（分量下标 ${componentIndex}）`
  const node = Math.floor(componentIndex / dofs) + 1
  return `（结点 ${node} · ${DOF_COMPONENT_LABELS[component]}）`
}

function extremumText(extrema, kind, dofs) {
  const value = extrema.value
  const formatted =
    kind === 'displacementTranslation'
      ? toDisplayLength(value)
      : kind === 'displacementRotation'
        ? toDisplayRotation(value)
        : kind === 'reactionTranslation'
          ? toDisplayForce(value)
          : toDisplayMoment(value)
  return `${formatted}${componentLocationText(extrema.componentIndex, dofs)}`
}

function buildCaseView(name, caseResult, dofs) {
  const displacement = splitMaxAbsComponent(caseResult?.displacements, dofs, t('workbench.displacement'))
  const reaction = splitMaxAbsComponent(caseResult?.reactions, dofs, t('workbench.reaction'))

  return {
    name,
    displacement: {
      translation:
        displacement.translation === undefined
          ? undefined
          : extremumText(displacement.translation, 'displacementTranslation', dofs),
      rotation:
        displacement.rotation === undefined
          ? undefined
          : extremumText(displacement.rotation, 'displacementRotation', dofs),
      problem: displacement.problem,
    },
    reaction: {
      translation:
        reaction.translation === undefined
          ? undefined
          : extremumText(reaction.translation, 'reactionTranslation', dofs),
      rotation:
        reaction.rotation === undefined
          ? undefined
          : extremumText(reaction.rotation, 'reactionRotation', dofs),
      problem: reaction.problem,
    },
    /** 问题去重：位移与反力可能同时报同一类数组问题。 */
    problems: [...new Set([displacement.problem, reaction.problem].filter((item) => item !== undefined))],
  }
}

function buildCheckItem(result, document) {
  const verdict = result?.verdict
  const verdictLabel = verdict === 'pass' ? '通过' : verdict === 'fail' ? '不通过' : t('workbench.skipped')
  const demand = finiteNumber(result?.demand)
  const capacity = finiteNumber(result?.capacity)
  const unit = typeof result?.unit === 'string' ? result.unit : undefined
  return {
    checkId: typeof result?.checkId === 'string' ? result.checkId : t('workbench.unknown-check'),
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
 * 把 `massParticipation` 折成 `方向 → 逐阶比值数组`。
 *
 * 方向只认 0/1/2（X/Y/Z）。条目形状不对就**跳过这一条**，不猜方向、不补 0；
 * 全部无效时返回空 Map，由调用方说明"内核没有返回参与质量"。
 */
function ratiosByDirection(massParticipation) {
  const byDirection = new Map()
  for (const entry of asArray(massParticipation)) {
    const direction = entry?.direction
    if (direction !== 0 && direction !== 1 && direction !== 2) continue
    if (!Array.isArray(entry.ratios)) continue
    byDirection.set(direction, entry.ratios)
  }
  return byDirection
}

/** 只保留字符串型的 `problems`：形状不对的条目不能变成 "[object Object]"。 */
function problemsOf(value) {
  return asArray(value).filter((item) => typeof item === 'string' && item.length > 0)
}

/**
 * 模态结果的表格视图。
 *
 * 模态是**整体特征值分析**，没有工况：右栏不能套静力布局（工况极值），
 * 否则用户会看到"没有可显示的工况结果"，而实际上频率表就在结果里。
 *
 * 缺数据时的规则（与 `results.js` 文件头一致）：
 *  - 频率缺省 → 不给周期（周期由频率算，不另编一个数）；
 *  - 参与质量缺省 → 该列显示 `—` 并说明"内核没有返回参与质量"，绝不显示 0；
 *  - 振型被体积上限截掉 → 说明原因（图形显示不可用，频率/周期仍有效）。
 */
function buildModalView(modal) {
  const problems = problemsOf(modal?.problems)
  const notes = []
  if (modal === null || typeof modal !== 'object' || Array.isArray(modal)) {
    return {
      kind: 'modal',
      rows: [],
      problems: ['求解器返回的 modal 不是对象：无法读取频率 / 振型，请重新求解或升级内核。'],
      notes: [],
      emptyText: '没有可显示的模态结果。',
    }
  }

  const frequencies = Array.isArray(modal.frequencies) ? modal.frequencies : undefined
  const byDirection = ratiosByDirection(modal.massParticipation)
  const rows = []
  if (frequencies !== undefined) {
    for (let index = 0; index < frequencies.length; index += 1) {
      const frequency = frequencies[index]
      const period =
        typeof frequency === 'number' && Number.isFinite(frequency) && frequency > 0
          ? 1 / frequency
          : undefined
      rows.push({
        order: String(index + 1),
        // `displayNumber` 负责 1e-9 归零；缺值 / 非数给 `—`，不显示 0。
        frequency: displayNumber(frequency),
        period: displayNumber(period),
        ratioX: displayNumber(byDirection.get(0)?.[index]),
        ratioY: displayNumber(byDirection.get(1)?.[index]),
        ratioZ: displayNumber(byDirection.get(2)?.[index]),
      })
    }
  }

  if (frequencies === undefined) {
    notes.push(
      '内核没有返回固有频率（modal.frequencies 缺省）：这一份结果里没有频率 / 周期可显示。',
    )
  } else if (frequencies.length === 0) {
    notes.push('内核返回的固有频率数组为空：无法显示任何阶次，这不等于"频率为 0"。')
  }
  if (byDirection.size === 0) {
    notes.push(
      '内核没有返回振型参与质量（modal.massParticipation 缺省）：X / Y / Z 列显示「—」，' +
        '不补 0（"没返回"与"参与质量为零"是两件事）。',
    )
  }
  if (modal.modesOmitted === true) {
    notes.push(
      `${typeof modal.modesOmittedReason === 'string' ? `振型未随结果传输：${modal.modesOmittedReason}` : '振型未随结果传输（数据过大）。'}`,
    )
  }
  if (modal.modes === undefined && modal.modesOmitted !== true && modal.modes !== null) {
    notes.push('内核没有返回振型向量（modal.modes 缺省）：波形图不可用，频率表不受影响。')
  }
  if (modal.converged === false) {
    notes.push('本次模态求解未收敛（converged=false）：频率可用于判断量级，但不是可信的最终解。')
  }

  return {
    kind: 'modal',
    rows,
    problems,
    notes,
    emptyText: '没有可显示的固有频率：内核没有返回 modal.frequencies。',
  }
}

/**
 * 屈曲结果的表格视图。
 *
 * 屈曲因子 = 临界荷载 ÷ **参考工况荷载**。结果里**没有**参考工况的轴力，
 * 所以这里只给因子，不编"临界荷载"列：
 * 用因子 × 轴力去算临界荷载需要构件轴力，而屈曲结果不含工况内力（`cases` 为空）。
 */
function buildBucklingView(buckling) {
  const problems = problemsOf(buckling?.problems)
  const notes = []
  if (buckling === null || typeof buckling !== 'object' || Array.isArray(buckling)) {
    return {
      kind: 'buckling',
      rows: [],
      problems: ['求解器返回的 buckling 不是对象：无法读取屈曲因子，请重新求解或升级内核。'],
      notes: [],
      emptyText: '没有可显示的屈曲结果。',
    }
  }

  const factors = Array.isArray(buckling.factors) ? buckling.factors : undefined
  const rows = []
  if (factors !== undefined) {
    for (let index = 0; index < factors.length; index += 1) {
      rows.push({
        order: String(index + 1),
        factor: displayNumber(factors[index]),
      })
    }
  }

  if (factors === undefined) {
    notes.push('内核没有返回屈曲因子（buckling.factors 缺省）：没有阶次可显示。')
  } else if (factors.length === 0) {
    notes.push('内核返回的屈曲因子数组为空：不能据此认为"没有屈曲风险"。')
  }
  const referenceCase =
    typeof buckling.referenceCase === 'string' && buckling.referenceCase !== ''
      ? buckling.referenceCase
      : undefined
  if (referenceCase === undefined) {
    notes.push(
      '参考工况未登记：求解器没有返回参考工况名，屈曲因子对应的荷载请按本次求解的约定理解，' +
        '不要假定是文档里的第一条工况。',
    )
  } else {
    notes.push(`参考工况：${referenceCase}（屈曲因子 = 临界荷载 ÷ 该工况荷载）。`)
  }
  notes.push(
    '屈曲结果不含参考工况的构件轴力，因此不显示"临界荷载 = 因子 × 轴力"；' +
      '需要临界荷载时请用因子乘以该工况下对应构件的轴力。',
  )
  if (buckling.modesOmitted === true) {
    notes.push(
      `${typeof buckling.modesOmittedReason === 'string' ? `屈曲模态未随结果传输：${buckling.modesOmittedReason}` : '屈曲模态未随结果传输（数据过大）。'}`,
    )
  }

  return {
    kind: 'buckling',
    rows,
    problems,
    notes,
    emptyText: '没有可显示的屈曲因子：内核没有返回 buckling.factors。',
  }
}

/**
 * 结果里"整体特征值分析"（模态 / 屈曲）的分支。
 *
 * 按**结果里的字段**判断，而不是按 `analysisType` 字符串：`modal` / `buckling`
 * 出现即代表求解器确实做了那类分析（契约见 `SolveResult`）；用文档里的类型判断
 * 会让"文档写着 modal、结果其实是旧静力"显示成模态面板。
 */
function buildAnalysisView(result, view, dofs) {
  // 时程结果优先：它是逐工况的**时间过程**，不能套静力极值布局。
  if (result.timeHistory !== undefined && result.timeHistory !== null) {
    const ui = view?.ui
    // 点峰值表某一行切换曲线：界面状态放在面板自己的 `ui`（跨重绘保留），
    // 改完调 `ui.repaint()`；没有 ui（纯函数测试）时是 no-op。
    const onSelect = (dof) => {
      if (ui === null || typeof ui !== 'object') return
      ui.selectedDof = dof
      if (typeof ui.repaint === 'function') ui.repaint()
    }
    return buildTimeHistoryView(result.timeHistory, dofs, {
      ...(Number.isInteger(ui?.selectedDof) ? { selectedDof: ui.selectedDof } : {}),
      onSelect,
    })
  }
  if (result.modal !== undefined && result.modal !== null) return buildModalView(result.modal)
  if (result.buckling !== undefined && result.buckling !== null) return buildBucklingView(result.buckling)
  return null
}

/** 文档里声明为时程的工况名（取自 `loadCases`，畸形条目跳过）。 */
function timeHistoryCaseNames(document) {
  const names = []
  const cases = Array.isArray(document?.loadCases) ? document.loadCases : []
  for (const loadCase of cases) {
    if (loadCase === null || typeof loadCase !== 'object') continue
    if (loadCase.type !== 'time-history') continue
    if (typeof loadCase.name === 'string' && loadCase.name !== '') names.push(loadCase.name)
  }
  return names
}

/**
 * 没有时程结果时的说明（含"这条时程工况为什么没结果"的**原文**）。
 *
 * 求解失败（例如时程工况设成 modal / nonlinear 被内核拒绝）时，编排层把
 * `problems[name].message` 原样带在结果里；界面**不改写**它——用户要拿这句话
 * 去文档里定位设置。没有声明时程工况时给"先建工况再求解"的空态。
 */
function buildTimeHistoryPlaceholder(result, document) {
  const declared = timeHistoryCaseNames(document)
  const problems = []
  for (const name of declared) {
    const problem = result.problems?.[name]
    if (problem === null || typeof problem !== 'object') continue
    if (typeof problem.message !== 'string' || problem.message.length === 0) continue
    const status = typeof problem.status === 'string' ? problem.status : t('workbench.incomplete')
    problems.push(`工况「${name}」（${status}）没有产出结果：${problem.message}`)
  }
  return {
    declared,
    problems,
    emptyText:
      declared.length > 0
        ? '当前结果没有时程数据：这条时程工况没有产出结果（原因见上）。'
        : '当前结果没有时程数据：先建时程工况并求解。',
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
 *
 * `ready` 时按**结果形状**分派：模态 / 屈曲给 `analysis`（表格），其余给
 * `cases`（工况极值）。两条分支互斥，静力布局不会被套到模态结果上。
 */
export function buildResults(view) {
  const stale = view?.stale === true
  const run = view?.run
  // 上一次求解请求的**服务端原文**（客户端命令层记录）。它与"有没有结果"分开：
  // 求解抛错时不会有新 run，但用户必须看到错误原文，而不是停在"尚未求解"。
  const solveError =
    typeof view?.solveError === 'string' && view.solveError.length > 0
      ? view.solveError
      : null

  // 首次打开文档、还没点过求解：这是正常状态，不能套"过期"的告警。
  // 有 `resultError` 时把它附在后面——读结果失败与"从未求解"是两件事。
  if (run === undefined && !stale) {
    const readError =
      typeof view?.resultError === 'string' && view.resultError.length > 0
        ? ` 读取结果失败：${view.resultError}`
        : ''
    return {
      state: 'unsolved',
      message: t('workbench.not-solved'),
      detail: `点「求解」（F5）后这里显示结果。${readError}`,
      run: null,
      analysis: null,
      cases: [],
      checks: null,
      notices: [],
      solveError,
    }
  }

  if (stale || run === undefined) {
    const reason =
      typeof view?.resultError === 'string' && view.resultError.length > 0
        ? ` 原因：${view.resultError}`
        : ''
    return {
      state: 'expired',
      message: t('workbench.results-expired'),
      detail:
        '模型已改，点「求解」（F5）重算。' +
        '界面不显示任何旧数值，也不显示由旧结果算出的规范判据。' +
        reason,
      run: null,
      analysis: null,
      cases: [],
      checks: null,
      notices: [],
      solveError,
    }
  }

  const result = run.result
  if (result === null || result === undefined || typeof result !== 'object') {
    return {
      state: 'invalid',
      message: '结果数据不完整：求解器没有返回 result。',
      detail: '没有可显示的数字；请重新运行分析。',
      run: null,
      analysis: null,
      cases: [],
      checks: null,
      notices: [],
      solveError,
    }
  }

  const casesRecord = result.cases
  if (casesRecord === null || casesRecord === undefined || typeof casesRecord !== 'object') {
    return {
      state: 'invalid',
      message: '结果数据不完整：求解器没有返回 cases。',
      detail: '没有可显示的数字；请重新运行分析。',
      run: null,
      analysis: null,
      cases: [],
      checks: null,
      notices: [],
      solveError,
    }
  }

  // 先分支：模态 / 屈曲结果是**整体特征值分析**，没有工况。不能先按下标遍历
  // `cases` 再补一句"没有工况"——那会把"频率表就在手边"显示成"什么也没有"。
  const analysis = buildAnalysisView(result, view, run.dofs)
  const cases =
    analysis === null
      ? Object.entries(casesRecord).map(([name, caseResult]) =>
          buildCaseView(name, caseResult, run.dofs),
        )
      : []
  // 时程分支之外（静力 / 模态 / 屈曲）也给一块明确的时程空态：用户不需要去猜
  // "是不是面板没画"，而是看到"当前结果没有时程数据：先建时程工况并求解"。
  const timeHistory =
    analysis === null || analysis.kind !== 'time-history'
      ? buildTimeHistoryPlaceholder(result, view?.document)
      : null

  const notices = []
  if (analysis === null && cases.length === 0) {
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
      solverId: typeof run.solverId === 'string' ? run.solverId : t('workbench.unknown-solver'),
      dofs: run.dofs,
      elapsedMs: finiteNumber(run.elapsedMs),
      inputHash: typeof run.inputHash === 'string' ? run.inputHash : undefined,
      ranAt: typeof run.ranAt === 'string' ? run.ranAt : undefined,
    },
    analysis,
    cases,
    timeHistory,
    checks: buildChecksView(view),
    notices,
    solveError,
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
 *
 * 不再画内容区标题「结果」：右栏堆叠段标题已经写着「结果」，内容区再写
 * 一遍只是同一层级说两次（审计条目 ③）。
 */
function renderStateNotice(results) {
  const expired = results.state === 'expired'
  return h(
    'section',
    { class: 'bio-results', dataset: { state: results.state } },
    h(
      'div',
      {
        style: expired ? ALERT_STYLE : NOTE_STYLE,
        class: expired ? 'bio-result-stale' : 'bio-result-unsolved',
      },
      results.message,
    ),
    h('p', { style: NOTE_STYLE }, results.detail),
    // 求解抛错时没有新 run，但错误原文必须留在面板上（服务端消息不改写）。
    results.solveError === null || results.solveError === undefined
      ? null
      : h(
          'p',
          { class: 'bio-result-solve-error', style: ALERT_STYLE },
          `求解失败（服务端原文）：${results.solveError}`,
        ),
  )
}

function renderCase(item, dofs) {
  const rows = []
  if (item.displacement.translation !== undefined) {
    rows.push(h('dt', null, t('workbench.max-translation')), h('dd', null, item.displacement.translation))
  }
  if (item.displacement.rotation !== undefined) {
    rows.push(h('dt', null, t('workbench.max-rotation')), h('dd', null, item.displacement.rotation))
  }
  if (item.reaction.translation !== undefined) {
    rows.push(h('dt', null, t('workbench.max-reaction-translation')), h('dd', null, item.reaction.translation))
  }
  if (item.reaction.rotation !== undefined) {
    rows.push(h('dt', null, t('workbench.max-reaction-rotation')), h('dd', null, item.reaction.rotation))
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
    h('h4', { style: SUBHEADING_STYLE }, t('workbench.code-checks')),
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

/** 结果表：表头写清量纲，数字由 `displayNumber` 负责归零 / 缺值。 */
function renderTable(headers, rows) {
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

/**
 * 时程结果扇区：峰值表 + 时间-位移曲线。
 *
 * 峰值表的一行就是"选一个自由度"的入口（点行 → 曲线切换到该自由度），
 * 不额外做一个 `<select>`：表格里本来就有全部候选，点哪行看哪行最直接，
 * 也避免了给极简 vdom 加一层 select 的 change 事件绑定。
 *
 * 峰值表与曲线**都只从峰值 / 单个自由度的历史取数**，从不遍历整条历史去拼
 * 全表——几百万个数不是界面该读的东西。
 */
function renderTimeHistory(analysis) {
  const rows = analysis.rows.map((row) =>
    h(
      'tr',
      {
        class: `bio-th-peak-row${row.selected ? ' is-selected' : ''}`,
        dataset: { dof: String(row.dof), selected: row.selected ? 'true' : 'false' },
        onClick: () => analysis.onSelect(row.dof),
        title: '在曲线上显示这个自由度的时间过程',
        style: row.selected
          ? 'background:#17212c;outline:1px solid #2f4a63;cursor:pointer'
          : 'cursor:pointer',
      },
      h('td', { style: TABLE_CELL_STYLE }, row.dofText),
      h('td', { style: TABLE_CELL_STYLE }, row.location),
      h('td', { style: TABLE_CELL_STYLE }, row.valueText),
    ),
  )

  const series =
    analysis.selected === null
      ? undefined
      : timeHistorySeries(analysis.history, analysis.selected.dof, { dofs: analysis.dofs })

  const curve =
    series === undefined
      ? h(
          'p',
          { style: NOTE_STYLE, class: 'bio-th-curve-unavailable' },
          '时间-位移曲线不可用：结果里没有该自由度的整条位移历史（见下方说明）。',
        )
      : h(
          'div',
          { class: 'bio-th-curve-block' },
          h('canvas', {
            class: 'bio-th-curve',
            title:
              `时间-位移曲线：${analysis.selected.location}（${analysis.selected.axisTitle}）`,
            style:
              'width:100%;height:200px;display:block;background:#0d1218;' +
              'border:1px solid #26313d;border-radius:4px;margin:6px 0 2px',
            // ref 在元素建好后调用（此时 canvas 已存在、还未挂到文档上）：
            // 宽高由 draw 直接设内部像素，不依赖布局，也不怕 0 尺寸。
            ref: (element) => drawTimeHistoryCurve(element, series),
          }),
          h('p', { style: NOTE_STYLE, class: 'bio-th-axis' }, curveCaption(series)),
        )

  return h(
    'section',
    {
      class: 'bio-result-analysis kind-time-history',
      dataset: { analysis: 'time-history', caseName: analysis.caseName },
    },
    h('h4', { style: SUBHEADING_STYLE }, `时程结果（工况「${analysis.caseName}」）`),
    rows.length === 0
      ? h('p', { style: NOTE_STYLE }, analysis.emptyText)
      : h(
          'div',
          { class: 'bio-th-peaks' },
          h(
            'p',
            { style: NOTE_STYLE },
            `峰值表（点一行切换曲线）：dt = ${String(analysis.dt ?? '—')} s，` +
              `steps = ${String(analysis.steps ?? '—')}，按绝对值降序最多 20 行。`,
          ),
          h(
            'table',
            { class: 'bio-result-table bio-th-peak-table', style: TABLE_STYLE },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                ...[t('workbench.dof'), t('workbench.location'), '峰值位移 / 转角'].map((text) =>
                  h('th', { style: TABLE_HEAD_STYLE }, text),
                ),
              ),
            ),
            h('tbody', null, ...rows),
          ),
        ),
    ...(analysis.selected === null ? [] : [curve]),
    ...analysis.problems.map((problem) => h('p', { style: ALERT_STYLE }, problem)),
    ...analysis.notes.map((note) => h('p', { style: NOTE_STYLE }, note)),
  )
}

/**
 * 没有时程结果时的时程空态（静力 / 模态 / 屈曲结果下也显示）。
 *
 * 有声明过时程工况但没有结果时，把 `problems` 里的**服务端原文**贴出来：
 * "时程工况设成 modal 被内核拒绝"这类错误必须可定位，而不是只显示"没有数据"。
 */
function renderTimeHistoryPlaceholder(section) {
  return h(
    'section',
    {
      class: 'bio-result-analysis kind-time-history is-empty',
      dataset: { analysis: 'time-history-empty' },
    },
    h('h4', { style: SUBHEADING_STYLE }, t('workbench.time-history-results')),
    ...section.problems.map((problem) =>
      h('p', { class: 'bio-th-problem', style: ALERT_STYLE }, problem),
    ),
    h('p', { style: NOTE_STYLE, class: 'bio-th-empty' }, section.emptyText),
  )
}

/**
 * 模态 / 屈曲结果扇区。
 *
 * 表格列写死在这里（而不是用 `results.columns` 组合点）：这两类结果的列由
 * 契约决定（阶次/频率/周期/参与质量、阶次/因子），别的插件目前没有它们的列。
 */
function renderAnalysis(analysis) {
  if (analysis.kind === 'time-history') return renderTimeHistory(analysis)
  const headers =
    analysis.kind === 'modal'
      ? [t('workbench.mode'), '频率 f (Hz)', t('workbench.period-t-s'), t('workbench.mass-participation-x'), t('workbench.mass-participation-y'), t('workbench.mass-participation-z')]
      : [t('workbench.mode'), t('workbench.buckling-factor')]
  const rows = analysis.rows.map((row) =>
    analysis.kind === 'modal'
      ? [row.order, row.frequency, row.period, row.ratioX, row.ratioY, row.ratioZ]
      : [row.order, row.factor],
  )

  return h(
    'section',
    {
      class: `bio-result-analysis kind-${analysis.kind}`,
      dataset: { analysis: analysis.kind },
    },
    h(
      'h4',
      { style: SUBHEADING_STYLE },
      analysis.kind === 'modal' ? '自振模态' : t('workbench.elastic-buckling'),
    ),
    rows.length === 0
      ? h('p', { style: NOTE_STYLE }, analysis.emptyText)
      : renderTable(headers, rows),
    ...analysis.problems.map((problem) => h('p', { style: ALERT_STYLE }, problem)),
    ...analysis.notes.map((note) => h('p', { style: NOTE_STYLE }, note)),
  )
}

/** 纯函数：视图状态 → 结果面板 vnode。 */
export function renderResults(view) {
  const results = buildResults(view)
  if (results.state !== 'ready') return renderStateNotice(results)

  const run = results.run
  const metaParts = [`求解器 ${run.solverId}`]
  if (run.elapsedMs !== undefined) metaParts.push(`${run.elapsedMs} ms`)
  // `dofs=6` 是求解器字段名，界面写人话（审计条目 ⑦）；哈希保留，
  // 它是排障唯一凭据。
  if (Number.isInteger(run.dofs)) metaParts.push(`每结点 ${run.dofs} 自由度`)
  if (run.inputHash !== undefined) metaParts.push(`输入哈希 ${run.inputHash}`)

  return h(
    'section',
    {
      class: 'bio-results',
      dataset: {
        state: 'ready',
        ...(results.analysis === null ? {} : { analysis: results.analysis.kind }),
      },
    },
    // 不写内容区标题「结果」：右栏堆叠段标题已经表达层级（审计条目 ③）。
    h('p', { style: NOTE_STYLE }, metaParts.join(' · ')),
    ...(results.solveError === null || results.solveError === undefined
      ? []
      : [
          h(
            'p',
            { class: 'bio-result-solve-error', style: ALERT_STYLE },
            `求解失败（服务端原文）：${results.solveError}`,
          ),
        ]),
    ...results.notices.map((notice) => h('p', { style: NONE_STYLE }, notice)),
    // 模态 / 屈曲 / 时程：整体分析或时间过程，没有静力极值可言，走各自分支。
    results.analysis === null ? null : renderAnalysis(results.analysis),
    ...(results.analysis === null
      ? results.cases.length === 0
        ? [h('p', { style: NOTE_STYLE }, '没有可显示的工况结果。')]
        : results.cases.map((item) => renderCase(item, run.dofs))
      : []),
    results.timeHistory === null || results.timeHistory === undefined
      ? null
      : renderTimeHistoryPlaceholder(results.timeHistory),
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
    title: t('workbench.results'),
    slot: 'right',
    group: 'results',
    order: 30,
    icon: '∑',
    regions: ['results.sections', 'results.columns'],
    store,
    // 面板自己的界面状态：当前曲线画的是哪个全局自由度。
    // 放在 `ui` 而不是 store：切一条曲线不该让别的面板重画，也不该进文档。
    // `repaint` 由 panel.js 注入；点峰值表后调它重画整块结果区。
    createUi: (repaint) => ({
      selectedDof: undefined,
      repaint,
    }),
    render: renderResults,
  })
}

/** 客户端插件注册的结果面板（右栏"结果"组，含两个组合点）。 */
export const resultsPanel = createResultsPanel(defaultStore)
