#!/usr/bin/env node
/**
 * bio-occt-sidecar 可复现发布打包（K4）。
 *
 * 一条命令做四件事：
 *   1. 构建最小 OCCT（已安装则复用；`--skip-occt-build` 强制复用）；
 *   2. 构建 sidecar（已有安装则复用；`--rebuild` 强制重编）；
 *   3. 按约定暂存发布包目录：二进制、可选 OCCT 共享库、许可全文、
 *      `MANIFEST.json`（版本/OCCT 版本/协议/逐文件 sha256）、`SHA256SUMS`；
 *   4. 生成确定性的 `.tar.gz` 与 `.zip`，再分别写 `.sha256`。
 *
 * 为什么是 Node 而不是纯 shell：zip 没有稳定的系统工具（本机连 `zip` 都
 * 没装），清单/校验和必须与 TS 客户端共用同一份格式定义。脚本 import
 * `packages/bio-occt-native/src/packaging.ts`（Node 24 类型擦除直接加载），
 * 所以清单格式只有一处实现。
 *
 * 只支持 **linux-x64**（K4 范围）。跨平台产物、代码签名/公证**未实现**，
 * 见 docs/native-occt-packaging.md §9。
 *
 * 用法：
 *   node native/occt-sidecar/scripts/package-sidecar.mjs
 *   node native/occt-sidecar/scripts/package-sidecar.mjs --help
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

import {
  NATIVE_PACKAGE_CHECKSUMS_FILE,
  NATIVE_PACKAGE_MANIFEST_FILE,
  NATIVE_PACKAGE_TARGETS,
  NATIVE_SIDECAR_EXECUTABLE,
  buildNativePackageManifest,
  checkNativePackageSize,
  formatByteSize,
  formatSha256Sums,
  nativePackageTotalBytes,
  parseNativePackageManifest,
  parseSha256Sums,
  sha256Hex,
  verifyNativePackageChecksums,
  verifyNativePackageFiles,
} from '../../../packages/bio-occt-native/src/packaging.ts'
import { NATIVE_SIDECAR_PROTOCOL_VERSION } from '../../../packages/bio-occt-native/src/protocol-version.ts'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SCRIPT_DIR = dirname(SCRIPT_PATH)
const SIDECAR_SOURCE_DIR = resolve(SCRIPT_DIR, '..')
const REPO_ROOT = resolve(SIDECAR_SOURCE_DIR, '..', '..')

/** 与 build-occt-minimal.sh 的缺省值保持一致（可被参数覆盖）。 */
const DEFAULT_OCCT_VERSION = '7.9.1'
const DEFAULT_OCCT_SHA256 = 'de442298cd8860f5580b01007f67f0ecd0b8900cfa4da467fa3c823c2d1a45df'
const DEFAULT_OCCT_SOURCE_URL = (version) =>
  `https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/refs/tags/V${version.replaceAll('.', '_')}`
const OCCT_BUILD_SUMMARY =
  'Foundation/ModelingData/ModelingAlgorithms（含 TKFillet/TKMesh/TKBO/TKOffset）; ' +
  'Shared; Visualization/DataExchange/ApplicationFramework/Draw/DETools OFF; ' +
  'USE_TK/FREETYPE/TBB/XLIB/OPENGL/FFMPEG/FREEIMAGE/RAPIDJSON OFF'

