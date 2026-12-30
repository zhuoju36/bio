import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  DocumentMemberV8,
  LoadPatternV7,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type { MemberV8Definition, StructModelStore } from '@building-in-one/bio-struct-model'
import type { LoadService } from './loads.ts'
import { u2fConvertRequest } from './u2f-convert-api.ts'

function fixtureDocument(): ProjectDocumentV8 {
  // 两个梁围成的 4×4 区域虚面（face 3 纯导荷面 + 到框架荷载；face 4 另有到壳荷载冲突）
  return {
    formatVersion: 8,
    conventions: '2026-09-01',
    guid: 'u2f-convert-api-test',
    name: 'U2F 转换 API 测试',
    units: { length: 'm', force: 'N' },
    nextId: 20,
    materials: [{ id: 'm1', name: 'Q355', E: 2.06e8, nu: 0.3, density: 7850, kind: 'steel' }],
    frameSections: [],
    surfaceSections: [
      { id: 's-none', name: 'A-WM1', materialId: 'm1', thickness: 0.0001 },
      { id: 's-shell', name: 'SHELL', materialId: 'm1', thickness: 0.2 },
    ],
    solidSections: [],
    cableSections: [],
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [4, 4, 0] },
      { id: 4, coords: [0, 4, 0] },
    ],
    members: [
      { id: 1, kind: 'frame', sectionId: 'f1', joints: [1, 2] } as unknown as DocumentMemberV8,
      { id: 2, kind: 'frame', sectionId: 'f1', joints: [3, 4] } as unknown as DocumentMemberV8,
      {
        id: 3,
        kind: 'surface',
        sectionId: 's-none',
        joints: [1, 2, 3, 4],
        surface: { behavior: 'shell', thickness: 0.0001 },
      } as unknown as DocumentMemberV8,
      {
        id: 4,
        kind: 'surface',
        sectionId: 's-shell',
        joints: [1, 2, 3, 4],
        surface: { behavior: 'shell', thickness: 0.2 },
      } as unknown as DocumentMemberV8,
    ],
    patterns: [
      {
        id: 1,
        name: 'D',
        kind: 'dead',
        selfWeightMultiplier: 0,
        loads: [
          { kind: 'surface', member: 3, direction: 'gravity', q: 1000, transfer: { target: 'frames', distribution: 'two-way' } },
          { kind: 'surface', member: 4, direction: 'gravity', q: 800, transfer: { target: 'frames' } },
        ],
      },
      {
        id: 2,
        name: 'S',
        kind: 'live',
        selfWeightMultiplier: 0,
        loads: [
          { kind: 'surface', member: 4, direction: 'gravity', q: 500 },
        ],
      },
    ],
    loadCases: [],
    loadCombinations: [],
    groups: [],
  } as unknown as ProjectDocumentV8
}

interface FakeHarness {
  readonly service: LoadService
  readonly stats: { editCalls: number; transactionLabels: string[] }
  document: () => ProjectDocumentV8
  setFailOnMembers: (fail: boolean) => void
}

function makeHarness(initial: ProjectDocumentV8): FakeHarness {
  let doc = initial
  const stats = { editCalls: 0, transactionLabels: [] as string[] }
  let failOnMembers = false
  const store = {
    transaction(label: string, mutate: (s: unknown) => void) {
      stats.transactionLabels.push(label)
      const snapshot = structuredClone(doc)
      try {
        mutate(store)
      } catch (error) {
        doc = snapshot
        throw error
      }
    },
    updatePattern(id: number, definition: Omit<LoadPatternV7, 'id'>) {
      doc = {
        ...doc,
        patterns: doc.patterns.map((p) => (p.id === id ? { ...definition, id } : p)),
      }
    },
    updateMembersV8(updates: readonly { readonly id: number; readonly definition: MemberV8Definition }[]) {
      if (failOnMembers) throw new Error('simulated member update rejection')
      const byId = new Map(updates.map((u) => [u.id, u.definition]))
      doc = {
        ...doc,
        members: doc.members.map((m) => {
          const def = byId.get(m.id)
          return def === undefined ? m : ({ ...def, id: m.id } as DocumentMemberV8)
        }),
      }
    },
  }
  const service: LoadService = {
    document: () => structuredClone(doc),
    edit: (mutate) => {
      stats.editCalls += 1
      mutate(store as unknown as StructModelStore)
    },
  }
  return {
    service,
    stats,
    document: () => doc,
    setFailOnMembers: (fail: boolean) => {
      failOnMembers = fail
    },
  }
}

