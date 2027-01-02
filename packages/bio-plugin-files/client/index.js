/**
 * 文件管理器的客户端模块。
 *
 * 只做两件事：
 *
 *  1. import `./messages.js` 的副作用注册（词条先进 catalog，`t()` 才有值）；
 *  2. `api.registerPanel()` 把只读「工作区」面板挂到右栏 `files` 分组。
 *
 * 分组 `files` 没有在 `bio-ui` 的已知分组表里登记，因此段标题回退到面板
 * 自己的标题——显示为「工作区」/「Workspace」，与属性/分析/结果同列。
 *
 * 不 import `bio-ui`：客户端插件是服务端原样下发的浏览器模块，唯一契约是
 * 宿主 facade；import map 里只有相对路径、`three` 与 `@building-in-one/bio-i18n`。
 */

import { createWorkspaceFilesPanel } from './file-panel.js'
import './messages.js'

/** 插件 id（与 profile 清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-files'

export default {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object' || typeof api.registerPanel !== 'function') {
      // 开发期错误用英文：这是宿主契约缺失，不是终端用户会看到的界面文案。
      throw new Error('bio-plugin-files: host facade must provide api.registerPanel(panel)')
    }
    // 样式注入走宿主 facade（P0 统一注入器）；宿主没提供时面板退回自己的
    // `<style>`，单独使用面板（测试/旧宿主）行为不变。
    // 二维制图（CAD）把图层放在左栏；工作区作为左栏第二个标签页，
    // 与图层并列。其它 Bundle 仍挂右栏 files 分组，避免改变既有布局。
    const cadWorkspace = api.profile?.capabilities?.cad === true
    api.registerPanel(
      createWorkspaceFilesPanel({
        injectStylesOnce:
          typeof api.injectStylesOnce === 'function' ? api.injectStylesOnce : null,
        // P339：项目（工作区）选择器放在本面板路径行下方；外壳仍持有唯一一份
        // `<select>`，面板只提供挂载容器（见 Shell.mountWorkspaceSelect）。
        shell: api.shell,
        // M3：工作区目录入口（宿主没有该能力时面板不显示按钮）。
        openDirectory:
          api.fileIO !== null &&
          typeof api.fileIO === 'object' &&
          typeof api.fileIO.openDirectory === 'function'
            ? (options) => api.fileIO.openDirectory(options)
            : null,
        notify: typeof api.notify === 'function' ? (message, kind) => api.notify(message, kind) : null,
        slot: cadWorkspace ? 'left' : 'right',
        icon: cadWorkspace ? '▤' : 'F',
        order: 40,
      }),
    )
  },
}