const USAGE = `bio-occt-sidecar 发布打包（K4，linux-x64）

用法：
  node native/occt-sidecar/scripts/package-sidecar.mjs [选项]

选项：
  --version <ver>           sidecar 版本（缺省读根 package.json 的 version）
  --occt-version <ver>      OCCT 版本（缺省从安装头 Standard_Version.hxx 读取）
  --target <target>         目标平台（缺省 linux-x64；本版只支持这一个）
  --work-dir <dir>          OCCT 源码/构建根（缺省 /tmp/occt）
  --occt-dir <dir>          已安装 OCCT 前缀（缺省 <work-dir>/install）
  --occt-source <dir>       OCCT 源码目录（缺省 <work-dir>/OCCT-<ver>，用于许可全文）
  --occt-source-url <url>   源码下载地址（写进 MANIFEST 溯源）
  --occt-source-sha256 <h>  源码归档 sha256（7.9.1 有内置缺省值）
  --build-dir <dir>         sidecar CMake 构建目录（缺省 /tmp/bio-occt-sidecar-build）
  --install-dir <dir>       sidecar 安装前缀（缺省 /tmp/bio-occt-sidecar）
  --bin <path>              直接使用已有可执行文件（跳过 sidecar 构建）
  --out <dir>               输出目录（缺省 <repo>/dist/native；已在 .gitignore）
  --jobs <n>                编译并行度（缺省 CPU 核数）
  --epoch <seconds>         归档时间戳/SOURCE_DATE_EPOCH（缺省取环境或当前时间）
  --no-libs                 不随包 OCCT 共享库（要求目标机有同版本 OCCT）
  --no-smoke-test           跳过"暂存目录里真的 handshake"冒烟检查
  --skip-occt-build         不自建 OCCT（要求 --occt-dir 已有安装）
  --skip-sidecar-build      不自建 sidecar（要求安装前缀已有二进制）
  --rebuild                 强制重编 OCCT + sidecar
  -h, --help                显示本帮助

产物（<out>/）：
  bio-occt-sidecar-<version>-<target>/            解包目录（含 MANIFEST.json / SHA256SUMS）
  bio-occt-sidecar-<version>-<target>.tar.gz      + 同名 .sha256
  bio-occt-sidecar-<version>-<target>.zip         + 同名 .sha256
  SHA256SUMS                                      两个归档的校验和

示例：
  # 有网 + 有编译环境：从干净 /tmp 全量复现
  node native/occt-sidecar/scripts/package-sidecar.mjs --version 0.1.0

  # 已按 README 构建过 OCCT/sidecar：只重新打包
  node native/occt-sidecar/scripts/package-sidecar.mjs --skip-occt-build --skip-sidecar-build

  # 归档时间戳固定，便于比较两次打包
  SOURCE_DATE_EPOCH=1764547200 node native/occt-sidecar/scripts/package-sidecar.mjs --epoch 1764547200
`

function fail(message) {
  const error = new Error(message)
  error.packageFailure = true
  throw error
}

function log(message) {
  process.stdout.write(`[package] ${message}\n`)
}

function readText(path) {
  return readFileSync(path, 'utf8')
}

function parseArgs(argv) {
  const options = {
    version: undefined,
    occtVersion: undefined,
    target: 'linux-x64',
    workDir: '/tmp/occt',
    occtDir: undefined,
    occtSource: undefined,
    occtSourceUrl: undefined,
    occtSourceSha256: undefined,
    buildDir: '/tmp/bio-occt-sidecar-build',
    installDir: '/tmp/bio-occt-sidecar',
    bin: undefined,
    out: join(REPO_ROOT, 'dist', 'native'),
    jobs: undefined,
    epoch: undefined,
    bundleLibs: true,
    smokeTest: true,
    skipOcctBuild: false,
    skipSidecarBuild: false,
    rebuild: false,
    help: false,
  }
  const valueFlags = new Set([
    '--version',
    '--occt-version',
    '--target',
    '--work-dir',
    '--occt-dir',
    '--occt-source',
    '--occt-source-url',
    '--occt-source-sha256',
    '--build-dir',
    '--install-dir',
    '--bin',
    '--out',
    '--jobs',
    '--epoch',
  ])
  const booleanFlags = new Set([
    '--no-libs',
    '--no-smoke-test',
    '--skip-occt-build',
    '--skip-sidecar-build',
    '--rebuild',
  ])
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '-h' || arg === '--help') {
      options.help = true
      continue
    }
    if (valueFlags.has(arg)) {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) {
        fail(`参数 ${arg} 需要一个值。\n\n${USAGE}`)
      }
      index += 1
      switch (arg) {
        case '--version': options.version = value; break
        case '--occt-version': options.occtVersion = value; break
        case '--target': options.target = value; break
        case '--work-dir': options.workDir = value; break
        case '--occt-dir': options.occtDir = value; break
        case '--occt-source': options.occtSource = value; break
        case '--occt-source-url': options.occtSourceUrl = value; break
        case '--occt-source-sha256': options.occtSourceSha256 = value; break
        case '--build-dir': options.buildDir = value; break
        case '--install-dir': options.installDir = value; break
        case '--bin': options.bin = value; break
        case '--out': options.out = value; break
        case '--jobs': options.jobs = value; break
        case '--epoch': options.epoch = value; break
        default: fail(`未处理的参数：${arg}`)
      }
      continue
    }
    if (booleanFlags.has(arg)) {
      switch (arg) {
        case '--no-libs': options.bundleLibs = false; break
        case '--no-smoke-test': options.smokeTest = false; break
        case '--skip-occt-build': options.skipOcctBuild = true; break
        case '--skip-sidecar-build': options.skipSidecarBuild = true; break
        case '--rebuild': options.rebuild = true; break
        default: fail(`未处理的开关：${arg}`)
      }
      continue
    }
    fail(`未知参数：${arg}\n\n${USAGE}`)
  }
  return options
}

