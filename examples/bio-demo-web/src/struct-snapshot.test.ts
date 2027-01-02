/**
 * 宿主侧快照与事件桥的测试。
 *
 * 覆盖的是**传输边界**，不是编排逻辑：
 *
 *  - 快照形状能被客户端消费（document / run / stale / checkSpecs / checks）；
 *  - `Float64Array` 在边界上变成普通数组，JSON 往返后仍是数组、值不变；
 *  - 过期时结果一个数字都不流出，且不再跑验算；
 *  - 读失败折成可操作字符串，而不是抛给 HTTP 变成 500；
 *  - 事件载荷只带元数据，Hub 的扇出与隔离可靠。
 *
 * 真机用例（门式刚架）在找不到 femrs 产物时跳过，并如实打印原因。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'

import type {
  BucklingOutcome,
  CaseOutcome,
  CaseResult,
  CaseStatus,
  DocumentIssue,
  ModalOutcome,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisRun,
  StructDocumentChangedPayload,
  StructResultChangedPayload,
} from '@building-in-one/bio-plugin-struct-workbench'
import { readEndForceTable, summarizeMemberForces } from '@building-in-one/bio-plugin-struct-workbench/client/tables.js'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import type { StructEventSource } from './struct-events.ts'
import { createDerivationCache } from './derived-warnings.ts'
import {
  STRUCT_EVENT_NAMES,
  StructEventHub,
  bridgeStructEvents,
  serializeDocumentChanged,
  serializeResultChanged,
} from './struct-events.ts'
import type { SerializedAnalysisRun, StructSnapshot } from './struct-snapshot.ts'
import type {
  SerializedCaseOutcome,
  SerializedCaseResult,
} from './serialized-result.ts'
import { buildStructSnapshot, serializeAnalysisRun } from './struct-snapshot.ts'
import { buildWorkspace } from './model.ts'
import { rectFrameSection } from './struct-v8.ts'
import { addMemberFromCoords, patchMemberFromCoords } from './test-support.ts'
import { solveRequest } from './solve.ts'
import type { SolvedLocalEndForces } from './end-forces.ts'
import {
  FEMRS_PATH,
  FEMRS_SKIP,
  createTestWorkbench,
  fakeAnalysisService,
  portalFrameDocument,
  sampleCheckResult,
  sampleCheckSpec,
  sampleRun,
} from './struct-wiring-test-helpers.ts'

/* ────────────────────────────── 断言工具 ────────────────────────────── */

/** 递归确认一个值里没有函数、TypedArray、ArrayBuffer——它们都过不了 JSON 边界。 */
function assertJsonSafe(value: unknown, path = '$'): void {
  if (value === null || value === undefined) return
  if (typeof value === 'function') {
    assert.fail(`${path} 是函数：函数过不了 JSON，客户端会拿到残缺对象`)
  }
  if (ArrayBuffer.isView(value)) {
    assert.fail(`${path} 是 TypedArray/DataView：JSON.stringify 会把它变成 {"0":…}`)
  }
  if (value instanceof ArrayBuffer) {
    assert.fail(`${path} 是 ArrayBuffer`)
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonSafe(item, `${path}[${index}]`))
    return
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      assertJsonSafe(item, `${path}.${key}`)
    }
  }
}

/** 跑一遍 JSON 往返（服务端 `json()` 实际做的就是这个）。 */
function throughJson(snapshot: StructSnapshot): StructSnapshot {
  // 断言依据：`StructSnapshot` 的全部字段都是 JSON 值（本文件的出现就是为了保证这一点），
  // 所以 `JSON.parse(JSON.stringify(...))` 的形状与类型一致。
  return JSON.parse(JSON.stringify(snapshot)) as StructSnapshot
}

type StaticLikeCase = Extract<
  SerializedCaseOutcome,
  { readonly kind: 'static' | 'nonlinear' | 'p-delta' | 'arc-length' }
>

function isStaticLikeCase(entry: SerializedCaseOutcome): entry is StaticLikeCase {
  return (
    entry.kind === 'static' ||
    entry.kind === 'nonlinear' ||
    entry.kind === 'p-delta' ||
    entry.kind === 'arc-length'
  )
}

/** 从每工况判别联合里取静力类结果；类型不对直接失败（测试夹具应都是静力）。 */
function staticCaseOf(
  cases: Readonly<Record<string, SerializedCaseOutcome>>,
  caseName: string,
): StaticLikeCase {
  const entry = cases[caseName]
  assert.ok(entry !== undefined, `结果里没有工况「${caseName}」`)
  assert.ok(isStaticLikeCase(entry), `工况「${caseName}」不是静力类结果：${entry.kind}`)
  return entry
}

function staticCaseOfRun(
  run: SerializedAnalysisRun | undefined,
  caseName: string,
): StaticLikeCase | undefined {
  if (run === undefined) return undefined
  return staticCaseOf(run.result.cases, caseName)
}

/** 取一个工况的位移数组；缺失时让用例显式失败，而不是悄悄读 undefined。 */
function displacementsOf(run: SerializedAnalysisRun | undefined, caseName: string): readonly number[] {
  const values = staticCaseOfRun(run, caseName)?.displacements
  assert.ok(values !== undefined, `结果里没有工况 ${JSON.stringify(caseName)} 的位移`)
  return values
}

/**
 * 把 `-0` 归一为 `0` 以比对 JSON 往返结果。
 *
 * JSON 没有负零：`JSON.stringify(-0) === "0"`。这是**序列化格式**的既定行为，
 * 不是数值被改动；比对前显式归一，避免用例把 `Object.is(-0, 0) === false`
 * 误报成"数值变了"。
 */
function withoutNegativeZero(values: readonly number[]): readonly number[] {
  return values.map((value) => (Object.is(value, -0) ? 0 : value))
}

/* ───────────────────────────── 快照形状 ───────────────────────────── */

/**
 * 测试夹具：v3 形状的 SolveResult（顶层 modal/buckling、cases 是 CaseResult）
 * → v4 的逐工况 `CaseOutcome`（ADR-0024 §1）。传输边界测试只关心"序列化后
 * 的形状"，用一层显式投影比在每个夹具里重复写 kind 更不容易漂移。
 */
function legacyResult(input: {
  readonly cases?: Readonly<Record<string, CaseResult>>
  readonly modal?: ModalOutcome
  readonly buckling?: BucklingOutcome
  readonly provenance: AnalysisRun['result']['provenance']
}): AnalysisRun['result'] {
  const cases: Record<string, CaseOutcome> = {}
  for (const [name, result] of Object.entries(input.cases ?? {})) {
    cases[name] = { kind: 'static', result }
  }
  if (input.modal !== undefined) cases['__modal__'] = { kind: 'modal', modal: input.modal }
  if (input.buckling !== undefined) {
    cases['__buckling__'] = { kind: 'buckling', buckling: input.buckling }
  }
  return {
    cases,
    combinations: {},
    statuses: {},
    problems: {},
    provenance: input.provenance,
  }
}

