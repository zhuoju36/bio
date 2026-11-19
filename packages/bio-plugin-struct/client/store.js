/**
 * 前端共享数据层。
 *
 * 面板之间不互相引用，只订阅这里的状态变化——
 * 与后端的联邦架构同构：**共享的是数据与事件，不是实现**。
 *
 * 所有数值都来自 `/api/solve`；这里只做缓存与分发。
 */

const listeners = new Set()

export const store = {
  workspaceId: null,
  workspace: null,
  geometry: null,
  solution: null,
  selection: null,
  caseName: null,
  scale: 150,
  showUndeformed: true,
  /** 每个工作区各自记住截面覆写：`{ [workspaceId]: { [memberId]: section } }` */
  sectionsByWorkspace: {},
  status: '就绪',

  subscribe(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },

  emit() {
    for (const fn of [...listeners]) {
      try {
        fn(store)
      } catch (error) {
        console.error('[bio-demo] 订阅者执行失败', error)
      }
    }
  },

  sections(workspaceId = this.workspaceId) {
    return this.sectionsByWorkspace[workspaceId] ?? {}
  },

  async loadWorkspaces() {
    const response = await fetch('/api/workspaces')
    if (!response.ok) throw new Error('读取工作区列表失败')
    const payload = await response.json()
    return payload.workspaces
  },

  async openWorkspace(workspaceId) {
    this.workspaceId = workspaceId
    this.selection = null
    this.solution = null
    this.geometry = null
    this.setStatus('正在加载模型…')
    this.emit()

    const response = await fetch(`/api/state?workspace=${encodeURIComponent(workspaceId)}`)
    if (!response.ok) throw new Error('读取模型失败')
    this.geometry = await response.json()
    this.workspace = this.geometry.workspace
    this.emit()

    await this.solve()
  },

  async solve() {
    this.setStatus('正在求解…')
    this.emit()
    const response = await fetch('/api/solve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspace: this.workspaceId,
        sections: this.sections(),
      }),
    })
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}))
      this.setStatus(`求解失败：${payload.error ?? response.status}`)
      this.emit()
      throw new Error(payload.error ?? '求解失败')
    }
    this.solution = await response.json()
    const names = this.solution.cases.map((c) => c.name)
    if (!this.caseName || !names.includes(this.caseName)) {
      this.caseName = names[0] ?? null
    }
    this.setStatus(
      `${this.solution.provenance.solverId} ${this.solution.provenance.solverVersion} · ` +
        `${this.solution.elapsedMs} ms · 输入哈希 ${this.solution.provenance.inputHash}`,
    )
    this.emit()
  },

  setWorkspaceSections(workspaceId, sections) {
    this.sectionsByWorkspace = {
      ...this.sectionsByWorkspace,
      [workspaceId]: { ...this.sections(workspaceId), ...sections },
    }
  },

  select(memberId) {
    this.selection = memberId
    this.emit()
  },

  setCase(name) {
    this.caseName = name
    this.emit()
  },

  setScale(value) {
    this.scale = Number(value)
    this.emit()
  },

  setShowUndeformed(value) {
    this.showUndeformed = Boolean(value)
    this.emit()
  },

  setStatus(text) {
    this.status = text
  },

  /** 当前工况/组合的结果。 */
  activeCase() {
    if (!this.solution) return null
    return this.solution.cases.find((c) => c.name === this.caseName) ?? null
  },

  /** 当前工况的最大结点位移（毫米）与其结点。 */
  maxDisplacement() {
    const caseResult = this.activeCase()
    const geometry = this.geometry
    if (!caseResult || !geometry) return null
    const dofs = this.solution?.dofs ?? 6
    let max = 0
    let nodeId = null
    for (const node of geometry.nodes) {
      const offset = (node.id - 1) * dofs
      const magnitude = Math.hypot(
        caseResult.displacements[offset] ?? 0,
        caseResult.displacements[offset + 1] ?? 0,
        caseResult.displacements[offset + 2] ?? 0,
      )
      if (magnitude > max) {
        max = magnitude
        nodeId = node.id
      }
    }
    return { millimetres: max * 1000, nodeId }
  },
}
