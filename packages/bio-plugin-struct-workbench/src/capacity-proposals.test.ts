import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentV8CoordinateSource,
  FrameSection,
  ProjectDocumentV8,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'
import type { StructModelStore } from '@building-in-one/bio-struct-model'

import { PlasticHingeCapacityRegistryImpl } from './services.ts'
import type {
  PlasticHingeCapacityProposal,
  PlasticHingeCapacityProvider,
  PlasticHingeCapacityReport,
  StructDocumentChangedPayload,
} from './services.ts'
import { StructWorkbench } from './workbench.ts'

/**
 * `fillPlasticHinges` / `plasticHingeProposals` 的**编排语义**（不依赖具体规范）：
 *
 *  - 提供者是纯函数：workbench 只按 id 取用，不认识任何规范；
 *  - 只写 `unset` / `differs`，`consistent` 进 `skipped`；
 *  - 写入是一次 `edit()`：命令栈 +1、一次撤销全撤；
 *  - `problems` 非空 → 一条都不写；
 *  - 没有提供者时：只读路径返回空 + 可读说明，写入路径显式失败。
 *
 * 具体 GB 50017 数值在 `bio-plugin-norm-cn/src/capacity-proposals.test.ts`；
 * 真机端到端在 norm-cn 的 e2e。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

const SECTION: FrameSection = {
  id: 'sec-11',
  name: 'HW300×300',
  family: 'frame',
  kind: 'uniform',
  parts: [
    {
      id: 'part-1',
      role: 'steel',
      materialId: 'mat-2',
      shape: 'I',
      height: 0.3,
      flangeWidth: 0.3,
      webThickness: 0.01,
      flangeThickness: 0.015,
      bottomFlangeWidth: 0.3,
      bottomFlangeThickness: 0.015,
    },
  ],
}

// v8 材料对象：E kPa、density kN/m³（ADR-0059 §1）。
const STEEL: StructMaterial = {
  id: 'mat-2',
  name: '结构钢',
  kind: 'steel',
  elastic: { E: 2.06e8, nu: 0.3, density: 78.5 },
}

const CAPACITY = { myI: 5.1998625e5, mzI: 2.4202125e5, myJ: 5.1998625e5, mzJ: 2.4202125e5 } as const

function document(): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '容量提案编排测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    members: [
      { id: 1, kind: 'frame', name: 'B1', sectionId: SECTION.id, points: [[0, 0, 0], [6, 0, 0]] },
      { id: 2, kind: 'frame', name: 'B2', sectionId: SECTION.id, points: [[0, 3, 0], [6, 3, 0]] },
      { id: 3, kind: 'frame', name: 'C1', sectionId: SECTION.id, points: [[0, 0, 0], [0, 3, 0]] },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [STEEL],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  return documentV8FromCoordinates(source).document
}

function proposal(
  memberId: number,
  status: PlasticHingeCapacityProposal['status'],
  existing?: PlasticHingeCapacityProposal['existing'],
): PlasticHingeCapacityProposal {
  return {
    memberId,
    memberName: `M${memberId}`,
    sectionName: SECTION.name,
    grade: 'Q355',
    capacity: CAPACITY,
    status,
    ...(existing === undefined ? {} : { existing }),
  }
}

function report(overrides: Partial<PlasticHingeCapacityReport> = {}): PlasticHingeCapacityReport {
  return { proposals: [], notes: [], problems: [], ...overrides }
}

function stubProvider(
  id: string,
  produce: PlasticHingeCapacityReport | (() => PlasticHingeCapacityReport),
): PlasticHingeCapacityProvider {
  return {
    id,
    label: `提供者 ${id}`,
    code: 'TEST-CODE',
    codeVersion: '2026',
    propose: () => (typeof produce === 'function' ? produce() : produce),
  }
}

interface Harness {
  readonly workbench: StructWorkbench
  readonly registry: PlasticHingeCapacityRegistryImpl
  readonly documentChanged: StructDocumentChangedPayload[]
}

function harness(providers: readonly PlasticHingeCapacityProvider[] = []): Harness {
  const registry = new PlasticHingeCapacityRegistryImpl()
  for (const provider of providers) registry.register(provider)
  const documentChanged: StructDocumentChangedPayload[] = []
  const workbench = new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    plasticHingeCapacities: registry,
    emitDocumentChanged: (payload) => {
      documentChanged.push(payload)
    },
    emitResultChanged: () => {},
  })
  return { workbench, registry, documentChanged }
}

/** 拿到底层 store（只为断言撤销与命令栈；生产代码里由编排层持有）。 */
function storeOf(workbench: StructWorkbench): StructModelStore {
  let store: StructModelStore | undefined
  workbench.edit((editable) => {
    store = editable
  })
  if (store === undefined) throw new Error('夹具错误：拿不到 store')
  return store
}

