/**
 * 结构专业插件的客户端模块。
 *
 * 提供 3D 视口与构件/截面**两个面板**，并**自己管理工作区列表**——
 * 门式刚架 / 悬臂梁是结构算例，不属于应用。
 *
 * 旧「平衡与溯源」面板（`bio-plugin-struct.results`）按用户裁决不再注册：
 * 右栏只保留设计稿的「属性 / 分析 / 结果」三段。它独有的“整体平衡校核”
 * 没有丢——以区域贡献挂进工作台「结果」面板（见 `balance-section.js`）；
 * “溯源”信息由状态栏的求解器 / 耗时 / 输入哈希承担。
 *
 * 这体现 ADR-0012：换 profile 换掉的不只是接口，还有界面。
 *
 * ## 「视图」页真命令
 *
 * 10 条 `struct.view.*` 命令在这里注册（`view-commands.js` 只生成描述符，
 * 纯逻辑可测）。它们调用的视口能力来自 `viewportCommands` 模块级注册表——
 * 视口与 store 都在本包内，**不跨包调用**；`viewport.js` 不 import 本文件，
 * 所以 index → view-commands / viewport 是单向依赖，没有循环 import。
 *
 * ## 命令反馈
 *
 * 命令结果写进画布顶部 32px 提示条（视口挂载时创建），1.5s 后回 idle。
 * 提示条拿不到时（视口还没挂载/被收掉）退回 toast，保持"命令执行了"可见。
 */
import { balanceContribution } from './balance-section.js'
import { membersPanel } from './members.js'
import { selectionPromptText } from './prompt.js'
import { displaySettings } from './settings.js'
import { store } from './store.js'
import { VIEW_COMMAND_FEEDBACK_MS, createViewCommandRegistrar } from './view-commands.js'
import { viewportCommands, viewportPanel } from './viewport.js'

export default {
  id: 'bio-plugin-struct',
  apply(api) {
    const disposers = [
      api.registerPanel(viewportPanel),
      api.registerPanel(membersPanel),
      // 平衡校核不单独占右栏标签页：挂到工作台「结果」分区里。
      api.registerRegionContribution(balanceContribution),
    ]

    // 本插件自己的界面偏好（变形放大、原始构架显隐）
    disposers.push(api.registerSettingsSection(displaySettings))

    // ── 画布顶部提示条 + 「视图」页 10 条真命令 ─────────────────
    //
    // 命令结果只做**短暂回声**：提示条常驻的意义是"下一步是什么"，不是把
    // "已缩放到全部"永远挂着。取消按钮让回声可以立刻收掉。
    let promptTimer = 0
    const idlePrompt = () => {
      clearTimeout(promptTimer)
      // 现取 prompt：1.5s 内视口可能被重挂，旧实例已经 destroy。
      viewportCommands.prompt?.idle(selectionPromptText(store.selection))
    }
    const flash = (message) => {
      const prompt = viewportCommands.prompt
      if (prompt === null) {
        // 视口还没挂载（或面板被收掉）：退回 toast，命令不能"静默成功"。
        api.notify(message)
        return
      }
      clearTimeout(promptTimer)
      prompt.command(message, { cancel: idlePrompt })
      promptTimer = setTimeout(idlePrompt, VIEW_COMMAND_FEEDBACK_MS)
    }

    const viewCommands = createViewCommandRegistrar({
      api,
      store,
      viewport: viewportCommands,
      report: flash,
    })
    viewCommands.sync()
    disposers.push(() => {
      clearTimeout(promptTimer)
      viewCommands.dispose()
    })

    // 标题是**注册时快照**的（bio-ui 的 refresh 只重算 enabled/tooltip，
    // 不重建按钮文字），所以显示偏好一变就重注册改过标题的那几条。
    // 选中变化则把提示条拉回当前上下文——"已选 N 个构件"要跟着选择走。
    let lastSelection = store.selection
    disposers.push(
      store.subscribe(() => {
        viewCommands.sync()
        if (store.selection === lastSelection) return
        lastSelection = store.selection
        idlePrompt()
      }),
    )

    // 状态栏跟随数据
    disposers.push(store.subscribe((state) => api.setStatus(state.status || '就绪')))

    // 工作区由本插件提供：应用不需要知道"门式刚架"是什么
    const requested = api.params.get('workspace')
    const requestedScale = api.params.get('scale')
    if (requestedScale) store.setScale(requestedScale)

    const offWorkspace = api.onWorkspaceChange((workspace) => {
      store.openWorkspace(workspace.id).catch((error) => {
        api.notify(`打开工作区失败：${error.message}`, 'error')
      })
    })
    disposers.push(offWorkspace)

    store
      .loadWorkspaces()
      .then((workspaces) => {
        if (workspaces.length === 0) {
          api.notify('没有可用的工作区', 'error')
          return
        }
        api.setWorkspaces(workspaces)
        const target = workspaces.find((item) => item.id === requested) ?? workspaces[0]
        api.shell.selectWorkspace(target.id)
        return store.openWorkspace(target.id)
      })
      .catch((error) => api.notify(`读取工作区失败：${error.message}`, 'error'))

    return () => {
      for (const dispose of disposers) dispose()
    }
  },
}
