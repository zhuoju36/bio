/**
 * **Link 真机回归**：悬臂 + 竖柱 两个算例的逐位对拍。
 *
 * 用户实测的两个算例（本文件用 `Object.is` 逐位断言，不是容差）：
 *
 * | 模型 | 派生单元 | `max uz`（跨全部结点、按绝对值取最大） |
 * |---|---|---|
 * | 悬臂梁 + 竖柱（无 Link） | `{ frame3d: 2 }` | `-0.000014770952250009266` |
 * | 再加一条 `kz = 1e6` 的 Link | `{ frame3d: 2, link: 1 }` | `-0.000014760051249398638` |
 *
 * 几何（两根构件都是 300×600、C30，节点坐标相同）：
 *
 * ```
 *                (6,0,4)  ← 梁 j 端 + 柱 j 端（共用结点）
 *                   │
 *  (0,0,4) ────────┤      梁：沿 X 的 6 m 悬臂，i 端固定
 *                   │      柱：竖柱 4 m，i 端固定
 *                (6,0,0)
 * ```
 *
 * 荷载：梁 j 端 20 kN 向下（-Z）。
 *
 * ## 为什么 Link 带来 +1e6 的刚度
 *
 * 带 Link 的算例把 Link 的两个端点放在 (6,0,4) 与 (6,0,0)：前者是梁/柱共用
 * 结点，后者是柱底固定结点（已有支座）。于是 `kz = 1e6` 是**并联**在这个
 * 结点的竖向自由度上，位移满足 `u = P / (K_结构 + 1e6)`：
 *
 * ```
 * P / -0.000014770952250009266 = 1354008845.2988842 N/m
 * P / -0.000014760051249398638 = 1355008845.2988842 N/m
 * 差 = 1000000.0000000 N/m（正好是 Link 的 kz）
 * ```
 *
 * 这也解释了为什么"悬臂端 → 1 mm 外自由点"的写法会 `MATRIX_SINGULAR`：
 * 那个自由点只有 Link 的 6 个刚度，`k = 0` 的分量完全不连接。派生对这类
 * 端点给 `link-dangling-endpoint` warning（见 `derive-links.test.ts`）。
 *
 * 找不到 WASM 产物时跳过（与其它真机测试同一口径）；`FEMRS_MODULE` 显式给了
 * 却找不到时**失败**，不是跳过。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { FORMAT_VERSION, documentV7FromV6Shape } from '@building-in-one/bio-struct-analysis'
import type { DocumentLink, ProjectDocument } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { toLegacyResult } from './test-support.ts'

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

/** 用户实测的两个数字（**逐位**，不是近似）。 */
const MAX_UZ_WITHOUT_LINK = -0.000014770952250009266
const MAX_UZ_WITH_LINK = -0.000014760051249398638

/**
 * 悬臂 + 竖柱的完整文档（可派生、可求解）。
 *
 * 用完整 `ProjectDocument` 而不是最小模型：本用例要对拍用户当时实际求解的
 * 文档形状（`nextId`/`guid` 不影响 IR，但完整文档能同时验证"派生读的就是
 * 文档里的 links"）。
 */
function cantileverWithColumn(links?: readonly DocumentLink[]): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    // 断言说明：`Guid` 是带 brand 的 `string`；夹具只需要一个非空标识，
    // 它不进 IR、不参与求解，这里把字面量收窄成品牌类型即可。
    guid: 'linkregression0000000' as ProjectDocument['guid'],
    name: '悬臂 + 竖柱（Link 真机回归）',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 101,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'C1',
        sectionId: 2,
        materialId: 3,
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [{ id: 2, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3e10, density: 2500 }],
    groups: [],
    supports: [
      { id: 4, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 5, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'fixed' },
    ],
    ...(links === undefined ? {} : { links }),
    patterns: [
      {
        id: 6,
        name: '端部荷载样式',
        kind: 'live',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -20000 } }],
      },
    ],
    loadCases: [
      {
        name: '端部荷载',
        type: 'linear-static',
        loads: [{ pattern: '端部荷载样式', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 求解一次，返回（单元类型计数, 按 |uz| 取最大的位移值）。 */
async function solveCase(
  document: ProjectDocument,
): Promise<{ readonly counts: Record<string, number>; readonly maxUz: number }> {
  assert.ok(FEMRS_PATH !== undefined)
  // 夹具用 v6 坐标形状（可读性最好）；仓库只接收 v7，先由构造核心落成 joints。
  const store = new StructModelStore(documentV7FromV6Shape(document).document)
  const derived = store.derive()
  const counts = derived.model.elements.reduce<Record<string, number>>((tally, element) => {
    tally[element.type] = (tally[element.type] ?? 0) + 1
    return tally
  }, {})

  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH }),
    derivationFingerprint: derived.fingerprint,
  })
  const result = await solver
    .solve({ ...derived.model, restraints: derived.model.restraints ?? [] })
    .then(toLegacyResult)
  const outcome = result.cases['端部荷载']
  assert.ok(outcome !== undefined, '必须解出「端部荷载」工况')
  const displacements = outcome.displacements
  assert.ok(displacements !== undefined, '必须有位移结果')

  const dofs = derived.model.dofs
  let maxUz = 0
  for (let node = 1; node <= derived.model.nodes.length; node += 1) {
    const value = displacements[(node - 1) * dofs + 2] ?? 0
    if (Math.abs(value) > Math.abs(maxUz)) maxUz = value
  }
  return { counts, maxUz }
}

test('真机回归：悬臂 + 竖柱 + Link(kz=1e6) → {frame3d:2, link:1}，max uz 逐位一致', { skip: SKIP }, async () => {
  const { counts, maxUz } = await solveCase(
    cantileverWithColumn([
      {
        id: 100,
        name: '端部竖向弹簧',
        // 梁/柱共用结点 (6,0,4) → 柱底固定结点 (6,0,0)：并联在这条竖向自由度上。
        positions: [
          [6, 0, 4],
          [6, 0, 0],
        ],
        stiffness: [0, 0, 1e6, 0, 0, 0],
      },
    ]),
  )
  assert.deepEqual(counts, { frame3d: 2, link: 1 }, '派生单元必须是 2 根 frame3d + 1 个 link')
  assert.ok(
    Object.is(maxUz, MAX_UZ_WITH_LINK),
    `max uz 必须逐位等于用户实测值：实际 ${maxUz}，期望 ${MAX_UZ_WITH_LINK}`,
  )
})

test('真机回归：同一模型去掉 Link → max uz 逐位回到无 Link 值', { skip: SKIP }, async () => {
  const { counts, maxUz } = await solveCase(cantileverWithColumn())
  assert.deepEqual(counts, { frame3d: 2 }, '没有 Link 时只应有 2 根 frame3d')
  assert.ok(
    Object.is(maxUz, MAX_UZ_WITHOUT_LINK),
    `max uz 必须逐位等于用户实测值：实际 ${maxUz}，期望 ${MAX_UZ_WITHOUT_LINK}`,
  )
})

test('真机回归：Link 的 kz 是**并联**刚度（两个数之差恰为 1e6 N/m）', { skip: SKIP }, async () => {
  // 两个数字是用户实测值；这条用例解释它们为什么只差 1e6，而不是只复制常量。
  const withLink = 20000 / -MAX_UZ_WITH_LINK
  const withoutLink = 20000 / -MAX_UZ_WITHOUT_LINK
  assert.ok(
    Math.abs(withLink - withoutLink - 1e6) < 1e-3,
    `刚度差应等于 Link 的 kz=1e6：实际 ${withLink - withoutLink}`,
  )
})
