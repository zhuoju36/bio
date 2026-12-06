#!/usr/bin/env node
/**
 * 测试用的假 `draft-sidecar`：只按 v1 协议吐 NDJSON，不做任何解析。
 *
 * 行为由环境变量 `BIO_DRAFT_MOCK_MODE` 选择：
 *
 *   ok          完整合法输出（header / entity / block / xref / layout / done）
 *   bad-protocol header 的 protocol = 2（版本不匹配）
 *   malformed   header 之后吐一行非 JSON
 *   fail        往 stderr 写一段错误后 exit 1
 *   timeout     吐完 header 就挂着（测超时 / 取消）
 *   no-done     吐 header + entity 后 exit 0（输出被截断）
 *   bad-done    done.entities 与实际 entity 行数不一致
 *   noise       往 stderr 写诊断行（stderr 回调测试）
 *   truncated   截断输出（warning + done.truncated=true + 大 totalEntities）；
 *               带 --stats 时同时写一行 stats（统计/峰值内存回调测试）
 *   groups      输出 group 行（成员是实体句柄）与 done.groups
 *   bad-groups  done.groups 与实际 group 行数不一致（协议自检）
 *   blocks-load 按 --block-names 过滤块定义（按需加载测试）
 *
 * 环境变量 `BIO_DRAFT_MOCK_ARGV` 指向一个文件时，把 argv 写成 JSON 数组，
 * 用于断言 `--max-entities` / `--layers` / `--stats` 这些参数确实透传了。
 * 它**不读** argv 里的输入文件（并不断言文件存在）：后端测试只关心协议。
 */

import { writeFileSync } from 'node:fs'

const mode = process.env.BIO_DRAFT_MOCK_MODE ?? 'ok'
const argvFile = process.env.BIO_DRAFT_MOCK_ARGV
if (typeof argvFile === 'string' && argvFile !== '') {
  writeFileSync(argvFile, JSON.stringify(process.argv.slice(2)), 'utf8')
}
const argv = process.argv.slice(2)
const wantStats = argv.includes('--stats')
const flagValue = (flag) => {
  const index = argv.indexOf(flag)
  return index >= 0 ? argv[index + 1] : undefined
}
const wantBlockNames = (() => {
  const value = flagValue('--block-names')
  if (typeof value !== 'string' || value === '') return null
  return value.split(',').map((name) => name.trim().toLowerCase()).filter((name) => name !== '')
})()
const writeStats = () => {
  if (!wantStats) return
  process.stderr.write(
    JSON.stringify({
      type: 'stats',
      readMs: 210,
      parseMs: 21206,
      totalMs: 27710,
      outputBytes: 46560270,
      peakRssBytes: 4038893568,
      entities: 13488,
      blockEntities: 183724,
      emittedEntities: 197212,
      totalEntities: 3559845,
      skipped: 72,
      truncated: true,
      blocks: 354,
      xrefs: 0,
      layers: 25,
    }) + '\n',
  )
}

const write = (value) => process.stdout.write(JSON.stringify(value) + '\n')

const header = {
  type: 'header',
  protocol: 1,
  format: 'dwg',
  version: 'AC1032',
  units: 6,
  layers: [
    { name: '0', color: '#ffffff', aci: 7, visible: true, locked: false },
    { name: '梁', color: '#ff0000', aci: 1, visible: true, locked: false },
  ],
  counts: { entities: 3, blocks: 1, xrefs: 1 },
  // 样式表（协议加法）：sidecar 只转达 acadrust 读出的 DIMSTYLE / STYLE。
  dimStyles: [
    {
      name: 'Standard',
      textHeight: 2.5,
      arrowSize: 2.5,
      extensionOffset: 0.625,
      extensionExtend: 1.25,
      dimLineGap: 0.625,
      precision: 2,
      scale: 1,
      textStyle: 'Standard',
    },
    {
      name: '出图',
      textHeight: 300,
      arrowSize: 200,
      extensionOffset: 100,
      extensionExtend: 200,
      dimLineGap: 80,
      precision: 3,
      scale: 1,
      textStyle: '宋体',
      color: '#ff0000',
    },
  ],
  textStyles: [
    { name: 'Standard', fontFamily: 'txt', height: 0, widthFactor: 1, oblique: 0 },
    {
      name: '宋体',
      fontFamily: 'simsun.ttf',
      height: 0,
      widthFactor: 0.8,
      oblique: 0.1,
    },
  ],
  dimStyleCurrent: '出图',
  textStyleCurrent: '宋体',
}

