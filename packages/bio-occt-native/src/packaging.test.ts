/**
 * 发布包清单/校验和/体积的纯函数测试（K4）。
 *
 * 这些测试**不碰文件系统**：发布包是流水线的产物，"清单格式对不对、校验
 * 能不能抓住篡改、体积预算会不会误放行"都是可以在内存里判定的事实。真实
 * 打包（构建 OCCT、写 tar.gz/zip）的验证见 `native/occt-sidecar/scripts/`
 * 与 `docs/native-occt-packaging.md`。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  NATIVE_PACKAGE_FORMAT,
  NATIVE_PACKAGE_MANIFEST_FILE,
  NATIVE_PACKAGE_SCHEMA_VERSION,
  buildNativePackageManifest,
  checkNativePackageCompatibility,
  checkNativePackageSize,
  formatByteSize,
  formatSha256Sums,
  isSafePackagePath,
  isSha256Hex,
  nativePackageTotalBytes,
  parseNativePackageManifest,
  parseSha256Sums,
  sha256Hex,
  verifyNativePackageChecksums,
  verifyNativePackageFiles,
} from './packaging.ts'
import type {
  NativePackageFileEntry,
  NativeSidecarPackageManifest,
} from './packaging.ts'

const BIN_SHA = sha256Hex('sidecar-binary')
const LICENSE_SHA = sha256Hex('license-text')

function entries(): NativePackageFileEntry[] {
  return [
    { path: 'bin/bio-occt-sidecar', bytes: 538_000, sha256: BIN_SHA },
    { path: 'LICENSE', bytes: 1_234, sha256: LICENSE_SHA },
  ]
}

function makeManifest(
  overrides: Partial<Parameters<typeof buildNativePackageManifest>[0]> = {},
): NativeSidecarPackageManifest {
  return buildNativePackageManifest({
    version: '0.1.0',
    target: 'linux-x64',
    protocolVersion: 1,
    occtVersion: '7.9.1',
    createdAt: '2026-11-30T00:00:00.000Z',
    files: entries(),
    ...overrides,
  })
}

/** 捕获同步抛出的错误消息（清单解析器用抛错表达"这不是一个可用的包"）。 */
function throwsMessage(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    assert.ok(error instanceof Error, `期望 Error，实际 ${String(error)}`)
    return error.message
  }
  assert.fail('期望抛出错误，但没有抛')
}

describe('MANIFEST 构建（buildNativePackageManifest）', () => {
  test('默认 name/executable，文件按路径排序，format/schema 固定', () => {
    const manifest = makeManifest({
      files: [
        { path: 'LICENSE', bytes: 10, sha256: LICENSE_SHA },
        { path: 'bin/bio-occt-sidecar', bytes: 20, sha256: BIN_SHA },
        { path: 'NOTICE', bytes: 30, sha256: LICENSE_SHA },
      ],
    })
    assert.equal(manifest.format, NATIVE_PACKAGE_FORMAT)
    assert.equal(manifest.schemaVersion, NATIVE_PACKAGE_SCHEMA_VERSION)
    assert.equal(manifest.name, 'bio-occt-sidecar')
    assert.equal(manifest.executable, 'bin/bio-occt-sidecar')
    assert.equal(manifest.occtVersion, '7.9.1')
    assert.deepEqual(
      manifest.files.map((file) => file.path),
      ['LICENSE', 'NOTICE', 'bin/bio-occt-sidecar'],
    )
  })

  test('拒绝本版不支持的目标平台（跨平台要先扩清单）', () => {
    const message = throwsMessage(() => makeManifest({ target: 'darwin-arm64' }))
    assert.match(message, /darwin-arm64/)
    assert.match(message, /linux-x64/)
  })

  test('拒绝绝对路径 / .. 穿越 / 反斜杠', () => {
    for (const path of ['/etc/passwd', 'lib/../../etc/passwd', 'lib\\TKernel.so']) {
      const message = throwsMessage(() =>
        makeManifest({
          files: [
            { path, bytes: 1, sha256: BIN_SHA },
            { path: 'bin/bio-occt-sidecar', bytes: 1, sha256: BIN_SHA },
          ],
        }),
      )
      assert.match(message, /相对 POSIX 路径/, path)
    }
  })

  test('拒绝重复文件路径（清单必须可枚举唯一文件）', () => {
    const message = throwsMessage(() =>
      makeManifest({
        files: [
          { path: 'bin/bio-occt-sidecar', bytes: 1, sha256: BIN_SHA },
          { path: 'bin/bio-occt-sidecar', bytes: 2, sha256: BIN_SHA },
        ],
      }),
    )
    assert.match(message, /重复/)
  })

  test('拒绝 executable 未登记在 files 里（清单必须可自证）', () => {
    const message = throwsMessage(() =>
      makeManifest({
        executable: 'bin/other',
        files: [{ path: 'bin/bio-occt-sidecar', bytes: 1, sha256: BIN_SHA }],
      }),
    )
    assert.match(message, /bin\/other/)
    assert.match(message, /files/)
  })

  test('拒绝非法 OCCT 版本 / 时间 / sha256 / 协议版本', () => {
    assert.match(
      throwsMessage(() => makeManifest({ occtVersion: 'occt-7.9' })),
      /OCCT 版本号|occtVersion/,
    )
    assert.match(
      throwsMessage(() => makeManifest({ createdAt: '昨天' })),
      /ISO-8601/,
    )
    assert.match(
      throwsMessage(() =>
        makeManifest({
          files: [
            { path: 'bin/bio-occt-sidecar', bytes: 1, sha256: 'ABC' },
          ],
        }),
      ),
      /sha256/,
    )
    assert.match(
      throwsMessage(() => makeManifest({ protocolVersion: 0 })),
      /protocolVersion/,
    )
  })
})

