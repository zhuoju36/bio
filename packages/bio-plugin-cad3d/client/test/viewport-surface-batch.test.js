/**
 * P4 视口级验收：曲面/网格合批 + LOD + P2/P3 增量（子进程加载真 three）。
 *
 * 断言都在 `.fixture.mjs` 里：合批生效/回退报告、`sceneDigest().surfaces`
 * 与未合批路径等价、选择快路径只改色、增量（同拓扑/拓扑变化/删除/隐藏）、
 * surfaceSession 网格增量、LOD bbox 占位与拾取语义。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const fixture = fileURLToPath(new URL('./viewport-surface-batch.fixture.mjs', import.meta.url))

test('P4 曲面合批：合批/LOD/增量/选择/摘要在视口里逐字段一致', () => {
  const output = execFileSync(process.execPath, [fixture], {
    encoding: 'utf8',
    timeout: 240_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const payload = JSON.parse(output)
  assert.equal(payload.ok, true)
  const labels = payload.results.map((entry) => entry.label)
  for (const expected of [
    '合批生效 + 回退报告',
    '合批 vs 逐对象 sceneDigest 等价',
    '选择快路径只改色',
    '曲面同拓扑增量',
    '网格拓扑变化只重建分组',
    '删除合批曲面',
    '隐藏合批曲面',
    'surfaceSession 网格增量',
    'LOD bbox + 拾取语义',
  ]) {
    assert.ok(labels.includes(expected), `缺少用例 ${expected}`)
  }
  const batch = payload.results.find((entry) => entry.label === '合批生效 + 回退报告')
  assert.equal(batch.info.records, 180)
  assert.ok(batch.info.drawObjects <= 8, '180 个曲面/网格压到 ≤8 个绘制对象')
  const lod = payload.results.find((entry) => entry.label === 'LOD bbox + 拾取语义')
  assert.equal(lod.lodFar.lodProxy, lod.lodFar.records, '远处全部 bbox 占位')
  assert.equal(lod.hit.id, 'psf-1', 'LOD 切换不改变拾取语义')
  assert.ok(lod.lodFar.drawObjects <= 4)
})
