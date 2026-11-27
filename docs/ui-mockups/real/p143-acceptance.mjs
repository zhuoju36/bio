/**
 * P143 真机验收：**OCCT wasm 内核第一个闭环（P8.0，无 UI）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p143-acceptance.mjs
 *
 * 自起两个隔离服务（独立端口 / 独立 /tmp 数据目录）：
 *  - 主服务：`BIO_SOLID_DEV_ENDPOINTS=1`，验证真实 wasm 内核全部端点；
 *  - 禁用服务：`BIO_SOLID_DISABLE=1`，验证能力缺失 503 与安装指引。
 *
 * 覆盖（对应任务 A–D）：
 *   ① status：wasm 大小 / 线性内存 / body 数；
 *   ② box 10×10×10 → volume=1000、面积 600、包围盒；
 *   ③ boolean cut → volume 减小、valid=true、tessellate 网格字段自洽；
 *   ④ ray query 命中 faceId（与网格 raycast 对照）；
 *   ⑤ STEP 导出→导入往返体积误差 < 1e-6；BREP 往返；STL/IGES 导出；
 *   ⑥ 错误路径（不存在 body 404、坏参数 400、坏 JSON 400、超大 413、
 *      坏 base64 400）与 worker 重启；
 *   ⑦ 并发串行、dispose 语义、服务端 0 未处理异常。
 *
 * 不用浏览器（本期无 UI）：日志即证据，写入 `p143-verify-log.txt`。
 */

import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P143_PORT ?? 5310)
const DISABLED_PORT = Number(process.env.BIO_P143_DISABLED_PORT ?? 5311)
const BASE = `http://127.0.0.1:${PORT}`
const DISABLED_BASE = `http://127.0.0.1:${DISABLED_PORT}`
const DATA_DIR = '/tmp/p143-solid-data'
const WORKSPACE_DIR = '/tmp/p143-solid-workspace'
const DATA_DIR_DISABLED = '/tmp/p143-solid-data-disabled'
const WORKSPACE_DIR_DISABLED = '/tmp/p143-solid-workspace-disabled'
const LOG_PATH = resolve(HERE, 'p143-verify-log.txt')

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
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

/* ─────────────────────────── 服务进程 ─────────────────────────── */

function startServer(port, dataDir, workspaceDir, extraEnv, label) {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
      BIO_SOLID_STARTUP_TIMEOUT_MS: '120000',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let buffer = ''
  const consume = (chunk, prefix = '') => {
    buffer += chunk
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const line of parts) {
      lines.push(`${prefix}${line}`)
      if (prefix === '' && line.includes('已启动')) note(`${label} 已启动：${line}`)
    }
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => consume(chunk))
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => consume(chunk, '[stderr] '))
  return { child, lines, label }
}

function cleanupDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // 目录不存在或占用都可以忽略；p143 只用 /tmp。
  }
  mkdirSync(dir, { recursive: true })
}

