/**
 * `bio-plugin-norm-cn` —— **第一条真实规范判据**，也是所有后续规范插件的样板。
 *
 * 只做一条：GB 50011-2010（2016 修订版）5.5.1 的**多高层框架结构层间位移角限值**。
 * 选它的理由：判据简单、依赖的指标（`storey.drift-ratio`）已经存在，
 * 能完整走通"特化算指标 → 规范作判定 → 三态结论"的垂直切片，
 * 而不是再造一个只有类型没有结论的骨架。
 *
 * ## 一、本文件**不含条文正文**
 *
 * 只写限值数值与判据口径，不复制条文文本、表头与系数表（ADR-0018 §三：
 * 著作权 + 修订频率）。规范插件的许可证可以自定，核心只声明接口。
 *
 * ## 二、依赖用指标 id，不用代码依赖
 *
 * 本文件用**字面量** `'storey.drift-ratio'` 声明需求，**不 import**
 * `@building-in-one/bio-plugin-struct-multistory`（ADR-0018 §四）。两边的包互不 import，
 * 插件数才是 N+M 而不是 N×M；两个包各自把 id 写成常量，靠一次跨包对拍用例
 * （见 `index.test.ts`）防字面量漂移，而不是靠代码依赖。
 *
 * 指标缺失时**不静默、也不算通过**：见 {@link storeyDriftRatioLimitCheck} 的
 * `evaluate` 与文件末尾的说明。
 */

import type {
  CheckContext,
  CheckResult,
  CheckSpec,
  MetricResult,
} from '@building-in-one/bio-struct-analysis'

/** 规范标识，写进每条结论的 `code`/计算书出处。 */
export const GB50011_CODE = 'GB 50011-2010'

/** 本插件实现的是 2016 修订版：条文号相同但限值表可能变，必须写进结论。 */
export const GB50011_CODE_VERSION = '2016 修订版'

/** 条文依据（写进计算书与 inputs，便于人工复核）。 */
export const GB50011_PROVISION = 'GB 50011-2010 5.5.1'

/**
 * 本插件消费的指标 id。
 *
 * 与 multistory 插件导出的常量**值必须相同**，但这里刻意写字面量：
 * 若 import 那个常量，规范插件就依赖了特化插件，N×M 立刻复现。
 * 两边的值由 `index.test.ts` 在测试里对拍（生产代码仍无依赖）。
 */
export const STOREY_DRIFT_RATIO_METRIC_ID = 'storey.drift-ratio'

/**
 * 框架结构层间位移角限值的分母（限值 = 1/550）。
 *
 * 用分母做常量、限值由它推导：判据文字里要显示的 `1/550` 与参与比较的数值
 * 必须来自同一个来源。分成两个常量早晚会漂移，而漂移的表现是
 * **判据文字说 1/550、实际按别的数判**——这种错误没人会发现。
 */
export const FRAME_DRIFT_RATIO_LIMIT_DENOMINATOR = 550

/** 框架结构层间位移角限值（rad）= 1/550。 */
export const FRAME_DRIFT_RATIO_LIMIT = 1 / FRAME_DRIFT_RATIO_LIMIT_DENOMINATOR

/**
 * 判据文字。
 *
 * 必须能单独读懂（界面上每条跳过/不通过旁边只显示它，不会展开 JSDoc）：
 * 说清适用体系、量纲口径与**比较关系**（`≤` 而不是"小于"）。
 */
export const FRAME_DRIFT_RATIO_CRITERION =
  `框架结构层间位移角（层间位移/层高）≤ 1/${FRAME_DRIFT_RATIO_LIMIT_DENOMINATOR}`

/** 本插件唯一的验算 id，同时是所有产出的 `checkId`。 */
export const FRAME_DRIFT_RATIO_CHECK_ID = 'gb50011-2010.5.5.1'

/**
 * 读指标与判据共用的一组输入快照（ADR-0018 §六：记录输入才可复算）。
 *
 * `structureSystem` 写出来是因为**当前文档契约没有"结构体系"字段**：
 * 本样板按框架限值执行，这是一个人工假设，必须随结论一起记录，
 * 而不是隐式地"就按最宽松的限值判"。解除条件：文档层补上结构体系
 * （或按特化分组/analysisConfig 声明），届时按实际体系选限值。
 */
function baseInputs(): Record<string, unknown> {
  return {
    metricId: STOREY_DRIFT_RATIO_METRIC_ID,
    limit: FRAME_DRIFT_RATIO_LIMIT,
    limitDenominator: FRAME_DRIFT_RATIO_LIMIT_DENOMINATOR,
    structureSystem: 'frame',
    provision: GB50011_PROVISION,
  }
}

/** 每条结论共有的字段：条文身份、判据文字、输入快照、版本。 */
function baseResult(target: MetricResult): CheckResult {
  return {
    checkId: FRAME_DRIFT_RATIO_CHECK_ID,
    verdict: 'skipped',
    criterion: FRAME_DRIFT_RATIO_CRITERION,
    inputs: baseInputs(),
    codeVersion: GB50011_CODE_VERSION,
    target: target.target,
    // `exactOptionalPropertyTypes` 下"没有工况维度"与"工况名 undefined"是两回事：
    // 按指标的 caseName 决定写不写这个键。
    ...(target.caseName === undefined ? {} : { caseName: target.caseName }),
  }
}

