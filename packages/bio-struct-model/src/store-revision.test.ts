/**
 * `StructModelStore.revision`：读路径派生缓存的版本号。
 *
 * 读路径缓存以 `(工作区, revision)` 为键（`examples/bio-demo-web/src/derivation-cache.ts`），
 * 所以"每个改变文档的入口恰好 +1"是**正确性**要求，不是计数美观：
 *  - 漏 +1 → 编辑后仍命中旧 IR（静默错误）；
 *  - 多 +1 → 只是多一次派生（性能问题）。
 *
 * 这里钉住四类入口：命令、撤销/重做、事务（整批只算一版）、换仓库（新号，
 * 进程内全局唯一，撤销/打开不会撞键）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StructModelStore } from './store.ts'

/** 最小可编辑仓库：没有构件/荷载，只用来数修订号（v7 的 `addJoint` 写无引用结点）。 */
function freshStore(): StructModelStore {
  return new StructModelStore({ name: '修订号测试', members: [] })
}

test('revision：新仓库有正整数修订号；两个仓库不会拿到同一个号', () => {
  const first = freshStore()
  const second = freshStore()
  assert.ok(Number.isInteger(first.revision) && first.revision > 0)
  assert.ok(Number.isInteger(second.revision) && second.revision > 0)
  // 打开 / 撤销 / 重做 / 换工作区都会新建仓库；同号会让缓存把旧 IR 当成新文档。
  assert.notEqual(second.revision, first.revision, '不同仓库的修订号必须不同（进程级唯一）')
  assert.ok(second.revision > first.revision, '修订号只增不减')
})

test('revision：执行一条命令 +1', () => {
  const store = freshStore()
  const before = store.revision
  store.addJoint([1, 0, 0])
  assert.equal(store.revision, before + 1)
  store.addJoint([2, 0, 0])
  assert.equal(store.revision, before + 2, '每条命令各算一版')
})

test('revision：命令失败 / 无实际改动（文档没变）不加号', () => {
  const store = freshStore()
  const jointId = store.addJoint([1, 0, 0])
  const before = store.revision
  // v7 的 addJoint 对同坐标是**吸附复用**（幂等），不是一条改动：不写文档、不占撤销步。
  assert.equal(store.addJoint([1, 0, 0]), jointId)
  assert.equal(store.revision, before, '吸附复用没有改动文档，不能换版本号')
  // 明确失败的编辑（移动不存在的结点）：文档一个字节都没变，同样不能换版本号。
  assert.throws(() => store.updateJoint(999, [2, 0, 0]), /不存在/)
  assert.equal(store.revision, before)
})

test('revision：undo / redo 各 +1；栈空时不动', () => {
  const store = freshStore()
  store.addJoint([1, 0, 0])
  const afterEdit = store.revision

  assert.equal(store.undo(), true)
  assert.equal(store.revision, afterEdit + 1, '撤销改的是当前文档，读路径必须重新派生')

  assert.equal(store.redo(), true)
  assert.equal(store.revision, afterEdit + 2)

  // 撤到底之后再撤：没有命令可执行，文档不变，号也不该动。
  assert.equal(store.undo(), true)
  const afterFirstUndo = store.revision
  assert.equal(store.undo(), false)
  assert.equal(store.revision, afterFirstUndo, '没有可撤销的步骤时不换版本号')
  assert.equal(store.redo(), true)
  const afterRedo = store.revision
  assert.equal(store.redo(), false)
  assert.equal(store.revision, afterRedo, '没有可重做的步骤时不换版本号')
})

test('revision：事务整批只 +1（两条子命令也只算一次文档版本）', () => {
  const store = freshStore()
  const before = store.revision
  store.transaction('新建两个无引用结点', (inner) => {
    inner.addJoint([1, 0, 0])
    inner.addJoint([2, 0, 0])
  })
  assert.equal(store.revision, before + 1, '一次用户动作 = 一个文档版本，不是每条子命令一版')
  assert.equal(store.undo(), true, '整批仍是一条撤销步')
  assert.equal(store.revision, before + 2)
})

test('revision：空事务（没有子命令）不换版本号', () => {
  const store = freshStore()
  const before = store.revision
  store.transaction('什么都不做', () => {})
  assert.equal(store.revision, before)
})
