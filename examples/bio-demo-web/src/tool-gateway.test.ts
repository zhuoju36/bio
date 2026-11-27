/**
 * 服务端工具网关：profile 能力过滤、调用前校验、只读限制、结果映射。
 *
 * 这些是**安全边界**，必须在 Node 里钉住，不能只靠真机点击：
 *  - `struct.*` 只在 structAnalysis 能力可用时暴露；
 *  - `cad.*`（客户端工具）不经过网关；
 *  - `reversible` 与 `irreversible` 工具都必须由请求体顶层的 `confirmed: true`
 *    放行（模型不能把确认写进 arguments 里自理）；缺失时统一 403
 *    `tool-confirmation-required`；
 *  - 未知工具 / 键不存在 / 非对象参数各自有可判定的错误码。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defineTool } from '@zhuoju36/bio-core'
import type { ToolDescriptor } from '@zhuoju36/bio-core'

import type { ProfileCapabilities } from './profile-switch.ts'
import {
  listServerTools,
  resolveToolCall,
  toGatewayResponse,
  toolAvailableInProfile,
  toolOwner,
} from './tool-gateway.ts'

const STRUCT_READ = defineTool({
  name: 'struct.run',
  description: '跑一遍',
  impact: 'read',
  parameters: {},
  execute: () => ({ ok: true }),
})

const STRUCT_EDIT = defineTool({
  name: 'struct.update_member',
  description: '改构件',
  impact: 'reversible',
  parameters: {},
  execute: () => ({ ok: true }),
})

const STRUCT_IRREVERSIBLE = defineTool({
  name: 'struct.export_project',
  description: '写盘导出',
  impact: 'irreversible',
  parameters: {},
  execute: () => ({ ok: true }),
})

const CAD_SERVER_TOOL = defineTool({
  name: 'cad.list_drawings',
  description: '无头图纸列表',
  impact: 'read',
  parameters: {},
  execute: () => ({ ok: true }),
})

const CLIENT_TOOL = defineTool({
  name: 'cad.get_state',
  description: '读图纸状态',
  impact: 'read',
  execution: 'client',
  parameters: {},
  execute: () => ({ ok: true }),
})

const CAPS_STRUCT: ProfileCapabilities = {
  // struct profile 不装 CAD（P92）：能力表要与真实装配一致，否则这里会掩盖
  // "struct 下 cad.* 仍然可见"的回归。
  cad: false,
  cad3d: false,
  struct: true,
  structAnalysis: true,
  ai: true,
}

const CAPS_CAD_ONLY: ProfileCapabilities = {
  cad: true,
  cad3d: false,
  struct: false,
  structAnalysis: false,
  ai: true,
}

const TOOLS: readonly ToolDescriptor[] = [
  STRUCT_READ,
  STRUCT_EDIT,
  STRUCT_IRREVERSIBLE,
  CAD_SERVER_TOOL,
  CLIENT_TOOL,
]

test('过滤：struct profile 只列 struct 服务端工具（客户端 CAD / 无头 CAD 都不混进来）', () => {
  const listed = listServerTools(TOOLS, CAPS_STRUCT)
  assert.deepEqual(
    listed.map((tool) => tool.name),
    ['struct.run', 'struct.update_member', 'struct.export_project'],
  )
  for (const tool of listed) {
    assert.equal(tool.source, 'server')
    assert.equal(tool.owner, 'struct')
    assert.equal(tool.title, tool.name)
  }
})

test('过滤：cad-only 没有任何 struct 工具（即使注册表里还残留）', () => {
  const listed = listServerTools(TOOLS, CAPS_CAD_ONLY)
  assert.deepEqual(listed, [])
  assert.equal(toolAvailableInProfile(STRUCT_READ, CAPS_CAD_ONLY), false)
  assert.equal(toolAvailableInProfile(CLIENT_TOOL, CAPS_STRUCT), false, '客户端工具不走服务端网关')
  assert.equal(toolAvailableInProfile(CAD_SERVER_TOOL, CAPS_STRUCT), false, '无头 CAD 工具本阶段不暴露')
})

test('过滤：help.* 手册工具随 structAnalysis 能力暴露，cad-only 下不暴露', () => {
  const HELP_LIST = defineTool({
    name: 'help.list',
    description: '列手册主题',
    impact: 'read',
    parameters: {},
    execute: () => ({ total: 0 }),
  })
  const tools = [...TOOLS, HELP_LIST]
  const listed = listServerTools(tools, CAPS_STRUCT)
  const help = listed.find((tool) => tool.name === 'help.list')
  assert.ok(help !== undefined, 'struct profile 应能看到 help.list')
  assert.equal(help.owner, 'help')
  assert.equal(help.impact, 'read')
  assert.equal(toolAvailableInProfile(HELP_LIST, CAPS_CAD_ONLY), false, 'cad-only 不展示结构手册')
  const resolved = resolveToolCall({ name: 'help.list', arguments: {} }, tools, CAPS_STRUCT)
  assert.equal(resolved.ok, true, 'help.* 经网关可直接调用（只读，不需要 confirmed）')
})

test('调用：合法只读工具通过校验，参数原样交给执行层', () => {
  const resolved = resolveToolCall(
    { name: 'struct.run', arguments: { mode: 'linear' } },
    TOOLS,
    CAPS_STRUCT,
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.name, 'struct.run')
    assert.deepEqual(resolved.args, { mode: 'linear' })
    assert.equal(resolved.tool, STRUCT_READ)
  }
})

test('调用：省略 arguments 等价空对象', () => {
  const resolved = resolveToolCall({ name: 'struct.run' }, TOOLS, CAPS_STRUCT)
  assert.equal(resolved.ok, true)
  if (resolved.ok) assert.deepEqual(resolved.args, {})
})

test('调用：未知工具 404（含已注销 / 别 profile 的工具）', () => {
  const resolved = resolveToolCall({ name: 'struct.nope' }, TOOLS, CAPS_STRUCT)
  assert.equal(resolved.ok, false)
  if (!resolved.ok) {
    assert.equal(resolved.status, 404)
    assert.equal(resolved.code, 'tool-unknown')
    assert.match(resolved.message, /struct\.nope/)
  }
})

test('调用：能力不符 403（不信任客户端声称工具可用）', () => {
  const resolved = resolveToolCall({ name: 'struct.run' }, TOOLS, CAPS_CAD_ONLY)
  assert.equal(resolved.ok, false)
  if (!resolved.ok) {
    assert.equal(resolved.status, 403)
    assert.equal(resolved.code, 'tool-not-in-profile')
  }
})

test('调用：无头 CAD 工具 403（命名空间不暴露，而不是假装不存在）', () => {
  const resolved = resolveToolCall({ name: 'cad.list_drawings' }, TOOLS, CAPS_STRUCT)
  assert.equal(resolved.ok, false)
  if (!resolved.ok) {
    assert.equal(resolved.status, 403)
    assert.equal(resolved.code, 'tool-namespace-not-exposed')
    assert.match(resolved.message, /无头图纸/)
  }
})

test('调用：客户端工具不能经服务端网关执行（明确指向浏览器注册表）', () => {
  const resolved = resolveToolCall({ name: 'cad.get_state' }, TOOLS, CAPS_STRUCT)
  assert.equal(resolved.ok, false)
  if (!resolved.ok) {
    assert.equal(resolved.status, 403)
    assert.equal(resolved.code, 'tool-client-only')
    assert.match(resolved.message, /浏览器注册表/)
  }
})

test('调用：可逆工具未确认 403（确认必须来自用户，不能由模型自理）', () => {
  const resolved = resolveToolCall({ name: 'struct.update_member' }, TOOLS, CAPS_STRUCT)
  assert.equal(resolved.ok, false)
  if (!resolved.ok) {
    assert.equal(resolved.status, 403)
    assert.equal(resolved.code, 'tool-confirmation-required')
    assert.equal(resolved.field, 'confirmed')
    assert.match(resolved.message, /confirmed/)
  }
})

test('调用：可逆工具带 confirmed:true 才放行，并把确认事实交给执行层', () => {
  const resolved = resolveToolCall(
    { name: 'struct.update_member', arguments: {}, confirmed: true },
    TOOLS,
    CAPS_STRUCT,
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.name, 'struct.update_member')
    assert.equal(resolved.confirmed, true)
  }
})

test('调用：confirmed 只认顶层 true——写进 arguments 的不是确认', () => {
  const resolved = resolveToolCall(
    { name: 'struct.update_member', arguments: { confirmed: true } },
    TOOLS,
    CAPS_STRUCT,
  )
  assert.equal(resolved.ok, false)
  if (!resolved.ok) assert.equal(resolved.code, 'tool-confirmation-required')

  const wrongType = resolveToolCall(
    { name: 'struct.update_member', confirmed: 'true' },
    TOOLS,
    CAPS_STRUCT,
  )
  assert.equal(wrongType.ok, false)
  if (!wrongType.ok) assert.equal(wrongType.code, 'tool-confirmation-required')
})

test('调用：只读工具的 confirmed 恒为 false（请求体写了也不影响）', () => {
  const resolved = resolveToolCall({ name: 'struct.run', confirmed: true }, TOOLS, CAPS_STRUCT)
  assert.equal(resolved.ok, true)
  if (resolved.ok) assert.equal(resolved.confirmed, false)
})

test('调用：不可逆工具未确认 403（写盘类操作没有"先执行再看"的余地）', () => {
  const resolved = resolveToolCall({ name: 'struct.export_project' }, TOOLS, CAPS_STRUCT)
  assert.equal(resolved.ok, false)
  if (!resolved.ok) {
    assert.equal(resolved.status, 403)
    assert.equal(resolved.code, 'tool-confirmation-required')
    assert.equal(resolved.field, 'confirmed')
    assert.match(resolved.message, /irreversible/)
    assert.match(resolved.message, /confirmed/)
  }
})

test('调用：不可逆工具带 confirmed:true 才放行，并把确认事实交给执行层', () => {
  const resolved = resolveToolCall(
    { name: 'struct.export_project', confirmed: true },
    TOOLS,
    CAPS_STRUCT,
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.name, 'struct.export_project')
    assert.equal(resolved.tool.impact, 'irreversible')
    assert.equal(resolved.confirmed, true)
  }
})

test('调用：不可逆的 confirmed 也只认顶层 true（arguments 里的不算）', () => {
  const resolved = resolveToolCall(
    { name: 'struct.export_project', arguments: { confirmed: true } },
    TOOLS,
    CAPS_STRUCT,
  )
  assert.equal(resolved.ok, false)
  if (!resolved.ok) assert.equal(resolved.code, 'tool-confirmation-required')
})

test('调用：缺少工具名 / 请求体不是对象 / 参数不是对象都是 400', () => {
  const missing = resolveToolCall({ arguments: {} }, TOOLS, CAPS_STRUCT)
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 400)
    assert.equal(missing.code, 'tool-name-missing')
    assert.equal(missing.field, 'name')
  }

  const notObject = resolveToolCall(['struct.run'], TOOLS, CAPS_STRUCT)
  assert.equal(notObject.ok, false)
  if (!notObject.ok) assert.equal(notObject.code, 'tool-call-invalid')

  const badArgs = resolveToolCall(
    { name: 'struct.run', arguments: ['oops'] },
    TOOLS,
    CAPS_STRUCT,
  )
  assert.equal(badArgs.ok, false)
  if (!badArgs.ok) {
    assert.equal(badArgs.status, 400)
    assert.equal(badArgs.code, 'tool-arguments-invalid')
    assert.equal(badArgs.field, 'arguments')
  }
})

test('调用：工具不存在优先于参数形状（排障方向不跑偏）', () => {
  const resolved = resolveToolCall({ name: 'struct.nope', arguments: 'x' }, TOOLS, CAPS_STRUCT)
  assert.equal(resolved.ok, false)
  if (!resolved.ok) assert.equal(resolved.code, 'tool-unknown')
})

test('结果映射：成功带规范值与内容，失败带 code/message/issues', () => {
  const ok = toGatewayResponse('struct.run', {
    ok: true,
    value: { cases: 1 },
    content: [{ type: 'text', text: '算完了' }],
  })
  assert.deepEqual(ok, {
    ok: true,
    name: 'struct.run',
    result: { cases: 1 },
    content: [{ type: 'text', text: '算完了' }],
  })

  const failed = toGatewayResponse('struct.check', {
    ok: false,
    error: '还没有可用结果',
    issues: ['先 struct.run'],
    requiresConfirmation: true,
  })
  assert.equal(failed.ok, false)
  if (!failed.ok) {
    assert.equal(failed.error.code, 'tool-failed')
    assert.equal(failed.error.message, '还没有可用结果')
    assert.deepEqual(failed.error.issues, ['先 struct.run'])
    assert.equal(failed.error.requiresConfirmation, true)
  }
})

test('归属：从点分名字派生 owner；坏名字不抛错', () => {
  assert.equal(toolOwner('struct.get_document'), 'struct')
  assert.equal(toolOwner('cad.move'), 'cad')
  assert.equal(toolOwner('notaspace'), '')
  assert.equal(toolOwner(''), '')
})
