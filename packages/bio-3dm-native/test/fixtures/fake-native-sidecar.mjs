#!/usr/bin/env node
/**
 * 测试用的假「原生 3dm sidecar 可执行文件」。
 *
 * 为什么用 Node 脚本冒充二进制：`runNative3dmSidecar` 只要求“一个可执行文件 +
 * 一个路径参数”，把脚本 chmod +x 后 spawn（shell:false）就能在没有 OpenNURBS
 * 构建的机器上覆盖发现、spawn、协议、超时、退出码全部分支。真实 C++ 二进制
 * 的集成测试在 `native.integration.test.ts`（没构建时 skip）。
 *
 * 模式由 `FAKE_NATIVE_BIN_MODE` 控制；默认输出一份最小合法 NDJSON。
 */

import { readFileSync } from 'node:fs'
import process from 'node:process'

const mode = process.env.FAKE_NATIVE_BIN_MODE ?? 'default'
// argv[1] 是 3dm 路径：把它放进 warning，测试就能断言“路径含空格/Unicode 时
// 也没有被 shell 或引号处理坏”。
const filePath = process.argv[2] ?? ''

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

if (mode === 'stderr-exit') {
  process.stderr.write('boom: 假二进制故意失败\n')
  process.exit(3)
}

if (mode === 'crash') {
  // 先输出 header 再异常退出：模拟“解析中途崩溃”。
  emit({
    type: 'header',
    protocol: 1,
    units: 'm',
    metersPerUnit: 1,
    objectCount: 1,
    layers: [],
  })
  process.exit(7)
}

