#!/usr/bin/env node
/**
 * 检查 UI 文案里的「结点 / 节点」用词（依据 docs/terminology.md §4.1）。
 *
 * 规则一句话：
 *   - 用户能选中 / 能画 / 模型树里的那个点 = **节点**（工程模型 joint）；
 *   - 结果里的自由度位置 / 派生编号 / 单元拓扑 = **结点**（有限元 node）。
 *
 * 为什么只扫**面向用户的源文件**：
 *   - 注释不是给用户看的，本脚本先剥掉注释再判断，所以注释里的「结点」不参与
 *     检查（派生产物、结点容差等派生层注释本来就该用「结点」）；
 *   - `*.test.js` / `*.test.ts` 不渲染界面，只断言文案；如果断言与界面不一致，
 *     测试自己会失败，不需要这里再扫一遍（否则测试名里的「结点号」也要白名单）。
 *
 * 白名单必须**逐文件显式列出**（不允许整目录豁免），并且每条都要写理由：
 *   - `allowAll: true` 表示该文件整份都是有限元/结果语义（如 results.js）；
 *   - `lines: [/.../]` 表示只放行匹配这些正则的行（混合语义文件用这个）。
 *
 * 用法：
 *   node scripts/check-joint-node-wording.mjs
 *   node scripts/check-joint-node-wording.mjs --self-test   # 验证扫描器能抓到违规
 *
 * 退出码：0 = 没有违规；1 = 有违规（或 --self-test 失败）。
 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** 扫描范围：只含**会渲染给用户**的源文件，不含测试与文档。 */
const SCAN = [
  { dir: 'packages/bio-plugin-struct/client', ext: '.js' },
  { dir: 'packages/bio-plugin-struct-workbench/client', ext: '.js' },
  { dir: 'packages/bio-plugin-ai/client', ext: '.js' },
  { dir: 'packages/bio-plugin-ai/client/prompts', ext: '.js' },
  { dir: 'examples/bio-demo-web/public', ext: '.js' },
  { dir: 'examples/bio-demo-web/src', ext: '.ts' },
]

/**
 * 有限元 / 结果语义的白名单。**逐文件**列出，每条写理由。
 * `lines` 里的正则作用于“剥掉注释后的该行文本”。
 */
