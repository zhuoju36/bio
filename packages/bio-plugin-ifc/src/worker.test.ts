/**
 * 几何 Worker 的端到端单测（M2 验收：打开 / 查询 / 关闭 / HTTP 线程不被堵）。
 *
 * 这些用例走**真实 Worker**（`node:worker_threads`）与真实 web-ifc，不是 mock：
 * 线程边界上的消息丢失、握手时序、会话换代这类问题只有真跑才暴露。
 *
 * 断言重点：
 *  1. open 之后 summary / tree / elements / properties / geometry 全部可用；
 *  2. 一个正在等"整模型三角化"的 BIFC1 请求在途时，主线程的读接口仍然立即返回
 *     （这是 M2 的核心目标：事件循环不被 20 s 的 WASM 阻塞）；
 *  3. close 终止 Worker，重复 close 幂等，关闭后读接口 409，重新打开可用。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { IfcMeshChunk } from '@building-in-one/bio-ifc'

import { IfcViewerService, type IfcGeometryStatusPayload } from './service.ts'

const FIXTURE_PATH = fileURLToPath(
  new URL('../../bio-ifc-webifc/test/fixtures/minimal-IFC4.ifc', import.meta.url),
)

/** 静默日志 + 静默 Worker：测试关心契约，不关心时间线噪声。 */
function createService(): IfcViewerService {
  // M3-P：单测不读全局 /tmp 缓存，避免测试之间互相命中（缓存行为在 cache.test.ts 专门覆盖）。
  return new IfcViewerService({ log: () => {}, workerLog: false, cacheDir: false })
}

/**
 * 合成含 `count` 堵墙的 IFC4（每堵墙共享同一份拉伸体，只改 placement）。
 *
 * 为什么需要足够多的墙：要证明"BIFC1 请求在 Worker 里等三角化时主线程不被堵"，
 * 需要一个三角化耗时可观测（≥ 数百毫秒）的模型。1000 堵墙在测试机上约
 * 0.1–0.3 s，2000 堵更稳。
 */
function syntheticWalls(count: number): string {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('worker-walls.ifc','2026-12-04T00:00:00',('BiO'),('BiO'),'BiO','BiO','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPERSON($,$,'BiO',$,$,$,$,$);",
    "#2=IFCORGANIZATION($,'BiO',$,$,$);",
    '#3=IFCPERSONANDORGANIZATION(#1,#2,$);',
    "#4=IFCAPPLICATION(#2,'0.1.1','BiO','bio');",
    '#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);',
    '#6=IFCCARTESIANPOINT((0.,0.,0.));',
    '#7=IFCDIRECTION((1.,0.,0.));',
    '#8=IFCDIRECTION((0.,0.,1.));',
    '#9=IFCAXIS2PLACEMENT3D(#6,$,$);',
    '#10=IFCLOCALPLACEMENT($,#9);',
    "#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);",
    "#12=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#11,$,.MODEL_VIEW.,$);",
    '#13=IFCUNITASSIGNMENT((#14,#15));',
    '#14=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    '#15=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
    "#16=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',#5,'Worker Walls',$,$,$,$,(#11),#13);",
    '#17=IFCLOCALPLACEMENT(#10,#9);',
    "#18=IFCSITE('1YvctVUKr0kugbFTf53O9L',#5,'Site',$,$,#17,$,$,.ELEMENT.,$,$,$,$,$);",
    '#19=IFCLOCALPLACEMENT(#10,#9);',
    "#20=IFCBUILDING('2YvctVUKr0kugbFTf53O9L',#5,'Building',$,$,#19,$,$,.ELEMENT.,$,$,$);",
    '#21=IFCLOCALPLACEMENT(#10,#9);',
    "#22=IFCBUILDINGSTOREY('3YvctVUKr0kugbFTf53O9L',#5,'Level 1',$,$,#21,$,$,.ELEMENT.,0.);",
    "#23=IFCRELAGGREGATES('4YvctVUKr0kugbFTf53O9L',#5,$,$,#16,(#18));",
    "#24=IFCRELAGGREGATES('5YvctVUKr0kugbFTf53O9L',#5,$,$,#18,(#20));",
    "#25=IFCRELAGGREGATES('6YvctVUKr0kugbFTf53O9L',#5,$,$,#20,(#22));",
    '#30=IFCCARTESIANPOINT((0.,0.,0.));',
    '#31=IFCAXIS2PLACEMENT3D(#30,$,$);',
    '#33=IFCCARTESIANPOINT((0.,0.,0.));',
    '#34=IFCAXIS2PLACEMENT2D(#33,$);',
    "#35=IFCRECTANGLEPROFILEDEF(.AREA.,'WallRect',#34,2000.,200.);",
    '#36=IFCDIRECTION((0.,0.,1.));',
    '#37=IFCEXTRUDEDAREASOLID(#35,#9,#36,3000.);',
    "#38=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#37));",
    '#39=IFCPRODUCTDEFINITIONSHAPE($,$,(#38));',
  ]
  const wallIDs: number[] = []
  for (let index = 0; index < count; index += 1) {
    const base = 1000 + index * 4
    lines.push(`#${base}=IFCCARTESIANPOINT((${index * 3},0.,0.));`)
    lines.push(`#${base + 1}=IFCAXIS2PLACEMENT3D(#${base},$,$);`)
    lines.push(`#${base + 2}=IFCLOCALPLACEMENT(#21,#${base + 1});`)
    const guid = `W${String(index + 1).padStart(21, '0')}`
    lines.push(
      `#${base + 3}=IFCWALL('${guid}',#5,'Wall ${index + 1}',$,$,#${base + 2},#39,'T${index + 1}',$);`,
    )
    wallIDs.push(base + 3)
  }
  lines.push(
    `#500000=IFCRELCONTAINEDINSPATIALSTRUCTURE('8YvctVUKr0kugbFTf53O9L',#5,$,$,(${wallIDs
      .map((id) => `#${id}`)
      .join(',')}),#22);`,
  )
  lines.push('ENDSEC;', 'END-ISO-10303-21;')
  return lines.join('\n')
}

