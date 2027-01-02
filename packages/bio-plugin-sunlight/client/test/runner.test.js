/**
 * 累计日照执行器（`client/analysis/runner.js`）的语义测试（M2）。
 *
 * 钉住：**Worker 不可用时必须退化 inline，并且结果与直接调 `accumulate`
 * 完全一致**；取消之后不再回调 done；Worker 模式的消息协议（progress/done/
 * error/cancel）以及 "terminate + 重开" 的生命周期。
 *
 * Node 没有 `Worker` 全局，所以真实浏览器 Worker 走不到这里；这里用注入的
 * 假 `workerFactory` 驱动**同一份主线程协议代码**，并用真值对照证明两条
 * 路径（worker 消息 / inline 计算）产生同样的分钟数。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildTriangleBvh } from '@building-in-one/bio-solar'
import { accumulateSunlightMinutes } from '@building-in-one/bio-solar'
import { createSunlightRunner } from '../analysis/runner.js'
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
    positions: new Float32Array([-1000, -1000, 0, 1000, -1000, 0, 1000, 1000, 0, -1000, 1000, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  }
}

function makeRequest(sampleCount = 5) {
  const sun = sunFor()
  const positions = new Float32Array(sampleCount * 3)
  for (let index = 0; index < sampleCount; index += 1) {
    positions[index * 3] = index * 10
    positions[index * 3 + 1] = 0
    positions[index * 3 + 2] = 0
  }
  return {
    request: {
      meshes: [floorMesh()],
      samples: positions,
      sunVectors: sun.vectors,
      stepMinutes: 10,
    },
    sun,
    positions,
    sampleCount,
  }
}

/** 等待一个条件成立（最多 ~200 个宏任务）。 */
async function waitFor(predicate, label = '条件') {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error(`等待${label}超时。`)
}

