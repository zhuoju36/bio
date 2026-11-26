/**
 * p49 验收：构件 β / 端部偏心的属性面板编辑（局部坐标输入，全局坐标存储）。
 *
 * 用法：先起演示服务（本 worktree 代码），再
 *   BIO_DEMO_URL=http://127.0.0.1:5510/ node docs/ui-mockups/real/p49-acceptance.mjs
 *
 * 端到端走**真实 UI**：打开一份含梁 / 柱 / 墙 / 板的文档 → 选中水平梁 →
 * 改 β=30°、偏心局部 x=100 mm → 保存 → 用 `/api/struct/state` 核对
 * `beta ≈ 0.5236`、`offsets.i ≈ [0.1,0,0]` → 再走一次"只改截面"的更新，
 * 核对 β/偏心逐位仍在 → β=90° + 局部 z=−100 mm 证明 β 参与换算 →
 * 墙 / 板选中时两行不出现 → 切英文检查标签与 β/mm/° 不翻译 → 控制台 0 错误。
 *
 * 本机没有系统 Chrome，Chromium 来自 Playwright 缓存（显式 executablePath）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5510/'
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'

const log = []
const scrollPropertiesTop = (page) =>
  page.evaluate(() => {
    const section = document.querySelector('.bio-properties')
    if (!section) return
    let node = section.parentElement
    while (node) {
      if (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1) {
        node.scrollTop = 0
        node.scrollLeft = 0
        return
      }
      node = node.parentElement
    }
  })

const screenshot = async (page, name) => {
  await scrollPropertiesTop(page)
  await page.waitForTimeout(120)
  await page.screenshot({ path: resolve(SHOT, `${name}.png`), fullPage: false })
  log.push(`SHOT ${name}.png`)
}

/* ─────────────────────────── 验收文档 ─────────────────────────── */

