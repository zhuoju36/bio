/**
 * 图纸视口面板（主屏槽位）。
 *
 * 2D 图纸用 Canvas 2D 画，不用 three.js——线框图纸不需要 3D 场景图。
 *
 * 面板只负责**画与交互**：
 *  - 几何来自 `/api/draft`（服务端用 draft-rs 解析，浏览器不解析 DXF）；
 *  - 编辑状态在 `DraftEditor` 里，撤销/重做复用 bio-core 的 `CommandStack`。
 */
import { DraftEditor } from '../draft/editor.js'

/** 图层配色（按 DXF 颜色索引近似）。 */
const LAYER_COLORS = {
  轴网: '#5f6b78',
  柱: '#ff8080',
  梁: '#4cc2ff',
  标注: '#d8e2ec',
  0: '#8e9aa8',
}
const SELECTED_COLOR = '#ffb454'

function colorOf(layer) {
  return LAYER_COLORS[layer] ?? '#8e9aa8'
}

function toolButton(label, title) {
  const element = document.createElement('button')
  element.type = 'button'
  element.textContent = label
  if (title) element.title = title
  element.style.cssText =
    'padding:4px 10px;border:1px solid #26313d;border-radius:4px;background:#0d1218;' +
    'color:#7d8b9a;font:inherit;font-size:11px;cursor:pointer'
  return element
}

