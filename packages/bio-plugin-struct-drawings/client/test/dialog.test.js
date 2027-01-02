import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openSystemCompositionDialog, openThreeViewDialog } from '../composition-dialog.js'
import { SETTINGS_KEY, THREE_VIEW_SETTINGS_KEY } from '../settings.js'
import {
  collectElements,
  createStubDocument,
  findByData,
  findButtonByText,
} from './dom-stub.js'
import { setLocale } from '../i18n.js'
import { createFixtureDocument } from './fixtures.js'

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
  }
}

function jsonResponse(payload, status = 200) {
  const text = JSON.stringify(payload)
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  }
}

async function waitFor(predicate, timeout = 2000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return predicate()
}

function inputsOf(root, role) {
  return findByData(root, 'role', role)
}

function checkGroup(root, key, checked = true) {
  const checkbox = findByData(root, 'groupCheckbox', key)[0]
  assert.ok(checkbox !== undefined, `缺少编组 ${key} 的复选框`)
  checkbox.checked = checked
  checkbox.dispatch('change', { target: checkbox })
}

function createHarness(options = {}) {
  const doc = createStubDocument()
  const root = doc.createElement('div')
  const body = doc.createElement('div')
  const footer = doc.createElement('div')
  root.append(body, footer)
  const opened = []
  const notifications = []
  const platformErrors = []
  let closed = false
  const api = {
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    openDialog(dialogOptions) {
      opened.push(dialogOptions)
      return {
        root,
        body,
        footer,
        open: true,
        close() {
          closed = true
          if (typeof dialogOptions.onClose === 'function') dialogOptions.onClose()
        },
        setError(message) {
          platformErrors.push(message)
        },
      }
    },
  }

  const fetchCalls = []
  const baseFetch =
    options.fetchImpl === undefined
      ? async (url, init) => {
          return jsonResponse(options.document ?? createFixtureDocument())
        }
      : options.fetchImpl
  const fetchImpl =
    baseFetch === null
      ? null
      : async (url, init) => {
          fetchCalls.push({ url, init })
          return baseFetch(url, init)
        }
  const downloads = []
  const download =
    options.download ??
    (async ({ blob, fileName }) => {
      downloads.push({ blob, fileName })
      return { ok: true, fileName }
    })
  const pngCalls = []
  const renderPng =
    options.renderPng ??
    (async (svg, pngOptions) => {
      pngCalls.push({ svg, options: pngOptions })
      return new Blob(['PNGDATA'], { type: 'image/png' })
    })

  const storage = options.storage ?? memoryStorage()
  const openDialog =
    options.mode === 'threeView' ? openThreeViewDialog : openSystemCompositionDialog
  const handle = openDialog(api, {
    fetch: fetchImpl,
    storage,
    now: options.now ?? new Date(2026, 11, 25),
    download,
    renderPng,
  })
  return {
    doc,
    root,
    body,
    footer,
    api,
    handle,
    opened,
    notifications,
    platformErrors,
    fetchCalls,
    downloads,
    pngCalls,
    storage,
    isClosed: () => closed,
  }
}

test('对话框：只列显式编组、默认全不选、无框架/空组禁用、默认参数正确', async () => {
  const harness = createHarness()
  assert.ok(harness.handle)
  assert.ok(await waitFor(() => findByData(harness.root, 'groupCheckbox', '6011').length === 1))

  const checkboxes = collectElements(
    harness.root,
    (element) => element.tagName === 'INPUT' && element.type === 'checkbox',
  )
  assert.equal(checkboxes.length, 5, '5 个显式编组（6014 是 resolved，不列）')
  assert.ok(checkboxes.every((checkbox) => checkbox.checked === false), '默认全部不选')
  assert.equal(findByData(harness.root, 'groupCheckbox', '6014').length, 0)
  assert.equal(findByData(harness.root, 'groupCheckbox', '6013')[0].disabled, true)
  assert.equal(findByData(harness.root, 'groupCheckbox', '6015')[0].disabled, true)
  assert.equal(findByData(harness.root, 'groupCheckbox', '6016')[0].disabled, false)

  assert.match(harness.root.textContent, /模型共 9 个构件/)
  assert.match(harness.root.textContent, /跳过 1 个非框架/)

  assert.equal(inputsOf(harness.root, 'azimuth')[0].value, '40')
  assert.equal(inputsOf(harness.root, 'elevation')[0].value, '35.3')
  assert.equal(inputsOf(harness.root, 'spacing')[0].value, '30')
  assert.equal(inputsOf(harness.root, 'title')[0].value, '结构体系构成图')
  assert.equal(inputsOf(harness.root, 'drawing-no')[0].value, 'S-COMP-01')
  assert.equal(inputsOf(harness.root, 'date')[0].value, '2026-12-25')
  assert.equal(inputsOf(harness.root, 'generate')[0].disabled, false)
  for (const role of ['export-dxf', 'export-png', 'export-svg']) {
    assert.equal(inputsOf(harness.root, role)[0].disabled, true)
  }
  assert.equal(inputsOf(harness.root, 'preview')[0].innerHTML, '')
  assert.match(inputsOf(harness.root, 'preview')[0].textContent, /请选择编组/)
})

