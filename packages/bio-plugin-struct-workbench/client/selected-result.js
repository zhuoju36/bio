/**
 * 右栏「结果」面板的**选中对象视图模型**（P158，纯函数，不碰 DOM / three）。
 *
 * ## 为什么重写结果面板
 *
 * 用户裁决：右栏结果面板只用来显示**选中的单个构件或单个结点**的结果。
 * 旧面板按工况汇总极值、模态频率表、时程曲线与规范验算判据——那些数字没有
 * "它属于哪一根构件 / 哪一个结点"的上下文，用户很容易把 A 构件的极值读成
 * 当前选中的 B 构件。现在选择状态是**第一道闸门**：没有唯一目标时，面板不
 * 显示任何结果数字（连旧的汇总都不显示），只提示用户去选。
 *
 * 判据顺序（顺序本身就是契约）：
 *
 *  1. 选择不唯一（0 个 / 多个 / 构件与结点混选）→ 只给提示，**不进入结果分支**；
 *  2. 唯一目标后，才判断结果三态：尚未求解 / 已过期 / 结果形状坏掉；
 *  3. 最后才按目标类型（构件 / 结点）和结果类型（静力 / 模态 / 屈曲 / 时程 /
 *     施工阶段）分派。
 *
 * ## 数据口径
 *
 * - 文档层一律 SI（N、N·m、m、rad），本模块只在格式化时调用 `units.js`；
 * - 构件端力表 `localEndForces` / `globalEndForces` 是**逐单元**的：局部 12 元组只在
 *   `basis === 'local'` 且 `type ∈ {frame3d, frame3d-plastic, frame3d-corotational}` 时按构件端力解释；
 *   面单元（shell3/shell4 等）是全局分量，**不**硬凑成梁端六分量；
 * - 局部 12 元组布局：i 端 0–5、j 端 6–11；截面内力（受拉为正）的换算是
 *   `i: N=-l[0], Vy=+l[1], …`、`j: N=+l[6], Vy=-l[7], …`（与视口/结果表同一
 *   口径，见 `results-components.js` 文件头）。**不静默翻号**：UI 上写清
 *   `N = −local[0] = +local[6]`；
 * - 结点结果按**分析结点顺序**取：先在本机快照的 `nodeOrder` 里查选中结点 id
 *   的位置，再乘 `dofs`。v8 的结点 id 是 joint id（可稀疏到 10001994），
 *   绝不能拿 `nodeId - 1` 当数组下标；旧宿主无 `nodeOrder` 时才保留兼容回退。
 *   `dofs` 不可信、长度不是整数倍、越界、含 NaN/Infinity 时**整块不给数字**；
 * - 缺数据一律显式说明原因，绝不补 0：0 是一个合法的内力 / 位移。
 *
 * 返回值是纯对象（可被 Node 测试直接断言），渲染只在 `results.js`。
 */

import { t } from './i18n.js'
import { memberKindLabel } from './labels.js'
import {
  envelopeOf,
  isRecord,
  isResponseSpectrumEntry,
  isStaticLikeEntry,
  omissionReasons,
  responseSpectrumOf,
} from './result-outcomes.js'
import { isFrame3dLocalElementType, readEndForceTable } from './results-components.js'
import {
  displayNumber,
  toDisplayForce,
  toDisplayLength,
  toDisplayMoment,
  toDisplayRotation,
} from './units.js'

/**
 * @typedef {object} SelectedResultElementRow
 * @property {number} elementId
 * @property {string} type
 * @property {string} basis
 * @property {Array<{key: string, label: string, i: string, j: string}>} components
 */

/**
 * 结果面板的视图模型。所有字段都可能是缺省的：调用方按 `state` 分派，
 * 不要假定 `ready` 一定有行（还没选工况 / 结果是模态时行就是空）。
 *
 * @typedef {object} SelectedResultView
 * @property {'no-selection'|'multi-selection'|'unsolved'|'expired'|'invalid'|'ready'} state
 * @property {string} [message]
 * @property {string} [detail]
 * @property {object|null} [selection]
 * @property {'multiple'|'ambiguous'} [selectionKind]
 * @property {number} [count]
 * @property {{kind: 'member'|'node', id: number, name?: string, type?: string,
 *   label: string, member?: object|null}|null} [target]
 * @property {string|null} [caseName]
 * @property {boolean} [caseRequired]
 * @property {boolean} [unsupported]
 * @property {boolean} [surface]
 * @property {SelectedResultElementRow[]} [rows]
 * @property {Array<object>} [surfaceRows]
 * @property {{rows: Array<{key: string, label: string, value: string}>,
 *   note?: string, problem?: string}} [displacements]
 * @property {{rows: Array<{key: string, label: string, value: string}>,
 *   note?: string}} [reactions]
 * @property {string[]} [notes]
 * @property {string[]} [problems]
 * @property {string|null} [solveError]
 */

/** 可当作局部 12 元组解释的框架单元类型。 */
const FRAME_ELEMENT_TYPES = new Set(['frame3d', 'frame3d-plastic', 'frame3d-corotational'])

/** 面单元类型前缀：这些段的端力不是局部 12 元组。 */
const SURFACE_ELEMENT_TYPE_PREFIXES = ['shell', 'plate', 'membrane']

/**
 * 构件端力的六个截面内力分量（局部元组下标 + 符号）。
 *
 * 与 `results-components.js` 的 `FORCE_COMPONENT_SPECS` 同一口径；那个文件
 * 没有导出该常量，这里保留一份镜像，并由 `selected-result.test.js` 的数值
 * 断言钉住（i/j 两端、N 的符号、单位换算）。
 */
const END_FORCE_COMPONENTS = [
  { key: 'N', labelKey: 'workbench.component.axial', i: 0, j: 6, signI: -1, signJ: 1, unit: 'force' },
  { key: 'V_v', labelKey: 'workbench.component.shear-v', i: 1, j: 7, signI: 1, signJ: -1, unit: 'force' },
  { key: 'V_w', labelKey: 'workbench.component.shear-w', i: 2, j: 8, signI: 1, signJ: -1, unit: 'force' },
  { key: 'T', labelKey: 'workbench.component.torsion', i: 3, j: 9, signI: -1, signJ: 1, unit: 'moment' },
  { key: 'M_v', labelKey: 'workbench.component.moment-v', i: 4, j: 10, signI: -1, signJ: 1, unit: 'moment' },
  { key: 'M_w', labelKey: 'workbench.component.moment-w', i: 5, j: 11, signI: -1, signJ: 1, unit: 'moment' },
]

/** 结点自由度顺序（`frame3d` 6 自由度约定）。 */
const DOF_LABELS = ['uX', 'uY', 'uZ', 'rX', 'rY', 'rZ']

/** 反力分量顺序。 */
const REACTION_LABELS = ['FX', 'FY', 'FZ', 'MX', 'MY', 'MZ']

function asArray(value) {
  return Array.isArray(value) ? value : []
}

