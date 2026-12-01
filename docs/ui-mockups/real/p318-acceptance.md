# P318 真机验收：统一 UI 基础件

> 脚本：`p318-acceptance.mjs`；日志：`p318-verify-log.txt`。
> 设计说明：`docs/design-system-p318-primitives.md`。

## 运行

```bash
pnpm run build
node docs/ui-mockups/real/p318-acceptance.mjs
```

脚本按顺序自起三段隔离的演示服务（独立 `/tmp/p318-acc-*` 数据目录与随机端口）：

| 阶段 | profile | 覆盖 |
|---|---|---|
| ① | `struct` | 钢结构首选项（统一壳 / 11 个 NumberInput / 单位 `m` / 步进 / 越界红框 / 页脚原语按钮 / Esc）、保存回执 toast（顶部居中 + `bio-toast-info`）、视图命令回执进平台 toast、工况对话框（wide 档 + 两栏内容 + Esc）、编组对话框 |
| ② | `cad-only` | 打开图纸 / 布局管理器统一壳；表单字段走 `Field` 原语；业务内容保留 |
| ③ | `arch-scheme` | 项目浏览器搜索框走 `SearchBox`（过滤空态生效）；图层色块走 `ColorSwatch`（不再有 `.bio-browser-layer-swatch`） |

## 结果

**50 / 50 PASS**，三段均 **0 pageerror**。截图写入 `/tmp/p318-*.png`（不入库）。

关键断言摘录：

- `PASS 钢结构首选项走统一对话框壳（.bio-dialog-shell）`
- `PASS 首选项数值字段全部走 NumberInput：11`
- `PASS 长度字段显示单位后缀 m（Kx/Ky/Kz 无单位）`
- `PASS NumberInput 步进按 0.05 增加：1 → 1.05`
- `PASS NumberInput 低于下限时 aria-invalid=true`
- `PASS NumberInput 就地显示校验原因：不能小于 0`
- `PASS toast 位置在画布顶部居中（不是右下角）：671,142`
- `PASS 工况对话框使用 wide 尺寸档：bio-dialog bio-dialog--wide bio-dialog-shell`
- `PASS 编组对话框走统一壳（group-dialog 迁移）`
- `PASS 三维图层色块走 ColorSwatch 原语`
- `PASS 三维项目浏览器搜索框走 SearchBox 原语`
- `PASS SearchBox 输入触发搜索过滤：没有匹配的对象。清空搜索或放宽筛选后再看。`

## 回归

p235 / p289 / p295 / p312 / p313 / p314 均通过（各自 `*-verify-log.txt`）；
p302 为 **61/64**，3 项失败是 main 既有（P313 已删除平台「工具」页、把
「自动化」组并入管理页，p302 仍按 12 页签断言；未带本分支改动复跑同样
61/64）。结果汇总见 `docs/design-system-p318-primitives.md` §5。
