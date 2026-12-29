/**
 * 对象捕捉内核（`snap.ts`）的单元测试（node --test，无 DOM、无 three 渲染）。
 *
 * 钉住的是**决策点**：
 *  - 距离优先：8 px 外的端点不能抢光标正下方的最近点；
 *  - 同距带：只有与最近候选相差 ≤ 0.5 px 时优先级才参与；
 *  - 边界：半径/同距带都含等号，越界一丁点就不命中；
 *  - 顺序无关：三个候选轮转后结果必须一致（旧逐对比较会随顺序漂移）；
 *  - 网格：只取整 X/Y、Z 原样保留、浮点尾差清洗、非法输入返回 null。
 *
 * 这些错误在截图里看不出来（只是"吸附到了旁边"），只能靠单测。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SNAP_DISTANCE_BAND_PX,
  SNAP_KINDS,
  SNAP_KIND_LABELS,
  SNAP_KIND_PRIORITY,
  SNAP_RADIUS_DEFAULT,
  SNAP_RADIUS_MAX,
  SNAP_RADIUS_MIN,
  createSnapSettings,
  isSnapKind,
  pickSnapCandidate,
  snapKindLabel,
  snapPointToGrid,
  snapRadius,
} from './index.ts'
import type {
  SnapCandidate,
  SnapHit,
  SnapKind,
  SnapProject,
  SnapSettings,
  SnapViewportSize,
} from './index.ts'

/** 投影：世界 XY 直接当屏幕像素（距离可手算，便于钉边界）。 */
const identityProject: SnapProject = (point) => ({ x: point[0], y: point[1] })

/** 造一个世界点沿 X 轴、其余分量为 0 的候选。 */
function candidate(
  kind: SnapKind,
  x: number,
  patch: Partial<SnapCandidate> = {},
): SnapCandidate {
  return { kind, point: [x, 0, 0], ...patch }
}

/** 命中结果非空断言（`assert.ok` 会把类型收窄成 `SnapHit`）。 */
function expectHit(hit: SnapHit | null): SnapHit {
  if (hit === null) assert.fail('应命中，实际为 null')
  return hit
}

/** 把任意 JS 值当候选数组传给内核（模拟专业层边界上的坏数据）。 */
const asCandidates = (value: unknown): readonly SnapCandidate[] =>
  value as readonly SnapCandidate[]

/* ── 公开导出 / 类型表 ─────────────────────────────────────── */

test('index.ts 公开导出捕捉内核的函数与常量', () => {
  assert.equal(typeof createSnapSettings, 'function')
  assert.equal(typeof snapRadius, 'function')
  assert.equal(typeof pickSnapCandidate, 'function')
  assert.equal(typeof snapPointToGrid, 'function')
  assert.equal(typeof snapKindLabel, 'function')
  assert.equal(typeof isSnapKind, 'function')
  assert.equal(SNAP_KINDS.length, 8)
  assert.equal(SNAP_KIND_LABELS.node, '节点')
  assert.equal(SNAP_RADIUS_DEFAULT, 10)
  assert.equal(SNAP_DISTANCE_BAND_PX, 0.5)
  assert.equal(isSnapKind('endpoint'), true)
  assert.equal(isSnapKind('perpendicular'), false)
  assert.equal(isSnapKind(42), false)
})

test('类型表：声明顺序即优先级，8 类中文名齐备', () => {
  const expected: readonly SnapKind[] = [
    'endpoint',
    'intersection',
    'node',
    'quadrant',
    'center',
    'midpoint',
    'nearest',
    'grid',
  ]
  assert.deepEqual([...SNAP_KINDS], [...expected])
  for (let index = 0; index < expected.length; index += 1) {
    const kind = expected[index]
    assert.ok(kind !== undefined)
    assert.equal(SNAP_KIND_PRIORITY[kind], index, `${kind} 的优先级应为 ${index}`)
    assert.equal(typeof snapKindLabel(kind), 'string')
    assert.ok(snapKindLabel(kind).length > 0)
  }
  assert.deepEqual(
    Object.fromEntries(SNAP_KINDS.map((kind) => [kind, snapKindLabel(kind)])),
    {
      endpoint: '端点',
      intersection: '交点',
      node: '节点',
      quadrant: '象限',
      center: '中心',
      midpoint: '中点',
      nearest: '最近点',
      grid: '网格',
    },
  )
  // 头三档必须压过"最近点/中心"：这是任务钉住的口径。
  assert.ok(SNAP_KIND_PRIORITY.endpoint < SNAP_KIND_PRIORITY.center)
  assert.ok(SNAP_KIND_PRIORITY.intersection < SNAP_KIND_PRIORITY.nearest)
  assert.ok(SNAP_KIND_PRIORITY.node < SNAP_KIND_PRIORITY.nearest)
})

