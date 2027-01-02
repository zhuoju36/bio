/**
 * GB 50017-2017 的两条**真实承载力判据**（样板：规范强度表 → 承载力 → 塑性铰）。
 *
 * ## 一、`gb50017-2017.bending-strength`
 *
 * 逐根**受弯框架**（`kind: 'frame'`）× 逐工况/组合：
 *
 * ```text
 *   沿杆长各段：|M|max,seg / (Wseg·f) ≤ 1，取利用率最大的段作为控制段
 * ```
 *
 * - `|M|max,seg` 取该段**沿杆长（含跨内）** 的 |M| 极值（i 端 `−local[4]/−local[5]`、
 *   j 端 `+local[10]/+local[11]`，符号口径抄 `stress.ts`；比较只用绝对值）。
 *   `segments = 1` 的简支梁只读两端会得到 0 弯矩而"通过"，因此**必须**重建跨内
 *   内力：用该单元两端局部端力 + 该工况的单元分布荷载（IR `elementLoads`，
 *   含 `ramp` 梯形）+ 自重（IR `gravity`，按 density·A·g 投影到局部 y/z）做
 *   左段静力平衡，得到 x 的三次弯矩函数，取 [0,L] 上的解析极值（端点 + 导数零点）。
 *   荷载与当前工况的对应关系见 {@link CaseLoadTable}；
 * - 内力重建在 x=L 处用另一端端力做**平衡自检**（|M(L)−local[10]| 相对误差 ≤
 *   {@link INTERNAL_FORCE_EQUILIBRIUM_TOLERANCE}）：对不上说明"模型里的荷载
 *   不是这次求解施加的荷载"（例如自重加速度被插件配置改过、连续加载链的
 *   累计荷载、二阶结果含几何刚度），此时**显式 skipped**，不回退到"只读两端"；
 * - `Wseg` 为该段的毛截面弹性模量（`Wv/Ww`）：常截面构件各段相同；变截面
 *   （`taper`）按派生同一口径取该段的截面（见下）；`f` 为 `strengths.ts` 的
 *   抗弯强度设计值；
 * - **γx 取 1.0**：GB 50017-2017 6.1.1 的公式是 `M/(γx·W) ≤ f`，本判据
 *   不取塑性发展系数，即把验算做成偏保守的弹性验算。这是一个显式假设，
 *   写进 `criterion` 与 `inputs.gammaX`，不是"忘了"。
 * - 每个方向各算一个比值，取**控制方向**（比值大者）作为该段的作用/抗力；
 *   整根构件再取**控制段**（利用率最大的一段）；两个方向的比值都进 `inputs`，
 *   计算书可以逐项复核。
 *
 * 缺截面 / 缺材料 / 非钢 / 牌号查不到 / 缺端力 / 主轴倾斜 / 斜杆 → `skipped` + 原因。
 * **绝不**把缺数据写成 `pass`（ADR-0018 §八）。
 *
 * ## 多段构件：沿杆长包络（`taper` / `segments > 1` / 虚面折点切分）
 *
 * 一根构件被派生为多个 `frame3d` 单元时，本判据从
 * {@link CheckContext.memberElements} 取**按 i→j 顺序**的单元列表，对每个单元
 * 取其两端 |M| 的较大者，用**该段自己的截面**算承载力，再取利用率最大的段作为
 * 控制段。结果里报告 `controllingSegmentIndex` / `controllingSegmentStartAt` /
 * `controllingSegmentEndAt` / `controllingSegmentSectionId` 等字段（见
 * {@link BENDING_STRENGTH_CHECK_ID} 的产出）。
 *
 * 变截面段截面的取法与派生 `planTaperedMember` 同口径：
 *
 * - 桩号区间与 `taperSegments` 先在文档侧重建（`stations` + 每两桩号份数）；
 * - `stepped` 取该段下侧桩号截面；
 * - `linear` 在段中点按桩号比例**线性插值尺寸参数**，再用形状公式算 `W`
 *   （与派生的"先插值尺寸、再算特性"完全一致）；
 * - `linear` 但两端形状不同 / 带显式 `properties`（派生走"线性插值截面特性"
 *   近似）时，文档侧无法唯一重建 `W`，**显式跳过并说明**，不猜一个等效截面；
 * - 若单元 `props.Wv/Ww` 存在（默认派生会写），判据把它与重建的段截面交叉核对，
 *   不一致说明"段截面取法与该次派生不是同一口径"，同样显式跳过。
 *
 * 没有 `memberElements` 的上下文（外部装配）对多段构件显式 `skipped` +
 * 原因，不会退回"只验首段"；单段构件仍按端点几何定位。
 * **两端释放 rv+rw 且跨内没有横向荷载的构件**按只受轴力构件跳过（本插件没有
 * 轴力/稳定条文）；但同一形状的**简支梁**（跨内有均布 / 梯形荷载，或水平杆
 * 自重产生横向分量）不是只受轴力构件——它照样要按跨内弯矩极值验算。
 *
 * ## 二、`gb50017-2017.plastic-hinge`
 *
 * 对每根声明了 `DocumentMember.plasticHinge` 的构件，逐端核对**用户手填容量**
 * 是否就是规范值：
 *
 * ```text
 *   my = WplV·fy，mz = WplW·fy
 * ```
 *
 * 这是"用户手填容量与规范值是否一致"的复核，不是重新设计：不一致给 `fail`，
 * 并把两个数、差额百分比写进 `criterion`（界面/计算书直接可读）。
 *
 * ## 三、判据读什么、不读什么
 *
 *  - **强度只来自 `strengths.ts`**，判据不抄表值；
 *  - **截面模量只来自 `capacity.ts`**，判据不重写形状公式；
 *  - 构件 → 单元优先取 `CheckContext.memberElements`（派生给出、含 i→j 顺序）；
 *    没有该字段时才退回"两端结点坐标 + sectionId"重建，且只适用于单段构件。
 *
 * ## 四、主轴与单元局部轴
 *
 * `WplV/WplW`（以及 `Wv/Ww`）是绕**截面 v/w 轴**（SAP2000 `(u, v, w)` 局部轴）的模量，
 * 塑性铰的 `my/mz` 是绕**单元局部 v/w** 的容量。只有在两者重合时才能直接比较：
 *
 *  - 杆轴水平或竖直（不斜）；
 *  - `member.beta` 为 0（截面没有绕杆轴转过）。
 *
 * 不满足时给 `skipped` + 原因（不做投影近似）。另外，弹性抗弯判据在
 * `principalAngle ≠ 0`（角钢/冷弯 Z 等斜主轴截面）时也跳过：单轴 `|M|/(W·f)`
 * 会漏掉 `Iyz` 耦合，`stress.ts` 已明确要求承载力验算用 `normalWithIyz`。
 */

import { isRecord } from '@building-in-one/bio-sdk'
import {
  frameAxes,
  isEnvelopeCaseResult,
  localBasisEndForces,
  staticResultOf,
  TAPER_DEFAULT_SEGMENTS,
  TAPER_MAX_SEGMENTS,
  TAPER_MIN_SEGMENTS,
  TAPER_TOTAL_SEGMENTS_MAX,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  CheckContext,
  CheckResult,
  CheckSpec,
  DocumentLoadCombination,
  DocumentMemberV8,
  ElementLocalEndForces,
  FrameSection,
  StructMaterial,
  MetricTarget,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { elasticMomentCapacityOutcome, plasticMomentCapacityOutcome } from './capacity.ts'
import { normSectionOf, normThicknessOf } from './section-view.ts'
import type { NormSection } from './section-view.ts'
import type { MomentCapacity } from './capacity.ts'
import {
  listSteelGrades,
  normalizeSteelGrade,
  STEEL_STRENGTH_TABLE_SOURCE,
} from './strengths.ts'

/**
 * v7 文档里 joint id → 坐标（唯一几何来源）。
 *
 * 规范插件不 import 派生包（ADR-0018 的依赖方向），原来靠 v6 的
 * `member.points` 读几何；v7 把几何收进 `joints` 后，这里在**插件内做一次
 * 局部适配**：一次建表，后续只按 `member.joints` 查坐标（ADR-0056 D4）。
 */
type JointCoordinates = ReadonlyMap<number, Point3>

export function jointCoordinatesOf(document: ProjectDocumentV8): JointCoordinates {
  const coords = new Map<number, Point3>()
  // 运行时文档可能来自手改 JSON：`joints` 不是数组时退化成"没有几何"，
  // 由 `memberEndPointsOf` / 判据返回 skipped 原因，不抛 TypeError。
  if (!Array.isArray(document.joints)) return coords
  for (const joint of document.joints) coords.set(joint.id, joint.coords)
  return coords
}

/** 构件两端点坐标；拓扑不是恰好两个 joint 或引用悬空时返回 `undefined`。 */
function memberEndPointsOf(
  joints: JointCoordinates,
  member: DocumentMemberV8,
): readonly [Point3, Point3] | undefined {
  if (!Array.isArray(member.joints) || member.joints.length !== 2) return undefined
  const startJoint = member.joints[0]
  const endJoint = member.joints[1]
  if (startJoint === undefined || endJoint === undefined) return undefined
  const start = joints.get(startJoint)
  const end = joints.get(endJoint)
  return start === undefined || end === undefined ? undefined : [start, end]
}

/** 规范标识（写进 `code` 与每条结论的 `inputs.code`）。 */
export const GB50017_CODE = 'GB 50017-2017'

/** 版本：2017 版 + 2019-07 勘误（Q345→Q355）。 */
export const GB50017_CODE_VERSION = '2017（含 2019-07 勘误）'

/** 抗弯强度验算 id。 */
export const BENDING_STRENGTH_CHECK_ID = 'gb50017-2017.bending-strength'

/** 塑性铰容量复核 id。 */
export const PLASTIC_HINGE_CHECK_ID = 'gb50017-2017.plastic-hinge'

/** 条文依据：受弯构件抗弯强度。 */
export const BENDING_STRENGTH_PROVISION = 'GB 50017-2017 6.1.1'

/**
 * 抗弯判据文字（界面不展开 JSDoc，必须自己说清口径）。
 *
 * 多段构件按"每段两端 |M| 的较大者 / 该段 W"算利用率，取最大的一段；单段构件
 * 就是原来的 `|M|max/(W·f)`，两种情况的公式在这里说成一句。
 */
export const BENDING_STRENGTH_CRITERION =
  '钢梁抗弯强度：沿杆长各段（含跨内）|M|max/(W·f) ≤ 1，取利用率最大的段（W 为各段毛截面弹性模量；γx 取 1.0，未计塑性发展系数）'

/**
 * 自重加速度（m/s²），与 `bio-struct-solver-femrs` 的缺省值一致。
 *
 * IR 的 `LoadCase.gravity` 是**系数**，适配层乘上插件配置的 `gravity`（缺省
 * 9.80665）再交给内核。规范插件读不到求解器插件的这份配置，所以按缺省值重建；
 * 若用户把该配置改过，内力重建会在 x=L 处与端力对不上，判据显式 `skipped`
 * 并说明原因，而不是给出偏小的跨中弯矩。（见 {@link INTERNAL_FORCE_EQUILIBRIUM_TOLERANCE}）
 */
const GRAVITY_ACCELERATION = 9.80665

/**
 * 内部力重建的平衡自检相对容差。
 *
 * 用端力 + 分布荷载重建的 M(L) 必须与另一端端力一致；线性静力下实测残差
 * 约 1e-15 相对，取 1e-8 留出足够余量，同时足以识别"荷载不是这次求解的荷载"
 * （自重加速度配置不同、连续加载链的累计荷载、二阶结果的几何刚度项）。
 */
const INTERNAL_FORCE_EQUILIBRIUM_TOLERANCE = 1e-8

/**
 * 塑性铰容量与规范值的允许相对偏差。
 *
 * 用户通常按三位有效数字填写（如 `5.20e5`），与规范值 `519986.25` 差 0.0014%，
 * 这属于输入舍入而不是设计错误；0.1% 足以容纳常见舍入，又能抓住真正的
 * 容量填错（例如把 Q235 的容量填进 Q355 构件，差 30%）。阈值写进
 * `inputs.tolerance`，不是隐式常数。
 */
export const PLASTIC_HINGE_CAPACITY_TOLERANCE = 1e-3

/** 塑性铰复核判据文字。 */
export const PLASTIC_HINGE_CRITERION =
  '塑性铰容量应与规范值一致：my = WplV·fy、mz = WplW·fy（相对偏差 ≤ 0.1%）'

/** 构件端标识（与文档层 `DocumentPlasticHinge` 的键一致）。 */
const HINGE_ENDS = ['i', 'j'] as const

/* ─────────────────────────── 抗弯强度判据 ─────────────────────────── */

/**
 * GB 50017-2017 6.1.1 钢梁抗弯强度（γx = 1.0）。
 *
 * 产出顺序：**文档里的梁顺序 × 工况顺序**（稳定，便于计算书 diff）。
 * 同一根梁在某工况下没有端力时，该工况给一条 `skipped`，不影响其它工况。
 */
export const steelBendingStrengthCheck: CheckSpec = {
  id: BENDING_STRENGTH_CHECK_ID,
  label: '钢梁抗弯强度',
  code: GB50017_CODE,
  codeVersion: GB50017_CODE_VERSION,
  requiresMetrics: [],
  evaluate(ctx: CheckContext): readonly CheckResult[] {
    const frames = membersOfKind(ctx.document, 'frame')
    const outOfScope = outOfScopeMembers(ctx.document)
    if (frames.length === 0) {
      return [
        overallSkipped(
          BENDING_STRENGTH_CHECK_ID,
          BENDING_STRENGTH_CRITERION,
          '文档中没有任何框架构件（members[].kind === "frame"），没有可验算的抗弯对象。' +
            outOfScopeNote(outOfScope),
        ),
      ]
    }

    const coords = nodeCoordinates(ctx.model)
    const joints = jointCoordinatesOf(ctx.document)
    // 工况荷载表 / 结点坐标在一次验算里只建一次：跨内重建对每根构件、每个工况
    // 都要用同一份，逐次重扫 elementLoads 会让 runChecks 随构件数平方增长。
    const loadTables = new Map<string, CaseLoadTableResult>()
    const tableOf = (name: string): CaseLoadTableResult => {
      const cached = loadTables.get(name)
      if (cached !== undefined) return cached
      const computed = caseLoadTable(ctx.model, name)
      loadTables.set(name, computed)
      return computed
    }
    const cases = caseEntries(ctx.result)
    const results: CheckResult[] = []

    for (const member of frames) {
      const target: MetricTarget = { kind: 'member', id: member.id }
      const material = materialOf(ctx.document, member)
      if (material === undefined) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, missingMaterialReason(member)))
        continue
      }
      if (material.kind !== 'steel') {
        results.push(
          skippedFor(
            BENDING_STRENGTH_CHECK_ID,
            BENDING_STRENGTH_CRITERION,
            target,
            undefined,
            `构件 ${member.id} 的材料 ${material.name} 种类是 ${JSON.stringify(material.kind)}，不是钢：` +
              'GB 50017-2017 的抗弯强度判据只适用于钢构件；混凝土构件应按 GB 50010-2010 做正截面承载力计算，' +
              '组合截面也没有单一强度设计值。本插件尚未实现这些条文，不会用 fc 或分区强度凑一个数。',
          ),
        )
        continue
      }
      const grade = gradeOf(material)
      if (grade === '') {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, `构件 ${member.id} 的材料没有名字，无法确定钢牌号（材料名是牌号的唯一来源）。`))
        continue
      }

      const alignment = hingeAxesAlignment(joints, member)
      if (!alignment.ok) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, alignment.reason))
        continue
      }

      // 沿杆长分段：每段带自己的截面与承载力。多段构件（taper / segments>1 /
      // 虚面折点切分）在这里一次定位完；端力缺失在逐工况时再判。
      const plan = bendingSegments(ctx, joints, member, coords, material, grade)
      if (!plan.ok) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, plan.reason))
        continue
      }

      // 两端都释放 ry+rz 只是"端部不传弯矩"；跨内有横向分布荷载时它正是**简支梁**，
      // 跨中弯矩可能远大于端部（端部恒为 0）。只有确认跨内没有任何横向荷载
      // （含水平/斜杆自重的横向分量）才是"只受轴力构件"——本插件没有轴力/稳定
      // 条文，这样的构件显式跳过，而不是把 0 弯矩当成"通过"。
      if (isAxialOnlyFrame(member) && !memberCarriesSpanBending(ctx, plan.segments, coords, tableOf)) {
        results.push(
          skippedFor(
            BENDING_STRENGTH_CHECK_ID,
            BENDING_STRENGTH_CRITERION,
            target,
            undefined,
            `构件 ${member.id} 两端都释放了 ry + rz，且跨内没有横向荷载（只受轴力构件）：` +
              '两端不传弯矩、跨内也没有横向分布荷载，抗弯强度验算对它没有意义，因此跳过（这不是"通过"）。' +
              '本插件当前尚未实现轴力 / 稳定类验算条文；若该构件实际受弯，请删除一端的弯曲释放。',
          ),
        )
        continue
      }

      if (cases.length === 0) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, '求解结果里没有任何工况/组合（result.cases 为空），没有可验算的端力。'))
        continue
      }

      for (const task of cases) {
        const caseName = task.label
        if (task.unusableReason !== undefined) {
          // F-19：未收敛 / 疑似跳支 / 近临界 / 弧长法末态不是可用静力设计结果，
          // 逐构件显式 skipped，绝不当作通过或拿去算承载力。
          results.push(
            skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, caseName, task.unusableReason),
          )
          continue
        }
        if (task.envelopeFailure !== undefined) {
          const skipped = skippedFor(
            BENDING_STRENGTH_CHECK_ID,
            BENDING_STRENGTH_CRITERION,
            target,
            caseName,
            task.envelopeFailure,
          )
          results.push({
            ...skipped,
            inputs: {
              ...skipped.inputs,
              envelope: {
                combination: task.name,
                method: 'S±R',
                branches: ['min', 'max'],
                governingBranch: null,
              },
            },
          })
          continue
        }
        // 包络：逐段取沿杆长（含跨内）|M| 的极值，再取利用率最大的段（控制段）。
        // ADR-0076：含 RSA 的组合在原始 12 元组上拆 S=(min+max)/2、R=(max-min)/2；
        // 只对静力均值 S 做跨内平衡重建/闭合检查，再叠加非负幅值 R，
        // 不把非平衡的 min/max 原始端力当成静力状态。
        const branchOutcomes: {
          readonly branch?: 'min' | 'max'
          readonly envelope: ReturnType<typeof segmentEnvelope>
        }[] = []
        for (const branch of task.branches) {
          const entry: CheckCaseEntry = {
            name: task.name,
            kind: task.kind,
            result: branch.result,
          }
          branchOutcomes.push({
            ...(branch.branch === undefined ? {} : { branch: branch.branch }),
            envelope: segmentEnvelope(plan.segments, entry, ctx.model, ctx.result, coords, tableOf),
          })
        }
        let envelope: ReturnType<typeof segmentEnvelope>
        let envelopeMeta: Record<string, unknown> | undefined
        if (task.envelope) {
          const only = branchOutcomes[0]
          if (only === undefined || !only.envelope.ok) {
            const reason =
              '含反应谱的包络组合的静力均值 S 无法完成跨内平衡重建：' +
              (only?.envelope.ok === false ? only.envelope.reason : '缺少静力均值结果')
            const skipped = skippedFor(
              BENDING_STRENGTH_CHECK_ID,
              BENDING_STRENGTH_CRITERION,
              target,
              caseName,
              reason,
            )
            results.push({
              ...skipped,
              inputs: {
                ...skipped.inputs,
                envelope: {
                  combination: task.name,
                  method: 'S±R',
                  branches: ['min', 'max'],
                  governingBranch: null,
                },
              },
            })
            continue
          }
          const amplitude = task.envelopeAmplitude
          const withAmplitude =
            amplitude === undefined
              ? ({ ok: false, reason: '包络组合缺少 S/R 幅值数据，无法叠加地震幅值 R。' } as const)
              : addEnvelopeMomentAmplitude(plan.segments, only.envelope, amplitude)
          if (!withAmplitude.ok) {
            const skipped = skippedFor(
              BENDING_STRENGTH_CHECK_ID,
              BENDING_STRENGTH_CRITERION,
              target,
              caseName,
              `含反应谱的包络组合无法叠加地震幅值 R：${withAmplitude.reason}`,
            )
            results.push({
              ...skipped,
              inputs: {
                ...skipped.inputs,
                envelope: {
                  combination: task.name,
                  method: 'S±R',
                  branches: ['min', 'max'],
                  governingBranch: null,
                },
              },
            })
            continue
          }
          envelope = withAmplitude
          envelopeMeta = {
            combination: task.name,
            method: 'S±R',
            mean: 'S = (min + max) / 2（仅 S 做跨内平衡采样/闭合检查）',
            amplitude: 'R = (max - min) / 2（非负，叠加到 |M| 包络）',
            governingBranch: null,
            branches: ['min', 'max'],
          }
        } else {
          const only = branchOutcomes[0]!
          if (!only.envelope.ok) {
            results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, caseName, only.envelope.reason))
            continue
          }
          envelope = only.envelope
        }
        const control = envelope.demands[envelope.controlIndex]
        const segment = plan.segments[envelope.controlIndex]
        if (control === undefined || segment === undefined) {
          // plan.segments 非空且 controlIndex 由同一数组算出；走到这里说明实现有洞。
          results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, caseName, '内部错误：包络控制段下标越界，无法给出结论；请报告这个缺陷。'))
          continue
        }

        const governingMy = control.governingAxis === 'my'
        const demand = governingMy ? control.momentMy : control.momentMz
        const capacityValue = governingMy ? segment.capacity.my : segment.capacity.mz
        const verdict = control.ratio <= 1 ? 'pass' : 'fail'
        const segmentAt = (segment.startAt + segment.endAt) / 2
        // 控制点的**构件归一化桩号**：段内局部桩号按段的区间线性映射回整根构件，
        // 于是"简支梁 L/2 控制"在结果里直接读成 controllingAt ≈ 0.5。
        const controllingAt =
          segment.startAt + (segment.endAt - segment.startAt) * control.localAt

        results.push({
          checkId: BENDING_STRENGTH_CHECK_ID,
          verdict,
          criterion: BENDING_STRENGTH_CRITERION,
          demand,
          capacity: capacityValue,
          unit: 'N·m',
          target,
          caseName,
          inputs: {
            ...segment.capacityInputs,
            provision: BENDING_STRENGTH_PROVISION,
            gammaX: 1,
            elementId: segment.elementId,
            demandSource: control.source,
            momentMyMax: control.momentMy,
            momentMzMax: control.momentMz,
            ratioMy: control.ratioMy,
            ratioMz: control.ratioMz,
            controllingAxis: control.governingAxis,
            capacityMy: segment.capacity.my,
            capacityMz: segment.capacity.mz,
            // 包络/控制段：单段构件也写出（segmentCount=1、index=0），让结果字段
            // 形状不随"是不是细分"跳变，前端与计算书不需要两套读取逻辑。
            segmentCount: plan.segments.length,
            controllingSegmentIndex: envelope.controlIndex,
            controllingSegmentElementId: segment.elementId,
            controllingSegmentStartAt: segment.startAt,
            controllingSegmentEndAt: segment.endAt,
            controllingSegmentAt: segmentAt,
            controllingSegmentSectionId: segment.section.id,
            controllingSegmentSectionName: segment.section.name,
            controllingSegmentSectionSource: segment.sectionSource,
            controllingSegmentRatio: control.ratio,
            // 沿杆长取极值的位置（0..1）：段内局部桩号、整根构件桩号、以及距该段
            // i 端的米数。控制点常常不在段端（简支梁跨中），所以必须单独写出。
            controllingSegmentLocalAt: control.localAt,
            controllingAt,
            controllingX: control.localAt * segment.elementLength,
            momentInterpolation: control.spanLoad ? 'internal' : 'end-forces',
            spanLoadIncluded: control.spanLoad,
            selfWeightIncluded: control.selfWeight,
            ...(envelopeMeta === undefined ? {} : { envelope: envelopeMeta }),
          },
          codeVersion: GB50017_CODE_VERSION,
        })
      }
    }

    // `runChecks` 拒绝空数组；上面的分支对每根梁至少产出一条，但文档层若给
    // 了畸形 members（非数组）会走到这里。与其抛异常，不如给一条显式跳过。
    if (results.length === 0) {
      return [
        overallSkipped(
          BENDING_STRENGTH_CHECK_ID,
          BENDING_STRENGTH_CRITERION,
          '没有产生任何判据：文档的 members 不是可读数组，或所有框架构件都无法定位。',
        ),
      ]
    }
    if (outOfScope.total > 0) {
      // 面 / 体块不在本插件（GB 50017 钢框架抗弯）验算范围：显式记一条跳过，
      // 不让它们从结果里静默消失。
      results.push(
        overallSkipped(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, outOfScopeNote(outOfScope).trim()),
      )
    }
    return results
  },
}

