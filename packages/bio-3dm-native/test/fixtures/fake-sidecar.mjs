#!/usr/bin/env node
/**
 * 测试用假 sidecar：不读 3dm，只按 `FAKE_SIDECAR_MODE` 打印 NDJSON。
 *
 * 为什么用 Node 而不是 shell：`runSidecar` 只要求“一个可执行解释器 + 脚本”，
 * 所以测试里把 `pythonPath` 指向 `process.execPath`、脚本指向本文件，就能在
 * 不装 Python/rhino3dm 的机器上覆盖全部协议分支（坏 JSON/超时/退出码/缺 done）。
 */

const mode = process.env.FAKE_SIDECAR_MODE ?? 'default'

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

const header = {
  type: 'header',
  protocol: 1,
  units: 'mm',
  metersPerUnit: 0.001,
  objectCount: 10,
  layers: [
    {
      id: 'layer-a',
      name: 'A',
      fullPath: 'A',
      parentId: null,
      color: '#FF0000',
      visible: true,
      locked: false,
    },
    {
      id: 'layer-b',
      name: 'B',
      fullPath: 'A::B',
      parentId: 'layer-a',
      color: null,
      visible: false,
      locked: true,
    },
  ],
}

/** 7 个可导入对象（point/line/polyline/arc/spline/circle/mesh）。 */
const objects = [
  {
    type: 'object',
    kind: 'point',
    id: 'p1',
    index: 1,
    layerId: 'layer-a',
    layerIndex: 0,
    name: '顶点',
    color: '#00FF00',
    point: [1000, 2000, 3000],
  },
  {
    type: 'object',
    kind: 'line',
    id: 'l1',
    index: 2,
    layerId: 'layer-b',
    layerIndex: 1,
    visible: false,
    start: [0, 0, 0],
    end: [1000, 0, 0],
  },
  {
    type: 'object',
    kind: 'polyline',
    id: 'pl1',
    index: 3,
    layerId: 'layer-a',
    layerIndex: 0,
    locked: true,
    points: [
      [0, 0, 0],
      [1000, 0, 0],
      [1000, 1000, 0],
    ],
    closed: false,
  },
  {
    type: 'object',
    kind: 'arc',
    id: 'a1',
    index: 4,
    layerId: 'layer-a',
    layerIndex: 0,
    start: [0, 0, 0],
    through: [1000, 1000, 0],
    end: [2000, 0, 0],
  },
  {
    type: 'object',
    kind: 'spline',
    id: 's1',
    index: 5,
    layerId: 'layer-a',
    layerIndex: 0,
    points: [
      [0, 0, 0],
      [0, 1000, 0],
      [1000, 1000, 0],
    ],
    closed: false,
  },
  {
    type: 'object',
    kind: 'circle',
    id: 'c1',
    index: 6,
    layerId: 'layer-b',
    layerIndex: 1,
    center: [0, 0, 0],
    normal: [0, 0, 1],
    radius: 1000,
  },
  {
    type: 'object',
    kind: 'mesh',
    id: 'm1',
    index: 7,
    layerId: 'layer-a',
    layerIndex: 0,
    positions: [0, 0, 0, 1000, 0, 0, 1000, 1000, 0, 0, 1000, 0],
    indices: [0, 1, 2, 0, 2, 3],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
  },
]


/** extrusion 协议的三种形态：闭合封盖、闭合带洞、开放轮廓（Node 侧跳过）。 */
const extrusionHeader = {
  ...header,
  objectCount: 3,
}

const extrusions = [
  {
    type: 'object',
    kind: 'extrusion',
    id: 'x1',
    index: 1,
    layerId: 'layer-a',
    layerIndex: 0,
    name: '挤出体',
    profile: {
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [1000, 0, 0],
        [1000, 1000, 0],
        [0, 1000, 0],
      ],
      closed: true,
    },
    vector: [0, 0, 3000],
    cappedTop: true,
    cappedBottom: true,
    profileCount: 1,
  },
  {
    type: 'object',
    kind: 'extrusion',
    id: 'x2',
    index: 2,
    layerId: 'layer-a',
    layerIndex: 0,
    profile: {
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 500,
    },
    vector: [0, 0, 1000],
    cappedTop: false,
    cappedBottom: false,
    profileCount: 2,
  },
  {
    type: 'object',
    kind: 'extrusion',
    id: 'x3',
    index: 3,
    layerId: 'layer-a',
    layerIndex: 0,
    profile: {
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [1000, 0, 0],
        [1000, 1000, 0],
      ],
      closed: false,
    },
    vector: [0, 0, 1000],
    cappedTop: false,
    cappedBottom: false,
    profileCount: 1,
  },
]

