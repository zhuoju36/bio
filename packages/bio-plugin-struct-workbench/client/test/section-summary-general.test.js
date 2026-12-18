/**
 * 通用截面在**客户端摘要层**的几何与标签。
 *
 * 权威值来自服务端的 `section-props`；这里锁住浏览器侧同一口径：直接读
 * part 的显式 A/J/Iv/Iw，不经过形状公式、不用圆形反推。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { frameSectionDerived, partGeometry, partLabel } from '../section-summary.js'

const C30 = {
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 30_000_000, nu: 0.2, density: 0 },
}

const PART = {
  id: 'part-1',
  role: 'concrete',
  materialId: 'mat-1',
  shape: 'general',
  A: 0.5,
  Iv: 0.02,
  Iw: 0.03,
  J: 0.04,
  Asv: 0.4,
  Asw: 0.35,
  Wv: 0.1,
  Ww: 0.2,
  h: 0.7,
}

test('partGeometry：general 直接使用显式特性，标签不写假轮廓', () => {
  const geometry = partGeometry(PART)
  assert.ok(geometry !== undefined)
  assert.equal(geometry.A, 0.5)
  assert.equal(geometry.Iv, 0.02)
  assert.equal(geometry.Iw, 0.03)
  assert.equal(geometry.J, 0.04)
  assert.equal(geometry.Asv, 0.4)
  assert.equal(geometry.Asw, 0.35)
  assert.match(partLabel(PART), /通用截面/)
})

test('frameSectionDerived：无质量材料的通用截面照常给出 EA / EI / GJ', () => {
  const section = {
    id: 'sec-1',
    name: 'GENERAL1',
    family: 'frame',
    kind: 'uniform',
    parts: [PART],
  }
  const derived = frameSectionDerived(section, [C30])
  assert.ok(derived !== undefined)
  assert.equal(derived.A, 0.5)
  assert.equal(derived.J, 0.04)
  assert.equal(derived.massPerLength, 0)
  assert.equal(derived.EA, 0.5 * 30_000_000 * 1000)
  assert.equal(derived.EIv, 0.02 * 30_000_000 * 1000)
  assert.equal(derived.EIw, 0.03 * 30_000_000 * 1000)
})