test('快照：文档/结果/规格/判据都在，形状与客户端期望一致', () => {
  const spec = sampleCheckSpec()
  const check = sampleCheckResult()
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      documentIssues: () => [],
      result: () => sampleRun(),
      stale: false,
      checkSpecs: () => [spec],
      runChecks: () => [check],
    }),
  )

  assert.equal(snapshot.document?.name, '门式刚架')
  // 显示路径直接读当前文档：joints 一等实体、材料/截面对象化。
  assert.equal(snapshot.document?.formatVersion, FORMAT_VERSION)
  assert.ok((snapshot.document?.joints.length ?? 0) > 0)
  assert.ok(snapshot.document?.members.every((member) => Array.isArray(member.joints)))
  assert.equal(snapshot.documentError, null)
  assert.deepEqual(snapshot.documentIssues, [], '假服务的 documentIssues 缺省给空数组（文档自洽）')
  assert.equal(snapshot.analysisBlocked, false, '正常文档应可分析')
  assert.equal(snapshot.stale, false)
  assert.equal(snapshot.run?.dofs, 6)
  assert.equal(snapshot.run?.solverId, 'stub-solver')
  assert.equal(snapshot.run?.inputHash, '0123abcd')
  assert.deepEqual(displacementsOf(snapshot.run, '恒载'), [0.000075, 0, 0, 0, 0, 0.00076])
  assert.deepEqual(staticCaseOfRun(snapshot.run, '恒载')?.reactions, [0, 0, 90000, 0, 0, 12000])
  assert.equal(snapshot.resultError, null)

  // 验算规格只留元数据：`evaluate` 是函数，不能出现在快照里。
  assert.deepEqual(snapshot.checkSpecs, [
    {
      id: 'gb50011-2010.5.5.1',
      label: '多高层层间位移角限值',
      code: 'GB 50011-2010',
      codeVersion: '2016 修订版',
      requiresMetrics: ['story-drift'],
    },
  ])
  assert.equal(snapshot.checks?.length, 1)
  assert.equal(snapshot.checks?.[0]?.verdict, 'pass')
  assert.equal(snapshot.checksError, null)
})

test('快照：runSummary / complete 随结果下发，stale 时清空（B-07）', () => {
  const summary = {
    totalCases: 2,
    solvedCases: 1,
    failedCases: 0,
    notRunCases: 1,
    skippedCombinations: 1,
    complete: false,
  }
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      result: () => sampleRun(),
      runSummary: () => summary,
      stale: false,
    }),
  )
  assert.deepEqual(snapshot.runSummary, summary)
  assert.deepEqual(snapshot.run?.runSummary, summary)
  assert.equal(snapshot.run?.complete, false)
  assertJsonSafe(snapshot)
  assert.deepEqual(throughJson(snapshot).runSummary, summary, 'JSON 往返后仍保留（客户端要读）')

  const edited = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      result: () => sampleRun(),
      runSummary: () => summary,
      stale: true,
    }),
  )
  assert.equal(edited.run, undefined)
  assert.equal(edited.runSummary, undefined, '结果过期时不能继续下发完整性结论')
})

test('快照：analysisBlocked 与服务同值，JSON 往返后仍是 true（刷新页面不丢"只能编辑"）', () => {
  const editable = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      analysisBlocked: () => true,
      documentIssues: () => [
        { code: 'material-E-invalid', message: '材料 E 必须为正', severity: 'error' },
      ],
    }),
  )

  assert.equal(editable.analysisBlocked, true)
  assertJsonSafe(editable)
  // 事件流与快照是两个通道：刷新页面时没有事件，状态只能靠这份快照恢复。
  assert.equal(throughJson(editable).analysisBlocked, true)

  const normal = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      analysisBlocked: () => false,
    }),
  )
  assert.equal(normal.analysisBlocked, false)
})

test('快照：analysisBlocked 读取抛错 → fail-closed 为 true，其他字段照常', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      analysisBlocked: () => {
        throw new Error('服务版本错配：没有 analysisBlocked()')
      },
      result: () => sampleRun(),
      stale: false,
    }),
  )

  assert.equal(snapshot.analysisBlocked, true, '读不到分析禁令时宁可禁用求解，也不放行坏文档')
  assert.equal(snapshot.document?.name, '门式刚架', '一条通道失败不应连带丢掉文档')
  assert.equal(snapshot.run?.dofs, 6)
})

test('快照：analysisBlocked 运行时不是布尔（旧版插件）同样按 true', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      // 断言依据：插件与宿主的版本可能不一致，服务面的运行时形状不由类型系统保证；
      // 这里模拟旧实现返回 undefined。只有明确的 false 才允许分析。
      analysisBlocked: (() => undefined) as unknown as () => boolean,
    }),
  )

  assert.equal(snapshot.analysisBlocked, true)
})

test('快照：documentIssues 原样带上（error 与 warning 都在），JSON 安全', () => {
  const issues = [
    {
      code: 'support-target-duplicate',
      message: '结点 (6, 0, 0) m 上有多个支座声明',
      severity: 'error' as const,
      subject: 5,
    },
    {
      code: 'specialization-missing',
      message: '项目声明需要特化 `multistory`，当前 profile 未装配',
      severity: 'warning' as const,
      subject: 'multistory',
    },
  ]
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      documentIssues: () => issues,
    }),
  )

  assert.deepEqual(snapshot.documentIssues, issues)
  assertJsonSafe(snapshot)
  // JSON 往返不丢字段：界面将来直接读这份快照就够了，不需要再开一条通道。
  assert.deepEqual(throughJson(snapshot).documentIssues, issues)
})

test('快照：documentIssues 读不到时为 undefined，不冒充"文档没问题"', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      documentIssues: () => {
        throw new Error('还没有打开文档')
      },
    }),
  )

  assert.equal(snapshot.documentIssues, undefined)
  assert.equal(snapshot.document?.name, '门式刚架', '问题清单读不到不影响文档本身')
})

test('快照：memberToElements 是构件 id → 单元 id 列表，JSON 安全', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({ document: () => portalFrameDocument() }),
  )

  // 门式刚架 4 根构件各一个常截面单元；单元 id 与派生顺序一致（1–4）。
  assert.deepEqual(snapshot.memberToElements, { '1': [1], '2': [2], '3': [3], '4': [4] })
  // 普通对象 + 普通数组：Map 过不了 JSON。
  assertJsonSafe(snapshot)
  assert.deepEqual(throughJson(snapshot).memberToElements, snapshot.memberToElements)
})

test('快照：nodeOrder 是结果数组顺序的结点 id，JSON 安全', () => {
  const document = portalFrameDocument()
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({ document: () => document }),
  )
  const expected = StructModelStore.from(document).derive().model.nodes.map((node) => node.id)
  assert.deepEqual(snapshot.nodeOrder, expected)
  assertJsonSafe(snapshot)
  assert.deepEqual(throughJson(snapshot).nodeOrder, expected)

  // 读不到派生结果时不能编造空顺序：空数组会被客户端误当成"没有结点"。
  const noDocument = buildStructSnapshot(fakeAnalysisService())
  assert.equal('nodeOrder' in noDocument, false)
  const blocked = buildStructSnapshot(
    fakeAnalysisService({ document: () => portalFrameDocument(), analysisBlocked: () => true }),
  )
  assert.equal(blocked.nodeOrder, undefined)
})

test('快照：memberToElements 读不到时为 undefined（没有文档 / 禁止分析），不造空映射', () => {
  // 尚未打开文档：`document()` 抛错。
  const noDocument = buildStructSnapshot(fakeAnalysisService())
  assert.equal('memberToElements' in noDocument, false, '没有文档时不能编造映射')

  // editable 打开（analysisBlocked=true）：分析入口全被拦，映射同样不可信。
  const blocked = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      analysisBlocked: () => true,
    }),
  )
  assert.equal(blocked.memberToElements, undefined)
})

