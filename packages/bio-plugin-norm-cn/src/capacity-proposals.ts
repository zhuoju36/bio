/**
 * 塑性铰容量**提案**：规范算出 `M_pl`，与文档里用户已填的容量比较。
 *
 * 与 `capacity.ts` 的分工：
 *
 *  - `capacity.ts` 回答"这个截面 × 材料 × 牌号给出多少承载力"（纯计算）；
 *  - 本文件回答"文档里这些梁 / 柱的 `plasticHinge` **该填多少、现在填得对不对**"。
 *
 * 产出的提案是**纯函数结果**：本文件不改文档（写文档必须经过撤销栈与失效标记，
 * 那是 workbench 的职责，见 ADR-0017 §一）。workbench 把 `status` 为 `unset` /
 * `differs` 的提案回填成一次可撤销编辑；工具 `struct.capacity` 只读地展示它们。
 *
 * ## 牌号的边界：只从**显式输入**来，不从材料名猜
 *
 * 牌号是**规范体系里**的身份：同一个 `E = 2.06e11 Pa` 的材料，在 GB 50017 里是
 * Q355、在 ASTM A992 里是 A992、在 EN 里是 S355。`StructMaterial` 里存的是
 * `E/nu/density` 这些**物理量**，材料名是给人看的文案。若从 `material.name`
 * 用字符串匹配挖出 `"Q355"`：
 *
 *  - 改个材料名（纯文案）→ 承载力变了，模型结果跟着变；
 *  - 同一材料在不同标准下的牌号无法共存；
 *  - 材料名从"注释"被偷偷升格成机器契约。
 *
 * 因此本文件**不解析材料名**，牌号只来自 {@link PlasticHingeProposalOptions.gradeByMaterial}。
 * 拿不到就进 `notes` 并**不给提案**——不猜。将来"规范标注层"（材料/构件 →
 * 标准 + 版本 + 牌号 的关联，不进派生 / IR / `inputHash`）落地后，
 * 就是它的数据喂给 `gradeByMaterial`。
 *
 * ## `notes` 与 `problems` 是两种事实
 *
 *  - `notes`：**单根构件**拿不到提案（材料非钢、无牌号、变截面、主轴不重合……），
 *    其余构件照常提案；
 *  - `problems`：**整份文档**的数据让提案整体不可信（`members` 不是数组、
 *    已有 `plasticHinge` 的容量是 `NaN` / 非正数）。workbench 见到非空
 *    `problems` 时一条都不写：在坏数据上回填等于把错误掩盖掉。
 */

