# 开发计划阶段 4 交付报告：AI 阅读助手

日期：2026-12-14
版本：ReadFlow 0.7.0
状态：**M4 已完成并通过开发版 50/50、生产版 35/35、0.7.0 生产阶段 3 回归 26/26 与 ReaderView 重建后阶段 3 全量 90/90；真实 Provider 尚未用真实凭据复验。**

> 本报告对应《开发计划》第 4 阶段“AI 阅读助手”。此前 `PHASE5_REPORT.md` 是开发计划阶段 3（进度、标注、备份），不是 PDF 子阶段；本报告编号沿用工程既有序号 `PHASE6_REPORT.md`，避免与历史 `PHASE3_REPORT.md` 混淆。

## 1. 阶段目标与边界

目标是在四格式阅读、标注与备份闭环之上，增加“读不懂时能就地问”的能力，并保证不把书外内容当书内事实、不把 Key 写进普通配置文件：

- 设置页配置 OpenAI 兼容 Provider，Key 存 Windows 凭据管理器；
- TXT / Markdown / PDF / EPUB 划词后可提问、解释、翻译、总结；
- 上下文包含书名、作者、章节、选中文本、所在段落、前后文与最近对话，并受 token 预算约束；
- 回答流式输出，可停止、可重试；会话按书籍隔离，可重开历史；
- 无 Key、断网、限流、鉴权失败、超时、截断时有可读提示；
- 不回归四格式阅读、标注、进度与备份。

明确不做：多 Provider 管理、模型切换器、AI 回答保存为笔记、跨书引用、向量检索/RAG、全文搜索、安装包与自动更新。真实 Provider 的代理、企业网关、自签证书与限流退避不在本阶段自动化范围。

## 2. 完成结论

| 模块 | 完成度 | 说明 |
|---|---|---|
| Rust AI 后端 | 完成 | `secret_has/set/delete`、`ai_test`、`ai_stream`、`ai_cancel`；keyring + reqwest + SSE |
| 安全凭据 | 完成 | Key 只写 Windows 凭据管理器；前端不取明文；文件/数据目录/日志零命中 |
| 上下文构建 | 完成 | 默认 2000 tokens、80% 有效预算；前文→后文→段落→历史→选中文本裁剪 |
| 四格式划词入口 | 完成 | 提问 / 解释 / 翻译 / 总结；选中文本、段落、前后文按引擎补齐 |
| AI 面板 | 完成 | 380px 侧栏、流式、停止、错误重试、引用条、多轮、历史、清空本书 |
| 设置页 AI | 完成 | Base URL、模型、温度、预算、输出上限、Key 状态/保存/删除、连接测试 |
| 会话持久化 | 完成 | 复用 `ai_conversations` / `ai_messages`；`context_json` 只存摘要 |
| 模拟 Provider | 完成 | OpenAI 兼容 SSE/JSON；401/429/慢流/截断/断连/坏 SSE 故障注入 |
| 开发版 E2E | 完成 | 50/50 |
| 生产版 | 完成 | 35/35；无 DEV hook、真实 UI、零 error |
| 阶段 3 生产回归 | 完成 | 26/26；TXT 3px 色带/hover、四格式打开、备份入口 |
| 阶段 3 开发回归 | 完成 | 90/90；ReaderView 重建后四格式标注/心跳/备份未被破坏 |
| 真实 Provider | 未验证 | 需用户提供 Base URL、模型与 Key |
| AI 回答转笔记 / 多 Provider | 未开始 | 后续阶段 |

## 3. 已实现内容

### 3.1 Rust 后端 `src-tauri/src/ai.rs`

