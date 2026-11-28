/**
 * P61 验收：结果视图回声从「满宽提示条」改为「顶部居中小 toast」。
 *
 * 用法：先在本 worktree 起演示服务（5186），再
 *   node docs/ui-mockups/real/p61-acceptance.mjs
 *
 * 真机（Playwright + 本机缓存 Chromium）上断言：
 *  1. 结果页 10 个视图逐一点击：`.bio-vprompt` 始终 idle；`.bio-vtoast` 出现、
 *     文本正确、opacity 1；宽度 ≤ 360px 且 < 画布宽 50%；水平中心与画布中心
 *     偏差 ≤ 1px；与 HUD 同一行（top 10px）；
 *  2. 淡入淡出：采样 opacity 曲线，约 1.2s 开始淡出、1.4s 后 display:none；
 *  3. 快速连点 5 个视图：单一 `.bio-vtoast`、只剩最后文本、不堆叠；
 *  4. 视图页「显示荷载」仍走 32px 提示条（回归，不被误改），toast 保持隐藏；
 *  5. 截图 p61-01…04，实测值写 `p61-verify-log.txt`。
 *
 * 为什么用 DOM click（不是 locator.click）：和 p60 同一理由——locator 会为
 * "滚入视口"改变页面状态，污染位置测量；这里要测的是 toast 的像素位置。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5186/'

const RESULT_VIEWS = [
  ['struct.result.none', '结果视图：原始模型'],
  ['struct.result.deformation', '结果视图：变形'],
  ['struct.result.moment-my', '结果视图：弯矩 M_y'],
  ['struct.result.moment-mz', '结果视图：弯矩 M_z'],
  ['struct.result.shear-y', '结果视图：剪力 V_y'],
  ['struct.result.shear-z', '结果视图：剪力 V_z'],
  ['struct.result.axial', '结果视图：轴力 N'],
  ['struct.result.torsion', '结果视图：扭矩 T'],
  ['struct.result.stress', '结果视图：应力'],
  // 当前 fixture 没有模态结果，振型按钮的回声是"先做模态分析"的明确原因；
  // 有模态数据时的短文案（第 k 阶振型：f = …）由 mode-commands.test.js 钉住。
  ['struct.result.mode', '当前结果没有模态数据（先做模态分析）'],
]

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
  const active = await page.evaluate(
    () => document.querySelector('.bio-shell-ribbon-tab.is-active')?.getAttribute('data-tab') ?? null,
  )
  expect(active === tab, `已切到 ${tab} 页`, String(active))
}

const clickCommand = async (id) => {
  const found = await page.evaluate((commandId) => {
    const button = document.querySelector(`button[data-command="${commandId}"]`)
    if (button === null) return false
    button.click()
    return true
  }, id)
  expect(found, `按钮存在且可点击：${id}`)
}

/** 读 toast / 提示条 / 画布的位置与样式（一次 evaluate，避免多次读数期间 toast 过期）。 */
const readToast = () =>
  page.evaluate(() => {
    const toast = document.querySelector('.bio-vtoast')
    const prompt = document.querySelector('.bio-vprompt')
    const hud = document.querySelector('.bio-viewport-hud')
    const canvas =
      document.querySelector('.bio-viewport canvas') ?? document.querySelector('.bio-viewport')
    if (toast === null || prompt === null || canvas === null) return null
    const toastRect = toast.getBoundingClientRect()
    const canvasRect = canvas.getBoundingClientRect()
    const hudRect = hud === null ? null : hud.getBoundingClientRect()
    const toastStyle = getComputedStyle(toast)
    const promptStyle = getComputedStyle(prompt)
    return {
      text: toast.textContent,
      display: toastStyle.display,
      opacity: Number.parseFloat(toastStyle.opacity),
      state: toast.dataset.state ?? '',
      width: toastRect.width,
      height: toastRect.height,
      left: toastRect.left,
      top: toastRect.top,
      center: toastRect.left + toastRect.width / 2,
      centerOffset: toastRect.left + toastRect.width / 2 - (canvasRect.left + canvasRect.width / 2),
      topOffset: toastRect.top - canvasRect.top,
      canvasWidth: canvasRect.width,
      canvasCenter: canvasRect.left + canvasRect.width / 2,
      transitionProperty: toastStyle.transitionProperty,
      transitionDuration: toastStyle.transitionDuration,
      promptDisplay: promptStyle.display,
      promptState: prompt.dataset.state ?? '',
      promptText: prompt.textContent,
      hudTopOffset: hudRect === null ? null : hudRect.top - canvasRect.top,
    }
  })

