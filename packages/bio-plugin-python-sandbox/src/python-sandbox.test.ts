import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { createHost, pluginContext } from '@building-in-one/bio-sdk'

import PythonSandboxPlugin, {
  BIO_PYTHON_BOOTSTRAP,
  clearPyodideCache,
  computeFileSha256,
  inspectPyodideRuntime,
  PYODIDE_DIR_ENV,
  PythonSandboxRunner,
  REQUIRED_PYODIDE_FILES,
  resolveDefaultPyodideCacheDir,
  SANDBOX_LIMITS,
  verifyRuntimeManifest,
} from './index.ts'
import type { PythonAllowedPackage, PythonBatchOp, PythonRunBatchOpsOutput } from './index.ts'

/** 仅用于单测的真实 `worker_threads` 行为桩（测硬超时强杀、崩溃恢复、截断、批量 ops 与快照传递）。 */
const TEST_WORKER_SCRIPT = String.raw`
'use strict';
const { parentPort } = require('node:worker_threads');
parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'exec') return;
  const { id, code, contextJson, mode } = msg;
  if (code === '__HANG__') {
    while (true) {}
  }
  if (code === '__CRASH__') {
    process.exit(42);
  }
  if (code === '__PY_ERR__') {
    parentPort.postMessage({
      id,
      payload: {
        ok: false,
        stdout: 'before-error\n',
        stderr: 'Traceback...',
        error: { code: 'runtime-error', message: 'ZeroDivisionError: division by zero' },
      },
    });
    return;
  }
  if (code === '__BATCH_OK__') {
    parentPort.postMessage({
      id,
      payload: {
        ok: true,
        stdout: 'emitted 2 ops\n',
        stderr: '',
        result: { count: 2 },
        ops: mode === 'batch' ? [
          { tool: 'struct.add_node', args: { id: 'N1', x: 0, y: 0, z: 0 } },
          { tool: 'struct.add_member', args: { id: 'M1', i: 'N1', j: 'N2' } },
        ] : undefined,
      },
    });
    return;
  }
  if (code === '__BATCH_200__') {
    const ops = Array.from({ length: 200 }, (_, i) => ({
      tool: 'struct.add_node',
      args: { id: 'N' + i, x: i, y: 0, z: 0 },
    }));
    parentPort.postMessage({
      id,
      payload: { ok: true, stdout: '', stderr: '', ops },
    });
    return;
  }
  if (code === '__BATCH_201__') {
    const ops = Array.from({ length: 201 }, (_, i) => ({
      tool: 'struct.add_node',
      args: { id: 'N' + i, x: i, y: 0, z: 0 },
    }));
    parentPort.postMessage({
      id,
      payload: { ok: true, stdout: '', stderr: '', ops },
    });
    return;
  }
  if (code === '__BATCH_BAD_OP__') {
    parentPort.postMessage({
      id,
      payload: {
        ok: true,
        stdout: '',
        stderr: '',
        ops: [{ tool: '   ', args: { a: 1 } }],
      },
    });
    return;
  }
  if (code === '__HUGE_STDOUT__') {
    parentPort.postMessage({
      id,
      payload: { ok: true, stdout: 'A'.repeat(20 * 1024), stderr: '', result: { done: true } },
    });
    return;
  }
  if (code === '__HUGE_RESULT__') {
    parentPort.postMessage({
      id,
      payload: { ok: true, stdout: '', stderr: '', result: { blob: 'X'.repeat(80 * 1024) } },
    });
    return;
  }
  if (code === '__ECHO_CTX__') {
    const ctx = JSON.parse(contextJson);
    parentPort.postMessage({
      id,
      payload: {
        ok: true,
        stdout: 'ctx-ok\n',
        stderr: '',
        result: {
          memberCount: Array.isArray(ctx.document?.members) ? ctx.document.members.length : 0,
          unitLength: ctx.units?.length ?? 'm',
        },
      },
    });
    return;
  }
  parentPort.postMessage({
    id,
    payload: { ok: true, stdout: 'ok:' + code + '\n', stderr: '', result: { code } },
  });
});
`

