import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { PROFILES } from './profiles.ts'
import { loadInstalledSuites, mergeProfilesWithInstalledSuites } from './user-suites.ts'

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
