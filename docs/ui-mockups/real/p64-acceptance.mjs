/**
 * P64 真机验收：模型树三项体验修复（字号 / 顺序 / 缩进）。
 *
 * 用法：先在本 worktree 起演示服务（5183），再
 *   node docs/ui-mockups/real/p64-acceptance.mjs
 *
 * 在真实 Chromium（Playwright 缓存）上断言：
 *  1. 分组顺序：材料 → 截面 → 节点 → 构件 → 板·墙 → 支座 → 约束 →
 *     预应力/索 → 荷载 → 施工阶段；前两位是 materials / sections（截图 01）；
 *  2. 字号：树行 computed font-size 都是 12px，与功能区小按钮标题 12px 一致；
 *     任何树行（含子标题/说明/详情/徽标/箭头）都不大于 12px（截图 02）；
 *  3. 缩进：折叠再展开「材料」「截面」，子行 padding-left 34px、组头 10px，
 *     差 24px；getBoundingClientRect().left + padding-left 的几何差同样是 24px；
 *     荷载组二层子项 56px（截图 03）；
 *  4. 窄面板：把左栏拖到最小 180px，行高仍 24px、不换行、箭头/标签不出界、
 *     树没有横向溢出（截图 04）。
 *
 * 用 DOM click（不是 locator.click）做折叠/展开：locator 会为"滚入视口"改变
 * 滚动位置，污染截图与缩进测量。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5183/'

const EXPECTED_GROUPS = [
  'materials',
  'sections',
  'nodes',
  'members',
  'slabs',
  'supports',
  'constraints',
  'prestress',
  'loads',
  'stages',
]

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
// deviceScaleFactor 2：字号/缩进对比截图能看清字形。
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}

const wait = (ms) => page.waitForTimeout(ms)

const screenshot = async (name, clip) => {
  await page.screenshot({ path: resolve(SHOT, name), ...(clip === undefined ? {} : { clip }) })
  note(`SHOT ${name}${clip === undefined ? '' : `（裁切 ${clip.width}×${clip.height} css px @2x）`}`)
}

/** 左栏（含树）的裁切区域：取左列宽度、从工作行顶部起固定高度。 */
const leftColumnClip = (height = 720) =>
  page.evaluate((wantedHeight) => {
    const column = document.querySelector('.bio-col.is-left')
    if (column === null) return null
    const box = column.getBoundingClientRect()
    return {
      x: Math.max(0, box.x - 2),
      y: Math.max(0, box.y - 2),
      width: Math.min(box.width + 4, window.innerWidth),
      height: Math.min(wantedHeight, window.innerHeight - box.y),
    }
  }, height)

/* ── 打开演示：默认工作区（门式刚架）自带材料/截面定义 ───────────── */
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(3000)
note(`打开演示：${BASE}`)

const readGroups = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-group-header]')].map((element) => ({
      key: element.dataset.groupHeader,
      label: element.children[1]?.textContent ?? '',
      collapsed: (element.children[0]?.textContent ?? '') === '▸',
    })),
  )

const clickHeader = async (key) => {
  await page.evaluate((groupKey) => {
    document.querySelector(`[data-group-header="${groupKey}"]`)?.click()
  }, key)
  await wait(250)
}

/** 把树滚到某组（虚拟列表只渲染可见窗口附近的行，不滚就查不到组头）。 */
const scrollToGroup = async (key) => {
  for (let top = 0; top <= 3000; top += 120) {
    await page.evaluate((value) => {
      const scroll = document.querySelector('.bio-tree-scroll')
      if (scroll !== null) scroll.scrollTop = value
    }, top)
    await wait(80)
    const found = await page.evaluate(
      (groupKey) => document.querySelector(`[data-group-header="${groupKey}"]`) !== null,
      key,
    )
    if (found) return true
  }
  return false
}

/** 一行树的可测值：字号、内边距、几何位置（文字列与整行都记）。 */
const readRows = (groupKey) =>
  page.evaluate((wanted) => {
    const header = document.querySelector(`[data-group-header="${wanted}"]`)
    if (header === null) return null
    const describe = (row) => {
      const style = getComputedStyle(row)
      const box = row.getBoundingClientRect()
      return {
        text: row.textContent,
        fontSize: style.fontSize,
        paddingLeft: style.paddingLeft,
        rowLeft: box.left,
        rowWidth: box.width,
        rowHeight: box.height,
        contentLeft: box.left + Number.parseFloat(style.paddingLeft),
        whiteSpace: style.whiteSpace,
      }
    }
    // 组头之后、下一个组头之前的可见树行就是该组子行（按 flatten 顺序排列）。
    const between = []
    let cursor = header.nextElementSibling
    while (cursor !== null) {
      if (cursor.dataset?.groupHeader !== undefined) break
      if (cursor.classList?.contains('bio-tree-row')) between.push(cursor)
      cursor = cursor.nextElementSibling
    }
    return { header: describe(header), children: between.map(describe) }
  }, groupKey)

