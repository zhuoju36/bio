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
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  documentV8FromCoordinates,
  FORMAT_VERSION,
  STRUCT_MATERIAL_KINDS,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { normalizeOpenDocument } from './document.ts'
import { kgPerM3ToKnPerM3, materialOf, rectFrameSection } from './struct-v8.ts'
import {
  DocumentSession,
  resolveCurrentDocument,
  resolveWorkspaceDocumentForOpen,
} from './current-document.ts'
import { buildStateResponse } from './state.ts'
import { solveRequest } from './solve.ts'
import {
  FEMRS_PATH,
  FEMRS_SKIP,
  createTestWorkbench,
  portalFrameDocument,
} from './struct-wiring-test-helpers.ts'
import {
  PROJECT_SCAN_MAX_DEPTH,
  PROJECT_V9_BACKUP_NAME,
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
import { DIRECTORY_LINK_TYPE } from './test-platform.ts'

/** 造一个测试根目录；结束时由调用方 rm。 */
async function makeRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'bio-workspace-projects-'))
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

/**
 * 把当前 v10 文档降成一份**真实 v9 形状**的夹具（只用于迁移/备份测试）：
 * 去掉 I part 的上下翼缘区分字段，并把 `formatVersion` 写成 9。
 *
 * 不是产品路径的降级实现：产品不写 v9，这里只是构造"磁盘上遗留的旧文件"。
 */
function asV9Document(document: unknown): Record<string, unknown> {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip)
    if (typeof value !== 'object' || value === null) return value
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'bottomFlangeWidth' || key === 'bottomFlangeThickness') continue
      out[key] = strip(inner)
    }
    return out
  }
  return { ...(strip(document) as Record<string, unknown>), formatVersion: 9 }
}

/** 新建一个项目，并把它的 `project.json` 改写成 v9 原文（返回原文文本）。 */
async function writeV9Project(
  root: string,
  name: string,
): Promise<{
  readonly created: ReturnType<typeof createProjectWorkspace>
  readonly dir: string
  readonly projectFile: string
  readonly text: string
}> {
  const created = createProjectWorkspace(root, { parent: '', name })
  const dir = join(root, name)
  const projectFile = join(dir, 'project.json')
  const current = JSON.parse(await readFile(projectFile, 'utf8')) as unknown
  const text = `${JSON.stringify(asV9Document(current), null, 2)}\n`
  await writeFile(projectFile, text, 'utf8')
  return { created, dir, projectFile, text }
}

/* ─────────────────────────────── 创建 ─────────────────────────────── */

