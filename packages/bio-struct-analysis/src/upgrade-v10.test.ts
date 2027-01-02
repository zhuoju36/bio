/**
 * v9 → v10 文档迁移（ADR-0099 / ADR-0100）。
 *
 * 钉住迁移契约：
 *  - v9 的 I part 补 `bottomFlangeWidth = flangeWidth` / `bottomFlangeThickness = flangeThickness`；
 *  - Link 的 `stiffness` 简写包装成一条 `linear` 的 `linkProperties` 条目，构件改写为
 *    `linkPropertyId` 并删除 `stiffness`；已有 `linkProperties` 合并、id / name 冲突加确定性后缀；
 *  - 纯函数：不修改输入、幂等、不重算几何、保持 id 与数组顺序；
 *  - `migrateDocumentToCurrent`：v10 原样返回、v9 迁移、v8 及更早显式拒绝；
 *  - 畸形输入不抛 TypeError；迁移后的文档通过 v10 打开校验。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION } from './document.ts'
import type { ProjectDocumentV8 } from './document.ts'
import {
  migrateDocumentToCurrent,
  normalizeLegacyLinkStiffness,
  upgradeV9ToV10,
} from './upgrade-v10.ts'
import { validateDocumentForOpen, validateProjectDocumentV8 } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000100')

/** 最小 v9 夹具：一个等翼缘 I 截面 + 一根梁 + 一条用 stiffness 简写的 Link。 */
function v9Document(): Record<string, unknown> {
  return {
    formatVersion: 9,
    guid: GUID,
    name: 'v9 迁移夹具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 5,
    nextJointId: 5,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1' },
      { id: 2, kind: 'link', joints: [1, 2], stiffness: [1e6, 2e6, 3e6, 4e6, 5e6, 6e6] },
    ],
    frameSections: [
      {
        id: 'sec-1',
        name: 'I 300',
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role: 'steel',
            materialId: 'mat-1',
            shape: 'I',
            height: 0.3,
            flangeWidth: 0.2,
            webThickness: 0.01,
            flangeThickness: 0.02,
          },
        ],
      },
    ],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [
      {
        id: 'mat-1',
        name: 'Q355',
        kind: 'steel',
        elastic: { E: 2.06e8, nu: 0.3, density: 78.5 },
      },
    ],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

test('upgradeV9ToV10：I part 补下翼缘（= 上翼缘）、Link stiffness 包装成 linear 属性', () => {
  const input = v9Document()
  const before = structuredClone(input)
  const migrated = upgradeV9ToV10(input)

  assert.equal(migrated.formatVersion, 10)
  // 纯函数：输入对象与嵌套数组/对象都没被改。
  assert.deepEqual(input, before)
  assert.notEqual(migrated as unknown, input)
  const inputSection = input['frameSections'] as readonly Record<string, unknown>[]
  const inputParts = inputSection[0]!['parts'] as readonly Record<string, unknown>[]
  assert.equal(Object.hasOwn(inputParts[0]!, 'bottomFlangeWidth'), false)

  const part = (migrated.frameSections[0]!.parts[0] ?? {}) as unknown as Record<string, unknown>
  assert.equal(part['bottomFlangeWidth'], 0.2)
  assert.equal(part['bottomFlangeThickness'], 0.02)
  assert.equal(part['height'], 0.3)
  assert.equal(part['flangeWidth'], 0.2)
  assert.equal(part['flangeThickness'], 0.02)

  const link = migrated.members.find((member) => member.kind === 'link')!
  assert.equal(link.linkPropertyId, 'linkprop-2')
  assert.equal(Object.hasOwn(link as unknown as object, 'stiffness'), false)
  const properties = migrated.linkProperties!
  assert.equal(properties.length, 1)
  const property = properties[0]!
  assert.equal(property.id, 'linkprop-2')
  assert.equal(property.name, 'Link 2')
  assert.equal(property.type, 'linear')
  assert.deepEqual(property.directions, {
    U1: { effectiveStiffness: 1e6 },
    U2: { effectiveStiffness: 2e6 },
    U3: { effectiveStiffness: 3e6 },
    R1: { effectiveStiffness: 4e6 },
    R2: { effectiveStiffness: 5e6 },
    R3: { effectiveStiffness: 6e6 },
  })

  // 其余字段 / id / 数组顺序原样保留。
  assert.deepEqual(migrated.members.map((member) => member.id), [1, 2])
  assert.deepEqual(
    migrated.frameSections.map((section) => section.id),
    ['sec-1'],
  )
  assert.equal(migrated.name, 'v9 迁移夹具')
  assert.equal(migrated.nextId, 5)
  assert.equal(migrated.nextJointId, 5)
})

