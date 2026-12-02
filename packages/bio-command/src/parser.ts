/**
 * 命令行**基础解析**：tokenizer + 选项分类 + 领域扩展挂载点。
 *
 * 这一层刻意不知道“坐标”“子对象”“选项族”长什么样：
 *
 *  - 空白分隔、单双引号、保留原始片段；
 *  - 第一个 token 是命令名/别名，其余按位置参数与 `--option value` 分类；
 *  - 未闭合引号返回 `ok:false`（带位置与修法），绝不把残句交给执行器；
 *  - 领域语义通过 {@link CommandParserExtension} 写进 `extensions`，核心不读。
 *
 * 为什么坐标解析不放在这里：2D 的 `x,y`/`@dx,dy` 依赖“上一个点”，3D 的
 * `cplane top` 依赖命令族；把它们塞进核心会让库认识领域状态。核心只提供
 * “token 已经切好、扩展可以安全挂载”的位置，解析失败也不会拖垮整行。
 */

import type {
  CommandArgument,
  CommandParseContext,
  CommandParseError,
  CommandParserExtension,
  CommandToken,
  ParseResult,
} from './providers.ts'

/** tokenizer 的结果：出错时 `tokens` 是错误位置之前已切出的部分。 */
export interface TokenizeCommandLineResult {
  readonly tokens: readonly CommandToken[]
  readonly error: CommandParseError | null
}

/** {@link parseCommandLine} 的选项。 */
export interface ParseCommandLineOptions {
  /** 领域扩展；按声明顺序执行，结果按 `id` 合并。 */
  readonly extensions?: readonly CommandParserExtension[]
}

/** 空白判定与 `String.trim` 对齐（含全角空格/制表/换行）。 */
function isWhitespace(character: string): boolean {
  return /\s/u.test(character)
}

function quoteName(quote: string): string {
  return quote === '"' ? '双引号' : '单引号'
}

/**
 * 把一行文本切成 token。
 *
 * 引号内空白保留；`"a"b` 与 shell 一样拼成一个 token（value `ab`）。
 * 反斜杠不是转义符：命令行里出现 Windows 路径或 JSON 片段时按字面保留，
 * 避免“看起来像转义”的隐式规则。引号本身不进入 value，但 `raw` 保留。
 */
export function tokenizeCommandLine(input: string): TokenizeCommandLineResult {
  const text = typeof input === 'string' ? input : ''
  const tokens: CommandToken[] = []
  let index = 0

  while (index < text.length) {
    while (index < text.length && isWhitespace(text[index] ?? '')) index += 1
    if (index >= text.length) break

    const start = index
    let value = ''
    let quoted = false
    let unterminatedQuote: string | null = null
    let quoteStart = start

    while (index < text.length) {
      const character = text[index] ?? ''
      if (isWhitespace(character)) break

      if (character === '"' || character === "'") {
        quoteStart = index
        quoted = true
        const quote = character
        index += 1
        let closed = false
        while (index < text.length) {
          const inner = text[index] ?? ''
          if (inner === quote) {
            index += 1
            closed = true
            break
          }
          value += inner
          index += 1
        }
        if (!closed) {
          unterminatedQuote = quote
          break
        }
        continue
      }

      value += character
      index += 1
    }

    if (unterminatedQuote !== null) {
      const at = quoteStart
      return {
        tokens,
        error: {
          code: 'unterminated-quote',
          message:
            `第 ${at + 1} 个字符处的${quoteName(unterminatedQuote)}没有闭合；` +
            '请补上配对的引号，或把这一行整行重新输入。',
          at,
        },
      }
    }

    tokens.push({
      value,
      raw: text.slice(start, index),
      quoted,
      start,
      end: index,
    })
  }

  return { tokens, error: null }
}

/**
 * 单个 token 是否应被当作选项。
 *
 * 三个刻意的例外：
 *  - 引号包起来的 `"--layer"` 是字面参数，不是选项；
 *  - `--` 是分隔符，由调用方先处理；
 *  - `-1.5` 这类负数位置参数不是选项（单横线后必须是字母）。
 */
function isOptionToken(token: CommandToken): boolean {
  if (token.quoted) return false
  const value = token.value
  if (value.startsWith('--')) return value.length > 2
  if (!value.startsWith('-') || value.length < 2) return false
  const first = value[1] ?? ''
  return /[A-Za-z]/.test(first)
}

interface ParsedOptionToken {
  readonly name: string
  readonly value: string
  readonly hasInlineValue: boolean
}

