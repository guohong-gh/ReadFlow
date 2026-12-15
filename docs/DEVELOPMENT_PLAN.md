# ReadFlow 开发计划

版本：v1.7（开发计划阶段 6 测试与发布准备后）
节奏：单开发者 + AI 协作，按阶段交付；每阶段结束提交交付报告并等待确认后进入下一阶段。

## 0. 阶段总览

| 阶段 | 目标 | 预估 | 状态 |
|---|---|---|---|
| 0 | 调研与技术验证 | 1–2 天 | 已完成（2026-12-14） |
| 1 | 基础设施 + 书架 | 2–3 天 | 已完成（2026-12-14） |
| 2 | 四格式阅读器（EPUB→PDF→TXT→MD） | 6–8 天 | 已完成：EPUB + PDF + TXT/Markdown（2026-12-14） |
| 3 | 进度、标注、书签、备份 | 3–4 天 | 已完成（0.6.0，2026-12-14） |
| 4 | AI 阅读助手 | 4–5 天 | 已完成（0.7.0，2026-12-14；真实 Provider 待用户凭据复验） |
| 5 | 笔记、历史、统计、快捷键、体验打磨 | 4–5 天 | 笔记部分已完成（0.8.0，2026-12-14）；阅读历史/统计按 PRD 延后到 v1.1+ |
| 6 | 测试、兼容、打包、发布 | 3–4 天 | 发布候选 0.9.3（2026-12-14）；安装包内置 WebView2 引导 + 真实 CSP + AI Provider 设置区重做 + 思考模式开关；干净 Windows 10/11 验证未执行，1.0.0 待验证 |

## 1. 阶段 0（已完成）

- 环境勘查、依赖版本核实、Spike 工程（`spikes/tauri-smoke`）实际运行。
- 已验证：Tauri 窗口、epub.js 目录/CFI、PDF.js 渲染/文本层/选择、SQLite 迁移/事务读写、Keyring 凭据读写删、SSE 流式与取消。
- 产出：PRD / ARCHITECTURE / TECH_STACK / UI_GUIDELINES / DATABASE_DESIGN / API_DESIGN / DEVELOPMENT_PLAN / TEST_PLAN。
- 遗留：见阶段 0 报告“遗留问题”。

## 2. 阶段 1：基础设施与书架

### 任务

1. 初始化正式工程（`src/` + `src-tauri/`），接入 Pinia、Tailwind 4、Lucide、字体与设计 token。
2. 搭建主窗口：左导航 / 书架 / 设置；路由；全局状态与错误提示。
3. SQLite 接入与迁移 v1（books/categories/reading_progress/annotations/notes/ai）。
4. 书籍导入：文件选择 + 拖拽、格式识别、元数据、封面、哈希去重、事务。
5. 书架：网格/列表、最近阅读、状态、收藏、分类、缺失检测、重定位、删除记录。
6. 空/加载/错误状态与首次启动引导。

### 验收

- 导入 4 种格式各 1 本，重启后书架完整；重复导入被拦截；文件移走后标记缺失并可重定位。
- `pnpm build`、`cargo clippy` 通过；控制台无错误；删除记录不影响原文件。
- 界面在 1280×720、1440×900、1920×1080 下无溢出。

### 实现结果（2026-12-14）

- 六项任务全部落地：正式工程、主窗口/路由/主题/Toast/确认弹窗、SQLite v1 八表迁移、四格式导入（选择器 + 拖拽 + 去重 + 封面 + 元数据）、书架网格/列表/分类/收藏/状态/缺失/重定位/删除、空/错/骨架/引导状态。
- 额外完成：跨进程持久化验证、生产资源内嵌版启动验证、删除原子性设计（显式顺序 + 笔记保留）、导入原子性改良（封面先落盘、单行插入、失败清理）。
- 实现差异（详见 ARCHITECTURE ADR）：书籍登记原路径不复制；封面 data URL 走 IPC；`tauri-plugin-sql` 无事务 API，多表删除按显式顺序；EPUB/PDF 元数据在前端引擎解析，Rust 只做 inspect/读字节/封面。
- 验收证据：E2E 36/36、菜单与分类 UI 11/11、重启持久化 6/6、生产 `--no-bundle` 启动检查通过；`pnpm build`、`cargo check`、`cargo clippy -D warnings` 均通过；控制台零 error。
- 阶段 1 未做：原生文件对话框与真实 OS 拖拽的自动化（导入管线经 dev hook 验证）；ESLint（仅 vue-tsc + clippy + 运行检查）；TXT/MD 阅读引擎（阶段 2）。

