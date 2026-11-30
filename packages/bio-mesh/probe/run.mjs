/**
 * P260 / M4b：AutoRemesher wasm 质量探针。
 *
 * 做一件事：把 `packages/bio-mesh/probe/bindings.cpp` 构建出的 wasm 当后端，
 * 对 5 个夹具（3 个建筑构件 + 开口平面 + 单位立方体）跑真实重网格，输出
 * `QuadMeshData`（**保留全部 3–6 边面**），再用 `quad-probe.ts` 的同一套口径
 * 量四边覆盖率、奇异点、边界、面积/体积、目标偏差、耗时与确定性。
 *
 * 产物：
 *   - `/tmp/p260-quad-probe.json`（--out 可改，**不入库**）
 *   - `/tmp/p260-quad-obj/*.obj`（--obj-dir 可改，目视核对用）
 *
 * 前提：先构建 wasm（默认 /tmp/p260-quad-wasm，不入库）：
 *   source ~/dev/emsdk/emsdk_env.sh && packages/bio-mesh/probe/build-wasm.sh
 *
 * 用法：
 *   node packages/bio-mesh/probe/run.mjs [--wasm-dir DIR] [--out FILE] [--perf]
 *
 * 退出码：探针跑完即 0（门槛没过是**数据结论**，不是脚本失败）；
 *         找不到 wasm / 后端崩溃才非 0。
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  QUAD_PROBE_GATE_THRESHOLDS,
  createQuadProbeFixtures,
  evaluateQuadProbeGate,
  measureQuadProbe,
  planQuadRemesh,
  sameQuadMesh,
  writeObj,
  writePolygonObj,
} from '../src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_WASM_DIR = process.env.BIO_P260_WASM_DIR ?? '/tmp/p260-quad-wasm'
const DEFAULT_OUT = '/tmp/p260-quad-probe.json'
const DEFAULT_OBJ_DIR = '/tmp/p260-quad-obj'
// 目标面数扫描：p252 §9 要求同一构件在 1k / 10k / 50k 量级都看一遍。
// 50k 在单线程 wasm 下要几十秒且高密度已出现非流形边，探针取到 10k 为止。
const SWEEP_FIXTURE_IDS = ['wall-with-opening', 'l-wall', 'thin-wall-box']
const SWEEP_TARGETS = [1000, 4000, 10_000]

function parseArgs(argv) {
  const options = {
    wasmDir: DEFAULT_WASM_DIR,
    out: DEFAULT_OUT,
    objDir: DEFAULT_OBJ_DIR,
    perf: false,
    sweep: true,
    quiet: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--perf') options.perf = true
    else if (arg === '--no-sweep') options.sweep = false
    else if (arg === '--quiet') options.quiet = true
    else if (arg.startsWith('--wasm-dir=')) options.wasmDir = arg.slice('--wasm-dir='.length)
    else if (arg.startsWith('--out=')) options.out = arg.slice('--out='.length)
    else if (arg.startsWith('--obj-dir=')) options.objDir = arg.slice('--obj-dir='.length)
    else if (arg === '--help' || arg === '-h') {
      options.help = true
    } else {
      throw new Error(`未知参数：${arg}`)
    }
  }
  return options
}

/** 读 wasm 产物信息（大小 / sha256），用于报告锁定版本。 */
function inspectWasmArtifact(wasmDir) {
  const jsPath = join(wasmDir, 'autoremesher.js')
  const wasmPath = join(wasmDir, 'autoremesher.wasm')
  if (!existsSync(jsPath) || !existsSync(wasmPath)) {
    throw new Error(
      `找不到 wasm 产物：${wasmDir}/autoremesher.{js,wasm}\n` +
        '先运行：source ~/dev/emsdk/emsdk_env.sh && packages/bio-mesh/probe/build-wasm.sh',
    )
  }
  const bytes = readFileSync(wasmPath)
  return {
    dir: wasmDir,
    wasmPath,
    jsPath,
    wasmBytes: statSync(wasmPath).size,
    wasmSha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

function loadWasmModule(artifact) {
  const require = createRequire(import.meta.url)
  const factory = require(artifact.jsPath)
  if (typeof factory !== 'function') {
    throw new Error(`${artifact.jsPath} 没有导出 Emscripten 工厂函数`)
  }
  return factory()
}

/** 调一次 backend，返回 QuadMeshData 与后端自报计数。 */
function remeshOnce(wasm, fixture, targetTriangleCount) {
  const vertices = Float64Array.from(fixture.mesh.positions)
  const indices = Uint32Array.from(fixture.mesh.indices)
  const modelType = fixture.modelType === 'hard-surface' ? 1 : 0
  const started = performance.now()
  const raw = wasm.remesh(vertices, indices, targetTriangleCount, NaN, modelType, NaN, NaN, NaN, NaN)
  const elapsedMs = performance.now() - started
  if (raw === null || raw === undefined) {
    throw new Error(`AutoRemesher 对夹具 ${fixture.id} 返回空结果`)
  }
  const output = {
    positions: raw.positions,
    faceOffsets: raw.faceOffsets,
    faceVertices: raw.faceVertices,
  }
  if (
    !(output.positions instanceof Float32Array) ||
    !(output.faceOffsets instanceof Uint32Array) ||
    !(output.faceVertices instanceof Uint32Array)
  ) {
    throw new Error(`AutoRemesher binding 返回类型不对：${fixture.id}`)
  }
  return {
    output,
    elapsedMs,
    backend: typeof raw.backend === 'string' ? raw.backend : 'autoremesher-wasm@unknown',
    rawFaceCount: typeof raw.faceCount === 'number' ? raw.faceCount : null,
    rawNonQuadFaceCount: typeof raw.nonQuadFaceCount === 'number' ? raw.nonQuadFaceCount : null,
  }
}

/**
 * 跑一个夹具：同一输入连续跑两次（确定性），第一次结果参与指标评估。
 *
 * `targetTriangleCount = 2 × targetQuadCount`：AutoRemesher 的目标是**三角**预算，
 * 上游 CLI 也按 `target-quads × 2` 换算（p252 §6.2），探针保持同一口径。
 */
function runFixture(wasm, fixture, objDir) {
  const plan = planQuadRemesh(fixture.mesh, { targetQuadCount: fixture.targetQuadCount })
  const targetTriangleCount = Math.max(1, Math.round(plan.targetQuadCount * 2))
  const first = remeshOnce(wasm, fixture, targetTriangleCount)
  const second = remeshOnce(wasm, fixture, targetTriangleCount)
  const deterministic = sameQuadMesh(first.output, second.output)
  const metrics = measureQuadProbe({
    input: fixture.mesh,
    output: first.output,
    backend: first.backend,
    requestedQuadCount: fixture.targetQuadCount,
    targetTriangleCount,
    targetEdgeLength: plan.targetEdgeLength,
    elapsedMs: first.elapsedMs,
    ...(first.rawFaceCount === null ? {} : { rawFaceCount: first.rawFaceCount }),
    ...(first.rawNonQuadFaceCount === null ? {} : { rawNonQuadFaceCount: first.rawNonQuadFaceCount }),
  })
  const gate = evaluateQuadProbeGate(metrics, fixture.kind)

  if (objDir !== null) {
    mkdirSync(objDir, { recursive: true })
    writeFileSync(join(objDir, `${fixture.id}-input.obj`), writeObj(fixture.mesh))
    writeFileSync(
      join(objDir, `${fixture.id}-quad.obj`),
      writePolygonObj(
        first.output,
        `P260 ${fixture.id} / ${fixture.targetQuadCount} quads / ${first.backend}`,
      ),
    )
  }

  return {
    id: fixture.id,
    label: fixture.label,
    kind: fixture.kind,
    modelType: fixture.modelType,
    requestedQuadCount: fixture.targetQuadCount,
    targetTriangleCount,
    targetEdgeLength: plan.targetEdgeLength,
    backend: first.backend,
    elapsedMs: first.elapsedMs,
    elapsedMsSecond: second.elapsedMs,
    deterministic,
    rawFaceCount: first.rawFaceCount,
    rawNonQuadFaceCount: first.rawNonQuadFaceCount,
    planWarnings: plan.warnings,
    metrics,
    gate,
  }
}

/** 100k 三角预算的耗时参考：不足以证明 100k 四边形达标，但能判断数量级。 */
function runPerfReference(wasm) {
  const fixture = createQuadProbeFixtures().find((candidate) => candidate.id === 'unit-cube')
  if (fixture === undefined) throw new Error('缺少 unit-cube 夹具')
  const targetTriangleCount = 100_000
  const measured = remeshOnce(wasm, fixture, targetTriangleCount)
  const quads = measured.output.faceOffsets.length - 1
  return {
    id: 'unit-cube-perf',
    targetTriangleCount,
    quads,
    elapsedMs: measured.elapsedMs,
    backend: measured.backend,
    // 线性外推只用于“是否可能是 20 s 量级”的判断，不当作实测。
    projectedMsFor100kQuads: quads > 0 ? (measured.elapsedMs * 100_000) / quads : Number.POSITIVE_INFINITY,
  }
}

function formatPercent(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : 'n/a'
}

/**
 * 目标面数扫描：同一构件换目标，看“目标偏差 / 边长偏差 / 体积误差”是否稳定。
 *
 * 单次运行（确定性已由主扫描的双跑验证）；只做指标记录，不写 OBJ。
 */
function runSweep(wasm) {
  const fixtures = createQuadProbeFixtures()
  const rows = []
  for (const id of SWEEP_FIXTURE_IDS) {
    const fixture = fixtures.find((candidate) => candidate.id === id)
    if (fixture === undefined) continue
    for (const target of SWEEP_TARGETS) {
      const plan = planQuadRemesh(fixture.mesh, { targetQuadCount: target })
      const targetTriangleCount = Math.max(1, Math.round(plan.targetQuadCount * 2))
      try {
        const measured = remeshOnce(wasm, fixture, targetTriangleCount)
        const metrics = measureQuadProbe({
          input: fixture.mesh,
          output: measured.output,
          backend: measured.backend,
          requestedQuadCount: target,
          targetTriangleCount,
          targetEdgeLength: plan.targetEdgeLength,
          elapsedMs: measured.elapsedMs,
          ...(measured.rawFaceCount === null ? {} : { rawFaceCount: measured.rawFaceCount }),
          ...(measured.rawNonQuadFaceCount === null
            ? {}
            : { rawNonQuadFaceCount: measured.rawNonQuadFaceCount }),
        })
        const gate = evaluateQuadProbeGate(metrics, fixture.kind)
        rows.push({
          id,
          targetQuadCount: target,
          targetTriangleCount,
          faceCount: metrics.stats?.faceCount ?? 0,
          quadCount: metrics.stats?.quadCount ?? 0,
          quadRatio: metrics.quadRatio,
          irregularInteriorRatio: metrics.irregularInteriorRatio,
          boundaryEdges: metrics.stats?.boundaryEdges ?? null,
          nonManifoldEdges: metrics.stats?.nonManifoldEdges ?? null,
          targetDeviation: metrics.targetDeviation,
          edgeLengthDeviation: metrics.edgeLengthDeviation,
          volumeError: metrics.volumeError,
          elapsedMs: measured.elapsedMs,
          pass: gate.pass,
          failedChecks: gate.checks.filter((check) => !check.pass).map((check) => check.id),
        })
      } catch (error) {
        rows.push({
          id,
          targetQuadCount: target,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
  return rows
}

function printSummary(report) {
  console.log('P260 QuadRemesh M4b 质量探针（AutoRemesher wasm，保留全部面）')
  console.log(`wasm: ${report.artifact.wasmPath}`)
  console.log(`sha256: ${report.artifact.wasmSha256}（${report.artifact.wasmBytes} B）`)
  console.log('')
  const header = [
    '夹具'.padEnd(18),
    '面数'.padStart(6),
    '四边'.padStart(6),
    '覆盖率'.padStart(8),
    '奇异点'.padStart(8),
    '边界'.padStart(5),
    '体积/面积误差'.padStart(13),
    '面数偏差'.padStart(9),
    '耗时'.padStart(8),
    '门槛',
  ].join(' ')
  console.log(header)
  for (const run of report.runs) {
    if (run.error !== undefined) {
      console.log(`${run.id.padEnd(18)} ERROR ${run.error}`)
      continue
    }
    const metrics = run.metrics
    const geometryError = run.kind === 'closed' ? metrics.volumeError : metrics.areaError
    console.log(
      [
        run.id.padEnd(18),
        String(metrics.stats?.faceCount ?? 0).padStart(6),
        String(metrics.stats?.quadCount ?? 0).padStart(6),
        formatPercent(metrics.quadRatio).padStart(8),
        formatPercent(metrics.irregularInteriorRatio).padStart(8),
        String(metrics.stats?.boundaryEdges ?? 'n/a').padStart(5),
        formatPercent(geometryError).padStart(13),
        formatPercent(metrics.targetDeviation).padStart(9),
        `${run.elapsedMs.toFixed(0)} ms`.padStart(8),
        run.gate.pass ? 'PASS' : 'FAIL',
      ].join(' '),
    )
    for (const check of run.gate.checks) {
      if (!check.pass) console.log(`  ✗ ${check.id}：${check.actual}（门槛 ${check.limit}）`)
    }
  }
  console.log('')
  if (report.perf !== null) {
    console.log(
      `性能参考：targetTriangles=${report.perf.targetTriangleCount} → ${report.perf.quads} 面 / ${report.perf.elapsedMs.toFixed(0)} ms；` +
        `线性外推 100k 面 ≈ ${report.perf.projectedMsFor100kQuads.toFixed(0)} ms` +
        `（门槛 ≤ ${QUAD_PROBE_GATE_THRESHOLDS.maxPer100kQuadsMs} ms，仅为外推）`,
    )
  }
  if (report.sweep !== null && report.sweep.length > 0) {
    console.log('')
    console.log('目标面数扫描（同一构件 1k / 4k / 10k）：')
    for (const row of report.sweep) {
      if (row.error !== undefined) {
        console.log(`  ${row.id.padEnd(18)} target=${String(row.targetQuadCount).padStart(5)} ERROR ${row.error}`)
        continue
      }
      console.log(
        `  ${row.id.padEnd(18)} target=${String(row.targetQuadCount).padStart(5)} → ${String(row.quadCount).padStart(5)} 四边` +
          `，面数偏差 ${formatPercent(row.targetDeviation).padStart(7)}` +
          `，边长偏差 ${formatPercent(row.edgeLengthDeviation).padStart(7)}` +
          `，体积误差 ${formatPercent(row.volumeError).padStart(7)}` +
          `，边界 ${row.boundaryEdges} / 非流形 ${row.nonManifoldEdges}` +
          `，${row.pass ? 'PASS' : `FAIL(${row.failedChecks.join(',')})`}`,
      )
    }
  }
  console.log(
    `Node RSS: ${(report.rssBytes / (1024 * 1024)).toFixed(1)} MB；确定性：` +
      report.runs
        .filter((run) => run.error === undefined)
        .map((run) => `${run.id}=${run.deterministic ? '一致' : '不一致'}`)
        .join('，'),
  )
  console.log('')
  console.log(`结论：${report.decision.pass ? '全部门槛通过' : '未通过（文档化阻塞，不注册命令）'}`)
  for (const failed of report.decision.failedFixtures) {
    console.log(`  - ${failed.id}：${failed.failedChecks.join('、')}`)
  }
}

/** 供 CLI 与验收脚本共用的一次完整探针。 */
export async function runProbe(options = {}) {
  const wasmDir = options.wasmDir ?? DEFAULT_WASM_DIR
  const artifact = inspectWasmArtifact(wasmDir)
  const wasm = await loadWasmModule(artifact)
  const objDir = options.writeObj === false ? null : (options.objDir ?? DEFAULT_OBJ_DIR)
  const startedAt = performance.now()
  const runs = []
  for (const fixture of createQuadProbeFixtures()) {
    try {
      runs.push(runFixture(wasm, fixture, objDir))
    } catch (error) {
      runs.push({
        id: fixture.id,
        label: fixture.label,
        kind: fixture.kind,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  const perf = options.perf === true ? runPerfReference(wasm) : null
  const sweep = options.sweep === false ? null : runSweep(wasm)
  const totalMs = performance.now() - startedAt
  const failedFixtures = runs
    .filter((run) => run.error !== undefined || run.gate === undefined || !run.gate.pass)
    .map((run) => ({
      id: run.id,
      failedChecks:
        run.error !== undefined
          ? ['backend-error']
          : (run.gate?.checks.filter((check) => !check.pass).map((check) => check.id) ?? []),
    }))
  const decision = {
    pass: failedFixtures.length === 0,
    failedFixtures,
    thresholds: QUAD_PROBE_GATE_THRESHOLDS,
  }
  const report = {
    tool: 'p260-quadremesh-probe',
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    backend: 'autoremesher-wasm（自建 binding，保留全部 3–6 边面）',
    upstreamCommit: '4a49f82f720f647691c09a7d8a16fa63be208aad',
    license: 'MIT（AutoRemesher ≥1.0.0）',
    artifact,
    rssBytes: process.memoryUsage().rss,
    totalMs,
    perf,
    sweep,
    runs,
    decision,
  }
  return report
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help === true) {
    console.log('用法：node packages/bio-mesh/probe/run.mjs [--wasm-dir=DIR] [--out=FILE] [--obj-dir=DIR] [--perf]')
    return
  }
  const report = await runProbe(options)
  writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`)
  if (!options.quiet) printSummary(report)
  console.log(`\nJSON：${options.out}`)
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error))
    process.exitCode = 1
  })
}