test('Worker 不可用：mode = inline，结果与直接调 accumulate 完全一致', async () => {
  const { request, positions, sun } = makeRequest(5)
  const runner = createSunlightRunner({ workerFactory: () => null })
  assert.equal(runner.workerAvailable, false)

  const handle = runner.run(request)
  assert.equal(handle.mode, 'inline')
  assert.match(handle.fallbackReason, /WebWorker|Worker/)
  const result = await handle.result

  assert.equal(result.mode, 'inline')
  assert.equal(result.cancelled, false)
  assert.equal(result.error, undefined)
  assert.ok(result.minutes instanceof Float32Array)
  assert.equal(result.minutes.length, 5)

  // 真值：直接调 accumulate（建同一棵 BVH）。
  const direct = accumulateSunlightMinutes({
    samples: positions,
    occluder: buildTriangleBvh(request.meshes),
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.deepEqual(Array.from(result.minutes), Array.from(direct.minutesPerSample))
  assert.deepEqual(Array.from(result.minutes), [360, 360, 360, 360, 360])
  assert.equal(result.stats.min, 360)
  assert.equal(result.stats.max, 360)
  assert.equal(result.stats.mean, 360)
})

test('inline 分块：progress 单调递增到 total，分块不改变结果', async () => {
  const { request, positions, sun } = makeRequest(9)
  const runner = createSunlightRunner({
    workerFactory: () => null,
    inlineChunkSamples: 2,
    samplesPerMessage: 2,
    yieldToEventLoop: () => Promise.resolve(),
  })
  const progress = []
  const handle = runner.run(request, {
    onProgress(value) {
      progress.push(value)
    },
  })
  const result = await handle.result
  assert.equal(result.mode, 'inline')
  assert.ok(progress.length >= 3, `分块应产生多条进度（实测 ${progress.length} 条）`)
  for (let index = 1; index < progress.length; index += 1) {
    assert.ok(progress[index].done >= progress[index - 1].done, '进度必须单调递增')
    assert.equal(progress[index].mode, 'inline')
  }
  assert.equal(progress[progress.length - 1].done, 9)
  assert.equal(progress[progress.length - 1].total, 9)
  const direct = accumulateSunlightMinutes({
    samples: positions,
    occluder: buildTriangleBvh(request.meshes),
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.deepEqual(Array.from(result.minutes), Array.from(direct.minutesPerSample))
})

test('取消：不再回调 done，结果标记 cancelled，进度停在取消点', async () => {
  const { request } = makeRequest(6)
  const gates = []
  const runner = createSunlightRunner({
    workerFactory: () => null,
    inlineChunkSamples: 2,
    yieldToEventLoop: () => new Promise((resolve) => gates.push(resolve)),
  })
  let doneCalls = 0
  const progress = []
  const handle = runner.run(request, {
    onProgress(value) {
      progress.push(value.done)
    },
    onDone() {
      doneCalls += 1
    },
  })

  // inline 第一件事是让出一拍（等界面画出来），放行它，让"建树 + 第一块"跑完。
  await waitFor(() => gates.length > 0, 'inline 启动')
  gates.shift()()
  await waitFor(() => gates.length > 0 && progress.length > 0, 'inline 第一块结束')
  const progressAtCancel = progress.length
  assert.ok(progressAtCancel >= 1)
  handle.cancel()
  // 取消后即使让出继续，也不该再回调 done / 再追加进度。
  while (gates.length > 0) gates.shift()()

  const result = await handle.result
  assert.equal(result.cancelled, true)
  assert.equal(result.mode, 'inline')
  assert.equal(doneCalls, 0, '取消后不允许回调 done')
  assert.equal(progress.length, progressAtCancel, '取消后不应再报告进度')
  assert.equal(runner.running, false)
})

test('Worker 模式：run → progress → done（Transferable Float32Array）', async () => {
  const { request, positions, sun } = makeRequest(4)
  /** 假 Worker：记录 postMessage/terminate，由测试手动触发 onmessage。 */
  function createFakeWorker() {
    const worker = {
      posted: [],
      terminated: 0,
      onmessage: null,
      onerror: null,
      postMessage(message) {
        this.posted.push(message)
      },
      terminate() {
        this.terminated += 1
      },
    }
    return worker
  }
  const worker = createFakeWorker()
  const runner = createSunlightRunner({
    workerFactory: () => worker,
    samplesPerMessage: 2,
  })
  const progress = []
  const done = []
  const handle = runner.run(request, {
    onProgress(value) {
      progress.push(value)
    },
    onDone(value) {
      done.push(value)
    },
  })
  assert.equal(handle.mode, 'worker')
  assert.equal(worker.posted.length, 1)
  const runMessage = worker.posted[0]
  assert.equal(runMessage.type, 'run')
  assert.equal(runMessage.samplesPerMessage, 2)
  assert.equal(runMessage.stepMinutes, 10)
  assert.equal(runMessage.meshes.length, 1, 'meshes 必须原样发给 worker')
  assert.equal(runMessage.samples.length, 12)
  assert.equal(runMessage.sunVectors.length, sun.count * 3)

  // worker 报进度 → 主线程回调。
  worker.onmessage({ data: { type: 'progress', done: 2, total: 4 } })
  assert.equal(progress.length, 1)
  assert.deepEqual(progress[0], { done: 2, total: 4, mode: 'worker' })

  // worker 报 done → 主线程解析 Float32Array 并 terminate。
  const direct = accumulateSunlightMinutes({
    samples: positions,
    occluder: buildTriangleBvh(request.meshes),
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  worker.onmessage({
    data: {
      type: 'done',
      minutes: direct.minutesPerSample,
      stats: direct.stats,
    },
  })
  const result = await handle.result
  assert.equal(result.mode, 'worker')
  assert.equal(result.cancelled, false)
  assert.deepEqual(Array.from(result.minutes), Array.from(direct.minutesPerSample))
  assert.equal(worker.terminated, 1, 'done 后必须 terminate（每个任务一个 Worker）')
  assert.equal(done.length, 1)
  assert.equal(done[0].mode, 'worker')
  assert.equal(runner.running, false)
})

test('Worker 模式取消：terminate 掉旧 Worker 且不再回调 done；下次 run 重新构造', async () => {
  const { request } = makeRequest(4)
  const workers = []
  const runner = createSunlightRunner({
    workerFactory() {
      const worker = {
        posted: [],
        terminated: 0,
        onmessage: null,
        onerror: null,
        postMessage(message) {
          this.posted.push(message)
        },
        terminate() {
          this.terminated += 1
        },
      }
      workers.push(worker)
      return worker
    },
  })
  let doneCalls = 0
  const handle = runner.run(request, { onDone: () => (doneCalls += 1) })
  assert.equal(workers.length, 1)
  handle.cancel()
  // 旧 Worker 已 terminate；晚到的 done 消息被忽略。
  assert.equal(workers[0].terminated, 1)
  workers[0].onmessage?.({ data: { type: 'done', minutes: new Float32Array(4), stats: {} } })
  const cancelledResult = await handle.result
  assert.equal(cancelledResult.cancelled, true)
  assert.equal(doneCalls, 0)

  // 再次执行：重开一个新 Worker，且不会复用旧实例。
  const second = runner.run(request)
  assert.equal(workers.length, 2)
  assert.equal(second.mode, 'worker')
  second.cancel()
  await second.result
})

test('Worker 报错：回调 onError，result 带 error，不 reject', async () => {
  const { request } = makeRequest(2)
  const worker = {
    posted: [],
    terminated: 0,
    onmessage: null,
    onerror: null,
    postMessage(message) {
      this.posted.push(message)
    },
    terminate() {
      this.terminated += 1
    },
  }
  const runner = createSunlightRunner({ workerFactory: () => worker })
  const errors = []
  const handle = runner.run(request, {
    onError(error) {
      errors.push(error.message)
    },
  })
  worker.onmessage({ data: { type: 'error', message: 'worker 内部错误' } })
  const result = await handle.result
  assert.equal(errors.length, 1)
  assert.match(errors[0], /worker 内部错误/)
  assert.ok(result.error instanceof Error)
  assert.equal(result.cancelled, false)
  assert.equal(worker.terminated, 1)
})

test('dispose 后不能再次 run；run 会先取消旧任务', async () => {
  const { request } = makeRequest(2)
  const runner = createSunlightRunner({ workerFactory: () => null })
  const first = runner.run(request)
  const second = runner.run(request)
  const firstResult = await first.result
  assert.equal(firstResult.cancelled, true, '再次执行应先终止旧任务')
  await second.result
  runner.dispose()
  assert.equal(runner.running, false)
  assert.throws(() => runner.run(request), /dispose/)
})

test('B3-C2：Worker 启动阶段 onerror（尚未收到消息）平滑退回 inline 并产出正确结果', async () => {
  const { request, positions, sun } = makeRequest(4)
  const worker = {
    posted: [],
    terminated: 0,
    onmessage: null,
    onerror: null,
    postMessage(message) {
      this.posted.push(message)
    },
    terminate() {
      this.terminated += 1
    },
  }
  const runner = createSunlightRunner({
    workerFactory: () => worker,
    yieldToEventLoop: () => Promise.resolve(),
  })
  const errors = []
  const progress = []
  const done = []
  const handle = runner.run(request, {
    onProgress(value) {
      progress.push(value)
    },
    onDone(value) {
      done.push(value)
    },
    onError(error) {
      errors.push(error)
    },
  })
  assert.equal(handle.mode, 'worker')
  assert.equal(typeof worker.posted[0].solarModuleUrl, 'string')
  assert.ok(worker.posted[0].solarModuleUrl.length > 0)

  let prevented = false
  worker.onerror({
    message: 'TypeError: Failed to resolve module specifier "@building-in-one/bio-solar"',
    preventDefault() {
      prevented = true
    },
  })

  assert.equal(prevented, true, '平滑降级时应阻止默认错误噪声')
  assert.equal(worker.terminated, 1, '失败的 Worker 必须立即 terminate')
  assert.equal(handle.mode, 'inline')
  assert.match(handle.fallbackReason, /Failed to resolve module specifier/)

  const result = await handle.result
  assert.equal(errors.length, 0, '启动降级到 inline 成功时不应触发 onError')
  assert.equal(result.mode, 'inline')
  assert.equal(result.cancelled, false)
  assert.equal(result.error, undefined)
  assert.equal(done.length, 1)
  assert.ok(progress.length > 0 && progress.every((entry) => entry.mode === 'inline'))

  const direct = accumulateSunlightMinutes({
    samples: positions,
    occluder: buildTriangleBvh(request.meshes),
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.deepEqual(Array.from(result.minutes), Array.from(direct.minutesPerSample))
})

test('B3-C2：Worker 启动阶段回报 module-load-failed 也平滑退回 inline', async () => {
  const { request, positions, sun } = makeRequest(3)
  const worker = {
    posted: [],
    terminated: 0,
    onmessage: null,
    onerror: null,
    postMessage(message) {
      this.posted.push(message)
    },
    terminate() {
      this.terminated += 1
    },
  }
  const runner = createSunlightRunner({
    workerFactory: () => worker,
    yieldToEventLoop: () => Promise.resolve(),
  })
  const errors = []
  const handle = runner.run(request, {
    onError(error) {
      errors.push(error)
    },
  })
  worker.onmessage({
    data: { type: 'error', code: 'module-load-failed', message: '404 Not Found' },
  })

  const result = await handle.result
  assert.equal(worker.terminated, 1)
  assert.equal(errors.length, 0)
  assert.equal(result.mode, 'inline')
  assert.equal(result.cancelled, false)
  assert.match(handle.fallbackReason, /404 Not Found/)
  const direct = accumulateSunlightMinutes({
    samples: positions,
    occluder: buildTriangleBvh(request.meshes),
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.deepEqual(Array.from(result.minutes), Array.from(direct.minutesPerSample))
})

test('B3-C2：Worker 已开始执行后（收到 progress 后）触发 onerror 仍按失败报错', async () => {
  const { request } = makeRequest(4)
  const worker = {
    posted: [],
    terminated: 0,
    onmessage: null,
    onerror: null,
    postMessage(message) {
      this.posted.push(message)
    },
    terminate() {
      this.terminated += 1
    },
  }
  const runner = createSunlightRunner({ workerFactory: () => worker })
  const errors = []
  const handle = runner.run(request, {
    onError(error) {
      errors.push(error.message)
    },
  })
  worker.onmessage({ data: { type: 'progress', done: 1, total: 4 } })
  worker.onerror({ message: 'runtime crash' })

  const result = await handle.result
  assert.equal(worker.terminated, 1)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /runtime crash/)
  assert.ok(result.error instanceof Error)
  assert.equal(result.mode, 'worker')
})