test('upgradeV9ToV10：幂等；已是 v10 的文档原样返回', () => {
  const migrated = upgradeV9ToV10(v9Document())
  const again = upgradeV9ToV10(migrated)
  assert.equal(again, migrated, 'v10 文档应原样返回（不再包装 / 不再补字段）')
  assert.deepEqual(again, migrated)

  // v10 里缺下翼缘字段不被迁移“猜着补”——交给 v10 校验器报错。
  const brokenV10 = structuredClone(migrated) as unknown as Record<string, unknown>
  const section = (brokenV10['frameSections'] as Record<string, unknown>[])[0]!
  const part = (section['parts'] as Record<string, unknown>[])[0]!
  delete part['bottomFlangeWidth']
  delete part['bottomFlangeThickness']
  const returned = upgradeV9ToV10(brokenV10)
  assert.equal(returned as unknown, brokenV10)
  const issues = validateDocumentForOpen(returned)
  assert.ok(
    issues.some((issue) => issue.code === 'part-geometry-invalid'),
    'v10 缺下翼缘字段必须由校验器报 part-geometry-invalid',
  )
})

test('upgradeV9ToV10：已有 linkProperties 合并，id / name 冲突加确定性后缀', () => {
  const input = v9Document()
  input['linkProperties'] = [
    { id: 'linkprop-2', name: '已有 A', type: 'linear', directions: {} },
    { id: 'linkprop-2-2', name: '已有 B', type: 'linear', directions: {} },
  ]
  const migrated = upgradeV9ToV10(input)
  assert.deepEqual(
    migrated.linkProperties!.map((property) => property.id),
    ['linkprop-2', 'linkprop-2-2', 'linkprop-2-3'],
  )
  assert.equal(migrated.linkProperties![2]!.name, 'Link 2 3')

  // 仅 name 冲突时也加后缀，保证 name 唯一。
  const nameConflict = v9Document()
  nameConflict['linkProperties'] = [
    { id: 'custom', name: 'Link 2', type: 'linear', directions: {} },
  ]
  const migratedName = upgradeV9ToV10(nameConflict)
  assert.deepEqual(
    migratedName.linkProperties!.map((property) => property.id),
    ['custom', 'linkprop-2-2'],
  )
  assert.equal(migratedName.linkProperties![1]!.name, 'Link 2 2')
})

test('upgradeV9ToV10：已有 linkPropertyId / 非法 stiffness 不包装；多个 Link 逐个处理', () => {
  const input = v9Document()
  input['members'] = [
    { id: 2, kind: 'link', joints: [1, 2], stiffness: [1e6, 0, 0, 0, 0, 0] },
    { id: 3, kind: 'link', joints: [1, 2], stiffness: [2e6, 0, 0, 0, 0, 0] },
    { id: 4, kind: 'link', joints: [1, 2], stiffness: [0, 0, 0, 0, 0, 0] },
    { id: 5, kind: 'link', joints: [1, 2], linkPropertyId: 'existing' },
    { id: 6, kind: 'link', joints: [1, 2], stiffness: [1, 2, 3] },
    null,
  ]
  input['linkProperties'] = [
    { id: 'existing', name: 'Existing', type: 'linear', directions: {} },
  ]
  const migrated = upgradeV9ToV10(input)
  assert.equal(migrated.linkProperties!.length, 4, 'existing + 3 条包装（id 2/3/4）')
  assert.deepEqual(
    migrated.linkProperties!.map((property) => property.id),
    ['existing', 'linkprop-2', 'linkprop-3', 'linkprop-4'],
  )
  const rawMembers = migrated.members as unknown as readonly (Record<string, unknown> | null)[]
  const byId = new Map(
    rawMembers.flatMap((member) => (member === null ? [] : [[member['id'], member] as const])),
  )
  assert.equal(byId.get(2)!['linkPropertyId'], 'linkprop-2')
  assert.equal(byId.get(3)!['linkPropertyId'], 'linkprop-3')
  assert.equal(byId.get(4)!['linkPropertyId'], 'linkprop-4', '全 0 stiffness 也包装，交给校验器报全零')
  assert.equal(byId.get(5)!['linkPropertyId'], 'existing')
  const malformedLink = byId.get(6)!['stiffness']
  assert.equal((malformedLink as readonly number[]).length, 3, '非法 stiffness 原样保留')
})

