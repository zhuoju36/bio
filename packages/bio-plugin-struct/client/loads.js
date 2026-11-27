/**
 * 荷载的**显示层展开**：文档里的 `样式 → 工况 → 组合` 三级引用 → 一组
 * 可绘制的 `{ load, factor }`。
 *
 * ## 为什么展开在客户端，而不是再求一次解
 *
 * 求解响应（`/api/solve`）只给位移与反力，**没有荷载**；而文档快照
 * （`/api/struct/state`）有荷载样式。视口要画"当前工况施加了哪些荷载"，
 * 只能把工况引用的样式按系数乘出来——这是**引用展开**，不是结构分析：
 * 系数乘法在 ADR-0020 里有唯一定义，不涉及任何刚度/内力计算。
 *
 * 交给派生层算的是"荷载向量"，这里只回答"画哪些箭头、多长"。
 *
 * ## 端力 → 内力图采样
 *
 * 同一文件也提供 `CaseResult.localEndForces` → 逐构件内力采样的纯函数，
 * 以及"结果视图 → 分量/平面/符号"的唯一视图表（`RESULT_FORCE_VIEWS`）。
 * 它只做**后处理**（端力是求解结果，不是重新求解）：演示宿主已把端力序列化
 * （`examples/bio-demo-web/src/end-forces.ts`）；没有端力时视口仍显式提示，
 * 不画假图。
 */
import { isVec3, normalize, norm, sectionSize, sub } from './geometry.js'

/** 全局方向名 → 单位向量（方向名来自 `LOAD_DIRECTIONS`）。 */
const GLOBAL_DIRECTIONS = {
  'global-X': [1, 0, 0],
  'global-Y': [0, 1, 0],
  'global-Z': [0, 0, 1],
}

const MEMBER_LOCAL = { 'local-x': 'axis', 'local-y': 'width', 'local-z': 'height' }
const PLATE_LOCAL = { 'local-x': 'e1', 'local-y': 'e2', 'local-z': 'e3' }

function finiteFactor(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 1
}