function errorMessage(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('预期抛错，但没有抛')
}

test('回填：全部 consistent → filled 为空，不占撤销步、不发编辑事件', () => {
  const { workbench, documentChanged } = harness([
    stubProvider('gb-test', {
      proposals: [proposal(1, 'consistent', CAPACITY)],
      notes: [],
      problems: [],
    }),
  ])
  workbench.open(document())
  const store = storeOf(workbench)
  const commandsBefore = store.commands.size
  const eventsBefore = documentChanged.length
  const result = workbench.fillPlasticHinges('gb-test')
  assert.deepEqual(result.filled, [])
  assert.equal(result.skipped.length, 1)
  assert.equal(store.commands.size, commandsBefore, '无写入不占撤销步')
  assert.equal(documentChanged.length, eventsBefore, '无写入不发编辑事件')
})

/* ───────────────────── 只读提案：没有提供者 ───────────────────── */

test('没有装配提供者：plasticHingeProposals 返回空 + 可读 note，不抛错', () => {
  const { workbench } = harness()
  workbench.open(document())
  const result = workbench.plasticHingeProposals()
  assert.deepEqual(result.proposals, [])
  assert.deepEqual(result.problems, [])
  assert.equal(result.provider, undefined)
  assert.match(result.notes.join('\n'), /没有装配任何塑性铰容量提供者/)
  assert.match(result.notes.join('\n'), /bio-plugin-norm-cn/)
})

test('没有装配提供者：fillPlasticHinges 显式失败（不静默返回空成功）', () => {
  const { workbench } = harness()
  workbench.open(document())
  assert.throws(
    () => workbench.fillPlasticHinges(),
    /没有装配任何塑性铰容量提供者.*bio-plugin-norm-cn/,
  )
})

test('登记多个提供者却没指定 providerId：只读给 note、写入显式失败并列出 id', () => {
  const { workbench } = harness([
    stubProvider('a', report()),
    stubProvider('b', report()),
  ])
  workbench.open(document())

  const read = workbench.plasticHingeProposals()
  assert.deepEqual(read.proposals, [])
  assert.match(read.notes.join('\n'), /登记了 2 个塑性铰容量提供者/)
  assert.match(read.notes.join('\n'), /"a"/)
  assert.match(read.notes.join('\n'), /"b"/)

  assert.throws(() => workbench.fillPlasticHinges(), /请用 providerId 指定用哪套规范/)

  const picked = workbench.plasticHingeProposals({ providerId: 'a' })
  assert.equal(picked.provider?.id, 'a')
  assert.throws(() => workbench.fillPlasticHinges('nope'), /塑性铰容量提供者 "nope" 未登记/)
})

/* ───────────────────── 只读提案：透传 ───────────────────── */

