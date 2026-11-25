/**
 * P66 真机验收：点画提示条从画布顶部移到底部坐标读数右侧。
 *
 * 用法：先在本 worktree 起演示服务（5181），再
 *   node docs/ui-mockups/real/p66-acceptance.mjs
 *
 * 真机（Playwright + 本机缓存 Chromium）上断言：
 *  1. 进入「建模 → 构件」点画：`.bio-vhint` 出现在底部坐标读数右侧，
 *     左沿 = 坐标读数右沿 + 8px、右沿 = 画布右边缘 − 12px（误差 ≤1px），
 *     与坐标读数同一水平中线（垂直中心差 ≤2px）；顶部 `.bio-vprompt` 不可见；
 *  2. 点第一下：底部提示更新为终点 + 长度，坐标读数宽度不变（定宽 9ch 未跳）；
 *     点第二下打开构件对话框；取消后 Esc 退出，底部提示消失、坐标读数还在；
 *  3. 回归：结果页点视图走 toast，底部提示不出现；视图页「显示荷载」仍走
 *     顶部 32px 提示条，底部提示保持隐藏；
 *  4. 窄窗口（1100×800）：底部提示仍占满到右缘，坐标读数不被挤小；
 *  5. 截图 p66-01…04，量到的几何写 `p66-verify-log.txt`，控制台 0 错误。
 *
 * 为什么用 DOM click 而不是 locator.click：locator 会为"滚入视口"改变页面
 * 状态，污染位置测量（与 p60/p61 同一理由）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5181/'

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

const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

const switchTab = async (tab) => {
  await page.evaluate((tabId) => {
    document.querySelector(`.bio-shell-ribbon-tab[data-tab="${tabId}"]`)?.click()
  }, tab)
  await wait(400)
}

const clickCommand = async (id) => {
  const found = await page.evaluate((commandId) => {
    const button = document.querySelector(`button[data-command="${commandId}"]`)
    if (button === null) return false
    button.click()
    return true
  }, id)
  await wait(450)
  return found
}

/**
 * 一次性读底部行 / 坐标读数 / 提示条 / 顶部提示条的几何与可见性。
 *
 * 全部在一个 evaluate 里读，避免多次读数之间提示条/计时器变化。
 */
const readLayout = () =>
  page.evaluate(() => {
    const wrapper = document.querySelector('.bio-viewport')
    const bottom = document.querySelector('.bio-vbottom')
    const cursor = document.querySelector('.bio-vcursor')
    const hint = document.querySelector('.bio-vhint')
    const top = document.querySelector('.bio-vprompt')
    const rect = (element) => {
      if (element === null) return null
      const box = element.getBoundingClientRect()
      return {
        left: Number(box.left.toFixed(2)),
        right: Number(box.right.toFixed(2)),
        top: Number(box.top.toFixed(2)),
        bottom: Number(box.bottom.toFixed(2)),
        width: Number(box.width.toFixed(2)),
        height: Number(box.height.toFixed(2)),
      }
    }
    const style = (element) => (element === null ? null : getComputedStyle(element))
    const hintStyle = style(hint)
    return {
      wrapper: rect(wrapper),
      bottom: rect(bottom),
      cursor: rect(cursor),
      hint: rect(hint),
      top: rect(top),
      bottomClass: bottom?.className ?? '',
      cursorParent: cursor?.parentElement?.className ?? '',
      hintParent: hint?.parentElement?.className ?? '',
      hintDisplay: hintStyle?.display ?? null,
      hintState: hint?.dataset.state ?? '',
      hintText: hint?.textContent ?? '',
      hintMessage: hint?.querySelector('.bio-vprompt-message')?.textContent ?? '',
      hintHint: hint?.querySelector('.bio-vprompt-hint')?.textContent ?? '',
      hintButtons: [...(hint?.querySelectorAll('button') ?? [])].map((button) => button.textContent),
      topDisplay: style(top)?.display ?? null,
      topState: top?.dataset.state ?? '',
      topText: top?.textContent ?? '',
      cursorText: cursor?.textContent ?? '',
      cursorWidth: cursor === null ? null : Number(cursor.getBoundingClientRect().width.toFixed(2)),
      fixedValueSpans: [...(cursor?.querySelectorAll('span') ?? [])].filter(
        (span) => span.style.minWidth === '9ch',
      ).length,
      toastDisplay: style(document.querySelector('.bio-vtoast'))?.display ?? null,
      toastText: document.querySelector('.bio-vtoast')?.textContent ?? '',
    }
  })

const centerY = (rect) => (rect.top + rect.bottom) / 2

/**
 * 底部行几何断言（宽窗口与窄窗口共用）。
 *
 * 误差口径按任务书：左/右沿 ≤1px，垂直中心 ≤2px；坐标读数宽度与基线一致。
 */
