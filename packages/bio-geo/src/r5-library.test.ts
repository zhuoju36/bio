/**
 * R5 数据级兼容：组、命名选择集、对象/图层/文档用户字符串、不透明用户数据。
 *
 * 这些字段都是**加法式**（旧 v6 文档没有它们），所以测试同时盯三件事：
 *  1. 旧文档照常打开、克隆/序列化不凭空多出键；
 *  2. 合法数据能完整往返（clone 深拷贝、id 数组不共享）；
 *  3. 畸形数据逐条报可定位问题，不抛异常、不伪造。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cloneArchDocument,
  emptyArchDocument,
  parseArchDocument,
  serializeArchDocument,
  validateArchDocument,
} from './index.ts'
import type { ArchDocument, GeoIssue } from './index.ts'

/** 一份最小但合法的文档：一个点 + 一条线，图层默认层。 */
function baseDocument(): ArchDocument {
  const empty = emptyArchDocument()
  return {
    ...empty,
    counters: { ...empty.counters, point: 1, curve: 1 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [1, 2, 3] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
    ],
  }
}

function codes(issues: readonly GeoIssue[]): string[] {
  return issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)
}

test('旧 v6 文档没有 R5 字段：照常打开，克隆/序列化不凭空加键', () => {
  const document = baseDocument()
  assert.deepEqual(validateArchDocument(document), [])
  const parsed = parseArchDocument(document)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.document.groups, undefined)
  assert.equal(parsed.document.selectionSets, undefined)
  assert.equal(parsed.document.userStrings, undefined)
  assert.equal(parsed.document.userData, undefined)
  assert.equal(parsed.document.layers[0]?.userStrings, undefined)
  const serialized = serializeArchDocument(parsed.document)
  assert.equal(serialized.includes('"groups"'), false)
  assert.equal(serialized.includes('"selectionSets"'), false)
  assert.equal(serialized.includes('"userStrings"'), false)
  assert.equal(serialized.includes('"userData"'), false)
})

test('组/选择集/用户字符串/不透明用户数据：合法数据 0 错误且 clone 深拷贝', () => {
  const document: ArchDocument = {
    ...baseDocument(),
    groups: [{ id: 'grp-1', name: 'Bracket', objectIds: ['pt-1', 'cv-1'] }],
    selectionSets: [{ id: 'sel-1', name: 'Preset', objectIds: ['cv-1'] }],
    userStrings: { site: 'r5', '中文键': '值' },
    userData: [
      {
        pluginId: '11111111-1111-1111-1111-111111111111',
        classId: '22222222-2222-2222-2222-222222222222',
        className: 'Unknown',
        dataBase64: 'AAECAw==',
        archiveVersion: 80,
      },
      // 只有类信息、没有安全字节：合法（读 3dm 已知类时就是这个状态）。
      { pluginId: '11111111-1111-1111-1111-111111111111', classId: '33333333-3333-3333-3333-333333333333' },
    ],
    layers: [
      {
        ...(baseDocument().layers[0] as ArchDocument['layers'][number]),
        userStrings: { discipline: 'structure' },
      },
    ],
    objects: [
      {
        kind: 'point',
        id: 'pt-1',
        layerId: 'ly-1',
        point: [1, 2, 3],
        userStrings: { role: 'marker' },
      },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
    ],
  }
  assert.deepEqual(validateArchDocument(document), [])
  const parsed = parseArchDocument(document)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const cloned = cloneArchDocument(parsed.document)
  assert.deepEqual(cloned.groups, document.groups)
  assert.deepEqual(cloned.selectionSets, document.selectionSets)
  assert.deepEqual(cloned.userStrings, document.userStrings)
  assert.deepEqual(cloned.userData, document.userData)
  assert.deepEqual(cloned.layers[0]?.userStrings, { discipline: 'structure' })
  assert.deepEqual(cloned.objects[0]?.userStrings, { role: 'marker' })
  // 深拷贝：改克隆的成员数组不能污染原文档。
  ;(cloned.groups?.[0]?.objectIds as string[]).push('pt-1')
  assert.deepEqual(parsed.document.groups?.[0]?.objectIds, ['pt-1', 'cv-1'])
  // 可选字段“有无”语义：第二条 userData 没有 dataBase64，克隆后也不补。
  assert.equal(cloned.userData?.[1]?.dataBase64, undefined)
})

