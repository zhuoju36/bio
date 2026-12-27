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

import { defineTool } from '@building-in-one/bio-core'
import type { ToolDescriptor } from '@building-in-one/bio-core'

import type { ProfileCapabilities } from './profile-switch.ts'
import {
  ALLOW_AGENT_SOLVE_ENV,
  allowAgentSolveFromEnv,
  listServerTools,
  resolveToolCall,
  toGatewayResponse,
  toolAvailableInProfile,
  toolOwner,
} from './tool-gateway.ts'

const STRUCT_READ = defineTool({
  name: 'struct.query_result',
  description: '查结果状态',
  impact: 'read',
  parameters: {},
  execute: () => ({ ok: true }),
})

/**
 * 求解工具：仍注册在宿主工具表里（用户/命令行走 /api/solve*），但 AI 网关
 * 必须把它从列表里隐藏、并在直调时 403。不能因为影响面是 read 就当作普通只读。
 */
const STRUCT_SOLVE_RUN = defineTool({
  name: 'struct.run',
  description: '跑一遍求解',
  impact: 'read',
  parameters: {},
  execute: () => ({ ok: true }),
})

const STRUCT_SOLVE_STAGED = defineTool({
  name: 'struct.run_staged',
  description: '逐阶段求解',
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

const FILE_LIST = defineTool({
  name: 'file.list',
  description: '列当前项目文件',
  impact: 'read',
  parameters: {},
  execute: () => ({ ok: true }),
})

const FILE_WRITE = defineTool({
  name: 'file.write',
  description: '写当前项目文件',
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
  viewport3d: true,
  normCn: false,
}

const CAPS_CAD_ONLY: ProfileCapabilities = {
  cad: true,
  cad3d: false,
  struct: false,
  structAnalysis: false,
  ai: true,
  viewport3d: false,
  normCn: false,
}

const TOOLS: readonly ToolDescriptor[] = [
  STRUCT_READ,
  STRUCT_SOLVE_RUN,
  STRUCT_SOLVE_STAGED,
  STRUCT_EDIT,
  STRUCT_IRREVERSIBLE,
  CAD_SERVER_TOOL,
  CLIENT_TOOL,
]

const TOOLS_WITH_FILE: readonly ToolDescriptor[] = [...TOOLS, FILE_LIST, FILE_WRITE]

test('过滤：struct profile 只列 struct 服务端工具（客户端 CAD / 无头 CAD 都不混进来）', () => {
  const listed = listServerTools(TOOLS, CAPS_STRUCT)
  assert.deepEqual(
    listed.map((tool) => tool.name),
    ['struct.query_result', 'struct.update_member', 'struct.export_project'],
  )
  for (const tool of listed) {
    assert.equal(tool.source, 'server')
    assert.equal(tool.owner, 'struct')
    assert.equal(tool.title, tool.name)
  }
})

test('过滤：求解工具不出现在 /api/tools（struct.run / struct.run_staged 从 AI 工具表删除）', () => {
  const listed = listServerTools(TOOLS, CAPS_STRUCT)
  const names = listed.map((tool) => tool.name)
  assert.equal(names.includes('struct.run'), false, 'struct.run 不得暴露给 AI')
  assert.equal(names.includes('struct.run_staged'), false, 'struct.run_staged 不得暴露给 AI')
  // 只读/验算/容量类工具仍应在表里：求解被拦截，不等于把结果读取也砍掉。
  assert.ok(names.includes('struct.query_result'))
})

test('调用：求解工具直调 403 tool-solve-user-only，原因可读且不执行', () => {
  for (const name of ['struct.run', 'struct.run_staged']) {
    const resolved = resolveToolCall({ name, arguments: {}, confirmed: true }, TOOLS, CAPS_STRUCT)
    assert.equal(resolved.ok, false, `${name} 必须被拒绝`)
    if (resolved.ok) continue
    assert.equal(resolved.status, 403)
    assert.equal(resolved.code, 'tool-solve-user-only')
    assert.equal(resolved.field, 'name')
    assert.match(resolved.message, /求解必须由用户点击\/命令触发/)
    assert.match(resolved.message, /AI 只做求解前建模与求解后数据处理/)
    assert.match(resolved.message, /不得伪造求解结果/)
  }
})

test('宿主开关 BIO_ALLOW_AGENT_SOLVE=1：求解工具进入列表并可调用，默认仍 403（B-12①）', () => {
  assert.equal(allowAgentSolveFromEnv({}), false, '默认关闭')
  assert.equal(allowAgentSolveFromEnv({ [ALLOW_AGENT_SOLVE_ENV]: 'true' }), false, '只认字面量 1')
  assert.equal(allowAgentSolveFromEnv({ [ALLOW_AGENT_SOLVE_ENV]: '1' }), true)

  const listed = listServerTools(TOOLS, CAPS_STRUCT, { allowAgentSolve: true })
  const names = listed.map((tool) => tool.name)
  assert.ok(names.includes('struct.run'), '开关打开后求解工具应进入工具表')
  assert.ok(names.includes('struct.run_staged'))
  // 其余过滤边界不变（客户端工具 / 无头 CAD 仍不暴露）。
  assert.equal(names.includes('cad.list_drawings'), false)

  const resolved = resolveToolCall(
    { name: 'struct.run', arguments: { caseName: '恒载' } },
    TOOLS,
    CAPS_STRUCT,
    { allowAgentSolve: true },
  )
  assert.equal(resolved.ok, true, '开关打开后应走正式工具契约执行')
  if (resolved.ok) {
    assert.equal(resolved.name, 'struct.run')
    assert.deepEqual(resolved.args, { caseName: '恒载' })
    assert.equal(resolved.confirmed, false, '求解工具是 read，不需要确认闸门')
  }

  // 默认（不传 options）仍保持旧行为：隐藏 + 403。
  assert.equal(
    listServerTools(TOOLS, CAPS_STRUCT).some((tool) => tool.name === 'struct.run'),
    false,
  )
  const blocked = resolveToolCall({ name: 'struct.run', arguments: {} }, TOOLS, CAPS_STRUCT)
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.equal(blocked.code, 'tool-solve-user-only')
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
    { name: 'struct.query_result', arguments: { mode: 'linear' } },
    TOOLS,
    CAPS_STRUCT,
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.name, 'struct.query_result')
    assert.deepEqual(resolved.args, { mode: 'linear' })
    assert.equal(resolved.tool, STRUCT_READ)
  }
})

test('调用：省略 arguments 等价空对象', () => {
  const resolved = resolveToolCall({ name: 'struct.query_result' }, TOOLS, CAPS_STRUCT)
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
  const resolved = resolveToolCall({ name: 'struct.query_result' }, TOOLS, CAPS_CAD_ONLY)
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
  const resolved = resolveToolCall({ name: 'struct.query_result', confirmed: true }, TOOLS, CAPS_STRUCT)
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
    { name: 'struct.query_result', arguments: ['oops'] },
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

test('过滤：python.* 工具随 ai 能力暴露；ai:false 时隐藏并 403 tool-not-in-profile', () => {
  const PYTHON_RUN_ANALYSIS = defineTool({
    name: 'python.run_analysis',
    description: '在 Pyodide WASM 沙箱执行只读 Python 计算',
    impact: 'read',
    parameters: {},
    execute: () => ({ ok: true }),
  })
  const tools = [...TOOLS, PYTHON_RUN_ANALYSIS]

  const listedWithAi = listServerTools(tools, CAPS_STRUCT)
  const pythonTool = listedWithAi.find((tool) => tool.name === 'python.run_analysis')
  assert.ok(pythonTool !== undefined, 'ai: true 时应暴露 python.run_analysis')
  assert.equal(pythonTool.owner, 'python')
  assert.equal(pythonTool.source, 'server')
  assert.equal(pythonTool.impact, 'read')

  const listedInCadWithAi = listServerTools(tools, CAPS_CAD_ONLY)
  assert.ok(
    listedInCadWithAi.some((tool) => tool.name === 'python.run_analysis'),
    'cad-only 下只要 ai: true 也可调用 python.run_analysis',
  )

  const allowed = resolveToolCall(
    { name: 'python.run_analysis', arguments: { code: 'RESULT = 1' } },
    tools,
    CAPS_STRUCT,
  )
  assert.equal(allowed.ok, true)
  if (allowed.ok) {
    assert.equal(allowed.name, 'python.run_analysis')
    assert.equal(allowed.confirmed, false)
  }

  const capsNoAi: ProfileCapabilities = { ...CAPS_STRUCT, ai: false }
  assert.equal(toolAvailableInProfile(PYTHON_RUN_ANALYSIS, capsNoAi), false)
  assert.equal(
    listServerTools(tools, capsNoAi).some((tool) => tool.name === 'python.run_analysis'),
    false,
    'ai: false 时工具列表应隐藏 python.run_analysis',
  )
  const denied = resolveToolCall(
    { name: 'python.run_analysis', arguments: { code: 'RESULT = 1' } },
    tools,
    capsNoAi,
  )
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.equal(denied.status, 403)
    assert.equal(denied.code, 'tool-not-in-profile')
    assert.equal(denied.field, 'name')
  }
})

test('L0：项目上下文只允许 read；写工具 403 tool-read-only', () => {
  const allowed = resolveToolCall(
    { name: 'struct.query_result', arguments: {} },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
    { aiPermissionLevel: 'read' },
  )
  assert.equal(allowed.ok, true)
  if (allowed.ok) assert.equal(allowed.confirmed, false)

  const blocked = resolveToolCall(
    { name: 'struct.update_member', arguments: {}, confirmed: true },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
    { aiPermissionLevel: 'read' },
  )
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.status, 403)
    assert.equal(blocked.code, 'tool-read-only')
    assert.match(blocked.message, /L0 只读/)
  }
})

