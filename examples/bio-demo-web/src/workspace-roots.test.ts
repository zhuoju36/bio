/**
 * 工作区根注册表 + `<根 id>:<相对路径>` 命名空间的契约测试。
 *
 * 用 `mkdtemp` 造真实目录树：根校验依赖 `realpath` / 权限 / 目录创建，纯字符串
 * 断言测不出"把文件当根""主目录本身""符号链接逃逸"这些决策点。
 *
 * 覆盖四组：
 *  1. 初始化：env 优先播种 / `~/bio-projects` 兜底 / 目录创建失败不崩 /
 *     已有配置不被环境变量覆盖 / 损坏配置备份后用默认根；
 *  2. 增删改：路径与 id 校验、重复 canonical 路径、嵌套允许、default 根保护、
 *     移除只取消挂载（文件仍在）、配置原子写（无 .tmp 残留）；
 *  3. id 解析：新 `<根 id>:<rel>`、旧 `fs:<rel>` → default 根、未知根可操作错误；
 *  4. 跨根：发现去重 + warning、计数、创建/打开/保存、文件浏览越界。
 */

import assert from 'node:assert/strict'
import { existsSync, realpathSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'


import { DocumentSession } from './current-document.ts'
import { buildStateResponse } from './state.ts'
import { saveWorkspaceDocument } from './workspace-save.ts'
import { WorkspaceFilesError, listWorkspaceDirectory } from './workspace-files.ts'
import {
  DEFAULT_ROOT_ID,
  WorkspaceRootError,
  WorkspaceRootsRegistry,
  createWorkspaceProjectResolver,
  discoverWorkspaceProjectIndex,
  isWorkspaceProjectId,
  isWorkspaceRootId,
  locateWorkspaceProject,
  openWorkspaceRoots,
  resolveRequestedRoot,
  splitWorkspaceProjectId,
  workspaceIdForLocalFilePath,
  workspaceProjectIdOf,
} from './workspace-roots.ts'
import {
  WorkspaceProjectError,
  createProjectWorkspace,
} from './workspace-projects.ts'
import { DIRECTORY_LINK_TYPE } from './test-platform.ts'

/** 一套临时目录：实例数据目录 / 默认根 / 第二个根 / 假主目录。 */
interface Fixture {
  readonly base: string
  readonly data: string
  readonly seed: string
  readonly second: string
  readonly home: string
}

async function makeFixture(): Promise<Fixture> {
  const base = await mkdtemp(join(tmpdir(), 'bio-workspace-roots-'))
  const data = join(base, 'data')
  const home = join(base, 'home')
  await mkdir(data, { recursive: true })
  await mkdir(home, { recursive: true })
  return { base, data, seed: join(base, 'default-root'), second: join(base, 'second'), home }
}

/**
 * 期望值的 canonical 形式：实现登记的是 `realpath` 之后的路径，所以期望值也要
 * 走同一个 `realpathSync` 再比较。`TMPDIR` 本身可能是符号链接（macOS 的
 * `/var` → `/private/var`），此时 `mkdtemp` 的原样路径与实现返回的 canonical
 * 路径必然不同——这不是放宽断言，只是让两边比较同一种路径表示。
 */
function canonical(path: string): string {
  return realpathSync(path)
}

function open(fixture: Fixture, seedPath?: string): WorkspaceRootsRegistry {
  return openWorkspaceRoots({
    dataDir: fixture.data,
    homeDir: fixture.home,
    ...(seedPath === undefined ? {} : { seedPath }),
  })
}

async function cleanup(fixture: Fixture): Promise<void> {
  await rm(fixture.base, { recursive: true, force: true })
}

/** 断言抛出指定错误类并返回它。 */
function rejectionOf<T extends Error>(fn: () => unknown, type: new (...args: never[]) => T): T {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof type, `应抛 ${type.name}，实际：${String(error)}`)
    return error
  }
  assert.fail('应抛异常，但没有抛')
}

function configFile(fixture: Fixture): string {
  return join(fixture.data, 'workspace-roots.json')
}

async function readConfig(fixture: Fixture): Promise<{ version: number; roots: unknown[] }> {
  return JSON.parse(await readFile(configFile(fixture), 'utf8')) as {
    version: number
    roots: unknown[]
  }
}

