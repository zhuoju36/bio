import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { frameAxes } from '@building-in-one/bio-struct-analysis'
import type { AnalysisModel, Point3 } from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModel } from '@building-in-one/bio-struct-model'
import type { StructModel } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { materialOf, rectFrameSection, toLegacyResult } from './test-support.ts'

/**
 * `geometry.frameAxes` 与 femrs 内核局部轴的**交叉对拍**（ADR-0021 §5.1b）。
 *
 * ## 为什么需要交叉对拍
 *
 * BiO 的 `frameAxes`（`bio-struct-analysis/src/geometry.ts`）与内核
 * `frame3d.rs` 的 `transform` 是**两套实现、同一条规则**。它们过去只在两个极端
 * 方向（水平、竖直）被间接覆盖，斜杆、近竖直与阈值两侧没有任何对拍——
 * ADR §5.1b 记录过"两层阈值不同"（派生用方向余弦 1e-9、内核用绝对长度 1e-12）
 * 导致同一根近竖直杆在两层落到不同轴系、真机偏刚 75% 的缺陷。
 *
 * ## 怎么反推内核的局部轴（选这种判据的理由）
 *
 * 对每个方向建一根**悬臂梁**（i 端全固定），在自由端 j 分别施加沿全局
 * X / Y / Z 的单位力。模型里没有任何单元荷载，所以 j 端的单元端力
 * `f_int,j` 就等于该单位力；内核给的 `localEndForces` 是
 * `local = T · f_int`（T 的行 = e1/e2/e3，i 端在前、j 端在后），因此
 *
 * ```text
 * local[6] = g·e1,  local[7] = g·e2,  local[8] = g·e3
 * ```
 *
 * 三个工况分别取 g = X / Y / Z，就能逐分量恢复 e1/e2/e3。
 *
 * 为什么不用"位移 vs 按 BiO 轴算的解析解"：那会把测试绑在 Timoshenko 刚度
 * 公式（剪切面积投影、κ、ν 缺省）上，一个轴系错误可能被另一个刚度错误抵消，
 * 判定性不如直接读端力；而端力恰好就是内核自己用 R 变换出来的量。
 * 这也正是 ADR 要求的"从端力/位移的响应反推内核的局部轴"。
 *
 * 对拍容差 1e-9：远大于求解残差与 1 ulp 差异（~1e-15），又远小于任何
 * "轴系转 90° / 阈值落到另一侧"的错误（~1）。
 */

/** 与 `femrs.integration.test.ts` 同一套产物探测规则（`FEMRS_MODULE` 优先）。 */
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

/** 反推出来的内核局部轴（与 `frameAxes` 同构）。 */
interface KernelAxes {
  readonly e1: readonly [number, number, number]
  readonly e2: readonly [number, number, number]
  readonly e3: readonly [number, number, number]
}

/** 一个待测方向：自由端坐标（从原点出发）。 */
interface DirectionCase {
  readonly label: string
  readonly point: Point3
}

/**
 * 方向集合：±X / ±Y / ±Z、两组斜杆，以及"近竖直阈值两侧 + 恰好竖直"。
 *
 * 近竖直两条是 ADR §5.1b 的判别点：内核判据是 `hypot(dx,dy) > 1e-12`
 * （**未归一化**的绝对长度，米），所以 10 m 杆、水平偏移 1e-9 m 走非竖直分支，
 * 1e-13 m 走竖直分支。若任何一层换成方向余弦或别的阈值，这里的两条会有一侧
 * 与内核轴不一致（e2 从 `(0,1,0)` 变成 `(1,0,0)` 或反之，差 ~1）。
 */
const DIRECTIONS: readonly DirectionCase[] = [
  { label: '沿 +X', point: [6, 0, 0] },
  { label: '沿 −X', point: [-6, 0, 0] },
  { label: '沿 +Y', point: [0, 6, 0] },
  { label: '沿 −Y', point: [0, -6, 0] },
  { label: '沿 +Z', point: [0, 0, 4] },
  { label: '沿 −Z', point: [0, 0, -4] },
  { label: '3-4-5 斜杆', point: [3, 0, 4] },
  { label: '1-2-3 斜杆', point: [1, 2, 3] },
  { label: '近竖直 h=1e-9（> 1e-12，非竖直分支）', point: [1e-9, 0, 10] },
  { label: '近竖直 h=1e-13（≤ 1e-12，竖直分支）', point: [1e-13, 0, 10] },
  { label: '恰好竖直', point: [0, 0, 10] },
]

