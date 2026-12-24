/**
 * 求解失败稳定错误码的分类（B-12②）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SolveBackendError } from './solve-backend.ts'
import { classifySolveFailureMessage, solveFailureCode } from './solve-errors.ts'

test('消息分类：工况不存在 / 分析模型不自洽 / 模态未收敛 / sidecar 超时', () => {
  assert.equal(
    classifySolveFailureMessage('工况 "雪载" 不存在，无法只解该工况。当前模型有 2 个工况："恒载"、"风载"。'),
    'case-not-found',
  )
  assert.equal(classifySolveFailureMessage('工况不存在：雪载；请检查工况名'), 'case-not-found')
  assert.equal(
    classifySolveFailureMessage('派生出的分析模型不自洽（1 项），拒绝求解：\n- [x]'),
    'analysis-model-invalid',
  )
  assert.equal(
    classifySolveFailureMessage('模态特征值迭代未收敛（converged=false）：频率与振型可能未达到求解精度'),
    'modal-not-converged',
  )
  assert.equal(
    classifySolveFailureMessage('femrs sidecar 请求超时（120000 ms，id=req-1）。'),
    'sidecar-timeout',
  )
  assert.equal(classifySolveFailureMessage('求解器崩了'), undefined)
})

test('solveFailureCode：保留后端稳定码，只细分笼统 solve-failed 与普通 Error', () => {
  assert.equal(
    solveFailureCode(new SolveBackendError('sidecar-timeout', 'femrs sidecar 请求超时（120 ms，id=1）。')),
    'sidecar-timeout',
  )
  assert.equal(
    solveFailureCode(new SolveBackendError('wasm-missing', '缺内核')),
    'wasm-missing',
  )
  assert.equal(
    solveFailureCode(
      new SolveBackendError('solve-failed', '工况 "雪载" 不存在，无法只解该工况。当前模型有 2 个工况。'),
    ),
    'case-not-found',
  )
  assert.equal(
    solveFailureCode(new SolveBackendError('solve-failed', '求解器崩了')),
    'solve-failed',
  )
  assert.equal(
    solveFailureCode(new Error('派生出的分析模型不自洽（1 项），拒绝求解')),
    'analysis-model-invalid',
  )
  assert.equal(solveFailureCode('奇怪的字符串'), 'solve-failed')
})