test('快照：memberToElements 派生失败时为 undefined（不把半截映射当结果）', () => {
  // 有文档、可分析，但引用了不存在的截面 → 派生显式失败。
  const broken = {
    ...portalFrameDocument(),
    members: portalFrameDocument().members.map((member) => ({ ...member, sectionId: 'sec-999' })),
  }
  const snapshot = buildStructSnapshot(fakeAnalysisService({ document: () => broken }))

  assert.equal(snapshot.memberToElements, undefined)
})

test('快照：派生失败原因原样下发（翘曲面 → surface-warped-unsupported）', () => {
  const plate = buildWorkspace('plate').document
  // 把一块水平面拧成**翘曲**四边形：倾斜平面已支持（P4.2），翘曲面仍拒绝；
  // 派生必须原样报错，属性面板才能引用原文。
  const surface = plate.members.find((member) => member.id === 1)
  assert.ok(surface, 'plate 工作区的 1 号构件是面')
  assert.equal(surface.joints.length, 4, 'plate 工作区的面是四角面')
  // v7：坐标只在 joints[] 里；把第三个角点抬高 0.5 m 让四角不共面。
  const cornerJointId = surface.joints[2]
  assert.ok(cornerJointId !== undefined)
  const document = {
    ...plate,
    joints: plate.joints.map((joint) =>
      joint.id === cornerJointId
        ? {
            ...joint,
            coords: [joint.coords[0], joint.coords[1], joint.coords[2] + 0.5] as const,
          }
        : joint,
    ),
    members: plate.members.map((member) =>
      member.id === 1 ? { ...member, surface: { behavior: 'plate' as const } } : member,
    ),
  }
  const snapshot = buildStructSnapshot(fakeAnalysisService({ document: () => document }))

  // 纯板 / 纯膜超 1e-9 在**文档校验**就是 error（与派生 / 内核同判据），
  // 所以这里先看到文档不自洽的拒绝打开，原因里带着派生会用的同一个错误码。
  // 属性面板显示的必须仍是服务端原文，而不是客户端硬编码的"未实现"。
  assert.equal(typeof snapshot.derivationError, 'string')
  assert.match(snapshot.derivationError ?? '', /member-corners-non-planar/)
  assert.match(snapshot.derivationError ?? '', /surface-warped-unsupported/)
  assert.match(snapshot.derivationError ?? '', /构件 1（surface）/)
  assert.equal(snapshot.memberToElements, undefined)
})

test('快照：warnings 暴露派生悬空端点（唯一权威），带 linkId/end 与原文', () => {
  const store = StructModelStore.from(portalFrameDocument())
  const linkPropertyId = store.addLinkProperty({
    id: '',
    name: '悬空端点弹簧',
    type: 'linear',
    directions: { U3: { effectiveStiffness: 1e6 } },
  })
  // i 端落在柱顶结点（构件提供刚度），j 端 (0,0,5) 悬空。
  const linkId = addMemberFromCoords(store, {
    kind: 'link',
    points: [
      [0, 0, 4],
      [0, 0, 5],
    ],
    linkPropertyId,
  })
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({ document: () => store.documentV8(), documentIssues: () => [] }),
  )

  assert.ok(Array.isArray(snapshot.warnings), '可派生时应给出 warning 清单（空数组也不是 undefined）')
  const dangling = snapshot.warnings.filter((warning) => warning.code === 'link-dangling-endpoint')
  assert.equal(dangling.length, 1, JSON.stringify(snapshot.warnings))
  assert.equal(dangling[0]?.linkId, linkId, '必须点名文档层 Link id（属性面板按它过滤）')
  assert.equal(dangling[0]?.end, 'j')
  assert.equal(dangling[0]?.severity, 'warning', 'warning 与 error 分开：不阻止保存/求解')
  assert.match(dangling[0]?.message ?? '', new RegExp(`Link ${linkId}`))
  assert.match(dangling[0]?.message ?? '', /MATRIX_SINGULAR/)
  assertJsonSafe(snapshot)
  assert.deepEqual(throughJson(snapshot).warnings, snapshot.warnings)
})

test('快照：两端都连在构件上 → warnings 里没有悬空端点', () => {
  const store = StructModelStore.from(portalFrameDocument())
  const linkPropertyId = store.addLinkProperty({
    id: '',
    name: '两端相连弹簧',
    type: 'linear',
    directions: { U3: { effectiveStiffness: 1e6 } },
  })
  addMemberFromCoords(store, {
    kind: 'link',
    points: [
      [0, 0, 4],
      [3, 0, 4],
    ],
    linkPropertyId,
  })
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({ document: () => store.documentV8(), documentIssues: () => [] }),
  )
  assert.deepEqual(
    (snapshot.warnings ?? []).filter((warning) => warning.code === 'link-dangling-endpoint'),
    [],
  )
})

test('快照：warnings 读不到时为 undefined（没文档 / 禁止分析 / 派生失败）', () => {
  assert.equal(buildStructSnapshot(fakeAnalysisService()).warnings, undefined)
  const blocked = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      analysisBlocked: () => true,
    }),
  )
  assert.equal(blocked.warnings, undefined, '禁止分析时连 warning 清单也不可信')

  const broken = {
    ...portalFrameDocument(),
    members: portalFrameDocument().members.map((member) => ({ ...member, sectionId: 'sec-999' })),
  }
  assert.equal(buildStructSnapshot(fakeAnalysisService({ document: () => broken })).warnings, undefined)
})

test('缓存：文档不变不重算派生（命中缓存），编辑后失效并给出新 warning', () => {
  const store = StructModelStore.from(portalFrameDocument())
  const linkPropertyId = store.addLinkProperty({
    id: '',
    name: '缓存失效弹簧',
    type: 'linear',
    directions: { U3: { effectiveStiffness: 1e6 } },
  })
  const linkId = addMemberFromCoords(store, {
    kind: 'link',
    points: [
      [0, 0, 4],
      [0, 0, 5],
    ],
    linkPropertyId,
  })
  const cache = createDerivationCache()
  // 缓存键是 `(工作区, 文档 revision)`：编辑会换 revision，这正是失效机制。
  let revision = 9701
  const workspaceId = 'snapshot-cache-test'
  const service = fakeAnalysisService({
    document: () => store.documentV8(),
    documentIssues: () => [],
    revision: () => revision,
  })
  const options = () => ({ workspaceId, revision })

  const first = buildStructSnapshot(service, cache, options())
  assert.equal(cache.stats.misses, 1)
  assert.equal(cache.stats.derivations, 1)
  assert.equal(cache.stats.hits, 0)
  assert.equal(first.memberToElements?.['1']?.length, 1, '缓存不影响 memberToElements')

  // `/api/struct/state` 的第二次调用（轮询/首屏重复读）：同一 revision → 命中。
  const second = buildStructSnapshot(service, cache, options())
  assert.equal(cache.stats.hits, 1)
  assert.equal(cache.stats.derivations, 1, '文档不变不重算派生')
  assert.deepEqual(second.warnings, first.warnings)

  // 编辑后端点连到另一根柱顶：revision 换号 → 缓存失效，warning 消失。
  patchMemberFromCoords(store, linkId, {
    positions: [
      [0, 0, 4],
      [6, 0, 4],
    ],
  })
  revision += 1
  const third = buildStructSnapshot(service, cache, options())
  assert.equal(cache.stats.misses, 2)
  assert.deepEqual(
    (third.warnings ?? []).filter((warning) => warning.code === 'link-dangling-endpoint'),
    [],
  )
})

