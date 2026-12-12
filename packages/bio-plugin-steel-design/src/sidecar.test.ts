/**
 * sidecar 持久化单测：保存/重开/版本/校验/坏文件不抛。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { defaultPreferences } from './preferences.ts'
import {
  STEEL_SIDECAR_DIR,
  emptySidecar,
  readSidecar,
  sidecarPath,
  validateSidecar,
  writeSidecar,
} from './sidecar.ts'
import { STEEL_SIDECAR_VERSION } from './types.ts'

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'bio-steel-sidecar-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('sidecar：缺文件 = 默认值 + exists=false（不是错误）', () => {
  const { dir, cleanup } = tempDir()
  try {
    const read = readSidecar('doc-a', { dataDir: dir })
    assert.equal(read.exists, false)
    assert.deepEqual(read.issues, [])
    assert.deepEqual(read.sidecar.preferences, defaultPreferences())
    assert.equal(read.sidecar.documentGuid, 'doc-a')
  } finally {
    cleanup()
  }
})

test('sidecar：保存 / 重开逐字段一致（首选项 + 设计组 + 构件覆盖）', () => {
  const { dir, cleanup } = tempDir()
  try {
    const state = emptySidecar('doc-a')
    const preferences = { ...state.preferences, defaultKx: 1.2, dcLimit: 0.95, highRise: true }
    const saved = writeSidecar(
      {
        ...state,
        preferences,
        groups: [
          {
            id: 'g1',
            name: '首层柱',
            memberIds: [1, 2],
            overrides: { '1': { Kx: 2, sectionClass: 'S3' } },
          },
        ],
        memberOverrides: { '2': { Cb: 1.1, Lx: 3.5 } },
      },
      { dataDir: dir },
    )
    assert.equal(saved.formatVersion, STEEL_SIDECAR_VERSION)
    const read = readSidecar('doc-a', { dataDir: dir })
    assert.equal(read.exists, true)
    assert.deepEqual(read.issues, [])
    assert.deepEqual(read.sidecar.preferences, preferences)
    assert.deepEqual(read.sidecar.groups, saved.groups)
    assert.deepEqual(read.sidecar.memberOverrides, saved.memberOverrides)
    // 文件是普通 JSON（人可读、可 diff）。
    const text = readFileSync(sidecarPath(dir, 'doc-a'), 'utf8')
    assert.match(text, /"formatVersion": 1/)
    assert.match(text, /"defaultKx": 1.2/)
  } finally {
    cleanup()
  }
})

test('sidecar：坏 JSON / 版本不符 / guid 不匹配 → 默认值 + 问题清单，不抛异常', () => {
  const { dir, cleanup } = tempDir()
  try {
    mkdirSync(join(dir, 'steel-design'), { recursive: true })
    writeFileSync(sidecarPath(dir, 'bad-json'), '{ not json')
    const badJson = readSidecar('bad-json', { dataDir: dir })
    assert.equal(badJson.exists, true)
    assert.ok(badJson.issues.length > 0)
    assert.deepEqual(badJson.sidecar.preferences, defaultPreferences())

    writeFileSync(
      sidecarPath(dir, 'bad-version'),
      JSON.stringify({ ...emptySidecar('bad-version'), formatVersion: 999 }),
    )
    const badVersion = readSidecar('bad-version', { dataDir: dir })
    assert.ok(badVersion.issues.some((issue) => /formatVersion/.test(issue)))

    writeFileSync(
      sidecarPath(dir, 'wrong-guid'),
      JSON.stringify({ ...emptySidecar('doc-other'), preferences: { ...defaultPreferences(), defaultKx: 5 } }),
    )
    const wrongGuid = readSidecar('wrong-guid', { dataDir: dir })
    assert.ok(wrongGuid.issues.some((issue) => /documentGuid/.test(issue)))
    assert.equal(wrongGuid.sidecar.documentGuid, 'wrong-guid')
    // 不把别的项目参数套过来
    assert.equal(wrongGuid.sidecar.preferences.defaultKx, 1)
  } finally {
    cleanup()
  }
})

test('sidecar 校验：畸形首选项/设计组/覆盖项逐个回退并报问题', () => {
  const value = {
    formatVersion: STEEL_SIDECAR_VERSION,
    documentGuid: 'doc',
    preferences: { ...defaultPreferences(), defaultKx: Number.NaN, dcLimit: 2, sectionClass: 'S9' },
    groups: [
      { id: 'g1', name: 'A', memberIds: [1, -2, 'x'], overrides: { abc: { Kx: 1 } } },
      { id: '', name: 'bad', memberIds: [] },
    ],
    memberOverrides: { '1': { Kx: -1, Cb: 1 } },
    updatedAt: 'not-a-date',
  }
  const validated = validateSidecar(value, 'doc')
  assert.ok(validated.issues.length >= 4)
  const preferences = validated.sidecar.preferences
  assert.equal(preferences.defaultKx, 1)
  assert.equal(preferences.dcLimit, 1)
  assert.equal(preferences.sectionClass, 'auto')
  assert.equal(validated.sidecar.groups.length, 1)
  assert.deepEqual(validated.sidecar.groups[0]?.memberIds, [1])
  assert.deepEqual(validated.sidecar.memberOverrides['1'], { Cb: 1 })
})

test('sidecar 路径：guid 中的不安全字符被替换，仍在 steel-design 目录下', () => {
  const path = sidecarPath('/tmp/bio-data', 'a/b..c')
  // 目录用 join 拼、分隔符随主机：断言目录结构本身，不把 `/steel-design/` 的
  // 正斜杠写死（Windows 上是 `\steel-design\`）。
  assert.equal(dirname(path), join('/tmp/bio-data', STEEL_SIDECAR_DIR))
  assert.match(path, /a_b__c\.json$/)
})
