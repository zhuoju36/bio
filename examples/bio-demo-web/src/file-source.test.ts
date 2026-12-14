/**
 * **统一文件 IO 边界**（M0）的能力检测 + 路径安全层测试。
 *
 * 这里钉住的是"服务端在读本机路径前必须证明什么"：
 *
 *  - 缺省（无环境变量）`localFiles=false`，Web 部署路径请求 403
 *    `local-files-unavailable`；
 *  - 多根命中 / 越界、`..`、相对路径、符号链接逃逸、目录、超大、不存在
 *    的错误码与状态码稳定；
 *  - 前缀匹配按路径分隔符判边界（`/root-evil` 不能被 `/root` 命中）；
 *  - 上传 base64 的坏数据、估算超限（不先解码巨大载荷）、解码后复核；
 *  - `resolveFileSourceRequest` 把 `{source}` 折叠成字节 + `bytesBase64`，
 *    并保留其它字段（端点选项）。
 *
 * 夹具全部在系统临时目录里创建，测试结束删除；不依赖仓库里的任何文件。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  DEFAULT_MAX_UPLOAD_BYTES,
  base64JsonBodyLimit,
  readFileSource,
  resolveFileCapabilities,
  resolveFileSourceRequest,
} from './file-source.ts'
import type { FileCapabilities } from './file-source.ts'

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 一个隔离的临时目录；`t.after` 负责删除。 */
function tempDir(t: { after: (fn: () => void) => void }, prefix = 'bio-file-source-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(dir: string, name: string, bytes: Uint8Array | string): string {
  const path = join(dir, name)
  writeFileSync(path, bytes)
  return path
}

const encoder = new TextEncoder()

function capabilities(roots: readonly string[]): FileCapabilities {
  return {
    upload: true,
    localFiles: roots.length > 0,
    serverFiles: false,
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    roots,
  }
}

function errorOf(result: { ok: boolean }): {
  code: string
  status: number
  message: string
} {
  assert.equal(result.ok, false)
  return (result as unknown as { error: { code: string; status: number; message: string } }).error
}

/* ─────────────────────────── 能力检测 ─────────────────────────── */

test('能力：缺省环境 → upload 可用、localFiles=false、serverFiles=false、200 MB、无根', () => {
  const caps = resolveFileCapabilities({})
  assert.deepEqual(caps, {
    upload: true,
    localFiles: false,
    serverFiles: false,
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    roots: [],
  })
  assert.equal(DEFAULT_MAX_UPLOAD_BYTES, 200 * 1024 * 1024)
})

test('能力：BIO_LOCAL_FILE_ROOTS 多根按 ":" 分隔并 realpath / 去重；不存在或非目录跳过', (t) => {
  const base = tempDir(t, 'bio-file-source-caps-')
  const a = join(base, 'a')
  const b = join(base, 'b')
  mkdirSync(a)
  mkdirSync(b)
  const file = writeFile(base, 'file.txt', 'x')
  const warnings: string[] = []
  const caps = resolveFileCapabilities(
    {
      BIO_LOCAL_FILE_ROOTS: [` ${a} `, `${a}/./`, b, join(base, 'missing'), file].join(':'),
    },
    { warn: (message) => warnings.push(message) },
  )
  assert.equal(caps.localFiles, true)
  // realpath 去掉了 `/./`，去重后只剩 a、b。
  assert.deepEqual(caps.roots, [a, b])
  assert.equal(warnings.length, 2, warnings.join(' | '))
  assert.ok(warnings.some((warning) => /missing/u.test(warning)))
  assert.ok(warnings.some((warning) => /不是目录/u.test(warning)))
})

test('能力：BIO_LOCAL_FILES=1 只开开关、不自动造根；SERVER_FILES=1 单独生效', () => {
  const flagOnly = resolveFileCapabilities({ BIO_LOCAL_FILES: '1' })
  assert.equal(flagOnly.localFiles, true)
  assert.deepEqual(flagOnly.roots, [])
  assert.equal(flagOnly.serverFiles, false)

  const server = resolveFileCapabilities({ BIO_SERVER_FILES: '1' })
  assert.equal(server.localFiles, false)
  assert.equal(server.serverFiles, true)

  assert.equal(resolveFileCapabilities({ BIO_LOCAL_FILES: '0' }).localFiles, false)
})

