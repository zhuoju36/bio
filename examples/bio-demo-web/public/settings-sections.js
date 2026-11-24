/**
 * 应用级设置分区。
 *
 * 两类：
 *  - **模型与单位**：平台级约定，只读；
 *  - **插件配置**：由 `/api/settings` 给出的 `ConfigDescribe` 自动渲染。
 *
 * 插件自己的界面偏好（如变形放大）由插件在客户端模块里注册。
 */
import { renderConfigForm } from '/vendor/bio-ui/index.js'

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
      ['自由度', '每节点 6 个自由度（3 平动 + 3 转动）'],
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