/* ─────────────────────────── 塑性铰容量复核 ─────────────────────────── */

/**
 * 塑性铰容量与规范值的一致性复核。
 *
 * 产出顺序：**文档构件顺序 × 端顺序（i, j）**。每端一条，便于界面直接指出
 * "哪根构件的哪一端填错了"。
 */
export const plasticHingeConsistencyCheck: CheckSpec = {
  id: PLASTIC_HINGE_CHECK_ID,
  label: '塑性铰容量复核（Wpl·fy）',
  code: GB50017_CODE,
  codeVersion: GB50017_CODE_VERSION,
  requiresMetrics: [],
  evaluate(ctx: CheckContext): readonly CheckResult[] {
    const hinged = membersWithPlasticHinge(ctx.document)
    if (hinged.length === 0) {
      return [
        overallSkipped(
          PLASTIC_HINGE_CHECK_ID,
          PLASTIC_HINGE_CRITERION,
          '文档中没有任何构件声明 plasticHinge：没有"用户手填的塑性铰容量"可复核。' +
            '要得到 M_pl，请先用 capacity.plasticMomentCapacity() 按 Wpl·fy 算好并写入构件两端。',
        ),
      ]
    }

    const joints = jointCoordinatesOf(ctx.document)
    const results: CheckResult[] = []
    for (const member of hinged) {
      const target: MetricTarget = { kind: 'member', id: member.id }
      if (member.kind !== 'frame') {
        results.push(skippedFor(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, target, undefined, `构件 ${member.id} 的种类是 ${member.kind}：塑性铰只对框架（kind=frame）有意义（文档层 plasticHinge 的契约）。`))
        continue
      }
      if (isAxialOnlyFrame(member)) {
        results.push(skippedFor(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, target, undefined, `构件 ${member.id} 两端都释放了 rv + rw（只受轴力构件）：端弯矩恒为零，塑性铰不可能屈服。请删除 plasticHinge，或去掉弯曲释放。`))
        continue
      }

      const section = sectionOf(ctx.document, member)
      const material = materialOf(ctx.document, member)
      if (section === undefined) {
        results.push(skippedFor(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, target, undefined, missingSectionReason(member)))
        continue
      }
      if (material === undefined) {
        results.push(skippedFor(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, target, undefined, missingMaterialReason(member)))
        continue
      }
      const grade = gradeOf(material)
      if (grade === '') {
        results.push(skippedFor(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, target, undefined, `构件 ${member.id} 的材料没有名字，无法确定钢牌号（材料名是牌号的唯一来源）。`))
        continue
      }

      const alignment = hingeAxesAlignment(joints, member)
      if (!alignment.ok) {
        results.push(skippedFor(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, target, undefined, alignment.reason))
        continue
      }

      const capacity = plasticMomentCapacityOutcome(section, material, grade)
      if (!capacity.available) {
        results.push(skippedFor(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, target, undefined, capacity.reason))
        continue
      }

      let produced = false
      for (const end of HINGE_ENDS) {
        const hinge = member.plasticHinge?.[end]
        if (hinge === undefined) continue
        produced = true

        const userMy = numberOf(hinge.my)
        const userMz = numberOf(hinge.mz)
        if (userMy === undefined || userMz === undefined || userMy <= 0 || userMz <= 0) {
          results.push(
            skippedFor(
              PLASTIC_HINGE_CHECK_ID,
              PLASTIC_HINGE_CRITERION,
              target,
              undefined,
              `构件 ${member.id} 的 ${end} 端塑性铰容量（my=${describeNumber(hinge.my)}、mz=${describeNumber(hinge.mz)}）` +
                '不是正的有限数：无法与规范值比较。请在文档里填入 M_pl（N·m），或删除该端铰。',
            ),
          )
          continue
        }

        const normativeMy = capacity.value.my
        const normativeMz = capacity.value.mz
        const deviationMy = Math.abs(userMy - normativeMy) / normativeMy
        const deviationMz = Math.abs(userMz - normativeMz) / normativeMz
        const consistent = deviationMy <= PLASTIC_HINGE_CAPACITY_TOLERANCE &&
          deviationMz <= PLASTIC_HINGE_CAPACITY_TOLERANCE
        const worstIsMy = deviationMy >= deviationMz

        const criterion =
          `${PLASTIC_HINGE_CRITERION}；${end} 端：` +
          `my 用户 ${formatNumber(userMy)} / 规范 ${formatNumber(normativeMy)} N·m（偏差 ${formatPercent(deviationMy)}），` +
          `mz 用户 ${formatNumber(userMz)} / 规范 ${formatNumber(normativeMz)} N·m（偏差 ${formatPercent(deviationMz)}）` +
          (consistent ? '，一致' : '，不一致')

        results.push({
          checkId: PLASTIC_HINGE_CHECK_ID,
          verdict: consistent ? 'pass' : 'fail',
          criterion,
          demand: worstIsMy ? userMy : userMz,
          capacity: worstIsMy ? normativeMy : normativeMz,
          unit: 'N·m',
          target,
          inputs: {
            ...capacity.inputs,
            provision: 'GB 50017-2017 表 4.4.1 + M_pl = Wpl·fy',
            strengthTable: STEEL_STRENGTH_TABLE_SOURCE,
            end,
            userMy,
            userMz,
            normativeMy,
            normativeMz,
            deviationMy,
            deviationMz,
            tolerance: PLASTIC_HINGE_CAPACITY_TOLERANCE,
            governingAxis: worstIsMy ? 'my' : 'mz',
          },
          codeVersion: GB50017_CODE_VERSION,
        })
      }

      if (!produced) {
        results.push(
          skippedFor(
            PLASTIC_HINGE_CHECK_ID,
            PLASTIC_HINGE_CRITERION,
            target,
            undefined,
            `构件 ${member.id} 声明了 plasticHinge，但 i/j 两端都没有容量：没有可复核的对象。` +
              '省略端 = 该端不设铰（容量无穷大）；两端都省略时应删除 plasticHinge。',
          ),
        )
      }
    }

    return results.length > 0
      ? results
      : [overallSkipped(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, '没有产生任何判据：声明了 plasticHinge 的构件都无法读取。')]
  },
}

/* ─────────────────────── 构件 → 单元（仅单段回退） ─────────────────────── */

interface ElementMatchSuccess {
  readonly ok: true
  readonly elementId: number
}
type ElementMatch = ElementMatchSuccess | { readonly ok: false; readonly reason: string }

/**
 * 在 `AnalysisModel` 上按**端点几何**定位单段构件的唯一单元。
 *
 * 只在 `CheckContext.memberElements` 缺省时作为回退使用：单段常截面构件的
 * 两端恰好就是两个结点，端点坐标 + `sectionId` 足以唯一认出它。多段构件
 * （`taper` / `segments > 1` / 虚面折点切分）**不能**走这里——端点只覆盖整根
 * 构件，几何匹配会把跨内所有单元都算成候选，所以调用方在进入本函数前就按
 * "缺映射"显式跳过了（见 `bendingSegments`）。
 *
 * 规范插件不 import 派生包（ADR-0018 的依赖方向）：有派生映射时直接用；
 * 没有时只处理能唯一确定的情况，不猜。
 */
function elementOfMember(
  joints: JointCoordinates,
  member: DocumentMemberV8,
  model: AnalysisModel,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
): ElementMatch {
  const points = memberEndPointsOf(joints, member)
  if (points === undefined) {
    return {
      ok: false,
      reason: `构件 ${member.id} 的 joints（${member.joints.join(', ')}）不是两个有效结点，无法在分析模型里定位对应单元。`,
    }
  }
  const [p0, p1] = points
  const sectionId = member.sectionId
  if (typeof sectionId !== 'string' || sectionId.trim() === '') {
    return { ok: false, reason: `构件 ${member.id} 没有 sectionId（v8 是字符串 id），无法在分析模型里按 sectionId 定位对应单元。` }
  }

  const matches: number[] = []
  for (const element of model.elements ?? []) {
    if (typeof element.type !== 'string' || !element.type.startsWith('frame3d')) continue
    if (!Array.isArray(element.nodes) || element.nodes.length !== 2) continue
    const props = element.props
    const elementSectionId = isRecord(props) ? props['sectionId'] : undefined
    // sectionId 是"当存在时"的额外约束：自定义 DerivationRules 不一定写它，
    // 而端点几何已经足够定位常截面构件。写错 sectionId 的单元则必须排除。
    if (elementSectionId !== undefined && String(elementSectionId) !== sectionId) continue
    const nodeI = element.nodes[0]
    const nodeJ = element.nodes[1]
    if (typeof nodeI !== 'number' || typeof nodeJ !== 'number') continue
    const a = coords.get(nodeI)
    const b = coords.get(nodeJ)
    if (a === undefined || b === undefined) continue
    const forward = samePoint(a, p0) && samePoint(b, p1)
    const backward = samePoint(a, p1) && samePoint(b, p0)
    if (forward || backward) matches.push(element.id)
  }

  if (matches.length === 1) {
    const id = matches[0]
    return id === undefined ? { ok: false, reason: `构件 ${member.id} 的单元匹配结果异常。` } : { ok: true, elementId: id }
  }
  if (matches.length === 0) {
    return {
      ok: false,
      reason:
        `在分析模型里找不到构件 ${member.id} 对应的 frame3d 单元（端点坐标 + sectionId=${sectionId} 精确匹配）。` +
        '可能原因：构件是只导荷面（surface.behavior=none 不派生单元）、单元由自定义派生规则生成（props 没有 sectionId）、' +
        '或结果对应的是另一份模型。没有端力就无法验算，不会猜一个单元。',
    }
  }
  return {
    ok: false,
    reason:
      `构件 ${member.id} 匹配到 ${matches.length} 个端点、截面都相同的单元（id: ${matches.join(', ')}）：` +
      '存在几何重复的构件或重复单元，无法唯一确定该取哪一段的端力。请删除重复构件。',
  }
}

/* ─────────────────── 分段计划与沿杆长内力包络 ─────────────────── */

/** 该段截面从哪来（写进 `inputs.controllingSegmentSectionSource`，计算书可追溯）。 */
type SegmentSectionSource = 'member-section' | 'taper-stepped' | 'taper-linear'

/** 沿杆长的一段：单元 + 该段截面 + 该段承载力。 */
interface BendingSegment {
  /** 该段在构件内的 0 基序号（i→j）。 */
  readonly index: number
  readonly elementId: number
  readonly startAt: number
  readonly endAt: number
  /** 单元两结点间距（m）：跨内弯矩重建的跨度。 */
  readonly elementLength: number
  readonly section: FrameSection | NormSection
  readonly sectionSource: SegmentSectionSource
  readonly capacity: MomentCapacity
  readonly capacityInputs: Readonly<Record<string, unknown>>
}