## 3. 阶段 2：阅读器（严格串行）

### 3.1 EPUB（2–3 天）

- 打开、目录树、章节跳转、分页/滚动、字体/字号/行距、位置读取与恢复、文本选择、搜索、CFI。
- 验收：3 个 EPUB 样本（普通小说、多级目录、图片排版）位置恢复误差 ≤ 1 段；目录 100% 准确。

#### 实现结果（2026-12-14）

- 完成：沉浸式阅读页、多级目录跳转、上一页/下一页、字号/行高/三主题、键盘翻页、CFI 位置保存与重开恢复、返回书架 flush、最近阅读真实数据、错误态。
- 未完成：文本选择、高亮、全文搜索、滚动/双页模式；复杂竖排/固定版式和多级大目录样本尚未验证。
- 验收证据：`scripts/e2e-phase2.mjs` 46/46、`scripts/check-prod-phase2.mjs` 9/9；截图 `artifacts/phase2/`。详见 `docs/PHASE2_REPORT.md`。

### 3.2 PDF（2 天）

- 渲染、连续滚动、单页/双页、缩放、目录、页码跳转、文本层选择、全文搜索、页内坐标。
- 验收：文本型、双栏、表格 PDF 可读；100 页 PDF 首页 < 1.5s；扫描版明确提示“无文本层”。

#### 实现结果（2026-12-14，版本 0.4.0）

- 完成：详情入口、连续滚动、按页懒渲染、页码上一页/下一页、两级目录跳转、60–250% 缩放、适合宽度、文本层选择、按页码恢复、三主题外壳。
- 数据：`reading_progress.locator_json` 增加 `format:'pdf', page`；缩放写入 `pdfZoom`。
- 修复：补 PDF.js CMap/标准字体资源，中文 PDF 正常渲染；文本层恢复 `user-select:text`；缩放取消旧 RenderTask。
- 未完成：双页、页内坐标、全文搜索、扫描版提示、100 页性能压测。
- 验收证据：`scripts/e2e-phase3.mjs` 50/50、`scripts/check-prod-phase3.mjs` 12/12、`scripts/check-epub-regression.mjs` 12/12；详见 `docs/PHASE3_REPORT.md`。

### 2.3 TXT（1–1.5 天）

- 编码识别、分块加载、段落排版、字符偏移、搜索、大文件。
- 验收：UTF-8/UTF-16/GB18030 正确显示；50MB 文件打开 < 1s、滚动不卡顿；重启位置准确。

#### 实现结果（2026-12-14，版本 0.5.0）

- 完成：UTF-8/GBK 整文件编码探测与解码（UTF-16 走 BOM 分支但暂无样书实测）、章节切块、连续滚动、目录、上一页/下一页、字号/行高、三主题、文本选择、字符偏移恢复；32MB 上限与解码失败提示。
- 未完成：50MB 级分块加载、UTF-16/GB18030 样书实测、全文搜索、无章节文本的高级分段。
- 验收证据：`scripts/e2e-phase4.mjs` 56/56（含 GBK 样书）；截图 `artifacts/phase4/08-gbk.png`。

### 2.4 Markdown（1 天）

- 标题、列表、表格、引用、代码块、图片；目录；标题锚点 + 字符偏移；搜索。
- 验收：含表格/代码/图片的样本渲染正确；从目录跳转到标题；重启恢复位置。