describe('MANIFEST 解析（parseNativePackageManifest）', () => {
  test('构建 → JSON → 解析 roundtrip（含 build 溯源）', () => {
    const manifest = makeManifest({
      build: {
        compiler: 'gcc (Ubuntu 11.4.0) 11.4.0',
        cmake: 'cmake version 3.22.1',
        occtSourceUrl: 'https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/refs/tags/V7_9_1',
        occtSourceSha256: 'de442298cd8860f5580b01007f67f0ecd0b8900cfa4da467fa3c823c2d1a45df',
      },
    })
    const parsed = parseNativePackageManifest(JSON.stringify(manifest))
    assert.deepEqual(parsed, manifest)
  })

  test('拒绝坏 JSON / 错 format / 不认识的 schemaVersion', () => {
    assert.match(
      throwsMessage(() => parseNativePackageManifest('{ not json')),
      /不是合法 JSON/,
    )
    const wrongFormat = JSON.stringify({ ...makeManifest(), format: 'something-else' })
    assert.match(throwsMessage(() => parseNativePackageManifest(wrongFormat)), /format/)
    const wrongSchema = JSON.stringify({
      ...makeManifest(),
      schemaVersion: NATIVE_PACKAGE_SCHEMA_VERSION + 1,
    })
    assert.match(
      throwsMessage(() => parseNativePackageManifest(wrongSchema)),
      /schemaVersion/,
    )
  })

  test('拒绝缺字段（occtVersion / executable / files）', () => {
    const base = makeManifest()
    const missingVersion: Record<string, unknown> = { ...base }
    delete missingVersion['occtVersion']
    assert.match(
      throwsMessage(() => parseNativePackageManifest(JSON.stringify(missingVersion))),
      /occtVersion/,
    )

    const missingExecutable: Record<string, unknown> = { ...base }
    delete missingExecutable['executable']
    assert.match(
      throwsMessage(() => parseNativePackageManifest(JSON.stringify(missingExecutable))),
      /executable/,
    )

    assert.match(
      throwsMessage(() =>
        parseNativePackageManifest(JSON.stringify({ ...base, files: [] })),
      ),
      /files/,
    )
  })

  test('拒绝文件表里的重复路径与 executable 缺失', () => {
    const base = makeManifest()
    const duplicate = JSON.stringify({
      ...base,
      files: [...base.files, { ...(base.files[0] ?? { path: 'x', bytes: 0, sha256: BIN_SHA }) }],
    })
    assert.match(
      throwsMessage(() => parseNativePackageManifest(duplicate)),
      /重复/,
    )

    const executableMissing = JSON.stringify({
      ...base,
      files: base.files.filter((file) => file.path !== base.executable),
    })
    assert.match(
      throwsMessage(() => parseNativePackageManifest(executableMissing)),
      /executable/,
    )
  })
})

