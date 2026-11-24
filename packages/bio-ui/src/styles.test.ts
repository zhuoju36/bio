/**
 * 外壳样式的**全局滚动条**断言。
 *
 * 这条测试不渲染 DOM（`SHELL_STYLES` 是纯字符串），只钉住用户验收项：
 * "左栏模型树与底栏表格的滚动条是深色细条"——在深色主题下不能再出现浏览器
 * 默认的亮灰/白条。样式一旦被删掉或被改成新色值，这里必须失败。
 *
 * 同时检查滚动条规则**只使用现有 CSS 变量**：需求明确"不引入新色值"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SHELL_STYLES } from './styles.ts'

/** 取包含关键字的样式段落（从"滚动条"小节到字符串末尾）。 */
const scrollbarSection = SHELL_STYLES.slice(SHELL_STYLES.indexOf('── 滚动条'))

test('全局滚动条：WebKit 伪元素存在，宽/高 8px、圆角 3px、滑块用 --bio-line', () => {
  assert.notEqual(SHELL_STYLES.indexOf('── 滚动条'), -1, 'styles.ts 里必须保留滚动条小节')
  assert.match(scrollbarSection, /::-webkit-scrollbar\s*\{[^}]*width:\s*8px/)
  assert.match(scrollbarSection, /::-webkit-scrollbar\s*\{[^}]*height:\s*8px/)
  assert.match(scrollbarSection, /::-webkit-scrollbar-track\s*\{[^}]*background:\s*transparent/)
  assert.match(
    scrollbarSection,
    /::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--bio-line\)/,
  )
  assert.match(scrollbarSection, /::-webkit-scrollbar-thumb\s*\{[^}]*border-radius:\s*3px/)
  assert.match(
    scrollbarSection,
    /::-webkit-scrollbar-thumb:hover\s*\{[^}]*background:\s*var\(--bio-muted\)/,
  )
})

test('全局滚动条：Firefox / 标准属性覆盖 root 与全部后代（scrollbar-width 不继承）', () => {
  // scrollbar-color 继承，但 scrollbar-width 不继承：只写 .bio-root 会让
  // 子容器（左栏模型树/底栏表格）仍是默认宽度，因此必须带 .bio-root *。
  assert.match(
    scrollbarSection,
    /\.bio-root\s*,\s*\.bio-root\s*\*\s*\{[^}]*scrollbar-width:\s*thin/,
  )
  assert.match(
    scrollbarSection,
    /\.bio-root\s*,\s*\.bio-root\s*\*\s*\{[^}]*scrollbar-color:\s*var\(--bio-line\)\s+transparent/,
  )
})

test('全局滚动条：.bio-scroll-x 也显式覆盖（横向滚动条同样是细条）', () => {
  assert.match(scrollbarSection, /\.bio-scroll-x\s*\{[^}]*scrollbar-width:\s*thin/)
  assert.match(
    scrollbarSection,
    /\.bio-scroll-x\s*\{[^}]*scrollbar-color:\s*var\(--bio-line\)\s+transparent/,
  )
  assert.match(scrollbarSection, /\.bio-scroll-x::-webkit-scrollbar\s*\{[^}]*height:\s*8px/)
  assert.match(
    scrollbarSection,
    /\.bio-scroll-x::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--bio-line\)/,
  )
})

test('全局滚动条：只用现有 CSS 变量，不引入新色值', () => {
  // 去掉注释后再找 hex，避免注释里的说明文字造成误报。
  const withoutComments = scrollbarSection.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.doesNotMatch(withoutComments, /#[0-9a-fA-F]{3,8}/, '滚动条样式不允许写死颜色')
  assert.doesNotMatch(withoutComments, /rgba?\(/, '滚动条样式不允许写死 rgb()')
  // 轨道可透明、也可与面板同色；这里选择透明（露出 --bio-panel）。
  assert.match(withoutComments, /background:\s*transparent/)
})