/**
 * 把一条层间位移角指标翻成一条判据。
 *
 * 三种输入各有明确出口：
 *
 *  - `MetricValue` → 与限值比较，`demand/capacity` 都带上；
 *  - `MetricSkip` → `skipped`，`skipReason` 原样带上指标的 reason（再说明这是层间位移角）；
 *  - 非有限数（NaN/Infinity）→ `skipped`：指标实现有 bug 时不能让
 *    `NaN <= limit` 悄悄得到一个 `fail`（那会变成一条"看起来算过了"的不通过）。
 */
function toCheckResult(metric: MetricResult): CheckResult {
  const base = baseResult(metric)

  if (metric.kind === 'skipped') {
    return {
      ...base,
      verdict: 'skipped',
      skipReason: `层间位移角指标没有给出值：${metric.reason}`,
    }
  }

  if (!Number.isFinite(metric.value)) {
    return {
      ...base,
      verdict: 'skipped',
      skipReason:
        `层间位移角指标返回了非有限数值（${String(metric.value)}），无法判定；` +
        '请检查指标实现或模型数据（NaN 不参与比较，不能当成不通过）',
    }
  }

  return {
    ...base,
    // 判据是「≤」：恰好等于 1/550 算**通过**。取 < 会把"刚好卡在限值上"的设计误判为
    // 不通过，而条文写的就是"不应超过"。
    verdict: metric.value <= FRAME_DRIFT_RATIO_LIMIT ? 'pass' : 'fail',
    demand: metric.value,
    capacity: FRAME_DRIFT_RATIO_LIMIT,
    unit: 'rad',
  }
}

/**
 * GB 50011-2010 5.5.1 层间位移角限值的验算规格。
 *
 * ## 为什么"没有指标"给一条整体 `skipped`，而不是什么都不给
 *
 * 拿不到任何 `storey.drift-ratio` 结果只有两种可能：没装提供它的特化插件
 * （例如 `@building-in-one/bio-plugin-struct-multistory`），或模型里没有楼层分组。
 * 两者都意味着**这一条条文没有判定**：
 *
 *  - 什么都不给：`CheckResult[]` 里少一条，界面与计算书就少一行，
 *    "没算"与"这条条文不适用"在数据上完全无法区分——正是 ADR-0018 §八
 *    点名的最危险静默错误；
 *  - 给 `pass`：更糟，等于替用户宣布"满足规范"；
 *  - 给一条带原因的整体 `skipped`：界面能显示"1 项跳过：缺 multistory 特化插件"，
 *    用户知道该装什么、或该补楼层分组。这是唯一能行动的选择。
 *
 * 因此本 spec **永远至少产出一条结论**（也满足契约对空数组的拒绝）。
 *
 * ## 逐层 × 逐工况
 *
 * 指标是按"楼层 × 工况"给的：每层在风载、地震下各有自己的层间位移角，
 * 它们共享同一条判据。结果里 `target` 是楼层（实体身份），`caseName` 是工况
 * （观测条件），两者都不合并——合并会让"哪一层、哪个工况不过"不可回答。
 */
export const storeyDriftRatioLimitCheck: CheckSpec = {
  id: FRAME_DRIFT_RATIO_CHECK_ID,
  label: '多高层层间位移角限值',
  code: GB50011_CODE,
  codeVersion: GB50011_CODE_VERSION,
  // 声明需求是**数据**：编排/界面能据此判断"当前 profile 缺哪个指标提供者"。
  requiresMetrics: [STOREY_DRIFT_RATIO_METRIC_ID],
  evaluate(ctx: CheckContext): readonly CheckResult[] {
    const metrics = ctx.metric(STOREY_DRIFT_RATIO_METRIC_ID)

    if (metrics.length === 0) {
      return [
        {
          checkId: FRAME_DRIFT_RATIO_CHECK_ID,
          verdict: 'skipped',
          criterion: FRAME_DRIFT_RATIO_CRITERION,
          skipReason:
            `没有任何 ${STOREY_DRIFT_RATIO_METRIC_ID} 指标结果，无法按 ${GB50011_PROVISION} 判定：` +
            '需要提供层间位移角的特化插件（如 @building-in-one/bio-plugin-struct-multistory），' +
            '且模型里要有楼层分组。请装配对应特化、重新 run() 之后再验算。',
          inputs: baseInputs(),
          codeVersion: GB50011_CODE_VERSION,
        },
      ]
    }

    return metrics.map(toCheckResult)
  },
}

/*
 * GB 50017-2017 的两条承载力判据（钢梁抗弯、塑性铰容量复核）实现于
 * `strength-checks.ts`。这里重新导出，让"本插件提供哪些条文"仍然只需看
 * `checks.ts` 一处；实现文件单独拆开，避免 50011 的位移角样板被强度逻辑淹没。
 */
export * from './strength-checks.ts'
