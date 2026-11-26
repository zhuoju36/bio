#!/usr/bin/env node
/**
 * 设计 token 违规 Top 榜（P0 迁移排期用）。
 *
 * 与 `check-design-tokens.mjs` 共用扫描逻辑，只换输出：按文件列出违规最多的
 * 前 N 个，方便 P1/P2 决定"先迁哪个面板"。默认 25 个，`--top=50` 可调，
 * `--json` 给机器读。
 *
 * 用法：
 *   node scripts/design-token-report.mjs
 *   node scripts/design-token-report.mjs --top=50 --json
 */

import { RULES, scanRepository, summarize } from './check-design-tokens.mjs'

function parseArgs(argv) {
  let top = 25
  for (const arg of argv) {
    const match = /^--top=(\d+)$/.exec(arg)
    if (match !== null) top = Number(match[1])
  }
  return { top, json: argv.includes('--json') }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const { files, violations } = scanRepository()
  const summary = summarize(violations)

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          scannedFiles: files.length,
          ...summary,
          topFiles: summary.topFiles.slice(0, options.top),
        },
        null,
        2,
      ),
    )
    return
  }

  console.log(`[design-tokens-report] ${files.length} 个文件 / ${summary.total} 条违规（含基线）`)
  console.log(
    `[design-tokens-report] 按规则：${Object.keys(RULES)
      .map((rule) => `${rule}(${RULES[rule].level}) ${summary.byRule[rule] ?? 0}`)
      .join(' / ')}`,
  )
  console.log('')
  console.log(`Top ${Math.min(options.top, summary.topFiles.length)} 违规文件：`)
  const width = String(summary.topFiles.length).length
  summary.topFiles.slice(0, options.top).forEach((entry, index) => {
    console.log(`  ${String(index + 1).padStart(width)}. ${String(entry.count).padStart(4)}  ${entry.file}`)
  })
  console.log('')
  console.log('按包：')
  for (const [pkg, count] of Object.entries(summary.byPackage)) {
    console.log(`  ${pkg.padEnd(36)} ${count}`)
  }
}

main()
