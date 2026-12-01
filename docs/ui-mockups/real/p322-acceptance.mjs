/**
 * P322 真机验收：**native / IO 资源放大与 DoS 修复**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p322/bin/bio-occt-sidecar \
 *     node docs/ui-mockups/real/p322-acceptance.mjs
 *
 * 分两段：
 *
 * ① **纯函数/契约**（不需要 native binary，全部在这个进程里跑真实解析器）：
 *    - glTF 负/小数 `byteLength` 在解析前拒绝；菱形 DAG 的全局展开预算；
 *      MODE_POINTS/顶点/对象预算；正常点云文件仍能导入；
 *    - PLY 0 属性自定义 element 不按 count 空转；十亿级 count 在头解析拒绝；
 *      正常 PLY 往返不受影响；
 *    - 3dm 64 MiB 导入口径：正常文件往返成功、超限文件在 rhino3dm 解析前拒绝；
 *    - bio-geo 文档校验拒绝 Float32 NaN/Infinity；
 *    - `export-dxf` 未知 units 显式抛错（不静默按 m），m/mm 正常；
 *    - 协议/文档静态契约（disposeSurface/disposeShape、STL 900k 上限）。
 *
 * ② **真机 sidecar**（需要 `BIO_OCCT_NATIVE_BIN`，没有则逐项 SKIP，不冒充通过）：
 *    - 握手暴露 disposeSurface/disposeShape 与 maxStlExportTriangles；
 *    - 正常箱体：网格化、BREP 导出→导入、STL 导出 12 三角、base64 自洽；
 *    - importBody 的 base64 在**解码前**按 16 MiB 拒绝（错误原文含"解码上界"）；
 *    - exportBody STL 三角上限：`maxTriangles=6` 明确报"导出上限 6"，
 *      `900001` 被协议上限拒绝；
 *    - 64 MiB + 1 的无换行超长行被有界读取丢弃，同一进程随后仍能正常应答；
 *    - disposeSurface/disposeShape 真实释放句柄（幂等、旧句柄失效）；
 *    - 客户端 start→restart→close 生命周期状态机（真实进程，无残留）。
 *
 * 断言 ≥ 20；日志写 p322-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  BIO_3DM_MAX_IMPORT_BYTES,
  Bio3dmError,
  export3dm,
  import3dm,
} from '../../../packages/bio-3dm/src/index.ts'
import {
  emptyArchDocument,
  encodeMesh,
  validateArchDocument,
} from '../../../packages/bio-geo/src/index.ts'
import { BioGltfError, importGltf } from '../../../packages/bio-gltf/src/index.ts'
import { buildMeshData, parsePly, writePly } from '../../../packages/bio-mesh/src/index.ts'
import {
  NATIVE_SIDECAR_MAX_STL_EXPORT_TRIANGLES,
  NATIVE_SIDECAR_METHODS,
  NativeOcctSidecar,
  isNativeOcctSidecarError,
} from '../../../packages/bio-occt-native/src/index.ts'
import { documentToDraftJson } from '../../../packages/bio-struct-from-draft/src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const LOG_PATH = resolve(HERE, 'p322-verify-log.txt')
const DOC_PATH = resolve(REPO, 'docs/native-occt-sidecar.md')
const BIN = process.env['BIO_OCCT_NATIVE_BIN']
const nativeAvailable = typeof BIN === 'string' && BIN.trim() !== '' && existsSync(BIN.trim())
const nativeBin = nativeAvailable ? BIN.trim() : ''

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  const pass = condition === true
  checks.push({ label, pass, detail })
  note(`${pass ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return pass
}
const skip = (label, reason) => {
  checks.push({ label, pass: false, skipped: true, detail: reason })
  note(`SKIP ${label}：${reason}`)
}
const errorText = (error) => {
  if (error instanceof Error) return error.message
  if (error !== null && typeof error === 'object' && typeof error.message === 'string') {
    return error.message
  }
  return String(error)
}

/* ────────────────────────── ① 纯函数 / 契约 ────────────────────────── */

note('── ① 纯函数 / 契约（真实解析器，不依赖 native binary）──')

