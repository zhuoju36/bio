/**
 * 图纸视口面板（主屏槽位）。
 *
 * 两块：
 *  - 顶部是 **AutoCAD 风格的 ribbon**（标签页 + 分组，分组标题在底部居中）；
 *  - 下方是 Canvas 2D 绘图区（平移/缩放/捕捉/绘制）。
 *
 * 绘图工具与捕捉是**纯逻辑模块**（`tools.js` / `snap.js`），
 * 这里只负责把点击喂进去、把结果画出来。
 */
import { DraftEditor } from './editor.js'
import { arcPolyline, angleInArcRange, normalizeAngle } from './geometry.js'
import { decodeBreak, decodeSplits, encodeEntities } from './parcel.js'
import { createRibbon, RIBBON_STYLES } from './ribbon.js'
import { rectFromPoints, selectInRect, selectionMode } from './selection.js'
import { DEFAULT_SNAP_OPTIONS, resolvePoint } from './snap.js'
import { TOOLS, createToolSession } from './tools.js'

/** 图层配色（按 DXF 颜色索引近似）。 */
const LAYER_COLORS = {
  轴网: '#5f6b78',
  柱: '#ff8080',
  梁: '#4cc2ff',
  标注: '#d8e2ec',
  0: '#8e9aa8',
}
const SELECTED_COLOR = '#ffb454'
const PREVIEW_COLOR = '#4cc2ff'
const SNAP_COLOR = '#7dffa8'
/** 修剪时"将被剪掉的图元"的高亮色 */
const TRIM_COLOR = '#ff8f5a'

function colorOf(layer) {
  return LAYER_COLORS[layer] ?? '#8e9aa8'
}

/** ribbon 的标签页与分组定义。 */
const RIBBON_TABS = [
  {
    id: 'home',
    label: '开始',
    groups: [
      {
        id: 'draw',
        label: '绘制',
        buttons: [
          { id: 'tool:point', label: '点', icon: 'point', hint: '指定点位置' },
          { id: 'tool:line', label: '线段', icon: 'line', hint: '指定起点与终点' },
          { id: 'tool:circle', label: '圆', icon: 'circle', hint: '指定圆心与半径' },
          { id: 'tool:arc', label: '圆弧', icon: 'arc', hint: '起点 → 弧上一点 → 终点' },
          { id: 'tool:rectangle', label: '矩形', icon: 'rectangle', hint: '指定对角两点' },
          { id: 'tool:polyline', label: '多段线', icon: 'polyline', hint: '连续点击，回车结束' },
        ],
      },
      {
        id: 'snap',
        label: '捕捉',
        buttons: [
          { id: 'snap:endpoint', label: '端点', icon: 'snapEndpoint', hint: '捕捉线段端点、顶点', toggle: true },
          { id: 'snap:midpoint', label: '中点', icon: 'snapMidpoint', hint: '捕捉线段与多段线中点', toggle: true },
          { id: 'snap:intersection', label: '交点', icon: 'snapIntersection', hint: '捕捉两图元的交点', toggle: true },
        ],
      },
      {
        id: 'edit',
        label: '编辑',
        buttons: [
          { id: 'tool:select', label: '选择', icon: 'select', hint: '点击或框选图元' },
          { id: 'cmd:delete', label: '删除', icon: 'delete', hint: '删除选中（Delete）' },
          { id: 'cmd:explode', label: '炸开', icon: 'explode', hint: '把选中多段线炸成线段' },
          { id: 'tool:break', label: '打断', icon: 'break', hint: '两点打断：同一点只断不删' },
          { id: 'tool:trim', label: '修剪', icon: 'trim', hint: '点击要删掉的那一段' },
          { id: 'tool:extend', label: '延伸', icon: 'extend', hint: '点靠近要延长的那一端' },
          { id: 'tool:fillet', label: '圆角', icon: 'fillet', hint: '依次点两条线（半径来自设置）' },
          { id: 'tool:chamfer', label: '倒角', icon: 'chamfer', hint: '依次点两条线（距离来自设置）' },
          { id: 'cmd:undo', label: '撤销', icon: 'undo', hint: '撤销（Ctrl+Z）' },
          { id: 'cmd:redo', label: '重做', icon: 'redo', hint: '重做（Ctrl+Shift+Z）' },
        ],
      },
      {
        id: 'transform',
        label: '变换',
        buttons: [
          { id: 'tool:move', label: '移动', icon: 'move', hint: '基点 → 目标点（先选中）' },
          { id: 'tool:copy', label: '复制', icon: 'copy', hint: '基点 → 目标点（先选中）' },
          { id: 'tool:mirror', label: '镜像', icon: 'mirror', hint: '点镜像轴的两点（先选中）' },
          { id: 'tool:rotate', label: '旋转', icon: 'rotate', hint: '点基点 → 点方向（先选中）' },
          { id: 'tool:scale', label: '缩放', icon: 'scale', hint: '点基点（比例来自设置）' },
          { id: 'cmd:array', label: '阵列', icon: 'array', hint: '按设置的行列与间距阵列（先选中）' },
        ],
      },
      {
        id: 'divide',
        label: '等分',
        buttons: [
          { id: 'tool:divide', label: '定数等分', icon: 'divide', hint: '按设置段数放等分点' },
          { id: 'tool:measure', label: '定距等分', icon: 'measure', hint: '按设置距离放等分点' },
        ],
      },
      {
        id: 'batch',
        label: '批量',
        buttons: [
          {
            id: 'cmd:breakIntersections',
            label: '交点打断',
            icon: 'intersectBreak',
            hint: '在全部交点处打断（先选中则只处理选中）',
          },
          {
            id: 'cmd:batchTrim',
            label: '批量修剪',
            icon: 'batchTrim',
            hint: '剪掉选中图元两端伸出边界的部分',
          },
          {
            id: 'cmd:batchExtend',
            label: '批量延伸',
            icon: 'batchExtend',
            hint: '把选中图元的两端延伸到最近的边界',
          },
        ],
      },
      {
        id: 'view',
        label: '视图',
        buttons: [{ id: 'cmd:fit', label: '适应窗口', icon: 'fit', hint: '缩放到全图' }],
      },
      {
        id: 'file',
        label: '文件',
        buttons: [{ id: 'cmd:export', label: '导出', icon: 'export', hint: '存回 DXF（经服务端）' }],
      },
    ],
  },
]

