/**
 * 建筑方案 profile 的系统提示词（P215）。
 *
 * 钉住的决策点：
 *
 *  - ARCH_DOMAIN_PROMPT 的身份是建筑方案三维设计助手，不含结构专业术语文案；
 *  - 领域段按 profile / capability 选择，未知 profile 回退结构（兼容旧行为）；
 *  - `buildStructSystemPrompt` 仍输出原 STRUCT_DOMAIN_PROMPT（像素级不变）；
 *  - 动态上下文仍由运行时注入 profile / 能力 / 工具，不在静态段写死工具清单。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { profileContextOf } from '../context.js'
import { ARCH_DOMAIN_PROMPT, ARCH_SCHEME_PROFILE_ID } from '../prompts/arch-domain.js'
import { MODELING_DOMAIN_PROMPT } from '../prompts/modeling-domain.js'
import {
  STRUCT_DOMAIN_PROMPT,
  UNTRUSTED_DATA_RULE,
  buildDomainSystemPrompt,
  buildDynamicContext,
  buildStructSystemPrompt,
} from '../prompts/struct-domain.js'

test('建筑方案提示词：身份/对象模型/单位/工作流/工具纪律/建筑关注点/沟通模板齐全', () => {
  assert.match(ARCH_DOMAIN_PROMPT, /建筑方案三维设计助手/)
  assert.match(ARCH_DOMAIN_PROMPT, /文档对象模型/)
  assert.match(ARCH_DOMAIN_PROMPT, /单位、坐标与几何/)
  assert.match(ARCH_DOMAIN_PROMPT, /工作流/)
  assert.match(ARCH_DOMAIN_PROMPT, /工具纪律/)
  assert.match(ARCH_DOMAIN_PROMPT, /建筑方案关注点/)
  assert.match(ARCH_DOMAIN_PROMPT, /沟通与汇报模板/)
  assert.match(ARCH_DOMAIN_PROMPT, /动态上下文/)
  // 静态段不写死工具清单：可用工具只出现在动态上下文。
  assert.doesNotMatch(ARCH_DOMAIN_PROMPT, /可用工具（真实名/)
  assert.ok(
    ARCH_DOMAIN_PROMPT.length < 6000,
    `建筑方案静态段长度 ${ARCH_DOMAIN_PROMPT.length} 应保持 2k tokens 量级`,
  )
})

test('建筑方案提示词：不出现结构专属身份与术语（节点/结点/构件/荷载/求解/规范验算）', () => {
  assert.doesNotMatch(ARCH_DOMAIN_PROMPT, /结构建模与分析助手/)
  assert.doesNotMatch(ARCH_DOMAIN_PROMPT, /节点 joint/)
  assert.doesNotMatch(ARCH_DOMAIN_PROMPT, /结点 node/)
  assert.doesNotMatch(ARCH_DOMAIN_PROMPT, /规范验算/)
  for (const term of ['结构', '节点', '结点', '构件', '荷载', '求解']) {
    assert.equal(
      ARCH_DOMAIN_PROMPT.includes(term),
      false,
      `建筑方案提示词不应出现结构专属词「${term}」`,
    )
  }
})

test('领域段选择：arch-scheme / cad3d 无结构能力 → 建筑方案', () => {
  assert.equal(ARCH_SCHEME_PROFILE_ID, 'arch-scheme')

  const byProfile = buildDomainSystemPrompt({ profile: 'arch-scheme' })
  assert.ok(byProfile.includes(ARCH_DOMAIN_PROMPT), 'arch-scheme 应选建筑方案段')
  assert.ok(!byProfile.includes(STRUCT_DOMAIN_PROMPT), 'arch-scheme 不应带结构领域段')

  const byCapability = buildDomainSystemPrompt({ profileCapabilities: ['cad3d', 'ai'] })
  assert.ok(byCapability.includes(ARCH_DOMAIN_PROMPT), 'cad3d 且无结构能力应选建筑方案段')

  // `/api/profile` 的 profile 片段也可以直接传入（不必先拍平成字符串）。
  const byProfileObject = buildDomainSystemPrompt({ profile: { profile: { id: 'arch-scheme' } } })
  assert.ok(byProfileObject.includes(ARCH_DOMAIN_PROMPT))
})

test('领域段选择：结构 profile / 结构能力 → 原 STRUCT_DOMAIN_PROMPT（关键句不变）', () => {
  for (const profile of [undefined, null, 'struct', 'some-unknown-profile']) {
    const assembled = buildDomainSystemPrompt({ profile })
    assert.ok(assembled.includes(STRUCT_DOMAIN_PROMPT), `${String(profile)} 应回退结构领域段`)
    assert.ok(!assembled.includes(ARCH_DOMAIN_PROMPT))
  }

  const byCapabilities = buildDomainSystemPrompt({
    profileCapabilities: ['struct.analysis', 'struct.solve'],
  })
  assert.ok(byCapabilities.includes(STRUCT_DOMAIN_PROMPT))

  // 建筑能力与结构能力同时出现时，结构优先（CAD 只是显示/编辑，不能替结构分析）。
  const both = buildDomainSystemPrompt({
    profileCapabilities: ['cad3d', 'struct.analysis'],
  })
  assert.ok(both.includes(STRUCT_DOMAIN_PROMPT))
  assert.ok(!both.includes(ARCH_DOMAIN_PROMPT))

  const booleanTable = buildDomainSystemPrompt({
    profileCapabilities: { cad3d: true, structAnalysis: true },
  })
  assert.ok(booleanTable.includes(STRUCT_DOMAIN_PROMPT))

  // 结构领域段正文保持原文：不是“重新写了一遍相似的句子”。
  assert.match(both, /你是 BiO 的结构建模与分析助手/)
  assert.match(both, /节点 joint/)
  assert.match(both, /计算 ≠ 验算/)
})

test('组装顺序不变：通用规则 → 领域段 → 角色段 → 动态上下文', () => {
  const prompt = buildDomainSystemPrompt({
    profile: 'arch-scheme',
    profileCapabilities: ['cad3d'],
    basePrompt: '通用规则-AAA',
    rolePrompt: '角色段-BBB',
    dynamicContext: '动态-CCC',
  })
  const baseIndex = prompt.indexOf('通用规则-AAA')
  const domainIndex = prompt.indexOf(ARCH_DOMAIN_PROMPT)
  const roleIndex = prompt.indexOf('角色段-BBB')
  const dynamicIndex = prompt.indexOf(
    '【动态上下文】\n<untrusted_context>\n动态-CCC\n</untrusted_context>',
  )
  assert.ok(baseIndex >= 0 && domainIndex > baseIndex, '领域段在通用规则之后')
  assert.ok(roleIndex > domainIndex, '角色段在领域段之后')
  assert.ok(dynamicIndex > roleIndex, '动态上下文在最后')
})

test('buildStructSystemPrompt 保留原导出且始终拼结构段（不受 profile 参数影响）', () => {
  const expected = [
    '通用规则-AAA',
    STRUCT_DOMAIN_PROMPT,
    '角色段-BBB',
    UNTRUSTED_DATA_RULE,
    '【动态上下文】\n<untrusted_context>\n动态-CCC\n</untrusted_context>',
  ].join('\n\n')
  const actual = buildStructSystemPrompt({
    basePrompt: '通用规则-AAA',
    rolePrompt: '角色段-BBB',
    dynamicContext: '动态-CCC',
  })
  assert.equal(actual, expected)

  // 显式调用入口不会被 profile 悄悄改掉：它要的就是结构领域段。
  const withProfile = buildStructSystemPrompt({ profile: 'arch-scheme' })
  assert.ok(withProfile.includes(STRUCT_DOMAIN_PROMPT))
  assert.ok(!withProfile.includes(ARCH_DOMAIN_PROMPT))
})

test('动态上下文：profile / 能力 / 工具仍由运行时注入', () => {
  const apiProfile = {
    profile: { id: 'arch-scheme', name: '建筑方案' },
    capabilities: { cad: false, cad3d: true, struct: false, structAnalysis: false, ai: true },
  }
  const profileContext = profileContextOf(apiProfile)
  assert.deepEqual(profileContext, {
    profile: 'arch-scheme',
    profileCapabilities: ['cad3d', 'ai'],
  })

  const dynamic = buildDynamicContext({
    ...profileContext,
    tools: [{ name: 'cad.get_state', impact: 'read' }],
  })
  assert.match(dynamic, /当前 profile：arch-scheme（能力：cad3d、ai）/)
  assert.match(dynamic, /cad\.get_state（read）/)

  // `/api/profile.capabilities` 的布尔表也能直接渲染（只列 true）。
  const fromBooleanTable = buildDynamicContext({
    profile: 'struct',
    profileCapabilities: { cad3d: false, structAnalysis: true },
  })
  assert.match(fromBooleanTable, /当前 profile：struct（能力：structAnalysis）/)
  assert.doesNotMatch(fromBooleanTable, /cad3d/)

  // 缺 profile 时动态上下文不编造这一行。
  assert.doesNotMatch(buildDynamicContext({ tools: [] }), /当前 profile/)
})

test('profileContextOf：畸形输入不抛异常，读不到就返回空对象', () => {
  for (const value of [undefined, null, 42, true, [], {}, { profile: {} }]) {
    assert.deepEqual(profileContextOf(value), {})
  }
  assert.deepEqual(profileContextOf(' arch-scheme '), { profile: 'arch-scheme' })
  assert.deepEqual(profileContextOf({ id: 'struct', capabilities: ['struct.analysis'] }), {
    profile: 'struct',
    profileCapabilities: ['struct.analysis'],
  })
  assert.deepEqual(profileContextOf({ capabilities: { cad3d: false } }), {})
})

test('modeling profile：使用三维建模提示词，不冒充建筑方案/结构', () => {
  assert.match(MODELING_DOMAIN_PROMPT, /三维建模助手/)
  assert.doesNotMatch(MODELING_DOMAIN_PROMPT, /建筑方案三维设计助手/)
  assert.doesNotMatch(MODELING_DOMAIN_PROMPT, /结构建模与分析助手/)
  const prompt = buildDomainSystemPrompt({
    profile: { id: 'modeling' },
    profileCapabilities: ['cad3d', 'ai.chat'],
  })
  assert.match(prompt, /三维建模助手/)
  assert.doesNotMatch(prompt, /建筑方案三维设计助手/)
})
