/**
 * P358 批量删除基准：**旧路径（逐根 GET 引用 + 逐根 POST 删除 + 逐根重建）**
 * 对比 **新路径（一次批量引用清单 + 一次 batch-remove）**，100 / 1000 构件。
 *
 * 两种路径打的是**同一个服务**、同一份 N 构件文档；旧路径就是 P358 之前
 * 客户端 `deleteMembersByIds` 的网络行为（每个请求都带 `cascade:true`），
 * 新路径是现在的 `POST /api/struct/members/batch-remove`。
 *
 * 计数口径：
 *  - `timeMs`：从第一个请求到"构件数真的归零 + 事件处理完"的墙钟时间；
 *  - `stateRequests`：视口 `/api/state` 请求数（每次成功刷新 = 一次重建输入）；
 *  - `modelRebuilds`：视口 `rebuildModel` 的真实调用次数（`controlsDiagnostics`）；
 *  - `removeRequests`：删除 POST 数（旧 = N，新 = 1）。
 *
 * 产出 `p358-bench.json` + `p358-bench.txt`（同目录）。
 *
 * 用法（仓库根，先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p358-benchmark.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const PORT = Number(process.env.BIO_P358_BENCH_PORT ?? 5359)
const BASE = `http://127.0.0.1:${PORT}/`
const DATA_DIR = '/tmp/p358-bench-data'
const WORKSPACE_DIR = '/tmp/p358-bench-workspace'
const JSON_PATH = resolve(HERE, 'p358-bench.json')
const TXT_PATH = resolve(HERE, 'p358-bench.txt')
const COUNTS = [100, 1000]

const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const note = (line) => console.log(line)

/** 与验收脚本同一份 N 构件文档（每根独立竖向框架，1 m 间距）。 */
function syntheticDocument(n) {
  const joints = []
  const members = []
  for (let index = 0; index < n; index += 1) {
    const x = index
    const i = index * 2 + 1
    const j = index * 2 + 2
    joints.push({ id: i, coords: [x, 0, 0] }, { id: j, coords: [x, 0, 3.6] })
    members.push({
      id: index + 1,
      kind: 'frame',
      sectionId: 1,
      materialId: 1,
      joints: [i, j],
    })
  }
  return {
    formatVersion: 7,
    guid: `P358BENCH${String(n).padStart(4, '0')}AAAAAAAA`,
    name: `P358 批量删除 ${n}`,
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: n + 1,
    nextJointId: n * 2 + 1,
    joints,
    members,
    frameSections: [{ id: 1, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10 }],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function seedWorkspace(name, n) {
  const dir = resolve(WORKSPACE_DIR, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(resolve(dir, 'project.json'), `${JSON.stringify(syntheticDocument(n), null, 2)}\n`)
}

let child = null
let browser = null
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}

async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    try {
      const response = await fetch(BASE)
      if (response.ok) return
    } catch {
      // 还没监听。
    }
    await wait(200)
  }
  throw new Error(`服务启动超时：\n${serverLines.slice(-20).join('\n')}`)
}

async function stopServer() {
  const proc = child
  child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
      return
    }
    setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 已退出。
      }
      finish()
    }, 5000)
  })
}

async function selectWorkspace(page, label) {
  await page.locator('[data-panel="bio-plugin-files.workspace"]').first().click()
  await page.waitForSelector('select.bio-workspace-select', { timeout: 60_000 })
  const opened = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      decodeURIComponent(response.url()).includes(label) &&
      response.status() === 200,
    { timeout: 120_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label })
  const workspaceId = await page.locator('select.bio-workspace-select').inputValue()
  await opened.catch(() => {})
  await wait(2500)
  await page.locator('[data-panel="struct-workbench.properties"]').first().click()
  await wait(600)
  return workspaceId
}

const rows = []

/**
 * 每个用例重开一次页面：前一个用例（尤其旧路径 1000 根）的 SSE 事件可能
 * 还在排队，会让下一个用例的 `/api/state` / 重建计数偏高。重载页面是最直接
 * 的"清空在途事件"的办法，保证 before / after 的计数各自干净。
 */