test('序列化：Float64Array → 普通数组，JSON 往返逐值不变，且不含任何二进制视图', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      result: () => sampleRun(),
      stale: false,
      checkSpecs: () => [sampleCheckSpec()],
      runChecks: () => [sampleCheckResult()],
    }),
  )

  // 原始快照里已经没有任何 TypedArray；这是真正的边界（不是 JSON 之后再补救）。
  assertJsonSafe(snapshot)
  // 结果数组必须是 Array：`JSON.parse(JSON.stringify(new Float64Array([1])))` 是对象。
  assert.ok(Array.isArray(displacementsOf(snapshot.run, '恒载')))

  const restored = throughJson(snapshot)
  assert.deepEqual(displacementsOf(restored.run, '恒载'), [0.000075, 0, 0, 0, 0, 0.00076])
  assert.deepEqual(staticCaseOfRun(restored.run, '恒载')?.reactions, [0, 0, 90000, 0, 0, 12000])
  assert.deepEqual(restored.checkSpecs, snapshot.checkSpecs)
  assert.deepEqual(restored.checks, snapshot.checks)

  // 直接检查字符串：TypedArray 被序列化时会带 `"0":` 这种对象键。
  const text = JSON.stringify(snapshot)
  assert.doesNotMatch(text, /"0":/)
  assert.match(text, /"displacements":\[0\.000075,0,0,0,0,0\.00076\]/)
})

test('序列化：不丢工况/不把缺数组补成空数组（缺与空是两件事）', () => {
  const run = sampleRun({
    result: legacyResult({ cases: {
        恒载: {
          displacements: new Float64Array([0.001, 0, 0, 0, 0, 0]),
          // 反力缺省：不能补 `[]`，否则界面会显示"反力为空"而不是"求解器没给"。
        },
        风载: {
          displacements: new Float64Array([0, 0, 0, 0, 0, 0]),
          reactions: new Float64Array([0, 0, 0, 0, 0, 0]),
        },
      }, provenance: sampleRun().result.provenance }),
  })

  const serialized = serializeAnalysisRun(run)
  assert.deepEqual(Object.keys(serialized.result.cases), ['恒载', '风载'])
  assert.equal(staticCaseOf(serialized.result.cases, '恒载').reactions, undefined)
  assert.deepEqual(staticCaseOf(serialized.result.cases, '风载').reactions, [0, 0, 0, 0, 0, 0])
  assert.equal('reactions' in staticCaseOf(serialized.result.cases, '恒载'), false)
})

test('序列化：全局端力 / 张拉膜 / 悬链线结果透传为普通数组，不静默丢弃', () => {
  const run = sampleRun({
    result: legacyResult({
      cases: {
        索: {
          displacements: new Float64Array([0, 0, 0, 0, 0, 0]),
          globalEndForces: {
            values: new Float64Array([1, 2, 3, 4, 5, 6]),
            offsets: new Uint32Array([0, 6]),
            elementIds: new Uint32Array([7]),
            bases: ['global'],
            types: ['cable'],
          },
          tensionMembraneForces: [
            {
              element: 8,
              nx: 1,
              ny: 2,
              nxy: 3,
              sigmaX: 4,
              sigmaY: 5,
              tauXY: 6,
              principalMax: 7,
              principalMin: 8,
              slack: false,
              area: 9,
            },
          ],
          catenaryForces: [
            {
              element: 7,
              endForce1: [1, 2, 3],
              endForce2: [-1, -2, -3],
              tension1: 3.7416573867739413,
              tension2: 3.7416573867739413,
              minTension: 3.7416573867739413,
              slack: false,
            },
          ],
          catenaryShapes: [
            {
              element: 7,
              points: [
                [0, 0, 0],
                [1, -0.5, 0],
                [2, 0, 0],
              ],
            },
          ],
        },
      },
      provenance: sampleRun().result.provenance,
    }),
  })
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      documentIssues: () => [],
      result: () => run,
      stale: false,
    }),
  )
  assertJsonSafe(snapshot)
  const restored = throughJson(snapshot)
  const caseResult = staticCaseOfRun(restored.run, '索')
  assert.ok(caseResult !== undefined)
  assert.deepEqual(caseResult.globalEndForces, {
    values: [1, 2, 3, 4, 5, 6],
    offsets: [0, 6],
    elementIds: [7],
    bases: ['global'],
    types: ['cable'],
  })
  assert.equal(caseResult.tensionMembraneForces?.length, 1)
  assert.equal(caseResult.catenaryForces?.[0]?.element, 7)
  assert.deepEqual(caseResult.catenaryForces?.[0]?.endForce2, [-1, -2, -3])
  assert.deepEqual(caseResult.catenaryShapes?.[0]?.points, [
    [0, 0, 0],
    [1, -0.5, 0],
    [2, 0, 0],
  ])
})

test('序列化：端力/弹簧反力逐项转成普通数组，客户端 readEndForceTable 能切段；缺省时整个键消失', () => {
  // 一对 12 元组端力（frame3d 局部口径），让"切段 + 分下标"这条客户端路径真的被走到。
  const values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]
  const run = sampleRun({
    result: legacyResult({ cases: {
        恒载: {
          displacements: new Float64Array([0, 0, 0, 0, 0, 0]),
          springForces: new Float64Array([0, 0, -3000, 0, 0, 0]),
          localEndForces: {
            values: new Float64Array(values),
            offsets: new Uint32Array([0, values.length]),
            elementIds: new Uint32Array([7]),
            bases: ['local'],
            types: ['frame3d'],
          },
        },
        风载: {
          displacements: new Float64Array([0, 0, 0, 0, 0, 0]),
          // 端力/弹簧反力都缺省：不能补空表或空数组。
        },
      }, provenance: sampleRun().result.provenance }),
  })

  const serialized = serializeAnalysisRun(run)
  const dead = staticCaseOf(serialized.result.cases, '恒载')
  assert.deepEqual(dead.springForces, [0, 0, -3000, 0, 0, 0])
  assert.deepEqual(dead.localEndForces, {
    values,
    offsets: [0, values.length],
    elementIds: [7],
    bases: ['local'],
    types: ['frame3d'],
  })
  // CSR 切段的前提：offsets 长度 = 单元数 + 1，末项 = values.length。
  const offsets = dead.localEndForces?.offsets ?? []
  assert.equal(offsets.length, (dead.localEndForces?.elementIds.length ?? 0) + 1)
  assert.equal(offsets[offsets.length - 1], values.length)

  // 全部落成普通数组：类型数组会被 JSON 变成 {"0":…}，客户端只认 Array。
  assertJsonSafe(serialized)
  assert.ok(Array.isArray(staticCaseOf(serialized.result.cases, '恒载').localEndForces?.values))
  assert.ok(Array.isArray(staticCaseOf(serialized.result.cases, '恒载').localEndForces?.offsets))

  // 用**客户端真实读取函数**验证跨包契约：切出的段与端力 12 元组一字不差，
  // 构件表的内力列（N / V_y / M_z）读的就是这些值。
  const table = readEndForceTable(staticCaseOf(serialized.result.cases, '恒载').localEndForces)
  assert.ok(table !== undefined)
  if (table === undefined || 'problem' in table) {
    assert.fail(`快照里的端力表形状客户端不认识：${JSON.stringify(table)}`)
  }
  assert.equal(table.segments.length, 1)
  assert.deepEqual(
    table.segments.map((segment) => ({
      elementId: segment.elementId,
      basis: segment.basis,
      type: segment.type,
      values: segment.values,
    })),
    [{ elementId: 7, basis: 'local', type: 'frame3d', values }],
  )

  // 缺省 ≠ 为零：没算端力的工况里连键都不能出现，否则界面会把"没算"画成一片零。
  const wind = staticCaseOf(serialized.result.cases, '风载')
  assert.equal('localEndForces' in wind, false)
  assert.equal('springForces' in wind, false)
})

