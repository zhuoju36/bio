#!/usr/bin/env node
/**
 * `check:no-v6` —— 禁止 **v6 编辑视图** 重新进入产品代码。
 *
 * ## 为什么要这个守卫
 *
 * P21 删除了 `StructModelStore.snapshot()` / `toV7PreservingJoints` / 老的
 * `/api/struct/nodes` 端点：v7 的 joint 是一等实体，构件只存 `joints` 引用。
 * 但客户端里仍可能出现"先按坐标找回来"的写法——它不会立刻崩，却会在
 * `splitJoint` 之后把两个同坐标、不同身份的结点合并、让支座 / 荷载 / 编组
 * 锚到错误的对象。这类缺陷很难在界面上发现，所以用脚本挡住。
 *
 * ## 检查什么
 *
 * 对**结构域的产品代码**（不含 `*.test.*` 与 `test/` 夹具）去掉注释后扫描：
 *
 *  - `snapshot(`：`StructModelStore.snapshot()` 的 v6 编辑视图（派生层 /
 *    编辑端点曾用它把整份 v7 投影回 v6）；
 *  - `toV7PreservingJoints` / `toV6View(`：P21 已删除的换算入口；
 *  - `member-end`：v6 支座 / 结点荷载锚点（`{kind:'member-end', member, end}`）；
 *  - `nodeRefs`：v6 编组的节点成员（按坐标）；v7 是 `jointIds`；
 *  - `isolatedNodes`：v6 的点画锚点数组；v7 里"没有构件引用的 joint"。
 *
 * ## 注释为什么先去掉
 *
 * 仓库里保留了大量"v6 当年怎么做"的决策注释（例如 `store.ts` 说明为什么
 * 删掉 snapshot）。它们不构成运行时风险；如果连注释一起扫，守卫只会逼着
 * 维护者删掉解释，反而降低可读性。字符串**不去掉**——`'member-end'` 作为
 * 分支判据同样是 v6 路径。
 *
 * ## 白名单纪律
 *
 * 下面的 `ALLOWED` 每一条都必须写**文件 + token + 原因**；能窄到"只放行
 * 某个调用"的（`allow` 正则）就不整文件放行。新增白名单等于承认一个已知的
 * v6 兼容边界，应当在迁移完成后删除对应条目。
 *
 * 反过来，**每一条白名单都必须有真实命中**（去注释后按 token 匹配）：条目对应
 * 的文件已经没有该 token 时脚本直接失败。否则白名单会静默腐烂——文件改了名、
 * 旧边界早已消失，条目却一直留着；等以后同类写法真的回潮，它又替新命中放行。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT = process.cwd()

/**
 * 扫描范围：结构域的产品代码。
 *
 * 只收"会决定模型/显示怎么写"的目录与 demo 结构模块；`examples` 里的
 * AI 会话、几何（geo-*）等与结构文档无关的 `snapshot()` 另有所指，不能
 * 让它们被这条守卫误伤。
 */
const SCOPE = [
  'packages/bio-plugin-struct/client',
  'packages/bio-plugin-struct/src',
  'packages/bio-plugin-struct-workbench/client',
  'packages/bio-plugin-struct-workbench/src',
  'packages/bio-plugin-struct-tools/src',
  'packages/bio-struct-analysis/src',
  'packages/bio-struct-model/src',
  'packages/bio-struct-from-draft/src',
  'examples/bio-demo-web/src/struct-',
  'examples/bio-demo-web/src/s2k-',
  'examples/bio-demo-web/src/model.ts',
  'examples/bio-demo-web/src/workspace-projects.ts',
  'examples/bio-demo-web/src/test-support.ts',
  'examples/bio-demo-web/src/state.ts',
  'examples/bio-demo-web/src/bench.ts',
  'examples/bio-demo-web/src/python-context.ts',
]

const EXTENSIONS = new Set(['.ts', '.js', '.mjs'])

