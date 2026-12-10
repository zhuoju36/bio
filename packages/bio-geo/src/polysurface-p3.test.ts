/**
 * P266 多重曲面面级编辑文档契约测试：
 *
 *  - `editHistory`（面级编辑溯源）的校验覆盖：合法形态、未知 op、重复面号、
 *    非数组、超过步数上限、缺 sourceId、非对象元素——全部**只报问题不抛**；
 *  - `editHistory` **不是引用**：`refsOf` 不包含它，`sources` 仍算引用，
 *    因此 Split/Explode 可以在同一事务里删除来源对象；
 *  - `resolveSurfaceChain` 把多重曲面当 `brep` 底步骤（S4 偏移/壳复用）；
 *  - `cloneArchDocument` 深拷贝 editHistory（撤销栈不共享可变数组）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cloneArchDocument,
  encodeMesh,
  parseArchDocument,
  refsOf,
  resolveSurfaceChain,
  validateArchDocument,
} from './index.ts'
import type { ArchDocument, GeoObjectDef } from './index.ts'

function baseDocument(objects: readonly unknown[]): unknown {
  return {
    format: 'bio-arch',
    version: 6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects,
    counters: { point: 0, curve: 0, surface: 2, mesh: 1, annotation: 0, layer: 1, block: 0 },
  }
}

const ENCODED = encodeMesh(
  Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
  Uint32Array.from([0, 1, 2, 0, 2, 3]),
  Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
)

const BREP_BASE64 = Buffer.from('fake-brep-p266').toString('base64')

function polySurface(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'polysurface',
    id: 'sf-1',
    layerId: 'ly-1',
    sources: [],
    brep: { codec: 'occt-brep@1', dataBase64: BREP_BASE64 },
    topology: {
      solid: false,
      faces: [
        { area: 0.5, triangleCount: 1 },
        { area: 0.5, triangleCount: 1 },
      ],
      edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIndices: [0, 1] }],
    },
    mesh: { ...ENCODED, triangleCount: 2, vertexCount: 4 },
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
    ...overrides,
  }
}

function errorsFor(objects: readonly unknown[]): string[] {
  const parsed = parseArchDocument(baseDocument(objects))
  if (!parsed.ok) {
    return parsed.issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => `${issue.code}:${issue.path ?? ''}:${issue.message}`)
  }
  return validateArchDocument(parsed.document)
    .filter((issue) => issue.severity === 'error')
    .map((issue) => `${issue.code}:${issue.path ?? ''}:${issue.message}`)
}

function documentOf(objects: readonly unknown[]): ArchDocument {
  const parsed = parseArchDocument(baseDocument(objects))
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.issues.map((issue) => issue.message).join('; '))
  if (!parsed.ok) throw new Error('unreachable')
  return parsed.document
}

test('P266 editHistory：合法形态（含省略 faces）→ 0 错误', () => {
  assert.deepEqual(
    errorsFor([
      polySurface({
        editHistory: [
          { op: 'split', sourceId: 'sf-9', faces: [0] },
          { op: 'extract', sourceId: 'sf-8' },
        ],
      }),
    ]),
    [],
  )
})

test('P266 editHistory：畸形输入只报 geo-polysurface-invalid，不抛异常', () => {
  const cases: readonly { readonly editHistory: unknown; readonly path: string }[] = [
    { editHistory: 'split', path: 'objects[0].editHistory' },
    { editHistory: [null], path: 'objects[0].editHistory[0]' },
    { editHistory: [{ op: 'bogus', sourceId: 'sf-9' }], path: 'objects[0].editHistory[0].op' },
    { editHistory: [{ op: 'split', sourceId: '' }], path: 'objects[0].editHistory[0].sourceId' },
    { editHistory: [{ op: 'split' }], path: 'objects[0].editHistory[0].sourceId' },
    { editHistory: [{ op: 'split', sourceId: 'sf-9', faces: 'all' }], path: 'objects[0].editHistory[0].faces' },
    { editHistory: [{ op: 'split', sourceId: 'sf-9', faces: [-1] }], path: 'objects[0].editHistory[0].faces[0]' },
    { editHistory: [{ op: 'split', sourceId: 'sf-9', faces: [1, 1] }], path: 'objects[0].editHistory[0].faces[1]' },
    {
      editHistory: [{ op: 'split', sourceId: 'sf-9', faces: [0.5] }],
      path: 'objects[0].editHistory[0].faces[0]',
    },
  ]
  for (const { editHistory, path } of cases) {
    const errors = errorsFor([polySurface({ editHistory })])
    assert.ok(errors.length > 0, `应报问题：${JSON.stringify(editHistory)}`)
    assert.ok(
      errors.every((error) => error.startsWith('geo-polysurface-invalid:')),
      errors.join('; '),
    )
    assert.ok(
      errors.some((error) => error.includes(path)),
      `应定位到 ${path}：${errors.join('; ')}`,
    )
  }
})

test('P266 editHistory：超过 32 步报错（防止脚本写坏文档）', () => {
  const long = Array.from({ length: 33 }, () => ({ op: 'split', sourceId: 'sf-9', faces: [0] }))
  const errors = errorsFor([polySurface({ editHistory: long })])
  assert.ok(errors.some((error) => error.includes('最多 32 步')), errors.join('; '))
})

test('P266 editHistory 不是引用：refsOf 只含 sources，删除保护不受历史影响', () => {
  const document = documentOf([
    polySurface(),
    polySurface({
      id: 'sf-2',
      sources: ['sf-1'],
      // sourceId 指向一个**不存在**的对象：溯源记录不做引用完整性校验，
      // 这正是"同一事务里删掉来源"能工作的前提。
      editHistory: [{ op: 'explode', sourceId: 'sf-3', faces: [0] }],
    }),
  ])
  const object = document.objects.find((candidate) => candidate.id === 'sf-2')
  assert.ok(object !== undefined)
  assert.deepEqual(refsOf(object as GeoObjectDef), ['sf-1'])
})

test('P266 曲面链：多重曲面的链底是它自己的 brep 字节（S4 偏移/壳复用）', () => {
  const document = documentOf([polySurface()])
  const chain = resolveSurfaceChain(document, 'sf-1')
  assert.equal(chain.ok, true, chain.ok ? '' : chain.reason)
  if (!chain.ok) return
  assert.deepEqual(chain.steps, [
    { type: 'brep', codec: 'occt-brep@1', dataBase64: BREP_BASE64 },
  ])
  assert.deepEqual(chain.sourceIds, [])
})

test('P266 曲面链：offset-surface 以多重曲面为来源 → brep 底 + offset', () => {
  const document = documentOf([
    polySurface(),
    {
      kind: 'offset-surface',
      id: 'sf-2',
      layerId: 'ly-1',
      source: 'sf-1',
      distance: 0.5,
    },
  ])
  const chain = resolveSurfaceChain(document, 'sf-2')
  assert.equal(chain.ok, true, chain.ok ? '' : chain.reason)
  if (!chain.ok) return
  assert.deepEqual(chain.steps, [
    { type: 'brep', codec: 'occt-brep@1', dataBase64: BREP_BASE64 },
    { type: 'offset', distance: 0.5 },
  ])
  assert.deepEqual(chain.sourceIds, ['sf-1'])
})

test('P259 快照 codec：旧 brepBase64、缺 codec、未知 codec 都明确 solid-import-failed', () => {
  // 旧文档只有 brepBase64：不静默迁移，错误信息必须点出旧字段。
  const legacy = polySurface()
  delete legacy.brep
  legacy.brepBase64 = BREP_BASE64
  const legacyErrors = errorsFor([legacy])
  assert.ok(
    legacyErrors.some(
      (error) => error.startsWith('solid-import-failed:') && error.includes('brepBase64'),
    ),
    legacyErrors.join(' / '),
  )

  const missingCodec = polySurface({ brep: { dataBase64: BREP_BASE64 } })
  assert.ok(
    errorsFor([missingCodec]).some(
      (error) => error.startsWith('solid-import-failed:') && error.includes('缺少 codec'),
    ),
  )

  const unknownCodec = polySurface({ brep: { codec: 'nope@9', dataBase64: BREP_BASE64 } })
  assert.ok(
    errorsFor([unknownCodec]).some(
      (error) => error.startsWith('solid-import-failed:') && error.includes('nope@9'),
    ),
  )
})

test('P266 editHistory：cloneArchDocument 深拷贝（快照/撤销不共享数组）', () => {
  const document = documentOf([
    polySurface({ editHistory: [{ op: 'split', sourceId: 'sf-9', faces: [0, 1] }] }),
  ])
  const cloned = cloneArchDocument(document)
  const original = document.objects[0]
  const copy = cloned.objects[0]
  assert.ok(original !== undefined && copy !== undefined)
  // 收窄到 polysurface：GeoObjectDef 的其它分支没有 editHistory（类型检查要求）。
  assert.ok(original.kind === 'polysurface' && copy.kind === 'polysurface')
  if (original.kind !== 'polysurface' || copy.kind !== 'polysurface') return
  assert.notEqual(original.editHistory, copy.editHistory)
  assert.notEqual(original.editHistory?.[0]?.faces, copy.editHistory?.[0]?.faces)
  assert.deepEqual(copy.editHistory, original.editHistory)
})
