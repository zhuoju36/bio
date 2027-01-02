import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { resetI18n } from '@building-in-one/bio-i18n'

import { pvStudyMessages } from '../messages.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_DIR = join(HERE, '..')

test('pv-study 词条：zh-CN / en-US 成对，静态 t() 键都在 catalog', () => {
  const zh = Object.keys(pvStudyMessages['zh-CN']).sort()
  const en = Object.keys(pvStudyMessages['en-US']).sort()
  assert.deepEqual(zh, en)
  for (const key of zh) {
    assert.ok(pvStudyMessages['zh-CN'][key].trim() !== '')
    assert.ok(pvStudyMessages['en-US'][key].trim() !== '')
  }
  const source = readdirSync(CLIENT_DIR)
    .filter((name) => name.endsWith('.js') && name !== 'messages.js')
    .map((name) => readFileSync(join(CLIENT_DIR, name), 'utf8'))
    .join('\n')
  const used = [...new Set([...source.matchAll(/\bt\('([^']+)'/g)].map((match) => match[1]))]
  for (const key of used) {
    const own = key.startsWith('pv.study.')
    if (own) assert.ok(zh.includes(key), `缺少词条：${key}`)
  }
  resetI18n()
})