/* ───────────────────────────── 初始化 ───────────────────────────── */

test('初始化：无配置文件用 seedPath 播种 default 根，目录自动创建，配置带版本号', async () => {
  const fixture = await makeFixture()
  try {
    const registry = open(fixture, fixture.seed)
    const roots = registry.roots()
    assert.equal(roots.length, 1)
    assert.deepEqual(roots[0], { id: DEFAULT_ROOT_ID, name: '项目', path: canonical(fixture.seed) })
    assert.equal(existsSync(fixture.seed), true, '默认根目录应被 mkdir -p 创建')

    const config = await readConfig(fixture)
    assert.equal(config.version, 1)
    assert.deepEqual(config.roots, [
      { id: 'default', name: '项目', path: canonical(fixture.seed) },
    ])

    const snapshot = registry.snapshot()
    assert.equal(snapshot.defaultRootId, DEFAULT_ROOT_ID)
    assert.equal(snapshot.roots[0]?.exists, true)
    assert.equal(snapshot.roots[0]?.writable, true)
    assert.equal(snapshot.roots[0]?.isDefault, true)
    assert.equal(snapshot.roots[0]?.projectCount, 0)
    assert.equal(snapshot.configPath, configFile(fixture))
  } finally {
    await cleanup(fixture)
  }
})

