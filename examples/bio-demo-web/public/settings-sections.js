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
 *
 * P1b：卡片/表单/按钮/状态 chip 全部使用设置分区上下文注入的 `bio-ui`
 * 原语；本文件不再自己拼 `.bio-settings-card*` DOM，也不写内联样式。
 */
import { registerCatalog, subscribeLocale, t } from '@building-in-one/bio-i18n'


// 应用级设置页自己的卡片标题（插件配置卡片用）。
registerCatalog('demo-settings-sections', {
  'zh-CN': {
    'demo.settings.connection': '连接',
    'demo.settings.actions': '操作',
    // ── 插件管理（宿主级分区，不是某个插件的配置） ──
    'demo.settings.plugins.title': '插件管理',
    'demo.settings.plugins.description':
      '列出当前 profile 的插件并启用/禁用；变更会重建运行时并整页刷新。',
    'demo.settings.plugins.intro':
      '禁用会重建运行时并刷新页面；当前打开的项目会关闭（未保存修改会丢失，操作前会确认）；' +
      '依赖它的插件会按 requires 级联禁用。至少保留一个启用插件。',
    'demo.settings.plugins.loading': '读取插件清单…',
    'demo.settings.plugins.ready': '共 {count} 个插件；开关即时生效，页面会刷新。',
    'demo.settings.plugins.unavailable': '当前没有可用环境（可能正在切换专业），请稍后重试。',
    'demo.settings.plugins.empty': '当前 profile 没有插件。',
    'demo.settings.plugins.retry': '重新读取',
    'demo.settings.plugins.none': '—',
    'demo.settings.plugins.column.name': '插件',
    'demo.settings.plugins.column.id': 'id',
    'demo.settings.plugins.column.type': '类型',
    'demo.settings.plugins.column.requires': '依赖（requires）',
    'demo.settings.plugins.column.enabled': '启用',
    'demo.settings.plugins.type.server': '服务端',
    'demo.settings.plugins.type.client': '客户端',
    'demo.settings.plugins.type.both': '服务端 + 客户端',
    'demo.settings.plugins.type.none': '—',
    'demo.settings.plugins.toggle-aria': '{action}「{name}」',
    'demo.settings.plugins.enable': '启用',
    'demo.settings.plugins.disable': '禁用',
    'demo.settings.plugins.applying': '正在重建运行时…',
    'demo.settings.plugins.reloading': '已更新，正在重新加载页面…',
    'demo.settings.plugins.unchanged': '状态未变化（可能是其它窗口已修改）。',
    'demo.settings.plugins.cancelled': '已取消：插件保持不变。',
    'demo.settings.plugins.no-confirm':
      '浏览器不支持确认对话框；为避免误操作，本次没有变更。',
    'demo.settings.plugins.confirm-enable-title': '启用插件',
    'demo.settings.plugins.confirm-disable-title': '禁用插件',
    'demo.settings.plugins.confirm-enable-label': '启用并刷新',
    'demo.settings.plugins.confirm-disable-label': '禁用并刷新',
    'demo.settings.plugins.confirm-cancel': '保持不变',
    'demo.settings.plugins.confirm-cascade-detail':
      '会按 requires 级联禁用依赖它的插件；整页刷新后当前项目会关闭，未保存的修改会丢失。',
    'demo.settings.plugins.failed': '操作失败：{message}',
    'demo.settings.plugins.network': '请求失败：{message}',
    'demo.settings.plugins.confirm-enable':
      '启用「{name}」（{id}）会重建运行时并整页刷新；当前打开的项目会关闭，' +
      '未保存的修改会丢失。\n\n确定继续吗？',
    'demo.settings.plugins.confirm-disable':
      '禁用「{name}」（{id}）会重建运行时并整页刷新；当前打开的项目会关闭，' +
      '未保存的修改会丢失。{cascade}\n\n确定继续吗？',
    'demo.settings.plugins.cascade': '\n\n会按 requires 级联禁用：{list}。',
    // ── 版本与更新（系统级分区） ──
    'demo.settings.updates.title': '版本与更新',
    'demo.settings.updates.description':
      '查看当前 BiO 版本、检查 npm 最新发布、安全安装更新或在必要时回滚与平滑重启。',
    'demo.settings.updates.current': '当前版本',
    'demo.settings.updates.latest': '最新版本',
    'demo.settings.updates.checkedAt': '上次检查',
    'demo.settings.updates.autoCheck': '启动时自动检查更新（仅匿名请求 npm 版本号，零遥测）',
    'demo.settings.updates.checkBtn': '检查更新',
    'demo.settings.updates.applyBtn': '立即更新',
    'demo.settings.updates.rollbackBtn': '回滚到上一版本',
    'demo.settings.updates.restartBtn': '立即重启生效',
    'demo.settings.updates.loading': '正在读取版本状态…',
    'demo.settings.updates.checking': '正在检查最新版本…',
    'demo.settings.updates.upToDate': '当前已是最新版本（v{version}）。',
    'demo.settings.updates.available': '发现新版本 v{latest}（当前 v{current}）。',
    'demo.settings.updates.availableBreaking':
      '发现跨主版本更新 v{latest}（当前 v{current}），建议先备份工程再升级。',
    'demo.settings.updates.disabled': '自动检查已关闭；可随时点击「检查更新」手动查询。',
    'demo.settings.updates.checkError': '检查失败：{message}',
    'demo.settings.updates.confirmApplyTitle': '安装版本更新',
    'demo.settings.updates.confirmApply':
      '即将把 BiO 从 v{current} 更新到 v{latest}。安装前会自动备份旧清单；安装失败时自动回滚，完成后需重启服务生效。确定继续吗？',
    'demo.settings.updates.confirmApplyOk': '开始更新',
    'demo.settings.updates.confirmCancel': '取消',
    'demo.settings.updates.confirmRollbackTitle': '回滚到上一版本',
    'demo.settings.updates.confirmRollback':
      '即将恢复上一次更新前备份的包清单，重启服务后生效。确定回滚吗？',
    'demo.settings.updates.confirmRollbackOk': '确认回滚',
    'demo.settings.updates.applying': '正在安装更新…',
    'demo.settings.updates.applied': '更新安装完成，请点击「立即重启生效」。',
    'demo.settings.updates.rolledBack': '已回滚清单快照，请点击「立即重启生效」。',
    'demo.settings.updates.restarting': '正在平滑重启并等待服务恢复…',
    'demo.settings.updates.reconnected': '服务已恢复，正在刷新页面…',
    'demo.settings.updates.restartTimeout': '等待服务恢复超时，请检查本地终端或手动刷新页面。',
    'demo.settings.updates.none': '—',
  },
  'en-US': {
    'demo.settings.connection': 'Connection',
    'demo.settings.actions': 'Actions',
    'demo.settings.plugins.title': 'Plugin manager',
    'demo.settings.plugins.description':
      'List the plugins of the current profile and enable/disable them; changes rebuild the runtime and reload the page.',
    'demo.settings.plugins.intro':
      'Disabling rebuilds the runtime and reloads the page; the open project is closed ' +
      '(unsaved changes are lost, you will be asked first); plugins that require it are ' +
      'disabled recursively. At least one plugin must stay enabled.',
    'demo.settings.plugins.loading': 'Loading plugin list…',
    'demo.settings.plugins.ready': '{count} plugins; toggles apply immediately and reload the page.',
    'demo.settings.plugins.unavailable':
      'No environment is available right now (a profile switch may be in progress). Try again later.',
    'demo.settings.plugins.empty': 'The current profile has no plugins.',
    'demo.settings.plugins.retry': 'Reload',
    'demo.settings.plugins.none': '—',
    'demo.settings.plugins.column.name': 'Plugin',
    'demo.settings.plugins.column.id': 'id',
    'demo.settings.plugins.column.type': 'Type',
    'demo.settings.plugins.column.requires': 'Requires',
    'demo.settings.plugins.column.enabled': 'Enabled',
    'demo.settings.plugins.type.server': 'Server',
    'demo.settings.plugins.type.client': 'Client',
    'demo.settings.plugins.type.both': 'Server + client',
    'demo.settings.plugins.type.none': '—',
    'demo.settings.plugins.toggle-aria': '{action} {name}',
    'demo.settings.plugins.enable': 'Enable',
    'demo.settings.plugins.disable': 'Disable',
    'demo.settings.plugins.applying': 'Rebuilding the runtime…',
    'demo.settings.plugins.reloading': 'Updated; reloading the page…',
    'demo.settings.plugins.unchanged': 'State unchanged (another window may have changed it).',
    'demo.settings.plugins.cancelled': 'Cancelled: plugins left unchanged.',
    'demo.settings.plugins.no-confirm':
      'This browser has no confirmation dialog; nothing was changed to avoid accidents.',
    'demo.settings.plugins.confirm-enable-title': 'Enable plugin', // needs-review
    'demo.settings.plugins.confirm-disable-title': 'Disable plugin', // needs-review
    'demo.settings.plugins.confirm-enable-label': 'Enable and reload', // needs-review
    'demo.settings.plugins.confirm-disable-label': 'Disable and reload', // needs-review
    'demo.settings.plugins.confirm-cancel': 'Keep unchanged', // needs-review
    'demo.settings.plugins.confirm-cascade-detail':
      'Plugins that require it are disabled recursively; the reload closes the open project and unsaved changes are lost.', // needs-review
    'demo.settings.plugins.failed': 'Failed: {message}',
    'demo.settings.plugins.network': 'Request failed: {message}',
    'demo.settings.plugins.confirm-enable':
      'Enabling {name} ({id}) rebuilds the runtime and reloads the page; the open project ' +
      'is closed and unsaved changes are lost.\n\nContinue?',
    'demo.settings.plugins.confirm-disable':
      'Disabling {name} ({id}) rebuilds the runtime and reloads the page; the open project ' +
      'is closed and unsaved changes are lost.{cascade}\n\nContinue?',
    'demo.settings.plugins.cascade': '\n\nThese plugins will be disabled recursively: {list}.',
    'demo.settings.updates.title': 'Version & Updates',
    'demo.settings.updates.description':
      'Inspect the installed BiO version, check npm releases, install updates safely, or roll back and restart.',
    'demo.settings.updates.current': 'Current version',
    'demo.settings.updates.latest': 'Latest version',
    'demo.settings.updates.checkedAt': 'Last checked',
    'demo.settings.updates.autoCheck':
      'Check for updates automatically on startup (anonymous npm version check, zero telemetry)',
    'demo.settings.updates.checkBtn': 'Check for updates',
    'demo.settings.updates.applyBtn': 'Update now',
    'demo.settings.updates.rollbackBtn': 'Roll back',
    'demo.settings.updates.restartBtn': 'Restart to apply',
    'demo.settings.updates.loading': 'Loading version status…',
    'demo.settings.updates.checking': 'Checking for updates…',
    'demo.settings.updates.upToDate': 'You are up to date (v{version}).',
    'demo.settings.updates.available': 'Update available: v{latest} (current v{current}).',
    'demo.settings.updates.availableBreaking':
      'Major update available: v{latest} (current v{current}). Back up projects before upgrading.',
    'demo.settings.updates.disabled':
      'Automatic update check is disabled. Click "Check for updates" anytime.',
    'demo.settings.updates.checkError': 'Update check failed: {message}',
    'demo.settings.updates.confirmApplyTitle': 'Install update',
    'demo.settings.updates.confirmApply':
      'Update BiO from v{current} to v{latest}? A backup snapshot is saved automatically and restored on failure. Restart is required afterwards.',
    'demo.settings.updates.confirmApplyOk': 'Install update',
    'demo.settings.updates.confirmCancel': 'Cancel',
    'demo.settings.updates.confirmRollbackTitle': 'Roll back update',
    'demo.settings.updates.confirmRollback':
      'Restore the previous package snapshot? Restart is required for rollback to take effect.',
    'demo.settings.updates.confirmRollbackOk': 'Roll back',
    'demo.settings.updates.applying': 'Installing update…',
    'demo.settings.updates.applied': 'Update installed. Click "Restart to apply".',
    'demo.settings.updates.rolledBack': 'Snapshot restored. Click "Restart to apply".',
    'demo.settings.updates.restarting': 'Restarting server and waiting for reconnection…',
    'demo.settings.updates.reconnected': 'Server is back online. Reloading page…',
    'demo.settings.updates.restartTimeout':
      'Timed out waiting for server restart. Check your terminal or refresh manually.',
    'demo.settings.updates.none': '—',
  },
})

