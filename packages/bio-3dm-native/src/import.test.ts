/**
 * `bio-3dm-native` 的单测：**不依赖 Python / rhino3dm 真机**。
 *
 * 覆盖两类决策点：
 *  1. NDJSON 流式解析：跨 chunk 行、CRLF、UTF-8 多字节被切开、坏行、末行无换行；
 *  2. sidecar → ArchDocument 映射：点/直线/折线/弧/样条/圆/网格，单位换算、
 *     图层父子关系、样式、计数器、跳过聚合 warning。
 *
 * sidecar 用 Node 假脚本（`test/fixtures/fake-sidecar.mjs`）：`runSidecar` 只
 * 认“解释器 + 脚本”，把解释器指向 `process.execPath` 就能在没有 venv 的 CI
 * 上跑完整协议。真实 rhino3dm 的集成测试在 `integration.test.ts`（无 venv 时 skip）。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { decodeMeshDef, evaluateCurveShape, findGeoObject } from '@building-in-one/bio-geo'
import type { ArchDocument } from '@building-in-one/bio-geo'

import { readNdjsonRecords } from './ndjson.ts'
import { import3dmFromPath } from './import.ts'
import { probeNative3dm } from './sidecar.ts'
import { Bio3dmNativeError } from './types.ts'
import type { Import3dmFromPathOptions } from './types.ts'

const FAKE_SIDECAR = fileURLToPath(
  new URL('../test/fixtures/fake-sidecar.mjs', import.meta.url),
)

let tempDir = ''
let dummyFile = ''

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'bio-3dm-native-test-'))
  dummyFile = join(tempDir, 'dummy.3dm')
  // import3dmFromPath 会 stat 路径；假 sidecar 不读内容，但文件必须存在。
  writeFileSync(dummyFile, 'fake 3dm payload')
})

after(() => {
  if (tempDir !== '') rmSync(tempDir, { recursive: true, force: true })
})

function runFake(
  mode: string,
  overrides: Partial<Import3dmFromPathOptions> = {},
): Promise<Awaited<ReturnType<typeof import3dmFromPath>>> {
  return import3dmFromPath(dummyFile, {
    pythonPath: process.execPath,
    sidecarPath: FAKE_SIDECAR,
    timeoutMs: 10_000,
    env: { FAKE_SIDECAR_MODE: mode },
    ...overrides,
  })
}

function assertErrorCode(error: unknown, code: string): asserts error is Bio3dmNativeError {
  assert.ok(error instanceof Bio3dmNativeError, `期望 Bio3dmNativeError，实际 ${String(error)}`)
  assert.equal(error.code, code)
}

/* ─────────────────────────── NDJSON 解析 ─────────────────────────── */

/** 把任意段字符串/字节块包装成 `AsyncIterable`，模拟 child.stdout。 */
async function* chunks(...parts: readonly (string | Uint8Array)[]): AsyncGenerator<string | Uint8Array> {
  for (const part of parts) yield part
}

async function collect(source: AsyncIterable<string | Uint8Array>): Promise<unknown[]> {
  const values: unknown[] = []
  for await (const record of readNdjsonRecords(source)) values.push(record.value)
  return values
}

test('NDJSON：跨 chunk 拼接、CRLF、末行无换行、空行跳行号', async () => {
  const records = await collect(
    chunks(
      '{"a":1}\r\n',
      '{"b":',
      '"两行拼接"}\n',
      '\n',
      '   \r\n',
      '{"c":3}',
    ),
  )
  assert.deepEqual(records, [{ a: 1 }, { b: '两行拼接' }, { c: 3 }])
})

test('NDJSON：UTF-8 多字节字符被 chunk 边界切开也能还原', async () => {
  const payload = Buffer.from('{"type":"object","name":"中文图层"}\n', 'utf8')
  // 找到“中”字第一个字节的位置，故意切在它中间。
  const cut = payload.indexOf(Buffer.from('中', 'utf8')) + 1
  const records = await collect(chunks(payload.subarray(0, cut), payload.subarray(cut)))
  assert.deepEqual(records, [{ type: 'object', name: '中文图层' }])
})

test('NDJSON：坏 JSON 抛 protocol 错误并带行号', async () => {
  await assert.rejects(
    collect(chunks('{"ok":1}\n', '{"type":\n')),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-protocol')
      assert.match(error.message, /第 2 行/)
      return true
    },
  )
})