describe('SHA256SUMS（format/parse）', () => {
  test('格式化：按路径排序、两个空格、末尾换行，可被 sha256sum -c 读取', () => {
    const text = formatSha256Sums([
      { path: 'LICENSE', sha256: LICENSE_SHA },
      { path: 'bin/bio-occt-sidecar', sha256: BIN_SHA },
    ])
    assert.equal(
      text,
      `${LICENSE_SHA}  LICENSE\n${BIN_SHA}  bin/bio-occt-sidecar\n`,
    )
    assert.equal(formatSha256Sums([]), '')
  })

  test('格式化拒绝重复路径与非法哈希', () => {
    assert.match(
      throwsMessage(() =>
        formatSha256Sums([
          { path: 'LICENSE', sha256: LICENSE_SHA },
          { path: 'LICENSE', sha256: BIN_SHA },
        ]),
      ),
      /重复/,
    )
    assert.match(
      throwsMessage(() => formatSha256Sums([{ path: 'LICENSE', sha256: 'nope' }])),
      /sha256/,
    )
  })

  test('解析 roundtrip（含二进制模式标记 * 与 CRLF）', () => {
    const text =
      `${BIN_SHA} *bin/bio-occt-sidecar\r\n` + `${LICENSE_SHA}  LICENSE\n`
    const entries = parseSha256Sums(text)
    assert.deepEqual(entries, [
      { path: 'bin/bio-occt-sidecar', sha256: BIN_SHA },
      { path: 'LICENSE', sha256: LICENSE_SHA },
    ])
    assert.equal(formatSha256Sums(entries), formatSha256Sums(entries))
  })

  test('解析拒绝畸形行并给出行号', () => {
    const message = throwsMessage(() =>
      parseSha256Sums(`${LICENSE_SHA}  LICENSE\nnot-a-checksum-line\n`),
    )
    assert.match(message, /第 2 行/)
    assert.match(message, /sha256sum/)
  })

  test('解析拒绝路径穿越、重复路径', () => {
    assert.match(
      throwsMessage(() => parseSha256Sums(`${BIN_SHA}  ../escape\n`)),
      /相对路径/,
    )
    assert.match(
      throwsMessage(() =>
        parseSha256Sums(`${BIN_SHA}  LICENSE\n${LICENSE_SHA}  LICENSE\n`),
      ),
      /重复/,
    )
  })

  test('校验和与清单一致：允许 MANIFEST.json 多出，其它多出报错', () => {
    const manifest = makeManifest()
    const base = manifest.files.map((file) => ({ path: file.path, sha256: file.sha256 }))
    const withManifest = [
      ...base,
      { path: NATIVE_PACKAGE_MANIFEST_FILE, sha256: BIN_SHA },
    ]
    assert.equal(verifyNativePackageChecksums(manifest, withManifest).ok, true)

    const missing = verifyNativePackageChecksums(manifest, base.slice(0, 1))
    assert.equal(missing.ok, false)
    assert.match(missing.problems[0]?.message ?? '', /缺少/)

    const extra = verifyNativePackageChecksums(manifest, [
      ...base,
      { path: 'stray.txt', sha256: BIN_SHA },
    ])
    assert.equal(extra.ok, false)
    assert.match(extra.problems[0]?.message ?? '', /多出/)
  })
})

describe('逐文件校验（verifyNativePackageFiles）', () => {
  test('大小与哈希都对：ok；问题列表为空', () => {
    const manifest = makeManifest()
    const actual = Object.fromEntries(
      manifest.files.map((file) => [file.path, { bytes: file.bytes, sha256: file.sha256 }]),
    )
    const result = verifyNativePackageFiles(manifest, actual)
    assert.equal(result.ok, true)
    assert.deepEqual(result.problems, [])
  })

  test('缺文件：指名路径', () => {
    const manifest = makeManifest()
    const result = verifyNativePackageFiles(manifest, {
      LICENSE: { bytes: 1_234, sha256: LICENSE_SHA },
    })
    assert.equal(result.ok, false)
    assert.match(result.problems[0]?.message ?? '', /bin\/bio-occt-sidecar/)
    assert.match(result.problems[0]?.message ?? '', /缺少/)
  })

  test('多出未登记文件：整包必须可枚举', () => {
    const manifest = makeManifest()
    const actual = Object.fromEntries(
      manifest.files.map((file) => [file.path, { bytes: file.bytes, sha256: file.sha256 }]),
    )
    actual['lib/libTKernel.so'] = { bytes: 10, sha256: BIN_SHA }
    const result = verifyNativePackageFiles(manifest, actual)
    assert.equal(result.ok, false)
    assert.match(result.problems[0]?.message ?? '', /未登记/)
  })

  test('大小不符与 sha256 不符分别报出（一次收集所有问题）', () => {
    const manifest = makeManifest()
    const actual = {
      'bin/bio-occt-sidecar': { bytes: 1, sha256: LICENSE_SHA },
      LICENSE: { bytes: 1_234, sha256: LICENSE_SHA },
    }
    const result = verifyNativePackageFiles(manifest, actual)
    assert.equal(result.ok, false)
    const messages = result.problems.map((problem) => problem.message).join('\n')
    assert.match(messages, /文件大小/)
    assert.match(messages, /sha256/)
  })
})

