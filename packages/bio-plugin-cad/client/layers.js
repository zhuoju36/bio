/**
 * 图层面板（右侧槽位）。
 *
 * 图纸的图层就是"跨专业共享"的最小单位：轴网、柱、梁、标注分属不同图层，
 * 各专业按图层取用自己关心的部分（这正是 §7 "提取规则归专业" 的入口）。
 */

const LAYER_COLORS = {
  轴网: '#5f6b78',
  柱: '#ff8080',
  梁: '#4cc2ff',
  标注: '#d8e2ec',
  0: '#8e9aa8',
}

export const draftLayersPanel = {
  id: 'draft-layers',
  title: '图纸图层',
  slot: 'right',
  order: 30,
  icon: '≡',
  mount(container) {
    const pad = document.createElement('div')
    pad.className = 'bio-panel-pad'
    container.append(pad)

    const drawingBox = document.createElement('div')
    const listBox = document.createElement('div')
    listBox.style.cssText = 'margin-top:12px;display:flex;flex-direction:column;gap:4px'
    const note = document.createElement('p')
    note.className = 'bio-muted'
    note.style.cssText = 'margin:12px 0 0;font-size:11px'
    note.textContent = '各专业按图层取用自己关心的部分——这正是"提取规则归专业"的入口。'
    pad.append(drawingBox, listBox, note)

    const hidden = new Set()
    let drawing = null

    const applyHidden = () => {
      // 视口在另一个槽位，通过约定入口调用
      window.__draftViewportApi?.setHiddenLayers(hidden)
    }

    const render = () => {
      drawingBox.textContent = ''
      listBox.textContent = ''
      if (!drawing) {
        drawingBox.className = 'bio-muted'
        drawingBox.textContent = '等待图纸…'
        return
      }
      drawingBox.className = ''
      const dl = document.createElement('dl')
      dl.className = 'bio-kv'
      for (const [key, value] of [
        ['图纸', drawing.title],
        ['格式', drawing.format.toUpperCase()],
        ['内核', `${drawing.backend} ${drawing.version}`],
        ['图元', String(drawing.entities.length)],
        ['未处理', String(drawing.skipped)],
        ['耗时', `${drawing.elapsedMs} ms`],
      ]) {
        const dt = document.createElement('dt')
        dt.textContent = key
        const dd = document.createElement('dd')
        dd.textContent = value
        dl.append(dt, dd)
      }
      drawingBox.append(dl)

      const counts = new Map()
      for (const entity of drawing.entities) {
        counts.set(entity.layer, (counts.get(entity.layer) ?? 0) + 1)
      }
      for (const layer of drawing.layers) {
        const row = document.createElement('label')
        row.style.cssText =
          'display:flex;align-items:center;gap:8px;padding:5px 8px;background:#0d1218;' +
          'border-radius:4px;cursor:pointer'
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        checkbox.checked = !hidden.has(layer)
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) hidden.delete(layer)
          else hidden.add(layer)
          applyHidden()
        })
        const swatch = document.createElement('span')
        swatch.style.cssText =
          `width:10px;height:10px;border-radius:2px;display:inline-block;` +
          `background:${LAYER_COLORS[layer] ?? '#8e9aa8'}`
        const name = document.createElement('span')
        name.textContent = layer
        name.style.flex = '1'
        const count = document.createElement('span')
        count.textContent = String(counts.get(layer) ?? 0)
        count.style.cssText = 'color:#7d8b9a;font-size:11px'
        row.append(checkbox, swatch, name, count)
        listBox.append(row)
      }
    }

    const onLoaded = (event) => {
      drawing = event.detail
      hidden.clear()
      render()
      applyHidden()
    }
    const onFailed = () => {
      drawing = null
      render()
    }
    window.addEventListener('bio:draft-loaded', onLoaded)
    window.addEventListener('bio:draft-failed', onFailed)

    render()

    return () => {
      window.removeEventListener('bio:draft-loaded', onLoaded)
      window.removeEventListener('bio:draft-failed', onFailed)
      pad.remove()
    }
  },
}
