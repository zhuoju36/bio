/**
 * ADR-0098 §四.1：SAP 式导荷网格导梁（U2F）文档转换规划（纯函数，属于文档纯变换层）。
 *
 * 仅把「导到框架（`transfer.target === 'frames'`）」「已显式 `transfer.method === 'u2f'`」
 * 或「只导荷面（`surface.behavior === 'none'`）上省略 `transfer` 的面荷载」转换为
 * `{ ...transfer, target: 'frames', method: 'u2f' }`，并把不再承担 `target === 'shell'`
 * 荷载的目标面写为 `surface.behavior: 'none'`（只导荷，剥离虚面假壳刚度）。
 *
 * 本模块只做规划、不写库，绝不修改传入 `doc` 的任何嵌套对象；任何结构性错误整批拒绝
 * （`ok: false` 且不返回 `document`），宁可不转也不做部分转换。
 */

import type {
  DocumentMemberV8,
  LoadPatternV7,
  ProjectDocumentV8,
  SurfaceLoad,
  SurfaceLoadTransfer,
} from './document.ts'

export interface U2fConvertOptions {
  /** 只转换这些荷载样式；缺省处理全部样式。 */
  readonly patternNames?: readonly string[]
  /** 只转换面截面名在此列表中的面（按 `surfaceSections` 的 `name` 匹配）；缺省或空数组不过滤。 */
  readonly sectionNames?: readonly string[]
  /**
   * 超薄导荷虚面阈值（m），缺省不启用。
   * 启用（如 `5e-4` = 0.5 mm）时，面截面厚度 `<=` 该值的面视为 SAP 极薄导荷虚面
   * （典型 `0.0001 mm` = `1e-7 m` 假壳，参与刚度只有近零壳刚度）：
   *  - 这些面上的所有面荷载（含 `target:'shell'` 或省略 `transfer` 的 `Uniform (Shell)`）一并转为 U2F；
   *  - 未挂荷载的超薄虚面也一并设为 `behavior: 'none'`（结果计入 `summary.thinExtraFaceIds`）；
   *  - 若被过滤条件排除的其它样式里仍有未转换的到壳荷载（显式或缺省 `target:'shell'`），
   *    为不改变该荷载默认语义仍保留壳刚度。
   */
  readonly thinVirtualThicknessMaxM?: number
}

export interface U2fConvertSummary {
  /** 选中的 U2F 目标面荷载总条数（含已是 u2f 的）。 */
  readonly targetLoadCount: number
  /** 涉及的不重复面构件数。 */
  readonly targetFaceCount: number
  /** 原本 `transfer.method` 已是 `'u2f'` 的荷载条数。 */
  readonly alreadyU2fLoadCount: number
  /** 本次新把 `transfer.method` 写成 `'u2f'` 的荷载条数。 */
  readonly newlyMethodSetCount: number
  /** 本次把 `surface.behavior` 新写为 `'none'` 的面数（原本已是 `'none'` 的不计入）。 */
  readonly setLoadOnlyFaceCount: number
  /** 原本就已是 `'none'` 的目标面数。 */
  readonly alreadyLoadOnlyFaceCount: number
  /** 因同面另有 `target: 'shell'` 荷载而保留壳刚度的面 id（升序）。 */
  readonly keptShellFaceIds: readonly number[]
  /** 启用 `thinVirtualThicknessMaxM` 时，额外因超薄虚面判据而设为只导荷（不在 targetFaceCount 内）的面 id（升序）。 */
  readonly thinExtraFaceIds?: readonly number[]
}

export interface U2fConvertWarning {
  readonly code: string
  readonly message: string
  readonly faceIds: readonly number[]
}

export interface U2fConvertPlan {
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly summary: U2fConvertSummary
  readonly warnings: readonly U2fConvertWarning[]
  /** `ok === true` 时必有（转换后的新文档）；`ok === false` 时省略。 */
  readonly document?: ProjectDocumentV8
}

/**
 * 目标 `transfer` 的结构化类型（`method: 'u2f'` 与 `target: 'frames'` 固定）。
 *
 * 通过局部具名接口赋给 `SurfaceLoad.transfer`，避免字面量直接展开时的多余属性检查。
 */