test('序列化：solidStresses 转成普通数组；缺省时整个键消失（组合不叠加应力）', () => {
  const stress = {
    element: 7,
    kind: 'hex8' as const,
    maxVonMises: 1.5e6,
    points: [
      { xi: 0, eta: 0, zeta: 0, sigma: [1.2e6, 2e5, 0, 0, 0, 0] as const, vonMises: 1.5e6 },
    ],
    centroid: {
      xi: 0,
      eta: 0,
      zeta: 0,
      sigma: [1.2e6, 2e5, 0, 0, 0, 0] as const,
      vonMises: 1.3e6,
    },
  }
  const run = sampleRun({
    result: legacyResult({ cases: {
        恒载: {
          displacements: new Float64Array([0, 0, 0, 0, 0, 0]),
          solidStresses: [stress],
        },
        组合: {
          displacements: new Float64Array([0, 0, 0, 0, 0, 0]),
          // 组合结果不叠加应力：不能补一个空数组/空字段。
        },
      }, provenance: sampleRun().result.provenance }),
  })

  const serialized = serializeAnalysisRun(run)
  const dead = staticCaseOf(serialized.result.cases, '恒载')
  assert.equal(dead.solidStresses?.length, 1)
  assert.equal(dead.solidStresses?.[0]?.kind, 'hex8')
  assert.equal(dead.solidStresses?.[0]?.maxVonMises, 1.5e6)
  assert.deepEqual(dead.solidStresses?.[0]?.centroid.sigma, [1.2e6, 2e5, 0, 0, 0, 0])
  assertJsonSafe(serialized)
  assert.ok(Array.isArray(dead.solidStresses?.[0]?.centroid.sigma))

  const combination = staticCaseOf(serialized.result.cases, '组合')
  assert.equal('solidStresses' in combination, false, '缺省 ≠ 应力为零')
})

/* ───────────────────────────── 过期语义 ───────────────────────────── */

test('过期：stale 时 run 为 undefined，且不再执行验算（不拿旧结果算判据）', () => {
  let runChecksCalls = 0
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      // 工作台契约：过期时 `result()` 本身已返回 undefined。
      result: () => undefined,
      stale: true,
      checkSpecs: () => [sampleCheckSpec()],
      runChecks: () => {
        runChecksCalls += 1
        return [sampleCheckResult()]
      },
    }),
  )

  assert.equal(snapshot.stale, true)
  assert.equal(snapshot.run, undefined)
  assert.equal(snapshot.checks, undefined)
  assert.equal(snapshot.checksError, null)
  assert.equal(runChecksCalls, 0, '结果过期时不应调用 runChecks()：判据会与眼前模型对不上')
  // 文档仍在：过期只影响结果，不能让模型树空白。
  assert.equal(snapshot.document?.name, '门式刚架')
})

test('过期：实现同时给出 stale 与 run 时，快照仍清掉结果并给出原因', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      result: () => sampleRun(),
      stale: true,
      checkSpecs: () => [sampleCheckSpec()],
      runChecks: () => [sampleCheckResult()],
    }),
  )

  assert.equal(snapshot.stale, true)
  assert.equal(snapshot.run, undefined, '过期结果一个数字都不能流到界面')
  assert.match(snapshot.resultError ?? '', /过期/)
  assert.equal(snapshot.checks, undefined)
})

/* ───────────────────────────── 失败折成文本 ───────────────────────────── */

test('失败：读文档抛错 → document 为 null 且原因可操作，其他字段照常', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => {
        throw new Error('还没有打开项目文档：请先调用 open()。')
      },
      result: () => sampleRun(),
      stale: false,
      checkSpecs: () => [sampleCheckSpec()],
      runChecks: () => [sampleCheckResult()],
    }),
  )

  assert.equal(snapshot.document, null)
  assert.match(snapshot.documentError ?? '', /请先调用 open\(\)/)
  assert.equal(snapshot.documentIssues, undefined, '读不到问题清单时用 undefined，不能冒充"没有问题"')
  assert.equal(snapshot.run?.dofs, 6, '读文档失败不应连带丢掉结果')
  assert.equal(snapshot.checkSpecs?.length, 1)
  assert.equal(snapshot.checks?.length, 1)
  assertJsonSafe(snapshot)
})

test('失败：验算拒绝执行时进 checksError，而不是让快照整体失败', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      result: () => sampleRun(),
      stale: false,
      checkSpecs: () => [sampleCheckSpec()],
      runChecks: () => {
        throw new Error('还没有成功求解过，无法验算：请先调用 run()。')
      },
    }),
  )

  assert.equal(snapshot.run?.dofs, 6)
  assert.equal(snapshot.checks, undefined)
  assert.match(snapshot.checksError ?? '', /请先调用 run\(\)/)
  assert.equal(snapshot.stale, false)
})

test('失败：读规格表抛错时按"未配置"处理，不编造通过', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      result: () => sampleRun(),
      stale: false,
      checkSpecs: () => {
        throw new Error('注册表不可读')
      },
      runChecks: () => [],
    }),
  )

  assert.equal(snapshot.checkSpecs, undefined)
  assert.deepEqual(snapshot.checks, [], '规格读不到不影响"这次验算跑了但一条没产出"的事实')
})

/* ───────────────────────────── 事件载荷 ───────────────────────────── */

test('事件载荷：document-changed 带 invalidated 与 issues 的副本，不带完整文档', () => {
  const invalidated = ['member:12', 'result']
  const issues: DocumentIssue[] = [
    { code: 'support-target-duplicate', message: '同一结点上有多个支座', severity: 'error', subject: 5 },
  ]
  // 载荷的 analysisBlocked 是必填：这里取"可分析"的普通情况，
  // 并断言它原样出现在序列化结果里（宽松打开的 true 见 struct-events.test.ts）。
  const payload: StructDocumentChangedPayload = { invalidated, issues, analysisBlocked: false }
  const serialized = {
    event: STRUCT_EVENT_NAMES.documentChanged,
    data: serializeDocumentChanged(payload),
  }

  assert.deepEqual(serialized, {
    event: 'struct/document-changed',
    data: {
      invalidated: ['member:12', 'result'],
      issues: [{ code: 'support-target-duplicate', message: '同一结点上有多个支座', severity: 'error', subject: 5 }],
      analysisBlocked: false,
    },
  })
  // 副本：调用方之后改数组不应改变已投递的事件。
  invalidated.push('element:3')
  issues.push({ code: 'nodal-load-conflict', message: '同结点重复施荷', severity: 'error' })
  assert.deepEqual(serialized.data.invalidated, ['member:12', 'result'])
  assert.equal(serialized.data.issues.length, 1)
  assertJsonSafe(serialized)

  // 畸形载荷：缺 invalidated / issues 时给空数组，而不是让下游拿到 undefined；
  // 缺 analysisBlocked 时**不能**默认 false——"不知道能不能分析"按禁止分析处理。
  // 断言依据：事件来自外部上下文，运行时形状不受类型系统约束；这里就是测这条边界。
  const malformed = { invalidated: undefined, issues: undefined } as unknown as StructDocumentChangedPayload
  assert.deepEqual(serializeDocumentChanged(malformed), {
    invalidated: [],
    issues: [],
    analysisBlocked: true,
  })
})