function expectBottomGeometry(label, layout, baselineWidth) {
  const hintGapLeft = layout.hint.left - (layout.cursor.right + 8)
  const hintGapRight = layout.wrapper.right - 12 - layout.hint.right
  const centerGap = Math.abs(centerY(layout.hint) - centerY(layout.cursor))
  note(
    `  几何（${label}）：读数 ${JSON.stringify(layout.cursor)}；提示 ${JSON.stringify(layout.hint)}；` +
      `左沿与读数右沿+8 差 ${hintGapLeft.toFixed(2)}px，右沿与画布右−12 差 ${hintGapRight.toFixed(2)}px，` +
      `垂直中心差 ${centerGap.toFixed(2)}px`,
  )
  expect(Math.abs(hintGapLeft) <= 1, `${label}：提示条左沿 = 坐标读数右沿 + 8px`, `${hintGapLeft.toFixed(2)}px`)
  expect(Math.abs(hintGapRight) <= 1, `${label}：提示条右沿 = 画布右边缘 − 12px`, `${hintGapRight.toFixed(2)}px`)
  expect(centerGap <= 2, `${label}：与坐标读数同一水平中线`, `${centerGap.toFixed(2)}px`)
  expect(
    layout.cursorWidth === baselineWidth,
    `${label}：坐标读数宽度不随提示条出现/更新而变`,
    `${layout.cursorWidth} / 基线 ${baselineWidth}`,
  )
  expect(layout.cursorParent === 'bio-vbottom', `${label}：坐标读数在 .bio-vbottom 内`, layout.cursorParent)
  expect(layout.hintParent === 'bio-vbottom', `${label}：提示条宿主在 .bio-vbottom 内`, layout.hintParent)
  expect(layout.fixedValueSpans === 3, `${label}：X/Y/Z 三个数值 span 仍是 9ch 定宽`, String(layout.fixedValueSpans))
}

/** 等页面把工作区打开、求解完并拉到结构文档（慢启动下可能十几秒）。 */
async function waitForDrawReady() {
  await page.waitForFunction(() => document.querySelector('.bio-viewport canvas') !== null, null, {
    timeout: 120000,
  })
  // 文档快照在 solve 之后异步到达；"点画能进去"是最终口径——文档没到时
  // 视口只给顶部错误、不进入绘制态，反复点不会留下半截状态。
  await switchTab('model')
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await clickCommand('struct.model.member')
    const layout = await readLayout()
    if (layout.hintDisplay === 'flex') return layout
    await wait(500)
  }
  throw new Error('等待点画就绪超时：文档快照始终未到')
}

/* ── 0. 打开演示并等点画可用 ─────────────────────────────── */

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
note(`打开演示：${BASE}`)
const baseline = await page.evaluate(() => {
  return new Promise((done) => {
    const tick = () => {
      const cursor = document.querySelector('.bio-vcursor')
      if (cursor === null) {
        setTimeout(tick, 100)
        return
      }
      done({ cursorWidth: Number(cursor.getBoundingClientRect().width.toFixed(2)) })
    }
    tick()
  })
})
note(`基线：坐标读数宽 ${baseline.cursorWidth}px（点画前定宽）`)
const entered = await waitForDrawReady()
note(`进入点画：底部提示 ${JSON.stringify(entered.hintMessage)} / ${JSON.stringify(entered.hintHint)}`)
expect(entered.hintDisplay === 'flex', '进入点画后底部提示条可见（display:flex）', String(entered.hintDisplay))
expect(entered.hintState === 'command', '底部提示条处于 command 态', entered.hintState)
expect(entered.hintMessage.includes('点取构件起点'), '底部提示内容是"点取构件起点"', entered.hintMessage)
expect(entered.hintButtons.includes('取消 Esc'), '底部提示条带「取消 Esc」', entered.hintButtons.join('|'))
expect(
  entered.topDisplay === 'none' && entered.topState === 'idle',
  '顶部 .bio-vprompt 在点画时不可见（idle）',
  `${entered.topDisplay}/${entered.topState}`,
)
expectBottomGeometry('进入点画', entered, baseline.cursorWidth)
await screenshot('p66-01-draw-hint-bottom.png')

/* ── 1. 点第一下：长度/下一步在底部更新 ─────────────────── */

