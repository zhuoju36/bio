import assert from 'node:assert/strict'
import { test } from 'node:test'

import { downloadBlob, sanitizeFileName } from '../download.js'
import { normalizeDpi, pngPixelSize, svgToPngBlob } from '../png.js'
import {
  DEFAULT_THREE_VIEW_SETTINGS,
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  THREE_VIEW_SETTINGS_KEY,
  loadSettings,
  loadThreeViewSettings,
  normalizeSettings,
  normalizeThreeViewSettings,
  saveSettings,
  saveThreeViewSettings,
} from '../settings.js'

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

test('设置：默认值、保存/读取、非法值回退；绝不保存编组选择', () => {
  const fresh = loadSettings(memoryStorage())
  assert.deepEqual(fresh, DEFAULT_SETTINGS)
  assert.equal(fresh.pngDpi, 200)
  assert.equal(fresh.azimuth, 40)
  assert.equal(fresh.elevation, 35.3)
  assert.equal(fresh.spacing, 30)

  const storage = memoryStorage()
  const saved = saveSettings(storage, {
    expression: 'outline',
    azimuth: 52.5,
    elevation: 30,
    spacing: 45,
    pngDpi: 300,
    pageSize: 'A3',
    orientation: 'portrait',
    title: '我的构成图',
    drawingNo: 'S-COMP-09',
    groupOrder: ['6011', '6012'],
  })
  assert.equal(saved, true)
  const stored = storage.getItem(SETTINGS_KEY)
  assert.ok(stored !== null)
  assert.ok(!stored.includes('groupOrder'))
  assert.ok(!stored.includes('6011'))
  const reloaded = loadSettings(storage)
  assert.deepEqual(reloaded, {
    expression: 'outline',
    azimuth: 52.5,
    elevation: 30,
    spacing: 45,
    pngDpi: 300,
    pageSize: 'A3',
    orientation: 'portrait',
    title: '我的构成图',
    drawingNo: 'S-COMP-09',
  })

  const fallback = normalizeSettings({
    expression: 'weird',
    azimuth: -1,
    elevation: 120,
    spacing: -5,
    pngDpi: 170,
    title: '   ',
    drawingNo: '',
  })
  assert.equal(fallback.expression, 'centerline')
  assert.equal(fallback.azimuth, 0)
  assert.equal(fallback.elevation, 89)
  assert.equal(fallback.spacing, 0)
  assert.equal(fallback.pngDpi, 200)
  assert.equal(fallback.pageSize, 'A3')
  assert.equal(fallback.orientation, 'portrait')
  assert.equal(fallback.title, '结构体系构成图')
  assert.equal(fallback.drawingNo, 'S-COMP-01')

  assert.equal(loadSettings(null).azimuth, 40)
  assert.equal(loadSettings({ getItem() { throw new Error('privacy') } }).azimuth, 40)
  assert.equal(saveSettings(null, {}), false)
  assert.equal(saveSettings({ setItem() { throw new Error('quota') } }, {}), false)
})

