/**
 * P53 选中耗时测量：2250 构件模型选中 1 根 / 50 根。
 *
 * 口径与 P41 一致：`Performance.getMetrics()` 的 `ScriptDuration` 差值（秒 → ms），
 * 由 Playwright 通过 CDP 读取。数字受宿主负载影响，所以每档重复 5 轮取中位数，
 * 单次值一并落盘。
 *
 * ## 两套口径，缺一不可
 *
 * 1. **viewportOnly**：屏蔽 `bio:struct-selection-changed` 的窗口广播，只量
 *    "store 落地 → 视口 sync → 选中层重建"这一段。这是本任务的改动面；
 * 2. **withWorkbench**：真实整页（工作台模型树/构件表/属性面板会按选择重绘）。
 *    这部分在 `bio-plugin-struct-workbench/client/**`，**本任务禁改**，且 P41
 *    已记录它才是 2250 构件下的大头（~45–100 ms）。两套数字都报，避免把
 *    别人的成本算到自己头上，也避免假装整页 < 20 ms。
 *
 * ## 选择走的是正式通道
 *
 * 用 `bio:struct-select-request` 窗口事件（工作台模型树/定义过滤点选时派发的
 * 同一条契约）。它不是测试后门：`store.js::applySelectRequest` 就是该事件的
 * 唯一处理入口，和真实点击落进同一个 `selectMany`。
 *
 * 用法：
 *   # 改前（基线提交）
 *   git checkout f5388c0 && PHASE=before node docs/ui-mockups/real/p53-perf.mjs
 *   git checkout feat-no-damping-glow
 *   PHASE=after node docs/ui-mockups/real/p53-perf.mjs
 */
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SHOT = dirname(fileURLToPath(import.meta.url))
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'

/** 2250 构件（8×8×10 层）：与 P41 同一生成参数。 */
export async function openLargeModel(page) {
  await page.goto(process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5512/', {
    waitUntil: 'load',
    timeout: 60_000,
  })
  await page.waitForTimeout(2500)
  const generated = await page.evaluate(async () => {
    const spans = (count, length) => Array.from({ length: count }, () => length)
    const options = {
      name: 'P53 2250',
      axisX: { spans: spans(8, 6) },
      axisY: { spans: spans(8, 6) },
      stories: { heights: spans(10, 3.6), baseElevation: 0 },
      defaults: { materialName: 'C30', columnSection: '柱 400×400', beamSection: '梁 300×600' },
      want: { columns: true, beams: true, slabs: false, supports: true },
    }
    const post = async (url, body) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return { status: response.status, body: await response.json().catch(() => null) }
    }
    const built = await post('/api/struct/generate', { options })
    const opened = await post('/api/struct/open', {
      document: built.body.document,
      mode: 'editable',
    })
    window.dispatchEvent(new Event('bio:document-replaced'))
    return {
      members: built.body.document.members.length,
      openStatus: opened.status,
    }
  })
  await page.waitForFunction(() => document.body.innerText.includes('共 2250 根构件'), null, {
    timeout: 180_000,
  })
  // 文本可能还是上一份文档的（"求解器 femrs" 在旧结果里也有）；而且替换事件会
  // 触发串行重载，加载中 `geometry` 会短暂变回 null。必须等**连续几次**都稳定
  // 在"2250 构件 + 有求解结果"，否则会在半截状态上测选择耗时。
  let stable = 0
  const deadline = Date.now() + 180_000
  while (stable < 3) {
    if (Date.now() > deadline) throw new Error('等待 2250 构件模型稳定超时')
    const ready = await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      const memberCount = store.geometry?.members?.length ?? 0
      return memberCount >= 2000 && store.solution !== null
    })
    stable = ready ? stable + 1 : 0
    await page.waitForTimeout(300)
  }
  await page.waitForTimeout(800)
  return generated
}

