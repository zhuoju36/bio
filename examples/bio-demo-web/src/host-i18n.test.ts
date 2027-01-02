/**
 * 宿主 public 模块的 catalog 成对约束。
 *
 * 中文默认语言下漏英文会静默回退成中文，肉眼不容易发现；这里逐条检查：
 *  - 每个 key 在 zh-CN 与 en-US 都存在；
 *  - en-US 文案里不再残留中文；
 *  - 两侧的 `{placeholder}` 集合一致（少一个占位符英文就会丢信息）。
 *
 * 行为测试（切 locale 后真正渲染出什么）在各模块自己的测试里。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale, t } from '@building-in-one/bio-i18n'

import { HOST_MESSAGES } from '../public/host-messages.js'
import { FILE_DROP_MESSAGES } from '../public/file-drop.js'
import { FILE_IO_MESSAGES } from '../public/file-io-client.js'
import { FILE_ACTIONS_MESSAGES } from '../public/new-project.js'
import { SETTINGS_SECTIONS_MESSAGES } from '../public/settings-sections.js'
import { CONFIG_TEXT_MESSAGES } from '../public/settings-config-text.js'
import { STRUCT_BRIDGE_MESSAGES } from '../public/struct-workbench-bridge.js'
import { WORKSPACE_STATUS_MESSAGES } from '../public/struct-workspace-open.js'
import { WORKSPACE_ROOTS_MESSAGES } from '../public/workspace-roots.js'

const CHINESE = /[\u4e00-\u9fff]/u

const catalogs: ReadonlyArray<{
  readonly name: string
  readonly messages: Record<string, Record<string, string>>
}> = [
  { name: 'demo-host', messages: HOST_MESSAGES },
  { name: 'demo-file-drop', messages: FILE_DROP_MESSAGES },
  { name: 'demo-file-io', messages: FILE_IO_MESSAGES },
  { name: 'demo-file-actions', messages: FILE_ACTIONS_MESSAGES },
  { name: 'demo-settings-sections', messages: SETTINGS_SECTIONS_MESSAGES },
  { name: 'demo-settings-config-text', messages: CONFIG_TEXT_MESSAGES },
  { name: 'demo-struct-bridge', messages: STRUCT_BRIDGE_MESSAGES },
  { name: 'demo-workspace-open', messages: WORKSPACE_STATUS_MESSAGES },
  { name: 'demo-workspace-roots', messages: WORKSPACE_ROOTS_MESSAGES },
]

const placeholdersOf = (message: string): string[] =>
  [...message.matchAll(/\{([^}]+)\}/gu)].map((match) => match[1] ?? '').sort()

for (const { name, messages } of catalogs) {
  test(`${name}：zh-CN / en-US 逐 key 成对且占位符一致`, () => {
    const zh = messages['zh-CN'] ?? {}
    const en = messages['en-US'] ?? {}
    assert.deepEqual(
      Object.keys(en).sort(),
      Object.keys(zh).sort(),
      '中英 catalog 的 key 集合必须完全一致',
    )
    for (const key of Object.keys(zh)) {
      const chinese = zh[key] ?? ''
      const english = en[key] ?? ''
      assert.notEqual(chinese.trim(), '', `${key} 的中文不能为空`)
      assert.notEqual(english.trim(), '', `${key} 的英文不能为空`)
      assert.equal(
        placeholderNames(english),
        placeholderNames(chinese),
        `${key} 的中英文占位符必须一致`,
      )
      const chineseInEnglish = english.match(/[\u4e00-\u9fff]/gu) ?? []
      assert.deepEqual(chineseInEnglish, [], `${key} 的英文里残留中文：${english}`)
    }
  })
}

function placeholderNames(message: string): string {
  return placeholdersOf(message).join(',')
}

test('桌面更新不支持的三种原因都有自然英文（不再回退中文）', () => {
  const en: Readonly<Record<string, string>> = SETTINGS_SECTIONS_MESSAGES['en-US']
  for (const key of [
    'demo.settings.updates.desktopUnsupportedPortable',
    'demo.settings.updates.desktopUnsupportedUnsignedMac',
    'demo.settings.updates.desktopUnsupportedInvalidConfig',
  ]) {
    const message = en[key] ?? ''
    assert.notEqual(message, '', `${key} 缺少英文`)
    assert.doesNotMatch(message, CHINESE)
    assert.match(message, /release page|update source/u)
  }
})

test('宿主 catalog 已接线：t() 在英文与中文 locale 下返回对应文案', () => {
  setLocale('en-US')
  try {
    assert.equal(t('host.legal.title'), 'Legal notice')
    assert.equal(t('host.file.pick-title'), 'Choose a file')
    assert.equal(
      t('host.drop.unsupported', { name: 'a.dxf' }),
      'The current workbench cannot open the dropped file "a.dxf"; use File → Open instead.',
    )
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(t('host.legal.title'), '法律声明')
  assert.equal(t('host.file.path-required'), '请输入本机文件的绝对路径。')
})
