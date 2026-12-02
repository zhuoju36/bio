/**
 * 命令行**选项/子命令解析**（P199）。
 *
 * 定位：把 `cplane top`、`snap radius 12`、`section offset -1.5` 这类“命令 +
 * 选项”文本解析成 `{kind:'option', family, action, values}`，再由 `index.js`
 * 调用**已有的命令描述符/会话入口**执行——这里不 import DOM、不执行动作、
 * 也不伪造宿主能力。`section` 目前只有对话框，命令行复用对话框同一个
 * `applySectionValues`（不是另造一套剖切状态）。
 *
 * 为什么 token 化要单独一层：图层名/别名可能带引号，`layer new "屋面 层"` 必须
 * 被当成一个参数；同时未闭合引号要给出“补引号”的可操作提示，而不是把残句
 * 当成命令执行。
 *
 * 失败口径：
 *  - `{kind:'invalid'}` = 认得命令，但选项/参数不合法 → 提示用法，**不执行**；
 *  - `{kind:'unknown'}` = 命令本身不认得 → 提示 `?` 与最近候选；
 *  - 两者都带 `hint`，供命令行原样显示。
 */

import { COMMANDLINE_ALIASES } from './geo-commandline.js'
import { SECTION_OFFSET_LIMIT } from './geo-section.js'
import { SNAP_RADIUS_MAX, SNAP_RADIUS_MIN } from './geo-snap.js'

/**
 * 命令族 → 选项表。
 *
 * `commandId` 存在的选项直接走已注册命令（功能区同一个 `run`）；`action`
 * 存在的选项由 index 调会话/状态入口（snap 开关、显示模式、剖切、图层、别名）。
 * `single` 是没有选项时的行为：`cplane`/`zoom` 保持 M7 语义（状态/缩放全图），
 * 其余给出只读状态或列表，避免用户敲一半就报错。
 */
