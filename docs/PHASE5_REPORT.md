# 开发计划阶段 3 交付报告：进度可靠性、四格式标注与备份恢复

日期：2026-12-14
版本：ReadFlow 0.6.0
状态：**核心功能已完成并通过开发版 90/90、生产版 32/32、恢复 19/19 真实验收；已按验收反馈补上标注悬停浮层并加强高亮可见性。全文搜索、跨页标注合并与真实进程强杀仍未完成。**

> 说明：本报告对应《开发计划》第 3 阶段“进度与标注”。此前的 `PHASE3_REPORT.md` 是 PDF 阅读子阶段的交付编号，两者不是同一阶段；本报告编号为 `PHASE5_REPORT.md`，避免与历史报告混淆。

## 1. 阶段目标与边界

目标是在四格式均可阅读的基础上，把阅读闭环从“能读、能恢复位置”推进到“读过的位置可靠保存、读到的内容可标记、数据可备份”：

- 阅读进度在连续滚动、页面隐藏、关闭页面时可靠落盘；
- EPUB / PDF / TXT / Markdown 均支持 5 色高亮、书签、批注；
- 整本书标注列表可跳回原文，可改色、编辑批注、删除；
- 高亮在重开、字号/窗口变化后仍能定位；
- 数据库、封面与设置可导出备份，恢复前自动保护现有数据；
- 不回归 EPUB/PDF/TXT/Markdown 阅读。

明确不做：全文搜索、标注导出、跨页矩形合并、AI 助手、笔记 CRUD、双页/滚动模式切换、真实强杀自动化、安装包。

## 2. 完成结论

| 模块 | 完成度 | 说明 |
|---|---|---|
| 阅读进度可靠性 | 完成（强杀除外） | 500ms 防抖 + 5s 心跳 + `pagehide`/隐藏/返回/卸载 flush；页隐藏 450ms 内落盘 |
| 标注数据层 | 完成 | 类型、颜色、CRUD、计数；locator 扩展字符区间/矩形/CFI |
| TXT 高亮/批注/书签 | 完成 | 字符区间、5 色、点击回开批注、面板、重开保持 |
| Markdown 高亮 | 完成 | 跨 `text + <strong> + text` 切分为 2 个 mark，正文不丢字 |
| PDF 高亮/批注 | 完成（单页内） | 文本层选区、归一化矩形 overlay、点击命中、重开重绘 |
| EPUB 高亮/批注 | 完成（单章内） | iframe 选区、CFI Range SVG、点击回开、重开保持 |
| 标注面板 | 完成 | 书签/批注/高亮分组、引用、章节/日期、跳转、改色、编辑、删除 |
| 标注悬停与可见性 | 完成 | 四格式 hover 浮层；3px 底部色带 + 提高背景浓度，暗色单独配色 |
| 备份导出 | 完成 | `VACUUM INTO` + settings + covers + manifest；生产版真实导出 |
| 恢复 | 完成 | 重启前写 safety 副本；生产版验证主题、设置、标注恢复 |
| 开发版 E2E | 完成 | 90/90 |
| 生产资源版 | 完成 | 32/32；无 DEV hook、零 error |
| 恢复专项 | 完成 | prepare 6/6、verify 13/13 |
| 真实进程强杀 | 未验证 | 仅验证 `pagehide`/心跳，不声称强杀可靠 |
| 全文搜索 / 跨页标注 | 未开始 | 后续阶段 |

## 3. 已实现内容

### 3.1 类型与数据层

`src/types/index.ts` 新增：

```ts
type AnnotationType = 'highlight' | 'bookmark' | 'note';
type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

interface Annotation {
  id: string;
  bookId: string;
  type: AnnotationType;
  color?: HighlightColor;
  locator: Locator;
  quoteText: string;
  contextBefore?: string | null;
  contextAfter?: string | null;
  noteText?: string | null;
  chapterTitle?: string | null;
  createdAt: string;
  updatedAt: string;
}
```

