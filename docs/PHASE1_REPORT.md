# 阶段 1 交付报告：基础设施与书架

日期：2026-12-14
版本：ReadFlow 0.2.0
状态：阶段 1 当时已完成；后续阶段 2（EPUB 阅读器）已交付，见 [`PHASE2_REPORT.md`](PHASE2_REPORT.md)。

## 1. 阶段目标

建立正式 Tauri 工程与数据层，完成四格式书籍导入和可用的书架：网格/列表、搜索筛选、分类、收藏与阅读状态、最近阅读、缺失检测与重定位、删除记录、空/错/加载状态，并为阅读器预留路由、主题与正文排版 token。

## 2. 完成结论

| 模块 | 完成度 | 说明 |
|---|---|---|
| 工程与构建 | 完成 | Tauri 2 + Vue 3 + TS；`pnpm build`、`cargo check`、`clippy -D warnings` 均通过 |
| 数据库 | 完成 | SQLite v1 八张业务表 + 索引；WAL 实测；真实迁移成功 |
| 书籍导入 | 完成 | EPUB / PDF / TXT / Markdown；选择器与拖拽；哈希去重；封面；元数据回退 |
| 书架 | 完成 | 网格/列表、搜索、状态筛选、分类、收藏、详情抽屉、卡片菜单、最近阅读 |
| 文件生命周期 | 完成 | 缺失标记、同哈希重定位、异哈希二次确认后关联、删除记录不删原文件 |
| 主题与布局 | 完成 | 明亮 / 暗色 / 暖色；1280×720、1440×900、1920×1080 无横向溢出 |
| 持久化 | 完成 | 书籍、状态、收藏、分类、封面、主题跨进程保留 |
| 自动化验收 | 完成 | E2E 36/36、UI 11/11、持久化 6/6、生产资源版启动检查通过 |
| 原生对话框/OS 拖拽自动化 | 未完成 | 导入管线由 DEV-only hook 覆盖，按钮与拖拽事件代码存在但未自动点击系统窗口 |

## 3. 已实现内容

### 3.1 工程与基础设施

- 正式工程 `src/` + `src-tauri/`，identifier `com.readflow.app`，窗口 1280×860、最小 960×640。
- Vue Router 五个路由：`/`、`/recent`、`/categories/:id`、`/notes`、`/settings`；未知路径回退书架。
- Pinia 两个 store：`library`（书籍、分类、筛选、搜索、视图、统计）与 `ui`（主题、详情抽屉、Toast、Promise 化确认弹窗）。
- Tailwind 4 + 手写设计 token；Lucide 图标；窗口尺寸持久化。
- 设置使用 `plugin-store` 写入 `settings.json`。

### 3.2 数据库与 Rust 命令

- 迁移 v1 一次创建 `categories / books / reading_progress / reading_sessions / annotations / notes / ai_conversations / ai_messages` 与索引；`INIT_SCHEMA` 多语句整段执行已验证。
- Rust 命令：
  - `book_inspect`：扩展名 + 魔数校验、流式 SHA-256、size/mtime、TXT/MD 前 16KB 编码探测。
  - `book_read_file`：`tauri::ipc::Response` 返回原始字节。
  - `cover_save` / `cover_read` / `cover_delete`：封面限定在 `app_data_dir/covers`，拒绝目录外路径，data URL 与文件互转。
- 删除顺序：AI 消息 → AI 会话 → 标注 → 进度 → 阅读会话 → 笔记置空 `book_id` 并保留书名快照 → books；封面单独删除；原电子书不动。

### 3.3 导入