/** 把 ribbon 样式注入一次（多面板共存时不重复注入）。 */
function ensureStyles() {
  if (document.getElementById('bio-ribbon-styles') !== null) return
  const style = document.createElement('style')
  style.id = 'bio-ribbon-styles'
  style.textContent = RIBBON_STYLES
  document.head.append(style)
}

export const draftViewportPanel = {
  id: 'draft-viewport',
  title: '图纸',
  slot: 'main',
  order: 20,
  icon: '▱',
  mount(container) {
    ensureStyles()

    const wrapper = document.createElement('div')
    wrapper.style.cssText =
      'display:flex;flex-direction:column;width:100%;height:100%;overflow:hidden;background:#10151c'
    container.append(wrapper)

    // ── 画布区 ────────────────────────────────────────────────
    const area = document.createElement('div')
    area.style.cssText = 'position:relative;flex:1;min-height:0;overflow:hidden'
    wrapper.append(area)

    const canvas = document.createElement('canvas')
    canvas.style.cssText = 'display:block;width:100%;height:100%'
    area.append(canvas)
    const context = canvas.getContext('2d')

    const hud = document.createElement('div')
    hud.style.cssText =
      'position:absolute;right:12px;top:12px;padding:5px 9px;border-radius:4px;' +
      'background:rgba(13,18,24,.82);border:1px solid #26313d;color:#7d8b9a;font-size:11px'
    area.append(hud)

    const status = document.createElement('div')
    status.style.cssText =
      'position:absolute;left:12px;bottom:12px;padding:5px 9px;border-radius:4px;' +
      'background:rgba(13,18,24,.82);border:1px solid #26313d;color:#7d8b9a;font-size:11px'
    area.append(status)

    // ── 状态 ──────────────────────────────────────────────────
    const editor = new DraftEditor()
    const view = { scale: 1, offsetX: 0, offsetY: 0 }
    const hover = { x: 0, y: 0 }
    const snapOptions = { ...DEFAULT_SNAP_OPTIONS }
    let tool = 'select'
    let session = null
    /** 圆角/倒角需要先点一条、再点另一条；这里是第一条。 */
    let pendingTarget = null
    /**
     * 场景会话：图元留在内核内存里，后续调用只传句柄。
     * `key` 是失效依据（图纸版本 + 隐藏图层）。
     */
    let scene = { handle: null, key: '' }

    /** 圆角半径 / 倒角距离 / 阵列参数：来自宿主设置，取不到就用默认值。 */
    const params = {
      filletRadius: 0,
      chamferDistance: 0,
      arrayRows: 2,
      arrayCols: 2,
      arrayStepX: 1000,
      arrayStepY: 1000,
      scaleFactor: 2,
      divideSegments: 3,
      measureDistance: 1000,
    }
    let lastSnap = null
    let drag = null
    /** 框选矩形（世界坐标），拖拽中才非空。 */
    let selectionBox = null
    let drawing = null
    let error = null
    let lastExtract = null

    const width = () => area.clientWidth || 1
    const height = () => area.clientHeight || 1

    const toScreen = (x, y) => [
      width() / 2 + x * view.scale + view.offsetX,
      height() / 2 - (y * view.scale + view.offsetY),
    ]
    const toWorld = (screenX, screenY) => {
      const px = screenX - width() / 2
      const py = screenY - height() / 2
      return [(px - view.offsetX) / view.scale, (-py - view.offsetY) / view.scale]
    }

    // ── ribbon ────────────────────────────────────────────────
    const ribbon = createRibbon({
      tabs: RIBBON_TABS,
      onCommand: (command) => handleCommand(command),
    })
    wrapper.prepend(ribbon.element)

    function setTool(next) {
      tool = next
      // 选择/修剪/延伸/圆角/倒角是**指针型**工具：不收集点序列，点直接作用在模型上
      const pointerTool =
        next === 'select' ||
        next === 'trim' ||
        next === 'extend' ||
        next === 'fillet' ||
        next === 'chamfer' ||
        next === 'divide' ||
        next === 'measure'
      session = pointerTool ? null : createToolSession(next, editor.inkLayer)
      // 换工具就丢掉"已选第一条线"
      pendingTarget = null
      for (const id of [
        'select',
        'point',
        'line',
        'circle',
        'arc',
        'rectangle',
        'polyline',
        'break',
        'trim',
        'extend',
        'fillet',
        'chamfer',
        'move',
        'copy',
        'mirror',
        'rotate',
        'scale',
        'divide',
        'measure',
      ]) {
        ribbon.setToggle(`tool:${id}`, id === next)
      }
      canvas.style.cursor = next === 'select' ? 'default' : 'crosshair'
      refresh()
    }

    function handleCommand(command) {
      if (command.startsWith('tool:')) {
        setTool(command.slice('tool:'.length))
        return
      }
      if (command.startsWith('snap:')) {
        const kind = command.slice('snap:'.length)
        snapOptions[kind] = !snapOptions[kind]
        ribbon.setToggle(command, snapOptions[kind])
        refresh()
        return
      }
      if (command === 'cmd:delete') {
        if (editor.deleteSelected() > 0) refresh()
      } else if (command === 'cmd:explode') {
        const targets = editor.entities.filter(
          (entity) => editor.selection.has(entity.id) && entity.kind === 'polyline',
        )
        let total = 0
        for (const entity of targets) total += editor.explode(entity.id)
        if (total > 0) {
          flashStatus(`已炸开 ${total} 段`)
        } else {
          flashStatus('请先选中多段线')
        }
        refresh()
      } else if (command === 'cmd:breakIntersections') {
        void breakAtIntersections()
      } else if (command === 'cmd:array') {
        if (editor.selection.size === 0) {
          flashStatus('请先选中要阵列的对象')
        } else {
          const ids = editor.arraySelected(
            params.arrayRows,
            params.arrayCols,
            params.arrayStepX,
            params.arrayStepY,
          )
          flashStatus(
            ids.length > 0
              ? `已阵列 ${params.arrayRows}×${params.arrayCols}，生成 ${ids.length} 个副本`
              : '阵列参数没有产生副本（行列都是 1）',
          )
        }
        refresh()
      } else if (command === 'cmd:batchTrim') {
        void batchOperate('trim')
      } else if (command === 'cmd:batchExtend') {
        void batchOperate('extend')
      } else if (command === 'cmd:undo') {
        if (editor.undo()) refresh()
      } else if (command === 'cmd:redo') {
        if (editor.redo()) refresh()
      } else if (command === 'cmd:fit') {
        fit()
        draw()
      } else if (command === 'cmd:export') {
        void exportDxf()
      }
    }

    let statusOverride = null
    let statusTimer = 0
    function flashStatus(text) {
      statusOverride = text
      clearTimeout(statusTimer)
      statusTimer = setTimeout(() => {
        statusOverride = null
        draw()
      }, 1800)
      // 立即可见：调用方不一定紧跟着 refresh（异步命令的分支返回尤其如此）
      draw()
    }

    /**
     * 把断点落到图元上（打断工具的执行端）。
     *
     * 语义：两个断点落在**同一图元**上 → 删掉两点之间那段；落在**不同图元**上 →
     * 各自单点打断。"两条线在交点处各自断开"就是后一种用法。
     */
    function applyBreak(points) {
      const tolerance = 8 / view.scale
      const ids = points.map(([x, y]) => editor.hitTest(x, y, tolerance))

      if (points.length >= 2 && ids[0] !== null && ids[0] === ids[1]) {
        const [[ax, ay], [bx, by]] = points
        return editor.breakBetween(ids[0], ax, ay, bx, by)
      }

      let pieces = 0
      let changed = false
      let reason = null
      points.forEach(([x, y], index) => {
        const id = ids[index]
        if (id === null) return
        const result = editor.breakAt(id, x, y)
        pieces += result.pieces
        changed = changed || result.changed
        reason = reason ?? result.reason ?? null
      })
      if (changed) return { pieces, changed }
      return { pieces: 0, changed: false, reason: reason ?? '断点没有落在图元上' }
    }

    /**
     * 修剪/延伸的边界：有选中就用选中，否则用当前可见的全部图元。
     *
     * 让用户先选边界再点目标，是 AutoCAD 的 TRIM/EXTEND 流程；
     * 没选边界时用全图，等于 AutoCAD 的「全选边界」默认行为。
     */
    function boundaryEntities(targetId) {
      const pool =
        editor.selection.size > 0
          ? editor.entities.filter((entity) => editor.selection.has(entity.id))
          : editor.visibleEntities()
      return pool.filter((entity) => entity.id !== targetId)
    }

    /** 在一点修剪：点中的图元删除点击所在的那一段。 */
    function trimAt(worldX, worldY) {
      const tolerance = 8 / view.scale
      const id = editor.hitTest(worldX, worldY, tolerance)
      if (id === null) return { pieces: 0, changed: false, reason: '没点到图元' }
      return editor.trim(id, worldX, worldY, boundaryEntities(id))
    }

    /** 在一点延伸：把点靠近的那一端延长到最近的边界。 */
    function extendAt(worldX, worldY) {
      const tolerance = 8 / view.scale
      const id = editor.hitTest(worldX, worldY, tolerance)
      if (id === null) return { changed: false, reason: '没点到图元' }
      return editor.extend(id, worldX, worldY, boundaryEntities(id))
    }

    /** 指针型工具的结果说人话。 */
    function pointerMessage(name, result) {
      if (!result.changed) {
        return result.reason ?? (name === 'trim' ? '此位置无法修剪' : '此位置无法延伸')
      }
      return name === 'trim' ? `已修剪，保留 ${result.pieces} 段` : '已延伸到最近的边界'
    }

    /** 调宿主接口；非 2xx 时把服务端给的错误原样抛出来。 */
    async function postJson(path, payload) {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
      return body
    }

    /** 编辑器图元 → 几何内核输入（带 id 的扁平图元）。 */
    const toGeometryEntity = (entity) => ({
      id: entity.id,
      kind: entity.kind,
      layer: entity.layer,
      points: entity.points,
    })

    /**
     * 批量运算的范围：**选中是目标**，其余可见图元是边界。
     *
     * 注意与交互式修剪/延伸相反（那边选中是**边界**）。
     * 批量操作必须把"要动的"和"当尺子的"分开，否则会拿自己当边界。
     */
    function batchScope() {
      if (editor.selection.size === 0) return null
      return {
        targets: editor.entities.filter((entity) => editor.selection.has(entity.id)),
        boundaries: editor.visibleEntities().filter((entity) => !editor.selection.has(entity.id)),
      }
    }

    /**
     * 批量修剪 / 批量延伸：几何运算在 draft-geom，一次调用处理整批目标。
     *
     * 用一条命令替换所有目标——撤销一次就全回来。
     */
    async function batchOperate(kind) {
      const label = kind === 'trim' ? '批量修剪' : '批量延伸'
      const scope = batchScope()
      if (scope === null) {
        flashStatus(`请先选中要${kind === 'trim' ? '修剪' : '延伸'}的图元（其余可见图元作为边界）`)
        return
      }
      if (scope.boundaries.length === 0) {
        flashStatus('选中之外没有可作边界的图元')
        return
      }

      /** 落结果并提示（两条通道共用）。 */
      const finish = (result) => {
        const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
        const replaced = editor.applyReplacements(result.splits, label)
        if (replaced === 0) {
          flashStatus(`${label}没有可处理的图元（跳过 ${result.skipped} 个：交点不足 / 无边界 / 闭合）`)
        } else if (kind === 'trim') {
          flashStatus(`${label} ${replaced} 个图元，保留 ${pieces} 段`)
        } else {
          flashStatus(`${label} ${replaced} 个图元`)
        }
      }

      const targets = scope.targets.map(toGeometryEntity)
      const boundaries = scope.boundaries.map(toGeometryEntity)
      try {
        // 场景里要同时有目标与边界 → 用可见图元建场景，只传 id
        const handle = await ensureScene(editor.visibleEntities().map(toGeometryEntity))
        const response = await fetch(
          kind === 'trim' ? '/api/draft/scene/trim' : '/api/draft/scene/extend',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              handle,
              targets: scope.targets.map((entity) => entity.id),
              boundaries: scope.boundaries.map((entity) => entity.id),
            }),
          },
        )
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const result = decodeSplits(await response.arrayBuffer())
        finish(result)
        resyncScene(result)
      } catch (sceneFailure) {
        // 回退：无状态端点（整批图元）
        try {
          finish(
            await postJson(kind === 'trim' ? '/api/draft/trim' : '/api/draft/extend', {
              targets,
              boundaries,
            }),
          )
        } catch (failure) {
          flashStatus(`${label}不可用：${failure.message}`)
        }
      }
      refresh()
    }

    /**
     * 场景结果应用后：服务端已经做了同样的替换，失效键推到当前版本。
     *
     * 若结果里有段落没带 id（说明不是场景通道给的），保守起见直接丢弃场景。
     */
    function resyncScene(result) {
      if (scene.handle === null) return
      const tagged = result.splits.every((split) =>
        split.pieces.every((piece) => typeof piece.id === 'number'),
      )
      if (!tagged) {
        void postJson('/api/draft/scene/drop', { handle: scene.handle }).catch(() => {})
        scene = { handle: null, key: '' }
        return
      }
      scene.key = sceneKey()
    }

    /** 场景的失效键：图纸版本 + 隐藏图层。 */
    const sceneKey = () => `${editor.version}:${[...editor.hiddenLayers].sort().join(',')}`

    /**
     * 取（必要时重建）场景句柄。
     *
     * 同一份图纸连续做「交点打断 / 批量修剪 / 批量延伸」时只有第一次上传图元，
     * 之后每次请求体只有一个句柄。任何本地编辑（version 变化）都会让场景失效。
     */
    async function ensureScene(entities) {
      const key = sceneKey()
      if (scene.handle !== null && scene.key === key) return scene.handle
      if (scene.handle !== null) {
        void postJson('/api/draft/scene/drop', { handle: scene.handle }).catch(() => {})
        scene = { handle: null, key: '' }
      }
      const response = await fetch('/api/draft/scene', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: encodeEntities(entities),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      scene = { handle: payload.handle, key }
      return scene.handle
    }

    /**
     * 在**全部交点**处批量打断。
     *
     * 有选中就只处理选中（用户选对象就是明确指定了范围），
     * 没选中才处理当前可见的全部图元。
     *
     * 几何运算在 draft-geom（Rust → WASM），客户端不做批量求交：
     * 整张图的图元对数量是平方级，逐对跨边界不划算。
     */
    async function breakAtIntersections() {
      const scope =
        editor.selection.size > 0
          ? editor.entities.filter((entity) => editor.selection.has(entity.id))
          : editor.visibleEntities()
      if (scope.length < 2) {
        flashStatus('至少需要两个图元')
        return
      }

      const entities = scope.map(toGeometryEntity)

      /** 落结果并提示（两条通道共用）。 */
      const finish = (result) => {
        if (result.intersections === 0) {
          flashStatus(`已扫描 ${scope.length} 个图元，没有交点`)
          return
        }
        const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
        const replaced = editor.applyReplacements(result.splits, '交点打断')
        flashStatus(
          replaced === 0
            ? `${result.intersections} 个交点，但没有图元可打断`
            : `${result.intersections} 个交点 · 打断 ${replaced} 个图元成 ${pieces} 段`,
        )
      }

      // 列式二进制省的是"十进制 ↔ f64"的转换：图元少的时候这点转换
      // 还不够付编解码的固定开销，所以按规模选通道（阈值见 README）。
      const useBinary = entities.length >= 200
      const viaBinary = async () => {
        const response = await fetch('/api/draft/break-at-intersections-bytes', {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: encodeEntities(entities),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return decodeBreak(await response.arrayBuffer())
      }
      const viaJson = () => postJson('/api/draft/break-at-intersections', { entities })

      try {
        // 优先走场景会话：图元只上传一次，之后只传句柄
        const handle = await ensureScene(entities)
        const response = await fetch('/api/draft/scene/break', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ handle }),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const result = decodeBreak(await response.arrayBuffer())
        finish(result)
        resyncScene(result)
      } catch (sceneFailure) {
        // 宿主不支持会话时回退无状态通道
        try {
          finish(await (useBinary ? viaBinary() : viaJson()))
        } catch (primaryFailure) {
          try {
            finish(await (useBinary ? viaJson() : viaBinary()))
          } catch (failure) {
            flashStatus(`批量求交不可用：${failure.message}`)
          }
        }
      }
      refresh()
    }

    /** 把打断结果说成人话。 */
    function breakMessage(result) {
      if (!result.changed) return result.reason ?? '此位置无需打断'
      return result.pieces > 0 ? `已打断，保留 ${result.pieces} 段` : '已删除两点之间的整段'
    }

    /**
     * 命令型工具的执行端：打断 / 移动 / 复制 / 镜像。
     *
     * 它们的共同点是"拿两个点当操作数"，点本身不产生图元；
     * 变换类工具作用在**当前选中**上。
     */
    function runCommandTool(name, points) {
      if (name === 'break') return breakMessage(applyBreak(points))
      if (editor.selection.size === 0) return '请先选中对象'

      // 缩放只要一个基点，比例来自设置
      if (name === 'scale') {
        const [[ax, ay]] = points
        const scaled = editor.scaleSelected(ax, ay, params.scaleFactor)
        return scaled > 0
          ? `已缩放 ${scaled} 个图元（×${params.scaleFactor}）`
          : '没有可缩放的图元（比例需为正且不等于 1）'
      }

      if (points.length < 2) return null
      const [[ax, ay], [bx, by]] = points

      if (name === 'rotate') {
        const angle = Math.atan2(by - ay, bx - ax)
        const rotated = editor.rotateSelected(ax, ay, angle)
        return rotated > 0
          ? `已旋转 ${rotated} 个图元（${((angle * 180) / Math.PI).toFixed(1)}°）`
          : '没有可旋转的图元'
      }
      if (name === 'move') {
        const moved = editor.moveSelected(bx - ax, by - ay)
        return moved > 0 ? `已移动 ${moved} 个图元` : '没有可移动的图元'
      }
      if (name === 'copy') {
        const ids = editor.copySelected(bx - ax, by - ay)
        return ids.length > 0 ? `已复制 ${ids.length} 个图元` : '没有可复制的图元'
      }
      if (name === 'mirror') {
        const ids = editor.mirrorSelected(ax, ay, bx, by)
        return ids.length > 0 ? `已镜像 ${ids.length} 个图元` : '镜像轴太短，无法镜像'
      }
      return null
    }

    /** 统一处理工具会话的产出：绘制落图元，命令型工具落编辑命令。 */
    function commit(result) {
      if (result.discardedReason) flashStatus(result.discardedReason)
      if (result.entities.length > 0) editor.addEntities(result.entities, TOOLS[tool].label)
      if (result.points !== undefined && result.points.length > 0) {
        const message = runCommandTool(tool, result.points)
        if (message !== null) flashStatus(message)
      }
    }

    // ── 视图 ──────────────────────────────────────────────────
    const computeBBox = () => {
      const vis = editor.visibleEntities()
      if (vis.length === 0) return null
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const entity of vis) {
        if (entity.kind === 'circle' || entity.kind === 'arc') {
          const radius = entity.points[2] ?? 0
          minX = Math.min(minX, entity.points[0] - radius)
          maxX = Math.max(maxX, entity.points[0] + radius)
          minY = Math.min(minY, entity.points[1] - radius)
          maxY = Math.max(maxY, entity.points[1] + radius)
          continue
        }
        for (let i = 0; i + 1 < entity.points.length; i += 2) {
          minX = Math.min(minX, entity.points[i])
          maxX = Math.max(maxX, entity.points[i])
          minY = Math.min(minY, entity.points[i + 1])
          maxY = Math.max(maxY, entity.points[i + 1])
        }
      }
      if (!Number.isFinite(minX)) return null
      return { minX, minY, maxX, maxY }
    }

    const fit = () => {
      const bbox = computeBBox()
      if (!bbox) return
      const spanX = Math.max(bbox.maxX - bbox.minX, 1e-6)
      const spanY = Math.max(bbox.maxY - bbox.minY, 1e-6)
      const padding = 0.86
      view.scale = Math.min((width() / spanX) * padding, (height() / spanY) * padding)
      view.offsetX = -((bbox.minX + bbox.maxX) / 2) * view.scale
      view.offsetY = -((bbox.minY + bbox.maxY) / 2) * view.scale
    }

    // ── 绘制 ──────────────────────────────────────────────────
    /** 画一个图元（共用实体与预览）。 */
    const strokeEntity = (entity, color, dashed) => {
      const p = entity.points
      context.strokeStyle = color
      context.fillStyle = color
      context.setLineDash(dashed ? [5, 4] : [])

      if (entity.kind === 'line') {
        if (p.length < 4) return
        const [x1, y1] = toScreen(p[0], p[1])
        const [x2, y2] = toScreen(p[2], p[3])
        context.beginPath()
        context.moveTo(x1, y1)
        context.lineTo(x2, y2)
        context.stroke()
      } else if (entity.kind === 'circle') {
        if (p.length < 3) return
        const [cx, cy] = toScreen(p[0], p[1])
        context.beginPath()
        context.arc(cx, cy, Math.max(p[2] * view.scale, 0.5), 0, Math.PI * 2)
        context.stroke()
      } else if (entity.kind === 'arc') {
        if (p.length < 5) return
        const points = arcPolyline(p[0], p[1], p[2], p[3], p[4], 48)
        context.beginPath()
        for (let i = 0; i + 1 < points.length; i += 2) {
          const [x, y] = toScreen(points[i], points[i + 1])
          if (i === 0) context.moveTo(x, y)
          else context.lineTo(x, y)
        }
        context.stroke()
      } else if (entity.kind === 'polyline') {
        if (p.length < 4) return
        context.beginPath()
        for (let i = 0; i + 1 < p.length; i += 2) {
          const [x, y] = toScreen(p[i], p[i + 1])
          if (i === 0) context.moveTo(x, y)
          else context.lineTo(x, y)
        }
        context.stroke()
      } else if (entity.kind === 'point') {
        if (p.length < 2) return
        const [x, y] = toScreen(p[0], p[1])
        const arm = 4
        context.beginPath()
        context.moveTo(x - arm, y)
        context.lineTo(x + arm, y)
        context.moveTo(x, y - arm)
        context.lineTo(x, y + arm)
        context.stroke()
      } else if (entity.kind === 'text') {
        if (p.length < 2) return
        const [x, y] = toScreen(p[0], p[1])
        context.font = '11px system-ui, sans-serif'
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillText(entity.text ?? '', x, y)
      }
      context.setLineDash([])
    }

    /** 画捕捉标记：端点方框、中点三角（与 AutoCAD 一致）。 */
    const drawSnapMarker = (snap) => {
      if (snap === null) return
      const [x, y] = toScreen(snap.x, snap.y)
      context.strokeStyle = SNAP_COLOR
      context.lineWidth = 1.6
      context.beginPath()
      if (snap.type === 'endpoint') {
        const arm = 6
        context.rect(x - arm, y - arm, arm * 2, arm * 2)
      } else if (snap.type === 'intersection') {
        // 交点：叉（与 AutoCAD 的交叉标记一致）
        const arm = 7
        context.moveTo(x - arm, y - arm)
        context.lineTo(x + arm, y + arm)
        context.moveTo(x + arm, y - arm)
        context.lineTo(x - arm, y + arm)
      } else {
        const arm = 7
        context.moveTo(x, y - arm)
        context.lineTo(x + arm, y + arm)
        context.lineTo(x - arm, y + arm)
        context.closePath()
      }
      context.stroke()
      context.lineWidth = 1.2
    }

    const draw = () => {
      const w = width()
      const h = height()
      context.clearRect(0, 0, w, h)
      context.fillStyle = '#10151c'
      context.fillRect(0, 0, w, h)

      if (error) {
        context.fillStyle = '#ff6b6b'
        context.font = '13px system-ui, sans-serif'
        context.fillText(error, 16, h / 2)
        return
      }
      if (!drawing) {
        context.fillStyle = '#7d8b9a'
        context.font = '13px system-ui, sans-serif'
        context.fillText('正在读取图纸…', 16, h / 2)
        return
      }

      const visible = editor.visibleEntities()
      // 指针型工具：光标下的图元高亮；圆角/倒角还要把已选的第一条线标出来
      const pointerTool =
        tool === 'trim' ||
        tool === 'extend' ||
        tool === 'fillet' ||
        tool === 'chamfer' ||
        tool === 'divide' ||
        tool === 'measure'
      const pointerTarget =
        pointerTool && hover.worldX !== undefined
          ? editor.hitTest(hover.worldX, hover.worldY, 8 / view.scale)
          : null
      for (const entity of visible) {
        const selected = editor.selection.has(entity.id)
        const highlighted = entity.id === pointerTarget || entity.id === pendingTarget
        context.lineWidth = selected || highlighted ? 2.2 : 1.2
        const color =
          entity.id === pendingTarget
            ? SELECTED_COLOR
            : entity.id === pointerTarget
              ? TRIM_COLOR
              : selected
                ? SELECTED_COLOR
                : colorOf(entity.layer)
        strokeEntity(entity, color, false)
      }

      // 绘制预览
      if (session !== null && session.started) {
        context.lineWidth = 1.4
        for (const preview of session.preview(hover.worldX, hover.worldY)) {
          strokeEntity(preview, PREVIEW_COLOR, true)
        }
      }

      drawSnapMarker(lastSnap)

      // 框选矩形：窗口（从左往右）= 蓝，交叉（从右往左）= 绿。
      // 这两个颜色与 AutoCAD 一致，用户靠颜色就能判断"会选中什么"。
      if (selectionBox !== null) {
        const toLeft = drag !== null && drag.mode === 'box' && drag.endWorldX < drag.startWorldX
        const color = toLeft ? '#7dffa8' : '#4cc2ff'
        const [x1, y1] = toScreen(selectionBox.minX, selectionBox.maxY)
        const [x2, y2] = toScreen(selectionBox.maxX, selectionBox.minY)
        context.save()
        context.fillStyle = toLeft ? 'rgba(125,255,168,0.12)' : 'rgba(76,194,255,0.12)'
        context.fillRect(x1, y1, x2 - x1, y2 - y1)
        context.strokeStyle = color
        context.lineWidth = 1.4
        context.setLineDash([6, 4])
        context.strokeRect(x1, y1, x2 - x1, y2 - y1)
        context.restore()
        context.setLineDash([])
      }

      hud.textContent =
        `${drawing.title} · ${drawing.format.toUpperCase()} · ${drawing.backend}` +
        (tool === 'select' ? '' : ` · ${TOOLS[tool]?.hint ?? ''}`)

      const toolLabel = TOOLS[tool]?.label ?? tool
      const snapLabel =
        [
          snapOptions.endpoint ? '端点' : null,
          snapOptions.midpoint ? '中点' : null,
          snapOptions.intersection ? '交点' : null,
        ]
          .filter(Boolean)
          .join('+') || '关'
      status.textContent =
        statusOverride ??
        `工具 ${toolLabel} · 捕捉 ${snapLabel}` +
          ` · 图元 ${visible.length}/${editor.entities.length}` +
          ` · 选中 ${editor.selection.size} · 可撤销 ${editor.stack.size}`
    }

    const refresh = () => {
      // 炸开按钮只在选中了多段线时可用
      ribbon.setEnabled('cmd:explode', editor.selectedPolylines() > 0)
      ribbon.setEnabled('cmd:delete', editor.selection.size > 0)
      ribbon.setEnabled('cmd:undo', editor.stack.canUndo)
      ribbon.setEnabled('cmd:redo', editor.stack.canRedo)
      draw()
    }

    // ── 指针交互 ──────────────────────────────────────────────
    const localPoint = (event) => {
      const rect = canvas.getBoundingClientRect()
      return { screenX: event.clientX - rect.left, screenY: event.clientY - rect.top }
    }

    const syncHover = (event) => {
      const { screenX, screenY } = localPoint(event)
      const [worldX, worldY] = toWorld(screenX, screenY)
      // 捕捉容差按屏幕像素给，换算到世界坐标
      const tolerance = 10 / view.scale
      const resolved = resolvePoint(editor.visibleEntities(), worldX, worldY, tolerance, snapOptions)
      lastSnap = resolved.snap
      hover.x = screenX
      hover.y = screenY
      hover.worldX = resolved.x
      hover.worldY = resolved.y
      return { screenX, screenY, worldX: resolved.x, worldY: resolved.y }
    }

    const onPointerDown = (event) => {
      if (event.button === 2) {
        // 右键 = 取消当前绘制
        session?.cancel()
        draw()
        return
      }
      // 中键平移（与 AutoCAD 一致：左键留给选择，中键留给平移）
      if (event.button === 1) {
        event.preventDefault()
        const point = localPoint(event)
        drag = {
          mode: 'pan',
          startX: point.screenX,
          startY: point.screenY,
          originX: view.offsetX,
          originY: view.offsetY,
        }
        canvas.setPointerCapture(event.pointerId)
        return
      }

      const { screenX, screenY, worldX, worldY } = syncHover(event)

      if (tool === 'trim' || tool === 'extend') {
        const result = tool === 'trim' ? trimAt(worldX, worldY) : extendAt(worldX, worldY)
        flashStatus(pointerMessage(tool, result))
        refresh()
        return
      }

      if (tool === 'divide' || tool === 'measure') {
        const tolerance = 8 / view.scale
        const id = editor.hitTest(worldX, worldY, tolerance)
        if (id === null) {
          flashStatus('请点击要等分的图元')
          return
        }
        const ids =
          tool === 'divide'
            ? editor.divideEntity(id, params.divideSegments)
            : editor.measureEntity(id, params.measureDistance)
        flashStatus(
          ids.length > 0
            ? `已放置 ${ids.length} 个${tool === 'divide' ? '等分' : '定距'}点`
            : '这个位置没有可等分的长度',
        )
        refresh()
        return
      }

      if (tool === 'fillet' || tool === 'chamfer') {
        const tolerance = 8 / view.scale
        const id = editor.hitTest(worldX, worldY, tolerance)
        if (id === null) {
          flashStatus('请点击一条线')
          return
        }
        if (pendingTarget === null) {
          pendingTarget = id
          flashStatus('已选第一条线，再点第二条')
          refresh()
          return
        }
        if (pendingTarget === id) {
          flashStatus('不能选同一条线')
          return
        }

        const first = pendingTarget
        pendingTarget = null
        const result =
          tool === 'fillet'
            ? editor.fillet(first, id, params.filletRadius)
            : editor.chamfer(first, id, params.chamferDistance)
        flashStatus(
          result.changed
            ? tool === 'fillet'
              ? `已圆角（R=${params.filletRadius}）`
              : `已倒角（${params.chamferDistance}）`
            : (result.reason ?? '无法执行'),
        )
        refresh()
        return
      }

      if (tool !== 'select' && session !== null) {
        commit(session.click(worldX, worldY))
        refresh()
        return
      }

      const tolerance = 8 / view.scale
      const hitId = editor.hitTest(worldX, worldY, tolerance)
      if (hitId !== null) {
        if (!editor.selection.has(hitId)) editor.select(hitId, event.shiftKey)
        drag = {
          mode: 'move',
          startX: screenX,
          startY: screenY,
          snapshot: editor.entities
            .filter((entity) => editor.selection.has(entity.id))
            .map((entity) => ({ id: entity.id, points: [...entity.points] })),
          moved: false,
        }
        canvas.setPointerCapture(event.pointerId)
        refresh()
        return
      }

      // 空白处按下 = 开始框选（AutoCAD：左拖框选，中键平移）
      drag = {
        mode: 'box',
        startX: screenX,
        startY: screenY,
        startWorldX: worldX,
        startWorldY: worldY,
        endWorldX: worldX,
        endWorldY: worldY,
        additive: event.shiftKey,
        moved: false,
      }
      selectionBox = rectFromPoints(worldX, worldY, worldX, worldY)
      canvas.setPointerCapture(event.pointerId)
      refresh()
    }

    const onPointerMove = (event) => {
      const { screenX, screenY } = syncHover(event)

      if (drag === null) {
        if (session !== null) draw()
        else draw()
        return
      }
      if (drag.mode === 'pan') {
        view.offsetX = drag.originX + (screenX - drag.startX)
        view.offsetY = drag.originY - (screenY - drag.startY)
        draw()
        return
      }
      if (drag.mode === 'box') {
        const [worldX, worldY] = toWorld(screenX, screenY)
        drag.endWorldX = worldX
        drag.endWorldY = worldY
        if (Math.abs(screenX - drag.startX) + Math.abs(screenY - drag.startY) > 3) {
          drag.moved = true
        }
        selectionBox = rectFromPoints(drag.startWorldX, drag.startWorldY, worldX, worldY)
        draw()
        return
      }
      const dx = (screenX - drag.startX) / view.scale
      const dy = -(screenY - drag.startY) / view.scale
      if (Math.abs(screenX - drag.startX) + Math.abs(screenY - drag.startY) > 3) drag.moved = true
      if (!drag.moved) return
      const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
      for (const saved of drag.snapshot) {
        const entity = byId.get(saved.id)
        if (!entity) continue
        entity.points = saved.points.map((value, index) => value + (index % 2 === 0 ? dx : dy))
      }
      draw()
    }

    const onPointerUp = (event) => {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
      if (drag === null) return

      if (drag.mode === 'box') {
        const box = { ...drag }
        selectionBox = null
        drag = null
        if (!box.moved) {
          // 只是点了一下空白处：取消选择
          if (!box.additive) editor.clearSelection()
          refresh()
          return
        }
        const rect = rectFromPoints(box.startWorldX, box.startWorldY, box.endWorldX, box.endWorldY)
        // 从左往右 = 窗口（全包），从右往左 = 交叉（碰到）
        const mode = selectionMode(box.startWorldX, box.endWorldX)
        const ids = selectInRect(editor.visibleEntities(), rect, mode)
        if (box.additive) editor.addSelection(ids)
        else editor.setSelection(ids)
        flashStatus(
          `${mode === 'window' ? '窗口选择' : '交叉选择'} · 选中 ${ids.length} 个图元`,
        )
        refresh()
        return
      }

      if (drag.mode === 'move' && drag.moved) {
        const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
        const preview = drag.snapshot.map((saved) => ({
          saved,
          current: [...(byId.get(saved.id)?.points ?? saved.points)],
        }))
        for (const saved of drag.snapshot) {
          const entity = byId.get(saved.id)
          if (entity) entity.points = [...saved.points]
        }
        const first = preview[0]
        if (first) {
          editor.moveSelected(
            first.current[0] - first.saved.points[0],
            first.current[1] - first.saved.points[1],
          )
        }
      }
      drag = null
      refresh()
    }

    const onDoubleClick = () => {
      if (session !== null && session.started) {
        commit(session.finish())
        refresh()
      }
    }

    const onWheel = (event) => {
      event.preventDefault()
      const { screenX, screenY } = localPoint(event)
      const px = screenX - width() / 2
      const py = screenY - height() / 2
      const worldX = (px - view.offsetX) / view.scale
      const worldY = (-py - view.offsetY) / view.scale
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
      const nextScale = view.scale * factor
      view.offsetX = px - worldX * nextScale
      view.offsetY = -py - worldY * nextScale
      view.scale = nextScale
      draw()
    }

    const onContextMenu = (event) => event.preventDefault()

    // ── 键盘 ──────────────────────────────────────────────────
    const onKeyDown = (event) => {
      const tag = document.activeElement?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return

      if (event.key === 'Escape') {
        session?.cancel()
        editor.clearSelection()
        setTool('select')
        return
      }
      if (event.key === 'Enter' && session !== null && session.started) {
        event.preventDefault()
        commit(session.finish())
        refresh()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) editor.redo()
        else editor.undo()
        refresh()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        editor.redo()
        refresh()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (editor.selection.size === 0) return
        event.preventDefault()
        if (editor.deleteSelected() > 0) refresh()
      }
    }
    window.addEventListener('keydown', onKeyDown)

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('dblclick', onDoubleClick)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('contextmenu', onContextMenu)

    const observer = new ResizeObserver(() => {
      const dpr = Math.min(window.devicePixelRatio, 2)
      canvas.width = Math.round(width() * dpr)
      canvas.height = Math.round(height() * dpr)
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      draw()
    })
    observer.observe(area)

    const unsubscribe = editor.subscribe(() => refresh())

    /** 导出当前图元到 DXF（经服务端）。 */
    async function exportDxf() {
      try {
        const response = await fetch('/api/draft/save', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            layers: drawing?.layers ?? [],
            entities: editor.entities.map((entity) => ({
              kind: entity.kind,
              layer: entity.layer,
              points: entity.points,
              ...(entity.text !== undefined ? { text: entity.text } : {}),
            })),
          }),
        })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error ?? `导出失败（HTTP ${response.status}）`)
        const binary = atob(payload.data)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        const blob = new Blob([bytes], { type: 'application/dxf' })
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        link.download = 'bio-export.dxf'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
        flashStatus(`已导出 ${payload.bytes} 字节`)
      } catch (failure) {
        flashStatus(`导出失败：${failure.message}`)
      }
    }

    const api = {
      setHiddenLayers(hidden) {
        editor.hiddenLayers = hidden
        fit()
        refresh()
      },
      fit() {
        fit()
        draw()
      },
      editor,
      setTool,
      /** 供测试与外部脚本：按工具点几个世界坐标点。 */
      clickWorld(points) {
        for (const [x, y] of points) commit(session.click(x, y))
        refresh()
      },
      finishDrawing() {
        if (session === null) return
        commit(session.finish())
        refresh()
      },
      /** 供测试与外部脚本：按世界坐标打断（与工具走同一条代码路径）。 */
      breakPoints(points) {
        const result = applyBreak(points)
        flashStatus(breakMessage(result))
        refresh()
        return result
      },
      /** 供测试与外部脚本：全部交点处批量打断（走服务端几何内核）。 */
      breakAtIntersections,
      /** 供测试与外部脚本：批量修剪（选中是目标，其余可见图元是边界）。 */
      batchTrim() {
        return batchOperate('trim')
      },
      /** 供测试与外部脚本：批量延伸（选中是目标，其余可见图元是边界）。 */
      batchExtend() {
        return batchOperate('extend')
      },
      /** 供测试与外部脚本：旋转选中图元（弧度，逆时针为正）。 */
      rotateSelection(angle, cx, cy) {
        const rotated = editor.rotateSelected(cx, cy, angle)
        refresh()
        return rotated
      },
      /** 供测试与外部脚本：缩放选中图元。 */
      scaleSelection(factor, cx, cy) {
        const scaled = editor.scaleSelected(cx, cy, factor)
        refresh()
        return scaled
      },
      /** 供测试与外部脚本：按当前参数阵列选中图元。 */
      arraySelection() {
        return editor.arraySelected(
          params.arrayRows,
          params.arrayCols,
          params.arrayStepX,
          params.arrayStepY,
        )
      },
      /** 供测试与外部脚本：在 (x, y) 处修剪（与工具走同一条代码路径）。 */
      trim(x, y) {
        const result = trimAt(x, y)
        flashStatus(pointerMessage('trim', result))
        refresh()
        return result
      },
      /** 供测试与外部脚本：在 (x, y) 处延伸（与工具走同一条代码路径）。 */
      extend(x, y) {
        const result = extendAt(x, y)
        flashStatus(pointerMessage('extend', result))
        refresh()
        return result
      },
      explodeSelected() {
        const targets = editor.entities.filter(
          (entity) => editor.selection.has(entity.id) && entity.kind === 'polyline',
        )
        let total = 0
        for (const entity of targets) total += editor.explode(entity.id)
        refresh()
        return total
      },
      /**
       * 按世界坐标矩形选择（与鼠标框选走同一条代码路径）。
       *
       * @returns `{ mode, count }`
       */
      selectByWorldRect(x1, y1, x2, y2, additive = false) {
        const rect = rectFromPoints(x1, y1, x2, y2)
        const mode = selectionMode(x1, x2)
        const ids = selectInRect(editor.visibleEntities(), rect, mode)
        if (additive) editor.addSelection(ids)
        else editor.setSelection(ids)
        flashStatus(`${mode === 'window' ? '窗口选择' : '交叉选择'} · 选中 ${ids.length} 个图元`)
        refresh()
        return { mode, count: ids.length }
      },
      addLine(x1, y1, x2, y2) {
        editor.addLine(x1, y1, x2, y2, editor.inkLayer)
        refresh()
      },
      undo() {
        if (editor.undo()) refresh()
      },
      redo() {
        if (editor.redo()) refresh()
      },
      selectByIndex(index) {
        editor.select(editor.entities[index]?.id ?? null)
      },
      deleteSelected() {
        if (editor.deleteSelected() > 0) refresh()
      },
      async exportDxf() {
        const response = await fetch('/api/draft/save', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            layers: drawing?.layers ?? [],
            entities: editor.entities.map((entity) => ({
              kind: entity.kind,
              layer: entity.layer,
              points: entity.points,
              ...(entity.text !== undefined ? { text: entity.text } : {}),
            })),
          }),
        })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error ?? '导出失败')
        return payload
      },
    }
    window.__draftViewportApi = api

    // 「提取构件」是结构专业的能力：当前 profile 没装结构插件时不该出现假按钮
    fetch('/api/profile')
      .then((response) => (response.ok ? response.json() : null))
      .then((profile) => {
        if (profile !== null && profile.capabilities?.struct !== true) {
          ribbon.setEnabled('cmd:extract', false)
        }
      })
      .catch(() => {})

    // 圆角半径 / 倒角距离来自宿主设置（可选）：取不到就保持 0（只收角）
    fetch('/api/settings')
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (payload === null || !Array.isArray(payload.entries)) return
        for (const entry of payload.entries) {
          const value = entry.value ?? {}
          if (typeof value.filletRadius === 'number') params.filletRadius = value.filletRadius
          if (typeof value.chamferDistance === 'number') {
            params.chamferDistance = value.chamferDistance
          }
          if (typeof value.scaleFactor === 'number') params.scaleFactor = value.scaleFactor
          if (typeof value.divideSegments === 'number') params.divideSegments = value.divideSegments
          if (typeof value.measureDistance === 'number') {
            params.measureDistance = value.measureDistance
          }
          if (typeof value.arrayRows === 'number') params.arrayRows = value.arrayRows
          if (typeof value.arrayCols === 'number') params.arrayCols = value.arrayCols
          if (typeof value.arrayStepX === 'number') params.arrayStepX = value.arrayStepX
          if (typeof value.arrayStepY === 'number') params.arrayStepY = value.arrayStepY
        }
      })
      .catch(() => {})

    // 捕捉开关的初始视觉状态要与实际开关一致——不然用户以为它关着
    ribbon.setToggle('snap:endpoint', snapOptions.endpoint)
    ribbon.setToggle('snap:midpoint', snapOptions.midpoint)
    ribbon.setToggle('snap:intersection', snapOptions.intersection)
    setTool('select')

    fetch('/api/draft?name=plan')
      .then(async (response) => {
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}))
          throw new Error(payload.error ?? `读取图纸失败（HTTP ${response.status}）`)
        }
        return response.json()
      })
      .then((payload) => {
        drawing = payload
        editor.load(payload)
        const hideParam = new URLSearchParams(location.search).get('hide')
        if (hideParam) {
          for (const layer of hideParam.split(',').map((s) => s.trim()).filter(Boolean)) {
            editor.hiddenLayers.add(layer)
          }
        }
        fit()
        window.dispatchEvent(new CustomEvent('bio:draft-loaded', { detail: payload }))
      })
      .catch((failure) => {
        error = `图纸加载失败：${failure.message}`
        draw()
        window.dispatchEvent(new CustomEvent('bio:draft-failed', { detail: String(failure.message) }))
      })

    const dpr = Math.min(window.devicePixelRatio, 2)
    canvas.width = Math.round(width() * dpr)
    canvas.height = Math.round(height() * dpr)
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    setTool('select')

    return () => {
      observer.disconnect()
      unsubscribe()
      clearTimeout(statusTimer)
      window.removeEventListener('keydown', onKeyDown)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('dblclick', onDoubleClick)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('contextmenu', onContextMenu)
      if (window.__draftViewportApi === api) window.__draftViewportApi = undefined
      ribbon.dispose()
      wrapper.remove()
    }
  },
}

// 让 `angleInArcRange` / `normalizeAngle` 的导入不被 lint 判为未使用：
// 命中测试在 editor 里，但视口与它共用同一套角度约定。
void normalizeAngle
void angleInArcRange
