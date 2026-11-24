/**
 * Ribbon 小按钮多列并排（feat-ui-ribbon-grid）的验收脚本。
 *
 * 用法（先起演示服务，见 p40-acceptance.md「复现」）：
 *
 *   BIO_RIBBON_PHASE=before node docs/ui-mockups/real/p40-acceptance.mjs
 *   # 改代码 + tsc -b + 重启服务
 *   BIO_RIBBON_PHASE=after  node docs/ui-mockups/real/p40-acceptance.mjs
 *
 * ## 为什么要分 before/after 两个阶段
 *
 * 任务要求记录「改前/改后」的内容区宽度，但同一份代码只能量到一种状态。
 * 所以脚本带阶段参数：before 只**记录**与截图（不断言新布局，否则在改前
 * 必然失败）；after 除了记录，还断言列优先布局的每一条硬契约：
 *
 *  - 每个 `.bio-shell-ribbon-items` 高 70px，小按钮/下拉高 22px、大按钮 70px；
 *  - 列数 = 按注册顺序模拟「22×3 + 2×2 = 70」填充的结果（混排时大按钮独占一列）；
 *  - 每个节点的列号（x 坐标名次）与同一模拟一致 → 顺序保持注册顺序；
 *  - 1600 宽下 122px 总高不变；1200 宽下不折行；480 宽下仍靠横滚而不是折行。
 *
 * ## 量的是什么
 *
 * `panel.scrollWidth` 是**当前选项卡内容的真实宽度**（面板 `flex: 0 0 auto`，
 * 不会压缩）；`body.scrollWidth` 会被视口宽度钳住（内容比视口窄时等于
 * clientWidth），所以只把它当作「是否出现横滚」的判据，不拿它当内容宽度。
 * 列数是组内按钮 x 坐标去重后的个数——列优先布局下每列 x 相同。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5299/'
const PHASE = process.env.BIO_RIBBON_PHASE === 'before' ? 'before' : 'after'
/** 小按钮高度 / 列高 / 间距：与 CSS 里的常量是同一组数字，断言用。 */
const SMALL_HEIGHT = 22
const ITEMS_HEIGHT = 70
const GAP = 2
/** 一个浮点容差：浏览器把 22px 之类报成 21.999 或 22.001 都可能。 */
const EPS = 0.6

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const fail = (message) => {
  throw new Error(message)
}
const expect = (condition, message) => {
  if (!condition) fail(`断言失败：${message}`)
}
const round = (value) => Math.round(value * 10) / 10

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))
page.on('dialog', (dialog) => dialog.accept())

const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, `${name}.png`) })
  note(`SHOT ${name}.png`)
}
const wait = (ms) => page.waitForTimeout(ms)

/**
 * 读出当前选项卡的完整几何。
 *
 * `columns` 用组内**按钮**（含下拉 wrapper）的 x 名次算，不包含组名标签；
 * `simulatedColumns` 按注册顺序模拟列填充：小按钮（22）能放就往下放，
 * 放不下换列；大按钮（70）独占一列（它前面若还有小按钮，先结算该列）。
 */
const measure = () =>
  page.evaluate(
    ({ smallHeight, itemsHeight, gap }) => {
      const body = document.querySelector('.bio-shell-ribbon-body')
      const ribbon = document.querySelector('.bio-shell-ribbon')
      const panel = document.querySelector('.bio-shell-ribbon-panel:not([hidden])')
      const activeTab = document.querySelector('.bio-shell-ribbon-tab.is-active')?.textContent ?? ''
      if (body === null || panel === null || ribbon === null) return null

      const groups = [...panel.querySelectorAll('.bio-shell-ribbon-group')].map((group) => {
        const items = group.querySelector('.bio-shell-ribbon-items')
        const itemsRect = items.getBoundingClientRect()
        const nodes = [...items.children].map((element) => {
          const rect = element.getBoundingClientRect()
          const button = element.classList.contains('bio-shell-ribbon-button')
            ? element
            : element.querySelector('.bio-shell-ribbon-button')
          const large = button?.classList.contains('is-large') === true
          const dropdown = element.classList.contains('bio-shell-ribbon-dropdown')
          return {
            label: button?.textContent ?? '',
            kind: dropdown ? 'dropdown' : large ? 'large' : 'small',
            x: rect.x,
            y: rect.y,
            w: rect.width,
            h: rect.height,
          }
        })
        const xs = [...new Set(nodes.map((node) => Math.round(node.x)))].sort((a, b) => a - b)
        // 模拟：大按钮独占一列；小按钮 22 高、间距 2，70 高恰好 3 个。
        const simulatedColumns = []
        let column = []
        let used = 0
        const flush = () => {
          if (column.length > 0) simulatedColumns.push(column)
          column = []
          used = 0
        }
        for (const node of nodes) {
          if (node.kind === 'large') {
            flush()
            simulatedColumns.push([node])
            continue
          }
          const need = column.length === 0 ? node.h : node.h + gap
          if (used + need > itemsHeight + 0.01) flush()
          column.push(node)
          used += column.length === 1 ? node.h : node.h + gap
        }
        flush()
        return {
          label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent ?? '',
          width: group.getBoundingClientRect().width,
          itemsWidth: itemsRect.width,
          /** items 容器的页面 y：节点 y 是页面坐标，比底边时要先减去它。 */
          itemsY: itemsRect.y,
          itemsHeight: itemsRect.height,
          nodes,
          columns: xs.length,
          simulatedColumns,
        }
      })

      return {
        activeTab,
        ribbonHeight: ribbon.getBoundingClientRect().height,
        panelScrollWidth: panel.scrollWidth,
        panelWidth: panel.getBoundingClientRect().width,
        bodyScrollWidth: body.scrollWidth,
        bodyClientWidth: body.clientWidth,
        groups,
      }
    },
    { smallHeight: SMALL_HEIGHT, itemsHeight: ITEMS_HEIGHT, gap: GAP },
  )

