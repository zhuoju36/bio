/**
 * 服务面单测：sidecar 保存/重开、首选项/设计组/覆盖项、运行验算缓存与过期。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runSteelDesign } from './design.ts'
import { SteelDesignError } from './design.ts'
import { SteelDesignService } from './service.ts'
import { fakeAnalysis, testRun } from './test-support.ts'

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'bio-steel-service-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('服务面：首选项保存/重开（同一个 dataDir 新建服务仍能读到）', () => {
  const { dir, cleanup } = tempDir()
  try {
    const analysis = fakeAnalysis()
    const service = new SteelDesignService({ analysis, dataDir: dir })
    assert.equal(service.snapshot().preferences.defaultKx, 1)
    assert.deepEqual(service.snapshot().combinations, ['C1', 'C2'])
    service.updatePreferences({ defaultKx: 1.25, dcLimit: 0.9, highRise: true })
    const reopened = new SteelDesignService({ analysis, dataDir: dir })
    const snapshot = reopened.snapshot()
    assert.equal(snapshot.preferences.defaultKx, 1.25)
    assert.equal(snapshot.preferences.dcLimit, 0.9)
    assert.equal(snapshot.preferences.highRise, true)
  } finally {
    cleanup()
  }
})

test('服务面：组合列表只保留依赖工况都有运行结果的组合', () => {
  const { dir, cleanup } = tempDir()
  try {
    const analysis = fakeAnalysis()
    const base = analysis.runValue
    assert.ok(base)
    analysis.runValue = {
      ...base,
      result: { ...base.result, statuses: { L1: 'not-run' } },
    }
    const service = new SteelDesignService({ analysis, dataDir: dir })
    assert.deepEqual(service.snapshot().combinations, [])
  } finally {
    cleanup()
  }
})

test('服务面：设计组保存/删除 + 一个构件只属于一个组 + 构件覆盖解析优先级', () => {
  const { dir, cleanup } = tempDir()
  try {
    const analysis = fakeAnalysis()
    const service = new SteelDesignService({ analysis, dataDir: dir })
    service.saveGroup({ id: 'g1', name: '首层柱', memberIds: [1, 2], overrides: {} })
    service.saveGroup({ id: 'g2', name: '二层柱', memberIds: [1], overrides: {} })
    const groups = service.groups()
    assert.equal(groups.length, 2)
    // 构件 1 已从 g1 移出。
    assert.deepEqual(groups.find((group) => group.id === 'g1')?.memberIds, [2])
    assert.deepEqual(groups.find((group) => group.id === 'g2')?.memberIds, [1])

    service.setMemberOverride(1, { Kx: 2 })
    const resolved = service.resolveMember(1)
    assert.equal(resolved.Kx, 2)
    assert.equal(resolved.sources['Kx'], 'override')
    assert.equal(resolved.Ky, 1)
    assert.equal(resolved.sources['Ky'], 'preference')
    // 三层表格里有默认/组/覆盖/生效。
    const kx = resolved.fields.find((field) => field.field === 'Kx')
    assert.ok(kx !== undefined)
    assert.equal(kx.overrideValue, 2)
    assert.equal(kx.effectiveValue, 2)

    service.clearMemberOverrideField(1, 'Kx')
    assert.equal(service.resolveMember(1).Kx, 1)
    service.deleteGroup('g2')
    assert.equal(service.groups().length, 1)
  } finally {
    cleanup()
  }
})

test('服务面：保存设计组前拒绝不存在的构件（不写半截）', () => {
  const { dir, cleanup } = tempDir()
  try {
    const service = new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir })
    assert.throws(
      () => service.saveGroup({ id: 'g1', name: '坏组', memberIds: [999], overrides: {} }),
      (error: unknown) => error instanceof SteelDesignError && /不存在/.test(error.message),
    )
    assert.deepEqual(service.groups(), [])
  } finally {
    cleanup()
  }
})

test('服务面：运行验算缓存，结果绑定 inputHash；结果变化后过期', () => {
  const { dir, cleanup } = tempDir()
  try {
    const analysis = fakeAnalysis()
    const service = new SteelDesignService({ analysis, dataDir: dir })
    assert.equal(service.result(), null)
    const result = service.run()
    assert.equal(result.members.length, 2)
    assert.equal(service.result()?.inputHash, 'hash-steel-1')
    assert.equal(service.snapshot().analysisReady, true)
    assert.equal(service.snapshot().resultStale, false)

    // 求解结果换了（inputHash 变）→ 旧验算失效，不拿旧结果凑合。
    analysis.runValue = testRun('hash-steel-2')
    assert.equal(service.result(), null)
    assert.equal(service.snapshot().resultStale, true)
    assert.throws(
      () => service.report('markdown'),
      (error: unknown) => error instanceof SteelDesignError && /没有可导出的验算结果/.test(error.message),
    )
  } finally {
    cleanup()
  }
})

test('服务面：没有求解结果时运行验算给可操作错误（提示先求解）', () => {
  const { dir, cleanup } = tempDir()
  try {
    const service = new SteelDesignService({ analysis: fakeAnalysis({ run: undefined }), dataDir: dir })
    assert.equal(service.snapshot().analysisReady, false)
    assert.throws(
      () => service.run(),
      (error: unknown) => error instanceof SteelDesignError && /请先在「分析」页运行求解/.test(error.message),
    )
  } finally {
    cleanup()
  }
})

test('服务面：报告导出三种格式都带依据/限制与逐站结果', () => {
  const { dir, cleanup } = tempDir()
  try {
    const service = new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir })
    service.run()
    const csv = service.report('csv')
    assert.match(csv.filename, /\.csv$/)
    assert.match(csv.content, /构件编号/)
    assert.match(csv.content, /C1/)
    const markdown = service.report('markdown')
    assert.match(markdown.content, /GB 50017-2017/)
    assert.match(markdown.content, /依据与限制/)
    assert.match(markdown.content, /0\.5027|0\.5028|0\.5411/)
    const html = service.report('html')
    assert.match(html.content, /<!doctype html>/i)
    assert.match(html.content, /钢结构设计验算报告/)
  } finally {
    cleanup()
  }
})

test('服务面：直接调用 runSteelDesign 与服务面 run 同口径', () => {
  const state = {
    formatVersion: 1 as const,
    documentGuid: 'test-steel-doc',
    preferences: {
      codeVersion: 'GB 50017-2017' as const,
      structuralSystem: '框架' as const,
      seismicCategory: '丙类' as const,
      seismicGrade: '非抗震' as const,
      defaultKx: 1,
      defaultKy: 1,
      defaultKz: 1,
      defaultLx: null,
      defaultLy: null,
      defaultLz: null,
      defaultCb: 1,
      defaultBetaMx: null,
      defaultBetaMy: null,
      defaultBetaT: null,
      sectionClass: 'auto' as const,
      stabilityCurveX: 'auto' as const,
      stabilityCurveY: 'auto' as const,
      dcLimit: 1,
      considerSeismic: true,
      highRise: false,
    },
    groups: [],
    memberOverrides: {},
    updatedAt: new Date(0).toISOString(),
  }
  const direct = runSteelDesign(fakeAnalysis(), state)
  const { dir, cleanup } = tempDir()
  try {
    const service = new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir })
    // 服务面的默认首选项与上面逐字段相同；比较汇总即可。
    const viaService = service.run()
    assert.deepEqual(viaService.summary, direct.summary)
  } finally {
    cleanup()
  }
})

/* ───────── 结果缓存必须绑定设计输入，而不只是分析 inputHash ───────── */