function resolveVersionArgument(options) {
  if (options.version === undefined) {
    const rootPackage = JSON.parse(readText(join(REPO_ROOT, 'package.json')))
    if (typeof rootPackage.version !== 'string' || rootPackage.version.trim() === '') {
      fail('根 package.json 没有 version；请用 --version 显式指定。')
    }
    options.version = rootPackage.version.trim()
  }
  if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(options.version)) {
    fail(
      `--version=${JSON.stringify(options.version)} 不能安全用于文件名；` +
        '请用 ASCII 字母/数字/._-。',
    )
  }
  if (!NATIVE_PACKAGE_TARGETS.includes(options.target)) {
    fail(
      `--target=${JSON.stringify(options.target)} 不在本版支持清单 ` +
        `（${NATIVE_PACKAGE_TARGETS.join(' / ')}）里。跨平台产物未实现。`,
    )
  }
  const jobs = options.jobs === undefined ? 0 : Number(options.jobs)
  if (options.jobs !== undefined && (!Number.isInteger(jobs) || jobs <= 0)) {
    fail(`--jobs=${JSON.stringify(options.jobs)} 必须是正整数。`)
  }
  options.jobs = jobs > 0 ? jobs : Math.max(1, (osCpuCount() ?? 4))
  return options
}

function osCpuCount() {
  try {
    return Number(readFileSync('/proc/cpuinfo', 'utf8').match(/^processor\s*:/gm)?.length ?? 0) || undefined
  } catch {
    return undefined
  }
}

