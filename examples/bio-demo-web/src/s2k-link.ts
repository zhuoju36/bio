/**
 * SAP2000 `.s2k` 的 Link（连接单元）属性库解析（ADR-0102 / v10）。
 *
 * 这里只做**纯解析与映射**：从已解析的 `S2kParsed` 表里读出
 * `LINK PROPERTY DEFINITIONS 01…10`、`LINK PROPERTY ASSIGNMENTS`、
 * `LINK FREQUENCY DEPENDENT PROPERTIES 01/02` 与 `LINK LOCAL AXES ASSIGNMENTS 1`
 * （典型轴，只读 Angle），产出 v10 的 `linkProperties: LinkPropertyDef[]`。
 *
 * 约定：
 *  - 单位换算全部走调用方给的 `S2kLinkScale`（与 `s2k-import.ts` 的
 *    `S2kUnitScale` 同源），这里不另建一套因子；
 *  - 未知 `LinkType` **不静默按线性导入**：记 warning + skip，调用方按属性名
 *    找不到属性时再跳过引用它的 Link；
 *  - 解析失败不需要整文件失败：属性级 / 方向级的问题都降级成 warning / skip。
 */

import type {
  LinkDirectionalProps,
  LinkDof,
  LinkFrequencyDependentProps,
  LinkPropertyDef,
  LinkPropertyType,
} from '@building-in-one/bio-struct-analysis'

import type { S2kParsed, S2kRow, S2kTable } from './s2k-import.ts'

/** 调用方提供的诊断出口（`s2k-import.ts` 的 Collector 结构上满足）。 */
export interface S2kLinkSink {
  warn(code: string, message: string, field?: string): void
  skip(code: string, reason: string, example?: string): void
}

/** 单位换算因子（与 `S2kUnitScale` 兼容的最小子集）。 */
export interface S2kLinkScale {
  readonly lengthToM: number
  readonly forceToN: number
  readonly areaToM2: number
}

/** `LINK PROPERTY ASSIGNMENTS` 一行（Link 标签 → 属性 / 关节形式）。 */
export interface S2kLinkAssignment {
  readonly linkType?: string
  readonly linkJoints?: string
  readonly linkProp?: string
  readonly linkFdProp?: string
  readonly propMod?: number
}

export interface S2kLinkLibrary {
  readonly linkProperties: readonly LinkPropertyDef[]
  readonly linkPropertyIdByName: ReadonlyMap<string, string>
  readonly assignments: ReadonlyMap<string, S2kLinkAssignment>
  /** `LINK LOCAL AXES ASSIGNMENTS 1 - TYPICAL` 的 Angle（弧度），按 Link 标签。 */
  readonly betaByLink: ReadonlyMap<string, number>
}

const DOFS: readonly LinkDof[] = ['U1', 'U2', 'U3', 'R1', 'R2', 'R3']

/* ───────────────────── 与 s2k-import.ts 同口径的小工具 ───────────────────── */

/** 表名归一化（与 `s2k-import.ts` 的 `normalizeTableKey` 一致）。 */
function normalizeTableKey(name: string): string {
  return name.trim().replace(/\s+/gu, ' ').toUpperCase()
}

/** 按名称取表：先精确、再 `名字 - 后缀` 最短前缀（与 `s2kTableOf` 一致）。 */
function tableOf(parsed: S2kParsed, name: string): S2kTable | undefined {
  const key = normalizeTableKey(name)
  const exact = parsed.tables.get(key)
  if (exact !== undefined) return exact
  let best: S2kTable | undefined
  let bestKey = ''
  for (const [candidateKey, table] of parsed.tables) {
    if (!candidateKey.startsWith(`${key} -`)) continue
    if (best === undefined || candidateKey.length < bestKey.length) {
      best = table
      bestKey = candidateKey
    }
  }
  return best
}

function fieldOf(row: S2kRow, name: string): string | undefined {
  const direct = row.values[name]
  if (direct !== undefined) return direct
  const upper = name.toUpperCase()
  for (const key of Object.keys(row.values)) {
    if (key.toUpperCase() === upper) return row.values[key]
  }
  return undefined
}

function labelOf(row: S2kRow, name: string): string | undefined {
  const raw = fieldOf(row, name)
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed === '' ? undefined : trimmed
}

/** 数值字段；缺失 / 非有限数返回 `undefined`。 */
function numOf(row: S2kRow, name: string): number | undefined {
  const raw = fieldOf(row, name)
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

function boolOf(row: S2kRow, name: string): boolean {
  const raw = fieldOf(row, name)
  return raw !== undefined && raw.trim().toLowerCase() === 'yes'
}

/* ───────────────────────────── LinkType 映射 ───────────────────────────── */

/** LinkType 归一化：小写、空白 / 连字符 / 括号压成单个空格。 */
export function normalizeLinkTypeName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_()/\\-]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

/**
 * SAP 的 `LinkType` → v10 `LinkPropertyType`。
 *
 * 未知类型返回 `undefined`（**不是** `linear`）：调用方必须显式警告 / 跳过。
 */
