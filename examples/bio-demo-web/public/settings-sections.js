/**
 * 应用级设置分区。
 *
 * 两类：
 *  - **模型与单位**：平台级约定，只读；
 *  - **插件配置**：由 `/api/settings` 给出的 `ConfigDescribe` 自动渲染。
 *
 * 插件自己的界面偏好（如变形放大）由插件在客户端模块里注册。
 *
 * ## AI 分区为什么要额外一条状态栏
 *
 * "保存成功"只证明用户层写进去了，**不证明服务端读到了 key、更不证明 key 能用**
 * （可能来自环境变量、可能填错了）。所以 AI 分区在表单底部追加：
 *
 *  1. 真实状态条：重新问 `/api/ai/status`，区分"服务端已读到 API Key"与
 *     "未检测到"（后者给环境变量指引）；
 *  2. 「测试连接」按钮：真的打一次 `/api/ai/verify`（服务端 GET /models，
 *     不扣费），失败时原样显示服务端原因（key 无效 / 网络 / 端点不支持）。
 *
 * 没有假按钮、没有"模拟成功"：按钮只在已配置时可用，结论来自服务端。
 */
import { registerCatalog, subscribeLocale, t } from '@zhuoju36/bio-i18n'

import { renderConfigForm } from '/vendor/bio-ui/index.js'

// 应用级设置页自己的卡片标题（插件配置卡片用）。
registerCatalog('demo-settings-sections', {
  'zh-CN': {
    'demo.settings.connection': '连接',
    'demo.settings.actions': '操作',
  },
  'en-US': {
    'demo.settings.connection': 'Connection',
    'demo.settings.actions': 'Actions',
  },
})

/** 一张带标题的设置卡片。 */
function card(titleText, descriptionText) {
  const element = document.createElement('div')
  element.className = 'bio-settings-card'
  if (titleText !== undefined) {
    const head = document.createElement('div')
    head.className = 'bio-settings-card-head'
    const title = document.createElement('h4')
    title.className = 'bio-settings-card-title'
    title.textContent = titleText
    head.append(title)
    if (descriptionText !== undefined) {
      const desc = document.createElement('p')
      desc.className = 'bio-settings-card-desc'
      desc.textContent = descriptionText
      head.append(desc)
    }
    element.append(head)
  }
  return element
}

/** 模型与单位（平台级约定，只读）。 */
export const modelSettings = {
  id: 'bio.model',
  title: '模型与单位',
  description: '平台级约定（L1s 共享基础服务），不属于任何单个专业插件。',
  order: 90,
  group: 'model',
  icon: '▦',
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
    const box = card()
    box.append(info)
    container.append(box)
  },
}

/** 异常 → 一行可显示的文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 服务端状态里的「服务商 · 模型」；缺字段时给一个可读的占位。 */
function providerModel(status) {
  return [
    typeof status.providerLabel === 'string' ? status.providerLabel : status.provider,
    typeof status.model === 'string' ? status.model : null,
  ]
    .filter((part) => typeof part === 'string' && part !== '')
    .join(' · ')
}

/**
 * AI 分区的「服务端真实状态」条 + 「测试连接」按钮。
 *
 * 状态全部来自服务端：`/api/ai/status`（读到了没有）与 `/api/ai/verify`
 * （能不能用）。这里不推断、不缓存旧结论——每次保存后重新求值。
 */