describe('体积预算（checkNativePackageSize）', () => {
  test('实测量级（压缩 40 MiB / 解包 80 MiB）在预算内', () => {
    const result = checkNativePackageSize({
      archiveBytes: 40 * 1024 * 1024,
      unpackedBytes: 80 * 1024 * 1024,
    })
    assert.equal(result.ok, true)
  })

  test('归档超限与解包超限分别给出可读体积', () => {
    const archive = checkNativePackageSize({ archiveBytes: 500 * 1024 * 1024 })
    assert.equal(archive.ok, false)
    assert.match(archive.problems[0]?.message ?? '', /MiB|GiB/)
    assert.match(archive.problems[0]?.message ?? '', /上限/)

    const unpacked = checkNativePackageSize({ unpackedBytes: 2 * 1024 * 1024 * 1024 })
    assert.equal(unpacked.ok, false)
    assert.match(unpacked.problems[0]?.message ?? '', /解包/)
  })

  test('非法字节数（负数/NaN）报错而不是静默通过', () => {
    const result = checkNativePackageSize({
      archiveBytes: -1,
      unpackedBytes: Number.NaN,
    })
    assert.equal(result.ok, false)
    assert.equal(result.problems.length, 2)
  })

  test('合计字节数是清单文件之和', () => {
    const manifest = makeManifest()
    assert.equal(nativePackageTotalBytes(manifest), 538_000 + 1_234)
  })
})

describe('兼容性（checkNativePackageCompatibility）', () => {
  test('target / 协议 / OCCT 版本全匹配：ok', () => {
    const result = checkNativePackageCompatibility(makeManifest(), {
      target: 'linux-x64',
      protocolVersion: 1,
      occtVersion: '7.9.1',
    })
    assert.equal(result.ok, true)
  })

  test('target 不一致：明确说"用对应平台的包"', () => {
    const result = checkNativePackageCompatibility(makeManifest(), {
      target: 'darwin-arm64',
    })
    assert.equal(result.ok, false)
    assert.match(result.problems[0]?.message ?? '', /linux-x64/)
    assert.match(result.problems[0]?.message ?? '', /darwin-arm64/)
  })

  test('协议不一致：提示同步升级 sidecar 与客户端', () => {
    const result = checkNativePackageCompatibility(makeManifest(), {
      protocolVersion: 2,
    })
    assert.equal(result.ok, false)
    assert.match(result.problems[0]?.message ?? '', /协议/)
  })

  test('OCCT 主次版本不同 → 不匹配；7.9 期望接受 7.9.1；7.9.1 钉死补丁位', () => {
    const mismatched = checkNativePackageCompatibility(makeManifest(), {
      occtVersion: '7.8.2',
    })
    assert.equal(mismatched.ok, false)
    assert.match(mismatched.problems[0]?.message ?? '', /7\.8\.2/)

    assert.equal(
      checkNativePackageCompatibility(makeManifest(), { occtVersion: '7.9' }).ok,
      true,
    )
    const patchMismatch = checkNativePackageCompatibility(
      makeManifest({ occtVersion: '7.9.0' }),
      { occtVersion: '7.9.1' },
    )
    assert.equal(patchMismatch.ok, false)
    assert.match(patchMismatch.problems[0]?.message ?? '', /补丁/)
  })
})

describe('基础工具（哈希/路径/体积格式）', () => {
  test('sha256 已知向量：空串与 abc', () => {
    assert.equal(
      sha256Hex(''),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    assert.equal(
      sha256Hex('abc'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    assert.equal(isSha256Hex('A'.repeat(64)), false)
    assert.equal(isSha256Hex('a'.repeat(64)), true)
  })

  test('包内路径判定：拒绝绝对/穿越/反斜杠/空段', () => {
    assert.equal(isSafePackagePath('bin/bio-occt-sidecar'), true)
    assert.equal(isSafePackagePath('lib/libTKernel.so.7.9.1'), true)
    for (const path of ['', '/bin/x', 'a/../b', 'a\\b', './a', 'a//b']) {
      assert.equal(isSafePackagePath(path), false, path)
    }
  })

  test('体积格式化：字节/KiB/MiB/GiB 与非法输入', () => {
    assert.equal(formatByteSize(0), '0 B')
    assert.equal(formatByteSize(1_024), '1.00 KiB')
    assert.equal(formatByteSize(66 * 1024 * 1024), '66.0 MiB')
    assert.equal(formatByteSize(Number.NaN), 'NaN')
  })
})