test('migrateDocumentToCurrent：v10 原样返回、v9 迁移、v8 及更早显式拒绝', () => {
  const v10 = upgradeV9ToV10(v9Document())
  assert.equal(migrateDocumentToCurrent(v10), v10)

  const migrated = migrateDocumentToCurrent(v9Document())
  assert.equal(migrated.formatVersion, FORMAT_VERSION)
  assert.equal(migrated.linkProperties?.length, 1)

  for (const version of [8, 7, 3, 'v9']) {
    const doc = v9Document()
    doc['formatVersion'] = version
    assert.throws(
      () => migrateDocumentToCurrent(doc),
      /format-version-unsupported/u,
      `migrateDocumentToCurrent 必须拒绝 ${String(version)}`,
    )
  }
  assert.throws(
    () => upgradeV9ToV10({ ...v9Document(), formatVersion: 8 }),
    /format-version-unsupported/u,
  )
})

test('migrateDocumentToCurrent：旧 v10 内联六刚度在打开时转换为属性，并存字段被清除', () => {
  const legacyV10 = structuredClone(v9Document())
  legacyV10['formatVersion'] = 10
  const before = structuredClone(legacyV10)
  const migrated = migrateDocumentToCurrent(legacyV10)

  assert.deepEqual(legacyV10, before, '迁移不修改调用方对象')
  assert.notEqual(migrated as unknown, legacyV10)
  const link = migrated.members.find((member) => member.kind === 'link')!
  assert.equal(link.linkPropertyId, 'linkprop-2')
  assert.equal(Object.hasOwn(link as unknown as object, 'stiffness'), false)
  assert.equal(migrated.linkProperties?.[0]?.id, 'linkprop-2')
  assert.equal(migrated.linkProperties?.[0]?.directions.U3?.effectiveStiffness, 3e6)

  // 已有属性引用的旧 v10 同时残留 stiffness：只删残留，不重复生成属性。
  const withBoth = structuredClone(migrated) as unknown as Record<string, unknown>
  const members = withBoth['members'] as Record<string, unknown>[]
  const linked = members.find((member) => member['kind'] === 'link')!
  linked['stiffness'] = [1, 2, 3, 4, 5, 6]
  const cleaned = migrateDocumentToCurrent(withBoth)
  assert.equal(cleaned.linkProperties?.length, migrated.linkProperties?.length)
  assert.equal(
    Object.hasOwn(cleaned.members.find((member) => member.kind === 'link')! as unknown as object, 'stiffness'),
    false,
  )
})

test('畸形输入：非对象 / 坏字段形状给出明确错误或原样保留，不抛 TypeError', () => {
  for (const malformed of [null, undefined, 1, 'x', []]) {
    assert.throws(
      () => migrateDocumentToCurrent(malformed),
      (error: unknown) => error instanceof Error && !(error instanceof TypeError) && /document-malformed/u.test(error.message),
    )
    assert.throws(
      () => upgradeV9ToV10(malformed),
      (error: unknown) => error instanceof Error && !(error instanceof TypeError) && /document-malformed/u.test(error.message),
    )
  }

  // 非数组 frameSections / 坏 part / 坏 member：迁移不猜数据，原样保留交校验器。
  const weird: Record<string, unknown> = {
    formatVersion: 9,
    frameSections: 'oops',
    members: [
      null,
      { id: 7, kind: 'link', joints: [1, 2], stiffness: [1, 2, 3] },
      {
        id: 8,
        kind: 'frame',
        joints: [1, 2],
        sectionId: 'sec-1',
      },
    ],
  }
  const migrated = upgradeV9ToV10(weird)
  assert.equal(migrated.formatVersion, 10)
  assert.equal((migrated as unknown as Record<string, unknown>)['frameSections'], 'oops')
  assert.deepEqual(migrated.members, weird['members'])
  assert.equal(migrated.linkProperties, undefined)

  // 非数组 linkProperties：无法安全合并，不包装、不覆盖坏数据。
  const badProps: Record<string, unknown> = {
    ...v9Document(),
    linkProperties: { broken: true },
  }
  const migratedBadProps = upgradeV9ToV10(badProps)
  const badPropsValue = (migratedBadProps as unknown as Record<string, unknown>)['linkProperties']
  assert.equal((badPropsValue as Record<string, unknown>)['broken'], true)
  const link = migratedBadProps.members.find((member) => member.kind === 'link')!
  assert.equal(link.linkPropertyId, undefined)
  const legacyStiffness = (link as unknown as Record<string, unknown>)['stiffness']
  assert.equal(Array.isArray(legacyStiffness) ? legacyStiffness.length : undefined, 6)
})

