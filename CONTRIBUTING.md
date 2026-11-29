# 贡献指南（CONTRIBUTING）

> 参与本仓库开发前，请先读 [`AGENTS.md`](AGENTS.md)——它规定**怎么工作**
> （角色、文件所有权、worktree、合并规则）。本文件只讲**贡献者要满足什么**：
> 授权、来源声明、测试门槛与禁止事项。
> 相关文件：[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)、[`SECURITY.md`](SECURITY.md)、
> [`DISCLAIMER.md`](DISCLAIMER.md)、[`LICENSE`](LICENSE)。

---

## 1. 环境

| 项 | 要求 | 依据 |
|---|---|---|
| Node.js | **>= 22.6.0** | 根 `package.json` 的 `engines`（TypeScript 直接跑 `.ts`） |
| pnpm | **11.17.0** | 根 `package.json` 的 `packageManager` |
| 依赖 | `pnpm install --offline`（worktree 首次约 10 秒） | `pnpm-lock.yaml` |

```bash
pnpm install --offline
pnpm run typecheck     # 类型检查 + 若干静态校验
pnpm run build         # tsc -b 全仓构建
```

---

## 2. 分支与提交流程

1. **一个任务 = 一个 worktree + 一个分支**（详见 `AGENTS.md` §1）：
   `feat/<task>` 或 `fix/<task>`，从集成分支切，不从 `main` 直接开发；
2. **不要 push**：除非任务明确要求，只做本地 commit；
3. **提交信息用中文**，说明**为什么**这么改（决策依据、引用的 ADR 编号），
   不要只写"修改了 X"；
4. **保持提交可审**：一个提交做一件事；重构与行为变更分开。

---

## 3. 贡献许可（inbound = outbound）

本项目以 **MIT OR Apache-2.0 双许可**分发（任选其一，见 [`LICENSE`](LICENSE)、
[`LICENSE-MIT`](LICENSE-MIT)、[`LICENSE-APACHE`](LICENSE-APACHE)）。你提交的贡献
**按同一组许可（`MIT OR Apache-2.0`）授权给本项目与其他使用者**，不附加额外
条款；项目因此可以把你的贡献按 MIT **或**按 Apache-2.0 提供给下游。

本项目**当前不要求 CLA**（贡献者许可协议），改用 DCO 证明来源（§4）。如果
将来出现需要明确专利承诺/再许可的场景，会启用
[`docs/legal/license-decision.md`](docs/legal/license-decision.md) §5.4 的 CLA 草案，
并提前在 `CONTRIBUTING.md` 里公示——不会追溯变更已合并的贡献。

**历史贡献已核查**（2026-11-29）：本仓库此前的提交全部来自项目负责人本人
（`zhuoju36 / Zhuoju Huang`，同一邮箱）及其开发代理的自动化提交，**没有外部
人类贡献者**，因此双许可对历史代码的追溯无需额外确认。依据（含
`git shortlog -sne --all` 实际输出与复核命令）见
[`docs/legal/contribution-audit.md`](docs/legal/contribution-audit.md)。
DCO 面向**未来**贡献者——你提交 PR 时仍需 `Signed-off-by`（§4）。

许可决策与切换日期见 [`docs/legal/license-decision.md`](docs/legal/license-decision.md)：
**不要**在 PR 里顺手改动许可文件或 `license` 字段（改许可需要负责人决策、
贡献者授权核对与全套检查一起做，见该文 §3、§5）。

---

## 4. DCO（Developer Certificate of Origin）

每个提交必须**签署** DCO 1.1（全文见 <https://developercertificate.org/>）：

```bash
git commit -s -m "feat(struct): …"
```

`-s` 会追加一行：

```
Signed-off-by: 你的名字 <你的邮箱>
```

它表示你声明：**你有权提交这份代码，并同意它按本项目的 `MIT OR Apache-2.0`
双许可分发**；如果雇主拥有你工作成果的著作权，你已获授权提交。使用真实姓名
与可联系的邮箱；**不接受**匿名或伪造的 `Signed-off-by`。忘记签署时：

```bash
git commit --amend -s --no-edit        # 只影响最新一个提交
git rebase --signoff <base>            # 批量补签（改写历史，需知会维护者）
```

---

## 5. 测试与验证门槛

**提交前必须自己实际跑过**，并在 PR 里贴出命令与结果（不要只写"通过"）。