- 格式识别不只看扩展名：EPUB/PDF 校验魔数，避免伪装文件。
- SHA-256 去重；同路径唯一；重复导入返回 `DUPLICATE_BOOK` 分类结果。
- EPUB：epub.js 读标题/作者/封面；`book.opened` 后再延迟销毁，封面转 640px PNG。
- PDF：PDF.js `getMetadata` + 首页 480px JPEG；任务正确 `destroy()`。
- Markdown：首个 H1；TXT：文件名；解析失败回退文件名并记录 warning。
- 原子性：先生成书籍 ID、保存封面，再以单行 insert 写 books；插入失败删除封面，避免“有记录无封面”。

### 3.4 书架与交互

- 侧栏：书架、最近阅读、阅读笔记、设置、分类列表与新建分类。
- 顶栏：搜索、状态筛选、刷新、网格/列表切换、导入。
- 书籍卡片：封面/格式占位、标题、作者、状态、收藏标记、卡片菜单（收藏、移动分类、标记已读/未读、移除）。
- 详情抽屉：封面、状态、分类、文件路径与复制/打开目录、格式/大小/添加时间/最后阅读/哈希、重定位、移除。
- 确认弹窗明确说明“原始电子书文件不会被删除”；移除后原文件仍在，可重新导入。
- 空状态、错误状态、骨架、拖拽遮罩、Toast。
- 最近阅读与笔记页只展示真实空状态，不做假数据占位。

## 4. 关键设计决策

1. **引用原文件，不复制**：尊重用户磁盘与文件组织；去重与完整性靠哈希，不靠副本。
2. **封面走 IPC data URL**：不配置 `asset://` 权限，避免扩大文件访问面；封面只允许应用数据目录。
3. **删除按显式顺序**：`tauri-plugin-sql` 未暴露事务 API，不依赖外键级联；笔记保留为独立资产。
4. **元数据在前端引擎解析**：Rust 不引入 EPUB/PDF 解析依赖；inspect 只负责安全、哈希、编码。
5. **DEV-only hook**：`window.__readflowDev` 仅在 Vite DEV 注入，生产构建不存在，用于可重复验收。

## 5. 文件清单（主要）

| 类别 | 文件 |
|---|---|
| 根配置 | `package.json`、`vite.config.ts`、`tsconfig.json`、`index.html`、`README.md`、`CHANGELOG.md` |
| 前端入口 | `src/main.ts`、`App.vue`、`router/index.ts`、`types/index.ts`、`devHook.ts` |
| 样式 | `src/styles/main.css`（设计 token、布局、组件、状态、动效） |
| 数据 | `src/database/db.ts`、`repositories/books.ts` |
| 服务 | `services/importService.ts`、`libraryService.ts`、`metadata.ts`、`settingsService.ts`、`errors.ts` |
| 状态 | `stores/library.ts`、`stores/ui.ts` |
| 组合式 | `composables/useCover.ts`、`useBookActions.ts`、`useImportPicker.ts` |
| 组件 | 16 个 `.vue`：侧栏、顶栏、卡片、网格、列表、抽屉、菜单、分类弹窗、确认、Toast、空状态、导入按钮、最近条目等 |
| 视图 | `LibraryView`、`RecentView`、`CategoriesView`、`NotesView`、`SettingsView` |
| Rust | `src-tauri/src/lib.rs`、`books.rs`、`db.rs`、`error.rs`、`main.rs`、`capabilities/default.json`、`tauri.conf.json` |
| 测试 | `scripts/e2e-phase1.mjs`、`ui-actions.mjs`、`check-persistence.mjs`、`check-prod.mjs`、`capture-states.mjs`、`make-epub-cover.py` |
| 样本 | `testdata/` 四格式样本 + 封面源图 + README |
| 文档 | `docs/` 九件套更新 + 本报告 |
| 截图 | `artifacts/phase1/` 23 张（初始、书架、详情、确认、暗色、三分辨率、缺失、分类、菜单、生产版、最终态） |

## 6. 验证结果

