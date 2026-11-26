/**
 * GB 50017-2017 的两条**真实承载力判据**（样板：规范强度表 → 承载力 → 塑性铰）。
 *
 * ## 一、`gb50017-2017.bending-strength`
 *
 * 逐根**受弯框架**（`kind: 'frame'` 且没有两端释放 ry+rz）× 逐工况/组合：
 *
 * ```text
 *   沿杆长各段：|M|max,seg / (Wseg·f) ≤ 1，取利用率最大的段作为控制段
 * ```
 *
 * - `|M|max,seg` 取该段**两端**局部弯矩绝对值的较大者（i 端 `−local[4]/−local[5]`、
 *   j 端 `+local[10]/+local[11]`，符号口径抄 `stress.ts`；比较只用绝对值）；
 * - `Wseg` 为该段的毛截面弹性模量（`Wu/Wv`）：常截面构件各段相同；变截面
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
 * - 若单元 `props.Wu/Wv` 存在（默认派生会写），判据把它与重建的段截面交叉核对，
 *   不一致说明"段截面取法与该次派生不是同一口径"，同样显式跳过。
 *
 * 没有 `memberElements` 的上下文（外部装配）对多段构件显式 `skipped` +
 * 原因，不会退回"只验首段"；单段构件仍按端点几何定位。
 * **两端释放 ry+rz 的只受轴力构件仍然跳过**（本插件没有轴力/稳定条文）。
 *
 * ## 二、`gb50017-2017.plastic-hinge`
 *
 * 对每根声明了 `DocumentMember.plasticHinge` 的构件，逐端核对**用户手填容量**
 * 是否就是规范值：
 *
 * ```text
 *   my = WplU·fy，mz = WplV·fy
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
 * `WplU/WplV`（以及 `Wu/Wv`）是绕**截面 u/v 轴**的模量，塑性铰的 `my/mz` 是绕
 * **单元局部 y/z** 的容量。只有在两者重合时才能直接比较：
 *
 *  - 杆轴水平或竖直（不斜）；
 *  - `member.beta` 为 0（截面没有绕杆轴转过）。
 *
 * 不满足时给 `skipped` + 原因（不做投影近似）。另外，弹性抗弯判据在
 * `principalAngle ≠ 0`（角钢/冷弯 Z 等斜主轴截面）时也跳过：单轴 `|M|/(W·f)`
 * 会漏掉 `Iyz` 耦合，`stress.ts` 已明确要求承载力验算用 `normalWithIyz`。
 */

import {
  staticResultOf,
  TAPER_DEFAULT_SEGMENTS,
  TAPER_MAX_SEGMENTS,
  TAPER_MIN_SEGMENTS,
  TAPER_TOTAL_SEGMENTS_MAX,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  CheckContext,
  CheckResult,
  CheckSpec,
  DocumentMember,
  ElementLocalEndForces,
  MaterialDef,
  MetricTarget,
  ProjectDocument,
  SectionDef,
} from '@zhuoju36/bio-struct-analysis'