test('snapKindLabel：未知类型回退为字符串本身（JS 调用方防御）', () => {
  assert.equal(snapKindLabel('perpendicular' as SnapKind), 'perpendicular')
})

/* ── 设置 / 半径 ───────────────────────────────────────────── */

test('snapRadius：默认 10、四舍五入、clamp 5–30、非法值回默认', () => {
  assert.equal(snapRadius(10), 10)
  assert.equal(snapRadius(7.4), 7)
  assert.equal(snapRadius(7.6), 8)
  assert.equal(snapRadius(4), SNAP_RADIUS_MIN)
  assert.equal(snapRadius(31), SNAP_RADIUS_MAX)
  assert.equal(snapRadius(SNAP_RADIUS_MIN), 5)
  assert.equal(snapRadius(SNAP_RADIUS_MAX), 30)
  assert.equal(snapRadius(Number.NaN), SNAP_RADIUS_DEFAULT)
  assert.equal(snapRadius(Number.POSITIVE_INFINITY), SNAP_RADIUS_DEFAULT)
  assert.equal(snapRadius(Number.NEGATIVE_INFINITY), SNAP_RADIUS_DEFAULT)
})

test('createSnapSettings：默认开启、半径 10、几何类型全开、网格关闭', () => {
  const settings = createSnapSettings()
  assert.equal(settings.enabled, true)
  assert.equal(settings.radiusPx, 10)
  assert.equal(settings.kinds.size, 7)
  assert.equal(settings.kinds.has('grid'), false)
  for (const kind of SNAP_KINDS) {
    if (kind === 'grid') continue
    assert.equal(settings.kinds.has(kind), true, `${kind} 默认应开启`)
  }
  assert.equal(Object.isFrozen(settings), true)
})

test('createSnapSettings：覆盖字段、过滤未知类型、空集合保留、半径 clamp', () => {
  const custom = createSnapSettings({
    enabled: false,
    radiusPx: 100,
    kinds: new Set(['node', 'bogus' as SnapKind]),
  })
  assert.equal(custom.enabled, false)
  assert.equal(custom.radiusPx, SNAP_RADIUS_MAX)
  assert.deepEqual([...custom.kinds], ['node'])

  // 空集合是"全部关闭"的合法配置，不能被当成"未提供"而回退默认。
  const empty = createSnapSettings({ kinds: new Set<SnapKind>() })
  assert.equal(empty.kinds.size, 0)

  assert.equal(createSnapSettings({ radiusPx: 1 }).radiusPx, SNAP_RADIUS_MIN)
  assert.equal(createSnapSettings({ radiusPx: Number.NaN }).radiusPx, SNAP_RADIUS_DEFAULT)
})

test('createSnapSettings：非法 patch 不抛异常，回到默认值', () => {
  const fromNull = createSnapSettings(null as unknown as Partial<SnapSettings>)
  assert.equal(fromNull.enabled, true)
  assert.equal(fromNull.radiusPx, SNAP_RADIUS_DEFAULT)
  assert.equal(fromNull.kinds.size, 7)

  const fromString = createSnapSettings('nope' as unknown as Partial<SnapSettings>)
  assert.equal(fromString.enabled, true)
  assert.equal(fromString.radiusPx, SNAP_RADIUS_DEFAULT)
})

/* ── 屏幕最近命中 ──────────────────────────────────────────── */

test('命中：距离优先——最近点离光标更近时，远处端点不能抢', () => {
  const hit = expectHit(
    pickSnapCandidate(
      [candidate('endpoint', 9), candidate('nearest', 1)],
      identityProject,
      { x: 0, y: 0 },
    ),
  )
  assert.equal(hit.kind, 'nearest')
  assert.equal(hit.distance, 1)
  assert.deepEqual(hit.screen, [1, 0])
  assert.deepEqual(hit.point, [1, 0, 0])
})