export const COMMAND_OPTION_FAMILIES = Object.freeze({
  cplane: {
    title: '工作平面',
    usage: 'cplane world|top|front|right|set|save|manage|list',
    description: '切换/设置/保存命名工作平面。',
    aliases: ['cplane', 'cp'],
    single: { kind: 'command', commandId: 'cad3d.cplane.status' },
    options: [
      { name: 'world', hint: '回到世界 XY 平面', commandId: 'cad3d.cplane.world' },
      { name: 'top', hint: '俯视工作平面', commandId: 'cad3d.cplane.top' },
      { name: 'front', hint: '前视工作平面', commandId: 'cad3d.cplane.front' },
      { name: 'right', hint: '右视工作平面', commandId: 'cad3d.cplane.right' },
      { name: 'set', hint: '三点设置工作平面（拾取原点/X/Y）', commandId: 'cad3d.cplane.set' },
      { name: 'save', hint: '命名保存当前工作平面', commandId: 'cad3d.cplane.save' },
      { name: 'manage', hint: '管理已保存的工作平面', commandId: 'cad3d.cplane.manage' },
      { name: 'list', hint: '列出已保存的工作平面', commandId: 'cad3d.cplane.list' },
    ],
  },
  snap: {
    title: '捕捉',
    usage: 'snap on|off|oneshot|settings|radius <5-30>',
    description: '端点/中点/中心等对象捕捉与屏幕半径（px）。',
    aliases: ['snap'],
    single: { kind: 'option', action: 'status' },
    options: [
      { name: 'on', hint: '开启捕捉', action: 'on' },
      { name: 'off', hint: '关闭捕捉', action: 'off' },
      { name: 'oneshot', hint: '单次捕捉：下一次拾取后自动关闭', commandId: 'cad3d.snap.oneshot' },
      { name: 'settings', hint: '打开捕捉设置（逐类型开关）', commandId: 'cad3d.snap.settings' },
      {
        name: 'radius',
        aliases: ['r'],
        hint: `捕捉半径 ${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} px`,
        parse: parseSnapRadius,
      },
    ],
  },
  zoom: {
    title: '缩放',
    usage: 'zoom extents|e',
    description: '缩放到全部可见对象（Rhino 的 Zoom Extents）。',
    aliases: ['zoom', 'ze'],
    single: { kind: 'command', commandId: 'cad3d.view.zoom-extents' },
    options: [
      { name: 'extents', aliases: ['e'], hint: '缩放到全部可见对象', commandId: 'cad3d.view.zoom-extents' },
    ],
  },
  display: {
    title: '显示模式',
    usage: 'display shaded|wireframe|ghost',
    description: '着色 / 线框 / 半透明；新对象继承当前模式。',
    aliases: ['display'],
    single: { kind: 'option', action: 'status' },
    options: [
      {
        name: 'shaded',
        hint: '着色',
        action: 'mode',
        parse: () => ({ ok: true, values: { mode: 'shaded' } }),
      },
      {
        name: 'wireframe',
        hint: '线框',
        action: 'mode',
        parse: () => ({ ok: true, values: { mode: 'wireframe' } }),
      },
      {
        name: 'ghost',
        hint: '半透明',
        action: 'mode',
        parse: () => ({ ok: true, values: { mode: 'ghost' } }),
      },
    ],
  },
  section: {
    title: '剖切',
    usage: 'section on|off|offset <m>|flip',
    description: '以当前工作平面为剖切面；offset 平移切口，flip 反转保留侧。',
    aliases: ['section'],
    single: { kind: 'option', action: 'status' },
    options: [
      { name: 'on', hint: '开启剖切（沿用当前 offset/flip）', action: 'on' },
      { name: 'off', hint: '关闭剖切', action: 'off' },
      {
        name: 'offset',
        aliases: ['o'],
        hint: `沿法向平移 −${SECTION_OFFSET_LIMIT}…${SECTION_OFFSET_LIMIT} m`,
        action: 'offset',
        parse: parseSectionOffset,
      },
      { name: 'flip', hint: '反转保留侧（不移动切口）', action: 'flip' },
    ],
  },
  layer: {
    title: '图层',
    usage: 'layer new <name>|current <id|name>|list|delete <id|name>',
    description: '新建/切换/列出/删除图层；删除复用图层面板的确认对话框。',
    aliases: ['layer'],
    single: { kind: 'option', action: 'list' },
    options: [
      { name: 'new', hint: '新建图层（含空格请用引号）', action: 'new', parse: parseLayerNew },
      {
        name: 'current',
        aliases: ['cur'],
        hint: '把某个图层设为当前图层',
        action: 'current',
        parse: parseLayerTarget,
      },
      { name: 'list', hint: '列出图层（* 为当前层）', action: 'list' },
      {
        name: 'delete',
        aliases: ['del'],
        hint: '删除图层（打开既有确认对话框）',
        action: 'delete',
        parse: parseLayerTarget,
      },
    ],
  },
  alias: {
    title: '自定义别名',
    usage: 'alias <name> <commandId>|alias del <name>|alias list',
    description: '本机保存的短名，重启后仍在；不能与内置别名冲突。',
    aliases: ['alias'],
    single: { kind: 'option', action: 'list' },
    options: [
      { name: 'list', hint: '列出全部自定义别名', action: 'list' },
      { name: 'del', aliases: ['delete', 'remove'], hint: '删除一个自定义别名', action: 'del', parse: parseAliasName },
    ],
  },
  /**
   * 网格子对象拾取档位（P240）：顶点 / 边 / 面。
   *
   * 与 `display` 一样是“同一条命令 + 参数”：不带参数显示当前档位并打开 dock
   * 提示/选项行；带参数直接切换并打开子对象模式。M1 的 Weld/清理会复用这条
   * 会话（例如追加 `weld`/`clean` 选项），所以这里不放 Ribbon 按钮。
   */
  /**
   * 网格编辑命令族（P246/M1）：Weld / Unweld / 清理 / 法向 / 补洞 / 边界。
   *
   * 统一的心智是 Rhino 的“先看再定”：不带参数（或 `preview`）先在核心里算
   * 一遍预览，dock 提示行给出统计和可点击参数；`apply` 才写入文档（一条 undo），
   * `cancel` 丢弃预览。参数用动词选项（`angle 30` / `edges` / `max 8`）而不是
   * 位置参数，命令行/short alias 都能稳定解析。
   */
  'mesh.weld': {
    title: '网格焊接',
    usage: 'mesh.weld [prompt|preview|apply|cancel|angle <0-180>]',
    description: '按角度合并重合顶点：默认 180°（全部合并），角度越小越保留硬边。',
    aliases: ['mesh.weld', 'weld'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览结果（不写文档）', action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], hint: '命令行逐步提示（Enter 默认 / Backspace 回退 / Esc 零写入）', action: 'prompt' },      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      {
        name: 'angle',
        aliases: ['a'],
        hint: '焊接角度 0–180°（180=合并全部重合点）',
        action: 'angle',
        parse: parseMeshAngleDeg,
      },
    ],
  },
  'mesh.unweld': {
    title: '网格拆分',
    usage: 'mesh.unweld [prompt|preview|apply|cancel|angle <0-180>|edges]',
    description: '按二面角拆全部硬边，或按当前选中的边拆开。',
    aliases: ['mesh.unweld', 'unweld'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览结果（不写文档）', action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], hint: '命令行逐步提示（Enter 默认 / Backspace 回退 / Esc 零写入）', action: 'prompt' },      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      {
        name: 'angle',
        aliases: ['a'],
        hint: '二面角阈值 0–180°（默认 30°）',
        action: 'angle',
        parse: parseMeshAngleDeg,
      },
      { name: 'edges', aliases: ['e'], hint: '按当前选中的边拆分', action: 'edges' },
    ],
  },
  'mesh.cleanup': {
    title: '网格清理',
    usage: 'mesh.cleanup [preview|apply|cancel]',
    description: '删除退化/重复三角形与孤立顶点，重算法向。',
    aliases: ['mesh.cleanup', 'cleanup'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览结果（不写文档）', action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], hint: '命令行逐步提示（Enter 默认 / Backspace 回退 / Esc 零写入）', action: 'prompt' },      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
    ],
  },
  'mesh.normals': {
    title: '网格法向',
    usage: 'mesh.normals [preview|apply|cancel|unify|flip]',
    description: '统一朝向（按共享边/体积）或整体翻转法向。',
    aliases: ['mesh.normals', 'normals'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览统一朝向的结果（不写文档）', action: 'preview' },
      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      { name: 'unify', hint: '统一朝向', action: 'unify' },
      { name: 'flip', hint: '整体翻转', action: 'flip' },
    ],
  },
  'mesh.fillholes': {
    title: '网格补洞',
    usage: 'mesh.fillholes [prompt|preview|apply|cancel|max <3-4096>]',
    description: '用中心扇形补小边界环；超过上限的洞保持原样并计数。',
    aliases: ['mesh.fillholes', 'fillholes', 'fill-holes'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览结果（不写文档）', action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], hint: '命令行逐步提示（Enter 默认 / Backspace 回退 / Esc 零写入）', action: 'prompt' },      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      {
        name: 'max',
        aliases: ['m'],
        hint: '单个边界环最多边数（3–4096，默认 64）',
        action: 'max',
        parse: parseMeshFillMax,
      },
    ],
  },
  /**
   * M2/P248：减面 / 平滑 / 重建。与 M1 同一心智——不带参数先预览（内核算一遍、
   * 不写文档），dock 提示行给统计与可点击参数；`apply` 才写入（一条 undo）。
   *
   * 为什么不复用功能区的「减面… / 重网格…」对话框：那两条是参数表单（一次
   * 提交即写文档），Rhino 的 ReduceMesh/Smooth/Rebuild 更像命令 + 预览；两条
   * 路径共用同一会话端点与校验口径，不再各写一套参数范围。
   */
  'mesh.reduce': {
    title: '网格减面',
    usage: 'mesh.reduce [prompt|preview|apply|cancel|ratio <0-1>|faces <n>]',
    description: '按比例或目标面数减面（meshoptimizer）；默认减半，先预览再应用。',
    aliases: ['mesh.reduce', 'reduce'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览结果（不写文档）', action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], hint: '命令行逐步提示（Enter 默认 / Backspace 回退 / Esc 零写入）', action: 'prompt' },      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      {
        name: 'ratio',
        aliases: ['r'],
        hint: '目标比例 (0,1]（0.5 = 减半）',
        action: 'ratio',
        parse: parseMeshReduceRatio,
      },
      {
        name: 'faces',
        aliases: ['f'],
        hint: '目标三角数（正整数）',
        action: 'faces',
        parse: parseMeshFaces,
      },
      {
        name: 'percent',
        aliases: ['p'],
        hint: '目标百分比 5–95（50 = 三角数减半）',
        action: 'percent',
        parse: parseMeshPercent,
      },
    ],
  },
  'mesh.smooth': {
    title: '网格平滑',
    usage:
      'mesh.smooth [preview|apply|cancel|laplacian|taubin|iterations <1-100>|' +
      'factor <0-1>|boundary on|off|features on|off]',
    description: 'Laplacian / Taubin 平滑；可钉住边界与折痕特征。先预览再应用。',
    aliases: ['mesh.smooth', 'smooth'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览结果（不写文档）', action: 'preview' },
      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      { name: 'laplacian', hint: 'Laplacian 平滑（默认）', action: 'laplacian' },
      {
        name: 'taubin',
        aliases: ['t'],
        hint: 'Taubin λ/μ 平滑（抑制收缩）',
        action: 'taubin',
      },
      {
        name: 'iterations',
        aliases: ['i'],
        hint: '迭代轮数 1–100（默认 10）',
        action: 'iterations',
        parse: parseMeshIterations,
      },
      {
        name: 'factor',
        aliases: ['f'],
        hint: '步长 (0,1]（默认 0.5）',
        action: 'factor',
        parse: parseMeshFactor,
      },
      {
        name: 'boundary',
        aliases: ['b'],
        hint: '边界是否钉住：boundary on|off（默认 on）',
        action: 'boundary',
        parse: parseMeshBoundarySwitch,
      },
      {
        name: 'features',
        hint: '折痕/尖角是否钉住：features on|off（默认 on）',
        action: 'features',
        parse: parseMeshFeatureSwitch,
      },
    ],
  },
  'mesh.rebuild': {
    title: '网格重建',
    usage: 'mesh.rebuild [prompt|preview|apply|cancel|length <m>|faces <n>|iterations <1-100>]',
    description: '按目标边长或目标面数各向同性重建（复用重网格）；先预览再应用。',
    aliases: ['mesh.rebuild', 'rebuild'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览结果（不写文档）', action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], hint: '命令行逐步提示（Enter 默认 / Backspace 回退 / Esc 零写入）', action: 'prompt' },      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      {
        name: 'length',
        aliases: ['l'],
        hint: '目标边长（米，正数；留空 = 当前平均边长）',
        action: 'length',
        parse: parseMeshLength,
      },
      {
        name: 'faces',
        aliases: ['f'],
        hint: '目标三角数（正整数）',
        action: 'faces',
        parse: parseMeshFaces,
      },
      {
        name: 'iterations',
        aliases: ['i'],
        hint: '迭代次数 1–100（默认 5）',
        action: 'iterations',
        parse: parseMeshIterations,
      },
    ],
  },
  /**
   * P288/M4c：四边重网格（AutoRemesher wasm）。契约是目标边长；目标面数
   * 只是对照提示，不参与规划。同样走「预览 → 应用」通道。
   */
  'mesh.quadremesh': {
    title: '四边重网格',
    usage: 'mesh.quadremesh [prompt|preview|apply|cancel|edge <m>|hint <n>]',
    description: '按目标边长生成 quad-dominant 网格（保留 3–6 边面）；先预览质量报告再应用。',
    aliases: ['mesh.quadremesh', 'quadremesh'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览结果与质量报告（不写文档）', action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], hint: '命令行逐步提示（Enter 默认 / Backspace 回退 / Esc 零写入）', action: 'prompt' },      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      {
        name: 'edge',
        aliases: ['e', 'length', 'l'],
        hint: '目标边长（米，必填）',
        action: 'edge',
        parse: parseMeshQuadEdge,
      },
      {
        name: 'hint',
        aliases: ['h'],
        hint: '目标面数提示（只用于对照，不承诺）',
        action: 'hint',
        parse: parseMeshQuadHint,
      },
    ],
  },
  /**
   * P297：修复网格。三个开关各对应一条真实内核端点：全开走内核 `repair`
   * 固定流水线，只选其中几项时按 焊接 → 去退化 → 统一朝向 串接。
   * 参数用 `weld on|off` / `degenerate on|off` / `normals on|off` 的显式写法。
   */
  'mesh.repair': {
    title: '网格修复',
    usage: 'mesh.repair [preview|apply|cancel|weld on|off|degenerate on|off|normals on|off]',
    description: '焊接重复顶点 / 删除退化三角 / 统一朝向；三个开关对应真实内核端点。',
    aliases: ['mesh.repair', 'meshrepair', 'repair'],
    single: { kind: 'option', action: 'prompt' },
    options: [
      { name: 'preview', hint: '预览修复结果（不写文档）', action: 'preview' },
      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      {
        name: 'weld',
        aliases: ['w'],
        hint: '焊接重复顶点：weld on|off（默认 on）',
        action: 'weld',
        parse: parseMeshRepairSwitch('weld'),
      },
      {
        name: 'degenerate',
        aliases: ['remove-degenerate', 'removedegenerate', 'deg'],
        hint: '删除退化三角：degenerate on|off（默认 on）',
        action: 'degenerate',
        parse: parseMeshRepairSwitch('removeDegenerate'),
      },
      {
        name: 'normals',
        aliases: ['unify-normals', 'unifynormals', 'n'],
        hint: '统一朝向：normals on|off（默认 on）',
        action: 'normals',
        parse: parseMeshRepairSwitch('unifyNormals'),
      },
    ],
  },
  /**
   * P297：网格导入。浏览器不能按本地路径读文件，`path` 选项会明确拒绝并
   * 指向文件选择；`format` 用来校验选中文件的扩展名（auto = 按扩展名）。
   */
  'mesh.import': {
    title: '导入网格',
    usage: 'mesh.import [format auto|obj|stl|ply|path <file>]',
    description: '选择 .obj / .stl / .ply 文件导入为网格文档对象（一条 undo）。',
    aliases: ['mesh.import', 'meshimport', 'importmesh'],
    single: { kind: 'option', action: 'prompt' },
    options: [
      {
        name: 'format',
        aliases: ['f'],
        hint: '文件格式：format auto|obj|stl|ply（auto = 按扩展名）',
        action: 'format',
        parse: parseMeshImportFormat,
      },
      {
        name: 'path',
        aliases: ['file'],
        hint: '浏览器不能按路径读本地文件；请用文件选择',
        action: 'path',
        parse: parseMeshPath,
      },
    ],
  },
  /**
   * P297：网格导出。`path` 只作为**下载文件名**（目录由浏览器决定），
   * 不会写到任意本地路径——工具不伪造能力。
   */
  'mesh.export': {
    title: '导出网格',
    usage: 'mesh.export [format obj|stl|ply|path <name>]',
    description: '导出 OBJ / STL / PLY 并下载；path 只取文件名。',
    aliases: ['mesh.export', 'meshexport', 'exportmesh'],
    single: { kind: 'option', action: 'prompt' },
    options: [
      {
        name: 'format',
        aliases: ['f'],
        hint: '导出格式：format obj|stl|ply（默认 obj）',
        action: 'format',
        parse: parseMeshExportFormat,
      },
      {
        name: 'path',
        aliases: ['filename', 'name', 'file'],
        hint: '下载文件名（目录由浏览器决定）',
        action: 'path',
        parse: parseMeshPath,
      },
    ],
  },
  /**
   * M3/P250：切割 / 修剪 / 合并 / 边线。切割与修剪用当前工作平面（+offset）
   * 构造切平面，与「修剪曲面」同一心智；合并把输入网格替换成一条结果。
   */
  'mesh.boolean': {
    title: '网格布尔',
    usage: 'mesh.boolean [prompt|union|difference|intersection|preview|apply|cancel]',
    description: '恰选 2 个网格做并/差/交；输入对象保留，先预览再创建结果（一条 undo）。',
    aliases: ['mesh.boolean', 'meshbool'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览布尔结果（不写文档）', action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], hint: '命令行逐步提示（Enter 默认 / Backspace 回退 / Esc 零写入）', action: 'prompt' },      { name: 'apply', hint: '应用当前预览（一条 undo，输入保留）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      { name: 'union', aliases: ['u'], hint: '并集', action: 'union' },
      { name: 'difference', aliases: ['d'], hint: '差集（a − b）', action: 'difference' },
      { name: 'intersection', aliases: ['i'], hint: '交集', action: 'intersection' },
      {
        name: 'keep',
        aliases: ['keepinput', 'keep-input'],
        hint: '保留输入：keep on|off（缺省 on；off = 结果替换两个输入）',
        action: 'keep',
        parse: parseMeshKeepInput,
      },
    ],
  },
  'mesh.split': {
    title: '网格分割',
    usage: 'mesh.split [preview|apply|cancel|offset <m>|cap on|off]',
    description: '按当前工作平面（+偏移）把网格切成两份；先预览再应用（一条 undo）。',
    aliases: ['mesh.split', 'split'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览切割结果（不写文档）', action: 'preview' },
      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      {
        name: 'offset',
        aliases: ['o'],
        hint: '沿工作平面法向的偏移（米，可为负）',
        action: 'offset',
        parse: parseMeshOffset,
      },
      {
        name: 'cap',
        hint: '切口是否封口：cap on|off（默认 off）',
        action: 'cap',
        parse: parseMeshCapSwitch,
      },
    ],
  },
  'mesh.trim': {
    title: '网格修剪',
    usage:
      'mesh.trim [preview|apply|cancel|plane|boundary|positive|negative|inside|outside|' +
      'offset <m>|cap on|off]',
    description: '按工作平面保留一侧，或用选中闭合多段线按边界修剪；先预览再应用。',
    aliases: ['mesh.trim', 'trim'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览修剪结果（不写文档）', action: 'preview' },
      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      { name: 'plane', hint: '按工作平面修剪（默认）', action: 'plane' },
      { name: 'boundary', aliases: ['b'], hint: '按选中闭合多段线修剪', action: 'boundary' },
      { name: 'positive', hint: '平面模式保留法线正向', action: 'positive' },
      { name: 'negative', hint: '平面模式保留法线反向', action: 'negative' },
      { name: 'inside', hint: '边界模式保留内部', action: 'inside' },
      { name: 'outside', hint: '边界模式保留外部', action: 'outside' },
      {
        name: 'offset',
        aliases: ['o'],
        hint: '沿工作平面法向的偏移（米，可为负）',
        action: 'offset',
        parse: parseMeshOffset,
      },
      {
        name: 'cap',
        hint: '平面模式切口是否封口：cap on|off（默认 off）',
        action: 'cap',
        parse: parseMeshCapSwitch,
      },
    ],
  },
  'mesh.join': {
    title: '网格合并',
    usage: 'mesh.join [preview|apply|cancel|tolerance <m>]',
    description: '把选中的 ≥2 个网格焊接重合顶点后合成 1 个网格；输入被替换（一条 undo）。',
    aliases: ['mesh.join', 'join'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', hint: '预览合并结果（不写文档）', action: 'preview' },
      { name: 'apply', hint: '应用当前预览（一条 undo）', action: 'apply' },
      { name: 'cancel', hint: '取消预览', action: 'cancel' },
      {
        name: 'tolerance',
        aliases: ['t'],
        hint: '焊接容差（米，默认 0 = 只合并完全重合点）',
        action: 'tolerance',
        parse: parseMeshTolerance,
      },
    ],
  },
  'mesh.extractedges': {
    title: '网格提取边线',
    usage: 'mesh.extractedges [boundary|feature|angle <0-180>]',
    description: '提取边界环/折痕特征线并创建多段线对象（一条 undo）。',
    aliases: ['mesh.extractedges', 'extractedges', 'extract-edges'],
    single: { kind: 'option', action: 'extract' },
    options: [
      { name: 'boundary', aliases: ['b'], hint: '提取边界边（默认开）', action: 'boundary' },
      { name: 'feature', aliases: ['f'], hint: '提取特征边（默认开）', action: 'feature' },
      {
        name: 'angle',
        aliases: ['a'],
        hint: '特征角阈值 0–180°（默认 30°）',
        action: 'angle',
        parse: parseMeshAngleDeg,
      },
    ],
  },
  'mesh.boundary': {
    title: '网格边界',
    usage: 'mesh.boundary',
    description: '只读提取边界边与边界环，并在视口高亮（不改几何）。',
    aliases: ['mesh.boundary', 'meshedges'],
    single: { kind: 'option', action: 'boundary' },
    options: [{ name: 'boundary', aliases: ['b'], hint: '提取并高亮边界边', action: 'boundary' }],
  },
  /**
   * M5/P253：只读分析。与编辑族的关键差别：**不产生新网格、不写文档、不占
   * undo**，命令只刷新覆盖层与面板缓存；`off` 关闭覆盖层。
   */
  'mesh.curvature': {
    title: '网格曲率',
    usage: 'mesh.curvature [gaussian|mean|off]',
    description: '高斯/平均曲率着色（离散近似，只读）；off 关闭覆盖层。',
    aliases: ['mesh.curvature', 'curvature', 'curv'],
    single: { kind: 'option', action: 'gaussian' },
    options: [
      { name: 'gaussian', aliases: ['g', '高斯'], hint: '高斯曲率（1/m²）', action: 'gaussian' },
      { name: 'mean', aliases: ['m', '平均'], hint: '平均曲率（1/m）', action: 'mean' },
      { name: 'off', hint: '关闭曲率覆盖层（文档不变）', action: 'off' },
    ],
  },
  'mesh.draft': {
    title: '网格拔模角',
    usage: 'mesh.draft [x|y|z|+x|-x|+y|-y|+z|-z|off]',
    description: '按拉拔方向给三角面上色：红=倒扣、橙=拔模不足、绿=可脱模（只读）。',
    aliases: ['mesh.draft', 'draft', 'draftangle'],
    single: { kind: 'option', action: 'z' },
    options: [
      { name: 'z', aliases: ['+z', 'up'], hint: '拉拔方向 +Z（默认）', action: 'z' },
      { name: '-z', aliases: ['down'], hint: '拉拔方向 −Z', action: '-z' },
      { name: 'x', aliases: ['+x'], hint: '拉拔方向 +X', action: 'x' },
      { name: '-x', hint: '拉拔方向 −X', action: '-x' },
      { name: 'y', aliases: ['+y'], hint: '拉拔方向 +Y', action: 'y' },
      { name: '-y', hint: '拉拔方向 −Y', action: '-y' },
      { name: 'off', hint: '关闭拔模角覆盖层（文档不变）', action: 'off' },
    ],
  },
  'mesh.stats': {
    title: '网格统计',
    usage: 'mesh.stats [run|inertia on|off]',
    description: '体积/面积/质心/惯性矩一次算清（只读，不写文档）。',
    aliases: ['mesh.stats', 'meshstats'],
    single: { kind: 'option', action: 'run' },
    options: [
      { name: 'run', hint: '重新统计并写进面板/通知', action: 'run' },
      {
        name: 'inertia',
        aliases: ['i'],
        hint: '是否包含惯性矩：inertia on|off（默认 on）',
        action: 'inertia',
        parse: parseMeshInertiaSwitch,
      },
    ],
  },
  'mesh.analysis': {
    title: '网格边分析',
    usage: 'mesh.analysis [edges|boundary|nonmanifold|off]',
    description: '在视口显示边界边/非流形边（只读）；off 关闭覆盖层。',
    aliases: ['mesh.analysis', 'meshanalysis'],
    single: { kind: 'option', action: 'edges' },
    options: [
      { name: 'edges', aliases: ['e'], hint: '同时显示边界边与非流形边', action: 'edges' },
      { name: 'boundary', aliases: ['b'], hint: '只显示边界边', action: 'boundary' },
      { name: 'nonmanifold', aliases: ['n'], hint: '只显示非流形边', action: 'nonmanifold' },
      { name: 'off', hint: '关闭边分析覆盖层（文档不变）', action: 'off' },
    ],
  },
  'mesh.display': {
    title: '网格显示',
    usage: 'mesh.display [normals|backface|wireframe|smooth on|off]',
    description: '网格显示开关：法向、背面、线框、平滑/平面着色（只读，仅影响显示）。',
    aliases: ['mesh.display', 'meshdisplay'],
    single: { kind: 'option', action: 'status' },
    options: [
      {
        name: 'normals',
        aliases: ['n'],
        hint: '显示顶点法向：normals on|off',
        action: 'normals',
        parse: parseMeshDisplaySwitch('normals'),
      },
      {
        name: 'backface',
        aliases: ['b'],
        hint: '显示背面（关=剔除背面）：backface on|off',
        action: 'backface',
        parse: parseMeshDisplaySwitch('backface'),
      },
      {
        name: 'wireframe',
        aliases: ['w'],
        hint: '网格线框叠加：wireframe on|off',
        action: 'wireframe',
        parse: parseMeshDisplaySwitch('wireframe'),
      },
      {
        name: 'smooth',
        aliases: ['s'],
        hint: '平滑着色（关=平面着色）：smooth on|off',
        action: 'smooth',
        parse: parseMeshDisplaySwitch('smooth'),
      },
    ],
  },
  'mesh.select-mode': {
    title: '网格子对象模式',
    usage: 'mesh.select-mode vertex|edge|face',
    description: '切换网格子对象拾取类型（顶点/边/面），并打开子对象选择。',
    aliases: ['mesh.select-mode', 'msm'],
    single: { kind: 'option', action: 'prompt' },
    options: [
      {
        name: 'vertex',
        aliases: ['v', '顶点'],
        hint: '拾取最近顶点',
        action: 'select-mode',
        parse: () => ({ ok: true, values: { mode: 'vertex' } }),
      },
      {
        name: 'edge',
        aliases: ['e', '边'],
        hint: '拾取最近边',
        action: 'select-mode',
        parse: () => ({ ok: true, values: { mode: 'edge' } }),
      },
      {
        name: 'face',
        aliases: ['f', '面'],
        hint: '拾取三角面（沿用 P200 路径）',
        action: 'select-mode',
        parse: () => ({ ok: true, values: { mode: 'face' } }),
      },
      { name: 'status', aliases: ['s'], hint: '显示当前档位并打开提示/选项行', action: 'prompt' },
    ],
  },
})

