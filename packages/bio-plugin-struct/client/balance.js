/**
 * 整体平衡校核：支座反力 + 外荷载的合力与绕 Z 轴合力矩。
 *
 * ## 为什么单独一个纯函数模块
 *
 * 这段逻辑原来长在 `results.js` 的 `equilibrium()` 里，和 DOM、store 绑死，
 * 只能靠整个面板挂载来验证。旧「平衡与溯源」面板按用户裁决不再注册，
 * 但**校核能力不能跟着消失**：把它收成 `(反力, 荷载, 容差) → 结果` 的纯函数，
 * 任何落点都能调用，也能在 Node 里直接测（不需要 DOM）。
 *
 * ## 坐标与符号约定
 *
 * - 平台是 **Z 向上**右手系；结点平动 `[fx, fy, fz]`，转动 `[mx, my, mz]`。
 * - 绕 Z 轴合力矩 `ΣMz = Σ(x·fy − y·fx + mz)`，与旧面板一致。
 *   ⚠️ 对 XZ 平面内的框架（本演示的门式刚架 / 悬臂梁）这个分量通常为零，
 *   真正的面内弯矩是 My；旧面板也没有算 My，这里**不改变既有口径**，
 *   只是把它写明白，避免“ΣMz=0”被误读成“所有转动都平衡”。
 * - 残差取 `|ΣFx| / |ΣFy| / |ΣFz| / |ΣMz|` 的最大值。旧面板把 ΣFz 算进残差
 *   却在界面上只显示 ΣFx/ΣFy/ΣMz——竖向不平衡时会出现“三个 0 + ❌”。
 *   这里把 ΣFz 一起返回，落点可以显示它，残差才有解释。
 *
 * ## “缺 ≠ 零”
 *
 * 缺反力数组、缺荷载、某一项 `at`/`f` 不是有限数字时一律返回 `undefined`
 * （适配层返回 `{ problem }`），**绝不把缺失当 0 求和**——那会把“读不到数据”
 * 显示成“平衡通过”，正是本项目一路坚持的反面。
 */

import { t } from './i18n.js'
import { jointPointOf } from './joints.js'

/** 缺省容差。适配层会按荷载量级放大，见 `balanceCheck()`。 */
export const DEFAULT_BALANCE_TOLERANCE = 1e-6

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 读一个三维向量；缺分量 / 非有限值都算“读不到”，不补 0。 */
function vector3(value) {
  if (!Array.isArray(value) || value.length < 3) return undefined
  const [x, y, z] = value
  return finite(x) && finite(y) && finite(z) ? [x, y, z] : undefined
}

/** 把一条 `{ at, f, mz? }` 规范化；任何一处坏掉都返回 undefined。 */
function balanceEntry(value) {
  if (value === null || typeof value !== 'object') return undefined
  const at = vector3(value.at)
  const f = vector3(value.f)
  if (at === undefined || f === undefined) return undefined
  if (value.mz !== undefined && !finite(value.mz)) return undefined
  return { at, f, mz: value.mz ?? 0 }
}

/**
 * 合力 / 合力矩校核（纯函数）。
 *
 * @param {{
 *   reactions?: readonly { at: readonly number[], f: readonly number[], mz?: number }[],
 *   loads?: readonly { at: readonly number[], f: readonly number[], mz?: number }[],
 *   tolerance?: number,
 * }} [input]
 *   `reactions` 与 `loads` 都是“作用在某个点上的力（+ 绕 Z 的集中力矩）”。
 *   两者缺一个、或任一条目不完整，都返回 `undefined`。
 * @returns {{
 *   ok: boolean,
 *   fx: number, fy: number, fz: number, mz: number,
 *   residual: number,
 * } | undefined}
 *   `residual` 是四个分量里的最大绝对值；`ok` 表示 `residual <= tolerance`。
 */
