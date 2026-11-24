/**
 * 构件面板（右侧槽位）。
 *
 * 构件列表 + 选中构件属性 + 改截面重算。
 * 改截面会走真实的"派生 → 求解"链路，并把覆写按工作区记住。
 *
 * ## 与工作台属性面板的分工
 *
 * `struct-workbench.properties`（只读）已经覆盖了"看属性"；本面板独有的是
 * **编辑**：改截面 → 重新派生 → 求解。所以它降级到同一 `properties` 组的
 * `order: 90`，排在工作台「属性」之后，标题保留「构件与截面」以说明差异。
 */
import { membersPanelMeta } from './panel-meta.js'
import { store } from './store.js'

export const membersPanel = {
  ...membersPanelMeta,
  // 展开会把 getter 求值成字符串；重新声明成 getter，切语言才能跟着变。
  get title() {
    return membersPanelMeta.title
  },
  mount(container) {
    const pad = document.createElement('div')
    pad.className = 'bio-panel-pad'
    container.append(pad)

    const list = document.createElement('ul')
    list.style.cssText = 'margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px'

    const detail = document.createElement('div')
    detail.style.marginTop = '14px'

    const sectionRow = document.createElement('div')
    sectionRow.className = 'bio-field'
    const sectionLabel = document.createElement('span')
    sectionLabel.textContent = '截面（毫米）  '
    const sectionInput = document.createElement('input')
    sectionInput.type = 'text'
    sectionInput.placeholder = '例如 400x600'
    sectionRow.append(sectionLabel, sectionInput)

    const applyRow = document.createElement('div')
    applyRow.className = 'bio-field-row'
    const applyButton = document.createElement('button')
    applyButton.type = 'button'
    applyButton.className = 'bio-button'
    applyButton.textContent = '重新派生并求解'
    const resetButton = document.createElement('button')
    resetButton.type = 'button'
    resetButton.className = 'bio-button'
    resetButton.textContent = '恢复'
    applyRow.append(applyButton, resetButton)

    const status = document.createElement('p')
    status.className = 'bio-muted'
    status.style.cssText = 'margin:6px 0 0;font-size:11px;min-height:16px'

    detail.append(sectionRow, applyRow, status)
    pad.append(list, detail)

    const hint = document.createElement('p')
    hint.className = 'bio-muted'
    hint.style.cssText = 'margin:14px 0 0;font-size:11px'
    hint.textContent = '点击列表或视口中的构件。改截面会真正触发派生与求解。'
    pad.append(hint)

    const runSolve = async (sections) => {
      applyButton.disabled = true
      status.textContent = '正在派生并求解…'
      try {
        store.setWorkspaceSections(store.workspaceId, sections)
        await store.solve()
        status.textContent = '已重算'
      } catch (error) {
        status.textContent = `失败：${error.message}`
      } finally {
        applyButton.disabled = false
      }
    }

    applyButton.addEventListener('click', () => {
      if (store.selection === null) {
        status.textContent = '请先选中一个构件'
        return
      }
      const section = sectionInput.value.trim()
      if (!/^\d+[x×X]\d+$/.test(section)) {
        status.textContent = '格式应为「宽x高」，例如 400x600'
        return
      }
      void runSolve({ [String(store.selection)]: section })
    })

    resetButton.addEventListener('click', () => {
      if (store.selection === null) return
      void runSolve({ [String(store.selection)]: '' })
      // 空串表示清除覆写；后端 undefined 时回落到默认截面
    })

    const render = () => {
      if (!store.geometry) {
        list.textContent = ''
        return
      }
      list.textContent = ''
      // 多选：列表里**所有**选中构件都高亮；"主选中"仍由 store.selection
      // 决定（改截面等单对象操作只认它）。
      const selectedIds = new Set(
        Array.isArray(store.selectedMembers) ? store.selectedMembers : [],
      )
      for (const member of store.geometry.members) {
        const item = document.createElement('li')
        const selected = selectedIds.has(member.id)
        item.style.cssText =
          'display:flex;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:4px;' +
          'cursor:pointer;background:#0d1218;border:1px solid ' +
          (selected ? '#4cc2ff' : 'transparent') +
          (selected ? ';background:#1d4a63' : '')
        item.innerHTML =
          `<span>构件 ${member.id}</span>` +
          `<span style="color:#7d8b9a;font-size:11px">${member.type} · ${member.section}</span>`
        item.addEventListener('click', () => store.select(member.id))
        list.append(item)
      }

      // 选中规模：多选时用户仍看得见"选了几根"，而不是只有一个高亮。
      const counts = store.selectionCount()
      if (counts.members > 1) {
        hint.textContent =
          `已选 ${counts.members} 个构件` +
          (counts.nodes > 0 ? ` / ${counts.nodes} 个节点` : '') +
          '。改截面一次只改一根：点列表里的某一行即可只选它。'
      } else {
        hint.textContent = '点击列表或视口中的构件。改截面会真正触发派生与求解。'
      }

      const member = store.geometry.members.find((m) => m.id === store.selection)
      if (!member) {
        status.textContent = ''
        sectionInput.value = ''
        return
      }
      sectionInput.value = member.section ?? ''
    }

    const unsubscribe = store.subscribe(render)
    render()
    return () => {
      unsubscribe()
      pad.remove()
    }
  },
}
