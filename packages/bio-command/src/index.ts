/**
 * `@building-in-one/bio-command` —— 命令运行时（纯 TypeScript）。
 *
 * 职责边界：
 *  - 提供命令注册、解析、补全、历史与会话状态机；
 *  - 不 import DOM / three / `bio-ui` / 任何 `bio-plugin-*` / 领域模型；
 *  - 不执行命令、不解析几何坐标、不直接访问浏览器存储。
 *
 * 领域能力通过 `CommandProvider` + `CommandParserExtension` 注入；执行与
 * 预览归 provider 和宿主。2D/3D 的现有 dock 只把本包当语义层使用。
 */

export type {
  CommandArgument,
  CommandAvailability,
  CommandAvailabilityInput,
  CommandDefinition,
  CommandExecutionRequest,
  CommandInputKind,
  CommandParseContext,
  CommandParseError,
  CommandParserExtension,
  CommandPreview,
  CommandPromptOption,
  CommandProvider,
  CommandSelectionItem,
  CommandSelectionRequest,
  CommandToken,
  ExecuteResult,
  ParseResult,
} from './providers.ts'

export {
  COMMAND_COMPLETION_ALL_LIMIT,
  COMMAND_COMPLETION_LIMIT,
  completeCommandEntries,
  completeCommands,
  completionScore,
  completionValue,
} from './completion.ts'
export type {
  CommandCompletionItem,
  CommandCompletionOptions,
} from './completion.ts'

export {
  COMMAND_KEYMAP,
  formatCommandDetail,
  formatCommandHelp,
  formatCommandKeymap,
  resolveCommandEntry,
  searchCommandEntries,
} from './help.ts'
export type {
  CommandHelpFormatOptions,
  CommandKeymapEntry,
  CommandKeymapOptions,
} from './help.ts'

export {
  DEFAULT_HISTORY_CONTEXT,
  DEFAULT_HISTORY_LIMIT,
  createCommandHistory,
  createCommandHistoryStore,
} from './history.ts'
export type {
  CommandHistory,
  CommandHistoryDedupe,
  CommandHistoryEntry,
  CommandHistoryOptions,
  CommandHistoryPersistence,
  CommandHistoryStore,
  CommandHistoryStoreOptions,
} from './history.ts'

export {
  CommandRegistrationError,
  DEFAULT_DISABLED_REASON,
  createCommandRegistry,
  evaluateCommandAvailability,
} from './registry.ts'
export type {
  CommandGroup,
  CommandGroupView,
  CommandListEntry,
  CommandLookup,
  CommandRegistrationErrorCode,
  CommandRegistry,
  CommandRegistryOptions,
} from './registry.ts'

export { parseCommandLine, tokenizeCommandLine } from './parser.ts'
export type {
  ParseCommandLineOptions,
  TokenizeCommandLineResult,
} from './parser.ts'

export {
  COMMAND_SESSION_STATES,
  CommandSessionTransitionError,
  createCommandSession,
} from './session.ts'
export type {
  CommandSession,
  CommandSessionPromptInput,
  CommandSessionPromptStep,
  CommandSessionSnapshot,
  CommandSessionState,
  CommandSessionTransition,
} from './session.ts'
