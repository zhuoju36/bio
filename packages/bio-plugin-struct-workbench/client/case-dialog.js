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
 * 荷载样式  [恒载样式 ×1.0] [+ 添加]
 * 初始条件  (•) 从零开始  ( ) 继承认工况 [— ▾]
 * ── 类型参数（随类型切换）──
 * 模态：阶数 / 质量源 / 方法    屈曲：阶数 / 参考工况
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

import { t } from './i18n.js'

import {
  button,
  el,
  fieldRow,
  messageOf,
  noteLine,
  numberInput,
  resolveSource,
  select,
  setInvalid,
  textInput,
} from './load-editor-dialog.js'
import { MEMBER_KIND_LABELS, labelFor } from './labels.js'
import { formatNumber } from './units.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const CASE_DIALOG_ID = 'struct-workbench.case'

/** 与 `document.ts` 的 `MAX_MODAL_COUNT` 同值：界面提示用，服务端才是权威。 */
export const MAX_MODAL_COUNT = 200

const SMALL_BUTTON_STYLE =
  'height:20px;padding:0 6px;border:1px solid #26313d;border-radius:3px;' +
  'background:#121922;color:#d8e2ec;font-size:11px;cursor:pointer'

/** 工况类型（顺序与 `CASE_TYPES` 一致）。未实现类型**可见但禁用**。 */
export const CASE_TYPE_OPTIONS = Object.freeze([
  { value: 'linear-static', label: '线性静力' },
  { value: 'nonlinear-static', label: '非线性静力' },
  { value: 'staged-construction', label: '施工阶段' },
  { value: 'modal', label: '模态' },
  { value: 'response-spectrum', label: '反应谱' },
  { value: 'buckling', label: '屈曲' },
  { value: 'time-history', label: '时程' },
  {
    value: 'moving-load',
    label: '移动荷载（未实现）',
    disabled: true,
    title: '未实现：需要影响线与车辆荷载定义；保存后运行分析会被显式拒绝。',
  },
  {
    value: 'steady-state',
    label: '稳态（未实现）',
    disabled: true,
    title: '未实现：需要频率扫描定义；保存后运行分析会被显式拒绝。',
  },
  {
    value: 'psd',
    label: '功率谱密度（未实现）',
    disabled: true,
    title: '未实现：需要随机振动谱定义；保存后运行分析会被显式拒绝。',
  },
  {
    value: 'hyperstatic',
    label: '超静定（未实现）',
    disabled: true,
    title: '未实现：需要一次性加载路径上的内力重分布求解；保存后运行分析会被显式拒绝。',
  },
])

/** 类型名（与 `case-graph.ts` 的 `CASE_TYPE_LABELS` 同一套措辞，工况树共用）。 */
export const CASE_TYPE_LABELS = Object.freeze({
  'linear-static': '线性静力',
  'nonlinear-static': '非线性静力',
  'staged-construction': '施工阶段',
  modal: '模态',
  'response-spectrum': '反应谱',
  buckling: '屈曲',
  'time-history': '时程',
  'moving-load': '移动荷载',
  'steady-state': '稳态',
  psd: '功率谱密度',
  hyperstatic: '超静定',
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
  { value: 'dead', label: '恒载' },
  { value: 'dead+live', label: '恒载 + 活载' },
])

/** 模态提取方法。 */
export const MODAL_METHOD_OPTIONS = Object.freeze([
  { value: 'eigen', label: '特征值' },
  { value: 'ritz', label: 'Ritz 向量' },
])

/** 反应谱的振型组合方式（`CaseSpectrumCombination`，小写）。 */
export const SPECTRUM_COMBINATION_OPTIONS = Object.freeze([
  { value: 'cqc', label: 'CQC（完全二次组合）' },
  { value: 'srss', label: 'SRSS（平方和开方）' },
  { value: 'abs', label: 'ABS（绝对值之和）' },
])

/** 时程的线性性（ADR-0024 §3 的续算判据）。 */
export const TIME_HISTORY_LINEARITY_OPTIONS = Object.freeze([
  { value: 'linear', label: '线性（从零开始，禁止续算）' },
  { value: 'nonlinear', label: '非线性（可续算）' },
])

/** 时程积分方法。 */
export const TIME_HISTORY_METHOD_OPTIONS = Object.freeze([
  { value: 'direct', label: '直接积分' },
  { value: 'modal', label: '模态叠加（FNA）' },
])

/** 非线性静力的荷载施加方式。 */
export const LOAD_APPLICATION_OPTIONS = Object.freeze([
  { value: 'full', label: '全量' },
  { value: 'incremental', label: '增量（相对前置末态）' },
])

/**
 * 非线性静力的求解策略。
 *
 * `displacement-control`（pushover）**可见但禁用**：内核没有目标位移 / 侧向力
 * 模式的入口（P2 已知限制），让它可选等于承诺一个算不出来的分析。
 */
export const NONLINEAR_SOLUTION_OPTIONS = Object.freeze([
  { value: 'standard', label: '标准（力控制 Newton）' },
  { value: 'p-delta', label: 'P-Δ 二阶' },
  { value: 'arc-length', label: '弧长法' },
  {
    value: 'displacement-control',
    label: '位移控制（未实现）',
    disabled: true,
    title: '未实现：需要目标位移与侧向力模式，内核当前没有对应入口。',
  },
])

/** 谱数据量纲。 */
export const SPECTRUM_KIND_OPTIONS = Object.freeze([
  { value: 'acceleration', label: '加速度（m/s²）' },
  { value: 'displacement', label: '位移（m）' },
])

/** 谱插值方式。 */
export const SPECTRUM_INTERPOLATION_OPTIONS = Object.freeze([
  { value: 'linear', label: '线性' },
  { value: 'log-log', label: '对数-对数' },
])

