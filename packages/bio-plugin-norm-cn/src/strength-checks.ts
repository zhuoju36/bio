/**
 * GB 50017-2017 的两条**真实承载力判据**（样板：规范强度表 → 承载力 → 塑性铰）。
 *
 * ## 一、`gb50017-2017.bending-strength`
 *
 * 逐根**受弯框架**（`kind: 'frame'` 且没有两端释放 ry+rz）× 逐工况/组合：
 *
 * ```text
 *   |M|max / (W·f) ≤ 1
 * ```
 *
 * - `|M|max` 取两端局部弯矩绝对值的较大者（i 端 `−local[4]/−local[5]`、
 *   j 端 `+local[10]/+local[11]`，符号口径抄 `stress.ts`；比较只用绝对值）；
 * - `W` 为毛截面弹性模量（`Wu/Wv`），`f` 为 `strengths.ts` 的抗弯强度设计值；
 * - **γx 取 1.0**：GB 50017-2017 6.1.1 的公式是 `M/(γx·W) ≤ f`，本判据
 *   不取塑性发展系数，即把验算做成偏保守的弹性验算。这是一个显式假设，
 *   写进 `criterion` 与 `inputs.gammaX`，不是"忘了"。
 * - 每个方向各算一个比值，取**控制方向**（比值大者）作为该条的 `demand/capacity`；
 *   两个方向的比值都进 `inputs`，计算书可以逐项复核。
 *
 * 缺截面 / 缺材料 / 非钢 / 牌号查不到 / 缺端力 / 主轴倾斜 / 斜杆 → `skipped` + 原因。
 * **绝不**把缺数据写成 `pass`（ADR-0018 §八）。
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
 *  - `CheckContext` 只给 `AnalysisModel`（没有 `memberToElements`），所以
 *    构件 → 单元的对应关系用"两端结点坐标 + sectionId"在 `model` 上重建；
 *    变截面构件（根文档 `taper`）一段对应多个单元，本判据显式跳过并说明。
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

import { staticResultOf } from '@zhuoju36/bio-struct-analysis'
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

/** 抗弯判据文字（界面不展开 JSDoc，必须自己说清口径）。 */
export const BENDING_STRENGTH_CRITERION =
  '钢梁抗弯强度：|M|max / (W·f) ≤ 1（W 为毛截面弹性模量；γx 取 1.0，未计塑性发展系数）'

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
      const section = sectionOf(ctx.document, member)
      const material = materialOf(ctx.document, member)

      if (section === undefined) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, missingSectionReason(member)))
        continue
      }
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

      const element = elementOfMember(member, ctx.model, coords)
      if (!element.ok) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, element.reason))
        continue
      }

      const capacity = elasticMomentCapacityOutcome(section, material, grade)
      if (!capacity.available) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, capacity.reason))
        continue
      }

      // 斜主轴截面：单轴 |M|/(W·f) 忽略 Iyz 耦合，stress.ts 已要求用 normalWithIyz。
      const principalAngle = numberOf(capacity.inputs['principalAngle']) ?? 0
      if (Math.abs(principalAngle) > 1e-12) {
        results.push(
          skippedFor(
            BENDING_STRENGTH_CHECK_ID,
            BENDING_STRENGTH_CRITERION,
            target,
            undefined,
            `截面 ${section.name} 的主轴相对轮廓轴转 ${(principalAngle * 180 / Math.PI).toFixed(3)}°：` +
              '本判据是单轴 |M|/(W·f)，会漏掉 Iyz 耦合（斜交弯曲），不能当设计值。' +
              '请改用含 Iyz 的应力极值判据（stress.ts 的 normalWithIyz；本插件尚未实现该条文）。',
          ),
        )
        continue
      }

      if (cases.length === 0) {
        results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, undefined, '求解结果里没有任何工况/组合（result.cases 为空），没有可验算的端力。'))
        continue
      }

      for (const [caseName, caseResult] of cases) {
        const moments = endMomentsOf(element.elementId, caseResult)
        if (!moments.ok) {
          results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, caseName, moments.reason))
          continue
        }
        const absMy = Math.max(Math.abs(moments.moments.myI), Math.abs(moments.moments.myJ))
        const absMz = Math.max(Math.abs(moments.moments.mzI), Math.abs(moments.moments.mzJ))
        if (!Number.isFinite(absMy) || !Number.isFinite(absMz)) {
          results.push(skippedFor(BENDING_STRENGTH_CHECK_ID, BENDING_STRENGTH_CRITERION, target, caseName, '端力含 NaN / Infinity，无法判定；不能把非有限数比较成通过或不通过。'))
          continue
        }

        const ratioMy = absMy / capacity.value.my
        const ratioMz = absMz / capacity.value.mz
        const governingMy = ratioMy >= ratioMz
        const demand = governingMy ? absMy : absMz
        const capacityValue = governingMy ? capacity.value.my : capacity.value.mz
        const ratio = governingMy ? ratioMy : ratioMz
        const verdict = ratio <= 1 ? 'pass' : 'fail'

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
            ...capacity.inputs,
            provision: BENDING_STRENGTH_PROVISION,
            gammaX: 1,
            elementId: element.elementId,
            demandSource: moments.source,
            momentMyMax: absMy,
            momentMzMax: absMz,
            ratioMy,
            ratioMz,
            controllingAxis: governingMy ? 'my' : 'mz',
            capacityMy: capacity.value.my,
            capacityMz: capacity.value.mz,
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

