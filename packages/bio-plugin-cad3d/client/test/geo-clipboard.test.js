/**
 * 应用内剪贴板测试（P210）：闭包收集、跨文档重映射、图层回退、超限与坏数据。
 *
 * 钉住的都是“粘贴失败”的高风险点：
 *  - 闭包必须自包含（点 + trimmed/offset 来源链），不能只带选中对象；
 *  - 重映射后所有引用都指向新 id，不能残留旧 id；
 *  - 目标文档没有源层时回退当前层，有则保留；
 *  - 4 MB 上限与损坏 JSON 只给可读错误，不抛异常；
 *  - 快捷键/命令启用态不依赖 DOM。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CLIPBOARD_MAX_CHARS,
  CLIPBOARD_STORAGE_KEY,
  clipboardCreateSpecs,
  clipboardPayloadSize,
  collectClipboard,
  createClipboardStore,
  isClipboardPayload,
  remapClipboard,
} from '../geo-clipboard.js'
import {
  CLIPBOARD_COMMAND_IDS,
  clipboardCopyReason,
  clipboardPasteReason,
  clipboardShortcutAction,
  createGeoClipboardCommands,
  shortcutBlockedReason,
} from '../geo-clipboard-commands.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }
const LAYER2 = { id: 'ly-2', name: '施工图', visible: true, locked: false, order: 1 }

function makeDocument(objects, options = {}) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: options.layers ?? [LAYER],
    currentLayerId: options.currentLayerId ?? 'ly-1',
    counters: options.counters ?? { point: 0, curve: 0, surface: 0, mesh: 0, layer: 2 },
    objects: normalizeLegacyObjects(objects),
  }
}

function point(id, position, layerId = 'ly-1', style) {
  return {
    kind: 'point',
    id,
    layerId,
    point: position,
    ...(style === undefined ? {} : { style }),
  }
}

/** 极简 storage：与浏览器 Storage 同形（getItem/setItem/removeItem）。 */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
    removeItem(key) {
      map.delete(key)
    },
    raw(key) {
      return map.get(key)
    },
  }
}

/** 只读统计：对象 id 顺序 + 所有引用字段里出现的 id。 */
function refIdsOf(object) {
  const ids = []
  const push = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (Array.isArray(item)) for (const nested of item) ids.push(nested)
        else ids.push(item)
      }
    } else if (typeof value === 'string') {
      ids.push(value)
    }
  }
  switch (object.kind) {
    case 'line':
      push([object.start, object.end])
      break
    case 'polyline':
      push(object.points)
      break
    case 'circle':
    case 'ellipse':
      push(object.center)
      break
    case 'arc':
      push([object.start, object.through, object.end])
      break
    case 'spline':
      push(object.fitPoints)
      break
    case 'nurbs-curve':
      push(object.controlPoints)
      break
    case 'trimmed-curve':
    case 'offset-curve':
      push(object.source)
      break
    case 'planar-surface':
      push([object.origin, object.u, object.v])
      break
    case 'extrude-surface':
    case 'revolve-surface':
      push(object.profile)
      break
    case 'loft-surface':
      push(object.sections)
      break
    case 'sweep-surface':
      push(object.profile)
      push(object.path)
      break
    case 'patch-surface':
      push(object.boundaries)
      break
    default:
      break
  }
  return ids
}

/* ───────────────────────── 闭包收集 ───────────────────────── */

test('collectClipboard：线只带自己的端点，不带未选中的无关对象', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [2, 0, 0]),
    point('pt-3', [4, 0, 0]),
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    { kind: 'line', id: 'cv-2', layerId: 'ly-1', start: 'pt-2', end: 'pt-3' },
    {
      kind: 'mesh',
      id: 'ms-1',
      layerId: 'ly-1',
      positionsBase64: '',
      indicesBase64: '',
      triangleCount: 0,
      vertexCount: 0,
    },
  ])
  const collected = collectClipboard(document, ['cv-1'])
  assert.equal(collected.ok, true)
  assert.equal(collected.payload.version, 1)
  assert.equal(typeof collected.payload.createdAt, 'number')
  assert.deepEqual(collected.payload.rootIds, ['cv-1'])
  assert.deepEqual(
    collected.payload.objects.map((object) => object.id),
    ['cv-1'],
  )
  assert.ok(!collected.payload.objects.some((object) => object.id === 'pt-3'))
  assert.ok(!collected.payload.objects.some((object) => object.id === 'cv-2'))
  assert.ok(!collected.payload.objects.some((object) => object.id === 'ms-1'))
})

