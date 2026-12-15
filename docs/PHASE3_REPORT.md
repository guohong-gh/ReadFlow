# PDF 阅读器子阶段交付报告（阶段 3 报告）

日期：2026-12-14
版本：ReadFlow 0.4.0
状态：**PDF 阅读器核心闭环已完成，待用户验收；TXT/Markdown 未开始，PDF 全文搜索/高亮/双页未做**

> 后续更新（0.5.0，2026-12-14）：TXT / Markdown 阅读器已交付，见 `docs/PHASE4_REPORT.md`；本报告保持 PDF 子阶段当时的范围记录。

> 说明：本报告中的“阶段 3”是本次 PDF 子阶段的交付编号，不等于《开发计划》第 3 阶段“进度与标注”；后者已于 2026-12-14 以 0.6.0 交付，见 [`PHASE5_REPORT.md`](PHASE5_REPORT.md)。

## 1. 阶段目标与边界

本阶段只推进 PDF，目标是让 PDF 从书架进入后具备一条完整、可恢复的阅读闭环：

- 从详情抽屉打开 PDF，真实渲染页面；
- 连续滚动，页码与进度随滚动位置更新；
- 上一页/下一页与首末页按钮禁用；
- 读取 PDF Outline 生成两级目录并跳转；
- 缩放（60–250%）与适合宽度；
- 文本层可选择；
- 按页码保存进度，重开回到原页；
- 返回书架、最近阅读使用真实打开数据。

明确不做：TXT/Markdown 阅读器、PDF 全文搜索、高亮/书签、双页、OCR、扫描版提示、页内坐标、AI 面板、页面缩略图。不调整数据库迁移版本，不引入 ESLint。

## 2. 完成结论

| 模块 | 完成度 | 说明 |
|---|---|---|
| PDF 打开与渲染 | 完成 | PDF.js 6 动态加载；8 页样书真实渲染；A4 比例、白纸面 |
| 连续滚动 | 完成 | 页面占位 + IntersectionObserver 懒渲染；滚动页码同步 |
| 页码导航 | 完成 | 上一页/下一页、第 N / M 页；首/末页按钮禁用 |
| 目录 | 完成 | Outline 解析为 8 项两级目录；当前章节高亮、点击跳页 |
| 缩放 | 完成 | 60–250% stepper、适合宽度；缩放重建并保持当前页 |
| 文本层 | 完成 | TextLayer 覆盖 canvas；可选中文本 |
| 进度 | 完成 | `{format:'pdf', page, chapterTitle, percent}`；500ms 防抖；重开恢复末页 100% |
| 主题 | 完成（限定） | 阅读壳跟随明亮/暗色/暖色；PDF 纸面固定白色 |
| 性能/取消 | 完成（有限） | 只渲染可视附近页面；缩放/销毁取消 RenderTask 并用 epoch 丢弃迟到结果 |
| 开发版 E2E | 完成 | 50/50 通过 |
| 生产资源版 | 完成 | 12/12 通过；CMap 资源 200；零 error |
| EPUB 回归 | 完成 | 12/12 通过 |
| TXT/Markdown | 未开始 | 详情页提示后续阶段接入 |
| PDF 全文搜索/高亮/双页/扫描版提示 | 未开始 | 留到后续阶段 |
| 大文件/密码保护 PDF | 未验证 | 当前样书 8 页，未做大文件压测 |

## 3. 已实现内容

### 3.1 PDF 引擎

`src/engines/pdf.ts`：