/* ───────────────────────── 构件 → 单元（IR 无映射） ───────────────────────── */

interface ElementMatchSuccess {
  readonly ok: true
  readonly elementId: number
}
type ElementMatch = ElementMatchSuccess | { readonly ok: false; readonly reason: string }

/**
 * 在 `AnalysisModel` 上重建"构件 → 单元"的对应关系。
 *
 * 为什么不直接用 `memberToElements`：`CheckContext` 只给 `AnalysisModel`
 * （契约里没有派生映射），而规范插件**不参与派生**、也不 import 派生包
 * （否则规范插件就依赖了 `bio-struct-model`，与 ADR-0018 的依赖方向相反）。
 *
 * 匹配规则（对常截面梁/柱是精确的）：
 *
 *  - 单元类型是 `frame3d*`；
 *  - 单元两端结点坐标与构件两个控制点在结点合并容差（1e-6 m）内重合；
 *  - `props.sectionId`（若给出）等于构件的 `sectionId`——这只是缩小候选，
 *    自定义派生规则可能不写 sectionId，此时以端点几何为准。
 *
 * 变截面构件（`member.taper`）按桩号切成多段，没有"唯一单元"，本判据跳过并
 * 说明（要逐段验算应另写按桩号取截面的判据，不能静默只取第一段）。
 */
function elementOfMember(
  member: DocumentMember,
  model: AnalysisModel,
  coords: ReadonlyMap<number, readonly [number, number, number]>,
): ElementMatch {
  if (member.taper !== undefined) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 是变截面（taper）：它被派生为多段 frame3d，` +
        '没有"唯一单元"可与构件端力一一对应。本判据按整根构件的 W 验算，' +
        '对变截面会张冠李戴，因此显式跳过；请按桩号拆成多根常截面构件分别验算。',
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
        '它被派生为多段 frame3d，没有"唯一单元"可与构件端力一一对应。' +
        '本判据按整根构件的一个单元端力验算，只取首段或末段都会漏掉跨内极值，' +
        '因此显式跳过；请把构件拆成多根常截面构件分别验算，或删除 segments 后再算。',
    }
  }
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
  if (typeof id !== 'number' || !Array.isArray(document.sections)) return undefined
  return document.sections.find((section) => isRecord(section) && section['id'] === id)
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