type BendingSegmentPlan =
  | { readonly ok: true; readonly segments: readonly BendingSegment[] }
  | { readonly ok: false; readonly reason: string }

/**
 * 把一根构件切成"沿杆长 i→j 的若干段"，每段带自己的截面与弹性抗弯承载力。
 *
 * 优先用 {@link CheckContext.memberElements}（派生给出的构件→单元映射）：
 * 常截面构件（含 `segments > 1` / 虚面折点切分）各段同截面；`taper` 构件按
 * 桩号 + `taperSegments` 重建每段截面（与派生 `planTaperedMember` 同口径）。
 * 没有映射时只处理能用端点几何唯一确定的单段构件，多段构件显式跳过。
 */
function bendingSegments(
  ctx: CheckContext,
  joints: JointCoordinates,
  member: DocumentMemberV8,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  material: StructMaterial,
  grade: string,
): BendingSegmentPlan {
  const map = ctx.memberElements
  if (map === undefined) return fallbackSingleSegment(ctx, joints, member, coords, material, grade)

  const ids = map.get(member.id)
  if (ids === undefined || ids.length === 0) {
    return {
      ok: false,
      reason:
        `派生映射（CheckContext.memberElements）里没有构件 ${member.id} 的单元：` +
        '该构件可能没有派生出 frame3d 单元（只导荷面 / 自定义规则），或映射与这份模型不是同一次派生。' +
        '没有单元就没有端力可验算，本判据不会猜一个。',
    }
  }
  for (const id of ids) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      return {
        ok: false,
        reason: `构件 ${member.id} 的 memberElements 含非法单元 id（${describeValue(id)}）：映射已损坏，无法定位各段。`,
      }
    }
  }

  return member.taper === undefined
    ? constantSectionSegments(ctx, joints, member, ids, coords, material, grade)
    : taperedSegments(ctx, joints, member, ids, coords, material, grade)
}

/**
 * 没有 `memberElements` 时的回退：只处理能用"两端结点坐标"唯一确定单元的单段构件。
 *
 * 多段构件在这里**必须**显式跳过：端点只覆盖整根构件，几何匹配会把跨内所有
 * 单元都算成候选；只取首段/末段会漏掉跨内极值（静默低估或高估）。
 */
function fallbackSingleSegment(
  ctx: CheckContext,
  joints: JointCoordinates,
  member: DocumentMemberV8,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  material: StructMaterial,
  grade: string,
): BendingSegmentPlan {
  const missingMappingNote =
    '请由编排层（StructWorkbench）把派生结果的 memberToElements 填进 CheckContext.memberElements 后再验算。'
  if (member.taper !== undefined) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 是变截面（taper）：它被派生为多段 frame3d，需要按段取截面做内力包络，` +
        '但当前 CheckContext 没有提供 memberElements（构件→单元映射）。' +
        '端点几何只能唯一认出单段构件；只取首段会漏掉跨内极值，因此显式跳过。' +
        missingMappingNote,
    }
  }
  if (
    typeof member.segments === 'number' &&
    Number.isInteger(member.segments) &&
    member.segments > 1
  ) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 声明了 segments=${String(member.segments)}（构件级等分细分）：` +
        '它被派生为多段 frame3d，需要沿杆长做内力包络，但当前 CheckContext 没有提供 memberElements。' +
        '只验首段 / 末段都会漏掉跨内极值，因此显式跳过。' +
        missingMappingNote,
    }
  }

  const element = elementOfMember(joints, member, ctx.model, coords)
  if (!element.ok) return { ok: false, reason: element.reason }
  const section = sectionOf(ctx.document, member)
  if (section === undefined) return { ok: false, reason: missingSectionReason(member) }
  const capacity = elasticMomentCapacityOutcome(section, material, grade)
  if (!capacity.available) return { ok: false, reason: capacity.reason }
  const principalAngle = numberOf(capacity.inputs['principalAngle']) ?? 0
  if (Math.abs(principalAngle) > 1e-12) {
    return { ok: false, reason: obliquePrincipalAngleReason(section, principalAngle) }
  }

  const points = memberEndPointsOf(joints, member)
  const length =
    points === undefined
      ? Number.NaN
      : Math.hypot(points[1][0] - points[0][0], points[1][1] - points[0][1], points[1][2] - points[0][2])
  if (!Number.isFinite(length) || length <= 0) {
    return { ok: false, reason: `构件 ${member.id} 的两个控制点无法给出正的杆长（${String(length)}）：无法重建跨内弯矩。` }
  }

  return {
    ok: true,
    segments: [
      {
        index: 0,
        elementId: element.elementId,
        startAt: 0,
        endAt: 1,
        elementLength: length,
        section,
        sectionSource: 'member-section',
        capacity: capacity.value,
        capacityInputs: capacity.inputs,
      },
    ],
  }
}

/** 常截面构件（`segments > 1`、虚面折点切分、或单段）：各段同截面、同承载力。 */
function constantSectionSegments(
  ctx: CheckContext,
  joints: JointCoordinates,
  member: DocumentMemberV8,
  ids: readonly number[],
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  material: StructMaterial,
  grade: string,
): BendingSegmentPlan {
  const section = sectionOf(ctx.document, member)
  if (section === undefined) return { ok: false, reason: missingSectionReason(member) }
  const capacity = elasticMomentCapacityOutcome(section, material, grade)
  if (!capacity.available) return { ok: false, reason: capacity.reason }
  const principalAngle = numberOf(capacity.inputs['principalAngle']) ?? 0
  if (Math.abs(principalAngle) > 1e-12) {
    return { ok: false, reason: obliquePrincipalAngleReason(section, principalAngle) }
  }

  const segments: BendingSegment[] = []
  for (const [index, elementId] of ids.entries()) {
    const location = locateFrameElement(joints, ctx.model, coords, member, elementId)
    if (!location.ok) return { ok: false, reason: location.reason }
    const label = `构件 ${member.id} 的第 ${index + 1} 段（单元 ${elementId}）`
    const mismatch = derivedSectionCrossCheck(location.element, capacity.inputs, label)
    if (mismatch !== undefined) return { ok: false, reason: mismatch }
    segments.push({
      index,
      elementId,
      startAt: location.startAt,
      endAt: location.endAt,
      elementLength: location.length,
      section,
      sectionSource: 'member-section',
      capacity: capacity.value,
      capacityInputs: capacity.inputs,
    })
  }
  return { ok: true, segments }
}

/**
 * 变截面构件：按桩号重建派生的段计划，再把每个单元映射到它所在的计划段。
 *
 * 单元 → 计划段用**单元中点**的归一化桩号（从两端结点坐标投影得到）判断，
 * 与派生 `planTaperedMember` 的 `midAt` 口径一致。虚面折点会在计划段内部
 * 再切一刀，但那些段的截面仍取**所在计划段**的截面（派生也是这么做的）。
 */
function taperedSegments(
  ctx: CheckContext,
  joints: JointCoordinates,
  member: DocumentMemberV8,
  ids: readonly number[],
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  material: StructMaterial,
  grade: string,
): BendingSegmentPlan {
  const plan = taperPlanOf(member, ctx.document)
  if (!plan.ok) return { ok: false, reason: plan.reason }

  const segments: BendingSegment[] = []
  for (const [index, elementId] of ids.entries()) {
    const location = locateFrameElement(joints, ctx.model, coords, member, elementId)
    if (!location.ok) return { ok: false, reason: location.reason }
    const midAt = (location.startAt + location.endAt) / 2
    const planIndex = planSegmentIndexAt(plan.segments, midAt)
    if (planIndex < 0) {
      return {
        ok: false,
        reason:
          `构件 ${member.id} 的第 ${index + 1} 段（单元 ${elementId}）中点 at=${formatNumber(midAt)} ` +
          '落在变截面桩号范围之外：memberElements 与文档的 taper.stations 不是同一份几何，' +
          '无法确定该段截面。请重新派生 / 求解后再验算。',
      }
    }
    const planSegment = plan.segments[planIndex]
    if (planSegment === undefined) {
      return { ok: false, reason: `构件 ${member.id} 的变截面第 ${planIndex + 1} 段下标越界：请报告这个缺陷。` }
    }
    const capacity = elasticMomentCapacityOutcome(planSegment.section, material, grade)
    if (!capacity.available) {
      return {
        ok: false,
        reason:
          `构件 ${member.id} 的变截面第 ${planIndex + 1} 段` +
          `（at ${formatNumber(planSegment.startAt)}→${formatNumber(planSegment.endAt)}，` +
          `截面「${sectionNameOf(planSegment.section)}」）算不出抗弯承载力：${capacity.reason}`,
      }
    }
    const principalAngle = numberOf(capacity.inputs['principalAngle']) ?? 0
    if (Math.abs(principalAngle) > 1e-12) {
      return {
        ok: false,
        reason:
          `构件 ${member.id} 的变截面第 ${planIndex + 1} 段（截面「${sectionNameOf(planSegment.section)}」）：` +
          obliquePrincipalAngleReason(planSegment.section, principalAngle),
      }
    }
    const label = `构件 ${member.id} 的变截面第 ${planIndex + 1} 段（单元 ${elementId}）`
    const mismatch = derivedSectionCrossCheck(location.element, capacity.inputs, label)
    if (mismatch !== undefined) return { ok: false, reason: mismatch }

    segments.push({
      index,
      elementId,
      startAt: location.startAt,
      endAt: location.endAt,
      elementLength: location.length,
      section: planSegment.section,
      sectionSource: plan.kind === 'stepped' ? 'taper-stepped' : 'taper-linear',
      capacity: capacity.value,
      capacityInputs: capacity.inputs,
    })
  }
  return { ok: true, segments }
}

/* ───────────────────── 变截面段计划（与派生同口径） ───────────────────── */

interface TaperPlanStation {
  readonly at: number
  readonly section: FrameSection
}

interface TaperPlanSegment {
  readonly startAt: number
  readonly endAt: number
  readonly section: FrameSection | NormSection
}

type TaperPlanResult =
  | {
      readonly ok: true
      readonly kind: 'linear' | 'stepped'
      readonly segments: readonly TaperPlanSegment[]
    }
  | { readonly ok: false; readonly reason: string }

/**
 * 在文档侧重建派生 `planTaperedMember` 的段计划（桩号区间 × `taperSegments`）。
 *
 * 这里**不重写**截面公式：段截面交给 `capacity.ts`（与派生共用形状注册表）。
 * `linear` 的段截面是"按段中点桩号比例插值尺寸参数"得到的合成截面，名称写成
 * `A → B`，与派生的 `taperSectionAtMidpoint` 一致。
 *
 * 与派生唯一的差别是**参数错误处理**：派生抛异常（文档校验失败），这里返回
 * 可操作的 `reason` 让判据产出 `skipped`（ADR-0018 §八：不许静默）。
 */
function taperPlanOf(
  member: DocumentMemberV8,
  document: ProjectDocumentV8,
): TaperPlanResult {
  const rawTaper: unknown = member.taper
  if (!isRecord(rawTaper)) {
    return {
      ok: false,
      reason: `构件 ${member.id} 的 taper 不是对象（实际 ${describeValue(rawTaper)}）：无法读取桩号与分段方式。`,
    }
  }
  const rawKind = rawTaper['kind']
  if (rawKind !== 'linear' && rawKind !== 'stepped') {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的 taper.kind=${describeValue(rawKind)} 不可识别：` +
        '只支持 "linear"（桩号间线性插值）或 "stepped"（取下侧桩号截面）。',
    }
  }
  const kind: 'linear' | 'stepped' = rawKind

  const rawStations: unknown = rawTaper['stations']
  if (!Array.isArray(rawStations) || rawStations.length < 2) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的 taper.stations 不是至少 2 个桩号的数组（实际 ${describeValue(rawStations)}）：` +
        '没有桩号就无法确定每段截面。',
    }
  }
  const stations: TaperPlanStation[] = []
  let previousAt = Number.NEGATIVE_INFINITY
  for (const [index, rawStation] of rawStations.entries()) {
    if (!isRecord(rawStation)) {
      return { ok: false, reason: `构件 ${member.id} 的 taper.stations[${index}] 不是对象（实际 ${describeValue(rawStation)}）。` }
    }
    const at = numberOf(rawStation['at'])
    if (at === undefined) {
      return {
        ok: false,
        reason: `构件 ${member.id} 的 taper.stations[${index}].at=${describeValue(rawStation['at'])} 不是有限数值：桩号是 [0,1] 的归一化位置。`,
      }
    }
    if (!(at > previousAt)) {
      return {
        ok: false,
        reason:
          `构件 ${member.id} 的 taper.stations[${index}].at=${formatNumber(at)} 未严格大于前一个桩号：` +
          '重复 / 倒序桩号无法唯一确定段截面。',
      }
    }
    const sectionId = rawStation['sectionId']
    if (typeof sectionId !== 'string' || sectionId.trim() === '') {
      return {
        ok: false,
        reason: `构件 ${member.id} 的 taper.stations[${index}].sectionId=${describeValue(sectionId)} 不是正整数截面 id。`,
      }
    }
    const section = sectionById(document, sectionId)
    if (section === undefined) {
      return {
        ok: false,
        reason:
          `构件 ${member.id} 的 taper.stations[${index}] 引用了不存在的截面 ${sectionId}：` +
          '没有该截面就没有该段的 W，无法验算。',
      }
    }
    stations.push({ at, section })
    previousAt = at
  }
  const first = stations[0]
  const last = stations[stations.length - 1]
  if (first === undefined || last === undefined) {
    return { ok: false, reason: `构件 ${member.id} 的 taper.stations 解析后为空：请报告这个缺陷。` }
  }
  if (first.at !== 0 || last.at !== 1) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的 taper.stations 必须包含 at=0 与 at=1（实际首 ${formatNumber(first.at)}、` +
        `末 ${formatNumber(last.at)}）：缺端部桩号时端部截面只能靠外推猜，判据不替用户选外推规则。`,
    }
  }

  let perInterval = TAPER_DEFAULT_SEGMENTS
  const rawPerInterval: unknown = member.taperSegments
  if (rawPerInterval !== undefined) {
    if (
      typeof rawPerInterval !== 'number' ||
      !Number.isInteger(rawPerInterval) ||
      rawPerInterval < TAPER_MIN_SEGMENTS ||
      rawPerInterval > TAPER_MAX_SEGMENTS
    ) {
      return {
        ok: false,
        reason:
          `构件 ${member.id} 的 taperSegments=${describeValue(rawPerInterval)} 非法：` +
          `必须是 ${TAPER_MIN_SEGMENTS}–${TAPER_MAX_SEGMENTS} 的整数（每两个桩号之间的细分份数）。`,
      }
    }
    perInterval = rawPerInterval
  }

  // 段数上限与派生一致：超过时派生本来就不会产出结果；这里再挡一次，
  // 避免从"旧结果 + 新文档"组合里造出失控的循环。
  const totalSegments = (stations.length - 1) * perInterval
  if (totalSegments > TAPER_TOTAL_SEGMENTS_MAX) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的变截面总段数 ${String(totalSegments)}` +
        `（（${String(stations.length)} 桩号 − 1）× ${String(perInterval)}）超过上限 ` +
        `${String(TAPER_TOTAL_SEGMENTS_MAX)} 段：段数失控时无法在验算里逐段取端力，请降低 taperSegments 或桩号数。`,
    }
  }

  const segments: TaperPlanSegment[] = []
  for (let index = 0; index + 1 < stations.length; index += 1) {
    const a = stations[index]
    const b = stations[index + 1]
    if (a === undefined || b === undefined) {
      return { ok: false, reason: `构件 ${member.id} 的桩号列表有空洞：请报告这个缺陷。` }
    }
    const span = b.at - a.at
    for (let step = 0; step < perInterval; step += 1) {
      // 桩号处精确取端点值（与派生同一写法）：浮点累加可能让相邻段不共享边界。
      const startAt = step === 0 ? a.at : a.at + (span * step) / perInterval
      const endAt = step === perInterval - 1 ? b.at : a.at + (span * (step + 1)) / perInterval
      const midAt = (startAt + endAt) / 2
      const localT = span === 0 ? 0 : (midAt - a.at) / span
      if (kind === 'stepped') {
        // 阶梯化：整段取下侧桩号的常截面（派生 `taperSectionAtMidpoint` 同口径）。
        segments.push({ startAt, endAt, section: a.section })
        continue
      }
      const interpolated = interpolateTaperSection(
        a.section,
        b.section,
        localT,
        `构件 ${member.id} 的桩号区间 at ${formatNumber(a.at)}→${formatNumber(b.at)}`,
      )
      if (!interpolated.ok) return { ok: false, reason: interpolated.reason }
      segments.push({ startAt, endAt, section: interpolated.section })
    }
  }
  return { ok: true, kind, segments }
}

/**
 * `linear` 变截面的段截面：插值**尺寸参数**后交给形状公式（与派生同口径）。
 *
 * 派生在两端形状不同 / 带显式 `properties` 时改走"线性插值截面特性（A/Iu/Iv/J）"
 * 的近似路径；那条路径得到的 `W` 不是文档里任何一个截面的 `W`，判据无法从
 * 文档侧唯一重建，因此这里显式失败并给出改法——不猜一个等效截面。
 */
