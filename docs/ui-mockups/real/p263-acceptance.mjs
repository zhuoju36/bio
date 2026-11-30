/**
 * P263 真机验收：K3 完整 native SolidKernel 核心。
 *
 * 分两层：
 *  - **纯函数/源检查**（不需要 sidecar）：协议方法表、旧 binary 能力兼容、
 *    body 结果校验、LOD 映射、STEP/IGES 格式拒绝、dispose 幂等、sidecar 源码
 *    确实声明了 body 能力；
 *  - **真机**（需要 `BIO_OCCT_NATIVE_BIN`，没有则逐项 **SKIP**，不冒充通过）：
 *    箱/球/柱/锥、布尔三运算、变换、网格化（含 12 条箱棱）、四类查询、
 *    BREP/STL IO、STEP/IGES 拒绝、dispose/状态。
 *
 * 用法（仓库根目录）：
 *   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p263/bin/bio-occt-sidecar \
 *     node docs/ui-mockups/real/p263-acceptance.mjs
 *
 * 断言 ≥ 20；日志写 p263-verify-log.txt。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  NATIVE_SIDECAR_METHODS,
  NativeOcctKernel,
  NativeOcctSidecar,
  parseBodyInfoResult,
  parseBodyQueryResult,
  parseBodyTessellationResult,
  parseExportResult,
  parseHandshakeResult,
} from '../../../packages/bio-occt-native/src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const LOG_PATH = resolve(HERE, 'p263-verify-log.txt')
const SIDECAR_CPP = resolve(REPO, 'native/occt-sidecar/src/sidecar.cpp')
const CMAKE = resolve(REPO, 'native/occt-sidecar/CMakeLists.txt')
const K3_DOC = resolve(REPO, 'docs/native-occt-k3.md')
const REPORT = resolve(REPO, 'docs/p263-native-solid-kernel.md')
const BIN = process.env['BIO_OCCT_NATIVE_BIN']
const nativeAvailable =
  typeof BIN === 'string' && BIN.trim() !== '' && existsSync(BIN.trim())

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

function near(actual, expected, epsilon = 1e-6) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= epsilon
}
function errorCode(error) {
  return error !== null && typeof error === 'object' ? error.code : undefined
}

/* ─────────────────────────── 夹具 ─────────────────────────── */

const BASE_CAPS = {
  status: true,
  tessellateBox: true,
  tessellateSphere: true,
  filletBox: true,
  createBsplineSurface: true,
  readSurfaceControlNet: true,
  setSurfacePole: true,
  rebuildFace: true,
  meshToBrep: true,
  brepImport: true,
  brepExport: true,
  stlExport: true,
  stepImport: false,
  igesImport: false,
  stepExport: false,
  igesExport: false,
  bodyCreate: false,
  bodyBoolean: false,
  bodyTransform: false,
  bodyTessellate: false,
  bodyQuery: false,
  bodyDispose: false,
  solidKernel: false,
}

function handshake(capOverrides = {}) {
  return {
    protocolVersion: 1,
    occtVersion: '7.9.1-test',
    pid: 1,
    capabilities: { ...BASE_CAPS, ...capOverrides },
    limits: {
      maxSessions: 4,
      maxShapesPerSession: 64,
      maxLineChars: 1024 * 1024,
      maxTriangles: 100_000,
    },
  }
}

const BODY_CAPS = {
  bodyCreate: true,
  bodyBoolean: true,
  bodyTransform: true,
  bodyTessellate: true,
  bodyQuery: true,
  bodyDispose: true,
  solidKernel: true,
}

const MASS = {
  volume: 1,
  area: 6,
  centroid: [0.5, 0.5, 0.5],
  bounds: { min: [0, 0, 0], max: [1, 1, 1] },
}
const bodyInfo = (bodyId) => ({ bodyId, faceCount: 6, mass: MASS })
const bodyTess = (bodyId) => ({
  bodyId,
  faceCount: 1,
  triangleCount: 1,
  area: 0.5,
  bounds: { min: [0, 0, 0], max: [1, 1, 0] },
  mesh: {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    faceOfTriangle: [0],
    edges: [{ points: [0, 0, 0, 1, 0, 0], faceIds: [0] }],
  },
})

