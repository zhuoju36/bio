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
 */
import { balanceContribution } from './balance-section.js'
import { membersPanel } from './members.js'
import { displaySettings } from './settings.js'
import { store } from './store.js'
import { viewportPanel } from './viewport.js'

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