const WHITELIST = [
  {
    file: 'packages/bio-plugin-struct/client/deformation.js',
    allowAll: true,
    reason: '位移/自由度校验与畸形数据告警：结点 = 求解器结点，全部属有限元侧',
  },
  {
    file: 'packages/bio-plugin-struct/client/deformation-contour.js',
    allowAll: true,
    reason: '位移云图取值与色标范围：结点 = 结果自由度位置',
  },
  {
    file: 'packages/bio-plugin-struct/client/mode.js',
    allowAll: true,
    reason: '振型向量/自由度数：结点 = 有限元结点',
  },
  {
    file: 'packages/bio-plugin-struct/client/balance.js',
    allowAll: true,
    reason: '反力平衡校核：结点 #id / 每结点自由度 / 结点荷载，全部是求解结果语义',
  },
  {
    file: 'packages/bio-plugin-struct/client/messages.js',
    lines: [
      /个结点按/,
      /个结点的位移/,
      /结点位移/,
      /取结点/,
      /个结点的振型/,
      /结点荷载/,
      // 从 balance.js / mode.js / deformation.js 迁入 catalog 的结果校验文案：
      // 这里的结点是有限元自由度位置或荷载锚点，不是模型树里可选的节点。
      /每结点自由度/,
      /缺少结点坐标/,
      /个结点 ×/,
      /结点 #/,
      /结点数/,
      /与结点不是/,
      /第 \{p1\} 个结点/,
      /变形图：结点/,
      /越界结点/,
      /跳过这些结点/,
    ],
    reason:
      '变形/振型云图的色标与告警文案（R4 从 viewport.js 移入词条）：结点 = 结果自由度位置；' +
      '荷载条目种类名「结点荷载」与 store / 工作台 / 结果表一致，是同一个既有术语（P52 删除确认框复用它）；' +
      '平衡/模态/变形诊断从 balance.js、mode.js、deformation.js 迁入后沿用这些文件既有的有限元结点语义',
  },
  {
    file: 'packages/bio-plugin-struct/client/viewport.js',
    lines: [/结点荷载/, /取结点/, /个结点的位移/, /个结点按/, /结点位移/, /个结点的振型/],
    reason: '画布左下角的结果告警（变形/振型/荷载锚点）用结点 = 有限元结果',
  },
  {
    file: 'examples/bio-demo-web/src/struct-edit.ts',
    lines: [/派生不会多出结点/, /同一结点容差/, /文档层没有结点实体/],
    reason: '派生结点数 / 结点容差 / 文档层没有结点实体：都是派生层概念，不是用户可操作的模型实体',
  },
  {
    file: 'packages/bio-plugin-struct-workbench/client/model-tree.js',
    lines: [/两结点线性连接/, /两结点连接/],
    reason: '约束组里的“两结点线性连接（Link）”是单元/约束拓扑，属有限元侧',
  },
  {
    file: 'packages/bio-plugin-struct-workbench/client/nodes.js',
    lines: [/结点合并容差/],
    reason: '派生结点表的合并容差错误消息：结点 = 派生产物',
  },
  {
    file: 'packages/bio-plugin-struct-workbench/client/tables.js',
    lines: [/结点 \$\{/, /结点序号/, /结点荷载/, /一个叫「节点」、一个叫「结点」/],
    reason: '结果表的位置列“结点 N”、表头注释与结点荷载行：结果/有限元侧',
  },
  {
    file: 'packages/bio-plugin-struct-workbench/client/case-dialog.js',
    lines: [/结点号/, /旧结点/],
    reason: '派生结点号与旧文档结点号备忘：编号是派生产物，随增删构件变化',
  },
  {
    file: 'packages/bio-plugin-struct-workbench/client/results.js',
    allowAll: true,
    reason: '结果数组布局 / 每结点自由度：结果语义',
  },
  {
    file: 'packages/bio-plugin-struct-workbench/client/time-history-view.js',
    allowAll: true,
    reason: '时程峰值表位置（结点 N · 分量）与自由度标签：结果语义',
  },
  {
    file: 'packages/bio-plugin-struct-workbench/client/load-editor-dialog.js',
    lines: [/结点集中力/],
    reason: '“等效结点集中力”是有限元荷载等效做法',
  },
  {
    file: 'examples/bio-demo-web/src/export-csv.ts',
    allowAll: true,
    reason: 'CSV 导出：结点位移 / 结点表 / 结点荷载，全部是求解结果与分析模型表头',
  },
  {
    file: 'examples/bio-demo-web/src/bench.ts',
    allowAll: true,
    reason: '基准统计的是派生结点数（nodeKey 合并同口径），属派生/有限元侧',
  },
  {
    file: 'examples/bio-demo-web/src/modal-results.ts',
    allowAll: true,
    reason:
      '模态 / 屈曲结果的序列化校验：autoLocalAxes 的结点号是派生结点编号（有限元侧），' +
      '不是模型树里可选的节点（P4.2）',
  },
  {
    file: 'packages/bio-plugin-struct-workbench/client/messages.js',
    lines: [
      /每结点/,
      /结点 \{node\}/,
      /结点 \{index\}/,
      /结点荷载/,
      /结点序号/,
      /旧结点/,
      /结点号/,
      /结点\/自由度/,
      /结点 \/ 分量/,
      /自动约束 .*结点/,
      /共结点/,
      /结点平均/,
      /实体单元结点/,
      /实体结点/,
      // P4.2：倾斜纯板 / 纯膜的自动结点局部基（结果诊断）与"用户结点局部轴"互斥说明。
      // 这里的"结点"是**结果自由度位置 / 派生结点**（有限元语义），不是模型树里可选的节点。
      /倾斜面自动局部基/,
      /自动生成结点局部基/,
      /每个结点按面法向/,
      /用户结点局部轴/,
      // P158：结果面板按 `(nodeId−1)*dofs` 读取派生结点结果，编号是 1 起的结果位置，
      // 不是文档里的坐标簇（节点）。"该结点"特指结果数组里的有限元 node。
      /结点 #\{id\}/,
      /结点 #\{node\}/,
      /该结点/,
    ],
    reason:
      '结果/自由度位置与派生结点编号（有限元侧）：R3 把 results.js / time-history-view.js 的词条搬进 catalog，语义未变；' +
      'P5.1 体块词条里的“共结点 / 结点平均 / 实体结点”描述的是派生结点与结果自由度（不是模型树里可选的节点）；' +
      'P4.2 的 autoLocalAxes 诊断与 axes 互斥说明同样是有限元结点语义（结果自由度的局部基）；' +
      'P158 的单结点结果面板按结果数组下标读位移/反力，"结点 #id / 该结点"是有限元 node',
  },
  {
    file: 'packages/bio-plugin-struct/client/messages.js',
    lines: [/派生结点号/],
    reason: '时程荷载旧文档里记录的是派生结点号（有限元侧编号），不指模型实体',
  },
  {
    file: 'packages/bio-plugin-ai/client/prompts/struct-domain.js',
    lines: [
      /\*\*结点 node\*\*/,
      /有限元结点/,
      /各自的结点数与行为限制/,
    ],
    reason:
      '专业提示词里对“结点 = 有限元 node”的**定义**与单元能力边界说明（三角面/板膜的结点数）' +
      '属于有限元语义；模型实体（joint）一律写“节点”',
  },
]

/** 从源码里剥掉注释（尊重 ' " ` 三种引号，含跨行模板字符串）。 */
export function stripComments(line, state) {
  let out = ''
  let index = 0
  while (index < line.length) {
    if (state.block) {
      if (line.startsWith('*/', index)) {
        state.block = false
        index += 2
      } else {
        index += 1
      }
      continue
    }
    const char = line[index]
    if (state.quote !== null) {
      out += char
      if (char === '\\') {
        out += line[index + 1] ?? ''
        index += 2
        continue
      }
      if (char === state.quote) state.quote = null
      index += 1
      continue
    }
    if (char === '/' && line[index + 1] === '/') break
    if (char === '/' && line[index + 1] === '*') {
      state.block = true
      index += 2
      continue
    }
    if (char === "'" || char === '"' || char === '`') state.quote = char
    out += char
    index += 1
  }
  return out
}

/**
 * 扫描一份源码，返回违规位置（剥掉注释后仍含「结点」的行）。
 * @param {string} source
 * @returns {{line:number, text:string}[]}
 */
export function findViolations(source) {
  const state = { block: false, quote: null }
  const violations = []
  const rows = source.split('\n')
  for (let index = 0; index < rows.length; index += 1) {
    const code = stripComments(rows[index], state)
    if (code.includes('结点')) violations.push({ line: index + 1, text: rows[index].trim() })
  }
  return violations
}

function isWhitelisted(file, violation) {
  const entry = WHITELIST.find((candidate) => candidate.file === file)
  if (entry === undefined) return false
  if (entry.allowAll === true) return true
  return (entry.lines ?? []).some((pattern) => pattern.test(violation.text))
}

function listSources() {
  const files = []
  for (const { dir, ext } of SCAN) {
    const absolute = join(ROOT, dir)
    for (const name of readdirSync(absolute)) {
      if (!name.endsWith(ext)) continue
      if (name.endsWith('.test' + ext)) continue
      files.push(join(dir, name))
    }
  }
  return files.sort()
}

function selfTest() {
  const sample = [
    "const label = '结点'", // 违规：模型实体用了结点
    '// 结点容差是派生产物', // 注释，不算
    'const message = `已生成 ${count} 节点`', // 正确
  ].join('\n')
  const found = findViolations(sample)
  const ok = found.length === 1 && found[0].line === 1
  if (!ok) {
    console.error('[check-joint-node-wording] self-test 失败：扫描器没有按预期抓到第 1 行')
    process.exit(1)
  }
  console.log('[check-joint-node-wording] self-test 通过：字符串里的「结点」被抓到，注释被忽略')
}

function main() {
  if (process.argv.includes('--self-test')) {
    selfTest()
    return
  }

  const files = listSources()
  const violations = []
  let allowed = 0
  for (const file of files) {
    const source = readFileSync(join(ROOT, file), 'utf8')
    for (const violation of findViolations(source)) {
      if (isWhitelisted(file, violation)) {
        allowed += 1
        continue
      }
      violations.push({ file, ...violation })
    }
  }

  if (violations.length > 0) {
    console.error(`[check-joint-node-wording] 发现 ${violations.length} 处违规（模型实体应写「节点」）：`)
    for (const { file, line, text } of violations) {
      console.error(`  ${file}:${line}  ${text}`)
    }
    console.error('\n判断方法：用户能选中/能画/模型树里的点 = 节点；结果里的自由度位置/派生编号 = 结点。')
    console.error('如果是有限元语义，请把文件/行显式加入本脚本 WHITELIST 并写明理由。')
    process.exit(1)
  }

  console.log(
    `[check-joint-node-wording] 通过：扫描 ${files.length} 个 UI 源文件，` +
      `白名单放行 ${allowed} 处有限元语义，无违规。`,
  )
}

main()
