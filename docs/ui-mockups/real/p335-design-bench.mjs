/**
 * P335 设计验算性能基准：钢 / 混凝土，1k / 10k 构件 × 10 / 100 组合。
 *
 * 只测**设计站**（不派生、不求解）：文档、求解结果与派生模型都是合成的，
 * 这样耗时只反映「读已有结果 → 沿杆长采样 → 逐站判据 → 汇总」本身。
 * 求解耗时与设计无关，混进来会让前后对比失去意义。
 *
 * 每个规模测四段：
 *
 *  1. `runSteelDesign` / `runConcreteDesign` 直接调用的墙钟 / CPU / 峰值 RSS；
 *  2. `SteelDesignService.run` / `ConcreteDesignService.run` 端到端（含
 *     sidecar 读取、设计输入指纹 SHA-256、结果缓存写入）；
 *  3. HTTP 响应体大小：**逐构件** `JSON.stringify` 求字节数并计时（1k×100
 *     的结果整串序列化已超过 V8 字符串上限，不能一次 stringify）；
 *  4. 结果对象的 `structuredClone` 耗时——这是 worker 并行时把结果从
 *     worker 传回主线程的**最低**代价（还没算消息队列与合并）。
 *
 * 用法（仓库根目录）：
 *
 * ```bash
 * pnpm run build           # 首次需要，src 里 import 的 workspace 包走 dist
 * node --max-old-space-size=16384 docs/ui-mockups/real/p335-design-bench.mjs
 * ```
 *
 * 10k×100 不跑：结果对象在 15 GB 堆上会 OOM（见 p335 报告）。基准脚本拒绝
 * 悄悄缩水——规模由 `SIZES` 显式列出，跑不了就报告跑不了。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  runSteelDesign,
} from '../../../packages/bio-plugin-steel-design/src/design.ts'
import { emptySidecar as emptySteelSidecar } from '../../../packages/bio-plugin-steel-design/src/sidecar.ts'
import { SteelDesignService } from '../../../packages/bio-plugin-steel-design/src/service.ts'
import {
  runConcreteDesign,
} from '../../../packages/bio-plugin-concrete-design/src/design.ts'
import { emptySidecar as emptyConcreteSidecar } from '../../../packages/bio-plugin-concrete-design/src/sidecar.ts'
import { ConcreteDesignService } from '../../../packages/bio-plugin-concrete-design/src/service.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = resolve(HERE, 'p335-design-bench.json')

/** 规模：构件数 × 组合数。 */
const SIZES = [
  { members: 1_000, combinations: 10 },
  { members: 10_000, combinations: 10 },
  { members: 1_000, combinations: 100 },
]

const MB = 1024 * 1024

function mb(bytes) {
  return Number((bytes / MB).toFixed(1))
}

function ms(value) {
  return Number(value.toFixed(0))
}

/**
 * 合成一份「每根构件一个两结点 frame3d 单元」的模型 + 结果 + 派生映射。
 *
 * 构件交替为柱（竖向）与梁（水平），截面取各插件的常用截面；每根构件的
 * 端力沿杆长恒定（V=0、端弯矩同号），因此 7 个采样站的内力相同——这是
 * **最有利**于判据的输入，不含额外失败/跳过分支。
 */