function interpolateTaperSection(
  a: FrameSection,
  b: FrameSection,
  localT: number,
  label: string,
): { readonly ok: true; readonly section: NormSection } | { readonly ok: false; readonly reason: string } {
  const aName = sectionNameOf(a)
  const bName = sectionNameOf(b)
  const aView = normSectionOf(a)
  const bView = normSectionOf(b)
  if (!aView.ok || !bView.ok) {
    return {
      ok: false,
      reason:
        `${label}：桩号截面无法转换为规范几何视图（` +
        `${aView.ok ? 'i 端可解析' : aView.reason}；${bView.ok ? 'j 端可解析' : bView.reason}）。` +
        '组合截面 / 钢筋层截面不支持变截面插值。',
    }
  }
  const aSection = aView.section
  const bSection = bView.section
  if (aSection.shape !== bSection.shape) {
    return {
      ok: false,
      reason:
        `${label}：两端截面形状不同（${aSection.shape} / ${bSection.shape}），派生会改为` +
        '线性插值截面特性（A/Iu/Iv/J）的近似路径；该段 W 不是文档里任何截面的 W，' +
        '判据无法唯一重建。请改用 stepped，或让两端同形状并补齐相同的尺寸参数。',
    }
  }
  const aParams = aSection.params
  const bParams = bSection.params
  const keysA = Object.keys(aParams).sort()
  const keysB = Object.keys(bParams).sort()
  if (keysA.length !== keysB.length || keysA.some((key, index) => key !== keysB[index])) {
    return {
      ok: false,
      reason:
        `${label}：两端截面同为 ${aSection.shape}，但尺寸参数的键不同` +
        `（${keysA.join(' / ') || '空'} vs ${keysB.join(' / ') || '空'}）；` +
        '同形状尺寸插值要求两端给出同一组尺寸键。请补齐缺失的尺寸，或改用 stepped。',
    }
  }
  const params: Record<string, number> = {}
  for (const key of keysA) {
    const start = aParams[key]
    const end = bParams[key]
    if (
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      typeof end !== 'number' ||
      !Number.isFinite(end)
    ) {
      return {
        ok: false,
        reason:
          `${label}：尺寸参数 ${key} 不是有限数值（${describeValue(start)} / ${describeValue(end)}）；` +
          '尺寸是米制有限数，无法插值。',
      }
    }
    params[key] = start + (end - start) * localT
  }

  const thickness = normThicknessOf(aSection.shape, params)
  return {
    ok: true,
    section: {
      id: aSection.id,
      // 名字写明是插值得到的截面（与派生 `taperSectionAtMidpoint` 同名），
      // 计算书里能一眼看出"这一段不是文档里的某个截面"。
      name: `${aName} → ${bName}`,
      shape: aSection.shape,
      params,
      principalAngle: 0,
      ...(thickness === undefined
        ? {}
        : { thicknessMm: thickness.mm, thicknessBasis: thickness.basis }),
    },
  }
}

/** 归一化桩号 `midAt` 落在哪个计划段（与派生 `midAt <= endAt` 的推进规则一致）。 */
function planSegmentIndexAt(segments: readonly TaperPlanSegment[], midAt: number): number {
  const first = segments[0]
  const last = segments[segments.length - 1]
  if (first === undefined || last === undefined) return -1
  if (midAt < first.startAt || midAt > last.endAt) return -1
  let index = 0
  while (index + 1 < segments.length) {
    const current = segments[index]
    if (current === undefined) return -1
    if (midAt <= current.endAt) break
    index += 1
  }
  return index
}

/* ───────────────────── 构件 → 单元（派生映射）定位 ───────────────────── */

interface FrameElementLocation {
  readonly ok: true
  readonly startAt: number
  readonly endAt: number
  /** 单元两结点间距（m）：内部力重建的跨度。 */
  readonly length: number
  /** 原始单元对象：交叉核对 `props` 用；判据不写它。 */
  readonly element: unknown
}

type FrameElementLocationResult =
  | FrameElementLocation
  | { readonly ok: false; readonly reason: string }

/**
 * 按 `memberElements` 给的单元 id 在 `model` 里定位，并把两端结点投影到构件轴线上
 * 得到该段的归一化区间 `[startAt, endAt]`。
 *
 * 逐段核对而不是信任映射：单元必须存在、是 `frame3d*`、两端结点都落在构件轴线
 * 上。对不上说明"映射与这份模型不是同一次派生"，这时取端力只会配错段。
 */
function locateFrameElement(
  joints: JointCoordinates,
  model: AnalysisModel,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  member: DocumentMemberV8,
  elementId: number,
): FrameElementLocationResult {
  const element = findModelElement(model, elementId)
  if (element === undefined) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的 memberElements 指向单元 ${elementId}，但 model.elements 里没有它：` +
        '映射与模型不是同一份派生，无法取该段端力。请重新派生 / 求解后再验算。',
    }
  }
  if (!isRecord(element)) {
    return { ok: false, reason: `单元 ${elementId} 不是对象（实际 ${describeValue(element)}）：无法读取结点。` }
  }
  const type = element['type']
  if (typeof type !== 'string' || !type.startsWith('frame3d')) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的单元 ${elementId} 类型是 ${describeValue(type)}，不是 frame3d*：` +
        '本判据只从 frame3d* 的 12 元组端力读弯矩；其它单元类型需要各自的验算条文。',
    }
  }
  const nodes = element['nodes']
  if (!Array.isArray(nodes) || nodes.length !== 2) {
    return { ok: false, reason: `单元 ${elementId} 的 nodes 不是两个结点：无法确定该段区间。` }
  }
  const nodeI: unknown = nodes[0]
  const nodeJ: unknown = nodes[1]
  if (typeof nodeI !== 'number' || typeof nodeJ !== 'number') {
    return { ok: false, reason: `单元 ${elementId} 的结点 id 不是数字（${describeValue(nodeI)} / ${describeValue(nodeJ)}）。` }
  }
  const nodeCoordI = coords.get(nodeI)
  const nodeCoordJ = coords.get(nodeJ)
  if (nodeCoordI === undefined || nodeCoordJ === undefined) {
    return {
      ok: false,
      reason:
        `单元 ${elementId} 的结点 ${nodeI} / ${nodeJ} 在 model.nodes 里找不到坐标：` +
        '没有几何就无法把它映射到构件桩号，也不会去猜区间。',
    }
  }

  const axis = memberAxis(joints, member)
  if (!axis.ok) return { ok: false, reason: axis.reason }
  const tI = projectStation(nodeCoordI, axis.origin, axis.direction, axis.lengthSquared)
  const tJ = projectStation(nodeCoordJ, axis.origin, axis.direction, axis.lengthSquared)
  if (tI === undefined || tJ === undefined) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的单元 ${elementId} 有结点不在构件轴线上：memberElements 与模型几何不一致，` +
        '无法确定该段的归一化桩号。请重新派生 / 求解后再验算。',
    }
  }
  // 投影到轴上的参数允许浮点误差越界一点点；超出这个容差说明端点真的不在杆上。
  const tolerance = 1e-9
  if (tI < -tolerance || tI > 1 + tolerance || tJ < -tolerance || tJ > 1 + tolerance) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的单元 ${elementId} 端点投影到桩号 ${formatNumber(tI)} / ${formatNumber(tJ)}，` +
        '超出 [0,1]：memberElements 与模型几何不一致，无法确定该段位置。',
    }
  }
  const startAt = Math.max(0, Math.min(1, Math.min(tI, tJ)))
  const endAt = Math.max(0, Math.min(1, Math.max(tI, tJ)))
  if (!(endAt > startAt)) {
    return {
      ok: false,
      reason: `构件 ${member.id} 的单元 ${elementId} 投影后长度为 0（at=${formatNumber(startAt)}）：无法作为一段验算。`,
    }
  }
  const length = Math.hypot(
    nodeCoordJ[0] - nodeCoordI[0],
    nodeCoordJ[1] - nodeCoordI[1],
    nodeCoordJ[2] - nodeCoordI[2],
  )
  if (!Number.isFinite(length) || length <= 0) {
    return {
      ok: false,
      reason: `构件 ${member.id} 的单元 ${elementId} 两结点距离 ${String(length)} 非法：无法重建跨内弯矩。`,
    }
  }
  return { ok: true, startAt, endAt, length, element }
}

/** 构件轴线（`points[0] → points[1]`）；端点重合时无法投影。 */
function memberAxis(
  joints: JointCoordinates,
  member: DocumentMemberV8,
): { readonly ok: true; readonly origin: readonly [number, number, number]; readonly direction: readonly [number, number, number]; readonly lengthSquared: number } | { readonly ok: false; readonly reason: string } {
  const points = memberEndPointsOf(joints, member)
  if (points === undefined) {
    return {
      ok: false,
      reason: `构件 ${member.id} 的 joints（${member.joints.join(', ')}）不是两个有效结点，无法把单元映射到桩号。`,
    }
  }
  const origin = points[0]
  const end = points[1]
  const direction = [end[0] - origin[0], end[1] - origin[1], end[2] - origin[2]] as const
  const lengthSquared =
    direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]
  if (!(lengthSquared > 0) || !Number.isFinite(lengthSquared)) {
    return { ok: false, reason: `构件 ${member.id} 的两个控制点重合或坐标非有限数，无法确定杆轴方向。` }
  }
  return { ok: true, origin, direction, lengthSquared }
}

/** 结点投影到构件轴线上的归一化参数；离轴线超过结点合并容差 → `undefined`。 */
function projectStation(
  point: readonly [number, number, number],
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  lengthSquared: number,
): number | undefined {
  const dx = point[0] - origin[0]
  const dy = point[1] - origin[1]
  const dz = point[2] - origin[2]
  const t = (dx * direction[0] + dy * direction[1] + dz * direction[2]) / lengthSquared
  const perpendicular = Math.hypot(
    dx - t * direction[0],
    dy - t * direction[1],
    dz - t * direction[2],
  )
  // 与派生的结点合并容差一致（1e-6 m）：单元端点在构件轴线上。
  if (!Number.isFinite(t) || !Number.isFinite(perpendicular) || perpendicular > 1e-6) {
    return undefined
  }
  return t
}

function findModelElement(model: AnalysisModel, elementId: number): unknown {
  const elements: unknown = model.elements
  if (!Array.isArray(elements)) return undefined
  return elements.find((candidate: unknown) => isRecord(candidate) && candidate['id'] === elementId)
}

/**
 * 交叉核对"文档侧重建的段截面"与"派生写进单元的截面特性"。
 *
 * 默认派生会把 `Wu/Wv/principalAngle` 写进 `props`（与刚度无关、但决定验算能取到
 * 什么）。判据按文档重建段截面，若两者对不上，说明这次派生用的不是文档口径
 * （自定义 `propsFor` 改写了截面），拿重建的 W 去比端力会得到错误结论——显式跳过。
 * props 没写这些键（自定义规则）时无法核对，按"文档口径"继续。
 */
function derivedSectionCrossCheck(
  element: unknown,
  expectedInputs: Readonly<Record<string, unknown>>,
  label: string,
): string | undefined {
  if (!isRecord(element)) return undefined
  const props = element['props']
  if (!isRecord(props)) return undefined
  for (const key of ['Wv', 'Ww'] as const) {
    const derived = numberOf(props[key])
    const expected = numberOf(expectedInputs[key])
    if (derived === undefined || expected === undefined) continue
    const scale = Math.max(Math.abs(expected), Number.MIN_VALUE)
    if (Math.abs(derived - expected) / scale > 1e-9) {
      return (
        `${label}：派生单元 props.${key}=${formatNumber(derived)} 与按文档截面重建的 ` +
        `${key}=${formatNumber(expected)} 不一致。判据按文档的段截面算承载力；不一致说明这次派生` +
        '用的段截面与文档口径不同（自定义派生规则改写了截面特性？），继续算会把端力与错误的抗力相比。' +
        '请核对派生规则，或让 props 与文档截面一致。'
      )
    }
  }
  const derivedAngle = numberOf(props['principalAngle'])
  const expectedAngle = numberOf(expectedInputs['principalAngle'])
  if (
    derivedAngle !== undefined &&
    expectedAngle !== undefined &&
    Math.abs(derivedAngle - expectedAngle) > 1e-12
  ) {
    return (
      `${label}：派生单元 props.principalAngle=${formatNumber(derivedAngle)} 与按文档截面重建的 ` +
      `${formatNumber(expectedAngle)} 不一致：主轴口径不同会让单轴 |M|/(W·f) 的张冠李戴。` +
      '请核对派生规则，或让 props 与文档截面一致。'
    )
  }
  return undefined
}

/* ───────────────── 跨内内力重建（端力 + 单元分布荷载） ───────────────── */

/**
 * frame3d 的 `ElementLoad.components` 下标（局部 `[qx,qy,qz,mx,my,mz]`，N/m）。
 *
 * 跨内**弯矩**只由 `qy/qz` 决定：`qx` 只进轴力（本判据不做轴力条文），
 * `mx/my/mz` 是分布力矩（重建公式没有它们的位置）。遇到非零的分布力矩
 * 显式跳过，而不是把它的贡献静默漏掉。
 */
const SPAN_LOAD_COMPONENT_COUNT = 6
const SPAN_LOAD_QY = 1
const SPAN_LOAD_QZ = 2
/** 本判据不重建的分量：轴向 qx、扭转 mx、分布弯矩 my/mz。 */
const SPAN_LOAD_UNSUPPORTED = [0, 3, 4, 5] as const

/** 一段 frame 单元在本工况下的局部横向分布荷载（i / j 端集度，N/m）。 */
interface SpanLoad {
  readonly qy1: number
  readonly qy2: number
  readonly qz1: number
  readonly qz2: number
}

const ZERO_SPAN_LOAD: SpanLoad = { qy1: 0, qy2: 0, qz1: 0, qz2: 0 }

function isZeroSpanLoad(load: SpanLoad): boolean {
  return load.qy1 === 0 && load.qy2 === 0 && load.qz1 === 0 && load.qz2 === 0
}

function addScaledSpanLoad(base: SpanLoad, add: SpanLoad, factor: number): SpanLoad {
  return {
    qy1: base.qy1 + add.qy1 * factor,
    qy2: base.qy2 + add.qy2 * factor,
    qz1: base.qz1 + add.qz1 * factor,
    qz2: base.qz2 + add.qz2 * factor,
  }
}

/**
 * 一个工况的荷载表。
 *
 * **为什么从 `AnalysisModel.cases` 读**：`CaseResult` 只带端力，不带"施加了什么
 * 分布荷载"；同一次求解的输入在 `model.cases`（IR 的工况表）里，按工况名与
 * `result.cases` 对应。`CheckContext` 的 `model` 与 `result` 由编排层保证来自
 * 同一次派生（`result.provenance.inputHash`），所以按名字取到的就是这次求解
 * 真正施加的 `elementLoads` / `gravity`。
 *
 * 三条边界：
 *  - 工况不在 `model.cases` 里（外部构造 / 映射错位）→ 失败并给出原因，
 *    **不**假设"没有分布荷载"；
 *  - 只记录作用在 `frame3d*` 单元上的荷载：壳 / Link 的荷载不影响框架跨内弯矩；
 *  - `gravity` 不在这里折算成分布荷载（那是每个单元按 density·A 的投影，
 *    见 {@link spanLoadOfElement}）。
 */
interface CaseLoadTable {
  readonly name: string
  /** IR 自重系数（不是加速度）：0 = 不施加自重。 */
  readonly gravity: number
  /** `gravityElements` 范围；缺省 = 全部单元。 */
  readonly gravityElementIds: ReadonlySet<number> | undefined
  /** 仅 IR `elementLoads`（未含自重）。 */
  readonly spanLoads: ReadonlyMap<number, SpanLoad>
  /**
   * 连续加载链的前驱工况名（`AnalysisModel.cases[].continuesFrom`）。
   *
   * 非空时本工况的荷载是**增量**，`CaseResult` 的端力对应的是累计荷载；
   * 只用本步增量的 `elementLoads` 重建跨内弯矩会漏掉前序荷载——显式跳过。
   */
  readonly continuesFrom: string | undefined
  /**
   * 二阶 / 几何非线性工况（`p-delta` / `arc-length` / `displacement-control`）。
   *
   * 这类结果的内力含**几何刚度**贡献：即使跨内没有分布荷载，M(x) 也不是两端
   * 弯矩的直线（轴力在变形后的侧移上产生附加弯矩）。只用参考构形静力重建会
   * 低估跨内极值，所以必须走"端力+荷载+平衡自检"的路径，对不上就 skipped。
   */
  readonly secondOrder: boolean
}

type CaseLoadTableResult =
  | { readonly ok: true; readonly table: CaseLoadTable }
  | { readonly ok: false; readonly reason: string }