export function linkPropertyTypeOfSap(value: string): LinkPropertyType | undefined {
  const normalized = normalizeLinkTypeName(value)
  switch (normalized) {
    case 'linear':
      return 'linear'
    case 'multilinear elastic':
    case 'multi linear elastic':
    case 'multilinear':
    case 'multi linear':
      return 'multi-linear-elastic'
    case 'multilinear plastic':
    case 'multi linear plastic':
    case 'plastic kinematic':
    case 'plastic kin':
      return 'multi-linear-plastic'
    case 'gap':
      return 'gap'
    case 'hook':
      return 'hook'
    case 'damper':
    case 'damper exponential':
    case 'damper exp':
    case 'viscous damper':
      return 'damper'
    case 'plastic wen':
      return 'plastic-wen'
    case 'rubber isolator':
      return 'rubber-isolator'
    case 'high damping rubber isolator':
    case 'high damping rubber':
      return 'high-damping-rubber-isolator'
    case 'friction isolator':
    case 'sliding isolator':
    case 'friction pendulum':
    case 'friction pendulum isolator':
      return 'friction-isolator'
    case 'tc friction isolator':
    case 't c friction isolator':
    case 'tc sliding isolator':
    case 't c sliding isolator':
      return 'tc-friction-isolator'
    default:
      return undefined
  }
}

/* ───────────────────────────── 属性解析 ───────────────────────────── */

interface CurvePointBuild {
  readonly point: number
  readonly displacement: number
  readonly force: number
}

interface DirectionBuild {
  fixed?: boolean
  effectiveStiffness?: number
  effectiveDamping?: number
  nonlinear?: boolean
  stiffness?: number
  damping?: number
  dampingExponent?: number
  opening?: number
  yieldStrength?: number
  postYieldStiffnessRatio?: number
  yieldExponent?: number
  radius?: number
  frictionCoefficientSlow?: number
  frictionCoefficientFast?: number
  rateParameter?: number
  uplift?: boolean
  upliftClearance?: number
  tensionStiffness?: number
  tensionYieldStrength?: number
  hysteresis?: 'kinematic' | 'takeda' | 'pivot'
  curve: CurvePointBuild[]
}

interface DirectionContext {
  readonly trans: boolean
  readonly stiffnessFactor: number
  readonly forceFactor: number
  readonly displacementFactor: number
}

function directionContext(dof: LinkDof, scale: S2kLinkScale): DirectionContext {
  const trans = dof.startsWith('U')
  // 局部 6×6 矩阵的平动 / 转动项：N/m、N·m/rad（混合项在 FD 里单独处理）。
  const translational = scale.forceToN / scale.lengthToM
  const rotational = scale.forceToN * scale.lengthToM
  return {
    trans,
    stiffnessFactor: trans ? translational : rotational,
    forceFactor: trans ? scale.forceToN : scale.forceToN * scale.lengthToM,
    displacementFactor: trans ? scale.lengthToM : 1,
  }
}

function hysTypeOf(value: string | undefined): 'kinematic' | 'takeda' | 'pivot' | undefined {
  if (value === undefined) return undefined
  const normalized = normalizeLinkTypeName(value)
  if (normalized.includes('kinematic')) return 'kinematic'
  if (normalized.includes('takeda')) return 'takeda'
  if (normalized.includes('pivot')) return 'pivot'
  return undefined
}

/** 取行里第一个存在的数值字段（用于 SAP 不同版本的列名差异）。 */
function firstNum(row: S2kRow, names: readonly string[]): number | undefined {
  for (const name of names) {
    const value = numOf(row, name)
    if (value !== undefined) return value
  }
  return undefined
}

/** 固定方向也满足校验器的“类型必需字段”检查（fixed 时这些值不参与本构）。 */
function neutralCurve(): readonly { readonly displacement: number; readonly force: number }[] {
  return [
    { displacement: 0, force: 0 },
    { displacement: 1, force: 0 },
  ]
}

function ensureRequiredFields(
  type: LinkPropertyType,
  dof: LinkDof,
  direction: LinkDirectionalProps,
  fixed: boolean,
): { readonly value: LinkDirectionalProps; readonly ok: boolean; readonly missing?: string } {
  if (fixed) {
    switch (type) {
      case 'multi-linear-elastic':
      case 'multi-linear-plastic':
        return {
          value: direction.curve === undefined ? { ...direction, curve: neutralCurve() } : direction,
          ok: true,
        }
      case 'gap':
      case 'hook':
        return {
          value: {
            ...direction,
            stiffness: direction.stiffness ?? 0,
            opening: direction.opening ?? 0,
          },
          ok: true,
        }
      case 'damper':
        return { value: { ...direction, damping: direction.damping ?? 0 }, ok: true }
      case 'plastic-wen':
        return {
          value: { ...direction, yieldStrength: direction.yieldStrength ?? 1 },
          ok: true,
        }
      case 'friction-isolator':
      case 'tc-friction-isolator':
        return {
          value: {
            ...direction,
            radius: direction.radius ?? 1,
            frictionCoefficientSlow: direction.frictionCoefficientSlow ?? 0,
            frictionCoefficientFast: direction.frictionCoefficientFast ?? 0,
          },
          ok: true,
        }
      default:
        return { value: direction, ok: true }
    }
  }
  if (direction.nonlinear === false) {
    return { value: direction, ok: true }
  }
  switch (type) {
    case 'multi-linear-elastic':
    case 'multi-linear-plastic':
      if (direction.curve === undefined || direction.curve.length < 2) {
        return { value: direction, ok: false, missing: 'curve（至少 2 个位移-力点）' }
      }
      break
    case 'gap':
    case 'hook':
      // SAP 省略 0 值时按 0 处理（Gap 开口缺省 0 是常见写法）。
      return {
        value: {
          ...direction,
          stiffness: direction.stiffness ?? 0,
          opening: direction.opening ?? 0,
        },
        ok: true,
      }
    case 'damper':
      return { value: { ...direction, damping: direction.damping ?? 0 }, ok: true }
    case 'plastic-wen':
      if (direction.yieldStrength === undefined || !(direction.yieldStrength > 0)) {
        return { value: direction, ok: false, missing: 'yieldStrength（>0）' }
      }
      break
    case 'friction-isolator':
    case 'tc-friction-isolator':
      // U1 是摩擦摆竖向/轴向（承压/提离），不含滑动半径与摩擦系数（它们在 U2/U3 剪切方向）。
      if (dof === 'U1') break
      if (direction.radius === undefined || !(direction.radius > 0)) {
        return { value: direction, ok: false, missing: 'radius（>0）' }
      }
      if (
        direction.frictionCoefficientSlow === undefined &&
        direction.frictionCoefficientFast === undefined
      ) {
        return {
          value: direction,
          ok: false,
          missing: 'frictionCoefficientSlow / frictionCoefficientFast',
        }
      }
      break
    default:
      break
  }
  return { value: direction, ok: true }
}

