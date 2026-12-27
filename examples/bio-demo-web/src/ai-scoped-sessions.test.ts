import assert from 'node:assert/strict'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { saveAiImage } from './ai-images.ts'
import { AiScopeError, AiScopedSessionManager } from './ai-scoped-sessions.ts'

/** 1×1 PNG 的最小可识别字节（只用于验证按项目存盘路径）。 */
const PNG_BYTES = (() => {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  bytes[19] = 1
  bytes[23] = 1
  return bytes
})()

interface CleanupRegistrar {
  after(fn: () => Promise<void> | void): void
}

interface Fixture {
  readonly dataDir: string
  readonly root: string
  readonly projects: {
    readonly alpha: string
    readonly beta: string
  }
  readonly manager: AiScopedSessionManager
  readonly dispose: () => Promise<void>
}

async function setup(t: CleanupRegistrar): Promise<Fixture> {
  const dataDir = await mkdtemp(join(tmpdir(), 'bio-ai-scope-data-'))
  const root = await mkdtemp(join(tmpdir(), 'bio-ai-scope-root-'))
  const alpha = join(root, 'alpha')
  const beta = join(root, 'beta')
  await mkdir(alpha)
  await mkdir(beta)
  await writeFile(join(alpha, 'project.json'), '{"name":"alpha"}')
  await writeFile(join(beta, 'project.json'), '{"name":"beta"}')
  const manager = new AiScopedSessionManager({
    dataDir,
    fixtureIds: new Set(['portal-frame']),
    projectAccess: {
      isProjectId: (id) => id === 'proj-a' || id === 'proj-b',
      locate: (id) => {
        if (id === 'proj-a') return { rootPath: root, relPath: 'alpha' }
        if (id === 'proj-b') return { rootPath: root, relPath: 'beta' }
        throw new Error(`未知项目 ${id}`)
      },
    },
    warn: () => {},
  })
  const dispose = async () => {
    await rm(dataDir, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
  t.after(dispose)
  return { dataDir, root, projects: { alpha, beta }, manager, dispose }
}

async function waitForFile(path: string, timeoutMs = 3000): Promise<void> {
  const started = Date.now()
  while (!existsSync(path)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`等待文件落盘超时：${path}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const scopeOf = async (manager: AiScopedSessionManager, projectId: string | null) =>
  manager.resolve(projectId)

test('项目作用域：会话、图片、当前指针都落在项目 .bio；打开未用过的项目不建目录', async (t) => {
  const fixture = await setup(t)
  const { manager, dataDir } = fixture
  const alphaReal = realpathSync(fixture.projects.alpha)
  const scope = await scopeOf(manager, 'proj-a')
  assert.equal(scope.kind, 'project')
  assert.equal(scope.baseDir, join(alphaReal, '.bio'))

  // 只看历史 / 读空项目：不创建 .bio
  assert.equal(await manager.current('proj-a', 'struct'), null)
  assert.equal(await manager.imagesBaseDir('proj-a', { create: false }), null)
  await manager.clearCurrent('proj-a', 'struct')
  assert.equal(existsSync(join(fixture.projects.alpha, '.bio')), false)

  const created = await manager.create('proj-a', 'struct')
  assert.equal(created.profileId, 'struct')
  const current = await manager.current('proj-a', 'struct')
  assert.equal(current?.id, created.id)

  const pointerPath = join(alphaReal, '.bio', 'ai-current', 'struct.json')
  const pointer = JSON.parse(await readFile(pointerPath, 'utf8')) as { sessionId: string }
  assert.equal(pointer.sessionId, created.id)
  const sessionPath = join(alphaReal, '.bio', 'ai-sessions', `${created.id}.json`)
  await waitForFile(sessionPath)
  assert.equal(existsSync(join(dataDir, 'ai-sessions')), false, '新会话不再写旧集中目录')

  const imagesBase = await manager.imagesBaseDir('proj-a', { create: true })
  assert.equal(imagesBase, join(alphaReal, '.bio'))
  if (imagesBase === null) return
  const saved = await saveAiImage({
    dataDir: imagesBase,
    bytes: PNG_BYTES,
    name: 'shot.png',
  })
  assert.equal(saved.ok, true)
  if (saved.ok) {
    assert.equal(existsSync(join(alphaReal, '.bio', 'ai-images', saved.image.id)), true)
  }
  assert.equal(existsSync(join(dataDir, 'ai-images')), false, '新图片不再写旧集中目录')
})

test('项目隔离：不同项目的同名专业各有各的当前会话；profile 之间也分开', async (t) => {
  const fixture = await setup(t)
  const { manager, projects } = fixture
  const aStruct = await manager.create('proj-a', 'struct')
  const bStruct = await manager.create('proj-b', 'struct')
  const aArch = await manager.create('proj-a', 'arch-scheme')

  await waitForFile(join(projects.alpha, '.bio', 'ai-sessions', `${aStruct.id}.json`))
  await waitForFile(join(projects.alpha, '.bio', 'ai-sessions', `${aArch.id}.json`))
  await waitForFile(join(projects.beta, '.bio', 'ai-sessions', `${bStruct.id}.json`))

  assert.equal((await manager.current('proj-a', 'struct'))?.id, aStruct.id)
  assert.equal((await manager.current('proj-b', 'struct'))?.id, bStruct.id)
  assert.equal((await manager.current('proj-a', 'arch-scheme'))?.id, aArch.id)
  const storeA = await manager.store('proj-a')
  const storeB = await manager.store('proj-b')
  assert.equal(storeA.has(aStruct.id), true)
  assert.equal(storeA.has(bStruct.id), false, '项目 A 的存储里不应有项目 B 的会话')
  assert.equal(storeB.has(aStruct.id), false)
})

test('夹具与无工作区：落到 DATA_DIR/ai-scopes；未知项目 id 明确报错', async (t) => {
  const fixture = await setup(t)
  const { manager } = fixture
  const fixtureScope = manager.resolve('portal-frame')
  assert.equal(fixtureScope.kind, 'fixture')
  assert.ok(fixtureScope.baseDir.startsWith(join(fixture.dataDir, 'ai-scopes')))
  const fixtureSession = await manager.create('portal-frame', 'struct')
  await waitForFile(join(fixtureScope.baseDir, 'ai-sessions', `${fixtureSession.id}.json`))
  assert.equal((await manager.current('portal-frame', 'struct'))?.id, fixtureSession.id)

  const unfiledScope = manager.resolve(null)
  assert.equal(unfiledScope.kind, 'unfiled')
  assert.equal(unfiledScope.baseDir, join(fixture.dataDir, 'ai-scopes', 'unfiled'))
  const unfiledSession = await manager.create(undefined, 'struct')
  await waitForFile(
    join(fixture.dataDir, 'ai-scopes', 'unfiled', 'ai-sessions', `${unfiledSession.id}.json`),
  )
  assert.equal((await manager.current(undefined, 'struct'))?.id, unfiledSession.id)

  assert.throws(
    () => manager.resolve('no-such-project'),
    (error: unknown) =>
      error instanceof AiScopeError &&
      error.code === 'ai-project-unknown' &&
      error.status === 400,
  )
})

test('当前指针损坏 / 指向不存在的会话 / 专业不匹配时按无当前会话处理并清理指针', async (t) => {
  const fixture = await setup(t)
  const { manager, projects } = fixture
  const struct = await manager.create('proj-a', 'struct')
  const arch = await manager.create('proj-a', 'arch-scheme')
  await waitForFile(join(projects.alpha, '.bio', 'ai-sessions', `${struct.id}.json`))
  await waitForFile(join(projects.alpha, '.bio', 'ai-sessions', `${arch.id}.json`))
  const pointerPath = join(projects.alpha, '.bio', 'ai-current', 'struct.json')

  await writeFile(pointerPath, JSON.stringify({ version: 1, sessionId: 's-struct-ghost123' }))
  assert.equal(await manager.current('proj-a', 'struct'), null)
  assert.equal(existsSync(pointerPath), false, '指向不存在会话的指针要清理')

  await writeFile(pointerPath, '{不是 JSON')
  assert.equal(await manager.current('proj-a', 'struct'), null)
  assert.equal(existsSync(pointerPath), false, '损坏的指针要清理')

  // 把 arch-scheme 的会话挂到 struct 的指针上：专业不匹配，按不存在处理。
  await writeFile(pointerPath, JSON.stringify({ version: 1, sessionId: arch.id }))
  assert.equal(await manager.current('proj-a', 'struct'), null)
  assert.equal(existsSync(pointerPath), false)
})

test('clearCurrent 只移除当前指针，不删除磁盘上的会话；当前会话消失', async (t) => {
  const fixture = await setup(t)
  const { manager, projects } = fixture
  const created = await manager.create('proj-a', 'struct')
  const sessionPath = join(projects.alpha, '.bio', 'ai-sessions', `${created.id}.json`)
  await waitForFile(sessionPath)
  await manager.clearCurrent('proj-a', 'struct')
  assert.equal(await manager.current('proj-a', 'struct'), null)
  assert.equal(existsSync(join(projects.alpha, '.bio', 'ai-current', 'struct.json')), false)
  assert.equal(existsSync(sessionPath), true)
  assert.equal((await manager.store('proj-a')).has(created.id), true)
})

test('启动清理：移除旧 DATA_DIR/ai-sessions 与 ai-images，不误删新的 ai-scopes', async (t) => {
  const fixture = await setup(t)
  const { manager, dataDir } = fixture
  await mkdir(join(dataDir, 'ai-sessions'), { recursive: true })
  await writeFile(join(dataDir, 'ai-sessions', 's-old-aaaaaaaa.json'), '{}')
  await mkdir(join(dataDir, 'ai-images'), { recursive: true })
  await writeFile(join(dataDir, 'ai-images', 'old.png'), 'old')
  await mkdir(join(dataDir, 'ai-scopes', 'unfiled'), { recursive: true })
  await writeFile(join(dataDir, 'ai-scopes', 'unfiled', 'keep.txt'), 'keep')

  await manager.removeLegacyStorage()
  assert.equal(existsSync(join(dataDir, 'ai-sessions')), false)
  assert.equal(existsSync(join(dataDir, 'ai-images')), false)
  assert.equal(existsSync(join(dataDir, 'ai-scopes', 'unfiled', 'keep.txt')), true)
})

test('项目 .bio 若是逃出项目的符号链接，拒绝写入', async (t) => {
  const fixture = await setup(t)
  const outside = await mkdtemp(join(tmpdir(), 'bio-ai-outside-'))
  t.after(async () => {
    await rm(outside, { recursive: true, force: true })
  })
  try {
    await symlink(outside, join(fixture.projects.alpha, '.bio'), 'dir')
  } catch {
    t.skip('当前平台不允许创建目录符号链接')
    return
  }

  await assert.rejects(
    () => fixture.manager.imagesBaseDir('proj-a', { create: true }),
    (error: unknown) => error instanceof AiScopeError && error.code === 'ai-scope-unsafe',
  )
  assert.equal(existsSync(join(outside, 'ai-images')), false)
})