export function sumForceBalance({ reactions, loads, tolerance = DEFAULT_BALANCE_TOLERANCE } = {}) {
  if (!Array.isArray(reactions) || !Array.isArray(loads)) return undefined
  if (!finite(tolerance) || tolerance < 0) return undefined

  let fx = 0
  let fy = 0
  let fz = 0
  let mz = 0

  // 反力与荷载施加在同一套符号约定下：合力 = 两者相加。
  for (const item of [...reactions, ...loads]) {
    const entry = balanceEntry(item)
    if (entry === undefined) return undefined
    const [x, y] = entry.at
    const [entryFx, entryFy, entryFz] = entry.f
    fx += entryFx
    fy += entryFy
    fz += entryFz
    mz += x * entryFy - y * entryFx + entry.mz
  }

  const residual = Math.max(Math.abs(fx), Math.abs(fy), Math.abs(fz), Math.abs(mz))
  return { ok: residual <= tolerance, fx, fy, fz, mz, residual }
}

/**
 * 从一次工况结果里取“支座反力”项。
 *
 * 对**所有结点**求和而不是只遍历支座：自由度上的反力在非约束处本来就应为零，
 * 把它们一起加进来还能暴露“支座列表与结果数组不同步”的误差；也不必依赖
 * `geometry.restraints` 是否存在。
 *
 * @param {{
 *   caseResult?: { reactions?: readonly number[] } | null,
 *   dofs?: number,
 *   nodes?: readonly { id: number, coords: readonly number[] }[],
 * }} input
 * @returns {{ entries: { at: number[], f: number[], mz: number }[] } | { problem: string }}
 */
export function collectReactions({ caseResult, dofs, nodes } = {}) {
  if (caseResult === null || caseResult === undefined) {
    return { problem: t('struct.auto.8266a802a7') }
  }
  if (!Array.isArray(caseResult.reactions)) {
    return { problem: t('struct.auto.e96c7f7d74') }
  }
  if (dofs !== 3 && dofs !== 6) {
    return { problem: t('struct.auto.20fc1dba8a', { p0: String(dofs) }) }
  }
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return { problem: t('struct.auto.f931c2f5c2') }
  }
  if (caseResult.reactions.length < nodes.length * dofs) {
    return {
      problem:
        t('struct.auto.14ae74e7be', { p0: caseResult.reactions.length }) +
        t('struct.auto.929cadda76', { p0: nodes.length, p1: dofs }),
    }
  }

  const entries = []
  for (const [index, node] of nodes.entries()) {
    const at = vector3(node?.coords)
    if (at === undefined) {
      return { problem: t('struct.auto.502408eb38', { p0: String(node?.id) }) }
    }
    const offset = index * dofs
    const fx = caseResult.reactions[offset]
    const fy = caseResult.reactions[offset + 1]
    const fz = caseResult.reactions[offset + 2]
    if (!finite(fx) || !finite(fy) || !finite(fz)) {
      return { problem: t('struct.auto.0165373519', { p0: String(node?.id) }) }
    }
    // dofs=3 时没有转动自由度，绕 Z 的反力矩确实是 0；dofs=6 时读第 6 个分量。
    const mz = dofs === 6 ? caseResult.reactions[offset + 5] : 0
    if (dofs === 6 && !finite(mz)) {
      return { problem: t('struct.auto.81e299936c', { p0: String(node?.id) }) }
    }
    entries.push({ at, f: [fx, fy, fz], mz })
  }
  return { entries }
}

/** 有限数字，缺省取 `fallback`；显式给了非有限值则返回 undefined。 */
function optionalNumber(value, fallback) {
  if (value === undefined) return fallback
  return finite(value) ? value : undefined
}

/**
 * 从文档里展开“当前工况/组合实际施加的结点荷载”。
 *
 * 只覆盖 `kind: 'nodal'`：线荷载 / 面荷载 / 温度荷载的合力取决于构件长度、
 * 壳面积、局部坐标与温度约束，不能在这里用“值 × 系数”假装算出来；遇到它们
 * 显式返回 `problem`，由落点显示“无法判断”，而不是给一个假的 ✅。
 *
 * 自重（`pattern.selfWeightMultiplier > 0`）同理：自重由材料密度与体积产生，
 * 文档层没有把这份质量放进荷载清单；不提示就会让用户看到“本来平衡、却报不平衡”。
 *
 * @param {object | null | undefined} document `ProjectDocument`
 * @param {string | null | undefined} caseName 当前工况或组合名
 * @returns {{ entries: { at: number[], f: number[], mz: number }[] } | { problem: string }}
 */