/** 数值向量兼容普通数组与 TypedArray（求解器直传时可能是 Float64Array）。 */
function isVectorLike(value) {
  return Array.isArray(value) || ArrayBuffer.isView(value)
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 任意输入 → 正整数组（去重、保持顺序、坏 id 丢弃）。 */
function normalizeIds(value) {
  const ids = []
  const seen = new Set()
  for (const item of asArray(value)) {
    const id = Number(item)
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/**
 * 归一化选择状态。
 *
 * 正常路径读 `selectionSet`（视口 / 树 / 表都写它）。只有旧宿主完全没有这个
 * 字段时才退回主选中 `selection`——两条路径都读会让"集合为空但主选中还在"的
 * 瞬间显示成有目标，而画布上其实没有选中。
 */
function selectionOf(view) {
  const raw = view?.selectionSet
  if (isRecord(raw)) {
    return { members: normalizeIds(raw.members), nodes: normalizeIds(raw.nodes) }
  }
  const kind = view?.selection?.kind
  const id = Number(view?.selection?.id)
  if (!Number.isInteger(id) || id <= 0) return { members: [], nodes: [] }
  if (kind === 'node') return { members: [], nodes: [id] }
  if (kind === 'member') return { members: [id], nodes: [] }
  return { members: [], nodes: [] }
}

/** 面板的公共空态：`message` 是唯一可见文本，不带任何结果数字。 */
function selectionNotice(state, message, selection, extra = {}) {
  return {
    state,
    message,
    detail: '',
    selection,
    target: null,
    caseName: null,
    ...extra,
  }
}

/** 结果三态（尚未求解 / 已过期 / 结果形状坏掉）的公共空态。 */
function resultStateNotice(state, message, detail, target, solveError, extra = {}) {
  return {
    state,
    message,
    detail,
    selection: null,
    target,
    caseName: null,
    solveError,
    ...extra,
  }
}

/** 构件目标：文档里的 id / 名称 / 类型；查不到文档条目时只给 id，不编类型。 */
function memberTarget(document, memberId) {
  const member = asArray(document?.members).find(
    (item) => finiteNumber(item?.id) === memberId,
  )
  const name = typeof member?.name === 'string' && member.name.length > 0 ? member.name : undefined
  const kindLabel = member === undefined ? undefined : memberKindLabel(member)
  return {
    kind: 'member',
    id: memberId,
    name,
    type: kindLabel ?? (typeof member?.kind === 'string' ? member.kind : undefined),
    // 面板标题统一写「构件 #id · 名称」；构件种类（框架 / 面等）单独一行，
    // 不再把 "框架 #1" 当成对象名（用户按"构件"识别对象，种类是属性）。
    label:
      name === undefined
        ? t('workbench.selected-results.member.title', { id: String(memberId) })
        : t('workbench.selected-results.member.title-named', {
            id: String(memberId),
            name,
          }),
    member: member ?? null,
  }
}

/** 结点目标：派生结点没有文档条目，名称只有 id。 */
function nodeTarget(nodeId) {
  return {
    kind: 'node',
    id: nodeId,
    name: undefined,
    type: t('workbench.selected-results.node.title', { id: String(nodeId) }),
    label: t('workbench.selected-results.node.title', { id: String(nodeId) }),
  }
}

/**
 * 结果是哪一类整体分析（没有对应字段时返回 `undefined`）。
 *
 * 只看 `result.cases[caseName].kind`（模态/屈曲/时程不再有顶层通道）。
 */
function analysisKindOf(result, run, caseName) {
  if (!isRecord(result)) return undefined
  if (typeof caseName === 'string' && caseName !== '') {
    if (isRecord(result.cases)) {
      const entry = result.cases[caseName]
      if (isRecord(entry)) {
        if (entry.kind === 'modal') return 'modal'
        if (entry.kind === 'buckling') return 'buckling'
        if (entry.kind === 'time-history') return 'time-history'
      }
    }
  }
  if (isRecord(run?.staged) || Array.isArray(run?.stages)) return 'staged'
  return undefined
}

/**
 * 当前结果的**静力类**工况/组合表。
 *
 * 只取 `cases` 里的静力类变体（static / nonlinear / p-delta / arc-length）、
 * 反应谱工况（ADR-0075，正幅值）与独立的 `combinations`（含组合包络）；
 * 模态/屈曲/时程不是静力结果，不进入结果面板。
 */
function staticCasesOf(result) {
  if (!isRecord(result)) {
    return { problem: t('workbench.selected-results.invalid-result') }
  }
  const cases = result.cases
  if (!isRecord(cases)) {
    return { problem: t('workbench.selected-results.invalid-cases') }
  }
  const staticCases = {}
  for (const [name, entry] of Object.entries(cases)) {
    if (!isRecord(entry)) continue
    if (isStaticLikeEntry(entry) || isResponseSpectrumEntry(entry)) {
      staticCases[name] = entry
    }
  }
  if (isRecord(result.combinations)) {
    for (const [name, combination] of Object.entries(result.combinations)) {
      if (isRecord(combination)) staticCases[name] = combination
    }
  }
  return { names: Object.keys(staticCases), cases: staticCases }
}

/**
 * 决定面板显示哪条静力工况。
 *
 * 规则（不许"随便挑第一条"）：
 *  1. 结果页下拉当前值（`resultCase`）**在静力结果里** → 用它；
 *  2. 否则用本次求解记录的唯一工况名（`run.caseName`）；
 *  3. 只有一条静力结果 → 用它；
 *  4. 多条但没选中 → 提示去下拉里选；
 *  5. 没有静力结果 → 模态/屈曲/时程/施工阶段提示，或"没有可显示的工况"。
 */
function resolveCase(result, run, view) {
  const casesView = staticCasesOf(result)
  if (casesView.problem !== undefined) return { problem: casesView.problem }
  const { cases, names } = casesView
  const requested =
    typeof view?.resultCase === 'string' && view.resultCase !== '' ? view.resultCase : null
  const runCase =
    typeof run?.caseName === 'string' && run.caseName !== '' ? run.caseName : null
  const analysisKind = analysisKindOf(result, run, requested ?? runCase)

  if (requested !== null) {
    if (Object.hasOwn(cases, requested)) return { caseName: requested, caseResult: cases[requested] }
    // 被拒绝 / 未生成的组合（如非 linear-add 引用 RSA）：服务端写 problems；
    // 显示原文原因，不伪装成"结果里没有这条工况"。
    const rejected = isRecord(result.problems) ? result.problems[requested] : undefined
    if (isRecord(rejected) && typeof rejected.message === 'string' && rejected.message.trim() !== '') {
      return {
        problem: t('workbench.selected-results.case-rejected', {
          case: requested,
          reason: rejected.message,
        }),
      }
    }
    // 选中的是模态 / 屈曲 / 时程等非静力工况：静力表里当然没有它。
    if (analysisKind !== undefined) return { unsupported: true, caseName: requested, analysisKind }
    return {
      problem: t('workbench.selected-results.case-missing', { case: requested }),
    }
  }

  if (runCase !== null && Object.hasOwn(cases, runCase)) {
    return { caseName: runCase, caseResult: cases[runCase] }
  }
  if (names.length === 1) {
    const only = names[0]
    return { caseName: only, caseResult: cases[only] }
  }
  if (names.length > 1) return { caseRequired: true }
  if (analysisKind !== undefined) {
    return { unsupported: true, caseName: runCase, analysisKind }
  }
  return { problem: t('workbench.selected-results.no-cases') }
}

function isSurfaceElementType(type) {
  if (typeof type !== 'string') return false
  return SURFACE_ELEMENT_TYPE_PREFIXES.some((prefix) => type.startsWith(prefix))
}

/**
 * 选中的构件派生出了哪些单元。
 *
 * 只认宿主桥接的 `memberToElements`（`Map<memberId, elementIds>`）。没有它时
 * **只做一种受限回退**：端力表里恰好出现一个与构件 id 相同的单元 id——这是
 * 旧模型"构件 id 与单元 id 相同"的遗留形状；映射存在时绝不按 id 相等去猜
 * （细分 / 变截面构件会读到别人的端力）。
 *
 * @returns {{ ids: number[], fallback?: boolean } | { problem: string }}
 */
function derivedElementIds(view, caseResult, memberId) {
  const map = view?.memberToElements
  if (map instanceof Map) {
    const raw = map.get(memberId)
    const ids = normalizeIds(raw)
    if (ids.length === 0) {
      return {
        problem: t('workbench.selected-results.no-derived-element', { id: String(memberId) }),
      }
    }
    return { ids }
  }
  if (map !== undefined && map !== null) {
    return {
      problem: t('workbench.selected-results.bad-map', { id: String(memberId) }),
    }
  }

  // 索的端力在 `globalEndForces`（节点分量）；先看局部表，再回退全局表。
  for (const candidate of [caseResult?.localEndForces, caseResult?.globalEndForces]) {
    const table = readEndForceTable(candidate)
    if (table === undefined || 'problem' in table) continue
    const matches = table.segments.filter((segment) => segment.elementId === memberId)
    if (matches.length === 1) return { ids: [memberId], fallback: true }
  }
  return {
    problem: t('workbench.selected-results.no-map', { id: String(memberId) }),
  }
}

/** 局部 12 元组 → 六分量 × i/j 两端的显示字符串。 */
function endForceRowsOf(values) {
  const rows = []
  for (const spec of END_FORCE_COMPONENTS) {
    const rawI = values[spec.i]
    const rawJ = values[spec.j]
    const valueI = spec.signI * rawI
    const valueJ = spec.signJ * rawJ
    const format = spec.unit === 'force' ? toDisplayForce : toDisplayMoment
    rows.push({
      key: spec.key,
      label: t(spec.labelKey),
      i: format(valueI),
      j: format(valueJ),
    })
  }
  return rows
}

/** 面构件 / 非框架单元：只给"单元 id / 类型 / 分量数 / 最大绝对值"摘要。 */
function surfaceRowsOf(segments) {
  return segments.map((segment) => {
    let maxAbs
    for (const value of segment.values) {
      const magnitude = Math.abs(value)
      if (maxAbs === undefined || magnitude > maxAbs) maxAbs = magnitude
    }
    return {
      elementId: segment.elementId,
      type: segment.type ?? '—',
      componentCount: String(segment.values.length),
      maxAbs: displayNumber(maxAbs),
    }
  })
}

/** 多段数值里的最大绝对值；空输入返回 `0`（不返回 `-Infinity`）。 */
function maxAbsOf(values) {
  let maxAbs = 0
  for (const value of values) {
    const magnitude = Math.abs(value)
    if (Number.isFinite(magnitude) && magnitude > maxAbs) maxAbs = magnitude
  }
  return maxAbs
}

/**
 * 索构件结果：只输出**轴力 N**（M / V / T 对索不适用）。
 *
 * 内核索单元的端力是**全局节点分量**（2D 4 元组 / 3D 6 元组），j 端平动分量
 * `= N·n`，所以 `N = ‖j 端平动分量‖`（拉为正；松弛时 0）。这与
 * `bio-struct-analysis` 的 `cableAxialForceReport` 同一口径，客户端单独实现一份
 * 只为不跨包 import（与结果表 / sectionForces 的既有分工一致）。
 */
function buildCableBody(view, caseResult, target) {
  const table = readEndForceTable(caseResult?.globalEndForces)
  if (table === undefined) {
    return {
      rows: [],
      surfaceRows: [],
      problems: [t('workbench.selected-results.no-end-forces')],
      notes: [],
    }
  }
  if ('problem' in table) {
    return { rows: [], surfaceRows: [], problems: [table.problem], notes: [] }
  }
  const map = view?.memberToElements
  const mapped = map instanceof Map ? normalizeIds(map.get(target.id)) : []
  const segments = mapped.length > 0
    ? table.segments.filter((segment) => mapped.includes(segment.elementId))
    : table.segments.filter((segment) => segment.elementId === target.id)
  const problems = []
  const rows = []
  for (const segment of segments) {
    const length = segment.values.length
    // 2D 索 = 2 结点 × 2 平动；3D = 2 结点 × 3 平动。
    const translation = length === 4 ? 2 : length === 6 ? 3 : undefined
    if (translation === undefined) {
      problems.push(
        t('workbench.selected-results.bad-length', {
          id: String(segment.elementId),
          length,
        }),
      )
      continue
    }
    let sum = 0
    let finite = true
    for (let k = 0; k < translation; k += 1) {
      const component = segment.values[translation + k]
      if (!Number.isFinite(component)) { finite = false; break }
      sum += component * component
    }
    if (!finite) {
      problems.push(t('workbench.selected-results.bad-length', { id: String(segment.elementId), length }))
      continue
    }
    const force = Math.sqrt(sum)
    rows.push({
      elementId: segment.elementId,
      type: 'cable',
      basis: 'global',
      components: [
        {
          key: 'N',
          label: t('workbench.selected-results.cable-axial'),
          i: '—',
          j: `${toDisplayForce(force)}${force === 0 ? `（${t('workbench.selected-results.cable-slack')}）` : ''}`,
        },
      ],
    })
  }
  const notes = rows.length === 0 ? [] : [t('workbench.selected-results.cable-note')]
  return { rows, surfaceRows: [], problems, notes }
}

/**
 * 构件结果主体：派生单元逐段解释；面构件不硬凑成梁端。
 *
 * 返回 `{ rows, surfaceRows, problems, notes }`，其中：
 *  - `rows` 每个元素是 `{ elementId, type, basis, components: [{key,label,i,j}] }`；
 *  - `surfaceRows` 只在面构件路径出现；
 *  - `problems` 是**显式原因**，出现时不补 0 / 不补空行。
 */
function buildMemberBody(view, caseResult, target) {
  // 索：只输出轴力 N（M / V / T 不适用）。必须放在局部 12 元组路径之前，
  // 否则会先报"没有局部端力"（索本来就没有局部 12 元组）。
  if (target.member?.kind === 'cable') {
    return buildCableBody(view, caseResult, target)
  }
  const table = readEndForceTable(caseResult?.localEndForces ?? caseResult?.globalEndForces)
  if (table === undefined) {
    return {
      rows: [],
      surfaceRows: [],
      problems: [t('workbench.selected-results.no-end-forces')],
      notes: [],
    }
  }
  if ('problem' in table) {
    return { rows: [], surfaceRows: [], problems: [table.problem], notes: [] }
  }

  const derived = derivedElementIds(view, caseResult, target.id)
  if ('problem' in derived) {
    return { rows: [], surfaceRows: [], problems: [derived.problem], notes: [] }
  }

  const segmentsById = new Map()
  for (const segment of table.segments) segmentsById.set(segment.elementId, segment)

  const segments = []
  const problems = []
  for (const elementId of derived.ids) {
    const segment = segmentsById.get(elementId)
    if (segment === undefined) {
      problems.push(
        t('workbench.selected-results.element-missing', { id: String(elementId) }),
      )
      continue
    }
    segments.push(segment)
  }

  // 面构件按文档种类判定；只有文档条目缺失时才用单元类型兜底。框架构件若派生出
  // shell4 段，那是"口径/类型对不上"，应报 not-local，而不是悄悄改成面摘要。
  const isSurfaceMember =
    target.member?.kind === 'surface' ||
    (target.member === null &&
      segments.length > 0 &&
      segments.every((segment) => isSurfaceElementType(segment.type)))
  if (isSurfaceMember) {
    return {
      rows: [],
      surfaceRows: surfaceRowsOf(segments),
      problems,
      notes: [t('workbench.selected-results.surface-note')],
      surface: true,
    }
  }

  const rows = []
  for (const segment of segments) {
    if (segment.values.length !== 12) {
      problems.push(
        t('workbench.selected-results.bad-length', {
          id: String(segment.elementId),
          length: segment.values.length,
        }),
      )
      continue
    }
    // 口径必须显式是 local、类型必须是框架单元；缺失也算"不能解释"，
    // 因为沉默地假定 local 正是把全局分量读成梁端力的入口。
    if (segment.basis !== 'local' || !isFrame3dLocalElementType(segment.type)) {
      problems.push(
        t('workbench.selected-results.element-not-local', { id: String(segment.elementId) }),
      )
      continue
    }
    rows.push({
      elementId: segment.elementId,
      type: segment.type,
      basis: segment.basis,
      components: endForceRowsOf(segment.values),
    })
  }

  const notes = rows.length === 0 ? [] : [t('workbench.selected-results.axial-sign')]
  if (rows.some((row) => row.type === 'frame3d-corotational')) {
    notes.push('共旋单元（frame3d-corotational）端力基于变形后局部坐标系。')
  }
  if (derived.fallback === true) notes.unshift(
    t('workbench.selected-results.fallback-map', { id: String(target.id) }),
  )
  return { rows, surfaceRows: [], problems, notes }
}

/**
 * 结点量（位移 / 反力）按分析结点顺序取：`nodeOrder.indexOf(nodeId) * dofs`。
 * 旧宿主没有 `nodeOrder`（旧快照 / 旧夹具）时退回 `(nodeId-1)*dofs`，只对
 * 1..N 稠密 id 有效。
 *
 * 任何"不能确定下标"的情况都整块不给：长度不是 dofs 整数倍、目标越界、
 * 本结点分量含非有限值。`raw` 返回原始 SI 数组，供调用方判断"是否全零"。
 */
function nodeBlockOf(values, dofs, nodeId, kind, nodeOrder) {
  const label = kind === 'reaction' ? 'reaction' : 'displacement'
  if (values === undefined || values === null) {
    return {
      rows: [],
      problem:
        kind === 'reaction'
          ? t('workbench.selected-results.no-reaction-result')
          : t('workbench.selected-results.no-displacements'),
      missing: true,
    }
  }
  if (typeof values.length !== 'number') {
    return {
      rows: [],
      problem: t(`workbench.selected-results.${label}-bad-shape`),
    }
  }
  if (!Number.isInteger(dofs) || dofs < 1) {
    return { rows: [], problem: t('workbench.selected-results.bad-dofs', { dofs: String(dofs) }) }
  }
  if (values.length === 0 || values.length % dofs !== 0) {
    return {
      rows: [],
      problem: t(`workbench.selected-results.${label}-length`, {
        length: values.length,
        dofs,
      }),
    }
  }
  const nodeCount = values.length / dofs
  let nodeIndex
  if (isVectorLike(nodeOrder)) {
    const found = nodeOrder.indexOf(nodeId)
    nodeIndex = found >= 0 && found < nodeCount ? found : undefined
  } else {
    nodeIndex = nodeId >= 1 && nodeId <= nodeCount ? nodeId - 1 : undefined
  }
  if (nodeIndex === undefined) {
    return {
      rows: [],
      problem: t('workbench.selected-results.node-out-of-range', {
        node: String(nodeId),
        count: String(nodeCount),
      }),
    }
  }

  const start = nodeIndex * dofs
  const raw = []
  const rows = []
  for (let offset = 0; offset < dofs; offset += 1) {
    const value = values[start + offset]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return {
        rows: [],
        problem: t(`workbench.selected-results.${label}-non-finite`),
      }
    }
    raw.push(value)
    if (kind === 'reaction') {
      rows.push({
        key: REACTION_LABELS[offset] ?? `R${offset + 1}`,
        label: REACTION_LABELS[offset] ?? `R${offset + 1}`,
        value: offset < 3 ? toDisplayForce(value) : toDisplayMoment(value),
      })
    } else {
      const dofLabel = DOF_LABELS[offset] ?? `d${offset + 1}`
      rows.push({
        key: dofLabel,
        label: dofLabel,
        value: offset < 3 ? toDisplayLength(value) : toDisplayRotation(value),
      })
    }
  }
  return { rows, raw, problem: undefined }
}

/** 结点结果主体：位移 + 反力两段；反力缺省 / 全零都显式说明。 */
function buildNodeBody(caseResult, dofs, nodeId, nodeOrder) {
  const displacements = nodeBlockOf(
    caseResult?.displacements,
    dofs,
    nodeId,
    'displacement',
    nodeOrder,
  )
  const reactions = nodeBlockOf(
    caseResult?.reactions,
    dofs,
    nodeId,
    'reaction',
    nodeOrder,
  )

  const problems = []
  if (displacements.problem !== undefined && displacements.missing !== true) {
    problems.push(displacements.problem)
  }
  // 反力"没有这个结果"不是错误，是一条说明；其它（长度 / 非有限）才是问题。
  let reactionNote
  let reactionRows = reactions.rows
  if (reactions.missing === true) {
    reactionNote = reactions.problem
    reactionRows = []
  } else if (reactions.problem !== undefined) {
    problems.push(reactions.problem)
    reactionRows = []
  } else if (reactions.raw.every((value) => value === 0)) {
    // 六行 "0 kN" 会被读成"反力真的是零"；显式说明"没有反力"更准确。
    reactionNote = t('workbench.selected-results.no-reaction')
    reactionRows = []
  }

  return {
    displacements: { rows: displacements.rows, problem: displacements.problem },
    reactions: {
      rows: reactionRows,
      note: reactionNote,
    },
    problems,
  }
}

/** 端力幅值表的六分量（**幅值**，不做截面符号换算）。 */
function amplitudeEndForceRowsOf(values) {
  const rows = []
  for (const spec of END_FORCE_COMPONENTS) {
    const format = spec.unit === 'force' ? toDisplayForce : toDisplayMoment
    rows.push({
      key: spec.key,
      label: t(spec.labelKey),
      i: format(values[spec.i]),
      j: format(values[spec.j]),
    })
  }
  return rows
}

/** 按 `nodeOrder` 求结点在结果数组里的下标（与 `nodeBlockOf` 同口径）。 */
function nodeIndexIn(valuesLength, dofs, nodeId, nodeOrder) {
  if (!Number.isInteger(dofs) || dofs < 1) return { problem: t('workbench.selected-results.bad-dofs', { dofs: String(dofs) }) }
  if (typeof valuesLength !== 'number' || valuesLength % dofs !== 0) {
    return {
      problem: t('workbench.selected-results.displacement-length', {
        length: String(valuesLength),
        dofs: String(dofs),
      }),
    }
  }
  const nodeCount = valuesLength / dofs
  let index
  if (isVectorLike(nodeOrder)) {
    const found = nodeOrder.indexOf(nodeId)
    index = found >= 0 && found < nodeCount ? found : undefined
  } else {
    index = nodeId >= 1 && nodeId <= nodeCount ? nodeId - 1 : undefined
  }
  if (index === undefined) {
    return {
      problem: t('workbench.selected-results.node-out-of-range', {
        node: String(nodeId),
        count: String(nodeCount),
      }),
    }
  }
  return { index }
}

/** 反应谱幅值缺失原因：按固定 quantity 匹配，不猜 reason 文本。 */
function omissionText(omissions, quantity, fallbackKey) {
  const reasons = omissionReasons(omissions, quantity)
  return reasons.length > 0 ? reasons.join('；') : t(fallbackKey)
}

/**
 * 反应谱结果的摘要说明（方法 / 阻尼 / 模态数 / 质量参与 / 周期 / 方向系数 / warnings）。
 * ADR-0075 §4 要求这些信息随结果展示；读不到就不写那一项，不补 0。
 */
function spectrumNotesOf(spectrum) {
  const notes = []
  if (!isRecord(spectrum)) return notes
  const parts = []
  if (typeof spectrum.method === 'string') parts.push(spectrum.method)
  if (typeof spectrum.dampingRatio === 'number' && Number.isFinite(spectrum.dampingRatio)) {
    parts.push(`ζ=${spectrum.dampingRatio}`)
  }
  if (Number.isInteger(spectrum.modesUsed)) {
    parts.push(t('workbench.selected-results.spectrum.modes', { count: spectrum.modesUsed }))
  }
  if (isVectorLike(spectrum.massRatioByDir) && spectrum.massRatioByDir.length === 3) {
    const ratios = spectrum.massRatioByDir
      .map((value, index) => `${'XYZ'[index]}=${Number.isFinite(value) ? value : '—'}`)
      .join(' / ')
    const target =
      typeof spectrum.targetMassRatio === 'number' && Number.isFinite(spectrum.targetMassRatio)
        ? t('workbench.selected-results.spectrum.target', { value: spectrum.targetMassRatio })
        : ''
    parts.push(
      t('workbench.selected-results.spectrum.mass-ratio', { ratios, target }),
    )
  }
  if (
    isRecord(spectrum.periodRange) &&
    typeof spectrum.periodRange.min === 'number' &&
    Number.isFinite(spectrum.periodRange.min) &&
    typeof spectrum.periodRange.max === 'number' &&
    Number.isFinite(spectrum.periodRange.max)
  ) {
    parts.push(
      t('workbench.selected-results.spectrum.period', {
        min: spectrum.periodRange.min,
        max: spectrum.periodRange.max,
      }),
    )
  }
  if (isVectorLike(spectrum.directionalFactors)) {
    const factors = spectrum.directionalFactors
      .filter((item) => isRecord(item))
      .map((item) => `${'XYZ'[item.dir] ?? String(item.dir)}×${item.factor}`)
      .join(t('workbench.list-separator'))
    if (factors !== '') {
      parts.push(t('workbench.selected-results.spectrum.directional', { factors }))
    }
  }
  if (parts.length > 0) {
    notes.push(t('workbench.selected-results.spectrum-summary', { text: parts.join(' · ') }))
  }
  if (isVectorLike(spectrum.warnings)) {
    for (const warning of spectrum.warnings) {
      if (typeof warning === 'string' && warning.trim() !== '') {
        notes.push(t('workbench.selected-results.spectrum-warning', { text: warning }))
      }
    }
  }
  return notes
}

/** 组合包络的固定说明：逐分量取最不利、来源、省略项。 */
function envelopeNotesOf(envelope) {
  const notes = [t('workbench.selected-results.envelope-note')]
  if (Array.isArray(envelope.sources) && envelope.sources.length > 0) {
    const list = envelope.sources
      .filter((source) => isRecord(source))
      .map((source) => {
        const name = typeof source.name === 'string' ? source.name : '?'
        const factor =
          typeof source.factor === 'number' && Number.isFinite(source.factor)
            ? source.factor
            : '?'
        return source.kind === 'response-spectrum'
          ? `${name}×${factor}（RSA）`
          : `${name}×${factor}`
      })
      .join('、')
    if (list !== '') notes.push(t('workbench.selected-results.envelope-sources', { list }))
  }
  for (const omission of Array.isArray(envelope.omissions) ? envelope.omissions : []) {
    if (!isRecord(omission)) continue
    notes.push(
      t('workbench.selected-results.envelope-omission', {
        quantity: String(omission.quantity ?? '?'),
        reason:
          typeof omission.reason === 'string' && omission.reason.trim() !== ''
            ? omission.reason.trim()
            : '—',
      }),
    )
  }
  return notes
}

/**
 * 反应谱工况（ADR-0075）：只有正幅值。位移取 `responseSpectrum.combined`，
 * 端力 / 反力取 `responseSpectrum.amplitude`；缺省按 `omissions.quantity`
 * （`end-forces` / `reactions`）展示原因，不补零。
 */
function buildResponseSpectrumMemberBody(view, entry, target) {
  const spectrum = responseSpectrumOf(entry)
  if (spectrum === null || !isRecord(spectrum.amplitude)) {
    return {
      rows: [],
      surfaceRows: [],
      problems: [t('workbench.selected-results.spectrum-invalid')],
      notes: [],
    }
  }
  const amplitude = spectrum.amplitude
  const table = readEndForceTable(amplitude.endForces)
  if (table === undefined) {
    return {
      rows: [],
      surfaceRows: [],
      problems: [omissionText(amplitude.omissions, 'end-forces', 'workbench.selected-results.spectrum-no-end-forces')],
      notes: [],
    }
  }
  if ('problem' in table) {
    return { rows: [], surfaceRows: [], problems: [table.problem], notes: [] }
  }
  const derived = derivedElementIds(view, { localEndForces: amplitude.endForces }, target.id)
  if ('problem' in derived) {
    return { rows: [], surfaceRows: [], problems: [derived.problem], notes: [] }
  }
  const segmentsById = new Map()
  for (const segment of table.segments) segmentsById.set(segment.elementId, segment)
  const rows = []
  const surfaceRows = []
  const problems = []
  let frameCount = 0
  for (const elementId of derived.ids) {
    const segment = segmentsById.get(elementId)
    if (segment === undefined) {
      const omission = (Array.isArray(amplitude.omissions) ? amplitude.omissions : []).find(
        (item) =>
          isRecord(item) &&
          item.quantity === 'end-forces' &&
          item.elementId === elementId,
      )
      problems.push(
        isRecord(omission) && typeof omission.reason === 'string' && omission.reason.trim() !== ''
          ? omission.reason
          : t('workbench.selected-results.element-missing', { id: String(elementId) }),
      )
      continue
    }
    if (
      segment.values.length === 12 &&
      segment.basis === 'local' &&
      FRAME_ELEMENT_TYPES.has(segment.type)
    ) {
      frameCount += 1
      rows.push({
        elementId: segment.elementId,
        type: segment.type,
        basis: segment.basis,
        components: amplitudeEndForceRowsOf(segment.values),
      })
      continue
    }
    // 非局部 12 元组（索 / 面 / 实体）：只给幅值摘要，不按梁端六分量解释。
    surfaceRows.push({
      elementId: segment.elementId,
      type: segment.type ?? '—',
      componentCount: String(segment.values.length),
      maxAbs: displayNumber(
        segment.values.reduce(
          (max, value) => (Math.abs(value) > max ? Math.abs(value) : max),
          0,
        ),
      ),
    })
  }
  const notes = []
  if (frameCount > 0) notes.push(t('workbench.selected-results.spectrum-amplitude-note'))
  if (surfaceRows.length > 0) notes.push(t('workbench.selected-results.spectrum-force-summary-note'))
  return { rows, surfaceRows, problems, notes }
}

function buildResponseSpectrumNodeBody(spectrum, amplitude, dofs, nodeId, nodeOrder) {
  const problems = []
  const notes = []
  const combined = isVectorLike(spectrum.combined) ? spectrum.combined : undefined
  const displacements = nodeBlockOf(combined, dofs, nodeId, 'displacement', nodeOrder)
  if (displacements.problem !== undefined && displacements.missing !== true) {
    problems.push(displacements.problem)
  }
  const displacementNote = t('workbench.selected-results.spectrum-displacement-note')

  // 反力：reactions 是全长数组；只展示 reactionDofs 里的有效约束 DOF。
  // omittedReactionDofs 的位置是占位 0，不代表真实反力 0。缺省 reactionDofs
  // 时按静力口径把整组 reactions 解释为模型自由度（旧形状兼容口径）。
  let reactionRows = []
  let reactionNote
  const reactions = isVectorLike(amplitude.reactions) ? amplitude.reactions : undefined
  if (reactions === undefined) {
    reactionNote = omissionText(amplitude.omissions, 'reactions', 'workbench.selected-results.spectrum-no-reactions')
  } else if (!Number.isInteger(dofs) || dofs < 1) {
    problems.push(t('workbench.selected-results.bad-dofs', { dofs: String(dofs) }))
    reactionNote = t('workbench.selected-results.no-reaction-result')
  } else {
    const reactionDofs = isVectorLike(amplitude.reactionDofs) ? amplitude.reactionDofs : null
    if (reactionDofs === null) {
      const block = nodeBlockOf(reactions, dofs, nodeId, 'reaction', nodeOrder)
      if (block.missing === true) {
        reactionNote = block.problem
      } else if (block.problem !== undefined) {
        // 越界 / 长度不对 / 非有限值时 `raw` 不存在，不能先访问 `raw.every`。
        problems.push(block.problem)
      } else if (block.raw.every((value) => value === 0)) {
        reactionNote = t('workbench.selected-results.no-reaction')
      } else {
        reactionRows = block.rows
        reactionNote = t('workbench.selected-results.spectrum-reactions-note')
      }
    } else {
      const located = nodeIndexIn(reactions.length, dofs, nodeId, nodeOrder)
      if (located.problem !== undefined) {
        problems.push(located.problem)
        reactionNote = t('workbench.selected-results.no-reaction-result')
      } else {
        const valid = new Set(reactionDofs)
        const omitted = new Set(
          isVectorLike(amplitude.omittedReactionDofs) ? amplitude.omittedReactionDofs : [],
        )
        const start = located.index * dofs
        const omittedLabels = []
        for (let offset = 0; offset < dofs; offset += 1) {
          const globalDof = start + offset
          if (omitted.has(globalDof)) {
            omittedLabels.push(REACTION_LABELS[offset] ?? `R${offset + 1}`)
            continue
          }
          if (!valid.has(globalDof)) continue
          const value = reactions[globalDof]
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            problems.push(t('workbench.selected-results.reaction-non-finite'))
            reactionRows = []
            break
          }
          reactionRows.push({
            key: REACTION_LABELS[offset] ?? `R${offset + 1}`,
            label: REACTION_LABELS[offset] ?? `R${offset + 1}`,
            value: offset < 3 ? toDisplayForce(value) : toDisplayMoment(value),
          })
        }
        const omittedReason = omissionReasons(amplitude.omissions, 'reactions').join('；')
        if (omittedLabels.length > 0) {
          notes.push(
            t('workbench.selected-results.spectrum-reaction-omitted', {
              labels: omittedLabels.join('、'),
              reason: omittedReason === '' ? '—' : omittedReason,
            }),
          )
        }
        if (reactionRows.length > 0) {
          reactionNote = t('workbench.selected-results.spectrum-reactions-note')
        } else if (reactionRows.length === 0 && omittedLabels.length === 0) {
          reactionNote = t('workbench.selected-results.no-reaction')
        } else {
          reactionNote = t('workbench.selected-results.no-reaction-result')
        }
      }
    }
  }

  return {
    displacements: { rows: displacements.rows, problem: displacements.problem, note: displacementNote },
    reactions: { rows: reactionRows, note: reactionNote },
    problems,
    notes,
  }
}

/** 把某个分支（min/max）的一个分量值格式化为包络单元。 */
function envelopeComponentRow(spec, minValues, maxValues) {
  const format = spec.unit === 'force' ? toDisplayForce : toDisplayMoment
  const sign = spec.signI
  const minI = Math.min(sign * minValues[spec.i], sign * maxValues[spec.i])
  const maxI = Math.max(sign * minValues[spec.i], sign * maxValues[spec.i])
  const minJ = Math.min(spec.signJ * minValues[spec.j], spec.signJ * maxValues[spec.j])
  const maxJ = Math.max(spec.signJ * minValues[spec.j], spec.signJ * maxValues[spec.j])
  const govI = Math.abs(maxI) >= Math.abs(minI) ? 'max' : 'min'
  const govJ = Math.abs(maxJ) >= Math.abs(minJ) ? 'max' : 'min'
  const cell = (min, max, gov) =>
    t('workbench.selected-results.envelope-cell', {
      min: format(min),
      max: format(max),
      governing: gov === 'max' ? t('workbench.selected-results.max') : t('workbench.selected-results.min'),
    })
  return {
    key: spec.key,
    label: t(spec.labelKey),
    i: cell(minI, maxI, govI),
    j: cell(minJ, maxJ, govJ),
    minI,
    maxI,
    minJ,
    maxJ,
    governingI: govI,
    governingJ: govJ,
  }
}

function buildEnvelopeMemberBody(view, entry, target) {
  const envelope = envelopeOf(entry)
  if (envelope === null) {
    return { rows: [], surfaceRows: [], problems: [t('workbench.selected-results.envelope-invalid')], notes: [] }
  }
  const minBranch = isRecord(envelope.min) ? envelope.min : null
  const maxBranch = isRecord(envelope.max) ? envelope.max : null
  const governing = isRecord(envelope.governing) ? envelope.governing : null
  // 索端力是全局节点分量（`globalEndForces`）；框架/其它单元优先读局部表，非线性回退全局表。
  const minTable = readEndForceTable(
    target.member?.kind === 'cable'
      ? minBranch?.globalEndForces
      : (minBranch?.localEndForces ?? minBranch?.globalEndForces),
  )
  const maxTable = readEndForceTable(
    target.member?.kind === 'cable'
      ? maxBranch?.globalEndForces
      : (maxBranch?.localEndForces ?? maxBranch?.globalEndForces),
  )
  if (minTable === undefined || maxTable === undefined) {
    const reason = envelopeNotesOf(envelope).find((note) => /end-forces/.test(note))
    return {
      rows: [],
      surfaceRows: [],
      problems: [
        reason ??
          t('workbench.selected-results.envelope-no-end-forces'),
      ],
      notes: [],
    }
  }
  if ('problem' in minTable) return { rows: [], surfaceRows: [], problems: [minTable.problem], notes: [] }
  if ('problem' in maxTable) return { rows: [], surfaceRows: [], problems: [maxTable.problem], notes: [] }
  const derived = derivedElementIds(
    view,
    {
      localEndForces:
        governing?.localEndForces ?? minBranch?.localEndForces ?? maxBranch?.localEndForces,
      globalEndForces:
        governing?.globalEndForces ?? minBranch?.globalEndForces ?? maxBranch?.globalEndForces,
    },
    target.id,
  )
  if ('problem' in derived) {
    return { rows: [], surfaceRows: [], problems: [derived.problem], notes: [] }
  }
  const minById = new Map()
  for (const segment of minTable.segments) minById.set(segment.elementId, segment)
  const maxById = new Map()
  for (const segment of maxTable.segments) maxById.set(segment.elementId, segment)
  const rows = []
  const surfaceRows = []
  const problems = []
  for (const elementId of derived.ids) {
    const minSegment = minById.get(elementId)
    const maxSegment = maxById.get(elementId)
    if (minSegment === undefined || maxSegment === undefined) {
      problems.push(t('workbench.selected-results.element-missing', { id: String(elementId) }))
      continue
    }
    if (
      minSegment.values.length === 12 &&
      maxSegment.values.length === 12 &&
      minSegment.basis === 'local' &&
      maxSegment.basis === 'local' &&
      FRAME_ELEMENT_TYPES.has(minSegment.type) &&
      FRAME_ELEMENT_TYPES.has(maxSegment.type)
    ) {
      rows.push({
        elementId: minSegment.elementId,
        type: minSegment.type,
        basis: minSegment.basis,
        envelope: true,
        components: END_FORCE_COMPONENTS.map((spec) =>
          envelopeComponentRow(spec, minSegment.values, maxSegment.values),
        ),
      })
      continue
    }
    surfaceRows.push({
      elementId: minSegment.elementId,
      type: minSegment.type ?? '—',
      componentCount: String(minSegment.values.length),
      // 空数组不能用 `Math.max(...[])`（会得到 -Infinity）；两分支取最大绝对值。
      maxAbs: displayNumber(
        Math.max(maxAbsOf(minSegment.values), maxAbsOf(maxSegment.values)),
      ),
    })
  }
  return { rows, surfaceRows, problems, notes: [] }
}

/** 组合包络的结点块：min / max / governing 逐分量展示（并列取 max）。 */
function envelopeNodeBlockOf(minValues, maxValues, dofs, nodeId, kind, nodeOrder) {
  const label = kind === 'reaction' ? 'reaction' : 'displacement'
  if (!isVectorLike(minValues) || !isVectorLike(maxValues)) {
    return {
      rows: [],
      problem: t(`workbench.selected-results.envelope-no-${kind === 'reaction' ? 'reactions' : 'displacements'}`),
      missing: true,
    }
  }
  if (minValues.length !== maxValues.length) {
    return { rows: [], problem: t('workbench.selected-results.envelope-branch-mismatch') }
  }
  if (!Number.isInteger(dofs) || dofs < 1) {
    return { rows: [], problem: t('workbench.selected-results.bad-dofs', { dofs: String(dofs) }) }
  }
  if (minValues.length === 0 || minValues.length % dofs !== 0) {
    return {
      rows: [],
      problem: t(`workbench.selected-results.${label}-length`, {
        length: minValues.length,
        dofs,
      }),
    }
  }
  const nodeCount = minValues.length / dofs
  let nodeIndex
  if (isVectorLike(nodeOrder)) {
    const found = nodeOrder.indexOf(nodeId)
    nodeIndex = found >= 0 && found < nodeCount ? found : undefined
  } else {
    nodeIndex = nodeId >= 1 && nodeId <= nodeCount ? nodeId - 1 : undefined
  }
  if (nodeIndex === undefined) {
    return {
      rows: [],
      problem: t('workbench.selected-results.node-out-of-range', {
        node: String(nodeId),
        count: String(nodeCount),
      }),
    }
  }
  const start = nodeIndex * dofs
  const rows = []
  const raw = []
  for (let offset = 0; offset < dofs; offset += 1) {
    const minRaw = minValues[start + offset]
    const maxRaw = maxValues[start + offset]
    if (
      typeof minRaw !== 'number' ||
      !Number.isFinite(minRaw) ||
      typeof maxRaw !== 'number' ||
      !Number.isFinite(maxRaw)
    ) {
      return {
        rows: [],
        problem: t(`workbench.selected-results.${label}-non-finite`),
      }
    }
    const low = Math.min(minRaw, maxRaw)
    const high = Math.max(minRaw, maxRaw)
    raw.push(minRaw, maxRaw)
    const governing = Math.abs(high) >= Math.abs(low) ? 'max' : 'min'
    let formatLow
    let formatHigh
    if (kind === 'reaction') {
      formatLow = offset < 3 ? toDisplayForce(low) : toDisplayMoment(low)
      formatHigh = offset < 3 ? toDisplayForce(high) : toDisplayMoment(high)
    } else {
      formatLow = offset < 3 ? toDisplayLength(low) : toDisplayRotation(low)
      formatHigh = offset < 3 ? toDisplayLength(high) : toDisplayRotation(high)
    }
    const dofLabel =
      kind === 'reaction'
        ? (REACTION_LABELS[offset] ?? `R${offset + 1}`)
        : (DOF_LABELS[offset] ?? `d${offset + 1}`)
    rows.push({
      key: dofLabel,
      label: dofLabel,
      min: formatLow,
      max: formatHigh,
      governing: governing === 'max' ? t('workbench.selected-results.max') : t('workbench.selected-results.min'),
      value: formatHigh === undefined ? '' : governing === 'max' ? formatHigh : formatLow,
    })
  }
  return { rows, raw, problem: undefined }
}

function buildEnvelopeNodeBody(entry, dofs, nodeId, nodeOrder) {
  const envelope = envelopeOf(entry)
  if (envelope === null) {
    return {
      displacements: undefined,
      reactions: undefined,
      problems: [t('workbench.selected-results.envelope-invalid')],
      notes: [],
    }
  }
  const minBranch = isRecord(envelope.min) ? envelope.min : null
  const maxBranch = isRecord(envelope.max) ? envelope.max : null
  const displacements = envelopeNodeBlockOf(
    minBranch?.displacements,
    maxBranch?.displacements,
    dofs,
    nodeId,
    'displacement',
    nodeOrder,
  )
  const reactions = envelopeNodeBlockOf(
    minBranch?.reactions,
    maxBranch?.reactions,
    dofs,
    nodeId,
    'reaction',
    nodeOrder,
  )
  const problems = []
  let displacementNote = t('workbench.selected-results.envelope-node-note')
  let displacementRows = displacements.rows
  if (displacements.problem !== undefined) {
    if (displacements.missing === true) {
      const reasons = omissionReasons(envelope.omissions, 'displacements')
      displacementNote = reasons.length > 0 ? reasons.join('；') : displacements.problem
    } else {
      problems.push(displacements.problem)
    }
    displacementRows = []
  }
  let reactionNote
  let reactionRows = reactions.rows
  if (reactions.problem !== undefined) {
    if (reactions.missing === true) {
      const reasons = omissionReasons(envelope.omissions, 'reactions')
      reactionNote = reasons.length > 0 ? reasons.join('；') : reactions.problem
    } else {
      problems.push(reactions.problem)
    }
    reactionRows = []
  } else if (reactions.raw !== undefined && reactions.raw.every((value) => value === 0)) {
    reactionNote = t('workbench.selected-results.no-reaction')
    reactionRows = []
  }
  return {
    displacements: {
      rows: displacementRows,
      problem: displacements.problem,
      envelope: true,
      note: displacementNote,
    },
    reactions: {
      rows: reactionRows,
      note: reactionNote,
    },
    problems,
    notes: [],
  }
}

/**
 * 纯函数：工作台视图状态 → 选中构件 / 结点的结果视图。
 *
 * @param {object} view `panel.js` 的 `viewOf()` 快照（`store.state` + source 等）
 * @returns {SelectedResultView}
 */
export function buildSelectedResult(view) {
  const selection = selectionOf(view)

  // ── 1. 选择闸门：不唯一就没有任何结果数字 ─────────────────────────
  if (selection.members.length === 0 && selection.nodes.length === 0) {
    return selectionNotice(
      'no-selection',
      t('workbench.selected-results.no-selection'),
      selection,
    )
  }
  if (selection.members.length > 0 && selection.nodes.length > 0) {
    return selectionNotice(
      'multi-selection',
      t('workbench.selected-results.ambiguous-selection'),
      selection,
      {
        selectionKind: 'ambiguous',
        count: selection.members.length + selection.nodes.length,
      },
    )
  }
  const memberId = selection.members[0]
  const nodeId = selection.nodes[0]
  if (selection.members.length > 1 || selection.nodes.length > 1) {
    return selectionNotice(
      'multi-selection',
      t('workbench.selected-results.multi-selection', {
        count: String(selection.members.length + selection.nodes.length),
      }),
      selection,
      {
        selectionKind: 'multiple',
        count: selection.members.length + selection.nodes.length,
      },
    )
  }

  const target =
    memberId !== undefined ? memberTarget(view?.document, memberId) : nodeTarget(nodeId)

  // ── 2. 结果三态：先于目标类型，过期 / 没算 / 坏结果都不给数字 ─────
  const stale = view?.stale === true
  const run = view?.run
  const solveError =
    typeof view?.solveError === 'string' && view.solveError.length > 0
      ? view.solveError
      : null

  if (run === undefined && !stale) {
    const readError =
      typeof view?.resultError === 'string' && view.resultError.length > 0
        ? t('workbench.results.read-error', { error: view.resultError })
        : ''
    return resultStateNotice(
      'unsolved',
      t('workbench.not-solved'),
      t('workbench.results.unsolved-detail') + readError,
      target,
      solveError,
    )
  }
  if (stale || run === undefined) {
    const reason =
      typeof view?.resultError === 'string' && view.resultError.length > 0
        ? t('workbench.results.expired-reason', { error: view.resultError })
        : ''
    return resultStateNotice(
      'expired',
      t('workbench.results-expired'),
      t('workbench.results.expired-detail') + reason,
      target,
      solveError,
    )
  }

  const result = run.result
  if (!isRecord(result)) {
    return resultStateNotice(
      'invalid',
      t('workbench.selected-results.invalid-result'),
      t('workbench.results.reanalyze'),
      target,
      solveError,
    )
  }

  // ── 3. 结果类型 / 工况选择 ───────────────────────────────────────
  const resolved = resolveCase(result, run, view)
  if (resolved.problem !== undefined) {
    return resultStateNotice(
      'invalid',
      resolved.problem,
      t('workbench.results.reanalyze'),
      target,
      solveError,
    )
  }
  if (resolved.caseRequired === true) {
    return {
      state: 'ready',
      message: t('workbench.selected-results.select-case'),
      detail: '',
      selection,
      target,
      caseName: null,
      caseRequired: true,
      solveError,
      rows: [],
      surfaceRows: [],
      notes: [],
      problems: [],
    }
  }
  if (resolved.unsupported === true) {
    return {
      state: 'ready',
      message: t('workbench.selected-results.unsupported'),
      detail: '',
      selection,
      target,
      caseName: resolved.caseName ?? null,
      unsupported: true,
      solveError,
      rows: [],
      surfaceRows: [],
      notes: [],
      problems: [],
    }
  }

  const caseResult = resolved.caseResult
  if (!isRecord(caseResult)) {
    return resultStateNotice(
      'invalid',
      t('workbench.selected-results.case-result-bad', { case: resolved.caseName ?? '?' }),
      t('workbench.results.reanalyze'),
      target,
      solveError,
    )
  }

  const spectrum = isResponseSpectrumEntry(caseResult) ? responseSpectrumOf(caseResult) : null
  const envelope = envelopeOf(caseResult)
  let body
  if (target.kind === 'member') {
    if (isResponseSpectrumEntry(caseResult)) {
      body = buildResponseSpectrumMemberBody(view, caseResult, target)
    } else if (envelope !== null) {
      body = buildEnvelopeMemberBody(view, caseResult, target)
    } else {
      body = buildMemberBody(view, caseResult, target)
    }
  } else if (isResponseSpectrumEntry(caseResult)) {
    if (spectrum === null || !isRecord(spectrum.amplitude)) {
      body = {
        displacements: undefined,
        reactions: undefined,
        problems: [t('workbench.selected-results.spectrum-invalid')],
        notes: [],
      }
    } else {
      body = buildResponseSpectrumNodeBody(
        spectrum,
        spectrum.amplitude,
        run.dofs,
        target.id,
        view?.nodeOrder,
      )
    }
  } else if (envelope !== null) {
    body = buildEnvelopeNodeBody(caseResult, run.dofs, target.id, view?.nodeOrder)
  } else {
    body = buildNodeBody(caseResult, run.dofs, target.id, view?.nodeOrder)
  }

  const resultNotes = [...(body.notes ?? [])]
  if (isResponseSpectrumEntry(caseResult)) {
    resultNotes.push(...spectrumNotesOf(spectrum))
  }
  if (envelope !== null) {
    resultNotes.push(...envelopeNotesOf(envelope))
  }

  return {
    state: 'ready',
    message: '',
    detail: '',
    selection,
    target,
    caseName: resolved.caseName ?? null,
    ...(isResponseSpectrumEntry(caseResult) ? { caseKind: 'response-spectrum' } : {}),
    ...(envelope !== null ? { caseKind: 'envelope' } : {}),
    ...(envelope !== null
      ? {
          envelope: {
            sources: Array.isArray(envelope.sources) ? envelope.sources : [],
            omissions: Array.isArray(envelope.omissions) ? envelope.omissions : [],
          },
        }
      : {}),
    solveError,
    rows: body.rows ?? [],
    surfaceRows: body.surfaceRows ?? [],
    ...(body.surface === true ? { surface: true } : {}),
    ...(body.displacements === undefined ? {} : { displacements: body.displacements }),
    ...(body.reactions === undefined ? {} : { reactions: body.reactions }),
    notes: resultNotes,
    problems: body.problems ?? [],
  }
}

/** 面板标题/分组不变；此导出只为让测试与文档引用同一份状态名。 */
export const SELECTED_RESULT_STATES = Object.freeze([
  'no-selection',
  'multi-selection',
  'unsolved',
  'expired',
  'invalid',
  'ready',
])