function caseLoadTable(model: AnalysisModel, name: string): CaseLoadTableResult {
  const rawCases: unknown = model.cases
  if (!Array.isArray(rawCases)) {
    return {
      ok: false,
      reason:
        `分析模型没有工况表（AnalysisModel.cases），无法确定工况「${name}」施加了哪些单元分布荷载：` +
        '没有荷载就不能重建跨内弯矩，本判据不会把"不知道"当成"荷载为零"。',
    }
  }
  let rawCase: unknown
  for (const candidate of rawCases) {
    if (isRecord(candidate) && candidate['name'] === name) {
      rawCase = candidate
      break
    }
  }
  if (rawCase === undefined) {
    return {
      ok: false,
      reason:
        `分析模型的工况表里没有名为「${name}」的工况，无法确定它施加了哪些单元分布荷载：` +
        '结果与模型可能不是同一次派生/求解。没有荷载就不能重建跨内弯矩。',
    }
  }
  if (!isRecord(rawCase)) {
    return { ok: false, reason: `分析模型里工况「${name}」不是对象（${describeValue(rawCase)}），无法读取荷载。` }
  }

  const rawGravity: unknown = rawCase['gravity']
  let gravity = 0
  if (rawGravity !== undefined) {
    if (typeof rawGravity !== 'number' || !Number.isFinite(rawGravity) || rawGravity < 0) {
      return {
        ok: false,
        reason:
          `工况「${name}」的 gravity=${describeValue(rawGravity)} 不是非负有限数：` +
          '自重系数非法时无法重建跨内弯矩。',
      }
    }
    gravity = rawGravity
  }

  let gravityElementIds: ReadonlySet<number> | undefined
  const rawGravityElements: unknown = rawCase['gravityElements']
  if (rawGravityElements !== undefined) {
    if (!Array.isArray(rawGravityElements)) {
      return {
        ok: false,
        reason: `工况「${name}」的 gravityElements 不是数组（${describeValue(rawGravityElements)}）：无法确定自重范围。`,
      }
    }
    const ids = new Set<number>()
    for (const value of rawGravityElements) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        return {
          ok: false,
          reason: `工况「${name}」的 gravityElements 含非法单元 id（${describeValue(value)}）：无法确定自重范围。`,
        }
      }
      ids.add(value)
    }
    gravityElementIds = ids
  }

  const rawContinuesFrom: unknown = rawCase['continuesFrom']
  const continuesFrom = typeof rawContinuesFrom === 'string' && rawContinuesFrom !== '' ? rawContinuesFrom : undefined

  const rawType: unknown = rawCase['type']
  const rawSpec: unknown = rawCase['spec']
  const rawSolution = isRecord(rawSpec) ? rawSpec['solution'] : undefined
  const secondOrder =
    rawType === 'nonlinear-static' &&
    (rawSolution === 'p-delta' || rawSolution === 'arc-length' || rawSolution === 'displacement-control')

  const spanLoads = new Map<number, SpanLoad>()
  const rawLoads: unknown = rawCase['elementLoads']
  if (rawLoads !== undefined && !Array.isArray(rawLoads)) {
    return { ok: false, reason: `工况「${name}」的 elementLoads 不是数组（${describeValue(rawLoads)}）：无法读取分布荷载。` }
  }
  for (const [index, rawLoad] of (rawLoads ?? []).entries()) {
    const label = `工况「${name}」的 elementLoads[${index}]`
    if (!isRecord(rawLoad)) {
      return { ok: false, reason: `${label} 不是对象（${describeValue(rawLoad)}）：无法读取分布荷载。` }
    }
    const elementId = rawLoad['element']
    if (typeof elementId !== 'number' || !Number.isInteger(elementId) || elementId <= 0) {
      return { ok: false, reason: `${label} 的 element=${describeValue(elementId)} 不是正整数单元 id。` }
    }
    const elementType = elementTypeOf(model, elementId)
    if (elementType === undefined) {
      return {
        ok: false,
        reason: `${label} 引用的单元 ${elementId} 不在模型里：模型与结果不是同一份，无法重建跨内弯矩。`,
      }
    }
    // 壳 / Link 等非框架单元的荷载不影响框架跨内弯矩；不参与，也不因此失败。
    if (!elementType.startsWith('frame3d')) continue

    const components = rawLoad['components']
    if (!Array.isArray(components) || components.length < SPAN_LOAD_COMPONENT_COUNT) {
      return {
        ok: false,
        reason:
          `${label} 的 components 不是 ${SPAN_LOAD_COMPONENT_COUNT} 元数组（实际 ${describeValue(components)}）：` +
          'frame3d 的分量约定是 [qx,qy,qz,mx,my,mz]，无法读取横向荷载。',
      }
    }
    const rawRamp = rawLoad['ramp']
    if (rawRamp !== undefined && (!Array.isArray(rawRamp) || rawRamp.length !== components.length)) {
      return {
        ok: false,
        reason: `${label} 的 ramp 与 components 长度不一致（${describeValue(rawRamp)}）：梯形荷载无法按分量对应。`,
      }
    }
    const component = (offset: number): number | undefined => {
      const value = components[offset]
      if (value === undefined) return undefined
      if (typeof value !== 'number' || !Number.isFinite(value)) return Number.NaN
      return value
    }
    const qy1 = component(SPAN_LOAD_QY) ?? 0
    const qz1 = component(SPAN_LOAD_QZ) ?? 0
    const rawQy2 = Array.isArray(rawRamp) ? rawRamp[SPAN_LOAD_QY] : undefined
    const rawQz2 = Array.isArray(rawRamp) ? rawRamp[SPAN_LOAD_QZ] : undefined
    const qy2 = rawQy2 === undefined ? qy1 : typeof rawQy2 === 'number' && Number.isFinite(rawQy2) ? rawQy2 : Number.NaN
    const qz2 = rawQz2 === undefined ? qz1 : typeof rawQz2 === 'number' && Number.isFinite(rawQz2) ? rawQz2 : Number.NaN
    if (!Number.isFinite(qy1) || !Number.isFinite(qz1) || !Number.isFinite(qy2) || !Number.isFinite(qz2)) {
      return { ok: false, reason: `${label} 的 qy/qz 含非有限数值：无法重建跨内弯矩。` }
    }
    for (const offset of SPAN_LOAD_UNSUPPORTED) {
      const start = component(offset) ?? 0
      const end = Array.isArray(rawRamp) ? rawRamp[offset] ?? start : start
      if (start !== 0 || end !== 0) {
        return {
          ok: false,
          reason:
            `${label} 含本判据不重建的分量（下标 ${offset}：轴向 qx / 扭转 mx / 分布弯矩 my、mz 之一，` +
            `i 端 ${formatNumber(start)}、j 端 ${formatNumber(end)}）：跨内弯矩公式没有分布力矩项，` +
            '硬算会漏掉它的贡献，因此跳过。',
        }
      }
    }
    const existing = spanLoads.get(elementId) ?? ZERO_SPAN_LOAD
    spanLoads.set(elementId, {
      qy1: existing.qy1 + qy1,
      qy2: existing.qy2 + qy2,
      qz1: existing.qz1 + qz1,
      qz2: existing.qz2 + qz2,
    })
  }

  return {
    ok: true,
    table: { name, gravity, gravityElementIds, spanLoads, continuesFrom, secondOrder },
  }
}

/** 模型里某单元的类型（找不到 / 不是对象时 `undefined`）。 */
function elementTypeOf(model: AnalysisModel, elementId: number): string | undefined {
  const element = findModelElement(model, elementId)
  if (!isRecord(element)) return undefined
  const type = element['type']
  return typeof type === 'string' ? type : undefined
}

type SpanLoadResult =
  | { readonly ok: true; readonly load: SpanLoad; readonly selfWeight: boolean }
  | { readonly ok: false; readonly reason: string }

/**
 * 某段单元在某工况下实际施加的局部横向分布荷载 = `elementLoads` + 自重。
 *
 * 自重按 femrs 内核同一口径折算（`Frame3D::local_self_weight`）：单位长度重量
 * `w = ρ·A·g` 沿**全局 −Z**，再投影到局部轴
 * `q_axis = −w·(axis · (0,0,−1)) = −w·axis_z`；横向只有 y/z 两个分量，
 * 轴向分量只进轴力（本判据不需要）。水平杆得到 qz、斜杆 y/z 都有分量、
 * 竖杆只有轴向（因此竖杆的跨内弯矩不受自重影响）。
 *
 * `gravityElements` 给了范围时，不在范围里的单元不施加自重（与求解器同口径）。
 */
function spanLoadOfElement(
  model: AnalysisModel,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  table: CaseLoadTable,
  segment: BendingSegment,
): SpanLoadResult {
  const base = table.spanLoads.get(segment.elementId) ?? ZERO_SPAN_LOAD
  if (table.gravity === 0) return { ok: true, load: base, selfWeight: false }
  if (table.gravityElementIds !== undefined && !table.gravityElementIds.has(segment.elementId)) {
    return { ok: true, load: base, selfWeight: false }
  }

  const label = `构件第 ${segment.index + 1} 段（单元 ${segment.elementId}）`
  const element = findModelElement(model, segment.elementId)
  if (!isRecord(element)) {
    return { ok: false, reason: `${label} 在模型里找不到，无法按 density·A 折算自重。` }
  }
  const props = element['props']
  const density = isRecord(props) ? numberOf(props['density']) : undefined
  if (density === undefined || density <= 0) {
    return {
      ok: false,
      reason:
        `工况「${table.name}」带 gravity=${formatNumber(table.gravity)}，但${label}的 props.density 缺失或不是正数：` +
        '没有密度就无法按密度×面积 折算自重分布荷载，跨内弯矩会偏小，因此跳过。',
    }
  }
  const area = isRecord(props) ? numberOf(props['A']) : undefined
  if (area === undefined || area <= 0) {
    return {
      ok: false,
      reason:
        `工况「${table.name}」带 gravity=${formatNumber(table.gravity)}，但${label}的 props.A 缺失或不是正数：` +
        '没有截面积就无法按密度×面积 折算自重分布荷载，因此跳过。',
    }
  }
  const nodes = element['nodes']
  if (!Array.isArray(nodes) || nodes.length !== 2 || typeof nodes[0] !== 'number' || typeof nodes[1] !== 'number') {
    return { ok: false, reason: `${label} 的结点不是两个数字 id，无法确定局部轴以投影自重。` }
  }
  const p1 = coords.get(nodes[0])
  const p2 = coords.get(nodes[1])
  if (p1 === undefined || p2 === undefined) {
    return { ok: false, reason: `${label} 的结点坐标缺失，无法确定局部轴以投影自重。` }
  }
  let axes
  try {
    axes = frameAxes(p1, p2)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: `${label} 的局部轴无法确定：${message}` }
  }
  const weight = density * area * table.gravity * GRAVITY_ACCELERATION
  if (!Number.isFinite(weight)) {
    return { ok: false, reason: `${label} 的自重线荷载 ρ·A·g=${String(weight)} 不是有限数：无法重建跨内弯矩。` }
  }
  const qy = -weight * axes.v[2]
  const qz = -weight * axes.w[2]
  return {
    ok: true,
    load: {
      qy1: base.qy1 + qy,
      qy2: base.qy2 + qy,
      qz1: base.qz1 + qz,
      qz2: base.qz2 + qz,
    },
    selfWeight: true,
  }
}

/**
 * 单元带**端部刚臂**（`props.offI/offJ`）时跨内弯矩不能按结点距离重建。
 *
 * 刚臂把构件端面从结点偏移开：端力表报的是**构件端面**的力，而单元长度/局部轴
 * 对应的是构件端面之间（不是结点之间）。没有分布荷载时 M(x) 仍是两端弯矩的直线，
 * 不受影响；有跨内荷载时按结点距离重建会得到错误的跨度和弯矩——显式跳过。
 */
function rigidArmProblem(model: AnalysisModel, segment: BendingSegment): string | undefined {
  const element = findModelElement(model, segment.elementId)
  if (!isRecord(element)) return undefined
  const props = element['props']
  if (!isRecord(props)) return undefined
  for (const key of ['offI', 'offJ'] as const) {
    const raw = props[key]
    if (!Array.isArray(raw)) continue
    if (raw.some((value) => typeof value === 'number' && value !== 0)) {
      return (
        `单元 ${segment.elementId} 带端部刚臂 ${key}=${describeValue(raw)}，而跨内有分布荷载：` +
        '端力表报的是构件端面的力，按结点距离重建跨内弯矩会算错跨度，因此跳过。' +
        '请把刚臂偏移改为在偏移点建结点（此时偏移为 0，模型完全精确）。'
      )
    }
  }
  return undefined
}

/* ───────────────── 弯矩函数与解析极值 ───────────────── */

/** 局部 x 的三次多项式：`c0 + c1·x + c2·x² + c3·x³`（N·m，x 单位 m）。 */
interface MomentCubic {
  readonly c0: number
  readonly c1: number
  readonly c2: number
  readonly c3: number
}

function momentAt(cubic: MomentCubic, x: number): number {
  return cubic.c0 + x * (cubic.c1 + x * (cubic.c2 + x * cubic.c3))
}

/** 多项式（`coefficients[0] + coefficients[1]·x + …`）的实根；0 次返回空。 */
function polynomialRealRoots(coefficients: readonly number[]): number[] {
  const coeffs = coefficients.slice()
  while (coeffs.length > 1 && coeffs[coeffs.length - 1] === 0) coeffs.pop()
  const degree = coeffs.length - 1
  if (degree <= 0) return []
  if (degree === 1) return [-coeffs[0]! / coeffs[1]!]
  if (degree === 2) return quadraticRealRoots(coeffs[2]!, coeffs[1]!, coeffs[0]!)
  // 三次：先归一化成 x³ + a·x² + b·x + d，再用 Cardano。
  const a = coeffs[2]! / coeffs[3]!
  const b = coeffs[1]! / coeffs[3]!
  const d = coeffs[0]! / coeffs[3]!
  const p = b - (a * a) / 3
  const q = (2 * a * a * a) / 27 - (a * b) / 3 + d
  const discriminant = (q * q) / 4 + (p * p * p) / 27
  const shift = -a / 3
  if (discriminant > 0) {
    const u = Math.cbrt(-q / 2 + Math.sqrt(discriminant))
    const v = Math.cbrt(-q / 2 - Math.sqrt(discriminant))
    return [u + v + shift]
  }
  if (discriminant === 0) {
    const u = Math.cbrt(-q / 2)
    return [2 * u + shift, -u + shift]
  }
  // p < 0：三个实根（三角解法）。
  const radius = 2 * Math.sqrt(-p / 3)
  const argument = ((3 * q) / (2 * p)) * Math.sqrt(-3 / p)
  const phi = Math.acos(Math.max(-1, Math.min(1, argument)))
  return [0, 1, 2].map((k) => radius * Math.cos((phi + 2 * Math.PI * k) / 3) + shift)
}

function quadraticRealRoots(a: number, b: number, c: number): number[] {
  if (a === 0) return b === 0 ? [] : [-c / b]
  const discriminant = b * b - 4 * a * c
  if (discriminant < 0) return []
  const root = Math.sqrt(discriminant)
  // 数值稳定的写法：避免 −b 与 √Δ 相减导致的相消误差。
  const q = -(b + (b >= 0 ? root : -root)) / 2
  const first = q / a
  const second = q === 0 ? 0 : c / q
  return [first, second]
}

interface MomentExtreme {
  /** [0,L] 上的 |M| 最大值（N·m）。 */
  readonly abs: number
  /** 取到最大值的局部 x（m）。 */
  readonly at: number
}

/** 三次（或更低次）弯矩函数在 [0,L] 上的解析极值：端点 + 导数零点。 */
function cubicExtremeAbs(cubic: MomentCubic, length: number): MomentExtreme {
  const candidates = [0, length]
  for (const x of polynomialRealRoots([cubic.c1, 2 * cubic.c2, 3 * cubic.c3])) {
    if (x > 0 && x < length) candidates.push(x)
  }
  let bestAbs = -1
  let bestAt = 0
  for (const x of candidates) {
    const value = Math.abs(momentAt(cubic, x))
    if (value > bestAbs) {
      bestAbs = value
      bestAt = x
    }
  }
  return { abs: bestAbs, at: bestAt }
}

/**
 * 由端力 + 分布荷载重建跨内弯矩函数。
 *
 * 推导（局部 x 从 i 端起，`qy/qz` 是沿梁长的分布荷载，`ramp` 让它们线性变化；
 * 左段 `[0,x]` 的静力平衡，符号口径与 `stress.ts` 的"截面内力矩"一致）：
 *
 * ```text
 *   My(x) = myI − Vz_i·x − ∫₀ˣ (x−s)·qz(s) ds
 *   Mz(x) = mzI + Vy_i·x + ∫₀ˣ (x−s)·qy(s) ds
 * ```
 *
 * `qz(s) = qz1 + (qz2−qz1)·s/L` 时积分为 `qz1·x²/2 + (qz2−qz1)·x³/(6L)`，
 * 所以弯矩是 x 的三次多项式——**跨内极值有解析解**，不需要采样步长近似
 * （简支梁均布荷载的 L/2、集中荷载处的剪力零点都能精确取到）。
 *
 * `x = L` 处用另一端端力做平衡自检：对不上说明"模型里的荷载不是这次求解
 * 施加的荷载"（自重加速度配置不同 / 连续加载链累计荷载 / 二阶结果含几何刚度），
 * 此时显式失败，绝不把不可信的跨内弯矩拿去比承载力。
 */
function internalMomentCubics(
  forces: FrameEndForces,
  load: SpanLoad,
  length: number,
  label: string,
  secondOrder: boolean,
): { readonly ok: true; readonly my: MomentCubic; readonly mz: MomentCubic } | { readonly ok: false; readonly reason: string } {
  if (!Number.isFinite(length) || length <= 0) {
    return { ok: false, reason: `${label} 的单元长度 ${String(length)} 非法：无法重建跨内弯矩。` }
  }
  if (isZeroSpanLoad(load) && !secondOrder) {
    // 一阶 + 跨内没有分布荷载：M(x) 由两端端弯矩唯一确定（直线）。不用剪力：
    // 替身/手写 IR 的端力常常只给弯矩，直线端点值才是权威，且与旧行为逐位一致。
    // 二阶结果不能走这条：轴力在变形侧移上产生附加弯矩，M(x) 不是直线。
    return {
      ok: true,
      my: { c0: forces.myI, c1: (forces.myJ - forces.myI) / length, c2: 0, c3: 0 },
      mz: { c0: forces.mzI, c1: (forces.mzJ - forces.mzI) / length, c2: 0, c3: 0 },
    }
  }

  const deltaQy = load.qy2 - load.qy1
  const deltaQz = load.qz2 - load.qz1
  const my: MomentCubic = {
    c0: forces.myI,
    c1: -forces.vzI,
    c2: -load.qz1 / 2,
    c3: -deltaQz / (6 * length),
  }
  const mz: MomentCubic = {
    c0: forces.mzI,
    c1: forces.vyI,
    c2: load.qy1 / 2,
    c3: deltaQy / (6 * length),
  }
  for (const [name, cubic, expected] of [
    ['My', my, forces.myJ],
    ['Mz', mz, forces.mzJ],
  ] as const) {
    const residual = Math.abs(momentAt(cubic, length) - expected)
    const scale = Math.max(
      1,
      Math.abs(forces.myI) + Math.abs(forces.myJ) + Math.abs(forces.mzI) + Math.abs(forces.mzJ) +
        Math.abs(forces.vyI) * length + Math.abs(forces.vzI) * length +
        (Math.abs(load.qy1) + Math.abs(load.qy2) + Math.abs(load.qz1) + Math.abs(load.qz2)) * length * length,
    )
    if (residual > INTERNAL_FORCE_EQUILIBRIUM_TOLERANCE * scale) {
      return {
        ok: false,
        reason:
          `${label} 的跨内弯矩重建在 x=L 处与另一端端力不平衡（${name} 残差 ${residual.toExponential(3)} N·m，` +
          `相对 ${(residual / scale).toExponential(3)} > ${INTERNAL_FORCE_EQUILIBRIUM_TOLERANCE.toExponential(0)}）：` +
          '模型里的单元分布荷载 / 自重与这次求解实际施加的荷载不一致——常见原因是求解器插件的重力加速度配置' +
          `不是 ${GRAVITY_ACCELERATION} m/s²、该工况是 continuesFrom 连续加载链（端力含累计荷载）、` +
          '或二阶结果的内力含几何刚度项。跨内极值不可信，因此跳过；请用与该结果一致的荷载/求解配置重算。',
      }
    }
  }
  return { ok: true, my, mz }
}

