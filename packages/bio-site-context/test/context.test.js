import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getLocale, setLocale } from '@building-in-one/bio-i18n'
import {
  describeTerrain,
  normalizeSiteContext,
  serializeSiteContext,
  siteContextFromDocument,
  terrainElevationAt,
} from '@building-in-one/bio-site-context'

test('SiteContext：最小合法上下文归一化 / 序列化往返', () => {
  const result = normalizeSiteContext({
    version: 1,
    location: { lat: 31.2, lng: 121.5, trueNorthDeg: 350 },
    extra: 'drop',
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.location.trueNorthDeg, -10)
  assert.equal(JSON.stringify(serializeSiteContext(result.value)).includes('extra'), false)
  const roundTrip = JSON.parse(serializeSiteContext(result.value))
  assert.equal(normalizeSiteContext(roundTrip).ok, true)
})

test('SiteContext：畸形输入返回错误且地形插值仍可用', () => {
  const bad = normalizeSiteContext({ version: 1, location: { lat: 91, lng: 0, trueNorthDeg: 0 } })
  assert.equal(bad.ok, false)
  assert.equal(bad.errors.some((text) => /lat/u.test(text)), true)
  const terrain = {
    kind: 'heightmap',
    origin: [0, 0],
    spacing: 1000,
    rows: 2,
    cols: 2,
    heights: [0, 1000, 2000, 3000],
  }
  assert.equal(terrainElevationAt(terrain, 500, 500), 1500)
  const noDoc = siteContextFromDocument(null)
  assert.equal(noDoc.ok, false)
})

test('B3-L9：describeTerrain 切换语言后返回当前语言摘要，不复用旧语言缓存', () => {
  const previous = getLocale()
  const elevation = { kind: 'elevation', elevation: 1200 }
  const heightmap = {
    kind: 'heightmap',
    origin: [0, 0],
    spacing: 1000,
    rows: 2,
    cols: 2,
    heights: [0, 500, 1000, 1500],
  }
  try {
    setLocale('zh-CN')
    assert.match(describeTerrain(elevation), /基准高程 1200\.0 mm/u)
    assert.match(describeTerrain(heightmap), /高程网格 2×2/u)

    setLocale('en-US')
    assert.match(describeTerrain(elevation), /Base elevation 1200\.0 mm/u)
    assert.match(describeTerrain(heightmap), /Elevation grid 2×2/u)

    setLocale('zh-CN')
    assert.match(describeTerrain(elevation), /基准高程 1200\.0 mm/u)
  } finally {
    setLocale(previous)
  }
})
