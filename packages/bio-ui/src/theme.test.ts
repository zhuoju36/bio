/**
 * 主题服务与主题 token 的单测。
 *
 * 这里钉住的是**契约**而不是浏览器观感：
 *
 *  - 偏好持久化（dark/light/system，非法值回退 system = 跟随系统）；
 *  - 切换时 `data-theme` 同时写到文档根与外壳根；
 *  - `system` 跟随 `prefers-color-scheme`，并且**运行时**媒体变化会立即生效；
 *  - 同一偏好重复设置不写存储、不通知（设置页失焦不会制造噪音）；
 *  - 两套色板的旧 15 色在深色下逐字不变、浅色下确实不同；
 *  - `themeCss()` 同时产出 `:root` 与 `.bio-root[data-theme]` 的覆盖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  THEME_STORAGE_KEY,
  createThemeService,
  isThemePreference,
  readStoredTheme,
  resolveTheme,
  writeStoredTheme,
} from './theme.ts'
import {
  COLOR_TOKEN_NAMES,
  THEME_COLORS,
  designTokens,
  themeCss,
  tokensCss,
} from './tokens.ts'

/** `Map` 版 Storage 替身。 */
function memoryStore(initial = new Map<string, string>()) {
  return {
    getItem(key: string): string | null {
      return initial.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      initial.set(key, value)
    },
    dump(): Map<string, string> {
      return initial
    },
  }
}

/** 能记录监听器的最小 MediaQueryList 替身。 */
class FakeMedia {
  matches: boolean
  readonly listeners = new Set<(event: MediaQueryListEvent) => void>()
  constructor(matches: boolean) {
    this.matches = matches
  }
  addEventListener(_type: string, listener: (event: MediaQueryListEvent) => void): void {
    this.listeners.add(listener)
  }
  removeEventListener(_type: string, listener: (event: MediaQueryListEvent) => void): void {
    this.listeners.delete(listener)
  }
  emit(matches: boolean): void {
    this.matches = matches
    const event = { matches } as MediaQueryListEvent
    for (const listener of [...this.listeners]) listener(event)
  }
}

/** 只带 `dataset` 的根节点替身（服务只写这一个字段）。 */
function fakeRoot() {
  return { dataset: {} as Record<string, string> }
}

test('isThemePreference：只接受 dark/light/system', () => {
  assert.equal(isThemePreference('dark'), true)
  assert.equal(isThemePreference('light'), true)
  assert.equal(isThemePreference('system'), true)
  assert.equal(isThemePreference('DARK'), false)
  assert.equal(isThemePreference(''), false)
  assert.equal(isThemePreference(null), false)
  assert.equal(isThemePreference(undefined), false)
})

test('readStoredTheme：缺失/非法/存储抛错一律回退 system（P312 默认跟随系统）', () => {
  assert.equal(readStoredTheme(memoryStore()), 'system')
  assert.equal(readStoredTheme(memoryStore(new Map([[THEME_STORAGE_KEY, 'light']]))), 'light')
  assert.equal(readStoredTheme(memoryStore(new Map([[THEME_STORAGE_KEY, 'blue']]))), 'system')
  const broken = {
    getItem(): string | null {
      throw new Error('privacy mode')
    },
    setItem(): void {},
  }
  assert.equal(readStoredTheme(broken), 'system')
})

test('writeStoredTheme：写入同一 key；非法值抛 TypeError', () => {
  const store = memoryStore()
  writeStoredTheme('light', store)
  assert.equal(store.dump().get(THEME_STORAGE_KEY), 'light')
  assert.throws(
    () => writeStoredTheme('blue' as unknown as 'dark', store),
    /主题偏好不合法/,
  )
})

test('resolveTheme：system 跟随媒体，其余原样', () => {
  assert.equal(resolveTheme('dark', false), 'dark')
  assert.equal(resolveTheme('light', true), 'light')
  assert.equal(resolveTheme('system', true), 'dark')
  assert.equal(resolveTheme('system', false), 'light')
})

