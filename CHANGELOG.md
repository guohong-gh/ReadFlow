# Changelog

遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 结构，版本号在正式发布后使用语义化版本。

## [未发布]

### 新增

- 持久化运行日志：JSON Lines 写入 `%LOCALAPPDATA%\com.readflow.app\logs\readflow.log`，2 MB 滚动保留 3 份；前端未捕获异常、Vue 错误和阅读器打开失败落盘，Key/token 字段脱敏。
- PDF 按需读取：新增 `book_read_range` 与 `PDFDataRangeTransport`，打开和封面提取只读取需要的字节区间，单次上限 64MB。

### 变更

- `ReaderView.vue` 完成标注、AI 会话、引擎生命周期与面板协调拆分，1,329 行降至 728 行；行为由 phase1/4/5/6 回归覆盖。
- EPUB 全量读取上限调整为 256MB，TXT/Markdown 维持 32MB；超限文件在导入检查阶段提前拒绝。
- AI Base URL 远程地址强制 HTTPS；仅本机、回环与私网地址允许 HTTP。
- 删除未使用的 `reading_sessions` 表；迁移 v2 清理旧库，删除书籍时不再执行无效清理。

### 安全

- 将 `epubjs` 的传递依赖 `@xmldom/xmldom` 从 0.7.13 override 到 0.8.15，修复 15 个已知 XML 注入/DoS 漏洞。
- 移除 CSP 的 `script-src 'unsafe-inline'`，主文档仅允许同源脚本。

## [0.9.3] - 2026-12-14

0.9.3 在 0.9.2 的 AI 设置基础上补上**思考模式开关**，并用真实 DeepSeek 完成四类划词动作、多轮追问、停止生成与存笔记的端到端回归。干净 Windows 10/11 验证仍未执行。

### 新增

- 设置「高级」新增**思考模式**下拉：`自动`（服务商默认）与`关闭`。关闭后请求体发送 `thinking: {"type":"disabled"}`，首字明显更快、少占输出预算，适合划词翻译与简短解释。
- `AiSettings` 增加 `thinkingMode`，`AiProviderConfig` 增加可选 `thinking: 'enabled' | 'disabled'`；后端校验非法值返回 `AI_INVALID_THINKING`，字段缺省时不发送，兼容不支持该参数的 OpenAI 兼容服务。
- 只有 DeepSeek 预设会把 `thinking` 传给 Rust；切到“自定义”时该下拉禁用且不发送该字段，避免第三方端点因未知字段报 400。

### 改进

- 旧配置没有 `thinkingMode` 时归一化为 `auto`，升级不丢配置、不改变原有行为。
- 设置页路线图与侧栏版本同步为 `v0.9.3 · 候选版`。

### 验证

- `pnpm typecheck` 通过；关闭思考后连接测试 324 ms 成功，`settings.json` 落盘 `thinkingMode: disabled`。
- 真实 DeepSeek（关闭思考）：翻译 40 字、首字 63 ms；总结 118 字、首字 59 ms；解释 244 字、首字 60 ms；提问 64 字；多轮追问返回英文；流式中点停止后状态“已停止”，无残留 streaming 节点。
- AI 回答存笔记：编辑器正常打开、保存后列表可见、正文为完整回答、删除归零；测试会话与笔记均已清理。
- 生产版（0.9.3 安装包/便携版）：核心回归 **26/26**、CSP 下 EPUB 标注 **12/12**、AI 设置区 **15/15**（含思考模式下拉与落盘一致、真实 DeepSeek 连接 178 ms）；生产包真实划词解释 142 字、197 ms 返回，零 console error。
- 静默安装 exit 0，注册表 `DisplayVersion 0.9.3`；安装版 `v0.9.3 · 候选版`、5 本书、无 DEV hook、设置页三个下拉正常；静默卸载 exit 0，目录、卸载注册项与进程均清理。
- 发布产物：NSIS 安装包 `release/ReadFlow_0.9.3_x64-setup.exe`（7,790,469 B，SHA-256 `2578C794BC63DD6126DCC9DA197ABE635FEE9A38E21FA61C680CC4608C40770C`）；绿色版 `release/ReadFlow_0.9.3_x64-portable.zip`（7,082,055 B，SHA-256 `66BD354E987AB6EF8DD4B7C1EAD317204AA178350E8632798F58137AF94DBE8B`）；便携 exe 12,659,200 B（SHA-256 `A43E2FA23082B92926FB8EAF9AC9645DB35C0EB4E77C1C3D25D888B7864B652B`）。0.9.2 产物移入 `artifacts/phase8/release-0.9.2/`。
- 未验证：`delta.reasoning_content` 展示、`reasoning_effort` 透传、401/429/超时的真实构造；干净 Windows 10/11。

## [0.9.2] - 2026-12-14

0.9.2 是**AI Provider 接入与设置区重做**候选版。功能与 0.9.1 相同，改动集中在「AI 阅读助手」的配置体验与真实 DeepSeek 接入。干净 Windows 10/11 验证仍未执行。

### 新增

