/**
 * `site-context.js` 的契约测试（ADR-0065 M0）。
 *
 * 这里钉住的是**持久化格式与校验口径**，因为 M1/M2 的下游（日照、指标）都
 * 直接消费这些字段：口径漂移不会报错，只会让面积/真北悄悄算错。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SITE_CONTEXT_SERVICE_ID,
  SITE_CONTEXT_VERSION,
  SITE_ROLES,
  SITE_STRING_KEYS,
  boundaryPolygonFromDocument,
  clearRole,
  describeTerrain,
  isSiteRole,
  markRole,
  normalizeSiteContext,
  normalizeTrueNorthDeg,
  parseSiteContext,
  polygonArea2d,
  readRole,
  serializeSiteContext,
  siteContextFromDocument,
  terrainElevationAt,
} from '@building-in-one/bio-site-context'

/** 最小合法场地上下文。 */
function minimalLocation(overrides = {}) {
  return { lat: 31.2, lng: 121.5, trueNorthDeg: 350, ...overrides }
}

/** 一个最小 `ArchDocument` 外壳：只带场地逻辑会读的字段。 */
function documentWith({ userStrings, objects = [] } = {}) {
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, layer: 1, block: 0 },
    ...(userStrings === undefined ? {} : { userStrings }),
    objects,
  }
}

/** 闭合折线对象。 */
function closedPolyline(id, vertices, extra = {}) {
  return {
    kind: 'polyline',
    id,
    layerId: 'ly-1',
    vertices,
    closed: true,
    ...extra,
  }
}

test('常量：版本 1、服务 id 形如 <plugin>.<name>.v<major>、键名与角色固定', () => {
  assert.equal(SITE_CONTEXT_VERSION, 1)
  assert.equal(SITE_CONTEXT_SERVICE_ID, 'site.context.v1')
  assert.equal(SITE_STRING_KEYS.context, 'bio.site.context.v1')
  assert.equal(SITE_STRING_KEYS.role, 'bio.site.role')
  assert.deepEqual(SITE_ROLES, ['site-boundary', 'setback', 'terrain', 'context-body'])
  assert.equal(isSiteRole('site-boundary'), true)
  assert.equal(isSiteRole('boundary'), false)
})