#### 实现结果（2026-12-14，版本 0.5.0）

- 完成：markdown-it 动态加载、H1–H3 目录、表格/代码/引用/列表/链接渲染、连续滚动、字符偏移恢复；内联 HTML 关闭，避免书籍内脚本。
- 未完成：图片与远程资源策略、脚注/数学公式、全文搜索、超长文档分块。
- 验收证据：`scripts/e2e-phase4.mjs` 56/56；截图 `artifacts/phase4/05-md-first.png` 至 `07-md-last.png`。

### 2.5 统一阅读体验

- 显示设置、纯净模式、快捷键、四种引擎统一 `ReaderEngine` 接口与生命周期（destroy/资源释放）。

## 4. 阶段 3：进度与标注

- 自动保存（阶段 2 已有 500ms 防抖；阶段 3 增加 5s 强制与关闭前 flush 校验）；位置恢复与失败回退（fallbackText 搜索）。
- 高亮（5 色）、书签、批注；整书标注列表与跳转；重排后位置重算。
- 备份/恢复：`VACUUM INTO` + settings + manifest；恢复前自动备份；失败回滚。
- 验收：强制杀进程后进度最多回退 5s；字号/窗口变化后高亮仍准确；备份恢复后数据一致。

### 实现结果（2026-12-14，版本 0.6.0）

- 进度可靠性：保留 500ms 防抖，增加 5s 心跳、`pagehide`/`visibilitychange` 立即 flush、串行保存队列；实测 `pagehide` 后 450ms 内落盘、连续滚动 6.4s 心跳写入最新页码。真实进程强杀/断电仍未验证。
- 标注：TXT/Markdown 字符区间 + 跨 inline 切分；PDF 归一化矩形 overlay + 点击命中；EPUB CFI Range SVG + `pointer-events` 修复。5 色、书签、批注、整书面板、跳转、改色、编辑/删除均完成。
- 备份恢复：`VACUUM INTO` + settings + covers + manifest；启动前 safety 副本；生产版验证 dark 设置 → light 备份恢复，Markdown 标注与角标回来。
- 验收证据：`scripts/e2e-phase5.mjs` 90/90、`check-prod-phase5.mjs` 32/32、`check-restore-phase5.mjs` 19/19；`artifacts/phase5/`。
- 未完成/未验证：全文搜索、PDF 跨页选择、重叠标注、跨块/表格/嵌套链接、真实强杀、超大备份与含引号路径、书籍原文件备份。
- 修复：EPUB 批注保存后高亮消失（差量更新）、EPUB 带批注高亮重开失败（epub.js className 不接受空格）、SVG 覆盖层不可点击。

## 5. 阶段 4：AI 阅读助手

- Provider 配置（Base URL/模型/温度）、Keyring 存储、连通性测试。
- 划词工具栏、上下文构建与预算、解释/翻译/总结/自由提问、流式、取消、多轮、历史。
- 错误处理：401/429/超时/网络中断/内容截断；重试策略。
- 验收：模拟 Provider 与真实 Provider 各通过；关闭网络时阅读不受影响；Key 不出现在任何文件/日志；上下文不超预算。

### 实现结果（2026-12-14，版本 0.7.0）

