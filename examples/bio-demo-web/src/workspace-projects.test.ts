/**
 * 磁盘项目工作区（`fs:<相对路径>`）的契约测试。
 *
 * 用 `mkdtemp` 造**真实**目录树：路径安全靠 `realpath` 而不是字符串规则，
 * 符号链接逃逸只能用真链接来测。每个用例自己清理临时目录。
 *
 * 覆盖三组决策点：
 *  1. 创建：合法/重名/非法名/父目录不存在/越界（`..`、绝对路径、symlink）；
 *  2. 发现：深度 ≤3、跳过隐藏目录 / node_modules / 符号链接；
 *  3. 打开/保存：`/api/state` 与 `/api/solve` 能解析 `fs:` id；保存原子写回、
 *     guid 不变；非磁盘项目返回 `saved:false` 而不是报错。
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { StructModelStore } from '@zhuoju36/bio-struct-model'

import { loadProjectDocument } from './document.ts'
import { DocumentSession, currentDocument, resolveCurrentDocument } from './current-document.ts'
import { buildStateResponse } from './state.ts'
import { solveRequest } from './solve.ts'
import { FEMRS_PATH, FEMRS_SKIP, createTestWorkbench } from './struct-wiring-test-helpers.ts'
import {
  PROJECT_SCAN_MAX_DEPTH,
  WorkspaceProjectError,
  createProjectWorkspace,
  discoverProjectWorkspaces,
  isProjectWorkspaceId,
  projectRelativePathOf,
  projectWorkspaceId,
  readProjectWorkspace,
  saveProjectWorkspace,
  validateProjectName,
} from './workspace-projects.ts'
import { saveWorkspaceDocument } from './workspace-save.ts'

/** 造一个测试根目录；结束时由调用方 rm。 */
async function makeRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'bio-workspace-projects-'))
}

/** 断言异常是 `WorkspaceProjectError`，并返回它（顺带打印完整消息）。 */
async function rejectionOf(promise: Promise<unknown>): Promise<WorkspaceProjectError> {
  try {
    await promise
  } catch (error) {
    assert.ok(
      error instanceof WorkspaceProjectError,
      `应抛 WorkspaceProjectError，实际：${String(error)}`,
    )
    return error
  }
  assert.fail('应抛异常，但没有抛')
}

function syncRejectionOf(fn: () => unknown): WorkspaceProjectError {
  try {
    fn()
  } catch (error) {
    assert.ok(
      error instanceof WorkspaceProjectError,
      `应抛 WorkspaceProjectError，实际：${String(error)}`,
    )
    return error
  }
  assert.fail('应抛异常，但没有抛')
}

/** 在 `dir` 里放一个最小 `project.json`（内容只需是合法 JSON）。 */
async function writeProjectMarker(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'project.json'), JSON.stringify({ name }), 'utf8')
}

/* ─────────────────────────────── 创建 ─────────────────────────────── */