test('归一化：最小上下文只保留已知字段，未知字段丢弃', () => {
  const result = normalizeSiteContext({
    version: 1,
    location: { ...minimalLocation(), extra: 'drop-me' },
    unknownRoot: { a: 1 },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, {
    version: 1,
    location: { lat: 31.2, lng: 121.5, trueNorthDeg: -10 },
  })
  assert.equal('unknownRoot' in result.value, false)
  assert.equal('extra' in result.value.location, false)
})

test('归一化：完整字段逐项保留，空约束/空规则表被省略', () => {
  const result = normalizeSiteContext({
    version: 1,
    location: {
      cityName: '上海市',
      lat: 31.2,
      lng: 121.5,
      altitude: 4.5,
      trueNorthDeg: -30,
    },
    siteBoundary: { objectId: 'cv-1', netArea: 100, polygon2d: [[0, 0], [10, 0], [10, 10], [0, 10]] },
    constraints: {
      maxHeight: 80,
      maxFar: 2.5,
      maxDensity: 0.45,
      setbackRules: { default: 5, bySide: { north: 8, east: 3 } },
    },
    contextOccluders: ['ms-1', 'ms-2'],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, {
    version: 1,
    location: { cityName: '上海市', lat: 31.2, lng: 121.5, altitude: 4.5, trueNorthDeg: -30 },
    siteBoundary: {
      objectId: 'cv-1',
      netArea: 100,
      polygon2d: [[0, 0], [10, 0], [10, 10], [0, 10]],
    },
    constraints: {
      maxHeight: 80,
      maxFar: 2.5,
      maxDensity: 0.45,
      setbackRules: { default: 5, bySide: { north: 8, east: 3 } },
    },
    contextOccluders: ['ms-1', 'ms-2'],
  })

  const empty = normalizeSiteContext({
    version: 1,
    location: minimalLocation(),
    constraints: { setbackRules: {} },
  })
  assert.equal(empty.ok, true)
  assert.equal('constraints' in empty.value, false, '空约束不写出空壳')
})

test('归一化：真北角归一化到 (-180, 180]，边界值可判定', () => {
  assert.equal(normalizeTrueNorthDeg(-180), 180)
  assert.equal(normalizeTrueNorthDeg(180), 180)
  assert.equal(normalizeTrueNorthDeg(0), 0)
  assert.equal(normalizeTrueNorthDeg(270), -90)
  assert.equal(normalizeTrueNorthDeg(-270), 90)
  assert.equal(normalizeTrueNorthDeg(360), 0)
  assert.equal(normalizeTrueNorthDeg(-360), 0)

  const north = normalizeSiteContext({
    version: 1,
    location: minimalLocation({ trueNorthDeg: 180 }),
  })
  assert.equal(north.ok, true)
  assert.equal(north.value.location.trueNorthDeg, 180)
  const negative = normalizeSiteContext({
    version: 1,
    location: minimalLocation({ trueNorthDeg: -180 }),
  })
  assert.equal(negative.ok, true)
  assert.equal(negative.value.location.trueNorthDeg, 180)
})

test('归一化：版本、经纬度、必填缺失与真北越界都是 {ok:false,errors}', () => {
  const cases = [
    [{ version: 2, location: minimalLocation() }, /version/],
    [{ version: 1 }, /location/],
    [{ version: 1, location: { lng: 1, trueNorthDeg: 0 } }, /location\.lat/],
    [{ version: 1, location: minimalLocation({ lat: 90.1 }) }, /lat/],
    [{ version: 1, location: minimalLocation({ lat: -90.1 }) }, /lat/],
    [{ version: 1, location: minimalLocation({ lng: 180.1 }) }, /lng/],
    [{ version: 1, location: minimalLocation({ lng: -180.1 }) }, /lng/],
    [{ version: 1, location: minimalLocation({ trueNorthDeg: 360.1 }) }, /trueNorthDeg/],
    [{ version: 1, location: minimalLocation({ trueNorthDeg: -360.1 }) }, /trueNorthDeg/],
    [{ version: 1, location: { ...minimalLocation(), altitude: Number.NaN } }, /altitude/],
    [{ version: 1, location: { ...minimalLocation(), cityName: '  ' } }, /cityName/],
    ['not-an-object', /必须是对象/],
  ]
  for (const [input, pattern] of cases) {
    const result = normalizeSiteContext(input)
    assert.equal(result.ok, false, `应判非法：${JSON.stringify(input)}`)
    assert.match(result.errors.join('；'), pattern)
  }
  // 边界值合法：_90 / _180 可以落在端点。
  assert.equal(
    normalizeSiteContext({ version: 1, location: minimalLocation({ lat: -90, lng: -180 }) }).ok,
    true,
  )
})

test('归一化：面积/高度/退距必须有限且 > 0，多边形至少 3 个 [x,y]', () => {
  const base = { version: 1, location: minimalLocation() }
  const cases = [
    [{ ...base, siteBoundary: { objectId: 'cv-1', netArea: 0 } }, /netArea/],
    [{ ...base, siteBoundary: { objectId: 'cv-1', netArea: -1 } }, /netArea/],
    [{ ...base, siteBoundary: { objectId: 'cv-1', netArea: Number.POSITIVE_INFINITY } }, /netArea/],
    [{ ...base, siteBoundary: { objectId: '', netArea: 1 } }, /objectId/],
    [{ ...base, siteBoundary: { objectId: 'cv-1', polygon2d: [[0, 0], [1, 1]] } }, /至少需要 3 个点/],
    [{ ...base, siteBoundary: { objectId: 'cv-1', polygon2d: [[0, 0], [1, 1], [2, Number.NaN]] } }, /有限数/],
    [{ ...base, siteBoundary: { objectId: 'cv-1', polygon2d: [[0, 0], [1, 1], [2]] } }, /\[x, y\]/],
    [{ ...base, constraints: { maxHeight: 0 } }, /maxHeight/],
    [{ ...base, constraints: { maxFar: -2 } }, /maxFar/],
    [{ ...base, constraints: { maxDensity: 0 } }, /maxDensity/],
    [{ ...base, constraints: { setbackRules: { default: 0 } } }, /setbackRules\.default/],
    [{ ...base, constraints: { setbackRules: { bySide: { north: -3 } } } }, /bySide\.north/],
    [{ ...base, contextOccluders: ['ms-1', 42] }, /contextOccluders\[1\]/],
  ]
  for (const [input, pattern] of cases) {
    const result = normalizeSiteContext(input)
    assert.equal(result.ok, false, `应判非法：${JSON.stringify(input)}`)
    assert.match(result.errors.join('；'), pattern)
  }
})

test('序列化：紧凑、字段顺序稳定、bySide 键排序；非法结构抛 TypeError', () => {
  const text = serializeSiteContext({
    version: 1,
    location: { trueNorthDeg: 10, lng: 121.5, lat: 31.2, cityName: '上海市' },
    constraints: { setbackRules: { bySide: { north: 8, east: 3 } } },
  })
  assert.equal(
    text,
    '{"version":1,"location":{"cityName":"上海市","lat":31.2,"lng":121.5,"trueNorthDeg":10},' +
      '"constraints":{"setbackRules":{"bySide":{"east":3,"north":8}}}}',
  )
  assert.equal(/\s/.test(text), false, 'userStrings 里不写空白')
  assert.throws(
    () => serializeSiteContext({ version: 2, location: minimalLocation() }),
    TypeError,
  )
})

test('解析：合法往返；坏 JSON/坏结构给可读 reason 且不抛', () => {
  const context = {
    version: 1,
    location: { cityName: '上海市', lat: 31.2, lng: 121.5, trueNorthDeg: 350 },
    siteBoundary: { objectId: 'cv-1', netArea: 100, polygon2d: [[0, 0], [10, 0], [10, 10]] },
    constraints: { maxHeight: 80, setbackRules: { default: 5, bySide: { north: 8 } } },
    contextOccluders: ['ms-1'],
  }
  const parsed = parseSiteContext(serializeSiteContext(context))
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, normalizeSiteContext(context).value)

  const badJson = parseSiteContext('{not json')
  assert.equal(badJson.ok, false)
  assert.match(badJson.reason, /JSON 解析失败/)

  const badShape = parseSiteContext('{"version":2,"location":{"lat":1,"lng":2,"trueNorthDeg":0}}')
  assert.equal(badShape.ok, false)
  assert.match(badShape.reason, /版本|version/)

  const nonString = parseSiteContext(undefined)
  assert.equal(nonString.ok, false)
  assert.match(nonString.reason, /JSON 字符串/)
})

test('角色标记：只增删 bio.site.role，保留其它键，返回新对象', () => {
  const original = Object.freeze({ '项目编号': 'P-1', note: 'keep' })
  const marked = markRole(original, 'site-boundary')
  assert.notEqual(marked, original)
  assert.deepEqual(marked, {
    '项目编号': 'P-1',
    note: 'keep',
    [SITE_STRING_KEYS.role]: 'site-boundary',
  })
  assert.equal(original[SITE_STRING_KEYS.role], undefined, '不得修改入参')
  assert.equal(readRole(marked), 'site-boundary')

  const cleared = clearRole(marked)
  assert.notEqual(cleared, marked)
  assert.deepEqual(cleared, { '项目编号': 'P-1', note: 'keep' })
  assert.equal(readRole(cleared), undefined)
  assert.deepEqual(clearRole(undefined), {}, '没有 userStrings 时返回空对象而不是 undefined')
  assert.deepEqual(markRole(undefined, 'terrain'), { [SITE_STRING_KEYS.role]: 'terrain' })
})

test('角色标记：未知角色与非对象 userStrings 抛 TypeError；未知角色值读成 undefined', () => {
  assert.throws(() => markRole({}, 'boundary'), /未知的场地角色/)
  assert.throws(() => markRole('not-an-object', 'site-boundary'), /userStrings/)
  assert.equal(readRole({ [SITE_STRING_KEYS.role]: 'boundary' }), undefined)
  assert.equal(readRole({ [SITE_STRING_KEYS.role]: 42 }), undefined)
  assert.equal(readRole(undefined), undefined)
})

test('polygonArea2d：shoelace 绝对值、忽略 Z、退化返回 0', () => {
  assert.equal(polygonArea2d([[0, 0], [10, 0], [10, 10], [0, 10]]), 100)
  assert.equal(polygonArea2d([[0, 0], [0, 10], [10, 10], [10, 0]]), 100, '绕向不影响面积')
  assert.equal(polygonArea2d([[0, 0], [4, 0], [0, 3]]), 6)
  assert.equal(polygonArea2d([[0, 0, 9], [4, 0, 9], [0, 3, 9]]), 6, '忽略 Z')
  assert.equal(polygonArea2d([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]), 100, '重复首点不重复计')
  assert.equal(polygonArea2d([[0, 0], [1, 1]]), 0)
  assert.equal(polygonArea2d([[0, 0], [1, 1], [2, 2]]), 0)
  assert.equal(polygonArea2d([[0, 0], [1, 1], [2, Number.NaN]]), 0)
  assert.equal(polygonArea2d([]), 0)
})

test('boundaryPolygonFromDocument：闭合折线可取，未闭合/点不足/找不到对象给 reason', () => {
  const document = documentWith({
    objects: [
      closedPolyline('cv-1', [[0, 0, 5], [10, 0, 5], [10, 10, 5], [0, 10, 5]]),
      { ...closedPolyline('cv-2', [[0, 0, 0], [1, 1, 0]]), vertices: [[0, 0, 0], [1, 1, 0]] },
      { kind: 'polyline', id: 'cv-3', layerId: 'ly-1', vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], closed: false },
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    ],
  })

  const ok = boundaryPolygonFromDocument(document, 'cv-1')
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.points, [[0, 0], [10, 0], [10, 10], [0, 10]])

  const tooFew = boundaryPolygonFromDocument(document, 'cv-2')
  assert.equal(tooFew.ok, false)
  assert.match(tooFew.reason, /至少需要 3 个不同顶点/)

  const open = boundaryPolygonFromDocument(document, 'cv-3')
  assert.equal(open.ok, false)
  assert.match(open.reason, /未闭合/)

  const missing = boundaryPolygonFromDocument(document, 'cv-404')
  assert.equal(missing.ok, false)
  assert.match(missing.reason, /找不到对象/)

  const wrongKind = boundaryPolygonFromDocument(document, 'pt-1')
  assert.equal(wrongKind.ok, false)
  assert.match(wrongKind.reason, /不是闭合曲线/)
})