/** 命令族名称（含别名的 token）→ 族名；不是命令族返回 null。 */
export function commandFamilyOf(token) {
  const name = typeof token === 'string' ? token.trim().toLowerCase() : ''
  if (name === '') return null
  for (const [family, spec] of Object.entries(COMMAND_OPTION_FAMILIES)) {
    if (family === name) return family
    if (Array.isArray(spec.aliases) && spec.aliases.includes(name)) return family
  }
  return null
}

/* ── token 化 ───────────────────────────────────────────── */

/**
 * 把一行输入切成 token：空白分隔，单/双引号包裹的片段允许空格。
 *
 * 未闭合引号返回 `{ok:false, message}`——残句不能被执行，提示用户补齐。
 *
 * @param {unknown} input
 * @returns {{ok:true, tokens:string[]} | {ok:false, message:string}}
 */
export function tokenizeCommandLine(input) {
  const text = typeof input === 'string' ? input : ''
  const tokens = []
  let current = ''
  let started = false
  let quote = null
  for (const char of text) {
    if (quote !== null) {
      if (char === quote) {
        quote = null
        started = true
        continue
      }
      current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started || current !== '') {
        tokens.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
  }
  if (quote !== null) {
    return {
      ok: false,
      message: `引号未闭合（${quote}）；请补齐后再执行，例如 layer new "屋面 层"。`,
    }
  }
  if (started || current !== '') tokens.push(current)
  return { ok: true, tokens }
}

/* ── 参数解析器 ─────────────────────────────────────────── */

function parseSnapRadius(args) {
  if (args.length !== 1) {
    return { ok: false, message: `snap radius 需要一个整数（${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} px）。` }
  }
  const raw = args[0]
  if (!/^\d+$/.test(raw)) {
    return { ok: false, message: `捕捉半径必须是 ${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} 的整数（收到：${raw}）。` }
  }
  const value = Number(raw)
  if (value < SNAP_RADIUS_MIN || value > SNAP_RADIUS_MAX) {
    return { ok: false, message: `捕捉半径必须在 ${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} px 之间（收到：${raw}）。` }
  }
  return { ok: true, values: { radius: value } }
}

function parseSectionOffset(args) {
  if (args.length !== 1) {
    return { ok: false, message: 'section offset 需要一个数字（米），例如 section offset -1.5。' }
  }
  const raw = args[0]
  const value = Number(raw)
  if (raw.trim() === '' || !Number.isFinite(value)) {
    return { ok: false, message: `剖切偏移必须是数字（收到：${raw}）。` }
  }
  if (Math.abs(value) > SECTION_OFFSET_LIMIT) {
    return {
      ok: false,
      message: `剖切偏移必须在 −${SECTION_OFFSET_LIMIT}…${SECTION_OFFSET_LIMIT} m 之间（收到：${raw}）。`,
    }
  }
  return { ok: true, values: { offset: value } }
}

function parseLayerNew(args) {
  if (args.length === 0) {
    return { ok: false, message: 'layer new 需要图层名称，例如 layer new 屋面层。' }
  }
  if (args.length > 1) {
    return { ok: false, message: '图层名称含空格时请用引号，例如 layer new "屋面 层"。' }
  }
  const name = args[0].trim()
  if (name === '') return { ok: false, message: '图层名称不能为空。' }
  return { ok: true, values: { name } }
}

function parseLayerTarget(args) {
  if (args.length !== 1) {
    return { ok: false, message: 'layer current/delete 需要一个图层 id 或名称。' }
  }
  const target = args[0].trim()
  if (target === '') return { ok: false, message: '图层 id/名称不能为空。' }
  return { ok: true, values: { target } }
}

function parseAliasName(args) {
  if (args.length !== 1) return { ok: false, message: 'alias del 需要一个别名，例如 alias del myline。' }
  const name = args[0].trim()
  if (name === '') return { ok: false, message: '别名不能为空。' }
  return { ok: true, values: { name } }
}

/* ── 族解析 ─────────────────────────────────────────────── */

function invalid(family, message, hint) {
  return { kind: 'invalid', family, message, hint }
}

function findOption(spec, verb) {
  return spec.options.find(
    (option) =>
      option.name === verb ||
      (Array.isArray(option.aliases) && option.aliases.includes(verb)),
  )
}

function parseAliasFamily(rest) {
  const spec = COMMAND_OPTION_FAMILIES.alias
  if (rest.length === 0) {
    return { kind: 'option', family: 'alias', action: 'list', values: {} }
  }
  const verb = rest[0].toLowerCase()
  if (verb === 'list') {
    if (rest.length !== 1) {
      return invalid('alias', 'alias list 不接受参数。', `用法：${spec.usage}。`)
    }
    return { kind: 'option', family: 'alias', action: 'list', values: {} }
  }
  if (verb === 'del' || verb === 'delete' || verb === 'remove') {
    const parsed = parseAliasName(rest.slice(1))
    if (!parsed.ok) return invalid('alias', parsed.message, `用法：${spec.usage}。`)
    return { kind: 'option', family: 'alias', action: 'del', values: parsed.values }
  }
  if (verb === 'set') {
    if (rest.length !== 3) {
      return invalid('alias', 'alias set 需要 <name> <commandId>。', `用法：${spec.usage}。`)
    }
    return aliasSetOutcome(rest[1], rest[2])
  }
  if (rest.length !== 2) {
    return invalid(
      'alias',
      `无法解析别名定义「${rest.join(' ')}」；需要 <name> <commandId>，例如 alias myline cad3d.geo.line。`,
      `用法：${spec.usage}。`,
    )
  }
  return aliasSetOutcome(rest[0], rest[1])
}

function aliasSetOutcome(rawName, rawCommandId) {
  const name = rawName.trim()
  const commandId = rawCommandId.trim()
  if (name === '') return invalid('alias', '别名不能为空。', `用法：${COMMAND_OPTION_FAMILIES.alias.usage}。`)
  if (commandId === '') {
    return invalid('alias', '别名必须指向一个命令 id。', `用法：${COMMAND_OPTION_FAMILIES.alias.usage}。`)
  }
  return { kind: 'option', family: 'alias', action: 'set', values: { name, commandId } }
}

function parseFamily(family, rest) {
  const spec = COMMAND_OPTION_FAMILIES[family]
  // alias 的第一个参数是别名本身（`alias myline <id>`），不是固定动词；
  // 先走专用解析，不能按“选项名”找。
  if (family === 'alias') return parseAliasFamily(rest)
  if (rest.length === 0) {
    const single = spec.single
    return { ...single, family, values: {} }
  }
  const verb = rest[0].toLowerCase()
  const option = findOption(spec, verb)
  if (option === undefined) {
    return invalid(
      family,
      `${spec.title}没有选项「${rest[0]}」。`,
      `用法：${spec.usage}。输入 ?${family} 查看全部选项。`,
    )
  }
  const args = rest.slice(1)
  let parsed
  if (typeof option.parse === 'function') {
    parsed = option.parse(args)
  } else if (args.length === 0) {
    parsed = { ok: true, values: {} }
  } else {
    parsed = {
      ok: false,
      message: `选项「${option.name}」不接受参数（收到：${args.join(' ')}）。`,
    }
  }
  if (parsed.ok !== true) {
    return invalid(family, parsed.message, `用法：${spec.usage}。`)
  }
  const outcome = {
    kind: 'option',
    family,
    action: option.action ?? option.name,
    values: parsed.values ?? {},
  }
  if (typeof option.commandId === 'string') outcome.commandId = option.commandId
  return outcome
}

/**
 * 解析一行命令行输入。
 *
 * @param {unknown} input
 * @param {{aliases?: Record<string,string>, tokens?: readonly unknown[]}} [options]
 *   `aliases` 是内置 + 自定义合并后的别名表（默认只用内置）。
 *   `tokens` 是命令服务已经切好的 token（P346）：领域解析直接复用库的
 *   tokenizer（引号/空白规则只有一份），不再自己分词；缺省时退回本文件的
 *   `tokenizeCommandLine`（旧宿主回退路径）。
 * @returns {
 *   | {kind:'empty'}
 *   | {kind:'help', target:string}
 *   | {kind:'command', commandId:string, viaAlias:boolean, token:string}
 *   | {kind:'option', family:string, action:string, values:Record<string,unknown>, commandId?:string}
 *   | {kind:'invalid', family?:string, message:string, hint:string}
 *   | {kind:'unknown', token:string, message:string, hint:string}
 * }
 */
export function parseCommandInput(input, options = {}) {
  const provided =
    options !== null && typeof options === 'object' && Array.isArray(options.tokens)
      ? options.tokens
      : null
  const tokenized =
    provided === null
      ? tokenizeCommandLine(input)
      : {
          ok: true,
          tokens: provided.filter((token) => typeof token === 'string'),
        }
  if (!tokenized.ok) {
    return {
      kind: 'invalid',
      message: tokenized.message,
      hint: '命令未执行；补齐引号后重试。',
    }
  }
  const tokens = tokenized.tokens
  if (tokens.length === 0) return { kind: 'empty' }
  const first = tokens[0]
  const lowered = first.toLowerCase()

  // `?` / `?cplane` / `? cplane`
  if (lowered === '?' || lowered.startsWith('?')) {
    const inline = lowered.startsWith('?') ? first.slice(1).trim() : ''
    const target = [inline, ...tokens.slice(1)].filter((part) => part !== '').join(' ')
    return { kind: 'help', target }
  }

  const family = commandFamilyOf(lowered)
  if (family !== null) return parseFamily(family, tokens.slice(1))

  const aliases =
    options !== null && typeof options === 'object' && options.aliases !== undefined
      ? options.aliases
      : COMMANDLINE_ALIASES

  if (lowered.startsWith('cad3d.')) {
    if (tokens.length > 1) {
      return {
        kind: 'invalid',
        message: `命令「${first}」不接受参数：${tokens.slice(1).join(' ')}。`,
        hint: '需要选项请查 ?<命令>；不带参数的完整命令 id 可直接回车执行。',
      }
    }
    return { kind: 'command', commandId: lowered, viaAlias: false, token: first }
  }
  const commandId = aliases[lowered]
  if (typeof commandId === 'string' && commandId !== '') {
    if (tokens.length > 1) {
      return {
        kind: 'invalid',
        message: `命令「${first}」不接受参数：${tokens.slice(1).join(' ')}。`,
        hint: `用法：${first}（直接回车执行）；选项命令见 ?。`,
      }
    }
    return { kind: 'command', commandId, viaAlias: true, token: first }
  }
  return {
    kind: 'unknown',
    token: first,
    message: `未知命令「${first}」。`,
    hint: '输入 ? 查看全部命令与选项；补全下拉里可直接选。',
  }
}

/* ── 网格编辑参数解析（P246/M1） ─────────────────────── */

/** 角度文本 → (0,180] 的有限数；越界/非数字给出可读提示。 */
function parseMeshAngleDeg(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要角度，例如 mesh.weld angle 30。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `角度「${text}」不是有效数字。` }
  }
  if (value <= 0 || value > 180) {
    return { ok: false, message: `角度必须在 0–180° 之间（当前 ${value}）。` }
  }
  return { ok: true, values: { angleDeg: value } }
}