/** `absolute-add` 组合：`Σ|fᵢ|·|Mᵢ(x)|` 在 [0,L] 上的解析极值。 */
function absoluteAddExtremeAbs(
  contributions: readonly { readonly cubic: MomentCubic; readonly weight: number }[],
  length: number,
): MomentExtreme {
  if (contributions.length === 0) return { abs: 0, at: 0 }
  const breakpoints = [0, length]
  for (const { cubic } of contributions) {
    // |M| 的不可导点 = M 的零点；|M| 的极值点还可能是 M 的驻点。
    for (const root of polynomialRealRoots([cubic.c0, cubic.c1, cubic.c2, cubic.c3])) {
      if (root > 0 && root < length) breakpoints.push(root)
    }
    for (const root of polynomialRealRoots([cubic.c1, 2 * cubic.c2, 3 * cubic.c3])) {
      if (root > 0 && root < length) breakpoints.push(root)
    }
  }
  breakpoints.sort((a, b) => a - b)
  const candidates = breakpoints.slice()
  const valueAt = (x: number): number => {
    let total = 0
    for (const { cubic, weight } of contributions) total += weight * Math.abs(momentAt(cubic, x))
    return total
  }
  // 每个子区间内各 Mᵢ 不变号 ⇒ Σ wᵢ·|Mᵢ| 是一个三次多项式，极值在区间端点
  // 或它的导数零点；把导数零点加进候选点后，逐点比较即为解析极值。
  for (let index = 0; index + 1 < breakpoints.length; index++) {
    const start = breakpoints[index]!
    const end = breakpoints[index + 1]!
    if (!(end > start)) continue
    const mid = (start + end) / 2
    let k0 = 0
    let k1 = 0
    let k2 = 0
    let k3 = 0
    for (const { cubic, weight } of contributions) {
      const value = momentAt(cubic, mid)
      // 区间内部不会有零点（零点已进 breakpoints），取不到 0 时按 1 兜底。
      const sign = value < 0 ? -1 : 1
      k0 += sign * weight * cubic.c0
      k1 += sign * weight * cubic.c1
      k2 += sign * weight * cubic.c2
      k3 += sign * weight * cubic.c3
    }
    for (const root of polynomialRealRoots([k1, 2 * k2, 3 * k3])) {
      if (root > start && root < end) candidates.push(root)
    }
  }
  let bestAbs = -1
  let bestAt = 0
  for (const x of candidates) {
    const value = valueAt(x)
    if (value > bestAbs) {
      bestAbs = value
      bestAt = x
    }
  }
  return { abs: bestAbs, at: bestAt }
}

/* ───────────────────── 沿杆长包络（逐段 → 控制段） ───────────────────── */

interface SegmentDemand {
  readonly index: number
  /** 该段沿杆长（含跨内）的 |M_y| 最大值（N·m）。 */
  readonly momentMy: number
  readonly momentMz: number
  readonly ratioMy: number
  readonly ratioMz: number
  /** 该段控制方向的利用率（max of ratioMy/ratioMz）。 */
  readonly ratio: number
  readonly governingAxis: 'my' | 'mz'
  readonly source: 'localEndForces' | 'globalEndForces' | 'combination'
  /** 控制方向取到极值的段内局部桩号（0..1，0=i 端、1=j 端）。 */
  readonly localAt: number
  /** 跨内是否用了分布荷载重建（false = 跨内无分布荷载，只由端弯矩决定）。 */
  readonly spanLoad: boolean
  readonly selfWeight: boolean
}

type SegmentEnvelopeResult =
  | { readonly ok: true; readonly demands: readonly SegmentDemand[]; readonly controlIndex: number }
  | { readonly ok: false; readonly reason: string }

/**
 * ADR-0076 §1：把地震幅值 R 叠加到静力均值 S 的沿杆长弯矩包络上。
 *
 * `base` 的 `momentMy` / `momentMz` 是 S 的 |M| 极值；每个单元叠加其端弯矩
 * 幅值上界（两端 `|R|` 取较大者），再重算各段利用率与控制段。
 * 只做 `|M_S| + R`（非负相加），不把 R 的符号/相位当成静力弯矩。
 */
function addEnvelopeMomentAmplitude(
  segments: readonly BendingSegment[],
  base: Extract<SegmentEnvelopeResult, { readonly ok: true }>,
  amplitude: ReadonlyMap<number, EnvelopeMomentAmplitude>,
): SegmentEnvelopeResult {
  const demands: SegmentDemand[] = []
  for (const [index, segment] of segments.entries()) {
    const sourceDemand = base.demands[index]
    if (sourceDemand === undefined) {
      return {
        ok: false,
        reason: `内部错误：静力均值 S 的段 ${index + 1} 缺少需求记录，无法叠加 R。`,
      }
    }
    const radius = amplitude.get(segment.elementId)
    if (radius === undefined) {
      return {
        ok: false,
        reason:
          `单元 ${segment.elementId} 的包络缺少地震幅值 R（min/max 端力表缺该单元或端力段非法），` +
          '无法形成 S±R 包络。',
      }
    }
    const momentMy = sourceDemand.momentMy + radius.my
    const momentMz = sourceDemand.momentMz + radius.mz
    if (!Number.isFinite(momentMy) || !Number.isFinite(momentMz)) {
      return {
        ok: false,
        reason:
          `构件第 ${index + 1} 段（单元 ${segment.elementId}）叠加 R 后弯矩含 NaN / Infinity，` +
          '无法判定。',
      }
    }
    const ratioMy = momentMy / segment.capacity.my
    const ratioMz = momentMz / segment.capacity.mz
    if (!Number.isFinite(ratioMy) || !Number.isFinite(ratioMz)) {
      return {
        ok: false,
        reason:
          `构件第 ${index + 1} 段（单元 ${segment.elementId}）的承载力不是正的有限数` +
          `（my=${formatNumber(segment.capacity.my)}、mz=${formatNumber(segment.capacity.mz)}）：无法算利用率。`,
      }
    }
    const governingMy = ratioMy >= ratioMz
    demands.push({
      ...sourceDemand,
      momentMy,
      momentMz,
      ratioMy,
      ratioMz,
      ratio: governingMy ? ratioMy : ratioMz,
      governingAxis: governingMy ? 'my' : 'mz',
    })
  }
  if (demands.length === 0) {
    return { ok: false, reason: '构件没有任何可验算的段（memberElements 为空）：无法叠加 R。' }
  }
  let controlIndex = 0
  let controlRatio = Number.NEGATIVE_INFINITY
  for (const demand of demands) {
    if (demand.ratio > controlRatio) {
      controlRatio = demand.ratio
      controlIndex = demand.index
    }
  }
  return { ok: true, demands, controlIndex }
}

/** 一段、一个结果条目（工况或组合）沿杆长的弯矩极值。 */
interface SegmentMomentResult {
  readonly my: MomentExtreme
  readonly mz: MomentExtreme
  readonly source: 'localEndForces' | 'globalEndForces' | 'combination'
  readonly spanLoad: boolean
  readonly selfWeight: boolean
}

type SegmentMomentOutcome =
  | { readonly ok: true; readonly value: SegmentMomentResult }
  | { readonly ok: false; readonly reason: string }

/**
 * 某工况/组合在**一段单元**上的沿杆长弯矩极值。
 *
 * 三种结果条目：
 *  - 单工况：端力取该工况自己的端力表，分布荷载取该工况的 `elementLoads` + 自重；
 *  - `linear-add` 组合：组合结果的端力 = 分项端力的线性叠加，所以直接用**组合
 *    自己的端力** + 分项分布荷载的系数叠加（两者都满足叠加原理）；
 *  - `envelope` / `absolute-add` 组合：组合结果是**逐分量**取绝对值最大 / 绝对值
 *    相加，端力不是一致的内力状态，不能拿它重建跨内弯矩；改为按分项工况重建
 *    各自的弯矩函数，再按组合种类逐点合成（包络取各分项极值的最大者，绝对值
 *    相加按子区间系数合成）。
 */
function segmentMomentOutcome(
  segment: BendingSegment,
  entry: CheckCaseEntry,
  model: AnalysisModel,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  result: CheckContext['result'],
  tableOf: (name: string) => CaseLoadTableResult,
): SegmentMomentOutcome {
  const label = `构件第 ${segment.index + 1} 段（单元 ${segment.elementId}）`
  if (entry.kind === 'case') {
    return singleSourceMoments(segment, entry.name, entry.result, model, coords, tableOf, label)
  }

  const combination = combinationOf(model, entry.name)
  if (combination === undefined) {
    // 组合元数据缺失：只有在能证明"整份模型没有任何跨内荷载"时才安全退化为
    // 端弯矩直线（否则会把未知荷载当成零）。
    if (modelHasSpanLoad(model) || modelHasSecondOrderCase(model, tableOf)) {
      return {
        ok: false,
        reason:
          `结果里有组合「${entry.name}」，但分析模型的 combinations 里没有它：无法确定它由哪些工况按什么系数组成，` +
          '无法重建跨内弯矩（模型里存在跨内分布荷载/自重/二阶工况，不能假设为零）。',
      }
    }
    const forces = endForcesOf(segment.elementId, entry.result)
    if (!forces.ok) return { ok: false, reason: `${label} ${forces.reason}` }
    const cubics = internalMomentCubics(
      forces.forces,
      ZERO_SPAN_LOAD,
      segment.elementLength,
      label,
      modelHasSecondOrderCase(model, tableOf),
    )
    if (!cubics.ok) return { ok: false, reason: cubics.reason }
    return {
      ok: true,
      value: {
        my: cubicExtremeAbs(cubics.my, segment.elementLength),
        mz: cubicExtremeAbs(cubics.mz, segment.elementLength),
        source: forces.source,
        spanLoad: false,
        selfWeight: false,
      },
    }
  }

  const factors = combinationFactors(combination)
  if (!factors.ok) return { ok: false, reason: `组合「${entry.name}」${factors.reason}` }

  if (combination.kind === 'linear-add') {
    const forces = endForcesOf(segment.elementId, entry.result)
    if (!forces.ok) return { ok: false, reason: `${label} ${forces.reason}` }
    let combinedLoad: SpanLoad = ZERO_SPAN_LOAD
    let selfWeight = false
    for (const source of factors.value) {
      const table = tableOf(source.name)
      if (!table.ok) return { ok: false, reason: `组合「${entry.name}」的分项工况「${source.name}」${table.reason}` }
      if (table.table.continuesFrom !== undefined) {
        return {
          ok: false,
          reason:
            `组合「${entry.name}」的分项工况「${source.name}」是连续加载链（continuesFrom=${table.table.continuesFrom}）：` +
            'chain 结果的端力含累计荷载，而模型只保存本步增量荷载，无法重建跨内弯矩。',
        }
      }
      const load = spanLoadOfElement(model, coords, table.table, segment)
      if (!load.ok) return { ok: false, reason: `组合「${entry.name}」${load.reason}` }
      combinedLoad = addScaledSpanLoad(combinedLoad, load.load, source.factor)
      selfWeight = selfWeight || load.selfWeight
    }
    if (!isZeroSpanLoad(combinedLoad)) {
      const arms = rigidArmProblem(model, segment)
      if (arms !== undefined) return { ok: false, reason: `${label} ${arms}` }
    }
    let secondOrder = false
    for (const source of factors.value) {
      const table = tableOf(source.name)
      if (table.ok && table.table.secondOrder) secondOrder = true
    }
    const cubics = internalMomentCubics(forces.forces, combinedLoad, segment.elementLength, label, secondOrder)
    if (!cubics.ok) return { ok: false, reason: cubics.reason }
    return {
      ok: true,
      value: {
        my: cubicExtremeAbs(cubics.my, segment.elementLength),
        mz: cubicExtremeAbs(cubics.mz, segment.elementLength),
        source: forces.source,
        spanLoad: !isZeroSpanLoad(combinedLoad),
        selfWeight,
      },
    }
  }

  if (combination.kind !== 'envelope' && combination.kind !== 'absolute-add') {
    return {
      ok: false,
      reason:
        `组合「${entry.name}」的种类是 ${JSON.stringify(combination.kind)}：` +
        '本判据只能按分项工况重建 envelope / absolute-add / linear-add 三种组合的跨内弯矩' +
        '（srss 只对模态/反应谱结果有意义，不进 CaseResult）。',
    }
  }

  const contributions: { readonly factor: number; readonly my: MomentCubic; readonly mz: MomentCubic }[] = []
  let spanLoad = false
  let selfWeight = false
  for (const source of factors.value) {
    const sourceResult = staticResultOf(result.cases[source.name])
    if (sourceResult === undefined) {
      return {
        ok: false,
        reason:
          `组合「${entry.name}」的分项工况「${source.name}」在 result.cases 里没有静力结果：` +
          '无法按分项重建跨内弯矩。',
      }
    }
    const table = tableOf(source.name)
    if (!table.ok) return { ok: false, reason: `组合「${entry.name}」的分项工况「${source.name}」${table.reason}` }
    if (table.table.continuesFrom !== undefined) {
      return {
        ok: false,
        reason:
          `组合「${entry.name}」的分项工况「${source.name}」是连续加载链（continuesFrom=${table.table.continuesFrom}）：` +
          'chain 结果的端力含累计荷载，而模型只保存本步增量荷载，无法重建跨内弯矩。',
      }
    }
    const forces = endForcesOf(segment.elementId, sourceResult)
    if (!forces.ok) return { ok: false, reason: `${label}（分项工况「${source.name}」）${forces.reason}` }
    const load = spanLoadOfElement(model, coords, table.table, segment)
    if (!load.ok) return { ok: false, reason: `组合「${entry.name}」${load.reason}` }
    if (!isZeroSpanLoad(load.load)) {
      const arms = rigidArmProblem(model, segment)
      if (arms !== undefined) return { ok: false, reason: `${label} ${arms}` }
    }
    const cubics = internalMomentCubics(
      forces.forces,
      load.load,
      segment.elementLength,
      label,
      table.table.secondOrder,
    )
    if (!cubics.ok) return { ok: false, reason: cubics.reason }
    spanLoad = spanLoad || !isZeroSpanLoad(load.load)
    selfWeight = selfWeight || load.selfWeight
    contributions.push({ factor: source.factor, my: cubics.my, mz: cubics.mz })
  }

  if (contributions.length === 0) {
    return { ok: false, reason: `组合「${entry.name}」没有任何分项工况：无法重建跨内弯矩。` }
  }

  if (combination.kind === 'envelope') {
    // |envelope(x)| = maxᵢ |fᵢ·Mᵢ(x)| ⇒ 对 x 取最大 = maxᵢ |fᵢ|·maxₓ|Mᵢ|。
    const envelopeExtreme = (pick: (contribution: { readonly my: MomentCubic; readonly mz: MomentCubic }) => MomentCubic): MomentExtreme => {
      let best: MomentExtreme = { abs: -1, at: 0 }
      for (const contribution of contributions) {
        const extreme = cubicExtremeAbs(pick(contribution), segment.elementLength)
        const scaled = Math.abs(contribution.factor) * extreme.abs
        if (scaled > best.abs) best = { abs: scaled, at: extreme.at }
      }
      return best
    }
    return {
      ok: true,
      value: {
        my: envelopeExtreme((contribution) => contribution.my),
        mz: envelopeExtreme((contribution) => contribution.mz),
        source: 'combination',
        spanLoad,
        selfWeight,
      },
    }
  }

  return {
    ok: true,
    value: {
      my: absoluteAddExtremeAbs(
        contributions.map((contribution) => ({ cubic: contribution.my, weight: Math.abs(contribution.factor) })),
        segment.elementLength,
      ),
      mz: absoluteAddExtremeAbs(
        contributions.map((contribution) => ({ cubic: contribution.mz, weight: Math.abs(contribution.factor) })),
        segment.elementLength,
      ),
      source: 'combination',
      spanLoad,
      selfWeight,
    },
  }
}

/** 单工况（或元数据缺失但可证明跨内无荷载的组合结果）的弯矩极值。 */
function singleSourceMoments(
  segment: BendingSegment,
  caseName: string,
  caseResult: CaseResult,
  model: AnalysisModel,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  tableOf: (name: string) => CaseLoadTableResult,
  label: string,
): SegmentMomentOutcome {
  const forces = endForcesOf(segment.elementId, caseResult)
  if (!forces.ok) return { ok: false, reason: `${label} ${forces.reason}` }
  const table = tableOf(caseName)
  if (!table.ok) return { ok: false, reason: `${label} ${table.reason}` }
  if (table.table.continuesFrom !== undefined) {
    return {
      ok: false,
      reason:
        `${label} 的工况「${caseName}」是连续加载链（continuesFrom=${table.table.continuesFrom}）：` +
        '结果端力对应累计荷载，而模型只保存本步增量荷载，无法重建跨内弯矩（不会退化成只读两端）。',
    }
  }
  const load = spanLoadOfElement(model, coords, table.table, segment)
  if (!load.ok) return { ok: false, reason: `${label} ${load.reason}` }
  if (!isZeroSpanLoad(load.load)) {
    const arms = rigidArmProblem(model, segment)
    if (arms !== undefined) return { ok: false, reason: `${label} ${arms}` }
  }
  const cubics = internalMomentCubics(
    forces.forces,
    load.load,
    segment.elementLength,
    label,
    table.table.secondOrder,
  )
  if (!cubics.ok) return { ok: false, reason: cubics.reason }
  return {
    ok: true,
    value: {
      my: cubicExtremeAbs(cubics.my, segment.elementLength),
      mz: cubicExtremeAbs(cubics.mz, segment.elementLength),
      source: forces.source,
      spanLoad: !isZeroSpanLoad(load.load),
      selfWeight: load.selfWeight,
    },
  }
}

