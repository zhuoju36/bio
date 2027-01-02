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
import { t } from './i18n.js'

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
    get title() { return t('cad3d.ribbon.group.cplane') },
    usage: 'cplane world|top|front|right|set|save|manage|list',
    get description() { return t('cad3d.commandoptions.switch-set-save-named-cplanes') },
    aliases: ['cplane', 'cp'],
    single: { kind: 'command', commandId: 'cad3d.cplane.status' },
    options: [
      { name: 'world', get hint() { return t('cad3d.commandoptions.return-to-the-world-xy-plane') }, commandId: 'cad3d.cplane.world' },
      { name: 'top', get hint() { return t('cad3d.commandoptions.top-cplane') }, commandId: 'cad3d.cplane.top' },
      { name: 'front', get hint() { return t('cad3d.commandoptions.front-cplane') }, commandId: 'cad3d.cplane.front' },
      { name: 'right', get hint() { return t('cad3d.commandoptions.right-cplane') }, commandId: 'cad3d.cplane.right' },
      { name: 'set', get hint() { return t('cad3d.commandoptions.set-cplane-by-three-points-pick-origin-x-y') }, commandId: 'cad3d.cplane.set' },
      { name: 'save', get hint() { return t('cad3d.commandoptions.save-the-current-cplane-with-a-name') }, commandId: 'cad3d.cplane.save' },
      { name: 'manage', get hint() { return t('cad3d.commandoptions.manage-saved-cplanes') }, commandId: 'cad3d.cplane.manage' },
      { name: 'list', get hint() { return t('cad3d.commandoptions.list-saved-cplanes') }, commandId: 'cad3d.cplane.list' },
    ],
  },
  snap: {
    get title() { return t('cad3d.ribbon.group.snap') },
    usage: 'snap on|off|oneshot|settings|radius <5-30>',
    get description() { return t('cad3d.commandoptions.object-snapping-endpoint-midpoint-center-etc') },
    aliases: ['snap'],
    single: { kind: 'option', action: 'status' },
    options: [
      { name: 'on', get hint() { return t('cad3d.commandline.turn-snapping-on') }, action: 'on' },
      { name: 'off', get hint() { return t('cad3d.commandoptions.turn-snapping-off') }, action: 'off' },
      { name: 'oneshot', get hint() { return t('cad3d.commandoptions.one-shot-snap-turns-off-after-the-next-pick') }, commandId: 'cad3d.snap.oneshot' },
      { name: 'settings', get hint() { return t('cad3d.commandoptions.open-snap-settings-per-type-toggles') }, commandId: 'cad3d.snap.settings' },
      {
        name: 'radius',
        aliases: ['r'],
        get hint() { return t('cad3d.commandoptions.snap-radius-p0-p1-px', { p0: SNAP_RADIUS_MIN, p1: SNAP_RADIUS_MAX }) },
        parse: parseSnapRadius,
      },
    ],
  },
  zoom: {
    get title() { return t('cad3d.panel.scale') },
    usage: 'zoom extents|e',
    get description() { return t('cad3d.commandoptions.zoom-to-all-visible-objects-rhino-s-zoom-extents') },
    aliases: ['zoom', 'ze'],
    single: { kind: 'command', commandId: 'cad3d.view.zoom-extents' },
    options: [
      { name: 'extents', aliases: ['e'], get hint() { return t('cad3d.commandoptions.zoom-to-all-visible-objects') }, commandId: 'cad3d.view.zoom-extents' },
    ],
  },
  display: {
    get title() { return t('cad3d.commandline.display-mode') },
    usage: 'display shaded|wireframe|ghost',
    get description() { return t('cad3d.commandoptions.shaded-wireframe-ghost-new-objects-inherit-the') },
    aliases: ['display'],
    single: { kind: 'option', action: 'status' },
    options: [
      {
        name: 'shaded',
        get hint() { return t('cad3d.commandoptions.shaded') },
        action: 'mode',
        parse: () => ({ ok: true, values: { mode: 'shaded' } }),
      },
      {
        name: 'wireframe',
        get hint() { return t('cad3d.commandoptions.wireframe') },
        action: 'mode',
        parse: () => ({ ok: true, values: { mode: 'wireframe' } }),
      },
      {
        name: 'ghost',
        get hint() { return t('cad3d.commandoptions.ghost') },
        action: 'mode',
        parse: () => ({ ok: true, values: { mode: 'ghost' } }),
      },
    ],
  },
  section: {
    get title() { return t('cad3d.commandline.section') },
    usage: 'section on|off|offset <m>|flip',
    get description() { return t('cad3d.commandoptions.use-the-current-cplane-as-the-section-plane') },
    aliases: ['section'],
    single: { kind: 'option', action: 'status' },
    options: [
      { name: 'on', get hint() { return t('cad3d.commandoptions.enable-section-keeps-the-current-offset-flip') }, action: 'on' },
      { name: 'off', get hint() { return t('cad3d.commandoptions.disable-section') }, action: 'off' },
      {
        name: 'offset',
        aliases: ['o'],
        get hint() { return t('cad3d.commandoptions.translate-along-the-normal-by-p0-p1-m', { p0: SECTION_OFFSET_LIMIT, p1: SECTION_OFFSET_LIMIT }) },
        action: 'offset',
        parse: parseSectionOffset,
      },
      { name: 'flip', get hint() { return t('cad3d.commandoptions.reverse-the-kept-side-without-moving-the-cut') }, action: 'flip' },
    ],
  },
  layer: {
    get title() { return t('cad3d.panel.layer') },
    usage: 'layer new <name>|current <id|name>|list|delete <id|name>',
    get description() { return t('cad3d.commandoptions.create-switch-list-delete-layers-deletion') },
    aliases: ['layer'],
    single: { kind: 'option', action: 'list' },
    options: [
      { name: 'new', get hint() { return t('cad3d.commandoptions.create-a-layer-quote-names-containing-spaces') }, action: 'new', parse: parseLayerNew },
      {
        name: 'current',
        aliases: ['cur'],
        get hint() { return t('cad3d.commandoptions.make-a-layer-the-current-layer') },
        action: 'current',
        parse: parseLayerTarget,
      },
      { name: 'list', get hint() { return t('cad3d.commandoptions.list-layers-marks-the-current-layer') }, action: 'list' },
      {
        name: 'delete',
        aliases: ['del'],
        get hint() { return t('cad3d.commandoptions.delete-a-layer-opens-the-existing-confirmation') },
        action: 'delete',
        parse: parseLayerTarget,
      },
    ],
  },
  alias: {
    get title() { return t('cad3d.commandline.custom-aliases') },
    usage: 'alias <name> <commandId>|alias del <name>|alias list',
    get description() { return t('cad3d.commandoptions.short-names-stored-on-this-machine-persist') },
    aliases: ['alias'],
    single: { kind: 'option', action: 'list' },
    options: [
      { name: 'list', get hint() { return t('cad3d.commandoptions.list-all-custom-aliases') }, action: 'list' },
      { name: 'del', aliases: ['delete', 'remove'], get hint() { return t('cad3d.commandoptions.delete-a-custom-alias') }, action: 'del', parse: parseAliasName },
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
    get title() { return t('cad3d.commandoptions.mesh-weld') },
    usage: 'mesh.weld [prompt|preview|apply|cancel|angle <0-180>]',
    get description() { return t('cad3d.commandoptions.merge-coincident-vertices-by-angle-180-by') },
    aliases: ['mesh.weld', 'weld'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-result-does-not-write-to-the') }, action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], get hint() { return t('cad3d.commandoptions.interactive-prompts-in-the-command-line-enter') }, action: 'prompt' },      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      {
        name: 'angle',
        aliases: ['a'],
        get hint() { return t('cad3d.commandoptions.weld-angle-0-180-180-merge-all-coincident-points') },
        action: 'angle',
        parse: parseMeshAngleDeg,
      },
    ],
  },
  'mesh.unweld': {
    get title() { return t('cad3d.commandoptions.mesh-unweld') },
    usage: 'mesh.unweld [prompt|preview|apply|cancel|angle <0-180>|edges]',
    get description() { return t('cad3d.commandoptions.split-all-hard-edges-by-dihedral-angle-or-split') },
    aliases: ['mesh.unweld', 'unweld'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-result-does-not-write-to-the') }, action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], get hint() { return t('cad3d.commandoptions.interactive-prompts-in-the-command-line-enter') }, action: 'prompt' },      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      {
        name: 'angle',
        aliases: ['a'],
        get hint() { return t('cad3d.commandoptions.dihedral-angle-threshold-0-180-default-30') },
        action: 'angle',
        parse: parseMeshAngleDeg,
      },
      { name: 'edges', aliases: ['e'], get hint() { return t('cad3d.commandoptions.split-along-the-currently-selected-edges') }, action: 'edges' },
    ],
  },
  'mesh.cleanup': {
    get title() { return t('cad3d.commandoptions.mesh-cleanup') },
    usage: 'mesh.cleanup [preview|apply|cancel]',
    get description() { return t('cad3d.commandoptions.remove-degenerate-duplicate-triangles-and') },
    aliases: ['mesh.cleanup', 'cleanup'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-result-does-not-write-to-the') }, action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], get hint() { return t('cad3d.commandoptions.interactive-prompts-in-the-command-line-enter') }, action: 'prompt' },      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
    ],
  },
  'mesh.normals': {
    get title() { return t('cad3d.commandoptions.mesh-normals') },
    usage: 'mesh.normals [preview|apply|cancel|unify|flip]',
    get description() { return t('cad3d.commandoptions.unify-orientation-by-shared-edges-volume-or') },
    aliases: ['mesh.normals', 'normals'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-orientation-unification-result-does') }, action: 'preview' },
      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      { name: 'unify', get hint() { return t('cad3d.commandoptions.unify-orientation') }, action: 'unify' },
      { name: 'flip', get hint() { return t('cad3d.commandoptions.flip-all') }, action: 'flip' },
    ],
  },
  'mesh.fillholes': {
    get title() { return t('cad3d.commandoptions.mesh-fill-holes') },
    usage: 'mesh.fillholes [prompt|preview|apply|cancel|max <3-4096>]',
    get description() { return t('cad3d.commandoptions.fill-small-boundary-loops-with-center-fans') },
    aliases: ['mesh.fillholes', 'fillholes', 'fill-holes'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-result-does-not-write-to-the') }, action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], get hint() { return t('cad3d.commandoptions.interactive-prompts-in-the-command-line-enter') }, action: 'prompt' },      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      {
        name: 'max',
        aliases: ['m'],
        get hint() { return t('cad3d.commandoptions.maximum-edges-per-boundary-loop-3-4096-default') },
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
    get title() { return t('cad3d.commandoptions.mesh-reduce') },
    usage: 'mesh.reduce [prompt|preview|apply|cancel|ratio <0-1>|faces <n>]',
    get description() { return t('cad3d.commandoptions.reduce-by-ratio-or-target-face-count') },
    aliases: ['mesh.reduce', 'reduce'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-result-does-not-write-to-the') }, action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], get hint() { return t('cad3d.commandoptions.interactive-prompts-in-the-command-line-enter') }, action: 'prompt' },      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      {
        name: 'ratio',
        aliases: ['r'],
        get hint() { return t('cad3d.commandoptions.target-ratio-0-1-0-5-halve') },
        action: 'ratio',
        parse: parseMeshReduceRatio,
      },
      {
        name: 'faces',
        aliases: ['f'],
        get hint() { return t('cad3d.commandoptions.target-triangle-count-positive-integer') },
        action: 'faces',
        parse: parseMeshFaces,
      },
      {
        name: 'percent',
        aliases: ['p'],
        get hint() { return t('cad3d.commandoptions.target-percentage-5-95-50-halve-the-triangle') },
        action: 'percent',
        parse: parseMeshPercent,
      },
    ],
  },
  'mesh.smooth': {
    get title() { return t('cad3d.commandoptions.mesh-smooth') },
    usage:
      'mesh.smooth [preview|apply|cancel|laplacian|taubin|iterations <1-100>|' +
      'factor <0-1>|boundary on|off|features on|off]',
    get description() { return t('cad3d.commandoptions.laplacian-taubin-smoothing-can-pin-boundary-and') },
    aliases: ['mesh.smooth', 'smooth'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-result-does-not-write-to-the') }, action: 'preview' },
      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      { name: 'laplacian', get hint() { return t('cad3d.commandoptions.laplacian-smoothing-default') }, action: 'laplacian' },
      {
        name: 'taubin',
        aliases: ['t'],
        get hint() { return t('cad3d.commandoptions.taubin-smoothing-reduces-shrinkage') },
        action: 'taubin',
      },
      {
        name: 'iterations',
        aliases: ['i'],
        get hint() { return t('cad3d.commandoptions.iteration-count-1-100-default-10') },
        action: 'iterations',
        parse: parseMeshIterations,
      },
      {
        name: 'factor',
        aliases: ['f'],
        get hint() { return t('cad3d.commandoptions.step-size-0-1-default-0-5') },
        action: 'factor',
        parse: parseMeshFactor,
      },
      {
        name: 'boundary',
        aliases: ['b'],
        get hint() { return t('cad3d.commandoptions.pin-the-boundary-boundary-on-off-default-on') },
        action: 'boundary',
        parse: parseMeshBoundarySwitch,
      },
      {
        name: 'features',
        get hint() { return t('cad3d.commandoptions.pin-creases-sharp-corners-features-on-off') },
        action: 'features',
        parse: parseMeshFeatureSwitch,
      },
    ],
  },
  'mesh.rebuild': {
    get title() { return t('cad3d.commandoptions.mesh-rebuild') },
    usage: 'mesh.rebuild [prompt|preview|apply|cancel|length <m>|faces <n>|iterations <1-100>]',
    get description() { return t('cad3d.commandoptions.rebuild-isotropically-at-a-target-edge-length') },
    aliases: ['mesh.rebuild', 'rebuild'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-result-does-not-write-to-the') }, action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], get hint() { return t('cad3d.commandoptions.interactive-prompts-in-the-command-line-enter') }, action: 'prompt' },      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      {
        name: 'length',
        aliases: ['l'],
        get hint() { return t('cad3d.commandoptions.target-edge-length-meters-positive-empty') },
        action: 'length',
        parse: parseMeshLength,
      },
      {
        name: 'faces',
        aliases: ['f'],
        get hint() { return t('cad3d.commandoptions.target-triangle-count-positive-integer') },
        action: 'faces',
        parse: parseMeshFaces,
      },
      {
        name: 'iterations',
        aliases: ['i'],
        get hint() { return t('cad3d.commandoptions.iterations-1-100-default-5') },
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
    get title() { return t('cad3d.dialog.quad-remesh') },
    usage: 'mesh.quadremesh [prompt|preview|apply|cancel|edge <m>|hint <n>]',
    get description() { return t('cad3d.commandoptions.generate-a-quad-dominant-mesh-at-the-target') },
    aliases: ['mesh.quadremesh', 'quadremesh'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-result-and-quality-report-does-not') }, action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], get hint() { return t('cad3d.commandoptions.interactive-prompts-in-the-command-line-enter') }, action: 'prompt' },      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      {
        name: 'edge',
        aliases: ['e', 'length', 'l'],
        get hint() { return t('cad3d.commandoptions.target-edge-length-meters-required') },
        action: 'edge',
        parse: parseMeshQuadEdge,
      },
      {
        name: 'hint',
        aliases: ['h'],
        get hint() { return t('cad3d.commandoptions.target-face-count-hint-for-reference-only-not') },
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
    get title() { return t('cad3d.commandoptions.mesh-repair') },
    usage: 'mesh.repair [preview|apply|cancel|weld on|off|degenerate on|off|normals on|off]',
    get description() { return t('cad3d.commandoptions.weld-duplicate-vertices-remove-degenerate') },
    aliases: ['mesh.repair', 'meshrepair', 'repair'],
    single: { kind: 'option', action: 'prompt' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-repair-result-does-not-write-to-the') }, action: 'preview' },
      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      {
        name: 'weld',
        aliases: ['w'],
        get hint() { return t('cad3d.commandoptions.weld-duplicate-vertices-weld-on-off-default-on') },
        action: 'weld',
        parse: parseMeshRepairSwitch('weld'),
      },
      {
        name: 'degenerate',
        aliases: ['remove-degenerate', 'removedegenerate', 'deg'],
        get hint() { return t('cad3d.commandoptions.remove-degenerate-triangles-degenerate-on-off') },
        action: 'degenerate',
        parse: parseMeshRepairSwitch('removeDegenerate'),
      },
      {
        name: 'normals',
        aliases: ['unify-normals', 'unifynormals', 'n'],
        get hint() { return t('cad3d.commandoptions.unify-orientation-normals-on-off-default-on') },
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
    get title() { return t('cad3d.commandoptions.import-mesh') },
    usage: 'mesh.import [format auto|obj|stl|ply|path <file>]',
    get description() { return t('cad3d.commandoptions.choose-an-obj-stl-ply-file-to-import-as-a-mesh') },
    aliases: ['mesh.import', 'meshimport', 'importmesh'],
    single: { kind: 'option', action: 'prompt' },
    options: [
      {
        name: 'format',
        aliases: ['f'],
        get hint() { return t('cad3d.commandoptions.file-format-format-auto-obj-stl-ply-auto-by') },
        action: 'format',
        parse: parseMeshImportFormat,
      },
      {
        name: 'path',
        aliases: ['file'],
        get hint() { return t('cad3d.commandoptions.the-browser-cannot-read-local-files-by-path-use') },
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
    get title() { return t('cad3d.dialog.export-mesh') },
    usage: 'mesh.export [format obj|stl|ply|path <name>]',
    get description() { return t('cad3d.commandoptions.export-obj-stl-ply-and-download-path-only-takes') },
    aliases: ['mesh.export', 'meshexport', 'exportmesh'],
    single: { kind: 'option', action: 'prompt' },
    options: [
      {
        name: 'format',
        aliases: ['f'],
        get hint() { return t('cad3d.commandoptions.export-format-format-obj-stl-ply-default-obj') },
        action: 'format',
        parse: parseMeshExportFormat,
      },
      {
        name: 'path',
        aliases: ['filename', 'name', 'file'],
        get hint() { return t('cad3d.commandoptions.download-file-name-the-directory-is-chosen-by') },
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
    get title() { return t('cad3d.dialog.mesh-boolean') },
    usage: 'mesh.boolean [prompt|union|difference|intersection|preview|apply|cancel]',
    get description() { return t('cad3d.commandoptions.select-exactly-2-meshes-for-union-difference') },
    aliases: ['mesh.boolean', 'meshbool'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-boolean-result-does-not-write-to') }, action: 'preview' },

{ name: 'prompt', aliases: ['interactive', 'step'], get hint() { return t('cad3d.commandoptions.interactive-prompts-in-the-command-line-enter') }, action: 'prompt' },      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo-inputs-kept') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      { name: 'union', aliases: ['u'], get hint() { return t('cad3d.commandoptions.union') }, action: 'union' },
      { name: 'difference', aliases: ['d'], get hint() { return t('cad3d.commandoptions.difference-a-b') }, action: 'difference' },
      { name: 'intersection', aliases: ['i'], get hint() { return t('cad3d.commandoptions.intersection') }, action: 'intersection' },
      {
        name: 'keep',
        aliases: ['keepinput', 'keep-input'],
        get hint() { return t('cad3d.commandoptions.keep-inputs-keep-on-off-default-on-off-the') },
        action: 'keep',
        parse: parseMeshKeepInput,
      },
    ],
  },
  'mesh.split': {
    get title() { return t('cad3d.commandoptions.mesh-split') },
    usage: 'mesh.split [preview|apply|cancel|offset <m>|cap on|off]',
    get description() { return t('cad3d.commandoptions.split-the-mesh-into-two-by-the-current-cplane') },
    aliases: ['mesh.split', 'split'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-cut-result-does-not-write-to-the') }, action: 'preview' },
      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      {
        name: 'offset',
        aliases: ['o'],
        get hint() { return t('cad3d.commandoptions.offset-along-the-cplane-normal-meters-may-be') },
        action: 'offset',
        parse: parseMeshOffset,
      },
      {
        name: 'cap',
        get hint() { return t('cad3d.commandoptions.cap-the-cut-cap-on-off-default-off') },
        action: 'cap',
        parse: parseMeshCapSwitch,
      },
    ],
  },
  'mesh.trim': {
    get title() { return t('cad3d.commandoptions.mesh-trim') },
    usage:
      'mesh.trim [preview|apply|cancel|plane|boundary|positive|negative|inside|outside|' +
      'offset <m>|cap on|off]',
    get description() { return t('cad3d.commandoptions.keep-one-side-by-the-cplane-or-trim-by-selected') },
    aliases: ['mesh.trim', 'trim'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-trim-result-does-not-write-to-the') }, action: 'preview' },
      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      { name: 'plane', get hint() { return t('cad3d.commandoptions.trim-by-cplane-default') }, action: 'plane' },
      { name: 'boundary', aliases: ['b'], get hint() { return t('cad3d.commandoptions.trim-by-selected-closed-polylines') }, action: 'boundary' },
      { name: 'positive', get hint() { return t('cad3d.commandoptions.plane-mode-keep-the-normal-positive-side') }, action: 'positive' },
      { name: 'negative', get hint() { return t('cad3d.commandoptions.plane-mode-keep-the-normal-negative-side') }, action: 'negative' },
      { name: 'inside', get hint() { return t('cad3d.commandoptions.boundary-mode-keep-inside') }, action: 'inside' },
      { name: 'outside', get hint() { return t('cad3d.commandoptions.boundary-mode-keep-outside') }, action: 'outside' },
      {
        name: 'offset',
        aliases: ['o'],
        get hint() { return t('cad3d.commandoptions.offset-along-the-cplane-normal-meters-may-be') },
        action: 'offset',
        parse: parseMeshOffset,
      },
      {
        name: 'cap',
        get hint() { return t('cad3d.commandoptions.cap-the-plane-cut-cap-on-off-default-off') },
        action: 'cap',
        parse: parseMeshCapSwitch,
      },
    ],
  },
  'mesh.join': {
    get title() { return t('cad3d.commandoptions.mesh-join') },
    usage: 'mesh.join [preview|apply|cancel|tolerance <m>]',
    get description() { return t('cad3d.commandoptions.weld-coincident-vertices-of-the-selected-2') },
    aliases: ['mesh.join', 'join'],
    single: { kind: 'option', action: 'preview' },
    options: [
      { name: 'preview', get hint() { return t('cad3d.commandoptions.preview-the-join-result-does-not-write-to-the') }, action: 'preview' },
      { name: 'apply', get hint() { return t('cad3d.commandoptions.apply-the-current-preview-one-undo') }, action: 'apply' },
      { name: 'cancel', get hint() { return t('cad3d.commandoptions.cancel-preview') }, action: 'cancel' },
      {
        name: 'tolerance',
        aliases: ['t'],
        get hint() { return t('cad3d.commandoptions.weld-tolerance-meters-default-0-merge-only') },
        action: 'tolerance',
        parse: parseMeshTolerance,
      },
    ],
  },
  'mesh.extractedges': {
    get title() { return t('cad3d.commandoptions.mesh-extract-edges') },
    usage: 'mesh.extractedges [boundary|feature|angle <0-180>]',
    get description() { return t('cad3d.commandoptions.extract-boundary-loops-crease-feature-lines-and') },
    aliases: ['mesh.extractedges', 'extractedges', 'extract-edges'],
    single: { kind: 'option', action: 'extract' },
    options: [
      { name: 'boundary', aliases: ['b'], get hint() { return t('cad3d.commandoptions.extract-boundary-edges-default-on') }, action: 'boundary' },
      { name: 'feature', aliases: ['f'], get hint() { return t('cad3d.commandoptions.extract-feature-edges-default-on') }, action: 'feature' },
      {
        name: 'angle',
        aliases: ['a'],
        get hint() { return t('cad3d.commandoptions.feature-angle-threshold-0-180-default-30') },
        action: 'angle',
        parse: parseMeshAngleDeg,
      },
    ],
  },
  'mesh.boundary': {
    get title() { return t('cad3d.commandoptions.mesh-boundary') },
    usage: 'mesh.boundary',
    get description() { return t('cad3d.commandoptions.read-only-extraction-of-boundary-edges-and') },
    aliases: ['mesh.boundary', 'meshedges'],
    single: { kind: 'option', action: 'boundary' },
    options: [{ name: 'boundary', aliases: ['b'], get hint() { return t('cad3d.commandoptions.extract-and-highlight-boundary-edges') }, action: 'boundary' }],
  },
  /**
   * M5/P253：只读分析。与编辑族的关键差别：**不产生新网格、不写文档、不占
   * undo**，命令只刷新覆盖层与面板缓存；`off` 关闭覆盖层。
   */
  'mesh.curvature': {
    get title() { return t('cad3d.commandoptions.mesh-curvature') },
    usage: 'mesh.curvature [gaussian|mean|off]',
    get description() { return t('cad3d.commandoptions.gaussian-mean-curvature-shading-discrete') },
    aliases: ['mesh.curvature', 'curvature', 'curv'],
    single: { kind: 'option', action: 'gaussian' },
    options: [
      { name: 'gaussian', aliases: ['g', t('cad3d.panel.gaussian')], get hint() { return t('cad3d.commandoptions.gaussian-curvature-1-m') }, action: 'gaussian' },
      { name: 'mean', aliases: ['m', t('cad3d.panel.mean')], get hint() { return t('cad3d.commandoptions.mean-curvature-1-m') }, action: 'mean' },
      { name: 'off', get hint() { return t('cad3d.commandoptions.close-the-curvature-overlay-document-unchanged') }, action: 'off' },
    ],
  },
  'mesh.draft': {
    get title() { return t('cad3d.commandoptions.mesh-draft-angle') },
    usage: 'mesh.draft [x|y|z|+x|-x|+y|-y|+z|-z|off]',
    get description() { return t('cad3d.commandoptions.color-triangles-by-pull-direction-red-undercut') },
    aliases: ['mesh.draft', 'draft', 'draftangle'],
    single: { kind: 'option', action: 'z' },
    options: [
      { name: 'z', aliases: ['+z', 'up'], get hint() { return t('cad3d.commandoptions.pull-direction-z-default') }, action: 'z' },
      { name: '-z', aliases: ['down'], get hint() { return t('cad3d.commandoptions.pull-direction-z') }, action: '-z' },
      { name: 'x', aliases: ['+x'], get hint() { return t('cad3d.commandoptions.pull-direction-x') }, action: 'x' },
      { name: '-x', get hint() { return t('cad3d.commandoptions.pull-direction-x-2') }, action: '-x' },
      { name: 'y', aliases: ['+y'], get hint() { return t('cad3d.commandoptions.pull-direction-y') }, action: 'y' },
      { name: '-y', get hint() { return t('cad3d.commandoptions.pull-direction-y-2') }, action: '-y' },
      { name: 'off', get hint() { return t('cad3d.commandoptions.close-the-draft-angle-overlay-document-unchanged') }, action: 'off' },
    ],
  },
  'mesh.stats': {
    get title() { return t('cad3d.panel.mesh-statistics') },
    usage: 'mesh.stats [run|inertia on|off]',
    get description() { return t('cad3d.commandoptions.compute-volume-area-centroid-inertia-in-one') },
    aliases: ['mesh.stats', 'meshstats'],
    single: { kind: 'option', action: 'run' },
    options: [
      { name: 'run', get hint() { return t('cad3d.commandoptions.recompute-statistics-and-write-to-the-panel') }, action: 'run' },
      {
        name: 'inertia',
        aliases: ['i'],
        get hint() { return t('cad3d.commandoptions.include-inertia-inertia-on-off-default-on') },
        action: 'inertia',
        parse: parseMeshInertiaSwitch,
      },
    ],
  },
  'mesh.analysis': {
    get title() { return t('cad3d.commandoptions.mesh-edge-analysis') },
    usage: 'mesh.analysis [edges|boundary|nonmanifold|off]',
    get description() { return t('cad3d.commandoptions.show-boundary-non-manifold-edges-in-the') },
    aliases: ['mesh.analysis', 'meshanalysis'],
    single: { kind: 'option', action: 'edges' },
    options: [
      { name: 'edges', aliases: ['e'], get hint() { return t('cad3d.commandoptions.show-both-boundary-and-non-manifold-edges') }, action: 'edges' },
      { name: 'boundary', aliases: ['b'], get hint() { return t('cad3d.commandoptions.show-boundary-edges-only') }, action: 'boundary' },
      { name: 'nonmanifold', aliases: ['n'], get hint() { return t('cad3d.commandoptions.show-non-manifold-edges-only') }, action: 'nonmanifold' },
      { name: 'off', get hint() { return t('cad3d.commandoptions.close-the-edge-analysis-overlay-document') }, action: 'off' },
    ],
  },
  'mesh.display': {
    get title() { return t('cad3d.commandoptions.mesh-display') },
    usage: 'mesh.display [normals|backface|wireframe|smooth on|off]',
    get description() { return t('cad3d.commandoptions.mesh-display-switches-normals-backfaces') },
    aliases: ['mesh.display', 'meshdisplay'],
    single: { kind: 'option', action: 'status' },
    options: [
      {
        name: 'normals',
        aliases: ['n'],
        get hint() { return t('cad3d.commandoptions.show-vertex-normals-normals-on-off') },
        action: 'normals',
        parse: parseMeshDisplaySwitch('normals'),
      },
      {
        name: 'backface',
        aliases: ['b'],
        get hint() { return t('cad3d.commandoptions.show-backfaces-off-cull-backfaces-backface-on') },
        action: 'backface',
        parse: parseMeshDisplaySwitch('backface'),
      },
      {
        name: 'wireframe',
        aliases: ['w'],
        get hint() { return t('cad3d.commandoptions.mesh-wireframe-overlay-wireframe-on-off') },
        action: 'wireframe',
        parse: parseMeshDisplaySwitch('wireframe'),
      },
      {
        name: 'smooth',
        aliases: ['s'],
        get hint() { return t('cad3d.commandoptions.smooth-shading-off-flat-shading-smooth-on-off') },
        action: 'smooth',
        parse: parseMeshDisplaySwitch('smooth'),
      },
    ],
  },
  'mesh.select-mode': {
    get title() { return t('cad3d.commandoptions.mesh-sub-object-mode') },
    usage: 'mesh.select-mode vertex|edge|face',
    get description() { return t('cad3d.commandoptions.switch-the-mesh-sub-object-pick-type-vertex') },
    aliases: ['mesh.select-mode', 'msm'],
    single: { kind: 'option', action: 'prompt' },
    options: [
      {
        name: 'vertex',
        aliases: ['v', t('cad3d.panel.vertex')],
        get hint() { return t('cad3d.commandoptions.pick-the-nearest-vertex') },
        action: 'select-mode',
        parse: () => ({ ok: true, values: { mode: 'vertex' } }),
      },
      {
        name: 'edge',
        aliases: ['e', t('cad3d.panel.edge')],
        get hint() { return t('cad3d.commandoptions.pick-the-nearest-edge') },
        action: 'select-mode',
        parse: () => ({ ok: true, values: { mode: 'edge' } }),
      },
      {
        name: 'face',
        aliases: ['f', t('cad3d.commandoptions.face')],
        get hint() { return t('cad3d.commandoptions.pick-a-triangle-face-uses-the-p200-path') },
        action: 'select-mode',
        parse: () => ({ ok: true, values: { mode: 'face' } }),
      },
      { name: 'status', aliases: ['s'], get hint() { return t('cad3d.commandoptions.show-the-current-mode-and-open-the-prompt') }, action: 'prompt' },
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
      message: t('cad3d.commandoptions.unclosed-quote-p0-close-it-before-running-e-g', { p0: quote }),
    }
  }
  if (started || current !== '') tokens.push(current)
  return { ok: true, tokens }
}

/* ── 参数解析器 ─────────────────────────────────────────── */

function parseSnapRadius(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.snap-radius-needs-an-integer-p0-p1-px', { p0: SNAP_RADIUS_MIN, p1: SNAP_RADIUS_MAX }) }
  }
  const raw = args[0]
  if (!/^\d+$/.test(raw)) {
    return { ok: false, message: t('cad3d.commandoptions.snap-radius-must-be-an-integer-from-p0-to-p1', { p0: SNAP_RADIUS_MIN, p1: SNAP_RADIUS_MAX, p2: raw }) }
  }
  const value = Number(raw)
  if (value < SNAP_RADIUS_MIN || value > SNAP_RADIUS_MAX) {
    return { ok: false, message: t('cad3d.commandoptions.snap-radius-must-be-between-p0-and-p1-px', { p0: SNAP_RADIUS_MIN, p1: SNAP_RADIUS_MAX, p2: raw }) }
  }
  return { ok: true, values: { radius: value } }
}

function parseSectionOffset(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.section-offset-needs-a-number-meters-e-g') }
  }
  const raw = args[0]
  const value = Number(raw)
  if (raw.trim() === '' || !Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.section-offset-must-be-a-number-received-p0', { p0: raw }) }
  }
  if (Math.abs(value) > SECTION_OFFSET_LIMIT) {
    return {
      ok: false,
      message: t('cad3d.commandoptions.section-offset-must-be-between-p0-and-p1-m', { p0: SECTION_OFFSET_LIMIT, p1: SECTION_OFFSET_LIMIT, p2: raw }),
    }
  }
  return { ok: true, values: { offset: value } }
}

function parseLayerNew(args) {
  if (args.length === 0) {
    return { ok: false, message: t('cad3d.commandoptions.layer-new-needs-a-layer-name-e-g-layer-new') }
  }
  if (args.length > 1) {
    return { ok: false, message: t('cad3d.commandoptions.quote-layer-names-containing-spaces-e-g-layer') }
  }
  const name = args[0].trim()
  if (name === '') return { ok: false, message: t('cad3d.commandoptions.layer-name-cannot-be-empty') }
  return { ok: true, values: { name } }
}

function parseLayerTarget(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.layer-current-delete-needs-a-layer-id-or-name') }
  }
  const target = args[0].trim()
  if (target === '') return { ok: false, message: t('cad3d.commandoptions.layer-id-name-cannot-be-empty') }
  return { ok: true, values: { target } }
}

function parseAliasName(args) {
  if (args.length !== 1) return { ok: false, message: t('cad3d.commandoptions.alias-del-needs-an-alias-e-g-alias-del-myline') }
  const name = args[0].trim()
  if (name === '') return { ok: false, message: t('cad3d.commandoptions.alias-cannot-be-empty') }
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
      return invalid('alias', t('cad3d.commandoptions.alias-list-takes-no-arguments'), t('cad3d.commandoptions.usage-p0', { p0: spec.usage }))
    }
    return { kind: 'option', family: 'alias', action: 'list', values: {} }
  }
  if (verb === 'del' || verb === 'delete' || verb === 'remove') {
    const parsed = parseAliasName(rest.slice(1))
    if (!parsed.ok) return invalid('alias', parsed.message, t('cad3d.commandoptions.usage-p0', { p0: spec.usage }))
    return { kind: 'option', family: 'alias', action: 'del', values: parsed.values }
  }
  if (verb === 'set') {
    if (rest.length !== 3) {
      return invalid('alias', t('cad3d.commandoptions.alias-set-needs-name-commandid'), t('cad3d.commandoptions.usage-p0', { p0: spec.usage }))
    }
    return aliasSetOutcome(rest[1], rest[2])
  }
  if (rest.length !== 2) {
    return invalid(
      'alias',
      t('cad3d.commandoptions.could-not-parse-alias-definition-p0-expected', { p0: rest.join(' ') }),
      t('cad3d.commandoptions.usage-p0', { p0: spec.usage }),
    )
  }
  return aliasSetOutcome(rest[0], rest[1])
}

function aliasSetOutcome(rawName, rawCommandId) {
  const name = rawName.trim()
  const commandId = rawCommandId.trim()
  if (name === '') return invalid('alias', t('cad3d.commandoptions.alias-cannot-be-empty'), t('cad3d.commandoptions.usage-p0', { p0: COMMAND_OPTION_FAMILIES.alias.usage }))
  if (commandId === '') {
    return invalid('alias', t('cad3d.commandoptions.the-alias-must-point-to-a-command-id'), t('cad3d.commandoptions.usage-p0', { p0: COMMAND_OPTION_FAMILIES.alias.usage }))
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
      t('cad3d.commandoptions.p0-has-no-option-p1', { p0: spec.title, p1: rest[0] }),
      t('cad3d.commandoptions.usage-p0-type-p1-to-see-all-options', { p0: spec.usage, p1: family }),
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
      message: t('cad3d.commandoptions.option-p0-takes-no-arguments-received-p1', { p0: option.name, p1: args.join(' ') }),
    }
  }
  if (parsed.ok !== true) {
    return invalid(family, parsed.message, t('cad3d.commandoptions.usage-p0', { p0: spec.usage }))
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
      hint: t('cad3d.commandoptions.command-not-executed-close-the-quotes-and-try'),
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
        message: t('cad3d.commandoptions.command-p0-takes-no-arguments-p1', { p0: first, p1: tokens.slice(1).join(' ') }),
        hint: t('cad3d.commandoptions.for-options-check-command-a-full-command-id'),
      }
    }
    return { kind: 'command', commandId: lowered, viaAlias: false, token: first }
  }
  const commandId = aliases[lowered]
  if (typeof commandId === 'string' && commandId !== '') {
    if (tokens.length > 1) {
      return {
        kind: 'invalid',
        message: t('cad3d.commandoptions.command-p0-takes-no-arguments-p1', { p0: first, p1: tokens.slice(1).join(' ') }),
        hint: t('cad3d.commandoptions.usage-p0-press-enter-to-run-see-for-option', { p0: first }),
      }
    }
    return { kind: 'command', commandId, viaAlias: true, token: first }
  }
  return {
    kind: 'unknown',
    token: first,
    message: t('cad3d.commandoptions.unknown-command-p0', { p0: first }),
    hint: t('cad3d.commandoptions.type-for-all-commands-and-options-you-can-also'),
  }
}