/** 减面百分比文本 → 5–95 的有限数（命令行动词 percent）。 */
function parseMeshPercent(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要百分比，例如 mesh.reduce percent 50。' }
  }
  const text = args[0].trim()
  const value = Number(text.replace(/%$/, ''))
  if (!Number.isFinite(value)) {
    return { ok: false, message: `百分比「${text}」不是有效数字。` }
  }
  if (value < 5 || value > 95) {
    return { ok: false, message: `百分比必须在 5–95 之间（当前 ${value}）。` }
  }
  return { ok: true, values: { percent: value } }
}

/** 布尔 KeepInput 开关：keep on|off（缺省 on = 保留输入）。 */
function parseMeshKeepInput(args) {
  const parsed = parseSwitchValue(args, '保留输入')
  if (!parsed.ok) return parsed
  return { ok: true, values: { keepInput: parsed.value } }
}

/** 修复开关：weld / degenerate / normals on|off → 一个布尔值。 */
function parseMeshRepairSwitch(key) {
  return (args) => {
    const parsed = parseSwitchValue(args, key)
    if (!parsed.ok) return parsed
    return { ok: true, values: { [key]: parsed.value } }
  }
}

/** 导入格式：auto / obj / stl / ply（大小写不敏感）。 */
function parseMeshImportFormat(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要格式，例如 mesh.import format stl。' }
  }
  const text = args[0].trim().toLowerCase()
  if (!['auto', 'obj', 'stl', 'ply'].includes(text)) {
    return { ok: false, message: `格式只能是 auto / obj / stl / ply（当前「${text}」）。` }
  }
  return { ok: true, values: { format: text } }
}

