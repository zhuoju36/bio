/**
 * 注释命令表（P217）单测：7 条命令、页签/分组、点数门槛与禁用原因。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ANNOTATION_POINT_REQUIREMENTS,
  annotationCommandReason,
  createGeoAnnotationCommands,
  geoAnnotationPointCount,
} from '../geo-annotation-commands.js'

const IDS = [
  'cad3d.annotate.dimension',
  'cad3d.annotate.text',
  'cad3d.annotate.leader',
  'cad3d.annotate.level',
  'cad3d.annotate.measure-distance',
  'cad3d.annotate.measure-angle',
  'cad3d.annotate.measure-area',
]

function stateWithPoints(count) {
  return {
    loaded: true,
    busy: false,
    document: {
      objects: Array.from({ length: count }, (_, index) => ({
        kind: 'point',
        id: `pt-${index + 1}`,
        point: [index, 0, 0],
      })),
    },
    selectedIds: [],
  }
}

function build(actions = {}) {
  return createGeoAnnotationCommands({
    getState: () => stateWithPoints(4),
    notify: () => {},
    refreshRibbon: () => {},
    actions,
  })
}

test('注释命令：7 条、注释页、四组、标题/提示完整', () => {
  const commands = build()
  assert.equal(commands.length, 7)
  assert.deepEqual(
    commands.map((command) => command.id),
    IDS,
  )
  for (const command of commands) {
    assert.equal(command.tab, 'annotate')
    assert.ok(['cad3d-annotate-dimension', 'cad3d-annotate-text', 'cad3d-annotate-symbol', 'cad3d-annotate-measure'].includes(command.group))
    assert.equal(typeof command.title, 'string')
    assert.ok(command.title.length > 0)
    assert.equal(typeof command.hint, 'string')
    assert.ok(command.hint.length > 0)
    assert.equal(command.enabled(), true, command.id)
    assert.equal(command.disabledReason(), '', command.id)
  }
  assert.deepEqual(
    commands.filter((command) => command.group === 'cad3d-annotate-symbol').map((command) => command.id),
    ['cad3d.annotate.leader', 'cad3d.annotate.level'],
  )
  assert.equal(commands.filter((command) => command.group === 'cad3d-annotate-measure').length, 3)
})

test('点数门槛：不足时全部禁用且原因带“还差几个点”', () => {
  const state = stateWithPoints(1)
  assert.equal(geoAnnotationPointCount(state), 1)
  for (const id of IDS) {
    const reason = annotationCommandReason(state, id)
    const needed = ANNOTATION_POINT_REQUIREMENTS[id]
    if (needed > 1) {
      assert.equal(typeof reason, 'string', id)
      assert.match(reason, /至少需要/, id)
      assert.match(reason, /当前只有 1 个/, id)
      assert.match(reason, /「点…」/, id)
    } else {
      // 文字/标高只需要 1 个点：1 个点时已可用。
      assert.equal(reason, null, id)
    }
  }
  // 2 个点：尺寸/引线/距离可用；角度/面积还要第 3 个点。
  const two = stateWithPoints(2)
  assert.equal(annotationCommandReason(two, 'cad3d.annotate.dimension'), null)
  assert.equal(annotationCommandReason(two, 'cad3d.annotate.leader'), null)
  assert.equal(annotationCommandReason(two, 'cad3d.annotate.measure-distance'), null)
  assert.match(
    annotationCommandReason(two, 'cad3d.annotate.measure-angle'),
    /测量角度至少需要 3 个点/,
  )
  const three = stateWithPoints(3)
  assert.equal(annotationCommandReason(three, 'cad3d.annotate.measure-angle'), null)
  assert.equal(annotationCommandReason(three, 'cad3d.annotate.measure-area'), null)
  assert.match(
    annotationCommandReason(stateWithPoints(1), 'cad3d.annotate.dimension'),
    /创建线性尺寸至少需要 2 个点/,
  )
})

test('会话门槛：未加载/忙时禁用并透出原文', () => {
  assert.equal(
    annotationCommandReason({ loaded: false, busy: false }, IDS[0]),
    '几何文档尚未加载。',
  )
  assert.equal(
    annotationCommandReason({ loaded: false, busy: false, lastError: '服务端 503' }, IDS[0]),
    '服务端 503',
  )
  assert.equal(
    annotationCommandReason({ loaded: true, busy: true }, IDS[0]),
    '正在执行几何操作，请稍候。',
  )
  assert.match(annotationCommandReason(stateWithPoints(4), 'cad3d.unknown'), /未知的标注命令/)
})

test('命令动作：run 调注入的动作，失败原文 notify 且刷新功能区', async () => {
  const messages = []
  let refreshed = 0
  const commands = createGeoAnnotationCommands({
    getState: () => stateWithPoints(4),
    notify: (message) => messages.push(message),
    refreshRibbon: () => {
      refreshed += 1
    },
    actions: {
      startDimension: () => ({ ok: false, message: '两点不能重合。' }),
      startText: () => ({ ok: true }),
    },
  })
  const dimension = commands.find((command) => command.id === 'cad3d.annotate.dimension')
  const text = commands.find((command) => command.id === 'cad3d.annotate.text')
  await dimension.run()
  await text.run()
  assert.deepEqual(messages, ['两点不能重合。'])
  assert.equal(refreshed, 2)
})