function acceptanceDocument() {
  const wallCorners = [
    [0, 0, 0],
    [4, 0, 0],
    [4, 0, 3],
    [0, 0, 3],
  ]
  const slabCorners = [
    [10, 0, 0],
    [14, 0, 0],
    [14, 4, 0],
    [10, 4, 0],
  ]
  return {
    // v5：ADR-0028 起只写 v5（v4 仍可读，由加载入口迁移）。
    formatVersion: 5,
    guid: 'p49-member-beta-offsets',
    name: 'β / 偏心（p49 验收）',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 100,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: '水平框架 B1',
        sectionId: 10,
        materialId: 20,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: '竖向框架 C1',
        sectionId: 10,
        materialId: 20,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'surface',
        name: '面 W1',
        surface: { behavior: 'shell' },
        sectionId: 11,
        materialId: 20,
        points: [wallCorners[0], wallCorners[2]],
        corners: wallCorners,
      },
      {
        id: 4,
        kind: 'surface',
        name: '面 S1',
        surface: { behavior: 'shell' },
        sectionId: 12,
        materialId: 20,
        points: [slabCorners[0], slabCorners[2]],
        corners: slabCorners,
      },
    ],
    sections: [
      { id: 10, name: '梁柱 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } },
      { id: 11, name: '墙 200', shape: 'rect', params: { b: 4, h: 3, thickness: 0.2 } },
      { id: 12, name: '板 150', shape: 'rect', params: { b: 4, h: 4, thickness: 0.15 } },
    ],
    materials: [{ id: 20, name: 'C30', kind: 'concrete', E: 3e10, density: 2500 }],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      type: 'linear',
      // v5 已删除模型级 segmentsPerMember；discretization 仍是必填对象。
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function expect(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`)
  log.push(`OK ${message}`)
}

const near = (actual, expected, tolerance, label) => {
  const pass = Math.abs(actual - expected) <= tolerance
  expect(pass, `${label}：期望 ${expected}，实际 ${actual}`)
}

const state = (page) => page.evaluate(async () => (await fetch('/api/struct/state')).json())

async function waitForState(page, predicate, label, timeout = 8000) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeout) {
    last = await state(page)
    if (predicate(last)) return last
    await page.waitForTimeout(150)
  }
  throw new Error(`等待状态超时：${label}\n${JSON.stringify(last?.document?.members ?? null)}`)
}

const memberOf = (snapshot, id) =>
  (snapshot?.document?.members ?? []).find((member) => member.id === id)

async function selectMember(page, id) {
  let row = page.locator(`[data-item-kind="member"][data-item-id="${id}"]`).first()
  if ((await row.count()) === 0) {
    // 板 / 墙默认收在独立分组里；展开后才能选到。
    const header = page.locator('[data-tree-kind="group-header"][data-group-header="slabs"]').first()
    if ((await header.count()) > 0) {
      await header.click()
      await page.waitForTimeout(300)
    }
    row = page.locator(`[data-item-kind="member"][data-item-id="${id}"]`).first()
  }
  await row.waitFor({ timeout: 8000 })
  await row.click()
  await page.waitForTimeout(250)
}

const propertiesText = (page) => page.locator('.bio-properties').innerText()

const orientationFields = (page) =>
  page.locator('.bio-properties [data-field^="orientation-"]').count()

async function fillOrientation(page, values) {
  for (const [field, value] of Object.entries(values)) {
    await page.locator(`.bio-properties [data-field="orientation-${field}"]`).fill(String(value))
  }
}

async function saveOrientation(page) {
  await page.locator('.bio-properties [data-action="save-member-orientation"]').click()
  await page.waitForTimeout(500)
}

async function switchLocale(page, value) {
  await page.waitForTimeout(1000)
  await page
    .locator('.bio-rail-actions button[title="设置"], .bio-rail-actions button[title="Settings"]')
    .first()
    .click()
  await page.waitForTimeout(300)
  const navItems = page.locator('.bio-settings-nav-item')
  const count = await navItems.count()
  for (let index = 0; index < count; index += 1) {
    await navItems.nth(index).click()
    if ((await page.locator('select[name="locale"]').count()) > 0) break
  }
  await page.waitForSelector('select[name="locale"]', { timeout: 5000 })
  await page.selectOption('select[name="locale"]', value)
  // 等 locale 真正生效：读 select 的值而不是某条文案，P2 改词条也不会把这里打崩。
  await page.waitForFunction(
    (locale) => document.querySelector('select[name="locale"]')?.value === locale,
    value,
    { timeout: 5000 },
  )
  await page.locator('.bio-settings-close').click()
  await page.waitForTimeout(500)
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(`console: ${message.text()}`)
})
page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))

try {
  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
  await page.waitForTimeout(2500)

  /* ⓪ 打开验收文档 */
  const opened = await page.evaluate(async (document) => {
    const response = await fetch('/api/struct/document/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ document }),
    })
    return { status: response.status, body: await response.text() }
  }, acceptanceDocument())
  log.push(`⓪ 打开文档：HTTP ${opened.status} ${opened.body.slice(0, 240)}`)
  expect(opened.status === 200, `打开验收文档成功（HTTP ${opened.status}）`)
  await waitForState(page, (snapshot) => snapshot?.document?.guid === 'p49-member-beta-offsets', '文档已替换')
  // 等插件装配失败的 toast（bio-plugin-cad，与本次改动无关）自动消失，截图才干净。
  await page.waitForTimeout(3500)

  /* ① 选中水平梁：β 0°、偏心 i(0,0,0) j(0,0,0) */
  await selectMember(page, 1)
  let text = await propertiesText(page)
  log.push(`① 面板（初始）：${text.replace(/\s+/g, ' ').slice(0, 500)}`)
  expect(text.includes('β'), '梁的属性面板出现 β 行')
  expect(text.includes('0°'), 'β 初始显示 0°')
  expect((await orientationFields(page)) === 7, 'β 1 个 + 偏心 6 个输入框')
  for (const field of ['i-x', 'i-y', 'i-z', 'j-x', 'j-y', 'j-z']) {
    const value = await page.locator(`.bio-properties [data-field="orientation-${field}"]`).inputValue()
    expect(Number(value) === 0, `偏心 ${field} 初始显示 0（实际 ${value}）`)
  }
  expect(
    /全局：X 0\.000 \/ Y 0\.000 \/ Z 0\.000 m/.test(text),
    '换算后的全局预览初始为 (0.000, 0.000, 0.000) m',
  )
  await screenshot(page, 'p49-01-beam-initial')

  /* ② β=30°、偏心 i 局部 x=100 mm → 保存 → 文档 β≈0.5236、offsets.i≈[0.1,0,0] */
  await fillOrientation(page, {
    beta: 30,
    'i-x': 100,
    'i-y': 0,
    'i-z': 0,
    'j-x': 0,
    'j-y': 0,
    'j-z': 0,
  })
  await screenshot(page, 'p49-02-before-save')
  await saveOrientation(page)
  const afterFirstSave = await waitForState(
    page,
    (snapshot) => {
      const member = memberOf(snapshot, 1)
      return typeof member?.beta === 'number' && Math.abs(member.beta - Math.PI / 6) < 1e-9
    },
    'β 已写入文档',
  )
  const first = memberOf(afterFirstSave, 1)
  log.push(`② 文档：beta=${first.beta} offsets=${JSON.stringify(first.offsets)}`)
  near(first.beta, 0.5236, 1e-4, '文档 beta ≈ 0.5236（30°）')
  near(first.offsets.i[0], 0.1, 1e-12, '文档 offsets.i[0] ≈ 0.1 m（局部 x=100 mm，水平梁沿 +X）')
  near(first.offsets.i[1], 0, 1e-12, 'offsets.i[1] = 0')
  near(first.offsets.i[2], 0, 1e-12, 'offsets.i[2] = 0')
  near(first.offsets.j[0] + first.offsets.j[1] + first.offsets.j[2], 0, 1e-12, 'offsets.j = (0,0,0)')
  await page.waitForTimeout(600)
  text = await propertiesText(page)
  const echoed = await page
    .locator('.bio-properties [data-field="orientation-i-x"]')
    .inputValue()
  expect(Number(echoed) === 100, `回显为局部值 i x=100 mm（实际 ${echoed}）`)
  expect(text.includes('30°'), '文档当前值显示 30°')
  await screenshot(page, 'p49-03-after-save')

  /* ③ 只改截面（模拟界面改截面时漏传 β/offsets 的旧请求形状）→ 数据仍在 */
  const changed = await page.evaluate(async () => {
    const snapshot = await (await fetch('/api/struct/state')).json()
    const member = snapshot.document.members.find((candidate) => candidate.id === 1)
    const response = await fetch('/api/struct/members', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        action: 'update',
        id: 1,
        member: {
          kind: member.kind,
          points: member.points,
          sectionId: 10,
          materialId: member.materialId,
        },
      }),
    })
    return { status: response.status, body: await response.text() }
  })
  log.push(`③ 只改截面：HTTP ${changed.status} ${changed.body.slice(0, 160)}`)
  expect(changed.status === 200, '只改截面的更新成功')
  const afterSection = await state(page)
  const kept = memberOf(afterSection, 1)
  log.push(`③ 文档（改截面后）：beta=${kept.beta} offsets=${JSON.stringify(kept.offsets)}`)
  near(kept.beta, first.beta, 0, '改截面后 beta 逐位仍在')
  expect(JSON.stringify(kept.offsets) === JSON.stringify(first.offsets), '改截面后 offsets 逐位仍在')
  await page.waitForTimeout(600)
  await screenshot(page, 'p49-04-section-changed-kept')

  /* ④ β=90° + 局部 z=−100 mm → 全局换到 +Y（证明 β 参与换算） */
  await fillOrientation(page, { beta: 90, 'i-x': 0, 'i-z': -100 })
  await saveOrientation(page)
  const afterBeta90 = await waitForState(
    page,
    (snapshot) => {
      const member = memberOf(snapshot, 1)
      return Math.abs((member?.beta ?? 0) - Math.PI / 2) < 1e-9
    },
    'β=90° 已写入',
  )
  const rotated = memberOf(afterBeta90, 1)
  log.push(`④ β=90° 文档：beta=${rotated.beta} offsets=${JSON.stringify(rotated.offsets)}`)
  near(rotated.offsets.i[1], 0.1, 1e-12, 'β=90°：局部 z=−100 mm → 全局 +Y 0.1 m')
  near(rotated.offsets.i[0], 0, 1e-12, 'β=90°：全局 X = 0')
  near(rotated.offsets.i[2], 0, 1e-12, 'β=90°：全局 Z = 0')
  await screenshot(page, 'p49-05-beta90-local-z')

  // 恢复成验收口径（β=30°、局部 x=100 mm），后续截图以它为准。
  await fillOrientation(page, { beta: 30, 'i-x': 100, 'i-z': 0 })
  await saveOrientation(page)
  await waitForState(
    page,
    (snapshot) => Math.abs((memberOf(snapshot, 1)?.beta ?? 0) - Math.PI / 6) < 1e-9,
    '恢复 β=30°',
  )

  /* ⑤ 墙 / 板：两行不出现 */
  for (const [id, label] of [
    [3, '墙'],
    [4, '板'],
  ]) {
    await selectMember(page, id)
    await page.waitForTimeout(300)
    const wallText = await propertiesText(page)
    log.push(`⑤ ${label}面板：${wallText.replace(/\s+/g, ' ').slice(0, 300)}`)
    expect(!wallText.includes('β'), `${label}的属性面板不出现 β 行`)
    expect(!wallText.includes('偏心'), `${label}的属性面板不出现偏心行`)
    expect((await orientationFields(page)) === 0, `${label}没有任何 β/偏心输入框`)
    if (id === 3) await screenshot(page, 'p49-06-wall-no-rows')
  }

  /* ⑥ 英文：标签英文，β/mm/° 不翻译 */
  await switchLocale(page, 'en-US')
  await selectMember(page, 1)
  await page.waitForTimeout(400)
  const english = await propertiesText(page)
  log.push(`⑥ 英文面板：${english.replace(/\s+/g, ' ').slice(0, 600)}`)
  expect(/Offset/i.test(english), '英文面板出现 Offset 标签')
  expect(english.includes('β'), '英文下 β 仍保留')
  expect(english.includes('mm'), '英文下 mm 仍保留')
  expect(english.includes('°'), '英文下 ° 仍保留')
  expect(!english.includes('偏心'), '英文下不再出现中文“偏心”')
  expect(english.includes('Global:'), '英文下全局预览为英文')
  await screenshot(page, 'p49-07-english')

  /* ⑦ 控制台 0 错误 */
  writeFileSync(
    resolve(SHOT, 'p49-console-errors.txt'),
    `${JSON.stringify(consoleErrors, null, 2)}\n`,
  )
  expect(consoleErrors.length === 0, `控制台 0 错误（实际 ${consoleErrors.length}）`)
} catch (error) {
  log.push(`FAIL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  writeFileSync(resolve(SHOT, 'p49-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 2)}\n`)
  writeFileSync(resolve(SHOT, 'p49-verify-log.txt'), `${log.join('\n')}\n`)
  await browser.close()
  throw error
}

writeFileSync(resolve(SHOT, 'p49-verify-log.txt'), `${log.join('\n')}\n`)
await browser.close()
console.log(log.join('\n'))