- 新增服务商预设 `src/services/aiProviders.ts`：目前内置 DeepSeek（Base URL `https://api.deepseek.com`，模型 `deepseek-flash` / `deepseek-v4-pro`，默认输出上限 4096），并保留“自定义”服务商以兼容任意 OpenAI 兼容端点。
- 「AI 阅读助手」设置区重做：服务商下拉 + 模型下拉（不需要手敲模型名）+ 需求 API Key 即完成配置；只有在“自定义”模式下才显示 Base URL 输入；上下文预算与输出上限前置，温度收进「高级」折叠。
- 新增后端命令 `secret_hint`：返回 `••••` + Key 末 4 位（长度 ≤ 8 时返回“已保存（较短）”），用于设置页显示“已保存 ••••8c8c”，让用户确认当前用的是哪个 Key。
- 单一主按钮「保存并测试」：一次点击同时保存服务商/模型/参数与（如有新输入的）API Key，并立即发起连通性测试；次级按钮「仅测试连接」只做测试不写入。
- 选 DeepSeek 预设时自动把输出上限抬到 4096，并显示“当前思考模式默认开启，建议输出上限不低于 4096”的提示。

### 修复

- 修复“保存了 Key、当时能用、重开就连不上”：旧设置页把「保存 Key」和「保存连接配置」拆成两个按钮，用户只点了前者，`settings.json` 里 `aiSettings` 仍是 OpenAI 默认值，重启后 Base URL 回落到 `https://api.openai.com/v1`，DeepSeek 的 Key 自然失效。现在配置与 Key 同一按钮落盘。
- 模型与 Base URL 默认值从 OpenAI（`gpt-4o-mini`）改为 DeepSeek（`https://api.deepseek.com` / `deepseek-flash`），输出上限默认从 1200 提到 4096；`normalizeAiSettings` 对缺失 `provider` 的旧配置按 baseUrl 推断服务商，升级后不会丢配置。
- 设置页“路线图”更新为 0.9.2 口径；侧栏版本标识改为 `v0.9.2 · 候选版`。

### 验证

- `pnpm typecheck` 通过。
- 开发版（`pnpm tauri dev`）实测：旧 OpenAI 配置载入时服务商正确推断为“自定义”、模型 `gpt-4o-mini`、Key 状态“已保存 ••••8c8c”；切到 DeepSeek 后模型变 `deepseek-flash`、输出上限自动 4096、地址提示 `https://api.deepseek.com/chat/completions`。
- 点「保存并测试」：toast“AI 配置已保存 / AI Provider 连接成功”，结果“连接成功 · 297 ms · 模型 deepseek-flash”；`settings.json` 落盘 `baseUrl https://api.deepseek.com`、`model deepseek-flash`、`provider deepseek`、`maxOutputTokens 4096`。
- 重启应用后服务商、模型、Key 状态全部恢复，复测 195 ms 成功，控制台零 error。
- 真实 DeepSeek 划词「解释」端到端：TXT 选中 30 字 → 工具条 →「解释」→ AI 面板自动打开并带引用条；首字约 1.0 s，整段回答 288 字，结构完整、未被输出上限截断，零 console error（截图 `artifacts/phase8/prod/15-deepseek-answer.png`）。
- 生产版（0.9.2 安装包/便携版）：核心回归 **26/26**、CSP 下 EPUB 标注 **12/12**、新增 `scripts/check-prod-ai-settings.mjs` **13/13**（服务商/模型下拉、Key 掩码、settings.json 无明文、真实 DeepSeek 连接 905 ms）；生产包真实划词「解释」291 字完整返回，零 console error。
- 静默安装到 `artifacts/phase8/install-0.9.2` exit 0，注册表 `DisplayVersion 0.9.2`，安装版版本 `v0.9.2 · 候选版`、5 本书、无 DEV hook；静默卸载 exit 0，目录、卸载注册项与进程均清理。
- 发布产物：NSIS 安装包 `release/ReadFlow_0.9.2_x64-setup.exe`（7,790,343 B，SHA-256 `36CA631939C9FE01ACE9E77B3800E63DFBE2F4A568FAE7C398620816B39EA41A`）；绿色版 `release/ReadFlow_0.9.2_x64-portable.zip`（7,080,437 B，SHA-256 `CB0B6AD946EA5FD2490C1F03889AE93EFCA3097A70C43DADF1A5971A81C5CDF0`）；便携 exe 12,657,664 B（SHA-256 `2BE594F840470C58E23B0C862AD9F8355FF17D81F422806A0793E5C72A9AE349`）。0.9.1 产物移入 `artifacts/phase8/release-0.9.1/`。
- 未验证：DeepSeek 思考模式（默认开启）在长回答下的表现、其余三种划词动作与多轮追问的真实 Provider 全量回归、干净 Windows 10/11。

## [0.9.1] - 2026-12-14

0.9.1 是 0.9.0 的**发布前加固候选**，功能范围不变，只补两项发布条件：安装包内置 WebView2 引导程序，以及真正生效的 CSP。干净 Windows 10/11 验证仍未执行。

### 新增

- 安装包内置 WebView2 引导：`tauri.conf.json` 的 `bundle.windows.webviewInstallMode` 设为 `embedBootstrapper`。干净 Windows 10 即使没有 WebView2 Runtime，安装时也会自动拉起 Evergreen 引导安装，不再出现“装完打不开”。安装包体积因此从 5,897,615 B 增至 7,787,168 B。
- 新增真实 CSP：`app.security.csp` 与 `devCsp` 从 `null` 落地为可执行策略（`default-src 'self'`、`script-src 'self' 'unsafe-inline'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data: blob:`、`font-src 'self' data:`、`frame-src blob:`、`worker-src 'self' blob:`、`connect-src 'self' ipc: http://ipc.localhost`，dev 额外放开 `ws://localhost:1420 http://localhost:1420`）。此前 `docs/ARCHITECTURE.md` 声称已收紧到 `default-src 'self'`，实现却是 `null`，属文档与实现不一致。
- 新增回归脚本 `scripts/check-prod-epub-csp.mjs`：在生产版中真实打开 EPUB、iframe 内划词、上色、悬停浮层、重开持久化、二次确认删除，并监听 `securitypolicyviolation`，共 12 项。

