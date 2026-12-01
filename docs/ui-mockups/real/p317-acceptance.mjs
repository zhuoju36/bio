/**
 * P317 真机验收：draft-rs schema 补足后的二维 CAD（块 / 布局视口 / 外部参照 /
 * 编组 / DIMENSION 不再只是会话级）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p317-acceptance.mjs
 *
 * 自起演示服务（端口 5417、隔离 /tmp/p317-acc-*、BIO_PROFILE=cad-only），
 * 逐项断言（≥40）：
 *  ① 块：创建块定义（BLOCK）→ 用 INSERT 替换选中 → 插入第二个实例 → 炸开；
 *  ② 布局/视口：新建/重命名布局，视口增改删、改比例，模型↔布局切换；
 *  ③ 布局导出：`导出布局` 按钮可用，真实写 DXF（含 LAYOUT/VIEWPORT）；
 *  ④ 外部参照：附着/卸载/重载/绑定；参照表随保存写入 DXF，重开仍存在；
 *  ⑤ 编组：创建后保存→重开→编组仍在且可按名选择；
 *  ⑥ 标注：线性标注落成真实 DXF DIMENSION，保存→重开不丢；
 *  ⑦ DXF 字节里真的出现 BLOCK / INSERT / LAYOUT / VIEWPORT / GROUP /
 *     ACAD_GROUP / DIMENSION；不支持的图元写出仍显式报错；
 *  ⑧ 无 CAD 内核的 profile 下 `/api/draft/*` 明确 503（不是静默降级）。
 *
 * 截图写到本目录（`*.png` 已在 .gitignore 中，不入库）；日志 p317-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P317_PORT ?? 5417)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p317-acc-data'
const WORKSPACE_DIR = '/tmp/p317-acc-workspace'
const DRAFTS_DIR = `${DATA_DIR}/drafts`
const LOG_PATH = resolve(HERE, 'p317-verify-log.txt')

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
const waitUntil = async (predicate, label, timeout = 30000, interval = 120) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await wait(interval)
  }
  throw new Error(`等待超时：${label}`)
}

/* ────────────────────────── 演示服务 ────────────────────────── */

function startServer(env = {}) {
  const serverLines = []
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'cad-only',
      DRAFT_MODULE,
      DRAFT_GEOM_MODULE,
      FEMRS_MODULE,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })
  return { proc, serverLines }
}

async function waitServer(server) {
  await waitUntil(
    async () => {
      try {
        const response = await fetch(`${BASE}api/profile`)
        return response.ok === true
      } catch {
        return false
      }
    },
    '演示服务就绪',
    180000,
    250,
  )
  if (!server.serverLines.some((line) => line.includes('BiO 最小 UI 已启动'))) {
    note(`服务日志：${server.serverLines.slice(-10).join(' | ')}`)
  }
}

function stopServer(server) {
  const proc = server?.proc ?? null
  if (proc === null || proc.exitCode !== null) return Promise.resolve()
  return new Promise((resolvePromise) => {
    proc.once('exit', () => resolvePromise())
    proc.kill('SIGTERM')
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 5000).unref()
  })
}

/* ────────────────────────── 页面操作 ────────────────────────── */

const clickTab = async (page, title) => {
  const tab = page.locator('.bio-shell-ribbon-tab', { hasText: title }).first()
  await tab.click()
  await wait(180)
}

const ribbonSnapshot = (page) =>
  page.evaluate(() => ({
    tabs: [...document.querySelectorAll('.bio-shell-ribbon-tab')].map((tab) => tab.textContent?.trim() ?? ''),
    groups: [...document.querySelectorAll('.bio-shell-ribbon-panel:not([hidden]) .bio-shell-ribbon-group')].map(
      (group) => ({
        label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? '',
        buttons: [...group.querySelectorAll('.bio-shell-ribbon-button')].map((button) => ({
          id: button.dataset.command ?? '',
          title: button.querySelector('.bio-shell-ribbon-title')?.textContent?.trim() ?? '',
          disabled: button.getAttribute('aria-disabled') === 'true',
          tooltip: button.getAttribute('title') ?? '',
        })),
      }),
    ),
  }))

const stateOf = (page) =>
  page.evaluate(() => {
    const api = window.__draftViewportApi
    return api === null || api === undefined ? null : api.commandState()
  })

