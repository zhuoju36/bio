/**
 * **工况对话框**（ADR-0024 §1 / §3）：在界面里建 / 改 / 看一条荷载工况。
 *
 * ## 为什么不能沿用旧的「名称 + 勾选样式」简表
 *
 * v4 的工况是**分析单元**：每条工况自带 `type` 与类型专属参数（`spec`）、
 * 初始条件（从零 / 继承）。旧简表只表达"引用哪些样式"，把它补几个输入框会得到
 * 一个"看起来能设模态阶数、实际被当成静力算"的表单——ADR-0024 要消灭的正是
 * 这种静默降级。所以类型一变就**重建参数字段**：只显示该类型真实存在的参数。
 *
 * ## 布局（三栏式，与任务书一致）
 *
 * ```
 * 名称 [恒载]        类型 [线性静力 ▾]
 * 样式清单  [☑ 恒载样式  恒载  1.0]  [全选] [全不选]  已选 1 / 2
 * 初始条件  (•) 从零开始  ( ) 继承认工况 [— ▾]
 * ── 类型参数（随类型切换）──
 * 模态：阶数 / 质量源 / 方法 / 收敛参数    屈曲：阶数 / 参考工况
 * 时程：线性性 / 方法 / dt / steps       非线性：步数 / 容差 / 迭代 / 加载 / 策略
 * 反应谱：模态工况 / 组合 / 阻尼 / 谱点列
 * 施工阶段：阶段序列（JSON）
 *                        [取消] [应用] [确定]
 * ```
 *
 * ## 校验分两层，且只有服务端说了算
 *
 * - 本模块的 `caseDraftErrors` 是**UX 前置**：名称非空/唯一、正整数阶数、dt>0、
 *   参考工况存在……让用户在点「确定」之前就看到红框；
 * - 服务端（`POST /api/struct/load-cases`）把候选文档交给
 *   `validateProjectDocument`，**只有本次编辑新增的 error 才拒绝**。两边不各写
 *   一套规则：界面漏判时服务端仍然拦得住（ADR-0024 §3 校验前置），服务端的
 *   原话也会显示在 footer 里。
 *
 * ## 未实现类型可见但禁用
 *
 * `moving-load` / `steady-state` / `psd` / `hyperstatic` 出现在类型下拉里
 * （**可见**：用户需要知道程序认识这些名字），但 `option.disabled` +
 * `title="未实现"`（**禁用**：不给出"选了就能算"的错觉）。打开一条已存在的、
 * 类型未实现的工况时，保存被显式拒绝并说明原因——不静默改成静力。
 *
 * ## 续算的禁止项
 *
 * ADR-0024 §3：线性静力、线性时程**禁止** `continuesFrom`。这两类的
 * 「继承前置工况末态」单选框被禁用并给出原因，而不是让用户选完再报错。
 *
 * ## 「参考工况」为什么是输入框 + datalist 而不是下拉
 *
 * 参考工况 / 模态工况**必须存在**，因此下拉只能列出存在的工况；但那样就永远
 * 造不出"指向不存在的工况"这个错误，校验也就无法被看到。用 datalist：候选来自
 * 文档（好选），同时允许键入任意名字，由校验给出"不在当前文档中，现有工况：…"。
 * 「继续自」与它不同——任务书明确要求**下拉只列已存在工况并排除自己**。
 */

import {
  DEFINITION_DIALOG_HEIGHT,
  canOpenDialog,
  openWorkbenchDialog,
} from './dialog-open.js'
import { t } from './i18n.js'
import { uniqueDefinitionName } from './definition-defaults.js'
import { requireConfirm, resolveConfirm } from './dialog-confirm.js'
import { bindLockedButton, dialogLockReason, dialogLocked } from './lock-rules.js'

import {
  LOAD_CASE_KIND_OPTIONS,
  createDialogKit,
  ensureDialogFormStyles,
  messageOf,
  onDocumentChanged,
  resolveSource,
} from './load-editor-dialog.js'
import { memberKindLabel } from './labels.js'
import { explicitGroupSummary, stageGroupIssues } from './stages.js'
import {
  insertStageRow,
  moveStageRow,
  newStageRow,
  removeStageRow,
  stageRowsFromJson,
  stageRowsFromSpec,
  stageRowsJson,
  stageSpecFromRows,
  validateStageRows,
} from './stage-editor.js'
import { memberEndpointPoints } from './nodes.js'
import { formatNumber } from './units.js'
import {
  MAX_TIME_SERIES_TABLE_POINTS,
  formatTableRowsAsCsv,
  parseTableCsv,
  tablePointsFromRows,
  tableRowsFromPoints,
} from './time-series-table.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const CASE_DIALOG_ID = 'struct-workbench.case'

/** 与 `document.ts` 的 `MAX_MODAL_COUNT` 同值：界面提示用，服务端才是权威。 */
export const MAX_MODAL_COUNT = 200

/** B-06 模态收敛参数的界面提示上限（与 document.ts 的常量同值）。 */
export const MAX_MODAL_ITER = 10_000
export const MAX_MODAL_SUBSPACE_EXTRA = 1_000

/** 工况类型（顺序与 `CASE_TYPES` 一致）。未实现类型**可见但禁用**。 */
export const CASE_TYPE_OPTIONS = Object.freeze([
  { value: 'linear-static', get label() { return t('workbench.case.type.linear-static') } },
  { value: 'nonlinear-static', get label() { return t('workbench.case.type.nonlinear-static') } },
  { value: 'staged-construction', get label() { return t('workbench.case.type.staged-construction') } },
  { value: 'modal', get label() { return t('workbench.case.type.modal') } },
  { value: 'response-spectrum', get label() { return t('workbench.case.type.response-spectrum') } },
  { value: 'buckling', get label() { return t('workbench.case.type.buckling') } },
  { value: 'time-history', get label() { return t('workbench.case.type.time-history') } },
  {
    value: 'moving-load',
    get label() { return t('workbench.case.type.moving-load-unimplemented') },
    disabled: true,
    get title() { return t('workbench.case.not-impl.moving-load') },
  },
  {
    value: 'steady-state',
    get label() { return t('workbench.case.type.steady-state-unimplemented') },
    disabled: true,
    get title() { return t('workbench.case.not-impl.steady-state') },
  },
  {
    value: 'psd',
    get label() { return t('workbench.case.type.psd-unimplemented') },
    disabled: true,
    get title() { return t('workbench.case.not-impl.psd') },
  },
  {
    value: 'hyperstatic',
    get label() { return t('workbench.case.type.hyperstatic-unimplemented') },
    disabled: true,
    get title() { return t('workbench.case.not-impl.hyperstatic') },
  },
])

/**
 * 顶层 `loads`（样式叠加）只有线性 / 非线性静力工况使用。
 *
 * 模态 / 反应谱 / 屈曲 / 施工阶段本来就不施加这层静力荷载；时程工况有
 * 独立的「时程荷载」表（`spec.timeHistoryLoads` / 地面运动），不在这里重复。
 * 因此编辑这些类型时隐藏「样式」区块，保存也不把隐藏的旧字段写回文档。
 */
export function caseUsesPatternLoads(type) {
  return type === 'linear-static' || type === 'nonlinear-static'
}

/** 类型名（与 `case-graph.ts` 的 `CASE_TYPE_LABELS` 同一套措辞，工况树共用）。 */
export const CASE_TYPE_LABELS = Object.freeze({
  get 'linear-static'() { return t('workbench.case.type.linear-static') },
  get 'nonlinear-static'() { return t('workbench.case.type.nonlinear-static') },
  get 'staged-construction'() { return t('workbench.case.type.staged-construction') },
  get 'modal'() { return t('workbench.case.type.modal') },
  get 'response-spectrum'() { return t('workbench.case.type.response-spectrum') },
  get 'buckling'() { return t('workbench.case.type.buckling') },
  get 'time-history'() { return t('workbench.case.type.time-history') },
  get 'moving-load'() { return t('workbench.case.type.moving-load') },
  get 'steady-state'() { return t('workbench.case.type.steady-state') },
  get 'psd'() { return t('workbench.case.type.psd') },
  get 'hyperstatic'() { return t('workbench.case.type.hyperstatic') },
})

/** 只有声明、没有实现的类型（ADR-0024 §1）。 */
export const NOT_IMPLEMENTED_CASE_TYPES = Object.freeze([
  'moving-load',
  'steady-state',
  'psd',
  'hyperstatic',
])

/** 质量源。 */
export const MASS_SOURCE_OPTIONS = Object.freeze([
  { value: 'dead', get label() { return t('workbench.dead') } },
  { value: 'dead+live', get label() { return t('workbench.case.mass.dead-live') } },
])

/** 模态提取方法。 */
export const MODAL_METHOD_OPTIONS = Object.freeze([
  { value: 'eigen', get label() { return t('workbench.case.method.eigen') } },
  { value: 'ritz', get label() { return t('workbench.case.method.ritz') } },
])

/** 反应谱的振型组合方式（`CaseSpectrumCombination`，小写）。 */
export const SPECTRUM_COMBINATION_OPTIONS = Object.freeze([
  { value: 'cqc', get label() { return t('workbench.case.spectrum-combination.cqc') } },
  { value: 'srss', get label() { return t('workbench.case.spectrum-combination.srss') } },
  { value: 'abs', get label() { return t('workbench.case.spectrum-combination.abs') } },
])

/** 时程的线性性（ADR-0024 §3 的续算判据）。 */
export const TIME_HISTORY_LINEARITY_OPTIONS = Object.freeze([
  { value: 'linear', get label() { return t('workbench.case.linearity.linear') } },
  { value: 'nonlinear', get label() { return t('workbench.case.linearity.nonlinear') } },
])

/** 时程积分方法。 */
export const TIME_HISTORY_METHOD_OPTIONS = Object.freeze([
  { value: 'direct', get label() { return t('workbench.case.th-method.direct') } },
  { value: 'modal', get label() { return t('workbench.case.th-method.modal') } },
])

/** 非线性静力的荷载施加方式。 */
export const LOAD_APPLICATION_OPTIONS = Object.freeze([
  { value: 'full', get label() { return t('workbench.case.load-application.full') } },
  { value: 'incremental', get label() { return t('workbench.case.load-application.incremental') } },
])

/**
 * 非线性静力的求解策略。
 *
 * `displacement-control`（pushover）**可见但禁用**：内核没有目标位移 / 侧向力
 * 模式的入口（P2 已知限制），让它可选等于承诺一个算不出来的分析。
 */
export const NONLINEAR_SOLUTION_OPTIONS = Object.freeze([
  { value: 'standard', get label() { return t('workbench.case.solution.standard') } },
  { value: 'p-delta', get label() { return t('workbench.case.solution.p-delta') } },
  { value: 'arc-length', get label() { return t('workbench.case.solution.arc-length') } },
  {
    value: 'displacement-control',
    get label() { return t('workbench.case.solution.displacement-control') },
    disabled: true,
    get title() { return t('workbench.case.not-impl.displacement-control') },
  },
])

/**
 * 非线性静力的**非线性类型**（P5.2b / ADR-0049）。
 *
 * 缺省几何（旧文档逐位不变）；材料只支持实体 hex8-j2，框架 / 面会显式拒绝。
 */
export const NONLINEARITY_OPTIONS = Object.freeze([
  { value: 'geometric', get label() { return t('workbench.case.nonlinearity.geometric') } },
  { value: 'material', get label() { return t('workbench.case.nonlinearity.material') } },
])

/** 谱数据量纲。 */
export const SPECTRUM_KIND_OPTIONS = Object.freeze([
  { value: 'acceleration', get label() { return t('workbench.case.spectrum-kind.acceleration') } },
  { value: 'displacement', get label() { return t('workbench.case.spectrum-kind.displacement') } },
])

/** 谱插值方式。 */
export const SPECTRUM_INTERPOLATION_OPTIONS = Object.freeze([
  { value: 'linear', get label() { return t('workbench.case.interpolation.linear') } },
  { value: 'log-log', get label() { return t('workbench.case.interpolation.log-log') } },
])

/** 没有类型专属参数的默认值（所有输入都用**字符串**保存用户键入原文）。 */
function blankParams() {
  return {
    numModes: '6',
    /** 命名质量源（空 = 默认材料密度质量）。 */
    massSourceName: '',
    /** 旧文档的 legacy 值（'dead' | 'dead+live'）：只在打开旧文档时回填。 */
    legacyMassSource: '',
    method: 'eigen',
    /** B-06 模态收敛参数；空串 = 使用内核默认（不写 spec 字段）。 */
    modalTolerance: '',
    modalMaxIter: '',
    modalSubspaceExtra: '',
    referenceCase: '',
    linearity: 'linear',
    thMethod: 'direct',
    modalCase: '',
    dt: '0.01',
    steps: '100',
    /**
     * legacy 逐点时程荷载（只读展示旧文档的 `spec.loads`）。
     *
     * 新输入不再走这里：保存时若用户没有「清除旧定义」，这些字段由
     * `specFromDraft` 的 `preserve` 原样带回，旧文档仍能求解。
     */
    timeLoads: [],
    /**
     * legacy 内联地面运动（只读展示旧文档的 `spec.groundMotion`）。
     *
     * `enabled` 是草稿状态：它只影响「旧定义是否存在」的展示与互斥校验，
     * 不再驱动任何可编辑控件。
     */
    groundMotion: blankGroundMotionDraft(),
    /** 新式时程荷载行：`{ pattern, function, scale }`，数值存字符串。 */
    timeHistoryLoads: [],
    /** 新式地面加速度函数：`{ enabled, dof, function, scale }`。 */
    groundMotionFunction: blankGroundMotionFunctionDraft(),
    /**
     * 用户是否点了「清除旧定义」。
     *
     * 只是**草稿标记**：为 true 时保存不再 preserve `spec.loads` /
     * `spec.groundMotion`；撤销仍由整个文档命令栈负责。
     */
    legacyCleared: false,
    numSteps: '20',
    tolerance: '1e-6',
    maxIterations: '50',
    loadApplication: 'full',
    solution: 'standard',
    /** 非线性类型（P5.2b）：geometric（缺省）/ material（实体 J2）。 */
    nonlinearity: 'geometric',
    /**
     * 命名反应谱引用（新文档的唯一谱输入方式）。
     *
     * legacy 内联谱不再在界面里编辑：打开旧文档时 store 打开路径会把内联谱
     * 迁移成命名谱，因此这里看到的永远是 id。空串 = 还没选。
     */
    spectrumId: '',
    /** 打开时发现 legacy 内联谱但迁移未生效时的只读提示（保存前必须选谱）。 */
    legacySpectrumNote: '',
    damping: '0.05',
    combination: 'cqc',
    /**
     * 施工阶段的**JSON 高级模式**文本（P7.3 之后仍是可写入口）。
     *
     * 结构化模式是默认；`stagesRows` 才是结构化模式的真值，`stagesText` 是
     * JSON 模式的真值。切换时按当前模式序列化 / 解析，非法 JSON 不会覆盖
     * `stagesRows`（见 `switchStageMode`）。
     */
    stagesText: '[]',
    /** 结构化阶段编辑器的行（`stage-editor.js` 的 row 形状）。 */
    stagesRows: [newStageRow(0)],
    /** 阶段参数区当前模式：`'structured'`（默认）/ `'json'`（高级）。 */
    stagesMode: 'structured',
  }
}

/** 一条空草稿。 */
export function blankCaseDraft(overrides = {}) {
  return {
    name: '',
    type: 'linear-static',
    /** `[{ pattern, factor }]`；factor 是字符串（用户键入原文）。 */
    loads: [],
    /** `'zero'` = 从零开始；`'continue'` = 继承某工况末态。 */
    initial: 'zero',
    continuesFrom: '',
    params: { ...blankParams(), ...(overrides.params ?? {}) },
    /** 编辑既有工况时的原类型 / 原 spec：本窗口不编辑的字段保存时原样带回。 */
    originalType: undefined,
    originalSpec: undefined,
    ...overrides,
  }
}

/**
 * 新建工况的默认草稿：唯一名称；线性静力/非线性静力默认引用第一条荷载样式
 * （系数 1），避免打开即因“没有荷载样式”不可保存。没有样式时保持空数组，
 * 由对话框提示先创建样式。
 */
export function newCaseDraft(document, options = {}) {
  const usedNames = [...casesByName(document).keys()]
  const overrides = {}
  if (typeof options.name === 'string' && options.name.trim() !== '') {
    overrides.name = options.name
  } else {
    overrides.name = uniqueDefinitionName(t('workbench.default-name.case'), usedNames)
  }
  if (typeof options.type === 'string') overrides.type = options.type
  const draft = blankCaseDraft(overrides)
  if (caseUsesPatternLoads(draft.type) && draft.loads.length === 0) {
    const pattern = Array.isArray(document?.patterns)
      ? document.patterns.find(
          (entry) => typeof entry?.name === 'string' && entry.name.trim() !== '',
        )
      : undefined
    if (pattern !== undefined) draft.loads = [{ pattern: pattern.name, factor: '1' }]
  }
  return draft
}

/**
 * 文档里的 `spec.groundMotion` → 地面运动编辑状态（ADR-0026 §②）。
 *
 * 畸形值（不是对象）按**未启用**处理：界面不替用户猜一个方向 / 波形，
 * 保存时该字段被丢弃（用户看到的"未启用"与即将写出的文档一致）。
 * 对象但字段非法时**照样回填**并启用，让校验把"哪里坏了"指出来——
 * 编辑坏工况时最不能做的就是把它悄悄改成一条看起来正常的默认工况。
 */
function groundMotionDraftOf(raw) {
  const draft = blankGroundMotionDraft()
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return draft
  return {
    enabled: true,
    dof: typeof raw.dof === 'string' ? raw.dof : '',
    kind: typeof raw.kind === 'string' ? raw.kind : draft.kind,
    a: textOf(raw.a, ''),
    b: textOf(raw.b, ''),
    c: textOf(raw.c, ''),
    points: tableRowsFromPoints(raw.points),
  }
}

/** 数字 → 输入框文本；非法值保留缺省（不编造 0）。 */
function textOf(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return fallback ?? ''
}

/** 自由度序号 → 编辑框里的标签（与 IR 的分量顺序一致）。 */
export const TIME_SERIES_DOF_LABELS = Object.freeze(['UX', 'UY', 'UZ', 'RX', 'RY', 'RZ'])

/** 四种波形的值（与 schema 的 `TIME_SERIES_KINDS` 一致）；界面与校验共用。 */
export const TIME_SERIES_KINDS = Object.freeze(['const', 'linear', 'trig', 'table'])

/** 时程类型 → 中文名（下拉用；值仍是 `const` / `linear` / `trig` / `table`）。 */
export const TIME_SERIES_KIND_OPTIONS = Object.freeze([
  { value: 'const', get label() { return t('workbench.case.series.const') } },
  { value: 'linear', get label() { return t('workbench.case.series.linear') } },
  { value: 'trig', get label() { return t('workbench.case.series.trig') } },
  { value: 'table', get label() { return t('workbench.case.series.table') } },
])

/** 地面运动方向（与 schema 的 `GROUND_MOTION_DOFS` 一致）：**只有平动**。 */
export const GROUND_MOTION_DOF_OPTIONS = Object.freeze(
  ['UX', 'UY', 'UZ'].map((value) => ({ value, label: value })),
)

/** 地面运动的空草稿；`enabled: false` = 保存时不写该字段。 */
export function blankGroundMotionDraft() {
  return {
    enabled: false,
    dof: 'UX',
    kind: 'const',
    a: '1',
    b: '',
    c: '',
    points: [],
  }
}

/** 运行时值是否是四种波形之一（外部文档的 `kind` 不受类型约束）。 */
export function isTimeSeriesKindValue(value) {
  return typeof value === 'string' && TIME_SERIES_KINDS.includes(value)
}

/* ───────────── 新式输入：「荷载样式 + 时程函数」───────────── */

/** 一条空时程荷载绑定：荷载样式 / 函数都留空，系数默认 1。 */
export function blankTimeHistoryLoadRow() {
  return { pattern: '', function: '', scale: '1' }
}

/** 文档里的 `spec.timeHistoryLoads` → 编辑行（数值一律存用户键入的字符串）。 */
export function timeHistoryLoadRowsOf(entries) {
  const rows = Array.isArray(entries) ? entries : []
  const result = []
  for (const entry of rows) {
    if (entry === null || typeof entry !== 'object') continue
    result.push({
      pattern: typeof entry.pattern === 'string' ? entry.pattern : '',
      function: typeof entry.function === 'string' ? entry.function : '',
      scale: textOf(entry.scale, '1'),
    })
  }
  return result
}

/** 编辑行 → 文档形状 `spec.timeHistoryLoads`（假定已通过校验）。 */
export function timeHistoryLoadsFromRows(rows) {
  if (!Array.isArray(rows)) return []
  return rows.map((row) => {
    const scale = numberFromText(row?.scale)
    return {
      pattern: String(row?.pattern ?? '').trim(),
      function: String(row?.function ?? '').trim(),
      ...(scale === undefined || scale === 1 ? {} : { scale }),
    }
  })
}

/** 文档里按名字找荷载样式（畸形条目跳过，不抛）。 */
function patternByName(document) {
  const map = new Map()
  const list = Array.isArray(document?.patterns) ? document.patterns : []
  for (const pattern of list) {
    if (pattern === null || typeof pattern !== 'object') continue
    if (typeof pattern.name !== 'string' || pattern.name === '') continue
    if (!map.has(pattern.name)) map.set(pattern.name, pattern)
  }
  return map
}

/** 文档里的时程函数名集合。 */
function timeFunctionNamesOf(document) {
  const names = new Set()
  const list = Array.isArray(document?.timeFunctions) ? document.timeFunctions : []
  for (const timeFunction of list) {
    if (timeFunction === null || typeof timeFunction !== 'object') continue
    if (typeof timeFunction.name === 'string' && timeFunction.name !== '') names.add(timeFunction.name)
  }
  return names
}

/** 列出可用的名字（错误文案里告诉用户能填什么）。 */
function nameList(names, separator) {
  return names.length === 0 ? t('workbench.auto.7cebe62e54') : names.map((name) => JSON.stringify(name)).join(separator)
}