/** 选中 1 / 50 根构件的 ScriptDuration（ms）。入口由调用方准备好 page 与 CDP。 */
export async function measureSelectionPerf(page, cdp) {
  const scriptSeconds = async () => {
    const metrics = (await cdp.send('Performance.getMetrics')).metrics
    return metrics.find((metric) => metric.name === 'ScriptDuration').value
  }
  const nextFrame = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) =>
          requestAnimationFrame(() => requestAnimationFrame(resolveFrame)),
        ),
    )
  const measure = async (fn) => {
    const before = await scriptSeconds()
    const value = await fn()
    const after = await scriptSeconds()
    return { ms: Math.round((after - before) * 1e5) / 100, value }
  }
  /**
   * 只做选择（store 落地 → 视口 sync → 选中层重建），不等渲染帧。
   *
   * 这是"选择响应"里真正由选择驱动的脚本；渲染在下一帧的 rAF 里，混进来
   * 的调度抖动（宿主负载高时可达 20–30 ms）与"选中快不快"无关。
   */
  const dispatch = (members, skipWorkbench) =>
    page.evaluate(
      ({ members, skipWorkbench }) => {
        const original = window.dispatchEvent
        if (skipWorkbench) {
          window.dispatchEvent = function (event) {
            if (event?.type === 'bio:struct-selection-changed') return true
            return original.call(this, event)
          }
        }
        const started = performance.now()
        try {
          const detail = { members, nodes: [] }
          window.dispatchEvent(new CustomEvent('bio:struct-select-request', { detail }))
        } finally {
          window.dispatchEvent = original
        }
        return Math.round((performance.now() - started) * 100) / 100
      },
      { members, skipWorkbench },
    )
  /** 选择 + 等一帧渲染（CDP 口径的"直到画面更新"）。 */
  const dispatchAndFrame = async (members, skipWorkbench) => {
    const syncMs = await dispatch(members, skipWorkbench)
    await nextFrame()
    return syncMs
  }

  const ids = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return (store.geometry?.members ?? [])
      .filter((member) => Number.isFinite(member?.id))
      .map((member) => member.id)
  })
  if (ids.length < 50) throw new Error(`模型只有 ${ids.length} 根构件，不足 50 根`)

  const samples = {
    one: { viewportOnly: [], withWorkbench: [], frameViewport: [] },
    fifty: { viewportOnly: [], withWorkbench: [], frameViewport: [] },
  }
  const syncSamples = { one: [], fifty: [] }
  const sets = { one: ids.slice(0, 1), fifty: ids.slice(0, 50) }
  const clear = async () => {
    await dispatch([], true)
    await nextFrame()
  }
  // 先热身 3 轮（不记录）：首轮会带上 JIT/首次建几何的固定成本，混进中位数
  // 会系统性偏高；热身与正式测量的调用完全相同，不改变测量语义。
  for (let round = 0; round < 3; round += 1) {
    for (const key of ['one', 'fifty']) {
      await clear()
      await dispatch(sets[key], true)
      await nextFrame()
    }
  }
  const ROUNDS = 11
  for (let key of ['one', 'fifty']) {
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const skipWorkbench of [true, false]) {
        // 先清空（不计入），再测"选中"这一段。
        await clear()
        const report = await measure(() => dispatch(sets[key], skipWorkbench))
        samples[key][skipWorkbench ? 'viewportOnly' : 'withWorkbench'].push(report.ms)
        if (skipWorkbench) syncSamples[key].push(report.value)
        await nextFrame()
      }
      // 第三组口径：选择 + 一帧渲染（画面真的更新）。
      await clear()
      const framed = await measure(() => dispatchAndFrame(sets[key], true))
      samples[key].frameViewport.push(framed.ms)
      await nextFrame()
    }
  }
  const summary = {}
  for (const key of ['one', 'fifty']) {
    summary[key] = {}
    for (const mode of ['viewportOnly', 'withWorkbench', 'frameViewport']) {
      const sorted = [...samples[key][mode]].sort((a, b) => a - b)
      summary[key][mode] = {
        samples: samples[key][mode],
        median: sorted[Math.floor(sorted.length / 2)],
        p90: sorted[Math.floor(sorted.length * 0.9)],
        max: sorted[sorted.length - 1],
      }
    }
    const sync = [...syncSamples[key]].sort((a, b) => a - b)
    summary[key].syncInPage = {
      samples: syncSamples[key],
      median: sync[Math.floor(sync.length / 2)],
      max: sync[sync.length - 1],
    }
  }

  // 空闲帧开销：选中 50 根后 600 ms 内不该有持续渲染/重建。
  await dispatch(sets.fifty, true)
  await nextFrame()
  const idleBefore = await scriptSeconds()
  await page.waitForTimeout(600)
  const idleAfter = await scriptSeconds()
  summary.idle600ms = Math.round((idleAfter - idleBefore) * 1e5) / 100
  summary.memberCount = ids.length
  summary.selected50 = sets.fifty
  return summary
}

/* ── CLI：独立跑改前/改后 ───────────────────────────────────── */
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { chromium } = await import('/home/zhuoju36/dev/node_modules/playwright/index.mjs')
  const phase = process.env.PHASE === 'before' ? 'before' : 'after'
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const generated = await openLargeModel(page)
  const perf = await measureSelectionPerf(page, cdp)
  const evidence = { phase, base: process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5512/', generated, perf, consoleErrors }
  writeFileSync(resolve(SHOT, `p53-perf-${phase}.json`), `${JSON.stringify(evidence, null, 1)}\n`)
  console.log(JSON.stringify(evidence, null, 1))
  await browser.close()
  if (consoleErrors.length > 0) process.exitCode = 1
}