test('创建：返回 fs: id，磁盘上有目录与合法 v5 文档（默认材料 C30 / 截面 400×400）', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '测试项目' })
    assert.equal(created.id, 'fs:测试项目')
    assert.equal(created.name, '测试项目')
    assert.equal(created.path, '测试项目')

    const raw = await readFile(join(root, '测试项目', 'project.json'), 'utf8')
    const loaded = loadProjectDocument(JSON.parse(raw))
    assert.equal(loaded.document.formatVersion, 6)
    assert.equal(loaded.document.name, '测试项目')
    assert.equal(loaded.document.units, 'SI')
    assert.match(loaded.document.guid, /^[0-9A-Za-z_$]{22}$/u)
    assert.deepEqual(loaded.document.members, [])
    assert.deepEqual(loaded.document.loadCases, [])
    assert.deepEqual(
      loaded.document.materials.map((material) => [material.name, material.kind, material.E, material.density]),
      [['C30', 'concrete', 3.0e10, 2500]],
    )
    assert.deepEqual(
      loaded.document.frameSections.map((section) => [section.name, section.shape, section.params]),
      [['400×400', 'rect', { b: 0.4, h: 0.4 }]],
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('创建：父目录不存在时不递归建父目录（只允许在已存在目录下建一层）', async () => {
  const root = await makeRoot()
  try {
    assert.throws(
      () => createProjectWorkspace(root, { parent: 'A组', name: '子项目' }),
      /父目录不存在/u,
    )
    assert.equal(await readdir(root).then((items) => items.includes('A组')), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('创建：父目录存在时在它下面建项目', async () => {
  const root = await makeRoot()
  try {
    await mkdir(join(root, 'A组'))
    const created = createProjectWorkspace(root, { parent: 'A组/', name: '子项目' })
    assert.equal(created.id, 'fs:A组/子项目')
    assert.equal(await readdir(join(root, 'A组')).then((items) => items.join(',')), '子项目')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('创建：同名目录已存在 → 400 workspace-project-exists，不覆盖任何文件', async () => {
  const root = await makeRoot()
  try {
    await mkdir(join(root, '已有项目'))
    await writeFile(join(root, '已有项目', 'keep.txt'), '不要动', 'utf8')
    const error = syncRejectionOf(() =>
      createProjectWorkspace(root, { parent: '', name: '已有项目' }),
    )
    assert.equal(error.code, 'workspace-project-exists')
    assert.equal(error.status, 400)
    assert.equal(await readFile(join(root, '已有项目', 'keep.txt'), 'utf8'), '不要动')
    assert.equal(await readdir(join(root, '已有项目')).then((items) => items.join(',')), 'keep.txt')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('创建：非法项目名逐条拒绝（空 / 超长 / 非法字符 / 隐藏 / node_modules）', async () => {
  const root = await makeRoot()
  try {
    for (const [name, pattern] of [
      ['', /不能为空/u],
      ['   ', /不能为空/u],
      ['a'.repeat(81), /最多 80/u],
      ['a/b', /不能包含/u],
      ['a:b', /不能包含/u],
      ['.hidden', /不能以 \. 开头/u],
      ['node_modules', /node_modules/u],
    ] as const) {
      const error = syncRejectionOf(() => createProjectWorkspace(root, { parent: '', name }))
      assert.equal(error.code, 'workspace-project-invalid', `${JSON.stringify(name)} 应判为非法名`)
      assert.match(error.message, pattern)
    }
    assert.deepEqual(await readdir(root), [], '非法名不应在磁盘上留下任何东西')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('创建：父目录不存在 → 400 workspace-project-parent-missing', async () => {
  const root = await makeRoot()
  try {
    const error = syncRejectionOf(() =>
      createProjectWorkspace(root, { parent: '不存在', name: 'p' }),
    )
    assert.equal(error.code, 'workspace-project-parent-missing')
    assert.equal(error.status, 400)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('创建：词法越界（.. / 绝对路径 / 反斜杠）一律拒绝', async () => {
  const root = await makeRoot()
  try {
    for (const parent of ['..', '../x', '/tmp', 'C:\\temp', 'a/../../b', '.hidden']) {
      const error = syncRejectionOf(() => createProjectWorkspace(root, { parent, name: 'p' }))
      assert.equal(error.code, 'workspace-project-outside', `${parent} 应判为越界`)
      assert.equal(error.status, 400)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('创建：父目录是符号链接指向 root 之外 → 拒绝（realpath 防穿越）', async () => {
  const root = await makeRoot()
  const outside = await makeRoot()
  try {
    await symlink(outside, join(root, 'escape'), 'dir')
    const error = syncRejectionOf(() => createProjectWorkspace(root, { parent: 'escape', name: 'p' }))
    assert.equal(error.code, 'workspace-project-outside')
    assert.deepEqual(await readdir(outside), [], 'root 之外不应被写入')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

/* ─────────────────────────────── 发现 ─────────────────────────────── */

test('发现：含 project.json 的目录就是项目；深度 ≤3；跳过隐藏目录 / node_modules / 符号链接', async () => {
  const root = await makeRoot()
  const outside = await makeRoot()
  try {
    await writeProjectMarker(join(root, 'p1'), 'p1')
    await writeProjectMarker(join(root, 'A组', 'p2'), 'p2')
    await writeProjectMarker(join(root, 'A组', 'B组', 'p3'), 'p3')
    // 第 4 层：超出扫描深度。
    await writeProjectMarker(join(root, 'A组', 'B组', 'C组', 'p4'), 'p4')
    await writeProjectMarker(join(root, '.hidden', 'hp'), 'hp')
    await writeProjectMarker(join(root, 'node_modules', 'np'), 'np')
    await writeProjectMarker(join(outside, 'op'), 'op')
    await symlink(join(outside, 'op'), join(root, 'linked-project'), 'dir')

    const found = discoverProjectWorkspaces(root)
    assert.deepEqual(
      found.map((item) => item.id),
      ['fs:A组/B组/p3', 'fs:A组/p2', 'fs:p1'],
      '只收 <=3 层的普通目录项目',
    )
    assert.deepEqual(
      found.map((item) => [item.name, item.description]),
      [
        ['p3', 'A组/B组/p3'],
        ['p2', 'A组/p2'],
        ['p1', 'p1'],
      ],
    )
    assert.equal(PROJECT_SCAN_MAX_DEPTH, 3)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

/* ─────────────────────────────── 打开 ─────────────────────────────── */

test('打开：currentDocument / resolveCurrentDocument 能解析 fs: id，origin=workspace', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '打开测试' })
    const snapshot = currentDocument(undefined, created.id, root)
    assert.equal(snapshot.origin, 'workspace')
    assert.equal(snapshot.document.name, '打开测试')

    const resolved = resolveCurrentDocument(undefined, created.id, {}, undefined, root)
    assert.equal(resolved.origin, 'workspace')
    assert.equal(resolved.info.id, created.id)
    assert.equal(resolved.info.name, '打开测试')
    assert.equal(resolved.info.description, '打开测试')
    assert.equal(resolved.document.guid, snapshot.document.guid)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('打开：/api/state 的响应给 fs: 工作区完整文档 + origin=workspace', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '状态测试' })
    const response = buildStateResponse(created.id, {}, { workspaceRoot: root })
    assert.equal(response.workspace.id, created.id)
    assert.equal(response.origin, 'workspace')
    assert.equal(response.document.name, '状态测试')
    assert.equal(response.projectDocument.name, '状态测试')
    // 完整文档经 JSON 往返仍能被工作台打开（与夹具测试同一口径）。
    const roundTripped = JSON.parse(JSON.stringify(response.projectDocument)) as never
    assert.doesNotThrow(() => loadProjectDocument(roundTripped))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('打开：工作台里已有该项目文档时优先用工作台文档（未保存编辑不被磁盘覆盖）', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '编辑测试' })
    const session = new DocumentSession()
    const edited = readProjectWorkspace(root, created.id).raw as never as {
      readonly guid: string
      readonly name: string
    }
    const editedDocument = { ...edited, name: '未保存的新名字' } as never
    session.recordOpen(undefined, editedDocument as never, created.id)

    const resolved = resolveCurrentDocument(
      { structAnalysis: { document: () => editedDocument as never } },
      created.id,
      {},
      session,
      root,
    )
    assert.equal(resolved.origin, 'workspace')
    assert.equal(resolved.document.name, '未保存的新名字')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('打开：未知 fs: id / 目录缺 project.json → UnknownWorkspaceError（端点 400）', async () => {
  const root = await makeRoot()
  try {
    await mkdir(join(root, '只是一个目录'))
    assert.throws(
      () => currentDocument(undefined, 'fs:只是一个目录', root),
      /没有 project\.json/u,
    )
    assert.throws(
      () => currentDocument(undefined, 'fs:根本不存在', root),
      /磁盘工作区不存在/u,
    )
    assert.throws(
      () => currentDocument(undefined, 'fs:../escape', root),
      /逃出工作区根目录/u,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ─────────────────────────────── 求解 ─────────────────────────────── */

test(
  '求解：/api/solve 能解析 fs: id（workspaceId + origin=workspace）',
  { skip: FEMRS_SKIP },
  async () => {
    const root = await makeRoot()
    try {
      const created = createProjectWorkspace(root, { parent: '', name: '求解测试' })
      const workbench = createTestWorkbench(FEMRS_PATH as string)
      const response = await solveRequest(
        workbench,
        { workspace: created.id },
        { workspaceRoot: root },
      )
      assert.equal(response.workspaceId, created.id)
      assert.equal(response.origin, 'workspace')
      assert.equal(response.document.name, '求解测试')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

/* ─────────────────────────────── 保存 ─────────────────────────────── */

test('保存：原子写回 project.json，内容与 guid 更新正确，临时文件不残留', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '保存测试' })
    const loaded = readProjectWorkspace(root, created.id)
    const document = { ...(loaded.raw as Record<string, unknown>), name: '保存后的名字' }
    const path = saveProjectWorkspace(root, created.id, document as never)
    assert.equal(path, '保存测试/project.json')

    const after = JSON.parse(await readFile(join(root, '保存测试', 'project.json'), 'utf8')) as {
      readonly name: string
      readonly guid: string
    }
    assert.equal(after.name, '保存后的名字')
    assert.equal(after.guid, (loaded.raw as { readonly guid: string }).guid, 'guid 必须保持不变')
    const leftovers = (await readdir(join(root, '保存测试'))).filter((name) =>
      name.includes('.tmp'),
    )
    assert.deepEqual(leftovers, [], '原子写不应留下临时文件')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('保存：带端部释放的文档写回 project.json → 读回 → 派生仍带 releases（v4 可选字段）', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '释放往返' })
    // 文档层唯一的真相是 StructModelStore.snapshot()（保存路径写的就是它）。
    const document = new StructModelStore({
      name: '释放往返',
      frameSections: [{ id: 1, name: '梁 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
      surfaceSections: [],
      materials: [{ id: 2, name: 'C30', kind: 'concrete', E: 3.0e10 }],
      members: [
        {
          id: 1,
          kind: 'frame',
          sectionId: 1,
          materialId: 2,
          points: [
            [0, 0, 0],
            [6, 0, 0],
          ],
          releases: { i: ['ry', 'rz'] },
        },
      ],
    }).snapshot()
    saveProjectWorkspace(root, created.id, document)

    const raw = JSON.parse(
      await readFile(join(root, '释放往返', 'project.json'), 'utf8'),
    ) as {
      readonly formatVersion: number
      readonly members: readonly { readonly releases?: unknown }[]
    }
    assert.equal(raw.formatVersion, 6, 'releases 形状不变，v6 沿用')
    assert.deepEqual(raw.members[0]?.releases, { i: ['ry', 'rz'] }, '写出必须保留 releases')

    // 读回同一通道（loadProjectDocument）→ 严格打开 → 派生：释放不能在中途丢掉。
    const loaded = loadProjectDocument(raw)
    const derived = StructModelStore.from(loaded.document).derive()
    assert.deepEqual(
      derived.model.elements.map((element) => element.releases),
      [{ i: ['ry', 'rz'] }],
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('保存：非磁盘项目（没有活动工作区 / 夹具 id）→ saved:false，不是错误', async () => {
  const root = await makeRoot()
  try {
    const session = new DocumentSession()
    const empty = saveWorkspaceDocument({
      root,
      session,
      workbench: undefined,
    })
    assert.deepEqual(empty, { ok: true, saved: false, reason: 'not-workspace-project' })

    // 夹具文档的归属是 fixture，不写磁盘项目。
    const project = createProjectWorkspace(root, { parent: '', name: '夹具旁路' })
    session.recordOpen(undefined, readProjectWorkspace(root, project.id).raw as never, 'portal-frame')
    const fixtureActive = saveWorkspaceDocument({ root, session, workbench: undefined })
    assert.deepEqual(fixtureActive, { ok: true, saved: false, reason: 'not-workspace-project' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('保存：活动文档是磁盘项目时写回工作台当前文档；没有文档时给可操作 400', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '写回测试' })
    const loaded = readProjectWorkspace(root, created.id)
    const edited = { ...(loaded.raw as Record<string, unknown>), name: '工作台里的版本' }
    const session = new DocumentSession()
    session.recordOpen(undefined, edited as never, created.id)

    const outcome = saveWorkspaceDocument({
      root,
      session,
      workbench: { structAnalysis: { document: () => edited as never } },
    })
    assert.equal(outcome.ok, true)
    assert.equal(outcome.ok && outcome.saved, true)
    const saved = JSON.parse(await readFile(join(root, '写回测试', 'project.json'), 'utf8')) as {
      readonly name: string
    }
    assert.equal(saved.name, '工作台里的版本')

    const noDocument = saveWorkspaceDocument({ root, session, workbench: undefined })
    assert.equal(noDocument.ok, false)
    assert.equal(noDocument.ok === false && noDocument.status, 400)
    assert.match(noDocument.ok === false ? noDocument.message : '', /先打开该项目/u)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ─────────────────────────── id 规则 ─────────────────────────── */

test('id：fs: 前缀解析/生成往返；非法 id 报可操作错误', () => {
  assert.equal(isProjectWorkspaceId('fs:p1'), true)
  assert.equal(isProjectWorkspaceId('portal-frame'), false)
  assert.equal(projectWorkspaceId('A组/p1'), 'fs:A组/p1')
  assert.equal(projectRelativePathOf('fs:A组/p1'), 'A组/p1')
  assert.equal(projectRelativePathOf('portal-frame'), undefined)
  assert.throws(() => projectRelativePathOf('fs:'), /缺少项目路径/u)
  assert.throws(() => projectRelativePathOf('fs:../x'), /逃出工作区根目录/u)
})

test('名称校验函数与创建共用同一规则', () => {
  assert.equal(validateProjectName('  正常名字  '), '正常名字')
  assert.throws(() => validateProjectName(null), /必须是字符串/u)
})
