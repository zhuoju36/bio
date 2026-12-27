/**
 * AI 项目权限的宿主侧存储（ADR-0084）。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  AI_PERMISSIONS_FILE_NAME,
  AI_PERMISSIONS_FILE_VERSION,
  AiPermissionError,
  AiPermissionStore,
} from './ai-permissions.ts'
import type { AiSessionScope } from './ai-scoped-sessions.ts'

function projectScope(projectId: string, projectDir: string): AiSessionScope {
  return {
    kind: 'project',
    key: `project:${projectId}`,
    baseDir: join(projectDir, '.bio'),
    projectDir,
    projectId,
  }
}

function fixtureScope(projectId: string): AiSessionScope {
  return {
    kind: 'fixture',
    key: `fixture:${projectId}`,
    baseDir: `/tmp/fixture-${projectId}`,
    projectDir: null,
    projectId,
  }
}

function unfiledScope(): AiSessionScope {
  return {
    kind: 'unfiled',
    key: 'unfiled',
    baseDir: '/tmp/unfiled',
    projectDir: null,
    projectId: null,
  }
}

function setup(): {
  readonly dir: string
  readonly filePath: string
  readonly warnings: string[]
  readonly setScope: (id: string, scope: AiSessionScope) => void
  readonly store: () => AiPermissionStore
  readonly dispose: () => void
} {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ai-permission-'))
  const filePath = join(dir, AI_PERMISSIONS_FILE_NAME)
  const scopes = new Map<string, AiSessionScope>()
  const warnings: string[] = []
  const setScope = (id: string, scope: AiSessionScope) => {
    scopes.set(id, scope)
  }
  const store = () =>
    new AiPermissionStore({
      filePath,
      resolveProject: (projectId) => {
        if (projectId === null || projectId === undefined || String(projectId).trim() === '') {
          return unfiledScope()
        }
        const found = scopes.get(String(projectId))
        if (found === undefined) throw new Error(`unknown project: ${String(projectId)}`)
        return found
      },
      warn: (message) => warnings.push(message),
      now: () => new Date('2026-12-27T12:00:00.000Z'),
    })
  return {
    dir,
    filePath,
    warnings,
    setScope,
    store,
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('默认 L1：磁盘项目未设置时为 edit、可设置，夹具与未归档不可设置', (t) => {
  const fixture = setup()
  t.after(fixture.dispose)
  fixture.setScope('proj-a', projectScope('proj-a', '/tmp/proj-a'))
  fixture.setScope('portal-frame', fixtureScope('portal-frame'))

  const store = fixture.store()
  const project = store.get('proj-a')
  assert.equal(project.kind, 'project')
  assert.equal(project.level, 'edit')
  assert.equal(project.canSetLevel, true)
  assert.equal(project.persisted, false)

  const fixtureState = store.get('portal-frame')
  assert.equal(fixtureState.kind, 'fixture')
  assert.equal(fixtureState.level, 'edit')
  assert.equal(fixtureState.canSetLevel, false)
  assert.match(fixtureState.reason ?? '', /演示夹具/)

  const unfiled = store.get(null)
  assert.equal(unfiled.kind, 'unfiled')
  assert.equal(unfiled.projectId, null)
  assert.equal(unfiled.canSetLevel, false)
  assert.match(unfiled.reason ?? '', /磁盘项目/)
})

test('set 持久化：读写 L0/L1/L2，并写入宿主文件而非项目内', (t) => {
  const fixture = setup()
  t.after(fixture.dispose)
  fixture.setScope('proj-a', projectScope('proj-a', '/tmp/proj-a'))
  fixture.setScope('proj-b', projectScope('proj-b', '/tmp/proj-b'))
  const store = fixture.store()

  assert.equal(store.set('proj-a', 'read').level, 'read')
  assert.equal(store.set('proj-b', 'project').level, 'project')
  const state = store.set('proj-a', 'project')
  assert.equal(state.level, 'project')
  assert.equal(state.persisted, true)

  const raw = JSON.parse(readFileSync(fixture.filePath, 'utf8'))
  assert.equal(raw.version, AI_PERMISSIONS_FILE_VERSION)
  assert.equal(raw.entries['proj-a'].level, 'project')
  assert.equal(raw.entries['proj-a'].projectDir, '/tmp/proj-a')
  assert.equal(raw.entries['proj-b'].level, 'project')
  assert.equal(raw.entries['proj-b'].projectDir, '/tmp/proj-b')
})

test('重新加载：新实例读取持久化记录；夹具/未归档不能设置', (t) => {
  const fixture = setup()
  t.after(fixture.dispose)
  fixture.setScope('proj-a', projectScope('proj-a', '/tmp/proj-a'))
  fixture.setScope('portal-frame', fixtureScope('portal-frame'))
  const first = fixture.store()
  first.set('proj-a', 'project')

  const second = fixture.store()
  assert.equal(second.get('proj-a').level, 'project')
  assert.equal(second.get('proj-a').persisted, true)

  assert.throws(
    () => second.set('portal-frame', 'project'),
    (error: unknown) =>
      error instanceof AiPermissionError && error.code === 'ai-permission-project-only',
  )
  assert.throws(
    () => second.set(null, 'project'),
    (error: unknown) =>
      error instanceof AiPermissionError && error.code === 'ai-permission-project-only',
  )
})

test('路径变化失效：同一 projectId 的 canonical 目录变化后回落默认 L1', (t) => {
  const fixture = setup()
  t.after(fixture.dispose)
  fixture.setScope('proj-a', projectScope('proj-a', '/tmp/original'))
  const store = fixture.store()
  assert.equal(store.set('proj-a', 'project').level, 'project')

  fixture.setScope('proj-a', projectScope('proj-a', '/tmp/moved'))
  const moved = store.get('proj-a')
  assert.equal(moved.level, 'edit')
  assert.equal(moved.persisted, false)

  // 新实例同样不会把旧路径授权套到移动后的项目。
  const reloaded = fixture.store().get('proj-a')
  assert.equal(reloaded.level, 'edit')
})

test('非法级别 / 损坏文件 / 未知版本：拒绝或回退默认 L1，不崩溃', (t) => {
  const fixture = setup()
  t.after(fixture.dispose)
  fixture.setScope('proj-a', projectScope('proj-a', '/tmp/proj-a'))
  const store = fixture.store()
  assert.throws(
    () => store.set('proj-a', 'project2'),
    (error: unknown) =>
      error instanceof AiPermissionError && error.code === 'ai-permission-level-invalid',
  )

  writeFileSync(fixture.filePath, '{bad json', 'utf8')
  const corrupt = fixture.store()
  assert.equal(corrupt.get('proj-a').level, 'edit')
  assert.ok(fixture.warnings.some((message) => /读取/.test(message)))

  writeFileSync(
    fixture.filePath,
    JSON.stringify({ version: 999, entries: { 'proj-a': { level: 'project', projectDir: '/tmp/proj-a', updatedAt: 'x' } } }),
  )
  const wrongVersion = fixture.store()
  assert.equal(wrongVersion.get('proj-a').level, 'edit')
  assert.ok(fixture.warnings.some((message) => /版本不受支持/.test(message)))
})