test('u2fConvertRequest：默认 dryRun 只读预演不写文档、不占撤销步', () => {
  const h = makeHarness(fixtureDocument())
  const snapshot = JSON.stringify(h.document())
  const res = u2fConvertRequest(h.service, undefined)
  assert.equal(res.status, 200)
  assert.equal(res.ok, true)
  assert.equal(res.body['dryRun'], true)
  assert.equal(res.body['changed'], false)
  assert.equal(res.body['wouldChange'], true)
  const summary = res.body['summary'] as { newlyMethodSetCount: number }
  assert.equal(summary.newlyMethodSetCount, 2)
  assert.equal(h.stats.editCalls, 0)
  assert.equal(h.stats.transactionLabels.length, 0)
  assert.equal(JSON.stringify(h.document()), snapshot)
})

test('u2fConvertRequest：dryRun=false 用一层事务一步写入，壳荷载冲突面保留壳刚度', () => {
  const h = makeHarness(fixtureDocument())
  const res = u2fConvertRequest(h.service, { dryRun: false })
  assert.equal(res.status, 200)
  assert.equal(res.ok, true)
  assert.equal(res.body['changed'], true)
  assert.equal(h.stats.editCalls, 1)
  assert.equal(h.stats.transactionLabels.length, 1)

  const doc = h.document()
  const dPattern = doc.patterns.find((p) => p.name === 'D')!
  const dLoads = dPattern.loads as readonly { transfer?: { method?: string } }[]
  assert.equal(dLoads[0]?.transfer?.method, 'u2f')
  assert.equal(dLoads[1]?.transfer?.method, 'u2f')

  // face 3 仅到框架荷载 → 改只导荷；face 4 另有 S 样式 shell 荷载 → 保留壳刚度
  const face3 = doc.members.find((m) => m.id === 3) as unknown as { surface: { behavior: string } }
  const face4 = doc.members.find((m) => m.id === 4) as unknown as { surface: { behavior: string } }
  assert.equal(face3.surface.behavior, 'none')
  assert.equal(face4.surface.behavior, 'shell')
  const summary = res.body['summary'] as { keptShellFaceIds: readonly number[] }
  assert.deepEqual(summary.keptShellFaceIds, [4])
})

test('u2fConvertRequest：转换幂等，已全部转换后 dryRun=false 不再写入也不占撤销步', () => {
  const h = makeHarness(fixtureDocument())
  const first = u2fConvertRequest(h.service, { dryRun: false })
  assert.equal(first.ok, true)
  const snapshot = JSON.stringify(h.document())
  const second = u2fConvertRequest(h.service, { dryRun: false })
  assert.equal(second.status, 200)
  assert.equal(second.body['changed'], false)
  assert.equal(h.stats.editCalls, 1)
  assert.equal(JSON.stringify(h.document()), snapshot)
})

test('u2fConvertRequest：只有显式 dryRun:false（布尔）才写库，字符串 "false" 仍只读', () => {
  const h = makeHarness(fixtureDocument())
  const res = u2fConvertRequest(h.service, { dryRun: 'false' })
  assert.equal(res.status, 200)
  assert.equal(res.body['dryRun'], true)
  assert.equal(h.stats.editCalls, 0)
})

test('u2fConvertRequest：畸形选项与未知 patternNames 返回 4xx 且不抛异常、不写文档', () => {
  const h = makeHarness(fixtureDocument())
  assert.equal(u2fConvertRequest(h.service, [1, 2]).status, 400)
  assert.equal(u2fConvertRequest(h.service, { patternNames: [123] }).status, 400)
  assert.equal(u2fConvertRequest(h.service, { sectionNames: 'D' }).status, 400)
  const unknownPattern = u2fConvertRequest(h.service, { dryRun: false, patternNames: ['NO_SUCH'] })
  assert.equal(unknownPattern.status, 422)
  assert.equal(unknownPattern.ok, false)
  assert.equal(h.stats.editCalls, 0)
})

test('u2fConvertRequest：未打开文档（document() 抛错）返回 400 document-missing 而不抛异常', () => {
  const service: LoadService = {
    document: () => {
      throw new Error('no document open')
    },
    edit: () => {
      throw new Error('should not be called')
    },
  }
  const res = u2fConvertRequest(service, { dryRun: false })
  assert.equal(res.status, 400)
  const err = res.body['error'] as { code: string }
  assert.equal(err.code, 'document-missing')
})

test('u2fConvertRequest：写入子命令失败时返回 422 且事务回滚不留半截修改', () => {
  const h = makeHarness(fixtureDocument())
  const snapshot = JSON.stringify(h.document())
  h.setFailOnMembers(true)
  const res = u2fConvertRequest(h.service, { dryRun: false })
  assert.equal(res.status, 422)
  assert.equal(res.ok, false)
  assert.equal(JSON.stringify(h.document()), snapshot)
})