test('创建：默认模板覆盖六类材料与四类截面，模型为空，并带恒活载样式与工况', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '测试项目' })
    assert.equal(created.id, 'fs:测试项目')
    assert.equal(created.name, '测试项目')
    assert.equal(created.path, '测试项目')

    const raw = await readFile(join(root, '测试项目', 'project.json'), 'utf8')
    const document = normalizeOpenDocument(JSON.parse(raw))
    assert.equal(document.formatVersion, FORMAT_VERSION)
    assert.equal(document.name, '测试项目')
    assert.equal(document.units, 'SI')
    assert.match(document.guid, /^[0-9A-Za-z_$]{22}$/u)

    // 空模型：不预置节点 / 构件，用户新建后直接画
    assert.deepEqual(document.members, [])
    assert.deepEqual(document.joints, [])

    // 材料：六类材料各一条（顺序与 STRUCT_MATERIAL_KINDS 一致）
    // 材料是 v8 对象：E 存 kPa（显示按 GPa）、density 存 kN/m³。
    assert.deepEqual(
      document.materials.map((material) => material.kind),
      [...STRUCT_MATERIAL_KINDS],
    )
    assert.deepEqual(
      document.materials.map((material) => [
        material.name,
        material.kind,
        material.elastic.E / 1e6,
        material.elastic.density,
      ]),
      [
        ['C30', 'concrete', 30, kgPerM3ToKnPerM3(2500)],
        ['Q355', 'steel', 206, kgPerM3ToKnPerM3(7850)],
        ['HRB400', 'rebar', 200, kgPerM3ToKnPerM3(7850)],
        ['6061-T6', 'aluminum', 70, kgPerM3ToKnPerM3(2700)],
        ['TC17', 'timber', 10, kgPerM3ToKnPerM3(500)],
        ['其他', 'other', 30, kgPerM3ToKnPerM3(2500)],
      ],
    )

    // 框架截面：v8 = parts 组合（矩形单 part / H 形单 part，材料在 part 里）。
    assert.equal(document.frameSections.length, 2)
    assert.deepEqual(
      document.frameSections.map((section) => [section.name, section.family, section.kind]),
      [
        ['矩形 400×400', 'frame', 'uniform'],
        ['H 400×400×12×20', 'frame', 'uniform'],
      ],
    )
    const rectPart = document.frameSections[0]?.parts[0]
    assert.equal(rectPart?.shape, 'rect')
    assert.equal(rectPart?.width, 0.4)
    assert.equal(rectPart?.height, 0.4)
    assert.equal(rectPart?.materialId, 'mat-1')
    const hPart = document.frameSections[1]?.parts[0]
    assert.equal(hPart?.shape, 'I')
    assert.equal(hPart?.height, 0.4)
    assert.equal(hPart?.flangeWidth, 0.4)
    assert.equal(hPart?.webThickness, 0.012)
    assert.equal(hPart?.flangeThickness, 0.02)
    assert.equal(hPart?.materialId, 'mat-2')

    // 面截面：一种 120 mm 厚（v8 用 parts 单 part + thickness）
    assert.equal(document.surfaceSections.length, 1)
    assert.equal(document.surfaceSections[0]?.thickness, 0.12)

    // 索截面：材料 + 面积，不伪造 I / J。
    assert.equal(document.cableSections.length, 1)
    const cable = document.cableSections[0]
    assert.equal(cable?.name, '索 Φ20')
    assert.equal(cable?.family, 'cable')
    assert.equal(cable?.materialId, 'mat-2')
    assert.ok(Math.abs((cable?.area ?? 0) - Math.PI * 0.01 * 0.01) < 1e-12)

    // 体块截面：只有材料引用。
    assert.equal(document.solidSections.length, 1)
    assert.deepEqual(
      document.solidSections.map((section) => [section.name, section.family, section.materialId]),
      [['体块 C30', 'solid', 'mat-1']],
    )

    // 四族截面共用同名空间：默认 id 不能相撞。
    const sectionIds = [
      ...document.frameSections,
      ...document.surfaceSections,
      ...document.solidSections,
      ...document.cableSections,
    ].map((section) => section.id)
    assert.equal(new Set(sectionIds).size, sectionIds.length)

    // 荷载样式：恒载 / 活载两条基本样式
    assert.deepEqual(
      document.patterns.map((pattern) => [pattern.name, pattern.kind]),
      [
        ['恒载', 'dead'],
        ['活载', 'live'],
      ],
    )

    // 工况：两条 linear-static，各自引用对应样式、系数 1
    assert.equal(document.loadCases.length, 2)
    assert.deepEqual(
      document.loadCases.map((loadCase) => [
        loadCase.name,
        loadCase.type,
        loadCase.loads?.map((load) => [load.pattern, load.factor]),
      ]),
      [
        ['恒载工况', 'linear-static', [['恒载', 1]]],
        ['活载工况', 'linear-static', [['活载', 1]]],
      ],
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
    await symlink(outside, join(root, 'escape'), DIRECTORY_LINK_TYPE)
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
    await symlink(join(outside, 'op'), join(root, 'linked-project'), DIRECTORY_LINK_TYPE)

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

test('打开：resolveCurrentDocument 能解析 fs: id，origin=workspace', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '打开测试' })
    const snapshot = resolveCurrentDocument(undefined, created.id, {}, undefined, root)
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
    const response = buildStateResponse(created.id, { workspaceRoot: root })
    assert.equal(response.workspace.id, created.id)
    assert.equal(response.origin, 'workspace')
    assert.equal(response.document.name, '状态测试')
    assert.equal(response.projectDocument.name, '状态测试')
    // 完整文档（v8）经 JSON 往返仍能被工作台打开。`/api/struct/open` 与
    // `StructModelStore.open` 都接受 v8（这是当前格式）；旧版本门只给旧文件。
    const roundTripped = JSON.parse(JSON.stringify(response.projectDocument)) as never
    assert.equal(
      (roundTripped as { readonly formatVersion?: unknown }).formatVersion,
      FORMAT_VERSION,
    )
    assert.doesNotThrow(() => StructModelStore.open(roundTripped))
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