const matTree = await readRows('materials')
const secTree = await readRows('sections')

/* ── ① 分组顺序：材料/截面在最前 ──────────────────────────────── */
const groups = await readGroups()
const keys = groups.map((group) => group.key)
expect(
  JSON.stringify(keys) === JSON.stringify(EXPECTED_GROUPS),
  '分组顺序 = 材料→截面→节点→构件→板·墙→支座→约束→预应力/索→荷载→施工阶段',
  keys.join(' → '),
)
expect(
  keys[0] === 'materials' && keys[1] === 'sections',
  '前两组是材料、截面（材料在截面之前）',
  `${keys[0]} / ${keys[1]}`,
)
expect(
  groups.find((group) => group.key === 'materials')?.collapsed === false,
  '材料默认展开',
)
expect(
  groups.find((group) => group.key === 'sections')?.collapsed === false,
  '截面默认展开',
)
expect(matTree !== null && matTree.children.length === 1, '材料组展开时可见 1 个子行', String(matTree?.children.length))
expect(secTree !== null && secTree.children.length === 2, '截面组展开时可见 2 个子行', String(secTree?.children.length))

const orderClip = await leftColumnClip(660)
await screenshot('p64-01-tree-order.png', orderClip ?? undefined)

/* ── ② 字号：树 12px = ribbon 小按钮标题 12px，且树内无 >12px ───── */
const fontInfo = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.bio-model-tree .bio-tree-row')]
  const rowSizes = rows.map((row) => ({
    className: row.className,
    text: row.textContent,
    fontSize: getComputedStyle(row).fontSize,
    // 行内所有后代（箭头/标签/细节/徽标/动作）也一并量：契约是"树内文字 ≤ 12px"。
    descendants: [...row.querySelectorAll('*')].map((element) => ({
      tag: element.tagName,
      fontSize: getComputedStyle(element).fontSize,
    })),
  }))
  const ribbonTitles = [
    ...document.querySelectorAll('.bio-shell-ribbon-button.is-small .bio-shell-ribbon-title'),
  ].map((title) => ({ text: title.textContent, fontSize: getComputedStyle(title).fontSize }))
  const headerRow = document.querySelector('[data-group-header="materials"]')
  const itemRow = document.querySelector('[data-item-kind="material"]')
  return {
    rowSizes,
    ribbonTitles,
    headerFont: headerRow === null ? null : getComputedStyle(headerRow).fontSize,
    itemFont: itemRow === null ? null : getComputedStyle(itemRow).fontSize,
  }
})
const toPx = (value) => Number.parseFloat(value)
const maxRowFont = Math.max(...fontInfo.rowSizes.map((row) => toPx(row.fontSize)))
expect(fontInfo.rowSizes.length > 0, `树上量到 ${fontInfo.rowSizes.length} 行`, String(fontInfo.rowSizes.length))
expect(maxRowFont <= 12, '任一树行 font-size 都不大于 12px', `最大 ${maxRowFont}px`)
expect(fontInfo.headerFont === '12px', '组头行 font-size = 12px', String(fontInfo.headerFont))
expect(fontInfo.itemFont === '12px', '条目行 font-size = 12px', String(fontInfo.itemFont))
expect(fontInfo.ribbonTitles.length > 0, '功能区有可对照的小按钮标题', String(fontInfo.ribbonTitles.length))
const ribbonSizes = [...new Set(fontInfo.ribbonTitles.map((title) => title.fontSize))]
expect(
  ribbonSizes.length === 1 && ribbonSizes[0] === '12px',
  '功能区小按钮标题 font-size = 12px',
  ribbonSizes.join(' / '),
)
expect(
  fontInfo.itemFont === fontInfo.ribbonTitles[0]?.fontSize,
  '树行字号与 ribbon 小按钮标题一致',
  `${fontInfo.itemFont} vs ${fontInfo.ribbonTitles[0]?.fontSize}`,
)
const oversized = fontInfo.rowSizes.flatMap((row) =>
  row.descendants
    .filter((child) => toPx(child.fontSize) > 12)
    .map((child) => `${child.tag} ${child.fontSize}（${row.text.trim()}）`),
)
expect(oversized.length === 0, '行内箭头/标签/细节/徽标/动作字号都不大于 12px', oversized.slice(0, 3).join('; '))

const fontClip = await page.evaluate(() => ({
  x: 0,
  y: 0,
  width: Math.min(900, window.innerWidth),
  height: Math.min(760, window.innerHeight),
}))
await screenshot('p64-02-tree-font.png', fontClip)

