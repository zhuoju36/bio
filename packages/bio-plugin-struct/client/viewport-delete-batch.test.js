/**
 * 视口删除接线（源码断言）：批量节点删除必须是一次请求。
 *
 * viewport.js 的挂载闭包需要 DOM / three / fetch，Node 测试拿不到；这里只钉
 * 接线本身：Delete 键与右键菜单都调用批量删除器，批量删除器只发一条
 * `POST /api/struct/joints/batch-remove`、只刷新一次、不再逐节点 DELETE。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const CLIENTS = fileURLToPath(new URL('.', import.meta.url))
const source = readFileSync(join(CLIENTS, 'viewport.js'), 'utf8')

function sourceBlock(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `viewport.js 里找不到：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.notEqual(end, -1, `viewport.js 里找不到块结束标记：${endMarker}`)
  return source.slice(start, end)
}

test('viewport.js：Delete 键与右键菜单的孤立节点删除都走批量删除器（不逐节点发请求）', () => {
  const deleteKey = sourceBlock(
    'const deleteCurrentSelection = async () => {',
    'const runSelectionAction = async (action) => {',
  )
  const menuAction = sourceBlock(
    'const runSelectionAction = async (action) => {',
    '    /**',
  )
  assert.match(deleteKey, /await deleteJointsByIds\(operation\.ids\)/)
  assert.doesNotMatch(deleteKey, /for \(const id of operation\.ids\) await deleteJointById/)
  assert.match(menuAction, /await deleteJointsByIds\(summary\.isolatedJointIds\)/)
  assert.doesNotMatch(menuAction, /for \(const id of summary\.isolatedJointIds\) await deleteJointById/)
})

test('viewport.js：批量节点删除只发一次 batch-remove、只刷新一次并只弹一条汇总 toast', () => {
  const batch = sourceBlock(
    'const deleteJointsByIds = async (ids) => {',
    '    const deleteAxesByIds = async (ids) => {',
  )
  assert.match(batch, /deleteJointsBatchRequest\(wanted\)/, '走 batch-remove 请求体')
  assert.equal((batch.match(/requestDraw\(/g) ?? []).length, 1, '一次批量请求，不是逐节点 DELETE')
  assert.doesNotMatch(batch, /deleteJointById/, '批量路径不得回退到逐节点删除器')
  assert.equal(
    (batch.match(/await store\.refreshDocument\(\)/g) ?? []).length,
    1,
    '一次刷新，不是每个节点各刷一次',
  )
  assert.match(batch, /delete-isolated-batch-done/, '多节点删除给一条汇总 toast')
})