expect(
  NATIVE_SIDECAR_METHODS.includes('disposeSurface') &&
    NATIVE_SIDECAR_METHODS.includes('disposeShape'),
  '协议方法表含 disposeSurface / disposeShape',
  NATIVE_SIDECAR_METHODS.filter((method) => method.startsWith('dispose')).join(' / '),
)
expect(
  NATIVE_SIDECAR_MAX_STL_EXPORT_TRIANGLES === 900_000,
  '客户端 STL 三角上限与 sidecar 常量一致（900,000）',
  String(NATIVE_SIDECAR_MAX_STL_EXPORT_TRIANGLES),
)

const sidecarDoc = readFileSync(DOC_PATH, 'utf8')
expect(
  sidecarDoc.includes('disposeSurface') &&
    sidecarDoc.includes('900,000') &&
    sidecarDoc.includes('16 MiB'),
  'sidecar 文档记录新方法、STL 上限与 importBody 16 MiB 口径',
)

/* 3dm：大小上限 + 正常往返。 */
expect(
  BIO_3DM_MAX_IMPORT_BYTES === 64 * 1024 * 1024,
  'bio-3dm 导入上限为 64 MiB',
  String(BIO_3DM_MAX_IMPORT_BYTES),
)
const oversized3dm = new Uint8Array(BIO_3DM_MAX_IMPORT_BYTES + 1)
const oversized3dmError = (() => {
  try {
    import3dm(oversized3dm)
    return undefined
  } catch (error) {
    return error
  }
})()
expect(
  oversized3dmError instanceof Bio3dmError &&
    oversized3dmError.code === 'bio-3dm-invalid' &&
    errorText(oversized3dmError).includes('超过导入上限'),
  '3dm 超限文件在 rhino3dm 解析前拒绝（错误原文）',
  errorText(oversized3dmError),
)
oversized3dm.fill(0)

const pointDocument = emptyArchDocument()
pointDocument.counters = { ...pointDocument.counters, point: 1 }
pointDocument.objects = [{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [1, 2, 3] }]
const exported3dm = export3dm(pointDocument)
const imported3dm = import3dm(exported3dm.bytes)
expect(
  imported3dm.document.objects.length === 1 &&
    imported3dm.document.objects[0]?.kind === 'point',
  '正常 3dm 往返仍可用（点对象保留）',
  `${exported3dm.bytes.length} B`,
)

/* glTF：负 byteLength / DAG 预算 / 正常点云。 */
const jsonGltf = (value) =>
  new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, ...value }))
const negativeByteLength = (() => {
  try {
    importGltf(
      jsonGltf({
        buffers: [{ byteLength: -1, uri: 'data:application/octet-stream;base64,AAAA' }],
      }),
    )
    return undefined
  } catch (error) {
    return error
  }
})()
expect(
  negativeByteLength instanceof BioGltfError &&
    negativeByteLength.message.includes('byteLength') &&
    negativeByteLength.message.includes('非负整数'),
  'glTF 负 byteLength 在解析前拒绝（错误原文）',
  errorText(negativeByteLength),
)

const dagNodes = Array.from({ length: 65 }, (_, index) =>
  index < 64 ? { children: [index + 1, index + 1] } : {},
)
const dagImport = importGltf(jsonGltf({ scene: 0, scenes: [{ nodes: [0] }], nodes: dagNodes }))
expect(
  dagImport.warnings.some((warning) => warning.includes('展开次数达到全局上限')) &&
    dagImport.document.objects.length === 0,
  'glTF 菱形 DAG 命中全局展开预算（不再指数递归）',
  dagImport.warnings.join('；'),
)

const pointPositions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0])
const normalGltf = jsonGltf({
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pointPositions.byteLength }],
  buffers: [
    {
      byteLength: pointPositions.byteLength,
      uri: `data:application/octet-stream;base64,${Buffer.from(pointPositions.buffer).toString('base64')}`,
    },
  ],
})
const normalGltfImport = importGltf(normalGltf)
expect(
  normalGltfImport.document.objects.length === 3 &&
    normalGltfImport.warnings.length === 0,
  '正常 glTF 点云仍导入 3 个点、零告警',
)

