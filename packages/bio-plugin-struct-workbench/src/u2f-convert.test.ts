/**
 * `planU2fConversion` 纯函数契约测试（ADR-0098 §四.1）。
 *
 * 运行：`node --test packages/bio-plugin-struct-workbench/src/u2f-convert.test.ts`
 * 测试只通过 `./u2f-convert.ts` 加载被测实现；类型导入在 Node 24 擦除后零运行时依赖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DocumentMemberV8, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import { planU2fConversion } from './u2f-convert.ts'
import type { U2fConvertPlan, U2fConvertSummary } from './u2f-convert.ts'

// ---------------------------------------------------------------------------
// 测试夹具与只读视图（不用 as any；用本地只读结构视图读取字段，避免依赖具体包重编译时序）
// ---------------------------------------------------------------------------

type FixtureLoad = Readonly<Record<string, unknown>>

interface FixtureMember {
  readonly id: number
  readonly kind: 'frame' | 'surface' | 'solid' | 'link' | 'cable'
  readonly joints?: readonly number[]
  readonly sectionId?: string
  readonly surface?: { readonly behavior?: string }
}

interface FixturePattern {
  readonly id: number
  readonly name: string
  readonly kind?: string
  readonly loads: readonly FixtureLoad[]
}

interface FixtureSection {
  readonly id: string
  readonly name: string
  readonly family: 'surface'
  readonly kind: 'uniform'
  readonly parts: readonly never[]
  readonly thickness: number
}

function surfaceMember(id: number, behavior: string, sectionId = 'sec-a'): FixtureMember {
  return {
    id,
    kind: 'surface',
    joints: [id, id + 100, id + 200, id + 300],
    sectionId,
    surface: { behavior },
  }
}

function pattern(id: number, name: string, loads: readonly FixtureLoad[]): FixturePattern {
  return { id, name, kind: 'dead', loads }
}

function surfaceLoad(
  member: number,
  transfer?: Readonly<Record<string, unknown>>,
  q = 5,
): FixtureLoad {
  return {
    kind: 'surface',
    member,
    direction: 'gravity',
    q,
    ...(transfer === undefined ? {} : { transfer }),
  }
}

/**
 * 构造最小文档夹具：`planU2fConversion` 只读取 `patterns` / `members` / `surfaceSections`，
 * 其余顶层字段给出惰性占位值；单次 `as unknown as ProjectDocumentV8` 避免为无关契约字段搭样板。
 */
