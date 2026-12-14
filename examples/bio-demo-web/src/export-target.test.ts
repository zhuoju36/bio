/**
 * 导出端点（M1）的**目标两态**测试：下载（原响应）vs 本机路径（写盘）。
 *
 * 六个导出端点共用 `respondExportWithSink`，这里按端点各自的真实响应形状各跑
 * 一遍：
 *
 *  - 结构 CSV（results / model）：响应体是**文本**（BOM 在字符串里），调用方
 *    显式给 `bytes`；
 *  - 结构 DXF / 3D DXF / 3D 3DM：响应体带 `bytesBase64`；
 *  - 结构 S2K：响应体带 `text`（按 UTF-8 编码写盘）。
 *
 * 钉住的三件事：
 *
 *  1. **下载态一个字节都不改**（`{status,body}` 原样返回，不写盘）；
 *  2. **路径态写出的字节与下载态会拿到的字节逐字节一致**；
 *  3. 导出失败（409 / 422 / 503）时**不写盘**，错误帧原样返回。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { exportArtifactOf, respondExportWithSink } from './export-target.ts'
import type { FileCapabilities } from './file-source.ts'

const encoder = new TextEncoder()

function tempDir(t: { after: (fn: () => void) => void }, prefix = 'bio-export-target-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function capabilities(roots: readonly string[]): FileCapabilities {
  return {
    upload: true,
    localFiles: roots.length > 0,
    serverFiles: false,
    maxUploadBytes: 200 * 1024 * 1024,
    roots,
  }
}

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')

/* ─────────────────────── 六种端点响应形状 ─────────────────────── */

interface Case {
  readonly label: string
  readonly body: unknown
  readonly bytes: Uint8Array
  readonly filename: string
  readonly expectPrefix: string
}

function endpointCases(): Case[] {
  // 服务端 CSV 带 UTF-8 BOM（Excel 识别）；`bytes` 必须原样写出。
  const csv = '\uFEFF节点,构件\r\n1,2\r\n'
  const dxf = encoder.encode('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n')
  const s2k = encoder.encode('File model.s2k was saved on export by BiO\r\nBEGIN UNITS\r\n')
  const threeDm = encoder.encode('3dm f')
  return [
    {
      label: '结构 results.csv（文本 + 显式 bytes）',
      body: csv,
      bytes: encoder.encode(csv),
      filename: 'results.csv',
      expectPrefix: '\uFEFF',
    },
    {
      label: '结构 model.csv（文本 + 显式 bytes）',
      body: csv,
      bytes: encoder.encode(csv),
      filename: 'model.csv',
      expectPrefix: '\uFEFF',
    },
    {
      label: '结构 export-dxf（bytesBase64）',
      body: { ok: true, format: 'dxf', filename: 'model.dxf', bytesBase64: base64(dxf), stats: { entities: 2 } },
      bytes: dxf,
      filename: 'model.dxf',
      expectPrefix: '0\nSECTION',
    },
    {
      label: '结构 export-s2k（text）',
      body: {
        ok: true,
        format: 's2k',
        filename: 'model.s2k',
        text: new TextDecoder().decode(s2k),
        bytes: s2k.byteLength,
        stats: { members: 2 },
      },
      bytes: s2k,
      filename: 'model.s2k',
      expectPrefix: 'File model.s2k',
    },
    {
      label: '3D export-dxf（bytesBase64）',
      body: { ok: true, format: 'dxf', filename: 'model.dxf', bytesBase64: base64(dxf), bytes: dxf.byteLength },
      bytes: dxf,
      filename: 'model.dxf',
      expectPrefix: '0\nSECTION',
    },
    {
      label: '3D export-3dm（bytesBase64）',
      body: { ok: true, filename: 'model.3dm', bytesBase64: base64(threeDm), warnings: [] },
      bytes: threeDm,
      filename: 'model.3dm',
      expectPrefix: '3dm f',
    },
  ]
}

function savePath(root: string, name: string): string {
  const out = join(root, 'out')
  mkdirSync(out, { recursive: true })
  return join(out, name)
}

/* ─────────────────────────── 两态 ─────────────────────────── */

for (const entry of endpointCases()) {
  test(`${entry.label}：下载态原样返回、不写盘`, async (t) => {
    const root = tempDir(t)
    const frame = await respondExportWithSink({
      sink: undefined,
      status: 200,
      body: entry.body,
      ...(entry.body === null || typeof entry.body !== 'object' || Array.isArray(entry.body)
        ? { bytes: entry.bytes, filename: entry.filename }
        : {}),
      capabilities: capabilities([root]),
    })
    assert.equal(frame.status, 200)
    assert.equal(frame.body, entry.body, '下载态必须返回同一个响应体（不改一个字）')
  })

  test(`${entry.label}：路径态写出的字节与下载态一致`, async (t) => {
    const root = tempDir(t)
    const target = savePath(root, entry.filename)
    const frame = await respondExportWithSink({
      sink: { kind: 'path', path: target },
      status: 200,
      body: entry.body,
      ...(entry.body === null || typeof entry.body !== 'object' || Array.isArray(entry.body)
        ? { bytes: entry.bytes, filename: entry.filename }
        : {}),
      capabilities: capabilities([root]),
    })
    assert.equal(frame.status, 200)
    const body = frame.body as Record<string, unknown>
    assert.equal(body['ok'], true)
    assert.equal(body['savedPath'], target)
    assert.equal(body['bytes'], entry.bytes.byteLength)
    assert.equal(body['filename'], entry.filename)
    // 路径写盘的内容 = 下载态会拿到的字节（逐字节）。
    assert.deepEqual([...readFileSync(target)], [...entry.bytes])
    // 内容开头（CSV 表头 / DXF 段 / S2K 头）也对得上。
    assert.ok(
      new TextDecoder('utf-8', { ignoreBOM: true }).decode(entry.bytes).startsWith(entry.expectPrefix),
    )
    // 端点自己的统计字段保留（对话框成功摘要要用）。
    if (entry.body !== null && typeof entry.body === 'object' && 'stats' in entry.body) {
      assert.deepEqual(body['stats'], (entry.body as Record<string, unknown>)['stats'])
    }
  })

  test(`${entry.label}：导出失败不写盘，错误帧原样返回`, async (t) => {
    const root = tempDir(t)
    const target = savePath(root, entry.filename)
    const failure = {
      ok: false,
      error: { code: 'no-result', message: '还没有求解结果', field: 'case' },
    }
    const frame = await respondExportWithSink({
      sink: { kind: 'path', path: target },
      status: 409,
      body: failure,
      capabilities: capabilities([root]),
    })
    assert.equal(frame.status, 409)
    assert.equal(frame.body, failure)
    assert.throws(() => readFileSync(target), /ENOENT/u)
  })
}

