import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  DRAFT_GEOM_MODULE_ENV,
  DRAFT_WASM_GEOM_SPECIFIER,
  DRAFT_WASM_IO_SPECIFIER,
  adoptInstalledSuiteDraftKernels,
  discoverInstalledSuiteDraftKernels,
} from './suite-kernels.ts'
import { DRAFT_MODULE_ALIAS_ENV, DRAFT_MODULE_ENV } from './draft-module.ts'

/** 在临时 suites 目录里放一个导出 ./io 与 ./geom 的 draft-wasm 假包。 */
function createFakeSuitesDir(t: { after: (fn: () => void) => void }): {
  readonly suitesDir: string
  readonly packageRoot: string
} {
  const suitesDir = mkdtempSync(join(tmpdir(), 'bio-suite-kernels-'))
  t.after(() => rmSync(suitesDir, { recursive: true, force: true }))
  const packageRoot = join(suitesDir, 'node_modules', '@building-in-one', 'draft-wasm')
  mkdirSync(join(packageRoot, 'pkg'), { recursive: true })
  mkdirSync(join(packageRoot, 'pkg-geom'), { recursive: true })
  writeFileSync(join(suitesDir, 'package.json'), '{"name":"bio-user-suites","private":true}\n')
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
  return { suitesDir, packageRoot }
}

test('discoverInstalledSuiteDraftKernels：从已安装套件目录解析 draft-wasm io/geom', (t) => {
  const { suitesDir, packageRoot } = createFakeSuitesDir(t)
  const found = discoverInstalledSuiteDraftKernels([join(suitesDir, 'node_modules', 'bio-suite-cad'), suitesDir])

  assert.deepEqual(found, {
    io: join(packageRoot, 'pkg', 'draft_io.js'),
    geom: join(packageRoot, 'pkg-geom', 'draft_geom.js'),
  })
  assert.equal(
    discoverInstalledSuiteDraftKernels([suitesDir, '/nonexistent']).io,
    join(packageRoot, 'pkg', 'draft_io.js'),
  )
  assert.equal(discoverInstalledSuiteDraftKernels([]).io, undefined)
})

test('adoptInstalledSuiteDraftKernels：只补未显式配置的变量，不覆盖 DRAFT_MODULE / 别名 / geom', (t) => {
  const { suitesDir, packageRoot } = createFakeSuitesDir(t)

  const freshEnv: NodeJS.ProcessEnv = {}
  const adopted = adoptInstalledSuiteDraftKernels({ roots: [suitesDir], env: freshEnv })
  assert.equal(freshEnv[DRAFT_MODULE_ENV], join(packageRoot, 'pkg', 'draft_io.js'))
  assert.equal(freshEnv[DRAFT_GEOM_MODULE_ENV], join(packageRoot, 'pkg-geom', 'draft_geom.js'))
  assert.equal(adopted.io, freshEnv[DRAFT_MODULE_ENV])
  assert.equal(adopted.geom, freshEnv[DRAFT_GEOM_MODULE_ENV])

  // 显式主变量（即使指向无效路径）优先，且 geom 仍能独立补全。
  const explicitIoEnv: NodeJS.ProcessEnv = { [DRAFT_MODULE_ENV]: '/explicit/draft_io.js' }
  const onlyGeom = adoptInstalledSuiteDraftKernels({ roots: [suitesDir], env: explicitIoEnv })
  assert.equal(explicitIoEnv[DRAFT_MODULE_ENV], '/explicit/draft_io.js')
  assert.equal(explicitIoEnv[DRAFT_GEOM_MODULE_ENV], join(packageRoot, 'pkg-geom', 'draft_geom.js'))
  assert.equal(onlyGeom.io, undefined)
  assert.equal(onlyGeom.geom, explicitIoEnv[DRAFT_GEOM_MODULE_ENV])

  // 只设置兼容别名也算显式配置：不改写别名，也不写主变量。
  const aliasEnv: NodeJS.ProcessEnv = { [DRAFT_MODULE_ALIAS_ENV]: '/explicit/alias.js' }
  const aliasAdoption = adoptInstalledSuiteDraftKernels({ roots: [suitesDir], env: aliasEnv })
  assert.equal(aliasEnv[DRAFT_MODULE_ENV], undefined)
  assert.equal(aliasAdoption.io, undefined)

  // geom 显式配置不被覆盖；io 仍可补全。
  const explicitGeomEnv: NodeJS.ProcessEnv = { [DRAFT_GEOM_MODULE_ENV]: '/explicit/draft_geom.js' }
  const onlyIo = adoptInstalledSuiteDraftKernels({ roots: [suitesDir], env: explicitGeomEnv })
  assert.equal(explicitGeomEnv[DRAFT_GEOM_MODULE_ENV], '/explicit/draft_geom.js')
  assert.equal(onlyIo.geom, undefined)
  assert.equal(onlyIo.io, join(packageRoot, 'pkg', 'draft_io.js'))

  // 空串/纯空白视为未设置（与既有 env 口径一致）。
  const blankEnv: NodeJS.ProcessEnv = {
    [DRAFT_MODULE_ENV]: '  ',
    [DRAFT_MODULE_ALIAS_ENV]: '',
    [DRAFT_GEOM_MODULE_ENV]: '',
  }
  adoptInstalledSuiteDraftKernels({ roots: [suitesDir], env: blankEnv })
  assert.equal(blankEnv[DRAFT_MODULE_ENV], join(packageRoot, 'pkg', 'draft_io.js'))
  assert.equal(blankEnv[DRAFT_GEOM_MODULE_ENV], join(packageRoot, 'pkg-geom', 'draft_geom.js'))
})

test('adoptInstalledSuiteDraftKernels：未安装 draft-wasm 时不写任何变量（保持显式失败/回退）', (t) => {
  const emptyRoot = mkdtempSync(join(tmpdir(), 'bio-suite-kernels-empty-'))
  t.after(() => rmSync(emptyRoot, { recursive: true, force: true }))
  const env: NodeJS.ProcessEnv = {}
  const adopted = adoptInstalledSuiteDraftKernels({ roots: [emptyRoot], env })
  assert.deepEqual(adopted, {})
  assert.deepEqual(env, {})
  assert.deepEqual(discoverInstalledSuiteDraftKernels([emptyRoot]), {})
  assert.equal(DRAFT_WASM_IO_SPECIFIER, '@building-in-one/draft-wasm/io')
  assert.equal(DRAFT_WASM_GEOM_SPECIFIER, '@building-in-one/draft-wasm/geom')
})