test('Worker 打开（路径）→ 查询 → 关闭 → 重开：全链路', async () => {
  const service = createService()
  try {
    const opened = await service.openPath(FIXTURE_PATH)
    assert.match(opened.sessionId, /^ifc-/)
    assert.equal(opened.summary.elementCount, 1)
    assert.equal(opened.source.bytes > 0, true)

    // 查询：主线程本地镜像 + Worker RPC 两条路径都要能用。
    assert.equal(service.summary().summary.projectName, 'Minimal IFC4')
    assert.equal(service.tree().kind, 'project')
    assert.equal(service.elements(0, 10).total, 1)
    assert.equal(service.element('40').name, 'Wall 01')

    const properties = await service.properties('40')
    assert.equal(properties.element.id, '40')
    assert.equal(
      properties.propertySets.find((set) => set.name === 'Pset_WallCommon')?.properties[0]?.name,
      'IsExternal',
    )
    assert.equal(typeof properties.elapsedMs, 'number')

    // 按属性着色（M2）：属性目录与单属性分页值由 Worker 只读提供。
    const catalog = await service.propertyCatalog()
    assert.ok(
      catalog.entries.some(
        (entry) => entry.propertySet === 'Pset_WallCommon' && entry.propertyName === 'IsExternal',
      ),
    )
    const propertyValues = await service.propertyValues({
      propertySet: 'Pset_WallCommon',
      propertyName: 'IsExternal',
      offset: 0,
      limit: 10,
    })
    assert.deepEqual(propertyValues.entries, [{ elementId: '40', values: ['true'] }])

    // 几何：等后台完成，再确认 v1/v2 都能读到同一个缓存。
    const status = await waitForComplete(service)
    assert.equal(status.complete, true)
    assert.ok(status.cached >= 1)
    const v2 = await service.geometryPageV2(0, 64, { normals: false })
    assert.equal(v2.pending, false)
    assert.equal(v2.chunks.length, status.cached)
    const v1 = await service.geometryPage(0, 64)
    assert.equal(v1.chunks.length, status.cached)

    assert.equal(service.close().closed, true)
    assert.equal(service.close().closed, false)
    await assert.rejects(
      () => service.properties('40'),
      (error: unknown) =>
        error instanceof Error && (error as { code?: string }).code === 'no-session',
    )

    // 关闭后重开：Worker 会被重新起一个，必须还能用。
    const reopened = await service.openPath(FIXTURE_PATH)
    assert.notEqual(reopened.sessionId, opened.sessionId)
    assert.equal(service.summary().summary.elementCount, 1)
    assert.equal((await service.properties('40')).propertySets.length, 1)
  } finally {
    service.close()
  }
})

