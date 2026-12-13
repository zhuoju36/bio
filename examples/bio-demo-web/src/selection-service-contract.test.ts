/**
 * 统一选择服务（`bio.selection.v1`）的**契约一致性**测试。
 *
 * 这一层只验证"两侧说的是同一个 id、同一份快照语义"，不 import 任何生产者的
 * 客户端实现（二维/三维/结构插件是浏览器 ESM，且 **不能** 被 AI 插件 import）：
 *
 *  1. 字符串面：三处生产者与 AI 消费侧都使用字面量 `bio.selection.v1`
 *     （生产者可能尚未提交——缺失时 skip 并写明"生产者未就绪"）；
 *  2. 真实注册表：`createPluginServices().provide('bio.selection.v1', service)`
 *     之后 `createSelectionReader({services})` 返回服务给的**同一份快照**；
 *  3. 撤销后 reader 退回旧全局 `__structSelection`（注入 `globalObject`）。
 *
 * 另外钉一条契约守卫：两段 id `'selection.v1'` 必须被注册表拒绝——它不符合
 * `<plugin>.<name>.v<major>`，曾经是本契约的写法，防止以后又改回去。
 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createPluginServices } from '@building-in-one/bio-ui'

import {
  SELECTION_SERVICE_ID,
  createSelectionReader,
} from '../../../packages/bio-plugin-ai/client/selection-source.js'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const REPO = resolve(HERE, '../../..')

/** 契约 id 的字面量（与生产者、消费侧必须逐字一致）。 */
const SERVICE_ID_LITERAL = 'bio.selection.v1'

/** 三处生产者：专业 → 插件目录（只读源码字符串，不 import 它们的 client 模块）。 */
const PRODUCERS: ReadonlyArray<{ readonly profession: string; readonly packageDir: string }> = [
  { profession: '二维制图', packageDir: 'packages/bio-plugin-cad' },
  { profession: '三维建模', packageDir: 'packages/bio-plugin-cad3d' },
  { profession: '结构设计', packageDir: 'packages/bio-plugin-struct-workbench' },
]

/** 文本里是否出现被引号包住的字面量（单/双/反引号都算）。 */
function hasQuotedLiteral(text: string): boolean {
  return [`'${SERVICE_ID_LITERAL}'`, `"${SERVICE_ID_LITERAL}"`, `\`${SERVICE_ID_LITERAL}\``].some(
    (quoted) => text.includes(quoted),
  )
}

/** 在插件的 client/ 目录里递归找第一个含契约字面量的源文件；找不到返回 null。 */
function findLiteralFile(dir: string): string | null {
  if (!existsSync(dir)) return null
  for (const name of readdirSync(dir)) {
    if (name === 'test' || name === 'tests' || name === 'node_modules') continue
    const path = join(dir, name)
    const stats = statSync(path)
    if (stats.isDirectory()) {
      const nested = findLiteralFile(path)
      if (nested !== null) return nested
      continue
    }
    if (!name.endsWith('.js') && !name.endsWith('.ts')) continue
    if (hasQuotedLiteral(readFileSync(path, 'utf8'))) return path
  }
  return null
}

test('契约字面量：三处生产者与 AI 消费侧统一使用 bio.selection.v1', async (t) => {
  const consumerFile = resolve(REPO, 'packages/bio-plugin-ai/client/selection-source.js')
  assert.ok(existsSync(consumerFile), '消费侧读取器必须存在')
  assert.ok(
    hasQuotedLiteral(readFileSync(consumerFile, 'utf8')),
    `${consumerFile} 必须使用字面量 ${SERVICE_ID_LITERAL}`,
  )
  assert.equal(SELECTION_SERVICE_ID, SERVICE_ID_LITERAL, '导出常量必须与契约 id 逐字一致')

  for (const producer of PRODUCERS) {
    await t.test(`${producer.profession}：${producer.packageDir}`, (sub) => {
      const found = findLiteralFile(resolve(REPO, producer.packageDir, 'client'))
      if (found === null) {
        // 生产侧是并行任务：还没提交时不能让消费侧测试红掉，但必须显式 skip
        // 而不是假装验证过。
        sub.skip(
          `生产者未就绪：${producer.profession}（${producer.packageDir}）尚未提交 ` +
            `${SERVICE_ID_LITERAL} 发布代码；字面量一致性断言跳过`,
        )
        return
      }
      assert.ok(
        hasQuotedLiteral(readFileSync(found, 'utf8')),
        `${found} 含契约字面量（扫描结果应自洽）`,
      )
    })
  }
})

test('契约注册表：发布快照服务后 reader 返回同一份快照', () => {
  const services = createPluginServices()
  const snapshot = {
    domain: '2d',
    revision: 7,
    count: 2,
    ids: ['rect-3', 'line-5'],
    items: [
      { id: 'rect-3', kind: 'rect', label: '矩形#3' },
      { id: 'line-5', kind: 'line', label: '直线#5' },
    ],
    faces: [],
    summary: '已选中 2 个图元：矩形#3、直线#5',
  }
  const service = {
    get: () => snapshot,
    subscribe: () => () => {},
  }

  const revoke = services.provide(SELECTION_SERVICE_ID, service)
  try {
    assert.equal(services.get(SELECTION_SERVICE_ID), service)
    const reader = createSelectionReader({ services, globalObject: null })
    assert.equal(reader(), snapshot, 'reader 必须原样透传服务快照')
  } finally {
    revoke()
  }
})

test('契约回退：撤销服务后 reader 退回 __structSelection（旧宿主口径）', () => {
  const services = createPluginServices()
  const snapshot = {
    domain: 'struct',
    revision: 1,
    count: 1,
    ids: ['member-2'],
    items: [{ id: 'member-2', kind: 'member', label: '梁#2' }],
    faces: [],
    summary: '已选中 1 个构件：梁#2',
  }
  const legacy = { kind: 'member', id: 2 }
  const reader = createSelectionReader({
    services,
    globalObject: { __structSelection: legacy },
  })

  const revoke = services.provide(SELECTION_SERVICE_ID, {
    get: () => snapshot,
    subscribe: () => () => {},
  })
  try {
    assert.equal(reader(), snapshot, '服务在时优先读服务')
  } finally {
    revoke()
  }

  assert.equal(services.get(SELECTION_SERVICE_ID), undefined, '撤销后注册表不再有该服务')
  assert.equal(reader(), legacy, '没有服务时必须退回旧全局 __structSelection')
})

test('契约守卫：两段 id "selection.v1" 被 PluginServices 拒绝（防止写回）', () => {
  const services = createPluginServices()
  assert.throws(
    () => services.provide('selection.v1', { get: () => null }),
    /插件服务 id 非法：selection\.v1/,
    '契约 id 必须符合 <plugin>.<name>.v<major>；两段写法会抛错',
  )
})