test('事件载荷：issues 逐条校验，形状不对的条目丢弃而不是伪造成一条问题', () => {
  // 运行时形状不受类型约束：null、缺 code、未知 severity 都无法表示成 DocumentIssue，
  // 宁可少一条也不能造出一个下游会当成稳定错误码的假条目。
  const payload = {
    invalidated: [],
    issues: [
      { code: 'a', message: '好的', severity: 'warning', subject: 'member:1' },
      null,
      { code: 'b', message: '缺 severity' },
      { code: 3, message: '坏 code', severity: 'error' },
      { code: 'c', message: '未知级别', severity: 'fatal' },
    ],
  } as unknown as StructDocumentChangedPayload

  assert.deepEqual(serializeDocumentChanged(payload).issues, [
    { code: 'a', message: '好的', severity: 'warning', subject: 'member:1' },
  ])
})

test('事件载荷：result-changed 只带元数据，不含 Float64Array 与 result 主体', () => {
  const payload: StructResultChangedPayload = { run: sampleRun() }
  const serialized = {
    event: STRUCT_EVENT_NAMES.resultChanged,
    data: serializeResultChanged(payload),
  }

  assert.equal(serialized.event, 'struct/result-changed')
  assert.deepEqual(serialized.data, {
    inputHash: '0123abcd',
    solverId: 'stub-solver',
    dofs: 6,
    elapsedMs: 1.5,
    ranAt: '2026-01-01T00:00:01.000Z',
  })
  assert.equal('result' in serialized.data, false, '事件通道不重复传几百 KB 的位移')
  assertJsonSafe(serialized)
})

test('事件 Hub：扇出、单个订阅者抛错不影响其他、解除订阅生效', () => {
  const hub = new StructEventHub()
  const received: string[] = []
  const disposeBroken = hub.subscribe(() => {
    throw new Error('这个订阅者坏了')
  })
  const disposeGood = hub.subscribe((event) => {
    received.push(event.event)
  })

  assert.equal(hub.size, 2)
  // `console.error` 是预期输出（隔离策略），这里不拦截；只看其余订阅者收到没有。
  assert.equal(
    hub.publish({
      event: STRUCT_EVENT_NAMES.documentChanged,
      data: { invalidated: [], issues: [], analysisBlocked: false },
    }),
    1,
  )
  assert.deepEqual(received, ['struct/document-changed'])

  disposeBroken()
  disposeGood()
  assert.equal(hub.size, 0)
  assert.equal(
    hub.publish({ event: STRUCT_EVENT_NAMES.resultChanged, data: {
      inputHash: 'x',
      solverId: 's',
      dofs: 6,
      elapsedMs: 1,
    } }),
    0,
  )
})

/**
 * 一个最小的 Cordis 风格事件源：只实现 `on`，供事件桥用例驱动。
 *
 * 用类而不是对象字面量：`StructEventSource` 的两条重载需要类的方法重载语法；
 * 对象字面量里写重载会被解析器拒绝。
 */
class FakeStructEventSource implements StructEventSource {
  readonly #documentListeners = new Set<(payload: StructDocumentChangedPayload) => void>()
  readonly #resultListeners = new Set<(payload: StructResultChangedPayload) => void>()

  on(
    event: 'struct/document-changed',
    listener: (payload: StructDocumentChangedPayload) => void,
  ): () => unknown
  on(
    event: 'struct/result-changed',
    listener: (payload: StructResultChangedPayload) => void,
  ): () => unknown
  on(event: string, listener: (payload: never) => void): () => unknown {
    // 断言依据：`bridgeStructEvents` 只按这两个事件名调用 `on`；命名分支保证
    // listener 与载荷类型一一对应，重载已把调用侧约束住，这里只做存储。
    if (event === STRUCT_EVENT_NAMES.documentChanged) {
      const typed = listener as unknown as (payload: StructDocumentChangedPayload) => void
      this.#documentListeners.add(typed)
      return () => this.#documentListeners.delete(typed)
    }
    const typed = listener as unknown as (payload: StructResultChangedPayload) => void
    this.#resultListeners.add(typed)
    return () => this.#resultListeners.delete(typed)
  }

