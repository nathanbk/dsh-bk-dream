# dsh-bk-dream

**Background session summarizer and work-pattern analyst for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).**
While you work, `dsh-bk-dream` turns long conversations into short, durable excerpts — what you wanted, what was achieved, and what was learned — and keeps them in a local `~/.dsh/dream` directory. It never blocks a turn, never writes to the session log, and never injects anything into your conversation context.

> A port of the pi extension `bk-dream` to the DSH plugin model: P1 (auto-summary, commands, config, storage) and P2 (work-pattern analysis, suggestion ledger, landing-spot gating) are both implemented. 65 unit tests, zero runtime dependencies.

---

## 是什么

DSH 会话是事件日志，长对话很快会超出上下文预算；窗口一滑走，之前做的决策、踩过的坑就找不回来了。

dsh-bk-dream 在后台做一件事：**会话过阈值 → 读会话快照 → 一次独立的辅助模型调用 → 落一份三段式摘录**（`## 输入` / `## 输出` / `## 洞察`）。所有结果都在你自己的磁盘上，格式与 pi 版 `bk-dream` 的摘录兼容，方便将来迁移或合并。

在 P2 里，它还会扫描近期会话，生成工作模式报告与建议账本（`/bk_dream analyze`、`/bk_dream reject`）：报告分「概览 / 关于你 / 偏见雷达 / 碰撞 / 上次建议回顾 / 建议」，建议一个周期不落实就静默否决（`rejected` 终态，不再重提），落点快照（AGENTS.md / skills）用来判断建议是否已经落实或属于冗余。

## 和 pi `bk-dream` 的关系

| | pi 版 `bk-dream` | 本插件 |
|---|---|---|
| 宿主 | pi / supi-core | DeepSeek Harness（cordis 插件，已验证 0.2.1-rc.5） |
| 触发 | `pi.on('turn_end' / 'agent_start')` | `ctx.on('session/event')` 筛 `turn/end`；`session/created` 补一次续接检查 |
| 会话历史 | `sessionManager.getBranch()`（JSONL 树） | `ctx.sessionQuery.readSession()` / `listSessions()`（冷热统一，不自己解 zstd） |
| 后台模型调用 | `agentLoop` + 多轮 tool | `ctx.llm.stream` 单次调用 + 一个结构化工具 + 文本 JSON 回退 |
| 进度锚点 | `pi.appendEntry()` 写进会话日志 | 自有游标文件 `cursors/<sessionId>.json`（DSH 会话日志不接受未知插件事件） |
| 命令 | `/bk-dream:status` | `/bk_dream status`（DSH 命令名只允许 `[a-z0-9_-]`） |
| 数据目录 | `~/.pi/dream` | **独立** `~/.dsh/dream`（与 pi 存量摘录隔离） |

两套 dream 数据默认**互不读写**；是否合并/导入属于后续可选能力。移植中的取舍与踩坑见 [docs/移植经验.md](docs/移植经验.md)。

## 特性

| 能力 | 状态 | 说明 |
|---|---|---|
| 自动总结 | ✅ 已实现（P1） | 每轮 `turn/end` 后按内存累计估算判断阈值（默认 10,000 tokens），达阈值后后台异步总结；不 await、不阻塞回合 |
| 手动总结 | ✅ 已实现（P1） | `/bk_dream summarize` 跳过阈值立即总结当前会话 |
| 统计与开关 | ✅ 已实现（P1） | `/bk_dream status`、`/bk_dream on`、`/bk_dream off` |
| 摘录落盘 | ✅ 已实现（P1） | pi 兼容 frontmatter + 三段正文，原子写入 |
| 配置 | ✅ 已实现（P1） | profile patch 的 `config` + 可选 `~/.dsh/dream/config.json` 运行时覆盖；非法值被丢弃/夹取并记日志 |
| 隐私裁剪 | ✅ 已实现（P1） | 工具结果截断、工具参数截断、reasoning 占位、非文本块忽略、跳过注入型用户消息 |
| 工作模式分析报告 | ✅ 已实现（P2） | `/bk_dream analyze` 扫描近期会话，生成报告并落盘 `reports/`；任一 LLM 阶段失败只降级为报告里的「本轮异常」 |
| 建议账本 / 默认否决 / reject | ✅ 已实现（P2） | 建议 `pending → resolved / rejected`；一个周期未落实自动 `rejected`（终态）且不再重提；`/bk_dream reject` 可显式否决 |
| Web 面板 | ❌ 不在 v1 范围 | 命令输出为纯文本；长内容落盘后返回路径 |

