import assert from 'node:assert/strict'
import { test } from 'node:test'

import { staticResultOf } from '@building-in-one/bio-struct-analysis'
import type { AnalysisModel } from '@building-in-one/bio-struct-analysis'

import { FEMRS_SUPPORTED_ANALYSIS_TYPES, FEMRS_SUPPORTED_TYPES, FemrsSolver } from './solver.ts'
import type { FemrsBackend, FemrsBackendInfo, FemrsCapabilities } from './backend.ts'
import { FemrsNativeBackend } from './backend-native.ts'
import { WasmFemrsBackend } from './backend-wasm.ts'
import {
  FEMRS_SIDECAR_V2_PROTOCOL_VERSION,
  FemrsSidecarV2ProtocolError,
  FemrsSidecarV2RemoteError,
  decodeF64Base64,
  decodeU32Base64,
  encodeF64Base64,
  encodeU32Base64,
  parseFemrsV2BatchOpen,
} from './sidecar-v2-protocol.ts'
import { FemrsSidecarV2Client } from './sidecar-v2-client.ts'

interface FakeSidecarConfig {
  readonly versionMismatch?: boolean
  readonly validateOps?: boolean
  readonly rejectBeginNdf?: number
  readonly errorOnCommit?: boolean
  readonly errorOnSolve?: boolean
  readonly omitDisplacements?: boolean
  readonly maxOpsPerChunk?: number
  readonly maxResultValuesPerRead?: number
  readonly elements?: readonly string[]
  /** 握手是否声明 `modal.mode-forces`（新 sidecar 0.3.2+）。 */
  readonly modalModeForces?: boolean
  /** 握手是否声明 `modal.solver-options`（支持 subspaceExtra 的新 sidecar，B-06）。 */
  readonly modalSolverOptions?: boolean
  /** 期望收到的 modal 求解选项（缺项 / 值不对就报 invalid_options，证明参数确实下发）。 */
  readonly expectedModalOptions?: Readonly<Record<string, unknown>>
  /** 故意返回错位的逐模偏移（检验适配层不按错位下标读取）。 */
  readonly badModeForceOffsets?: boolean
}

