/**
 * `bim-project` 项目文档单测：校验、原子保存、打开探测、错误码。
 *
 * 这里不打开 IFC 会话（`open` 只 stat），所以测试很快；真实 IFC 的懒打开由
 * `links.test.ts` 覆盖。
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { IfcApiResponse } from './http.ts'
import {
  BIM_PROJECT_KIND,
  BIM_PROJECT_VERSION,
  BimProjectError,
  handleBimProjectApi,
  openBimProjectDocument,
  probeBimProjectLinks,
  resolveBimProjectPath,
  saveBimProjectDocument,
  validateBimProjectDoc,
} from './project.ts'
import type { BimProjectDoc } from './project.ts'

const FIXTURE_PATH = fileURLToPath(
  new URL('../../bio-ifc-webifc/test/fixtures/minimal-IFC4.ifc', import.meta.url),
)

function fixtureSha256(): string {
  return createHash('sha256').update(readFileSync(FIXTURE_PATH)).digest('hex')
}

/** 一份引用真实 fixture + 一个不存在文件的文档。 */
function sampleDoc(missingPath: string): BimProjectDoc {
  const info = statSync(FIXTURE_PATH)
  return {
    kind: 'bim-project',
    version: 1,
    name: '示例项目',
    links: [
      {
        id: 'lnk-1',
        path: FIXTURE_PATH,
        displayName: '建筑',
        discipline: 'arch',
        size: info.size,
        mtimeMs: info.mtimeMs,
        sha256: fixtureSha256(),
      },
      {
        id: 'lnk-2',
        path: missingPath,
        displayName: '机电',
        discipline: 'mep',
        size: 123,
        mtimeMs: 456,
      },
    ],
  }
}

function hasCode(code: string): (error: unknown) => boolean {
  return (error: unknown) =>
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === code
}

