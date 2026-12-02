/**
 * Markdown 渲染器：语法 / 安全 / 表格 / 代码 / 链接。
 *
 * 渲染测试跑在 `client/test/dom-stub.js` 的最小 DOM 上——它刻意没有
 * `innerHTML`，所以这些用例同时证明“渲染器只创建节点、不拼 HTML”。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  isSafeHref,
  parseInline,
  parseMarkdown,
  renderMarkdown,
  renderMarkdownInto,
} from './markdown.js'
import { click, createStubDocument, findByClass, findByTag, flush } from './test/dom-stub.js'

/** 渲染并返回 `{ document, root }`。 */
function render(source, options) {
  const document = createStubDocument()
  return { document, root: renderMarkdown(source, document, options) }
}

/* ────────────────────────────── 标题 / 段落 ────────────────────────────── */

test('标题：一级到六级都渲染成对应 h 标签', () => {
  const source = ['# 一级', '## 二级', '### 三级', '#### 四级', '##### 五级', '###### 六级'].join('\n\n')
  const { root } = render(source)
  const expected = ['一级', '二级', '三级', '四级', '五级', '六级']
  for (let level = 1; level <= 6; level += 1) {
    const heading = findByTag(root, `h${level}`)
    assert.equal(heading.length, 1, `h${level} 应该出现一次`)
    assert.equal(heading[0].textContent, expected[level - 1])
  }
})

