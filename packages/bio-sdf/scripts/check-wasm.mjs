#!/usr/bin/env node
/**
 * 校验 vendor 内 libfive wasm 产物的 SHA-256 与体积。
 *
 * 为什么需要它：wasm 是预编译产物，不随每次构建重编；如果文件被替换/截断
 * （例如打包时漏了 .wasm、或有人本地重编），测试仍可能"看起来通过"但行为
 * 已经漂移。清单里的 hash 与 P219 spike 的产物一致，重编 wasm 时按
 * `vendor/libfive/SOURCE_OFFER.md` 的步骤更新本清单。
 *
 * 用法：`pnpm --filter @building-in-one/bio-sdf run check:wasm`
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const vendorRoot = join(here, '..', 'vendor', 'libfive')
const manifestPath = join(vendorRoot, 'wasm-manifest.json')

let manifest
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
} catch (error) {
  console.error(`无法读取 ${manifestPath}：${String(error)}`)
  process.exit(1)
}

if (typeof manifest !== 'object' || manifest === null || typeof manifest.artifacts !== 'object') {
  console.error('wasm-manifest.json 结构不合法：缺少 artifacts 对象')
  process.exit(1)
}

let failed = false
const lines = []
for (const [relativePath, expected] of Object.entries(manifest.artifacts)) {
  const absolutePath = join(vendorRoot, relativePath)
  let bytes
  try {
    bytes = readFileSync(absolutePath)
  } catch (error) {
    console.error(`缺少产物 ${relativePath}：${String(error)}`)
    failed = true
    continue
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const sizeOk = bytes.byteLength === expected.bytes
  const hashOk = sha256 === expected.sha256
  if (!sizeOk || !hashOk) failed = true
  lines.push(
    `${relativePath.padEnd(42)} ${String(bytes.byteLength).padStart(9)} B  ` +
      `${sizeOk ? 'size✓' : `size✗(期望 ${expected.bytes})`}  ` +
      `${hashOk ? 'sha256✓' : `sha256✗(期望 ${expected.sha256})`}`,
  )
}

for (const line of lines) console.log(line)
console.log(
  `libfive commit ${manifest.libfiveCommit} / emsdk ${manifest.emsdk} / ` +
    `Eigen ${manifest.eigen} / Boost ${manifest.boost}`,
)

if (failed) {
  console.error('\nwasm 产物与清单不一致：重新构建或更新 wasm-manifest.json（见 SOURCE_OFFER.md）。')
  process.exit(1)
}
console.log('wasm 产物校验通过。')