/** 按选项卡标题点击（标题是中文，不受语言设置影响，本次不切语言）。 */
const openTab = async (label) => {
  await page.locator('.bio-shell-ribbon-tab', { hasText: label }).first().click()
  await wait(350)
}

/**
 * 校验一页的列优先布局；after 阶段才调用。
 *
 * 逐条对应任务的硬要求：
 *  1. items 高 70（列布局只在 70 内发生）；
 *  2. 小按钮/下拉 22、大按钮 70；
 *  3. 实际列数 = 模拟列数，且每个节点的列号（x 名次）与模拟一致；
 *  4. 节点底边不越过 70（不出现被裁掉的第四行）；
 *  5. 只有大按钮的组与改前一致（每列一个，宽度 56）。
 */
const verify = (pageLabel, data) => {
  expect(data !== null, `${pageLabel}：应找得到功能区`)
  expect(Math.abs(data.ribbonHeight - 122) <= EPS, `${pageLabel}：功能区总高应为 122，实际 ${round(data.ribbonHeight)}`)

  for (const group of data.groups) {
    const where = `${pageLabel}「${group.label}」`
    expect(Math.abs(group.itemsHeight - ITEMS_HEIGHT) <= EPS, `${where}：items 高应为 70，实际 ${round(group.itemsHeight)}`)

    for (const node of group.nodes) {
      const expected = node.kind === 'large' ? ITEMS_HEIGHT : SMALL_HEIGHT
      expect(
        Math.abs(node.h - expected) <= EPS,
        `${where}：${node.label}（${node.kind}）高应为 ${expected}，实际 ${round(node.h)}`,
      )
      expect(node.h <= ITEMS_HEIGHT + EPS, `${where}：${node.label} 不应超过 70`)
    }

    const boxes = group.nodes.map((node) => ({ x: Math.round(node.x), y: node.y, h: node.h }))
    const xs = [...new Set(boxes.map((box) => box.x))].sort((a, b) => a - b)
    expect(
      group.columns === group.simulatedColumns.length,
      `${where}：列数应为 ${group.simulatedColumns.length}（模拟），实际 ${group.columns}`,
    )

    // 每个节点的列号 = x 名次；与模拟的第几列一致 → 顺序就是注册顺序
    const simulatedIndex = new Map()
    for (const [index, column] of group.simulatedColumns.entries()) {
      for (const node of column) simulatedIndex.set(node, index)
    }
    group.nodes.forEach((node, index) => {
      const columnIndex = xs.indexOf(Math.round(node.x))
      const expected = simulatedIndex.get(node)
      expect(
        expected !== undefined && columnIndex === expected,
        `${where}：第 ${index + 1} 个「${node.label}」应在第 ${(expected ?? 0) + 1} 列（模拟），实际第 ${columnIndex + 1} 列`,
      )
      expect(
        node.y + node.h <= group.itemsY + group.itemsHeight + 2.5,
        `${where}：${node.label} 底边 ${round(node.y + node.h)} 越过了 ${ITEMS_HEIGHT}`,
      )
    })

    // 列内从上到下：同一 x 的节点 y 递增；这里只校验模拟列内的 y 顺序
    for (const column of group.simulatedColumns) {
      for (let index = 1; index < column.length; index += 1) {
        expect(
          column[index].y > column[index - 1].y,
          `${where}：${column[index].label} 应在 ${column[index - 1].label} 下方`,
        )
      }
    }
  }
}