const extrusionDone = {
  type: 'done',
  warnings: [],
  stats: {
    objectCount: 3,
    importedObjects: 3,
    failedObjects: 0,
    skippedByKind: {},
    layerCount: 2,
    unitSystem: 'mm',
    elapsedMs: 8,
    maxRssBytes: 8765432,
  },
}

function emitExtrusions() {
  emit(extrusionHeader)
  for (const object of extrusions) emit(object)
  emit(extrusionDone)
}

const done = {
  type: 'done',
  warnings: [],
  stats: {
    objectCount: 10,
    importedObjects: 7,
    failedObjects: 0,
    skippedByKind: { Brep: 2, Extrusion: 1 },
    layerCount: 2,
    unitSystem: 'mm',
    elapsedMs: 12,
    maxRssBytes: 12345678,
  },
}

function emitDefault() {
  emit(header)
  for (const object of objects) emit(object)
  emit(done)
}

switch (mode) {
  case 'default':
    emitDefault()
    break
  case 'bad-json':
    emit(header)
    process.stdout.write('{"type":"object",\n')
    break
  case 'error-record':
    emit(header)
    emit({ type: 'error', code: 'read-failed', message: '文件不是 3dm' })
    process.exitCode = 2
    break
  case 'stderr-exit':
    emit(header)
    process.stderr.write('boom: cannot read file\n')
    process.exitCode = 3
    break
  case 'no-done':
    emit(header)
    for (const object of objects) emit(object)
    break
  case 'no-header':
    emit(objects[0])
    emit(done)
    break
  case 'done-after':
    emitDefault()
    emit(objects[0])
    break
  case 'non-object-line':
    emit(header)
    emit([])
    break
  case 'unknown-type':
    emit(header)
    emit({ type: 'nope' })
    break
  case 'timeout':
    emit(header)
    // 不退出，等 `runSidecar` 超时强杀；setInterval 保证事件循环不空。
    setInterval(() => {}, 1000)
    break
  case 'extrusion':
    emitExtrusions()
    break
  case 'curve-domains':
    emit(header)
    emit({
      type: 'object',
      kind: 'line',
      index: 1,
      layerId: 'layer-a',
      layerIndex: 0,
      start: [0, 0, 0],
      end: [1, 0, 0],
      // R7：类型自然域是 [0,1]，但源 NURBS 域是 [2,5]。
      sourceDomain: [2, 5],
    })
    emit({
      type: 'object',
      kind: 'polyline',
      index: 2,
      layerId: 'layer-a',
      layerIndex: 0,
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
      ],
      closed: false,
      // 3dm 自然域是 [0,3]；源域是 [0,2]。
      sourceDomain: [0, 2],
    })
    emit({
      type: 'object',
      kind: 'line',
      index: 3,
      layerId: 'layer-a',
      layerIndex: 0,
      start: [0, 1, 0],
      end: [1, 1, 0],
      // 与自然域相同：导入不应写 parameterization。
      sourceDomain: [0, 1],
    })
    emit(done)
    break
  case 'many': {
    emit({
      ...header,
      objectCount: 1201,
    })
    for (let index = 0; index < 1201; index += 1) {
      emit({
        type: 'object',
        kind: 'point',
        index: index + 1,
        layerId: 'layer-a',
        layerIndex: 0,
        point: [index, 0, 0],
      })
    }
    emit({ ...done, stats: { ...done.stats, objectCount: 1201, importedObjects: 1201 } })
    break
  }
  default:
    process.stderr.write(`unknown FAKE_SIDECAR_MODE: ${mode}\n`)
    process.exit(9)
}