const callApi = (page, expression) =>
  page.evaluate((source) => {
    // 允许表达式里出现 await（异步 api 如 attachXref/openFile/saveFileAs）。
    // eslint-disable-next-line no-new-func
    return new Function('api', `return (async () => (${source}))()`)(window.__draftViewportApi)
  }, expression)

async function main() {
  const server = startServer()
  let browser = null
  let structServer = null
  try {
    await waitServer(server)
    browser = await chromium.launch({ executablePath: CHROME, headless: true })
    const context = await browser.newContext({ viewport: { width: 1680, height: 1000 } })
    const page = await context.newPage()
    const pageErrors = []
    const consoleErrors = []
    const failedResponses = []
    const nativeDialogs = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('response', (response) => {
      if (response.status() >= 400) {
        failedResponses.push({ status: response.status(), url: response.url() })
      }
    })
    page.on('dialog', async (dialog) => {
      nativeDialogs.push(dialog.type())
      await dialog.dismiss()
    })

    await page.goto(BASE, { waitUntil: 'domcontentloaded' })
    await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '功能区装配')
    await waitUntil(async () => (await stateOf(page))?.drawingLoaded === true, '图纸装载', 30000)
    await wait(600)

    /* ── 0. 基础 ───────────────────────────────────────── */
    const profile = await (await fetch(`${BASE}api/profile`)).json()
    expect(profile?.profile?.id === 'cad-only', '服务端 profile = cad-only', String(profile?.profile?.id))
    const initial = await stateOf(page)
    expect(
      initial?.ready === true && initial?.entityCount > 0,
      '图纸视口就绪且有图元',
      String(initial?.entityCount),
    )

    /* ── 1. Ribbon：块按钮不再置灰（无选中时给可操作原因） ── */
    await clickTab(page, '开始')
    const home = await ribbonSnapshot(page)
    const blockGroup = home.groups.find((group) => group.label === '块')
    expect(blockGroup !== undefined && blockGroup.buttons.length === 2, '块分组有创建/插入两个按钮', JSON.stringify(blockGroup?.buttons.map((b) => b.title)))
    expect(
      blockGroup?.buttons.every((button) => button.disabled === true),
      '无选中、无块定义时块按钮禁用（原因可操作）',
      JSON.stringify(blockGroup?.buttons.map((b) => b.tooltip)),
    )
    expect(
      blockGroup?.buttons.every((button) => !/BLOCK\/INSERT/.test(button.tooltip)),
      '块按钮不再出现"后端没有 BLOCK/INSERT"的禁用原因',
      blockGroup?.buttons.map((b) => b.tooltip).join(' | '),
    )

    /* ── 2. 块：定义 → 插入 → 炸开 ─────────────────────── */
    const blockResult = await page.evaluate(() => {
      const api = window.__draftViewportApi
      const ids = api.editor.entities.slice(0, 2).map((entity) => entity.id)
      api.editor.setSelection(ids)
      api.refresh()
      const created = api.createBlock('P317BLK')
      return {
        created,
        blocks: api.blocks(),
        insertCount: api.editor.entities.filter((entity) => entity.kind === 'insert').length,
        blockEntityCount: api.blocks()[0]?.entityCount ?? 0,
      }
    })
    expect(blockResult.created.ok === true, '创建块定义成功', blockResult.created.message)
    expect(blockResult.blocks.length === 1, '块定义进入 blocks 清单', JSON.stringify(blockResult.blocks))
    expect(blockResult.blockEntityCount >= 2, '块定义内部保留选中图元', String(blockResult.blockEntityCount))
    expect(blockResult.insertCount === 1, '选中集被一个真实 INSERT 替换', String(blockResult.insertCount))

    const insertResult = await callApi(page, "api.insertBlock('P317BLK', 1500, 1500)")
    expect(insertResult.ok === true, '在 (1500,1500) 插入第二个块实例', insertResult.message)
    const insertsBeforeExplode = await callApi(
      page,
      "api.editor.entities.filter((entity) => entity.kind === 'insert').length",
    )
    expect(insertsBeforeExplode === 2, '现在有 2 个 INSERT', String(insertsBeforeExplode))

    // 炸开其中一个 INSERT：块定义里的图元按插入变换展开
    const explode = await page.evaluate(() => {
      const api = window.__draftViewportApi
      const insert = api.editor.entities.find((entity) => entity.kind === 'insert')
      api.editor.setSelection([insert.id])
      api.refresh()
      const before = api.editor.entities.length
      const result = api.explodeBlockSelection()
      return { result, before, after: api.editor.entities.length, inserts: api.editor.entities.filter((e) => e.kind === 'insert').length }
    })
    expect(explode.result.ok === true, '炸开块插入成功', explode.result.message)
    expect(explode.after > explode.before, '炸开产生普通图元', `${explode.before} → ${explode.after}`)
    expect(explode.inserts === 1, '炸开后只保留另一个 INSERT', String(explode.inserts))
    expect((await callApi(page, 'api.blocks().length')) === 1, '炸开不移除块定义')

    // 块按钮在有选中/有块定义时可用了
    await callApi(page, 'api.selectAll()')
    await wait(150)
    const blockGroupEnabled = (await ribbonSnapshot(page)).groups.find((group) => group.label === '块')
    expect(
      blockGroupEnabled?.buttons.find((button) => button.id === 'cad.cmd.blockCreate')?.disabled === false,
      '有选中时「创建块」按钮可用',
      JSON.stringify(blockGroupEnabled?.buttons.map((b) => `${b.title}:${b.disabled}`)),
    )
    expect(
      blockGroupEnabled?.buttons.find((button) => button.id === 'cad.cmd.blockInsert')?.disabled === false,
      '有块定义时「插入块」按钮可用',
      JSON.stringify(blockGroupEnabled?.buttons.map((b) => `${b.title}:${b.disabled}`)),
    )

    /* ── 3. 标注：线性 = 真实 DIMENSION ─────────────────── */
    await callApi(page, 'api.setSpace("model")')
    const beforeDim = await callApi(page, 'api.editor.entities.length')
    await page.evaluate(() => {
      const api = window.__draftViewportApi
      api.setTool('dimLinear')
      api.clickWorld([
        [0, 0],
        [1000, 0],
        [500, 300],
      ])
    })
    await wait(200)
    const dimension = await page.evaluate(() => {
      const api = window.__draftViewportApi
      const entity = api.editor.entities.find((item) => item.kind === 'dimension')
      return {
        count: api.editor.entities.length,
        entity: entity ?? null,
      }
    })
    expect(dimension.count === beforeDim + 1, '线性标注只落一个图元（不是散线组合）', String(dimension.count))
    expect(dimension.entity?.dimType === 'linear', '标注是 dimType=linear 的真实 DIMENSION', String(dimension.entity?.dimType))
    expect(dimension.entity?.text === '1000', 'DIMENSION 文字 = 测量值 1000', String(dimension.entity?.text))
    expect(
      Array.isArray(dimension.entity?.points3d) && dimension.entity.points3d.length === 9,
      'DIMENSION 带三个定义点（9 分量）',
      JSON.stringify(dimension.entity?.points3d),
    )

    /* ── 4. 编组：创建（保存后再验证持久化） ─────────────── */
    const groupResult = await page.evaluate(() => {
      const api = window.__draftViewportApi
      const ids = api.editor.entities
        .filter((entity) => entity.kind === 'line')
        .slice(0, 2)
        .map((entity) => entity.id)
      api.editor.setSelection(ids)
      api.refresh()
      return { ids, result: api.createGroup('P317GRP') }
    })
    expect(groupResult.result.ok === true, '创建编组成功', groupResult.result.message)
    expect((await callApi(page, 'api.groups().length')) >= 1, '编组进入清单')

    /* ── 5. 布局 / 视口 ───────────────────────────────── */
    const layoutCreate = await callApi(page, "api.createLayout('P317布局')")
    expect(layoutCreate.ok === true, '新建布局并切换过去', layoutCreate.message)
    const layoutState1 = await callApi(page, 'api.layoutState()')
    expect(layoutState1.space !== 'model', '当前空间是布局', layoutState1.spaceName)
    const layoutId = layoutState1.layout?.id
    expect(typeof layoutId === 'string', '布局有稳定 id', String(layoutId))
    expect(layoutState1.layout?.viewports.length === 1, '新布局自带一个视口', String(layoutState1.layout?.viewports.length))

    const viewportAdd = await callApi(page, 'api.createViewport()')
    expect(viewportAdd.ok === true, '新建第二个视口', viewportAdd.message)
    const afterViewportAdd = await callApi(page, 'api.layoutState()')
    expect(afterViewportAdd.layout?.viewports.length === 2, '布局里有 2 个视口', String(afterViewportAdd.layout?.viewports.length))

    const viewportUpdate = await callApi(page, "api.updateViewport(null, { scaleText: '1:50' })")
    expect(viewportUpdate.ok === true, '改视口比例为 1:50', viewportUpdate.message)
    const scaled = await callApi(page, 'api.layoutState()')
    expect(
      Math.abs((scaled.layout?.viewports.at(-1)?.scale ?? 0) - 0.02) < 1e-9,
      '视口比例 1:50 生效（scale=0.02）',
      String(scaled.layout?.viewports.at(-1)?.scale),
    )

    const viewportDelete = await callApi(page, 'api.deleteViewport()')
    expect(viewportDelete.ok === true, '删除选中的视口', viewportDelete.message)
    const afterViewportDelete = await callApi(page, 'api.layoutState()')
    expect(afterViewportDelete.layout?.viewports.length === 1, '删除后剩 1 个视口', String(afterViewportDelete.layout?.viewports.length))
    // 把剩下的视口设成 1:50（保存/重开都要保持这个比例）
    const remainingViewport = afterViewportDelete.layout.viewports[0]
    const selectRemaining = await callApi(page, `api.selectViewport(${remainingViewport.id})`)
    expect(selectRemaining.ok === true, '选中剩余视口', selectRemaining.message)
    const scaleRemaining = await callApi(page, "api.updateViewport(null, { scaleText: '1:50' })")
    expect(scaleRemaining.ok === true, '剩余视口比例设为 1:50', scaleRemaining.message)

    const rename = await callApi(page, `api.renameLayout('${layoutId}', 'P317图纸')`)
    expect(rename.ok === true, '重命名布局', rename.message)
    expect((await callApi(page, 'api.layoutState()')).layout?.name === 'P317图纸', '布局名已更新')

    const spaceModel = await callApi(page, 'api.setSpace("model")')
    expect(spaceModel.ok === true, '模型 / 布局切换（回模型空间）', spaceModel.message)
    expect((await stateOf(page))?.space === 'model', 'commandState 空间同步为 model')
    await callApi(page, `api.setSpace('${layoutId}')`)

    /* ── 6. 布局导出（真实 DXF，含 LAYOUT/VIEWPORT） ─────── */
    await clickTab(page, '布局')
    const layoutRibbon = await ribbonSnapshot(page)
    const exportButton = layoutRibbon.groups
      .flatMap((group) => group.buttons)
      .find((button) => button.id === 'cad.cmd.layoutExport')
    expect(exportButton?.disabled === false, '布局空间里「导出布局」按钮可用', JSON.stringify(exportButton))
    const exported = await callApi(page, 'api.exportLayout()')
    expect(exported.ok === true, '导出布局返回真实 DXF 字节数', exported.message)
    expect(/P317图纸/.test(exported.message), '导出结果点名当前布局', exported.message)

    /* ── 7. 保存一份参照目标 + 主图 ──────────────────────── */
    const savedXref = await callApi(page, "api.saveFileAs('p317-xref.dxf')")
    expect(savedXref.ok === true, '另存为参照目标 p317-xref.dxf', savedXref.message)
    const xrefPath = `${DRAFTS_DIR}/p317-xref.dxf`
    expect(existsSync(xrefPath), '参照目标真实落盘', xrefPath)

    /* ── 8. 外部参照：附着 / 卸载 / 保存 / 重开 / 重载 / 绑定 ── */
    await callApi(page, 'api.setSpace("model")')
    const attach = await callApi(page, "await api.attachXref('p317-xref.dxf')")
    expect(attach.ok === true, '附着外部参照成功', attach.message)
    const xrefsAfterAttach = await callApi(page, 'api.xrefs()')
    expect(xrefsAfterAttach.length === 1, '外部参照进入参照表', JSON.stringify(xrefsAfterAttach))
    expect(xrefsAfterAttach[0]?.entityCount > 0, '参照读到真实图元', String(xrefsAfterAttach[0]?.entityCount))

    const unload = await callApi(page, "api.setXrefVisible('p317-xref.dxf', false)")
    expect(unload.ok === true, '卸载外部参照（只隐藏）', unload.message)
    expect((await callApi(page, 'api.xrefs()'))[0]?.visible === false, '参照记录 visible=false')

    const savedMain = await callApi(page, "api.saveFileAs('p317-main.dxf')")
    expect(savedMain.ok === true, '另存为主图 p317-main.dxf', savedMain.message)
    const mainPath = `${DRAFTS_DIR}/p317-main.dxf`
    expect(existsSync(mainPath), '主图真实落盘', mainPath)

    // 打开主图：块 / 布局 / 视口 / 编组 / 参照 / 标注都应复原
    const reopened = await callApi(page, "await api.openFile('p317-main.dxf')")
    expect(reopened.ok === true, '重新打开主图成功', reopened.message)
    await wait(500)
    const restored = await page.evaluate(() => {
      const api = window.__draftViewportApi
      return {
        blocks: api.blocks(),
        layouts: api.layoutState().layouts,
        groups: api.groups(),
        xrefs: api.xrefs(),
        dimensions: api.editor.entities.filter((entity) => entity.kind === 'dimension').length,
        inserts: api.editor.entities.filter((entity) => entity.kind === 'insert').length,
      }
    })
    expect(restored.blocks.length === 1, '重开后块定义仍在', JSON.stringify(restored.blocks))
    expect(restored.inserts === 1, '重开后 INSERT 仍在', String(restored.inserts))
    const restoredLayout = restored.layouts.find((layout) => layout.name === 'P317图纸')
    expect(restoredLayout !== undefined, '重开后布局仍在', JSON.stringify(restored.layouts.map((l) => l.name)))
    expect(restoredLayout?.viewports.length === 1, '重开后视口仍在', String(restoredLayout?.viewports.length))
    expect(
      Math.abs((restoredLayout?.viewports[0]?.scale ?? 0) - 0.02) < 1e-6,
      '重开后视口比例仍是 1:50',
      String(restoredLayout?.viewports[0]?.scale),
    )
    expect(restored.groups.length >= 1, '重开后编组仍在', JSON.stringify(restored.groups))
    expect(restored.dimensions === 1, '重开后 DIMENSION 仍在', String(restored.dimensions))
    expect(restored.xrefs.length === 1, '重开后外部参照仍在', JSON.stringify(restored.xrefs))
    // DXF 的 BLOCK_RECORD 没有 "xref unloaded" 位（那是 DWG 的 is_loaded）；
    // 卸载因此是会话级，重开后参照自动加载——如实断言，不假装持久化。
    expect(restored.xrefs[0]?.visible === true, '重开后参照自动加载（DXF 不携带卸载位）', String(restored.xrefs[0]?.visible))

    const selectGroup = await callApi(page, "api.selectGroup('P317GRP')")
    expect(selectGroup.ok === true, '重开后按名选择编组', selectGroup.message)
    expect((await stateOf(page))?.selected === 2, '编组成员 2 个', String((await stateOf(page))?.selected))

    /* ── 9. DXF 字节：新 schema 真的写出去了（在绑定前保存） ── */
    const savedWithXref = await callApi(page, "api.saveFileAs('p317-main.dxf')")
    expect(savedWithXref.ok === true, '带参照再保存一次主图', savedWithXref.message)
    const dxfText = readFileSync(mainPath, 'latin1')
    expect(/BLOCK/.test(dxfText), 'DXF 里有 BLOCK', 'BLOCK')
    expect(/INSERT/.test(dxfText), 'DXF 里有 INSERT', 'INSERT')
    expect(/LAYOUT/.test(dxfText), 'DXF 里有 LAYOUT', 'LAYOUT')
    expect(/VIEWPORT/.test(dxfText), 'DXF 里有 VIEWPORT', 'VIEWPORT')
    expect(/ACAD_GROUP/.test(dxfText), 'DXF 里有 ACAD_GROUP 字典', 'ACAD_GROUP')
    expect(/\r?\nGROUP\r?\n/.test(dxfText), 'DXF 里有 GROUP 对象', 'GROUP')
    expect(/\r?\nDIMENSION\r?\n/.test(dxfText), 'DXF 里有 DIMENSION', 'DIMENSION')
    expect(/p317-xref/.test(dxfText), 'DXF 里有外部参照块名/路径', 'p317-xref')

    const reload = await callApi(page, "await api.reloadXref('p317-xref.dxf')")
    expect(reload.ok === true, '重载外部参照成功', reload.message)
    const bind = await callApi(page, "api.bindXref('p317-xref.dxf')")
    expect(bind.ok === true, '绑定外部参照成功', bind.message)
    expect((await callApi(page, 'api.xrefs()')).length === 0, '绑定后参照记录移除')

    /* ── 10. 不支持的图元写出必须显式报错（不静默） ─────── */
    const unsupported = await page.evaluate(async () => {
      const response = await fetch('/api/draft/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          layers: ['0'],
          entities: [{ kind: 'spline', layer: '0', points: [] }],
        }),
      })
      const payload = await response.json().catch(() => ({}))
      return { status: response.status, error: payload.error ?? '' }
    })
    expect(unsupported.status === 422, '不支持的图元写出返回 422（不是假装成功）', String(unsupported.status))
    expect(/spline/i.test(unsupported.error) && /不支持/.test(unsupported.error), '错误点名不支持的 kind', unsupported.error.slice(0, 120))

    /* ── 11. 无 CAD 的 profile：/api/draft/* 明确 503 ───── */
    structServer = startServer({
      BIO_PROFILE: 'struct',
      DRAFT_MODULE: '',
      BIO_DATA_DIR: '/tmp/p317-acc-struct-data',
      BIO_WORKSPACE_DIR: '/tmp/p317-acc-struct-workspace',
      PORT: String(PORT + 1),
    })
    const structBase = `http://127.0.0.1:${PORT + 1}/`
    await waitUntil(
      async () => {
        try {
          const response = await fetch(`${structBase}api/profile`)
          return response.ok === true
        } catch {
          return false
        }
      },
      'struct profile 演示服务就绪',
      180000,
      250,
    )
    const noCadResponse = await fetch(`${structBase}api/draft/files`)
    const noCadBody = await noCadResponse.json().catch(() => ({}))
    expect(noCadResponse.status === 503, '没有 CAD 的 profile 下 /api/draft/files 返回 503', String(noCadResponse.status))
    expect(/没有装配 CAD/.test(noCadBody.error ?? ''), '503 错误说明"没有装配 CAD 插件"', String(noCadBody.error).slice(0, 120))

    /* ── 12. 页面健康 ─────────────────────────────────── */
    expect(pageErrors.length === 0, '0 个 pageerror', pageErrors.join(' | '))
    const unexpectedConsole = consoleErrors.filter(
      (text) => !/Failed to load resource|favicon|DevTools/.test(text),
    )
    expect(unexpectedConsole.length === 0, '0 个非预期 console error', unexpectedConsole.join(' | '))
    expect(nativeDialogs.length === 0, '0 个浏览器原生 dialog', nativeDialogs.join(','))
    const unexpectedFailures = failedResponses.filter(
      (item) => !/favicon|\.map$/.test(item.url) && !(item.status === 503 || item.status === 422),
    )
    expect(unexpectedFailures.length === 0, '0 个非预期 4xx/5xx 响应', JSON.stringify(unexpectedFailures.slice(0, 5)))

    await page.screenshot({ path: resolve(HERE, 'p317-01-blocks-layout.png') })
    note('截图 p317-01-blocks-layout.png')
  } finally {
    if (browser !== null) await browser.close()
    await stopServer(server)
    if (structServer !== null) await stopServer(structServer)
    const passed = checks.filter((check) => check.pass).length
    note('')
    note(`P317 真机验收：${passed}/${checks.length} PASS`)
    const report = [...log, ''].join('\n')
    try {
      mkdirSync(HERE, { recursive: true })
      const { writeFileSync } = await import('node:fs')
      writeFileSync(LOG_PATH, report)
    } catch (error) {
      note(`日志写入失败：${error.message}`)
    }
    if (passed !== checks.length) process.exitCode = 1
  }
}

await main()