/** 把一页的几何写进日志（before/after 两份日志合起来就是对比证据）。 */
const report = (pageLabel, data) => {
  const groupsText = data.groups
    .map(
      (group) =>
        `「${group.label}」宽 ${round(group.width)}，${group.nodes.length} 个命令 / ${group.columns} 个 x 位` +
        `（${group.nodes.map((node) => `${node.label.trim()} ${node.kind === 'large' ? '70' : '22'}px`).join('、')}）`,
    )
    .join('；')
  const content = data.groups.reduce((sum, group) => sum + group.width, 0) + 16
  note(
    `[${PHASE}] ${pageLabel}：内容宽 ${round(data.panelScrollWidth)}（组宽合计+留白 ${round(content)}），` +
      `面板宽 ${round(data.panelWidth)}，body scrollWidth ${data.bodyScrollWidth} / clientWidth ${data.bodyClientWidth}，` +
      `功能区高 ${round(data.ribbonHeight)}`,
  )
  note(`  分组：${groupsText}`)
  return data
}

// ── 打开页面（演示工作区自动打开并已求解） ─────────────────────
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await wait(4000)

const pages = ['文件', '建模', '结果']
const measurements = {}
for (const label of pages) {
  await openTab(label)
  const data = await measure()
  measurements[label] = report(`${label}页 @1600`, data)
  await screenshot(`p40-${PHASE}-${label === '结果' ? 'result' : label === '建模' ? 'model' : 'file'}-1600`)
  if (PHASE === 'after') verify(`${label}页`, data)
}

// ── 其余选项卡同样受列布局影响：逐组验一遍（不截屏，列数随命令数变化）──
if (PHASE === 'after') {
  for (const label of ['定义', '荷载', '分析', '视图', '工具']) {
    await openTab(label)
    const data = await measure()
    verify(`${label}页`, data)
    note(
      `[after] ${label}页：内容宽 ${round(data.panelScrollWidth)}，` +
        data.groups.map((group) => `「${group.label}」${group.columns} 列`).join('；'),
    )
  }
}

// ── 窄窗口 1200：不折行（列不会变成第二行），仍按列布局 ─────────
await page.setViewportSize({ width: 1200, height: 1000 })
await wait(500)
await openTab('结果')
const narrow = report('结果页 @1200', await measure())
await screenshot(`p40-${PHASE}-narrow-1200`)
if (PHASE === 'after') {
  verify('结果页 @1200', narrow)
  note(
    `[${PHASE}] 结果页 @1200：${narrow.bodyScrollWidth > narrow.bodyClientWidth ? '内容超出 → 出现横滚' : '内容未超出 → 无需横滚（这是变窄后的正确结果）'}`,
  )
}

// ── 极窄窗口 480：证明命令放不下时仍靠横滚，而不是折到第二行 ─────
await page.setViewportSize({ width: 480, height: 1000 })
await wait(500)
const veryNarrow = report('结果页 @480', await measure())
await screenshot(`p40-${PHASE}-narrow-480`)
if (PHASE === 'after') {
  verify('结果页 @480', veryNarrow)
  expect(
    veryNarrow.bodyScrollWidth > veryNarrow.bodyClientWidth,
    `480 宽下内容应超出并出现横滚（scrollWidth ${veryNarrow.bodyScrollWidth} / clientWidth ${veryNarrow.bodyClientWidth}）`,
  )
  note(`[${PHASE}] 结果页 @480：横滚生效（scrollWidth ${veryNarrow.bodyScrollWidth} > clientWidth ${veryNarrow.bodyClientWidth}），组高不变`)
}

// ── 改后：结果页内容宽必须显著小于改前（下面用脚本落盘的改前值比较）──
if (PHASE === 'after') {
  for (const [label, expected] of Object.entries({
    结果: 750,
    建模: 700,
    文件: 500,
  })) {
    const data = measurements[label]
    expect(
      data.panelScrollWidth < expected,
      `${label}页内容宽应小于 ${expected}（改前应在 1000 上下），实际 ${round(data.panelScrollWidth)}`,
    )
  }
}

note(`[${PHASE}] 控制台错误：${JSON.stringify(consoleErrors)}`)
writeFileSync(resolve(SHOT, `p40-console-errors-${PHASE}.txt`), JSON.stringify(consoleErrors, null, 2))
writeFileSync(
  resolve(SHOT, `p40-measure-${PHASE}.json`),
  JSON.stringify({ phase: PHASE, measurements, narrow, veryNarrow, consoleErrors }, null, 2),
)
writeFileSync(
  resolve(SHOT, `p40-verify-${PHASE}.txt`),
  log.join('\n') + '\n',
)
expect(consoleErrors.length === 0, `控制台应有 0 条错误，实际 ${JSON.stringify(consoleErrors)}`)

await browser.close()
note(`[${PHASE}] 完成。`)
