/**
 * UI 外壳的契约。
 *
 * 按 [ADR-0009](../../../docs/adr/0009-ui-shared-components.md)，
 * L5 分为三层，本文件定义的是**机制层**——它不知道"专业"是什么：
 * 它只知道有工作区、有槽位、有面板、有设置分区。
 *
 * 布局：
 *
 * ```
 * ┌──────────┬────────────────────────┬──────────────┐
 * │ 左栏     │  主屏（槽位 + 标签页）   │ 右侧（槽位）  │
 * │ 平台所有  │  插件贡献面板            │ 插件贡献面板  │
 * ├──────────┴────────────────────────┴──────────────┤
 * │ 状态栏（平台所有）                                  │
 * └───────────────────────────────────────────────────┘
 * ```
 */

/** 面板可以放进哪个槽位。 */
export type SlotId = 'main' | 'right'

/** 工作区：一个可打开的项目。 */
export interface WorkspaceInfo {
  readonly id: string
  readonly name: string
  /** 副标题，例如算例说明。 */
  readonly description?: string
}

/** 面板挂载时拿到的上下文。 */
export interface PanelContext {
  /** 当前工作区 id；未选择时为 `null`。 */
  readonly workspaceId: string | null
  /** 通知外壳：本面板需要短暂高亮（例如数据更新）。 */
  readonly flash: () => void
}

/**
 * 一个面板。
 *
 * 面板是**插件贡献 UI 的唯一方式**——外壳只负责把它放进正确的槽位、
 * 加一个标签、在切换时挂载/卸载。
 */
export interface PanelDescriptor {
  /** 全局唯一。 */
  readonly id: string
  readonly title: string
  readonly slot: SlotId
  /** 排序权重，小的在前。 */
  readonly order?: number
  /** 左栏活动项上的短标记（一到两个字符即可）。 */
  readonly icon?: string
  /**
   * 挂载到容器。
   *
   * @returns 卸载函数：切换标签或关闭面板时调用，必须释放自己创建的一切
   *          （DOM、动画帧、WebGL 上下文……）。
   */
  mount(container: HTMLElement, context: PanelContext): () => void
}

/** 设置页里的一块分区。 */
export interface SettingsSection {
  readonly id: string
  readonly title: string
  /** 分区标题下的一句说明。 */
  readonly description?: string
  readonly order?: number
  /** 渲染到容器；返回卸载函数。 */
  render(container: HTMLElement): () => void
}

/** 外壳选项。 */
export interface ShellOptions {
  /** 挂载点。 */
  readonly root: HTMLElement
  /** 标题，显示在左栏顶部。 */
  readonly title?: string
  /** 副标题。 */
  readonly subtitle?: string
  /** 初始工作区列表。 */
  readonly workspaces?: readonly WorkspaceInfo[]
  /** 切换工作区时回调（等价于 `shell.onWorkspaceChange`）。 */
  readonly onWorkspaceChange?: (workspace: WorkspaceInfo) => void
}

/** 外壳。 */
export interface Shell {
  /** 当前激活的工作区。 */
  readonly activeWorkspace: WorkspaceInfo | null
  /** 设置工作区列表（保留当前选中，若仍存在）。 */
  setWorkspaces(workspaces: readonly WorkspaceInfo[]): void
  /** 切换到指定工作区。 */
  selectWorkspace(id: string): void
  /**
   * 订阅工作区切换，返回注销函数。
   *
   * 插件用它拿到"用户换项目了"的通知，不必占用 `createShell` 的选项。
   */
  onWorkspaceChange(handler: (workspace: WorkspaceInfo) => void): () => void

  /** 注册一个面板，返回注销函数。 */
  registerPanel(panel: PanelDescriptor): () => void
  /** 注册一块设置分区，返回注销函数。 */
  registerSettingsSection(section: SettingsSection): () => void

  /** 打开某个槽位里的指定面板（会切换标签）。 */
  openPanel(panelId: string): void
  /** 显示/隐藏某个槽位。 */
  setSlotVisible(slot: SlotId, visible: boolean): void

  /** 打开设置页。 */
  openSettings(): void
  /** 关闭设置页。 */
  closeSettings(): void

  /** 设置状态栏文本（平台所有）。 */
  setStatus(text: string): void
  /** 弹一条提示。 */
  notify(message: string, kind?: 'info' | 'error'): void

  /** 销毁外壳：卸载所有面板与分区，移除 DOM。 */
  destroy(): void
}