/* ── 网格编辑参数解析（P246/M1） ─────────────────────── */

/** 角度文本 → (0,180] 的有限数；越界/非数字给出可读提示。 */
function parseMeshAngleDeg(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-an-angle-e-g-mesh-weld-angle-30') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.angle-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (value <= 0 || value > 180) {
    return { ok: false, message: t('cad3d.commandoptions.angle-must-be-between-0-and-180-currently-p0', { p0: value }) }
  }
  return { ok: true, values: { angleDeg: value } }
}

/** 减面百分比文本 → 5–95 的有限数（命令行动词 percent）。 */
function parseMeshPercent(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-percentage-e-g-mesh-reduce-percent-50') }
  }
  const text = args[0].trim()
  const value = Number(text.replace(/%$/, ''))
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.percentage-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (value < 5 || value > 95) {
    return { ok: false, message: t('cad3d.commandoptions.percentage-must-be-between-5-and-95-currently-p0', { p0: value }) }
  }
  return { ok: true, values: { percent: value } }
}

/** 布尔 KeepInput 开关：keep on|off（缺省 on = 保留输入）。 */
function parseMeshKeepInput(args) {
  const parsed = parseSwitchValue(args, t('cad3d.commandoptions.keep-inputs'))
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
    return { ok: false, message: t('cad3d.commandoptions.needs-a-format-e-g-mesh-import-format-stl') }
  }
  const text = args[0].trim().toLowerCase()
  if (!['auto', 'obj', 'stl', 'ply'].includes(text)) {
    return { ok: false, message: t('cad3d.commandoptions.format-must-be-auto-obj-stl-ply-currently-p0', { p0: text }) }
  }
  return { ok: true, values: { format: text } }
}

