/**
 * 定义对话框的**纯函数层**（v8：材料对象 + 截面 parts）。
 *
 * 与 DOM 分开（`definitions-dialog.js` 只负责把这里的结果摆成输入框），
 * 这样"哪一格非法、错误文案是什么、模板有哪些字段"可以不用 DOM 直接断言，
 * 也保证**校验只有一份**：对话框的红框与保存前的本地检查用同一套规则，
 * 服务端（`examples/bio-demo-web/src/definitions.ts`）再按 v8 文档校验器兜底。
 *
 * ## v8 口径（ADR-0059）
 *
 * - 材料是独立对象：`{ name, kind, grade?, elastic: { E(kPa), nu, density(kN/m³),
 *   alpha? }, design?: { fc/ft/fy/fu/fcu/ft0/fc0/fm/fv(kPa) } }`；
 * - 截面是 **parts 组合**：框架 `{ family:'frame', kind:'uniform'|'composite',
 *   parts, composite? }`、面 `{ family:'surface', kind:'uniform', parts, thickness }`、
 *   体块 `{ family:'solid', materialId }`；
 * - 构件只引用截面（`sectionId` 字符串），**没有** `materialId`。
 *
 * ## 单位
 *
 * 文档 v8：长度 m、E kPa、density kN/m³、强度 kPa。
 * 界面按工程习惯：E **GPa**、density **kN/m³**、强度 **MPa**、截面尺寸 **m**
 * （面厚度 **mm**）。换算只在本文件发生，对话框不许自己乘 1e6。
 *
 * ## 模板
 *
 * P1 只做**固定模板**：uniform 单 part 的十种形状 + SRC / CFST 两个组合模板。
 * 模板给出 part 的先后、role 与字段；用户改字段值 / 材料，不能增删 part。
 * 这覆盖 P1 的目标，又不会把"任意 part 列表编辑器"的复杂度带进来；将来
 * 需要自定义组合时再加 part 列表，校验函数（`validateSectionDraft`）已经是
 * 按 parts 数组写的，不需要重写。
 *
 * `polygon`（v7 自定义轮廓）在 v8 没有 part 表达，**显式不支持**：读取到
 * `shape:'polygon'` 的截面时草稿标 `unsupported`，对话框给可操作提示，不静默
 * 当矩形。
 */

import { t } from './i18n.js'
import { uniqueDefinitionName } from './definition-defaults.js'
import {
  frameSectionDerived,
  materialSummary,
  partLabel,
  sectionMaterialName,
  sectionMaterialsOf,
} from './section-summary.js'
import { formatNumber } from './units.js'

/* ─────────────────────────── 单位 ─────────────────────────── */

/** GPa → kPa（v8 的 E 用 kPa）。 */
export const E_GPA_TO_KPA = 1e6

/** MPa → kPa（v8 的 design 强度用 kPa）。 */
export const STRESS_MPA_TO_KPA = 1e3

/** v8 材料种类（顺序即下拉顺序）。 */
export const MATERIAL_KIND_OPTIONS = [
  { value: 'concrete', get label() { return t('workbench.material.concrete') } },
  { value: 'steel', get label() { return t('workbench.material.steel') } },
  { value: 'rebar', get label() { return t('workbench.material.rebar') } },
  { value: 'aluminum', get label() { return t('workbench.material.aluminum') } },
  { value: 'timber', get label() { return t('workbench.material.timber') } },
  { value: 'other', get label() { return t('workbench.material.other') } },
]

/** 定义类别（三个入口 / 三个端点）。 */
export const SECTION_KIND_OPTIONS = [
  { value: 'frame', get label() { return t('workbench.definitions.frame-section') } },
  { value: 'surface', get label() { return t('workbench.definitions.surface-section') } },
  { value: 'solid', get label() { return t('workbench.definitions.solid-section') } },
  { value: 'cable', get label() { return t('workbench.definitions.cable-section') } },
]

/** v8 材料种类 → part 默认角色（role 与 kind 的兼容表见 ADR-0059）。 */
export function defaultRoleOfKind(kind) {
  switch (kind) {
    case 'concrete':
      return 'concrete'
    case 'steel':
      return 'steel'
    case 'rebar':
      return 'rebar'
    case 'timber':
    default:
      return 'other'
  }
}

/** 角色 → 允许的材料 kind（与校验器 `ROLE_ALLOWED_MATERIAL_KINDS` 同口径）。 */
const ROLE_ALLOWED_KINDS = Object.freeze({
  concrete: ['concrete'],
  steel: ['steel'],
  tube: ['steel'],
  rebar: ['rebar'],
  other: ['concrete', 'steel', 'rebar', 'aluminum', 'timber', 'other'],
})

/** 材料能否用于某个 part 角色。 */
export function roleAllowsMaterialKind(role, kind) {
  const allowed = ROLE_ALLOWED_KINDS[role]
  return allowed === undefined ? true : allowed.includes(kind)
}

/** 该角色可用的材料（对话框下拉过滤；空清单时显示"先建材料"）。 */
export function materialsForRole(materials, role) {
  const list = Array.isArray(materials) ? materials : []
  return list.filter(
    (material) =>
      material !== null &&
      typeof material === 'object' &&
      roleAllowsMaterialKind(role, material.kind),
  )
}

/**
 * 材料设计强度字段（按 kind 显隐）。
 *
 * 混凝土看 fc / ft / fcu；钢 / 钢筋 / 铝合金看 fy / fu；木材看顺纹
 * ft0 / fc0 与抗弯 fm / 抗剪 fv。全部可选（规范插件也能按牌号查表），
 * 填了就必须是非负数 MPa。
 */
export const DESIGN_FIELDS = Object.freeze({
  fc: { get label() { return t('workbench.defs.field.fc') }, kind: 'concrete' },
  ft: { get label() { return t('workbench.defs.field.ft') }, kind: 'concrete' },
  fcu: { get label() { return t('workbench.defs.field.fcu') }, kind: 'concrete' },
  fy: { get label() { return t('workbench.defs.field.fy') }, kind: 'metal' },
  fu: { get label() { return t('workbench.defs.field.fu') }, kind: 'metal' },
  ft0: { get label() { return t('workbench.defs.field.ft0') }, kind: 'timber' },
  fc0: { get label() { return t('workbench.defs.field.fc0') }, kind: 'timber' },
  fm: { get label() { return t('workbench.defs.field.fm') }, kind: 'timber' },
  fv: { get label() { return t('workbench.defs.field.fv') }, kind: 'timber' },
})

/** 某材料种类在界面上应显示的设计强度字段。 */
export function designFieldKeysOfKind(kind) {
  switch (kind) {
    case 'concrete':
      return ['fc', 'ft', 'fcu']
    case 'timber':
      return ['ft0', 'fc0', 'fm', 'fv']
    case 'other':
      return []
    default:
      return ['fy', 'fu']
  }
}

/* ─────────────────────────── 数值 ─────────────────────────── */

/**
 * 输入框文本 → 数字；空串 / 非数一律 `NaN`。
 *
 * **不把空串当 0**：`Number('')` 是 0，那会让"没填 E"通过"E ≥ 0"的校验。
 */
export function parseNumberText(text) {
  if (typeof text !== 'string') return Number.NaN
  const trimmed = text.trim()
  if (trimmed === '') return Number.NaN
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : Number.NaN
}

function isPositiveFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function optionalNumber(text) {
  if (typeof text !== 'string' || text.trim() === '') return { state: 'empty' }
  const value = parseNumberText(text)
  if (!Number.isFinite(value)) return { state: 'invalid' }
  return { state: 'value', value }
}

function optionalPositiveNumber(text) {
  if (typeof text !== 'string' || text.trim() === '') return { state: 'empty' }
  const value = parseNumberText(text)
  if (!Number.isFinite(value) || value <= 0) return { state: 'invalid' }
  return { state: 'value', value }
}

/** 科学计数法的紧凑写法：`2.133e-3`（去掉尾随零与 `e+` 的加号）。 */
function trimExponential(text) {
  const [mantissa, exponent] = text.split('e')
  if (exponent === undefined) return text
  const trimmed = mantissa.includes('.') ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa
  const normalisedExponent = exponent.startsWith('+') ? exponent.slice(1) : exponent
  return `${trimmed}e${normalisedExponent}`
}

/**
 * 截面特性 / 派生量的显示格式：小量级用科学计数法（`2.133e-3`），常规量级用
 * 6 位有效数字。截面特性横跨 1e-6～1e9 几个量级，固定小数位会让小量变成一串 0。
 */
export function formatSectionValue(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (Object.is(value, -0) || value === 0) return '0'
  const abs = Math.abs(value)
  if (abs < 0.01 || abs >= 1e5) return trimExponential(value.toExponential(3))
  return formatNumber(value, 6)
}

/* ─────────────────────────── 材料草稿 ─────────────────────────── */

/** 新建材料时的初始草稿。 */
export function blankMaterialDraft(kind = 'concrete') {
  return {
    name: '',
    kind,
    grade: '',
    E: '',
    nu: '',
    density: '',
    alpha: '',
    fc: '',
    ft: '',
    fcu: '',
    fy: '',
    fu: '',
    ft0: '',
    fc0: '',
    fm: '',
    fv: '',
  }
}

/**
 * 各材料种类的常用初始化参数（界面单位：E=GPa、density=kN/m³）。
 *
 * 这些只是新建后的起点，最终仍以用户确认的值为准；设计强度等可选字段
 * 保持空值，让规范插件或用户按项目补充。
 */
export function materialKindDefaults(kind = 'concrete') {
  switch (kind) {
    case 'steel':
      return { grade: 'Q355', E: '206', nu: '0.3', density: '78.5' }
    case 'rebar':
      return { grade: 'HRB400', E: '200', nu: '0.3', density: '78.5' }
    case 'aluminum':
      return { grade: '6061-T6', E: '70', nu: '0.33', density: '27' }
    case 'timber':
      return { grade: 'TC17', E: '10', nu: '0.35', density: '5' }
    case 'other':
      return { grade: '', E: '1', nu: '0.3', density: '0' }
    case 'concrete':
    default:
      return { grade: 'C30', E: '30', nu: '0.2', density: '25' }
  }
}

/** 新建材料：名称唯一 + 按种类填入常用默认参数，打开即可保存。 */
export function newMaterialDraft(kind = 'concrete', options = {}) {
  const nextKind = MATERIAL_KIND_OPTIONS.some((item) => item.value === kind) ? kind : 'concrete'
  return {
    ...blankMaterialDraft(nextKind),
    name: uniqueDefinitionName(t('workbench.default-name.material'), options.existingNames),
    ...materialKindDefaults(nextKind),
  }
}

/**
 * 切换材料种类时更新仍等于旧种类默认值的字段；用户手改过的值不覆盖。
 * 设计强度字段不在默认值内，切换时只改变显隐，不擅自填值。
 */
export function applyMaterialKindDefaults(draft, previousKind, nextKind) {
  const from = materialKindDefaults(previousKind)
  const to = materialKindDefaults(nextKind)
  for (const key of ['grade', 'E', 'nu', 'density']) {
    const current = typeof draft[key] === 'string' ? draft[key].trim() : ''
    if (current === '' || current === from[key]) draft[key] = to[key]
  }
  return draft
}