### 修复

- 版本号升级时用全局替换误改 `src-tauri/Cargo.lock` 中 15 个依赖版本（sqlx 系列、memoffset、miniz_oxide、ndk、rand_chacha、untrusted、libloading、soup3、soup3-sys）。处置：备份为 `artifacts/phase8/Cargo.lock.suspect`，删除后用 `cargo generate-lockfile` 重新生成（536 个包），不再手改锁文件。
- 生产检查脚本 `check-prod-phase8.mjs`、`check-prod-phase8-regression.mjs` 的版本断言同步到 `v0.9.1 · 候选版`；回归脚本首轮因仍断言 `0.9.0` 出现 1 项 FAIL，修正后 26/26。

### 验证

- 0.9.1 生产版 `check-prod-phase8.mjs` **45/45**、`check-prod-phase8-regression.mjs` **26/26**；无 `window.__readflowDev`，控制台零 error。
- CSP 以响应头下发并真实拦截：注入 `https://example.com/x.js` 触发 `securitypolicyviolation: script-src-elem`，脚本被阻断。
- CSP 不破坏 EPUB 标注：`check-prod-epub-csp.mjs` **12/12**（iframe 划词工具条、高亮 SVG、角标计数、悬停浮层、重开仍在、确认删除归零、零 CSP 违规、零 console error）。
- NSIS 静默安装 exit 0（目录 `artifacts/phase8/install-0.9.1b`）；安装版启动版本 `v0.9.1 · 候选版`、5 本书、无 DEV hook、设置页版本与路线图正确、零 error；静默卸载 exit 0，目录、卸载注册表项与进程均清理。
- 打包过程遇 Tauri 内置下载器 TLS 失败 `failed to bundle project: io: received fatal alert: InternalError`；改用 `curl.exe -L --ssl-no-revoke` 手动下载引导程序到 `%LOCALAPPDATA%\tauri\MicrosoftEdgeWebview2Setup.exe` 后，`pnpm tauri build --bundles nsis` 成功。
- 发布产物：NSIS 安装包 `release/ReadFlow_0.9.1_x64-setup.exe`（7,787,168 B，SHA-256 `AA3F3A010DDFF3DE45171365936380EF779C4173A522008092159F5F2C3031DD`）；绿色版 `release/ReadFlow_0.9.1_x64-portable.zip`（7,076,639 B，SHA-256 `046A5D2BEC54FD6C34189AC094F7C2F802A2F310968BCA9AEC5BD89879F6C3FA`）；便携 exe 12,653,568 B（SHA-256 `83336CDDAF23FE3DC6E2D90C068CB7DC3F7A940E02254F28D0BA395BC5FE10D3`）。0.9.0 产物移入 `artifacts/phase8/`。
- 未验证：干净 Windows 10/11 实机或虚拟机、旧版 WebView2、代码签名与自动更新；真实 Provider 仍使用模拟 Provider 验收。

## [0.9.0] - 2026-12-14

0.9.0 是**发布候选**，不是 1.0.0 正式版。功能与打包已完成；干净 Windows 10/11 验证仍未执行。

### 新增

- 发布前测试样本：PDF 100 页、双栏、扫描版；TXT GB18030、4MB 大文件；EPUB 无封面、单章、1200 段长章节、极简元数据；Markdown 深目录、无标题、236KB 大文档。`testdata` 已达到 EPUB / PDF / TXT / Markdown 各 5 个样本。
- 扫描 PDF 提示：PDF 引擎新增 `hasText()`，打开后检查前 3 页文本层；无文本时在阅读区顶部显示“扫描版 PDF：当前文档没有文本层，只支持阅读，无法划词、标注或让 AI 引用原文”，不伪造 OCR 能力。
- 发布产物（2026-12-14 16:14 最终构建）：NSIS 安装包 `release/ReadFlow_0.9.0_x64-setup.exe`（5,897,615 bytes，SHA-256 `48788D685239C5DEA56AFE9C897D9EC3E1882355FAFD8D5D0AD643EC1E95054D`）；绿色版 `release/ReadFlow_0.9.0_x64-portable.zip`（7,077,527 bytes，SHA-256 `55799F288BA687E2C6EE0AA2E737A19850D21A0190324A175A42AC59C6314684`）；便携 exe SHA-256 `D219AA81F80CE97C97853AA95E9BEB826198108D7ECC7194A8904A5BBB663413`。
- 文档：`docs/USER_GUIDE.md`、`docs/KNOWN_ISSUES.md`、`docs/PHASE8_REPORT.md`；README 增加下载、打包与兼容性说明。
- 版本 0.9.0：`package.json`、`Cargo.toml`、`tauri.conf.json`、`Cargo.lock`、设置页与侧栏（`v0.9.0 · 候选版`）同步。

### 改进

- 损坏 EPUB/PDF 导入改为明确失败：`extractEpub` 对 `book.ready` 增加 6s 超时，`extractPdf` 对 `document` 打开增加 12s 超时、封面渲染 10s 超时；`importService` 对 EPUB/PDF 元数据/解析异常不再“带警告导入”，而是返回“文件损坏或无法读取”。修复了坏 EPUB 导入 Promise 永久挂起、页面卡住的问题。
- 便携版和安装版都需要 WebView2；README 与便携版使用说明已写明 Windows 10 缺失时需安装 Evergreen Runtime。
- `tauri.conf.json` 的 `bundle.targets` 从 `all` 改为 `nsis`，只产出计划要求的 NSIS 安装包。

