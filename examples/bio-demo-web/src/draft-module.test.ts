/**
 * `src/draft-module.ts` 的契约测试。
 *
 * 钉住的是**决策点**：
 *
 * - 配置优先级 `DRAFT_MODULE` > `BIO_DRAFT_MODULE`，主变量写错时**不**静默
 *   回退别名；
 * - 只接受绝对路径、普通文件、`.js`、可读；符号链接按 realpath 解析；
 * - 失败分成 `draft-module-missing` / `draft-module-unreadable`，文案可操作；
 * - 不需要 CAD 的 profile（`struct`）完全不要求 DRAFT_MODULE；
 * - 预检结果只在主变量未设置时写回（显式配置优先）；
 * - 启动/切换两种文案分别给出「当前/目标 profile」与下一步。
 *
 * 真实加载（wasm 产物是否有效）不在预检范围：预检**不 import** 模块。
 */

import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  DRAFT_MODULE_ALIAS_ENV,
  DRAFT_MODULE_ENV,
  adoptDraftModulePath,
  preflightDraftModule,
  profileNeedsCad,
  resolveDraftModule,
} from './draft-module.ts'
import { ARCH_SCHEME_PROFILE, CAD_ONLY_PROFILE, STRUCT_PROFILE } from './profiles.ts'
import { DIRECTORY_LINK_TYPE } from './test-platform.ts'

/** 临时目录 + 一个真实 `.js` 文件；测试结束清理。 */
function tempModule(t: { after: (fn: () => void) => void }): {
  readonly dir: string
  readonly modulePath: string
} {
  const dir = mkdtempSync(join(tmpdir(), 'bio-p103-draft-module-'))
  const modulePath = join(dir, 'draft_io.js')
  writeFileSync(modulePath, '// draft-io stub\n')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, modulePath }
}

test('profileNeedsCad：struct / arch-scheme 不需要 CAD，cad-only 需要', () => {
  assert.equal(profileNeedsCad(STRUCT_PROFILE), false)
  // arch-scheme 装 AI + 三维 CAD、不装 CAD2D：不要求 draft-io，也不受 DRAFT_MODULE 预检影响。
  assert.equal(profileNeedsCad(ARCH_SCHEME_PROFILE), false)
  assert.equal(profileNeedsCad(CAD_ONLY_PROFILE), true)
})

test('解析成功：绝对路径 → realpath；主变量优先', (t) => {
  const { modulePath } = tempModule(t)
  const result = resolveDraftModule({ [DRAFT_MODULE_ENV]: modulePath })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.path, realpathSync(modulePath))
  assert.equal(result.source, DRAFT_MODULE_ENV)
})

test('符号链接：返回真实路径（realpath），而不是链接本身', (t) => {
  const { dir, modulePath } = tempModule(t)
  // 这条钉的是 `resolveDraftModule` 走 realpath 解开符号链接，不是"文件软链"本身：
  // 用**目录**软链做路径前缀即可（Windows 上是 junction，创建不需要特权）。
  const linkDir = join(dir, 'draft_io-link')
  symlinkSync(dir, linkDir, DIRECTORY_LINK_TYPE)
  const viaLink = join(linkDir, 'draft_io.js')
  const result = resolveDraftModule({ [DRAFT_MODULE_ENV]: viaLink })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.path, realpathSync(modulePath))
  assert.notEqual(result.path, viaLink)
})

test('未设置任何变量：missing，searched 列出两个来源', () => {
  const result = resolveDraftModule({})

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'draft-module-missing')
  assert.deepEqual(result.searched, [DRAFT_MODULE_ENV, DRAFT_MODULE_ALIAS_ENV])
  assert.match(result.reason, /未设置 DRAFT_MODULE/)
})

test('主变量是空串/纯空白：视为未设置，回退兼容别名', (t) => {
  const { modulePath } = tempModule(t)
  const result = resolveDraftModule({
    [DRAFT_MODULE_ENV]: '   ',
    [DRAFT_MODULE_ALIAS_ENV]: modulePath,
  })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.path, realpathSync(modulePath))
  assert.equal(result.source, DRAFT_MODULE_ALIAS_ENV)
})

test('兼容别名单独设置即可工作（source 标明来源）', (t) => {
  const { modulePath } = tempModule(t)
  const result = resolveDraftModule({ [DRAFT_MODULE_ALIAS_ENV]: modulePath })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.source, DRAFT_MODULE_ALIAS_ENV)
})

test('主变量设置但无效：不回退别名（显式配置优先，错误要暴露）', (t) => {
  const { dir, modulePath } = tempModule(t)
  const missing = join(dir, 'nope.js')
  const result = resolveDraftModule({
    [DRAFT_MODULE_ENV]: missing,
    [DRAFT_MODULE_ALIAS_ENV]: modulePath,
  })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'draft-module-missing')
  assert.match(result.reason, /不存在/)
  // 主变量命中时不在别名上继续找：别名即使有效也不能掩盖主变量的错。
  assert.deepEqual(result.searched, [DRAFT_MODULE_ENV])
})

