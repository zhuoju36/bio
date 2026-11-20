/**
 * 工具调用循环：把用户的自然语言变成一串工具调用，再把结果喂回模型。
 *
 * 这一层是**纯逻辑**：不给它 DOM、不给它 fetch，只给它一个 `chat` 函数和一个
 * 工具入口，因此可以在 Node 里用假模型把每条分支跑完
 * （见 `test/agent.test.js`）。面板只负责画。
 *
 * 三条刻意的决定：
 *
 * 1. **工具结果回给模型的是规范值（JSON），不是给人看的那句话。**
 *    `content` 是给人看的，模型要的是 `{ ok, result }`——两者混在一起，
 *    模型就会去解析散文取 id，而那是这类系统最常见的隐性 bug。
 * 2. **工具失败不中断循环。** 模型看到 `{ ok: false, error, issues }` 才能自我修正；
 *    把异常抛到界面上，等于把一次本来能自愈的调用变成一次失败。
 * 3. **有上限。** 每轮最多 `maxSteps` 次工具调用，到顶就停下并如实说明——
 *    没有上限的循环会烧掉额度，也会让"它到底在干什么"变得不可解释。
 */

/** 系统提示词：这些字决定了模型会不会乱猜 id。 */
export const DEFAULT_SYSTEM_PROMPT = [
  '你是 bio 的图纸助手，通过工具操作用户**当前打开**的那张二维图纸。',
  '',
  '工作规则：',
  '1. 改图前先调 cad.get_state，看清当前选中了什么；要定位图元就用 cad.query_entities 拿 id。',
  '2. **不要编造图元 id 或坐标。** 工具报"图元不存在"时，用 query 重新定位，不要把同一个 id 再试一遍。',
  '3. 一次工具调用就是一个撤销步；改错了用 cad.undo 回退。',
  '4. 不可恢复的操作（例如写盘）会返回 requiresConfirmation：把它转告用户并等确认，不要自己重试。',
  '5. 做完用一两句中文说明改了什么、涉及几个图元；不要复述坐标，也不要贴工具返回的原始 JSON。',
].join('\n')

/** 单个工具 → OpenAI 的 function 声明。 */
function toToolSchema(fn) {
  return {
    type: 'function',
    function: { name: fn.name, description: fn.description, parameters: fn.parameters },
  }
}

/** 规范值 → 回给模型的 JSON。 */
function toModelPayload(outcome) {
  if (outcome.ok) return { ok: true, result: outcome.value }
  return {
    ok: false,
    error: outcome.error,
    // 这两个标记必须带给模型：否则它既不知道"差一个确认"，也不知道"用户拒了"
    ...(outcome.issues === undefined ? {} : { issues: outcome.issues }),
    ...(outcome.requiresConfirmation === true ? { requiresConfirmation: true } : {}),
    ...(outcome.cancelled === true ? { cancelled: true } : {}),
  }
}

/** 规范值 → 面板上那一行人话。 */
function toHumanText(outcome) {
  if (!outcome.ok) return outcome.error
  const first = Array.isArray(outcome.content) ? outcome.content[0] : undefined
  return first?.text ?? '已完成'
}

/**
 * 建一个工具调用循环。
 *
 * @param options.chat 发一轮对话：`({ messages, tools }) => ({ message })`。
 *   `message` 可能是纯文本，也可能带 `tool_calls`。
 * @param options.tools 工具入口（`window.__draftTools`）：需要 `functions()` 与 `call()`。
 * @param options.maxSteps 单轮最多几次工具调用，缺省 8。
 * @param options.systemPrompt 覆盖默认系统提示词。
 * @param options.onConfirm 需要用户确认时调用：`(request) => Promise<boolean>`。
 *   不给的话，`requiresConfirmation` 会原样回给模型，由它转告用户。
 */
