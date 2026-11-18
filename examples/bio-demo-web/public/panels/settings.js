/**
 * 设置分区。
 *
 * 两类：
 *  - **本地界面设置**（显示、单位）——不涉及插件配置；
 *  - **插件配置**（图形、结构提取）——由 `/api/settings` 给出 `ConfigDescribe`，
 *    用 `renderConfigForm` 自动渲染。**加一个插件设置不需要写界面代码。**
 */
import { renderConfigForm } from '/vendor/bio-ui/index.js'

import { store } from '../store.js'

/** 显示相关的设置。 */
export const displaySettings = {
  id: 'bio.display',
  title: '显示',
  description: '只影响本地视图，不改变模型。',
  order: 10,
  render(container) {
    const scaleField = document.createElement('label')
    scaleField.className = 'bio-config-field'
    const scaleLabel = document.createElement('span')
    scaleLabel.className = 'bio-config-label'
    const scaleInput = document.createElement('input')
    scaleInput.type = 'range'
    scaleInput.min = '0'
    scaleInput.max = '600'
    scaleInput.step = '10'
    scaleInput.value = String(store.scale)
    const syncLabel = () => {
      scaleLabel.innerHTML = `变形放大 <b style="color:#d8e2ec">${store.scale}×</b>`
    }
    syncLabel()
    scaleInput.addEventListener('input', () => store.setScale(scaleInput.value))
    scaleField.append(scaleLabel, scaleInput)

    const ghostRow = document.createElement('label')
    ghostRow.className = 'bio-config-toggle'
    const ghostInput = document.createElement('input')
    ghostInput.type = 'checkbox'
    ghostInput.checked = store.showUndeformed
    ghostInput.addEventListener('change', () => store.setShowUndeformed(ghostInput.checked))
    const ghostText = document.createElement('span')
    ghostText.textContent = '显示原始构架（半透明）'
    ghostRow.append(ghostInput, ghostText)

    container.append(scaleField, ghostRow)

    const unsubscribe = store.subscribe(() => {
      syncLabel()
      if (scaleInput.value !== String(store.scale)) scaleInput.value = String(store.scale)
      if (ghostInput.checked !== store.showUndeformed) ghostInput.checked = store.showUndeformed
    })
    return () => unsubscribe()
  },
}

/** 模型与单位（平台级约定，只读）。 */
export const modelSettings = {
  id: 'bio.model',
  title: '模型与单位',
  description: '平台级约定（L1s 共享基础服务），不属于任何单个专业插件。',
  order: 90,
  render(container) {
    const info = document.createElement('dl')
    info.className = 'bio-kv'
    for (const [key, value] of [
      ['长度单位', '米（m）'],
      ['截面记号', '毫米（解析时一次换算）'],
      ['坐标系', '右手系，Z 轴向上'],
      ['自由度', '每结点 6（3 平动 + 3 转动）'],
    ]) {
      const dt = document.createElement('dt')
      dt.textContent = key
      const dd = document.createElement('dd')
      dd.textContent = value
      info.append(dt, dd)
    }
    container.append(info)
  },
}

/**
 * 插件配置分区工厂。
 *
 * 每块内容完全由后端给的 `schema`（`ConfigDescribe`）决定——
 * 前端不知道"梁截面"是什么，它只知道"这是一个带校验的字符串字段"。
 */
export function createPluginSettingsSections() {
  const sections = []

  const sectionFor = (entry) => ({
    id: `plugin.${entry.ns}`,
    title: entry.label,
    ...(entry.description !== undefined ? { description: entry.description } : {}),
    order: 20,
    render(container) {
      const overridden = new Set(Object.keys(entry.user ?? {}))
      const form = renderConfigForm(container, entry.schema, {
        values: entry.value,
        overridden,
        onChange: async (key, value) => {
          form.setStatus('保存中…')
          try {
            const response = await fetch('/api/settings/update', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                ns: entry.ns,
                patch: { [key]: value },
                expectedRevision: entry.revision,
              }),
            })
            const payload = await response.json()
            if (!response.ok) throw new Error(payload.error ?? '保存失败')
            const updated = payload.entries.find((candidate) => candidate.ns === entry.ns)
            if (updated !== undefined) {
              entry.value = updated.value
              entry.revision = updated.revision
              entry.user = updated.user
              form.update(updated.value)
            }
            form.setStatus('已生效', 'ok')
            window.dispatchEvent(new CustomEvent('bio:settings-changed', { detail: updated }))
          } catch (error) {
            form.setStatus(error.message, 'error')
          }
        },
      })

      const actions = document.createElement('div')
      actions.className = 'bio-config-actions'
      const resetButton = document.createElement('button')
      resetButton.type = 'button'
      resetButton.className = 'bio-button'
      resetButton.textContent = '恢复默认'
      resetButton.addEventListener('click', async () => {
        form.setStatus('恢复中…')
        try {
          const response = await fetch('/api/settings/reset', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ns: entry.ns }),
          })
          const payload = await response.json()
          if (!response.ok) throw new Error(payload.error ?? '恢复失败')
          const updated = payload.entries.find((candidate) => candidate.ns === entry.ns)
          if (updated !== undefined) {
            entry.value = updated.value
            entry.revision = updated.revision
            entry.user = updated.user
            form.update(updated.value)
          }
          form.setStatus('已恢复默认', 'ok')
          window.dispatchEvent(new CustomEvent('bio:settings-changed', { detail: updated }))
        } catch (error) {
          form.setStatus(error.message, 'error')
        }
      })
      const note = document.createElement('span')
      note.className = 'bio-config-status'
      note.textContent = '改动即时生效，不需要重启'
      actions.append(resetButton, note)
      container.append(actions)

      return () => form.dispose()
    },
  })

  return {
    /** 拉取设置并返回分区数组（每次调用都取最新）。 */
    async load() {
      const response = await fetch('/api/settings')
      if (!response.ok) throw new Error(`读取设置失败（HTTP ${response.status}）`)
      const payload = await response.json()
      sections.length = 0
      for (const entry of payload.entries) sections.push(sectionFor(entry))
      return sections
    },
    sections,
  }
}