/** v8 材料 → 草稿（E kPa → GPa、design kPa → MPa）。 */
export function materialDraftOf(material) {
  const source = material ?? {}
  const elastic = source.elastic ?? {}
  const design = source.design ?? {}
  const gpa = (value) =>
    typeof value === 'number' && Number.isFinite(value) ? formatSectionValue(value / E_GPA_TO_KPA) : ''
  const mpa = (value) =>
    typeof value === 'number' && Number.isFinite(value)
      ? formatSectionValue(value / STRESS_MPA_TO_KPA)
      : ''
  return {
    name: typeof source.name === 'string' ? source.name : '',
    kind:
      typeof source.kind === 'string' && MATERIAL_KIND_OPTIONS.some((item) => item.value === source.kind)
        ? source.kind
        : 'concrete',
    grade: typeof source.grade === 'string' ? source.grade : '',
    E: gpa(elastic.E),
    nu: typeof elastic.nu === 'number' && Number.isFinite(elastic.nu) ? String(elastic.nu) : '',
    density:
      typeof elastic.density === 'number' && Number.isFinite(elastic.density)
        ? formatSectionValue(elastic.density)
        : '',
    alpha:
      typeof elastic.alpha === 'number' && Number.isFinite(elastic.alpha)
        ? formatSectionValue(elastic.alpha)
        : '',
    fc: mpa(design.fc),
    ft: mpa(design.ft),
    fcu: mpa(design.fcu),
    fy: mpa(design.fy),
    fu: mpa(design.fu),
    ft0: mpa(design.ft0),
    fc0: mpa(design.fc0),
    fm: mpa(design.fm),
    fv: mpa(design.fv),
  }
}

/** `[复制]`：以当前草稿为模板新建（名字加 `-副本`，不复制 id）。 */
export function copyMaterialDraft(draft) {
  const base = typeof draft.name === 'string' ? draft.name.trim() : ''
  return { ...draft, name: base === '' ? t('workbench.auto.5fcc2a3cb9') : t('workbench.auto.890002e9bb', { p0: base }) }
}

/**
 * 校验材料草稿 → v8 材料对象（去掉 id）。
 *
 * @param {object} draft
 * @param {{materials?: readonly object[], selfId?: string}} options
 * @returns {{errors: {field:string,message:string}[], values?: object}}
 */
export function validateMaterialDraft(draft, options = {}) {
  const errors = []
  const materials = Array.isArray(options.materials) ? options.materials : []
  const selfId = options.selfId

  const name = typeof draft.name === 'string' ? draft.name.trim() : ''
  if (name === '') {
    errors.push({ field: 'name', message: t('workbench.auto.0d57561b62') })
  } else if (materials.some((item) => item?.id !== selfId && item?.name?.trim() === name)) {
    errors.push({ field: 'name', message: t('workbench.auto.17c6cb1e68', { p0: name }) })
  }

  const kind = draft.kind
  if (!MATERIAL_KIND_OPTIONS.some((item) => item.value === kind)) {
    errors.push({
      field: 'kind',
      message: t('workbench.auto.af0593d450', { p0: MATERIAL_KIND_OPTIONS.map((item) => item.label).join(' / ') }),
    })
  }

  const grade = typeof draft.grade === 'string' ? draft.grade.trim() : ''
  if (grade !== '' && kind === '') {
    errors.push({ field: 'grade', message: t('workbench.auto.a70bc74685') })
  }

  const eGpa = parseNumberText(draft.E)
  if (typeof draft.E !== 'string' || draft.E.trim() === '') {
    errors.push({ field: 'E', message: t('workbench.auto.d279f989ce') })
  } else if (!isPositiveFinite(eGpa)) {
    errors.push({ field: 'E', message: t('workbench.auto.b5002c2e4a', { p0: draft.E.trim() }) })
  }

  const nuText = typeof draft.nu === 'string' ? draft.nu.trim() : ''
  const nu = parseNumberText(draft.nu)
  if (nuText === '') {
    errors.push({ field: 'nu', message: t('workbench.auto.ef1e0fdab1') })
  } else if (!Number.isFinite(nu) || nu <= -1 || nu >= 0.5) {
    errors.push({ field: 'nu', message: t('workbench.auto.a6994cc168', { p0: nuText }) })
  }

  const densityText = typeof draft.density === 'string' ? draft.density.trim() : ''
  const density = parseNumberText(draft.density)
  if (densityText === '') {
    errors.push({ field: 'density', message: t('workbench.auto.d6b5f5f4aa') })
  } else if (typeof density !== 'number' || !Number.isFinite(density) || density < 0) {
    errors.push({ field: 'density', message: t('workbench.auto.8dca83748d', { p0: densityText }) })
  }

  const alpha = optionalNumber(draft.alpha)
  if (alpha.state === 'invalid' || (alpha.state === 'value' && alpha.value < 0)) {
    errors.push({
      field: 'alpha',
      message: t('workbench.auto.f86fbae235', { p0: String(draft.alpha).trim() }),
    })
  }

  // 设计强度：只校验**当前种类实际显示**的字段。切换种类时另一组值不写进文档
  // （避免"混凝土带着 fy"的错配），但草稿保留用户之前的输入。
  const design = {}
  for (const key of designFieldKeysOfKind(kind)) {
    const parsed = optionalNumber(draft[key])
    if (parsed.state === 'invalid' || (parsed.state === 'value' && parsed.value < 0)) {
      errors.push({
        field: key,
        message: t('workbench.auto.863296192d', { p0: DESIGN_FIELDS[key].label, p1: String(draft[key]).trim() }),
      })
      continue
    }
    if (parsed.state === 'value') design[key] = parsed.value * STRESS_MPA_TO_KPA
  }

  if (errors.length > 0) return { errors }

  return {
    errors,
    values: {
      name,
      kind,
      ...(grade === '' ? {} : { grade }),
      elastic: {
        E: eGpa * E_GPA_TO_KPA,
        nu,
        density,
        ...(alpha.state === 'value' ? { alpha: alpha.value } : {}),
      },
      ...(Object.keys(design).length === 0 ? {} : { design }),
    },
  }
}

/* ─────────────────────────── 截面模板 ─────────────────────────── */

/**
 * part 形状的字段表：`{ key, label, unit, defaultValue }`。
 *
 * 键名与 v8 `SectionPart` 字段**逐字一致**（`width` / `flangeWidth` /
 * `webThickness`…）；这样 `buildV8Part` 只是把字符串转数字，不存在"表单叫 b、
 * 文档叫 width"的映射表漂移。
 *
 * 唯一例外是 `rebar-layer`：v8 只存 `barDiameter / barCount / positions`，
 * 这里的 `layers` / `cover` 是**布置参数**（层数 × 每层根数、保护层 → 自动生成
 * positions），保存时不写进 part；重开时从 positions 反推（`rebarFieldsOfPart`）。
 */
export const PART_SHAPE_FIELDS = Object.freeze({
  rect: [
    { key: 'width', get label() { return t('workbench.defs.field.width-b') }, defaultValue: 0.3 },
    { key: 'height', get label() { return t('workbench.defs.field.height-h') }, defaultValue: 0.6 },
  ],
  circle: [{ key: 'diameter', get label() { return t('workbench.defs.field.diameter-d') }, defaultValue: 0.4 }],
  'circle-tube': [
    { key: 'outer', get label() { return t('workbench.defs.field.outer-D') }, defaultValue: 0.4 },
    { key: 'thickness', get label() { return t('workbench.defs.field.thickness-t') }, defaultValue: 0.01 },
  ],
  'rect-tube': [
    { key: 'outer', get label() { return t('workbench.defs.field.outer-width-B') }, defaultValue: 0.4 },
    { key: 'height', get label() { return t('workbench.defs.field.outer-height-H') }, defaultValue: 0.4 },
    { key: 'thickness', get label() { return t('workbench.defs.field.thickness-t') }, defaultValue: 0.01 },
  ],
  I: [
    { key: 'height', get label() { return t('workbench.defs.field.total-height-h') }, defaultValue: 0.4 },
    { key: 'flangeWidth', get label() { return t('workbench.defs.field.top-flange-width-b') }, defaultValue: 0.2 },
    { key: 'webThickness', get label() { return t('workbench.defs.field.web-thickness-tw') }, defaultValue: 0.008 },
    { key: 'flangeThickness', get label() { return t('workbench.defs.field.top-flange-thickness-tf') }, defaultValue: 0.012 },
    // v10（ADR-0099）：下翼缘显式必填；新建等翼缘截面时默认联动 = 上翼缘，
    // 保存时六个尺寸全部写入文档。
    { key: 'bottomFlangeWidth', get label() { return t('workbench.defs.field.bottom-flange-width-bb') }, defaultValue: 0.2 },
    { key: 'bottomFlangeThickness', get label() { return t('workbench.defs.field.bottom-flange-thickness-tfb') }, defaultValue: 0.012 },
  ],
  box: [
    { key: 'width', get label() { return t('workbench.defs.field.box-width-b') }, defaultValue: 0.3 },
    { key: 'height', get label() { return t('workbench.defs.field.box-height-h') }, defaultValue: 0.3 },
    { key: 'wallThickness', get label() { return t('workbench.defs.field.thickness-t') }, defaultValue: 0.01 },
  ],
  tee: [
    { key: 'height', get label() { return t('workbench.defs.field.total-height-h') }, defaultValue: 0.3 },
    { key: 'flangeWidth', get label() { return t('workbench.defs.field.flange-width-bf') }, defaultValue: 0.2 },
    { key: 'webThickness', get label() { return t('workbench.defs.field.web-thickness-tw') }, defaultValue: 0.008 },
    { key: 'flangeThickness', get label() { return t('workbench.defs.field.flange-thickness-tf') }, defaultValue: 0.012 },
  ],
  channel: [
    { key: 'height', get label() { return t('workbench.defs.field.total-height-h') }, defaultValue: 0.3 },
    { key: 'flangeWidth', get label() { return t('workbench.defs.field.flange-width-b') }, defaultValue: 0.1 },
    { key: 'webThickness', get label() { return t('workbench.defs.field.web-thickness-tw') }, defaultValue: 0.008 },
    { key: 'flangeThickness', get label() { return t('workbench.defs.field.flange-thickness-tf') }, defaultValue: 0.012 },
  ],
  angle: [
    { key: 'legA', get label() { return t('workbench.defs.field.leg-a') }, defaultValue: 0.1 },
    { key: 'legB', get label() { return t('workbench.defs.field.leg-b') }, defaultValue: 0.1 },
    { key: 'thickness', get label() { return t('workbench.defs.field.leg-thickness-t') }, defaultValue: 0.01 },
  ],
  zed: [
    { key: 'height', get label() { return t('workbench.defs.field.total-height-h') }, defaultValue: 0.3 },
    { key: 'flangeWidth', get label() { return t('workbench.defs.field.flange-width-b') }, defaultValue: 0.1 },
    { key: 'webThickness', get label() { return t('workbench.defs.field.web-thickness-tw') }, defaultValue: 0.008 },
    { key: 'flangeThickness', get label() { return t('workbench.defs.field.flange-thickness-tf') }, defaultValue: 0.012 },
  ],
  // 钢筋层：v8 part 只存 barDiameter / barCount / positions；`layers` 与 `cover`
  // 是本对话框的**布置参数**（层数 × 每层根数、保护层 → 自动生成 positions），
  // 不写进文档。重开定义时从 positions 反推（见 `rebarFieldsOfPart`）。
  'rebar-layer': [
    { key: 'layers', get label() { return t('workbench.defs.field.layers') }, defaultValue: 2 },
    { key: 'barCount', get label() { return t('workbench.defs.field.bar-count') }, defaultValue: 4 },
    { key: 'barDiameter', get label() { return t('workbench.defs.field.bar-diameter-d') }, defaultValue: 0.025 },
    { key: 'cover', get label() { return t('workbench.defs.field.cover-c') }, defaultValue: 0.04 },
  ],
})