/** 自重系数缺省是 **0**（不施加），不能套用引用系数缺省 1 的规则。 */
function finiteMultiplier(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

/**
 * 荷载方向 → 构件局部/全局单位向量。
 *
 * `basis` 是 {@link memberBasis} 的结果（`axis/width/height` 即内核的
 * 局部 x/y/z）。方向名不认识时返回 `null`：视口据此跳过并报告，
 * 不按某个默认方向猜——猜错方向比不画更危险。
 *
 * @param {string} direction
 * @param {{axis:number[], width:number[], height:number}} basis
 * @returns {number[]|null}
 */
export function memberDirectionVector(direction, basis) {
  if (typeof direction !== 'string') return null
  const global = GLOBAL_DIRECTIONS[direction]
  if (global !== undefined) return [...global]
  const key = MEMBER_LOCAL[direction]
  if (key === undefined || basis === null || typeof basis !== 'object') return null
  const vector = basis[key]
  return isVec3(vector) ? normalize(vector) : null
}

/**
 * 荷载方向 → 板/墙局部（`e1/e2/e3`）或全局单位向量。
 *
 * @param {string} direction
 * @param {{e1:number[], e2:number[], e3:number[]}} axes
 * @returns {number[]|null}
 */
export function plateDirectionVector(direction, axes) {
  if (typeof direction !== 'string') return null
  const global = GLOBAL_DIRECTIONS[direction]
  if (global !== undefined) return [...global]
  const key = PLATE_LOCAL[direction]
  if (key === undefined || axes === null || typeof axes !== 'object') return null
  const vector = axes[key]
  return isVec3(vector) ? normalize(vector) : null
}

/**
 * 按名字把工况/组合展开成 `{ load, factor }` 列表。
 *
 * 约束与文档层一致：
 *  - 工况引用样式，系数缺省 1；
 *  - 组合引用工况，系数相乘（`组合系数 × 工况里对该样式的系数`）；
 *  - 缺工况 / 缺样式 / 缺组合系数都是**可显示的错误**，返回 `error` 文本，
 *    同时返回已经展开出来的部分——界面能说"缺哪一条"，而不是整块空白。
 *
 * @param {object|null} document 文档快照（`/api/struct/state` 的 `document`）
 * @param {string|null} caseName 当前工况或组合名
 * @returns {{
 *   kind:'case'|'combination'|null,
 *   entries: {load:object, factor:number, patternId:number|null, patternName:string}[],
 *   selfWeightMultiplier:number,
 *   error:string|null
 * }}
 */
export function expandCaseLoads(document, caseName) {
  const empty = { kind: null, entries: [], selfWeightMultiplier: 0, error: null }
  if (document === null || typeof document !== 'object') {
    return { ...empty, error: '尚未读取结构工作台文档，无法展开荷载。' }
  }
  if (typeof caseName !== 'string' || caseName.length === 0) {
    return { ...empty, error: '当前没有选中的工况。' }
  }

  const patterns = asArray(document.patterns)
  const cases = asArray(document.loadCases)
  const combinations = asArray(document.loadCombinations)
  const entries = []
  let selfWeightMultiplier = 0
  const problems = []

  /** 展开一条工况：`outerFactor` 是组合给它的系数（直接选工况时为 1）。 */
  const expandCase = (loadCase, outerFactor) => {
    for (const reference of asArray(loadCase?.patterns)) {
      if (reference === null || typeof reference !== 'object') continue
      const factor = finiteFactor(reference.factor) * outerFactor
      const pattern = patterns.find((item) => item !== null && typeof item === 'object' && item.id === reference.patternId)
      if (pattern === undefined) {
        problems.push(`工况「${String(loadCase?.name ?? '?')}」引用的荷载样式 #${String(reference.patternId)} 不在文档中`)
        continue
      }
      selfWeightMultiplier += finiteMultiplier(pattern.selfWeightMultiplier) * factor
      for (const load of asArray(pattern.loads)) {
        if (load === null || typeof load !== 'object') continue
        entries.push({
          load,
          factor,
          patternId: Number.isFinite(pattern.id) ? pattern.id : null,
          patternName: typeof pattern.name === 'string' ? pattern.name : '',
        })
      }
    }
  }

  const directCase = cases.find((item) => item !== null && typeof item === 'object' && item.name === caseName)
  if (directCase !== undefined) {
    expandCase(directCase, 1)
    return {
      kind: 'case',
      entries,
      selfWeightMultiplier,
      error: problems.length === 0 ? null : problems.join('；'),
    }
  }

  const combination = combinations.find(
    (item) => item !== null && typeof item === 'object' && item.name === caseName,
  )
  if (combination !== undefined) {
    for (const factorEntry of asArray(combination.factors)) {
      if (factorEntry === null || typeof factorEntry !== 'object') continue
      const factor = finiteFactor(factorEntry.factor)
      const loadCase = cases.find(
        (item) => item !== null && typeof item === 'object' && item.id === factorEntry.caseId,
      )
      if (loadCase === undefined) {
        problems.push(`组合「${caseName}」引用的工况 #${String(factorEntry.caseId)} 不在文档中`)
        continue
      }
      expandCase(loadCase, factor)
    }
    return {
      kind: 'combination',
      entries,
      selfWeightMultiplier,
      error: problems.length === 0 ? null : problems.join('；'),
    }
  }

  const available = [...cases, ...combinations]
    .map((item) => (typeof item?.name === 'string' ? item.name : ''))
    .filter((name) => name.length > 0)
  return {
    ...empty,
    error:
      `当前结果「${caseName}」不在文档的 loadCases / loadCombinations 中` +
      (available.length > 0 ? `（可用：${available.join(' / ')}）` : ''),
  }
}

/**
 * 结点荷载的分量 → 全局力/力矩向量与合力大小。
 *
 * 文档里的分量是**全局**坐标（N / N·m），派生层原样映射到自由度；视口按同一
 * 口径画箭头，不自己换局部系。非有限分量按 0 处理（文档校验负责在上游报错），
 * 视口不能因为一个 NaN 让整批箭头消失。
 *
 * @param {object} components
 * @returns {{force:[number,number,number], moment:[number,number,number], magnitude:number}}
 */
export function nodalForceVector(components) {
  const pick = (key) => {
    const value = components?.[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
  }
  const force = [pick('fx'), pick('fy'), pick('fz')]
  const moment = [pick('mx'), pick('my'), pick('mz')]
  return { force, moment, magnitude: Math.hypot(force[0], force[1], force[2]) }
}

/**
 * 结点荷载的锚点：`member + end` → 文档里该构件的端点坐标。
 *
 * @param {{member?:number, end?:'i'|'j'}} load
 * @param {readonly {id:number, points?:number[][]}[]} members
 * @returns {number[]|null}
 */
export function resolveNodalPoint(load, members) {
  if (load === null || typeof load !== 'object' || !Number.isFinite(load.member)) return null
  const member = asArray(members).find((item) => item !== null && typeof item === 'object' && item.id === load.member)
  const points = asArray(member?.points)
  if (points.length === 0) return null
  const point = load.end === 'j' ? points[points.length - 1] : points[0]
  return isVec3(point) ? [point[0], point[1], point[2]] : null
}

/**
 * 数值标签：`N` 级别用 N，≥1000 换成 kN；单位字符串带 `/m`、`/m²`、`·m`
 * 时只在数值前加 `k`（`kN/m`、`kN·m`）。
 *
 * 保留符号（力矩的正负有意义），但箭头方向已经表达力的方向，所以力的标签
 * 通常传入的是合力大小（非负）。
 *
 * @param {number} value
 * @param {'N'|'N/m'|'N/m²'|'N·m'} unit
 * @returns {string}
 */
export function formatMagnitude(value, unit) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const sign = value < 0 ? '-' : ''
  const magnitude = Math.abs(value)
  if (magnitude >= 1000) {
    const scaled = magnitude / 1000
    // kN 级保留一位小数就够读；上百 kN 时不显示小数，避免标签过宽。
    const decimals = scaled >= 100 ? 0 : 1
    return `${sign}${scaled.toFixed(decimals)} k${unit}`
  }
  // 0.5 之类的零碎值不该被四舍五入成 1，保留一位小数。
  if (magnitude > 0 && magnitude < 10) return `${sign}${magnitude.toFixed(1)} ${unit}`
  return `${sign}${Math.round(magnitude)} ${unit}`
}

/**
 * 一条荷载的数值标签；视口把它做成 sprite（真三维场景里的标签，
 * 不是叠在画布上的 HTML）。无法形成标签时返回 `null`。
 *
 * @param {object} load 文档层的 `Load`
 * @param {number} factor 工况/组合系数
 * @returns {string|null}
 */
export function loadLabel(load, factor) {
  const scale = finiteFactor(factor)
  if (load === null || typeof load !== 'object') return null
  if (load.kind === 'nodal') {
    const { force, moment, magnitude } = nodalForceVector(load.components)
    if (magnitude > 1e-9) return formatMagnitude(magnitude * Math.abs(scale), 'N')
    const momentMagnitude = Math.hypot(moment[0], moment[1], moment[2])
    // 纯力矩没有箭头可画，但数值仍要能读出来。
    return momentMagnitude > 1e-9 ? formatMagnitude(momentMagnitude * Math.abs(scale), 'N·m') : null
  }
  if (load.kind === 'line') {
    const q = typeof load.q === 'number' && Number.isFinite(load.q) ? load.q : 0
    return q === 0 ? null : `q ${formatMagnitude(Math.abs(q * scale), 'N/m')}`
  }
  if (load.kind === 'surface') {
    const q = typeof load.q === 'number' && Number.isFinite(load.q) ? load.q : 0
    return q === 0 ? null : `p ${formatMagnitude(Math.abs(q * scale), 'N/m²')}`
  }
  if (load.kind === 'temperature') {
    const dt = typeof load.dtUniform === 'number' && Number.isFinite(load.dtUniform) ? load.dtUniform : 0
    return `ΔT ${(dt * scale).toFixed(1)} K`
  }
  return null
}

/**
 * 箭头长度：按"相对最大荷载"线性缩放，并夹到 `[minLength, maxLength]`。
 *
 * 这是任务要求的"长度按 q 相对缩放"的**唯一实现**——视口不另写一套比例，
 * 否则集中力箭头与均布箭头会各缩各的，两张图不能放在一起比较。
 *
 * @param {number} magnitude 当前荷载的大小（N / N/m / N/m²）
 * @param {number} maxMagnitude 同类荷载的最大值
 * @param {number} maxLength 最大箭头的世界长度（米）
 * @param {number} [minLength] 最小可见长度（米）；荷载为 0 时仍返回 0
 * @returns {number}
 */
export function arrowLength(magnitude, maxMagnitude, maxLength, minLength = 0.08) {
  const value = Math.abs(typeof magnitude === 'number' && Number.isFinite(magnitude) ? magnitude : 0)
  const ceiling = typeof maxMagnitude === 'number' && Number.isFinite(maxMagnitude) ? maxMagnitude : 0
  const limit = typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength > 0 ? maxLength : 0
  if (!(value > 0) || !(ceiling > 0) || !(limit > 0)) return 0
  const floor = typeof minLength === 'number' && Number.isFinite(minLength) && minLength > 0 ? minLength : 0
  // 夹紧比例：超过同类最大值的荷载不能画出更长的箭头（会压过其他荷载）。
  const ratio = Math.min(1, value / ceiling)
  return Math.max(floor, limit * ratio)
}

/**
 * 各类荷载的最大绝对值（按作用方向上的"总力"归一化箭头长度）。
 *
 * 三类量纲不同（N / N/m / N/m²），不能共用同一个比例尺；分开取最大值，
 * 视口再各自映射到同一个"最长箭头"。
 *
 * @param {readonly {load:object, factor:number}[]} entries
 * @returns {{nodal:number, line:number, surface:number}}
 */
export function maxLoadMagnitudes(entries) {
  let nodal = 0
  let line = 0
  let surface = 0
  for (const entry of asArray(entries)) {
    const load = entry?.load
    const factor = Math.abs(finiteFactor(entry?.factor))
    if (load?.kind === 'nodal') {
      nodal = Math.max(nodal, nodalForceVector(load.components).magnitude * factor)
    } else if (load?.kind === 'line' && Number.isFinite(load.q)) {
      line = Math.max(line, Math.abs(load.q) * factor)
    } else if (load?.kind === 'surface' && Number.isFinite(load.q)) {
      surface = Math.max(surface, Math.abs(load.q) * factor)
    }
  }
  return { nodal, line, surface }
}

/**
 * 自重箭头：按 `样式的 selfWeightMultiplier × 引用系数` 施加在构件上。
 *
 * 长度用**质量**（`A·L·ρ`）做相对缩放：同一模型里越重的构件箭头越长。
 * 材料没给密度时退化为体积（`A·L`）并在 `densityKnown` 里标明——
 * 此时箭头只能比较相对大小，不能读成牛顿值。
 *
 * @param {object|null} document
 * @param {string|null} caseName
 * @param {readonly {id:number, kind?:string, points?:number[][], sectionId?:number, materialId?:number}[]} members
 * @returns {{multiplier:number, entries:{memberId:number, weight:number, densityKnown:boolean}[], error:string|null}}
 */
export function selfWeightEntries(document, caseName, members) {
  const expanded = expandCaseLoads(document, caseName)
  if (!(expanded.selfWeightMultiplier > 0)) {
    return { multiplier: expanded.selfWeightMultiplier, entries: [], error: expanded.error }
  }
  // 自重只对框架构件（面积 × 长度）；截面来自 frameSections（ADR-0045）。
  const sections = asArray(document?.frameSections)
  const materials = asArray(document?.materials)
  const entries = []
  for (const member of asArray(members)) {
    if (member === null || typeof member !== 'object') continue
    if (member.kind === 'surface') continue
    const points = asArray(member.points)
    if (points.length < 2 || !isVec3(points[0]) || !isVec3(points[1])) continue
    const length = norm(sub(points[1], points[0]))
    if (!(length > 1e-9)) continue
    const size = sectionSize(member, sections)
    const area = size.b * size.h
    const material = materials.find(
      (item) => item !== null && typeof item === 'object' && item.id === member.materialId,
    )
    const density =
      typeof material?.density === 'number' && Number.isFinite(material.density) && material.density > 0
        ? material.density
        : undefined
    const weight = area * length * (density ?? 1) * expanded.selfWeightMultiplier
    entries.push({ memberId: member.id, weight, densityKnown: density !== undefined })
  }
  return {
    multiplier: expanded.selfWeightMultiplier,
    entries,
    error: expanded.error,
  }
}

/**
 * 端力表的一次性索引：单元 id → 段下标。
 *
 * 为什么要有它：内力图对**每根构件**都要按 `elementId` 求端力，原实现
 * （{@link localElementEndForces}）每次线性扫 9800 个 `elementIds`，9800 根构件
 * 就是约 9600 万次比较——「弯矩 M_z」一次点击的 16 s 长任务主要花在这里。
 * 索引只建一次、之后 O(1) 查表；语义与线性扫**逐条等价**：
 *
 *  - 同一个 `elementId` 重复出现时取**第一个**（线性扫到即停）；
 *  - 表级畸形（缺字段 / 长度不自洽）把原因存进索引，逐条查询照原样报同一句话，
 *    不因"建索引"把错误洗成"没有单元"。
 *
 * @param {object|null} localEndForces `CaseResult.localEndForces`
 * @returns {{index: Map<number, number>|null, error: string|null}}
 */
export function buildEndForceIndex(localEndForces) {
  if (localEndForces === null || typeof localEndForces !== 'object') {
    return { index: null, error: '求解结果没有端力表（localEndForces）。' }
  }
  const values = localEndForces.values
  const offsets = localEndForces.offsets
  const elementIds = localEndForces.elementIds
  const bases = localEndForces.bases
  const types = localEndForces.types
  if (!values || !offsets || !elementIds || !bases || !types) {
    return { index: null, error: '端力表字段不完整（values/offsets/elementIds/bases/types）。' }
  }
  const count = elementIds.length
  if (offsets.length !== count + 1 || bases.length !== count || types.length !== count) {
    return { index: null, error: '端力表长度不自洽（offsets/bases/types 与 elementIds 对不上）。' }
  }
  const index = new Map()
  for (let position = 0; position < count; position += 1) {
    const id = elementIds[position]
    if (!index.has(id)) index.set(id, position)
  }
  return { index, error: null }
}

/**
 * 端力表里某个单元的 12 元组；找不到/口径不是局部 frame3d 时给原因。
 *
 * @param {object|null} localEndForces `CaseResult.localEndForces`（序列化后的普通数组/类型数组）
 * @param {number} elementId
 * @param {{index: Map<number, number>|null, error: string|null}|undefined} [tableIndex]
 *   可选的一次性索引（{@link buildEndForceIndex}）；不传时退回线性扫，行为不变。
 * @returns {{tuple:number[], error:null}|{tuple:null, error:string}}
 */
export function localElementEndForces(localEndForces, elementId, tableIndex) {
  if (localEndForces === null || typeof localEndForces !== 'object') {
    return { tuple: null, error: '求解结果没有端力表（localEndForces）。' }
  }
  const values = localEndForces.values
  const offsets = localEndForces.offsets
  const elementIds = localEndForces.elementIds
  const bases = localEndForces.bases
  const types = localEndForces.types
  if (!values || !offsets || !elementIds || !bases || !types) {
    return { tuple: null, error: '端力表字段不完整（values/offsets/elementIds/bases/types）。' }
  }
  const count = elementIds.length
  if (offsets.length !== count + 1 || bases.length !== count || types.length !== count) {
    return { tuple: null, error: '端力表长度不自洽（offsets/bases/types 与 elementIds 对不上）。' }
  }
  if (tableIndex !== undefined) {
    if (tableIndex.error !== null) return { tuple: null, error: tableIndex.error }
    const indexed = tableIndex.index?.get(elementId)
    if (indexed === undefined) {
      return { tuple: null, error: `端力表里没有单元 #${String(elementId)}。` }
    }
    return tupleAt(localEndForces, indexed, elementId)
  }
  let index = -1
  for (let position = 0; position < count; position += 1) {
    if (elementIds[position] === elementId) {
      index = position
      break
    }
  }
  if (index < 0) return { tuple: null, error: `端力表里没有单元 #${String(elementId)}。` }
  return tupleAt(localEndForces, index, elementId)
}

/**
 * 把已定位的一段读成 12 元组。
 *
 * 口径/长度校验与线性扫走**同一条路径**：索引只负责定位段下标，判定仍在这里，
 * 两条入口不会各有一套"什么算可用的端力"。
 */
function tupleAt(localEndForces, index, elementId) {
  const values = localEndForces.values
  const offsets = localEndForces.offsets
  const bases = localEndForces.bases
  const types = localEndForces.types
  if (bases[index] !== 'local' || types[index] !== 'frame3d') {
    return {
      tuple: null,
      error: `单元 #${String(elementId)} 的端力口径是 ${String(bases[index])}/${String(types[index])}，不是局部 frame3d 12 元组。`,
    }
  }
  const start = offsets[index]
  const end = offsets[index + 1]
  if (!Number.isInteger(start) || !Number.isInteger(end) || end - start !== 12) {
    return { tuple: null, error: `单元 #${String(elementId)} 的端力段长度不是 12。` }
  }
  const tuple = []
  for (let cursor = start; cursor < end; cursor += 1) {
    tuple.push(values[cursor])
  }
  return { tuple, error: null }
}

/**
 * 端力 → 截面内力（符号约定抄 `bio-struct-analysis/src/stress.ts`，见 ADR-0021）：
 *
 *  - i 端：`N = −local[0]`、`Vy = local[1]`、`Vz = local[2]`、`T = −local[3]`、
 *    `My = −local[4]`、`Mz = −local[5]`
 *  - j 端：`N = +local[6]`、`Vy = −local[7]`、`Vz = −local[8]`、`T = +local[9]`、
 *    `My = +local[10]`、`Mz = +local[11]`
 *
 * ⚠️ 端力是"节点作用在单元上的力"，直接拿 `local[4]/[5]` 当弯矩会让受拉/受压
 * 纤维整体对调（数值看着正常、结论相反）。扭矩同理：ADR-0021 规定
 * `−local[3] = +local[9]`，**i 端取反、j 端保持正号**——两端因此得到同一个
 * 截面扭矩；若按同一符号取，同一根构件的扭矩图会从 +T 斜到 −T（假分布）。
 *
 * @param {number[]} tuple 12 元组
 * @returns {{i:Record<string,number>, j:Record<string,number>}|null}
 */
export function sectionForcesFromTuple(tuple) {
  if (!Array.isArray(tuple) || tuple.length !== 12) return null
  if (!tuple.every((value) => typeof value === 'number' && Number.isFinite(value))) return null
  return {
    i: { N: -tuple[0], Vy: tuple[1], Vz: tuple[2], T: -tuple[3], My: -tuple[4], Mz: -tuple[5] },
    j: { N: tuple[6], Vy: -tuple[7], Vz: -tuple[8], T: tuple[9], My: tuple[10], Mz: tuple[11] },
  }
}

/**
 * 内力视图 → 端力分量 / 绘制平面 / 符号（**唯一口径**）。
 *
 * ## 为什么按分量拆开（用户裁决：方案 C）
 *
 * 旧实现 `momentViewFor` 按"绝对值大的分量"择一：梁只出 My、柱只出 Mz，
 * 用户没法指定看哪个分量。现在弯矩、剪力各按分量拆成独立视图，每个视图
 * **固定一个分量**，视口、设置与 Ribbon 都从这里取值，不再各写一套。
 *
 * ## 平面与符号
 *
 * `axis` 是 `memberBasis()` 的键（`width` = 局部 y，`height` = 局部 z）：
 *
 *  - `momentY`：`My > 0` → `z > 0` 侧受拉（`σ = N/A + My·z/Iy − Mz·y/Iz`），
 *    沿 **+height** 画，符号 +1；
 *  - `momentZ`：`Mz > 0` → `y < 0` 侧受拉，沿 **−width** 画，符号 **−1**
 *    （旧实现沿 +y 画 Mz，等于画在受压侧，柱的弯矩图左右镜像）；
 *  - 剪力 / 轴力 / 扭矩不套受拉侧约定：工程上剪力图只讲正负，轴力拉为正，
 *    扭矩按右手绕 +x 为正。
 *
 * `sign` 在采样时乘进 `value`，所以偏移方向与正/负两色同时跟着符号走。
 * `note` 是底部说明里的分类（受拉侧 / 按分量正负 / 拉为正 / 仅分布）。
 */
export const RESULT_FORCE_VIEWS = Object.freeze({
  momentY: { component: 'My', axis: 'height', sign: 1, label: '弯矩 M_y', note: '受拉侧' },
  momentZ: { component: 'Mz', axis: 'width', sign: -1, label: '弯矩 M_z', note: '受拉侧' },
  shearY: { component: 'Vy', axis: 'width', sign: 1, label: '剪力 V_y', note: '按分量正负' },
  shearZ: { component: 'Vz', axis: 'height', sign: 1, label: '剪力 V_z', note: '按分量正负' },
  axial: { component: 'N', axis: 'width', sign: 1, label: '轴力 N', note: '拉为正' },
  torsion: {
    component: 'T',
    axis: 'height',
    sign: 1,
    label: '扭矩 T',
    note: '仅表示正负与分布，不表示受扭侧',
  },
})

/**
 * 结果视图的完整枚举（顺序即 Ribbon / 设置里的顺序）。
 *
 * `none` = **原始模型**（只显示未变形的结构本身，不叠加任何结果图元），对应
 * SAP2000 的 Display → Show Undeformed Shape。它是用户可主动选择的正式视图，
 * 不是"暂无结果"的别名：求解之后可以完全不看结果，所以放在首位。
 *
 * `deformation` / `stress` / `mode` 不是内力图，但同属"结果视图"；store 的
 * 白名单、设置下拉、Ribbon 按钮与视口图例都从这一份清单派生，避免四处各写
 * 一份漂移。`mode` 是**模态振型**（第 k 阶）：作为视图它总可以被选中，是否有
 * 图取决于 `modal.modes`——数据缺失时视口显式提示，不靠禁用视图来隐藏。
 */
export const RESULT_VIEWS = Object.freeze([
  'none',
  'deformation',
  'momentY',
  'momentZ',
  'shearY',
  'shearZ',
  'axial',
  'torsion',
  'stress',
  // 框架应力（P148）：按**框架单元截面**的应力分量着色，与旧的 `stress`
  // （构件利用率，目前没有生产方）是两个视图，不能互相冒充。
  'frameStress',
  'mode',
])

/**
 * 是否是内力视图（`RESULT_FORCE_VIEWS` 的自有键）。
 *
 * 用 `Object.hasOwn` 而不是 `view in table`：后者会把 `toString` 之类原型
 * 属性当成合法视图，拿到一个函数再读 `.component` 就炸了。
 *
 * @param {unknown} view
 * @returns {boolean}
 */
export function isForceView(view) {
  return typeof view === 'string' && Object.hasOwn(RESULT_FORCE_VIEWS, view)
}

/**
 * 该视图是否**允许有结果叠加图元**（变形线 / 内力图 / 应力云图）。
 *
 * `none`（原始模型）没有任何结果图层：切过去时视口要清空结果组、色标数据与
 * 结果说明行。抽成纯函数（而非在视口里写 `=== 'none'`）是为了让这条判定不依赖
 * three.js / DOM 就能单测——视口模块 import 了 three，Node 测试根本加载不了。
 *
 * 未知视图返回 `false`：store 的白名单已拒绝非法值，这里只兜底"不认识就不画"。
 *
 * @param {unknown} view
 * @returns {boolean}
 */
export function hasResultOverlay(view) {
  if (view === 'none') return false
  return typeof view === 'string' && RESULT_VIEWS.includes(view)
}

/**
 * 采样值 → 绘制侧：乘视图符号；畸形桩号保持非有限值，交给下游跳过。
 *
 * @param {readonly {s:number, value:number}[]|null} stations
 * @param {number} sign
 * @returns {{s:number, value:number}[]}
 */
export function signedStations(stations, sign) {
  if (!Array.isArray(stations)) return []
  return stations.map((station) => ({
    s: station?.s,
    value: station?.value * sign,
  }))
}

/**
 * `memberForces`（显式采样表）的一次性索引：构件 id → 该视图的采样条目。
 *
 * 视口逐构件画内力图时，原实现每根构件 `memberForces.find(...)`；9800 根构件
 * 就是 9800 × 9800 次比较。索引把这一次扫描挪到循环外，并且**语义与 find 逐条
 * 等价**：
 *
 *  - 同一个构件有多条时取数组里**第一条**满足条件的（find 到即停）；
 *  - `component` 缺省（老数据）或等于当前视图分量的条目才算数——其它分量的条目
 *    在索引阶段就被排除，不会把 M_z 的图串成 M_y；
 *  - `stations` 不是数组的条目本来就画不出来，同样在索引阶段排除。
 *
 * @param {readonly unknown[]} memberForces `CaseResult.memberForces`
 * @param {string} component 当前视图分量（`RESULT_FORCE_VIEWS[view].component`）
 * @returns {Map<number, object>}
 */
export function buildMemberForceIndex(memberForces, component) {
  const index = new Map()
  if (!Array.isArray(memberForces)) return index
  for (const item of memberForces) {
    if (item === null || typeof item !== 'object') continue
    if (!Array.isArray(item.stations)) continue
    if (item.component !== undefined && item.component !== component) continue
    if (!index.has(item.memberId)) index.set(item.memberId, item)
  }
  return index
}

/**
 * 指定内力视图的采样（分量 / 平面 / 符号由 {@link RESULT_FORCE_VIEWS} 决定）。
 *
 * 取代旧 `momentViewFor` 的"控制分量择一"：用户点「弯矩 M_y」就只取 My，
 * 点「弯矩 M_z」就只取 Mz——不再替用户挑一个"大的"。
 *
 * @param {object|null} localEndForces
 * @param {number} elementId
 * @param {string} view `RESULT_FORCE_VIEWS` 的键
 * @param {number} [samples]
 * @param {{index: Map<number, number>|null, error: string|null}} [tableIndex]
 *   可选的一次性端力索引（逐构件画图时传，避免 9800 次线性扫）
 * @returns {{
 *   component: string|null,
 *   axis: 'width'|'height'|null,
 *   sign: 1|-1|0,
 *   stations: {s:number, value:number}[]|null,
 *   maxAbs: number,
 *   error: string|null,
 * }}
 */
export function forceViewFor(localEndForces, elementId, view, samples = 10, tableIndex) {
  if (!isForceView(view)) {
    return {
      component: null,
      axis: null,
      sign: 0,
      stations: null,
      maxAbs: 0,
      error: `未知内力视图 ${String(view)}（可用：${Object.keys(RESULT_FORCE_VIEWS).join(' / ')}）。`,
    }
  }
  const spec = RESULT_FORCE_VIEWS[view]
  const sampled = internalForceSamples(localEndForces, elementId, spec.component, samples, tableIndex)
  if (sampled.stations === null) {
    return {
      component: spec.component,
      axis: spec.axis,
      sign: spec.sign,
      stations: null,
      maxAbs: 0,
      error: sampled.error,
    }
  }
  return {
    component: spec.component,
    axis: spec.axis,
    sign: spec.sign,
    stations: signedStations(sampled.stations, spec.sign),
    maxAbs: sampled.maxAbs,
    error: null,
  }
}

/**
 * 端力 → 沿构件的内力采样（11 个桩号）。
 *
 * 这是**后处理**：只适用于"构件上没有跨间荷载"的 frame3d 单元——此时剪力/轴力
 * 恒定、弯矩沿杆长线性变化。构件上有线荷载/面荷载时分布是二次/三次的，
 * 视口会跳过该构件并说明原因，而不是画一条错的直线。
 *
 * @param {object|null} localEndForces `CaseResult.localEndForces`
 * @param {number} elementId 派生后的单元 id（`geometry.members[].elementId`）
 * @param {'N'|'Vy'|'Vz'|'T'|'My'|'Mz'} component 键名与 {@link sectionForcesFromTuple} 一致
 * @param {number} [samples] 分段数（缺省 10 → 11 个桩号）
 * @param {{index: Map<number, number>|null, error: string|null}} [tableIndex]
 *   可选的一次性端力索引（{@link buildEndForceIndex}）
 * @returns {{stations:{s:number, value:number}[], error:null, maxAbs:number}|{stations:null, error:string, maxAbs:number}}
 */
export function internalForceSamples(localEndForces, elementId, component, samples = 10, tableIndex) {
  const resolved = localElementEndForces(localEndForces, elementId, tableIndex)
  if (resolved.tuple === null) return { stations: null, error: resolved.error, maxAbs: 0 }
  const forces = sectionForcesFromTuple(resolved.tuple)
  if (forces === null) return { stations: null, error: '端力元组不是 12 个有限数。', maxAbs: 0 }
  const start = forces.i[component]
  const end = forces.j[component]
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { stations: null, error: `端力里没有分量 ${component}。`, maxAbs: 0 }
  }
  const count = Number.isFinite(samples) ? Math.max(1, Math.floor(samples)) : 10
  const stations = []
  let maxAbs = 0
  for (let index = 0; index <= count; index += 1) {
    const s = index / count
    const value = start + (end - start) * s
    stations.push({ s, value })
    maxAbs = Math.max(maxAbs, Math.abs(value))
  }
  return { stations, error: null, maxAbs }
}