test('L1：项目上下文拒绝 file.* 等项目操作（即使 confirmed）', () => {
  const blocked = resolveToolCall(
    { name: 'file.list', arguments: {}, confirmed: true },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
    { aiPermissionLevel: 'edit' },
  )
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.status, 403)
    assert.equal(blocked.code, 'tool-project-permission-required')
    assert.match(blocked.message, /L2 项目受控/)
  }
})

test('L2：file.* 即使 impact=read 也必须有顶层 confirmed；带确认才放行并标记 confirmed', () => {
  const missing = resolveToolCall(
    { name: 'file.list', arguments: {} },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
    { aiPermissionLevel: 'project' },
  )
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 403)
    assert.equal(missing.code, 'tool-confirmation-required')
    assert.equal(missing.field, 'confirmed')
  }

  const allowed = resolveToolCall(
    { name: 'file.list', arguments: {}, confirmed: true },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
    { aiPermissionLevel: 'project' },
  )
  assert.equal(allowed.ok, true)
  if (allowed.ok) {
    assert.equal(allowed.name, 'file.list')
    assert.equal(allowed.confirmed, true)
  }

  const write = resolveToolCall(
    { name: 'file.write', arguments: {}, confirmed: true },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
    { aiPermissionLevel: 'project' },
  )
  assert.equal(write.ok, true)
  if (write.ok) assert.equal(write.confirmed, true)
})

