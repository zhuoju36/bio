/**
 * 设计验算用的**单元跨间分布荷载**：从求解时真正施加的 IR `ElementLoad`
 * （`components` / `ramp`）按组合系数叠加。
 *
 * ## 为什么读 `AnalysisModel.cases[].elementLoads`，而不是重新扫描文档样式
 *
 * 求解器只认派生后的 IR。只导荷面（`surface.behavior = 'none'`）的面荷载在
 * 派生期被拆成周边框架的 `ElementLoad`（含三角 / 梯形 `ramp` 与轴向分量），
 * 文档里的 `patterns` 却仍然只有那条 `kind: 'surface'` 的声明。设计插件如果
 * 继续扫描 `patterns` 里的 `kind: 'line'`，就会把这类**实际已经施加**的荷载
 * 当作不存在：端力里明明有跨间荷载，采样却按"只有端力"去闭合校验，于是整根
 * 构件因"不自洽"被跳过（即 issue #1 item 1 的现象）。
 *
 * 反过来，显式 `LineLoad` 在派生期也已经写进 `elementLoads`。因此这里**只**
 * 读派生后的单元荷载，不再叠加文档线荷载，避免显式线荷载被计入两次。
 *
 * ## 组合语义
 *
 * 只有 `linear-add` 组合能把各工况的 `ElementLoad` 按组合系数线性叠加，并与
 * 端力属于同一个静力平衡状态。`envelope` / `absolute-add` / `srss` 的结果是
 * 逐分量取极值 / 绝对值 / 频域组合，不能对应到一份线性叠加的跨间荷载；调用方
 * 应显式跳过该组合（本函数返回 `failure`）。
 *
 * 含反应谱的 `linear-add` 组合在结果里是 S±R 包络：RSA 工况本身没有静力
 * `elementLoads`，本函数只叠加静力工况的荷载（即 S 的荷载部分），RSA 的贡献
 * 由调用方按幅值另行处理。
 *
 * ## 不支持的分量 / 工况
 *
 *  - 分布力矩（`components[3..5]`）没有设计站可用的跨内积分公式 → 显式失败；
 *  - 连续加载链的增量工况（`continuesFrom`）端力是累计值、本步 `elementLoads`
 *    只是增量 → 显式失败；
 *  - 非静力工况（模态 / 屈曲 / 时程 / 施工阶段）没有可与静力端力配套的
 *    `elementLoads` → 显式失败（反应谱除外，按上面语义跳过）。
 */

import { FRAME3D_LOAD_COMPONENTS } from './model.ts'
import type { AnalysisModel } from './model.ts'
import type { ProjectDocumentV8 } from './document.ts'

/** 作用在一个框架单元上的组合跨间荷载（局部 `u/v/w`，N/m；SAP2000 局部轴）。 */
export interface FrameSpanLoad {
  readonly qu1: number
  readonly qu2: number
  readonly qv1: number
  readonly qv2: number
  readonly qw1: number
  readonly qw2: number
  /**
   * 是否存在派生后的显式单元荷载（不含自重等由端力差推断的残余）。
   *
   * 仅用于结果说明 / 诊断；跨内采样仍以 `qu/qv/qw` 的数值为准。
   */
  readonly explicit: boolean
}

/** 空跨间荷载。 */
export function emptyFrameSpanLoad(): FrameSpanLoad {
  return { qu1: 0, qu2: 0, qv1: 0, qv2: 0, qw1: 0, qw2: 0, explicit: false }
}

/** 组合跨间荷载的结果；`failure` 非空时调用方必须显式跳过该组合。 */
export interface CombinationSpanLoadResult {
  readonly load: FrameSpanLoad
  readonly warnings: readonly string[]
  readonly failure?: string
}

interface IndexedElementLoadEntry {
  readonly index: number
  readonly raw: Readonly<Record<string, unknown>>
}

interface IndexedCaseLoads {
  readonly raw: Readonly<Record<string, unknown>>
  readonly invalidError?: string
  readonly byElement: ReadonlyMap<number, readonly IndexedElementLoadEntry[]>
}

/**
 * 跨间分布荷载 $O(1)$ 查询索引（ADR-0079 A-21）。
 *
 * 设计插件在构件 × 组合 × 单元循环外构建一次并复用，避免每次调用线性扫描
 * 整张 `document.loadCombinations`、`model.cases` 与 `loadCase.elementLoads`
 * 带来的 $O(E^2 \cdot C)$ 性能瓶颈。
 */
export interface SpanLoadIndex {
  readonly casesValid: boolean
  readonly combinationByName: ReadonlyMap<string, ProjectDocumentV8['loadCombinations'][number]>
  readonly caseByName: ReadonlyMap<string, IndexedCaseLoads>
}