function run(command, args, label) {
  log(`$ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.error !== undefined) {
    fail(`${label} 启动失败：${result.error.message}`)
  }
  if (result.status !== 0) {
    fail(`${label} 失败（退出码 ${String(result.status)}）。`)
  }
}

function detectOcctVersion(occtDir) {
  const header = join(occtDir, 'include', 'opencascade', 'Standard_Version.hxx')
  if (!existsSync(header)) return undefined
  const match = /OCC_VERSION_COMPLETE\s+"([^"]+)"/.exec(readText(header))
  return match?.[1]
}

function buildOcctIfNeeded(options) {
  const config = join(options.occtDir, 'lib', 'cmake', 'opencascade', 'OpenCASCADEConfig.cmake')
  if (existsSync(config) && !options.rebuild) {
    log(`复用已安装 OCCT：${options.occtDir}`)
    return
  }
  if (options.skipOcctBuild) {
    fail(
      `--skip-occt-build 但 ${config} 不存在。` +
        '先运行 scripts/build-occt-minimal.sh，或用 --occt-dir 指向已安装 OCCT。',
    )
  }
  const script = join(SCRIPT_DIR, 'build-occt-minimal.sh')
  run(
    'bash',
    [script, '--work', options.workDir, '--prefix', options.occtDir, '--jobs', String(options.jobs)],
    'OCCT 最小构建',
  )
  if (!existsSync(config)) fail(`OCCT 构建完成但找不到 ${config}。`)
}

function buildSidecarIfNeeded(options) {
  if (options.bin !== undefined) {
    if (!existsSync(options.bin)) fail(`--bin=${options.bin} 不存在。`)
    log(`复用显式指定的 sidecar：${options.bin}`)
    return
  }
  const installed = join(options.installDir, 'bin', NATIVE_SIDECAR_EXECUTABLE)
  if (existsSync(installed) && !options.rebuild) {
    log(`复用已安装 sidecar：${installed}`)
    options.bin = installed
    return
  }
  if (options.skipSidecarBuild) {
    fail(
      `--skip-sidecar-build 但 ${installed} 不存在。` +
        '先运行 scripts/build-sidecar.sh，或用 --bin 指定可执行文件。',
    )
  }
  const script = join(SCRIPT_DIR, 'build-sidecar.sh')
  run(
    'bash',
    [
      script,
      '--occt-dir', options.occtDir,
      '--build-dir', options.buildDir,
      '--prefix', options.installDir,
      '--jobs', String(options.jobs),
    ],
    'sidecar 构建',
  )
  if (!existsSync(installed)) fail(`sidecar 构建完成但找不到 ${installed}。`)
  options.bin = installed
}

/* ─────────────────────────── 暂存发布包 ─────────────────────────── */

function copyIfExists(source, destination, required) {
  if (!existsSync(source)) {
    if (required) fail(`缺少必需文件：${source}`)
    return false
  }
  mkdirSync(dirname(destination), { recursive: true })
  copyFileSync(source, destination)
  return true
}

function stagePackage(options) {
  const packageName = `bio-occt-sidecar-${options.version}-${options.target}`
  const stageRoot = join(options.out, packageName)
  rmSync(stageRoot, { recursive: true, force: true })
  mkdirSync(join(stageRoot, 'bin'), { recursive: true })

  const stagedBinary = join(stageRoot, 'bin', NATIVE_SIDECAR_EXECUTABLE)
  copyFileSync(options.bin, stagedBinary)
  chmodSync(stagedBinary, 0o755)

  if (options.bundleLibs) {
    const libDir = join(options.occtDir, 'lib')
    if (!existsSync(libDir)) fail(`--no-libs 未给出但找不到 OCCT 库目录：${libDir}`)
    const stagedLib = join(stageRoot, 'lib')
    mkdirSync(stagedLib, { recursive: true })
    let copied = 0
    for (const entry of readdirSync(libDir, { withFileTypes: true })) {
      if (entry.isDirectory()) continue
      if (!/^lib.*\.so(\..*)?$/.test(entry.name)) continue
      const source = join(libDir, entry.name)
      const destination = join(stagedLib, entry.name)
      const stat = lstatSync(source)
      if (stat.isSymbolicLink()) {
        const linkTarget = readlinkSync(source)
        if (linkTarget.startsWith('/')) {
          // 绝对符号链接一到别的机器就断：退化成真实文件（内容一致）。
          copyFileSync(source, destination)
        } else {
          symlinkSync(linkTarget, destination)
        }
      } else {
        copyFileSync(source, destination)
      }
      copied += 1
    }
    log(`随包 OCCT 共享库：${copied} 个文件 → lib/`)
  } else {
    log('不随包 OCCT 共享库（--no-libs）：目标机需自备同版本 OCCT。')
  }

  // 本仓库许可（发布包要能独立回答"这包是什么许可"）。
  for (const name of ['LICENSE', 'LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE', 'THIRD_PARTY_LICENSES.md']) {
    copyIfExists(join(REPO_ROOT, name), join(stageRoot, name), true)
  }

  // 第三方许可全文（LGPL / MIT 的随附义务）。
  const licensesDir = join(stageRoot, 'licenses')
  mkdirSync(licensesDir, { recursive: true })
  const occtLicenses = [
    ['LICENSE_LGPL_21.txt', 'OCCT-LGPL-2.1.txt'],
    ['OCCT_LGPL_EXCEPTION.txt', 'OCCT-LGPL-EXCEPTION.txt'],
  ]
  for (const [sourceName, destinationName] of occtLicenses) {
    const source = join(options.occtSource, sourceName)
    if (!existsSync(source)) {
      fail(
        `缺少 OCCT 许可全文：${source}。` +
          '发布包必须随附 LGPL-2.1 与 OCCT 例外条款；' +
          '用 --occt-source 指向 OCCT 源码目录（build-occt-minimal.sh 会下载到 <work-dir>/OCCT-<ver>）。',
      )
    }
    copyFileSync(source, join(licensesDir, destinationName))
  }
  copyIfExists(
    join(SIDECAR_SOURCE_DIR, 'third_party', 'nlohmann', 'LICENSE.MIT'),
    join(licensesDir, 'nlohmann-json-MIT.txt'),
    true,
  )

  const sourceOffer = [
    'bio-occt-sidecar 发布包 — OCCT 源码获取方式（LGPL-2.1 §6 / OCCT 例外条款）',
    '',
    `OCCT 版本：${options.occtVersion}`,
    `OCCT 源码 tag：V${options.occtVersion.replaceAll('.', '_')}`,
    `OCCT 源码下载：${options.occtSourceUrl}`,
    options.occtSourceSha256 === undefined ? '' : `源码归档 sha256：${options.occtSourceSha256}`,
    '',
    '本发布包**未修改** OCCT 源码，仅动态链接其共享库（lib/ 下的文件可整体替换）。',
    '完整构建配方（可复现）：',
    '  native/occt-sidecar/scripts/build-occt-minimal.sh',
    '  native/occt-sidecar/scripts/build-sidecar.sh',
    '  native/occt-sidecar/scripts/package-sidecar.mjs',
    '上游仓库：https://github.com/Open-Cascade-SAS/OCCT',
    '许可全文：licenses/OCCT-LGPL-2.1.txt、licenses/OCCT-LGPL-EXCEPTION.txt',
    '',
    '若你替换 lib/ 下的 OCCT 共享库（LGPL 要求允许替换），请保证 ABI 与 OCCT ' +
      `${options.occtVersion} 一致；sidecar 二进制通过 RPATH $ORIGIN/../lib 查找它们。`,
    '',
    '本发布包还包含 nlohmann/json（MIT，见 licenses/nlohmann-json-MIT.txt），' +
      '以及本仓库的 MIT OR Apache-2.0 许可文件与第三方清单。',
    '',
  ].join('\n')
  writeFileSync(join(stageRoot, 'SOURCE-OFFER.txt'), sourceOffer)

  const readme = [
    `# bio-occt-sidecar ${options.version}（${options.target}）`,
    '',
    '原生 OCCT sidecar 发布包：长驻子进程，只走 stdio NDJSON。',
    `- OCCT ${options.occtVersion}；线协议版本 ${NATIVE_SIDECAR_PROTOCOL_VERSION}`,
    '- 许可：本仓库 MIT OR Apache-2.0；OCCT LGPL-2.1 + 例外条款（见 licenses/）',
    '',
    '## 使用',
    '',
    '```bash',
    `BIO_OCCT_NATIVE_BIN="$(pwd)/bin/${NATIVE_SIDECAR_EXECUTABLE}" node your-app.mjs`,
    '```',
    '',
    '解压后可直接运行：',
    '',
    '```bash',
    `printf '%s\\n' '{"id":1,"method":"handshake","params":{}}' \\`,
    `  | ./bin/${NATIVE_SIDECAR_EXECUTABLE}`,
    '```',
    '',
    '## 校验',
    '',
    '```bash',
    'sha256sum -c SHA256SUMS',
    '```',
    '',
    '`MANIFEST.json` 记录版本、OCCT 版本、线协议版本与逐文件 sha256；',
    '`SHA256SUMS` 覆盖除自身外的所有文件（包括 MANIFEST.json）。',
    '',
    '## 许可与可替换性（LGPL）',
    '',
    '- sidecar **动态链接** OCCT 共享库，未修改 OCCT 源码；',
    '- `lib/` 下的共享库可整体替换为部署方自己的 OCCT 构建（ABI 需一致）；',
    '- 许可全文：`licenses/OCCT-LGPL-2.1.txt`、`licenses/OCCT-LGPL-EXCEPTION.txt`；',
    '- 源码获取方式与构建配方：`SOURCE-OFFER.txt`、`THIRD_PARTY_LICENSES.md` §4.4。',
    '',
  ].join('\n')
  writeFileSync(join(stageRoot, 'README.md'), readme)

  return { stageRoot, packageName }
}

