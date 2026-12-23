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
 * `local-u`（轴向分布荷载）接通后的派生—内核对拍（[ADR-0021](../../../docs/adr/0021-sign-conventions.md) §5.6）。
 *
 * `frame3d` 的能力声明自本次迁移起在契约包里（`FRAME3D_ELEMENT_TYPE`），
 * 派生层的早失败守卫与本适配层的 IR 校验读的是**同一份**
 * `supportedLoadComponents`——迁移前派生层只能镜像 `[1, 2]`，那才是本文件
 * 最初要钉的"两份声明不漂移"。
 *
 * 内核轴向分布荷载（`setFrameLoad("x")`）接通后，本测试钉住的是完整链路：
 *  - `local-u` 线荷载派生到 `ElementLoad.components[0]`；
 *  - 适配层用真实 `setFrameLoad("x")` 把轴向分布交给 femrs，且求解完成；
 *  - 横向分量仍按原路径正常求解。
 * 声明与守卫的"不支持分量 0"路径仍由 `bio-struct-model` 的派生测试覆盖
 * （自定义类型/其它单元）；声明本身由 `bio-struct-analysis` 的
 * `单元类型：frame3d 的声明逐字段（含轴向 qx 接通后的分量集）` 钉住。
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

test('local-1 轴向线荷载：派生写出 qx，femrs 用 setFrameLoad("x") 求解', { skip: SKIP }, async () => {
  // 派生：local-u 写到 ElementLoad.components[0]。内置 frame3d 已声明分量 0，
  // 不再触发 line-load-axial-unsupported。
  const derived = deriveAnalysisModel(beamWithLineLoad('local-u')).model
  const axialCase = derived.cases?.find((candidate) => candidate.name === '恒载')
  assert.deepEqual(
    axialCase?.elementLoads?.[0]?.components,
    [-8000, 0, 0, 0, 0, 0],
    'local-u 线荷载应落到轴向分量 0',
  )

  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const baseModel = {
    ...derived,
    restraints: [{ node: 1, fixed: 0b111111 }],
  }

  // 真机：本工况的轴向均布荷载走 setFrameLoad("x")，不能静默丢成 0。
  const result = await solver.solve(baseModel)
  assert.ok(caseResultOf(result, '恒载') !== undefined, '轴向线荷载工况应完成求解')

  // 反向确认横向分量仍按原路径正常求解。
  for (const components of [
    [0, 1000, 0, 0, 0, 0],
    [0, 0, 1000, 0, 0, 0],
  ]) {
    const lateral = await solver.solve({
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
    assert.ok(caseResultOf(lateral, '横向') !== undefined, `分量 [${components.join(', ')}] 应能求解`)
  }
})