const COMPONENT_COUNT = FRAME3D_LOAD_COMPONENTS.length
const AXIAL_COMPONENT = 0
const TRANSVERSE_V_COMPONENT = 1
const TRANSVERSE_W_COMPONENT = 2
const FIRST_DISTRIBUTED_MOMENT_COMPONENT = 3

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null
}

/** 在 IR 工况表里按名字找工况；运行时形状不保证，逐项按记录校验。 */
function findCase(
  cases: readonly unknown[],
  name: string,
): Readonly<Record<string, unknown>> | undefined {
  for (const candidate of cases) {
    if (isRecord(candidate) && candidate['name'] === name) return candidate
  }
  return undefined
}

function indexCaseElementLoads(
  caseName: string,
  loadCase: Readonly<Record<string, unknown>>,
): IndexedCaseLoads {
  const byElement = new Map<number, IndexedElementLoadEntry[]>()
  const rawLoads: unknown = loadCase['elementLoads']
  if (rawLoads === undefined) {
    return { raw: loadCase, byElement }
  }
  if (!Array.isArray(rawLoads)) {
    return {
      raw: loadCase,
      invalidError: `工况 ${JSON.stringify(caseName)} 的 elementLoads 不是数组（${String(rawLoads)}）：无法读取单元分布荷载。`,
      byElement,
    }
  }
  for (const [index, rawLoad] of rawLoads.entries()) {
    const label = `工况 ${JSON.stringify(caseName)} 的 elementLoads[${index}]`
    if (!isRecord(rawLoad)) {
      return {
        raw: loadCase,
        invalidError: `${label} 不是对象（${String(rawLoad)}）：无法读取单元分布荷载。`,
        byElement,
      }
    }
    const element = rawLoad['element']
    if (typeof element !== 'number' || !Number.isInteger(element)) {
      return {
        raw: loadCase,
        invalidError: `${label} 的 element=${String(element)} 不是整数单元 id。`,
        byElement,
      }
    }
    let list = byElement.get(element)
    if (list === undefined) {
      list = []
      byElement.set(element, list)
    }
    list.push({ index, raw: rawLoad })
  }
  return { raw: loadCase, byElement }
}

/**
 * 为一次批量设计验算预构建 `combinationName` 与 `(caseName, elementId)` 的 $O(1)$ 查找表。
 */
export function createSpanLoadIndex(
  document: Pick<ProjectDocumentV8, 'loadCombinations'>,
  model: Pick<AnalysisModel, 'cases'>,
): SpanLoadIndex {
  const combinationByName = new Map<string, ProjectDocumentV8['loadCombinations'][number]>()
  if (Array.isArray(document.loadCombinations)) {
    for (const candidate of document.loadCombinations) {
      if (typeof candidate?.name === 'string' && !combinationByName.has(candidate.name)) {
        combinationByName.set(candidate.name, candidate)
      }
    }
  }
  const casesValid = Array.isArray(model.cases)
  const caseByName = new Map<string, IndexedCaseLoads>()
  if (casesValid) {
    for (const candidate of model.cases as readonly unknown[]) {
      if (!isRecord(candidate)) continue
      const name = candidate['name']
      if (typeof name !== 'string' || caseByName.has(name)) continue
      caseByName.set(name, indexCaseElementLoads(name, candidate))
    }
  }
  return { casesValid, combinationByName, caseByName }
}

/**
 * 求某 `linear-add` 组合作用在某框架单元上的局部跨间荷载。
 *
 * @param document 提供组合定义（`kind` / `factors`）；组合系数是设计输入的一部分。
 * @param model    派生后的分析模型，提供各工况真正施加的 `elementLoads`。
 * @param elementId 目标框架单元（必须是当前构件的一个分段单元）。
 * @param combinationName 组合名。
 * @param index    可选预构建索引（来自 {@link createSpanLoadIndex}），将单次查询降至 $O(1)$。
 */