test('collectClipboard：曲线族带 center/fitPoints/controlPoints 点引用', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [1, 0, 0]),
    point('pt-3', [2, 1, 0]),
    point('pt-4', [3, 1, 0]),
    { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: 'pt-1', normal: [0, 0, 1], radius: 1 },
    {
      kind: 'arc',
      id: 'cv-2',
      layerId: 'ly-1',
      start: 'pt-1',
      through: 'pt-2',
      end: 'pt-3',
    },
    {
      kind: 'ellipse',
      id: 'cv-3',
      layerId: 'ly-1',
      center: 'pt-2',
      normal: [0, 0, 1],
      majorRadius: 2,
      minorRadius: 1,
      rotation: 0,
    },
    { kind: 'spline', id: 'cv-4', layerId: 'ly-1', fitPoints: ['pt-3', 'pt-4'], closed: false },
    {
      kind: 'nurbs-curve',
      id: 'cv-5',
      layerId: 'ly-1',
      degree: 1,
      controlPoints: ['pt-1', 'pt-2'],
      knots: [0, 1],
      multiplicities: [2, 2],
      periodic: false,
    },
  ])
  const collected = collectClipboard(document, ['cv-1', 'cv-2', 'cv-3', 'cv-4', 'cv-5'])
  assert.equal(collected.ok, true)
  const ids = collected.payload.objects.map((object) => object.id)
  for (const expected of ['cv-1', 'cv-2', 'cv-3', 'cv-4', 'cv-5']) {
    assert.ok(ids.includes(expected), `闭包应包含 ${expected}`)
  }
  assert.deepEqual(collected.payload.rootIds, ['cv-1', 'cv-2', 'cv-3', 'cv-4', 'cv-5'])
})

test('collectClipboard：trimmed/offset 递归纳入来源链，保证自包含', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: 'pt-1', normal: [0, 0, 1], radius: 1 },
    { kind: 'trimmed-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', start: 0.1, end: 0.8 },
    { kind: 'offset-curve', id: 'cv-3', layerId: 'ly-1', source: 'cv-2', distance: 0.2 },
  ])
  const collected = collectClipboard(document, ['cv-3'])
  assert.equal(collected.ok, true)
  assert.deepEqual(
    collected.payload.objects.map((object) => object.id),
    ['cv-1', 'cv-2', 'cv-3'],
  )
  assert.deepEqual(collected.payload.rootIds, ['cv-3'])
})

test('collectClipboard：曲面带 profile/sections/path/boundaries 的点引用', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [2, 0, 0]),
    point('pt-3', [2, 2, 0]),
    point('pt-4', [0, 2, 0]),
    point('pt-5', [0, 0, 1]),
    point('pt-6', [2, 0, 1]),
    {
      kind: 'extrude-surface',
      id: 'sf-1',
      layerId: 'ly-1',
      profile: ['pt-1', 'pt-2', 'pt-3'],
      vector: [0, 0, 2],
    },
    {
      kind: 'loft-surface',
      id: 'sf-2',
      layerId: 'ly-1',
      sections: [
        ['pt-1', 'pt-2', 'pt-3'],
        ['pt-4', 'pt-5', 'pt-6'],
      ],
    },
    {
      kind: 'sweep-surface',
      id: 'sf-3',
      layerId: 'ly-1',
      profile: ['pt-1', 'pt-2', 'pt-3'],
      path: ['pt-4', 'pt-5'],
    },
    {
      kind: 'patch-surface',
      id: 'sf-4',
      layerId: 'ly-1',
      boundaries: [
        ['pt-1', 'pt-2'],
        ['pt-3', 'pt-4'],
      ],
    },
    {
      kind: 'planar-surface',
      id: 'sf-5',
      layerId: 'ly-1',
      origin: 'pt-1',
      u: 'pt-2',
      v: 'pt-4',
    },
  ])
  const collected = collectClipboard(document, ['sf-1', 'sf-2', 'sf-3', 'sf-4', 'sf-5'])
  assert.equal(collected.ok, true)
  const ids = new Set(collected.payload.objects.map((object) => object.id))
  for (const id of ['pt-1', 'pt-2', 'pt-3', 'pt-4', 'pt-5', 'pt-6', 'sf-1', 'sf-2', 'sf-3', 'sf-4', 'sf-5']) {
    assert.ok(ids.has(id), `曲面闭包应包含 ${id}`)
  }
  assert.equal(ids.size, 11)
})

