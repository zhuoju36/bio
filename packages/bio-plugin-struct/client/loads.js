/**
 * 荷载/内力图的**展开与显示层后处理**。
 *
 * 两条语义分开（需求 5 起）：
 *  - 画布上的**荷载箭头**按**样式**取数，见 `load-patterns.js`（不展开工况、
 *    不乘引用系数）；
 *  - 本文件的 `expandCaseLoads` 保留给**结果层**：内力图的跨间线荷载、
 *    自重系数仍按当前结果工况/组合展开（那里工况系数有物理意义）。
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
import { t } from './i18n.js'
import { dot, isVec3, normalize, norm, sectionSize, sub } from './geometry.js'
import { memberReferenceMaterialId } from './section-v8.js'
import { jointPointOf, memberEndPointsOf } from './joints.js'
import {
  toDisplayForce,
  toDisplayLineLoad,
  toDisplayMoment,
  toDisplaySurfaceLoad,
} from './units.js'

/**
 * 全局方向名 → 单位向量（方向名来自 `LOAD_DIRECTIONS`）。
 *
 * `gravity` = **世界重力方向** `(0, 0, −1)`（q > 0 向下），与 `global-Z`
 * `(0, 0, 1)` 不同：后者沿 +Z 正向，向下要写负 q；前者方向本身携带符号。
 */
const GLOBAL_DIRECTIONS = {
  'global-X': [1, 0, 0],
  'global-Y': [0, 1, 0],
  'global-Z': [0, 0, 1],
  gravity: [0, 0, -1],
}

const MEMBER_LOCAL = { 'local-u': 'axis', 'local-v': 'height', 'local-w': 'width' }
const PLATE_LOCAL = { 'local-u': 'u', 'local-v': 'v', 'local-w': 'w' }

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
 * `basis` 是 {@link memberBasis} 的结果（`axis/height/width` 即内核的
 * 局部 u/v/w）。方向名不认识时返回 `null`：视口据此跳过并报告，
 * 不按某个默认方向猜——猜错方向比不画更危险。
 *
 * @param {string} direction
 * @param {{axis:number[], width:number[], height:number[]}} basis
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
 * 荷载方向 → 板/墙局部（`u/v/w`）或全局单位向量。
 *
 * @param {string} direction
 * @param {{u:number[], v:number[], w:number[]}} axes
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
 * 把一条工况里的**线荷载**投影到某根构件的局部轴（i 端起算的梯形分布）。
 *
 * 返回的两端集度 `q1`（i 端）/ `q2`（j 端）单位 N/m，正号 = 局部正方向，
 * 已经乘过工况/组合的 `factor`。这是内力图解析采样的输入，也是
 * "跨间有荷载就不能再线性插值"的唯一判定来源。
 *
 * ## 方向投影
 *
 *  - `local-u/v/w`：直接落到对应局部轴（`axis/height/width`）；
 *  - `global-X/Y/Z`：用构件局部基投影 `q·axis`、`q·height`、`q·width`
 *    （即 `memberBasis` 给出的局部 u/v/w）。
 *
 * 多条目**求和**；`factor` 乘进强度。方向名不认识 / 缺强度 / 坏 `q2` 都返回
 * 可读 `warning` 并跳过该条——**不把方向当 0**：静默当 0 会把一根实际受荷的
 * 构件画成"内力为零"，比不画危险得多。
 *
 * @param {readonly {load:object, factor:number}[]} entries `expandCaseLoads().entries`
 * @param {number} memberId 文档构件 id（`load.member`）
 * @param {{axis:number[], width:number[], height:number[], length:number}} basis
 * @param {number} length 构件长度（米）
 * @returns {{
 *   u:{q1:number,q2:number}, v:{q1:number,q2:number}, w:{q1:number,q2:number},
 *   warnings:string[]
 * }}
 */
