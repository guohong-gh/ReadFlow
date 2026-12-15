# 阶段 2 交付报告：EPUB 阅读器

日期：2026-12-14
版本：ReadFlow 0.3.0
状态：**EPUB 阅读器已完成；PDF 子阶段后续已交付（见 `docs/PHASE3_REPORT.md`），TXT/Markdown 未开始**

> 后续更新（0.5.0，2026-12-14）：TXT / Markdown 阅读器已交付，见 `docs/PHASE4_REPORT.md`；0.6.0 已交付进度可靠性与四格式标注/备份，见 `docs/PHASE5_REPORT.md`。本报告保持阶段 2 当时的范围记录。

> 后续注记（2026-12-14）：PDF 子阶段已交付，见 `docs/PHASE3_REPORT.md`；本报告的 EPUB 结论与限制不变。

## 1. 阶段目标与边界

本阶段只做 EPUB，目标是让用户从书架真正读完一本书的基本闭环成立：

- 从书籍详情进入沉浸式阅读页，正文真实渲染；
- 多级目录跳转、上一页/下一页、键盘翻页；
- 字号、行高、三主题可调；
- 阅读位置保存到 SQLite，关闭重进回到原章节；
- 返回书架，最近阅读使用真实打开时间；
- 文件缺失、非 EPUB、解析失败有明确中文错误态。

明确不做：PDF/TXT/Markdown 阅读器、滚动/双页模式、全文搜索、文本选择/高亮/书签、AI 面板。阶段 2 不改 identifier，不引入 ESLint，不调整数据库迁移版本。

## 2. 完成结论

| 模块 | 完成度 | 说明 |
|---|---|---|
| EPUB 打开与渲染 | 完成 | epub.js + blobUrl 沙箱 iframe；正文、标题、章节名、页脚页码均真实渲染 |
| 目录 | 完成 | 递归多级目录、右侧抽屉、当前章节高亮、点击跳章；3 章样书 3/3 项 |
| 阅读导航 | 完成 | 上一页/下一页、章节边界按钮禁用、方向键/PageUp/PageDown 翻页 |
| 显示设置 | 完成 | 字号 14–28、行高 1.6/1.8/2.0、明亮/暗色/暖色；设置持久化 |
| 阅读进度 | 完成 | CFI + 章节 + 百分比 + 页码；500ms 防抖 UPSERT；重开恢复；书末 100% |
| 最近阅读 | 完成 | `markBookOpened` 更新 `lastOpenedAt`，最近页按真实时间排序 |
| 沉浸式布局 | 完成 | 阅读页隐藏侧栏/顶栏/详情；顶栏 57px、页脚 46px、顶部 2px 进度条 |
| 错误态 | 完成 | 文件缺失、非 EPUB、解析失败分别提示；均有返回书架 |
| 安全 | 完成（有限） | iframe 注入 `script-src 'none'` CSP，书籍内联脚本探针不执行；未做完整 EPUB 消毒 |
| PDF/TXT/MD 阅读器 | 当时未开始（PDF 后续已交付，见 `PHASE3_REPORT.md`） | 详情页显示“后续阶段接入” |
| 文本选择/高亮/搜索 | 未开始 | 留到阶段 3 |
| 强杀恢复/5s 强制保存 | 未开始 | 当前为 500ms 防抖 + 返回/关闭 flush |

## 3. 已实现内容

### 3.1 数据层

- `src/database/repositories/reading.ts`
  - `getReadingProgress(bookId)`：读取 `reading_progress`，校验 `locator_json` 的 `v:1 + format:'epub'`，非法 JSON 返回 `null`。
  - `saveReadingProgress(progress)`：`INSERT ... ON CONFLICT(book_id) DO UPDATE`，`percent` 夹在 0–1。
  - `clearReadingProgress(bookId)`：仅 DEV 验收脚本用于重置进度。
- `src/services/readingService.ts`
  - `markBookOpened`：未读 → 在读，更新 `lastOpenedAt` 与 `updatedAt`，并同步 library store。
  - `loadReadingProgress` / `persistReadingPosition`：隔离仓储与组件。
- `src/services/bookFiles.ts`：统一 `book_read_file` 原始字节读取；`metadata.ts` 复用，移除私有 readBytes。

### 3.2 EPUB 引擎