test('对话框：选组/层序调整/生成预览/统计与诊断', async () => {
  const harness = createHarness()
  await waitFor(() => findByData(harness.root, 'groupCheckbox', '6011').length === 1)

  checkGroup(harness.root, '6011')
  checkGroup(harness.root, '6012')
  assert.equal(findByData(harness.root, 'layerKey', '6011').length, 1)
  assert.equal(findByData(harness.root, 'layerKey', '6012').length, 1)
  assert.equal(findByData(harness.root, 'layerKey', '6011')[0].dataset.layerIndex, '0')
  assert.equal(findByData(harness.root, 'layerKey', '6012')[0].dataset.layerIndex, '1')

  // 6011 上移一层 → 6012 成为最下层 A、6011 成为 B；重叠成员改归 6012。
  const row = findByData(harness.root, 'layerKey', '6011')[0]
  const up = findButtonByText(row, '↑')[0]
  assert.ok(up !== undefined)
  up.click()
  assert.equal(findByData(harness.root, 'layerKey', '6012')[0].dataset.layerIndex, '0')
  assert.equal(findByData(harness.root, 'layerKey', '6011')[0].dataset.layerIndex, '1')

  inputsOf(harness.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(harness.root, 'summary')[0].hidden === false))

  const summary = inputsOf(harness.root, 'summary')[0].textContent
  assert.match(summary, /2 个编组/)
  assert.match(summary, /5 根构件/)
  assert.match(summary, /18 m/)
  assert.match(summary, /重叠去重 1 根/)
  const preview = inputsOf(harness.root, 'preview')[0]
  assert.ok(preview.innerHTML.startsWith('<?xml'))
  assert.ok(preview.innerHTML.includes('<svg'))
  assert.ok(preview.innerHTML.includes('测试工程'))
  assert.ok(preview.innerHTML.includes('方位角 40° / 俯角 35.3°'))
  assert.ok(!preview.innerHTML.includes('样例'))
  assert.equal(inputsOf(harness.root, 'error')[0].hidden, true)
  assert.equal(inputsOf(harness.root, 'diagnostics')[0].hidden, false)
  assert.match(inputsOf(harness.root, 'diagnostics')[0].textContent, /去重/)
  for (const role of ['export-dxf', 'export-png', 'export-svg']) {
    assert.equal(inputsOf(harness.root, role)[0].disabled, false)
  }
})

test('对话框：DXF/PNG/SVG 导出真实触发下载（Blob + 文件名）', async () => {
  const harness = createHarness()
  await waitFor(() => findByData(harness.root, 'groupCheckbox', '6011').length === 1)
  checkGroup(harness.root, '6011')
  inputsOf(harness.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(harness.root, 'summary')[0].hidden === false))

  inputsOf(harness.root, 'export-dxf')[0].click()
  assert.ok(await waitFor(() => harness.downloads.length === 1))
  assert.match(harness.downloads[0].fileName, /\.dxf$/)
  assert.ok(harness.downloads[0].fileName.includes('测试工程'))
  assert.ok(harness.downloads[0].blob instanceof Blob)
  const dxfText = await harness.downloads[0].blob.text()
  assert.match(dxfText, /\n0\nSECTION\n/)
  assert.ok(dxfText.includes('A-FRAME'))

  inputsOf(harness.root, 'export-svg')[0].click()
  assert.ok(await waitFor(() => harness.downloads.length === 2))
  assert.match(harness.downloads[1].fileName, /\.svg$/)
  const svgText = await harness.downloads[1].blob.text()
  assert.ok(svgText.includes('<svg'))

  // 改 PNG DPI → 参数变 stale；导出时自动重新生成，再渲染 PNG。
  inputsOf(harness.root, 'png-dpi').find((button) => button.dataset.value === '300').click()
  inputsOf(harness.root, 'export-png')[0].click()
  assert.ok(await waitFor(() => harness.downloads.length === 3))
  assert.match(harness.downloads[2].fileName, /\.png$/)
  assert.ok(harness.downloads[2].fileName.includes('300dpi'))
  assert.equal(await harness.downloads[2].blob.text(), 'PNGDATA')
  assert.equal(harness.pngCalls.length, 1)
  assert.equal(harness.pngCalls[0].options.dpi, 300)
  assert.ok(harness.pngCalls[0].svg.includes('<svg'))
  assert.match(inputsOf(harness.root, 'status')[0].textContent, /已导出/)
})

