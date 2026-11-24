#!/usr/bin/env node
/**
 * i18n 覆盖率：目录里的中文字符串字面量，有多少已经收进 catalog。
 *
 * 这个脚本是**体检**，不是"必须 100%"的门禁：
 *  - `node scripts/i18n-coverage.mjs`       只报告（永远 exit 0，除非读不了文件）；
 *  - `node scripts/i18n-coverage.mjs --check` 已翻译/总数 < 阈值时 exit 1；
 *  - `--json` 输出 `{ total, translated, missing: [{ file, line, text }] }`。
 *
 * ## 扫描口径（为什么默认跳过测试）
 *
 *  - 默认目录：`packages/bio-ui/src` + 所有 `packages/bio-plugin-<名字>/client`；
 *  - 只看**字符串字面量**（`'…'` / `"…"` / `` `…` ``），**跳过注释**：
 *    注释不是给用户看的，统计进来只会让覆盖率虚高；
 *  - 默认跳过 `*.test.*` 与 `test/` 目录：测试里的中文是断言，不渲染界面。
 *    用 `--include-tests` 可以放开（例如想统计"还有多少测试文案没进 catalog"）；
 *  - 匹配方式是**字面量原文与 catalog 中文值完全相等**。带插值的模板串
 *    （`` `已导出 ${name}` ``）几乎不可能与固定词条相等，会落在"未收录"里——
 *    这是如实的：这类句子要么进 catalog 改成占位符，要么留在插件里。
 *
 * ## 已知限制（不猜，写明白）
 *
 *  - 不做完整 JS 词法分析：正则字面量里若含引号（如 /["']/）会被误认成
 *    字符串起点。仓库里没有这种写法；真出现时结果只会多一点误报，不会崩。
 *  - 不解析转义序列：`'已\u4fdd\u5b58'` 不会与 `'已保存'` 匹配。
 *  - 模板串里的 `${…}` 原样算进字面量文本（一个模板串算一条）。
 *
 * catalog 从两处读取：先 `tsc -b` 构建 `packages/bio-i18n/dist/index.js`
 * 拿平台词条，再逐个 import `packages/bio-plugin-<插件>/client/messages.js` 拿
 * 插件自己注册的词条。脚本不解析 TypeScript 源码——正则挖词条表会在第一次
 * 重构时静默失真。**不扫描 `.agent`/构建产物**，也不按包白名单缩小分母：
 * 所有插件的 client 都计入（那是真实工作量）。
 *
 * 为什么必须读插件 catalog：接线后中文从调用点搬进了插件自己的词条文件，
 * 只看平台 catalog 会把"已经收进插件 catalog 的文案"误判成未收录。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CATALOG_MODULE = join(ROOT, 'packages/bio-i18n/dist/index.js')
/** bio-ui 自己的诊断/占位词条（命名空间 `bio-ui`），随包构建产物下发。 */
const UI_CATALOG_MODULE = join(ROOT, 'packages/bio-ui/dist/messages.js')
/**
 * `--check` 的默认阈值。
 *
 * R2 的目标是"全仓 ≥ 15%"，所以默认门禁跟目标一致（不把阈值定得比目标高，
 * 也不为了好看降到 0）；`--threshold=` 仍可覆盖。
 */
const DEFAULT_THRESHOLD = 0.15
const PRINT_LIMIT = 50
const SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])
const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', 'test', '__tests__'])

const USAGE = `用法：node scripts/i18n-coverage.mjs [选项] [目录…]

选项：
  --json             输出 JSON：{ total, translated, missing: [{ file, line, text }] }
  --check            已翻译/总数 < 阈值时 exit 1（默认阈值 ${DEFAULT_THRESHOLD}）
  --threshold=<n>    配合 --check 的阈值（0–1）
  --include-tests    连 *.test.* 与 test/ 目录一起统计
  -h, --help         显示本帮助

默认扫描 packages/bio-ui/src 与 packages/bio-plugin-*/client。`

/** 命令行参数。 */
function parseArgs(argv) {
  const options = {
    json: false,
    check: false,
    includeTests: false,
    threshold: DEFAULT_THRESHOLD,
    targets: [],
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') options.json = true
    else if (arg === '--check') options.check = true
    else if (arg === '--include-tests') options.includeTests = true
    else if (arg === '--help' || arg === '-h') {
      console.log(USAGE)
      process.exit(0)
    } else if (arg.startsWith('--threshold=')) {
      const value = Number(arg.slice('--threshold='.length))
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        fail(`--threshold 必须是 0–1 之间的数，收到「${arg}」`)
      }
      options.threshold = value
    } else if (arg.startsWith('-')) {
      fail(`未知选项「${arg}」\n\n${USAGE}`)
    } else {
      options.targets.push(arg)
    }
  }
  return options
}

