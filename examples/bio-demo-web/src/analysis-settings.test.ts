/**
 * 求解设置写入口（`POST /api/struct/analysis-settings`）的契约测试。
 *
 * 钉住的决策点：
 *
 * 1. **只写 analysisConfig，不走整份替换**：写入后撤销一次回到原设置，
 *    文档的其它字段（构件/工况/guid）一个都没动；
 * 2. **`inputHash` 真的变了**：换分析类型/阶数必须让旧结果过期——这是
 *    "设置写进去了"唯一的机器可判定证据；
 * 3. 校验在写入之前：非法阶数 / 不存在的参考工况 → 400 且**文档不变**；
 * 4. 未知字段报错（拼错字段不能被静默忽略）；
 * 5. warning 随成功响应返回（死字段、非对应类型下的设置），不算失败。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  hashAnalysisModel,
} from '@zhuoju36/bio-struct-analysis'
import { StructWorkbench } from '@zhuoju36/bio-plugin-struct-workbench'

import {
  ANALYSIS_SETTINGS_PATCH_KEYS,
  analysisSettingsRequest,
  mergeAnalysisSettings,
} from './analysis-settings.ts'
import type { AnalysisSettingsService } from './analysis-settings.ts'
import { portalFrameDocument } from './struct-wiring-test-helpers.ts'

/** 不需要求解器的工作台：本文件只验证"编辑/派生/哈希"，不求解。 */
function createWorkbench(): StructWorkbench {
  return new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
}

function openWorkbench(document = portalFrameDocument()): StructWorkbench {
  const workbench = createWorkbench()
  workbench.open(document)
  return workbench
}

/** 当前派生 IR 的哈希；派生失败时让用例显式失败（而不是静默 undefined）。 */
function inputHashOf(service: AnalysisSettingsService): string {
  const derived = service.derivedModel?.()
  assert.ok(derived !== undefined, '门式刚架夹具必须可派生')
  return hashAnalysisModel(derived.model)
}

test('写设置：分析类型 + 模态阶数写入文档，inputHash 改变，其它字段不动', () => {
  // 同一份文档实例：`portalFrameDocument()` 每次都发新 guid，比较"其它字段没动"
  // 必须拿打开时那一份，而不是重新造的等价文档。
  const original = portalFrameDocument()
  const workbench = openWorkbench(original)
  const beforeHash = inputHashOf(workbench)

  const attempt = analysisSettingsRequest(workbench, {
    patch: { type: 'modal', modal: { numModes: 6 } },
  })
  assert.equal(attempt.ok, true)
  if (!attempt.ok) return

  const config = workbench.document().analysisConfig
  assert.equal(config.type, 'modal')
  assert.deepEqual(config.modal, { numModes: 6 })
  assert.equal(config.discretization.segmentsPerMember, 1, '没改的字段必须原样保留')
  assert.match(attempt.inputHash ?? '', /^[0-9a-f]+$/i)
  assert.notEqual(attempt.inputHash, beforeHash, '换分析类型必须让旧结果过期')
  assert.equal(
    attempt.issues.filter((issue) => issue.severity === 'error').length,
    0,
    '成功响应里不应有 error 级问题',
  )

  // 撤销能力在 store 的命令栈上（`store.test.ts` 的 setAnalysisConfig 用例覆盖）；
  // 工作台服务面本身没有暴露 undo（文档级撤销见 src/struct-undo.ts）。
  // 这里验证"只换了 analysisConfig"：其它字段一个都没动（不是整份替换）。
  const after = workbench.document()
  assert.equal(after.guid, original.guid)
  assert.deepEqual(after.members, original.members)
  assert.deepEqual(after.loadCases, original.loadCases)
})

test('写设置：换回线性静力后 inputHash 回到原值（同一物理输入不制造第二份哈希）', () => {
  const workbench = openWorkbench()
  const beforeHash = inputHashOf(workbench)

  const modal = analysisSettingsRequest(workbench, {
    patch: { type: 'modal', modal: { numModes: 6 } },
  })
  assert.equal(modal.ok, true)

  const back = analysisSettingsRequest(workbench, { patch: { type: 'linear' } })
  assert.equal(back.ok, true)
  if (!back.ok) return
  assert.equal(back.inputHash, beforeHash)
  // 回到 linear 时 modal 设置仍存文档里（用户没删），校验器给"不生效"warning。
  assert.equal(workbench.document().analysisConfig.modal?.numModes, 6)
  assert.ok(
    back.issues.some((issue) => issue.code === 'analysis-modal-not-applied'),
    '存着但不生效的设置必须出现在 warning 里',
  )
})