test('组：成员缺失/重复/指向块定义、重名都要报错', () => {
  const document: ArchDocument = {
    ...baseDocument(),
    objects: [
      ...baseDocument().objects,
      {
        kind: 'block-definition',
        id: 'blk-1',
        layerId: 'ly-1',
        name: 'Widget',
        objects: [{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] }],
      },
    ],
    counters: { ...baseDocument().counters, block: 1 },
    groups: [
      { id: 'grp-1', name: 'A', objectIds: ['pt-1', 'pt-1'] },
      { id: 'grp-2', name: 'a', objectIds: ['pt-404'] },
      { id: 'grp-3', name: 'B', objectIds: ['blk-1'] },
    ],
  }
  const issues = validateArchDocument(document)
  assert.ok(codes(issues).includes('geo-group-ref-missing'))
  assert.ok(codes(issues).includes('geo-group-name-duplicate'))
})

test('选择集：id/name/成员口径与组一致，引用缺失可定位', () => {
  const document: ArchDocument = {
    ...baseDocument(),
    selectionSets: [
      { id: 'sel-1', name: 'Preset', objectIds: ['pt-1'] },
      { id: 'sel-0', name: 'Bad', objectIds: ['cv-404'] },
    ],
  }
  const issues = validateArchDocument(document)
  assert.ok(codes(issues).includes('geo-selection-set-invalid'))
  assert.ok(codes(issues).includes('geo-selection-set-ref-missing'))
  assert.ok(issues.some((issue) => issue.path === 'selectionSets[1].objectIds[0]'))
})

test('用户字符串：非扁平表/非字符串值/超长键/控制字符逐条报错且不抛异常', () => {
  for (const userStrings of [
    ['not', 'a', 'record'],
    { key: 42 },
    { ['k'.repeat(257)]: 'v' },
    { ['bad\nkey']: 'v' },
  ]) {
    const document = { ...baseDocument(), userStrings } as unknown as ArchDocument
    assert.doesNotThrow(() => validateArchDocument(document))
    assert.ok(codes(validateArchDocument(document)).includes('geo-user-strings-invalid'))
  }
})

test('不透明用户数据：缺 pluginId/坏 base64/负版本都报 geo-user-data-invalid', () => {
  const bad = {
    userData: [
      { classId: '22222222-2222-2222-2222-222222222222', dataBase64: 'AAECAw==' },
      { pluginId: 'p', dataBase64: 'not-base64' },
      { pluginId: 'p', dataBase64: 'AAECAw==', archiveVersion: -1 },
      'not-an-object',
    ],
  }
  const document = { ...baseDocument(), ...bad } as unknown as ArchDocument
  const issues = validateArchDocument(document)
  assert.ok(codes(issues).includes('geo-user-data-invalid'))
})

test('块定义 description 与图层 userStrings：加法字段也受同一套校验', () => {
  const document: ArchDocument = {
    ...baseDocument(),
    counters: { ...baseDocument().counters, block: 1 },
    layers: [
      {
        ...(baseDocument().layers[0] as ArchDocument['layers'][number]),
        userStrings: { ok: 'yes' },
      },
    ],
    objects: [
      ...baseDocument().objects,
      {
        kind: 'block-definition',
        id: 'blk-1',
        layerId: 'ly-1',
        name: 'Widget',
        description: '说明',
        objects: [{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] }],
      },
    ],
  }
  assert.deepEqual(validateArchDocument(document), [])
  const bad = {
    ...document,
    layers: [
      {
        ...(document.layers[0] as ArchDocument['layers'][number]),
        userStrings: { ok: 1 },
      },
    ],
    objects: [
      ...document.objects.slice(0, 2),
      { ...(document.objects[2] as object), description: 42 },
    ],
  } as unknown as ArchDocument
  const issues = validateArchDocument(bad)
  assert.ok(codes(issues).includes('geo-user-strings-invalid'))
  assert.ok(codes(issues).includes('geo-block-definition-invalid'))
})