test('workspaceIdForLocalFilePath：文件在磁盘项目目录内才合并 workspaceId', async () => {
  const base = await mkdtemp(join(tmpdir(), 'bio-workspace-file-id-'))
  try {
    const rootPath = join(base, 'root')
    const projectDir = join(rootPath, 'proj')
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, 'project.json'), '{}\n', 'utf8')
    const looseFile = join(rootPath, 'loose.json')
    await writeFile(looseFile, '{}\n', 'utf8')
    const roots = [{ id: 'a', name: 'A', path: rootPath }]

    assert.equal(
      workspaceIdForLocalFilePath(roots, join(projectDir, 'project.json')),
      'a:proj',
    )
    assert.equal(
      workspaceIdForLocalFilePath(roots, join(projectDir, 'data.json')),
      'a:proj',
    )
    // 根目录本身不是项目（与 discoverProjectWorkspaces 一致）。
    assert.equal(workspaceIdForLocalFilePath(roots, looseFile), undefined)
    // 不在根内的文件不归属任何工作区。
    assert.equal(
      workspaceIdForLocalFilePath(roots, join(base, 'outside', 'project.json')),
      undefined,
    )
    // 没有 project.json 的子目录不是项目。
    const plainDir = join(rootPath, 'plain')
    await mkdir(plainDir)
    await writeFile(join(plainDir, 'data.json'), '{}\n', 'utf8')
    assert.equal(
      workspaceIdForLocalFilePath(roots, join(plainDir, 'data.json')),
      undefined,
    )
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('初始化：没有 seedPath 时默认 ~/bio-projects（homeDir 注入）', async () => {
  const fixture = await makeFixture()
  try {
    const registry = open(fixture)
    const expected = canonical(join(fixture.home, 'bio-projects'))
    assert.equal(registry.defaultRoot()?.path, expected)
    assert.equal(existsSync(expected), true)
  } finally {
    await cleanup(fixture)
  }
})

test('初始化：默认根目录创建失败不崩，根仍登记并返回可读 warning / exists:false', async () => {
  const fixture = await makeFixture()
  try {
    // 用一个普通文件当"父目录"：mkdir -p 会失败 ENOTDIR。
    const blocker = join(fixture.base, 'blocker')
    await writeFile(blocker, 'not a directory', 'utf8')
    const seed = join(blocker, 'nested-root')

    const registry = open(fixture, seed)
    assert.equal(registry.roots().length, 1)
    assert.equal(registry.defaultRoot()?.path, seed)
    assert.ok(
      registry.warnings().some((warning) => warning.includes('默认根目录创建失败')),
      `warnings 应包含创建失败原因，实际：${registry.warnings().join(' | ')}`,
    )
    const status = registry.snapshot().roots[0]
    assert.equal(status?.exists, false)
    assert.equal(status?.writable, false)
    assert.match(status?.error ?? '', /不存在或无法访问/u)
  } finally {
    await cleanup(fixture)
  }
})

test('初始化：已有配置后 BIO_WORKSPACE_DIR（seedPath）不再覆盖用户配置', async () => {
  const fixture = await makeFixture()
  try {
    const first = open(fixture, fixture.seed)
    await mkdir(fixture.second, { recursive: true })
    first.add({ id: 'second', name: '第二根', path: fixture.second })
    first.update({ id: 'default', name: '我的项目' })

    // 换一个 seedPath 重开：配置文件已存在 → env 不生效。
    const otherSeed = join(fixture.base, 'other-seed')
    const reopened = open(fixture, otherSeed)
    assert.deepEqual(
      reopened.roots().map((root) => [root.id, root.name, root.path]),
      [
        ['default', '我的项目', canonical(fixture.seed)],
        ['second', '第二根', canonical(fixture.second)],
      ],
    )
    assert.equal(existsSync(otherSeed), false, '已有配置时不应创建新的播种目录')
  } finally {
    await cleanup(fixture)
  }
})

test('初始化：配置文件损坏 → 备份原文件 + 默认根可用 + warning', async () => {
  const fixture = await makeFixture()
  try {
    await writeFile(configFile(fixture), '{ 这不是 JSON', 'utf8')
    const registry = open(fixture, fixture.seed)

    assert.equal(registry.defaultRoot()?.path, canonical(fixture.seed))
    assert.ok(
      registry.warnings().some((warning) => warning.includes('备份')),
      `warnings 应说明已备份，实际：${registry.warnings().join(' | ')}`,
    )
    const entries = await readdir(fixture.data)
    assert.ok(
      entries.some((name) => name.startsWith('workspace-roots.json.bad-')),
      `应有 .bad- 备份，实际：${entries.join(', ')}`,
    )
  } finally {
    await cleanup(fixture)
  }
})

test('初始化：配置里一个有效根都没有（手改坏）→ 补默认根 + warning', async () => {
  const fixture = await makeFixture()
  try {
    await writeFile(
      configFile(fixture),
      JSON.stringify({ version: 1, roots: [{ id: 'BAD ID', name: '', path: 'relative' }] }),
      'utf8',
    )
    const registry = open(fixture, fixture.seed)
    assert.deepEqual(registry.roots().map((root) => root.id), ['default'])
    assert.ok(registry.warnings().some((warning) => warning.includes('没有有效的根')))
  } finally {
    await cleanup(fixture)
  }
})

/* ───────────────────────────── 增删改 ───────────────────────────── */

test('添加：绝对路径 + canonical；相对路径 / 不存在 / 文件 / 主目录 / 文件系统根都被拒绝', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.second, { recursive: true })
    const registry = open(fixture, fixture.seed)

    const added = registry.add({ id: 'second', name: '第二根', path: fixture.second })
    assert.deepEqual(added, { id: 'second', name: '第二根', path: canonical(fixture.second) })
    assert.equal(registry.get('second')?.path, canonical(fixture.second))

    const relative = rejectionOf(() => registry.add({ name: 'x', path: 'relative/dir' }), WorkspaceRootError)
    assert.match(relative.message, /绝对路径/u)

    const missing = rejectionOf(
      () => registry.add({ name: 'x', path: join(fixture.base, 'nope') }),
      WorkspaceRootError,
    )
    assert.equal(missing.code, 'workspace-root-not-found')

    const filePath = join(fixture.base, 'a-file')
    await writeFile(filePath, 'x', 'utf8')
    assert.match(
      rejectionOf(() => registry.add({ name: 'x', path: filePath }), WorkspaceRootError).message,
      /必须是文件夹/u,
    )

    assert.match(
      rejectionOf(() => registry.add({ name: 'x', path: fixture.home }), WorkspaceRootError).message,
      /用户主目录/u,
    )
    assert.match(
      rejectionOf(() => registry.add({ name: 'x', path: '/' }), WorkspaceRootError).message,
      /文件系统根目录/u,
    )
  } finally {
    await cleanup(fixture)
  }
})

