/**
 * 服务端规则加载器（P291）：frontmatter 解析、profile 选择、mtime+sha256 缓存、
 * 热更新与坏文件诊断。
 *
 * 用真实临时目录（不 mock fs）：缓存是否命中、mtime 变了但内容没变是否重解析，
 * 这些正是要钉住的行为，替身测不出来。
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { aiRulesResponse, createAiRulesLoader } from './ai-rules.ts'

/** 一份合法规则文件文本。 */
function ruleText(
  id: string,
  profiles: string,
  priority: number,
  body: string,
  version = '1',
): string {
  return [
    '---',
    `id: ${id}`,
    `profiles: ${profiles}`,
    `priority: ${priority}`,
    `version: ${version}`,
    'updated: 2026-11-30',
    '---',
    '',
    body,
    '',
  ].join('\n')
}

/** 建临时规则目录；返回 write/cleanup。 */
async function tempRules(): Promise<{
  dir: string
  write: (name: string, text: string) => Promise<void>
  cleanup: () => Promise<void>
}> {
  const dir = await mkdtemp(join(tmpdir(), 'bio-ai-rules-'))
  return {
    dir,
    async write(name: string, text: string) {
      await writeFile(join(dir, name), text, 'utf8')
    },
    async cleanup() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

/** 造一套五个真实规则文件。 */
async function seedRules(dir: string, write: (name: string, text: string) => Promise<void>) {
  await write('common.md', ruleText('common', "['*']", 10, '通用规则正文'))
  await write('struct.md', ruleText('struct', '[struct]', 20, '结构规则正文'))
  await write('arch.md', ruleText('arch', '[arch-scheme]', 20, '建筑规则正文'))
  await write('modeling.md', ruleText('modeling', '[modeling]', 20, '建模规则正文'))
  await write('cad.md', ruleText('cad', '[cad-only]', 20, '图纸规则正文'))
  return dir
}

test('选择：common + 当前专业包，按 priority 排序，带 sha256/body/mtime', async () => {
  const rules = await tempRules()
  try {
    await seedRules(rules.dir, rules.write)
    const loader = createAiRulesLoader({ dir: rules.dir })
    const snapshot = await loader.get('struct')
    assert.equal(snapshot.profile, 'struct')
    assert.deepEqual(
      snapshot.rules.map((rule) => rule.id),
      ['common', 'struct'],
    )
    assert.match(snapshot.rules[1]?.body ?? '', /结构规则正文/)
    assert.doesNotMatch(snapshot.rules[1]?.body ?? '', /建筑规则正文/)
    for (const rule of snapshot.rules) {
      assert.match(rule.sha256, /^[0-9a-f]{64}$/)
      assert.ok(Number.isFinite(rule.mtimeMs))
      assert.equal(rule.source, `${rule.id}.md`)
    }
    assert.match(snapshot.sha, /^[0-9a-f]{64}$/, '选中包集合的聚合 sha')
    assert.deepEqual(snapshot.errors, [])
  } finally {
    await rules.cleanup()
  }
})

test('选择：四个专业各自只拿自己的包 + common', async () => {
  const rules = await tempRules()
  try {
    await seedRules(rules.dir, rules.write)
    const loader = createAiRulesLoader({ dir: rules.dir })
    const profiles: readonly (readonly [string, string])[] = [
      ['struct', 'struct'],
      ['arch-scheme', 'arch'],
      ['modeling', 'modeling'],
      ['cad-only', 'cad'],
    ]
    for (const [profile, discipline] of profiles) {
      const snapshot = await loader.get(profile)
      assert.deepEqual(
        snapshot.rules.map((rule) => rule.id),
        ['common', discipline],
        `${profile} 的选择`,
      )
    }
    // 空/未知 profile 只选 common，不套别的专业规则。
    assert.deepEqual((await loader.get('')).rules.map((rule) => rule.id), ['common'])
    assert.deepEqual((await loader.get('not-a-profile')).rules.map((rule) => rule.id), ['common'])
  } finally {
    await rules.cleanup()
  }
})

test('缓存：同一 mtime/size 再读不重读文件；换内容后热更新', async () => {
  const rules = await tempRules()
  try {
    await seedRules(rules.dir, rules.write)
    const loader = createAiRulesLoader({ dir: rules.dir })
    const first = await loader.get('struct')
    const readsAfterFirst = loader.stats().reads
    assert.equal(readsAfterFirst, 5, '首次读取五个文件')

    const second = await loader.get('struct')
    assert.equal(loader.stats().reads, readsAfterFirst, '未变化时不再读盘')
    assert.ok(loader.stats().hits >= 5)
    assert.equal(second.sha, first.sha)
    assert.equal(second.rules[1]?.body, '结构规则正文')

    // 改 struct.md 内容，并把 mtime 推后，保证 stat 一定变化。
    await rules.write('struct.md', ruleText('struct', '[struct]', 20, '结构规则正文 V2', '2'))
    const future = new Date(Date.now() + 10_000)
    await utimes(join(rules.dir, 'struct.md'), future, future)
    const third = await loader.get('struct')
    assert.equal(third.rules[1]?.version, '2')
    assert.equal(third.rules[1]?.body, '结构规则正文 V2')
    assert.notEqual(third.sha, first.sha, '规则变了聚合 sha 必须变')
    assert.ok(loader.stats().reloads >= 1)
  } finally {
    await rules.cleanup()
  }
})

test('缓存：只 touch 不改内容时重用解析结果（sha256 命中）', async () => {
  const rules = await tempRules()
  try {
    await seedRules(rules.dir, rules.write)
    const loader = createAiRulesLoader({ dir: rules.dir })
    const first = await loader.get('struct')
    const reloadsAfterFirst = loader.stats().reloads
    const future = new Date(Date.now() + 10_000)
    await utimes(join(rules.dir, 'struct.md'), future, future)
    const second = await loader.get('struct')
    assert.equal(second.rules[1]?.sha256, first.rules[1]?.sha256)
    assert.equal(loader.stats().reloads, reloadsAfterFirst, 'mtime 变了但 sha 没变，不重解析')
    assert.ok(loader.stats().reads > 1, 'mtime 变化仍要读一次内容算 sha')
  } finally {
    await rules.cleanup()
  }
})

test('坏文件：只影响它自己，其他包照常返回', async () => {
  const rules = await tempRules()
  try {
    await seedRules(rules.dir, rules.write)
    await rules.write('broken.md', '这不是规则文件')
    const snapshot = await createAiRulesLoader({ dir: rules.dir }).get('struct')
    assert.deepEqual(
      snapshot.rules.map((rule) => rule.id),
      ['common', 'struct'],
    )
    assert.equal(snapshot.errors.length, 1)
    assert.equal(snapshot.errors[0]?.file, 'broken.md')
    assert.match(snapshot.errors[0]?.message ?? '', /frontmatter/)
  } finally {
    await rules.cleanup()
  }
})

test('重复 id：按文件名排序保留第一个，后面的文件进 errors', async () => {
  const rules = await tempRules()
  try {
    await rules.write('a-common.md', ruleText('common', "['*']", 10, '第一份 common'))
    await rules.write('b-common.md', ruleText('common', "['*']", 10, '第二份 common'))
    await rules.write('struct.md', ruleText('struct', '[struct]', 20, '结构规则正文'))
    const snapshot = await createAiRulesLoader({ dir: rules.dir }).get('struct')
    assert.deepEqual(
      snapshot.rules.map((rule) => rule.id),
      ['common', 'struct'],
    )
    assert.equal(snapshot.rules[0]?.body, '第一份 common')
    assert.ok(snapshot.errors.some((error) => /重复规则 id：common/.test(error.message)))
  } finally {
    await rules.cleanup()
  }
})

test('目录不存在：返回空规则 + 可读错误，不抛异常', async () => {
  const loader = createAiRulesLoader({ dir: join(tmpdir(), 'bio-ai-rules-does-not-exist-xyz') })
  const snapshot = await loader.get('struct')
  assert.deepEqual(snapshot.rules, [])
  assert.equal(snapshot.profile, 'struct')
  assert.equal(snapshot.errors.length, 1)
  assert.match(snapshot.errors[0]?.message ?? '', /读取规则目录失败/)
})

test('删除文件后缓存不再下发旧规则', async () => {
  const rules = await tempRules()
  try {
    await seedRules(rules.dir, rules.write)
    const loader = createAiRulesLoader({ dir: rules.dir })
    assert.equal((await loader.get('struct')).rules.length, 2)
    await rm(join(rules.dir, 'struct.md'))
    const after = await loader.get('struct')
    assert.deepEqual(after.rules.map((rule) => rule.id), ['common'])
  } finally {
    await rules.cleanup()
  }
})


test('HTTP：合法 profile 返回 200；非法形状返回 400 且不读目录', async () => {
  const rules = await tempRules()
  try {
    await seedRules(rules.dir, rules.write)
    const loader = createAiRulesLoader({ dir: rules.dir })
    const ok = await aiRulesResponse(loader, 'struct')
    assert.equal(ok.status, 200)
    const body = ok.body as { profile: string; rules: readonly { id: string }[] }
    assert.equal(body.profile, 'struct')
    assert.deepEqual(body.rules.map((rule) => rule.id), ['common', 'struct'])

    const bad = await aiRulesResponse(loader, 'bad profile!')
    assert.equal(bad.status, 400)
    assert.match(String((bad.body as { error: string }).error), /profile 只能包含/)
  } finally {
    await rules.cleanup()
  }
})

test('HTTP：加载器抛错时返回 200 + errors（AI 不整体不可用）', async () => {
  const loader = {
    async get(): Promise<never> {
      throw new Error('磁盘故障')
    },
    stats: () => ({ requests: 0, hits: 0, reads: 0, reloads: 0 }),
  }
  const result = await aiRulesResponse(loader, 'struct')
  assert.equal(result.status, 200)
  const body = result.body as { rules: readonly unknown[]; errors: readonly { message: string }[] }
  assert.deepEqual(body.rules, [])
  assert.match(body.errors[0]?.message ?? '', /读取规则失败：磁盘故障/)
})