interface U2fTransferShape {
  readonly target: 'frames'
  readonly distribution?: NonNullable<SurfaceLoadTransfer['distribution']>
  readonly method: 'u2f'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function emptySummary(): U2fConvertSummary {
  return {
    targetLoadCount: 0,
    targetFaceCount: 0,
    alreadyU2fLoadCount: 0,
    newlyMethodSetCount: 0,
    setLoadOnlyFaceCount: 0,
    alreadyLoadOnlyFaceCount: 0,
    keptShellFaceIds: [],
  }
}

function rejectPlan(errors: readonly string[], warnings: readonly U2fConvertWarning[]): U2fConvertPlan {
  return { ok: false, errors, summary: emptySummary(), warnings }
}

/** 以运行时守卫读取 `transfer.target`，不依赖 `.d.ts` 字段早晚，也不因畸形 `transfer` 抛异常。 */
function readTransferTarget(transfer: unknown): string | undefined {
  if (!isRecord(transfer)) return undefined
  const target = transfer['target']
  return typeof target === 'string' ? target : undefined
}

/** 以运行时守卫读取 `transfer.method`（对畸形输入不假设对象形状）。 */
function readTransferMethod(transfer: unknown): string | undefined {
  if (!isRecord(transfer)) return undefined
  const method = transfer['method']
  return typeof method === 'string' ? method : undefined
}

/**
 * 构造目标 U2F `transfer`：保留原有字段与 `distribution`，覆盖 `target: 'frames'`、`method: 'u2f'`。
 * 对象展开只复制原对象上真实存在的自有可枚举键——原 `transfer` 没有 `distribution`（或原 `transfer`
 * 为 `undefined`）时，结果绝不会多出 `distribution: undefined`（满足 `exactOptionalPropertyTypes`）。
 */
function buildU2fTransfer(original: SurfaceLoadTransfer | undefined): U2fTransferShape {
  const source: SurfaceLoadTransfer = original ?? { target: 'frames' }
  const { distribution, ...rest } = source
  if (distribution === undefined) {
    return {
      ...rest,
      target: 'frames',
      method: 'u2f',
    }
  }
  return {
    ...rest,
    target: 'frames',
    distribution,
    method: 'u2f',
  }
}

export function planU2fConversion(doc: ProjectDocumentV8, options?: U2fConvertOptions): U2fConvertPlan {
  // 1. 入参基本形态校验（任何畸形输入都不抛原生异常）
  const rawDoc: unknown = doc
  if (!isRecord(rawDoc)) {
    return rejectPlan(['doc 必须是结构项目文档对象'], [])
  }
  const errors: string[] = []
  if (!Array.isArray(doc.patterns)) errors.push('doc.patterns 必须是数组')
  if (!Array.isArray(doc.members)) errors.push('doc.members 必须是数组')
  if (!Array.isArray(doc.surfaceSections)) errors.push('doc.surfaceSections 必须是数组')
  if (errors.length > 0) return rejectPlan(errors, [])

  for (let i = 0; i < doc.patterns.length; i++) {
    const pattern: unknown = doc.patterns[i]
    if (!isRecord(pattern) || !Array.isArray(pattern.loads) || typeof pattern.name !== 'string') {
      errors.push(`doc.patterns[${i}] 结构非法（必须是含字符串 name 与 loads 数组的荷载样式）`)
    }
  }
  if (errors.length > 0) return rejectPlan(errors, [])

  if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
    return rejectPlan(['options 必须是对象'], [])
  }
  if (options?.patternNames !== undefined) {
    if (!Array.isArray(options.patternNames) || !options.patternNames.every((name) => typeof name === 'string')) {
      errors.push('options.patternNames 必须是字符串数组')
    }
  }
  if (options?.sectionNames !== undefined) {
    if (!Array.isArray(options.sectionNames) || !options.sectionNames.every((name) => typeof name === 'string')) {
      errors.push('options.sectionNames 必须是字符串数组')
    }
  }
  if (options?.thinVirtualThicknessMaxM !== undefined) {
    if (
      typeof options.thinVirtualThicknessMaxM !== 'number' ||
      !Number.isFinite(options.thinVirtualThicknessMaxM) ||
      options.thinVirtualThicknessMaxM <= 0
    ) {
      errors.push('options.thinVirtualThicknessMaxM 必须是正的有限数值（单位 m）')
    }
  }
  if (errors.length > 0) return rejectPlan(errors, [])