import type {
  DocumentMemberV8,
  FrameSection,
  ProjectDocumentV8,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

import { isRecord } from '@building-in-one/bio-sdk'
import { plasticMomentCapacityOutcome } from './capacity.ts'
import { hingeAxesAlignment, jointCoordinatesOf, PLASTIC_HINGE_CAPACITY_TOLERANCE } from './strength-checks.ts'
import { normalizeSteelGrade } from './strengths.ts'

/**
 * 规范算出的**两端**容量（N·m）。
 *
 * 数值逐端给出而不是"一根构件一个值"：变截面、端部削弱等情形将来会带来两端
 * 不同的容量；即便本期只处理常截面，接口也不替将来做"两端一定相等"的假定。
 * 常截面下 `myI = myJ`、`mzI = mzJ`。
 */
export interface PlasticHingeProposalCapacity {
  readonly myI: number
  readonly mzI: number
  readonly myJ: number
  readonly mzJ: number
}

/**
 * 文档里**已有**的容量（N·m），只包含实际声明了的端。
 *
 * 为什么不要求四个数全给：`DocumentPlasticHinge.i/j` 都是可选的，用户完全可以
 * 只设一端。四字段全必填就只能对没设的那端填 `NaN` 或重复另一端的值，
 * 两种都在撒谎。哪个端没有键，就是"文档里没设这一端"。
 */
export interface PlasticHingeProposalExisting {
  readonly myI?: number
  readonly mzI?: number
  readonly myJ?: number
  readonly mzJ?: number
}

/**
 * 一根构件的容量提案。
 *
 * `status` 三态的含义（也是 workbench 回填的依据）：
 *
 *  - `unset`：两端都没有容量（`plasticHinge` 不存在，或 i/j 都省略）→ 应回填；
 *  - `differs`：至少一端与规范值不同，**或只设了一端**（半套容量不是
 *    "一致"的陈述，回填会补齐两端）→ 应回填；
 *  - `consistent`：两端都设了，且四个数与规范值的相对偏差都 ≤
 *    {@link PLASTIC_HINGE_CAPACITY_TOLERANCE} → 不重复写入。
 *
 * 容差与 `gb50017-2017.plastic-hinge` 复核判据**共用同一个常量**：两处若各定一份，
 * 用户会遇到"提案说一致、复核判 fail"的自相矛盾。
 */
export interface PlasticHingeProposal {
  readonly memberId: number
  readonly memberName: string
  readonly sectionName: string
  readonly grade: string
  /** 规范算出的两端容量（N·m）；o 端结构同 `DocumentPlasticHinge`。 */
  readonly capacity: PlasticHingeProposalCapacity
  /** 与文档已有容量比较：一致 / 不一致 / 未设置。 */
  readonly status: 'consistent' | 'differs' | 'unset'
  /** 文档已有容量；`status === 'unset'` 时省略。 */
  readonly existing?: PlasticHingeProposalExisting
}

/** 一次提案的完整结果。 */
export interface PlasticHingeProposalReport {
  /** 按文档构件顺序；无法提案的构件不在这里，原因在 `notes`。 */
  readonly proposals: readonly PlasticHingeProposal[]
  /** 单根构件拿不到提案 / 未被考虑的原因（可操作）。 */
  readonly notes: readonly string[]
  /** 让整份提案不可信的数据问题；非空时调用方**一条都不应写入**。 */
  readonly problems: readonly string[]
}

/** 提案选项。 */
export interface PlasticHingeProposalOptions {
  /**
   * 材料 id → 钢牌号（如 `{ 2: 'Q355' }`）。
   *
   * 这是**规范标注**的注入点：牌号不是材料属性，必须由规范体系显式指定。
   * 缺某个材料时该材料对应的构件进 `notes`，不给提案。
   * 牌号写法交给 `strengths.ts` 规范化（`Q355` / `q355` / `Q355B` 都可以）。
   */
  readonly gradeByMaterial?: Readonly<Record<string | number, string>>
}

/** 只有框架（`frame`）可以有集中塑性铰（`DocumentPlasticHinge` 的契约）。 */
const HINGE_MEMBER_KINDS: readonly string[] = ['frame']

/** 构件端标识（与 `DocumentPlasticHinge` 的键一致）。 */
const HINGE_ENDS = ['i', 'j'] as const

/**
 * 为文档里所有梁 / 柱给出塑性铰容量提案（**纯函数，不改文档**）。
 *
 * 处理顺序即文档构件顺序，`proposals` 保持该顺序（workbench / 工具按 memberId
 * 排序是展示层的事，这里不替它排序——顺序是"文档里第几根"，稳定且可 diff）。
 *
 * 不产生提案的构件：
 *
 *  - 非框架（面、体块）：按契约没有集中塑性铰，跳过；
 *  - 材料 / 截面引用悬空、材料非钢（混凝土的 `M_u` 需要配筋信息）、
 *    材料没有显式牌号、变截面、主轴与单元局部轴不重合：进 `notes`；
 *  - 规范给不出容量（牌号查不到、截面缺 `Wpl`、厚度超表……）：进 `notes`，
 *    原因原样带出（`capacity.ts` 的说明已包含修法）。
 *
 * **不抛异常**：面对缺字段、`null`、`NaN`、未知形状都只报 `notes` / `problems`
 * 并继续（AGENTS §3：校验/检查类函数必须对畸形输入给出可读问题）。
 */
export function proposePlasticHinges(
  doc: ProjectDocumentV8,
  options?: PlasticHingeProposalOptions,
): PlasticHingeProposalReport {
  const proposals: PlasticHingeProposal[] = []
  const notes: string[] = []
  const problems: string[] = []

  const members = readMembers(doc, problems)
  const joints = jointCoordinatesOf(doc)
  if (members === undefined) return { proposals, notes, problems }

  const grades = readGradeMap(options?.gradeByMaterial, problems)

  for (const [index, member] of members.entries()) {
    const position = `members[${index}]`
    if (!isRecord(member)) {
      problems.push(
        `${position} 不是构件对象（实际 ${describeValue(member)}）：无法读取 kind / 截面 / 材料。` +
          '请修正文档后再提案。',
      )
      continue
    }
    if (!HINGE_MEMBER_KINDS.includes(String(member['kind']))) continue
    // 两端都释放 ry + rz 的框架 = 两端铰接、不传弯矩（只受轴力构件，v4 的
    // brace/truss 迁移后就是这个形状）：塑性铰容量对它没有意义，不进提案。
    if (isAxialOnlyFrame(member)) {
      notes.push(
        `${memberLabel(member, integerOf(member['id']) ?? 0)} 两端都释放了 ry + rz（只受轴力构件）：` +
          '两端不传弯矩，塑性铰不可能屈服，因此不给 M_pl 提案。' +
          '若该构件实际受弯，请删除一端的弯曲释放。',
      )
      continue
    }

    const memberId = integerOf(member['id'])
    if (memberId === undefined) {
      problems.push(
        `${position} 的 id=${describeValue(member['id'])} 不是正整数：无法与构件一一对应。` +
          '请先修正构件编号（塑性铰容量按构件 id 回填）。',
      )
      continue
    }
    const label = memberLabel(member, memberId)

    // 变截面：容量随桩号变化，而 DocumentPlasticHinge 只定义在整根构件两端。
    // 在材料/牌号之前判断，避免同一根构件同时报两条不相干的原因。
    if (member['taper'] !== undefined) {
      notes.push(
        `${label} 是变截面（taper）：每段截面不同，塑性铰容量随桩号变化，` +
          '而文档的 plasticHinge 只定义在整根构件两端。本期不处理变截面，' +
          '请按桩号拆成常截面构件分别设铰，或显式给出两端容量。',
      )
      continue
    }

    const section = findById(doc.frameSections, member['sectionId'])
    if (section === undefined) {
      notes.push(
        `${label} 的 sectionId=${describeValue(member['sectionId'])} 在文档里找不到截面：` +
          '没有截面就算不出 Wpl，给不出 M_pl。请补上截面定义或修正引用。',
      )
      continue
    }
    // v8：构件没有 materialId，材料由截面 parts 承载。组合截面取参考材料，
    // 只用于"非钢 / 无牌号"的可读原因；容量函数会对组合截面显式不支持。
    const referenceMaterialId =
      section.composite?.referenceMaterialId ??
      (section.parts.length > 0 ? section.parts[0]!.materialId : undefined)
    const material = findById(doc.materials, referenceMaterialId)
    if (material === undefined) {
      notes.push(
        `${label} 引用的截面 parts（或组合截面参考材料）在 materials[] 里找不到材料：` +
          '没有材料就没有牌号的挂靠对象。请补上材料定义或修正 part.materialId。',
      )
      continue
    }

    const materialKind = material.kind
    if (materialKind !== 'steel') {
      notes.push(nonSteelNote(label, material))
      continue
    }

    const materialId = typeof material.id === 'string' ? material.id : undefined
    const grade = materialId === undefined ? undefined : grades.get(materialId)
    if (grade === undefined) {
      notes.push(missingGradeNote(label, material))
      continue
    }

    // 已有容量：先读、先校验。非法的已有值让整份提案不可信（见文件头）。
    const existingResult = readExistingCapacity(member, label, problems)
    if (!existingResult.ok) continue

    const alignment = hingeAxesAlignment(joints, member)
    if (!alignment.ok) {
      notes.push(`${label}：${alignment.reason}`)
      continue
    }

    const outcome = plasticMomentCapacityOutcome(section, material, grade)
    if (!outcome.available) {
      notes.push(`${label} 的规范塑性弯矩给不出：${outcome.reason}`)
      continue
    }

    const capacity: PlasticHingeProposalCapacity = {
      myI: outcome.value.my,
      mzI: outcome.value.mz,
      myJ: outcome.value.my,
      mzJ: outcome.value.mz,
    }
    const existing = existingResult.existing
    const status = statusOf(existing, capacity)
    proposals.push({
      memberId,
      memberName: memberNameOf(member),
      sectionName: sectionNameOf(section),
      grade: outcome.inputs['grade'] === undefined ? grade : String(outcome.inputs['grade']),
      capacity,
      status,
      ...(existing === undefined ? {} : { existing }),
    })
  }

  return { proposals, notes, problems }
}

/* ─────────────────────────── 已有容量 ─────────────────────────── */

interface ExistingCapacityResult {
  readonly ok: boolean
  readonly existing?: PlasticHingeProposalExisting
}

/**
 * 读文档里已声明的两端容量；畸形值记 `problems` 并返回 `ok: false`。
 *
 * 为什么非法已有值算 `problems` 而不是 `notes`：`status` 只有一致 / 不一致 /
 * 未设置，`NaN` / 负数不属于任何一种；而回填会**覆盖**它，等于把"文档里
 * 有一个坏值"这件事悄悄藏起来。宁可整批拒绝，让用户先看到问题。
 */
function readExistingCapacity(
  member: Readonly<Record<string, unknown>>,
  label: string,
  problems: string[],
): ExistingCapacityResult {
  const raw: unknown = member['plasticHinge']
  if (raw === undefined) return { ok: true }
  if (!isRecord(raw)) {
    problems.push(
      `${label} 的 plasticHinge=${describeValue(raw)} 不是对象：` +
        '已有容量无法读取，回填会把它覆盖掉。请先把 plasticHinge 改成 ' +
        '{ i?: { my, mz }, j?: { my, mz }, alpha? } 或删除它。',
    )
    return { ok: false }
  }

  const existing: {
    myI?: number
    mzI?: number
    myJ?: number
    mzJ?: number
  } = {}
  for (const end of HINGE_ENDS) {
    const rawEnd: unknown = raw[end]
    if (rawEnd === undefined) continue
    if (!isRecord(rawEnd)) {
      problems.push(
        `${label} 的 plasticHinge.${end}=${describeValue(rawEnd)} 不是对象：` +
          `每端应是 { my, mz }（N·m）。请修正后再回填。`,
      )
      return { ok: false }
    }
    const my = positiveNumber(rawEnd['my'])
    const mz = positiveNumber(rawEnd['mz'])
    if (my === undefined || mz === undefined) {
      problems.push(
        `${label} 的 plasticHinge.${end}（my=${describeValue(rawEnd['my'])}、` +
          `mz=${describeValue(rawEnd['mz'])}）不是正的有限数：无法与规范值比较，` +
          '回填又会覆盖这个坏值。请先修正该端容量，或删除它。',
      )
      return { ok: false }
    }
    if (end === 'i') {
      existing.myI = my
      existing.mzI = mz
    } else {
      existing.myJ = my
      existing.mzJ = mz
    }
  }

  return Object.keys(existing).length === 0 ? { ok: true } : { ok: true, existing }
}

/**
 * `unset` / `differs` / `consistent` 的判定。
 *
 * 只设一端按 `differs`：常截面两端的 `M_pl` 相同，只写一端不是"一致"的完整
 * 陈述；回填补齐另一端正是用户要的结果。
 */
function statusOf(
  existing: PlasticHingeProposalExisting | undefined,
  capacity: PlasticHingeProposalCapacity,
): PlasticHingeProposal['status'] {
  if (existing === undefined) return 'unset'
  const hasI = existing.myI !== undefined && existing.mzI !== undefined
  const hasJ = existing.myJ !== undefined && existing.mzJ !== undefined
  if (!hasI && !hasJ) return 'unset'
  if (!hasI || !hasJ) return 'differs'

  const pairs: readonly (readonly [number | undefined, number])[] = [
    [existing.myI, capacity.myI],
    [existing.mzI, capacity.mzI],
    [existing.myJ, capacity.myJ],
    [existing.mzJ, capacity.mzJ],
  ]
  for (const [actual, normative] of pairs) {
    // 上面的 hasI/hasJ 已保证四个值都在；这里再判 undefined 只为让类型收窄，
    // 逻辑上走不到（走到也只说明数据自相矛盾，按"不一致"处理更安全）。
    if (actual === undefined) return 'differs'
    if (relativeDeviation(actual, normative) > PLASTIC_HINGE_CAPACITY_TOLERANCE) return 'differs'
  }
  return 'consistent'
}

/** 相对偏差；`normative` 为正有限数（由容量函数保证）。 */
function relativeDeviation(actual: number, normative: number): number {
  return Math.abs(actual - normative) / normative
}

/* ─────────────────────────── 提示文案 ─────────────────────────── */

function nonSteelNote(label: string, material: StructMaterial): string {
  const described = `${describeMaterial(material)}`
  if (material.kind === 'concrete') {
    return (
      `${label} 的材料 ${described} 是混凝土：混凝土截面的受弯承载力 M_u 取决于` +
      '受拉 / 受压钢筋面积、保护层与截面有效高度，而文档的材料与截面里**没有配筋信息**，' +
      '本期不给混凝土构件的塑性铰容量（也不会用 fc 凑一个数）。' +
      '钢构件请把材料种类设为 steel 并显式指定牌号。'
    )
  }
  return (
    `${label} 的材料 ${described} 种类是 ${describeValue(material.kind)}，不是钢：` +
    '塑性铰容量 M_pl = Wpl·fy 只适用于钢构件；复合截面没有单一 fy 与塑性模量，' +
    '也给不出。本期只为材料种类是 steel 的梁 / 柱提案。'
  )
}

function missingGradeNote(label: string, material: StructMaterial): string {
  const idText = typeof material.id === 'string' ? JSON.stringify(material.id) : '<无 id>'
  return (
    `${label} 的材料 ${describeMaterial(material)} 没有显式钢牌号：` +
    '牌号是规范体系里的身份（同一个 E 在 GB 是 Q355、在 ASTM 是 A992），' +
    '**不从材料名解析**——改个名字不该改变承载力。' +
    `请用 options.gradeByMaterial[${idText}] 显式指定（如 'Q355'），` +
    '或等规范标注层提供 材料 → 标准 + 版本 + 牌号 的关联。'
  )
}

/* ─────────────────────────── 文档读取 ─────────────────────────── */

/** 读 `doc.members`；不是数组时记 `problems` 并返回 undefined。 */
function readMembers(
  doc: ProjectDocumentV8,
  problems: string[],
): readonly DocumentMemberV8[] | undefined {
  const members: unknown = doc.members
  if (!Array.isArray(members)) {
    problems.push(
      `文档的 members=${describeValue(members)} 不是数组：没有构件可提案。` +
        '请修正文档结构（members 必须是构件对象数组）。',
    )
    return undefined
  }
  // 断言说明：`Array.isArray` 只证明"是数组"，元素形状在循环里逐项用
  // `isRecord` 做运行时守卫（畸形文档是合法输入，不能在这里抛）。
  return members as readonly DocumentMemberV8[]
}

/**
 * 读牌号映射；畸形项记 `problems`，合法项保留。
 *
 * 牌号**来源**是显式映射（不从 `material.name` 解析，理由见文件头），但**解析
 * 口径**与 `strength-checks.ts` 共用 `strengths.ts#normalizeSteelGrade`：认得的
 * 写法（大小写 / 空格 / A–E 质量等级后缀）先归一成基牌号，认不得的原样保留，
 * 让下游 `capacity.ts` 的规范表给出"不在表里 + 可用牌号"的可操作原因。
 */
function readGradeMap(
  raw: unknown,
  problems: string[],
): ReadonlyMap<string, string> {
  const map = new Map<string, string>()
  if (raw === undefined) return map
  if (!isRecord(raw)) {
    problems.push(
      `options.gradeByMaterial=${describeValue(raw)} 不是对象：` +
        '它必须是 { 材料 id: 牌号 }（如 { "2": "Q355" }）。' +
        '没有牌号就给不出 M_pl，一条提案都不会产生。',
    )
    return map
  }
  for (const [key, value] of Object.entries(raw)) {
    // 兼容两种键：v8 材料 id（'mat-2'）与旧测试/调用方的数字键（2）。
    // 数字键归一成 'mat-N'，与 v8Fixture / 文档里的材料 id 对得上。
    const rawId = key.trim()
    const id = /^\d+$/.test(rawId) ? `mat-${rawId}` : rawId
    if (!/^(mat-[A-Za-z0-9._-]+|\d+)$/.test(rawId)) {
      problems.push(
        `options.gradeByMaterial 的键 ${JSON.stringify(key)} 不是材料 id：` +
          "键必须是 materials[].id（v8 形如 'mat-2'，也接受旧式数字键 2）。",
      )
      continue
    }
    if (typeof value !== 'string' || value.trim() === '') {
      problems.push(
        `options.gradeByMaterial[${JSON.stringify(id)}]=${describeValue(value)} 不是非空牌号字符串：` +
          "请写成 'Q355' / 'Q235B' 这类规范牌号。",
      )
      continue
    }
    // 识别得了就归一（`q355b` → `Q355`）；识别不了保留原文，交下游报"不在表里"。
    map.set(id, normalizeSteelGrade(value) ?? value.trim())
  }
  return map
}

/** 在定义表里按 id 找实体；表不是数组时返回 undefined（由调用方的 notes 说明）。 */
function findById<T>(definitions: readonly T[] | undefined, id: unknown): T | undefined {
  if (!Array.isArray(definitions)) return undefined
  if (typeof id !== 'string' && typeof id !== 'number') return undefined
  for (const definition of definitions) {
    // 断言说明：命中条件是 `isRecord` 且 id 相等；数组的静态元素类型是 T，
    // 因此返回 `definition` 是安全的（T 只被用于按 id 取定义，字段不做静态承诺）。
    if (isRecord(definition) && definition['id'] === id) return definition as T
  }
  return undefined
}

function memberNameOf(member: DocumentMemberV8): string {
  const name = member.name
  return typeof name === 'string' ? name : ''
}

function sectionNameOf(section: FrameSection): string {
  const name = section.name
  return typeof name === 'string' ? name : ''
}

/** 两端都释放 ry + rz 的框架（只受轴力构件）；写法畸形时返回 false。 */
function isAxialOnlyFrame(member: Readonly<Record<string, unknown>>): boolean {
  const releases = member['releases']
  if (!isRecord(releases)) return false
  for (const end of ['i', 'j'] as const) {
    const dofs = releases[end]
    if (!Array.isArray(dofs)) return false
    if (!dofs.includes('ry') || !dofs.includes('rz')) return false
  }
  return true
}

function memberLabel(member: Readonly<Record<string, unknown>>, memberId: number): string {
  const name = member['name']
  const kind = member['kind']
  return typeof name === 'string' && name.trim() !== ''
    ? `构件 ${memberId}（${name}）`
    : `构件 ${memberId}（${typeof kind === 'string' ? kind : '未知种类'}）`
}

function describeMaterial(material: StructMaterial): string {
  const name = typeof material.name === 'string' ? material.name : '<无名>'
  const id = typeof material.id === 'string' ? JSON.stringify(material.id) : '<无 id>'
  return `${name}（id ${id}）`
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function integerOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}


function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function describeValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  if (value === undefined) return 'undefined'
  return `<${typeof value}>`
}
