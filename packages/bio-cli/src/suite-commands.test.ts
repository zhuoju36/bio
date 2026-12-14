import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseSuiteArgs, runSuiteCommand } from './suite-commands.ts'

test('parseSuiteArgs: parses --suites-dir and suite subcommands', () => {
  const help = parseSuiteArgs([])
  assert.equal(help.ok, true)
  if (help.ok) assert.equal(help.args.showHelp, true)

  const install = parseSuiteArgs(['install', './my-suite', '--suites-dir', '/tmp/s', '--json'])
  assert.equal(install.ok, true)
  if (install.ok) {
    assert.equal(install.args.action, 'install')
    assert.equal(install.args.target, './my-suite')
    assert.equal(install.args.pluginsDir, '/tmp/s')
    assert.equal(install.args.json, true)
  }

  const missing = parseSuiteArgs(['install'])
  assert.equal(missing.ok, false)
})

test('runSuiteCommand: install local drop-in suite, list, and remove', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-cli-suite-'))
  const suitesDir = join(root, 'suites')
  const sourceSuiteDir = join(root, 'source-suite')
  try {
    mkdirSync(sourceSuiteDir, { recursive: true })
    writeFileSync(join(sourceSuiteDir, 'entry.js'), 'export default class {}\n', 'utf8')
    writeFileSync(
      join(sourceSuiteDir, 'bundle.json'),
      JSON.stringify({
        schemaVersion: 1,
        kind: 'base',
        id: 'landscape-scheme',
        name: '景观方案',
        version: '0.1.0',
        publisher: { id: 'community' },
        layers: [
          {
            bundle: 'landscape-scheme',
            manifests: [{ id: 'plugin-landscape', entry: './entry.js' }],
          },
        ],
      }),
      'utf8',
    )

    const outLines: string[] = []
    const errLines: string[] = []
    const installCode = await runSuiteCommand(['install', sourceSuiteDir, '--json'], '0.1.1', {
      pluginsDir: suitesDir,
      out: (line) => outLines.push(line),
      err: (line) => errLines.push(line),
    })
    assert.equal(installCode, 0, errLines.join('\n'))
    const installJson = JSON.parse(outLines.join('\n')) as { ok: boolean }
    assert.equal(installJson.ok, true)

    outLines.length = 0
    const listCode = await runSuiteCommand(['list', '--json'], '0.1.1', {
      pluginsDir: suitesDir,
      out: (line) => outLines.push(line),
      err: (line) => errLines.push(line),
    })
    assert.equal(listCode, 0)
    const listJson = JSON.parse(outLines.join('\n')) as {
      ok: boolean
      plugins: Array<{ manifest: { id: string } }>
    }
    assert.equal(listJson.ok, true)
    assert.equal(listJson.plugins[0]?.manifest.id, 'landscape-scheme')

    outLines.length = 0
    const removeCode = await runSuiteCommand(['remove', 'landscape-scheme', '--json'], '0.1.1', {
      pluginsDir: suitesDir,
      out: (line) => outLines.push(line),
      err: (line) => errLines.push(line),
    })
    assert.equal(removeCode, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
