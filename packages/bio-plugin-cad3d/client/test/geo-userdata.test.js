/**
 * R6：用户数据只读展示模型（对象/图层/文档）。
 *
 * 不碰 DOM；断言重点是“坏输入不抛异常”和“没有字节不要伪造 0 B”。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  base64ByteLength,
  documentUserDataModel,
  formatByteSize,
  layerUserDataModel,
  objectUserDataModel,
  userDataRows,
  userDataSizeText,
  userStringRows,
} from '../geo-userdata.js'

test('userStringRows：只保留字符串值，缺字段/坏表返回空', () => {
  assert.deepEqual(
    userStringRows({ userStrings: { role: 'edge', discipline: 'structure', bad: 7 } }),
    [
      { key: 'role', value: 'edge' },
      { key: 'discipline', value: 'structure' },
    ],
  )
  assert.deepEqual(userStringRows({}), [])
  assert.deepEqual(userStringRows({ userStrings: [] }), [])
  assert.deepEqual(userStringRows(null), [])
})

test('base64ByteLength：合法 base64 求字节数，非法返回 null', () => {
  assert.equal(base64ByteLength('AAECAw=='), 4)
  assert.equal(base64ByteLength('AAAA'), 3)
  assert.equal(base64ByteLength('AA=='), 1)
  assert.equal(base64ByteLength(''), null)
  assert.equal(base64ByteLength('not-base64!'), null)
  assert.equal(base64ByteLength('abc'), null)
  assert.equal(base64ByteLength(42), null)
})

test('formatByteSize：B / KiB / MiB 与非法值', () => {
  assert.equal(formatByteSize(0), '0 B')
  assert.equal(formatByteSize(1023), '1023 B')
  assert.equal(formatByteSize(1536), '1.5 KiB')
  assert.equal(formatByteSize(1024 * 1024), '1.00 MiB')
  assert.equal(formatByteSize(-1), '—')
  assert.equal(formatByteSize(Number.NaN), '—')
})

test('userDataRows：缺 pluginId 跳过；缺 dataBase64 不伪造 0 B', () => {
  const rows = userDataRows([
    {
      pluginId: '11111111-1111-1111-1111-111111111111',
      classId: '22222222-2222-2222-2222-222222222222',
      className: 'Unknown',
      dataBase64: 'AAECAw==',
      archiveVersion: 80,
    },
    { pluginId: '33333333-3333-3333-3333-333333333333' },
    { classId: 'no-plugin' },
    null,
  ])
  assert.equal(rows.length, 2)
  assert.equal(rows[0].byteLength, 4)
  assert.equal(rows[0].hasData, true)
  assert.equal(rows[0].archiveVersion, 80)
  assert.equal(rows[1].hasData, false)
  assert.equal(userDataSizeText(rows[0]), '4 B')
  assert.equal(userDataSizeText(rows[1]), '仅类信息（无安全保留字节）')
  assert.equal(userDataSizeText(null), '—')
})

test('document/layer/object 模型：各自读自己的 userStrings/userData', () => {
  const document = {
    userStrings: { site: 'r5' },
    userData: [{ pluginId: 'p', dataBase64: 'AAAA' }],
    objects: [],
  }
  const object = {
    userStrings: { role: 'instance' },
    userData: [{ pluginId: 'p', classId: 'c' }],
  }
  const layer = { userStrings: { discipline: 'structure' } }
  const documentModel = documentUserDataModel(document)
  assert.deepEqual(documentModel.userStrings, [{ key: 'site', value: 'r5' }])
  assert.equal(documentModel.userData.length, 1)
  assert.deepEqual(objectUserDataModel(object).userStrings, [{ key: 'role', value: 'instance' }])
  assert.equal(objectUserDataModel(object).userData.length, 1)
  assert.deepEqual(layerUserDataModel(layer).userStrings, [
    { key: 'discipline', value: 'structure' },
  ])
  assert.deepEqual(layerUserDataModel(undefined), { userStrings: [], userData: [] })
})