/** 导出格式：obj / stl / ply（大小写不敏感）。 */
function parseMeshExportFormat(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-format-e-g-mesh-export-format-stl') }
  }
  const text = args[0].trim().toLowerCase()
  if (!['obj', 'stl', 'ply'].includes(text)) {
    return { ok: false, message: t('cad3d.commandoptions.format-must-be-obj-stl-ply-currently-p0', { p0: text }) }
  }
  return { ok: true, values: { format: text } }
}

/** 路径/文件名文本：导入会被明确拒绝，导出只取文件名。 */
function parseMeshPath(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-file-name-or-path-quote-values') }
  }
  const text = args[0].trim()
  if (text === '') return { ok: false, message: t('cad3d.dialog.file-name-cannot-be-empty') }
  return { ok: true, values: { path: text } }
}

/** 补洞边界环上限文本 → 3..4096 的整数。 */
function parseMeshFillMax(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-boundary-loop-limit-e-g-mesh-fillholes') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.boundary-loop-limit-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (!Number.isInteger(value) || value < 3 || value > 4096) {
    return { ok: false, message: t('cad3d.commandoptions.boundary-loop-limit-must-be-an-integer-from-3', { p0: value }) }
  }
  return { ok: true, values: { maxBoundaryEdges: value } }
}

