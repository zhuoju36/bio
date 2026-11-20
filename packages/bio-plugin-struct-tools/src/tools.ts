/**
 * 结构编排的工具表（ADR-0016）。
 *
 * 把 `ctx.structAnalysis` 的编排能力暴露成**模型与脚本可调用**的三个工具：
 * `struct.run`（跑一遍）、`struct.check`（规范验算）、`struct.query_result`（查当前结果状态）。
 *
 * ## 这里**不含**结构计算
 *
 * 检查、派生、选求解器、求解、验算全在编排服务里（ADR-0017 §十）。
 * 本文件只做三件事：
 *
 *  1. **参数校验**——交给工具契约的 DSL（`defineTool` 的参数表）；
 *  2. **结果摘要**——位移/反力是几万个数，模型需要的是"每个工况的最大值"，
 *     而不是整条 `Float64Array`（既塞不下上下文，也没法读）；
 *  3. **可操作错误**——"还没求解"就告诉它先 `struct.run`，"结果过期"就说明
 *     为什么不能拿旧结果凑合；编排层拒绝的消息**原样透传**（并发、工况名拼错、
 *     未登记的验算 id 都已自带修法，改写只会丢信息）。
 *
 * ## 三个工具都是 `impact: 'read'`
 *
 * 它们不改文档：`run` 是幂等重算（结果不入文档，ADR-0017 §一），
 * `check` 只读结果，`query_result` 只读状态。因此**都不需要确认闸门**——
 * 确认只该为"用户拿不回来的操作"而弹（ADR-0016 §八）。
 *
 * ## 一条刻意的取舍：不返回原始数组
 *
 * `cases[].maxDisplacement` / `maxReaction` 只给"绝对值最大的那个分量"及其下标。
 * 结果数组是**按自由度扁平排列**的（`SolveResult` 只说"全局位移"，没说布局），
 * 工具层拿不到 `model.dofs`，因此不按平动/转动拆开算——那会引入一个
 * 编排层没有承诺的下标假设。`componentIndex` 原样给出，调用方知道自由度时
 * （例如 6 自由度刚架）可自行判断它是平动还是转动分量。
 */

import { defineTool } from '@zhuoju36/bio-sdk'
import type { ToolDescriptor } from '@zhuoju36/bio-sdk'
import { summarizeChecks } from '@zhuoju36/bio-struct-analysis'
import type { CheckResult, CheckSummary, CaseResult } from '@zhuoju36/bio-struct-analysis'
import type { AnalysisRun, StructAnalysisService } from '@zhuoju36/bio-plugin-struct-workbench'

/* ────────────────────────────── 依赖 ────────────────────────────── */

/**
 * 工具表的依赖：**只要编排服务面**。
 *
 * 刻意不接收文档、注册表或求解器：工具层若自己持有这些东西，
 * "结果对应哪份输入"就会出现第二个答案，而过期判定恰恰只该由编排层回答。
 */
export interface StructToolDeps {
  readonly analysis: StructAnalysisService
}

/* ────────────────────────────── 常量 ────────────────────────────── */

/**
 * 结果数组里平动/转动分量混排，单位**随下标变化**。
 *
 * 不给"m"或"rad"中的某一个：工具层不知道每结点自由度数（见文件头取舍），
 * 硬写一个单位会把转动分量说成米——这比不给单位更危险。
 */
const DISPLACEMENT_UNIT = 'm/rad'
const REACTION_UNIT = 'N/N·m'

/** 错误消息里"先跑一次"的统一说法；两处提示用同一个词，避免模型对不上。 */
const RUN_TOOL = 'struct.run'

/* ────────────────────────────── 极值摘要 ────────────────────────────── */

/** 一个分量极值：下标原样给出，单位由调用方按自由度解释。 */
interface ComponentExtremum {
  readonly value: number
  readonly componentIndex: number
}

/** 极值的求取结果：要么给出极值，要么给出**为什么给不出**。 */
interface ExtremumResult {
  readonly extremum?: ComponentExtremum
  /** 缺数组 / 空数组 / 含非有限值时的可读原因；正常时缺省。 */
  readonly problem?: string
}

