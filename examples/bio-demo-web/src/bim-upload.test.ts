/**
 * 上传 IFC 落地（BIM 查看工作台 M4；ADR-0083 Batch 2 加固）：
 * 内容寻址 `<sha256>.ifc`、文件名安全化、跨显示名去重、残留临时文件清理、目录配额与写入路径安全边界。
 *
 * 夹具全在系统临时目录里创建，测试结束删除。
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  IFC_UPLOAD_DIR,
  cleanupStaleIfcUploadTemps,
  persistUploadedIfc,
  safeUploadBaseName,
} from './bim-upload.ts'
import { checkLocalFilePath, checkLocalWritePath } from './file-source.ts'
import type { FileCapabilities } from './file-source.ts'

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

test('safeUploadBaseName：只取 basename、去控制字符、保留扩展名并限长', () => {
  assert.equal(safeUploadBaseName('/home/user/建筑.ifc'), '建筑.ifc')
  assert.equal(safeUploadBaseName('C:\\temp\\路桥.ifc'), '路桥.ifc')
  assert.equal(safeUploadBaseName('a\u0000b\u001f.ifc'), 'ab.ifc')
  assert.equal(safeUploadBaseName(''), 'upload.ifc')
  assert.equal(safeUploadBaseName(undefined, '自定义.ifc'), '自定义.ifc')
  const long = safeUploadBaseName(`${'长'.repeat(300)}.ifc`)
  assert.equal(long.endsWith('.ifc'), true, '截断后仍保留扩展名')
  assert.ok(long.length <= 120)
})

test('persistUploadedIfc：按 <sha256>.ifc 去重落盘，同内容不同显示名共享单份 blob，清理临时文件与配额淘汰（ADR-0083 P1-5）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-upload-'))
  try {
    const bytes = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nENDSEC;')
    const first = await persistUploadedIfc({ dataDir: dir, name: '建筑.ifc', bytes })
    assert.equal(first.name, '建筑.ifc')
    assert.equal(first.created, true)
    assert.equal(
      first.path,
      join(dir, IFC_UPLOAD_DIR, `${sha256(bytes)}.ifc`),
      '落盘文件名应为 <sha256>.ifc，显示名仅存元数据',
    )
    assert.deepEqual(new Uint8Array(readFileSync(first.path)), bytes)

    // 同内容、同显示名：幂等复用且 created=false，不重写 mtime。
    const before = statSync(first.path).mtimeMs
    const again = await persistUploadedIfc({ dataDir: dir, name: '建筑.ifc', bytes })
    assert.equal(again.path, first.path)
    assert.equal(again.created, false)
    assert.equal(statSync(first.path).mtimeMs, before)

    // 同内容、不同显示名：共享同一 blob，避免磁盘重复副本。
    const second = await persistUploadedIfc({ dataDir: dir, name: '结构.IFC', bytes })
    assert.equal(second.path, first.path)
    assert.equal(second.name, '结构.IFC')
    assert.equal(second.created, false)
    assert.equal(readdirSync(join(dir, IFC_UPLOAD_DIR)).length, 1)

    // 带路径穿越的显示名：只保留安全 basename，绝不逃出上传目录。
    const escaped = await persistUploadedIfc({ dataDir: dir, name: '../../逃逸.ifc', bytes })
    assert.equal(escaped.name, '逃逸.ifc')
    assert.equal(escaped.path, first.path)

    // 残留 .tmp-* 清理
    writeFileSync(join(dir, IFC_UPLOAD_DIR, 'stale.ifc.tmp-1-abc'), 'partial', 'utf8')
    const removed = await cleanupStaleIfcUploadTemps(dir)
    assert.equal(removed, 1)
    assert.equal(readdirSync(join(dir, IFC_UPLOAD_DIR)).some((n) => n.includes('.tmp-')), false)

    // 目录配额淘汰：写入更大的新文件且配额仅够存一份时淘汰旧文件，保留刚写入的新文件。
    await new Promise((r) => setTimeout(r, 15))
    const bytes2 = new TextEncoder().encode('ISO-10303-21;\nHEADER;SECOND_FILE;\nENDSEC;')
    const newer = await persistUploadedIfc({
      dataDir: dir,
      name: '新文件.ifc',
      bytes: bytes2,
      maxDirBytes: bytes2.byteLength + 2,
    })
    assert.equal(newer.created, true)
    assert.deepEqual(readdirSync(join(dir, IFC_UPLOAD_DIR)), [`${sha256(bytes2)}.ifc`])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checkLocalWritePath 与 checkLocalFilePath：执行 localFiles、roots、maxBytes 与符号链接拒绝（ADR-0083 P0-4 / P1-4）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-bim-io-guard-'))
  const allowedDir = join(root, 'allowed')
  const outsideDir = join(root, 'outside')
  mkdirSync(allowedDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  try {
    const outsideFile = join(outsideDir, 'secret.json')
    writeFileSync(outsideFile, '{}', 'utf8')
    const symlinkTarget = join(allowedDir, 'link.biobim.json')
    symlinkSync(outsideFile, symlinkTarget)
    const allowedFile = join(allowedDir, 'model.ifc')
    writeFileSync(allowedFile, '1234567890', 'utf8')

    const webCaps: FileCapabilities = {
      upload: true,
      localFiles: false,
      serverFiles: false,
      roots: [],
      maxUploadBytes: 5,
    }
    const desktopCaps: FileCapabilities = {
      upload: true,
      localFiles: true,
      serverFiles: false,
      roots: [allowedDir],
      maxUploadBytes: 5,
    }

    // localFiles=false 必须拒绝写入
    const webWrite = await checkLocalWritePath(join(allowedDir, 'a.biobim.json'), {
      capabilities: webCaps,
    })
    assert.equal(webWrite.ok, false)
    if (!webWrite.ok) {
      assert.equal(webWrite.error.status, 403)
      assert.equal(webWrite.error.code, 'local-files-unavailable')
    }

    // 根外路径与符号链接目标必须拒绝写入
    const outWrite = await checkLocalWritePath(outsideFile, { capabilities: desktopCaps })
    assert.equal(outWrite.ok, false)
    if (!outWrite.ok) assert.equal(outWrite.error.code, 'file-path-outside-roots')

    const symWrite = await checkLocalWritePath(symlinkTarget, { capabilities: desktopCaps })
    assert.equal(symWrite.ok, false)
    if (!symWrite.ok) assert.equal(symWrite.error.code, 'file-path-outside-roots')

    // 合法路径通过写入校验
    const okWrite = await checkLocalWritePath(join(allowedDir, 'ok.biobim.json'), {
      capabilities: desktopCaps,
    })
    assert.equal(okWrite.ok, true)

    // checkLocalFilePath 支持自定义 maxBytes（本机大 IFC 不被 maxUploadBytes 截断）
    const capped = await checkLocalFilePath(allowedFile, { capabilities: desktopCaps })
    assert.equal(capped.valid, false)
    if (!capped.valid) assert.equal(capped.code, 'file-too-large')

    const uncapped = await checkLocalFilePath(allowedFile, {
      capabilities: desktopCaps,
      maxBytes: 1024,
    })
    assert.equal(uncapped.valid, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