test('能力：BIO_MAX_UPLOAD_BYTES 正整数生效，非法值回退默认', () => {
  assert.equal(resolveFileCapabilities({ BIO_MAX_UPLOAD_BYTES: '1024' }).maxUploadBytes, 1024)
  for (const bad of ['', 'abc', '0', '-1', '1.5']) {
    assert.equal(
      resolveFileCapabilities({ BIO_MAX_UPLOAD_BYTES: bad }).maxUploadBytes,
      DEFAULT_MAX_UPLOAD_BYTES,
      bad,
    )
  }
})

test('base64JsonBodyLimit：4/3 上限 + 1 MiB JSON 余量；非法入参回退默认', () => {
  assert.equal(base64JsonBodyLimit(3), 4 + 1024 * 1024)
  assert.equal(base64JsonBodyLimit(6), 8 + 1024 * 1024)
  assert.equal(base64JsonBodyLimit(-1), base64JsonBodyLimit(DEFAULT_MAX_UPLOAD_BYTES))
})

/* ─────────────────────────── 上传来源 ─────────────────────────── */

test('上传：合法 base64 → 字节 + 文件名；data: 前缀与空白被容错', async () => {
  const text = 'hello file io'
  const bytes = encoder.encode(text)
  const b64 = Buffer.from(bytes).toString('base64')
  const result = await readFileSource(
    { kind: 'upload', name: 'plan.dxf', bytesBase64: b64 },
    { capabilities: capabilities([]) },
  )
  assert.equal(result.ok, true)
  assert.equal(result.ok && result.name, 'plan.dxf')
  assert.deepEqual(result.ok ? [...result.bytes] : [], [...bytes])

  const tolerant = await readFileSource(
    { kind: 'upload', bytesBase64: `data:application/octet-stream;base64,${b64.slice(0, 4)}\n${b64.slice(4)}` },
    { capabilities: capabilities([]) },
  )
  assert.equal(tolerant.ok, true)
  assert.equal(tolerant.ok && tolerant.name, 'upload.bin', '缺 name 时回退 upload.bin')
  assert.deepEqual(tolerant.ok ? [...tolerant.bytes] : [], [...bytes])
})

test('上传：非 base64 / 缺字段 / 未知 kind → 400 file-source-invalid', async () => {
  for (const source of [
    { kind: 'upload', name: 'x', bytesBase64: 'not base64 !!!' },
    { kind: 'upload', name: 'x' },
    { kind: 'upload', bytesBase64: 'a' },
    { kind: 'upload', bytesBase64: 'abcde' },
    { kind: 'stream', bytesBase64: 'AAAA' },
    'text',
    null,
  ]) {
    const result = await readFileSource(source, { capabilities: capabilities([]) })
    assert.equal(errorOf(result).code, 'file-source-invalid', JSON.stringify(source))
    assert.equal(errorOf(result).status, 400)
  }
})

test('上传：估算超限 → 413 file-too-large（不解码 300 MB 载荷）；恰好到限放行', async () => {
  // 4 字节 base64 解出 3 字节；上限 3 字节时应放行，4 字节对应 4 个字符。
  const ok = await readFileSource(
    { kind: 'upload', bytesBase64: Buffer.from([1, 2, 3]).toString('base64') },
    { capabilities: capabilities([]), maxBytes: 3 },
  )
  assert.equal(ok.ok, true)

  const tooLarge = await readFileSource(
    { kind: 'upload', bytesBase64: Buffer.alloc(10).toString('base64') },
    { capabilities: capabilities([]), maxBytes: 4 },
  )
  assert.equal(errorOf(tooLarge).code, 'file-too-large')
  assert.equal(errorOf(tooLarge).status, 413)

  // 大量 padding 的估算会略高；解码后复核仍是同一稳定码。
  const padded = await readFileSource(
    { kind: 'upload', bytesBase64: Buffer.alloc(5).toString('base64') },
    { capabilities: capabilities([]), maxBytes: 5 },
  )
  assert.equal(padded.ok, true)
})

