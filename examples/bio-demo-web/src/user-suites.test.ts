import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { PROFILES } from './profiles.ts'
import {
  evaluateSuiteRemoval,
  filterRunnableBuiltInProfiles,
  loadInstalledSuites,
  mergeProfilesWithInstalledSuites,
} from './user-suites.ts'

function writeJson(filePath: string, data: unknown): void {
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

test('loadInstalledSuites + mergeProfilesWithInstalledSuites: discovers suite and appends dynamic profile without shadowing built-ins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-demo-suites-'))
  try {
    const suiteDir = join(dir, 'custom-hydraulics')
    mkdirSync(suiteDir, { recursive: true })
    writeFileSync(join(suiteDir, 'index.js'), 'export default class {}\n', 'utf8')
    writeJson(join(suiteDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'base',
      id: 'hydraulics',
      name: '水工设计',
      version: '0.1.0',
      publisher: { id: 'community' },
      layers: [
        {
          bundle: 'hydraulics',
          manifests: [{ id: 'plugin-hydraulics', entry: './index.js' }],
        },
      ],
    })

    const state = loadInstalledSuites({
      suitesDir: dir,
      builtInProfileIds: new Set(PROFILES.map((p) => p.id)),
      bioVersion: '0.1.1',
    })
    assert.equal(state.exists, true)
    assert.equal(state.errors.length, 0)
    assert.equal(state.profiles.length, 1)
    assert.equal(state.profiles[0]?.id, 'hydraulics')

    const merged = mergeProfilesWithInstalledSuites(PROFILES, state.profiles)
    assert.equal(merged.length, PROFILES.length + 1)
    assert.equal(merged.at(-1)?.id, 'hydraulics')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('filterRunnableBuiltInProfiles: drops unresolvable built-ins so installed suites with same id can activate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-demo-slim-suites-'))
  try {
    const runnableInEmptyRoot = filterRunnableBuiltInProfiles(PROFILES, [dir])
    assert.equal(runnableInEmptyRoot.length, 0)

    const suiteDir = join(dir, 'struct-suite')
    mkdirSync(suiteDir, { recursive: true })
    writeFileSync(join(suiteDir, 'index.js'), 'export default class {}\n', 'utf8')
    writeJson(join(suiteDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'base',
      id: 'struct',
      name: '结构设计（按需套件）',
      version: '0.1.0',
      publisher: { id: 'community' },
      layers: [
        {
          bundle: 'struct-suite',
          manifests: [{ id: 'plugin-struct-custom', entry: './index.js' }],
        },
      ],
    })

    const state = loadInstalledSuites({
      suitesDir: dir,
      builtInProfileIds: new Set(runnableInEmptyRoot.map((p) => p.id)),
      bioVersion: '0.1.1',
    })
    assert.equal(state.profiles.length, 1)
    assert.equal(state.profiles[0]?.id, 'struct')

    const merged = mergeProfilesWithInstalledSuites(runnableInEmptyRoot, state.profiles)
    assert.equal(merged.length, 1)
    assert.equal(merged[0]?.id, 'struct')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('evaluateSuiteRemoval：唯一激活套件不可移除；有其它 profile/builtin 可回退时放行', () => {
  // 当前激活的就是唯一已安装套件，且没有可运行内置 profile：必须拦截。
  const blocked = evaluateSuiteRemoval({
    activeProfileId: 'struct',
    removingProfileId: 'struct',
    builtInProfileIds: [],
    installedProfileIds: ['struct'],
  })
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.code, 'last-active-profile')
    assert.match(blocked.message, /不能移除当前激活的套件「struct」/)
    assert.match(blocked.message, /没有任何可用的 profile/)
    assert.match(blocked.message, /bio-suite-struct/)
  }

  // 还有另一个已安装套件可回退：放行，并把它列为回退候选。
  const otherSuite = evaluateSuiteRemoval({
    activeProfileId: 'modeling',
    removingProfileId: 'modeling',
    builtInProfileIds: [],
    installedProfileIds: ['struct', 'modeling'],
  })
  assert.equal(otherSuite.ok, true)
  if (otherSuite.ok) assert.deepEqual(otherSuite.fallbackProfileIds, ['struct'])

  // 内置 profile 仍可运行：即使只剩内置 profile 也允许移除激活套件。
  const builtinFallback = evaluateSuiteRemoval({
    activeProfileId: 'struct',
    removingProfileId: 'struct',
    builtInProfileIds: ['bim'],
    installedProfileIds: ['struct'],
  })
  assert.equal(builtinFallback.ok, true)
  if (builtinFallback.ok) assert.deepEqual(builtinFallback.fallbackProfileIds, ['bim'])

  // 移除非激活套件、或移除当前激活标识但该标识不是已安装套件：都不拦。
  const inactive = evaluateSuiteRemoval({
    activeProfileId: 'struct',
    removingProfileId: 'modeling',
    builtInProfileIds: [],
    installedProfileIds: ['struct', 'modeling'],
  })
  assert.equal(inactive.ok, true)
  const notInstalled = evaluateSuiteRemoval({
    activeProfileId: 'struct',
    removingProfileId: 'struct',
    builtInProfileIds: [],
    installedProfileIds: [],
  })
  assert.equal(notInstalled.ok, true)
})