/** 进程内 Node 假 sidecar：实现协议 v2 最小命令面，不需要 Rust 二进制。 */
function fakeSidecarScript(config: FakeSidecarConfig = {}): string {
  const cfg = {
    maxOpsPerChunk: 2,
    maxResultValuesPerRead: 4,
    elements: ['frame3d', 'shell4', 'link'],
    modalModeForces: false,
    modalSolverOptions: false,
    badModeForceOffsets: false,
    ...config,
  }
  return [
    "const readline = require('node:readline');",
    `const cfg = ${JSON.stringify(cfg)};`,
    'let modelOps = [];',
    'let expectedIndex = 0;',
    'let resultColumns = {};',
    "function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }",
    'function b64f64(values) {',
    '  const b = Buffer.alloc(values.length * 8);',
    '  for (let i = 0; i < values.length; i++) b.writeDoubleLE(values[i], i * 8);',
    "  return b.toString('base64');",
    '}',
    'function b64u32(values) {',
    '  const b = Buffer.alloc(values.length * 4);',
    '  for (let i = 0; i < values.length; i++) b.writeUInt32LE(values[i], i * 4);',
    "  return b.toString('base64');",
    '}',
    "const rl = readline.createInterface({ input: process.stdin });",
    "rl.on('line', (line) => {",
    '  const req = JSON.parse(line);',
    '  const id = req.id;',
    '  const ok = (obj) => send(id === undefined ? obj : Object.assign({ id }, obj));',
    "  const fail = (code, message) => send(id === undefined ? { type: 'error', code, message } : { type: 'error', id, code, message });",
    "  if (req.type === 'hello') {",
    '    if (cfg.versionMismatch) {',
    "      send({ type: 'ready', protocolVersion: 1, kernelVersion: 'old-v1', threads: 2, capabilities: { analysis: ['linear'], elements: ['frame3d'], features: [] } });",
    '      return;',
    '    }',
    '    send({',
    "      type: 'ready',",
    '      protocolVersion: 2,',
    "      kernelVersion: 'fake-v2-0.9.3',",
    '      pid: process.pid,',
    '      threads: 4,',
    "      sessionId: 's-test',",
    '      capabilities: {',
    "        analysis: ['linear', 'modal'],",
    '        elements: cfg.elements,',
    "        features: ['result.element-forces', 'result.auto-constrained', 'result.auto-local-axes', 'result.mass', 'frame3d.density', 'modal.participation'].concat(cfg.modalModeForces ? ['modal.mode-forces'] : []).concat(cfg.modalSolverOptions ? ['modal.solver-options'] : []),",
    '        limits: { maxOpsPerChunk: cfg.maxOpsPerChunk, maxResultValuesPerRead: cfg.maxResultValuesPerRead },',
    '      },',
    '    });',
    '    return;',
    '  }',
    "  if (req.type === 'model.begin') {",
    '    if (cfg.rejectBeginNdf !== undefined && req.ndf === cfg.rejectBeginNdf) {',
    "      fail('invalid_model', 'begin rejected (test)');",
    '      return;',
    '    }',
    "    if (req.ndf !== 6) {",
    "      fail('invalid_model', 'unexpected ndf ' + String(req.ndf));",
    '      return;',
    '    }',
    '    modelOps = [];',
    '    expectedIndex = 0;',
    "    ok({ type: 'model', modelId: 'm-1' });",
    '    return;',
    '  }',
    "  if (req.type === 'model.extend') {",
    "    if (req.modelId !== 'm-1' || req.index !== expectedIndex) {",
    "      fail('model_sequence_mismatch', 'extend index mismatch');",
    '      return;',
    '    }',
    '    if (!Array.isArray(req.ops) || req.ops.length > cfg.maxOpsPerChunk) {',
    "      fail('invalid_options', 'chunk too large: ' + String(req.ops && req.ops.length));",
    '      return;',
    '    }',
    '    if (cfg.validateOps) {',
    '      for (const op of req.ops) {',
    "        if (op.op === 'addNode') {",
    '          const a = op.args;',
    "          if (typeof a.id !== 'number' || typeof a.x !== 'number' || typeof a.y !== 'number' || typeof a.z !== 'number') { fail('invalid_op_args', 'addNode args'); return; }",
    "        } else if (op.op === 'addFrame3D') {",
    '          const a = op.args;',
    "          for (const key of ['id', 'n1', 'n2', 'e', 'a', 'iy', 'iz', 'j']) {",
    "            if (typeof a[key] !== 'number') { fail('invalid_op_args', 'addFrame3D missing ' + key); return; }",
    '          }',
    "        } else if (op.op === 'fixNode') {",
    "          if (typeof op.args.node !== 'number' || !Array.isArray(op.args.comps)) { fail('invalid_op_args', 'fixNode args'); return; }",
    "        } else if (op.op === 'addLoad') {",
    "          if (typeof op.args.node !== 'number' || typeof op.args.comp !== 'number' || typeof op.args.value !== 'number') { fail('invalid_op_args', 'addLoad args'); return; }",
    '        } else {',
    "          fail('unsupported_feature', 'unexpected op ' + op.op);",
    '          return;',
    '        }',
    '      }',
    '    }',
    '    for (const op of req.ops) modelOps.push(op);',
    '    expectedIndex += 1;',
    "    ok({ type: 'model.ack', modelId: 'm-1', index: req.index, applied: req.ops.length });",
    '    return;',
    '  }',
    "  if (req.type === 'model.commit') {",
    '    if (cfg.errorOnCommit) {',
    "      fail('solve_failed', 'commit rejected (test)');",
    '      return;',
    '    }',
    "    ok({ type: 'model.committed', modelId: 'm-1', counts: { ops: modelOps.length } });",
    '    return;',
    '  }',
    "  if (req.type === 'solve') {",
    '    if (cfg.errorOnSolve) {',
    "      fail('solve_failed', 'solve rejected (test)');",
    '      return;',
    '    }',
    "    if (req.analysis === 'modal') {",
    "      if (cfg.expectedModalOptions) {",
    "        for (const [key, expected] of Object.entries(cfg.expectedModalOptions)) {",
    "          if (!req.options || req.options[key] !== expected) {",
    "            fail('invalid_options', 'modal option ' + key + ' expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(req.options && req.options[key]));",
    "            return;",
    "          }",
    "        }",
    "      }",
    "      if (req.options && Object.prototype.hasOwnProperty.call(req.options, 'subspaceExtra')) {",
    "        if (!cfg.modalSolverOptions) {",
    "          fail('invalid_options', \"invalid options for analysis 'modal': unknown field subspaceExtra\");",
    "          return;",
    "        }",
    "      }",
    "      if (req.options && Object.prototype.hasOwnProperty.call(req.options, 'includeModeForces')) {",
    "        if (!cfg.modalModeForces) {",
    "          fail('invalid_options', \"invalid options for analysis 'modal': unknown field includeModeForces\");",
    '          return;',
    '        }',
    "        if (req.options.includeModeForces !== true) {",
    "          fail('invalid_options', 'includeModeForces must be true');",
    '          return;',
    '        }',
    '      }',
    "      const wantForces = !!(req.options && req.options.includeModeForces === true);",
    '      const columns = [];',
    '      resultColumns = {};',
    '      const add = (name, dtype, values) => {',
    '        columns.push({ name, dtype, length: values.length });',
    '        resultColumns[name] = { dtype, values };',
    '      };',
    "      add('frequencies', 'f64', [1, 2]);",
    "      add('eigenvalues', 'f64', [Math.pow(2 * Math.PI, 2), Math.pow(4 * Math.PI, 2)]);",
    "      add('modes', 'f64', [1,0,0,0,0,0,0,0,0,0,0,0, 0,1,0,0,0,0,0,0,0,0,0,0]);",
    "      add('participation.factors', 'f64', [1,0,0,1,0,0]);",
    "      add('participation.effectiveMass', 'f64', [1,0,0,1,0,0]);",
    "      add('participation.cumulativeRatio', 'f64', [1,0,0]);",
    "      add('participation.cumulativeRatios', 'f64', [0.6,0,0,1,0,0]);",
    "      add('participation.totalMass', 'f64', [2,0,0]);",
    "      const meta = { numModes: 2, modeLength: 12, iterations: 5, converged: true, participation: { numModes: 2, numDirs: 3 } };",
    '      if (wantForces) {',
    "        add('elementIds', 'u32', [1]);",
    "        add('elementForceOffsets', 'u32', [0,12]);",
    "        add('modeElementForceOffsets', 'u32', cfg.badModeForceOffsets ? [0,12,23] : [0,12,24]);",
    '        const m1 = new Array(12).fill(0); m1[0] = 1; m1[1] = 0.5; m1[6] = -1;',
    '        const m2 = new Array(12).fill(0); m2[0] = 2; m2[2] = 3; m2[6] = 1;',
    "        add('modeElementForces', 'f64', m1.concat(m2));",
    '        const r1 = new Array(12).fill(0); r1[0] = 10; r1[1] = 20;',
    '        const r2 = new Array(12).fill(0); r2[0] = 5; r2[1] = -7;',
    "        add('modeReactions', 'f64', r1.concat(r2));",
    "        meta.elementTypes = ['frame3d'];",
    "        meta.elementBases = ['local'];",
    "        meta.modeForces = { included: true, numModes: 2, elementForcesAvailable: true, reactionsAvailable: true, reactionDofs: [0,1], omittedReactionDofs: [], omitted: [{quantity:'element-stresses', reason:'not in scope'}, {quantity:'von-mises', reason:'not in scope'}] };",
    '      }',
    "      ok({ type: 'result.open', resultId: 'res-1', analysis: 'modal', kernelVersion: 'fake-v2-0.9.3', timingMs: 1.2, columns, meta });",
    '      return;',
    '    }',
    "    if (req.analysis !== 'linear') {",
    "      fail('unsupported_analysis', 'unsupported analysis ' + req.analysis);",
    '      return;',
    '    }',
    '    const n = 12;',
    '    const disp = new Array(n).fill(0);',
    '    disp[1] = 0.25;',
    '    disp[3] = -0;',
    '    disp[7] = 1.5e-4;',
    '    const reac = new Array(n).fill(0);',
    '    reac[2] = 1000;',
    '    const mass = new Array(n).fill(1);',
    '    const ef = new Array(12).fill(0);',
    '    ef[0] = -1000;',
    '    ef[6] = 1000;',
    '    const columns = [];',
    '    resultColumns = {};',
    '    const add = (name, dtype, values) => {',
    '      if (cfg[name === "displacements" ? "omitDisplacements" : "__never"]) return;',
    '      columns.push({ name, dtype, length: values.length });',
    '      resultColumns[name] = { dtype, values };',
    '    };',
    "    add('displacements', 'f64', disp);",
    "    add('reactions', 'f64', reac);",
    "    add('mass', 'f64', mass);",
    "    add('elementForces', 'f64', ef);",
    "    add('elementForceOffsets', 'u32', [0, 12]);",
    "    add('elementIds', 'u32', [1]);",
    "    add('autoConstrained', 'u32', []);",
    "    add('autoLocalAxes', 'f64', []);",
    "    add('autoLocalAxisNodes', 'u32', []);",
    "    ok({ type: 'result.open', resultId: 'res-1', analysis: req.analysis, kernelVersion: 'fake-v2-0.9.3', timingMs: 1.2, columns, meta: { nDofs: 12, nSystemDofs: 12 } });",
    '    return;',
    '  }',
    "  if (req.type === 'result.read') {",
    '    const column = resultColumns[req.column];',
    '    if (column === undefined) {',
    "      fail('unknown_column', 'unknown column ' + req.column);",
    '      return;',
    '    }',
    '    if (req.count > cfg.maxResultValuesPerRead) {',
    "      fail('invalid_options', 'read too large: ' + String(req.count));",
    '      return;',
    '    }',
    '    const values = column.values.slice(req.offset, req.offset + req.count);',
    '    const dtype = column.dtype;',
    "    ok({ type: 'result.data', resultId: req.resultId, column: req.column, offset: req.offset, count: req.count, dtype, encoding: dtype === 'f64' ? 'f64le-base64' : 'u32le-base64', data: dtype === 'f64' ? b64f64(values) : b64u32(values) });",
    '    return;',
    '  }',
    "  if (req.type === 'model.release') {",
    "    ok({ type: 'model.released', modelId: req.modelId });",
    '    return;',
    '  }',
    "  if (req.type === 'result.release') {",
    '    resultColumns = {};',
    "    ok({ type: 'result.released', resultId: req.resultId });",
    '    return;',
    '  }',
    "  if (req.type === 'shutdown') {",
    "    ok({ type: 'bye' });",
    '    setTimeout(() => process.exit(0), 5);',
    '    return;',
    '  }',
    "  fail('unknown_message', 'unknown message ' + String(req.type));",
    '});',
  ].join('\n')
}