**明确不做**：向会话日志写插件事件、自己解压 `session*.jsonl.zstd`、后台 cron 定时扫描、把报告注入对话上下文、v1 提供客户端 UI。

## 安装

要求：Node.js **≥ 20**；DSH 已验证版本 **0.2.1-rc.5**。本插件零运行时依赖、无构建步骤。

### 路线 A：从 GitHub 安装（推荐）

```bash
dsh plugin --profile web add github:nathanbk/dsh-bk-dream
```

安装后重启或用插件页触发一次 profile 重组。若插件没有出现在清单页，检查 `~/.dsh/profiles/web/package.json` 的 `dsh.profile.bundles` 是否已包含 `dsh-bk-dream`；没有就追加到末尾（顺序即层叠优先级）并保存，配置监听会触发重组。

### 路线 B：本地开发（link）

```bash
# 等价写法：dsh plugin --profile web add link:/path/to/dsh-bk-dream
cd ~/.dsh/profiles/web
pnpm add link:/path/to/dsh-bk-dream
```

然后把 `dsh-bk-dream` 追加到该 profile `package.json` 的 `dsh.profile.bundles` 末尾，保存即触发重组。

> **实测（0.2.1-rc.5）**：profile 重组只会重新执行插件的 `apply`，**不会重新求值已加载的 ESM 模块**——改 host 代码后，重组看到的行为仍是旧代码。要加载新代码必须重启 `dsh web`；若想热加载源码，给 profile 的 `hmr` 加 `config.root: ["/path/to/dsh-bk-dream"]` 并重启一次，之后 HMR 才会监听该目录。

### 路线 C：profile patch 绝对路径试水（免 pnpm）

在 `~/.dsh/profiles/web/cordis.patch.yml` 里加一行（先备份！）：

```yaml
- insert:
    - id: bk-dream
      name: /absolute/path/to/dsh-bk-dream/index.js
      config:
        summarizeAfterTokens: 10000
```

`name` 可以是包名、绝对路径或相对 patch 的 `./` 路径。注意两点：

1. **patch 的 `config` 是整块替换，不是深合并**——想保留的键要全部重述（本仓库的 `cordis.patch.yml` 是一份可抄的完整默认值）。
2. 只做 host 插件时不必写 `dsh.bundle.patch`；本仓库已声明它，所以路线 A/B 会把 `cordis.patch.yml` 作为 bundle 层自动应用。

### 禁用与回滚

- 临时关闭：在 profile patch 里对 `bk-dream` 行加 `disabled: true`（或删掉 insert 行），保存触发重组；
- 卸载：`dsh plugin --profile web remove dsh-bk-dream`；
- 数据目录 `~/.dsh/dream` 独立于 DSH，删除它不影响会话；备份它即可保留全部摘录与统计。

## 快速开始

```
/bk_dream                 # 等价于 /bk_dream status
/bk_dream status          # 统计、当前会话 backlog/游标、模型路由、后台任务、上次错误
/bk_dream summarize       # 手动立即总结当前会话（跳过阈值；进行中会提示稍后）
/bk_dream analyze         # 扫描近期会话，生成工作模式报告（落盘 reports/）
/bk_dream reject <id前缀|标题关键词> [理由]   # 显式否决一条建议（终态，不再重提）
/bk_dream on | off        # 开关自动总结（写入 <dreamDir>/config.json，立即生效）
/bk_dream help            # 帮助文本
```

`status` 会显示：已总结次数、累计估算 tokens、上次总结/分析时间、自动总结开关与阈值、数据目录、已覆盖会话数及「适合 analyze」的提示、当前会话 backlog 与游标、总结所用模型路由、后台任务是否进行中、最近一次错误。