/* ─────────────────────────── 文件表 / 清单 ─────────────────────────── */

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * 列出暂存目录里的所有文件（跟随符号链接，与 `sha256sum` 语义一致）。
 *
 * 返回按包内 POSIX 路径排序的 `{path, bytes, sha256, mode}`。符号链接按它
 * 指向的内容计入：`SHA256SUMS` 用 `sha256sum -c` 校验时同样跟随，口径一致。
 */
function listStagedFiles(root) {
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(absolute)
        continue
      }
      const path = relative(root, absolute).split(sep).join('/')
      const stat = statSync(absolute) // 跟随符号链接
      files.push({
        path,
        bytes: stat.size,
        sha256: sha256File(absolute),
        mode: stat.mode & 0o777,
      })
    }
  }
  walk(root)
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return files
}

function writeManifest(stageRoot, options, files) {
  const manifest = buildNativePackageManifest({
    name: 'bio-occt-sidecar',
    version: options.version,
    target: options.target,
    protocolVersion: NATIVE_SIDECAR_PROTOCOL_VERSION,
    occtVersion: options.occtVersion,
    createdAt: new Date(options.epoch * 1000).toISOString(),
    build: {
      ...(options.compiler === undefined ? {} : { compiler: options.compiler }),
      ...(options.cmakeVersion === undefined ? {} : { cmake: options.cmakeVersion }),
      occtSourceUrl: options.occtSourceUrl,
      ...(options.occtSourceSha256 === undefined
        ? {}
        : { occtSourceSha256: options.occtSourceSha256 }),
      occtBuild: OCCT_BUILD_SUMMARY,
    },
    files: files.map((file) => ({
      path: file.path,
      bytes: file.bytes,
      sha256: file.sha256,
    })),
  })
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
  writeFileSync(join(stageRoot, NATIVE_PACKAGE_MANIFEST_FILE), manifestText)
  return manifest
}

function writeChecksums(stageRoot, files) {
  const manifestPath = join(stageRoot, NATIVE_PACKAGE_MANIFEST_FILE)
  const checksumEntries = [
    ...files.map((file) => ({ path: file.path, sha256: file.sha256 })),
    { path: NATIVE_PACKAGE_MANIFEST_FILE, sha256: sha256File(manifestPath) },
  ]
  writeFileSync(
    join(stageRoot, NATIVE_PACKAGE_CHECKSUMS_FILE),
    formatSha256Sums(checksumEntries),
  )
}

/**
 * 自校验：重新读盘 → 解析清单 → 逐文件比对 → 校验 SHA256SUMS 覆盖。
 *
 * 不信任内存里刚算过的表：打包脚本的职责是"产出的目录真的自洽"，所以重新
 * 走一遍磁盘，抓住"写清单时漏了文件""校验和文件覆盖不全"这类错误。
 */
