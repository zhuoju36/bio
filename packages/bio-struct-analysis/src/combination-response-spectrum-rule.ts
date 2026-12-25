/**
 * 含 RSA 的组合级合成规则（`DocumentLoadCombination.responseSpectrumRule`）
 * 的**共享校验**：文档校验器、IR 校验器与 store 写入口共用这一份判定，
 * 不在三处各写一套（AGENTS.md §3：同一规则只能有一个定义）。
 *
 * 纯函数，不依赖求解器；只回答"这条规则声明是否与组合的形状 / 来源方向相容"。
 * 数值合成在 `result-combination.ts`。
 */

import {
  COMBINATION_RESPONSE_SPECTRUM_RULES,
  isCombinationResponseSpectrumRule,
} from './document.ts'

/** 一个被组合引用的 RSA 来源及其方向（0=X / 1=Y / 2=Z）。 */
export interface ResponseSpectrumRuleSource {
  readonly name: string
  /** 组合对该来源的方向系数（未折减的基准系数；0.85 由规则自身施加，不要先乘入）。 */
  readonly factor?: number
  /**
   * 该来源包含的方向。
   *
   * 文档层来自 `spec.directions`（缺省 = 仅 X）；结果层来自
   * `byDirection` / `directionalFactors`。`undefined` 或空数组 = 无法判定
   * 方向信息（旧结果或畸形输入），对需要方向的规则按不满足条件处理。
   */
  readonly directions: readonly number[] | undefined
}

export interface ResponseSpectrumRuleIssue {
  readonly code: string
  readonly message: string
}

const DIR_LABELS = ['X', 'Y', 'Z'] as const

function dirLabels(directions: readonly number[]): string {
  return directions.map((dir) => DIR_LABELS[dir] ?? `dir=${dir}`).join('、')
}

/** 把 `spec.directions` / `directionalFactors` 里的方向编号归一成可读列表。 */
export function normalizeResponseSpectrumDirections(
  raw: unknown,
): readonly number[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) return undefined
  const dirs: number[] = []
  for (const entry of raw) {
    const dir =
      typeof entry === 'object' && entry !== null && !Array.isArray(entry)
        ? (entry as { readonly dir?: unknown }).dir
        : undefined
    if (dir === 0 || dir === 1 || dir === 2) dirs.push(dir)
  }
  return dirs
}

/**
 * 反应谱工况（文档层）的方向表：缺省 `spec.directions` 时按既有行为是仅 X。
 *
 * 返回 `[]` 表示方向信息无法判定（畸形 / 空数组），调用方不把它当成"没有方向"。
 */
export function documentResponseSpectrumCaseDirections(spec: unknown): readonly number[] {
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return []
  const directions = (spec as { readonly directions?: unknown }).directions
  if (directions === undefined) return [0]
  if (!Array.isArray(directions) || directions.length === 0) return []
  const dirs: number[] = []
  for (const entry of directions) {
    const dir =
      typeof entry === 'object' && entry !== null && !Array.isArray(entry)
        ? (entry as { readonly dir?: unknown }).dir
        : undefined
    if (dir === 0 || dir === 1 || dir === 2) dirs.push(dir)
  }
  return dirs
}

function singleDirectionProblem(
  rule: 'srss' | 'srss-0.85',
  source: ResponseSpectrumRuleSource,
): ResponseSpectrumRuleIssue | undefined {
  const directions = source.directions
  if (directions === undefined || directions.length === 0) {
    return {
      code: 'combination-response-spectrum-rule-direction-unknown',
      message:
        `RSA 工况「${source.name}」缺少可判定的方向信息（文档 spec.directions / 结果 ` +
        'byDirection 或 directionalFactors）：无法确认它是否只含一个方向，' +
        `不能按 ${rule} 合成。请重新求解该 RSA 工况（或补齐 directions）后再组合。`,
    }
  }
  if (directions.length > 1) {
    return {
      code: 'combination-response-spectrum-rule-direction-multi',
      message:
        `RSA 工况「${source.name}」包含多个方向（${dirLabels(directions)}）：单个 RSA ` +
        '工况的 combined 是各方向幅值的 L1 线性叠加，不是正交 SRSS；' +
        `用它作为 ${rule} 的来源会把"先 L1 再 SRSS"当成规范的方向组合。` +
        '请把方向拆成独立的 RSA 工况（每工况只含一个方向），再在组合里用 srss / srss-0.85 合成。',
    }
  }
  return undefined
}

/**
 * 校验组合级 RSA 合成规则。
 *
 * 返回空数组 = 合法（包括"未给规则"的缺省情形）。规则缺失时不校验任何方向，
 * 保证旧文档 / 旧组合行为不变。
 */