const entities = [
  {
    type: 'entity',
    handle: 10,
    kind: 'line',
    raw_type: 'LINE',
    layer: '梁',
    points: [0, 0, 10, 0],
    points3d: [0, 0, 0, 10, 0, 0],
  },
  {
    type: 'entity',
    handle: 11,
    kind: 'circle',
    raw_type: 'CIRCLE',
    layer: '0',
    points: [5, 5, 2],
    elevation: 0,
  },
  {
    type: 'entity',
    handle: 12,
    kind: 'text',
    raw_type: 'TEXT',
    layer: '梁',
    points: [1, 2],
    text: '你好',
  },
]

const block = {
  type: 'block',
  name: 'B1',
  basePoint: [1, 2, 0],
  description: '测试块',
  entities: [
    { kind: 'line', raw_type: 'LINE', layer: '梁', points: [0, 0, 5, 0], handle: 20 },
  ],
}

const xref = {
  type: 'xref',
  name: 'XREF1',
  path: 'x.dwg',
  insertPoint: [0, 0, 0],
  unloaded: false,
}

const layout = { type: 'layout', name: 'Sheet1', tabOrder: 0, paperWidth: 420, paperHeight: 297 }

const done = {
  type: 'done',
  entities: 3,
  blockEntities: 1,
  blockEntitiesSkipped: 0,
  emittedEntities: 4,
  totalEntities: 3,
  skipped: 0,
  truncated: false,
  blocks: 1,
  blockNames: [
    { name: 'B1', entityCount: 1, referenced: true, emitted: true },
  ],
  xrefs: 1,
  layers: 2,
  groups: 0,
  bbox: [0, 0, 10, 5],
  elapsedMs: 12,
  parseMs: 10,
}

/** 2D-B：块名清单（含未输出项），供 --block-names / top-level 测试。 */
const catalog = [
  { name: 'B1', entityCount: 1, referenced: true, emitted: false },
  { name: 'B2', entityCount: 2, referenced: false, emitted: false },
]

switch (mode) {
  case 'bad-protocol':
    write({ ...header, protocol: 2 })
    process.exit(0)
  case 'fail':
    write(header)
    process.stderr.write('内核炸了：模拟 stderr 诊断\n')
    process.exit(1)
  case 'timeout':
    write(header)
    // 保持进程存活，等后端 kill
    setInterval(() => {}, 1000)
    break
  case 'no-done':
    write(header)
    for (const entity of entities) write(entity)
    process.exit(0)
  case 'bad-done':
    write(header)
    for (const entity of entities) write(entity)
    write({ ...done, entities: 99 })
    process.exit(0)
  case 'groups':
    write(header)
    for (const entity of entities) write(entity)
    write(block)
    write({ type: 'group', name: 'GRP_A', description: '测试编组', handles: [10, 12] })
    write({
      ...done,
      groups: 1,
      blockNames: done.blockNames,
    })
    break
  case 'bad-groups':
    write(header)
    for (const entity of entities) write(entity)
    write(block)
    write({ type: 'group', name: 'GRP_A', handles: [10] })
    write({ ...done, groups: 9, blockNames: done.blockNames })
    break
  case 'blocks-load': {
    write(header)
    for (const entity of entities) write(entity)
    const matched = wantBlockNames === null || wantBlockNames.includes('b1')
    if (matched) write(block)
    const blockEntities = matched ? 1 : 0
    write({
      ...done,
      blockEntities,
      blockEntitiesSkipped: 1 - blockEntities,
      emittedEntities: 3 + blockEntities,
      blocks: matched ? 1 : 0,
      blockNames: catalog.map((entry) => ({ ...entry, emitted: matched && entry.name === 'B1' })),
    })
    writeStats()
    break
  }
  case 'truncated':
    write(header)
    for (const entity of entities) write(entity)
    write(block)
    write(xref)
    write(layout)
    write({
      type: 'warning',
      code: 'truncated',
      message: '已达到 --max-entities 200000 上限，其余图元未输出（文件共 3559845 个图元）',
      detail: 3362633,
    })
    write({
      ...done,
      truncated: true,
      totalEntities: 3559845,
      layers: 25,
    })
    writeStats()
    break
  case 'noise':
    process.stderr.write('diagnostic line 1\n')
    process.stderr.write('{"type":"stats","totalMs":12}\n')
    write(header)
    for (const entity of entities) write(entity)
    write(block)
    write(xref)
    write(layout)
    write(done)
    break
  case 'malformed':
    write(header)
    process.stdout.write('{ this is not json\n')
    process.exit(0)
  case 'ok':
  default:
    write(header)
    for (const entity of entities) write(entity)
    write(block)
    write(xref)
    write(layout)
    write(done)
}