/** 没有类型专属参数的默认值（所有输入都用**字符串**保存用户键入原文）。 */
function blankParams() {
  return {
    numModes: '6',
    massSource: 'dead',
    method: 'eigen',
    referenceCase: '',
    linearity: 'linear',
    thMethod: 'direct',
    modalCase: '',
    dt: '0.01',
    steps: '100',
    /** 时程荷载行（结构化编辑）：`{ member, end, dof, kind, a, b, c, node? }`，数值存字符串。 */
    timeLoads: [],
    numSteps: '20',
    tolerance: '1e-6',
    maxIterations: '50',
    loadApplication: 'full',
    solution: 'standard',
    spectrumKind: 'acceleration',
    spectrumInterpolation: 'linear',
    spectrumText: '',
    spectrumName: '',
    damping: '0.05',
    combination: 'cqc',
    stagesText: '[]',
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

/** 数字 → 输入框文本；非法值保留缺省（不编造 0）。 */
function textOf(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return fallback ?? ''
}

/** 自由度序号 → 编辑框里的标签（与 IR 的分量顺序一致）。 */
export const TIME_SERIES_DOF_LABELS = Object.freeze(['UX', 'UY', 'UZ', 'RX', 'RY', 'RZ'])

/** 时程类型 → 中文名（下拉用；值仍是 `const` / `linear` / `trig`）。 */
export const TIME_SERIES_KIND_OPTIONS = Object.freeze([
  { value: 'const', label: '常数（a）' },
  { value: 'linear', label: '线性（a + b·t）' },
  { value: 'trig', label: '简谐（a·sin(2πt/b + c)）' },
])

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
    result.push({
      member: Number.isInteger(memberId) && memberId > 0 ? String(memberId) : '',
      end,
      dof: Number.isInteger(load.dof) ? String(load.dof) : '',
      kind: load.kind === 'linear' || load.kind === 'trig' ? load.kind : 'const',
      a: typeof load.a === 'number' && Number.isFinite(load.a) ? String(load.a) : '',
      b: typeof load.b === 'number' && Number.isFinite(load.b) ? String(load.b) : '',
      c: typeof load.c === 'number' && Number.isFinite(load.c) ? String(load.c) : '',
      ...(node === undefined ? {} : { node }),
    })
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
    massSource: typeof spec.massSource === 'string' ? spec.massSource : defaults.massSource,
    method: typeof spec.method === 'string' ? spec.method : defaults.method,
    referenceCase: typeof spec.referenceCase === 'string' ? spec.referenceCase : '',
    linearity: typeof spec.linearity === 'string' ? spec.linearity : defaults.linearity,
    thMethod: typeof spec.method === 'string' ? spec.method : defaults.thMethod,
    modalCase: typeof spec.modalCase === 'string' ? spec.modalCase : '',
    dt: textOf(spec.dt, defaults.dt),
    steps: textOf(spec.steps, defaults.steps),
    timeLoads: timeLoadRowsOf(spec.loads),
    numSteps: textOf(spec.numSteps, defaults.numSteps),
    tolerance: textOf(spec.tolerance, defaults.tolerance),
    maxIterations: textOf(spec.maxIterations, defaults.maxIterations),
    loadApplication:
      typeof spec.loadApplication === 'string' ? spec.loadApplication : defaults.loadApplication,
    solution: typeof spec.solution === 'string' ? spec.solution : defaults.solution,
    spectrumKind:
      spectrum?.kind === 'reference'
        ? 'reference'
        : typeof spectrum?.valueKind === 'string'
          ? spectrum.valueKind
          : defaults.spectrumKind,
    spectrumInterpolation:
      typeof spectrum?.interpolation === 'string'
        ? spectrum.interpolation
        : defaults.spectrumInterpolation,
    spectrumName: typeof spectrum?.name === 'string' ? spectrum.name : '',
    spectrumText: spectrum?.kind === 'inline' ? formatSpectrumPoints(spectrum.points) : '',
    damping: textOf(spec.damping, defaults.damping),
    combination: typeof spec.combination === 'string' ? spec.combination : defaults.combination,
    stagesText: JSON.stringify(Array.isArray(spec.stages) ? spec.stages : [], null, 2),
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
      reason:
        '线性静力从零状态开始，续算没有意义（ADR-0024 §3）。' +
        '要表达"先施工后加载"，请用非线性静力 / 非线性直接积分时程的续算链。',
    }
  }
  if (type === 'time-history') {
    if (params?.linearity !== 'nonlinear') {
      return {
        allowed: false,
        reason:
          '线性时程从零状态开始，禁止续算（ADR-0024 §3）。' +
          '要继承前置状态，请把「线性性」改成非线性（模态叠加时即 FNA）。',
      }
    }
    return { allowed: true, reason: '' }
  }
  if (type === 'nonlinear-static') return { allowed: true, reason: '' }
  const label = CASE_TYPE_LABELS[type] ?? String(type)
  return {
    allowed: false,
    reason:
      `${label}没有"从某工况末态续算"的语义；` +
      '只有非线性静力与非线性直接积分时程可以续算（ADR-0024 §3）。',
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
        error:
          `谱点列第 ${index + 1} 行应为「周期 谱值」两项（例如 0.1 2.5），` +
          `当前是 ${JSON.stringify(lines[index])}。`,
      }
    }
    const period = Number(parts[0])
    const value = Number(parts[1])
    if (!Number.isFinite(period) || period < 0) {
      return { error: `谱点列第 ${index + 1} 行的周期必须是 ≥ 0 的有限数（单位 s）。` }
    }
    if (!Number.isFinite(value) || value < 0) {
      return { error: `谱点列第 ${index + 1} 行的谱值必须是有限非负数。` }
    }
    if (previousPeriod !== undefined && !(period > previousPeriod)) {
      return {
        error:
          `谱点列的周期必须严格升序：第 ${index + 1} 行 ${period} 不大于上一行 ${previousPeriod}。` +
          '乱序点列会让同一周期落在不同插值区间。',
      }
    }
    previousPeriod = period
    points.push({ period, value })
  }
  if (points.length === 0) {
    return { error: '反应谱至少需要一个数据点（每行「周期 谱值」）。' }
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
    const kindLabel = labelFor(MEMBER_KIND_LABELS, member.kind)
    const name = typeof member.name === 'string' && member.name !== '' ? ` · ${member.name}` : ''
    // 端点坐标写成简短文本：用户要能认出"这根是左边那根柱"。
    const points = Array.isArray(member.points) ? member.points : []
    const first = Array.isArray(points[0]) ? points[0] : undefined
    const last = Array.isArray(points[points.length - 1]) ? points[points.length - 1] : undefined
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
  const a = numberFromText(row.a)
  if (member === undefined || dof === undefined || a === undefined) {
    throw new Error(
      'buildCaseDefinition：时程荷载的施加点 / 自由度 / 幅值不完整，调用方必须先跑 caseDraftErrors。',
    )
  }
  const kind = row.kind === 'linear' || row.kind === 'trig' ? row.kind : 'const'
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
      ? '（文档里还没有构件）'
      : [...memberIds]
          .sort((a, b) => a - b)
          .slice(0, 12)
          .map((id) => `#${id}`)
          .join('、')
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  for (const [index, row] of list.entries()) {
    const label = `时程荷载第 ${index + 1} 行`
    if (row === null || typeof row !== 'object') {
      push(`spec.timeLoads.${index}`, `${label}不是对象；请删除后重新添加。`)
      continue
    }
    const member = numberFromText(row.member)
    if (member === undefined || !Number.isInteger(member) || member <= 0) {
      push(
        `spec.timeLoads.${index}.member`,
        `${label}没有选择施加构件：施加点必须是**构件端点**（结点号会随增删构件变化）。` +
          `可选：${available}。`,
      )
    } else if (!memberIds.has(member)) {
      push(
        `spec.timeLoads.${index}.member`,
        `${label}的施加构件 #${member} 不在当前文档中；可选：${available}。`,
      )
    }
    if (row.end !== 'i' && row.end !== 'j') {
      push(`spec.timeLoads.${index}.end`, `${label}的构件端部必须是 i 或 j。`)
    }
    const dof = numberFromText(row.dof)
    if (dof === undefined || !Number.isInteger(dof) || dof < 0 || dof > 5) {
      push(
        `spec.timeLoads.${index}.dof`,
        `${label}的方向必须是 0–5 的整数（UX/UY/UZ/RX/RY/RZ）。`,
      )
    }
    if (row.kind !== 'const' && row.kind !== 'linear' && row.kind !== 'trig') {
      push(
        `spec.timeLoads.${index}.kind`,
        `${label}的波形必须是 const / linear / trig（当前 ${JSON.stringify(row.kind)}）。`,
      )
    }
    const a = numberFromText(row.a)
    if (a === undefined) {
      push(
        `spec.timeLoads.${index}.a`,
        `${label}的幅值 a 必须是有限数（N 或 N·m）；常数 / 初值 / 简谐幅值都取它。`,
      )
    }
    const b = numberFromText(row.b)
    if (row.kind === 'trig') {
      if (b === undefined || !(b > 0)) {
        push(
          `spec.timeLoads.${index}.b`,
          `${label}是简谐波形，周期 b 必须是 > 0 的有限数（单位 s）；` +
            '简谐时程 a·sin(2πt/b + c) 没有正周期就没有定义。',
        )
      }
    } else if (row.kind === 'linear' && row.b !== undefined && String(row.b).trim() !== '') {
      if (b === undefined) {
        push(`spec.timeLoads.${index}.b`, `${label}的斜率 b 必须是有限数（缺省 0）。`)
      }
    }
    if (row.c !== undefined && String(row.c).trim() !== '') {
      if (numberFromText(row.c) === undefined) {
        push(`spec.timeLoads.${index}.c`, `${label}的相位 c 必须是有限数（单位 rad）。`)
      }
    }
  }
  return errors
}

/** 解析施工阶段的 JSON 文本；返回 `{ stages }` 或 `{ error }`。 */
export function parseStages(text) {
  const raw = String(text ?? '').trim()
  if (raw === '') return { error: '施工阶段序列不能为空：至少需要一个阶段。' }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { error: `施工阶段序列不是合法 JSON：${messageOf(error)}` }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { error: '施工阶段序列必须是非空数组（每个阶段至少要有 name）。' }
  }
  for (let index = 0; index < parsed.length; index += 1) {
    const stage = parsed[index]
    if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) {
      return {
        error: `第 ${index + 1} 个阶段必须是对象（{ name, activates?, deactivates?, loads? }）。`,
      }
    }
    if (typeof stage.name !== 'string' || stage.name.trim() === '') {
      return { error: `第 ${index + 1} 个阶段的 name 必须是非空字符串。` }
    }
  }
  return { stages: parsed }
}

