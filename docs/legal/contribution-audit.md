# 贡献者身份核查（contribution audit）

> 目的：为 **2026-11-29 切换 `MIT OR Apache-2.0` 双许可** 提供追溯依据——
> 确认历史提交里**是否存在外部人类贡献者**（若有，需要逐条补授权同意；若没有，
> 负责人的决定即可覆盖全部历史代码）。
> 结论先行：**没有外部人类贡献者。** 全部提交只涉及 5 个身份、2 个邮箱，均可
> 归到项目负责人本人或其自动化代理。
> 相关文件：[`docs/legal/license-decision.md`](license-decision.md) §5、§8.3；
> [`CONTRIBUTING.md`](../../CONTRIBUTING.md) §3、§4。

---

## 1. 核查时点与范围

| 项 | 值 |
|---|---|
| 核查日期 | 2026-11-29 18:16 (+08:00) |
| 仓库 | `bio`（worktree `bio-wt/p223`，分支 `feat-legal-compliance`） |
| 基线 | `main` = `40d4abf6`；核查时 HEAD = `6651f1a4` |
| 范围 | 本仓库 `--all` 可见的全部 ref（**不含**兄弟仓库 `../femrs`、`../draft-rs`） |
| 方法 | git 历史元数据统计（作者/邮箱、trailer），不做代码语义判断 |

> ⚠️ **数字会变**：核查后其它分支仍在提交，作者计数与提交总数会继续增长
> （本文抓取期间就从 2075 增到 2080）。**结论看的是"身份种类"，不是具体计数**；
> 复核命令见 §6。

---

## 2. 实际输出（逐字复制）

```text
$ git shortlog -sne --all
  2080	zhuoju36 <zhuoju36@hotmail.com>
     9	开发代理 <dev@bio.local>
     5	dev-agent <dev@bio.local>
     2	dev-agent <dev@local>
     1	Zhuoju Huang <zhuoju36@hotmail.com>

$ git rev-list --all --count
2097

$ git log --all --format='%b' | grep -oiE "Co-authored-by: .*<.*>" | sort | uniq -c
     10 Co-Authored-By: Claude <noreply@anthropic.com>
      3 Co-Authored-By: DeepSeek Harness <noreply@deepseek.com>
      6 Co-authored-by: CTO <cto@bio.local>
      9 Co-authored-by: Cursor <cursoragent@cursor.com>

$ git log --all --format='%b' | grep -ci "Signed-off-by"
0
```

`git rev-list --all --count` 与 `shortlog` 求和一致（2080+9+5+2+1 = 2097），
说明没有"作者字段为空"的游离提交。

---

## 3. 身份归并

| `git shortlog` 显示 | 邮箱 | 归并结论 |
|---|---|---|
| `zhuoju36` | `zhuoju36@hotmail.com` | **项目负责人本人**（主身份，占比 >99%） |
| `Zhuoju Huang` | `zhuoju36@hotmail.com` | 同一人的**显示名别名**（邮箱相同，1 个提交） |
| `开发代理` | `dev@bio.local` | 负责人的**开发代理自动化提交**（机器人身份，非人类） |
| `dev-agent` | `dev@bio.local` | 同上（同一机器人，英文显示名） |
| `dev-agent` | `dev@local` | 同上（同一机器人，早期邮箱域名写法） |

**2 个邮箱、5 个显示名、1 个人（+ 其自动化代理）**。负责人在 2026-11-29 明确
确认："历史贡献只有他一个人，不需要外部贡献者确认"。

> 机器人身份不是独立权利主体：其产出由操作它的人（负责人）承担著作权与
> 授权义务，因此不产生"向第三方取得同意"的需求。

## 4. `Co-Authored-By` trailer 清点

历史提交里有 28 条 `Co-Authored-By` trailer，全部指向工具或内部角色，**没有
一条是外部人类**：

| Trailer | 条数 | 性质 |
|---|---|---|
| `Claude <noreply@anthropic.com>` | 10 | AI 助手工具，非法人权利主体 |
| `Cursor <cursoragent@cursor.com>` | 9 | AI 编程工具 |
| `CTO <cto@bio.local>` | 6 | 项目内部角色别名（同一负责人） |
| `DeepSeek Harness <noreply@deepseek.com>` | 3 | AI 助手工具 |

用 grep 反查"非上述四类的 Co-Authored-By"：**0 条**。

## 5. 结论

1. ✅ **无外部人类贡献者**：历史提交的人类作者只有负责人本人（两个显示名、
   同一邮箱）。
2. ✅ **双许可追溯无需额外确认**：负责人的决定覆盖其本人（含其自动化代理）
   产出的全部历史代码；Apache-2.0 分支对这些代码的授权是完整的。
3. ⚠️ **历史提交没有 `Signed-off-by`**（计数为 0）：DCO 是自本轮
   `CONTRIBUTING.md` 起才要求的。这不构成授权缺口——DCO 是**来源声明机制**，
   而历史贡献者只有负责人本人；从本轮起，新提交（含外部贡献者）必须带
   `Signed-off-by`，否则 CI/评审应退回。
4. ℹ️ **未来外部贡献者出现时**：回到
   [`license-decision.md`](license-decision.md) §5.2 的一般规则——DCO 自动覆盖
   双许可；若出现 DCO 之前的贡献，需逐条补书面同意并登记到 §8.3。

---

## 6. 复核方式（任何人都能重跑）

```bash
# 1) 作者/邮箱统计（本文件的核心证据）
git shortlog -sne --all

# 2) 提交总数（与上一步求和对照，防止出现空作者提交）
git rev-list --all --count

# 3) Co-Authored-By trailer（看是否有外部人类）
git log --all --format='%b' | grep -oiE "Co-authored-by: .*<.*>" | sort | uniq -c

# 4) DCO 覆盖情况（历史应为 0，本轮之后的新提交应为 1）
git log --all --format='%b' | grep -ci "Signed-off-by"
```

判定规则（给下一个审计者）：

- 若出现**新的邮箱**且不属于 `zhuoju36@hotmail.com` / `dev@bio.local` /
  `dev@local`，视为**潜在外部贡献者** → 查其提交范围，按
  `license-decision.md` §5.2 处理授权，并登记到 §8.3；
- 若新的 `Co-Authored-By` 不是上表四类，同样按外部贡献者处理；
- 计数增长本身不是问题；**身份种类增加才是**。

---

## 7. 局限

- 只覆盖**本仓库**的 git 历史；`../femrs`、`../draft-rs` 是独立仓库，各自需要
  自己的核查（它们的许可表述缺口见 `license-decision.md` §8.2）。
- 只读 git 元数据，不判断代码是否"实质由 AI 生成"——那不影响授权归属
  （见 `CONTRIBUTING.md` §7：AI 辅助由提交者负责）。
- 作者名/邮箱是**自报**的，可能被伪造；本仓库的场景（单人 + 自动化）不涉及
  伪造动机，但严格审计应结合 DCO 与访问权限记录。
- 统计随提交增长，本文数值会过期；**方法**不会。