function verifyStaged(stageRoot) {
  const manifestText = readText(join(stageRoot, NATIVE_PACKAGE_MANIFEST_FILE))
  const manifest = parseNativePackageManifest(manifestText)
  const onDisk = listStagedFiles(stageRoot).filter(
    (file) => file.path !== NATIVE_PACKAGE_MANIFEST_FILE && file.path !== NATIVE_PACKAGE_CHECKSUMS_FILE,
  )
  const actual = Object.fromEntries(
    onDisk.map((file) => [file.path, { bytes: file.bytes, sha256: file.sha256 }]),
  )
  const fileCheck = verifyNativePackageFiles(manifest, actual)
  if (!fileCheck.ok) {
    fail(
      '暂存目录自校验失败：\n' +
        fileCheck.problems.map((problem) => `  - ${problem.message}`).join('\n'),
    )
  }
  const checksums = parseSha256Sums(readText(join(stageRoot, NATIVE_PACKAGE_CHECKSUMS_FILE)))
  const checksumCheck = verifyNativePackageChecksums(manifest, checksums)
  if (!checksumCheck.ok) {
    fail(
      'SHA256SUMS 自校验失败：\n' +
        checksumCheck.problems.map((problem) => `  - ${problem.message}`).join('\n'),
    )
  }
  return manifest
}

/* ─────────────────────────── 归档 ─────────────────────────── */

function tarArchive(outDir, packageName, epoch) {
  const archiveName = `${packageName}.tar.gz`
  const archivePath = join(outDir, archiveName)
  rmSync(archivePath, { force: true })
  const support = spawnSync('tar', ['--help'], { encoding: 'utf8' })
  const help = `${support.stdout ?? ''}${support.stderr ?? ''}`
  const deterministic = help.includes('--sort') && help.includes('--mtime')
  const args = deterministic
    ? [
        '-C', outDir,
        '--sort=name',
        `--mtime=@${epoch}`,
        '--owner=0', '--group=0', '--numeric-owner',
        '-I', 'gzip -n',
        '-cf', archivePath,
        packageName,
      ]
    : ['-C', outDir, '-czf', archivePath, packageName]
  if (!deterministic) {
    log('提示：本机 tar 不支持确定性选项（--sort/--mtime），归档时间戳不可复现。')
  }
  run('tar', args, 'tar.gz 归档')
  return archivePath
}

/* ─────────────────────────── ZIP（无外部依赖） ─────────────────────────── */

let crcTable
function crc32(buffer) {
  if (crcTable === undefined) {
    crcTable = new Int32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c
    }
  }
  let crc = -1
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}

function dosDateTime(epochSeconds) {
  // ZIP 的 DOS 时间从 1980 起；早于它的时间戳夹到 1980-01-01。
  const date = new Date(Math.max(epochSeconds, 315_532_800) * 1000)
  const year = Math.max(1980, date.getUTCFullYear())
  return {
    time:
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      (Math.floor(date.getUTCSeconds() / 2) & 0x1f),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  }
}

/**
 * 写一个 store/deflate 的 ZIP（不依赖 `zip` 命令）。
 *
 * 为什么自己写：zip 归档必须可复现（固定 DOS 时间戳、固定排序、固定压缩
 * 级别），系统 `zip` 的版本/时间戳行为不可控，而且本机没装。实现只覆盖
 * 必需能力：UTF-8 文件名、deflate、Unix 权限位（保留可执行位）。
 */
function zipArchive(outDir, packageName, epoch) {
  const archivePath = join(outDir, `${packageName}.zip`)
  rmSync(archivePath, { force: true })
  const root = join(outDir, packageName)
  const files = listStagedFiles(root)
  const { time: dosTime, date: dosDate } = dosDateTime(epoch)
  const locals = []
  const central = []
  let offset = 0
  for (const file of files) {
    const data = readFileSync(join(root, file.path))
    const deflated = deflateRawSync(data, { level: 9 })
    const method = deflated.length < data.length ? 8 : 0
    const payload = method === 8 ? deflated : data
    const name = Buffer.from(`${packageName}/${file.path}`, 'utf8')
    const crc = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 文件名
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, payload)

    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE((3 << 8) | 30, 4) // made by: Unix, 3.0
    record.writeUInt16LE(20, 6)
    record.writeUInt16LE(0x0800, 8)
    record.writeUInt16LE(method, 10)
    record.writeUInt16LE(dosTime, 12)
    record.writeUInt16LE(dosDate, 14)
    record.writeUInt32LE(crc, 16)
    record.writeUInt32LE(payload.length, 20)
    record.writeUInt32LE(data.length, 24)
    record.writeUInt16LE(name.length, 28)
    record.writeUInt16LE(0, 30) // extra
    record.writeUInt16LE(0, 32) // comment
    record.writeUInt16LE(0, 34) // disk start
    record.writeUInt16LE(0, 36) // internal attrs
    record.writeUInt32LE(((0o100000 | file.mode) << 16) >>> 0, 38)
    record.writeUInt32LE(offset, 42)
    central.push(record, name)

    offset += local.length + name.length + payload.length
  }
  const centralBuffer = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBuffer.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  writeFileSync(archivePath, Buffer.concat([...locals, centralBuffer, end]))
  return archivePath
}

