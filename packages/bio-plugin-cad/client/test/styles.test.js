/**
 * 注释页样式：样式表载入、管理器 CRUD、当前样式、新建实体样式、渲染参数、保存载荷。
 *
 * 全部走真实视口 API（与功能区/命令栏同一条执行路径），只把 DOM 换成桩。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { dimensionPieces } from '../dimensions.js'
import { installDom, mountViewport } from './helpers.js'

async function setup() {
  const dom = installDom()
  const mounted = await mountViewport()
  return { ...mounted, ...dom }
}

test('打开图纸：样式表与当前样式随文件载入', async () => {
  const { api } = await setup()
  const dims = api.dimStyles()
  const texts = api.textStyles()
  assert.deepEqual(
    dims.styles.map((style) => style.name),
    ['Standard', '出图'],
  )
  assert.equal(dims.current, '出图')
  assert.equal(texts.current, 'Standard')
  assert.equal(dims.styles.find((style) => style.name === '出图').precision, 3)
  // 状态栏/功能区读 commandState。
  const state = api.commandState()
  assert.equal(state.dimStyleCurrent, '出图')
  assert.equal(state.textStyleCurrent, 'Standard')
  assert.equal(state.dimStyleCount, 2)
})

test('打开旧图（无样式字段）：补 Standard 且当前样式回退 Standard', async () => {
  const dom = installDom()
  // 用一个没有 dimStyles/textStyles 的图纸响应替换 fetch。
  const baseFetch = globalThis.fetch
  globalThis.fetch = async (path, options = {}) => {
    if (String(path).startsWith('/api/draft?name=')) {
      return {
        ok: true,
        json: async () => ({
          name: 'old',
          title: 'old',
          backend: 'stub',
          version: '1',
          format: 'dxf',
          layers: ['0'],
          layerColors: [],
          entities: [{ kind: 'line', layer: '0', points: [0, 0, 10, 0] }],
          bbox: { minX: 0, minY: 0, maxX: 10, maxY: 0 },
          skipped: 0,
          blocks: [],
          layouts: [],
          xrefs: [],
          groups: [],
        }),
      }
    }
    return baseFetch(path, options)
  }
  const { api } = await mountViewport()
  assert.equal(api.dimStyles().current, 'Standard')
  assert.equal(api.textStyles().current, 'Standard')
  assert.equal(api.dimStyles().styles.length, 1)
  assert.equal(dom.savedBodies.length, 0)
})

test('样式管理器 CRUD：新建复制当前、参数修改、当前样式切换', async () => {
  const { api } = await setup()
  const created = api.createDimStyle()
  assert.equal(created.ok, true)
  assert.equal(created.name, '出图 副本')
  assert.equal(api.dimStyles().styles.length, 3)
  // 新建复制的是当前样式的参数。
  const copy = api.dimStyles().styles.find((style) => style.name === '出图 副本')
  assert.equal(copy.textHeight, 300)
  assert.equal(copy.precision, 3)
  assert.equal(copy.color, '#ff0000')

  // 设为当前
  const current = api.setCurrentDimStyle('出图 副本')
  assert.equal(current.ok, true)
  assert.equal(api.commandState().dimStyleCurrent, '出图 副本')

  const updated = api.updateDimStyle('出图 副本', {
    textHeight: 120,
    arrowSize: 60,
    precision: 4,
    scale: 2,
    color: '#00ff00',
    textStyle: '宋体',
  })
  assert.equal(updated.ok, true)
  const style = api.dimStyles().styles.find((entry) => entry.name === '出图 副本')
  assert.equal(style.textHeight, 120)
  assert.equal(style.arrowSize, 60)
  assert.equal(style.precision, 4)
  assert.equal(style.scale, 2)
  assert.equal(style.color, '#00ff00')
  assert.equal(style.textStyle, '宋体')

  // 非法参数被拒绝（不写坏数据）——精度越界被夹住、比例 0 被拒绝。
  assert.equal(api.updateDimStyle('出图 副本', { scale: 0 }).ok, false)
  api.updateDimStyle('出图 副本', { precision: 9 })
  assert.equal(
    api.dimStyles().styles.find((entry) => entry.name === '出图 副本').precision,
    6,
  )

  // 当前样式不因改参数而丢失。
  assert.equal(api.commandState().dimStyleCurrent, '出图 副本')
})

test('删除规则：Standard 拒绝、被引用拒绝、未引用可删', async () => {
  const { api } = await setup()
  assert.equal(api.deleteDimStyle('Standard').ok, false)
  assert.match(api.deleteDimStyle('Standard').message, /Standard 不能删除/)

  api.createDimStyle('临时')
  assert.equal(api.deleteDimStyle('临时').ok, true)

  // 画一个引用「出图」的标注，删除应被拒绝并带上引用数。
  const id = api.editor.addEntities([
    {
      kind: 'dimension',
      layer: '标注',
      points: [],
      points3d: [0, 0, 0, 100, 0, 0, 0, 50, 0],
      dimType: 'linear',
      measurement: 100,
      style: '出图',
    },
  ])[0]
  const refused = api.deleteDimStyle('出图')
  assert.equal(refused.ok, false)
  assert.match(refused.message, /正被 1 个标注使用/)

  // 改到别的样式后可以删。
  assert.equal(api.setEntityStyle(id, 'Standard').ok, true)
  assert.equal(api.deleteDimStyle('出图').ok, true)
})

test('重命名：Standard 拒绝、引用同步改、当前样式跟着改', async () => {
  const { api } = await setup()
  assert.equal(api.renameDimStyle('Standard', 'X').ok, false)
  const id = api.editor.addEntities([
    {
      kind: 'dimension',
      layer: '标注',
      points: [],
      points3d: [0, 0, 0, 100, 0, 0, 0, 50, 0],
      dimType: 'linear',
      measurement: 100,
      style: '出图',
    },
  ])[0]
  const renamed = api.renameDimStyle('出图', '出图 A')
  assert.equal(renamed.ok, true)
  assert.equal(api.commandState().dimStyleCurrent, '出图 A')
  assert.equal(api.editor.entities.find((entity) => entity.id === id).style, '出图 A')
  // 撤销重命名会把实体样式改回去（样式表本身不在撤销栈）。
  api.editor.undo()
  assert.equal(api.editor.entities.find((entity) => entity.id === id).style, '出图')
})

test('文字样式：CRUD、被标注样式引用时拒绝删除、重命名同步引用', async () => {
  const { api } = await setup()
  const created = api.createTextStyle()
  assert.equal(created.ok, true)
  assert.equal(created.name, 'Standard 副本')

  // 「宋体」被标注样式「出图」引用 → 拒绝删除。
  const refused = api.deleteTextStyle('宋体')
  assert.equal(refused.ok, false)
  assert.match(refused.message, /被标注样式.*「出图」.*引用/)

  // 改标注样式的文字样式引用后可以删。
  assert.equal(api.updateDimStyle('出图', { textStyle: 'Standard' }).ok, true)
  assert.equal(api.deleteTextStyle('宋体').ok, true)

  // 重命名文字样式会把标注样式的引用一起改。
  assert.equal(api.updateDimStyle('出图', { textStyle: 'Standard 副本' }).ok, true)
  assert.equal(api.renameTextStyle('Standard 副本', '等宽').ok, true)
  assert.equal(
    api.dimStyles().styles.find((style) => style.name === '出图').textStyle,
    '等宽',
  )
  assert.equal(api.deleteTextStyle('Standard').ok, false)
})

test('新建标注/文字使用当前样式（并带字高）', async () => {
  const { api } = await setup()
  api.runCommand('tool:dimLinear')
  api.clickWorld([
    [0, 0],
    [1000, 0],
    [0, 500],
  ])
  const dimension = api.editor.entities.find((entity) => entity.kind === 'dimension')
  assert.ok(dimension, '应创建一个标注图元')
  assert.equal(dimension.style, '出图', '新标注用当前标注样式')
  assert.equal(dimension.text, undefined, '没有文字覆盖时由精度现算')
  assert.equal(dimension.measurement, 1000)

  // 渲染：精度 3 → 文字 1000.000；字高 300 × 比例 1（且不小于 8px 下限）。
  const pieces = dimensionPieces(
    dimension,
    { dimStyles: api.dimStyles().styles, textStyles: api.textStyles().styles },
    { scale: 0.05 },
  )
  const label = pieces.find((piece) => piece.kind === 'text')
  assert.equal(label.text, '1000.000')
  assert.equal(label.textHeight, 300)
  assert.equal(label.fontFamily, 'simsun.ttf', '标注文字样式（宋体）的字体随 piece 交给绘制层')

  // 改精度后同一图元立即按新精度重绘。
  api.updateDimStyle('出图', { precision: 1 })
  const updated = dimensionPieces(
    dimension,
    { dimStyles: api.dimStyles().styles, textStyles: api.textStyles().styles },
    { scale: 0.05 },
  )
  assert.equal(updated.find((piece) => piece.kind === 'text').text, '1000.0')

  // 文字：当前文字样式 + 有效字高。
  api.setCurrentTextStyle('Standard')
  api.runCommand('tool:text')
  api.clickWorld([[200, 200]])
  api.runCommandLine('') // 文字高度：接受当前样式默认值
  api.runCommandLine('') // 旋转角度：接受默认 0
  api.runCommandLine('你好')
  const text = api.editor.entities.find((entity) => entity.kind === 'text')
  assert.ok(text, '应创建一个文字图元')
  assert.equal(text.style, 'Standard')
  assert.equal(text.textHeight, 300, '固定高度为 0 时新建文字用 300（历史口径）')

  // 换成固定高度 150 的样式后，新文字用 150。
  api.updateTextStyle('Standard', { height: 150 })
  assert.equal(api.currentStyles().textHeight, 150)
})

test('保存载荷带样式表与当前样式', async () => {
  const { api, savedBodies } = await setup()
  api.setCurrentTextStyle('宋体')
  const result = await api.saveFileAs('styles.dxf')
  assert.equal(result.ok, true)
  const saved = savedBodies.at(-1)
  assert.equal(Array.isArray(saved.dimStyles), true)
  assert.equal(saved.dimStyles.length, 2)
  assert.equal(saved.textStyles.length, 2)
  assert.equal(saved.dimStyleCurrent, '出图')
  assert.equal(saved.textStyleCurrent, '宋体')
  const custom = saved.dimStyles.find((style) => style.name === '出图')
  assert.equal(custom.textHeight, 300)
  assert.equal(custom.textStyle, '宋体')
})

test('样式表只在文档里：旧图保存也写 Standard', async () => {
  const { api, savedBodies } = await setup()
  // 删掉自定义样式 → 保存仍要有 Standard。
  api.deleteDimStyle('出图')
  api.deleteTextStyle('宋体')
  assert.equal((await api.saveFileAs('minimal-styles.dxf')).ok, true)
  const saved = savedBodies.at(-1)
  assert.deepEqual(saved.dimStyles.map((style) => style.name), ['Standard'])
  assert.deepEqual(saved.textStyles.map((style) => style.name), ['Standard'])
  assert.equal(saved.dimStyleCurrent, 'Standard')
  assert.equal(saved.textStyleCurrent, 'Standard')
})
