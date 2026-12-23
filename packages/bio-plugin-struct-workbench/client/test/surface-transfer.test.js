/**
 * 面荷载导荷（ADR-0077）的客户端解释：三处界面（编辑器 / 检查器 / 模型树）
 * 共用这一份，锁住旧文档默认值与导荷摘要，避免各自猜。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  patternSurfaceTransferSummary,
  resolveSurfaceTransfer,
  surfaceTransferText,
} from '../surface-transfer.js'

test('旧文档无 transfer：只导荷面 → 到框架 + auto，其余 → 到壳', () => {
  const loadOnly = resolveSurfaceTransfer({}, { kind: 'surface', surface: { behavior: 'none' } })
  assert.equal(loadOnly.target, 'frames')
  assert.equal(loadOnly.distribution, 'auto')
  assert.equal(loadOnly.legacy, true)
  assert.equal(loadOnly.malformed, false)

  const shell = resolveSurfaceTransfer({}, { kind: 'surface' })
  assert.equal(shell.target, 'shell')
  assert.equal(shell.distribution, undefined)
  assert.equal(shell.legacy, true)
})

test('显式 transfer：到框架缺 distribution 按 auto；非 frames 带 distribution 标为 malformed', () => {
  const frames = resolveSurfaceTransfer(
    { transfer: { target: 'frames' } },
    { kind: 'surface' },
  )
  assert.equal(frames.target, 'frames')
  assert.equal(frames.distribution, 'auto')
  assert.equal(frames.legacy, false)
  assert.equal(frames.originalHadDistribution, false)
  assert.equal(frames.malformed, false)
  assert.equal(surfaceTransferText({ transfer: { target: 'frames' } }, { kind: 'surface' }), '到框架 · 自动（旧文档兼容）')

  const malformed = resolveSurfaceTransfer(
    { transfer: { target: 'shell', distribution: 'two-way' } },
    { kind: 'surface' },
  )
  assert.equal(malformed.target, 'shell')
  assert.equal(malformed.malformed, true)
})

test('模型树导荷摘要：按目标 / 分布计数，旧文档默认也计入', () => {
  const document = {
    members: [
      { id: 1, kind: 'surface', surface: { behavior: 'none' } },
      { id: 2, kind: 'surface' },
    ],
  }
  const pattern = {
    loads: [
      { kind: 'surface', member: 1, direction: 'gravity', q: -1000 },
      { kind: 'surface', member: 2, direction: 'gravity', q: -1000 },
      {
        kind: 'surface',
        member: 2,
        direction: 'gravity',
        q: -1000,
        transfer: { target: 'frames', distribution: 'one-way' },
      },
    ],
  }
  const summary = patternSurfaceTransferSummary(pattern, document)
  assert.match(summary, /面荷载导荷/)
  assert.match(summary, /到框架 2（单向 1、自动（旧文档兼容） 1）/)
  assert.match(summary, /到壳 1/)
})
