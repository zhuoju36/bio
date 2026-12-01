import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  CONCRETE_SIDECAR_DIR,
  emptySidecar,
  readSidecar,
  sidecarFileName,
  sidecarPath,
  validateSidecar,
  writeSidecar,
} from './sidecar.ts'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'bio-concrete-sidecar-'))
}

test('sidecarFileName：guid 只做文件名安全化，不改大小写', () => {
  assert.equal(sidecarFileName('abc/DEF:123'), 'abc_DEF_123.json')
  assert.equal(sidecarPath('/data', 'g-1'), join('/data', CONCRETE_SIDECAR_DIR, 'g-1.json'))
})

test('缺文件 = 全默认（不是错误）', () => {
  const dir = tempDir()
  try {
    const read = readSidecar('doc-1', { dataDir: dir })
    assert.equal(read.exists, false)
    assert.deepEqual(read.issues, [])
    assert.equal(read.sidecar.documentGuid, 'doc-1')
    assert.equal(read.sidecar.preferences.concreteGrade, 'C30')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('写盘 → 读回：普通 JSON、人可读、原子替换', () => {
  const dir = tempDir()
  try {
    const sidecar = emptySidecar('doc-1')
    const written = writeSidecar(
      { ...sidecar, preferences: { ...sidecar.preferences, coverMm: 30, seismicGrade: '二级' } },
      { dataDir: dir },
      '2026-01-01T00:00:00.000Z',
    )
    assert.equal(written.updatedAt, '2026-01-01T00:00:00.000Z')
    const path = sidecarPath(dir, 'doc-1')
    const text = readFileSync(path, 'utf8')
    assert.match(text, /"coverMm": 30/)
    assert.match(text, /"seismicGrade": "二级"/)
    const read = readSidecar('doc-1', { dataDir: dir })
    assert.equal(read.exists, true)
    assert.equal(read.sidecar.preferences.coverMm, 30)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('坏 JSON / 版本不符 / guid 不符：返回默认值 + 问题，不抛', () => {
  const dir = tempDir()
  try {
    const path = sidecarPath(dir, 'doc-1')
    mkdirSync(join(dir, CONCRETE_SIDECAR_DIR), { recursive: true })
    writeFileSync(path, '{not json', 'utf8')
    const bad = readSidecar('doc-1', { dataDir: dir })
    assert.equal(bad.sidecar.preferences.concreteGrade, 'C30')
    assert.ok(bad.issues.length > 0)

    writeFileSync(path, JSON.stringify({ formatVersion: 99, documentGuid: 'doc-1' }), 'utf8')
    const version = readSidecar('doc-1', { dataDir: dir })
    assert.ok(version.issues.some((issue) => issue.includes('formatVersion')))

    const mismatched = validateSidecar(
      { formatVersion: 1, documentGuid: 'other', preferences: {}, groups: [], memberOverrides: {} },
      'doc-1',
    )
    assert.equal(mismatched.sidecar.documentGuid, 'doc-1')
    assert.ok(mismatched.issues.some((issue) => issue.includes('不一致')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('畸形 sidecar：缺字段/NaN/未知枚举仍返回可用默认值 + 问题清单', () => {
  const result = validateSidecar(
    {
      formatVersion: 1,
      documentGuid: 'doc-1',
      preferences: {
        concreteGrade: 'C999',
        coverMm: Number.NaN,
        seismicGrade: '八级',
        defaultLongitudinalRatio: -1,
      },
      groups: [{ id: '', name: '', memberIds: 'x' }, { id: 'g', name: '组', memberIds: [1], overrides: {} }],
      memberOverrides: { bad: {}, '1': { b: -1, h: 0.5 } },
    },
    'doc-1',
  )
  assert.equal(result.sidecar.preferences.concreteGrade, 'C30')
  assert.equal(result.sidecar.preferences.coverMm, 25)
  assert.equal(result.sidecar.groups.length, 1)
  assert.ok(result.issues.length > 0)
})
