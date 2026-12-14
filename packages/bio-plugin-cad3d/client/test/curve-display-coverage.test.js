/**
 * 回归守卫：`data.curves` 里的每一种曲线 kind 都必须进入绘制层。
 *
 * 背景（2026-12-14 实测）：曲线统一（ADR-0061 / R4）后，直线/圆弧/椭圆/
 * 多段线/复合曲线与 NURBS 一样都放在 `data.curves`，但 `geo-viewport.js` 的
 * `SAMPLED_CURVE_KINDS` 还停留在旧的三种（nurbs/trimmed/offset）。结果是
 * 新建直线/圆/弧/椭圆/多段线"文档里有、属性面板显示、视口不画"。
 *
 * 这里不实例化 three/WebGL：直接比对 `GEO_CURVE_KINDS` 与视口源码里的
 * 绘制白名单，少一个就失败；防止下次再漏。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { GEO_CURVE_KINDS } from '../geo-model.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const VIEWPORT_SOURCE = readFileSync(resolve(HERE, '../geo-viewport.js'), 'utf8')

function readSampledCurveKinds() {
  const match = VIEWPORT_SOURCE.match(/const SAMPLED_CURVE_KINDS = Object\.freeze\(\[([\s\S]*?)\]\)/)
  assert.ok(match, 'geo-viewport.js 里应存在 SAMPLED_CURVE_KINDS 清单')
  return [...match[1].matchAll(/'([a-z-]+)'/g)].map((item) => item[1])
}

test('绘制白名单覆盖 GEO_CURVE_KINDS 的全部曲线种类', () => {
  const drawable = readSampledCurveKinds()
  for (const kind of GEO_CURVE_KINDS) {
    assert.ok(
      drawable.includes(kind),
      `曲线种类 ${kind} 在 data.curves 里，但 SAMPLED_CURVE_KINDS 未包含它 → 会被视口跳过（不显示）`,
    )
  }
})

test('绘制白名单没有把非曲线 kind 混进来', () => {
  const drawable = readSampledCurveKinds()
  for (const kind of drawable) {
    assert.ok(GEO_CURVE_KINDS.includes(kind), `${kind} 不在 GEO_CURVE_KINDS 里`)
  }
})
