/**
 * WebWorker 协议（`client/sunlight-worker.js`）的测试（M2）。
 *
 * 浏览器 Worker 不在 Node 里跑，所以把协议拆成两个纯函数/纯装配：
 *
 *  - `handleMessage(message, context)`：一条消息 → progress/done/cancelled/error，
 *    副作用全部经 `context.post`；取消经 `context.shouldCancel` 注入；
 *  - `installWorkerMessageHandler(scope)`：把一个假 `self`（带 postMessage）
 *    接上协议，验证"run 中收到 cancel → 停块、不再 done"。
 *
 * 不启动真 Worker、不碰 DOM；Transferable 只用"post 的第二参数里含
 * `minutes.buffer`"来钉（Node 的假 postMessage 不会真的 detach）。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  WORKER_DEFAULT_SAMPLES_PER_MESSAGE,
  handleMessage,
  installWorkerMessageHandler,
  normalizeRunMessage,
  resolveDefaultSolarModuleUrl,
} from '../sunlight-worker.js'
import * as bioSolar from '@building-in-one/bio-solar'
import { accumulateSunlightMinutes } from '@building-in-one/bio-solar'
import { buildTriangleBvh } from '@building-in-one/bio-solar'
import { sunVectorsForWindow } from '@building-in-one/bio-solar'

const BEIJING = Object.freeze({
  latitude: 39.9,
  longitude: 116.4,
  trueNorthDeg: 0,
  timeZoneOffsetMinutes: 480,
  year: 2024,
  month: 12,
  day: 21,
})

function sunFor(startMinutes = 540, endMinutes = 900, stepMinutes = 10) {
  return sunVectorsForWindow({ ...BEIJING, startMinutes, endMinutes, stepMinutes })
}

function floorMesh() {
  return {
    bodyId: 'floor',
    positions: new Float32Array([
      -1000, -1000, 0,
      1000, -1000, 0,
      1000, 1000, 0,
      -1000, 1000, 0,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  }
}

function makeRunMessage(sampleCount = 5, samplesPerMessage = 2) {
  const sun = sunFor()
  const positions = new Float32Array(sampleCount * 3)
  for (let index = 0; index < sampleCount; index += 1) {
    positions[index * 3] = index * 10
    positions[index * 3 + 1] = 0
    positions[index * 3 + 2] = 0
  }
  return {
    message: {
      type: 'run',
      meshes: [floorMesh()],
      samples: positions,
      sunVectors: sun.vectors,
      stepMinutes: 10,
      samplesPerMessage,
    },
    sun,
    positions,
    sampleCount,
  }
}

/** 假 worker 作用域：记录每次 postMessage（含 transfer 列表）。 */
function createFakeScope() {
  const messages = []
  return {
    messages,
    postMessage(message, transfer) {
      messages.push({ message, transfer })
    },
  }
}