test('命中：0.5 px 同距带内按优先级（端点压过更近的最近点）', () => {
  const hit = expectHit(
    pickSnapCandidate(
      [candidate('nearest', 4.6), candidate('endpoint', 5)],
      identityProject,
      { x: 0, y: 0 },
    ),
  )
  assert.equal(hit.kind, 'endpoint')
  assert.equal(hit.distance, 5)
})

test('命中：同距带边界——差 0.5 仍按优先级，差超过 0.5 就按距离', () => {
  const atBoundary = expectHit(
    pickSnapCandidate(
      [candidate('nearest', 4.6), candidate('endpoint', 5.1)],
      identityProject,
      { x: 0, y: 0 },
    ),
  )
  assert.equal(atBoundary.kind, 'endpoint')

  const beyondBoundary = expectHit(
    pickSnapCandidate(
      [candidate('nearest', 4.6), candidate('endpoint', 5.1001)],
      identityProject,
      { x: 0, y: 0 },
    ),
  )
  assert.equal(beyondBoundary.kind, 'nearest')
})

test('命中：同距同类型时先出现的候选赢（先到先得）', () => {
  const hit = expectHit(
    pickSnapCandidate(
      [candidate('endpoint', 2, { id: 'first' }), candidate('endpoint', 2, { id: 'second' })],
      identityProject,
      { x: 0, y: 0 },
    ),
  )
  assert.equal(hit.id, 'first')
})

test('命中：优先级链——逐级移除后下一类胜出（同屏同距）', () => {
  for (let index = 0; index < SNAP_KINDS.length; index += 1) {
    const active = SNAP_KINDS.slice(index)
    const candidates = active.map((kind) => candidate(kind, 0))
    const settings = createSnapSettings({ kinds: new Set(active) })
    const hit = expectHit(
      pickSnapCandidate(candidates, identityProject, { x: 0, y: 0 }, settings),
    )
    assert.equal(hit.kind, SNAP_KINDS[index])
  }
})

test('命中：结果与候选顺序无关（先取全局最近距离，再在带内比优先级）', () => {
  // 端点(10.0) 与节点(10.4) 在带内，交点(10.8) 在带外：
  // 旧逐对比较从交点开始时会被交点"挡住"端点；两步法必须始终返回端点。
  const endpoint = candidate('endpoint', 10)
  const node = candidate('node', 10.4)
  const intersection = candidate('intersection', 10.8)
  const orders: readonly (readonly SnapCandidate[])[] = [
    [endpoint, node, intersection],
    [intersection, endpoint, node],
    [node, intersection, endpoint],
  ]
  for (const candidates of orders) {
    const hit = expectHit(pickSnapCandidate(candidates, identityProject, { x: 0, y: 0 }))
    assert.equal(hit.kind, 'endpoint')
  }
})

test('命中：类型开关先过滤（关掉端点后最近点可选）', () => {
  const candidates = [candidate('endpoint', 1), candidate('midpoint', 5)]
  const onlyMidpoint = createSnapSettings({ kinds: new Set<SnapKind>(['midpoint']) })
  const hit = expectHit(pickSnapCandidate(candidates, identityProject, { x: 0, y: 0 }, onlyMidpoint))
  assert.equal(hit.kind, 'midpoint')

  const onlyEndpoint = createSnapSettings({ kinds: new Set<SnapKind>(['endpoint']) })
  assert.equal(
    expectHit(pickSnapCandidate(candidates, identityProject, { x: 0, y: 0 }, onlyEndpoint)).kind,
    'endpoint',
  )
})

test('命中：kinds 不是 Set 时按 createSnapSettings 同一口径归一', () => {
  const candidates = [candidate('endpoint', 1), candidate('node', 5)]
  const arrayKinds = {
    ...createSnapSettings(),
    kinds: ['node', 'bogus'] as unknown as ReadonlySet<SnapKind>,
  }
  const hit = expectHit(pickSnapCandidate(candidates, identityProject, { x: 0, y: 0 }, arrayKinds))
  assert.equal(hit.kind, 'node')

  const missingKinds = { enabled: true, radiusPx: 10 } as unknown as SnapSettings
  assert.equal(
    expectHit(pickSnapCandidate(candidates, identityProject, { x: 0, y: 0 }, missingKinds)).kind,
    'endpoint',
  )
})