/** 导出格式：obj / stl / ply（大小写不敏感）。 */
function parseMeshExportFormat(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要格式，例如 mesh.export format stl。' }
  }
  const text = args[0].trim().toLowerCase()
  if (!['obj', 'stl', 'ply'].includes(text)) {
    return { ok: false, message: `格式只能是 obj / stl / ply（当前「${text}」）。` }
  }
  return { ok: true, values: { format: text } }
}

/** 路径/文件名文本：导入会被明确拒绝，导出只取文件名。 */
function parseMeshPath(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要一个文件名或路径（含空格请用引号）。' }
  }
  const text = args[0].trim()
  if (text === '') return { ok: false, message: '文件名不能为空。' }
  return { ok: true, values: { path: text } }
}

/** 补洞边界环上限文本 → 3..4096 的整数。 */
function parseMeshFillMax(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要边界环上限，例如 mesh.fillholes max 32。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `边界环上限「${text}」不是有效数字。` }
  }
  if (!Number.isInteger(value) || value < 3 || value > 4096) {
    return { ok: false, message: `边界环上限必须是 3–4096 的整数（当前 ${value}）。` }
  }
  return { ok: true, values: { maxBoundaryEdges: value } }
}

/* ── M2 减面/平滑/重建参数解析（P248） ─────────────── */