test('添加：重复 canonical 路径 409（含符号链接别名），重复 id / 非法 id 400', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.second, { recursive: true })
    const alias = join(fixture.base, 'second-alias')
    await symlink(fixture.second, alias, DIRECTORY_LINK_TYPE)
    const registry = open(fixture, fixture.seed)
    registry.add({ id: 'second', name: '第二根', path: fixture.second })

    const duplicatePath = rejectionOf(
      () => registry.add({ id: 'third', name: '第三根', path: alias }),
      WorkspaceRootError,
    )
    assert.equal(duplicatePath.code, 'workspace-root-duplicate')
    assert.equal(duplicatePath.status, 409)

    assert.match(
      rejectionOf(() => registry.add({ id: 'second', name: 'x', path: fixture.base }), WorkspaceRootError)
        .message,
      /id 已被占用/u,
    )
    assert.match(
      rejectionOf(() => registry.add({ id: 'Bad_ID', name: 'x', path: fixture.base }), WorkspaceRootError)
        .message,
      /根 id 不合法/u,
    )
    assert.match(
      rejectionOf(() => registry.add({ id: 'fs', name: 'x', path: fixture.base }), WorkspaceRootError)
        .message,
      /根 id 不合法/u,
    )
    assert.match(
      rejectionOf(() => registry.add({ name: '', path: fixture.base }), WorkspaceRootError).message,
      /名称不能为空/u,
    )
  } finally {
    await cleanup(fixture)
  }
})

test('添加：自动 id——ASCII 名 slug；中文名退回 root-<n>；同名 slug 冲突可显式指定', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.second, { recursive: true })
    const registry = open(fixture, fixture.seed)

    assert.equal(registry.add({ name: 'Work Space', path: fixture.second }).id, 'work-space')

    const third = join(fixture.base, 'third')
    await mkdir(third)
    assert.equal(registry.add({ name: '工作区二', path: third }).id, 'root-2')

    const fourth = join(fixture.base, 'fourth')
    await mkdir(fourth)
    const explicit = registry.add({ id: 'custom-4', name: '自定义', path: fourth })
    assert.equal(explicit.id, 'custom-4')
  } finally {
    await cleanup(fixture)
  }
})

test('嵌套根：允许登记，快照给 warning（不阻止）', async () => {
  const fixture = await makeFixture()
  try {
    const nested = join(fixture.seed, 'sub')
    await mkdir(nested, { recursive: true })
    const registry = open(fixture, fixture.seed)
    registry.add({ id: 'nested', name: '子根', path: nested })

    const snapshot = registry.snapshot()
    assert.deepEqual(snapshot.roots.map((root) => root.id), ['default', 'nested'])
    assert.ok(
      snapshot.warnings.some((warning) => warning.includes('嵌套')),
      `应有嵌套 warning，实际：${snapshot.warnings.join(' | ')}`,
    )
  } finally {
    await cleanup(fixture)
  }
})

test('修改：改名 / 改路径持久化；未知 id 404；没有字段 400；路径重复 409', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.second, { recursive: true })
    const registry = open(fixture, fixture.seed)
    registry.add({ id: 'second', name: '第二根', path: fixture.second })

    const renamed = registry.update({ id: 'second', name: '资料盘' })
    assert.equal(renamed.name, '资料盘')

    const moved = join(fixture.base, 'moved')
    await mkdir(moved)
    const updated = registry.update({ id: 'second', path: moved })
    assert.equal(updated.path, canonical(moved))
    assert.equal(updated.name, '资料盘')

    // 重新打开：改动已写盘。
    const reopened = open(fixture)
    assert.equal(reopened.get('second')?.name, '资料盘')
    assert.equal(reopened.get('second')?.path, canonical(moved))

    assert.equal(
      rejectionOf(() => registry.update({ id: 'nope', name: 'x' }), WorkspaceRootError).status,
      404,
    )
    assert.equal(
      rejectionOf(() => registry.update({ id: 'second' }), WorkspaceRootError).status,
      400,
    )
    assert.equal(
      rejectionOf(
        () => registry.update({ id: 'second', path: fixture.seed }),
        WorkspaceRootError,
      ).code,
      'workspace-root-duplicate',
    )
  } finally {
    await cleanup(fixture)
  }
})

