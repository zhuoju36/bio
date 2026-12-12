/**
 * 客户端插件 `.js` 的**语法守卫**。
 *
 * 为什么需要：客户端插件是服务端原样下发的浏览器 ESM，**不参与** TypeScript
 * 工程、也不被单测 import（除了少数被直接测的模块）。于是一个纯语法错误可以
 * 悄悄进 main：`b789cb78` 把 `async function` 写进对象字面量，`bio-plugin-cad3d`
 * 整个模块在浏览器里 `Unexpected identifier`，插件全灭，而 `pnpm test` 全绿。
 *
 * 做法：一次 Node 进程用 `vm.SourceTextModule` 解析所有插件的 client 目录下 .js
 * （跳过 test 目录），任何解析失败都把文件名+错误原文报出来。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const REPO = resolve(HERE, '../../..')

function collectClientModules(root: string): string[] {
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const stats = statSync(path)
      if (stats.isDirectory()) {
        // 插件自带的 DOM 替身/测试不进主模块语法面。
        if (name !== 'test' && name !== 'tests') walk(path)
      } else if (name.endsWith('.js')) {
        files.push(path)
      }
    }
  }
  for (const entry of readdirSync(root)) {
    const clientDir = join(root, entry, 'client')
    let isDir = false
    try {
      isDir = statSync(clientDir).isDirectory()
    } catch {
      isDir = false
    }
    if (isDir) walk(clientDir)
  }
  return files.sort()
}

test('客户端插件 .js 全部能被 ESM 解析（tsc 与单测都不覆盖这类文件）', () => {
  const files = collectClientModules(join(REPO, 'packages'))
  assert.ok(files.length > 400, `扫描到的客户端模块太少（${files.length}），目录结构可能变了`)

  const script = [
    "const { SourceTextModule } = require('node:vm')",
    "const { readFileSync } = require('node:fs')",
    'const files = JSON.parse(process.argv[1])',
    'const bad = []',
    'for (const file of files) {',
    '  try { new SourceTextModule(readFileSync(file, "utf8"), { identifier: file }) }',
    '  catch (error) { bad.push(file + ": " + (error && error.message ? error.message : String(error))) }',
    '}',
    'if (bad.length > 0) { console.error(bad.join("\\n")); process.exit(1) }',
  ].join('\n')

  try {
    execFileSync(process.execPath, ['--experimental-vm-modules', '-e', script, JSON.stringify(files)], {
      stdio: 'pipe',
      encoding: 'utf8',
    })
  } catch (error) {
    const stderr = typeof error === 'object' && error !== null && 'stderr' in error ? String(error.stderr) : ''
    assert.fail(`客户端插件存在语法错误：\n${stderr}`)
  }
})
