/**
 * 指令队列：turn 运行中输入不阻塞，提交进队列。
 *
 * 两种模式（与 DSH 的语义对齐）：
 *
 * | 模式 | 行为 |
 * |---|---|
 * | `followup`（默认） | 当前 turn **结束后**作为新 turn 自动发送 |
 * | `steer` | 在**下一个 step 边界**注入一条 user 消息（带"（用户中途补充）"标记） |
 *
 * 队列是纯数据：不读 DOM、不认识网络。编排层在 step 边界调用
 * `takeSteers()`，在 turn 结束时调用 `shiftFollowup()`；界面调 `update` /
 * `remove` / `moveTop` / `setMode`。每次变化回调 `onChange(items)`，让
 * "排队 N 条"的文案只有一处计算。
 *
 * 控制命令（停止 / 取消 / 别做了）**不入队**：它们必须立刻打断当前 turn，
 * 排队会让人以为"点了没反应"。
 */

/** 队列条目的模式。 */
export const QUEUE_MODES = ['steer', 'followup']

/** 控制命令：整句匹配（允许首尾空白与常见语气词/标点）。 */
const CONTROL_COMMAND =
  /^(?:停止|停下|取消|别做了|别干了|算了|stop|cancel)(?:吧|啊|呀|了|一下)?[。.!！?？\s]*$/i

/** 是否是"立刻打断"的控制命令。 */
export function isControlCommand(text) {
  return typeof text === 'string' && CONTROL_COMMAND.test(text.trim())
}

/** 模式不合法时回退 followup（界面/旧客户端都可能传坏值）。 */
function normalizeMode(mode) {
  return mode === 'steer' ? 'steer' : 'followup'
}

/**
 * 造一个队列。
 *
 * @param options.onChange `(items) => void`，每次变化后回调
 * @param options.now 时钟（测试注入；默认 Date.now）
 */
export function createCommandQueue(options = {}) {
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {}
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  /** @type {{ id: string, content: string, mode: 'steer'|'followup', createdAt: number }[]} */
  let items = []
  let sequence = 0

  const notify = () => {
    try {
      onChange(snapshot())
    } catch {
      // 界面回调坏了不能阻断后续入队/出队
    }
  }

  const snapshot = () => items.map((item) => ({ ...item }))

  const findIndex = (id) => items.findIndex((item) => item.id === id)

  const queue = {
    /** 入队；返回条目（空内容返回 null，不占位）。 */
    enqueue(content, mode = 'followup') {
      const text = typeof content === 'string' ? content.trim() : ''
      if (text === '') return null
      sequence += 1
      const item = {
        id: `q-${sequence}`,
        content: text,
        mode: normalizeMode(mode),
        createdAt: now(),
      }
      items.push(item)
      notify()
      return { ...item }
    },

    /** 改内容 / 模式。返回是否命中。 */
    update(id, patch = {}) {
      const index = findIndex(id)
      if (index < 0) return false
      const current = items[index]
      const next = { ...current }
      if (typeof patch.content === 'string') {
        const text = patch.content.trim()
        if (text !== '') next.content = text
      }
      if (patch.mode !== undefined) next.mode = normalizeMode(patch.mode)
      items[index] = next
      notify()
      return true
    },

    /** 删除一条。 */
    remove(id) {
      const index = findIndex(id)
      if (index < 0) return false
      items.splice(index, 1)
      notify()
      return true
    },

    /** 置顶（下一条 steer / followup 先取它）。 */
    moveTop(id) {
      const index = findIndex(id)
      if (index <= 0) return index === 0
      const [item] = items.splice(index, 1)
      if (item === undefined) return false
      items.unshift(item)
      notify()
      return true
    },

    /** 切换模式（列表里的模式按钮）。 */
    setMode(id, mode) {
      return queue.update(id, { mode })
    },

    /** 取走全部 steer（按队列顺序）——step 边界调用一次。 */
    takeSteers() {
      const steers = items.filter((item) => item.mode === 'steer')
      if (steers.length === 0) return []
      items = items.filter((item) => item.mode !== 'steer')
      notify()
      return steers.map((item) => ({ ...item }))
    },

    /** 取走队首 followup（turn 结束后调用）。 */
    shiftFollowup() {
      const index = items.findIndex((item) => item.mode === 'followup')
      if (index < 0) return null
      const [item] = items.splice(index, 1)
      notify()
      return item === undefined ? null : { ...item }
    },

    /** 当前队列快照（拷贝）。 */
    list() {
      return snapshot()
    },

    /** 条数与分模式计数，界面文案直接用。 */
    summary() {
      const steer = items.filter((item) => item.mode === 'steer').length
      const followup = items.length - steer
      return { total: items.length, steer, followup }
    },

    /** 清空（新一轮协作 / 测试）。 */
    clear() {
      if (items.length === 0) return
      items = []
      notify()
    },
  }

  return queue
}
