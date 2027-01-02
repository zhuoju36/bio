import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { getLocale, registerCatalog, resetI18n, setLocale, t } from '@building-in-one/bio-i18n'

import { pvLayoutMessages } from '../messages.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_DIR = join(HERE, '..')

function keysOf(dictionary) {
  return Object.keys(dictionary).sort()
}

test('pv-layout 词条：zh-CN / en-US 成对，静态 t() 键都在 catalog', async () => {
  const { pvLayoutMessages } = await import('../messages.js')
  const zh = keysOf(pvLayoutMessages['zh-CN'])
  const en = keysOf(pvLayoutMessages['en-US'])
  assert.deepEqual(zh, en)
  for (const key of zh) {
    assert.equal(typeof pvLayoutMessages['zh-CN'][key], 'string')
    assert.notEqual(pvLayoutMessages['zh-CN'][key].trim(), '')
    assert.equal(typeof pvLayoutMessages['en-US'][key], 'string')
    assert.notEqual(pvLayoutMessages['en-US'][key].trim(), '')
  }
  const source = readdirSync(CLIENT_DIR)
    .filter((name) => name.endsWith('.js') && name !== 'messages.js')
    .map((name) => readFileSync(join(CLIENT_DIR, name), 'utf8'))
    .join('\n')
  const used = [...new Set([...source.matchAll(/\bt\('([^']+)'/g)].map((match) => match[1]))]
  for (const key of used) {
    assert.ok(zh.includes(key), `缺少词条：${key}`)
  }
})

test('pv-layout 切到 en-US 后页签与命令标题变化', async () => {
  resetI18n()
  registerCatalog('pv-layout', pvLayoutMessages)
  const { default: plugin } = await import('../index.js')
  const tabs = []
  const commands = []
  const panel = []
  const api = {
    shell: { openPanel: () => {} },
    registerPanel: (value) => {
      panel.push(value)
      return () => {}
    },
    registerRibbonTab: (value) => {
      tabs.push(value)
      return () => {}
    },
    registerRibbonCommand: (value) => {
      commands.push(value)
      return () => {}
    },
    viewport: null,
    services: null,
    tools: null,
    notify: () => {},
  }
  const dispose = plugin.apply(api)
  assert.equal(typeof dispose, 'function')
  setLocale('en-US')
  assert.equal(t('pv.tab.title'), 'PV')
  assert.match(String(commands.find((item) => item.id === 'pv.project.new')?.title?.()), /New project/u)
  assert.equal(String(tabs[0]?.title?.()), 'PV')
  setLocale('zh-CN')
  assert.equal(String(commands.find((item) => item.id === 'pv.project.new')?.title?.()), '新建项目')
  assert.notEqual(getLocale(), 'en-US')
  resetI18n()
})