function writeArchiveChecksum(archivePath) {
  const hash = sha256Hex(readFileSync(archivePath))
  const checksumPath = `${archivePath}.sha256`
  writeFileSync(checksumPath, `${hash}  ${basename(archivePath)}\n`)
  return { archivePath, checksumPath, hash, bytes: statSync(archivePath).size }
}

/* ─────────────────────────── 冒烟测试 ─────────────────────────── */

/**
 * 在**暂存目录**里真的 spawn 一次 handshake：验证 rpath 能在
 * `bin/../lib` 找到库、二进制可执行、清单版本与实际构建一致。
 *
 * 清掉 `LD_LIBRARY_PATH` / `LD_PRELOAD`：否则"本机能跑"可能只是借了系统
 * 或构建目录的库，发布包换台机器就崩。
 */
function smokeTest(stageRoot, manifest) {
  const binary = join(stageRoot, 'bin', NATIVE_SIDECAR_EXECUTABLE)
  const env = { ...process.env }
  delete env['LD_LIBRARY_PATH']
  delete env['LD_PRELOAD']
  const result = spawnSync(binary, [], {
    cwd: stageRoot,
    env,
    input: '{"id":1,"method":"handshake","params":{}}\n',
    encoding: 'utf8',
    timeout: 15_000,
  })
  if (result.error !== undefined) {
    fail(`冒烟测试无法启动暂存目录里的 sidecar：${result.error.message}`)
  }
  if (result.status !== 0) {
    fail(
      `冒烟测试失败（退出码 ${String(result.status)}）：\n${result.stderr ?? ''}\n` +
        '常见原因：lib/ 里缺 OCCT 共享库（检查 RPATH/依赖），或二进制与构建机架构不一致。',
    )
  }
  const line = (result.stdout ?? '').split('\n').find((candidate) => candidate.trim() !== '')
  if (line === undefined) fail('冒烟测试没有输出握手的 NDJSON 行。')
  let response
  try {
    response = JSON.parse(line)
  } catch (error) {
    fail(`冒烟测试输出不是 JSON：${String(error)}；原始行：${line}`)
  }
  if (response?.ok !== true || typeof response.result !== 'object' || response.result === null) {
    fail(`冒烟测试握手失败：${line}`)
  }
  const handshake = response.result
  if (handshake.protocolVersion !== NATIVE_SIDECAR_PROTOCOL_VERSION) {
    fail(
      `冒烟测试协议版本 ${String(handshake.protocolVersion)} 与打包脚本 ` +
        `${NATIVE_SIDECAR_PROTOCOL_VERSION} 不一致。`,
    )
  }
  if (handshake.occtVersion !== manifest.occtVersion) {
    fail(
      `冒烟测试握手 OCCT 版本 ${String(handshake.occtVersion)} 与清单 ` +
        `${manifest.occtVersion} 不一致。`,
    )
  }
  log(
    `冒烟握手通过：protocol=${handshake.protocolVersion} ` +
      `occt=${handshake.occtVersion} pid=${String(handshake.pid)}`,
  )
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

function captureVersion(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.status !== 0) return undefined
  const line = (result.stdout ?? '').split('\n').find((candidate) => candidate.trim() !== '')
  return line?.trim()
}