/** 从谱参数构造 `SpectrumInput`（假定已通过校验）。 */
function spectrumFromDraft(params) {
  if (params.spectrumKind === 'reference') {
    return { kind: 'reference', name: String(params.spectrumName ?? '').trim() }
  }
  const parsed = parseSpectrumPoints(params.spectrumText)
  if (parsed.error !== undefined) {
    throw new Error(`buildCaseDefinition：${parsed.error}`)
  }
  return {
    kind: 'inline',
    points: parsed.points,
    interpolation: params.spectrumInterpolation === 'log-log' ? 'log-log' : 'linear',
    valueKind: params.spectrumKind === 'displacement' ? 'displacement' : 'acceleration',
  }
}

/**
 * 草稿 → `DocumentLoadCase`（假定已通过 `caseDraftErrors`）。
 *
 * 只做"输入 → 文档形状"的转换，不再校验：调用方必须先跑校验，否则这里会抛
 * （宁可抛，也不能把 `NaN` 写进文档）。
 */
export function buildCaseDefinition(draft) {
  const name = String(draft.name ?? '').trim()
  const loads = (Array.isArray(draft.loads) ? draft.loads : []).map((row) => {
    const factor = numberFromText(row.factor)
    if (factor === undefined) {
      throw new Error('buildCaseDefinition：参与系数非法，调用方必须先跑 caseDraftErrors。')
    }
    return { pattern: String(row.pattern ?? '').trim(), factor }
  })
  const definition = {
    name,
    type: draft.type,
    spec: specFromDraft(draft),
    ...(loads.length === 0 ? {} : { loads }),
  }
  if (draft.initial === 'continue') {
    const continuesFrom = String(draft.continuesFrom ?? '').trim()
    if (continuesFrom === '') {
      throw new Error('buildCaseDefinition：初始条件选了"继承"但没有指定前置工况。')
    }
    definition.continuesFrom = continuesFrom
  }
  return definition
}

