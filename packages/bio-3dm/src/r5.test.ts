/**
 * R5：3dm 组、对象/图层/文档用户字符串的导入导出往返（真实 rhino3dm wasm）。
 *
 * 3dm 的成员关系存在对象属性里、文档字符串存在 string table；这里用 rhino3dm
 * 现场造文件，验证 bio 的 `groups` / `userStrings` 契约不是只在 C++ sidecar
 * 路径上成立。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { export3dm } from './export.ts'
import { import3dm } from './import.ts'
import { rhino } from './rhino.ts'
import type { InstanceReference } from 'rhino3dm'

/**
 * `InstanceReference` 的 d.ts 把构造器省成零参；运行时是
 * `(parentIdefId, xform)`（同 export.ts 的单点断言）。
 */
function instanceReference(parentIdefId: string, xform: ReturnType<typeof translation>): InstanceReference {
  const Ctor = rhino.InstanceReference as unknown as new (
    parentIdefId: string,
    xform: ReturnType<typeof translation>,
  ) => InstanceReference
  return new Ctor(parentIdefId, xform)
}

/** rhino3dm 8.35 的 wasm 绑定没有 Transform.translation，手工填平移列。 */
function translation(x: number, y: number, z: number): InstanceType<typeof rhino.Transform> {
  const transform = rhino.Transform.identity()
  transform.m03 = x
  transform.m13 = y
  transform.m23 = z
  return transform
}

/** 造一份含块/实例/组/用户字符串的 3dm（源文件不落盘，用完即弃）。 */
function fixture(): Uint8Array {
  const file = new rhino.File3dm()
  file.settings().modelUnitSystem = rhino.UnitSystem.Meters
  const layerIndex = file.layers().add(new rhino.Layer())
  file.layers().get(layerIndex).name = 'Blocks'
  file.layers().get(layerIndex).setUserString('discipline', 'structure')

  const attrs = (name: string, user: Record<string, string>, groups: number[] = []) => {
    const attributes = new rhino.ObjectAttributes()
    attributes.name = name
    attributes.layerIndex = layerIndex
    for (const [key, value] of Object.entries(user)) attributes.setUserString(key, value)
    for (const group of groups) attributes.addToGroup(group)
    return attributes
  }

  const definitions = file.instanceDefinitions()
  const line = new rhino.LineCurve([0, 0, 0], [1, 0, 0])
  const circle = new rhino.Circle([0.5, 0.5, 0], 0.25).toNurbsCurve()
  const widget = definitions.add(
    'Widget',
    'user widget',
    '',
    '',
    [0, 0, 0],
    [line, circle],
    [attrs('w-line', { role: 'edge' }), attrs('w-circle', { role: 'hole' })],
  )
  definitions.get(widget).setUserString('category', 'component')
  const widgetId = definitions.get(widget).id
  const nested = instanceReference(widgetId, translation(2, 0, 0))
  const assembly = definitions.add('Assembly', 'nested', '', '', [0, 0, 0], [nested], [attrs('nested-ref', {})])
  const objects = file.objects()
  objects.addInstanceObject(
    instanceReference(definitions.get(assembly).id, translation(10, 0, 0)),
    attrs('assembly-instance', { role: 'instance' }),
  )
  objects.addPoint([5, 5, 0], attrs('marker', { role: 'marker' }))
  const group = new rhino.Group()
  group.name = 'Bracket'
  file.groups().add(group)
  const groupIndex = file.groups().findName('Bracket').index
  objects.addPolyline(
    [[0, 0, 0], [1, 1, 0], [2, 0, 0]],
    attrs('g-line', { g: 'line' }, [groupIndex]),
  )
  objects.addPoint([3, 3, 0], attrs('g-point', {}, [groupIndex]))
  file.strings().set('site', 'r5')
  return file.toByteArray() as Uint8Array
}

function counts(bytes: Uint8Array) {
  const result = import3dm(bytes)
  const document = result.document
  return {
    document,
    warnings: result.warnings,
    blocks: document.objects.filter((object) => object.kind === 'block-definition').length,
    instances: document.objects.filter((object) => object.kind === 'block-instance').length,
    groups: document.groups?.length ?? 0,
  }
}