### 修复

- 设置页“路线图”仍把 AI 阅读助手标为“阶段 4”、笔记/打包标为未完成；已在 0.9.0 最终构建改为阶段 1–6 已完成、0.9.0 候选与后续范围，避免发布包内自相矛盾。
- 最终构建重新执行生产检查 **45/45** 与生产核心回归 **26/26**；安装版启动后版本、无 DEV hook、5 本书与新路线图均已复核。

### 验证

- 四格式 20 个样本逐一打开 `scripts/check-samples-all.mjs` **26/26**：5 本基线 + 导入 15 个缺失样本（5 重复、0 失败），逐一确认 EPUB iframe、PDF canvas、TXT/Markdown 容器，清理后恢复 5 本；原文件未删除。
- 开发版扩展样本 `scripts/e2e-phase8.mjs` **33/33**：12 个新样本导入、100 页 PDF 首屏 875ms/100 页槽、双栏文本层、扫描提示、4MB TXT 首屏 1931ms、GB18030、4 个 EPUB 变体、3 个 Markdown 变体、坏文件拒绝、备份、资源释放、控制台零 error。
- 全量回归：阶段 3 `e2e-phase5.mjs` **90/90**、阶段 4 `e2e-phase6.mjs` **50/50**、阶段 5 `e2e-phase7.mjs` **79/79**。
- 0.9.0 生产版 `check-prod-phase8.mjs` **45/45**；核心回归 `check-prod-phase8-regression.mjs` **26/26**；安装版启动验证版本 `v0.9.0 · 候选版`、无 DEV hook、5 本书可读。
- NSIS 静默安装到测试目录 exit 0；安装版启动成功；静默卸载 exit 0，卸载后 exe 与卸载注册表项均已移除。便携版 exe 启动成功。
- `pnpm typecheck`、`pnpm build`、`pnpm tauri build --bundles nsis` 通过（首次 NSIS 解压遇到一次 `os error 5`，重试成功）。
- 未验证：干净 Windows 10/11、旧版 WebView2、代码签名与自动更新；真实 Provider 仍使用模拟 Provider 验收。

## [0.8.0] - 2026-12-14

### 新增

- 笔记数据层：`Note` / `NoteDraft` / `NoteSeed` 类型；`repositories/notes.ts` 提供 `listNotes` / `listNotesByBook` / `getNote` / `countNotes` / `createNote` / `updateNote` / `deleteNote`；复用现有 `notes` 表与 `idx_notes_book`，无迁移。
- 笔记页面：`NotesView` 从占位页替换为列表页，支持搜索标题/正文/书名/章节、按书筛选、未关联筛选、空态/加载/错误态、删除确认与“回到原文”；`NoteEditorModal` 支持标题、关联书籍、章节、Markdown 编辑/预览、字数、Ctrl+S、来源锁定与删除。
- Markdown 安全渲染：`services/markdownService.ts` 动态加载 markdown-it（`html:false`）生成预览；原始 HTML 作为文本显示；`noteExcerpt` 去标记后生成列表摘要。
- 阅读器入口：四格式划词工具条增加“笔记”，预填“摘录 · 章节”、引用与 locator；标注面板非书签项增加“存为笔记”，带 `annotationId`；AI 助手消息增加“存为笔记”，预填问题/回答/引用/章节。
- 跳回原文：笔记页跳 `/read/:bookId?note=<noteId>`；ReaderView 校验书籍归属后按 PDF 页码 / EPUB CFI / TXT·Markdown 字符偏移定位，toast“已回到笔记引用的位置”；失效、跨书与无 locator 分别提示。
- Dev hook：新增 `notes` / `note` / `createNote` / `updateNote` / `deleteNote` / `clearNotes`，仅供开发验收。
- 版本 0.8.0：`package.json`、`Cargo.toml`、`tauri.conf.json`、`Cargo.lock` 同步；侧栏 `v0.8.0 · 笔记`。

### 改进

- `AiContextSummary` 增加 `locator`；AI 来源笔记写入 `compactLocator`（只保留 `v/format/chapterTitle/percent/anchor/href/page/charOffset`），避免 `context_json` 因 PDF rects 膨胀，仍满足阶段 4 的 <420 字符断言。
- 划词工具条增加“笔记”后最大宽度从 520px 调到 590px，保持五色、批注、AI 四入口单行不挤压。
- 笔记列表按 `updated_at DESC`；编辑后立即刷新，删除后同步本地列表与数据库；未关联书籍的跳转按钮 disabled，不提供假入口。

### 修复

- 修正 `types/index.ts` 插入 Note 时误删 `SelectionRect` interface 导致的 TS1128。
- 修正 `AiPanel` 局部 `chapter` 与 computed 重名导致的 TS7022/2448，改名为 `chapterName`。
- 修正 `markdownService` 动态 import 类型导致的 TS2694，改用 `import type { MarkdownIt }`。
- 修正 NotesView 删除事件参数为 id、函数收 Note 的类型不匹配。

### 验证