export function createAgent(options) {
  const { chat, tools } = options ?? {}
  if (typeof chat !== 'function') {
    throw new Error('createAgent 需要一个 chat 函数')
  }
  if (tools === undefined || tools === null || typeof tools.call !== 'function') {
    throw new Error('createAgent 需要工具入口（工具表的 call 与 functions）')
  }
  const maxSteps = options.maxSteps ?? 8
  const systemPrompt = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT
  const onConfirm = options.onConfirm

  /** 执行一次模型给的工具调用；任何失败都变成结果，不抛出。 */
  const invoke = async (call, onEvent) => {
    const name = call?.function?.name ?? ''
    const raw = call?.function?.arguments
    let args
    try {
      args = raw === undefined || raw === '' ? {} : JSON.parse(raw)
    } catch {
      const outcome = {
        ok: false,
        error: '工具参数不是合法 JSON，请只输出一个 JSON 对象',
      }
      onEvent({ type: 'tool', name, ok: false, message: outcome.error })
      return outcome
    }

    let result
    try {
      result = await tools.call(name, args)
    } catch (error) {
      // 工具桥本身不抛错；这里兜的是它内部意外（例如渲染函数炸了）
      result = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }

    // 不可恢复的操作：由**调用方**去问用户（模型没有资格替用户点头）
    if (result.ok === false && result.requiresConfirmation === true) {
      if (typeof onConfirm !== 'function') {
        onEvent({ type: 'tool', name, ok: false, message: `${toHumanText(result)}（需要用户确认）` })
        return result
      }
      onEvent({ type: 'confirm', name, message: result.error, arguments: args })
      const allowed = await onConfirm({
        name,
        arguments: args,
        impact: result.impact,
        message: result.error,
      })
      if (allowed !== true) {
        result = { ok: false, error: '用户取消了这次操作', cancelled: true }
      } else {
        try {
          result = await tools.call(name, args, { confirmed: true })
        } catch (error) {
          result = { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
    }

    onEvent({ type: 'tool', name, ok: result.ok, message: toHumanText(result) })
    return result
  }

  return {
    /**
     * 跑一轮。
     *
     * @param userText 用户这次说的话
     * @param runOptions.history 之前的对话（不含系统提示词）
     * @param runOptions.onEvent 进度回调：`step` / `tool` / `assistant`
     * @returns `{ status, text, messages }`，`status` 为 `done` 或 `limit`
     */
    async run(userText, runOptions = {}) {
      const { history = [], onEvent = () => {} } = runOptions
      const messages = [
        { role: 'system', content: systemPrompt },
        ...history,
        { role: 'user', content: userText },
      ]

      const listed = typeof tools.functions === 'function' ? tools.functions() : []
      const toolSchemas = listed.length === 0 ? undefined : listed.map(toToolSchema)

      for (let step = 1; step <= maxSteps; step++) {
        onEvent({ type: 'step', step })
        // 传副本：调用方（或测试）拿到的请求不应该被后续 push 追改，
        // 否则"当时发出去的是什么"会变成不可复现的问题。
        const reply = await chat({ messages: [...messages], tools: toolSchemas })
        const message = reply?.message ?? reply
        const content = message?.content ?? null
        const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : []

        // 助手消息必须原样写回历史：工具调用与它之后的 tool 消息是配对关系，
        // 少了这一条，下一轮请求会被供应商判为非法。
        messages.push({
          role: 'assistant',
          content,
          ...(calls.length === 0 ? {} : { tool_calls: calls }),
        })

        if (calls.length === 0) {
          const text = content ?? ''
          onEvent({ type: 'assistant', text })
          return { status: 'done', text, messages }
        }

        for (const call of calls) {
          const outcome = await invoke(call, onEvent)
          messages.push({
            role: 'tool',
            tool_call_id: call.id ?? '',
            content: JSON.stringify(toModelPayload(outcome)),
          })
        }
      }

      const text = `已达到单轮 ${maxSteps} 次工具调用的上限，先停在这里。可以让我继续。`
      onEvent({ type: 'assistant', text })
      return { status: 'limit', text, messages }
    },
  }
}
