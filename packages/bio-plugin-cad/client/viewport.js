/**
 * 图纸视口面板（主屏槽位）。
 *
 * **只有 Canvas 2D 绘图区**（平移/缩放/捕捉/绘制）。命令按钮在平台外壳的
 * 功能区里（见 `ribbon-commands.js`）：本面板不再画第二条 ribbon，但仍然是
 * 命令的执行者与状态源——
 *
 *  - `executeCommand(id)` 是外壳按钮的统一入口（与快捷键/右键菜单同一路径）；
 *  - `commandState()` 给外壳提供 enabled/checked 快照；
 *  - 每次状态变化派发 `bio:draft-state-change`，插件据此刷新外壳功能区。
 *
 * 绘图工具与捕捉是**纯逻辑模块**（`tools.js` / `snap.js`），
 * 这里只负责把点击喂进去、把结果画出来。
 */
import { COMMANDS, needsPointSession, noChange, ok, resultText } from './commands.js'
import { contextMenuItems, createContextMenu } from './context-menu.js'
import { DraftEditor } from './editor.js'
import { entityBounds, translateEntity } from './geometry.js'
import { drawScene } from './viewport/paint.js'
import { decodeBreak, decodeSplits, encodeEntities } from './parcel.js'
import { PARAM_DEFAULTS } from './params.js'
import { rectFromPoints, selectInRect, selectionMode } from './selection.js'
import { DEFAULT_SNAP_OPTIONS, resolvePoint } from './snap.js'
import { TOOLS, createToolSession } from './tools.js'