function buildFixture(kind, memberCount, combinationCount) {
  const column = kind === 'steel'
  const members = []
  const elements = []
  const nodes = []
  const memberToElements = new Map()

  for (let index = 0; index < memberCount; index++) {
    const id = index + 1
    const isColumn = index % 2 === 0
    const points = isColumn
      ? column
        ? [
            [0, 0, 0],
            [0, 0, 4],
          ]
        : [
            [0, 0, 0],
            [0, 0, 3],
          ]
      : [
          [0, 0, 0],
          [6, 0, 0],
        ]
    members.push({
      id,
      kind: 'frame',
      name: `${isColumn ? '柱' : '梁'}-${id}`,
      points,
      // 钢：柱/梁共用同一 H 型钢；混凝土：柱 500×500、梁 300×600。
      sectionId: kind === 'steel' ? 10 : isColumn ? 10 : 11,
      materialId: 20,
    })
    nodes.push({ id: 2 * id - 1, coords: points[0] })
    nodes.push({ id: 2 * id, coords: points[1] })
    elements.push({ id, type: 'frame3d', nodes: [2 * id - 1, 2 * id] })
    memberToElements.set(id, [id])
  }

  const frameSections =
    kind === 'steel'
      ? [{ id: 10, name: 'H400×300×12×16', shape: 'h', params: { h: 0.4, b: 0.3, tw: 0.012, tf: 0.016 } }]
      : [
          { id: 10, name: '矩形 500×500', shape: 'rect', params: { b: 0.5, h: 0.5 } },
          { id: 11, name: '矩形 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } },
        ]
  const materials =
    kind === 'steel'
      ? [{ id: 20, name: 'Q355', kind: 'steel', E: 2.06e11 }]
      : [{ id: 20, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }]

  const document = {
    formatVersion: 'bench',
    guid: `bench-${kind}`,
    name: `P335 ${kind} bench`,
    units: 'SI',
    conventions: {},
    specializations: [],
    codes: [],
    nextId: 100,
    members,
    frameSections,
    surfaceSections: [],
    materials,
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: Array.from({ length: combinationCount }, (_value, index) => ({
      name: `C${index + 1}`,
      kind: 'linear-add',
      factors: {},
    })),
    analysisConfig: { discretization: { segmentsPerMember: 1 }, assumptions: {} },
  }

  const combinations = {}
  for (let c = 0; c < combinationCount; c++) {
    const values = new Float64Array(memberCount * 12)
    for (let index = 0; index < memberCount; index++) {
      const base = index * 12
      const isColumn = index % 2 === 0
      // 12 元组 → 截面内力：i 端 N=-tuple[0]、My=-tuple[4]、Mz=-tuple[5]；
      // j 端 N=tuple[6]、My=tuple[10]、Mz=tuple[11]。
      if (kind === 'steel') {
        values[base + 0] = 500e3
        values[base + 6] = -500e3
        values[base + 4] = -100e3
        values[base + 10] = 100e3
        values[base + 5] = -20e3
        values[base + 11] = 20e3
      } else if (isColumn) {
        values[base + 0] = 800e3
        values[base + 6] = -800e3
        values[base + 4] = -200e3
        values[base + 10] = 200e3
      } else {
        values[base + 4] = -200e3
        values[base + 10] = 200e3
      }
    }
    const offsets = new Uint32Array(memberCount + 1)
    for (let index = 0; index <= memberCount; index++) offsets[index] = index * 12
    const elementIds = new Uint32Array(memberCount)
    for (let index = 0; index < memberCount; index++) elementIds[index] = index + 1
    combinations[`C${c + 1}`] = {
      localEndForces: {
        values,
        offsets,
        elementIds,
        bases: Array(memberCount).fill('local'),
        types: Array(memberCount).fill('frame3d'),
      },
    }
  }

  const run = {
    inputHash: `bench-${kind}-${memberCount}-${combinationCount}`,
    result: {
      cases: {},
      combinations,
      provenance: { solverId: 'bench', inputHash: 'bench', elapsedMs: 1, ranAt: '1970-01-01T00:00:00.000Z' },
      statuses: {},
      problems: {},
    },
  }
  const derived = { model: { dofs: 6, nodes, elements }, memberToElements }
  const analysis = {
    document: () => document,
    result: () => run,
    derivedModel: () => derived,
  }
  return { analysis, document, run, derived }
}

function timed(fn) {
  const cpuStart = process.cpuUsage()
  const start = performance.now()
  const value = fn()
  const wallMs = performance.now() - start
  const cpu = process.cpuUsage(cpuStart)
  return { value, wallMs, cpuMs: (cpu.user + cpu.system) / 1000 }
}

function jsonSizeOf(members) {
  const start = performance.now()
  let bytes = 0
  for (const member of members) bytes += JSON.stringify(member).length
  return { bytes, ms: performance.now() - start }
}

/**
 * 分块 `structuredClone` 结果，模拟 worker 按 chunk 回传结果。
 *
 * 整份 clone 会让「原结果 + 副本」同时驻留，混凝土 10k×10 会顶到内存上限；
 * 分块后峰值只多一个 chunk，并且这正是 worker 实际的消息粒度。
 */
function cloneMembersByChunks(members, chunkSize = 200) {
  const start = performance.now()
  let count = 0
  for (let index = 0; index < members.length; index += chunkSize) {
    const copy = structuredClone(members.slice(index, index + chunkSize))
    count += copy.length
  }
  return { ms: performance.now() - start, count }
}

function runSize(kind) {
  const { members, combinations } = kind.size
  const fixture = buildFixture(kind.kind, members, combinations)
  const state = kind.kind === 'steel'
    ? emptySteelSidecar(`bench-${kind.kind}`)
    : emptyConcreteSidecar(`bench-${kind.kind}`)
  const runDesign = kind.kind === 'steel' ? runSteelDesign : runConcreteDesign

  const rssBefore = process.memoryUsage().rss
  const direct = timed(() => runDesign(fixture.analysis, state))
  const rssAfter = process.memoryUsage().rss
  let result = direct.value

  const directSummary = JSON.stringify(result.summary)
  const directMemberCount = result.members.length
  const directSkippedCount = result.skippedMembers.length
  const summary = result.summary

  const json = jsonSizeOf(result.members)
  const cloneResult = cloneMembersByChunks(result.members)
  const cloneInput = timed(() => structuredClone({ document: fixture.document, run: fixture.run, derived: fixture.derived }))
  cloneInput.value = null
  // 先释放直接调用的结果，再测 service：否则两份完整结果同时驻留。
  result = null

  const dataDir = mkdtempSync(join(tmpdir(), `p335-${kind.kind}-`))
  const service = kind.kind === 'steel'
    ? new SteelDesignService({ analysis: fixture.analysis, dataDir })
    : new ConcreteDesignService({ analysis: fixture.analysis, dataDir })
  const serviceRun = timed(() => service.run())
  const sameSummary = JSON.stringify(serviceRun.value.summary) === directSummary
  const sameMembers =
    serviceRun.value.members.length === directMemberCount &&
    serviceRun.value.skippedMembers.length === directSkippedCount

  return {
    members,
    combinations,
    stationsPerMember: summary.stationCount / Math.max(1, directMemberCount),
    result: {
      members: directMemberCount,
      skippedMembers: directSkippedCount,
      stationCount: summary.stationCount,
      checkCount: summary.checkCount,
      maxDc: summary.maxDc,
    },
    direct: { wallMs: ms(direct.wallMs), cpuMs: ms(direct.cpuMs) },
    service: {
      wallMs: ms(serviceRun.wallMs),
      cpuMs: ms(serviceRun.cpuMs),
      sameSummary,
      sameMembers,
    },
    output: { jsonMB: mb(json.bytes), jsonMs: ms(json.ms) },
    transfer: { cloneResultMs: ms(cloneResult.ms), cloneInputMs: ms(cloneInput.wallMs), clonedMembers: cloneResult.count },
    memory: { rssBeforeMB: mb(rssBefore), rssAfterMB: mb(rssAfter), rssDeltaMB: mb(rssAfter - rssBefore) },
  }
}

function runKind(kind) {
  const sizes = {}
  for (const size of SIZES) {
    const key = `${size.members}x${size.combinations}`
    process.stderr.write(`[p335-bench] ${kind} ${key} ...\n`)
    sizes[key] = runSize({ kind, size })
    process.stderr.write(`[p335-bench] ${kind} ${key} done\n`)
  }
  return sizes
}

const only = process.argv.includes('--only')
  ? process.argv[process.argv.indexOf('--only') + 1]
  : undefined

// `--only` 分两次跑时保留另一次的结果：两个插件的结果都很大，分进程跑
// 可以避免上一规模的结果/克隆副本把下一次测量的内存抬高（甚至 OOM）。
let previous = {}
try {
  previous = JSON.parse(readFileSync(OUT, 'utf8'))
} catch {
  // 首次运行没有旧文件，正常。
}

const output = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}/${process.arch}`,
  cpuModel: (await import('node:os')).cpus()[0]?.model ?? 'unknown',
  cpuCount: (await import('node:os')).cpus().length,
  sizes: SIZES,
  note:
    '站数 = 默认采样（端部 + 5 内点 = 7 站/构件）；10k×100 未跑：结果对象在 15 GB 堆上 OOM。',
  steel: only === undefined || only === 'steel' ? runKind('steel') : previous.steel,
  concrete: only === undefined || only === 'concrete' ? runKind('concrete') : previous.concrete,
}

writeFileSync(OUT, `${JSON.stringify(output, null, 2)}\n`)
process.stderr.write(`[p335-bench] wrote ${OUT}\n`)