export function responseSpectrumRuleIssues(
  combinationName: string,
  kind: unknown,
  rule: unknown,
  sources: readonly ResponseSpectrumRuleSource[],
): readonly ResponseSpectrumRuleIssue[] {
  if (rule === undefined) return []
  const label = `组合 ${JSON.stringify(combinationName)}`
  if (!isCombinationResponseSpectrumRule(rule)) {
    return [
      {
        code: 'combination-response-spectrum-rule-unknown',
        message:
          `${label} 的 responseSpectrumRule=${JSON.stringify(rule)} 不被本程序识别；` +
          `可用值：${COMBINATION_RESPONSE_SPECTRUM_RULES.join(' / ')}（或省略 = linear-sum-abs）。`,
      },
    ]
  }
  const issues: ResponseSpectrumRuleIssue[] = []
  if (kind !== 'linear-add') {
    issues.push({
      code: 'combination-response-spectrum-rule-not-linear-add',
      message:
        `${label} 的 kind=${String(kind)} 却声明了 responseSpectrumRule=${rule}：` +
        '该规则只用于含 RSA 来源的 linear-add 组合；其它 kind 引用 RSA 的语义未定义。' +
        '请把组合改成 linear-add，或删除 responseSpectrumRule。',
    })
  }
  if (sources.length === 0) {
    issues.push({
      code: 'combination-response-spectrum-rule-without-response-spectrum',
      message:
        `${label} 声明了 responseSpectrumRule=${rule}，但没有任何 RSA（response-spectrum）来源：` +
        '该规则只对含 RSA 的 linear-add 组合有意义。请从组合里移除该字段（纯静力组合不需要它），' +
        '或把 RSA 工况加入组合。',
    })
  }
  if (kind !== 'linear-add' || sources.length === 0) return issues

  if (rule === 'srss' || rule === 'srss-0.85') {
    for (const source of sources) {
      const problem = singleDirectionProblem(rule, source)
      if (problem !== undefined) issues.push(problem)
    }
  }

  if (rule === 'srss') {
    // 正交独立 SRSS 假设各方向分量互为正交方向；同方向多个 RSA 工况按 SRSS 合成在物理上重复计数（ADR-0079 A-22）。
    const seenByDir = new Map<number, string>()
    for (const source of sources) {
      if (source.directions === undefined || source.directions.length !== 1) continue
      const dir = source.directions[0]
      if (dir === undefined) continue
      const previous = seenByDir.get(dir)
      if (previous !== undefined) {
        issues.push({
          code: 'combination-response-spectrum-rule-direction-duplicate',
          message:
            `${label} 使用 srss（正交方向 SRSS），但 RSA 来源「${previous}」与「${source.name}」` +
            `均为 ${DIR_LABELS[dir] ?? String(dir)} 向：正交 SRSS 要求各来源方向互异（X / Y / Z 至多各一条）。` +
            '请去掉同向重复来源，或拆分为独立组合。',
        })
      } else {
        seenByDir.set(dir, source.name)
      }
    }
  }

  if (rule === 'srss-0.85') {
    if (sources.length !== 2) {
      issues.push({
        code: 'combination-response-spectrum-rule-source-count',
        message:
          `${label} 使用 srss-0.85（双向 0.85 SRSS），要求恰好两个 RSA 来源` +
          `（一个 X 向、一个 Y 向），实际 ${sources.length} 个` +
          `${sources.length === 0 ? '' : `（${sources.map((source) => `「${source.name}」`).join('、')}）`}。` +
          '请把双向地震拆成两条单方向 RSA 工况并只引用这两条；三向正交 SRSS 请改用 srss 规则。',
      })
    }
    const dirs = sources
      .map((source) => source.directions)
      .filter((value): value is readonly number[] => value !== undefined && value.length === 1)
      .map((value) => value[0])
    if (sources.length === 2 && dirs.length === 2) {
      const horizontal = dirs.every((dir) => dir === 0 || dir === 1)
      if (!horizontal) {
        issues.push({
          code: 'combination-response-spectrum-rule-direction-type',
          message:
            `${label} 使用 srss-0.85（双向水平地震），但来源方向为 ` +
            `${dirs.map((dir) => (dir === undefined ? '?' : DIR_LABELS[dir] ?? String(dir))).join(' / ')}：` +
            '该规则只允许一个 X 向与一个 Y 向。请把水平双向拆成独立 RSA 工况，' +
            '竖向（Z）分量放入单独的 srss 组合或按规范另行处理。',
        })
      } else if (dirs[0] === dirs[1]) {
        issues.push({
          code: 'combination-response-spectrum-rule-direction-pair',
          message:
            `${label} 使用 srss-0.85（双向 0.85 SRSS），但两个 RSA 来源都是 ` +
            `${DIR_LABELS[dirs[0] ?? 0]} 向：必须一个 X 向、一个 Y 向，不能同向。` +
            '请把另一水平方向也建成独立 RSA 工况，并让组合只引用这两条。',
        })
      }
    }
    // factors 是**未折减**的方向幅值；0.85 由规则自身施加。两个水平方向
    // 必须取同一基准系数，否则等于把 0.85 预先塞进一个方向的 factors，规则
    // 会再乘一次，结果系统性偏小。允许 ± 号不同（绝对值按系数参与包络）。
    if (sources.length === 2) {
      const first = sources[0]?.factor
      const second = sources[1]?.factor
      if (
        typeof first === 'number' &&
        typeof second === 'number' &&
        Number.isFinite(first) &&
        Number.isFinite(second) &&
        Math.abs(Math.abs(first) - Math.abs(second)) >
          1e-12 * Math.max(1, Math.abs(first), Math.abs(second))
      ) {
        issues.push({
          code: 'combination-response-spectrum-rule-factor-pair',
          message:
            `${label} 使用 srss-0.85（双向 0.85 SRSS），但两个 RSA 来源的系数 ` +
            `|f| 分别为 ${Math.abs(first)} 与 ${Math.abs(second)}：双向水平地震的两个方向` +
            '必须使用同一基准系数，且 factors 是**未折减**的方向幅值——0.85 由规则自身施加，' +
            '请不要先把 0.85 乘进 factors（例如基准 1.4 应写 {X: 1.4, Y: 1.4}，而不是 {X: 1.4, Y: 1.19}）。',
        })
      }
    }
  }
  return issues
}