test('run 消息：progress（0 → total 单调）→ done（Float32Array + Transferable）', async () => {
  const { message, sun, positions, sampleCount } = makeRunMessage(5, 2)
  const scope = createFakeScope()
  const result = await handleMessage(message, { post: scope.postMessage })

  assert.equal(result.done, true)
  const types = scope.messages.map((entry) => entry.message.type)
  assert.deepEqual(types, ['progress', 'progress', 'progress', 'progress', 'done'])

  const progress = scope.messages
    .map((entry) => entry.message)
    .filter((entry) => entry.type === 'progress')
  assert.equal(progress[0].done, 0)
  assert.equal(progress[0].total, sampleCount)
  assert.equal(progress[progress.length - 1].done, sampleCount)
  for (let index = 1; index < progress.length; index += 1) {
    assert.ok(progress[index].done >= progress[index - 1].done)
  }

  const done = scope.messages[scope.messages.length - 1]
  assert.equal(done.message.type, 'done')
  assert.ok(done.message.minutes instanceof Float32Array)
  assert.equal(done.message.minutes.length, sampleCount)
  // 真值：与直接调 accumulate 一致。
  const direct = accumulateSunlightMinutes({
    samples: positions,
    occluder: buildTriangleBvh(message.meshes),
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.deepEqual(Array.from(done.message.minutes), Array.from(direct.minutesPerSample))
  assert.equal(done.message.stats.min, 360)
  assert.equal(done.message.stats.mean, 360)
  // Transferable：第二参数是 [minutes.buffer]。
  assert.ok(Array.isArray(done.transfer))
  assert.equal(done.transfer[0], done.message.minutes.buffer)
})

test('cancel：在块边界停下，只发 cancelled、绝不再发 done', async () => {
  const { message } = makeRunMessage(5, 2)
  const scope = createFakeScope()
  const gates = []
  let cancelled = false
  const pending = handleMessage(message, {
    post: scope.postMessage,
    shouldCancel: () => cancelled,
    yieldToEventLoop: () => new Promise((resolve) => gates.push(resolve)),
  })
  // 第一块同步跑完后挂起在 gate 上。
  assert.equal(gates.length, 1)
  assert.deepEqual(
    scope.messages.map((entry) => entry.message.type),
    ['progress', 'progress'],
  )
  cancelled = true
  gates.shift()()
  const result = await pending
  assert.equal(result.cancelled, true)
  assert.equal(result.done, 2)
  const types = scope.messages.map((entry) => entry.message.type)
  assert.equal(types[types.length - 1], 'cancelled')
  assert.ok(!types.includes('done'), '取消后绝不能再发 done')
  assert.deepEqual(scope.messages[scope.messages.length - 1].message, {
    type: 'cancelled',
    done: 2,
    total: 5,
  })
})

test('直接收到 {type:"cancel"}：回 cancelled（协议闭环）', async () => {
  const scope = createFakeScope()
  const result = await handleMessage({ type: 'cancel' }, { post: scope.postMessage })
  assert.deepEqual(result, { cancelled: true })
  assert.deepEqual(scope.messages[0].message, { type: 'cancelled', done: 0, total: 0 })
})

test('非法/未知消息：回 error，不抛到调用方', async () => {
  const scope = createFakeScope()
  const invalid = await handleMessage(null, { post: scope.postMessage })
  assert.match(invalid.error, /非法消息/)
  const unknown = await handleMessage({ type: 'nope' }, { post: scope.postMessage })
  assert.match(unknown.error, /不认识的消息类型/)
  const types = scope.messages.map((entry) => entry.message.type)
  assert.deepEqual(types, ['error', 'error'])
  assert.equal(scope.messages[0].message.code, 'invalid-message')
  assert.equal(scope.messages[1].message.code, 'unsupported-message')
})

test('run 参数非法：error 消息带可读原因（stepMinutes / samples）', async () => {
  const { message } = makeRunMessage(2, 1)
  const scope = createFakeScope()
  const badStep = await handleMessage(
    { ...message, stepMinutes: 0 },
    { post: scope.postMessage },
  )
  assert.match(badStep.error, /stepMinutes/)
  assert.equal(scope.messages[0].message.code, 'run-failed')

  const badSamples = await handleMessage(
    { ...message, samples: new Float32Array(2) },
    { post: scope.postMessage },
  )
  assert.match(badSamples.error, /3 的倍数/)
})

test('normalizeRunMessage：默认 samplesPerMessage、meshes 缺省为空、坏输入抛错', () => {
  const { message } = makeRunMessage(2, 1)
  const normalized = normalizeRunMessage(message)
  assert.equal(normalized.samplesPerMessage, 1)
  assert.equal(normalized.sampleCount, 2)
  assert.equal(normalized.sunCount, sunFor().count)

  const fallback = normalizeRunMessage({ ...message, samplesPerMessage: undefined, meshes: undefined })
  assert.equal(fallback.samplesPerMessage, WORKER_DEFAULT_SAMPLES_PER_MESSAGE)
  assert.deepEqual(fallback.meshes, [])

  assert.throws(() => normalizeRunMessage({ ...message, meshes: 'nope' }), /meshes/)
  assert.throws(() => normalizeRunMessage({ ...message, stepMinutes: Number.NaN }), /stepMinutes/)
})

test('installWorkerMessageHandler：run 中收到 cancel → 不再 done；未空闲时 busy', async () => {
  const { message } = makeRunMessage(4, 1)
  const scope = createFakeScope()
  const { onMessage } = installWorkerMessageHandler(scope)

  const running = onMessage({ data: message })
  // 让出前 worker 已在跑（第 0 块之后）；再来一个 run → busy。
  const busy = await onMessage({ data: message })
  assert.equal(busy, undefined)
  const busyError = scope.messages.find(
    (entry) => entry.message.type === 'error' && entry.message.code === 'busy',
  )
  assert.ok(busyError !== undefined, '第二个并发 run 必须被 busy 拒绝')

  await onMessage({ data: { type: 'cancel' } })
  await running
  const types = scope.messages.map((entry) => entry.message.type)
  assert.ok(!types.includes('done'), '取消后不允许 done')
  assert.equal(types[types.length - 1], 'cancelled')
})

test('installWorkerMessageHandler：取消后再 run 能重新跑完整（状态复位）', async () => {
  const { message } = makeRunMessage(3, 1)
  const scope = createFakeScope()
  const { onMessage } = installWorkerMessageHandler(scope)
  const first = onMessage({ data: message })
  await onMessage({ data: { type: 'cancel' } })
  await first
  scope.messages.length = 0
  await onMessage({ data: message })
  const types = scope.messages.map((entry) => entry.message.type)
  assert.equal(types[types.length - 1], 'done')
})

test('B3-C2：sunlight-worker.js 不含静态 bare specifier import（避免浏览器模块 Worker 无 importmap 报错）', () => {
  const source = readFileSync(new URL('../sunlight-worker.js', import.meta.url), 'utf8')
  assert.equal(
    /^\s*import\b[\s\S]*?\bfrom\s*['"]@building-in-one\/bio-solar['"]/m.test(source),
    false,
    'Worker 入口不能静态 import bare specifier @building-in-one/bio-solar',
  )
  assert.equal(
    resolveDefaultSolarModuleUrl('https://example.com/vendor/bio-solar/index.js'),
    'https://example.com/vendor/bio-solar/index.js',
  )
  assert.match(
    resolveDefaultSolarModuleUrl('/vendor/bio-solar/index.js'),
    /\/vendor\/bio-solar\/index\.js$/,
  )
})

test('B3-C2：异步模块尚未加载完时同步到达的 run/busy/cancel 消息不丢失且状态一致', async () => {
  const { message, positions, sun } = makeRunMessage(4, 2)
  const scope = createFakeScope()
  let resolveSolar
  const solarPromise = new Promise((resolve) => {
    resolveSolar = resolve
  })
  const { onMessage } = installWorkerMessageHandler(scope, {
    loadSolar: () => solarPromise,
  })

  // 在异步模块加载完成前，主线程紧随 new Worker() 同步发出 run。
  const runPromise = onMessage({ data: message })
  // 模块仍在加载中时，并发 run 必须被立即 busy 拒绝。
  await onMessage({ data: message })
  assert.equal(scope.messages.length, 1)
  assert.equal(scope.messages[0].message.type, 'error')
  assert.equal(scope.messages[0].message.code, 'busy')

  // 模块加载完成 → 原先的 run 完整产出 progress + done（与直接 accumulate 一致）。
  resolveSolar(bioSolar)
  await runPromise
  const done = scope.messages[scope.messages.length - 1]
  assert.equal(done.message.type, 'done')
  const direct = accumulateSunlightMinutes({
    samples: positions,
    occluder: buildTriangleBvh(message.meshes),
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.deepEqual(Array.from(done.message.minutes), Array.from(direct.minutesPerSample))
  assert.equal(done.transfer[0], done.message.minutes.buffer)
})

test('B3-C2：异步模块加载期间收到 cancel → 模块就绪后直接回 cancelled，不发 done', async () => {
  const { message } = makeRunMessage(4, 2)
  const scope = createFakeScope()
  let resolveSolar
  const solarPromise = new Promise((resolve) => {
    resolveSolar = resolve
  })
  const { onMessage } = installWorkerMessageHandler(scope, {
    loadSolar: () => solarPromise,
  })

  const runPromise = onMessage({ data: message })
  await onMessage({ data: { type: 'cancel' } })
  resolveSolar(bioSolar)
  await runPromise
  const types = scope.messages.map((entry) => entry.message.type)
  assert.deepEqual(types, ['cancelled'])
})

test('B3-C2：异步模块加载失败 → 回 module-load-failed 错误消息，不抛未捕获异常', async () => {
  const { message } = makeRunMessage(2, 1)
  const scope = createFakeScope()
  const result = await handleMessage(message, {
    post: scope.postMessage,
    loadSolar: () => Promise.reject(new TypeError('Failed to fetch module')),
  })
  assert.match(result.error, /Failed to fetch module/)
  assert.equal(scope.messages.length, 1)
  assert.equal(scope.messages[0].message.type, 'error')
  assert.equal(scope.messages[0].message.code, 'module-load-failed')
})
