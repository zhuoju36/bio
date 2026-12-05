/**
 * 原生控制网命令表测试（P258/S5）。
 *
 * 钉住"能力表 false 时明确禁用、不发请求、不伪造控制网"：
 *  - 无 binary/握手失败 → 4 条命令全部禁用，`disabledReason` 就是原生原因原文；
 *  - 可用但还没建网 → 「控制网曲面…」可用，另三条给"先建一张"的原因；
 *  - 有网 → 四条可用；建/显示在选择多于 1 个对象时给可读原因；
 *  - `resolveControlNetSpec`：无选择用默认 3×3，选中四角曲面用精确 2×2。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONTROL_NET_COMMAND_IDS,
} from '../geo-control-net.js'
import {
  createGeoControlNetCommands,
  resolveControlNetSpec,
} from '../geo-control-net-commands.js'

const NET = {
  surfaceId: 'surface-1',
  degreeU: 1,
  degreeV: 1,
  poles: [
    [
      [0, 0, 0],
      [0, 1, 0],
    ],
    [
      [1, 0, 0],
      [1, 1, 0],
    ],
  ],
  weights: null,
  rational: false,
  knotsU: [],
  knotsV: [],
  multiplicitiesU: [],
  multiplicitiesV: [],
  periodic: false,
}

const DOCUMENT = {
  format: 'bio-arch',
  version: 4,
  units: 'm',
  tolerance: 1e-6,
  counters: { point: 0, curve: 1, surface: 2 },
  objects: normalizeLegacyObjects([
    { kind: 'polyline', id: 'cv-1', points: [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]], closed: true },
    { kind: 'planar-surface', id: 'sf-1', boundaries: ['cv-1'] },
    { kind: 'extrude-surface', id: 'sf-2', profile: ['cv-1'], vector: [0, 0, 2] },
  ]),
}

function commandsFor({ geoState, controlState }) {
  const calls = []
  const commands = createGeoControlNetCommands({
    getGeoState: () => geoState,
    getControlState: () => controlState,
    notify: () => {},
    refreshRibbon: () => {},
    actions: {
      show: () => {
        calls.push('show')
        return { ok: true }
      },
      pole: () => {
        calls.push('pole')
        return { ok: true }
      },
      rebuild: () => {
        calls.push('rebuild')
        return { ok: true }
      },
      off: () => {
        calls.push('off')
        return { ok: true }
      },
    },
  })
  return { commands, calls }
}

const IDS = [
  CONTROL_NET_COMMAND_IDS.show,
  CONTROL_NET_COMMAND_IDS.pole,
  CONTROL_NET_COMMAND_IDS.rebuild,
  CONTROL_NET_COMMAND_IDS.off,
]

test('无 binary：四条命令全部禁用，原因就是原生原因（不发请求）', async () => {
  const { commands, calls } = commandsFor({
    geoState: { document: DOCUMENT, selectedIds: [], busy: false },
    controlState: {
      status: {
        available: false,
        reason: '未设置 BIO_OCCT_NATIVE_BIN（原生 sidecar 路径）',
      },
      net: null,
      busy: false,
    },
  })
  assert.deepEqual(commands.map((command) => command.id), IDS)
  assert.ok(commands.every((command) => command.group === 'cad3d-surface-net'))
  assert.ok(commands.every((command) => command.enabled() === false))
  for (const command of commands) {
    assert.match(command.disabledReason(), /原生控制网不可用/)
    assert.match(command.disabledReason(), /BIO_OCCT_NATIVE_BIN/)
  }
  // run() 即使被直接调用也只报告原因，不触发 action（命令层不会静默失败）。
  for (const command of commands) await command.run()
  assert.deepEqual(calls, [])
})

test('未查询能力：显示"正在读取…"而不是假装可用', () => {
  const { commands } = commandsFor({
    geoState: { document: DOCUMENT, selectedIds: [], busy: false },
    controlState: { status: null, net: null, busy: false },
  })
  assert.ok(commands.every((command) => command.enabled() === false))
  assert.match(commands[0].disabledReason(), /正在读取/)
})

test('可用但还没建网：建/显示可用，其余三条给"先建一张"原因', () => {
  const { commands } = commandsFor({
    geoState: { document: DOCUMENT, selectedIds: [], busy: false },
    controlState: { status: { available: true }, net: null, busy: false },
  })
  assert.equal(commands[0].enabled(), true, '没有选择也能用默认控制网')
  assert.match(commands[1].disabledReason(), /还没有控制网曲面/)
  assert.match(commands[2].disabledReason(), /还没有控制网曲面/)
  assert.match(commands[3].disabledReason(), /还没有控制网曲面/)
})

test('有网：四条可用；忙时全部禁用', () => {
  const baseGeo = { document: DOCUMENT, selectedIds: ['sf-1'], busy: false }
  const { commands } = commandsFor({
    geoState: baseGeo,
    controlState: { status: { available: true }, net: NET, busy: false },
  })
  assert.ok(commands.every((command) => command.enabled() === true))

  const busy = commandsFor({
    geoState: baseGeo,
    controlState: { status: { available: true }, net: NET, busy: true },
  })
  assert.ok(busy.commands.every((command) => command.enabled() === false))
  assert.match(busy.commands[1].disabledReason(), /正在执行原生控制网操作/)
})

test('建/显示：多选或非四角曲面时给可读原因', () => {
  const many = commandsFor({
    geoState: { document: DOCUMENT, selectedIds: ['sf-1', 'sf-2'], busy: false },
    controlState: { status: { available: true }, net: null, busy: false },
  })
  assert.equal(many.commands[0].enabled(), false)
  assert.match(many.commands[0].disabledReason(), /只处理 1 张/)

  const extrude = commandsFor({
    geoState: { document: DOCUMENT, selectedIds: ['sf-2'], busy: false },
    controlState: { status: { available: true }, net: null, busy: false },
  })
  assert.equal(extrude.commands[0].enabled(), false)
  assert.match(extrude.commands[0].disabledReason(), /没有 4 个角点/)
})

test('resolveControlNetSpec：无选择用默认网；选中平面四边面用精确 2×2', () => {
  const fallback = resolveControlNetSpec({ document: DOCUMENT, selectedIds: [] })
  assert.equal(fallback.ok, true)
  assert.equal(fallback.source, 'default')
  assert.equal(fallback.spec.poles.length, 3)

  const fromSelection = resolveControlNetSpec({ document: DOCUMENT, selectedIds: ['sf-1'] })
  assert.equal(fromSelection.ok, true)
  assert.equal(fromSelection.source, 'selection')
  assert.equal(fromSelection.objectId, 'sf-1')
  assert.deepEqual(fromSelection.spec.poles, [
    [
      [0, 0, 0],
      [0, 2, 0],
    ],
    [
      [4, 0, 0],
      [4, 2, 0],
    ],
  ])

  const invalid = resolveControlNetSpec({ document: DOCUMENT, selectedIds: ['sf-2'] })
  assert.equal(invalid.ok, false)
})
