/**
 * 样式表（标注 / 文字）契约测试：解析降级、默认 Standard、保存载荷与引用回退。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createDocumentFromRaw,
  createDraftService,
  createMemoryBackend,
  normalizeStyleReferences,
} from './document.ts'
import {
  STANDARD_DIM_STYLE,
  STANDARD_TEXT_STYLE,
  type DraftBackend,
  type DraftEntity,
  type DraftSaveInput,
} from './types.ts'

function rawDrawing(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'dxf',
    layers: ['0'],
    entities: [],
    bbox: null,
    skipped: 0,
    ...overrides,
  }
}

test('无样式表的旧图：补内置 Standard，当前样式回退 Standard', () => {
  const document = createDocumentFromRaw(rawDrawing())
  assert.equal(document.dimStyles.length, 1)
  assert.equal(document.dimStyles[0]?.name, 'Standard')
  assert.equal(document.textStyles.length, 1)
  assert.equal(document.textStyles[0]?.name, 'Standard')
  assert.equal(document.dimStyleCurrent, 'Standard')
  assert.equal(document.textStyleCurrent, 'Standard')
  // 内置值必须是完整参数（UI 不应显示 undefined）。
  assert.equal(document.dimStyles[0]?.precision, STANDARD_DIM_STYLE.precision)
  assert.equal(document.textStyles[0]?.widthFactor, STANDARD_TEXT_STYLE.widthFactor)
})

test('样式表解析：保留自定义/中文名，当前样式用表里的原名', () => {
  const document = createDocumentFromRaw(
    rawDrawing({
      dimStyles: [
        {
          name: '标注样式一',
          textHeight: 30,
          arrowSize: 20,
          extensionOffset: 5,
          extensionExtend: 10,
          dimLineGap: 3,
          precision: 9,
          scale: 0,
          textStyle: '中文文字',
          color: '#FF0000',
        },
      ],
      textStyles: [{ name: '中文文字', fontFamily: 'simsun.ttf', widthFactor: 0.8 }],
      dimStyleCurrent: '标注样式一',
      textStyleCurrent: 'standard',
    }),
  )
  assert.deepEqual(
    document.dimStyles.map((style) => style.name),
    ['Standard', '标注样式一'],
    '缺 Standard 时补在最前（界面里 Standard 永远排第一）',
  )
  const custom = document.dimStyles.find((entry) => entry.name === '标注样式一')!
  assert.equal(custom.precision, 6, '精度夹到 0–6')
  assert.equal(custom.scale, 1, '非法比例回退 1')
  assert.equal(custom.color, '#ff0000')
  assert.equal(document.dimStyleCurrent, '标注样式一')
  // `standard`（小写）应匹配到表里的 `Standard` 原名。
  assert.equal(document.textStyleCurrent, 'Standard')
  const customText = document.textStyles.find((entry) => entry.name === '中文文字')
  assert.equal(customText?.widthFactor, 0.8)
})

test('样式表解析：坏条目单丢、坏字段单回退，不抛异常', () => {
  const document = createDocumentFromRaw(
    rawDrawing({
      dimStyles: [
        null,
        { name: '' },
        { name: 'A', textHeight: Number.NaN, precision: -4 },
        { name: 'a', textHeight: 99 },
      ],
      textStyles: [{ name: 'B', oblique: '斜', height: -5 }],
      dimStyleCurrent: '并不存在',
    }),
  )
  // 重名（不区分大小写）只保留第一条；坏项丢弃；Standard 补上。
  assert.deepEqual(
    document.dimStyles.map((style) => style.name),
    ['Standard', 'A'],
  )
  const style = document.dimStyles.find((entry) => entry.name === 'A')!
  assert.equal(style.textHeight, STANDARD_DIM_STYLE.textHeight)
  assert.equal(style.precision, 0)
  assert.ok(document.textStyles.some((entry) => entry.name === 'B'))
  assert.equal(document.textStyles.find((entry) => entry.name === 'B')?.height, 0)
  assert.equal(
    document.textStyles.find((entry) => entry.name === 'B')?.oblique,
    0,
    '非数字倾斜角回退 0',
  )
  assert.equal(document.dimStyleCurrent, 'Standard')
})

/** 捕获写出 JSON 的假后端。 */
function capturingBackend(): { backend: DraftBackend; written: () => Record<string, unknown> } {
  let json = '{}'
  return {
    backend: {
      name: 'capture',
      version: '0',
      read: () => JSON.stringify(rawDrawing()),
      write: (input) => {
        json = input
        return new Uint8Array([1])
      },
    },
    written: () => JSON.parse(json) as Record<string, unknown>,
  }
}

const DIMENSION: DraftEntity = {
  kind: 'dimension',
  rawType: 'DIMENSION',
  layer: '标注',
  points: [],
  points3d: [0, 0, 0, 100, 0, 0, 0, 50, 0],
  dimType: 'linear',
  measurement: 100,
  style: '标注样式一',
}