命令输出是纯文本（DSH `CommandResult` 只有 `{ kind, text }`），长产物只落盘并返回摘要与路径。

## 分析与建议账本（P2）

`/bk_dream analyze` 的管线：

**扫描**（近期 `maxSessions` 个会话，默认 30；排除子会话与空壳）→ **解析**（每会话的工具使用、错误分类、修改文件、git commit、真实 token usage、首条 prompt）→ **facets**（有摘录的会话直接复用 dream 摘录，零 LLM 成本；无摘录的会话可选 LLM 提取元数据，`maxFacets=0` 可关闭）→ **聚合**（反复修改同一文件 ≥3 次、短会话、错误分类等摩擦信号）→ **回顾**上一轮建议 → **生成** 3–6 条四类建议（规则 / Skill / MCP·Hook / 工作流）→ **落点快照** → **画像**（关于你 / 偏见雷达 / 碰撞）→ **报告落盘**。

建议账本的状态机：

```
pending ──本轮回顾──┬─ resolved（已落实/摩擦消失）→ 终态，永不重提
                    └─ persisted / stale → rejected（默认否决，note 记录原因）→ 终态
rejected（/bk_dream reject 显式否决，或默认否决）→ 终态
```

- 落点快照写入时机在本轮建议生成**之后**，因此它天然等于「下轮回顾时建议的提议时状态」；下轮用 `提议时快照 vs 当前现状` 的 diff 判断建议是否被落实。
- 报告里能看到「已否决（含默认否决）」分组，默认否决不会被静默丢掉。
- 单飞：分析进行中再次调用会直接提示；生命周期取消/卸载会中止在飞分析。
- 成本：一次 analyze 最多 `1（review）+ 1（advisor）+ 1（dream）+ maxFacets` 次后台 LLM 调用，模型可用 `analyzeModel` 单独指定；低频操作，按需运行即可。

## 配置

配置来源优先级（高 → 低）：

1. `<dreamDir>/config.json`（运行时覆盖，`/bk_dream on|off` 写的就是它，可热改后下次读取生效）；
2. profile patch 条目里的 `config`（整体浅替换）；
3. 内置默认值。

`dreamDir` 只能由 patch/默认值决定，`config.json` 覆盖不能移动数据根，避免层级漂移。

| 键 | 默认 | 范围 | 说明 |
|---|---|---|---|
| `dreamDir` | `null` → `$DSH_HOME/dream` 或 `~/.dsh/dream` | 非空字符串 | 数据根目录；相对路径按 DSH home 解析，支持 `~` |
| `passive` | `false` | 布尔 | 关闭**自动**总结（手动命令仍可用） |
| `summarizeAfterTokens` | `10000` | 500–10,000,000 | 自上次游标以来累计估算 token 达此值自动总结 |
| `maxChunkTokens` | `30000` | 1,000–2,000,000 | 单次送模型的对话预算，超出留到下次 |
| `maxInputBytes` | `400000` | 10,000–10,000,000 | 单次输入的硬字节上限（UTF-8） |
| `maxOutputTokens` | `1200` | 100–32,000 | 总结输出 token 上限 |
| `timeoutMs` | `180000` | 5,000–1,800,000 | 单次后台 LLM 超时（毫秒） |
| `includeSubagents` | `false` | 布尔 | 是否也总结 `origin: subagent` 的子会话 |
| `summarizeModel` | `null` | `{ provider, model }` | 总结模型覆盖；不配则用会话自己的路由 |
| `maxSessions` | `30` | 1–5000 | analyze 扫描会话上限 |
| `maxFacets` | `20` | 0–500 | analyze 无摘录会话的 LLM facet 上限（0=禁用） |
| `analyzePromptAfter` | `30` | 1–100,000 | 新增会话数达到后 `status` 里显示 analyze 到期提示 |
| `analyzeModel` | `null` | `{ provider, model }` | analyze 各 LLM 阶段的模型覆盖 |
| `toolResultChars` | `800` | 100–100,000 | 工具结果送模型前截断字符数 |
| `toolArgsChars` | `400` | 100–100,000 | 工具调用参数送模型前截断字符数 |
| `showNotifications` | `true` | 布尔 | 预留：后台结果提示开关 |