import { elasticMomentCapacityOutcome, plasticMomentCapacityOutcome } from './capacity.ts'
import type { MomentCapacity } from './capacity.ts'
import { listSteelGrades, STEEL_STRENGTH_TABLE_SOURCE } from './strengths.ts'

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
  '钢梁抗弯强度：沿杆长各段 |M|max/(W·f) ≤ 1，取利用率最大的段（W 为各段毛截面弹性模量；γx 取 1.0，未计塑性发展系数）'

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
  '塑性铰容量应与规范值一致：my = WplU·fy、mz = WplV·fy（相对偏差 ≤ 0.1%）'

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
    const cases = caseEntries(ctx.result)
    const results: CheckResult[] = []

    for (const member of frames) {
      const target: MetricTarget = { kind: 'member', id: member.id }
      // 两端都释放 ry + rz 的框架 = 两端铰接、不传弯矩（v4 的支撑/桁架迁移后就是
      // 这个形状）：按只受轴力构件处理，不做抗弯验算。本插件当前没有轴力/稳定
      // 验算，所以给"跳过 + 原因"，而不是把它算成 0 弯矩"通过"。
      if (isAxialOnlyFrame(member)) {
        results.push(
          skippedFor(
            BENDING_STRENGTH_CHECK_ID,
            BENDING_STRENGTH_CRITERION,
            target,
            undefined,
            `构件 ${member.id} 两端都释放了 ry + rz（只受轴力构件）：两端不传弯矩，` +
              '抗弯强度验算对它没有意义，因此跳过（这不是"通过"）。' +
              '本插件当前尚未实现轴力 / 稳定类验算条文；若该构件实际受弯，请删除一端的弯曲释放。',
          ),
        )
        continue
      }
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

      const alignment = hingeAxesAlignment(member)
      if (!alignment.ok) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, alignment.reason))
        continue
      }

      // 沿杆长分段：每段带自己的截面与承载力。多段构件（taper / segments>1 /
      // 虚面折点切分）在这里一次定位完；端力缺失在逐工况时再判。
      const plan = bendingSegments(ctx, member, coords, material, grade)
      if (!plan.ok) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, plan.reason))
        continue
      }

      if (cases.length === 0) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, '求解结果里没有任何工况/组合（result.cases 为空），没有可验算的端力。'))
        continue
      }

      for (const [caseName, caseResult] of cases) {
        // 包络：逐段取两端 |M| 的较大者，再取利用率最大的段（控制段）。
        const envelope = segmentEnvelope(plan.segments, caseResult)
        if (!envelope.ok) {
          results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, caseName, envelope.reason))
          continue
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

    const results: CheckResult[] = []
    for (const member of hinged) {
      const target: MetricTarget = { kind: 'member', id: member.id }
      if (member.kind !== 'frame') {
        results.push(skippedFor(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, target, undefined, `构件 ${member.id} 的种类是 ${member.kind}：塑性铰只对框架（kind=frame）有意义（文档层 plasticHinge 的契约）。`))
        continue
      }
      if (isAxialOnlyFrame(member)) {
        results.push(skippedFor(PLASTIC_HINGE_CHECK_ID, PLASTIC_HINGE_CRITERION, target, undefined, `构件 ${member.id} 两端都释放了 ry + rz（只受轴力构件）：端弯矩恒为零，塑性铰不可能屈服。请删除 plasticHinge，或去掉弯曲释放。`))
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

      const alignment = hingeAxesAlignment(member)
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
  member: DocumentMember,
  model: AnalysisModel,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
): ElementMatch {
  const points = member.points
  if (!Array.isArray(points) || points.length !== 2 || !isPoint3(points[0]) || !isPoint3(points[1])) {
    return { ok: false, reason: `构件 ${member.id} 的 points 不是两个有效控制点，无法在分析模型里定位对应单元。` }
  }
  const [p0, p1] = points
  const sectionId = member.sectionId
  if (typeof sectionId !== 'number') {
    return { ok: false, reason: `构件 ${member.id} 没有 sectionId，无法在分析模型里按 sectionId 定位对应单元。` }
  }

  const matches: number[] = []
  for (const element of model.elements ?? []) {
    if (typeof element.type !== 'string' || !element.type.startsWith('frame3d')) continue
    if (!Array.isArray(element.nodes) || element.nodes.length !== 2) continue
    const props = element.props
    const elementSectionId = isRecord(props) ? props['sectionId'] : undefined
    // sectionId 是"当存在时"的额外约束：自定义 DerivationRules 不一定写它，
    // 而端点几何已经足够定位常截面构件。写错 sectionId 的单元则必须排除。
    if (elementSectionId !== undefined && elementSectionId !== sectionId) continue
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
  readonly elementId: number
  readonly startAt: number
  readonly endAt: number
  readonly section: SectionDef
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
  member: DocumentMember,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  material: MaterialDef,
  grade: string,
): BendingSegmentPlan {
  const map = ctx.memberElements
  if (map === undefined) return fallbackSingleSegment(ctx, member, coords, material, grade)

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
    ? constantSectionSegments(ctx, member, ids, coords, material, grade)
    : taperedSegments(ctx, member, ids, coords, material, grade)
}

/**
 * 没有 `memberElements` 时的回退：只处理能用"两端结点坐标"唯一确定单元的单段构件。
 *
 * 多段构件在这里**必须**显式跳过：端点只覆盖整根构件，几何匹配会把跨内所有
 * 单元都算成候选；只取首段/末段会漏掉跨内极值（静默低估或高估）。
 */
function fallbackSingleSegment(
  ctx: CheckContext,
  member: DocumentMember,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  material: MaterialDef,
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

  const element = elementOfMember(member, ctx.model, coords)
  if (!element.ok) return { ok: false, reason: element.reason }
  const section = sectionOf(ctx.document, member)
  if (section === undefined) return { ok: false, reason: missingSectionReason(member) }
  const capacity = elasticMomentCapacityOutcome(section, material, grade)
  if (!capacity.available) return { ok: false, reason: capacity.reason }
  const principalAngle = numberOf(capacity.inputs['principalAngle']) ?? 0
  if (Math.abs(principalAngle) > 1e-12) {
    return { ok: false, reason: obliquePrincipalAngleReason(section, principalAngle) }
  }

  return {
    ok: true,
    segments: [
      {
        elementId: element.elementId,
        startAt: 0,
        endAt: 1,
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
  member: DocumentMember,
  ids: readonly number[],
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  material: MaterialDef,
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
    const location = locateFrameElement(ctx.model, coords, member, elementId)
    if (!location.ok) return { ok: false, reason: location.reason }
    const label = `构件 ${member.id} 的第 ${index + 1} 段（单元 ${elementId}）`
    const mismatch = derivedSectionCrossCheck(location.element, capacity.inputs, label)
    if (mismatch !== undefined) return { ok: false, reason: mismatch }
    segments.push({
      elementId,
      startAt: location.startAt,
      endAt: location.endAt,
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
  member: DocumentMember,
  ids: readonly number[],
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  material: MaterialDef,
  grade: string,
): BendingSegmentPlan {
  const plan = taperPlanOf(member, ctx.document)
  if (!plan.ok) return { ok: false, reason: plan.reason }

  const segments: BendingSegment[] = []
  for (const [index, elementId] of ids.entries()) {
    const location = locateFrameElement(ctx.model, coords, member, elementId)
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
      elementId,
      startAt: location.startAt,
      endAt: location.endAt,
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
  readonly section: SectionDef
}

interface TaperPlanSegment {
  readonly startAt: number
  readonly endAt: number
  readonly section: SectionDef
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
function taperPlanOf(member: DocumentMember, document: ProjectDocument): TaperPlanResult {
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
    if (typeof sectionId !== 'number' || !Number.isInteger(sectionId) || sectionId <= 0) {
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
  a: SectionDef,
  b: SectionDef,
  localT: number,
  label: string,
): { readonly ok: true; readonly section: SectionDef } | { readonly ok: false; readonly reason: string } {
  const aName = sectionNameOf(a)
  const bName = sectionNameOf(b)
  if (a.shape !== b.shape) {
    return {
      ok: false,
      reason:
        `${label}：两端截面形状不同（${String(a.shape)} / ${String(b.shape)}），派生会改为` +
        '线性插值截面特性（A/Iu/Iv/J）的近似路径；该段 W 不是文档里任何截面的 W，' +
        '判据无法唯一重建。请改用 stepped，或让两端同形状并补齐相同的尺寸参数。',
    }
  }
  if (a.shape === 'composite' || a.shape === 'polygon') {
    return {
      ok: false,
      reason:
        `${label}：截面形状是 ${String(a.shape)}，派生对这类截面走"线性插值截面特性"近似；` +
        '判据无法从文档侧唯一重建该段 W（不猜），请改用 stepped 或显式常截面构件。',
    }
  }
  if (a.properties !== undefined || b.properties !== undefined) {
    return {
      ok: false,
      reason:
        `${label}：桩号截面「${aName}」/「${bName}」给出了显式 properties，派生会改为` +
        '线性插值截面特性的近似路径；判据无法从文档侧唯一重建该段 W（不猜）。' +
        '请改用 stepped，或让两端都不写 properties 以走尺寸插值路径。',
    }
  }
  const aParams = sectionParamsOf(a)
  const bParams = sectionParamsOf(b)
  if (aParams === undefined || bParams === undefined) {
    return { ok: false, reason: `${label}：桩号截面的 params 不是对象，无法插值尺寸。` }
  }
  const keysA = Object.keys(aParams).sort()
  const keysB = Object.keys(bParams).sort()
  if (keysA.length !== keysB.length || keysA.some((key, index) => key !== keysB[index])) {
    return {
      ok: false,
      reason:
        `${label}：两端截面同为 ${String(a.shape)}，但 params 的键不同` +
        `（${keysA.join(' / ') || '空'} vs ${keysB.join(' / ') || '空'}）；` +
        '同形状尺寸插值要求两端给出同一组尺寸键。请补齐缺失的尺寸，或改用 stepped。',
    }
  }
  const params: Record<string, number> = {}
  for (const key of keysA) {
    const start: unknown = aParams[key]
    const end: unknown = bParams[key]
    if (
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      typeof end !== 'number' ||
      !Number.isFinite(end)
    ) {
      return {
        ok: false,
        reason:
          `${label}：params.${key} 不是有限数值（${describeValue(start)} / ${describeValue(end)}）；` +
          '尺寸是米制有限数，无法插值。',
      }
    }
    params[key] = start + (end - start) * localT
  }

  // 主轴转角不做沿杆长插值（派生 `sharedPrincipalAngle` 同口径）：两端都不写
  // 时由形状公式算；只写一端或两端不同则没有唯一含义，显式失败。
  const aAngle = a.principalAngle
  const bAngle = b.principalAngle
  let principalAngle: number | undefined
  if (aAngle === undefined && bAngle === undefined) {
    principalAngle = undefined
  } else if (aAngle === undefined || bAngle === undefined || aAngle !== bAngle) {
    return {
      ok: false,
      reason:
        `${label}：两端截面的 principalAngle 不一致` +
        `（${describeValue(aAngle)} / ${describeValue(bAngle)}）；变截面不支持主轴转角沿杆长插值。` +
        '请两端都写同一个角，或两端都省略。',
    }
  } else {
    principalAngle = aAngle
  }

  return {
    ok: true,
    section: {
      id: a.id,
      // 名字写明是插值得到的截面（与派生 `taperSectionAtMidpoint` 同名），
      // 计算书里能一眼看出"这一段不是文档里的某个截面"。
      name: `${aName} → ${bName}`,
      shape: a.shape,
      params,
      ...(principalAngle === undefined ? {} : { principalAngle }),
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
  model: AnalysisModel,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
  member: DocumentMember,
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

  const axis = memberAxis(member)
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
  return { ok: true, startAt, endAt, element }
}

/** 构件轴线（`points[0] → points[1]`）；端点重合时无法投影。 */
function memberAxis(
  member: DocumentMember,
): { readonly ok: true; readonly origin: readonly [number, number, number]; readonly direction: readonly [number, number, number]; readonly lengthSquared: number } | { readonly ok: false; readonly reason: string } {
  const points: unknown = member.points
  if (!Array.isArray(points) || points.length !== 2 || !isPoint3(points[0]) || !isPoint3(points[1])) {
    return { ok: false, reason: `构件 ${member.id} 的 points 不是两个有效控制点，无法把单元映射到桩号。` }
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
  for (const key of ['Wu', 'Wv'] as const) {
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

/* ───────────────────── 沿杆长包络（逐段 → 控制段） ───────────────────── */

interface SegmentDemand {
  readonly index: number
  /** 该段两端 |M_y| 的较大者（N·m）。 */
  readonly momentMy: number
  readonly momentMz: number
  readonly ratioMy: number
  readonly ratioMz: number
  /** 该段控制方向的利用率（max of ratioMy/ratioMz）。 */
  readonly ratio: number
  readonly governingAxis: 'my' | 'mz'
  readonly source: 'localEndForces' | 'globalEndForces'
}

type SegmentEnvelopeResult =
  | { readonly ok: true; readonly demands: readonly SegmentDemand[]; readonly controlIndex: number }
  | { readonly ok: false; readonly reason: string }

/**
 * 一个工况/组合下的**沿杆长内力包络**：
 *
 * 1. 每段取两端 |M| 的较大者（端弯矩已由 `endMomentsOf` 校验为有限数）；
 * 2. 每段按自己的 `W·f` 算两个方向的利用率，取大的作为该段利用率；
 * 3. 利用率最大的段 = 控制段（并列时取靠 i 端的一段，保证输出稳定）。
 *
 * 任一段读不到端力就整条工况 `skipped`：包络缺一段就不是完整包络，不能拿剩下的
 * 段冒充"最大值"。
 */
function segmentEnvelope(
  segments: readonly BendingSegment[],
  caseResult: CaseResult,
): SegmentEnvelopeResult {
  const demands: SegmentDemand[] = []
  for (const [index, segment] of segments.entries()) {
    const moments = endMomentsOf(segment.elementId, caseResult)
    if (!moments.ok) {
      return {
        ok: false,
        reason: `沿杆长包络需要每一段都有端力：构件第 ${index + 1} 段（单元 ${segment.elementId}）${moments.reason}`,
      }
    }
    const momentMy = Math.max(Math.abs(moments.moments.myI), Math.abs(moments.moments.myJ))
    const momentMz = Math.max(Math.abs(moments.moments.mzI), Math.abs(moments.moments.mzJ))
    if (!Number.isFinite(momentMy) || !Number.isFinite(momentMz)) {
      return {
        ok: false,
        reason: `构件第 ${index + 1} 段（单元 ${segment.elementId}）端力含 NaN / Infinity，无法判定；不能把非有限数比较成通过或不通过。`,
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
      index,
      momentMy,
      momentMz,
      ratioMy,
      ratioMz,
      ratio: governingMy ? ratioMy : ratioMz,
      governingAxis: governingMy ? 'my' : 'mz',
      source: moments.source,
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

/** 斜主轴截面跳过的统一原因（单轴 |M|/(W·f) 会漏掉 Iyz 耦合）。 */
function obliquePrincipalAngleReason(section: SectionDef, principalAngle: number): string {
  return (
    `截面 ${sectionNameOf(section)} 的主轴相对轮廓轴转 ${(principalAngle * 180 / Math.PI).toFixed(3)}°：` +
    '本判据是单轴 |M|/(W·f)，会漏掉 Iyz 耦合（斜交弯曲），不能当设计值。' +
    '请改用含 Iyz 的应力极值判据（stress.ts 的 normalWithIyz；本插件尚未实现该条文）。'
  )
}

/* ───────────────────────── 端力读取 ───────────────────────── */

interface EndMoments {
  /** i 端绕局部 y 的弯矩（N·m，符号按 stress.ts 的截面内力矩口径）。 */
  readonly myI: number
  readonly myJ: number
  readonly mzI: number
  readonly mzJ: number
}

type EndMomentResult =
  | { readonly ok: true; readonly moments: EndMoments; readonly source: 'localEndForces' | 'globalEndForces' }
  | { readonly ok: false; readonly reason: string }

/**
 * 读某单元在某工况下的两端局部弯矩。
 *
 * 两张端力表都要看：线性结果在 `localEndForces`，非线性参考工况在
 * `globalEndForces`（集中塑性铰的段 `bases[i] = 'local'`，与线性同口径）。
 * **不假设整表都是局部**：逐段读 `bases`/`types`，遇到全局分量显式拒绝
 * （用未变形的局部轴解释共旋单元的全局节点力矩会得到错误内力）。
 */
function endMomentsOf(elementId: number, caseResult: CaseResult): EndMomentResult {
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
          '局部弯矩不能在全局节点分量上直接读取；共旋单元需要按变形后构形恢复局部内力，本判据不做这种近似。',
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
    // 与 stress.ts 同口径：截面内力矩 i 端取负、j 端取正。
    const moments: EndMoments = {
      myI: -value(4),
      myJ: value(10),
      mzI: -value(5),
      mzJ: value(11),
    }
    if (
      !Number.isFinite(moments.myI) ||
      !Number.isFinite(moments.myJ) ||
      !Number.isFinite(moments.mzI) ||
      !Number.isFinite(moments.mzJ)
    ) {
      reasons.push(`${source} 里单元 ${elementId} 的弯矩含 NaN / Infinity，无法判定。`)
      continue
    }
    return { ok: true, moments, source }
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
 * 这是 `WplU/WplV ↔ my/mz`、`Wu/Wv ↔ 局部 y/z` 能直接对应的前提：
 * 斜杆的局部 z 与"全局竖直的截面 v 轴"不重合；`beta ≠ 0` 时 u/v 相对
 * 局部 y/z 转过一个角。两种情况都需要投影/耦合矩阵，本判据不猜。
 */
export function hingeAxesAlignment(member: DocumentMember): AxisAlignment {
  const beta = member.beta
  if (typeof beta === 'number' && Number.isFinite(beta) && beta !== 0) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的 beta=${beta} rad（截面绕杆轴转过一个角）：` +
        '截面 u/v 轴与单元局部 y/z 轴不重合，WplU/WplV 不能直接充当 my/mz。' +
        '本判据不做投影近似；请把 beta 取 0，或为斜主轴截面另写含投影的条文。',
    }
  }
  const points = member.points
  if (!Array.isArray(points) || points.length !== 2 || !isPoint3(points[0]) || !isPoint3(points[1])) {
    return { ok: false, reason: `构件 ${member.id} 的 points 不是两个有效控制点，无法判断杆轴方向。` }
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
        '默认截面 v 轴沿全局 Z，与斜杆的单元局部 z 轴不重合，WplV 不能直接充当 mz。' +
        '本判据只支持水平 / 竖直杆；斜杆需要按投影后的主轴计算（尚未实现）。',
    }
  }
  return { ok: true }
}

/**
 * 两端都释放 `ry` + `rz` 的框架：两端铰接、不传弯矩 = **只受轴力构件**。
 *
 * 这是 v4 的 `brace` / `truss` 迁移到 v5 后的形状（ADR-0028）：通用层不再有
 * "支撑 / 桁架"这种角色，"什么时候只受轴力"由端的释放表达。释放写法畸形时
 * 返回 `false`（由文档校验 / 派生显式失败，检查插件不替它猜）。
 */
function isAxialOnlyFrame(member: DocumentMember): boolean {
  const releases: unknown = member.releases
  if (!isRecord(releases)) return false
  for (const end of ['i', 'j'] as const) {
    const dofs: unknown = releases[end]
    if (!Array.isArray(dofs)) return false
    if (!dofs.includes('ry') || !dofs.includes('rz')) return false
  }
  return true
}

/** 不在本插件验算范围的构件（面 / 体块）计数。 */
function outOfScopeMembers(document: ProjectDocument): {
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

function membersOfKind(document: ProjectDocument, kind: string): readonly DocumentMember[] {
  const members = document.members
  if (!Array.isArray(members)) return []
  return members.filter((member): member is DocumentMember => isRecord(member) && member['kind'] === kind)
}

function membersWithPlasticHinge(document: ProjectDocument): readonly DocumentMember[] {
  const members = document.members
  if (!Array.isArray(members)) return []
  return members.filter((member): member is DocumentMember => isRecord(member) && member['plasticHinge'] !== undefined)
}

function sectionOf(document: ProjectDocument, member: DocumentMember): SectionDef | undefined {
  const id = member.sectionId
  if (typeof id !== 'number') return undefined
  return sectionById(document, id)
}

function sectionById(document: ProjectDocument, id: number): SectionDef | undefined {
  if (!Array.isArray(document.sections)) return undefined
  return document.sections.find((section) => isRecord(section) && section['id'] === id)
}

/** 截面显示名：畸形 name 也要能写出可读的追溯文本。 */
function sectionNameOf(section: SectionDef): string {
  return typeof section.name === 'string' && section.name.trim() !== ''
    ? section.name
    : `截面 #${String(section.id)}`
}

function sectionParamsOf(section: SectionDef): Readonly<Record<string, unknown>> | undefined {
  const params: unknown = section.params
  return isRecord(params) ? params : undefined
}

function materialOf(document: ProjectDocument, member: DocumentMember): MaterialDef | undefined {
  const id = member.materialId
  if (typeof id !== 'number' || !Array.isArray(document.materials)) return undefined
  return document.materials.find((material) => isRecord(material) && material['id'] === id)
}

function gradeOf(material: MaterialDef): string {
  return typeof material.name === 'string' ? material.name.trim() : ''
}

function missingSectionReason(member: DocumentMember): string {
  return (
    `构件 ${member.id} 的 sectionId=${describeNumber(member.sectionId)} 在文档里找不到对应截面：` +
    '没有截面就没有 Wpl/W，无法验算。请补上 SectionDef 或把构件改引用到已有截面。'
  )
}

function missingMaterialReason(member: DocumentMember): string {
  return (
    `构件 ${member.id} 的 materialId=${describeNumber(member.materialId)} 在文档里找不到对应材料：` +
    '没有材料就没有钢牌号，也就没有 fy / f。请在材料表里补上定义。'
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

function caseEntries(result: CheckContext['result']): readonly (readonly [string, CaseResult])[] {
  // v4 的结果分成两张表（ADR-0024 §2）：`cases` 是按 kind 判别的工况结果，
  // `combinations` 是组合结果。判据只读静力类端力；组合对验算与工况同权，
  // 必须合并回来——否则"逐工况 + 组合"会静默少掉组合那一半。
  const entries: [string, CaseResult][] = []
  const cases: unknown = result.cases
  if (isRecord(cases)) {
    for (const [name, outcome] of Object.entries(cases)) {
      const staticResult = staticResultOf(outcome as CaseOutcome)
      if (staticResult !== undefined) entries.push([name, staticResult])
    }
  }
  const combinations: unknown = result.combinations
  if (isRecord(combinations)) {
    for (const [name, combination] of Object.entries(combinations)) {
      if (isRecord(combination)) entries.push([name, combination as unknown as CaseResult])
    }
  }
  return entries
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