/** 减面比例文本 → (0,1] 的有限数。 */
function parseMeshReduceRatio(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要比例，例如 mesh.reduce ratio 0.5。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `比例「${text}」不是有效数字。` }
  }
  if (value <= 0 || value > 1) {
    return { ok: false, message: `比例必须在 (0,1] 内（当前 ${value}）。` }
  }
  return { ok: true, values: { targetRatio: value } }
}

/** 目标三角数文本 → 正整数（≤2,000,000，与内核的安全上限同量级）。 */
function parseMeshFaces(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要目标面数，例如 mesh.reduce faces 200。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `目标面数「${text}」不是有效数字。` }
  }
  if (!Number.isInteger(value) || value < 1 || value > 2_000_000) {
    return { ok: false, message: `目标面数必须是 1–2000000 的整数（当前 ${value}）。` }
  }
  return { ok: true, values: { targetTriangleCount: value } }
}

/** 迭代轮数文本 → 1–100 的整数（平滑与重建共用）。 */
function parseMeshIterations(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要迭代次数，例如 mesh.smooth iterations 20。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `迭代次数「${text}」不是有效数字。` }
  }
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    return { ok: false, message: `迭代次数必须是 1–100 的整数（当前 ${value}）。` }
  }
  return { ok: true, values: { iterations: value } }
}