test('标题：#hashtag 不是标题，闭合的 ### 会被去掉', () => {
  const { root } = render('#hashtag\n\n## 标题 ##')
  assert.equal(findByTag(root, 'h1').length, 0, '#hashtag 不应变成标题')
  assert.equal(findByTag(root, 'h2')[0].textContent, '标题')
  assert.match(root.textContent, /#hashtag/)
})

test('段落与换行：空行分段，段内单换行渲染成 br', () => {
  const { root } = render('第一段第一行\n第一段第二行\n\n第二段')
  const paragraphs = findByTag(root, 'p')
  assert.equal(paragraphs.length, 2)
  assert.equal(paragraphs[0].textContent, '第一段第一行第一段第二行')
  assert.equal(findByTag(paragraphs[0], 'br').length, 1)
  assert.equal(paragraphs[1].textContent, '第二段')
})

/* ────────────────────────────── 行内语法 ────────────────────────────── */

test('粗体 / 斜体 / 删除线', () => {
  const { root } = render('**粗体** __也粗__ *斜体* _也斜_ ~~删除~~')
  assert.equal(findByTag(root, 'strong').length, 2)
  assert.equal(findByTag(root, 'em').length, 2)
  assert.equal(findByTag(root, 'del').length, 1)
  assert.equal(findByTag(root, 'del')[0].textContent, '删除')
})

test('snake_case 里的下划线不会被误判成斜体', () => {
  const inline = parseInline('use snake_case_name here')
  assert.equal(inline.some((node) => node.type === 'em'), false)
  const { root } = render('use snake_case_name here')
  assert.equal(findByTag(root, 'em').length, 0)
})

test('行内代码：保留内容，不解析里面的 Markdown / HTML', () => {
  const { root } = render('前 `a < b **不是粗体**` 后')
  const code = findByTag(root, 'code')
  assert.equal(code.length, 1)
  assert.equal(code[0].textContent, 'a < b **不是粗体**')
  assert.equal(findByTag(root, 'strong').length, 0)
})

test('反斜杠转义：\\* 不是斜体', () => {
  const { root } = render('这是 \\*字面星号\\*')
  assert.equal(findByTag(root, 'em').length, 0)
  assert.match(root.textContent, /\*字面星号\*/)
})

/* ────────────────────────────── 代码围栏 ────────────────────────────── */

test('围栏代码：语言标签、保留空白、横向滚动结构', () => {
  const source = ['```js', '\tconst x = 1', '', '  two = 2', '```'].join('\n')
  const { root } = render(source)
  const pre = findByTag(root, 'pre')
  assert.equal(pre.length, 1)
  const code = findByTag(pre[0], 'code')[0]
  assert.equal(code.textContent, '\tconst x = 1\n\n  two = 2', '代码块必须逐字保留空白')
  assert.equal(findByClass(root, 'bio-ai-md-code-lang')[0].textContent, 'js')
  assert.equal(findByClass(root, 'bio-ai-md-copy').length, 1, '代码块必须有复制按钮')
})

test('复制按钮：点击把代码原文交给注入的复制函数，并给成功反馈', async () => {
  const copied = []
  const { root } = render('```\nconst a = 1\n```', {
    copyText: async (text) => {
      copied.push(text)
      return true
    },
    copyFeedbackMs: 0,
  })
  const button = findByClass(root, 'bio-ai-md-copy')[0]
  click(button)
  await flush()
  assert.deepEqual(copied, ['const a = 1'])
  assert.equal(button.textContent, '已复制')
  assert.equal(findByTag(root, 'pre')[0].textContent, 'const a = 1')
})

test('复制按钮：剪贴板不可用时明确显示失败，不谎报成功', async () => {
  const { root } = render('```\nx\n```', { copyText: () => false, copyFeedbackMs: 0 })
  const button = findByClass(root, 'bio-ai-md-copy')[0]
  click(button)
  await flush()
  assert.equal(button.textContent, '复制失败')
})

test('复制按钮：默认在无 navigator.clipboard 的环境回退为失败（不抛错）', async () => {
  const root = renderMarkdown('```\nx\n```', createStubDocument())
  click(findByClass(root, 'bio-ai-md-copy')[0])
  await flush()
  assert.ok(findByClass(root, 'bio-ai-md-copy').length === 1)
})

test('未闭合的围栏代码一直吃到文末，不丢内容', () => {
  const { root } = render('```\nno close\nsecond line')
  assert.equal(findByTag(root, 'pre').length, 1)
  assert.equal(findByTag(root, 'pre')[0].textContent, 'no close\nsecond line')
})

/* ────────────────────────────── 列表 ────────────────────────────── */

test('无序 / 有序 / 任务列表', () => {
  const source = [
    '- 普通项',
    '- 第二项',
    '',
    '1. 第一步',
    '2. 第二步',
    '',
    '- [ ] 待办',
    '- [x] 完成',
  ].join('\n')
  const { root } = render(source)
  assert.equal(findByTag(root, 'ul').length, 2)
  assert.equal(findByTag(root, 'ol').length, 1)
  const inputs = findByTag(root, 'input')
  assert.equal(inputs.length, 2)
  assert.equal(inputs[0].checked, false)
  assert.equal(inputs[1].checked, true)
  assert.equal(inputs[0].disabled, true)
})

test('嵌套列表：子项在父项内部', () => {
  const { root } = render('- 父项\n  - 子项一\n  - 子项二\n- 兄弟项')
  const lists = findByTag(root, 'ul')
  assert.equal(lists.length, 2)
  assert.equal(findByTag(lists[0], 'li').length, 4)
  assert.match(lists[0].textContent, /父项子项一子项二兄弟项/)
})

test('有序列表从非 1 开始时保留 start', () => {
  const { root } = render('3. 第三\n4. 第四')
  const list = findByTag(root, 'ol')[0]
  assert.equal(list.getAttribute('start'), '3')
})

/* ────────────────────────────── 引用 / 分隔线 ────────────────────────────── */

test('引用：块级引用内仍解析粗体', () => {
  const { root } = render('> 引用 **重点**\n> 第二行')
  const quote = findByTag(root, 'blockquote')
  assert.equal(quote.length, 1)
  assert.equal(findByTag(quote[0], 'strong').length, 1)
  assert.match(quote[0].textContent, /引用 重点第二行/)
})

test('分隔线：--- / *** / ___ 都渲染成 hr', () => {
  const { root } = render('---\n\n***\n\n___')
  assert.equal(findByTag(root, 'hr').length, 3)
})

/* ────────────────────────────── 表格 ────────────────────────────── */

test('表格：表头、行、列对齐', () => {
  const source = ['| 左 | 中 | 右 |', '| :--- | :---: | ---: |', '| a | b | c |'].join('\n')
  const { root } = render(source)
  const table = findByTag(root, 'table')
  assert.equal(table.length, 1)
  const headers = findByTag(root, 'th')
  assert.equal(headers.length, 3)
  assert.deepEqual(headers.map((cell) => cell.textContent), ['左', '中', '右'])
  assert.ok(headers[0].className.split(/\s+/).includes('is-left'))
  assert.ok(headers[1].className.split(/\s+/).includes('is-center'))
  assert.ok(headers[2].className.split(/\s+/).includes('is-right'))
  assert.equal(findByTag(root, 'td').length, 3)
  assert.match(table[0].textContent, /abc/)
})

test('表格：单元格里的行内代码与转义管道', () => {
  const source = ['| 值 | 说明 |', '| --- | --- |', '| `a|b` | x \\| y |'].join('\n')
  const { root } = render(source)
  assert.equal(findByTag(root, 'table').length, 1)
  assert.match(root.textContent, /a\|b/)
  assert.match(root.textContent, /x \| y/)
})

test('表格：列数不匹配的行不会被吞成表格', () => {
  const source = ['| a | b |', '| --- | --- |', '| 1 | 2 |', '', '普通段落'].join('\n')
  const { root } = render(source)
  assert.equal(findByTag(root, 'table').length, 1)
  assert.equal(findByTag(root, 'p').at(-1).textContent, '普通段落')
})

/* ────────────────────────────── 链接 ────────────────────────────── */

test('链接：http/https/mailto 生成锚点；target=_blank + 安全 rel', () => {
  const { root } = render('[官网](https://example.com) [邮件](mailto:a@b.com) [http](http://a.b)')
  const anchors = findByTag(root, 'a')
  assert.equal(anchors.length, 3)
  assert.deepEqual(
    anchors.map((anchor) => anchor.getAttribute('href')),
    ['https://example.com', 'mailto:a@b.com', 'http://a.b'],
  )
  for (const anchor of anchors) {
    assert.equal(anchor.getAttribute('target'), '_blank')
    assert.match(anchor.getAttribute('rel'), /noopener/)
    assert.match(anchor.getAttribute('rel'), /noreferrer/)
    assert.match(anchor.getAttribute('rel'), /nofollow/)
  }
})

test('链接：javascript:/data:/相对路径退化为纯文本，绝不生成锚点', () => {
  const { root } = render(
    '[坏](javascript:alert(1)) [数据](data:text/html,<script>alert(1)</script>) [相对](./docs/x)',
  )
  assert.equal(findByTag(root, 'a').length, 0)
  assert.match(root.textContent, /javascript:alert\(1\)/)
  assert.match(root.textContent, /data:text\/html/)
  assert.match(root.textContent, /\.\/docs\/x/)
})

test('链接：危险协议的大小写/控制字符变形也被拒绝', () => {
  assert.equal(isSafeHref(' JaVaScRiPt:alert(1) '), false)
  assert.equal(isSafeHref('java\nscript:alert(1)'), false)
  assert.equal(isSafeHref('java\tscript:alert(1)'), false)
  assert.equal(isSafeHref('data:text/html,x'), false)
  assert.equal(isSafeHref('vbscript:msgbox(1)'), false)
  assert.equal(isSafeHref('https://example.com'), true)
  assert.equal(isSafeHref('mailto:a@b.com'), true)
  assert.equal(isSafeHref('https://'), false)
})

test('自动链接：<https://…> 与裸 URL；中文句号不并入 href', () => {
  const { root } = render('见 https://example.com/a?b=1。以及 <mailto:a@b.com>')
  const anchors = findByTag(root, 'a')
  assert.equal(anchors.length, 2)
  assert.equal(anchors[0].getAttribute('href'), 'https://example.com/a?b=1')
  assert.equal(anchors[1].getAttribute('href'), 'mailto:a@b.com')
  assert.match(root.textContent, /。以及/)
})

/* ────────────────────────────── 安全：原始 HTML ────────────────────────────── */

test('安全：script / iframe / img / on* 只作为文本，不创建元素', () => {
  const source = [
    '<script>window.__pwned = true</script>',
    '<iframe src="javascript:alert(1)"></iframe>',
    '<img src=x onerror="window.__pwned = true">',
    '<div onclick="alert(1)">点我</div>',
  ].join('\n\n')
  const { root } = render(source)
  assert.equal(findByTag(root, 'script').length, 0)
  assert.equal(findByTag(root, 'iframe').length, 0)
  assert.equal(findByTag(root, 'img').length, 0)
  assert.equal(findByTag(root, 'div').filter((node) => node !== root).length, 0)
  assert.match(root.textContent, /<script>window\.__pwned = true<\/script>/)
  assert.match(root.textContent, /onerror="window\.__pwned = true"/)
  assert.match(root.textContent, /onclick="alert\(1\)"/)
})

test('安全：图片语法不加载外部资源，按字面文本显示', () => {
  const { root } = render('![alt](https://tracker.example/x.png)')
  assert.equal(findByTag(root, 'img').length, 0)
  assert.match(root.textContent, /!\[alt\]\(https:\/\/tracker\.example\/x\.png\)/)
})

test('安全：链接 title 只进 title 属性，不拼 HTML', () => {
  const { root } = render('[x](https://e.com "标题 <script>")')
  const anchor = findByTag(root, 'a')[0]
  assert.equal(anchor.getAttribute('title'), '标题 <script>')
  assert.equal(findByTag(anchor, 'script').length, 0)
})

/* ────────────────────────────── 工具函数 / 集成 ────────────────────────────── */

test('parseMarkdown 返回可断言的 AST', () => {
  const blocks = parseMarkdown('## 标题\n\n正文 **粗**')
  assert.equal(blocks[0].type, 'heading')
  assert.equal(blocks[0].level, 2)
  assert.equal(blocks[1].type, 'paragraph')
  assert.equal(blocks[1].inline.some((node) => node.type === 'strong'), true)
})

test('renderMarkdownInto：原地替换流式纯文本，变成 Markdown 富文本', () => {
  const document = createStubDocument()
  const bubble = document.createElement('div')
  bubble.textContent = '## 流式纯文本'
  renderMarkdownInto(bubble, '## 流式完成\n\n**粗**', document)
  assert.equal(bubble.textContent, '流式完成粗')
  assert.equal(findByTag(bubble, 'h2').length, 1)
  assert.equal(findByTag(bubble, 'strong').length, 1)
})

test('renderMarkdown 需要 document，缺参数时明确抛 TypeError', () => {
  assert.throws(() => renderMarkdown('x', null), TypeError)
})