- 凭据：keyring 4.2，service `com.readflow`，account `provider:<providerId>`；`secret_has(providerId) -> bool` 只返回存在性，`secret_set` 写入，`secret_delete` 删除。
- 连通性：`ai_test({config})` 向 `${baseUrl}/chat/completions` 发一条 `max_tokens=1` 的最小请求，返回 `{ok, latencyMs, modelEcho}`；15s 测试超时。
- 流式：`ai_stream({input:{requestId,config,messages}})` 立即返回 `requestId`，后台 reqwest + rustls 发起 `stream:true` 请求，逐行读取 SSE `data:`，解析 `choices[0].delta.content` 与 `finish_reason`，按 `ai://delta/<requestId>` 推送增量；结束时 `ai://done/<requestId>`，失败时 `ai://error/<requestId>`。
- 取消：`ai_cancel({requestId})` 从 `HashMap<String, CancellationToken>` 取 token 并取消；已输出片段保留，`finishReason` 写 `cancelled`。
- 超时：连接 10s、请求总 180s；代理/自签证书交由系统网络栈与用户环境决定。
- 错误码：`AI_AUTH`（401/403）、`AI_ENDPOINT`（404）、`AI_RATE_LIMIT`（429）、`AI_BAD_REQUEST`（400）、`AI_PROVIDER_ERROR`（5xx）、`AI_TIMEOUT`、`AI_NETWORK`（连接/流中断/发送/解码失败）、`AI_BAD_RESPONSE`（非法 JSON/SSE）、`AI_KEYRING_ERROR`。错误体优先解析 `{error:{message}}`，不把 Provider 原始 JSON 直接抛给用户。
- `lib.rs` 注册 `mod ai`、`AiState` 与 6 个命令；`Cargo.toml` 新增 keyring 4.2、reqwest 0.12、futures-util、tokio、tokio-util。

### 3.2 前端服务与上下文

`src/services/aiService.ts`：

- `DEFAULT_AI_SETTINGS`：`providerId=default`、`baseUrl=https://api.openai.com/v1`、`model=gpt-4o-mini`、`temperature=0.3`、`maxOutputTokens=1200`、`contextBudget=2000`。
- 读写 `settings.json` 的 `aiSettings`；`hasAiKey`、`setAiKey`、`deleteAiKey`、`testAiConnection`、`startAiChat`；`startAiChat` 封装 Tauri 事件监听、增量回调、完成回调、错误回调与取消。
- `providerConfig` 把设置映射为 Rust `AiProviderConfig`；前端不持有 Key 明文。

`src/services/aiContext.ts`：

- `estimateTokens`：CJK 字符 ≈ 1 token，拉丁字符 4 个 ≈ 1 token。
- 预算：`max(800, min(8000, contextBudget))`，有效预算 80%，避免把 Provider 上下文吃满。
- 上下文顺序：`【书籍】` → `【章节】` → `【选中文本】` → `【所在段落】` → `【前文】` → `【后文】` → `【任务】`；无选区时明确告诉模型只回答与当前书相关的问题。
- 裁剪：前文对半保留尾部 → 后文对半保留头部 → 段落不少于 160 字 → 历史从最早移除（最多 8 条、每条 700 字） → 选中文本不少于 200 字；问题和指令不裁剪。
- 摘要：`bookTitle/author/chapterTitle/quote(40 字)/quoteHash/mode/status/finishReason/usage`；FNV-1a 哈希，`context_json` 不存完整正文。
- 系统提示：只依据给出的书籍上下文和对话回答，不编造书中不存在的内容；引用原文用「」；上下文不足直接说明。

### 3.3 阅读器与 AI 面板

- 三引擎 `text.ts` / `pdf.ts` / `epub.ts` 增加 `paragraphText` 与前后文；`ReaderSelection` 增加 `paragraphText`。PDF 段落是整页 textLayer 文本近似，EPUB 为当前章节段落近似。
- 划词工具条：五色高亮 + 批注 + “AI 提问 / 解释 / 翻译 / 总结” + 关闭；宽 520px、约 38px 高；`.compact` padding 7px、不换行；点击后捕获选区并清理系统选区，避免面板打开后选区丢失。
- `AiPanel.vue`：右侧 380px，顶栏下方到页脚上方；用户消息右对齐 `accent-soft`，助手左侧 2px 竖线；流式光标；停止；错误块显示可读原因、重试；引用条；历史列表；新建会话；删除单条/清空本书；空态快捷解释/翻译/总结；Enter 发送、Shift+Enter 换行。
- 无选区从顶栏打开时加载最近会话；新建后显示空态；关闭/返回/退出阅读前 `prepareClose` 取消流并等待完成，再冲刷进度。
- 会话仓储 `src/database/repositories/ai.ts`：`listConversations` / `listMessages` / `createConversation` / `appendMessage`（`MAX(seq)+1`）/ `touchConversation` / `deleteConversation` / `deleteBookConversations`。