test('对话框：切换图纸规格/方向会重排预览，PNG 与持久化跟随所选页面', async () => {
  const harness = createHarness()
  await waitFor(() => findByData(harness.root, 'groupCheckbox', '6011').length === 1)

  assert.ok(
    inputsOf(harness.root, 'page-size')
      .find((button) => button.dataset.value === 'A3')
      .className.includes('is-active'),
  )
  assert.ok(
    inputsOf(harness.root, 'orientation')
      .find((button) => button.dataset.value === 'portrait')
      .className.includes('is-active'),
  )
  assert.match(inputsOf(harness.root, 'page-hint')[0].textContent, /A3 竖版 · 297 × 420 mm/)

  inputsOf(harness.root, 'page-size')
    .find((button) => button.dataset.value === 'A4')
    .click()
  inputsOf(harness.root, 'orientation')
    .find((button) => button.dataset.value === 'landscape')
    .click()
  checkGroup(harness.root, '6011')
  inputsOf(harness.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(harness.root, 'summary')[0].hidden === false))

  const preview = inputsOf(harness.root, 'preview')[0].innerHTML
  assert.match(preview, /width="297mm" height="210mm" viewBox="0 0 297 210"/)
  assert.match(preview, /A4 横版/)
  assert.match(inputsOf(harness.root, 'page-hint')[0].textContent, /A4 横版 · 297 × 210 mm/)

  inputsOf(harness.root, 'export-png')[0].click()
  assert.ok(await waitFor(() => harness.downloads.length === 1))
  assert.ok(harness.downloads[0].fileName.includes('A4-landscape'))
  assert.equal(harness.pngCalls.length, 1)
  assert.deepEqual(harness.pngCalls[0].options.page, {
    size: 'A4',
    orientation: 'landscape',
    widthMm: 297,
    heightMm: 210,
  })
  const saved = JSON.parse(harness.storage.getItem(SETTINGS_KEY))
  assert.equal(saved.pageSize, 'A4')
  assert.equal(saved.orientation, 'landscape')
})

test('对话框：参数修改会标记过期，导出前自动重生成；无选择时报错', async () => {
  const harness = createHarness()
  await waitFor(() => findByData(harness.root, 'groupCheckbox', '6011').length === 1)

  // 无选择点生成 → 明确错误，不生成文件。
  inputsOf(harness.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(harness.root, 'error')[0].hidden === false))
  assert.match(inputsOf(harness.root, 'error')[0].textContent, /请至少选择一个编组/)
  assert.equal(harness.downloads.length, 0)

  checkGroup(harness.root, '6011')
  inputsOf(harness.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(harness.root, 'summary')[0].hidden === false))
  const firstSvg = inputsOf(harness.root, 'preview')[0].innerHTML

  const azimuth = inputsOf(harness.root, 'azimuth')[0]
  azimuth.value = '55'
  azimuth.dispatch('input')
  assert.match(inputsOf(harness.root, 'status')[0].textContent, /自动重新生成/)
  assert.equal(inputsOf(harness.root, 'preview')[0].innerHTML, firstSvg)
  assert.equal(inputsOf(harness.root, 'export-dxf')[0].disabled, false)

  inputsOf(harness.root, 'export-dxf')[0].click()
  assert.ok(await waitFor(() => harness.downloads.length === 1))
  assert.ok(inputsOf(harness.root, 'preview')[0].innerHTML.includes('方位角 55°'))
  assert.match(inputsOf(harness.root, 'status')[0].textContent, /已导出/)
})

