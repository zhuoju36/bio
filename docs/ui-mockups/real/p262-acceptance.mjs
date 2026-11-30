/**
 * P262 真机验收：MeshToNURBS（三角网格 → OCCT 多面 B-Rep）可行性与最小路径。
 *
 * 分两层：
 *  - **纯函数/源检查**（不需要 sidecar）：协议能力与结果校验、三角上限、BRep
 *    格式版本、HTTP 接线、**没有任何 UI 命令注册**、文档数字与实测一致；
 *  - **真机**（需要 `BIO_OCCT_NATIVE_BIN`，没有则逐项 **SKIP**，不冒充通过）：
 *    立方体/开口平面/四面体/朝内绕向/共面细分盒子/非共面地形的面数·体积·字节，
 *    以及 native BRep 字节 → wasm `restoreGeoBrep` → P259 快照的交叉验证。
 *
 * 用法（仓库根目录）：
 *   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p262/bin/bio-occt-sidecar \
 *     node docs/ui-mockups/real/p262-acceptance.mjs
 *
 * 断言 ≥ 15；日志写 p262-verify-log.txt。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  NATIVE_SIDECAR_MAX_MESH_TO_BREP_TRIANGLES,
  NATIVE_SIDECAR_METHODS,
  NATIVE_SIDECAR_PROTOCOL_VERSION,
  NativeOcctSidecar,
  isNativeOcctSidecarError,
  parseHandshakeResult,
  parseMeshBrepResult,
} from '../../../packages/bio-occt-native/src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const LOG_PATH = resolve(HERE, 'p262-verify-log.txt')
const DOC_PATH = resolve(REPO, 'docs/p262-mesh-to-nurbs.md')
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

function sidecarErrorCode(error) {
  return isNativeOcctSidecarError(error) ? error.code : undefined
}

/* ─────────────────────────── 夹具 ─────────────────────────── */

const CUBE = {
  positions: [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ],
  indices: [
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2,
    2, 6, 7, 2, 7, 3,
    3, 7, 4, 3, 4, 0,
  ],
}
const PLANE = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
  indices: [0, 1, 2, 0, 2, 3],
}
const TETRA = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
  indices: [0, 1, 2, 0, 1, 3, 1, 2, 3, 2, 0, 3],
}
/** 把每个三角形的后两个顶点交换（绕向翻转）；CUBE 本身是朝内绕向。 */
function flipWinding(mesh) {
  return {
    positions: mesh.positions,
    indices: mesh.indices.flatMap((value, index, all) => {
      const corner = index % 3
      const base = index - corner
      return corner === 0 ? [value, all[base + 2] ?? value, all[base + 1] ?? value] : []
    }),
  }
}