/* ─────────────────────────── 映射 ─────────────────────────── */

test('映射：point/line/polyline/arc/spline/circle/mesh + 单位换算 + 样式', async () => {
  const { document, warnings, stats } = await runFake('default')

  assert.equal(document.format, 'bio-arch')
  assert.equal(document.units, 'm')
  assert.equal(document.objects.length, 7)
  assert.deepEqual(
    document.layers.map((layer) => [layer.id, layer.name, layer.parentId ?? null]),
    [
      ['ly-1', 'A', null],
      ['ly-2', 'B', 'ly-1'],
    ],
  )
  assert.equal(document.layers[0]?.color, '#FF0000')
  assert.equal(document.layers[1]?.visible, false)
  assert.equal(document.layers[1]?.locked, true)
  assert.equal(document.currentLayerId, 'ly-1')
  // 点 1 个；直线/折线/弧/样条/圆共享 curve 计数器；网格独立。
  assert.deepEqual(document.counters, {
    point: 1,
    curve: 5,
    surface: 0,
    mesh: 1,
    annotation: 0,
    block: 0,
    layer: 2,
  })

  const point = findGeoObject(document, 'pt-1')
  if (point?.kind !== 'point') assert.fail(`期望 point，实际 ${point?.kind}`)
  assert.deepEqual(point.point, [1, 2, 3], 'mm → m')
  assert.equal(point.style?.name, '顶点')
  assert.equal(point.style?.color, '#00FF00')
  assert.equal(point.layerId, 'ly-1')

  // v6：sidecar 的 line/polyline/arc/circle 直接落成类型化曲线。
  const line = findGeoObject(document, 'cv-1')
  if (line?.kind !== 'line') assert.fail(`期望 line，实际 ${line?.kind}`)
  assert.deepEqual(line.start, [0, 0, 0])
  assert.deepEqual(line.end, [1, 0, 0])
  assert.equal(line.style?.visible, false)
  assert.equal(line.layerId, 'ly-2')

  const polyline = findGeoObject(document, 'cv-2')
  if (polyline?.kind !== 'polyline') assert.fail(`期望 polyline，实际 ${polyline?.kind}`)
  assert.deepEqual(polyline.vertices, [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ])
  assert.equal(polyline.closed, false)
  assert.equal(polyline.style?.locked, true)

  const arc = findGeoObject(document, 'cv-3')
  if (arc?.kind !== 'arc') assert.fail(`期望 arc，实际 ${arc?.kind}`)
  // 起(0,0)、经(1,1)、止(2,0) 的单位圆弧：圆心 (1,0,0)、半径 1。
  assert.deepEqual(arc.center, [1, 0, 0])
  assert.equal(arc.radius, 1)
  // 三点弧反解后曲线首尾必须落在 NDJSON 的 start/end 上。
  const arcStart = evaluateCurveShape(arc, 0)
  const arcEnd = evaluateCurveShape(arc, 1)
  assert.ok(arcStart !== undefined && arcEnd !== undefined)
  assert.deepEqual(arcStart.map((value) => Math.round(value * 1e9) / 1e9), [0, 0, 0])
  assert.deepEqual(arcEnd.map((value) => Math.round(value * 1e9) / 1e9), [2, 0, 0])

  const spline = findGeoObject(document, 'cv-4')
  // sidecar 只给 NURBS 控制点：按拟合点重建成向心 Catmull-Rom，仍是 nurbs-curve。
  if (spline?.kind !== 'nurbs-curve') assert.fail(`期望 nurbs-curve，实际 ${spline?.kind}`)
  assert.equal(spline.periodic, false)

  const circle = findGeoObject(document, 'cv-5')
  if (circle?.kind !== 'arc') assert.fail(`期望 arc（整圆），实际 ${circle?.kind}`)
  assert.deepEqual(circle.center, [0, 0, 0])
  assert.deepEqual(circle.normal, [0, 0, 1])
  assert.equal(circle.radius, 1)
  assert.equal(circle.layerId, 'ly-2')

  const mesh = findGeoObject(document, 'ms-1')
  if (mesh?.kind !== 'mesh') assert.fail(`期望 mesh，实际 ${mesh?.kind}`)
  assert.equal(mesh.vertexCount, 4)
  assert.equal(mesh.triangleCount, 2)
  const decoded = decodeMeshDef(mesh)
  assert.deepEqual(Array.from(decoded.positions), [
    0, 0, 0,
    1, 0, 0,
    1, 1, 0,
    0, 1, 0,
  ])
  assert.deepEqual(Array.from(decoded.indices), [0, 1, 2, 0, 2, 3])
  assert.deepEqual(Array.from(decoded.normals ?? []), [
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ])

  // 单位换算一条；Brep/Extrusion 各一条聚合；NurbsCurve 近似一条。
  assert.ok(warnings.some((warning) => warning.includes('mm') && warning.includes('换算')))
  assert.ok(warnings.some((warning) => warning.includes('2 个 Brep')))
  assert.ok(warnings.some((warning) => warning.includes('1 个 Extrusion')))
  assert.ok(warnings.some((warning) => warning.includes('1 条 NurbsCurve')))

  assert.equal(stats.objectCount, 10)
  assert.equal(stats.importedObjects, 7)
  assert.equal(stats.skippedObjects, 3)
  assert.equal(stats.rejectedObjects, 0)
  assert.deepEqual(stats.skippedByKind, { Brep: 2, Extrusion: 1 })
  assert.equal(stats.layerCount, 2)
  assert.equal(stats.sourceUnits, 'mm')
  assert.equal(stats.metersPerUnit, 0.001)
  assert.equal(stats.sidecarElapsedMs, 12)
  assert.equal(stats.sidecarRssBytes, 12_345_678)
  assert.ok(stats.bytes > 0)
  assert.ok(stats.elapsedMs >= 0)
})