export const draftViewportPanel = {
  id: 'draft-viewport',
  title: '图纸',
  slot: 'main',
  order: 20,
  icon: '▱',
  mount(container) {
    const wrapper = document.createElement('div')
    wrapper.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:#10151c'
    container.append(wrapper)

    const canvas = document.createElement('canvas')
    canvas.style.cssText = 'display:block;width:100%;height:100%'
    wrapper.append(canvas)
    const context = canvas.getContext('2d')

    // ── 工具条 ────────────────────────────────────────────────
    const toolbar = document.createElement('div')
    toolbar.style.cssText =
      'position:absolute;left:12px;top:12px;display:flex;gap:6px;align-items:center;' +
      'padding:6px 8px;border-radius:4px;background:rgba(13,18,24,.9);border:1px solid #26313d'
    wrapper.append(toolbar)

    const selectButton = toolButton('选择', '选择图元（Esc 取消）')
    const lineButton = toolButton('画线', '两次点击画一条线')
    const deleteButton = toolButton('删除', '删除选中（Delete）')
    const undoButton = toolButton('撤销', '撤销（Ctrl+Z）')
    const redoButton = toolButton('重做', '重做（Ctrl+Shift+Z）')
    const fitButton = toolButton('适应窗口', '缩放到全图')
    const exportButton = toolButton('导出 DXF', '把当前图元存回 DXF（经服务端）')
    const extractButton = toolButton('提取构件', '结构专业：从图纸提取梁柱（规则归专业）')
    const rule = () => {
      const line = document.createElement('span')
      line.style.cssText = 'width:1px;height:16px;background:#26313d'
      return line
    }
    toolbar.append(
      selectButton, lineButton, rule(), deleteButton, undoButton, redoButton,
      rule(), fitButton, exportButton, extractButton,
    )

    const hud = document.createElement('div')
    hud.style.cssText =
      'position:absolute;right:12px;top:12px;padding:5px 9px;border-radius:4px;' +
      'background:rgba(13,18,24,.82);border:1px solid #26313d;color:#7d8b9a;font-size:11px'
    wrapper.append(hud)

    const status = document.createElement('div')
    status.style.cssText =
      'position:absolute;left:12px;bottom:12px;padding:5px 9px;border-radius:4px;' +
      'background:rgba(13,18,24,.82);border:1px solid #26313d;color:#7d8b9a;font-size:11px'
    wrapper.append(status)

    // ── 状态 ──────────────────────────────────────────────────
    const editor = new DraftEditor()
    const view = { scale: 1, offsetX: 0, offsetY: 0 }
    const hover = { x: 0, y: 0 }
    let tool = 'select'
    let drag = null
    let lineStart = null
    let drawing = null
    let error = null
    /** 最近一次「提取构件」的结果；由 draw() 统一渲染，避免被重绘覆盖 */
    let lastExtract = null

    const width = () => wrapper.clientWidth || 1
    const height = () => wrapper.clientHeight || 1

    /** 世界坐标 → 屏幕坐标（CAD 的 y 向上，屏幕 y 向下）。 */
    const toScreen = (x, y) => [
      width() / 2 + x * view.scale + view.offsetX,
      height() / 2 - (y * view.scale + view.offsetY),
    ]

    /** 屏幕坐标 → 世界坐标。 */
    const toWorld = (screenX, screenY) => {
      const px = screenX - width() / 2
      const py = screenY - height() / 2
      return [(px - view.offsetX) / view.scale, (-py - view.offsetY) / view.scale]
    }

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
      for (const entity of visible) {
        const selected = editor.selection.has(entity.id)
        context.strokeStyle = selected ? SELECTED_COLOR : colorOf(entity.layer)
        context.fillStyle = context.strokeStyle
        context.lineWidth = selected ? 2.2 : 1.2
        const p = entity.points

        if (entity.kind === 'line') {
          if (p.length < 4) continue
          const [x1, y1] = toScreen(p[0], p[1])
          const [x2, y2] = toScreen(p[2], p[3])
          context.beginPath()
          context.moveTo(x1, y1)
          context.lineTo(x2, y2)
          context.stroke()
        } else if (entity.kind === 'circle') {
          if (p.length < 3) continue
          const [cx, cy] = toScreen(p[0], p[1])
          context.beginPath()
          context.arc(cx, cy, Math.max(p[2] * view.scale, 0.5), 0, Math.PI * 2)
          context.stroke()
        } else if (entity.kind === 'arc') {
          if (p.length < 5) continue
          const [cx, cy] = toScreen(p[0], p[1])
          context.beginPath()
          context.arc(cx, cy, Math.max(p[2] * view.scale, 0.5), -p[3], -p[4])
          context.stroke()
        } else if (entity.kind === 'polyline') {
          if (p.length < 4) continue
          context.beginPath()
          for (let i = 0; i + 1 < p.length; i += 2) {
            const [x, y] = toScreen(p[i], p[i + 1])
            if (i === 0) context.moveTo(x, y)
            else context.lineTo(x, y)
          }
          context.stroke()
        } else if (entity.kind === 'text') {
          if (p.length < 2) continue
          const [x, y] = toScreen(p[0], p[1])
          context.font = '11px system-ui, sans-serif'
          context.textAlign = 'center'
          context.textBaseline = 'middle'
          context.fillText(entity.text ?? '', x, y)
        }
      }

      // 画线预览
      if (lineStart) {
        const [sx, sy] = toScreen(lineStart.x, lineStart.y)
        context.strokeStyle = '#4cc2ff'
        context.setLineDash([4, 4])
        context.beginPath()
        context.moveTo(sx, sy)
        context.lineTo(hover.x, hover.y)
        context.stroke()
        context.setLineDash([])
      }

      hud.textContent =
        `${drawing.title} · ${drawing.format.toUpperCase()} · ${drawing.backend}` +
        (tool === 'line' ? ' · 点击两点画线' : '')
      status.textContent =
        `工具 ${{ select: '选择', line: '画线' }[tool] ?? tool}` +
        ` · 图元 ${visible.length}/${editor.entities.length}` +
        ` · 选中 ${editor.selection.size} · 可撤销 ${editor.stack.size}` +
        (drawing.skipped > 0 ? ` · 未处理 ${drawing.skipped}` : '') +
        (lastExtract
          ? `　│ 已提取 ${lastExtract.members} 构件（梁 ${lastExtract.beams}/柱 ${lastExtract.columns}）` +
            ` → ${lastExtract.nodes} 结点 / ${lastExtract.elements} 单元 · ${lastExtract.elapsedMs} ms`
          : '')
    }

    const syncButtons = () => {
      const paint = (element, active) => {
        element.style.background = active ? '#1d4a63' : '#0d1218'
        element.style.borderColor = active ? '#4cc2ff' : '#26313d'
        element.style.color = active ? '#d8e2ec' : '#7d8b9a'
      }
      paint(selectButton, tool === 'select')
      paint(lineButton, tool === 'line')
      const disable = (element, disabled) => {
        element.disabled = disabled
        element.style.opacity = disabled ? '0.4' : '1'
        element.style.cursor = disabled ? 'not-allowed' : 'pointer'
      }
      disable(deleteButton, editor.selection.size === 0)
      disable(undoButton, !editor.stack.canUndo)
      disable(redoButton, !editor.stack.canRedo)
      canvas.style.cursor = tool === 'line' ? 'crosshair' : 'default'
    }

    const refresh = () => {
      syncButtons()
      draw()
    }

    const setTool = (next) => {
      tool = next
      lineStart = null
      refresh()
    }

    // ── 指针交互 ──────────────────────────────────────────────
    const localPoint = (event) => {
      const rect = canvas.getBoundingClientRect()
      return { screenX: event.clientX - rect.left, screenY: event.clientY - rect.top }
    }

    const onPointerDown = (event) => {
      const { screenX, screenY } = localPoint(event)
      const [worldX, worldY] = toWorld(screenX, screenY)

      if (tool === 'line') {
        if (!lineStart) {
          lineStart = { x: worldX, y: worldY }
          draw()
          return
        }
        editor.addLine(lineStart.x, lineStart.y, worldX, worldY, editor.inkLayer)
        lineStart = null
        refresh()
        return
      }

      const tolerance = 7 / view.scale
      const hitId = editor.hitTest(worldX, worldY, tolerance)

      if (hitId !== null) {
        const alreadySelected = editor.selection.has(hitId)
        if (!alreadySelected) editor.select(hitId, event.shiftKey)
        // 记录起点快照，拖动超过阈值才落成移动命令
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

      editor.clearSelection()
      drag = {
        mode: 'pan',
        startX: screenX,
        startY: screenY,
        originX: view.offsetX,
        originY: view.offsetY,
      }
      canvas.setPointerCapture(event.pointerId)
      refresh()
    }

    const onPointerMove = (event) => {
      const { screenX, screenY } = localPoint(event)
      hover.x = screenX
      hover.y = screenY

      if (!drag) {
        if (lineStart) draw()
        return
      }

      if (drag.mode === 'pan') {
        view.offsetX = drag.originX + (screenX - drag.startX)
        view.offsetY = drag.originY - (screenY - drag.startY)
        draw()
        return
      }

      // move：位移相对起点快照计算，避免累积误差
      const dx = (screenX - drag.startX) / view.scale
      const dy = -(screenY - drag.startY) / view.scale
      if (Math.abs(screenX - drag.startX) + Math.abs(screenY - drag.startY) > 3) {
        drag.moved = true
      }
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
      if (!drag) return

      if (drag.mode === 'move' && drag.moved) {
        // 把预览还原，再用 moveSelected 施加：位移成为一条可撤销命令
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
          const dx = first.current[0] - first.saved.points[0]
          const dy = first.current[1] - first.saved.points[1]
          editor.moveSelected(dx, dy)
        }
      }
      drag = null
      refresh()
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

    // ── 键盘 ──────────────────────────────────────────────────
    const onKeyDown = (event) => {
      const tag = document.activeElement?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return

      if (event.key === 'Escape') {
        lineStart = null
        editor.clearSelection()
        setTool('select')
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

    selectButton.addEventListener('click', () => setTool('select'))
    lineButton.addEventListener('click', () => setTool('line'))
    deleteButton.addEventListener('click', () => {
      if (editor.deleteSelected() > 0) refresh()
    })
    undoButton.addEventListener('click', () => {
      if (editor.undo()) refresh()
    })
    redoButton.addEventListener('click', () => {
      if (editor.redo()) refresh()
    })
    fitButton.addEventListener('click', () => {
      fit()
      draw()
    })

    const doExtract = async () => {
      extractButton.disabled = true
      try {
        const response = await fetch('/api/draft/extract', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'plan' }),
        })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error ?? '提取失败')
        lastExtract = payload
        draw()
        window.dispatchEvent(new CustomEvent('bio:draft-extracted', { detail: payload }))
      } catch (failure) {
        lastExtract = null
        error = null
        status.textContent = `提取失败：${failure.message}`
      } finally {
        extractButton.disabled = false
      }
    }

    extractButton.addEventListener('click', () => void doExtract())
    window.addEventListener('bio:auto-extract', () => void doExtract())

    exportButton.addEventListener('click', async () => {
      exportButton.disabled = true
      exportButton.style.opacity = '0.5'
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

        // 触发下载
        const binary = atob(payload.data)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        const blob = new Blob([bytes], { type: 'application/dxf' })
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        link.download = 'bio-export.dxf'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)

        status.textContent = `已导出 ${payload.bytes} 字节 · ${payload.elapsedMs} ms`
      } catch (error) {
        status.textContent = `导出失败：${error.message}`
      } finally {
        exportButton.disabled = false
        exportButton.style.opacity = '1'
      }
    })

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('wheel', onWheel, { passive: false })

    const observer = new ResizeObserver(() => {
      // 「提取构件」是结构专业的能力：当前 profile 没装结构插件时不该出现假按钮
    fetch('/api/profile')
      .then((response) => (response.ok ? response.json() : null))
      .then((profile) => {
        if (profile !== null && profile.capabilities?.struct !== true) extractButton.remove()
      })
      .catch(() => {})

    const dpr = Math.min(window.devicePixelRatio, 2)
      canvas.width = Math.round(width() * dpr)
      canvas.height = Math.round(height() * dpr)
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      draw()
    })
    observer.observe(wrapper)

    const unsubscribe = editor.subscribe(() => refresh())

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
      /** 供测试与外部脚本调用 */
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
      /** 供外部脚本导出（返回字节数） */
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
        refresh()
        window.dispatchEvent(new CustomEvent('bio:draft-loaded', { detail: payload }))

        // 演示/截图用：在本面板内部处理，避免跨面板事件竞态
        if (new URLSearchParams(location.search).get('demo') === 'extract') {
          void doExtract()
        }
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
      window.removeEventListener('keydown', onKeyDown)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('wheel', onWheel)
      if (window.__draftViewportApi === api) window.__draftViewportApi = undefined
      wrapper.remove()
    }
  },
}