/* ─────────────────────────── 通用边界 ─────────────────────────── */

test('respondExportWithSink：localFiles=false → 403 local-files-unavailable；越界 → 403', async (t) => {
  const root = tempDir(t)
  const target = savePath(root, 'model.dxf')

  const disabled = await respondExportWithSink({
    sink: { kind: 'path', path: target },
    status: 200,
    body: { ok: true, bytesBase64: base64(encoder.encode('x')) },
    capabilities: capabilities([]),
  })
  assert.equal(disabled.status, 403)
  assert.equal((disabled.body as any).error.code, 'local-files-unavailable')

  const outsideRoot = tempDir(t, 'bio-export-target-other-')
  const outsideTarget = join(outsideRoot, 'x.dxf')
  const outside = await respondExportWithSink({
    sink: { kind: 'path', path: outsideTarget },
    status: 200,
    body: { ok: true, bytesBase64: base64(encoder.encode('x')) },
    capabilities: capabilities([root]),
  })
  assert.equal(outside.status, 403)
  assert.equal((outside.body as any).error.code, 'file-path-outside-roots')
  assert.throws(() => readFileSync(outsideTarget), /ENOENT/u)
})

test('respondExportWithSink：sink=download 与缺省同一条路径（原响应）', async (t) => {
  const root = tempDir(t)
  const body = { ok: true, filename: 'model.dxf', bytesBase64: base64(encoder.encode('x')) }
  const frame = await respondExportWithSink({
    sink: { kind: 'download' },
    status: 200,
    body,
    capabilities: capabilities([root]),
  })
  assert.equal(frame.body, body)
})

test('respondExportWithSink：响应缺 bytesBase64/text → 500 file-write-failed（不写空文件）', async (t) => {
  const root = tempDir(t)
  const target = savePath(root, 'model.dxf')
  const frame = await respondExportWithSink({
    sink: { kind: 'path', path: target },
    status: 200,
    body: { ok: true, filename: 'model.dxf' },
    capabilities: capabilities([root]),
  })
  assert.equal(frame.status, 500)
  assert.equal((frame.body as any).error.code, 'file-write-failed')
  assert.throws(() => readFileSync(target), /ENOENT/u)
})

test('exportArtifactOf：bytesBase64 优先、其次 text；都没有返回 undefined', () => {
  const fromBase64 = exportArtifactOf({
    filename: 'model.dxf',
    bytesBase64: base64(encoder.encode('DXF')),
  })
  assert.equal(new TextDecoder().decode(fromBase64?.bytes), 'DXF')
  assert.equal(fromBase64?.filename, 'model.dxf')

  const fromText = exportArtifactOf({ filename: 'model.s2k', text: 'FILE' })
  assert.equal(new TextDecoder().decode(fromText?.bytes), 'FILE')

  assert.equal(exportArtifactOf({ ok: true }), undefined)
  assert.equal(exportArtifactOf(null), undefined)
})

/**
 * M2：2D 图纸（`/api/draft/save` / `save-as`）的 path 目标。
 *
 * 路由把 `host.ctx.cad.save()` 的同一份 DXF 字节交给本函数：下载态响应是
 * `{bytes, data:<base64>}`，路径态写出的必须就是这份 `data` 解码后的字节。
 */
test('2D 图纸 save-as：path 写盘字节与 download 字节逐字节一致，且文件头是 0\\nSECTION', async (t) => {
  const root = tempDir(t, 'bio-draft-save-target-')
  const dxf = encoder.encode('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n')
  const downloadBody = {
    name: 'drawing.dxf',
    bytes: dxf.byteLength,
    elapsedMs: 3,
    data: base64(dxf),
  }
  const downloadFrame = await respondExportWithSink({
    sink: { kind: 'download' },
    status: 200,
    body: downloadBody,
    bytes: dxf,
    filename: 'drawing.dxf',
    capabilities: capabilities([root]),
  })
  assert.equal(downloadFrame.body, downloadBody, '下载态原响应不变（data 仍是 base64）')

  const target = savePath(root, 'drawing.dxf')
  const pathFrame = await respondExportWithSink({
    sink: { kind: 'path', path: target },
    status: 200,
    body: { name: 'drawing.dxf', bytes: dxf.byteLength, elapsedMs: 3 },
    bytes: dxf,
    filename: 'drawing.dxf',
    capabilities: capabilities([root]),
  })
  assert.equal(pathFrame.status, 200)
  assert.equal((pathFrame.body as { savedPath: string }).savedPath, target)
  const written = readFileSync(target)
  assert.equal(Buffer.compare(written, Buffer.from(dxf)), 0, '写盘 = 下载字节')
  assert.equal(written.toString('utf8').startsWith('0\nSECTION'), true, 'DXF 文件头')
})
