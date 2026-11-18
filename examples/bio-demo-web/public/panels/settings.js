/**
 * 设置分区。
 *
 * 齿轮入口在左栏（平台所有），但设置页里的**分区是插件注册的**——
 * 平台只提供这个扩展点，不知道"变形放大倍数"是什么。
 */
import { store } from '../store.js'

/** 显示相关的设置。 */
export const displaySettings = {
  id: 'bio.display',
  title: '显示',
  order: 10,
  render(container) {
    const scaleField = document.createElement('label')
    scaleField.className = 'bio-field'
    const scaleLabel = document.createElement('span')
    const scaleInput = document.createElement('input')
    scaleInput.type = 'range'
    scaleInput.min = '0'
    scaleInput.max = '600'
    scaleInput.step = '10'
    scaleInput.value = String(store.scale)
    const syncLabel = () => {
      scaleLabel.innerHTML = `变形放大 <b style="color:#d8e2ec">${store.scale}×</b>`
    }
    syncLabel()
    scaleInput.addEventListener('input', () => {
      store.setScale(scaleInput.value)
    })
    scaleField.append(scaleLabel, scaleInput)

    const ghostRow = document.createElement('label')
    ghostRow.className = 'bio-field-row'
    const ghostInput = document.createElement('input')
    ghostInput.type = 'checkbox'
    ghostInput.checked = store.showUndeformed
    ghostInput.addEventListener('change', () => store.setShowUndeformed(ghostInput.checked))
    const ghostText = document.createElement('span')
    ghostText.textContent = '显示原始构架（半透明）'
    ghostRow.append(ghostInput, ghostText)

    container.append(scaleField, ghostRow)

    const unsubscribe = store.subscribe(() => {
      syncLabel()
      if (scaleInput.value !== String(store.scale)) scaleInput.value = String(store.scale)
      if (ghostInput.checked !== store.showUndeformed) ghostInput.checked = store.showUndeformed
    })
    return () => unsubscribe()
  },
}

/** 模型与单位（平台级约定，只读展示）。 */
export const modelSettings = {
  id: 'bio.model',
  title: '模型与单位',
  order: 20,
  render(container) {
    const info = document.createElement('dl')
    info.className = 'bio-kv'
    for (const [key, value] of [
      ['长度单位', '米（m）'],
      ['截面记号', '毫米（解析时一次换算）'],
      ['坐标系', '右手系，Z 轴向上'],
      ['自由度', '每结点 6（3 平动 + 3 转动）'],
    ]) {
      const dt = document.createElement('dt')
      dt.textContent = key
      const dd = document.createElement('dd')
      dd.textContent = value
      info.append(dt, dd)
    }
    container.append(info)

    const note = document.createElement('p')
    note.className = 'bio-muted'
    note.style.cssText = 'margin:10px 0 0;font-size:11px'
    note.textContent =
      '这些是平台级约定（L1s 共享基础服务），不属于任何单个专业插件。'
    container.append(note)
  },
}
