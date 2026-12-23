<div align="center">

# 🧠 Neuro-Spore · 脑孢

**插进 DeepSeek Harness 与通用 MCP Agent 的单文件活体记忆引擎**

*Single-file `.neuro.spore` living memory for DSH & MCP agents — GNG mycelium lobes, Hebbian co-activation, 2-hop Self-Heal wave, ATP decay + REM sleep, O(1) COW forks, and Darkroom Scope.*

[![Release v0.1.0](https://img.shields.io/badge/release-v0.1.0-0969da?style=flat-square)](https://github.com/icyaaaww/dsh-neuro-spore/releases)
[![DSH Compatibility](https://img.shields.io/badge/DSH-%3E%3D0.2.1--rc.2%20%3C0.4.0--0-6e40c9?style=flat-square)](https://github.com/icyaaaww/dsh-neuro-spore)
[![Node.js](https://img.shields.io/badge/Node-%3E%3D24.0-2da44e?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP Ready](https://img.shields.io/badge/MCP-stdio%20JSON--RPC%202.0-0ea5e9?style=flat-square)](#2-作为通用-mcp-server跨-agent-共享同一颗大脑)
[![Zero Dependencies](https://img.shields.io/badge/runtime%20deps-0-1f883d?style=flat-square)](#零环境地狱设计)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

[痛点对比](#降维打击四个死穴精准爆破) · [一核多端架构](#一核多端架构) · [四大活体机制](#四大活体机制) · [实测基准与真机验证](#实测基准与真机验证) · [快速开始](#快速开始) · [`/spore` 命令](#-spore-斜杠命令) · [项目结构](#项目结构)

</div>

<br />

<p align="center">
  <img src="assets/scope-preview.png" alt="Neuro-Spore Darkroom Scope" width="100%" />
</p>

<p align="center">
  <sub>▲ <b>Darkroom Scope 暗室脑外科视口</b>：半透明光晕为无监督 GNG 自动生长的功能脑叶；紫色为永生 <code>axiom</code> 公理，青色为活跃记忆，红色为冲突隔离节点，琥珀色为沿 <code>derived_from</code> 广播 2 跳的 <code>[已存疑·待核实源码]</code> 下游规则。点选任意节点按 <code>Delete</code> 键即可一键 <b>Lobotomy 切除</b>。</sub>
</p>

---

## 降维打击：四个死穴精准爆破

砍掉“电子宠物 / 声带”这类花活，只留真正干重活的生物工程机制——每一条都精准打在现有 Agent 记忆插件（向量库 RAG / `MEMORY.md` / Mem0）在真实项目里的死穴上：

| 现有 Agent 记忆插件的死穴 | `Neuro-Spore` 的活体工程解法 | 真实干活时的体感 |
|---|---|---|
| **项目一重构，旧记忆疯狂误导**<br/>（换了库或改了接口，RAG 仍召回上周旧规范） | **冲突自愈波（Self-Heal Wave）+ 代码锚点失效**<br/>隔离旧节点，沿 `derived_from` 广播 2 跳 `stressed` 警示波；内置权威层级 / 同极性 / 局部特例防误杀护栏 | Agent 不再死咬过时架构写错代码；面对存疑衍生规则会先提示 `[已存疑·待核实源码]` 并核对源码 |
| **记了一堆垃圾，越用越慢、Token 爆炸**<br/>（临时报错碎片永远赖在记忆库里） | **ATP 能量衰减 + 后台 REM 做梦蒸馏**<br/>临时排错 24h 半衰期自然归档；按 GNG 脑叶聚类蒸馏为高密度架构原则，每次注入严控预算 | 上下文严格压在 **≤ 750 Tokens**，保持 KV-Cache 高命中率（实测 DeepSeek API 命中率 ~97%），越用越精悍 |
| **多分支试错，大脑互相污染**<br/>（开实验分支跑崩的幻觉写进全局记忆） | **O(1) COW 写时复制分叉**<br/>直接绑定 DSH `session/fork` 或 Git 分支；节点、突触与 GNG 脑叶全部走子优先 Overlay | 跑炸了直接 `discard` 一键回滚，主分支记忆图谱 **0% 污染** |
| **死板关键词匹配，丢掉隐式关联**<br/>（问 A 模块 Bug，根因在 B 模块并发约束） | **GNG 菌丝拓扑 + 赫布共现突触 + 2 跳激活扩散**<br/>无需人工打标签；历史共同激活自动长出 `co_activated` 突触，电脉冲沿突触扩散 2 跳 | 哪怕字面 **0 重合**，只要过去一起踩过坑，脉冲照样把隐式前提拉出来 |

---

## 一核多端架构

一套单文件 **`.neuro.spore`**（Node 24+ 内置 `node:sqlite`，`WAL` + `FTS5` + `VACUUM INTO` 快照）同时驱动 **DSH 原生插件**、**通用 MCP Server** 与 **暗室脑外科视口**：

```mermaid
flowchart TB
  subgraph HOSTS["宿主适配层（一核多端 · 共享同一颗 .neuro.spore）"]
    direction LR
    DSH["DSH (Cordis) 原生插件<br/>index.js<br/>冻结 L0 · pre-step &lt;1ms · session/fork"]
    MCP["通用 MCP Server (stdio)<br/>src/mcp/server.js<br/>Claude Code / Cursor / Windsurf"]
    SCOPE["暗室脑外科视口 (localhost:3721)<br/>src/scope/server.js<br/>SSE 实时脉冲 · Delete 一键切除"]
  end

  subgraph CORE["纯 JS 零依赖内核 · src/core/"]
    direction LR
    ENG["NeuroSporeEngine<br/>统一门面 & EventBus"]
    GNG["gng.js<br/>GNG 菌丝脑叶分裂"]
    META["metabolism.js<br/>ATP 衰减 · 赫布共现 · 2 跳扩散"]
    HEAL["healer.js<br/>冲突自愈波 · 代码锚点 · Lobotomy"]
    SLEEP["sleep.js<br/>REM 做梦聚类蒸馏"]
    EMB["embedder.js<br/>128d 离线哈希 / 可选 Ollama·OpenAI"]
  end

  subgraph DB["单文件存储层 · src/core/store.js"]
    direction LR
    FILE[(".neuro.spore<br/>node:sqlite · WAL · FTS5 · O(1) COW Overlay")]
  end

  DSH --> ENG
  MCP --> ENG
  SCOPE <--> ENG
  ENG --> GNG
  ENG --> META
  ENG --> HEAL
  ENG --> SLEEP
  ENG --> EMB
  GNG --> FILE
  META --> FILE
  HEAL --> FILE
  SLEEP --> FILE
```

> 上午用 **DSH** 写后端，下午切到 **Cursor / Claude Code** 改前端——两边挂载同一颗项目根目录下的 `.neuro.spore` 文件，共享的是同一颗活着的“项目大脑”。

---

## 四大活体机制

### 1. GNG 菌丝拓扑 + 赫布共现（跨模块隐式召回）
- **GNG（Growing Neural Gas）**：在线竞争学习 + 边老化修剪 + 误差驱动中点分裂，无需人工打标签即可无监督长出项目功能脑叶（如 `lobe:auth/jwt`、`lobe:http/client`）。
- **赫布突触（Hebbian Co-activation）**：*“一起放电就长突触。”* 在同一排错会话中共同出现的节点会自动加强双向 `co_activated` 边。召回时混合 **FTS5 BM25 + 向量余弦 + 代码锚点 + GNG 脑叶** 种子分，沿突触阻尼扩散 **2 跳**，拉出字面零重合的跨模块约束。

### 2. 冲突自愈波 + 三重防误杀护栏
- 写入新决策（如 `不再使用 axios，迁移到原生 fetch`）或代码锚点（如 `src/auth/jwt.ts`）变更时：
  - **优先隔离上游根节点**，并沿反向 `derived_from` 边广播 **2 跳 `stressed` 警示波**，防止整棵派生子树被盲目误删。
  - **三重工程护栏**（经真实 DeepSeek 实测打磨）：
    1. **权威层级护栏**：低层级 `episodic` / `semantic` 节点不能静默隔离显式 `axiom` 公理；
    2. **局部特例护栏**：`仅在热循环中临时绕过...` 不会误杀全局规范；
    3. **同极性共识 & 已标黄保护护栏**：两条同方向迁移声明互为印证而非冲突；已 `stressed` 节点保持可见待人工/Agent 核实。

### 3. ATP 能量衰减 + 后台 REM 做梦蒸馏
- `episodic`（默认半衰期 24h）随时间指数衰减，低于 `0.12` 自动归档；`axiom` 永不衰减。
- **拒绝回声室**：仅在任务结果明确（测试通过 / 用户确认或纠正）时对先前召回节点执行结果驱动 ATP 反馈。
- 空闲或 `/spore sleep` 触发 **REM 做梦**，按 GNG 脑叶聚类将多条踩坑碎片蒸馏为 1 条高密度 `semantic` 原则，并主动冷却原始碎片。

### 4. O(1) COW 分支隔离
- `forkBranch` 仅在 `branches` 表插入 1 行，零拷贝切出平行大脑。
- 所有 `nodes` / `edges` / `gng_units` / `gng_edges` 查询均走子优先 Overlay，FTS5 命中最优分支二次校验，彻底杜绝幽灵节点与 tombstones 泄露。

---

## 实测基准与真机验证

### A. 重构酷刑基准（`npm run bench`）

一键复现脚本 [`bench/refactor-torture.mjs`](bench/refactor-torture.mjs) 在四个真实痛点场景下对 **Naive Flat/RAG** 与 **Neuro-Spore** 进行实测对比：

```bash
npm run bench
```

| 场景 | Naive Flat / RAG | `Neuro-Spore` |
|---|---|---|
| **1. Post-Refactor Stale Rule**（重构后过期规则） | `3 stale rules leaked (0 warnings)` | **`0 quarantined leaked, 2 stressed warned`** |
| **2. 40 Logs Token Budget (48h)**（噪音与预算） | `1121 tokens (unbounded)` | **`254 tokens (<= 750 budget)`** |
| **3. Branch Experiment Pollution**（分支实验污染） | `POLLUTED (100%)` | **`CLEAN (0% after O(1) discard)`** |
| **4. Cross-Module Implicit Recall**（零重合跨模块召回） | `MISS (0 lexical overlap)` | **`HIT via Hebbian/GNG (1.058ms)`** |

- **20 次热路径召回平均耗时：`0.910 ms`**（目标 `< 25 ms`，零 SQLite 写入）。
- **完整测试套件（`npm test`）：`12 pass / 0 fail / 0 skipped`**（含本地真实 DSH Cordis 宿主集成测试）。

### B. 本地真实 DSH + DeepSeek 官方 API 三轮实测

在本地 `dsh headless` + `llm-deepseek-api-key`（真实调用 `api.deepseek.com`）下，挂载临时 `--patch` 完成 3 轮端到端验证：

| 轮次 | DeepSeek 真实调用 | 观测结果 |
|---|---|---|
| **Turn 1**<br/>吸收 + 依赖链 | `spore_absorb` × 2（`axios` 规范 + `derived_from` 拦截器规范） | 写入 `sem_my07q8da_213ou` → `sem_my07q8qm_40z4`；KV-Cache 命中 `7680 → 7936 → 8192` |
| **Turn 2**<br/>重构自愈 + 召回 | `spore_absorb`（`axiom`: 迁移原生 `fetch`）→ `spore_recall` | 触发 `Self-Heal Wave: quarantined 1, stressed 1`；召回仅呈现 `[已存疑·待核实源码]` 下游规则，零旧规则泄露 |
| **Turn 3**<br/>COW 分叉 + 冻结 L0 | `spore_fork("exp-ds-live")` → `spore_absorb`（分支独有密钥）→ **不调工具直接提问公理** | DeepSeek 直接从 **Frozen L0** 读出 `fetch` 公理；SQLite 核验 `mainHit: false / forkHit: true`，`main` 分支仅含 **3 个纯净节点**（0 噪声） |

> 这次真机实测还帮我们抓到并修复了两个生产级细节：**DSH 策略文本以合成 `user` 消息进入 `pre-step`** 以及 **Prompt 回显自我毒化**（已全部写入回归测试并通过）。

---

## 快速开始

### 1. 一分钟体验暗室脑外科视口（零安装依赖）

要求 **Node.js >= 24.0.0**（无需 Docker、无需 Python、无需编译原生插件）：

```bash
git clone https://github.com/icyaaaww/dsh-neuro-spore.git
cd dsh-neuro-spore
npm run demo
```

浏览器打开 `http://127.0.0.1:3721`：
- 上方输入任意问题点击 **Recall**，观看电脉冲粒子沿突触 2 跳传播；
- 点选任意节点查看置信度、ATP 能量、代码锚点与 GNG 脑叶；
- 按 **`Delete`** 键或点击 **Lobotomy 切除**，下游依赖瞬间标黄；
- 一键 **Fork / Discard** 切换或丢弃平行实验大脑，点击 **REM Sleep** 触发蒸馏。

### 2. 作为 DSH (Cordis) 原生插件挂载

兼容 DSH `>=0.2.1-rc.2 <0.4.0-0`，在你的 `cordis.patch.yml` 中加入：

```yaml
- insert:
    - id: dsh-neuro-spore
      name: dsh-neuro-spore
      inject: [tools, systemPrompt, commands]
      config:
        projectPath: .          # 默认在项目根生成 .neuro.spore（建议加入 .gitignore）
        defaultBranch: main
        tokenBudget: 750
        l0BudgetTokens: 360
        sleepIdleMs: 900000
        sleepMinEpisodic: 4
        scopeHost: 127.0.0.1
        scopePort: 3721
```

#### `/spore` 斜杠命令

| 命令 | 说明 |
|---|---|
| `/spore` · `/spore status` | 查看活跃节点、GNG 脑叶、突触、Avg ATP、分支与暗室地址 |
| `/spore recall <query>` | 执行 GNG 定位 + 2 跳激活扩散召回 |
| `/spore absorb <text> [--axiom] [--semantic] [--file <path>] [--from <id>]` | 吸收新决策/公理/锚点并触发冲突检测 |
| `/spore heal <nodeId> <correction>` | 手动修复指定节点并广播 2 跳 `stressed` 警示波 |
| `/spore lobotomy <nodeId>` | 外科切除错误节点并标黄下游依赖 |
| `/spore sleep` | 立即触发后台 REM 做梦蒸馏 |
| `/spore fork <newBranch> [label]` | O(1) COW 分叉并切换当前会话 |
| `/spore discard <branch>` | O(1) 丢弃实验分支并回到父分支 |
| `/spore scope [port\|stop]` | 启动或停止暗室脑外科视口 |
| `/spore snapshot [path]` | 执行 WAL 安全的 `VACUUM INTO` 单文件快照备份 |

### 3. 作为通用 MCP Server（跨 Agent 共享同一颗大脑）

在 Claude Code、Cursor、Windsurf 等宿主中配置 stdio MCP：

```json
{
  "mcpServers": {
    "neuro-spore": {
      "command": "node",
      "args": ["/path/to/dsh-neuro-spore/bin/neuro-spore.js", "mcp", "--db", "./.neuro.spore"]
    }
  }
}
```

- **4 个极简工具**：`spore_recall`、`spore_absorb`、`spore_heal`、`spore_fork`
- **1 个动态资源**：`spore://branch/current`（实时输出当前分支健康度、公理、语义原则与存疑警示）

---

## 零环境地狱设计

- **零外部数据库**：所有节点、突触边、GNG 单元、FTS5 索引与 COW 分支树全部装进单个 `.neuro.spore` 文件（Node 24+ 原生 `node:sqlite`）。
- **零显卡默认运行**：内置 128 维 L2 归一化 `local-hash` 语义编码器（`< 1ms`，断网可用）；也可通过配置平滑接入本地 **Ollama** 或兼容 **OpenAI `/v1/embeddings`** 接口（异常自动降级回退）。
- **零 Token 纯数学主路径**：GNG 分裂、ATP 衰减、赫布共现、激活扩散全程零 LLM 开销；并支持可插拔 `conflictJudge` 与 `distiller` 回调。
- **Git 友好**：建议将 `.neuro.spore` 加入 `.gitignore`，备份直接使用 `/spore snapshot`（底层 `VACUUM INTO`，避免 WAL 拷贝损坏）。

---

## 项目结构

```text
dsh-neuro-spore/
├── index.js                      # DSH (Cordis) 原生插件入口
├── cordis.patch.yml              # DSH 默认挂载清单
├── bin/neuro-spore.js            # CLI（mcp / scope / status / demo）
├── src/
│   ├── core/                     # 零框架依赖内核
│   │   ├── types.js              # 分词、实体、代码锚点、向量工具
│   │   ├── embedder.js           # 离线 local-hash + 可选 Ollama/OpenAI HTTP
│   │   ├── store.js              # 单文件 .neuro.spore SQLite COW + FTS5 + VACUUM INTO
│   │   ├── gng.js                # GNG 在线菌丝拓扑与功能脑叶分裂
│   │   ├── metabolism.js         # ATP 衰减、赫布共现、2 跳扩散与 Token 预算打包
│   │   ├── healer.js             # 冲突自愈波、三重护栏、代码锚点失效与 Lobotomy
│   │   ├── sleep.js              # REM 做梦聚类蒸馏
│   │   └── engine.js             # 统一编排器与 SSE 事件总线
│   ├── plugin/extractor.js       # 零 Token 事实 / 锚点 / 结果抽取器
│   ├── mcp/server.js             # 零依赖 stdio JSON-RPC 2.0 MCP Server
│   └── scope/                    # 暗室脑外科视口（HTTP + SSE + 自包含 Canvas 2D UI）
├── bench/refactor-torture.mjs    # 重构酷刑对比基准
├── tests/                        # core / plugin / 真实 DSH 宿主 / mcp / scope（12/12 PASS）
└── assets/scope-preview.png      # Darkroom Scope 实拍截图
```

---

## License

[MIT](LICENSE) © 2026 Neuro-Spore Contributors