test('保存载荷：样式表/当前样式原样交给后端', async () => {
  const capture = capturingBackend()
  const service = createDraftService(capture.backend)
  await service.save({
    layers: ['标注'],
    entities: [DIMENSION],
    dimStyles: [{ ...STANDARD_DIM_STYLE, name: '标注样式一', textHeight: 30 }],
    textStyles: [STANDARD_TEXT_STYLE],
    dimStyleCurrent: '标注样式一',
    textStyleCurrent: 'Standard',
  })
  const payload = capture.written()
  assert.equal((payload['dimStyles'] as unknown[]).length, 2, '缺 Standard 时保存载荷补上')
  assert.equal((payload['textStyles'] as unknown[]).length, 1)
  assert.equal(payload['dimStyleCurrent'], '标注样式一')
  assert.equal(payload['textStyleCurrent'], 'Standard')
  const entities = payload['entities'] as Record<string, unknown>[]
  assert.equal(entities[0]?.['style'], '标注样式一')
  assert.equal(entities[0]?.['textHeight'], undefined)
})

test('保存校验：悬空样式引用回退 Standard 并给出 warning', () => {
  const entities: DraftEntity[] = [
    { ...DIMENSION, style: '已被删除的标注样式' },
    {
      kind: 'text',
      rawType: 'TEXT',
      layer: '标注',
      points: [0, 0],
      text: '你好',
      style: '已被删除的文字样式',
      textHeight: 300,
    },
    { kind: 'line', rawType: 'LINE', layer: '0', points: [0, 0, 1, 1] },
  ]
  const { input, warnings } = normalizeStyleReferences({
    layers: ['0'],
    entities,
    dimStyles: [STANDARD_DIM_STYLE],
    textStyles: [STANDARD_TEXT_STYLE],
  })
  assert.equal(warnings.length, 2)
  assert.equal(warnings[0]?.kind, 'dimension')
  assert.equal(warnings[0]?.style, '已被删除的标注样式')
  assert.equal(warnings[0]?.fallback, 'Standard')
  assert.match(warnings[0]?.message ?? '', /回退为 Standard/)
  assert.equal(warnings[1]?.kind, 'text')
  assert.equal(input.entities[0]?.style, 'Standard')
  assert.equal(input.entities[1]?.style, 'Standard')
  // 不相关图元不受影响，且警告不会篡改其它字段。
  assert.equal(input.entities[2]?.style, undefined)
  assert.equal(input.entities[1]?.textHeight, 300)
})

test('保存校验：标注样式引用不存在的文字样式 → 回退 Standard 并 warning', () => {
  const { input, warnings } = normalizeStyleReferences({
    layers: ['0'],
    entities: [],
    dimStyles: [{ ...STANDARD_DIM_STYLE, name: '出图', textStyle: '已删除字体' }],
    textStyles: [STANDARD_TEXT_STYLE],
    dimStyleCurrent: '出图',
  })
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0]?.kind, 'dimension-style')
  assert.equal(warnings[0]?.style, '已删除字体')
  assert.match(warnings[0]?.message ?? '', /文字样式「已删除字体」不存在/)
  assert.equal(input.dimStyles[0]?.textStyle, 'Standard')
})

test('保存校验：未声明的当前样式回退 Standard', () => {
  const { input } = normalizeStyleReferences({
    layers: ['0'],
    entities: [],
    dimStyles: [STANDARD_DIM_STYLE],
    textStyles: [STANDARD_TEXT_STYLE],
    dimStyleCurrent: '不存在',
    textStyleCurrent: '也不存在',
  })
  assert.equal(input.dimStyleCurrent, 'Standard')
  assert.equal(input.textStyleCurrent, 'Standard')
})

test('内存后端也能带样式表（UI 联调路径）', async () => {
  const backend = createMemoryBackend({
    entities: [],
    dimStyles: [{ ...STANDARD_DIM_STYLE, name: '出图', textHeight: 25 }],
    textStyles: [{ ...STANDARD_TEXT_STYLE, name: '宋体', fontFamily: 'simsun.ttf' }],
    dimStyleCurrent: '出图',
    textStyleCurrent: '宋体',
  })
  const document = createDocumentFromRaw(JSON.parse(backend.read(new Uint8Array(), 'dxf')))
  assert.equal(document.dimStyles.length, 2)
  assert.equal(document.dimStyleCurrent, '出图')
  assert.equal(document.textStyleCurrent, '宋体')
})

test('保存输入不含样式表时写出内置 Standard', async () => {
  const capture = capturingBackend()
  const service = createDraftService(capture.backend)
  const input: DraftSaveInput = {
    layers: ['0'],
    entities: [{ kind: 'line', rawType: 'LINE', layer: '0', points: [0, 0, 1, 1] }],
  }
  await service.save(input)
  const payload = capture.written()
  assert.equal((payload['dimStyles'] as unknown[]).length, 1)
  assert.equal((payload['textStyles'] as unknown[]).length, 1)
  assert.equal(payload['dimStyleCurrent'], 'Standard')
  assert.equal(payload['textStyleCurrent'], 'Standard')
})