test('打开：服务端按 workspace 取磁盘项目正文（不派生），非磁盘工作区返回 undefined', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '服务端正文测试' })
    const document = resolveWorkspaceDocumentForOpen(undefined, created.id, undefined, root)
    assert.equal(document?.name, '服务端正文测试')
    assert.equal(resolveWorkspaceDocumentForOpen(undefined, 'portal-frame'), undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('打开：服务端按 workspace 取正文时仍优先工作台里的未保存编辑', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '服务端编辑测试' })
    const session = new DocumentSession()
    const edited = readProjectWorkspace(root, created.id).raw as never as {
      readonly name: string
    }
    const editedDocument = { ...edited, name: '未保存的新名字' } as never
    session.recordOpen(undefined, editedDocument as never, created.id)

    const document = resolveWorkspaceDocumentForOpen(
      { structAnalysis: { document: () => editedDocument as never } },
      created.id,
      session,
      root,
    )
    assert.equal(document?.name, '未保存的新名字')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('打开：未知 fs: id / 目录缺 project.json → UnknownWorkspaceError（端点 400）', async () => {
  const root = await makeRoot()
  try {
    await mkdir(join(root, '只是一个目录'))
    assert.throws(
      () => resolveCurrentDocument(undefined, 'fs:只是一个目录', {}, undefined, root),
      /没有 project\.json/u,
    )
    assert.throws(
      () => resolveCurrentDocument(undefined, 'fs:根本不存在', {}, undefined, root),
      /磁盘工作区不存在/u,
    )
    assert.throws(
      () => resolveCurrentDocument(undefined, 'fs:../escape', {}, undefined, root),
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
      // 新建模板是**空模型**（用户需求 6：不预置构件），空模型没有自由度、
      // 求解器会以 INVALID_MODEL 拒绝。这条用例要钉的是"fs: id 能被
      // /api/solve 解析"，所以往项目里放一份可求解的门式刚架文档再求解。
      saveProjectWorkspace(root, created.id, portalFrameDocument())
      const workbench = createTestWorkbench(FEMRS_PATH as string)
      const response = await solveRequest(
        workbench,
        { workspace: created.id },
        { workspaceRoot: root },
      )
      assert.equal(response.workspaceId, created.id)
      assert.equal(response.origin, 'workspace')
      assert.equal(response.document.name, '门式刚架')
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
    // 保存路径只写 v8：仓库内部就是 v8，落盘形状与它一致。
    const document = documentV8FromCoordinates({
      guid: portalFrameDocument().guid,
      name: '释放往返',
      units: 'SI',
      conventions: portalFrameDocument().conventions,
      specializations: [],
      codes: [],
      nextId: 2,
      frameSections: [rectFrameSection('sec-1', '梁 300×600', 'mat-1', 0.3, 0.6)],
      surfaceSections: [],
      solidSections: [],
      materials: [materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3.0e10 })],
      groups: [],
      patterns: [],
      loadCases: [],
      loadCombinations: [],
      members: [
        {
          id: 1,
          kind: 'frame',
          sectionId: 'sec-1',
          points: [
            [0, 0, 0],
            [6, 0, 0],
          ],
          releases: { i: ['rv', 'rw'] },
        },
      ],
      analysisConfig: {
        discretization: {},
        assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
      },
    }).document
    saveProjectWorkspace(root, created.id, document)

    const raw = JSON.parse(
      await readFile(join(root, '释放往返', 'project.json'), 'utf8'),
    ) as {
      readonly formatVersion: number
      readonly members: readonly { readonly releases?: unknown }[]
    }
    assert.equal(raw.formatVersion, FORMAT_VERSION, '磁盘 project.json 是当前 v10')
    assert.deepEqual(raw.members[0]?.releases, { i: ['rv', 'rw'] }, '写出必须保留 releases')

    // 读回同一通道（normalizeOpenDocument）→ 严格打开 → 派生：释放不能在中途丢掉。
    const readDocument = normalizeOpenDocument(raw)
    const derived = StructModelStore.from(readDocument).derive()
    assert.deepEqual(
      derived.model.elements.map((element) => element.releases),
      [{ i: ['rv', 'rw'] }],
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ───────────────────── v10 版本门与 v9 保存备份（ADR-0099） ───────────────────── */

test('打开：v9 磁盘项目经打开路径迁移为 v10（I part 下翼缘 = 上翼缘）', async () => {
  const root = await makeRoot()
  try {
    const { created, projectFile, text } = await writeV9Project(root, '旧版项目')
    assert.match(text, /"formatVersion": 9/u)

    // 唯一迁移入口：v9 → v10。
    const migrated = normalizeOpenDocument(JSON.parse(text))
    assert.equal(migrated.formatVersion, FORMAT_VERSION)
    const hSection = migrated.frameSections.find(
      (section) => section.name === 'H 400×400×12×20',
    )
    const hPart = hSection?.parts[0]
    assert.ok(hPart?.shape === 'I', '默认模板的 H 截面是 I part')
    assert.equal(hPart.bottomFlangeWidth, hPart.flangeWidth)
    assert.equal(hPart.bottomFlangeThickness, hPart.flangeThickness)

    // /api/state 与 /api/struct/open 服务端取正文的路径都走同一道门。
    const snapshot = resolveCurrentDocument(undefined, created.id, {}, undefined, root)
    assert.equal(snapshot.document.formatVersion, FORMAT_VERSION)
    const opened = resolveWorkspaceDocumentForOpen(undefined, created.id, undefined, root)
    assert.equal(opened?.formatVersion, FORMAT_VERSION)

    // 打开不写盘：v9 源文件在保存前保持原样。
    assert.equal(await readFile(projectFile, 'utf8'), text)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('保存：v9 磁盘项目首次保存生成只读备份（原始字节），磁盘落 v10；再次保存不覆盖备份', async () => {
  const root = await makeRoot()
  try {
    const { created, dir, projectFile, text } = await writeV9Project(root, 'v9 升级')
    const opened = normalizeOpenDocument(JSON.parse(text))
    const session = new DocumentSession()
    const firstDocument = { ...opened, name: '第一次保存' }
    session.recordOpen(undefined, firstDocument, created.id)

    const first = saveWorkspaceDocument({
      root,
      session,
      workbench: { structAnalysis: { document: () => firstDocument } },
    })
    assert.equal(first.ok && first.saved, true)

    const backupFile = join(dir, PROJECT_V9_BACKUP_NAME)
    assert.deepEqual(
      await readFile(backupFile),
      Buffer.from(text, 'utf8'),
      '备份必须是磁盘上原来的 v9 字节，不是内存迁移结果',
    )
    if (process.platform !== 'win32') {
      const backupStat = await stat(backupFile)
      assert.equal(backupStat.mode & 0o222, 0, '备份应设为只读')
    }
    const onDisk = JSON.parse(await readFile(projectFile, 'utf8')) as {
      readonly formatVersion: number
      readonly name: string
    }
    assert.equal(onDisk.formatVersion, FORMAT_VERSION)
    assert.equal(onDisk.name, '第一次保存')

    // 再次保存改内容：备份仍是第一次保存前的那份 v9 原件。
    const secondDocument = { ...opened, name: '第二次保存' }
    const second = saveWorkspaceDocument({
      root,
      session,
      workbench: { structAnalysis: { document: () => secondDocument } },
    })
    assert.equal(second.ok && second.saved, true)
    assert.deepEqual(await readFile(backupFile), Buffer.from(text, 'utf8'))
    assert.equal(
      (JSON.parse(await readFile(projectFile, 'utf8')) as { readonly name: string }).name,
      '第二次保存',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('保存：已存在的 v9 备份不覆盖（保留最早那份原件）', async () => {
  const root = await makeRoot()
  try {
    const { created, dir, projectFile, text } = await writeV9Project(root, '备份保留')
    const backupFile = join(dir, PROJECT_V9_BACKUP_NAME)
    const sentinel = '{"earliest":"v9 backup"}\n'
    await writeFile(backupFile, sentinel, 'utf8')

    const document = normalizeOpenDocument(JSON.parse(text))
    const session = new DocumentSession()
    session.recordOpen(undefined, document, created.id)
    const outcome = saveWorkspaceDocument({
      root,
      session,
      workbench: { structAnalysis: { document: () => document } },
    })
    assert.equal(outcome.ok && outcome.saved, true)
    assert.equal(await readFile(backupFile, 'utf8'), sentinel, '已存在的备份不能被覆盖')
    const onDisk = JSON.parse(await readFile(projectFile, 'utf8')) as {
      readonly formatVersion: number
    }
    assert.equal(onDisk.formatVersion, FORMAT_VERSION)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('保存：v10 磁盘项目不产生 v9 备份', async () => {
  const root = await makeRoot()
  try {
    const created = createProjectWorkspace(root, { parent: '', name: '已是v10' })
    const loaded = readProjectWorkspace(root, created.id)
    assert.equal((loaded.raw as { readonly formatVersion?: unknown }).formatVersion, FORMAT_VERSION)
    saveProjectWorkspace(root, created.id, normalizeOpenDocument(loaded.raw))
    const names = await readdir(join(root, '已是v10'))
    assert.equal(names.includes(PROJECT_V9_BACKUP_NAME), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test(
  '保存：v9 备份写失败时显式报错，不写 v10 且 project.json 保持原样',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async () => {
    const root = await makeRoot()
    const { created, dir, projectFile, text } = await writeV9Project(root, '备份失败')
    const document = normalizeOpenDocument(JSON.parse(text))
    const session = new DocumentSession()
    session.recordOpen(undefined, document, created.id)
    // 目录只读：备份写不进去，保存必须显式失败而不是"假成功"。
    await chmod(dir, 0o555)
    try {
      const outcome = saveWorkspaceDocument({
        root,
        session,
        workbench: { structAnalysis: { document: () => document } },
      })
      assert.equal(outcome.ok, false)
      if (outcome.ok) return
      assert.equal(outcome.status, 500)
      assert.equal(outcome.code, 'workspace-project-save-failed')
      assert.match(outcome.message, /project\.v9\.bak\.json/u)
      assert.match(outcome.message, /未写入 v10/u)
      assert.equal(await readFile(projectFile, 'utf8'), text, '失败时 project.json 必须原样')
      const names = await readdir(dir)
      assert.equal(names.includes(PROJECT_V9_BACKUP_NAME), false, '失败不应留下半份备份')
    } finally {
      await chmod(dir, 0o755)
      await rm(root, { recursive: true, force: true })
    }
  },
)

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
