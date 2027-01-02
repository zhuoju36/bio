/**
 * Link 属性库（v10 / ADR-0100）的**纯数据层与显示摘要**。
 *
 * 这里只做三件事：
 *  1. 草稿 ↔ `LinkPropertyDef` 的转换（对话框只编辑字符串字段）；
 *  2. 与后端校验器同口径的即时校验（字段名一致，错误路径用
 *     `linkProperty.<字段>`，界面据此把红框标到对应输入）；
 *  3. 属性面板 / 模型树用的只读摘要（类型、方向参数、6×6 耦合矩阵摘要）。
 *
 * 真正的权威仍是 `bio-struct-analysis` 的 `validateProjectDocumentV8`；本模块
 * 只在浏览器里提前给用户定位错误，不发明新的字段语义。所有字段名严格按
 * `LinkPropertyDef` / `LinkDirectionalProps`（契约 §2.2）。
 */

import { t } from './i18n.js'
import { uniqueDefinitionName } from './definition-defaults.js'
import { formatNumber } from './units.js'

/** Link 属性类型（顺序与契约 `LINK_PROPERTY_TYPES` 一致）。 */
export const LINK_PROPERTY_TYPES = Object.freeze([
  'linear',
  'coupled-linear',
  'multi-linear-elastic',
  'multi-linear-plastic',
  'gap',
  'hook',
  'damper',
  'plastic-wen',
  'rubber-isolator',
  'high-damping-rubber-isolator',
  'friction-isolator',
  'tc-friction-isolator',
])

/** 6 个局部自由度（SAP 的 U1/U2/U3/R1/R2/R3 顺序）。 */
export const LINK_DOFS = Object.freeze(['U1', 'U2', 'U3', 'R1', 'R2', 'R3'])

const TYPE_LABEL_KEYS = Object.freeze({
  linear: 'workbench.link.property.type.linear',
  'coupled-linear': 'workbench.link.property.type.coupled-linear',
  'multi-linear-elastic': 'workbench.link.property.type.multi-linear-elastic',
  'multi-linear-plastic': 'workbench.link.property.type.multi-linear-plastic',
  gap: 'workbench.link.property.type.gap',
  hook: 'workbench.link.property.type.hook',
  damper: 'workbench.link.property.type.damper',
  'plastic-wen': 'workbench.link.property.type.plastic-wen',
  'rubber-isolator': 'workbench.link.property.type.rubber-isolator',
  'high-damping-rubber-isolator': 'workbench.link.property.type.high-damping-rubber-isolator',
  'friction-isolator': 'workbench.link.property.type.friction-isolator',
  'tc-friction-isolator': 'workbench.link.property.type.tc-friction-isolator',
})

/** 类型的显示名；未知类型原样返回（不编造）。 */
export function linkPropertyTypeLabel(type) {
  const key = TYPE_LABEL_KEYS[type]
  return key === undefined ? String(type ?? '') : t(key)
}

export function isLinkPropertyType(type) {
  return LINK_PROPERTY_TYPES.includes(type)
}

/** 自由度是平动还是转动（决定单位和默认连接语义）。 */
export function isRotationDof(dof) {
  return String(dof).startsWith('R')
}

export function linkDofStiffnessUnit(dof) {
  return isRotationDof(dof) ? 'N·m/rad' : 'N/m'
}

export function linkDofDampingUnit(dof) {
  return isRotationDof(dof) ? 'N·m·s/rad' : 'N·s/m'
}

/** 各非线性类型在**每个方向**上需要显示 / 编辑的关键字段。 */
const TYPE_DIRECTION_FIELDS = Object.freeze({
  linear: [],
  'coupled-linear': [],
  'multi-linear-elastic': ['stiffness', 'curve'],
  'multi-linear-plastic': [
    'curve',
    'hysteresis',
    'yieldStrength',
    'postYieldStiffnessRatio',
    'stiffnessDegradation',
    'strengthDegradation',
  ],
  gap: ['stiffness', 'opening'],
  hook: ['stiffness', 'opening'],
  damper: ['stiffness', 'damping', 'dampingExponent'],
  'plastic-wen': [
    'stiffness',
    'yieldStrength',
    'yieldExponent',
    'postYieldStiffnessRatio',
    'stiffnessDegradation',
    'strengthDegradation',
  ],
  'rubber-isolator': [
    'stiffness',
    'damping',
    'yieldStrength',
    'postYieldStiffnessRatio',
    'stiffnessDegradation',
    'strengthDegradation',
  ],
  'high-damping-rubber-isolator': [
    'stiffness',
    'damping',
    'yieldStrength',
    'postYieldStiffnessRatio',
    'stiffnessDegradation',
    'strengthDegradation',
  ],
  'friction-isolator': [
    'stiffness',
    'radius',
    'frictionCoefficientSlow',
    'frictionCoefficientFast',
    'rateParameter',
    'uplift',
    'upliftClearance',
    'tensionStiffness',
    'tensionYieldStrength',
  ],
  'tc-friction-isolator': [
    'stiffness',
    'radius',
    'frictionCoefficientSlow',
    'frictionCoefficientFast',
    'rateParameter',
    'uplift',
    'upliftClearance',
    'tensionStiffness',
    'tensionYieldStrength',
  ],
})