/**
 * 求扁平结果数组里绝对值最大的分量。
 *
 * 三条刻意规则：
 *
 *  - **缺数组与空数组都要说明**，不能当成 0：0 是一个合法位移
 *    （完全约束的结点），"没算"与"不动"必须可区分；
 *  - 出现 `NaN` / `Infinity` 时**不给极值**：数组里混入非有限值说明结果本身
 *    不可信，跳过它再报一个"看起来正常"的最大值，等于把坏结果洗白；
 *  - 越界下标不读（`noUncheckedIndexedAccess` 已要求判 `undefined`），
 *    畸形数组宁可少读一个分量，也不抛 TypeError。
 */
function maxAbsComponent(
  values: Float64Array | undefined | null,
  label: '位移' | '反力',
): ExtremumResult {
  if (values === undefined || values === null) {
    return { problem: `该工况没有${label}结果（求解器未返回数组）` }
  }
  if (values.length === 0) {
    return { problem: `${label}数组为空` }
  }

  let maximum = -1
  let index = -1
  let nonFinite = 0
  for (let position = 0; position < values.length; position++) {
    const value = values[position]
    if (value === undefined) continue
    if (!Number.isFinite(value)) {
      nonFinite += 1
      continue
    }
    const magnitude = Math.abs(value)
    if (magnitude > maximum) {
      maximum = magnitude
      index = position
    }
  }

  if (nonFinite > 0) {
    return {
      problem: `${label}数组含 ${nonFinite} 个非有限值（NaN/Infinity），结果本身不可信，不给出最大值`,
    }
  }
  if (index < 0) {
    return { problem: `${label}数组没有可用的有限数值` }
  }
  return { extremum: { value: maximum, componentIndex: index } }
}

/** 一个工况的摘要。字段缺省 = "给不出"，原因写在 `note` 里。 */
interface CaseSummary {
  caseName: string
  maxDisplacement?: { value: number; componentIndex: number; unit: string }
  maxReaction?: { value: number; componentIndex: number; unit: string }
  note?: string
}

/**
 * 逐工况归纳摘要。
 *
 * 工况顺序按 `SolveResult.cases` 的键序（求解器给的顺序）：编排层没有重排，
 * 工具层也不该重排——"同一个模型两次导出的工况顺序不同"会让 diff 失去意义。
 */
function summarizeCases(run: AnalysisRun): readonly CaseSummary[] {
  // 类型上 `cases` 必有；第三方求解器的畸形结果不保证，退化成"没有工况"
  // 而不是 `Object.entries(null)` 的 TypeError。
  const cases: Readonly<Record<string, CaseResult>> = run.result.cases ?? {}
  const summaries: CaseSummary[] = []

  for (const [caseName, caseResult] of Object.entries(cases)) {
    const displacement = maxAbsComponent(caseResult.displacements, '位移')
    const reaction = maxAbsComponent(caseResult.reactions, '反力')
    const problems = [displacement.problem, reaction.problem].filter(
      (problem): problem is string => problem !== undefined,
    )

    summaries.push({
      caseName,
      ...(displacement.extremum === undefined
        ? {}
        : {
            maxDisplacement: {
              value: displacement.extremum.value,
              componentIndex: displacement.extremum.componentIndex,
              unit: DISPLACEMENT_UNIT,
            },
          }),
      ...(reaction.extremum === undefined
        ? {}
        : {
            maxReaction: {
              value: reaction.extremum.value,
              componentIndex: reaction.extremum.componentIndex,
              unit: REACTION_UNIT,
            },
          }),
      ...(problems.length === 0 ? {} : { note: problems.join('；') }),
    })
  }

  return summaries
}

/** 跑一遍之后给模型看的一句话结论。 */
function describeRun(
  run: AnalysisRun,
  cases: readonly CaseSummary[],
  stale: boolean,
): string {
  const parts: string[] = [
    `已求解 ${cases.length} 个工况/组合（求解器 ${run.solverId}，耗时 ${run.elapsedMs} ms，inputHash ${run.inputHash}）`,
  ]
  if (run.caseName !== undefined) {
    parts.push(`本次只解了工况「${run.caseName}」`)
  }
  if (run.skippedCombinations !== undefined) {
    parts.push(
      `已跳过 ${run.skippedCombinations.length} 个荷载组合（它们引用了未求解的工况，` +
        '明细见 skippedCombinations，不是静默丢弃）',
    )
  }
  if (cases.length === 0) {
    parts.push('结果里没有任何工况：求解器没有返回工况结果，不能据此认为"没有位移/反力"')
  }
  if (cases.some((item) => item.maxDisplacement === undefined || item.maxReaction === undefined)) {
    parts.push('部分工况给不出位移/反力最大值，原因见各工况的 note')
  }
  if (stale) {
    // 正常不可能发生（run 刚成功、期间文档不可编辑）；真发生时如实报告，
    // 不假装结果有效——这正是 ADR-0017 §一 要守的那条线。
    parts.push('⚠️ 返回时结果已被判定为过期，请重新调用 struct.run')
  }
  return `${parts.join('；')}。`
}

