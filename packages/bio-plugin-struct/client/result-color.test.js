/**
 * 通用结果云图注册表（`result-color.js`）的单测。
 *
 * 钉住的是**基础侧必须独立于任何专业插件**的契约：
 *
 *  - 注册/注销生命周期与数据版本（视口据此决定是否重画）；
 *  - provider 数据归一化：坏条目跳过、空结果 → null、范围/边界/退化；
 *  - `visible` 与 `details` 的透传；
 *  - 数值 → 颜色映射沿用同一套顺序色阶（与位移/内力一致）。
 *
 * 全部 pure Node：本模块不 import three / DOM。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createResultColorPayload,
  getResultColorProvider,
  labelOfResultColorProvider,
  listResultColorProviders,
  normalizeResultColorPayload,
  notifyResultColorProvidersChanged,
  registerResultColorProvider,
  resolveResultColorPayload,
  resultColorColor,
  utilizationColor,
  utilizationTicks,
  utilizationTone,
  resultColorRegistryRevision,
  resultColorRevision,
  subscribeResultColorProviders,
} from './result-color.js'

/** 建一个最小合法 provider；测试各自用唯一 id。 */
function providerOf(id, get = () => null, extra = {}) {
  return { id, label: `提供者 ${id}`, get, ...extra }
}

/** 一个可用 payload：三根构件、范围 0–0.9。 */
function payloadOf() {
  return {
    min: 0,
    max: 0.9,
    values: new Map([
      [1, 0.2],
      [2, 0.5],
      [3, 0.9],
    ]),
    legend: { title: 'D/C', ticks: ['0', '0.45', '0.9'], note: '包络' },
  }
}

test('注册 / 列出 / 注销：注销后 provider 与命令都消失', () => {
  const dispose = registerResultColorProvider(providerOf('t-register'))
  assert.equal(getResultColorProvider('t-register')?.id, 't-register')
  assert.ok(listResultColorProviders().some((provider) => provider.id === 't-register'))
  assert.equal(labelOfResultColorProvider(getResultColorProvider('t-register')), '提供者 t-register')
  dispose()
  assert.equal(getResultColorProvider('t-register'), null)
  assert.ok(!listResultColorProviders().some((provider) => provider.id === 't-register'))
  // 幂等：重复注销不抛、不影响别的 provider。
  dispose()
  dispose()
})

test('非法 provider 抛错（装配错误要立刻暴露，不是静默空壳）', () => {
  assert.throws(() => registerResultColorProvider(null), TypeError)
  assert.throws(() => registerResultColorProvider({ label: 'x', get: () => null }), TypeError)
  assert.throws(() => registerResultColorProvider({ id: '', label: 'x', get: () => null }), TypeError)
  assert.throws(() => registerResultColorProvider({ id: 'bad-label', label: 3, get: () => null }), TypeError)
  assert.throws(() => registerResultColorProvider({ id: 'bad-get', label: 'x' }), TypeError)
})

test('同 id 重复注册抛错；旧注销函数不会误删新实例', () => {
  const first = registerResultColorProvider(providerOf('t-dup'))
  assert.throws(() => registerResultColorProvider(providerOf('t-dup')), /已经注册/)
  first()
  const second = registerResultColorProvider(providerOf('t-dup'))
  // 旧 disposer 已经执行过一次，再次调用必须无效（不能把 second 删掉）。
  first()
  assert.equal(getResultColorProvider('t-dup')?.id, 't-dup')
  second()
  assert.equal(getResultColorProvider('t-dup'), null)
})

test('数据版本：注册/通知/provider 注销都会递增，未注册 id 为 0', () => {
  const dispose = registerResultColorProvider(providerOf('t-revision'))
  const afterRegister = resultColorRevision('t-revision')
  assert.ok(afterRegister > 0)
  notifyResultColorProvidersChanged('t-revision')
  assert.equal(resultColorRevision('t-revision'), afterRegister + 1)
  // 未注册 id 的"通知"不广播（没有画布可刷新）。
  notifyResultColorProvidersChanged('t-missing')
  assert.equal(resultColorRevision('t-missing'), 0)
  const globalBefore = resultColorRegistryRevision()
  notifyResultColorProvidersChanged('t-revision')
  assert.ok(resultColorRegistryRevision() > globalBefore)
  dispose()
  assert.ok(resultColorRevision('t-revision') > afterRegister)
})

test('订阅者收到注册 / 通知 / 注销；退订后不再收到', () => {
  const seen = []
  const off = subscribeResultColorProviders((id) => seen.push(id))
  const dispose = registerResultColorProvider(providerOf('t-subscribe'))
  notifyResultColorProvidersChanged('t-subscribe')
  dispose()
  assert.deepEqual(seen, ['t-subscribe', 't-subscribe', 't-subscribe'])
  off()
  const disposeAfter = registerResultColorProvider(providerOf('t-subscribe-after'))
  assert.deepEqual(seen, ['t-subscribe', 't-subscribe', 't-subscribe'])
  disposeAfter()
  // 非函数监听是空操作（坏调用方不能把注册表弄崩）。
  assert.equal(typeof subscribeResultColorProviders(null), 'function')
})

