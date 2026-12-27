/**
 * AI 项目权限策略与提示词（ADR-0084）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { AI_PROJECT_OPERATION_TOOLS } from '@building-in-one/bio-core'

import { DEFAULT_SYSTEM_PROMPT } from '../agent.js'
import { classifyToolAccess } from '../document-policy.js'
import { buildDomainSystemPrompt } from '../prompts/struct-domain.js'
import { createRoleTools } from '../roles.js'

test('L0 只读：读取可执行，写工具与项目操作都拒绝', () => {
  assert.deepEqual(classifyToolAccess('struct.query_result', 'read', { level: 'read' }), {
    access: 'read',
  })
  assert.deepEqual(
    classifyToolAccess('cad.select_objects', 'reversible', { level: 'read' }),
    { access: 'read' },
  )
  for (const [name, impact] of [
    ['cad.create_line', 'reversible'],
    ['cad.delete_objects', 'irreversible'],
    ['struct.update_member', 'reversible'],
    ['file.list', 'read'],
    ['struct.save', 'irreversible'],
  ]) {
    const decision = classifyToolAccess(name, impact, { level: 'read' })
    assert.equal(decision.access, 'reject', `${name}/${impact}`)
  }
})

test('L1：默认安全编辑，项目操作全部拒绝', () => {
  for (const name of AI_PROJECT_OPERATION_TOOLS) {
    const decision = classifyToolAccess(name, 'read')
    assert.equal(decision.access, 'reject', name)
  }
  assert.deepEqual(classifyToolAccess('cad.create_line', 'reversible'), { access: 'write' })
})

test('L2：正面清单返回 project；跨项目/打开/新建/脚本/未知导出仍拒绝', () => {
  for (const name of AI_PROJECT_OPERATION_TOOLS) {
    const decision = classifyToolAccess(name, 'read', { level: 'project' })
    assert.deepEqual(decision, { access: 'project' }, name)
  }
  // 普通文档读写不变成需要确认的项目操作。
  assert.deepEqual(classifyToolAccess('cad.create_line', 'reversible', { level: 'project' }), {
    access: 'write',
  })
  assert.deepEqual(classifyToolAccess('cad.query_result', 'read', { level: 'project' }), {
    access: 'read',
  })
  for (const [name, impact] of [
    ['cad.file_open', 'irreversible'],
    ['cad.file_save_as', 'irreversible'],
    ['struct.open', 'irreversible'],
    ['struct.create_workspace', 'irreversible'],
    ['cad.open_dxf', 'reversible'],
    ['cad.save_dxf', 'irreversible'],
    ['cad.run_script', 'reversible'],
    ['struct.export_s2k', 'reversible'],
    ['workspace.save', 'reversible'],
  ]) {
    assert.equal(
      classifyToolAccess(name, impact, { level: 'project' }).access,
      'reject',
      `${name}/${impact}`,
    )
  }
  // 项目操作没有可识别影响面时 fail-closed。
  assert.equal(
    classifyToolAccess('file.write', 'unknown', { level: 'project' }).access,
    'reject',
  )
})

test('L2 提示词：改写旧“求解只能由用户触发”的硬约束，并加入逐次确认说明', () => {
  const prompt = buildDomainSystemPrompt({
    profile: 'struct',
    profileCapabilities: ['structAnalysis'],
    aiPermissionLevel: 'project',
    basePrompt: DEFAULT_SYSTEM_PROMPT,
    dynamicContext: '当前文档：门式刚架',
  })
  assert.match(prompt, /【当前 AI 权限：L2 项目受控】/)
  assert.match(prompt, /每次执行前都必须得到用户/)
  assert.match(prompt, /明确允许/)
  assert.match(prompt, /请求求解（每次都必须经用户确认）/)
  assert.doesNotMatch(prompt, /求解只由用户触发（硬约束）/)
  assert.doesNotMatch(prompt, /AI 不得调用求解工具/)
  assert.match(prompt, /不得伪造求解结果/)
  assert.doesNotMatch(prompt, /导出、导入、存盘、删除文档、run_script 等会被直接拒绝/)
})

test('L0 提示词：明确只读，并移除“写工具会立即执行”的误导', () => {
  const prompt = buildDomainSystemPrompt({
    profile: 'struct',
    profileCapabilities: ['structAnalysis'],
    aiPermissionLevel: 'read',
    basePrompt: DEFAULT_SYSTEM_PROMPT,
  })
  assert.match(prompt, /【当前 AI 权限：L0 只读】/)
  assert.match(prompt, /当前 AI 权限是 L0 只读/)
  assert.match(prompt, /当前 L0 只读：不要调用任何写工具/)
  assert.doesNotMatch(prompt, /1\. 先只读后写；写工具会立即执行并落文档/)
})

test('L1 提示词保持旧行为，不额外插入 L0/L2 权限段', () => {
  const prompt = buildDomainSystemPrompt({
    profile: 'struct',
    profileCapabilities: ['structAnalysis'],
    aiPermissionLevel: 'edit',
    basePrompt: DEFAULT_SYSTEM_PROMPT,
  })
  assert.doesNotMatch(prompt, /【当前 AI 权限：/)
  assert.match(prompt, /求解只由用户触发（硬约束）/)
})

test('角色权限只能向下收窄：L2 下 planner/reviewer 仍不拿项目操作，modeler 拿全部', () => {
  const declarations = [
    { name: 'struct.query_result', impact: 'read', parameters: {} },
    { name: 'file.list', impact: 'read', parameters: {} },
    { name: 'struct.save', impact: 'irreversible', parameters: {} },
    { name: 'struct.run', impact: 'read', parameters: {} },
  ]
  const raw = {
    list: () => declarations,
    functions: () =>
      declarations.map((entry) => ({
        name: entry.name,
        description: '',
        parameters: { type: 'object', properties: {} },
      })),
    call: async () => ({ ok: true, value: {}, content: [] }),
  }
  const planner = createRoleTools('planner', raw)
  assert.deepEqual(
    planner.list().map((entry) => entry.name),
    ['struct.query_result'],
  )
  assert.deepEqual(
    planner.functions().map((entry) => entry.name),
    ['struct.query_result'],
  )
  const reviewer = createRoleTools('reviewer', raw)
  assert.deepEqual(
    reviewer.list().map((entry) => entry.name),
    ['struct.query_result'],
  )
  assert.equal(createRoleTools('modeler', raw), raw)
})