- 动态导入 `pdfjs-dist` 与 `pdf.worker.min.mjs?url`，避免与元数据解析产生二次 worker 初始化。
- `openPdf()` 返回 `{ engine, render }` 两段式；`render()` 滚动到恢复页并渲染。
- 每个页面创建 `.pdf-page` 占位、canvas 与 text layer；`IntersectionObserver` 以 `rootMargin: 900px` 懒渲染可视附近页面。
- canvas 按 `devicePixelRatio`（上限 2）绘制，CSS 尺寸按 60–250% 缩放；文本层用 `TextLayer({ textContentSource: page.streamTextContent(), container, viewport })`。
- 缩放或销毁时调用 `RenderTask.cancel()` 并提升 epoch；迟到结果在提交画布前检查 epoch，避免旧缩放覆盖新页面。
- 页码由滚动位置计算；`display('page:N')` 用于目录和按钮；百分比按 `(page-1)/(total-1)`，末页 100%。
- Outline 递归解析：`dest` 字符串先 `getDestination`，再 `getPageIndex` 转 1 基页码；无页码目录项跳过。
- PDF 进度恢复：读取 `locator.page` 并夹到实际页数。
- PDF.js 资源：`cMapUrl`、`cMapPacked`、`standardFontDataUrl` 指向 `public/pdfjs/`。

### 3.2 阅读页面

`src/views/ReaderView.vue`：

- 按 `book.format` 分支：EPUB 走 `openEpub`，PDF 走 `openPdf`。
- PDF 保存 locator 为 `{v:1, format:'pdf', page, chapterTitle, percent}`；EPUB 继续保存 CFI。
- PDF 显示面板只显示缩放 stepper、适合宽度与主题；字号/行高控件隐藏。
- 缩放值存 `pdfZoom`；适合宽度按容器宽度计算并持久化。
- PDF 页码与章节显示沿用页脚；最近阅读/详情入口与 EPUB 共用。
- PDF 不套用 EPUB 字号/行高重排，主题只作用于阅读壳。

### 3.3 数据与入口

- `src/types/index.ts`：`ReaderTocItem.page?`、`Locator` 使用已有 `page` 字段。
- `src/database/repositories/reading.ts`：`parseLocator` 同时接受 `format:'epub'` 与 `format:'pdf'`；PDF 要求 page 为正整数。
- `src/components/BookDetailDrawer.vue`：EPUB/PDF 均显示“开始阅读”；缺失文件禁用；说明文案更新。
- `src/engines/reader.ts`：`OpenPdfOptions`、`setZoom?`、`fitWidth?`；EPUB 不实现可选方法。
- `scripts/copy-pdf-assets.mjs`：从 `pdfjs-dist` 同步 `cmaps/` 与 `standard_fonts/` 到 `public/pdfjs/`，接入 `dev`/`build`。
- `main.css`：新增 `.pdf-scroll`、`.pdf-page`、canvas、文本层、适合宽度按钮样式；PDF 文本层显式恢复 `user-select:text`。

### 3.4 样书

`testdata/ReadFlow PDF 多页样本.pdf`：

- 8 页 A4，中文正文，两级目录 8 项（第一至第四章 + 1.1/2.1/3.1/4.1）。
- 嵌入宋体子集（约 66KB），不依赖系统 CJK 字体即可渲染。
- 生成脚本 `scripts/make-pdf-sample.py`；字体来自本机 `C:\Windows\Fonts\simsun.ttc`，仅用于生成样书。

## 4. 真实验收

### 4.1 开发版 PDF E2E

脚本：`scripts/e2e-phase3.mjs`；结果 **50/50 通过**。Playwright 通过 WebView2 CDP 操作真实页面，不使用 mock。

覆盖：

1. 书架 PDF 卡片 → 详情“开始阅读” → 沉浸式路由。
2. 首屏正文、第一章、0%、第 1 / 8 页；8 个页槽；画布实际像素内容；A4 比例。
3. 文本层 span 存在；真实鼠标拖选得到“第一章 阅读的意义”。
4. 首页上一页禁用、下一页可用。
5. 目录 8 项、两级缩进、第一章高亮；点击第四章跳到第 7 页；目录自动关闭。
6. 上一页回到 3.1 / 第 6 页；下一页回第四章；末页 100% 且下一页禁用。
7. 滚动到第三页，页码同步；滚回第一页。
8. 显示面板只有缩放与适合宽度；120%→110%；适合宽度 203%，页面宽度 1206px / 阅读区 1270px。
9. 暗色壳 `rgb(25,26,28)`，PDF 纸面 `rgb(255,255,255)`；明亮恢复。
10. 1920×1080 页面可见；返回书架。
11. `reading_progress` 落库 `format:'pdf', page:8, chapterTitle:'4.1 尾声', percent:1`；书籍状态“在读”。
12. 重开恢复第 8 页 100%；缩放 203% 持久化；最近阅读出现 PDF。
13. TXT 路由显示“格式不支持”，文案明确 EPUB/PDF；控制台零 error。

