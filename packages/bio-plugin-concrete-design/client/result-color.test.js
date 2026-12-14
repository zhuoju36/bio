/**
 * 混凝土 D/C 云图 provider 的单测（P331）。
 *
 * 钉住三件事：
 *  1. **数据**：复用 `memberGoverningRows` 的每构件控制项，控制组合/站/判据/条文
 *     进 `details`；坏值/没有控制项的构件跳过，不当 0；没有可画构件 → `null`。
 *  2. **过期**：服务端 `resultStale` / 没有结果 → `null`；`documentGuid` 或
 *     `inputHash` 与基础侧不一致 → `null`。
 *  3. **生命周期**：注册进基础注册表、数据到达时通知、注销后 provider 消失且
 *     事件监听摘干净。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  getResultColorProvider,
  resultColorRevision,
} from '../bio-plugin-struct/result-color.js'

import {
  CONCRETE_DC_EMPTY_HINT,
  CONCRETE_DC_LABEL,
  CONCRETE_DC_PROVIDER_ID,
  buildConcreteDcPayload,
  createConcreteDcProvider,
  registerConcreteDcProvider,
} from './result-color.js'

/** 一份典型 `/api/concrete/state` 载荷（与 P327 夹具同形）。 */
function stateOf(overrides = {}) {
  return {
    documentGuid: 'doc-1',
    resultStale: false,
    result: {
      documentGuid: 'doc-1',
      inputHash: 'hash-1',
      members: [
        {
          memberId: 1,
          name: '左柱',
          governing: {
            memberId: 1,
            station: 0,
            ratio: 0,
            combination: '基本组合',
            checkId: 'gb50010-2010.6.2.17',
            checkLabel: '矩形截面偏心受压',
            provision: 'GB 50010-2010 6.2.17',
            dc: 0.356043,
          },
        },
        {
          memberId: 3,
          name: '横梁',
          governing: {
            memberId: 3,
            station: 1.5,
            ratio: 0.5,
            combination: '基本组合',
            checkId: 'gb50010-2010.6.2.10',
            checkLabel: '矩形截面受弯',
            provision: 'GB 50010-2010 6.2.10',
            dc: 0.2044,
          },
        },
      ],
      skippedMembers: [{ memberId: 9, name: '板', reason: '不是框架构件' }],
      summary: { maxDc: 0.356043, maxDcMemberId: 1 },
    },
    ...overrides,
  }
}

/** 假事件目标：记录监听，支持手动派发。 */
function fakeTarget() {
  const handlers = new Map()
  return {
    addEventListener(name, handler) {
      const set = handlers.get(name) ?? new Set()
      set.add(handler)
      handlers.set(name, set)
    },
    removeEventListener(name, handler) {
      handlers.get(name)?.delete(handler)
    },
    dispatch(name) {
      for (const handler of [...(handlers.get(name) ?? [])]) handler({ type: name })
    },
    count(name) {
      return handlers.get(name)?.size ?? 0
    },
    get names() {
      return [...handlers.keys()].filter((name) => this.count(name) > 0)
    },
  }
}

test('数据：复用 memberGoverningRows，色阶固定 0–1，控制信息进 details', () => {
  const payload = buildConcreteDcPayload(stateOf())
  assert.notEqual(payload, null)
  assert.equal(payload.min, 0)
  assert.equal(payload.max, 1)
  assert.equal(payload.palette, 'utilization')
  assert.equal(payload.degenerate, false)
  assert.equal(payload.visible, true)
  assert.deepEqual([...payload.values.keys()], [1, 3])
  assert.equal(payload.values.get(1), 0.356043)
  // 被整根跳过的构件不在 values 里（面/体块不参与按构件云图）。
  assert.equal(payload.values.has(9), false)
  assert.equal(payload.legend.title, CONCRETE_DC_LABEL)
  assert.deepEqual(payload.legend.ticks, ['0.0000', '0.5000', '1.0000'])
  assert.match(payload.legend.note, /1 根构件未参与/)
  assert.match(payload.legend.note, /按构件控制 D\/C/)
  assert.match(payload.legend.note, /最大 D\/C 0\.3560/)
  const detail = payload.details.get(1)
  assert.equal(detail.combination, '基本组合')
  assert.equal(detail.station, 0)
  assert.equal(detail.checkId, 'gb50010-2010.6.2.17')
  assert.equal(detail.checkLabel, '矩形截面偏心受压')
  assert.equal(detail.provision, 'GB 50010-2010 6.2.17')
})

test('数据：D/C 全是 0 也画（固定 0–1 色阶不退化）', () => {
  const state = stateOf()
  state.result.members = [
    {
      memberId: 1,
      governing: {
        memberId: 1,
        station: 0,
        ratio: 0,
        combination: 'C',
        checkId: 'x',
        checkLabel: 'x',
        provision: 'p',
        dc: 0,
      },
    },
  ]
  const payload = buildConcreteDcPayload(state)
  assert.equal(payload.max, 1)
  assert.equal(payload.degenerate, false)
  assert.equal(payload.values.get(1), 0)
})