- 开发版 `scripts/e2e-phase7.mjs` **79/79**：笔记页空态、书籍/章节/Markdown、预览 h2/列表/引用/代码块、原始 HTML 不执行、Ctrl+S、刷新持久化、编辑、搜索/筛选、未关联笔记、删除确认；TXT/PDF/EPUB 选区存笔记与跳回；标注面板与 AI 回答存笔记；compact locator 无 rects。
- 生产版 `scripts/check-prod-phase7.mjs` **45/45**：无 DEV hook、`v0.8.0 · 笔记`、完整笔记 CRUD、选区/标注/AI 存笔记、跳回、测试数据清理、Key 不落盘、零 error。
- 0.8.0 生产阶段 3 回归 `check-prod-phase7-regression.mjs` **26/26**；阶段 3 开发回归 `e2e-phase5.mjs` **90/90**；阶段 4 AI 回归 `e2e-phase6.mjs` **50/50**。
- `pnpm typecheck`、`pnpm build`、`pnpm tauri build --debug --no-bundle` 通过。
- 未验证：真实 Provider 的 AI 回答存笔记、多 EPUB CFI 跨章、超大量笔记分页/FTS5、笔记导出。


## [0.7.0] - 2026-12-14

### 新增

- AI 后端：`src-tauri/src/ai.rs` 新增 `secret_has` / `secret_set` / `secret_delete`、`ai_test`、`ai_stream`、`ai_cancel`；keyring 4.2 写入 Windows 凭据管理器（service `com.readflow`、account `provider:<id>`），前端不读取明文。
- Rust 代发流式：reqwest + rustls POST `${baseUrl}/chat/completions`，逐行解析 SSE `data:`；`ai://delta/<id>` / `ai://done/<id>` / `ai://error/<id>` 事件；`CancellationToken` 取消；错误码 `AI_AUTH` / `AI_ENDPOINT` / `AI_RATE_LIMIT` / `AI_BAD_REQUEST` / `AI_PROVIDER_ERROR` / `AI_TIMEOUT` / `AI_NETWORK` / `AI_BAD_RESPONSE` / `AI_KEYRING_ERROR`。
- 设置页 AI 区块：Base URL、模型、温度、上下文预算 800–8000、输出上限、Key 状态/保存/删除、真实连通性测试；Key 说明与安全边界。
- AI 前端服务：`aiService.ts` 配置持久化、`secret_*` 封装、`startAiChat` 事件监听与取消；`aiContext.ts` 上下文构建、token 估算、FNV-1a 哈希、serialize/parse。
- 四格式划词 AI 入口：TXT / Markdown / PDF / EPUB 工具条增加“提问 / 解释 / 翻译 / 总结”；`ReaderSelection` 增加 `paragraphText`，三引擎填充段落与前后文。
- AI 面板 `AiPanel.vue`：380px 右侧栏、用户/助手消息、流式光标、停止、错误重试、引用条、空态快捷操作、多轮输入、按书籍隔离历史、删除单条与清空本书。
- 会话仓储 `repositories/ai.ts`：`listConversations` / `listMessages` / `createConversation` / `appendMessage` / `touchConversation` / `deleteConversation` / `deleteBookConversations`。
- 验收：`scripts/mock-ai-provider.mjs` 本地 OpenAI 兼容 SSE/JSON 模拟服务（支持 `BAD_KEY`、`RATE_LIMIT`、`SLOW`、`TRUNCATE`、`DROP`、`BAD_SSE` 故障注入）；`scripts/e2e-phase6.mjs` 50 项。
- 版本 0.7.0：`package.json`、`Cargo.toml`、`tauri.conf.json` 同步；侧栏 `v0.7.0 · AI`。

### 改进

- 上下文预算：默认 2000 tokens、80% 有效预算；按前文→后文→段落→历史→选中文本裁剪，问题与指令不裁剪；`context_json` 只存摘要、状态、finishReason 与 usage，不存完整正文。
- 错误展示：把 Provider JSON 错误体解析为可读短句，不再直接显示原始 JSON。
- 流式体验：取消后保留已生成片段并写 `status=cancelled`；`finish_reason=length` 显示“达到长度上限”；失败后保留重试入口。
- 安全：E2E 扫描 `settings.json`、数据库、封面目录与模拟日志，确认测试 Key 不出现在任何文件；模拟日志只记录 `authorizationPresent` / `authorizationLooksLikeMock`，不记录 Key 原文。

## [0.6.0] - 2026-12-14

### 新增

- 标注数据层与类型：`AnnotationType`、`HighlightColor`、`Annotation`、`SelectionRect`、`ReaderSelection`；`Locator` 扩展 `href`、`charLength`、`rect`/`rects`；`annotations` 仓储支持 CRUD 与计数，`annotationService` 封装新增、改色、改批注、删除。
- 四格式标注：TXT/Markdown 按字符区间切分 inline 节点渲染 `mark.reader-hl`；PDF 按 PDF.js viewport 归一化矩形绘制 `.reader-pdf-hl` overlay；EPUB 用 CFI Range + `rendition.annotations` SVG 高亮；五色低饱和配色。
- 标注交互：划词工具条五色、书签按钮、整本书标注面板、引用/章节/日期、点击跳转、改色、编辑批注、删除确认；点击正文/PDF overlay/EPUB SVG 高亮可回开批注。
- 标注悬停：文本、PDF、EPUB 均新增 `onAnnotationHover`；悬停已有标注时显示类型、章节、引用与批注浮层，移出消失，不阻挡划词/点击。
- 阅读进度可靠性：保留 500ms 防抖，新增 5s 心跳强制冲刷、`pagehide` 与 `visibilitychange` 立即落盘、串行保存队列，避免连续滚动时丢失最后位置。
- 备份与恢复：Rust `backup.rs` 提供 `backup_stage_path`、`backup_finalize`、`backup_validate`、`backup_restore_prepare`、`backup_take_restore_result`、`backup_has_pending_restore`；导出为 `VACUUM INTO` 快照 + `settings.json` + `covers/` + `manifest.json`；恢复在下次启动、SQLite 打开前执行，先写 `safety/readflow-before-restore-*.db` 与设置安全副本，再替换数据库、封面与设置。
- 设置页“备份与恢复”：选择父目录导出、选择备份校验、重启提示、最近备份信息；版本区动态显示 `0.6.0`。
- 版本 0.6.0：侧栏版本标记改为 `v0.6.0 · 标注`；`package.json`、`Cargo.toml`、`tauri.conf.json`、`Cargo.lock` 同步。
- 验收：`scripts/e2e-phase5.mjs`（90 项）、`scripts/check-prod-phase5.mjs`（32 项）、`scripts/check-restore-phase5.mjs`（prepare 6 项 / verify 13 项）。