test('映射：Extrusion → 轮廓曲线 + extrude-surface；开放轮廓跳过 + 封盖/洞告警', async () => {
  const { document, warnings, stats } = await runFake('extrusion')

  // 两条闭合轮廓各落成一个 typed 曲线 + 一个 extrude-surface；开放轮廓整条跳过。
  assert.deepEqual(
    document.objects.map((object) => object.kind),
    ['polyline', 'extrude-surface', 'arc', 'extrude-surface'],
  )
  assert.deepEqual(document.counters, {
    point: 0,
    curve: 2,
    surface: 2,
    mesh: 0,
    annotation: 0,
    block: 0,
    layer: 2,
  })

  const firstProfile = findGeoObject(document, 'cv-1')
  if (firstProfile?.kind !== 'polyline') {
    assert.fail(`期望轮廓是 polyline，实际 ${firstProfile?.kind}`)
  }
  assert.equal(firstProfile.closed, true)

  const firstSurface = findGeoObject(document, 'sf-1')
  if (firstSurface?.kind !== 'extrude-surface') {
    assert.fail(`期望 extrude-surface，实际 ${firstSurface?.kind}`)
  }
  assert.equal(firstSurface.profile, 'cv-1')
  // 文件单位 mm → 文档米：3000 mm = 3 m。
  assert.deepEqual(firstSurface.vector, [0, 0, 3])
  assert.equal(firstSurface.style?.name, '挤出体')
  assert.equal(firstSurface.layerId, 'ly-1')

  const secondSurface = findGeoObject(document, 'sf-2')
  if (secondSurface?.kind !== 'extrude-surface') {
    assert.fail(`期望 extrude-surface，实际 ${secondSurface?.kind}`)
  }
  assert.equal(secondSurface.profile, 'cv-2')
  assert.deepEqual(secondSurface.vector, [0, 0, 1])

  // 开放轮廓不产生任何对象（不伪造拉伸面），并按条数聚合告警。
  assert.ok(
    warnings.some((warning) => warning.includes('1 个 Extrusion 的轮廓不闭合')),
    `应告警开放轮廓，实际：${warnings.join(' / ')}`,
  )
  assert.ok(
    warnings.some(
      (warning) => warning.includes('1 个 Extrusion 的封盖未导入') && warning.includes('Brep'),
    ),
    `应告警封盖未导入，实际：${warnings.join(' / ')}`,
  )
  assert.ok(
    warnings.some((warning) => warning.includes('1 个 Extrusion 有内层轮廓')),
    `应告警内层轮廓，实际：${warnings.join(' / ')}`,
  )

  // sidecar 的 skippedByKind 不再包含 Extrusion（改由逐行输出导入）。
  assert.equal(stats.skippedByKind['Extrusion'], undefined)
  assert.equal(stats.importedObjects, 4)
  assert.equal(stats.objectCount, 3)
})

