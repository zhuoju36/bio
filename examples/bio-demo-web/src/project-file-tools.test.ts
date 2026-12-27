/**
 * L2 项目文件工具（ADR-0084）：路径边界、符号链接、project.json 与文本读写。
 */
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runTool } from '@building-in-one/bio-core'
import type { ToolDescriptor } from '@building-in-one/bio-core'

import {
  PROJECT_FILE_READ_LIMIT,
  projectFileTools,
} from './project-file-tools.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'

const PROJECT_ID = 'p1'

interface FileEntry {
  readonly name: string
  readonly kind: string
  readonly path: string
  readonly bytes?: number
}

interface ListValue {
  readonly projectId: string
  readonly path: string
  readonly entries: readonly FileEntry[]
  readonly truncated: boolean
}

interface ReadValue {
  readonly projectId: string
  readonly path: string
  readonly bytes: number
  readonly readBytes: number
  readonly truncated: boolean
  readonly content: string
}

interface WriteValue {
  readonly projectId: string
  readonly path: string
  readonly bytes: number
  readonly overwritten: boolean
}

function setup(t: { after: (fn: () => void) => void }): {
  readonly root: string
  readonly projectDir: string
  readonly outsideDir: string
  readonly tools: readonly ToolDescriptor[]
  readonly call: (
    name: string,
    args: Record<string, unknown>,
    options?: { confirmed?: boolean; projectId?: string },
  ) => ReturnType<typeof runTool>
} {
  const root = mkdtempSync(join(tmpdir(), 'bio-project-files-'))
  const projectDir = join(root, 'p1')
  const outsideDir = join(root, 'outside')
  mkdirSync(projectDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  writeFileSync(join(projectDir, 'project.json'), '{}\n', 'utf8')
  const resolver: WorkspaceProjectResolver = {
    isProjectId: (id) => id === PROJECT_ID,
    locate: (id) => {
      if (id !== PROJECT_ID) throw new Error(`unknown project: ${id}`)
      return { rootId: 'fs', rootPath: root, relPath: 'p1' }
    },
    read: () => {
      throw new Error('not needed')
    },
    save: () => {
      throw new Error('not needed')
    },
  }
  const tools = projectFileTools({ projects: () => resolver })
  const call: ReturnType<typeof setup>['call'] = (name, args, options = {}) => {
    const tool = tools.find((candidate) => candidate.name === name)
    if (tool === undefined) throw new Error(`unknown tool: ${name}`)
    return runTool(tool, args, {
      callId: 'test-call',
      caller: 'agent',
      confirmed: options.confirmed ?? true,
      projectId: options.projectId ?? PROJECT_ID,
    })
  }
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, projectDir, outsideDir, tools, call }
}

test('file.list：列当前项目目录，跳过隐藏目录与 node_modules；路径不能逃出项目', async (t) => {
  const context = setup(t)
  const { projectDir } = context
  mkdirSync(join(projectDir, 'sub'))
  mkdirSync(join(projectDir, '.hidden'))
  mkdirSync(join(projectDir, 'node_modules'))
  writeFileSync(join(projectDir, 'a.txt'), 'a')
  writeFileSync(join(projectDir, 'sub', 'b.txt'), 'b')

  const listed = await context.call('file.list', {})
  assert.equal(listed.ok, true)
  if (listed.ok) {
    const value = listed.value as ListValue
    const names = value.entries.map((entry) => entry.name)
    assert.ok(names.includes('sub'))
    assert.ok(names.includes('a.txt'))
    assert.ok(names.includes('project.json'))
    assert.equal(names.includes('.hidden'), false)
    assert.equal(names.includes('node_modules'), false)
    const sub = value.entries.find((entry) => entry.name === 'sub')
    assert.ok(sub)
    assert.equal(sub.kind, 'dir')
  }

  const subListed = await context.call('file.list', { path: 'sub' })
  assert.equal(subListed.ok, true)
  if (subListed.ok) {
    const value = subListed.value as ListValue
    assert.deepEqual(
      value.entries.map((entry) => entry.name),
      ['b.txt'],
    )
  }

  for (const path of ['../outside', '/etc', '.hidden', 'node_modules']) {
    const denied = await context.call('file.list', { path })
    assert.equal(denied.ok, false, path)
  }
})

test('file.read：UTF-8 文本；拒绝 project.json / 二进制 / 超长截断 / 路径与符号链接逃逸', async (t) => {
  const context = setup(t)
  const { projectDir, outsideDir } = context
  writeFileSync(join(projectDir, 'note.txt'), '你好\n', 'utf8')
  writeFileSync(join(projectDir, 'binary.bin'), Buffer.from([0x00, 0x01, 0x02]))
  writeFileSync(
    join(projectDir, 'large.txt'),
    'x'.repeat(PROJECT_FILE_READ_LIMIT + 100),
    'utf8',
  )

  const read = await context.call('file.read', { path: 'note.txt' })
  assert.equal(read.ok, true)
  if (read.ok) {
    const value = read.value as ReadValue
    assert.equal(value.content, '你好\n')
    assert.equal(value.truncated, false)
  }

  for (const path of ['project.json', '../outside', '/etc/passwd', '.hidden/x']) {
    const denied = await context.call('file.read', { path })
    assert.equal(denied.ok, false, path)
  }

  const binary = await context.call('file.read', { path: 'binary.bin' })
  assert.equal(binary.ok, false)
  if (!binary.ok) assert.match(binary.error, /二进制/)

  const large = await context.call('file.read', { path: 'large.txt' })
  assert.equal(large.ok, true)
  if (large.ok) {
    const value = large.value as ReadValue
    assert.equal(value.truncated, true)
    assert.equal(value.readBytes, PROJECT_FILE_READ_LIMIT)
  }

  writeFileSync(join(outsideDir, 'secret.txt'), 'secret', 'utf8')
  const fileLink = join(projectDir, 'file-link.txt')
  const dirLink = join(projectDir, 'dir-link')
  try {
    symlinkSync(join(outsideDir, 'secret.txt'), fileLink)
    symlinkSync(outsideDir, dirLink)
  } catch {
    t.skip('当前文件系统不支持符号链接，跳过逃逸用例')
    return
  }
  const linkedFile = await context.call('file.read', { path: 'file-link.txt' })
  assert.equal(linkedFile.ok, false)
  if (!linkedFile.ok) assert.match(linkedFile.error, /符号链接/)
  const linkedDir = await context.call('file.read', { path: 'dir-link/secret.txt' })
  assert.equal(linkedDir.ok, false)
  if (!linkedDir.ok) assert.match(linkedDir.error, /逃出当前项目/)
})

