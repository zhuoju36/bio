import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { createHost } from './host.ts'
import {
  ARCH_IFC_PROFILE,
  PLATFORM_IFC_PROFILES,
  STRUCT_IFC_PROFILE,
  createIfcProfileRegistry,
  createPlatformIfcProfileRegistrations,
  createPlatformIfcProfileSetup,
} from './ifc-profiles.ts'
import {
  IDS_BASE_DIR_ENV,
  IDS_VALIDATOR_ARGS_ENV,
  IDS_VALIDATOR_COMMAND_ENV,
  createExternalIdsValidator,
} from './ids-validator.ts'

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-profiles-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('平台 profile：struct 与 arch 使用约定的 schemas/ids 路径与字段', () => {
  assert.deepEqual(PLATFORM_IFC_PROFILES.map((profile) => profile.id), ['struct', 'arch'])

  assert.equal(STRUCT_IFC_PROFILE.id, 'struct')
  assert.equal(STRUCT_IFC_PROFILE.discipline, 'struct')
  assert.equal(STRUCT_IFC_PROFILE.ids, 'schemas/ids/struct.ids')
  assert.equal(STRUCT_IFC_PROFILE.ifcSchema, 'IFC4')
  assert.equal(STRUCT_IFC_PROFILE.version, '1.0.0')

  assert.equal(ARCH_IFC_PROFILE.id, 'arch')
  assert.equal(ARCH_IFC_PROFILE.discipline, 'arch')
  assert.equal(ARCH_IFC_PROFILE.ids, 'schemas/ids/arch.ids')
  assert.equal(ARCH_IFC_PROFILE.ifcSchema, 'IFC4')
  assert.equal(ARCH_IFC_PROFILE.version, '1.0.0')

  for (const profile of PLATFORM_IFC_PROFILES) {
    assert.equal(profile.ids, `schemas/ids/${profile.id}.ids`)
  }
})

test('createPlatformIfcProfileRegistrations：未注入校验器时不带 validator，注入时共用', () => {
  const withoutValidator = createPlatformIfcProfileRegistrations()
  assert.deepEqual(
    withoutValidator.map((registration) => registration.profile.id),
    ['struct', 'arch'],
  )
  for (const registration of withoutValidator) {
    assert.equal(registration.validator, undefined)
  }

  const validator = () => ({ profileId: 'struct', ok: true, errors: [], warnings: [] })
  const withValidator = createPlatformIfcProfileRegistrations({ validator })
  for (const registration of withValidator) {
    assert.equal(registration.validator, validator)
  }
})

test('Host 注入平台 profile：未注入校验器时 fail-closed', async () => {
  const host = createHost({ ifcProfiles: createPlatformIfcProfileRegistrations() })
  await host.start()
  try {
    assert.equal(host.bio.profiles.find('struct')?.ids, 'schemas/ids/struct.ids')
    assert.equal(host.bio.profiles.find('arch')?.discipline, 'arch')

    for (const profileId of ['struct', 'arch']) {
      const report = host.bio.profiles.validate(new Uint8Array([1, 2, 3]), profileId)
      assert.equal(report.ok, false, `${profileId} 未注入校验器时不得通过`)
      assert.match(report.errors[0] ?? '', /未注册校验器/)
    }
  } finally {
    await host.stop()
  }
})

test('Host 注入平台 profile：缺少对应的 .ids 文件时显式失败而不是静默通过', async (t) => {
  const dir = tempDir(t)
  const validator = createExternalIdsValidator({
    command: `bio-ids-command-that-does-not-exist-${process.pid}-${Date.now()}`,
    args: ['{ifc}', '{ids}'],
    baseDir: dir,
    timeoutMs: 10_000,
  })
  const host = createHost({
    ifcProfiles: createPlatformIfcProfileRegistrations({ validator }),
  })
  await host.start()
  try {
    const report = host.bio.profiles.validate(new Uint8Array([1, 2, 3]), 'struct')
    assert.equal(report.ok, false)
    assert.match(report.errors[0] ?? '', /IDS 文件不存在/)
    assert.match(report.errors[0] ?? '', /schemas[/\\]ids[/\\]struct\.ids$/)
  } finally {
    await host.stop()
  }
})

test('createPlatformIfcProfileSetup：未配置不启用校验器且保持 fail-closed', () => {
  const setup = createPlatformIfcProfileSetup({})
  assert.equal(setup.validatorEnabled, false)
  assert.equal(setup.configError, undefined)
  assert.equal(setup.registrations.length, 2)
  assert.ok(setup.registrations.every((registration) => registration.validator === undefined))

  const registry = createIfcProfileRegistry(setup.registrations)
  const report = registry.validate(new Uint8Array(), 'struct')
  assert.equal(report.ok, false)
  assert.match(report.errors[0] ?? '', /未注册校验器/)
})

test('createPlatformIfcProfileSetup：配置有效时注入外部校验器', () => {
  const setup = createPlatformIfcProfileSetup({
    [IDS_VALIDATOR_COMMAND_ENV]: process.execPath,
    [IDS_BASE_DIR_ENV]: '/tmp/bio-ids-test',
  })
  assert.equal(setup.validatorEnabled, true)
  assert.equal(setup.configError, undefined)
  assert.equal(setup.registrations.length, 2)
  assert.ok(
    setup.registrations.every((registration) => typeof registration.validator === 'function'),
  )
})

test('createPlatformIfcProfileSetup：配置非法时返回原因且不注入校验器', () => {
  const setup = createPlatformIfcProfileSetup({
    [IDS_VALIDATOR_COMMAND_ENV]: 'python3',
    [IDS_VALIDATOR_ARGS_ENV]: '这不是 JSON',
  })
  assert.equal(setup.validatorEnabled, false)
  assert.match(setup.configError ?? '', /BIO_IDS_VALIDATOR_ARGS/)
  assert.match(setup.configError ?? '', /JSON 字符串数组/)
  assert.ok(setup.registrations.every((registration) => registration.validator === undefined))
})