/* ── ③ 缩进：折叠再展开材料/截面，量 34−10 = 24px ─────────────── */
const indentation = {}
for (const key of ['materials', 'sections']) {
  await clickHeader(key) // 折叠
  const collapsed = await readRows(key)
  expect(collapsed.children.length === 0, `${key} 折叠后子行收起`, String(collapsed.children.length))
  await clickHeader(key) // 展开
  const expanded = await readRows(key)
  const header = expanded.header
  const first = expanded.children[0]
  expect(header !== undefined && first !== undefined, `${key} 展开后有子行可量`, String(expanded.children.length))
  expect(header.paddingLeft === '10px', `${key} 组头 padding-left = 10px`, header.paddingLeft)
  expect(first.paddingLeft === '34px', `${key} 子行 padding-left = 34px`, first.paddingLeft)
  const paddingDelta = toPx(first.paddingLeft) - toPx(header.paddingLeft)
  expect(paddingDelta === 24, `${key} 子行比组头多 24px 左内边距`, `${paddingDelta}px`)
  const geometryDelta = first.contentLeft - header.contentLeft
  expect(
    Math.abs(geometryDelta - 24) < 0.5,
    `${key} 几何左沿（getBoundingClientRect().left + padding）差 24px`,
    `${geometryDelta.toFixed(2)}px`,
  )
  indentation[key] = {
    headerPaddingLeft: header.paddingLeft,
    childPaddingLeft: first.paddingLeft,
    paddingDelta,
    geometryDelta,
    headerContentLeft: header.contentLeft,
    childContentLeft: first.contentLeft,
  }
  // 条目行的文字列比组头箭头列右移（组头多一个 12px 箭头 + 6px gap）。
  note(
    `   ${key}：组头 pad ${header.paddingLeft} / 子行 pad ${first.paddingLeft}；` +
      `contentLeft ${header.contentLeft.toFixed(1)} → ${first.contentLeft.toFixed(1)}`,
  )
}

// 二层缩进（荷载组：子标题 depth1 / 条目 depth2）也顺带量一次。
const foundLoads = await scrollToGroup('loads')
expect(foundLoads, '滚动后找到荷载组头')
await clickHeader('loads')
await scrollToGroup('loads') // 展开后行下移，再滚一次让子行进入渲染窗口
await wait(200)
const loads = await readRows('loads')
const loadHeader = loads?.header
const childHeader = await page.evaluate(() => {
  const row = document.querySelector('[data-group-child]')
  if (row === null) return null
  const style = getComputedStyle(row)
  const box = row.getBoundingClientRect()
  return {
    text: row.textContent,
    paddingLeft: style.paddingLeft,
    fontSize: style.fontSize,
    contentLeft: box.left + Number.parseFloat(style.paddingLeft),
  }
})
expect(childHeader !== null, '荷载组展开后有子标题行（depth 1）', String(childHeader?.text))
expect(childHeader?.paddingLeft === '34px', '子标题行 padding-left = 34px（depth 1）', String(childHeader?.paddingLeft))
const loadItem = await page.evaluate(() => {
  // 荷载条目是 item.kind === 'info'（样式/工况/组合三层的叶子行），depth 2。
  const row = document.querySelector('[data-item-kind="info"]')
  if (row === null) return null
  const style = getComputedStyle(row)
  return { paddingLeft: style.paddingLeft, text: row.textContent }
})
expect(loadItem !== null, '荷载组展开后有叶子条目（depth 2）', String(loadItem?.text))
expect(loadItem?.paddingLeft === '56px', '荷载条目 padding-left = 56px（depth 2）', String(loadItem?.paddingLeft))
note(
  `   loads：组头 pad ${loadHeader?.paddingLeft} / 子标题 pad ${childHeader?.paddingLeft} / ` +
    `条目 pad ${loadItem?.paddingLeft ?? 'n/a'}`,
)

// 回到顶部再截缩进图（材料/截面在最上面）。
await page.evaluate(() => {
  const scroll = document.querySelector('.bio-tree-scroll')
  if (scroll !== null) scroll.scrollTop = 0
})
await wait(300)
const indentClip = await leftColumnClip(560)
await screenshot('p64-03-tree-indent.png', indentClip ?? undefined)

