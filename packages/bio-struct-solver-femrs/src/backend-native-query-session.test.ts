/**
 * 原生后端派生查询的**会话句柄收尾**。
 *
 * 查询请求超时会让 `FemrsSidecarV2Client` 废弃整条 sidecar 会话（B-01），
 * 之后自动重启的是**全新进程**：旧会话的 modelId / resultId 在新进程里不存在。
 * 这里断言后端会清掉旧句柄，下一次 query 不把旧句柄发给新会话，而是给出
 * 可操作错误；下一次 solve 仍能自动重启并恢复。
 */

import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { FemrsBackendError } from './backend.ts'
import type { FemrsModelProgram } from './backend.ts'
import { FemrsNativeBackend } from './backend-native.ts'

interface QuerySidecarConfig {
  /** 首次收到 query 时阻塞多久（模拟耗时查询）；只对第一个进程生效。 */
  readonly blockFirstQueryMs?: number
  /** 标记文件：已存在时不再阻塞，保证重启后的新进程能正常应答。 */
  readonly blockMarker?: string
}

/** 最小原生 sidecar：linear solve + 空结果的 solid-stresses query。 */
function querySidecarScript(config: QuerySidecarConfig = {}): string {
  return `
const readline = require('node:readline');
const fs = require('node:fs');
const cfg = ${JSON.stringify(config)};
const rl = readline.createInterface({ input: process.stdin });
const results = new Map();
const sab = new Int32Array(new SharedArrayBuffer(4));
let modelSeq = 0;
let solveSeq = 0;
let querySeq = 0;
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
function b64f64(values) {
  const b = Buffer.alloc(values.length * 8);
  for (let i = 0; i < values.length; i++) b.writeDoubleLE(values[i], i * 8);
  return b.toString('base64');
}
function b64u32(values) {
  const b = Buffer.alloc(values.length * 4);
  for (let i = 0; i < values.length; i++) b.writeUInt32LE(values[i], i * 4);
  return b.toString('base64');
}
function shape(columns) {
  return columns.map((c) => ({ name: c.name, dtype: c.dtype, length: c.values.length }));
}
function emptyStressColumns() {
  return [
    { name: 'elementIds', dtype: 'u32', values: [] },
    { name: 'pointOffsets', dtype: 'u32', values: [0] },
    { name: 'xi', dtype: 'f64', values: [] },
    { name: 'eta', dtype: 'f64', values: [] },
    { name: 'zeta', dtype: 'f64', values: [] },
    { name: 'sigmas', dtype: 'f64', values: [] },
    { name: 'vonMises', dtype: 'f64', values: [] },
    { name: 'equivalentPlasticStrains', dtype: 'f64', values: [] },
    { name: 'plastic', dtype: 'u32', values: [] },
    { name: 'centroidXi', dtype: 'f64', values: [] },
    { name: 'centroidEta', dtype: 'f64', values: [] },
    { name: 'centroidZeta', dtype: 'f64', values: [] },
    { name: 'centroidSigmas', dtype: 'f64', values: [] },
    { name: 'centroidVonMises', dtype: 'f64', values: [] },
    { name: 'centroidEquivalentPlasticStrains', dtype: 'f64', values: [] },
    { name: 'centroidPlastic', dtype: 'u32', values: [] },
  ];
}
rl.on('line', (line) => {
  const req = JSON.parse(line);
  const id = req.id;
  const ok = (obj) => send(Object.assign({ id }, obj));
  if (req.type === 'hello') {
    send({ type: 'ready', protocolVersion: 2, kernelVersion: 'fake-native-query', pid: process.pid, threads: 1,
           sessionId: 's-' + process.pid,
           capabilities: { analysis: ['linear'], elements: ['frame3d'], features: [],
                           limits: { maxOpsPerChunk: 1000, maxResultValuesPerRead: 1000 } } });
    return;
  }
  if (req.type === 'model.begin') {
    ok({ type: 'model', modelId: 'm-' + (++modelSeq) });
    return;
  }
  if (req.type === 'model.extend') {
    ok({ type: 'model.ack', modelId: req.modelId, index: req.index, applied: req.ops.length });
    return;
  }
  if (req.type === 'model.commit') {
    ok({ type: 'model.committed', modelId: req.modelId, counts: { ops: 0 } });
    return;
  }
  if (req.type === 'solve') {
    solveSeq += 1;
    const columns = [
      { name: 'displacements', dtype: 'f64', values: [0] },
      { name: 'reactions', dtype: 'f64', values: [0] },
    ];
    const resultId = 'res-' + solveSeq;
    results.set(resultId, columns);
    ok({ type: 'result.open', resultId, analysis: req.analysis, kernelVersion: 'fake-native-query', timingMs: 1,
         columns: shape(columns), meta: { nDofs: 1, nSystemDofs: 1 } });
    return;
  }
  if (req.type === 'query') {
    querySeq += 1;
    if (cfg.blockFirstQueryMs && querySeq === 1 && cfg.blockMarker && !fs.existsSync(cfg.blockMarker)) {
      fs.writeFileSync(cfg.blockMarker, '1');
      Atomics.wait(sab, 0, 0, cfg.blockFirstQueryMs);
    }
    const columns = emptyStressColumns();
    const resultId = 'q-' + querySeq;
    results.set(resultId, columns);
    ok({ type: 'result.open', resultId, analysis: 'query', timingMs: 1,
         columns: shape(columns), meta: { kinds: [] } });
    return;
  }
  if (req.type === 'result.read') {
    const columns = results.get(req.resultId);
    const column = columns && columns.find((candidate) => candidate.name === req.column);
    if (column === undefined) {
      send({ type: 'error', id, code: 'unknown_column', message: 'unknown column ' + String(req.column) });
      return;
    }
    const values = column.values.slice(req.offset, req.offset + req.count);
    ok({ type: 'result.data', resultId: req.resultId, column: req.column, offset: req.offset, count: req.count,
         dtype: column.dtype, encoding: column.dtype === 'f64' ? 'f64le-base64' : 'u32le-base64',
         data: column.dtype === 'f64' ? b64f64(values) : b64u32(values) });
    return;
  }
  if (req.type === 'model.release') {
    ok({ type: 'model.released', modelId: req.modelId });
    return;
  }
  if (req.type === 'result.release') {
    results.delete(req.resultId);
    ok({ type: 'result.released', resultId: req.resultId });
    return;
  }
  if (req.type === 'shutdown') {
    ok({ type: 'bye' });
    setTimeout(() => process.exit(0), 5);
    return;
  }
  send({ type: 'error', id, code: 'unknown_message', message: 'unknown message ' + String(req.type) });
});
`
}