/* ────────────────────────────── 验算摘要 ────────────────────────────── */

/** 一条判据的可读投影（只带模型用得上的字段，不复制 inputs/目标树）。 */
interface CheckItemSummary {
  checkId: string
  criterion: string
  verdict: 'pass' | 'fail' | 'skipped'
  skipReason?: string
  demand?: number
  capacity?: number
  unit?: string
  caseName?: string
}

function toCheckItem(result: CheckResult): CheckItemSummary {
  return {
    checkId: result.checkId,
    criterion: result.criterion,
    verdict: result.verdict,
    ...(result.skipReason === undefined ? {} : { skipReason: result.skipReason }),
    ...(result.demand === undefined ? {} : { demand: result.demand }),
    ...(result.capacity === undefined ? {} : { capacity: result.capacity }),
    ...(result.unit === undefined ? {} : { unit: result.unit }),
    ...(result.caseName === undefined ? {} : { caseName: result.caseName }),
  }
}

/**
 * 验算结论的一句话说明。
 *
 * 这里是"没算 ≠ 通过"（ADR-0018 §八）在工具层的落点：
 *
 *  - 零规格 → **明确写"未配置规范验算"**，绝不渲染成通过；
 *  - 全部跳过 → **写"全部跳过"并列出原因**，同样不构成通过；
 *  - 有通过项也有跳过项 → 通过，但把跳过数写出来（跳过不否决通过，但必须可见）。
 */
function describeCheckSummary(
  summary: CheckSummary,
  registered: number,
  results: readonly CheckResult[],
): string {
  if (summary.total === 0) {
    if (registered === 0) {
      return (
        '未配置规范验算：当前 profile 没有登记任何验算规格（0 条），' +
        '因此不能得出"通过"结论。请装配规范插件（如 @zhuoju36/bio-plugin-norm-cn）后重试。'
      )
    }
    return (
      `没有执行任何验算：已登记 ${registered} 条规格，但本次 checkIds 过滤后为 0 条` +
      '（空数组表示显式一条都不跑），没有结论——这不等于"通过"。'
    )
  }

  const counts =
    `${summary.total} 项判据：${summary.pass} 通过、${summary.fail} 不通过、${summary.skipped} 跳过`

  if (summary.verdict === 'fail') {
    const failed = [...new Set(results.filter((item) => item.verdict === 'fail').map((item) => item.checkId))]
    return `${counts}；不通过：${failed.join('、')}。至少一条判据不满足，不能算通过。`
  }

  if (summary.verdict === 'none') {
    const reasons = [
      ...new Set(
        results
          .filter((item) => item.verdict === 'skipped')
          .map((item) => item.skipReason ?? '（未说明原因）'),
      ),
    ]
    return (
      `全部跳过（${summary.total} 项判据均未验算——"无法判断"不等于"通过"）：` +
      reasons.join('；')
    )
  }

  const skippedNote =
    summary.skipped === 0
      ? ''
      : `；${summary.skipped} 项跳过（跳过不等于通过，原因见 checks[].skipReason）`
  return `${counts}；未发现不通过项${skippedNote}。`
}

/* ────────────────────────────── 渲染 ────────────────────────────── */

/** 数值的紧凑表示：模型读的是量级，不必吐 17 位有效数字。 */
function formatNumber(value: number): string {
  return Number.isFinite(value) ? value.toPrecision(4) : String(value)
}

/* ────────────────────────────── 输出 schema ────────────────────────────── */

/**
 * 极值对象的字段。
 *
 * 写成 `as const` 常量而不是返回 `ValueSpec` 的工厂函数：一旦标注成 `ValueSpec`，
 * `InferOutput` 只能看到那个联合类型，`render` 里的 `value` 就退化成大联合。
 * 保字面量，才能保住 `value.cases[0].maxDisplacement.value` 这种字段访问。
 */