await page.mouse.click(600, 450)
await wait(400)
// 点完第一下后把光标移向终点：长度提示由 pointermove 实时更新（不是压在起点上）。
await page.mouse.move(900, 420)
await wait(700)
const step2 = await readLayout()
note(
  `点第一下并移动光标：底部提示 ${JSON.stringify(step2.hintMessage)} / ${JSON.stringify(step2.hintHint)}；` +
    `按钮 ${step2.hintButtons.join('|')}`,
)
expect(step2.hintMessage.includes('点取构件终点'), '第一点后底部提示更新为"点取构件终点"', step2.hintMessage)
expect(
  /长度/.test(step2.hintHint) && /[\d.]+\s*m/.test(step2.hintHint),
  '底部行内同时给出实时长度提示（数值 + 单位）',
  step2.hintHint,
)
expect(step2.topDisplay === 'none', '第一点后顶部提示条仍不可见', String(step2.topDisplay))
expectBottomGeometry('第一点后', step2, baseline.cursorWidth)
await screenshot('p66-02-draw-hint-step2.png')

/* ── 2. 点第二下 → 构件对话框；取消后 Esc 退出 ───────────── */

await page.mouse.click(900, 420)
await wait(700)
const dialog = await page.evaluate(() => {
  const element = document.querySelector('.bio-vdraw-dialog')
  if (element === null) return null
  return {
    display: getComputedStyle(element).display,
    title: element.textContent.slice(0, 40),
  }
})
note(`第二点后构件对话框：${JSON.stringify(dialog)}`)
expect(dialog?.display === 'block', '点两下后打开构件参数对话框（长度可改）', String(dialog?.display))

const cancelled = await page.evaluate(() => {
  const dialogElement = document.querySelector('.bio-vdraw-dialog')
  if (dialogElement === null) return false
  const button = [...dialogElement.querySelectorAll('button')].find(
    (item) => item.textContent === '取消',
  )
  if (button === undefined) return false
  button.click()
  return true
})
expect(cancelled, '对话框「取消」可点', String(cancelled))
await wait(500)
const afterCancel = await readLayout()
note(`取消对话框后底部提示：${JSON.stringify(afterCancel.hintMessage)}`)
expect(afterCancel.hintDisplay === 'flex', '取消对话框后仍留在点画态（底部提示继续可见）', String(afterCancel.hintDisplay))

await page.keyboard.press('Escape')
await wait(700)
// 退出后移一下鼠标：截图里坐标读数应显示真实数字（仍在，且没有被挤小）。
await page.mouse.move(700, 500)
await wait(400)
const exited = await readLayout()
note(
  `Esc 退出后：底部提示 display ${exited.hintDisplay} / state ${exited.hintState}；` +
    `坐标读数文本 ${JSON.stringify(exited.cursorText)}`,
)
expect(exited.hintDisplay === 'none', 'Esc 退出后底部提示消失', String(exited.hintDisplay))
expect(
  /X\s*-?[\d.]+/.test(exited.cursorText.replace(/\s+/g, ' ')),
  'Esc 退出后坐标读数仍在并显示坐标',
  exited.cursorText,
)
expect(exited.cursorWidth === baseline.cursorWidth, '退出后坐标读数宽度不变', String(exited.cursorWidth))
await screenshot('p66-03-exit-clean.png')

/* ── 3. 回归：结果页视图走 toast，不出现底部提示 ─────────── */

await switchTab('result')
await clickCommand('struct.result.none')
await page.waitForFunction(
  () => {
    const toast = document.querySelector('.bio-vtoast')
    return toast !== null && getComputedStyle(toast).display !== 'none'
  },
  null,
  { timeout: 4000 },
)
const toastState = await readLayout()
note(
  `结果页视图：toast ${toastState.toastDisplay} ${JSON.stringify(toastState.toastText)}；` +
    `底部提示 ${toastState.hintDisplay}，顶部提示 ${toastState.topDisplay}`,
)
expect(toastState.toastDisplay === 'block', '结果页视图回声走 toast（display:block）', String(toastState.toastDisplay))
expect(toastState.toastText.includes('结果视图'), 'toast 文本是结果视图回声', toastState.toastText)
expect(toastState.hintDisplay === 'none', '结果页视图不出现底部建模提示', String(toastState.hintDisplay))
expect(toastState.topDisplay === 'none', '结果页视图不再占用顶部提示条', String(toastState.topDisplay))
await wait(1800)

/* ── 4. 回归：视图页「显示荷载」仍走顶部提示条 ───────────── */

