# ReadFlow

本地优先的 Windows AI 电子书阅读器。书籍只登记原文件路径，不上传、不复制；数据存本机 SQLite；阅读与笔记离线可用，AI 能力按需接入 OpenAI 兼容接口。

当前状态：**阶段 1–5 已完成；阶段 6（测试、兼容、打包、发布准备）已交付 0.9.3 发布候选。四种格式均可阅读、标注、做笔记并接入 OpenAI 兼容 AI；AI 阅读助手已接入真实 DeepSeek（服务商与模型下拉、Key 掩码可查、一键保存并测试、思考模式可关闭），四类划词动作与多轮、停止、存笔记均用真实服务跑通；20 个样本逐一打开 26/26，扩展 E2E 33/33。NSIS 安装包已内置 WebView2 引导程序，并落地真实 CSP；安装包与绿色免安装版已构建，当前 Windows 11 实机完成启动、安装与卸载验证，CSP 下 EPUB 标注回归 12/12。干净 Windows 10/11 验证尚未执行，因此版本保持 0.9.3 候选版，正式 1.0.0 需先完成该验证。**

## 下载与安装

- NSIS 安装包：[`release/ReadFlow_0.9.3_x64-setup.exe`](release/ReadFlow_0.9.3_x64-setup.exe)（7,790,469 B，内置 WebView2 Evergreen 引导程序）
- 绿色免安装版：[`release/ReadFlow_0.9.3_x64-portable.zip`](release/ReadFlow_0.9.3_x64-portable.zip)（7,082,055 B，解压后运行 `ReadFlow.exe`）
- 校验值：[`release/SHA256SUMS.txt`](release/SHA256SUMS.txt)
- 安装版已内置 WebView2 引导：干净 Windows 10 缺失 Runtime 时会在安装阶段自动补齐。绿色版不含引导，仍依赖系统已有 WebView2 Runtime（Windows 11 通常自带，Windows 10 缺失时需安装微软官方 Evergreen Runtime）。
- 安装包未做代码签名，首次运行时 Windows SmartScreen 可能提示“未知发布者”，需用户确认。

## 已实现（阶段 1–6）

- **四格式导入与阅读**：EPUB / PDF / TXT / Markdown，支持文件选择与拖拽导入；四种格式均有独立阅读页。
- **不搬文件**：只登记原路径；SHA-256 去重；文件被移动后可标记缺失并重新定位，哈希不一致时二次确认。
- **书架**：网格/列表切换、搜索、状态筛选（未读/在读/已读/收藏）、分类、最近阅读、书籍详情抽屉。
- **EPUB 阅读器**：从详情抽屉进入沉浸式阅读页；多级目录跳转、上一页/下一页、字号 14–28、行高 1.6/1.8/2.0、明亮/暗色/暖色三主题、方向键与 PageUp/PageDown 翻页、Esc 关闭面板。
- **PDF 阅读器**：连续滚动、页码导航、两级目录、缩放 60–250%、适合宽度、可选中文本层、按页码恢复位置；PDF 纸面保持白色，阅读壳跟随三主题。
- **TXT / Markdown 阅读器**：连续滚动、章节目录、上一页/下一页、字号 14–28、行高 1.6/1.8/2.0、三主题、文本选择；TXT 自动识别 UTF-8/GBK，Markdown 渲染标题、表格、代码、引用、列表与链接；按字符偏移恢复位置。
- **高亮、书签、批注**：四格式划词后选择 5 种低饱和颜色；文本用字符区间、PDF 用归一化矩形、EPUB 用 CFI Range 渲染；点击高亮可回开批注；鼠标悬停显示类型、原文与批注浮层；高亮带 3px 底部色带，文本/PDF 背景提高到 0.72，暗色单独降透明度以保持正文对比；整本书标注面板支持跳转、改色、编辑批注与删除；书签可切换并在面板中回到原位置。
- **阅读进度**：EPUB 打开时恢复 CFI；PDF 按页码恢复；TXT/Markdown 按字符偏移恢复；滚动/翻页后 500ms 防抖写入 SQLite，5s 心跳强制落盘，`pagehide`/页面隐藏/返回书架/组件卸载时立即冲刷；最近阅读按真实打开时间排序。
- **AI 阅读助手**：四格式划词工具条提供“提问 / 解释 / 翻译 / 总结”；右侧 380px 面板支持流式回答、停止、错误重试、引用条、多轮追问、按书籍隔离的历史会话与清空。上下文包含书名、作者、章节、选中文本、所在段落、前后文与最近历史，默认 2000 tokens、80% 有效预算，按前文→后文→段落→历史→选中文本裁剪。
- **安全凭据**：设置页配置 OpenAI 兼容 Base URL、模型、温度、上下文预算、输出上限与连通性测试；API Key 由 Rust 写入 Windows 凭据管理器，前端只有 `secret_has/set/delete`，不读取明文；Key 不进入 `settings.json`、数据库或日志。远程 Base URL 强制 HTTPS；仅本机、回环与私网地址允许 HTTP，方便连接 Ollama 或局域网服务。
- **阅读笔记**：笔记页支持新建、编辑、删除、搜索标题/正文/书名/章节、按书筛选与空态；编辑器支持关联书籍/章节、Markdown 编辑/预览、Ctrl+S 与来源锁定。阅读器四格式选区、标注面板和 AI 回答均可“存为笔记”；笔记页可跳回 TXT 字符偏移、PDF 页码或 EPUB CFI，并在阅读器 toast 确认。删除书籍后笔记保留，跳回入口明确禁用。
- **备份与恢复**：设置页可导出 `VACUUM INTO` 数据库快照 + `settings.json` + `covers/` + `manifest.json`；恢复前校验清单与 SQLite 头，重启时先写 `safety/readflow-before-restore-*.db`，再替换数据库、封面与设置；失败保留原库并写恢复结果。
- **封面**：EPUB 封面、PDF 首页渲染；封面落盘到应用数据目录，不放数据库。
- **安全删除**：删除只移除记录与封面，**不删除原始电子书**；笔记保留为独立资产。
- **主题与布局**：明亮 / 暗色 / 暖色；1280×720 至 1920×1080 无横向溢出；阅读器 iframe 注入 `script-src 'none'` CSP，不执行书籍内脚本。
- **持久化**：书籍、分类、收藏、阅读状态、阅读位置、阅读设置、主题、窗口尺寸、标注跨进程保留。

