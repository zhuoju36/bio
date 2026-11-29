/**
 * 三维 CAD 验收脚本的**功能区（Ribbon）定位助手**。
 *
 * P213 把 CAD 命令从原来单一的「模型」页重排到 10 个标签页
 * （文件 / 编辑 / 视图 / 曲线 / 曲面 / 实体 / 网格 / 注释 / 变换 / 工具）。
 * 命令按钮所在的标签页不再由脚本硬编码，而是按命令 id 逐页查找：
 * 点开每一页可见的标签，看该命令按钮是否在当前页可见；找到即返回。
 *
 * 这样脚本只依赖功能区按钮的 `[data-command="..."]` 这个稳定契约，
 * 不需要知道某条命令属于哪个业务页，后续再调整页签归属也不用改脚本。
 */

/**
 * 切到包含指定命令的标签页。
 *
 * @param {import('/home/zhuoju36/dev/node_modules/playwright/index.mjs').Page} page
 * @param {string} commandId 功能区命令 id（如 `cad3d.geo.point`）
 * @returns {Promise<boolean>} 找到可见按钮并已切到对应页时返回 true
 */
export async function activateTabForCommand(page, commandId) {
  const tabs = page.locator('.bio-shell-ribbon-tab')
  const count = await tabs.count()
  for (let i = 0; i < count; i += 1) {
    const tab = tabs.nth(i)
    if ((await tab.isVisible()) !== true) continue
    await tab.click()
    // 只用功能区按钮：状态栏项也带 `data-command`（如剖切/斑马线/捕捉），
    // 直接查 `[data-command]` 会同时命中两处，点击时触发 strict mode 冲突。
    const button = ribbonButton(page, commandId)
    if ((await button.count()) > 0 && (await button.first().isVisible())) return true
  }
  return false
}

/** 功能区里的命令按钮（与状态栏项区分；状态栏项复用 `data-command`）。 */
function ribbonButton(page, commandId) {
  return page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
}

/**
 * 切到命令所在页并点击命令按钮。
 *
 * @param {import('/home/zhuoju36/dev/node_modules/playwright/index.mjs').Page} page
 * @param {string} commandId 功能区命令 id
 */
export async function clickCommand(page, commandId) {
  if ((await activateTabForCommand(page, commandId)) !== true) {
    throw new Error(`功能区找不到命令 ${commandId}`)
  }
  await ribbonButton(page, commandId).click()
}