await switchTab('view')
const loadsBefore = await page.evaluate(() => {
  const button = document.querySelector('button[data-command="struct.view.loads"]')
  return {
    checked: button?.querySelector('.bio-ribbon-check')?.textContent === '✓',
  }
})
await clickCommand('struct.view.loads')
await page.waitForFunction(
  () => {
    const prompt = document.querySelector('.bio-vprompt')
    return prompt !== null && getComputedStyle(prompt).display !== 'none'
  },
  null,
  { timeout: 4000 },
)
const viewState = await readLayout()
const expectedViewText = loadsBefore.checked ? '已隐藏荷载' : '已显示荷载'
note(
  `视图页「显示荷载」：顶部提示 ${viewState.topDisplay}/${viewState.topState}，` +
    `文本 ${JSON.stringify(viewState.topText)}；底部提示 ${viewState.hintDisplay}`,
)
expect(viewState.topDisplay === 'flex', '视图页命令仍在顶部显示 32px 提示条', String(viewState.topDisplay))
expect(viewState.topState === 'command', '顶部提示条处于 command 态', viewState.topState)
expect(viewState.topText.includes(expectedViewText), `顶部提示文本是「${expectedViewText}」`, viewState.topText)
expect(viewState.hintDisplay === 'none', '视图页命令不写底部建模提示条', String(viewState.hintDisplay))
await screenshot('p66-04-view-prompt-top.png')
// 还原图层状态，避免把演示数据改成"已显示荷载"。
await clickCommand('struct.view.loads')
await wait(300)

/* ── 4.5 回归：node 模式的成功回执到点后不能挂在顶部 ─────── */

// 节点工具单击即建、且**继续留在绘制态**：过去顶部回执靠下一次 renderDraw
// 用点画提示覆盖；点画提示搬到底部后，必须在 1.8s 计时器里主动收掉。
await switchTab('model')
await clickCommand('struct.model.node')
await page.mouse.click(700, 500)
await wait(2400)
const nodeState = await readLayout()
note(
  `节点模式回执：创建后 2.4s 顶部 ${nodeState.topDisplay}/${nodeState.topState}，` +
    `底部 ${nodeState.hintDisplay}/${nodeState.hintState}`,
)
expect(nodeState.topDisplay === 'none', '节点创建回执 1.8s 后顶部提示收起（不常驻）', String(nodeState.topDisplay))
expect(nodeState.hintDisplay === 'flex', '仍在节点点画态时底部提示继续可见', String(nodeState.hintDisplay))
await page.keyboard.press('Escape')
await wait(500)

/* ── 5. 窄窗口：提示条压缩、坐标读数不被挤小 ─────────────── */

await page.setViewportSize({ width: 1100, height: 800 })
await wait(900)
const narrowBaseline = await readLayout()
note(`窄窗口基线：画布 ${JSON.stringify(narrowBaseline.wrapper)}，坐标读数宽 ${narrowBaseline.cursorWidth}px`)
const narrowEntered = await waitForDrawReady()
note(
  `窄窗口进入点画：底部提示 ${JSON.stringify(narrowEntered.hintMessage)}；` +
    `提示宽 ${narrowEntered.hint.width}px`,
)
expect(narrowEntered.hintDisplay === 'flex', '窄窗口下底部提示条仍可见', String(narrowEntered.hintDisplay))
expectBottomGeometry('窄窗口', narrowEntered, baseline.cursorWidth)
expect(
  narrowEntered.wrapper.width < entered.wrapper.width,
  '窄窗口确实变窄（画布宽度小于宽窗口）',
  `${narrowEntered.wrapper.width} < ${entered.wrapper.width}`,
)
await page.keyboard.press('Escape')
await wait(500)

/* ── 6. 控制台与汇总 ─────────────────────────────────────── */

expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.join(' | ').slice(0, 300))

const passed = checks.filter((check) => check.pass).length
note('')
note(`断言：${passed}/${checks.length} 通过`)
if (passed !== checks.length) {
  note('失败断言：')
  for (const check of checks.filter((item) => !item.pass)) note(`  FAIL ${check.label}：${check.detail}`)
}
writeFileSync(
  resolve(SHOT, 'p66-verify-log.txt'),
  [
    'P66 真机验收日志（Playwright + 真实 Chromium，页面 UI 操作）',
    '',
    `画布（宽窗口）：${JSON.stringify(entered.wrapper)}`,
    `进入点画几何：读数 ${JSON.stringify(entered.cursor)}；提示 ${JSON.stringify(entered.hint)}`,
    `第一点后几何：读数 ${JSON.stringify(step2.cursor)}；提示 ${JSON.stringify(step2.hint)}`,
    `退出后：底部提示 ${exited.hintDisplay}，坐标读数 ${JSON.stringify(exited.cursor)}`,
    `窄窗口（1100×800）画布：${JSON.stringify(narrowEntered.wrapper)}`,
    `窄窗口几何：读数 ${JSON.stringify(narrowEntered.cursor)}；提示 ${JSON.stringify(narrowEntered.hint)}`,
    '',
    ...log,
    '',
  ].join('\n'),
)
note(`\n验证日志：${resolve(SHOT, 'p66-verify-log.txt')}`)

await browser.close()
if (passed !== checks.length) process.exitCode = 1