test('对话框：持久化非编组参数，但编组选择每次清空；日期不记忆', async () => {
  const storage = memoryStorage()
  const first = createHarness({ storage })
  await waitFor(() => findByData(first.root, 'groupCheckbox', '6011').length === 1)

  const azimuth = inputsOf(first.root, 'azimuth')[0]
  azimuth.value = '55'
  azimuth.dispatch('input')
  inputsOf(first.root, 'expression').find((button) => button.dataset.value === 'outline').click()
  inputsOf(first.root, 'png-dpi').find((button) => button.dataset.value === '300').click()
  const title = inputsOf(first.root, 'title')[0]
  title.value = '自定义体系图'
  title.dispatch('input')
  const number = inputsOf(first.root, 'drawing-no')[0]
  number.value = 'S-COMP-77'
  number.dispatch('input')
  const date = inputsOf(first.root, 'date')[0]
  date.value = '2025-01-02'
  date.dispatch('change')
  checkGroup(first.root, '6011')
  first.handle.close()
  assert.equal(first.isClosed(), true)

  const second = createHarness({ storage })
  await waitFor(() => findByData(second.root, 'groupCheckbox', '6011').length === 1)
  assert.equal(inputsOf(second.root, 'azimuth')[0].value, '55')
  assert.equal(inputsOf(second.root, 'title')[0].value, '自定义体系图')
  assert.equal(inputsOf(second.root, 'drawing-no')[0].value, 'S-COMP-77')
  assert.equal(inputsOf(second.root, 'date')[0].value, '2026-12-25', '日期不持久化，默认当天')
  const outline = inputsOf(second.root, 'expression').find((button) => button.dataset.value === 'outline')
  assert.ok(outline.className.includes('is-active'))
  const dpi300 = inputsOf(second.root, 'png-dpi').find((button) => button.dataset.value === '300')
  assert.ok(dpi300.className.includes('is-active'))
  const checkboxes = collectElements(
    second.root,
    (element) => element.tagName === 'INPUT' && element.type === 'checkbox',
  )
  assert.ok(checkboxes.every((checkbox) => checkbox.checked === false), '编组选择不能记忆')
  assert.equal(first.storage.getItem('bio.struct-drawings.settings.v1').includes('6011'), false)
})

test('对话框：无文档/无显式编组/全无框架组/读取失败的空态与错误提示', async () => {
  const missing = createHarness({
    fetchImpl: async () => ({
      ok: false,
      status: 409,
      text: async () =>
        JSON.stringify({
          error: { code: 'document-missing', message: '当前没有打开的文档；请先 POST /api/struct/document/open。' },
        }),
    }),
  })
  assert.ok(await waitFor(() => inputsOf(missing.root, 'error')[0].hidden === false))
  assert.match(inputsOf(missing.root, 'error')[0].textContent, /当前没有打开的文档/)
  assert.equal(inputsOf(missing.root, 'generate')[0].disabled, true)
  assert.equal(missing.fetchCalls.length, 1)
  assert.equal(missing.fetchCalls[0].url, '/api/struct/document.json')

  const noGroupsDocument = createFixtureDocument()
  noGroupsDocument.groups = noGroupsDocument.groups.filter((group) => group.membership !== 'explicit')
  const empty = createHarness({ document: noGroupsDocument, fetchImpl: undefined })
  // fetchImpl: undefined 表示使用默认（返回 options.document）。
  assert.ok(await waitFor(() => inputsOf(empty.root, 'preview')[0].textContent.includes('没有显式编组')))
  assert.equal(
    collectElements(empty.root, (element) => element.tagName === 'INPUT' && element.type === 'checkbox')
      .length,
    0,
  )
  assert.equal(inputsOf(empty.root, 'generate')[0].disabled, true)

  const disabledDocument = createFixtureDocument()
  disabledDocument.groups = disabledDocument.groups.filter(
    (group) => group.id === 6013 || group.id === 6015,
  )
  const noFrame = createHarness({ document: disabledDocument })
  assert.ok(await waitFor(() => inputsOf(noFrame.root, 'preview')[0].textContent.includes('没有框架构件')))
  assert.equal(inputsOf(noFrame.root, 'generate')[0].disabled, true)

  const loading = createHarness({ fetchImpl: () => new Promise(() => {}) })
  assert.match(inputsOf(loading.root, 'preview')[0].textContent, /正在读取当前结构项目/)
  assert.equal(inputsOf(loading.root, 'generate')[0].disabled, true)
})