/* PLY：0 属性 element / count 上限 / 正常往返。 */
const zeroPropertyPly = [
  'ply',
  'format ascii 1.0',
  'element custom 10000000',
  'element vertex 3',
  'property float x',
  'property float y',
  'property float z',
  'element face 1',
  'property list uchar int vertex_indices',
  'end_header',
  '0 0 0',
  '1 0 0',
  '0 1 0',
  '3 0 1 2',
  '',
].join('\n')
const startedZeroProperty = Date.now()
const zeroPropertyMesh = parsePly(new TextEncoder().encode(zeroPropertyPly))
expect(
  zeroPropertyMesh.positions.length / 3 === 3 &&
    zeroPropertyMesh.indices.length / 3 === 1 &&
    Date.now() - startedZeroProperty < 2_000,
  'PLY 0 属性 element（10,000,000 行）直接跳过，不空转',
  `${Date.now() - startedZeroProperty} ms`,
)

const hugeCountPly = (() => {
  try {
    parsePly(
      new TextEncoder().encode(
        ['ply', 'format ascii 1.0', 'element custom 1000000000', 'end_header', ''].join('\n'),
      ),
    )
    return undefined
  } catch (error) {
    return error
  }
})()
expect(
  hugeCountPly !== undefined &&
    hugeCountPly.code === 'mesh-operation-failed' &&
    errorText(hugeCountPly).includes('超过上限'),
  'PLY 十亿级 element count 在头解析明确拒绝',
  errorText(hugeCountPly),
)

const triangleMesh = buildMeshData([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2])
const plyRoundtrip = parsePly(new TextEncoder().encode(writePly(triangleMesh)))
expect(
  plyRoundtrip.positions.length === 9 && plyRoundtrip.indices.length === 3,
  '正常 PLY 写→读往返不受上限影响',
)

/* bio-geo：Float32 NaN/Infinity 拒绝。 */
const badPositions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
badPositions[4] = Number.NaN
const encodedBad = encodeMesh(badPositions, new Uint32Array([0, 1, 2]))
const nanDocument = {
  ...emptyArchDocument(),
  counters: { point: 0, curve: 0, surface: 0, mesh: 1, annotation: 0, block: 0, layer: 1 },
  objects: [{ kind: 'mesh', id: 'ms-1', layerId: 'ly-1', ...encodedBad }],
}
const nanIssues = validateArchDocument(nanDocument)
expect(
  nanIssues.some(
    (issue) => issue.code === 'geo-mesh-invalid' && issue.message.includes('NaN/Infinity'),
  ),
  'bio-geo 文档校验拒绝网格 Float32 NaN',
  nanIssues[0]?.message,
)

/* export-dxf：未知单位显式错误。 */
const unknownUnitsError = (() => {
  try {
    documentToDraftJson({}, { units: 'cm' })
    return undefined
  } catch (error) {
    return error
  }
})()
expect(
  unknownUnitsError instanceof Error &&
    unknownUnitsError.message.includes('units') &&
    unknownUnitsError.message.includes('只支持'),
  'export-dxf 未知 units 显式抛错（不静默按 m）',
  errorText(unknownUnitsError),
)
expect(
  documentToDraftJson({}, { units: 'mm' }).stats.entities === 0,
  'export-dxf 合法 units=mm 正常返回空计划',
)

/* ────────────────────────── ② 真机 sidecar ────────────────────────── */

note('')
note('── ② 真机 sidecar（BIO_OCCT_NATIVE_BIN）──')

