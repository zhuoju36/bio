/**
 * 「结果表」按分量看：**纯函数**数据层（不碰 DOM）。
 *
 * ## 为什么要有这个文件
 *
 * P43 的 UI 清理把构件表里的 `N / V_y / V_z / T / M_y / M_z` 六列删掉了
 * （与结果表重复），但结果表当时只有「最大弯矩」一列，于是**轴力、剪力、
 * 扭矩在界面上无处可看**。这里把「某工况下、某分量、按构件取极值」做成一个
 * 可单测的纯函数，供底栏结果表的「按分量」视图使用。
 *
 * ## 口径（与结果视图完全一致，不另立一套）
 *
 * `localEndForces` 的 frame3d 段是**局部 12 元组**：i 端 0–5、j 端 6–11。
 * 12 元组本身是"结点作用在单元上的力"，直接拿 `local[4]/[5]` 当弯矩会让
 * 受拉/受压纤维整体对调。截面内力的符号换算沿用 `bio-plugin-struct` 里
 * `loads.js` 的 `sectionForcesFromTuple`（结果视图与视口图例的唯一口径）：
 *
 * ```
 * i 端：N = −l[0]、Vv = +l[1]、Vw = +l[2]、T = −l[3]、Mv = −l[4]、Mw = −l[5]
 * j 端：N = +l[6]、Vv = −l[7]、Vw = −l[8]、T = +l[9]、Mv = +l[10]、Mw = +l[11]
 * ```
 *
 * **为什么不 import 那个函数**：两个客户端插件互不依赖（换配置可能只装
 * 其中一个），跨包 import 会把"可以单独装配"这条约定破坏掉。规则只此一处，
 * `test/results-components.test.js` 里有一条**对照测试**直接 import 结构插件
 * 的 `sectionForcesFromTuple` 逐分量比对，防止两边漂移。
 *
 * `RESULT_FORCE_VIEWS[view].sign`（`momentW` 是 −1）只决定**画的偏移方向**，
 * 不改变截面内力的数值符号；表里的读数按 `sectionForcesFromTuple` 给出，
 * 与视口 HUD/图例是同一套符号。
 *
 * ## 单位
 *
 * 入参/返回值一律 **SI**（N、N·m、m），与文档层同口径；换算到工程单位
 * （kN、kN·m、mm）只发生在 UI 侧，且只走 `units.js`（见 `tables.js`）。
 *
 * ## 「位移」为什么不是按构件端
 *
 * 位移是**结点量**，而快照只桥接了 `memberToElements`（构件 → 单元），没有
 * 单元 → 结点、结点 → 构件的映射。因此位移分量按"每工况一个峰值"给出：
 * `memberId / elementId / end` 都是 `null`（UI 显示 `—`），不猜一个构件归属。
 * 要按构件显示位移，需要宿主再桥接结点映射——不在本任务范围内，届时只改
 * 这里一个函数即可。
 *
 * ## 畸形输入
 *
 * 表里的端力是求解器导出的数据，可能是旧版本 / 手工夹具 / 坏 JSON：
 *
 *  - 整张表形状不认识（缺 `elementIds` / `offsets` / `values`、offsets 错位）
 *    → **整表不给**并给原因（与 `readEndForceTable` 同口径）；
 *  - 单段长度不是 12 / 含非有限值 → **跳过该段并计数**，其余照常；
 *  - `memberToElements` 没覆盖到的单元 → 跳过并计数；
 *  - 任何情况都**不抛异常**：只读打开一份坏结果时，用户要看到"哪里坏了"。
 */

import { t } from './i18n.js'

/**
 * 六个内力分量：局部元组下标 + 符号（见文件头的 `sectionForcesFromTuple`）。
 *
 * `unit` 只决定显示单位（力 / 力矩），不参与取极值。
 */
const FORCE_COMPONENT_SPECS = Object.freeze({
  N: Object.freeze({ i: { index: 0, sign: -1 }, j: { index: 6, sign: 1 }, unit: 'force' }),
  V_v: Object.freeze({ i: { index: 1, sign: 1 }, j: { index: 7, sign: -1 }, unit: 'force' }),
  V_w: Object.freeze({ i: { index: 2, sign: 1 }, j: { index: 8, sign: -1 }, unit: 'force' }),
  T: Object.freeze({ i: { index: 3, sign: -1 }, j: { index: 9, sign: 1 }, unit: 'moment' }),
  M_v: Object.freeze({ i: { index: 4, sign: -1 }, j: { index: 10, sign: 1 }, unit: 'moment' }),
  M_w: Object.freeze({ i: { index: 5, sign: -1 }, j: { index: 11, sign: 1 }, unit: 'moment' }),
})