test('createThemeService：启动即把 data-theme 写到文档根与外壳根，并持久化切换', () => {
  const store = memoryStore()
  const root = fakeRoot()
  const documentElement = { dataset: {} as Record<string, string> }
  const doc = { documentElement } as unknown as Document
  const service = createThemeService({
    store,
    doc,
    root: root as unknown as HTMLElement,
    media: new FakeMedia(false) as unknown as MediaQueryList,
  })
  // 没有持久化偏好 → system；FakeMedia(false) → light。
  assert.equal(service.preference, 'system')
  assert.equal(service.resolved, 'light')
  assert.equal(documentElement.dataset['theme'], 'light')
  assert.equal(root.dataset['theme'], 'light')

  const seen: string[] = []
  const unsubscribe = service.subscribe((state) => seen.push(state.resolved))
  service.set('light')
  assert.equal(service.resolved, 'light')
  assert.equal(documentElement.dataset['theme'], 'light')
  assert.equal(root.dataset['theme'], 'light')
  assert.equal(store.dump().get(THEME_STORAGE_KEY), 'light')
  assert.deepEqual(seen, ['light'])

  // 同一偏好：不重复写存储、不通知。
  store.dump().set(THEME_STORAGE_KEY, 'sentinel')
  service.set('light')
  assert.equal(store.dump().get(THEME_STORAGE_KEY), 'sentinel')
  assert.deepEqual(seen, ['light'])

  unsubscribe()
  service.set('dark')
  assert.deepEqual(seen, ['light'])
  service.dispose()
})

test('createThemeService：system 跟随媒体，运行时媒体变化立即改 data-theme', () => {
  const media = new FakeMedia(false)
  const root = fakeRoot()
  const service = createThemeService({
    root: root as unknown as HTMLElement,
    media: media as unknown as MediaQueryList,
    initialPreference: 'system',
  })
  assert.equal(service.resolved, 'light')
  assert.equal(root.dataset['theme'], 'light')

  media.emit(true)
  assert.equal(service.prefersDark, true)
  assert.equal(service.resolved, 'dark')
  assert.equal(root.dataset['theme'], 'dark')

  // 非 system 时媒体变化只刷新 prefersDark，不改变实际主题。
  service.set('light')
  media.emit(false)
  assert.equal(service.resolved, 'light')
  media.emit(true)
  assert.equal(service.resolved, 'light')
  assert.equal(service.prefersDark, true)

  // 再切回 system 时用最新的媒体值解析。
  service.set('system')
  assert.equal(service.resolved, 'dark')

  service.dispose()
  assert.equal(media.listeners.size, 0, 'dispose 必须摘掉 matchMedia 监听')
})

test('createThemeService：循环顺序 dark → light → system → dark', () => {
  const media = new FakeMedia(true)
  const service = createThemeService({
    media: media as unknown as MediaQueryList,
    initialPreference: 'dark',
  })
  service.cycle()
  assert.equal(service.preference, 'light')
  service.cycle()
  assert.equal(service.preference, 'system')
  assert.equal(service.resolved, 'dark')
  service.cycle()
  assert.equal(service.preference, 'dark')
  service.dispose()
})

test('token：light 色板每个名字都有值，且主要表面与深色不同', () => {
  for (const name of COLOR_TOKEN_NAMES) {
    assert.equal(typeof THEME_COLORS.light[name], 'string', `light.${name} 缺失`)
    assert.notEqual(THEME_COLORS.light[name].trim(), '', `light.${name} 为空`)
  }
  for (const name of ['bg', 'panel', 'text', 'line', 'accent'] as const) {
    assert.notEqual(THEME_COLORS.light[name], THEME_COLORS.dark[name], `light.${name} 仍是深色值`)
  }
  // 旧契约：designTokens() 缺省仍是深色。
  assert.equal(designTokens().colors.bg, THEME_COLORS.dark.bg)
  assert.equal(designTokens('light').colors.bg, THEME_COLORS.light.bg)
})

