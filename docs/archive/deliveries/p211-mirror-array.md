# P211 镜像 + 阵列（编辑）

> 状态：**完成（2026-11-29）**
> 关联：[p210-clipboard.md](p210-clipboard.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)。
> 验收：`docs/ui-mockups/real/p211-acceptance.mjs`（56/56）。

## 1. 镜像
- `cad3d.edit.mirror`：平面=当前 CPlane/世界 XY/YZ/ZX；模式=复制（默认）/移动；
- 复制：剪贴板克隆 → remap → 反射 → `createBatch` 一条 undo；源保留、副本选中、进当前层；
- 移动：点、圆法向、椭圆 normal+rotation（基向量重算）、拉伸 vector、旋转轴、网格顶点+法向，一次 updateBatch 一条 undo；
- 未知 kind/坏平面零写入。

## 2. 阵列
- `cad3d.edit.array`：矩形（countX/Y/Z 1..50、spacing、总数≤500）或环形（count 2..200、angle 0..360、center、axis）；
- 每份副本从同一剪贴板快照 remap + 变换；所有副本一次 createBatch（一条 undo）；源保留；
- 2×2 = 4 份（含零位移）；360° 步长 360/N，<360° 步长 angle/(N−1)。

## 3. 实测（p211 56/56）
- 5 点+线+圆+拉伸面：镜像 4 平面、复制/移动（CPlane x=1 圆心 −5→7）；
- 2×2 矩形阵列 = 4 副本/12 新对象；4 份 360° 环形 90° 端点 (2,0,0)→(0,2,0)；
- 四次操作各一条 undo，4 次撤销回 8 对象原坐标；569 client tests；0 非预期 error。

## 4. 限制
- 无镜像预览；镜像复制副本进当前层（不保留源层，避免多 undo）；
- 矩形阵列含零位移份；环形 <360° 首尾包边界；
- 网格法向按反射取反；椭圆不简单取 −rotation。