/** part 角色中文名（parts 卡标题 / 预览 / 树摘要共用）。 */
export const PART_ROLE_LABELS = Object.freeze({
  get concrete() { return t('workbench.section.role.concrete') },
  get steel() { return t('workbench.section.role.steel') },
  get tube() { return t('workbench.section.role.tube') },
  get rebar() { return t('workbench.section.role.rebar') },
  get other() { return t('workbench.material.other') },
})

/** part 形状的中文名（模板下拉 / parts 卡标题）。 */
export const PART_SHAPE_LABELS = Object.freeze({
  get rect() { return t('workbench.defs.template.rect') },
  get circle() { return t('workbench.defs.template.circle') },
  get 'circle-tube'() { return t('workbench.defs.template.circle-tube') },
  get 'rect-tube'() { return t('workbench.defs.template.rect-tube') },
  get I() { return t('workbench.defs.template.I') },
  get box() { return t('workbench.defs.template.box') },
  get tee() { return t('workbench.defs.template.tee') },
  get channel() { return t('workbench.defs.template.channel') },
  get angle() { return t('workbench.defs.template.angle') },
  get zed() { return t('workbench.defs.template.zed') },
  get 'rebar-layer'() { return t('workbench.defs.template.rebar-layer') },
})

/**
 * I 截面上 / 下翼缘的字段对（`[下翼缘字段, 上翼缘字段]`）。
 *
 * 对话框的「与上翼缘相同」联动与校验都用这一份映射；写盘永远写六个尺寸，
 * 不把下翼缘字段当作可省略。
 */
export const I_FLANGE_FIELD_PAIRS = Object.freeze([
  ['bottomFlangeWidth', 'flangeWidth'],
  ['bottomFlangeThickness', 'flangeThickness'],
])

/** 草稿 part 的下翼缘是否跟随上翼缘：缺省（旧草稿 / 新建）为 true。 */
export function isIBottomLinked(part) {
  return part?.bottomLinked !== false
}

/** 把上翼缘值抄到下翼缘字段（草稿文本或数值字段通用；不修改入参）。 */
export function linkedIBottomFields(part) {
  if (part === null || typeof part !== 'object') return {}
  const fields = part.fields ?? {}
  return Object.fromEntries(
    I_FLANGE_FIELD_PAIRS.map(([bottom, top]) => [bottom, fields[top]]),
  )
}

/** 取某形状的字段定义（未知形状返回空数组，不猜）。 */
export function partFieldsOfShape(shape) {
  const fields = PART_SHAPE_FIELDS[shape]
  return Array.isArray(fields) ? fields : []
}

/**
 * 模板清单（顺序即下拉顺序）。
 *
 * `parts` 是固定构成：`role` 决定材料兼容性，`shape` 决定字段表。uniform 模板
 * 只有一个 part；SRC / CFST 是 ≥2 个 part 的组合模板。
 */
export const FRAME_TEMPLATES = Object.freeze([
  { value: 'rect', get label() { return t('workbench.defs.template.rect') }, kind: 'uniform', parts: [{ role: null, shape: 'rect' }] },
  { value: 'circle', get label() { return t('workbench.defs.template.circle') }, kind: 'uniform', parts: [{ role: null, shape: 'circle' }] },
  { value: 'circle-tube', get label() { return t('workbench.defs.template.circle-tube') }, kind: 'uniform', parts: [{ role: null, shape: 'circle-tube' }] },
  { value: 'rect-tube', get label() { return t('workbench.defs.template.rect-tube') }, kind: 'uniform', parts: [{ role: null, shape: 'rect-tube' }] },
  { value: 'I', get label() { return t('workbench.defs.template.I') }, kind: 'uniform', parts: [{ role: null, shape: 'I' }] },
  { value: 'box', get label() { return t('workbench.defs.template.box') }, kind: 'uniform', parts: [{ role: null, shape: 'box' }] },
  { value: 'tee', get label() { return t('workbench.defs.template.tee') }, kind: 'uniform', parts: [{ role: null, shape: 'tee' }] },
  { value: 'channel', get label() { return t('workbench.defs.template.channel') }, kind: 'uniform', parts: [{ role: null, shape: 'channel' }] },
  { value: 'angle', get label() { return t('workbench.defs.template.angle') }, kind: 'uniform', parts: [{ role: null, shape: 'angle' }] },
  { value: 'zed', get label() { return t('workbench.defs.template.zed') }, kind: 'uniform', parts: [{ role: null, shape: 'zed' }] },
  {
    value: 'SRC',
    get label() { return t('workbench.defs.template.SRC') },
    kind: 'composite',
    compositeType: 'SRC',
    parts: [
      { role: 'concrete', shape: 'rect' },
      // 型钢默认形心；`offset` 让它在混凝土截面内偏置（偏置量见草稿 parts.offset）。
      { role: 'steel', shape: 'I', offset: true },
      // 纵筋层：层数 × 每层根数 + 保护层 → 自动生成 positions（至少上下两层）。
      { role: 'rebar', shape: 'rebar-layer' },
    ],
  },
  {
    value: 'CFST',
    get label() { return t('workbench.defs.template.CFST') },
    kind: 'composite',
    compositeType: 'CFST',
    parts: [
      { role: 'tube', shape: 'circle-tube' },
      // 默认核心混凝土取钢管内径（外径默认 0.4 − 2×0.01 = 0.38）；否则模板
      // 一打开就是"核心超出钢管"的红框，用户得先把尺寸改对才能看见形状。
      { role: 'concrete', shape: 'circle', defaults: { diameter: 0.38 } },
    ],
  },
  {
    value: 'CFST-RECT',
    get label() { return t('workbench.defs.template.CFST-RECT') },
    kind: 'composite',
    compositeType: 'CFST',
    parts: [
      { role: 'tube', shape: 'rect-tube' },
      // 方管外轮廓默认 0.4×0.4、壁厚 0.01 → 核心默认 0.38×0.38。
      { role: 'concrete', shape: 'rect', defaults: { width: 0.38, height: 0.38 } },
    ],
  },
])

/** 面截面模板：一个 part，厚度同时是 part 的几何。 */
export const SURFACE_TEMPLATES = Object.freeze([
  { value: 'rect', get label() { return t('workbench.defs.template.surface-rect') }, shape: 'rect' },
  { value: 'circle', get label() { return t('workbench.defs.template.surface-circle') }, shape: 'circle' },
])

/** 面截面自动名：`面 200`（厚度 mm）。 */
export function surfaceSectionAutoName(thicknessMm) {
  const value = Number(thicknessMm)
  if (!Number.isFinite(value) || value <= 0) return ''
  return t('workbench.defs.surface-auto-name', { value: formatNumber(value) })
}