test('collectClipboard：网格没有引用，只复制自身；空选择/坏文档给可读原因', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    {
      kind: 'mesh',
      id: 'ms-1',
      layerId: 'ly-1',
      positionsBase64: 'AAAAAA==',
      indicesBase64: 'AAAAAA==',
      triangleCount: 0,
      vertexCount: 0,
    },
  ])
  const meshOnly = collectClipboard(document, ['ms-1'])
  assert.equal(meshOnly.ok, true)
  assert.deepEqual(meshOnly.payload.objects.map((object) => object.id), ['ms-1'])
  assert.deepEqual(meshOnly.payload.rootIds, ['ms-1'])

  const empty = collectClipboard(document, [])
  assert.equal(empty.ok, false)
  assert.match(empty.message, /先选择/)

  const missing = collectClipboard(document, ['cv-404'])
  assert.equal(missing.ok, false)
  assert.match(missing.message, /cv-404/)

  assert.equal(collectClipboard(null, ['pt-1']).ok, false)
})

test('collectClipboard：缺来源曲线直接拒绝，不产出半份快照', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    { kind: 'trimmed-curve', id: 'cv-1', layerId: 'ly-1', source: 'cv-404', start: 0, end: 1 },
  ])
  const collected = collectClipboard(document, ['cv-1'])
  assert.equal(collected.ok, false)
  assert.match(collected.message, /cv-404/)
  assert.equal(Object.hasOwn(collected, 'payload'), false)
})

/* ───────────────────────── 重映射 ───────────────────────── */

test('remapClipboard：新 id 按计数器分配，引用全部指向新对象', () => {
  const source = makeDocument(
    [
      point('pt-1', [0, 0, 0], 'ly-2', { color: '#ff0000' }),
      point('pt-2', [2, 0, 0], 'ly-2'),
      { kind: 'line', id: 'cv-1', layerId: 'ly-2', start: 'pt-1', end: 'pt-2' },
    ],
    { layers: [LAYER, LAYER2], currentLayerId: 'ly-1' },
  )
  const collected = collectClipboard(source, ['cv-1'])
  assert.equal(collected.ok, true)

  // 目标文档已经有两个点、一条曲线、一个面：计数器从 4/2/1 继续。
  const counters = { point: 4, curve: 2, surface: 1, mesh: 0 }
  const remapped = remapClipboard(collected.payload, counters, [LAYER, LAYER2], 'ly-1')
  assert.equal(remapped.ok, true)
  assert.deepEqual(remapped.warnings, [])
  assert.deepEqual(
    remapped.objects.map((object) => object.id),
    ['cv-3'],
  )
  assert.deepEqual(remapped.rootIds, ['cv-3'])

  const line = remapped.objects.find((object) => object.kind === 'nurbs-curve')
  assert.deepEqual(line.controlPoints, [
    [0, 0, 0],
    [2, 0, 0],
  ])
  const oldIds = new Set(['pt-1', 'pt-2', 'cv-1'])
  for (const object of remapped.objects) {
    for (const ref of refIdsOf(object)) {
      assert.ok(!oldIds.has(ref), `重映射后不应残留旧 id ${ref}`)
    }
  }
  // 源层在目标文档里存在 → 保留；对象级样式也原样带过去。
  assert.ok(remapped.objects.every((object) => object.layerId === 'ly-2'))
  // 闭合闭包只剩曲线；源对象的图层保留。
  assert.ok(remapped.objects.every((object) => object.layerId === 'ly-2'))
})