test('Worker 生效：BIFC1 请求在 Worker 里等三角化时，主线程读接口仍立即返回', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-worker-'))
  const path = join(dir, 'walls-2000.ifc')
  writeFileSync(path, syntheticWalls(2000))
  const service = createService()
  try {
    await service.openPath(path)

    // 旧客户端路径：这个 Promise 要等 Worker 把 2000 堵墙全部三角化完。
    let settled = false
    const pending = service.geometryPage(0, 64).finally(() => {
      settled = true
    })

    // 主线程读接口是本地镜像，必须在毫秒级返回——而不是排在 WASM 三角化后面。
    const started = performance.now()
    const summary = service.summary()
    const page = service.elements(0, 5)
    const tree = service.tree()
    const elapsed = performance.now() - started
    assert.equal(summary.summary.elementCount, 2000)
    assert.equal(page.total, 2000)
    assert.equal(tree.kind, 'project')
    assert.ok(elapsed < 50, `主线程读接口应 <50ms，实际 ${elapsed.toFixed(1)}ms`)
    // 三角化确实还在后台跑（否则上面的"不阻塞"证明没有意义）。
    assert.equal(settled, false)

    const v1 = await pending
    assert.equal(v1.total, 2000)
    assert.equal(v1.chunks.length, 64)
  } finally {
    service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('分区 Worker（transfer 通道）：4 worker 合并结果与单 worker 逐块字节一致', async () => {
  // M3-L2 的 transfer 通道只在"辅助 Worker 真的产出 batch"时才会走到：
  // 600 堵墙 > BATCH_CHUNKS(64)，因此至少一次 `postMessage(..., transfer)`。
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-partition-'))
  const path = join(dir, 'walls-600.ifc')
  writeFileSync(path, syntheticWalls(600))
  const single = new IfcViewerService({
    log: () => {},
    workerLog: false,
    cacheDir: false,
    geometryWorkers: 1,
  })
  // 显式声明内存预算：`#plan` 会按可用内存逐级砍分区数，macOS/Windows runner
  // 的 freemem 通常不足以撑 4 个 worker（曾把 macOS 的应用例降到 1）。这里要
  // 验证的是"分区链路"，不是 runner 的内存。
  const partitioned = new IfcViewerService({
    log: () => {},
    workerLog: false,
    cacheDir: false,
    geometryWorkers: 4,
    availableMemoryBytes: 64 * 1024 ** 3,
  })
  try {
    const singleOpen = await single.openPath(path)
    assert.equal(singleOpen.geometryWorkers, 1)
    const singleStatus = await waitForComplete(single)
    assert.equal(singleStatus.partitions, undefined, '单 Worker 不应有分区报告')

    const partitionedOpen = await partitioned.openPath(path)
    assert.equal(partitionedOpen.geometryWorkers, 4)
    // summary 来自主 Worker（metadata:true），与单 Worker 完全一致。
    assert.deepEqual(partitionedOpen.summary, singleOpen.summary)
    const partitionedStatus = await waitForComplete(partitioned)
    assert.equal(partitionedStatus.partitions?.total, 4)
    assert.equal(partitionedStatus.complete, true)

    assert.equal(partitionedStatus.cached, singleStatus.cached)
    const singleStats = (await single.geometryStatus()).stats
    const partitionedStats = (await partitioned.geometryStatus()).stats
    assert.equal(partitionedStats?.chunkCount, singleStats?.chunkCount)
    assert.equal(partitionedStats?.vertexCount, singleStats?.vertexCount)
    assert.equal(partitionedStats?.triangleCount, singleStats?.triangleCount)

    const expected = await collectChunks(single)
    const actual = await collectChunks(partitioned)
    assert.equal(actual.length, expected.length)
    for (let index = 0; index < expected.length; index += 1) {
      const left = expected[index]
      const right = actual[index]
      assert.ok(left !== undefined && right !== undefined)
      assert.equal(right.elementId, left.elementId, `chunk ${index}: elementId`)
      assert.deepEqual(Array.from(right.positions), Array.from(left.positions), `chunk ${index}: positions`)
      assert.deepEqual(Array.from(right.indices), Array.from(left.indices), `chunk ${index}: indices`)
      assert.deepEqual(right.color, left.color, `chunk ${index}: color`)
    }
    // 每个分区的 chunk 数之和 = 合并总数（transfer 没有丢块/重复块）。
    const perPartition = partitionedStatus.partitions?.partitions ?? []
    assert.equal(
      perPartition.reduce((sum, item) => sum + item.chunks, 0),
      partitionedStats?.chunkCount,
    )
  } finally {
    single.close()
    partitioned.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('并发 open：串行化后"最后一次赢"，先发起的返回 open-superseded', async () => {
  const service = createService()
  try {
    // 两次调用在同一个同步执行里取号，因此"谁是后来的"由调用顺序决定，
    // 不依赖 stat/线程调度（见下面用路径 + 字节构造的确定性守卫）。
    const first = service.openPath(FIXTURE_PATH)
    const second = service.openPath(FIXTURE_PATH)
    const results = await Promise.allSettled([first, second])
    assert.equal(results[0]?.status, 'rejected')
    assert.equal(results[1]?.status, 'fulfilled')
    const rejection = results[0] as PromiseRejectedResult
    assert.equal((rejection.reason as { code?: string }).code, 'open-superseded')
    const fulfilled = results[1] as PromiseFulfilledResult<{ sessionId: string }>
    assert.equal(service.sessionId, fulfilled.value.sessionId)
    // 会话可用：说明串行队列没有把 Worker 的会话搞乱。
    assert.equal(service.summary().summary.elementCount, 1)
    assert.equal((await service.properties('40')).element.id, '40')
  } finally {
    service.close()
  }
})

test('并发 open（路径 + 字节）：取号在调用时刻，先发起的被后发起的取代', async () => {
  const service = createService()
  try {
    const bytes = new Uint8Array(readFileSync(FIXTURE_PATH))
    // 这个组合把"取号时刻"变成确定的可观测点，完全不依赖 I/O 完成顺序：
    //   - openPath 在调用后必须先 await stat() 才能继续；
    //   - openBytes 在同一次同步执行里直接走到入队。
    // 如果取号被推迟到 stat 之后（旧实现），先发起的 openPath 反而拿到更大的号，
    // 结果会**确定性地反转**（先发起 fulfilled、后发起 open-superseded）。
    const first = service.openPath(FIXTURE_PATH)
    const second = service.openBytes(bytes, 'minimal-IFC4.ifc')
    const results = await Promise.allSettled([first, second])
    assert.equal(results[0]?.status, 'rejected')
    assert.equal(results[1]?.status, 'fulfilled')
    assert.equal((results[0] as PromiseRejectedResult).reason.code, 'open-superseded')
    assert.equal(
      service.sessionId,
      (results[1] as PromiseFulfilledResult<{ sessionId: string }>).value.sessionId,
    )
    // 会话来自第二个 open（字节路径），可用且只有一份模型。
    assert.equal(service.summary().summary.elementCount, 1)
    assert.equal((await service.properties('40')).element.id, '40')
  } finally {
    service.close()
  }
})

test('并发的无效 open 不会取代进行中的有效 open（校验失败归还取号）', async () => {
  const service = createService()
  try {
    const bytes = new Uint8Array(readFileSync(FIXTURE_PATH))
    const valid = service.openBytes(bytes, 'minimal-IFC4.ifc')
    // 同步校验失败（空输入）：取到的号当场归还，不能把上面那次打开判成 superseded。
    await assert.rejects(
      service.openBytes(new Uint8Array(0)),
      (error: unknown) =>
        error instanceof Error && (error as { code?: string }).code === 'ifc-open-empty',
    )
    const opened = await valid
    assert.equal(service.sessionId, opened.sessionId)
    assert.equal(service.summary().summary.elementCount, 1)
  } finally {
    service.close()
  }
})

test('close 会作废仍在校验中的 open：关闭后不会悄悄装回模型', async () => {
  const service = createService()
  try {
    // close 发生在 openPath 的 stat 还没回来时：这次打开必须被取代，而不是在
    // 关闭之后把模型装上（旧实现取号偏晚，会留下一个"已关闭但又有会话"的状态）。
    const pending = service.openPath(FIXTURE_PATH)
    assert.equal(service.close().closed, false)
    await assert.rejects(
      pending,
      (error: unknown) =>
        error instanceof Error && (error as { code?: string }).code === 'open-superseded',
    )
    assert.equal(service.sessionId, undefined)
  } finally {
    service.close()
  }
})

/** 一页一页把几何缓存完整取回来（BIFC2；主线程视角的拷贝）。 */
async function collectChunks(service: IfcViewerService) {
  const chunks: IfcMeshChunk[] = []
  let offset = 0
  while (true) {
    const page = await service.geometryPageV2(offset, 512, { normals: false })
    if (page.chunks.length === 0) break
    for (const chunk of page.chunks) chunks.push(chunk)
    offset += page.chunks.length
  }
  return chunks
}

/** 轮询几何状态直到后台流完成（最多 30 s）。 */
async function waitForComplete(
  service: IfcViewerService,
): Promise<IfcGeometryStatusPayload> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const status = await service.geometryStatus()
    if (status.complete) return status
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('等待后台三角化完成超时')
}