- Provider 配置：设置页支持 Base URL、模型、温度 0–2、上下文预算 800–8000、单次输出上限 1–8192；`ai_test` 真实 POST `/chat/completions`，返回延迟与模型名。
- 安全凭据：Rust `keyring 4.2` 写入 Windows 凭据管理器（service `com.readflow`、account `provider:default`）；前端只有 `secret_has`、`secret_set`、`secret_delete`，不提供读取明文接口；设置页、`settings.json`、数据库与模拟日志扫描均未出现测试 Key。
- Rust 代发：`ai_stream` 读取系统凭据、reqwest + rustls 发请求、逐行解析 SSE、`ai://delta|done|error/<requestId>` 事件；`CancellationToken` 支持停止，取消返回 `finishReason=cancelled`；错误映射 `AI_AUTH`、`AI_ENDPOINT`、`AI_RATE_LIMIT`、`AI_BAD_REQUEST`、`AI_PROVIDER_ERROR`、`AI_TIMEOUT`、`AI_NETWORK`、`AI_BAD_RESPONSE`、`AI_KEYRING_ERROR`。
- 上下文：`src/services/aiContext.ts` 构建 system + 最近 8 条历史 + 当前书籍/章节/选中文本/所在段落/前后文/任务；默认 2000 tokens（800–8000），按 80% 有效预算依次裁剪前文→后文→段落→历史→选中文本，问题和任务不裁剪；`context_json` 只保存书名、作者、章节、40 字引用、哈希、模式、状态、finishReason 与 usage。
- 交互：四格式划词工具条增加“提问 / 解释 / 翻译 / 总结”；右侧 380px AI 面板，用户消息右对齐、助手消息 2px 竖线、流式光标、停止、错误重试、引用条、空态快捷操作、Enter 发送 / Shift+Enter 换行。
- 会话：按书籍隔离 `ai_conversations` / `ai_messages`，支持历史上限展示、打开、删除单条、清空本书；状态与 Provider 归属写入 `context_json`，不新增数据库表。
- 验收证据：`scripts/e2e-phase6.mjs` 50/50；`scripts/check-prod-phase6.mjs` 35/35；0.7.0 生产阶段 3 回归 26/26；阶段 3 开发回归 `e2e-phase5.mjs` 90/90。证据 `artifacts/phase6/e2e-result.json`、`prod-result.json`、`prod-phase5-regression.json`、模拟日志与截图。
- 验收后清理：测试 Key `mock-key` 已从 Windows 凭据管理器删除，`aiSettings` 已恢复 `https://api.openai.com/v1` / `gpt-4o-mini`，界面显示“未配置”；生产测试 AI 会话已清空。
- 未完成/未验证：真实 OpenAI 兼容 Provider 的真实 Key 端到端验收（当前只有模拟 Provider）；超时 180s 的真实等待未做长测；PDF 段落取整页文本近似；AI 回答保存为笔记属于阶段 5。

## 6. 阶段 5：笔记与体验

- 笔记 CRUD、Markdown、关联书籍/章节、跳回原文、保存 AI 回答。
- 阅读历史、统计（时长/本数）、快捷键、深色/暖色、面板布局、UI 精修。
- 验收：笔记长期保存；历史准确；暗色无硬编码颜色；纯净模式可退出。

### 实现结果（2026-12-14，版本 0.8.0，笔记范围）

- 数据层：新增 `Note/NoteDraft/NoteSeed` 类型与 `repositories/notes.ts`；`listNotes/listNotesByBook/getNote/countNotes/createNote/updateNote/deleteNote` 全部走 SQLite；删除书籍时 `book_id=NULL`、保留 `book_title`，`annotation_id` 随标注删除置空。
- 笔记页面：`NotesView` 从占位替换为完整列表页，支持新建、编辑、删除确认、标题/正文/书名/章节搜索、按书筛选、未关联筛选、空态/加载/错误态、Markdown 摘要与“回到原文”；`NoteEditorModal` 支持标题、关联书籍、章节、Markdown 编辑/预览、字数、Ctrl+S、删除和来源锁定。
- 原文关联：四格式选区工具条新增“笔记”；`?note=<id>` 在阅读器 ready 后按 locator 跳转（PDF 页码、EPUB CFI、TXT/MD 字符偏移），toast“已回到笔记引用的位置”；非本书/无 locator 给出明确提示。
- 标注与 AI：标注面板非书签项新增“存为笔记”，预填引用与批注并带 `annotationId`；AI 助手消息新增“存为笔记”，预填问题、回答、引用、章节与 compact locator，保存后关闭 AI 面板。
- Markdown 安全：`markdownService.renderNoteMarkdown` 动态加载 markdown-it 且 `html:false`，原始 HTML 只作为文本显示；摘要函数去除 Markdown 标记用于列表。
- 验收证据：`scripts/e2e-phase7.mjs` **79/79**、`scripts/check-prod-phase7.mjs` **45/45**、0.8.0 生产阶段 3 回归 **26/26**、阶段 3 开发回归 **90/90**、阶段 4 AI 开发回归 **50/50**；`artifacts/phase7/` 截图与 JSON。
- 范围说明：本阶段只交付 PRD v1.0 的“基础笔记”；阅读历史/统计、快捷键自定义、完整无障碍审计明确属于 v1.1+，未在本版实现。
- 未验证：真实 Provider 的 AI 回答存笔记、多个 EPUB 的 CFI 跨章跳转、超大量笔记的分页/索引性能。

