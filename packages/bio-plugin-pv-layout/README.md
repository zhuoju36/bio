# @building-in-one/bio-plugin-pv-layout

屋顶分布式光伏布置插件（ADR-0108 M0），随 `@building-in-one/bio-bundle-pv` 基础包安装。

## 提供什么

| 贡献 | 内容 |
|---|---|
| 「光伏」Ribbon | 项目面板 / 新建 / 打开 / 保存四个命令 |
| 右栏「光伏项目」面板 | 第一块平屋面矩形尺寸、第一组阵列块参数、项目新建 / 打开 / 保存与校验问题 |
| 主视口场景 provider | 用同一份会话里的已校验项目绘制屋面轮廓与组件实例 |
| `/api/pv/project` | `POST`：`inspect` 校验 / 派生候选项目；`default` 生成最小示例项目 |
| `pv.project.v1` | 只读项目 / 派生快照服务，供方案摘要插件消费 |
| `pv.*` 客户端工具 | `pv.get_project` / `pv.export_project` / `pv.import_project` / `pv.update_roof` / `pv.update_array` |

## 口径

- 项目几何与组件尺寸为 **mm**、Z 向上；阵列的 `origin` 在所属屋面局部平面坐标中，列沿 `u`、行沿 `v`。
- 校验、归一化与组件派生只由服务端 `@building-in-one/bio-pv-core` 完成；浏览器不另写几何公式。
- 面板与 AI 工具共用同一个会话；校验失败时保留上一个有效项目并展示问题。
- M0 只编辑第一块屋面与第一组阵列；项目文件走浏览器下载 / 选择 JSON，不写 `userStrings` 或 `localStorage`。
- 场景 provider 为适配空场景默认相机，对**显示内容**做取景缩放并居中；不改变项目坐标或摘要。M0 不提供光伏拾取 / 测量；后续接入通用相机 fit 后应移除该显示变换。

## 不做什么

气象、遮挡、发电量、原屋面承载力、结构支架、详细电气、二维出图均不在 M0；这些能力或扩展包不在本基础包中。