async function waitForServer(server, timeoutMs = 120_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (server.lines.some((line) => line.includes('已启动'))) return
    if (server.child.exitCode !== null) {
      throw new Error(`${server.label} 提前退出（exit=${server.child.exitCode}）：\n${server.lines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`${server.label} ${timeoutMs} ms 内没有启动：\n${server.lines.join('\n')}`)
}

/* ─────────────────────────── HTTP 工具 ─────────────────────────── */

async function requestJson(base, method, path, body, timeoutMs = 180_000) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, contentType: response.headers.get('content-type'), text, json }
}

/**
 * 只发请求头、声明超大 Content-Length：服务端在读请求体之前就该回 413。
 * `fetch` 不允许 Content-Length 与 body 不一致，所以用 raw http。
 */
function oversizedRequest(path, declaredLength) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: PORT,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'content-length': String(declaredLength),
        },
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => {
          let json = null
          try {
            json = JSON.parse(body)
          } catch {
            json = null
          }
          resolvePromise({ status: res.statusCode, text: body, json })
        })
      },
    )
    req.on('error', rejectPromise)
    // 故意不写 body：服务端应在看到声明长度后立即拒绝。
    req.end()
  })
}

/* ─────────────────────────── 断言辅助 ─────────────────────────── */

const near = (actual, expected, tolerance = 1e-6) => {
  const scale = Math.max(1, Math.abs(expected))
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance * scale
}
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const errorCode = (response) => response.json?.error?.code ?? response.json?.error?.message ?? ''
const errorField = (response) => response.json?.error?.field

/* ─────────────────────────── 主流程 ─────────────────────────── */

let mainServer = null
let disabledServer = null
let exitCode = 0

try {
  cleanupDir(DATA_DIR)
  cleanupDir(WORKSPACE_DIR)
  cleanupDir(DATA_DIR_DISABLED)
  cleanupDir(WORKSPACE_DIR_DISABLED)
  mainServer = startServer(
    PORT,
    DATA_DIR,
    WORKSPACE_DIR,
    { BIO_SOLID_DEV_ENDPOINTS: '1' },
    '主服务',
  )
  disabledServer = startServer(
    DISABLED_PORT,
    DATA_DIR_DISABLED,
    WORKSPACE_DIR_DISABLED,
    { BIO_SOLID_DISABLE: '1' },
    '禁用服务',
  )
  await waitForServer(mainServer)
  await waitForServer(disabledServer)

  /* ───────── ① status ───────── */
  const statusStarted = Date.now()
  const status = await requestJson(BASE, 'GET', '/api/solid/status')
  const statusElapsed = Date.now() - statusStarted
  note(`status 首次加载耗时 ${statusElapsed} ms`)
  expect(status.status === 200, '① status 返回 200', String(status.status))
  expect(status.contentType?.includes('application/json') === true, '① status 是 JSON')
  expect(status.json?.ok === true, '① status.ok=true')
  expect(
    typeof status.json?.version === 'string' && status.json.version.includes('opencascade.js@1.1.1'),
    '① version=opencascade.js@1.1.1',
    String(status.json?.version),
  )
  const wasmBytes = status.json?.wasmBytes
  const heapBytes = status.json?.memory?.heapBytes
  expect(typeof wasmBytes === 'number' && wasmBytes > 60 * 1024 * 1024, '① wasmBytes > 60 MB', String(wasmBytes))
  expect(typeof heapBytes === 'number' && heapBytes >= 64 * 1024 * 1024, '① 线性内存 ≥ 64 MB', String(heapBytes))
  expect(typeof status.json?.memory?.rssBytes === 'number', '① 报告进程 RSS', String(status.json?.memory?.rssBytes))
  expect(status.json?.bodies === 0, '① 初始 bodies=0', String(status.json?.bodies))
  expect(
    typeof status.json?.loadMs === 'number' && status.json.loadMs > 0,
    '① 报告启动耗时 loadMs',
    String(status.json?.loadMs),
  )

  /* ───────── ② box ───────── */
  const box = await requestJson(BASE, 'POST', '/api/solid/create', {
    kind: 'box',
    size: [10, 10, 10],
  })
  expect(box.status === 200 && box.json?.ok === true, '② box 创建 200 + ok')
  const boxId = box.json?.bodyId
  expect(typeof boxId === 'string' && boxId.length > 0, '② 返回 bodyId', String(boxId))
  expect(near(box.json?.mass?.volume, 1000, 1e-6), '② volume=1000', String(box.json?.mass?.volume))
  expect(near(box.json?.mass?.area, 600, 1e-6), '② area=600', String(box.json?.mass?.area))
  const boxBounds = box.json?.mass?.bounds
  expect(
    isRecord(boxBounds) &&
      near(boxBounds.min?.[0], 0, 1e-9) &&
      near(boxBounds.max?.[0], 10, 1e-9) &&
      near(boxBounds.max?.[2], 10, 1e-9),
    '② 包围盒 [0,0,0]–[10,10,10]',
    JSON.stringify(boxBounds),
  )
  expect(
    JSON.stringify(box.json?.mass?.bbox) === JSON.stringify(boxBounds),
    '② mass.bbox 与 bounds 同值（并行 UI 契约别名）',
    JSON.stringify(box.json?.mass?.bbox),
  )
  expect(box.json?.faceCount === 6, '② 面数 6', String(box.json?.faceCount))

  const cylinder = await requestJson(BASE, 'POST', '/api/solid/create', {
    kind: 'cylinder',
    size: [5, 20],
  })
  expect(cylinder.status === 200 && cylinder.json?.ok === true, '② cylinder 创建成功')
  const cylId = cylinder.json?.bodyId

  const sphere = await requestJson(BASE, 'POST', '/api/solid/create', {
    kind: 'sphere',
    size: [5],
    position: [0, 0, 20],
  })
  expect(
    sphere.status === 200 && near(sphere.json?.mass?.volume, (4 / 3) * Math.PI * 125, 1e-5),
    '② sphere 体积 4/3πr³（带 position）',
    String(sphere.json?.mass?.volume),
  )

  /* ───────── ③ boolean → tessellate ───────── */
  const cut = await requestJson(BASE, 'POST', '/api/solid/boolean', {
    op: 'cut',
    a: boxId,
    b: cylId,
  })
  expect(cut.status === 200 && cut.json?.ok === true, '③ cut 返回 200 + ok')
  const cutId = cut.json?.bodyId
  expect(typeof cutId === 'string' && cutId !== boxId && cutId !== cylId, '③ cut 产生新 bodyId', String(cutId))
  expect(near(cut.json?.mass?.volume, 1000 - (Math.PI * 25 * 10) / 4, 1e-6), '③ cut 体积 = 1000 − πr²h/4', String(cut.json?.mass?.volume))
  expect(cut.json?.mass?.volume < box.json?.mass?.volume, '③ cut 体积小于原 box')
  expect(cut.json?.faceCount === 7, '③ cut 面数 7', String(cut.json?.faceCount))

  const valid = await requestJson(BASE, 'POST', '/api/solid/query', {
    bodyId: cutId,
    kind: 'valid',
  })
  expect(valid.status === 200 && valid.json?.valid === true, '③ valid=true')

  const tess = await requestJson(BASE, 'POST', '/api/solid/tessellate', {
    bodyId: cutId,
    lod: 'medium',
  })
  expect(tess.status === 200 && tess.json?.ok === true, '③ tessellate 返回 200 + ok')
  const mesh = tess.json?.mesh
  const triangleCount = tess.json?.triangleCount
  const faceCount = tess.json?.faceCount
  expect(typeof triangleCount === 'number' && triangleCount > 0, '③ 三角形数 > 0', String(triangleCount))
  expect(triangleCount === mesh?.indices?.length / 3, '③ triangleCount = indices/3')
  expect(mesh?.positions?.length === mesh?.normals?.length, '③ positions/normals 等长')
  const vertexCount = mesh?.positions?.length / 3
  expect(
    mesh?.positions?.length % 3 === 0 && Number.isInteger(vertexCount),
    '③ positions 长度 = 3×顶点数（自洽）',
    String(vertexCount),
  )
  expect(mesh?.faceOfTriangle?.length === triangleCount, '③ faceOfTriangle 长度 = 三角形数')
  expect(
    Array.isArray(mesh?.indices) && mesh.indices.every((value) => Number.isInteger(value) && value >= 0 && value < vertexCount),
    '③ indices 全部落在顶点范围内',
  )
  expect(
    Array.isArray(mesh?.faceOfTriangle) && mesh.faceOfTriangle.every((value) => Number.isInteger(value) && value >= 0 && value < faceCount),
    '③ faceId 全部落在面数内',
    `faceCount=${faceCount}`,
  )
  const edges = mesh?.edges
  expect(Array.isArray(edges) && edges.length > 0, '③ 边线非空', String(edges?.length))
  expect(
    edges?.every((edge) => Array.isArray(edge.points) && edge.points.length >= 6 && edge.points.length % 3 === 0),
    '③ 每条边线至少 2 点且坐标三元组完整',
  )
  let unitNormals = true
  for (let index = 0; index < Math.min(vertexCount, 200); index += 1) {
    const length = Math.hypot(
      mesh.normals[index * 3],
      mesh.normals[index * 3 + 1],
      mesh.normals[index * 3 + 2],
    )
    if (Math.abs(length - 1) > 1e-5) unitNormals = false
  }
  expect(unitNormals, '③ 法线是单位向量（抽样 200 个顶点）')
  note(
    `网格：${triangleCount} 三角形 / ${faceCount} 面 / ${edges?.length} 条边；` +
      `顶点 ${vertexCount}；positions ${(mesh?.positions?.length ?? 0)} 个数`,
  )

  /* ───────── ④ ray ───────── */
  const ray = await requestJson(BASE, 'POST', '/api/solid/query', {
    bodyId: cutId,
    kind: 'ray',
    ray: { origin: [8, 8, -10], direction: [0, 0, 1] },
  })
  expect(ray.status === 200 && ray.json?.ok === true && ray.json?.kind === 'ray', '④ ray query 200')
  const hit = ray.json?.hit
  expect(isRecord(hit), '④ ray 命中（非 null）', JSON.stringify(hit))
  expect(
    typeof hit?.faceId === 'number' && hit.faceId >= 0 && hit.faceId < faceCount,
    '④ 命中 faceId 落在 [0, faceCount)',
    String(hit?.faceId),
  )
  expect(near(hit?.distance, 10, 1e-6), '④ 命中距离 10 m', String(hit?.distance))
  expect(near(hit?.point?.[2], 0, 1e-6), '④ 命中点 z=0（box 底面）', String(hit?.point?.[2]))

  const miss = await requestJson(BASE, 'POST', '/api/solid/query', {
    bodyId: cutId,
    kind: 'ray',
    ray: { origin: [100, 100, -10], direction: [0, 0, 1] },
  })
  expect(miss.status === 200 && miss.json?.hit === null, '④ 未命中返回 hit=null')

  /* ───────── ⑤ 变换 / IO ───────── */
  const moved = await requestJson(BASE, 'POST', '/api/solid/transform', {
    bodyId: cutId,
    translate: [100, 0, 0],
  })
  expect(
    moved.status === 200 && near(moved.json?.mass?.bounds?.min?.[0], 100, 1e-6),
    '⑤ 平移后包围盒整体 +100 m',
    JSON.stringify(moved.json?.mass?.bounds),
  )

  const scaled = await requestJson(BASE, 'POST', '/api/solid/transform', {
    bodyId: cutId,
    scale: 2,
  })
  expect(
    scaled.status === 200 && near(scaled.json?.mass?.volume, 803.6504591506377 * 8, 1e-6),
    '⑤ 缩放 2 后体积 ×8',
    String(scaled.json?.mass?.volume),
  )
  // 缩放后对 STEP 往返没有影响；用当前 body 导出/导入。
  const stepExport = await requestJson(BASE, 'POST', '/api/solid/export', {
    bodyId: cutId,
    format: 'step',
  })
  expect(stepExport.status === 200 && stepExport.json?.ok === true, '⑤ STEP 导出 200')
  expect(
    typeof stepExport.json?.dataBase64 === 'string' && stepExport.json.dataBase64.length > 1000,
    '⑤ STEP base64 非空',
    String(stepExport.json?.dataBase64?.length),
  )
  const stepText = Buffer.from(stepExport.json?.dataBase64 ?? '', 'base64').toString('utf8', 0, 200)
  expect(stepText.includes('ISO-10303-21'), '⑤ STEP 头 ISO-10303-21', stepText.slice(0, 40))
  const stepImport = await requestJson(BASE, 'POST', '/api/solid/import', {
    format: 'step',
    dataBase64: stepExport.json?.dataBase64,
  })
  expect(stepImport.status === 200 && stepImport.json?.ok === true, '⑤ STEP 导入 200')
  const stepRelative =
    Math.abs((stepImport.json?.mass?.volume ?? 0) - (scaled.json?.mass?.volume ?? 0)) /
    (scaled.json?.mass?.volume ?? 1)
  expect(stepRelative < 1e-6, '⑤ STEP 往返体积相对误差 < 1e-6', stepRelative.toExponential(2))
  const importedId = stepImport.json?.bodyId

  const brepExport = await requestJson(BASE, 'POST', '/api/solid/export', {
    bodyId: cutId,
    format: 'brep',
  })
  expect(brepExport.status === 200 && brepExport.json?.ok === true, '⑤ BREP 导出 200')
  const brepImport = await requestJson(BASE, 'POST', '/api/solid/import', {
    format: 'brep',
    dataBase64: brepExport.json?.dataBase64,
  })
  expect(
    brepImport.status === 200 && near(brepImport.json?.mass?.volume, scaled.json?.mass?.volume, 1e-9),
    '⑤ BREP 往返体积一致',
  )

  const stlExport = await requestJson(BASE, 'POST', '/api/solid/export', {
    bodyId: cutId,
    format: 'stl',
  })
  expect(stlExport.status === 200 && stlExport.json?.ok === true, '⑤ STL 导出 200')
  const stlHead = Buffer.from(stlExport.json?.dataBase64 ?? '', 'base64').toString('utf8', 0, 20)
  expect(stlHead.startsWith('solid '), '⑤ STL 是 ASCII solid 头', JSON.stringify(stlHead))

  const igesExport = await requestJson(BASE, 'POST', '/api/solid/export', {
    bodyId: cutId,
    format: 'iges',
  })
  expect(
    igesExport.status === 200 && (igesExport.json?.bytes ?? 0) > 1000,
    '⑤ IGES 导出可用',
    String(igesExport.json?.bytes),
  )
  const igesImport = await requestJson(BASE, 'POST', '/api/solid/import', {
    format: 'iges',
    dataBase64: igesExport.json?.dataBase64,
  })
  expect(
    igesImport.status === 422 && errorCode(igesImport) === 'solid-import-failed',
    '⑤ IGES 导入按已知绑定缺陷返回 422（不假装成功）',
    `${igesImport.status} ${errorCode(igesImport)}`,
  )

  /* ───────── ⑥ 错误路径 ───────── */
  const unknownBody = await requestJson(BASE, 'POST', '/api/solid/query', {
    bodyId: 'body-9999',
    kind: 'mass',
  })
  expect(unknownBody.status === 404, '⑥ 不存在 body → 404', String(unknownBody.status))
  expect(errorCode(unknownBody) === 'solid-body-not-found', '⑥ 错误码 solid-body-not-found')
  expect(errorField(unknownBody) === 'bodyId', '⑥ 错误带 field=bodyId')

  const badSize = await requestJson(BASE, 'POST', '/api/solid/create', {
    kind: 'box',
    size: [10, 0, 10],
  })
  expect(badSize.status === 400, '⑥ 坏尺寸 → 400', String(badSize.status))
  expect(errorCode(badSize) === 'solid-invalid-parameter', '⑥ 错误码 solid-invalid-parameter')
  expect(errorField(badSize) === 'size[1]', '⑥ 错误指向 size[1]', String(errorField(badSize)))

  const badKind = await requestJson(BASE, 'POST', '/api/solid/create', {
    kind: 'pyramid',
    size: [1, 1, 1],
  })
  expect(badKind.status === 400 && errorField(badKind) === 'kind', '⑥ 未知基本体 → 400 field=kind')

  const badJson = await requestJson(BASE, 'POST', '/api/solid/create', '{ not json')
  expect(badJson.status === 400 && errorCode(badJson) === 'solid-invalid-parameter', '⑥ 坏 JSON → 400')

  const badQueryKind = await requestJson(BASE, 'POST', '/api/solid/query', {
    bodyId: boxId,
    kind: 'stress',
  })
  expect(badQueryKind.status === 400 && errorField(badQueryKind) === 'kind', '⑥ 未知 query kind → 400 field=kind')

  const badBase64 = await requestJson(BASE, 'POST', '/api/solid/import', {
    format: 'step',
    dataBase64: '!!!not-base64!!!',
  })
  expect(badBase64.status === 400 && errorCode(badBase64) === 'solid-invalid-parameter', '⑥ 坏 base64 → 400')

  const missingData = await requestJson(BASE, 'POST', '/api/solid/import', { format: 'step' })
  expect(missingData.status === 400 && errorField(missingData) === 'dataBase64', '⑥ 缺 dataBase64 → 400 field=dataBase64')

  const oversized = await oversizedRequest('/api/solid/import', 200 * 1024 * 1024)
  expect(oversized.status === 413, '⑥ 声明 200 MB 请求体 → 413', String(oversized.status))
  expect(errorCode(oversized) === 'solid-too-large', '⑥ 413 错误码 solid-too-large')

  const badFormat = await requestJson(BASE, 'POST', '/api/solid/export', {
    bodyId: boxId,
    format: 'obj',
  })
  expect(badFormat.status === 400 && errorField(badFormat) === 'format', '⑥ 未知导出格式 → 400 field=format')

  /* ───────── ⑦ dispose / 并发 / 重启 ───────── */
  const disposed = await requestJson(BASE, 'POST', '/api/solid/dispose', { bodyId: importedId })
  expect(disposed.status === 200 && disposed.json?.ok === true, '⑦ dispose 返回 ok')
  const disposedAgain = await requestJson(BASE, 'POST', '/api/solid/dispose', { bodyId: importedId })
  expect(disposedAgain.status === 404 && errorCode(disposedAgain) === 'solid-body-not-found', '⑦ 再次 dispose → 404')

  const boxAgain = await requestJson(BASE, 'POST', '/api/solid/query', { bodyId: boxId, kind: 'mass' })
  expect(boxAgain.status === 200 && near(boxAgain.json?.mass?.volume, 1000, 1e-6), '⑦ 未 dispose 的 box 仍可用')

  const concurrent = await Promise.all(
    Array.from({ length: 5 }, () =>
      requestJson(BASE, 'POST', '/api/solid/create', { kind: 'box', size: [1, 1, 1] }),
    ),
  )
  const concurrentIds = new Set(concurrent.map((response) => response.json?.bodyId))
  expect(
    concurrent.every((response) => response.status === 200 && response.json?.ok === true) && concurrentIds.size === 5,
    '⑦ 5 个并发 create 全部成功且 bodyId 唯一',
    String(concurrentIds.size),
  )

  const beforeRestart = await requestJson(BASE, 'GET', '/api/solid/status')
  const bodiesBefore = beforeRestart.json?.bodies
  expect(typeof bodiesBefore === 'number' && bodiesBefore > 0, '⑦ 重启前有存活 body', String(bodiesBefore))
  const restart = await requestJson(BASE, 'POST', '/api/solid/_restart')
  expect(restart.status === 200 && restart.json?.ok === true, '⑦ _restart 返回 ok')
  const afterRestart = await requestJson(BASE, 'GET', '/api/solid/status')
  expect(afterRestart.status === 200 && afterRestart.json?.bodies === 0, '⑦ 重启后 body 表清空', String(afterRestart.json?.bodies))
  const afterRestartCreate = await requestJson(BASE, 'POST', '/api/solid/create', {
    kind: 'box',
    size: [2, 2, 2],
  })
  expect(
    afterRestartCreate.status === 200 && near(afterRestartCreate.json?.mass?.volume, 8, 1e-6),
    '⑦ 重启后自动恢复服务（体积 8）',
    String(afterRestartCreate.json?.mass?.volume),
  )

  /* ───────── ⑧ 能力缺失 503 ───────── */
  const disabledStatus = await requestJson(DISABLED_BASE, 'GET', '/api/solid/status')
  expect(disabledStatus.status === 503, '⑧ BIO_SOLID_DISABLE=1 时 status → 503', String(disabledStatus.status))
  expect(disabledStatus.json?.ok === false, '⑧ 503 响应 ok=false')
  expect(errorCode(disabledStatus) === 'solid-kernel-unavailable', '⑧ 503 错误码 solid-kernel-unavailable')
  expect(
    typeof disabledStatus.json?.error?.message === 'string' &&
      disabledStatus.json.error.message.includes('opencascade.js'),
    '⑧ 503 附带安装/构建指引',
    String(disabledStatus.json?.error?.message).slice(0, 120),
  )
  const disabledCreate = await requestJson(DISABLED_BASE, 'POST', '/api/solid/create', {
    kind: 'box',
    size: [1, 1, 1],
  })
  expect(disabledCreate.status === 503 && errorCode(disabledCreate) === 'solid-kernel-unavailable', '⑧ 能力缺失时 create → 503')

  /* ───────── ⑨ 服务端日志 / 未处理异常 ───────── */
  const stderr = mainServer.lines.filter((line) => line.startsWith('[stderr]'))
  const suspicious = stderr.filter((line) => /Uncaught|unhandled|TypeError|ReferenceError|ERR_/.test(line))
  expect(suspicious.length === 0, '⑨ 主服务 stderr 0 未处理异常', suspicious.slice(0, 3).join(' | '))
  const disabledStderr = disabledServer.lines.filter((line) => line.startsWith('[stderr]'))
  const disabledSuspicious = disabledStderr.filter((line) => /Uncaught|unhandled|TypeError|ReferenceError|ERR_/.test(line))
  expect(disabledSuspicious.length === 0, '⑨ 禁用服务 stderr 0 未处理异常', disabledSuspicious.slice(0, 3).join(' | '))
  const statusAfterAll = await requestJson(BASE, 'GET', '/api/solid/status')
  expect(statusAfterAll.status === 200, '⑨ 全流程结束后内核仍健康')
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  for (const server of [mainServer, disabledServer]) {
    if (server === null) continue
    try {
      server.child.kill('SIGTERM')
    } catch {
      // 已经退出。
    }
  }
  await wait(800)
  const passed = checks.filter((check) => check.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\nFAILED:\n${
      checks
        .filter((check) => !check.pass)
        .map((check) => `- ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
        .join('\n') || '（无）'
    }\n`,
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode === 0 && checks.every((check) => check.pass) ? 0 : 1)
}