function beamAlongX(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: {
          E: 3.0e10,
          b: 0.3,
          h: 0.6,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
        },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }
}

/** 给梁补质量密度（模态 / 反应谱必需）。 */
function withDensity(model: AnalysisModel, density = 7850): AnalysisModel {
  return {
    ...model,
    elements: model.elements.map((element) => ({
      ...element,
      props: { ...element.props, density, material: '钢' },
    })),
  }
}

/** 梁 + 模态工况（假 sidecar 的模态结果与两阶频率 1 / 2 Hz 对应）。 */
function modalBeamModel(): AnalysisModel {
  return {
    ...withDensity(beamAlongX()),
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      },
    ],
  }
}

/** 梁 + 模态工况 + 显式的模态收敛参数（B-06）。 */
function modalBeamModelWithOptions(options: {
  readonly tolerance?: number
  readonly maxIter?: number
  readonly subspaceExtra?: number
}): AnalysisModel {
  const base = modalBeamModel()
  const first = base.cases?.[0]
  if (first === undefined || first.type !== 'modal') throw new Error('modalBeamModel 缺少模态工况')
  return {
    ...base,
    cases: [{ ...first, spec: { ...first.spec, ...options } }],
  }
}

/** 梁 + 模态 + 反应谱工况（X 向一条线性加速度谱）。 */
function spectrumBeamModel(): AnalysisModel {
  const base = modalBeamModel()
  return {
    ...base,
    cases: [
      ...(base.cases ?? []),
      {
        name: '反应谱',
        type: 'response-spectrum',
        spec: {
          type: 'response-spectrum',
          modalCase: '模态',
          spectrum: {
            kind: 'inline',
            points: [
              { period: 0.1, value: 2 },
              { period: 2, value: 0.5 },
            ],
            valueKind: 'acceleration',
            interpolation: 'linear',
          },
          combination: 'srss',
          damping: 0.05,
          maxModes: 2,
          directions: [
            {
              dir: 0,
              spectrum: {
                points: [
                  { period: 0.1, value: 2 },
                  { period: 2, value: 0.5 },
                ],
                interpolation: 'linear',
                kind: 'acceleration',
              },
            },
          ],
        },
      },
    ],
  }
}