| 验证 | 命令/方式 | 结果 |
|---|---|---|
| 前端类型检查与构建 | `pnpm build`（vue-tsc + vite） | 通过；1896 模块，主 JS 194.25KB / gzip 68.23KB |
| Rust 编译 | `cargo check` | 通过 |
| Rust 格式化 | `cargo fmt --all -- --check` | 通过 |
| Rust 严格告警 | `cargo clippy --all-targets -- -D warnings` | 0 warning |
| 端到端 | `node scripts/e2e-phase1.mjs`（0.2.0，干净库） | **36/36** |
| 菜单与分类 UI | `node scripts/ui-actions.mjs` | **11/11** |
| 跨进程持久化 | 关闭进程后重启，`check-persistence.mjs` | **6/6**；4 本书、reading、favorite、分类、封面路径保留；封面 naturalWidth 600/480 |
| 生产资源内嵌 | `pnpm tauri build --debug --no-bundle` + 运行 exe | 通过；最终构建 32.30s；`http://tauri.localhost/`；`__readflowDev=false`；4 卡片、2 封面；console 0 error |
| 分辨率 | 1280×720 / 1440×900 / 1920×1080 | 无横向溢出 |

证据：`artifacts/phase1/`；构建日志见终端记录。未执行项已在第 7 节列出。

## 7. 遗留问题与未验证

| 项 | 状态 | 影响/计划 |
|---|---|---|
| 原生文件选择对话框、真实 OS 拖拽 | 未自动化 | 导入管线已由 hook 覆盖；阶段 2 前可手动点一次确认，不阻塞 |
| ESLint | 未配置 | 当前质量链为 vue-tsc + clippy + 真实运行；可在阶段 2 前补 |
| 大文件/超大书籍性能 | 未验证 | EPUB/PDF/TXT 阅读阶段压测 |
| Win10 兼容、安装包、签名 | 未验证 | 阶段 6 |
| identifier 以 `.app` 结尾 | 已知警告 | Windows 无影响；macOS 打包前需改并迁移数据目录 |
| 删除/导入的多表事务 | 部分原子 | plugin-sql 无事务 API；已用单行插入 + 失败补偿 + 显式删除顺序，崩溃极端场景仍可能留下孤立封面 |
| 最近阅读/笔记页 | 按计划为空状态 | 阶段 2/5 接入真实数据 |
| Git 仓库 | 未初始化 | 按项目现状保留；需要版本管理时可初始化 |

## 8. 与阶段计划的偏差

- UUID 设计原为 v7，实际使用前端 `crypto.randomUUID()`（v4）；主键不参与排序，影响可忽略。
- 设计中的“事务”改为“单语句原子 + 显式顺序 + 失败补偿”。
- 主题实际为明亮/暗色/暖色三套，无“跟随系统”；暖色在阶段 1 已落地，不再是阅读器阶段预留。
- 新增 `cover_read` / `cover_delete` 两个命令，设计文档已同步。
- 元数据不在 `book_inspect` 返回，由前端 EPUB/PDF 引擎解析。

## 9. 下一阶段建议（阶段 2：EPUB 阅读器）

建议范围：

1. 建立 `ReaderEngine` 接口与 `EpubEngine`，打通打开、目录、章节跳转、上一页/下一页、滚动/分页模式、字号/行距、主题适配。
2. 阅读位置读取与恢复（CFI + 百分比），先落 `reading_progress`，不做标注。
3. 文本选择事件与选区数据模型验证，为阶段 3 标注打基础；本阶段不实现高亮持久化。
4. 阅读器路由与返回书架、最近阅读真实数据、键盘快捷键（翻页、Esc 退出）。
5. 阅读器性能与 iframe 交互专项验证（WebView2 下选择、滚动、CFI 稳定性）。

建议先确认三件事：

- 是否现在处理 identifier `.app` 警告（会改数据目录，需要迁移测试数据）。
- 是否在阶段 2 前补 ESLint。
- 阶段 2 是否按上述范围启动；确认后我再进入实现，不提前写 PDF/TXT/MD。