test('归一化：Map / 对象 / 数组都读成 Map<memberId, number>，坏条目跳过', () => {
  const fromMap = normalizeResultColorPayload({ values: new Map([[2, 0.5], [1, 0.1]]) })
  assert.deepEqual([...fromMap.values.entries()], [[2, 0.5], [1, 0.1]])
  // 普通对象的数值键按 JS 枚举顺序（升序）来，这是语言口径，不是契约漂移。
  const fromObject = normalizeResultColorPayload({ values: { 3: 0.9, 1: 0.2 } })
  assert.deepEqual([...fromObject.values.keys()], [1, 3])
  assert.equal(fromObject.values.get(1), 0.2)
  assert.equal(fromObject.values.get(3), 0.9)
  const fromArray = normalizeResultColorPayload({
    values: [
      { memberId: 4, value: 0.4 },
      { memberId: 0, value: 0.5 }, // 非正整数 id 跳过
      { memberId: 5, value: Number.NaN }, // 坏值跳过
      null,
      { memberId: 6, value: 0.6 },
    ],
  })
  assert.deepEqual([...fromArray.values.entries()], [[4, 0.4], [6, 0.6]])
  assert.equal(normalizeResultColorPayload(null), null)
  assert.equal(normalizeResultColorPayload({ values: [] }), null)
  assert.equal(normalizeResultColorPayload({ values: { 1: 'x' } }), null)
})

test('范围：provider 给的有限 min/max 优先；反了要交换；缺省按 values 自适应', () => {
  const provided = normalizeResultColorPayload({ min: 0, max: 2, values: { 1: 0.5 } })
  assert.equal(provided.min, 0)
  assert.equal(provided.max, 2)
  const swapped = normalizeResultColorPayload({ min: 2, max: 0, values: { 1: 1 } })
  assert.equal(swapped.min, 0)
  assert.equal(swapped.max, 2)
  const derived = normalizeResultColorPayload({ values: { 1: -1.5, 2: 3 } })
  assert.equal(derived.min, -1.5)
  assert.equal(derived.max, 3)
  const degenerate = normalizeResultColorPayload({ values: { 1: 0, 2: 0 } })
  assert.equal(degenerate.degenerate, true)
  assert.equal(degenerate.min, 0)
  assert.equal(degenerate.max, 0)
})

test('legend：title 缺省用 provider.label；ticks 只留可渲染的字符串；note 透传', () => {
  const provider = providerOf('t-legend')
  const payload = normalizeResultColorPayload(
    { values: { 1: 1 }, legend: { ticks: ['0', 1, null, ''], note: '控制组合' } },
    provider,
  )
  assert.equal(payload.legend.title, '提供者 t-legend')
  assert.deepEqual(payload.legend.ticks, ['0', '1'])
  assert.equal(payload.legend.note, '控制组合')
  const noLegend = normalizeResultColorPayload({ values: { 1: 1 } }, provider)
  assert.equal(noLegend.legend.title, '提供者 t-legend')
  assert.equal(noLegend.legend.ticks, null)
  // label 可以是函数（i18n 现取）。
  assert.equal(labelOfResultColorProvider({ id: 'x', label: () => '函数名' }), '函数名')
  assert.equal(labelOfResultColorProvider({ id: 'x', label: () => { throw new Error('bad') } }), 'x')
})

test('visible 缺省 true；显式 false 保留（基础视口据此清空云图但保留视图）', () => {
  assert.equal(normalizeResultColorPayload({ values: { 1: 1 } }).visible, true)
  assert.equal(normalizeResultColorPayload({ values: { 1: 1 }, visible: false }).visible, false)
})

test('details 归一化：只留正整数 key 的对象；无数据给 null', () => {
  const payload = normalizeResultColorPayload({
    values: { 1: 1 },
    details: { 1: { combination: 'C1' }, x: { combination: 'bad' }, 2: null },
  })
  assert.equal(payload.details.size, 1)
  assert.deepEqual(payload.details.get(1), { combination: 'C1' })
  assert.equal(normalizeResultColorPayload({ values: { 1: 1 } }).details, null)
})

test('provider 抛异常 / 返回坏值 → null（坏插件不能把旧云图留在画面上）', () => {
  const throwing = providerOf('t-throw', () => {
    throw new Error('boom')
  })
  assert.equal(resolveResultColorPayload(throwing, { documentGuid: 'd', inputHash: 'h' }), null)
  assert.equal(resolveResultColorPayload(providerOf('t-null', () => null), {}), null)
  assert.equal(
    resolveResultColorPayload(providerOf('t-nan', () => ({ values: { 1: Number.NaN } })), {}),
    null,
  )
})

