/**
 * 结果面板（右侧槽位）。
 *
 * 显示当前工况/组合的关键数值、整体平衡校核与溯源信息。
 * 数值全部来自 `/api/solve`，面板本身不做任何计算——除了把反力求和做平衡校核。
 *
 * ## 与工作台结果面板的分工
 *
 * 求解结果的**主视图**已经由 `bio-plugin-struct-workbench` 的
 * `struct-workbench.results` 提供（每工况极值 + 规范验算）。本面板保留的是它
 * 没有的两块内容：**整体平衡校核**与**溯源**（求解器版本 / 输入哈希 /
 * 派生指纹 / 单元类型 / 规范）。因此它降级到同一 `results` 组的 `order: 90`，
 * 标题也不再叫「求解结果」——见 `panel-meta.js` 的说明。
 */
import { resultsPanelMeta } from './panel-meta.js'
import { store } from './store.js'

function kv(pairs) {
  const dl = document.createElement('dl')
  dl.className = 'bio-kv'
  for (const [key, value] of pairs) {
    const dt = document.createElement('dt')
    dt.textContent = key
    const dd = document.createElement('dd')
    if (value instanceof Node) dd.append(value)
    else dd.textContent = value
    dl.append(dt, dd)
  }
  return dl
}

/** 整体平衡：支座反力 + 施加荷载的合力与合力矩应当为零。 */
function equilibrium() {
  const solution = store.solution
  const geometry = store.geometry
  if (!solution || !geometry) return null
  const caseResult = store.activeCase()
  if (!caseResult) return null
  const dofs = solution.dofs
  const byId = new Map(geometry.nodes.map((n) => [n.id, n]))

  const force = [0, 0, 0]
  let momentZ = 0

  for (const restraint of geometry.restraints ?? []) {
    const node = byId.get(restraint.node)
    if (!node) continue
    const offset = (node.id - 1) * dofs
    const fx = caseResult.reactions[offset] ?? 0
    const fy = caseResult.reactions[offset + 1] ?? 0
    const fz = caseResult.reactions[offset + 2] ?? 0
    const mz = caseResult.reactions[offset + 5] ?? 0
    force[0] += fx
    force[1] += fy
    force[2] += fz
    momentZ += node.coords[0] * fy - node.coords[1] * fx + mz
  }

  // 施加荷载（演示算例的荷载是已知的，直接从模型定义推）
  // 为保持通用，这里把"荷载贡献"按工况名硬编码在本演示里；
  // 真实产品会由求解器把荷载向量一起返回。
  const loads = {
    恒载: [{ at: [3, 0, 4], f: [0, 0, -60000] }],
    风载: [{ at: [0, 0, 4], f: [30000, 0, 0] }],
    端部荷载: [{ at: [6, 0, 4], f: [0, 0, -20000] }],
  }
  const factors = { 恒载: 1.2, 风载: 1.4 }
  const caseName = store.caseName
  const applied = loads[caseName]
    ? loads[caseName].map((item) => ({ ...item }))
    : Object.entries(factors).flatMap(([name, factor]) =>
        (loads[name] ?? []).map((item) => ({
          at: item.at,
          f: item.f.map((v) => v * factor),
        })),
      )
  for (const item of applied) {
    force[0] += item.f[0]
    force[1] += item.f[1]
    force[2] += item.f[2]
    momentZ += item.at[0] * item.f[1] - item.at[1] * item.f[0]
  }

  const residual = Math.max(Math.abs(force[0]), Math.abs(force[1]), Math.abs(force[2]), Math.abs(momentZ))
  return { force, momentZ, residual, balanced: residual < 1e-6 }
}

export const resultsPanel = {
  ...resultsPanelMeta,
  mount(container) {
    const pad = document.createElement('div')
    pad.className = 'bio-panel-pad'
    container.append(pad)
    const summary = document.createElement('div')
    const balance = document.createElement('div')
    const provenance = document.createElement('div')
    pad.append(summary, balance, provenance)

    const render = () => {
      const solution = store.solution
      const geometry = store.geometry
      if (!solution || !geometry) {
        summary.textContent = store.status
        summary.className = 'bio-muted'
        balance.textContent = ''
        provenance.textContent = ''
        return
      }
      summary.className = ''
      summary.textContent = ''
      const max = store.maxDisplacement()
      summary.append(
        kv([
          ['工作区', geometry.workspace?.name ?? '—'],
          ['工况', store.caseName ?? '—'],
          ['最大位移', max ? `${max.millimetres.toFixed(3)} mm @结点${max.nodeId}` : '—'],
          ['结点数', String(geometry.nodes.length)],
          ['自由度', String(geometry.nodes.length * solution.dofs)],
          ['耗时', `${solution.elapsedMs} ms`],
        ]),
      )

      const check = equilibrium()
      balance.textContent = ''
      if (check) {
        const heading = document.createElement('h3')
        heading.textContent = '整体平衡校核'
        heading.style.cssText =
          'margin:14px 0 6px;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#7d8b9a'
        balance.append(
          heading,
          kv([
            ['ΣFx', `${check.force[0].toFixed(3)} N`],
            ['ΣFy', `${check.force[1].toFixed(3)} N`],
            ['ΣMz', `${check.momentZ.toFixed(3)} N·m`],
            ['判定', check.balanced ? '✅ 平衡' : `❌ 残差 ${check.residual.toExponential(2)}`],
          ]),
        )
      }

      provenance.textContent = ''
      const heading = document.createElement('h3')
      heading.textContent = '溯源'
      heading.style.cssText =
        'margin:14px 0 6px;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#7d8b9a'
      const p = solution.provenance
      const hash = document.createElement('code')
      hash.className = 'bio-code'
      hash.textContent = p.inputHash
      provenance.append(
        heading,
        kv([
          ['求解器', `${p.solverId} ${p.solverVersion}`],
          ['输入哈希', hash],
          ['派生规则', p.derivationFingerprint ?? '—'],
          ['单元类型', p.elementTypes.join(', ')],
          ['规范', (p.standards ?? []).join(', ') || '—'],
        ]),
      )
    }

    const unsubscribe = store.subscribe(render)
    render()
    return () => {
      unsubscribe()
      pad.remove()
    }
  },
}