/**
 * 时程荷载绑定的字段级校验。
 *
 * 除了"样式 / 函数是否存在"，还检查被引用样式**是否只含节点荷载**：线 / 面 /
 * 温度 / 应变 / 强制位移没有结点时程的对应物，静默忽略会得到偏小的结果。
 * 与文档校验器同一套规则；界面只是让错误落在具体控件上。
 */
export function timeHistoryLoadRowErrors(rows, document) {
  const list = Array.isArray(rows) ? rows : []
  const patterns = patternByName(document)
  const patternNames = [...patterns.keys()]
  const functionNameSet = timeFunctionNamesOf(document)
  const functionNames = [...functionNameSet]
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  for (const [index, row] of list.entries()) {
    const label = t('workbench.case.th-load.label', { index: index + 1 })
    if (row === null || typeof row !== 'object') {
      push(`spec.timeHistoryLoads.${index}`, t('workbench.case.th-load.not-object', { label }))
      continue
    }
    const patternName = String(row.pattern ?? '').trim()
    if (patternName === '') {
      push(
        `spec.timeHistoryLoads.${index}.pattern`,
        t('workbench.case.th-load.pattern-missing', {
          label,
          patterns: nameList(patternNames, t('workbench.list-separator')),
        }),
      )
    } else {
      const pattern = patterns.get(patternName)
      if (pattern === undefined) {
        push(
          `spec.timeHistoryLoads.${index}.pattern`,
          t('workbench.case.th-load.pattern-unknown', {
            label,
            pattern: JSON.stringify(patternName),
            patterns: nameList(patternNames, t('workbench.list-separator')),
          }),
        )
      } else {
        const loads = Array.isArray(pattern.loads) ? pattern.loads : []
        const unsupported = new Set()
        let nodalCount = 0
        for (const load of loads) {
          if (load === null || typeof load !== 'object') continue
          if (load.kind === 'nodal') nodalCount += 1
          else if (typeof load.kind === 'string') unsupported.add(load.kind)
        }
        if (unsupported.size > 0) {
          push(
            `spec.timeHistoryLoads.${index}.pattern`,
            t('workbench.case.th-load.pattern-kind', {
              label,
              pattern: JSON.stringify(patternName),
              kinds: [...unsupported].join(' / '),
            }),
          )
        } else if (nodalCount === 0) {
          push(
            `spec.timeHistoryLoads.${index}.pattern`,
            t('workbench.case.th-load.pattern-no-nodal', {
              label,
              pattern: JSON.stringify(patternName),
            }),
          )
        }
      }
    }
    const functionName = String(row.function ?? '').trim()
    if (functionName === '') {
      push(
        `spec.timeHistoryLoads.${index}.function`,
        t('workbench.case.th-load.function-missing', {
          label,
          functions: nameList(functionNames, t('workbench.list-separator')),
        }),
      )
    } else if (!functionNameSet.has(functionName)) {
      push(
        `spec.timeHistoryLoads.${index}.function`,
        t('workbench.case.th-load.function-unknown', {
          label,
          function: JSON.stringify(functionName),
          functions: nameList(functionNames, t('workbench.list-separator')),
        }),
      )
    }
    const scale = numberFromText(row.scale)
    if (scale === undefined || scale === 0) {
      push(
        `spec.timeHistoryLoads.${index}.scale`,
        t('workbench.case.th-load.scale', { label }),
      )
    }
  }
  return errors
}

/** 地面加速度函数绑定的空草稿；`enabled: false` = 保存时不写该字段。 */
export function blankGroundMotionFunctionDraft() {
  return { enabled: false, dof: 'UX', function: '', scale: '1' }
}

/** 文档里的 `spec.groundMotionFunction` → 编辑状态（畸形值按未启用处理）。 */
export function groundMotionFunctionDraftOf(raw) {
  const draft = blankGroundMotionFunctionDraft()
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return draft
  return {
    enabled: true,
    dof: typeof raw.dof === 'string' ? raw.dof : '',
    function: typeof raw.function === 'string' ? raw.function : '',
    scale: textOf(raw.scale, '1'),
  }
}

/** 编辑状态 → 文档形状 `spec.groundMotionFunction`；未启用返回 undefined。 */
export function groundMotionFunctionFromDraft(params) {
  const draft = params?.groundMotionFunction
  if (draft === null || typeof draft !== 'object' || draft.enabled !== true) return undefined
  const scale = numberFromText(draft.scale)
  return {
    dof: draft.dof,
    function: String(draft.function ?? '').trim(),
    ...(scale === undefined || scale === 1 ? {} : { scale }),
  }
}

/** 地面加速度函数绑定的字段级校验。 */
export function groundMotionFunctionErrors(params, document) {
  const draft = params?.groundMotionFunction
  if (draft === null || typeof draft !== 'object' || draft.enabled !== true) return []
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  if (!['UX', 'UY', 'UZ'].includes(draft.dof)) {
    push(
      'spec.groundMotionFunction.dof',
      t('workbench.case.gm-function.dof-invalid', { dof: JSON.stringify(draft.dof) }),
    )
  }
  const functionName = String(draft.function ?? '').trim()
  const functionNames = [...timeFunctionNamesOf(document)]
  if (functionName === '') {
    push(
      'spec.groundMotionFunction.function',
      t('workbench.case.gm-function.function-missing', {
        functions: nameList(functionNames, t('workbench.list-separator')),
      }),
    )
  } else if (!timeFunctionNamesOf(document).has(functionName)) {
    push(
      'spec.groundMotionFunction.function',
      t('workbench.case.gm-function.function-unknown', {
        function: JSON.stringify(functionName),
        functions: nameList(functionNames, t('workbench.list-separator')),
      }),
    )
  }
  const scale = numberFromText(draft.scale)
  if (scale === undefined || scale === 0) {
    push('spec.groundMotionFunction.scale', t('workbench.case.gm-function.scale'))
  }
  return errors
}

/** 一个空行：缺省把施加点放在第一根构件上（用户可改），方向 UZ、常数 1000 N。 */
function blankTimeLoadRow(members) {
  const first = Array.isArray(members) && members.length > 0 ? members[0] : undefined
  const memberId =
    first !== null && typeof first === 'object' && Number.isInteger(first.id) ? String(first.id) : ''
  return {
    member: memberId,
    end: 'j',
    dof: '2',
    kind: 'const',
    a: '1000',
    b: '',
    c: '',
    /** 表格波形的编辑行（`kind: 'table'` 才用）：`{ t, a }` 字符串数组。 */
    points: [],
    /** 旧文档的结点号备忘（只读）：保存时原样带回，派生据此报告映射变化。 */
    node: undefined,
  }
}

/**
 * 文档里的时程荷载 → 结构化编辑行。
 *
 * 兼容旧文档（只有 `node`）：行里没有 `member`（下拉为空，校验会报"选择构件"），
 * 但 `node` 记在行上并在保存时原样带回——用户改好施加点后，派生能报告
 * "派生结点号由 X 变为 Y"。数值一律存**用户键入的字符串**，不在草稿里折算。
 */
export function timeLoadRowsOf(loads) {
  const rows = Array.isArray(loads) ? loads : []
  const result = []
  for (const load of rows) {
    if (load === null || typeof load !== 'object') continue
    const target =
      load.target !== null && typeof load.target === 'object' ? load.target : undefined
    const memberId = target?.member
    const end = target?.end === 'i' ? 'i' : 'j'
    const node = Number.isInteger(load.node) && load.node > 0 ? String(load.node) : undefined
    const kind = isTimeSeriesKindValue(load.kind) ? load.kind : 'const'
    const row = {
      member: Number.isInteger(memberId) && memberId > 0 ? String(memberId) : '',
      end,
      dof: Number.isInteger(load.dof) ? String(load.dof) : '',
      kind,
      a: typeof load.a === 'number' && Number.isFinite(load.a) ? String(load.a) : '',
      b: typeof load.b === 'number' && Number.isFinite(load.b) ? String(load.b) : '',
      c: typeof load.c === 'number' && Number.isFinite(load.c) ? String(load.c) : '',
      ...(node === undefined ? {} : { node }),
    }
    // `points` 只在表格波形上回填：非表格行多一个空数组会让"这份文档原来是什么形状"
    // 变得不可判断（const 行本来就没有 points）。
    if (kind === 'table') row.points = tableRowsFromPoints(load.points)
    result.push(row)
  }
  return result
}

/** 谱点列 → 文本（`period value` 每行一个点）。 */
export function formatSpectrumPoints(points) {
  const rows = Array.isArray(points) ? points : []
  const lines = []
  for (const point of rows) {
    if (point === null || typeof point !== 'object') continue
    lines.push(`${String(point.period)} ${String(point.value)}`)
  }
  return lines.join('\n')
}

/**
 * 从文档里的一条既有工况生成草稿（编辑用）。
 *
 * 无法解释的字段保留原文 / 留空：编辑一条坏工况时用户至少能看到"它坏了"，
 * 而不是被替换成一条看起来正常的默认工况。
 */
export function draftFromCase(loadCase) {
  const spec =
    loadCase?.spec !== null && typeof loadCase?.spec === 'object' ? loadCase.spec : {}
  const loads = Array.isArray(loadCase?.loads) ? loadCase.loads : []
  const spectrum =
    spec.spectrum !== null && typeof spec.spectrum === 'object' ? spec.spectrum : undefined
  const type = typeof loadCase?.type === 'string' ? loadCase.type : 'linear-static'
  const defaults = blankParams()
  const initial =
    typeof loadCase?.continuesFrom === 'string' && loadCase.continuesFrom !== ''
      ? 'continue'
      : 'zero'
  const params = {
    ...defaults,
    numModes: textOf(spec.numModes, defaults.numModes),
    massSourceName:
      typeof spec.massSourceName === 'string' ? spec.massSourceName : defaults.massSourceName,
    legacyMassSource:
      typeof spec.massSource === 'string' ? spec.massSource : defaults.legacyMassSource,
    method: typeof spec.method === 'string' ? spec.method : defaults.method,
    modalTolerance: type === 'modal' ? textOf(spec.tolerance, '') : '',
    modalMaxIter: type === 'modal' ? textOf(spec.maxIter, '') : '',
    modalSubspaceExtra: type === 'modal' ? textOf(spec.subspaceExtra, '') : '',
    referenceCase: typeof spec.referenceCase === 'string' ? spec.referenceCase : '',
    linearity: typeof spec.linearity === 'string' ? spec.linearity : defaults.linearity,
    thMethod: typeof spec.method === 'string' ? spec.method : defaults.thMethod,
    modalCase: typeof spec.modalCase === 'string' ? spec.modalCase : '',
    dt: textOf(spec.dt, defaults.dt),
    steps: textOf(spec.steps, defaults.steps),
    timeLoads: timeLoadRowsOf(spec.loads),
    groundMotion: groundMotionDraftOf(spec.groundMotion),
    timeHistoryLoads: timeHistoryLoadRowsOf(spec.timeHistoryLoads),
    groundMotionFunction: groundMotionFunctionDraftOf(spec.groundMotionFunction),
    numSteps: textOf(spec.numSteps, defaults.numSteps),
    // tolerance/maxIterations 是 nonlinear 的参数；modal 的同名 tolerance 属于
    // 另一套语义。按打开时的类型回填，避免两种类型间切换时把对方的值带过去。
    tolerance:
      type === 'nonlinear-static' ? textOf(spec.tolerance, defaults.tolerance) : defaults.tolerance,
    maxIterations:
      type === 'nonlinear-static'
        ? textOf(spec.maxIterations, defaults.maxIterations)
        : defaults.maxIterations,
    loadApplication:
      typeof spec.loadApplication === 'string' ? spec.loadApplication : defaults.loadApplication,
    solution: typeof spec.solution === 'string' ? spec.solution : defaults.solution,
    nonlinearity: spec.nonlinearity === 'material' ? 'material' : defaults.nonlinearity,
    spectrumId:
      typeof spec.spectrumId === 'number' && Number.isInteger(spec.spectrumId) && spec.spectrumId > 0
        ? String(spec.spectrumId)
        : '',
    legacySpectrumNote:
      spec.spectrumId === undefined && spectrum !== undefined
        ? t('workbench.case.dialog.spectrum-legacy')
        : '',
    damping: textOf(spec.damping, defaults.damping),
    combination: typeof spec.combination === 'string' ? spec.combination : defaults.combination,
    stagesText: JSON.stringify(Array.isArray(spec.stages) ? spec.stages : [], null, 2),
    // 打开既有工况时结构化行从文档阶段派生；畸形阶段按空集合（JSON 模式还能
    // 看到原始值，切到 JSON 时按当前行重新序列化——见 stage-editor.js 文件头）。
    stagesRows:
      Array.isArray(spec.stages) && spec.stages.length > 0
        ? stageRowsFromSpec(spec.stages)
        : [newStageRow(0)],
    stagesMode: 'structured',
  }
  return blankCaseDraft({
    name: typeof loadCase?.name === 'string' ? loadCase.name : '',
    type,
    loads: loads.map((ref) => ({
      pattern: typeof ref?.pattern === 'string' ? ref.pattern : '',
      factor: ref?.factor === undefined ? '1' : String(ref.factor),
    })),
    initial,
    continuesFrom: typeof loadCase?.continuesFrom === 'string' ? loadCase.continuesFrom : '',
    originalType: type,
    originalSpec: spec,
    params,
  })
}

/**
 * 该工况类型是否允许 `continuesFrom`（ADR-0024 §3 的前置拒绝）。
 *
 * 返回 `{ allowed, reason }`：`reason` 是给用户看的"为什么这一格是灰的"。
 */
export function continuationPolicy(type, params = {}) {
  if (type === 'linear-static') {
    return {
      allowed: false,
      reason: t('workbench.case.continue.linear-static'),
    }
  }
  if (type === 'time-history') {
    if (params?.linearity !== 'nonlinear') {
      return {
        allowed: false,
        reason: t('workbench.case.continue.linear-time-history'),
      }
    }
    return { allowed: true, reason: '' }
  }
  if (type === 'nonlinear-static') return { allowed: true, reason: '' }
  const label = CASE_TYPE_LABELS[type] ?? String(type)
  return {
    allowed: false,
    reason: t('workbench.case.continue.unsupported', { label }),
  }
}

/** 有限数解析（空串 / 非数 → `undefined`，不折成 0）。 */
function numberFromText(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/** 正整数解析；非法返回 `undefined`。 */
function positiveIntegerFromText(text) {
  const value = numberFromText(text)
  if (value === undefined) return undefined
  return Number.isInteger(value) && value >= 1 ? value : undefined
}

/** 非负整数解析；非法返回 `undefined`。 */
function nonNegativeIntegerFromText(text) {
  const value = numberFromText(text)
  if (value === undefined) return undefined
  return Number.isInteger(value) && value >= 0 ? value : undefined
}

/** 解析谱点列文本；返回 `{ points }` 或 `{ error }`。 */
export function parseSpectrumPoints(text) {
  const points = []
  const lines = String(text ?? '').split(/\r?\n/)
  let previousPeriod
  for (let index = 0; index < lines.length; index += 1) {
    const line = String(lines[index] ?? '').trim()
    if (line === '' || line.startsWith('#')) continue
    const parts = line.split(/[\s,;]+/).filter(Boolean)
    if (parts.length !== 2) {
      return {
        error: t('workbench.case.spectrum.row', {
          index: index + 1,
          line: JSON.stringify(lines[index]),
        }),
      }
    }
    const period = Number(parts[0])
    const value = Number(parts[1])
    if (!Number.isFinite(period) || period < 0) {
      return { error: t('workbench.case.spectrum.period', { index: index + 1 }) }
    }
    if (!Number.isFinite(value) || value < 0) {
      return { error: t('workbench.case.spectrum.value', { index: index + 1 }) }
    }
    if (previousPeriod !== undefined && !(period > previousPeriod)) {
      return {
        error: t('workbench.case.spectrum.order', {
          index: index + 1,
          period,
          previous: previousPeriod,
        }),
      }
    }
    previousPeriod = period
    points.push({ period, value })
  }
  if (points.length === 0) {
    return { error: t('workbench.case.spectrum.empty') }
  }
  return { points }
}

/** 文档里的构件可选清单（下拉用；畸形条目跳过，不抛异常）。 */
function memberChoicesOf(document) {
  const members = Array.isArray(document?.members) ? document.members : []
  const choices = []
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    if (!Number.isInteger(member.id) || member.id <= 0) continue
    const kindLabel = memberKindLabel(member)
    const name = typeof member.name === 'string' && member.name !== '' ? ` · ${member.name}` : ''
    // 端点坐标写成简短文本：用户要能认出"这根是左边那根柱"。
    // v7 由 `member.joints` 指向的 joint 坐标解析（i/j 仍按 v6 锚点口径）。
    const points = memberEndpointPoints(document, member)
    const first = points?.[0]
    const last = points?.[1]
    const coordinates =
      first !== undefined && last !== undefined
        ? ` (${first.map((value) => formatNumber(value)).join(',')})→(${last
            .map((value) => formatNumber(value))
            .join(',')})`
        : ''
    choices.push({
      value: String(member.id),
      label: `#${member.id} ${kindLabel}${name}${coordinates}`,
    })
  }
  return choices
}

/**
 * 一行时程荷载 → `{ target, dof, kind, a, b?, c?, node? }`（假定已通过校验）。
 *
 * `node` 是旧文档的**结点号备忘**：只在草稿里带有它（编辑旧荷载）时原样带回，
 * 新行不带。派生把它当"上一次解析到的结点号"，目标端点解析出的结点号与它不同
 * 时记一条 info——这正是"改了构件后作用点变了"的可发现性。
 */
export function timeLoadFromRow(row) {
  if (row === null || typeof row !== 'object') {
    throw new Error('buildCaseDefinition：时程荷载行不是对象，调用方必须先跑 caseDraftErrors。')
  }
  const member = numberFromText(row.member)
  const dof = numberFromText(row.dof)
  if (member === undefined || dof === undefined) {
    throw new Error(
      'buildCaseDefinition：时程荷载的施加点 / 自由度不完整，调用方必须先跑 caseDraftErrors。',
    )
  }
  const kind = isTimeSeriesKindValue(row.kind) ? row.kind : 'const'
  if (kind === 'table') {
    // 表格波形不看 a/b/c（schema 会把混填当 error）：只写 points。
    const parsed = tablePointsFromRows(row.points)
    if (parsed.error !== undefined) {
      throw new Error(`buildCaseDefinition：${parsed.error.message}`)
    }
    const tableLoad = {
      target: { member: Math.trunc(member), end: row.end === 'i' ? 'i' : 'j' },
      dof: Math.trunc(dof),
      kind,
      points: parsed.points,
    }
    const tableMemo = numberFromText(row.node)
    if (tableMemo !== undefined && Number.isInteger(tableMemo) && tableMemo > 0) {
      tableLoad.node = tableMemo
    }
    return tableLoad
  }
  const a = numberFromText(row.a)
  if (a === undefined) {
    throw new Error(
      'buildCaseDefinition：时程荷载的幅值不完整，调用方必须先跑 caseDraftErrors。',
    )
  }
  const load = {
    target: { member: Math.trunc(member), end: row.end === 'i' ? 'i' : 'j' },
    dof: Math.trunc(dof),
    kind,
    a,
  }
  // b / c 只在用到的波形上写出：const 写了也不会被内核使用，写出去只会让
  // "这个参数生效了吗"变得没法从文档看出来。
  const b = numberFromText(row.b)
  const c = numberFromText(row.c)
  if (kind === 'linear' && b !== undefined) load.b = b
  if (kind === 'trig') {
    if (b !== undefined) load.b = b
    if (c !== undefined) load.c = c
  }
  const memo = numberFromText(row.node)
  if (memo !== undefined && Number.isInteger(memo) && memo > 0) load.node = memo
  return load
}

/** 草稿里的时程荷载行 → 文档形状的 `loads`（假定已通过校验）。 */
export function timeLoadsFromRows(rows) {
  if (!Array.isArray(rows)) return []
  return rows.map((row) => timeLoadFromRow(row))
}

/**
 * 时程荷载行的校验（返回 `{ field, message }[]`，供 `caseDraftErrors` 汇总）。
 *
 * 与文档校验器同一套规则，但错误落在**行内的具体控件**上（`spec.timeLoads[i].member`
 * 等），这样对话框可以把那一行就地标红并说明，而不是只在 footer 里报第一条。
 * 面对畸形草稿不抛异常：缺字段、空串、非数都变成问题清单里的条目。
 */
export function timeLoadRowErrors(rows, document) {
  const list = Array.isArray(rows) ? rows : []
  const memberIds = new Set()
  const memberList = Array.isArray(document?.members) ? document.members : []
  for (const member of memberList) {
    if (member !== null && typeof member === 'object' && Number.isInteger(member.id)) {
      memberIds.add(member.id)
    }
  }
  const available =
    memberIds.size === 0
      ? t('workbench.case.no-members')
      : [...memberIds]
          .sort((a, b) => a - b)
          .slice(0, 12)
          .map((id) => `#${id}`)
          .join(t('workbench.list-separator'))
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  for (const [index, row] of list.entries()) {
    const label = t('workbench.case.time-load.label', { index: index + 1 })
    if (row === null || typeof row !== 'object') {
      push(`spec.timeLoads.${index}`, t('workbench.case.time-load.not-object', { label }))
      continue
    }
    const member = numberFromText(row.member)
    if (member === undefined || !Number.isInteger(member) || member <= 0) {
      push(
        `spec.timeLoads.${index}.member`,
        t('workbench.case.time-load.no-member', { label, available }),
      )
    } else if (!memberIds.has(member)) {
      push(
        `spec.timeLoads.${index}.member`,
        t('workbench.case.time-load.member-missing', { label, member, available }),
      )
    }
    if (row.end !== 'i' && row.end !== 'j') {
      push(
        `spec.timeLoads.${index}.end`,
        t('workbench.case.time-load.end', { label }),
      )
    }
    const dof = numberFromText(row.dof)
    if (dof === undefined || !Number.isInteger(dof) || dof < 0 || dof > 5) {
      push(
        `spec.timeLoads.${index}.dof`,
        t('workbench.case.time-load.direction', { label }),
      )
    }
    if (!isTimeSeriesKindValue(row.kind)) {
      push(
        `spec.timeLoads.${index}.kind`,
        t('workbench.case.time-load.kind', { label, kind: JSON.stringify(row.kind) }),
      )
    }
    if (row.kind === 'table') {
      // 表格波形：不再要求 a/b/c，改为校验 points（≥ 2 点 / 严格递增 / 有限 / 上限）。
      const parsed = tablePointsFromRows(row.points)
      if (parsed.error !== undefined) {
        push(`spec.timeLoads.${index}.points`, parsed.error.message)
      }
      continue
    }
    const a = numberFromText(row.a)
    if (a === undefined) {
      push(
        `spec.timeLoads.${index}.a`,
        t('workbench.case.time-load.amplitude', { label }),
      )
    }
    const b = numberFromText(row.b)
    if (row.kind === 'trig') {
      if (b === undefined || !(b > 0)) {
        push(
          `spec.timeLoads.${index}.b`,
          t('workbench.case.time-load.period', { label }),
        )
      }
    } else if (row.kind === 'linear' && row.b !== undefined && String(row.b).trim() !== '') {
      if (b === undefined) {
        push(
          `spec.timeLoads.${index}.b`,
          t('workbench.case.time-load.slope', { label }),
        )
      }
    }
    if (row.c !== undefined && String(row.c).trim() !== '') {
      if (numberFromText(row.c) === undefined) {
        push(
          `spec.timeLoads.${index}.c`,
          t('workbench.case.time-load.phase', { label }),
        )
      }
    }
  }
  return errors
}