test('移除：default 根受保护（旧 fs: id 的锚点）；其它根移除后文件仍在、列表不再含它', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.second, { recursive: true })
    const registry = open(fixture, fixture.seed)
    registry.add({ id: 'second', name: '第二根', path: fixture.second })
    const created = createProjectWorkspace(fixture.second, { parent: '', name: '资料项目' })

    const protectedError = rejectionOf(() => registry.remove('default'), WorkspaceRootError)
    assert.equal(protectedError.code, 'workspace-root-default-protected')
    assert.match(protectedError.message, /不能移除/u)
    assert.match(protectedError.message, /不会删除文件/u)

    registry.remove('second')
    assert.deepEqual(registry.roots().map((root) => root.id), ['default'])
    assert.equal(created.path, '资料项目')
    assert.equal(
      existsSync(join(fixture.second, '资料项目', 'project.json')),
      true,
      '移除根绝不能删除项目文件',
    )

    // 重开确认持久化：第二根真的不在了。
    const reopened = open(fixture)
    assert.deepEqual(reopened.roots().map((root) => root.id), ['default'])
  } finally {
    await cleanup(fixture)
  }
})

test('持久化：原子写、目录里没有 .tmp 残留、JSON 可解析且版本正确', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.second, { recursive: true })
    const registry = open(fixture, fixture.seed)
    registry.add({ id: 'second', name: '第二根', path: fixture.second })
    registry.update({ id: 'second', name: '改名' })

    const entries = await readdir(fixture.data)
    assert.deepEqual(entries, ['workspace-roots.json'])
    const config = await readConfig(fixture)
    assert.equal(config.version, 1)
    assert.equal(config.roots.length, 2)
  } finally {
    await cleanup(fixture)
  }
})

/* ───────────────────────────── id 解析 ───────────────────────────── */

test('id：新 <根 id>:<相对路径> 与旧 fs:<相对路径> 都解析到正确的根', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.second, { recursive: true })
    const registry = open(fixture, fixture.seed)
    registry.add({ id: 'work', name: '工作盘', path: fixture.second })
    const resolver = createWorkspaceProjectResolver(registry)

    assert.deepEqual(locateWorkspaceProject(registry, 'work:子目录/项目'), {
      rootId: 'work',
      rootPath: canonical(fixture.second),
      relPath: '子目录/项目',
    })
    assert.deepEqual(locateWorkspaceProject(registry, 'fs:旧项目'), {
      rootId: 'default',
      rootPath: canonical(fixture.seed),
      relPath: '旧项目',
    })
    assert.deepEqual(locateWorkspaceProject(registry, 'default:项目'), {
      rootId: 'default',
      rootPath: canonical(fixture.seed),
      relPath: '项目',
    })

    assert.equal(resolver.isProjectId('work:x'), true)
    assert.equal(resolver.isProjectId('fs:x'), true)
    assert.equal(resolver.isProjectId('plate'), false)
    assert.equal(isWorkspaceProjectId('plate'), false)
    assert.equal(isWorkspaceProjectId('default:x'), true)
    assert.equal(isWorkspaceProjectId('fs:x'), true)
    assert.deepEqual(splitWorkspaceProjectId('work:a/b'), { rootId: 'work', relPath: 'a/b' })
    assert.equal(splitWorkspaceProjectId('fs:a'), undefined)
    assert.equal(workspaceProjectIdOf('work', 'a/b'), 'work:a/b')
  } finally {
    await cleanup(fixture)
  }
})

test('id：未知根 / 非法 id 给可操作错误（列出可用根）', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.second, { recursive: true })
    const registry = open(fixture, fixture.seed)
    registry.add({ id: 'work', name: '工作盘', path: fixture.second })

    const unknown = rejectionOf(() => locateWorkspaceProject(registry, 'nope:x'), WorkspaceRootError)
    assert.equal(unknown.code, 'workspace-root-unknown')
    assert.match(unknown.message, /未知的工作区根目录/u)
    assert.match(unknown.message, /default（项目）/u)
    assert.match(unknown.message, /work（工作盘）/u)

    assert.match(
      rejectionOf(() => locateWorkspaceProject(registry, 'default:'), WorkspaceProjectError).message,
      /缺少项目路径|不能为空/u,
    )
    assert.match(
      rejectionOf(() => locateWorkspaceProject(registry, 'default:../x'), WorkspaceProjectError).message,
      /逃出工作区根目录/u,
    )
    assert.match(
      rejectionOf(() => locateWorkspaceProject(registry, 'Bad: x'), WorkspaceProjectError).message,
      /根前缀不合法/u,
    )
    assert.match(
      rejectionOf(() => locateWorkspaceProject(registry, 'plate'), WorkspaceProjectError).message,
      /不是磁盘工作区 id/u,
    )
  } finally {
    await cleanup(fixture)
  }
})

