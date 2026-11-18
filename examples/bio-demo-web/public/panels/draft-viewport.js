/**
 * 图纸视口面板（主屏槽位）。
 *
 * 2D 图纸用 Canvas 2D 画，不用 three.js——线框图纸不需要 3D 场景图，
 * Canvas 2D 更简单也更快。
 *
 * 面板只负责**画**：几何来自 `/api/draft`（服务端用 draft-rs 解析），
 * 没有在浏览器里解析 DXF。
 */

/** 图层配色（按 DXF 颜色索引近似）。 */
const LAYER_COLORS = {
  轴网: '#5f6b78',
  柱: '#ff8080',
  梁: '#4cc2ff',
  标注: '#d8e2ec',
  0: '#8e9aa8',
}

function colorOf(layer) {
  return LAYER_COLORS[layer] ?? '#8e9aa8'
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

    const hud = document.createElement('div')
    hud.style.cssText =
      'position:absolute;left:12px;top:12px;padding:5px 9px;border-radius:4px;' +
      'background:rgba(13,18,24,.82);border:1px solid #26313d;color:#7d8b9a;font-size:11px;' +
      'line-height:1.5'
    wrapper.append(hud)

    const status = document.createElement('div')
    status.style.cssText =
      'position:absolute;left:12px;bottom:12px;padding:5px 9px;border-radius:4px;' +
      'background:rgba(13,18,24,.82);border:1px solid #26313d;color:#7d8b9a;font-size:11px'
    wrapper.append(status)

    const state = {
      drawing: null,
      hiddenLayers: new Set(),
      /** 视图变换：屏幕 = (世界 * scale) + offset */
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      error: null,
    }

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio, 2)
      const width = wrapper.clientWidth || 1
      const height = wrapper.clientHeight || 1
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      draw()
    }

    /** 世界坐标 → 屏幕坐标（注意 Y 翻转：CAD 的 y 向上，屏幕的 y 向下）。 */
    const toScreen = (x, y) => [
      wrapper.clientWidth / 2 + (x * state.scale + state.offsetX),
      wrapper.clientHeight / 2 - (y * state.scale + state.offsetY),
    ]

    const fit = () => {
      const drawing = state.drawing
      if (!drawing?.bbox) return
      const { minX, minY, maxX, maxY } = drawing.bbox
      const width = wrapper.clientWidth || 1
      const height = wrapper.clientHeight || 1
      const spanX = Math.max(maxX - minX, 1e-6)
      const spanY = Math.max(maxY - minY, 1e-6)
      const padding = 0.88
      state.scale = Math.min((width / spanX) * padding, (height / spanY) * padding)
      state.offsetX = -((minX + maxX) / 2) * state.scale
      state.offsetY = -((minY + maxY) / 2) * state.scale
    }

    const draw = () => {
      const width = wrapper.clientWidth || 1
      const height = wrapper.clientHeight || 1
      context.clearRect(0, 0, width, height)
      context.fillStyle = '#10151c'
      context.fillRect(0, 0, width, height)

      if (state.error) {
        context.fillStyle = '#ff6b6b'
        context.font = '13px system-ui, sans-serif'
        context.fillText(state.error, 16, height / 2)
        return
      }
      const drawing = state.drawing
      if (!drawing) {
        context.fillStyle = '#7d8b9a'
        context.font = '13px system-ui, sans-serif'
        context.fillText('正在读取图纸…', 16, height / 2)
        return
      }

      context.lineWidth = 1.2
      let drawn = 0
      for (const entity of drawing.entities) {
        if (state.hiddenLayers.has(entity.layer)) continue
        drawn++
        context.strokeStyle = colorOf(entity.layer)
        context.fillStyle = colorOf(entity.layer)
        const points = entity.points

        switch (entity.kind) {
          case 'line': {
            if (points.length < 4) break
            const [x1, y1] = toScreen(points[0], points[1])
            const [x2, y2] = toScreen(points[2], points[3])
            context.beginPath()
            context.moveTo(x1, y1)
            context.lineTo(x2, y2)
            context.stroke()
            break
          }
          case 'circle': {
            if (points.length < 3) break
            const [cx, cy] = toScreen(points[0], points[1])
            context.beginPath()
            context.arc(cx, cy, Math.max(points[2] * state.scale, 0.5), 0, Math.PI * 2)
            context.stroke()
            break
          }
          case 'arc': {
            if (points.length < 5) break
            const [cx, cy] = toScreen(points[0], points[1])
            context.beginPath()
            // 屏幕 y 轴向下，角度取反
            context.arc(cx, cy, Math.max(points[2] * state.scale, 0.5), -points[3], -points[4])
            context.stroke()
            break
          }
          case 'polyline': {
            if (points.length < 4) break
            context.beginPath()
            for (let i = 0; i + 1 < points.length; i += 2) {
              const [x, y] = toScreen(points[i], points[i + 1])
              if (i === 0) context.moveTo(x, y)
              else context.lineTo(x, y)
            }
            context.stroke()
            break
          }
          case 'text': {
            if (points.length < 2) break
            const [x, y] = toScreen(points[0], points[1])
            // 文字高度未知，用固定屏幕字号保证可读
            context.font = '11px system-ui, sans-serif'
            context.textAlign = 'center'
            context.textBaseline = 'middle'
            context.fillText(entity.text ?? '', x, y)
            break
          }
          default:
            break
        }
      }

      hud.innerHTML =
        `${drawing.title} <span style="color:#26313d">|</span> ${drawing.format.toUpperCase()} ` +
        `<span style="color:#26313d">|</span> ${drawing.backend}`
      status.textContent =
        `图元 ${drawn}/${drawing.entities.length} · 图层 ${drawing.layers.length}` +
        (drawing.skipped > 0 ? ` · 未处理 ${drawing.skipped}` : '') +
        ` · ${drawing.elapsedMs} ms`
    }

    // ── 交互：拖拽平移、滚轮缩放 ────────────────────────────────
    let dragging = null
    const onPointerDown = (event) => {
      dragging = { x: event.clientX, y: event.clientY, ox: state.offsetX, oy: state.offsetY }
      canvas.setPointerCapture(event.pointerId)
    }
    const onPointerMove = (event) => {
      if (!dragging) return
      state.offsetX = dragging.ox + (event.clientX - dragging.x)
      state.offsetY = dragging.oy - (event.clientY - dragging.y)
      draw()
    }
    const onPointerUp = (event) => {
      dragging = null
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    }
    const onWheel = (event) => {
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      // 光标相对视口中心的位置
      const px = event.clientX - rect.left - wrapper.clientWidth / 2
      const py = event.clientY - rect.top - wrapper.clientHeight / 2

      // 屏幕 ↔ 世界的可逆变换（注意 y 轴翻转）：
      //   screenX = px 方向:  centerX + worldX*scale + offsetX
      //   screenY = py 方向:  worldY*scale + offsetY   （py 向下为正，故取反）
      const worldX = (px - state.offsetX) / state.scale
      const worldY = (-py - state.offsetY) / state.scale

      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
      const nextScale = state.scale * factor

      // 保持光标下的世界点不动
      state.offsetX = px - worldX * nextScale
      state.offsetY = -py - worldY * nextScale
      state.scale = nextScale
      draw()
    }

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('wheel', onWheel, { passive: false })

    const observer = new ResizeObserver(resize)
    observer.observe(wrapper)

    // 供图层面板与"适应窗口"按钮调用
    const api = {
      setHiddenLayers(hidden) {
        state.hiddenLayers = hidden
        draw()
      },
      fit() {
        fit()
        draw()
      },
    }
    // 图层面板在另一个槽位，跨槽位通信只通过这个约定入口
    window.__draftViewportApi = api

    fetch('/api/draft?name=plan')
      .then(async (response) => {
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}))
          throw new Error(payload.error ?? `读取图纸失败（HTTP ${response.status}）`)
        }
        return response.json()
      })
      .then((drawing) => {
        state.drawing = drawing
        // 便于分享/截图：?hide=轴网,梁 预先关闭若干图层
        const hideParam = new URLSearchParams(location.search).get('hide')
        if (hideParam) {
          for (const layer of hideParam.split(',').map((s) => s.trim()).filter(Boolean)) {
            state.hiddenLayers.add(layer)
          }
        }
        fit()
        draw()
        window.dispatchEvent(new CustomEvent('bio:draft-loaded', { detail: drawing }))
      })
      .catch((error) => {
        state.error = `图纸加载失败：${error.message}`
        draw()
        window.dispatchEvent(new CustomEvent('bio:draft-failed', { detail: String(error.message) }))
      })

    resize()

    return () => {
      observer.disconnect()
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('wheel', onWheel)
      if (window.__draftViewportApi === api) window.__draftViewportApi = undefined
      wrapper.remove()
    }
  },
}