export function collectAppliedLoads(document, caseName) {
  if (document === null || document === undefined || typeof document !== 'object') {
    return { problem: t('struct.auto.ddce8b493a') }
  }
  if (typeof caseName !== 'string' || caseName.length === 0) {
    return { problem: t('struct.auto.531ed03168') }
  }

  const loadCases = Array.isArray(document.loadCases) ? document.loadCases : []
  const combinations = Array.isArray(document.loadCombinations) ? document.loadCombinations : []
  const patterns = Array.isArray(document.patterns) ? document.patterns : []

  const patternById = new Map()
  for (const pattern of patterns) {
    if (pattern !== null && typeof pattern === 'object' && finite(pattern.id)) {
      patternById.set(pattern.id, pattern)
    }
  }

  /**
   * 一个工况展开后的“样式引用 + 总系数”。
   * 组合 = 工况的线性加权，所以组合系数与样式系数要相乘。
   */
  const referenced = []
  const loadCase = loadCases.find((item) => item !== null && typeof item === 'object' && item.name === caseName)
  if (loadCase !== undefined) {
    referenced.push({ patterns: loadCase.patterns, scale: 1 })
  } else {
    const combination = combinations.find(
      (item) => item !== null && typeof item === 'object' && item.name === caseName,
    )
    if (combination === undefined) {
      return { problem: t('struct.auto.572da6015f', { p0: caseName }) }
    }
    const factors = Array.isArray(combination.factors) ? combination.factors : []
    if (factors.length === 0) {
      return { problem: t('struct.auto.d9e4be2178', { p0: caseName }) }
    }
    for (const factor of factors) {
      if (factor === null || typeof factor !== 'object' || !finite(factor.caseId) || !finite(factor.factor)) {
        return { problem: t('struct.auto.587f8041a7', { p0: caseName }) }
      }
      const referencedCase = loadCases.find(
        (item) => item !== null && typeof item === 'object' && item.id === factor.caseId,
      )
      if (referencedCase === undefined) {
        return { problem: t('struct.auto.5549f068e3', { p0: caseName, p1: factor.caseId }) }
      }
      referenced.push({ patterns: referencedCase.patterns, scale: factor.factor })
    }
  }

  const entries = []
  for (const group of referenced) {
    const refs = Array.isArray(group.patterns) ? group.patterns : []
    if (refs.length === 0) {
      return { problem: t('struct.auto.a81ebefcb8', { p0: caseName }) }
    }
    for (const ref of refs) {
      if (ref === null || typeof ref !== 'object' || !finite(ref.patternId)) {
        return { problem: t('struct.auto.1f2d0e9cb6', { p0: caseName }) }
      }
      const patternFactor = optionalNumber(ref.factor, 1)
      if (patternFactor === undefined) {
        return { problem: t('struct.auto.966f03f5a6', { p0: caseName }) }
      }
      const pattern = patternById.get(ref.patternId)
      if (pattern === undefined) {
        return { problem: t('struct.auto.b41f8c0d1c', { p0: caseName, p1: ref.patternId }) }
      }
      if (pattern.selfWeightMultiplier !== undefined) {
        const gravity = optionalNumber(pattern.selfWeightMultiplier, 0)
        if (gravity === undefined) {
          return { problem: t('struct.auto.5b71b33cbb', { p0: String(pattern.name) }) }
        }
        if (gravity > 0) {
          return {
            problem:
              t('struct.auto.445f5f7651', { p0: String(pattern.name), p1: gravity }) +
              t('struct.auto.6982bcbe32'),
          }
        }
      }
      const weight = group.scale * patternFactor
      const loads = Array.isArray(pattern.loads) ? pattern.loads : []
      for (const load of loads) {
        if (load === null || typeof load !== 'object') {
          return { problem: t('struct.auto.d865bbbd11', { p0: String(pattern.name) }) }
        }
        if (load.kind !== 'nodal') {
          return {
            problem:
              t('struct.auto.58d3624906', { p0: caseName, p1: String(load.kind) }) +
              t('struct.auto.cf0a30bcdb'),
          }
        }
        // v7：结点荷载锚 joint（持久 id），坐标直接查 `document.joints`。
        const jointId = Number(load.joint)
        const at =
          Number.isInteger(jointId) && jointId > 0 ? jointPointOf(document, jointId) : undefined
        if (at === undefined) {
          return {
            problem: t('struct.auto.df24579e87', { p0: String(load.joint) }),
          }
        }
        const components = load.components !== null && typeof load.components === 'object' ? load.components : {}
        const fx = optionalNumber(components.fx, 0)
        const fy = optionalNumber(components.fy, 0)
        const fz = optionalNumber(components.fz, 0)
        const mz = optionalNumber(components.mz, 0)
        if (fx === undefined || fy === undefined || fz === undefined || mz === undefined) {
          return { problem: t('struct.auto.7628ad1e2b', { p0: String(load.joint) }) }
        }
        entries.push({ at, f: [fx * weight, fy * weight, fz * weight], mz: mz * weight })
      }
    }
  }
  if (entries.length === 0) {
    return { problem: t('struct.auto.e28dd16bb4', { p0: caseName }) }
  }
  return { entries }
}

