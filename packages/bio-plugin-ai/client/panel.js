/**
 * AI 助手面板。
 *
 * 面板只做三件事：显示对话、发请求、把工具调用过程**如实**列出来。
 * 另加一件：**不可恢复的操作要在这里问用户**——图元级的改动可以撤销，
 * 直接做；写盘不行，必须点一次"确认执行"。
 * 决策逻辑全在 `agent.js`——这里不判断"该调哪个工具"，也不编造结果。
 *
 * 工具来自 `window.__draftTools`（另一个插件提供的），所以这个面板
 * 天然与 CAD 解耦：没有 CAD 时它会说自己没有图纸能力，而不是给假按钮。
 */

import { createAgent } from './agent.js'

/** 调一次服务端代理；密钥留在服务端。 */
async function postChat(request, signal) {
  const response = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.error ?? `AI 代理返回 ${response.status}`)
  return payload
}

export const aiChatPanel = {
  id: 'ai-chat',
  title: 'AI 助手',
  slot: 'right',
  order: 40,
  icon: '✦',
  mount(container) {
    const pad = document.createElement('div')
    pad.className = 'bio-panel-pad'
    pad.style.cssText = 'display:flex;flex-direction:column;gap:8px;height:100%'

    const transcript = document.createElement('div')
    transcript.style.cssText =
      'flex:1;min-height:120px;overflow:auto;display:flex;flex-direction:column;gap:6px;font-size:12px;line-height:1.55'

    const form = document.createElement('form')
    form.style.cssText = 'display:flex;gap:6px'
    const input = document.createElement('input')
    input.type = 'text'
    input.placeholder = '说说要改什么，例如：把轴网上的柱往右移 3000'
    input.style.cssText =
      'flex:1;min-width:0;padding:6px 8px;border:1px solid rgba(255,255,255,.14);border-radius:6px;background:rgba(255,255,255,.04);color:inherit;font:inherit'
    const send = document.createElement('button')
    send.type = 'submit'
    send.textContent = '发送'
    send.style.cssText =
      'padding:6px 12px;border:1px solid rgba(255,255,255,.18);border-radius:6px;background:rgba(255,255,255,.08);color:inherit;font:inherit;cursor:pointer'
    form.append(input, send)

    const status = document.createElement('p')
    status.className = 'bio-muted'
    status.style.cssText = 'margin:0;font-size:11px'

    pad.append(transcript, form, status)
    container.append(pad)

    const abort = new AbortController()
    let history = []
    let busy = false

    /** 追加一行。`kind` 决定颜色与缩进。 */
    const line = (text, kind = 'assistant') => {
      const row = document.createElement('div')
      const styles = {
        user: 'color:#8fd6ff',
        assistant: '',
        tool: 'color:#8e9aa8;font-size:11px;padding-left:8px',
        error: 'color:#ff8f8f',
      }
      row.style.cssText = styles[kind] ?? ''
      row.style.whiteSpace = 'pre-wrap'
      row.textContent =
        kind === 'user' ? `你：${text}` : kind === 'tool' ? `· ${text}` : kind === 'error' ? `！${text}` : text
      transcript.append(row)
      transcript.scrollTop = transcript.scrollHeight
    }

    /**
     * 问用户"要不要执行这个不可恢复的操作"。
     *
     * 返回 Promise 而不是直接改界面：确认是**调用方**（也就是这里）的职责，
     * 模型只有提议权。
     */
    const askConfirm = (request) =>
      new Promise((resolve) => {
        const row = document.createElement('div')
        row.style.cssText =
          'border:1px solid rgba(255,208,143,.45);border-radius:6px;padding:8px;display:flex;flex-direction:column;gap:6px'

        const text = document.createElement('div')
        text.style.cssText = 'font-size:11px;color:#ffd08f;white-space:pre-wrap'
        text.textContent = `${request.message}\n参数：${JSON.stringify(request.arguments)}`

        const actions = document.createElement('div')
        actions.style.cssText = 'display:flex;gap:6px'
        const yes = document.createElement('button')
        yes.textContent = '确认执行'
        const no = document.createElement('button')
        no.textContent = '取消'
        for (const button of [yes, no]) {
          button.type = 'button'
          button.style.cssText =
            'padding:3px 10px;border:1px solid rgba(255,255,255,.18);border-radius:6px;background:rgba(255,255,255,.08);color:inherit;font:inherit;cursor:pointer'
        }
        actions.append(yes, no)
        row.append(text, actions)
        transcript.append(row)
        transcript.scrollTop = transcript.scrollHeight

        let settled = false
        const finish = (allowed) => {
          if (settled) return
          settled = true
          abort.signal.removeEventListener('abort', onAbort)
          row.remove()
          resolve(allowed)
        }
        const onAbort = () => finish(false)
        abort.signal.addEventListener('abort', onAbort)
        yes.addEventListener('click', () => finish(true))
        no.addEventListener('click', () => finish(false))
      })

    const refreshStatus = async () => {
      try {
        const response = await fetch('/api/ai/status', { signal: abort.signal })
        const payload = response.ok ? await response.json() : null
        if (payload === null) {
          status.textContent = '宿主没有提供 AI 代理。'
          return
        }
        status.textContent = payload.configured
          ? `模型：${payload.model}`
          : '未配置 API Key：设置 BIO_AI_API_KEY 后重启宿主。'
      } catch {
        status.textContent = '无法读取 AI 状态。'
      }
    }

    void refreshStatus()

    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      const text = input.value.trim()
      if (text === '' || busy) return

      const tools = window.__draftTools
      if (tools === undefined || tools === null) {
        line('当前没有图纸能力：图纸视口还没挂载。', 'error')
        return
      }

      input.value = ''
      line(text, 'user')
      busy = true
      send.disabled = true
      status.textContent = '思考中…'

      try {
        const agent = createAgent({
          chat: (request) => postChat(request, abort.signal),
          tools,
          onConfirm: askConfirm,
        })
        const result = await agent.run(text, {
          history,
          onEvent: (progress) => {
            if (progress.type === 'tool') {
              line(`${progress.name} → ${progress.message}`, 'tool')
            }
          },
        })
        // 下一轮只带对话（去掉系统提示词与工具过程），避免上下文越滚越大
        history = result.messages.filter(
          (message) => message.role === 'user' || message.role === 'assistant',
        )
        history = history.map(({ role, content }) => ({ role, content: content ?? '' }))
        line(result.text, 'assistant')
      } catch (error) {
        line(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        busy = false
        send.disabled = false
        status.textContent = '改错了可以直接说"撤销"。'
      }
    })

    return () => {
      abort.abort()
    }
  },
}
