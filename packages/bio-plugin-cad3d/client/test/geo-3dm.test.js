/**
 * 3dm 交换的纯展示逻辑测试（Node，不加载 DOM / fetch）。
 *
 * 钉住两件事：
 *  - 导入摘要的数字来自服务端返回的文档（不是客户端自己数的）；
 *  - warnings 只显示首条 + 总数，空/非字符串条目不能变成空 toast。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { threeDmImportSummary, threeDmWarningMessage } from '../geo-3dm.js'

const DOCUMENT = {
  format: 'bio-arch',
  version: 2,
  units: 'm',
  layers: [
    { id: 'ly-1', name: '结构', visible: true, locked: false, order: 0 },
    { id: 'ly-2', name: '梁', visible: true, locked: false, order: 1, parentId: 'ly-1' },
  ],
  objects: normalizeLegacyObjects([
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: 'pt-1', normal: [0, 0, 1], radius: 1 },
  ]),
}

test('导入摘要：对象数/图层数/单位都取自文档', () => {
  assert.equal(threeDmImportSummary(DOCUMENT), '已导入 2 个对象 / 图层 2 / 单位 m。')
})

test('导入摘要：文档缺图层/对象/单位时不抛异常，按 0 与 m 兜底', () => {
  assert.equal(threeDmImportSummary(null), '已导入 0 个对象 / 图层 0 / 单位 m。')
  assert.equal(threeDmImportSummary({}), '已导入 0 个对象 / 图层 0 / 单位 m。')
  assert.equal(
    threeDmImportSummary({ objects: 'bad', layers: 3, units: '' }),
    '已导入 0 个对象 / 图层 0 / 单位 m。',
  )
})

test('warnings：空数组/缺省/全部不可读时返回 null（不弹空 toast）', () => {
  assert.equal(threeDmWarningMessage([]), null)
  assert.equal(threeDmWarningMessage(undefined), null)
  assert.equal(threeDmWarningMessage(null), null)
  assert.equal(threeDmWarningMessage([42, '', '   ']), null)
})

test('warnings：单条原样显示，多条显示首条 + 总数', () => {
  assert.equal(
    threeDmWarningMessage(['样条 1 以控制点写入 3dm']),
    '3dm 告警：样条 1 以控制点写入 3dm',
  )
  assert.equal(
    threeDmWarningMessage(['第一条', '第二条', '第三条']),
    '3dm 告警：第一条（共 3 条）',
  )
  // 不可读条目不计入总数，避免“共 5 条”里有一半是空串。
  assert.equal(
    threeDmWarningMessage([null, '第一条', 7, '', '第二条']),
    '3dm 告警：第一条（共 2 条）',
  )
})