export function memberLineLoads(entries, memberId, basis, length) {
  const distributed = {
    u: { q1: 0, q2: 0 },
    v: { q1: 0, q2: 0 },
    w: { q1: 0, q2: 0 },
  }
  const warnings = []
  if (!Number.isFinite(memberId)) {
    warnings.push(t('struct.auto.5ff423f021'))
    return { ...distributed, warnings }
  }
  const validBasis =
    basis !== null &&
    typeof basis === 'object' &&
    isVec3(basis.axis) &&
    isVec3(basis.width) &&
    isVec3(basis.height)
  if (!validBasis) {
    warnings.push(t('struct.auto.b16d31ddb2', { p0: String(memberId) }))
    return { ...distributed, warnings }
  }
  if (!(typeof length === 'number' && Number.isFinite(length) && length > 0)) {
    warnings.push(t('struct.auto.cb26a0ace3', { p0: String(memberId), p1: String(length) }))
    return { ...distributed, warnings }
  }

  for (const entry of asArray(entries)) {
    const load = entry?.load
    if (load === null || typeof load !== 'object' || load.kind !== 'line') continue
    if (load.member !== memberId) continue
    const q1 = load.q
    if (!(typeof q1 === 'number' && Number.isFinite(q1))) {
      warnings.push(t('struct.auto.5ada3187c3', { p0: String(memberId), p1: String(q1) }))
      continue
    }
    let q2 = q1
    if (load.q2 !== undefined) {
      if (!(typeof load.q2 === 'number' && Number.isFinite(load.q2))) {
        warnings.push(t('struct.auto.9d4ce603a7', { p0: String(memberId), p1: String(load.q2) }))
        continue
      }
      q2 = load.q2
    }
    const direction = memberDirectionVector(load.direction, basis)
    if (direction === null) {
      warnings.push(
        t('struct.auto.9de0cf93a3', { p0: String(memberId), p1: String(load.direction) }),
      )
      continue
    }
    const factor = finiteFactor(entry.factor)
    const components = {
      u: dot(direction, basis.axis),
      v: dot(direction, basis.height),
      w: dot(direction, basis.width),
    }
    // `gravity` 在竖杆 / 斜杆上的**轴向分量**在派生层被折算成等效端节点力
    // （内核 frame3d 没有轴向分布荷载入口，见 IR `equivalentLoads`）。求解器
    // 的端力里没有"沿杆长连续分布的轴向固定端力"这部分，所以这里也**不能**
    // 把 axial 当成跨间分布荷载喂给内力图采样：否则解析闭合条件对不上、整张
    // 图会被拒绝。显式给一条 warning，说明图只反映等效端力；位移 / 反力仍
    // 计入总荷载。
    const gravityAxial = load.direction === 'gravity' && components.u !== 0
    if (gravityAxial) {
      warnings.push(
        t('struct.auto.76e50946e0', { p0: String(memberId) }) +
          t('struct.auto.bc8621a62f'),
      )
    }
    for (const axis of ['u', 'v', 'w']) {
      if (axis === 'u' && gravityAxial) continue
      distributed[axis].q1 += q1 * factor * components[axis]
      distributed[axis].q2 += q2 * factor * components[axis]
    }
  }
  return { ...distributed, warnings }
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
 * ## 两种文档形状都要读
 *
 * 当前 schema（v4+，`document.ts` 的 `CaseLoadRef` / `DocumentLoadCombination`）
 * 按**名字**引用：`loadCase.loads[{ pattern, factor }]`、
 * `combination.factors{ 工况名: 系数 }`。v3 的客户端测试夹具仍按**数字 id**：
 * `loadCase.patterns[{ patternId, factor }]`、`factors[{ caseId, factor }]`。
 *
 * 这里同时接受两者：schema 迁移只改了文档，这个纯函数是**显示层**，不能因为
 * 文档升级就把荷载箭头整批静默清零——`patterns` 为空时展开结果是空数组、
 * `error` 仍是 null，界面会显示"没有荷载"而不是"读不懂"。
 * 有 `loads` 时以它为准（当前 schema 的字段），两者同时出现属于坏文档，
 * 不叠加成双份荷载。
 *
 * @param {object|null} document 文档快照（`/api/struct/state` 的 `document`）
 * @param {string|null} caseName 当前工况或组合名
 * @returns {{
 *   kind:'case'|'combination'|null,
 *   entries: {load:object, factor:number, patternId:number|null, patternName:string}[],
 *   selfWeightMultiplier:number,
 *   error:string|null,
 *   code:'document-missing'|'no-selection'|'missing-selection'|null
 * }}
 */
export function expandCaseLoads(document, caseName) {
  // `code` 把"没选工况"与"选中的工况已不在文档里"分开。视口对前者用中性
  // 提示，对后者才需要用户重选；只靠 error 文本时，两种状态都长得像
  // "当前结果缺引用"，AI 只加了一个荷载样式也会被误报成结果坏了。
  const empty = {
    kind: null,
    entries: [],
    selfWeightMultiplier: 0,
    error: null,
    code: null,
  }
  if (document === null || typeof document !== 'object') {
    return {
      ...empty,
      error: t('struct.auto.ba4610400b'),
      code: 'document-missing',
    }
  }
  if (typeof caseName !== 'string' || caseName.length === 0) {
    return { ...empty, error: t('struct.auto.857f61b8e2'), code: 'no-selection' }
  }

  const patterns = asArray(document.patterns)
  const cases = asArray(document.loadCases)
  const combinations = asArray(document.loadCombinations)
  const entries = []
  let selfWeightMultiplier = 0
  const problems = []

  // 样式索引：当前 schema 按名字引用、v3 夹具按 id 引用。只建一次，
  // 循环里 O(1) 查表（与 `buildMemberForceIndex` 同一取舍）。
  const patternById = new Map()
  const patternByName = new Map()
  for (const pattern of patterns) {
    if (pattern === null || typeof pattern !== 'object') continue
    if (Number.isFinite(pattern.id) && !patternById.has(pattern.id)) patternById.set(pattern.id, pattern)
    if (typeof pattern.name === 'string' && !patternByName.has(pattern.name)) {
      patternByName.set(pattern.name, pattern)
    }
  }

  /**
   * 工况引用的样式列表（统一成 `{ pattern, reference, describe }`）。
   *
   * 优先 `loads`（当前 schema）；没有时才读 v3 的 `patterns`。坏条目返回
   * `null` 由调用方跳过，与原来的 `continue` 等价。
   */
  const patternRefsOf = (loadCase) => {
    if (Array.isArray(loadCase?.loads)) {
      return loadCase.loads.map((reference) => {
        if (reference === null || typeof reference !== 'object') return null
        const name = typeof reference.pattern === 'string' ? reference.pattern : ''
        return { pattern: patternByName.get(name), reference, describe: t('struct.auto.e15ffdb984', { p0: name }) }
      })
    }
    return asArray(loadCase?.patterns).map((reference) => {
      if (reference === null || typeof reference !== 'object') return null
      return {
        pattern: patternById.get(reference.patternId),
        reference,
        describe: t('struct.auto.a39ea96855', { p0: String(reference.patternId) }),
      }
    })
  }

  /** 展开一条工况：`outerFactor` 是组合给它的系数（直接选工况时为 1）。 */
  const expandCase = (loadCase, outerFactor) => {
    for (const resolved of patternRefsOf(loadCase)) {
      if (resolved === null) continue
      const factor = finiteFactor(resolved.reference.factor) * outerFactor
      const pattern = resolved.pattern
      if (pattern === undefined) {
        problems.push(t('struct.auto.da98abc605', { p0: String(loadCase?.name ?? '?'), p1: resolved.describe }))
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
      code: null,
    }
  }

  const combination = combinations.find(
    (item) => item !== null && typeof item === 'object' && item.name === caseName,
  )
  if (combination !== undefined) {
    const factors = combination.factors
    if (Array.isArray(factors)) {
      // v3 夹具：`[{ caseId, factor }]`。
      for (const factorEntry of factors) {
        if (factorEntry === null || typeof factorEntry !== 'object') continue
        const loadCase = cases.find(
          (item) => item !== null && typeof item === 'object' && item.id === factorEntry.caseId,
        )
        if (loadCase === undefined) {
          problems.push(t('struct.auto.f651c7c8eb', { p0: caseName, p1: String(factorEntry.caseId) }))
          continue
        }
        expandCase(loadCase, finiteFactor(factorEntry.factor))
      }
    } else if (factors !== null && typeof factors === 'object') {
      // 当前 schema：`{ 工况名: 系数 }`。
      for (const [caseKey, rawFactor] of Object.entries(factors)) {
        const loadCase = cases.find(
          (item) => item !== null && typeof item === 'object' && item.name === caseKey,
        )
        if (loadCase === undefined) {
          problems.push(t('struct.auto.420ed449c8', { p0: caseName, p1: caseKey }))
          continue
        }
        expandCase(loadCase, finiteFactor(rawFactor))
      }
    }
    return {
      kind: 'combination',
      entries,
      selfWeightMultiplier,
      error: problems.length === 0 ? null : problems.join('；'),
      code: null,
    }
  }

  const available = [...cases, ...combinations]
    .map((item) => (typeof item?.name === 'string' ? item.name : ''))
    .filter((name) => name.length > 0)
  // 名字恰好是一个**荷载样式**时，用户/AI 很可能刚建了样式却还没建工况：
  // 这不是"当前结果缺引用"，也不是文档坏了。明确指出下一步（建工况）而不是
  // 让人以为要重新求解。
  const patternMatched =
    typeof patternByName.get === 'function' && patternByName.has(caseName)
  return {
    ...empty,
    code: 'missing-selection',
    error:
      (patternMatched
        ? t('struct.auto.36db8682e1', { p0: caseName }) +
          t('struct.auto.6089f0dc96')
        : t('struct.auto.120115fb4b', { p0: caseName })) +
      (available.length > 0 ? t('struct.auto.dacba3b9e8', { p0: available.join(' / ') }) : ''),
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
 * 结点荷载的力向量：分量形式读 `components`，重力形式取 `(0, 0, −q)`。
 *
 * 与派生层共用同一个 `GRAVITY_VECTOR` 约定（`(0,0,−1)`，q > 0 向下）：
 * 显示层若自己写一份符号，就会出现"结果向下、箭头向上"这类只有肉眼能发现的
 * 错误。重力形式没有力矩。
 *
 * @param {object} load 文档层 `NodalLoad`
 * @returns {{force:number[], moment:number[], magnitude:number}}
 */
export function nodalLoadForceVector(load) {
  if (load !== null && typeof load === 'object' && load.direction === 'gravity') {
    const q = typeof load.q === 'number' && Number.isFinite(load.q) ? load.q : 0
    const force = [0, 0, -q]
    return { force, moment: [0, 0, 0], magnitude: Math.abs(q) }
  }
  return nodalForceVector(load?.components)
}

/**
 * 结点荷载的锚点：v7 直接是 `load.joint`（持久 id）→ joint 坐标。
 *
 * @param {{joint?:number, member?:number, end?:'i'|'j'}} load
 * @param {object | null | undefined} document v7 文档（`joints` / `members`）
 * @returns {number[]|null}
 */
export function resolveNodalPoint(load, document) {
  if (load === null || typeof load !== 'object') return null
  const joint = Number(load.joint)
  if (Number.isInteger(joint) && joint > 0) {
    const point = jointPointOf(document, joint)
    return point === undefined ? null : point
  }
  return null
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
  // 单位换算**只**走 `units.js`（当前 SAP2000 式单位系统组合）：
  // 标签的数值与单位必须与结果表 / 色标同源，不能在这里按"≥1000 换 kN"再写一套。
  switch (unit) {
    case 'N':
      return toDisplayForce(value)
    case 'N·m':
      return toDisplayMoment(value)
    case 'N/m':
      return toDisplayLineLoad(value)
    case 'N/m²':
      return toDisplaySurfaceLoad(value)
    default:
      return '—'
  }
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
    const { force, moment, magnitude } = nodalLoadForceVector(load)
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
      nodal = Math.max(nodal, nodalLoadForceVector(load).magnitude * factor)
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
  return selfWeightEntriesForMultiplier(
    document,
    expanded.selfWeightMultiplier,
    members,
    expanded.error,
  )
}

/**
 * 已有一个自重系数时的自重箭头数据（荷载显示改为按样式展开后用这个入口）。
 *
 * 需求 5 起荷载层不再展开工况，自重系数直接来自所选样式之和；这里只复用
 * 「面积 × 长度 × 密度」的换算，避免视口再写一份自重算法。系数 ≤ 0 时返回
 * 空列表（与原 `selfWeightEntries` 的行为一致）。
 *
 * @param {object|null} document
 * @param {number} multiplier 自重系数（已按样式求和；0 = 不画）
 * @param {readonly object[]} members 文档构件
 * @param {string|null} [error] 展开阶段的错误原文（透传给调用方显示）
 * @returns {{multiplier:number, entries:{memberId:number, weight:number, densityKnown:boolean}[], error:string|null}}
 */
export function selfWeightEntriesForMultiplier(document, multiplier, members, error = null) {
  const effective =
    typeof multiplier === 'number' && Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 0
  if (!(effective > 0)) {
    return { multiplier: effective, entries: [], error }
  }
  // 自重只对框架构件（面积 × 长度）；截面来自 frameSections（ADR-0045）。
  const sections = asArray(document?.frameSections)
  const materials = asArray(document?.materials)
  const entries = []
  for (const member of asArray(members)) {
    if (member === null || typeof member !== 'object') continue
    if (member.kind === 'surface' || member.kind === 'solid' || member.kind === 'link') continue
    // v7：构件长度由 `member.joints` 的首末 joint 给出（文档不再有 points）。
    const ends = memberEndPointsOf(document, member)
    if (ends === undefined) continue
    const length = norm(sub(ends.j, ends.i))
    if (!(length > 1e-9)) continue
    const size = sectionSize(member, sections)
    const area = size.b * size.h
    // v8：构件没有 materialId；从截面 parts 取参考材料。v7 夹具仍带
    // materialId，保留那条路径（同一份函数同时服务两代快照）。
    const materialId = member.materialId ?? memberReferenceMaterialId(document, member)
    const material = materials.find(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        String(item.id) === String(materialId),
    )
    const density =
      typeof material?.elastic?.density === 'number' && Number.isFinite(material.elastic.density) && material.elastic.density > 0
        ? material.elastic.density
        : typeof material?.density === 'number' && Number.isFinite(material.density) && material.density > 0
          ? material.density
          : undefined
    const weight = area * length * (density ?? 1) * effective
    entries.push({ memberId: member.id, weight, densityKnown: density !== undefined })
  }
  return { multiplier: effective, entries, error }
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
    return { index: null, error: t('struct.auto.0212b2d2f5') }
  }
  const values = localEndForces.values
  const offsets = localEndForces.offsets
  const elementIds = localEndForces.elementIds
  const bases = localEndForces.bases
  const types = localEndForces.types
  if (!values || !offsets || !elementIds || !bases || !types) {
    return { index: null, error: t('struct.auto.6d8e799cdb') }
  }
  const count = elementIds.length
  if (offsets.length !== count + 1 || bases.length !== count || types.length !== count) {
    return { index: null, error: t('struct.auto.a86afb3a7d') }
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
    return { tuple: null, error: t('struct.auto.0212b2d2f5') }
  }
  const values = localEndForces.values
  const offsets = localEndForces.offsets
  const elementIds = localEndForces.elementIds
  const bases = localEndForces.bases
  const types = localEndForces.types
  if (!values || !offsets || !elementIds || !bases || !types) {
    return { tuple: null, error: t('struct.auto.6d8e799cdb') }
  }
  const count = elementIds.length
  if (offsets.length !== count + 1 || bases.length !== count || types.length !== count) {
    return { tuple: null, error: t('struct.auto.a86afb3a7d') }
  }
  if (tableIndex !== undefined) {
    if (tableIndex.error !== null) return { tuple: null, error: tableIndex.error }
    const indexed = tableIndex.index?.get(elementId)
    if (indexed === undefined) {
      return { tuple: null, error: t('struct.auto.5a6d7ba7f2', { p0: String(elementId) }) }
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
  if (index < 0) return { tuple: null, error: t('struct.auto.5a6d7ba7f2', { p0: String(elementId) }) }
  return tupleAt(localEndForces, index, elementId)
}

/**
 * 把已定位的一段读成 12 元组。
 *
 * 口径/长度校验与线性扫走**同一条路径**：索引只负责定位段下标，判定仍在这里，
 * 两条入口不会各有一套"什么算可用的端力"。
 */
/** 可按局部 12 元组解释的框架单元类型（线性 / 塑性铰 / 共旋梁柱）。 */
export const FRAME3D_LOCAL_ELEMENT_TYPES = new Set([
  'frame3d',
  'frame3d-plastic',
  'frame3d-corotational',
])

/** 单元类型是否采用 frame3d 局部 12 元组端力 / 端位移口径。 */
export function isFrame3dLocalElementType(type) {
  return typeof type === 'string' && FRAME3D_LOCAL_ELEMENT_TYPES.has(type)
}

function tupleAt(localEndForces, index, elementId) {
  const values = localEndForces.values
  const offsets = localEndForces.offsets
  const bases = localEndForces.bases
  const types = localEndForces.types
  if (bases[index] !== 'local' || !isFrame3dLocalElementType(types[index])) {
    return {
      tuple: null,
      error: t('struct.auto.548c26c922', { p0: String(elementId), p1: String(bases[index]), p2: String(types[index]) }),
    }
  }
  const start = offsets[index]
  const end = offsets[index + 1]
  if (!Number.isInteger(start) || !Number.isInteger(end) || end - start !== 12) {
    return { tuple: null, error: t('struct.auto.06e6dec082', { p0: String(elementId) }) }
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
 *  - i 端：`N = −local[0]`、`Vv = local[1]`、`Vw = local[2]`、`T = −local[3]`、
 *    `Mv = −local[4]`、`Mw = −local[5]`
 *  - j 端：`N = +local[6]`、`Vv = −local[7]`、`Vw = −local[8]`、`T = +local[9]`、
 *    `Mv = +local[10]`、`Mw = +local[11]`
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
    i: { N: -tuple[0], Vv: tuple[1], Vw: tuple[2], T: -tuple[3], Mv: -tuple[4], Mw: -tuple[5] },
    j: { N: tuple[6], Vv: -tuple[7], Vw: -tuple[8], T: tuple[9], Mv: tuple[10], Mw: tuple[11] },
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
 * ## 平面与符号（SAP2000 `(u, v, w)` 体系，`u × v = w`）
 *
 * `axis` 是 `memberBasis()` 的键（`height` = 局部 `v`，`width` = 局部 `w`）：
 *
 *  - `momentV`：`Mv > 0` → `w > 0` 侧受拉（`σ = N/A + Mv·w/Iv − Mw·v/Iw`），
 *    沿 **+width** 画，符号 +1；
 *  - `momentW`：`Mw > 0` → `v < 0` 侧受拉，沿 **−height** 画，符号 **−1**；
 *  - 剪力 / 轴力 / 扭矩不套受拉侧约定：工程上剪力图只讲正负，轴力拉为正，
 *    扭矩按右手绕 +u 为正。
 *
 * `sign` 在采样时乘进 `value`，所以偏移方向与正/负两色同时跟着符号走。
 * `note` 是底部说明里的分类（受拉侧 / 按分量正负 / 拉为正 / 仅分布）。
 */
export const RESULT_FORCE_VIEWS = Object.freeze({
  momentV: {
    component: 'Mv', axis: 'width', sign: 1,
    get label() { return t('struct.result.momentV') },
    get note() { return t('struct.result.note.tension-side') },
  },
  momentW: {
    component: 'Mw', axis: 'height', sign: -1,
    get label() { return t('struct.result.momentW') },
    get note() { return t('struct.result.note.tension-side') },
  },
  shearV: {
    component: 'Vv', axis: 'height', sign: 1,
    get label() { return t('struct.result.shearV') },
    get note() { return t('struct.result.note.sign') },
  },
  shearW: {
    component: 'Vw', axis: 'width', sign: 1,
    get label() { return t('struct.result.shearW') },
    get note() { return t('struct.result.note.sign') },
  },
  axial: {
    component: 'N', axis: 'width', sign: 1,
    get label() { return t('struct.result.axial') },
    get note() { return t('struct.result.note.tension-positive') },
  },
  torsion: {
    component: 'T',
    axis: 'height',
    sign: 1,
    get label() { return t('struct.result.torsion') },
    get note() { return t('struct.result.note.torsion') },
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
  'momentV',
  'momentW',
  'shearV',
  'shearW',
  'axial',
  'torsion',
  'stress',
  // 框架应力（P148）：按**框架单元截面**的应力分量着色，与旧的 `stress`
  // （构件利用率，目前没有生产方）是两个视图，不能互相冒充。
  'frameStress',
  // 通用结果云图（P326）：由**其它专业插件**注册的 `resultColorProvider`
  // 提供"构件 id → 数值"，基础视口按位移/内力同一套色阶着色。基础包不知道
  // 提供者是谁（钢结构 D/C / 混凝土利用率…），禁用提供者后这一项自然没有
  // 可画的图；视图本身仍可选中，视口显示"未选择提供者/暂无结果"。
  'resultColor',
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
 * 取代旧 `momentViewFor` 的"控制分量择一"：用户点「弯矩 M_v」就只取 Mv，
 * 点「弯矩 M_w」就只取 Mw——不再替用户挑一个"大的"。
 *
 * @param {object|null} localEndForces
 * @param {number} elementId
 * @param {string} view `RESULT_FORCE_VIEWS` 的键
 * @param {number} [samples]
 * @param {{index: Map<number, number>|null, error: string|null}} [tableIndex]
 *   可选的一次性端力索引（逐构件画图时传，避免 9800 次线性扫）
 * @param {{distributed?: object|null, length?: number}} [options]
 *   有跨间线荷载时传 `{distributed, length}`（见 {@link memberLineLoads}）；
 *   缺省 = 原来的线性插值路径，逐位不变。
 * @returns {{
 *   component: string|null,
 *   axis: 'width'|'height'|null,
 *   sign: 1|-1|0,
 *   stations: {s:number, value:number}[]|null,
 *   maxAbs: number,
 *   error: string|null,
 *   strips: {stations:{s:number,value:number}[], sign:1|-1}[]|null,
 * }}
 */
export function forceViewFor(localEndForces, elementId, view, samples = 10, tableIndex, options) {
  if (!isForceView(view)) {
    return {
      component: null,
      axis: null,
      sign: 0,
      stations: null,
      maxAbs: 0,
      error: t('struct.auto.b2abe36712', { p0: String(view), p1: Object.keys(RESULT_FORCE_VIEWS).join(' / ') }),
      strips: null,
    }
  }
  const spec = RESULT_FORCE_VIEWS[view]
  const sampled = internalForceSamples(localEndForces, elementId, spec.component, samples, tableIndex, options)
  if (sampled.stations === null) {
    return {
      component: spec.component,
      axis: spec.axis,
      sign: spec.sign,
      stations: null,
      maxAbs: 0,
      error: sampled.error,
      strips: null,
    }
  }
  const stations = signedStations(sampled.stations, spec.sign)
  // `strips` 只对解析分布计算：线性路径由视口按需（弯矩跨零时）调用
  // `splitStationsAtZero`，避免给 9800 根无荷载构件每次多切一遍。
  const strips =
    options !== undefined && options !== null && options.distributed !== undefined && options.distributed !== null
      ? splitStationsAtZero(stations)
      : null
  return {
    component: spec.component,
    axis: spec.axis,
    sign: spec.sign,
    stations,
    maxAbs: sampled.maxAbs,
    error: null,
    strips,
  }
}

/* ───────────── 跨间线荷载：解析分布 + 端力闭包 ───────────── */

/** 解析采样支持的分量（与 {@link sectionForcesFromTuple} 的键一致）。 */
const ANALYTIC_COMPONENTS = ['N', 'Vv', 'Vw', 'T', 'Mv', 'Mw']

/**
 * 校验并复制一份局部分布荷载。
 *
 * 解析公式只认 `{u,v,w}` 三个局部轴、每个轴 `{q1,q2}`（N/m）。字段缺失 / NaN
 * 一律返回 `null`，调用方报"分布荷载数据不完整"——**不把缺字段当 0**。
 *
 * @returns {{u:{q1:number,q2:number}, v:{q1:number,q2:number}, w:{q1:number,q2:number}, length:number}|null}
 */
function readDistributed(distributed, length) {
  if (!(typeof length === 'number' && Number.isFinite(length) && length > 0)) return null
  if (distributed === null || typeof distributed !== 'object') return null
  const axes = {}
  for (const axis of ['u', 'v', 'w']) {
    const pair = distributed[axis]
    if (pair === null || typeof pair !== 'object') return null
    if (!(typeof pair.q1 === 'number' && Number.isFinite(pair.q1))) return null
    if (!(typeof pair.q2 === 'number' && Number.isFinite(pair.q2))) return null
    axes[axis] = { q1: pair.q1, q2: pair.q2 }
  }
  return { u: axes.u, v: axes.v, w: axes.w, length }
}

/**
 * 解析内力公式（局部轴、s 从 i 端起、L = 单元长度）：
 *
 * ```text
 * Qu(s) = qu1·s + (qu2−qu1)·s²/(2L)      N(s)  = N_i − Qu(s)
 * Qv(s) = qv1·s + (qv2−qv1)·s²/(2L)      Vv(s) = Vv_i + Qv(s)
 * Qw(s) = qw1·s + (qw2−qw1)·s²/(2L)      Vw(s) = Vw_i + Qw(s)
 * Mw(s) = Mw_i + Vv_i·s + qv1·s²/2 + (qv2−qv1)·s³/(6L)
 * Mv(s) = Mv_i − ( Vw_i·s + qw1·s²/2 + (qw2−qw1)·s³/(6L) )
 * T(s)  = T_i
 * ```
 *
 * 梯形 `q(s) = q1 + (q2 − q1)·s/L`：积分一次得剪力（二次），再积分得弯矩
 * （三次）；均布（`q1 === q2`）退化为剪力线性、弯矩二次。
 */
function analyticValue(component, forces, q, x) {
  const L = q.length
  switch (component) {
    case 'N':
      return forces.i.N - (q.u.q1 * x + ((q.u.q2 - q.u.q1) * x * x) / (2 * L))
    case 'Vv':
      return forces.i.Vv + (q.v.q1 * x + ((q.v.q2 - q.v.q1) * x * x) / (2 * L))
    case 'Vw':
      return forces.i.Vw + (q.w.q1 * x + ((q.w.q2 - q.w.q1) * x * x) / (2 * L))
    case 'Mw':
      return (
        forces.i.Mw +
        forces.i.Vv * x +
        (q.v.q1 * x * x) / 2 +
        ((q.v.q2 - q.v.q1) * x * x * x) / (6 * L)
      )
    case 'Mv':
      return (
        forces.i.Mv -
        (forces.i.Vw * x +
          (q.w.q1 * x * x) / 2 +
          ((q.w.q2 - q.w.q1) * x * x * x) / (6 * L))
      )
    case 'T':
      return forces.i.T
    default:
      return Number.NaN
  }
}

/**
 * 用端力差反推**未知均布分量**（主要是自重），加到 q1/q2 上。
 *
 * 自重 `ρ·A·g` 是均布荷载，但客户端没有密度 / 面积，也不该重新求一次解。
 * 端力差已经唯一确定了**均布部分的总和**：
 *
 * ```text
 * residualQv = (Vv_j − Vv_i) − ∫qv_explicit      qv_self = residualQv / L
 * residualQw = (Vw_j − Vw_i) − ∫qw_explicit      qw_self = residualQw / L
 * residualQu = (N_i − N_j) − ∫qu_explicit        qu_self = residualQu / L
 * ```
 *
 * 把它均摊到两端后，剪力 / 轴力在 s=L 处**必然**闭合；弯矩是否闭合仍由
 * {@link closureProblem} 判定——未知的**非均布**荷载（例如少读了一段梯形荷载）
 * 会让弯矩不闭合，被拒绝而不是画一条假曲线。
 */
function addResidualUniform(forces, q) {
  const L = q.length
  const quSelf = (forces.i.N - forces.j.N - ((q.u.q1 + q.u.q2) * L) / 2) / L
  const qvSelf = (forces.j.Vv - forces.i.Vv - ((q.v.q1 + q.v.q2) * L) / 2) / L
  const qwSelf = (forces.j.Vw - forces.i.Vw - ((q.w.q1 + q.w.q2) * L) / 2) / L
  return {
    u: { q1: q.u.q1 + quSelf, q2: q.u.q2 + quSelf },
    v: { q1: q.v.q1 + qvSelf, q2: q.v.q2 + qvSelf },
    w: { q1: q.w.q1 + qwSelf, q2: q.w.q2 + qwSelf },
    length: L,
  }
}

/** 端力闭包容差：绝对 1e-6，或相对 1e-6 取大（N / N·m）。 */
function closureTolerance(actual, expected) {
  return Math.max(1e-6, 1e-6 * Math.max(Math.abs(actual), Math.abs(expected)))
}

/**
 * 六个分量在 s=L 处是否回到 j 端；不闭合返回可读原因。
 *
 * 为什么六个都查：只查当前视图的分量时，方向投影错误（例如把 local-v 当
 * local-w）可能让某个非当前分量的弯矩悄悄错掉；六条一起查是"这张图整体可信"
 * 的最小判据。
 */
function closureProblem(forces, q) {
  if (q === null) return t('struct.result.closure.missing-local')
  const atEnd = {}
  for (const component of ANALYTIC_COMPONENTS) atEnd[component] = analyticValue(component, forces, q, q.length)
  const checks = [
    ['N', atEnd.N, forces.j.N],
    ['Vv', atEnd.Vv, forces.j.Vv],
    ['Vw', atEnd.Vw, forces.j.Vw],
    ['T', atEnd.T, forces.j.T],
    ['Mv', atEnd.Mv, forces.j.Mv],
    ['Mw', atEnd.Mw, forces.j.Mw],
  ]
  for (const [label, actual, expected] of checks) {
    if (Math.abs(actual - expected) > closureTolerance(actual, expected)) {
      return (
        t('struct.auto.846ede8275') +
        t('struct.auto.640e506503', { p0: label, p1: actual.toExponential(6), p2: expected.toExponential(6) })
      )
    }
  }
  return null
}

/**
 * 解析分量的零点（(0,L) 内的 x 坐标）。
 *
 * 密集扫描 + 二分：512 个区间先找符号变化，再对每个区间二分到 1e-12·L；
 * 同号的局部极小（三次曲线可能只是与零轴相切、不变号）用三分搜索再收一次。
 * 结果按升序去重。三次弯矩最多 3 个根，全部收。
 *
 * 全零分量直接返回空——没有必要为一条零线制造 500 个"根"。
 */
function analyticRoots(evaluate, length) {
  const intervals = 512
  const xs = new Array(intervals + 1)
  const values = new Array(intervals + 1)
  let maxAbs = 0
  for (let index = 0; index <= intervals; index += 1) {
    const x = (index / intervals) * length
    xs[index] = x
    const value = evaluate(x)
    values[index] = value
    maxAbs = Math.max(maxAbs, Math.abs(value))
  }
  const tolerance = Math.max(1e-6, maxAbs * 1e-9)
  if (!(maxAbs > tolerance)) return []

  const roots = []
  const push = (x) => {
    if (x > length * 1e-9 && x < length * (1 - 1e-9)) roots.push(x)
  }
  for (let index = 0; index <= intervals; index += 1) {
    if (Math.abs(values[index]) <= tolerance) push(xs[index])
  }
  for (let index = 0; index < intervals; index += 1) {
    const left = values[index]
    const right = values[index + 1]
    if ((left < 0 && right > 0) || (left > 0 && right < 0)) {
      let low = xs[index]
      let high = xs[index + 1]
      let lowValue = left
      for (let step = 0; step < 80; step += 1) {
        const middle = (low + high) / 2
        const value = evaluate(middle)
        if (value === 0) {
          low = middle
          high = middle
          break
        }
        if ((lowValue < 0 && value > 0) || (lowValue > 0 && value < 0)) {
          high = middle
        } else {
          low = middle
          lowValue = value
        }
      }
      push((low + high) / 2)
    }
  }
  // 相切根：|f| 在同号区间内取局部极小且接近零。三次曲线最多 3 个根，
  // 这类扫描/三分只在有荷载的构件上跑，成本可忽略。
  for (let index = 1; index < intervals; index += 1) {
    const value = Math.abs(values[index])
    if (value > Math.abs(values[index - 1]) || value > Math.abs(values[index + 1])) continue
    if (values[index] === 0) continue
    let low = xs[index - 1]
    let high = xs[index + 1]
    for (let step = 0; step < 80; step += 1) {
      const third = (high - low) / 3
      const left = low + third
      const right = high - third
      if (Math.abs(evaluate(left)) <= Math.abs(evaluate(right))) high = right
      else low = left
    }
    const best = (low + high) / 2
    if (Math.abs(evaluate(best)) <= tolerance) push(best)
  }

  roots.sort((a, b) => a - b)
  const unique = []
  const epsilon = length * 1e-8
  for (const root of roots) {
    if (unique.length === 0 || root - unique[unique.length - 1] > epsilon) unique.push(root)
  }
  return unique
}

/**
 * 有跨间线荷载时的解析采样（0、L、至少 16 个等分点 + 该分量的全部内部零点）。
 *
 * 先把显式分布与"端力差反推的均布残余"合起来，再查六个分量的端力闭包；
 * 不闭合直接返回 `null` 采样与原因，绝不画一条端点对不上的曲线。
 */
function analyticSamples(forces, component, distributed, length, samples) {
  const explicit = readDistributed(distributed, length)
  if (explicit === null) {
    return { stations: null, error: t('struct.result.closure.missing-global'), maxAbs: 0 }
  }
  const q = addResidualUniform(forces, explicit)
  const problem = closureProblem(forces, q)
  if (problem !== null) return { stations: null, error: problem, maxAbs: 0 }

  const count = Number.isFinite(samples) ? Math.max(16, Math.floor(samples)) : 16
  const fractions = []
  for (let index = 0; index <= count; index += 1) fractions.push(index / count)
  const roots = analyticRoots((x) => analyticValue(component, forces, q, x), length)
  for (const root of roots) fractions.push(root / length)
  fractions.sort((a, b) => a - b)
  const uniqueFractions = []
  for (const fraction of fractions) {
    if (uniqueFractions.length === 0 || fraction - uniqueFractions[uniqueFractions.length - 1] > 1e-9) {
      uniqueFractions.push(fraction)
    }
  }

  const stations = []
  let maxAbs = 0
  for (const fraction of uniqueFractions) {
    const value = analyticValue(component, forces, q, fraction * length)
    stations.push({ s: fraction, value })
    maxAbs = Math.max(maxAbs, Math.abs(value))
  }
  return { stations, error: null, maxAbs }
}

/**
 * 端力 → 沿构件的内力采样。
 *
 * ## 两条路径
 *
 *  - **无跨间荷载**（不传 `options.distributed`）：原来的线性插值，10 段 /
 *    11 个桩号，输出逐位不变——9800 根构件的主路径不能被本功能拖慢。
 *  - **有跨间线荷载**（`options = { distributed, length }`）：按解析公式采样。
 *    均布 → 剪力线性、弯矩二次；梯形 / 三角形 → 剪力二次、弯矩三次。
 *    至少 16 段（17 个等分点），并补上该分量在 (0,L) 内的全部零点（密集扫描
 *    + 二分，见 {@link analyticRoots}），让视口能在**精确零点**处分色。
 *
 * 解析路径先加"端力差反推的均布残余"（自重等未知均布荷载），再查六个分量在
 * x=L 处是否回到 j 端；不闭合返回 `stations:null` 与可读原因，视口跳过并汇总
 * ——不画一条端点对不上的假图。
 *
 * @param {object|null} localEndForces `CaseResult.localEndForces`
 * @param {number} elementId 派生后的单元 id（`geometry.members[].elementId`）
 * @param {'N'|'Vv'|'Vw'|'T'|'Mv'|'Mw'} component 键名与 {@link sectionForcesFromTuple} 一致
 * @param {number} [samples] 分段数（线性路径缺省 10；解析路径至少 16）
 * @param {{index: Map<number, number>|null, error: string|null}} [tableIndex]
 *   可选的一次性端力索引（{@link buildEndForceIndex}）
 * @param {{distributed?: object|null, length?: number}} [options]
 *   有跨间线荷载时传 `{distributed, length}`（见 {@link memberLineLoads}）
 * @returns {{stations:{s:number, value:number}[], error:null, maxAbs:number}|{stations:null, error:string, maxAbs:number}}
 */
export function internalForceSamples(
  localEndForces,
  elementId,
  component,
  samples = 10,
  tableIndex,
  options,
) {
  const resolved = localElementEndForces(localEndForces, elementId, tableIndex)
  if (resolved.tuple === null) return { stations: null, error: resolved.error, maxAbs: 0 }
  const forces = sectionForcesFromTuple(resolved.tuple)
  if (forces === null) return { stations: null, error: t('struct.auto.f983fa3ed7'), maxAbs: 0 }
  if (!ANALYTIC_COMPONENTS.includes(component)) {
    return { stations: null, error: t('struct.auto.0919b3becb', { p0: String(component) }), maxAbs: 0 }
  }
  const distributed = options?.distributed
  if (distributed !== undefined && distributed !== null) {
    return analyticSamples(forces, component, distributed, options?.length, samples)
  }

  const start = forces.i[component]
  const end = forces.j[component]
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { stations: null, error: t('struct.auto.0919b3becb', { p0: component }), maxAbs: 0 }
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
 * 按零 / 符号变化把内力采样切成若干**连续**段，每段带一个正负号。
 *
 * 用途：弯矩跨零时，旧实现是一条三角带在零附近做**颜色渐变**（前一个桩号
 * 正、后一个桩号负），零点位置看起来是"糊"的。这里在零点处切开，两侧各自
 * 纯色（`geometry.internalForceFlag` 的 `colorSign`），零点作为**共享端点**
 * 同时出现在两段里。
 *
 * 规则：
 *  - 相邻两个非零桩号异号 → 在两者之间**插值**一个 `value:0` 的精确零点；
 *  - 已有零桩号（解析根 / 端点）→ 直接作为切点，下一段从它开始；
 *  - 容差内的值归成 0（缺省 `max(1e-12, maxAbs·1e-9)`，与
 *    {@link compressLinearStations} 同口径）；全零或单侧只有一段，`sign` 取 +1；
 *  - 段内符号按绝对值最大的桩号判定；零值本身不决定符号。
 *
 * 采样值**不改**（除容差内归零），只决定怎样分段/上色。视口把每段的
 * `sign` 传给 `internalForceFlag.colorSign`。
 *
 * @param {readonly {s:number, value:number}[]|null|undefined} stations
 * @param {number} [tolerance] 零容差（内力单位）；缺省按最大绝对值取相对容差
 * @returns {{stations:{s:number, value:number}[], sign:1|-1}[]}
 */
export function splitStationsAtZero(stations, tolerance) {
  if (!Array.isArray(stations)) return []
  const valid = []
  for (const station of stations) {
    if (station === null || typeof station !== 'object') continue
    if (!Number.isFinite(station.s) || !Number.isFinite(station.value)) continue
    valid.push({ s: station.s, value: station.value })
  }
  if (valid.length === 0) return []
  // 桩号按 s 升序：切段依赖相邻关系，调用方给的反序 / 乱序输入不能切成
  // "回头"的段（几何上会产生自交的旗面）。
  valid.sort((a, b) => a.s - b.s)
  let maxAbs = 0
  for (const station of valid) maxAbs = Math.max(maxAbs, Math.abs(station.value))
  const zeroTolerance =
    typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance >= 0
      ? tolerance
      : Math.max(1e-12, maxAbs * 1e-9)
  const normalized = valid.map((station) => ({
    s: station.s,
    value: Math.abs(station.value) <= zeroTolerance ? 0 : station.value,
  }))
  const signOf = (value) => (value >= 0 ? 1 : -1)
  const allZero = normalized.every((station) => station.value === 0)
  if (allZero || normalized.length === 1) {
    return [{ stations: normalized, sign: normalized[0].value >= 0 ? 1 : -1 }]
  }

  const segments = []
  let current = [normalized[0]]
  let currentSign = normalized[0].value === 0 ? 0 : signOf(normalized[0].value)
  for (let index = 1; index < normalized.length; index += 1) {
    const previous = normalized[index - 1]
    const station = normalized[index]
    if (
      previous.value === 0 &&
      station.value !== 0 &&
      currentSign !== 0 &&
      signOf(station.value) !== currentSign
    ) {
      // 零桩号是共享切点：上一段以它收尾，下一段从它开始。
      if (current.length >= 2) segments.push({ stations: current, sign: currentSign })
      current = [previous, station]
      currentSign = signOf(station.value)
      continue
    }
    if (previous.value !== 0 && station.value !== 0 && signOf(previous.value) !== signOf(station.value)) {
      // 采样跨零但没有落在零点上：线性插值出精确零点（线性 / 三次曲线在
      // 一个采样区间内至多一个根；解析路径已把根显式采进来，这里主要兜底
      // 显式 `memberForces` 的粗采样）。
      const t = previous.value / (previous.value - station.value)
      const zero = { s: previous.s + (station.s - previous.s) * t, value: 0 }
      current.push(zero)
      if (current.length >= 2) segments.push({ stations: current, sign: currentSign })
      current = [zero, station]
      currentSign = signOf(station.value)
      continue
    }
    current.push(station)
    if (currentSign === 0 && station.value !== 0) currentSign = signOf(station.value)
  }
  if (current.length >= 2) segments.push({ stations: current, sign: currentSign === 0 ? 1 : currentSign })
  if (segments.length === 0) return [{ stations: normalized, sign: normalized[0].value >= 0 ? 1 : -1 }]
  return segments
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

/* ───────────────────── 荷载显示过滤（P304） ───────────────────── */

/**
 * 荷载**显示分类**：点 / 框架 / 面。
 *
 * 这是"画不画"的界面分类，不是求解分类：文档 `Load.kind` 仍是
 * `nodal / line / surface / temperature`，载荷展开与求解一条都不改。
 * 用户裁决（P304）把视图页的总开关拆成荷载页三个独立开关，所以需要一份
 * 唯一的 kind → 分类映射，视口与命令共用，不能各写一份 if。
 *
 * `temperature` 不画箭头（以约束应变参与求解），返回 `null` 由调用方跳过。
 *
 * @param {unknown} load 文档里的 `Load`
 * @returns {'point'|'frame'|'surface'|null}
 */
export function loadDisplayCategory(load) {
  if (load === null || typeof load !== 'object') return null
  if (load.kind === 'nodal') return 'point'
  if (load.kind === 'line') return 'frame'
  if (load.kind === 'surface') return 'surface'
  return null
}

/**
 * 方向过滤下拉的合法值（`store.loadDirectionFilter`）。
 *
 * `all` = 当前荷载方向（每条荷载按自己的方向画，不额外过滤）；
 * 其余四类按方向名归类。顺序即菜单顺序。
 */
export const LOAD_DIRECTION_FILTERS = Object.freeze(['all', 'gravity', 'global', 'local'])

/** @param {unknown} value @returns {boolean} */
export function isLoadDirectionFilter(value) {
  return typeof value === 'string' && LOAD_DIRECTION_FILTERS.includes(value)
}

/**
 * 文档里的荷载工况名（顺序 = 文档声明顺序，去重、跳过坏条目）。
 *
 * 需求 5 起荷载显示按**样式**取数，不再列出工况；这个函数保留给**结果层**
 * （当前结果工况的校验 / 候选名）与 `expandCaseLoads` 的引用展开。
 *
 * @param {unknown} document `GET /api/struct/state` 的 `document`
 * @returns {string[]}
 */
export function loadCaseNames(document) {
  const cases = document !== null && typeof document === 'object' ? document.loadCases : undefined
  const names = []
  if (!Array.isArray(cases)) return names
  for (const loadCase of cases) {
    if (loadCase === null || typeof loadCase !== 'object') continue
    const name = loadCase.name
    if (typeof name === 'string' && name !== '' && !names.includes(name)) names.push(name)
  }
  return names
}

/** 文档里的荷载组合名（同一口径；结果层仍按工况/组合展开）。 */
export function loadCombinationNames(document) {
  const combinations =
    document !== null && typeof document === 'object' ? document.loadCombinations : undefined
  const names = []
  if (!Array.isArray(combinations)) return names
  for (const combination of combinations) {
    if (combination === null || typeof combination !== 'object') continue
    const name = combination.name
    if (typeof name === 'string' && name !== '' && !names.includes(name)) names.push(name)
  }
  return names
}

/**
 * 荷载方向名 → 过滤类别。
 *
 * 只认**方向名的前缀**（`global-X/Y/Z`、`local-u/v/w`）与 `gravity`：
 * 新方向名（例如将来 `local-4`）会自然落进对应类别，不会被当成"未知"。
 * 未知方向返回 `null`——`all` 过滤下仍照常画，只有指定类别时才被排除；
 * 这与视口"不认识的方向跳过并报告"的既有口径不冲突（这里只管过滤）。
 *
 * @param {unknown} direction
 * @returns {'gravity'|'global'|'local'|null}
 */
export function loadDirectionCategory(direction) {
  if (direction === 'gravity') return 'gravity'
  if (typeof direction !== 'string') return null
  if (direction.startsWith('global-')) return 'global'
  if (direction.startsWith('local-')) return 'local'
  return null
}

/**
 * 荷载的**显示方向类别**（方向过滤下拉用）。
 *
 * 线 / 面荷载有显式的 `direction` 名，直接归类；结点荷载没有方向名，只有
 * 全局力分量（`components.fx/fy/fz`），按合力方向归类：
 *  - 只有竖直向下分量（且无水平 / 力矩）→ `gravity`（就是"重力荷载"）；
 *  - 其余有非零力分量 → `global`（结点荷载是全局坐标）；
 *  - 只有力矩 / 全零 → `null`（没有可过滤的平动方向，`all` 下仍画）。
 *
 * @param {unknown} load
 * @returns {'gravity'|'global'|'local'|null}
 */
export function loadDisplayDirectionClass(load) {
  if (load === null || typeof load !== 'object') return null
  if (load.kind === 'nodal') {
    const { force, magnitude } = nodalLoadForceVector(load)
    if (!(magnitude > 0)) return null
    const [fx, fy, fz] = force
    const horizontal = Math.abs(fx) > 1e-9 || Math.abs(fy) > 1e-9
    if (!horizontal && fz < 0) return 'gravity'
    return 'global'
  }
  return loadDirectionCategory(load.direction)
}

/**
 * 一条荷载在当前显示过滤下**是否要画**。
 *
 * @param {unknown} load 文档里的 `Load`
 * @param {{point?:boolean, frame?:boolean, surface?:boolean, direction?:string}} filters
 *   三个分类开关 + 方向过滤（缺省 `all`）
 * @returns {boolean} 分类被关掉 / 方向不匹配 / 未知 kind 时为 false
 */
export function loadDisplayAllowed(load, filters) {
  const category = loadDisplayCategory(load)
  if (category === null) return false
  const flags = filters !== null && typeof filters === 'object' ? filters : {}
  if (flags[category] !== true) return false
  const direction = isLoadDirectionFilter(flags.direction) ? flags.direction : 'all'
  if (direction === 'all') return true
  return loadDisplayDirectionClass(load) === direction
}