function main() {
  const options = resolveVersionArgument(parseArgs(process.argv.slice(2)))
  if (options.help) {
    process.stdout.write(USAGE)
    return
  }
  options.workDir = resolve(options.workDir)
  options.occtDir = resolve(options.occtDir ?? join(options.workDir, 'install'))
  options.out = resolve(options.out)
  options.buildDir = resolve(options.buildDir)
  options.installDir = resolve(options.installDir)
  const epochSource = options.epoch ?? process.env['SOURCE_DATE_EPOCH'] ?? undefined
  options.epoch = epochSource === undefined ? Math.floor(Date.now() / 1000) : Number(epochSource)
  if (!Number.isFinite(options.epoch) || options.epoch < 0) {
    fail(`--epoch/SOURCE_DATE_EPOCH=${JSON.stringify(String(epochSource))} 必须是非负整数秒。`)
  }
  options.epoch = Math.floor(options.epoch)
  options.compiler = captureVersion('cc', ['--version'])
  options.cmakeVersion = captureVersion('cmake', ['--version'])

  log(`版本 ${options.version} / target ${options.target} / 输出 ${options.out}`)
  buildOcctIfNeeded(options)

  if (options.occtVersion === undefined) {
    const detected = detectOcctVersion(options.occtDir)
    if (detected === undefined) {
      fail(
        `无法从 ${options.occtDir}/include/opencascade/Standard_Version.hxx 读取 OCCT 版本；` +
          '请用 --occt-version 显式指定。',
      )
    }
    options.occtVersion = detected
  }
  log(`OCCT ${options.occtVersion}`)

  options.occtSource = resolve(
    options.occtSource ??
      join(options.workDir, `OCCT-${options.occtVersion.replaceAll('.', '_')}`),
  )
  options.occtSourceUrl =
    options.occtSourceUrl ?? DEFAULT_OCCT_SOURCE_URL(options.occtVersion)
  if (options.occtSourceSha256 === undefined && options.occtVersion === DEFAULT_OCCT_VERSION) {
    options.occtSourceSha256 = DEFAULT_OCCT_SHA256
  }
  if (options.occtSourceSha256 !== undefined && !/^[0-9a-f]{64}$/.test(options.occtSourceSha256)) {
    fail('--occt-source-sha256 必须是 64 位小写十六进制。')
  }

  buildSidecarIfNeeded(options)
  mkdirSync(options.out, { recursive: true })

  log('暂存发布包…')
  const { stageRoot, packageName } = stagePackage(options)
  const firstPass = listStagedFiles(stageRoot).filter(
    (file) => file.path !== NATIVE_PACKAGE_MANIFEST_FILE && file.path !== NATIVE_PACKAGE_CHECKSUMS_FILE,
  )
  const manifest = writeManifest(stageRoot, options, firstPass)
  writeChecksums(
    stageRoot,
    listStagedFiles(stageRoot).filter(
      (file) =>
        file.path !== NATIVE_PACKAGE_MANIFEST_FILE &&
        file.path !== NATIVE_PACKAGE_CHECKSUMS_FILE,
    ),
  )
  verifyStaged(stageRoot)
  const unpackedBytes =
    nativePackageTotalBytes(manifest) +
    statSync(join(stageRoot, NATIVE_PACKAGE_MANIFEST_FILE)).size +
    statSync(join(stageRoot, NATIVE_PACKAGE_CHECKSUMS_FILE)).size
  log(`文件 ${manifest.files.length} 个；解包 ${formatByteSize(unpackedBytes)}`)

  if (options.smokeTest && options.bundleLibs) {
    smokeTest(stageRoot, manifest)
  } else if (options.smokeTest) {
    log(
      '跳过冒烟握手（--no-libs）：本机可能通过构建期 RPATH 找到 OCCT 库，' +
        '不能证明发布包在目标机上自包含。',
    )
  }

  const tarPath = tarArchive(options.out, packageName, options.epoch)
  const zipPath = zipArchive(options.out, packageName, options.epoch)
  const tarInfo = writeArchiveChecksum(tarPath)
  const zipInfo = writeArchiveChecksum(zipPath)

  const archiveCheck = checkNativePackageSize({
    archiveBytes: Math.max(tarInfo.bytes, zipInfo.bytes),
    unpackedBytes,
  })
  if (!archiveCheck.ok) {
    fail(
      '体积超出发布预算：\n' +
        archiveCheck.problems.map((problem) => `  - ${problem.message}`).join('\n'),
    )
  }

  writeFileSync(
    join(options.out, 'SHA256SUMS'),
    `${tarInfo.hash}  ${basename(tarInfo.archivePath)}\n` +
      `${zipInfo.hash}  ${basename(zipInfo.archivePath)}\n`,
  )

  log('完成：')
  log(`  ${stageRoot}`)
  log(`  ${tarInfo.archivePath}  ${formatByteSize(tarInfo.bytes)}  sha256=${tarInfo.hash}`)
  log(`  ${zipInfo.archivePath}  ${formatByteSize(zipInfo.bytes)}  sha256=${zipInfo.hash}`)
  log(`  ${join(options.out, 'SHA256SUMS')}`)
  log('校验：cd 解包目录 && sha256sum -c SHA256SUMS')
  log(`发布：把两个归档与 .sha256 附到 release；npm 包**不含二进制**（docs/native-occt-packaging.md）。`)
}

try {
  main()
} catch (error) {
  process.stderr.write(`\n[package] 失败：${error instanceof Error ? error.message : String(error)}\n`)
  if (error instanceof Error && error.packageFailure !== true && error.stack !== undefined) {
    process.stderr.write(`${error.stack}\n`)
  }
  process.exitCode = 1
}