if (mode === 'brep-topology') {
  // M1-B2：一条带完整 topology 的 Brep 行（夹具来自 geom-rs 的真实 golden
  // fixture），用于覆盖“导入直接落成文档 brep、不调用 OCCT”的路径。
  const fixture = JSON.parse(
    readFileSync(new URL('./brep-topology.json', import.meta.url), 'utf8'),
  )
  emit({
    type: 'header',
    protocol: 1,
    units: 'm',
    metersPerUnit: 1,
    objectCount: 1,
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
    ],
  })
  emit({ ...fixture, layerId: 'layer-a', layerIndex: 0, index: 1 })
  emit({
    type: 'done',
    warnings: [],
    stats: {
      objectCount: 1,
      importedObjects: 1,
      failedObjects: 0,
      skippedByKind: {},
      layerCount: 1,
      unitSystem: 'm',
      elapsedMs: 1,
      maxRssBytes: 1024,
      brepsEmitted: 1,
      brepsFaces: 10,
      brepsLimited: 0,
      brepsFailed: 0,
      brepsTopology: 1,
    },
  })
} else if (mode === 'typed-curves') {
  // R3：顶层六种曲线（line/polyline/arc/circle/ellipse/spline），验证 native
  // 导入把 sidecar 的 typed 输出直接映射成文档类型化曲线（不再先转 NURBS）。
  emit({
    type: 'header',
    protocol: 1,
    units: 'mm',
    metersPerUnit: 0.001,
    objectCount: 6,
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
    ],
  })
  const objects = [
    { kind: 'line', start: [0, 0, 0], end: [1000, 0, 0] },
    { kind: 'polyline', points: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0]], closed: false },
    {
      kind: 'arc',
      start: [1000, 0, 0],
      through: [707.1067811865476, 707.1067811865476, 0],
      end: [0, 1000, 0],
    },
    { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2000 },
    {
      kind: 'ellipse',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      xAxis: [1, 0, 0],
      majorRadius: 3000,
      minorRadius: 2000,
      startAngle: 0,
      endAngle: Math.PI * 2,
    },
    { kind: 'spline', points: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0]], closed: false },
  ]
  objects.forEach((object, index) => {
    emit({
      type: 'object',
      ...object,
      id: `c${index + 1}`,
      index: index + 1,
      layerId: 'layer-a',
      layerIndex: 0,
    })
  })
  emit({
    type: 'done',
    warnings: [],
    stats: {
      objectCount: 6,
      importedObjects: 6,
      failedObjects: 0,
      skippedByKind: {},
      layerCount: 1,
      unitSystem: 'mm',
      elapsedMs: 1,
      maxRssBytes: 1024,
      brepsEmitted: 0,
      brepsFaces: 0,
      brepsLimited: 0,
      brepsFailed: 0,
    },
  })
} else if (mode === 'brep-typed') {
  // R3：同一份 Brep 夹具，曲线带 curveType/typedCurve、edge 带 typedDomain。
  const fixture = JSON.parse(
    readFileSync(new URL('./brep-typed.json', import.meta.url), 'utf8'),
  )
  emit({
    type: 'header',
    protocol: 1,
    units: 'm',
    metersPerUnit: 1,
    objectCount: 1,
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
    ],
  })
  emit({ ...fixture, layerId: 'layer-a', layerIndex: 0, index: 1 })
  emit({
    type: 'done',
    warnings: [],
    stats: {
      objectCount: 1,
      importedObjects: 1,
      failedObjects: 0,
      skippedByKind: {},
      layerCount: 1,
      unitSystem: 'm',
      elapsedMs: 1,
      maxRssBytes: 1024,
      brepsEmitted: 1,
      brepsFaces: 10,
      brepsLimited: 0,
      brepsFailed: 0,
      brepsTopology: 1,
    },
  })
} else if (mode === 'brep') {
  // P330：一条 kind:'brep' 记录 + done 统计；faces 结构只需非空（真实转换由
  // 测试注入的 fake importer 完成）。
  emit({
    type: 'header',
    protocol: 1,
    units: 'm',
    metersPerUnit: 1,
    objectCount: 2,
    layers: [],
  })
  emit({
    type: 'object',
    kind: 'brep',
    id: 'brep-1',
    index: 1,
    layerId: 'layer-a',
    layerIndex: 0,
    name: '叠层',
    faces: [
      {
        surface: { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        orientation: 'forward',
        // faces-only 没有 topology 的 vertices/edges，端点由 trim.start/end 提供；
        // 用 4 条闭合的 1 次 NURBS 边，既能通过环闭合校验，也给包围盒可定位点。
        loops: [
          {
            kind: 'outer',
            trims: [
              [0, 0, 0],
              [1, 0, 0],
              [1, 1, 0],
              [0, 1, 0],
            ].map((start, index, corners) => {
              const end = corners[(index + 1) % corners.length]
              return {
                edge3d: {
                  kind: 'bspline',
                  degree: 1,
                  poles: [start, end],
                  knots: [0, 1],
                  multiplicities: [2, 2],
                  domain: [0, 1],
                  reversed: false,
                },
                start,
                end,
                tolerance: 1e-6,
              }
            }),
          },
        ],
      },
    ],
    warnings: [],
  })
  emit({
    type: 'done',
    warnings: [],
    stats: {
      objectCount: 2,
      importedObjects: 1,
      failedObjects: 0,
      skippedByKind: { Brep: 1 },
      layerCount: 0,
      unitSystem: 'm',
      elapsedMs: 1,
      maxRssBytes: 1024,
      brepsEmitted: 1,
      brepsFaces: 1,
      brepsLimited: 1,
      brepsFailed: 0,
    },
  })
} else if (mode === 'timeout') {
  // 不退出，等待 Node 客户端超时后 SIGKILL。
  setInterval(() => {}, 1000)
} else if (mode === 'bad-json') {
  process.stdout.write('{"type":"header",\n')
} else if (mode === 'error-record') {
  emit({ type: 'error', code: 'read-failed', message: '假二进制：不是 3dm 文件' })
  process.exit(2)
} else {
  emit({
    type: 'header',
    protocol: 1,
    units: 'm',
    metersPerUnit: 1,
    objectCount: 1,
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
    ],
  })
  emit({
    type: 'object',
    kind: 'point',
    id: 'p1',
    index: 1,
    layerId: 'layer-a',
    layerIndex: 0,
    name: '点',
    point: [1, 2, 3],
  })
  emit({
    type: 'done',
    warnings: [`argv:${filePath}`],
    stats: {
      objectCount: 1,
      importedObjects: 1,
      failedObjects: 0,
      skippedByKind: {},
      layerCount: 1,
      unitSystem: 'm',
      elapsedMs: 1,
      maxRssBytes: 1024,
    },
  })
}
