/**
 * 浮层宿主 / toast / 菜单槽 / HUD 槽的单元测试（node --test + DOM 替身）。
 *
 * 覆盖 Phase 4 的契约：
 *  - toast 时序与 tone（从结构插件 `toast.test.js` 迁移、按内核控制器重测）；
 *  - 顶部 toast 槽 / 右键菜单槽 / HUD 槽的通用生命周期；
 *  - 结构视口契约：`hud:false` 时**不建** `.bio-viewport-hud`（P160）；
 *  - 主题色只通过 CSS 变量，本模块不出现固定色值。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  HUD_CLASS,
  MENU_CLASS,
  OVERLAY_ROOT_CLASS,
  OVERLAY_TOKEN_VARS,
  TOAST_CLASS,
  TOAST_FADE_MS,
  TOAST_HOLD_MS,
  createHudSlot,
  createMenuSlot,
  createOverlayHost,
  createResultToast,
  clampToastText,
  createToast,
  createToastSlot,
  TOAST_MAX_CHARS as VTOAST_MAX_CHARS,
  normalizeTone,
} from './overlay.ts'
import {
  createFakeDocument,
  fakeStyleValue,
  type FakeElement,
} from './testing/fake-dom.ts'

/** 只记录属性写入的 host（与浏览器一样支持 textContent/style/dataset/offsetWidth）。 */
function makeToastHost(): FakeElement {
  return createFakeDocument().createElement('div')
}

/** 假计时器：`advance(ms)` 按到期时间执行回调；`log` 记录 set/clear。 */
class FakeTimers {
  now = 0
  nextId = 1
  jobs = new Map<number, { id: number; at: number; callback: () => void }>()
  log: string[] = []

  setTimeout(callback: () => void, delay: number): number {
    const id = this.nextId++
    this.jobs.set(id, { id, at: this.now + delay, callback })
    this.log.push(`set:${delay}`)
    return id
  }

  clearTimeout(id: unknown): void {
    this.log.push(`clear:${String(id)}`)
    this.jobs.delete(Number(id))
  }

  advance(ms: number): void {
    const target = this.now + ms
    for (;;) {
      let next: { id: number; at: number; callback: () => void } | null = null
      for (const job of this.jobs.values()) {
        if (job.at > target) continue
        if (next === null || job.at < next.at) next = job
      }
      if (next === null) break
      this.jobs.delete(next.id)
      this.now = next.at
      next.callback()
    }
    this.now = target
  }
}

const asHost = (element: FakeElement): HTMLElement => element as unknown as HTMLElement
const setCalls = (timers: FakeTimers): string[] => timers.log.filter((entry) => entry.startsWith('set:'))

/* ────────────────────────────── toast ────────────────────────────── */

test('createToast：创建即隐藏；非法容器给出可操作错误', () => {
  assert.throws(() => createToast(null as unknown as HTMLElement), /\.bio-vtoast/)
  assert.throws(() => createToast({} as HTMLElement), /\.bio-vtoast/)
  const host = makeToastHost()
  const toast = createToast(asHost(host))
  assert.equal(host.style.display, 'none')
  assert.equal(host.style.opacity, '0')
  assert.equal(host.dataset.state, 'idle')
  assert.equal(toast.visible, false)
})

test('show → hold 3600ms → fade 250ms → hide：顺序与次数固定', () => {
  const host = makeToastHost()
  const timers = new FakeTimers()
  const toast = createToast(asHost(host), { timers })
  assert.equal(toast.show('结果视图：弯矩 M_z'), true)
  assert.equal(host.textContent, '结果视图：弯矩 M_z')
  assert.equal(host.style.display, 'block')
  assert.equal(host.style.opacity, '1')
  assert.equal(host.dataset.state, 'shown')
  assert.equal(host.dataset.tone, 'info')
  assert.equal(toast.visible, true)
  assert.equal(TOAST_HOLD_MS, 3600)
  assert.equal(TOAST_FADE_MS, 250)
  assert.deepEqual(setCalls(timers), ['set:3600'])

  timers.advance(3599)
  assert.equal(host.style.opacity, '1')
  timers.advance(1)
  assert.equal(host.style.opacity, '0', '3600ms 后开始淡出')
  assert.equal(host.dataset.state, 'fading')
  assert.equal(toast.visible, true, '淡出过程中仍算可见')
  timers.advance(249)
  assert.equal(host.style.display, 'block')
  timers.advance(1)
  assert.equal(host.style.display, 'none')
  assert.equal(host.dataset.state, 'idle')
  assert.equal(toast.visible, false)
})