test('写设置：屈曲阶数 + 参考工况写入文档；不存在的参考工况 → 400 且文档不变', () => {
  const workbench = openWorkbench()
  const ok = analysisSettingsRequest(workbench, {
    patch: {
      type: 'buckling',
      buckling: { numModes: 4, referenceCase: '恒载' },
    },
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(workbench.document().analysisConfig.buckling, {
    numModes: 4,
    referenceCase: '恒载',
  })

  const before = workbench.document().analysisConfig
  const bad = analysisSettingsRequest(workbench, {
    patch: { buckling: { numModes: 4, referenceCase: '不存在的工况' } },
  })
  assert.equal(bad.ok, false)
  if (bad.ok) return
  assert.equal(bad.error.code, 'analysis-settings-invalid')
  assert.match(bad.error.message, /buckling-reference-case-missing/)
  assert.match(bad.error.message, /恒载/)
  assert.deepEqual(workbench.document().analysisConfig, before, '校验失败不得留下半截写入')
})

test('写设置：非法阶数（0 / 201 / 小数）→ 400，文档不变', () => {
  const workbench = openWorkbench()
  const before = workbench.document().analysisConfig
  for (const numModes of [0, 201, 1.5]) {
    const attempt = analysisSettingsRequest(workbench, {
      patch: { type: 'modal', modal: { numModes } },
    })
    assert.equal(attempt.ok, false, `numModes=${String(numModes)} 必须被拒绝`)
    if (attempt.ok) continue
    assert.equal(attempt.error.code, 'analysis-settings-invalid')
    assert.match(attempt.error.message, /analysis-modal-num-modes-invalid/)
  }
  assert.deepEqual(workbench.document().analysisConfig, before)
})

test('写设置：未知字段报错（拼错不能显示"保存成功"）', () => {
  const workbench = openWorkbench()
  const before = workbench.document().analysisConfig
  const attempt = analysisSettingsRequest(workbench, {
    patch: { modle: { numModes: 6 } },
  })
  assert.equal(attempt.ok, false)
  if (attempt.ok) return
  assert.equal(attempt.error.code, 'unknown-field')
  assert.match(attempt.error.message, /"modle"/)
  assert.match(attempt.error.message, new RegExp(ANALYSIS_SETTINGS_PATCH_KEYS[0] ?? 'type'))
  assert.deepEqual(workbench.document().analysisConfig, before)
})

test('写设置：缺 patch / 请求体不是对象 → 明确报错（不猜"整份配置"）', () => {
  const workbench = openWorkbench()
  for (const payload of [null, 'x', {}, { patch: 'x' }, { patch: [] }]) {
    const attempt = analysisSettingsRequest(workbench, payload)
    assert.equal(attempt.ok, false, `${JSON.stringify(payload)} 必须被拒绝`)
    if (attempt.ok) continue
    assert.ok(
      attempt.error.code === 'invalid-body' || attempt.error.code === 'missing-patch',
      `失败码应为 invalid-body / missing-patch，实际 ${attempt.error.code}`,
    )
  }
})

test('写设置：没有打开文档 → document-missing（不伪造一份空文档）', () => {
  const service: AnalysisSettingsService = {
    document: () => {
      throw new Error('还没有打开文档')
    },
    edit: () => {
      throw new Error('不应被调用')
    },
  }
  const attempt = analysisSettingsRequest(service, { patch: { type: 'linear' } })
  assert.equal(attempt.ok, false)
  if (attempt.ok) return
  assert.equal(attempt.error.code, 'document-missing')
  assert.match(attempt.error.message, /还没有打开文档/)
  assert.match(attempt.error.message, /\/api\/struct\/open/)
})

test('写设置：patch 值为 null 删除可选字段（回到缺省阶数）', () => {
  const workbench = openWorkbench()
  analysisSettingsRequest(workbench, { patch: { type: 'modal', modal: { numModes: 6 } } })
  assert.deepEqual(workbench.document().analysisConfig.modal, { numModes: 6 })

  const removed = analysisSettingsRequest(workbench, { patch: { modal: null } })
  assert.equal(removed.ok, true)
  assert.equal(workbench.document().analysisConfig.modal, undefined)
  if (!removed.ok) return
  assert.equal(
    removed.analysisConfig.modal,
    undefined,
    '响应里的 analysisConfig 也必须反映删除（客户端不必再读文档）',
  )
})

test('写设置：死字段（离散化段数 >1 / 质量源 dead+live）保存成功但带 warning', () => {
  const workbench = openWorkbench()
  const attempt = analysisSettingsRequest(workbench, {
    patch: {
      type: 'modal',
      modal: { numModes: 6 },
      massSource: 'dead+live',
      discretization: { segmentsPerMember: 2, shellTargetSize: 1.5 },
    },
  })
  assert.equal(attempt.ok, true)
  if (!attempt.ok) return
  const codes = attempt.issues.map((issue) => issue.code)
  assert.ok(codes.includes('analysis-mass-source-not-applied'))
  assert.ok(codes.includes('analysis-segments-not-applied'))
  assert.deepEqual(workbench.document().analysisConfig.discretization, {
    segmentsPerMember: 2,
    shellTargetSize: 1.5,
  })
})

test('写设置：没有 derivedModel 的能力也能保存（只是给不出 inputHash）', () => {
  const workbench = openWorkbench()
  const withoutDerived: AnalysisSettingsService = {
    document: () => workbench.document(),
    edit: (mutate) => workbench.edit(mutate),
  }
  const attempt = analysisSettingsRequest(withoutDerived, {
    patch: { type: 'modal', modal: { numModes: 3 } },
  })
  assert.equal(attempt.ok, true)
  if (!attempt.ok) return
  assert.equal(attempt.inputHash, undefined)
  assert.match(attempt.inputHashError ?? '', /derivedModel/)
  assert.equal(workbench.document().analysisConfig.modal?.numModes, 3, '编辑仍然生效')
})

test('mergeAnalysisSettings：白名单与 null 删除语义（不依赖工作台也能测）', () => {
  const current = {
    type: 'linear' as const,
    discretization: { segmentsPerMember: 1 },
    assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    modal: { numModes: 6 },
  }
  const merged = mergeAnalysisSettings(current, { type: 'buckling', modal: null })
  assert.ok(merged.config !== undefined)
  assert.equal(merged.config.type, 'buckling')
  assert.equal(merged.config.modal, undefined)
  assert.deepEqual(merged.config.discretization, { segmentsPerMember: 1 })

  const unknown = mergeAnalysisSettings(current, { modal: { numModes: 3 }, unknownKey: 1 })
  assert.equal(unknown.config, undefined)
  assert.equal(unknown.error?.error.code, 'unknown-field')
})