## 7. 阶段 6：测试与发布

- 测试样本库完善、功能/兼容/异常/性能/恢复测试；控制台零错误；资源释放检查。
- 打包：NSIS 安装包 + 绿色免安装版；干净 Windows 10/11 验证。
- 文档：CHANGELOG、使用说明、已知问题。

### 实现结果（2026-12-14，版本 0.9.1 发布候选）

- 样本库：EPUB / PDF / TXT / Markdown 各 5 个。新增 100 页、双栏、扫描 PDF；GB18030、4MB TXT；EPUB 无封面、单章、1200 段长章节、极简元数据；Markdown 深目录、无标题、236KB 大文档。生成脚本 `scripts/make-release-samples.py`。`scripts/check-samples-all.mjs` 在同一轮逐一打开 20 个样本 **26/26**。
- 扫描 PDF：`PdfReader.hasText()` 检查前 3 页文本层；无文本时显示“扫描版 PDF”提示，不做 OCR。
- 异常导入：EPUB `book.ready` 6s 超时、PDF 打开 12s 超时；损坏 EPUB/PDF 直接返回失败，不再带警告写入书架。
- 功能/异常/性能/恢复：`scripts/e2e-phase8.mjs` **33/33**；100 页 PDF 首屏 875ms；4MB TXT 首屏 1931ms；EPUB 1200 段 723ms；Markdown 236KB/1201 段 706ms；备份创建/校验；EPUB 开合 6 次 DOM 零残留、WebView2 内存 +2.6MB；控制台零 error。
- 全量回归：阶段 3 **90/90**、阶段 4 **50/50**、阶段 5 **79/79**。
- 生产版：`check-prod-phase8.mjs` **45/45**、`check-prod-phase8-regression.mjs` **26/26**；无 DEV hook；版本 `v0.9.1 · 候选版`。
- 发布前加固（0.9.1）：安装包内置 WebView2 Evergreen 引导程序（`embedBootstrapper`，安装包 7,787,168 B）；CSP 从 `null` 落地为真实策略并以响应头下发，生产版注入外部脚本触发 `script-src-elem` 违规证明生效；新增 `scripts/check-prod-epub-csp.mjs`，CSP 下 EPUB 划词/高亮/悬停/重开/删除 **12/12**。
- 打包：NSIS 安装包 7.43 MiB + 绿色版 zip 7,076,639 B；静默安装 exit 0、安装版启动、静默卸载 exit 0，测试目录与卸载注册表项清理完成。
- **未完成**：干净 Windows 10/11 实机或虚拟机验证；真正缺 WebView2 的机器；旧版 WebView2；代码签名、自动更新。当前只在 Windows 11 build 26300 实机验证，因此保持 0.9.2 候选版，正式 1.0.0 需补齐这些条件。
- 证据：`artifacts/phase8/e2e-result.json`、`artifacts/phase8/prod-result.json`、`artifacts/phase8/prod-epub-csp.json`、`artifacts/phase8-regression/prod-core-regression.json`、`artifacts/phase8/e2e/*.png`、`release/`。

### 0.9.2 增量（2026-12-14，AI Provider 设置区重做）