### 改进

- 高亮可见性：文本/PDF 背景提高到 0.72–0.74，并增加 3px 底部色带；暗色主题降到 0.34–0.36 背景、使用更亮色带；EPUB SVG 提高到 0.68（批注 0.50），暗色 0.44/0.36。
- 悬停反馈：`.reader-annotation-tip` 低饱和浮层，292px 宽、最多显示 2 行引用与 3 行批注；坐标按视口和标注上/下方翻转，EPUB 悬停补 iframe 偏移。

### 修复

- EPUB 批注保存后高亮消失：`setAnnotations` 改为差量更新，已有元素就地更新 class/fill，仅在删除或锚点变化时移除重加。
- EPUB 带批注高亮重开失败：epub.js `className` 不接受含空格的 token，改为先加 `reader-epub-hl` 单类，再由宿主设置 `reader-epub-hl is-note`；消除 `InvalidCharacterError`。
- PDF overlay 默认 `pointer-events:none` 不拦截划词；点击命中由引擎按矩形自行判断，不改变文本层选择。
- EPUB SVG 覆盖层默认不可点击：为 `<g>` 设置 `pointer-events:all` 与手型光标。

### 验证

- `pnpm typecheck`、`pnpm build`、`cargo fmt --check`、`cargo check`、`cargo clippy --all-targets -- -D warnings` 全部通过。
- 开发版 90/90：TXT 高亮/批注/书签/删除/重开；TXT/PDF/EPUB 悬停浮层与 3px 色带；Markdown 跨 `<strong>` 两段 mark；PDF 选区 overlay/点击/重开/删除；EPUB iframe 选区/SVG/点击/重开/删除；`pagehide` 落盘第 5 页；持续滚动 6.4s 后心跳落盘；备份校验与非法目录拒绝。
- 生产版 32/32：无 DEV hook、5 本书、`v0.6.0 · 标注`、四格式打开、PDF 标注入口与空面板、TXT 生产环境写入/悬停/删除高亮、设置页备份入口、控制台零 error。
- 恢复 13/13：备份 5 本书 + 1 条标注；临时把主题改暗后恢复，重启后主题回到备份的 light、恢复标记清除、结果 ok、安全副本存在、设置文件恢复、Markdown 高亮与角标回来、零 error。
- 未验证：真实进程强杀/断电、PDF 跨页选择、高亮重叠与跨块/表格/嵌套链接、超大备份与含引号路径、备份书籍原文件恢复。

## [0.5.0] - 2026-12-14

### 新增

- TXT 阅读器：UTF-8/GBK 自动探测与解码、空行与章节标题切块、连续滚动、章节目录、上一页/下一页、字号/行高、三主题、文本选择、字符偏移恢复。
- Markdown 阅读器：markdown-it （`html:false`、`linkify:true`）渲染标题、列表、表格、引用、代码块与链接；H1–H3 目录；与 TXT 共享文本滚动引擎。
- Rust 命令 `book_read_text(path)`：`chardetng` 整文件探测、`encoding_rs` 解码，返回 `{ text, encoding }`；32MB 上限，解码失败返回 `DECODE_ERROR`。
- 文本引擎 `src/engines/text.ts`：动态底部留白让末章可对齐顶部；接近底部时吸附到精确滚动底，末页“下一页”正确禁用。
- 进度 locator 扩展 `format:'txt'|'markdown'` + `charOffset` + `chapterTitle` + `percent`；重开按字符偏移恢复。
- 文本阅读样式：42em 正文宽度、宋体族、章节标题、Markdown 表格/代码/引用与选区；暗色/暖色壳复用阅读主题。
- 样书：`ReadFlow TXT 阅读样本.txt`（10 章）、`ReadFlow TXT GBK 样本.txt`（GBK 10 章）、`ReadFlow Markdown 阅读样本.md`（H1 + 8 H2 + H3）；生成器 `scripts/make-text-samples.py`。
- 验收：`scripts/e2e-phase4.mjs`（56 项）、`scripts/check-prod-phase4.mjs`（20 项，四格式）。

### 变更

- 版本 0.5.0，侧栏版本标记改为 `v0.5.0 · 四格式`。
- 详情抽屉对所有四格式显示“开始阅读”，移除 TXT/Markdown“后续阶段接入”提示。
- `ReaderView` 按格式分支：TXT/MD 读文本，PDF/EPUB 读字节；页码仅 PDF 显示。
- 阶段 3 的 PDF 验收脚本移除已过时的“TXT 格式不支持”断言，改为“TXT 已由文本阅读器打开”。

### 修复

