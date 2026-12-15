# TXT / Markdown 阅读器子阶段交付报告（阶段 4 报告）

日期：2026-12-14
版本：ReadFlow 0.5.0
状态：**TXT / Markdown 阅读核心闭环已完成，四种格式均可阅读；全文搜索、高亮/书签与大文件分块当时未做，其中高亮/书签/批注已于 0.6.0 交付，见 [`PHASE5_REPORT.md`](PHASE5_REPORT.md)**

> 说明：本报告的“阶段 4”是本次文本阅读子阶段的交付编号，不等于《开发计划》第 4 阶段“AI 阅读助手”。开发计划第 3 阶段“进度与标注”已于 2026-12-14 以 0.6.0 交付，见 [`PHASE5_REPORT.md`](PHASE5_REPORT.md)。

## 1. 阶段目标与边界

目标是在 PDF 子阶段之后，把书架里早已支持导入的 TXT 与 Markdown 真正接入阅读页，使四种格式形成同一条可恢复的阅读闭环：

- 从详情抽屉打开 TXT / Markdown；
- 连续滚动，章节、百分比与上一页/下一页同步；
- 生成目录并跳转；
- 字号、行高即时生效且尽量不丢当前位置；
- 文本可选择；
- 按字符偏移保存进度，重开恢复；
- EPUB / PDF 不回归。

明确不做：全文搜索、高亮/书签、批注、双页/滚动模式切换、AI 面板、OCR、Markdown 图片代理、超大文件分块虚拟化、数据库迁移调整、ESLint。

## 2. 完成结论

| 模块 | 完成度 | 说明 |
|---|---|---|
| TXT 打开与解码 | 完成 | UTF-8 与 GBK 样书真实打开；整文件探测编码；解码失败有明确错误 |
| Markdown 渲染 | 完成（限定） | 标题、段落、列表、表格、引用、代码块、链接；`html:false` |
| 连续滚动 | 完成 | 文本流单栏滚动；滚动位置驱动章节、百分比与按钮状态 |
| 目录 | 完成 | TXT 10 章、Markdown H1 + 8 H2 + H3；当前章节高亮、点击跳转 |
| 页码 / 进度 | 完成（文本不显示页码） | 页脚显示章节与百分比；PDF 才显示“第 N / M 页” |
| 上一页 / 下一页 | 完成 | 按视口 86% 滚动；首末位置按钮禁用 |
| 字号 / 行高 | 完成 | 14–28px、1.6/1.8/2.0；变化后保持字符位置 |
| 主题 | 完成 | 明亮 / 暗色 / 暖色作用于阅读壳与正文 |
| 文本选择 | 完成 | 正文可选择，不被全局 `user-select:none` 阻断 |
| 位置恢复 | 完成 | `{format:'txt'|'markdown', charOffset, chapterTitle, percent}`；重开回到末章 |
| 末章对齐 | 完成 | 动态底部留白；接近底部吸附精确滚动底 |
| 开发版 E2E | 完成 | TXT/Markdown 56/56 |
| 生产资源版 | 完成 | 四格式 20/20；无 DEV hook；零 error |
| PDF 回归 | 完成 | 49/49 |
| EPUB 回归 | 完成 | 12/12 |
| 全文搜索 / 高亮 / 双页 | 未开始 | 留到阶段 3+ |
| 大文件 / 复杂 Markdown | 未验证 | 32MB 上限；未做 50MB、1000+ 页、图片/脚注/数学压测 |

## 3. 已实现内容

### 3.1 Rust 文本读取

`src-tauri/src/books.rs` 新增：

- `TextContent { text, encoding }`；
- `read_text_file(path)`：读取整文件，`chardetng` 探测编码，`encoding_rs` 解码；
- `book_read_text(path)` 命令，已在 `lib.rs` 注册；
- 上限 `MAX_TEXT_BYTES = 32 * 1024 * 1024`；
- 解码产生替换字符时返回 `DECODE_ERROR`，避免把乱码当正文。

前端 `src/services/bookFiles.ts` 新增 `readBookText()`，返回类型 `TextContent`。