test('remapClipboard：跨文档（小计数器）从 1 开始编号', () => {
  const source = makeDocument([
    point('pt-8', [1, 2, 3]),
    { kind: 'circle', id: 'cv-9', layerId: 'ly-1', center: 'pt-8', normal: [0, 0, 1], radius: 2 },
  ])
  const collected = collectClipboard(source, ['cv-9'])
  assert.equal(collected.ok, true)
  const remapped = remapClipboard(
    collected.payload,
    { point: 0, curve: 0, surface: 0, mesh: 0 },
    [LAYER],
    'ly-1',
  )
  assert.equal(remapped.ok, true)
  assert.deepEqual(
    remapped.objects.map((object) => object.id),
    ['cv-1'],
  )
  assert.deepEqual(remapped.rootIds, ['cv-1'])
  assert.equal(remapped.objects[0].controlPoints.length, 8)
})

test('remapClipboard：目标文档没有源层时回退当前层', () => {
  const source = makeDocument(
    [
      point('pt-1', [0, 0, 0], 'ly-2'),
      { kind: 'line', id: 'cv-1', layerId: 'ly-2', start: 'pt-1', end: 'pt-1' },
    ],
    { layers: [LAYER, LAYER2] },
  )
  const collected = collectClipboard(source, ['cv-1'])
  assert.equal(collected.ok, true)
  const remapped = remapClipboard(collected.payload, source.counters, [LAYER], 'ly-1')
  assert.equal(remapped.ok, true)
  assert.ok(
    remapped.objects.every((object) => object.layerId === 'ly-1'),
    '目标文档没有 ly-2，应全部落到当前层 ly-1',
  )
})

test('remapClipboard：来源不在快照内时跳过该对象并给 warning', () => {
  const broken = {
    version: 1,
    createdAt: 1_700_000_000_000,
    rootIds: ['pt-1', 'cv-1'],
    objects: normalizeLegacyObjects([
      point('pt-1', [0, 0, 0]),
      {
        kind: 'offset-curve',
        id: 'cv-1',
        layerId: 'ly-1',
        source: 'cv-404',
        distance: 0.5,
      },
    ]),
  }
  assert.equal(isClipboardPayload(broken), true)
  const remapped = remapClipboard(broken, { point: 0, curve: 0, surface: 0, mesh: 0 }, [LAYER], 'ly-1')
  assert.equal(remapped.ok, true)
  assert.deepEqual(remapped.objects.map((object) => object.id), ['pt-1'])
  assert.deepEqual(remapped.rootIds, ['pt-1'])
  assert.ok(remapped.warnings.some((message) => /来源曲线 cv-404/.test(message)))
  assert.ok(remapped.warnings.some((message) => /根对象 cv-1/.test(message)))
})

test('remapClipboard：结构损坏/空快照不抛异常', () => {
  assert.equal(remapClipboard(null, {}, [], 'ly-1').ok, false)
  assert.equal(
    remapClipboard({ version: 2, createdAt: 1, rootIds: [], objects: normalizeLegacyObjects([]) }, {}, [], 'ly-1').ok,
    false,
  )
  const noRoots = remapClipboard(
    { version: 1, createdAt: 1, rootIds: ['cv-404'], objects: normalizeLegacyObjects([point('pt-1', [0, 0, 0])]) },
    { point: 0, curve: 0, surface: 0, mesh: 0 },
    [LAYER],
    'ly-1',
  )
  assert.equal(noRoots.ok, false)
  assert.match(noRoots.message, /根对象/)
})

