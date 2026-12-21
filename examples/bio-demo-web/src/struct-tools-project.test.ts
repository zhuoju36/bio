/**
 * **项目级 AI 工具**（保存 / 打开 / 导出结果 / 导出模型）的契约测试。
 *
 * 这些用例锁的是**用户/模型能看到**的行为：
 *  - 四个工具都是 `irreversible`：没有 `confirmed:true` 时 `runTool` 不执行；
 *  - `struct.save` 走与 HTTP 同一份保存实现，写盘内容/哈希与磁盘一致；
 *  - `struct.open` 换文档、清历史；有未保存修改时**必须** `discard:true`；
 *  - 导出只允许写进当前项目目录：绝对路径 / `..` / 隐藏目录 / 符号链接逃逸 /
 *    `project.json` 全部拒绝；
 *  - 无项目 / 非磁盘项目 / 无结果 / 结果过期 / 多工况未指定 / 求解进行中各自
 *    返回可操作错误，而不是静默降级。
 *
 * 磁盘用真实临时目录（`mkdtemp`），工作区根用真实注册表 —— 路径安全边界只能
 * 用真文件系统验证，替身会把"realpath 挡符号链接"这条证据丢掉。
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { newGuid, runTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type {
  EnvelopeCaseResult,
  ProjectDocumentV8,
  SolveResult,
  SpectrumOutcome,
} from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import type { AnalysisRun, StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { DocumentSession } from './current-document.ts'
import { buildWorkspace } from './model.ts'
import { portalFrameDocument, sampleRun, fakeAnalysisService } from './struct-wiring-test-helpers.ts'
import { STRUCT_PROJECT_TOOL_NAMES, structProjectTools } from './struct-tools-project.ts'
import {
  DEFAULT_ROOT_ID,
  createWorkspaceProjectResolver,
  openWorkspaceRoots,
  workspaceProjectIdOf,
} from './workspace-roots.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'
import { PROJECT_FILE_NAME } from './workspace-projects.ts'
import { DIRECTORY_LINK_TYPE, fileSymlinkOrSkip } from './test-platform.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const STRUCT_ANALYSIS = () => {
  const workbench = new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
  return workbench
}

/** 一份完整、可过版本门 / 可派生的文档（复制自真实夹具，只改名字与 guid）。 */
function documentNamed(name: string): ProjectDocumentV8 {
  return { ...portalFrameDocument(), guid: newGuid(), name }
}

interface Harness {
  readonly base: string
  readonly root: string
  readonly projects: WorkspaceProjectResolver
  readonly session: DocumentSession
  readonly tools: readonly ToolDescriptor[]
  /** 在当前根目录下写一个磁盘项目，返回它的工作区 id。 */
  readonly addProject: (name: string, document: ProjectDocumentV8) => string
  /** 项目目录的绝对路径。 */
  readonly projectDir: (name: string) => string
  readonly cleanup: () => void
}

function createHarness(analysis: StructAnalysisService): Harness {
  const base = mkdtempSync(join(tmpdir(), 'bio-p102-project-tools-'))
  const root = join(base, 'projects')
  const dataDir = join(base, 'data')
  mkdirSync(root)
  mkdirSync(dataDir)
  const registry = openWorkspaceRoots({ dataDir, seedPath: root, homeDir: base })
  const projects = createWorkspaceProjectResolver(registry)
  const session = new DocumentSession()
  const tools = structProjectTools({
    analysis: () => analysis,
    session: () => session,
    projects: () => projects,
    roots: () => registry,
  })
  const addProject = (name: string, document: ProjectDocumentV8): string => {
    const dir = join(root, name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, PROJECT_FILE_NAME), `${JSON.stringify(document, null, 2)}\n`, 'utf8')
    return workspaceProjectIdOf(DEFAULT_ROOT_ID, name)
  }
  return {
    base,
    root,
    projects,
    session,
    tools,
    addProject,
    projectDir: (name) => join(root, name),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  }
}

function toolNamed(harness: Harness, name: string): ToolDescriptor {
  const tool = harness.tools.find((candidate) => candidate.name === name)
  assert.notEqual(tool, undefined, `工具表里应有 ${name}`)
  if (tool === undefined) throw new Error(`缺少工具 ${name}`)
  return tool
}

/**
 * 调一次工具。`confirmed` 缺省 true：模拟"用户应用了提案"之后网关交下来的
 * 执行上下文；默认参数刻意不是 `false`，避免每个用例都重复写一遍。
 */