const PROGRAM: FemrsModelProgram = { kind: 'model', ndf: 1, ops: [] }

test('原生后端：query 超时丢弃旧会话句柄，后续 query 报可操作错误，solve 仍自动重启', async () => {
  const marker = join(tmpdir(), `bio-native-query-${process.pid}-${Date.now()}.marker`)
  const backend = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: [
      '-e',
      querySidecarScript({ blockFirstQueryMs: 250, blockMarker: marker }),
    ],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 100,
  })
  try {
    const solved = await backend.solve({ program: PROGRAM, call: { analysis: 'linear' } })
    assert.equal(solved.analysis, 'linear')

    // 第一次 query 超时 → 整条 sidecar 会话被废弃，同时后端清掉旧的
    // model / result 句柄。
    await assert.rejects(
      () =>
        backend.query({
          kind: 'solid-stresses',
          program: PROGRAM,
          displacements: Float64Array.from([0]),
        }),
      (error: unknown) => {
        assert.ok(error instanceof FemrsBackendError)
        assert.equal(error.code, 'sidecar-timeout')
        return true
      },
    )

    // 旧句柄不得被发到自动重启后的新会话：这次 query 应直接报可操作错误。
    await assert.rejects(
      () =>
        backend.query({
          kind: 'solid-stresses',
          program: PROGRAM,
          displacements: Float64Array.from([0]),
        }),
      (error: unknown) => {
        assert.ok(error instanceof FemrsBackendError)
        assert.equal(error.code, 'invalid_query')
        assert.match(error.message, /重新执行 solve|重新求解/)
        assert.match(error.message, /会话已因|已经失效|重启/)
        return true
      },
    )

    // solve 的自动重启行为不变：新会话重建模型并成功求解。
    const again = await backend.solve({ program: PROGRAM, call: { analysis: 'linear' } })
    assert.equal(again.analysis, 'linear')

    // 新会话上的 query 正常返回（此进程不再阻塞）。
    const queried = await backend.query({
      kind: 'solid-stresses',
      program: PROGRAM,
      displacements: Float64Array.from([0]),
    })
    assert.equal(queried.kind, 'solid-stresses')
    assert.deepEqual(queried.values, [])
  } finally {
    rmSync(marker, { force: true })
    await backend.close()
  }
})
