/**
 * 自动组合生成契约 —— "规范怎么把荷载样式变成组合"是插件提供的数据与代码，
 * 核心只提供机制（与 `checks.ts` 的规范验算同一分层，[ADR-0018](../../../docs/adr/0018-norm-checks-as-plugins.md)）。
 *
 * 背景：文档层已经把荷载拆成 `样式 → 工况 → 组合` 三级
 * （[ADR-0020](../../../docs/adr/0020-load-patterns.md)）。手工一条条建组合在两个维度上
 * 都是重复劳动：同一套系数要按每个可变荷载样式各写一遍，换一版规范又要全部重来。
 * SAP2000/ETABS 由"按荷载样式类型自动生成组合"解决这件事；本文件给出同一个能力的
 * 最小契约：
 *
 *  - {@link CombinationGeneratorSpec}：一个生成器（谁、依据哪版规范、怎么生成）；
 *  - {@link CombinationGeneration}：一次生成的结果——组合本身 + 跳过原因 + 不可用原因；
 *  - {@link CombinationGeneratorRegistry}：登记表；
 *  - {@link validateCombinationGeneration}：把生成器的返回值当**不可信输入**校验。
 *
 * ## 三条必须保持的决定
 *
 * ### 一、`generate` 是纯函数：只吃 `ProjectDocumentV8`
 *
 * 生成器**不读 store、不写文档、不抛业务异常**。理由不是洁癖：
 *
 *  - 它要能被 CLI、工具表与界面三处复用（ADR-0016），那三处没有同一个 store；
 *  - 纯函数才能拿"一份文档"直接对拍——把文档换成手写 JSON，结果必须一模一样；
 *  - 生成过程由调用方**一次可撤销编辑**写入（见 `StructAnalysisService.generateCombinations`），
 *    生成器自己写文档就会绕过撤销栈，产生"用户撤销不了"的组合。
 *
 * 因此本文件不 import 任何 store / cordis 类型：注册表与契约都能脱离运行时被驱动。
 *
 * ### 二、`notes` 与 `problems` 是两种不同的事实，不许合并
 *
 * | 字段 | 回答的问题 | 调用方处置 |
 * |---|---|---|
 * | `notes` | 这次**少生成了什么、为什么**（缺单样式工况、某类系数本期没有） | 附在结果里如实展示，照常写入已生成的组合 |
 * | `problems` | 这次生成**整体不可用**（例如一条恒载样式都没有） | **一条都不写**，把原因原样报给用户 |
 *
 * 把"跳过一条组合"塞进 `problems` 会让"只少了一条"变成"整批失败"；
 * 反过来把"没有恒载"塞进 `notes` 会让用户拿到一个空组合集却不知道为什么。
 *
 * ### 三、`problems` 非空时调用方**不写半套组合**
 *
 * 自动组合是"一次命令"：用户按下生成，要么拿到整套组合，要么什么都没发生。
 * 写进去一半再报错，用户撤销时还得判断"哪几条是刚才生成的"——这正是
 * 编辑事务边界要消灭的东西（ADR-0016 §事务边界）。
 *
 * ## 与"包络""抗震组合"的边界
 *
 * 包络属于**结果层**（ADR-0020 §九），不是生成器的产物；本契约只产出文档层的
 * `DocumentLoadCombination`。抗震组合需要地震作用本身，本期不在生成范围内。
 */

import { createDisposable } from '@building-in-one/bio-core'
import type { Disposable } from '@building-in-one/bio-core'

import {
  COMBINATION_CATEGORIES,
  COMBINATION_KINDS,
  COMBINATION_RESPONSE_SPECTRUM_RULES,
  isCombinationCategory,
  isCombinationResponseSpectrumRule,
} from './document.ts'
import {
  documentResponseSpectrumCaseDirections,
  responseSpectrumRuleIssues,
} from './combination-response-spectrum-rule.ts'
import type { ResponseSpectrumRuleSource } from './combination-response-spectrum-rule.ts'
import type {
  DocumentLoadCombination,
  DocumentLoadCase,
  ProjectDocumentV8,
} from './document.ts'

/**
 * 一次组合生成的结果。
 *
 * v4 的组合**没有实体 id**（ADR-0024 §4）：组合按名字索引，`factors` 是
 * "工况名 → 系数"的对象。生成器只回答"该有哪些组合"，不负责发号。
 */