async function reloadPage(page) {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120_000 })
  await wait(1500)
}

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  for (const n of COUNTS) {
    seedWorkspace(`P358 基准旧 ${n}`, n)
    seedWorkspace(`P358 基准新 ${n}`, n)
  }

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`演示服务已启动：${BASE}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  const requests = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('request', (request) => requests.push({ url: request.url(), method: request.method() }))

  await page.goto(`${BASE}?workspace=portal-frame`, {
    waitUntil: 'domcontentloaded',
    timeout: 120_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120_000 })
  await wait(1500)

  const diagnostics = () =>
    page.evaluate(async () => {
      const mod = await import('/plugins/bio-plugin-struct/viewport.js')
      return mod.viewportCommands.controlsDiagnostics()
    })

  const readMembers = async (workspaceId) =>
    await page.evaluate(async (id) => {
      const response = await fetch(`/api/state?workspace=${encodeURIComponent(id)}`)
      const payload = await response.json()
      return {
        members: Array.isArray(payload.members) ? payload.members.length : -1,
        documentMembers: Array.isArray(payload.projectDocument?.members)
          ? payload.projectDocument.members.length
          : -1,
      }
    }, workspaceId)

  for (const n of COUNTS) {
    // ── 新路径：一次 batch-remove（先测，页面干净）──────────────────
    {
      await reloadPage(page)
      const label = `P358 基准新 ${n}`
      const workspaceId = await selectWorkspace(page, label)
      const before = await readMembers(workspaceId)
      if (before.members !== n) throw new Error(`新路径夹具 ${n} 打开后构件数 ${before.members}`)
      const ids = Array.from({ length: n }, (_, index) => index + 1)
      const requestMark = requests.length
      const rebuildBefore = (await diagnostics()).modelRebuilds
      const startedAt = Date.now()
      const response = await page.evaluate(async (batchIds) => {
        const result = await fetch('/api/struct/members/batch-remove', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ids: batchIds, cascade: true }),
        })
        return { status: result.status, body: await result.json() }
      }, ids)
      await wait(1800)
      const elapsedMs = Date.now() - startedAt
      const final = await diagnostics()
      const windowRequests = requests.slice(requestMark)
      const after = await readMembers(workspaceId)
      const rebuildAfter = final.modelRebuilds
      // undo 后直接重载页面，下面的旧路径用例不继承事件队列。
      const undo = await page.evaluate(async () => {
        const result = await fetch('/api/struct/undo', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        return result.status
      })
      await wait(1500)
      const restored = await readMembers(workspaceId)
      rows.push({
        path: 'new',
        count: n,
        timeMs: elapsedMs,
        removeRequests: windowRequests.filter(
          (request) =>
            request.url.endsWith('/api/struct/members/batch-remove') &&
            request.method === 'POST',
        ).length,
        referenceRequests: windowRequests.filter((request) =>
          request.url.includes('/api/struct/member-references?ids='),
        ).length,
        stateRequests: windowRequests.filter((request) => request.url.includes('/api/state?')).length,
        modelRebuilds: rebuildAfter - rebuildBefore,
        status: response.status,
        remainingMembers: after.members,
        undoStatus: undo,
        restoredMembers: restored.members,
      })
      note(
        `新路径 ${n}：${elapsedMs} ms，batch POST 1，/api/state ${
          rows.at(-1).stateRequests
        }，重建 ${rows.at(-1).modelRebuilds}，剩余 ${after.members}，undo=${undo}，恢复 ${restored.members}`,
      )
    }

    // ── 旧路径：逐根读引用 + 逐根删除 ─────────────────────────────
    {
      await reloadPage(page)
      const label = `P358 基准旧 ${n}`
      const workspaceId = await selectWorkspace(page, label)
      const before = await readMembers(workspaceId)
      if (before.members !== n) throw new Error(`旧路径夹具 ${n} 打开后构件数 ${before.members}`)
      const requestMark = requests.length
      const rebuildBefore = (await diagnostics()).modelRebuilds
      const startedAt = Date.now()
      await page.evaluate(async (count) => {
        for (let id = 1; id <= count; id += 1) {
          await fetch(`/api/struct/member-references?id=${id}`, {
            headers: { accept: 'application/json' },
          })
          await fetch('/api/struct/members', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'remove', id, cascade: true }),
          })
        }
        const { store } = await import('/plugins/bio-plugin-struct/store.js')
        await store.refreshGeometry()
      }, n)
      // 等 SSE 尾巴：逐根事件在 1000 根时会排队到达。
      await wait(Math.max(2000, n * 8))
      const elapsedMs = Date.now() - startedAt
      const after = await readMembers(workspaceId)
      const rebuildAfter = (await diagnostics()).modelRebuilds
      const windowRequests = requests.slice(requestMark)
      rows.push({
        path: 'old',
        count: n,
        timeMs: elapsedMs,
        removeRequests: windowRequests.filter(
          (request) => request.url.endsWith('/api/struct/members') && request.method === 'POST',
        ).length,
        referenceRequests: windowRequests.filter((request) =>
          request.url.includes('/api/struct/member-references?id='),
        ).length,
        stateRequests: windowRequests.filter((request) => request.url.includes('/api/state?')).length,
        modelRebuilds: rebuildAfter - rebuildBefore,
        remainingMembers: after.members,
      })
      note(
        `旧路径 ${n}：${elapsedMs} ms，remove POST ${
          rows.at(-1).removeRequests
        }，/api/state ${rows.at(-1).stateRequests}，重建 ${rows.at(-1).modelRebuilds}，剩余 ${after.members}`,
      )
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    port: PORT,
    rows,
    errors,
  }
  writeFileSync(JSON_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  writeFileSync(
    TXT_PATH,
    [
      '# P358 批量删除基准（同一服务，真实 Chromium）',
      '',
      '| 路径 | N | 耗时 ms | remove POST | 引用 GET | /api/state | 模型重建 | 剩余 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|',
      ...rows.map(
        (row) =>
          `| ${row.path} | ${row.count} | ${row.timeMs} | ${row.removeRequests} | ${row.referenceRequests} | ${row.stateRequests} | ${row.modelRebuilds} | ${row.remainingMembers} |`,
      ),
      '',
      `控制台错误：${errors.length}`,
      '',
    ].join('\n'),
    'utf8',
  )
  note(`基准写入 ${JSON_PATH} / ${TXT_PATH}`)
  if (errors.length > 0) process.exitCode = 1
} catch (error) {
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  browser = null
  await stopServer().catch(() => {})
  try {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  } catch {
    // 清理失败不改变结论。
  }
}
