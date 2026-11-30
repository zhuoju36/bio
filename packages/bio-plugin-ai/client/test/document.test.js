/**
 * 文档 diff：P273 的“简要结果”只允许来自轮前/轮后文档事实。
 *
 * 钉住：
 *  - 三种快照形状（cad3d 调试钩子 / 宿主门面 / 二维图纸）都能归一化；
 *  - 创建/修改/删除按对象类型统计，图层并入同一句；
 *  - 数量顺序稳定（数量降序 + 标签排序），文案逐字固定；
 *  - 读不到文档时返回 null / “本轮未修改文档”，绝不编造。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  diffDocumentSnapshots,
  formatDiffSummary,
  formatDocumentBrief,
  normalizeDocumentSnapshot,
  readDocumentSnapshot,
  resolveDocumentSource,
} from '../document.js'

const geoState = (objects, layers, depth = 0) => ({
  document: { objects, layers },
  history: { depth, canUndo: depth > 0, canRedo: false },
})

test('normalizeDocumentSnapshot：cad3d / 门面 / 二维三种形状都能读', () => {
  const geo = normalizeDocumentSnapshot(
    geoState([{ id: 'pt-1', kind: 'point', point: [0, 0, 0] }], [{ id: 'ly-1', name: '默认图层' }], 3),
  )
  assert.equal(geo.count, 1)
  assert.equal(geo.objects.get('pt-1').kind, 'point')
  assert.equal(geo.layers.size, 1)
  assert.equal(geo.history.depth, 3)
  assert.equal(geo.history.canUndo, true)

  const facade = normalizeDocumentSnapshot({
    objects: [{ id: 'cv-1', kind: 'line' }],
    layers: [],
    history: { depth: 1, canUndo: true },
  })
  assert.equal(facade.count, 1)
  assert.equal(facade.objects.get('cv-1').kind, 'line')

  const draft = normalizeDocumentSnapshot({
    editor: {
      entities: [{ id: 7, kind: 'circle', points: [0, 0, 1], layer: 'L1' }],
      layers: [{ id: 'L1', name: 'L1' }],
    },
  })
  assert.equal(draft.count, 1)
  assert.equal(draft.objects.get('7').kind, 'circle')

  assert.equal(normalizeDocumentSnapshot(null), null)
  assert.equal(normalizeDocumentSnapshot({}), null)
  assert.equal(readDocumentSnapshot(undefined), null)
})

test('diffDocumentSnapshots + formatDiffSummary：需求示例逐字一致', () => {
  const before = normalizeDocumentSnapshot(
    geoState(
      [
        { id: 'pt-1', kind: 'point', point: [0, 0, 0] },
        { id: 'cv-1', kind: 'circle', center: [5, 0, 0], radius: 1 },
      ],
      [{ id: 'ly-1', name: '默认图层', color: '#fff' }],
      2,
    ),
  )
  const after = normalizeDocumentSnapshot(
    geoState(
      [
        { id: 'pt-1', kind: 'point', point: [0, 0, 0] },
        { id: 'pt-2', kind: 'point', point: [1, 0, 0] },
        { id: 'pt-3', kind: 'point', point: [2, 0, 0] },
        { id: 'cv-2', kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
      ],
      [{ id: 'ly-1', name: '默认图层', color: '#ff0000' }],
      6,
    ),
  )
  const diff = diffDocumentSnapshots(before, after)
  assert.equal(diff.changed, 5)
  assert.equal(diff.created.get('point'), 2)
  assert.equal(diff.created.get('line'), 1)
  assert.equal(diff.modified.get('layer'), 1)
  assert.equal(diff.deleted.get('circle'), 1)
  assert.equal(
    formatDiffSummary(diff),
    '已创建：点 2、直线 1；已修改：图层 1；已删除：圆 1；可用 undo 撤销。',
  )
})

test('formatDiffSummary：无变化 / 无 undo / 只有一类时文案正确', () => {
  assert.equal(formatDiffSummary(null), '本轮未修改文档。')
  const same = diffDocumentSnapshots(
    normalizeDocumentSnapshot(geoState([], [], 1)),
    normalizeDocumentSnapshot(geoState([], [], 1)),
  )
  assert.equal(same.changed, 0)
  assert.equal(formatDiffSummary(same), '本轮未修改文档。')

  const created = diffDocumentSnapshots(
    normalizeDocumentSnapshot(geoState([], [], 0)),
    normalizeDocumentSnapshot(geoState([{ id: 'pt-1', kind: 'point' }], [], 0)),
  )
  assert.equal(formatDiffSummary(created), '已创建：点 1。', '没有 undo 时不承诺可撤销')
})

test('resolveDocumentSource / formatDocumentBrief：优先门面，摘要只给数量不给 id', () => {
  const facade = { state: () => geoState([], [], 0) }
  const global = { __cad3dGeo: { state: () => geoState([], [], 0) } }
  assert.equal(resolveDocumentSource({ document: facade }, global), facade)
  assert.equal(resolveDocumentSource({}, global), global.__cad3dGeo)
  assert.equal(resolveDocumentSource({}, {}), undefined)

  const snapshot = normalizeDocumentSnapshot(
    geoState(
      [
        { id: 'pt-1', kind: 'point' },
        { id: 'pt-2', kind: 'point' },
        { id: 'cv-1', kind: 'line' },
      ],
      [{ id: 'ly-1' }, { id: 'ly-2' }],
      0,
    ),
  )
  const brief = formatDocumentBrief(snapshot)
  assert.match(brief, /对象 3/)
  assert.match(brief, /点 2/)
  assert.match(brief, /直线 1/)
  assert.match(brief, /图层 2/)
  assert.doesNotMatch(brief, /pt-1|cv-1|ly-1/, '摘要不贴对象 id')
  assert.equal(formatDocumentBrief(null), '')
})