function makeDoc(input: {
  readonly members?: readonly FixtureMember[]
  readonly patterns?: readonly FixturePattern[]
  readonly surfaceSections?: readonly FixtureSection[]
} = {}): ProjectDocumentV8 {
  const surfaceSections: readonly FixtureSection[] = input.surfaceSections ?? [
    { id: 'sec-a', name: 'A-WM1', family: 'surface', kind: 'uniform', parts: [], thickness: 0.0001 },
    { id: 'sec-b', name: 'A-Roof1', family: 'surface', kind: 'uniform', parts: [], thickness: 0.0001 },
  ]
  return {
    formatVersion: 8,
    guid: 'u2f-convert-test-guid',
    name: 'u2f-convert-test',
    units: 'SI',
    conventions: 'test',
    specializations: [],
    codes: [],
    nextId: 1000,
    nextJointId: 5000,
    joints: [],
    members: input.members ?? [
      surfaceMember(1, 'shell', 'sec-a'),
      surfaceMember(2, 'shell', 'sec-b'),
    ],
    frameSections: [],
    surfaceSections,
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: input.patterns ?? [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {},
  } as unknown as ProjectDocumentV8
}

/** 把任意畸形值当作 `doc` 传入被测函数，验证不抛异常而是返回 `ok:false`。 */
function asMalformedDoc(value: unknown): ProjectDocumentV8 {
  return value as ProjectDocumentV8
}

interface TransferView {
  readonly target?: string
  readonly distribution?: string
  readonly method?: string
}

interface LoadView {
  readonly kind?: string
  readonly member?: number
  readonly direction?: string
  readonly q?: number
  readonly transfer?: TransferView
}

function getPattern(doc: ProjectDocumentV8 | undefined, name: string) {
  assert.ok(doc !== undefined, 'ok:true 时 plan.document 必须存在')
  const found = doc.patterns.find((p) => p.name === name)
  assert.ok(found !== undefined, `样式 ${name} 必须存在`)
  return found
}

function getLoad(doc: ProjectDocumentV8 | undefined, patternName: string, index: number): LoadView {
  const load = getPattern(doc, patternName).loads[index]
  assert.ok(load !== undefined, `${patternName}.loads[${index}] 必须存在`)
  return load as LoadView
}

function getTransfer(doc: ProjectDocumentV8 | undefined, patternName: string, index: number): TransferView {
  const transfer = getLoad(doc, patternName, index).transfer
  assert.ok(transfer !== undefined, `${patternName}.loads[${index}].transfer 必须存在`)
  return transfer
}

function getMember(doc: ProjectDocumentV8 | undefined, id: number): DocumentMemberV8 {
  assert.ok(doc !== undefined, 'ok:true 时 plan.document 必须存在')
  const member = doc.members.find((m) => m.id === id)
  assert.ok(member !== undefined, `构件 ${id} 必须存在`)
  return member
}

function getBehavior(doc: ProjectDocumentV8 | undefined, id: number): string | undefined {
  return getMember(doc, id).surface?.behavior
}

function assertSummaryIdentity(summary: U2fConvertSummary): void {
  assert.equal(
    summary.setLoadOnlyFaceCount + summary.alreadyLoadOnlyFaceCount + summary.keptShellFaceIds.length,
    summary.targetFaceCount,
    'setLoadOnlyFaceCount + alreadyLoadOnlyFaceCount + keptShellFaceIds.length 必须等于 targetFaceCount',
  )
}

function deepFreeze(value: unknown): void {
  if (typeof value === 'object' && value !== null) {
    for (const key of Reflect.ownKeys(value)) {
      deepFreeze((value as Record<PropertyKey, unknown>)[key])
    }
    Object.freeze(value)
  }
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

test('基本转换：target=frames 与 none 面缺省 transfer 写 method=u2f，保留 distribution 并设 behavior=none', () => {
  const doc = makeDoc({
    members: [
      surfaceMember(1, 'shell', 'sec-a'),
      surfaceMember(2, 'none', 'sec-b'),
      surfaceMember(3, 'shell', 'sec-a'),
      surfaceMember(4, 'shell', 'sec-b'),
    ],
    patterns: [
      pattern(1, 'Dead', [
        surfaceLoad(1, { target: 'frames', distribution: 'two-way' }, 5),
        surfaceLoad(1, { target: 'frames' }, 2),
        surfaceLoad(2, undefined, 3),
        surfaceLoad(3, { target: 'shell' }, 4),
        surfaceLoad(3, { target: 'joints' }, 1),
        surfaceLoad(4, undefined, 1),
        { kind: 'nodal', joint: 9, components: { fx: 10 } },
        surfaceLoad(1, { target: 'frames', distribution: 'one-way' }, 7),
      ]),
    ],
  })
  const originalLoadCases = doc.loadCases

  const plan = planU2fConversion(doc)

  assert.equal(plan.ok, true)
  assert.deepEqual(plan.errors, [])
  assert.deepEqual(plan.summary, {
    targetLoadCount: 4,
    targetFaceCount: 2,
    alreadyU2fLoadCount: 0,
    newlyMethodSetCount: 4,
    setLoadOnlyFaceCount: 1,
    alreadyLoadOnlyFaceCount: 1,
    keptShellFaceIds: [],
  })
  assertSummaryIdentity(plan.summary)

  assert.deepEqual(getTransfer(plan.document, 'Dead', 0), {
    target: 'frames',
    method: 'u2f',
    distribution: 'two-way',
  })
  // 原 transfer 无 distribution：不强塞 distribution: undefined
  const t1 = getTransfer(plan.document, 'Dead', 1)
  assert.deepEqual(t1, { target: 'frames', method: 'u2f' })
  assert.equal('distribution' in t1, false)
  // 原 transfer 缺省：补写 { target: 'frames', method: 'u2f' }，其余荷载字段保留
  assert.deepEqual(getTransfer(plan.document, 'Dead', 2), { target: 'frames', method: 'u2f' })
  assert.deepEqual(getLoad(plan.document, 'Dead', 2), {
    kind: 'surface',
    member: 2,
    direction: 'gravity',
    q: 3,
    transfer: { target: 'frames', method: 'u2f' },
  })
  assert.deepEqual(getTransfer(plan.document, 'Dead', 7), {
    target: 'frames',
    method: 'u2f',
    distribution: 'one-way',
  })

  // 未选中的 shell / joints / shell 面缺省 transfer / 非面荷载全部原样保留
  assert.deepEqual(getTransfer(plan.document, 'Dead', 3), { target: 'shell' })
  assert.deepEqual(getTransfer(plan.document, 'Dead', 4), { target: 'joints' })
  assert.deepEqual(getLoad(plan.document, 'Dead', 5), surfaceLoad(4, undefined, 1))
  assert.deepEqual(getLoad(plan.document, 'Dead', 6), { kind: 'nodal', joint: 9, components: { fx: 10 } })

  assert.equal(getBehavior(plan.document, 1), 'none')
  assert.equal(getBehavior(plan.document, 2), 'none')
  assert.equal(getBehavior(plan.document, 3), 'shell')
  assert.equal(getBehavior(plan.document, 4), 'shell')
  assert.equal(getMember(plan.document, 3), getMember(doc, 3))

  // 顶层其它字段与 id 水位线原样保留
  assert.notEqual(plan.document, doc)
  assert.notEqual(plan.document?.members, doc.members)
  assert.notEqual(plan.document?.patterns, doc.patterns)
  assert.equal(plan.document?.nextId, doc.nextId)
  assert.equal(plan.document?.guid, doc.guid)
  assert.equal(plan.document?.loadCases, originalLoadCases)
})

test('已是 method=u2f 的荷载计入 alreadyU2fLoadCount 不重复改，重复转换幂等', () => {
  const doc = makeDoc({
    patterns: [
      pattern(1, 'Dead', [
        surfaceLoad(1, { target: 'frames', method: 'u2f', distribution: 'one-way' }, 5),
        surfaceLoad(1, { target: 'frames' }, 2),
        surfaceLoad(2, { target: 'frames', method: 'u2f' }, 3),
      ]),
    ],
  })

  const first = planU2fConversion(doc)
  assert.equal(first.ok, true)
  assert.deepEqual(first.summary, {
    targetLoadCount: 3,
    targetFaceCount: 2,
    alreadyU2fLoadCount: 2,
    newlyMethodSetCount: 1,
    setLoadOnlyFaceCount: 2,
    alreadyLoadOnlyFaceCount: 0,
    keptShellFaceIds: [],
  })
  assertSummaryIdentity(first.summary)
  assert.deepEqual(getTransfer(first.document, 'Dead', 0), {
    target: 'frames',
    method: 'u2f',
    distribution: 'one-way',
  })

  const second = planU2fConversion(first.document as ProjectDocumentV8)
  assert.equal(second.ok, true)
  assert.deepEqual(second.summary, {
    targetLoadCount: 3,
    targetFaceCount: 2,
    alreadyU2fLoadCount: 3,
    newlyMethodSetCount: 0,
    setLoadOnlyFaceCount: 0,
    alreadyLoadOnlyFaceCount: 2,
    keptShellFaceIds: [],
  })
  assert.equal(JSON.stringify(second.document), JSON.stringify(first.document))
})

test('同面另有 target=shell 荷载（含其它未选样式）时保留壳刚度、keptShellFaceIds 升序并给汇总 warning', () => {
  const doc = makeDoc({
    members: [
      surfaceMember(10, 'shell'),
      surfaceMember(2, 'shell'),
      surfaceMember(3, 'plate'),
    ],
    patterns: [
      pattern(1, 'Dead', [
        surfaceLoad(10, { target: 'frames' }),
        surfaceLoad(2, { target: 'frames' }),
        surfaceLoad(10, { target: 'shell' }, 9),
        surfaceLoad(3, { target: 'frames' }),
      ]),
      pattern(2, 'Wind', [
        surfaceLoad(2, { target: 'shell' }, 20),
      ]),
    ],
  })
  const face10SurfaceRef = getMember(doc, 10).surface

  const plan = planU2fConversion(doc, { patternNames: ['Dead'] })

  assert.equal(plan.ok, true)
  assert.equal(plan.summary.targetLoadCount, 3)
  assert.equal(plan.summary.targetFaceCount, 3)
  assert.deepEqual(plan.summary.keptShellFaceIds, [2, 10])
  assert.equal(plan.summary.setLoadOnlyFaceCount, 1)
  assert.equal(plan.summary.alreadyLoadOnlyFaceCount, 0)
  assertSummaryIdentity(plan.summary)

  // 保留壳刚度的面：surface 引用与 behavior 完全不动
  assert.equal(getBehavior(plan.document, 10), 'shell')
  assert.equal(getBehavior(plan.document, 2), 'shell')
  assert.equal(getMember(plan.document, 10).surface, face10SurfaceRef)
  assert.equal(getBehavior(plan.document, 3), 'none')

  // U2F 荷载本身仍被改写为 method=u2f, target=frames
  assert.deepEqual(getTransfer(plan.document, 'Dead', 0), { target: 'frames', method: 'u2f' })
  assert.deepEqual(getTransfer(plan.document, 'Dead', 1), { target: 'frames', method: 'u2f' })
  assert.deepEqual(getTransfer(plan.document, 'Dead', 2), { target: 'shell' })

  const warning = plan.warnings.find((w) => w.code === 'u2f-face-keeps-shell-behavior')
  assert.ok(warning !== undefined, '应有 u2f-face-keeps-shell-behavior 汇总 warning')
  assert.deepEqual(warning.faceIds, [2, 10])
  assert.ok(warning.message.includes('10') && warning.message.includes('2'))
  assert.ok(warning.message.includes('shell'))

  // 未选中的 Wind 样式引用完全不变
  assert.equal(getPattern(plan.document, 'Wind'), getPattern(doc, 'Wind'))
})

test('被 patternNames 排除的 frames 荷载不影响计数；空 patternNames 数组选择为空', () => {
  const doc = makeDoc({
    patterns: [
      pattern(1, 'Dead', [surfaceLoad(1, { target: 'frames' })]),
      pattern(2, 'Live', [
        surfaceLoad(1, { target: 'frames' }, 2),
        surfaceLoad(2, { target: 'frames' }, 3),
      ]),
    ],
  })

  const plan = planU2fConversion(doc, { patternNames: ['Dead'] })
  assert.equal(plan.ok, true)
  assert.equal(plan.summary.targetLoadCount, 1)
  assert.equal(plan.summary.targetFaceCount, 1)
  assert.equal(plan.summary.newlyMethodSetCount, 1)
  assert.equal(plan.summary.setLoadOnlyFaceCount, 1)
  assert.deepEqual(getTransfer(plan.document, 'Dead', 0), { target: 'frames', method: 'u2f' })
  assert.deepEqual(getTransfer(plan.document, 'Live', 0), { target: 'frames' })
  assert.deepEqual(getTransfer(plan.document, 'Live', 1), { target: 'frames' })
  assert.equal(getPattern(plan.document, 'Live'), getPattern(doc, 'Live'))
  assert.equal(getBehavior(plan.document, 2), 'shell')

  const emptyPatternSelection = planU2fConversion(doc, { patternNames: [] })
  assert.equal(emptyPatternSelection.ok, true)
  assert.equal(emptyPatternSelection.summary.targetLoadCount, 0)
  assert.equal(emptyPatternSelection.summary.targetFaceCount, 0)
  assert.ok(emptyPatternSelection.warnings.some((w) => w.code === 'u2f-no-target-loads'))
  assert.equal(JSON.stringify(emptyPatternSelection.document), JSON.stringify(doc))
})

test('sectionNames 过滤只转换匹配面；空数组视为不过滤', () => {
  const doc = makeDoc({
    members: [
      surfaceMember(1, 'shell', 'sec-a'),
      surfaceMember(2, 'shell', 'sec-b'),
      { id: 3, kind: 'surface', joints: [1, 2, 3, 4], surface: { behavior: 'shell' } }, // 无 sectionId
    ],
    patterns: [
      pattern(1, 'Dead', [
        surfaceLoad(1, { target: 'frames' }, 1),
        surfaceLoad(2, { target: 'frames' }, 2),
        surfaceLoad(3, { target: 'frames' }, 3),
      ]),
    ],
  })

  const filtered = planU2fConversion(doc, { sectionNames: ['A-WM1'] })
  assert.equal(filtered.ok, true)
  assert.equal(filtered.summary.targetLoadCount, 1)
  assert.equal(filtered.summary.targetFaceCount, 1)
  assert.equal(filtered.summary.setLoadOnlyFaceCount, 1)
  assert.deepEqual(filtered.summary.keptShellFaceIds, [])
  assert.equal(getBehavior(filtered.document, 1), 'none')
  assert.equal(getBehavior(filtered.document, 2), 'shell')
  assert.equal(getBehavior(filtered.document, 3), 'shell')
  assert.deepEqual(getTransfer(filtered.document, 'Dead', 1), { target: 'frames' })
  assert.deepEqual(getTransfer(filtered.document, 'Dead', 2), { target: 'frames' })
  assert.ok(!filtered.warnings.some((w) => w.code === 'u2f-section-name-unmatched'))

  const emptySectionNames = planU2fConversion(doc, { sectionNames: [] })
  assert.equal(emptySectionNames.ok, true)
  assert.equal(emptySectionNames.summary.targetLoadCount, 3)
  assert.equal(emptySectionNames.summary.targetFaceCount, 3)
  assert.ok(!emptySectionNames.warnings.some((w) => w.code === 'u2f-section-name-unmatched'))
})

test('sectionNames 含未匹配截面名：给 u2f-section-name-unmatched warning 并忽略，不中止转换', () => {
  const doc = makeDoc({
    members: [surfaceMember(1, 'shell', 'sec-a'), surfaceMember(2, 'shell', 'sec-b')],
    patterns: [
      pattern(1, 'Dead', [
        surfaceLoad(1, { target: 'frames' }, 1),
        surfaceLoad(2, { target: 'frames' }, 2),
      ]),
    ],
  })

  const plan = planU2fConversion(doc, { sectionNames: ['A-WM1', 'MISSING-A', 'MISSING-B'] })
  assert.equal(plan.ok, true)
  assert.equal(plan.summary.targetLoadCount, 1)
  assert.equal(plan.summary.targetFaceCount, 1)
  assert.equal(getBehavior(plan.document, 1), 'none')
  assert.equal(getBehavior(plan.document, 2), 'shell')

  const unmatched = plan.warnings.find((w) => w.code === 'u2f-section-name-unmatched')
  assert.ok(unmatched !== undefined, '应产生 u2f-section-name-unmatched warning')
  assert.deepEqual(unmatched.faceIds, [])
  assert.ok(unmatched.message.includes('MISSING-A') && unmatched.message.includes('MISSING-B'))

  // 全部截面名都未匹配时：仍不中止、warning 提示，且不后退化为转换全部
  const allUnmatched = planU2fConversion(doc, { sectionNames: ['MISSING-ONLY'] })
  assert.equal(allUnmatched.ok, true)
  assert.equal(allUnmatched.summary.targetLoadCount, 0)
  assert.ok(allUnmatched.warnings.some((w) => w.code === 'u2f-section-name-unmatched'))
  assert.ok(allUnmatched.warnings.some((w) => w.code === 'u2f-no-target-loads'))
  assert.equal(JSON.stringify(allUnmatched.document), JSON.stringify(doc))
})

test('未知 patternNames 返回 ok:false、errors 点名缺失样式且省略 document', () => {
  const doc = makeDoc({
    patterns: [pattern(1, 'Dead', [surfaceLoad(1, { target: 'frames' })])],
  })
  const before = JSON.stringify(doc)

  const plan: U2fConvertPlan = planU2fConversion(doc, { patternNames: ['Dead', 'GhostLoad'] })
  assert.equal(plan.ok, false)
  assert.equal(plan.document, undefined)
  assert.equal('document' in plan, false)
  assert.ok(plan.errors.length > 0)
  assert.ok(plan.errors.some((e) => e.includes('GhostLoad')))
  assert.equal(JSON.stringify(doc), before)
})

test('畸形 doc（patterns/members/surfaceSections 非数组、null 等）不抛异常并返回 ok:false', () => {
  const badInputs: unknown[] = [
    null,
    undefined,
    42,
    'not-a-doc',
    { ...makeDoc(), patterns: 'not-array' },
    { ...makeDoc(), members: null },
    { ...makeDoc(), surfaceSections: { id: 'sec-a' } },
    { ...makeDoc(), patterns: [{ id: 1, name: 'Dead' }] }, // pattern.loads 非数组
  ]

  for (const input of badInputs) {
    let plan: U2fConvertPlan | undefined
    assert.doesNotThrow(() => {
      plan = planU2fConversion(asMalformedDoc(input))
    })
    assert.ok(plan !== undefined)
    assert.equal(plan.ok, false)
    assert.ok(plan.errors.length > 0)
    assert.equal(plan.document, undefined)
    assert.equal('document' in plan, false)
  }
})

test('选中荷载引用不存在的 member 或非 surface 构件时报 ok:false 整批拒绝，不做部分转换', () => {
  const missingMemberDoc = makeDoc({
    members: [surfaceMember(1, 'shell')],
    patterns: [
      pattern(1, 'Dead', [
        surfaceLoad(1, { target: 'frames' }, 1), // 这条本身合法，但不能部分转换
        surfaceLoad(999, { target: 'frames' }, 2),
      ]),
    ],
  })
  const p1 = planU2fConversion(missingMemberDoc)
  assert.equal(p1.ok, false)
  assert.equal(p1.document, undefined)
  assert.ok(p1.errors.some((e) => e.includes('999')))
  assert.equal(getBehavior(missingMemberDoc, 1), 'shell')

  const nonSurfaceMemberDoc = makeDoc({
    members: [
      { id: 20, kind: 'frame', joints: [1, 2] },
    ],
    patterns: [
      pattern(1, 'Dead', [surfaceLoad(20, { target: 'frames' })]),
    ],
  })
  const p2 = planU2fConversion(nonSurfaceMemberDoc)
  assert.equal(p2.ok, false)
  assert.equal(p2.document, undefined)
  assert.ok(p2.errors.some((e) => e.includes('20')))

  // 已是 u2f 的荷载同样要求锚在真实 surface 构件上
  const badAlreadyU2f = makeDoc({
    members: [surfaceMember(1, 'shell')],
    patterns: [pattern(1, 'Dead', [surfaceLoad(777, { target: 'frames', method: 'u2f' })])],
  })
  const p3 = planU2fConversion(badAlreadyU2f)
  assert.equal(p3.ok, false)
  assert.equal(p3.document, undefined)
  assert.ok(p3.errors.some((e) => e.includes('777')))
})

test('不可变性：深冻结输入不抛错，输入 JSON 前后完全一致，改动对象为新对象', () => {
  const doc = makeDoc({
    members: [
      surfaceMember(1, 'shell'),
      surfaceMember(2, 'shell'),
      surfaceMember(3, 'none'),
    ],
    patterns: [
      pattern(1, 'Dead', [
        surfaceLoad(1, { target: 'frames', distribution: 'two-way' }, 5),
        surfaceLoad(2, { target: 'frames' }, 5),
        surfaceLoad(2, { target: 'shell' }, 8),
        surfaceLoad(3, undefined, 3),
      ]),
    ],
  })
  const beforeJson = JSON.stringify(doc)
  const beforeClone = structuredClone(doc)
  deepFreeze(doc)

  const plan = planU2fConversion(doc)

  assert.equal(plan.ok, true)
  assert.equal(JSON.stringify(doc), beforeJson)
  assert.deepEqual(doc, beforeClone)

  // 改动过的对象必须是新对象；未改动的引用与顶层字段复用
  assert.notEqual(plan.document, doc)
  assert.notEqual(plan.document?.members, doc.members)
  assert.notEqual(plan.document?.patterns, doc.patterns)
  assert.notEqual(getMember(plan.document, 1), getMember(doc, 1))
  assert.notEqual(getMember(plan.document, 1).surface, getMember(doc, 1).surface)
  assert.notEqual(getPattern(plan.document, 'Dead'), getPattern(doc, 'Dead'))
  assert.notEqual(getLoad(plan.document, 'Dead', 0), getLoad(doc, 'Dead', 0))
  assert.notEqual(getTransfer(plan.document, 'Dead', 0), getTransfer(doc, 'Dead', 0))

  // 保留壳刚度的面 2 未改 member 引用
  assert.equal(getMember(plan.document, 2), getMember(doc, 2))
  assert.equal(plan.document?.joints, doc.joints)
  assert.equal(plan.document?.loadCases, doc.loadCases)
  assert.equal(plan.document?.nextId, doc.nextId)
})

test('summary 面数恒等式：setLoadOnly + alreadyLoadOnly + keptShell = targetFaceCount', () => {
  const doc = makeDoc({
    members: [
      surfaceMember(1, 'none', 'sec-a'), // alreadyLoadOnly
      surfaceMember(2, 'shell', 'sec-a'), // setLoadOnly
      surfaceMember(3, 'membrane', 'sec-a'), // 已是 u2f，setLoadOnly
      surfaceMember(4, 'shell', 'sec-a'), // 有 shell 冲突，keptShell
      surfaceMember(5, 'none', 'sec-b'), // frames transfer，alreadyLoadOnly
      surfaceMember(6, 'shell', 'sec-b'), // 只有 shell 荷载，非目标面
      surfaceMember(7, 'shell', 'sec-a'), // 仅在未选样式中有 frames 荷载，非目标面
    ],
    patterns: [
      pattern(1, 'PickMe', [
        surfaceLoad(1, { target: 'frames' }, 1),
        surfaceLoad(2, { target: 'frames' }, 2),
        surfaceLoad(3, { target: 'frames', method: 'u2f' }, 3),
        surfaceLoad(4, { target: 'frames' }, 4),
        surfaceLoad(4, { target: 'shell' }, 4),
        surfaceLoad(5, { target: 'frames', distribution: 'auto' }, 5),
        surfaceLoad(6, { target: 'shell' }, 6),
      ]),
      pattern(2, 'Other', [surfaceLoad(7, { target: 'frames' }, 7)]),
    ],
  })

  const plan = planU2fConversion(doc, { patternNames: ['PickMe'] })
  assert.equal(plan.ok, true)
  assert.deepEqual(plan.summary, {
    targetLoadCount: 5,
    targetFaceCount: 5,
    alreadyU2fLoadCount: 1,
    newlyMethodSetCount: 4,
    setLoadOnlyFaceCount: 2,
    alreadyLoadOnlyFaceCount: 2,
    keptShellFaceIds: [4],
  })
  assertSummaryIdentity(plan.summary)
  assert.equal(getBehavior(plan.document, 6), 'shell')
  assert.equal(getBehavior(plan.document, 7), 'shell')
})

test('空选转换：只含 shell/joints/壳面缺省荷载时返回 ok:true、等价新文档、summary 全 0 与 warning', () => {
  const doc = makeDoc({
    members: [surfaceMember(1, 'shell'), surfaceMember(2, 'shell')],
    patterns: [
      pattern(1, 'Dead', [
        surfaceLoad(1, { target: 'shell' }),
        surfaceLoad(1, { target: 'joints' }),
        surfaceLoad(2, undefined), // shell 面默认到壳，不选
      ]),
    ],
  })

  const plan = planU2fConversion(doc)
  assert.equal(plan.ok, true)
  assert.deepEqual(plan.errors, [])
  assert.deepEqual(plan.summary, {
    targetLoadCount: 0,
    targetFaceCount: 0,
    alreadyU2fLoadCount: 0,
    newlyMethodSetCount: 0,
    setLoadOnlyFaceCount: 0,
    alreadyLoadOnlyFaceCount: 0,
    keptShellFaceIds: [],
  })
  assert.notEqual(plan.document, doc)
  assert.equal(JSON.stringify(plan.document), JSON.stringify(doc))

  const warning = plan.warnings.find((w) => w.code === 'u2f-no-target-loads')
  assert.ok(warning !== undefined, '空转换应给 u2f-no-target-loads warning')
  assert.deepEqual(warning.faceIds, [])
  assert.ok(warning.message.length > 0)
})

test('原有 method=perimeter 改写为 u2f 并保留 distribution；未过滤面不受 sectionNames 过滤之外的改动', () => {
  const doc = makeDoc({
    members: [
      surfaceMember(1, 'shell', 'sec-a'),
      surfaceMember(2, 'shell', 'sec-b'),
    ],
    patterns: [
      pattern(1, 'Dead', [
        surfaceLoad(1, { target: 'frames', distribution: 'one-way', method: 'perimeter' }, 6),
      ]),
    ],
  })

  const plan = planU2fConversion(doc, { sectionNames: ['A-WM1'] })
  assert.equal(plan.ok, true)
  assert.equal(plan.summary.alreadyU2fLoadCount, 0)
  assert.equal(plan.summary.newlyMethodSetCount, 1)
  assert.deepEqual(getTransfer(plan.document, 'Dead', 0), {
    target: 'frames',
    distribution: 'one-way',
    method: 'u2f',
  })
  assert.equal(getBehavior(plan.document, 2), 'shell')
})

test('隐式到壳荷载保护：壳面上省略 transfer 的默认 shell 荷载与同面 frames 荷载共存时保留壳刚度', () => {
  const doc = makeDoc({
    members: [surfaceMember(1, 'shell'), surfaceMember(2, 'shell')],
    patterns: [
      pattern(1, 'D', [
        surfaceLoad(1, { target: 'frames', distribution: 'two-way' }),
        // 面 1 另有一条省略 transfer 的荷载：壳面上默认 target='shell'，绝不能被改成 none 后静默变 frames
        surfaceLoad(1, undefined, 12),
        // 面 2 只有到框架荷载，正常转为 U2F + 只导荷
        surfaceLoad(2, { target: 'frames' }),
      ]),
    ],
  })
  const plan = planU2fConversion(doc)
  assert.equal(plan.ok, true)
  assert.equal(getBehavior(plan.document, 1), 'shell')
  assert.equal(getBehavior(plan.document, 2), 'none')
  assert.deepEqual(plan.summary.keptShellFaceIds, [1])
  assert.ok(plan.summary.setLoadOnlyFaceCount + plan.summary.alreadyLoadOnlyFaceCount + plan.summary.keptShellFaceIds.length === plan.summary.targetFaceCount)
})

test('thinVirtualThicknessMaxM：超薄导荷虚面上的省略 transfer / shell 荷载一并转 U2F，无荷载超薄面也设只导荷，普通板不动', () => {
  const sections = [
    { id: 'sec-a', name: 'A-WM1', family: 'surface' as const, kind: 'uniform' as const, parts: [], thickness: 1e-7 },
    { id: 'sec-thick', name: 'DECK', family: 'surface' as const, kind: 'uniform' as const, parts: [], thickness: 0.12 },
  ]
  const doc = makeDoc({
    surfaceSections: sections,
    members: [
      surfaceMember(1, 'shell', 'sec-a'), // 超薄面：挂省略 transfer 的 shell 默认荷载
      surfaceMember(2, 'shell', 'sec-a'), // 超薄面：无荷载
      surfaceMember(3, 'shell', 'sec-thick'), // 真实板：挂省略 transfer 的 shell 荷载，绝不动
    ],
    patterns: [
      pattern(1, 'D', [
        surfaceLoad(1, undefined, 2000),
        surfaceLoad(3, undefined, 4000),
      ]),
    ],
  })
  // 不传阈值：超薄面因 target=default 不被选中，保持原样
  const plain = planU2fConversion(doc)
  assert.equal(plain.summary.targetFaceCount, 0)

  // 传 0.5mm 阈值：面 1、2 都设为只导荷，面 1 的省略 transfer 荷载转为 u2f；面 3 保持壳刚度与原荷载
  const plan = planU2fConversion(doc, { thinVirtualThicknessMaxM: 5e-4 })
  assert.equal(plan.ok, true)
  assert.ok(plan.document !== undefined)
  assert.equal(getBehavior(plan.document, 1), 'none')
  assert.equal(getBehavior(plan.document, 2), 'none')
  assert.equal(getBehavior(plan.document, 3), 'shell')
  assert.equal(plan.summary.targetFaceCount, 1)
  assert.deepEqual(plan.summary.thinExtraFaceIds, [2])
  assert.deepEqual(plan.summary.keptShellFaceIds, [])
  const dLoads = plan.document.patterns[0]!.loads as readonly { transfer?: { method?: string } }[]
  assert.equal(dLoads[0]?.transfer?.method, 'u2f')
  assert.equal(dLoads[1]?.transfer?.method ?? 'omitted', 'omitted', '真实壳板上的荷载不应被超薄虚面阈值波及')
})