/** 等文本更新 + 淡入完成（opacity 1），头部后续测量不再抢时间。 */
const waitToast = async (text) => {
  await page.waitForFunction(
    (expected) => document.querySelector('.bio-vtoast')?.textContent === expected,
    text,
    { timeout: 8000 },
  )
  await page.waitForFunction(
    () => {
      const toast = document.querySelector('.bio-vtoast')
      if (toast === null) return false
      const style = getComputedStyle(toast)
      return style.display !== 'none' && Number.parseFloat(style.opacity) >= 0.99
    },
    null,
    { timeout: 8000 },
  )
}

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
// 先等视口/功能区挂载完成（刚启动时 HUD 与结果命令可能还没注册），再等首屏求解。
await page.waitForFunction(
  () =>
    document.querySelector('.bio-viewport canvas') !== null &&
    document.querySelector('.bio-vtoast') !== null &&
    document.querySelector('.bio-vprompt') !== null &&
    document.querySelector('button[data-command="struct.result.none"]') !== null,
  null,
  { timeout: 30000 },
)
// 等首屏求解结束（状态栏出现"就绪"或至少不再"正在求解"），最多 30s。
await page
  .waitForFunction(
    () => {
      const status = document.querySelector('.bio-status-text')?.textContent ?? ''
      return status !== '' && !status.includes('正在求解')
    },
    null,
    { timeout: 30000 },
  )
  .catch(() => note('NOTE 等待首屏求解结束超时，按固定等待继续'))
await wait(1200)
note(`打开演示：${BASE}`)
note(`视口尺寸：${await page.evaluate(() => `${window.innerWidth}×${window.innerHeight}`)}`)

// 初始态：toast 隐藏、提示条 idle（否则后面的"结果命令不写提示条"不成立）。
const initial = await readToast()
expect(initial !== null, 'toast / 提示条 / 画布都挂在 DOM 上')
expect(initial?.display === 'none', '初始 .bio-vtoast 隐藏', String(initial?.display))
expect(initial?.promptDisplay === 'none', '初始 .bio-vprompt 隐藏（idle）', String(initial?.promptDisplay))
expect(initial?.promptState === 'idle', '初始提示条 data-state=idle', String(initial?.promptState))

/* ── 1. 结果页 10 个视图逐一验证 ───────────────────────────── */

await switchTab('result')

let maxWidth = 0
let maxCenterOffset = 0
let maxTopOffsetDelta = 0
for (const [id, expectedText] of RESULT_VIEWS) {
  await clickCommand(id)
  await waitToast(expectedText)
  const state = await readToast()
  expect(state !== null, `${id} toast 挂载`, '')
  if (state === null) continue

  const promptIdle = state.promptDisplay === 'none' && state.promptState === 'idle'
  const widthOk = state.width <= 360.5 && state.width < state.canvasWidth * 0.5
  const centerOk = Math.abs(state.centerOffset) <= 1
  const topOk = Math.abs(state.topOffset - 10) <= 1
  maxWidth = Math.max(maxWidth, state.width)
  maxCenterOffset = Math.max(maxCenterOffset, Math.abs(state.centerOffset))
  maxTopOffsetDelta = Math.max(maxTopOffsetDelta, Math.abs(state.topOffset - 10))

  note(
    `  ${id}：文本=${JSON.stringify(state.text)}，宽 ${state.width.toFixed(2)}px（画布 ${state.canvasWidth.toFixed(0)}px），` +
      `中心偏移 ${state.centerOffset.toFixed(2)}px，top ${state.topOffset.toFixed(2)}px，` +
      `opacity ${state.opacity.toFixed(3)}，prompt ${state.promptDisplay}/${state.promptState}`,
  )
  expect(state.text === expectedText, `${id} toast 文本正确`, JSON.stringify(state.text))
  expect(state.display === 'block', `${id} toast display:block`, state.display)
  expect(state.opacity >= 0.99, `${id} toast opacity 1`, state.opacity.toFixed(3))
  expect(widthOk, `${id} 宽度 ≤ 360px 且 < 画布宽 50%`, `${state.width.toFixed(2)}px`)
  expect(centerOk, `${id} 水平中心与画布中心偏差 ≤ 1px`, `${state.centerOffset.toFixed(2)}px`)
  expect(topOk, `${id} 与 HUD 同一行（top 10px）`, `${state.topOffset.toFixed(2)}px`)
  expect(promptIdle, `${id} 不写满宽提示条（.bio-vprompt 保持 idle）`, `${state.promptDisplay}/${state.promptState}`)
  expect(
    state.transitionProperty.includes('opacity') && state.transitionDuration === '0.18s',
    `${id} 淡出由 opacity 过渡（180ms）`,
    `${state.transitionProperty} ${state.transitionDuration}`,
  )
}
note(
  `结果页 10 视图：最大宽度 ${maxWidth.toFixed(2)}px，最大中心偏移 ${maxCenterOffset.toFixed(2)}px，` +
    `最大 top 偏差 ${maxTopOffsetDelta.toFixed(2)}px`,
)
expect(maxWidth <= 360.5, '10 个视图 toast 最大宽度 ≤ 360px', `${maxWidth.toFixed(2)}px`)
expect(maxCenterOffset <= 1, '10 个视图 toast 最大中心偏移 ≤ 1px', `${maxCenterOffset.toFixed(2)}px`)

