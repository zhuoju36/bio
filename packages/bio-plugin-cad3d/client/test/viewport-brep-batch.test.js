/**
 * M3 视口级验收：B-Rep bbox 占位合批（子进程加载真 three）。
 *
 * 断言在 `.fixture.mjs`：1200 bbox → 少量 draw 对象；拾取语义不变；选择只改
 * 顶点色；网格到达/删除走增量；小文档回退逐对象。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const fixture = fileURLToPath(new URL('./viewport-brep-batch.fixture.mjs', import.meta.url))

test('M3 bbox 合批：合批/拾取/选择/增量/小文档回退', () => {
  const output = execFileSync(process.execPath, [fixture], {
    encoding: 'utf8',
    timeout: 240_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const payload = JSON.parse(output)
  assert.equal(payload.ok, true)
  const labels = payload.results.map((entry) => entry.label)
  for (const expected of [
    '合批生效',
    '拾取语义',
    '选择只改顶点色',
    '网格到达摘除占位',
    '删除增量',
    '小文档逐对象回退',
  ]) {
    assert.ok(labels.includes(expected), `缺少用例 ${expected}`)
  }
  const batch = payload.results.find((entry) => entry.label === '合批生效')
  assert.equal(batch.info.records, 1200)
  assert.ok(batch.info.drawObjects <= 16, `1200 bbox 压到 ≤16 个 draw 对象，实际 ${batch.info.drawObjects}`)
  assert.equal(batch.info.pickProxies, batch.info.groups)
  const selection = payload.results.find((entry) => entry.label === '选择只改顶点色')
  assert.ok(selection.selectionUpdates >= 2)
  const mesh = payload.results.find((entry) => entry.label === '网格到达摘除占位')
  assert.equal(mesh.records, 1199)
  assert.equal(mesh.rebuildCount, 9, '摘除一个占位只重建一个分块')
})