export interface CombinationGeneration {
  /**
   * 生成的组合。
   *
   * 顺序就是写入顺序，也是界面上"这次生成了什么"的展示顺序；同样输入必须给同样顺序，
   * 否则每次生成出来的组合排列不同，diff 与审查都没法做。
   */
  readonly combinations: readonly DocumentLoadCombination[]
  /**
   * 生成过程中跳过的原因（缺某种荷载、无法确定系数、没有对应的单样式工况……）。
   *
   * **必须可读**：用户看到的是"为什么少了几条组合"，不是错误码。
   * 空数组表示"该生成的都生成了，没有跳过"。
   */
  readonly notes: readonly string[]
  /**
   * 无法生成的情况（例如没有任何恒载样式）。
   *
   * **非空表示本次生成整体不可用**：调用方必须拒绝写入（一条都不写），
   * 把清单原样报给用户。只跳过个别组合的原因属于 {@link notes}。
   */
  readonly problems: readonly string[]
}

/**
 * 一个自动组合生成器。
 *
 * 由规范插件（`bio-plugin-norm-*`）提供，登记进 `ctx.structCombinationGenerators`；
 * 核心不认识任何具体规范，只负责按 id 取生成器、调用 `generate`、把结果写进文档。
 */
export interface CombinationGeneratorSpec {
  /** 全局唯一标识，如 `gb50068-auto`。 */
  readonly id: string
  /** 界面与计算书里显示的名字，如 `GB 50068 自动组合`。 */
  readonly label: string
  /** 规范标识，如 `GB 50068-2018`。 */
  readonly code: string
  /** 版本/修订号，如 `2018`。写进生成结果的溯源（由调用方转述）。 */
  readonly codeVersion: string
  /**
   * 从文档生成组合（不含 id，由调用方分配）。
   *
   * **必须是纯函数**：
   *
   *  - 不读 store、不写文档、不读全局状态——同样的 `doc` 必须给同样的结果；
   *  - 不抛业务异常：没有恒载、缺工况、系数无法确定都写进 `notes` / `problems`；
   *  - 返回的组合必须能被 `validateCombinationGeneration` 接受
   *    （非空名字、合法 `kind`、至少一个分项、`caseId` 存在、系数有限且不重复）。
   *
   * 生成器**不得**自己给组合发 id，也不得返回"占位 id"：id 由调用方统一分配。
   */
  generate(doc: ProjectDocumentV8): CombinationGeneration
}

/**
 * 自动组合生成器注册表。
 *
 * 与 `CheckRegistry` 同构：规范插件登记生成器，编排层按 id 取用；
 * 注册表本身不认识任何规范，也不做"按规范自动挑一个"的猜测。
 */
export interface CombinationGeneratorRegistry {
  /**
   * 登记一个生成器。
   *
   * @throws 同一 `id` 已被登记时抛出——两个生成器共用一个 id，按 id 取用会
   *         静默落到其中之一，生成结果与用户选择的规范对不上。
   *         要替换实现必须先注销旧的。
   */
  register(spec: CombinationGeneratorSpec): Disposable

  /** 全部已登记生成器，**按登记顺序**（也是界面列出的顺序）。 */
  list(): readonly CombinationGeneratorSpec[]

  /** 按 id 查询当前登记的生成器。 */
  get(id: string): CombinationGeneratorSpec | undefined

  /** 该 id 是否已登记（不取值时用）。 */
  has(id: string): boolean
}

/**
 * 自动组合生成器注册表的默认实现。
 *
 * `Map` 保序，`list()` 直接返回注册顺序；返回的是副本（`[...values()]`），
 * 调用方改不动注册表内部结构。
 */
export class CombinationGeneratorRegistryImpl implements CombinationGeneratorRegistry {
  readonly #specs = new Map<string, CombinationGeneratorSpec>()

  register(spec: CombinationGeneratorSpec): Disposable {
    if (this.#specs.has(spec.id)) {
      throw new Error(
        `组合生成器已登记: ${spec.id}。` +
          '同一 id 只能对应一个实现；请先注销旧实现，或给新实现换一个 id。',
      )
    }
    this.#specs.set(spec.id, spec)
    return createDisposable(() => {
      this.#specs.delete(spec.id)
    })
  }

