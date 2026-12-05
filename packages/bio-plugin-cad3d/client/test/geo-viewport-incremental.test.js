/**
 * P2 场景增量的一致性验收：在**子进程**里加载真 three + geo-viewport。
 *
 * 为什么不在本进程直接 import：`bio-plugin-cad3d` 的客户端代码在浏览器里由
 * 宿主的 import map 提供 `three`，包本身不依赖 three（保持发布体积），Node
 * 测试默认解析不到。子进程用 `three-loader.mjs` 把 `three` 指到工作区已安装
 * 的那份（只在测试进程生效），从而能真的跑一遍场景构建/增量更新。
 *
 * 断言全部在 fixture 里：每个用例用 `sceneDigest()` 对比“增量更新后的场景”
 * 与“用最终文档全量重建的场景”，曲线/点/逐对象/渲染摘要必须逐项相等；回退
 * 场景还必须报告回退原因（不能静默画错）。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const fixture = fileURLToPath(new URL('./viewport-incremental.fixture.mjs', import.meta.url))

test('P2 场景增量：更新/删除/回退渲染结果与全量重建逐字段一致', () => {
  const output = execFileSync(process.execPath, [fixture], {
    encoding: 'utf8',
    timeout: 180_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const payload = JSON.parse(output)
  assert.equal(payload.ok, true)
  const labels = payload.results.map((entry) => entry.label)
  for (const expected of ['更新曲线', '更新点', '删除曲线', '更新曲面', '批量更新曲线', '撤销删除回退']) {
    assert.ok(labels.includes(expected), `缺少用例 ${expected}`)
  }
  const applied = payload.results.filter((entry) => entry.delta?.applied === true)
  assert.ok(applied.length >= 5, `至少 5 个用例应走增量：${JSON.stringify(payload.results)}`)
  const fallback = payload.results.filter((entry) => entry.delta?.applied === false)
  assert.ok(
    fallback.some((entry) => entry.delta?.reason === 'added-objects'),
    '新增对象必须显式回退全量重建',
  )
  assert.ok(
    fallback.some((entry) => entry.delta?.reason === 'layers'),
    '图层结构变化必须显式回退全量重建',
  )
})