test('boundaryPolygonFromDocument：闭合复合曲线（直线分段）与整圆可用', () => {
  const polycurve = {
    kind: 'polycurve',
    id: 'cv-10',
    layerId: 'ly-1',
    closed: true,
    continuity: 'g0',
    segments: [
      { kind: 'line', start: [0, 0, 0], end: [4, 0, 0] },
      { kind: 'line', start: [4, 0, 0], end: [4, 3, 0] },
      { kind: 'line', start: [4, 3, 0], end: [0, 0, 0] },
    ],
  }
  const circle = {
    kind: 'arc',
    id: 'cv-11',
    layerId: 'ly-1',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    radius: 2,
    startAngle: 0,
    endAngle: Math.PI * 2,
  }
  const document = documentWith({ objects: [polycurve, circle] })

  const curve = boundaryPolygonFromDocument(document, 'cv-10')
  assert.equal(curve.ok, true)
  assert.equal(curve.points.length, 3)
  assert.equal(polygonArea2d(curve.points), 6)

  const round = boundaryPolygonFromDocument(document, 'cv-11')
  assert.equal(round.ok, true)
  assert.equal(round.points.length, 64)
  assert.ok(Math.abs(polygonArea2d(round.points) - Math.PI * 4) < 0.05, '采样圆面积接近 πr²')
})