test('L2：求解在项目上下文仍受 allowAgentSolve 约束；L1 下环境开关不能越过项目权限', () => {
  const l2 = resolveToolCall(
    { name: 'struct.run', arguments: {}, confirmed: true },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
    { allowAgentSolve: true, aiPermissionLevel: 'project' },
  )
  assert.equal(l2.ok, true)
  if (l2.ok) assert.equal(l2.confirmed, true)

  const noSolve = resolveToolCall(
    { name: 'struct.run', arguments: {}, confirmed: true },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
    { allowAgentSolve: false, aiPermissionLevel: 'project' },
  )
  assert.equal(noSolve.ok, false)
  if (!noSolve.ok) {
    assert.equal(noSolve.code, 'tool-solve-user-only')
  }

  const l1 = resolveToolCall(
    { name: 'struct.run', arguments: {}, confirmed: true },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
    { allowAgentSolve: true, aiPermissionLevel: 'edit' },
  )
  assert.equal(l1.ok, false)
  if (!l1.ok) {
    assert.equal(l1.code, 'tool-project-permission-required')
  }
})

test('file.* 只在 L2 项目上下文暴露；L1 / 没有项目上下文时连列表都不出现', () => {
  const l1 = listServerTools(TOOLS_WITH_FILE, CAPS_STRUCT, { aiPermissionLevel: 'edit' })
  assert.equal(l1.some((tool) => tool.name === 'file.list'), false)
  assert.equal(l1.some((tool) => tool.name === 'file.write'), false)
  const l2 = listServerTools(TOOLS_WITH_FILE, CAPS_STRUCT, {
    aiPermissionLevel: 'project',
  })
  assert.ok(l2.some((tool) => tool.name === 'file.list'))
  assert.ok(l2.some((tool) => tool.name === 'file.write'))
  const noContext = listServerTools(TOOLS_WITH_FILE, CAPS_STRUCT)
  assert.equal(noContext.some((tool) => tool.name === 'file.list'), false)

  const legacy = resolveToolCall(
    { name: 'file.list', arguments: {}, confirmed: true },
    TOOLS_WITH_FILE,
    CAPS_STRUCT,
  )
  assert.equal(legacy.ok, true)
  if (legacy.ok) assert.equal(legacy.confirmed, false)
})

test('归属：从点分名字派生 owner；坏名字不抛错', () => {
  assert.equal(toolOwner('struct.get_document'), 'struct')
  assert.equal(toolOwner('cad.move'), 'cad')
  assert.equal(toolOwner('notaspace'), '')
  assert.equal(toolOwner(''), '')
})