/* ── ④ 窄面板 180px：不换行、箭头/标签不出界、无横向溢出 ───────── */
const splitter = await page.evaluate(() => {
  const element = document.querySelector('.bio-splitter-left')
  if (element === null) return null
  const box = element.getBoundingClientRect()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
})
expect(splitter !== null, '找到左栏分隔条')
const startLeft = await page.evaluate(() =>
  Number.parseFloat(getComputedStyle(document.querySelector('.bio-col.is-left')).width),
)
if (splitter !== null) {
  await page.mouse.move(splitter.x, splitter.y)
  await page.mouse.down()
  await page.mouse.move(splitter.x - 200, splitter.y, { steps: 10 })
  await page.mouse.up()
  await wait(400)
}
const narrow = await page.evaluate(() => {
  const shell = document.querySelector('.bio-shell')
  const left = document.querySelector('.bio-col.is-left')
  const scroll = document.querySelector('.bio-tree-scroll')
  const panel = document.querySelector('.bio-model-tree')
  const rows = [...document.querySelectorAll('.bio-model-tree .bio-tree-row')]
  const panelRect = panel?.getBoundingClientRect() ?? null
  const rowDetails = rows.map((row) => {
    const box = row.getBoundingClientRect()
    const spans = [...row.children].filter((child) => child.getBoundingClientRect().width > 0)
    const spanRects = spans.map((child) => {
      const rect = child.getBoundingClientRect()
      return { left: rect.left, right: rect.right }
    })
    return {
      text: row.textContent,
      height: box.height,
      whiteSpace: getComputedStyle(row).whiteSpace,
      spansInside: panelRect === null
        ? false
        : spanRects.every((rect) => rect.left >= panelRect.left - 1 && rect.right <= panelRect.right + 1),
      spanRects,
    }
  })
  return {
    widthVar: getComputedStyle(shell).getPropertyValue('--bio-left-width').trim(),
    columnWidth: left?.getBoundingClientRect().width ?? null,
    scrollClient: scroll?.clientWidth ?? null,
    scrollWidth: scroll?.scrollWidth ?? null,
    panelRight: panelRect?.right ?? null,
    rows: rowDetails,
  }
})
const narrowWidth = Number.parseFloat(narrow.widthVar)
expect(narrowWidth === 180, '左栏已拖到最小宽度 180px', `${narrow.widthVar}（列宽 ${narrow.columnWidth?.toFixed(1)}px）`)
expect(narrow.rows.length > 0, '窄面板下树行仍渲染', String(narrow.rows.length))
const badHeights = narrow.rows.filter((row) => Math.abs(row.height - 24) > 0.5)
expect(badHeights.length === 0, '窄面板下行高仍 24px（不换行）', badHeights.map((row) => `${row.text.trim()}=${row.height}px`).slice(0, 3).join('; '))
const badWrap = narrow.rows.filter((row) => row.whiteSpace !== 'nowrap')
expect(badWrap.length === 0, '窄面板下行保持 nowrap', badWrap.map((row) => row.whiteSpace).join(','))
const outside = narrow.rows.filter((row) => row.spansInside !== true)
expect(outside.length === 0, '窄面板下箭头/标签都在树面板内（不出界）', outside.map((row) => row.text.trim()).slice(0, 3).join('; '))
expect(
  (narrow.scrollWidth ?? 0) <= (narrow.scrollClient ?? 0) + 1,
  '窄面板下树没有横向溢出（长文本走省略号）',
  `${narrow.scrollWidth} ≤ ${narrow.scrollClient}+1`,
)
await screenshot('p64-04-narrow-180.png', (await leftColumnClip(560)) ?? undefined)

// 拖回原宽度，别把演示留在 180px。
if (splitter !== null) {
  const now = await page.evaluate(() => {
    const element = document.querySelector('.bio-splitter-left')
    if (element === null) return null
    const box = element.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })
  if (now !== null) {
    const delta = startLeft - (narrow.columnWidth ?? 0)
    await page.mouse.move(now.x, now.y)
    await page.mouse.down()
    await page.mouse.move(now.x + delta, now.y, { steps: 10 })
    await page.mouse.up()
    await wait(300)
  }
}

/* ── ⑤ 控制台 0 错误 + 落盘 ─────────────────────────────────── */
const failed = checks.filter((check) => check.pass !== true)
note(`断言 ${checks.length} 条，失败 ${failed.length} 条；控制台错误 ${consoleErrors.length} 条`)
note(`字号实测：组头 ${fontInfo.headerFont} / 条目 ${fontInfo.itemFont} / ribbon 小按钮标题 ${ribbonSizes.join(' / ')}`)
note(`缩进实测：${JSON.stringify(indentation)}`)
writeFileSync(resolve(SHOT, 'p64-verify-log.txt'), `${log.join('\n')}\n`)
writeFileSync(resolve(SHOT, 'p64-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 1)}\n`)
await browser.close()

if (failed.length > 0 || consoleErrors.length > 0) {
  console.error('验收失败', failed)
  process.exitCode = 1
}