/**
 * 一次完整的平衡校核：拿 store 里的求解结果、几何与文档，产出可直接显示的判定。
 *
 * 容差按荷载量级放大（`1e-6 × max(1, 最大分量)`）：求解器的残差是相对量，
 * 固定 1e-6 N 在 1e9 N 量级的模型上会把机器精度误报成“不平衡”。
 *
 * @param {{
 *   solution?: object | null,
 *   geometry?: object | null,
 *   document?: object | null,
 *   caseName?: string | null,
 *   tolerance?: number,
 * }} [input]
 * @returns {{
 *   ok: boolean,
 *   fx: number, fy: number, fz: number, mz: number,
 *   residual: number, tolerance: number,
 * } | { problem: string }}
 */
export function balanceCheck({ solution, geometry, document, caseName, tolerance } = {}) {
  if (solution === null || solution === undefined || typeof solution !== 'object') {
    return { problem: t('struct.auto.98283a3c5d') }
  }
  const cases = solution.cases !== null && typeof solution.cases === 'object' ? solution.cases : {}
  const entry = typeof caseName === 'string' ? cases[caseName] : undefined
  const staticLike =
    entry !== null &&
    typeof entry === 'object' &&
    (entry.kind === 'static' ||
      entry.kind === 'nonlinear' ||
      entry.kind === 'p-delta' ||
      entry.kind === 'arc-length')
  const combination =
    solution.combinations !== null && typeof solution.combinations === 'object'
      ? solution.combinations[caseName]
      : undefined
  // ADR-0075：含 RSA 的组合是逐分量 min/max 包络，不对应单一受力状态；
  // 反力是正幅值、没有荷载相位，均不能拿来做力的平衡校核。
  if (entry !== null && typeof entry === 'object' && entry.kind === 'response-spectrum') {
    return {
      problem:
        t('struct.auto.e1484cf873'),
    }
  }
  if (
    combination !== null &&
    typeof combination === 'object' &&
    combination.kind === 'envelope'
  ) {
    return {
      problem:
        t('struct.auto.43f56a195c'),
    }
  }
  const caseResult = staticLike ? entry : combination
  if (caseResult === undefined || caseResult === null) {
    return { problem: t('struct.auto.6905874b2a', { p0: String(caseName ?? '—') }) }
  }

  const nodes = Array.isArray(solution.nodes) ? solution.nodes : geometry?.nodes
  const reactions = collectReactions({ caseResult, dofs: solution.dofs, nodes })
  if (reactions.problem !== undefined) return reactions

  const loads = collectAppliedLoads(document, caseName)
  if (loads.problem !== undefined) return loads

  let relativeTolerance
  if (tolerance !== undefined) {
    if (!finite(tolerance) || tolerance < 0) {
      return { problem: t('struct.auto.ca803c09d5') }
    }
    relativeTolerance = tolerance
  } else {
    const largest = [...reactions.entries, ...loads.entries].reduce((max, entry) => {
      const components = [...entry.f, entry.mz].map((value) => Math.abs(value))
      return Math.max(max, ...components)
    }, 0)
    relativeTolerance = DEFAULT_BALANCE_TOLERANCE * Math.max(1, largest)
  }

  const check = sumForceBalance({
    reactions: reactions.entries,
    loads: loads.entries,
    tolerance: relativeTolerance,
  })
  if (check === undefined) {
    return { problem: t('struct.auto.d65f145035') }
  }
  return { ...check, tolerance: relativeTolerance }
}