test('id：没有 default 根时旧 fs: id 给可操作错误；请求根缺省回 default', async () => {
  const fixture = await makeFixture()
  try {
    // 手写一个没有 default 的配置（default 不能通过 API 移除，但配置文件可能被手改）。
    await mkdir(fixture.second, { recursive: true })
    await writeFile(
      configFile(fixture),
      JSON.stringify({
        version: 1,
        roots: [{ id: 'work', name: '工作盘', path: fixture.second }],
      }),
      'utf8',
    )
    const registry = open(fixture)

    const error = rejectionOf(() => locateWorkspaceProject(registry, 'fs:旧项目'), WorkspaceRootError)
    assert.match(error.message, /需要 default 根目录/u)

    assert.equal(resolveRequestedRoot(registry, 'work').id, 'work')
    assert.match(
      rejectionOf(() => resolveRequestedRoot(registry, ''), WorkspaceRootError).message,
      /没有 default 工作区根/u,
    )
    assert.match(
      rejectionOf(() => resolveRequestedRoot(registry, 'nope'), WorkspaceRootError).message,
      /未知的工作区根目录/u,
    )
  } finally {
    await cleanup(fixture)
  }
})

test('id：根 id 校验函数（大小写 / 保留字 / 长度）', () => {
  assert.equal(isWorkspaceRootId('default'), true)
  assert.equal(isWorkspaceRootId('work-2'), true)
  assert.equal(isWorkspaceRootId('2work'), false)
  assert.equal(isWorkspaceRootId('Work'), false)
  assert.equal(isWorkspaceRootId('fs'), false)
  assert.equal(isWorkspaceRootId('a'.repeat(33)), false)
  assert.equal(isWorkspaceRootId(''), false)
  assert.equal(isWorkspaceRootId(42), false)
})

/* ───────────────────────────── 跨根 ───────────────────────────── */

test('跨根发现：项目 id 带根前缀、按 canonical 路径去重、嵌套根给 warning、计数按根', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.seed, { recursive: true })
    await mkdir(fixture.second, { recursive: true })
    createProjectWorkspace(fixture.seed, { parent: '', name: '默认项目' })
    await mkdir(join(fixture.seed, '子目录'))
    createProjectWorkspace(fixture.seed, { parent: '子目录', name: '子项目' })
    createProjectWorkspace(fixture.second, { parent: '', name: '第二根项目' })

    const registry = open(fixture, fixture.seed)
    registry.add({ id: 'work', name: '工作盘', path: fixture.second })

    const index = discoverWorkspaceProjectIndex(registry.roots())
    assert.deepEqual(
      index.projects.map((project) => project.id),
      ['default:子目录/子项目', 'default:默认项目', 'work:第二根项目'],
    )
    assert.equal(index.counts.get('default'), 2)
    assert.equal(index.counts.get('work'), 1)
    assert.equal(index.warnings.length, 0)

    // 嵌套根：same 项目在两条扫描路径下可见 → 只出现一次 + warning。
    registry.add({ id: 'nested', name: '子目录根', path: join(fixture.seed, '子目录') })
    const nested = discoverWorkspaceProjectIndex(registry.roots())
    assert.deepEqual(
      nested.projects.map((project) => project.id),
      ['default:子目录/子项目', 'default:默认项目', 'work:第二根项目'],
      '嵌套根下重复的项目只能出现一次',
    )
    assert.equal(nested.counts.get('nested'), 1)
    assert.ok(
      nested.warnings.some((warning) => warning.includes('只显示一次')),
      `应有去重 warning，实际：${nested.warnings.join(' | ')}`,
    )

    const snapshot = registry.snapshot()
    assert.equal(snapshot.roots.find((root) => root.id === 'work')?.projectCount, 1)
  } finally {
    await cleanup(fixture)
  }
})

