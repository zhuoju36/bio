/**
 * P4 曲面/网格合批模块单测（子进程加载真 three，见 `.fixture.mjs`）。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const fixture = fileURLToPath(new URL('./geo-surface-batch.fixture.mjs', import.meta.url))

test('P4 曲面/网格合批：分组、id 映射、选中、增量、LOD、删除、边界线', () => {
  const output = execFileSync(process.execPath, [fixture], {
    encoding: 'utf8',
    timeout: 120_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const payload = JSON.parse(output)
  assert.equal(payload.ok, true)
  const labels = payload.results.map((entry) => entry.label)
  for (const expected of [
    '分组/分块/id→记录映射',
    '选中只改顶点色',
    '增量同拓扑原地更新',
    '增量拓扑变化只重建分组',
    'LOD bbox 渲染 + 完整网格拾取',
    '删除脏更新',
    '边界线合批 + 预览',
    '分组键',
  ]) {
    assert.ok(labels.includes(expected), `缺少用例 ${expected}`)
  }
  const grouped = payload.results.find((entry) => entry.label === '分组/分块/id→记录映射')
  assert.equal(grouped.info.records, 6, '每个条目一条记录')
  assert.equal(grouped.info.pickProxies, 6, '每个对象一个拾取代理')
  assert.equal(grouped.info.drawObjects, 5, '6 个对象压成 5 个绘制对象')
  assert.equal(grouped.info.groups, 4, '分组键只按材质语义 + LOD')
  const lod = payload.results.find((entry) => entry.label === 'LOD bbox 渲染 + 完整网格拾取')
  assert.equal(lod.sourceVertexCount, 81, '完整网格 9×9 顶点')
})