function fail(message) {
  console.error(`i18n-coverage：${message}`)
  process.exit(2)
}

/** 默认扫描目录：bio-ui 的 src 与所有插件 client（不递归进 test/）。 */
function defaultTargets() {
  const targets = ['packages/bio-ui/src']
  const packagesDir = join(ROOT, 'packages')
  const plugins = []
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('bio-plugin-')) continue
    const client = join(packagesDir, entry.name, 'client')
    try {
      if (statSync(client).isDirectory()) plugins.push(relative(ROOT, client))
    } catch {
      // 插件没有 client 目录：正常（纯服务端插件）。
    }
  }
  plugins.sort()
  return [...targets, ...plugins]
}

/** 递归收集要扫描的源文件（排序保证输出稳定）。 */
function collectFiles(target, includeTests, files) {
  let stats
  try {
    stats = statSync(target)
  } catch {
    return
  }
  if (stats.isDirectory()) {
    if (!includeTests && SKIP_DIRECTORIES.has(target.split('/').at(-1))) return
    const entries = readdirSync(target, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )
    for (const entry of entries) {
      if (entry.isDirectory()) {
        collectFiles(join(target, entry.name), includeTests, files)
      } else if (entry.isFile()) {
        collectFiles(join(target, entry.name), includeTests, files)
      }
    }
    return
  }
  if (!stats.isFile()) return

  const name = target.split('/').at(-1) ?? ''
  if (name.endsWith('.d.ts')) return
  if (!includeTests && (name.includes('.test.') || name.includes('.spec.'))) return
  const dot = name.lastIndexOf('.')
  if (dot < 0 || !SCAN_EXTENSIONS.has(name.slice(dot))) return
  files.push(target)
}

/** 是否含汉字（只要一个字面量里有一个汉字就算"中文文案"）。 */
const HAS_HAN = /\p{Script=Han}/u

/**
 * 从源码里抽出中文字符串字面量。
 *
 * 一个足够小的状态机：正常代码 / 行注释 / 块注释 / 三种引号。
 * 只做"跳过注释、取出字面量"这一件事，不建 AST。
 *
 * @returns {{ line: number, text: string }[]}
 */
function scanSource(source) {
  const found = []
  let line = 1
  let index = 0
  while (index < source.length) {
    const char = source[index]

    // 行注释：跳到行尾（不统计里面的中文）。
    if (char === '/' && source[index + 1] === '/') {
      index += 2
      while (index < source.length && source[index] !== '\n') index += 1
      continue
    }
    // 块注释：跳到 */（跨行时维护行号）。
    if (char === '/' && source[index + 1] === '*') {
      index += 2
      while (
        index < source.length &&
        !(source[index] === '*' && source[index + 1] === '/')
      ) {
        if (source[index] === '\n') line += 1
        index += 1
      }
      index += 2
      continue
    }

    // 字符串 / 模板串：记录内容与起始行，跳过转义。
    if (char === "'" || char === '"' || char === '`') {
      const quote = char
      const startLine = line
      let content = ''
      index += 1
      while (index < source.length) {
        const current = source[index]
        if (current === '\\') {
          // 保留转义序列原文（见文件头"不解析转义"）。
          content += current
          if (index + 1 < source.length) {
            if (source[index + 1] === '\n') line += 1
            content += source[index + 1]
            index += 2
            continue
          }
          index += 1
          continue
        }
        if (current === quote) {
          index += 1
          break
        }
        if (current === '\n') line += 1
        content += current
        index += 1
      }
      if (HAS_HAN.test(content)) found.push({ line: startLine, text: content })
      continue
    }

    if (char === '\n') line += 1
    index += 1
  }
  return found
}

/**
 * 读 **平台 + 各插件** catalog 的中文值。
 *
 * 插件词条文件的约定（与 `bio-plugin-struct/client/messages.js` 一致）：
 * 模块顶层 `registerCatalog(namespace, { 'zh-CN': {...} })`，并默认导出同一
 * 份表（`export default structMessages`）。脚本优先用默认导出取中文值——
 * 不依赖运行时的全局注册表（import 顺序会变）。
 */