describe('Pyodide runtime resolution & integrity', () => {
  it('resolves POSIX and Windows default cache directories', () => {
    const posix = resolveDefaultPyodideCacheDir({
      platform: 'linux',
      homeDir: '/home/tester',
      version: '0.27.5',
    })
    assert.equal(posix, join('/home/tester', '.bio', 'runtime', 'pyodide', '0.27.5'))

    const win = resolveDefaultPyodideCacheDir({
      platform: 'win32',
      homeDir: 'C:\\Users\\tester',
      env: { APPDATA: 'C:\\Users\\tester\\AppData\\Roaming' },
      version: '0.27.5',
    })
    assert.equal(win, join('C:\\Users\\tester\\AppData\\Roaming', 'BiO', 'runtime', 'pyodide', '0.27.5'))
  })

  it('reports missing runtime with actionable hint and detects complete dir + numpy + SHA-256', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bio-pyodide-test-'))
    try {
      const missing = inspectPyodideRuntime({
        env: { [PYODIDE_DIR_ENV]: dir },
        allowPackageFallback: false,
      })
      assert.equal(missing.ready, false)
      assert.equal(missing.source, 'missing')
      assert.deepEqual(missing.missingFiles, [...REQUIRED_PYODIDE_FILES])
      assert.ok(missing.actionableHint?.includes('设置 → Python 沙箱'))
      assert.ok(!missing.actionableHint?.includes(PYODIDE_DIR_ENV))

      // 填充必需核心文件 + numpy wheel
      const manifest = []
      for (const file of REQUIRED_PYODIDE_FILES) {
        const content = `stub:${file}`
        writeFileSync(join(dir, file), content, 'utf8')
        manifest.push({
          file,
          sha256: createHash('sha256').update(content).digest('hex'),
        })
      }
      writeFileSync(join(dir, 'numpy-2.0.2-cp312-cp312-pyodide.whl'), 'wheel', 'utf8')

      const ready = inspectPyodideRuntime({
        env: { [PYODIDE_DIR_ENV]: dir },
        allowPackageFallback: false,
      })
      assert.equal(ready.ready, true)
      assert.equal(ready.source, 'env')
      assert.equal(ready.missingFiles.length, 0)
      assert.equal(ready.numpyAvailable, true)
      assert.ok(ready.totalBytes > 0)

      // SHA-256 校验通过与篡改检出
      assert.equal(verifyRuntimeManifest(dir, manifest).ok, true)
      assert.equal(computeFileSha256(join(dir, 'pyodide.mjs')), manifest[0]!.sha256)

      const tampered = verifyRuntimeManifest(dir, [
        { file: 'pyodide.mjs', sha256: '0'.repeat(64) },
      ])
      assert.equal(tampered.ok, false)
      assert.equal(tampered.mismatches.length, 1)

      // 清理缓存
      assert.equal(clearPyodideCache(dir).removed, true)
      assert.equal(clearPyodideCache(dir).removed, false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('PythonSandboxRunner security, timeout & resource limits', () => {
  it('validates input size, package whitelist, and missing runtime explicitly', async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'bio-pyodide-empty-'))
    const runner = new PythonSandboxRunner({
      runtimeDir: emptyDir,
      env: {},
      allowPackageFallback: false,
      enableNumpy: false,
    })
    try {
      const emptyRes = await runner.runAnalysis({ code: '   ' })
      assert.equal(emptyRes.ok, false)
      assert.equal(emptyRes.error?.code, 'invalid-input')

      const bigRes = await runner.runAnalysis({
        code: 'x = 1\n'.repeat(Math.ceil(SANDBOX_LIMITS.maxCodeBytes / 4)),
      })
      assert.equal(bigRes.ok, false)
      assert.equal(bigRes.error?.code, 'invalid-input')

      const badPkg = await runner.runAnalysis({
        code: 'print(1)',
        packages: ['requests' as unknown as PythonAllowedPackage],
      })
      assert.equal(badPkg.ok, false)
      assert.equal(badPkg.error?.code, 'invalid-input')

      const disabledNumpy = await runner.runAnalysis({
        code: 'import numpy',
        packages: ['numpy'],
      })
      assert.equal(disabledNumpy.ok, false)
      assert.equal(disabledNumpy.error?.code, 'invalid-input')

      const unavailable = await runner.runAnalysis({ code: 'print(1 + 1)' })
      assert.equal(unavailable.ok, false)
      assert.equal(unavailable.source, 'python-sandbox')
      assert.equal(unavailable.error?.code, 'runtime-unavailable')
      assert.ok(unavailable.error?.message.includes('设置 → Python 沙箱'))
      assert.ok(!unavailable.error?.message.includes(PYODIDE_DIR_ENV))
    } finally {
      await runner.dispose()
      rmSync(emptyDir, { recursive: true, force: true })
    }
  })

  it('terminates infinite-loop Worker on hard timeout and auto-recovers on next call', async () => {
    const runner = new PythonSandboxRunner({
      workerScript: TEST_WORKER_SCRIPT,
      defaultTimeoutMs: 1_000,
    })
    try {
      const hung = await runner.runAnalysis({ code: '__HANG__', timeoutMs: 1_000 })
      assert.equal(hung.ok, false)
      assert.equal(hung.error?.code, 'timeout')

      // 下一轮必须自动重建干净 Worker 并成功返回
      const recovered = await runner.runAnalysis({ code: 'after-timeout' })
      assert.equal(recovered.ok, true)
      assert.equal(recovered.stdout, 'ok:after-timeout\n')
      assert.deepEqual(recovered.result, { code: 'after-timeout' })
    } finally {
      await runner.dispose()
    }
  })

  it('recovers from unexpected Worker crash and enforces stdout/result size caps', async () => {
    const runner = new PythonSandboxRunner({
      workerScript: TEST_WORKER_SCRIPT,
      contextProvider: async () => ({
        document: { members: [{ id: 'M1' }, { id: 'M2' }] },
        units: { length: 'mm' },
      }),
    })
    try {
      const crashed = await runner.runAnalysis({ code: '__CRASH__' })
      assert.equal(crashed.ok, false)
      assert.equal(crashed.error?.code, 'runtime-error')

      // 崩溃后自动恢复并正确透传只读上下文快照
      const ctxRes = await runner.runAnalysis({ code: '__ECHO_CTX__', context: ['document'] })
      assert.equal(ctxRes.ok, true)
      assert.deepEqual(ctxRes.result, { memberCount: 2, unitLength: 'mm' })

      // stdout > 8 KB 自动截断
      const bigStdout = await runner.runAnalysis({ code: '__HUGE_STDOUT__' })
      assert.equal(bigStdout.ok, true)
      assert.equal(bigStdout.truncated, true)
      assert.ok(Buffer.byteLength(bigStdout.stdout, 'utf8') <= SANDBOX_LIMITS.maxStdoutBytes)

      // result > 64 KB 明确拒绝
      const bigResult = await runner.runAnalysis({ code: '__HUGE_RESULT__' })
      assert.equal(bigResult.ok, false)
      assert.equal(bigResult.error?.code, 'output-too-large')
    } finally {
      await runner.dispose()
    }
  })

  it('collects ops up to maxBatchOps in runBatchScript and rejects >200 ops or malformed ops', async () => {
    const runner = new PythonSandboxRunner({ workerScript: TEST_WORKER_SCRIPT })
    try {
      const ok200 = await runner.runBatchScript({ code: '__BATCH_200__' })
      assert.equal(ok200.ok, true)
      assert.equal(ok200.ops.length, SANDBOX_LIMITS.maxBatchOps)

      const over201 = await runner.runBatchScript({ code: '__BATCH_201__' })
      assert.equal(over201.ok, false)
      assert.equal(over201.ops.length, 0)
      assert.equal(over201.error?.code, 'output-too-large')

      const badOp = await runner.runBatchScript({ code: '__BATCH_BAD_OP__' })
      assert.equal(badOp.ok, false)
      assert.equal(badOp.ops.length, 0)
      assert.equal(badOp.error?.code, 'invalid-input')
    } finally {
      await runner.dispose()
    }
  })

  it('runBatchOps invokes executor, skips on Python error, and reports batch-unavailable when unset', async () => {
    const runner = new PythonSandboxRunner({ workerScript: TEST_WORKER_SCRIPT })
    try {
      // 1. 未设置 executor 时显式返回 batch-unavailable（不静默成功）
      const noExecutor = await runner.runBatchOps({ code: '__BATCH_OK__', label: 'frame' })
      assert.equal(noExecutor.ok, false)
      assert.equal(noExecutor.error?.code, 'batch-unavailable')
      assert.equal(noExecutor.ops.length, 2)
      assert.equal(noExecutor.appliedCount, 0)
      assert.equal(noExecutor.recorded, false)
      assert.equal(noExecutor.canUndo, false)

      // 2. Python 脚本报错时绝不调用 executor
      let executorCalls = 0
      const pyFailed = await runner.runBatchOps(
        { code: '__PY_ERR__' },
        async () => {
          executorCalls += 1
          return { ok: true, appliedCount: 1, recorded: true, canUndo: true }
        },
      )
      assert.equal(executorCalls, 0)
      assert.equal(pyFailed.ok, false)
      assert.equal(pyFailed.ops.length, 0)
      assert.equal(pyFailed.appliedCount, 0)
      assert.equal(pyFailed.recorded, false)
      assert.equal(pyFailed.canUndo, false)
      assert.equal(pyFailed.error?.code, 'runtime-error')

      // 3. 正常收集 ops 并委托给 executor，透传 label/stdout/result/appliedCount/recorded/canUndo
      let capturedOps: readonly PythonBatchOp[] = []
      let capturedLabel: string | undefined
      const applied = await runner.runBatchOps(
        { code: '__BATCH_OK__', label: 'portal-frame' },
        async ({ ops, label }) => {
          capturedOps = ops
          capturedLabel = label
          return {
            ok: true,
            appliedCount: ops.length,
            recorded: true,
            canUndo: true,
          }
        },
      )
      assert.equal(applied.ok, true)
      assert.equal(applied.source, 'python-sandbox')
      assert.equal(capturedLabel, 'portal-frame')
      assert.equal(capturedOps.length, 2)
      assert.equal(applied.ops.length, 2)
      assert.equal(applied.appliedCount, 2)
      assert.equal(applied.recorded, true)
      assert.equal(applied.canUndo, true)
      assert.equal(applied.stdout, 'emitted 2 ops\n')
      assert.deepEqual(applied.result, { count: 2 })

      // 4. executor 返回策略拒绝/回滚时透传详情
      const rejected = await runner.runBatchOps(
        { code: '__BATCH_OK__' },
        async ({ ops }) => ({
          ok: false,
          appliedCount: 0,
          recorded: false,
          canUndo: false,
          rolledBack: true,
          ops,
          rejectedOps: [{ index: 1, tool: 'struct.add_member', reason: 'policy-rejected' }],
          error: {
            code: 'policy-rejected',
            message: '操作被策略拒绝',
            failedAtIndex: 1,
            tool: 'struct.add_member',
          },
        }),
      )
      assert.equal(rejected.ok, false)
      assert.equal(rejected.rolledBack, true)
      assert.equal(rejected.rejectedOps?.length, 1)
      assert.equal(rejected.error?.code, 'policy-rejected')
      assert.equal(rejected.error?.failedAtIndex, 1)
    } finally {
      await runner.dispose()
    }
  })
})

describe('BIO_PYTHON_BOOTSTRAP execution semantics (Python 3 verification)', () => {
  it('computes engineering quantities, enforces deep-copy snapshot, blocks network & emit in analysis mode', (t) => {
    const probe = spawnSync('python3', ['--version'], { encoding: 'utf8' })
    if (probe.status !== 0) {
      t.skip('python3 not available in test environment')
      return
    }

    const driver = `
${BIO_PYTHON_BOOTSTRAP}
import json, sys

ctx = json.dumps({
    "document": {
        "members": [
            {"id": "M1", "sectionId": "H400x200", "start": [0, 0, 0], "end": [6, 0, 0]},
            {"id": "M2", "sectionId": "H400x200", "start": [6, 0, 0], "end": [6, 8, 0]},
            {"id": "M3", "sectionId": "H300x150", "start": [0, 0, 0], "end": [0, 0, 4]},
        ]
    },
    "selection": {"members": ["M1"]},
    "units": {"length": "m", "force": "kN"}
})

# 1. 工程量按截面汇总 + 只读快照防篡改
code_calc = """
import math, bio
doc = bio.get_document()
summary = {}
for m in doc["members"]:
    sec = m["sectionId"]
    summary[sec] = round(summary.get(sec, 0.0) + math.dist(m["start"], m["end"]), 3)
doc["members"].clear()  # 尝试篡改只读快照
assert len(bio.get_document()["members"]) == 3
print("sections:", len(summary))
bio.set_result({"length_by_section_m": summary, "selected": bio.get_selection()["members"]})
"""
r1 = json.loads(_bio_execute_sandboxed(code_calc, ctx, "analysis", 8192, 8192, 65536, 200))
assert r1["ok"] is True, r1
assert r1["result"] == {"length_by_section_m": {"H400x200": 14.0, "H300x150": 4.0}, "selected": ["M1"]}, r1
assert "sections: 2" in r1["stdout"]

# 2. 网络请求必须被阻断
code_net = """
import urllib.request
urllib.request.urlopen("https://example.com")
"""
r2 = json.loads(_bio_execute_sandboxed(code_net, ctx, "analysis", 8192, 8192, 65536, 200))
assert r2["ok"] is False, r2
assert "PermissionError" in r2["error"]["message"], r2

# 3. analysis 模式下禁止调用 bio.emit()
code_emit = """
import bio
bio.emit("struct.add_member", {"start": [0,0,0], "end": [1,0,0]})
"""
r3 = json.loads(_bio_execute_sandboxed(code_emit, ctx, "analysis", 8192, 8192, 65536, 200))
assert r3["ok"] is False, r3
assert "PermissionError" in r3["error"]["message"], r3

# 4. NaN 结果必须被拒绝（严格 JSON）
code_nan = "RESULT = {'bad': float('nan')}"
r4 = json.loads(_bio_execute_sandboxed(code_nan, ctx, "analysis", 8192, 8192, 65536, 200))
assert r4["ok"] is False, r4
assert "JSON-serializable" in r4["error"]["message"], r4

# 5. batch 模式下 bio.emit() 收集至多 max_batch_ops 条；第 201 条报错
code_batch_200 = """
import bio
for i in range(200):
    bio.emit("struct.add_node", {"id": f"N{i}", "x": i, "y": 0, "z": 0})
bio.set_result({"emitted": 200})
"""
r5 = json.loads(_bio_execute_sandboxed(code_batch_200, ctx, "batch", 8192, 8192, 65536, 200))
assert r5["ok"] is True, r5
assert len(r5["ops"]) == 200, len(r5["ops"])
assert r5["result"] == {"emitted": 200}, r5

code_batch_201 = """
import bio
for i in range(201):
    bio.emit("struct.add_node", {"id": f"N{i}"})
"""
r6 = json.loads(_bio_execute_sandboxed(code_batch_201, ctx, "batch", 8192, 8192, 65536, 200))
assert r6["ok"] is False, r6
assert "exceeded maximum batch limit" in r6["error"]["message"], r6
assert "ops" not in r6, r6

# 6. batch 模式下 bio.emit() 非法参数（非 dict、空 tool_name、NaN/Inf/非 JSON 对象）必须在 Python 内捕获并保留 stdout 与 traceback
for bad_label, bad_code, expected_substr in [
    (
        "non-dict-list",
        'import bio\\nprint("trace-non-dict-list")\\nbio.emit("struct.add_node", [1, 2, 3])',
        "args must be a dict",
    ),
    (
        "non-dict-int",
        'import bio\\nprint("trace-non-dict-int")\\nbio.emit("struct.add_node", 42)',
        "args must be a dict",
    ),
    (
        "empty-tool",
        'import bio\\nprint("trace-empty-tool")\\nbio.emit("   ", {"x": 0})',
        "non-empty tool_name",
    ),
    (
        "nan-arg",
        'import bio\\nprint("trace-nan-arg")\\nbio.emit("struct.add_node", {"x": float("nan")})',
        "JSON-serializable",
    ),
    (
        "inf-arg",
        'import bio\\nprint("trace-inf-arg")\\nbio.emit("struct.add_node", {"x": float("inf")})',
        "JSON-serializable",
    ),
    (
        "non-json-object",
        'import bio\\nprint("trace-non-json-object")\\nbio.emit("struct.add_node", {"x": object()})',
        "JSON-serializable",
    ),
]:
    res_bad = json.loads(_bio_execute_sandboxed(bad_code, ctx, "batch", 8192, 8192, 65536, 200))
    assert res_bad["ok"] is False, (bad_label, res_bad)
    assert res_bad["error"]["code"] == "runtime-error", (bad_label, res_bad)
    assert expected_substr in res_bad["error"]["message"], (bad_label, res_bad)
    assert f"trace-{bad_label}" in res_bad["stdout"], (bad_label, res_bad)
    assert res_bad["error"].get("traceback") and "bio.emit" in res_bad["error"]["traceback"], (bad_label, res_bad)
    assert "ops" not in res_bad, (bad_label, res_bad)

print("ALL_PYTHON_CHECKS_PASSED")
`
    const res = spawnSync('python3', ['-c', driver], { encoding: 'utf8' })
    assert.equal(res.status, 0, `python3 failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`)
    assert.ok(res.stdout.includes('ALL_PYTHON_CHECKS_PASSED'))
  })
})

describe('PythonSandboxPlugin Cordis host & ToolRegistry integration', () => {
  it('registers python.run_analysis (read) and python.run_batch_ops (reversible) and cleans up on dispose', async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'bio-pyodide-host-'))
    const host = createHost()
    try {
      const fork = host.ctx.plugin(PythonSandboxPlugin, { runtimeDir: emptyDir })
      await host.start()

      const analysisTool = host.ctx.bio.tools.get('python.run_analysis')
      assert.ok(analysisTool !== undefined, 'python.run_analysis should be registered')
      assert.equal(analysisTool.impact, 'read')
      assert.equal(analysisTool.execution, 'server')

      const batchTool = host.ctx.bio.tools.get('python.run_batch_ops')
      assert.ok(batchTool !== undefined, 'python.run_batch_ops should be registered')
      assert.equal(batchTool.impact, 'reversible')
      assert.equal(batchTool.execution, 'server')

      const value = (await analysisTool.execute(
        { code: 'RESULT = 1 + 1' },
        { callId: 'test-1', caller: 'agent' },
      )) as { ok: boolean; source: string; error?: { code: string } }
      assert.equal(value.ok, false)
      assert.equal(value.source, 'python-sandbox')
      assert.equal(value.error?.code, 'runtime-unavailable')

      const rendered = analysisTool.output?.render({ code: 'RESULT = 1 + 1' }, value) ?? []
      assert.equal(rendered.length, 1)
      assert.equal(rendered[0]?.type, 'text')
      if (rendered[0]?.type === 'text') {
        assert.ok(rendered[0].text.includes('runtime-unavailable'))
      }

      // 通过 service 暴露 setBatchExecutor / runBatchOps 并验证工具 render 细节
      const service = pluginContext(host.ctx).pythonSandbox
      assert.ok(service !== undefined)
      service.setBatchExecutor(async ({ ops }) => ({
        ok: true,
        appliedCount: ops.length,
        recorded: true,
        canUndo: true,
      }))
      const batchRes = (await batchTool.execute(
        { code: 'import bio\nbio.emit("struct.add_node", {"x": 0})', label: 'test-batch' },
        { callId: 'test-2', caller: 'agent' },
      )) as PythonRunBatchOpsOutput
      assert.equal(batchRes.ok, false)
      assert.equal(batchRes.error?.code, 'runtime-unavailable')

      const renderedBatch =
        batchTool.output?.render(
          { code: 'bio.emit(...)' },
          {
            ok: false,
            source: 'python-sandbox',
            durationMs: 12,
            stdout: 'hello-batch',
            stderr: '',
            ops: [{ tool: 'struct.add_node', args: {} }],
            appliedCount: 0,
            recorded: false,
            canUndo: false,
            rolledBack: true,
            rejectedOps: [{ index: 0, tool: 'struct.add_node', reason: 'not allowed' }],
            error: { code: 'policy-rejected', message: 'rejected', failedAtIndex: 0, tool: 'struct.add_node' },
          } satisfies PythonRunBatchOpsOutput,
        ) ?? []
      assert.equal(renderedBatch.length, 1)
      if (renderedBatch[0]?.type === 'text') {
        assert.ok(renderedBatch[0].text.includes('appliedCount=0'))
        assert.ok(renderedBatch[0].text.includes('recorded=false'))
        assert.ok(renderedBatch[0].text.includes('canUndo=false'))
        assert.ok(renderedBatch[0].text.includes('not allowed'))
        assert.ok(renderedBatch[0].text.includes('hello-batch'))
      }

      // 卸载插件后工具应注销（支持热重载）
      await fork.dispose()
      assert.equal(host.ctx.bio.tools.get('python.run_analysis'), undefined)
      assert.equal(host.ctx.bio.tools.get('python.run_batch_ops'), undefined)
    } finally {
      await host.stop()
      rmSync(emptyDir, { recursive: true, force: true })
    }
  })
})