/** 结果表「按分量」视图可选的分量（顺序即界面顺序：位移在前）。 */
export const RESULT_COMPONENTS = Object.freeze([
  'displacement',
  // 张拉膜（P4-B）：面内**单位宽度膜力**（N/m），只有 tension-membrane4 会给。
  'Nx',
  'Ny',
  'Nxy',
  'N',
  'V_v',
  'V_w',
  'T',
  'M_v',
  'M_w',
])

/**
 * 张拉膜膜力分量 → `tensionMembraneForces[]` 的字段名。
 *
 * 它们不是"局部 12 元组"的分量：张拉膜没有弯矩 / 剪力，结果只有元素级
 * `Nx / Ny / Nxy`（N/m，第二 Piola 应力合力）+ `slack` 标记。混进下面的 frame
 * 路径会把"没有该结果"与"内力为零"混为一谈。
 */
const MEMBRANE_COMPONENT_FIELDS = Object.freeze({
  Nx: 'nx',
  Ny: 'ny',
  Nxy: 'nxy',
})

/** 是否是张拉膜膜力分量（`Nx` / `Ny` / `Nxy`）。 */
export function isMembraneResultComponent(component) {
  return typeof component === 'string' && Object.prototype.hasOwnProperty.call(MEMBRANE_COMPONENT_FIELDS, component)
}

/** 是否是合法的分量 id（未知值一律拒绝，不落到某个默认分量上）。 */
export function isResultComponent(value) {
  return typeof value === 'string' && RESULT_COMPONENTS.includes(value)
}

/** 分量的显示单位符号：符号本身**不翻译**（kN / kN·m / mm 是工程符号）。 */
export function componentUnitSymbol(component) {
  if (component === 'displacement') return 'mm'
  if (isMembraneResultComponent(component)) return 'kN/m'
  const spec = FORCE_COMPONENT_SPECS[component]
  if (spec === undefined) return ''
  return spec.unit === 'force' ? 'kN' : 'kN·m'
}

/** 分量的大类（`displacement` / `force` / `moment`）：决定换算系数。 */
export function componentKind(component) {
  if (component === 'displacement') return 'displacement'
  if (isMembraneResultComponent(component)) return 'forcePerLength'
  const spec = FORCE_COMPONENT_SPECS[component]
  return spec === undefined ? null : spec.unit
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** `TypedArray | Array | undefined` → 普通数组（Node/Browser 都有 `Array.from`）。 */
function toPlainArray(value) {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'object' && typeof value.length === 'number') {
    return Array.from(value)
  }
  return undefined
}

/**
 * 解析结果的缓存：同一份 `localEndForces` 只解析一次。
 *
 * 为什么按对象引用缓存：求解结果是**不可变**数据（新结果=新对象，工作台按
 * inputHash 判定过期），而结果表在每次面板重绘、每个分量切换时都要读同一份
 * 端力表。9800 段端力解析一次约 20–50 ms（`Array.from` + 9800 次 `slice`），
 * 29,400 行的表重画几次就白付几次。WeakMap 跟随对象生命周期，不额外持有内存。
 *
 * 缓存的是**解析后的纯数据**（段下标/长度已校验）；畸形表的 `{problem}` 也缓存，
 * 所以坏表也不会每次重扫。调用方不得就地改写传入的端力表——项目里求解结果
 * 一律整份替换（见 ADR-0017），没有就地改写的路径。
 */
const endForceTableCache = new WeakMap()

/**
 * 读一张端力表（`localEndForces`）。
 *
 * 兼容三种来源：进程内的 TypedArray、宿主拍成 JSON 的普通数组、手工夹具。
 * 形状不认识时返回 `undefined`；段长与 `offsets` 不匹配时也返回 `undefined`——
 * 按下标硬切会读到下一个单元的力。
 *
 * 这是从 `tables.js` 移过来的（结果表构件视图与按分量视图共用同一份解析），
 * `tables.js` 仍原样 re-export，老调用方与测试不用改。
 *
 * @returns {{ segments: Array<{ elementId: number, values: readonly number[], basis: string | undefined, type: string | undefined }> } | { problem: string } | undefined}
 */
export function readEndForceTable(table) {
  if (table === null || typeof table !== 'object') return undefined
  if (endForceTableCache.has(table)) return endForceTableCache.get(table)
  const parsed = parseEndForceTable(table)
  endForceTableCache.set(table, parsed)
  return parsed
}