/* ─────────────────────────── 路径来源 ─────────────────────────── */

test('路径：localFiles=false → 403 local-files-unavailable（即使文件真实存在）', async (t) => {
  const base = tempDir(t)
  const path = writeFile(base, 'plan.dxf', 'x')
  const result = await readFileSource(
    { kind: 'path', path },
    {
      capabilities: { upload: true, localFiles: false, serverFiles: false, maxUploadBytes: 1024, roots: [] },
    },
  )
  assert.equal(errorOf(result).code, 'local-files-unavailable')
  assert.equal(errorOf(result).status, 403)
})

test('路径：多根命中；name 缺省取 basename', async (t) => {
  const rootA = tempDir(t, 'bio-file-source-a-')
  const rootB = tempDir(t, 'bio-file-source-b-')
  const bytes = encoder.encode('DXF CONTENT')
  const path = writeFile(rootB, 'axis.dxf', bytes)
  const caps = capabilities([rootA, rootB])
  const result = await readFileSource({ kind: 'path', path }, { capabilities: caps })
  assert.equal(result.ok, true)
  assert.equal(result.ok && result.name, 'axis.dxf')
  assert.deepEqual(result.ok ? [...result.bytes] : [], [...bytes])

  const named = await readFileSource({ kind: 'path', path, name: '保持原名.dxf' }, { capabilities: caps })
  assert.equal(named.ok && named.name, '保持原名.dxf')
})

test('路径：越界 403 file-path-outside-roots；同前缀兄弟目录不被误命中', async (t) => {
  const base = tempDir(t, 'bio-file-source-scope-')
  const root = join(base, 'root')
  const sibling = `${root}-evil`
  mkdirSync(root)
  mkdirSync(sibling)
  const outside = writeFile(sibling, 'secret.dxf', 'secret')
  const result = await readFileSource(
    { kind: 'path', path: outside },
    { capabilities: capabilities([root]) },
  )
  assert.equal(errorOf(result).code, 'file-path-outside-roots')
  assert.equal(errorOf(result).status, 403)
})

test('路径：`..` 段 / 相对路径 → 403（即使 realpath 后仍在根内）', async (t) => {
  const root = tempDir(t)
  const sub = join(root, 'sub')
  mkdirSync(sub)
  const path = writeFile(root, 'plan.dxf', 'x')
  const caps = capabilities([root])
  // 注意不能用 `join()` 构造：它会把 `..` 规范化掉，测试就测不到"拒绝该写法"。
  for (const requested of [`${sub}/../plan.dxf`, 'plan.dxf', './plan.dxf', '../etc/passwd']) {
    const result = await readFileSource({ kind: 'path', path: requested }, { capabilities: caps })
    assert.equal(errorOf(result).code, 'file-path-outside-roots', requested)
    assert.equal(errorOf(result).status, 403)
  }
  // 规范化绝对路径本身可用（证明拒绝的是写法，不是命中）。
  const direct = await readFileSource({ kind: 'path', path }, { capabilities: caps })
  assert.equal(direct.ok, true)
})

test('路径：符号链接逃逸 → 403；根内符号链接（realpath 仍在根内）可用', async (t) => {
  const root = tempDir(t)
  const outsideDir = tempDir(t, 'bio-file-source-outside-')
  const secret = writeFile(outsideDir, 'secret.dxf', 'secret')
  const inside = writeFile(root, 'plan.dxf', 'ok')
  const escape = join(root, 'escape.dxf')
  symlinkSync(secret, escape)
  const insideLink = join(root, 'inside-link.dxf')
  symlinkSync(inside, insideLink)
  const caps = capabilities([root])

  const escaped = await readFileSource({ kind: 'path', path: escape }, { capabilities: caps })
  assert.equal(errorOf(escaped).code, 'file-path-outside-roots')
  assert.equal(errorOf(escaped).status, 403)

  const allowed = await readFileSource({ kind: 'path', path: insideLink }, { capabilities: caps })
  assert.equal(allowed.ok, true)
  assert.deepEqual(allowed.ok ? [...allowed.bytes] : [], [...encoder.encode('ok')])
})