export const draftViewportPanel = {
  id: 'draft-viewport',
  title: '图纸',
  slot: 'main',
  order: 20,
  icon: '▱',
  mount(container) {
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
    /** 对象捕捉总开关（AutoCAD F3）。 */
    let snapEnabled = true
    /** 正交模式（AutoCAD F8）：从上一个点起只走水平/垂直。 */
    let orthoEnabled = false
    /** 栅格显示（AutoCAD F7）。 */
    let gridEnabled = false
    /** 上一个命令：空闲时 Enter / 空格重复（AutoCAD 习惯）。 */
    let lastCommand = null
    /** 中键双击（AutoCAD 的"缩放到全图"）。 */
    let lastMiddleDown = 0
    let tool = 'select'
    let session = null
    /** 圆角/倒角需要先点一条、再点另一条；这里放第一条的 id。 */
    const pending = { id: null }
    /**
     * 场景会话：图元留在内核内存里，后续调用只传句柄。
     * `key` 是失效依据（图纸版本 + 隐藏图层）。
     */
    let scene = { handle: null, key: '' }

    /** 圆角半径 / 倒角距离 / 阵列参数：默认值集中在 params.js，宿主设置会覆盖。 */
    const params = { ...PARAM_DEFAULTS }
    let lastSnap = null
    /** 光标下的夹点（悬停高亮 + 点击开始拉伸）。 */
    let hoverGrip = null
    let drag = null
    /** 框选矩形（世界坐标），拖拽中才非空。 */
    let selectionBox = null
    let drawing = null
    let error = null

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

    // 右键菜单是本面板自己的交互（不属于功能区）；命令仍走同一张注册表。
    const contextMenu = createContextMenu()

    function setTool(next) {
      tool = next
      const commandId = `tool:${next}`
      // 只有 session / points 型命令需要点序会话；pointer 型点一次立即执行
      session = needsPointSession(commandId) ? createToolSession(next, editor.inkLayer) : null
      // 换工具就丢掉"已选第一条线"；按钮的勾选态由 refresh() 派发状态事件，
      // 外壳功能区据此重算 checked（这里不再持有 ribbon 实例）。
      pending.id = null
      canvas.style.cursor = next === 'select' ? 'default' : 'crosshair'
      refresh()
    }

    /**
     * 统一分发：注册表里的条目按 `kind` 处理，面板不再写 if 链。
     *
     * 新增命令只动 `commands.js`——这里不需要改。
     */
    function handleCommand(command) {
      const entry = COMMANDS[command]
      if (entry === undefined) return

      if (entry.kind === 'toggle') {
        const active = !entry.get(commandContext())
        entry.set(commandContext(), active)
        refresh()
        return
      }
      lastCommand = command
      if (command.startsWith('tool:')) {
        setTool(command.slice('tool:'.length))
        return
      }
      void Promise.resolve(entry.run(commandContext())).then((result) => {
        if (result === undefined) return
        flashStatus(resultText(result))
        refresh()
      })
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
    /**
     * 命令执行上下文：注册表里的 run(ctx) 需要的一切都从这里拿。
     *
     * 上下文按调用时构造（`scale` 是 getter），不缓存视图状态。
     */
    const commandContext = () => ({
      editor,
      params,
      pending,
      snapOptions,
      get snapEnabled() {
        return snapEnabled
      },
      set snapEnabled(value) {
        snapEnabled = value
      },
      get orthoEnabled() {
        return orthoEnabled
      },
      set orthoEnabled(value) {
        orthoEnabled = value
      },
      get gridEnabled() {
        return gridEnabled
      },
      set gridEnabled(value) {
        gridEnabled = value
      },
      get scale() {
        return view.scale
      },
      flashStatus,
      refresh,
      fit,
      draw,
      exportDxf,
      postJson,
      encodeEntities,
      decodeBreak,
      decodeSplits,
      ensureScene,
      resyncScene,
      toGeometryEntity,
    })

    /** 执行注册表里的命令并显示结果文案。 */
    const runRegistered = (commandId, payload) => {
      const result = COMMANDS[commandId].run(commandContext(), payload)
      flashStatus(resultText(result))
      refresh()
      return result
    }

    /** 右键菜单的动作（与命令注册表同一套执行入口）。 */
    function runContextAction(item) {
      if (item.id === 'finish') {
        if (session !== null && session.started) {
          commit(session.finish())
          refresh()
        }
        return
      }
      if (item.id === 'cancel') {
        session?.cancel()
        pending.id = null
        setTool('select')
        return
      }
      if (item.id === 'selectAll') {
        editor.setSelection(editor.visibleEntities().map((entity) => entity.id))
        refresh()
        return
      }
      if (item.command !== undefined) handleCommand(item.command)
    }

    /** 执行可能异步的命令（批量操作走网络）。 */
    const runImmediate = async (commandId) => {
      const result = await COMMANDS[commandId].run(commandContext())
      flashStatus(resultText(result))
      refresh()
      return result
    }

    /** 统一处理工具会话的产出：绘制落图元，点序命令交给注册表。 */
    function commit(result) {
      if (result.discardedReason) flashStatus(result.discardedReason)
      if (result.entities.length > 0) editor.addEntities(result.entities, TOOLS[tool].label)
      if (result.points !== undefined && result.points.length > 0) {
        const commandId = `tool:${tool}`
        if (COMMANDS[commandId]?.run !== undefined) runRegistered(commandId, result.points)
      }
    }

    // ── 视图 ──────────────────────────────────────────────────
    /** 整张图的包围盒：逐图元算出再合并（与工具层的范围查询共用一份）。 */
    const computeBBox = () => {
      const visible = editor.visibleEntities()
      if (visible.length === 0) return null
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const entity of visible) {
        const bounds = entityBounds(entity)
        if (bounds === null) continue
        minX = Math.min(minX, bounds.minX)
        minY = Math.min(minY, bounds.minY)
        maxX = Math.max(maxX, bounds.maxX)
        maxY = Math.max(maxY, bounds.maxY)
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

    /** 把当前状态交给绘制模块（模块只读，不持有状态）。 */
    const draw = () =>
      drawScene({
        context, width, height, scale: view.scale, error, drawing, editor, session,
        hover, lastSnap, pendingTarget: pending.id, selectionBox, drag, tool, snapOptions,
        snapEnabled, gridEnabled, hoverGrip, toScreen, hud, status, statusOverride,
      })

    /**
     * 视口状态快照：外壳功能区的 enabled/checked 全部从这里读。
     *
     * 只给**可序列化的纯数据**（不暴露 editor 实例）：插件绑定外壳命令时
     * 不需要知道编辑器内部结构，测试也能直接构造一份快照。
     */
    function commandState() {
      return {
        ready: true,
        drawingLoaded: drawing !== null,
        tool,
        snapEnabled,
        orthoEnabled,
        gridEnabled,
        snapOptions: { ...snapOptions },
        selected: editor.selection.size,
        selectedPolylines: editor.selectedPolylines(),
        canUndo: editor.stack.canUndo,
        canRedo: editor.stack.canRedo,
        entityCount: editor.entities.length,
      }
    }

    /**
     * 执行一条注册表命令（外壳按钮/快捷键/脚本共用）。
     *
     * @returns {boolean} 命令 id 是否存在于注册表；不存在时返回 false 而不是抛错
     *          （外壳里的按钮可能来自旧版本插件，失败要可读）。
     */
    function executeCommand(commandId) {
      if (typeof commandId !== 'string' || COMMANDS[commandId] === undefined) return false
      handleCommand(commandId)
      return true
    }

    /**
     * 状态变化通知：派发 window 事件（不直接摸 shell）。
     *
     * 用事件而不是保存一个回调：视口会随工作区重挂，而插件只注册一次；
     * 事件让"新视口"天然接上同一个监听器，不需要在挂载时重新接线。
     */
    function notifyStateChanged() {
      try {
        window.dispatchEvent(new CustomEvent('bio:draft-state-change'))
      } catch {
        // 测试桩/老环境没有 CustomEvent：功能区只是不自动刷新，不影响绘图
      }
    }

    const refresh = () => {
      draw()
      // 选择/撤销栈/捕捉/当前工具/图纸装载都会走到这里：外壳按钮的
      // enabled 与勾选态因此实时跟随，不需要用户切页签才更新。
      notifyStateChanged()
    }

    // ── 指针交互 ──────────────────────────────────────────────
    const localPoint = (event) => {
      const rect = canvas.getBoundingClientRect()
      return { screenX: event.clientX - rect.left, screenY: event.clientY - rect.top }
    }

    /** 光标附近的夹点（屏幕 7px 容差）。 */
    const gripsAt = (x, y) => {
      const tolerance = 7 / view.scale
      let best = null
      let bestDistance = Infinity
      for (const grip of editor.grips()) {
        const distanceToGrip = Math.hypot(grip.x - x, grip.y - y)
        if (distanceToGrip <= tolerance && distanceToGrip < bestDistance) {
          best = grip
          bestDistance = distanceToGrip
        }
      }
      return best
    }

    const syncHover = (event) => {
      const { screenX, screenY } = localPoint(event)
      const [worldX, worldY] = toWorld(screenX, screenY)
      // 捕捉容差按屏幕像素给，换算到世界坐标
      const tolerance = 10 / view.scale
      const options = snapEnabled
        ? snapOptions
        : { endpoint: false, midpoint: false, intersection: false }
      // 垂足/切点需要"从哪个点出发"：有已放置点时取最后一个
      const pendingPoints = session !== null && session.started ? session.pending : []
      const from =
        pendingPoints.length > 0
          ? { x: pendingPoints[pendingPoints.length - 1][0], y: pendingPoints[pendingPoints.length - 1][1] }
          : null
      const resolved = resolvePoint(editor.visibleEntities(), worldX, worldY, tolerance, options, from)
      let x = resolved.x
      let y = resolved.y
      // 正交：从一个已有点出发时只走水平/垂直（捕捉命中时让捕捉优先）
      if (orthoEnabled && resolved.snap === null && session !== null && session.started) {
        const pendingPoints = session.pending
        const [lastX, lastY] = pendingPoints[pendingPoints.length - 1]
        if (Math.abs(x - lastX) >= Math.abs(y - lastY)) y = lastY
        else x = lastX
      }
      lastSnap = resolved.snap
      hoverGrip =
        tool === 'select' && drag === null ? gripsAt(x, y) : drag?.mode === 'grip' ? hoverGrip : null
      hover.x = screenX
      hover.y = screenY
      hover.worldX = x
      hover.worldY = y
      return { screenX, screenY, worldX: x, worldY: y }
    }

    const onPointerDown = (event) => {
      if (event.button === 2) {
        // 夹点拖动中右键 = 取消并还原
        if (drag !== null && drag.mode === 'grip') {
          const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
          for (const saved of drag.snapshot) {
            const entity = byId.get(saved.id)
            if (entity) entity.points = [...saved.points]
          }
          drag = null
          hoverGrip = null
          refresh()
          return
        }
        // 右键 = 快捷菜单（AutoCAD 习惯）
        const items = contextMenuItems({
          sessionActive: tool !== 'select' || session !== null,
          hasSelection: editor.selection.size > 0,
          lastCommand,
          lastCommandLabel: lastCommand === null ? undefined : COMMANDS[lastCommand]?.label,
        })
        contextMenu.open(event.clientX, event.clientY, items, runContextAction)
        return
      }
      // 中键平移（与 AutoCAD 一致：左键留给选择，中键留给平移）
      if (event.button === 1) {
        event.preventDefault()
        // 中键双击 = 缩放到全图（AutoCAD 的默认行为）
        const now = performance.now()
        if (now - lastMiddleDown < 350) {
          lastMiddleDown = 0
          fit()
          draw()
          return
        }
        lastMiddleDown = now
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

      // 指针型命令（修剪/延伸/圆角/倒角/等分）：点一次执行一次
      const pointerEntry = COMMANDS[`tool:${tool}`]
      if (pointerEntry !== undefined && pointerEntry.kind === 'pointer') {
        runRegistered(`tool:${tool}`, { x: worldX, y: worldY })
        return
      }

      if (tool !== 'select' && session !== null) {
        commit(session.click(worldX, worldY))
        refresh()
        return
      }

      // 夹点优先于普通选择：点中夹点就开始拉伸
      if (tool === 'select' && !event.shiftKey && drag === null) {
        const grip = gripsAt(worldX, worldY)
        if (grip !== null) {
          drag = {
            mode: 'grip',
            grip,
            snapshot: editor.selectedEntities().map((entity) => ({
              id: entity.id,
              points: [...entity.points],
            })),
            startX: screenX,
            startY: screenY,
            startWorldX: worldX,
            startWorldY: worldY,
            endWorldX: worldX,
            endWorldY: worldY,
            moved: false,
          }
          canvas.setPointerCapture(event.pointerId)
          refresh()
          return
        }
      }

      const tolerance = 8 / view.scale
      const hitId = editor.hitTest(worldX, worldY, tolerance)
      if (hitId !== null) {
        if (event.shiftKey) {
          // Shift + 点：已选中就移出选择集；未选中则加进来
          if (editor.selection.has(hitId)) {
            editor.removeSelection([hitId])
            refresh()
            return
          }
          editor.select(hitId, true)
        } else if (!editor.selection.has(hitId)) {
          editor.select(hitId, false)
        }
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
      if (drag.mode === 'grip') {
        if (Math.abs(screenX - drag.startX) + Math.abs(screenY - drag.startY) > 3) drag.moved = true
        drag.endWorldX = worldX
        drag.endWorldY = worldY
        const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
        for (const saved of drag.snapshot) {
          const entity = byId.get(saved.id)
          if (entity) entity.points = [...saved.points]
        }
        for (const { id, points } of editor.gripPreview(drag.grip, worldX, worldY)) {
          const entity = byId.get(id)
          if (entity) entity.points = [...points]
        }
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
        entity.points = translateEntity({ ...entity, points: saved.points }, dx, dy).points
      }
      draw()
    }

    const onPointerUp = (event) => {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
      if (drag === null) return

      if (drag.mode === 'grip') {
        const grip = drag.grip
        const moved = drag.moved
        const worldX = drag.endWorldX
        const worldY = drag.endWorldY
        const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
        for (const saved of drag.snapshot) {
          const entity = byId.get(saved.id)
          if (entity) entity.points = [...saved.points]
        }
        drag = null
        hoverGrip = null
        if (moved) {
          const changed = editor.stretchGrip(grip, worldX, worldY)
          flashStatus(changed > 0 ? `夹点拉伸 ${changed} 个图元` : '夹点没有产生有效几何')
        }
        refresh()
        return
      }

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
        if (box.additive) {
          // Shift + 框选：从选择集里移除（AutoCAD 习惯）
          const removed = editor.removeSelection(ids)
          flashStatus(`${mode === 'window' ? '窗口' : '交叉'}移除 · ${removed} 个图元`)
        } else {
          editor.setSelection(ids)
          flashStatus(
            `${mode === 'window' ? '窗口选择' : '交叉选择'} · 选中 ${ids.length} 个图元`,
          )
        }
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
          let dx = first.current[0] - first.saved.points[0]
          let dy = first.current[1] - first.saved.points[1]
          // 正交：拖动时只保留位移较大的那个方向（AutoCAD 行为）
          if (orthoEnabled) {
            if (Math.abs(dx) >= Math.abs(dy)) dy = 0
            else dx = 0
          }
          editor.moveSelected(dx, dy)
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
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || event.target?.isContentEditable) {
        return
      }

      // AutoCAD 的功能键：F3 捕捉、F7 栅格、F8 正交
      if (event.key === 'F3') {
        event.preventDefault()
        handleCommand('cmd:osnap')
        return
      }
      if (event.key === 'F7') {
        event.preventDefault()
        handleCommand('cmd:grid')
        return
      }
      if (event.key === 'F8') {
        event.preventDefault()
        handleCommand('cmd:ortho')
        return
      }

      if (event.key === 'Escape') {
        if (drag !== null && drag.mode === 'grip') {
          // 拖动中按 Esc：还原几何
          const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
          for (const saved of drag.snapshot) {
            const entity = byId.get(saved.id)
            if (entity) entity.points = [...saved.points]
          }
          drag = null
          hoverGrip = null
          refresh()
          return
        }
        // 第一次 Esc 取消当前命令，再按一次清空选择（AutoCAD 习惯）
        if (tool !== 'select' || session !== null) {
          session?.cancel()
          pending.id = null
          setTool('select')
        } else {
          editor.clearSelection()
          refresh()
        }
        return
      }

      if (event.key === 'Enter' || event.key === ' ') {
        if (session !== null && session.started) {
          event.preventDefault()
          commit(session.finish())
          refresh()
          return
        }
        // 空闲时 Enter / 空格重复上一个命令（AutoCAD 习惯）
        if (lastCommand !== null) {
          event.preventDefault()
          handleCommand(lastCommand)
        }
        return
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        editor.setSelection(editor.visibleEntities().map((entity) => entity.id))
        refresh()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void runImmediate('cmd:export')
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
        return ok(`已导出 ${payload.bytes} 字节`)
      } catch (failure) {
        return noChange(`导出失败：${failure.message}`)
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
      /** 供工具调用方：改完图元后统一重绘（工具只碰 editor，不碰绘制）。 */
      refresh() {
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
        return runRegistered('tool:break', points)
      },
      /** 供测试与外部脚本：全部交点处批量打断（走服务端几何内核）。 */
      breakAtIntersections() {
        return runImmediate('cmd:breakIntersections')
      },
      /** 供测试与外部脚本：批量修剪（选中是目标，其余可见图元是边界）。 */
      batchTrim() {
        return runImmediate('cmd:batchTrim')
      },
      /** 供测试与外部脚本：批量延伸（选中是目标，其余可见图元是边界）。 */
      batchExtend() {
        return runImmediate('cmd:batchExtend')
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
      /** 供测试与外部脚本：当前选中图元的夹点。 */
      grips() {
        return editor.grips()
      },
      /** 供测试与外部脚本：全选可见图元（Ctrl+A 的等价物）。 */
      selectAll() {
        editor.setSelection(editor.visibleEntities().map((entity) => entity.id))
        refresh()
        return editor.selection.size
      },
      /** 供测试与外部脚本：执行一个注册表命令（含开关）。 */
      runCommand(commandId) {
        handleCommand(commandId)
        return COMMANDS[commandId] === undefined ? null : { commandId }
      },
      /** 外壳功能区按钮的统一入口；返回命令是否存在（不存在不抛错）。 */
      executeCommand,
      /** 外壳功能区读的可用性/勾选快照。 */
      commandState,
      /** 供测试与外部脚本：当前交互状态快照。 */
      state() {
        return {
          tool,
          snapEnabled,
          orthoEnabled,
          gridEnabled,
          selected: editor.selection.size,
        }
      },
      /** 供测试与外部脚本：环形阵列选中图元（绕 (cx, cy)）。 */
      arrayPolarSelection(count, angle, cx, cy) {
        return editor.arrayPolarSelected(cx, cy, count, angle)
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
        return runRegistered('tool:trim', { x, y })
      },
      /** 供测试与外部脚本：在 (x, y) 处延伸（与工具走同一条代码路径）。 */
      extend(x, y) {
        return runRegistered('tool:extend', { x, y })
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

    // 首屏状态：setTool('select') 内部会 refresh()，派发第一次状态事件，
    // 外壳功能区的勾选/可用性因此与视口实际开关一致（不需要在这里逐个 setToggle）。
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
      contextMenu.dispose()
      if (window.__draftViewportApi === api) window.__draftViewportApi = undefined
      // 视口没了：让外壳按钮立刻变成"视口尚未就绪"（而不是留着一组对旧视口
      // 有效的按钮）。派发放在清空 __draftViewportApi 之后。
      notifyStateChanged()
      wrapper.remove()
    }
  },
}