/** 平滑步长文本 → (0,1] 的有限数。 */
function parseMeshFactor(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要步长，例如 mesh.smooth factor 0.4。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `步长「${text}」不是有效数字。` }
  }
  if (value <= 0 || value > 1) {
    return { ok: false, message: `步长必须在 (0,1] 内（当前 ${value}）。` }
  }
  return { ok: true, values: { factor: value } }
}

/** 重建目标边长文本 → 正数（米）；0/留空视为"自动"由调用方决定。 */
function parseMeshLength(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要目标边长，例如 mesh.rebuild length 0.25。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `目标边长「${text}」不是有效数字。` }
  }
  if (value <= 0) {
    return { ok: false, message: `目标边长必须大于 0（当前 ${value}）。` }
  }
  return { ok: true, values: { targetEdgeLength: value } }
}

/** 四边重网格目标边长文本 → 正数（必填，不留“自动”）。 */
function parseMeshQuadEdge(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要目标边长，例如 mesh.quadremesh edge 0.05。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `目标边长「${text}」不是有效数字。` }
  }
  if (value <= 0) {
    return { ok: false, message: `目标边长必须大于 0（当前 ${value}）。` }
  }
  return { ok: true, values: { targetEdgeLength: value } }
}

/** 目标面数提示文本 → ≥1 的整数（只用于对照，不是合同）。 */
function parseMeshQuadHint(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要目标面数，例如 mesh.quadremesh hint 1000。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `目标面数「${text}」不是有效数字。` }
  }
  if (!Number.isInteger(value) || value < 1) {
    return { ok: false, message: `目标面数提示必须是 ≥1 的整数（当前 ${value}）。` }
  }
  return { ok: true, values: { targetQuadCount: value } }
}