test('plasticHingeProposals：透传 proposals / notes / problems 与提供者溯源', () => {
  const { workbench } = harness([
    stubProvider('gb-test', {
      proposals: [proposal(1, 'unset')],
      notes: ['构件 2：材料没有显式牌号'],
      problems: [],
    }),
  ])
  workbench.open(document())
  const result = workbench.plasticHingeProposals({ gradeByMaterial: { 2: 'Q355' } })
  assert.deepEqual(result.proposals, [proposal(1, 'unset')])
  assert.deepEqual(result.notes, ['构件 2：材料没有显式牌号'])
  assert.deepEqual(result.problems, [])
  assert.deepEqual(result.provider, {
    id: 'gb-test',
    label: '提供者 gb-test',
    code: 'TEST-CODE',
    codeVersion: '2026',
  })
})

test('provider 在 propose 中抛错 → 包装成可操作错误（含 provider id 与契约说明）', () => {
  const { workbench } = harness([
    stubProvider('boom', () => {
      throw new Error('内部炸了')
    }),
  ])
  workbench.open(document())
  assert.throws(
    () => workbench.plasticHingeProposals({ providerId: 'boom' }),
    /提供者 "boom"（提供者 boom）在 propose 中抛错：内部炸了.*纯函数/,
  )
  assert.throws(() => workbench.fillPlasticHinges('boom'), /在 propose 中抛错/)
})

/* ───────────────────── 回填 ───────────────────── */

test('回填：只写 unset + differs，consistent 进 skipped；一次撤销全撤', () => {
  const { workbench } = harness([
    stubProvider('gb-test', {
      proposals: [
        proposal(1, 'unset'),
        proposal(2, 'differs', { myI: 1, mzI: 2, myJ: 1, mzJ: 2 }),
        proposal(3, 'consistent', CAPACITY),
      ],
      notes: ['提供者说明：构件 3 已一致'],
      problems: [],
    }),
  ])
  const doc = document()
  workbench.open(doc)
  const store = storeOf(workbench)
  const commandsBefore = store.commands.size
  const snapshotBefore = workbench.document()

  const result = workbench.fillPlasticHinges('gb-test')
  assert.deepEqual(result.filled, [1, 2])
  assert.deepEqual(result.skipped.map((item) => item.memberId), [3])
  assert.match(result.skipped[0]?.reason ?? '', /一致/)
  assert.equal(store.commands.size, commandsBefore + 1, '一批回填 = 一个撤销步')
  assert.ok(result.notes.includes('提供者说明：构件 3 已一致'), '提供者 notes 原样带出')

  const after = workbench.document()
  for (const id of [1, 2]) {
    const member = after.members.find((candidate) => candidate.id === id)
    assert.deepEqual(member?.plasticHinge, {
      i: { my: CAPACITY.myI, mz: CAPACITY.mzI },
      j: { my: CAPACITY.myJ, mz: CAPACITY.mzJ },
    })
  }
  assert.equal(after.members.find((candidate) => candidate.id === 3)?.plasticHinge, undefined)

  assert.equal(store.undo(), true)
  assert.deepEqual(workbench.document().members, snapshotBefore.members, '一次撤销全撤')
})

test('回填：已有容量被覆盖时 notes 记录"旧值 → 新值"，并保留 alpha', () => {
  const doc = document()
  const withAlpha: ProjectDocumentV8 = {
    ...doc,
    members: doc.members.map((member) =>
      member.id === 2
        ? {
            ...member,
            plasticHinge: {
              i: { my: 1e5, mz: 2e4 },
              j: { my: 1e5, mz: 2e4 },
              alpha: 0.02,
            },
          }
        : member,
    ),
  }
  const { workbench } = harness([
    stubProvider('gb-test', {
      proposals: [
        proposal(2, 'differs', { myI: 1e5, mzI: 2e4, myJ: 1e5, mzJ: 2e4 }),
      ],
      notes: [],
      problems: [],
    }),
  ])
  workbench.open(withAlpha)
  const result = workbench.fillPlasticHinges('gb-test')

  const note = result.notes.join('\n')
  assert.match(note, /构件 2（M2）已有容量被覆盖/)
  assert.match(note, /i 端 my 100000 → 519986\.25/)
  assert.match(note, /j 端 my 100000 → 519986\.25/)

  const member = workbench.document().members.find((candidate) => candidate.id === 2)
  assert.deepEqual(member?.plasticHinge, {
    i: { my: CAPACITY.myI, mz: CAPACITY.mzI },
    j: { my: CAPACITY.myJ, mz: CAPACITY.mzJ },
    alpha: 0.02,
  })
})