/** 某类型在方向卡片里显示的字段（不含 common 的 effective* / fixed / nonlinear）。 */
export function directionFieldKeysOfType(type) {
  return TYPE_DIRECTION_FIELDS[type] ?? []
}

/** 滞回模型枚举的本地化显示名；未知值原样返回。 */
const HYSTERESIS_LABEL_KEYS = Object.freeze({
  kinematic: 'workbench.link.property.hysteresis.kinematic',
  takeda: 'workbench.link.property.hysteresis.takeda',
  pivot: 'workbench.link.property.hysteresis.pivot',
})

export function linkHysteresisLabel(value) {
  const key = HYSTERESIS_LABEL_KEYS[value]
  return key === undefined ? String(value ?? '') : t(key)
}

/** 顶层可选字段的本地化名称（错误消息不能再显示 mass / defLength 等内部键）。 */
const TOP_FIELD_LABEL_KEYS = Object.freeze({
  mass: 'workbench.link.property.mass',
  weight: 'workbench.link.property.weight',
  defLength: 'workbench.link.property.def-length',
  defArea: 'workbench.link.property.def-area',
  rotInertia: 'workbench.link.property.rot-inertia',
  pDelta: 'workbench.link.property.p-delta',
})

function topFieldLabel(key) {
  const labelKey = TOP_FIELD_LABEL_KEYS[key]
  return labelKey === undefined ? String(key) : t(labelKey)
}

function directionFieldLabel(key) {
  const meta = DIRECTION_FIELD_META[key]
  return typeof meta?.label === 'function' ? meta.label() : String(key)
}

/** 方向字段元数据（标签 / 类型 / 单位 / 是否按类型必填）。 */
export const DIRECTION_FIELD_META = Object.freeze({
  fixed: { kind: 'boolean', label: () => t('workbench.auto.a34c8f772a') },
  effectiveStiffness: { kind: 'number', label: () => t('workbench.auto.b8e6ea4bee'), unit: (dof) => linkDofStiffnessUnit(dof) },
  effectiveDamping: { kind: 'number', label: () => t('workbench.auto.2f89629cc0'), unit: (dof) => linkDofDampingUnit(dof) },
  nonlinear: { kind: 'boolean', label: () => t('workbench.auto.04e235f602') },
  stiffness: { kind: 'number', label: () => t('workbench.auto.a7533559db'), unit: (dof) => linkDofStiffnessUnit(dof) },
  damping: { kind: 'number', label: () => t('workbench.auto.a0e4c9ad31'), unit: (dof) => (isRotationDof(dof) ? 'N·m·(s/rad)^α' : 'N·(s/m)^α') },
  dampingExponent: { kind: 'number', label: () => t('workbench.auto.f3402e9540') },
  curve: { kind: 'curve', label: () => t('workbench.auto.6d20ae26c3') },
  hysteresis: {
    kind: 'select',
    label: () => t('workbench.auto.0b307875b1'),
    options: ['kinematic', 'takeda', 'pivot'],
    optionLabel: linkHysteresisLabel,
  },
  opening: { kind: 'number', label: () => t('workbench.auto.b34587c2b6'), unit: (dof) => (isRotationDof(dof) ? 'rad' : 'm') },
  yieldStrength: { kind: 'number', label: () => t('workbench.auto.7138750671'), unit: (dof) => (isRotationDof(dof) ? 'N·m' : 'N') },
  postYieldStiffnessRatio: { kind: 'number', label: () => t('workbench.auto.5da9faff6b') },
  yieldExponent: { kind: 'number', label: () => t('workbench.auto.8b4cc6bb4c') },
  stiffnessDegradation: { kind: 'number', label: () => t('workbench.auto.ad07a13eb6') },
  strengthDegradation: { kind: 'number', label: () => t('workbench.auto.5e5249d61f') },
  radius: { kind: 'number', label: () => t('workbench.auto.0bc71d9fb8'), unit: () => 'm' },
  frictionCoefficientSlow: { kind: 'number', label: () => t('workbench.auto.8c6d46c09f') },
  frictionCoefficientFast: { kind: 'number', label: () => t('workbench.auto.1698af168b') },
  rateParameter: { kind: 'number', label: () => t('workbench.auto.9512c43f39') },
  uplift: { kind: 'boolean', label: () => t('workbench.auto.b251af1578') },
  upliftClearance: { kind: 'number', label: () => t('workbench.auto.25891f5779'), unit: () => 'm' },
  tensionStiffness: { kind: 'number', label: () => t('workbench.auto.80b426fa99'), unit: (dof) => linkDofStiffnessUnit(dof) },
  tensionYieldStrength: {
    kind: 'number',
    label: () => t('workbench.auto.4999ff9fc6'),
    unit: (dof) => (isRotationDof(dof) ? 'N·m' : 'N'),
  },
})