暂未实现：滚动/双页模式切换、全文搜索（含笔记 FTS5）、阅读历史与统计、笔记导出/双链、自动更新与代码签名；扫描 PDF 只提示无文本层，不做 OCR；真实 OpenAI 兼容 Provider 需用户凭据复验。

## 技术栈

Tauri 2.13 / Rust 1.99 / Vue 3.5 / TypeScript 6 / Vite 8 / Pinia / Vue Router / Tailwind 4 / SQLite（tauri-plugin-sql）/ epub.js / PDF.js 6 / markdown-it 15 / keyring 4 / reqwest 0.12。

详细版本与取舍见 [`docs/TECH_STACK.md`](docs/TECH_STACK.md)。

## 开发

前置：Windows 10/11、Node 22+、pnpm 10+、Rust MSVC 工具链、VS Build Tools、WebView2。

```powershell
pnpm install
pnpm tauri dev
```

常用检查：

```powershell
pnpm check                                   # 一键：ESLint + vue-tsc + cargo fmt --check + cargo clippy -D warnings
pnpm lint                                    # ESLint（Vue + TypeScript）
pnpm build                                   # vue-tsc --noEmit + vite build
pnpm typecheck
Set-Location src-tauri
cargo check
cargo clippy --all-targets -- -D warnings
```

运行日志写入 `%LOCALAPPDATA%\com.readflow.app\logs\readflow.log`（JSON Lines，2 MB 滚动保留 3 份）。前端未捕获异常、Vue 错误和阅读器打开失败会落盘；Key、token 等敏感字段在写入前脱敏。

生产资源内嵌构建（不打安装包）：

```powershell
pnpm tauri build --debug --no-bundle
```

发布候选构建（NSIS 安装包；`src-tauri/tauri.conf.json` 的 `bundle.targets` 已设为 `nsis`）：

```powershell
pnpm tauri build --bundles nsis
# 安装包：src-tauri/target/release/bundle/nsis/ReadFlow_0.9.3_x64-setup.exe
# 便携 exe：src-tauri/target/release/readflow.exe
```