/* ── M2 减面/平滑/重建参数解析（P248） ─────────────── */

/** 减面比例文本 → (0,1] 的有限数。 */
function parseMeshReduceRatio(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-ratio-e-g-mesh-reduce-ratio-0-5') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.ratio-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (value <= 0 || value > 1) {
    return { ok: false, message: t('cad3d.commandoptions.ratio-must-be-within-0-1-currently-p0', { p0: value }) }
  }
  return { ok: true, values: { targetRatio: value } }
}

/** 目标三角数文本 → 正整数（≤2,000,000，与内核的安全上限同量级）。 */
function parseMeshFaces(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-target-face-count-e-g-mesh-reduce-faces') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.target-face-count-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (!Number.isInteger(value) || value < 1 || value > 2_000_000) {
    return { ok: false, message: t('cad3d.commandoptions.target-face-count-must-be-an-integer-from-1-to', { p0: value }) }
  }
  return { ok: true, values: { targetTriangleCount: value } }
}

/** 迭代轮数文本 → 1–100 的整数（平滑与重建共用）。 */
function parseMeshIterations(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-an-iteration-count-e-g-mesh-smooth') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.iteration-count-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    return { ok: false, message: t('cad3d.commandoptions.iteration-count-must-be-an-integer-from-1-to', { p0: value }) }
  }
  return { ok: true, values: { iterations: value } }
}

