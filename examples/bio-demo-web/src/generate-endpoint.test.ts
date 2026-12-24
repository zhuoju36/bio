/**
 * `POST /api/struct/generate` / `POST /api/struct/preview-generate` 的契约测试。
 *
 * 这里锁的是**决策点**，不是行覆盖率：
 *
 *  - `replace` 与 `append` 的差别（旧内容被清掉 vs 追加；旧内容里已存在的
 *    定义会被复用）——这是对话框"从零建一个模型"承诺的核心；
 *  - 生成器抛出的中文错误原样透出，并带可定位的 `field`；
 *  - 端点**不碰**进程内状态：失败时基准文档一字未改，成功时也不打开/求解；
 *  - 预演与生成对同一组参数给出同一批数量（不能各说各话）。
 *
 * 测试用真实生成器（不 mock）：数量与中文文案都由 `bio-struct-model` 产生。
 * 这样"48 节点 / 87 构件"就是生成器的输出，而不是测试自己抄的常量。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StructSpecializationRegistry } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument } from '@building-in-one/bio-struct-analysis'
import { MULTISTORY_SPECIALIZATION } from '@building-in-one/bio-plugin-struct-multistory'

import { generateRequest, NEW_DOCUMENT_NAME, previewGenerationRequest } from './generate-endpoint.ts'
import type { GenerateFailure, GenerateSuccess, PreviewSuccess } from './generate-endpoint.ts'
import { buildWorkspace } from './model.ts'

/** 任务里的示例参数：4×3 轴网（X 三跨 6 m / Y 两跨 5 m）× 3 层，层高 3.6 m。 */
function baseOptions(): Record<string, unknown> {
  return {
    axisX: { spans: [6, 6, 6] },
    axisY: { spans: [5, 5] },
    stories: { heights: [3.6, 3.6, 3.6] },
    defaults: {},
    want: {},
  }
}

function expectSuccess(attempt: { readonly ok: boolean }): GenerateSuccess {
  assert.equal(attempt.ok, true, `期望生成成功，实际：${JSON.stringify(attempt)}`)
  // 断言说明：`ok: true` 是成功分支的判别字段；类型收窄由下面的断言提供，
  // 这个断言只把"失败"从运行时的可能性里排除，不改变被测逻辑。
  return attempt as unknown as GenerateSuccess
}

function expectFailure(attempt: { readonly ok: boolean }): GenerateFailure {
  assert.equal(attempt.ok, false, `期望生成失败，实际：${JSON.stringify(attempt)}`)
  // 断言说明：同上，`ok: false` 已由断言确认，这里只为拿回失败分支的类型。
  return attempt as unknown as GenerateFailure
}

function expectPreview(attempt: { readonly ok: boolean }): PreviewSuccess {
  assert.equal(attempt.ok, true, `期望预演成功，实际：${JSON.stringify(attempt)}`)
  return attempt as unknown as PreviewSuccess
}

test('replace（缺省）：从零生成 48 节点 / 87 构件 / 12 支座，且不自动求解', () => {
  const result = expectSuccess(generateRequest({ options: baseOptions() }))

  assert.equal(result.mode, 'replace')
  assert.equal(result.report.nodes, 48)
  assert.equal(result.report.members, 87)
  assert.equal(result.report.supports, 12)
  assert.equal(result.report.slabs, 0)
  assert.equal(result.report.stories, 3)
  assert.equal(result.analysisBlocked, false)
  // 没有基准文档 → 新工程；身份由端点创建，不是从某份文档抄来的。
  assert.equal(result.document.name, NEW_DOCUMENT_NAME)
  assert.equal(result.document.members.length, 87)
  assert.equal(result.document.joints.filter((joint) => joint.support !== undefined).length, 12)
  // 生成器缺省只补 C30 / 柱 / 梁，不建板（want.slabs 缺省 false）。
  assert.deepEqual(
    result.document.materials.map((material) => material.name),
    ['C30'],
  )
  assert.deepEqual(
    result.document.frameSections.map((section) => section.name).sort(),
    ['竖向框架 400×400', '水平框架 300×600'].sort(),
  )
  // "生成后不自动求解"：文档里没有结果（结果从不入文档），响应也不带结果。
  assert.equal('result' in result, false)
})

