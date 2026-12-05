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
 *   alpha? }, design?: { fc/ft/fy/fu/fcu(kPa) } }`；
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
  { value: 'concrete', label: '混凝土' },
  { value: 'steel', label: '钢' },
  { value: 'rebar', label: '钢筋' },
  { value: 'aluminum', label: '铝' },
  { value: 'other', label: '其它' },
]

/** 定义类别（三个入口 / 三个端点）。 */
export const SECTION_KIND_OPTIONS = [
  { value: 'frame', label: '框架截面' },
  { value: 'surface', label: '面截面' },
  { value: 'solid', label: '体块截面' },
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
  other: ['concrete', 'steel', 'rebar', 'aluminum', 'other'],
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
 * 混凝土看 fc / ft / fcu；钢 / 钢筋 / 铝看 fy / fu。全部可选（规范插件也能按
 * 牌号查表），填了就必须是非负数 MPa。
 */
export const DESIGN_FIELDS = Object.freeze({
  fc: { label: '轴心抗压 fc', kind: 'concrete' },
  ft: { label: '轴心抗拉 ft', kind: 'concrete' },
  fcu: { label: '立方体抗压 fcu', kind: 'concrete' },
  fy: { label: '屈服强度 fy', kind: 'metal' },
  fu: { label: '抗拉极限 fu', kind: 'metal' },
})

/** 某材料种类在界面上应显示的设计强度字段。 */
export function designFieldKeysOfKind(kind) {
  return kind === 'concrete' ? ['fc', 'ft', 'fcu'] : kind === 'other' ? [] : ['fy', 'fu']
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
  }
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
  }
}

/** `[复制]`：以当前草稿为模板新建（名字加 `-副本`，不复制 id）。 */
export function copyMaterialDraft(draft) {
  const base = typeof draft.name === 'string' ? draft.name.trim() : ''
  return { ...draft, name: base === '' ? '新材料-副本' : `${base}-副本` }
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
    errors.push({ field: 'name', message: '材料名称不能为空。' })
  } else if (materials.some((item) => item?.id !== selfId && item?.name?.trim() === name)) {
    errors.push({ field: 'name', message: `材料名称「${name}」已存在，请换一个名字。` })
  }

  const kind = draft.kind
  if (!MATERIAL_KIND_OPTIONS.some((item) => item.value === kind)) {
    errors.push({ field: 'kind', message: '材料种类必须是混凝土 / 钢 / 钢筋 / 铝 / 其它之一。' })
  }

  const grade = typeof draft.grade === 'string' ? draft.grade.trim() : ''
  if (grade !== '' && kind === '') {
    errors.push({ field: 'grade', message: '牌号必须配合材料种类填写。' })
  }

  const eGpa = parseNumberText(draft.E)
  if (typeof draft.E !== 'string' || draft.E.trim() === '') {
    errors.push({ field: 'E', message: '弹性模量 E 必填（GPa，必须为正）。' })
  } else if (!isPositiveFinite(eGpa)) {
    errors.push({ field: 'E', message: `弹性模量 E 必须为正（GPa），当前 ${draft.E.trim()}。` })
  }

  const nuText = typeof draft.nu === 'string' ? draft.nu.trim() : ''
  const nu = parseNumberText(draft.nu)
  if (nuText === '') {
    errors.push({ field: 'nu', message: '泊松比 ν 必填（(−1, 0.5) 内的有限数）。' })
  } else if (!Number.isFinite(nu) || nu <= -1 || nu >= 0.5) {
    errors.push({ field: 'nu', message: `泊松比 ν 必须在 (−1, 0.5) 之间，当前 ${nuText}。` })
  }

  const densityText = typeof draft.density === 'string' ? draft.density.trim() : ''
  const density = parseNumberText(draft.density)
  if (densityText === '') {
    errors.push({ field: 'density', message: '密度 ρ 必填（kN/m³，必须为正）。' })
  } else if (!isPositiveFinite(density)) {
    errors.push({ field: 'density', message: `密度 ρ 必须为正（kN/m³），当前 ${densityText}。` })
  }

  const alpha = optionalNumber(draft.alpha)
  if (alpha.state === 'invalid' || (alpha.state === 'value' && alpha.value < 0)) {
    errors.push({
      field: 'alpha',
      message: `线膨胀系数 α 必须是有限的非负数（1/℃），当前 ${String(draft.alpha).trim()}。`,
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
        message: `${DESIGN_FIELDS[key].label} 必须是有限的非负数（MPa），当前 ${String(draft[key]).trim()}。`,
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
 * `webThickness`…）；这样 `buildPart` 只是把字符串转数字，不存在"表单叫 b、
 * 文档叫 width"的映射表漂移。
 */
export const PART_SHAPE_FIELDS = Object.freeze({
  rect: [
    { key: 'width', label: '宽 b', defaultValue: 0.3 },
    { key: 'height', label: '高 h', defaultValue: 0.6 },
  ],
  circle: [{ key: 'diameter', label: '直径 d', defaultValue: 0.4 }],
  'circle-tube': [
    { key: 'outer', label: '外径 D', defaultValue: 0.4 },
    { key: 'thickness', label: '壁厚 t', defaultValue: 0.01 },
  ],
  'rect-tube': [
    { key: 'outer', label: '外宽 B', defaultValue: 0.4 },
    { key: 'height', label: '外高 H', defaultValue: 0.4 },
    { key: 'thickness', label: '壁厚 t', defaultValue: 0.01 },
  ],
  I: [
    { key: 'height', label: '总高 h', defaultValue: 0.4 },
    { key: 'flangeWidth', label: '翼缘宽 b', defaultValue: 0.2 },
    { key: 'webThickness', label: '腹板厚 tw', defaultValue: 0.008 },
    { key: 'flangeThickness', label: '翼缘厚 tf', defaultValue: 0.012 },
  ],
  box: [
    { key: 'width', label: '外廓宽 b', defaultValue: 0.3 },
    { key: 'height', label: '外廓高 h', defaultValue: 0.3 },
    { key: 'wallThickness', label: '壁厚 t', defaultValue: 0.01 },
  ],
  tee: [
    { key: 'height', label: '总高 h', defaultValue: 0.3 },
    { key: 'flangeWidth', label: '翼缘宽 bf', defaultValue: 0.2 },
    { key: 'webThickness', label: '腹板厚 tw', defaultValue: 0.008 },
    { key: 'flangeThickness', label: '翼缘厚 tf', defaultValue: 0.012 },
  ],
  channel: [
    { key: 'height', label: '总高 h', defaultValue: 0.3 },
    { key: 'flangeWidth', label: '翼缘宽 b', defaultValue: 0.1 },
    { key: 'webThickness', label: '腹板厚 tw', defaultValue: 0.008 },
    { key: 'flangeThickness', label: '翼缘厚 tf', defaultValue: 0.012 },
  ],
  angle: [
    { key: 'legA', label: '竖肢长 a', defaultValue: 0.1 },
    { key: 'legB', label: '水平肢长 b', defaultValue: 0.1 },
    { key: 'thickness', label: '肢厚 t', defaultValue: 0.01 },
  ],
  zed: [
    { key: 'height', label: '总高 h', defaultValue: 0.3 },
    { key: 'flangeWidth', label: '翼缘宽 b', defaultValue: 0.1 },
    { key: 'webThickness', label: '腹板厚 tw', defaultValue: 0.008 },
    { key: 'flangeThickness', label: '翼缘厚 tf', defaultValue: 0.012 },
  ],
  'rebar-layer': [
    { key: 'barDiameter', label: '钢筋直径 d', defaultValue: 0.02 },
    { key: 'barCount', label: '根数 n', defaultValue: 8 },
  ],
})

/** part 形状的中文名（模板下拉 / parts 卡标题）。 */
export const PART_SHAPE_LABELS = Object.freeze({
  rect: '矩形',
  circle: '实心圆',
  'circle-tube': '圆管',
  'rect-tube': '方管',
  I: 'H 型钢',
  box: '箱形',
  tee: 'T 形',
  channel: '槽钢',
  angle: '角钢',
  zed: 'Z 形',
  'rebar-layer': '钢筋层',
})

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
  { value: 'rect', label: '矩形', kind: 'uniform', parts: [{ role: null, shape: 'rect' }] },
  { value: 'circle', label: '实心圆', kind: 'uniform', parts: [{ role: null, shape: 'circle' }] },
  { value: 'circle-tube', label: '圆管', kind: 'uniform', parts: [{ role: null, shape: 'circle-tube' }] },
  { value: 'rect-tube', label: '方管', kind: 'uniform', parts: [{ role: null, shape: 'rect-tube' }] },
  { value: 'I', label: 'H 型钢', kind: 'uniform', parts: [{ role: null, shape: 'I' }] },
  { value: 'box', label: '箱形', kind: 'uniform', parts: [{ role: null, shape: 'box' }] },
  { value: 'tee', label: 'T 形', kind: 'uniform', parts: [{ role: null, shape: 'tee' }] },
  { value: 'channel', label: '槽钢', kind: 'uniform', parts: [{ role: null, shape: 'channel' }] },
  { value: 'angle', label: '角钢', kind: 'uniform', parts: [{ role: null, shape: 'angle' }] },
  { value: 'zed', label: 'Z 形', kind: 'uniform', parts: [{ role: null, shape: 'zed' }] },
  {
    value: 'SRC',
    label: 'SRC 型钢混凝土',
    kind: 'composite',
    compositeType: 'SRC',
    parts: [
      { role: 'concrete', shape: 'rect' },
      { role: 'steel', shape: 'I' },
      { role: 'rebar', shape: 'rebar-layer' },
    ],
  },
  {
    value: 'CFST',
    label: 'CFST 钢管混凝土',
    kind: 'composite',
    compositeType: 'CFST',
    parts: [
      { role: 'tube', shape: 'circle-tube' },
      { role: 'concrete', shape: 'circle' },
    ],
  },
])

/** 面截面模板：一个 part，厚度同时是 part 的几何。 */
export const SURFACE_TEMPLATES = Object.freeze([
  { value: 'rect', label: '矩形（板 / 墙）', shape: 'rect' },
  { value: 'circle', label: '圆形（圆板）', shape: 'circle' },
])

/** 面截面自动名：`面 200`（厚度 mm）。 */
export function surfaceSectionAutoName(thicknessMm) {
  const value = Number(thicknessMm)
  if (!Number.isFinite(value) || value <= 0) return ''
  return `面 ${formatNumber(value)}`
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
  if (category === 'surface') {
    const chosen = templateOf(template, 'surface') ?? SURFACE_TEMPLATES[0]
    return {
      name: '',
      category: 'surface',
      template: chosen.value,
      materialId: '',
      // 面厚度按 mm 输入（工程习惯）；保存时换算成 m。
      thickness: '',
    }
  }
  const chosen = templateOf(template, 'frame') ?? FRAME_TEMPLATES[0]
  return {
    name: '',
    category: 'frame',
    template: chosen.value,
    parts: templateParts(chosen).map((descriptor, index) => ({
      partId: `part-${String(index + 1)}`,
      role: descriptor.role,
      materialId: '',
      shape: descriptor.shape,
      fields: defaultFieldTexts(descriptor.shape),
    })),
  }
}

function defaultFieldTexts(shape) {
  const fields = {}
  for (const field of partFieldsOfShape(shape)) {
    fields[field.key] = String(field.defaultValue)
  }
  return fields
}

/** 模板切换时重建草稿 parts：保留同名 part 的字段值 / 材料（按角色匹配）。 */
export function draftWithTemplate(draft, templateValue) {
  const category = draft?.category === 'surface' ? 'surface' : 'frame'
  if (category === 'surface') {
    return { ...blankSectionDraft('surface', templateValue), name: draft?.name ?? '', materialId: draft?.materialId ?? '', thickness: draft?.thickness ?? '' }
  }
  const previous = Array.isArray(draft?.parts) ? draft.parts : []
  const next = blankSectionDraft('frame', templateValue)
  next.name = draft?.name ?? ''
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
    name: base === '' ? '新截面-副本' : `${base}-副本`,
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
    }
  }
  // 框架截面
  const parts = Array.isArray(source.parts) ? source.parts : []
  if (source.kind === 'composite') {
    const type = source.composite?.type === 'SRC' ? 'SRC' : source.composite?.type === 'CFST' ? 'CFST' : 'SRC'
    const template = type
    const descriptors = templateParts(templateOf(template, 'frame'))
    return {
      name: typeof source.name === 'string' ? source.name : '',
      category: 'frame',
      template,
      parts: descriptors.map((descriptor, index) => {
        const part =
          parts.find((candidate) => candidate?.role === descriptor.role && candidate?.shape === descriptor.shape) ??
          parts[index]
        return {
          partId: typeof part?.id === 'string' ? part.id : `part-${String(index + 1)}`,
          role: part?.role ?? descriptor.role,
          materialId: typeof part?.materialId === 'string' ? part.materialId : '',
          shape: part?.shape ?? descriptor.shape,
          fields: fieldTextsOfPart(part),
        }
      }),
    }
  }
  const part = parts[0]
  const shape = typeof part?.shape === 'string' ? part.shape : ''
  const template = templateOf(shape, 'frame') === undefined ? 'rect' : shape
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
        fields: fieldTextsOfPart(part),
        // polygon 之类 v8 没有 part 表达的旧形状：草稿保留原 shape，校验时给
        // "不支持"的显式错误，不静默换形状。
        unsupported: templateOf(shape, 'frame') === undefined ? shape : undefined,
      },
    ],
  }
}

function fieldTextsOfPart(part) {
  const fields = {}
  if (part === null || typeof part !== 'object') return fields
  for (const field of partFieldsOfShape(part.shape)) {
    const value = part[field.key]
    fields[field.key] = typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
  }
  return fields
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
    options.category ?? (draft?.category === 'surface' ? 'surface' : draft?.category === 'solid' ? 'solid' : 'frame')
  const byId = new Map(materials.map((material) => [String(material?.id), material]))

  const name = typeof draft?.name === 'string' ? draft.name.trim() : ''
  if (name === '') {
    errors.push({ field: 'name', message: '截面名称不能为空。' })
  } else if (sections.some((item) => item?.id !== selfId && item?.name?.trim() === name)) {
    errors.push({ field: 'name', message: `截面名称「${name}」已存在，请换一个名字。` })
  }

  if (category === 'solid') {
    const materialId = typeof draft?.materialId === 'string' ? draft.materialId : ''
    const material = byId.get(materialId)
    if (material === undefined) {
      errors.push({ field: 'materialId', message: '体块截面必须选择材料（体块的 E / ν / density 全部来自它）。' })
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
    { key: 'E', label: '弹性模量 E', text: formatSectionValue(summary.E), unit: 'MPa' },
    { key: 'nu', label: '泊松比 ν', text: String(summary.nu), unit: '—' },
    { key: 'density', label: '密度 ρ', text: formatSectionValue(summary.density), unit: 'kN/m³' },
  ]
}

/** 面截面：一个 rect / circle part，厚度 = part 的宽 / 直径（米）。 */
function validateSurfaceSectionDraft(draft, name, errors, byId) {
  const template = templateOf(draft?.template, 'surface') ?? SURFACE_TEMPLATES[0]
  const materialId = typeof draft?.materialId === 'string' ? draft.materialId : ''
  const material = byId.get(materialId)
  if (material === undefined) {
    errors.push({ field: 'materialId', message: '面截面必须选择材料（膜刚度 E·t 与弯曲刚度 E·t³ 都要 E）。' })
  }
  const thicknessMm = parseNumberText(draft?.thickness)
  if (typeof draft?.thickness !== 'string' || draft.thickness.trim() === '') {
    errors.push({ field: 'thickness', message: '面截面厚度必填（mm，必须为正）。' })
  } else if (!isPositiveFinite(thicknessMm)) {
    errors.push({ field: 'thickness', message: `面截面厚度必须为正（mm），当前 ${draft.thickness.trim()}。` })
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
  return {
    errors,
    values: { name, family: 'surface', kind: 'uniform', parts: [part], thickness },
    preview: {
      ok: true,
      rows: [
        { key: 'thickness', label: '厚度 t', text: formatNumber(thicknessMm), unit: 'mm' },
        { key: 'material', label: '材料', text: String(material.name ?? ''), unit: '' },
      ],
    },
  }
}

/** 框架截面：uniform 单 part 或 SRC / CFST 模板。 */
function validateFrameSectionDraft(draft, name, errors, byId) {
  const template = templateOf(draft?.template, 'frame')
  if (template === undefined) {
    const shape = Array.isArray(draft?.parts) ? draft.parts[0]?.shape : undefined
    const message =
      shape === 'polygon'
        ? '自定义轮廓（polygon）在 v8 暂不支持：请改用矩形 / 圆 / 管 / H / T / 槽钢 / 角钢 / Z 形 / 箱形模板，或删除后重建。'
        : `截面模板「${String(draft?.template ?? '')}」不在 v8 模板表里；请从列表里选择。`
    errors.push({ field: 'template', message })
    return { errors, preview: { ok: false, message } }
  }
  const descriptors = templateParts(template)
  const draftParts = Array.isArray(draft?.parts) ? draft.parts : []
  const unsupported = draftParts.find((part) => typeof part?.unsupported === 'string' && part.unsupported !== '')
  if (unsupported !== undefined) {
    const message =
      unsupported.unsupported === 'polygon'
        ? '自定义轮廓（polygon）在 v8 暂不支持：请改用矩形 / 圆 / 管 / H / T / 槽钢 / 角钢 / Z 形 / 箱形模板，或删除后重建。'
        : `截面形状「${unsupported.unsupported}」没有 v8 part 表达，不能在本对话框里编辑。`
    errors.push({ field: 'template', message })
    return { errors, preview: { ok: false, message } }
  }
  const parts = []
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
      errors.push({
        field: `parts.${String(index)}.materialId`,
        message: `第 ${String(index + 1)} 个 part（${PART_SHAPE_LABELS[descriptor.shape] ?? descriptor.shape}）必须选择材料。`,
      })
      continue
    }
    const effectiveRole = role ?? defaultRoleOfKind(material.kind)
    if (!roleAllowsMaterialKind(effectiveRole, material.kind)) {
      errors.push({
        field: `parts.${String(index)}.materialId`,
        message:
          `第 ${String(index + 1)} 个 part 的角色是 ${effectiveRole}，只能引用 ` +
          `${(ROLE_ALLOWED_KINDS[effectiveRole] ?? []).join(' / ')} 材料；` +
          `当前材料「${String(material.name ?? '')}」是 ${String(material.kind)}。`,
      })
      continue
    }
    const geometry = {}
    for (const field of partFieldsOfShape(descriptor.shape)) {
      const raw = typeof draftPart.fields?.[field.key] === 'string' ? draftPart.fields[field.key] : ''
      if (raw.trim() === '') {
        errors.push({
          field: `parts.${String(index)}.${field.key}`,
          message: `${PART_SHAPE_LABELS[descriptor.shape] ?? descriptor.shape} 的「${field.label}」必填（m）。`,
        })
        continue
      }
      const value = parseNumberText(raw)
      if (!isPositiveFinite(value)) {
        errors.push({
          field: `parts.${String(index)}.${field.key}`,
          message: `${PART_SHAPE_LABELS[descriptor.shape] ?? descriptor.shape} 的「${field.label}」必须为正（m），当前 ${raw.trim()}。`,
        })
        continue
      }
      geometry[field.key] = value
    }
    if (Object.keys(geometry).length !== partFieldsOfShape(descriptor.shape).length) continue
    const geometryError = checkPartGeometry(descriptor.shape, geometry, index)
    if (geometryError !== undefined) {
      errors.push(geometryError)
      continue
    }
    parts.push(buildV8Part({ partId: draftPart.partId ?? `part-${String(index + 1)}`, role: effectiveRole, materialId, shape: descriptor.shape, geometry }))
  }

  if (template.kind === 'composite') {
    if (parts.length !== descriptors.length) {
      // 有 part 未通过校验：不继续拼 composite，避免用半截 parts 做派生预览。
      return { errors, preview: { ok: false, message: errors[0]?.message ?? 'parts 未填完整。' } }
    }
    const concrete = parts.find((part) => part.role === 'concrete')
    if (concrete === undefined) {
      errors.push({ field: 'parts', message: `${template.label} 至少需要一块混凝土 part。` })
      return { errors, preview: { ok: false, message: errors[0].message } }
    }
    const candidate = {
      name,
      family: 'frame',
      kind: 'composite',
      parts,
      composite: {
        type: template.compositeType,
        referenceMaterialId: concrete.materialId,
      },
    }
    if (errors.length > 0) return { errors, preview: { ok: false, message: errors[0].message } }
    return {
      errors,
      values: candidate,
      preview: previewOfFrameSection(candidate, [...byId.values()]),
    }
  }

  if (parts.length !== 1) {
    return { errors, preview: { ok: false, message: errors[0]?.message ?? 'parts 未填完整。' } }
  }
  const candidate = { name, family: 'frame', kind: 'uniform', parts }
  if (errors.length > 0) return { errors, preview: { ok: false, message: errors[0].message } }
  return {
    errors,
    values: candidate,
    preview: previewOfFrameSection(candidate, [...byId.values()]),
  }
}

/** part 几何的交叉约束（与 v8 校验器同口径；错误消息给出改哪一格）。 */
function checkPartGeometry(shape, geometry, index) {
  const prefix = `parts.${String(index)}`
  const fail = (field, message) => ({ field: `${prefix}.${field}`, message })
  switch (shape) {
    case 'circle-tube': {
      if (!(geometry.thickness < geometry.outer / 2)) {
        return fail('thickness', `圆管的壁厚 t=${geometry.thickness} 必须小于外径/2=${geometry.outer / 2}（否则管壁相交）。`)
      }
      break
    }
    case 'rect-tube': {
      if (!(geometry.thickness < Math.min(geometry.outer, geometry.height) / 2)) {
        return fail('thickness', '方管壁厚 t 必须小于 min(外宽, 外高)/2（否则壁板相交）。')
      }
      break
    }
    case 'box': {
      if (!(geometry.wallThickness < Math.min(geometry.width, geometry.height) / 2)) {
        return fail('wallThickness', '箱形壁厚 t 必须小于 min(宽, 高)/2（否则壁板相交）。')
      }
      break
    }
    case 'tee':
    case 'channel':
    case 'zed': {
      const webNet = shape === 'tee' ? geometry.height - geometry.flangeThickness : geometry.height - 2 * geometry.flangeThickness
      if (!(webNet > 0)) {
        return fail('flangeThickness', `腹板净高必须 > 0（${shape === 'tee' ? 'h − tf' : 'h − 2·tf'}=${webNet}）。`)
      }
      if (!(geometry.flangeWidth >= geometry.webThickness)) {
        return fail('flangeWidth', '翼缘宽必须不小于腹板厚。')
      }
      break
    }
    case 'angle': {
      if (!(geometry.thickness <= geometry.legA && geometry.thickness <= geometry.legB)) {
        return fail('thickness', '肢厚不能大于两条肢长。')
      }
      break
    }
    case 'rebar-layer': {
      if (!Number.isInteger(geometry.barCount) || geometry.barCount <= 0) {
        return fail('barCount', '钢筋根数必须是正整数。')
      }
      break
    }
    default:
      break
  }
  return undefined
}

/** 把草稿字段 → v8 part（字段名逐字对应）。 */
function buildV8Part({ partId, role, materialId, shape, geometry }) {
  if (shape === 'rebar-layer') {
    const barDiameter = geometry.barDiameter
    const barCount = Math.round(geometry.barCount)
    return {
      id: partId,
      role,
      materialId,
      shape,
      barDiameter,
      barCount,
      // 模板只给根数 / 直径：钢筋沿"保护层内缩的矩形周长"均布，位置自动生成
      // （形心在截面中心、再叠加 offset）。P1 不做逐根坐标编辑器。
      positions: rebarRingPositions(barCount, barDiameter),
    }
  }
  return { id: partId, role, materialId, shape, ...geometry }
}

/**
 * 钢筋层模板的位置：沿保护层内缩的矩形周长均布。
 *
 * 保护层取 40 mm（工程常用），矩形半宽 / 半高按 SRC 混凝土的默认尺寸（0.4 /
 * 0.6）再内缩。位置只是**模板建议**，用户可以改根数 / 直径；逐根坐标编辑
 * 不在 P1（需要独立的钢筋布置图编辑器）。
 */
function rebarRingPositions(barCount, barDiameter) {
  const halfWidth = Math.max(0.02, 0.2 - 0.04)
  const halfHeight = Math.max(0.02, 0.3 - 0.04)
  const perimeter = 4 * (halfWidth + halfHeight)
  const positions = []
  for (let index = 0; index < barCount; index += 1) {
    let distance = (perimeter * index) / barCount
    let angle = 0
    if (distance < 2 * halfWidth) {
      const x = -halfWidth + distance
      positions.push([x, -halfHeight])
      continue
    }
    distance -= 2 * halfWidth
    if (distance < 2 * halfHeight) {
      positions.push([halfWidth, -halfHeight + distance])
      continue
    }
    distance -= 2 * halfHeight
    if (distance < 2 * halfWidth) {
      positions.push([halfWidth - distance, halfHeight])
      continue
    }
    distance -= 2 * halfWidth
    positions.push([-halfWidth, halfHeight - distance])
    void angle
  }
  void barDiameter
  return positions
}

/** 派生量预览行（与属性面板同一组量：A / Iy / Iz / J / EA / EI / GJ / As）。 */
function previewOfFrameSection(section, materials) {
  const parts = Array.isArray(section.parts) ? section.parts : []
  const rows = parts.map((part, index) => {
    const material = sectionMaterialsOf(section, materials).find((item) => item.id === part.materialId)
    return {
      key: `part-${String(index + 1)}`,
      label: `part-${String(index + 1)}`,
      text: `${partLabel(part)}${material === undefined ? '' : ` · ${String(material.name ?? '')}`}`,
      unit: '',
    }
  })
  const derived = frameSectionDerived(section, materials)
  if (derived === undefined) {
    return {
      ok: true,
      rows,
      summary: { materialName: sectionMaterialName(section, materials) },
    }
  }
  const definitions = [
    ['A', '面积 A', 'm²'],
    ['Iy', '惯性矩 Iy', 'm⁴'],
    ['Iz', '惯性矩 Iz', 'm⁴'],
    ['J', '扭转常数 J', 'm⁴'],
    ['EA', '轴向刚度 EA', 'N'],
    ['EIy', '弯曲刚度 EIy', 'N·m²'],
    ['EIz', '弯曲刚度 EIz', 'N·m²'],
    ['GJ', '扭转刚度 GJ', 'N·m²'],
    ['Asy', '剪切面积 Asy', 'm²'],
    ['Asz', '剪切面积 Asz', 'm²'],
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

/* ─────────────────────────── 使用计数 / 库选择 ─────────────────────────── */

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