function parseEndForceTable(table) {
  const elementIds = toPlainArray(table.elementIds)
  const offsets = toPlainArray(table.offsets)
  const values = toPlainArray(table.values)
  if (elementIds === undefined || offsets === undefined || values === undefined) return undefined
  if (offsets.length !== elementIds.length + 1) {
    return {
      problem: t('workbench.tables.offsets-length', {
        offsets: offsets.length,
        elements: elementIds.length,
      }),
    }
  }

  const bases = toPlainArray(table.bases)
  const types = toPlainArray(table.types)
  const segments = []
  let nonFinite = 0
  for (let index = 0; index < elementIds.length; index += 1) {
    const start = offsets[index]
    const end = offsets[index + 1]
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > values.length
    ) {
      return {
        problem: t('workbench.tables.offsets-out-of-range', { index: index + 1 }),
      }
    }
    const elementId = elementIds[index]
    if (!isFiniteNumber(elementId)) continue
    const segment = values.slice(start, end)
    for (const value of segment) {
      if (!isFiniteNumber(value)) nonFinite += 1
    }
    segments.push({
      elementId,
      values: segment,
      basis: typeof bases?.[index] === 'string' ? bases[index] : undefined,
      type: typeof types?.[index] === 'string' ? types[index] : undefined,
    })
  }

  if (nonFinite > 0) {
    // 与结果面板同口径：坏值不能被"取最大"洗成一个看起来正常的内力。
    return { problem: t('workbench.tables.non-finite', { count: nonFinite }) }
  }
  return { segments }
}

/** 可按局部 12 元组解释的框架单元类型（线性 / 塑性铰 / 共旋梁柱）。 */
export const FRAME3D_LOCAL_ELEMENT_TYPES = new Set([
  'frame3d',
  'frame3d-plastic',
  'frame3d-corotational',
])

/** 单元类型是否采用 frame3d 局部 12 元组端力口径。 */
export function isFrame3dLocalElementType(type) {
  return typeof type === 'string' && FRAME3D_LOCAL_ELEMENT_TYPES.has(type)
}

/** 一段端力是否可用于局部 12 元组解释（口径/类型不认识就跳过）。 */
function segmentIsLocalTuple(segment) {
  if (segment.values.length !== 12) return false
  if (segment.basis !== undefined && segment.basis !== 'local') return false
  if (segment.type !== undefined && !isFrame3dLocalElementType(segment.type)) return false
  return true
}

/** 13 键结果行，所有分量共用。位移行的 `memberId/elementId/end` 是 `null`。 */
function extremeRow(component, memberId, elementId, end, value) {
  return { component, memberId, elementId, end, value, absValue: Math.abs(value) }
}

/**
 * 「按分量」取极值（带诊断）。
 *
 * @param {object|null|undefined} caseResult 一条工况结果（`{ localEndForces, displacements }`）
 * @param {Map<number, readonly number[]>|null|undefined} memberToElements 构件 → 单元 id
 * @param {string} component `RESULT_COMPONENTS` 之一
 * @param {{ dofs?: number }} [options] 位移分量需要每结点自由度数；缺省读 `caseResult.dofs`
 * @returns {{
 *   rows: Array<{component: string, memberId: number|null, elementId: number|null,
 *     end: 'i'|'j'|null, value: number, absValue: number}>,
 *   skipped: number,
 *   problem: string|null,
 * }}
 *   `rows` 按 `absValue` 降序；`problem` 非空时 `rows` 一定是空数组——不给 0 冒充
 *   "内力很小"（与结果表的"尚未求解"同一取舍）。
 */