test('resolve 把基础上下文原样交给 provider', () => {
  const calls = []
  const provider = providerOf('t-context', (context) => {
    calls.push(context)
    return { values: { 1: 1 } }
  })
  const payload = resolveResultColorPayload(provider, {
    documentGuid: 'doc-1',
    inputHash: 'abc',
    caseName: '恒载',
  })
  assert.equal(payload.values.size, 1)
  assert.deepEqual(calls, [{ documentGuid: 'doc-1', inputHash: 'abc', caseName: '恒载' }])
  // 没给 context 时给空对象，而不是 undefined（provider 可以安全解构）。
  resolveResultColorPayload(provider)
  assert.deepEqual(calls.at(-1), {})
})

test('createResultColorPayload 建一次、之后 get 返回同一对象（不重复建 Map）', () => {
  const built = createResultColorPayload({
    min: 0,
    max: 1,
    values: new Map([[1, 0.3]]),
    legend: { title: '一次' },
  })
  assert.equal(built.values.size, 1)
  // 归一化对已标记对象是**同一个引用**：10000 构件不会每次 sync 重新建 Map。
  assert.equal(normalizeResultColorPayload(built), built)
  assert.equal(resolveResultColorPayload(providerOf('t-built', () => built), {}), built)
})

test('颜色映射：与位移/内力同一套顺序色阶，边界夹紧、NaN/退化给中性色', () => {
  const payload = { min: 0, max: 1, degenerate: false }
  const low = resultColorColor(0, payload)
  const high = resultColorColor(1, payload)
  const over = resultColorColor(2, payload)
  const under = resultColorColor(-1, payload)
  // 顺序色阶：0 = 蓝端，1 = 红端；越界被夹到端点。
  assert.ok(low[2] > low[0], '最小值应偏蓝')
  assert.ok(high[0] > high[2], '最大值应偏红')
  assert.deepEqual(over, high)
  assert.deepEqual(under, low)
  // 中点与两端都不同（不是单调常色）。
  assert.notDeepEqual(resultColorColor(0.5, payload), low)
  // NaN / 退化 / 单值：中性灰蓝，不冒充色阶中段。
  assert.deepEqual(resultColorColor(Number.NaN, payload), [0.55, 0.62, 0.7])
  assert.deepEqual(resultColorColor(0, { min: 0, max: 0, degenerate: true }), [0.55, 0.62, 0.7])
})

test('P337 D/C 统一色阶：0 绿、0.5 黄、1 红、>1 红、NaN 中性', () => {
  const green = utilizationColor(0)
  const yellow = utilizationColor(0.5)
  const red = utilizationColor(1)
  const over = utilizationColor(1.2)
  // 0 = 绿（G 最大），0.5 = 黄（R/G 都高、B 低），1 = 红（R 最大）。
  assert.ok(green[1] > green[0] && green[1] > green[2], '0 应偏绿')
  assert.ok(yellow[0] > yellow[2] && yellow[1] > yellow[2], '0.5 应偏黄')
  assert.ok(red[0] > red[1] && red[0] > red[2], '1 应偏红')
  assert.deepEqual(over, red, '>1 夹到红端')
  assert.deepEqual(utilizationColor(-0.5), green, '<0 夹到绿端')
  assert.deepEqual(utilizationColor(Number.NaN), [0.55, 0.62, 0.7])
  assert.deepEqual(utilizationTicks(), ['0.0000', '0.5000', '1.0000'])
  assert.equal(utilizationTone(0), 'ok')
  assert.equal(utilizationTone(0.79), 'ok')
  assert.equal(utilizationTone(0.8), 'warn')
  assert.equal(utilizationTone(0.999), 'warn')
  assert.equal(utilizationTone(1), 'error')
  assert.equal(utilizationTone(1.2), 'error')
  assert.equal(utilizationTone(Number.NaN), 'muted')
})

test('P337 resultColorColor：palette=utilization 时固定 0–1，不按数据范围拉伸', () => {
  const payload = createResultColorPayload({
    min: 0,
    max: 1,
    palette: 'utilization',
    values: { 1: 0, 2: 0.5, 3: 1, 4: 1.2 },
  })
  assert.equal(payload.palette, 'utilization')
  assert.deepEqual(resultColorColor(0, payload), utilizationColor(0))
  assert.deepEqual(resultColorColor(0.5, payload), utilizationColor(0.5))
  assert.deepEqual(resultColorColor(1, payload), utilizationColor(1))
  // 即使 provider 误给了 0–0.35 的自适应范围，utilization 仍固定 0–1。
  const narrow = createResultColorPayload({
    min: 0,
    max: 0.35,
    palette: 'utilization',
    values: { 1: 0.35 },
  })
  assert.deepEqual(resultColorColor(0.35, narrow), utilizationColor(0.35))
  assert.notDeepEqual(resultColorColor(0.35, narrow), utilizationColor(1))
  // 通用视图仍走蓝→红顺序色阶（不能被 D/C 口径污染）。
  const generic = createResultColorPayload({ min: 0, max: 1, values: { 1: 0.5 } })
  assert.equal(generic.palette, null)
  assert.ok(resultColorColor(0, generic)[2] > resultColorColor(0, generic)[0], '通用色阶 0 应偏蓝')
})