test('服务面：改首选项 K/L/β/D-C/抗震等级后 result() 立即过期（不返回旧结果）', () => {
  const { dir, cleanup } = tempDir()
  try {
    const service = new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir })
    const patches = [
      { defaultKx: 1.5 },
      { defaultLx: 5 },
      { defaultBetaMx: 0.85 },
      { dcLimit: 0.9 },
      { seismicGrade: '二级' as const },
    ]
    for (const patch of patches) {
      service.run()
      assert.ok(service.result() !== null, `改 ${JSON.stringify(patch)} 前应有有效结果`)
      service.updatePreferences(patch)
      assert.equal(service.result(), null, `改 ${JSON.stringify(patch)} 后不得返回旧结果`)
      assert.equal(service.snapshot().resultStale, true)
    }
  } finally {
    cleanup()
  }
})

test('服务面：改设计组 / 构件覆盖后 result() 立即过期', () => {
  const { dir, cleanup } = tempDir()
  try {
    const service = new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir })
    service.run()
    service.saveGroup({ id: 'g1', name: '首层柱', memberIds: [1], overrides: {} })
    assert.equal(service.result(), null, '新建设计组改变三层继承，旧结果必须过期')

    service.run()
    service.setMemberOverride(1, { Kx: 2, Lx: 5, betaMx: 0.9, dcLimit: 0.95 })
    assert.equal(service.result(), null, '改构件覆盖后旧结果必须过期')

    service.run()
    service.clearMemberOverride(1)
    assert.equal(service.result(), null, '清除构件覆盖后旧结果必须过期')
  } finally {
    cleanup()
  }
})