if (!nativeAvailable) {
  for (const label of [
    '握手暴露 dispose 能力与 STL/单行上限',
    '正常箱体：网格化 / BREP 往返 / STL 12 三角',
    'importBody base64 解码前按 16 MiB 拒绝',
    'STL maxTriangles=6 → 明确超限错误',
    'STL maxTriangles=900001 → 协议上限拒绝',
    '64 MiB 超长行被有界读取，随后仍能应答',
    'disposeSurface / disposeShape 真实释放且幂等',
    '客户端 start→restart→close 生命周期',
  ]) {
    skip(label, '未设置 BIO_OCCT_NATIVE_BIN（或文件不存在）')
  }
} else {
  const child = spawn(nativeBin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
  let buffer = ''
  let stderr = ''
  const waiting = []
  const queued = []
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      let message
      try {
        message = JSON.parse(line)
      } catch {
        message = { parseError: line.slice(0, 80) }
      }
      if (waiting.length > 0) waiting.shift()(message)
      else queued.push(message)
      newline = buffer.indexOf('\n')
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const nextMessage = (timeoutMs = 120_000) =>
    new Promise((resolveMessage, rejectMessage) => {
      if (queued.length > 0) {
        resolveMessage(queued.shift())
        return
      }
      const timer = setTimeout(
        () => rejectMessage(new Error(`等待 sidecar 应答超时；stderr=${stderr.slice(-300)}`)),
        timeoutMs,
      )
      waiting.push((message) => {
        clearTimeout(timer)
        resolveMessage(message)
      })
    })
  let sequence = 0
  const request = async (method, params = {}, timeoutMs) => {
    const id = ++sequence
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
    const message = await nextMessage(timeoutMs)
    if (message.id !== id) {
      throw new Error(`sidecar 应答 id 不匹配：${JSON.stringify(message).slice(0, 160)}`)
    }
    return message
  }

  try {
    const handshake = await request('handshake')
    const capabilities = handshake.result?.capabilities ?? {}
    const limits = handshake.result?.limits ?? {}
    expect(
      capabilities.disposeSurface === true &&
        capabilities.disposeShape === true &&
        limits.maxStlExportTriangles === 900_000 &&
        limits.maxLineChars === 64 * 1024 * 1024,
      '握手暴露 disposeSurface/disposeShape、maxStlExportTriangles=900000、maxLineChars=64Mi',
      JSON.stringify({ disposeSurface: capabilities.disposeSurface, disposeShape: capabilities.disposeShape, maxStlExportTriangles: limits.maxStlExportTriangles, maxLineChars: limits.maxLineChars }),
    )

    const createdSession = await request('createSession')
    const sessionId = createdSession.result?.sessionId
    expect(typeof sessionId === 'string' && sessionId.length > 0, 'createSession 正常', sessionId)

    const body = await request('createBody', { sessionId, kind: 'box', size: [1, 1, 1] })
    const bodyId = body.result?.bodyId
    expect(
      body.result?.faceCount === 6 && Math.abs((body.result?.mass?.volume ?? 0) - 1) < 1e-9,
      '正常箱体：6 面、体积 1',
    )

    const tessellated = await request('tessellateBody', { sessionId, bodyId })
    expect(
      tessellated.result?.triangleCount >= 12 &&
        tessellated.result?.mesh?.indices?.length === tessellated.result.triangleCount * 3,
      '正常箱体网格化：三角形与索引自洽',
      String(tessellated.result?.triangleCount),
    )

    const exportedBrep = await request('exportBody', { sessionId, bodyId, format: 'brep' })
    const importedBody = await request('importBody', {
      sessionId,
      format: 'brep',
      bytesBase64: exportedBrep.result?.bytesBase64,
    })
    expect(
      importedBody.result?.faceCount === 6 &&
        Math.abs((importedBody.result?.mass?.volume ?? 0) - 1) < 1e-9,
      '正常 BREP 导出→导入往返：6 面、体积 1',
    )

    const exportedStl = await request('exportBody', { sessionId, bodyId, format: 'stl' })
    const stlBytes = Buffer.from(exportedStl.result?.bytesBase64 ?? '', 'base64')
    expect(
      exportedStl.result?.byteLength === stlBytes.length &&
        (stlBytes.length - 84) / 50 === 12,
      '正常 STL 导出：12 三角、byteLength 与 base64 解码一致',
      `${stlBytes.length} B`,
    )

    const oversizedBase64 = 'A'.repeat(Math.ceil((16 * 1024 * 1024 * 4) / 3) + 16)
    const oversizedImport = await request(
      'importBody',
      { sessionId, format: 'brep', bytesBase64: oversizedBase64 },
      60_000,
    )
    expect(
      oversizedImport.error?.code === 'sidecar-limit-exceeded' &&
        oversizedImport.error?.message?.includes('解码上界'),
      'importBody 超 16 MiB：解码前以"解码上界"拒绝（错误原文）',
      oversizedImport.error?.message,
    )

    const stlCapped = await request('exportBody', {
      sessionId,
      bodyId,
      format: 'stl',
      maxTriangles: 6,
    })
    expect(
      stlCapped.error?.code === 'sidecar-limit-exceeded' &&
        stlCapped.error?.message?.includes('导出上限 6'),
      'STL 三角上限：maxTriangles=6 明确报"导出上限 6"（错误原文）',
      stlCapped.error?.message,
    )

    const stlTooHigh = await request('exportBody', {
      sessionId,
      bodyId,
      format: 'stl',
      maxTriangles: 900_001,
    })
    expect(
      stlTooHigh.error?.code === 'sidecar-invalid-parameter' &&
        stlTooHigh.error?.message?.includes('900000'),
      'STL maxTriangles 不能高于协议上限 900000（错误原文）',
      stlTooHigh.error?.message,
    )

    // 64 MiB + 1 的超长行：有界读取丢弃到行尾，进程不退出、内存不随行长增长。
    const longLine = 'x'.repeat(64 * 1024 * 1024 + 1)
    const longLineStarted = Date.now()
    child.stdin.write(`${longLine}\n`)
    const longLineResponse = await nextMessage(60_000)
    const statusAfterLongLine = await request('status')
    expect(
      longLineResponse.error?.code === 'sidecar-limit-exceeded' &&
        statusAfterLongLine.ok === true,
      '64 MiB + 1 超长行：明确报上限，随后同进程仍能应答 status',
      `${Date.now() - longLineStarted} ms`,
    )

    const surface = await request('createBsplineSurface', {
      sessionId,
      poles: [
        [
          [0, 0, 0],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 1],
        ],
      ],
    })
    const surfaceId = surface.result?.surfaceId
    const face = await request('rebuildFace', { sessionId, surfaceId })
    const disposedShape = await request('disposeShape', {
      sessionId,
      shapeId: face.result?.shapeId,
    })
    const disposedShapeAgain = await request('disposeShape', {
      sessionId,
      shapeId: face.result?.shapeId,
    })
    const disposedSurface = await request('disposeSurface', { sessionId, surfaceId })
    const disposedSurfaceAgain = await request('disposeSurface', { sessionId, surfaceId })
    const surfaceAfterDispose = await request('readSurfaceControlNet', {
      sessionId,
      surfaceId,
    })
    expect(
      disposedShape.result?.disposed === true &&
        disposedShapeAgain.result?.disposed === false &&
        disposedSurface.result?.disposed === true &&
        disposedSurfaceAgain.result?.disposed === false &&
        surfaceAfterDispose.error?.code === 'sidecar-shape-not-found',
      'disposeSurface / disposeShape 真实释放句柄：幂等且旧句柄失效',
      surfaceAfterDispose.error?.message,
    )

    const shutdown = await request('shutdown')
    expect(shutdown.result?.ok === true, 'shutdown 正常应答')
  } finally {
    child.kill('SIGKILL')
  }

  // 客户端生命周期（真实进程）：start → restart → close，终态 closed、无 pid。
  const client = new NativeOcctSidecar({ binPath: nativeBin, startupTimeoutMs: 15_000 })
  try {
    const states = [client.state]
    await client.start()
    states.push(client.state)
    const firstPid = client.pid
    await client.restart()
    states.push(client.state)
    const secondPid = client.pid
    await client.close()
    states.push(client.state)
    expect(
      states.join('→') === 'idle→starting→running→closed' ||
        (states[0] === 'idle' && states[1] === 'running' && states[2] === 'running' && states[3] === 'closed'),
      '客户端状态机：start→running、restart 仍 running、close→closed',
      states.join('→'),
    )
    expect(
      typeof firstPid === 'number' && typeof secondPid === 'number' && firstPid !== secondPid,
      'restart 真正换了 sidecar 进程',
      `${String(firstPid)} → ${String(secondPid)}`,
    )
    expect(client.started === false && client.pid === undefined, 'close 后无残留进程')
  } finally {
    await client.close().catch(() => undefined)
  }
}

/* ───────────────────────────── 汇总 / 日志 ───────────────────────────── */

const failed = checks.filter((check) => check.pass !== true && check.skipped !== true)
const skippedCount = checks.filter((check) => check.skipped === true).length
const summary = [
  `P322 真机验收：${checks.length - skippedCount - failed.length}/${checks.length - skippedCount} PASS，` +
    `${failed.length} FAIL，${skippedCount} SKIP`,
  `native binary：${nativeAvailable ? nativeBin : '（未提供）'}`,
]
note('')
for (const line of summary) note(line)
if (failed.length > 0) {
  note('失败项：')
  for (const check of failed) note(`  - ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
}
writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
if (failed.length > 0) process.exitCode = 1
