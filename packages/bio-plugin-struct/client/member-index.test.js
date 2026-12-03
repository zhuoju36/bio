/**
 * 视口构件索引的纯函数测试（`member-index.js`）。
 *
 * 目标不是"覆盖行"，而是把两件会影响画面的事钉住：
 *  1. 索引结果与原来 `.find` 逐位一致（重复 id 取第一个、非有限 id 跳过）；
 *  2. 缓存**按几何对象身份**失效——同一份几何不重建，换几何必须重建。
 *
 * 第 2 条用 `members` getter 计数来验：重建一次就会读一次 `.members`。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createGeometryMemberIndex, indexMembersById } from './member-index.js'

/** 与旧实现同一个查询：线性 `.find`，只作为对照基准。 */
const findByLinearScan = (members, id) =>
  (members ?? []).find(
    (item) => item !== null && typeof item === 'object' && item.id === id,
  )

test('indexMembersById：与 Array.prototype.find 的命中结果一致', () => {
  const members = [
    { id: 1, nodeIds: [10, 11] },
    { id: 2, nodeIds: [11, 12] },
    { id: 7, type: 'shell4', nodeIds: [20, 21, 22, 23] },
  ]
  const byId = indexMembersById(members)
  for (const id of [1, 2, 7, 3]) {
    assert.equal(byId.get(id), findByLinearScan(members, id), `id=${id}`)
  }
})

test('indexMembersById：重复 id 保留第一个（与 find 一致）', () => {
  const first = { id: 5, nodeIds: [1, 2] }
  const second = { id: 5, nodeIds: [3, 4] }
  const byId = indexMembersById([first, second])
  assert.equal(byId.get(5), first)
  assert.equal(byId.get(5), findByLinearScan([first, second], 5))
})

test('indexMembersById：非有限 id 跳过而不是当成一个键', () => {
  // NaN 若进 Map 会与任何 NaN 查询命中；`.find` 的 `===` 永远不相等。
  const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
  const members = bad.map((id) => ({ id, nodeIds: [1, 2] }))
  const byId = indexMembersById(members)
  assert.equal(byId.size, 0)
  for (const id of bad) assert.equal(byId.get(id), undefined, `id=${id}`)
  // 顺带钉住"跳过"不等于"键存在但值为空"：Map 里根本没有这些键。
  assert.equal(byId.has(Number.NaN), false)
})

test('indexMembersById：空 / undefined / 非数组输入返回空 Map', () => {
  for (const input of [undefined, null, [], {}, 'members']) {
    const byId = indexMembersById(input)
    assert.equal(byId.size, 0, String(input))
    assert.equal(byId.get(1), undefined)
  }
})

test('indexMembersById：跳过 null / 非对象 / 缺 id 的条目，不抛异常', () => {
  const good = { id: 9, nodeIds: [1, 2] }
  const byId = indexMembersById([null, undefined, 3, 'x', { nodeIds: [1] }, good])
  assert.equal(byId.size, 1)
  assert.equal(byId.get(9), good)
})

test('createGeometryMemberIndex：同一份几何连续查询只建一次表', () => {
  let memberReads = 0
  const geometry = {
    get members() {
      memberReads += 1
      return [
        { id: 1, nodeIds: [10, 11] },
        { id: 2, nodeIds: [11, 12] },
      ]
    },
  }
  const index = createGeometryMemberIndex(() => geometry)
  assert.equal(memberReads, 0, '查询前不得建表（惰性）')
  assert.equal(typeof index, 'function', '工厂返回可调用函数（与视口调用口径一致）')
  assert.equal(index(1).nodeIds[0], 10)
  assert.equal(memberReads, 1)
  assert.equal(index(2).nodeIds[1], 12)
  assert.equal(index(1).nodeIds[1], 11)
  assert.equal(memberReads, 1, '同一份几何不得重建')
})

test('createGeometryMemberIndex：换一个几何对象必须重建并拿到新构件', () => {
  let builds = 0
  const makeGeometry = (members) => ({
    get members() {
      builds += 1
      return members
    },
  })
  let current = makeGeometry([{ id: 1, label: '旧' }])
  const index = createGeometryMemberIndex(() => current)
  assert.equal(index(1).label, '旧')
  assert.equal(builds, 1)

  current = makeGeometry([{ id: 1, label: '新' }, { id: 2, label: '新增' }])
  assert.equal(index(1).label, '新')
  assert.equal(builds, 2, '几何身份变了必须重建')
  assert.equal(index(2).label, '新增')
  assert.equal(builds, 2)

  // 切回旧几何：单一 source 缓存只保留最近一份，也要重建（不能拿到上一次的表）。
  current = makeGeometry([{ id: 1, label: '旧' }])
  assert.equal(index(1).label, '旧')
  assert.equal(builds, 3)
})

test('createGeometryMemberIndex：几何为 null / undefined 时返回 undefined 且不缓存', () => {
  let current = null
  const index = createGeometryMemberIndex(() => current)
  assert.equal(index(1), undefined)

  // 关键：null 不能与"空 Map"等价；换成真实几何后必须能查到。
  current = { members: [{ id: 1, label: '真实' }] }
  assert.equal(index(1).label, '真实')

  current = undefined
  assert.equal(index(1), undefined)
})

test('createGeometryMemberIndex：几何没有 members 时按空表处理', () => {
  const index = createGeometryMemberIndex(() => ({}))
  assert.equal(index(1), undefined)
})
