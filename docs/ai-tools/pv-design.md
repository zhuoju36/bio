# 屋顶分布式光伏：项目、屋面与阵列（pv.* 工具）

> M0 只覆盖屋顶光伏的“项目—手工平面屋面—参数化顺屋面阵列”最小闭环；`pv.*` 工具与 `bio-plugin-pv-layout` 面板共用同一个项目会话，校验与几何派生由服务端 `bio-pv-core` 完成。安装 `pv` 基础包后可用，不包含气象、遮挡、发电量或结构验算。

## 1. 什么时候用

- 用户要在屋顶光伏基础包里查看当前项目、改一块平屋面尺寸、改一组组件阵列块参数，或把项目 JSON 交给/取出当前会话时使用。
- 工具只作用于**当前浏览器会话**里的光伏项目；文件「保存… / 打开…」仍由平台「光伏」页签的面板完成，工具本身不写文件。
- 这是 `pv` 基础包（`@building-in-one/bio-bundle-pv`）的能力，不在默认 `struct`、`arch-scheme` 或 `cad-only` 中；未安装基础包时不会出现 `pv.*` 工具。
- M0 不是发电量工具，也不能调用结构求解。不要把项目摘要当成 yield、PR 或规范符合性结论。

## 2. 五个工具怎么选

1. **`pv.get_project`**（read）：读取当前有效的 `PvProject`（`formatVersion=1`）与摘要。摘要字段为 `roofCount / surfaceCount / arrayCount / moduleSpecCount / moduleCount / dcCapacityKWp / moduleAreaM2`。改之前先读它。
2. **`pv.export_project`**（read）：返回当前项目 JSON 文本与建议文件名，供用户复制或后续文件保存；不写盘、不触发下载。
3. **`pv.import_project`**（reversible）：用完整项目 JSON 文本替换当前会话项目。失败时保留上一个有效项目并返回问题清单；这不是工作区文件打开，也不修改磁盘上的旧项目。
4. **`pv.update_roof`**（reversible）：把**第一块屋面平面的轮廓**重设为局部原点为左下角的矩形。参数 `widthM / heightM` 用**米**，写入项目时换算为毫米。它不自动移动或缩放阵列；阵列越界会被拒绝。
5. **`pv.update_array`**（reversible）：只改**第一组阵列块**的 `columns / rows`（1–1000 的整数）、可选 `orientation`（portrait / landscape）、`columnGapMm / rowGapMm`（mm，≥ 0）。不改组件规格、屋面引用或阵列起点。

## 3. 口径与常见坑

- **单位**：项目几何与组件尺寸为 mm；`pv.update_roof` 的输入特意用 m，避免屋顶尺寸输入时再写五位数。`pv.update_array` 的间距仍为 mm。不要交换两组单位。
- **屋面局部坐标**：阵列的 `origin` 是屋面平面局部坐标 `(x, y)`，列沿平面 `u`、行沿 `v`；顺屋面布置不保存独立倾角，坡屋面由平面基表达。平面基 `u` / `v` 必须是单位正交向量，`normal = u × v`。
- **只编辑第一块 / 第一组**：M0 的界面与写工具只开放第一块平屋面轮廓与第一组阵列；当前项目若有多块面/多组阵列，后面那些不会被这两个写工具改动。不要用它假设可以逐组选对象。
- **失败保留旧值**：写工具走服务端校验；组件越出轮廓、落入孔洞、引用缺失、数量超上限或平面基非法时，工具返回问题清单，项目仍保留上一次有效状态。先按问题修参数，不要把同一坏调用连续重试。
- **组件实例是派生的**：项目只存阵列参数；`pv.get_project` 返回的摘要来自核心派生，不在 JSON 里存模块实例。改 `columns / rows` 后面板与三维 provider 会通过同一会话刷新。
- **M0 不包含**：气象 EPW/CSV、朝向/遮挡、发电量、逆变器、结构支架、屋面导入、二维出图。`pv.update_roof` 只改光伏项目里的平面面，不代表原屋面结构承载力已经验证。

## 相关工具（真实名）

- `pv.get_project` — 读取当前有效项目与布置摘要。
- `pv.export_project` — 导出项目 JSON 文本（不落盘）。
- `pv.import_project` — 用 JSON 文本替换当前项目，失败保留旧值。
- `pv.update_roof` — 重设第一块屋面的矩形尺寸（输入 m，落盘 mm）。
- `pv.update_array` — 调整第一组阵列的行列、朝向与间距。
