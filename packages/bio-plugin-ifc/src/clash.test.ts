/**
 * M3 碰撞检查宿主侧单测。
 *
 * 分两部分：
 *  - **引擎**：用合成盒子（假 `geometryPageV2`）验证硬碰撞/间隙/去重/预算/空几何/
 *    对齐变换。不跑 WASM，秒级。
 *  - **HTTP**：用真实 fixture 的两份拷贝（完全重叠）走 `handleBimApi`，钉住
 *    `POST /api/bim/clash` 的契约与错误码。
 */

import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  BIM_CLASH_ROUTE,
  IfcLinkRegistry,
  IfcViewerService,
  buildClashElements,
  clashElements,
  computeClashes,
  handleBimApi,
} from './index.ts'
import type {
  ClashChunk,
  ClashGeometryPageLike,
  ClashGeometrySource,
  IfcApiHost,
  IfcApiResponse,
} from './index.ts'

type Vec3 = [number, number, number]

const FIXTURE_PATH = fileURLToPath(
  new URL('../../bio-ifc-webifc/test/fixtures/minimal-IFC4.ifc', import.meta.url),
)

/** 轴对齐盒子 → 8 顶点 / 12 三角形（单位：米）。 */
function boxMesh(min: Vec3, max: Vec3): { positions: Float32Array; indices: Uint32Array } {
  const xs = [min[0], max[0]]
  const ys = [min[1], max[1]]
  const zs = [min[2], max[2]]
  const corners: Vec3[] = [
    [xs[0]!, ys[0]!, zs[0]!],
    [xs[1]!, ys[0]!, zs[0]!],
    [xs[1]!, ys[1]!, zs[0]!],
    [xs[0]!, ys[1]!, zs[0]!],
    [xs[0]!, ys[0]!, zs[1]!],
    [xs[1]!, ys[0]!, zs[1]!],
    [xs[1]!, ys[1]!, zs[1]!],
    [xs[0]!, ys[1]!, zs[1]!],
  ]
  const positions = new Float32Array(corners.length * 3)
  for (let index = 0; index < corners.length; index += 1) {
    positions[index * 3] = corners[index]![0]
    positions[index * 3 + 1] = corners[index]![1]
    positions[index * 3 + 2] = corners[index]![2]
  }
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, // z = min
    4, 6, 5, 4, 7, 6, // z = max
    0, 4, 5, 0, 5, 1, // y = min
    3, 2, 6, 3, 6, 7, // y = max
    0, 3, 7, 0, 7, 4, // x = min
    1, 5, 6, 1, 6, 2, // x = max
  ])
  return { positions, indices }
}

function chunk(elementId: string, min: Vec3, max: Vec3): ClashChunk {
  return { elementId, ...boxMesh(min, max) }
}

/** 假几何源：每个元素 = 一页（数组下标即页序），`pending` 按页推进。 */
function fakeService(pages: readonly (readonly ClashChunk[])[]): ClashGeometrySource {
  let pageIndex = 0
  const total = pages.reduce((sum, page) => sum + page.length, 0)
  return {
    async geometryPageV2(offset, limit): Promise<ClashGeometryPageLike> {
      const chunks = pages[pageIndex] ?? []
      pageIndex += 1
      return {
        offset,
        limit,
        // 宿主的 total 是"当前已缓存的 chunk 总数"：这里模拟第一页就能看到
        // 全部总数（缓存已命中），客户端必须按 offset/total 继续翻页。
        total,
        pending: pageIndex < pages.length,
        chunks,
      }
    },
  }
}

function emptyService(): ClashGeometrySource {
  return fakeService([])
}

const IDENTITY = {
  translate: [0, 0, 0] as const,
  rotateZ: 0,
  scale: 1,
  unitScale: 1,
}

test('引擎：两个相交盒子 → 一条硬碰撞，点/严重度可用', async () => {
  const report = await computeClashes({
    linkA: { id: 'lnk-1', service: fakeService([[chunk('40', [0, 0, 0], [1, 1, 1])]]) },
    linkB: { id: 'lnk-2', service: fakeService([[chunk('41', [0.5, 0.5, 0.5], [1.5, 1.5, 1.5])]]) },
  })
  assert.equal(report.clashes.length, 1)
  const clash = report.clashes[0]!
  assert.equal(clash.kind, 'hard')
  assert.equal(clash.elementA, '40')
  assert.equal(clash.elementB, '41')
  assert.ok(clash.point.every((value) => Number.isFinite(value)))
  assert.ok(['low', 'medium', 'high'].includes(clash.severity ?? ''))
  assert.equal(report.stats.links, 2)
  assert.equal(report.stats.elementsA, 1)
  assert.equal(report.stats.elementsB, 1)
  assert.equal(report.stats.pairCandidates, 1)
  assert.equal(report.stats.pairsTested, 1)
  assert.ok(report.stats.trianglesTested > 0)
  assert.equal(report.stats.coordinateSpace, 'file')
  assert.equal(report.stats.truncated, false)
  assert.deepEqual(report.stats.truncationReasons, [])
})

