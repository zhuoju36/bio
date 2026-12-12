/**
 * B-rep 实体编辑的 Rhino 式命令行逐步提示会话（P361）。
 *
 * 覆盖六条命令：`fillet` / `chamfer` / `shell` / `offset` / `thicken` / `section`。
 *
 * 流程与 Rhino 对齐：
 *  - 未预选目标体时先进入 `selectBody` 步骤（点击视口实体拾取，或双实体截面
 *    连续拾取两个实体），不再靠灰色禁用按钮强制预选；
 *  - 目标体就绪后进入参数步骤（圆角半径 / 倒角距离 / 抽壳开口面+壁厚 /
 *    偏移距离 / 加厚厚度 / 截面确认），支持默认值 Enter 执行、常用数值 chips、
 *    Esc 零写入取消与 Backspace 回退；
 *  - 零 DOM / 零 three 依赖：可在 Node 单测直接验证。
 */

import {
  formatPromptScalar,
  isPromptCancelToken,
  isPromptReselectToken,
  parsePromptNumber,
} from './geo-prompt-utils.js'

export const BREP_PROMPT_KINDS = Object.freeze([
  'fillet',
  'chamfer',
  'shell',
  'offset',
  'thicken',
  'section',
])

export const BREP_PROMPT_LABELS = Object.freeze({
  fillet: '圆角',
  chamfer: '倒角',
  shell: '抽壳',
  offset: '偏移体',
  thicken: '加厚',
  section: '截面',
})

const STEP_SPECS = Object.freeze({
  fillet: Object.freeze([
    {
      id: 'radius',
      label: '圆角半径（m，> 0）',
      defaultValue: 0.1,
      chips: [0.05, 0.1, 0.2, 0.5],
      allowNegative: false,
    },
  ]),
  chamfer: Object.freeze([
    {
      id: 'distance',
      label: '倒角距离（m，> 0）',
      defaultValue: 0.1,
      chips: [0.05, 0.1, 0.2, 0.5],
      allowNegative: false,
    },
  ]),
  shell: Object.freeze([
    {
      id: 'faces',
      kind: 'faces',
      label: '拾取抽壳开口面（Alt+点击面，Enter 跳过即封闭空腔）',
    },
    {
      id: 'thickness',
      label: '抽壳壁厚（m，> 0）',
      defaultValue: 0.05,
      chips: [0.02, 0.05, 0.1, 0.2],
      allowNegative: false,
    },
  ]),
  offset: Object.freeze([
    {
      id: 'distance',
      label: '偏移距离（m，正值向外、负值向内）',
      defaultValue: 0.1,
      chips: [-0.1, 0.05, 0.1, 0.2],
      allowNegative: true,
    },
  ]),
  thicken: Object.freeze([
    {
      id: 'thickness',
      label: '加厚厚度（m，> 0）',
      defaultValue: 0.1,
      chips: [0.05, 0.1, 0.2, 0.5],
      allowNegative: false,
    },
  ]),
  section: Object.freeze([
    {
      id: 'confirm',
      kind: 'confirm',
      label: '确认求两个实体的交线/截面',
    },
  ]),
})

/**
 * 创建 B-rep 命令行会话。
 *
 * @param {object} options
 * @param {() => object} options.getState 实体会话快照
 * @param {() => {bodyIds: string[], faceIds: number[], thickenTarget?: {id:string, label:string}|null}} options.getSelection
 * @param {(request:object) => Promise<object>} options.runBrepOperation
 * @param {(prompt:object|null) => void} [options.setPrompt]
 * @param {() => void} [options.clearPrompt]
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {(kind:string, text:string) => void} [options.record]
 * @param {() => void} [options.refreshRibbon]
 * @param {(text:string) => boolean} [options.isCommandToken]
 */