/** 每面 n×n 细分的立方体（共 12n² 三角，全部共面可合并）。 */
function boxSubdiv(n) {
  const faces = [
    [[0, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[0, 0, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
    [[0, 0, 0], [0, 1, 0], [1, 0, 0]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  ]
  const positions = []
  const indices = []
  for (const [base, du, dv] of faces) {
    const offset = positions.length / 3
    for (let j = 0; j <= n; j += 1) {
      for (let i = 0; i <= n; i += 1) {
        const u = i / n
        const v = j / n
        positions.push(
          base[0] + du[0] * u + dv[0] * v,
          base[1] + du[1] * u + dv[1] * v,
          base[2] + du[2] * u + dv[2] * v,
        )
      }
    }
    for (let j = 0; j < n; j += 1) {
      for (let i = 0; i < n; i += 1) {
        const a = offset + j * (n + 1) + i
        const b = a + 1
        const c = a + n + 1
        const d = c + 1
        indices.push(a, b, d, a, d, c)
      }
    }
  }
  return { positions, indices }
}

/** 2×2 m 的 31×31 网格地形（1922 三角，非共面 → 无法合并）。 */
function terrain(n) {
  const positions = []
  const indices = []
  for (let y = 0; y <= n; y += 1) {
    for (let x = 0; x <= n; x += 1) {
      positions.push(
        (x / n) * 2,
        (y / n) * 2,
        0.1 * Math.sin((x / n) * Math.PI * 2) * Math.sin((y / n) * Math.PI * 2),
      )
    }
  }
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      const a = y * (n + 1) + x
      const b = a + 1
      const c = a + n + 1
      const d = c + 1
      indices.push(a, b, d, a, d, c)
    }
  }
  return { positions, indices }
}

/* ─────────────────────────── 纯函数 / 源检查 ─────────────────────────── */

function pureChecks() {
  expect(
    NATIVE_SIDECAR_METHODS.includes('meshToBrep'),
    '协议方法表包含 meshToBrep',
    `${NATIVE_SIDECAR_METHODS.length} 个方法`,
  )
  expect(
    NATIVE_SIDECAR_PROTOCOL_VERSION === 1,
    '协议信封未变（protocolVersion 仍为 1）',
    String(NATIVE_SIDECAR_PROTOCOL_VERSION),
  )
  expect(
    NATIVE_SIDECAR_MAX_MESH_TO_BREP_TRIANGLES === 10_000,
    '客户端/ sidecar 的三角上限一致为 10,000',
    String(NATIVE_SIDECAR_MAX_MESH_TO_BREP_TRIANGLES),
  )

  const legacy = parseHandshakeResult({
    protocolVersion: 1,
    occtVersion: '7.9.1',
    pid: 1,
    capabilities: {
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
    },
    limits: { maxSessions: 1, maxShapesPerSession: 1, maxLineChars: 1024, maxTriangles: 1000 },
  })
  expect(legacy.capabilities.meshToBrep === false, '旧 sidecar 缺 meshToBrep 能力项按 false')

  const brepText = 'CASCADE Topology V1\nfake\n'
  const fake = {
    shapeId: 'shape-1',
    brepBase64: Buffer.from(brepText).toString('base64'),
    byteLength: brepText.length,
    inputTriangleCount: 2,
    mergeCoplanar: true,
    faceCount: 2,
    edgeCount: 1,
    vertexCount: 4,
    solid: false,
    closed: false,
    freeEdgeCount: 1,
    nonManifoldEdgeCount: 0,
    valid: true,
    windingNormalized: false,
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh: {
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
      faceOfTriangle: [0, 0],
    },
    topology: {
      solid: false,
      faceAreas: [0.5, 0.5],
      edges: [{ points: [0, 0, 0, 1, 0, 0], faceIndices: [0, 1] }],
    },
  }
  const parsed = parseMeshBrepResult(fake)
  expect(
    parsed.bytes.length === brepText.length &&
      parsed.topology.edges[0]?.faceIndices.length === 2,
    '协议解析器：字节解码 + 边邻接转 TypedArray',
    `${parsed.bytes.length} B`,
  )
  let rejected = 0
  for (const bad of [
    { ...fake, brepBase64: 'not base64 !!!' },
    { ...fake, byteLength: 1 },
    { ...fake, faceCount: 3 },
    {
      ...fake,
      topology: {
        ...fake.topology,
        edges: [{ points: [0, 0, 0, 1, 0, 0], faceIndices: [9] }],
      },
    },
  ]) {
    try {
      parseMeshBrepResult(bad)
    } catch (error) {
      if (sidecarErrorCode(error) === 'sidecar-protocol-invalid') rejected += 1
    }
  }
  expect(rejected === 4, '协议解析器：坏 base64/字节数/面数/越界面全部拒绝', `${rejected}/4`)

  const geometrySource = readFileSync(
    resolve(REPO, 'native/occt-sidecar/src/geometry.cpp'),
    'utf8',
  )
  expect(
    geometrySource.includes('BRepBuilderAPI_MakePolygon') &&
      geometrySource.includes('BRepBuilderAPI_Sewing') &&
      geometrySource.includes('ShapeUpgrade_UnifySameDomain'),
    'sidecar 实现链：MakePolygon → Sewing → UnifySameDomain',
  )
  expect(
    geometrySource.includes('TopTools_FormatVersion_VERSION_1') &&
      geometrySource.includes('BRepTools::Read'),
    'BRep 写 VERSION_1 且在返回前读回校验（兼容 wasm 的旧 OCCT）',
  )
  const sidecarSource = readFileSync(resolve(REPO, 'native/occt-sidecar/src/sidecar.cpp'), 'utf8')
  expect(
    sidecarSource.includes('{"meshToBrep", true}') && sidecarSource.includes('return meshToBrep(params)'),
    'sidecar 握手声明能力并分发方法',
  )
  const sidecarHeader = readFileSync(resolve(REPO, 'native/occt-sidecar/src/sidecar.hpp'), 'utf8')
  expect(
    /kMaxMeshToBrepTriangles = 10'000/.test(sidecarHeader),
    'sidecar 资源上限：MeshToNURBS 输入 10,000 三角',
  )
  const kernelSource = readFileSync(resolve(REPO, 'packages/bio-occt-native/src/kernel.ts'), 'utf8')
  expect(
    kernelSource.includes('#nativeCapabilities.meshToBrep') &&
      kernelSource.includes('sidecar-capability-missing'),
    '内核按握手能力闸门（缺能力不发未知方法）',
  )

  const serverSource = readFileSync(resolve(REPO, 'examples/bio-demo-web/server.ts'), 'utf8')
  expect(
    serverSource.includes('NATIVE_BREP_PATH') &&
      serverSource.includes('/mesh-to-nurbs') &&
      serverSource.includes('nativeSurfaceService.meshToBrep') &&
      serverSource.includes('native-brep-unknown-route'),
    '最小 HTTP：POST /api/native/brep/mesh-to-nurbs 已接线（含未知路由）',
  )

  let commandHits = ''
  try {
    commandHits = execFileSync(
      'git',
      ['grep', '-in', 'mesh-to-nurbs\\|meshToNurbs\\|meshToBrep', '--', 'packages/bio-plugin-cad3d/client', 'packages/bio-i18n'],
      { cwd: REPO, encoding: 'utf8' },
    )
  } catch (error) {
    if (error.status !== 1) throw error
    commandHits = ''
  }
  expect(
    commandHits.trim() === '',
    '**没有**注册 UI 命令/文案（P1 只落 sidecar+客户端+HTTP）',
    commandHits.trim() === '' ? '0 处' : commandHits.slice(0, 120),
  )

  expect(existsSync(DOC_PATH), '实测报告 docs/p262-mesh-to-nurbs.md 存在')
  if (existsSync(DOC_PATH)) {
    const text = readFileSync(DOC_PATH, 'utf8')
    const required = ['2,151', '4,631', '1.07 KB', '8 MB', 'windingNormalized', '未接']
    const missing = required.filter((item) => !text.includes(item))
    expect(missing.length === 0, '报告含关键实测数字与限制（2,151 B / 4,631 B / 1.07 KB/三角 / 8 MB / 朝向 / 未接命令）', missing.join(','))
  }
}

/* ─────────────────────────── 真机 ─────────────────────────── */

async function nativeChecks() {
  const client = new NativeOcctSidecar({
    binPath: BIN.trim(),
    timeoutMs: 120_000,
    startupTimeoutMs: 15_000,
  })
  try {
    const handshake = await client.start()
    expect(
      handshake.capabilities.meshToBrep === true,
      '真机握手声明 meshToBrep 能力',
      handshake.occtVersion,
    )
    const sessionId = await client.createSession()

    const merged = await client.meshToBrep(sessionId, CUBE)
    expect(
      merged.faceCount === 6 &&
        merged.edgeCount === 12 &&
        merged.vertexCount === 8 &&
        merged.solid === true &&
        merged.closed === true &&
        merged.valid === true,
      '立方体（合并共面）→ 6 面/12 边/8 顶点合法实体',
      `F${merged.faceCount} E${merged.edgeCount} V${merged.vertexCount}`,
    )
    expect(
      Math.abs(merged.area - 6) < 1e-9 && Math.abs((merged.volume ?? 0) - 1) < 1e-9,
      '立方体精确面积 6 / 体积 1',
      `area=${merged.area} volume=${String(merged.volume)}`,
    )
    const brepText = Buffer.from(merged.bytes).toString('utf8')
    expect(
      merged.byteLength === 4631 && /CASCADE Topology V1/.test(brepText),
      '立方体 BRep = 4,631 B CASCADE 文本（V1 格式）',
      `${merged.byteLength} B`,
    )

    const split = await client.meshToBrep(sessionId, { ...CUBE, mergeCoplanar: false })
    expect(
      split.faceCount === 12 && split.edgeCount === 18 && split.byteLength > merged.byteLength,
      '不合并：12 面/18 边，BRep 反而更大（合并共面有实际收益）',
      `${split.byteLength} B vs ${merged.byteLength} B`,
    )

    const plane = await client.meshToBrep(sessionId, PLANE)
    expect(
      plane.faceCount === 1 &&
        plane.solid === false &&
        plane.closed === false &&
        plane.freeEdgeCount >= 4 &&
        plane.volume === undefined &&
        Math.abs(plane.area - 1) < 1e-9,
      '开口平面 → 1 面 shell（非实体、有自由边、面积 1）',
      `free=${plane.freeEdgeCount}`,
    )

    const tetra = await client.meshToBrep(sessionId, TETRA)
    expect(
      tetra.solid === true &&
        Math.abs((tetra.volume ?? 0) - 1 / 6) < 1e-9 &&
        Math.abs(tetra.area - (1.5 + Math.sqrt(3) / 2)) < 1e-9,
      '四面体体积 1/6、面积 2.366（精确积分）',
      `V=${String(tetra.volume)} A=${tetra.area}`,
    )

    // CUBE 的原始绕向是朝内的：实体朝向必须被翻成外向。
    expect(
      merged.windingNormalized === true && merged.solid === true,
      '朝内绕向被规范化成外向实体（windingNormalized=true）',
      String(merged.windingNormalized),
    )
    const outward = await client.meshToBrep(sessionId, flipWinding(CUBE))
    expect(
      outward.solid === true &&
        outward.windingNormalized === false &&
        Math.abs((outward.volume ?? 0) - 1) < 1e-9,
      '外绕向网格不需要规范化（windingNormalized=false，体积仍为 1）',
    )

    const subdivided = await client.meshToBrep(sessionId, boxSubdiv(10))
    expect(
      subdivided.inputTriangleCount === 1200 &&
        subdivided.faceCount === 6 &&
        subdivided.byteLength === 2151 &&
        subdivided.solid === true,
      '1,200 三角细分盒子 → 合并成 6 面 / 2,151 B（374× 体积收益）',
      `F${subdivided.faceCount} ${subdivided.byteLength} B`,
    )

    const rough = await client.meshToBrep(sessionId, terrain(31))
    const roughBase64 = Buffer.from(rough.bytes).toString('base64')
    expect(
      rough.inputTriangleCount === 1922 &&
        rough.faceCount === 1922 &&
        rough.byteLength > 1_900_000 &&
        roughBase64.length < 8 * 1024 * 1024,
      '非共面 1,922 三角：逐面 1,922 面 / 2.01 MB（base64 仍在 P259 8 MB 内）',
      `${rough.byteLength} B / b64 ${roughBase64.length} B`,
    )

    await assertRejectsCode(
      () =>
        client.meshToBrep(sessionId, {
          positions: [0, 0, 0, 1, 0, 0, 2, 0, 0],
          indices: [0, 1, 2],
        }),
      'sidecar-invalid-parameter',
      '退化三角形被明确拒绝（不产空 BRep）',
    )
  } finally {
    await client.close()
  }

  // native 字节 → wasm restore → P259 快照：真正的"可导出 polysurface"证据。
  const output = execFileSync(
    process.execPath,
    ['--test', 'examples/bio-demo-web/src/solid-mesh-brep.integration.test.ts'],
    {
      cwd: REPO,
      env: { ...process.env, BIO_OCCT_NATIVE_BIN: BIN.trim() },
      encoding: 'utf8',
      timeout: 300_000,
    },
  )
  expect(
    /pass 3\b/.test(output) && /fail 0\b/.test(output),
    'native BRep → wasm restoreGeoBrep → P259 快照（真机交叉 3/3）',
    (output.match(/pass \d+/) ?? [''])[0],
  )
}

async function assertRejectsCode(run, code, label) {
  try {
    await run()
    expect(false, label, `未抛错（期望 ${code}）`)
  } catch (error) {
    expect(sidecarErrorCode(error) === code, label, `${String(sidecarErrorCode(error))}`)
  }
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

let fatal = null
try {
  note('# P262 验收日志（MeshToNURBS 可行性/最小路径）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- sidecar：${nativeAvailable ? BIN.trim() : '未设置 BIO_OCCT_NATIVE_BIN（真机项 SKIP）'}`)
  note('')
  pureChecks()
  note('')
  if (nativeAvailable) {
    await nativeChecks()
  } else {
    for (const label of [
      '真机握手声明 meshToBrep 能力',
      '立方体（合并共面）→ 6 面/12 边/8 顶点合法实体',
      '立方体精确面积 6 / 体积 1',
      '立方体 BRep = 4,631 B CASCADE 文本（V1 格式）',
      '不合并：12 面/18 边，BRep 反而更大',
      '开口平面 → 1 面 shell',
      '四面体体积 1/6、面积 2.366',
      '朝内绕向被规范化成外向实体（windingNormalized=true）',
      '外绕向网格不需要规范化',
      '1,200 三角细分盒子 → 6 面 / 2,151 B',
      '非共面 1,922 三角：逐面 1,922 面 / 2.01 MB',
      '退化三角形被明确拒绝',
      'native BRep → wasm restoreGeoBrep → P259 快照',
    ]) {
      skip(label, '未设置 BIO_OCCT_NATIVE_BIN 或路径不存在；构建见 native/occt-sidecar/README.md')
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
  note(`- 结论：${fatal === null && failed === 0 ? 'PASS' : 'FAIL'}（执行 ${executed.length}，通过 ${passed}，失败 ${failed}，跳过 ${skipped}；总断言 ${checks.length}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null || failed > 0 || executed.length < 15) process.exitCode = 1
}