  emitDocument(payload: StructDocumentChangedPayload): void {
    for (const listener of [...this.#documentListeners]) listener(payload)
  }

  emitResult(payload: StructResultChangedPayload): void {
    for (const listener of [...this.#resultListeners]) listener(payload)
  }

  get size(): number {
    return this.#documentListeners.size + this.#resultListeners.size
  }
}

/** 造一个假事件源（与上面的类同义，保留函数形式让用例读起来短）。 */
function createFakeEventSource(): FakeStructEventSource {
  return new FakeStructEventSource()
}

test('事件桥：Cordis 风格事件按名接到 Hub，载荷是序列化元数据；解除后不再投递', () => {
  const fixture = createFakeEventSource()
  const hub = new StructEventHub()
  const events: string[] = []
  hub.subscribe((event) => {
    events.push(`${event.event}:${JSON.stringify(event.data)}`)
  })
  const detach = bridgeStructEvents(fixture, hub)

  fixture.emitDocument({ invalidated: ['member:12'], issues: [], analysisBlocked: false })
  fixture.emitResult({ run: sampleRun() })
  assert.deepEqual(events, [
    'struct/document-changed:{"invalidated":["member:12"],"issues":[],"analysisBlocked":false}',
    'struct/result-changed:{"inputHash":"0123abcd","solverId":"stub-solver","dofs":6,"elapsedMs":1.5,"ranAt":"2026-01-01T00:00:01.000Z"}',
  ])

  detach()
  fixture.emitDocument({ invalidated: ['result'], issues: [], analysisBlocked: false })
  fixture.emitResult({ run: sampleRun() })
  assert.equal(events.length, 2, '解除订阅后不应再收到事件')
  assert.equal(fixture.size, 0)
})

/* ───────────────────────────── 真机求解 ───────────────────────────── */

test('真机：门式刚架求解后的快照含普通数组结果，stale=false，数值与装配基准一致', { skip: FEMRS_SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  const workbench = createTestWorkbench(modulePath)
  workbench.open(portalFrameDocument())
  const run = await workbench.run()
  const snapshot = buildStructSnapshot(workbench)

  assert.equal(snapshot.stale, false)
  assert.equal(snapshot.run?.inputHash, run.inputHash)
  assert.equal(snapshot.run?.dofs, 6)
  assert.equal(snapshot.documentError, null)
  assertJsonSafe(snapshot)

  const displacements = displacementsOf(snapshot.run, '恒载')
  let maxU = 0
  for (const value of displacements) maxU = Math.max(maxU, Math.abs(value))
  // 装配基准（src/assembly.test.ts，Timoshenko 时代）：portal-frame/恒载 max|u| = 1.0743182448e-3 m。
  // 比 Euler–Bernoulli 时代（1.015246e-3）大 5.82%：内核默认含剪切变形（φ = 12EI/(G·As·L²)）。
  // 反力不变（见 assembly.test.ts 的基准注释）：剪切只加柔度，不改静力平衡。
  assert.ok(
    Math.abs(maxU - 1.0743182448e-3) <= 1e-9,
    `位移最大值应与会话基准一致，实际 ${maxU}`,
  )

  const restored = throughJson(snapshot)
  assert.deepEqual(displacementsOf(restored.run, '恒载'), withoutNegativeZero(displacements))
})

test('真机：快照的 localEndForces 与 /api/solve 逐字段相同；门式刚架 4 段 frame3d，内力列不再是 —', { skip: FEMRS_SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  const workbench = createTestWorkbench(modulePath)
  // 与 `POST /api/solve {"workspace":"portal-frame"}` 走同一条服务端路径：
  // 打开 → 求解 → 缓存，响应里的 cases 由 `solve.ts` 序列化。
  const solved = await solveRequest(workbench, { workspace: 'portal-frame' })
  // 快照读的是**同一份**缓存结果（`service.result()`），序列化由 `struct-snapshot.ts`
  // 完成——两条通道只共用 `end-forces.ts` 一条规则，不允许有任何差异。
  const snapshot = buildStructSnapshot(workbench)
  assert.equal(snapshot.stale, false)
  assert.ok(snapshot.run !== undefined, '求解后快照必须带 run')
  assert.equal(snapshot.run.inputHash, solved.inputHash)
  assertJsonSafe(snapshot)
  const restored = throughJson(snapshot)
  assert.ok(restored.run !== undefined)

  // 门式刚架 = 4 根构件、各 1 个常截面 frame3d 单元。求解/快照只带工况；
  // 组合按需派生，不在快照与求解响应里。
  assert.deepEqual(
    [...Object.keys(solved.cases), ...Object.keys(solved.combinations)],
    ['恒载', '风载'],
  )
  const solvedAll = new Map<string, { name: string; localEndForces?: SolvedLocalEndForces }>()
  for (const [name, entry] of Object.entries(solved.cases)) {
    if (isStaticLikeCase(entry)) solvedAll.set(name, { ...entry, name })
  }
  const snapshotAll = new Map<string, SerializedCaseResult>()
  for (const [name, entry] of Object.entries(snapshot.run.result.cases)) {
    if (isStaticLikeCase(entry)) snapshotAll.set(name, entry)
  }
  // 快照只带工况；组合的端力由客户端按需取，不在这里对拍。
  const restoredAll = new Map<string, SerializedCaseResult>()
  for (const [name, entry] of Object.entries(restored.run.result.cases)) {
    if (isStaticLikeCase(entry)) restoredAll.set(name, entry)
  }
  for (const [name, entry] of Object.entries(restored.run.result.combinations)) {
    if ((entry as { readonly kind?: unknown }).kind === 'envelope') continue
    restoredAll.set(name, entry as SerializedCaseResult)
  }
  for (const [name, solvedCase] of solvedAll) {
    const expected = solvedCase.localEndForces
    assert.ok(expected !== undefined, `工况 ${name}：/api/solve 响应里没有端力`)

    // ① JSON 之前，逐个字段完全相等（值、CSR 偏移、单元 id、口径、类型）。
    const rawCase: SerializedCaseResult | undefined = snapshotAll.get(name)
    assert.ok(rawCase !== undefined, `工况 ${name}：快照里没有这个工况`)
    const raw: SolvedLocalEndForces | undefined = rawCase.localEndForces
    assert.ok(raw !== undefined, `工况 ${name}：快照把端力丢了（构件表就会永远显示 —）`)
    assert.deepEqual(raw, expected, `工况 ${name}：快照与 /api/solve 的端力表不一致`)

    // ② JSON 之后（浏览器真正拿到的形状）：仍然是数组，且 CSR 末项自洽。
    const json: SolvedLocalEndForces | undefined = restoredAll.get(name)?.localEndForces
    assert.ok(json !== undefined)
    assert.ok(Array.isArray(json.values), 'values 必须是普通数组，不能是 {"0":…}')
    assert.ok(Array.isArray(json.offsets))
    assert.ok(Array.isArray(json.elementIds))
    assert.deepEqual(json.offsets, expected.offsets)
    assert.deepEqual(json.elementIds, expected.elementIds)
    assert.deepEqual(json.bases, expected.bases)
    assert.deepEqual(json.types, expected.types)
    // 负零过不了 JSON（`JSON.stringify(-0) === "0"`），比对前归一；这不是数值被改。
    assert.deepEqual(json.values, withoutNegativeZero(expected.values))

    // 端力表形状：4 段、每段一个 frame3d 单元、offsets 末项 = values.length。
    assert.equal(json.elementIds.length, 4)
    assert.deepEqual(json.types, ['frame3d', 'frame3d', 'frame3d', 'frame3d'])
    assert.equal(json.offsets.length, json.elementIds.length + 1)
    assert.equal(json.offsets[json.offsets.length - 1], json.values.length)

    // ③ 客户端真实读取函数能切出 4 段 12 元组（frame3d 局部口径）。
    const table = readEndForceTable(json)
    assert.ok(table !== undefined)
    if (table === undefined || 'problem' in table) {
      assert.fail(`客户端不认识快照里的端力表：${JSON.stringify(table)}`)
    }
    assert.equal(table.segments.length, 4)
    for (const segment of table.segments) {
      assert.equal(segment.values.length, 12, `单元 ${segment.elementId} 不是 frame3d 12 元组`)
      assert.equal(segment.basis, 'local')
      assert.equal(segment.type, 'frame3d')
    }
  }

  // ④ 构件表的内力列（N / V_y / M_z）不再显示 `—`：用客户端真实汇总函数 +
  //    快照里的构件→单元映射跑一遍。这里只验证"读得到数"，不假设每根构件的
  //    竖弯分量都落在某个固定下标上——局部轴随构件方向变（口径由逐单元
  //    `bases`/`types` 与内核的局部元组语义给出），换个方向就不再是同一分量。
  assert.ok(snapshot.memberToElements !== undefined, '快照缺构件→单元映射，内力列仍会显示 —')
  const memberToElements = new Map(
    Object.entries(snapshot.memberToElements).map(([memberId, elementIds]) => [
      Number(memberId),
      [...elementIds],
    ]),
  )
  for (const memberId of [1, 2, 3, 4]) {
    const forces = summarizeMemberForces(
      staticCaseOfRun(restored.run, '恒载')?.localEndForces,
      memberToElements,
      memberId,
    )
    assert.ok(forces !== undefined, `构件 ${memberId} 的内力读不到（仍会显示 —）`)
    if ('problem' in forces) assert.fail(`构件 ${memberId} 的内力列仍会显示 —：${forces.problem}`)
    for (const [name, value] of Object.entries(forces)) {
      assert.ok(Number.isFinite(value), `构件 ${memberId} 的 ${name} 不是有限数：${value}`)
    }
  }
  // 门式刚架恒载跨中 60 kN：两根柱的固定端必然有端弯矩（M_w 非零），
  // 说明读到的不是一张全零表。
  for (const memberId of [1, 4]) {
    const forces = summarizeMemberForces(
      staticCaseOfRun(restored.run, '恒载')?.localEndForces,
      memberToElements,
      memberId,
    )
    assert.ok(forces !== undefined)
    if ('problem' in forces) assert.fail(forces.problem)
    assert.ok(forces.Mw > 0, `构件 ${memberId} 的 M_w 应大于零（恒载跨中 60 kN）`)
  }
})

test('真机：编辑文档 → stale=true 且结果清空；再 run → stale=false（事件按序发出）', { skip: FEMRS_SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  const events: string[] = []
  const workbench = createTestWorkbench(modulePath, {
    emitDocumentChanged: (payload) => events.push(`document:${payload.invalidated.length}`),
    emitResultChanged: (result) => events.push(`result:${result.inputHash}`),
  })

  workbench.open(portalFrameDocument())
  const firstRun = await workbench.run()
  events.length = 0

  // 改梁截面（300×600 → 300×650）：派生 IR 变，inputHash 随之变化。
  workbench.edit((store) => {
    // B1 用的是 sec-2（300×600）；改成 300×650 后派生 IR 与 inputHash 都会变。
    store.updateFrameSection(
      'sec-2',
      rectFrameSection('sec-2', '截面 300×650', 'mat-1', 0.3, 0.65),
    )
  })

  const stale = buildStructSnapshot(workbench)
  assert.equal(stale.stale, true)
  assert.equal(stale.run, undefined)
  assert.match(stale.resultError ?? '', /过期/)
  assert.equal(stale.checks, undefined)
  assert.deepEqual(stale.documentIssues, [], '改截面参数没把文档改坏，快照里的问题清单应为空')
  assert.equal(events[0]?.startsWith('document:'), true, `编辑后应先发 document-changed，实际 ${events.join('、')}`)

  const secondRun = await workbench.run()
  const fresh = buildStructSnapshot(workbench)
  assert.equal(fresh.stale, false)
  assert.ok(fresh.run !== undefined)
  assert.equal(events.some((event) => event.startsWith('result:')), true, '重算后应发 result-changed')
  assert.notEqual(secondRun.inputHash, firstRun.inputHash, '改了截面，inputHash 必须变')
  assert.equal(fresh.run?.inputHash, secondRun.inputHash)
})


/* ────────────────────── P3：状态表 / 问题表下发 ────────────────────── */

test('快照：工况状态表与问题表原样下发（JSON 安全），工况树与结果选择器靠它过滤', () => {
  const base = sampleRun()
  const run: AnalysisRun = {
    ...base,
    result: {
      ...base.result,
      statuses: { 恒载: 'finished', 风载: 'could-not-start' },
      problems: {
        风载: {
          status: 'could-not-start',
          code: 'predecessor-not-finished',
          message: '风载的前置 恒载 当前状态是 not-run。',
        },
      },
    },
  }
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      documentIssues: () => [],
      result: () => run,
      stale: false,
    }),
  )
  assert.deepEqual(snapshot.run?.result.statuses, {
    恒载: 'finished',
    风载: 'could-not-start',
  })
  assert.equal(
    snapshot.run?.result.problems['风载']?.message,
    '风载的前置 恒载 当前状态是 not-run。',
  )
  // 两条通道（快照 / /api/solve）字段同名同义；JSON 往返后仍能读到。
  const roundTripped = throughJson(snapshot)
  assert.equal(roundTripped.run?.result.statuses['风载'], 'could-not-start')
  assert.equal(roundTripped.run?.result.problems['风载']?.code, 'predecessor-not-finished')
  assertJsonSafe(snapshot)
})

test('快照：statuses 键名是 "__proto__" 时仍是自有数据，不污染原型链', () => {
  const base = sampleRun()
  const statuses: Record<string, CaseStatus> = {}
  Object.defineProperty(statuses, '__proto__', {
    value: 'finished',
    enumerable: true,
    configurable: true,
    writable: true,
  })
  const run: AnalysisRun = {
    ...base,
    result: { ...base.result, statuses, problems: {} },
  }
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      documentIssues: () => [],
      result: () => run,
      stale: false,
    }),
  )
  const serialized = snapshot.run?.result.statuses
  assert.ok(serialized !== undefined)
  assert.equal(Object.hasOwn(serialized, '__proto__'), true)
  assert.equal(Object.getPrototypeOf(serialized), Object.prototype)
})