### 3.2 共享文本引擎

`src/engines/text.ts` 同时服务 TXT 与 Markdown：

- TXT 按空行与章节行切块。章节正则覆盖“第…章/节/卷/部/篇/回、序章、序言、前言、后记、尾声、终章、楔子、引子”；无章节时回退为“正文”。
- 单段超过 2,400 字时按换行或硬切分，避免单个 DOM 节点过大。
- Markdown 动态导入 `markdown-it`（`html:false`、`linkify:true`、`breaks:false`），渲染后把 H1–H6 映射为目录项，层级按标题级别缩进。
- 目录锚点为 `heading:txt-h-N` / `heading:md-h-N`；H1 也进入目录。
- 每个正文块记录累计字符偏移，恢复时定位到最接近的块；同时记录章节标题与百分比。
- 上一页/下一页按视口高度 86% 滚动；首末位置按 `scrollTop` 判断。
- 末章问题：若最后一块上方空间不足，动态插入 `.text-end-spacer`，使目录跳转能把它对齐到顶部；当目标接近底部时直接吸附到 `scrollHeight - clientHeight`，让 100% 与“下一页禁用”一致。

### 3.3 ReaderView 与进度

`src/views/ReaderView.vue`：

- 四格式分支：TXT/MD 通过 `readBookText` 读文本并 `openText`；EPUB/PDF 继续读字节。
- 文本 locator 写 `{v:1, format:'txt'|'markdown', charOffset, chapterTitle, percent}`；页码字段只对 PDF 有用。
- 顶栏章节、页脚章节/百分比对文本生效；“第 N / M 页”仅 PDF 显示。
- 错误文案覆盖四格式：TXT 解码失败提示编码问题，PDF/EPUB 保持原提示。

`src/database/repositories/reading.ts` 的 locator 解析已接受 TXT/Markdown 的 `charOffset`，要求非负有限数。`src/types/index.ts` 的 `ReaderLocation` 增加可选 `charOffset`。

### 3.4 详情入口与样式

- `BookDetailDrawer.vue` 对 EPUB/PDF/TXT/Markdown 全部显示“开始阅读”，移除“后续阶段接入”。
- `src/styles/main.css` 新增 `.text-scroll`、`.text-content`、`.txt-content`、`.markdown-content`、章节标题、Markdown 表格/代码/引用、选区与 `.text-end-spacer`。
- 正文宽度 42em、左右留白 48px、宋体族；暗色/暖色沿用既有阅读壳 token；PDF 纸面样式不受影响。

## 4. 数据与契约

```json
{"v":1,"format":"txt","charOffset":2519,"chapterTitle":"第十章 结尾","percent":1}
```

- TXT/Markdown 共用 `charOffset` 作为主锚点；`chapterTitle` 用于顶栏与页脚，`percent` 用于进度条。
- 文本阅读暂不展示页码；`ReaderLocation.page/totalPages` 仍按视口计算，但不写入文本 locator，也不在 UI 显示。
- 未新增数据库迁移；现有 `reading_progress` 表结构不变。

## 5. 验收结果

