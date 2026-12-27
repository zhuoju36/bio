/**
 * 回归守卫：BIM 视口的右键菜单接线。
 *
 * WebGL 视口不在 Node 里实例化；这里读源码钉住关键接线：共享菜单槽、右键
 * 未拖拽才弹菜单、三项动作落到 store，以及卸载时释放。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('./viewport-panel.js', import.meta.url), 'utf8')

test('BIM 视口：右键菜单走共享菜单槽并接入四项视图动作', () => {
  assert.match(source, /createMenuSlot\(/)
  assert.match(source, /className:\s*'bio-vcontext-menu bio-bim-context-menu'/)
  assert.match(source, /import \{ viewMenuFor \} from '\.\/viewport-menu\.js'/)
  assert.match(source, /contextMenu\.element\.addEventListener\('pointerdown'/)
  assert.match(source, /doc\.addEventListener\('pointerdown', onDocumentPointerDown, true\)/)
  assert.match(source, /contextMenu\.destroy\(\)/)
})

test('BIM 视口：右键拖拽仍旋转，只有未拖拽才弹菜单', () => {
  assert.match(source, /start !== null && start\.button === 2/)
  assert.match(source, /if \(providers\.size > 0 && !dragged\) showContextMenu\(event\)/)
  assert.match(source, /rightDragActive = true/)
  // 右键不能抢 OrbitControls 的指针捕获（否则右键拖拽旋转收不到事件）。
  assert.match(source, /if \(button === 0\) \{/)
})

test('BIM 视口：菜单动作落到 store 的对应接口', () => {
  assert.match(source, /store\.invertVisibleSelection\(\)/)
  assert.match(source, /store\.isolateSelected\(\)/)
  assert.match(source, /store\.hideSelected\(\)/)
  assert.match(source, /store\.showAll\(\)/)
})

test('BIM 视口：反选前置可见检查、root 原生菜单拦截、多指守卫、滚轮失焦关闭与可访问性（ADR-0083 P2-7 / P3-5）', () => {
  // 反选前先查可见构件数，避免全选反选得 0 误报「当前没有可见构件」
  assert.match(source, /if \(store\.getVisibleElements\(\)\.length === 0\)/)
  // root 层拦截 contextmenu，避免 .bio-bim-viewport-empty 漏出浏览器原生菜单
  assert.match(source, /root\.addEventListener\('contextmenu', onRootContextMenu\)/)
  assert.match(source, /root\.removeEventListener\('contextmenu', onRootContextMenu\)/)
  // wheel / resize / blur 关闭菜单并卸载清理
  assert.match(source, /root\.addEventListener\('wheel', onRootWheel/)
  assert.match(source, /win\?\.addEventListener\?\.\('resize', onWindowReset\)/)
  assert.match(source, /win\?\.addEventListener\?\.\('blur', onWindowReset\)/)
  // pointerId / button 守卫
  assert.match(source, /event\.pointerId !== start\.pointerId/)
  assert.match(source, /event\.button !== start\.button/)
  // menuitem 按钮与键盘导航
  assert.match(source, /doc\.createElement\('button'\)/)
  assert.match(source, /button\.setAttribute\?\.\('role', 'menuitem'\)/)
})