test('快照：CaseResult.autoConstrained 转普通数组下发（纯板/纯膜诊断）', () => {
  const base = sampleRun()
  const run = sampleRun({
    result: {
      ...base.result,
      cases: {
        恒载: {
          kind: 'static',
          result: {
            displacements: new Float64Array([0, 0, 0.001, 0, 0, 0]),
            reactions: new Float64Array([0, 0, 1, 0, 0, 0]),
            autoConstrained: [0, 1, 5],
          },
        },
      },
    },
  })
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => buildWorkspace('plate').document,
      result: () => run,
      stale: false,
      runChecks: () => [],
    }),
  )
  assert.deepEqual(
    staticCaseOfRun(snapshot.run, '恒载')?.autoConstrained,
    [0, 1, 5],
    'TypedArray / readonly 数组都要在传输边界转成普通数组；UI 据此显示自动约束诊断',
  )
})

test('快照：sectionSummaries 覆盖 v8 三族（工作台数据源也带截面摘要，P1-D 可直接消费）', () => {
  const document = portalFrameDocument()
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => document,
      documentIssues: () => [],
      stale: false,
      checkSpecs: () => [],
      runChecks: () => [],
    }),
  )
  const summaries = snapshot.sectionSummaries
  assert.ok(summaries !== undefined, '有文档时必须给 sectionSummaries（不是缺省）')
  const frameIds = new Set(document.frameSections.map((section) => section.id))
  const surfaceIds = new Set(document.surfaceSections.map((section) => section.id))
  const solidIds = new Set(document.solidSections.map((section) => section.id))
  for (const summary of summaries) {
    const ids =
      summary.family === 'frame'
        ? frameIds
        : summary.family === 'surface'
          ? surfaceIds
          : solidIds
    assert.ok(ids.has(summary.id), `${summary.id} 必须在同族 sections 里`)
    // 摘要里的材料引用必须指向文档材料（不编名字、不丢悬空）。
    for (const materialId of summary.materialIds) {
      assert.ok(
        document.materials.some((material) => material.id === materialId),
        `${summary.id} 引用了不存在的材料 ${materialId}`,
      )
    }
    if (summary.family === 'solid') {
      assert.deepEqual(summary.parts, [], '体块截面没有 parts')
      assert.equal(summary.derived, undefined, '体块没有派生量')
    }
  }
  // 与 /api/state 同一份实现：三族摘要的 id 不重号。
  assert.equal(new Set(summaries.map((summary) => summary.id)).size, summaries.length)
  // 传输边界仍 JSON 安全（摘要里没有函数 / TypedArray）。
  assertJsonSafe(snapshot)
})

test('快照：没有文档时 sectionSummaries 为 undefined（缺与空是两件事）', () => {
  const snapshot = buildStructSnapshot(
    fakeAnalysisService({
      document: () => {
        throw new Error('尚未打开文档')
      },
    }),
  )
  assert.equal(snapshot.document, null)
  assert.equal(snapshot.sectionSummaries, undefined)
})