async function loadChineseCatalog() {
  let module
  try {
    module = await import(pathToFileURL(CATALOG_MODULE).href)
  } catch (error) {
    fail(
      `无法加载 catalog（${CATALOG_MODULE}）。先构建：pnpm build\n原因：${String(error)}`,
    )
  }
  const platform = module?.PLATFORM_MESSAGES?.['zh-CN']
  if (platform === undefined || typeof platform !== 'object') {
    fail('catalog 里没有 PLATFORM_MESSAGES["zh-CN"]；bio-i18n 的导出结构变了？')
  }

  const values = new Set(Object.values(platform))
  let count = Object.keys(platform).length

  // bio-ui 自己的词条：这些文案在 bio-ui 的源码里，词条表也必须一起计入，
  // 否则"已接线"的界面文案会被统计成未收录。
  let uiCatalog
  try {
    uiCatalog = await import(pathToFileURL(UI_CATALOG_MODULE).href)
  } catch (error) {
    if (existsSync(UI_CATALOG_MODULE)) {
      fail(`无法加载 bio-ui catalog（${relative(ROOT, UI_CATALOG_MODULE)}）：${String(error)}`)
    }
    uiCatalog = undefined
  }
  const uiMessages = uiCatalog?.bioUiMessages?.['zh-CN']
  if (uiMessages !== undefined && typeof uiMessages === 'object') {
    for (const message of Object.values(uiMessages)) {
      if (typeof message === 'string') values.add(message)
    }
    count += Object.keys(uiMessages).length
  }
  const packagesDir = join(ROOT, 'packages')
  const pluginDirs = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('bio-plugin-'))
    .map((entry) => entry.name)
    .sort()

  for (const name of pluginDirs) {
    const catalogFile = join(packagesDir, name, 'client', 'messages.js')
    let pluginCatalog
    try {
      pluginCatalog = await import(pathToFileURL(catalogFile).href)
    } catch (error) {
      // 没有 messages.js 是正常情况（插件还没接线）；有文件却 import 失败
      // 要报出来，否则覆盖率会静默漏掉整包词条。
      if (existsSync(catalogFile)) {
        fail(`无法加载插件 catalog（${relative(ROOT, catalogFile)}）：${String(error)}`)
      }
      continue
    }
    const messages =
      pluginCatalog?.default?.['zh-CN'] ?? pluginCatalog?.messages?.['zh-CN']
    if (messages === undefined || typeof messages !== 'object') continue
    for (const message of Object.values(messages)) {
      if (typeof message === 'string') values.add(message)
    }
    count += Object.keys(messages).length
  }

  return { values, count }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const targets = options.targets.length > 0 ? options.targets : defaultTargets()

  const catalog = await loadChineseCatalog()

  const files = []
  for (const target of targets) collectFiles(target, options.includeTests, files)
  if (files.length === 0) {
    fail(`没有可扫描的源文件（目录：${targets.join(', ')}）`)
  }

  let total = 0
  let translated = 0
  const missing = []
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    const label = relative(ROOT, file)
    for (const literal of scanSource(source)) {
      total += 1
      if (catalog.values.has(literal.text)) {
        translated += 1
      } else {
        missing.push({ file: label, line: literal.line, text: literal.text })
      }
    }
  }

  const ratio = total === 0 ? 1 : translated / total

  if (options.json) {
    // JSON 模式 stdout 只允许 JSON；诊断信息一律走 stderr。
    console.log(JSON.stringify({ total, translated, missing }))
  } else {
    console.log(`i18n 覆盖率（catalog：${catalog.count} 条中文值）`)
    console.log(`扫描：${targets.join('、')}`)
    console.log(`文件 ${files.length} 个，中文字符串字面量 ${total} 条`)
    console.log(
      `已收录（字面量原文与 catalog 中文值完全一致）：${translated} 条（${(ratio * 100).toFixed(1)}%）`,
    )
    console.log(`未收录：${missing.length} 条`)

    if (missing.length > 0) {
      console.log(`\n按文件（最多显示 ${PRINT_LIMIT} 条）：`)
      let printed = 0
      let current = ''
      for (const item of missing) {
        if (printed >= PRINT_LIMIT) break
        if (item.file !== current) {
          current = item.file
          console.log(`  ${current}`)
        }
        // 模板串里可能塞着整段 CSS/HTML；列表里压成一行预览，JSON 保留原文。
        const preview = item.text.replace(/\s+/g, ' ').trim()
        console.log(`    ${item.line}: ${preview.length > 80 ? `${preview.slice(0, 80)}…` : preview}`)
        printed += 1
      }
      if (missing.length > printed) {
        console.log(`  …另有 ${missing.length - printed} 条未显示（总数 ${missing.length} 条）`)
      }
    }
  }

  if (options.check && ratio < options.threshold) {
    console.error(
      `i18n 覆盖率不足：${(ratio * 100).toFixed(1)}% < ${(options.threshold * 100).toFixed(1)}%` +
        `（已翻译 ${translated} / 总数 ${total}）。` +
        '把常用文案收进 packages/bio-i18n/src/messages.ts，或放宽 --threshold（不要默认放宽）。',
    )
    process.exitCode = 1
  }
}

await main()
