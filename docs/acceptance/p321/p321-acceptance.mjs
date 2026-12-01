/**
 * P321 真机验收：钢结构设计缓存/结果 + 结构求解（真实 femrs WASM，不替身）。
 *
 * 用法（仓库根目录，先 `pnpm run build`）：
 *   node docs/acceptance/p321/p321-acceptance.mjs
 *
 * 覆盖：
 *  ① 结构求解：真实 femrs 求解门式刚架（D/L 两工况 + 三条组合），反力平衡；
 *  ② 钢设计结果：真实求解结果 → 设计站；ENV（envelope）组合被显式拒绝，
 *     C1/C2 仍出结果；
 *  ③ 缓存过期：改首选项 K/L/β/D-C/抗震等级、设计组、构件覆盖、文档牌号、
 *     文档截面后 `result()` 必须返回 null（不得返回旧结果）；
 *  ④ 公式回归：组合线荷载只对 linear-add 线性累加；矩形 J 对 b/h 互换对称。
 *
 * 断言 ≥20；日志写同目录 `p321-verify-log.txt`。
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CONVENTIONS, FORMAT_VERSION } from '../../../packages/bio-struct-analysis/dist/index.js'
import { StructModelStore, rectanglePrincipalMoments } from '../../../packages/bio-struct-model/dist/index.js'
import { FemrsSolver, createNodeLoader } from '../../../packages/bio-struct-solver-femrs/dist/index.js'
import { SteelDesignService } from '../../../packages/bio-plugin-steel-design/dist/index.js'
import { combinationLineLoads } from '../../../packages/bio-plugin-steel-design/src/stations.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
const FEMRS = process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p321-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const check = (label, condition, detail = '') => {
  const pass = condition === true
  checks.push({ label, pass })
  note(`${pass ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `（${detail}）`}`)
  return pass
}
const close = (actual, expected, relative = 1e-9) => {
  if (typeof actual !== 'number' || !Number.isFinite(actual)) return false
  return Math.abs(actual - expected) <= relative * Math.max(Math.abs(expected), 1)
}
const sumDof = (values, dofs, component) => {
  let total = 0
  for (let index = component; index < values.length; index += dofs) total += values[index] ?? 0
  return total
}

/* ───────────────────────── ① 文档与真实求解 ───────────────────────── */