test('映射：每 500 个对象回调一次进度', async () => {
  const progresses: number[] = []
  const result = await runFake('many', {
    onProgress: (progress) => progresses.push(progress.objects),
  })
  assert.equal(result.document.objects.length, 1201)
  assert.deepEqual(progresses, [500, 1000])
})

/* ─────────────────────────── 传输失败分支 ─────────────────────────── */

test('失败：坏 JSON → protocol 错误（带行号）', async () => {
  await assert.rejects(runFake('bad-json'), (error: unknown) => {
    assertErrorCode(error, 'bio-3dm-native-protocol')
    assert.match(error.message, /第 2 行/)
    return true
  })
})

test('失败：sidecar error 行 → sidecar-error，保留原始 code', async () => {
  await assert.rejects(runFake('error-record'), (error: unknown) => {
    assertErrorCode(error, 'bio-3dm-native-sidecar-error')
    assert.equal(error.details?.['sidecarCode'], 'read-failed')
    assert.match(error.message, /不是 3dm/)
    return true
  })
})

test('失败：非零退出码（无 error 行）→ exit，message 带 stderr', async () => {
  await assert.rejects(runFake('stderr-exit'), (error: unknown) => {
    assertErrorCode(error, 'bio-3dm-native-exit')
    assert.match(error.message, /退出码 3/)
    assert.match(error.message, /boom/)
    return true
  })
})

test('失败：超时 → timeout，并强制结束子进程', async () => {
  await assert.rejects(
    runFake('timeout', { timeoutMs: 300 }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-timeout')
      assert.match(error.message, /300 ms/)
      return true
    },
  )
})

test('失败：缺 done / 缺 header / done 后有记录 / 非对象行 / 未知类型 → protocol', async () => {
  for (const mode of ['no-done', 'no-header', 'done-after', 'non-object-line', 'unknown-type']) {
    await assert.rejects(runFake(mode), (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-protocol')
      return true
    })
  }
})

test('失败：路径不存在 / 不是文件 / 空文件 → invalid-path', async () => {
  await assert.rejects(
    import3dmFromPath(join(tempDir, 'missing.3dm'), {
      pythonPath: process.execPath,
      sidecarPath: FAKE_SIDECAR,
    }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-invalid-path')
      return true
    },
  )
  await assert.rejects(
    import3dmFromPath(tempDir, {
      pythonPath: process.execPath,
      sidecarPath: FAKE_SIDECAR,
    }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-invalid-path')
      return true
    },
  )
  const emptyFile = join(tempDir, 'empty.3dm')
  writeFileSync(emptyFile, '')
  await assert.rejects(
    import3dmFromPath(emptyFile, {
      pythonPath: process.execPath,
      sidecarPath: FAKE_SIDECAR,
    }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-invalid-path')
      return true
    },
  )
  await assert.rejects(
    import3dmFromPath('', { pythonPath: process.execPath, sidecarPath: FAKE_SIDECAR }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-invalid-path')
      return true
    },
  )
})

test('探测：sidecar 脚本不存在时 available=false 且原因可读', async () => {
  const availability = await probeNative3dm({
    sidecarPath: join(tempDir, 'missing-sidecar.py'),
  })
  assert.equal(availability.available, false)
  assert.match(availability.reason ?? '', /sidecar 脚本不存在/)
})

test('失败：缺少 done 时不会返回半成品文档', async () => {
  let document: ArchDocument | undefined
  try {
    const result = await runFake('no-done')
    document = result.document
  } catch (error) {
    assertErrorCode(error, 'bio-3dm-native-protocol')
  }
  assert.equal(document, undefined)
})

/* ───────────────────────── R7 源参数域 ───────────────────────── */

test('R7：sourceDomain 与类型自然域不同时写入 parameterization', async () => {
  const result = await runFake('curve-domains')
  const line = result.document.objects[0]
  assert.equal(line?.kind, 'line')
  if (line === undefined || line.kind !== 'line') return
  assert.deepEqual(line.parameterization?.domain, [2, 5])

  const polyline = result.document.objects[1]
  assert.equal(polyline?.kind, 'polyline')
  if (polyline === undefined || polyline.kind !== 'polyline') return
  assert.deepEqual(polyline.parameterization?.domain, [0, 2])

  // 与自然域相同不落键（普通导入的字节不变）。
  const natural = result.document.objects[2]
  assert.equal(natural?.kind, 'line')
  if (natural === undefined || natural.kind !== 'line') return
  assert.equal(natural.parameterization, undefined)
})
