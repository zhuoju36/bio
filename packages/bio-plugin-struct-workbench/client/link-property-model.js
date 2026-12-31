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
  'multi-linear-elastic': ['curve'],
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
  damper: ['damping', 'dampingExponent'],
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

/** 方向字段元数据（标签 / 类型 / 单位 / 是否按类型必填）。 */
export const DIRECTION_FIELD_META = Object.freeze({
  fixed: { kind: 'boolean', label: () => '固结（Fixed）' },
  effectiveStiffness: { kind: 'number', label: () => '有效刚度 ke', unit: (dof) => linkDofStiffnessUnit(dof) },
  effectiveDamping: { kind: 'number', label: () => '有效阻尼 ce', unit: (dof) => linkDofDampingUnit(dof) },
  nonlinear: { kind: 'boolean', label: () => '非线性（Nonlinear）' },
  stiffness: { kind: 'number', label: () => '非线性刚度 k', unit: (dof) => linkDofStiffnessUnit(dof) },
  damping: { kind: 'number', label: () => '黏滞系数 C', unit: (dof) => (isRotationDof(dof) ? 'N·m·(s/rad)^α' : 'N·(s/m)^α') },
  dampingExponent: { kind: 'number', label: () => '速度指数 α' },
  curve: { kind: 'curve', label: () => '力-位移曲线（每行：位移, 力）' },
  hysteresis: {
    kind: 'select',
    label: () => '滞回模型',
    options: ['kinematic', 'takeda', 'pivot'],
  },
  opening: { kind: 'number', label: () => '初始开口', unit: (dof) => (isRotationDof(dof) ? 'rad' : 'm') },
  yieldStrength: { kind: 'number', label: () => '屈服强度 Fy', unit: (dof) => (isRotationDof(dof) ? 'N·m' : 'N') },
  postYieldStiffnessRatio: { kind: 'number', label: () => '屈服后刚度比 α' },
  yieldExponent: { kind: 'number', label: () => '屈服指数 n' },
  stiffnessDegradation: { kind: 'number', label: () => '刚度退化' },
  strengthDegradation: { kind: 'number', label: () => '强度退化' },
  radius: { kind: 'number', label: () => '摩擦摆半径 R', unit: () => 'm' },
  frictionCoefficientSlow: { kind: 'number', label: () => '慢速摩擦系数 μ_slow' },
  frictionCoefficientFast: { kind: 'number', label: () => '快速摩擦系数 μ_fast' },
  rateParameter: { kind: 'number', label: () => '速率参数' },
  uplift: { kind: 'boolean', label: () => '抗拔（Uplift）' },
  upliftClearance: { kind: 'number', label: () => '抗拔间隙', unit: () => 'm' },
  tensionStiffness: { kind: 'number', label: () => '抗拉刚度', unit: (dof) => linkDofStiffnessUnit(dof) },
  tensionYieldStrength: {
    kind: 'number',
    label: () => '抗拉屈服强度',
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
      return { ok: false, message: `第 ${String(index + 1)} 行必须恰好有 2 个数：位移, 力。` }
    }
    const displacement = Number(parts[0])
    const force = Number(parts[1])
    if (!Number.isFinite(displacement) || !Number.isFinite(force)) {
      return { ok: false, message: `第 ${String(index + 1)} 行的位移 / 力必须是有限数。` }
    }
    if (previous !== undefined && !(displacement > previous)) {
      return {
        ok: false,
        message: `第 ${String(index + 1)} 行的位移 ${displacement} 必须严格大于前一点 ${previous}。`,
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
    return { ok: false, message: `6×6 矩阵必须恰好 36 个数（行主序），当前 ${String(raw.length)} 个。` }
  }
  const matrix = raw.map((part) => Number(part))
  if (!matrix.every((value) => Number.isFinite(value))) {
    return { ok: false, message: '6×6 矩阵的每个元素都必须是有限数。' }
  }
  for (let row = 0; row < 6; row += 1) {
    for (let column = row + 1; column < 6; column += 1) {
      const a = matrix[row * 6 + column]
      const b = matrix[column * 6 + row]
      if (Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))) {
        return {
          ok: false,
          message: `6×6 矩阵必须对称：第 (${String(row + 1)},${String(column + 1)}) 项 ${a} ≠ (${String(column + 1)},${String(row + 1)}) 项 ${b}。`,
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
  copy.name = base === '' ? 'Link 属性副本' : `${base} 副本`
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
  if (name === '') push('linkProperty.name', 'Link 属性名称不能为空。')
  const properties = Array.isArray(options.properties) ? options.properties : []
  const selfId = options.selfId
  if (
    name !== '' &&
    properties.some((entry) => String(entry?.id) !== String(selfId) && String(entry?.name ?? '').trim() === name)
  ) {
    push('linkProperty.name', `Link 属性名称「${name}」已存在，请换一个名字。`)
  }
  const type = draft?.type
  if (!isLinkPropertyType(type)) {
    push('linkProperty.type', `Link 属性类型必须是 ${LINK_PROPERTY_TYPES.join(' / ')} 之一。`)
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
      push(field, `${key} 必须是${rule.positive ? '正的' : '非负的'}有限数。`)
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
      push(field, `${key} 必须是 ${String(count)} 个有限数。`)
    } else {
      values[key] = parsed
    }
  }

  // ── 方向属性 ────────────────────────────────────────────────
  const directions = {}
  let enabledCount = 0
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
        `${dof}.effectiveStiffness 必填且必须是非负有限数（线性分析有效刚度）。`,
      )
    } else {
      out.effectiveStiffness = effective.value
    }
    if (direction.fixed === true) out.fixed = true
    if (direction.nonlinear === true) out.nonlinear = true
    const damping = parseOptionalNumber(direction.effectiveDamping, { min: 0 })
    if (damping.state === 'invalid') {
      push(`${prefix}.effectiveDamping`, `${dof}.effectiveDamping 必须是非负有限数。`)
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
            push(`${prefix}.${key}`, `${dof}.${key} 必须是 ${meta.options.join(' / ')} 之一。`)
          } else {
            out[key] = direction[key]
          }
        }
        continue
      }
      if (meta.kind === 'curve') {
        const parsed = linkCurveFromText(direction.curve)
        if (!parsed.ok) {
          push(`${prefix}.curve`, `${dof}.curve：${parsed.message}`)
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
        if (parsed.state === 'invalid') push(`${prefix}.${key}`, `${dof}.${key} 必须是有限数。`)
        else if (parsed.state === 'value') out[key] = parsed.value
        continue
      }
      const parsed = parseOptionalNumber(direction[key], rule)
      if (parsed.state === 'invalid') {
        push(
          `${prefix}.${key}`,
          `${dof}.${key} 必须是${rule.positive ? '正的' : '非负的'}有限数。`,
        )
      } else if (parsed.state === 'value') {
        out[key] = parsed.value
      }
    }

    // 类型必填字段。
    const requireKey = (key, reason) => {
      if (out[key] === undefined) push(`${prefix}.${key}`, `${dof} 缺少 ${key}：${reason}`)
    }
    if (type === 'gap' || type === 'hook') {
      requireKey('stiffness', `${type} 需要非线性刚度 stiffness`)
      requireKey('opening', `${type} 需要初始开口 opening`)
    } else if (type === 'damper') {
      requireKey('damping', 'damper 需要黏滞系数 damping')
    } else if (type === 'plastic-wen') {
      requireKey('yieldStrength', 'plastic-wen 需要屈服强度 yieldStrength')
    } else if (type === 'friction-isolator' || type === 'tc-friction-isolator') {
      requireKey('radius', `${type} 需要摩擦摆半径 radius`)
      if (out.frictionCoefficientSlow === undefined && out.frictionCoefficientFast === undefined) {
        push(
          `${prefix}.frictionCoefficientSlow`,
          `${dof} 缺少摩擦系数：至少需要 frictionCoefficientSlow / frictionCoefficientFast 之一。`,
        )
      }
    } else if (type === 'multi-linear-elastic' || type === 'multi-linear-plastic') {
      if (out.curve === undefined) {
        push(`${prefix}.curve`, `${dof} 缺少 curve：${type} 至少需要 2 个点的位移-力曲线。`)
      } else if (out.curve.length < 2) {
        push(`${prefix}.curve`, `${dof}.curve 只有 ${String(out.curve.length)} 个点，至少需要 2 个。`)
      }
    }
    directions[dof] = out
  }
  if (enabledCount === 0 && type !== 'coupled-linear') {
    push('linkProperty.directions', '除 coupled-linear 外，Link 属性至少需要一个启用的自由度。')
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
    push('linkProperty.coupledStiffness', 'coupled-linear 需要 6×6 对称刚度矩阵（36 个数）。')
  }

  // ── 频变属性（原样 JSON 承载；不在这里重写字段） ──────────────
  if (typeof draft?.frequencyDependent === 'string' && draft.frequencyDependent.trim() !== '') {
    try {
      const parsed = JSON.parse(draft.frequencyDependent)
      if (parsed === null || typeof parsed !== 'object') {
        push('linkProperty.frequencyDependent', 'frequencyDependent 必须是 JSON 对象。')
      } else {
        values.frequencyDependent = parsed
      }
    } catch (error) {
      push(
        'linkProperty.frequencyDependent',
        `frequencyDependent 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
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
        'linear 类型六个方向的有效刚度全为 0（也没有 fixed 方向）：至少给一个方向非零刚度。',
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
  if (Array.isArray(direction.curve)) parts.push(`curve=${String(direction.curve.length)} 点`)
  if (typeof direction.hysteresis === 'string') parts.push(`hysteresis=${direction.hysteresis}`)
  if (direction.uplift === true) parts.push('uplift')
  if (direction.tensionStiffness !== undefined) {
    parts.push(`tensionStiffness=${formatLinkPropertyNumber(direction.tensionStiffness)}`)
  }
  return parts.length === 0 ? '—' : parts.join(' · ')
}

/** 6×6 矩阵摘要：列出非零项（最多 36 项），空矩阵明确写"全 0"。 */
export function linkMatrixSummary(matrix) {
  if (!Array.isArray(matrix) || matrix.length !== 36) return '—'
  const entries = []
  for (let row = 0; row < 6; row += 1) {
    for (let column = 0; column < 6; column += 1) {
      const value = matrix[row * 6 + column]
      if (finiteNumber(value) === undefined || value === 0) continue
      entries.push(`K${String(row + 1)}${String(column + 1)}=${formatLinkPropertyNumber(value)}`)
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
    add(`directions.${dof}`, `方向 ${dof}`, linkDirectionSummary(dof, directions[dof]))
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
      linkMatrixSummary(property.coupledDamping),
    )
  }
  if (property.frequencyDependent !== null && typeof property.frequencyDependent === 'object') {
    const frequencies = Array.isArray(property.frequencyDependent.frequencies)
      ? property.frequencyDependent.frequencies
      : []
    add(
      'frequencyDependent',
      t('workbench.link.property.frequency-dependent'),
      `${String(frequencies.length)} 个频率（${frequencies.map((value) => formatLinkPropertyNumber(value)).join(', ')} Hz）`,
    )
  }
  return rows
}

/** 模型树 / 属性面板里"Link 引用的属性"简短说明。 */
export function linkPropertyBrief(document, link) {
  const id = typeof link?.linkPropertyId === 'string' ? link.linkPropertyId : ''
  if (id === '') return undefined
  const property = linkPropertyOf(document, id)
  if (property === undefined) return { id, missing: true, text: `属性 #${id}（不在文档中）` }
  return {
    id,
    missing: false,
    property,
    text: `${String(property.name ?? id)}（${linkPropertyTypeLabel(property.type)}）`,
  }
}