function steelFrameDocument() {
  return {
    formatVersion: FORMAT_VERSION,
    guid: 'p321-acceptance-doc',
    name: 'P321 钢框架真机验收',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: ['GB 50017-2017'],
    nextId: 100,
    members: [
      { id: 1, kind: 'frame', name: 'C1', sectionId: 10, materialId: 20, points: [[0, 0, 0], [0, 0, 4]] },
      { id: 2, kind: 'frame', name: 'C2', sectionId: 10, materialId: 20, points: [[6, 0, 0], [6, 0, 4]] },
      { id: 3, kind: 'frame', name: 'B1', sectionId: 10, materialId: 20, points: [[0, 0, 4], [6, 0, 4]] },
    ],
    frameSections: [
      { id: 10, name: 'H400×300×10×16', shape: 'h', params: { h: 0.4, b: 0.3, tw: 0.01, tf: 0.016 } },
    ],
    surfaceSections: [],
    materials: [{ id: 20, name: 'Q355', kind: 'steel', E: 2.06e11, density: 7850 }],
    groups: [],
    supports: [
      { id: 30, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 31, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'fixed' },
    ],
    patterns: [
      { id: 40, name: '恒载', kind: 'dead', loads: [{ kind: 'line', member: 3, direction: 'local-z', q: -10000 }] },
      { id: 41, name: '活载', kind: 'live', loads: [{ kind: 'line', member: 3, direction: 'local-z', q: -5000 }] },
    ],
    loadCases: [
      { name: 'D', type: 'linear-static', loads: [{ pattern: '恒载' }], spec: { type: 'linear-static' } },
      { name: 'L', type: 'linear-static', loads: [{ pattern: '活载' }], spec: { type: 'linear-static' } },
    ],
    loadCombinations: [
      { name: 'C1', kind: 'linear-add', factors: { D: 1.2, L: 1.4 } },
      { name: 'C2', kind: 'linear-add', factors: { D: 1.0, L: 1.0 } },
      { name: 'ENV', kind: 'envelope', factors: { D: 1.0, L: 1.0 } },
    ],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

const dataDir = mkdtempSync(join(tmpdir(), 'p321-steel-data-'))
try {
  check('真机：femrs WASM 产物存在', existsSync(FEMRS), FEMRS)

  const document = steelFrameDocument()
  const store = new StructModelStore(document)
  const derived = store.derive()
  check('结构求解：3 个构件派生为 3 个 frame3d 单元', derived.model.elements.length === 3)
  check('结构求解：2 个工况进入派生 IR', (derived.model.cases ?? []).length === 2)
  check('结构求解：3 条组合进入派生 IR', (derived.model.combinations ?? []).length === 3)

  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS }) })
  const result = await solver.solve(derived.model)
  check(
    '结构求解：D / L 两工况 finished',
    result.statuses.D === 'finished' && result.statuses.L === 'finished',
    JSON.stringify(result.statuses),
  )
  check(
    '结构求解：C1 / C2 / ENV 三条组合都有结果',
    result.combinations.C1 !== undefined &&
      result.combinations.C2 !== undefined &&
      result.combinations.ENV !== undefined,
  )
  const c1 = result.combinations.C1
  const c2 = result.combinations.C2
  check(
    '结构求解：C1 竖向反力 ΣRz = 1.2×60 + 1.4×30 = 114 kN（真实内核平衡）',
    close(sumDof(c1.reactions, derived.model.dofs, 2), 114000, 1e-9),
  )
  check(
    '结构求解：C2 竖向反力 ΣRz = 60 + 30 = 90 kN',
    close(sumDof(c2.reactions, derived.model.dofs, 2), 90000, 1e-9),
  )
  check('结构求解：inputHash 为 8 位十六进制', /^[0-9a-f]{8}$/.test(result.provenance.inputHash))
  check('结构求解：provenance.solverId = femrs', result.provenance.solverId === 'femrs')
  check(
    '结构求解：D 工况位移非零且有限',
    c1.displacements !== undefined &&
      c1.displacements.some((value) => Number.isFinite(value) && Math.abs(value) > 1e-12),
  )

  /* ─────────────────── ② 钢设计：真实结果 → 结果/报告 ─────────────────── */

  const analysis = {
    documentValue: document,
    runValue: { inputHash: result.provenance.inputHash, result },
    derivedValue: derived,
    document() {
      return analysis.documentValue
    },
    result() {
      return analysis.runValue
    },
    derivedModel() {
      return analysis.derivedValue
    },
  }
  const service = new SteelDesignService({ analysis, dataDir })
  const design = service.run()
  check('钢设计：3 根框架构件全部完成验算（无整根跳过）', design.members.length === 3 && design.skippedMembers.length === 0)
  check('钢设计：结果绑定本次求解 inputHash', design.inputHash === result.provenance.inputHash)
  check('钢设计：result() 立即返回刚算出的结果', service.result() === design)
  check('钢设计：snapshot().resultStale = false', service.snapshot().resultStale === false)
  check(
    '钢设计：ENV（envelope）组合被显式拒绝，结果里只有 C1/C2',
    !design.combinations.includes('ENV') &&
      design.combinations.includes('C1') &&
      design.combinations.includes('C2'),
    design.combinations.join(','),
  )
  check(
    '钢设计：构件 1 的站结果不含 ENV 组合',
    design.members[0].stations.every((station) =>
      station.combinations.every((combination) => combination.combination !== 'ENV'),
    ),
  )
  const c1Check = design.members[0].stations[0].combinations.find((combination) => combination.combination === 'C1')
  check('钢设计：C1 组合有有限 D/C', c1Check !== undefined && typeof c1Check.dc === 'number' && Number.isFinite(c1Check.dc))
  check('钢设计：构件 1 有控制项', design.members[0].governing !== null)
  const markdown = service.report('markdown')
  check('钢设计：报告含 GB 50017-2017 与 C1', /GB 50017-2017/.test(markdown.content) && /C1/.test(markdown.content))

  /* ─────────────────── ③ 缓存过期：sidecar 每条输入 ─────────────────── */

  const expectStale = (label, mutate) => {
    service.run()
    if (service.result() === null) {
      check(label, false, '变更前结果已不可用，测试前置失败')
      return
    }
    mutate()
    const stale = service.result() === null && service.snapshot().resultStale === true
    check(label, stale)
  }

  expectStale('缓存：改首选项 defaultKx（K）→ result() 过期', () => service.updatePreferences({ defaultKx: 1.25 }))
  expectStale('缓存：改首选项 defaultLx（L）→ result() 过期', () => service.updatePreferences({ defaultLx: 5 }))
  expectStale('缓存：改首选项 defaultBetaMx（β）→ result() 过期', () => service.updatePreferences({ defaultBetaMx: 0.85 }))
  expectStale('缓存：改首选项 dcLimit（D-C）→ result() 过期', () => service.updatePreferences({ dcLimit: 0.9 }))
  expectStale('缓存：改首选项 seismicGrade（抗震等级）→ result() 过期', () =>
    service.updatePreferences({ seismicGrade: '二级' }),
  )
  expectStale('缓存：新建设计组 → result() 过期', () =>
    service.saveGroup({ id: 'g1', name: '首层柱', memberIds: [1], overrides: {} }),
  )
  expectStale('缓存：改构件覆盖 Kx → result() 过期', () => service.setMemberOverride(1, { Kx: 2 }))

  // 牌号：Q355 → Q235，E 相同（分析 inputHash 视角不变），旧 D/C 必须过期。
  service.run()
  const hashBeforeGrade = analysis.result()?.inputHash
  analysis.documentValue = {
    ...analysis.documentValue,
    materials: [{ ...analysis.documentValue.materials[0], name: 'Q235' }],
  }
  check(
    '缓存：改文档牌号时分析 inputHash 确实没变（构造真实风险）',
    analysis.result()?.inputHash === hashBeforeGrade,
  )
  check('缓存：改文档牌号 Q355→Q235 → result() 过期', service.result() === null)
  const rerunAfterGrade = service.run()
  check('钢设计：重跑后按新牌号 Q235 取 fy=235 MPa', rerunAfterGrade.members[0].fy === 235e6)

  // 截面：改 h 后旧结果过期。
  service.run()
  const section = analysis.documentValue.frameSections[0]
  analysis.documentValue = {
    ...analysis.documentValue,
    frameSections: [{ ...section, params: { ...section.params, h: 0.5 } }],
  }
  check('缓存：改文档截面高度 → result() 过期', service.result() === null)

  // 假过期：保存同一组首选项不应让结果失效（指纹不含 updatedAt）。
  const afterSection = service.run()
  service.updatePreferences({ defaultKx: 1.25 })
  check('缓存：保存相同首选项不误判过期（返回同一份结果）', service.result() === afterSection)

  /* ─────────────────── ④ 公式回归（组合语义 / 矩形 J） ─────────────────── */

  const axes = { e1: [1, 0, 0], e2: [0, 1, 0], e3: [0, 0, 1] }
  const comboDocument = {
    patterns: [
      { id: 1, name: '恒载', kind: 'dead', loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -1000 }] },
      { id: 2, name: '活载', kind: 'live', loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -2000 }] },
    ],
    loadCases: [
      { name: 'D', type: 'linear-static', loads: [{ pattern: '恒载' }], spec: { type: 'linear-static' } },
      { name: 'L', type: 'linear-static', loads: [{ pattern: '活载' }], spec: { type: 'linear-static' } },
    ],
    loadCombinations: [{ name: 'C', kind: 'linear-add', factors: { D: 1.2, L: 1.4 } }],
  }
  const linearLoads = combinationLineLoads(comboDocument, 1, 'C', axes)
  check(
    '组合线荷载：linear-add 按系数累加 qz = −(1.2×1000 + 1.4×2000) = −4000 N/m',
    linearLoads.failure === undefined && close(linearLoads.load.qz1, -4000, 1e-12),
  )
  const envelopeDocument = {
    ...comboDocument,
    loadCombinations: [{ name: 'C', kind: 'envelope', factors: { D: 1.2, L: 1.4 } }],
  }
  const envelopeLoads = combinationLineLoads(envelopeDocument, 1, 'C', axes)
  check(
    '组合线荷载：envelope 不直接线性累加，返回显式 failure',
    envelopeLoads.failure !== undefined &&
      /envelope/.test(envelopeLoads.failure) &&
      /linear-add/.test(envelopeLoads.failure) &&
      envelopeLoads.load.explicit === false,
  )

  const jNormal = rectanglePrincipalMoments({ b: 0.3, h: 0.6 })
  const jSwapped = rectanglePrincipalMoments({ b: 0.6, h: 0.3 })
  check('截面：矩形 J 对 b/h 互换对称', jNormal.J === jSwapped.J)
  check('截面：300×600 矩形 J = 3.699e-3 m⁴（不再用 0.229·b·h³）', close(jNormal.J, 3.699e-3, 1e-9))

  /* ───────────────────────── 汇总 ───────────────────────── */

  const passed = checks.filter((entry) => entry.pass).length
  const failed = checks.length - passed
  note('')
  note(`P321 真机验收：${passed} / ${checks.length} PASS，${failed} FAIL`)
  note(`数据目录：${dataDir}`)
  if (failed > 0) {
    for (const entry of checks.filter((candidate) => !candidate.pass)) note(`  FAIL：${entry.label}`)
    process.exitCode = 1
  }
} catch (error) {
  check('验收脚本执行完成（无未捕获异常）', false, error instanceof Error ? error.stack ?? error.message : String(error))
  process.exitCode = 1
} finally {
  rmSync(dataDir, { recursive: true, force: true })
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
}
