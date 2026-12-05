#!/usr/bin/env node
/**
 * v8 P2-B 组合截面**实机对拍脚本**（SRC / CFST）。
 *
 * 用法（在 examples/bio-demo-web 下）：
 *
 * ```bash
 * node scripts/verify-composite-v8.mjs
 * ```
 *
 * 输出：validate error 数、换算截面 / 质量 / EA / EI、静力平衡、模态频率、
 * 温度轴力。数字用于报告；断言在 `src/composite-v8.test.ts`，本脚本只打印
 * （方便贴进计算书 / 报告，不因浮点最后一位让 CI 红）。
 *
 * femrs 的 WASM 产物路径可用 `FEMRS_MODULE=/path/to/femrs.js` 覆盖；找不到时
 * 只打印"未找到"并退出非 0，不假装跑过。
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  firstOutcomeOfKind,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { FemrsSolver, createNodeLoader } from '@building-in-one/bio-struct-solver-femrs'

import { buildWorkspace } from '../src/model.ts'

const G = 9.80665

const env = process.env['FEMRS_MODULE']
const candidates = [
  ...(env === undefined || env === '' ? [] : [resolve(process.cwd(), env)]),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
]
const modulePath = candidates.find((candidate) => existsSync(candidate))
if (modulePath === undefined) {
  console.error('未找到 femrs 的 WASM 产物；先 wasm-pack build --target nodejs，或设 FEMRS_MODULE。')
  process.exit(2)
}

const solver = new FemrsSolver({
  load: createNodeLoader({ modulePath }),
})

const num = (value) => Number(value).toPrecision(12)

function reactionAt(result, model, nodeId, dof) {
  const index = model.nodes.findIndex((node) => node.id === nodeId)
  return result.reactions[index * (model.dofs ?? 6) + dof]
}

function displacementAt(result, model, nodeId, dof) {
  const index = model.nodes.findIndex((node) => node.id === nodeId)
  return result.displacements[index * (model.dofs ?? 6) + dof]
}

function staticOf(outcome) {
  if (outcome?.kind !== 'static') throw new Error(`不是静力结果：${outcome?.kind}`)
  return outcome.result
}

async function reportWorkspace(id) {
  const workspace = buildWorkspace(id)
  const report = validateProjectDocumentV8(workspace.document)
  const errors = report.issues.filter((issue) => issue.severity === 'error')
  const warnings = report.issues.filter((issue) => issue.severity === 'warning')
  const model = workspace.analysis
  const props = model.elements[0].props

  console.log(`\n=== ${id} ===`)
  console.log(`validate: ${errors.length} error / ${warnings.length} warning`)
  for (const issue of errors) console.log(`  ✖ ${issue.code}: ${issue.message}`)

  const A = props.A
  const Iu = props.Iu
  const Iv = props.Iv
  const E = props.E
  const mass = props.massPerLength
  console.log(`换算截面：A_eq=${num(A)} m², Iu=${num(Iu)} m⁴, Iv=${num(Iv)} m⁴`)
  console.log(`刚度：EA=${num(E * A)} N, EIu=${num(E * Iu)} N·m², EIv=${num(E * Iv)} N·m²`)
  console.log(`质量：ΣρA=${num(mass)} kg/m, ρ_eq=${num(props.density)} kg/m³, 标记=${props.densityBasis}`)

  const solved = await solver.solve(model)
  for (const [name, outcome] of Object.entries(solved.cases)) {
    if (outcome.kind !== 'static') continue
    const result = outcome.result
    let sumFx = 0
    let sumFz = 0
    for (const node of model.nodes) {
      sumFx += reactionAt(result, model, node.id, 0)
      sumFz += reactionAt(result, model, node.id, 2)
    }
    console.log(`静力「${name}」：ΣFx=${sumFx.toExponential(6)} N, ΣFz=${sumFz.toExponential(6)} N`)
  }

  // 模态：给派生 IR 追加一条模态工况（质量来自材料密度 / 等效密度）。
  const modalModel = {
    ...model,
    cases: [
      ...(model.cases ?? []).filter((entry) => entry.name !== '模态'),
      { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 5, massSource: 'dead', method: 'eigen' } },
    ],
  }
  const modalSolved = await solver.solve(modalModel)
  const modal = firstOutcomeOfKind(modalSolved, 'modal')?.modal
  if (modal !== undefined) {
    console.log(`模态：${[...modal.frequencies].slice(0, 5).map((f) => f.toFixed(4)).join(', ')} Hz`)
    if (modal.participation?.totalMass !== undefined) {
      console.log(`  参与质量（X）= ${num(modal.participation.totalMass[0])} kg`)
    }
  }
  return workspace
}

const src = await reportWorkspace('src-frame')
const cfst = await reportWorkspace('cfst-column')

// ── 解析对拍：CFST 悬臂轴压 / 侧移 / 温度 ──────────────────────────────
const cfstProps = cfst.analysis.elements[0].props
const L = 3.6
const E = cfstProps.E
const A = cfstProps.A
const I = cfstProps.Iv
const As = cfstProps.Asu
const Gmod = E / (2 * (1 + cfstProps.nu))
const P = 60_000
const bending = (P * L ** 3) / (3 * E * I)
const shear = (P * L) / (Gmod * As)
const axial = (-800_000 * L) / (E * A)
console.log(`\n=== CFST 悬臂解析对拍 ===`)
console.log(`轴压位移：解析 ${axial.toExponential(9)} m`)
console.log(`侧移：解析 ${(bending + shear).toExponential(9)} m（弯曲 ${bending.toExponential(6)} + 剪切 ${shear.toExponential(6)}）`)

// ── SRC 自重 / 温度总量 ────────────────────────────────────────────────
const srcMass = src.analysis.elements[0].props.massPerLength
const totalLength = 3.6 + 6 + 3.6
console.log(`\n=== SRC 自重 / 温度 ===`)
console.log(`线质量 ${num(srcMass)} kg/m × 总长 ${totalLength} m = ${num(srcMass * totalLength)} kg`)
console.log(`总自重 = ${num(srcMass * totalLength * G)} N`)
const srcProps = src.analysis.elements[0].props
const tempCase = src.analysis.cases?.find((entry) => entry.name === '温度')
const alpha = tempCase?.temperatureLoads?.[0]?.alpha
if (alpha !== undefined) {
  console.log(`等效 α（均匀）= ${num(alpha)} 1/K`)
  console.log(`均匀 +30 K 轴力（全长两端约束时）= EAαΔT = ${num(srcProps.E * srcProps.A * alpha * 30)} N`)
}

console.log(`\n输入哈希：SRC ${src.derived.fingerprint} / CFST ${cfst.derived.fingerprint}`)
console.log(`相对误差（示例）：EI 与手算见 src/composite-v8.test.ts 的 1e-9 断言。`)