test('迁移后的 v9 文档通过 v10 打开校验；v8 及更早仍 format-version-unsupported', () => {
  const migrated = upgradeV9ToV10(v9Document())
  assert.deepEqual(validateDocumentForOpen(migrated), [])
  assert.equal(validateProjectDocumentV8(migrated).ok, true)

  for (const version of [8, 7]) {
    const old = { ...v9Document(), formatVersion: version } as unknown as ProjectDocumentV8
    const openIssues = validateDocumentForOpen(old)
    assert.ok(
      openIssues.some((issue) => issue.code === 'format-version-unsupported'),
      `v${version} 打开必须报 format-version-unsupported`,
    )
    assert.equal(validateProjectDocumentV8(old).ok, false)
  }
  // v9 不经迁移直接打开也要拒绝并点名迁移入口。
  const v9 = v9Document() as unknown as ProjectDocumentV8
  const v9Issues = validateDocumentForOpen(v9)
  assert.ok(v9Issues.some((issue) => issue.code === 'format-version-unsupported'))
  assert.match(v9Issues[0]?.message ?? '', /migrateDocumentToCurrent|upgradeV9ToV10/u)
})

test('B3-L2：normalizeLegacyLinkStiffness 仅在 linkPropertyId 为非空字符串时才删除 stiffness', () => {
  for (const invalidPropertyId of ['', null, 123]) {
    const doc: Record<string, unknown> = {
      ...v9Document(),
      formatVersion: 10,
      members: [
        {
          id: 2,
          kind: 'link',
          joints: [1, 2],
          linkPropertyId: invalidPropertyId,
          stiffness: [1e6, 2e6, 3e6, 4e6, 5e6, 6e6],
        },
      ],
    }
    const result = normalizeLegacyLinkStiffness(doc)
    assert.equal(result.changed, false, `非法 linkPropertyId=${String(invalidPropertyId)} 不应改动文档`)
    const link = (result.document['members'] as readonly Record<string, unknown>[])[0]!
    assert.deepEqual(
      link['stiffness'],
      [1e6, 2e6, 3e6, 4e6, 5e6, 6e6],
      `非法 linkPropertyId=${String(invalidPropertyId)} 不得静默删除 stiffness`,
    )
    assert.equal(link['linkPropertyId'], invalidPropertyId)
  }

  // 非空字符串 linkPropertyId 仍正常清理陈旧 stiffness。
  const validDoc: Record<string, unknown> = {
    ...v9Document(),
    formatVersion: 10,
    linkProperties: [{ id: 'existing', name: 'Existing', type: 'linear', directions: {} }],
    members: [
      {
        id: 2,
        kind: 'link',
        joints: [1, 2],
        linkPropertyId: 'existing',
        stiffness: [1e6, 2e6, 3e6, 4e6, 5e6, 6e6],
      },
    ],
  }
  const cleaned = normalizeLegacyLinkStiffness(validDoc)
  assert.equal(cleaned.changed, true)
  const cleanedLink = (cleaned.document['members'] as readonly Record<string, unknown>[])[0]!
  assert.equal(cleanedLink['linkPropertyId'], 'existing')
  assert.equal(Object.hasOwn(cleanedLink, 'stiffness'), false)
})