/** 路由测试用的 WASM 替身：只实现这条梁需要的少量方法。 */
function fakeWasmModule(): {
  readonly module: {
    FemModel: new (ndf: number) => unknown
    version(): string
  }
  readonly solved: { count: number }
} {
  const solved = { count: 0 }
  class FakeModel {
    readonly ndf: number
    constructor(ndf: number) {
      this.ndf = ndf
    }
    addNode(): void {}
    addFrame3D(): void {}
    fixNode(): void {}
    addLoad(): void {}
    solveStatic(): unknown {
      solved.count += 1
      return {
        displacements: new Float64Array(12),
        reactions: new Float64Array(12),
        mass: new Float64Array(12),
        nDofs: 12,
        nSystemDofs: 12,
        elementForces: new Float64Array(12),
        elementForceOffsets: new Uint32Array([0, 12]),
        elementIds: new Uint32Array([1]),
        autoConstrained: new Uint32Array(0),
        autoLocalAxes: new Float64Array(0),
        autoLocalAxisNodes: new Uint32Array(0),
      }
    }
  }
  return { module: { FemModel: FakeModel, version: () => 'fake-wasm-1.0.0' }, solved }
}

test('协议 v2：f64 / u32 base64 编解码保留特殊值与位模式', () => {
  const values = new Float64Array([
    0,
    -0,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    1.2345678901234567e-300,
  ])
  const decoded = decodeF64Base64(encodeF64Base64(values))
  assert.equal(decoded.length, values.length)
  for (let index = 0; index < values.length; index += 1) {
    if (Number.isNaN(values[index]!)) {
      assert.ok(Number.isNaN(decoded[index]!))
    } else {
      assert.ok(Object.is(decoded[index], values[index]), `第 ${index} 个 f64 位模式必须一致`)
    }
  }
  const ints = new Uint32Array([0, 1, 0xffffffff, 4_000_000_000])
  assert.deepEqual(Array.from(decodeU32Base64(encodeU32Base64(ints))), Array.from(ints))
  assert.equal(FEMRS_SIDECAR_V2_PROTOCOL_VERSION, 2)
})

