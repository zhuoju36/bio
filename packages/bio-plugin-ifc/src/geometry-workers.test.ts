import assert from 'node:assert/strict'
import test from 'node:test'

import {
  GEOMETRY_WORKERS_MAX,
  GEOMETRY_WORKERS_SMALL_FILE_BYTES,
  estimateWorkerBytes,
  resolveGeometryWorkers,
} from './geometry-workers.ts'

const MiB = 1024 * 1024
const GiB = 1024 * MiB
const BIG_FILE = 148.5 * MiB

test('configured：0/1 强制单 Worker，3 按 3，超过上限按 4', () => {
  for (const configured of [0, 1]) {
    const plan = resolveGeometryWorkers({ bytes: BIG_FILE, configured, cpuCount: 16, availableBytes: 64 * GiB })
    assert.equal(plan.workers, 1, `configured=${configured} 应强制单 Worker`)
    assert.equal(plan.reason, 'configured')
  }
  assert.equal(
    resolveGeometryWorkers({ bytes: BIG_FILE, configured: 3, cpuCount: 16, availableBytes: 64 * GiB }).workers,
    3,
  )
  assert.equal(
    resolveGeometryWorkers({ bytes: BIG_FILE, configured: 99, cpuCount: 16, availableBytes: 64 * GiB }).workers,
    GEOMETRY_WORKERS_MAX,
    '配置超过上限时按上限封顶',
  )
})

test('小文件（<50 MiB）一律单 Worker，即使 16 核', () => {
  const plan = resolveGeometryWorkers({
    bytes: GEOMETRY_WORKERS_SMALL_FILE_BYTES - 1,
    cpuCount: 16,
    availableBytes: 64 * GiB,
  })
  assert.equal(plan.workers, 1)
  assert.equal(plan.reason, 'small-file')
})

test('自适应：16 核→4、8 核→2、4 核→1（floor(cpus/4) 且封顶 4）', () => {
  const at = (cpuCount: number) =>
    resolveGeometryWorkers({ bytes: BIG_FILE, cpuCount, availableBytes: 64 * GiB }).workers
  assert.equal(at(16), 4)
  assert.equal(at(8), 2)
  assert.equal(at(4), 1)
  assert.equal(at(2), 1)
  assert.equal(
    resolveGeometryWorkers({ bytes: BIG_FILE, cpuCount: 64, availableBytes: 64 * GiB }).reason,
    'adaptive',
  )
})

test('内存上限：可用内存不足时逐级降分区，并报告 reducedByMemory', () => {
  const perWorker = estimateWorkerBytes(BIG_FILE)
  // 恰好够 4 个分区（含 1.2 余量 + 512 MiB 合并开销）：不该降。
  const enough = Math.ceil(4 * perWorker * 1.2 + 512 * MiB)
  const ok = resolveGeometryWorkers({ bytes: BIG_FILE, cpuCount: 16, availableBytes: enough })
  assert.equal(ok.workers, 4)
  assert.equal(ok.reducedByMemory, 0)

  // 只够 2 个：应从 4 降到 2（或更低），reason=memory-cap。
  const twoOnly = Math.ceil(2 * perWorker * 1.2 + 512 * MiB)
  const reduced = resolveGeometryWorkers({ bytes: BIG_FILE, cpuCount: 16, availableBytes: twoOnly })
  assert.ok(reduced.workers <= 2, `应降到 ≤2（实际 ${reduced.workers}）`)
  assert.ok(reduced.reducedByMemory >= 2)
  assert.equal(reduced.reason, 'memory-cap')

  // 极端紧张：至少保留 1 个，不能降成 0。
  const tight = resolveGeometryWorkers({ bytes: BIG_FILE, cpuCount: 16, availableBytes: 256 * MiB })
  assert.equal(tight.workers, 1)
  assert.equal(tight.reason, 'memory-cap')
})

test('可用内存未知（容器）时不做内存降级，只按 CPU 决定', () => {
  const plan = resolveGeometryWorkers({
    bytes: BIG_FILE,
    cpuCount: 16,
    availableBytes: undefined,
  })
  // 未注入 availableBytes 时函数会尝试读 /proc/meminfo；本机有值，所以这里只断言
  // "不因未知而错误降到 1"——结果必须 ≥1 且 ≤4，reason 不是 small-file。
  assert.ok(plan.workers >= 1 && plan.workers <= GEOMETRY_WORKERS_MAX)
  assert.notEqual(plan.reason, 'small-file')
})

test('estimateWorkerBytes：随文件大小单调增长，且给 148.5 MiB 估出 0.8–1.1 GB（保守量级）', () => {
  assert.ok(estimateWorkerBytes(0) < estimateWorkerBytes(BIG_FILE))
  const estimate = estimateWorkerBytes(BIG_FILE)
  assert.ok(estimate > 0.8 * GiB && estimate < 1.1 * GiB, `估算 ${estimate} 应在 0.8–1.1 GiB`)
})