- `src/engines/reader.ts`：`ReaderEngine` 接口与默认排版常量；`OpenEpubOptions`。
- `src/engines/epub.ts`
  - `ePub(data)` 打开 ArrayBuffer，等待 `book.ready` 与 `book.loaded.navigation`。
  - 递归展平目录，保留 `depth`；章节匹配支持完整路径与 basename 回退。
  - `renderTo`：`flow:'paginated'`、`spread:'none'`、`manager:'default'`、`method:'blobUrl'`。
  - 主题：`themes.default` + `themes.override` + `themes.update('default')`；正文 36em、48px 留白、衬线字体、字号/行高/三色。
  - `relocated` → `ReaderLocation`：CFI、href、章节名、百分比、页码、`atStart/atEnd`。
  - 百分比：优先位置表；位置表未就绪或返回 0 时，按 `atEnd=100%`、`atStart=0%`、章节位置回退；修复书末恢复显示 0% 的问题。
  - 后台 `locations.generate(1024)`，不阻塞首屏；完成后重算。
  - `rendition.hooks.content` 注入 iframe `keydown` 转发到宿主。
  - `destroy()`：先移除监听、销毁 rendition，延迟 220ms 销毁 book，规避 epub.js 异步 CSS 替换链报错。
- 安全修复：WebView2 对 `about:srcdoc` + 沙箱会报 `Blocked script execution`；改用 `blobUrl`，同时保持 `allowScriptedContent:true` 以允许宿主注入，并在每章 head 最前注入 `script-src 'none'` CSP。实测追加内联脚本探针不执行，控制台零 error。

### 3.3 阅读页面

- `src/views/ReaderView.vue`，路由 `/read/:bookId`，`meta.immersive=true`。
- `App.vue` 根据 `meta.immersive` 只渲染 `RouterView` + Toast/Confirm；阅读页内忽略全局拖拽导入。
- 顶栏：返回书架、书名、当前章节、目录、显示设置；底部：上一页/下一页、章节、百分比、页码；顶部 2px 进度条。
- 目录：右侧抽屉、层级缩进、当前章节高亮；显示：右上浮层、字号 stepper、行高三选、主题三选。
- 打开流程：`getBook` → 校验 EPUB/缺失 → 并行读字节/进度/字号设置 → `markBookOpened` → 更新 library → `openEpub` → 订阅位置/键盘 → `render()` → ready → ResizeObserver。
- 进度：`relocated` 后 500ms 防抖写库；返回书架、`beforeunload`、组件卸载时 flush；失败只 Toast 一次。
- 键盘：方向键/PageUp/PageDown 翻页；Esc 关闭面板；面板打开前记录触发按钮，关闭后恢复焦点。
- 错误态：文件缺失、格式不支持、解析失败三类中文提示 + 返回书架按钮。

### 3.4 书架入口与最近阅读

- `BookDetailDrawer.vue` 新增“开始阅读”主按钮；仅 EPUB 且文件存在时可点；缺失时禁用并显示“文件缺失，无法阅读”。
- 非 EPUB 显示“阅读器将在后续阶段接入”。
- `RecentView.vue` 空态文案更新；打开书籍后按 `lastOpenedAt` 真实排序。
- `main.css` 新增完整阅读器样式：顶栏、标题省略、工具栏、进度条、viewport、loading、error、footer、导航按钮、目录抽屉、显示浮层、字号 stepper、行高/主题选项；`--reader-*` 变量跟随三主题。

## 4. 真实验收

### 4.1 开发版 E2E

脚本：`scripts/e2e-phase2.mjs`；结果 **46/46 通过**。通过 Playwright CDP 操作真实 WebView2 页面与 `blob:` iframe，不使用 mock。

覆盖：

1. 书架卡片 → 详情抽屉 → 开始阅读；沉浸式路由。
2. 首屏正文实际出现“阅读是一种安静的力量”；iframe 内无脚本。
3. 目录 3 项、当前章节高亮、跳转第三章。
4. 第一章“上一页”禁用；第三章“下一页”禁用。
5. 第三章 → 上一页第二章（50%）→ 下一页第三章（100%）。
6. iframe 内方向键左/右翻页。
7. 字号 18→19，正文 computed 19px。
8. 行高 2.0，正文 computed 38px。
9. 暖色正文 `rgb(245,241,234)`；暗色壳与正文 `rgb(25,26,28)`。
10. 1280×720、1920×1080 阅读区自适应且正文仍可见。
11. 返回书架后 `reading_progress` 落库：CFI、第三章、100%、page 1。
12. 重开恢复第三章 100%；字号/行高/主题均持久化。
13. 最近阅读出现 1 本且书名/计数正确。
14. 非 EPUB 路由显示“格式不支持”。
15. 全流程控制台零 error。

截图：`artifacts/phase2/` 01–08（含 3 张尺寸/恢复截图，共 10 张）。

### 4.2 生产资源版

构建：`pnpm tauri build --debug --no-bundle`；产物 `src-tauri/target/debug/readflow.exe`。

脚本：`scripts/check-prod-phase2.mjs`；结果 **9/9 通过**：

- 无 `window.__readflowDev`；4 本书；版本 `v0.3.0 · 阶段 2`；
- 详情进入阅读；恢复第三章 100%；iframe 正文渲染；
- CSP meta 存在、iframe 无 script；控制台零 error。

截图：`artifacts/phase2/08-production.png`。