### 3.4 设置页

`SettingsView.vue` 新增 AI 配置区：

- Base URL、模型、温度（0–2）、上下文预算（800–8000）、输出上限（1–8192）；
- Key 状态“已保存/未配置/检查中”，输入新 Key 覆盖、删除 Key（二次确认）；
- “保存连接配置”“测试连接”；无 Key 时测试按钮不禁用，以兼容本地无鉴权服务；真实 Provider 无 Key 会由后端返回 401；
- 文案明确 Key 只写 Windows 凭据管理器，不进 `settings.json`、数据库或应用日志。

### 3.5 数据库

- 复用 `ai_conversations` / `ai_messages`，不新增表、不加列。
- `context_json` 记录 `status`（ok/cancelled）、`finishReason`、`usage` 与摘要；Provider 归属/模型不落库，当前单 Provider 配置在 `settings.json`。
- 删除书籍时应用层先删消息再删会话；删除会话不影响标注与笔记。

## 4. 验收结果

### 4.1 开发版

`scripts/e2e-phase6.mjs` 50/50，证据 `artifacts/phase6/e2e-result.json` 与 `artifacts/phase6/e2e/00–09`：

- 设置页 AI 区块、配置持久化、Key 状态、连接测试 4–17ms、模型回显 `mock-readflow`；
- TXT 选区四入口、解释自动发送并落库、`context_json` 约 250 字符且不含正文；
- 多轮 4 条消息、seq 连续；停止后状态“已停止”且 `status=cancelled`；
- 429 可读错误 + 重试；401 映射“API Key 无效或无权限”；TRUNCATE 显示“达到长度上限”；
- 历史重开/打开；Esc 关闭；上下文压力 estimated 1316 / effective 1600；
- EPUB 翻译、PDF 提问（含页面段落）、Markdown 总结；断网后 AI 报错但 PDF 正文仍可读、可翻页；
- AI 流程未改标注；控制台零 error。

### 4.2 生产版

`scripts/check-prod-phase6.mjs` 35/35，证据 `artifacts/phase6/prod-result.json` 与 `artifacts/phase6/prod/00–06`：

- 页面 `http://tauri.localhost/`、无 `__readflowDev`、5 本书、版本 `v0.7.0 · AI`；
- 设置页 AI 区块、配置持久化、Key 已保存、连接成功；
- TXT 四入口、380px 面板、流式解释、请求 `stream:true` 且含 `【选中文本】`；历史会话可见；
- PDF 提问、上下文含 `【所在段落】`；EPUB 翻译；Markdown 总结；
- 四本书测试会话通过真实 UI 清空；
- `settings.json`、数据目录、生产模拟日志均不含 `mock-key`；请求均带 Authorization；
- 控制台零 error。

### 4.3 回归

- `scripts/check-prod-phase6-regression.mjs` 26/26：0.7.0 生产版书架/版本、PDF 页槽/文本层/面板、TXT 真实高亮 3px/hover/面板/删除、EPUB iframe/标注入口、Markdown 渲染、设置页备份区、零 error。证据 `artifacts/phase6/prod-phase5-regression.json`、`prod/10–14`。
- `scripts/e2e-phase5.mjs` 90/90：ReaderView 重建后的开发版四格式标注、批注、书签、悬停、pagehide/5s 心跳、真实备份全部通过。证据 `artifacts/phase5/e2e-result.json`。

### 4.4 构建

`pnpm build`（含 `vue-tsc --noEmit`，0 错误）、`cargo check`、`pnpm tauri build --debug --no-bundle` 均通过；生产 exe 为 `src-tauri/target/debug/readflow.exe`，版本 0.7.0。

## 5. 安全与隐私

