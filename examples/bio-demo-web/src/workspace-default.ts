/**
 * 默认工作区选择（B-12④）。
 *
 * 新浏览器没有最近记录时，默认工作区必须是服务端**当前打开的磁盘项目**，
 * 而不是固定示例夹具 `portal-frame`。把判定抽成纯函数，路由与测试共用同一口径。
 */

/** 会话当前文档的最小形状（`DocumentSession.active` 的结构子集）。 */
export interface ActiveWorkspaceSource {
  readonly workspaceId?: string | undefined
  readonly origin: string
}

/**
 * 服务端当前打开的**磁盘**工作区；夹具 / 生成文档不算（它们不是磁盘项目）。
 */
export function activeDiskWorkspaceOf(
  active: ActiveWorkspaceSource | undefined,
): string | undefined {
  return active?.origin === 'workspace' && active.workspaceId !== undefined && active.workspaceId !== ''
    ? active.workspaceId
    : undefined
}

/**
 * `/api/state` 的默认工作区：显式 `?workspace=` 优先，其次当前磁盘工作区，
 * 最后才退回示例夹具。
 */
export function defaultStateWorkspace(
  requested: string | null,
  active: ActiveWorkspaceSource | undefined,
): string {
  if (requested !== null && requested !== '') return requested
  return activeDiskWorkspaceOf(active) ?? 'portal-frame'
}

/**
 * 把当前打开的磁盘工作区排到列表最前。
 *
 * 客户端 `resolveStartupWorkspace` 在没有 URL / 最近记录时取列表第一项；这样
 * 新浏览器打开根 URL 会落到服务端正在做的项目，而不是示例夹具。列表内没有
 * 该项时原样返回（不改顺序、不凭空插入）。
 */
export function prioritizeActiveWorkspace<T>(
  items: readonly T[],
  idOf: (item: T) => unknown,
  activeWorkspace: string | undefined,
): T[] {
  if (activeWorkspace === undefined) return [...items]
  const index = items.findIndex((item) => idOf(item) === activeWorkspace)
  if (index <= 0) return [...items]
  return [items[index] as T, ...items.slice(0, index), ...items.slice(index + 1)]
}