const DIRECTION_TEXT_KEYS = Object.freeze([
  ['stiffness', 'stiffness'],
  ['damping', 'damping'],
  ['dampingExponent', 'dampingExponent'],
  ['opening', 'opening'],
  ['yieldStrength', 'yieldStrength'],
  ['postYieldStiffnessRatio', 'postYieldStiffnessRatio'],
  ['yieldExponent', 'yieldExponent'],
  ['stiffnessDegradation', 'stiffnessDegradation'],
  ['strengthDegradation', 'strengthDegradation'],
  ['radius', 'radius'],
  ['frictionCoefficientSlow', 'frictionCoefficientSlow'],
  ['frictionCoefficientFast', 'frictionCoefficientFast'],
  ['rateParameter', 'rateParameter'],
  ['upliftClearance', 'upliftClearance'],
  ['tensionStiffness', 'tensionStiffness'],
  ['tensionYieldStrength', 'tensionYieldStrength'],
])

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function textOf(value) {
  return finiteNumber(value) === undefined ? '' : String(value)
}

/** 紧凑数字（与 Link 对话框同一口径）。 */
export function formatLinkPropertyNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const magnitude = Math.abs(value)
  if (magnitude >= 1e4 || magnitude < 1e-3) {
    return value
      .toExponential()
      .replace('e+', 'e')
      .replace('e-0', 'e-')
  }
  return formatNumber(value, 6)
}

/** 曲线点列 → 文本（每行 `displacement, force`）。 */
export function linkCurveText(curve) {
  if (!Array.isArray(curve)) return ''
  return curve
    .filter((point) => point !== null && typeof point === 'object')
    .map((point) => `${textOf(point.displacement)}, ${textOf(point.force)}`)
    .join('\n')
}

/** 6×6 矩阵（行主序 36 数）→ 6 行文本。 */
export function linkMatrixText(matrix) {
  if (!Array.isArray(matrix) || matrix.length !== 36) return ''
  const rows = []
  for (let row = 0; row < 6; row += 1) {
    rows.push(matrix.slice(row * 6, row * 6 + 6).map((value) => textOf(value)).join(' '))
  }
  return rows.join('\n')
}

/** 文本 → 曲线；任何一行解析失败 / 位移不升序时返回可读错误（不抛）。 */
export function linkCurveFromText(text) {
  const lines = String(text ?? '')
    .split(/\r?\n|;/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (lines.length === 0) return { ok: true, curve: [] }
  const curve = []
  let previous
  for (const [index, line] of lines.entries()) {
    const parts = line.split(/[\s,]+/).filter((part) => part !== '')
    if (parts.length !== 2) {
      return { ok: false, message: t('workbench.auto.637afef354', { p0: String(index + 1) }) }
    }
    const displacement = Number(parts[0])
    const force = Number(parts[1])
    if (!Number.isFinite(displacement) || !Number.isFinite(force)) {
      return { ok: false, message: t('workbench.auto.67622217b8', { p0: String(index + 1) }) }
    }
    if (previous !== undefined && !(displacement > previous)) {
      return {
        ok: false,
        message: t('workbench.auto.1d5c69c05a', { p0: String(index + 1), p1: displacement, p2: previous }),
      }
    }
    previous = displacement
    curve.push({ displacement, force })
  }
  return { ok: true, curve }
}

/** 文本 → 6×6 矩阵；非 36 个数 / 非有限 / 不对称时返回可读错误。 */
export function linkMatrixFromText(text) {
  const raw = String(text ?? '')
    .split(/[\s,;]+/)
    .filter((part) => part !== '')
  if (raw.length === 0) return { ok: true, matrix: undefined }
  if (raw.length !== 36) {
    return { ok: false, message: t('workbench.auto.6ccd3ea3de', { p0: String(raw.length) }) }
  }
  const matrix = raw.map((part) => Number(part))
  if (!matrix.every((value) => Number.isFinite(value))) {
    return { ok: false, message: t('workbench.auto.5a3a3d4c38') }
  }
  for (let row = 0; row < 6; row += 1) {
    for (let column = row + 1; column < 6; column += 1) {
      const a = matrix[row * 6 + column]
      const b = matrix[column * 6 + row]
      if (Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))) {
        return {
          ok: false,
          message: t('workbench.auto.a27dfb256d', { p0: String(row + 1), p1: String(column + 1), p2: a, p3: String(column + 1), p4: String(row + 1), p5: b }),
        }
      }
    }
  }
  return { ok: true, matrix }
}