  const existingPatternNames = new Set<string>()
  for (const pattern of doc.patterns) existingPatternNames.add(pattern.name)
  if (options?.patternNames !== undefined) {
    const reportedMissing = new Set<string>()
    for (const name of options.patternNames) {
      if (!existingPatternNames.has(name) && !reportedMissing.has(name)) {
        reportedMissing.add(name)
        errors.push(`options.patternNames 指定的荷载样式不存在：${name}`)
      }
    }
  }
  if (errors.length > 0) return rejectPlan(errors, [])

  // 索引原构件与面截面（只读查询，从不写回）
  const memberById = new Map<number, DocumentMemberV8>()
  for (const member of doc.members) {
    if (typeof member !== 'object' || member === null || typeof member.id !== 'number') continue
    if (!memberById.has(member.id)) memberById.set(member.id, member)
  }

  const sectionNameById = new Map<string, string>()
  const sectionThicknessById = new Map<string, number>()
  const surfaceSectionNames = new Set<string>()
  for (const section of doc.surfaceSections) {
    if (typeof section !== 'object' || section === null) continue
    if (typeof section.id !== 'string' || typeof section.name !== 'string') continue
    if (!sectionNameById.has(section.id)) sectionNameById.set(section.id, section.name)
    if (typeof section.thickness === 'number' && Number.isFinite(section.thickness)) {
      if (!sectionThicknessById.has(section.id)) sectionThicknessById.set(section.id, section.thickness)
    }
    surfaceSectionNames.add(section.name)
  }

  const warnings: U2fConvertWarning[] = []
  const sectionNames = options?.sectionNames
  // 注意：仅当 sectionNames 给了且非空数组时才启用过滤；空数组视为不过滤。
  // 若列表里全是不存在的名字，仍保持「激活过滤但匹配不到面」，绝不退化成转换全部。
  const sectionFilterActive = sectionNames !== undefined && sectionNames.length > 0
  const sectionNameFilter = new Set<string>(sectionFilterActive ? sectionNames : [])
  if (sectionNames !== undefined) {
    const unmatchedSectionNames: string[] = []
    const seenUnmatched = new Set<string>()
    for (const name of sectionNames) {
      if (!surfaceSectionNames.has(name) && !seenUnmatched.has(name)) {
        seenUnmatched.add(name)
        unmatchedSectionNames.push(name)
      }
    }
    if (unmatchedSectionNames.length > 0) {
      warnings.push({
        code: 'u2f-section-name-unmatched',
        message: `以下面截面名在 doc.surfaceSections 中未匹配到，已忽略：${unmatchedSectionNames.join('、')}`,
        faceIds: [],
      })
    }
  }

  const patternNames = options?.patternNames
  const patternNameFilter = patternNames === undefined ? undefined : new Set<string>(patternNames)
  const thinMaxM = options?.thinVirtualThicknessMaxM
  const thinEnabled = thinMaxM !== undefined
  const passesSectionFilter = (member: DocumentMemberV8 | undefined): boolean => {
    if (!sectionFilterActive) return true
    const sectionName =
      member !== undefined && typeof member.sectionId === 'string'
        ? sectionNameById.get(member.sectionId)
        : undefined
    return sectionName !== undefined && sectionNameFilter.has(sectionName)
  }
  const isThinVirtualMember = (member: DocumentMemberV8 | undefined): boolean => {
    if (!thinEnabled || member === undefined || member.kind !== 'surface') return false
    if (!passesSectionFilter(member)) return false
    const thickness = member.sectionId !== undefined ? sectionThicknessById.get(member.sectionId) : undefined
    return thickness !== undefined && thickness <= (thinMaxM as number)
  }

  // 2. 按样式与荷载顺序挑选目标 U2F 荷载（基于原始构件 behavior 判定缺省 transfer 语义）
  let targetLoadCount = 0
  let alreadyU2fLoadCount = 0
  let newlyMethodSetCount = 0
  const targetFaceIds = new Set<number>()
  /** patternIndex -> (loadIndex -> 替换后的新荷载对象)；未选中的荷载不进入此表，保持原引用。 */
  const replacements = new Map<number, Map<number, SurfaceLoad>>()

