import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { newGuid } from '@zhuoju36/bio-sdk'
import { CheckRegistry, CONVENTIONS, FORMAT_VERSION } from '@zhuoju36/bio-struct-analysis'
import type { MaterialDef, ProjectDocument, SectionDef } from '@zhuoju36/bio-struct-analysis'
import structWorkbenchPlugin from '@zhuoju36/bio-plugin-struct-workbench'

import { NormCnPlugin, PLASTIC_HINGE_CAPACITY_PROVIDER_ID } from './index.ts'

/**
 * **装配**：容量提案提供者从规范插件登记进 workbench 的注册表。
 *
 * 两条边界：
 *
 *  - 只装 workbench（不装 norm-cn）：服务照常工作，只读提案返回空 + 可读说明，
 *    回填显式失败——不静默返回空成功；
 *  - 装上 norm-cn：provider 出现在活表里，回填可用；norm-cn 注销后从表里消失
 *    （`ctx.inject` 的 fiber 随插件释放）。
 *
 * 这里不碰 femrs：只验证装配，不发求解。
 */

const SECTION: SectionDef = {
  id: 11,
  name: 'HW300×300',
  shape: 'h',
  params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
}

/** 材料名故意写成一个"看起来像牌号"的字符串：装配测试顺带钉住"不解析名字"。 */
const STEEL: MaterialDef = { id: 2, name: 'Q355B', kind: 'steel', E: 2.06e11, nu: 0.3 }

function document(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '容量提案装配测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: ['GB 50017-2017'],
    nextId: 20,
    members: [
      {
        id: 1,
        kind: 'beam',
        name: 'B1',
        sectionId: 11,
        materialId: 2,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    sections: [SECTION],
    materials: [STEEL],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      type: 'linear',
      discretization: { segmentsPerMember: 1 },
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

test('只装 workbench：提案为空 + 说明缺 provider；回填显式失败', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  try {
    ctx.structAnalysis.open(document())
    assert.deepEqual(ctx.structAnalysis.plasticHingeCapacityProviders(), [])

    const proposals = ctx.structAnalysis.plasticHingeProposals()
    assert.deepEqual(proposals.proposals, [])
    assert.equal(proposals.provider, undefined)
    assert.match(proposals.notes.join('\n'), /没有装配任何塑性铰容量提供者/)

    assert.throws(
      () => ctx.structAnalysis.fillPlasticHinges(),
      /没有装配任何塑性铰容量提供者.*bio-plugin-norm-cn/,
    )
  } finally {
    await workbench.dispose()
  }
})

test('装 norm-cn：provider 登记进活表；回填写入一次编辑；注销后消失', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const norm = await ctx.plugin(NormCnPlugin)
  try {
    ctx.structAnalysis.open(document())
    assert.deepEqual(
      ctx.structAnalysis.plasticHingeCapacityProviders().map((provider) => provider.id),
      [PLASTIC_HINGE_CAPACITY_PROVIDER_ID],
      'norm-cn 的 provider 出现在 workbench 的活表里',
    )

    // 没有显式牌号：材料名写着 Q355B 也不解析 → 无提案，note 指向 gradeByMaterial。
    const withoutGrade = ctx.structAnalysis.plasticHingeProposals()
    assert.deepEqual(withoutGrade.proposals, [])
    assert.match(withoutGrade.notes.join('\n'), /没有显式钢牌号/)
    assert.match(withoutGrade.notes.join('\n'), /gradeByMaterial\[2\]/)

    const withGrade = ctx.structAnalysis.plasticHingeProposals({
      gradeByMaterial: { 2: 'Q355' },
    })
    assert.equal(withGrade.provider?.id, PLASTIC_HINGE_CAPACITY_PROVIDER_ID)
    assert.equal(withGrade.proposals.length, 1)
    assert.equal(withGrade.proposals[0]?.status, 'unset')

    const filled = ctx.structAnalysis.fillPlasticHinges(PLASTIC_HINGE_CAPACITY_PROVIDER_ID, {
      gradeByMaterial: { 2: 'Q355' },
    })
    assert.deepEqual(filled.filled, [1])
    const member = ctx.structAnalysis.document().members[0]
    const my = member?.plasticHinge?.i?.my
    assert.ok(my !== undefined)
    assert.ok(
      Math.abs(my - 519986.25) / 519986.25 < 1e-12,
      `i 端 my=${my}，应为 WplU·fy = 519986.25 N·m`,
    )

    // 再取提案：两端都已是规范值 → consistent；回填不再产生撤销步。
    const after = ctx.structAnalysis.plasticHingeProposals({
      gradeByMaterial: { 2: 'Q355' },
    })
    assert.equal(after.proposals[0]?.status, 'consistent')
    const again = ctx.structAnalysis.fillPlasticHinges(PLASTIC_HINGE_CAPACITY_PROVIDER_ID, {
      gradeByMaterial: { 2: 'Q355' },
    })
    assert.deepEqual(again.filled, [])
    assert.equal(again.skipped.length, 1)
  } finally {
    await norm.dispose()
    // 注销 norm-cn 后 provider 必须从活表消失（ctx.inject 的 fiber 随插件释放）。
    assert.deepEqual(
      ctx.structAnalysis.plasticHingeCapacityProviders(),
      [],
      '注销规范插件后 provider 必须消失，否则回填会用一套已经卸载的规范',
    )
    await workbench.dispose()
  }
})

test('norm-cn 可以独立装载（没有 workbench 时槽位是可选的）', async () => {
  const ctx = new Context()
  ctx.provide('structChecks', new CheckRegistry())
  const plugin = await ctx.plugin(NormCnPlugin)
  try {
    assert.ok(ctx.structChecks.list().length > 0, '条文仍应照常登记')
  } finally {
    await plugin.dispose()
  }
})