test('数据：没有结果 / 已过期 / 没有可画构件 → null', () => {
  assert.equal(buildConcreteDcPayload(null), null)
  assert.equal(buildConcreteDcPayload({ documentGuid: 'd', result: null }), null)
  assert.equal(
    buildConcreteDcPayload({ documentGuid: 'd', resultStale: true, result: stateOf().result }),
    null,
  )
  const noGoverning = stateOf()
  noGoverning.result.members = [{ memberId: 1, governing: null }]
  assert.equal(buildConcreteDcPayload(noGoverning), null)
  const badDc = stateOf()
  badDc.result.members = [
    { memberId: 1, governing: { dc: Number.NaN } },
    { memberId: 2, governing: { dc: -1 } },
    { memberId: 0, governing: { dc: 0.5 } },
  ]
  assert.equal(buildConcreteDcPayload(badDc), null)
  const noMembers = stateOf()
  noMembers.result.members = []
  assert.equal(buildConcreteDcPayload(noMembers), null)
})

test('坏条目不当 0：缺 governing / 非有限 D/C 的构件跳过，其它照画', () => {
  const state = stateOf()
  state.result.members = [
    { memberId: 1, governing: { dc: 0.4 } },
    { memberId: 2, governing: null },
    { memberId: 3, governing: { dc: Number.POSITIVE_INFINITY } },
  ]
  const payload = buildConcreteDcPayload(state)
  assert.deepEqual([...payload.values.keys()], [1])
  assert.equal(payload.values.get(1), 0.4)
})

test('provider.get：文档 / 求解哈希必须逐项匹配，否则返回 null', async () => {
  const handle = createConcreteDcProvider({
    api: { state: async () => stateOf() },
    targetWindow: null,
  })
  // 还没拉数据：null（不猜）。
  assert.equal(handle.provider.get({ documentGuid: 'doc-1', inputHash: 'hash-1' }), null)
  await handle.refresh()
  assert.equal(handle.provider.get({ documentGuid: 'doc-1', inputHash: 'hash-1' })?.max, 1)
  // 换文档：旧结果不能贴到新文档上。
  assert.equal(handle.provider.get({ documentGuid: 'doc-2', inputHash: 'hash-1' }), null)
  // 重新求解（输入哈希变）：混凝土结果过期。
  assert.equal(handle.provider.get({ documentGuid: 'doc-1', inputHash: 'hash-2' }), null)
  // 上下文缺字段：无法判定 → null。
  assert.equal(handle.provider.get({}), null)
  assert.equal(handle.provider.get(null), null)
  // provider 自己带的可操作提示与格式化（D/C 4 位小数）。
  assert.equal(handle.provider.emptyHint, CONCRETE_DC_EMPTY_HINT)
  assert.equal(handle.provider.formatValue(0.5), '0.5000')
  handle.dispose()
})

test('provider.get：服务端把结果判为过期后返回 null（state 换代）', async () => {
  let state = stateOf()
  const handle = createConcreteDcProvider({
    api: { state: async () => state },
    targetWindow: null,
  })
  await handle.refresh()
  assert.notEqual(handle.provider.get({ documentGuid: 'doc-1', inputHash: 'hash-1' }), null)
  state = { documentGuid: 'doc-1', result: null, resultStale: true }
  await handle.refresh()
  assert.equal(handle.provider.get({ documentGuid: 'doc-1', inputHash: 'hash-1' }), null)
  handle.dispose()
})

test('refresh 失败清空旧数据（不拿旧 D/C 着色）并广播一次', async () => {
  let fail = false
  const handle = createConcreteDcProvider({
    api: {
      state: async () => {
        if (fail) throw new Error('network')
        return stateOf()
      },
    },
    targetWindow: null,
  })
  await handle.refresh()
  assert.notEqual(handle.snapshot(), null)
  fail = true
  await handle.refresh()
  assert.equal(handle.snapshot(), null)
  assert.equal(handle.provider.get({ documentGuid: 'doc-1', inputHash: 'hash-1' }), null)
  handle.dispose()
})

test('事件：混凝土验算 / 求解 / 换文档都会触发重拉，注销后全部摘掉', async () => {
  const target = fakeTarget()
  let calls = 0
  const handle = createConcreteDcProvider({
    api: {
      state: async () => {
        calls += 1
        return stateOf()
      },
    },
    targetWindow: target,
  })
  assert.deepEqual(target.names.sort(), [
    'bio:concrete-changed',
    'bio:document-opened',
    'bio:document-replaced',
    'bio:struct-results-cleared',
    'bio:struct-set-case',
    'bio:struct-solved',
    'bio:struct-workbench-opened',
  ])
  await handle.refresh()
  assert.equal(calls, 1)
  for (const name of [
    'bio:concrete-changed',
    'bio:struct-solved',
    'bio:struct-results-cleared',
    'bio:document-replaced',
  ]) {
    target.dispatch(name)
  }
  // 在飞去重：同一轮三个事件只合并成**一次**新请求（总计 2）。
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls, 2)
  handle.dispose()
  assert.equal(target.names.length, 0)
  assert.equal(handle.provider.get({ documentGuid: 'doc-1', inputHash: 'hash-1' }), null)
})

test('注册进基础注册表：版本在数据到达时 +1，注销后 provider 消失', async () => {
  const before = resultColorRevision(CONCRETE_DC_PROVIDER_ID)
  const unregister = registerConcreteDcProvider({
    api: { state: async () => stateOf() },
    targetWindow: null,
  })
  assert.equal(getResultColorProvider(CONCRETE_DC_PROVIDER_ID)?.label, CONCRETE_DC_LABEL)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.ok(resultColorRevision(CONCRETE_DC_PROVIDER_ID) > before)
  unregister()
  assert.equal(getResultColorProvider(CONCRETE_DC_PROVIDER_ID), null)
})