安装包会内置 WebView2 Evergreen 引导程序（`bundle.windows.webviewInstallMode = embedBootstrapper`）。若打包时报 `failed to bundle project: io: received fatal alert: InternalError`，说明 Tauri 内置下载器 TLS 握手失败（本机已复现），可手动下载引导程序：

```powershell
curl.exe -L --ssl-no-revoke -o "$env:LOCALAPPDATA\tauri\MicrosoftEdgeWebview2Setup.exe" "https://go.microsoft.com/fwlink/p/?LinkId=2124703"
```

首次打包时 Tauri 会从 GitHub 下载 NSIS 3.13。若下载/解压阶段出现 `os error 5`，通常是杀毒软件短暂锁定缓存目录，重试即可。

## 数据位置

默认在 `%APPDATA%\com.readflow.app\`：

- `readflow.db`：SQLite（WAL）
- `covers\`：封面文件
- `settings.json`：主题、阅读设置与 AI Provider 配置（不含 Key；Key 在 Windows 凭据管理器）
- `safety\`：恢复前自动生成的数据库/设置安全副本
- 备份由用户在设置页选择目录导出，备份目录内包含 `readflow.db`、`settings.json`、`covers/` 与 `manifest.json`

书籍原文件保持在用户原位置，ReadFlow 不复制、不改写。

## 验收脚本

脚本通过 WebView2 CDP 连接开发版窗口，仅在开发模式可用。

推荐用隔离入口运行，它会用独立的 Tauri identifier 启动 `tauri dev`，把数据库、封面和设置放到 `%APPDATA%\<本次 identifier>`，结束后清理，并在前后校验真实 `readflow.db` 未被改动：

```powershell
pnpm test:e2e e2e-phase1.mjs
pnpm test:e2e e2e-phase5.mjs
```

隔离入口只接受开发版脚本（`e2e-phaseN.mjs`、`check-epub-regression.mjs`、`check-samples-all.mjs`、`ui-actions.mjs`）；生产版 `check-prod-*` 仍需单独启动 exe。`e2e-phase6.mjs` 会写真实 Windows 凭据管理器，因此不纳入隔离入口，需单独确认后运行。E2E 仍会临时改写 `testdata` 样本，运行前保持该目录干净。

手动方式（连接已启动的应用；不要对真实库执行）：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9222'
pnpm tauri dev
```

另开终端执行：

```powershell
node scripts/e2e-phase1.mjs        # 36 项：导入、去重、缺失/重定位、分类、删除、主题、分辨率
node scripts/e2e-phase2.mjs        # 46 项：EPUB 打开、目录、翻页、字号/行高/主题、重开恢复、最近阅读
node scripts/e2e-phase3.mjs        # 49 项：PDF 打开、连续滚动、页码、目录、缩放、文本层、进度恢复
node scripts/e2e-phase4.mjs        # 56 项：TXT/Markdown 打开、目录、翻页、字号/行高、选择、进度恢复、GBK
node scripts/e2e-phase5.mjs        # 90 项：四格式高亮/批注/书签、悬停浮层、重开、PDF/EPUB 点击、pagehide/5s 心跳、备份
node scripts/mock-ai-provider.mjs  # 本地 OpenAI 兼容模拟 Provider（默认 127.0.0.1:8788）
node scripts/e2e-phase6.mjs        # 50 项：AI 配置/密钥、四格式划词、流式/停止/错误/历史、预算与离线阅读
node scripts/e2e-phase7.mjs        # 79 项：笔记 CRUD/Markdown、搜索筛选、四格式存笔记与跳回、AI/标注来源
node scripts/e2e-phase8.mjs        # 33 项：12 个扩展样本、100 页/双栏/扫描 PDF、GB18030/4MB TXT、EPUB/MD 变体、性能、异常导入、备份、资源释放
node scripts/check-samples-all.mjs # 26 项：四格式 20 个样本逐一打开、导入摘要、清理后恢复 5 本基线；需开发版 1420
node scripts/check-prod-phase8.mjs # 0.9.1 时代 45 项全流程（会重置 AI 配置，默认拒绝在真实服务商配置下运行）
node scripts/check-prod-phase8-regression.mjs # 0.9.3 生产版阶段 3 回归 26 项
node scripts/check-prod-epub-csp.mjs # 0.9.3 生产版 CSP 下 EPUB 标注 12 项：iframe 划词、高亮、悬停、重开、删除、零违规
node scripts/check-prod-ai-settings.mjs # 0.9.3 生产版 AI 设置区 15 项：服务商/模型/思考模式下拉、Key 掩码、真实连接测试
node scripts/check-prod-phase7.mjs # 0.8.0 生产版笔记 45 项（历史证据）
node scripts/check-prod-phase7-regression.mjs # 0.8.0 生产版阶段 3 回归 26 项（历史证据）
node scripts/check-prod-phase6.mjs # 生产版 35 项：无 DEV hook、四格式 AI、Key 不落盘
node scripts/check-prod-phase6-regression.mjs # 0.7.0 生产版阶段 3 回归 26 项
node scripts/check-restore-phase5.mjs prepare  # 生产版准备恢复（需先启动 exe）
node scripts/check-restore-phase5.mjs verify   # 重启后验证恢复、设置与标注
node scripts/check-epub-regression.mjs # 12 项：PDF/文本接入后的 EPUB 回归
node scripts/ui-actions.mjs        # 11 项：菜单动作、分类重命名/删除
node scripts/check-persistence.mjs # 6 项：需重启应用后执行
node scripts/check-prod.mjs        # 阶段 1 生产 exe 书架检查
node scripts/check-prod-phase2.mjs # 阶段 2 生产 exe 阅读流程检查
node scripts/check-prod-phase3.mjs # 历史 PDF 生产检查
node scripts/check-prod-phase4.mjs # 历史四格式阅读检查
node scripts/check-prod-phase5.mjs # 0.6.0 生产 exe：标注入口/面板、悬停浮层、四格式与设置备份区
```