/** on/off 开关文本 → 布尔；只认 on/off/true/false/1/0（大小写不敏感）。 */
function parseSwitchValue(args, label) {
  if (args.length !== 1) {
    return { ok: false, message: `${label}需要 on 或 off，例如 ${label === '边界' ? 'boundary' : 'features'} off。` }
  }
  const text = args[0].trim().toLowerCase()
  if (['on', 'true', '1', 'yes'].includes(text)) return { ok: true, value: true }
  if (['off', 'false', '0', 'no'].includes(text)) return { ok: true, value: false }
  return { ok: false, message: `${label}只能是 on 或 off（当前「${text}」）。` }
}

function parseMeshBoundarySwitch(args) {
  const parsed = parseSwitchValue(args, '边界')
  if (!parsed.ok) return parsed
  return { ok: true, values: { preserveBoundary: parsed.value } }
}

function parseMeshFeatureSwitch(args) {
  const parsed = parseSwitchValue(args, '特征')
  if (!parsed.ok) return parsed
  return { ok: true, values: { preserveFeatures: parsed.value } }
}

/** 统计是否包含惯性矩：inertia on|off。 */
function parseMeshInertiaSwitch(args) {
  const parsed = parseSwitchValue(args, '惯性矩')
  if (!parsed.ok) return parsed
  return { ok: true, values: { includeInertia: parsed.value } }
}

/** 网格显示开关（normals/backface/wireframe/smooth on|off）→ 通用 name+enabled。 */
function parseMeshDisplaySwitch(name) {
  return (args) => {
    const parsed = parseSwitchValue(args, name)
    if (!parsed.ok) return parsed
    return { ok: true, values: { option: name, enabled: parsed.value } }
  }
}

/** 沿工作平面法向的偏移（米，可为负；有限数）。 */
function parseMeshOffset(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要偏移，例如 mesh.split offset 0.5。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `偏移「${text}」不是有效数字（单位 m）。` }
  }
  return { ok: true, values: { offset: value } }
}

/** 切口封口开关：cap on|off。 */
function parseMeshCapSwitch(args) {
  const parsed = parseSwitchValue(args, '封口')
  if (!parsed.ok) return parsed
  return { ok: true, values: { cap: parsed.value } }
}

/** 合并焊接容差：非负有限数（米）。 */
function parseMeshTolerance(args) {
  if (args.length !== 1) {
    return { ok: false, message: '需要容差，例如 mesh.join tolerance 0.01。' }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `容差「${text}」不是有效数字（单位 m）。` }
  }
  if (value < 0) {
    return { ok: false, message: `容差必须是非负数（当前 ${value}）。` }
  }
  return { ok: true, values: { tolerance: value } }
}

/* ── 帮助文本 ───────────────────────────────────────────── */

/** `?` 的选项索引：每个命令族一行 usage（帮助正文后面是全部命令）。 */
export function formatOptionsIndex() {
  const lines = ['命令选项（输入 ?<命令> 查看单个命令的选项）：']
  for (const spec of Object.values(COMMAND_OPTION_FAMILIES)) {
    lines.push(`  ${spec.usage}  ${spec.title}`)
  }
  return lines.join('\n')
}

/**
 * `?cplane` / `?cp` / `?snap` 的输出：标题 + 用法 + 逐选项说明。
 *
 * @param {unknown} target 命令族名或别名（`cplane` / `cp` / `layer`…）
 * @returns {string} 不是命令族时返回空串（调用方再按普通命令查标题）。
 */
export function formatOptionFamilyHelp(target) {
  const family = commandFamilyOf(target)
  if (family === null) return ''
  const spec = COMMAND_OPTION_FAMILIES[family]
  const labels = spec.options.map((option) =>
    Array.isArray(option.aliases) && option.aliases.length > 0
      ? `${option.name} / ${option.aliases.join(' / ')}`
      : option.name,
  )
  const width = Math.max(0, ...labels.map((label) => label.length))
  const lines = [`${spec.title}（${spec.usage}）`]
  if (typeof spec.description === 'string' && spec.description !== '') {
    lines.push(spec.description)
  }
  spec.options.forEach((option, index) => {
    lines.push(`  ${labels[index].padEnd(width)}  ${option.hint}`)
  })
  return lines.join('\n')
}