test('三视图设置：默认值、非法值回退、独立 key 持久化且绝不保存编组', () => {
  const fresh = loadThreeViewSettings(memoryStorage())
  assert.deepEqual(fresh, DEFAULT_THREE_VIEW_SETTINGS)
  assert.deepEqual(fresh, {
    expression: 'centerline',
    pngDpi: 200,
    pageSize: 'A3',
    orientation: 'portrait',
    title: '结构三视图',
    drawingNo: 'S-3V-01',
  })

  const storage = memoryStorage()
  const saved = saveThreeViewSettings(storage, {
    expression: 'outline',
    pngDpi: 300,
    title: ' 我的 三视图 ',
    drawingNo: 'S-3V-88',
    groupOrder: ['6011'],
    azimuth: 12,
  })
  assert.equal(saved, true)
  const stored = storage.getItem(THREE_VIEW_SETTINGS_KEY)
  assert.ok(stored !== null)
  assert.ok(!stored.includes('groupOrder'))
  assert.ok(!stored.includes('6011'))
  assert.ok(!stored.includes('azimuth'))
  assert.equal(storage.getItem(SETTINGS_KEY), null)
  assert.deepEqual(loadThreeViewSettings(storage), {
    expression: 'outline',
    pngDpi: 300,
    pageSize: 'A3',
    orientation: 'portrait',
    title: '我的 三视图',
    drawingNo: 'S-3V-88',
  })

  const fallback = normalizeThreeViewSettings({
    expression: 'weird',
    pngDpi: 999,
    title: '   ',
    drawingNo: '',
  })
  assert.equal(fallback.expression, 'centerline')
  assert.equal(fallback.pngDpi, 200)
  assert.equal(fallback.title, '结构三视图')
  assert.equal(fallback.drawingNo, 'S-3V-01')
  assert.equal(loadThreeViewSettings(null).title, '结构三视图')
  assert.equal(
    loadThreeViewSettings({ getItem() { throw new Error('privacy') } }).title,
    '结构三视图',
  )
  assert.equal(saveThreeViewSettings(null, {}), false)
  assert.equal(saveThreeViewSettings({ setItem() { throw new Error('quota') } }, {}), false)
  assert.equal(normalizeThreeViewSettings({ title: 'x'.repeat(200) }).title.length, 80)

  // 与体系构成设置分开存储：写入构成图设置不影响三视图设置。
  assert.equal(saveSettings(storage, { title: '构成图' }), true)
  assert.equal(loadThreeViewSettings(storage).title, '我的 三视图')
  assert.equal(loadSettings(storage).title, '构成图')
})

test('文件名清理：去掉路径/非法字符并限制长度', () => {
  assert.equal(sanitizeFileName('a/b:c*?.dxf'), 'a_b_c_.dxf')
  assert.equal(sanitizeFileName('   ', 'fallback'), 'fallback')
  assert.equal(sanitizeFileName('x'.repeat(300), 'fallback').length, 160)
  assert.equal(sanitizeFileName('  雄安 项目  ', 'fallback'), '雄安 项目')
})