/** 单根梁的模型；只关心几何，截面用 300×600（Iy ≠ Iz，便于别的用例复用）。 */
function beamModel(point: Point3): StructModel {
  return {
    name: '局部轴交叉对拍',
    frameSections: [rectFrameSection('sec-2', '梁 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3.0e10 })],
    members: [{ id: 1, kind: 'frame', sectionId: 'sec-2', points: [[0, 0, 0], point] }],
  }
}

/**
 * 建一根该方向的悬臂梁，用三个全局单位力工况求解，反推内核局部轴。
 *
 * @param solver 复用同一个求解器实例（模块只加载一次）。
 */
async function recoverKernelAxes(solver: FemrsSolver, point: Point3): Promise<KernelAxes> {
  const derived: AnalysisModel = deriveAnalysisModel(beamModel(point)).model
  const element = derived.elements[0]
  assert.ok(element !== undefined, '派生必须产出一个单元')
  const [iNode, jNode] = element.nodes
  assert.ok(iNode !== undefined && jNode !== undefined, 'frame3d 单元必须有两个结点')

  const result = toLegacyResult(
    await solver.solve({
      ...derived,
      restraints: [{ node: iNode, fixed: 0b111111 }],
      cases: [
        {
          name: '全局X',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          forces: [{ node: jNode, dof: 0, value: 1 }],
        },
        {
          name: '全局Y',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          forces: [{ node: jNode, dof: 1, value: 1 }],
        },
        {
          name: '全局Z',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          forces: [{ node: jNode, dof: 2, value: 1 }],
        },
      ],
    }),
  )

  /** 某工况 j 端的局部分量 `[axial, shearY, shearZ]`（= g·e1, g·e2, g·e3）。 */
  const jEndLocal = (caseName: string): readonly [number, number, number] => {
    const table = result.cases[caseName]?.localEndForces
    assert.ok(table !== undefined, `工况 ${caseName} 必须有局部端力`)
    assert.deepEqual(Array.from(table.elementIds), [element.id], '端力切段必须对应单元 1')
    assert.deepEqual(Array.from(table.offsets), [0, 12], 'frame3d 每单元 12 个局部分量')
    const values = Array.from(table.values)
    assert.equal(values.length, 12)
    return [values[6] ?? Number.NaN, values[7] ?? Number.NaN, values[8] ?? Number.NaN]
  }

  const alongX = jEndLocal('全局X')
  const alongY = jEndLocal('全局Y')
  const alongZ = jEndLocal('全局Z')
  return {
    e1: [alongX[0], alongY[0], alongZ[0]],
    e2: [alongX[1], alongY[1], alongZ[1]],
    e3: [alongX[2], alongY[2], alongZ[2]],
  }
}

/** 逐分量断言两个方向一致（1e-9），失败消息带方向名与分量下标。 */
function assertSameDirection(
  actual: readonly [number, number, number],
  expected: readonly [number, number, number],
  what: string,
  label: string,
): void {
  for (let index = 0; index < 3; index += 1) {
    const difference = Math.abs((actual[index] ?? Number.NaN) - (expected[index] ?? Number.NaN))
    assert.ok(
      difference <= 1e-9,
      `${label}：${what}[${index}] 内核反推 ${String(actual[index])} ≠ frameAxes ` +
        `${String(expected[index])}（差 ${difference.toExponential(3)}）`,
    )
  }
}

test('frameAxes 与内核局部轴逐方向交叉对拍（含近竖直阈值两侧）', { skip: SKIP }, async (t) => {
  // 若这条约定被破坏，本测试会怎样失败：
  //  - 把 `frameAxes` 的 e2 公式改成 `[dy/h, dx/h, 0]`（转 90° 或反号）→ 除竖直杆外
  //    每个方向的 e2 都差 ~1，第一条断言立刻红；
  //  - 把内核的阈值分支写错（或用方向余弦代替绝对长度）→ 近竖直两条中必有一条
  //    的 e2 在 (0,1,0) 与 (1,0,0) 之间跳变，差 ~1；
  //  - 把 e3 写成 e2 × e1（左手基）→ e3 整体反号，同样红。
  // 反过来，若两层同时犯同一个错（例如都被改成参考向量规则），本用例不会红——
  // 它钉住的是"两层一致"，轴系本身的约定由 geometry.test.ts 的逐位期望值钉住。
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const kernelAxes = new Map<string, KernelAxes>()

  for (const direction of DIRECTIONS) {
    const bio = frameAxes([0, 0, 0], direction.point)
    const kernel = await recoverKernelAxes(solver, direction.point)
    kernelAxes.set(direction.label, kernel)

    assertSameDirection(kernel.e1, bio.e1, 'e1', direction.label)
    assertSameDirection(kernel.e2, bio.e2, 'e2', direction.label)
    assertSameDirection(kernel.e3, bio.e3, 'e3', direction.label)

    // 反推出的基自身必须是单位正交右手基：否则"一致"可能只是两边都不像样。
    const dot = (a: readonly [number, number, number], b: readonly [number, number, number]): number =>
      (a[0] ?? Number.NaN) * (b[0] ?? Number.NaN) +
      (a[1] ?? Number.NaN) * (b[1] ?? Number.NaN) +
      (a[2] ?? Number.NaN) * (b[2] ?? Number.NaN)
    const length = (v: readonly [number, number, number]): number => Math.hypot(v[0], v[1], v[2])
    for (const [name, axis] of [
      ['e1', kernel.e1],
      ['e2', kernel.e2],
      ['e3', kernel.e3],
    ] as const) {
      assert.ok(Math.abs(length(axis) - 1) <= 1e-9, `${direction.label}：内核 ${name} 必须是单位向量`)
    }
    assert.ok(Math.abs(dot(kernel.e1, kernel.e2)) <= 1e-9, `${direction.label}：e1⊥e2`)
    assert.ok(Math.abs(dot(kernel.e3, kernel.e3) - 1) <= 1e-9, `${direction.label}：|e3|=1`)

    t.diagnostic(
      `${direction.label}：内核 e2 = [${kernel.e2.map((v) => v.toExponential(3)).join(', ')}]，` +
        `frameAxes e2 = [${bio.e2.map((v) => v.toExponential(3)).join(', ')}]`,
    )
  }

  // ── ADR §5.1b 的判别点：近竖直阈值两侧必须在**同一侧** ──
  const above = kernelAxes.get('近竖直 h=1e-9（> 1e-12，非竖直分支）')
  const below = kernelAxes.get('近竖直 h=1e-13（≤ 1e-12，竖直分支）')
  assert.ok(above !== undefined && below !== undefined)
  // 内核在上侧走非竖直分支：e2 = (−dy/h, dx/h, 0) ≈ (0, 1, 0)。
  assert.ok(Math.abs(above.e2[0]) <= 1e-9, `上侧内核 e2[0] 应 ≈ 0，实际 ${above.e2[0]}`)
  assert.ok(Math.abs(above.e2[1] - 1) <= 1e-9, `上侧内核 e2 应 ≈ +Y，实际 ${above.e2[1]}`)
  // 下侧走竖直分支：e2 退化为全局 X。
  assert.ok(Math.abs(below.e2[0] - 1) <= 1e-9, `下侧内核 e2 应 ≈ +X，实际 ${below.e2[0]}`)
  // 两层在阈值两侧的判定必须一致：BiO 的 e2 也必须分别是 (0,1,0) 与 (1,0,0)。
  // 这条对拍是"同一侧"的显式断言；若哪一层阈值不同，上/下侧会有一组错位。
  const bioAbove = frameAxes([0, 0, 0], [1e-9, 0, 10])
  const bioBelow = frameAxes([0, 0, 0], [1e-13, 0, 10])
  assert.ok(Math.abs(bioAbove.e2[0]) <= 1e-12, 'frameAxes 上侧也走非竖直分支')
  assert.equal(bioBelow.e2[0], 1, 'frameAxes 下侧也走竖直分支')
})