- TXT 首屏无当前章节时回退到目录第一项，避免顶栏章节为空。
- 点击末章时因无法再向下滚动而停留在前一章：引入动态底部 spacer 与 96px 跳转阈值。
- 末章显示 100% 但“下一页”仍可用：跳转/滚动目标接近底部时吸附到 `scrollHeight - clientHeight`。
- Markdown 目录点击第七章后测试无法前进：验收改为直接点击第八章，并断言末页禁用。

### 验证

- `pnpm typecheck`、`pnpm build`、`cargo check`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` 通过。
- 开发版 TXT/Markdown E2E 56/56；PDF 回归 49/49；EPUB 回归 12/12。
- 生产资源内嵌版四格式检查 20/20：无 DEV hook、5 本书、`v0.5.0 · 四格式`、PDF 末页/画布/文本层/CMap、TXT/Markdown 打开与渲染、控制台零 error。
- 未验证：UTF-16LE/GB18030 样书、50MB 大文件、1000+ 页 DOM、Markdown 图片/嵌套列表/脚注/数学/内联 HTML、全文搜索、真实进程强杀恢复。

### 已知限制

- TXT/Markdown 当前整文件读入并在前端一次性构建 DOM，上限 32MB；未做分块虚拟化。
- Markdown 关闭内联 HTML，未定义远程图片加载与外链点击策略；图片与脚注/数学公式未验证。
- 四格式的全文搜索、高亮/书签、双页与滚动模式切换仍未实现（阶段 3+）。高亮/书签已在 0.6.0 实现。

## [0.4.0] - 2026-12-14

### 新增

- PDF 阅读器（`/read/:bookId` 按 `book.format` 分支），连续滚动、页码上一页/下一页、两级目录、60–250% 缩放、适合宽度、可选中文本层、按页码保存/恢复进度。
- PDF 引擎 `src/engines/pdf.ts`：PDF.js 动态加载、页面占位与 IntersectionObserver 懒渲染、devicePixelRatio 画布、`RenderTask.cancel()` + epoch 防迟到结果、文本层、页目录解析、缩放重建。
- PDF 显示面板：缩放 stepper、适合宽度；隐藏 EPUB 字号/行高控件；阅读壳三主题继续生效，PDF 纸面保持白色。
- 进度 locator 扩展为 `format:'pdf', page`；`reading_progress` 解析兼容 PDF；详情抽屉“开始阅读”扩展到 EPUB/PDF。
- PDF.js CMap 与标准字体资源（`public/pdfjs/`），由 `scripts/copy-pdf-assets.mjs` 在 dev/build 前同步；解决中文 PDF 缺字警告 `Ensure that the cMapUrl API parameter is provided`。
- 样书 `testdata/ReadFlow PDF 多页样本.pdf`：8 页、两级目录、嵌入中文字体；生成脚本 `scripts/make-pdf-sample.py`。
- 验收：`scripts/e2e-phase3.mjs`（50 项）、`scripts/check-prod-phase3.mjs`（12 项）、`scripts/check-epub-regression.mjs`（12 项）、`artifacts/phase3/` 截图。

### 变更

- 版本 0.4.0，侧栏版本标记改为 `v0.4.0 · PDF`。
- 详情页说明改为 EPUB/PDF 阅读器已接入，TXT/MD 仍提示后续阶段。

### 修复

- 首版 PDF 样书中文不显示：PDF.js 对未嵌入 CJK 字体需要 CMap；补齐 `cMapUrl`、`cMapPacked`、`standardFontDataUrl`，并将样书改为嵌入字体。
- PDF 文本层因全局 `user-select: none` 无法选择：为文本层 span 显式恢复 `user-select: text`。
- 缩放后旧渲染任务可能回填：取消任务并提升 epoch，过期结果直接丢弃。

### 验证

- `pnpm typecheck`、`pnpm build`、`cargo check`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` 通过。
- 开发版 PDF E2E 50/50；生产资源内嵌版 12/12；EPUB 回归 12/12；控制台零 error。
- 未验证：PDF 大文件/扫描件/密码保护、文本高亮/书签/全文搜索、强杀恢复。

### 已知限制

- 阅读器仍只接入 EPUB/PDF；TXT/Markdown 在详情页提示后续阶段接入。
- PDF 连续滚动不做双页/跨页缩放；大文件按需渲染，但未生成页面缩略图或全文索引。
- identifier `com.readflow.app` 的 Tauri 警告仍在；ESLint 仍未配置。

## [0.3.0] - 2026-12-14

### 新增

- 阶段 2：EPUB 阅读器（`/read/:bookId`），沉浸式布局隐藏侧栏与顶栏，三主题跟随应用主题。
- 目录抽屉：多级目录、当前章节高亮、点击跳转；显示面板：字号 14–28、行高 1.6/1.8/2.0、明亮/暗色/暖色。
- 阅读导航：上一页/下一页、方向键/PageUp/PageDown、Esc 关闭面板；页脚章节、百分比、页码；顶部进度条。
- 阅读进度：`reading_progress` UPSERT（CFI、章节、百分比、页码），500ms 防抖保存，返回书架/组件卸载时 flush，`beforeunload` 已挂但强杀恢复未验证；重开按 CFI 恢复。
- `markBookOpened`：打开即把未读改为在读、更新 `lastOpenedAt`，最近阅读使用真实打开数据。
- 阅读设置持久化：`readerFontSize`、`readerLineHeight`；应用主题仍由设置页统一管理。
- 验收：`scripts/e2e-phase2.mjs`（46 项）、`scripts/check-prod-phase2.mjs`（9 项）、`artifacts/phase2/` 截图。

### 变更