`Locator` 扩展 `href`、`charLength`、`rect`/`rects`；`ReaderSelection` 保存选择文本、前后文、章节与矩形。

`src/database/repositories/annotations.ts` 提供标注 CRUD、计数与 `newAnnotation`；`updateAnnotation` 支持 `type` 补丁（高亮转批注）。`reading.ts` 的 `parseLocator` 已 export，供标注校验复用。

`src/services/annotationService.ts` 统一封装：

- `loadAnnotations(bookId)`；
- `addAnnotation(bookId, draft)`；
- `editAnnotationNote(id, noteText, type?)`；
- `editAnnotationColor(id, color)`；
- `removeAnnotation(id)`。

### 3.2 四格式引擎

`src/engines/reader.ts` 新增可选接口：

```ts
onSelection?(cb: (selection: ReaderSelection | null) => void): () => void;
onAnnotationClick?(cb: (id: string) => void): () => void;
onAnnotationHover?(cb: (hover: ReaderAnnotationHover | null) => void): () => void;
setAnnotations?(annotations: Annotation[]): void;
clearSelection?(): void;
```

- **TXT/Markdown**：`src/engines/text.ts` 把选区转换为 `charOffset + charLength`；渲染时为每个文本节点计算区间，跨 inline 节点切分生成多个 `mark.reader-hl`；保留 `<strong>`、链接等原标签；点击 mark 回调标注 id；`pointermove` 命中 mark 时回调 `onAnnotationHover`，移出清空；`setAnnotations` 重绘后恢复 `scrollTop`。
- **PDF**：`src/engines/pdf.ts` 将选区 rect 用 PDF.js viewport 转为 0–1 归一化矩形，按页生成 `.reader-pdf-hl` overlay；overlay `pointer-events:none` 不阻挡文本层选择，点击与悬停由 `handleAnnotationClick` / `handleAnnotationHover` 在 `.pdf-scroll` 上按页码和矩形命中；`setAnnotations` 重绘，destroy 清理。跨页选择当前只取第一页。
- **EPUB**：`src/engines/epub.ts` 监听 `rendition.on('selected')`；用 CFI Range 调 `rendition.annotations.add('highlight', …)`；为 SVG `<g>` 设置 `pointer-events:all` 与手型光标，并绑定 `pointerenter/pointerleave`；iframe 内坐标会加上 iframe 在宿主中的偏移后再交给浮层；`setAnnotations` 做差量更新，已有元素就地更新 class/fill/透明度，只有删除或锚点变化才移除重加；CFI 失效时回退 `href`，再回书首。

### 3.3 ReaderView 交互

`src/views/ReaderView.vue` 接入：

- 顶栏书签按钮与标注入口，角标显示当前书标注数；
- 划词工具条（5 色）与批注弹窗；
- `ReaderAnnotationsPanel.vue` 整本书标注面板；
- `pointLocator`、`sameBookmark`、`handleSelection`、`createHighlight`、`toggleBookmark`、`jumpToAnnotation`、`deleteAnnotationAction`、`saveNote`、`refreshAnnotations`；
- 打开书时加载标注，渲染后 `setAnnotations`；订阅 selection/annotation/hover 回调；
- 保存队列串行化；5s 心跳、`pagehide`、`visibilitychange`、返回书架、卸载时冲刷。
- 标注悬停：`ReaderView` 保存 `hoveredAnnotation` 与宿主坐标，在 `Teleport` 浮层显示类型、章节、引用和批注；浮层 `pointer-events:none`，不挡划词与点击，选区/面板/批注弹窗出现时自动隐藏。

### 3.4 样式

`src/styles/main.css` 新增：