test('协议 v2：solve.batch 应答解析保留 caseId、顺序与列清单', () => {
  const parsed = parseFemrsV2BatchOpen({
    type: 'results.open',
    kernelVersion: '0.4.1',
    timingMs: 5.5,
    results: [
      {
        type: 'result.open',
        caseId: '恒载',
        resultId: 'r-1',
        analysis: 'linear',
        columns: [{ name: 'displacements', dtype: 'f64', length: 2 }],
        meta: { nDofs: 2, nSystemDofs: 2 },
      },
      {
        type: 'result.open',
        caseId: '风载',
        resultId: 'r-2',
        analysis: 'linear',
        columns: [],
        meta: {},
      },
    ],
  })
  assert.deepEqual(parsed.results.map((entry) => entry.caseId), ['恒载', '风载'])
  assert.deepEqual(parsed.results.map((entry) => entry.resultId), ['r-1', 'r-2'])
  assert.equal(parsed.results[0]?.columns[0]?.name, 'displacements')
  assert.equal(parsed.timingMs, 5.5)
  assert.equal(parsed.kernelVersion, '0.4.1')

  assert.throws(
    () =>
      parseFemrsV2BatchOpen({
        type: 'results.open',
        results: [{ type: 'result.open', resultId: 'r-1', columns: [], meta: {} }],
      }),
    /caseId/,
  )
  assert.throws(
    () => parseFemrsV2BatchOpen({ type: 'result.open', results: [] }),
    /results\.open/,
  )
})

test('协议 v2：握手版本不匹配显式失败且不保留子进程', async () => {
  const client = new FemrsSidecarV2Client({
    binaryPath: process.execPath,
    args: ['-e', fakeSidecarScript({ versionMismatch: true })],
    handshakeTimeoutMs: 2_000,
  })
  try {
    await assert.rejects(
      () => client.ensureStarted(),
      (error: unknown) => {
        assert.ok(error instanceof FemrsSidecarV2ProtocolError)
        assert.equal(error.code, 'sidecar-version-mismatch')
        assert.match(error.message, /协议版本不匹配/)
        return true
      },
    )
    assert.equal(client.isRunning, false)
    assert.equal(client.lastHandshake, null)
  } finally {
    await client.shutdown().catch(() => {})
  }
})

test('协议 v2 客户端：hello/ready、模型分块、求解、结果分块读取与释放、关闭', async () => {
  const client = new FemrsSidecarV2Client({
    binaryPath: process.execPath,
    args: ['-e', fakeSidecarScript()],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
  })
  try {
    const ready = await client.ensureStarted()
    assert.equal(ready.protocolVersion, 2)
    assert.equal(ready.kernelVersion, 'fake-v2-0.9.3')
    assert.equal(ready.sessionId, 's-test')
    assert.deepEqual(ready.capabilities.analysis, ['linear', 'modal'])
    assert.equal(client.maxOpsPerChunk, 2)
    assert.equal(client.maxResultValuesPerRead, 4)

    const modelId = await client.beginModel(6)
    await client.extendModel(modelId, 0, [
      { op: 'addNode', args: { id: 1, x: 0, y: 0, z: 0 } },
      { op: 'addNode', args: { id: 2, x: 6, y: 0, z: 0 } },
    ])
    await client.extendModel(modelId, 1, [
      { op: 'addFrame3D', args: { id: 1, n1: 1, n2: 2, e: 3e10, a: 0.18, iy: 0.0054, iz: 0.00135, j: 0.003 } },
    ])
    await client.commitModel(modelId)
    const opened = await client.solve({ modelId, analysis: 'linear', options: {} })
    assert.equal(opened.resultId, 'res-1')
    const column = opened.columns.find((candidate) => candidate.name === 'displacements')
    assert.ok(column !== undefined)
    assert.equal(column.dtype, 'f64')
    // 握手 limits.maxResultValuesPerRead=4 → 12 个值必须分 3 块拉取并重组。
    const displacements = (await client.readColumn(opened.resultId, column)) as Float64Array
    assert.equal(displacements.length, 12)
    assert.equal(displacements[1], 0.25)
    assert.ok(Object.is(displacements[3], -0))
    assert.equal(displacements[7], 1.5e-4)
    await client.releaseResult(opened.resultId)
    await client.releaseModel(modelId)
    await client.shutdown()
    assert.equal(client.isRunning, false)
  } finally {
    await client.shutdown().catch(() => {})
  }
})

