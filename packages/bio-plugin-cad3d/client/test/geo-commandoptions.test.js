/**
 * 命令行选项解析测试（P199）。
 *
 * 钉住的契约：
 *  - tokenize 支持引号与负号，未闭合引号必须报可操作错误；
 *  - cplane/snap/zoom/display/section/layer/alias 的合法选项解析成
 *    `{kind:'option', family, action, values, commandId?}`；
 *  - 非法选项/越界参数返回 `{kind:'invalid'}` + usage 提示，**不**带 commandId；
 *  - `?` 目标解析、命令族帮助文本、自定义别名解析。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { COMMANDLINE_ALIASES } from '../geo-commandline.js'
import {
  COMMAND_OPTION_FAMILIES,
  commandFamilyOf,
  formatOptionFamilyHelp,
  formatOptionsIndex,
  parseCommandInput,
  tokenizeCommandLine,
} from '../geo-commandoptions.js'

const ALIASES = Object.freeze({ ...COMMANDLINE_ALIASES, myline: 'cad3d.geo.line' })

function parse(input) {
  return parseCommandInput(input, { aliases: ALIASES })
}

test('tokenize：空白/引号/负号/空串/未闭合引号', () => {
  assert.deepEqual(tokenizeCommandLine('  cplane   top '), { ok: true, tokens: ['cplane', 'top'] })
  assert.deepEqual(tokenizeCommandLine('layer new "屋面 层"'), {
    ok: true,
    tokens: ['layer', 'new', '屋面 层'],
  })
  assert.deepEqual(tokenizeCommandLine("section offset -1.5"), {
    ok: true,
    tokens: ['section', 'offset', '-1.5'],
  })
  assert.deepEqual(tokenizeCommandLine(''), { ok: true, tokens: [] })
  assert.deepEqual(tokenizeCommandLine(null), { ok: true, tokens: [] })
  assert.deepEqual(tokenizeCommandLine("alias 'my line' x"), {
    ok: true,
    tokens: ['alias', 'my line', 'x'],
  })

  const broken = tokenizeCommandLine('layer new "屋面')
  assert.equal(broken.ok, false)
  assert.match(broken.message, /引号未闭合/)
  assert.match(broken.message, /补齐/)

  const empty = parse('alias "" cad3d.geo.line')
  assert.equal(empty.kind, 'invalid')
  assert.match(empty.message, /别名/)
})

test('cplane：8 个子命令映射到已注册命令，未知子命令给用法且不执行', () => {
  for (const name of ['world', 'top', 'front', 'right', 'set', 'save', 'manage', 'list']) {
    const parsed = parse(`cplane ${name}`)
    assert.equal(parsed.kind, 'option', name)
    assert.equal(parsed.family, 'cplane', name)
    assert.equal(parsed.commandId, `cad3d.cplane.${name}`, name)
    assert.deepEqual(parsed.values, {}, name)
  }
  assert.equal(parse('cp top').commandId, 'cad3d.cplane.top')
  assert.equal(parse('cp top').action, 'top')

  // 单命令：保持 M7 的只读状态语义。
  assert.equal(parse('cplane').kind, 'command')
  assert.equal(parse('cplane').commandId, 'cad3d.cplane.status')
  assert.equal(parse('cp').commandId, 'cad3d.cplane.status')

  const bad = parse('cplane foo')
  assert.equal(bad.kind, 'invalid')
  assert.equal(bad.family, 'cplane')
  assert.match(bad.message, /没有选项「foo」/)
  assert.match(bad.hint, /cplane world\|top\|front\|right\|set\|save\|manage\|list/)
  assert.equal('commandId' in bad, false, '解析失败不执行命令')
})

test('snap：on/off/oneshot/settings/radius（5–30 整数）', () => {
  assert.equal(parse('snap on').action, 'on')
  assert.equal(parse('snap off').action, 'off')
  assert.equal(parse('snap oneshot').commandId, 'cad3d.snap.oneshot')
  assert.equal(parse('snap settings').commandId, 'cad3d.snap.settings')
  assert.deepEqual(parse('snap radius 12').values, { radius: 12 })
  assert.equal(parse('snap r 30').values.radius, 30)
  assert.equal(parse('snap radius 5').values.radius, 5)

  for (const bad of ['snap radius 4', 'snap radius 31', 'snap radius 12.5', 'snap radius abc', 'snap radius']) {
    const parsed = parse(bad)
    assert.equal(parsed.kind, 'invalid', bad)
    assert.match(parsed.message, /5–30/, bad)
    assert.match(parsed.hint, /snap on\|off\|oneshot\|settings\|radius/, bad)
  }
  assert.equal(parse('snap').kind, 'option')
  assert.equal(parse('snap').action, 'status')

  const unknown = parse('snap flying')
  assert.equal(unknown.kind, 'invalid')
  assert.match(unknown.message, /没有选项「flying」/)
})

test('zoom：extents/e 与无参数（保持 M7 缩放全图）', () => {
  assert.equal(parse('zoom extents').commandId, 'cad3d.view.zoom-extents')
  assert.equal(parse('zoom e').commandId, 'cad3d.view.zoom-extents')
  assert.equal(parse('ze extents').commandId, 'cad3d.view.zoom-extents')
  assert.equal(parse('zoom').kind, 'command')
  assert.equal(parse('zoom').commandId, 'cad3d.view.zoom-extents')
  assert.equal(parse('ze').commandId, 'cad3d.view.zoom-extents')

  const bad = parse('zoom in')
  assert.equal(bad.kind, 'invalid')
  assert.match(bad.hint, /zoom extents\|e/)
})

test('display：shaded/wireframe/ghost 与只读状态', () => {
  assert.deepEqual(parse('display shaded').values, { mode: 'shaded' })
  assert.deepEqual(parse('display wireframe').values, { mode: 'wireframe' })
  assert.deepEqual(parse('display ghost').values, { mode: 'ghost' })
  assert.equal(parse('display wireframe').action, 'mode')
  assert.equal(parse('display').action, 'status')

  assert.equal(parse('display magenta').kind, 'invalid')
  assert.match(parse('display magenta').hint, /display shaded\|wireframe\|ghost/)
})

test('section：on/off/offset（±50 m）/flip 与只读状态', () => {
  assert.equal(parse('section on').action, 'on')
  assert.equal(parse('section off').action, 'off')
  assert.equal(parse('section flip').action, 'flip')
  assert.deepEqual(parse('section offset -1.5').values, { offset: -1.5 })
  assert.deepEqual(parse('section o 50').values, { offset: 50 })
  assert.equal(parse('section').action, 'status')

  const bad = parse('section offset 51')
  assert.equal(bad.kind, 'invalid')
  assert.match(bad.message, /−50…50 m/)
  assert.equal(parse('section offset nope').kind, 'invalid')
  assert.equal(parse('section offset').kind, 'invalid')
  assert.match(parse('section flip 1').message, /不接受参数/)
})

test('layer：new/current/list/delete，名称/目标参数校验', () => {
  const created = parse('layer new 屋面层')
  assert.equal(created.action, 'new')
  assert.deepEqual(created.values, { name: '屋面层' })

  const quoted = parse('layer new "屋面 层"')
  assert.deepEqual(quoted.values, { name: '屋面 层' })

  assert.deepEqual(parse('layer current L1').values, { target: 'L1' })
  assert.deepEqual(parse('layer cur 屋面层').values, { target: '屋面层' })
  assert.deepEqual(parse('layer delete L2').values, { target: 'L2' })
  assert.equal(parse('layer list').action, 'list')
  assert.equal(parse('layer').action, 'list')

  assert.equal(parse('layer new').kind, 'invalid')
  assert.match(parse('layer new a b').message, /引号/)
  assert.equal(parse('layer current').kind, 'invalid')
  assert.equal(parse('layer delete').kind, 'invalid')
  assert.match(parse('layer nope').hint, /layer new <name>/)
})

test('alias：add/del/list，参数缺失给用法', () => {
  const added = parse('alias myline cad3d.geo.line')
  assert.equal(added.kind, 'option')
  assert.equal(added.family, 'alias')
  assert.equal(added.action, 'set')
  assert.deepEqual(added.values, { name: 'myline', commandId: 'cad3d.geo.line' })

  const upper = parse('alias MyLine cad3d.geo.line')
  assert.equal(upper.values.name, 'MyLine', '大小写规范化由存储层负责')

  assert.equal(parse('alias set myline cad3d.geo.line').action, 'set')
  assert.deepEqual(parse('alias del myline').values, { name: 'myline' })
  assert.deepEqual(parse('alias delete myline').values, { name: 'myline' })
  assert.equal(parse('alias list').action, 'list')
  assert.equal(parse('alias').action, 'list')

  const missing = parse('alias myline')
  assert.equal(missing.kind, 'invalid')
  assert.match(missing.message, /<name> <commandId>/)
  assert.match(missing.hint, /alias <name> <commandId>/)
  assert.equal(parse('alias list extra').kind, 'invalid')
  assert.equal(parse('alias del').kind, 'invalid')
})

test('别名解析：内置/自定义/完整 id；未知命令与多余参数给提示', () => {
  assert.equal(parse('co').commandId, 'cad3d.edit.copy')
  assert.equal(parse('myline').commandId, 'cad3d.geo.line')
  assert.equal(parse('myline').viaAlias, true)
  assert.equal(parse('cad3d.geo.line').viaAlias, false)

  const unknown = parse('qqq')
  assert.equal(unknown.kind, 'unknown')
  assert.match(unknown.message, /未知命令「qqq」/)
  assert.match(unknown.hint, /输入 \?/)

  const extra = parse('l 1 2')
  assert.equal(extra.kind, 'invalid')
  assert.match(extra.message, /不接受参数/)
  assert.match(extra.hint, /用法/)
})

test('`?` 帮助：目标解析（族/别名/命令/带选项）', () => {
  assert.deepEqual(parse('?'), { kind: 'help', target: '' })
  assert.deepEqual(parse('?cplane'), { kind: 'help', target: 'cplane' })
  assert.deepEqual(parse('? cp'), { kind: 'help', target: 'cp' })
  assert.deepEqual(parse('?layer new'), { kind: 'help', target: 'layer new' })
  assert.deepEqual(parse('?line'), { kind: 'help', target: 'line' })
  assert.deepEqual(parse('?myline'), { kind: 'help', target: 'myline' })
})

test('命令族帮助与选项索引：列出全部 usage，未知族返回空串', () => {
  assert.equal(commandFamilyOf('cp'), 'cplane')
  assert.equal(commandFamilyOf('ze'), 'zoom')
  assert.equal(commandFamilyOf('layer'), 'layer')
  assert.equal(commandFamilyOf('line'), null)

  const index = formatOptionsIndex()
  for (const spec of Object.values(COMMAND_OPTION_FAMILIES)) {
    assert.ok(index.includes(spec.usage), spec.usage)
  }

  const cplane = formatOptionFamilyHelp('cp')
  assert.match(cplane, /工作平面/)
  assert.match(cplane, /cplane world\|top\|front\|right\|set\|save\|manage\|list/)
  assert.match(cplane, /世界 XY/)

  const section = formatOptionFamilyHelp('section')
  assert.match(section, /offset/)
  assert.match(section, /flip/)
  assert.equal(formatOptionFamilyHelp('line'), '')
})

test('mesh.select-mode：顶点/边/面三档解析、别名与非法参数', () => {
  for (const [input, expected] of [
    ['mesh.select-mode vertex', 'vertex'],
    ['mesh.select-mode v', 'vertex'],
    ['msm edge', 'edge'],
    ['msm e', 'edge'],
    ['mesh.select-mode face', 'face'],
    ['msm f', 'face'],
    ['mesh.select-mode 顶点', 'vertex'],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'option', input)
    assert.equal(parsed.family, 'mesh.select-mode', input)
    assert.equal(parsed.action, 'select-mode', input)
    assert.deepEqual(parsed.values, { mode: expected }, input)
  }

  // 不带参数 / status：打开提示/选项行，不切换档位。
  for (const input of ['mesh.select-mode', 'msm', 'mesh.select-mode status']) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'option', input)
    assert.equal(parsed.family, 'mesh.select-mode', input)
    assert.equal(parsed.action, 'prompt', input)
    assert.deepEqual(parsed.values, {}, input)
  }

  const unknown = parse('mesh.select-mode box')
  assert.equal(unknown.kind, 'invalid')
  assert.match(unknown.message, /没有选项/)
  assert.match(unknown.hint, /mesh\.select-mode vertex\|edge\|face/)

  assert.equal(commandFamilyOf('mesh.select-mode'), 'mesh.select-mode')
  assert.equal(commandFamilyOf('msm'), 'mesh.select-mode')
  assert.match(formatOptionFamilyHelp('msm'), /网格子对象模式/)
  assert.match(formatOptionsIndex(), /mesh\.select-mode vertex\|edge\|face/)
})

test('M1 网格编辑命令族：预览/应用/取消与角度/边/上限参数', () => {
  // 六个命令族的单动作（不带参数 = 预览/只读提取）。
  for (const [input, family, action] of [
    ['mesh.weld', 'mesh.weld', 'preview'],
    ['weld', 'mesh.weld', 'preview'],
    ['mesh.unweld', 'mesh.unweld', 'preview'],
    ['unweld', 'mesh.unweld', 'preview'],
    ['mesh.cleanup', 'mesh.cleanup', 'preview'],
    ['cleanup', 'mesh.cleanup', 'preview'],
    ['mesh.normals', 'mesh.normals', 'preview'],
    ['normals', 'mesh.normals', 'preview'],
    ['mesh.fillholes', 'mesh.fillholes', 'preview'],
    ['fillholes', 'mesh.fillholes', 'preview'],
    ['mesh.boundary', 'mesh.boundary', 'boundary'],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'option', input)
    assert.equal(parsed.family, family, input)
    assert.equal(parsed.action, action, input)
  }

  for (const [input, family, action, values] of [
    ['mesh.weld apply', 'mesh.weld', 'apply', {}],
    ['weld cancel', 'mesh.weld', 'cancel', {}],
    ['mesh.weld angle 30', 'mesh.weld', 'angle', { angleDeg: 30 }],
    ['weld a 180', 'mesh.weld', 'angle', { angleDeg: 180 }],
    ['mesh.unweld edges', 'mesh.unweld', 'edges', {}],
    ['unweld angle 60', 'mesh.unweld', 'angle', { angleDeg: 60 }],
    ['mesh.cleanup apply', 'mesh.cleanup', 'apply', {}],
    ['mesh.normals unify', 'mesh.normals', 'unify', {}],
    ['normals flip', 'mesh.normals', 'flip', {}],
    ['mesh.fillholes max 32', 'mesh.fillholes', 'max', { maxBoundaryEdges: 32 }],
    ['fillholes m 8', 'mesh.fillholes', 'max', { maxBoundaryEdges: 8 }],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'option', input)
    assert.equal(parsed.family, family, input)
    assert.equal(parsed.action, action, input)
    assert.deepEqual(parsed.values, values, input)
  }

  // 非法角度/上限/未知选项：invalid + usage，且不执行。
  for (const [input, pattern] of [
    ['mesh.weld angle 0', /0–180/],
    ['mesh.weld angle 181', /0–180/],
    ['mesh.weld angle abc', /不是有效数字/],
    ['mesh.fillholes max 2', /3–4096/],
    ['mesh.fillholes max 3.5', /3–4096/],
    ['mesh.weld preview extra', /不接受参数/],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'invalid', input)
    assert.match(parsed.message, pattern, input)
  }

  // 帮助：?mesh.weld 列出用法与全部选项；? 索引里出现六条命令族。
  const help = formatOptionFamilyHelp('mesh.weld')
  assert.match(help, /mesh\.weld \[prompt\|preview\|apply\|cancel\|angle/)
  assert.match(help, /焊接角度/)
  const index = formatOptionsIndex()
  for (const usage of [
    'mesh.weld [prompt|preview|apply|cancel|angle',
    'mesh.unweld [prompt|preview|apply|cancel|angle',
    'mesh.cleanup [preview|apply|cancel]',
    'mesh.normals [preview|apply|cancel|unify|flip]',
    'mesh.fillholes [prompt|preview|apply|cancel|max',
    'mesh.boundary',
  ]) {
    assert.ok(index.includes(usage), usage)
  }
})

test('M2 网格减面/平滑/重建命令族：参数解析、互斥与非法值', () => {
  for (const [input, family, action, values] of [
    ['mesh.reduce', 'mesh.reduce', 'preview', {}],
    ['reduce', 'mesh.reduce', 'preview', {}],
    ['mesh.reduce ratio 0.5', 'mesh.reduce', 'ratio', { targetRatio: 0.5 }],
    ['mesh.reduce r 0.25', 'mesh.reduce', 'ratio', { targetRatio: 0.25 }],
    ['mesh.reduce faces 200', 'mesh.reduce', 'faces', { targetTriangleCount: 200 }],
    ['mesh.reduce apply', 'mesh.reduce', 'apply', {}],
    ['mesh.smooth', 'mesh.smooth', 'preview', {}],
    ['smooth', 'mesh.smooth', 'preview', {}],
    ['mesh.smooth taubin', 'mesh.smooth', 'taubin', {}],
    ['smooth t', 'mesh.smooth', 'taubin', {}],
    ['mesh.smooth laplacian', 'mesh.smooth', 'laplacian', {}],
    ['mesh.smooth iterations 20', 'mesh.smooth', 'iterations', { iterations: 20 }],
    ['mesh.smooth factor 0.4', 'mesh.smooth', 'factor', { factor: 0.4 }],
    ['mesh.smooth boundary off', 'mesh.smooth', 'boundary', { preserveBoundary: false }],
    ['mesh.smooth features off', 'mesh.smooth', 'features', { preserveFeatures: false }],
    ['mesh.rebuild', 'mesh.rebuild', 'preview', {}],
    ['rebuild', 'mesh.rebuild', 'preview', {}],
    ['mesh.rebuild length 0.25', 'mesh.rebuild', 'length', { targetEdgeLength: 0.25 }],
    ['mesh.rebuild faces 500', 'mesh.rebuild', 'faces', { targetTriangleCount: 500 }],
    ['mesh.rebuild iterations 5', 'mesh.rebuild', 'iterations', { iterations: 5 }],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'option', input)
    assert.equal(parsed.family, family, input)
    assert.equal(parsed.action, action, input)
    assert.deepEqual(parsed.values, values, input)
  }

  for (const [input, pattern] of [
    ['mesh.reduce ratio 0', /0,1/],
    ['mesh.reduce ratio 1.5', /0,1/],
    ['mesh.reduce ratio abc', /不是有效数字/],
    ['mesh.reduce faces 0', /目标面数/],
    ['mesh.reduce faces 2.5', /目标面数/],
    ['mesh.smooth iterations 0', /1–100/],
    ['mesh.smooth iterations 101', /1–100/],
    ['mesh.smooth factor 2', /0,1/],
    ['mesh.smooth boundary maybe', /on 或 off/],
    ['mesh.smooth features maybe', /on 或 off/],
    ['mesh.rebuild length 0', /大于 0/],
    ['mesh.rebuild length abc', /不是有效数字/],
    ['mesh.rebuild faces -1', /目标面数/],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'invalid', input)
    assert.match(parsed.message, pattern, input)
  }

  // 帮助：新族出现在索引与单独帮助里。
  const index = formatOptionsIndex()
  for (const usage of [
    'mesh.reduce [prompt|preview|apply|cancel|ratio',
    'mesh.smooth [preview|apply|cancel|laplacian',
    'mesh.rebuild [prompt|preview|apply|cancel|length',
  ]) {
    assert.ok(index.includes(usage), usage)
  }
  assert.match(formatOptionFamilyHelp('mesh.smooth'), /Taubin/)
  assert.match(formatOptionFamilyHelp('reduce'), /mesh\.reduce/)
})

test('M3 网格切割/修剪/合并/边线命令族：参数解析与非法值', () => {
  for (const [input, family, action, values] of [
    ['mesh.boolean', 'mesh.boolean', 'preview', {}],
    ['meshbool', 'mesh.boolean', 'preview', {}],
    ['mesh.boolean union', 'mesh.boolean', 'union', {}],
    ['mesh.boolean difference', 'mesh.boolean', 'difference', {}],
    ['mesh.boolean intersection', 'mesh.boolean', 'intersection', {}],
    ['mesh.boolean apply', 'mesh.boolean', 'apply', {}],
    ['mesh.split', 'mesh.split', 'preview', {}],
    ['split', 'mesh.split', 'preview', {}],
    ['mesh.split offset 0.5', 'mesh.split', 'offset', { offset: 0.5 }],
    ['mesh.split offset -0.25', 'mesh.split', 'offset', { offset: -0.25 }],
    ['mesh.split cap on', 'mesh.split', 'cap', { cap: true }],
    ['mesh.split cap off', 'mesh.split', 'cap', { cap: false }],
    ['mesh.split apply', 'mesh.split', 'apply', {}],
    ['mesh.trim', 'mesh.trim', 'preview', {}],
    ['trim', 'mesh.trim', 'preview', {}],
    ['mesh.trim plane', 'mesh.trim', 'plane', {}],
    ['mesh.trim boundary', 'mesh.trim', 'boundary', {}],
    ['mesh.trim b', 'mesh.trim', 'boundary', {}],
    ['mesh.trim positive', 'mesh.trim', 'positive', {}],
    ['mesh.trim negative', 'mesh.trim', 'negative', {}],
    ['mesh.trim inside', 'mesh.trim', 'inside', {}],
    ['mesh.trim outside', 'mesh.trim', 'outside', {}],
    ['mesh.trim offset 1.5', 'mesh.trim', 'offset', { offset: 1.5 }],
    ['mesh.trim cap on', 'mesh.trim', 'cap', { cap: true }],
    ['mesh.join', 'mesh.join', 'preview', {}],
    ['join', 'mesh.join', 'preview', {}],
    ['mesh.join tolerance 0.01', 'mesh.join', 'tolerance', { tolerance: 0.01 }],
    ['mesh.join t 0', 'mesh.join', 'tolerance', { tolerance: 0 }],
    ['mesh.extractedges', 'mesh.extractedges', 'extract', {}],
    ['extractedges', 'mesh.extractedges', 'extract', {}],
    ['mesh.extractedges boundary', 'mesh.extractedges', 'boundary', {}],
    ['mesh.extractedges feature', 'mesh.extractedges', 'feature', {}],
    ['mesh.extractedges angle 45', 'mesh.extractedges', 'angle', { angleDeg: 45 }],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'option', input)
    assert.equal(parsed.family, family, input)
    assert.equal(parsed.action, action, input)
    assert.deepEqual(parsed.values, values, input)
  }

  for (const [input, pattern] of [
    ['mesh.split offset abc', /不是有效数字/],
    ['mesh.split cap maybe', /on 或 off/],
    ['mesh.trim offset abc', /不是有效数字/],
    ['mesh.join tolerance -1', /非负数/],
    ['mesh.join tolerance abc', /不是有效数字/],
    ['mesh.extractedges angle 0', /0–180/],
    ['mesh.extractedges angle 181', /0–180/],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'invalid', input)
    assert.match(parsed.message, pattern, input)
  }

  const index = formatOptionsIndex()
  for (const usage of [
    'mesh.boolean [prompt|union|difference|intersection|preview',
    'mesh.split [preview|apply|cancel|offset',
    'mesh.trim [preview|apply|cancel|plane',
    'mesh.join [preview|apply|cancel|tolerance',
    'mesh.extractedges [boundary|feature|angle',
  ]) {
    assert.ok(index.includes(usage), usage)
  }
  assert.match(formatOptionFamilyHelp('mesh.trim'), /按边界修剪/)
  assert.match(formatOptionFamilyHelp('split'), /mesh\.split/)
})

test('M5/P253 只读分析族：曲率/拔模/统计/边/显示开关解析', () => {
  for (const [input, family, action, values] of [
    ['mesh.curvature', 'mesh.curvature', 'gaussian', {}],
    ['curvature mean', 'mesh.curvature', 'mean', {}],
    ['mesh.curvature off', 'mesh.curvature', 'off', {}],
    ['mesh.draft', 'mesh.draft', 'z', {}],
    ['draft -x', 'mesh.draft', '-x', {}],
    ['mesh.draft -y', 'mesh.draft', '-y', {}],
    ['mesh.draft off', 'mesh.draft', 'off', {}],
    ['mesh.stats', 'mesh.stats', 'run', {}],
    ['mesh.stats inertia off', 'mesh.stats', 'inertia', { includeInertia: false }],
    ['mesh.stats inertia on', 'mesh.stats', 'inertia', { includeInertia: true }],
    ['mesh.analysis', 'mesh.analysis', 'edges', {}],
    ['mesh.analysis boundary', 'mesh.analysis', 'boundary', {}],
    ['mesh.analysis nonmanifold', 'mesh.analysis', 'nonmanifold', {}],
    ['mesh.analysis off', 'mesh.analysis', 'off', {}],
    ['mesh.display', 'mesh.display', 'status', {}],
    [
      'mesh.display normals on',
      'mesh.display',
      'normals',
      { option: 'normals', enabled: true },
    ],
    [
      'mesh.display backface off',
      'mesh.display',
      'backface',
      { option: 'backface', enabled: false },
    ],
    [
      'mesh.display wireframe on',
      'mesh.display',
      'wireframe',
      { option: 'wireframe', enabled: true },
    ],
    [
      'mesh.display smooth off',
      'mesh.display',
      'smooth',
      { option: 'smooth', enabled: false },
    ],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'option', input)
    assert.equal(parsed.family, family, input)
    assert.equal(parsed.action, action, input)
    assert.deepEqual(parsed.values, values, input)
  }

  for (const [input, pattern] of [
    ['mesh.curvature both', /没有选项/],
    ['mesh.draft tolerance 10', /没有选项/],
    ['mesh.display normals maybe', /on 或 off/],
    ['mesh.stats inertia maybe', /on 或 off/],
  ]) {
    const parsed = parse(input)
    assert.equal(parsed.kind, 'invalid', input)
    assert.match(parsed.message, pattern, input)
  }

  const index = formatOptionsIndex()
  for (const usage of [
    'mesh.curvature [gaussian|mean|off]',
    'mesh.draft [x|y|z|+x|-x|+y|-y|+z|-z|off]',
    'mesh.stats [run|inertia on|off]',
    'mesh.analysis [edges|boundary|nonmanifold|off]',
    'mesh.display [normals|backface|wireframe|smooth on|off]',
  ]) {
    assert.ok(index.includes(usage), usage)
  }
  assert.match(formatOptionFamilyHelp('mesh.curvature'), /离散近似/)
  assert.match(formatOptionFamilyHelp('mesh.display'), /平滑/)
})