export function componentExtremesReport(caseResult, memberToElements, component, options = {}) {
  const empty = (problem, skipped = 0) => ({ rows: [], skipped, problem })
  if (!isResultComponent(component)) {
    return empty(t('workbench.tables.component-unknown', { component: String(component) }))
  }
  if (caseResult === null || caseResult === undefined || typeof caseResult !== 'object') {
    return empty(t('workbench.tables.component-no-result'))
  }

  if (component === 'displacement') {
    return displacementExtremes(caseResult, options)
  }
  if (isMembraneResultComponent(component)) {
    return membraneExtremes(caseResult, memberToElements, component)
  }

  // 索（P4-A）：轴力 N 在 `globalEndForces` 的 cable 段里（j 端平动分量范数）。
  // 它没有局部 12 元组，所以不能走下面的 frame 路径；先单独收集。
  const cableRows =
    component === 'N' ? cableAxialRows(caseResult, memberToElements) : []
  const cableMemberIds = new Set(cableRows.map((row) => row.memberId))

  const table = readEndForceTable(caseResult.localEndForces ?? caseResult.globalEndForces)
  if (table === undefined) {
    if (cableRows.length > 0) {
      return { rows: cableRows.sort(byAbsValue), skipped: 0, problem: null }
    }
    return empty(t('workbench.tables.component-no-end-forces'))
  }
  if ('problem' in table) return empty(table.problem)

  if (memberToElements === undefined || memberToElements === null) {
    if (cableRows.length > 0) return { rows: cableRows.sort(byAbsValue), skipped: 0, problem: null }
    return empty(t('workbench.tables.component-no-map'))
  }
  if (!(memberToElements instanceof Map)) {
    return empty(t('workbench.tables.component-bad-map'))
  }

  const spec = FORCE_COMPONENT_SPECS[component]
  const segmentsById = new Map()
  for (const segment of table.segments) segmentsById.set(segment.elementId, segment)

  const rows = []
  let skipped = 0
  // memberToElements 只覆盖"真的派生出单元"的构件；没覆盖的构件（板/墙、
  // 或没派生的构件）不在这里出现——那是"没有单元"，不是畸形数据，不计数。
  for (const [rawMemberId, elements] of memberToElements) {
    const memberId = finiteNumber(rawMemberId)
    if (memberId === undefined) {
      skipped += 1
      continue
    }
    if (!Array.isArray(elements) || elements.length === 0) {
      skipped += 1
      continue
    }
    if (cableMemberIds.has(memberId)) continue
    let best = null
    for (const elementId of elements) {
      const segment = segmentsById.get(elementId)
      if (segment === undefined) {
        // 映射给了这个单元，端力表里却没有它：求解器没导出 / 映射过期。
        skipped += 1
        continue
      }
      if (!segmentIsLocalTuple(segment)) {
        skipped += 1
        continue
      }
      for (const end of ['i', 'j']) {
        const endSpec = spec[end]
        const raw = segment.values[endSpec.index]
        if (!isFiniteNumber(raw)) {
          skipped += 1
          continue
        }
        const value = endSpec.sign * raw
        const absValue = Math.abs(value)
        // 同一构件拆成多个单元时取绝对值最大的那个；相等时保留先遇到的
        // （单元顺序来自派生，稳定可复现），不随 Map 迭代顺序漂移。
        if (best === null || absValue > best.absValue) {
          best = { memberId, elementId, end, value, absValue }
        }
      }
    }
    if (best !== null) rows.push({ component, ...best })
  }

  rows.push(...cableRows)
  rows.sort((left, right) => right.absValue - left.absValue || left.memberId - right.memberId)
  if (rows.length === 0) {
    return empty(t('workbench.tables.component-no-frame-forces'), skipped)
  }
  return { rows, skipped, problem: null }
}

/**
 * 张拉膜膜力极值（`Nx` / `Ny` / `Nxy`，元素级）。
 *
 * 数据来自 `caseResult.tensionMembraneForces`（P4-B）：每个张拉膜单元**一个**
 * 元素级代表值（2×2 Gauss 点面积加权平均）+ `slack` 标记。单元 → 构件按
 * `memberToElements` 反查；一个面构件通常正好一个单元。
 *
 * 与 frame 路径的区别：
 *  - 膜力是**单位宽度**结果（N/m），不是端力元组分量；
 *  - **松弛单元膜力恒为 0**：行里带 `slack`，消费方据此区分"松弛"与"内力确实为 0"；
 *  - 表缺省 = 求解器没有导出张拉膜结果（不是"膜力为零"），给可读原因。
 */