/**
 * 一个工况/组合下的**沿杆长内力包络**：
 *
 * 1. 每段取沿杆长（含跨内）|M| 的解析极值；
 * 2. 每段按自己的 `W·f` 算两个方向的利用率，取大的作为该段利用率；
 * 3. 利用率最大的段 = 控制段（并列时取靠 i 端的一段，保证输出稳定）。
 *
 * 任一段读不到端力 / 荷载或重建对不上就整条工况 `skipped`：包络缺一段就不是
 * 完整包络，不能拿剩下的段冒充"最大值"，更不能退回"只读两端"。
 */
function segmentEnvelope(
  segments: readonly BendingSegment[],
  entry: CheckCaseEntry,
  model: AnalysisModel,
  result: CheckContext['result'],
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  tableOf: (name: string) => CaseLoadTableResult,
): SegmentEnvelopeResult {
  const demands: SegmentDemand[] = []
  for (const [index, segment] of segments.entries()) {
    const outcome = segmentMomentOutcome(segment, entry, model, coords, result, tableOf)
    if (!outcome.ok) {
      return { ok: false, reason: `沿杆长包络需要每一段都有可信的跨内弯矩：${outcome.reason}` }
    }
    const { my, mz } = outcome.value
    if (!Number.isFinite(my.abs) || !Number.isFinite(mz.abs)) {
      return {
        ok: false,
        reason: `构件第 ${index + 1} 段（单元 ${segment.elementId}）的弯矩极值含 NaN / Infinity，无法判定；不能把非有限数比较成通过或不通过。`,
      }
    }
    const ratioMy = my.abs / segment.capacity.my
    const ratioMz = mz.abs / segment.capacity.mz
    if (!Number.isFinite(ratioMy) || !Number.isFinite(ratioMz)) {
      return {
        ok: false,
        reason:
          `构件第 ${index + 1} 段（单元 ${segment.elementId}）的承载力不是正的有限数` +
          `（my=${formatNumber(segment.capacity.my)}、mz=${formatNumber(segment.capacity.mz)}）：无法算利用率。`,
      }
    }
    const governingMy = ratioMy >= ratioMz
    const governing = governingMy ? my : mz
    demands.push({
      index,
      momentMy: my.abs,
      momentMz: mz.abs,
      ratioMy,
      ratioMz,
      ratio: governingMy ? ratioMy : ratioMz,
      governingAxis: governingMy ? 'my' : 'mz',
      source: outcome.value.source,
      localAt: segment.elementLength > 0 ? governing.at / segment.elementLength : 0,
      spanLoad: outcome.value.spanLoad,
      selfWeight: outcome.value.selfWeight,
    })
  }

  if (demands.length === 0) {
    return { ok: false, reason: '构件没有任何可验算的段（memberElements 为空）：无法计算内力包络。' }
  }
  let controlIndex = 0
  let controlRatio = Number.NEGATIVE_INFINITY
  for (const demand of demands) {
    // 严格大于：并列时保留先出现的段（更靠 i 端），输出稳定、可复现。
    if (demand.ratio > controlRatio) {
      controlRatio = demand.ratio
      controlIndex = demand.index
    }
  }
  return { ok: true, demands, controlIndex }
}

/**
 * "两端释放 ry+rz 的构件是否真的只在受轴力"。
 *
 * 判据是**跨内有没有横向分布荷载**（含自重横向分量），而不是只看释放：
 * 两端铰接的简支梁正是这个释放形状，跨中弯矩可以达到 qL²/8，只读两端就会
 * 得到 0 弯矩而错误"通过"。没有工况表 / 读不出荷载时保守地说"可能有"，
 * 让逐工况路径显式 skipped（而不是静默把整根构件跳过）。
 */
function memberCarriesSpanBending(
  ctx: CheckContext,
  segments: readonly BendingSegment[],
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  tableOf: (name: string) => CaseLoadTableResult,
): boolean {
  const model = ctx.model
  const rawCases: unknown = model.cases
  if (!Array.isArray(rawCases)) return false
  for (const rawCase of rawCases) {
    if (!isRecord(rawCase) || typeof rawCase['name'] !== 'string') continue
    const table = tableOf(rawCase['name'])
    if (!table.ok) return true
    for (const segment of segments) {
      const load = spanLoadOfElement(model, coords, table.table, segment)
      if (!load.ok) return true
      if (!isZeroSpanLoad(load.load)) return true
    }
  }
  return false
}

/** 模型里是否有任何跨内分布荷载（`elementLoads`）或自重；读不出来时按"有"处理。 */
function modelHasSpanLoad(model: AnalysisModel): boolean {
  const rawCases: unknown = model.cases
  if (!Array.isArray(rawCases)) return true
  for (const rawCase of rawCases) {
    if (!isRecord(rawCase) || typeof rawCase['name'] !== 'string') return true
    const table = caseLoadTable(model, rawCase['name'])
    if (!table.ok) return true
    if (table.table.gravity !== 0) return true
    for (const load of table.table.spanLoads.values()) {
      if (!isZeroSpanLoad(load)) return true
    }
  }
  return false
}

/** 模型里是否有二阶 / 几何非线性工况；读不出来时按"有"处理。 */
function modelHasSecondOrderCase(
  model: AnalysisModel,
  tableOf: (name: string) => CaseLoadTableResult,
): boolean {
  const rawCases: unknown = model.cases
  if (!Array.isArray(rawCases)) return true
  for (const rawCase of rawCases) {
    if (!isRecord(rawCase) || typeof rawCase['name'] !== 'string') return true
    const table = tableOf(rawCase['name'])
    if (!table.ok) return true
    if (table.table.secondOrder) return true
  }
  return false
}

/** 在 `AnalysisModel.combinations` 里按名字取组合定义。 */
function combinationOf(model: AnalysisModel, name: string): DocumentLoadCombination | undefined {
  const combinations: unknown = model.combinations
  if (!Array.isArray(combinations)) return undefined
  for (const candidate of combinations) {
    if (isRecord(candidate) && candidate['name'] === name) {
      return candidate as unknown as DocumentLoadCombination
    }
  }
  return undefined
}

type FactorEntry = { readonly name: string; readonly factor: number }
type FactorsResult =
  | { readonly ok: true; readonly value: readonly FactorEntry[] }
  | { readonly ok: false; readonly reason: string }

/** 组合的分项系数（名字 → 系数）；畸形输入返回可读原因，不抛异常。 */
function combinationFactors(combination: DocumentLoadCombination): FactorsResult {
  const rawFactors: unknown = combination.factors
  if (!isRecord(rawFactors)) {
    return { ok: false, reason: `的 factors 不是对象（${describeValue(rawFactors)}）：无法确定分项系数。` }
  }
  const entries: FactorEntry[] = []
  for (const [name, rawFactor] of Object.entries(rawFactors)) {
    if (name === '') return { ok: false, reason: ' 的 factors 含空工况名。' }
    if (typeof rawFactor !== 'number' || !Number.isFinite(rawFactor)) {
      return { ok: false, reason: ` 的分项「${name}」系数 ${describeValue(rawFactor)} 不是有限数值。` }
    }
    entries.push({ name, factor: rawFactor })
  }
  if (entries.length === 0) return { ok: false, reason: ' 没有任何分项工况。' }
  return { ok: true, value: entries }
}

/** 斜主轴截面跳过的统一原因（单轴 |M|/(W·f) 会漏掉 Iyz 耦合）。 */
function obliquePrincipalAngleReason(section: FrameSection | NormSection, principalAngle: number): string {
  return (
    `截面 ${sectionNameOf(section)} 的主轴相对轮廓轴转 ${(principalAngle * 180 / Math.PI).toFixed(3)}°：` +
    '本判据是单轴 |M|/(W·f)，会漏掉 Iyz 耦合（斜交弯曲），不能当设计值。' +
    '请改用含 Iyz 的应力极值判据（stress.ts 的 normalWithIyz；本插件尚未实现该条文）。'
  )
}

/* ───────────────────────── 端力读取 ───────────────────────── */

/**
 * 12 元组端力里判据用到的分量（口径抄 `stress.ts`）。
 *
 * `my/mz` 是**截面内力矩**（i 端取负、j 端取正）；`vyI/vzI` 是 i 端
 * "节点作用在单元上的力"的局部 y/z 分量，跨内弯矩重建要用它（`M(x)` 的
 * 一次项来自端剪力，见 {@link internalMomentCubics}）。
 */
interface FrameEndForces {
  /** i 端绕局部 y 的弯矩（N·m，符号按 stress.ts 的截面内力矩口径）。 */
  readonly myI: number
  readonly myJ: number
  readonly mzI: number
  readonly mzJ: number
  /** i 端局部剪力 V_y / V_z（N，节点作用在单元上）。 */
  readonly vyI: number
  readonly vzI: number
}

type EndForceResult =
  | { readonly ok: true; readonly forces: FrameEndForces; readonly source: 'localEndForces' | 'globalEndForces' }
  | { readonly ok: false; readonly reason: string }

/**
 * 读某单元在某工况下的两端局部端力（弯矩 + i 端剪力）。
 *
 * 两张端力表都要看：线性结果在 `localEndForces`，非线性参考工况在
 * `globalEndForces`（集中塑性铰的段 `bases[i] = 'local'`，与线性同口径）。
 * **不假设整表都是局部**：逐段读 `bases`/`types`，遇到全局分量显式拒绝
 * （旧内核把共旋端力标成全局分量时，用未变形的局部轴解释会得到错误内力；
 * 修复后的适配层把共旋梁柱标成**变形后局部**端力，直接走 local 分支）。
 */
function endForcesOf(elementId: number, caseResult: CaseResult): EndForceResult {
  const reasons: string[] = []
  for (const [source, table] of [
    ['localEndForces', caseResult.localEndForces],
    ['globalEndForces', caseResult.globalEndForces],
  ] as const) {
    if (table === undefined) continue
    const segment = segmentOf(table, elementId)
    if (segment === undefined) continue

    const basis = table.bases[segment]
    if (basis !== 'local') {
      reasons.push(
        `${source} 里单元 ${elementId} 的端力口径是 ${JSON.stringify(basis)}（不是局部 12 元组）：` +
          '局部弯矩不能在全局节点分量上直接读取；只有内核给出变形后局部端力（bases=local）' +
          '时才能按局部 12 元组读，本判据不做全局→局部的近似。',
      )
      continue
    }
    const type = table.types[segment]
    if (typeof type !== 'string' || !type.startsWith('frame3d')) {
      reasons.push(`${source} 里单元 ${elementId} 的类型是 ${JSON.stringify(type)}，不是 frame3d*，没有 12 元组端力可读。`)
      continue
    }
    const start = table.offsets[segment]
    const end = table.offsets[segment + 1]
    if (start === undefined || end === undefined || end - start !== 12) {
      reasons.push(
        `${source} 里单元 ${elementId} 的端力段长是 ${start === undefined || end === undefined ? '未知' : String(end - start)}，` +
          '不是 12：12 元组对应 [u,v,w,rx,ry,rz]×2，段长不对说明不能按 0–11 读分量。',
      )
      continue
    }

    // 段长已校验为 12，start + 11 在 values 内；用 ?? NaN 让越界变成显式的"不可用"
    // 而不是 undefined 参与算术（NaN 会被下面的有限性检查拦住）。
    const value = (offset: number): number => table.values[start + offset] ?? Number.NaN
    // 与 stress.ts 同口径：截面内力矩 i 端取负、j 端取正；剪力保留
    // "节点作用在单元上"的原始符号（重建公式按左段平衡推导，见下方）。
    const forces: FrameEndForces = {
      myI: -value(4),
      myJ: value(10),
      mzI: -value(5),
      mzJ: value(11),
      vyI: value(1),
      vzI: value(2),
    }
    if (
      !Number.isFinite(forces.myI) ||
      !Number.isFinite(forces.myJ) ||
      !Number.isFinite(forces.mzI) ||
      !Number.isFinite(forces.mzJ) ||
      !Number.isFinite(forces.vyI) ||
      !Number.isFinite(forces.vzI)
    ) {
      reasons.push(`${source} 里单元 ${elementId} 的端力含 NaN / Infinity，无法判定。`)
      continue
    }
    return { ok: true, forces, source }
  }

  return {
    ok: false,
    reason:
      `结果里没有单元 ${elementId} 可用的局部端力：` +
      (reasons.length === 0
        ? 'localEndForces / globalEndForces 都不含该单元（求解器没有导出端力，或结果对应另一份模型）。请重新 run() 后再验算。'
        : reasons.join('；')) +
      '没有端力就不能得到 |M|max，不会把"没算"当成"弯矩为零"。',
  }
}

function segmentOf(table: ElementLocalEndForces, elementId: number): number | undefined {
  for (let index = 0; index < table.elementIds.length; index++) {
    if (table.elementIds[index] === elementId) return index
  }
  return undefined
}

/* ───────────────────────── 轴线 / 文档读取 ───────────────────────── */

type AxisAlignment = { readonly ok: true } | { readonly ok: false; readonly reason: string }

/**
 * 杆轴是否水平或竖直，且截面没有绕杆轴转过（`beta ≈ 0`）。
 *
 * `WplV/WplW ↔ my/mz`、`Wv/Ww ↔ 局部 v/w` 能直接对应的前提：
 * 斜杆的局部 v/w 与"全局竖直对齐的默认截面轴"不重合；`beta ≠ 0` 时截面 v/w 相对
 * 单元局部 v/w 转过一个角。两种情况都需要投影/耦合矩阵，本判据不猜。
 */
export function hingeAxesAlignment(joints: JointCoordinates, member: DocumentMemberV8): AxisAlignment {
  const beta = member.beta
  if (typeof beta === 'number' && Number.isFinite(beta) && beta !== 0) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的 beta=${beta} rad（截面绕杆轴转过一个角）：` +
        '截面 v/w 轴与单元局部 v/w 轴不重合，WplV/WplW 不能直接充当 my/mz。' +
        '本判据不做投影近似；请把 beta 取 0，或为斜主轴截面另写含投影的条文。',
    }
  }
  const points = memberEndPointsOf(joints, member)
  if (points === undefined) {
    return {
      ok: false,
      reason: `构件 ${member.id} 的 joints（${member.joints.join(', ')}）不是两个有效结点，无法判断杆轴方向。`,
    }
  }
  const [p0, p1] = points
  const dx = p1[0] - p0[0]
  const dy = p1[1] - p0[1]
  const dz = p1[2] - p0[2]
  const length = Math.hypot(dx, dy, dz)
  if (!(length > 0) || !Number.isFinite(length)) {
    return { ok: false, reason: `构件 ${member.id} 的两个控制点重合或坐标非有限数，无法判断杆轴方向。` }
  }
  const horizontal = Math.hypot(dx, dy)
  const vertical = Math.abs(dz)
  const tolerance = 1e-9 * length
  if (horizontal > tolerance && vertical > tolerance) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 是斜杆（水平投影 ${horizontal.toExponential(3)} m、竖向 ${vertical.toExponential(3)} m）：` +
        '默认截面 v 轴与斜杆的局部 v 轴相对全局坐标系存在倾角，WplV/WplW 不能直接充当 my/mz。' +
        '本判据只支持水平 / 竖直杆；斜杆需要按投影后的主轴计算（尚未实现）。',
    }
  }
  return { ok: true }
}

/**
 * 两端都释放 `rv` + `rw` 的框架：两端铰接、不传弯矩 = **只受轴力构件**。
 *
 * 这是 v4 的 `brace` / `truss` 迁移到 v5 后的形状（ADR-0028）：通用层不再有
 * "支撑 / 桁架"这种角色，"什么时候只受轴力"由端的释放表达。释放写法畸形时
 * 返回 `false`（由文档校验 / 派生显式失败，检查插件不替它猜）。
 */
function isAxialOnlyFrame(member: DocumentMemberV8): boolean {
  const releases: unknown = member.releases
  if (!isRecord(releases)) return false
  for (const end of ['i', 'j'] as const) {
    const dofs: unknown = releases[end]
    if (!Array.isArray(dofs)) return false
    if (!dofs.includes('rv') || !dofs.includes('rw')) return false
  }
  return true
}

/** 不在本插件验算范围的构件（面 / 体块）计数。 */
function outOfScopeMembers(document: ProjectDocumentV8): {
  readonly surface: number
  readonly solid: number
  readonly total: number
} {
  const members = document.members
  if (!Array.isArray(members)) return { surface: 0, solid: 0, total: 0 }
  let surface = 0
  let solid = 0
  for (const member of members) {
    if (!isRecord(member)) continue
    if (member['kind'] === 'surface') surface += 1
    else if (member['kind'] === 'solid') solid += 1
  }
  return { surface, solid, total: surface + solid }
}

/** 面 / 体块跳过的统一说明（一句说清"不在本插件范围"，不静默）。 */
function outOfScopeNote(counts: { readonly surface: number; readonly solid: number; readonly total: number }): string {
  if (counts.total === 0) return ''
  const parts: string[] = []
  if (counts.surface > 0) parts.push(`${counts.surface} 个面（surface）`)
  if (counts.solid > 0) parts.push(`${counts.solid} 个体块（solid）`)
  return (
    `文档中还有 ${parts.join('、')}：它们不在本插件（GB 50017 钢框架抗弯）的验算范围内，已显式跳过（不是"通过"）。` +
    '面的弯曲行为应等壳 / 板类验算插件；体块在 P1 只做 fail-closed 占位。'
  )
}