test('对话框：下载失败/PNG 失败/宿主没有对话框时的可读错误', async () => {
  const failingDownload = createHarness({
    download: async () => ({ ok: false, reason: '磁盘已满' }),
  })
  await waitFor(() => findByData(failingDownload.root, 'groupCheckbox', '6011').length === 1)
  checkGroup(failingDownload.root, '6011')
  inputsOf(failingDownload.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(failingDownload.root, 'summary')[0].hidden === false))
  inputsOf(failingDownload.root, 'export-dxf')[0].click()
  assert.ok(await waitFor(() => inputsOf(failingDownload.root, 'error')[0].hidden === false))
  assert.match(inputsOf(failingDownload.root, 'error')[0].textContent, /导出失败：磁盘已满/)

  const failingPng = createHarness({
    renderPng: async () => {
      throw new Error('canvas 不可用')
    },
  })
  await waitFor(() => findByData(failingPng.root, 'groupCheckbox', '6011').length === 1)
  checkGroup(failingPng.root, '6011')
  inputsOf(failingPng.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(failingPng.root, 'summary')[0].hidden === false))
  inputsOf(failingPng.root, 'export-png')[0].click()
  assert.ok(await waitFor(() => inputsOf(failingPng.root, 'error')[0].hidden === false))
  assert.match(inputsOf(failingPng.root, 'error')[0].textContent, /生成 PNG 失败/)
  assert.match(inputsOf(failingPng.root, 'error')[0].textContent, /canvas 不可用/)

  const notifications = []
  const noDialog = openSystemCompositionDialog(
    {
      notify(message, kind) {
        notifications.push({ message, kind })
      },
    },
    { fetch: async () => jsonResponse(createFixtureDocument()), storage: memoryStorage() },
  )
  assert.equal(noDialog, null)
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /没有对话框能力/)
  assert.equal(notifications[0].kind, 'error')
})

test('ADR-0079 A-04：空数值输入报错、关闭时释放样式引用计数、导出 PNG 快照 DPI', async () => {
  let styleDisposed = 0
  let resolvePng = null
  const downloaded = []
  const doc = createStubDocument()
  const host = {
    body: doc.createElement('div'),
    root: doc.createElement('div'),
    onClose: null,
    close() {
      this.onClose?.()
    },
  }
  host.root.append(host.body)
  const api = {
    injectStylesOnce() {
      return () => {
        styleDisposed += 1
      }
    },
    openDialogShell(options) {
      host.onClose = options.onClose
      return host
    },
    notify() {},
  }
  const storage = memoryStorage()
  openSystemCompositionDialog(api, {
    fetch: async () => jsonResponse(createFixtureDocument()),
    storage,
    renderPng: () =>
      new Promise((resolve) => {
        resolvePng = resolve
      }),
    download: async (payload) => {
      downloaded.push(payload.fileName)
      return { ok: true, fileName: payload.fileName }
    },
  })
  await waitFor(() => findByData(host.root, 'groupCheckbox', '6011').length === 1)
  checkGroup(host.root, '6011')

  // 清空方位角不应被当成 0 写进 storage
  const azInput = inputsOf(host.root, 'azimuth')[0]
  azInput.value = ''
  azInput.dispatch('input')
  inputsOf(host.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(host.root, 'error')[0].hidden === false))
  const savedAfterEmpty = JSON.parse(storage.getItem('bio.struct-drawings.settings.v1'))
  assert.equal(savedAfterEmpty.azimuth, 40)

  // 恢复合法值生成，开始按 200 dpi 导出 PNG，中途切换 DPI 为 300，最终落盘名仍应为 200dpi
  azInput.value = '40'
  azInput.dispatch('input')
  inputsOf(host.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(host.root, 'summary')[0].hidden === false))
  inputsOf(host.root, 'export-png')[0].click()
  assert.ok(await waitFor(() => typeof resolvePng === 'function'))
  const dpi300 = inputsOf(host.root, 'png-dpi').find((btn) => btn.getAttribute('data-value') === '300')
  dpi300.click()
  resolvePng(new Blob(['PNG'], { type: 'image/png' }))
  assert.ok(await waitFor(() => downloaded.length === 1))
  assert.match(downloaded[0], /200dpi/)

  host.close()
  assert.equal(styleDisposed, 1)
})