/* ─────────────────────────── 草稿 ─────────────────────────── */

export function blankLinkDirectionDraft() {
  return {
    enabled: true,
    fixed: false,
    effectiveStiffness: '0',
    effectiveDamping: '',
    nonlinear: false,
    stiffness: '',
    damping: '',
    dampingExponent: '',
    curve: '',
    hysteresis: '',
    opening: '',
    yieldStrength: '',
    postYieldStiffnessRatio: '',
    yieldExponent: '',
    stiffnessDegradation: '',
    strengthDegradation: '',
    radius: '',
    frictionCoefficientSlow: '',
    frictionCoefficientFast: '',
    rateParameter: '',
    uplift: false,
    upliftClearance: '',
    tensionStiffness: '',
    tensionYieldStrength: '',
  }
}

export function blankLinkPropertyDraft(type = 'linear') {
  const directions = {}
  for (const dof of LINK_DOFS) {
    directions[dof] = {
      ...blankLinkDirectionDraft(),
      enabled: type !== 'coupled-linear',
    }
  }
  return {
    name: '',
    type,
    mass: '',
    weight: '',
    rotInertia: ['', '', ''],
    defLength: '',
    defArea: '',
    pDelta: ['', '', '', ''],
    directions,
    coupledStiffness: '',
    coupledDamping: '',
    frequencyDependent: '',
  }
}

/**
 * 新建连接属性：唯一名称 + 默认刚性连接模板（六个方向固结）。
 *
 * 刚性是物理含义明确且能通过校验的起点；用户仍可逐方向取消固结并填写
 * 有效刚度。若用户切换为其它类型，校验与必填提示按原规则工作。
 */
export function newLinkPropertyDraft(options = {}) {
  const type = isLinkPropertyType(options.type) ? options.type : 'linear'
  const draft = blankLinkPropertyDraft(type)
  draft.name = uniqueDefinitionName(
    t('workbench.default-name.link-property'),
    options.existingNames,
  )
  if (type === 'linear' && options.preset !== 'custom') {
    for (const dof of LINK_DOFS) draft.directions[dof].fixed = true
  }
  return draft
}

/** 现有 `LinkPropertyDef` → 编辑草稿（数值保留键入形态）。 */
export function linkPropertyDraftOf(property) {
  const source = property !== null && typeof property === 'object' ? property : {}
  const type = isLinkPropertyType(source.type) ? source.type : 'linear'
  const draft = blankLinkPropertyDraft(type)
  draft.name = typeof source.name === 'string' ? source.name : ''
  draft.mass = textOf(source.mass)
  draft.weight = textOf(source.weight)
  if (Array.isArray(source.rotInertia)) {
    draft.rotInertia = [textOf(source.rotInertia[0]), textOf(source.rotInertia[1]), textOf(source.rotInertia[2])]
  }
  draft.defLength = textOf(source.defLength)
  draft.defArea = textOf(source.defArea)
  if (Array.isArray(source.pDelta)) {
    draft.pDelta = source.pDelta.slice(0, 4).map((value) => textOf(value))
    while (draft.pDelta.length < 4) draft.pDelta.push('')
  }
  draft.coupledStiffness = linkMatrixText(source.coupledStiffness)
  draft.coupledDamping = linkMatrixText(source.coupledDamping)
  draft.frequencyDependent =
    source.frequencyDependent === undefined ? '' : JSON.stringify(source.frequencyDependent)
  const directions = source.directions !== null && typeof source.directions === 'object' ? source.directions : {}
  for (const dof of LINK_DOFS) {
    const raw = directions[dof]
    const direction = blankLinkDirectionDraft()
    if (raw === null || typeof raw !== 'object') {
      direction.enabled = false
      draft.directions[dof] = direction
      continue
    }
    direction.enabled = true
    direction.fixed = raw.fixed === true
    direction.effectiveStiffness = textOf(raw.effectiveStiffness)
    direction.effectiveDamping = textOf(raw.effectiveDamping)
    direction.nonlinear = raw.nonlinear === true
    for (const key of Object.keys(DIRECTION_FIELD_META)) {
      if (key === 'fixed' || key === 'effectiveStiffness' || key === 'effectiveDamping' || key === 'nonlinear') {
        continue
      }
      if (key === 'curve') {
        direction.curve = linkCurveText(raw.curve)
      } else if (key === 'hysteresis') {
        direction.hysteresis = typeof raw.hysteresis === 'string' ? raw.hysteresis : ''
      } else if (DIRECTION_FIELD_META[key].kind === 'boolean') {
        direction[key] = raw[key] === true
      } else {
        direction[key] = textOf(raw[key])
      }
    }
    draft.directions[dof] = direction
  }
  return draft
}