test('回填：problems 非空 → 抛错，一条都不写、不占撤销步', () => {
  const { workbench } = harness([
    stubProvider('gb-test', {
      proposals: [proposal(1, 'unset')],
      notes: [],
      problems: ['构件 2 的 plasticHinge.i.my 不是正数'],
    }),
  ])
  workbench.open(document())
  const store = storeOf(workbench)
  const commandsBefore = store.commands.size

  const error = errorMessage(() => workbench.fillPlasticHinges('gb-test'))
  assert.match(error, /未写入任何容量/)
  assert.match(error, /构件 2 的 plasticHinge\.i\.my 不是正数/)
  assert.equal(store.commands.size, commandsBefore, '失败的批量不占撤销步')
  assert.equal(
    workbench.document().members.find((candidate) => candidate.id === 1)?.plasticHinge,
    undefined,
  )
})

test('回填：provider 违约修改传入文档，不污染写入内容', () => {
  const { workbench } = harness([
    {
      id: 'mutating',
      label: '会改参数的提供者',
      code: 'TEST',
      codeVersion: '1',
      propose: (doc) => {
        const member = doc.members[0]
        if (member !== undefined) {
          // 违约：直接改传入的文档（workbench 必须传副本，改不到仓库）。
          const mutable = member as unknown as { name: string }
          mutable.name = '被提供者改坏'
        }
        return { proposals: [proposal(1, 'unset')], notes: [], problems: [] }
      },
    },
  ])
  workbench.open(document())
  workbench.fillPlasticHinges('mutating')
  const member = workbench.document().members.find((candidate) => candidate.id === 1)
  assert.equal(member?.name, 'B1', '写入内容取自仓库快照，不带提供者的改动')
})

test('回填：只设一端（differs）→ 补齐两端，旧值只有已声明的那端出现在 notes', () => {
  const doc = document()
  const partial: ProjectDocumentV8 = {
    ...doc,
    members: doc.members.map((member) =>
      member.id === 1
        ? { ...member, plasticHinge: { i: { my: 1e5, mz: 2e4 } } }
        : member,
    ),
  }
  const { workbench } = harness([
    stubProvider('gb-test', {
      proposals: [proposal(1, 'differs', { myI: 1e5, mzI: 2e4 })],
      notes: [],
      problems: [],
    }),
  ])
  workbench.open(partial)
  const result = workbench.fillPlasticHinges('gb-test')
  assert.deepEqual(result.filled, [1])
  assert.match(result.notes.join('\n'), /i 端 my 100000/)
  assert.doesNotMatch(result.notes.join('\n'), /j 端 my 100000/)
  const member = workbench.document().members.find((candidate) => candidate.id === 1)
  assert.deepEqual(member?.plasticHinge, {
    i: { my: CAPACITY.myI, mz: CAPACITY.mzI },
    j: { my: CAPACITY.myJ, mz: CAPACITY.mzJ },
  })
})

test('回填：提供者给出文档里不存在的 memberId → 进 skipped，不写', () => {
  const { workbench } = harness([
    stubProvider('gb-test', {
      proposals: [proposal(99, 'unset')],
      notes: [],
      problems: [],
    }),
  ])
  workbench.open(document())
  const store = storeOf(workbench)
  const commandsBefore = store.commands.size
  const result = workbench.fillPlasticHinges('gb-test')
  assert.deepEqual(result.filled, [])
  assert.equal(result.skipped[0]?.memberId, 99)
  assert.match(result.skipped[0]?.reason ?? '', /找不到对应构件/)
  assert.equal(store.commands.size, commandsBefore)
})
