/**
 * M3 bbox 占位合批模块单测（子进程加载真 three，见 `.fixture.mjs`）。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const fixture = fileURLToPath(new URL('./geo-brep-batch.fixture.mjs', import.meta.url))

test('M3 B-Rep bbox 合批：分组/拾取/选中/增量/sync/释放', () => {
  const output = execFileSync(process.execPath, [fixture], {
    encoding: 'utf8',
    timeout: 120_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const payload = JSON.parse(output)
  assert.equal(payload.ok, true)
  const labels = payload.results.map((entry) => entry.label)
  for (const expected of [
    '分组/分块/id 映射',
    '拾取代理 faceIndex 反查',
    '选中只改顶点色',
    'sync 差异',
    '释放',
  ]) {
    assert.ok(labels.includes(expected), `缺少用例 ${expected}`)
  }
  const grouped = payload.results.find((entry) => entry.label === '分组/分块/id 映射')
  assert.equal(grouped.info.records, 5000)
  assert.equal(grouped.info.drawObjects, grouped.info.groups, '一组一个 draw object')
  assert.equal(grouped.info.pickProxies, grouped.info.groups, '一组一个拾取代理')
  assert.equal(grouped.info.vertices, 5000 * 8)
  assert.equal(grouped.info.triangles, 5000 * 12)
  assert.ok(grouped.info.drawObjects <= 8, '5000 bbox 压到 ≤8 个绘制对象')
  const picked = payload.results.find((entry) => entry.label === '拾取代理 faceIndex 反查')
  assert.equal(picked.id, 'near', '拾取代理命中语义与逐对象一致')
})
