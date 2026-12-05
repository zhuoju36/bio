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
 *
 * 它**不读** argv 里的输入文件（并不断言文件存在）：后端测试只关心协议。
 */

const mode = process.env.BIO_DRAFT_MOCK_MODE ?? 'ok'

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
  emittedEntities: 4,
  totalEntities: 3,
  skipped: 0,
  truncated: false,
  blocks: 1,
  xrefs: 1,
  layers: 2,
  bbox: [0, 0, 10, 5],
  elapsedMs: 12,
  parseMs: 10,
}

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