/**
 * 把 `stages.js` 的稳定问题码翻成用户读得懂的话。
 *
 * 规则本身只在 `stages.js` 里写一次（与文档校验器同口径）；这里只负责措辞。
 * 界面不重复造"什么算非法组"的规则——否则对话框接受、服务端拒绝的错位迟早出现。
 */
function stageGroupIssueMessage(issue, index) {
  const label = index + 1
  switch (issue?.code) {
    case 'stage-groups-malformed':
      return t('workbench.case.stage.groups-malformed', { index: label, field: issue.field })
    case 'stage-group-id-invalid':
      return t('workbench.case.stage.group-id-invalid', {
        index: label,
        field: issue.field,
        value: JSON.stringify(issue.value ?? null),
      })
    case 'stage-group-missing':
      return t('workbench.case.stage.group-missing', {
        index: label,
        field: issue.field,
        group: issue.groupId,
      })
    case 'stage-group-not-explicit':
      return t('workbench.case.stage.group-not-explicit', {
        index: label,
        field: issue.field,
        group: issue.groupId,
        name: issue.groupName,
        membership: issue.membership === undefined ? 'resolved' : String(issue.membership),
      })
    case 'stage-group-empty':
      return t('workbench.case.stage.group-empty', {
        index: label,
        field: issue.field,
        group: issue.groupId,
        name: issue.groupName,
      })
    case 'stage-group-non-2node':
      return t('workbench.case.stage.group-non-2node', {
        index: label,
        field: issue.field,
        group: issue.groupId,
        name: issue.groupName,
        members: (issue.members ?? [])
          .map((member) => `#${member.memberId}（${member.kind}）`)
          .join('、'),
      })
    case 'stage-member-both':
      return t('workbench.case.stage.member-both', {
        index: label,
        members: (issue.members ?? []).join('、'),
      })
    case 'stage-members-malformed':
      return t('workbench.case.stage.members-malformed', { index: label, field: issue.field })
    case 'stage-member-id-invalid':
      return t('workbench.case.stage.member-id-invalid', {
        index: label,
        field: issue.field,
        value: JSON.stringify(issue.value ?? null),
      })
    default:
      return undefined
  }
}

/**
 * 解析施工阶段的 JSON 文本；返回 `{ stages }` 或 `{ error }`。
 *
 * `document` 用来按当前文档校验 `activateGroups` / `deactivateGroups`：
 * 未知组、`resolved` 组、空组、展开后含壳 / 实体、同阶段激活与拆除冲突都会在
 * **保存前**给出可读错误（服务端仍会再校验一遍，界面漏判时拦得住）。
 */
export function parseStages(text, document) {
  const raw = String(text ?? '').trim()
  if (raw === '') return { error: t('workbench.case.stage.empty') }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { error: t('workbench.case.stage.json', { error: messageOf(error) }) }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { error: t('workbench.case.stage.shape') }
  }
  for (let index = 0; index < parsed.length; index += 1) {
    const stage = parsed[index]
    if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) {
      return {
        error: t('workbench.case.stage.object', { index: index + 1 }),
      }
    }
    if (typeof stage.name !== 'string' || stage.name.trim() === '') {
      return { error: t('workbench.case.stage.name', { index: index + 1 }) }
    }
    if (document !== undefined && document !== null) {
      const issues = stageGroupIssues(document, stage)
      const message = stageGroupIssueMessage(issues[0], index)
      if (message !== undefined) return { error: message }
    }
  }
  return { stages: parsed }
}

/**
 * 地面运动草稿 → 文档的 `spec.groundMotion`（假定已通过校验）。
 *
 * **不启用时返回 `undefined`**：调用方据此不写字段，既有文档逐位不变。
 * 表格波形只写 `points`（不写 a/b/c）；闭式波形只写该波形用到的参数。
 */
export function groundMotionFromDraft(params) {
  const draft = params?.groundMotion
  if (draft === null || typeof draft !== 'object' || draft.enabled !== true) return undefined
  const kind = isTimeSeriesKindValue(draft.kind) ? draft.kind : 'const'
  if (kind === 'table') {
    const parsed = tablePointsFromRows(draft.points)
    if (parsed.error !== undefined) {
      throw new Error(`buildCaseDefinition：${parsed.error.message}`)
    }
    return { dof: draft.dof, kind, points: parsed.points }
  }
  const a = numberFromText(draft.a)
  if (a === undefined) {
    throw new Error(
      'buildCaseDefinition：地面运动的幅值 a 非法，调用方必须先跑 caseDraftErrors。',
    )
  }
  const groundMotion = { dof: draft.dof, kind, a }
  const b = numberFromText(draft.b)
  const c = numberFromText(draft.c)
  if (kind === 'linear' && b !== undefined) groundMotion.b = b
  if (kind === 'trig') {
    if (b !== undefined) groundMotion.b = b
    if (c !== undefined) groundMotion.c = c
  }
  return groundMotion
}

/**
 * 地面运动草稿的校验（字段级，供对话框就地标红）。
 *
 * 不启用 → 空清单（不写字段就不该有错误）。启用时与 schema 同一套规则；
 * 表格与时间序列荷载共用 `tablePointsFromRows`（点数上限 / 严格递增 / 有限值）。
 */
export function groundMotionErrors(params) {
  const draft = params?.groundMotion
  if (draft === null || typeof draft !== 'object' || draft.enabled !== true) return []
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  if (!['UX', 'UY', 'UZ'].includes(draft.dof)) {
    push(
      'spec.groundMotion.dof',
      t('workbench.case.ground-motion.dof-invalid', { dof: JSON.stringify(draft.dof) }),
    )
  }
  if (!isTimeSeriesKindValue(draft.kind)) {
    push(
      'spec.groundMotion.kind',
      t('workbench.case.ground-motion.kind-invalid', { kind: JSON.stringify(draft.kind) }),
    )
    return errors
  }
  if (draft.kind === 'table') {
    const parsed = tablePointsFromRows(draft.points)
    if (parsed.error !== undefined) {
      push('spec.groundMotion.points', parsed.error.message)
    }
    return errors
  }
  const a = numberFromText(draft.a)
  if (a === undefined) {
    push(
      'spec.groundMotion.a',
      t('workbench.case.ground-motion.amplitude-invalid'),
    )
  }
  const b = numberFromText(draft.b)
  if (draft.kind === 'trig') {
    if (b === undefined || !(b > 0)) {
      push(
        'spec.groundMotion.b',
        t('workbench.case.ground-motion.period-invalid'),
      )
    }
  } else if (draft.kind === 'linear' && String(draft.b ?? '').trim() !== '') {
    if (b === undefined) {
      push(
        'spec.groundMotion.b',
        t('workbench.case.ground-motion.slope-invalid'),
      )
    }
  }
  if (String(draft.c ?? '').trim() !== '' && numberFromText(draft.c) === undefined) {
    push(
      'spec.groundMotion.c',
      t('workbench.case.ground-motion.phase-invalid'),
    )
  }
  return errors
}

/**
 * 文档里**缺密度**的材料名（地面运动要乘质量矩阵，缺密度时求解显式失败）。
 *
 * 只用于界面 warning，不参与保存拦截：材料可能稍后补，派生层也不在打开时拦
 * （见 schema 对 `DocumentGroundMotion` 的说明）。没有构件的文档返回空数组。
 */
export function missingDensityMaterials(document) {
  // v8：构件没有 materialId；材料在截面 parts（体块在 SolidSection.materialId）。
  // 只列**参与刚度**的构件引用到的材料——与派生的质量矩阵同一批。
  const materials = Array.isArray(document?.materials) ? document.materials : []
  const byId = new Map()
  for (const material of materials) {
    if (material !== null && typeof material === 'object' && typeof material.id === 'string') {
      byId.set(material.id, material)
    }
  }
  const members = Array.isArray(document?.members) ? document.members : []
  const missing = new Set()
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    if (member.kind === 'link') continue
    const sectionId = typeof member.sectionId === 'string' ? member.sectionId : undefined
    if (sectionId === undefined) continue
    const family = member.kind === 'frame' ? 'frame' : member.kind === 'surface' ? 'surface' : member.kind === 'solid' ? 'solid' : undefined
    if (family === undefined) continue
    const collection =
      family === 'frame'
        ? document?.frameSections
        : family === 'surface'
          ? document?.surfaceSections
          : document?.solidSections
    const section = (Array.isArray(collection) ? collection : []).find(
      (candidate) => String(candidate?.id) === sectionId,
    )
    if (section === undefined) continue
    const materialIds =
      section.family === 'solid'
        ? [section.materialId]
        : (Array.isArray(section.parts) ? section.parts : []).map((part) => part?.materialId)
    for (const materialId of materialIds) {
      const material = byId.get(materialId)
      const density = material?.elastic?.density
      if (typeof density !== 'number' || !Number.isFinite(density) || density <= 0) {
        missing.add(
          typeof material?.name === 'string' && material.name !== ''
            ? material.name
            : `#${String(materialId ?? '?')}`,
        )
      }
    }
  }
  return [...missing]
}

/**
 * 草稿 → `DocumentLoadCase`（假定已通过 `caseDraftErrors`）。
 *
 * 只做"输入 → 文档形状"的转换，不再校验：调用方必须先跑校验，否则这里会抛
 * （宁可抛，也不能把 `NaN` 写进文档）。
 */
export function buildCaseDefinition(draft, document, options = {}) {
  const clearOmitted = options?.clearOmitted === true
  const name = String(draft.name ?? '').trim()
  const usesPatternLoads = caseUsesPatternLoads(draft.type)
  const loadRows =
    usesPatternLoads && Array.isArray(draft.loads)
    ? draft.loads
    : []
  const loads = loadRows.map((row) => {
    const factor = numberFromText(row.factor)
    if (factor === undefined) {
      throw new Error('buildCaseDefinition：参与系数非法，调用方必须先跑 caseDraftErrors。')
    }
    return { pattern: String(row.pattern ?? '').trim(), factor }
  })
  const definition = {
    name,
    type: draft.type,
    spec: specFromDraft(draft, document),
    ...(loads.length === 0
      ? clearOmitted && !usesPatternLoads
        ? { loads: null }
        : {}
      : { loads }),
  }
  const policy = continuationPolicy(draft.type, draft.params)
  if (policy.allowed && draft.initial === 'continue') {
    const continuesFrom = String(draft.continuesFrom ?? '').trim()
    if (continuesFrom === '') {
      throw new Error('buildCaseDefinition：初始条件选了"继承"但没有指定前置工况。')
    }
    definition.continuesFrom = continuesFrom
  } else if (clearOmitted) {
    definition.continuesFrom = null
  }
  return definition
}

/**
 * 质量源字段 → spec（modal / time-history / response-spectrum 共用）。
 *
 * 三种取值：
 *  - 选命名源 → `massSourceName`；
 *  - 选旧语义（只在打开含 legacy `spec.massSource` 的旧文档时出现）→ `massSource`；
 *  - 默认 → 两个字段都不写（= 材料密度质量，与引入质量源之前的行为一致）。
 *
 * 绝不同时写两者：文档校验把它当错误，两套质量源并存时"按哪个算"无法从文档看出来。
 */
function massSourceSpecFields(params) {
  const name = String(params?.massSourceName ?? '').trim()
  if (name !== '') return { massSourceName: name }
  const legacy = params?.legacyMassSource
  if (legacy === 'dead' || legacy === 'dead+live') return { massSource: legacy }
  return {}
}

/** B-06：模态收敛三项 → spec 的可选字段（留空 = 不写，使用内核默认）。 */
function modalConvergenceFields(params) {
  const fields = {}
  const toleranceText = String(params?.modalTolerance ?? '').trim()
  if (toleranceText !== '') {
    const tolerance = numberFromText(toleranceText)
    if (tolerance === undefined || !(tolerance > 0)) {
      throw new Error('buildCaseDefinition：模态收敛容差非法，调用方必须先跑 caseDraftErrors。')
    }
    fields.tolerance = tolerance
  }
  const maxIterText = String(params?.modalMaxIter ?? '').trim()
  if (maxIterText !== '') {
    const maxIter = positiveIntegerFromText(maxIterText)
    if (maxIter === undefined || maxIter > MAX_MODAL_ITER) {
      throw new Error('buildCaseDefinition：模态最大迭代次数非法，调用方必须先跑 caseDraftErrors。')
    }
    fields.maxIter = maxIter
  }
  const subspaceExtraText = String(params?.modalSubspaceExtra ?? '').trim()
  if (subspaceExtraText !== '') {
    const extra = nonNegativeIntegerFromText(subspaceExtraText)
    if (extra === undefined || extra > MAX_MODAL_SUBSPACE_EXTRA) {
      throw new Error('buildCaseDefinition：模态子空间额外维数非法，调用方必须先跑 caseDraftErrors。')
    }
    fields.subspaceExtra = extra
  }
  return fields
}

/** 按类型构造 spec；同类型编辑时把本窗口不编辑的字段原样带回。 */
function specFromDraft(draft, document) {
  const params = draft.params ?? blankParams()
  const preserve = (keys) => {
    if (draft.originalType !== draft.type) return {}
    const source = draft.originalSpec
    if (source === null || typeof source !== 'object') return {}
    const kept = {}
    for (const key of keys) {
      if (source[key] !== undefined) kept[key] = source[key]
    }
    return kept
  }
  switch (draft.type) {
    case 'linear-static':
      return { type: 'linear-static' }
    case 'nonlinear-static': {
      const numSteps = positiveIntegerFromText(params.numSteps)
      const maxIterations = positiveIntegerFromText(params.maxIterations)
      const tolerance = numberFromText(params.tolerance)
      if (numSteps === undefined || maxIterations === undefined || tolerance === undefined) {
        throw new Error('buildCaseDefinition：非线性参数非法，调用方必须先跑 caseDraftErrors。')
      }
      return {
        type: 'nonlinear-static',
        numSteps,
        tolerance,
        maxIterations,
        loadApplication: params.loadApplication === 'incremental' ? 'incremental' : 'full',
        ...(params.solution === undefined || params.solution === 'standard'
          ? {}
          : { solution: params.solution }),
        // 只有材料非线性才写：缺省 geometric 时不写任何键，旧文档保存后逐位不变。
        ...(params.nonlinearity === 'material' ? { nonlinearity: 'material' } : {}),
        ...preserve(['pDelta', 'arcLength', 'displacementControl']),
      }
    }
    case 'modal': {
      const numModes = positiveIntegerFromText(params.numModes)
      if (numModes === undefined) {
        throw new Error('buildCaseDefinition：模态阶数非法，调用方必须先跑 caseDraftErrors。')
      }
      const massSourceFields = massSourceSpecFields(params)
      return {
        type: 'modal',
        numModes,
        ...massSourceFields,
        method: params.method === 'ritz' ? 'ritz' : 'eigen',
        ...modalConvergenceFields(params),
      }
    }
    case 'buckling': {
      const numModes = positiveIntegerFromText(params.numModes)
      if (numModes === undefined) {
        throw new Error('buildCaseDefinition：屈曲阶数非法，调用方必须先跑 caseDraftErrors。')
      }
      return {
        type: 'buckling',
        numModes,
        referenceCase: String(params.referenceCase ?? '').trim(),
      }
    }
    case 'time-history': {
      const dt = numberFromText(params.dt)
      const steps = positiveIntegerFromText(params.steps)
      if (dt === undefined || steps === undefined) {
        throw new Error('buildCaseDefinition：时程参数非法，调用方必须先跑 caseDraftErrors。')
      }
      // 新式输入：样式 + 函数（SAP2000 风格）。校验已由 caseDraftErrors 跑过。
      const timeHistoryLoads = timeHistoryLoadsFromRows(params.timeHistoryLoads)
      const groundMotionFunction = groundMotionFunctionFromDraft(params)
      // legacy 逐点输入只在用户**没有**点「清除旧定义」时原样带回：
      // 这样打开旧文档改 dt/steps 不会把旧波形弄丢，而点过清除后保存就真的删掉它。
      const legacy = params.legacyCleared === true ? {} : preserve(['loads', 'groundMotion'])
      const hasLegacy = Object.keys(legacy).length > 0
      if (
        hasLegacy &&
        (timeHistoryLoads.length > 0 || groundMotionFunction !== undefined)
      ) {
        throw new Error(
          'buildCaseDefinition：同一时程工况不能同时保存旧版逐点输入与「样式 + 函数」输入' +
            t('workbench.auto.5fa595a313'),
        )
      }
      return {
        type: 'time-history',
        ...massSourceSpecFields(params),
        linearity: params.linearity === 'nonlinear' ? 'nonlinear' : 'linear',
        method: params.thMethod === 'modal' ? 'modal' : 'direct',
        dt,
        steps,
        ...(params.thMethod === 'modal' && String(params.modalCase ?? '').trim() !== ''
          ? { modalCase: String(params.modalCase).trim() }
          : {}),
        ...(timeHistoryLoads.length === 0 ? {} : { timeHistoryLoads }),
        ...(groundMotionFunction === undefined ? {} : { groundMotionFunction }),
        ...legacy,
        ...preserve(['rayleigh']),
      }
    }
    case 'response-spectrum': {
      const damping = numberFromText(params.damping)
      if (damping === undefined) {
        throw new Error('buildCaseDefinition：阻尼比非法，调用方必须先跑 caseDraftErrors。')
      }
      return {
        type: 'response-spectrum',
        ...massSourceSpecFields(params),
        modalCase: String(params.modalCase ?? '').trim(),
        // 新文档只写命名谱引用：点列在内核里由派生层按 id 解析，工况不再内联。
        spectrumId: Number(params.spectrumId),
        combination:
          params.combination === 'srss' || params.combination === 'abs'
            ? params.combination
            : 'cqc',
        damping,
        ...preserve(['directions', 'maxModes', 'targetMassRatio']),
      }
    }
    case 'staged-construction': {
      // 结构化模式：校验与构建读同一份行数据（`validateStageRows` 已定位问题）；
      // JSON 模式保留为高级入口，解析与编组前置校验仍走 `parseStages`。
      if (params.stagesMode !== 'json') {
        const checked = validateStageRows(document, params.stagesRows)
        const first = checked.issues[0]
        if (first !== undefined) {
          throw new Error(`buildCaseDefinition：${first.message}`)
        }
        return { type: 'staged-construction', stages: stageSpecFromRows(params.stagesRows) }
      }
      const parsed = parseStages(params.stagesText, document)
      if (parsed.error !== undefined) {
        throw new Error(`buildCaseDefinition：${parsed.error}`)
      }
      return { type: 'staged-construction', stages: parsed.stages }
    }
    default:
      throw new Error(
        `buildCaseDefinition：工况类型 ${JSON.stringify(draft.type)} 未实现，不能保存（NOT_IMPLEMENTED）。`,
      )
  }
}

/** 文档里的工况名 → 工况（畸形条目跳过，不抛）。 */
function casesByName(document) {
  const map = new Map()
  const list = Array.isArray(document?.loadCases) ? document.loadCases : []
  for (const loadCase of list) {
    if (loadCase === null || typeof loadCase !== 'object') continue
    if (typeof loadCase.name === 'string' && loadCase.name !== '') map.set(loadCase.name, loadCase)
  }
  return map
}

/** 文档里的样式名集合。 */
function patternNamesOf(document) {
  const names = new Set()
  const list = Array.isArray(document?.patterns) ? document.patterns : []
  for (const pattern of list) {
    if (pattern === null || typeof pattern !== 'object') continue
    if (typeof pattern.name === 'string' && pattern.name !== '') names.add(pattern.name)
  }
  return names
}

/** 工况作为续算前置是否合法（ADR-0024 §3 的允许对）。 */
function isContinuationPredecessor(loadCase) {
  if (loadCase === null || typeof loadCase !== 'object') return false
  if (loadCase.type === 'nonlinear-static') return true
  if (loadCase.type === 'time-history') return loadCase.spec?.linearity === 'nonlinear'
  return false
}

/**
 * 草稿校验：返回 `{ field, message }[]`（空数组 = 可提交）。
 *
 * 纯函数：测试与界面共用同一套判定；`field` 用于标红对应控件。**不抛异常**——
 * 畸形文档（`loadCases` 不是数组、条目是 null）也要给出可读提示。
 *
 * @param {object} draft
 * @param {object|undefined} document
 * @param {{ editingName?: string }} [options] `editingName` = 正在编辑的工况名
 *   （同名不算重复、续算排除自己）。
 */
/**
 * 质量源选择校验：命名源必须存在；legacy 与命名源不能同时生效。
 *
 * 界面的下拉是"默认 / 已定义源 / （旧文档的）旧语义"三选一，正常操作不会
 * 同时给出两者；这里兜住"编辑坏文档"与"程序里直接构造草稿"两种情形。
 */
