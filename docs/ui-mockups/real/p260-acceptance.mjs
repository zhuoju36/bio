/**
 * P260 真机验收：QuadRemesh M4b **质量探针**。
 *
 * 验收对象不是“命令能跑”，而是：
 *  ① 自建 wasm binding 保留全部面、探针数据可再生（sha256 锁定）；
 *  ② 5 个夹具的结构/水密/丢面/非四边面保留/确定性/覆盖率/奇异点/体积指标；
 *  ③ 门槛判定与 `docs/p260-quadremesh-spike.md` 的结论一致（**未通过 → 阻塞**）；
 *  ④ 目标面数扫描暴露的系统性偏差（目标/边长/非流形/粗目标体积）；
 *  ⑤ **`mesh.quadremesh` 仍然没有注册**（不冒充命令，源里搜不到）。
 *
 * 用法（仓库根目录）：
 *   node docs/ui-mockups/real/p260-acceptance.mjs
 *
 * 前提：先构建探针 wasm（产物在 /tmp，不入库）：
 *   source ~/dev/emsdk/emsdk_env.sh && packages/bio-mesh/probe/build-wasm.sh
 *
 * 断言 ≥ 15；日志写 p260-verify-log.txt。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { runProbe } from '../../../packages/bio-mesh/probe/run.mjs'
import {
  QUAD_PROBE_GATE_THRESHOLDS,
  computeArea,
  computeVolume,
  createQuadProbeFixture,
  evaluateQuadProbeGate,
  measureQuadProbe,
} from '../../../packages/bio-mesh/src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const LOG_PATH = resolve(HERE, 'p260-verify-log.txt')
const DOC_PATH = resolve(REPO, 'docs/p260-quadremesh-spike.md')
const WASM_DIR = process.env.BIO_P260_WASM_DIR ?? '/tmp/p260-quad-wasm'
const EXPECTED_WASM_SHA256 =
  '5f7d626e16a7bfbfc7ad669be169052fd0ed41fc42fd9e7c528b3a7acc713329'

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const percent = (value) => `${(value * 100).toFixed(2)}%`

function findRun(report, id) {
  return report.runs.find((run) => run.id === id)
}

function quadGrid() {
  const positions = []
  for (let row = 0; row <= 2; row += 1) {
    for (let column = 0; column <= 2; column += 1) positions.push(column, row, 0)
  }
  return {
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16]),
    faceVertices: Uint32Array.from([0, 1, 4, 3, 1, 2, 5, 4, 3, 4, 7, 6, 4, 5, 8, 7]),
  }
}

async function main() {
  note(`# P260 验收日志（QuadRemesh M4b 质量探针）`)
  note(`- 时间：${new Date().toISOString()}`)
  note(`- wasm 目录：${WASM_DIR}`)
  note('')

  const report = await runProbe({ wasmDir: WASM_DIR, sweep: true, writeObj: true })

  /* ───────── ① 构建产物与可复现性 ───────── */
  expect(
    report.artifact.wasmBytes > 0 && report.artifact.wasmBytes <= 2 * 1024 * 1024,
    'wasm 产物存在且 ≤2 MB（部署门槛）',
    `${report.artifact.wasmBytes} B`,
  )
  expect(
    report.artifact.wasmSha256 === EXPECTED_WASM_SHA256,
    'wasm sha256 与文档锁定值一致（pinned commit + 自建 binding）',
    report.artifact.wasmSha256,
  )
  expect(
    report.upstreamCommit === '4a49f82f720f647691c09a7d8a16fa63be208aad',
    '上游 commit = 4a49f82（MIT，1.2.0）',
    report.upstreamCommit,
  )
  expect(
    report.runs.length === 5 && report.runs.every((run) => run.error === undefined),
    '5 个夹具全部跑出结果（没有后端崩溃）',
    report.runs.map((run) => run.id).join(','),
  )

  /* ───────── ② 结构 / 丢面 / 非四边面保留 ───────── */
  expect(
    report.runs.every((run) => run.metrics.validationIssues.length === 0),
    '全部输出通过 validateQuadMesh（0 结构问题）',
    report.runs
      .map((run) => `${run.id}:${run.metrics.validationIssues.length}`)
      .join(','),
  )
  expect(
    report.runs.every((run) => run.metrics.faceLoss === 0),
    '不丢面（输出面数 = 后端自报面数）',
    report.runs.map((run) => `${run.id}:${run.metrics.faceLoss}`).join(','),
  )
  const wall = findRun(report, 'wall-with-opening')
  const lWall = findRun(report, 'l-wall')
  expect(
    report.runs.every(
      (run) =>
        run.metrics.stats !== null &&
        run.metrics.stats.faceCount - run.metrics.stats.quadCount ===
          run.metrics.rawNonQuadFaceCount,
    ),
    '非四边面被保留（三角/五边计数与后端一致）',
    `墙板五边 ${wall.metrics.rawNonQuadFaceCount}、L 墙五边 ${lWall.metrics.rawNonQuadFaceCount}`,
  )
  expect(
    wall.metrics.rawNonQuadFaceCount === 6 && lWall.metrics.rawNonQuadFaceCount === 4,
    '带洞墙板 6 个五边形 / L 墙 4 个五边形（旧 npm binding 会丢掉它们）',
    `墙板 ${wall.metrics.faceSizeHistogram.map((bucket) => `${bucket.size}x${bucket.count}`).join(' ')}`,
  )

  /* ───────── ③ 闭合水密 / 开放边界改写 ───────── */
  for (const id of ['wall-with-opening', 'l-wall', 'thin-wall-box']) {
    const run = findRun(report, id)
    expect(
      run.metrics.stats?.boundaryEdges === 0 && run.metrics.stats?.nonManifoldEdges === 0,
      `${id} 主目标闭合水密（边界 0 / 非流形 0）`,
      `边界 ${run.metrics.stats?.boundaryEdges}、非流形 ${run.metrics.stats?.nonManifoldEdges}、Euler ${run.metrics.stats?.eulerCharacteristic}`,
    )
  }
  const plane = findRun(report, 'open-plane')
  expect(
    plane.metrics.stats !== null &&
      plane.metrics.stats.boundaryEdges > 4 &&
      plane.metrics.boundaryDeviation > QUAD_PROBE_GATE_THRESHOLDS.maxOpenBoundaryDeviation,
    '开放平面边界被改写（116 条边界边、偏差 >1% 对角线）',
    `${plane.metrics.stats?.boundaryEdges} 条，${percent(plane.metrics.boundaryDeviation)}`,
  )

  /* ───────── ④ 质量指标与确定性 ───────── */
  expect(
    report.runs.every((run) => run.metrics.quadRatio >= QUAD_PROBE_GATE_THRESHOLDS.minQuadRatio),
    '全部夹具四边覆盖率 ≥90%',
    report.runs.map((run) => `${run.id}:${percent(run.metrics.quadRatio)}`).join(','),
  )
  expect(
    report.runs.every(
      (run) =>
        run.metrics.irregularInteriorRatio <=
        QUAD_PROBE_GATE_THRESHOLDS.maxIrregularInteriorRatio,
    ),
    '全部夹具内部奇异点 ≤5%',
    report.runs
      .map((run) => `${run.id}:${percent(run.metrics.irregularInteriorRatio)}`)
      .join(','),
  )
  expect(
    report.runs.every((run) => run.deterministic === true),
    '同输入双跑逐位一致（单线程 wasm 确定性）',
    report.runs.map((run) => `${run.id}:${run.deterministic ? '一致' : '不一致'}`).join(','),
  )
  expect(
    report.runs.every(
      (run) =>
        run.kind === 'open' ||
        run.metrics.volumeError <= QUAD_PROBE_GATE_THRESHOLDS.maxClosedVolumeError,
    ),
    '生产密度下闭合构件体积误差 ≤2%',
    report.runs
      .filter((run) => run.kind === 'closed')
      .map((run) => `${run.id}:${percent(run.metrics.volumeError)}`)
      .join(','),
  )

  /* ───────── ⑤ 门槛判定 = 文档结论（不通过 → 阻塞） ───────── */
  expect(
    report.decision.pass === false &&
      report.decision.failedFixtures.length === 3 &&
      ['wall-with-opening', 'l-wall', 'open-plane'].every((id) =>
        report.decision.failedFixtures.some((failed) => failed.id === id),
      ),
    '总判定为“不通过”，失败夹具 = 墙板 / L 墙 / 开放平面（与报告一致）',
    report.decision.failedFixtures.map((failed) => `${failed.id}(${failed.failedChecks.join('+')})`).join(' '),
  )
  expect(
    wall.metrics.targetDeviation > QUAD_PROBE_GATE_THRESHOLDS.maxTargetDeviation &&
      lWall.metrics.targetDeviation > QUAD_PROBE_GATE_THRESHOLDS.maxTargetDeviation &&
      wall.metrics.edgeLengthDeviation > QUAD_PROBE_GATE_THRESHOLDS.maxEdgeLengthDeviation,
    '墙板/L 墙目标面数与目标边长超门槛（系统性偏差，不是单点）',
    `墙板 ${percent(wall.metrics.targetDeviation)}/${percent(wall.metrics.edgeLengthDeviation)}，L 墙 ${percent(lWall.metrics.targetDeviation)}/${percent(lWall.metrics.edgeLengthDeviation)}`,
  )
  const thin = findRun(report, 'thin-wall-box')
  const cube = findRun(report, 'unit-cube')
  expect(
    thin.gate?.pass === true && cube.gate?.pass === true,
    '薄壁箱体与单位立方体在各自主目标下全过（不是“全盘否定”）',
    `薄壁箱 ${thin.gate?.pass}、立方体 ${cube.gate?.pass}`,
  )

  /* ───────── ⑥ 目标扫描：系统性偏差与高密度缺陷 ───────── */
  const sweep = report.sweep ?? []
  expect(
    sweep.length === 9,
    '目标扫描覆盖 3 构件 × 1k/4k/10k',
    sweep.map((row) => `${row.id}@${row.targetQuadCount}`).join(','),
  )
  const sweepAt = (id, target) =>
    sweep.find((row) => row.id === id && row.targetQuadCount === target)
  const wall10k = sweepAt('wall-with-opening', 10_000)
  const lWall4k = sweepAt('l-wall', 4000)
  const thin1k = sweepAt('thin-wall-box', 1000)
  const thin10k = sweepAt('thin-wall-box', 10_000)
  expect(
    wall10k?.nonManifoldEdges > 0 && lWall4k?.nonManifoldEdges > 0,
    '高密度下出现非流形边（保留非四边面解决边界边，但没解决上游缺陷）',
    `墙板 10k 非流形 ${wall10k?.nonManifoldEdges}、L 墙 4k 非流形 ${lWall4k?.nonManifoldEdges}`,
  )
  expect(
    sweepAt('wall-with-opening', 1000)?.volumeError >
      QUAD_PROBE_GATE_THRESHOLDS.maxClosedVolumeError,
    '1k 粗目标墙板体积误差超 2%（“生产密度”必须写进验收）',
    percent(sweepAt('wall-with-opening', 1000)?.volumeError ?? 0),
  )
  expect(
    thin1k?.pass === true && thin10k?.pass === false,
    '薄壁箱体 1k 过、10k 目标偏差 26.4% 失败（目标偏差随密度变差）',
    `1k=${thin1k?.pass?.toString()}，10k=${thin10k?.pass?.toString()}`,
  )

  /* ───────── ⑦ 纯函数门槛（合成网格，不依赖 wasm） ───────── */
  const planeFixture = createQuadProbeFixture('open-plane')
  const gridGate = evaluateQuadProbeGate(
    measureQuadProbe({
      input: planeFixture.mesh,
      output: quadGrid(),
      backend: 'acceptance-grid',
      requestedQuadCount: 4,
      targetTriangleCount: 8,
      targetEdgeLength: 1,
      elapsedMs: 1,
      rawFaceCount: 4,
      rawNonQuadFaceCount: 0,
    }),
    'open',
  )
  expect(
    gridGate.pass === true,
    '纯函数门槛：2×2 平面四边网格（4 面）全过',
    gridGate.checks.filter((item) => !item.pass).map((item) => item.id).join(',') || 'all pass',
  )

  /* ───────── ⑧ 不注册命令（不冒充） ───────── */
  let commandHits = ''
  try {
    commandHits = execFileSync(
      'git',
      ['grep', '-n', 'quadremesh', '--', 'packages/bio-plugin-cad3d/client', 'examples/bio-demo-web/src'],
      { cwd: REPO, encoding: 'utf8' },
    )
  } catch (error) {
    // git grep 无匹配时退出码 1；其他错误（非仓库）视为失败。
    if (error.status !== 1) throw error
    commandHits = ''
  }
  expect(
    commandHits.trim() === '',
    '`mesh.quadremesh` 未注册（client/示例源码中不存在）',
    commandHits.trim() === '' ? '0 处' : commandHits.slice(0, 120),
  )

  /* ───────── ⑨ 文档一致性 ───────── */
  expect(
    existsSync(DOC_PATH) &&
      (() => {
        const text = readFileSync(DOC_PATH, 'utf8')
        return (
          text.includes('2,318') &&
          text.includes('42.05%') &&
          text.includes('7.23%') &&
          text.includes('不注册 `mesh.quadremesh`')
        )
      })(),
    '实测报告的墙板面数/目标偏差/边界偏差/阻塞结论与本次数据一致',
    existsSync(DOC_PATH) ? 'p260-quadremesh-spike.md' : '报告缺失',
  )
  expect(
    Math.abs(computeVolume(createQuadProbeFixture('wall-with-opening').mesh) - 1.952) < 1e-5 &&
      Math.abs(computeArea(createQuadProbeFixture('l-wall').mesh) - 51.12) < 1e-4,
    '夹具硬不变量（墙板体积 1.952 m³ / L 墙面积 51.12 m²）',
    `wall=${computeVolume(createQuadProbeFixture('wall-with-opening').mesh).toFixed(4)}`,
  )
}

let fatal = null
try {
  await main()
} catch (error) {
  fatal = error instanceof Error ? (error.stack ?? error.message) : String(error)
  note(`FATAL ${fatal}`)
} finally {
  const passed = checks.filter((check) => check.pass === true).length
  const failed = checks.length - passed
  note('')
  note(`- 结论：${fatal === null && failed === 0 ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null || failed > 0) process.exitCode = 1
}