截图：`artifacts/phase3/` 01–07；结果 JSON：`artifacts/phase3/e2e-result.json`。

### 4.2 生产资源版

构建：`pnpm tauri build --debug --no-bundle`；产物 `src-tauri/target/debug/readflow.exe`。

脚本：`scripts/check-prod-phase3.mjs`；结果 **12/12 通过**：

- 无 `window.__readflowDev`；5 本书；版本 `v0.4.0 · PDF`；
- 详情进入 PDF，恢复末页 100%；8 个页槽；
- 第 8 页画布真实像素、文本层可用；
- 目录 8 项，点击第一章跳第 1 页；
- `fetch('/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap')` 返回 200；
- 控制台零 error。

截图：`artifacts/phase3/08-production.png`；结果 JSON：`artifacts/phase3/prod-result.json`。

注：生产检查在重建后的资源内嵌版上执行；检查结束后恢复 `pnpm tauri dev`，dev 会重新编译并覆盖同一 `src-tauri/target/debug/readflow.exe`。因此当前该路径是开发构建，再次验收生产版需先停止 dev，重跑 `pnpm tauri build --debug --no-bundle`。

### 4.3 EPUB 回归

脚本：`scripts/check-epub-regression.mjs`；结果 **12/12 通过**：

- 详情入口仍出现；重开仍恢复第三章 100%；
- blob iframe 正文与 `script-src 'none'` CSP 仍在；
- 目录 3 项、跳章、回到第三章；
- 显示面板仍有字号/行高；
- 进度仍为第三章 100%；控制台零 error。

### 4.4 构建与静态检查

| 检查 | 结果 |
|---|---|
| `pnpm typecheck`（vue-tsc） | 0 错误 |
| `pnpm build`（vue-tsc + vite build） | 通过；PDF.js worker 动态/静态导入警告仍在（不影响产物） |
| `cargo check` | 通过 |
| `cargo fmt --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |

## 5. 关键问题与处理

| 问题 | 现象 | 处理 |
|---|---|---|
| 中文 PDF 只出现横线、无文字 | 控制台 `Ensure that the cMapUrl API parameter is provided`，文本层 0 span | 补 `cMapUrl`、`cMapPacked`、`standardFontDataUrl`；把 CMaps/标准字体同步到 `public/pdfjs/`；样书改为嵌入宋体 |
| 文本层无法选择 | 鼠标拖选 `window.getSelection()` 为空 | 全局 `user-select:none` 继承到文本层；为 span 显式设置 `user-select:text` |
| 缩放/销毁迟到渲染 | 旧 RenderTask 可能在新尺寸画布上提交 | 取消 RenderTask + epoch 校验；过期结果直接返回 |
| 首屏 PDF 不显示 | 构造后没有创建页槽 | 在 observer 初始化后调用 `createSlots(initialPage)`；按恢复页滚动 |
| 适合宽度在 1280 下 203% | 页面宽约 1206px，正文很大 | 符合“铺满阅读区”预期；默认仍为 120%，用户可自行缩小 |
| 暗色主题 PDF 纸面 | 暗色下若套用主题会污染 PDF 内容 | 只改变阅读壳与间隙底色；纸面固定白色 |
| 首版样书拉丁字母间距异常 | 未嵌入 CJK 字体，PDF.js 字体替换 | 改用 `simsun.ttc` 嵌入子集；Latin 与中文均正常 |

## 6. 文件清单

新增：

- `src/engines/pdf.ts`
- `scripts/copy-pdf-assets.mjs`
- `scripts/e2e-phase3.mjs`
- `scripts/check-prod-phase3.mjs`
- `scripts/check-epub-regression.mjs`
- `scripts/make-pdf-sample.py`
- `testdata/ReadFlow PDF 多页样本.pdf`
- `public/pdfjs/cmaps/`、`public/pdfjs/standard_fonts/`
- `docs/PHASE3_REPORT.md`
- `artifacts/phase3/`（01–08 截图、`e2e-result.json`、`prod-result.json`）

修改：

- `src/views/ReaderView.vue`、`src/engines/reader.ts`、`src/types/index.ts`
- `src/database/repositories/reading.ts`
- `src/components/BookDetailDrawer.vue`、`src/components/AppSidebar.vue`
- `src/styles/main.css`
- `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`Cargo.lock`
- `README.md`、`CHANGELOG.md`、`docs/PRD.md`、`docs/ARCHITECTURE.md`、`docs/DATABASE_DESIGN.md`、`docs/API_DESIGN.md`、`docs/UI_GUIDELINES.md`、`docs/DEVELOPMENT_PLAN.md`、`docs/TEST_PLAN.md`