function validateMassSourceSelection(params, document, push) {
  const name = String(params?.massSourceName ?? '').trim()
  const legacy = params?.legacyMassSource
  const hasLegacy = legacy === 'dead' || legacy === 'dead+live'
  if (name !== '' && hasLegacy) {
    push('spec.massSourceName', t('workbench.case.mass.conflict'))
    return
  }
  if (name === '') return
  const sources = Array.isArray(document?.massSources) ? document.massSources : []
  if (!sources.some((source) => source?.name === name)) {
    push(
      'spec.massSourceName',
      t('workbench.case.mass.missing', {
        name: JSON.stringify(name),
        sources:
          sources.map((source) => JSON.stringify(source?.name)).join(t('workbench.list-separator')) ||
          t('workbench.case.mass.none'),
      }),
    )
  }
}

export function caseDraftErrors(draft, document, options = {}) {
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  const editingName =
    typeof options.editingName === 'string' && options.editingName !== ''
      ? options.editingName
      : undefined
  const params = draft?.params ?? blankParams()
  const type = draft?.type
  const known = casesByName(document)
  const patternNames = patternNamesOf(document)

  // ── 名称 ─────────────────────────────────────────────────────────
  const name = String(draft?.name ?? '').trim()
  if (name === '') {
    push('name', t('workbench.case.name.empty'))
  } else if (name !== editingName && known.has(name)) {
    push(
      'name',
      t('workbench.case.name.duplicate', { name: JSON.stringify(name) }),
    )
  }

  // ── 类型 ─────────────────────────────────────────────────────────
  const typeOption = CASE_TYPE_OPTIONS.find((option) => option.value === type)
  if (typeOption === undefined) {
    push('type', t('workbench.case.type.unknown-error', { type: JSON.stringify(type) }))
  } else if (typeOption.disabled === true || NOT_IMPLEMENTED_CASE_TYPES.includes(type)) {
    push(
      'type',
      t('workbench.case.not-implemented', { label: CASE_TYPE_LABELS[type] ?? String(type) }),
    )
  }

  // ── 荷载样式引用 ──────────────────────────────────────────────────
  if (caseUsesPatternLoads(type)) {
    const loads = Array.isArray(draft?.loads) ? draft.loads : []
    const seenPatterns = new Set()
    for (let index = 0; index < loads.length; index += 1) {
      const row = loads[index] ?? {}
      const pattern = String(row.pattern ?? '').trim()
      if (pattern === '') {
        push(`loads[${index}].pattern`, t('workbench.case.load.pattern-missing', { index: index + 1 }))
      } else if (!patternNames.has(pattern)) {
        push(
          `loads[${index}].pattern`,
          t('workbench.case.load.pattern-unknown', { pattern: JSON.stringify(pattern) }),
        )
      } else if (seenPatterns.has(pattern)) {
        push(
          `loads[${index}].pattern`,
          t('workbench.case.load.pattern-duplicate', { pattern: JSON.stringify(pattern) }),
        )
      }
      seenPatterns.add(pattern)
      const factorText = String(row.factor ?? '').trim()
      const factor = numberFromText(factorText)
      if (factor === undefined) {
        push(
          `loads[${index}].factor`,
          t('workbench.case.load.factor', { index: index + 1 }),
        )
      } else if (factor === 0) {
        push(
          `loads[${index}].factor`,
          t('workbench.case.load.factor-zero', { index: index + 1 }),
        )
      }
    }
    if (loads.length === 0) {
      push(
        'loads',
        t('workbench.case.load.empty', { label: CASE_TYPE_LABELS[type] }),
      )
    }
  }

  // ── 初始条件 / 续算（ADR-0024 §3）────────────────────────────────
  const policy = continuationPolicy(type, params)
  if (draft?.initial === 'continue') {
    if (!policy.allowed) {
      push('continuesFrom', policy.reason)
    } else {
      const target = String(draft?.continuesFrom ?? '').trim()
      if (target === '') {
        push(
          'continuesFrom',
          t('workbench.case.initial.missing'),
        )
      } else if (target === name && name !== '') {
        push('continuesFrom', t('workbench.case.continue.self'))
      } else if (!known.has(target)) {
        push(
          'continuesFrom',
          t('workbench.case.continue.missing', {
            target: JSON.stringify(target),
            known:
              [...known.keys()].map((item) => JSON.stringify(item)).join(t('workbench.list-separator')) ||
              t('workbench.case.known-empty'),
          }),
        )
      } else {
        const predecessor = known.get(target)
        if (!isContinuationPredecessor(predecessor)) {
          push(
            'continuesFrom',
            t('workbench.case.continue.wrong-type', {
              target: JSON.stringify(target),
              type: CASE_TYPE_LABELS[predecessor?.type] ?? String(predecessor?.type),
            }),
          )
        } else if (type === 'time-history' && params.thMethod === 'modal') {
          const selfModal = String(params.modalCase ?? '').trim()
          const predecessorModal =
            predecessor?.type === 'time-history' &&
            typeof predecessor.spec?.modalCase === 'string'
              ? predecessor.spec.modalCase
              : undefined
          if (predecessor?.type !== 'time-history' || predecessor.spec?.method !== 'modal') {
            push(
              'continuesFrom',
              t('workbench.case.fna.predecessor', { target: JSON.stringify(target) }),
            )
          } else if (predecessorModal !== selfModal) {
            push(
              'continuesFrom',
              t('workbench.case.fna.modal-mismatch', {
                self: JSON.stringify(selfModal),
                predecessor: JSON.stringify(predecessorModal ?? ''),
              }),
            )
          }
        }
      }
    }
  }

  // ── 类型专属参数 ──────────────────────────────────────────────────
  switch (type) {
    case 'linear-static':
      break
    case 'nonlinear-static': {
      if (positiveIntegerFromText(params.numSteps) === undefined) {
        push('spec.numSteps', t('workbench.case.spec.num-steps'))
      }
      const tolerance = numberFromText(params.tolerance)
      if (tolerance === undefined || !(tolerance > 0)) {
        push('spec.tolerance', t('workbench.case.spec.tolerance'))
      }
      if (positiveIntegerFromText(params.maxIterations) === undefined) {
        push('spec.maxIterations', t('workbench.case.spec.max-iterations'))
      }
      // 非线性类型（P5.2b）：材料只与 standard / arc-length 组合，且只支持实体。
      if (params.nonlinearity === 'material') {
        const path = params.solution === undefined ? 'standard' : params.solution
        if (path !== 'standard' && path !== 'arc-length') {
          push(
            'spec.nonlinearity',
            t('workbench.case.spec.material-path', {
              solution: t(`workbench.case.solution.${String(path)}`),
            }),
          )
        }
        const members = Array.isArray(document?.members) ? document.members : []
        const nonSolid = members.filter(
          (member) => member?.kind === 'frame' || member?.kind === 'surface',
        )
        const solids = members.filter((member) => member?.kind === 'solid')
        if (nonSolid.length > 0) {
          push('spec.nonlinearity', t('workbench.case.spec.material-member-kind'))
        } else if (solids.length === 0) {
          push('spec.nonlinearity', t('workbench.case.spec.material-no-solid'))
        } else if (
          solids.some(
            (member) => Array.isArray(member?.joints) && member.joints.length !== 8,
          )
        ) {
          push('spec.nonlinearity', t('workbench.case.spec.material-tet4'))
        }
      }
      break
    }
    case 'modal': {
      const modes = positiveIntegerFromText(params.numModes)
      if (modes === undefined) {
        push('spec.numModes', t('workbench.case.spec.num-modes'))
      } else if (modes > MAX_MODAL_COUNT) {
        push('spec.numModes', t('workbench.case.spec.num-modes-max', { max: MAX_MODAL_COUNT }))
      }
      const toleranceText = String(params.modalTolerance ?? '').trim()
      if (toleranceText !== '') {
        const tolerance = numberFromText(toleranceText)
        if (tolerance === undefined || !(tolerance > 0)) {
          push('spec.tolerance', t('workbench.case.spec.modal-tolerance'))
        }
      }
      const maxIterText = String(params.modalMaxIter ?? '').trim()
      if (maxIterText !== '') {
        const maxIter = positiveIntegerFromText(maxIterText)
        if (maxIter === undefined || maxIter > MAX_MODAL_ITER) {
          push('spec.maxIter', t('workbench.case.spec.modal-max-iter', { max: MAX_MODAL_ITER }))
        }
      }
      const subspaceExtraText = String(params.modalSubspaceExtra ?? '').trim()
      if (subspaceExtraText !== '') {
        const extra = nonNegativeIntegerFromText(subspaceExtraText)
        if (extra === undefined || extra > MAX_MODAL_SUBSPACE_EXTRA) {
          push(
            'spec.subspaceExtra',
            t('workbench.case.spec.modal-subspace-extra', {
              max: MAX_MODAL_SUBSPACE_EXTRA,
            }),
          )
        }
      }
      validateMassSourceSelection(params, document, push)
      break
    }
    case 'buckling': {
      const modes = positiveIntegerFromText(params.numModes)
      if (modes === undefined) {
        push('spec.numModes', t('workbench.case.spec.buckling-modes'))
      } else if (modes > MAX_MODAL_COUNT) {
        push(
          'spec.numModes',
          t('workbench.case.spec.buckling-modes-max', { max: MAX_MODAL_COUNT }),
        )
      }
      const reference = String(params.referenceCase ?? '').trim()
      if (reference === '') {
        push('spec.referenceCase', t('workbench.case.spec.reference-required'))
      } else {
        const referenced = known.get(reference)
        if (referenced === undefined) {
          push(
            'spec.referenceCase',
            t('workbench.case.spec.reference-missing', {
              case: JSON.stringify(reference),
              known:
                [...known.keys()].map((item) => JSON.stringify(item)).join(t('workbench.list-separator')) ||
                t('workbench.case.known-empty'),
            }),
          )
        } else if (
          referenced.type !== 'linear-static' &&
          referenced.type !== 'nonlinear-static'
        ) {
          push(
            'spec.referenceCase',
            t('workbench.case.spec.reference-type', {
              case: JSON.stringify(reference),
              type: CASE_TYPE_LABELS[referenced.type] ?? String(referenced.type),
            }),
          )
        }
      }
      break
    }
    case 'time-history': {
      validateMassSourceSelection(params, document, push)
      const dt = numberFromText(params.dt)
      if (dt === undefined || !(dt > 0)) {
        push('spec.dt', t('workbench.case.spec.dt'))
      }
      if (positiveIntegerFromText(params.steps) === undefined) {
        push('spec.steps', t('workbench.case.spec.steps'))
      }
      if (params.thMethod === 'modal') {
        const modalCase = String(params.modalCase ?? '').trim()
        if (modalCase === '') {
          push('spec.modalCase', t('workbench.case.spec.modal-required'))
        } else {
          const referenced = known.get(modalCase)
          if (referenced === undefined) {
            push(
              'spec.modalCase',
              t('workbench.case.spec.modal-missing', { case: JSON.stringify(modalCase) }),
            )
          } else if (referenced.type !== 'modal') {
            push(
              'spec.modalCase',
              t('workbench.case.spec.modal-type', {
                case: JSON.stringify(modalCase),
                type: CASE_TYPE_LABELS[referenced.type] ?? String(referenced.type),
              }),
            )
          }
        }
      }
      // 旧版逐点定义（只读保留）：存在时不能用新式输入同时保存，否则同一批
      // 激励会被施加两次；「清除旧定义」把 `legacyCleared` 置 true 后才解锁新式输入。
      const legacyRows = Array.isArray(params.timeLoads) ? params.timeLoads : []
      const legacyGroundMotion =
        params.groundMotion !== null &&
        typeof params.groundMotion === 'object' &&
        params.groundMotion.enabled === true
      const legacyActive =
        params.legacyCleared !== true && (legacyRows.length > 0 || legacyGroundMotion)
      const newRows = Array.isArray(params.timeHistoryLoads) ? params.timeHistoryLoads : []
      const groundMotionFunctionEnabled =
        params.groundMotionFunction !== null &&
        typeof params.groundMotionFunction === 'object' &&
        params.groundMotionFunction.enabled === true

      // 新旧互斥排在行内错误**之前**：它才是"现在什么都存不了"的根因，
      // footer 只显示第一条时不应该先看到"第 1 行没选样式"。
      if (legacyActive && (newRows.length > 0 || groundMotionFunctionEnabled)) {
        push(
          'spec.timeHistoryLoads',
          t('workbench.case.input-mixed', {
            count: legacyRows.length,
            ground: legacyGroundMotion ? t('workbench.case.input-mixed.ground') : '',
          }),
        )
      }
      for (const error of timeHistoryLoadRowErrors(newRows, document)) {
        push(error.field, error.message)
      }
      for (const error of groundMotionFunctionErrors(params, document)) {
        push(error.field, error.message)
      }
      if (!legacyActive && newRows.length === 0 && !groundMotionFunctionEnabled) {
        // 新式输入全部为空、旧定义也不存在：没有激励就解不出时程响应。
        push('spec.timeHistoryLoads', t('workbench.case.th-loads.empty'))
      }
      break
    }
    case 'response-spectrum': {
      validateMassSourceSelection(params, document, push)
      const modalCase = String(params.modalCase ?? '').trim()
      if (modalCase === '') {
        push('spec.modalCase', t('workbench.case.spec.spectrum-modal-required'))
      } else {
        const referenced = known.get(modalCase)
        if (referenced === undefined) {
          push(
            'spec.modalCase',
            t('workbench.case.spec.modal-missing', { case: JSON.stringify(modalCase) }),
          )
        } else if (referenced.type !== 'modal') {
          push(
            'spec.modalCase',
              t('workbench.case.spec.spectrum-modal-type', {
                case: JSON.stringify(modalCase),
                type: CASE_TYPE_LABELS[referenced.type] ?? String(referenced.type),
              }),
          )
        }
      }
      const damping = numberFromText(params.damping)
      if (damping === undefined || damping < 0 || damping >= 1) {
        push('spec.damping', t('workbench.case.spec.damping'))
      }
      // 谱输入：新文档只接受命名谱引用（`spec.spectrumId`）。legacy 内联谱在
      // 打开路径已迁移成命名谱；仍没有 id 的工况必须先选一条谱才能保存——
      // 静默保留内联点列会让"这条工况用哪条谱"继续不可追踪。
      {
        const spectra = Array.isArray(document?.responseSpectra) ? document.responseSpectra : []
        const rawId = String(params.spectrumId ?? '').trim()
        const spectrumId = numberFromText(rawId)
        if (
          spectrumId === undefined ||
          !Number.isInteger(spectrumId) ||
          spectrumId <= 0
        ) {
          push(
            'spec.spectrumId',
            spectra.length === 0
              ? t('workbench.case.spec.spectrum-none-defined')
              : t('workbench.case.spec.spectrum-required'),
          )
        } else if (!spectra.some((entry) => entry?.id === spectrumId)) {
          push(
            'spec.spectrumId',
            t('workbench.case.spec.spectrum-not-found', {
              id: spectrumId,
              available: spectra.map((entry) => entry?.name).filter(Boolean).join('、') || '—',
            }),
          )
        }
      }
      break
    }
    case 'staged-construction': {
      // 结构化模式的问题逐条带 `spec.stages.<i>.<字段>`：对话框据此把红框打在
      // 具体阶段的具体控件上，footer 只显示第一条（与其它参数一致）。
      if (params.stagesMode !== 'json') {
        const checked = validateStageRows(document, params.stagesRows)
        for (const issue of checked.issues) push(issue.field, issue.message)
        break
      }
      const parsed = parseStages(params.stagesText, document)
      if (parsed.error !== undefined) push('spec.stagesText', parsed.error)
      break
    }
    default:
      // 未知 / 未实现类型：上面已报，这里不再重复。
      break
  }

  return errors
}

/* ───────────────────────────── 对话框 ───────────────────────────── */

/**
 * 表格波形编辑器（时间序列荷载与地面运动**共用**）。
 *
 * ## 为什么是"编辑行 + 粘贴 / 导入"两条入口
 *
 * 真实地震波是几千个点（Δt 0.01–0.02 s）。逐行敲不现实，所以主入口是粘贴
 * CSV / 导入文件；但首版 / 小表 / 修一两个点又必须能直接改。两条入口最后都落到
 * `rows`（`{ t, a }` 字符串数组），由 `time-series-table.js` 的同一套规则校验。
 *
 * ## 状态为什么放在 `rows` 上
 *
 * 表格内容属于**当前草稿的那一行荷载 / 当前地面运动**。切换波形时隐藏编辑器、
 * 切换工况时整个草稿被换掉——内容跟着 `rows` 走，就不会出现"上一工况的表格
 * 出现在下一工况里"的串数据。
 *
 * @param {Document} doc
 * @param {{
 *   prefix: string,            // 稳定 class 前缀（`case-th-table-0` / `case-gm-table`）
 *   rows: { t: string, a: string }[],
 *   dtText: () => string,      // 一列 CSV 生成 t 时用的 dt（读当前工况）
 *   onChange: (rows) => void,  // 增删行 / 粘贴 / 导入成功后替换整张表
 *   onEdit: () => void,        // 单格编辑后重新校验（不重建 DOM）
 * }} options
 */
export function createTableEditor(doc, options) {
  const { prefix, rows, dtText, onChange, onEdit } = options
  const kit = options.kit ?? createDialogKit(null, doc)
  const block = kit.element('div', `bio-form-table ${prefix}-editor`)
  const caption = kit.element('span', `bio-form-table-caption ${prefix}-caption`, t('workbench.case.table.caption'))
  const list = kit.element('div', `bio-form-table-rows ${prefix}-rows`)
  const rowNodes = []
  const addRowButton = kit.button({
    label: t('workbench.case.table.add-row'),
    className: `${prefix}-add`,
    onClick: () => onChange([...rows, { t: '', a: '' }]),
  })
  for (let index = 0; index < rows.length; index += 1) {
    const point = rows[index] ?? { t: '', a: '' }
    const rowNode = kit.element('div', `bio-form-table-row ${prefix}-row-${index}`)
    const badge = kit.element(
      'span',
      `bio-form-table-index ${prefix}-row-index-${index}`,
      t('workbench.case.table.row-index', { index: index + 1 }),
    )
    const timeInput = kit.number({
      className: `${prefix}-t-${index}`,
      value: point.t ?? '',
      placeholder: t('workbench.case.table.time-placeholder'),
    })
    const valueInput = kit.number({
      className: `${prefix}-a-${index}`,
      value: point.a ?? '',
      placeholder: t('workbench.case.table.value-placeholder'),
    })
    const update = (key, input) => {
      input.native.addEventListener('input', () => {
        rows[index] = { ...(rows[index] ?? { t: '', a: '' }), [key]: input.value }
        onEdit()
      })
    }
    update('t', timeInput)
    update('a', valueInput)
    const removeButton = kit.button({
      label: '×',
      className: `${prefix}-remove-${index}`,
      variant: 'danger',
      title: t('workbench.case.table.delete-row', { index: index + 1 }),
      onClick: () => onChange(rows.filter((_item, at) => at !== index)),
    })
    rowNode.append(badge, timeInput.element, valueInput.element, removeButton.element)
    rowNodes.push({ row: rowNode, t: timeInput, a: valueInput })
    list.append(rowNode)
  }
  if (rows.length === 0) {
    list.append(kit.note(`${prefix}-empty`, t('workbench.case.table.empty')))
  }

  const status = kit.element('span', `bio-form-table-status ${prefix}-status`, '')
  const message = kit.element('p', `bio-form-table-message ${prefix}-message`, '')

  const pasteArea = kit.textarea({
    className: `bio-form-table-paste ${prefix}-paste`,
    rows: 3,
    placeholder: t('workbench.case.table.paste-placeholder'),
  })
  const parseButton = kit.button({
    label: t('workbench.case.table.parse'),
    className: `${prefix}-parse`,
    onClick: () => {
      const parsed = parseTableCsv(pasteArea.value, dtText())
      if (parsed.error !== undefined) {
        showMessage(parsed.error.message)
        return
      }
      onChange(tableRowsFromPoints(parsed.points))
    },
  })
  const fileInput = doc.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = '.csv,.txt,text/csv,text/plain'
  fileInput.className = 'bio-form-file'
  fileInput.addEventListener('change', () => {
    void importFile()
  })
  const importHint = kit.note(`${prefix}-import-hint`, t('workbench.case.table.import-hint'))
  const importButton = kit.button({
    label: t('workbench.case.table.import'),
    className: `${prefix}-import`,
    onClick: () => fileInput.click?.(),
  })
  const importLabel = kit.element('label', `bio-form-table-import ${prefix}-import-label`)
  importLabel.append(importButton.element, fileInput)

  const messageText = { value: '' }
  function showMessage(text) {
    messageText.value = text
    message.textContent = text
    message.dataset.tone = text === '' ? 'info' : 'error'
  }

  async function importFile() {
    const file = fileInput.files?.[0]
    if (!file) return
    let text
    try {
      text = await file.text()
    } catch (error) {
      showMessage(
        t('workbench.case.table.import-unreadable', {
          name: file.name,
          error: messageOf(error),
        }),
      )
      fileInput.value = ''
      return
    }
    if (String(text ?? '').trim() === '') {
      showMessage(t('workbench.case.table.import-empty', { name: file.name }))
      fileInput.value = ''
      return
    }
    const parsed = parseTableCsv(text, dtText())
    fileInput.value = ''
    if (parsed.error !== undefined) {
      showMessage(parsed.error.message)
      return
    }
    onChange(tableRowsFromPoints(parsed.points))
  }

  const toolbar = kit.element('div', `bio-form-table-toolbar ${prefix}-toolbar`)
  toolbar.append(parseButton.element, importButton.element, fileInput)

  block.append(
    caption,
    list,
    addRowButton.element,
    pasteArea.element,
    toolbar,
    status,
    message,
    importHint,
  )

  /** 状态行：点数 / 上限；超限变红（保存已被校验拦住，这里只是提前告知）。 */
  function paintStatus() {
    const count = rows.length
    const over = count > MAX_TIME_SERIES_TABLE_POINTS
    status.textContent = t(
      over ? 'workbench.case.table.count-over' : 'workbench.case.table.count',
      { count, max: MAX_TIME_SERIES_TABLE_POINTS },
    )
    status.dataset.tone = over ? 'error' : 'info'
  }

  /**
   * 每次 `refresh()` 调用：更新点数，并把第一处问题落到对应格子上。
   *
   * `showMessage` 只在 user 显式粘贴 / 导入失败时用；逐格输入时错误来自统一校验，
   * 这里重算一次 `tablePointsFromRows`（纯函数，成本与行数线性）拿到 `row` 下标。
   */
  function repaint() {
    paintStatus()
    for (const node of rowNodes) {
      node.t.setInvalid(false)
      node.a.setInvalid(false)
      node.row.dataset.invalid = 'false'
    }
    const parsed = tablePointsFromRows(rows)
    if (parsed.error !== undefined) {
      showMessage(parsed.error.message)
      const target = rowNodes[parsed.error.row]
      if (target !== undefined && target !== null) {
        target.t.setInvalid(true)
        target.a.setInvalid(true)
        target.row.dataset.invalid = 'true'
      }
      return
    }
    if (messageText.value !== '') {
      // 已经修好了：清掉之前粘贴 / 导入留下的报错，而不是让用户以为还错着。
      showMessage('')
    }
  }

  paintStatus()
  return { block, repaint, showMessage }
}

