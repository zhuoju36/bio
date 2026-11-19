/**
 * 结构插件的设置分区（本地界面部分）。
 *
 * 变形放大、原始构架显隐属于**结构视图**的偏好，因此归结构插件自己。
 * 插件配置参数不在这里——那些由后端 schema 派生，见 ADR-0013。
 */
/** 显示相关的设置。 */
export const displaySettings = {
  id: 'bio.display',
  title: '显示',
  description: '只影响本地视图，不改变模型。',
  order: 10,
  render(container) {
    const scaleField = document.createElement('label')
    scaleField.className = 'bio-config-field'
    const scaleLabel = document.createElement('span')
    scaleLabel.className = 'bio-config-label'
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
    scaleInput.addEventListener('input', () => store.setScale(scaleInput.value))
    scaleField.append(scaleLabel, scaleInput)

    const ghostRow = document.createElement('label')
    ghostRow.className = 'bio-config-toggle'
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

