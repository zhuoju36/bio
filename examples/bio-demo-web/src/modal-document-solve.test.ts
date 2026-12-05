/**
 * 文档层的求解设置 → 派生 IR → **真机内核**的端到端用例。
 *
 * 这一条用例存在的理由：`analysisConfig.modal.numModes` / `.buckling.referenceCase`
 * 是新加的文档字段，只证明"派生写了 IR"不够——必须证明内核真的按它算：
 * 3 阶文档返回 3 个频率、换参考工况会换一份屈曲结果。
 *
 * 找不到 femrs 的 WASM 产物时跳过（构建物不入库），并打印原因，不假装通过。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { firstOutcomeOfKind } from '@building-in-one/bio-struct-analysis'
import type {
  BucklingOutcome,
  ModalOutcome,
  ProjectDocumentV8,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import { portalFrameDocument } from './struct-wiring-test-helpers.ts'
import { FEMRS_PATH, FEMRS_SKIP, createTestWorkbench } from './struct-wiring-test-helpers.ts'

/** 在演示门式刚架上挂分析设置；模态需要质量，所以补上材料密度。 */
function documentWithAnalysis(patch: {
  readonly type: 'modal' | 'buckling'
  readonly modal?: { readonly numModes: number }
  readonly buckling?: { readonly numModes: number; readonly referenceCase?: string }
}): ProjectDocumentV8 {
  const base = portalFrameDocument()
  // v4：分析类型是**工况**属性（模型级 analysisConfig.type 已删除）。
  const referenceCase = base.loadCases[0]?.name
  if (patch.type === 'buckling' && referenceCase === undefined) {
    throw new Error('屈曲夹具需要至少一条荷载工况作为参考工况')
  }
  const analysisCase: ProjectDocumentV8['loadCases'][number] =
    patch.type === 'modal'
      ? {
          name: '模态',
          type: 'modal',
          spec: {
            type: 'modal',
            numModes: patch.modal?.numModes ?? 10,
            massSource: 'dead',
            method: 'eigen',
          },
        }
      : {
          name: '屈曲',
          type: 'buckling',
          spec: {
            type: 'buckling',
            numModes: patch.buckling?.numModes ?? 10,
            referenceCase: patch.buckling?.referenceCase ?? referenceCase!,
          },
        }
  return {
    ...base,
    // 模态质量来自材料密度（内核契约），演示夹具默认没有密度——这里补上，
    // 否则模态求解会以"缺质量"显式失败（那本身也是正确行为）。
    materials: base.materials.map((material) => ({ ...material, density: 2500 })),
    loadCases: [...base.loadCases, analysisCase],
  }
}


/** 取模态 / 屈曲的判别结果（v4：结果在 `cases` 里按 kind 判别）。 */
function modalOf(result: SolveResult): ModalOutcome {
  const modal = firstOutcomeOfKind(result, 'modal')?.modal
  assert.ok(modal !== undefined, '应返回模态结果')
  return modal
}
function bucklingOf(result: SolveResult): BucklingOutcome {
  const buckling = firstOutcomeOfKind(result, 'buckling')?.buckling
  assert.ok(buckling !== undefined, '应返回屈曲结果')
  return buckling
}
test(
  '真机：文档 modal.numModes=3 → 返回 3 阶；10 阶受 rank(M) 限制且 inputHash 不同',
  { skip: FEMRS_SKIP },
  async () => {
    const path = FEMRS_PATH
    assert.ok(path !== undefined, 'FEMRS_SKIP 为 false 时模块路径必须存在')

    const three = createTestWorkbench(path)
    three.open(documentWithAnalysis({ type: 'modal', modal: { numModes: 3 } }))
    const threeRun = await three.run()
    assert.equal(threeRun.analysisType, 'modal')
    assert.ok(threeRun !== undefined, '应返回模态结果')
    assert.equal(
      modalOf(threeRun.result).frequencies.length,
      3,
      '文档写 3 阶，内核必须只提取 3 阶（不是永远 10 阶）',
    )
    assert.equal(modalOf(threeRun.result).modes.length, 3)

    const ten = createTestWorkbench(path)
    ten.open(documentWithAnalysis({ type: 'modal', modal: { numModes: 10 } }))
    const tenRun = await ten.run()
    assert.ok(tenRun !== undefined)
    // 内核只返回 rank(M) 阶（门式刚架夹具是 9）：请求 10 阶最多给 9 阶，
    // 这**不是**"文档设置没生效"——请求 3 阶时确实只给 3 阶。
    const available = modalOf(tenRun.result).frequencies.length
    assert.ok(available >= 3 && available <= 10, `返回阶数 ${available} 应在 3…10 之间`)
    assert.ok(
      [...modalOf(tenRun.result).modes].length === available,
      '振型向量条数必须与频率条数一致',
    )
    assert.notEqual(
      tenRun.inputHash,
      threeRun.inputHash,
      '阶数不同 → IR 不同 → inputHash 必须不同（旧结果才能正确过期）',
    )
    // 同一阶次频率与阶数无关：3 阶结果必须是 10 阶结果的前三阶。
    assert.deepEqual(
      [...modalOf(threeRun.result).frequencies],
      [...modalOf(tenRun.result).frequencies].slice(0, 3),
    )
  },
)

test(
  '真机：屈曲参考工况换一条 → 因子来自该工况的荷载（两种口径都合法时结果不同）',
  { skip: FEMRS_SKIP },
  async () => {
    const path = FEMRS_PATH
    assert.ok(path !== undefined, 'FEMRS_SKIP 为 false 时模块路径必须存在')

    const solveWith = async (referenceCase: string) => {
      const workbench = createTestWorkbench(path)
      workbench.open(
        documentWithAnalysis({
          type: 'buckling',
          buckling: { numModes: 2, referenceCase },
        }),
      )
      const run = await workbench.run()
      assert.equal(run.analysisType, 'buckling')
      assert.ok(bucklingOf(run.result) !== undefined, '应返回屈曲结果')
      assert.deepEqual(
        Object.keys(run.result.combinations),
        [],
        '屈曲不按组合叠加：combinations 为空是正常状态',
      )
      return run
    }

    const dead = await solveWith('恒载')
    const wind = await solveWith('风载')
    assert.notEqual(dead.inputHash, wind.inputHash, '参考工况是输入的一部分，必须进 inputHash')
    assert.ok((bucklingOf(dead.result)?.factors.length ?? 0) > 0)
    assert.ok((bucklingOf(wind.result)?.factors.length ?? 0) > 0)
    // 竖向恒载与水平风载的屈曲模式不同：前两阶因子不应恰好相同。
    const deadFactors = [...(bucklingOf(dead.result)?.factors ?? [])].slice(0, 2)
    const windFactors = [...(bucklingOf(wind.result)?.factors ?? [])].slice(0, 2)
    assert.notDeepEqual(deadFactors, windFactors)
  },
)