const EXTREMUM_PROPERTIES = {
  value: {
    type: 'number',
    required: true,
    description: '绝对值最大的分量（结果数组里 |值| 的最大者）',
  },
  componentIndex: {
    type: 'number',
    integer: true,
    required: true,
    description:
      '扁平结果数组下标（从 0 起）。`下标 % 每结点自由度数` 得分量号：frame3d（6 自由度）的 0/1/2 是平动、3/4/5 是转动',
  },
  unit: {
    type: 'string',
    required: true,
    description: '分量单位随下标变化：平动分量 m、转动分量 rad（反力则是 N / N·m）',
  },
} as const

/** 一个工况的摘要字段。 */
const CASE_FIELDS = {
  caseName: { type: 'string', required: true, description: '工况/组合名（原样取自求解结果）' },
  maxDisplacement: {
    type: 'object',
    description: '位移数组里绝对值最大的分量；该工况没有位移数组时省略（原因见 note）',
    properties: EXTREMUM_PROPERTIES,
  },
  maxReaction: {
    type: 'object',
    description: '反力数组里绝对值最大的分量；该工况没有反力数组时省略（原因见 note）',
    properties: EXTREMUM_PROPERTIES,
  },
  note: { type: 'string', description: '给不出某项最大值时的原因；正常时省略' },
} as const

/** 验算输出里单条判据的字段。 */
const CHECK_ITEM_FIELDS = {
  checkId: { type: 'string', required: true, description: '产出这条结论的验算 id' },
  criterion: { type: 'string', required: true, description: '判据说明（能单独读懂）' },
  verdict: {
    type: 'string',
    required: true,
    enum: ['pass', 'fail', 'skipped'],
    description: '三态结论；skipped 既不是通过也不是不通过',
  },
  skipReason: { type: 'string', description: '仅 skipped 时出现：缺什么、怎么补' },
  demand: { type: 'number', description: '作用（需求值）；纯定性判据省略' },
  capacity: { type: 'number', description: '抗力（限值）；与 demand 同单位' },
  unit: { type: 'string', description: 'demand/capacity 的单位' },
  caseName: { type: 'string', description: '观测工况名；与工况无关的判据省略' },
} as const

/* ────────────────────────────── struct.run ────────────────────────────── */

function runTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.run',
    impact: 'read',
    description:
      '对当前已打开的结构项目跑一遍分析（检查 → 派生 → 选求解器 → 求解 → 缓存），' +
      '返回 inputHash、派生指纹与各工况的最大位移/最大反力分量（摘要，不含原始数组）。' +
      '改了模型之后旧结果即过期，必须重新调用它；本工具不修改文档，可安全重试。',
    parameters: {
      solverId: {
        type: 'string',
        description:
          '指定求解器 id（对拍时用作基准）；省略则按模型与已登记求解器自动选一个。' +
          '指定的求解器算不了这个模型时会显式失败，不会悄悄换一个',
      },
      caseName: {
        type: 'string',
        description:
          '只解某个工况（调试用）；省略解全部工况与组合。' +
          '工况名不存在会显式失败并列出可用工况；引用了未解工况的组合会被跳过并如实记录',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          solverId: { type: 'string', required: true, description: '实际使用的求解器 id' },
          inputHash: {
            type: 'string',
            required: true,
            description: '完整派生 IR 的哈希：结果与输入的绑定凭据',
          },
          derivedFingerprint: {
            type: 'string',
            required: true,
            description: '派生规则指纹（规则变了但 IR 未变时也能看出来）',
          },
          elapsedMs: { type: 'number', required: true, description: '本次分析耗时（毫秒）' },
          ranAt: { type: 'string', required: true, description: '求解完成时刻（ISO-8601）' },
          stale: {
            type: 'boolean',
            required: true,
            description: '结果是否已过期；刚算完应为 false（若为 true 请重新调用 struct.run）',
          },
          note: { type: 'string', required: true, description: '一句话结论（工况数、跳过项等）' },
          caseName: {
            type: 'string',
            description: '本次只解了某个工况时原样记录；完整求解时省略',
          },
          skippedCombinations: {
            type: 'array',
            description: '只解部分工况时被跳过的荷载组合；完整求解时省略（不是空数组）',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true },
                reason: { type: 'string', required: true },
              },
            },
          },
          cases: {
            type: 'array',
            required: true,
            description: '每个工况/组合一条摘要；不含原始位移/反力数组',
            items: { type: 'object', properties: CASE_FIELDS },
          },
        },
      },
      render: (_args, value) => {
        const lines: string[] = [value.note]
        for (const item of value.cases) {
          const displacement =
            item.maxDisplacement === undefined
              ? '位移最大值缺失'
              : `最大位移分量 ${formatNumber(item.maxDisplacement.value)}（分量 ${item.maxDisplacement.componentIndex}，${item.maxDisplacement.unit}）`
          const reaction =
            item.maxReaction === undefined
              ? '反力最大值缺失'
              : `最大反力分量 ${formatNumber(item.maxReaction.value)}（分量 ${item.maxReaction.componentIndex}，${item.maxReaction.unit}）`
          const note = item.note === undefined ? '' : `（${item.note}）`
          lines.push(`${item.caseName}：${displacement}；${reaction}${note}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      // 编排层的错误（不是唯一入口 / 并发 / 工况名不存在 / 文档有问题）**原样抛出**：
      // 它们已经写清了"缺什么、怎么补"，在这里包一层"内部错误"只会丢掉修法。
      const run = await deps.analysis.run(args)
      const cases = summarizeCases(run)
      const stale = deps.analysis.stale
      return {
        solverId: run.solverId,
        inputHash: run.inputHash,
        derivedFingerprint: run.derivedFingerprint,
        elapsedMs: run.elapsedMs,
        ranAt: run.ranAt,
        stale,
        note: describeRun(run, cases, stale),
        ...(run.caseName === undefined ? {} : { caseName: run.caseName }),
        ...(run.skippedCombinations === undefined
          ? {}
          : { skippedCombinations: run.skippedCombinations }),
        cases,
      }
    },
  })
}

/* ────────────────────────────── struct.check ────────────────────────────── */

/** 错误转一行文本：`String(error)` 对 `{ toString: () => '' }` 之类的值会给出空串。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法格式化的错误>'
  }
}

function checkTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.check',
    impact: 'read',
    description:
      '对最近一次成功求解结果跑规范验算，返回三态结论（通过/不通过/跳过）与逐条判据的' +
      '作用/抗力/单位/工况。结果已过期时显式失败（请先重新 struct.run）；' +
      '零规格或全部跳过时 verdict 为 none，并明确写出"未配置"/"全部跳过"——绝不渲染成通过。',
    parameters: {
      checkIds: {
        type: 'array',
        items: { type: 'string' },
        description:
          '只跑指定验算 id；省略跑全部已登记的。' +
          '给了清单就必须全是已登记 id（拼错的会显式失败并列出可用 id）；空数组表示显式一条都不跑',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          verdict: {
            type: 'string',
            required: true,
            enum: ['none', 'pass', 'fail'],
            description: '总体结论；none 表示没有结论（零规格或全部跳过），不等于通过',
          },
          total: { type: 'number', integer: true, required: true, description: '实际跑了多少条判据' },
          pass: { type: 'number', integer: true, required: true, description: '通过条数' },
          fail: { type: 'number', integer: true, required: true, description: '不通过条数' },
          skipped: { type: 'number', integer: true, required: true, description: '跳过条数' },
          summary: {
            type: 'string',
            required: true,
            description:
              '一句话结论；verdict 为 none 时**必须**明确写"未配置规范验算"或"全部跳过（原因…）"',
          },
          checks: {
            type: 'array',
            required: true,
            description: '逐条判据；顺序即验算规格的注册顺序（计算书章节顺序）',
            items: { type: 'object', properties: CHECK_ITEM_FIELDS },
          },
        },
      },
      render: (_args, value) => {
        const lines: string[] = [value.summary]
        for (const item of value.checks) {
          if (item.verdict === 'skipped') {
            lines.push(
              `- 跳过 ${item.checkId}：${item.criterion}（${item.skipReason ?? '未说明原因'}）`,
            )
            continue
          }
          if (item.verdict === 'fail') {
            const numbers =
              item.demand === undefined || item.capacity === undefined
                ? ''
                : `；作用 ${formatNumber(item.demand)} / 抗力 ${formatNumber(item.capacity)}` +
                  (item.unit === undefined ? '' : ` ${item.unit}`)
            lines.push(`- 不通过 ${item.checkId}：${item.criterion}${numbers}`)
          }
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute(args) {
      const analysis = deps.analysis

      // 过期判定放在最前面：编排层也会拒绝，但它的提示说"重新 run()"，
      // 工具层要说清是哪个工具（struct.run），模型才接得上下一步。
      if (analysis.stale) {
        throw new Error(
          '结果已过期，请重新 struct.run：当前文档与最近一次求解的输入不一致（inputHash 已变），' +
            '用旧结果算出的判据会和眼前的模型对不上，而"通过"二字最容易被当真。',
        )
      }

      const options = args.checkIds === undefined ? {} : { checkIds: args.checkIds }
      let results: readonly CheckResult[]
      try {
        results = analysis.runChecks(options)
      } catch (error) {
        const message = messageOf(error)
        // 只是"还没有结果"这一种情况需要补工具名换算；并发（"首次求解正在进行，
        // 已 X ms"）、未登记 id、规范插件实现错误都**原样透传**——它们自带修法，
        // 而并发那条里的"已 X ms"只有编排层知道。
        if (message.includes('还没有成功求解过，无法验算')) {
          throw new Error(
            `${message}（工具表里对应的就是 ${RUN_TOOL}：跑完再调用 struct.check。）`,
          )
        }
        throw error
      }

      const summary = summarizeChecks(results)
      return {
        verdict: summary.verdict,
        total: summary.total,
        pass: summary.pass,
        fail: summary.fail,
        skipped: summary.skipped,
        summary: describeCheckSummary(summary, analysis.checkSpecs().length, results),
        checks: results.map(toCheckItem),
      }
    },
  })
}

/* ────────────────────────── struct.query_result ────────────────────────── */

function queryResultTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.query_result',
    impact: 'read',
    description:
      '查当前结果状态：有没有可用结果、是否已过期（stale）、inputHash/耗时/求解器。' +
      '不知道要不要重新 struct.run、或想确认上次算的是哪份输入时先调它。' +
      '结果过期时只报 stale=true，**不返回旧数值**。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          hasResult: {
            type: 'boolean',
            required: true,
            description: '当前是否有**可用**结果；过期结果不算有',
          },
          stale: {
            type: 'boolean',
            required: true,
            description: '最近一次求解是否已过期（true 时不提供旧数值）',
          },
          note: { type: 'string', required: true, description: '一句话状态与下一步该做什么' },
          inputHash: { type: 'string', description: '可用结果的完整派生 IR 哈希' },
          elapsedMs: { type: 'number', description: '可用结果的求解耗时（毫秒）' },
          solverId: { type: 'string', description: '可用结果的求解器 id' },
          ranAt: { type: 'string', description: '可用结果的求解完成时刻（ISO-8601）' },
          caseName: { type: 'string', description: '可用结果只解了某个工况时原样给出' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.note }],
    },
    execute() {
      const analysis = deps.analysis
      // 先取结果再读 stale：两者都是同步读、中间不会插进编辑，
      // 因此不会出现"读到结果却报过期"的自相矛盾组合。
      const run = analysis.result()
      if (run !== undefined) {
        const caseName = run.caseName === undefined ? '' : `，本次只解了工况「${run.caseName}」`
        return {
          hasResult: true,
          stale: false,
          note:
            `有可用结果：求解器 ${run.solverId}，耗时 ${run.elapsedMs} ms，` +
            `inputHash ${run.inputHash}${caseName}。`,
          inputHash: run.inputHash,
          elapsedMs: run.elapsedMs,
          solverId: run.solverId,
          ranAt: run.ranAt,
          ...(run.caseName === undefined ? {} : { caseName: run.caseName }),
        }
      }

      if (analysis.stale) {
        return {
          hasResult: false,
          stale: true,
          note:
            '最近一次求解结果已过期（当前文档与它绑定的 inputHash 不一致），' +
            '因此不提供旧数值；请重新调用 struct.run 得到与当前模型一致的结果。',
        }
      }

      return {
        hasResult: false,
        stale: false,
        note:
          '还没有可用结果：请先调用 struct.run 完成一次求解。' +
          '若尚未打开结构项目，请让应用先打开一个；若一次求解刚刚发起、仍在进行中，请等它结束后再查。',
      }
    },
  })
}

/* ────────────────────────────── 组装 ────────────────────────────── */

/**
 * 组装结构工具表。
 *
 * 顺序是**稳定**的（`run` → `check` → `query_result`）：模型侧的工具定义一变，
 * KV 缓存就从第一个变化的 schema token 起失效（ADR-0016 §七），
 * 因此同一组依赖每次必须给出同样的顺序。
 */
export function structTools(deps: StructToolDeps): readonly ToolDescriptor[] {
  return [runTool(deps), checkTool(deps), queryResultTool(deps)]
}