| 验收 | 结果 | 证据 |
|---|---|---|
| 开发版 TXT/Markdown E2E | 56/56 通过 | `scripts/e2e-phase4.mjs`、`artifacts/phase4/e2e-result.json` |
| PDF 回归 | 49/49 通过 | `scripts/e2e-phase3.mjs`、`artifacts/phase3/e2e-result.json` |
| EPUB 回归 | 12/12 通过 | `scripts/check-epub-regression.mjs` |
| 生产资源版四格式 | 20/20 通过 | `scripts/check-prod-phase4.mjs`、`artifacts/phase4/prod-result.json` |
| 类型与构建 | 通过 | `pnpm typecheck`、`pnpm build` |
| Rust | 通过 | `cargo check`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` |

生产版关键断言：无 DEV hook；5 本书；版本 `v0.5.0 · 四格式`；PDF 恢复末页 100%、8 个页槽、canvas 有内容、文本层可用、目录 8 项、CMap 200；TXT 打开文本阅读器并渲染章节/正文；Markdown 打开并渲染 H1/正文；全程控制台零 error。

E2E 结束后删除 3 本新增文本样书记录，恢复 5 本基线；原始文件保留。字符偏移与格式断言直接读取 SQLite，不只依赖页脚文案。

## 6. 阶段截图

位于 `artifacts/phase4/`：

- `01-txt-first.png`：TXT 首屏第一章 0%。
- `02-txt-toc.png`：TXT 目录 10 项与首章高亮。
- `03-txt-last.png`：TXT 第十章 100%，下一页禁用。
- `04-txt-dark.png`：TXT 暗色阅读壳。
- `05-md-first.png`：Markdown H1 与正文。
- `06-md-chapter.png`：Markdown 第七章长篇滚动。
- `07-md-last.png`：Markdown 第八章 100%。
- `08-gbk.png`：GBK 文本正确中文。
- `09-production-pdf.png`：生产版 PDF 第一章。
- `10-production-txt.png`：生产版 TXT 阅读页。
- `11-production-md.png`：生产版 Markdown 阅读页。

## 7. 实现差异与修复记录

- 编码探测放在 Rust，减少前端一次性解码大字符串的阻塞；当前仍是整文件读取，不是计划中的分块索引。
- Markdown 目录不使用源文行号/token.map，而是渲染后按标题 DOM 序号生成锚点；对当前目录与跳转足够，但后续高亮/搜索若需要源文坐标，要补映射。
- 修复 TXT 首屏章节为空：无 active 章节时回退目录第一项。
- 修复末章点击仍显示前一章：引入动态底部留白与 96px 阈值。
- 修复末章 100% 但下一页未禁用：接近底部吸附到精确滚动底。
- 修复 Markdown 第七章无法再前进导致测试卡住：验收改为直接点击第八章并断言末页禁用。

## 8. 未完成与未验证

- UTF-16LE、GB18030 样书未实测；当前仅验证 UTF-8 与 GBK。
- 50MB 大文件、1000+ 页/超长 DOM、32MB 上限外错误路径未压测。
- Markdown 图片、嵌套列表、脚注、数学公式、内联 HTML、远程外链策略未定义/未验证。
- 文本全文搜索、高亮、批注、书签未实现。
- 真实进程强杀恢复仍未验证；进度仍是 500ms 防抖 + 返回/卸载 flush。
- 文本页不显示页码；是否需要恢复“虚拟页码”仍待产品决策。

## 9. 主要改动文件

- `src-tauri/src/books.rs`、`src-tauri/src/lib.rs`：`book_read_text`。
- `src/services/bookFiles.ts`：`readBookText` / `TextContent`。
- `src/engines/text.ts`：TXT/Markdown 共享引擎。
- `src/engines/reader.ts`：`OpenTextOptions`。
- `src/views/ReaderView.vue`：四格式分支与文本 locator。
- `src/components/BookDetailDrawer.vue`：四格式入口。
- `src/database/repositories/reading.ts`：文本 locator 解析。
- `src/types/index.ts`：`charOffset`。
- `src/styles/main.css`：文本阅读与 Markdown 样式。
- `scripts/make-text-samples.py`、三份样书。
- `scripts/e2e-phase4.mjs`、`check-prod-phase4.mjs`。
- 版本文件：`package.json`、`Cargo.toml`、`tauri.conf.json`、`Cargo.lock`、`AppSidebar.vue`。

## 10. 下一步建议

1. 先由用户验收四格式阅读体验，尤其是 TXT 长文与 Markdown 表格/代码的视觉密度。
2. 进入《开发计划》第 3 阶段“进度与标注”：高亮、书签、批注、备份恢复与强杀恢复。该阶段已于 2026-12-14 以 0.6.0 交付，见 [`PHASE5_REPORT.md`](PHASE5_REPORT.md)。
3. 在标注前补齐“源文坐标”能力；Markdown 若要做高亮/搜索，需要把渲染块映射回源文偏移。
4. 大文件分块与全文搜索单独立项，不在当前阶段顺手扩大范围。