function membraneExtremes(caseResult, memberToElements, component) {
  const empty = (problem, skipped = 0) => ({ rows: [], skipped, problem })
  if (!(memberToElements instanceof Map)) {
    return empty(t('workbench.tables.component-no-map'))
  }
  const table = toPlainArray(caseResult?.tensionMembraneForces)
  if (table === undefined) {
    return empty(t('workbench.tables.component-no-membrane-forces'))
  }
  const field = MEMBRANE_COMPONENT_FIELDS[component]
  const byElement = new Map()
  for (const [rawMemberId, elements] of memberToElements) {
    const memberId = finiteNumber(rawMemberId)
    if (memberId === undefined || !Array.isArray(elements)) continue
    for (const elementId of elements) byElement.set(elementId, memberId)
  }
  const rows = []
  let skipped = 0
  for (const entry of table) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      skipped += 1
      continue
    }
    const elementId = finiteNumber(entry.element)
    const value = finiteNumber(entry[field])
    if (elementId === undefined || value === undefined) {
      skipped += 1
      continue
    }
    // 只保留真的属于某个构件的单元；映射没覆盖到的是"没有构件归属"，不计数
    // （与 frame 路径同口径）。
    const memberId = byElement.get(elementId)
    if (memberId === undefined) continue
    rows.push({
      component,
      memberId,
      elementId,
      end: null,
      value,
      absValue: Math.abs(value),
      slack: entry.slack === true,
    })
  }
  rows.sort((left, right) => right.absValue - left.absValue || left.memberId - right.memberId)
  if (rows.length === 0) {
    return empty(t('workbench.tables.component-no-membrane-forces'), skipped)
  }
  return { rows, skipped, problem: null }
}

/** 索轴力行：元素 id → 构件 id（`memberToElements` 反查），只对 `component === 'N'`。 */
function cableAxialRows(caseResult, memberToElements) {
  if (!(memberToElements instanceof Map)) return []
  const table = readEndForceTable(caseResult?.globalEndForces)
  if (table === undefined || 'problem' in table) return []
  const byElement = new Map()
  for (const [memberId, elements] of memberToElements) {
    if (Array.isArray(elements)) for (const elementId of elements) byElement.set(elementId, memberId)
  }
  const rows = []
  for (const segment of table.segments) {
    if (segment.type !== 'cable') continue
    const memberId = byElement.get(segment.elementId)
    if (memberId === undefined) continue
    const length = segment.values.length
    const translation = length === 4 ? 2 : length === 6 ? 3 : undefined
    if (translation === undefined) continue
    let sum = 0
    let finite = true
    for (let k = 0; k < translation; k += 1) {
      const value = segment.values[translation + k]
      if (!isFiniteNumber(value)) { finite = false; break }
      sum += value * value
    }
    if (!finite) continue
    const value = Math.sqrt(sum)
    rows.push({ component: 'N', memberId, elementId: segment.elementId, end: 'j', value, absValue: value })
  }
  return rows
}

function byAbsValue(left, right) {
  return right.absValue - left.absValue || left.memberId - right.memberId
}

/**
 * 取某工况下、某分量、按构件的极值行（**契约要求的精简入口**）。
 *
 * 诊断信息（跳过条数 / 空缺原因）走 {@link componentExtremesReport}；这里只
 * 返回数组，调用方不需要诊断时可以少拆一层。
 *
 * @returns {Array<{component: string, memberId: number|null, elementId: number|null,
 *   end: 'i'|'j'|null, value: number, absValue: number}>}
 */
export function componentExtremes(caseResult, memberToElements, component, options = {}) {
  return componentExtremesReport(caseResult, memberToElements, component, options).rows
}

/**
 * 位移分量：每工况一个峰值（平动绝对值最大），见文件头「位移为什么不是按构件端」。
 *
 * `dofs` 用来区分平动（下标 0/1/2）与转角（3/4/5）——两者量纲不同（m / rad），
 * 混在一起取最大会把转角当成位移。缺 `dofs` 时**不给**而不是猜一个：
 * 猜错会把 `7.6e-4 rad` 显示成 `7.600` 这种看似正常的位移。
 */
function displacementExtremes(caseResult, options) {
  const displacements = toPlainArray(caseResult.displacements)
  if (displacements === undefined || displacements.length === 0) {
    return { rows: [], skipped: 0, problem: t('workbench.tables.component-no-displacements') }
  }
  const dofs = finiteNumber(options?.dofs) ?? finiteNumber(caseResult.dofs)
  if (dofs === undefined || !Number.isInteger(dofs) || dofs < 3) {
    return { rows: [], skipped: 0, problem: t('workbench.tables.component-no-dofs') }
  }
  let best = null
  let skipped = 0
  for (let index = 0; index < displacements.length; index += 1) {
    const value = displacements[index]
    if (!isFiniteNumber(value)) {
      skipped += 1
      continue
    }
    if (index % dofs > 2) continue
    if (best === null || Math.abs(value) > best.absValue) {
      best = { value, absValue: Math.abs(value), componentIndex: index }
    }
  }
  if (best === null) {
    return { rows: [], skipped, problem: t('workbench.tables.component-no-translation') }
  }
  return {
    rows: [extremeRow('displacement', null, null, null, best.value)],
    skipped,
    problem: null,
  }
}
