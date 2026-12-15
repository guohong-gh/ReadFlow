# 开发计划阶段 5 交付报告：基础笔记

日期：2026-12-14
版本：ReadFlow 0.8.0
状态：**M5 的“基础笔记”范围已完成并通过开发版 79/79、生产版 45/45、0.8.0 生产阶段 3 回归 26/26、阶段 3 开发回归 90/90、阶段 4 AI 回归 50/50；真实 Provider 的 AI 回答存笔记尚未复验。**

> 本报告对应《开发计划》第 5 阶段，但按 PRD 版本范围只交付 v1.0 的“基础笔记”。阅读历史、统计、快捷键自定义与完整无障碍审计属于 v1.1+，未在本版实现，避免把首版范围无限扩张。

## 1. 阶段目标与边界

目标是在既有四格式阅读、标注、AI 与备份闭环之上，让“读到的东西”能长期留下，并能回到原文：

- 笔记创建、编辑、删除；Markdown 编辑与预览；关联书籍与章节；
- 笔记页搜索、按书筛选、空态/错误态、删除确认；
- 四格式选区、标注面板、AI 回答三个入口都能存为笔记；
- 笔记 locator 支持 TXT/Markdown 字符偏移、PDF 页码、EPUB CFI；
- 从笔记跳回原文时校验书籍归属、给出 toast，不提供无效跳转；
- 笔记长期保存在 SQLite；删除书籍后保留笔记，明确提示跳回失效；
- 不回归阶段 3 标注/进度/备份，不回归阶段 4 AI 配置/流式/历史。

明确不做：全文检索引擎（FTS5）、标签/双链/导出、笔记版本历史、AI 消息“已保存”徽标、阅读统计、快捷键自定义、安装包与自动更新。

## 2. 完成结论

| 模块 | 完成度 | 说明 |
|---|---|---|
| 笔记类型与仓储 | 完成 | `Note/NoteDraft/NoteSeed`；CRUD、按书查询、计数；无数据库迁移 |
| 笔记 Markdown | 完成 | markdown-it 动态加载、`html:false`、预览与摘要；原始 HTML 不执行 |
| 笔记页面 | 完成 | 列表、搜索、按书/未关联筛选、空/载/错态、编辑、删除确认、跳转 |
| 笔记编辑器 | 完成 | 标题、书籍、章节、编辑/预览、字数、Ctrl+S、来源锁定、删除 |
| 四格式选区入口 | 完成 | 工具条“笔记”；TXT/PDF/EPUB 真实选区验证，Markdown 共用文本引擎但未单独 E2E |
| 标注面板入口 | 完成 | 非书签显示“存为笔记”；带 `annotationId` 与同 locator |
| AI 回答入口 | 完成 | 助手消息“存为笔记”；问题/回答/引用/章节/compact locator |
| 跳回原文 | 完成 | `/read/:bookId?note=`；校验 bookId 与 locator；TXT/PDF/EPUB 均验证 |
| 数据保留 | 完成 | 删除书籍 `book_id=NULL`、保留 `book_title`；标注删除 `annotation_id` 置空 |
| 开发版 E2E | 完成 | 79/79 |
| 生产版 | 完成 | 45/45；无 DEV hook、真实 UI、零 error |
| 0.8.0 生产阶段 3 回归 | 完成 | 26/26 |
| 阶段 3 开发回归 | 完成 | 90/90 |
| 阶段 4 AI 开发回归 | 完成 | 50/50 |
| 真实 Provider 存笔记 | 未验证 | 需用户 Base URL、模型与 Key |
| 历史/统计/体验打磨 | 延后 | PRD 归入 v1.1+ |

## 3. 已实现内容

### 3.1 数据层

- `src/types/index.ts`：新增 `Note`、`NoteDraft`、`NoteSeed`；`AiContextSummary` 增加可选 `locator`；恢复误删的 `SelectionRect` interface。
- `src/database/repositories/notes.ts`：
  - `listNotes()` / `listNotesByBook(bookId)` 按 `updated_at DESC`；
  - `getNote(id)` / `countNotes()`；
  - `createNote(input)` 生成 UUID 与时间戳，序列化 `locator_json`；
  - `updateNote(id, input)` 更新标题/正文/书籍/章节/annotation/locator 与 `updated_at`；
  - `deleteNote(id)`；无新增表、无迁移。