test('引擎：分开的盒子（无 clearance）→ 0 条', async () => {
  const report = await computeClashes({
    linkA: { id: 'lnk-1', service: fakeService([[chunk('40', [0, 0, 0], [1, 1, 1])]]) },
    linkB: { id: 'lnk-2', service: fakeService([[chunk('41', [3, 0, 0], [4, 1, 1])]]) },
  })
  assert.deepEqual(report.clashes, [])
  assert.equal(report.stats.pairCandidates, 0)
  assert.equal(report.stats.truncated, false)
})

test('引擎：间隙 0.05 m、clearance 0.1 m → clearance 命中（distance≈0.05）', async () => {
  const report = await computeClashes({
    linkA: { id: 'lnk-1', service: fakeService([[chunk('40', [0, 0, 0], [1, 1, 1])]]) },
    linkB: { id: 'lnk-2', service: fakeService([[chunk('41', [1.05, 0, 0], [2.05, 1, 1])]]) },
    clearance: 0.1,
  })
  assert.equal(report.clashes.length, 1)
  const clash = report.clashes[0]!
  assert.equal(clash.kind, 'clearance')
  assert.ok((clash.distance ?? -1) > 0.049 && (clash.distance ?? -1) < 0.051, `distance=${clash.distance}`)
  assert.equal(clash.severity, 'low')
})

test('引擎：间隙 0.2 m > clearance 0.1 m → 不命中', async () => {
  const report = await computeClashes({
    linkA: { id: 'lnk-1', service: fakeService([[chunk('40', [0, 0, 0], [1, 1, 1])]]) },
    linkB: { id: 'lnk-2', service: fakeService([[chunk('41', [1.2, 0, 0], [2.2, 1, 1])]]) },
    clearance: 0.1,
  })
  assert.deepEqual(report.clashes, [])
})

test('引擎：同一构件对（多 chunk / 多个相交三角形）只留一条', async () => {
  const report = await computeClashes({
    linkA: {
      id: 'lnk-1',
      service: fakeService([[
        chunk('40', [0, 0, 0], [1, 1, 1]),
        chunk('40', [0.2, 0.2, 0.2], [1.2, 1.2, 1.2]),
      ]]),
    },
    linkB: { id: 'lnk-2', service: fakeService([[chunk('41', [0.4, 0.4, 0.4], [1.4, 1.4, 1.4])]]) },
  })
  assert.equal(report.stats.elementsA, 1)
  assert.equal(report.clashes.length, 1)
  assert.equal(report.clashes[0]!.elementA, '40')
})

test('引擎：多页几何按页拉全（不只看第一页）', async () => {
  const report = await computeClashes({
    linkA: {
      id: 'lnk-1',
      service: fakeService([
        [chunk('40', [0, 0, 0], [1, 1, 1])],
        [chunk('41', [10, 0, 0], [11, 1, 1])],
      ]),
    },
    linkB: { id: 'lnk-2', service: fakeService([[chunk('42', [10.5, 0.5, 0.5], [11.5, 1.5, 1.5])]]) },
  })
  assert.equal(report.stats.elementsA, 2)
  assert.equal(report.clashes.length, 1)
  assert.equal(report.clashes[0]!.elementA, '41')
})

test('引擎：缓存已就绪（pending=false）但 total > limit → 仍要翻完所有页', async () => {
  const report = await computeClashes({
    linkA: {
      id: 'lnk-1',
      service: fakeService([
        [chunk('40', [0, 0, 0], [1, 1, 1])],
        [chunk('41', [10, 0, 0], [11, 1, 1])],
      ]),
    },
    linkB: { id: 'lnk-2', service: fakeService([[chunk('42', [10.5, 0.5, 0.5], [11.5, 1.5, 1.5])]]) },
  })
  assert.equal(report.stats.elementsA, 2)
  assert.equal(report.clashes.length, 1)
  assert.equal(report.clashes[0]!.elementA, '41')
})