test('路径不存在：missing，原因包含用户写的路径', () => {
  const result = resolveDraftModule({ [DRAFT_MODULE_ENV]: '/tmp/bio-p103-missing/draft_io.js' })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'draft-module-missing')
  assert.match(result.reason, /bio-p103-missing/)
  assert.match(result.reason, /不存在/)
})

test('相对路径：unreadable，不按进程工作目录猜', () => {
  const result = resolveDraftModule({ [DRAFT_MODULE_ENV]: '../draft-rs/pkg/draft_io.js' })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'draft-module-unreadable')
  assert.match(result.reason, /不是绝对路径/)
})

test('目录：unreadable，提示指向文件本身', (t) => {
  const { dir } = tempModule(t)
  const directory = join(dir, 'a-directory.js')
  mkdirSync(directory)
  const result = resolveDraftModule({ [DRAFT_MODULE_ENV]: directory })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'draft-module-unreadable')
  assert.match(result.reason, /是目录/)
})

test('无读权限：unreadable', (t) => {
  // Windows 的 chmod 只切换只读位（文件仍然可读），"去掉读权限"这种 DAC 语义不存在。
  if (process.platform === 'win32') {
    t.skip('Windows 的 chmod 只改只读属性，0o000 的文件仍可读，无法构造"不可读"')
    return
  }
  const { modulePath } = tempModule(t)
  chmodSync(modulePath, 0o000)
  // root 不受 DAC 读权限限制，这种情况下本用例没有意义。
  // （清理用 rmSync 删目录项，不需要文件本身可写，无需恢复权限。）
  const result = resolveDraftModule({ [DRAFT_MODULE_ENV]: modulePath })
  if (process.getuid?.() === 0) return

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'draft-module-unreadable')
  assert.match(result.reason, /不可读/)
})

test('扩展名不是 .js：unreadable（createRequire 不能加载 .mjs）', (t) => {
  const { dir } = tempModule(t)
  const wasm = join(dir, 'draft_io.wasm')
  writeFileSync(wasm, 'wasm')
  const result = resolveDraftModule({ [DRAFT_MODULE_ENV]: wasm })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'draft-module-unreadable')
  assert.match(result.reason, /扩展名/)
})

/* ── 预检（profile + 文案）────────────────────────────────── */

test('struct profile 不需要 DRAFT_MODULE：预检通过且不解析路径', () => {
  const result = preflightDraftModule({ profile: STRUCT_PROFILE, env: {}, phase: 'startup' })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.required, false)
})

test('cad-only 缺模块：启动预检失败，文案说明当前 profile 与怎么修', () => {
  const result = preflightDraftModule({ profile: CAD_ONLY_PROFILE, env: {}, phase: 'startup' })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.status, 409)
  assert.equal(result.code, 'draft-module-missing')
  assert.match(result.message, /当前 profile（cad-only）需要 CAD 插件（bio-plugin-cad）/)
  assert.match(result.message, /DRAFT_MODULE=\/path\/to\/draft-rs\/pkg\/draft_io\.js/)
  assert.match(result.message, /BIO_PROFILE=struct/)
})

test('cad-only 缺模块：切换预检文案给出「先切回 struct」', () => {
  const result = preflightDraftModule({ profile: CAD_ONLY_PROFILE, env: {}, phase: 'switch' })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.message, /目标 profile（cad-only）需要 CAD 插件（bio-plugin-cad）/)
  assert.match(result.message, /未设置 DRAFT_MODULE/)
  assert.match(result.message, /先切回 struct/)
})

test('cad-only + 有效模块：预检返回 realpath，供写回 DRAFT_MODULE', (t) => {
  const { modulePath } = tempModule(t)
  const result = preflightDraftModule({
    profile: CAD_ONLY_PROFILE,
    env: { [DRAFT_MODULE_ENV]: modulePath },
    phase: 'switch',
  })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.required, true)
  assert.equal(result.path, realpathSync(modulePath))
  assert.equal(result.source, DRAFT_MODULE_ENV)
})

test('adoptDraftModulePath：别名命中时写回主变量，显式主变量不被覆盖', (t) => {
  const { modulePath } = tempModule(t)
  const aliasPreflight = preflightDraftModule({
    profile: CAD_ONLY_PROFILE,
    env: { [DRAFT_MODULE_ALIAS_ENV]: modulePath },
    phase: 'switch',
  })
  const env: NodeJS.ProcessEnv = {}
  adoptDraftModulePath(aliasPreflight, env)
  assert.equal(env[DRAFT_MODULE_ENV], realpathSync(modulePath))

  // 显式主变量（即使与预检解析结果不同）优先：不覆盖部署方配置。
  const explicit: NodeJS.ProcessEnv = { [DRAFT_MODULE_ENV]: '/explicit/draft_io.js' }
  adoptDraftModulePath(aliasPreflight, explicit)
  assert.equal(explicit[DRAFT_MODULE_ENV], '/explicit/draft_io.js')

  // struct 不需要 CAD：预检没有路径，什么都不写。
  const structResult = preflightDraftModule({
    profile: STRUCT_PROFILE,
    env: { [DRAFT_MODULE_ALIAS_ENV]: modulePath },
    phase: 'startup',
  })
  const untouched: NodeJS.ProcessEnv = {}
  adoptDraftModulePath(structResult, untouched)
  assert.deepEqual(untouched, {})
})