test('三视图对话框：默认图名/图号、无视角与层间距控件，多选编组生成 2×2 预览', async () => {
  const harness = createHarness({ mode: 'threeView' })
  assert.ok(harness.handle)
  assert.ok(await waitFor(() => findByData(harness.root, 'groupCheckbox', '6011').length === 1))

  assert.equal(harness.opened[0].id, 'bio-struct-drawings.three-view')
  assert.equal(harness.opened[0].title, '结构三视图')
  assert.equal(inputsOf(harness.root, 'azimuth').length, 0)
  assert.equal(inputsOf(harness.root, 'elevation').length, 0)
  assert.equal(inputsOf(harness.root, 'spacing').length, 0)
  assert.equal(findByData(harness.root, 'role', 'layer-list').length, 0)
  assert.equal(inputsOf(harness.root, 'title')[0].value, '结构三视图')
  assert.equal(inputsOf(harness.root, 'drawing-no')[0].value, 'S-3V-01')
  assert.equal(inputsOf(harness.root, 'date')[0].value, '2026-12-25')
  assert.match(harness.root.textContent, /视图与表达/)
  assert.match(harness.root.textContent, /按 2×2 排列/)
  assert.ok(!harness.root.textContent.includes('层序（自下而上）'))
  assert.equal(inputsOf(harness.root, 'preview')[0].innerHTML, '')
  assert.match(inputsOf(harness.root, 'preview')[0].textContent, /请选择编组/)

  checkGroup(harness.root, '6011')
  checkGroup(harness.root, '6012')
  inputsOf(harness.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(harness.root, 'summary')[0].hidden === false))

  const summary = inputsOf(harness.root, 'summary')[0].textContent
  assert.match(summary, /2 个编组/)
  assert.match(summary, /5 根构件/)
  assert.match(summary, /重叠去重 1 根/)
  const preview = inputsOf(harness.root, 'preview')[0].innerHTML
  assert.ok(preview.startsWith('<?xml'))
  assert.ok(preview.includes('<svg'))
  for (const label of ['主视图', '左视图', '俯视图', '轴测图']) {
    assert.ok(preview.includes(label), `预览缺少 ${label}`)
  }
  assert.ok(preview.includes('结构三视图'))
  assert.ok(preview.includes('中心线'))
  assert.ok(!preview.includes('结构体系构成图'))
  assert.ok(!preview.includes('方位角'))
  assert.equal(inputsOf(harness.root, 'error')[0].hidden, true)
})