test('siteContextFromDocument：读 userStrings；缺失/坏 JSON 给 reason 不抛', () => {
  const context = {
    version: 1,
    location: { cityName: '上海市', lat: 31.2, lng: 121.5, trueNorthDeg: 350 },
  }
  const document = documentWith({
    userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(context), '项目编号': 'P-1' },
  })
  const parsed = siteContextFromDocument(document)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, normalizeSiteContext(context).value)

  const noStrings = siteContextFromDocument(documentWith())
  assert.equal(noStrings.ok, false)
  assert.match(noStrings.reason, /缺少 userStrings/)

  const noContext = siteContextFromDocument(documentWith({ userStrings: { note: 'x' } }))
  assert.equal(noContext.ok, false)
  assert.match(noContext.reason, /bio\.site\.context\.v1/)

  const badJson = siteContextFromDocument(
    documentWith({ userStrings: { [SITE_STRING_KEYS.context]: '{"version":"x"}' } }),
  )
  assert.equal(badJson.ok, false)
  assert.match(badJson.reason, /结构不合法/)
})

test('siteContextFromDocument：角色红线补进 siteBoundary（objectId + shoelace 面积）', () => {
  const context = {
    version: 1,
    location: { lat: 31.2, lng: 121.5, trueNorthDeg: 0 },
  }
  const document = documentWith({
    userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(context) },
    objects: [
      closedPolyline(
        'cv-1',
        [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]],
        { userStrings: markRole({ note: '红线' }, 'site-boundary') },
      ),
    ],
  })
  const parsed = siteContextFromDocument(document)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value.siteBoundary, {
    objectId: 'cv-1',
    netArea: 100,
    polygon2d: [[0, 0], [10, 0], [10, 10], [0, 10]],
  })

  // 角色对象几何坏了：保留绑定关系，不静默丢掉 objectId。
  const broken = documentWith({
    userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(context) },
    objects: [
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        vertices: [[0, 0, 0], [1, 0, 0]],
        closed: true,
        userStrings: markRole({}, 'site-boundary'),
      },
    ],
  })
  const brokenParsed = siteContextFromDocument(broken)
  assert.equal(brokenParsed.ok, true)
  assert.deepEqual(brokenParsed.value.siteBoundary, { objectId: 'cv-2' })
})