正整数非法值会被忽略，超出范围的会被夹到边界，两者都会写进 dream 日志；未知键忽略。

### 模型路由

单次后台调用按以下顺序取 `{ provider, model }`：

1. 配置的 `summarizeModel`（总结）或 `analyzeModel`（分析）；
2. 触发时会话的实时请求头 `session.requestHeader().config`；
3. 会话事件日志里最后一条 `request/header`。

三者都没有 → **自动总结直接跳过并记日志**（绝不猜一个 provider）；手动 `summarize` 会返回「当前会话没有可用的模型路由」。后台调用不带 `purpose` 字段（DSH 的 purpose 是封闭枚举，第三方没有合法值），用量自行记入 `stats.json`。

## 数据位置

默认根为 `$DSH_HOME/dream`（`DSH_HOME` 缺省时 `~/.dsh/dream`），可用 `dreamDir` 覆盖：

```
~/.dsh/dream/
├── sessions/YYYY-MM-DD-HHmm-xxxxxx.md   # 摘录（pi 兼容格式）
├── cursors/<sessionId>.json             # 每会话进度游标 { seq, tokens, file, at }
├── stats.json                           # 累计统计
├── config.json                          # 可选：运行时覆盖（/bk_dream on|off 写入）
├── logs/dream.log                       # 插件日志（超过 512KB 轮转为 dream.log.1）
├── reports/                             # 分析报告
├── suggestions.json                     # 建议账本
├── profile.json                         # 画像 / 偏见 / 碰撞
└── landing-last.md                      # 落点快照
```

所有 JSON/Markdown 写入都是 `tmp + rename` 原子替换；坏文件读取回默认值并记日志，不会抛给主流程。同一 session 单飞，卸载会话或插件时 abort 在飞任务；失败后同一会话 **10 分钟退避**，不重试风暴。

摘录示例：

```markdown
---
date: 2026-12-01T07:30:00.000Z
project: /path/to/project
sourceTokens: 12345
sessionId: <dsh session id>
summarizer: deepseek-official/deepseek-flash
---
## 输入
...
## 输出
...
## 洞察
- ...
```

`stats.json` 记录：`sessionCount`、`totalTokens`（chars/4 估算）、`providerInputTokens` / `providerOutputTokens`（模型返回的真实 usage，有则累加）、`llmCalls` / `llmFailures`、`lastSummaryAt` / `lastSummaryFile`、`lastAnalyzeAt` / `lastAnalyzeSessionCount`。

## 隐私与安全

**送进后台模型的内容**是渲染后的对话 backlog，规则固定：

- 用户消息只取 `source.kind === 'user'` 的文本，插件/工具注入的合成消息默认跳过；
- assistant 只取文本与工具调用名 + **截断后的参数**（默认 400 字符）；reasoning 一律变 `[reasoning omitted]`；
- 工具结果截断到默认 **800 字符**，错误结果带 `[ERROR]` 标记；
- 图片等非文本块变 `[non-text content omitted]`，**不传图片**。

**不会做的事**：

- 不写入、不追加 DSH 会话日志（DSH 对未知事件 fail-closed，会破坏会话可重建性）；
- 不自己解压 `~/.dsh/sessions/**/session*.jsonl.zstd`，只走 `ctx.sessionQuery` 的只读接口；
- 不把总结/报告注入对话或系统提示（后台调用不产生 turn、不进上下文）；
- 不联网，不上传任何数据到本插件自己的服务器（模型调用走你已配置的 provider，按该 provider 的条款处理）。

**注意**：阈值与 `stats.totalTokens` 按**原文**估算（含 reasoning 与未截断的工具参数）；截断只发生在序列化送模型时。因此摘录内容会比统计口径更「保守」，这是有意为之——统计口径与 pi 版保持一致，便于对比。

## 故障排查