  list(): readonly CombinationGeneratorSpec[] {
    return [...this.#specs.values()]
  }

  get(id: string): CombinationGeneratorSpec | undefined {
    return this.#specs.get(id)
  }

  has(id: string): boolean {
    return this.#specs.has(id)
  }
}

/**
 * 校验一次生成结果是否符合契约；**返回问题清单，不抛异常**。
 *
 * 生成器是插件代码，它的返回值在边界上就是**运行时不可信输入**——TypeScript 只约束
 * 写了本仓库类型的地方，插件可能返回 `null`、`NaN` 系数、悬空的 `caseId`。
 * 这条函数与 `validateProjectDocument` 同一立场：看见坏数据要"报问题并继续"，
 * 让调用方在**写文档之前**拒绝，而不是等 `addCombination` 抛一个只有半条线索的错误。
 *
 * 检查项（顺序稳定，便于测试与阅读）：
 *
 *  1. 顶层 `combinations` / `notes` / `problems` 是不是数组、`notes`/`problems` 的项是不是字符串；
 *  2. 每条组合的 `name` 非空、`kind` 是 `COMBINATION_KINDS` 之一；
 *  3. `factors` 非空；每个键是文档里存在的工况名；系数有限且非零。
 *
 * 只读 `document.loadCases`：生成器不依赖 store，校验器也不需要。
 *
 * @param generation 生成器的返回值（按未知值处理）
 * @param document 生成所依据的文档（用于判断工况名是否存在）
 */
export function validateCombinationGeneration(
  generation: unknown,
  document: Pick<ProjectDocumentV8, 'loadCases'>,
): readonly string[] {
  const problems: string[] = []
  if (typeof generation !== 'object' || generation === null || Array.isArray(generation)) {
    return ['生成器返回的不是 CombinationGeneration 对象；它必须返回 { combinations, notes, problems }。']
  }

  const record = generation as Record<string, unknown>
  const combinations = record['combinations']
  const notes = record['notes']
  const declaredProblems = record['problems']

  if (!Array.isArray(combinations)) {
    problems.push('生成器的 combinations 必须是数组。')
  }
  for (const [field, value] of [
    ['notes', notes],
    ['problems', declaredProblems],
  ] as const) {
    if (!Array.isArray(value)) {
      problems.push(`生成器的 ${field} 必须是字符串数组（实际 ${describeValue(value)}）。`)
      continue
    }
    for (const [index, item] of value.entries()) {
      if (typeof item !== 'string' || item.trim().length === 0) {
        problems.push(`${field}[${index}] 必须是非空字符串（实际 ${describeValue(item)}）。`)
      }
    }
  }

  const cases = Array.isArray(document?.loadCases) ? document.loadCases : []
  const caseByName = new Map<string, DocumentLoadCase>()
  for (const loadCase of cases) {
    if (typeof loadCase?.name === 'string' && loadCase.name.length > 0 && !caseByName.has(loadCase.name)) {
      caseByName.set(loadCase.name, loadCase)
    }
  }
  const caseNames = new Set(caseByName.keys())

  if (Array.isArray(combinations)) {
    for (const [index, combination] of combinations.entries()) {
      problems.push(...combinationProblems(combination, index, caseNames, caseByName))
    }
  }

  return problems
}

/** 一条组合的契约问题；`index` 用于让消息指到具体条目。 */
function combinationProblems(
  combination: unknown,
  index: number,
  caseNames: ReadonlySet<string>,
  caseByName: ReadonlyMap<string, DocumentLoadCase>,
): readonly string[] {
  const position = `combinations[${index}]`
  if (typeof combination !== 'object' || combination === null || Array.isArray(combination)) {
    return [`${position} 必须是对象（实际 ${describeValue(combination)}）。`]
  }
  const record = combination as Record<string, unknown>
  const problems: string[] = []

  const name = record['name']
  if (typeof name !== 'string' || name.trim().length === 0) {
    problems.push(`${position}.name 必须是非空字符串（实际 ${describeValue(name)}）。`)
  }

  const kind = record['kind']
  if (
    typeof kind !== 'string' ||
    !COMBINATION_KINDS.some((candidate) => candidate === kind)
  ) {
    problems.push(
      `${position}.kind 必须是 ${COMBINATION_KINDS.join(' / ')} 之一（实际 ${describeValue(kind)}）。`,
    )
  }

  const category = record['category']
  if (category !== undefined && !isCombinationCategory(category)) {
    problems.push(
      `${position}.category 必须是 ${COMBINATION_CATEGORIES.join(' / ')} 之一（实际 ${describeValue(category)}）。`,
    )
  }

  const rule = record['responseSpectrumRule']
  if (rule !== undefined && !isCombinationResponseSpectrumRule(rule)) {
    problems.push(
      `${position}.responseSpectrumRule 必须是 ${COMBINATION_RESPONSE_SPECTRUM_RULES.join(' / ')} 之一（实际 ${describeValue(rule)}）。`,
    )
  }

  const factors = record['factors']
  if (typeof factors !== 'object' || factors === null || Array.isArray(factors)) {
    problems.push(
      `${position}.factors 必须是"工况名 → 系数"的对象（实际 ${describeValue(factors)}）；` +
        '空组合会在结果里静默消失。',
    )
    return problems
  }
  const factorRecord = factors as Record<string, unknown>
  const entries = Object.entries(factorRecord)
  if (entries.length === 0) {
    problems.push(`${position}.factors 必须至少有一个分项；空组合会在结果里静默消失。`)
    return problems
  }
  for (const [caseName, coefficient] of entries) {
    const factorPosition = `${position}.factors[${JSON.stringify(caseName)}]`
    if (caseName.trim().length === 0) {
      problems.push(`${position}.factors 含空工况名。`)
    } else if (!caseNames.has(caseName)) {
      problems.push(
        `${factorPosition} 指向的工况不在文档里；` +
          '请先生成该工况，或让生成器跳过引用它的组合。',
      )
    }
    if (typeof coefficient !== 'number' || !Number.isFinite(coefficient)) {
      problems.push(
        `${factorPosition} 必须是有限数值（实际 ${describeValue(coefficient)}）。`,
      )
    } else if (coefficient === 0) {
      problems.push(
        `${factorPosition}=0 等于不参与组合，会在结果里静默消失；` +
          '不参与的工况应当从 factors 里删掉。',
      )
    }
  }

  if (rule !== undefined && isCombinationResponseSpectrumRule(rule)) {
    const rsaSources: ResponseSpectrumRuleSource[] = []
    for (const [caseName, coefficient] of entries) {
      const loadCase = caseByName.get(caseName)
      if (loadCase?.type !== 'response-spectrum') continue
      const directions = documentResponseSpectrumCaseDirections(loadCase.spec)
      rsaSources.push({
        name: caseName,
        ...(typeof coefficient === 'number' ? { factor: coefficient } : {}),
        directions,
      })
    }
    const label = typeof name === 'string' && name.trim() !== '' ? `组合「${name}」` : position
    for (const ruleIssue of responseSpectrumRuleIssues(
      label,
      typeof kind === 'string' ? kind : undefined,
      rule,
      rsaSources,
    )) {
      problems.push(`${position}.responseSpectrumRule（${ruleIssue.code}）：${ruleIssue.message}`)
    }
  }

  return problems
}

/**
 * 安全地把未知值写成可读文本：`String` / `JSON.stringify` 对畸形对象可能抛。
 * 与 `document.ts` 的 `describeUnknown` 同口径，但在本文件独立一份，
 * 避免把契约包内部的工具函数互相 import 成环。
 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/**
 * 找"只引用这一个样式、系数为 1"的工况，返回**工况名**。
 *
 * 组合引用的是**工况名**，所以自动生成必须先有一个"每种样式一条、系数为 1"的
 * 工况约定。这不是新增限制：v3 → v4 的夹具与 SAP2000 的
 * `Load Pattern → Load Case` 都是同样的一一对应。
 *
 * 为什么不去猜"引用多个样式但其中一个是 1"的工况：那会把"系数 1 的样式"
 * 与"同工况里别的样式"混在一起，生成出来的组合会在用户不知情时多带荷载。
 * 找不到就返回 `undefined`，由调用方写 `notes` 并跳过——不确定的事不编。
 *
 * 导出给规范插件使用，而不是让每个生成器各写一份查找逻辑。
 */
export function findSinglePatternCase(
  loadCases: readonly DocumentLoadCase[],
  patternName: string,
): string | undefined {
  if (!Array.isArray(loadCases)) return undefined
  for (const loadCase of loadCases) {
    const refs = Array.isArray(loadCase.loads) ? loadCase.loads : []
    if (refs.length !== 1) continue
    const ref = refs[0]
    if (ref === undefined) continue
    if (ref.pattern !== patternName) continue
    // `factor` 缺省即 1；显式给了就必须恰好是 1（0.9/1.1 说明这是"折减工况"，
    // 引用它生成组合会把折减算两次）。
    if (ref.factor !== undefined && ref.factor !== 1) continue
    return loadCase.name
  }
  return undefined
}
