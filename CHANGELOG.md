# Changelog

本文件格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.2.0] - 2026-12-01

体验版本：分析报告与进度直接进 Web UI，不再需要翻文件。

### Added

- **右侧 Dream 面板**（`client.js`，右侧 Sidebar 引导页「Dream 报告」）：顶部统计条、分析进行中的 spinner + 脉冲进度条 + 阶段文案 + 已耗时；报告全文（轻量 markdown 渲染）与报告选择器；最近摘录列表与全文查看；刷新按钮。只读，数据来自本机 HTTP API。
- **`/bk-dream report [文件|latest|list]`**：在对话中直接输出最新/指定报告全文，作为面板之外的兜底入口。
- **分析进度上报**：analyze 管线在 scan/parse/facets/aggregate/review/advisor/dream/report 各阶段更新进度，供面板实时展示。
- **HTTP API**（`lib/api.js`，Web 宿主可用时挂载）：`GET /bk-dream/api/status|report|excerpt`，只读、仅接受目录内 `*.md` 文件名（防路径穿越）。

### Changed

- `/bk-dream analyze` 完成后会提示「右侧 Dream 面板查看完整报告 / `/bk-dream report` 查看全文」。
- 测试 66 → 84（新增 API 5 例、client 面板 13 例）。
- 引导页入口改用宿主默认卡片样式，与「文件 / 技能地图 / Git」等入口保持一致（保留月亮图标）。
- 报告 markdown 阅读样式增强：一级标题蓝色下划线、二级标题绿色左侧引导条 + 淡底、三级标题琥珀色、四级灰色；列表标记随主题蓝、引用块与代码块配色对齐宿主设计令牌。

## [0.1.0] - 2026-12-01

首个公开版本：核心总结（P1）+ 工作模式分析（P2）。零运行时依赖、无构建，纯 ESM。

### Added — 核心总结（P1）

- **自动总结**：订阅 `session/event` 的 `turn/end`，按 chars/4 估算累计 token，达 `summarizeAfterTokens`（默认 10,000）后在后台单飞执行；不 await、不阻塞回合、失败不影响主会话。
- **手动总结**：`/bk-dream summarize`，跳过阈值立即总结当前会话。
- **命令**：`/bk-dream [status|summarize|analyze|reject|on|off|help]`；`status` 展示累计统计、上次总结/分析、当前会话 backlog 与游标、模型路由、后台任务与最近错误、analyze 到期提示。
- **自动总结开关**：`/bk-dream on|off` 写入 `<dreamDir>/config.json` 运行时覆盖，立即生效且重启后保留。
- **会话读取**：统一走 `ctx.sessionQuery.readSession/listSessions`，支持冷/热会话，由宿主处理 zstd 与迁移；子会话（`origin: subagent`）默认跳过。
- **后台模型调用**：`ctx.llm.stream` 单次调用 + 一个结构化工具（`bk_dream_summary`）；`tool-call-delta` 优先，文本 JSON 抽取回退；单次重试、超时与卸载/会话销毁取消；用量写入 `stats.json`。
- **模型路由**：`summarizeModel` 配置 > 会话实时 `requestHeader` > 日志中最后一条 `request/header`；无路由时跳过，不猜 provider。
- **摘录落盘**：YAML frontmatter（`date/project/sourceTokens/sessionId/summarizer`）+ `## 输入 / ## 输出 / ## 洞察` 三段正文；文件名 `YYYY-MM-DD-HHmm-xxxxxx.md`。
- **进度游标**：`cursors/<sessionId>.json` 记录 `{ seq, tokens, file, at }`；fork 会话继承前缀默认视为已覆盖，重启不重复总结。
- **配置**：profile patch `config` + 可选 `~/.dsh/dream/config.json` 覆盖；手写归一化（正整数夹取、布尔校验、模型对象校验），非法值忽略并记日志；`maxFacets: 0` 可关闭 facet LLM。
- **存储**：`tmp + rename` 原子写；坏 JSON 回默认值不抛错；文件日志 `logs/dream.log` 超过 512 KB 轮转为 `dream.log.1`。
- **隐私裁剪**：工具结果默认截断 800 字符、工具调用参数 400 字符；reasoning 占位；非文本块（图片等）忽略；跳过注入型用户消息。
- **生命周期**：`ctx.effect` 统一注册/卸载；卸载与 `session/disposed` 时 abort 在飞任务；失败后同一会话 10 分钟退避。

### Added — 工作模式分析（P2）

- **`/bk-dream analyze`**：扫描近期会话（`maxSessions`，默认 30；排除子会话与空壳），解析工具使用/错误分类/修改文件/git commit/真实 token usage/首条 prompt，生成中文报告并落盘 `reports/`。
- **报告结构**：概览 / 关于你 / 偏见雷达 / 碰撞 / 上次建议回顾 / 建议，额外含「已否决（含默认否决）」分组与「本轮异常」降级说明。
- **facets**：有摘录的会话直接复用 dream 摘录（零 LLM 成本）；无摘录会话可选 LLM 元数据提取，受 `maxFacets` 限制（0=禁用）。
- **聚合与摩擦信号**：同文件反复修改 ≥3 次、短会话（<10 分钟）、工具错误分类（按固定优先级顺序匹配）、top 工具/项目/首条 prompt。
- **建议账本与默认否决**：`pending → resolved / rejected`；一个周期未落实（`persisted`/`stale`）自动转 `rejected` 终态并记录 note，不再重提；历史注入分层（活跃全文 + 终态最近 20 条一行标题）防止重复提议。
- **`/bk-dream reject <id前缀|标题关键词> [理由]`**：无参列出可结建议；单命中置 `rejected`；多命中要求更精确。
- **落点快照**：采集 `~/.dsh/AGENTS.md`、项目 `AGENTS.md`、用户/项目 skills 目录，写入 `landing-last.md`；下轮用「提议时快照 vs 当前现状」diff 判断建议是否已落实或冗余。
- **画像 / 偏见 / 碰撞**：`profile.json`，`biases` 追加去重、最多保留 10 条。
- **降级**：任一 LLM 阶段失败只记录到报告「本轮异常」，账本与旧画像保留；分析单飞，取消/卸载中止在飞任务。

### Added — 工程与文档

- **测试**：`node --test tests/*.test.mjs`，66 个用例覆盖 config/serialize/llm/storage/命令/插件装配/parser/aggregate/landing/ledger/端到端 analyze+reject。

### Known limitations

- 无 Web 面板；命令输出为纯文本，长产物落盘后返回路径。
- 不做后台定时扫描（DSH 无官方调度 seam），analyze 只由命令触发。
- fork 会话的继承前缀按「已覆盖」处理，不做逐会话追平（低频）。
- 已验证 DSH 版本仅 0.2.1-rc.5；`engines.dsh` 与 peerDependencies 刻意留空，升级 DSH 后需自测。
- `/bk-dream on|off` 的运行时覆盖优先于 profile patch；若想以 patch 为准，需删除 `<dreamDir>/config.json` 中的对应键。