- 前端只调用 `secret_has`，不提供 `secret_get`；渲染进程拿不到明文 Key。
- E2E 与生产检查扫描 `settings.json`、数据目录（含 DB、封面、设置）、模拟日志，`mock-key` 0 命中。
- 模拟 Provider 日志只记录 `method/path/model/stream/temperature/maxTokens/messages/authorizationPresent/authorizationLooksLikeMock/durationMs`，不记录 Key 与完整 Authorization。
- 阅读、导入、标注不触发任何外部请求；仅点击 AI 入口后访问用户配置的 Base URL。
- 备份导出只包含 DB 快照、设置、封面与清单，不含 Key。

## 6. 过程风险与修正

1. ReaderView 在一次编辑中曾被误覆盖，原文件无 Git 备份；已从会话轨迹的 Read 片段与生产编译产物重建 1189 行 `ReaderView.vue`，`vue-tsc` 通过，并以 `e2e-phase5.mjs` 90/90 与生产回归 26/26 验证既有功能未被破坏。后续如需继续大改，建议先初始化 Git 或至少复制快照。
2. 首轮 AI E2E 46/50，4 个失败均为测试脚本把 `.is-streaming` 草稿当作已完成，导致“新建会话/发送”被 busy 挡住；修正为等待 `.assistant:not(.is-streaming)` 后 50/50，产品逻辑未改。
3. PDF 段落使用整页 textLayer 文本近似，可能包含页脚“第 1 页 / 共 8 页”；已在 E2E 接受，并在 UI 规范中标注。
4. 429 首版直接展示 Provider JSON；已解析 `{error:{message}}` 并只显示可读消息。

## 7. 已知限制

- 真实 OpenAI / DeepSeek / 企业网关未用真实 Key 复验；代理、自签证书、网关额外鉴权、真实限流退避策略需按用户环境补测。
- token 估算为字符近似，不是 Provider 分词器；超长书页可能提前裁剪。
- PDF 段落为页级近似；跨页选区只取第一页。
- 当前单 Provider（`default`），不支持多 Provider 切换与模型列表。
- AI 回答不能保存为笔记，不能跨书引用。
- 无 Key 时阅读、标注、备份不受影响；AI 入口会提示配置 Key。
- 取消/错误状态存 `context_json`，未新增数据库列，历史列表按会话时间排序。

## 8. 交付物

- 代码：`src-tauri/src/ai.rs`、`src-tauri/src/lib.rs`、`src/services/aiService.ts`、`src/services/aiContext.ts`、`src/database/repositories/ai.ts`、`src/components/AiPanel.vue`、`src/views/ReaderView.vue`、`src/views/SettingsView.vue`、三引擎与类型/样式。
- 脚本：`scripts/mock-ai-provider.mjs`、`scripts/e2e-phase6.mjs`、`scripts/check-prod-phase6.mjs`、`scripts/check-prod-phase6-regression.mjs`。
- 证据：`artifacts/phase6/e2e-result.json`（50/50）、`prod-result.json`（35/35）、`prod-phase5-regression.json`（26/26）、`mock-ai-e2e.log`、`mock-ai-prod.log`、`e2e/00–09`、`prod/00–14`。
- 文档：`DEVELOPMENT_PLAN.md`、`PRD.md`、`ARCHITECTURE.md`、`API_DESIGN.md`、`DATABASE_DESIGN.md`、`TEST_PLAN.md`、`UI_GUIDELINES.md`、`README.md`、`CHANGELOG.md`、`testdata/README.md`。
- 版本：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、侧栏 `v0.7.0 · AI`。

## 9. 交付状态与后续

0.7.0 可作为“四格式阅读 + 标注 + 备份 + AI 阅读助手”的开发版交付。用户验收时需明确：当前 AI 只验证到本地模拟 Provider；真实 Provider 需要用户提供 Base URL、模型与 Key 后复验。验收后应删除测试 Key `mock-key`、恢复默认 AI 配置，并确认历史会话已清空。下一步可进入开发计划阶段 5（笔记与知识整理）或先做真实 Provider 联调与安装包。