- 删除书籍时沿用原有显式顺序：先把 notes 的 `book_id` 置空并保留 `book_title`，再删 annotations/books；本版未改变该顺序。

### 3.2 Markdown 与编辑器

- `src/services/markdownService.ts`：`renderNoteMarkdown` 动态 `import('markdown-it')`，`html:false`、`linkify:true`、`breaks:false`；`noteExcerpt` 去标题/列表/引用/代码标记后截取纯文本摘要。
- `NoteEditorModal.vue`：
  - 新建与编辑共用；`seed` 预填阅读器/AI 来源，`note` 回填已有笔记；
  - 有关联 locator 时显示 `.note-link-banner`“已关联原文”，书籍选择 disabled，避免改写 locator 后跳转错书；
  - 标题/章节输入、书籍下拉、Markdown textarea、编辑/预览 tab、字数、Ctrl/⌘+S；
  - 标题或正文为空时禁用保存；删除按钮只在编辑态出现；
  - 保存按钮区分“保存笔记/保存修改/保存中…”。

### 3.3 笔记页

- `NotesView.vue` 从占位替换为完整页面：
  - 顶部搜索（标题/正文/书名/章节，大小写不敏感包含匹配）、按书筛选、未关联计数、新建；
  - 卡片展示标题、书名 chip、章节、220 字摘要、更新时间、跳回/编辑/删除；
  - 空态区分“还没有笔记”和“筛选无结果”；
  - 删除前 `ui.askConfirm`，文案明确“原文和标注不受影响”；
  - 未关联/无 locator 的跳回 disabled，并显示“未记录原文位置”。
- 手工笔记可选择任意书籍，也可不关联；章节可空。

### 3.4 三个保存入口

- **四格式选区**：`ReaderView` 工具条增加“笔记”；`openSelectionNoteDoc` 生成标题“摘录 · 章节”、引用块、章节、locator、书籍，保存后 toast“已保存到阅读笔记”。
- **标注面板**：`ReaderAnnotationsPanel` 非 bookmark 项增加 `aria-label="存为笔记"` 按钮；`openAnnotationNoteDoc` 把引用与批注带入正文，并写入 `annotationId` 与原标注 locator。
- **AI 回答**：`AiPanel` 助手消息底部增加“存为笔记”；`saveMessageAsNote` 取上一条 user 消息作为问题，正文包含引用、`**问题**`、`**回答**`；locator 用 `compactLocator` 去掉 PDF rects；保存后 ReaderView 关闭 AI 面板。

### 3.5 跳回原文

- 笔记页 `router.push({ name:'reader', params:{bookId}, query:{note:id} })`。
- ReaderView 在 `.reader-viewport.is-ready` 后执行：
  - `getNote(noteId)`；不存在 toast“找不到这条笔记”；
  - 书籍不匹配 toast“这条笔记关联的是另一本书”；
  - 无 locator/无可定位目标分别提示；
  - PDF → `page:N`，EPUB → CFI，TXT/Markdown → `offset:N`，调用 `engine.display(target)`；
  - 成功 toast“已回到笔记引用的位置”。
- E2E 已验证 TXT 首段、PDF 第 1 页、EPUB 当前章节 CFI 三种跳回。

### 3.6 AI 上下文压缩

- `compactLocator` 只保留 `v/format/chapterTitle/percent/anchor/href/page/charOffset`，去掉 PDF `rect/rects`。
- 阶段 4 的 `context_json.length < 420` 断言仍通过，AI 历史摘要不因笔记功能膨胀。

### 3.7 版本与侧栏