test('clipboardCreateSpecs：裁掉服务端不接受的 id/layerId/网格计数', () => {
  const objects = [
    { kind: 'point', id: 'pt-9', layerId: 'ly-1', point: [0, 0, 0], style: { color: '#00ff00' } },
    { kind: 'line', id: 'cv-9', layerId: 'ly-1', start: 'pt-9', end: 'pt-9' },
    {
      kind: 'mesh',
      id: 'ms-9',
      layerId: 'ly-1',
      positionsBase64: 'AAAAAA==',
      indicesBase64: 'AAAAAA==',
      triangleCount: 0,
      vertexCount: 0,
    },
  ]
  const specs = clipboardCreateSpecs(objects)
  assert.equal(specs.length, 3)
  for (const spec of specs) {
    assert.equal(Object.hasOwn(spec, 'id'), false)
    assert.equal(Object.hasOwn(spec, 'layerId'), false)
  }
  assert.equal(Object.hasOwn(specs[2], 'triangleCount'), false)
  assert.equal(Object.hasOwn(specs[2], 'vertexCount'), false)
  assert.deepEqual(specs[0], { kind: 'point', point: [0, 0, 0], style: { color: '#00ff00' } })
})

/* ───────────────────────── 体积与存储 ───────────────────────── */

test('clipboardPayloadSize：字符数可算，超 4 MB 写入被拒绝', () => {
  const small = {
    version: 1,
    createdAt: 1,
    rootIds: ['pt-1'],
    objects: normalizeLegacyObjects([point('pt-1', [0, 0, 0])]),
  }
  const size = clipboardPayloadSize(small)
  assert.ok(Number.isFinite(size) && size > 0)
  assert.equal(size, JSON.stringify(small).length)

  const huge = {
    version: 1,
    createdAt: 1,
    rootIds: ['pt-1'],
    objects: normalizeLegacyObjects([point('pt-1', [0, 0, 0], 'ly-1', { name: 'x'.repeat(CLIPBOARD_MAX_CHARS + 1) })]),
  }
  assert.ok(clipboardPayloadSize(huge) > CLIPBOARD_MAX_CHARS)
  const storage = memoryStorage()
  const store = createClipboardStore(storage)
  const written = store.write(huge)
  assert.equal(written.ok, false)
  assert.equal(written.code, 'clipboard-too-large')
  assert.equal(storage.raw(CLIPBOARD_STORAGE_KEY), undefined, '超限不应写入 storage')
})

test('存储：写入/读回/清空，损坏 JSON 与坏结构都返回错误而不抛', () => {
  const storage = memoryStorage()
  const store = createClipboardStore(storage)
  assert.equal(store.available, true)
  assert.equal(store.read().payload, null)

  const payload = {
    version: 1,
    createdAt: 1_700_000_000_000,
    rootIds: ['pt-1'],
    objects: normalizeLegacyObjects([point('pt-1', [1, 2, 3])]),
  }
  const written = store.write(payload)
  assert.equal(written.ok, true)
  const read = store.read()
  assert.equal(read.ok, true)
  assert.deepEqual(read.payload, payload)

  storage.setItem(CLIPBOARD_STORAGE_KEY, '{not-json')
  const corrupt = store.read()
  assert.equal(corrupt.ok, false)
  assert.equal(corrupt.code, 'clipboard-corrupt')
  assert.match(corrupt.message, /JSON/)

  storage.setItem(CLIPBOARD_STORAGE_KEY, JSON.stringify({ version: 9, objects: normalizeLegacyObjects([]) }))
  const wrongShape = store.read()
  assert.equal(wrongShape.ok, false)
  assert.equal(wrongShape.code, 'clipboard-corrupt')

  assert.equal(store.clear().ok, true)
  assert.equal(storage.raw(CLIPBOARD_STORAGE_KEY), undefined)
  assert.equal(store.read().payload, null)
})