test('协议 v2 客户端：非致命 error 帧按请求拒绝，会话仍可继续', async () => {
  const client = new FemrsSidecarV2Client({
    binaryPath: process.execPath,
    args: ['-e', fakeSidecarScript({ rejectBeginNdf: 0 })],
    handshakeTimeoutMs: 2_000,
  })
  try {
    await client.ensureStarted()
    await assert.rejects(
      () => client.beginModel(0),
      (error: unknown) => {
        assert.ok(error instanceof FemrsSidecarV2RemoteError)
        assert.equal(error.code, 'invalid_model')
        assert.match(error.message, /begin rejected/)
        return true
      },
    )
    const modelId = await client.beginModel(6)
    assert.equal(modelId, 'm-1')
    await client.releaseModel(modelId)
  } finally {
    await client.shutdown().catch(() => {})
  }
})

test('S1 原生后端：经假 sidecar 跑通 linear 求解，provenance 记录 native 与实际内核版本', async () => {
  const native = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: ['-e', fakeSidecarScript({ validateOps: true })],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
  })
  try {
    const solver = new FemrsSolver({ backends: [native] })
    const result = await solver.solve(beamAlongX())
    assert.equal(result.provenance.backend, 'native')
    assert.equal(result.provenance.kernelVersion, 'fake-v2-0.9.3')
    assert.equal(result.provenance.solverId, 'femrs')
    assert.equal(result.provenance.backendFallback, undefined)
    const outcome = result.cases['恒载']
    assert.equal(outcome?.kind, 'static')
    const staticResult = staticResultOf(outcome)
    assert.ok(staticResult !== undefined)
    const displacements = staticResult.displacements
    const reactions = staticResult.reactions
    assert.ok(displacements !== undefined && reactions !== undefined)
    assert.equal(displacements.length, 12)
    assert.equal(displacements[1], 0.25)
    assert.ok(Object.is(displacements[3], -0), 'f64 特殊值位模式必须保留')
    assert.equal(reactions[2], 1000)
    // 端力 CSR 从列重建成同形结果（solver 再标 bases/types）。
    assert.ok(staticResult.localEndForces !== undefined)
    assert.equal(staticResult.localEndForces!.elementIds[0], 1)
  } finally {
    await native.close()
  }
})

test('S1 原生后端：缺必需结果列时显式失败（不补 0）', async () => {
  const native = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: ['-e', fakeSidecarScript({ omitDisplacements: true })],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
  })
  try {
    const solver = new FemrsSolver({ backends: [native] })
    await assert.rejects(
      () => solver.solve(beamAlongX()),
      /缺少必需列 displacements/,
    )
  } finally {
    await native.close()
  }
})

test('S1 原生后端（新 sidecar 特性 modal.mode-forces）：RSA 请求逐模力并得到端力/反力幅值', async () => {
  const native = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: ['-e', fakeSidecarScript({ modalModeForces: true })],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
  })
  try {
    const solver = new FemrsSolver({ backends: [native] })
    const outcome = await solver.solveCase(spectrumBeamModel(), '反应谱')
    assert.equal(outcome.kind, 'response-spectrum')
    if (outcome.kind !== 'response-spectrum') throw new Error('unreachable')
    const amplitude = outcome.responseSpectrum.byDirection[0]!.amplitude
    assert.ok(amplitude.endForces, '新 sidecar 应经 includeModeForces 返回逐模端力')
    assert.ok(amplitude.reactions, '新 sidecar 应经 includeModeForces 返回逐模反力')
    assert.deepEqual(Array.from(amplitude.endForces!.elementIds), [1])
    assert.deepEqual(Array.from(amplitude.endForces!.offsets), [0, 12])
    assert.deepEqual(amplitude.endForces!.bases, ['local'])
    assert.deepEqual(amplitude.endForces!.types, ['frame3d'])
    assert.equal(amplitude.omissions.length, 0)

    const sa1 = 2 + (0.5 - 2) * ((1 - 0.1) / (2 - 0.1))
    const sa2 = 2 + (0.5 - 2) * ((0.5 - 0.1) / (2 - 0.1))
    const q1 = sa1 / (2 * Math.PI) ** 2
    const q2 = sa2 / (2 * Math.PI * 2) ** 2
    assert.ok(Math.abs(amplitude.endForces!.values[0]! - Math.hypot(q1, 2 * q2)) < 1e-12)
    assert.ok(Math.abs(amplitude.endForces!.values[2]! - Math.hypot(0, 3 * q2)) < 1e-12)
    assert.ok(Math.abs(amplitude.reactions![0]! - Math.hypot(10 * q1, 5 * q2)) < 1e-12)
    assert.ok(Math.abs(amplitude.reactions![1]! - Math.hypot(20 * q1, 7 * q2)) < 1e-12)
  } finally {
    await native.close()
  }
})