/**
 * 线性内力图桩号 → 只保留**外形等价**的最少桩号。
 *
 * 为什么需要：内力图对每根构件默认采 11 个桩号（10 个四边形、20 个三角形）。
 * 但 frame3d 在无跨间荷载时的内力沿杆长**线性变化**，11 个桩号落在同一条直线
 * 上——10 段折线画出来与 1 段完全重合，只是三角形数多 10 倍。9800 根构件
 * 在无 GPU 的验收浏览器里，这 196k 个三角形的光栅化/三角形装配就是切换视图
 * 十几秒长任务的主体。
 *
 * 规则（与 `internalForceFlag` 的绘制口径逐点等价）：
 *  - 先验证桩号确实共线（用相对容差；不共线 → **原样返回**，给未来带跨间
 *    荷载的非线性分布留正确退路，不猜）；
 *  - 颜色只看内力符号（`flagColor` 正/负两色，0 算正），所以同号段可以压成
 *    两个端点；
 *  - 若中间发生符号翻转，保留**翻转前后的两个原桩号**：三角带在该段仍是
 *    原来的颜色渐变，翻转位置与逐点绘制一致（不在解析零点另造顶点）。
 *
 * @param {readonly {s:number, value:number}[]|null|undefined} stations
 * @returns {{s:number, value:number}[]}
 */