/** 模型与单位（平台级约定，只读）。 */
export const modelSettings = {
  id: 'bio.model',
  title: '模型与单位',
  description: '平台级约定（L1s 共享基础服务），不属于任何单个专业插件。',
  order: 90,
  group: 'model',
  icon: '▦',
  render(container, context) {
    const doc = container.ownerDocument ?? globalThis.document
    const info = doc.createElement('dl')
    info.className = 'bio-kv'
    for (const [key, value] of [
      ['长度单位', '米（m）'],
      ['截面记号', '毫米（解析时一次换算）'],
      ['坐标系', '右手系，Z 轴向上'],
      ['自由度', '每节点 6 个自由度（3 平动 + 3 转动）'],
    ]) {
      const dt = doc.createElement('dt')
      dt.textContent = key
      const dd = doc.createElement('dd')
      dd.textContent = value
      info.append(dt, dd)
    }
    const card = context.ui.Card({ children: [info] })
    container.append(card.element)
    return () => card.destroy()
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
function createAiFeedback(ui) {
  const { Button, StatusChip } = ui
  // 状态不再塞进字段 label：底部一行 chip（服务端状态 / 测试结论各一枚）。
  const box = document.createElement('div')
  box.className = 'bio-settings-statusline'

  const statusChip = StatusChip({
    text: t('ai.settings.status-loading'),
    tone: 'muted',
  })
  statusChip.element.dataset.role = 'ai-settings-status'

  const detailChip = StatusChip({ text: '', tone: 'muted', className: 'is-wrap' })
  detailChip.element.dataset.role = 'ai-test-detail'
  detailChip.element.hidden = true

  const testButton = Button({
    label: t('ai.settings.test'),
    variant: 'primary',
    title: t('ai.settings.test-disabled'),
    disabled: true,
  })
  testButton.element.dataset.role = 'ai-test-connection'

  box.append(statusChip.element, detailChip.element)

  /** 最近一次 `/api/ai/status` 的结果；null = 还没读到。 */
  let lastStatus = null
  /** 最近一次测试结论；null = 没测过（或配置已变，旧结论作废）。 */
  let lastVerify = null
  /** 上一次刷新是否由"保存"触发（决定是否带「已保存 · 」前缀）。 */
  let lastSaved = false

  const setDetail = (text, tone) => {
    detailChip.update({ text, tone })
    detailChip.element.hidden = text === ''
    // 失败原因可能很长（含 HTTP 状态与原文）：截断后至少能用 tooltip 读全文。
    detailChip.update({ title: text === '' ? null : text })
  }

  const renderStatus = () => {
    if (lastStatus === null) return
    const prefix = lastSaved ? t('ai.settings.saved-prefix') : ''
    const configured = lastStatus.configured === true
    if (configured) {
      statusChip.update({
        text: `${prefix}${t('ai.settings.configured', {
          providerModel: providerModel(lastStatus) || '—',
        })}`,
        tone: 'ok',
      })
    } else {
      statusChip.update({
        text: `${prefix}${t('ai.settings.unconfigured')}`,
        tone: 'warn',
      })
    }
    testButton.update({
      disabled: !configured,
      title: configured ? '' : t('ai.settings.test-disabled'),
    })
    if (!configured) {
      // 配置没了，上一次"连接成功"的绿字必须作废——它描述的是旧配置。
      lastVerify = null
      setDetail('', 'muted')
    }
  }

  const renderVerify = () => {
    if (lastVerify === null) return
    if (lastVerify.ok === true) {
      const ms = String(Number.isFinite(lastVerify.latencyMs) ? Math.round(lastVerify.latencyMs) : 0)
      const model = lastVerify.model
      if (lastVerify.modelFound === false) {
        const count = Array.isArray(lastVerify.models) ? lastVerify.models.length : 0
        setDetail(t('ai.settings.test-ok-unlisted', { ms, model, count: String(count) }), 'warn')
      } else {
        setDetail(t('ai.settings.test-ok', { ms, model }), 'ok')
      }
      return
    }
    setDetail(t('ai.settings.test-failed', { error: lastVerify.error }), 'error')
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
      statusChip.update({
        text: t('ai.settings.status-failed', { error: messageOf(error) }),
        tone: 'error',
      })
      testButton.update({ disabled: true, title: t('ai.settings.test-disabled') })
    }
  }

  testButton.update({
    onClick: async () => {
      if (lastStatus?.configured !== true) return
      testButton.update({ disabled: true, label: t('ai.settings.testing') })
      setDetail('', 'muted')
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
        testButton.update({
          label: t('ai.settings.test'),
          disabled: lastStatus?.configured !== true,
        })
      }
    },
  })

  // 语言切换后，状态条与测试结论都要用新语言重画——但数据不重新请求
  // （状态是"最近一次真实结果"，切语言不该顺带刷新它）。
  const unsubscribeLocale = subscribeLocale(() => {
    renderStatus()
    renderVerify()
    testButton.update({ label: t('ai.settings.test') })
    if (lastStatus?.configured !== true) {
      testButton.update({ title: t('ai.settings.test-disabled') })
    }
  })

  return {
    /** 状态 chip 行（服务端状态 + 测试结论）。 */
    element: box,
    /** 「测试连接」主按钮句柄；由分区的「操作」卡片放到操作区。 */
    testButton,
    /** 重新问一次服务端状态；`saved=true` 时加「已保存 · 」前缀。 */
    refresh,
    dispose() {
      unsubscribeLocale()
      statusChip.destroy()
      detailChip.destroy()
      testButton.destroy()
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
      render(container, context) {
        const { Button, Card, Spacer, Toolbar } = context.ui
        const overridden = new Set(Object.keys(entry.user ?? {}))
        // AI 分区底部要挂"服务端真实状态"，保存/恢复后由它重新求值。
        let feedback = null

        // AI 分成「连接」「操作」两张卡；其它插件配置一张卡即可。
        const fieldsCard = Card({
          ...(isAi ? { title: t('demo.settings.connection') } : {}),
        })
        const formHost = document.createElement('div')
        fieldsCard.body.append(formHost)
        container.append(fieldsCard.element)

        const form = context.ui.renderConfigForm(formHost, entry.schema, {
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
        if (isAi) feedback = createAiFeedback(context.ui)

        const note = document.createElement('span')
        note.className = 'bio-settings-actions-note'
        note.textContent = '改动即时生效，不需要重启'
        const resetButton = Button({
          label: '恢复默认',
          onClick: async () => {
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
          },
        })
        const toolbar = Toolbar({
          children: [
            note,
            Spacer().element,
            resetButton.element,
            ...(feedback !== null ? [feedback.testButton.element] : []),
          ],
        })

        const actionsCard = Card({
          ...(isAi ? { title: t('demo.settings.actions') } : {}),
          children: [toolbar.element],
        })
        if (feedback !== null) {
          actionsCard.body.append(feedback.element)
          // 重开设置页就立刻求值：用户上次保存后离开，回来看到的应是服务端现状
          void feedback.refresh()
        }
        container.append(actionsCard.element)

        return () => {
          if (feedback !== null) feedback.dispose()
          form.dispose()
          toolbar.destroy()
          resetButton.destroy()
          actionsCard.destroy()
          fieldsCard.destroy()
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

/**
 * 插件类型标签。
 *
 * 清单没有显式的 server/client 类型（`entry` 是每个插件都有的 loader 入口），
 * 这里按服务端/客户端的**贡献面**显示：`server = 声明了 provides/capabilities/
 * requires/recommends`，`client = 有 client 模块`。与 `src/plugin-overrides.ts`
 * 的 `pluginList` 同口径，前端不单独推导。
 */
function pluginTypeLabel(entry) {
  if (entry.server === true && entry.client === true) {
    return t('demo.settings.plugins.type.both')
  }
  if (entry.server === true) return t('demo.settings.plugins.type.server')
  if (entry.client === true) return t('demo.settings.plugins.type.client')
  return t('demo.settings.plugins.type.none')
}

/**
 * 从 `/api/plugins` 的列表推导"禁用 id 时会级联禁用谁"。
 *
 * 与服务端 `closeDisabled` 同一条规则（只沿 `requires` 传递）：确认对话框
 * 必须先把级联项说清楚，不能等服务端返回 409 才发现"还关了一个"。
 * 服务端仍是权威——它计算的是基础清单，这里的列表来自同一份清单。
 */
function pluginCascadeFromList(entries, id) {
  const disabled = new Set([id])
  let changed = true
  while (changed) {
    changed = false
    for (const entry of entries) {
      if (disabled.has(entry.id)) continue
      if ((entry.requires ?? []).some((required) => disabled.has(required))) {
        disabled.add(entry.id)
        changed = true
      }
    }
  }
  return entries.filter((entry) => entry.id !== id && disabled.has(entry.id))
}

/**
 * 插件管理分区（**宿主级**，不是某个插件自己的配置）。
 *
 * 为什么放在设置页而不是插件里：它管理的是"当前 profile 装了什么"，
 * 属于应用装配，不属于任何一个插件；任何插件都不该能关掉别的插件。
 *
 * ## 交互契约
 *
 *  - 打开分区时 GET `/api/plugins`（服务端权威：清单 + 禁用集合 + 类型）；
 *  - 每次切换先弹确认（说明重建运行时会关闭项目、禁用会级联谁）——
 *    **不静默级联**；
 *  - POST `/api/plugins/toggle` 带 `confirm:true`；成功响应 `reload:true`
 *    后 `location.replace('/')`（与切换专业同一条"整页重载丢弃旧界面"的
 *    保证），失败只更新状态行、不回滚页面；
 *  - 开关是"重建运行时"而不是热卸载：旧界面/旧插件实例由整页重载丢弃。
 */
export function createPluginManagerSection() {
  return {
    id: 'bio.plugins.manage',
    title: t('demo.settings.plugins.title'),
    description: t('demo.settings.plugins.description'),
    // 插件配置分区是 order 20；管理排在其后。
    order: 90,
    group: 'plugins',
    icon: '⬡',
    render(container, context) {
      const { Button, Card, StatusChip, Switch } = context.ui
      const doc = container.ownerDocument ?? globalThis.document
      // 不再给 Card 加第二个「插件管理」标题：section 已经画了标题 + 说明，
      // 卡片再写一遍就是同一层级重复两遍（P155 视觉复核）。
      const card = Card({})
      container.append(card.element)

      const intro = doc.createElement('p')
      intro.className = 'bio-muted'
      intro.textContent = t('demo.settings.plugins.intro')
      card.body.append(intro)

      const tableHost = doc.createElement('div')
      tableHost.className = 'bio-scroll-x'
      const table = doc.createElement('table')
      table.className = 'bio-table'
      // 设置页底下可能还有工作台自己的 .bio-table；给验收/测试一个稳定选择器。
      table.dataset.role = 'plugin-manager-table'
      const thead = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const key of ['name', 'id', 'type', 'requires', 'enabled']) {
        const th = doc.createElement('th')
        th.textContent = t(`demo.settings.plugins.column.${key}`)
        headRow.append(th)
      }
      thead.append(headRow)
      const tbody = doc.createElement('tbody')
      table.append(thead, tbody)
      tableHost.append(table)

      const status = StatusChip({ text: t('demo.settings.plugins.loading'), tone: 'muted' })
      status.element.dataset.role = 'plugin-manager-status'
      const retry = Button({
        label: t('demo.settings.plugins.retry'),
        variant: 'secondary',
        onClick: () => {
          void refresh()
        },
      })
      retry.element.dataset.role = 'plugin-manager-retry'
      retry.element.hidden = true

      const statusLine = doc.createElement('div')
      statusLine.className = 'bio-settings-statusline'
      statusLine.append(status.element, retry.element)
      card.body.append(tableHost, statusLine)

      /** 服务端返回的插件清单（含禁用项）；只在这里改，不自行推导 enabled。 */
      let entries = []
      /** 当前表格里的 Switch 句柄（卸载/重绘时销毁，失败时回写 checked）。 */
      let switches = []
      let busy = false
      let disposed = false

      const setStatus = (text, tone = 'muted') => status.update({ text, tone })

      const setBusy = (next) => {
        busy = next
        for (const handle of switches) handle.update({ disabled: next })
        retry.update({ disabled: next })
      }

      const clearRows = () => {
        for (const handle of switches) handle.destroy()
        switches = []
        tbody.textContent = ''
      }

      const findSwitch = (id) =>
        switches.find((handle) => handle.element.dataset.pluginId === id)

      /** 按当前 `entries` 重画表格（每次都是服务端最新状态）。 */
      const renderRows = () => {
        clearRows()
        if (entries.length === 0) {
          const row = doc.createElement('tr')
          const cell = doc.createElement('td')
          cell.colSpan = 5
          cell.textContent = t('demo.settings.plugins.empty')
          row.append(cell)
          tbody.append(row)
          return
        }
        for (const entry of entries) {
          const row = doc.createElement('tr')
          row.dataset.pluginId = entry.id
          row.dataset.enabled = entry.enabled === true ? 'true' : 'false'

          const nameCell = doc.createElement('td')
          nameCell.textContent = entry.name
          if (entry.note) {
            const note = doc.createElement('div')
            note.className = 'bio-muted'
            note.textContent = entry.note
            nameCell.append(note)
          }

          const idCell = doc.createElement('td')
          const code = doc.createElement('code')
          code.className = 'bio-code'
          code.textContent = entry.id
          idCell.append(code)

          const typeCell = doc.createElement('td')
          typeCell.textContent = pluginTypeLabel(entry)

          const requiresCell = doc.createElement('td')
          const requires = Array.isArray(entry.requires) ? entry.requires : []
          requiresCell.textContent =
            requires.length === 0 ? t('demo.settings.plugins.none') : requires.join(', ')

          const switchCell = doc.createElement('td')
          const handle = Switch({
            checked: entry.enabled === true,
            label: '',
            ariaLabel: t('demo.settings.plugins.toggle-aria', {
              action: entry.enabled
                ? t('demo.settings.plugins.disable')
                : t('demo.settings.plugins.enable'),
              name: entry.name,
            }),
            onChange: (checked) => {
              void toggle(entry, checked)
            },
          })
          handle.element.dataset.role = 'plugin-toggle'
          handle.element.dataset.pluginId = entry.id
          handle.element.disabled = busy
          switches.push(handle)
          switchCell.append(handle.element)

          row.append(nameCell, idCell, typeCell, requiresCell, switchCell)
          tbody.append(row)
        }
      }

      /** 读一次服务端清单（切分区/重试都走这里）。 */
      const refresh = async () => {
        if (disposed || busy) return
        setBusy(true)
        setStatus(t('demo.settings.plugins.loading'))
        clearRows()
        try {
          const response = await fetch('/api/plugins')
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (disposed) return
          if (!response.ok || payload?.ok !== true) {
            const message =
              typeof payload?.error?.message === 'string' && payload.error.message !== ''
                ? payload.error.message
                : `HTTP ${response.status}`
            setStatus(
              response.status === 503
                ? t('demo.settings.plugins.unavailable')
                : t('demo.settings.plugins.failed', { message }),
              'error',
            )
            retry.element.hidden = false
            return
          }
          entries = Array.isArray(payload.plugins) ? payload.plugins : []
          renderRows()
          retry.element.hidden = true
          const warnings = Array.isArray(payload.warnings)
            ? payload.warnings.filter((item) => typeof item === 'string' && item !== '')
            : []
          if (warnings.length > 0) {
            // 读文件/规范化阶段的告警：原样显示，不在这里改写。
            setStatus(warnings.join('；'), 'warn')
          } else {
            setStatus(t('demo.settings.plugins.ready', { count: entries.length }), 'muted')
          }
        } catch (error) {
          if (disposed) return
          setStatus(
            t('demo.settings.plugins.network', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
          retry.element.hidden = false
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      /**
       * 提交一次开关。
       *
       * Switch 自己已经翻转了视觉状态；确认取消 / 任何失败都要回写原值，
       * 否则界面会显示"已禁用"而服务端其实没变。
       */
      const toggle = async (entry, nextEnabled) => {
        if (disposed || busy) return
        const revert = () => {
          findSwitch(entry.id)?.update({ checked: entry.enabled === true })
        }
        const cascade = nextEnabled ? [] : pluginCascadeFromList(entries, entry.id)
        const cascadeText =
          cascade.length === 0
            ? ''
            : t('demo.settings.plugins.cascade', {
                list: cascade.map((item) => `${item.name}（${item.id}）`).join('、'),
              })
        const message = nextEnabled
          ? t('demo.settings.plugins.confirm-enable', {
              name: entry.name,
              id: entry.id,
            })
          : t('demo.settings.plugins.confirm-disable', {
              name: entry.name,
              id: entry.id,
              cascade: cascadeText,
            })

        // P155：确认走统一消息对话框（深色主题、致命操作红色主操作），
        // 不再用浏览器原生 confirm。
        // 确认能力由设置分区上下文注入（bio-ui 统一消息对话框，P155）。
        const confirmed = await context.ui.confirm({
          title: nextEnabled
            ? t('demo.settings.plugins.confirm-enable-title')
            : t('demo.settings.plugins.confirm-disable-title'),
          message,
          ...(cascade.length === 0
            ? {}
            : { detail: t('demo.settings.plugins.confirm-cascade-detail') }),
          confirmLabel: nextEnabled
            ? t('demo.settings.plugins.confirm-enable-label')
            : t('demo.settings.plugins.confirm-disable-label'),
          cancelLabel: t('demo.settings.plugins.confirm-cancel'),
          tone: nextEnabled ? 'default' : 'danger',
        })
        if (!confirmed) {
          setStatus(t('demo.settings.plugins.cancelled'), 'muted')
          revert()
          return
        }

        setBusy(true)
        setStatus(t('demo.settings.plugins.applying'))
        try {
          const response = await fetch('/api/plugins/toggle', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            // confirm:true 表示"客户端已经问过用户"；服务端不再二次确认。
            body: JSON.stringify({ id: entry.id, enabled: nextEnabled, confirm: true }),
          })
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (disposed) return
          if (!response.ok) {
            const message =
              typeof payload?.error?.message === 'string' && payload.error.message !== ''
                ? payload.error.message
                : `HTTP ${response.status}`
            // 409（依赖/最后一个/需要确认）与 500（回滚/持久化）都原样透出。
            setStatus(t('demo.settings.plugins.failed', { message }), 'error')
            revert()
            return
          }
          if (payload?.reload === true) {
            setStatus(t('demo.settings.plugins.reloading'), 'ok')
            // 整页重载：新页面只按新的 clientModules 装配。旧插件实例/旧界面
            // 由浏览器整页卸载丢弃——这就是不做"原地热插拔"的产品保证。
            globalThis.location?.replace?.('/')
            return
          }
          // 幂等：服务端说状态本来就是这样，不重载，重新拉一次以对齐表格。
          setStatus(t('demo.settings.plugins.unchanged'), 'muted')
          // 必须先解除 busy：refresh 自己会拒绝在 busy 时重入（防止并发请求）。
          setBusy(false)
          void refresh()
        } catch (error) {
          if (disposed) return
          setStatus(
            t('demo.settings.plugins.network', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
          revert()
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      void refresh()

      return () => {
        disposed = true
        clearRows()
        retry.destroy()
        status.destroy()
        statusLine.remove()
        tableHost.remove()
        card.destroy()
      }
    },
  }
}

/**
 * 系统级「版本与更新」设置分区（Phase 1）：
 * 展示当前版本 vs 最新版本、自动检查开关、手动检查、SSE 进度安装、回滚与平滑重启。
 */
export function createUpdatesSection(options = {}) {
  const onStatusChange = typeof options.onStatusChange === 'function' ? options.onStatusChange : null
  return {
    id: 'bio.system.updates',
    title: t('demo.settings.updates.title'),
    description: t('demo.settings.updates.description'),
    order: 95,
    group: 'project',
    icon: '↻',
    render(container, context) {
      const { Button, Card, StatusChip, Switch } = context.ui
      const doc = container.ownerDocument ?? globalThis.document
      const card = Card({})
      container.append(card.element)

      const table = doc.createElement('table')
      table.className = 'bio-table'
      table.dataset.role = 'updates-info-table'
      const tbody = doc.createElement('tbody')
      table.append(tbody)

      const makeRow = (labelKey) => {
        const tr = doc.createElement('tr')
        const th = doc.createElement('th')
        th.textContent = t(labelKey)
        const td = doc.createElement('td')
        td.textContent = t('demo.settings.updates.none')
        tr.append(th, td)
        tbody.append(tr)
        return td
      }

      const currentCell = makeRow('demo.settings.updates.current')
      const latestCell = makeRow('demo.settings.updates.latest')
      const checkedCell = makeRow('demo.settings.updates.checkedAt')

      const prefRow = doc.createElement('div')
      prefRow.className = 'bio-settings-statusline'
      const autoLabel = doc.createElement('span')
      autoLabel.className = 'bio-muted'
      autoLabel.textContent = t('demo.settings.updates.autoCheck')
      const autoSwitch = Switch({
        checked: true,
        ariaLabel: t('demo.settings.updates.autoCheck'),
        onChange: (checked) => {
          void toggleAutoCheck(checked)
        },
      })
      autoSwitch.element.dataset.role = 'updates-auto-check'
      prefRow.append(autoSwitch.element, autoLabel)

      const status = StatusChip({ text: t('demo.settings.updates.loading'), tone: 'muted' })
      status.element.dataset.role = 'updates-status'

      const checkBtn = Button({
        label: t('demo.settings.updates.checkBtn'),
        variant: 'secondary',
        onClick: () => {
          void runCheck()
        },
      })
      checkBtn.element.dataset.role = 'updates-check-btn'

      const applyBtn = Button({
        label: t('demo.settings.updates.applyBtn'),
        variant: 'primary',
        onClick: () => {
          void runApply()
        },
      })
      applyBtn.element.dataset.role = 'updates-apply-btn'
      applyBtn.element.hidden = true

      const rollbackBtn = Button({
        label: t('demo.settings.updates.rollbackBtn'),
        variant: 'secondary',
        onClick: () => {
          void runRollback()
        },
      })
      rollbackBtn.element.dataset.role = 'updates-rollback-btn'
      rollbackBtn.element.hidden = true

      const restartBtn = Button({
        label: t('demo.settings.updates.restartBtn'),
        variant: 'primary',
        onClick: () => {
          void runRestart()
        },
      })
      restartBtn.element.dataset.role = 'updates-restart-btn'
      restartBtn.element.hidden = true

      const actions = doc.createElement('div')
      actions.className = 'bio-settings-statusline'
      actions.append(checkBtn.element, applyBtn.element, rollbackBtn.element, restartBtn.element)

      const statusLine = doc.createElement('div')
      statusLine.className = 'bio-settings-statusline'
      statusLine.append(status.element)

      card.body.append(table, prefRow, actions, statusLine)

      let disposed = false
      let busy = false
      let currentState = null
      let needsRestart = false

      const setStatus = (text, tone = 'muted') => status.update({ text, tone })

      const setBusy = (next) => {
        busy = next
        checkBtn.update({ disabled: next })
        applyBtn.update({ disabled: next })
        rollbackBtn.update({ disabled: next })
        restartBtn.update({ disabled: next })
        autoSwitch.update({ disabled: next })
      }

      const renderState = (data) => {
        currentState = data
        onStatusChange?.(data)
        currentCell.textContent = data?.currentVersion ? `v${data.currentVersion}` : t('demo.settings.updates.none')
        latestCell.textContent = data?.latestVersion ? `v${data.latestVersion}` : t('demo.settings.updates.none')
        checkedCell.textContent = data?.checkedAt ? String(data.checkedAt) : t('demo.settings.updates.none')
        if (typeof data?.autoCheckEnabled === 'boolean') {
          autoSwitch.update({ checked: data.autoCheckEnabled })
        }
        applyBtn.element.hidden = !(data?.hasUpdate === true && typeof data?.latestVersion === 'string')
        rollbackBtn.element.hidden = data?.hasRollbackSnapshot !== true
        restartBtn.element.hidden = !needsRestart

        if (needsRestart) return
        if (data?.error) {
          setStatus(t('demo.settings.updates.checkError', { message: data.error }), 'error')
        } else if (data?.hasUpdate === true && data?.latestVersion) {
          setStatus(
            t(
              data.isBreaking
                ? 'demo.settings.updates.availableBreaking'
                : 'demo.settings.updates.available',
              { latest: data.latestVersion, current: data.currentVersion },
            ),
            data.isBreaking ? 'warn' : 'ok',
          )
        } else if (data?.enabled === false) {
          setStatus(t('demo.settings.updates.disabled'), 'muted')
        } else if (data?.currentVersion) {
          setStatus(t('demo.settings.updates.upToDate', { version: data.currentVersion }), 'ok')
        }
      }

      const load = async () => {
        try {
          const res = await fetch('/api/system/update')
          const data = await res.json()
          if (disposed) return
          if (!res.ok) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: data?.error?.message ?? `HTTP ${res.status}`,
              }),
              'error',
            )
            return
          }
          renderState(data)
        } catch (error) {
          if (!disposed) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        }
      }

      const runCheck = async () => {
        if (busy) return
        setBusy(true)
        setStatus(t('demo.settings.updates.checking'), 'muted')
        try {
          const res = await fetch('/api/system/update/check', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const data = await res.json()
          if (disposed) return
          if (!res.ok) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: data?.error?.message ?? `HTTP ${res.status}`,
              }),
              'error',
            )
            return
          }
          renderState(data)
        } catch (error) {
          if (!disposed) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const toggleAutoCheck = async (enabled) => {
        if (busy) return
        setBusy(true)
        try {
          const res = await fetch('/api/system/update/preferences', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ autoCheckEnabled: enabled }),
          })
          const data = await res.json()
          if (disposed) return
          if (res.ok) {
            renderState(data)
          } else {
            autoSwitch.update({ checked: !enabled })
            setStatus(
              t('demo.settings.updates.checkError', {
                message: data?.error?.message ?? `HTTP ${res.status}`,
              }),
              'error',
            )
          }
        } catch (error) {
          if (!disposed) {
            autoSwitch.update({ checked: !enabled })
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const runApply = async () => {
        if (busy || !currentState?.latestVersion) return
        const confirmFn = context.ui?.confirm
        if (typeof confirmFn === 'function') {
          const ok = await confirmFn({
            title: t('demo.settings.updates.confirmApplyTitle'),
            message: t('demo.settings.updates.confirmApply', {
              current: currentState.currentVersion,
              latest: currentState.latestVersion,
            }),
            confirmLabel: t('demo.settings.updates.confirmApplyOk'),
            cancelLabel: t('demo.settings.updates.confirmCancel'),
          })
          if (!ok) return
        }

        setBusy(true)
        setStatus(t('demo.settings.updates.applying'), 'muted')
        try {
          const res = await fetch('/api/system/update/apply', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ confirm: true }),
          })
          const ct = res.headers.get('content-type') ?? ''
          if (!res.ok || !ct.includes('text/event-stream')) {
            const data = await res.json().catch(() => null)
            setStatus(
              t('demo.settings.updates.checkError', {
                message: data?.error?.message ?? `HTTP ${res.status}`,
              }),
              'error',
            )
            return
          }
          const reader = res.body?.getReader?.()
          if (!reader) return
          const decoder = new TextDecoder()
          let buffer = ''
          let currentEvent = 'message'
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split('\n')
            buffer = lines.pop() ?? ''
            for (const rawLine of lines) {
              const line = rawLine.trim()
              if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim()
              } else if (line.startsWith('data:')) {
                const payload = JSON.parse(line.slice(5).trim())
                if (disposed) return
                if (currentEvent === 'progress' && typeof payload?.detail === 'string') {
                  setStatus(payload.detail, 'muted')
                } else if (currentEvent === 'result') {
                  if (payload?.ok === true) {
                    needsRestart = true
                    restartBtn.element.hidden = false
                    setStatus(t('demo.settings.updates.applied'), 'ok')
                  } else {
                    setStatus(payload?.message ?? t('demo.settings.updates.checkError', { message: 'failed' }), 'error')
                  }
                } else if (currentEvent === 'error') {
                  setStatus(
                    t('demo.settings.updates.checkError', { message: payload?.message ?? 'error' }),
                    'error',
                  )
                }
              }
            }
          }
        } catch (error) {
          if (!disposed) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const runRollback = async () => {
        if (busy) return
        const confirmFn = context.ui?.confirm
        if (typeof confirmFn === 'function') {
          const ok = await confirmFn({
            title: t('demo.settings.updates.confirmRollbackTitle'),
            message: t('demo.settings.updates.confirmRollback'),
            confirmLabel: t('demo.settings.updates.confirmRollbackOk'),
            cancelLabel: t('demo.settings.updates.confirmCancel'),
            tone: 'danger',
          })
          if (!ok) return
        }
        setBusy(true)
        try {
          const res = await fetch('/api/system/update/rollback', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const data = await res.json()
          if (disposed) return
          if (!res.ok) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: data?.error?.message ?? `HTTP ${res.status}`,
              }),
              'error',
            )
            return
          }
          needsRestart = true
          restartBtn.element.hidden = false
          setStatus(data?.message ?? t('demo.settings.updates.rolledBack'), 'ok')
        } catch (error) {
          if (!disposed) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const runRestart = async () => {
        if (busy) return
        setBusy(true)
        setStatus(t('demo.settings.updates.restarting'), 'muted')
        try {
          await fetch('/api/system/update/restart', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
        } catch {
          // 服务端正在优雅退出，连接断开属于预期
        }
        const deadline = Date.now() + 30000
        while (Date.now() < deadline) {
          if (disposed) return
          await new Promise((r) => setTimeout(r, 600))
          try {
            const res = await fetch('/api/health', { cache: 'no-store' })
            if (res.ok) {
              setStatus(t('demo.settings.updates.reconnected'), 'ok')
              globalThis.location?.reload?.()
              return
            }
          } catch {
            // 等待新进程就绪
          }
        }
        if (!disposed) {
          setBusy(false)
          setStatus(t('demo.settings.updates.restartTimeout'), 'warn')
        }
      }

      void load()

      return () => {
        disposed = true
        checkBtn.destroy()
        applyBtn.destroy()
        rollbackBtn.destroy()
        restartBtn.destroy()
        autoSwitch.destroy()
        status.destroy()
        statusLine.remove()
        actions.remove()
        prefRow.remove()
        table.remove()
        card.destroy()
      }
    },
  }
}