function membersOfKind(document: ProjectDocumentV8, kind: string): readonly DocumentMemberV8[] {
  const members = document.members
  if (!Array.isArray(members)) return []
  return members.filter((member): member is DocumentMemberV8 => isRecord(member) && member['kind'] === kind)
}

function membersWithPlasticHinge(document: ProjectDocumentV8): readonly DocumentMemberV8[] {
  const members = document.members
  if (!Array.isArray(members)) return []
  return members.filter((member): member is DocumentMemberV8 => isRecord(member) && member['plasticHinge'] !== undefined)
}

function sectionOf(document: ProjectDocumentV8, member: DocumentMemberV8): FrameSection | undefined {
  const id = member.sectionId
  if (typeof id === 'string') return sectionById(document, id)
  // 变截面构件的 sectionId 可以省略（截面来自桩号）；材料解析与"缺截面"提示
  // 需要一条参考截面，取第一个桩号的截面。
  const station = member.taper?.stations[0]
  return station === undefined ? undefined : sectionById(document, station.sectionId)
}

function sectionById(document: ProjectDocumentV8, id: string): FrameSection | undefined {
  // 强度验算只针对框架构件：截面只在 frameSections 里查（ADR-0059 三族分开）。
  if (!Array.isArray(document.frameSections)) return undefined
  return document.frameSections.find((section) => isRecord(section) && section['id'] === id)
}

/** 截面显示名：畸形 name 也要能写出可读的追溯文本。 */
function sectionNameOf(section: { readonly id: string; readonly name: string }): string {
  return typeof section.name === 'string' && section.name.trim() !== ''
    ? section.name
    : `截面 ${section.id}`
}

/**
 * 构件材料的解析：v8 材料由截面 parts 承载（构件没有 `materialId`）。
 *
 * - 均匀截面：取唯一 part 的 `materialId`；
 * - 组合截面：取 `composite.referenceMaterialId ?? parts[0].materialId` 作为
 *   **参考材料**（只用于写原因 / 识别钢/混），承载力函数会显式拒绝组合截面；
 * - 体块（solid）不走本判据（`frames` 只含 `kind:'frame'`）。
 */
function materialOf(document: ProjectDocumentV8, member: DocumentMemberV8): StructMaterial | undefined {
  const section = sectionOf(document, member)
  if (section === undefined || !Array.isArray(document.materials)) return undefined
  const referenceId =
    section.composite?.referenceMaterialId ??
    (section.parts.length > 0 ? section.parts[0]!.materialId : undefined)
  if (typeof referenceId !== 'string') return undefined
  return document.materials.find((material) => isRecord(material) && material['id'] === referenceId)
}

/**
 * 材料 → 规范化基牌号（` q355b ` → `Q355`）。
 *
 * v8 材料对象有独立的 `grade` 字段（ADR-0059 §1），**只认它**：材料名是给人看的
 * 文案，从名字里挖牌号会让"改个名字"改变承载力。解析规则与
 * `capacity-proposals.ts` 的显式 `gradeByMaterial` 共用
 * `strengths.ts#normalizeSteelGrade`；认不出的牌号原样返回，由规范表给出
 * "不在表里 + 可用牌号"的可操作原因。
 */
function gradeOf(material: StructMaterial): string {
  const grade = typeof material.grade === 'string' ? material.grade.trim() : ''
  if (grade === '') return ''
  return normalizeSteelGrade(grade) ?? grade
}

function missingSectionReason(member: DocumentMemberV8): string {
  return (
    `构件 ${member.id} 的 sectionId=${describeNumber(member.sectionId)} 在文档里找不到对应截面：` +
    '没有截面就没有 Wpl/W，无法验算。请补上 FrameSection 或把构件改引用到已有截面。'
  )
}

function missingMaterialReason(member: DocumentMemberV8): string {
  return (
    `构件 ${member.id} 引用截面的 parts（或组合截面的参考材料）在 materials[] 里找不到对应材料：` +
    '没有材料就没有钢牌号，也就没有 fy / f。请补上材料定义或修正 part.materialId。' +
    '（v8 的构件没有 materialId，材料由截面 parts 承载。）'
  )
}

/* ───────────────────────── 结果 / 小工具 ───────────────────────── */

function overallSkipped(checkId: string, criterion: string, reason: string): CheckResult {
  return {
    checkId,
    verdict: 'skipped',
    criterion,
    skipReason: reason,
    inputs: {
      provision: checkId === PLASTIC_HINGE_CHECK_ID ? 'GB 50017-2017 表 4.4.1 + M_pl = Wpl·fy' : BENDING_STRENGTH_PROVISION,
      code: GB50017_CODE,
      strengthTable: STEEL_STRENGTH_TABLE_SOURCE,
      availableSteelGrades: listSteelGrades(),
    },
    codeVersion: GB50017_CODE_VERSION,
  }
}

function skippedFor(
  checkId: string,
  criterion: string,
  target: MetricTarget,
  caseName: string | undefined,
  reason: string,
): CheckResult {
  return {
    checkId,
    verdict: 'skipped',
    criterion,
    skipReason: reason,
    target,
    ...(caseName === undefined ? {} : { caseName }),
    inputs: {
      provision: checkId === PLASTIC_HINGE_CHECK_ID ? 'GB 50017-2017 表 4.4.1 + M_pl = Wpl·fy' : BENDING_STRENGTH_PROVISION,
      code: GB50017_CODE,
      strengthTable: STEEL_STRENGTH_TABLE_SOURCE,
      availableSteelGrades: listSteelGrades(),
    },
    codeVersion: GB50017_CODE_VERSION,
  }
}

function nodeCoordinates(model: AnalysisModel): ReadonlyMap<number, readonly [number, number, number]> {
  const coords = new Map<number, readonly [number, number, number]>()
  for (const node of model.nodes ?? []) {
    if (!isRecord(node) || typeof node.id !== 'number') continue
    if (isPoint3(node.coords)) coords.set(node.id, node.coords)
  }
  return coords
}

/** 一个待验算的单支结果：单工况、普通组合，或包络组合的一支。 */
interface CheckCaseEntry {
  readonly name: string
  readonly kind: 'case' | 'combination'
  readonly result: CaseResult
}

/** 某段包络的端弯矩地震幅值上界（N·m，非负）。 */
interface EnvelopeMomentAmplitude {
  readonly my: number
  readonly mz: number
}

/**
 * F-19：工况结果是否**不能**当作可用静力结果。
 *
 * 只对本来会带 `CaseResult` 的非线性类工况判定；未收敛、疑似跳支、
 * P-Δ 近临界、弧长法末态都显式给出原因，由判据逐构件 skipped。
 * 缺稳定性诊断字段（`undefined`）按旧内核语义保留可用性判定，
 * 但结果来源仍按既有 `secondOrder` 路径处理（平衡自检失败则跳过）。
 */
function unusableStaticCaseReason(name: string, outcome: CaseOutcome): string | undefined {
  switch (outcome.kind) {
    case 'nonlinear': {
      const nonlinear = outcome.nonlinear
      if (nonlinear.converged !== true) {
        return (
          `工况「${name}」是非线性静力结果但未收敛（converged=${String(nonlinear.converged)}，` +
          `loadFactor=${String(nonlinear.loadFactor)}）：不能作为设计荷载下的静力结果，` +
          '请检查收敛/加载步后重算。'
        )
      }
      if (nonlinear.snapThroughSuspected === true) {
        return (
          `工况「${name}」的非线性结果疑似跳支（snapThroughSuspected=true）：结果可能落在` +
          '跳跃后的平衡分支，不能作为静力设计结果；请改用位移控制/弧长法复核，或降低荷载重算。'
        )
      }
      return undefined
    }
    case 'p-delta': {
      const pDelta = outcome.pDelta
      if (pDelta.converged !== true) {
        return (
          `工况「${name}」的 P-Δ 结果未收敛（converged=${String(pDelta.converged)}）：` +
          '不能作为设计荷载下的静力结果。'
        )
      }
      if (pDelta.nearCritical) {
        return (
          `工况「${name}」的 P-Δ 结果接近临界荷载（nearCritical=true）：` +
          '结果不可作为设计依据；请做屈曲分析或降低轴压后重算。'
        )
      }
      return undefined
    }
    case 'arc-length':
      return (
        `工况「${name}」是弧长法（arc-length）结果：result 是路径末态，通常不是设计荷载下的` +
        '静力解，也可能已越过极限点；不能当作静力设计结果，请用静力/二阶工况或按极限承载力另行验算。'
      )
    default:
      return undefined
  }
}

/**
 * 包络组合的静力均值 S 与地震幅值 R（ADR-0076 §1）。
 *
 * 在**原始 12 元组**上逐分量取 `S = (min+max)/2`、`R = (max-min)/2`；
 * 返回可直接做跨内平衡重建的 S `CaseResult`，以及每个单元端弯矩幅值上界
 * （`|R|` 在两端取较大者，与设计插件同一保守口径）。
 */
function splitEnvelopeMeanEndForces(
  name: string,
  min: CaseResult,
  max: CaseResult,
):
  | {
      readonly ok: true
      readonly mean: CaseResult
      readonly amplitude: ReadonlyMap<number, EnvelopeMomentAmplitude>
    }
  | { readonly ok: false; readonly reason: string } {
  const minLocal = localBasisEndForces(min)
  const maxLocal = localBasisEndForces(max)
  if (minLocal.table === undefined || maxLocal.table === undefined) {
    const missing =
      minLocal.table === undefined
        ? `min 支缺少局部端力：${minLocal.missing ?? '没有局部端力'}`
        : `max 支缺少局部端力：${maxLocal.missing ?? '没有局部端力'}`
    return {
      ok: false,
      reason:
        `含反应谱的包络组合「${name}」无法拆分 S/R：${missing}（不按 0 补，也不拿另一支顶替）。`,
    }
  }
  const minTable = minLocal.table
  const maxTable = maxLocal.table
  const maxIndexById = new Map<number, number>()
  for (let index = 0; index < maxTable.elementIds.length; index++) {
    maxIndexById.set(maxTable.elementIds[index]!, index)
  }
  const values = new Float64Array(minTable.values.length)
  const amplitude = new Map<number, EnvelopeMomentAmplitude>()
  const radius = new Array<number>(12)
  for (let index = 0; index < minTable.elementIds.length; index++) {
    const elementId = minTable.elementIds[index]!
    const maxIndex = maxIndexById.get(elementId)
    if (maxIndex === undefined) {
      return {
        ok: false,
        reason: `含反应谱的包络组合「${name}」的 max 支缺少单元 ${elementId} 的局部端力，无法逐分量拆分 S/R。`,
      }
    }
    const minStart = minTable.offsets[index]
    const minEnd = minTable.offsets[index + 1]
    const maxStart = maxTable.offsets[maxIndex]
    const maxEnd = maxTable.offsets[maxIndex + 1]
    if (
      minStart === undefined ||
      minEnd === undefined ||
      maxStart === undefined ||
      maxEnd === undefined
    ) {
      return { ok: false, reason: `单元 ${elementId} 的端力段偏移缺失，无法拆分 S/R。` }
    }
    if (minEnd - minStart !== 12 || maxEnd - maxStart !== 12) {
      return {
        ok: false,
        reason:
          `单元 ${elementId} 的端力段长不是 12（min=${minEnd - minStart}，max=${maxEnd - maxStart}）：` +
          '无法按 12 元组逐分量拆分 S/R。',
      }
    }
    for (let component = 0; component < 12; component++) {
      const low = minTable.values[minStart + component]
      const high = maxTable.values[maxStart + component]
      if (
        low === undefined ||
        high === undefined ||
        !Number.isFinite(low) ||
        !Number.isFinite(high)
      ) {
        return {
          ok: false,
          reason: `单元 ${elementId} 的端力第 ${component} 个分量不是有限数，无法拆分 S/R。`,
        }
      }
      if (high < low) {
        return {
          ok: false,
          reason:
            `单元 ${elementId} 的端力第 ${component} 个分量 max=${high} < min=${low}：` +
            '不是 combineCaseResultsWithResponseSpectrum 生成的 S±R 包络，无法拆分 R ≥ 0。',
        }
      }
      values[minStart + component] = (low + high) / 2
      radius[component] = (high - low) / 2
    }
    amplitude.set(elementId, {
      // 与 stress.ts 同口径：i 端 M_y = −values[4]、M_z = −values[5]；
      // j 端 M_y = +values[10]、M_z = +values[11]。比较只用绝对值。
      my: Math.max(Math.abs(radius[4] ?? 0), Math.abs(radius[10] ?? 0)),
      mz: Math.max(Math.abs(radius[5] ?? 0), Math.abs(radius[11] ?? 0)),
    })
  }
  if (minTable.elementIds.length !== maxTable.elementIds.length) {
    return {
      ok: false,
      reason:
        `含反应谱的包络组合「${name}」的 min 支有 ${minTable.elementIds.length} 个单元、` +
        `max 支有 ${maxTable.elementIds.length} 个：端力表布局不一致，无法逐分量拆分 S/R。`,
    }
  }
  return {
    ok: true,
    mean: {
      localEndForces: {
        values,
        offsets: minTable.offsets,
        elementIds: minTable.elementIds,
        bases: minTable.bases,
        types: minTable.types,
      },
    },
    amplitude,
  }
}

/**
 * 一个待验算任务：普通工况/组合只有一支；含 RSA 的包络组合用拆出的
 * 静力均值 S 作为唯一一支，并附带地震幅值 R。
 *
 * `name` 是结果/模型里的原名（给 `combinationOf` / `tableOf` 查模型用的），
 * `label` 是写进判据结果 `caseName` 的显示标签——包络组合带上“包络最不利”
 * 标记，避免与普通静力组合混为一谈。
 */
interface CheckCaseTask {
  readonly name: string
  readonly kind: 'case' | 'combination'
  readonly label: string
  readonly envelope: boolean
  /** 不可用静力结果的原因（未收敛 / 跳支 / 近临界 / 弧长法）。 */
  readonly unusableReason?: string
  /** 包络无法拆分 S/R 的原因。 */
  readonly envelopeFailure?: string
  /** 包络组合每个单元端弯矩的地震幅值上界。 */
  readonly envelopeAmplitude?: ReadonlyMap<number, EnvelopeMomentAmplitude>
  readonly branches: readonly {
    readonly branch?: 'min' | 'max'
    readonly result: CaseResult
  }[]
}

function caseEntries(result: CheckContext['result']): readonly CheckCaseTask[] {
  // v4 的结果分成两张表（ADR-0024 §2）：`cases` 是按 kind 判别的工况结果，
  // `combinations` 是组合结果。判据只读静力类端力；组合对验算与工况同权，
  // 必须合并回来——否则"逐工况 + 组合"会静默少掉组合那一半。
  //
  // 保留 kind：工况的分布荷载在 `model.cases`，组合的分项系数在
  // `model.combinations`，两者重建跨内弯矩的路径不同（见 segmentMomentOutcome）。
  const tasks: CheckCaseTask[] = []
  const cases: unknown = result.cases
  if (isRecord(cases)) {
    for (const [name, outcome] of Object.entries(cases)) {
      const caseOutcome = outcome as CaseOutcome
      const unusableReason = unusableStaticCaseReason(name, caseOutcome)
      if (unusableReason !== undefined) {
        tasks.push({
          name,
          kind: 'case',
          label: name,
          envelope: false,
          unusableReason,
          branches: [],
        })
        continue
      }
      const staticResult = staticResultOf(caseOutcome)
      if (staticResult !== undefined) {
        tasks.push({
          name,
          kind: 'case',
          label: name,
          envelope: false,
          branches: [{ result: staticResult }],
        })
      }
    }
  }
  const combinations: unknown = result.combinations
  if (isRecord(combinations)) {
    for (const [name, combination] of Object.entries(combinations)) {
      if (!isRecord(combination)) continue
      if (isEnvelopeCaseResult(combination)) {
        // ADR-0076 §1：含 RSA 的组合是逐分量 S±R，不能把 min/max 原始端力
        // 直接送进跨内平衡检查；只在静力均值 S 上重建，再叠加非负幅值 R。
        const split = splitEnvelopeMeanEndForces(name, combination.min, combination.max)
        if (!split.ok) {
          tasks.push({
            name,
            kind: 'combination',
            label: `${name}（包络最不利）`,
            envelope: true,
            envelopeFailure: split.reason,
            branches: [],
          })
          continue
        }
        tasks.push({
          name,
          kind: 'combination',
          label: `${name}（包络最不利）`,
          envelope: true,
          envelopeAmplitude: split.amplitude,
          branches: [{ result: split.mean }],
        })
        continue
      }
      tasks.push({
        name,
        kind: 'combination',
        label: name,
        envelope: false,
        branches: [{ result: combination as unknown as CaseResult }],
      })
    }
  }
  return tasks
}

function samePoint(a: readonly [number, number, number], b: readonly [number, number, number]): boolean {
  // 与派生的结点合并容差一致（`rules.nodeTolerance = 1e-6` m）。
  const tolerance = 1e-6
  return (
    Math.abs(a[0] - b[0]) <= tolerance &&
    Math.abs(a[1] - b[1]) <= tolerance &&
    Math.abs(a[2] - b[2]) <= tolerance
  )
}

function isPoint3(value: unknown): value is readonly [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function describeNumber(value: unknown): string {
  return typeof value === 'number' ? String(value) : describeValue(value)
}

function describeValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (value === undefined) return 'undefined'
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  return `<${typeof value}>`
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  // 保留 10 位有效数字再转回普通数：既能去掉 519986.25000000006 这类浮点尾巴，
  // 又不会像 toPrecision(6) 那样把 519986.25 显示成 520000（计算书要能对得上）。
  return String(Number(value.toPrecision(10)))
}

function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(4)}%`
}
