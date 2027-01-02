import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  DRAFT_GEOM_MODULE_ENV,
  DRAFT_WASM_GEOM_SPECIFIER,
  DRAFT_WASM_IO_SPECIFIER,
  adoptInstalledBundleDraftKernels,
  discoverInstalledBundleDraftKernels,
} from './bundle-kernels.ts'
import { DRAFT_MODULE_ALIAS_ENV, DRAFT_MODULE_ENV } from './draft-module.ts'

/** 在临时 bundles 目录里放一个导出 ./io 与 ./geom 的 draft-wasm 假包。 */
function createFakeBundlesDir(t: { after: (fn: () => void) => void }): {
  readonly bundlesDir: string
  readonly packageRoot: string
} {
  const bundlesDir = mkdtempSync(join(tmpdir(), 'bio-bundle-kernels-'))
  t.after(() => rmSync(bundlesDir, { recursive: true, force: true }))
  const packageRoot = join(bundlesDir, 'node_modules', '@building-in-one', 'draft-wasm')
  mkdirSync(join(packageRoot, 'pkg'), { recursive: true })
  mkdirSync(join(packageRoot, 'pkg-geom'), { recursive: true })
  writeFileSync(join(bundlesDir, 'package.json'), '{"name":"bio-user-bundles","private":true}\n')
  writeFileSync(
    join(packageRoot, 'package.json'),
    JSON.stringify({
      name: '@building-in-one/draft-wasm',
      version: '0.1.0',
      type: 'module',
      exports: {
        './io': { default: './pkg/draft_io.js' },
        './geom': { default: './pkg-geom/draft_geom.js' },
      },
    }),
  )
  writeFileSync(join(packageRoot, 'pkg', 'draft_io.js'), 'export default {}\n')
  writeFileSync(join(packageRoot, 'pkg-geom', 'draft_geom.js'), 'export default {}\n')
  return { bundlesDir, packageRoot }
}

test('discoverInstalledBundleDraftKernels：从已安装 Bundle 目录解析 draft-wasm io/geom', (t) => {
  const { bundlesDir, packageRoot } = createFakeBundlesDir(t)
  const found = discoverInstalledBundleDraftKernels([join(bundlesDir, 'node_modules', 'bio-bundle-cad'), bundlesDir])

  assert.deepEqual(found, {
    io: join(packageRoot, 'pkg', 'draft_io.js'),
    geom: join(packageRoot, 'pkg-geom', 'draft_geom.js'),
  })
  assert.equal(
    discoverInstalledBundleDraftKernels([bundlesDir, '/nonexistent']).io,
    join(packageRoot, 'pkg', 'draft_io.js'),
  )
  assert.equal(discoverInstalledBundleDraftKernels([]).io, undefined)
})

test('adoptInstalledBundleDraftKernels：只补未显式配置的变量，不覆盖 DRAFT_MODULE / 别名 / geom', (t) => {
  const { bundlesDir, packageRoot } = createFakeBundlesDir(t)

  const freshEnv: NodeJS.ProcessEnv = {}
  const adopted = adoptInstalledBundleDraftKernels({ roots: [bundlesDir], env: freshEnv })
  assert.equal(freshEnv[DRAFT_MODULE_ENV], join(packageRoot, 'pkg', 'draft_io.js'))
  assert.equal(freshEnv[DRAFT_GEOM_MODULE_ENV], join(packageRoot, 'pkg-geom', 'draft_geom.js'))
  assert.equal(adopted.io, freshEnv[DRAFT_MODULE_ENV])
  assert.equal(adopted.geom, freshEnv[DRAFT_GEOM_MODULE_ENV])

  // 显式主变量（即使指向无效路径）优先，且 geom 仍能独立补全。
  const explicitIoEnv: NodeJS.ProcessEnv = { [DRAFT_MODULE_ENV]: '/explicit/draft_io.js' }
  const onlyGeom = adoptInstalledBundleDraftKernels({ roots: [bundlesDir], env: explicitIoEnv })
  assert.equal(explicitIoEnv[DRAFT_MODULE_ENV], '/explicit/draft_io.js')
  assert.equal(explicitIoEnv[DRAFT_GEOM_MODULE_ENV], join(packageRoot, 'pkg-geom', 'draft_geom.js'))
  assert.equal(onlyGeom.io, undefined)
  assert.equal(onlyGeom.geom, explicitIoEnv[DRAFT_GEOM_MODULE_ENV])

  // 只设置兼容别名也算显式配置：不改写别名，也不写主变量。
  const aliasEnv: NodeJS.ProcessEnv = { [DRAFT_MODULE_ALIAS_ENV]: '/explicit/alias.js' }
  const aliasAdoption = adoptInstalledBundleDraftKernels({ roots: [bundlesDir], env: aliasEnv })
  assert.equal(aliasEnv[DRAFT_MODULE_ENV], undefined)
  assert.equal(aliasAdoption.io, undefined)

  // geom 显式配置不被覆盖；io 仍可补全。
  const explicitGeomEnv: NodeJS.ProcessEnv = { [DRAFT_GEOM_MODULE_ENV]: '/explicit/draft_geom.js' }
  const onlyIo = adoptInstalledBundleDraftKernels({ roots: [bundlesDir], env: explicitGeomEnv })
  assert.equal(explicitGeomEnv[DRAFT_GEOM_MODULE_ENV], '/explicit/draft_geom.js')
  assert.equal(onlyIo.geom, undefined)
  assert.equal(onlyIo.io, join(packageRoot, 'pkg', 'draft_io.js'))

  // 空串/纯空白视为未设置（与既有 env 口径一致）。
  const blankEnv: NodeJS.ProcessEnv = {
    [DRAFT_MODULE_ENV]: '  ',
    [DRAFT_MODULE_ALIAS_ENV]: '',
    [DRAFT_GEOM_MODULE_ENV]: '',
  }
  adoptInstalledBundleDraftKernels({ roots: [bundlesDir], env: blankEnv })
  assert.equal(blankEnv[DRAFT_MODULE_ENV], join(packageRoot, 'pkg', 'draft_io.js'))
  assert.equal(blankEnv[DRAFT_GEOM_MODULE_ENV], join(packageRoot, 'pkg-geom', 'draft_geom.js'))
})

test('adoptInstalledBundleDraftKernels：未安装 draft-wasm 时不写任何变量（保持显式失败/回退）', (t) => {
  const emptyRoot = mkdtempSync(join(tmpdir(), 'bio-bundle-kernels-empty-'))
  t.after(() => rmSync(emptyRoot, { recursive: true, force: true }))
  const env: NodeJS.ProcessEnv = {}
  const adopted = adoptInstalledBundleDraftKernels({ roots: [emptyRoot], env })
  assert.deepEqual(adopted, {})
  assert.deepEqual(env, {})
  assert.deepEqual(discoverInstalledBundleDraftKernels([emptyRoot]), {})
  assert.equal(DRAFT_WASM_IO_SPECIFIER, '@building-in-one/draft-wasm/io')
  assert.equal(DRAFT_WASM_GEOM_SPECIFIER, '@building-in-one/draft-wasm/geom')
})