test('路径：目录 400 file-not-regular；不存在 404 file-not-found', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'folder'))
  const caps = capabilities([root])
  const directory = await readFileSource(
    { kind: 'path', path: join(root, 'folder') },
    { capabilities: caps },
  )
  assert.equal(errorOf(directory).code, 'file-not-regular')
  assert.equal(errorOf(directory).status, 400)

  const missing = await readFileSource(
    { kind: 'path', path: join(root, 'nope.dxf') },
    { capabilities: caps },
  )
  assert.equal(errorOf(missing).code, 'file-not-found')
  assert.equal(errorOf(missing).status, 404)
})

test('路径：超过 maxBytes → 413 file-too-large', async (t) => {
  const root = tempDir(t)
  const path = writeFile(root, 'big.dxf', '0123456789')
  const result = await readFileSource(
    { kind: 'path', path },
    { capabilities: capabilities([root]), maxBytes: 4 },
  )
  assert.equal(errorOf(result).code, 'file-too-large')
  assert.equal(errorOf(result).status, 413)

  const exact = await readFileSource(
    { kind: 'path', path },
    { capabilities: capabilities([root]), maxBytes: 10 },
  )
  assert.equal(exact.ok, true)
})

/* ─────────────────────────── 请求体适配 ─────────────────────────── */

test('resolveFileSourceRequest：折叠 source → 字节 + bytesBase64，保留端点其它字段', async (t) => {
  const root = tempDir(t)
  const bytes = encoder.encode('{"format":"bio-struct"}')
  const path = writeFile(root, 'project.bio.json', bytes)
  const resolved = await resolveFileSourceRequest(
    { source: { kind: 'path', path }, mode: 'editable', options: { layers: ['AXIS'] } },
    { capabilities: capabilities([root]) },
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok !== true) return
  assert.equal(resolved.name, 'project.bio.json')
  assert.deepEqual([...resolved.bytes], [...bytes])
  assert.equal(resolved.bytesBase64, Buffer.from(bytes).toString('base64'))
  assert.equal(resolved.payload['source'], undefined)
  assert.equal(resolved.payload['bytesBase64'], resolved.bytesBase64)
  assert.equal(resolved.payload['mode'], 'editable')
  assert.deepEqual(resolved.payload['options'], { layers: ['AXIS'] })
})

test('resolveFileSourceRequest：缺 source / 非对象 → 400 file-source-invalid；越界透传原码', async (t) => {
  const missing = await resolveFileSourceRequest({}, { capabilities: capabilities([]) })
  assert.equal(errorOf(missing).code, 'file-source-invalid')
  assert.equal(errorOf(missing).status, 400)

  const notObject = await resolveFileSourceRequest('x', { capabilities: capabilities([]) })
  assert.equal(errorOf(notObject).code, 'file-source-invalid')

  const root = tempDir(t)
  const outside = writeFile(tempDir(t, 'bio-file-source-other-'), 'other.dxf', 'x')
  const escaped = await resolveFileSourceRequest(
    { source: { kind: 'path', path: outside } },
    { capabilities: capabilities([root]) },
  )
  assert.equal(errorOf(escaped).code, 'file-path-outside-roots')
  assert.equal(errorOf(escaped).status, 403)
})

test('resolveFileSourceRequest：上传来源同样折叠（options 原样保留）', async () => {
  const base64 = Buffer.from('hello').toString('base64')
  const resolved = await resolveFileSourceRequest(
    { source: { kind: 'upload', name: 'x.dxf', bytesBase64: base64 }, options: { unitScale: 0.001 } },
    { capabilities: capabilities([]) },
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok !== true) return
  assert.equal(resolved.payload['bytesBase64'], base64)
  assert.deepEqual(resolved.payload['options'], { unitScale: 0.001 })
})
