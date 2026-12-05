/**
 * 图纸文件展示口径（P-DWG）：格式识别、大小、只读/截断提示。
 *
 * 这些是对话框/参照管理器/状态栏共用的字符串，散写会漂移；这里锁住口径，
 * DOM 与请求路径由 viewport.smoke.test.js 覆盖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DRAFT_LARGE_FILE_BYTES,
  describeDraftFile,
  describeXrefMeta,
  draftFileFormat,
  draftLoadNotice,
  formatBytes,
  formatCount,
  isDraftFileName,
  openDialogHint,
  parseLayerList,
} from '../client/draft-file.js'

test('格式：只认 .dxf / .dwg（大小写不敏感），其他扩展名返回 null', () => {
  assert.equal(draftFileFormat('a.dwg'), 'dwg')
  assert.equal(draftFileFormat('A.DWG'), 'dwg')
  assert.equal(draftFileFormat('a.dxf'), 'dxf')
  assert.equal(draftFileFormat('a.txt'), null)
  assert.equal(draftFileFormat('dwg'), null)
  assert.equal(draftFileFormat(''), null)
  assert.equal(draftFileFormat(null), null)
  assert.equal(isDraftFileName('参照-1.DWG'), true)
  assert.equal(isDraftFileName('参照-1.pdf'), false)
})

test('大小：B / KB / MB 人类可读', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(2048), '2 KB')
  assert.equal(formatBytes(218_346_050), '208 MB')
  assert.equal(formatBytes(-1), '')
})

test('文件行元信息：DWG 标只读 + 大图纸；DXF 不标只读', () => {
  assert.equal(
    describeDraftFile({
      name: 'TS-1区.dwg',
      format: 'dwg',
      bytes: 218_346_050,
      readOnly: true,
    }),
    'DWG 只读 · 208 MB · 大图纸',
  )
  assert.equal(
    describeDraftFile({ name: 'plan.dxf', format: 'dxf', bytes: 2048, readOnly: false }),
    'DXF · 2 KB',
  )
  assert.equal(describeDraftFile(null), '')
})

test('打开提示：小 DWG 全量块；大 DWG 顶层 + 块按需加载（可关闭）', () => {
  const small = openDialogHint({ name: 'small.dwg', format: 'dwg', bytes: 1024 })
  assert.match(small, /只读/)
  assert.match(small, /全部块定义/)
  assert.match(small, /后台补全全量索引/)
  assert.doesNotMatch(small, /顶层/)

  const large = openDialogHint({
    name: 'big.dwg',
    format: 'dwg',
    bytes: DRAFT_LARGE_FILE_BYTES + 1,
  })
  assert.match(large, /100 MB/)
  assert.match(large, /顶层图元与块名清单/)
  assert.match(large, /按需加载/)
  assert.match(large, /blocksMode:"all"/)
  assert.match(large, /20 秒/)

  assert.match(openDialogHint({ name: 'plan.dxf', format: 'dxf' }), /DXF 可编辑/)
})

test('图层输入：逗号/中文逗号/分号分隔，去空白去重，保留名字里的空格', () => {
  assert.deepEqual(parseLayerList(' Part , 0，Part；梁 '), ['Part', '0', '梁'])
  assert.deepEqual(parseLayerList(''), [])
  assert.deepEqual(parseLayerList(null), [])
  assert.deepEqual(parseLayerList('Part 1, Part 2'), ['Part 1', 'Part 2'])
})

test('截断提示：有 truncated 才出现，带 emitted/total/上限', () => {
  assert.equal(draftLoadNotice(null), null)
  assert.equal(draftLoadNotice({ truncated: false }), null)
  const notice = draftLoadNotice({
    truncated: true,
    emittedEntities: 197_212,
    totalEntities: 3_559_845,
    maxEntities: 200_000,
  })
  assert.match(notice, /197,212 \/ 3,559,845/)
  assert.match(notice, /上限 200,000/)
  assert.match(notice, /按图层重新打开/)
})

test('参照行元信息：DWG 只读 + 截断；缺失优先显示"文件缺失"', () => {
  assert.equal(
    describeXrefMeta({
      name: '参照.dwg',
      format: 'dwg',
      readOnly: true,
      entityCount: 13_488,
      emittedEntities: 197_212,
      truncated: true,
      totalEntities: 3_559_845,
    }),
    'DWG 只读 · 197,212 个图元 · 共 3,559,845（已截断）',
  )
  assert.equal(
    describeXrefMeta({ name: 'x.dxf', format: 'dxf', entityCount: 12 }),
    'DXF · 12 个图元',
  )
  assert.equal(describeXrefMeta({ name: 'x.dwg', missing: true }), '文件缺失')
  assert.equal(formatCount(3_559_845), '3,559,845')
})
