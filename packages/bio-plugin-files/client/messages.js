/**
 * 文件管理器的客户端词条（命名空间 `files`）。
 *
 * 与 `bio-plugin-struct/client/messages.js` 同样的约定：中文是源、英文逐条
 * 对应；路径、文件名与服务器返回的具体原因都是**数据**，通过 `{detail}`
 * 占位符拼进句子，不作为固定词条翻译。
 *
 * ## 为什么 500 项上限写在文案里
 *
 * 截断提示是用户唯一能看见"这里还有内容没显示"的地方。写成"部分内容未显示"
 * 会让人不知道上限是多少、也没法判断要不要去别处看；写明"前 500 项"与
 * 服务端的 `WORKSPACE_FILES_MAX_ENTRIES` 同值，两边一起改。
 */

import { registerCatalog } from '@building-in-one/bio-i18n'

/** 文件管理器词条：locale → key → 文案。 */
export const filesMessages = {
  'zh-CN': {
    // ── 面板与操作 ─────────────────────────────────────────────
    'files.panel.title': '工作区',
    'files.refresh': '刷新',
    'files.show-hidden': '显示隐藏项',
    'files.hide-hidden': '隐藏隐藏项',
    'files.open-directory': '打开目录…',
    'files.open-directory-title': '选择工作区目录',
    'files.open-directory-added': '已添加工作区根目录：{path}',
    'files.open-directory-failed': '添加工作区目录失败：{message}',
    'files.loading': '加载中…',
    'files.empty': '空目录',
    'files.empty-folder': '（空文件夹）',
    'files.readonly': '只读 · 不创建、不修改、不删除文件',
    'files.list-label': '工作区文件列表',
    'files.roots-empty': '还没有工作区根目录；请在「设置 → 工作区根目录」里添加一个。',

    // ── 错误与重试 ─────────────────────────────────────────────
    'files.error': '读取失败',
    'files.retry': '重试',
    'files.error.outside': '路径越出工作区根目录：{detail}',
    'files.error.not-directory': '这不是文件夹：{detail}',
    'files.error.read-failed': '读取目录失败：{detail}',
    'files.error.unknown': '未知错误：{detail}',
    'files.error.root-unknown': '工作区根目录不存在：{detail}',
    'files.error.root-missing': '没有可用的默认根目录：{detail}',

    // ── 列表内容 ───────────────────────────────────────────────
    'files.truncated': '仅显示前 500 项',
    'files.kind.dir': '文件夹',
    'files.kind.file': '文件',
    'files.kind.other': '其它',
    'files.size-label': '大小',
    'files.time-label': '修改时间',
    'files.expand': '展开',
    'files.collapse': '收起',
  },
  'en-US': {
    // needs-review: 机翻，等译者复核
    'files.panel.title': 'Workspace',
    'files.refresh': 'Refresh',
    'files.show-hidden': 'Show hidden items',
    'files.hide-hidden': 'Hide hidden items',
    'files.open-directory': 'Open folder…',
    'files.open-directory-title': 'Choose a workspace folder',
    'files.open-directory-added': 'Workspace root added: {path}',
    'files.open-directory-failed': 'Could not add the workspace folder: {message}',
    'files.loading': 'Loading…',
    'files.empty': 'Empty folder',
    'files.empty-folder': '(empty folder)',
    'files.readonly': 'Read-only · files are never created, changed, or deleted',
    'files.list-label': 'Workspace files',
    'files.roots-empty': 'No workspace roots yet; add one in Settings → Workspace roots.',

    'files.error': 'Read failed',
    'files.retry': 'Retry',
    'files.error.outside': 'Path is outside the workspace root: {detail}',
    'files.error.not-directory': 'This is not a folder: {detail}',
    'files.error.read-failed': 'Failed to read folder: {detail}',
    'files.error.unknown': 'Unknown error: {detail}',
    'files.error.root-unknown': 'Workspace root not found: {detail}',
    'files.error.root-missing': 'No default workspace root: {detail}',

    'files.truncated': 'Showing only the first 500 items',
    'files.kind.dir': 'Folder',
    'files.kind.file': 'File',
    'files.kind.other': 'Other',
    'files.size-label': 'Size',
    'files.time-label': 'Modified',
    'files.expand': 'Expand',
    'files.collapse': 'Collapse',
  },
}

registerCatalog('files', filesMessages)

/**
 * 默认导出同一份表：`scripts/i18n-coverage.mjs` 按 `<插件>/client/messages.js`
 * 的默认导出（或 `messages` 命名导出）统计词条；缺了它，本包的词条不会进
 * catalog，界面明明已接线却会被统计成"未收录"。
 */
export default filesMessages
