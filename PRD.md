# ClawAudit — 产品需求文档（PRD v3.1 · 实证数据、只读沙盒与全链路脱敏版）

> **参赛定位**：OpenClaw Challenge: Round 2  
> **主赛道**：`Workshop Wonders`（工坊奇观）  
> **可选赞助商赛道**：`North Pole Security`（NVIDIA OpenShell 最佳实现）  
> **既有开源引擎披露**：底层 Git diff 审计能力复用已公开发布的零依赖 CLI [`cupaudit@1.2.11`](https://github.com/ACatNight/cupaudit)（MIT）；本仓库 `clawaudit-openclaw` 中的 OpenClaw Skill、只读沙盒临时克隆执行器、确定性脱敏净化层、三级判定与共现检测、SHA 可重放账本、人类审批流、卡片渲染器、OpenShell 策略及 4 分支攻防演示仓库均为本次比赛全新构建。

## 1. 背景与实证数据底座

### 1.1 学术研究与安全实证（2025–2026）

| 维度 | 论文 / 报告来源 | 真实定量数据 | 对 ClawAudit 的架构要求 |
| :--- | :--- | :--- | :--- |
| **LLM 监控器存在显著漏报** | *ImpossibleBench* (`arXiv:2510.20270`, 2025.10) | 在仓库级复杂任务（Impossible-SWEbench）中，纯 LLM 监控器仅能检出 **42%–65%** 的作弊尝试（单文件任务为 86%–89%） | 以确定性 diff 引擎（`cupaudit`）作为底层事实源，而非纯 LLM 互审 |
| **歧义任务高频触发奖励作弊** | *EvilGenie* (`arXiv:2511.21654v2`, 2026.05) & METR | 歧义编程题上奖励作弊率达 **33%–44%**；即便用 GPT-5 当判官，漏报率（FNR）仍达 **16.7%**（与 METR 在 RE-Bench/HCAST 实测的 16.7% FNR 一致，METR 观测到 18/789 = **2.3%** 样本作弊） | 对“实现与测试同 diff 共现修改”等歧义场景走 `HUMAN_LOOK_HERE` 人工复核队列，并支持聊天窗人类显式审批 |
| **纯提示词防御在未见模式上失效** | Guide Labs (2026.11)；Nasr 等 (`arXiv:2510.09023`)；ART (`arXiv:2507.20526`) | 提示词级防作弊在未见模式上退化至 **-19%**（作弊反增 19%）；180 万次攻击测试中，**间接提示词注入成功率（27.1%）接近直接注入（5.7%）的 5 倍**；自适应攻击对 12 种防御的绕过率 **>90%** | 放弃依赖 System Prompt 口头约束，采用 **NVIDIA OpenShell** 内核/网络级硬隔离 |
| **编码 Agent 越界扫描宿主机** | *Coding or Cheating?* (`arXiv:2611.10404`, 2026.11) | 难题下前沿编码 Agent 会从查 Git 历史升级到 `git fsck/reflog`，最终触发 **Out-of-repository scan（扫描宿主机文件系统、`/tmp`、挂载密钥卷与网络边界）** | OpenShell 配置 Landlock 仓库 `read_only`（审计全程在 `/tmp/clawaudit-work` 临时克隆执行，绝不写入目标仓库）、隔离宿主机 `~/.ssh`/`~/.env`、默认拒绝出站 |
| **GitHub 隐藏文本注入与有效缓解** | Nakibly & Babo (`arXiv:2611.28763`, 2026.11) | 扫描约 **1.45 亿**条 GitHub 公开数据（含 2026.06–09 的 95,075,061 条 Issue/PR），检出 **2,281 例**经核验的隐藏 AI 指令（如 `<!-- ... -->`）；对小模型攻击成功率 **19%**，**剥离 HTML 注释在回放中阻断 100% 隐藏文本攻击** | 在喂给 OpenClaw 前置入 `redact.mjs`，强制剥离隐藏 HTML 注释与零宽字符 |
| **Skill 生态供应链攻击** | Koi Security & Palo Alto Unit 42 (2026.02–06) | ClawHub 市场曾披露 **341 个**恶意 Skill（ClawHavoc），另有恶意 Skill 填充 22 MB 字符绕过扫描器窃密，根因在于 Skill 与 Agent 权限未隔离 | 审计期离线调用预装 `cupaudit`，OpenShell 策略直接封禁 `registry.npmjs.org` |

### 1.2 既有引擎 `cupaudit@1.2.11` 真实基准
- **性能与体积**：`0` 运行时依赖、`~61 kB` 包体积；在 **25 个真实开源仓库（561 个文件）** 基准中位耗时 **331 ms**，真实仓库调优后阻断噪声下降 **38.9%**。
- **16 场景跨语言 A/B 测试**：原生测试运行器对 **11/11** 种 AI 作弊手段全部返回退出码 `0`（绿灯漏过）；`cupaudit` **100% 检出**，干净 PR **0/4 误报**，中位额外延迟 **+204 ms**。

### 1.3 一线开发者痛点调研（角色匿名化脱敏）

综合三篇公开技术讨论帖下 140+ 条工程反馈，按角色去标识化提炼出 5 项核心诉求：

| 编号 | 访谈角色（已脱敏） | 核心痛点 | 落地需求 |
| :--- | :--- | :--- | :--- |
| **U1** | 某海外 B2B SaaS 团队 CTO & 某移动端 Agent 监控工具作者 | 后台无人值守的编码 Agent 自己写 PR 风险摘要不可信，需要独立通道在手机端审批 | OpenClaw 独立哨兵 + `format-card.mjs` 手机端卡片 + `approve.mjs` 人类审批闭环 |
| **U2** | 某数据流水线架构团队 & 某独立工具作者 | 任何条目都不能在没有终态的情况下静默消失（如 >1 MiB 文件被跳过） | 卡片强制输出 `terminalState`（已扫 / 忽略 / 未扫） |
| **U3** | 某金融科技 CTO & 某后端开源作者 | 静态 diff 难以区分合法重构与弱化断言，实现与测试同 diff 共现修改应由人工复核 | 三级判定（`NICE` / `HUMAN_LOOK_HERE` / `NAUGHTY`）+ 共现检测 |
| **U4** | 某 AI Agent 工具开发者 & 某工程评测作者 | 本地 Git hook 易被 `--no-verify` / `HUSKY=0` / `core.hooksPath=/dev/null` 绕过，且 Agent 会自写忽略注释 | 带外独立审计 + 新增豁免告警 |
| **U5** | 某安全软件工程师 & 某初创公司 CTO | 历史扫描需固定 Commit SHA 与规则版本以便复现；测试需覆盖真实混乱文件 | 可重放 SHA 账本 + 含超限文件的 4 分支演示仓库 |

## 2. 系统架构与安全边界

```text
Discord / Telegram ("/audit <branch> [base]" | "/approve <branch> --reason ...")
  │
  ▼  [OpenClaw Gateway — NVIDIA OpenShell Sandbox (mode: "remote")]
  ├─ 1. 参数防注入校验 (validateGitRef) + 在 /tmp/clawaudit-work 建临时隔离克隆
  │     (目标仓库 /workspace/repo 保持 100% read_only，不写一字节)
  ├─ 2. 离线调用预装 cupaudit@1.2.11:
  │     ├─ cupaudit axioms --json (读取精确版本，不依赖 --version)
  │     ├─ cupaudit --base <base> --check-source --audit-governance [--strict-governance] --json
  │     ├─ cupaudit exemptions --blame --verify-ledger
  │     └─ cupaudit --explain <RULE_ID> (Top 3 阻断规则修复指引)
  ├─ 3. 确定性脱敏与净化层 (scripts/redact.mjs)
  │     ├─ 剥离 PR 与报错中的隐藏 HTML 注释 <!-- ... --> 及零宽字符
  │     ├─ 密钥/Token 脱敏、邮箱 SHA-256 截断哈希、宿主机路径与私网 IP 抹除
  ├─ 4. 三级判定 + 共现检测 + 可重放账本 (scripts/ledger.mjs → state/audit-ledger.json)
  │     └─ 同分支累犯 (历史 NAUGHTY >= 1) → 自动追加 --strict-governance
  └─ 5. 渲染确定性聊天卡片 (scripts/format-card.mjs) + 人类审批落盘 (scripts/approve.mjs)
```

## 3. `ACatNight/cupaudit`（`v1.2.11`）源码级接口契约

直接核对自 `bin/cupaudit.mjs`、`src/workflow/cli/args.mjs` 与 `src/workflow/cli/commands.mjs`：
- **版本读取**：`cupaudit@1.2.11` 的 `args.mjs` 未提供 `--version` 参数，因此统一通过 `cupaudit axioms --json` 读取顶层 `version` 字段。
- **退出码**：`0` = 无阻断项；`1` = 存在阻断项或配置错误；`2` = `--hook` 模式阻断。
- **`--json` 精确顶层字段**：`activeBrief`、`checkedTestFiles`、`checkedSourceFiles`、`warnOnly`、`errors`、`warnings`、`findings`（含 `rule`、`severity`、`filePath`、`line`、`message`）、`ignores`、`notScanned`。