test('S1 原生后端（旧 sidecar 缺 modal.mode-forces）：不发 includeModeForces，降级为显式 omissions', async () => {
  // 假 sidecar 的旧口径：未声明 modal.mode-forces 且对 includeModeForces 报
  // invalid_options（模拟旧内核选项结构的 deny_unknown_fields）。
  const native = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: ['-e', fakeSidecarScript()],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
  })
  try {
    const solver = new FemrsSolver({ backends: [native] })
    const outcome = await solver.solveCase(spectrumBeamModel(), '反应谱')
    assert.equal(outcome.kind, 'response-spectrum')
    if (outcome.kind !== 'response-spectrum') throw new Error('unreachable')
    const amplitude = outcome.responseSpectrum.byDirection[0]!.amplitude
    assert.equal(amplitude.endForces, undefined, '旧 sidecar 缺逐模力不得补零')
    assert.equal(amplitude.reactions, undefined)
    for (const quantity of ['end-forces', 'reactions'] as const) {
      const omission = amplitude.omissions.find((item) => item.quantity === quantity)
      assert.ok(omission, `应有 ${quantity} 的显式缺项`)
      assert.match(omission.reason, /未提供|未恢复/)
    }
    // 位移幅值仍正常给出（降级只影响逐模力，不让整条 RSA 失败）。
    assert.ok((outcome.responseSpectrum.combined[0] ?? 0) > 0)
  } finally {
    await native.close()
  }
})

test('S1 原生后端（新 sidecar 特性 modal.solver-options）：tol / maxIter / subspaceExtra 确实下发', async () => {
  const native = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: [
      '-e',
      fakeSidecarScript({
        modalSolverOptions: true,
        expectedModalOptions: {
          numModes: 3,
          tol: 1e-8,
          maxIter: 120,
          subspaceExtra: 12,
        },
      }),
    ],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
  })
  try {
    const solver = new FemrsSolver({ backends: [native] })
    const outcome = await solver.solveCase(
      modalBeamModelWithOptions({ tolerance: 1e-8, maxIter: 120, subspaceExtra: 12 }),
      '模态',
    )
    assert.equal(outcome.kind, 'modal')
  } finally {
    await native.close()
  }
})

test('S1 原生后端（旧 sidecar 已支持 tol / maxIter）：无需新能力位即可下发', async () => {
  // 旧 sidecar 的 ModalOptionsDto 一直有 tol / maxIter（只缺 subspaceExtra）；
  // 因此只请求这两项时不应要求 modal.solver-options，也不应因此回退 / 失败。
  const native = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: [
      '-e',
      fakeSidecarScript({
        expectedModalOptions: { numModes: 3, tol: 1e-8, maxIter: 120 },
      }),
    ],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
  })
  try {
    const solver = new FemrsSolver({ backends: [native] })
    const outcome = await solver.solveCase(
      modalBeamModelWithOptions({ tolerance: 1e-8, maxIter: 120 }),
      '模态',
    )
    assert.equal(outcome.kind, 'modal')
  } finally {
    await native.close()
  }
})

test('S1 原生后端（旧 sidecar 缺 modal.solver-options）：请求 subspaceExtra 显式失败且不盲发', async () => {
  // 假 sidecar 模拟旧产物：未声明 modal.solver-options，且 ModalOptionsDto 的
  // deny_unknown_fields 会拒绝 subspaceExtra。适配层必须在能力检查 / 发请求
  // 之前显式失败，不能盲发让旧内核报 invalid_options，也不能静默忽略参数。
  const native = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: ['-e', fakeSidecarScript()],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
  })
  try {
    const solver = new FemrsSolver({ backends: [native] })
    await assert.rejects(
      () => solver.solveCase(modalBeamModelWithOptions({ subspaceExtra: 8 }), '模态'),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        assert.doesNotMatch(message, /invalid_options/)
        assert.match(message, /modal\.solver-options/)
        return true
      },
    )
  } finally {
    await native.close()
  }
})