/** 平滑步长文本 → (0,1] 的有限数。 */
function parseMeshFactor(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-step-size-e-g-mesh-smooth-factor-0-4') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.step-size-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (value <= 0 || value > 1) {
    return { ok: false, message: t('cad3d.commandoptions.step-size-must-be-within-0-1-currently-p0', { p0: value }) }
  }
  return { ok: true, values: { factor: value } }
}

/** 重建目标边长文本 → 正数（米）；0/留空视为"自动"由调用方决定。 */
function parseMeshLength(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-target-edge-length-e-g-mesh-rebuild') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.target-edge-length-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (value <= 0) {
    return { ok: false, message: t('cad3d.commandoptions.target-edge-length-must-be-greater-than-0', { p0: value }) }
  }
  return { ok: true, values: { targetEdgeLength: value } }
}

/** 四边重网格目标边长文本 → 正数（必填，不留“自动”）。 */
function parseMeshQuadEdge(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-target-edge-length-e-g-mesh-quadremesh') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.target-edge-length-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (value <= 0) {
    return { ok: false, message: t('cad3d.commandoptions.target-edge-length-must-be-greater-than-0', { p0: value }) }
  }
  return { ok: true, values: { targetEdgeLength: value } }
}

/** 目标面数提示文本 → ≥1 的整数（只用于对照，不是合同）。 */
function parseMeshQuadHint(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-target-face-count-e-g-mesh-quadremesh') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.target-face-count-p0-is-not-a-valid-number', { p0: text }) }
  }
  if (!Number.isInteger(value) || value < 1) {
    return { ok: false, message: t('cad3d.commandoptions.target-face-count-hint-must-be-an-integer-1', { p0: value }) }
  }
  return { ok: true, values: { targetQuadCount: value } }
}