test('themeCss：:root 与 .bio-root[data-theme="light"] 都有 color-scheme 与浅色覆盖', () => {
  const css = themeCss()
  assert.match(css, /^:root \{/m)
  assert.match(css, /color-scheme: dark;/)
  assert.match(css, /:root\[data-theme="light"\] \{[^}]*color-scheme: light;/)
  assert.match(css, /\.bio-root\[data-theme="light"\] \{[^}]*color-scheme: light;/)
  // 浅色块必须真的换了值，而不是只换 color-scheme。
  const lightBlock = css.slice(css.indexOf('.bio-root[data-theme="light"]'))
  assert.match(lightBlock, /--bio-bg: #eef2f6;/)
  assert.match(lightBlock, /--bio-text: #1c2733;/)
  // 单主题入口仍可拿浅色声明（测试/独立宿主用）。
  assert.match(tokensCss('.theme-x', 'light'), /--bio-bg: #eef2f6;/)
})

test('themeCss：画布默认深色，视口色条 token 固定深色画板（不跟页面浅色主题）', () => {
  const css = themeCss()
  const canvasBlock = css.slice(css.indexOf('.bio-viewport {'))
  assert.ok(canvasBlock.length > 0, '必须有为 .bio-viewport 生成的 token 覆盖块')
  assert.match(canvasBlock, /--bio-viewport-legend-title: #8d9aa7;/)
  assert.match(canvasBlock, /--bio-viewport-legend-tick: #d8e2ec;/)
  assert.match(canvasBlock, /--bio-viewport-legend-shadow: 0 1px 2px rgba\(0, 0, 0, 0\.75\);/)
  // 浅色主题的深字/白柔光不能落进默认的深色画布浮层（实测会"糊成一片"）。
  assert.ok(!canvasBlock.includes('#1c2733'))
  assert.ok(!canvasBlock.includes('rgba(255, 255, 255, 0.9)'))
})

test('themeCss：背景 tone 属性把视口浮层 token 切到对应画板', () => {
  const css = themeCss()
  const lightStart = css.indexOf('[data-viewport-background-tone="light"]')
  const darkStart = css.indexOf('[data-viewport-background-tone="dark"]')
  assert.ok(lightStart >= 0, '必须生成浅色画布 tone 的 token 块')
  assert.ok(darkStart >= 0, '必须生成深色画布 tone 的 token 块')
  // tone 块必须在 `.bio-viewport` 深色兜底之前，且用高优先级组合选择器覆盖它。
  const baseStart = css.indexOf('.bio-viewport {', lightStart)
  assert.ok(baseStart > lightStart, 'tone 块必须在 .bio-viewport 兜底之前')
  assert.match(css, /\.bio-viewport\[data-viewport-background-tone="light"\]/)
  const lightBlock = css.slice(lightStart, baseStart)
  assert.match(lightBlock, /--bio-viewport-legend-title: #5d6f80;/)
  assert.match(lightBlock, /--bio-viewport-legend-tick: #1c2733;/)
  assert.match(lightBlock, /--bio-viewport-legend-shadow: 0 1px 2px rgba\(255, 255, 255, 0\.9\);/)
  // 深色 tone 保持既有深色画板，默认行为不回归。
  const darkBlock = css.slice(darkStart, lightStart)
  assert.match(darkBlock, /--bio-viewport-legend-title: #8d9aa7;/)
  assert.match(darkBlock, /--bio-viewport-legend-tick: #d8e2ec;/)
})

test('tokensCss：颜色块按主题切换，深色旧值不变', () => {
  const dark = tokensCss('.bio-root', 'dark')
  assert.match(dark, /--bio-bg: #10151c;/)
  assert.match(dark, /--bio-panel: #161d26;/)
  assert.match(dark, /--bio-accent: #4cc2ff;/)
  const light = tokensCss('.bio-root', 'light')
  assert.match(light, /--bio-bg: #eef2f6;/)
  assert.match(light, /--bio-panel: #f7f9fb;/)
  assert.match(light, /--bio-accent: #0b6ea8;/)
})