/* ── M2：地形（terrain）─────────────────────────────────────────── */

/** 2×2 高程网格：h00=0 / h10=1000 / h01=2000 / h11=3000（行优先）。 */
function heightmapTerrain(overrides = {}) {
  return {
    kind: 'heightmap',
    origin: [0, 0],
    spacing: 1000,
    rows: 2,
    cols: 2,
    heights: [0, 1000, 2000, 3000],
    ...overrides,
  }
}

test('terrain：elevation 归一化 + 序列化往返（字段顺序稳定）', () => {
  const result = normalizeSiteContext({
    version: 1,
    location: minimalLocation(),
    terrain: { kind: 'elevation', elevation: -1500, unknown: 'drop' },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.terrain, { kind: 'elevation', elevation: -1500 })
  const serialized = serializeSiteContext(result.value)
  assert.equal(serialized.includes('unknown'), false, '未知字段不进序列化')
  const roundtrip = parseSiteContext(serialized)
  assert.equal(roundtrip.ok, true)
  assert.deepEqual(roundtrip.value, result.value)
  assert.equal(terrainElevationAt(result.value.terrain, 0, 0), -1500)
  assert.equal(terrainElevationAt(result.value.terrain, 99999, -99999), -1500)
})

test('terrain：heightmap 归一化 + 双线性插值（含越界钳制，不外推）', () => {
  const result = normalizeSiteContext({
    version: 1,
    location: minimalLocation(),
    terrain: heightmapTerrain(),
  })
  assert.equal(result.ok, true)
  const terrain = result.value.terrain
  assert.deepEqual(terrain, heightmapTerrain())
  // 四个节点值。
  assert.equal(terrainElevationAt(terrain, 0, 0), 0)
  assert.equal(terrainElevationAt(terrain, 1000, 0), 1000)
  assert.equal(terrainElevationAt(terrain, 0, 1000), 2000)
  assert.equal(terrainElevationAt(terrain, 1000, 1000), 3000)
  // 网格中心 = 四个节点的双线性均值。
  assert.equal(terrainElevationAt(terrain, 500, 500), 1500)
  assert.equal(terrainElevationAt(terrain, 250, 750), 1750)
  // 越界钳制到边界节点（不外推）。
  assert.equal(terrainElevationAt(terrain, -5000, -5000), 0)
  assert.equal(terrainElevationAt(terrain, 5000, 5000), 3000)
  // 非法坐标/非法地形 → null。
  assert.equal(terrainElevationAt(terrain, Number.NaN, 0), null)
  assert.equal(terrainElevationAt({ kind: 'elevation', elevation: Number.NaN }, 0, 0), null)
})

test('terrain：坏地形只报 terrain.* 错误，不连累其它合法字段', () => {
  const result = normalizeSiteContext({
    version: 1,
    location: minimalLocation(),
    constraints: { maxHeight: 30000 },
    terrain: { kind: 'heightmap', origin: [0, 0], spacing: 0, rows: 2, cols: 2, heights: [0] },
  })
  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 1, `只应有一条错误，实际：${result.errors.join('；')}`)
  assert.match(result.errors[0], /terrain\.spacing/)
  // 其它字段合法：错误信息里不应出现 location/constraints。
  assert.equal(result.errors.some((error) => /location|constraints/.test(error)), false)

  // rows/cols 至少 2；heights 长度必须 rows×cols；数值必须有限。
  for (const [terrain, pattern] of [
    [heightmapTerrain({ rows: 1 }), /terrain\.rows/],
    [heightmapTerrain({ cols: 1 }), /terrain\.cols/],
    [heightmapTerrain({ heights: [0, 1, 2] }), /terrain\.heights 长度/],
    [heightmapTerrain({ heights: [0, 1, 2, Number.NaN] }), /terrain\.heights\[3\]/],
    [heightmapTerrain({ origin: [0] }), /terrain\.origin/],
    [{ kind: 'tin' }, /terrain\.kind/],
  ]) {
    const bad = normalizeSiteContext({ version: 1, location: minimalLocation(), terrain })
    assert.equal(bad.ok, false)
    assert.match(bad.errors.join('；'), pattern)
  }
})

test('terrain：没有 terrain 的旧 context 仍合法；坏 JSON 里的 terrain 给可读 reason', () => {
  const legacy = normalizeSiteContext({ version: 1, location: minimalLocation() })
  assert.equal(legacy.ok, true)
  assert.equal('terrain' in legacy.value, false, '旧上下文归一化不凭空加 terrain')
  assert.equal(serializeSiteContext(legacy.value).includes('terrain'), false)

  const parsed = parseSiteContext(
    JSON.stringify({ version: 1, location: minimalLocation(), terrain: { kind: 'heightmap', heights: [] } }),
  )
  assert.equal(parsed.ok, false)
  assert.match(parsed.reason, /terrain/)
})

test('terrain：describeTerrain 的两种形态文字', () => {
  assert.match(describeTerrain({ kind: 'elevation', elevation: 12000 }), /12000\.0 mm.*12\.00 m/)
  assert.match(describeTerrain(heightmapTerrain()), /高程网格 2×2/)
  assert.match(describeTerrain(heightmapTerrain()), /0\.0–3000\.0 mm/)
  assert.equal(describeTerrain(undefined), '未设置')
})