/**
 * 打开「工况」对话框。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`；`notify` / `setStatus` 可选）
 * @param {{
 *   source?: object,
 *   case?: object,                 // 编辑既有工况（按 name 定位）
 *   defaultType?: string,          // 新建时的默认类型
 *   defaultName?: string,          // 新建时的预填名称
 *   selectedMemberIds?: number[],  // 结构化阶段「从当前选择加入激活」的快照
 *   onSaved?: (name: string) => void,
 * }} [options]
 */
export function openCaseDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error(t('workbench.case.dialog.no-facade'))
  }
  const source = resolveSource(api, options)
  if (
    source === undefined ||
    typeof source.document !== 'function' ||
    typeof source.saveCase !== 'function'
  ) {
    api.notify?.(
      t('workbench.case.dialog.no-source'),
      'error',
    )
    return undefined
  }
  let currentDocument = source.document()
  const existing = options.case
  let draft =
    existing === undefined || existing === null
      ? newCaseDraft(currentDocument, {
          ...(typeof options.defaultName === 'string' ? { name: options.defaultName } : {}),
          ...(typeof options.defaultType === 'string' ? { type: options.defaultType } : {}),
        })
      : draftFromCase(existing)
  let editingName = typeof existing?.name === 'string' ? existing.name : undefined
  let saving = false
  let dirty = false
  let cleanSnapshot = null
  let closed = false
  let disposeDocumentChanged = () => {}
  let stopDeleteLock = () => {}
  let stopApplyLock = () => {}
  let stopOkLock = () => {}

  const confirmDiscard = () => {
    if (!dirty || closed) return true
    const confirm = resolveConfirm(api, options.confirm)
    if (confirm === undefined) return true
    return Promise.resolve(confirm(t('workbench.case.dialog.discard'))).then((ok) => ok === true)
  }

  // P325：优先平台统一对话框壳（标题/说明/正文/页脚/错误条/尺寸/关闭/焦点）；
  // 单测替身只实现 openDialog 时退回它，两者句柄成员同形。
  const handle = openWorkbenchDialog(api, {
    id: CASE_DIALOG_ID,
    title: t('workbench.case.dialog.title'),
    size: 'wide',
    // 定义对话框统一固定高度；阶段表单和左列表各自滚动，窗口不随内容伸缩。
    height: DEFINITION_DIALOG_HEIGHT,
    onBeforeClose: () => confirmDiscard(),
    onClose: () => {
      stopDeleteLock()
      stopApplyLock()
      stopOkLock()
      closed = true
      disposeDocumentChanged()
      disposeDocumentChanged = () => {}
    },
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  ensureCaseDialogStyles()
  // 两栏：左=文档里**现有工况列表**（验收要求"打开对话框就看到工况列表"），
  // 右=编辑表单。列表点击即载入该工况，新建走列表标题旁的「+ 新建」。
  const kit = createDialogKit(api, doc)
  const addClass = (element, className) => {
    if (className === undefined || className === '') return
    const current = new Set(String(element.className ?? '').split(/\s+/).filter(Boolean))
    for (const token of String(className).split(/\s+/).filter(Boolean)) current.add(token)
    element.className = [...current].join(' ')
  }
  const removeClass = (element, className) => {
    const remove = new Set(String(className).split(/\s+/).filter(Boolean))
    element.className = String(element.className ?? '')
      .split(/\s+/)
      .filter((token) => token !== '' && !remove.has(token))
      .join(' ')
  }

  // 两栏：左=文档里**现有工况列表**（验收要求"打开对话框就看到工况列表"），
  // 右=编辑表单。列表点击即载入该工况，新建走列表标题旁的「+ 新建」。
  const layout = kit.element('div', 'bio-dialog-split case-dialog-layout')
  const newCaseButton = kit.button({
    label: t('workbench.case.dialog.new'),
    className: 'case-list-new',
    onClick: () => {
      const decision = confirmDiscard()
      if (decision === true) {
        startNewCase()
        return
      }
      void decision.then((ok) => {
        if (ok) startNewCase()
      })
    },
  })
  const listPane = kit.dialogListPane({
    title: '',
    actions: [newCaseButton.element],
    className: 'case-list-pane',
    listClassName: 'case-list',
    emptyClassName: 'case-list-empty',
  })
  const root = kit.element('div', 'bio-dialog-form bio-dialog-form--scroll case-dialog-root')

  /* ── 名称 / 类型 ─────────────────────────────────────────────── */
  const nameInput = kit.text({ className: 'case-name', value: draft.name })
  const typeSelect = kit.select({
    className: 'case-type',
    options: CASE_TYPE_OPTIONS,
    value: draft.type,
  })
  const nameField = kit.field({ label: t('workbench.name'), control: nameInput, className: 'case-name-field' })
  const typeField = kit.field({ label: t('workbench.type'), control: typeSelect, className: 'case-type-field' })
  root.append(nameField.element, typeField.element)

  /* ── 荷载样式引用 ────────────────────────────────────────────── */
  const loadsSection = kit.section({
    title: t('workbench.tree.patterns'),
    className: 'case-loads-section',
    density: 'compact',
  })
  const loadsHeader = kit.element('div', 'bio-form-toolbar case-loads-header')
  const selectAllLoadsButton = kit.button({
    label: t('workbench.run-cases.select-all'),
    className: 'case-load-select-all',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      const selectedNames = new Set(
        draft.loads.map((row) => String(row?.pattern ?? '').trim()),
      )
      const additions = [...patternNamesOf(currentDocument)]
        .filter((name) => !selectedNames.has(name))
        .map((pattern) => ({ pattern, factor: '1' }))
      if (additions.length === 0) return
      draft.loads = [...draft.loads, ...additions]
      renderLoads()
      refresh()
    },
  })
  const clearLoadsButton = kit.button({
    label: t('workbench.run-cases.clear'),
    className: 'case-load-clear',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      if (draft.loads.length === 0) return
      draft.loads = []
      renderLoads()
      refresh()
    },
  })
  const loadsCount = kit.element('span', 'case-load-count')
  loadsHeader.append(loadsCount, selectAllLoadsButton.element, clearLoadsButton.element)
  const loadsHost = kit.element('div', 'bio-form-block case-loads')
  // Section 原语先渲染标题行再渲染 body；把批量操作挂在标题行里，才能与
  // 「样式」同一行靠右，而不是单独占一整行。
  const loadsSectionHead = Array.from(loadsSection.element.children).find((child) =>
    String(child.className ?? '').split(/\s+/).includes('bio-ui-section-head'),
  )
  if (loadsSectionHead === undefined) loadsSection.body.append(loadsHeader)
  else loadsSectionHead.append(loadsHeader)
  loadsSection.body.append(loadsHost)

  /* ── 初始条件 ────────────────────────────────────────────────── */
  const initialSection = kit.section({
    title: t('workbench.case.dialog.initial-title'),
    className: 'case-initial-section',
    density: 'compact',
  })
  const radio = (className, groupName, labelText, value) => {
    const wrapper = kit.element('label', `bio-form-radio ${className}`)
    const input = kit.element('input', `bio-form-radio-input ${className}-input`)
    input.type = 'radio'
    input.name = groupName
    input.value = value
    wrapper.append(input, kit.element('span', `${className}-label`, labelText))
    return { wrapper, input }
  }
  const zero = radio(
    'case-initial-zero',
    'case-initial',
    t('workbench.case.dialog.initial-zero'),
    'zero',
  )
  const continuation = radio(
    'case-initial-continue',
    'case-initial',
    t('workbench.case.dialog.initial-continue'),
    'continue',
  )
  zero.input.checked = draft.initial !== 'continue'
  continuation.input.checked = draft.initial === 'continue'
  const continueSelect = kit.select({ className: 'case-continues-from' })
  const initialHint = kit.note('case-initial-hint', '')
  const initialRow = kit.element('div', 'bio-form-radio-row case-initial-row')
  initialRow.append(zero.wrapper, continuation.wrapper, continueSelect.element)
  initialSection.body.append(initialRow, initialHint)
  root.append(initialSection.element)

  /* ── 类型参数 ────────────────────────────────────────────────── */
  const paramsSection = kit.section({
    title: t('workbench.case.dialog.params-title'),
    className: 'case-params-section',
    density: 'compact',
  })
  const paramsGrid = kit.formGrid({
    columns: 2,
    density: 'compact',
    labelWidth: 88,
    className: 'case-params',
  })
  const paramsHost = paramsGrid.element
  const paramsNote = kit.note('case-params-note', '')
  const datalistHost = kit.element('div', 'case-datalists')
  paramsSection.body.append(paramsHost, paramsNote, datalistHost)
  root.append(paramsSection.element)
  // 样式叠加只对静力工况有意义，且放在表单最后，避免打断类型参数与初始条件。
  // 模态 / 反应谱 / 屈曲 / 施工阶段 / 时程都不使用这层输入（时程有专用表）。
  root.append(loadsSection.element)

  const errorLine = kit.status({ text: '', tone: 'error', className: 'case-error' })
  errorLine.element.hidden = true
  root.append(errorLine.element)
  layout.append(listPane.element, root)
  handle.body.append(layout)

  /* ── footer ─────────────────────────────────────────────────── */
  const footerError = kit.element('span', 'bio-dialog-footer-error case-footer-error')
  footerError.hidden = true
  const footerActions = kit.element('div', 'bio-dialog-footer-actions')
  const deleteButton = kit.button({
    label: t('workbench.case.dialog.delete'),
    className: 'case-delete',
    variant: 'danger',
    onClick: () => {
      void removeCase()
    },
  })
  const cancelButton = kit.button({
    label: t('dialog.cancel'),
    className: 'case-cancel',
    onClick: () => handle.close(),
  })
  const applyButton = kit.button({
    label: t('dialog.apply'),
    className: 'case-apply',
    onClick: () => {
      void save(false)
    },
  })
  const okButton = kit.button({
    label: t('dialog.ok'),
    className: 'case-ok',
    variant: 'primary',
    onClick: () => {
      void save(true)
    },
  })
  // 锁定 / 求解中只禁用写文档的按钮；列表浏览、类型参数与字段仍可查看。
  stopDeleteLock = bindLockedButton(deleteButton, options.store).stop
  stopApplyLock = bindLockedButton(applyButton, options.store).stop
  stopOkLock = bindLockedButton(okButton, options.store).stop
  footerActions.append(
    deleteButton.element,
    cancelButton.element,
    applyButton.element,
    okButton.element,
  )
  handle.footer.append(footerError, footerActions)

  /** 出错控件登记：field → 控件包装，供 `setInvalid` 标红。 */
  const invalidTargets = new Map()
  const clearInvalidByPrefix = (prefix) => {
    for (const key of [...invalidTargets.keys()]) {
      if (key.startsWith(prefix)) invalidTargets.delete(key)
    }
  }
  const bindInvalid = (field, control) => {
    if (field === undefined || typeof field !== 'string') return control
    const list = invalidTargets.get(field) ?? []
    list.push(control)
    invalidTargets.set(field, list)
    return control
  }

  /** 当前类型参数字段名 → 控件（每次重建参数面板时更新）。 */
  let paramControls = {}
  /** 施工阶段输入旁的「可用显式编组」清单（只在 staged 类型下存在）。 */
  let stageGroupsNote = null
  /**
   * 时程荷载行 → `{ root, error }`（每次重建参数面板时更新）。
   *
   * 行内错误在 `refresh()` 里按 `spec.timeHistoryLoads.<i>.<字段>` 落到对应行：
   * "非法行就地标红并说明"不能只靠 footer 的第一条消息。
   */
  let timeLoadRowNodes = []
  /**
   * 表格编辑器（时间序列荷载 / 地面运动）的 repaint 句柄。
   *
   * 表格内容不是 `paramControls` 里的单值控件：它挂在草稿行的 `points` 上。
   * `refresh()` 逐个调用 `repaint()` 更新"点数 / 上限"和第一处非法格子，
   * 这样逐格输入也能即时反馈，而不必每次按键都重建整块参数面板。
   */
  let tableEditors = []

  /**
   * 结构化阶段编辑器的控件登记：`spec.stages.<i>.<字段>` → 控件节点数组。
   *
   * 校验问题带完整字段路径（`stage-editor.js`），这里按路径把红框打回**具体
   * 阶段的具体控件**——不能让用户在一个有 10 个阶段的表单里自己找"哪一项坏了"。
   */
  let stageFieldNodes = new Map()
  /** 阶段卡片里的问题清单容器（每次重画阶段区时重建）。 */
  let stageIssueHosts = []
  /** 阶段卡片底部的「活动集预览」容器（每次重画阶段区时重建）。 */
  let stagePreviewHosts = []

  /** 从当前选择「加入本阶段激活」用的构件 id（打开对话框时的快照）。 */
  const selectedMemberIds = Array.isArray(options.selectedMemberIds)
    ? [
        ...new Set(
          options.selectedMemberIds.filter((id) => Number.isInteger(id) && id > 0),
        ),
      ]
    : []

  /** 模式切换失败时留在 JSON 模式的原因（重画后仍要看得见）。 */
  let stageModeError = ''

  /** 从控件里读回草稿（参数部分读已渲染的输入框）。 */
  function readDraft() {
    const params = { ...draft.params }
    for (const [key, control] of Object.entries(paramControls)) {
      if (control !== null && control !== undefined) params[key] = control.value
    }
    return {
      ...draft,
      name: nameInput.value,
      type: typeSelect.value,
      initial: continuation.input.checked ? 'continue' : 'zero',
      // 下拉还没建选项时 `value` 是 `undefined`：这里折成草稿原值（或 ''），
      // 否则 `renderContinueOptions` 会把 `undefined` 当成一个"悬空工况名"。
      continuesFrom:
        typeof continueSelect.value === 'string'
          ? continueSelect.value
          : (draft.continuesFrom ?? ''),
      params,
    }
  }

  /** 当前高亮的工况名（列表选中；新工况为 `null`）。 */
  let selectedName = editingName ?? null

  /** 把一条既有工况载入表单（点列表项）。 */
  function loadCaseIntoForm(loadCase) {
    cleanSnapshot = null
    draft = draftFromCase(loadCase)
    editingName = typeof loadCase?.name === 'string' ? loadCase.name : undefined
    selectedName = editingName ?? null
    nameInput.setValue(draft.name)
    typeSelect.setValue(draft.type)
    zero.input.checked = draft.initial !== 'continue'
    continuation.input.checked = draft.initial === 'continue'
    renderList()
    renderLoads()
    renderParams()
    refresh()
    cleanSnapshot = JSON.stringify(draft)
    dirty = false
  }

  /** 清空成"新建"状态（列表标题旁的「+ 新建」）。 */
  function startNewCase() {
    cleanSnapshot = null
    draft = newCaseDraft(currentDocument, {
      ...(typeof options.defaultName === 'string' ? { name: options.defaultName } : {}),
      ...(typeof options.defaultType === 'string' ? { type: options.defaultType } : {}),
    })
    editingName = undefined
    selectedName = null
    nameInput.setValue(draft.name)
    typeSelect.setValue(draft.type)
    zero.input.checked = true
    continuation.input.checked = false
    renderList()
    renderLoads()
    renderParams()
    refresh()
    cleanSnapshot = JSON.stringify(draft)
    dirty = false
  }

  /**
   * 重建左侧「现有工况」列表。
   *
   * 列表只呈现**名字 + 类型**：用户要在这里认出"文档里现在有哪些工况"，
   * 参数在右侧表单里看。悬空条目（坏文档）不跳过——标题里写明名字缺失。
   */
  function renderList() {
    const cases = Array.isArray(currentDocument?.loadCases) ? currentDocument.loadCases : []
    listPane.setTitle(t('workbench.case.dialog.list-title', { count: cases.length }))
    listPane.setEmpty(t('workbench.case.dialog.list-empty'))
    if (cases.length === 0) {
      listPane.setItems([])
      return
    }
    const items = []
    for (const [index, loadCase] of cases.entries()) {
      const name =
        typeof loadCase?.name === 'string'
          ? loadCase.name
          : t('workbench.case.dialog.unnamed-row', { index: index + 1 })
      const typeLabel =
        CASE_TYPE_LABELS[loadCase?.type] ?? String(loadCase?.type ?? t('workbench.case.type.unknown'))
      const row = kit.button({
        label: name,
        className: 'case-list-item bio-dialog-list-item',
        variant: 'ghost',
        onClick: () => {
          const decision = confirmDiscard()
          if (decision === true) {
            loadCaseIntoForm(loadCase)
            return
          }
          void decision.then((ok) => {
            if (ok) loadCaseIntoForm(loadCase)
          })
        },
      })
      row.element.dataset.caseName = name
      if (name === selectedName) addClass(row.element, 'is-active')
      const typeNode = kit.element('span', 'bio-dialog-list-item-type case-list-item-type', typeLabel)
      row.element.append(typeNode)
      items.push(row.element)
    }
    listPane.setItems(items)
  }

  /** 重建样式清单：勾选即参与本工况，系数只对已勾选样式生效。 */
  function renderLoads() {
    clearInvalidByPrefix('loads[')
    loadsHost.replaceChildren()
    const patterns = []
    const seenPatterns = new Set()
    for (const pattern of Array.isArray(currentDocument?.patterns) ? currentDocument.patterns : []) {
      if (
        pattern === null ||
        typeof pattern !== 'object' ||
        typeof pattern.name !== 'string' ||
        pattern.name.trim() === '' ||
        seenPatterns.has(pattern.name)
      ) {
        continue
      }
      seenPatterns.add(pattern.name)
      patterns.push(pattern)
    }
    const patternByName = new Map(patterns.map((pattern) => [pattern.name, pattern]))
    const draftIndicesByName = new Map()
    for (let index = 0; index < draft.loads.length; index += 1) {
      const name = String(draft.loads[index]?.pattern ?? '').trim()
      const indices = draftIndicesByName.get(name) ?? []
      indices.push(index)
      draftIndicesByName.set(name, indices)
    }
    const rows = []
    const kindLabelOf = (kind) =>
      LOAD_CASE_KIND_OPTIONS.find((option) => option.value === kind)?.label ??
      String(kind ?? '?')
    for (const pattern of patterns) {
      const indices = draftIndicesByName.get(pattern.name) ?? []
      if (indices.length === 0) {
        rows.push({
          pattern: pattern.name,
          name: pattern.name,
          kind: kindLabelOf(pattern.kind),
          selected: false,
          index: null,
          factor: '',
        })
      } else {
        for (const index of indices) {
          rows.push({
            pattern: pattern.name,
            name: pattern.name,
            kind: kindLabelOf(pattern.kind),
            selected: true,
            index,
            factor: String(draft.loads[index]?.factor ?? '1'),
          })
        }
      }
      draftIndicesByName.delete(pattern.name)
    }
    // 悬空 / 空引用不静默丢弃：保留为已勾选但标红的行，用户可以取消勾选以移除。
    for (const [pattern, indices] of draftIndicesByName) {
      for (const index of indices) {
        rows.push({
          pattern,
          name: pattern === '' ? t('workbench.case.load.unselected-pattern') : pattern,
          kind: t('workbench.not-in-document'),
          selected: true,
          index,
          factor: String(draft.loads[index]?.factor ?? '1'),
        })
      }
    }

    loadsCount.textContent = t('workbench.case.load.selected-count', {
      selected: rows.filter((row) => row.selected).length,
      total: rows.length,
    })
    selectAllLoadsButton.setDisabled(patterns.length === 0)
    clearLoadsButton.setDisabled(draft.loads.length === 0)
    if (rows.length === 0) {
      loadsHost.append(kit.note('case-load-empty', t('workbench.case.load.no-patterns')))
      return
    }

    const scroll = kit.element('div', 'case-loads-scroll')
    const table = kit.element('table', 'case-load-table')
    const head = kit.element('thead')
    const headRow = kit.element('tr')
    for (const [label, className] of [
      ['', 'case-load-cell-check'],
      [t('workbench.pattern'), 'case-load-cell-name'],
      [t('workbench.type'), 'case-load-cell-kind'],
      [t('workbench.case.load.column.factor'), 'case-load-cell-factor'],
    ]) {
      headRow.append(kit.element('th', className, label))
    }
    head.append(headRow)
    table.append(head)
    const body = kit.element('tbody')
    for (const entry of rows) {
      const missing = entry.index !== null && !patternByName.has(entry.pattern)
      const rowNode = kit.element(
        'tr',
        `case-load-row${entry.index === null ? '' : ` case-load-row-${entry.index}`}${
          missing ? ' case-load-row--missing' : ''
        }`,
      )
      rowNode.dataset.pattern = entry.pattern
      const checkCell = kit.element('td', 'case-load-cell-check')
      const box = kit.checkbox({
        checked: entry.selected,
        className: `case-load-checkbox${
          entry.index === null ? '' : ` case-load-checkbox-${entry.index}`
        }`,
        onChange: (checked) => {
          if (checked === true) {
            if (entry.index === null) {
              draft.loads = [...draft.loads, { pattern: entry.pattern, factor: '1' }]
            }
          } else if (entry.index !== null) {
            draft.loads = draft.loads.filter((_item, at) => at !== entry.index)
          }
          renderLoads()
          refresh()
        },
      })
      box.native.dataset.patternName = entry.pattern
      box.native.dataset.loadIndex = entry.index === null ? '' : String(entry.index)
      box.native.setAttribute(
        'aria-label',
        t('workbench.case.load.include', { pattern: entry.name }),
      )
      checkCell.append(box.element)

      const nameCell = kit.element('td', 'case-load-cell-name', entry.name)
      nameCell.title = entry.name
      const kindCell = kit.element('td', 'case-load-cell-kind', entry.kind)
      const factorCell = kit.element('td', 'case-load-cell-factor')
      const factorInput = kit.number({
        className: `case-load-factor${
          entry.index === null ? '' : ` case-load-factor-${entry.index}`
        }`,
        value: entry.factor,
        placeholder: '1',
      })
      factorInput.native.setAttribute(
        'aria-label',
        t('workbench.case.load.factor-for', { pattern: entry.name }),
      )
      factorInput.setDisabled(entry.index === null)
      if (entry.index !== null) {
        const index = entry.index
        bindInvalid(`loads[${index}].factor`, factorInput)
        factorInput.native.addEventListener('input', () => {
          draft.loads[index] = { ...draft.loads[index], factor: factorInput.value }
          refresh()
        })
      }
      factorCell.append(factorInput.element)
      rowNode.append(checkCell, nameCell, kindCell, factorCell)
      body.append(rowNode)
    }
    table.append(body)
    scroll.append(table)
    loadsHost.append(scroll)
  }

  /** 重建「继续自」下拉：只列**文档里已存在的工况**，并排除自己。 */
  function renderContinueOptions(currentValue) {
    const current = typeof currentValue === 'string' ? currentValue : ''
    const selfName = nameInput.value.trim()
    const known = casesByName(currentDocument)
    const choices = [{ value: '', label: t('workbench.case.dialog.choose-predecessor') }]
    for (const [name, loadCase] of known) {
      if (name === selfName) continue
      const suffix = `（${CASE_TYPE_LABELS[loadCase?.type] ?? String(loadCase?.type)}）`
      choices.push({ value: name, label: `${name}${suffix}` })
    }
    // 当前值不在列表里（文档被外部改过 / 名称刚改）→ 保留一个「不在文档中」选项：
    // 静默清空会让用户以为"从来没选过"，而校验又会报"请选择前置工况"。
    if (current !== '' && !choices.some((choice) => choice.value === current)) {
      choices.push({ value: current, label: `${current}${t('workbench.not-in-document')}` })
    }
    continueSelect.setOptions(choices, current)
  }

  /** `datalist` 候选：只列给定类型的工况（参考工况 / 模态工况的合法来源）。 */
  function caseSuggestions(types) {
    return [...casesByName(currentDocument).values()]
      .filter((loadCase) => types.includes(loadCase?.type))
      .map((loadCase) => loadCase.name)
  }

  /** 重建类型参数。 */
  function renderParams() {
    clearInvalidByPrefix('spec.')
    paramsHost.replaceChildren()
    paramControls = {}
    stageGroupsNote = null
    tableEditors = []
    const type = draft.type
    const add = (element) => paramsHost.append(element)
    const paramKey = (field) => field.replace(/^spec\./, '')
    const classNameOf = (field) => `case-param-${field.replace(/[^a-z0-9]+/gi, '-')}`

    const addNumber = (field, label, value, unit, paramKeyOverride) => {
      const key = paramKeyOverride ?? paramKey(field)
      const input = kit.number({ className: classNameOf(field), value })
      bindInvalid(field, input)
      input.native.addEventListener('input', () => {
        draft.params[key] = input.value
        refresh()
      })
      paramControls[key] = input
      const row = kit.field({ label, row: true, control: input, unit, className: 'case-param-row' })
      add(row.element)
      return input
    }
    const addSelect = (field, label, choices, value, afterChange) => {
      const control = kit.select({ className: classNameOf(field), options: choices, value })
      control.native.addEventListener('change', () => {
        draft.params[paramKey(field)] = control.value
        // 有些参数决定**别的字段存不存在**（例如时程积分方法决定要不要「模态工况」）：
        // 这种切换必须重建参数面板，否则用户永远看不到新出现的输入框。
        if (typeof afterChange === 'function') {
          renderParams()
          refresh()
          return
        }
        refresh()
      })
      paramControls[paramKey(field)] = control
      const row = kit.field({ label, row: true, control, className: 'case-param-row' })
      add(row.element)
      return control
    }
    const addText = (field, label, value, placeholder) => {
      const input = kit.text({ className: classNameOf(field), value })
      if (placeholder !== undefined) input.native.placeholder = placeholder
      bindInvalid(field, input)
      input.native.addEventListener('input', () => {
        draft.params[paramKey(field)] = input.value
        refresh()
      })
      paramControls[paramKey(field)] = input
      const row = kit.field({ label, row: true, control: input, className: 'case-param-row' })
      add(row.element)
      return input
    }
    /**
     * 质量源下拉：默认（材料密度）+ 已定义源 + 旧文档的 legacy 值。
     *
     * 为什么不能只列命名源：旧文档的 `spec.massSource` 必须能**原样看到并保留**，
     * 否则打开旧文档改个阶数就会把 legacy 值悄悄换成默认。旧语义在下拉里显式
     * 标注"= 材料密度"，避免用户以为它像命名源一样改变质量矩阵。
     */
    const addMassSourceSelect = (field, params) => {
      const sources = Array.isArray(currentDocument?.massSources)
        ? currentDocument.massSources
        : []
      const legacy = params.legacyMassSource
      const hasLegacy = legacy === 'dead' || legacy === 'dead+live'
      const choices = [
        { value: '', get label() { return t('workbench.case.mass.default') } },
        ...sources.map((source) => ({
          value: String(source.name),
          label: String(source.name),
        })),
      ]
      if (hasLegacy) {
        choices.push({
          value: `legacy:${legacy}`,
          get label() {
            return t('workbench.case.mass.legacy', { value: String(legacy) })
          },
        })
      }
      const current =
        params.massSourceName !== undefined && String(params.massSourceName) !== ''
          ? String(params.massSourceName)
          : hasLegacy
            ? `legacy:${legacy}`
            : ''
      const control = kit.select({ className: classNameOf(field), options: choices, value: current })
      bindInvalid(field, control)
      control.native.addEventListener('change', () => {
        const value = control.value
        if (value.startsWith('legacy:')) {
          draft.params.legacyMassSource = value.slice('legacy:'.length)
          draft.params.massSourceName = ''
        } else {
          draft.params.legacyMassSource = ''
          draft.params.massSourceName = value
        }
        refresh()
      })
      // 不登记到 paramControls：readDraft 会用 control.value 覆盖草稿，而这里的
      // 值是 'legacy:dead' 这类**界面编码**，不是文档字段。选择时已直接写草稿。
      const row = kit.field({
        label: t('workbench.case.mass.source'),
        row: true,
        control,
        className: 'case-param-row',
      })
      add(row.element)
      return control
    }
    const addDatalistText = (field, label, value, names) => {
      const list = doc.createElement('datalist')
      list.className = `case-datalist-${paramKey(field)}`
      list.id = `${CASE_DIALOG_ID}-${paramKey(field)}`
      for (const name of names) {
        const option = doc.createElement('option')
        option.value = name
        list.append(option)
      }
      datalistHost.append(list)
      const input = kit.text({ className: classNameOf(field), value })
      input.native.setAttribute('list', list.id)
      input.native.placeholder =
        names.length === 0
          ? t('workbench.case.dialog.no-cases')
          : t('workbench.case.dialog.case-name-placeholder')
      bindInvalid(field, input)
      input.native.addEventListener('input', () => {
        draft.params[paramKey(field)] = input.value
        refresh()
      })
      paramControls[paramKey(field)] = input
      const row = kit.field({ label, row: true, control: input, className: 'case-param-row' })
      add(row.element)
      return input
    }
    const addTextArea = (field, label, value, rows, placeholder) => {
      const area = kit.textarea({
        className: `case-param-block-${paramKey(field)} ${classNameOf(field)}`,
        value,
        rows,
        placeholder,
      })
      bindInvalid(field, area)
      area.native.addEventListener('input', () => {
        draft.params[paramKey(field)] = area.value
        refresh()
      })
      paramControls[paramKey(field)] = area
      const block = kit.field({
        label,
        control: area,
        className: `case-param-block case-param-block-${paramKey(field)}`,
      })
      add(block.element)
      return area
    }

    /** 文档里可选的荷载样式（时程荷载只支持节点荷载样式，但下拉仍列出全部由校验说明）。 */
    const patternChoices = () => {
      const patterns = Array.isArray(currentDocument?.patterns) ? currentDocument.patterns : []
      return patterns
        .filter((pattern) => pattern !== null && typeof pattern === 'object')
        .map((pattern) => ({
          value: String(pattern.name ?? ''),
          label: `${String(pattern.name ?? '')} · ${String(pattern.kind ?? '?')}`,
        }))
        .filter((choice) => choice.value !== '')
    }

    /** 文档里可选的时程函数。 */
    const timeFunctionChoices = () => {
      const functions = Array.isArray(currentDocument?.timeFunctions)
        ? currentDocument.timeFunctions
        : []
      return functions
        .filter((timeFunction) => timeFunction !== null && typeof timeFunction === 'object')
        .map((timeFunction) => ({
          value: String(timeFunction.name ?? ''),
          label: `${String(timeFunction.name ?? '')} · ${String(timeFunction.kind ?? '?')}`,
        }))
        .filter((choice) => choice.value !== '')
    }

    /**
     * 旧版逐点定义：只读提示 + 「清除旧定义」。
     *
     * 旧字段仍可求解（兼容保留），所以这里不删除任何东西；只有当用户明确点击
     * 清除、确认、再保存之后，`spec.loads` / `spec.groundMotion` 才会真正消失。
     */
    const addLegacyTimeHistoryNotice = () => {
      const legacyRows = Array.isArray(draft.params.timeLoads) ? draft.params.timeLoads : []
      const legacyGroundMotion =
        draft.params.groundMotion !== null &&
        typeof draft.params.groundMotion === 'object' &&
        draft.params.groundMotion.enabled === true
      if (legacyRows.length === 0 && !legacyGroundMotion) return
      const block = kit.card({ className: 'case-param-block case-legacy-th' })
      const title = kit.element(
        'span',
        'case-legacy-title',
        t('workbench.case.legacy.title', { count: legacyRows.length }) +
          (legacyGroundMotion ? ` · ${t('workbench.case.legacy.ground-motion')}` : ''),
      )
      block.body.append(title)
      if (draft.params.legacyCleared === true) {
        block.body.append(
          kit.note('case-legacy-cleared', t('workbench.case.legacy.cleared'), 'muted'),
        )
      } else {
        block.body.append(kit.note('case-legacy-note', t('workbench.case.legacy.note'), 'muted'))
        const clearButton = kit.button({
          label: t('workbench.case.legacy.clear'),
          className: 'case-legacy-clear',
          onClick: () => {
            // P155：确认走宿主统一消息对话框（api.ui.confirm），不再用浏览器原生。
            void (async () => {
              const confirmFn = resolveConfirm(api, options.confirm)
              if (
                confirmFn !== undefined &&
                (await confirmFn(t('workbench.case.legacy.clear-confirm'), {
                  title: t('workbench.auto.22345c8d20'),
                  detail: t('workbench.auto.a0b7bbec57'),
                  confirmLabel: t('workbench.auto.8ac284da9f'),
                  tone: 'danger',
                })) !== true
              ) {
                return
              }
              draft.params.legacyCleared = true
              renderParams()
              refresh()
            })()
          },
        })
        block.body.append(clearButton.element)
      }
      add(block.element)
    }

    /**
     * 「时程荷载」表：荷载样式 + 时程函数 + 系数（SAP2000 风格）。
     *
     * 不再逐点填施加点 / 方向 / 波形：样式里的 NodalLoad 已经定义了每个结点的
     * 分量，函数只提供波形，系数整体缩放。同一结点 / 自由度被多行命中时由内核
     * 叠加。
     */
    const addTimeLoadEditor = () => {
      const block = kit.card({
        title: t('workbench.case.th-load.caption'),
        className: 'case-param-block case-param-block-timeHistoryLoads',
      })
      block.body.append(kit.note('case-th-hint', t('workbench.case.th-load.hint'), 'muted'))

      const rows = Array.isArray(draft.params.timeHistoryLoads)
        ? draft.params.timeHistoryLoads
        : []
      timeLoadRowNodes = []
      const patterns = patternChoices()
      const functions = timeFunctionChoices()
      const patternValues = new Set(patterns.map((choice) => choice.value))
      const functionValues = new Set(functions.map((choice) => choice.value))

      if (rows.length > 0) {
        const header = kit.element('div', 'case-th-header')
        header.append(
          kit.element('span', 'case-th-header-pattern', t('workbench.case.th-load.column.pattern')),
          kit.element('span', 'case-th-header-function', t('workbench.case.th-load.column.function')),
          kit.element('span', 'case-th-header-scale', t('workbench.case.th-load.column.scale')),
        )
        block.body.append(header)
      }

      const rowsHost = kit.element('div', 'bio-form-block case-th-rows')
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index] ?? {}
        const rowNode = kit.element(
          'div',
          `bio-form-card-row bio-form-card-row--inline case-th-row case-th-row-${index}`,
        )

        const currentPattern = typeof row.pattern === 'string' ? row.pattern : ''
        const patternOptions = [{ value: '', label: t('workbench.case.th-load.choose') }, ...patterns]
        if (currentPattern !== '' && !patternValues.has(currentPattern)) {
          patternOptions.push({
            value: currentPattern,
            label: t('workbench.case.th-load.not-in-doc', { name: currentPattern }),
          })
        }
        const patternSelect = kit.select({
          className: `case-th-pattern case-th-pattern-${index}`,
          options: patternOptions,
          value: currentPattern,
        })
        bindInvalid(`spec.timeHistoryLoads.${index}.pattern`, patternSelect)
        patternSelect.native.addEventListener('change', () => {
          draft.params.timeHistoryLoads[index] = {
            ...draft.params.timeHistoryLoads[index],
            pattern: patternSelect.value,
          }
          refresh()
        })

        const currentFunction = typeof row.function === 'string' ? row.function : ''
        const functionOptions = [
          { value: '', label: t('workbench.case.th-load.choose') },
          ...functions,
        ]
        if (currentFunction !== '' && !functionValues.has(currentFunction)) {
          functionOptions.push({
            value: currentFunction,
            label: t('workbench.case.th-load.not-in-doc', { name: currentFunction }),
          })
        }
        const functionSelect = kit.select({
          className: `case-th-function case-th-function-${index}`,
          options: functionOptions,
          value: currentFunction,
        })
        bindInvalid(`spec.timeHistoryLoads.${index}.function`, functionSelect)
        functionSelect.native.addEventListener('change', () => {
          draft.params.timeHistoryLoads[index] = {
            ...draft.params.timeHistoryLoads[index],
            function: functionSelect.value,
          }
          refresh()
        })

        const scaleInput = kit.number({
          className: `case-th-scale case-th-scale-${index}`,
          value: typeof row.scale === 'string' ? row.scale : '1',
        })
        bindInvalid(`spec.timeHistoryLoads.${index}.scale`, scaleInput)
        scaleInput.native.addEventListener('input', () => {
          draft.params.timeHistoryLoads[index] = {
            ...draft.params.timeHistoryLoads[index],
            scale: scaleInput.value,
          }
          refresh()
        })

        const removeButton = kit.button({
          label: '×',
          className: `case-th-remove case-th-remove-${index}`,
          variant: 'danger',
          title: t('workbench.case.th-load.delete', { index: index + 1 }),
          onClick: () => {
            draft.params.timeHistoryLoads = draft.params.timeHistoryLoads.filter(
              (_item, at) => at !== index,
            )
            renderParams()
            refresh()
          },
        })

        const errorNode = kit.note(`case-th-error case-th-error-${index}`, '', 'error')
        errorNode.hidden = true
        rowNode.append(
          patternSelect.element,
          functionSelect.element,
          scaleInput.element,
          removeButton.element,
          errorNode,
        )
        timeLoadRowNodes[index] = { root: rowNode, error: errorNode }
        rowsHost.append(rowNode)
      }
      block.body.append(rowsHost)

      if (rows.length === 0) {
        block.body.append(kit.note('case-th-empty', t('workbench.case.th-load.empty')))
      }

      const addButton = kit.button({
        label: t('workbench.case.th-load.add'),
        className: 'case-th-add',
        onClick: () => {
          if (!Array.isArray(draft.params.timeHistoryLoads)) {
            draft.params.timeHistoryLoads = []
          }
          draft.params.timeHistoryLoads.push(blankTimeHistoryLoadRow())
          renderParams()
          refresh()
        },
      })
      block.body.append(addButton.element)

      if (patterns.length === 0 || functions.length === 0) {
        const missing = []
        if (patterns.length === 0) missing.push(t('workbench.case.th-load.need-patterns'))
        if (functions.length === 0) missing.push(t('workbench.case.th-load.need-functions'))
        block.body.append(kit.note('case-th-missing', missing.join(' '), 'warn'))
      }
      add(block.element)
    }

    /**
     * 地面加速度函数（SAP2000 风格）：方向 + 时程函数 + 系数。
     *
     * 与旧内联地面运动互斥：旧字段存在时这里仍可编辑，但保存会被校验拦下，
     * 提示先清除旧定义。
     */
    const addGroundMotionFunctionEditor = () => {
      const gm =
        draft.params.groundMotionFunction !== null &&
        typeof draft.params.groundMotionFunction === 'object'
          ? draft.params.groundMotionFunction
          : blankGroundMotionFunctionDraft()
      draft.params.groundMotionFunction = gm
      const block = kit.card({ className: 'case-param-block case-gm-function-block' })
      block.body.append(
        kit.element('span', 'case-gm-function-caption', t('workbench.case.gm-function.caption')),
      )
      const enable = kit.checkbox({
        className: 'case-gm-function-enabled',
        checked: gm.enabled === true,
        label: t('workbench.case.gm-function.enable'),
        onChange: (checked) => {
          gm.enabled = checked
          renderParams()
          refresh()
        },
      })
      block.body.append(enable.element)
      if (gm.enabled !== true) {
        add(block.element)
        return
      }

      const functions = timeFunctionChoices()
      const functionValues = new Set(functions.map((choice) => choice.value))
      const dofChoices = [...GROUND_MOTION_DOF_OPTIONS]
      if (!['UX', 'UY', 'UZ'].includes(gm.dof)) {
        dofChoices.unshift({
          value: gm.dof,
          label: t('workbench.case.ground-motion.unknown-dof', { dof: JSON.stringify(gm.dof ?? '') }),
        })
      }
      const dofSelect = kit.select({ className: 'case-gm-function-dof', options: dofChoices, value: gm.dof })
      bindInvalid('spec.groundMotionFunction.dof', dofSelect)
      dofSelect.native.addEventListener('change', () => {
        gm.dof = dofSelect.value
        refresh()
      })

      const currentFunction = typeof gm.function === 'string' ? gm.function : ''
      const functionOptions = [
        { value: '', label: t('workbench.case.th-load.choose') },
        ...functions,
      ]
      if (currentFunction !== '' && !functionValues.has(currentFunction)) {
        functionOptions.push({
          value: currentFunction,
          label: t('workbench.case.th-load.not-in-doc', { name: currentFunction }),
        })
      }
      const functionSelect = kit.select({
        className: 'case-gm-function-function',
        options: functionOptions,
        value: currentFunction,
      })
      bindInvalid('spec.groundMotionFunction.function', functionSelect)
      functionSelect.native.addEventListener('change', () => {
        gm.function = functionSelect.value
        refresh()
      })

      const scaleInput = kit.number({
        className: 'case-gm-function-scale',
        value: typeof gm.scale === 'string' ? gm.scale : '1',
      })
      bindInvalid('spec.groundMotionFunction.scale', scaleInput)
      scaleInput.native.addEventListener('input', () => {
        gm.scale = scaleInput.value
        refresh()
      })

      block.body.append(
        kit.field({
          label: t('workbench.case.gm-function.direction'),
          row: true,
          control: dofSelect,
          unit: 'UX / UY / UZ',
        }).element,
        kit.field({
          label: t('workbench.case.gm-function.function'),
          row: true,
          control: functionSelect,
        }).element,
        kit.field({
          label: t('workbench.case.gm-function.scale-label'),
          row: true,
          control: scaleInput,
          unit: '×',
        }).element,
      )
      const missing = missingDensityMaterials(currentDocument)
      block.body.append(
        kit.note(
          'case-gm-function-density',
          missing.length === 0
            ? t('workbench.case.ground-motion.density-ok')
            : t('workbench.case.ground-motion.density-missing', {
                materials: missing.join(t('workbench.list-separator')),
              }),
          missing.length === 0 ? 'muted' : 'warn',
        ),
      )
      add(block.element)
    }

    // 参数面板只在**类型切换**时重建（不是每次按键），所以 datalist 一起重建。
    datalistHost.replaceChildren()

    switch (type) {
      case 'linear-static':
        paramsNote.textContent = t('workbench.case.dialog.params-linear-static')
        break
      case 'nonlinear-static':
        addNumber('spec.numSteps', t('workbench.case.dialog.num-steps'), draft.params.numSteps)
        addNumber('spec.tolerance', t('workbench.case.dialog.tolerance'), draft.params.tolerance)
        addNumber(
          'spec.maxIterations',
          t('workbench.case.dialog.max-iterations'),
          draft.params.maxIterations,
        )
        addSelect(
          'spec.loadApplication',
          t('workbench.case.dialog.load-application'),
          LOAD_APPLICATION_OPTIONS,
          draft.params.loadApplication,
        )
        addSelect(
          'spec.solution',
          t('workbench.case.dialog.solution'),
          NONLINEAR_SOLUTION_OPTIONS,
          draft.params.solution,
        )
        addSelect(
          'spec.nonlinearity',
          t('workbench.case.dialog.nonlinearity'),
          NONLINEARITY_OPTIONS,
          draft.params.nonlinearity,
        )
        // 非线性的两条说明**总是**显示：材料约束是"选了才提示"不够的——
        // 用户可能先看到几何说明、再改成材料，而参数面板只在类型切换时重建。
        paramsNote.textContent = `${t('workbench.case.dialog.nonlinear-note')} ${t(
          'workbench.case.dialog.nonlinearity-note',
        )}`
        break
      case 'modal':
        addNumber('spec.numModes', t('workbench.case.dialog.num-modes'), draft.params.numModes)
        addMassSourceSelect('spec.massSourceName', draft.params)
        addSelect(
          'spec.method',
          t('workbench.case.dialog.method'),
          MODAL_METHOD_OPTIONS,
          draft.params.method,
        )
        addNumber(
          'spec.tolerance',
          t('workbench.case.dialog.modal-tolerance'),
          draft.params.modalTolerance,
          undefined,
          'modalTolerance',
        )
        addNumber(
          'spec.maxIter',
          t('workbench.case.dialog.modal-max-iter'),
          draft.params.modalMaxIter,
          undefined,
          'modalMaxIter',
        )
        addNumber(
          'spec.subspaceExtra',
          t('workbench.case.dialog.modal-subspace-extra'),
          draft.params.modalSubspaceExtra,
          undefined,
          'modalSubspaceExtra',
        )
        paramsNote.textContent =
          t('workbench.case.dialog.modal-note') +
          ' ' +
          t('workbench.case.mass.note') +
          ' ' +
          t('workbench.case.dialog.modal-convergence-note')
        break
      case 'buckling':
        addNumber(
          'spec.numModes',
          t('workbench.case.dialog.buckling-modes'),
          draft.params.numModes,
        )
        addDatalistText(
          'spec.referenceCase',
          t('workbench.case.dialog.reference'),
          draft.params.referenceCase,
          caseSuggestions(['linear-static', 'nonlinear-static']),
        )
        paramsNote.textContent = t('workbench.case.dialog.reference-note')
        break
      case 'time-history':
        addMassSourceSelect('spec.massSourceName', draft.params)
        addSelect(
          'spec.linearity',
          t('workbench.case.dialog.linearity'),
          TIME_HISTORY_LINEARITY_OPTIONS,
          draft.params.linearity,
        )
        addSelect(
          'spec.thMethod',
          t('workbench.case.dialog.integration'),
          TIME_HISTORY_METHOD_OPTIONS,
          draft.params.thMethod,
          // 模态叠加要引用模态工况：方法一改，参数面板必须重建才能出现那个字段。
          () => {},
        )
        if (draft.params.thMethod === 'modal') {
          addDatalistText(
            'spec.modalCase',
            t('workbench.case.dialog.modal-case'),
            draft.params.modalCase,
            caseSuggestions(['modal']),
          )
        }
        addNumber('spec.dt', t('workbench.case.dialog.dt'), draft.params.dt, 's')
        addNumber('spec.steps', t('workbench.case.dialog.steps'), draft.params.steps)
        addLegacyTimeHistoryNotice()
        addTimeLoadEditor()
        addGroundMotionFunctionEditor()
        paramsNote.textContent = t('workbench.case.dialog.th-note')
        break
      case 'response-spectrum':
        addMassSourceSelect('spec.massSourceName', draft.params)
        addDatalistText(
          'spec.modalCase',
          t('workbench.case.dialog.modal-case'),
          draft.params.modalCase,
          caseSuggestions(['modal']),
        )
        addSelect(
          'spec.combination',
          t('workbench.case.dialog.spectrum-combination'),
          SPECTRUM_COMBINATION_OPTIONS,
          draft.params.combination,
        )
        addNumber('spec.damping', t('workbench.case.dialog.damping'), draft.params.damping)
        // 谱数据只在「定义 → 反应谱」里编辑；工况按 spectrumId 引用。
        // 下拉里没有"内联点列"这一项：新文档不再内联谱。
        {
          const spectra = Array.isArray(currentDocument?.responseSpectra)
            ? currentDocument.responseSpectra
            : []
          const choices = [
            {
              value: '',
              label:
                spectra.length === 0
                  ? t('workbench.case.dialog.spectrum-none')
                  : t('workbench.case.dialog.spectrum-choose'),
            },
            ...spectra.map((entry) => ({
              value: String(entry?.id ?? ''),
              label: `${String(entry?.name ?? '')}（${entry?.unit === 'm' ? 'm' : 'm/s²'}，` +
                t('workbench.auto.d75947812f', { p0: Array.isArray(entry?.points) ? entry.points.length : 0 }),
            })),
          ]
          // legayc 内联谱：迁移未生效时显示只读提示，不提供一个"按内联谱保存"的出口。
          if (draft.params.legacySpectrumNote !== '') {
            paramsNote.textContent = draft.params.legacySpectrumNote
          }
          addSelect(
            'spec.spectrumId',
            t('workbench.case.dialog.spectrum-data'),
            choices,
            draft.params.spectrumId,
          )
        }
        if (draft.params.legacySpectrumNote === '') {
          paramsNote.textContent = t('workbench.case.dialog.spectrum-note')
        }
        break
      case 'staged-construction': {
        renderStagedParams()
        paramsNote.textContent = t('workbench.case.dialog.stages-note')
        break
      }
      default:
        paramsNote.textContent = t('workbench.case.dialog.not-implemented')
        break
    }
  }

  /**
   * 工况对话框的专用样式（走注入器，不用内联样式：`check:styles` 只允许
   * token 与运行时测量值写内联）。只用 token 变量，不写裸色值。
   */
  function ensureCaseDialogStyles() {
    if (typeof api.injectStylesOnce !== 'function') return
    try {
      api.injectStylesOnce('bio-workbench.case-dialog', CASE_DIALOG_STYLES, { doc })
    } catch (error) {
      console.warn('[bio-workbench-client] 工况对话框样式注入失败', error)
    }
  }

  /** 当前文档里的显式编组（结构化编辑器的下拉数据源）。 */
  function stageGroupChoices() {
    return explicitGroupSummary(currentDocument)
  }

  /**
   * 切「结构编辑 / JSON」。
   *
   * 两条规则决定了这个函数为什么这么写：
   *  1. 切到 JSON = 把**当前结构**序列化过去（不读旧文本，否则用户在结构里
   *     改的字段会被上一次的 JSON 覆盖）；
   *  2. 切回结构 = 只有 JSON 合法时才覆盖 `stagesRows`。非法 JSON **原地报错
   *     并留在 JSON 模式**：用户刚手写的 JSON 与之前的结构编辑都不能丢。
   */
  function switchStageMode(target) {
    const current = draft.params.stagesMode === 'json' ? 'json' : 'structured'
    if (target === current) return
    if (target === 'json') {
      draft.params.stagesText = stageRowsJson(draft.params.stagesRows)
      draft.params.stagesMode = 'json'
      stageModeError = ''
      renderParams()
      refresh()
      return
    }
    const parsed = stageRowsFromJson(draft.params.stagesText)
    if (parsed.error !== undefined) {
      stageModeError = t('workbench.stage.switch-back-failed', { message: parsed.error })
      renderParams()
      refresh()
      return
    }
    draft.params.stagesRows = parsed.rows
    draft.params.stagesMode = 'structured'
    stageModeError = ''
    renderParams()
    refresh()
  }

  /** 改一个阶段行的字段（不重画整块参数区：输入框焦点、光标位置保留）。 */
  function updateStageRow(index, patch) {
    const rows = Array.isArray(draft.params.stagesRows) ? draft.params.stagesRows.slice() : []
    if (rows[index] === undefined) return
    rows[index] = { ...rows[index], ...patch }
    draft.params.stagesRows = rows
    refresh()
  }

  /** 结构性修改（增删阶段 / 排序 / 增删构件与荷载 / 改编组）：重画阶段区。 */
  function applyStageRows(rows) {
    draft.params.stagesRows = Array.isArray(rows) ? rows : []
    renderParams()
    refresh()
  }

  /**
   * 读**当前**草稿行。
   *
   * 阶段卡片的 DOM 是上一次渲染时按 `rows` 建的；用户可能刚改过名称（只走
   * refresh，不重画），此后点"上移 / 加荷载"必须基于最新行，否则会把刚才的
   * 名称 / 荷载编辑覆盖回去（闭包里的 `rows` 是旧数组）。
   */
  function currentStageRows() {
    return Array.isArray(draft.params.stagesRows) ? draft.params.stagesRows.slice() : []
  }

  /** 把当前选择并入某阶段的激活 / 拆除列表（去重）。 */
  function addSelectionToStage(index, field) {
    if (selectedMemberIds.length === 0) return
    const rows = Array.isArray(draft.params.stagesRows) ? draft.params.stagesRows.slice() : []
    const row = rows[index]
    if (row === undefined) return
    const merged = [...new Set([...(Array.isArray(row[field]) ? row[field] : []), ...selectedMemberIds])].sort(
      (left, right) => left - right,
    )
    rows[index] = { ...row, [field]: merged }
    applyStageRows(rows)
  }

  /** 移除某阶段某个构件 id（chip 上的 ×）。 */
  function removeStageMember(index, field, memberId) {
    const rows = Array.isArray(draft.params.stagesRows) ? draft.params.stagesRows.slice() : []
    const row = rows[index]
    if (row === undefined) return
    rows[index] = {
      ...row,
      [field]: (Array.isArray(row[field]) ? row[field] : []).filter((id) => id !== memberId),
    }
    applyStageRows(rows)
  }

  /** 读多选下拉的选中值（正整数、去重升序）。 */
  function readMultiSelect(select) {
    // 真实 DOM 用 `selectedOptions`；Node DOM 替身只有 `children`（选项也是
    // 元素），所以按"能拿到选项集合的最小集合"依次回退——测试与浏览器读同一份
    // 逻辑，而不是在测试里另造一条路径。
    const candidates =
      select.selectedOptions !== undefined
        ? select.selectedOptions
        : select.options !== undefined
          ? select.options
          : (select.children ?? [])
    const values = []
    for (const option of candidates) {
      if (option?.selected !== true) continue
      const id = Number(option.value)
      if (Number.isInteger(id) && id > 0 && !values.includes(id)) values.push(id)
    }
    return values.sort((left, right) => left - right)
  }

  /** 单个阶段的卡片：名称 / 手写 id / 编组 / 荷载 / 行内问题 / 活动集预览。 */
  function buildStageCard(rows, index, groups) {
    const prefix = `spec.stages.${index}`
    const row = rows[index] ?? newStageRow(index)
    const card = kit.element('div', `case-stage-card case-stage-card-${index}`)
    card.dataset.stageIndex = String(index)

    const register = (field, node) => {
      const list = stageFieldNodes.get(field) ?? []
      list.push(node)
      stageFieldNodes.set(field, list)
    }

    /* ── 标题行：阶段号 + 名称 + 上移 / 下移 / 删除 ─────────────── */
    const header = kit.element('div', 'case-stage-header')
    const title = kit.element('span', 'case-stage-title', t('workbench.stage.title', { index: index + 1 }))
    const nameInput = kit.text({
      value: typeof row.name === 'string' ? row.name : '',
      className: `case-stage-name case-stage-name-${index}`,
    })
    nameInput.native.placeholder = t('workbench.stage.name-placeholder')
    register(`${prefix}.name`, nameInput.native)
    nameInput.native.addEventListener('input', () => updateStageRow(index, { name: nameInput.value }))
    // 按钮显示短标签（上移 / 下移 / 删除），完整说明（含阶段号）进 tooltip：
    // 卡片宽度有限，三个"上移阶段 N"会把名称输入框挤到看不见。
    const opButton = (className, labelKey, titleKey, disabled, onClick) => {
      const button = kit.button({
        label: t(labelKey),
        className: `case-stage-op ${className}`,
        variant: 'ghost',
        title: t(titleKey, { index: index + 1 }),
        onClick,
      })
      if (disabled) button.setDisabled(true)
      return button.element
    }
    const moveUp = opButton(
      `case-stage-up case-stage-up-${index}`,
      'workbench.stage.move-up-short',
      'workbench.stage.move-up',
      index === 0,
      () => {
        applyStageRows(moveStageRow(currentStageRows(), index, -1))
      },
    )
    const moveDown = opButton(
      `case-stage-down case-stage-down-${index}`,
      'workbench.stage.move-down-short',
      'workbench.stage.move-down',
      index === rows.length - 1,
      () => {
        applyStageRows(moveStageRow(currentStageRows(), index, 1))
      },
    )
    const remove = opButton(
      `case-stage-delete case-stage-delete-${index}`,
      'workbench.stage.delete-short',
      'workbench.stage.delete',
      rows.length <= 1,
      () => {
        if (currentStageRows().length <= 1) return
        applyStageRows(removeStageRow(currentStageRows(), index))
      },
    )
    header.append(title, nameInput.element, moveUp, moveDown, remove)
    card.append(header)

    /* ── 构件：手写 id chips + 从当前选择加入 ──────────────────── */
    const memberRow = (field, labelKey, addClass, addTitle) => {
      const block = kit.element('div', `case-stage-members case-stage-members-${field}`)
      const heading = kit.element('span', 'case-stage-field-label', t(labelKey))
      const chips = kit.element('span', `case-stage-chips case-stage-chips-${index}-${field}`)
      register(`${prefix}.${field}`, chips)
      const ids = Array.isArray(row[field]) ? row[field] : []
      if (ids.length === 0) {
        chips.append(kit.element('span', 'case-stage-chip-empty', '—'))
      }
      for (const memberId of ids) {
        const chip = kit.element('span', `case-stage-chip case-stage-chip-${memberId}`, `#${memberId}`)
        const removeChip = kit.button({
          label: '×',
          className: 'case-stage-chip-remove',
          variant: 'ghost',
          title: t('workbench.stage.load-remove', { index: index + 1, row: memberId }),
          onClick: () => removeStageMember(index, field, memberId),
        })
        removeChip.element.dataset.memberId = String(memberId)
        chip.append(removeChip.element)
        chips.append(chip)
      }
      const addCurrent = kit.button({
        label: t(addTitle),
        className: `${addClass}-${index}`,
        variant: 'ghost',
        title: selectedMemberIds.length === 0 ? t('workbench.stage.add-current-none') : undefined,
        onClick: () => addSelectionToStage(index, field),
      })
      if (selectedMemberIds.length === 0) addCurrent.setDisabled(true)
      block.append(heading, chips, addCurrent.element)
      return block
    }
    card.append(memberRow('activates', 'workbench.stage.activates', 'case-stage-add-current', 'workbench.stage.add-current'))
    card.append(
      memberRow(
        'deactivates',
        'workbench.stage.deactivates',
        'case-stage-add-deactivate',
        'workbench.stage.add-current-deactivate',
      ),
    )

    /* ── 编组：只列时显式编组（id · 名称 · 成员数） ─────────────── */
    const groupRow = (field, labelKey) => {
      const block = kit.element('div', `case-stage-groups-row case-stage-groups-row-${field}`)
      const heading = kit.element('span', 'case-stage-field-label', t(labelKey))
      const select = doc.createElement('select')
      select.className = `case-stage-groups case-stage-groups-${index}-${field}`
      select.multiple = true
      select.size = Math.max(3, Math.min(6, groups.length))
      select.dataset.field = field
      const known = new Set()
      for (const group of groups) {
        known.add(group.id)
        const option = doc.createElement('option')
        option.value = String(group.id)
        option.textContent =
          group.memberCount === 0
            ? t('workbench.stage.group-option-empty', { id: group.id, name: group.name })
            : t('workbench.stage.group-option', {
                id: group.id,
                name: group.name,
                count: group.memberCount,
              })
        option.selected = (Array.isArray(row[field]) ? row[field] : []).includes(group.id)
        select.append(option)
      }
      // 悬空引用必须仍然显示：组被删掉后静默从下拉里消失，用户会以为它从未
      // 写过，保存时又把一个"不存在的组"错误丢了。
      for (const groupId of Array.isArray(row[field]) ? row[field] : []) {
        if (known.has(groupId)) continue
        const option = doc.createElement('option')
        option.value = String(groupId)
        option.textContent = `#${groupId}${t('workbench.not-in-document')}`
        option.selected = true
        select.append(option)
      }
      select.addEventListener('change', () => {
        updateStageRow(index, { [field]: readMultiSelect(select) })
      })
      register(`${prefix}.${field}`, select)
      block.append(heading, select)
      if (groups.length === 0) {
        block.append(kit.note('case-stage-groups-empty', t('workbench.stage.group-empty')))
      }
      return block
    }
    card.append(groupRow('activateGroups', 'workbench.stage.activate-groups'))
    card.append(groupRow('deactivateGroups', 'workbench.stage.deactivate-groups'))

    /* ── 荷载增量：样式 + 系数 ─────────────────────────────────── */
    const loadsBlock = kit.element('div', 'case-stage-loads')
    const loadsHeading = kit.element('span', 'case-stage-field-label', t('workbench.stage.loads'))
    loadsBlock.append(loadsHeading)
    const patternNames = [...patternNamesOf(currentDocument)]
    const loads = Array.isArray(row.loads) ? row.loads : []
    for (const [loadIndex, load] of loads.entries()) {
      const loadRow = kit.element('div', `case-stage-load case-stage-load-${index}-${loadIndex}`)
      const patternSelect = doc.createElement('select')
      patternSelect.className = `case-stage-load-pattern case-stage-load-pattern-${index}-${loadIndex}`
      const choices = [
        { value: '', label: t('workbench.auto.389bb91670') },
        ...patternNames.map((patternName) => ({ value: patternName, label: patternName })),
      ]
      if (load.pattern !== '' && !patternNames.includes(load.pattern)) {
        choices.unshift({ value: load.pattern, label: `${load.pattern}${t('workbench.not-in-document')}` })
      }
      for (const choice of choices) {
        const option = doc.createElement('option')
        option.value = choice.value
        option.textContent = choice.label
        option.selected = choice.value === load.pattern
        patternSelect.append(option)
      }
      patternSelect.addEventListener('change', () => {
        // 用**当前**草稿读荷载行：卡片是按上一次渲染的 `row` 建的，用户可能
        // 刚改过另一条荷载 / 名称（只走 refresh，不重画），基于旧闭包会把那次
        // 编辑覆盖回去。
        const current = currentStageRows()[index]
        const next = (Array.isArray(current?.loads) ? current.loads : []).slice()
        next[loadIndex] = { ...next[loadIndex], pattern: patternSelect.value }
        updateStageRow(index, { loads: next })
      })
      register(`${prefix}.loads.${loadIndex}.pattern`, patternSelect)
      const factorInput = kit.number({
        className: `case-stage-load-factor case-stage-load-factor-${index}-${loadIndex}`,
        value: load.factor,
      })
      factorInput.native.addEventListener('input', () => {
        const current = currentStageRows()[index]
        const next = (Array.isArray(current?.loads) ? current.loads : []).slice()
        next[loadIndex] = { ...next[loadIndex], factor: factorInput.value }
        updateStageRow(index, { loads: next })
      })
      register(`${prefix}.loads.${loadIndex}.factor`, factorInput.native)
      const removeLoad = kit.button({
        label: '×',
        className: `case-stage-load-remove case-stage-load-remove-${index}-${loadIndex}`,
        variant: 'danger',
        title: t('workbench.stage.load-remove', { index: index + 1, row: loadIndex + 1 }),
        onClick: () => {
          const list = currentStageRows()
          const entry = list[index]
          if (entry === undefined) return
          const next = (Array.isArray(entry.loads) ? entry.loads : []).slice()
          next.splice(loadIndex, 1)
          list[index] = { ...entry, loads: next }
          applyStageRows(list)
        },
      })
      loadRow.append(patternSelect, factorInput.element, removeLoad.element)
      loadsBlock.append(loadRow)
    }
    const addLoad = kit.button({
      label: t('workbench.stage.add-load'),
      className: `case-stage-load-add case-stage-load-add-${index}`,
      variant: 'ghost',
      onClick: () => {
        const list = currentStageRows()
        const entry = list[index]
        if (entry === undefined) return
        list[index] = {
          ...entry,
          loads: [...(Array.isArray(entry.loads) ? entry.loads : []), { pattern: '', factor: '1' }],
        }
        applyStageRows(list)
      },
    })
    loadsBlock.append(addLoad.element)
    card.append(loadsBlock)

    /* ── 活动集预览 + 行内问题 ─────────────────────────────────── */
    const preview = kit.note(`case-stage-preview case-stage-preview-${index}`, '')
    card.append(preview)
    stagePreviewHosts.push({ index, host: preview })
    // 拆除（deactivates / deactivateGroups）在文档层合法，但当前内核的 staged
    // 入口只支持活动集单调增长（ADR-0036 D5）。界面必须**显式**说明，不能
    // 让用户以为"写进阶段就会拆"。
    const hasDeactivate =
      (Array.isArray(row.deactivates) && row.deactivates.length > 0) ||
      (Array.isArray(row.deactivateGroups) && row.deactivateGroups.length > 0)
    if (hasDeactivate) {
      card.append(
        kit.note(
          `case-stage-deactivate-warning case-stage-deactivate-warning-${index}`,
          t('workbench.stage.deactivate-unsupported'),
        ),
      )
    }
    const issues = kit.element('div', `case-stage-issues case-stage-issues-${index}`)
    issues.hidden = true
    card.append(issues)
    stageIssueHosts.push({ index, host: issues })
    return card
  }

  /** 重建「阶段列表 + 模式切换」整块参数区（staged 类型的 `renderParams` 内容）。 */
  function renderStagedParams() {
    ensureCaseDialogStyles()
    stageFieldNodes = new Map()
    stageIssueHosts = []
    stagePreviewHosts = []
    stageGroupsNote = null
    const mode = draft.params.stagesMode === 'json' ? 'json' : 'structured'
    const root = kit.element('div', 'case-stage-editor')

    const toolbar = kit.element('div', 'bio-form-toolbar case-stage-mode')
    const modeButton = (target, labelKey, className) => {
      const button = kit.button({
        label: t(labelKey),
        className: `${className}${mode === target ? ' is-active' : ''}`,
        variant: mode === target ? 'primary' : 'ghost',
        onClick: () => switchStageMode(target),
      })
      button.element.dataset.stageMode = target
      return button.element
    }
    toolbar.append(
      modeButton('structured', 'workbench.stage.mode-structured', 'case-stage-mode-structured'),
      modeButton('json', 'workbench.stage.mode-json', 'case-stage-mode-json'),
    )
    root.append(toolbar)

    const modeStatus = kit.status({ text: '', tone: 'error', className: 'case-stage-mode-status' })
    modeStatus.element.hidden = stageModeError === ''
    modeStatus.update(stageModeError)
    root.append(modeStatus.element)

    if (mode === 'json') {
      const area = kit.textarea({
        className: 'case-param-block-stagesText case-param-spec-stagesText',
        value: draft.params.stagesText,
        rows: 12,
        placeholder: t('workbench.case.stage-json-placeholder'),
      })
      bindInvalid('spec.stagesText', area)
      area.native.addEventListener('input', () => {
        draft.params.stagesText = area.value
        refresh()
      })
      paramControls.stagesText = area
      const block = kit.field({
        label: t('workbench.case.dialog.stages'),
        control: area,
        className: 'case-param-block case-param-block-stagesText',
      })
      root.append(block.element)
    } else {
      const rows = Array.isArray(draft.params.stagesRows) ? draft.params.stagesRows : []
      const groups = stageGroupChoices()
      const list = kit.element('div', 'case-stage-list')
      for (let index = 0; index < rows.length; index += 1) {
        list.append(buildStageCard(rows, index, groups))
      }
      root.append(list)
      const add = kit.button({
        label: t('workbench.stage.add'),
        className: 'case-stage-add',
        onClick: () => {
          const list = currentStageRows()
          applyStageRows(insertStageRow(list, list.length - 1))
        },
      })
      root.append(add.element)
      root.append(kit.note('case-stage-group-hint', t('workbench.stage.group-hint')))
    }

    root.append(kit.note('case-stage-mode-hint', t('workbench.stage.mode-hint')))
    const groupsNote = kit.note('case-param-stage-groups', '')
    stageGroupsNote = groupsNote
    root.append(groupsNote)
    paramsHost.append(root)
  }

  /**
   * 把阶段校验问题画到对应阶段的卡片上（红框 + 该阶段的问题清单）。
   *
   * 与 `paintTimeLoadErrors` 同一理由：footer 只有第一条，用户需要看到
   * "第几个阶段的哪个字段坏了"。`preview` 同时用来写每张卡片底部的
   * "阶段活动集预览（并集 + 编组展开成员数）"。
   */
  function paintStageErrors(issues, preview) {
    for (const nodes of stageFieldNodes.values()) {
      for (const node of nodes) {
        node.setAttribute('aria-invalid', 'false')
        removeClass(node, 'is-invalid')
      }
    }
    for (const entry of stageIssueHosts) {
      entry.host.textContent = ''
      entry.host.hidden = true
    }
    for (const entry of stagePreviewHosts) {
      const data = Array.isArray(preview) ? preview[entry.index] : undefined
      if (data === undefined) {
        entry.host.textContent = ''
        continue
      }
      const groupText =
        data.activateGroups.length + data.deactivateGroups.length === 0
          ? t('workbench.stage.preview-no-groups')
          : t('workbench.stage.preview-groups', {
              list: [...data.activateGroups, ...data.deactivateGroups]
                .map((group) => t('workbench.auto.99d0951425', { p0: group.groupId, p1: group.memberCount }))
                .join('、'),
            })
      entry.host.textContent = `${t('workbench.stage.preview', {
        index: entry.index + 1,
        active: data.activeCount,
      })} · ${groupText}`
    }
    const byStage = new Map()
    for (const issue of Array.isArray(issues) ? issues : []) {
      const match = /^spec\.stages\.(\d+)\./.exec(issue.field)
      if (match === null) continue
      const index = Number(match[1])
      const nodes = stageFieldNodes.get(issue.field)
      if (nodes !== undefined) {
        for (const node of nodes) {
          node.setAttribute('aria-invalid', 'true')
          addClass(node, 'is-invalid')
        }
      }
      const list = byStage.get(index) ?? []
      if (!list.includes(issue.message)) list.push(issue.message)
      byStage.set(index, list)
    }
    for (const entry of stageIssueHosts) {
      const messages = byStage.get(entry.index)
      if (messages === undefined) continue
      entry.host.hidden = false
      for (const message of messages) {
        entry.host.append(kit.element('p', 'case-stage-issue', message))
      }
    }
  }

  /**
   * 把时程荷载行的错误**就地**画到那一行上（红框 + 行内第一条说明）。
   *
   * footer 只显示全局第一条错误；一条一条翻 footer 找"第几行错了"不现实。
   * 这里按字段前缀 `spec.timeLoads.<i>.` 分派，行内错误只报第一条（同一行
   * 通常有多个字段的问题，红框已经标出哪几个控件）。
   */
  function paintTimeLoadErrors(errors) {
    for (const entry of timeLoadRowNodes) {
      if (entry === undefined || entry === null) continue
      entry.error.textContent = ''
      entry.error.hidden = true
      entry.root.dataset.invalid = 'false'
    }
    for (const error of errors) {
      const match = /^spec\.(?:timeHistoryLoads|timeLoads)\.(\d+)(?:\.|$)/.exec(error.field)
      if (match === null) continue
      const index = Number(match[1])
      const entry = timeLoadRowNodes[index]
      if (entry === undefined || entry === null) continue
      entry.root.dataset.invalid = 'true'
      if (entry.error.textContent === '') {
        entry.error.textContent = error.message
        entry.error.hidden = false
      }
    }
  }

  /**
   * 重画 + 重新校验。
   *
   * `refresh()` 是**唯一**写界面状态的地方：任何输入变化、类型切换、初始条件
   * 切换都走它，避免出现"某个分支忘了更新按钮 / 红框"。
   */
  /**
   * 画"可用的显式编组"清单（工况对话框里按组激活的入口）。
   *
   * 清单随当前文档刷新：新建 / 改名 / 加删成员后重开对话框（或文档事件重读）
   * 就能看到新数字。这里不缓存，避免"组已经改了，清单还是旧的"。
   */
  function paintStageGroups() {
    if (stageGroupsNote === null) return
    const groups = explicitGroupSummary(currentDocument)
    if (groups.length === 0) {
      stageGroupsNote.textContent = t('workbench.case.dialog.stages-groups-empty')
      return
    }
    const list = groups
      .map((group) =>
        t('workbench.case.dialog.stages-group-item', {
          id: group.id,
          name: group.name,
          count: group.memberCount,
        }),
      )
      .join('；')
    stageGroupsNote.textContent = t('workbench.case.dialog.stages-groups', { list })
  }

  function refresh() {
    const before = readDraft()
    const typeChanged = before.type !== draft.type
    draft = before
    loadsSection.element.hidden = !caseUsesPatternLoads(draft.type)
    if (typeChanged) renderParams()

    const policy = continuationPolicy(draft.type, draft.params)
    // 初始条件只对有"继承前置工况"语义的类型有意义；不支持的工况整组不显示。
    // 隐藏时同时清掉继承状态，避免用户看不到却仍被校验拦住、或把旧状态带进保存。
    if (!policy.allowed) {
      draft.initial = 'zero'
      draft.continuesFrom = ''
    }
    initialSection.element.hidden = !policy.allowed
    zero.input.checked = draft.initial !== 'continue'
    continuation.input.checked = draft.initial === 'continue'
    renderContinueOptions(draft.continuesFrom)
    zero.input.disabled = false
    continuation.input.disabled = !policy.allowed
    continueSelect.setDisabled(!policy.allowed || draft.initial !== 'continue')
    initialHint.textContent = policy.allowed
      ? t('workbench.case.dialog.inherit-note')
      : policy.reason

    paintStageGroups()
    const errors = caseDraftErrors(draft, currentDocument, { editingName })
    // 结构化阶段：问题与预览都来自 `stage-editor.js` 的同一次校验（红框打在
    // 具体阶段的具体控件上，预览写每张卡片底部的活动集计数）。
    if (draft.type === 'staged-construction' && draft.params.stagesMode !== 'json') {
      const checked = validateStageRows(currentDocument, draft.params.stagesRows)
      paintStageErrors(checked.issues, checked.preview)
    }
    const messageOfField = new Map()
    for (const error of errors) {
      if (!messageOfField.has(error.field)) messageOfField.set(error.field, error.message)
    }
    for (const controls of invalidTargets.values()) {
      for (const control of controls) control.setInvalid(false)
    }
    nameField.setError(messageOfField.get('name') ?? '')
    typeField.setError(messageOfField.get('type') ?? '')
    const rawInvalid = (element, invalid) => {
      element.setAttribute('aria-invalid', invalid ? 'true' : 'false')
      if (invalid) addClass(element, 'is-invalid')
      else removeClass(element, 'is-invalid')
    }
    rawInvalid(continuation.input, messageOfField.has('continuesFrom'))
    continueSelect.setInvalid(messageOfField.has('continuesFrom'))
    for (const [field, controls] of invalidTargets) {
      if (!messageOfField.has(field)) continue
      for (const control of controls) control.setInvalid(true)
    }
    paintTimeLoadErrors(errors)
    for (const editor of tableEditors) editor.repaint()
    // P155：字段错误只就地显示一次。汇总条只放"没有就地图红"的错误
    // （跨字段 / 阶段卡片 / 时程表之外的整体问题），避免名称框下面红一次、
    // 底部再红一次。
    // 只有 name / type 有"字段下的一行字"（setError）；其它字段只有红框，
    // 汇总条是唯一的文字说明，不能一并隐藏。这样名称错误不会出现两次，
    // 而模态阶数这类参数错误仍然有一句话可读。
    const paintedFields = new Set(['name', 'type'])
    const summaryError = errors.find((error) => !paintedFields.has(error.field))
    errorLine.element.hidden = summaryError === undefined
    errorLine.update(summaryError?.message ?? '', 'error')
    errorLine.element.title = errors.map((error) => error.message).join('\n')
    const enabled = !saving && errors.length === 0
    applyButton.setDisabled(!enabled)
    okButton.setDisabled(!enabled)
    deleteButton.setDisabled(saving || editingName === undefined)
    deleteButton.element.hidden = editingName === undefined
    applyButton.setLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    okButton.setLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    if (cleanSnapshot !== null) {
      dirty = JSON.stringify(draft) !== cleanSnapshot
    }
    return errors
  }

  zero.input.addEventListener('change', () => {
    zero.input.checked = true
    continuation.input.checked = false
    draft.initial = 'zero'
    refresh()
  })
  continuation.input.addEventListener('change', () => {
    continuation.input.checked = true
    zero.input.checked = false
    draft.initial = 'continue'
    refresh()
  })
  continueSelect.native.addEventListener('change', () => {
    draft.continuesFrom = continueSelect.value
    refresh()
  })
  nameInput.native.addEventListener('input', () => {
    draft.name = nameInput.value
    refresh()
  })
  // 注意：**不要**在这里先写 `draft.type`。`refresh()` 靠"读回的草稿 vs 旧草稿"
  // 判断类型是否切换（切换要重建参数面板）；提前写进去会让 diff 永远为 false，
  // 参数面板停在旧类型的字段上。读取一律由 `readDraft()` 做。
  typeSelect.native.addEventListener('change', () => refresh())

  /**
   * 保存。`closeAfter` = 「确定」true / 「应用」false。
   *
   * 服务端错误在 footer 原样显示、**不关窗**：用户需要看到"哪条引用悬空"并就地
   * 修好。成功后「应用」把窗口切成"编辑刚保存的工况"，连续修改时不会重复新建。
   */
  /** 删除当前工况：被组合 / 续算链引用时服务端拒绝，窗口保持打开说明原因。 */
  async function removeCase() {
    if (editingName === undefined || saving) return
    if (dialogLocked(options.store)) {
      footerError.textContent = dialogLockReason(options.store)
      footerError.hidden = false
      return
    }
    const targetName = editingName
    const confirmed = await requireConfirm(
      api,
      options.confirm,
      t('workbench.case.dialog.delete-confirm', { name: targetName }),
      {
        title: t('workbench.case.dialog.delete-title'),
        tone: 'danger',
        confirmLabel: t('workbench.case.dialog.delete'),
        detail: t('workbench.case.dialog.delete-detail'),
      },
    )
    if (!confirmed) return
    if (saving || closed) return
    if (dialogLocked(options.store)) {
      footerError.textContent = dialogLockReason(options.store)
      footerError.hidden = false
      return
    }
    saving = true
    footerError.hidden = true
    refresh()
    let result
    try {
      result = await source.saveCase({ action: 'remove', caseName: targetName })
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      saving = false
      footerError.textContent = result?.error?.message ?? t('workbench.case.dialog.save-failed')
      footerError.hidden = false
      refresh()
      return
    }
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 删除已成功；重读失败由下一次事件补偿。
      }
    }
    saving = false
    try {
      const next = source.document()
      if (next !== null && typeof next === 'object') currentDocument = next
    } catch {
      // 读不到不影响删除结果；下一次事件会重读。
    }
    api.setStatus?.(t('workbench.case.dialog.deleted', { name: targetName }))
    options.onSaved?.(undefined)
    if (closed) return
    startNewCase()
    renderList()
    refresh()
  }

  async function save(closeAfter) {
    if (saving) return
    if (dialogLocked(options.store)) {
      footerError.textContent = dialogLockReason(options.store)
      footerError.hidden = false
      return
    }
    const errors = refresh()
    if (errors.length > 0) return
    saving = true
    footerError.textContent = ''
    footerError.hidden = true
    refresh()
    const isUpdate = editingName !== undefined
    let definition
    try {
      definition = buildCaseDefinition(draft, currentDocument, { clearOmitted: isUpdate })
    } catch (error) {
      footerError.textContent = messageOf(error)
      footerError.hidden = false
      saving = false
      refresh()
      return
    }
    const body = isUpdate
      ? { action: 'update', caseName: editingName, loadCase: definition }
      : { action: 'create', loadCase: definition }
    let result
    try {
      result = await source.saveCase(body)
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      saving = false
      footerError.textContent =
        result?.error?.message ?? t('workbench.case.dialog.save-failed')
      footerError.hidden = false
      refresh()
      return
    }
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 保存已成功；刷新失败由下一次事件补偿。
      }
    }
    saving = false
    const savedName = result.caseName ?? definition.name
    editingName = savedName
    draft.originalType = definition.type
    draft.originalSpec = definition.spec
    try {
      const next = source.document()
      if (next !== null && typeof next === 'object') currentDocument = next
    } catch {
      // 读不到不影响保存结果；下一次事件会重读。
    }
    options.onSaved?.(savedName)
    api.setStatus?.(t('workbench.case.dialog.saved', { name: savedName }))
    if (closed) return
    selectedName = savedName
    renderList()
    try {
      const mark = doc.createElement('span')
      mark.className = 'case-saved-mark'
      mark.textContent = closeAfter ? '' : t('workbench.case.dialog.saved-mark')
      handle.setTitleSuffix(mark)
    } catch (error) {
      console.warn('[bio-workbench-client] 工况窗口标题标记失败', error)
    }
    dirty = false
    cleanSnapshot = null
    if (closeAfter) {
      handle.close()
      return
    }
    refresh()
    cleanSnapshot = JSON.stringify(draft)
    dirty = false
  }

  // 首屏：渲染控件 → 参数 → 校验。`readDraft` 先跑一遍把草稿值写进控件。
  draft = readDraft()
  renderList()
  renderLoads()
  renderParams()
  refresh()
  cleanSnapshot = JSON.stringify(draft)
  dirty = false
  handle.setOnSubmit?.(() => {
    void save(true)
  })
  handle.focusInitial?.()

  // 外部写入（AI 新建样式 / 工况）后刷新列表与样式下拉；保留当前草稿与类型参数，
  // 否则用户填到一半的表单会被一次 AI 写入整份覆盖。
  disposeDocumentChanged = onDocumentChanged(source, () => {
    if (closed || saving) return
    try {
      const next = source.document()
      if (next !== null && typeof next === 'object') currentDocument = next
    } catch {
      return
    }
    renderList()
    renderLoads()
    refresh()
  })

  return handle
}