- `.reader-hl` 与 `.reader-pdf-hl` 的五色背景提高到 0.72–0.74，并加 3px 底部色带；暗色主题单独使用 0.34–0.36 背景与更亮的色带，避免冲淡正文对比；
- EPUB SVG 高亮 `fill-opacity` 提高到 0.68（批注 0.50）；暗色为 0.44/0.36，并按底色切换 `multiply` 与普通混合；
- `.reader-hl:hover` 轻微提亮，`.reader-annotation-tip` 提供低饱和、无阻挡的悬停浮层；
- `.reader-notes-panel`、`.reader-selection-menu`、批注弹窗、`.reader-count`；
- 不改变阅读页沉浸式布局，不新增常驻工具栏。

### 3.5 备份与恢复

`src-tauri/src/backup.rs` 新增六个命令：

| 命令 | 作用 |
|---|---|
| `backup_stage_path` | 返回 staging DB 路径，前端执行 `VACUUM INTO` |
| `backup_finalize` | 创建带日期目录，复制 DB、settings、covers，写 `manifest.json` |
| `backup_validate` | 校验目录、manifest、SQLite 文件头 |
| `backup_restore_prepare` | 复制为 `readflow.restore.db`、`restore-covers/`、`restore-settings.json`，写 `restore-pending.json` |
| `backup_take_restore_result` | 读取并删除 `restore-result.json` |
| `backup_has_pending_restore` | 查询是否有待恢复备份 |

恢复流程：

1. 用户选择备份，前端校验后调用 prepare；
2. 应用重启，`lib.rs` 的 `.setup(|app| backup::apply_pending_restore(...))` 在 SQLite 插件打开数据库前执行；
3. 先复制当前 DB 到 `safety/readflow-before-restore-<timestamp>.db`（含 `-wal/-shm`），并保存 settings 安全副本；
4. 替换 DB、封面与设置；成功后删除 marker，写 `restore-result.json`；
5. 前端启动时 `takeRestoreResult()` 读取并提示。

备份 manifest 字段：`formatVersion:1`、`appVersion`、`createdAt`、`bookCount`、`annotationCount`、`database:"readflow.db"`、`sizeBytes`、`settingsIncluded`、`coversIncluded`、`booksIncluded:false`。

### 3.6 设置页与版本

- `SettingsView.vue` 新增“备份与恢复”区：导出备份、选择备份、恢复等待提示、最近备份信息；关于版本动态显示 `0.6.0`。
- `AppSidebar.vue` 版本标记改为 `v0.6.0 · 标注`。
- `package.json`、`Cargo.toml`、`tauri.conf.json`、`Cargo.lock` 同步 0.6.0。
- `devHook.ts` 扩展 `annotations`、`deleteAnnotation`、`setProgress`、`createBackup`、`validateBackup`、`prepareRestore`、`pendingRestore`、`takeRestoreResult`，仅 DEV 生效。

## 4. 数据与契约

### 4.1 文本标注

```json
{"v":1,"format":"txt","charOffset":0,"charLength":12,"chapterTitle":"第一章 本地阅读","percent":0}
```

- `charOffset`/`charLength` 为主锚点；高亮范围跨 inline 时按节点切分，不改变原文。
- 书签为同点 locator，不写 `charLength`。

### 4.2 PDF 标注

```json
{"v":1,"format":"pdf","page":1,"rects":[{"x":0.37,"y":0.15,"w":0.12,"h":0.03}],"chapterTitle":"第一章 阅读的意义","percent":0}
```

- 矩形为相对 PDF 页面的 0–1 坐标；缩放、窗口变化后按新 viewport 重新计算像素位置。
- 当前只保存选区所在第一页的矩形。

### 4.3 EPUB 标注

```json
{"v":1,"format":"epub","anchor":"epubcfi(/6/2!/4/2,/1:0,/1:9)","href":"chapter1.xhtml","chapterTitle":"第一章 阅读的意义","percent":0}
```

- `anchor` 为 CFI Range；`href` 为章节回退锚点。
- 重开时先按进度 CFI 恢复，再按标注 CFI 重新添加 SVG；若 CFI 失效，`render` 回退 `href`，最后回书首。

未新增数据库迁移，`annotations` 表字段足够。

## 5. 验收结果