/** 拆 `--name` / `--name=value` / `-x` / `-x=1`；空选项名视为位置参数。 */
function parseOptionToken(token: CommandToken): ParsedOptionToken | null {
  const raw = token.value
  const prefixLength = raw.startsWith('--') ? 2 : 1
  const body = raw.slice(prefixLength)
  if (body === '') return null
  const equals = body.indexOf('=')
  if (equals < 0) return { name: body, value: '', hasInlineValue: false }
  const name = body.slice(0, equals)
  if (name === '') return null
  return { name, value: body.slice(equals + 1), hasInlineValue: true }
}

interface ClassifiedArguments {
  readonly positionals: readonly CommandArgument[]
  readonly options: readonly CommandArgument[]
}

/**
 * 把命令 token 之后的参数分成位置参数与选项。
 *
 * 裸 `--name` 后跟一个“不像选项”的 token 时消费它作为值（`--layer roof`）；
 * 后跟另一个选项或 `--` 时值是空字符串（开关）。这条规则让 `--offset -1.5`
 * 仍然把负数当值，而不是把它误判成开关。
 */
function classifyArguments(
  text: string,
  tokens: readonly CommandToken[],
): ClassifiedArguments {
  const positionals: CommandArgument[] = []
  const options: CommandArgument[] = []
  let optionsEnabled = true
  let index = 1

  while (index < tokens.length) {
    const token = tokens[index]
    if (token === undefined) {
      index += 1
      continue
    }

    if (optionsEnabled && !token.quoted && token.value === '--') {
      optionsEnabled = false
      index += 1
      continue
    }

    if (optionsEnabled && isOptionToken(token)) {
      const parsed = parseOptionToken(token)
      if (parsed !== null) {
        let value = parsed.value
        let end = token.end
        if (!parsed.hasInlineValue) {
          const next = tokens[index + 1]
          const nextIsSeparator =
            next !== undefined && !next.quoted && next.value === '--'
          if (
            next !== undefined &&
            !nextIsSeparator &&
            !isOptionToken(next)
          ) {
            value = next.value
            end = next.end
            index += 1
          }
        }
        options.push({
          name: parsed.name,
          value,
          raw: text.slice(token.start, end),
        })
        index += 1
        continue
      }
    }

    positionals.push({ name: null, value: token.value, raw: token.raw })
    index += 1
  }

  return { positionals, options }
}

/**
 * 执行领域扩展。
 *
 * 扩展抛错、返回非对象、id 非法都**只跳过该扩展**：一个领域扩展的 bug
 * 不应该让用户连命令都敲不进去。重复 id 后声明者覆盖前者（调用方可自行
 * 去重，核心不因重复 id 抛错）。
 */
function runExtensions(
  extensions: readonly CommandParserExtension[],
  context: CommandParseContext,
): Readonly<Record<string, unknown>> {
  const result: Record<string, unknown> = {}
  for (const extension of extensions) {
    if (
      extension === null ||
      typeof extension !== 'object' ||
      typeof extension.id !== 'string' ||
      extension.id === '' ||
      typeof extension.parse !== 'function'
    ) {
      continue
    }
    try {
      const value = extension.parse(context)
      if (value !== null && typeof value === 'object') {
        result[extension.id] = value
      }
    } catch {
      // 领域扩展失败：保留已解析的 token，交给调用方按普通输入处理。
    }
  }
  return result
}

/**
 * 解析一行命令。
 *
 * 空输入返回 `ok:true` 且 `command:null`（“空 Enter 重复上一命令”是调用方
 * 的语义，不是解析错误）。未闭合引号返回 `ok:false`，调用方必须拒绝执行。
 */
export function parseCommandLine(
  input: string,
  options: ParseCommandLineOptions = {},
): ParseResult {
  const text = typeof input === 'string' ? input : ''
  const sourceExtensions = Array.isArray(options.extensions) ? options.extensions : []
  const tokenized = tokenizeCommandLine(text)

  if (tokenized.error !== null) {
    return {
      ok: false,
      raw: text,
      tokens: tokenized.tokens,
      command: null,
      positionals: [],
      options: [],
      error: tokenized.error,
      extensions: {},
    }
  }

  const first = tokenized.tokens[0]
  const command = first !== undefined && first.value !== '' ? first : null
  const classified = classifyArguments(text, tokenized.tokens)
  const context: CommandParseContext = {
    raw: text,
    tokens: tokenized.tokens,
    command,
    positionals: classified.positionals,
    options: classified.options,
  }

  return {
    ok: true,
    raw: text,
    tokens: tokenized.tokens,
    command,
    positionals: classified.positionals,
    options: classified.options,
    error: null,
    extensions:
      sourceExtensions.length === 0
        ? {}
        : runExtensions(sourceExtensions, context),
  }
}