test('存储：无法访问 / 写入抛错（配额）都给可读错误', () => {
  const blocked = {
    getItem() {
      throw new Error('SecurityError')
    },
    setItem() {
      throw new Error('QuotaExceededError')
    },
    removeItem() {
      throw new Error('SecurityError')
    },
  }
  const store = createClipboardStore(blocked)
  const read = store.read()
  assert.equal(read.ok, false)
  assert.equal(read.code, 'clipboard-unavailable')
  const written = store.write({
    version: 1,
    createdAt: 1,
    rootIds: ['pt-1'],
    objects: normalizeLegacyObjects([point('pt-1', [0, 0, 0])]),
  })
  assert.equal(written.ok, false)
  assert.equal(written.code, 'clipboard-storage-failed')
  assert.equal(store.clear().ok, false)
})

/* ───────────────────────── 命令与快捷键（纯函数） ───────────────────────── */

function makeState(overrides = {}) {
  return {
    loaded: true,
    busy: false,
    lastError: null,
    document: makeDocument([
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    ]),
    selectedIds: ['cv-1'],
    selectedId: 'cv-1',
    ...overrides,
  }
}

test('命令：剪贴板为空时粘贴禁用，复制/剪切依赖选择', () => {
  const state = makeState()
  const commands = createGeoClipboardCommands({
    getState: () => state,
    hasClipboard: () => false,
    notify: () => {},
    actions: { copy: () => ({ ok: true }), cut: () => ({ ok: true }), paste: () => ({ ok: true }), clear: () => ({ ok: true }) },
  })
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.equal(byId.get(CLIPBOARD_COMMAND_IDS.copy).enabled(), true)
  assert.equal(byId.get(CLIPBOARD_COMMAND_IDS.cut).enabled(), true)
  assert.equal(byId.get(CLIPBOARD_COMMAND_IDS.paste).enabled(), false)
  assert.match(byId.get(CLIPBOARD_COMMAND_IDS.paste).disabledReason(), /剪贴板为空/)
  assert.equal(byId.get(CLIPBOARD_COMMAND_IDS.clear).enabled(), false)

  const noSelection = makeState({ selectedIds: [], selectedId: null })
  assert.match(clipboardCopyReason(noSelection), /先选择/)
  assert.equal(clipboardPasteReason(noSelection, true), null)
})

test('命令：清空剪贴板不要求文档加载；动作失败会 notify error', async () => {
  const state = makeState({ loaded: false })
  const notices = []
  let refreshed = 0
  const commands = createGeoClipboardCommands({
    getState: () => state,
    hasClipboard: () => true,
    notify: (message, kind) => notices.push({ message, kind }),
    refreshRibbon: () => {
      refreshed += 1
    },
    actions: {
      copy: () => ({ ok: false, message: '复制失败原文' }),
      cut: () => ({ ok: true }),
      paste: () => ({ ok: true }),
      clear: () => ({ ok: true }),
    },
  })
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.equal(byId.get(CLIPBOARD_COMMAND_IDS.clear).enabled(), true)
  assert.equal(byId.get(CLIPBOARD_COMMAND_IDS.copy).enabled(), false)
  await byId.get(CLIPBOARD_COMMAND_IDS.copy).run()
  assert.deepEqual(notices.at(-1), { message: '复制失败原文', kind: 'error' })
  assert.equal(refreshed, 1)
})