function fakeKernel(capOverrides = {}, overrides = {}) {
  return NativeOcctKernel.open({
    async start() {
      return handshake(capOverrides)
    },
    async createSession() {
      return 'session-1'
    },
    async disposeSession() {
      return true
    },
    async status() {
      return { occtVersion: '7.9.1-test', uptimeMs: 1, sessions: 1, shapes: 0 }
    },
    async close() {
      // 替身无进程可关。
    },
    ...overrides,
  })
}

async function rejectsCode(promise, code, label) {
  try {
    await promise
    expect(false, label, `未抛错（期望 ${code}）`)
  } catch (error) {
    expect(errorCode(error) === code, label, String(errorCode(error)))
  }
}

/* ─────────────────────────── 纯函数 / 源检查 ─────────────────────────── */

async function pureChecks() {
  const bodyMethods = [
    'createBody',
    'booleanBody',
    'transformBody',
    'tessellateBody',
    'queryBody',
    'disposeBody',
    'importBody',
    'exportBody',
  ]
  expect(
    bodyMethods.every((method) => NATIVE_SIDECAR_METHODS.includes(method)),
    '协议方法表包含 8 个 K3 body 方法',
    `${NATIVE_SIDECAR_METHODS.length} 个方法`,
  )

  // 真正的旧 binary 只报 K2 的 10 个能力项；K3 新增项必须缺省为 false。
  const legacyCaps = {
    status: true,
    tessellateBox: true,
    tessellateSphere: true,
    filletBox: true,
    createBsplineSurface: true,
    readSurfaceControlNet: true,
    setSurfacePole: true,
    rebuildFace: true,
    brepImport: false,
    solidKernel: false,
  }
  const oldHandshake = parseHandshakeResult({ ...handshake(), capabilities: legacyCaps })
  expect(
    oldHandshake.capabilities.solidKernel === false &&
      oldHandshake.capabilities.bodyCreate === false &&
      oldHandshake.capabilities.brepExport === false,
    '旧 sidecar 缺 K3 能力项按 false（不破坏握手）',
  )

  const newHandshake = parseHandshakeResult(
    handshake({
      ...BODY_CAPS,
      stepImport: true,
      igesExport: true,
    }),
  )
  expect(
    newHandshake.capabilities.solidKernel === true &&
      newHandshake.capabilities.bodyQuery === true &&
      newHandshake.capabilities.stepImport === true &&
      newHandshake.capabilities.igesExport === true,
    '新 sidecar 能力项逐项解析（不为缺省值）',
  )

  const oldKernel = await fakeKernel()
  try {
    await rejectsCode(
      oldKernel.create({ kind: 'box', size: [1, 1, 1] }),
      'solid-kernel-unavailable',
      '旧 binary 的 create 明确拒绝（不假成功）',
    )
  } finally {
    await oldKernel.close()
  }

  const partialKernel = await fakeKernel({ ...BODY_CAPS, bodyCreate: false })
  try {
    await rejectsCode(
      partialKernel.create({ kind: 'box', size: [1, 1, 1] }),
      'solid-kernel-unavailable',
      'solidKernel=true 但缺 bodyCreate：能力表按实际绑定拒绝',
    )
  } finally {
    await partialKernel.close()
  }

  const parsedBody = parseBodyInfoResult(
    { ...bodyInfo('body-1'), mass: { ...MASS, inertia: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
    'createBody',
  )
  expect(
    parsedBody.bodyId === 'body-1' && parsedBody.mass.inertia?.length === 9,
    'body 结果解析：mass 含 9 项惯性',
  )
  let bodyRejected = false
  try {
    parseBodyInfoResult({ ...bodyInfo('body-1'), faceCount: 0 }, 'createBody')
  } catch (error) {
    bodyRejected = errorCode(error) === 'sidecar-protocol-invalid'
  }
  expect(bodyRejected, 'body 结果解析：faceCount=0 拒绝')

  const parsedTess = parseBodyTessellationResult(bodyTess('body-1'))
  expect(
    parsedTess.mesh.edges.length === 1 &&
      parsedTess.mesh.edges[0]?.points instanceof Float32Array &&
      parsedTess.mesh.edges[0]?.faceIds?.[0] === 0,
    'body 网格解析：边折线/相邻面转 TypedArray',
  )
  let badEdgeRejected = false
  try {
    parseBodyTessellationResult({
      ...bodyTess('body-1'),
      mesh: {
        ...bodyTess('body-1').mesh,
        edges: [{ points: [0, 0, 0, 1, 0, 0], faceIds: [3] }],
      },
    })
  } catch (error) {
    badEdgeRejected = errorCode(error) === 'sidecar-protocol-invalid'
  }
  expect(badEdgeRejected, 'body 网格解析：越界相邻面拒绝')

  const massQuery = parseBodyQueryResult({ kind: 'mass', mass: MASS })
  const rayQuery = parseBodyQueryResult({
    kind: 'ray',
    hit: { faceId: 2, point: [1, 2, 3], distance: 4 },
  })
  expect(
    massQuery.kind === 'mass' &&
      rayQuery.kind === 'ray' &&
      rayQuery.hit?.distance === 4,
    'body 查询解析：mass / ray（未命中 null 另测）',
  )
  expect(
    parseBodyQueryResult({ kind: 'ray', hit: null }).kind === 'ray',
    'body 查询解析：ray 未命中为 null',
  )
  let unknownQueryRejected = false
  try {
    parseBodyQueryResult({ kind: 'unknown' })
  } catch (error) {
    unknownQueryRejected = errorCode(error) === 'sidecar-protocol-invalid'
  }
  expect(unknownQueryRejected, 'body 查询解析：未知 kind 拒绝')

  const parsedExport = parseExportResult({
    bytesBase64: Buffer.from([1, 2, 3]).toString('base64'),
    byteLength: 3,
    filename: 'body-1.brep',
  })
  expect(
    parsedExport.bytes.length === 3 && parsedExport.filename === 'body-1.brep',
    'body 导出解析：base64 解码 + 文件名',
  )
  let badExportRejected = false
  try {
    parseExportResult({
      bytesBase64: Buffer.from([1, 2, 3]).toString('base64'),
      byteLength: 4,
      filename: 'body-1.brep',
    })
  } catch (error) {
    badExportRejected = errorCode(error) === 'sidecar-protocol-invalid'
  }
  expect(badExportRejected, 'body 导出解析：byteLength 不一致拒绝')

  let tessOptions
  const tessKernel = await fakeKernel(BODY_CAPS, {
    async tessellateBody(_sessionId, bodyId, options) {
      tessOptions = options
      return bodyTess(bodyId)
    },
  })
  try {
    const result = await tessKernel.tessellate('body-1', { lod: 'coarse' })
    expect(
      result.faceCount === 1 &&
        tessOptions?.chord === 0.02 &&
        (tessOptions?.angle ?? 0) > 0,
      'tessellate：lod=coarse 映射 chord=0.02 且传 angle',
    )
  } finally {
    await tessKernel.close()
  }

  const formatKernel = await fakeKernel(BODY_CAPS, {
    async importBody() {
      throw new Error('STEP 未绑定，不应调用传输层')
    },
    async exportBody() {
      throw new Error('IGES 未绑定，不应调用传输层')
    },
  })
  try {
    await rejectsCode(
      formatKernel.import('step', Uint8Array.from([1, 2, 3])),
      'solid-unsupported-format',
      'import step：格式级 400（不发送未知方法）',
    )
    await rejectsCode(
      formatKernel.export('body-1', 'iges'),
      'solid-unsupported-format',
      'export iges：格式级 400（不发送未知方法）',
    )
  } finally {
    await formatKernel.close()
  }

  const disposed = new Set()
  const disposeKernel = await fakeKernel(BODY_CAPS, {
    async disposeBody(_sessionId, bodyId) {
      if (disposed.has(bodyId)) return false
      disposed.add(bodyId)
      return true
    },
  })
  try {
    const first = await disposeKernel.dispose('body-1')
    const second = await disposeKernel.dispose('body-1')
    expect(first === true && second === false, 'dispose：true 后 false（幂等）')
  } finally {
    await disposeKernel.close()
  }

  const statusKernel = await fakeKernel(BODY_CAPS, {
    async createBody() {
      return bodyInfo('body-7')
    },
  })
  try {
    await statusKernel.create({ kind: 'box', size: [1, 1, 1] })
    const status = await statusKernel.status()
    expect(
      status.bodies === 1 && status.bodyIds?.[0] === 'body-7',
      'status：body 计数与 bodyIds 同步',
    )
  } finally {
    await statusKernel.close()
  }

  const sidecarSource = readFileSync(SIDECAR_CPP, 'utf8')
  expect(
    bodyMethods.every((method) => sidecarSource.includes(`"${method}"`)) &&
      sidecarSource.includes('{"solidKernel", true}'),
    'sidecar 源码：派发 8 个 body 方法且声明 solidKernel=true',
  )
  expect(
    sidecarSource.includes('{"stepImport", false}') &&
      sidecarSource.includes('{"igesExport", false}') &&
      !readFileSync(CMAKE, 'utf8').includes('DataExchange'),
    'STEP/IGES 明确 false；CMake 未引入 DataExchange',
  )

  const k3Doc = readFileSync(K3_DOC, 'utf8')
  expect(
    k3Doc.includes('solidKernel') &&
      k3Doc.includes('STEP/IGES') &&
      k3Doc.includes('untrimGeoSurface'),
    'K3 文档：能力表 + STEP/IGES 边界 + untrim 语义',
  )
  expect(
    existsSync(REPORT) && readFileSync(REPORT, 'utf8').includes('solid-unsupported-format'),
    'P263 实测报告存在且记录 STEP/IGES 拒绝',
  )
}

/* ─────────────────────────── 真机 ─────────────────────────── */

async function nativeChecks() {
  const client = new NativeOcctSidecar({
    binPath: BIN.trim(),
    timeoutMs: 60_000,
    startupTimeoutMs: 15_000,
  })
  const kernel = await NativeOcctKernel.open(client)
  try {
    const caps = client.handshakeResult?.capabilities
    expect(
      caps?.solidKernel === true && caps?.bodyCreate === true && caps?.bodyQuery === true,
      '真机握手：solidKernel + body 方法已声明',
    )
    expect(
      caps?.brepImport === true &&
        caps?.stlExport === true &&
        caps?.stepImport === false &&
        caps?.igesExport === false,
      '真机握手：BREP/STL true，STEP/IGES false',
    )

    const box = await kernel.create({ kind: 'box', size: [1, 2, 3] })
    expect(
      box.faceCount === 6 &&
        near(box.mass.volume, 6) &&
        near(box.mass.area, 22) &&
        near(box.mass.centroid[0], 0.5),
      '真机 create box：F=6 / V=6 / A=22 / 质心',
      `V=${box.mass.volume} A=${box.mass.area} F=${box.faceCount}`,
    )

    const sphere = await kernel.create({ kind: 'sphere', size: [1] })
    expect(
      sphere.faceCount === 1 &&
        near(sphere.mass.volume, (4 / 3) * Math.PI, 1e-9) &&
        near(sphere.mass.area, 4 * Math.PI, 1e-9),
      '真机 create sphere：F=1 / V=4π/3 / A=4π',
    )

    const cylinder = await kernel.create({ kind: 'cylinder', size: [1, 2] })
    expect(
      cylinder.faceCount === 3 && near(cylinder.mass.volume, 2 * Math.PI, 1e-9),
      '真机 create cylinder：F=3 / V=2π',
    )

    const cone = await kernel.create({ kind: 'cone', size: [1, 0, 1] })
    expect(
      cone.faceCount === 2 && near(cone.mass.volume, Math.PI / 3, 1e-9),
      '真机 create cone（尖锥）：F=2 / V=π/3',
    )

    const moved = await kernel.create({
      kind: 'box',
      size: [1, 1, 1],
      position: [10, 20, 30],
    })
    expect(
      moved.mass.bounds.min[0] === 10 &&
        moved.mass.bounds.max[0] === 11 &&
        moved.mass.bounds.max[2] === 31,
      '真机 create position：建后平移',
    )

    const a = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const b = await kernel.create({ kind: 'box', size: [1, 1, 1], position: [0.5, 0, 0] })
    const union = await kernel.boolean('union', a.bodyId, b.bodyId)
    expect(
      near(union.mass.volume, 1.5) && union.faceCount > 6,
      '真机 boolean union：V=1.5 / 面数增加',
      `F=${union.faceCount}`,
    )
    const cut = await kernel.boolean('cut', a.bodyId, b.bodyId)
    expect(near(cut.mass.volume, 0.5), '真机 boolean cut：V=0.5')
    const common = await kernel.boolean('common', a.bodyId, b.bodyId)
    expect(near(common.mass.volume, 0.5), '真机 boolean common：V=0.5')

    const scaled = await kernel.transform({
      bodyId: box.bodyId,
      scale: 2,
      translate: [10, 0, 0],
    })
    expect(
      scaled.bodyId === box.bodyId &&
        near(scaled.mass.volume, 48) &&
        scaled.mass.bounds.min[0] === 10 &&
        scaled.mass.bounds.max[0] === 12,
      '真机 transform：bodyId 不变 / V=48 / bounds 平移',
    )

    const tess = await kernel.tessellate(box.bodyId, { lod: 'coarse' })
    expect(
      tess.faceCount === 6 && tess.triangleCount === 12,
      '真机 tessellate：F=6 / T=12',
    )
    expect(tess.mesh.edges.length === 12, '真机 tessellate：12 条真实 B-Rep 边')
    expect(
      tess.mesh.indices.length === tess.triangleCount * 3 &&
        tess.mesh.faceOfTriangle.length === tess.triangleCount &&
        tess.mesh.positions.length === tess.mesh.normals.length,
      '真机 tessellate：网格列式自洽',
    )

    // 变换后的 box 已是 2×4×6；查询/IO 用一个新的 1×2×3 箱，数字与文档一致。
    const queryBox = await kernel.create({ kind: 'box', size: [1, 2, 3] })

    const mass = await kernel.query(queryBox.bodyId, { kind: 'mass', withInertia: true })
    expect(
      mass.kind === 'mass' &&
        near(mass.mass.inertia?.[0] ?? Number.NaN, 6.5) &&
        near(mass.mass.volume, 6),
      '真机 query mass：带 9 项惯性 / Ixx=6.5',
    )
    const bbox = await kernel.query(queryBox.bodyId, { kind: 'bbox' })
    expect(
      bbox.kind === 'bbox' && bbox.bounds.max[2] === 3,
      '真机 query bbox：紧包围盒',
    )
    const valid = await kernel.query(queryBox.bodyId, { kind: 'valid' })
    expect(valid.kind === 'valid' && valid.valid === true, '真机 query valid：BRepCheck 有效')
    const ray = await kernel.query(queryBox.bodyId, {
      kind: 'ray',
      ray: { origin: [-1, 1, 1.5], direction: [1, 0, 0] },
    })
    expect(
      ray.kind === 'ray' &&
        ray.hit !== null &&
        near(ray.hit.distance, 1) &&
        near(ray.hit.point[0], 0),
      '真机 query ray：朝前命中 distance=1',
    )

    const brep = await kernel.export(queryBox.bodyId, 'brep')
    expect(
      brep.bytes.length > 0 && /\.brep$/.test(brep.filename),
      '真机 export brep：非空字节 + 文件名',
      `${brep.bytes.length} B`,
    )
    const imported = await kernel.import('brep', brep.bytes)
    expect(
      imported.faceCount === 6 && near(imported.mass.volume, 6),
      '真机 import brep：往返 F=6 / V=6',
    )

    const queryTess = await kernel.tessellate(queryBox.bodyId)
    const stl = await kernel.export(queryBox.bodyId, 'stl')
    const stlView = new DataView(stl.bytes.buffer, stl.bytes.byteOffset, stl.bytes.byteLength)
    expect(
      stl.bytes.length === 84 + 50 * queryTess.triangleCount &&
        stlView.getUint32(80, true) === queryTess.triangleCount,
      '真机 export stl：84 + 50×T 且头计数一致',
      `${stl.bytes.length} B`,
    )

    await rejectsCode(
      kernel.export(queryBox.bodyId, 'step'),
      'solid-unsupported-format',
      '真机 export step：明确 unsupported-format',
    )
    await rejectsCode(
      kernel.import('iges', Uint8Array.from([1, 2, 3])),
      'solid-unsupported-format',
      '真机 import iges：明确 unsupported-format',
    )

    const disposable = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const firstDispose = await kernel.dispose(disposable.bodyId)
    const secondDispose = await kernel.dispose(disposable.bodyId)
    expect(
      firstDispose === true && secondDispose === false,
      '真机 dispose：true 后 false',
    )
    await rejectsCode(
      kernel.query(disposable.bodyId, { kind: 'bbox' }),
      'solid-body-not-found',
      '真机已释放 body：查询报 body-not-found',
    )

    const tracked = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const status = await kernel.status()
    expect(
      status.bodyIds?.includes(tracked.bodyId) === true && status.bodies > 0,
      '真机 status：bodyIds 含新建 body',
      `bodies=${status.bodies}`,
    )

    await rejectsCode(
      kernel.create({ kind: 'box', size: [1, 0, 1] }),
      'solid-invalid-parameter',
      '真机畸形 size：solid-invalid-parameter',
    )
    await rejectsCode(
      kernel.boolean('union', tracked.bodyId, tracked.bodyId),
      'solid-invalid-parameter',
      '真机 a===b：solid-invalid-parameter',
    )
  } finally {
    await kernel.close()
  }
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

const nativeLabels = [
  '真机握手：solidKernel + body 方法已声明',
  '真机握手：BREP/STL true，STEP/IGES false',
  '真机 create box：F=6 / V=6 / A=22 / 质心',
  '真机 create sphere：F=1 / V=4π/3 / A=4π',
  '真机 create cylinder：F=3 / V=2π',
  '真机 create cone（尖锥）：F=2 / V=π/3',
  '真机 create position：建后平移',
  '真机 boolean union：V=1.5 / 面数增加',
  '真机 boolean cut：V=0.5',
  '真机 boolean common：V=0.5',
  '真机 transform：bodyId 不变 / V=48 / bounds 平移',
  '真机 tessellate：F=6 / T=12',
  '真机 tessellate：12 条真实 B-Rep 边',
  '真机 tessellate：网格列式自洽',
  '真机 query mass：带 9 项惯性 / Ixx=6.5',
  '真机 query bbox：紧包围盒',
  '真机 query valid：BRepCheck 有效',
  '真机 query ray：朝前命中 distance=1',
  '真机 export brep：非空字节 + 文件名',
  '真机 import brep：往返 F=6 / V=6',
  '真机 export stl：84 + 50×T 且头计数一致',
  '真机 export step：明确 unsupported-format',
  '真机 import iges：明确 unsupported-format',
  '真机 dispose：true 后 false',
  '真机已释放 body：查询报 body-not-found',
  '真机 status：bodyIds 含新建 body',
  '真机畸形 size：solid-invalid-parameter',
  '真机 a===b：solid-invalid-parameter',
]

let fatal = null
try {
  note('# P263 验收日志（K3 完整 native SolidKernel 核心）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- sidecar：${nativeAvailable ? BIN.trim() : '未设置 BIO_OCCT_NATIVE_BIN（真机项 SKIP）'}`)
  note('')
  await pureChecks()
  note('')
  if (nativeAvailable) {
    await nativeChecks()
  } else {
    for (const label of nativeLabels) {
      skip(
        label,
        '未设置 BIO_OCCT_NATIVE_BIN 或路径不存在；构建见 native/occt-sidecar/README.md',
      )
    }
  }
} catch (error) {
  fatal = error instanceof Error ? (error.stack ?? error.message) : String(error)
  note(`FATAL ${fatal}`)
} finally {
  const executed = checks.filter((check) => check.skipped !== true)
  const passed = executed.filter((check) => check.pass === true).length
  const failed = executed.length - passed
  const skipped = checks.length - executed.length
  note('')
  note(
    `- 结论：${fatal === null && failed === 0 ? 'PASS' : 'FAIL'}` +
      `（执行 ${executed.length}，通过 ${passed}，失败 ${failed}，跳过 ${skipped}；` +
      `总断言 ${checks.length}）`,
  )
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null || failed > 0 || executed.length < 20) process.exitCode = 1
}