test('跨根创建 / 打开 / 保存：id 带根前缀，写回只影响所在根的项目', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(fixture.seed, { recursive: true })
    await mkdir(fixture.second, { recursive: true })
    const registry = open(fixture, fixture.seed)
    registry.add({ id: 'work', name: '工作盘', path: fixture.second })
    const resolver = createWorkspaceProjectResolver(registry)

    const root = resolveRequestedRoot(registry, 'work')
    const created = createProjectWorkspace(root.path, { parent: '', name: '跨根项目' })
    const id = workspaceProjectIdOf(root.id, created.path)
    assert.equal(id, 'work:跨根项目')

    const loaded = resolver.read(id)
    assert.equal(loaded.info.id, 'work:跨根项目')
    assert.equal(loaded.info.name, '跨根项目')

    // 旧 fs: 读同一个 default 根项目：info.id 被规范成新命名空间。
    createProjectWorkspace(fixture.seed, { parent: '', name: '默认项目' })
    assert.equal(resolver.read('fs:默认项目').info.id, 'default:默认项目')

    // `/api/state` 同一条解析路径。
    const state = buildStateResponse('work:跨根项目', {
      workspaceRoot: resolver,
      session: new DocumentSession(),
    })
    assert.equal(state.workspace.id, 'work:跨根项目')
    assert.equal(state.origin, 'workspace')
    assert.equal(state.document.name, '跨根项目')

    // 保存写回 work 根；default 根下同名文件不受影响。
    const session = new DocumentSession()
    // 保存路径只写 v7：直接记录工作台当前文档（v7）。
    const saveDocument = state.projectDocument
    session.recordOpen(undefined, saveDocument, 'work:跨根项目')
    const outcome = saveWorkspaceDocument({
      root: resolver,
      session,
      workbench: { structAnalysis: { document: () => saveDocument } },
    })
    assert.ok(outcome.ok)
    assert.equal(outcome.saved, true)
    if (outcome.saved) assert.equal(outcome.path, '跨根项目/project.json')

    const written = JSON.parse(
      await readFile(join(fixture.second, '跨根项目', 'project.json'), 'utf8'),
    ) as { guid: string }
    assert.equal(written.guid, state.projectDocument.guid)
    assert.equal(existsSync(join(fixture.seed, '跨根项目')), false)

    // 未知根：state 给可操作 400 原因。
    assert.throws(
      () =>
        buildStateResponse('nope:项目', {
          workspaceRoot: resolver,
          session: new DocumentSession(),
        }),
      /未知的工作区根目录/u,
    )
  } finally {
    await cleanup(fixture)
  }
})

test('文件浏览：按根列举；`..` 与指向根外的符号链接都被拒绝', async () => {
  const fixture = await makeFixture()
  try {
    await mkdir(join(fixture.seed, 'default-proj'), { recursive: true })
    await writeFile(join(fixture.seed, 'default-proj', 'project.json'), '{}', 'utf8')
    await mkdir(join(fixture.second, 'work-proj'), { recursive: true })
    await symlink(fixture.seed, join(fixture.second, 'escape-link'), DIRECTORY_LINK_TYPE)

    const listing = await listWorkspaceDirectory({ root: fixture.second, path: '' })
    assert.equal(listing.root, fixture.second)
    assert.ok(listing.entries.some((entry) => entry.name === 'work-proj'))
    assert.ok(!listing.entries.some((entry) => entry.name === 'default-proj'))

    await assert.rejects(
      () => listWorkspaceDirectory({ root: fixture.second, path: '../default-root/default-proj' }),
      (error: unknown) =>
        error instanceof WorkspaceFilesError && error.code === 'workspace-path-outside',
    )
    await assert.rejects(
      () => listWorkspaceDirectory({ root: fixture.second, path: 'escape-link/default-proj' }),
      (error: unknown) =>
        error instanceof WorkspaceFilesError && error.code === 'workspace-path-outside',
    )
  } finally {
    await cleanup(fixture)
  }
})
