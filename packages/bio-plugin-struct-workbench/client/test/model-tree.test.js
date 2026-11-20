import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildModelTree,
  lowestControlPointElevation,
  renderModelTree,
  storeyBandContains,
} from '../model-tree.js'
import { vnodeText } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

/** 取某层的构件 id。 */
function idsOf(model, name) {
  return model.entries.find((entry) => entry.group.name === name)?.memberIds ?? []
}

test('模型树：楼层按 order 排序（文档写入顺序相反也不影响）', () => {
  const model = buildModelTree({ document: sampleDocument() })
  assert.deepEqual(
    model.entries.map((entry) => entry.group.name),
    ['1层', '2层'],
  )
})

test('模型树：同一 order 时按 elevation 排序；没有 order 时也按 elevation', () => {
  const document = sampleDocument({
    groups: [
      { id: 31, kind: 'storey', name: '3层', attributes: { elevation: 8, height: 3 } },
      { id: 32, kind: 'storey', name: '2层', attributes: { elevation: 4, height: 4 } },
      { id: 33, kind: 'storey', name: '1层', attributes: { elevation: 0, height: 4 } },
    ],
  })
  const model = buildModelTree({ document })
  assert.deepEqual(
    model.entries.map((entry) => entry.group.name),
    ['1层', '2层', '3层'],
  )
})

test('模型树：构件按最低控制点标高归层——柱归柱底那层，楼面梁归上一层', () => {
  const model = buildModelTree({ document: sampleDocument() })
  assert.deepEqual(idsOf(model, '1层'), [1, 2], '两根柱的柱底在 0 m')
  assert.deepEqual(idsOf(model, '2层'), [3], 'z=4 m 的梁属于 [4, 7.6) 的 2 层')
})

test('模型树：不属于任何楼层带的构件单独列入"未分组构件"', () => {
  const model = buildModelTree({ document: sampleDocument() })
  assert.deepEqual(
    model.ungrouped.map((member) => member.id),
    [4],
    'z=9 m 的构件不在 1 层或 2 层的带内，不能被强行塞进顶层',
  )
  const text = vnodeText(renderModelTree({ document: sampleDocument() }))
  assert.match(text, /未分组构件（1）/)
  assert.match(text, /B2 悬空/)
})

test('模型树：空文档不崩，显示明确的"没有构件或分组"', () => {
  const document = { members: [], groups: [], sections: [], materials: [] }
  assert.doesNotThrow(() => renderModelTree({ document }))
  const text = vnodeText(renderModelTree({ document }))
  assert.match(text, /模型树/)
  assert.match(text, /文档里没有构件或分组/)
})

test('模型树：从未打开文档时显示等待提示，不崩', () => {
  const text = vnodeText(renderModelTree({ document: null, documentError: null }))
  assert.match(text, /尚未打开项目文档/)
})

test('模型树：宿主提供的解析器优先于按标高回退', () => {
  const model = buildModelTree({
    document: sampleDocument(),
    resolveGroup: (group) => (group.id === 30 ? [4] : []),
  })
  assert.deepEqual(idsOf(model, '2层'), [4], '宿主说 B2 属于 2 层，就按宿主的来')
  assert.deepEqual(idsOf(model, '1层'), [])
  assert.deepEqual(model.ungrouped.map((member) => member.id), [1, 2, 3])
})

test('模型树：解析器抛错时该分组列为未解析，其余分组照常显示', () => {
  const model = buildModelTree({
    document: sampleDocument(),
    resolveGroup: (group) => {
      if (group.id === 30) throw new Error('解析器坏了')
      return [1, 2]
    },
  })
  assert.equal(model.entries.length, 1)
  assert.equal(model.entries[0].group.name, '1层')
  assert.equal(model.unresolved.length, 1)
  assert.match(model.unresolved[0].problem, /解析器坏了/)
})

test('模型树：楼层属性缺失/非法时如实报未解析，不抛 TypeError', () => {
  const document = sampleDocument({
    groups: [
      { id: 30, kind: 'storey', name: '坏层', order: 1, attributes: { elevation: 'x', height: 4 } },
    ],
  })
  const model = buildModelTree({ document })
  assert.equal(model.unresolved.length, 1)
  assert.match(model.unresolved[0].problem, /楼层属性无效/)
  const text = vnodeText(renderModelTree({ document }))
  assert.match(text, /未解析的分组（1）/)
})

test('模型树：不认识的分组种类不猜成员，列为未解析', () => {
  const document = sampleDocument({
    groups: [{ id: 40, kind: 'span', name: '第一跨', attributes: {} }],
  })
  const model = buildModelTree({ document })
  assert.equal(model.unresolved.length, 1)
  assert.match(model.unresolved[0].problem, /未提供 span 分组种类的解析器/)
})

test('模型树：楼层带的边界（半开区间、零高度层）与特化规则一致', () => {
  assert.equal(storeyBandContains(0, 4, 0), true)
  assert.equal(storeyBandContains(0, 4, 3.998), true)
  assert.equal(storeyBandContains(0, 4, 4), false, '楼面标高归上一层，两层不能重叠')
  assert.equal(storeyBandContains(0, 0, 0), true, '零高度层按 ±1 mm 标高带吸附')
  assert.equal(storeyBandContains(0, 0, 0.002), false)
  assert.equal(storeyBandContains(Number.NaN, 4, 0), false)
})

test('模型树：没有有限 z 坐标的构件不参与归层、也不崩', () => {
  assert.equal(lowestControlPointElevation({ points: [] }), undefined)
  assert.equal(lowestControlPointElevation({ points: [[0, 0, Number.NaN]] }), undefined)
  assert.equal(lowestControlPointElevation({ points: null }), undefined)
})