test('replace：只保留基准文档的身份，旧构件/定义/荷载全部清掉（从零建）', () => {
  // 先造一份"已经建过模型"的文档，再用它作为 replace 的基准。
  const first = expectSuccess(
    generateRequest({
      options: { ...baseOptions(), want: { slabs: true }, load: { floorDead: 2000 } },
    }),
  )
  // 含板：87 根梁柱 + 3 层 × (3×2) 跨 = 18 块板。
  assert.equal(first.document.members.length, 105)
  assert.equal(first.report.slabs, 18)
  assert.ok(first.document.frameSections.length >= 2)
    assert.ok(first.document.surfaceSections.length >= 1)

  const second = expectSuccess(
    generateRequest({ document: first.document, options: baseOptions() }),
  )

  // 身份保留：同一份工程被"替换内容"，不是另存一份。
  assert.equal(second.document.guid, first.document.guid)
  assert.equal(second.document.name, first.document.name)
  // 内容从零：旧板 / 旧荷载不存在了，构件数不是 87+87。
  assert.equal(second.document.members.length, 87)
  assert.equal(
    second.document.members.filter((member) => member.kind === 'surface').length,
    0,
  )
  assert.deepEqual(second.document.patterns, [])
  assert.deepEqual(second.document.loadCases, [])
})

test('append：在已有文档上追加（构件叠加两份），身份与旧内容都保留', () => {
  const first = expectSuccess(generateRequest({ options: baseOptions() }))
  const before = first.document

  const appended = expectSuccess(
    generateRequest({ document: before, options: baseOptions(), mode: 'append' }),
  )

  assert.equal(appended.mode, 'append')
  assert.equal(appended.report.members, 87)
  assert.equal(appended.document.guid, before.guid)
  assert.equal(appended.document.members.length, before.members.length + 87)
  // 首层柱脚已有支座：生成器**跳过**而不是重复创建（同节点不允许两个支座），
  // 所以本次 supports 是 0、文档里的支座数不变，报告里说明跳过了多少个。
  assert.equal(appended.report.supports, 0)
  const supportCount = (doc: { readonly joints: readonly { readonly support?: unknown }[] }): number =>
    doc.joints.filter((joint) => joint.support !== undefined).length
  assert.equal(supportCount(appended.document), supportCount(before))
  assert.match(appended.report.notes.join('\n'), /跳过这些支座/)
  // `from` 是严格打开：已有文档没有被端点就地改写（请求体里的对象只读）。
  assert.equal(before.members.length, 87)
})

test('append：传入宿主特化注册表后，插件特有的 error 进入 analysisBlocked', () => {
  const base = buildWorkspace('portal-frame').document
  const document = {
    ...base,
    nextId: 100,
    specializations: [MULTISTORY_SPECIALIZATION.id],
    groups: [
      {
        id: 99,
        kind: 'storey',
        name: '1F',
        attributes: { elevation: '不是数字' },
      },
    ],
  }
  const specializations = new StructSpecializationRegistry()
  specializations.register(MULTISTORY_SPECIALIZATION)

  const bare = expectSuccess(
    generateRequest({ document, options: baseOptions(), mode: 'append' }),
  )
  assert.equal(bare.analysisBlocked, false, '未传注册表时仍是空表降级')

  const wired = expectSuccess(
    generateRequest(
      { document, options: baseOptions(), mode: 'append' },
      { registries: { specializations } },
    ),
  )
  assert.equal(wired.analysisBlocked, true, '宿主注册表能识别 group-attributes-invalid')
})

test('append：没给 document 时用 context.currentDocument（已打开文档）', () => {
  const opened = expectSuccess(generateRequest({ options: baseOptions() })).document
  let reads = 0
  const appended = expectSuccess(
    generateRequest(
      { options: baseOptions(), mode: 'append' },
      {
        currentDocument: () => {
          reads += 1
          return opened
        },
      },
    ),
  )
  assert.equal(reads, 1)
  assert.equal(appended.document.members.length, opened.members.length + 87)
})

test('append：既没 document 也没有已打开文档 → 400 missing-document（不静默建空文档）', () => {
  const failure = expectFailure(generateRequest({ options: baseOptions(), mode: 'append' }))
  assert.equal(failure.status, 400)
  assert.equal(failure.error.code, 'missing-document')
  assert.equal(failure.error.field, 'document')
  assert.match(failure.error.message, /append/)
})

test('坏参数：跨度为 0 → 400，message 是生成器的中文原文，field 指到具体跨', () => {
  const options = baseOptions()
  const axisX = options['axisX'] as { spans: number[] }
  axisX.spans = [6, 0, 6]

  const failure = expectFailure(generateRequest({ options }))

  assert.equal(failure.status, 400)
  assert.equal(failure.error.code, 'generation-failed')
  assert.equal(failure.error.field, 'axisX.spans[1]')
  // 不改写：生成器的错误已经说了"哪一跨、为什么、怎么改"。
  assert.match(failure.error.message, /X 向第 2 跨/)
  assert.match(failure.error.message, /必须为正/)
})

