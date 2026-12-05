import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { caseResultOf } from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModel } from '@building-in-one/bio-struct-model'
import type { StructModel } from '@building-in-one/bio-struct-model'
import type { LoadDirection } from '@building-in-one/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { materialOf, rectFrameSection } from './test-support.ts'

/**
 * `local-x`（轴向分布荷载）的两层守卫对拍（[ADR-0021](../../../docs/adr/0021-sign-conventions.md) §5.6）。
 *
 * `frame3d` 的能力声明自本次迁移起在契约包里（`FRAME3D_ELEMENT_TYPE`），
 * 派生层的早失败守卫与本适配层的 IR 校验读的是**同一份**
 * `supportedLoadComponents`——迁移前派生层只能镜像 `[1, 2]`，那才是本文件
 * 最初要钉的"两份声明不漂移"。
 *
 * 单份来源之后，本测试的价值变成**钉住派生守卫与适配层实际行为一致**：
 *  - 第 1 段：派生层说"不支持 qx"——它读声明，在派生期就失败；
 *  - 第 2 段：适配层收到手写 IR 的 qx 时也确实拒绝——它读同一份声明做校验；
 *  - 第 3 段：反方向确认 qy/qz 真能算，证明拒绝不是"一律拒绝"。
 * 声明本身逐字段不变由 `bio-struct-analysis` 的
 * `单元类型：frame3d 的声明逐字段不变（迁移闸门）` 钉住。
 *
 * 若内核将来接通 qx：第 2 段会红（`element-load-component-unsupported` 不再出现），
 * 提醒同时放宽 `FRAME3D_ELEMENT_TYPE.supportedLoadComponents` 与派生层守卫用例。
 */

/**
 * femrs WASM 产物的路径。
 *
 * 与 `femrs.integration.test.ts` 同一套探测规则：`FEMRS_MODULE` 优先，
 * 找不到就跳过真机用例（显式给了却不存在则直接失败，不静默跳过）。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}
const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]
const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

/** 单根水平梁（沿全局 +X，局部 x = 杆轴）；`direction` 缺省时不挂线荷载。 */
function beamWithLineLoad(direction?: LoadDirection): StructModel {
  const loads =
    direction === undefined
      ? []
      : [{ kind: 'line' as const, member: 1, direction, q: -8000 }]
  return {
    name: '局部轴守卫',
    frameSections: [rectFrameSection('sec-2', '梁 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3.0e10 })],
    members: [{ id: 1, kind: 'frame', sectionId: 'sec-2', points: [[0, 0, 0], [6, 0, 0]] }],
    patterns:
      direction === undefined
        ? []
        : [{ id: 10, name: '恒载样式', kind: 'dead', loads }],
    loadCases:
      direction === undefined
        ? []
        : [{ name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } }],
  }
}

test('local-1 守卫：派生期提前失败，且与 femrs 的行为一致', { skip: SKIP }, async () => {
  // ── 1) 派生层：local-x 在派生期就失败，不产出"等校验才报错"的 IR ──
  // 若这条被破坏，本测试会怎样失败：守卫被删掉时 derive 不再抛错，
  // 下面的 assert.throws 会以"Missing expected exception"变红。
  assert.throws(
    () => deriveAnalysisModel(beamWithLineLoad('local-x')),
    /line-load-axial-unsupported[\s\S]*frame3d 声明 \[1, 2\]/,
  )

  // 派生层没有失败时才会走到这里，所以先确认正常模型能派生。
  const derived = deriveAnalysisModel(beamWithLineLoad()).model
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const baseModel = {
    ...derived,
    restraints: [{ node: 1, fixed: 0b111111 }],
  }

  // ── 2) 适配层：手写 IR 的 qx 仍被拒绝，声明集不含下标 0 ──
  // 若这条被破坏，本测试会怎样失败：内核接通 qx 后 solve 会成功，
  // assert.rejects 会红——那正是"派生层镜像表要跟着放宽"的信号。
  await assert.rejects(
    () =>
      solver.solve({
        ...baseModel,
        cases: [
          {
            name: '轴向',
            type: 'linear-static',
            spec: { type: 'linear-static' },
            elementLoads: [{ element: 1, components: [1000, 0, 0, 0, 0, 0] }],
          },
        ],
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /element-load-component-unsupported/)
      assert.match(error.message, /分量下标 0 非零/)
      assert.match(error.message, /只声明支持下标 1、2/)
      return true
    },
  )

  // ── 3) 反向：qy / qz 被接受，声明集恰为 {1, 2} ──
  // 如果镜像表写大了（例如 [0,1,2]），第 2 段会红；写小了（例如 [1]）这里会红。
  for (const components of [
    [0, 1000, 0, 0, 0, 0],
    [0, 0, 1000, 0, 0, 0],
  ]) {
    const result = await solver.solve({
      ...baseModel,
      cases: [
        {
          name: '横向',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          elementLoads: [{ element: 1, components }],
        },
      ],
    })
    assert.ok(caseResultOf(result, '横向') !== undefined, `分量 [${components.join(', ')}] 应能求解`)
  }
})