/** on/off 开关文本 → 布尔；只认 on/off/true/false/1/0（大小写不敏感）。 */
function parseSwitchValue(args, label) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.p0-needs-on-or-off-e-g-p1-off', { p0: label, p1: label === t('cad3d.commandoptions.boundary') ? 'boundary' : 'features' }) }
  }
  const text = args[0].trim().toLowerCase()
  if (['on', 'true', '1', 'yes'].includes(text)) return { ok: true, value: true }
  if (['off', 'false', '0', 'no'].includes(text)) return { ok: true, value: false }
  return { ok: false, message: t('cad3d.commandoptions.p0-can-only-be-on-or-off-currently-p1', { p0: label, p1: text }) }
}

function parseMeshBoundarySwitch(args) {
  const parsed = parseSwitchValue(args, t('cad3d.commandoptions.boundary'))
  if (!parsed.ok) return parsed
  return { ok: true, values: { preserveBoundary: parsed.value } }
}

function parseMeshFeatureSwitch(args) {
  const parsed = parseSwitchValue(args, t('cad3d.commandoptions.features'))
  if (!parsed.ok) return parsed
  return { ok: true, values: { preserveFeatures: parsed.value } }
}

/** 统计是否包含惯性矩：inertia on|off。 */
function parseMeshInertiaSwitch(args) {
  const parsed = parseSwitchValue(args, t('cad3d.commandoptions.inertia'))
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
    return { ok: false, message: t('cad3d.commandoptions.needs-an-offset-e-g-mesh-split-offset-0-5') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.offset-p0-is-not-a-valid-number-unit-m', { p0: text }) }
  }
  return { ok: true, values: { offset: value } }
}

/** 切口封口开关：cap on|off。 */
function parseMeshCapSwitch(args) {
  const parsed = parseSwitchValue(args, t('cad3d.commandoptions.cap'))
  if (!parsed.ok) return parsed
  return { ok: true, values: { cap: parsed.value } }
}

/** 合并焊接容差：非负有限数（米）。 */
function parseMeshTolerance(args) {
  if (args.length !== 1) {
    return { ok: false, message: t('cad3d.commandoptions.needs-a-tolerance-e-g-mesh-join-tolerance-0-01') }
  }
  const text = args[0].trim()
  const value = Number(text)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('cad3d.commandoptions.tolerance-p0-is-not-a-valid-number-unit-m', { p0: text }) }
  }
  if (value < 0) {
    return { ok: false, message: t('cad3d.commandoptions.tolerance-must-be-non-negative-currently-p0', { p0: value }) }
  }
  return { ok: true, values: { tolerance: value } }
}

/* ── 帮助文本 ───────────────────────────────────────────── */

/** `?` 的选项索引：每个命令族一行 usage（帮助正文后面是全部命令）。 */
export function formatOptionsIndex() {
  const lines = [t('cad3d.commandoptions.command-options-type-command-for-a-single')]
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