/* ── 2. 淡入淡出：页面内采样 opacity 曲线 ─────────────────── */

// 在页面内点击并逐帧采样：外部 evaluate 在软件 WebGL 下会被渲染帧拖慢，
// 页面内 requestAnimationFrame 才能拿到真实的过渡数值。
const lifecycle = await page.evaluate(async () => {
  const button = document.querySelector('button[data-command="struct.result.moment-mz"]')
  const toast = document.querySelector('.bio-vtoast')
  if (button === null || toast === null) return null
  button.click()
  const start = performance.now()
  const samples = []
  await new Promise((done) => {
    const tick = () => {
      const style = getComputedStyle(toast)
      samples.push({
        at: Number((performance.now() - start).toFixed(1)),
        opacity: Number(Number.parseFloat(style.opacity).toFixed(3)),
        display: style.display,
        state: toast.dataset.state ?? '',
        text: toast.textContent,
      })
      // P160：画布 toast hold 3600 + fade 250，采样窗口要覆盖完整生命周期。
      if (performance.now() - start > 6000) done()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  return samples
})

if (lifecycle === null) {
  expect(false, '淡入淡出：页面内采样可用', 'toast/按钮缺失')
} else {
  const firstVisible = lifecycle.find((sample) => sample.display !== 'none')
  const fullyShown = lifecycle.find((sample) => sample.opacity >= 0.99)
  const fadeStart = lifecycle.find((sample) => sample.state === 'fading')
  const hidden = lifecycle.find((sample) => sample.display === 'none')
  const fadingSamples = lifecycle.filter(
    (sample) => sample.state === 'fading' && sample.opacity > 0 && sample.opacity < 1,
  )
  note(
    `  采样 ${lifecycle.length} 帧：首次可见 ${firstVisible?.at ?? '—'}ms，opacity=1 ${fullyShown?.at ?? '—'}ms，` +
      `开始淡出 ${fadeStart?.at ?? '—'}ms，隐藏 ${hidden?.at ?? '—'}ms，` +
      `淡出中间帧 ${fadingSamples.length} 个（${fadingSamples.map((s) => s.opacity).slice(0, 6).join(', ')}）`,
  )
  expect(firstVisible !== undefined, '淡入：toast 首次出现', `${firstVisible?.at ?? '—'}ms`)
  expect(fullyShown !== undefined, '淡入：opacity 到达 1', `${fullyShown?.at ?? '—'}ms`)
  expect(fadeStart !== undefined, '保持后开始淡出（data-state=fading）', `${fadeStart?.at ?? '—'}ms`)
  expect(hidden !== undefined, '淡出后隐藏（display:none）', `${hidden?.at ?? '—'}ms`)
  if (hidden !== undefined) {
    // 软 GL 无头环境下计时器可能被渲染帧推迟；正常机器约 3.85s（3600 + 250）。
    expect(hidden.at >= 3500 && hidden.at <= 5000, '约 3.9s 后 opacity=0 且 display:none', `${hidden.at}ms`)
    const hadZeroOpacity = lifecycle.some(
      (sample) => sample.at >= 3500 && sample.at <= hidden.at && sample.opacity <= 0.01,
    )
    expect(hadZeroOpacity, '隐藏前 opacity 已变为 0', String(hadZeroOpacity))
    if (fadeStart !== undefined) {
      const fadeGap = hidden.at - fadeStart.at
      expect(fadeGap >= 200 && fadeGap <= 900, 'fade 250ms（计时器间隔）', `${fadeGap}ms`)
    }
  }
}

/* ── 3. 快速连点 5 个视图：只剩最后文本、不堆叠 ────────────── */

await wait(1800)
const rapid = await page.evaluate(() => {
  const ids = [
    'struct.result.deformation',
    'struct.result.moment-my',
    'struct.result.moment-mz',
    'struct.result.shear-y',
    'struct.result.shear-z',
  ]
  for (const id of ids) document.querySelector(`button[data-command="${id}"]`)?.click()
  return {
    count: document.querySelectorAll('.bio-vtoast').length,
    text: document.querySelector('.bio-vtoast')?.textContent ?? '',
  }
})
expect(rapid.count === 1, '画布上只有一个 .bio-vtoast（不堆叠）', String(rapid.count))
expect(rapid.text === '结果视图：剪力 V_z', '连点 5 个视图后只剩最后一条文本', JSON.stringify(rapid.text))
await waitToast('结果视图：剪力 V_z')
const rapidState = await readToast()
expect(rapidState?.display === 'block', '连点后 toast 可见', String(rapidState?.display))
expect(
  rapidState?.promptDisplay === 'none' && rapidState?.promptState === 'idle',
  '连点后提示条仍 idle（结果回声不写提示条）',
  `${rapidState?.promptDisplay}/${rapidState?.promptState}`,
)
await wait(1800)
expect((await readToast())?.display === 'none', '连点后同样按时隐藏', '')

/* ── 4. 截图：fade-in / hold / gone ───────────────────────── */

await clickCommand('struct.result.deformation')
const fadeInShot = await readToast()
note(`截图 01 前 toast：display ${fadeInShot?.display}，opacity ${fadeInShot?.opacity.toFixed(3)}，state ${fadeInShot?.state}`)
await screenshot('p61-01-toast-fade-in.png')
await wait(250)

// 截图 01 本身在软 GL 下要花掉近 1s；hold 截图重新点一次，避免拍到淡出中途。
await clickCommand('struct.result.moment-mz')
await waitToast('结果视图：弯矩 M_z')
await wait(250)
const holdShot = await readToast()
expect(holdShot?.opacity === 1 && holdShot?.display === 'block', '截图 02 前 toast 处于保持态（opacity 1）', `${holdShot?.opacity}`)
await screenshot('p61-02-toast-hold.png')
note(`截图 02：宽 ${holdShot?.width.toFixed(2)}px，中心偏移 ${holdShot?.centerOffset.toFixed(2)}px，文本 ${JSON.stringify(holdShot?.text)}`)

await page.waitForFunction(
  () => {
    const toast = document.querySelector('.bio-vtoast')
    return toast !== null && getComputedStyle(toast).display === 'none'
  },
  null,
  { timeout: 5000 },
)
const goneShot = await readToast()
expect(goneShot?.display === 'none' && goneShot?.opacity === 0, '截图 03 前 toast 已隐藏', `${goneShot?.display}/${goneShot?.opacity}`)
await screenshot('p61-03-toast-gone.png')

/* ── 5. 视图页命令回归：仍走 32px 提示条 ──────────────────── */

await switchTab('view')
const loadsBefore = await page.evaluate(() => {
  const button = document.querySelector('button[data-command="struct.view.loads"]')
  return {
    text: button?.textContent ?? '',
    checked: button?.querySelector('.bio-ribbon-check')?.textContent === '✓',
  }
})
await clickCommand('struct.view.loads')
// 视图命令写提示条（command 态），1.5s 后自动回 idle；读数要赶在它收起前。
await page.waitForFunction(
  () => {
    const prompt = document.querySelector('.bio-vprompt')
    return prompt !== null && getComputedStyle(prompt).display !== 'none'
  },
  null,
  { timeout: 3000 },
)
const viewFeedback = await readToast()
const expectedViewText = loadsBefore.checked ? '已隐藏荷载' : '已显示荷载'
note(
  `  视图页「显示荷载」：提示条 ${viewFeedback?.promptDisplay}/${viewFeedback?.promptState}，` +
    `文本 ${JSON.stringify(viewFeedback?.promptText)}；toast ${viewFeedback?.display}/${viewFeedback?.state}`,
)
expect(viewFeedback?.promptDisplay === 'flex', '视图页命令仍显示 32px 提示条（display:flex）', String(viewFeedback?.promptDisplay))
expect(viewFeedback?.promptState === 'command', '提示条处于 command 态', String(viewFeedback?.promptState))
expect(
  viewFeedback?.promptText.includes(expectedViewText),
  '提示条文本是视图命令回执',
  JSON.stringify(viewFeedback?.promptText),
)
expect(viewFeedback?.display === 'none', '视图页命令不写 toast（toast 仍隐藏）', String(viewFeedback?.display))
await screenshot('p61-04-prompt-still-used-by-view.png')
// 还原图层状态，避免把演示数据改成"已显示荷载"。
await clickCommand('struct.view.loads')
await wait(200)

/* ── 6. 控制台与汇总 ──────────────────────────────────────── */

expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.join(' | ').slice(0, 300))

const passed = checks.filter((check) => check.pass).length
note('')
note(`断言：${passed}/${checks.length} 通过`)
if (passed !== checks.length) {
  note('失败断言：')
  for (const check of checks.filter((item) => !item.pass)) note(`  FAIL ${check.label}：${check.detail}`)
}
writeFileSync(resolve(SHOT, 'p61-verify-log.txt'), `${log.join('\n')}\n`)

await browser.close()
if (passed !== checks.length) process.exitCode = 1