/** `[复制]`：名称加「副本」，其余原样复制。 */
export function copyLinkPropertyDraft(draft) {
  const base = typeof draft?.name === 'string' ? draft.name.trim() : ''
  const copy = structuredCloneSafe(draft)
  copy.name = base === '' ? t('workbench.auto.d99cf1c8d7') : t('workbench.auto.11ed043c6f', { p0: base })
  return copy
}

function structuredCloneSafe(value) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch {
      // 畸形草稿退回手工拷贝。
    }
  }
  return JSON.parse(JSON.stringify(value))
}

/* ─────────────────────────── 校验 ─────────────────────────── */

function parseOptionalNumber(text, { min, positive = false } = {}) {
  if (text === undefined || text === null) return { state: 'empty' }
  const trimmed = String(text).trim()
  if (trimmed === '') return { state: 'empty' }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return { state: 'invalid' }
  if (positive && !(value > 0)) return { state: 'invalid' }
  if (min !== undefined && value < min) return { state: 'invalid' }
  return { state: 'value', value }
}

/**
 * 校验 Link 属性草稿。
 *
 * @returns {{errors:{field:string,message:string}[], values?: object}}
 */
export function validateLinkPropertyDraft(draft, options = {}) {
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  const name = typeof draft?.name === 'string' ? draft.name.trim() : ''
  if (name === '') push('linkProperty.name', t('workbench.auto.0a1c13e628'))
  const properties = Array.isArray(options.properties) ? options.properties : []
  const selfId = options.selfId
  if (
    name !== '' &&
    properties.some((entry) => String(entry?.id) !== String(selfId) && String(entry?.name ?? '').trim() === name)
  ) {
    push('linkProperty.name', t('workbench.auto.8eb520f45f', { p0: name }))
  }
  const type = draft?.type
  if (!isLinkPropertyType(type)) {
    push('linkProperty.type', t('workbench.auto.786b543498', {
      p0: LINK_PROPERTY_TYPES.map(linkPropertyTypeLabel).join(' / '),
    }))
  }

  const values = { name, type }
  const optionalFields = [
    ['mass', 'linkProperty.mass', { min: 0 }],
    ['weight', 'linkProperty.weight', { min: 0 }],
    ['defLength', 'linkProperty.defLength', { positive: true }],
    ['defArea', 'linkProperty.defArea', { positive: true }],
  ]
  for (const [key, field, rule] of optionalFields) {
    const parsed = parseOptionalNumber(draft?.[key], rule)
    if (parsed.state === 'invalid') {
      push(
        field,
        t('workbench.link-property.number-finite', {
          field: topFieldLabel(key),
          kind: t(
            rule.positive
              ? 'workbench.link-property.kind.positive'
              : 'workbench.link-property.kind.non-negative',
          ),
        }),
      )
    } else if (parsed.state === 'value') {
      values[key] = parsed.value
    }
  }
  for (const [key, count, field] of [
    ['rotInertia', 3, 'linkProperty.rotInertia'],
    ['pDelta', 4, 'linkProperty.pDelta'],
  ]) {
    const raw = Array.isArray(draft?.[key]) ? draft[key] : []
    const any = raw.some((value) => String(value ?? '').trim() !== '')
    if (!any) continue
    const parsed = raw.slice(0, count).map((value) => Number(String(value ?? '').trim()))
    if (parsed.length !== count || !parsed.every((value) => Number.isFinite(value))) {
      push(field, t('workbench.auto.7793fbcb59', { p0: topFieldLabel(key), p1: String(count) }))
    } else {
      values[key] = parsed
    }
  }

  // ── 方向属性 ────────────────────────────────────────────────
  const directions = {}
  let enabledCount = 0
  // 与内核校验同口径：只要有一个“未固结且显式 nonlinear=true”的方向，
  // 其它未标记非线性的方向就不必填本构参数；否则每个未固结方向都按该
  // 类型检查必填字段。固结方向（fixed=true）完全不需要曲线 / 非线性参数。
  const hasExplicitNonlinearDirection = LINK_DOFS.some((dof) => {
    const direction = draft?.directions?.[dof]
    return (
      direction !== undefined &&
      direction.enabled !== false &&
      direction.fixed !== true &&
      direction.nonlinear === true
    )
  })
  for (const dof of LINK_DOFS) {
    const direction = draft?.directions?.[dof]
    if (direction === undefined || direction.enabled === false) continue
    enabledCount += 1
    const prefix = `linkProperty.directions.${dof}`
    const out = {}
    // effectiveStiffness 必填（所有类型都在线性分析里使用它）。
    const effective = parseOptionalNumber(direction.effectiveStiffness, { min: 0 })
    if (effective.state !== 'value') {
      push(
        `${prefix}.effectiveStiffness`,
        t('workbench.auto.a14f37d302', {
          p0: dof,
          p1: t('workbench.link-property.effective-stiffness'),
        }),
      )
    } else {
      out.effectiveStiffness = effective.value
    }
    if (direction.fixed === true) out.fixed = true
    if (direction.nonlinear === true) out.nonlinear = true
    const damping = parseOptionalNumber(direction.effectiveDamping, { min: 0 })
    if (damping.state === 'invalid') {
      push(
        `${prefix}.effectiveDamping`,
        t('workbench.auto.1ce6d384c3', {
          p0: dof,
          p1: t('workbench.link-property.effective-damping'),
        }),
      )
    } else if (damping.state === 'value') {
      out.effectiveDamping = damping.value
    }

    const typeFields = directionFieldKeysOfType(type)
    for (const key of typeFields) {
      const meta = DIRECTION_FIELD_META[key]
      if (meta.kind === 'boolean') {
        if (direction[key] === true) out[key] = true
        continue
      }
      if (meta.kind === 'select') {
        if (typeof direction[key] === 'string' && direction[key] !== '') {
          if (!meta.options.includes(direction[key])) {
            push(
              `${prefix}.${key}`,
              t('workbench.auto.3a4d8d7fca', {
                p0: dof,
                p1: directionFieldLabel(key),
                p2: meta.options.map((option) => meta.optionLabel?.(option) ?? option).join(' / '),
              }),
            )
          } else {
            out[key] = direction[key]
          }
        }
        continue
      }
      if (meta.kind === 'curve') {
        const parsed = linkCurveFromText(direction.curve)
        if (!parsed.ok) {
          push(
            `${prefix}.curve`,
            `${dof} · ${directionFieldLabel('curve')}：${parsed.message}`,
          )
        } else if (parsed.curve.length > 0) {
          out.curve = parsed.curve
        }
        continue
      }
      const rule =
        key === 'yieldStrength' || key === 'tensionYieldStrength' || key === 'radius'
          ? { positive: true }
          : key === 'dampingExponent' || key === 'yieldExponent'
            ? { positive: true }
            : { min: 0 }
      if (key === 'opening') {
        const parsed = parseOptionalNumber(direction[key])
        if (parsed.state === 'invalid') {
          push(
            `${prefix}.${key}`,
            t('workbench.auto.467f496d55', { p0: dof, p1: directionFieldLabel(key) }),
          )
        }
        else if (parsed.state === 'value') out[key] = parsed.value
        continue
      }
      const parsed = parseOptionalNumber(direction[key], rule)
      if (parsed.state === 'invalid') {
        push(
          `${prefix}.${key}`,
          t('workbench.link-property.number-finite', {
            field: `${dof} · ${directionFieldLabel(key)}`,
            kind: t(
              rule.positive
                ? 'workbench.link-property.kind.positive'
                : 'workbench.link-property.kind.non-negative',
            ),
          }),
        )
      } else if (parsed.state === 'value') {
        out[key] = parsed.value
      }
    }

    // 类型必填字段。
    const requireKey = (key, reason) => {
      if (out[key] === undefined) {
        push(
          `${prefix}.${key}`,
          t('workbench.auto.68a47d7f45', {
            p0: dof,
            p1: directionFieldLabel(key),
            p2: reason,
          }),
        )
      }
    }
    // 与 validate-document.ts 的 requiresTypeFields 保持一致：
    // 固结方向不需要类型参数；显式非线性方向之外的未固结方向，只有在
    // 没有任何显式非线性方向时才按默认非线性路径检查。
    const requiresTypeFields =
      out.fixed !== true &&
      (out.nonlinear === true || !hasExplicitNonlinearDirection)
    if (requiresTypeFields) {
      const typeLabel = linkPropertyTypeLabel(type)
      if (type === 'gap' || type === 'hook') {
        requireKey('stiffness', t('workbench.auto.1cb344e70b', { p0: typeLabel }))
        requireKey('opening', t('workbench.auto.d8f6ae5a61', { p0: typeLabel }))
      } else if (type === 'damper') {
        requireKey('damping', t('workbench.auto.30ae74b3f9'))
      } else if (type === 'plastic-wen') {
        requireKey('yieldStrength', t('workbench.auto.eb94fe089e'))
      } else if (type === 'friction-isolator' || type === 'tc-friction-isolator') {
        requireKey('radius', t('workbench.auto.552911966b', { p0: typeLabel }))
        if (out.frictionCoefficientSlow === undefined && out.frictionCoefficientFast === undefined) {
          push(
            `${prefix}.frictionCoefficientSlow`,
            t('workbench.auto.406f15541b', { p0: dof }),
          )
        }
      } else if (type === 'multi-linear-elastic' || type === 'multi-linear-plastic') {
        if (out.curve === undefined) {
          push(`${prefix}.curve`, t('workbench.auto.9dbaf8d2a0', { p0: dof, p1: typeLabel }))
        } else if (out.curve.length < 2) {
          push(`${prefix}.curve`, t('workbench.auto.37f779d083', { p0: dof, p1: String(out.curve.length) }))
        }
      }
    }
    directions[dof] = out
  }
  if (enabledCount === 0 && type !== 'coupled-linear') {
    push(
      'linkProperty.directions',
      t('workbench.auto.18f4415f47', { p0: linkPropertyTypeLabel('coupled-linear') }),
    )
  }

  // ── 6×6 耦合矩阵 ────────────────────────────────────────────
  const coupledStiffness = linkMatrixFromText(draft?.coupledStiffness)
  const coupledDamping = linkMatrixFromText(draft?.coupledDamping)
  if (!coupledStiffness.ok) {
    push('linkProperty.coupledStiffness', coupledStiffness.message)
  } else if (coupledStiffness.matrix !== undefined) {
    values.coupledStiffness = coupledStiffness.matrix
  }
  if (!coupledDamping.ok) {
    push('linkProperty.coupledDamping', coupledDamping.message)
  } else if (coupledDamping.matrix !== undefined) {
    values.coupledDamping = coupledDamping.matrix
  }
  if (type === 'coupled-linear' && values.coupledStiffness === undefined) {
    push(
      'linkProperty.coupledStiffness',
      t('workbench.auto.afd4726529', { p0: linkPropertyTypeLabel('coupled-linear') }),
    )
  }

  // ── 频变属性（原样 JSON 承载；不在这里重写字段） ──────────────
  if (typeof draft?.frequencyDependent === 'string' && draft.frequencyDependent.trim() !== '') {
    try {
      const parsed = JSON.parse(draft.frequencyDependent)
      if (parsed === null || typeof parsed !== 'object') {
        push(
          'linkProperty.frequencyDependent',
          t('workbench.auto.7e491b555c', {
            p0: t('workbench.link.property.frequency-dependent'),
          }),
        )
      } else {
        values.frequencyDependent = parsed
      }
    } catch (error) {
      push(
        'linkProperty.frequencyDependent',
        t('workbench.auto.2994333898', {
          p0: t('workbench.link.property.frequency-dependent'),
          p1: error instanceof Error ? error.message : String(error),
        }),
      )
    }
  }

  if (Object.keys(directions).length > 0) values.directions = directions

  // linear：六个方向的有效刚度不能全 0（也没有 fixed）。
  if (type === 'linear') {
    const anyConnected = Object.values(directions).some(
      (direction) =>
        (typeof direction.effectiveStiffness === 'number' && direction.effectiveStiffness > 0) ||
        direction.fixed === true ||
        (typeof direction.stiffness === 'number' && direction.stiffness > 0),
    )
    if (!anyConnected) {
      push(
        'linkProperty.directions',
        t('workbench.auto.acd5d21088', { p0: linkPropertyTypeLabel('linear') }),
      )
    }
  }

  if (errors.length > 0) return { errors }
  return { errors, values }
}