/** 判断名称是否为面截面自动名（跟随当前语言前缀）。 */
export function isSurfaceSectionAutoName(name) {
  const prefix = t('workbench.defs.surface-auto-name', { value: '' })
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped}\\s*\\d+(?:\\.\\d+)?$`).test(String(name ?? '').trim())
}

/** 面截面厚度的界面值（mm 文本）；草稿存的是 mm 字符串。 */
export function surfaceThicknessMmText(draft) {
  const raw = typeof draft?.thickness === 'string' ? draft.thickness : ''
  return raw
}

/** 按 value 取模板；未知返回 `undefined`（查询不是断言）。 */
export function templateOf(value, category = 'frame') {
  if (category === 'surface') return SURFACE_TEMPLATES.find((item) => item.value === value)
  return FRAME_TEMPLATES.find((item) => item.value === value)
}

/** 模板的 part 描述列表（面截面模板合成一个 rect/circle part）。 */
function templateParts(template) {
  if (template === undefined) return []
  if (Array.isArray(template.parts)) return template.parts
  return [{ role: null, shape: template.shape }]
}

/* ─────────────────────────── 截面草稿 ─────────────────────────── */

/**
 * 新建截面草稿。
 *
 * @param {'frame'|'surface'|'solid'} category
 * @param {string} [template] 缺省取第一个模板
 */
export function blankSectionDraft(category = 'frame', template) {
  if (category === 'solid') {
    return { name: '', category: 'solid', materialId: '' }
  }
  if (category === 'cable') {
    return {
      name: '',
      category: 'cable',
      materialId: '',
      // 面积按 mm² 输入（工程习惯，例：φ50 索约 1500 mm²）；保存时换算成 m²。
      areaMm2: '',
    }
  }
  if (category === 'surface') {
    const chosen = templateOf(template, 'surface') ?? SURFACE_TEMPLATES[0]
    return {
      name: '',
      category: 'surface',
      template: chosen.value,
      materialId: '',
      // 面厚度按 mm 输入（工程习惯）；保存时换算成 m。
      thickness: '',
      // 张拉膜预张力（P4-B）：面内**无应力应变**（无量纲，**负值 = 预张**）。
      // 留空 = 不写字段（= 0），只有 behavior=tension-membrane 的构件会读它。
      prestrainX: '',
      prestrainY: '',
    }
  }
  const chosen = templateOf(template, 'frame') ?? FRAME_TEMPLATES[0]
  const composite = chosen.kind === 'composite'
  return {
    name: '',
    category: 'frame',
    template: chosen.value,
    parts: templateParts(chosen).map((descriptor, index) => ({
      partId: `part-${String(index + 1)}`,
      role: descriptor.role,
      materialId: '',
      shape: descriptor.shape,
      fields: defaultFieldTexts(descriptor.shape, descriptor.defaults),
      // I 截面：新建时下翼缘默认联动 = 上翼缘（v10 六尺寸仍全部落盘）。
      ...(descriptor.shape === 'I' ? { bottomLinked: true } : {}),
      ...(descriptor.offset === true ? { offset: { y: '0', z: '0' } } : {}),
    })),
    // 组合元数据只对组合模板出现；全部可留空（本阶段不做规范规则校验）。
    ...(composite
      ? { composite: { referenceMaterialId: '', code: '', confinement: '', slip: '' } }
      : {}),
  }
}

/** 截面新建时各 part 角色的首选材料种类（仅用于挑一个兼容的已有材料）。 */
function preferredMaterialKind(category, role) {
  if (role === 'steel' || role === 'tube') return 'steel'
  if (role === 'concrete') return 'concrete'
  if (role === 'rebar') return 'rebar'
  if (category === 'surface') return 'concrete'
  if (category === 'cable') return 'steel'
  if (category === 'solid') return 'concrete'
  return undefined
}

/**
 * 新建截面：生成唯一名称，并从当前已有材料中选一个兼容的默认材料。
 *
 * 没有可用材料时 materialId 仍为空串，由对话框显示“先创建材料”的前置
 * 指引；不会在这里偷偷创建材料或引用不存在的 id。
 */
export function newSectionDraft(category = 'frame', options = {}) {
  const nextCategory =
    category === 'surface' || category === 'cable' || category === 'solid'
      ? category
      : 'frame'
  const draft = blankSectionDraft(nextCategory, options.template)
  draft.name = uniqueDefinitionName(
    t(`workbench.default-name.${nextCategory}-section`),
    options.existingNames,
  )
  fillSectionDefaultMaterials(draft, options.materials)
  if (nextCategory === 'cable') draft.areaMm2 = '1500'
  if (nextCategory === 'surface') {
    draft.thickness = '200'
    // 保留面截面“厚度变 → 自动名跟着变”的体验；若 200 的名字已被占用，
    // 退回唯一的通用名称，避免为了自动名反而撞名。
    const autoName = surfaceSectionAutoName(draft.thickness)
    const existingNames = Array.isArray(options.existingNames) ? options.existingNames : []
    if (
      autoName !== '' &&
      !existingNames.some((name) => String(name ?? '').trim() === autoName)
    ) {
      draft.name = autoName
    }
  }
  return draft
}

/**
 * 给未选材料的 part / 截面补一个兼容的默认材料；已选的非空值不覆盖。
 * 用于新建后切换模板时，新模板带来的 part 不会因为空材料红一片。
 */
export function fillSectionDefaultMaterials(draft, materialsInput) {
  const materials = Array.isArray(materialsInput) ? materialsInput : []
  const category =
    draft?.category === 'surface' || draft?.category === 'cable' || draft?.category === 'solid'
      ? draft.category
      : 'frame'
  if (category === 'solid') {
    if (typeof draft.materialId !== 'string' || draft.materialId.trim() === '') {
      draft.materialId = defaultMaterialForRole(materials, 'other', 'concrete')
    }
    return draft
  }
  if (category === 'cable') {
    if (typeof draft.materialId !== 'string' || draft.materialId.trim() === '') {
      draft.materialId = defaultMaterialForRole(materials, 'other', 'steel')
    }
    return draft
  }
  if (category === 'surface') {
    if (typeof draft.materialId !== 'string' || draft.materialId.trim() === '') {
      draft.materialId = defaultMaterialForRole(materials, 'other', 'concrete')
    }
    return draft
  }
  for (const part of draft.parts ?? []) {
    if (typeof part.materialId === 'string' && part.materialId.trim() !== '') continue
    part.materialId = defaultMaterialForRole(
      materials,
      part.role ?? 'other',
      preferredMaterialKind(category, part.role ?? null),
    )
  }
  if (
    draft.composite !== undefined &&
    (typeof draft.composite.referenceMaterialId !== 'string' ||
      draft.composite.referenceMaterialId.trim() === '')
  ) {
    draft.composite.referenceMaterialId = defaultMaterialForRole(
      materials,
      'concrete',
      'concrete',
    )
  }
  return draft
}

function defaultFieldTexts(shape, overrides) {
  const fields = {}
  for (const field of partFieldsOfShape(shape)) {
    const override = overrides?.[field.key]
    fields[field.key] = String(override === undefined ? field.defaultValue : override)
  }
  return fields
}

/** 模板切换时重建草稿 parts：保留同名 part 的字段值 / 材料（按角色匹配）。 */
export function draftWithTemplate(draft, templateValue) {
  const category = draft?.category === 'surface' ? 'surface' : 'frame'
  if (category === 'surface') {
    return {
      ...blankSectionDraft('surface', templateValue),
      name: draft?.name ?? '',
      materialId: draft?.materialId ?? '',
      thickness: draft?.thickness ?? '',
      prestrainX: draft?.prestrainX ?? '',
      prestrainY: draft?.prestrainY ?? '',
    }
  }
  const previous = Array.isArray(draft?.parts) ? draft.parts : []
  const next = blankSectionDraft('frame', templateValue)
  next.name = draft?.name ?? ''
  // 组合元数据在组合模板之间切换时保留；切到均匀截面就会丢掉（uniform 不接受
  // composite 元信息）。
  if (next.composite !== undefined && draft?.composite !== undefined) {
    next.composite = {
      referenceMaterialId:
        typeof draft.composite.referenceMaterialId === 'string' ? draft.composite.referenceMaterialId : '',
      code: typeof draft.composite.code === 'string' ? draft.composite.code : '',
      confinement: typeof draft.composite.confinement === 'string' ? draft.composite.confinement : '',
      slip: typeof draft.composite.slip === 'string' ? draft.composite.slip : '',
    }
  }
  next.parts = templateParts(templateOf(templateValue, 'frame')).map((descriptor, index) => {
    const shapes = previous.filter((part) => part?.shape === descriptor.shape)
    const sameRole =
      descriptor.role === null
        ? previous[0]
        : (shapes.find((part) => part?.role === descriptor.role) ?? shapes[0])
    if (sameRole === undefined) return next.parts[index]
    return {
      ...next.parts[index],
      materialId: sameRole.materialId ?? '',
      // 联动开关只在 I 截面之间存在；切到别的形状时丢弃。
      ...(next.parts[index].shape === 'I' && typeof sameRole.shape === 'string' && sameRole.shape === 'I'
        ? { bottomLinked: sameRole.bottomLinked !== false }
        : {}),
      ...(descriptor.offset === true || sameRole.offset !== undefined
        ? {
            offset: {
              y: typeof sameRole.offset?.y === 'string' ? sameRole.offset.y : '0',
              z: typeof sameRole.offset?.z === 'string' ? sameRole.offset.z : '0',
            },
          }
        : {}),
      // 字段只保留模板里存在的键；旧形状遗留值不带过来。
      fields: Object.fromEntries(
        Object.entries(next.parts[index].fields).map(([key, fallback]) => [
          key,
          typeof sameRole.fields?.[key] === 'string' ? sameRole.fields[key] : fallback,
        ]),
      ),
    }
  })
  return next
}

/** `[复制]`：以当前截面为模板新建（名字加 `-副本`）。 */
export function copySectionDraft(draft) {
  const base = typeof draft.name === 'string' ? draft.name.trim() : ''
  return {
    ...draft,
    name: base === '' ? t('workbench.auto.e37a9699c5') : t('workbench.auto.890002e9bb', { p0: base }),
    ...(Array.isArray(draft.parts)
      ? { parts: draft.parts.map((part) => ({ ...part, fields: { ...part.fields } })) }
      : {}),
  }
}

/**
 * 截面定义 → 草稿。
 *
 * @param {object} section v8 截面
 * @param {'frame'|'surface'|'solid'} [category] 入口决定的类别（缺省按 family）
 */
export function sectionDraftOf(section, category) {
  const source = section ?? {}
  const family = category ?? source.family ?? 'frame'
  if (family === 'solid') {
    return {
      name: typeof source.name === 'string' ? source.name : '',
      category: 'solid',
      materialId: typeof source.materialId === 'string' ? source.materialId : '',
    }
  }
  if (family === 'cable') {
    return {
      name: typeof source.name === 'string' ? source.name : '',
      category: 'cable',
      materialId: typeof source.materialId === 'string' ? source.materialId : '',
      areaMm2:
        typeof source.area === 'number' && Number.isFinite(source.area) && source.area > 0
          // 面积输入是 mm²。默认模板 `索 Φ20` 用 π·0.01² m²，6 位有效数字会把
          // “打开后不改直接应用”舍入成另一个面积；这里保留 15 位，避免无操作往返失真。
          ? formatNumber(source.area * 1e6, 15)
          : '',
    }
  }
  if (family === 'surface') {
    const part = Array.isArray(source.parts) ? source.parts[0] : undefined
    const template = part?.shape === 'circle' ? 'circle' : 'rect'
    return {
      name: typeof source.name === 'string' ? source.name : '',
      category: 'surface',
      template,
      materialId: typeof part?.materialId === 'string' ? part.materialId : '',
      thickness:
        typeof source.thickness === 'number' && Number.isFinite(source.thickness) && source.thickness > 0
          ? formatNumber(source.thickness * 1000)
          : '',
      // 张拉膜预张力（无量纲应变）：缺省显示空（= 0）。
      prestrainX:
        typeof source.prestrainX === 'number' && Number.isFinite(source.prestrainX)
          ? formatNumber(source.prestrainX, 6)
          : '',
      prestrainY:
        typeof source.prestrainY === 'number' && Number.isFinite(source.prestrainY)
          ? formatNumber(source.prestrainY, 6)
          : '',
    }
  }
  // 框架截面
  const parts = Array.isArray(source.parts) ? source.parts : []
  if (source.kind === 'composite') {
    const type = source.composite?.type === 'SRC' ? 'SRC' : source.composite?.type === 'CFST' ? 'CFST' : 'SRC'
    // CFST 的圆 / 方管是同一个 `composite.type`，模板靠钢管 part 的形状区分：
    // 方管对应 CFST-RECT，圆管对应 CFST；否则重开方管截面会变成圆形模板。
    const tubeShape = parts.find((candidate) => candidate?.role === 'tube')?.shape
    const template = type === 'CFST' && tubeShape === 'rect-tube' ? 'CFST-RECT' : type
    const descriptors = templateParts(templateOf(template, 'frame'))
    const concreteBounds = concreteBoundsOfParts(parts)
    return {
      name: typeof source.name === 'string' ? source.name : '',
      category: 'frame',
      template,
      parts: descriptors.map((descriptor, index) => {
        const part =
          parts.find((candidate) => candidate?.role === descriptor.role && candidate?.shape === descriptor.shape) ??
          parts[index]
        const offset = offsetObjectOfPart(part)
        const shape = part?.shape ?? descriptor.shape
        const fields =
          shape === 'rebar-layer' ? rebarFieldsOfPart(part, concreteBounds) : fieldTextsOfPart(part)
        return {
          partId: typeof part?.id === 'string' ? part.id : `part-${String(index + 1)}`,
          role: part?.role ?? descriptor.role,
          materialId: typeof part?.materialId === 'string' ? part.materialId : '',
          shape,
          fields,
          ...(shape === 'I' ? { bottomLinked: bottomLinkedOfPart(part, fields) } : {}),
          ...(descriptor.offset === true || offset !== undefined
            ? { offset: offset ?? { y: '0', z: '0' } }
            : {}),
        }
      }),
      composite: {
        referenceMaterialId:
          typeof source.composite?.referenceMaterialId === 'string'
            ? source.composite.referenceMaterialId
            : '',
        code: typeof source.composite?.code === 'string' ? source.composite.code : '',
        confinement:
          typeof source.composite?.confinement === 'string' ? source.composite.confinement : '',
        slip: typeof source.composite?.slip === 'string' ? source.composite.slip : '',
      },
    }
  }
  const part = parts[0]
  const shape = typeof part?.shape === 'string' ? part.shape : ''
  const template = templateOf(shape, 'frame') === undefined ? 'rect' : shape
  const fields = fieldTextsOfPart(part)
  return {
    name: typeof source.name === 'string' ? source.name : '',
    category: 'frame',
    template,
    parts: [
      {
        partId: typeof part?.id === 'string' ? part.id : 'part-1',
        role: part?.role ?? null,
        materialId: typeof part?.materialId === 'string' ? part.materialId : '',
        shape: typeof part?.shape === 'string' ? part.shape : '',
        fields,
        ...(shape === 'I' ? { bottomLinked: bottomLinkedOfPart(part, fields) } : {}),
        // polygon 之类 v8 没有 part 表达的旧形状：草稿保留原 shape，校验时给
        // "不支持"的显式错误，不静默换形状。
        unsupported: templateOf(shape, 'frame') === undefined ? shape : undefined,
      },
    ],
  }
}

/** 草稿里 part 的 offset（`{y,z}` 文本）；没有合法 offset 返回 undefined。 */
function offsetObjectOfPart(part) {
  const offset = Array.isArray(part?.offset) ? part.offset : undefined
  if (offset === undefined || offset.length !== 2) return undefined
  if (!Number.isFinite(offset[0]) || !Number.isFinite(offset[1])) return undefined
  return { y: String(offset[0]), z: String(offset[1]) }
}

/** SRC 混凝土矩形 part 的外轮廓（供钢筋保护层 / 位置反推）。 */
function concreteBoundsOfParts(parts) {
  const concrete = (Array.isArray(parts) ? parts : []).find(
    (part) => part?.role === 'concrete' && part?.shape === 'rect',
  )
  if (concrete === undefined) return undefined
  if (!isPositiveFinite(concrete.width) || !isPositiveFinite(concrete.height)) return undefined
  const offset = Array.isArray(concrete.offset) ? concrete.offset : [0, 0]
  return {
    width: concrete.width,
    height: concrete.height,
    offset: [Number.isFinite(offset[0]) ? offset[0] : 0, Number.isFinite(offset[1]) ? offset[1] : 0],
  }
}

/**
 * v8 `rebar-layer` → 草稿布置参数。
 *
 * v8 只持久化 `positions`；层数 / 每层根数 / 保护层是本对话框的布置参数，所以
 * 重开定义时反推：层数 = positions 的不同 z 坐标数，每层根数 = barCount / 层数，
 * 保护层 = 混凝土边到最外排钢筋中心的距离 − d/2。反推不出来时退回模板默认，
 * 不阻止用户继续编辑（positions 已经写在文档里，保存时按当前草稿重算）。
 */
export function rebarFieldsOfPart(part, bounds) {
  const barDiameter = isPositiveFinite(part?.barDiameter) ? part.barDiameter : 0.025
  const positions = Array.isArray(part?.positions) ? part.positions : []
  const total =
    Number.isInteger(part?.barCount) && part.barCount > 0
      ? part.barCount
      : Math.max(1, positions.length)
  const uniqueZ = []
  for (const position of positions) {
    if (!Array.isArray(position) || position.length !== 2) continue
    if (!Number.isFinite(position[0]) || !Number.isFinite(position[1])) continue
    const z = Math.round(position[1] * 1e6) / 1e6
    if (!uniqueZ.includes(z)) uniqueZ.push(z)
  }
  let layers = Math.max(1, uniqueZ.length)
  if (layers > 1 && total % layers !== 0) layers = 1
  const barsPerLayer = layers > 0 ? Math.round(total / layers) : total
  let cover = 0.04
  if (bounds !== undefined && positions.length > 0) {
    let inferred = Number.POSITIVE_INFINITY
    for (const position of positions) {
      if (!Array.isArray(position) || position.length !== 2) continue
      const dy = bounds.width / 2 - Math.abs(position[0] - bounds.offset[0]) - barDiameter / 2
      const dz = bounds.height / 2 - Math.abs(position[1] - bounds.offset[1]) - barDiameter / 2
      inferred = Math.min(inferred, dy, dz)
    }
    if (Number.isFinite(inferred) && inferred >= 0) cover = Number(inferred.toFixed(4))
  }
  return {
    layers: String(layers),
    barCount: String(barsPerLayer),
    barDiameter: String(barDiameter),
    cover: String(cover),
  }
}

function fieldTextsOfPart(part) {
  const fields = {}
  if (part === null || typeof part !== 'object') return fields
  for (const field of partFieldsOfShape(part.shape)) {
    const value = part[field.key]
    fields[field.key] = typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
  }
  // 旧 v9 夹具 / 未迁移文档没有下翼缘字段：按 v9 语义视为等翼缘（= 上翼缘），
  // 草稿里补成联动状态；v10 文档里显式给出的下翼缘原样保留。
  if (part.shape === 'I') {
    for (const [bottom, top] of I_FLANGE_FIELD_PAIRS) {
      if (fields[bottom] === '' && fields[top] !== '') fields[bottom] = fields[top]
    }
  }
  return fields
}

/** 从 v8 part + 草稿字段判断 I 截面下翼缘联动状态。 */
function bottomLinkedOfPart(part, fields) {
  if (typeof part?.bottomLinked === 'boolean') return part.bottomLinked
  for (const [bottom, top] of I_FLANGE_FIELD_PAIRS) {
    if (fields?.[bottom] !== '' && fields?.[bottom] !== fields?.[top]) return false
  }
  return true
}

/* ─────────────────────────── 截面校验 ─────────────────────────── */

/** 角色 → 默认材料（取材料清单里第一个兼容项；没有返回空串）。 */
function defaultMaterialForRole(materials, role, preferredKind) {
  const list = materialsForRole(materials, role)
  const preferred = list.find((material) => material.kind === preferredKind)
  return String((preferred ?? list[0])?.id ?? '')
}

/**
 * 校验截面草稿。
 *
 * @param {object} draft
 * @param {{
 *   materials?: readonly object[],
 *   sections?: readonly object[],
 *   selfId?: string,
 *   category?: 'frame'|'surface'|'solid',
 * }} options
 * @returns {{errors: {field:string,message:string}[], values?: object,
 *   preview: {ok:true, rows: object[], summary?: object} | {ok:false, message: string}}}
 */
export function validateSectionDraft(draft, options = {}) {
  const errors = []
  const materials = Array.isArray(options.materials) ? options.materials : []
  const sections = Array.isArray(options.sections) ? options.sections : []
  const selfId = options.selfId
  const category =
    options.category ??
    (draft?.category === 'surface'
      ? 'surface'
      : draft?.category === 'solid'
        ? 'solid'
        : draft?.category === 'cable'
          ? 'cable'
          : 'frame')
  const byId = new Map(materials.map((material) => [String(material?.id), material]))

  const name = typeof draft?.name === 'string' ? draft.name.trim() : ''
  if (name === '') {
    errors.push({ field: 'name', message: t('workbench.auto.257a9cbfb4') })
  } else if (sections.some((item) => item?.id !== selfId && item?.name?.trim() === name)) {
    errors.push({ field: 'name', message: t('workbench.auto.d1cc44bb33', { p0: name }) })
  }

  if (category === 'solid') {
    const materialId = typeof draft?.materialId === 'string' ? draft.materialId : ''
    const material = byId.get(materialId)
    if (materialId.trim() === '') {
      errors.push({ field: 'materialId', message: t('workbench.auto.8b91b4d30f') })
    } else if (material === undefined) {
      errors.push({ field: 'materialId', message: t('workbench.auto.8abc8cf49a', { p0: materialId }) })
    }
    if (errors.length > 0) return { errors, preview: { ok: false, message: errors[0].message } }
    return {
      errors,
      values: { name, family: 'solid', materialId },
      preview: {
        ok: true,
        rows: material === undefined ? [] : materialPreviewRows(material),
      },
    }
  }

  if (category === 'cable') {
    return validateCableSectionDraft(draft, name, errors, byId)
  }

  if (category === 'surface') {
    return validateSurfaceSectionDraft(draft, name, errors, byId)
  }

  return validateFrameSectionDraft(draft, name, errors, byId)
}

/** 材料 → 预览行（E / ν / ρ，工程单位）。 */
function materialPreviewRows(material) {
  const summary = materialSummary(material)
  if (summary === undefined) return []
  return [
    { key: 'E', label: t('workbench.auto.c7fb8a4476'), text: formatSectionValue(summary.E), unit: 'MPa' },
    { key: 'nu', label: t('workbench.auto.b829dd608c'), text: String(summary.nu), unit: '—' },
    { key: 'density', label: t('workbench.auto.aaf5c02777'), text: formatSectionValue(summary.density), unit: 'kN/m³' },
  ]
}

/**
 * 索截面（P4-A）：材料 + 面积，**没有 I / J / parts / 厚度**。
 *
 * 面积按 **mm²** 输入（工程习惯），文档存 **m²**；换算只在这里发生一次。
 * 预应变是**构件级**属性（同一索截面可用于不同张拉力），不在截面对话框里。
 */
function validateCableSectionDraft(draft, name, errors, byId) {
  const materialId = typeof draft?.materialId === 'string' ? draft.materialId : ''
  const material = byId.get(materialId)
  if (materialId.trim() === '') {
    errors.push({
      field: 'materialId',
      message: t('workbench.auto.756566ad23'),
    })
  } else if (material === undefined) {
    errors.push({
      field: 'materialId',
      message: t('workbench.auto.8abc8cf49a', { p0: materialId }),
    })
  }
  const areaMm2 = parseNumberText(draft?.areaMm2)
  if (typeof draft?.areaMm2 !== 'string' || draft.areaMm2.trim() === '') {
    errors.push({ field: 'areaMm2', message: t('workbench.auto.5113b42e80') })
  } else if (!isPositiveFinite(areaMm2)) {
    errors.push({
      field: 'areaMm2',
      message: t('workbench.auto.13d8ccc6bb', { p0: draft.areaMm2.trim() }),
    })
  }
  if (errors.length > 0) return { errors, preview: { ok: false, message: errors[0].message } }

  const area = areaMm2 / 1e6
  return {
    errors,
    values: { name, family: 'cable', materialId, area },
    preview: {
      ok: true,
      rows: [
        { key: 'area', label: t('workbench.auto.a9188b302b'), text: formatNumber(areaMm2), unit: 'mm²' },
        { key: 'material', label: t('workbench.auto.c4da5b3b9d'), text: String(material.name ?? ''), unit: '' },
        ...materialPreviewRows(material).filter((row) => row.key !== 'nu'),
      ],
    },
  }
}

/** 面截面：一个 rect / circle part，厚度 = part 的宽 / 直径（米）。 */
function validateSurfaceSectionDraft(draft, name, errors, byId) {
  const template = templateOf(draft?.template, 'surface') ?? SURFACE_TEMPLATES[0]
  const materialId = typeof draft?.materialId === 'string' ? draft.materialId : ''
  const material = byId.get(materialId)
  if (material === undefined) {
    errors.push({ field: 'materialId', message: t('workbench.auto.acefdbef72') })
  }
  const thicknessMm = parseNumberText(draft?.thickness)
  if (typeof draft?.thickness !== 'string' || draft.thickness.trim() === '') {
    errors.push({ field: 'thickness', message: t('workbench.auto.7a02fe6031') })
  } else if (!isPositiveFinite(thicknessMm)) {
    errors.push({ field: 'thickness', message: t('workbench.auto.209e445475', { p0: draft.thickness.trim() }) })
  }
  // 张拉膜预张力（P4-B）：可选字段；空 = 0（不写键）。口径与内核一致：
  // 面内**无应力应变**、无量纲、**负值 = 预张**、必须 > −1。
  const prestrain = {}
  for (const [field, key] of [
    ['prestrainX', 'prestrainX'],
    ['prestrainY', 'prestrainY'],
  ]) {
    const raw = draft?.[field]
    if (typeof raw !== 'string' || raw.trim() === '') continue
    const value = Number(raw.trim())
    if (!Number.isFinite(value)) {
      errors.push({ field, message: t('workbench.auto.6b010fad23', { p0: field }) })
    } else if (value <= -1) {
      errors.push({ field, message: t('workbench.auto.564e5cc78e', { p0: field }) })
    } else if (value !== 0) {
      prestrain[key] = value
    }
  }
  if (errors.length > 0) return { errors, preview: { ok: false, message: errors[0].message } }

  const thickness = thicknessMm / 1000
  const part = {
    id: 'part-1',
    role: defaultRoleOfKind(material.kind),
    materialId,
    shape: template.shape,
    ...(template.shape === 'circle'
      ? { diameter: thickness }
      : { width: thickness, height: thickness }),
  }
  // 等双轴预张时单位宽度预张力 N₀ = E·t·|ε|/(1−ν)；这里只给应变，不换算成力。
  const units = (value) => t('workbench.auto.bcd1c9781f', { p0: value })
  return {
    errors,
    values: { name, family: 'surface', kind: 'uniform', parts: [part], thickness, ...prestrain },
    preview: {
      ok: true,
      rows: [
        { key: 'thickness', label: t('workbench.auto.5121b511eb'), text: formatNumber(thicknessMm), unit: 'mm' },
        { key: 'material', label: t('workbench.auto.c4da5b3b9d'), text: String(material.name ?? ''), unit: '' },
        ...(prestrain.prestrainX === undefined && prestrain.prestrainY === undefined
          ? []
          : [
              {
                key: 'prestrain',
                label: t('workbench.auto.2f6c46a7a3'),
                text: `${units(prestrain.prestrainX ?? 0)} / ${units(prestrain.prestrainY ?? 0)}`,
                unit: '',
              },
            ]),
      ],
    },
  }
}

/** 框架截面：uniform 单 part 或 SRC / CFST / CFST-RECT 模板。 */
function validateFrameSectionDraft(draft, name, errors, byId) {
  const template = templateOf(draft?.template, 'frame')
  if (template === undefined) {
    const shape = Array.isArray(draft?.parts) ? draft.parts[0]?.shape : undefined
    const message =
      shape === 'polygon'
        ? t('workbench.auto.14c6b56b7a')
        : t('workbench.auto.1ef709fac1', { p0: String(draft?.template ?? '') })
    errors.push({ field: 'template', message })
    return { errors, preview: { ok: false, message } }
  }
  const descriptors = templateParts(template)
  const draftParts = Array.isArray(draft?.parts) ? draft.parts : []
  const unsupported = draftParts.find((part) => typeof part?.unsupported === 'string' && part.unsupported !== '')
  if (unsupported !== undefined) {
    const message =
      unsupported.unsupported === 'polygon'
        ? t('workbench.auto.14c6b56b7a')
        : t('workbench.auto.f884e4131c', { p0: unsupported.unsupported })
    errors.push({ field: 'template', message })
    return { errors, preview: { ok: false, message } }
  }

  // 先把每个 part 的"自身"字段读出来（材料 / 角色 / 几何 / offset）。组合截面
  // 的交叉约束（型钢落在混凝土内、纵筋保护层、核心混凝土落在管内）在第二遍
  // 里做——它们要看到其它 part 的几何，不能在第 1 个 part 的循环里判定。
  const prepared = []
  for (const [index, descriptor] of descriptors.entries()) {
    const draftPart = draftParts[index] ?? {}
    const role = descriptor.role ?? null
    let materialId = typeof draftPart.materialId === 'string' ? draftPart.materialId : ''
    if (materialId === '') {
      // 材料未选：给一个默认建议，方便用户先看到截面形状；校验仍要求显式选择。
      materialId = defaultMaterialForRole([...byId.values()], role ?? 'other')
    }
    const material = byId.get(materialId)
    if (material === undefined) {
      errors.push(
        partError(
          `parts.${String(index)}.materialId`,
          t('workbench.auto.de6c79767c', { p0: String(index + 1), p1: PART_SHAPE_LABELS[descriptor.shape] ?? descriptor.shape }),
          'part-material-invalid',
        ),
      )
      prepared.push({ index, descriptor, draftPart, invalid: true })
      continue
    }
    const effectiveRole = role ?? defaultRoleOfKind(material.kind)
    if (!roleAllowsMaterialKind(effectiveRole, material.kind)) {
      errors.push(
        partError(
          `parts.${String(index)}.materialId`,
          t('workbench.auto.d6ceeb4eb4', { p0: String(index + 1), p1: effectiveRole }) +
            t('workbench.auto.5941f85686', { p0: (ROLE_ALLOWED_KINDS[effectiveRole] ?? []).join(' / ') }) +
            t('workbench.auto.c69f2c857e', { p0: String(material.name ?? ''), p1: String(material.kind) }),
          'part-material-invalid',
        ),
      )
      prepared.push({ index, descriptor, draftPart, invalid: true })
      continue
    }
    const geometry = {}
    let fieldsValid = true
    const linkedIBottom = descriptor.shape === 'I' && isIBottomLinked(draftPart)
    for (const field of partFieldsOfShape(descriptor.shape)) {
      // 联动：下翼缘直接取上翼缘值（上翼缘字段已先解析）；不再要求用户
      // 单独填下翼缘。取消联动后走下面的必填 / 正数校验。
      if (linkedIBottom) {
        const pair = I_FLANGE_FIELD_PAIRS.find(([bottom]) => bottom === field.key)
        if (pair !== undefined) {
          const topValue = geometry[pair[1]]
          if (topValue === undefined) {
            fieldsValid = false
          } else {
            geometry[field.key] = topValue
          }
          continue
        }
      }
      const raw = typeof draftPart.fields?.[field.key] === 'string' ? draftPart.fields[field.key] : ''
      if (raw.trim() === '') {
        errors.push(
          partError(
            `parts.${String(index)}.${field.key}`,
            t('workbench.auto.8b934ffa2e', { p0: PART_SHAPE_LABELS[descriptor.shape] ?? descriptor.shape, p1: field.label }),
            'part-geometry-invalid',
          ),
        )
        fieldsValid = false
        continue
      }
      const value = parseNumberText(raw)
      if (!isPositiveFinite(value)) {
        errors.push(
          partError(
            `parts.${String(index)}.${field.key}`,
            t('workbench.auto.93f979bf89', { p0: PART_SHAPE_LABELS[descriptor.shape] ?? descriptor.shape, p1: field.label, p2: raw.trim() }),
            'part-geometry-invalid',
          ),
        )
        fieldsValid = false
        continue
      }
      geometry[field.key] = value
    }
    if (!fieldsValid || Object.keys(geometry).length !== partFieldsOfShape(descriptor.shape).length) {
      prepared.push({ index, descriptor, draftPart, invalid: true })
      continue
    }
    const geometryError = checkPartGeometry(descriptor.shape, geometry, index)
    if (geometryError !== undefined) {
      errors.push(geometryError)
      prepared.push({ index, descriptor, draftPart, invalid: true })
      continue
    }
    const offsetResult =
      descriptor.offset === true || draftPart.offset !== undefined
        ? parseOffsetDraft(draftPart.offset)
        : { ok: true, offset: [0, 0] }
    if (!offsetResult.ok) {
      errors.push(
        partError(`parts.${String(index)}.offset`, offsetResult.message, 'part-offset-invalid'),
      )
      prepared.push({ index, descriptor, draftPart, invalid: true })
      continue
    }
    prepared.push({
      index,
      descriptor,
      draftPart,
      invalid: false,
      role: effectiveRole,
      materialId,
      geometry,
      offset: offsetResult.offset,
    })
  }

  if (template.kind === 'composite') {
    return validateCompositeSectionDraft(
      template,
      draft,
      prepared,
      descriptors.length,
      name,
      errors,
      [...byId.values()],
    )
  }

  if (prepared.length !== 1 || prepared[0].invalid) {
    return { errors, preview: { ok: false, message: errors[0]?.message ?? t('workbench.auto.f9f7f45cc5') } }
  }
  const candidate = { name, family: 'frame', kind: 'uniform', parts: [buildPartOfEntry(prepared[0])] }
  if (errors.length > 0) return { errors, preview: { ok: false, message: errors[0].message } }
  return {
    errors,
    values: candidate,
    preview: previewOfFrameSection(candidate, [...byId.values()]),
  }
}

/**
 * 组合截面（SRC / CFST）：先做构成检查，再做跨 part 的几何约束，最后拼 v8
 * 文档。组合元数据（code / confinement / slip）只原样搬运，**不做规范规则校验**。
 */
function validateCompositeSectionDraft(template, draft, prepared, expectedCount, name, errors, materials) {
  const failPreview = () => ({
    errors,
    preview: { ok: false, message: errors[0]?.message ?? t('workbench.auto.f9f7f45cc5') },
  })
  if (prepared.length !== expectedCount || prepared.some((entry) => entry.invalid)) {
    return failPreview()
  }

  const isSrc = template.compositeType === 'SRC'
  const concrete = prepared.find((entry) => entry.role === 'concrete')
  const steel = prepared.find((entry) => entry.role === 'steel')
  const tube = prepared.find((entry) => entry.role === 'tube')
  const rebar = prepared.find((entry) => entry.role === 'rebar')

  // 1) 构成：SRC = 混凝土 + 型钢（+ 纵筋）；CFST = 钢管 + 核心混凝土。
  if (isSrc) {
    if (concrete === undefined || concrete.descriptor.shape !== 'rect') {
      errors.push(
        compositeError('composition', t('workbench.auto.d329d35006', { p0: template.label })),
      )
    }
    if (steel === undefined || steel.descriptor.shape !== 'I') {
      errors.push(
        compositeError('composition', t('workbench.auto.70a0b40cf4', { p0: template.label })),
      )
    }
  } else {
    if (
      tube === undefined ||
      (tube.descriptor.shape !== 'circle-tube' && tube.descriptor.shape !== 'rect-tube')
    ) {
      errors.push(
        compositeError('composition', t('workbench.auto.165036d6b4', { p0: template.label })),
      )
    }
    if (
      concrete === undefined ||
      (concrete.descriptor.shape !== 'circle' && concrete.descriptor.shape !== 'rect')
    ) {
      errors.push(
        compositeError('composition', t('workbench.auto.251588b5e1', { p0: template.label })),
      )
    }
  }
  if (errors.length > 0) return failPreview()

  // 2) SRC：型钢（含 offset）必须整个落在混凝土截面内。
  if (isSrc && concrete !== undefined && steel !== undefined) {
    const steelOffset = steel.offset ?? [0, 0]
    const halfWidth = concrete.geometry.width / 2
    const halfHeight = concrete.geometry.height / 2
    if (!(steel.geometry.flangeWidth / 2 + Math.abs(steelOffset[0]) <= halfWidth + 1e-9)) {
      errors.push(
        partError(
          `parts.${String(steel.index)}.offset`,
          t('workbench.auto.19d8ae4d88', { p0: mmText(steel.geometry.flangeWidth / 2) }) +
            t('workbench.auto.2669bc49a9', { p0: mmText(Math.abs(steelOffset[0])), p1: mmText(halfWidth) }) +
            t('workbench.auto.b65260a85d', { p0: mmText(concrete.geometry.width) }),
          'section-composite-invalid',
        ),
      )
    }
    if (!(steel.geometry.height / 2 + Math.abs(steelOffset[1]) <= halfHeight + 1e-9)) {
      errors.push(
        partError(
          `parts.${String(steel.index)}.offset`,
          t('workbench.auto.220c7959b9', { p0: mmText(steel.geometry.height / 2) }) +
            t('workbench.auto.4d928ca305', { p0: mmText(Math.abs(steelOffset[1])), p1: mmText(halfHeight) }) +
            t('workbench.auto.a25a460866', { p0: mmText(concrete.geometry.height) }),
          'section-composite-invalid',
        ),
      )
    }
  }

  // 3) SRC 纵筋：层数 × 每层根数 + 保护层 → 自动生成 positions，并逐根复核
  //    落在混凝土截面内。纵向钢筋至少上下两层（层数 = 1 时只有一根中线）。
  let rebarPart
  if (isSrc && rebar !== undefined && concrete !== undefined) {
    if (rebar.geometry.layers < 2) {
      errors.push(
        partError(
          `parts.${String(rebar.index)}.layers`,
          t('workbench.auto.4c0e2249b1', { p0: String(rebar.geometry.layers) }),
          'part-geometry-invalid',
        ),
      )
    }
    const generated = rebarLayerPositions({
      layers: rebar.geometry.layers,
      barsPerLayer: rebar.geometry.barCount,
      barDiameter: rebar.geometry.barDiameter,
      cover: rebar.geometry.cover,
      width: concrete.geometry.width,
      height: concrete.geometry.height,
      offsetY: concrete.offset?.[0] ?? 0,
      offsetZ: concrete.offset?.[1] ?? 0,
    })
    if (!generated.ok) {
      const fieldKey =
        generated.reason === 'cover-too-large'
          ? 'cover'
          : generated.reason === 'bars-per-layer-invalid'
            ? 'barCount'
            : 'layers'
      errors.push(partError(`parts.${String(rebar.index)}.${fieldKey}`, generated.message, 'part-geometry-invalid'))
    } else {
      const halfWidth = concrete.geometry.width / 2
      const halfHeight = concrete.geometry.height / 2
      const outside = generated.positions.find(
        ([y, z]) => !(Math.abs(y) <= halfWidth + 1e-9 && Math.abs(z) <= halfHeight + 1e-9),
      )
      if (outside !== undefined) {
        errors.push(
          partError(
            `parts.${String(rebar.index)}.positions`,
            t('workbench.auto.54d10dbc27', { p0: formatNumber(outside[0]), p1: formatNumber(outside[1]) }) +
              t('workbench.auto.bbdcb23910', { p0: mmText(concrete.geometry.width), p1: mmText(concrete.geometry.height) }) +
              t('workbench.auto.a12ae426d4'),
            'part-rebar-positions-invalid',
          ),
        )
      } else {
        rebarPart = buildPartOfEntry(rebar, { positions: generated.positions })
      }
    }
  }

  // 4) CFST：核心混凝土必须完全落在钢管内（外轮廓 − 2×壁厚），不允许"管壁
  //    穿过混凝土"这种算得出来但几何不成立的定义。
  if (!isSrc && tube !== undefined && concrete !== undefined) {
    const thickness = tube.geometry.thickness
    if (tube.descriptor.shape === 'circle-tube' && concrete.descriptor.shape === 'circle') {
      const available = tube.geometry.outer - 2 * thickness
      if (!(concrete.geometry.diameter <= available + 1e-9)) {
        errors.push(
          partError(
            `parts.${String(concrete.index)}.diameter`,
            t('workbench.auto.67298c7a47', { p0: mmText(concrete.geometry.diameter) }) +
              t('workbench.auto.671b3c46aa', { p0: mmText(available), p1: mmText(tube.geometry.outer), p2: mmText(thickness) }) +
              t('workbench.auto.04e159de52'),
            'section-composite-invalid',
          ),
        )
      }
    } else if (tube.descriptor.shape === 'rect-tube' && concrete.descriptor.shape === 'rect') {
      const availableWidth = tube.geometry.outer - 2 * thickness
      const availableHeight = (tube.geometry.height ?? tube.geometry.outer) - 2 * thickness
      if (
        !(concrete.geometry.width <= availableWidth + 1e-9) ||
        !(concrete.geometry.height <= availableHeight + 1e-9)
      ) {
        errors.push(
          partError(
            `parts.${String(concrete.index)}.width`,
            t('workbench.auto.53989c5149', { p0: mmText(concrete.geometry.width), p1: mmText(concrete.geometry.height) }) +
              `${mmText(availableWidth)}×${mmText(availableHeight)}` +
              t('workbench.auto.36e9aaf76f', { p0: mmText(tube.geometry.outer), p1: mmText(tube.geometry.height ?? tube.geometry.outer), p2: mmText(thickness) }) +
              t('workbench.auto.15b6a740e3'),
            'section-composite-invalid',
          ),
        )
      }
    } else {
      errors.push(
        compositeError(
          'composition',
          t('workbench.auto.a2a99a9a99', { p0: template.label }) +
            t('workbench.auto.1b89231275', { p0: String(tube.descriptor.shape), p1: String(concrete.descriptor.shape) }),
        ),
      )
    }
  }

  if (errors.length > 0) return failPreview()

  const parts = prepared
    .slice()
    .sort((left, right) => left.index - right.index)
    .map((entry) => (entry === rebar ? rebarPart : buildPartOfEntry(entry)))

  const referenceMaterialId = compositeReferenceMaterialId(draft, concrete, materials)
  if (referenceMaterialId === undefined) {
    const wanted = String(draft?.composite?.referenceMaterialId ?? '')
    errors.push(
      compositeError(
        'reference-material',
        t('workbench.auto.d1e3ee6b14', { p0: wanted }),
      ),
    )
    return failPreview()
  }
  const composite = compositeMetaFromDraft(draft, template.compositeType, referenceMaterialId)
  const candidate = { name, family: 'frame', kind: 'composite', parts, composite }
  return {
    errors,
    values: candidate,
    preview: previewOfFrameSection(candidate, materials),
  }
}

/** 组合截面错误：字段名带 `section-composite-`，界面按"组合参数"整体显示。 */
function compositeError(field, message) {
  return {
    field: `section-composite-${field}`,
    code: 'section-composite-invalid',
    message,
  }
}

/** 单 part 错误（字段名 `parts.<i>.<key>`，红框 + 中文）。 */
function partError(field, message, code = 'part-geometry-invalid') {
  return { field, code, message }
}

/** 界面文本里的毫米数（`300` / `12.5`），只用于错误说明。 */
function mmText(metres) {
  return formatNumber(metres * 1000)
}

/** 草稿 offset `{y,z}`（m 文本，可负）→ `[y,z]`。留空当 0。 */
function parseOffsetDraft(offset) {
  if (offset === undefined || offset === null) return { ok: true, offset: [0, 0] }
  const textOf = (value) =>
    typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
  const yRaw = textOf(offset.y)
  const zRaw = textOf(offset.z)
  const parseOne = (raw) => {
    if (raw.trim() === '') return 0
    const value = parseNumberText(raw)
    return Number.isFinite(value) ? value : Number.NaN
  }
  const y = parseOne(yRaw)
  const z = parseOne(zRaw)
  if (!Number.isFinite(y) || !Number.isFinite(z)) {
    return {
      ok: false,
      message: t('workbench.defs.offset-invalid', {
        y: yRaw || '—',
        z: zRaw || '—',
      }),
    }
  }
  return { ok: true, offset: [y, z] }
}

/** 参考材料：显式选择必须在材料清单里；留空默认混凝土。 */
function compositeReferenceMaterialId(draft, concrete, materials) {
  const explicit =
    typeof draft?.composite?.referenceMaterialId === 'string'
      ? draft.composite.referenceMaterialId
      : ''
  if (explicit.trim() === '') return concrete?.materialId
  const wanted = explicit.trim()
  return (Array.isArray(materials) ? materials : []).some((material) => String(material?.id) === wanted)
    ? wanted
    : undefined
}

/** 组合元数据：type / referenceMaterialId 必给，code / confinement / slip 留空省略。 */
function compositeMetaFromDraft(draft, type, referenceMaterialId) {
  const composite = { type, referenceMaterialId }
  for (const key of ['code', 'confinement', 'slip']) {
    const raw = draft?.composite?.[key]
    if (typeof raw === 'string' && raw.trim() !== '') composite[key] = raw.trim()
  }
  return composite
}

/** part 几何的交叉约束（与 v8 校验器同口径；错误消息给出改哪一格）。 */
function checkPartGeometry(shape, geometry, index) {
  const prefix = `parts.${String(index)}`
  const fail = (field, message, code = 'part-geometry-invalid') => ({ field: `${prefix}.${field}`, code, message })
  switch (shape) {
    case 'circle-tube': {
      if (!(geometry.thickness < geometry.outer / 2)) {
        return fail('thickness', t('workbench.auto.08b558abc3', { p0: geometry.thickness, p1: geometry.outer / 2 }))
      }
      break
    }
    case 'rect-tube': {
      if (!(geometry.thickness < Math.min(geometry.outer, geometry.height) / 2)) {
        return fail('thickness', t('workbench.auto.5efaae32c1'))
      }
      break
    }
    case 'box': {
      if (!(geometry.wallThickness < Math.min(geometry.width, geometry.height) / 2)) {
        return fail('wallThickness', t('workbench.auto.dd45c17fe1'))
      }
      break
    }
    case 'I': {
      const webNet = geometry.height - geometry.flangeThickness - geometry.bottomFlangeThickness
      if (!(webNet > 0)) {
        return fail(
          'bottomFlangeThickness',
          t('workbench.auto.937a643862', { p0: formatNumber(webNet) }),
        )
      }
      if (!(geometry.flangeWidth >= geometry.webThickness)) {
        return fail('flangeWidth', t('workbench.auto.5acd00cb85'))
      }
      if (!(geometry.bottomFlangeWidth >= geometry.webThickness)) {
        return fail('bottomFlangeWidth', t('workbench.auto.30efac0a6a'))
      }
      break
    }
    case 'tee':
    case 'channel':
    case 'zed': {
      const webNet = shape === 'tee' ? geometry.height - geometry.flangeThickness : geometry.height - 2 * geometry.flangeThickness
      if (!(webNet > 0)) {
        return fail('flangeThickness', t('workbench.auto.9d42dd520e', { p0: shape === 'tee' ? 'h − tf' : 'h − 2·tf', p1: webNet }))
      }
      if (!(geometry.flangeWidth >= geometry.webThickness)) {
        return fail('flangeWidth', t('workbench.auto.d81f98cf27'))
      }
      break
    }
    case 'angle': {
      if (!(geometry.thickness <= geometry.legA && geometry.thickness <= geometry.legB)) {
        return fail('thickness', t('workbench.auto.1e17863e9e'))
      }
      break
    }
    case 'rebar-layer': {
      if (!Number.isInteger(geometry.layers) || geometry.layers <= 0) {
        return fail('layers', t('workbench.auto.44f979fc82'))
      }
      if (!Number.isInteger(geometry.barCount) || geometry.barCount <= 0) {
        return fail('barCount', t('workbench.auto.79b8cddf58'))
      }
      break
    }
    default:
      break
  }
  return undefined
}

/** prepared 条目 → v8 part（partId / shape 从模板描述符取）。 */
function buildPartOfEntry(entry, extra = {}) {
  const partId =
    typeof entry.draftPart?.partId === 'string' && entry.draftPart.partId !== ''
      ? entry.draftPart.partId
      : `part-${String(entry.index + 1)}`
  return buildV8Part({
    partId,
    role: entry.role,
    materialId: entry.materialId,
    shape: entry.descriptor.shape,
    geometry: entry.geometry,
    offset: entry.offset,
    ...extra,
  })
}

/** 把草稿字段 → v8 part（字段名逐字对应）。 */
function buildV8Part({ partId, role, materialId, shape, geometry, offset, positions }) {
  const base = {
    id: partId,
    role,
    materialId,
    shape,
  }
  if (shape === 'rebar-layer') {
    const layers = Math.round(geometry.layers)
    const barsPerLayer = Math.round(geometry.barCount)
    return {
      ...base,
      barDiameter: geometry.barDiameter,
      barCount: layers * barsPerLayer,
      positions: Array.isArray(positions) ? positions : [],
    }
  }
  const [offsetY, offsetZ] = offset ?? [0, 0]
  return {
    ...base,
    ...geometry,
    // v8 的 offset 可省略；默认形心（0,0）不写，保持 payload 最小。
    ...(offsetY !== 0 || offsetZ !== 0 ? { offset: [offsetY, offsetZ] } : {}),
  }
}

/**
 * 钢筋层自动布置：层数 × 每层根数，保护层到最外排钢筋**表面**，生成每根
 * 钢筋的截面局部坐标（米）。
 *
 * 坐标是**绝对截面坐标**（形心在原点），层沿 z 从下到上均分、每层沿 y 均分；
 * 最外排钢筋中心离混凝土边缘 = `cover + d/2`，所以表面对齐保护层。`positions`
 * 的长度 = layers × barsPerLayer，正好等于 v8 `barCount`（ADR-0059）。
 *
 * @returns {{ok:true, positions:number[][]} | {ok:false, reason:string, message:string}}
 */
export function rebarLayerPositions({
  layers,
  barsPerLayer,
  barDiameter,
  cover,
  width,
  height,
  offsetY = 0,
  offsetZ = 0,
}) {
  const layerCount = Math.round(layers)
  const perLayer = Math.round(barsPerLayer)
  if (!Number.isInteger(layerCount) || layerCount <= 0) {
    return { ok: false, reason: 'layers-invalid', message: t('workbench.auto.44f979fc82') }
  }
  if (!Number.isInteger(perLayer) || perLayer <= 0) {
    return { ok: false, reason: 'bars-per-layer-invalid', message: t('workbench.auto.79b8cddf58') }
  }
  if (!isPositiveFinite(barDiameter)) {
    return { ok: false, reason: 'bar-diameter-invalid', message: t('workbench.auto.4b77b36769') }
  }
  if (!isPositiveFinite(cover)) {
    return { ok: false, reason: 'cover-invalid', message: t('workbench.auto.eb1db59c6c') }
  }
  if (!isPositiveFinite(width) || !isPositiveFinite(height)) {
    return { ok: false, reason: 'bounds-invalid', message: t('workbench.auto.6d8fff790d') }
  }
  const halfWidth = width / 2 - cover - barDiameter / 2
  const halfHeight = height / 2 - cover - barDiameter / 2
  if (!(halfWidth >= 0) || !(halfHeight >= 0)) {
    return {
      ok: false,
      reason: 'cover-too-large',
      message:
        t('workbench.auto.9c70cb0f84', { p0: mmText(cover), p1: mmText(barDiameter / 2) }) +
        t('workbench.auto.761d4f6003', { p0: mmText(width / 2), p1: mmText(height / 2) }) +
        t('workbench.auto.c09b973cf0'),
    }
  }
  const spread = (count, half) =>
    count === 1 ? [0] : Array.from({ length: count }, (_, index) => -half + (2 * half * index) / (count - 1))
  const round = (value) => Math.round(value * 1e9) / 1e9
  const positions = []
  for (const z of spread(layerCount, halfHeight)) {
    for (const y of spread(perLayer, halfWidth)) {
      positions.push([round(y + offsetY), round(z + offsetZ)])
    }
  }
  return { ok: true, positions }
}

/**
 * 草稿 → 预览用 v8 parts（**只服务画轮廓 / 派生预览，不做材料校验**）。
 *
 * 与 `validateSectionDraft` 共用同一套字段名和钢筋布置公式，但允许材料还没选
 * （轮廓不依赖材料）；字段不完整 / 保护层放不下时返回 `undefined`，对话框显示
 * "暂不预览"占位，而不是按默认尺寸画一个假截面。
 */
export function framePreviewPartsOfDraft(draft, materials) {
  if (draft?.category !== 'frame') return undefined
  const template = templateOf(draft?.template, 'frame')
  if (template === undefined) return undefined
  const descriptors = templateParts(template)
  const draftParts = Array.isArray(draft?.parts) ? draft.parts : []
  const parsed = []
  for (const [index, descriptor] of descriptors.entries()) {
    const draftPart = draftParts[index] ?? {}
    const geometry = {}
    const linkedIBottom = descriptor.shape === 'I' && isIBottomLinked(draftPart)
    for (const field of partFieldsOfShape(descriptor.shape)) {
      if (linkedIBottom) {
        const pair = I_FLANGE_FIELD_PAIRS.find(([bottom]) => bottom === field.key)
        if (pair !== undefined) {
          if (geometry[pair[1]] === undefined) return undefined
          geometry[field.key] = geometry[pair[1]]
          continue
        }
      }
      const raw = typeof draftPart.fields?.[field.key] === 'string' ? draftPart.fields[field.key] : ''
      if (raw.trim() === '') return undefined
      const value = parseNumberText(raw)
      if (!Number.isFinite(value) || value <= 0) return undefined
      geometry[field.key] = value
    }
    const offsetResult =
      descriptor.offset === true || draftPart.offset !== undefined
        ? parseOffsetDraft(draftPart.offset)
        : { ok: true, offset: [0, 0] }
    if (!offsetResult.ok) return undefined
    parsed.push({
      descriptor,
      draftPart,
      geometry,
      offset: offsetResult.offset,
      role: descriptor.role ?? roleOfPreviewMaterial(draftPart.materialId, materials),
    })
  }
  const concrete = parsed.find(
    (entry) => entry.role === 'concrete' && entry.descriptor.shape === 'rect',
  )
  const parts = []
  for (const entry of parsed) {
    if (entry.descriptor.shape === 'rebar-layer') {
      if (concrete === undefined) return undefined
      const generated = rebarLayerPositions({
        layers: entry.geometry.layers,
        barsPerLayer: entry.geometry.barCount,
        barDiameter: entry.geometry.barDiameter,
        cover: entry.geometry.cover,
        width: concrete.geometry.width,
        height: concrete.geometry.height,
        offsetY: concrete.offset[0],
        offsetZ: concrete.offset[1],
      })
      if (!generated.ok) return undefined
      parts.push({
        id: entry.draftPart.partId ?? `part-${String(parts.length + 1)}`,
        role: entry.role,
        materialId: String(entry.draftPart.materialId ?? ''),
        shape: 'rebar-layer',
        barDiameter: entry.geometry.barDiameter,
        barCount: Math.round(entry.geometry.layers) * Math.round(entry.geometry.barCount),
        positions: generated.positions,
      })
      continue
    }
    const [offsetY, offsetZ] = entry.offset
    parts.push({
      id: entry.draftPart.partId ?? `part-${String(parts.length + 1)}`,
      role: entry.role,
      materialId: String(entry.draftPart.materialId ?? ''),
      shape: entry.descriptor.shape,
      ...entry.geometry,
      ...(offsetY !== 0 || offsetZ !== 0 ? { offset: [offsetY, offsetZ] } : {}),
    })
  }
  return parts
}

/** 预览时 role 由材料种类反推（材料未选时按模板描述符的 role）。 */
function roleOfPreviewMaterial(materialId, materials) {
  const material = (Array.isArray(materials) ? materials : []).find(
    (item) => String(item?.id) === String(materialId),
  )
  return material === undefined ? 'other' : defaultRoleOfKind(material.kind)
}

/** 派生量预览行（与属性面板同一组量：A / Iv / Iw / J / EA / EI / GJ / As）。 */
function previewOfFrameSection(section, materials) {
  const parts = Array.isArray(section.parts) ? section.parts : []
  const sectionMaterials = sectionMaterialsOf(section, materials)
  const materialNameOf = (materialId) =>
    String(sectionMaterials.find((material) => String(material?.id) === String(materialId))?.name ?? '')
  const rows = parts.map((part, index) => {
    const role = PART_ROLE_LABELS[part.role] ?? String(part.role ?? 'part')
    const materialName = materialNameOf(part.materialId)
    return {
      key: `part-${String(index + 1)}`,
      label: `part-${String(index + 1)}`,
      text: `${role} · ${partLabel(part)}${materialName === '' ? '' : ` · ${materialName}`}`,
      unit: '',
    }
  })
  // 参考材料：组合截面的换算基准（缺省 = 混凝土）；显式显示，避免用户以为
  // "参考材料就是第一个 part"。
  const referenceId =
    section.composite?.referenceMaterialId ?? parts[0]?.materialId
  const reference = sectionMaterials.find((material) => String(material?.id) === String(referenceId))
  if (reference !== undefined) {
    rows.push({
      key: 'reference-material',
      label: t('workbench.auto.50edbaeb9a'),
      text: `${String(reference.name ?? '')}（E=${formatSectionValue((reference.elastic?.E ?? Number.NaN) / 1000)} MPa）`,
      unit: '',
    })
  }
  const derived = frameSectionDerived(section, materials)
  if (derived === undefined) {
    return {
      ok: true,
      rows,
      summary: { materialName: sectionMaterialName(section, materials) },
    }
  }
  const isComposite = section.kind === 'composite'
  const definitions = [
    ['A', isComposite ? t('workbench.auto.343995aa7b') : t('workbench.auto.a9188b302b'), 'm²'],
    ['Iv', t('workbench.auto.b1a09d6262'), 'm⁴'],
    ['Iw', t('workbench.auto.e2be058d35'), 'm⁴'],
    ['J', t('workbench.auto.4c20ae65c8'), 'm⁴'],
    ['EA', t('workbench.auto.e3a1257c96'), 'N'],
    ['EIv', t('workbench.auto.e75f28b55a'), 'N·m²'],
    ['EIw', t('workbench.auto.0ae32a9968'), 'N·m²'],
    ['GJ', t('workbench.auto.8fd60914c8'), 'N·m²'],
    ['Asv', t('workbench.auto.48976d9e3b'), 'm²'],
    ['Asw', t('workbench.auto.3d8592fb94'), 'm²'],
    // 质量线密度：文档口径 density(kN/m³) × A(m²) = kN/m；组合截面按 Σρ_i·A_i。
    ['massPerLength', t('workbench.auto.d8d4c1a491'), 'kN/m'],
  ]
  for (const [key, label, unit] of definitions) {
    rows.push({ key, label, text: formatSectionValue(derived[key]), unit, value: derived[key] })
  }
  return {
    ok: true,
    rows,
    summary: {
      materialName: sectionMaterialName(section, materials),
      derived,
    },
  }
}

/** 从 `usage` 快照读某个定义被多少根构件引用；读不到按 0（新建的定义）。 */
export function usageCount(usage, kind, id) {
  const table =
    usage?.[
      kind === 'material'
        ? 'materials'
        : kind === 'frame-section'
          ? 'frameSections'
          : kind === 'surface-section'
            ? 'surfaceSections'
            : kind === 'solid-section'
              ? 'solidSections'
              : kind === 'cable-section' || kind === 'cable'
                ? 'cableSections'
                : kind === 'time-function'
                  ? 'functions'
                  : kind === 'mass-source'
                    ? 'massSources'
                    : 'sections'
    ]
  if (table === null || typeof table !== 'object') return 0
  const count = table[String(id)]
  return typeof count === 'number' && Number.isFinite(count) ? count : 0
}

/** 左列表里一行定义的名字与引用数：`C30（4）`。 */
export function definitionRowLabel(definition, usage, kind) {
  const name =
    typeof definition?.name === 'string' && definition.name.trim() !== ''
      ? definition.name
      : `#${String(definition?.id ?? '?')}`
  const count = usageCount(usage, kind, definition?.id)
  return `${name}（${count}）`
}