test('命中：enabled=false 或空类型集合直接返回 null', () => {
  const candidates = [candidate('node', 1)]
  assert.equal(
    pickSnapCandidate(
      candidates,
      identityProject,
      { x: 0, y: 0 },
      createSnapSettings({ enabled: false }),
    ),
    null,
  )
  assert.equal(
    pickSnapCandidate(
      candidates,
      identityProject,
      { x: 0, y: 0 },
      createSnapSettings({ kinds: new Set<SnapKind>() }),
    ),
    null,
  )
})

test('命中：空候选 / 非法入参返回 null 且不抛异常', () => {
  const pointer = { x: 0, y: 0 }
  assert.equal(pickSnapCandidate([], identityProject, pointer), null)
  assert.equal(pickSnapCandidate(null, identityProject, pointer), null)
  assert.equal(pickSnapCandidate(undefined, identityProject, pointer), null)
  assert.equal(pickSnapCandidate(asCandidates('nope'), identityProject, pointer), null)
  assert.equal(pickSnapCandidate([candidate('node', 1)], null, pointer), null)
  assert.equal(
    pickSnapCandidate([candidate('node', 1)], 'nope' as unknown as SnapProject, pointer),
    null,
  )
  assert.equal(pickSnapCandidate([candidate('node', 1)], identityProject, null), null)
  assert.equal(
    pickSnapCandidate([candidate('node', 1)], identityProject, {
      x: Number.NaN,
      y: 0,
    }),
    null,
  )
})

test('命中：畸形候选逐条跳过，一条坏数据不影响其它候选', () => {
  const throwingProject: SnapProject = (point) => {
    if (point[0] === 1) throw new Error('project boom')
    if (point[0] === 3) return null
    return { x: point[0], y: point[1] }
  }
  const malformed = [
    null,
    { kind: 'bogus', point: [0.5, 0, 0] },
    { kind: 'endpoint', point: [0.7, 0] },
    { kind: 'endpoint', point: [0.8, Number.NaN, 0] },
    { kind: 'endpoint', point: [1, 0, 0] },
    { kind: 'endpoint', point: [3, 0, 0] },
    candidate('node', 2),
  ]
  const hit = expectHit(
    pickSnapCandidate(asCandidates(malformed), throwingProject, { x: 0, y: 0 }),
  )
  assert.equal(hit.kind, 'node')
  assert.deepEqual(hit.point, [2, 0, 0])
})

test('命中：半径边界含等号；settings 里的裸半径也会被 clamp', () => {
  const defaultSettings = createSnapSettings()
  assert.ok(
    pickSnapCandidate([candidate('node', 10)], identityProject, { x: 0, y: 0 }, defaultSettings) !==
      null,
  )
  assert.equal(
    pickSnapCandidate(
      [candidate('node', 10.0001)],
      identityProject,
      { x: 0, y: 0 },
      defaultSettings,
    ),
    null,
  )

  // 直接构造未归一化的设置（模拟专业层自己拼对象）：100 → 30，1 → 5。
  const wide: SnapSettings = { ...createSnapSettings(), radiusPx: 100 }
  assert.ok(pickSnapCandidate([candidate('node', 30)], identityProject, { x: 0, y: 0 }, wide))
  assert.equal(
    pickSnapCandidate([candidate('node', 30.0001)], identityProject, { x: 0, y: 0 }, wide),
    null,
  )

  const narrow: SnapSettings = { ...createSnapSettings(), radiusPx: 1 }
  assert.ok(pickSnapCandidate([candidate('node', 5)], identityProject, { x: 0, y: 0 }, narrow))
  assert.equal(
    pickSnapCandidate([candidate('node', 5.0001)], identityProject, { x: 0, y: 0 }, narrow),
    null,
  )
})