async function call(
  harness: Harness,
  name: string,
  args: Record<string, unknown> = {},
  confirmed = true,
): Promise<
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string; issues?: readonly string[] }
> {
  const outcome = await runTool(toolNamed(harness, name), args, {
    callId: `test-${name}`,
    caller: 'agent',
    confirmed,
  })
  if (!outcome.ok) return outcome
  return { ok: true, value: outcome.value as Record<string, unknown> }
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/* ────────────────────────────── 契约 ────────────────────────────── */

test('契约：五个项目级工具都是 irreversible，参数/输出 schema 完整', () => {
  const harness = createHarness(STRUCT_ANALYSIS())
  try {
    assert.deepEqual(
      harness.tools.map((tool) => tool.name),
      [...STRUCT_PROJECT_TOOL_NAMES],
    )
    for (const tool of harness.tools) {
      assert.equal(tool.impact, 'irreversible', `${tool.name} 必须让用户确认`)
    }

    const open = toolNamed(harness, 'struct.open')
    assert.deepEqual(Object.keys(open.parameters), ['workspace', 'discard'])
    assert.equal(open.parameters.workspace?.required, true)

    const create = toolNamed(harness, 'struct.create_workspace')
    assert.deepEqual(Object.keys(create.parameters), ['name', 'parent', 'root'])
    assert.equal(create.parameters.name?.required, true, '项目名必填')
    assert.equal(create.parameters.parent?.required, undefined, '父路径可省略（根目录）')
    assert.equal(create.parameters.root?.required, undefined, '根可省略（default）')

    const exportResults = toolNamed(harness, 'struct.export_results')
    assert.deepEqual(Object.keys(exportResults.parameters), ['path', 'case'])
    assert.equal(exportResults.parameters.path?.required, undefined, 'path 可省略（时间戳默认）')

    const exportModel = toolNamed(harness, 'struct.export_model')
    assert.deepEqual(Object.keys(exportModel.parameters), ['path'])

    // 输出 schema 必须有 note，且 render 不读未声明字段（runTool 会校验输出）。
    for (const tool of harness.tools) {
      assert.notEqual(tool.output, undefined)
      const schema = tool.output?.schema
      const properties = schema !== undefined && schema.type === 'object' ? schema.properties : {}
      assert.ok('note' in properties, `${tool.name} 输出应声明 note`)
    }
  } finally {
    harness.cleanup()
  }
})

test('确认闸门：不可逆工具没有 confirmed:true 时 runTool 不执行', async () => {
  const harness = createHarness(STRUCT_ANALYSIS())
  try {
    const docA = documentNamed('A')
    const idA = harness.addProject('proj-a', docA)
    harness.session.noteOpened(docA, idA)
    const before = readFileSync(join(harness.projectDir('proj-a'), PROJECT_FILE_NAME), 'utf8')

    const outcome = await call(harness, 'struct.save', {}, false)
    assert.equal(outcome.ok, false)
    if (!outcome.ok) {
      assert.match(outcome.error, /不可恢复|需要用户确认/)
    }
    const after = readFileSync(join(harness.projectDir('proj-a'), PROJECT_FILE_NAME), 'utf8')
    assert.equal(after, before, '未确认时不能写盘')
  } finally {
    harness.cleanup()
  }
})

/* ────────────────────────────── struct.save ────────────────────────────── */

test('保存：把当前文档写回 project.json，返回路径/时间/哈希，磁盘内容随之变化', async () => {
  const analysis = STRUCT_ANALYSIS()
  const harness = createHarness(analysis)
  try {
    const onDisk = documentNamed('保存前')
    const edited = { ...onDisk, name: '保存后', guid: onDisk.guid }
    const id = harness.addProject('proj-save', onDisk)
    analysis.open(edited, { mode: 'editable' })
    harness.session.noteOpened(edited, id)

    const outcome = await call(harness, 'struct.save')
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
    if (!outcome.ok) return

    const value = outcome.value
    assert.equal(value['workspace'], id)
    assert.equal(value['path'], 'proj-save/project.json')
    assert.equal(value['members'], edited.members.length)
    assert.match(String(value['savedAt']), /^\d{4}-\d{2}-\d{2}T/u)
    assert.equal(Number(value['bytes']) > 0, true)

    const projectFile = join(harness.projectDir('proj-save'), PROJECT_FILE_NAME)
    const text = readFileSync(projectFile, 'utf8')
    // 哈希必须描述**磁盘上真正写的字节**（回读后计算），不是内存里的近似。
    assert.equal(value['sha256'], createHash('sha256').update(text, 'utf8').digest('hex'))
    assert.equal(value['bytes'], Buffer.byteLength(text, 'utf8'))

    const saved = readJson(projectFile) as { name?: unknown }
    assert.equal(saved.name, '保存后', '磁盘上的 project.json 必须变成当前文档')
  } finally {
    harness.cleanup()
  }
})

test('保存：没有当前项目 / 当前是夹具时给出可操作错误，且不写任何文件', async () => {
  const harness = createHarness(STRUCT_ANALYSIS())
  try {
    // 1) 没有任何当前项目
    const noProject = await call(harness, 'struct.save')
    assert.equal(noProject.ok, false)
    if (!noProject.ok) assert.match(noProject.error, /没有当前项目|磁盘工作区项目/u)

    // 2) 当前文档属于演示夹具（没有磁盘目录）
    const doc = documentNamed('夹具')
    harness.session.noteOpened(doc, 'portal-frame')
    const fixture = await call(harness, 'struct.save')
    assert.equal(fixture.ok, false)
    if (!fixture.ok) {
      assert.match(fixture.error, /不是磁盘项目/u)
      assert.match(fixture.error, /default:项目名/u)
    }
  } finally {
    harness.cleanup()
  }
})

test('保存：求解进行中拒绝（与 HTTP 写路由同一口径）', async () => {
  const doc = documentNamed('求解中')
  const harness = createHarness(fakeAnalysisService({ document: () => doc, solving: true }))
  try {
    const id = harness.addProject('proj-busy', doc)
    harness.session.noteOpened(doc, id)
    const outcome = await call(harness, 'struct.save')
    assert.equal(outcome.ok, false)
    if (!outcome.ok) {
      assert.match(outcome.error, /求解正在进行/u)
      assert.doesNotMatch(outcome.error, /没有当前项目/u)
    }
  } finally {
    harness.cleanup()
  }
})

/* ────────────────────────────── struct.open ────────────────────────────── */

test('打开：切到另一个磁盘项目，文档/归属变化，撤销历史清空', async () => {
  const analysis = STRUCT_ANALYSIS()
  const harness = createHarness(analysis)
  try {
    const docA = buildWorkspace('portal-frame').document
    const docB = buildWorkspace('cantilever').document
    const idA = harness.addProject('proj-a', docA)
    const idB = harness.addProject('proj-b', docB)

    analysis.open(docA, { mode: 'editable' })
    harness.session.noteOpened(docA, idA)
    assert.equal(harness.session.historyState().canUndo, false)

    const opened = await call(harness, 'struct.open', { workspace: idB })
    assert.equal(opened.ok, true)
    if (!opened.ok) return
    assert.equal(opened.value['workspace'], idB)
    // 磁盘项目的工作区显示名来自**目录名**（发现口径），不是 project.json 的 name：
    // 改文档名不应该悄悄改左栏文字（见 current-document.ts）。
    assert.equal(opened.value['name'], 'proj-b')
    assert.equal(opened.value['members'], docB.members.length)
    assert.equal(opened.value['mode'], 'editable')
    assert.equal(opened.value['editable'], true)
    assert.equal(opened.value['clearedHistory'], true)
    assert.equal(analysis.document().name, docB.name)
    assert.equal(harness.session.active?.workspaceId, idB)
    assert.equal(harness.session.historyState().canUndo, false, '打开项目不跨项目撤销')
  } finally {
    harness.cleanup()
  }
})

test('打开：有未保存修改时拒绝，必须显式 discard:true 才覆盖', async () => {
  const analysis = STRUCT_ANALYSIS()
  const harness = createHarness(analysis)
  try {
    const docA = documentNamed('A')
    const idA = harness.addProject('proj-a', docA)
    const docB = buildWorkspace('cantilever').document
    const idB = harness.addProject('proj-b', docB)

    // 当前文档 = A 的内存修改版（与磁盘上的 A 不一致）。
    const edited = { ...docA, name: 'A 的未保存修改' }
    analysis.open(edited, { mode: 'editable' })
    harness.session.noteOpened(edited, idA)

    const refused = await call(harness, 'struct.open', { workspace: idB })
    assert.equal(refused.ok, false)
    if (!refused.ok) {
      assert.match(refused.error, /discard:true/u)
      assert.match(refused.error, /未保存/u)
    }
    assert.equal(analysis.document().name, 'A 的未保存修改', '拒绝时不能换文档')

    const discarded = await call(harness, 'struct.open', { workspace: idB, discard: true })
    assert.equal(discarded.ok, true)
    if (discarded.ok) assert.equal(discarded.value['workspace'], idB)
    assert.equal(analysis.document().name, docB.name)
  } finally {
    harness.cleanup()
  }
})

test('打开：夹具名可直接打开；未知 id 报可操作错误（列出可用夹具）', async () => {
  const analysis = STRUCT_ANALYSIS()
  const harness = createHarness(analysis)
  try {
    const doc = documentNamed('起始')
    const id = harness.addProject('proj-a', doc)
    analysis.open(doc, { mode: 'editable' })
    harness.session.noteOpened(doc, id)

    const fixture = buildWorkspace('cantilever').document
    const opened = await call(harness, 'struct.open', { workspace: 'cantilever' })
    assert.equal(opened.ok, true)
    if (opened.ok) {
      assert.equal(opened.value['workspace'], 'cantilever')
      assert.equal(opened.value['name'], '悬臂梁')
    }
    assert.equal(analysis.document().name, fixture.name)

    const unknown = await call(harness, 'struct.open', { workspace: '不存在的项目' })
    assert.equal(unknown.ok, false)
    if (!unknown.ok) {
      assert.match(unknown.error, /无法打开/u)
      assert.match(unknown.error, /portal-frame/u)
    }

    // 空字符串会进到 execute，得到"缺什么、可用 id 在哪"的可操作错误；
    // 完全缺参数则由 runTool 的参数校验先拦下（带字段级 issues）。
    const empty = await call(harness, 'struct.open', { workspace: '  ' })
    assert.equal(empty.ok, false)
    if (!empty.ok) assert.match(empty.error, /缺少 workspace/u)

    const missing = await call(harness, 'struct.open', {})
    assert.equal(missing.ok, false)
    if (!missing.ok) {
      assert.match(missing.error, /参数不合法/u)
      assert.deepEqual(missing.issues, ['workspace: 必填'])
    }
  } finally {
    harness.cleanup()
  }
})

test('打开：求解进行中拒绝', async () => {
  const doc = documentNamed('求解中')
  const harness = createHarness(fakeAnalysisService({ document: () => doc, solving: true }))
  try {
    const id = harness.addProject('proj-busy', doc)
    harness.session.noteOpened(doc, id)
    const outcome = await call(harness, 'struct.open', { workspace: id, discard: true })
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assert.match(outcome.error, /求解正在进行/u)
  } finally {
    harness.cleanup()
  }
})

/* ────────────────────────────── struct.create_workspace ────────────────────────────── */

test('新建工作区：在根目录下建目录 + 空白 project.json，返回可直接交给 struct.open 的 id', async () => {
  const harness = createHarness(STRUCT_ANALYSIS())
  try {
    const outcome = await call(harness, 'struct.create_workspace', { name: '新项目' })
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
    if (!outcome.ok) return
    const value = outcome.value
    assert.equal(value['workspace'], 'default:新项目')
    assert.equal(value['name'], '新项目')
    assert.equal(value['path'], '新项目')
    assert.equal(value['rootId'], DEFAULT_ROOT_ID)
    assert.equal(value['projectFile'], '新项目/project.json')
    assert.equal(value['members'], 0, '新项目是空文档，不是某个模板')
    assert.match(String(value['note']), /struct\.open/)

    // 磁盘上真的有一个可被工作区解析器读到的项目。
    assert.equal(existsSync(join(harness.root, '新项目', PROJECT_FILE_NAME)), true)
    const onDisk = readJson(join(harness.root, '新项目', PROJECT_FILE_NAME)) as {
      name?: unknown
      units?: unknown
      members?: unknown
    }
    assert.equal(onDisk.name, '新项目')
    assert.equal(onDisk.units, 'SI', '文档层固定 SI（ADR-0017 §一）')
    assert.deepEqual(onDisk.members, [])
    const listed = harness.projects.read('default:新项目')
    assert.equal(listed.info.name, '新项目', '工作区解析器按新 id 能读到它')

    // 只建、不自动打开：当前文档归属没有被悄悄换掉。
    assert.equal(harness.session.active, undefined, '创建不等于打开')
  } finally {
    harness.cleanup()
  }
})

test('新建工作区：parent 指向已存在的子目录（只建一层），路径与 id 都带父路径', async () => {
  const harness = createHarness(STRUCT_ANALYSIS())
  try {
    mkdirSync(join(harness.root, 'A组'))
    const outcome = await call(harness, 'struct.create_workspace', {
      parent: 'A组',
      name: '子项目',
    })
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
    if (!outcome.ok) return
    assert.equal(outcome.value['path'], 'A组/子项目')
    assert.equal(outcome.value['workspace'], 'default:A组/子项目')
    assert.equal(outcome.value['projectFile'], 'A组/子项目/project.json')
    assert.equal(existsSync(join(harness.root, 'A组', '子项目', PROJECT_FILE_NAME)), true)
  } finally {
    harness.cleanup()
  }
})

test('新建工作区：确认闸门 / 同名 / 非法名 / 父目录缺失都不写盘', async () => {
  const harness = createHarness(STRUCT_ANALYSIS())
  try {
    // 1) 没有 confirmed：irreversible 工具一次都不执行。
    const unconfirmed = await call(harness, 'struct.create_workspace', { name: '未确认' }, false)
    assert.equal(unconfirmed.ok, false)
    if (!unconfirmed.ok) assert.match(unconfirmed.error, /不可恢复|需要用户确认/u)
    assert.deepEqual(readdirSync(harness.root), [], '未确认时不能留下目录')

    // 2) 非法名字：校验发生在 mkdir 之前。
    const invalid = await call(harness, 'struct.create_workspace', { name: 'bad/name' })
    assert.equal(invalid.ok, false)
    if (!invalid.ok) assert.match(invalid.error, /workspace-project-invalid/u)
    assert.deepEqual(readdirSync(harness.root), [])

    // 3) 父目录不存在：不递归创建。
    const missingParent = await call(harness, 'struct.create_workspace', {
      parent: '不存在的父目录',
      name: '子项目',
    })
    assert.equal(missingParent.ok, false)
    if (!missingParent.ok) assert.match(missingParent.error, /父目录不存在/u)
    assert.deepEqual(readdirSync(harness.root), [])

    // 4) 同名目录：拒绝且不覆盖已有 project.json。
    const created = await call(harness, 'struct.create_workspace', { name: '已存在' })
    assert.equal(created.ok, true)
    const before = readFileSync(join(harness.root, '已存在', PROJECT_FILE_NAME), 'utf8')
    const duplicate = await call(harness, 'struct.create_workspace', { name: '已存在' })
    assert.equal(duplicate.ok, false)
    if (!duplicate.ok) assert.match(duplicate.error, /目录已存在/u)
    assert.equal(
      readFileSync(join(harness.root, '已存在', PROJECT_FILE_NAME), 'utf8'),
      before,
      '同名时不能覆盖已存在的项目文件',
    )
  } finally {
    harness.cleanup()
  }
})

test('新建工作区：未知根 / 未配置根都给出可操作错误且不建目录', async () => {
  const harness = createHarness(STRUCT_ANALYSIS())
  try {
    const unknownRoot = await call(harness, 'struct.create_workspace', {
      root: '不存在的根',
      name: '项目',
    })
    assert.equal(unknownRoot.ok, false)
    if (!unknownRoot.ok) {
      assert.match(unknownRoot.error, /未知的工作区根目录/u)
      assert.match(unknownRoot.error, /default/u)
    }
    assert.deepEqual(readdirSync(harness.root), [])
  } finally {
    harness.cleanup()
  }

  // 宿主没有工作区根（未配置）时也必须显式失败，而不是猜一个目录。
  const analysis = STRUCT_ANALYSIS()
  const tools = structProjectTools({
    analysis: () => analysis,
    session: () => new DocumentSession(),
    projects: () => undefined,
    roots: () => undefined,
  })
  const outcome = await runTool(
    tools.find((tool) => tool.name === 'struct.create_workspace')!,
    { name: '项目' },
    { callId: 'create-no-roots', caller: 'agent', confirmed: true },
  )
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.match(outcome.error, /没有配置工作区根目录/u)
})

/* ────────────────────────────── 导出结果 ────────────────────────────── */

/** 一份"有可导出结果"的假服务（不需要 wasm 求解器）。 */
function analysisWithResult(document: ProjectDocumentV8, overrides = {}) {
  return fakeAnalysisService({
    document: () => document,
    result: () => sampleRun(),
    stale: false,
    documentIssues: () => [],
    checkSpecs: () => [],
    runChecks: () => [],
    ...overrides,
  })
}

/** 门式刚架 5 结点 × 6 自由度。 */
const PORTAL_DOF_COUNT = 5 * 6

function zeroArray(length: number): number[] {
  return new Array<number>(length).fill(0)
}

function portalEndForces(values: number[]) {
  return {
    values: Float64Array.from(values),
    offsets: Uint32Array.from([0, values.length]),
    elementIds: Uint32Array.from([1]),
    bases: ['local'] as const,
    types: ['frame3d'] as const,
  }
}

/** 一份完整的含 RSA 组合包络（用真实 SolveResult 形状测工具导出复用）。 */
function envelopeResult(
  omissions: EnvelopeCaseResult['omissions'] = [],
): SolveResult {
  const branch = (
    displacements: number[],
    reactions: number[],
    endForces: number[],
  ) => ({
    displacements: Float64Array.from(displacements),
    reactions: Float64Array.from(reactions),
    localEndForces: portalEndForces(endForces),
  })
  const minDisplacements = zeroArray(PORTAL_DOF_COUNT)
  const maxDisplacements = zeroArray(PORTAL_DOF_COUNT)
  const governingDisplacements = zeroArray(PORTAL_DOF_COUNT)
  minDisplacements[0] = -0.002
  maxDisplacements[0] = 0.004
  governingDisplacements[0] = 0.004
  const minReactions = zeroArray(PORTAL_DOF_COUNT)
  const maxReactions = zeroArray(PORTAL_DOF_COUNT)
  const governingReactions = zeroArray(PORTAL_DOF_COUNT)
  minReactions[5] = -100
  maxReactions[5] = 300
  governingReactions[5] = 300
  const minEnd = zeroArray(12)
  const maxEnd = zeroArray(12)
  const governingEnd = zeroArray(12)
  minEnd[0] = -10
  maxEnd[0] = 30
  governingEnd[0] = 30
  return {
    cases: {
      恒载: {
        kind: 'static',
        result: {
          displacements: Float64Array.from(zeroArray(PORTAL_DOF_COUNT)),
          reactions: Float64Array.from(zeroArray(PORTAL_DOF_COUNT)),
        },
      },
    },
    combinations: {
      包络: {
        kind: 'envelope',
        min: branch(minDisplacements, minReactions, minEnd),
        max: branch(maxDisplacements, maxReactions, maxEnd),
        governing: branch(governingDisplacements, governingReactions, governingEnd),
        sources: [
          { name: '恒载', factor: 1.2, kind: 'static' },
          { name: 'RSA-X', factor: 1, kind: 'response-spectrum' },
        ],
        omissions,
      },
    },
    statuses: {},
    problems: {},
    provenance: {
      solverId: 'stub-solver',
      solverVersion: '0.0.0',
      inputHash: 'fedcba98',
      elementTypes: ['frame3d'],
      timestamp: '2026-01-01T00:00:00.000Z',
    },
  }
}

/** 一份带正幅值端力 / 反力的 RSA 结果。 */
function spectrumResult(): SolveResult {
  const combined = zeroArray(PORTAL_DOF_COUNT)
  combined[0] = 0.005
  const endForces = portalEndForces(zeroArray(12))
  endForces.values[0] = 123
  const amplitude = {
    endForces,
    reactions: Float64Array.from(zeroArray(PORTAL_DOF_COUNT)),
    omissions: [] as { quantity: 'end-forces' | 'reactions'; reason: string }[],
  }
  const spectrum: SpectrumOutcome = {
    method: 'CQC',
    dampingRatio: 0.05,
    modesUsed: 3,
    massRatioByDir: [0.93, 0.91, 0.4],
    targetMassRatio: 0.9,
    periodRange: { min: 0.05, max: 1.2 },
    byDirection: [
      {
        dir: 0,
        factor: 1,
        modesUsed: 3,
        massRatio: 0.93,
        spectrumMax: 2.1,
        modalResponses: [0.01, -0.004, 0.002],
        combinedScalar: 0.011,
        combos: Float64Array.from(combined),
        maxDisplacement: 0.005,
        amplitude,
      },
    ],
    combined: Float64Array.from(combined),
    directionalFactors: [{ dir: 0, factor: 1 }],
    warnings: [],
    amplitude,
  }
  return {
    cases: {
      'RSA-X': { kind: 'response-spectrum', responseSpectrum: spectrum },
    },
    combinations: {},
    statuses: {},
    problems: {},
    provenance: {
      solverId: 'stub-solver',
      solverVersion: '0.0.0',
      inputHash: 'spectrum-input',
      elementTypes: ['frame3d'],
      timestamp: '2026-01-01T00:00:00.000Z',
    },
  }
}

function analysisWithRun(document: ProjectDocumentV8, run: AnalysisRun) {
  return analysisWithResult(document, { result: () => run })
}

test('导出结果：写进项目目录，内容是该工况的 CSV，返回相对路径与字节数', async () => {
  const doc = documentNamed('结果导出')
  const harness = createHarness(analysisWithResult(doc))
  try {
    const id = harness.addProject('proj-export', doc)
    harness.session.noteOpened(doc, id)
    mkdirSync(join(harness.projectDir('proj-export'), 'exports'))

    const outcome = await call(harness, 'struct.export_results', {
      path: 'exports/results.csv',
      case: '恒载',
    })
    assert.equal(outcome.ok, true)
    if (!outcome.ok) return
    assert.equal(outcome.value['path'], 'exports/results.csv')
    assert.equal(outcome.value['case'], '恒载')
    assert.equal(outcome.value['overwritten'], false)

    const written = readFileSync(join(harness.projectDir('proj-export'), 'exports', 'results.csv'), 'utf8')
    assert.equal(outcome.value['bytes'], Buffer.byteLength(written, 'utf8'))
    assert.match(written, /# 结点位移/u)
    assert.match(written, /恒载/u)
  } finally {
    harness.cleanup()
  }
})

test('导出结果：含 RSA 组合包络按逐分量 min/max/governing 导出，不套静力四表', async () => {
  const doc = documentNamed('包络导出')
  const run = sampleRun({ result: envelopeResult() })
  const harness = createHarness(analysisWithRun(doc, run))
  try {
    const id = harness.addProject('proj-envelope', doc)
    harness.session.noteOpened(doc, id)

    const outcome = await call(harness, 'struct.export_results', {
      path: 'envelope.csv',
      case: '包络',
    })
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
    if (!outcome.ok) return
    assert.equal(outcome.value['case'], '包络')
    const written = readFileSync(
      join(harness.projectDir('proj-envelope'), 'envelope.csv'),
      'utf8',
    )
    assert.match(written, /# 组合包络信息/u)
    assert.match(written, /min = S − R/u)
    assert.match(written, /# 结点位移包络（逐分量 min\/max\/governing）/u)
    assert.match(written, /# 单元端力包络（局部坐标，逐分量 min\/max\/governing）/u)
    assert.match(written, /# 支座反力包络（逐分量 min\/max\/governing）/u)
    assert.match(written, /包络,1,0,0,0,UX,-0\.002,0\.004,0\.004,m/u)
    assert.equal(written.includes('# 平衡'), false, '包络不套用普通静力组合的平衡表')
  } finally {
    harness.cleanup()
  }
})

test('导出结果：包络缺项时返回可操作错误，不写残缺 CSV', async () => {
  const doc = documentNamed('包络缺项')
  const run = sampleRun({
    result: envelopeResult([
      {
        quantity: 'end-forces',
        reason: '内核未提供逐模端力恢复',
        source: 'RSA-X',
      },
    ]),
  })
  const harness = createHarness(analysisWithRun(doc, run))
  try {
    const id = harness.addProject('proj-envelope-bad', doc)
    harness.session.noteOpened(doc, id)

    const outcome = await call(harness, 'struct.export_results', {
      path: 'bad.csv',
      case: '包络',
    })
    assert.equal(outcome.ok, false)
    if (!outcome.ok) {
      assert.match(outcome.error, /envelope-incomplete/u)
      assert.match(outcome.error, /内核未提供逐模端力恢复/u)
      assert.match(outcome.error, /不会截断缺项或按 0 补齐/u)
    }
    assert.equal(
      existsSync(join(harness.projectDir('proj-envelope-bad'), 'bad.csv')),
      false,
    )
  } finally {
    harness.cleanup()
  }
})

test('导出结果：独立 RSA 工况导出幅值表并标明幅值、无符号（复用新 CSV 语义）', async () => {
  const doc = documentNamed('RSA 导出')
  const run = sampleRun({ result: spectrumResult() })
  const harness = createHarness(analysisWithRun(doc, run))
  try {
    const id = harness.addProject('proj-rsa', doc)
    harness.session.noteOpened(doc, id)

    const outcome = await call(harness, 'struct.export_results', {
      path: 'rsa.csv',
      case: 'RSA-X',
    })
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
    if (!outcome.ok) return
    assert.equal(outcome.value['case'], 'RSA-X')
    const written = readFileSync(join(harness.projectDir('proj-rsa'), 'rsa.csv'), 'utf8')
    assert.match(written, /# 反应谱信息/u)
    assert.match(written, /幅值、无符号/u)
    assert.match(written, /# 结点位移幅值（无符号）/u)
    assert.match(written, /# 单元端力幅值（局部坐标，无符号）/u)
    assert.match(written, /1,0,0,0,0\.005,0,0,0,0,0/u)
    assert.equal(written.includes('# 平衡'), false, '幅值结果不计算平衡')
  } finally {
    harness.cleanup()
  }
})

test('导出结果：省略路径时写 results-<时间戳>.csv，重复导出会报告覆盖', async () => {
  const doc = documentNamed('默认名')
  const harness = createHarness(analysisWithResult(doc))
  try {
    const id = harness.addProject('proj-default', doc)
    harness.session.noteOpened(doc, id)

    const first = await call(harness, 'struct.export_results')
    assert.equal(first.ok, true)
    if (!first.ok) return
    const path = String(first.value['path'])
    // 时间戳压缩成 YYYYMMDDhhmmss-mmm（UTC），排序即时间序。
    assert.match(path, /^results-\d{14}-\d{3}\.csv$/u)
    assert.equal(readdirSync(harness.projectDir('proj-default')).includes(path), true)
    assert.equal(first.value['overwritten'], false)

    const again = await call(harness, 'struct.export_results', { path })
    assert.equal(again.ok, true)
    if (again.ok) assert.equal(again.value['overwritten'], true)
  } finally {
    harness.cleanup()
  }
})

test('导出结果：没有结果 / 结果过期 / 多工况未指定 / 没有文档 → 可操作错误', async () => {
  const doc = documentNamed('无结果')
  const harness = createHarness(analysisWithResult(doc, { result: () => undefined }))
  try {
    const id = harness.addProject('proj-empty', doc)
    harness.session.noteOpened(doc, id)

    const noResult = await call(harness, 'struct.export_results')
    assert.equal(noResult.ok, false)
    if (!noResult.ok) assert.match(noResult.error, /no-result/u)

    const staleHarness = createHarness(analysisWithResult(doc, { stale: true }))
    try {
      const staleId = staleHarness.addProject('proj-stale', doc)
      staleHarness.session.noteOpened(doc, staleId)
      const stale = await call(staleHarness, 'struct.export_results')
      assert.equal(stale.ok, false)
      if (!stale.ok) assert.match(stale.error, /result-stale/u)
    } finally {
      staleHarness.cleanup()
    }

    const twoCases = sampleRun()
    const second = {
      ...twoCases,
      result: {
        ...twoCases.result,
        cases: {
          ...twoCases.result.cases,
          活载: twoCases.result.cases['恒载']!,
        },
      },
    }
    const multiHarness = createHarness(analysisWithResult(doc, { result: () => second }))
    try {
      const multiId = multiHarness.addProject('proj-multi', doc)
      multiHarness.session.noteOpened(doc, multiId)
      const multi = await call(multiHarness, 'struct.export_results')
      assert.equal(multi.ok, false)
      if (!multi.ok) {
        assert.match(multi.error, /case-required/u)
        assert.match(multi.error, /恒载/u)
        assert.match(multi.error, /活载/u)
      }
    } finally {
      multiHarness.cleanup()
    }

    const noDocHarness = createHarness(fakeAnalysisService())
    try {
      // 归属仍在磁盘项目上，但工作台读不到文档 → no-document。
      noDocHarness.session.noteOpened(doc, noDocHarness.addProject('proj-nodoc', doc))
      const noDocument = await call(noDocHarness, 'struct.export_results')
      assert.equal(noDocument.ok, false)
      if (!noDocument.ok) assert.match(noDocument.error, /no-document/u)
    } finally {
      noDocHarness.cleanup()
    }
  } finally {
    harness.cleanup()
  }
})

/* ────────────────────────────── 模型导出 ────────────────────────────── */

test('导出模型：写模型表 CSV，返回构件数；没有文档时报错', async () => {
  const doc = documentNamed('模型导出')
  const harness = createHarness(analysisWithResult(doc))
  try {
    const id = harness.addProject('proj-model', doc)
    harness.session.noteOpened(doc, id)

    const outcome = await call(harness, 'struct.export_model', { path: 'model.csv' })
    assert.equal(outcome.ok, true)
    if (!outcome.ok) return
    assert.equal(outcome.value['path'], 'model.csv')
    assert.equal(outcome.value['members'], doc.members.length)
    const text = readFileSync(join(harness.projectDir('proj-model'), 'model.csv'), 'utf8')
    assert.match(text, /# 构件/u)
    assert.match(text, /# 节点/u)
    assert.equal(outcome.value['bytes'], Buffer.byteLength(text, 'utf8'))

    const noDoc = createHarness(fakeAnalysisService())
    try {
      noDoc.session.noteOpened(doc, noDoc.addProject('proj-nodoc', doc))
      const missing = await call(noDoc, 'struct.export_model')
      assert.equal(missing.ok, false)
      if (!missing.ok) assert.match(missing.error, /还没有打开文档/u)
    } finally {
      noDoc.cleanup()
    }
  } finally {
    harness.cleanup()
  }
})

/* ────────────────────────────── 路径安全 ────────────────────────────── */

test('路径安全：绝对路径 / .. / 反斜杠 / 隐藏目录 / project.json / 缺目录 一律拒绝', async () => {
  const doc = documentNamed('路径安全')
  const harness = createHarness(analysisWithResult(doc))
  try {
    const id = harness.addProject('proj-safe', doc)
    harness.session.noteOpened(doc, id)
    const projectDir = harness.projectDir('proj-safe')
    const outside = join(harness.base, 'outside')
    mkdirSync(outside)
    // 目录软链：Windows 上是 junction（创建不需要特权）；测的是"软链逃逸"，不是软链本身。
    symlinkSync(outside, join(projectDir, 'escape'), DIRECTORY_LINK_TYPE)

    const cases: readonly (readonly [string, RegExp])[] = [
      ['/tmp/evil.csv', /绝对路径/u],
      ['../evil.csv', /逃出|不允许|逃出/u],
      ['..\\evil.csv', /POSIX|反斜杠/u],
      ['.hidden/evil.csv', /隐藏目录/u],
      ['project.json', /不能是项目文件/u],
      ['missing/evil.csv', /不存在|不可访问/u],
      ['escape/evil.csv', /符号链接|逃出/u],
    ]
    for (const [path, pattern] of cases) {
      const outcome = await call(harness, 'struct.export_results', { path })
      assert.equal(outcome.ok, false, `应拒绝 path=${path}`)
      if (!outcome.ok) assert.match(outcome.error, pattern, `拒绝原因应可操作：${path}`)
    }

    // 越界写入一个都没有发生。
    assert.deepEqual(
      readdirSync(projectDir).sort(),
      ['escape', PROJECT_FILE_NAME],
    )
    assert.deepEqual(readdirSync(outside), [])
  } finally {
    harness.cleanup()
  }
})

test('路径安全：目标已存在且是符号链接时拒绝覆盖（不跟随链接写盘）', async (t) => {
  const doc = documentNamed('链接目标')
  const harness = createHarness(analysisWithResult(doc))
  try {
    const id = harness.addProject('proj-link', doc)
    harness.session.noteOpened(doc, id)
    const projectDir = harness.projectDir('proj-link')
    const outside = join(harness.base, 'outside-target.csv')
    writeFileSync(outside, '不要被覆盖\n', 'utf8')
    // 这里必须是被拒绝覆盖的**文件**软链本身：junction 只能指向目录，替代不了。
    if (!fileSymlinkOrSkip(t, outside, join(projectDir, 'linked.csv'))) return

    const outcome = await call(harness, 'struct.export_results', { path: 'linked.csv' })
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assert.match(outcome.error, /不是普通文件|符号链接/u)
    assert.equal(readFileSync(outside, 'utf8'), '不要被覆盖\n', '链接指向的文件不能被改动')
  } finally {
    harness.cleanup()
  }
})

test('导出：当前不是磁盘项目时拒绝（夹具没有可写的项目目录）', async () => {
  const doc = documentNamed('夹具导出')
  const harness = createHarness(analysisWithResult(doc))
  try {
    harness.session.noteOpened(doc, 'portal-frame')
    const outcome = await call(harness, 'struct.export_model')
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assert.match(outcome.error, /不是磁盘项目/u)
  } finally {
    harness.cleanup()
  }
})