test('下载：创建 Blob URL、设置 download、点击隐藏 anchor 并 revoke', () => {
  const anchors = []
  const revoked = []
  const documentRef = {
    createElement(tag) {
      assert.equal(tag, 'a')
      const anchor = {
        href: '',
        download: '',
        hidden: false,
        clicked: false,
        removed: false,
        click() {
          this.clicked = true
        },
        remove() {
          this.removed = true
        },
      }
      anchors.push(anchor)
      return anchor
    },
    body: {
      nodes: [],
      append(node) {
        this.nodes.push(node)
      },
    },
  }
  const urlApi = {
    createObjectURL(blob) {
      assert.ok(blob instanceof Blob)
      return 'blob:fake'
    },
    revokeObjectURL(url) {
      revoked.push(url)
    },
  }
  const result = downloadBlob({
    blob: new Blob(['hello'], { type: 'text/plain' }),
    fileName: 'a/b:c?.dxf',
    documentRef,
    urlApi,
    setTimeoutFn: (callback) => {
      callback()
      return 0
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.fileName, 'a_b_c_.dxf')
  assert.equal(anchors.length, 1)
  assert.equal(anchors[0].download, 'a_b_c_.dxf')
  assert.equal(anchors[0].clicked, true)
  assert.equal(anchors[0].removed, true)
  assert.deepEqual(revoked, ['blob:fake'])
  assert.equal(documentRef.body.nodes.length, 1)

  const noUrl = downloadBlob({
    blob: new Blob(['x']),
    fileName: 'x.dxf',
    documentRef,
    urlApi: null,
  })
  assert.equal(noUrl.ok, false)
  assert.match(noUrl.reason, /createObjectURL/)

  const noBlob = downloadBlob({ blob: null, fileName: 'x.dxf', documentRef, urlApi })
  assert.equal(noBlob.ok, false)
})

test('PNG：A3 像素尺寸按 DPI 换算', () => {
  assert.deepEqual(pngPixelSize(200), { dpi: 200, width: 2339, height: 3307 })
  assert.deepEqual(pngPixelSize(150), { dpi: 150, width: 1754, height: 2480 })
  assert.deepEqual(pngPixelSize(300), { dpi: 300, width: 3508, height: 4961 })
  assert.equal(normalizeDpi(0), 200)
  assert.equal(normalizeDpi(999), 600)
  assert.equal(normalizeDpi('x'), 200)
  assert.equal(pngPixelSize(200, { widthMm: 100, heightMm: 50 }).width, 787)
})

class FakeImage {
  constructor() {
    this.onload = null
    this.onerror = null
    this._src = ''
  }

  get src() {
    return this._src
  }

  set src(value) {
    this._src = value
    queueMicrotask(() => {
      if (typeof this.onload === 'function') this.onload()
    })
  }
}

test('PNG：整页 SVG 通过 canvas 绘制，按 200 dpi 输出完整 A3 像素', async () => {
  const calls = []
  let canvas = null
  const context = {
    fillStyle: '',
    fillRect(...args) {
      calls.push(['fillRect', ...args, this.fillStyle])
    },
    drawImage(...args) {
      calls.push(['drawImage', ...args])
    },
  }
  const documentRef = {
    createElement(tag) {
      assert.equal(tag, 'canvas')
      canvas = {
        width: 0,
        height: 0,
        getContext(kind) {
          assert.equal(kind, '2d')
          return context
        },
        toBlob(callback, type) {
          calls.push(['toBlob', type])
          callback(new Blob(['PNGDATA'], { type: 'image/png' }))
        },
      }
      return canvas
    },
  }
  const urlApi = {
    createObjectURL() {
      return 'blob:svg'
    },
    revokeObjectURL() {},
  }
  const blob = await svgToPngBlob('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
    dpi: 200,
    documentRef,
    ImageCtor: FakeImage,
    BlobCtor: Blob,
    urlApi,
  })
  assert.ok(blob instanceof Blob)
  assert.equal(blob.type, 'image/png')
  assert.equal(await blob.text(), 'PNGDATA')
  assert.equal(canvas.width, 2339)
  assert.equal(canvas.height, 3307)
  assert.equal(context.fillStyle, 'white')
  const fill = calls.find((call) => call[0] === 'fillRect')
  assert.deepEqual(fill.slice(1), [0, 0, 2339, 3307, 'white'])
  const draw = calls.find((call) => call[0] === 'drawImage')
  assert.equal(draw.length, 6)
  assert.equal(draw[2], 0)
  assert.equal(draw[3], 0)
  assert.equal(draw[4], 2339)
  assert.equal(draw[5], 3307)
  assert.ok(calls.some((call) => call[0] === 'toBlob' && call[1] === 'image/png'))

  await assert.rejects(svgToPngBlob(''), /没有可渲染的 SVG/)
  await assert.rejects(
    svgToPngBlob('<svg/>', { dpi: 200, documentRef, ImageCtor: null, BlobCtor: Blob, urlApi }),
    /Image/,
  )
})

test('ADR-0079 A-02 / A-04：URL 构造函数走 createObjectURL，超长文件名截断保留扩展名', async () => {
  let usedObjectUrl = false
  let revokedUrl = null
  function FakeUrlCtor() {}
  FakeUrlCtor.createObjectURL = () => {
    usedObjectUrl = true
    return 'blob:ctor-svg'
  }
  FakeUrlCtor.revokeObjectURL = (url) => {
    revokedUrl = url
  }
  const documentRef = {
    createElement() {
      return {
        width: 0,
        height: 0,
        getContext() {
          return { fillStyle: '', fillRect() {}, drawImage() {} }
        },
        toBlob(callback) {
          callback(new Blob(['PNG'], { type: 'image/png' }))
        },
      }
    },
  }
  await svgToPngBlob('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
    dpi: 150,
    documentRef,
    ImageCtor: FakeImage,
    BlobCtor: Blob,
    urlApi: FakeUrlCtor,
  })
  assert.equal(usedObjectUrl, true)
  assert.equal(revokedUrl, 'blob:ctor-svg')

  const longName = `${'甲'.repeat(180)}.png`
  const sanitized = sanitizeFileName(longName)
  assert.ok(sanitized.length <= 160)
  assert.ok(sanitized.endsWith('.png'))
})
