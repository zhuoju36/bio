/**
 * 上传 IFC 落地（BIM 查看套件 M4）：内容寻址、文件名安全化、幂等复用。
 *
 * 夹具全在系统临时目录里创建，测试结束删除。
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { IFC_UPLOAD_DIR, persistUploadedIfc, safeUploadBaseName } from './bim-upload.ts'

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

test('persistUploadedIfc：内容寻址落盘，同内容重复上传幂等，不同文件名各自一份', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bim-upload-'))
  try {
    const bytes = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nENDSEC;')
    const first = await persistUploadedIfc({ dataDir: dir, name: '建筑.ifc', bytes })
    assert.equal(first.name, '建筑.ifc')
    assert.equal(
      first.path,
      join(dir, IFC_UPLOAD_DIR, `${sha256(bytes)}-建筑.ifc`),
      '文件名 = sha256 + 安全化后的原始名',
    )
    assert.deepEqual(new Uint8Array(readFileSync(first.path)), bytes)

    // 同内容、同文件名：复用同一路径，不重新写。
    const before = statSync(first.path).mtimeMs
    const again = await persistUploadedIfc({ dataDir: dir, name: '建筑.ifc', bytes })
    assert.equal(again.path, first.path)
    assert.equal(statSync(first.path).mtimeMs, before)

    // 同内容、不同显示文件名：按文件名另存一份；目录里不应留下临时文件。
    const second = await persistUploadedIfc({ dataDir: dir, name: '结构.IFC', bytes })
    assert.notEqual(second.path, first.path)
    assert.equal(readdirSync(join(dir, IFC_UPLOAD_DIR)).length, 2)
    assert.equal(readdirSync(join(dir, IFC_UPLOAD_DIR)).some((name) => name.includes('.tmp-')), false)

    // 上传名带路径 / 目录穿越：只保留 basename，不能借它写出上传目录。
    const escaped = await persistUploadedIfc({ dataDir: dir, name: '../../逃逸.ifc', bytes })
    assert.equal(escaped.path.startsWith(join(dir, IFC_UPLOAD_DIR) + '/'), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
