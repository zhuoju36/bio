/**
 * 统一提示宿主（P318）的单元测试。
 *
 * 钉住外壳 P160/P312 的既有契约与 P318 新增能力：
 *  - 停留 4200ms → `is-leaving` → 240ms 后移除（外壳单测按同一组数字断言）；
 *  - info/success/warn/error 四类语义 class，未知值落回 info；
 *  - 空消息忽略且不打断旧消息；
 *  - 队列上限移除最旧一条（各条独立计时，不互相重置）；
 *  - 自定义位置 / 复用宿主容器 / destroy 清理计时器。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  TOAST_FADE_MS,
  TOAST_HOLD_MS,
  TOAST_MAX_CHARS,
  TOAST_MAX_VISIBLE,
  TOAST_STYLES,
  clampToastText,
  createToastHost,
} from './toast.ts'
import { StubDocument, byClass } from './test-dom.ts'

interface Scheduled {
  readonly fn: () => void
  readonly ms: number
  readonly id: number
}

function fakeTimers(): {
  scheduled: Scheduled[]
  cleared: number[]
  timers: { setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (id: unknown) => void }
} {
  const scheduled: Scheduled[] = []
  const cleared: number[] = []
  let next = 0
  return {
    scheduled,
    cleared,
    timers: {
      setTimeout(fn, ms) {
        next += 1
        scheduled.push({ fn, ms, id: next })
        return next
      },
      clearTimeout(id) {
        cleared.push(Number(id))
      },
    },
  }
}

function makeHost(options: Record<string, unknown> = {}) {
  const doc = new StubDocument()
  const fakes = fakeTimers()
  const host = createToastHost({
    doc: doc as unknown as Document,
    timers: fakes.timers,
    ...options,
  })
  return { doc, host, ...fakes }
}

test('提示：默认 4200ms 保持 / 240ms 淡出，四类语义 class', () => {
  const { host, scheduled, doc } = makeHost()
  host.show('普通消息')
  host.show('保存成功', 'success')
  host.show('降级提示', 'warn')
  host.show('明确失败', 'error')

  assert.deepEqual(
    scheduled.map((entry) => entry.ms),
    [TOAST_HOLD_MS, TOAST_HOLD_MS, TOAST_HOLD_MS, TOAST_HOLD_MS],
  )
  const toasts = byClass(host.element, 'bio-toast')
  assert.deepEqual(
    toasts.map((toast) => toast.className),
    [
      'bio-toast bio-toast-info',
      'bio-toast bio-toast-success',
      'bio-toast bio-toast-warn',
      'bio-toast bio-toast-error',
    ],
  )
  for (const toast of toasts) {
    assert.equal(toast.getAttribute('role'), 'status')
    assert.equal(toast.getAttribute('aria-live'), 'polite')
  }
  void doc
})

test('提示：到期先加 is-leaving，再加 240ms 移除', () => {
  const { host, scheduled } = makeHost()
  host.show('准备淡出')
  const toast = byClass(host.element, 'bio-toast')[0]
  assert.ok(toast)
  scheduled[0]!.fn()
  assert.equal(toast!.classList.contains('is-leaving'), true)
  assert.equal(scheduled.length, 2)
  assert.equal(scheduled[1]!.ms, TOAST_FADE_MS)
  scheduled[1]!.fn()
  assert.equal(toast!.parentNode, null)
  assert.equal(host.visible.length, 0)
})

test('提示：空串/非字符串忽略，且不打断正在显示的旧消息', () => {
  const { host, scheduled } = makeHost()
  host.show('先来的')
  const shown = host.show('', 'info')
  assert.equal(shown, false)
  assert.equal(host.visible.length, 1)
  assert.equal(byClass(host.element, 'bio-toast')[0]!.textContent, '先来的')
  assert.equal(scheduled.length, 1, '空消息不排新计时器，也不重置旧计时器')
})

test('提示：未知 tone 落回 info（不产生没有样式的 class）', () => {
  const { host } = makeHost()
  host.show('怪 kind', 'fatal' as 'info')
  const toast = byClass(host.element, 'bio-toast')[0]
  assert.equal(toast?.className, 'bio-toast bio-toast-info')
})

test('长回执压成单行：换行折叠、超长截断并保留 title', () => {
  assert.equal(clampToastText('第一行\n第二行'), '第一行 第二行')
  const many = Array.from({ length: 200 }, (_, index) => `#${index + 1}`).join('、')
  const clamped = clampToastText(many)
  assert.ok(clamped.length <= TOAST_MAX_CHARS, `截断后长度 ${clamped.length}`)
  assert.ok(clamped.endsWith('…'), '截断必须带省略号')

  const { host } = makeHost()
  host.show(many)
  const toast = host.visible[0]
  assert.equal(toast?.textContent, clamped)
  assert.equal(toast?.title, many, '完整文本留在 title，悬停仍可查看')
})

test('提示：队列上限移除最旧一条，并清掉它的计时器', () => {
  const { host, scheduled, cleared } = makeHost({ maxVisible: 2 })
  host.show('一')
  host.show('二')
  host.show('三')
  assert.equal(host.visible.length, 2)
  assert.deepEqual(
    byClass(host.element, 'bio-toast').map((toast) => toast.textContent),
    ['二', '三'],
  )
  assert.deepEqual(cleared, [1], '最旧一条的 hold 计时器被撤销')
  // 另两条各自计时，互不影响。
  assert.equal(scheduled.length, 3)
})

test('提示：位置类可切换；复用宿主容器时 destroy 不删别人的节点', () => {
  const doc = new StubDocument()
  const container = doc.createElement('div')
  container.className = 'my-toasts'
  const fakes = fakeTimers()
  const host = createToastHost({
    doc: doc as unknown as Document,
    host: container as unknown as HTMLElement,
    timers: fakes.timers,
    position: 'bottom-right',
  })
  assert.equal(host.element, container, '复用宿主给的容器')
  assert.equal(container.classList.contains('bio-toasts--bottom-right'), false, '复用容器不改调用方的类名')
  host.show('右下角')
  const toast = byClass(container, 'bio-toast')[0]
  assert.ok(toast, '消息仍进复用容器')
  host.destroy()
  assert.equal(container.parentNode, null, '没有 parent 时 remove 是安全的')
  assert.equal(toast!.parentNode, null, 'destroy 清空消息')
})

test('提示：clear 清空可见消息与计时器；destroy 幂等', () => {
  const { host, cleared } = makeHost()
  host.show('一')
  host.show('二')
  assert.equal(host.visible.length, 2)
  host.clear()
  assert.equal(host.visible.length, 0)
  assert.equal(cleared.length, 2)
  host.destroy()
  host.destroy()
  assert.equal(host.show('已经销毁'), false)
})

test('提示：默认上限是 5，常量与实现一致', () => {
  const { host } = makeHost()
  for (let index = 0; index < 8; index += 1) host.show(`第 ${index} 条`)
  assert.equal(host.visible.length, TOAST_MAX_VISIBLE)
  assert.equal(TOAST_MAX_VISIBLE, 5)
})


test('提示（A5）：离场过渡用 --bio-dur-base token，动画真的生效', () => {
  assert.match(TOAST_STYLES, /\.bio-toast \{[^}]*transition: opacity var\(--bio-dur-base\) ease/)
  assert.match(TOAST_STYLES, /\.bio-toast\.is-leaving \{[^}]*opacity: 0;/)
  // 旧 token 写错成 --dur-base 时浏览器整条 transition 失效，必须钉住。
  assert.doesNotMatch(TOAST_STYLES, /--dur-base/)
})