/** 已删除的 v6 编辑视图标识；`pattern` 在去注释后的源码上跑。 */
const BANNED = [
  {
    token: 'snapshot(',
    pattern: /\bsnapshot\s*\(/g,
    why: 'StructModelStore.snapshot() 的 v6 编辑视图已在 P21 删除；读文档用 documentV7()。',
  },
  {
    token: 'toV7PreservingJoints',
    pattern: /\btoV7PreservingJoints\b/g,
    why: 'v6→v7 编辑换算已在 P21 删除；编辑端点只接受 joint id。',
  },
  {
    token: 'toV6View(',
    pattern: /\btoV6View\s*\(/g,
    why: 'v7→v6 投影只允许出现在打开 / 分析校验边界与 test-only；编辑 / 显示路径不得经过它。',
  },
  {
    token: 'member-end',
    pattern: /\bmember-end\b/g,
    why: 'v6 支座 / 结点荷载锚点；v7 直接锚 joint id。',
  },
  {
    token: 'nodeRefs',
    pattern: /\bnodeRefs\b/g,
    why: 'v6 编组节点成员（按坐标）；v7 用 jointIds。',
  },
  {
    token: 'isolatedNodes',
    pattern: /\bisolatedNodes\b/g,
    why: 'v6 点画锚点数组；v7 里没有构件引用的 joint 就是孤立结点。',
  },
]

/**
 * 已批准的 v6 **只读兼容边界**。
 *
 * `file` 是相对仓库根的 POSIX 路径；`token` 对应 {@link BANNED} 的 token。
 * `allow` 给出时只放行正则命中的那一类用法（用于同一个文件里既有合法
 * `snapshot()`（选择闸门的内核方法）、又有文档快照的误伤场景）。
 */
const ALLOWED = [
  // ── 契约 / 构造 / 校验：v6 类型是坐标形状构造与只读校验的输入，唯一允许理解 v6 ──
  {
    file: 'packages/bio-struct-analysis/src/document.ts',
    token: '*',
    reason:
      'v6 契约类型是**坐标形状构造 / 打开校验**的输入形状：documentV7FromV6Shape 只在新建与' +
      '测试夹具里把坐标落成 joints，toV6View 只在校验边界把 v7 投影成 v6 补齐内容层规则。' +
      '产品编辑 / 派生 / 显示只消费 v7；v4 / v5 / v6 文件不再支持打开。',
  },
  {
    file: 'packages/bio-struct-analysis/src/construct-document-v8.ts',
    token: '*',
    reason:
      '坐标形状 → v8 的构造核心 + v8→v6 校验投影；它必须认得 v6 字段。' +
      '`test-only` 子路径只把投影实现暴露给测试；产品编辑 / 派生 / 显示路径不经过它。',
  },
  {
    file: 'packages/bio-struct-analysis/src/validate-document.ts',
    token: '*',
    reason:
      'v6 内容层校验器：v7 校验器之外，荷载 / 工况 / 组合 / 定义级规则仍只有 v6 实现。' +
      '`validateDocumentForOpen` / `validateForAnalysis` 在**校验边界**投影一次后调用它，' +
      '不进入编辑 / 派生 / 显示路径。',
  },

  // ── 模型层的 v6 兼容入口 / 计数键 ──
  {
    file: 'packages/bio-struct-model/src/model.ts',
    token: '*',
    reason: 'v6 `StructModel` 类型仍是新建最小模型（坐标形状）的输入形状。',
  },
  {
    file: 'packages/bio-struct-model/src/store.ts',
    token: '*',
    reason: 'v6 统计键（isolatedNodes/nodeRefs）与派生兼容路径的判定字符串。',
  },
  {
    file: 'packages/bio-struct-model/src/derive.ts',
    token: '*',
    reason: 'v6 派生兼容路径 + v7→v6 只读投影（Restraint.target 仍是 member-end）。',
  },
  {
    file: 'packages/bio-struct-model/src/document-build.ts',
    token: 'isolatedNodes',
    reason:
      '最小模型 → v7 的**构造**入口：把 v6 形状的 isolatedNodes 落成"没有构件引用的 joint"，' +
      '产出仍是 v7；不提供按坐标编辑 / 显示路径。',
  },
  {
    file: 'packages/bio-struct-model/src/test-support.ts',
    token: '*',
    reason: '测试助手把 v6 夹具（member-end / nodeRefs）转成 v7 入口。',
  },

  // ── demo：已批准的夹具 / 只读兼容 ──
  {
    file: 'examples/bio-demo-web/src/test-support.ts',
    token: '*',
    reason:
      '测试夹具助手：写入走 v7 原生方法（v6 坐标 → joint id）；断言需要 v6 形状时'
      + '经 test-only 的 toV6View 只读投影一次。',
  },
  {
    file: 'examples/bio-demo-web/src/model.ts',
    token: 'member-end',
    reason:
      '示例工作区的**模板输入**仍以构件端锚点描述支座，装配时由 StructModelStore ' +
      '一次性迁移成 joint（输出文档是 v7，不再有 v6 编辑 / 显示 / 保存路径）。',
  },
  {
    file: 'examples/bio-demo-web/src/struct-edit.ts',
    token: '*',
    reason: '编辑端点必须识别并 4xx 拒绝旧的 v6 字段（nodeRefs / member-end 的消息）。',
  },
  {
    file: 'examples/bio-demo-web/src/bench.ts',
    token: 'member-end',
    reason: 'bench 的模板输入仍以构件端锚点描述支座，装配时由构造核心落成 joint。',
  },
  {
    file: 'examples/bio-demo-web/src/python-context.ts',
    token: '*',
    reason: 'Python 上下文沿用旧摘要键 `isolatedNodes`（外部输出契约），按 v7「无引用 joint」现算。',
  },

  // ── 视口：`selectionGate.snapshot()` 是内核选择闸门的只读快照 ──
  {
    file: 'packages/bio-plugin-struct/client/viewport.js',
    token: 'snapshot(',
    reason: '`selectionGate.snapshot()` 是 bio-viewport 的选择闸门快照，不是文档快照。',
    allow: /(?<=selectionGate\.)snapshot\s*\(/g,
  },
]

/** 去掉块注释与行注释（保留字符串；行尾 `//` 在 URL 里会出现，按行首判断）。 */
function stripComments(source) {
  let out = ''
  let index = 0
  let state = 'code'
  let quote = ''
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (state === 'code') {
      if (char === '/' && next === '*') {
        state = 'block'
        index += 2
        continue
      }
      if (char === '/' && next === '/') {
        state = 'line'
        index += 2
        continue
      }
      if (char === '"' || char === "'" || char === '`') {
        quote = char
        state = 'string'
      }
      out += char
      index += 1
      continue
    }
    if (state === 'block') {
      if (char === '*' && next === '/') {
        state = 'code'
        index += 2
        continue
      }
      if (char === '\n') out += '\n'
      index += 1
      continue
    }
    if (state === 'line') {
      if (char === '\n') {
        state = 'code'
        out += char
      }
      index += 1
      continue
    }
    // string
    if (char === '\\') {
      out += char + (next ?? '')
      index += 2
      continue
    }
    if (char === quote) state = 'code'
    out += char
    index += 1
  }
  return out
}

function listFiles(path) {
  let stats
  try {
    stats = statSync(path)
  } catch {
    return []
  }
  if (stats.isFile()) return EXTENSIONS.has(path.slice(path.lastIndexOf('.'))) ? [path] : []
  const files = []
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.name === 'dist' || entry.name === 'node_modules') continue
    const child = join(path, entry.name)
    if (entry.isDirectory()) {
      // `test/` 目录只放夹具 / 测试；`client/test` 与 `src/test` 同理。
      if (entry.name === 'test') continue
      files.push(...listFiles(child))
    } else if (EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf('.')))) {
      if (/\.test\.(ts|js|mjs)$/.test(entry.name)) continue
      files.push(child)
    }
  }
  return files
}