  for (let patternIndex = 0; patternIndex < doc.patterns.length; patternIndex++) {
    const pattern = doc.patterns[patternIndex]
    if (pattern === undefined) continue
    if (patternNameFilter !== undefined && !patternNameFilter.has(pattern.name)) continue

    const loads = pattern.loads
    for (let loadIndex = 0; loadIndex < loads.length; loadIndex++) {
      const l = loads[loadIndex]
      if (typeof l !== 'object' || l === null) continue
      if (l.kind !== 'surface') continue

      const transfer: unknown = l.transfer
      const method = readTransferMethod(transfer)
      const target = readTransferTarget(transfer)
      const memberId = typeof l.member === 'number' ? l.member : undefined
      const member = memberId === undefined ? undefined : memberById.get(memberId)

      // sectionNames 过滤：取面构件 sectionId 对应 surfaceSections 的 name，不在列表中则跳过
      if (!passesSectionFilter(member)) continue

      let selected = false
      let alreadyU2f = false
      if (method === 'u2f') {
        selected = true
        alreadyU2f = true
      } else if (isThinVirtualMember(member)) {
        // 超薄导荷虚面：其上的面荷载一律转为 U2F（`target:'shell'` / 省略 `transfer` 的
        // Uniform (Shell) 在 SAP 极薄导荷虚面上同样是面收集荷载，不能压在近零刚度壳上）。
        selected = true
      } else if (target === 'frames') {
        selected = true
      } else if (l.transfer === undefined) {
        // 未显式写 transfer：仅当原面 behavior 已是 'none' 时视为默认导框架荷载
        if (member !== undefined && member.kind === 'surface' && member.surface?.behavior === 'none') {
          selected = true
        }
      }
      if (!selected) continue

      // 3. 选中荷载必须锚在真实存在的 surface 构件上；否则记入 errors，整批拒绝
      if (member === undefined) {
        errors.push(`荷载样式 "${pattern.name}" 中的面荷载引用了不存在的构件：member=${String(l.member)}`)
        continue
      }
      if (member.kind !== 'surface') {
        errors.push(`荷载样式 "${pattern.name}" 中的面荷载锚定的构件 member=${String(member.id)} 不是面构件（kind=${String(member.kind)}）`)
        continue
      }

      targetLoadCount++
      if (alreadyU2f) alreadyU2fLoadCount++
      else newlyMethodSetCount++
      targetFaceIds.add(member.id)

      const needsTransferWrite = transfer === undefined || target !== 'frames' || method !== 'u2f'
      const nextLoad: SurfaceLoad = needsTransferWrite
        ? { ...l, transfer: buildU2fTransfer(l.transfer) }
        : l

      let patternReplacements = replacements.get(patternIndex)
      if (patternReplacements === undefined) {
        patternReplacements = new Map<number, SurfaceLoad>()
        replacements.set(patternIndex, patternReplacements)
      }
      patternReplacements.set(loadIndex, nextLoad)
    }
  }

  if (errors.length > 0) return rejectPlan(errors, warnings)

  // 生成新的 patterns 数组：未改的样式复用原引用，改过的样式给新对象与新 loads 数组
  const newPatterns: LoadPatternV7[] = doc.patterns.map((pattern, patternIndex): LoadPatternV7 => {
    const patternReplacements = replacements.get(patternIndex)
    if (patternReplacements === undefined || patternReplacements.size === 0) return pattern
    const loads = pattern.loads.map((originalLoad, loadIndex) => patternReplacements.get(loadIndex) ?? originalLoad)
    return { ...pattern, loads }
  })

  // 4. 面 behavior 处理：遍历全部样式（含未选中样式）的转换后荷载，看是否仍有 target === 'shell'
  const shellConflictFaceIds = new Set<number>()
  for (const pattern of newPatterns) {
    if (typeof pattern !== 'object' || pattern === null) continue
    for (const l of pattern.loads) {
      if (typeof l !== 'object' || l === null || l.kind !== 'surface') continue
      if (!targetFaceIds.has(l.member)) continue
      if (readTransferTarget(l.transfer) === 'shell') {
        shellConflictFaceIds.add(l.member)
      } else if (l.transfer === undefined) {
        // ADR-0077 缺省语义：非只导荷面（原始 behavior !== 'none'）上省略 transfer 的面荷载
        // 默认就是 target='shell'！必须同样视为壳荷载冲突保留壳刚度；否则把面改成 behavior='none'
        // 会让这条省略 transfer 的荷载默认目标静默变成 frames，改变原有传力路径。
        const original = memberById.get(l.member)
        const originalBehavior =
          original !== undefined && original.kind === 'surface'
            ? original.surface?.behavior
            : undefined
        if (originalBehavior !== 'none') shellConflictFaceIds.add(l.member)
      }
    }
  }