- 设置区：服务商下拉（DeepSeek / 自定义）+ 模型下拉 + 填 Key，单一「保存并测试」同时落盘配置与 Key，避免 0.9.1“只保存 Key、Base URL 仍是 OpenAI”的重启失效；新增 `secret_hint` 显示 “已保存 ••••8c8c”。
- 默认值：Base URL `https://api.deepseek.com`、模型 `deepseek-flash`、输出上限 4096；旧配置按 baseUrl 推断服务商。
- 验证：`pnpm typecheck` 通过；开发版保存并测试 297ms / 重启后 195ms 均成功；真实 DeepSeek 划词解释首字约 1.0s、288 字完整、零 console error。
- 未做：DeepSeek 思考模式开关（`thinking` 参数）与 `reasoning_content` 展示；其余三种划词动作的真实 Provider 全量回归。

### 0.9.3 增量（2026-12-14，思考模式开关与真实 Provider 回归）

- 设置区「高级」新增思考模式下拉（自动 / 关闭）；`AiSettings` 增加 `thinkingMode`，`AiProviderConfig` 增加可选 `thinking`；Rust 校验后写入请求体 `{"thinking":{"type":"disabled"}}`，自定义服务商不发送。
- 真实 DeepSeek 回归：翻译 40 字、总结 118 字、解释 244 字、提问 64 字、多轮追问英文、停止生成（状态“已停止”）、AI 回答存笔记（列表可见、正文完整、删除归零）；关闭思考后首字 59–71 ms。
- 未做：`delta.reasoning_content` 展示与 `reasoning_effort` 透传；错误分支（401/429/超时）仍未用真实服务商构造。

## 8. 里程碑与依赖

```
M0 技术验证（完成）
 └─ M1 可导入、可管理书架
     └─ M2 EPUB 可读 → PDF → TXT → MD（每个单独验收）
         └─ M3 进度与标注可靠（完成 0.6.0）
             ├─ M4 AI 可用且安全（完成 0.7.0）
             └─ M5 笔记（完成 0.8.0）与体验（历史/统计延后）
                 └─ M6 可发布
```

阶段 3 依赖阶段 2 的 locator 稳定；阶段 4 依赖阶段 3 的选区与上下文提取；阶段 5 依赖阶段 3/4 的数据结构。

## 9. 工程纪律

1. 一次只推进一个模块；不并行开发书架 + 阅读器 + AI。
2. 每完成模块：`pnpm build` + `vue-tsc` + `cargo clippy` + 相关测试 + 控制台检查 + 资源释放检查。
3. 不留未说明 TODO；不以假数据/空函数冒充完成；不删测试换通过。
4. 文档同步：DEVELOPMENT_PLAN / CHANGELOG / TEST_PLAN / 架构变更记录。
5. 重要操作先确认：删除文件、大重构、换技术栈、改用户数据、上传书籍内容。

## 10. 风险与缓冲

| 风险 | 阶段 | 缓冲策略 |
|---|---|---|
| epub.js 高亮/iframe 选择问题 | 2/3 | 预留 1 天；备选自绘高亮层 |
| PDF.js 大文件内存 | 2 | 分页卸载、只保留可视页 canvas |
| TXT 超大文件编码/索引 | 2 | Rust 分块索引；先支持 ≤200MB |
| Rust SSE 弱网/取消 | 4 | 单独 spike + 超时/重连策略 |
| Windows 10 WebView2 旧版本 | 6 | 兼容矩阵；必要时提示升级运行时 |
| UI 打磨耗时超预期 | 5 | 限定 3 轮内；以可用性优先 |

## 11. 阶段 0 决策记录

- 确认采用 Tauri 2 + Vue 3 + TS + Vite 8 + Pinia 4 + Tailwind 4。
- SQLite 采用 `tauri-plugin-sql`（sqlx 迁移），不引入 ORM。
- Key 存 Windows Credential Manager（keyring 4），AI 请求由 Rust 代发。
- TypeScript 锁定 6.0.3，暂不升级 7。
