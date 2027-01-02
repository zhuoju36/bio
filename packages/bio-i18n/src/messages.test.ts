import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PLATFORM_MESSAGES } from './messages.ts'

/** 第一批平台外壳词条的完整清单（新增 key 时这里会失败，提醒同步检查机翻）。 */
const EXPECTED_KEYS = ([
  'dialog.apply',
  'dialog.cancel',
  'dialog.ok',
  'file.export',
  'file.import',
  'file.open',
  'file.save',
  'file.saveAs',
  'panel.bottom',
  'panel.left',
  'panel.ribbon',
  'panel.right',
  'ribbon.tab.analyze',
  'ribbon.tab.assign',
  'ribbon.tab.define',
  'ribbon.tab.file',
  'ribbon.tab.frames',
  'ribbon.tab.links',
  'ribbon.tab.load',
  'ribbon.tab.model',
  'ribbon.tab.nodes',
  'ribbon.tab.result',
  'ribbon.tab.solids',
  'ribbon.tab.surfaces',
  'ribbon.tab.tools',
  'ribbon.tab.view',
  'status.editOnly',
  'status.issueCount',
  'status.issueUnknown',
  'status.derived',
  'status.solveMs',
  'status.notSolved',
  'status.ready',
  'status.solved',
  'status.warnings',
  // 模型锁定（R3 状态栏）新增
  'status.modelLocked',
  // 撤销 / 重做（P81）新增：快捷键与功能区提示共用
  'status.redo',
  'status.redo.done',
  'status.redoFailed',
  'status.undo',
  'status.undo.done',
  'status.undoFailed',
  // 设置 / 外壳控件（R2 接线新增）
  'ai.placeholder',
  'dialog.close',
  'panel.collapse',
  'panel.resizeBottom',
  'panel.resizeWidth',
  'panel.resizeSection',
  'panel.toggleTitle',
  'ribbon.collapse',
  'ribbon.expand',
  'settings.empty',
  'settings.language',
  'settings.language.description',
  'settings.language.hint',
  'settings.title',
  // 设置页视觉改版（P95）：分组导航 / footer 完成
  'settings.immediate',
  'settings.done',
  'settings.nav',
  'settings.group.interface',
  'settings.group.model',
  'settings.group.plugins',
  'settings.group.pluginManagement',
  'settings.group.project',
  // 主题系统（T0–T3）：设置分区 + 命令入口
  'settings.theme',
  'settings.theme.dark',
  'settings.theme.description',
  'settings.theme.hint',
  'settings.theme.light',
  'settings.theme.system',
  'theme.changed',
  'workspace.none',
] as const).slice().sort()

test('messages：平台外壳 key 清单（23 条 R1 + R2/P95 新增）', () => {
  assert.deepEqual(Object.keys(PLATFORM_MESSAGES['zh-CN']).sort(), EXPECTED_KEYS)
})

test('messages：中英 key 集合完全一致（机翻不漏条）', () => {
  assert.deepEqual(
    Object.keys(PLATFORM_MESSAGES['en-US']).sort(),
    Object.keys(PLATFORM_MESSAGES['zh-CN']).sort(),
  )
})

test('messages：中文值含汉字（源文案不是机翻残留）', () => {
  for (const [key, message] of Object.entries(PLATFORM_MESSAGES['zh-CN'])) {
    // R2 起允许标点/数字/占位符（`⚠ {count} 个提示`、`收起{label}（F9）`），
    // 但每条中文词条至少得有一个汉字——除非整条都是占位符（`{label}（{shortcut}）`，
    // 汉字由调用方传入的 label 提供）。
    if (/\{\w+\}/.test(message) && !/\p{Script=Han}/u.test(message)) continue
    assert.match(message, /\p{Script=Han}/u, `${key} 的中文值不含汉字：${message}`)
  }
})

test('messages：英文值非空、含拉丁字母，且与中文不同（确实翻译过）', () => {
  for (const [key, message] of Object.entries(PLATFORM_MESSAGES['en-US'])) {
    // 断言安全：上一条测试钉住了两种语言的 key 集合完全一致；
    // 这里按 key 去取中文值，key 一定是合法 key（不一致时上一条会先失败）。
    const chinese = PLATFORM_MESSAGES['zh-CN'][key as keyof (typeof PLATFORM_MESSAGES)['zh-CN']]
    assert.notEqual(message, '', `${key} 的英文值为空`)
    assert.match(message, /[A-Za-z]/, `${key} 的英文值不含拉丁字母：${message}`)
    assert.notEqual(message, chinese, `${key} 的英文值照抄了中文：${message}`)
  }
})

test('messages：占位符只出现在约定的 key 里，且中英同名', () => {
  // R1 的词条都是固定标签；R2 的 `status.issueCount` / `panel.collapse` /
  // `panel.toggleTitle` 需要参数。这里钉住"哪些 key 允许占位符"：
  // 新增带参词条时同步改清单，避免占位符在英文里漏翻成 `{label}`。
  const placeholderKeys = new Set([
    'status.issueCount',
    'status.derived',
    'status.solveMs',
    'panel.collapse',
    'panel.toggleTitle',
    // P81 撤销 / 重做：`label` 是服务端历史步的操作名，`message` 是失败原因。
    'status.undo.done',
    'status.redo.done',
    'status.undoFailed',
    'status.redoFailed',
    // 主题系统：`name` 是当前主题的本地化名称（深色/浅色/跟随系统）。
    'theme.changed',
  ])
  for (const locale of ['zh-CN', 'en-US'] as const) {
    for (const [key, message] of Object.entries(PLATFORM_MESSAGES[locale])) {
      const names = [...message.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!)
      if (placeholderKeys.has(key)) {
        assert.ok(names.length > 0, `${locale} 的 ${key} 应当含占位符：${message}`)
      } else {
        assert.deepEqual(names, [], `${locale} 的 ${key} 不该含占位符：${message}`)
      }
      assert.equal(message.includes('{'), message.includes('}'), `${locale} 的 ${key} 花括号不成对：${message}`)
    }
  }
})
