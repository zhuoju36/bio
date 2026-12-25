# P198 CPlane 三点交互 + 命名保存（M7）

> 状态：**完成（2026-11-29）**
> 关联：[p186-cplane.md](p186-cplane.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M7。
> 验收：`docs/ui-mockups/real/p198-acceptance.mjs`（60/60）。

## 1. 三点设置
- `cad3d.cplane.set`：依次拾取原点、X 方向点、Y 方向点；命中已有点对象用其坐标，否则射线∩当前 CPlane 取任意点（不建构造点）；
- 第 2 点重合 / 第 3 点共线不收点并回到对应步骤；Esc 取消；
- 成功 applyCPlane + 状态「自定义」+ hint/notify 显示 origin/X/Y/法向；
- 3D 视口新增 `pickCPlanePoint(x,y)`（不依赖捕捉开关）。

## 2. 命名保存/加载
- `client/geo-cplane-store.js`：localStorage key `bio.cad3d.cplanes.v1`，`{version:1, planes:[{name,plane,createdAt}]}`；
- save/list/load/delete/rename；名称 1–64、大小写不敏感去重；损坏 JSON/配额错误返回可读错误；
- 命令 `cad3d.cplane.save`（`data-geo-dialog="cplane-save"`，重名第一次内联提示、二次覆盖）、
  `cad3d.cplane.manage`（`data-geo-dialog="cplane-manage"`，加载/删除/当前徽标）、`list`；
- 状态栏「工作平面：自定义（斜屋面）」；预设方向优先显示预设名。

## 3. 实测（p198 60/60）
- 三点构造斜平面；平面内折线顶点 `|dot(p-origin,normal)| < 1e-6`（实测 ~1e-16）；
- 保存「斜屋面」→ 切 World → 加载恢复、状态显示名称；删除后列表空；
- 共线三点错误、Esc 取消；
- 425 client tests；0 pageerror/0 非预期 error。

## 4. 限制
- localStorage 作用域为同 origin/端口/浏览器 profile，不跨机器；
- 三点任意点不建构造点；
- 管理对话框只有加载/删除，无重命名 UI；
- 无 per-viewport CPlane。