| 验收 | 结果 | 证据 |
|---|---|---|
| 开发版四格式标注 E2E | **90/90 通过** | `scripts/e2e-phase5.mjs`、`artifacts/phase5/e2e-result.json` |
| 生产资源版 | **32/32 通过** | `scripts/check-prod-phase5.mjs`、`artifacts/phase5/prod-result.json` |
| 生产版恢复准备 | **6/6 通过** | `scripts/check-restore-phase5.mjs prepare`、`restore-prepare.json` |
| 生产版恢复验证 | **13/13 通过** | `scripts/check-restore-phase5.mjs verify`、`restore-result.json` |
| 类型与构建 | 通过 | `pnpm typecheck`、`pnpm build` |
| Rust | 通过 | `cargo fmt --check`、`cargo check`、`cargo clippy --all-targets -- -D warnings` |

关键断言：

- 开发版 E2E：TXT 高亮/批注/书签/删除/重开；TXT/PDF/EPUB 悬停标注出现浮层并显示原文与批注；文本与 PDF 底部色带为 3px；Markdown 跨 `<strong>` 两段 mark；PDF overlay 与点击、重开、删除；EPUB iframe 选区/SVG/点击/重开/删除；`pagehide` 后 450ms 内 DB `page=5`；连续滚动 6.4s 时 5s 心跳写入最新页码；备份 manifest 与非法目录拒绝。
- 生产版：无 `window.__readflowDev`；5 本书；`v0.6.0 · 标注`；PDF 标注入口与空面板；TXT 在生产环境真实写入并删除高亮；TXT 悬停显示高亮原文与 3px 色带；设置页备份导出/选择按钮；四格式回归；控制台零 error。
- 恢复：备份 5 本书、1 条标注；恢复前故意把 `settings.json` 主题改为 `dark`，备份快照为 `light`；重启后主题回到 `light`、pending=false、结果 `ok:true`、safety 副本存在、Markdown 两段高亮与角标恢复。

## 6. 阶段截图

`artifacts/phase5/e2e/`：

- `01-txt-selection.png`：TXT 划词工具条五色。
- `02a-txt-hover.png`：TXT 悬停批注浮层与 3px 色带。
- `02-txt-note-panel.png`：TXT 批注与面板。
- `03-txt-bookmark-panel.png`：书签项与面板。
- `04-txt-reopen.png`：重开后高亮/书签/角标。
- `05-pdf-highlight.png`：PDF 粉色 overlay。
- `06a-pdf-hover.png`：PDF 悬停批注浮层。
- `06-pdf-note.png`：PDF 批注面板。
- `07-epub-highlight.png`：EPUB SVG 高亮。
- `08a-epub-hover.png`：EPUB 悬停批注浮层。
- `08-epub-note.png`：EPUB 批注面板。
- `09-md-cross-inline.png`：Markdown 跨 strong 两段高亮。
- `10-backup-info.png`：设置页备份信息。
- `11-final-md.png`：收尾 Markdown 回归。

`artifacts/phase5/`：

- `prod-shelf.png`、`prod-pdf.png`、`prod-settings.png`、`prod-epub.png`、`prod-txt.png`、`prod-txt-hover.png`：生产版。
- `restored-md.png`：恢复后 Markdown 高亮。
- `restore-prepare.json`、`restore-result.json`、`e2e-result.json`、`prod-result.json`。

此前手工验证截图仍保留：`selection.png`、`highlight.png`、`panel.png`、`note.png`、`bookmark.png`、`pdf-highlight.png`、`pdf-note.png`、`pdf-click.png`、`epub-selection.png`、`epub-highlight.png`、`epub-click.png`、`epub-href-fallback.png`、`heartbeat.png`、`restored-shelf.png` 等。

## 7. 实现差异与修复记录