test('引擎：maxPairs 截断显式上报 truncated', async () => {
  const chunksA: ClashChunk[] = []
  const chunksB: ClashChunk[] = []
  for (let index = 0; index < 5; index += 1) {
    chunksA.push(chunk(`a${index}`, [index * 0.1, 0, 0], [index * 0.1 + 1, 1, 1]))
    chunksB.push(chunk(`b${index}`, [0.5, 0.5, 0.5], [1.5, 1.5, 1.5]))
  }
  const report = await computeClashes({
    linkA: { id: 'lnk-1', service: fakeService([chunksA]) },
    linkB: { id: 'lnk-2', service: fakeService([chunksB]) },
    maxPairs: 3,
  })
  assert.equal(report.stats.truncated, true)
  assert.ok(report.stats.truncationReasons.includes('pairs'))
  assert.equal(report.stats.pairCandidates, 3)
  assert.equal(report.stats.pairsTested, 3)
  assert.ok(report.stats.elementsA === 5 && report.stats.elementsB === 5)
})

test('引擎：maxResults 截断显式上报 truncated', async () => {
  const chunksA: ClashChunk[] = []
  const chunksB: ClashChunk[] = []
  for (let index = 0; index < 5; index += 1) {
    chunksA.push(chunk(`a${index}`, [index * 0.1, 0, 0], [index * 0.1 + 1, 1, 1]))
    chunksB.push(chunk(`b${index}`, [0.5, 0.5, 0.5], [1.5, 1.5, 1.5]))
  }
  const report = await computeClashes({
    linkA: { id: 'lnk-1', service: fakeService([chunksA]) },
    linkB: { id: 'lnk-2', service: fakeService([chunksB]) },
    maxResults: 1,
  })
  assert.equal(report.clashes.length, 1)
  assert.equal(report.stats.truncated, true)
  assert.ok(report.stats.truncationReasons.includes('results'))
})

test('引擎：时间预算用尽 → truncated（time）', () => {
  let calls = 0
  const report = clashElements({
    linkA: 'lnk-1',
    linkB: 'lnk-2',
    elementsA: buildClashElements([
      { elementId: '40', ...boxMesh([0, 0, 0], [1, 1, 1]) },
    ]),
    elementsB: buildClashElements([
      { elementId: '41', ...boxMesh([0.5, 0.5, 0.5], [1.5, 1.5, 1.5]) },
    ]),
    timeLimitMs: 1,
    now: () => {
      calls += 1
      return 1_000 + calls
    },
  })
  assert.equal(report.stats.truncated, true)
  assert.ok(report.stats.truncationReasons.includes('time'))
})

test('引擎：空几何 → 0 条、统计为零、不截断', async () => {
  const report = await computeClashes({
    linkA: { id: 'lnk-1', service: emptyService() },
    linkB: { id: 'lnk-2', service: emptyService() },
  })
  assert.deepEqual(report.clashes, [])
  assert.equal(report.stats.elementsA, 0)
  assert.equal(report.stats.elementsB, 0)
  assert.equal(report.stats.pairCandidates, 0)
  assert.equal(report.stats.trianglesTested, 0)
  assert.equal(report.stats.truncated, false)
})

test('引擎：transformB 平移后不再相交；transformA 平移后结果点落在项目坐标', async () => {
  const far = await computeClashes({
    linkA: { id: 'lnk-1', service: fakeService([[chunk('40', [0, 0, 0], [1, 1, 1])]]), transform: IDENTITY },
    linkB: {
      id: 'lnk-2',
      service: fakeService([[chunk('41', [0, 0, 0], [1, 1, 1])]]),
      transform: { translate: [5, 0, 0], rotateZ: 0, scale: 1, unitScale: 1 },
    },
  })
  assert.deepEqual(far.clashes, [])
  assert.equal(far.stats.coordinateSpace, 'aligned')

  const near = await computeClashes({
    linkA: { id: 'lnk-1', service: fakeService([[chunk('40', [0, 0, 0], [1, 1, 1])]]), transform: IDENTITY },
    linkB: {
      id: 'lnk-2',
      service: fakeService([[chunk('41', [0, 0, 0], [1, 1, 1])]]),
      transform: { translate: [0.9, 0, 0], rotateZ: 0, scale: 1, unitScale: 1 },
    },
  })
  assert.equal(near.clashes.length, 1)
  assert.ok(near.clashes[0]!.point[0] >= 0.8999, `point=${String(near.clashes[0]!.point)}`)
  assert.equal(near.stats.coordinateSpace, 'aligned')
})

test('buildClashElements：多 chunk 重定基索引 + 变换烘焙', () => {
  const elements = buildClashElements(
    [
      chunk('40', [0, 0, 0], [1, 1, 1]),
      chunk('40', [2, 0, 0], [3, 1, 1]),
    ],
    { translate: [10, 0, 0], rotateZ: 0, scale: 1, unitScale: 1 },
  )
  assert.equal(elements.length, 1)
  const element = elements[0]!
  assert.equal(element.triangleCount, 24)
  assert.ok(element.bounds.min[0] >= 10 - 1e-6)
  assert.ok(element.bounds.max[0] >= 13 - 1e-6)
  for (let index = 0; index < element.indices.length; index += 1) {
    assert.ok(element.indices[index]! < element.positions.length / 3)
  }
})