- `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 升至 0.8.0；`Cargo.lock` 随构建更新。
- 侧栏版本标记改为 `v0.8.0 · 笔记`；设置页关于版本同步。

## 4. 验收证据

| 项目 | 结果 | 证据 |
|---|---|---|
| 开发版笔记 E2E | **79/79** | `scripts/e2e-phase7.mjs`、`artifacts/phase7/e2e-result.json`、`artifacts/phase7/e2e/00–06` |
| 生产版笔记 | **45/45** | `scripts/check-prod-phase7.mjs`、`artifacts/phase7/prod-result.json`、`artifacts/phase7/prod/00–04` |
| 0.8.0 生产阶段 3 回归 | **26/26** | `scripts/check-prod-phase7-regression.mjs`、`artifacts/phase7-regression/prod-notes-regression.json` |
| 阶段 3 开发回归 | **90/90** | `scripts/e2e-phase5.mjs`、`artifacts/phase5/e2e-result.json` |
| 阶段 4 AI 开发回归 | **50/50** | `scripts/e2e-phase6.mjs`、`artifacts/phase6/e2e-result.json` |
| 类型与构建 | 通过 | `pnpm typecheck`、`pnpm build`、`pnpm tauri build --debug --no-bundle`（readflow.exe 0.8.0） |

开发版 79 项覆盖：空态、新建书籍/章节/Markdown、预览二级标题/列表/引用/代码块、原始 HTML 不执行、Ctrl+S、刷新、编辑、搜索/筛选、未关联笔记、取消/确认删除；TXT/PDF/EPUB 选区存笔记与跳回；标注面板与 AI 回答存笔记；compact locator 无 rects；测试后清理。

生产版 45 项不使用 DEV hook：版本/空态/CRUD/预览/Ctrl+S/刷新/编辑/搜索/筛选/删除；TXT 选区 note 与跳回；标注存笔记；设置页真实保存 AI 配置/Key、连接模拟 Provider、AI 回答存笔记；4 条测试笔记清理、标注清理、AI 会话清理、Key 删除、默认配置恢复、零 error。

## 5. 修复与决策

- 修复 `types/index.ts` 插入 Note 误删 `SelectionRect` 导致 TS1128。
- 修复 `AiPanel` 局部 `chapter` 与 computed 重名导致 TS7022/2448，改名 `chapterName`。
- 修复 `markdownService` 动态 import 类型 TS2694，改用 `import type { MarkdownIt }`。
- 修复 NotesView 删除事件参数为 id、函数收 Note 的类型不匹配。
- AI 笔记初版保存完整 locator，导致 `context_json` 超过阶段 4 E2E 的 420 字符断言；改为 `compactLocator` 后复跑 50/50。
- 工具条从 520px 调至 590px，避免“笔记”入口挤压 AI 四入口。
- 阅读历史/统计不在本版实现：PRD 第 6 节明确归入 v1.1+；若强行塞进 0.8.0，会引入新表/会话时长统计与 UI，超出笔记验收边界。

## 6. 已知限制

- 笔记搜索是前端包含匹配，未建 FTS5；大量笔记（万级）与分页未压测。
- 笔记导出、标签、双链、版本历史未做。
- AI 消息无“已保存为笔记”状态徽标，同一回答可重复保存。
- 真实 OpenAI 兼容 Provider 的 AI 回答存笔记未复验；本地模拟 Provider 已覆盖协议和内容构造。
- EPUB 只验证单章 CFI 跳回，多章/复杂固定版式的 CFI 稳定性未系统验证。
- 笔记删除后无回收站；确认弹窗已明确不可恢复。
- 笔记继承书籍标题快照；书籍元数据后续改名不会回写旧笔记书名。

## 7. 下一步

1. 阶段 6：测试样本扩充（扫描 PDF、GB18030、复杂 MD）、兼容性/异常/性能、控制台零错误、资源释放检查。
2. 打包：NSIS 安装包 + 绿色免安装版，干净 Windows 10/11 验证。
3. v1.1+：阅读历史/统计、笔记 FTS5 与导出、多 Provider、快捷键自定义。
4. 真实 Provider 复验：需要用户提供 Base URL、模型名与 Key；同时验证代理/企业网关/自签证书。