### 4.3 构建与静态检查

| 检查 | 结果 |
|---|---|
| `pnpm typecheck`（vue-tsc） | 0 错误 |
| `pnpm build`（vue-tsc + vite build） | 通过；无动态/静态混合导入警告 |
| `cargo check` | 通过 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |

### 4.4 iframe 脚本阻断探针

在生产版阅读 iframe 的 `<head>` 动态追加一段内联脚本，探针保持 `false`；同时读取到 `script-src 'none'` 的 CSP meta。证据：`artifacts/phase2/security-csp.json`（`probeInitialized=false`、`probeAfter=false`）。这说明书籍内脚本无法执行，且该机制不依赖 DEV hook。

## 5. 关键问题与处理

| 问题 | 现象 | 处理 |
|---|---|---|
| iframe 沙箱报错 | `Blocked script execution in 'about:srcdoc'...`，切换章节时出现 | 改 `blobUrl` + 每章 `script-src 'none'` CSP；不再出现，且书籍脚本仍被阻止 |
| 书末恢复 0% | 从第三章返回再打开，章节正确但页脚显示 0% | `percentFor` 优先 `atEnd`，位置表返回 0 时按章节回退；重开显示 100% |
| 面板无动效 | `reader-panel` transition 无 CSS | 补 fade/位移进入离开动画 |
| 无用导出 | `waitForChapter`、`currentStyle` | 删除 |
| 构建警告 | epub.js 被 metadata 动态导入、engine 静态导入 | metadata 改静态导入，警告消失 |

## 6. 文件清单

新增：

- `src/views/ReaderView.vue`
- `src/engines/reader.ts`
- `src/engines/epub.ts`
- `src/database/repositories/reading.ts`
- `src/services/readingService.ts`
- `src/services/bookFiles.ts`
- `scripts/e2e-phase2.mjs`
- `scripts/check-prod-phase2.mjs`
- `docs/PHASE2_REPORT.md`
- `artifacts/phase2/`（10 张截图）
- `artifacts/phase2/e2e-result.json`
- `artifacts/phase2/security-csp.json`

修改：

- `src/types/index.ts`、`src/router/index.ts`、`src/App.vue`
- `src/components/BookDetailDrawer.vue`、`src/views/RecentView.vue`
- `src/services/metadata.ts`、`src/styles/main.css`
- `src/devHook.ts`（进度读取/重置）
- `src/components/AppSidebar.vue`（版本标记）
- `package.json` / `src-tauri/Cargo.toml` / `src-tauri/tauri.conf.json`（0.3.0）
- `README.md`、`CHANGELOG.md`、`docs/` 六份文档

## 7. 已知限制与未验证项

### 7.1 产品范围

- 仅 EPUB；PDF/TXT/Markdown 阅读器未实现，详情页明确提示。
- 仅单栏分页；无滚动模式、双页、全文搜索、文本选择、高亮、书签、AI。
- 无阅读器内“纯净模式”。

### 7.2 技术限制

- 位置恢复依赖 epub.js CFI；复杂重排、固定版式、竖排 EPUB 未验证。
- 500ms 防抖；进程被强杀可能丢失最后不足 500ms 的位置；未做 5s 强制保存与恢复。
- 位置表 `locations.generate(1024)` 在大书上的耗时/内存未测；样书仅 3 章。
- CSP 为 meta 注入，未做完整 HTML 消毒；如未来允许外部资源，需要再收紧 `img-src/style-src` 等策略。
- identifier `com.readflow.app` 仍触发 Tauri 警告；Windows 无影响，macOS 打包前处理。
- ESLint 仍未配置；质量门槛为 vue-tsc + clippy + 真实运行/E2E。

### 7.3 未自动化

- 复杂多级目录/图片排版/竖排样书。
- 100+ 章、单章超长、5MB+ EPUB 的首屏与内存。
- 真实进程强杀后恢复。
- 原生文件对话框与 OS 拖拽（阶段 1 遗留）。

## 8. 验收建议

请按以下路径手动体验一次：

1. 打开 ReadFlow（当前开发版或生产 exe 均可）。
2. 书架点击《ReadFlow 验证样书》→ 详情 → 开始阅读。
3. 点目录切到第三章；点显示设置调字号/行高/暗色。
4. 返回书架，再次打开，确认回到第三章且主题/字号保留。
5. 打开“最近阅读”，确认该书出现。

如果这条闭环符合预期，阶段 2 可验收；下一阶段建议只推进 PDF 阅读器，不同时铺开 TXT/Markdown。

## 9. 结论

阶段 2 的 EPUB 阅读闭环已经成立，并且有开发版 46 项、生产版 9 项真实运行证据；沙箱报错和书末进度显示问题已修复。PDF/TXT/MD、文本选择/高亮/搜索、强杀恢复仍明确未完成，不纳入本次交付。