/** 保存请求体：`{ action, id?, linkProperty? }`（与 `source.saveLinkProperty` 同口径）。 */
export function linkPropertyPayload(draft, values, { action = 'update', id } = {}) {
  if (action === 'delete') return { action: 'delete', id }
  if (action === 'create') return { action: 'create', linkProperty: values }
  return { action: 'update', id, linkProperty: values }
}

/* ─────────────────────────── 只读摘要 ─────────────────────────── */

/** 从文档里按 id 找 Link 属性（找不到返回 undefined，不猜）。 */
export function linkPropertyOf(document, id) {
  if (typeof id !== 'string' || id === '') return undefined
  const list = Array.isArray(document?.linkProperties) ? document.linkProperties : []
  return list.find((entry) => String(entry?.id) === id)
}

/** 一个方向属性的可读摘要：`固结 · ke=1e6 N/m · ce=10 N·s/m · 非线性`。 */
export function linkDirectionSummary(dof, direction) {
  if (direction === null || typeof direction !== 'object') return '—'
  const unit = linkDofStiffnessUnit(dof)
  const parts = []
  if (direction.fixed === true) parts.push(t('workbench.link.property.fixed'))
  if (finiteNumber(direction.effectiveStiffness) !== undefined) {
    parts.push(`ke=${formatLinkPropertyNumber(direction.effectiveStiffness)} ${unit}`)
  }
  if (finiteNumber(direction.effectiveDamping) !== undefined) {
    parts.push(
      `ce=${formatLinkPropertyNumber(direction.effectiveDamping)} ${linkDofDampingUnit(dof)}`,
    )
  }
  if (direction.nonlinear === true) parts.push(t('workbench.link.property.nonlinear'))
  for (const [key] of DIRECTION_TEXT_KEYS) {
    const value = direction[key]
    if (finiteNumber(value) === undefined) continue
    const unitText =
      key === 'stiffness'
        ? ` ${unit}`
        : key === 'opening'
          ? ` ${isRotationDof(dof) ? 'rad' : 'm'}`
          : ''
    parts.push(`${key}=${formatLinkPropertyNumber(value)}${unitText}`)
  }
  if (Array.isArray(direction.curve)) parts.push(t('workbench.auto.3db0165321', { p0: String(direction.curve.length) }))
  if (typeof direction.hysteresis === 'string') parts.push(`hysteresis=${direction.hysteresis}`)
  if (direction.uplift === true) parts.push('uplift')
  return parts.length === 0 ? '—' : parts.join(' · ')
}

