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
 * - 构件端力表 `localEndForces` 是**逐单元**的：局部 12 元组只在
 *   `basis === 'local'` 且 `type ∈ {frame3d, frame3d-plastic}` 时按构件端力解释；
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
import { readEndForceTable } from './results-components.js'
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
const FRAME_ELEMENT_TYPES = new Set(['frame3d', 'frame3d-plastic'])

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

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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
 * 只取 `cases` 里的静力类变体（static / nonlinear / p-delta / arc-length）与
 * 独立的 `combinations`；模态/屈曲/时程不是静力结果，不进入结果面板。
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
    if (
      entry.kind === 'static' ||
      entry.kind === 'nonlinear' ||
      entry.kind === 'p-delta' ||
      entry.kind === 'arc-length'
    ) {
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

  const table = readEndForceTable(caseResult?.localEndForces)
  if (table !== undefined && !('problem' in table)) {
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
  const table = readEndForceTable(caseResult?.localEndForces)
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
    if (segment.basis !== 'local' || !FRAME_ELEMENT_TYPES.has(segment.type)) {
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
  if (Array.isArray(nodeOrder)) {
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

  const body =
    target.kind === 'member'
      ? buildMemberBody(view, caseResult, target)
      : buildNodeBody(caseResult, run.dofs, target.id, view?.nodeOrder)

  return {
    state: 'ready',
    message: '',
    detail: '',
    selection,
    target,
    caseName: resolved.caseName ?? null,
    solveError,
    rows: body.rows ?? [],
    surfaceRows: body.surfaceRows ?? [],
    ...(body.surface === true ? { surface: true } : {}),
    ...(body.displacements === undefined ? {} : { displacements: body.displacements }),
    ...(body.reactions === undefined ? {} : { reactions: body.reactions }),
    notes: body.notes ?? [],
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