未修改：

- Rust 命令层；本轮无新增 IPC。
- 数据库迁移；locator 仍存 `reading_progress.locator_json`。

## 7. 已知限制与未验证项

### 7.1 产品范围

- 仅 PDF 核心阅读；无全文搜索、高亮、书签、双页、页面缩略图、扫描版“无文本层”提示。
- PDF 连续滚动模式固定单页纵排；不提供单页横向翻页模式。
- 无 PDF 页内坐标/归一化矩形，后续高亮需扩展 locator。
- 暗色下 PDF 纸面保持白色；不提供“反色 PDF”或纸面滤镜。

### 7.2 技术限制

- 8 页样书验证；100+ 页、超大文件、复杂表格/双栏、扫描件、密码保护 PDF 未压测。
- 所有页面一次性创建占位 DOM；1000 页以上 PDF 的 DOM 数量与内存未验证。
- 页面文本层随页面渲染生成；跳到未渲染页时 `display()` 会等待该页渲染，超大页面可能有延迟。
- 窗口尺寸变化不会自动重算“适合宽度”；用户再次点击适合宽度即可。
- PDF.js worker 的 Vite 动态/静态混合导入警告仍在；产物已包含 worker，功能不受影响。
- identifier `com.readflow.app` 的 Tauri 警告仍在；ESLint 仍未配置。

### 7.3 未自动化

- 真实原生文件对话框与 OS 拖拽（阶段 1 遗留）。
- 密码保护/损坏 PDF 的错误文案。
- 进程强杀后的进度恢复；当前仍只有 500ms 防抖 + 返回/卸载 flush。
- 滚动性能、内存与 100 页首屏时间。

## 8. 验收建议

1. 打开 ReadFlow（开发版 `pnpm tauri dev` 或生产 `readflow.exe`）。
2. 书架点击《ReadFlow PDF 多页样本》→ 详情 → 开始阅读。
3. 滚动几页，确认页脚页码/百分比变化；点目录跳“第四章”；调缩放/适合宽度。
4. 拖选一段正文，确认可以选中；切换暗色，确认纸面仍为白色。
5. 返回书架，再次打开，确认回到第 8 页 100%，缩放仍保留。
6. 打开《ReadFlow 验证样书》EPUB，确认 EPUB 阅读与进度未回归。

如这条 PDF 闭环符合预期，PDF 子阶段可验收；下一阶段建议再决定是补 TXT/Markdown，还是先做 PDF 全文搜索/高亮。

## 9. 结论

PDF 阅读器核心闭环已经成立，并有开发版 50 项、生产版 12 项、EPUB 回归 12 项真实运行证据。中文 CMap、文本层选择、缩放取消三类问题已修复。TXT/Markdown、PDF 搜索/高亮/双页、扫描件与大文件性能仍明确未完成，不纳入本次交付。