| 现象 | 排查 |
|---|---|
| 命令不存在 / 插件未加载 | 设置 → 插件清单页确认 `bk-dream` 行；抓启动 `dsh web` 的终端 stderr。**坏插件不阻断启动**，非 required 行失败只打 stderr 警告，别指望 UI 报错 |
| 启动失败 | 看终端打印的 `Full diagnostics:` 与 `~/.dsh/logs/startup-*.log` |
| `status` 显示无可用路由 | 先在该会话发一条消息（产生 `request/header`），或设置 `summarizeModel` |
| 一直不自动总结 | 检查 `/bk_dream status` 的 backlog 是否达阈值、`passive` 是否被 `/bk_dream off` 打开、是否有 in-flight、是否在失败退避窗口（10 分钟） |
| 改了代码不生效 | 实测：profile 重组不会重新求值已加载模块。必须重启 `dsh web`；想自动监听源码需给 `hmr` 配 `config.root`（配置后也要重启一次） |
| 想看后台调用细节 | `~/.dsh/dream/logs/dream.log`（轮转文件 `.log.1`）；也可看启动 `dsh web` 的终端 |
| 数据坏了 | 单文件损坏会自动回默认值；删掉对应文件即可重建，不会影响 DSH 会话 |
| ⚠️ 不要用 `dsh web --help` / `dsh <profile>` 做「只读检查」 | 启动流程会重写 profile 的 `cordis.yml`，可能把配置改坏；要读组合结果用 `--dump-config`（同样会 prepare profile，慎用） |

## 开发

```bash
npm test          # = node --test tests/*.test.mjs，当前 65 个用例全绿；零依赖，无需 npm install
npm run test:watch
```

测试用 `tests/fake-ctx.mjs` 手写最小 cordis context（`on`/`effect`/`commands.register`/`sessionQuery`/`llm.stream`/logger）驱动 `apply`，不需要真实 DSH。CI 在 Node 20/22/24 上跑同一套测试。

### 目录结构

```
dsh-bk-dream/
├── index.js                  # name / inject / apply，只做装配
├── cordis.patch.yml          # bundle 层默认配置（可抄进 profile patch）
├── package.json              # type:module，零依赖，dsh.bundle.patch
├── lib/
│   ├── commands.js           # /bk_dream 子命令路由
│   ├── config.js             # 默认值 + 归一化 + config.json 覆盖
│   ├── llm.js                # ctx.llm.stream 封装：工具参数/JSON 回退/重试/超时/用量
│   ├── paths.js              # DSH home / dreamDir 解析
│   ├── runtime.js            # 共享运行时：生命周期、in-flight、错误、能力槽
│   ├── serialize.js          # 事件→文本、截断、chars/4 估算、backlog 切分
│   ├── session-source.js     # DSH 会话读取与模型路由（sessionQuery 触点）
│   ├── storage.js            # 原子写、stats/游标/账本/画像/落点
│   ├── summarize.js          # 触发 + 单飞 + 落盘 + 游标
│   ├── ledger.js             # 建议账本状态机（默认否决/终态/分层注入）
│   └── analyze/              # 分析管线：scanner/parser/facets/aggregate/landing/
│                             #             review/advisor/dream/report + index 编排
├── tests/                    # node:test（66 个用例）
├── docs/移植经验.md           # 把 pi 扩展移植成 DSH 插件的复盘
└── .github/workflows/ci.yml
```

设计约束：所有 DSH 触点集中在 `session-source.js`（会话读取/路由）、`llm.js`（模型调用）、`commands.js`（命令注册）、`summarize.js`（事件订阅）四处；`serialize.js`、`storage.js` 等纯函数/文件层不含任何 `ctx.*`，升级 DSH 时优先改前四处。

### 版本

版本变化见 [CHANGELOG.md](CHANGELOG.md)。

## 兼容性

- 已验证 DSH **0.2.1-rc.5**（该版本事件名/服务签名仍在漂移，升级后请先跑 `npm test` 与一次真实总结）；
- `package.json` 刻意**不写** `engines.dsh` 与 `@deepseek-ai/dsh-*` peerDependencies，避免被版本门禁拒绝；代价是需要自己跟版本；
- Node.js ≥ 20（CI 覆盖 20/22/24）；纯 ESM，无构建产物，无运行时依赖。

## License

[MIT](LICENSE) © 2026 BK