/**
 * 把库清单摊平成"可导入条目"列表（选择框用）。
 *
 * `kind` 过滤材料库 / 截面库；没有条目的库不出现。选择值用
 * `libraryId\u0000entryId`：库 id 与条目 id 各自可能含分隔符，NUL 不会拼歧义。
 */
export function libraryChoices(libraries, kind) {
  const list = Array.isArray(libraries) ? libraries : []
  const choices = []
  for (const library of list) {
    if (library?.kind !== kind) continue
    const entries = Array.isArray(library.entries) ? library.entries : []
    for (const entry of entries) {
      if (typeof entry?.entryId !== 'string') continue
      choices.push({
        value: `${library.id}\u0000${entry.entryId}`,
        label: `${library.label ?? library.id} · ${entry.name ?? entry.entryId}`,
        libraryId: library.id,
        entryId: entry.entryId,
      })
    }
  }
  return choices
}

/** 解析 {@link libraryChoices} 的选择值；畸形值返回 undefined（不猜）。 */
export function parseLibraryChoice(value) {
  if (typeof value !== 'string') return undefined
  const [libraryId, entryId] = value.split('\u0000')
  if (typeof libraryId !== 'string' || libraryId === '') return undefined
  if (typeof entryId !== 'string' || entryId === '') return undefined
  return { libraryId, entryId }
}