test('file.write：新建 / 覆盖需显式标志 / createDirs；拒绝 project.json 与符号链接父目录', async (t) => {
  const context = setup(t)
  const { projectDir, outsideDir } = context

  const missingParent = await context.call('file.write', {
    path: 'notes/a.md',
    content: 'hello',
  })
  assert.equal(missingParent.ok, false)

  const created = await context.call('file.write', {
    path: 'notes/a.md',
    content: 'hello',
    createDirs: true,
  })
  assert.equal(created.ok, true)
  if (created.ok) assert.equal((created.value as WriteValue).overwritten, false)
  assert.equal(readFileSync(join(projectDir, 'notes/a.md'), 'utf8'), 'hello')

  const refused = await context.call('file.write', {
    path: 'notes/a.md',
    content: 'second',
    overwrite: false,
  })
  assert.equal(refused.ok, false)
  assert.equal(readFileSync(join(projectDir, 'notes/a.md'), 'utf8'), 'hello')

  const overwritten = await context.call('file.write', {
    path: 'notes/a.md',
    content: 'second',
    overwrite: true,
  })
  assert.equal(overwritten.ok, true)
  if (overwritten.ok) assert.equal((overwritten.value as WriteValue).overwritten, true)
  assert.equal(readFileSync(join(projectDir, 'notes/a.md'), 'utf8'), 'second')

  for (const path of ['project.json', '../outside.txt', '/tmp/x', '.hidden/x', 'node_modules/x']) {
    const denied = await context.call('file.write', { path, content: 'x', createDirs: true })
    assert.equal(denied.ok, false, path)
  }

  const noConfirm = await context.call(
    'file.write',
    { path: 'notes/b.md', content: 'x', createDirs: true },
    { confirmed: false },
  )
  assert.equal(noConfirm.ok, false)
  if (!noConfirm.ok) assert.equal(noConfirm.requiresConfirmation, true)

  const dirLink = join(projectDir, 'dir-link')
  try {
    symlinkSync(outsideDir, dirLink)
  } catch {
    t.skip('当前文件系统不支持符号链接，跳过父目录逃逸用例')
    return
  }
  const escaped = await context.call('file.write', {
    path: 'dir-link/escaped.txt',
    content: 'x',
    createDirs: true,
  })
  assert.equal(escaped.ok, false)
  if (!escaped.ok) assert.match(escaped.error, /逃出当前项目/)
})

test('file.delete：只删普通文件，拒绝 project.json / 目录 / 符号链接', async (t) => {
  const context = setup(t)
  const { projectDir, outsideDir } = context
  writeFileSync(join(projectDir, 'to-delete.txt'), 'x')

  const deleted = await context.call('file.delete', { path: 'to-delete.txt' })
  assert.equal(deleted.ok, true)
  const again = await context.call('file.delete', { path: 'to-delete.txt' })
  assert.equal(again.ok, false)

  for (const path of ['project.json', 'sub', '.hidden']) {
    const denied = await context.call('file.delete', { path })
    assert.equal(denied.ok, false, path)
  }
  mkdirSync(join(projectDir, 'sub'), { recursive: true })
  assert.equal((await context.call('file.delete', { path: 'sub' })).ok, false)

  const link = join(projectDir, 'link.txt')
  try {
    writeFileSync(join(outsideDir, 'outside.txt'), 'x')
    symlinkSync(join(outsideDir, 'outside.txt'), link)
  } catch {
    t.skip('当前文件系统不支持符号链接，跳过删除符号链接用例')
    return
  }
  const symlink = await context.call('file.delete', { path: 'link.txt' })
  assert.equal(symlink.ok, false)
  if (!symlink.ok) assert.match(symlink.error, /符号链接/)
})

test('缺少宿主 projectId / 非项目工作区：文件工具拒绝执行', async (t) => {
  const context = setup(t)
  const missing = await runTool(
    context.tools.find((tool) => tool.name === 'file.list') as ToolDescriptor,
    {},
    { callId: 'test', caller: 'agent' },
  )
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.match(missing.error, /projectId/)

  const fixture = await context.call('file.list', {}, { projectId: 'portal-frame' })
  assert.equal(fixture.ok, false)
  if (!fixture.ok) assert.match(fixture.error, /不是磁盘项目|无法定位/)
})