test('坏参数：层高为 0 → field 指到 stories.heights[i]', () => {
  const options = baseOptions()
  ;(options['stories'] as { heights: number[] }).heights = [3.6, 0, 3.6]
  const failure = expectFailure(generateRequest({ options }))
  assert.equal(failure.error.field, 'stories.heights[1]')
  assert.match(failure.error.message, /第 2 层高/)
})

test('坏参数：未知 mode / 缺 options / 坏文档都显式 400，不猜不降级', () => {
  const badMode = expectFailure(generateRequest({ options: baseOptions(), mode: 'replace-all' }))
  assert.equal(badMode.error.code, 'invalid-mode')
  assert.equal(badMode.error.field, 'mode')

  const missingOptions = expectFailure(generateRequest({}))
  assert.equal(missingOptions.error.code, 'invalid-options')
  assert.equal(missingOptions.error.field, 'options')

  const badDocument = expectFailure(
    generateRequest({ document: { formatVersion: 99 }, options: baseOptions() }),
  )
  assert.equal(badDocument.error.code, 'invalid-document')
  assert.equal(badDocument.error.field, 'document')
})

test('replace 可以拿一份"有内容错误"的基准文档从零重建（清空后不再受旧错误拖累）', () => {
  const first = expectSuccess(generateRequest({ options: baseOptions() })).document
  const supportedJoint = first.joints.find((joint) => joint.support !== undefined)
  assert.ok(supportedJoint !== undefined, '生成的文档应当有首层柱脚支座')
  // 人为弄坏：支座预设非法（打开会报 error），但 replace 不保留实体。
  const broken = {
    ...first,
    joints: first.joints.map((joint) =>
      joint.id === supportedJoint.id
        ? { ...joint, support: { preset: 'not-a-preset' } }
        : joint,
    ),
  } as unknown as ProjectDocument

  const replaced = expectSuccess(generateRequest({ document: broken, options: baseOptions() }))
  assert.equal(replaced.document.members.length, 87)
  assert.equal(replaced.document.joints.filter((joint) => joint.support !== undefined).length, 12)
  assert.equal(replaced.analysisBlocked, false)
})

test('preview：与生成同一批数量 + 轴网坐标 + 将新建定义，且不写任何状态', () => {
  const result = expectPreview(previewGenerationRequest({ options: baseOptions() }))

  assert.equal(result.preview.nodes, 48)
  assert.equal(result.preview.members, 87)
  assert.equal(result.preview.supports, 12)
  assert.equal(result.preview.slabs, 0)
  assert.equal(result.preview.stories, 3)
  assert.deepEqual(result.preview.axisX, [0, 6, 12, 18])
  assert.deepEqual(result.preview.axisY, [0, 5, 10])
  assert.deepEqual(result.preview.elevations, [0, 3.6, 7.2, 10.8])
  // 从零建：三个缺省定义都要新建（对话框"将新建"那行的来源）。
  assert.deepEqual([...result.preview.creates].sort(), ['C30', '竖向框架 400×400', '水平框架 300×600'].sort())
  assert.equal('document' in result, false, '预演不得返回文档')
})

test('preview：append 到已建过缺省定义的文档上，"将新建"里不再出现它们', () => {
  const first = expectSuccess(generateRequest({ options: baseOptions() })).document
  const result = expectPreview(
    previewGenerationRequest({ document: first, options: baseOptions(), mode: 'append' }),
  )
  assert.deepEqual(result.preview.creates, [])
  // 数量只算本次生成，不是"文档里一共有多少"。
  assert.equal(result.preview.members, 87)
})

test('preview：坏参数同样 400 + field（对话框可以直接把 message 显示在底部）', () => {
  const options = baseOptions()
  ;(options['axisY'] as { spans: number[] }).spans = [-1]
  const failure = expectFailure(previewGenerationRequest({ options }))
  assert.equal(failure.error.code, 'generation-failed')
  assert.equal(failure.error.field, 'axisY.spans[0]')
  assert.match(failure.error.message, /Y 向第 1 跨/)
})

test('preview：不依赖已打开文档（纯函数，可在任何时候调用）', () => {
  // context 故意给一个会抛的 currentDocument：replace 根本不读它。
  const result = expectPreview(
    previewGenerationRequest(
      { options: baseOptions() },
      {
        currentDocument: () => {
          throw new Error('不应该被调用')
        },
      },
    ),
  )
  assert.equal(result.preview.members, 87)
})