test('导入：块/嵌套实例/组/对象·图层·文档用户字符串', () => {
  const { document, blocks, instances, groups, warnings } = counts(fixture())
  assert.equal(warnings.length, 0)
  assert.equal(blocks, 2)
  assert.equal(instances, 1)
  assert.equal(groups, 1)
  assert.deepEqual(document.groups?.[0]?.objectIds.length, 2)
  assert.deepEqual(document.userStrings, { site: 'r5' })
  assert.deepEqual(document.layers[0]?.userStrings, { discipline: 'structure' })
  const marker = document.objects.find((object) => object.userStrings?.['role'] === 'marker')
  assert.ok(marker && marker.kind === 'point')
  const widget = document.objects.find(
    (object) => object.kind === 'block-definition' && object.name === 'Widget',
  )
  assert.ok(widget && widget.kind === 'block-definition')
  assert.deepEqual(widget.userStrings, { category: 'component' })
  assert.deepEqual(
    widget.objects.filter((inner) => inner.userStrings !== undefined).length,
    2,
  )
})

test('导出→重导入：块数/实例数/组/用户字符串/嵌套引用/变换一致', () => {
  const first = counts(fixture())
  const written = export3dm(first.document)
  assert.ok(written.warnings.some((warning) => warning.includes('InstanceDefinition')))
  const second = counts(written.bytes)
  assert.equal(second.blocks, first.blocks)
  assert.equal(second.instances, first.instances)
  assert.equal(second.groups, first.groups)
  assert.deepEqual(second.document.userStrings, first.document.userStrings)
  assert.deepEqual(second.document.layers[0]?.userStrings, first.document.layers[0]?.userStrings)

  const instance = second.document.objects.find((object) => object.kind === 'block-instance')
  assert.ok(instance && instance.kind === 'block-instance')
  assert.deepEqual(instance.insert, [10, 0, 0])
  const widget = second.document.objects.find(
    (object) => object.kind === 'block-definition' && object.name === 'Widget',
  )
  const assembly = second.document.objects.find(
    (object) => object.kind === 'block-definition' && object.name === 'Assembly',
  )
  assert.ok(widget && widget.kind === 'block-definition')
  assert.ok(assembly && assembly.kind === 'block-definition')
  const nested = assembly.objects.find((object) => object.kind === 'block-instance')
  assert.ok(nested && nested.kind === 'block-instance')
  assert.equal(nested.definitionId, widget.id)
  assert.deepEqual(nested.insert, [2, 0, 0])
  const roles = new Set(
    widget.objects.map((inner) => inner.userStrings?.['role']).filter(Boolean),
  )
  assert.deepEqual([...roles].sort(), ['edge', 'hole'])
  assert.deepEqual(widget.userStrings, { category: 'component' })
  assert.deepEqual(second.document.groups?.[0]?.objectIds.length, 2)
})

test('不透明用户数据：wasm 没有 ON_UserData API，导出显式告警 N/A', () => {
  const { document } = counts(fixture())
  const withUserData = {
    ...document,
    objects: [
      {
        ...(document.objects[0] as (typeof document.objects)[number]),
        userData: [
          {
            pluginId: '11111111-1111-1111-1111-111111111111',
            classId: '22222222-2222-2222-2222-222222222222',
            dataBase64: 'AAECAw==',
          },
        ],
      },
      ...document.objects.slice(1),
    ],
  }
  const written = export3dm(withUserData)
  assert.ok(
    written.warnings.some((warning) => warning.includes('userData') && warning.includes('--write-doc')),
  )
})

test('命名选择集：3dm 不存储，导出显式告警 N/A 而不伪造', () => {
  const { document } = counts(fixture())
  const withSelection = {
    ...document,
    selectionSets: [{ id: 'sel-1', name: 'Preset', objectIds: ['pt-1'] }],
  }
  const written = export3dm(withSelection)
  assert.ok(
    written.warnings.some((warning) => warning.includes('选择集') && warning.includes('3dm')),
  )
  const roundtrip = counts(written.bytes)
  assert.equal(roundtrip.document.selectionSets, undefined)
})