function scopeFiles() {
  const collected = new Set()
  for (const entry of SCOPE) {
    const absolute = join(ROOT, entry)
    // 目录：整棵扫描（`test/` / `dist/` 在 listFiles 里排除）。
    try {
      const stats = statSync(absolute)
      if (stats.isDirectory()) {
        for (const file of listFiles(absolute)) collected.add(file)
        continue
      }
      if (stats.isFile()) {
        collected.add(absolute)
        continue
      }
    } catch {
      // 前缀条目（`.../struct-`、`.../s2k-`）：落到同级文件名匹配。
    }
    const directory = join(absolute, '..')
    const prefix = entry.slice(entry.lastIndexOf('/') + 1)
    for (const file of listFiles(directory)) {
      if (file.split(sep).at(-1).startsWith(prefix)) collected.add(file)
    }
  }
  return [...collected].sort()
}

function allowanceFor(file, token) {
  return ALLOWED.find(
    (entry) => entry.file === file && (entry.token === token || entry.token === '*'),
  )
}

/** 去注释后的源码里某条规则是否有任何命中（不区分是否被 `allow` 放行）。 */
function hasMatch(source, pattern) {
  for (const _match of source.matchAll(pattern)) return true
  return false
}

/** 把被 `allow` 正则覆盖的命中剔掉，返回其余行号。 */
function remainingLines(source, pattern, allow) {
  const covered = new Set()
  if (allow !== undefined) {
    for (const match of source.matchAll(allow)) {
      covered.add(match.index)
    }
  }
  const lines = []
  for (const match of source.matchAll(pattern)) {
    if (covered.has(match.index)) continue
    lines.push(source.slice(0, match.index).split('\n').length)
  }
  return lines
}