test('三视图对话框：文件名不含视角，设置独立持久化且不覆盖体系构成设置', async () => {
  const storage = memoryStorage()
  const harness = createHarness({ mode: 'threeView', storage })
  await waitFor(() => findByData(harness.root, 'groupCheckbox', '6011').length === 1)

  const title = inputsOf(harness.root, 'title')[0]
  title.value = '自定义三视图'
  title.dispatch('input')
  const number = inputsOf(harness.root, 'drawing-no')[0]
  number.value = 'S-3V-77'
  number.dispatch('input')
  inputsOf(harness.root, 'png-dpi')
    .find((button) => button.dataset.value === '300')
    .click()
  checkGroup(harness.root, '6011')
  checkGroup(harness.root, '6012')
  inputsOf(harness.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(harness.root, 'summary')[0].hidden === false))

  inputsOf(harness.root, 'export-dxf')[0].click()
  assert.ok(await waitFor(() => harness.downloads.length === 1))
  inputsOf(harness.root, 'export-svg')[0].click()
  assert.ok(await waitFor(() => harness.downloads.length === 2))
  inputsOf(harness.root, 'export-png')[0].click()
  assert.ok(await waitFor(() => harness.downloads.length === 3))

  const [dxf, svg, png] = harness.downloads
  const stem = '测试工程-自定义三视图-S-3V-77-centerline'
  assert.equal(dxf.fileName, `${stem}-2026-12-25.dxf`)
  assert.equal(svg.fileName, `${stem}-2026-12-25.svg`)
  assert.equal(png.fileName, `${stem}-300dpi-2026-12-25.png`)
  assert.ok(!/az\d|el\d/.test(dxf.fileName), '三视图文件名不应带方位角/俯角')
  assert.ok((await dxf.blob.text()).includes('FRONT'))
  assert.ok((await svg.blob.text()).includes('主视图'))
  assert.equal(harness.pngCalls.length, 1)
  assert.equal(harness.pngCalls[0].options.dpi, 300)

  const savedThreeView = JSON.parse(storage.getItem(THREE_VIEW_SETTINGS_KEY))
  assert.deepEqual(savedThreeView, {
    expression: 'centerline',
    pngDpi: 300,
    pageSize: 'A3',
    orientation: 'portrait',
    title: '自定义三视图',
    drawingNo: 'S-3V-77',
  })
  assert.equal(storage.getItem(SETTINGS_KEY), null)

  // 重新打开三视图：恢复三视图参数，但编组选择仍每次清空。
  const reopened = createHarness({ mode: 'threeView', storage })
  await waitFor(() => findByData(reopened.root, 'groupCheckbox', '6011').length === 1)
  assert.equal(inputsOf(reopened.root, 'title')[0].value, '自定义三视图')
  assert.equal(inputsOf(reopened.root, 'drawing-no')[0].value, 'S-3V-77')
  const activeDpi = inputsOf(reopened.root, 'png-dpi').find(
    (button) => button.dataset.value === '300',
  )
  assert.ok(activeDpi.className.includes('is-active'))
  const checkboxes = collectElements(
    reopened.root,
    (element) => element.tagName === 'INPUT' && element.type === 'checkbox',
  )
  assert.ok(checkboxes.every((checkbox) => checkbox.checked === false), '编组选择不能记忆')

  // 体系构成仍读自己的默认值，写入也不会覆盖三视图设置。
  const composition = createHarness({ storage })
  await waitFor(() => findByData(composition.root, 'groupCheckbox', '6011').length === 1)
  assert.equal(inputsOf(composition.root, 'title')[0].value, '结构体系构成图')
  assert.equal(inputsOf(composition.root, 'drawing-no')[0].value, 'S-COMP-01')
  const compositionTitle = inputsOf(composition.root, 'title')[0]
  compositionTitle.value = '自定义体系图'
  compositionTitle.dispatch('input')
  assert.equal(JSON.parse(storage.getItem(SETTINGS_KEY)).title, '自定义体系图')
  assert.equal(JSON.parse(storage.getItem(THREE_VIEW_SETTINGS_KEY)).title, '自定义三视图')
})

test('三视图对话框：无选择时报错，宿主无对话框时给出三视图专用提示', async () => {
  const harness = createHarness({ mode: 'threeView' })
  await waitFor(() => findByData(harness.root, 'groupCheckbox', '6011').length === 1)

  inputsOf(harness.root, 'generate')[0].click()
  assert.ok(await waitFor(() => inputsOf(harness.root, 'error')[0].hidden === false))
  assert.match(inputsOf(harness.root, 'error')[0].textContent, /请至少选择一个编组/)
  assert.equal(harness.downloads.length, 0)

  const notifications = []
  const result = openThreeViewDialog(
    {
      notify(message, kind) {
        notifications.push({ message, kind })
      },
    },
    { fetch: async () => jsonResponse(createFixtureDocument()), storage: memoryStorage() },
  )
  assert.equal(result, null)
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /无法打开结构三视图/)
  assert.ok(!notifications[0].message.includes('体系构成图'))
  assert.equal(notifications[0].kind, 'error')
})


test('English UI：体系构成对话框标题 / 编组区 / 按钮为英文', async () => {
  setLocale('en-US')
  let harness
  try {
    harness = createHarness()
    assert.ok(await waitFor(() => findByData(harness.root, 'groupCheckbox', '6011').length === 1))
    const text = harness.root.textContent ?? ''
    assert.match(text, /Groups \(explicit only\)/)
    assert.match(text, /Generate preview/)
    assert.match(text, /Export DXF/)
    assert.match(text, /Export PNG/)
    assert.doesNotMatch(text, /编组（仅显式编组）|生成预览|导出 DXF/)
  } finally {
    harness?.handle?.close?.()
    setLocale('zh-CN')
  }
})
