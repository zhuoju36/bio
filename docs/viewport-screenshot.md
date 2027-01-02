# 三维视口截图（结构 / CAD3D / BIM）

> 入口都在各 3D 工作台的「视图」页（BIM 是「查看」页）：**截图**。
> 保存当前视口区域的 PNG，不写项目文档、不进撤销栈。

## 用户行为

- **结构设计**：`视图 → 截图`，命令 id `struct.view.screenshot`；
- **三维 CAD / 建模 / 建筑方案**：`视图 → 截图`，命令 id `cad3d.view.screenshot`；
- **BIM 查看**：`查看 → 截图`，命令 id `bim.screenshot`（没有 IFC 链接时按钮禁用）。

截图包含视口根节点内**当前看到的内容**：WebGL 画面、相机视角、背景、
选择/结果着色、坐标轴、结果色标/图例、视口 HUD 与提示层。不包含左侧模型树、
右侧属性面板、功能区和浏览器外壳。文件名形如
`BiO-struct-20261224-083107.png`，时间戳取本地时间；前缀分别是 `struct` /
`cad3d` / `bim`。成功后顶部 toast 报告文件名。

- 默认输出倍率 = `min(devicePixelRatio, 2)`；2× 屏幕上导出 2× 像素；
- 单边最多 8192 px，超过时自动降低倍率；
- 截图不修改相机、选择、结果或任何项目数据。

## 实现

- `@building-in-one/bio-viewport` 导出
  - `captureViewportScreenshot(root, options)`：返回 `{ blob, filename, width,
    height, includedOverlays }`，不下载；
  - `saveViewportScreenshot(root, options)`：捕获并触发浏览器下载；
  - `viewportScreenshotFilename(prefix, now?)` / `sanitizeScreenshotPrefix`。
- 捕获时把视口内每个 `<canvas>` 的当前像素转成 `<img>`，克隆视口根节点，
  将页面同源 CSS 与克隆一起放入 SVG `foreignObject`，以 **data URL** 载入
  （Chromium 下 blob URL 会污染 canvas），再栅格化到输出 canvas。样式表里
  含 `url(` 的规则（远端字体/背景图）会被跳过，避免 canvas 污染。
- 结构视口、CAD3D 视口在创建 renderer 时显式开启
  `preserveDrawingBuffer`（BIM 原本已开启），否则异步读取 WebGL 像素会得到
  空图。`?bioViewportHost=legacy` 回退路径同样开启。
- 若 SVG `foreignObject` 栅格化失败（例如浏览器不支持或页面外链资源污染），
  自动降级为**只保存 WebGL 画布**，返回 `includedOverlays: false`；三个命令
  都会把降级路径在 toast 中明确说出（“仅三维画面，叠加层降级”），不静默。
- 结构/ CAD3D 的截图经各自视口实例执行（它们拥有根节点/画布）；BIM 经
  `project-store.getViewportRoot()` 取到主视口根节点。

## 验收

```bash
pnpm run build
node docs/ui-mockups/real/viewport-screenshot-acceptance.mjs
```

脚本为 `struct` / `modeling` / `bim` 各起一个隔离服务，真实点击截图命令：
检查文件名、PNG 尺寸、DOM 叠加层进入图片、成功回执和未捕获异常；
结果写 `docs/ui-mockups/real/viewport-screenshot-verify-log.txt`。
本功能当前实测 **33/33 PASS**（2026-12-24，Chromium headless）。

相关单元测试：
- `packages/bio-viewport/src/screenshot.test.ts`（文件名/前缀）；
- `packages/bio-plugin-struct/client/view-commands.test.js`（截图回执与不可用路径）；
- `packages/bio-plugin-cad3d/client/test/geo-edit-commands.test.js`、
  `ribbon-layout.test.js`（命令与布局计数）；
- `packages/bio-plugin-bim/client/ribbon.test.js`（命令与无视口提示）。