function createAiFeedback() {
  // 状态不再塞进字段 label：底部一行 chip（服务端状态 / 测试结论各一枚）。
  const box = document.createElement('div')
  box.className = 'bio-settings-statusline'

  const status = document.createElement('span')
  status.className = 'bio-settings-chip'
  status.dataset.role = 'ai-settings-status'
  status.textContent = t('ai.settings.status-loading')

  const testButton = document.createElement('button')
  testButton.type = 'button'
  testButton.className = 'bio-button is-primary'
  testButton.dataset.role = 'ai-test-connection'
  testButton.textContent = t('ai.settings.test')
  testButton.disabled = true
  // 测试失败时服务端原因可能很长（含 HTTP 状态与原文）。按钮不能被挤成
  // 竖排一个字一行，原因也不能把弹窗撑破。
  testButton.style.flex = '0 0 auto'
  testButton.style.whiteSpace = 'nowrap'

  const detail = document.createElement('span')
  detail.className = 'bio-settings-chip is-empty'
  detail.dataset.role = 'ai-test-detail'
  detail.style.maxWidth = '100%'
  detail.style.whiteSpace = 'pre-wrap'
  detail.style.wordBreak = 'break-word'
  box.append(status, detail)

  /** 最近一次 `/api/ai/status` 的结果；null = 还没读到。 */
  let lastStatus = null
  /** 最近一次测试结论；null = 没测过（或配置已变，旧结论作废）。 */
  let lastVerify = null
  /** 上一次刷新是否由"保存"触发（决定是否带「已保存 · 」前缀）。 */
  let lastSaved = false

  const renderStatus = () => {
    if (lastStatus === null) return
    const prefix = lastSaved ? t('ai.settings.saved-prefix') : ''
    const configured = lastStatus.configured === true
    if (configured) {
      status.className = 'bio-settings-chip is-ok'
      status.textContent = `${prefix}${t('ai.settings.configured', {
        providerModel: providerModel(lastStatus) || '—',
      })}`
    } else {
      status.className = 'bio-settings-chip is-warn'
      status.textContent = `${prefix}${t('ai.settings.unconfigured')}`
    }
    testButton.disabled = !configured
    testButton.title = configured ? '' : t('ai.settings.test-disabled')
    if (!configured) {
      // 配置没了，上一次"连接成功"的绿字必须作废——它描述的是旧配置。
      lastVerify = null
      detail.className = 'bio-settings-chip is-empty'
      detail.textContent = ''
    }
  }

  const renderVerify = () => {
    if (lastVerify === null) return
    if (lastVerify.ok === true) {
      const ms = String(Number.isFinite(lastVerify.latencyMs) ? Math.round(lastVerify.latencyMs) : 0)
      const model = lastVerify.model
      if (lastVerify.modelFound === false) {
        const count = Array.isArray(lastVerify.models) ? lastVerify.models.length : 0
        detail.className = 'bio-settings-chip is-warn'
        detail.textContent = t('ai.settings.test-ok-unlisted', {
          ms,
          model,
          count: String(count),
        })
      } else {
        detail.className = 'bio-settings-chip is-ok'
        detail.textContent = t('ai.settings.test-ok', { ms, model })
      }
      return
    }
    detail.className = 'bio-settings-chip is-error'
    detail.textContent = t('ai.settings.test-failed', { error: lastVerify.error })
  }

  const refresh = async ({ saved = false } = {}) => {
    lastSaved = saved
    try {
      const response = await fetch('/api/ai/status')
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      if (payload === null || typeof payload !== 'object') throw new Error('返回体不是对象')
      lastStatus = payload
      renderStatus()
    } catch (error) {
      lastStatus = null
      status.className = 'bio-settings-chip is-error'
      status.textContent = t('ai.settings.status-failed', { error: messageOf(error) })
      testButton.disabled = true
      testButton.title = t('ai.settings.test-disabled')
    }
  }

  testButton.addEventListener('click', async () => {
    if (lastStatus?.configured !== true) return
    testButton.disabled = true
    testButton.textContent = t('ai.settings.testing')
    detail.className = 'bio-settings-chip is-empty'
    detail.textContent = ''
    try {
      const response = await fetch('/api/ai/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error ?? `测试连接失败（HTTP ${response.status}）`)
      if (payload.ok !== true) {
        throw new Error(payload.error ?? '测试连接失败：服务端没有给出原因')
      }
      lastVerify = {
        ok: true,
        latencyMs: payload.latencyMs,
        model: lastStatus.model,
        ...(payload.modelFound === undefined ? {} : { modelFound: payload.modelFound }),
        ...(Array.isArray(payload.models) ? { models: payload.models } : {}),
      }
    } catch (error) {
      lastVerify = { ok: false, error: messageOf(error) }
    } finally {
      renderVerify()
      testButton.textContent = t('ai.settings.test')
      testButton.disabled = lastStatus?.configured !== true
    }
  })

  // 语言切换后，状态条与测试结论都要用新语言重画——但数据不重新请求
  // （状态是"最近一次真实结果"，切语言不该顺带刷新它）。
  const unsubscribeLocale = subscribeLocale(() => {
    renderStatus()
    renderVerify()
    testButton.textContent = t('ai.settings.test')
    if (lastStatus?.configured !== true) testButton.title = t('ai.settings.test-disabled')
  })

  return {
    /** 状态 chip 行（服务端状态 + 测试结论）。 */
    element: box,
    /** 「测试连接」主按钮；由分区的「操作」卡片放到操作区。 */
    testButton,
    /** 重新问一次服务端状态；`saved=true` 时加「已保存 · 」前缀。 */
    refresh,
    dispose() {
      unsubscribeLocale()
      box.remove()
    },
  }
}

/**
 * 插件配置分区工厂。
 *
 * 每块内容完全由后端给的 `schema`（`ConfigDescribe`）决定——
 * 前端不知道"梁截面"是什么，它只知道"这是一个带校验的字符串字段"。
 */
export function createPluginSettingsSections() {
  const sections = []

  const sectionFor = (entry) => {
    const isAi = entry.ns === 'bio-plugin-ai'
    return {
      id: `plugin.${entry.ns}`,
      title: entry.label,
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      order: 20,
      group: 'plugins',
      icon: isAi ? '✦' : '⚙',
      render(container) {
        const overridden = new Set(Object.keys(entry.user ?? {}))
        // AI 分区底部要挂"服务端真实状态"，保存/恢复后由它重新求值。
        let feedback = null

        // AI 分成「连接」「操作」两张卡；其它插件配置一张卡即可。
        const fieldsCard = card(isAi ? t('demo.settings.connection') : undefined)
        const formHost = document.createElement('div')
        fieldsCard.append(formHost)
        container.append(fieldsCard)

        const form = renderConfigForm(formHost, entry.schema, {
          values: entry.value,
          overridden,
          secrets: entry.secrets ?? {},
          twoColumn: true,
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
              entry.secrets = updated.secrets
              form.update(updated.value, updated.secrets ?? {})
            }
            form.setStatus('已生效', 'ok')
            window.dispatchEvent(new CustomEvent('bio:settings-changed', { detail: updated }))
            if (feedback !== null) await feedback.refresh({ saved: true })
          } catch (error) {
            form.setStatus(error.message, 'error')
          }
        },
      })

        // AI 的状态 chip 行与「测试连接」按钮要放进「操作」卡，先建好。
        if (isAi) feedback = createAiFeedback()

        const actions = document.createElement('div')
        actions.className = 'bio-settings-actions'
        const note = document.createElement('span')
        note.className = 'bio-settings-card-desc'
        note.textContent = '改动即时生效，不需要重启'
        const spacer = document.createElement('span')
        spacer.className = 'bio-settings-actions-spacer'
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
              entry.secrets = updated.secrets
              form.update(updated.value, updated.secrets ?? {})
            }
            form.setStatus('已恢复默认', 'ok')
            window.dispatchEvent(new CustomEvent('bio:settings-changed', { detail: updated }))
            if (feedback !== null) await feedback.refresh()
          } catch (error) {
            form.setStatus(error.message, 'error')
          }
        })
        actions.append(note, spacer, resetButton)
        if (isAi && feedback !== null) actions.append(feedback.testButton)

        const actionsCard = card(isAi ? t('demo.settings.actions') : undefined)
        actionsCard.append(actions)
        if (isAi && feedback !== null) {
          actionsCard.append(feedback.element)
          // 重开设置页就立刻求值：用户上次保存后离开，回来看到的应是服务端现状
          void feedback.refresh()
        }
        container.append(actionsCard)

        return () => {
          if (feedback !== null) feedback.dispose()
          form.dispose()
        }
      },
    }
  }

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