test('S1 原生后端：逐模端力偏移与长度不符时显式失败（不按错位下标读取）', async () => {
  const native = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: [
      '-e',
      fakeSidecarScript({ modalModeForces: true, badModeForceOffsets: true }),
    ],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
  })
  try {
    const solver = new FemrsSolver({ backends: [native] })
    await assert.rejects(
      () => solver.solveCase(spectrumBeamModel(), '反应谱'),
      /modeElementForceOffsets|端力段长度/,
    )
  } finally {
    await native.close()
  }
})

test('原生后端：握手声明的分析 / 元素能力原样暴露（不再裁剪为 S1 子集）', async () => {
  const native = new FemrsNativeBackend({
    binaryPath: process.execPath,
    args: [
      '-e',
      fakeSidecarScript({ elements: ['frame3d', 'shell4', 'link', 'hex8', 'tension-membrane4'] }),
    ],
    handshakeTimeoutMs: 2_000,
  })
  try {
    const info = await native.ensureReady()
    assert.deepEqual(info.capabilities?.analysis, ['linear', 'modal'])
    assert.deepEqual(info.capabilities?.elements, [
      'frame3d',
      'shell4',
      'link',
      'hex8',
      'tension-membrane4',
    ])
    assert.equal(info.protocolVersion, 2)
    assert.equal(info.kernelVersion, 'fake-v2-0.9.3')
  } finally {
    await native.close()
  }
})

/** 路由测试替身：握手声明给定能力；一旦被选中求解就报错（用于证明未选中）。 */
class StubNativeBackend implements FemrsBackend {
  readonly kind = 'native' as const
  solveCalls = 0
  readonly #capabilities: FemrsCapabilities

  constructor(capabilities: FemrsCapabilities) {
    this.#capabilities = capabilities
  }

  async ensureReady(): Promise<FemrsBackendInfo> {
    return {
      kind: 'native',
      kernelVersion: 'native-stub-1.0.0',
      protocolVersion: 2,
      capabilities: this.#capabilities,
    }
  }

  createModel(): never {
    throw new Error('路由测试替身不应被选中构建模型')
  }

  async solve(): Promise<never> {
    this.solveCalls += 1
    throw new Error('路由测试替身不应被选中求解')
  }
}

test('路由 auto：原生能力不足时整次回退 WASM 并记录原因；一次求解不混后端', async () => {
  const fake = fakeWasmModule()
  const native = new StubNativeBackend({
    analysis: ['linear'],
    elements: ['frame3d'],
    features: [], // 缺 result.element-forces / auto-* → 必须回退
  })
  const wasm = new WasmFemrsBackend({ load: () => fake.module as never })
  const solver = new FemrsSolver({
    backends: [native, wasm],
    backendPolicy: 'auto',
  })
  const result = await solver.solve(beamAlongX())
  assert.equal(result.provenance.backend, 'wasm')
  assert.equal(result.provenance.kernelVersion, 'fake-wasm-1.0.0')
  assert.equal(result.provenance.backendFallback?.from, 'native')
  assert.match(result.provenance.backendFallback?.reason ?? '', /result\.element-forces/)
  assert.equal(native.solveCalls, 0)
  assert.equal(fake.solved.count, 1)
  // 单 solverId、声明仍是完整保证集：不注册第二个身份、不因后端健康改声明。
  assert.equal(solver.solverId, 'femrs')
  assert.deepEqual([...solver.supportedAnalysisTypes], [...FEMRS_SUPPORTED_ANALYSIS_TYPES])
  assert.deepEqual([...solver.supportedTypes], [...FEMRS_SUPPORTED_TYPES])
})

test('路由 native：能力不足直接失败，不回退 WASM', async () => {
  const fake = fakeWasmModule()
  const native = new StubNativeBackend({
    analysis: ['linear'],
    elements: ['frame3d'],
    features: [],
  })
  const wasm = new WasmFemrsBackend({ load: () => fake.module as never })
  const solver = new FemrsSolver({
    backends: [native, wasm],
    backendPolicy: 'native',
  })
  await assert.rejects(
    () => solver.solve(beamAlongX()),
    /原生 femrs 后端缺少本次求解需要的能力[\s\S]*result\.element-forces/,
  )
  assert.equal(native.solveCalls, 0)
  assert.equal(fake.solved.count, 0)
})

test('路由 native：没有原生后端时显式失败（不偷偷用 WASM）', async () => {
  const fake = fakeWasmModule()
  const wasm = new WasmFemrsBackend({ load: () => fake.module as never })
  const solver = new FemrsSolver({ backends: [wasm], backendPolicy: 'native' })
  await assert.rejects(
    () => solver.solve(beamAlongX()),
    /后端策略为 native，但当前求解器没有配置原生 femrs 后端/,
  )
  assert.equal(fake.solved.count, 0)
})