// ── HTTP ────────────────────────────────────────────────────────────

function createHost(): IfcApiHost {
  const serviceOptions = { log: () => {}, workerLog: false, cacheDir: false as const }
  return {
    service: new IfcViewerService(serviceOptions),
    links: new IfcLinkRegistry({ serviceOptions }),
  }
}

async function request(
  host: IfcApiHost,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<IfcApiResponse> {
  return handleBimApi(host, {
    method,
    pathname,
    search: new URLSearchParams(''),
    body,
  })
}

async function json(
  host: IfcApiHost,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, any> }> {
  const response = await request(host, method, pathname, body)
  assert.ok('json' in response, `期望 JSON 响应（${method} ${pathname}）`)
  return { status: response.status, body: response.json as Record<string, any> }
}

test('HTTP：两份完全重叠的 IFC → 硬碰撞；错误码与预算门禁', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-clash-http-'))
  const host = createHost()
  try {
    const arch = join(dir, '建筑.ifc')
    const struct = join(dir, '结构.ifc')
    copyFileSync(FIXTURE_PATH, arch)
    copyFileSync(FIXTURE_PATH, struct)
    const first = await json(host, 'POST', '/api/ifc/links', {
      path: arch,
      discipline: 'arch',
      displayName: '建筑',
    })
    const second = await json(host, 'POST', '/api/ifc/links', {
      path: struct,
      discipline: 'struct',
      displayName: '结构',
    })
    assert.equal(first.body['link'].id, 'lnk-1')
    assert.equal(second.body['link'].id, 'lnk-2')

    const result = await json(host, 'POST', BIM_CLASH_ROUTE, {
      linkA: 'lnk-1',
      linkB: 'lnk-2',
    })
    assert.equal(result.status, 200)
    assert.equal(result.body['ok'], true)
    assert.ok(Array.isArray(result.body['clashes']))
    assert.ok(result.body['clashes'].length > 0, '完全重叠的两份 IFC 必须报硬碰撞')
    const clash = result.body['clashes'][0]
    assert.equal(clash.kind, 'hard')
    assert.equal(clash.linkA, 'lnk-1')
    assert.equal(clash.linkB, 'lnk-2')
    assert.equal(result.body['stats'].links, 2)
    assert.equal(result.body['stats'].elementsA, 1)
    assert.equal(result.body['stats'].elementsB, 1)
    assert.equal(result.body['stats'].coordinateSpace, 'file')
    assert.equal(result.body['stats'].truncated, false)

    // 把第二条链接平移 10 m 后不再碰撞（transform 由请求体传入）。
    const moved = await json(host, 'POST', BIM_CLASH_ROUTE, {
      linkA: 'lnk-1',
      linkB: 'lnk-2',
      transformB: { translate: [10, 0, 0], rotateZ: 0, scale: 1, unitScale: 1 },
    })
    assert.equal(moved.status, 200)
    assert.deepEqual(moved.body['clashes'], [])
    assert.equal(moved.body['stats'].coordinateSpace, 'aligned')

    // 未知链接 → 404 ifc-link-not-found。
    const missing = await json(host, 'POST', BIM_CLASH_ROUTE, {
      linkA: 'lnk-1',
      linkB: 'lnk-404',
    })
    assert.equal(missing.status, 404)
    assert.equal(missing.body['error'].code, 'ifc-link-not-found')

    // 同一链接 → 400 bim-clash-invalid。
    const same = await json(host, 'POST', BIM_CLASH_ROUTE, {
      linkA: 'lnk-1',
      linkB: 'lnk-1',
    })
    assert.equal(same.status, 400)
    assert.equal(same.body['error'].code, 'bim-clash-invalid')

    // 超硬上限 → 400 bim-clash-budget（与参数错误分开）。
    const budget = await json(host, 'POST', BIM_CLASH_ROUTE, {
      linkA: 'lnk-1',
      linkB: 'lnk-2',
      maxResults: 10_000_000,
    })
    assert.equal(budget.status, 400)
    assert.equal(budget.body['error'].code, 'bim-clash-budget')

    // 非数字 clearance → bim-clash-invalid。
    const badClearance = await json(host, 'POST', BIM_CLASH_ROUTE, {
      linkA: 'lnk-1',
      linkB: 'lnk-2',
      clearance: '0.1',
    })
    assert.equal(badClearance.status, 400)
    assert.equal(badClearance.body['error'].code, 'bim-clash-invalid')

    // 只接受 POST。
    const wrongMethod = await json(host, 'GET', BIM_CLASH_ROUTE)
    assert.equal(wrongMethod.status, 405)
  } finally {
    host.links.closeAll()
    host.service.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
