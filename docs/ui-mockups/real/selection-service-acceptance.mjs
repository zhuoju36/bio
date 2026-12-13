/** 统一选择服务真机验收：2D/3D 选中 → bio.selection.v1 快照 → AI 上下文可读。 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO = resolve(REPO, 'examples/bio-demo-web')
const CHROME_BIN = process.env['SEL_CHROME'] ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'
const DRAFT_MODULE = process.env['DRAFT_MODULE'] ?? resolve(REPO, '../draft-rs/pkg/draft_io.js')
const LOG_PATH = join(HERE, 'selection-service-verify-log.txt')
const SHOT_PATH = join(HERE, 'selection-service.png')
const lines = []
const log = (t) => { lines.push(t); console.log(t) }
const failures = []
const check = (name, ok, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) failures.push(name)
}

function startServer(profile, port) {
  const dataDir = mkdirSync(join(tmpdir(), `sel-${profile}-${Date.now()}`), { recursive: true })
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      DRAFT_MODULE,
      BIO_3DM_MAX_BREPS: '20',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
  return child
}
async function waitServer(base, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { const r = await fetch(`${base}/api/profile`); if (r.ok) return await r.json() } catch {}
    await new Promise((d) => setTimeout(d, 400))
  }
  throw new Error('服务未就绪')
}

const browser = await chromium.launch({ executablePath: CHROME_BIN })
try {
  /* ── 二维：选中图元 → 快照 ─────────────────────────── */
  {
    const port = 5921
    const base = `http://127.0.0.1:${port}`
    const server = startServer('cad-only', port)
    try {
      await waitServer(base)
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(base, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Boolean(window.__draftViewportApi && window.__bioServices), null, { timeout: 90_000 })
      const before = await page.evaluate(() => window.__bioServices.get('bio.selection.v1')?.get?.() ?? null)
      check('2D 服务已发布', before !== null, JSON.stringify(before)?.slice(0, 80))
      check('2D 初始为空选择', before?.count === 0 && before?.summary === '未选中任何对象')
      await page.evaluate(() => {
        const api = window.__draftViewportApi
        const first = api.editor.entities[0]
        api.editor.select(first.id)
      })
      await page.waitForTimeout(300)
      const after = await page.evaluate(() => window.__bioServices.get('bio.selection.v1')?.get?.() ?? null)
      log(`2D 快照：${JSON.stringify(after)?.slice(0, 200)}`)
      check('2D 选中后快照 count=1', after?.count === 1)
      check('2D 快照含可读 label', typeof after?.items?.[0]?.label === 'string' && after.items[0].label.length > 0, after?.items?.[0]?.label)
      check('2D revision 递增', (after?.revision ?? 0) > (before?.revision ?? 0), `${before?.revision} → ${after?.revision}`)
      check('2D 无 pageerror', errors.length === 0, errors.slice(0, 2).join(' | '))
      await page.close()
    } finally { server.kill('SIGKILL'); await new Promise((d) => server.once('exit', d)) }
  }

  /* ── 三维：选中几何对象 → 快照 ─────────────────────── */
  {
    const port = 5922
    const base = `http://127.0.0.1:${port}`
    const server = startServer('arch-scheme', port)
    try {
      await waitServer(base)
      await fetch(`${base}/api/geo/objects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'polyline', vertices: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0]], closed: false }),
      })
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(base, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Boolean(window.__cad3dGeo && window.__bioServices), null, { timeout: 90_000 })
      await page.waitForTimeout(1500)
      const before = await page.evaluate(() => window.__bioServices.get('bio.selection.v1')?.get?.() ?? null)
      check('3D 服务已发布', before !== null, JSON.stringify(before)?.slice(0, 80))
      const selected = await page.evaluate(() => {
        const geo = window.__cad3dGeo
        const state = typeof geo?.state === 'function' ? geo.state() : geo?.state
        const id = (state?.document?.objects ?? [])[0]?.id ?? null
        if (id !== null && typeof geo?.select === 'function') geo.select(id)
        return id
      })
      await page.waitForTimeout(400)
      const after = await page.evaluate(() => window.__bioServices.get('bio.selection.v1')?.get?.() ?? null)
      log(`3D 快照：${JSON.stringify(after)?.slice(0, 220)}`)
      check('3D 选中对象后 count≥1', (after?.count ?? 0) >= 1, `id=${selected}`)
      check('3D domain=3d 且 ids 含对象 id', after?.domain === '3d' && after?.ids?.includes(selected))
      check('3D 无 pageerror', errors.length === 0, errors.slice(0, 2).join(' | '))
      await page.screenshot({ path: SHOT_PATH })
      await page.close()
    } finally { server.kill('SIGKILL'); await new Promise((d) => server.once('exit', d)) }
  }

  /* ── 结构：视口选择广播 → 快照 ─────────────────────── */
  {
    const port = 5924
    const base = `http://127.0.0.1:${port}`
    const server = startServer('struct', port)
    try {
      await waitServer(base)
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(base, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Boolean(window.__bioServices), null, { timeout: 90_000 })
      await page.waitForTimeout(4000) // 等示例文档打开
      const before = await page.evaluate(() => window.__bioServices.get('bio.selection.v1')?.get?.() ?? null)
      check('结构服务已发布', before !== null, JSON.stringify(before)?.slice(0, 80))
      const fired = await page.evaluate(() => {
        try {
          window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: { members: [1], nodes: [] } }))
          return true
        } catch {
          return false
        }
      })
      await page.waitForTimeout(500)
      const after = await page.evaluate(() => window.__bioServices.get('bio.selection.v1')?.get?.() ?? null)
      log(`结构快照：${JSON.stringify(after)?.slice(0, 200)}`)
      check('结构选择事件已派发', fired === true)
      check('结构选中构件后 count=1 且 id 带 member: 前缀',
        after?.count === 1 && after?.ids?.[0] === 'member:1', JSON.stringify(after?.ids))
      check('结构 summary 含"1 个构件"', String(after?.summary ?? '').includes('1 个构件'), after?.summary)
      check('结构无 pageerror', errors.length === 0, errors.slice(0, 2).join(' | '))
      await page.close()
    } finally { server.kill('SIGKILL'); await new Promise((d) => server.once('exit', d)) }
  }
} catch (error) {
  failures.push('exception')
  log(`FAIL exception  ${error instanceof Error ? error.message : String(error)}`)
} finally {
  await browser.close()
  log(failures.length === 0 ? 'ALL_OK' : `FAILURES=${failures.join(',')}`)
  writeFileSync(LOG_PATH, `${lines.join('\n')}\n`, 'utf8')
  process.exit(failures.length === 0 ? 0 : 1)
}
