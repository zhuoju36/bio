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