```bash
pnpm run typecheck                         # 必需：含静态校验脚本
pnpm run build                             # 必需：tsc -b
node --test packages/<pkg>/src/*.test.ts   # 改动的包：至少跑相关测试
pnpm run check:styles                      # 改 UI / 设计令牌时
pnpm check:ai-tools                        # 改 AI 工具或手册时
node scripts/check-legal.mjs               # 改许可 / package.json 元数据时
```

约定：

- **不跑覆盖率**（`pnpm run test:coverage` / c8）——除非任务当次明确要求；
- **不改验收脚本**（`docs/ui-mockups/real/p*-acceptance.mjs`）来让结果变绿；
  UI 契约变更必须单独说明；
- **验证器必须对畸形输入"报问题并继续"**：缺字段、`null`、`NaN`、`Infinity`、
  未知枚举时要返回问题清单，不是抛 `TypeError`（`AGENTS.md` §3.3）；
- **不得为通过检查而放宽容**：禁止 `as any` 兜底、禁止关 `strict` /
  `exactOptionalPropertyTypes` 等开关。

---

## 6. 绝对不要提交

| 禁止 | 说明 |
|---|---|
| **任何密钥** | API Key、token、证书私钥、`.env`（仓库已忽略 `.env*`）。误提交后**先轮换**再清理历史 |
| **客户 / 真实项目数据** | 真实图纸、项目名、甲方信息、未脱敏截图；示例用最小人造数据 |
| **规范 / 标准全文** | 条文正文、标准 PDF、扫描件、摘录图片（版权风险，见 [`docs/legal/standards-data.md`](docs/legal/standards-data.md)） |
| **第三方源码与二进制** | 不要把 `node_modules`、wasm、第三方源码复制进仓库（`.gitignore` 已排除，但别绕过） |
| **构建产物 / 大文件** | `dist/`、`*.tsbuildinfo`、验收截图 PNG（`docs/ui-mockups/real/*.png` 已忽略） |

---

## 7. AI 生成代码的标注

欢迎用 AI 辅助开发，但**责任在人**：

1. **在 PR 描述里说明**用了什么工具、覆盖了多大范围（例如"工具调用层由 AI 起草，
   我逐行复核并补了边界测试"）；
2. **作者对正确性负责**：AI 生成的代码必须自己读懂、跑过测试；"模型写的"不是
   免责理由；`Signed-off-by` 依然由你签；
3. **AI 生成的文件不得携带第三方受版权保护的片段**（模型可能复现训练数据），
   涉及许可可疑的片段必须重写；
4. **不要把密钥、客户数据、内部文档贴进外部模型**（见 `PRIVACY.md`）；
5. 提交信息里不需要逐行标注 AI 参与，但 PR 描述里要有一句说明。

---

## 8. PR 流程

1. **先开 issue 对齐**（架构改动必须，见 `AGENTS.md` §7：没有 ADR 支撑不得自行
   引入新分层/新包）；
2. 小步 PR：一个 PR 解决一个问题，方便独立审计；
3. PR 描述包含：
   - 改了什么、**为什么**（引用 ADR/issue）；
   - **验证命令与实际输出**；
   - 影响面（哪些包/契约/数据受影响）；
   - 没做的事、发现的坑、与 ADR 不一致之处（主动报，不要藏）；
4. 合并前必须有独立审计结论（`AGENTS.md` §4/§5）；审计意见为
   `needs_revision` 时按"文件:行号 + 问题 + 具体修法"整改；
5. **冲突由维护者解决**，不要让审计者或流水线替你 rebase 猜。

---

## 9. 代码约定速查

- 注释用**中文**，解释"为什么"，不解释代码在做什么；
- 类型只在必要处断言，断言**必须附注释**说明为什么安全；
- 契约函数宁可显式失败，不要静默降级（`skipped` + 原因）;
- 文档层一律 SI；工程单位换算只在 UI 层；
- 术语遵守 `scripts/check-joint-node-wording.mjs`：**节点 = joint**、
  **结点 = node**；
- 新增第三方依赖前先看 [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md) 的
  维护方式；引入 copyleft 依赖必须先补清单与专章。

---

## 10. 行为

参与本项目即表示同意遵守 [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)。
安全问题请走 [`SECURITY.md`](SECURITY.md) 的私密渠道，**不要**开公开 issue。
