/**
 * 命令坞薄插件的客户端词条（命名空间 `command`）。
 *
 * 只收插件自己兜底渲染的文案：provider 通过 `dock` 声明的标题、chips、
 * hint 是 provider 的数据，由 provider 自己负责本地化。
 */

import { registerCatalog } from '@building-in-one/bio-i18n'

/** 命令坞词条：locale → key → 文案。 */
export const commandMessages = {
  'zh-CN': {
    'command.tab.title': '命令',
    'command.host.no-shell': '当前宿主没有 CommandDock 壳（api.ui.CommandDock），命令坞不可用。',
    'command.split.resize-title': '拖动调整命令提示栏宽度',
    'command.side.title': '提示 / 选项',
    'command.input.aria': '命令输入',
    'command.input.label': '命令:',
    'command.input.hint': 'Enter 执行 · Esc 取消 · ↑ 历史 · Tab 补全',
    'command.completion.aria': '命令候选',
    'command.chip.finish': '完成',
    'command.chip.cancel': '取消',
  },
  'en-US': {
    'command.tab.title': 'Commands',
    'command.host.no-shell':
      'This host has no CommandDock shell (api.ui.CommandDock); the command dock is unavailable.',
    'command.split.resize-title': 'Drag to resize the command prompt panel',
    'command.side.title': 'Tips / options',
    'command.input.aria': 'Command input',
    'command.input.label': 'Command:',
    'command.input.hint': 'Enter to run · Esc to cancel · ↑ history · Tab complete',
    'command.completion.aria': 'Command suggestions',
    'command.chip.finish': 'Finish',
    'command.chip.cancel': 'Cancel',
  },
}

registerCatalog('command', commandMessages)

export default commandMessages