1. **EPUB 批注保存后高亮消失**：原 `setAnnotations` 每次先移除所有高亮再重加，同一 CFI 在同一 tick 移除/重加会失败。改为差量更新：保留已连接且锚点未变的元素，就地更新 class/fill；删除或锚点变化才移除。
2. **EPUB 带批注高亮重开失败**：epub.js 的 `className` 参数会走 `DOMTokenList.add`，传入 `"reader-epub-hl is-note"` 抛 `InvalidCharacterError`。改为只传单 class `reader-epub-hl`，宿主再用 `setAttribute` 追加 `is-note`。
3. **EPUB SVG 覆盖层不可点击**：epub.js 生成的 `<g>` 默认 `pointer-events:none`；宿主显式设置 `pointer-events:all` 与 cursor，点击回调可用。
4. **PDF overlay 不拦截划词**：overlay 保持 `pointer-events:none`，点击由引擎按矩形命中测试，不牺牲文本层选择。
5. **TXT/MD 跨 inline 高亮丢字**：按文本节点切分区间，分别包 `mark`，保留 `<strong>` 等原节点；E2E 断言正文文本不变。
6. **`pagehide` 与心跳**：保存队列串行化，5s 定时器强制取最新 locator，避免连续滚动时最后一次位置被忽略。
7. **标注看得到但不够醒目**：原批次只有 0.42 背景和 1px 批注下划线。第一次调到 0.62 背景 + 2px 色带，用户反馈仍可再重一档；现为 0.72 背景 + 3px 底部色带，暗色主题 0.34–0.36 背景与更亮色带，避免亮底压住正文。
8. **悬停没有反馈**：为文本、PDF、EPUB 增加 `onAnnotationHover`；浮层用 `pointer-events:none`，不抢划词；EPUB 悬停坐标补 iframe 偏移，浮层不再飘到左上角。

## 8. 未完成与未验证

- 真实进程强杀、断电恢复：只验证了 `pagehide`、页面隐藏和 5s 心跳，不声称强杀可靠。
- PDF 跨页选择只保存第一页；跨页矩形合并未做。
- 文本/EPUB 的重叠标注、跨块/表格/嵌套链接选择未系统验证；EPUB 仅验证单章内 CFI Range，其他章节重载未验证。
- 标注定位依赖原文件内容；文件被替换或 CFI 失效时无全文搜索回退。
- 备份不包含书籍原文件；超大数据量、路径含引号、备份损坏的恢复回滚未测试。
- 旧数据中“有批注文本但 type 仍为 highlight”的历史标注不会自动迁移；再次编辑批注时会转为 note。
- 全文搜索、标注导出、笔记 CRUD、AI 面板、双页/滚动模式切换未实现。

## 9. 主要改动文件

- `src/types/index.ts`
- `src/database/repositories/annotations.ts`、`src/database/repositories/reading.ts`
- `src/services/annotationService.ts`、`src/services/backupService.ts`
- `src/engines/reader.ts`、`src/engines/text.ts`、`src/engines/pdf.ts`、`src/engines/epub.ts`
- `src/components/ReaderAnnotationsPanel.vue`
- `src/views/ReaderView.vue`、`src/views/SettingsView.vue`
- `src/styles/main.css`
- `src/devHook.ts`
- `src-tauri/src/backup.rs`、`src-tauri/src/lib.rs`
- `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.lock`
- `src/components/AppSidebar.vue`
- `scripts/e2e-phase5.mjs`、`scripts/check-prod-phase5.mjs`、`scripts/check-restore-phase5.mjs`

## 10. 下一步建议

1. 四格式标注已按验收反馈加强底色与底部色带，并补悬停浮层；后续若继续调整，优先看暗色长文和多彩叠加，避免高亮压过正文。
2. 若要继续开发计划第 4 阶段，先以本阶段的 `ReaderSelection` 为上下文入口接 AI；不要先铺全文搜索。
3. 把真实进程强杀、PDF 跨页选择、重叠标注单独立项验证，不混在 AI 阶段顺手做。
4. 旧标注类型迁移可作为一次小型数据维护，需先确认是否存在真实旧数据。