export function compressLinearStations(stations) {
  if (!Array.isArray(stations) || stations.length <= 2) return Array.isArray(stations) ? stations : []
  const valid = []
  for (const station of stations) {
    if (station === null || typeof station !== 'object') continue
    if (!Number.isFinite(station.s) || !Number.isFinite(station.value)) continue
    valid.push({ s: station.s, value: station.value })
  }
  if (valid.length <= 2) return valid

  const first = valid[0]
  const last = valid[valid.length - 1]
  const span = last.s - first.s
  if (!(span > 0)) return valid
  let maxAbs = 0
  for (const station of valid) maxAbs = Math.max(maxAbs, Math.abs(station.value))
  const tolerance = Math.max(1e-12, maxAbs * 1e-9)
  for (const station of valid) {
    const expected = first.value + ((last.value - first.value) * (station.s - first.s)) / span
    if (Math.abs(station.value - expected) > tolerance) return valid
  }

  // flagColor 的符号：value >= 0 为“正”。沿途最多翻转一次（线性函数）。
  let previousSign = first.value >= 0 ? 1 : -1
  let flipAt = -1
  for (let index = 1; index < valid.length; index += 1) {
    const sign = valid[index].value >= 0 ? 1 : -1
    if (sign !== previousSign) {
      flipAt = index - 1
      break
    }
    previousSign = sign
  }
  if (flipAt < 0) return [first, last]
  const kept = [first, valid[flipAt], valid[flipAt + 1], last]
  const unique = []
  for (const station of kept) {
    if (unique.length === 0 || unique[unique.length - 1].s !== station.s) unique.push(station)
  }
  return unique
}