async function request(
  workspaceRoot: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<IfcApiResponse> {
  return handleBimProjectApi(
    { workspaceRoot },
    { method, pathname, search: new URLSearchParams(''), body },
  )
}

async function json(
  workspaceRoot: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, any> }> {
  const response = await request(workspaceRoot, method, pathname, body)
  assert.ok('json' in response, `期望 JSON 响应（${method} ${pathname}）`)
  return { status: response.status, body: response.json as Record<string, any> }
}

test('validateBimProjectDoc：合法文档通过；畸形输入逐条报问题且不抛', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-project-validate-'))
  try {
    const missing = join(dir, 'missing.ifc')
    const valid = validateBimProjectDoc(sampleDoc(missing), { workspaceRoot: dir })
    assert.equal(valid.ok, true)
    if (valid.ok) {
      assert.deepEqual(valid.doc, sampleDoc(missing))
    }

    // null / 数组 / 缺字段：都是问题清单，不是异常。
    assert.equal(validateBimProjectDoc(null).ok, false)
    assert.equal(validateBimProjectDoc([]).ok, false)
    const wrongKind = validateBimProjectDoc({ kind: 'foo', version: 1, links: [] })
    assert.equal(wrongKind.ok, false)
    if (!wrongKind.ok) {
      assert.ok(wrongKind.problems.some((problem) => problem.path === 'kind'))
    }
    const wrongVersion = validateBimProjectDoc({ kind: 'bim-project', version: 2, links: [] })
    assert.equal(wrongVersion.ok, false)
    if (!wrongVersion.ok) {
      assert.ok(wrongVersion.problems.some((problem) => problem.path === 'version'))
    }

    const duplicateId = validateBimProjectDoc(
      {
        kind: 'bim-project',
        version: 1,
        links: [
          { id: 'x', path: join(dir, 'a.ifc'), displayName: 'A', discipline: 'arch' },
          { id: 'x', path: join(dir, 'b.ifc'), displayName: 'B', discipline: 'struct' },
        ],
      },
      { workspaceRoot: dir },
    )
    assert.equal(duplicateId.ok, false)
    if (!duplicateId.ok) {
      assert.ok(duplicateId.problems.some((problem) => problem.path === 'links[1].id'))
    }

    const duplicatePath = validateBimProjectDoc(
      {
        kind: 'bim-project',
        version: 1,
        links: [
          { id: 'a', path: FIXTURE_PATH, displayName: 'A', discipline: 'arch' },
          { id: 'b', path: FIXTURE_PATH, displayName: 'B', discipline: 'struct' },
        ],
      },
      { workspaceRoot: dir },
    )
    assert.equal(duplicatePath.ok, false)
    if (!duplicatePath.ok) {
      assert.ok(duplicatePath.problems.some((problem) => problem.path === 'links[1].path'))
    }

    const traversal = validateBimProjectDoc(
      {
        kind: 'bim-project',
        version: 1,
        links: [
          { id: 'a', path: '../outside.ifc', displayName: 'A', discipline: 'arch' },
        ],
      },
      { workspaceRoot: dir },
    )
    assert.equal(traversal.ok, false)
    if (!traversal.ok) {
      assert.ok(traversal.problems.some((problem) => problem.path === 'links[0].path'))
    }

    const badEnums = validateBimProjectDoc(
      {
        kind: 'bim-project',
        version: 1,
        links: [
          { id: 'a', path: join(dir, 'a.ifc'), displayName: '', discipline: 'hvac' },
        ],
      },
      { workspaceRoot: dir },
    )
    assert.equal(badEnums.ok, false)
    if (!badEnums.ok) {
      assert.ok(badEnums.problems.some((problem) => problem.path === 'links[0].displayName'))
      assert.ok(badEnums.problems.some((problem) => problem.path === 'links[0].discipline'))
    }

    const badSha = validateBimProjectDoc({
      kind: 'bim-project',
      version: 1,
      links: [
        {
          id: 'a',
          path: join(dir, 'a.ifc'),
          displayName: 'A',
          discipline: 'arch',
          sha256: 'not-a-hash',
        },
      ],
    })
    assert.equal(badSha.ok, false)
    if (!badSha.ok) {
      assert.ok(badSha.problems.some((problem) => problem.path === 'links[0].sha256'))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('保存 → 读回：doc 逐字段一致，探测标记缺失链接', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-project-roundtrip-'))
  try {
    const missing = join(dir, 'missing.ifc')
    const doc = sampleDoc(missing)
    const target = join(dir, '示例项目.json')
    const saved = await saveBimProjectDocument(target, doc, { workspaceRoot: dir })
    assert.equal(saved.path, target)
    assert.deepEqual(saved.doc, doc)
    assert.ok(existsSync(target))

    // 磁盘上没有临时文件残留。
    assert.deepEqual(
      readdirSync(dir).filter((name) => name.includes('.tmp-')),
      [],
    )
    // 落盘是带缩进的 JSON（人可读），结尾一个换行。
    const text = readFileSync(target, 'utf8')
    assert.ok(text.endsWith('\n'))
    assert.equal(JSON.parse(text).kind, 'bim-project')

    const opened = await openBimProjectDocument(target, { workspaceRoot: dir })
    assert.equal(opened.path, target)
    assert.deepEqual(opened.doc, doc)
    assert.equal(opened.links.length, 2)

    const existing = opened.links[0]
    assert.ok(existing !== undefined)
    assert.equal(existing.id, 'lnk-1')
    assert.equal(existing.exists, true)
    assert.equal(existing.status, 'ok')
    assert.equal(existing.sizeMatches, true)
    assert.equal(existing.mtimeMatches, true)
    assert.equal(existing.size, statSync(FIXTURE_PATH).size)

    const gone = opened.links[1]
    assert.ok(gone !== undefined)
    assert.equal(gone.id, 'lnk-2')
    assert.equal(gone.exists, false)
    assert.equal(gone.status, 'missing')
    assert.equal(gone.sizeMatches, 'unknown')
    assert.ok(gone.error !== undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('探测：size 与记录不一致 → status changed；未记录 size/mtime → unknown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-project-probe-'))
  try {
    const doc = sampleDoc(join(dir, 'missing.ifc'))
    const first = doc.links[0]
    assert.ok(first !== undefined)
    // 第二条换一份拷贝：项目文档不允许两条链接指向同一个文件。
    const copy = join(dir, 'copy.ifc')
    copyFileSync(FIXTURE_PATH, copy)

    const probes = await probeBimProjectLinks(
      [
        { ...first, size: (first.size ?? 1) + 1 },
        {
          id: 'lnk-3',
          path: copy,
          displayName: '无快照',
          discipline: 'struct',
        },
      ],
      { workspaceRoot: dir },
    )
    assert.equal(probes[0]?.status, 'changed')
    assert.equal(probes[0]?.sizeMatches, false)
    assert.equal(probes[0]?.mtimeMatches, true)
    assert.equal(probes[1]?.status, 'ok')
    assert.equal(probes[1]?.sizeMatches, 'unknown')
    assert.equal(probes[1]?.mtimeMatches, 'unknown')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('写失败（只读目录）→ bim-project-write-failed，且不留临时文件', async (t) => {
  // Windows 的目录 chmod 只改“只读”属性，不阻止在其中创建文件：POSIX 的
  // 只读目录语义在 Windows 上无法复现，故显式跳过（写失败 → 422 的映射由
  // 本文件其它路径校验用例在 Windows 上照常覆盖）。
  if (process.platform === 'win32') { t.skip('需要 POSIX 只读目录语义'); return }
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-project-write-'))
  const readonly = join(dir, 'readonly')
  mkdirSync(readonly)
  try {
    const doc = sampleDoc(join(dir, 'missing.ifc'))
    chmodSync(readonly, 0o555)
    await assert.rejects(
      saveBimProjectDocument(join(readonly, 'p.json'), doc, { workspaceRoot: dir }),
      (error: unknown) =>
        error instanceof BimProjectError &&
        error.code === 'bim-project-write-failed' &&
        error.status === 422,
    )
    assert.deepEqual(readdirSync(readonly), [])
  } finally {
    chmodSync(readonly, 0o755)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('路径安全：相对路径按工作区根解析；拒绝 .. 穿越；绝对路径可用', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-project-path-'))
  const sub = join(dir, 'sub')
  mkdirSync(sub)
  try {
    assert.equal(resolveBimProjectPath('sub/p.json', dir), join(sub, 'p.json'))
    assert.equal(resolveBimProjectPath(join(dir, 'a.json'), dir), join(dir, 'a.json'))
    assert.throws(() => resolveBimProjectPath('../escape.json', dir), hasCode('bim-project-invalid'))
    assert.throws(() => resolveBimProjectPath('sub/../escape.json', dir), hasCode('bim-project-invalid'))
    assert.throws(() => resolveBimProjectPath('', dir), hasCode('bim-project-invalid'))

    const doc = sampleDoc(join(dir, 'missing.ifc'))
    const saved = await saveBimProjectDocument('sub/project.json', doc, { workspaceRoot: dir })
    assert.equal(saved.path, join(sub, 'project.json'))
    assert.ok(existsSync(saved.path))
    const opened = await openBimProjectDocument('sub/project.json', { workspaceRoot: dir })
    assert.deepEqual(opened.doc, doc)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP：save/open/probe 正常往返；缺失/非法/方法错误给稳定错误码', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-project-http-'))
  try {
    const missing = join(dir, 'missing.ifc')
    const doc = sampleDoc(missing)

    const saved = await json(dir, 'POST', '/api/bim/project/save', {
      path: '项目.json',
      doc,
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body['ok'], true)
    assert.equal(saved.body['path'], join(dir, '项目.json'))

    const opened = await json(dir, 'POST', '/api/bim/project/open', { path: '项目.json' })
    assert.equal(opened.status, 200)
    assert.deepEqual(opened.body['doc'], doc)
    assert.equal(opened.body['links'].length, 2)
    assert.equal(opened.body['links'][1].status, 'missing')

    const probed = await json(dir, 'POST', '/api/bim/project/probe', {
      links: [
        { id: 'lnk-1', path: FIXTURE_PATH, displayName: '建筑', discipline: 'arch' },
      ],
    })
    assert.equal(probed.status, 200)
    assert.equal(probed.body['links'][0].exists, true)

    const notFound = await json(dir, 'POST', '/api/bim/project/open', { path: 'nope.json' })
    assert.equal(notFound.status, 404)
    assert.equal(notFound.body['error'].code, 'bim-project-not-found')

    const invalidDoc = await json(dir, 'POST', '/api/bim/project/save', {
      path: 'bad.json',
      doc: { kind: 'bim-project', version: 1, links: [{ id: 'x' }] },
    })
    assert.equal(invalidDoc.status, 422)
    assert.equal(invalidDoc.body['error'].code, 'bim-project-invalid')
    assert.equal(existsSync(join(dir, 'bad.json')), false)

    const traversal = await json(dir, 'POST', '/api/bim/project/save', {
      path: '../escape.json',
      doc,
    })
    assert.equal(traversal.status, 400)
    assert.equal(traversal.body['error'].code, 'bim-project-invalid')

    const emptyBody = await json(dir, 'POST', '/api/bim/project/save')
    assert.equal(emptyBody.status, 400)
    assert.equal(emptyBody.body['error'].code, 'bim-project-invalid')

    const badProbe = await json(dir, 'POST', '/api/bim/project/probe', { links: 'nope' })
    assert.equal(badProbe.status, 400)

    const badProbeLinks = await json(dir, 'POST', '/api/bim/project/probe', {
      links: [{ id: 'x', path: FIXTURE_PATH, displayName: 'X', discipline: 'hvac' }],
    })
    assert.equal(badProbeLinks.status, 422)
    assert.equal(badProbeLinks.body['error'].code, 'bim-project-invalid')

    const wrongMethod = await json(dir, 'GET', '/api/bim/project/open')
    assert.equal(wrongMethod.status, 405)

    const unknown = await json(dir, 'POST', '/api/bim/project/nope')
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body['error'].code, 'bim-project-route-not-found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP：open 接受上传文本（{text,name}）——同校验/探测、无磁盘路径、错误文案带上传名', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-project-text-'))
  try {
    const doc = sampleDoc(join(dir, 'missing.ifc'))
    const opened = await json(dir, 'POST', '/api/bim/project/open', {
      text: JSON.stringify(doc),
      name: '上传项目.biobim.json',
    })
    assert.equal(opened.status, 200)
    assert.equal(opened.body['ok'], true)
    assert.equal(opened.body['path'], undefined, '上传文本没有磁盘身份')
    assert.equal(opened.body['name'], '上传项目.biobim.json')
    assert.deepEqual(opened.body['doc'], doc)
    assert.equal(opened.body['links'].length, 2)
    assert.equal(opened.body['links'][1].status, 'missing')

    const badJson = await json(dir, 'POST', '/api/bim/project/open', {
      text: '{',
      name: '坏项目.biobim.json',
    })
    assert.equal(badJson.status, 422)
    assert.equal(badJson.body['error'].code, 'bim-project-invalid')
    assert.match(badJson.body['error'].message, /坏项目\.biobim\.json/, '错误文案用上传文件名')

    const notText = await json(dir, 'POST', '/api/bim/project/open', { text: [1, 2] })
    assert.equal(notText.status, 422)
    assert.equal(notText.body['error'].code, 'bim-project-invalid')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('view 作为不透明 JSON 原样保存与读回（客户端可见性恢复依赖它）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-project-view-'))
  try {
    const view = {
      hiddenElements: ['1a2b', '3c4d'],
      isolatedElement: null,
      storeyFilters: { lnk_1: 'Level 1' },
      camera: { position: [1, 2, 3], target: [0, 0, 0] },
    }
    const doc = {
      kind: BIM_PROJECT_KIND,
      version: BIM_PROJECT_VERSION,
      name: '带视图状态',
      view,
      links: [
        { id: 'lnk_1', path: FIXTURE_PATH, displayName: '建筑', discipline: 'arch' },
      ],
    }
    const saved = await json(dir, 'POST', '/api/bim/project/save', {
      path: 'with-view.biobim.json',
      doc,
    })
    assert.equal(saved.status, 200)
    assert.deepEqual(saved.body['doc'].view, view)

    const opened = await json(dir, 'POST', '/api/bim/project/open', {
      path: 'with-view.biobim.json',
    })
    assert.equal(opened.status, 200)
    assert.deepEqual(opened.body['doc'].view, view)

    const badView = await json(dir, 'POST', '/api/bim/project/save', {
      path: 'bad-view.biobim.json',
      doc: { ...doc, view: [1, 2] },
    })
    assert.equal(badView.status, 422)
    assert.equal(badView.body['error'].code, 'bim-project-invalid')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ADR-0083 P0-4：allowedReadRoots 阻止探测越界服务器文件，save 拒绝覆盖符号链接目标', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-project-sec-'))
  const allowed = join(dir, 'allowed')
  const outside = join(dir, 'outside')
  mkdirSync(allowed, { recursive: true })
  mkdirSync(outside, { recursive: true })
  try {
    const secretIfc = join(outside, 'secret.ifc')
    writeFileSync(secretIfc, 'ISO-10303-21;', 'utf8')
    const allowedIfc = join(allowed, 'ok.ifc')
    writeFileSync(allowedIfc, 'ISO-10303-21;', 'utf8')
    const symlinkDoc = join(allowed, 'escape.biobim.json')
    symlinkSync(join(outside, 'target.biobim.json'), symlinkDoc)

    // 1. probe 与文本打开在 allowedReadRoots 之外绝不暴露存在性/大小
    const res = await handleBimProjectApi(
      { workspaceRoot: allowed, allowedReadRoots: [allowed] },
      {
        method: 'POST',
        pathname: '/api/bim/project/open',
        search: new URLSearchParams(),
        body: {
          text: JSON.stringify({
            kind: BIM_PROJECT_KIND,
            version: BIM_PROJECT_VERSION,
            name: '上传项目',
            links: [
              { id: 'lnk-1', path: secretIfc, displayName: '越界', discipline: 'arch' },
              { id: 'lnk-2', path: allowedIfc, displayName: '合法', discipline: 'arch' },
            ],
          }),
          name: 'upload.biobim.json',
        },
      },
    )
    assert.equal(res.status, 200)
    const probes = (
      res.json as { links: Array<{ id: string; exists: boolean; status: string; error?: string }> }
    ).links
    const p1 = probes.find((p) => p.id === 'lnk-1')
    const p2 = probes.find((p) => p.id === 'lnk-2')
    assert.equal(p1?.exists, false)
    assert.equal(p1?.status, 'missing')
    assert.match(p1?.error ?? '', /不在允许访问/)
    assert.equal(p2?.exists, true)
    assert.equal(p2?.status, 'ok')

    // 2. save 拒绝覆盖符号链接目标
    const saveSym = await handleBimProjectApi(
      { workspaceRoot: allowed, allowedReadRoots: [allowed] },
      {
        method: 'POST',
        pathname: '/api/bim/project/save',
        search: new URLSearchParams(),
        body: {
          path: symlinkDoc,
          doc: {
            kind: BIM_PROJECT_KIND,
            version: BIM_PROJECT_VERSION,
            name: '尝试覆盖符号链接',
            links: [],
          },
        },
      },
    )
    assert.equal(saveSym.status, 403)
    assert.equal((saveSym.json as { error: { code: string } }).error.code, 'bim-project-invalid')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