const findings = []
/** 有真实命中的白名单条目（对象身份）；用于"未使用白名单即失败"。 */
const usedAllowances = new Set()
/** 命中的 `文件 + token` 组合数（只用于报告，不是条目数）。 */
const hitPairs = new Set()

for (const absolute of scopeFiles()) {
  const file = relative(ROOT, absolute).split(sep).join('/')
  const original = readFileSync(absolute, 'utf8').replace(/\r\n/g, '\n')
  const source = stripComments(original)
  for (const rule of BANNED) {
    const allowance = allowanceFor(file, rule.token)
    // "是否命中"按**去注释后的原始命中**算：窄白名单（`allow`）覆盖的命中不报错，
    // 但白名单条目本身仍然是在用的，不能算腐烂。
    if (allowance !== undefined && hasMatch(source, rule.pattern)) {
      usedAllowances.add(allowance)
      hitPairs.add(`${file}\0${rule.token}`)
    }
    const lines = remainingLines(source, rule.pattern, allowance?.allow)
    if (lines.length === 0) continue
    if (allowance !== undefined) {
      // 整文件白名单（无 `allow`）直接放行；窄白名单只放行正则覆盖的那几处，
      // 残余命中仍然报出来。
      if (allowance.allow === undefined) continue
    }
    findings.push({ file, token: rule.token, lines, why: rule.why, reason: allowance?.reason })
  }
}

// 白名单腐烂：条目对应的文件里已经没有任何该 token 的命中（迁移完成 / 文件改名 /
// 条目手滑）。静默留着它，以后同类写法回潮时会被它悄悄放行。
const unusedAllowances = ALLOWED.filter((entry) => !usedAllowances.has(entry))

if (findings.length === 0 && unusedAllowances.length === 0) {
  console.log(
    `[check:no-v6] 通过：扫描 ${scopeFiles().length} 个结构域产品文件；` +
      `v6 编辑视图标识 0 处（白名单 ${ALLOWED.length} 条 / 命中 ${hitPairs.size} 个文件·标识）。`,
  )
  process.exit(0)
}

if (unusedAllowances.length > 0) {
  console.error('[check:no-v6] 白名单条目没有任何命中（腐烂的白名单会掩盖真实的 v6 回潮）：')
  for (const entry of unusedAllowances) {
    console.error(`  ${entry.file}  token=${entry.token}`)
    console.error(`      原因：${entry.reason}`)
  }
  console.error(
    '\n修法：边界已消失就删除该条目；文件改名 / 移位就更新 file 与 token——' +
      '不要留下不命中的白名单。',
  )
}

if (findings.length > 0) {
  console.error('[check:no-v6] 发现 v6 编辑视图标识（产品代码不得使用）：')
  for (const finding of findings) {
    console.error(`  ${finding.file}:${finding.lines.join(',')}  ${finding.token}`)
    console.error(`      ${finding.why}`)
    if (finding.reason !== undefined) console.error(`      已批准白名单：${finding.reason}`)
  }
  console.error(
    '\n修法：按 joint id 编辑（PATCH /api/struct/joints/:id、DELETE /api/struct/joints/:id）；' +
      '显示 / 派生读 documentV7()。确属只读兼容边界时，在 scripts/check-no-v6.mjs 的 ' +
      'ALLOWED 里写明文件、标识与原因。',
  )
}

process.exit(1)
