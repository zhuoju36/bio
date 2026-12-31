/**
 * 视口点显示接线（源码断言）：孤立节点批次必须和常规节点共用 `showNodes`。
 *
 * `viewport.js` 的挂载闭包需要 DOM / three，Node 测试不能直接实例化；这里钉
 * 住 `rebuildIsolatedJoints` 的入参口径：`showNodes` 触发「点显示：隐藏」时
 * 不再只过滤逐节点隐藏集合，否则孤立节点会在隐藏后残留成几个点。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('./viewport.js', import.meta.url), 'utf8')

function sourceBlock(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `viewport.js 里找不到：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.notEqual(end, -1, `viewport.js 里找不到块结束标记：${endMarker}`)
  return source.slice(start, end)
}

test('viewport.js：隐藏点显示时孤立节点整类不绘制（与常规节点同口径）', () => {
  const block = sourceBlock(
    'const rebuildIsolatedJoints = () => {',
    '    const rebuildLinks =',
  )
  assert.match(block, /visibleIsolatedJointsOf\(store\.document, \{/)
  assert.match(block, /showNodes: store\.showNodes !== false/)
  assert.match(block, /hiddenJointIds: hiddenJointSet\(\)/)
})