/** 按类型构造 spec；同类型编辑时把本窗口不编辑的字段原样带回。 */
function specFromDraft(draft) {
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
        ...preserve(['pDelta', 'arcLength', 'displacementControl']),
      }
    }
    case 'modal': {
      const numModes = positiveIntegerFromText(params.numModes)
      if (numModes === undefined) {
        throw new Error('buildCaseDefinition：模态阶数非法，调用方必须先跑 caseDraftErrors。')
      }
      return {
        type: 'modal',
        numModes,
        massSource: params.massSource === 'dead+live' ? 'dead+live' : 'dead',
        method: params.method === 'ritz' ? 'ritz' : 'eigen',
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
      // 时程荷载行来自结构化编辑器；校验已由 caseDraftErrors 跑过，这里只做转换。
      const timeLoads = timeLoadsFromRows(params.timeLoads)
      return {
        type: 'time-history',
        linearity: params.linearity === 'nonlinear' ? 'nonlinear' : 'linear',
        method: params.thMethod === 'modal' ? 'modal' : 'direct',
        dt,
        steps,
        ...(params.thMethod === 'modal' && String(params.modalCase ?? '').trim() !== ''
          ? { modalCase: String(params.modalCase).trim() }
          : {}),
        ...(timeLoads.length === 0 ? {} : { loads: timeLoads }),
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
        modalCase: String(params.modalCase ?? '').trim(),
        spectrum: spectrumFromDraft(params),
        combination:
          params.combination === 'srss' || params.combination === 'abs'
            ? params.combination
            : 'cqc',
        damping,
        ...preserve(['directions', 'maxModes', 'targetMassRatio']),
      }
    }
    case 'staged-construction': {
      const parsed = parseStages(params.stagesText)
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
    push('name', '工况名称不能为空：工况名是结果、组合与依赖图的键。')
  } else if (name !== editingName && known.has(name)) {
    push(
      'name',
      `工况 ${JSON.stringify(name)} 已存在：v4 的工况按名字识别，名字必须唯一。请换一个名字。`,
    )
  }

  // ── 类型 ─────────────────────────────────────────────────────────
  const typeOption = CASE_TYPE_OPTIONS.find((option) => option.value === type)
  if (typeOption === undefined) {
    push('type', `工况类型 ${JSON.stringify(type)} 不被本程序识别。`)
  } else if (typeOption.disabled === true || NOT_IMPLEMENTED_CASE_TYPES.includes(type)) {
    push(
      'type',
      `工况类型「${CASE_TYPE_LABELS[type] ?? String(type)}」已声明但**尚未实现**（NOT_IMPLEMENTED）：` +
        '保存后运行分析会被显式拒绝，不会静默按静力计算。请改用已实现的类型。',
    )
  }

  // ── 荷载样式引用 ──────────────────────────────────────────────────
  const loads = Array.isArray(draft?.loads) ? draft.loads : []
  const seenPatterns = new Set()
  for (let index = 0; index < loads.length; index += 1) {
    const row = loads[index] ?? {}
    const pattern = String(row.pattern ?? '').trim()
    if (pattern === '') {
      push(`loads[${index}].pattern`, `第 ${index + 1} 条样式引用还没选样式。`)
    } else if (!patternNames.has(pattern)) {
      push(
        `loads[${index}].pattern`,
        `荷载样式 ${JSON.stringify(pattern)} 不在当前文档中；请重新选择（或先建该样式）。`,
      )
    } else if (seenPatterns.has(pattern)) {
      push(
        `loads[${index}].pattern`,
        `样式 ${JSON.stringify(pattern)} 被重复引用：同一批荷载会被静默相加，` +
          '请合并系数或删掉多余的一条。',
      )
    }
    seenPatterns.add(pattern)
    const factorText = String(row.factor ?? '').trim()
    const factor = numberFromText(factorText)
    if (factor === undefined) {
      push(`loads[${index}].factor`, `第 ${index + 1} 条引用的参与系数必须是有限数（不能留空）。`)
    } else if (factor === 0) {
      push(
        `loads[${index}].factor`,
        `第 ${index + 1} 条引用的参与系数是 0：系数 0 等于不引用该样式，` +
          '它会在结果里静默消失。要排除该样式请删除这条引用。',
      )
    }
  }
  if ((type === 'linear-static' || type === 'nonlinear-static') && loads.length === 0) {
    push(
      'loads',
      `${CASE_TYPE_LABELS[type]}必须至少引用一个荷载样式：空工况算出来是零，` +
        '却会以"已求解"的身份出现在结果里。',
    )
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
          '初始条件选了「继承前置工况」，请选择要继承的工况（或改回"从零开始"）。',
        )
      } else if (target === name && name !== '') {
        push('continuesFrom', '不能从自己续算：自指让这条工况永远无法确定初始状态。')
      } else if (!known.has(target)) {
        push(
          'continuesFrom',
          `继续自的工况 ${JSON.stringify(target)} 不在当前文档中；` +
            `现有工况：${
              [...known.keys()].map((item) => JSON.stringify(item)).join('、') || '（空）'
            }。`,
        )
      } else {
        const predecessor = known.get(target)
        if (!isContinuationPredecessor(predecessor)) {
          push(
            'continuesFrom',
            `工况 ${JSON.stringify(target)} 的类型是` +
              `${CASE_TYPE_LABELS[predecessor?.type] ?? String(predecessor?.type)}；` +
              '续算要求前置工况也是非线性静力或非线性直接积分时程（线性 / 模态 / 屈曲 / ' +
              '反应谱 / 施工阶段的状态不能传递，ADR-0024 §3）。',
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
              'FNA（模态叠加时程）只能接**同一模态工况**的 FNA；' +
                `前置工况 ${JSON.stringify(target)} 不是模态叠加时程。`,
            )
          } else if (predecessorModal !== selfModal) {
            push(
              'continuesFrom',
              `FNA 的 modalCase（${JSON.stringify(selfModal)}）必须与前置 FNA 工况的 ` +
                `modalCase（${JSON.stringify(predecessorModal ?? '')}）一致：` +
                '振型基底不同，状态无法传递。',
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
        push('spec.numSteps', '加载步数必须是 ≥ 1 的正整数。')
      }
      const tolerance = numberFromText(params.tolerance)
      if (tolerance === undefined || !(tolerance > 0)) {
        push('spec.tolerance', '收敛容差必须是 > 0 的有限数（例如 1e-6）。')
      }
      if (positiveIntegerFromText(params.maxIterations) === undefined) {
        push('spec.maxIterations', '迭代上限必须是 ≥ 1 的正整数。')
      }
      break
    }
    case 'modal': {
      const modes = positiveIntegerFromText(params.numModes)
      if (modes === undefined) {
        push('spec.numModes', '模态阶数必须是 ≥ 1 的正整数。')
      } else if (modes > MAX_MODAL_COUNT) {
        push('spec.numModes', `模态阶数不能超过 ${MAX_MODAL_COUNT}。`)
      }
      break
    }
    case 'buckling': {
      const modes = positiveIntegerFromText(params.numModes)
      if (modes === undefined) {
        push('spec.numModes', '屈曲阶数必须是 ≥ 1 的正整数。')
      } else if (modes > MAX_MODAL_COUNT) {
        push('spec.numModes', `屈曲阶数不能超过 ${MAX_MODAL_COUNT}。`)
      }
      const reference = String(params.referenceCase ?? '').trim()
      if (reference === '') {
        push('spec.referenceCase', '屈曲必须给参考工况：屈曲因子 = 临界荷载 ÷ 参考工况荷载。')
      } else {
        const referenced = known.get(reference)
        if (referenced === undefined) {
          push(
            'spec.referenceCase',
            `参考工况 ${JSON.stringify(reference)} 不在当前文档中；` +
              `现有工况：${
                [...known.keys()].map((item) => JSON.stringify(item)).join('、') || '（空）'
              }。`,
          )
        } else if (
          referenced.type !== 'linear-static' &&
          referenced.type !== 'nonlinear-static'
        ) {
          push(
            'spec.referenceCase',
            `参考工况 ${JSON.stringify(reference)} 的类型是` +
              `${CASE_TYPE_LABELS[referenced.type] ?? String(referenced.type)}；` +
              '屈曲的参考工况必须是线性静力或非线性静力（其它类型的结果不能当参考荷载）。',
          )
        }
      }
      break
    }
    case 'time-history': {
      const dt = numberFromText(params.dt)
      if (dt === undefined || !(dt > 0)) {
        push('spec.dt', '时间步长 dt 必须是 > 0 的有限数（单位 s）。')
      }
      if (positiveIntegerFromText(params.steps) === undefined) {
        push('spec.steps', '步数必须是 ≥ 1 的正整数（总时长 = dt × steps）。')
      }
      if (params.thMethod === 'modal') {
        const modalCase = String(params.modalCase ?? '').trim()
        if (modalCase === '') {
          push('spec.modalCase', '模态叠加法必须指定模态工况。')
        } else {
          const referenced = known.get(modalCase)
          if (referenced === undefined) {
            push('spec.modalCase', `模态工况 ${JSON.stringify(modalCase)} 不在当前文档中。`)
          } else if (referenced.type !== 'modal') {
            push(
              'spec.modalCase',
              `工况 ${JSON.stringify(modalCase)} 的类型是` +
                `${CASE_TYPE_LABELS[referenced.type] ?? String(referenced.type)}；` +
                '模态叠加法要求引用一条**模态**工况。',
            )
          }
        }
      }
      const timeLoadRows = Array.isArray(params.timeLoads) ? params.timeLoads : []
      if (timeLoadRows.length === 0) {
        if (loads.length === 0) {
          push(
            'spec.timeLoads',
            '时程工况既没有时间序列荷载也没有样式引用：没有外载就解不出时程响应。' +
              '请在「时间序列荷载」里添加一条（施加点 = 构件端点），或引用一条荷载样式。',
          )
        }
      } else {
        for (const error of timeLoadRowErrors(timeLoadRows, document)) {
          push(error.field, error.message)
        }
      }
      break
    }
    case 'response-spectrum': {
      const modalCase = String(params.modalCase ?? '').trim()
      if (modalCase === '') {
        push('spec.modalCase', '反应谱必须指定提供振型的模态工况。')
      } else {
        const referenced = known.get(modalCase)
        if (referenced === undefined) {
          push('spec.modalCase', `模态工况 ${JSON.stringify(modalCase)} 不在当前文档中。`)
        } else if (referenced.type !== 'modal') {
          push(
            'spec.modalCase',
            `工况 ${JSON.stringify(modalCase)} 的类型是` +
              `${CASE_TYPE_LABELS[referenced.type] ?? String(referenced.type)}；` +
              '反应谱按模态结果组合，必须引用一条**模态**工况。',
          )
        }
      }
      const damping = numberFromText(params.damping)
      if (damping === undefined || damping < 0 || damping >= 1) {
        push('spec.damping', '模态阻尼比必须在 [0, 1) 内（例如 0.05 = 5%）。')
      }
      if (params.spectrumKind === 'reference') {
        if (String(params.spectrumName ?? '').trim() === '') {
          push('spec.spectrumName', '谱函数名不能为空（kind = reference 时必须给具名谱函数）。')
        }
      } else {
        const parsed = parseSpectrumPoints(params.spectrumText)
        if (parsed.error !== undefined) push('spec.spectrumText', parsed.error)
      }
      break
    }
    case 'staged-construction': {
      const parsed = parseStages(params.stagesText)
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

/** 小按钮（与荷载面板同尺寸）。 */
function smallButton(doc, className, text, onClick, title) {
  const node = el(doc, 'button', className, text)
  node.type = 'button'
  node.title = title ?? text
  node.style.cssText = SMALL_BUTTON_STYLE
  node.addEventListener('click', onClick)
  return node
}

/** 一个「单选按钮 + 文字」的组合；返回 `{ wrapper, input }`。 */
function radio(doc, className, groupName, labelText, value) {
  const wrapper = el(doc, 'label', className)
  wrapper.style.cssText =
    'display:flex;align-items:center;gap:4px;color:#d8e2ec;font:12px system-ui,sans-serif'
  const input = el(doc, 'input', `${className}-input`)
  input.type = 'radio'
  input.name = groupName
  input.value = value
  const text = el(doc, 'span', `${className}-label`, labelText)
  wrapper.append(input, text)
  return { wrapper, input }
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
 *   onSaved?: (name: string) => void,
 * }} [options]
 */
export function openCaseDialog(api, options = {}) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    throw new Error(
      'openCaseDialog 需要 api.openDialog：请在客户端插件 facade 上转发平台对话框能力。',
    )
  }
  const source = resolveSource(api, options)
  if (
    source === undefined ||
    typeof source.document !== 'function' ||
    typeof source.saveCase !== 'function'
  ) {
    api.notify?.(
      '工况：数据源没有工况编辑接口（缺 saveCase），请确认宿主已升级 /api/struct/load-cases。',
      'error',
    )
    return undefined
  }
  let currentDocument = source.document()
  const existing = options.case
  let draft =
    existing === undefined || existing === null
      ? blankCaseDraft({
          ...(typeof options.defaultName === 'string' ? { name: options.defaultName } : {}),
          ...(typeof options.defaultType === 'string' ? { type: options.defaultType } : {}),
        })
      : draftFromCase(existing)
  let editingName = typeof existing?.name === 'string' ? existing.name : undefined
  let saving = false

  const handle = api.openDialog({
    id: CASE_DIALOG_ID,
    title: editingName === undefined ? '新建荷载工况' : `编辑荷载工况 · ${editingName}`,
    width: 660,
    height: 560,
    onClose: () => {},
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  // 两栏：左=文档里**现有工况列表**（验收要求"打开对话框就看到工况列表"），
  // 右=编辑表单。列表点击即载入该工况，新建走列表标题旁的「+ 新建」。
  const layout = el(doc, 'div', 'case-dialog-layout')
  layout.style.cssText = 'display:flex;gap:10px;align-items:flex-start;height:100%;min-height:0'
  const listHost = el(doc, 'div', 'case-list')
  listHost.style.cssText =
    'flex:0 0 190px;display:flex;flex-direction:column;gap:2px;max-height:100%;overflow:auto;' +
    'border-right:1px solid #26313d;padding-right:8px'
  const root = el(doc, 'div', 'case-dialog-root')
  root.style.cssText =
    'flex:1 1 auto;display:flex;flex-direction:column;gap:6px;overflow:auto;max-height:100%;' +
    'min-width:0;padding-right:2px'

  /* ── 名称 / 类型 ─────────────────────────────────────────────── */
  const nameInput = textInput(doc, 'case-name', draft.name)
  const typeSelect = select(doc, 'case-type', CASE_TYPE_OPTIONS, draft.type)
  root.append(fieldRow(doc, '名称', nameInput), fieldRow(doc, '类型', typeSelect))

  /* ── 荷载样式引用 ────────────────────────────────────────────── */
  const loadsHeader = el(doc, 'div', 'case-loads-header')
  loadsHeader.style.cssText = 'display:flex;align-items:center;gap:8px'
  const loadsTitle = el(doc, 'div', 'case-loads-title', '荷载样式')
  loadsTitle.style.cssText = 'color:#9fb3c6;font:12px system-ui,sans-serif'
  const addLoadButton = smallButton(doc, 'case-load-add', '+ 添加', () => {
    draft.loads = [...draft.loads, { pattern: '', factor: '1' }]
    renderLoads()
    refresh()
  })
  loadsHeader.append(loadsTitle, addLoadButton)
  const loadsHost = el(doc, 'div', 'case-loads')
  loadsHost.style.cssText = 'display:flex;flex-direction:column;gap:2px'
  root.append(loadsHeader, loadsHost)

  /* ── 初始条件 ────────────────────────────────────────────────── */
  const initialHost = el(doc, 'div', 'case-initial')
  initialHost.style.cssText = 'display:flex;flex-direction:column;gap:2px'
  const initialTitle = el(doc, 'div', 'case-initial-title', '初始条件')
  initialTitle.style.cssText = 'color:#9fb3c6;font:12px system-ui,sans-serif'
  const zero = radio(doc, 'case-initial-zero', 'case-initial', '从零开始', 'zero')
  const continuation = radio(
    doc,
    'case-initial-continue',
    'case-initial',
    '继承前置工况末态',
    'continue',
  )
  zero.input.checked = draft.initial !== 'continue'
  continuation.input.checked = draft.initial === 'continue'
  let continueSelect = el(doc, 'select', 'case-continues-from')
  const initialHint = noteLine(doc, 'case-initial-hint', '')
  const initialRow = el(doc, 'div', 'case-initial-row')
  initialRow.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap'
  initialRow.append(zero.wrapper, continuation.wrapper, continueSelect)
  initialHost.append(initialTitle, initialRow, initialHint)
  root.append(initialHost)

  /* ── 类型参数 ────────────────────────────────────────────────── */
  const paramsTitle = el(doc, 'div', 'case-params-title', '类型参数')
  paramsTitle.style.cssText =
    'color:#9fb3c6;font:12px system-ui,sans-serif;border-top:1px solid #26313d;padding-top:6px'
  const paramsHost = el(doc, 'div', 'case-params')
  paramsHost.style.cssText = 'display:flex;flex-direction:column;gap:2px'
  const paramsNote = noteLine(doc, 'case-params-note', '')
  const datalistHost = el(doc, 'div', 'case-datalists')
  root.append(paramsTitle, paramsHost, paramsNote, datalistHost)

  const errorLine = noteLine(doc, 'case-error', '')
  errorLine.style.color = '#ff9d9d'
  root.append(errorLine)
  layout.append(listHost, root)
  handle.body.append(layout)

  /* ── footer ─────────────────────────────────────────────────── */
  const footerError = el(doc, 'span', 'case-footer-error')
  footerError.style.cssText = 'flex:1 1 auto;color:#ff9d9d;font:11px/1.4 system-ui,sans-serif'
  const cancelButton = button(doc, 'case-cancel', t('dialog.cancel'), () => handle.close())
  const applyButton = button(doc, 'case-apply is-primary', t('dialog.apply'), () => {
    void save(false)
  })
  const okButton = button(doc, 'case-ok is-primary', t('dialog.ok'), () => {
    void save(true)
  })
  handle.footer.append(footerError, cancelButton, applyButton, okButton)

  /** 出错控件登记：field → 元素，供 `setInvalid` 标红。 */
  const invalidTargets = new Map()
  const bindInvalid = (field, element) => {
    if (field === undefined || typeof field !== 'string') return element
    const list = invalidTargets.get(field) ?? []
    list.push(element)
    invalidTargets.set(field, list)
    return element
  }

  /** 当前类型参数字段名 → 控件（每次重建参数面板时更新）。 */
  let paramControls = {}
  /**
   * 时程荷载行 → `{ root, error }`（每次重建参数面板时更新）。
   *
   * 行内错误在 `refresh()` 里按 `spec.timeLoads.<i>.<字段>` 落到对应行：
   * "非法行就地标红并说明"不能只靠 footer 的第一条消息。
   */
  let timeLoadRowNodes = []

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
    draft = draftFromCase(loadCase)
    editingName = typeof loadCase?.name === 'string' ? loadCase.name : undefined
    selectedName = editingName ?? null
    nameInput.value = draft.name
    typeSelect.value = draft.type
    zero.input.checked = draft.initial !== 'continue'
    continuation.input.checked = draft.initial === 'continue'
    renderList()
    renderLoads()
    renderParams()
    refresh()
  }

  /** 清空成"新建"状态（列表标题旁的「+ 新建」）。 */
  function startNewCase() {
    draft = blankCaseDraft({
      ...(typeof options.defaultName === 'string' ? { name: options.defaultName } : {}),
      ...(typeof options.defaultType === 'string' ? { type: options.defaultType } : {}),
    })
    editingName = undefined
    selectedName = null
    nameInput.value = draft.name
    typeSelect.value = draft.type
    zero.input.checked = true
    continuation.input.checked = false
    renderList()
    renderLoads()
    renderParams()
    refresh()
  }

  /**
   * 重建左侧「现有工况」列表。
   *
   * 列表只呈现**名字 + 类型**：用户要在这里认出"文档里现在有哪些工况"，
   * 参数在右侧表单里看。悬空条目（坏文档）不跳过——标题里写明名字缺失。
   */
  function renderList() {
    listHost.replaceChildren()
    const header = el(doc, 'div', 'case-list-header')
    header.style.cssText = 'display:flex;align-items:center;gap:6px;padding-bottom:2px'
    const cases = Array.isArray(currentDocument?.loadCases) ? currentDocument.loadCases : []
    const title = el(doc, 'div', 'case-list-title', `工况（${cases.length}）`)
    title.style.cssText = 'flex:1 1 auto;color:#9fb3c6;font:12px system-ui,sans-serif'
    const newButton = smallButton(doc, 'case-list-new', '+ 新建', () => startNewCase())
    header.append(title, newButton)
    listHost.append(header)
    if (cases.length === 0) {
      listHost.append(noteLine(doc, 'case-list-empty', '文档里还没有工况。'))
      return
    }
    for (const [index, loadCase] of cases.entries()) {
      const name = typeof loadCase?.name === 'string' ? loadCase.name : `（第 ${index + 1} 条无名称）`
      const row = el(doc, 'div', 'case-list-item')
      row.dataset.caseName = name
      row.style.cssText =
        'display:flex;align-items:center;gap:4px;min-height:22px;padding:1px 4px;border-radius:3px;' +
        'cursor:pointer' +
        (name === selectedName ? ';background:#17212c;outline:1px solid #2f4a63' : '')
      const nameNode = el(doc, 'span', 'case-list-item-name', name)
      nameNode.style.cssText = 'flex:1 1 auto;color:#d8e2ec;font:12px system-ui,sans-serif'
      const typeLabel =
        CASE_TYPE_LABELS[loadCase?.type] ?? String(loadCase?.type ?? '未知类型')
      const typeNode = el(doc, 'span', 'case-list-item-type', typeLabel)
      typeNode.style.cssText = 'color:#7c8b9a;font:11px system-ui,sans-serif'
      row.append(nameNode, typeNode)
      row.addEventListener('click', () => loadCaseIntoForm(loadCase))
      listHost.append(row)
    }
  }

  /** 重建荷载样式行。 */
  function renderLoads() {
    loadsHost.replaceChildren()
    const patternNames = [...patternNamesOf(currentDocument)]
    for (let index = 0; index < draft.loads.length; index += 1) {
      const row = draft.loads[index] ?? { pattern: '', factor: '1' }
      const rowNode = el(doc, 'div', `case-load-row case-load-row-${index}`)
      rowNode.style.cssText = 'display:flex;align-items:center;gap:6px'
      const choices = patternNames.map((patternName) => ({
        value: patternName,
        label: patternName,
      }))
      // 悬空引用（文档里已没有该样式）必须仍然显示，否则用户会以为它是空白行。
      if (row.pattern !== '' && !patternNames.includes(row.pattern)) {
        choices.unshift({ value: row.pattern, label: `${row.pattern}（不在文档中）` })
      }
      const patternSelect = select(
        doc,
        `case-load-pattern case-load-pattern-${index}`,
        choices,
        row.pattern,
      )
      patternSelect.style.minWidth = '160px'
      bindInvalid(`loads[${index}].pattern`, patternSelect)
      const updatePattern = () => {
        draft.loads[index] = { ...draft.loads[index], pattern: patternSelect.value }
        refresh()
      }
      patternSelect.addEventListener('input', updatePattern)
      patternSelect.addEventListener('change', updatePattern)
      const factorInput = numberInput(doc, `case-load-factor case-load-factor-${index}`, row.factor)
      factorInput.style.width = '80px'
      bindInvalid(`loads[${index}].factor`, factorInput)
      factorInput.addEventListener('input', () => {
        draft.loads[index] = { ...draft.loads[index], factor: factorInput.value }
        refresh()
      })
      const removeButton = smallButton(
        doc,
        `case-load-remove case-load-remove-${index}`,
        '×',
        () => {
          draft.loads = draft.loads.filter((_item, at) => at !== index)
          renderLoads()
          refresh()
        },
        `删除第 ${index + 1} 条样式引用`,
      )
      removeButton.style.color = '#ff9d9d'
      rowNode.append(patternSelect, factorInput, removeButton)
      loadsHost.append(rowNode)
    }
    if (draft.loads.length === 0) {
      loadsHost.append(noteLine(doc, 'case-load-empty', '还没有引用任何荷载样式。'))
    }
  }

  /** 重建「继续自」下拉：只列**文档里已存在的工况**，并排除自己。 */
  function renderContinueOptions(currentValue) {
    const current = typeof currentValue === 'string' ? currentValue : ''
    const selfName = nameInput.value.trim()
    const known = casesByName(currentDocument)
    const choices = [{ value: '', label: '— 选择前置工况 —' }]
    for (const [name, loadCase] of known) {
      if (name === selfName) continue
      const suffix = `（${CASE_TYPE_LABELS[loadCase?.type] ?? String(loadCase?.type)}）`
      choices.push({ value: name, label: `${name}${suffix}` })
    }
    // 当前值不在列表里（文档被外部改过 / 名称刚改）→ 保留一个「不在文档中」选项：
    // 静默清空会让用户以为"从来没选过"，而校验又会报"请选择前置工况"。
    if (current !== '' && !choices.some((choice) => choice.value === current)) {
      choices.push({ value: current, label: `${current}（不在文档中）` })
    }
    continueSelect.replaceChildren()
    for (const choice of choices) {
      const option = el(doc, 'option', '', choice.label)
      option.value = choice.value
      continueSelect.append(option)
    }
    continueSelect.value = current
  }

  /** `datalist` 候选：只列给定类型的工况（参考工况 / 模态工况的合法来源）。 */
  function caseSuggestions(types) {
    return [...casesByName(currentDocument).values()]
      .filter((loadCase) => types.includes(loadCase?.type))
      .map((loadCase) => loadCase.name)
  }

  /** 重建类型参数。 */
  function renderParams() {
    paramsHost.replaceChildren()
    paramControls = {}
    const type = draft.type
    const add = (row) => paramsHost.append(row)
    const paramKey = (field) => field.replace(/^spec\./, '')
    const classNameOf = (field) => `case-param-${field.replace(/[^a-z0-9]+/gi, '-')}`

    const addNumber = (field, label, value, unit) => {
      const input = numberInput(doc, classNameOf(field), value)
      bindInvalid(field, input)
      input.addEventListener('input', () => {
        draft.params[paramKey(field)] = input.value
        refresh()
      })
      paramControls[paramKey(field)] = input
      add(fieldRow(doc, label, input, unit))
      return input
    }
    const addSelect = (field, label, choices, value, afterChange) => {
      const control = select(doc, classNameOf(field), choices, value)
      control.addEventListener('change', () => {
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
      add(fieldRow(doc, label, control))
      return control
    }
    const addText = (field, label, value, placeholder) => {
      const input = textInput(doc, classNameOf(field), value)
      if (placeholder !== undefined) input.placeholder = placeholder
      bindInvalid(field, input)
      input.addEventListener('input', () => {
        draft.params[paramKey(field)] = input.value
        refresh()
      })
      paramControls[paramKey(field)] = input
      add(fieldRow(doc, label, input))
      return input
    }
    const addDatalistText = (field, label, value, names) => {
      const list = el(doc, 'datalist', `case-datalist-${paramKey(field)}`)
      list.id = `${CASE_DIALOG_ID}-${paramKey(field)}`
      for (const name of names) {
        const option = el(doc, 'option', '', name)
        option.value = name
        list.append(option)
      }
      datalistHost.append(list)
      const input = textInput(doc, classNameOf(field), value)
      input.setAttribute('list', list.id)
      input.placeholder = names.length === 0 ? '（文档里还没有可用工况）' : '选择或输入工况名'
      bindInvalid(field, input)
      input.addEventListener('input', () => {
        draft.params[paramKey(field)] = input.value
        refresh()
      })
      paramControls[paramKey(field)] = input
      add(fieldRow(doc, label, input))
      return input
    }
    const addTextArea = (field, label, value, rows, placeholder) => {
      const block = el(doc, 'div', `case-param-block case-param-block-${paramKey(field)}`)
      block.style.cssText = 'display:flex;flex-direction:column;gap:2px'
      const caption = el(doc, 'span', 'case-param-caption', label)
      caption.style.cssText = 'color:#9fb3c6;font:12px system-ui,sans-serif'
      const area = el(doc, 'textarea', classNameOf(field))
      area.value = value
      area.rows = rows
      area.placeholder = placeholder ?? ''
      area.style.cssText = 'width:100%;min-height:60px;font:12px/1.5 ui-monospace,monospace'
      bindInvalid(field, area)
      area.addEventListener('input', () => {
        draft.params[paramKey(field)] = area.value
        refresh()
      })
      paramControls[paramKey(field)] = area
      block.append(caption, area)
      add(block)
      return area
    }

    /**
     * 时程荷载的结构化编辑器（施加点 / 方向 / 波形 / a,b,c）。
     *
     * 为什么不用一行文本：`结点 自由度 类型 a` 的格式要求用户自己去派生结果里
     * 查结点号，而结点号会随增删构件重新编号——那不是用户可以稳定维护的输入。
     * 构件下拉取自文档 `members`，显示 `#id 类型 起点→终点`；波形切换时只显示
     * 该波形真正用到的参数（const 只要 a；linear 要 a,b；trig 要 a,b,c）。
     */
    const addTimeLoadEditor = () => {
      const block = el(doc, 'div', 'case-param-block case-param-block-timeLoads')
      block.style.cssText = 'display:flex;flex-direction:column;gap:4px'
      const caption = el(doc, 'span', 'case-param-caption', '时间序列荷载（施加点 = 构件端点）')
      caption.style.cssText = 'color:#9fb3c6;font:12px system-ui,sans-serif'
      block.append(caption)

      const rows = Array.isArray(draft.params.timeLoads) ? draft.params.timeLoads : []
      timeLoadRowNodes = []
      const members = memberChoicesOf(currentDocument)
      const memberValues = new Set(members.map((choice) => choice.value))
      const rowsHost = el(doc, 'div', 'case-th-rows')
      rowsHost.style.cssText = 'display:flex;flex-direction:column;gap:4px'

      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index] ?? {}
        const rowNode = el(doc, 'div', `case-th-row case-th-row-${index}`)
        rowNode.style.cssText =
          'display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:3px 4px;' +
          'border:1px solid #26313d;border-radius:4px;background:#0d1218'

        // 施加构件：文档 members；当前值不在文档里时保留一个"不在文档中"选项，
        // 否则用户会看到空白下拉、以为这条荷载没有施加点。
        const choices = [{ value: '', label: '— 选择构件 —' }, ...members]
        if (typeof row.member === 'string' && row.member !== '' && !memberValues.has(row.member)) {
          choices.push({ value: row.member, label: `#${row.member}（不在文档中）` })
        }
        const memberSelect = select(
          doc,
          `case-th-member case-th-member-${index}`,
          choices,
          typeof row.member === 'string' ? row.member : '',
        )
        memberSelect.style.minWidth = '200px'
        bindInvalid(`spec.timeLoads.${index}.member`, memberSelect)
        const updateMember = () => {
          draft.params.timeLoads[index] = { ...draft.params.timeLoads[index], member: memberSelect.value }
          refresh()
        }
        memberSelect.addEventListener('change', updateMember)

        const endSelect = select(
          doc,
          `case-th-end case-th-end-${index}`,
          [
            { value: 'i', label: 'i 端（起点）' },
            { value: 'j', label: 'j 端（终点）' },
          ],
          row.end === 'i' ? 'i' : 'j',
        )
        endSelect.style.width = '96px'
        bindInvalid(`spec.timeLoads.${index}.end`, endSelect)
        endSelect.addEventListener('change', () => {
          draft.params.timeLoads[index] = { ...draft.params.timeLoads[index], end: endSelect.value }
          refresh()
        })

        const dofChoices = TIME_SERIES_DOF_LABELS.map((label, dof) => ({
          value: String(dof),
          label,
        }))
        const dofSelect = select(
          doc,
          `case-th-dof case-th-dof-${index}`,
          dofChoices,
          typeof row.dof === 'string' ? row.dof : '',
        )
        dofSelect.style.width = '64px'
        bindInvalid(`spec.timeLoads.${index}.dof`, dofSelect)
        dofSelect.addEventListener('change', () => {
          draft.params.timeLoads[index] = { ...draft.params.timeLoads[index], dof: dofSelect.value }
          refresh()
        })

        const kindSelect = select(
          doc,
          `case-th-kind case-th-kind-${index}`,
          TIME_SERIES_KIND_OPTIONS,
          row.kind === 'linear' || row.kind === 'trig' ? row.kind : 'const',
        )
        kindSelect.style.width = '150px'
        bindInvalid(`spec.timeLoads.${index}.kind`, kindSelect)
        kindSelect.addEventListener('change', () => {
          draft.params.timeLoads[index] = {
            ...draft.params.timeLoads[index],
            kind: kindSelect.value,
          }
          // 波形决定显示哪些参数：重建参数面板（不是每次按键，只在切换时）。
          renderParams()
          refresh()
        })

        const kind = kindSelect.value
        const numberFor = (key, width, placeholder) => {
          const input = numberInput(
            doc,
            `case-th-${key} case-th-${key}-${index}`,
            typeof row[key] === 'string' ? row[key] : '',
          )
          input.style.width = width
          input.placeholder = placeholder
          bindInvalid(`spec.timeLoads.${index}.${key}`, input)
          input.addEventListener('input', () => {
            draft.params.timeLoads[index] = { ...draft.params.timeLoads[index], [key]: input.value }
            refresh()
          })
          return input
        }

        const parts = [memberSelect, endSelect, dofSelect, kindSelect]
        parts.push(numberFor('a', '82px', 'a (N)'))
        if (kind === 'linear') parts.push(numberFor('b', '82px', 'b (1/s)'))
        if (kind === 'trig') {
          parts.push(numberFor('b', '92px', '周期 b (s)'))
          parts.push(numberFor('c', '82px', '相位 c (rad)'))
        }

        // 旧文档的结点号备忘：不参与编辑，但要让用户看到"这条荷载原来按结点号施加"。
        if (typeof row.node === 'string' && row.node !== '') {
          const memo = el(doc, 'span', `case-th-node case-th-node-${index}`, `旧结点 #${row.node}`)
          memo.title =
            '这条荷载来自旧文档（按派生结点号施加，不是构件端点）。' +
            '保存时会带上这个结点号作备忘：若当前构件端点解析出的结点号与它不同，结果会提示"映射变化"。'
          memo.style.cssText = 'color:#7c8b9a;font:11px system-ui,sans-serif'
          parts.push(memo)
        }

        const removeButton = smallButton(
          doc,
          `case-th-remove case-th-remove-${index}`,
          '×',
          () => {
            draft.params.timeLoads = draft.params.timeLoads.filter((_item, at) => at !== index)
            renderParams()
            refresh()
          },
          `删除第 ${index + 1} 条时程荷载`,
        )
        removeButton.style.color = '#ff9d9d'
        parts.push(removeButton)
        rowNode.append(...parts)

        const errorNode = noteLine(doc, `case-th-error case-th-error-${index}`, '')
        errorNode.style.cssText = 'flex-basis:100%;color:#ff9d9d;font:11px/1.4 system-ui,sans-serif'
        errorNode.style.display = 'none'
        rowNode.append(errorNode)
        timeLoadRowNodes[index] = { root: rowNode, error: errorNode }
        rowsHost.append(rowNode)
      }

      block.append(rowsHost)

      if (rows.length === 0) {
        block.append(
          noteLine(
            doc,
            'case-th-empty',
            '还没有时程荷载：点「+ 添加时程荷载」，选择施加构件端点、方向与波形。',
          ),
        )
      }

      const addButton = smallButton(doc, 'case-th-add', '+ 添加时程荷载', () => {
        if (!Array.isArray(draft.params.timeLoads)) draft.params.timeLoads = []
        draft.params.timeLoads.push(blankTimeLoadRow(currentDocument?.members))
        renderParams()
        refresh()
      })
      addButton.style.alignSelf = 'flex-start'
      block.append(addButton)
      add(block)
    }

    // 参数面板只在**类型切换**时重建（不是每次按键），所以 datalist 一起重建。
    datalistHost.replaceChildren()

    switch (type) {
      case 'linear-static':
        paramsNote.textContent = '线性静力没有专属参数：荷载与系数由上面的样式引用决定。'
        break
      case 'nonlinear-static':
        addNumber('spec.numSteps', '加载步数', draft.params.numSteps)
        addNumber('spec.tolerance', '收敛容差', draft.params.tolerance)
        addNumber('spec.maxIterations', '迭代上限', draft.params.maxIterations)
        addSelect(
          'spec.loadApplication',
          '荷载施加',
          LOAD_APPLICATION_OPTIONS,
          draft.params.loadApplication,
        )
        addSelect('spec.solution', '求解策略', NONLINEAR_SOLUTION_OPTIONS, draft.params.solution)
        paramsNote.textContent =
          'P-Δ / 弧长法的子参数沿用求解契约缺省值；需要改细分参数时请用工具表写入 JSON。'
        break
      case 'modal':
        addNumber('spec.numModes', '模态阶数', draft.params.numModes)
        addSelect('spec.massSource', '质量源', MASS_SOURCE_OPTIONS, draft.params.massSource)
        addSelect('spec.method', '提取方法', MODAL_METHOD_OPTIONS, draft.params.method)
        paramsNote.textContent = '模态是整体特征值分析：它不按荷载工况给出位移结果。'
        break
      case 'buckling':
        addNumber('spec.numModes', '屈曲阶数', draft.params.numModes)
        addDatalistText(
          'spec.referenceCase',
          '参考工况',
          draft.params.referenceCase,
          caseSuggestions(['linear-static', 'nonlinear-static']),
        )
        paramsNote.textContent =
          '屈曲因子 = 临界荷载 ÷ 参考工况荷载。参考工况必须是线性静力或非线性静力。'
        break
      case 'time-history':
        addSelect(
          'spec.linearity',
          '线性性',
          TIME_HISTORY_LINEARITY_OPTIONS,
          draft.params.linearity,
        )
        addSelect(
          'spec.thMethod',
          '积分方法',
          TIME_HISTORY_METHOD_OPTIONS,
          draft.params.thMethod,
          // 模态叠加要引用模态工况：方法一改，参数面板必须重建才能出现那个字段。
          () => {},
        )
        if (draft.params.thMethod === 'modal') {
          addDatalistText(
            'spec.modalCase',
            '模态工况',
            draft.params.modalCase,
            caseSuggestions(['modal']),
          )
        }
        addNumber('spec.dt', '时间步长', draft.params.dt, 's')
        addNumber('spec.steps', '步数', draft.params.steps)
        addTimeLoadEditor()
        paramsNote.textContent =
          '施加点用**构件端点**（稳定文档实体）：结点号会随增删构件重新编号，所以不再按结点号施荷。' +
          '线性时程禁止续算；非线性直接积分 / FNA 才可继承认工况末态（ADR-0024 §3）。'
        break
      case 'response-spectrum':
        addDatalistText(
          'spec.modalCase',
          '模态工况',
          draft.params.modalCase,
          caseSuggestions(['modal']),
        )
        addSelect(
          'spec.combination',
          '振型组合',
          SPECTRUM_COMBINATION_OPTIONS,
          draft.params.combination,
        )
        addNumber('spec.damping', '阻尼比', draft.params.damping)
        addSelect(
          'spec.spectrumKind',
          '谱数据',
          [
            ...SPECTRUM_KIND_OPTIONS,
            { value: 'reference', label: '具名谱函数（reference）' },
          ],
          draft.params.spectrumKind,
        )
        if (draft.params.spectrumKind === 'reference') {
          addText('spec.spectrumName', '谱函数名', draft.params.spectrumName)
        } else {
          addSelect(
            'spec.spectrumInterpolation',
            '插值方式',
            SPECTRUM_INTERPOLATION_OPTIONS,
            draft.params.spectrumInterpolation,
          )
          addTextArea(
            'spec.spectrumText',
            '谱点列（每行：周期 谱值；周期严格升序）',
            draft.params.spectrumText,
            4,
            '0.1 2.5\n0.5 1.2\n1.0 0.6',
          )
        }
        paramsNote.textContent =
          '本平台只认「点列 + 插值 + 量纲」，不内置规范谱；规范谱由规范插件生成后导入。'
        break
      case 'staged-construction':
        addTextArea(
          'spec.stagesText',
          '阶段序列（JSON：每个阶段 { name, activates?, deactivates?, loads? }，数组顺序 = 施工顺序）',
          draft.params.stagesText,
          8,
        )
        paramsNote.textContent =
          '阶段只写**增量**：activates = 本阶段新增激活的构件 id，loads = 本阶段新增荷载样式。'
        break
      default:
        paramsNote.textContent = '该类型尚未实现，不能设置参数。'
        break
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
      entry.error.style.display = 'none'
      entry.root.style.borderColor = '#26313d'
      entry.root.style.outline = ''
    }
    for (const error of errors) {
      const match = /^spec\.timeLoads\.(\d+)(?:\.|$)/.exec(error.field)
      if (match === null) continue
      const index = Number(match[1])
      const entry = timeLoadRowNodes[index]
      if (entry === undefined || entry === null) continue
      entry.root.style.borderColor = '#e05c5c'
      entry.root.style.outline = '1px solid rgba(224, 92, 92, 0.35)'
      if (entry.error.textContent === '') {
        entry.error.textContent = error.message
        entry.error.style.display = 'block'
      }
    }
  }

  /**
   * 重画 + 重新校验。
   *
   * `refresh()` 是**唯一**写界面状态的地方：任何输入变化、类型切换、初始条件
   * 切换都走它，避免出现"某个分支忘了更新按钮 / 红框"。
   */
  function refresh() {
    const before = readDraft()
    const typeChanged = before.type !== draft.type
    draft = before
    if (typeChanged) renderParams()
    renderContinueOptions(draft.continuesFrom)

    const policy = continuationPolicy(draft.type, draft.params)
    zero.input.disabled = false
    continuation.input.disabled = !policy.allowed
    continueSelect.disabled = !policy.allowed || draft.initial !== 'continue'
    initialHint.textContent = policy.allowed
      ? '继承时本工况荷载是**增量**：位移 / 应力 / 内力 / 非线性历史从前置工况末态继续。'
      : policy.reason

    const errors = caseDraftErrors(draft, currentDocument, { editingName })
    const messageOfField = new Map()
    for (const error of errors) {
      if (!messageOfField.has(error.field)) messageOfField.set(error.field, error.message)
    }
    for (const elements of invalidTargets.values()) {
      for (const element of elements) setInvalid(element, false)
    }
    setInvalid(nameInput, messageOfField.has('name'))
    setInvalid(typeSelect, messageOfField.has('type'))
    setInvalid(continuation.input, messageOfField.has('continuesFrom'))
    setInvalid(continueSelect, messageOfField.has('continuesFrom'))
    for (const [field, elements] of invalidTargets) {
      if (!messageOfField.has(field)) continue
      for (const element of elements) setInvalid(element, true)
    }
    paintTimeLoadErrors(errors)
    const first = errors[0]
    errorLine.textContent = first === undefined ? '' : first.message
    errorLine.title = errors.map((error) => error.message).join('\n')
    applyButton.disabled = saving || errors.length > 0
    okButton.disabled = saving || errors.length > 0
    applyButton.textContent = saving ? t('workbench.dialog.saving') : t('dialog.apply')
    okButton.textContent = saving ? t('workbench.dialog.saving') : t('dialog.ok')
    return errors
  }

  zero.input.addEventListener('change', () => {
    draft.initial = 'zero'
    refresh()
  })
  continuation.input.addEventListener('change', () => {
    draft.initial = 'continue'
    refresh()
  })
  continueSelect.addEventListener('change', () => {
    draft.continuesFrom = continueSelect.value
    refresh()
  })
  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value
    refresh()
  })
  // 注意：**不要**在这里先写 `draft.type`。`refresh()` 靠"读回的草稿 vs 旧草稿"
  // 判断类型是否切换（切换要重建参数面板）；提前写进去会让 diff 永远为 false，
  // 参数面板停在旧类型的字段上。读取一律由 `readDraft()` 做。
  typeSelect.addEventListener('change', () => refresh())

  /**
   * 保存。`closeAfter` = 「确定」true / 「应用」false。
   *
   * 服务端错误在 footer 原样显示、**不关窗**：用户需要看到"哪条引用悬空"并就地
   * 修好。成功后「应用」把窗口切成"编辑刚保存的工况"，连续修改时不会重复新建。
   */
  async function save(closeAfter) {
    if (saving) return
    const errors = refresh()
    if (errors.length > 0) return
    saving = true
    footerError.textContent = ''
    refresh()
    let definition
    try {
      definition = buildCaseDefinition(draft)
    } catch (error) {
      footerError.textContent = messageOf(error)
      saving = false
      refresh()
      return
    }
    const body =
      editingName === undefined
        ? { action: 'create', loadCase: definition }
        : { action: 'update', caseName: editingName, loadCase: definition }
    let result
    try {
      result = await source.saveCase(body)
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    saving = false
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      footerError.textContent = result?.error?.message ?? '保存失败，但服务端没有给出原因。'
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
    const savedName = result.caseName ?? definition.name
    editingName = savedName
    draft.originalType = definition.type
    draft.originalSpec = definition.spec
    try {
      currentDocument = source.document()
    } catch {
      // 读不到不影响保存结果；下一次事件会重读。
    }
    options.onSaved?.(savedName)
    api.setStatus?.(`已保存荷载工况「${savedName}」（Ctrl+Z 撤销）`)
    selectedName = savedName
    renderList()
    try {
      handle.setTitleSuffix(el(doc, 'span', 'case-saved-mark', closeAfter ? '' : '已保存（未关闭）'))
    } catch (error) {
      console.warn('[bio-workbench-client] 工况窗口标题标记失败', error)
    }
    if (closeAfter) {
      handle.close()
      return
    }
    refresh()
  }

  // 首屏：渲染控件 → 参数 → 校验。`readDraft` 先跑一遍把草稿值写进控件。
  draft = readDraft()
  renderList()
  renderLoads()
  renderParams()
  refresh()

  return handle
}