test('长回执压成单行：换行折叠、截断，完整文本留在 title', () => {
  assert.equal(clampToastText('a\nb'), 'a b')
  const many = Array.from({ length: 200 }, (_, index) => `#${index + 1}`).join('、')
  const clamped = clampToastText(many)
  assert.ok(clamped.length <= VTOAST_MAX_CHARS)
  assert.ok(clamped.endsWith('…'))
  const host = makeToastHost()
  const toast = createToast(asHost(host), { timers: new FakeTimers() })
  toast.show(many)
  assert.equal(host.textContent, clamped)
  assert.equal(host.title, many)
})

test('连续 show 重置计时并替换文本；空串/非字符串不打断旧消息', () => {
  const host = makeToastHost()
  const timers = new FakeTimers()
  const toast = createToast(asHost(host), { timers })
  toast.show('第一条')
  timers.advance(3000)
  toast.show('第二条')
  assert.equal(host.textContent, '第二条')
  timers.advance(1000)
  assert.equal(host.style.opacity, '1', '第一条的计时已被撤销')
  assert.equal(toast.show('   '), false)
  assert.equal(host.textContent, '第二条')
})

test('tone：warn / error 写到 dataset；未知值回落 info；normalizeTone 纯函数', () => {
  assert.equal(normalizeTone('warn'), 'warn')
  assert.equal(normalizeTone('error'), 'error')
  assert.equal(normalizeTone('x'), 'info')
  assert.equal(normalizeTone(undefined), 'info')
  const host = makeToastHost()
  const toast = createToast(asHost(host), { timers: new FakeTimers() })
  toast.show('警告', 'warn')
  assert.equal(host.dataset.tone, 'warn')
  toast.show('错误', 'error')
  assert.equal(host.dataset.tone, 'error')
  toast.show('普通', 'oops')
  assert.equal(host.dataset.tone, 'info')
})

test('hide / destroy：清计时、幂等、之后调用安全', () => {
  const host = makeToastHost()
  const timers = new FakeTimers()
  const toast = createToast(asHost(host), { timers })
  toast.show('x')
  toast.hide()
  assert.equal(host.style.display, 'none')
  assert.equal(timers.jobs.size, 0)
  toast.destroy()
  assert.equal(toast.visible, false)
  assert.equal(toast.show('after'), false)
  assert.doesNotThrow(() => toast.destroy())
})

test('createResultToast：toast 接住就不重复 notify；未接住才回落', () => {
  const calls: string[] = []
  const routed = createResultToast({
    toast: (message, tone) => {
      calls.push(`toast:${tone}:${message}`)
      return true
    },
    notify: (message, tone) => calls.push(`notify:${tone}:${message}`),
  })
  assert.equal(routed('A', 'warn'), true)
  assert.deepEqual(calls, ['toast:warn:A'])

  const fallback = createResultToast({
    toast: () => false,
    notify: (message, tone) => calls.push(`notify:${tone}:${message}`),
  })
  assert.equal(fallback('B', 'error'), false)
  assert.deepEqual(calls, ['toast:warn:A', 'notify:error:B'])
  assert.throws(() => createResultToast({ toast: null as unknown as () => boolean }), /toast/)
})

/* ────────────────────────────── 槽位 / 宿主 ────────────────────────────── */

test('toast 槽：稳定类名 + data-role + 控制器 + 尺寸定位（颜色由样式类给）', () => {
  const doc = createFakeDocument()
  const parent = doc.createElement('div')
  const slot = createToastSlot({ parent: parent as unknown as Element, document: doc as unknown as Document })
  const element = slot.element as unknown as FakeElement
  assert.equal(element.className, TOAST_CLASS)
  assert.equal(element.dataset.role, 'toast')
  assert.equal(parent.children.includes(element), true)
  assert.match(fakeStyleValue(element, 'position'), /^absolute$/)
  assert.ok(fakeStyleValue(element, 'top') === '10px')
  assert.equal(slot.controller.show('hi'), true)
  assert.equal(element.textContent, 'hi')
})