export function createGeoBrepPromptSession(options = {}) {
  const getState = typeof options.getState === 'function' ? options.getState : () => ({})
  const getSelection =
    typeof options.getSelection === 'function'
      ? options.getSelection
      : () => ({ bodyIds: [], faceIds: [], thickenTarget: null })
  const runBrepOperation =
    typeof options.runBrepOperation === 'function'
      ? options.runBrepOperation
      : async () => ({ ok: false, message: '未配置 B-rep 执行入口。' })
  const setDockPrompt = typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt = typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const recordEvent = typeof options.record === 'function' ? options.record : () => {}
  const refresh = typeof options.refreshRibbon === 'function' ? options.refreshRibbon : () => {}
  const isCommandToken =
    typeof options.isCommandToken === 'function' ? options.isCommandToken : null

  let active = false
  let kind = null
  let stage = 'select' // 'select' | 'param'
  let bodyIds = []
  let faceIds = []
  let thickenTarget = null
  let stepIndex = 0
  let values = {}
  let error = ''
  let committing = false
  let promptText = ''

  const label = () => BREP_PROMPT_LABELS[kind] ?? 'B-rep'

  function knownBodySet() {
    const bodies = Array.isArray(getState()?.bodies) ? getState().bodies : []
    return new Set(bodies.map((body) => String(body.bodyId)))
  }

  function requiredBodyCount() {
    return kind === 'section' ? 2 : 1
  }

  function currentParamSteps() {
    return STEP_SPECS[kind] ?? []
  }

  function currentStep() {
    if (stage === 'select') return null
    return currentParamSteps()[stepIndex] ?? null
  }

  function promptOptions() {
    const opts = []
    if (stage === 'param') {
      const step = currentStep()
      if (kind === 'section' && bodyIds.length >= 2) {
        opts.push({
          label: '交换 a/b',
          value: 'swap',
          title: '交换主实体与参考实体顺序',
          run: () => {
            bodyIds = [bodyIds[1], bodyIds[0]]
            error = ''
            render()
          },
        })
      } else if (step?.kind === 'faces') {
        opts.push({
          label: faceIds.length > 0 ? `清空面(${faceIds.length})` : '封闭抽壳',
          value: 'clear-faces',
          title: faceIds.length > 0 ? '清空已拾取开口面' : '不选开口面，直接进入壁厚步骤',
          run: () => {
            if (faceIds.length > 0) {
              faceIds = []
              render()
            } else {
              void submitInput('')
            }
          },
        })
      } else if (Array.isArray(step?.chips)) {
        for (const num of step.chips) {
          opts.push({
            label: `${formatPromptScalar(num)} m`,
            value: String(num),
            title: `使用 ${num} m 并执行`,
            run: () => void submitInput(String(num)),
          })
        }
      }
      opts.push({
        label: '重选实体',
        value: 'select',
        title: '重新拾取目标实体',
        run: () => {
          bodyIds = []
          faceIds = []
          thickenTarget = null
          stage = 'select'
          stepIndex = 0
          error = ''
          render()
        },
      })
    }
    opts.push({
      label: '取消 Esc',
      value: '',
      title: '取消本次 B-rep 操作（零写入）',
      run: () => cancel(),
    })
    return opts
  }

  function render() {
    if (!active) {
      promptText = ''
      return
    }
    if (error !== '') {
      promptText = `${label()}：${error}（原地重试，Esc 取消）`
    } else if (committing) {
      promptText = `${label()}：正在执行内核计算…`
    } else if (stage === 'select') {
      const needed = requiredBodyCount()
      if (needed === 2) {
        promptText =
          bodyIds.length === 0
            ? `${label()}：请在视口点击第 1 个实体（共需 2 个；或直接输入 bodyId；Esc 取消）`
            : `${label()}：已选实体 ${bodyIds[0]}，请在视口点击第 2 个实体（Esc 取消）`
      } else {
        const extra = kind === 'thicken' ? '或已建内核曲面' : ''
        promptText = `${label()}：请在视口点击目标实体${extra}（或输入 bodyId；Esc 取消）`
      }
    } else {
      const step = currentStep()
      const targetText =
        kind === 'thicken' && thickenTarget !== null
          ? thickenTarget.label
          : bodyIds.join(' + ')
      if (step?.kind === 'faces') {
        const faceSummary =
          faceIds.length > 0 ? `已选 ${faceIds.length} 个开口面 [${faceIds.join(', ')}]` : '无开口面=封闭空腔'
        promptText = `${label()}（第 1/2 步）${step.label}（实体 ${targetText}，${faceSummary}；Enter 下一步，Esc 取消）`
      } else if (step?.kind === 'confirm') {
        promptText = `${label()}：实体 a=${bodyIds[0]} ∩ b=${bodyIds[1]}（Enter 执行，Esc 取消）`
      } else if (step !== null) {
        const def = values[step.id] ?? step.defaultValue
        promptText = `${label()}（第 ${stepIndex + 1}/${currentParamSteps().length} 步）${step.label} <${formatPromptScalar(def)} m>（目标 ${targetText}；Enter 执行，Esc 取消）`
      }
    }
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // headless
    }
  }

  function finish() {
    active = false
    committing = false
    error = ''
    try {
      clearDockPrompt()
    } catch {
      // ignore
    }
    refresh()
  }

  function inlineError(message) {
    error = typeof message === 'string' && message !== '' ? message : '参数无效。'
    render()
    return { ok: false, output: error, close: false, executed: false }
  }

  async function executeOperation() {
    let request
    if (kind === 'fillet') {
      request = { kind: 'fillet', bodyId: bodyIds[0], radius: values.radius }
    } else if (kind === 'chamfer') {
      request = { kind: 'chamfer', bodyId: bodyIds[0], distance: values.distance }
    } else if (kind === 'shell') {
      request = {
        kind: 'shell',
        bodyId: bodyIds[0],
        thickness: values.thickness,
        ...(faceIds.length > 0 ? { faceIds: [...faceIds] } : {}),
      }
    } else if (kind === 'offset') {
      request = { kind: 'offset', bodyId: bodyIds[0], distance: values.distance }
    } else if (kind === 'thicken') {
      const targetId = thickenTarget?.id ?? bodyIds[0]
      request = { kind: 'thicken', bodyId: targetId, thickness: values.thickness }
    } else if (kind === 'section') {
      request = { kind: 'section', bodyId: bodyIds[0], otherBodyId: bodyIds[1] }
    } else {
      return inlineError(`未知的 B-rep 操作：${String(kind)}`)
    }

    committing = true
    render()
    const result = await runBrepOperation(request)
    if (result?.ok !== true) {
      committing = false
      return inlineError(result?.message ?? `${label()}执行失败。`)
    }
    recordEvent('info', `${label()}完成。`)
    finish()
    return { ok: true, output: '', executed: true, close: false, result }
  }

  function start(nextKind) {
    if (!BREP_PROMPT_KINDS.includes(nextKind)) {
      return { ok: false, message: `不支持的 B-rep 命令：${String(nextKind)}` }
    }
    const state = getState()
    if (state?.busy === true) {
      return { ok: false, message: '正在执行三维操作，请稍候。' }
    }
    if (state?.kernel?.ready !== true) {
      return {
        ok: false,
        message:
          typeof state?.kernel?.message === 'string' && state.kernel.message !== ''
            ? state.kernel.message
            : '三维内核未就绪。',
      }
    }
    const known = knownBodySet()
    const sel = getSelection()
    const preBodies = Array.isArray(sel?.bodyIds)
      ? sel.bodyIds.map(String).filter((id) => known.has(id))
      : []

    if (nextKind === 'thicken' && known.size === 0 && sel?.thickenTarget == null) {
      return { ok: false, message: '还没有可加厚的对象：先创建三维实体，或选中一个已建内核曲面。' }
    }
    if (nextKind === 'section' && known.size < 2) {
      return {
        ok: false,
        message: known.size === 0 ? '还没有三维实体：先用「立方体 1m」创建或导入 STEP。' : '截面需要至少 2 个三维实体。',
      }
    }
    if (nextKind !== 'thicken' && known.size === 0) {
      return { ok: false, message: '还没有三维实体：先用「立方体 1m」创建或导入 STEP。' }
    }

    if (active) cancel({ silent: true })
    kind = nextKind
    active = true
    committing = false
    error = ''
    stepIndex = 0
    faceIds = Array.isArray(sel?.faceIds) ? [...sel.faceIds] : []
    thickenTarget = nextKind === 'thicken' ? (sel?.thickenTarget ?? null) : null
    values = {
      radius: 0.1,
      distance: 0.1,
      thickness: nextKind === 'shell' ? 0.05 : 0.1,
    }

    const needed = requiredBodyCount()
    if (nextKind === 'thicken' && thickenTarget !== null) {
      bodyIds = []
      stage = 'param'
    } else if (preBodies.length === needed) {
      bodyIds = preBodies
      stage = 'param'
    } else if (nextKind === 'section' && preBodies.length === 1) {
      bodyIds = preBodies
      stage = 'select'
    } else {
      bodyIds = []
      stage = 'select'
    }

    render()
    return { ok: true, active: true, kind, stage, bodyIds: [...bodyIds] }
  }

  function cancel(opts = {}) {
    if (!active) return false
    const title = label()
    finish()
    if (opts.silent !== true) {
      say(`已取消「${title}」（零写入）。`, 'info')
    }
    return true
  }

  function backspace() {
    if (!active || committing) return false
    error = ''
    if (stage === 'param' && stepIndex > 0) {
      stepIndex -= 1
      render()
      return true
    }
    if (stage === 'select' && bodyIds.length > 0) {
      bodyIds.pop()
      render()
      return true
    }
    return false
  }

  function pickBody(hit) {
    if (!active || committing) return false
    const id = typeof hit?.bodyId === 'string' || typeof hit?.bodyId === 'number'
      ? String(hit.bodyId)
      : null
    if (id === null) return false
    const known = knownBodySet()
    if (!known.has(id)) {
      inlineError(`实体 ${id} 已不存在。`)
      return true
    }
    error = ''
    if (stage === 'select') {
      if (kind === 'section') {
        if (bodyIds.includes(id)) {
          inlineError(`实体 ${id} 已选为第 1 个实体，请点击另一个实体。`)
          return true
        }
        bodyIds.push(id)
        if (bodyIds.length >= 2) {
          stage = 'param'
          stepIndex = 0
        }
      } else {
        bodyIds = [id]
        thickenTarget = null
        if (Number.isInteger(hit.faceId)) {
          faceIds = [hit.faceId]
        }
        stage = 'param'
        stepIndex = 0
      }
      render()
      return true
    }
    // shell 的第 1 步支持继续点击拾取开口面
    if (stage === 'param' && kind === 'shell' && currentStep()?.kind === 'faces' && id === bodyIds[0]) {
      if (Number.isInteger(hit.faceId)) {
        if (faceIds.includes(hit.faceId)) {
          faceIds = faceIds.filter((f) => f !== hit.faceId)
        } else {
          faceIds = [...faceIds, hit.faceId]
        }
        render()
        return true
      }
    }
    return false
  }

  async function submitInput(rawText) {
    if (!active) return null
    const raw = String(rawText ?? '').trim()
    if (committing) return { ok: false, output: '正在执行 B-rep 操作，请稍候。', close: false, executed: false }
    if (isPromptCancelToken(raw)) {
      cancel()
      return { ok: true, output: '', close: false, executed: true }
    }
    if (isPromptReselectToken(raw)) {
      bodyIds = []
      faceIds = []
      thickenTarget = null
      stage = 'select'
      stepIndex = 0
      error = ''
      render()
      return { ok: true, output: '', close: false, executed: true }
    }
    if (raw !== '' && !/^[-+]?\d/.test(raw) && !['swap', 'clear-faces'].includes(raw.toLowerCase()) && isCommandToken?.(raw)) {
      cancel({ silent: true })
      return null
    }

    error = ''
    if (stage === 'select') {
      if (raw === '') {
        return inlineError('请在视口点击实体或输入实体 id（如 body-1）。')
      }
      const known = knownBodySet()
      if (!known.has(raw)) {
        return inlineError(`未找到实体「${raw}」（当前可用：${[...known].join(', ') || '无'}）。`)
      }
      pickBody({ bodyId: raw })
      return { ok: true, output: '', close: false, executed: true }
    }

    const step = currentStep()
    if (step === null) return null

    if (step.kind === 'faces') {
      if (raw === '') {
        stepIndex += 1
        render()
        return { ok: true, output: '', close: false, executed: true }
      }
      if (raw.toLowerCase() === 'clear-faces') {
        faceIds = []
        render()
        return { ok: true, output: '', close: false, executed: true }
      }
      // 允许在命令行输入逗号分隔的面编号，例如 `0,2`
      const parsedFaces = raw.split(',').map((s) => Number(s.trim()))
      if (parsedFaces.some((f) => !Number.isInteger(f) || f < 0)) {
        return inlineError(`无效开口面编号「${raw}」（输入非负整数如 0,2，或直接 Enter 跳过）。`)
      }
      faceIds = [...new Set(parsedFaces)]
      stepIndex += 1
      render()
      return { ok: true, output: '', close: false, executed: true }
    }

    if (step.kind === 'confirm') {
      if (raw.toLowerCase() === 'swap' && bodyIds.length >= 2) {
        bodyIds = [bodyIds[1], bodyIds[0]]
        render()
        return { ok: true, output: '', close: false, executed: true }
      }
      if (raw === '') return executeOperation()
      return inlineError('按 Enter 执行截面，或输入 swap 交换 a/b，Esc 取消。')
    }

    const val = raw === '' ? (values[step.id] ?? step.defaultValue) : parsePromptNumber(raw).value
    if (raw !== '') {
      const parsed = parsePromptNumber(raw)
      if (!parsed.ok) return inlineError(parsed.message)
    }
    if (step.allowNegative === true) {
      if (Math.abs(val) <= 1e-12) return inlineError('距离不能为 0。')
    } else if (!(val > 0)) {
      return inlineError('数值必须大于 0。')
    }
    values[step.id] = val
    if (stepIndex + 1 >= currentParamSteps().length) {
      return executeOperation()
    }
    stepIndex += 1
    render()
    return { ok: true, output: '', close: false, executed: true }
  }

  return {
    start,
    cancel,
    backspace,
    pickBody,
    submitInput,
    isActive: () => active,
    state: () => ({
      active,
      kind,
      stage,
      bodyIds: [...bodyIds],
      faceIds: [...faceIds],
      stepIndex,
      stepId: currentStep()?.id ?? null,
      values: { ...values },
      promptText,
      error,
      committing,
    }),
  }
}
