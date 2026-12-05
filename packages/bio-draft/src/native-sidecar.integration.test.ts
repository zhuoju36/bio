import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createDraftNativeSidecarBackend } from './native-sidecar-backend.ts'
import type { DraftSidecarHeader } from './native-sidecar-backend.ts'

/**
 * 真实 DWG 的联调测试：**文件 / 二进制不存在就 skip**（CI 与干净 clone 不该挂）。
 *
 * 用的是 218MB / 356 万图元的真实桁架布置图（桌面端 sidecar 的目标场景）。
 * 只取前 2000 个顶层图元并跳过块定义，避免测试把 3.5M 图元全组装进 Node；
 * 完整规模与耗时的实测数字见 draft-rs `crates/draft-sidecar/README.md`。
 */
const HERE = dirname(fileURLToPath(import.meta.url))

const SIDECAR_CANDIDATES = [
  // 显式指定（CI / worktree 布局）
  ...(typeof process.env.DRAFT_SIDECAR_BIN === 'string' && process.env.DRAFT_SIDECAR_BIN !== ''
    ? [resolve(process.env.DRAFT_SIDECAR_BIN)]
    : []),
  resolve(HERE, '../../../draft-rs/target/release/draft-sidecar'),
  resolve(HERE, '../../../../draft-rs/target/release/draft-sidecar'),
  resolve(process.cwd(), '../draft-rs/target/release/draft-sidecar'),
]

const DWG_CANDIDATES = [
  ...(typeof process.env.BIO_DRAFT_REAL_DWG === 'string' && process.env.BIO_DRAFT_REAL_DWG !== ''
    ? [resolve(process.env.BIO_DRAFT_REAL_DWG)]
    : []),
  '/home/zhuoju36/workspace/strut-helper/TS-1区-1H主桁架--布置图、构件图.dwg',
]

const SIDECAR = SIDECAR_CANDIDATES.find((candidate) => existsSync(candidate))
const DWG = DWG_CANDIDATES.find((candidate) => existsSync(candidate))

const SKIP =
  SIDECAR === undefined
    ? '未找到 draft-sidecar 二进制（先在 draft-rs 执行 cargo build --release -p draft-sidecar）'
    : DWG === undefined
      ? '未找到真实 DWG 夹具（可用 BIO_DRAFT_REAL_DWG 指定）'
      : false

test('集成：真实 218MB DWG 可被 sidecar 解析并组装成 DraftDocument', { skip: SKIP }, async () => {
  const backend = createDraftNativeSidecarBackend({ binPath: SIDECAR! })
  let header: DraftSidecarHeader | undefined
  let entityEvents = 0

  const document = await backend.openStream(
    DWG!,
    {
      header: (value) => {
        header = value
      },
      entity: () => {
        entityEvents += 1
      },
    },
    {
      maxEntities: 2000,
      noBlocks: true,
      timeoutMs: 300_000,
    },
  )

  assert.ok(header, '应收到 header 行')
  assert.equal(header!.protocol, 1)
  assert.equal(header!.format, 'dwg')
  assert.ok(header!.counts.entities > 3_000_000, `文件图元总数应超过 300 万: ${header!.counts.entities}`)
  assert.ok(header!.layers.length > 0)

  assert.equal(document.format, 'dwg')
  assert.equal(document.entities().length, 2000, '--max-entities 2000 只组装 2000 个顶层图元')
  assert.equal(entityEvents, 2000)
  assert.ok(document.layers.length > 0)
  assert.ok(document.bbox !== null, '截断后的图元仍应给出包围盒')
  assert.equal(document.blocks.length, 0, 'noBlocks 时不组装块定义')
  // 图元字段来自 draft-io 压平口径：至少每条都有 kind / 图层 / 坐标
  for (const entity of document.entities()) {
    assert.equal(typeof entity.kind, 'string')
    assert.equal(typeof entity.layer, 'string')
    assert.ok(Array.isArray(entity.points))
  }
})