interface ParsedProperty {
  readonly def: LinkPropertyDef
  readonly baseName: string
}

function propertyIdOf(name: string, usedIds: Set<string>): string {
  const base = name.trim().replace(/\s+/gu, '-').replace(/[^A-Za-z0-9_.\-\u0080-\uFFFF]/gu, '_')
  const candidate = `linkprop-${base === '' ? 'link' : base}`
  if (!usedIds.has(candidate)) {
    usedIds.add(candidate)
    return candidate
  }
  let suffix = 2
  while (usedIds.has(`${candidate}-${suffix}`)) suffix += 1
  const id = `${candidate}-${suffix}`
  usedIds.add(id)
  return id
}

/* ───────────────────── 频率相关属性（频变表） ───────────────────── */

function parseDofToken(token: string): readonly number[] | undefined {
  const cleaned = token.trim().toUpperCase().replace(/[\s_-]+/gu, '')
  if (cleaned === '') return undefined
  const matches = [...cleaned.matchAll(/[UR][123]/gu)].map((match) => match[0])
  if (matches.length === 0 || matches.join('') !== cleaned) return undefined
  const indices = matches.map((code) => DOFS.indexOf(code as LinkDof))
  if (indices.some((index) => index < 0)) return undefined
  return indices.length === 1 || indices.length === 2 ? indices : undefined
}

function matrixFactorForPair(
  left: number,
  right: number,
  scale: S2kLinkScale,
): { readonly factor: number; readonly transTrans: boolean; readonly rotRot: boolean } {
  const leftTrans = left < 3
  const rightTrans = right < 3
  if (leftTrans && rightTrans) {
    return { factor: scale.forceToN / scale.lengthToM, transTrans: true, rotRot: false }
  }
  if (!leftTrans && !rightTrans) {
    return { factor: scale.forceToN * scale.lengthToM, transTrans: false, rotRot: true }
  }
  // 平动-转动耦合项：(N/rad)。rad 无量纲。
  return { factor: scale.forceToN, transTrans: false, rotRot: false }
}

function frequencyDependentOf(
  rows: readonly S2kRow[],
  scale: S2kLinkScale,
  sink: S2kLinkSink,
): Map<string, LinkFrequencyDependentProps> {
  const byName = new Map<string, Map<number, { stiffness: number[]; damping: number[] }>>()
  const seenEntries = new Set<string>()
  for (const row of rows) {
    const name = labelOf(row, 'Link')
    if (name === undefined) continue
    const dofToken = fieldOf(row, 'DOF')
    if (dofToken === undefined) continue
    const indices = parseDofToken(dofToken)
    if (indices === undefined) {
      sink.warn(
        'link-fd-dof-invalid',
        `频变 Link 属性「${name}」的 DOF=${dofToken} 不是 U1…R3 / 耦合对（如 U1U2）；已忽略该行。`,
        'links',
      )
      continue
    }
    const rawFreq = fieldOf(row, 'Frequency')
    const frequency = numOf(row, 'Frequency')
    if (frequency === undefined || frequency < 0) {
      if (rawFreq !== undefined && rawFreq.trim() !== '') {
        sink.warn(
          'link-fd-frequency-invalid',
          `频变 Link 属性「${name}」的 Frequency=${rawFreq} 非法（必须为非负有限数）；已忽略该行。`,
          'links',
        )
      }
      continue
    }
    let frequencies = byName.get(name)
    if (frequencies === undefined) {
      frequencies = new Map()
      byName.set(name, frequencies)
    }
    let matrices = frequencies.get(frequency)
    if (matrices === undefined) {
      matrices = { stiffness: Array.from({ length: 36 }, () => 0), damping: Array.from({ length: 36 }, () => 0) }
      frequencies.set(frequency, matrices)
    }
    const left = indices[0]
    const right = indices[1] ?? indices[0]
    if (left === undefined || right === undefined) continue
    const pairKey = `${name}\0${frequency}\0${Math.min(left, right)}\0${Math.max(left, right)}`
    if (seenEntries.has(pairKey)) {
      sink.warn(
        'link-fd-duplicate-entry',
        `频变 Link 属性「${name}」在 Frequency=${frequency}、DOF=${dofToken} 出现重复行；后一行将覆盖前一行。`,
        'links',
      )
    } else {
      seenEntries.add(pairKey)
    }
    const { factor, transTrans, rotRot } = matrixFactorForPair(left, right, scale)
    const stiffnessFields = transTrans
      ? ['TransK', 'RotK', 'TransRotK']
      : rotRot
        ? ['RotK', 'TransK', 'TransRotK']
        : ['TransRotK', 'TransK', 'RotK']
    const dampingFields = transTrans
      ? ['TransC', 'RotC', 'TransRotC']
      : rotRot
        ? ['RotC', 'TransC', 'TransRotC']
        : ['TransRotC', 'TransC', 'RotC']
    const stiffnessValue = firstNum(row, stiffnessFields) ?? 0
    const dampingValue = firstNum(row, dampingFields) ?? 0
    const k = stiffnessValue * factor
    const c = dampingValue * factor
    for (const [i, j] of [
      [left, right],
      [right, left],
    ] as const) {
      matrices.stiffness[i * 6 + j] = k
      matrices.damping[i * 6 + j] = c
    }
  }
  const result = new Map<string, LinkFrequencyDependentProps>()
  for (const [name, frequencies] of byName) {
    const sorted = [...frequencies.entries()].sort(([a], [b]) => a - b)
    if (sorted.length === 0) continue
    result.set(name, {
      frequencies: sorted.map(([frequency]) => frequency),
      stiffness: sorted.map(([, matrices]) => matrices.stiffness),
      damping: sorted.map(([, matrices]) => matrices.damping),
    })
  }
  return result
}