- EPUB 渲染由 `about:srcdoc` 改为 blobUrl + 沙箱 iframe；每章注入 `script-src 'none'` CSP，既消除 WebView2 sandbox 报错，也禁止书籍脚本执行。
- `metadata.ts` 改为静态导入 epub.js，消除 Vite 动态/静态混合导入警告。
- 版本 0.3.0，侧栏版本标记改为 `v0.3.0 · 阶段 2`。

### 修复

- 重开恢复到书末章节时百分比显示 0%：优先按 `atEnd/atStart` 与章节位置回退，书末为 100%。
- 阅读面板补齐遮罩淡入与面板进入/离开动画。
- 清理未使用的 `waitForChapter`、`currentStyle`。

### 验证

- `pnpm typecheck`、`pnpm build` 通过；`cargo check`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` 通过。
- 开发版 E2E 46/46；生产资源内嵌版 `readflow.exe` 阅读流程 9/9；阅读过程控制台零 error。
- 未验证：真实进程强杀恢复、复杂竖排/固定版式 EPUB、大规模 EPUB（100+ 章）性能、PDF/TXT/MD 阅读器。

### 已知限制

- 阶段 2 只接入 EPUB；PDF/TXT/Markdown 在详情页提示后续阶段接入。
- 尚未实现文本选择/高亮、书签、全文搜索、滚动/双页模式、5s 强制保存与强杀恢复。
- identifier `com.readflow.app` 的 Tauri 警告仍在；ESLint 仍未配置。

## [0.2.0] - 2026-12-14

### 新增

- 阶段 1：正式 Tauri 2 工程（`src/` + `src-tauri/`），Pinia、Vue Router、Tailwind 4、Lucide、三套主题（明亮/暗色/暖色）。
- SQLite 迁移 v1：categories / books / reading_progress / reading_sessions / annotations / notes / ai_conversations / ai_messages + 索引。
- Rust 命令：`book_inspect`（扩展名 + 魔数、流式 SHA-256、TXT/MD 编码探测）、`book_read_file`（原始字节）、`cover_save/read/delete`（封面限定在应用数据目录）。
- 导入：EPUB / PDF / TXT / Markdown；选择文件 + 拖拽；哈希去重；EPUB 元数据与封面、PDF 首页封面、MD 首个 H1、TXT 文件名；失败回退与 warning。
- 书架：网格/列表、搜索与状态筛选、分类、收藏、最近阅读、书籍详情抽屉、卡片菜单、缺失文件标记与重定位、删除记录（保留原文件与笔记）。
- 通用交互：Toast、Promise 化二次确认、空/加载/错误状态、拖拽遮罩、窗口尺寸持久化。
- 验证脚本：`e2e-phase1.mjs`（36 项）、`ui-actions.mjs`（11 项）、`check-persistence.mjs`（6 项）、`check-prod.mjs`、`capture-states.mjs`。

### 变更

- 导入原子性：先生成 ID 并保存封面，再以单行插入 books；插入失败清理封面，避免“有记录无封面”。
- 删除按显式顺序执行（`tauri-plugin-sql` 无事务 API），`notes.book_id` 置空并保留 `book_title` 快照。
- EPUB 封面读取等待 `book.opened` 后再延迟销毁，避免 epub.js 异步 CSS 替换报错。

### 修复

- TypeScript 7 下 `baseUrl` 废弃：改用无 baseUrl 的 `paths`；补 `@types/node` 与 `node` types。
- `UnlistenFn` 改从 `@tauri-apps/api/event` 导入；补 favicon 消除启动 404。
- 卡片菜单打开后 `scroll` 捕获监听立即关闭：增加 250ms 宽限期。
- 视觉：封面占位改 BookOpen 图标、暗色主按钮文字、主题预览高度、分类顶栏真实名称、详情路径与操作按钮布局。

### 验证

- E2E 36/36、UI 11/11、跨进程持久化 6/6；`pnpm build`、`cargo check`、`cargo clippy -D warnings` 通过；生产资源内嵌版启动无 console error。
- 未自动化：原生文件选择对话框、真实 OS 拖拽。

### 已知限制

- TEXT/Markdown 阅读引擎、阅读进度写入、标注与 AI 尚未实现（阶段 2+）。
- identifier `com.readflow.app` 触发 Tauri 警告（macOS 受影响，Windows 无影响）；打包前处理。
- ESLint 未配置，当前验证链为 vue-tsc + clippy + 真实运行检查。

## [0.1.0] - 2026-12-14

### 新增

- 阶段 0：技术验证工程 `spikes/tauri-smoke`（Tauri 2 + Vue 3 + TS），自动执行 7 项核心验证并输出 `report.json`。
- 文档基线：PRD、ARCHITECTURE、TECH_STACK、UI_GUIDELINES、DATABASE_DESIGN、API_DESIGN、DEVELOPMENT_PLAN、TEST_PLAN、TECH_VERIFICATION。
- 样书生成脚本与本地 OpenAI SSE 模拟服务，用于无真实 API 的流式验证。

### 验证

- 开发模式与生产构建产物均 7/7 通过：窗口、SQLite 迁移读写、凭据存储、设置持久化、EPUB 目录/CFI、PDF 渲染/文本层/选择、SSE 流式与取消。
- 修复：`sql:default` 缺少 execute 权限；PDF.js 6 使用 `loadingTask.destroy()`；移除已废弃的 `isEvalSupported`。

### 已知限制

- 未验证 EPUB 高亮/iframe 选区、PDF 搜索与大文件、TXT/MD 引擎、Rust SSE、真实 Provider、打包与 Win10 兼容（见 TECH_VERIFICATION 第 6 节）。