  const keptShellFaceIds = [...shellConflictFaceIds].sort((a, b) => a - b)
  let setLoadOnlyFaceCount = 0
  let alreadyLoadOnlyFaceCount = 0

  const newMembers: DocumentMemberV8[] = doc.members.map((member): DocumentMemberV8 => {
    if (typeof member !== 'object' || member === null) return member
    if (!targetFaceIds.has(member.id)) return member
    if (shellConflictFaceIds.has(member.id)) return member
    if (member.surface?.behavior === 'none') {
      alreadyLoadOnlyFaceCount++
      return member
    }
    setLoadOnlyFaceCount++
    return {
      ...member,
      surface: {
        ...(member.surface ?? {}),
        behavior: 'none',
      },
    }
  })

  // 4b. 未挂选中荷载、但属于超薄导荷虚面的构件：也不派生近零刚度假壳。
  // 若存在未转换的显式/缺省到壳荷载则保留不动，绝不改变原荷载默认语义。
  const thinExtraFaceIds: number[] = []
  if (thinEnabled) {
    const hasRemainingShellDefaultLoad = new Set<number>()
    for (const pattern of newPatterns) {
      for (const l of pattern.loads) {
        if (typeof l !== 'object' || l === null || l.kind !== 'surface') continue
        if (readTransferTarget(l.transfer) === 'shell') {
          hasRemainingShellDefaultLoad.add(l.member)
        } else if (l.transfer === undefined) {
          const orig = memberById.get(l.member)
          const origBehavior =
            orig !== undefined && orig.kind === 'surface' ? orig.surface?.behavior : undefined
          if (origBehavior !== 'none') hasRemainingShellDefaultLoad.add(l.member)
        }
      }
    }
    for (const member of doc.members) {
      if (!isThinVirtualMember(member)) continue
      if (targetFaceIds.has(member.id)) continue
      if (hasRemainingShellDefaultLoad.has(member.id)) continue
      thinExtraFaceIds.push(member.id)
    }
    thinExtraFaceIds.sort((a, b) => a - b)
  }
  const thinExtraSet = new Set(thinExtraFaceIds)
  if (thinExtraFaceIds.length > 0) {
    warnings.push({
      code: 'u2f-thin-virtual-surfaces',
      message:
        `检测到 ${thinExtraFaceIds.length} 个未挂 U2F 目标荷载、但截面厚度 ≤ ${String(thinMaxM)} m 的超薄导荷虚面，已设为只导荷（surface.behavior='none'）` +
        '以免近零刚度壳进入刚度矩阵造成机构位移。',
      faceIds: thinExtraFaceIds,
    })
  }

  const newMembersWithThin: DocumentMemberV8[] = newMembers.map((member) => {
    if (thinExtraSet.has(member.id) && member.surface?.behavior !== 'none') {
      return {
        ...member,
        surface: {
          ...(member.surface ?? {}),
          behavior: 'none',
        },
      }
    }
    return member
  })

  if (keptShellFaceIds.length > 0) {
    warnings.push({
      code: 'u2f-face-keeps-shell-behavior',
      message: `面 ${keptShellFaceIds.join(', ')} 同面还挂有 target='shell' 的荷载，保留壳刚度（不改 surface.behavior）；这些面上的 U2F 荷载仍按节点等效施加`,
      faceIds: keptShellFaceIds,
    })
  }
  if (targetLoadCount === 0) {
    warnings.push({
      code: 'u2f-no-target-loads',
      message: '未选中任何可转换为 U2F 的目标面荷载，本次为空转换，文档内容与输入保持一致',
      faceIds: [],
    })
  }

  const summary: U2fConvertSummary = {
    targetLoadCount,
    targetFaceCount: targetFaceIds.size,
    alreadyU2fLoadCount,
    newlyMethodSetCount,
    setLoadOnlyFaceCount,
    alreadyLoadOnlyFaceCount,
    keptShellFaceIds,
    ...(thinEnabled ? { thinExtraFaceIds } : {}),
  }

  return {
    ok: true,
    errors: [],
    summary,
    warnings,
    document: {
      ...doc,
      members: newMembersWithThin,
      patterns: newPatterns,
    },
  }
}