注意：E2E 会写入测试书籍、移动 `testdata` 样本并删除记录，请在测试数据库上运行；不要对含真实书籍的库直接执行。`e2e-phase5.mjs` 还会清空测试库中的标注、滚动 PDF 并创建真实备份到 `artifacts/phase5/backup-runs/`；`e2e-phase6.mjs` 会自动启动 8798 端口的模拟 Provider、清空测试书籍的 AI 会话，并在结束时关闭模拟服务，不会清空标注。`e2e-phase7.mjs` / `check-prod-phase8.mjs` 会清空 notes、TXT 测试标注与所选书籍 AI 会话，结束时恢复 AI 默认配置并删除测试 Key。`e2e-phase8.mjs` 会临时导入 12 个发布前样本并在结束时删除；`check-samples-all.mjs` 会导入 15 个缺失样本、逐一打开 20 个样本，结束时只删除新增书籍记录；`check-prod-phase8.mjs` 只适用于测试库。样本说明见 [`testdata/README.md`](testdata/README.md)。`scripts/e2e-phase2.mjs` 是阶段 2 的历史脚本，其“最近阅读 1 本/非 EPUB 错误”断言已不适配当前 5 本书数据；PDF 接入后的 EPUB 回归请用 `check-epub-regression.mjs`。

## 目录

```
src/
  components/     # 书架与通用组件
  views/          # 书架 / 阅读器 / 最近 / 分类 / 笔记 / 设置
  engines/        # ReaderEngine 接口、EPUB / PDF / 文本引擎
  stores/         # Pinia：library、ui
  services/       # 导入、书架操作、元数据、阅读进度、设置、文本读取、标注、备份
  database/       # DB 初始化与 books / reading / annotations 仓储
  composables/    # 封面、书籍动作、导入选择
  router/         # 路由
  styles/         # 设计 token 与全局样式
src-tauri/
  src/            # lib.rs / books.rs / db.rs / backup.rs / error.rs
  capabilities/   # 最小权限
docs/             # PRD、架构、数据库、接口、测试计划等
spikes/           # 阶段 0 技术验证工程（保留证据，不参与正式构建）
scripts/          # 样书生成、验收脚本
testdata/         # 自建测试样本
artifacts/        # 阶段验收截图
```

## 文档