test('服务面：改文档牌号（Q355→Q235）后 result() 过期，即使分析 inputHash 没变', () => {
  const { dir, cleanup } = tempDir()
  try {
    const analysis = fakeAnalysis()
    const service = new SteelDesignService({ analysis, dataDir: dir })
    service.run()
    assert.equal(service.result()?.members[0]?.fy, 355e6)

    const beforeHash = analysis.result()?.inputHash
    const material = analysis.documentValue.materials[0]
    assert.ok(material !== undefined)
    analysis.documentValue = {
      ...analysis.documentValue,
      materials: [{ ...material, name: 'Q235', grade: 'Q235' }],
    }
    // 模拟真实情形：牌号名不进分析 IR（E 相同），求解结果仍被判为"同一份"。
    assert.equal(analysis.result()?.inputHash, beforeHash, '本用例刻意不改 inputHash')
    assert.equal(service.result(), null, '牌号变化必须让旧验算过期')
    assert.equal(service.snapshot().resultStale, true)

    const rerun = service.run()
    assert.equal(rerun.members[0]?.fy, 235e6, '重跑后应按新牌号取 fy')
    assert.equal(service.result()?.members[0]?.fy, 235e6)
  } finally {
    cleanup()
  }
})

test('服务面：改文档截面后 result() 过期', () => {
  const { dir, cleanup } = tempDir()
  try {
    const analysis = fakeAnalysis()
    const service = new SteelDesignService({ analysis, dataDir: dir })
    service.run()
    const section = analysis.documentValue.frameSections[0]
    assert.ok(section !== undefined)
    // v8 的截面几何在 parts 里；改 part 高度让 inputHash 变化。
    analysis.documentValue = {
      ...analysis.documentValue,
      frameSections: [
        {
          ...section,
          parts: section.parts.map((part) =>
            part.shape === 'rect' || part.shape === 'I'
              ? { ...part, height: part.height + 0.1 }
              : part,
          ),
        },
      ],
    }
    assert.equal(service.result(), null, '截面尺寸变化必须让旧验算过期')
  } finally {
    cleanup()
  }
})

test('服务面：保存同一组首选项不会误判过期（指纹按规范化输入，不含 updatedAt）', () => {
  const { dir, cleanup } = tempDir()
  try {
    const service = new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir })
    service.run()
    const before = service.result()
    assert.ok(before !== null)
    service.updatePreferences({ defaultKx: 1 })
    assert.equal(service.result(), before, '输入未变时应复用同一份结果')
  } finally {
    cleanup()
  }
})

test('B-14：memberRole 覆盖 / 设计组字段可保存并校验；非法值被拒绝', () => {
  const { dir, cleanup } = tempDir()
  try {
    const service = new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir })
    assert.equal(service.resolveMember(1).memberRole, 'auto', '缺省由设计站自动判定')
    service.setMemberOverride(1, { memberRole: 'brace' })
    assert.equal(service.resolveMember(1).memberRole, 'brace')
    assert.equal(service.resolveMember(1).sources['memberRole'], 'override')
    assert.throws(
      () => service.setMemberOverride(1, { memberRole: 'truss' }),
      (error: unknown) => error instanceof SteelDesignError && /memberRole/.test(error.message),
    )
    service.saveGroup({ id: 'g1', name: '支撑组', memberIds: [2], overrides: { '2': { memberRole: 'chord' } } })
    assert.equal(service.resolveMember(2).memberRole, 'chord')
    assert.equal(service.resolveMember(2).sources['memberRole'], 'group')
  } finally {
    cleanup()
  }
})

test('B-13 审计：详情按需重算失败要返回明确原因，不伪装成「没有验算结果」', () => {
  const { dir, cleanup } = tempDir()
  try {
    const analysis = fakeAnalysis()
    const service = new SteelDesignService({ analysis, dataDir: dir })
    service.run()
    // 结果缓存仍有效（inputHash/设计指纹未变），但单构件重算所需的派生模型没了。
    analysis.derivedValue = undefined
    const detail = service.detail(1)
    assert.equal(detail.resultReady, true, '整体结果仍有效')
    assert.equal(detail.member, null)
    assert.match(detail.recomputeError ?? '', /派不出可分析模型|缺少|派生/, '返回可操作的重算失败原因')
    assert.equal(detail.skipped, null, '不是被整根跳过的构件')
  } finally {
    cleanup()
  }
})
