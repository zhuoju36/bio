/**
 * 原生文件对话框参数构造测试（M3）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FILE_DIALOG_CHANNELS,
  acceptExtensions,
  baseNameOf,
  buildOpenDialogOptions,
  buildOpenDirectoryDialogOptions,
  buildSaveDialogOptions,
  extensionOfName,
} from './file-dialog.ts'

test('channel 名稳定（preload 与 main 共用）', () => {
  assert.deepEqual(FILE_DIALOG_CHANNELS, {
    open: 'bio:file-dialog:open',
    save: 'bio:file-dialog:save',
    openDirectory: 'bio:file-dialog:open-directory',
  })
})

test('acceptExtensions：点号 / 通配 / MIME / 数组，去重并忽略畸形 token', () => {
  assert.deepEqual(acceptExtensions('.json,.JSON,*.dxf'), ['json', 'dxf'])
  assert.deepEqual(acceptExtensions(['.3dm']), ['3dm'])
  assert.deepEqual(acceptExtensions('application/json,text/csv'), ['json', 'csv'])
  assert.deepEqual(acceptExtensions('.json,../../evil,.dxf,bad ext,dot.'), ['json', 'dxf'])
  assert.deepEqual(acceptExtensions('*'), [])
  assert.deepEqual(acceptExtensions(undefined), [])
  assert.deepEqual(acceptExtensions({}), [])
})

test('baseNameOf / extensionOfName：拒绝路径穿越，处理 Windows 分隔符', () => {
  assert.equal(baseNameOf('../x/model.bio.json'), 'model.bio.json')
  assert.equal(baseNameOf('C:\\dir\\model.dxf'), 'model.dxf')
  assert.equal(baseNameOf('  '), '')
  assert.equal(extensionOfName('model.bio.json'), 'json')
  assert.equal(extensionOfName('.hidden'), '')
  assert.equal(extensionOfName('noext'), '')
})

test('open：标题清洗、默认值、过滤器', () => {
  assert.deepEqual(buildOpenDialogOptions(undefined), {
    title: '选择文件',
    properties: ['openFile'],
  })
  const options = buildOpenDialogOptions({
    title: ' 打开项目\u0000 ',
    accept: '.json,.dxf',
    defaultPath: '/tmp/a',
  })
  assert.equal(options.title, '打开项目')
  assert.deepEqual(options.filters, [{ name: '支持的文件', extensions: ['json', 'dxf'] }])
  assert.equal(options.defaultPath, '/tmp/a')
  // 超长标题被截断，defaultPath 不会接受非字符串。
  assert.equal(buildOpenDialogOptions({ title: 'x'.repeat(500) }).title.length, 200)
  assert.equal(buildOpenDialogOptions({ defaultPath: 123 }).defaultPath, undefined)
})

test('openDirectory：目录 + 创建目录属性', () => {
  const options = buildOpenDirectoryDialogOptions({ title: '选目录' })
  assert.equal(options.title, '选目录')
  assert.deepEqual(options.properties, ['openDirectory', 'createDirectory'])
})

test('save：建议名只留 basename、补扩展名、过滤器含 MIME 映射', () => {
  assert.deepEqual(buildSaveDialogOptions({}), {
    title: '保存文件',
    properties: ['createDirectory', 'showOverwriteConfirmation'],
    defaultPath: 'export.bin',
  })
  const fromName = buildSaveDialogOptions({
    suggestedName: '../evil/model.bio.json',
    mime: 'application/json',
  })
  assert.equal(fromName.defaultPath, 'model.bio.json')
  assert.deepEqual(fromName.filters, [{ name: '支持的文件', extensions: ['json'] }])
  const fromMime = buildSaveDialogOptions({ suggestedName: 'export', mime: 'text/csv' })
  assert.equal(fromMime.defaultPath, 'export.csv')
  assert.deepEqual(fromMime.filters, [{ name: '支持的文件', extensions: ['csv'] }])
  // 没有扩展名也没有可识别 MIME：不编造扩展名。
  assert.equal(buildSaveDialogOptions({ suggestedName: 'model' }).defaultPath, 'model')
})