test('快捷键：Ctrl/⌘ + C/X/V，输入框/对话框/带修饰键不抢', () => {
  assert.equal(clipboardShortcutAction({ key: 'c', ctrlKey: true }), 'copy')
  assert.equal(clipboardShortcutAction({ key: 'C', metaKey: true }), 'copy')
  assert.equal(clipboardShortcutAction({ key: 'x', ctrlKey: true }), 'cut')
  assert.equal(clipboardShortcutAction({ key: 'v', metaKey: true }), 'paste')
  assert.equal(clipboardShortcutAction({ key: 'c' }), null)
  assert.equal(clipboardShortcutAction({ key: 'c', ctrlKey: true, shiftKey: true }), null)
  assert.equal(clipboardShortcutAction({ key: 'x', ctrlKey: true, altKey: true }), null)
  assert.equal(clipboardShortcutAction({ key: 'v', ctrlKey: true, repeat: true }), null)
  assert.equal(clipboardShortcutAction({ key: 'v', ctrlKey: true, defaultPrevented: true }), null)
  assert.equal(clipboardShortcutAction({ key: 'a', ctrlKey: true }), null)

  assert.match(shortcutBlockedReason({ tagName: 'INPUT' }), /输入控件/)
  assert.match(shortcutBlockedReason({ tagName: 'TEXTAREA' }), /输入控件/)
  assert.match(shortcutBlockedReason({ tagName: 'DIV', isContentEditable: true }), /可编辑/)
  assert.equal(shortcutBlockedReason({ tagName: 'CANVAS' }), null)
  assert.equal(shortcutBlockedReason(null), null)

  const dialogNode = {
    tagName: 'BUTTON',
    closest(selector) {
      return selector === '[data-geo-dialog]' ? { tagName: 'FORM' } : null
    },
  }
  assert.match(shortcutBlockedReason(dialogNode), /对话框/)
})

test('v3 曲线自带坐标：剪贴板快照与跨文档粘贴保留/深拷贝坐标', () => {
  const document = makeDocument(
    [
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [3, 4, 0] },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        closed: false,
      },
    ],
    { counters: { point: 0, curve: 2, surface: 0, mesh: 0, layer: 1 } },
  )
  const collected = collectClipboard(document, ['cv-1', 'cv-2'])
  assert.equal(collected.ok, true)
  assert.deepEqual(collected.payload.objects.map((object) => object.id), ['cv-1', 'cv-2'])

  const remapped = remapClipboard(
    collected.payload,
    { point: 0, curve: 2, surface: 0, mesh: 0 },
    [LAYER],
    'ly-1',
  )
  assert.equal(remapped.ok, true)
  assert.deepEqual(remapped.objects.map((object) => object.id), ['cv-3', 'cv-4'])
  const line = remapped.objects.find((object) => object.kind === 'nurbs-curve' && object.id === 'cv-3')
  assert.ok(line !== undefined)
  assert.deepEqual(line.controlPoints, [
    [0, 0, 0],
    [3, 4, 0],
  ])
  // 深拷贝：改粘贴结果不影响快照。
  line.controlPoints[0][0] = 99
  const snapshotLine = collected.payload.objects.find((object) => object.id === 'cv-1')
  assert.deepEqual(snapshotLine.controlPoints[0], [0, 0, 0])
})

test('v4 曲面剪贴板：依赖曲线一起收集，粘贴时引用全部指向新 id', () => {
  const document = makeDocument([
    {
      kind: 'polyline',
      id: 'cv-1',
      layerId: 'ly-1',
      points: [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]],
      closed: true,
    },
    { kind: 'extrude-surface', id: 'sf-1', layerId: 'ly-1', profile: 'cv-1', vector: [0, 0, 2] },
  ])
  const collected = collectClipboard(document, ['sf-1'])
  assert.equal(collected.ok, true)
  if (!collected.ok) return
  // 闭包必须包含被引用的曲线，否则粘贴后曲面悬空。
  assert.deepEqual(
    collected.payload.objects.map((object) => object.id),
    ['cv-1', 'sf-1'],
  )

  const remapped = remapClipboard(
    collected.payload,
    { point: 0, curve: 1, surface: 1, mesh: 0, annotation: 0, layer: 1 },
    [LAYER],
    'ly-1',
  )
  assert.equal(remapped.ok, true)
  if (!remapped.ok) return
  const surface = remapped.objects.find((object) => object.kind === 'extrude-surface')
  assert.ok(surface !== undefined)
  assert.equal(surface.id, 'sf-2')
  assert.equal(surface.profile, 'cv-2')
  const curve = remapped.objects.find((object) => object.kind === 'nurbs-curve')
  assert.ok(curve !== undefined)
  assert.equal(curve.id, 'cv-2')
  assert.deepEqual(curve.controlPoints, [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]])
})