test('菜单槽：showAt 写坐标/显示，hide/clear/destroy 幂等，NaN 坐标夹 0', () => {
  const doc = createFakeDocument()
  const parent = doc.createElement('div')
  const slot = createMenuSlot({ parent: parent as unknown as Element, document: doc as unknown as Document })
  const element = slot.element as unknown as FakeElement
  assert.equal(element.className, MENU_CLASS)
  assert.equal(element.dataset.role, 'context-menu')
  slot.showAt(12, 34)
  assert.equal(fakeStyleValue(element, 'left'), '12px')
  assert.equal(fakeStyleValue(element, 'top'), '34px')
  assert.equal(fakeStyleValue(element, 'display'), 'block')
  assert.equal(slot.visible, true)
  slot.showAt(Number.NaN, -5)
  assert.equal(fakeStyleValue(element, 'left'), '0px')
  assert.equal(fakeStyleValue(element, 'top'), '0px')

  const item = doc.createElement('div')
  element.append(item)
  slot.clear()
  assert.equal(element.children.length, 0)
  slot.hide()
  assert.equal(fakeStyleValue(element, 'display'), 'none')
  assert.equal(slot.visible, false)
  slot.destroy()
  assert.equal(parent.children.includes(element), false)
  assert.doesNotThrow(() => slot.destroy())
  assert.doesNotThrow(() => slot.showAt(1, 1))
})

test('HUD 槽：默认隐藏、可写纯文本、显隐与销毁幂等', () => {
  const doc = createFakeDocument()
  const parent = doc.createElement('div')
  const slot = createHudSlot({ parent: parent as unknown as Element, document: doc as unknown as Document })
  const element = slot.element as unknown as FakeElement
  assert.equal(element.className, HUD_CLASS)
  assert.equal(element.dataset.role, 'hud')
  assert.equal(fakeStyleValue(element, 'display'), 'none')
  slot.setContent('X 0.00 Y 0.00')
  slot.show()
  assert.equal(fakeStyleValue(element, 'display'), 'block')
  assert.equal(element.textContent, 'X 0.00 Y 0.00')
  slot.hide()
  assert.equal(slot.visible, false)
  slot.destroy()
  assert.equal(parent.children.includes(element), false)
  assert.doesNotThrow(() => slot.destroy())
})

test('overlay host：默认建 toast + menu、不建 HUD（P160），销毁移除 root 与计时器', () => {
  const doc = createFakeDocument()
  const parent = doc.createElement('div')
  const host = createOverlayHost({
    parent: parent as unknown as Element,
    document: doc as unknown as Document,
  })
  const root = host.root as unknown as FakeElement
  assert.equal(root.className, OVERLAY_ROOT_CLASS)
  assert.equal(root.dataset.role, 'overlay')
  assert.equal(parent.children.includes(root), true)
  assert.notEqual(host.toast, null)
  assert.notEqual(host.menu, null)
  assert.equal(host.hud, null, 'P160：结构视口不建 .bio-viewport-hud')
  assert.equal(root.children.length, 2, 'root 里只有 toast + menu 两个槽')

  assert.equal(host.toast?.controller.show('x'), true)
  host.destroy()
  assert.equal(parent.children.includes(root), false)
  assert.equal(root.children.length, 0)
  assert.equal(host.toast?.controller.visible, false)
  assert.doesNotThrow(() => host.destroy())
})

test('overlay host：hud:true 才建 HUD；可关闭 toast/menu', () => {
  const doc = createFakeDocument()
  const parent = doc.createElement('div')
  const host = createOverlayHost({
    parent: parent as unknown as Element,
    document: doc as unknown as Document,
    hud: true,
    toast: false,
    menu: false,
  })
  assert.notEqual(host.hud, null)
  assert.equal(host.toast, null)
  assert.equal(host.menu, null)
  const root = host.root as unknown as FakeElement
  assert.equal(root.children.length, 1)
  host.destroy()
})

test('主题契约：菜单颜色全部来自 CSS 变量，不写固定色值', () => {
  const texts = Object.values(OVERLAY_TOKEN_VARS)
  for (const name of texts) assert.match(name, /^--bio-viewport-[a-z-]+$/)
  const doc = createFakeDocument()
  const parent = doc.createElement('div')
  const slot = createMenuSlot({ parent: parent as unknown as Element, document: doc as unknown as Document })
  const styleText = (slot.element as unknown as FakeElement).style.cssText
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(styleText), `出现固定色值：${styleText}`)
  assert.ok(!/\brgba?\(/i.test(styleText), `出现固定 rgb 色值：${styleText}`)
  for (const name of [
    OVERLAY_TOKEN_VARS.menuBg,
    OVERLAY_TOKEN_VARS.menuBorder,
    OVERLAY_TOKEN_VARS.menuShadow,
  ]) {
    assert.ok(styleText.includes(`var(${name}`), `菜单样式缺少变量 ${name}`)
  }
})