- [产品需求](docs/PRD.md)
- [系统架构](docs/ARCHITECTURE.md)
- [数据库设计](docs/DATABASE_DESIGN.md)
- [接口设计](docs/API_DESIGN.md)
- [UI 规范](docs/UI_GUIDELINES.md)
- [开发计划](docs/DEVELOPMENT_PLAN.md)
- [测试计划与阶段执行记录](docs/TEST_PLAN.md)
- [阶段 1 交付报告](docs/PHASE1_REPORT.md)
- [阶段 2 交付报告](docs/PHASE2_REPORT.md)
- [PDF 子阶段交付报告](docs/PHASE3_REPORT.md)
- [TXT / Markdown 子阶段交付报告](docs/PHASE4_REPORT.md)
- [阶段 3 进度与标注交付报告](docs/PHASE5_REPORT.md)
- [阶段 4 AI 阅读助手交付报告](docs/PHASE6_REPORT.md)
- [阶段 5 基础笔记交付报告](docs/PHASE7_REPORT.md)
- [阶段 6 测试与发布报告](docs/PHASE8_REPORT.md)
- [使用说明](docs/USER_GUIDE.md)
- [已知问题](docs/KNOWN_ISSUES.md)
- [技术验证](docs/TECH_VERIFICATION.md)
- [变更记录](CHANGELOG.md)

## 已知限制

- 四种格式均已接入阅读器；TXT 以空行/章节标题切块，无章节时回退“正文”；Markdown 使用 markdown-it，禁用内联 HTML。
- EPUB 以 blobUrl + 沙箱 iframe 渲染，并用 `script-src 'none'` 阻止书籍内脚本；目录/分页/CFI 依赖 epub.js，复杂竖排与固定版式尚未验证。发布前样本已覆盖无封面、单章、1200 段长章节与极简元数据变体。
- PDF 以 PDF.js 连续滚动渲染，CMap/标准字体资源由 `scripts/copy-pdf-assets.mjs` 同步到 `public/pdfjs/`；已用 100 页、双栏与扫描版样本验证首屏、文本层和页槽。PDF 打开与封面提取通过 Rust `book_read_range` 按需读取字节区间（单次上限 64MB），不再整文件复制进内存；单文件上限 512MB，密码保护与接近上限的超大 PDF 仍待专项压测。扫描版无文本层时只显示提示，不做 OCR。
- EPUB 仍整文件读取，上限 256MB；TXT/Markdown 暂按 32MB 上限整文件读取。已验证 4MB TXT、236KB Markdown 与千段级 DOM，但 32MB 边界、复杂脚注/数学/远程图片未验证。
- 高亮重叠、跨块/跨页选区、嵌套链接与表格内的标注尚未系统验证；PDF 跨页选择当前只取第一页，EPUB 仅验证单章内 CFI Range。
- 笔记搜索为前端包含匹配，未接 FTS5；超大量笔记、导出、双链与 AI 消息“已保存”徽标尚未实现。
- 标注定位依赖原文件内容与 CFI/字符偏移；换书或大改文件后可能失效，目前无全文搜索回退。
- 阅读位置 500ms 防抖 + 5s 心跳 + `pagehide` 冲刷；真实进程强杀、断电恢复尚未验证。
- 备份包含数据库、封面与设置，不包含书籍原文件；`VACUUM INTO` 在超大数据量、路径含引号等场景尚未测试。
- identifier 为 `com.readflow.app`，Tauri 对以 `.app` 结尾的标识给出警告；Windows 无影响，macOS 打包前需调整（会改变数据目录）。
- 原生文件选择对话框与真实 OS 拖拽尚未自动化验证；导入管线通过 DEV-only `window.__readflowDev` 验证。
- `pnpm tauri dev` 与 `pnpm tauri build --debug` 共用 `src-tauri/target/debug/readflow.exe`；运行 dev 会覆盖生产资源版，需生产验收时先停止 dev 再构建。
- 质量门槛为 ESLint、vue-tsc、构建、真实运行与 E2E。
- 主文档已下发 CSP（`default-src 'self'`，保留 `script-src 'unsafe-inline'` 以兼容 EPUB blob iframe 内的 epub.js 注入）；EPUB iframe 自身仍用 `script-src 'none'` 阻止书籍内脚本。CSP 下 EPUB 划词/高亮/悬停/删除已在生产版验证 12/12，但尚无独立的 XSS 渗透测试。
- **兼容性缺口**：0.9.3 安装包与便携版只在当前 Windows 11（build 26300）验证；未在干净 Windows 10、干净 Windows 11 或旧版 WebView2 上执行。安装包已内置 WebView2 引导程序，可降低“干净 Win10 装完打不开”的风险，但该路径本身未在干净环境实测。安装包未签名，SmartScreen 可能提示未知发布者；未接入自动更新。正式 1.0.0 前必须补齐干净环境验证。