/* ───────────────────────────── 主入口 ───────────────────────────── */

/**
 * 解析 Link 属性库、属性赋值与典型局部轴。
 *
 * @param used 报告里的 `tables.used` 集合；读过的表名会被加入。
 */
export function buildS2kLinkLibrary(
  parsed: S2kParsed,
  scale: S2kLinkScale,
  used: Set<string>,
  sink: S2kLinkSink,
): S2kLinkLibrary {
  const use = (name: string): S2kTable | undefined => {
    const table = tableOf(parsed, name)
    if (table !== undefined) used.add(table.name)
    return table
  }

  const general = use('LINK PROPERTY DEFINITIONS 01')
  // 各编号定义表（02 LINEAR … 10 PLASTIC KINEMATIC，另有 TC / 历史命名）。
  // 按 `LINK PROPERTY DEFINITIONS` 前缀遍历，避免对 09/10 的数字顺序做假设。
  const definitionRowsByProperty = new Map<string, S2kRow[]>()
  for (const [key, table] of parsed.tables) {
    if (!/^LINK PROPERTY DEFINITIONS [0-9]+/u.test(key)) continue
    if (key.startsWith('LINK PROPERTY DEFINITIONS 01')) continue
    used.add(table.name)
    for (const row of table.rows) {
      const name = labelOf(row, 'Link')
      if (name === undefined) continue
      const list = definitionRowsByProperty.get(name)
      if (list === undefined) definitionRowsByProperty.set(name, [row])
      else list.push(row)
    }
  }

  const usedIds = new Set<string>()
  const usedNames = new Set<string>()
  const parsedProperties: ParsedProperty[] = []

  for (const row of general?.rows ?? []) {
    const name = labelOf(row, 'Link')
    if (name === undefined) continue
    if (usedNames.has(name)) continue
    const sapType = labelOf(row, 'LinkType')
    if (sapType === undefined) {
      sink.warn(
        'link-property-type-missing',
        `Link 属性「${name}」缺少 LinkType，无法判断属性类型；已跳过该属性（不按 Linear 猜）。`,
        'links',
      )
      sink.skip('link-property-type-unsupported', 'Link 属性缺少 LinkType，无法映射。', name)
      continue
    }
    const type = linkPropertyTypeOfSap(sapType)
    if (type === undefined) {
      const reason = `LinkType=${sapType}`
      sink.warn(
        'link-property-type-unsupported',
        `Link 属性「${name}」的类型 ${reason} 本期不支持；已跳过该属性（不会静默按 Linear 导入），引用它的 Link 会一并跳过。`,
        'links',
      )
      sink.skip('link-property-type-unsupported', 'Link 属性类型不在 v10 Link 能力清单里（不静默降级为 linear）。', `${name} (${reason})`)
      continue
    }
    usedNames.add(name)
    const rows = definitionRowsByProperty.get(name) ?? []
    const hysType = rows
      .map((candidate) => hysTypeOf(labelOf(candidate, 'HysType')))
      .find((candidate) => candidate !== undefined)

    const directionBuilds = new Map<LinkDof, DirectionBuild>()
    const coupledStiffness = Array.from({ length: 36 }, () => 0)
    const coupledDamping = Array.from({ length: 36 }, () => 0)
    let hasCoupledRows = false
    const djValues: number[] = []
    for (const directionRow of rows) {
      const dofRaw = labelOf(directionRow, 'DOF')
      if (dofRaw === undefined) continue
      const dj = numOf(directionRow, 'DJ')
      if (dj !== undefined && dj !== 0) djValues.push(dj)
      const dofToken = parseDofToken(dofRaw)
      if (dofToken === undefined) {
        sink.warn(
          'link-direction-dof-invalid',
          `Link 属性「${name}」的 DOF=${dofRaw} 不是 U1…R3 / 耦合对（如 U1U2）；已忽略该行。`,
          'links',
        )
        continue
      }
      if (dofToken.length === 2) {
        // 02 - LINEAR / 频变表可以用 `U1U2`、`U1R1` 等耦合对给出 6×6 矩阵的
        // 非对角项（真实 SAP 导出支持）。带耦合对的 Linear 属性整体映射为
        // v10 `coupled-linear`，而不是丢掉耦合后冒充对角 linear。
        if (type !== 'linear') {
          sink.warn(
            'link-coupled-row-unsupported',
            `Link 属性「${name}」（${sapType}）的 DOF=${dofRaw} 是耦合对，但该属性类型不是 Linear；耦合项未导入。`,
            'links',
          )
          continue
        }
        const left = dofToken[0]
        const right = dofToken[1]
        if (left === undefined || right === undefined) continue
        hasCoupledRows = true
        const { factor, transTrans, rotRot } = matrixFactorForPair(left, right, scale)
        const stiffnessField = transTrans ? 'TransKE' : rotRot ? 'RotKE' : 'TransRotKE'
        const dampingField = transTrans ? 'TransCE' : rotRot ? 'RotCE' : 'TransRotCE'
        const stiffnessValue =
          firstNum(directionRow, [stiffnessField, 'TransKE', 'RotKE', 'TransRotKE']) ?? 0
        const dampingValue =
          firstNum(directionRow, [dampingField, 'TransCE', 'RotCE', 'TransRotCE']) ?? 0
        const stiffness = stiffnessValue * factor
        const damping = dampingValue * factor
        for (const [row, column] of [
          [left, right],
          [right, left],
        ] as const) {
          coupledStiffness[row * 6 + column] = stiffness
          coupledDamping[row * 6 + column] = damping
        }
        continue
      }
      const dofIndex = dofToken[0]
      const dof = dofIndex === undefined ? undefined : DOFS[dofIndex]
      if (dof === undefined) {
        sink.warn(
          'link-direction-dof-invalid',
          `Link 属性「${name}」的 DOF=${dofRaw} 不是 U1…R3；已忽略该方向。`,
          'links',
        )
        continue
      }
      let build = directionBuilds.get(dof)
      if (build === undefined) {
        build = { curve: [] }
        directionBuilds.set(dof, build)
      }
      if (boolOf(directionRow, 'Fixed')) {
        build.fixed = true
        continue
      }
      if (fieldOf(directionRow, 'Fixed') !== undefined) build.fixed = false
      const context = directionContext(dof, scale)
      const effectiveStiffness = firstNum(directionRow, [context.trans ? 'TransKE' : 'RotKE'])
      if (effectiveStiffness !== undefined) {
        build.effectiveStiffness = effectiveStiffness * context.stiffnessFactor
      }
      const effectiveDamping = firstNum(directionRow, [context.trans ? 'TransCE' : 'RotCE'])
      if (effectiveDamping !== undefined) {
        build.effectiveDamping = effectiveDamping * context.stiffnessFactor
      }
      if (fieldOf(directionRow, 'NonLinear') !== undefined) {
        build.nonlinear = boolOf(directionRow, 'NonLinear')
      }
      const stiffness = firstNum(directionRow, [context.trans ? 'TransK' : 'RotK'])
      if (stiffness !== undefined && type !== 'linear') {
        build.stiffness = stiffness * context.stiffnessFactor
      }
      // 先读 CExp：平动指数阻尼系数 C 的量纲是 F·(s/L)^α = F·L^(-α)·s^α，
      // 换算到 SI（N·(s/m)^α）必须按 forceToN / lengthToM^α，不能用 α=1 的 stiffnessFactor。
      // 转动阻尼 C_rot 的量纲是 F·L·(s/rad)^α，rad 无量纲，按 forceToN * lengthToM（stiffnessFactor）。
      const exponent = numOf(directionRow, 'CExp')
      if (exponent !== undefined) build.dampingExponent = exponent
      const damping = firstNum(directionRow, [context.trans ? 'TransC' : 'RotC'])
      if (damping !== undefined && type !== 'linear') {
        const dampingFactor = context.trans
          ? scale.forceToN / scale.lengthToM ** (exponent ?? 1)
          : context.stiffnessFactor
        build.damping = damping * dampingFactor
      }
      const opening = firstNum(directionRow, [context.trans ? 'TransOpen' : 'RotOpen'])
      if (opening !== undefined) build.opening = opening * context.displacementFactor
      const yieldStrength = firstNum(directionRow, [context.trans ? 'TransYield' : 'RotYield'])
      if (yieldStrength !== undefined) build.yieldStrength = yieldStrength * context.forceFactor
      const ratio = numOf(directionRow, 'Ratio')
      if (ratio !== undefined) build.postYieldStiffnessRatio = ratio
      const yieldExponent = firstNum(directionRow, ['YieldExp', 'YieldExponent'])
      if (yieldExponent !== undefined) build.yieldExponent = yieldExponent
      const radius = numOf(directionRow, 'Radius')
      if (radius !== undefined) build.radius = radius * scale.lengthToM
      const slow = firstNum(directionRow, ['Slow', 'SlowComp'])
      if (slow !== undefined) build.frictionCoefficientSlow = slow
      const fast = firstNum(directionRow, ['Fast', 'FastComp'])
      if (fast !== undefined) build.frictionCoefficientFast = fast
      // 摩擦摆速度参数 Rate 的量纲是 s/L（r·|v| 无量纲），1 s/mm = 1000 s/m
      const rate = firstNum(directionRow, ['Rate', 'RateComp'])
      if (rate !== undefined) build.rateParameter = rate / scale.lengthToM
      const tensionStiffness = numOf(directionRow, 'TransKTens')
      if (tensionStiffness !== undefined) build.tensionStiffness = tensionStiffness * context.stiffnessFactor
      const tensionYield = firstNum(directionRow, ['TransYieldTens', 'YieldTens'])
      if (tensionYield !== undefined) build.tensionYieldStrength = tensionYield * context.forceFactor
      const gapTens = numOf(directionRow, 'GapTens')
      if (gapTens !== undefined) {
        build.uplift = true
        build.upliftClearance = gapTens * context.displacementFactor
      } else if (fieldOf(directionRow, 'Uplift') !== undefined) {
        build.uplift = boolOf(directionRow, 'Uplift')
        const clearance = firstNum(directionRow, ['UpliftClearance', 'UpliftClr'])
        if (clearance !== undefined) build.upliftClearance = clearance * context.displacementFactor
      }
      const rowHysRaw = labelOf(directionRow, 'HysType')
      if (rowHysRaw !== undefined) {
        const parsedHys = hysTypeOf(rowHysRaw)
        if (parsedHys !== undefined) {
          build.hysteresis = parsedHys
        } else if (type === 'multi-linear-plastic') {
          sink.warn(
            'link-hysteresis-unsupported',
            `Link 属性「${name}」方向 ${dof} 的滞回类型 HysType=${rowHysRaw} 暂不支持（仅支持 Kinematic / Takeda / Pivot）；将退回默认 Kinematic。`,
            'links',
          )
        }
      }
      // 多线性曲线：SAP 用 Point / Force / Displ（或 Moment / Rotation）。
      const point = numOf(directionRow, 'Point')
      const curveForce = firstNum(directionRow, context.trans ? ['Force', 'Moment'] : ['Moment', 'Force'])
      const curveDisplacement = firstNum(
        directionRow,
        context.trans ? ['Displ', 'Rotation'] : ['Rotation', 'Displ'],
      )
      if (
        (type === 'multi-linear-elastic' || type === 'multi-linear-plastic') &&
        curveForce !== undefined &&
        curveDisplacement !== undefined
      ) {
        build.curve.push({
          point: point ?? build.curve.length + 1,
          force: curveForce * context.forceFactor,
          displacement: curveDisplacement * context.displacementFactor,
        })
      }
    }

    let directions: Partial<Record<LinkDof, LinkDirectionalProps>> = {}
    let badDirection: string | undefined
    for (const dof of DOFS) {
      const build = directionBuilds.get(dof)
      if (build === undefined) continue
      const fixed = build.fixed === true
      let curve: readonly { readonly displacement: number; readonly force: number }[] | undefined
      if (build.curve.length > 0) {
        const byDisplacement = new Map<number, CurvePointBuild>()
        for (const point of [...build.curve].sort((a, b) => a.point - b.point)) {
          byDisplacement.set(point.displacement, point)
        }
        curve = [...byDisplacement.values()]
          .sort((a, b) => a.displacement - b.displacement)
          .map((point) => ({ displacement: point.displacement, force: point.force }))
      }
      const base: LinkDirectionalProps = {
        effectiveStiffness: build.effectiveStiffness ?? 0,
        ...(build.effectiveDamping === undefined ? {} : { effectiveDamping: build.effectiveDamping }),
        ...(build.nonlinear === undefined ? {} : { nonlinear: build.nonlinear }),
        ...(build.stiffness === undefined ? {} : { stiffness: build.stiffness }),
        ...(build.damping === undefined ? {} : { damping: build.damping }),
        ...(build.dampingExponent === undefined ? {} : { dampingExponent: build.dampingExponent }),
        ...(build.opening === undefined ? {} : { opening: build.opening }),
        ...(build.yieldStrength === undefined ? {} : { yieldStrength: build.yieldStrength }),
        ...(build.postYieldStiffnessRatio === undefined
          ? {}
          : { postYieldStiffnessRatio: build.postYieldStiffnessRatio }),
        ...(build.yieldExponent === undefined ? {} : { yieldExponent: build.yieldExponent }),
        ...(build.radius === undefined ? {} : { radius: build.radius }),
        ...(build.frictionCoefficientSlow === undefined
          ? {}
          : { frictionCoefficientSlow: build.frictionCoefficientSlow }),
        ...(build.frictionCoefficientFast === undefined
          ? {}
          : { frictionCoefficientFast: build.frictionCoefficientFast }),
        ...(build.rateParameter === undefined ? {} : { rateParameter: build.rateParameter }),
        ...(build.uplift === undefined ? {} : { uplift: build.uplift }),
        ...(build.upliftClearance === undefined ? {} : { upliftClearance: build.upliftClearance }),
        ...(build.tensionStiffness === undefined ? {} : { tensionStiffness: build.tensionStiffness }),
        ...(build.tensionYieldStrength === undefined
          ? {}
          : { tensionYieldStrength: build.tensionYieldStrength }),
        ...(curve === undefined ? {} : { curve }),
        ...(fixed ? { fixed: true, effectiveStiffness: 0 } : {}),
      }
      let withTypeFields =
        type === 'multi-linear-plastic'
          ? {
              ...base,
              hysteresis: build.hysteresis ?? hysType ?? ('kinematic' as const),
            }
          : base
      const nonFixed = !fixed
      if (nonFixed && type !== 'linear') {
        if (withTypeFields.nonlinear === undefined) {
          // 识别出的非线性类型按非线性本构导入；SAP 行通常显式写 NonLinear=Yes。
          withTypeFields = { ...withTypeFields, nonlinear: true }
        }
      }
      if (type === 'multi-linear-plastic' && !fixed && withTypeFields.curve === undefined) {
        // SAP 的 Plastic (Kinematic) 只给初始刚度 / 屈服力 / 屈服后刚度比，
        // 不给曲线点；v10 的 multi-linear-plastic 校验要求 curve ≥ 2 点，
        // 这里按同一组参数生成等价的双线性骨架曲线（0 → 屈服 → 屈服后）。
        const stiffness = withTypeFields.stiffness ?? withTypeFields.effectiveStiffness
        const yieldStrength = withTypeFields.yieldStrength
        if (stiffness !== undefined && stiffness > 0 && yieldStrength !== undefined && yieldStrength > 0) {
          const ratio = withTypeFields.postYieldStiffnessRatio ?? 0
          const yieldDisplacement = yieldStrength / stiffness
          const postForce = yieldStrength + ratio * stiffness * yieldDisplacement
          withTypeFields = {
            ...withTypeFields,
            curve: [
              { displacement: -2 * yieldDisplacement, force: -postForce },
              { displacement: -yieldDisplacement, force: -yieldStrength },
              { displacement: 0, force: 0 },
              { displacement: yieldDisplacement, force: yieldStrength },
              { displacement: 2 * yieldDisplacement, force: postForce },
            ],
          }
        }
      }
      const checked = ensureRequiredFields(type, dof, withTypeFields, fixed)
      if (!checked.ok) {
        badDirection = `${dof}: 缺少 ${checked.missing ?? '必需参数'}`
        break
      }
      directions[dof] = checked.value
      if (type === 'linear') {
        const dofIndex = DOFS.indexOf(dof)
        if (dofIndex >= 0) {
          coupledStiffness[dofIndex * 6 + dofIndex] = checked.value.effectiveStiffness ?? 0
          coupledDamping[dofIndex * 6 + dofIndex] = checked.value.effectiveDamping ?? 0
        }
      }
    }

    const finalType: LinkPropertyType =
      type === 'linear' && hasCoupledRows ? 'coupled-linear' : type
    if (badDirection !== undefined) {
      sink.warn(
        'link-property-parameters-missing',
        `Link 属性「${name}」（类型 ${sapType}）的方向参数不完整（${badDirection}）；已跳过该属性，不生成可能无效的 Link 属性。`,
        'links',
      )
      sink.skip('link-property-parameters-missing', 'Link 属性缺少该类型必需的参数。', `${name} (${sapType})`)
      usedNames.delete(name)
      continue
    }
    if (Object.keys(directions).length === 0 && finalType !== 'coupled-linear') {
      sink.warn(
        'link-property-directions-missing',
        `Link 属性「${name}」没有任何方向定义行（02-LINEAR / 非线性分表缺失）；已跳过该属性，引用它的 Link 会一并跳过。`,
        'links',
      )
      sink.skip(
        'link-property-directions-missing',
        'Link 属性没有方向定义（导出表不完整）。',
        `${name} (${sapType})`,
      )
      usedNames.delete(name)
      continue
    }
    if (finalType === 'linear') {
      const hasConnection = Object.values(directions).some(
        (direction) =>
          direction !== undefined &&
          (direction.fixed === true ||
            (direction.effectiveStiffness ?? 0) > 0 ||
            (direction.effectiveDamping ?? 0) > 0 ||
            (direction.stiffness ?? 0) > 0),
      )
      if (!hasConnection) {
        sink.warn(
          'link-property-linear-all-zero',
          `Link 属性「${name}」是 linear 类型但六个方向的有效刚度全为 0（也没有 Fixed 方向）；已跳过该属性。`,
          'links',
        )
        sink.skip('link-property-linear-all-zero', 'linear Link 属性全部方向刚度为 0 / 未定义。', name)
        usedNames.delete(name)
        continue
      }
    }

    const id = propertyIdOf(name, usedIds)
    const mass = numOf(row, 'Mass')
    const weight = numOf(row, 'Weight')
    const rotInertia = [
      numOf(row, 'RotInert1') ?? 0,
      numOf(row, 'RotInert2') ?? 0,
      numOf(row, 'RotInert3') ?? 0,
    ] as const
    const defLength = numOf(row, 'DefLength')
    const defArea = numOf(row, 'DefArea')
    const pDelta = [
      numOf(row, 'PDM2I') ?? 0,
      numOf(row, 'PDM2J') ?? 0,
      numOf(row, 'PDM3I') ?? 0,
      numOf(row, 'PDM3J') ?? 0,
    ] as readonly [number, number, number, number]
    const definition: LinkPropertyDef = {
      id,
      name,
      type: finalType,
      ...(mass === undefined || !(mass >= 0)
        ? {}
        : { mass: mass * (scale.forceToN / scale.lengthToM) }),
      ...(weight === undefined || !(weight >= 0)
        ? {}
        : { weight: weight * scale.forceToN }),
      ...(fieldOf(row, 'RotInert1') === undefined &&
      fieldOf(row, 'RotInert2') === undefined &&
      fieldOf(row, 'RotInert3') === undefined
        ? {}
        : !rotInertia.every((value) => value >= 0)
        ? {}
        : {
            rotInertia: [
              rotInertia[0] * scale.forceToN * scale.lengthToM,
              rotInertia[1] * scale.forceToN * scale.lengthToM,
              rotInertia[2] * scale.forceToN * scale.lengthToM,
            ] as readonly [number, number, number],
          }),
      ...(defLength === undefined || !(defLength > 0)
        ? {}
        : { defLength: defLength * scale.lengthToM }),
      ...(defArea === undefined || !(defArea > 0)
        ? {}
        : { defArea: defArea * scale.areaToM2 }),
      ...(fieldOf(row, 'PDM2I') === undefined &&
      fieldOf(row, 'PDM2J') === undefined &&
      fieldOf(row, 'PDM3I') === undefined &&
      fieldOf(row, 'PDM3J') === undefined
        ? {}
        : { pDelta }),
      ...(finalType === 'coupled-linear'
        ? { coupledStiffness, coupledDamping }
        : {}),
      directions,
    }
    const parsedProperty: ParsedProperty = { def: definition, baseName: name }
    parsedProperties.push(parsedProperty)
    if (djValues.length > 0) {
      sink.warn(
        'link-dj-not-imported',
        `Link 属性「${name}」含 DJ=${djValues[0] ?? 0}（剪切弹簧距 J 端的距离，单位随 CurrUnits）；` +
          'v10 的 Link 方向属性没有 DJ 字段，该几何偏移未导入（只保留刚度 / 阻尼 / 本构参数）。',
        'links',
      )
    }
    const stiffnessDfactor = numOf(row, 'StiffDFact')
    if (stiffnessDfactor !== undefined && stiffnessDfactor !== 1) {
      sink.warn(
        'link-stiffness-dfactor-not-imported',
        `Link 属性「${name}」的 StiffDFact=${stiffnessDfactor}；v10 没有该整体折减系数，未导入。`,
        'links',
      )
    }
  }

  /* ── 频率相关属性（频变表） ── */
  use('LINK FREQUENCY DEPENDENT PROPERTIES 01')
  const fdDetails = use('LINK FREQUENCY DEPENDENT PROPERTIES 02')
  const fdProps = fdDetails === undefined ? new Map<string, LinkFrequencyDependentProps>() : frequencyDependentOf(fdDetails.rows, scale, sink)

  /* ── Link 属性赋值 ── */
  const assignmentTable = use('LINK PROPERTY ASSIGNMENTS')
  const assignments = new Map<string, S2kLinkAssignment>()
  const fdNameByProperty = new Map<string, string>()
  for (const row of assignmentTable?.rows ?? []) {
    const link = labelOf(row, 'Link')
    if (link === undefined || assignments.has(link)) continue
    const linkProp = labelOf(row, 'LinkProp')
    const linkFdProp = labelOf(row, 'LinkFDProp')
    const linkType = labelOf(row, 'LinkType')
    const linkJoints = labelOf(row, 'LinkJoints')
    const propMod = numOf(row, 'PropMod')
    const assignment: S2kLinkAssignment = {
      ...(linkType === undefined ? {} : { linkType }),
      ...(linkJoints === undefined ? {} : { linkJoints }),
      ...(linkProp === undefined ? {} : { linkProp }),
      ...(linkFdProp === undefined ? {} : { linkFdProp }),
      ...(propMod === undefined ? {} : { propMod }),
    }
    assignments.set(link, assignment)
    if (propMod !== undefined && propMod !== 1) {
      sink.warn(
        'link-property-modifier-not-imported',
        `Link「${link}」的 PropMod=${propMod}（属性修正系数）；v10 的 Link 构件没有该字段，未导入。`,
        'links',
      )
    }
    if (
      linkProp !== undefined &&
      linkFdProp !== undefined &&
      linkProp.trim() !== '' &&
      linkFdProp.trim() !== '' &&
      linkFdProp.trim().toLowerCase() !== 'none' &&
      !fdNameByProperty.has(linkProp)
    ) {
      fdNameByProperty.set(linkProp, linkFdProp)
    }
  }

  const linkProperties: LinkPropertyDef[] = parsedProperties.map((property) => {
    const fdName = fdNameByProperty.get(property.baseName)
    if (fdName === undefined) return property.def
    const fd = fdProps.get(fdName)
    if (fd === undefined) {
      sink.warn(
        'link-fd-property-missing',
        `Link 属性「${property.baseName}」引用了频变属性「${fdName}」，但表中没有它的频率明细；本轮按无频变属性导入。`,
        'links',
      )
      return property.def
    }
    return { ...property.def, frequencyDependent: fd }
  })

  const linkPropertyIdByName = new Map<string, string>()
  for (const property of parsedProperties) {
    linkPropertyIdByName.set(property.baseName, property.def.id)
  }

  /* ── 典型局部轴：只读 Angle（beta）；高级轴表显式告警不猜 ── */
  const betaByLink = new Map<string, number>()
  const typicalAxes = use('LINK LOCAL AXES ASSIGNMENTS 1')
  const advancedAxes = use('LINK LOCAL AXES ASSIGNMENTS 2')
  for (const row of typicalAxes?.rows ?? []) {
    const link = labelOf(row, 'Link')
    if (link === undefined) continue
    if (boolOf(row, 'AdvanceAxes')) {
      sink.warn(
        'link-axes-advanced-not-imported',
        `Link「${link}」使用高级局部轴（AdvanceAxes=Yes）；本期只导入典型轴 Angle，高级轴（轴向 / 平面参考向量）未导入，Link 局部方向会退回默认轴。`,
        'links',
      )
      continue
    }
    const angle = numOf(row, 'Angle')
    if (angle !== undefined && Number.isFinite(angle) && angle !== 0) {
      betaByLink.set(link, (angle * Math.PI) / 180)
    }
  }
  for (const row of advancedAxes?.rows ?? []) {
    const link = labelOf(row, 'Link')
    if (link === undefined) continue
    if (!typicalAxes?.rows.some((typical) => labelOf(typical, 'Link') === link)) {
      sink.warn(
        'link-axes-advanced-not-imported',
        `Link「${link}」有高级局部轴定义（LINK LOCAL AXES ASSIGNMENTS 2），本期未导入；Link 局部方向会退回默认轴。`,
        'links',
      )
    }
  }

  return {
    linkProperties,
    linkPropertyIdByName,
    assignments,
    betaByLink,
  }
}

/** 测试 / 调用方用：一个 Link 属性是否在库中（按 SAP 名）。 */
export function linkPropertyIdOf(library: S2kLinkLibrary, name: string): string | undefined {
  return library.linkPropertyIdByName.get(name)
}