export function combinationFrameSpanLoad(
  document: Pick<ProjectDocumentV8, 'loadCombinations'>,
  model: Pick<AnalysisModel, 'cases'>,
  elementId: number,
  combinationName: string,
  index?: SpanLoadIndex,
): CombinationSpanLoadResult {
  const warnings: string[] = []
  const empty = emptyFrameSpanLoad()
  const fail = (reason: string): CombinationSpanLoadResult => ({ load: empty, warnings, failure: reason })

  const combination =
    index !== undefined
      ? index.combinationByName.get(combinationName)
      : document.loadCombinations.find((candidate) => candidate.name === combinationName)
  if (combination === undefined) {
    return {
      load: empty,
      warnings: [`组合 ${JSON.stringify(combinationName)} 不在文档 loadCombinations 里；按无线荷载处理`],
    }
  }

  const kind = combination.kind ?? 'linear-add'
  if (kind !== 'linear-add') {
    const reason =
      kind === 'envelope'
        ? 'envelope 组合在分析结果里按分量取绝对值最大的单支（不是完整 ± 包络），' +
          '端力的每个分量可能来自不同工况，不存在与这份端力自洽的单一跨间线荷载场'
        : kind === 'absolute-add'
          ? 'absolute-add 组合逐分量把各工况结果取绝对值后相加，线荷载按系数直接相加' +
            '不再等于端力所对应的荷载状态'
          : kind === 'srss'
            ? 'srss 组合是 √ΣR² 的频域组合，不能落到静力端力/线荷载上'
            : `组合种类 ${kind} 没有可用的线荷载还原语义`
    return fail(
      `组合 ${JSON.stringify(combinationName)} 的种类是 ${kind}：${reason}。` +
        '设计验算要沿杆长按平衡方程积分内力，不能把非线性的组合结果当线性组合' +
        '直接累加线荷载。请改用 linear-add 组合，或对每个分项组合分别设计。',
    )
  }

  const rawFactors: unknown = combination.factors
  if (!isRecord(rawFactors)) {
    return fail(
      `组合 ${JSON.stringify(combinationName)} 的 factors 不是对象（${String(rawFactors)}）：无法读取组合系数。`,
    )
  }
  const factors = Object.entries(rawFactors)
  const casesValid = index !== undefined ? index.casesValid : Array.isArray(model.cases)
  if (factors.length > 0 && !casesValid) {
    return fail(
      `组合 ${JSON.stringify(combinationName)} 引用了工况，但派生模型没有可用的工况表（AnalysisModel.cases）：` +
        '无法确定求解时实际施加的单元分布荷载，也不会退回按文档荷载样式猜测。请重新派生 / 求解。',
    )
  }

  let qu1 = 0
  let qu2 = 0
  let qv1 = 0
  let qv2 = 0
  let qw1 = 0
  let qw2 = 0
  let explicit = false

  for (const [caseName, rawFactor] of factors) {
    if (typeof rawFactor !== 'number' || !Number.isFinite(rawFactor)) {
      return fail(
        `组合 ${JSON.stringify(combinationName)} 的工况 ${JSON.stringify(caseName)} 系数不是有限数` +
          `（${String(rawFactor)}）：无法叠加跨间荷载。`,
      )
    }
    const factor: number = rawFactor
    const indexedCase = index !== undefined ? index.caseByName.get(caseName) : undefined
    const loadCase =
      index !== undefined ? indexedCase?.raw : findCase(model.cases ?? [], caseName)
    if (loadCase === undefined) {
      return fail(
        `组合 ${JSON.stringify(combinationName)} 引用的工况 ${JSON.stringify(caseName)} 不在派生模型的工况表里：` +
          '无法确定求解时实际施加的单元分布荷载。请确认结果与派生模型来自同一次求解。',
      )
    }

    const continuesFrom = loadCase['continuesFrom']
    if (typeof continuesFrom === 'string' && continuesFrom !== '') {
      return fail(
        `组合 ${JSON.stringify(combinationName)} 的工况 ${JSON.stringify(caseName)} 是连续加载链的增量` +
          `（continuesFrom=${JSON.stringify(continuesFrom)}）：它的端力是累计值，elementLoads 却只是本步增量，` +
          '不能按本步荷载还原跨内分布。请改用链末工况单独参与的静力组合，或改用非连续加载的静力工况。',
      )
    }

    const type = loadCase['type']
    if (type === 'response-spectrum') {
      // RSA 工况没有静力 elementLoads；linear-add 组合的静力均值 S 只由静力工况组成，
      // RSA 部分由调用方作为幅值 R 另行叠加。
      continue
    }
    if (type !== 'linear-static' && type !== 'nonlinear-static') {
      return fail(
        `组合 ${JSON.stringify(combinationName)} 引用的工况 ${JSON.stringify(caseName)} 类型是 ` +
          `${String(type)}：只有线性 / 非线性静力工况的 elementLoads 能与静力端力配对还原跨间分布荷载` +
          '（反应谱工况不产生静力 elementLoads）。请检查组合 / 结果来源。',
      )
    }

    let entries: readonly IndexedElementLoadEntry[]
    if (indexedCase !== undefined) {
      if (indexedCase.invalidError !== undefined) {
        return fail(indexedCase.invalidError)
      }
      entries = indexedCase.byElement.get(elementId) ?? []
    } else {
      const rawLoads: unknown = loadCase['elementLoads']
      if (rawLoads === undefined) continue
      if (!Array.isArray(rawLoads)) {
        return fail(
          `工况 ${JSON.stringify(caseName)} 的 elementLoads 不是数组（${String(rawLoads)}）：无法读取单元分布荷载。`,
        )
      }
      const matched: IndexedElementLoadEntry[] = []
      for (const [loadIndex, rawLoad] of rawLoads.entries()) {
        const label = `工况 ${JSON.stringify(caseName)} 的 elementLoads[${loadIndex}]`
        if (!isRecord(rawLoad)) {
          return fail(`${label} 不是对象（${String(rawLoad)}）：无法读取单元分布荷载。`)
        }
        const element = rawLoad['element']
        if (typeof element !== 'number' || !Number.isInteger(element)) {
          return fail(`${label} 的 element=${String(element)} 不是整数单元 id。`)
        }
        if (element === elementId) matched.push({ index: loadIndex, raw: rawLoad })
      }
      entries = matched
    }

    for (const { index: loadIndex, raw: rawLoad } of entries) {
      const label = `工况 ${JSON.stringify(caseName)} 的 elementLoads[${loadIndex}]`

      const rawComponents: unknown = rawLoad['components']
      if (!Array.isArray(rawComponents) || rawComponents.length !== COMPONENT_COUNT) {
        return fail(
          `${label} 的 components 不是 ${COMPONENT_COUNT} 元数组（实际 ${String(rawComponents)}）：` +
            `框架单元的分量约定是 [${FRAME3D_LOAD_COMPONENTS.join(',')}]，无法读取跨间荷载。`,
        )
      }
      const rawRamp: unknown = rawLoad['ramp']
      let ramp: readonly unknown[] | undefined
      if (rawRamp !== undefined) {
        if (!Array.isArray(rawRamp) || rawRamp.length !== COMPONENT_COUNT) {
          return fail(
            `${label} 的 ramp 不是 ${COMPONENT_COUNT} 元数组或与 components 长度不一致` +
              `（实际 ${String(rawRamp)}）：梯形荷载无法按分量对应。`,
          )
        }
        ramp = rawRamp
      }

      const iEnd: number[] = []
      const jEnd: number[] = []
      for (let component = 0; component < COMPONENT_COUNT; component++) {
        const value1 = rawComponents[component]
        if (typeof value1 !== 'number' || !Number.isFinite(value1)) {
          return fail(`${label} 的 components[${component}] 不是有限数（${String(value1)}）。`)
        }
        const value2Raw = ramp === undefined ? value1 : ramp[component]
        if (typeof value2Raw !== 'number' || !Number.isFinite(value2Raw)) {
          return fail(`${label} 的 ramp[${component}] 不是有限数（${String(value2Raw)}）。`)
        }
        iEnd.push(value1)
        jEnd.push(value2Raw)
      }

      for (
        let component = FIRST_DISTRIBUTED_MOMENT_COMPONENT;
        component < COMPONENT_COUNT;
        component++
      ) {
        if (iEnd[component] !== 0 || jEnd[component] !== 0) {
          return fail(
            `${label} 含分布力矩分量（下标 ${component}：mx / my / mz 之一，` +
              `i 端 ${String(iEnd[component])}、j 端 ${String(jEnd[component])}）：` +
              '设计跨内采样只支持 qu / qv / qw，分布力矩无法计入，跳过该组合而不是忽略它。',
          )
        }
      }

      const scaled = (value: number): number => {
        const product = value * factor
        if (!Number.isFinite(product)) {
          throw new Error(
            `${label} 的分量乘组合系数 ${String(factor)} 后不是有限数：荷载数值溢出，无法采样。`,
          )
        }
        return product
      }
      try {
        const qu1Add = scaled(iEnd[AXIAL_COMPONENT] ?? 0)
        const qu2Add = scaled(jEnd[AXIAL_COMPONENT] ?? 0)
        const qv1Add = scaled(iEnd[TRANSVERSE_V_COMPONENT] ?? 0)
        const qv2Add = scaled(jEnd[TRANSVERSE_V_COMPONENT] ?? 0)
        const qw1Add = scaled(iEnd[TRANSVERSE_W_COMPONENT] ?? 0)
        const qw2Add = scaled(jEnd[TRANSVERSE_W_COMPONENT] ?? 0)
        qu1 += qu1Add
        qu2 += qu2Add
        qv1 += qv1Add
        qv2 += qv2Add
        qw1 += qw1Add
        qw2 += qw2Add
        explicit = true
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error))
      }
    }
  }

  for (const [label, value] of [
    ['qu1', qu1],
    ['qu2', qu2],
    ['qv1', qv1],
    ['qv2', qv2],
    ['qw1', qw1],
    ['qw2', qw2],
  ] as const) {
    if (!Number.isFinite(value)) {
      return fail(`组合 ${JSON.stringify(combinationName)} 的跨间荷载 ${label} 累加后不是有限数。`)
    }
  }
  return { load: { qu1, qu2, qv1, qv2, qw1, qw2, explicit }, warnings }
}