/** 6×6 矩阵摘要：列出非零项（最多 36 项），空矩阵明确写"全 0"。 */
export function linkMatrixSummary(matrix, prefix = 'K') {
  if (!Array.isArray(matrix) || matrix.length !== 36) return '—'
  const entries = []
  for (let row = 0; row < 6; row += 1) {
    for (let column = 0; column < 6; column += 1) {
      const value = matrix[row * 6 + column]
      if (finiteNumber(value) === undefined || value === 0) continue
      entries.push(`${prefix}${String(row + 1)}${String(column + 1)}=${formatLinkPropertyNumber(value)}`)
    }
  }
  return entries.length === 0 ? t('workbench.link.property.matrix-zero') : entries.join(' · ')
}

/**
 * 属性面板 / 模型树用的只读摘要行。
 *
 * 返回 `{key, label, value}`；没有可选字段时不显示对应行，避免一堆空值。
 */
export function linkPropertySummaryRows(property) {
  if (property === null || typeof property !== 'object') return []
  const rows = []
  const add = (key, label, value) => rows.push({ key, label, value })
  add('name', t('workbench.link.property.name'), String(property.name ?? '—'))
  add('type', t('workbench.link.property.type'), linkPropertyTypeLabel(property.type))
  add('id', t('workbench.link.property.id'), `#${String(property.id ?? '?')}`)
  if (finiteNumber(property.mass) !== undefined) {
    add('mass', t('workbench.link.property.mass'), `${formatLinkPropertyNumber(property.mass)} kg`)
  }
  if (finiteNumber(property.weight) !== undefined) {
    add('weight', t('workbench.link.property.weight'), `${formatLinkPropertyNumber(property.weight)} N`)
  }
  if (Array.isArray(property.rotInertia)) {
    add(
      'rotInertia',
      t('workbench.link.property.rot-inertia'),
      property.rotInertia.map((value) => formatLinkPropertyNumber(value)).join(', ') + ' kg·m²',
    )
  }
  if (finiteNumber(property.defLength) !== undefined) {
    add('defLength', t('workbench.link.property.def-length'), `${formatLinkPropertyNumber(property.defLength)} m`)
  }
  if (finiteNumber(property.defArea) !== undefined) {
    add('defArea', t('workbench.link.property.def-area'), `${formatLinkPropertyNumber(property.defArea)} m²`)
  }
  if (Array.isArray(property.pDelta)) {
    add(
      'pDelta',
      t('workbench.link.property.p-delta'),
      property.pDelta.map((value) => formatLinkPropertyNumber(value)).join(', '),
    )
  }
  const directions = property.directions !== null && typeof property.directions === 'object' ? property.directions : {}
  for (const dof of LINK_DOFS) {
    if (directions[dof] === undefined) continue
    add(`directions.${dof}`, t('workbench.auto.d7ca22ec9a', { p0: dof }), linkDirectionSummary(dof, directions[dof]))
  }
  if (Array.isArray(property.coupledStiffness)) {
    add(
      'coupledStiffness',
      t('workbench.link.property.coupled-stiffness'),
      linkMatrixSummary(property.coupledStiffness),
    )
  }
  if (Array.isArray(property.coupledDamping)) {
    add(
      'coupledDamping',
      t('workbench.link.property.coupled-damping'),
      linkMatrixSummary(property.coupledDamping, 'C'),
    )
  }
  if (property.frequencyDependent !== null && typeof property.frequencyDependent === 'object') {
    const frequencies = Array.isArray(property.frequencyDependent.frequencies)
      ? property.frequencyDependent.frequencies
      : []
    add(
      'frequencyDependent',
      t('workbench.link.property.frequency-dependent'),
      t('workbench.auto.cef8acc011', { p0: String(frequencies.length), p1: frequencies.map((value) => formatLinkPropertyNumber(value)).join(', ') }),
    )
  }
  return rows
}

/** 模型树 / 属性面板里"Link 引用的属性"简短说明。 */
export function linkPropertyBrief(document, link) {
  const id = typeof link?.linkPropertyId === 'string' ? link.linkPropertyId : ''
  if (id === '') return undefined
  const property = linkPropertyOf(document, id)
  if (property === undefined) return { id, missing: true, text: t('workbench.auto.4aa98c27b5', { p0: id }) }
  return {
    id,
    missing: false,
    property,
    text: `${String(property.name ?? id)}（${linkPropertyTypeLabel(property.type)}）`,
  }
}