/**
 * 工况对话框的专用样式（P7.3 阶段编辑器 + 样式清单）。
 *
 * 为什么走 `api.injectStylesOnce` 而不是内联样式 / 裸 `<style>`：
 * `pnpm run check:styles` 只允许 token 文件写色值、只允许几何/画布写内联样式；
 * 面板样式统一由注入器带 `doc` 注入（与模型树 `ensureModelTreeStyles` 同构）。
 * 这里的色值全部取 `var(--bio-*)` token，不出现裸十六进制。
 */
const CASE_DIALOG_STYLES = `
/* Section 的紧凑标题间距由原语负责；这里只补组间额外 8px（root gap 8 → 组间 16）。 */
.bio-dialog .case-dialog-root > .bio-ui-section { margin-top: var(--bio-space-2); }
.bio-dialog .case-params > .case-param-block,
.bio-dialog .case-params > .case-stage-editor { grid-column: 1 / -1; }
.bio-dialog .case-loads-section > .bio-ui-section-head {
  flex-direction: row;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--bio-space-2);
}
.bio-dialog .case-loads-section > .bio-ui-section-head .bio-ui-section-title { flex: none; }
.bio-dialog .case-loads-header {
  margin-left: auto;
  flex-wrap: nowrap;
  gap: var(--bio-space-2);
}
.bio-dialog .case-loads-scroll {
  max-height: 180px;
  overflow: auto;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
}
.bio-dialog .case-load-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: var(--bio-font-sm);
}
.bio-dialog .case-load-table th,
.bio-dialog .case-load-table td {
  padding: var(--bio-space-1) var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
  text-align: left;
  vertical-align: middle;
}
.bio-dialog .case-load-table th {
  color: var(--bio-text-dim);
  font-weight: var(--bio-weight-medium, 500);
}
.bio-dialog .case-load-table tr:last-child td { border-bottom: none; }
.bio-dialog .case-load-cell-check { width: 2rem; line-height: 0; }
.bio-dialog .case-load-cell-check .bio-ui-checkbox { vertical-align: middle; }
.bio-dialog .case-load-cell-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bio-dialog .case-load-cell-kind { width: 5rem; color: var(--bio-text-dim); white-space: nowrap; }
.bio-dialog .case-load-cell-factor { width: 6rem; }
.bio-dialog .case-load-cell-factor .bio-ui-input { width: 88px; min-width: 0; }
.bio-dialog .case-load-cell-factor .bio-ui-input-control {
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  font-size: var(--bio-font-sm);
}
.bio-dialog .case-load-row--missing .case-load-cell-name,
.bio-dialog .case-load-row--missing .case-load-cell-kind { color: var(--bio-warn); }
.bio-dialog .case-initial-section[hidden] { display: none; }
.bio-dialog .case-loads-section[hidden] { display: none; }
.bio-dialog .case-stage-editor { display: flex; flex-direction: column; gap: 8px; }
.bio-dialog .case-stage-mode { gap: 6px; }
.bio-dialog .case-stage-mode button { height: 24px; padding: 0 10px; }
.bio-dialog .case-stage-mode button.is-active { border-color: var(--bio-accent-border); }
.bio-dialog .case-stage-mode-status { margin: 0; }
.bio-dialog .case-stage-list { display: flex; flex-direction: column; gap: 8px; }
.bio-dialog .case-stage-card {
  display: flex; flex-direction: column; gap: 6px;
  padding: 8px; border: 1px solid var(--bio-line); border-radius: var(--bio-radius-md);
  background: var(--bio-row);
}
.bio-dialog .case-stage-header { display: flex; align-items: center; gap: 6px; }
.bio-dialog .case-stage-title { font-weight: 600; white-space: nowrap; }
.bio-dialog .case-stage-name { flex: 1 1 auto; min-width: 80px; }
.bio-dialog .case-stage-op { height: 22px; padding: 0 8px; }
.bio-dialog .case-stage-members,
.bio-dialog .case-stage-groups-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.bio-dialog .case-stage-field-label { color: var(--bio-muted); white-space: nowrap; }
.bio-dialog .case-stage-chips { display: inline-flex; flex-wrap: wrap; gap: 4px; }
/* 胶囊例外：阶段 chip 是胶囊形标签，保留 999px。 */
.bio-dialog .case-stage-chip {
  display: inline-flex; align-items: center; gap: 2px;
  padding: 0 2px 0 6px; border: 1px solid var(--bio-line); border-radius: 999px;
}
.bio-dialog .case-stage-chip-remove { height: 18px; padding: 0 4px; }
.bio-dialog .case-stage-chip-empty { color: var(--bio-muted); }
.bio-dialog .case-stage-groups {
  min-width: 220px; padding: 2px;
  /* 对话框的通用 select 样式把高度压成单行；多选必须给足高度，否则两个组
     会挤成一行横向滚动（选项读不出来）。 */
  height: 72px;
}
.bio-dialog .case-stage-loads { display: flex; flex-direction: column; gap: 4px; }
.bio-dialog .case-stage-load { display: flex; align-items: center; gap: 6px; }
.bio-dialog .case-stage-load-factor { width: 72px; }
.bio-dialog .case-stage-issues {
  display: flex; flex-direction: column; gap: 2px;
  padding: 4px 6px; border-left: 3px solid var(--bio-error); background: var(--bio-row);
}
/* display:flex 会盖掉 UA 的 [hidden] 规则：没有问题时必须显式隐藏，否则卡片
   里会留一条 3px 的红条（看起来像"有错误但没说明"）。 */
.bio-dialog .case-stage-issues[hidden] { display: none; }
.bio-dialog .case-stage-issue { margin: 0; color: var(--bio-error-text); font-size: 11.5px; white-space: pre-wrap; }
.bio-dialog .case-stage-preview { margin: 0; color: var(--bio-muted); }
.bio-dialog .case-stage-group-hint { margin: 0; }
.bio-dialog .case-stage-mode-hint { margin: 0; color: var(--bio-muted); }
.bio-dialog .is-invalid { border-color: var(--bio-error); }
`