test('命中：project 收到 pointer 的尺寸；数组投影可用；hit 字段完整', () => {
  const sizes: (SnapViewportSize | undefined)[] = []
  const sizedProject: SnapProject = (point, size) => {
    sizes.push(size)
    return [point[0] * 2, point[1] * 2]
  }
  const endpoint = candidate('endpoint', 2, { id: 'e1' })
  const hit = expectHit(
    pickSnapCandidate([endpoint], sizedProject, {
      x: 4,
      y: 0,
      width: 800,
      height: 600,
    }),
  )
  assert.deepEqual(sizes[0], { width: 800, height: 600 })
  assert.equal(hit.kind, 'endpoint')
  assert.deepEqual(hit.screen, [4, 0])
  assert.equal(hit.distance, 0)
  assert.equal(hit.id, 'e1')
  assert.equal(hit.label, '端点')
  // point 是新数组：调用方保存命中后，专业层重建候选不会把它改掉。
  assert.notStrictEqual(hit.point, endpoint.point)
  assert.deepEqual(hit.point, [2, 0, 0])

  // 宽高缺失/非法时不传 size（投影函数可继续用闭包里的画布尺寸）。
  const noSize = [candidate('node', 1)]
  expectHit(pickSnapCandidate(noSize, sizedProject, { x: 2, y: 0 }))
  expectHit(pickSnapCandidate(noSize, sizedProject, { x: 2, y: 0, width: 0, height: 600 }))
  assert.equal(sizes[1], undefined)
  assert.equal(sizes[2], undefined)

  const labelled = expectHit(
    pickSnapCandidate(
      [candidate('node', 0, { id: 'n12', label: '节点 N12' })],
      identityProject,
      { x: 0, y: 0 },
    ),
  )
  assert.equal(labelled.label, '节点 N12')
})

test('options.filter：被挡住的近节点不参与最近距离，后面可见节点仍可命中', () => {
  const blocked = candidate('node', 0.5, { id: 'blocked' })
  const visible = candidate('node', 4, { id: 'visible' })
  const hit = expectHit(
    pickSnapCandidate(
      [blocked, visible],
      identityProject,
      { x: 0, y: 0 },
      createSnapSettings(),
      { filter: (candidate) => candidate.id !== 'blocked' },
    ),
  )
  assert.equal(hit.id, 'visible', '近候选被过滤后，不能把更远的可见候选挤出命中')
  assert.deepEqual(hit.point, [4, 0, 0])
})

test('options.filter：只在候选进入屏幕半径后才调用；全部过滤时不命中', () => {
  const seen: (string | undefined)[] = []
  const near = candidate('node', 1, { id: 'near' })
  const far = candidate('node', 100, { id: 'far' })
  const settings = createSnapSettings()
  expectHit(
    pickSnapCandidate([near, far], identityProject, { x: 0, y: 0 }, settings, {
      filter: (candidate) => {
        seen.push(candidate.id)
        return true
      },
    }),
  )
  assert.deepEqual(seen, ['near'], '屏幕外的 far 不该触发昂贵的可见性判断')

  assert.equal(
    pickSnapCandidate([near], identityProject, { x: 0, y: 0 }, settings, {
      filter: () => false,
    }),
    null,
  )
})

/* ── 网格吸附 ──────────────────────────────────────────────── */

test('网格：1 / 0.1 间距取整、负坐标归一零、返回新数组', () => {
  const source = [1.24, 2.76, 0.5] as const
  const grid = snapPointToGrid(source, 1)
  assert.deepEqual(grid, [1, 3, 0.5])
  assert.notStrictEqual(grid, source)

  assert.deepEqual(snapPointToGrid([1.24, 2.76, 0], 0.1), [1.2, 2.8, 0])
  assert.deepEqual(snapPointToGrid([-0.04, -0.96, 2], 1), [0, -1, 2])
  assert.deepEqual(snapPointToGrid([0.30000000000000004, 0.7, 0], 0.1), [0.3, 0.7, 0])
  assert.deepEqual(snapPointToGrid([2, 4, 3], 2), [2, 4, 3])
})

test('网格：只取整 X/Y，Z 原样保留', () => {
  assert.deepEqual(snapPointToGrid([1.2345, 6.789, 0.123456789], 0.5), [1, 7, 0.123456789])
  assert.deepEqual(snapPointToGrid([1.2345, 6.789, -2.5], 0.5), [1, 7, -2.5])
})

test('网格：非法点 / 非法间距返回 null', () => {
  assert.equal(snapPointToGrid(null, 1), null)
  assert.equal(snapPointToGrid(undefined, 1), null)
  assert.equal(snapPointToGrid([1, 2], 1), null)
  assert.equal(snapPointToGrid([1, 2, Number.NaN], 1), null)
  assert.equal(snapPointToGrid([1, 2, 3], 0), null)
  assert.equal(snapPointToGrid([1, 2, 3], -1), null)
  assert.equal(snapPointToGrid([1, 2, 3], Number.NaN), null)
  assert.equal(snapPointToGrid([1, 2, 3], Number.POSITIVE_INFINITY), null)
})
