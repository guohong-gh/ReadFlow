# Changelog

遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 结构，版本号在正式发布后使用语义化版本。

## [0.9.15] - 2026-12-22

### 修复

- **阅读页点击窗口关闭键无反应**：补齐 Tauri 窗口 `destroy` / `close` 权限；关闭拦截保存进度后若 `destroy` 失败会退回普通 `close`，并重置状态，避免 `preventDefault()` 后窗口一直无法关闭。
- **EPUB 连续滚动模式不生效**：修复 epub.js 默认 manager 未给舞台容器设置可滚动 `overflow` 的问题；切换分页/连续滚动时同步容器 overflow 并重新渲染，连续滚动模式下滚轮、上下方向键、翻页按钮（变为“向上/向下”）均可正常滚动，退出后重开仍保留所选模式与位置。
- 阅读页页脚新增「翻页 / 滚动」显式切换，EPUB 无需打开显示面板即可在分页与连续滚动之间切换；显示设置面板中的「翻页方式」保留。

## [0.9.14] - 2026-12-21

### 修复

- **封面丢失**：0.9.10 迁移数据根时只复制了 `covers/` 文件，数据库 `books.cover_path` 仍保留旧的 `%APPDATA%\com.readflow.app\covers\...` 绝对路径，而新数据根只允许读取当前 `data/covers/`，导致封面无法读取。
- 启动时新增封面路径修复：把数据库里存在的旧封面路径按文件名重新定位到当前数据根 `covers/` 下；找不到对应文件的旧路径不改动；不访问当前数据目录之外的文件。

## [0.9.13] - 2026-12-21

### 新增

- **应用内重启更新**：设置页「软件更新」改为「下载并更新」：下载安装包并校验通过后自动关闭 ReadFlow、以管理员权限静默运行 NSIS 安装包（`/S /UPDATE /R`），安装完成后自动重新启动新版本，不再需要手动点安装向导。
- 若下载完成但未成功拉起安装程序（例如取消了 UAC 授权），保留「重启并更新」按钮可重试；取消 UAC 时应用不会退出。

## [0.9.12] - 2026-12-21

### 修复

- **书库只以安装目录书库为唯一事实来源**：移除 v0.9.11 启动时从旧路径自动扫描/复制书籍副本的逻辑；启动校准只检查 `library.json` 指定的当前书库目录（默认 `<安装目录>\data\书库`）内是否存在文件，书库外旧路径一律不读取、不复制、不回退。
- **不再回退导入原文件或自动补建副本**：缺失检查只检查当前书库里的本地副本；副本不存在即标记缺失，不再读取原始导入路径，也不再在后台从原路径重建副本。
- **缺失记录不混入书架**：书库中没有实际文件的记录不再出现在「全部 / 未读 / 在读 / 已读 / 收藏 / 最近阅读」中，只在「只看缺失」筛选中保留以便重新定位；导入时若无法写入安装目录书库则直接导入失败，不再引用外部原文件。
- 修复缺失提示与存储位置说明仍显示“直接读取导入来源文件”的旧文案。

## [0.9.11] - 2026-12-21

### 修复

- **旧版书籍副本自动归位到当前书库**：启动时扫描数据库 `books.storage_path`，若仍指向旧安装目录、旧便携版目录（如 `release\ReadFlow_0.9.4_portable\books`）或当前书库之外的本地副本，自动复制到 `library.json` 指定的当前书库根（默认 `<安装目录>\data\书库`），SHA-256 校验通过后更新 `storage_path` / `storage_relpath` 并清除缺失标记。
- 归位采用 `.part` 临时文件 + 全文件 SHA-256 校验，不覆盖内容不同的同名目标文件（保留旧路径并跳过），不删除旧文件；重复启动幂等。
- 修复 `copy_file_verified` 对非数据库文件只校验长度的不足，统一校验复制前后 SHA-256。

## [0.9.10] - 2026-12-21

### 修复

- **数据根迁移到安装目录**：应用数据（数据库、设置、`library.json`、封面、下载文件、AI 文本缓存、更新安装包、安全副本、迁移日志与锁）统一存放在 `<安装目录>\data`，不再默认写入 `%APPDATA%\com.readflow.app`。
- **WebView2 缓存与日志不再占用 C 盘**：通过 Tauri 应用目录覆盖把 WebView2 数据目录（原 `%LOCALAPPDATA%\com.readflow.app\EBWebView`，约 307 MB）和日志目录一并迁到安装目录 `data` 下。
- **默认书库改到 `<安装目录>\data\书库`**：不再默认使用 C 盘“文档\ReadFlow\书库”；旧配置若仍指向旧默认文档书库，升级时会把书库文件复制到新书库并自动更新数据库路径。
- **首次启动自动迁移旧数据**：采用同级隐藏暂存目录完整复制、数据库 SHA-256 校验后再整体切换；旧 `%APPDATA%` 数据保持原样用于回滚，迁移失败自动回退旧目录保证书籍可读；旧 LocalAppData WebView2 缓存尽力清理以释放 C 盘空间。
- 安装目录不可写时（如默认 `C:\Program Files\ReadFlow` 普通权限）保持回退旧数据目录，避免程序无法启动；建议安装到可写的非系统盘目录（如 `F:\ReadFlow`）。

## [0.9.9] - 2026-12-21

### 修复

- 修复应用内“运行安装程序”失败（旧版报“无法启动更新安装程序”）：Windows 安装版按机器安装需要管理员权限，改为通过 `ShellExecuteW` 的 `runas` 动作启动安装包并触发 UAC 授权，不再因 `CreateProcess` 无法提权（os error 740）失败。
- 取消 UAC 或权限不足时给出明确的中文提示，不再只显示笼统的启动失败。
- 说明：v0.9.6 / v0.9.7 / v0.9.8 已安装版本内置的旧启动逻辑仍无法自动拉起安装包，需要手动运行一次新版安装包；安装 v0.9.9 后应用内更新可正常启动安装程序。

## [0.9.8] - 2026-12-21

### 新增

- **书库数据安全（Stage 1A）**：书库位置改为 `library.json` 单一来源，默认迁移到 `文档\ReadFlow\书库`；导入/迁移以 `.part` 临时文件 + SHA-256 校验；迁移采用两阶段提交，保留旧副本与数据库快照，支持中断后续跑、回滚与旧副本清理；跨进程文件锁保护迁移与书库会话，空间不足预检；安装版继续使用 `%APPDATA%\com.readflow.app` 数据目录（不再提供绿色版）。
- **从书架移除 / 彻底删除（Stage 1B）**：区分“从书架移除”（保留副本、进度、标注、笔记与 AI 对话，可撤销/恢复）与“彻底删除”（先记录待清理项并提交数据库事务，再删除副本与封面，启动时重试失败项）；设置页可管理已移除书籍和待清理文件；笔记在原书彻底删除后仍可查阅。
- **阅读器排版与交互**：EPUB 显示设置新增“分页 / 连续滚动”；支持滚轮翻页；统一阅读器快捷键（Space/方向键/PageUp/PageDown/Home/End、Ctrl+D 书签、Ctrl+G 跳转、Ctrl+加减号缩放、F11 等）并屏蔽 WebView2 冲突默认行为；EPUB 缩放/调整字号时保持阅读位置。
- **书架体验**：最近读过的书自动排在最前；缺失文件筛选与原因提示；顶部 Toast 支持撤销操作。

### 修复

- 修复 EPUB 在窗口缩放或调整字号后丢失当前阅读位置的问题。
- 修复退出阅读后重新进入进度回到第一章的问题；关闭窗口前先保存进度再关闭。
- 修复从未打开过的书被标记/显示为“在读”的问题，仅正文渲染成功后才记为在读。
- 修复 EPUB 无法用滚轮翻页、缺少连续滚动阅读模式的问题。
- 统一配置与数据库路径解析，修复数据目录与 `settings.json` 不一致风险。

### 验证

- `npm run check` / `pnpm check` 通过（ESLint、vue-tsc、cargo fmt、cargo clippy）。
- `cargo test` 通过（含跨进程锁、迁移、彻底删除事务与路径越界测试）。
- 隔离数据目录 E2E 验证：长章节 EPUB 翻页后返回书架再进入恢复到原位置，最近阅读书籍排到第一张卡片。

## [0.9.7] - 2026-12-17

### 新增

- **全书 AI 问答**（设置页「阅读助手」新增开关，默认关闭；证据预算 1000–16000 tokens，默认 4000）：
  - **本地检索层**：`bookPlainDoc.ts` 统一抽取 EPUB / PDF / TXT / Markdown 纯文本与章节/页码锚点，`qa/chunker.ts` 按约 450 字分块（上限 600、句级重叠 60，不跨段）；`qa/lexicalIndex.ts` 提供中英文分词、停用词过滤与 BM25（标题加权）；`qa/indexCache.ts` 将索引分片写入 `textcache/`（manifest 最后写入，校验损坏/哈希不符按未命中重建），`qa/qaCorpus.ts` 维护最多 4 本内存 LRU。
  - **扩检编排**：`qa/retriever.ts` 支持本章/全书范围、引号短语精确匹配高分补偿与同章邻块扩展；`qa/sufficiency.ts` 评估命中词覆盖与缺失点；`qa/qaOrchestrator.ts` 按「本章 → 全书 → 查询改写」逐级扩检，最多 2 轮扩检、最多 1 次改写、每次提问最多 2 次 LLM 调用，无证据时确定性声明未找到且不调用回答模型。
  - **基于证据的回答与引用**：`qa/groundedPrompt.ts` 按证据预算与总预算组装带编号证据的提示词（只保留最近历史并按预算裁剪），系统提示要求仅依据证据、用 `[n]` 标注并在不足时声明「全书中未找到直接依据」；`qa/citations.ts` 解析引用编号、忽略越界引用，引用原文为召回文本的逐字前缀（≤120 字），证据总数（含选中文段）最多 6 条。
  - **应用接入**：AI 面板支持全书问答阶段进度（建立索引 / 本章检索 / 全书检索 / 改写扩检）、取消、引用芯片（章节/页码）与回答存笔记时附带引用原文；点击引用经 `qa/citationJump.ts` 按锚点（href / 页码 / 章节名，字段不一致不回退）选择唯一命中、多候选弹出选择、无精确命中提示引用失效；删书时清理内存语料、索引与 textcache。
  - **隐私边界**：默认关闭；首次开启保存时二次确认。开启后仅发送问题、检索命中的原文片段与对话历史；需要改写扩检时额外发送问题、已命中章节标题与未覆盖词，不发送正文段落。旧有解释/翻译/总结与关闭状态行为不变；无数据库迁移、无 Rust 命令改动，`context_json` 仅追加可选 `citations` / `retrieval` 字段。
  - **兼容与缓存**：EPUB 全文缓存补充章节标题（旧缓存命中时补读目录并回写）；`crossBookLocate` 复用统一的整书纯文本抽取。

### 修复

- 引用跳转锚点校验：`href` 或页码双方都存在但不等时直接判定不匹配，不再回退到章节名，避免同名章节误跳。
- 全书问答证据数量：选中文本置顶时仍遵守最多 6 条证据/引用上限（此前可为 7 条）。

### 验证

- `node scripts/check-qa-dialogue.mjs` 27/27、`node scripts/check-qa-retrieval.mjs` 20/20、`node scripts/check-text-locate.mjs` 38/38 通过。
- 变异测试：临时去掉 `planCitationJump` 的精确命中过滤后 `check-qa-dialogue.mjs` 按预期失败（26/27），还原后复跑通过。
- `pnpm typecheck`、`pnpm lint`、`pnpm build` 通过；构建仅保留 `bookPlainDoc.ts` 动态导入同时被静态导入的 `INEFFECTIVE_DYNAMIC_IMPORT` 提示。
- 尚未执行真实 Tauri 应用内 E2E：真实 EPUB/PDF 整书抽取与旧缓存标题回填、真实 DeepSeek 请求、引用跳转高亮/多候选弹窗、首次开启隐私确认仍需在发布包中人工冒烟确认。

## [0.9.6] - 2026-12-16

### 新增

- **电子书下载中心**（侧栏「下载」页）：在 ReadFlow 界面内直接搜索并下载电子书，完成后自动走现有导入管线进入书架（重复书跳过并提示）。
  - 内置公开书源「古腾堡计划（Project Gutenberg）」：Rust 侧搜索（`https://www.gutenberg.org/ebooks/search/`）并下载 EPUB（依次尝试 `epub3.images`、`epub.images`）或 TXT 回退；远程封面经 Rust 代理转 data URL 以适配 CSP。
  - **书源管理**（`SourceManagerModal.vue`）：内置源只读，自定义书源以 JSON 规则保存在 `settings.json` 的 `downloadSources`（`downloadSourceId` 记住上次选择），提供文件源与章节源两份模板、保存前校验、编辑与删除。规则字段：`name`、`mode`（`file` | `chapters`）、`headers`、`search{url,items,fields{title,author,cover,id,ext,downloadUrl},hasMore}`、`download{url,ext}`、`chapters{url,items,fields{id,title}}`、`content{url,text,html}`；支持点号/下标/带引号键（如 `formats["text/plain; charset=utf-8"]`）、数组隐式下钻与 `{query}`/`{page}`/`{id}`/`{title}`/`{author}`/`{ext}`/`{downloadUrl}`/`{chapterId}`/`{chapterTitle}`/`{index}` URL 模板。
  - **章节型书源**：搜索 → 目录 → 并发 4 逐章抓取（单章 60ms 间隔、失败重试 1 次）→ 去标签/实体解码 → 拼装 TXT（`第N章 …` 标题规范化以被 TXT 阅读器识别为目录），写入 `<app_data_dir>/downloads/` 后导入并清理临时文件。
  - 后端 `src-tauri/src/download.rs`：新增命令 `download_search` / `download_start` / `download_cancel` / `download_cleanup` / `download_fetch_cover` 与事件 `download://progress`；限制文件 256MB、拼装 TXT 28MB、单章 2MB、封面 2MB、JSON 8MB、HTML 4MB、结果 50 条、章节 3000 章；复用现有 `reqwest`/`futures-util`/`tokio`，无新增依赖与数据库迁移。
  - 纯函数回归 `scripts/check-download-source.mjs`（8 项）、后端单测 10 项（含 1 个 ignored 真实网络测试 `live_gutenberg_search_and_download`）、E2E `scripts/e2e-phase10.mjs`。
  - 不内置番茄小说等需登录/反爬（正文私有字体混淆）的站点，也不集成 `POf-L/Fanqie-novel-Downloader`（仅 Release 分发、源码仓库不公开、无 CLI/API）；此类平台需自备可用接口以章节型自填书源接入。

### 验证

- `cargo test --lib` 34 项通过（含下载模块 10 项，1 项 ignored 真实网络测试单独运行通过）；`cargo clippy --all-targets -- -D warnings`、`cargo fmt --check` 通过；`pnpm lint`、`pnpm typecheck`、`pnpm build` 通过；`node scripts/check-download-source.mjs` 8/8 通过。
- 隔离 E2E `scripts/e2e-phase10.mjs` 19/19 通过：古腾堡真实搜索（alice）并下载 EPUB 入库、自定义章节书源（本地 127.0.0.1 模拟接口）搜索 → 逐章抓取 → 拼装 TXT 入库 → 阅读器目录识别 3 章并跳转、非法书源报错、临时下载文件清理、控制台零 error；真实数据库未变化。

## [0.9.5] - 2026-12-16

### 新增

- 导入即复制副本：书复制到**软件安装目录的 `books\`**（绿色版为 `ReadFlow.exe` 同级，开发模式为仓库根），文件名 `书名 [短 ID].ext`；阅读、缺失检查、删除都以副本为准，原文件移动或删除后仍可阅读。安装目录不可写时回退到 `%APPDATA%\com.readflow.app\books\` 并在导入结果提示；`READFLOW_BOOKS_DIR` 可指定其它盘。
- 迁移 v3 新增 `books.storage_path`；升级后首次打开书架会为没有副本的旧书后台补建，设置页「数据」显示当前副本目录与位置。
- 新增 Rust 命令 `book_copy` / `book_copy_delete` / `book_dir_info`，删除只允许 `books\` 内文件（越界返回 `FORBIDDEN`）。
- 持久化运行日志：JSON Lines 写入 `%LOCALAPPDATA%\com.readflow.app\logs\readflow.log`，2 MB 滚动保留 3 份；前端未捕获异常、Vue 错误和阅读器打开失败落盘，Key/token 字段脱敏。
- PDF 按需读取：新增 `book_read_range` 与 `PDFDataRangeTransport`，打开和封面提取只读取需要的字节区间，单次上限 64MB。
- 阅读页新增**文本定位（P0）**：工具栏「定位」（`MapPin`）或 `Ctrl/Cmd+F` 打开面板，粘贴在别处看到的原文即可在本书内找到并跳转，命中处闪烁高亮 1.2s；支持全书/本章切换，并可直接输入 `第12章`、`42%`、`p.120` 跳转。
  - 新增 `src/services/textLocate.ts`：NFKC + 去零宽 + 空白归一 + 连字符断词 + 引号/破折号归一，并保留「归一化字符 → 原文码元」映射；三轮匹配（整段精确 → 分片 ≥10 字 → 命中点 ±300 字 LCS 近似 ≥0.6）+ 打分合并 Top5，无命中回退 3 条最相近段落。
  - 引擎新增可选 `locateText` / `locatePercent` / `flash`：TXT/Markdown 用块偏移 `offset:N`，EPUB 用 `cfiFromRange` 得到 CFI（失败回退章节 href），PDF 落到 `page:N`；PDF 无文字层返回 `UNSUPPORTED_NO_TEXT_LAYER`。
  - 纯本地计算，不写标注、不改书、不联网、不新增依赖与数据库迁移。
- 文本定位 **P1**：
  - PDF 命中处**矩形闪烁**：按页内文本 item 归一化坐标裁剪命中区间并合并同行相邻块，`.reader-pdf-locate-flash` 画在既有高亮层上，约 1.2s 后移除，不写标注、不落库。
  - 首次建索引**进度条**：`LocateOptions.onProgress(done, total)`（PDF 按页、EPUB 按章），面板显示 `role="progressbar"` 进度与 `done / total` 文案，完成或取消即清除。
  - **文本缓存落盘**：PDF 页文本 + item 坐标、EPUB 分章纯文本写入 `%APPDATA%\<id>\textcache\`（`app_data_dir/textcache/`，与 `covers/` 同级，不纳入备份）；缓存键 `${format}-v1-${bookId}-${contentHash 前 12 位}`，二次定位直接复用、不重写；损坏或缺失按未命中重建。新增 Rust 命令 `textcache_read` / `textcache_write` / `textcache_delete`（key 走 `sanitize_id` 白名单，单文件上限 64MB，先写临时文件再改名）；设计稿「无 Rust 新命令」只对 P0 成立，P1 缓存落盘需独立命令。
  - **定位历史**：迁移 v4 新增 `locate_history` 表（按书保存最近 5 条，同输入去重后插入并裁剪；删书时 `delete_book_record_tx` 显式清理）；面板空闲态显示「最近定位」，点击一条即填回输入重新定位，历史按书隔离。
  - **剪贴板自动填入**：`looksLikeProse` 纯函数过滤链接/JSON/HTML/短词后，面板打开且输入为空时读取剪贴板填入并提示「已从剪贴板自动填入」；读取被拒绝静默跳过。
- 文本定位 **P2**：
  - **繁简/异体字映射**：新增 `src/services/hanzi.ts`，内置从 OpenCC 官方 `TSCharacters.txt`（Apache-2.0）筛选的 3221 条单字繁/异体→简映射，接入 `normalizeWithMap`（保持原文偏移回指）；无新增依赖、不联网，繁体查询可命中简体原文。
  - **跨书定位**：面板范围增加「书库」（书库其他书，自动排除当前书；只接受原文匹配，输入章节/百分比/页码会明确提示切回全书/本章）。新增 `src/services/crossBookLocate.ts` 与 `extractEpubBookText` / `extractPdfBookText`：TXT/MD 直接读文本、EPUB 不挂 DOM 抽纯文本、PDF 复用 `assemblePageText` 与 textcache，内存 LRU 最多 6 本、不写数据库；超限逐本跳过并汇总提示（TXT/MD 32MB、EPUB 256MB、PDF 512MB；PDF 256–512MB 因整书读取上限提示改书内定位）。候选显示书名，点击路由到 `/read/:id?locate=…` 打开目标书并自动定位闪烁。
  - **AI 辅助大意定位**：新增 `src/services/locateAi.ts` 与 `parseLocateKeywords`；面板开关默认关闭且每次打开重置，勾选后复用现有 AI 设置/SSE 把用户输入的**大意描述（≤1000 字）**转成最多 5 个关键词，再按当前范围在本机匹配（书库范围复用跨书检索）。**隐私边界**：现有 AI 为云端 DeepSeek/自定义服务，仅发送用户输入的大意描述，不发送书名、作者、书籍正文或阅读位置；书籍内容不出本机。无 Key/无关键词/取消分别给出明确错误码与文案。
- 文本定位 **P3**：
  - **定位结果复制/导出**：新增 `src/services/locateExport.ts` 生成 Markdown 报告（书籍、查询、范围、时间、AI 关键词、跳过说明、候选与近似段落），面板结果区提供「复制结果」与「导出 .md」；导出经系统保存对话框 + 新增 Rust 命令 `text_export_write(path, content)`（`src-tauri/src/text_export.rs`，仅允许 `.md/.markdown/.txt`、≤2MB、父目录不存在自动创建）。
  - **扫描版 PDF 提示**：无文字层时明确提示「该 PDF 没有文字层（扫描版），暂不支持文本定位。可先用外部 OCR 工具生成带文字层的 PDF 后再试。」；跨书跳过原因同步建议先 OCR。
  - **跨书检索进度细化与取消**：进度条下方显示当前书名与按章/按页读取进度（`onDetail` 80ms 节流），每本书之间用 `setTimeout(0)` 让出主线程；面板新增「取消」按钮，取消即提示「已取消本次定位。」并清空进度；`extractEpubBookText` / `extractPdfBookText` 支持 `signal` 中止，逐章/逐页检查后提前退出且不写文本缓存；面板每次打开重置范围与 AI 辅助开关。
  - **单本建索引进度与取消**：`LocateOptions` 新增 `onDetail` / `signal`，PDF 逐页、EPUB 逐章显示当前读取位置并每 8 页/8 章让出主线程；单本首次建索引可点「取消」中止，`buildBookText` 与 PDF 页循环检查 `signal`，取消后抛 `LOCATE_ABORTED` 且不写文本缓存。
- 应用内更新 **（GitHub Releases，手动检查）**：
  - 设置页新增「软件更新」：默认更新源为 `guohong-gh/ReadFlow`，也可改填 GitHub 公开仓库 `owner/repo`（支持粘贴完整 GitHub 链接，保存到 `settings.json` 的 `updateRepo`），点击「检查更新」由 Rust `update_check` 请求 `api.github.com/repos/{repo}/releases/latest`，比较当前版本与最新正式版 tag，展示发布日期、更新说明、安装包名称/大小与是否提供 SHA-256，并可「打开发布页」。
  - 「下载安装包」由 Rust `update_download` 流式下载到 `%APPDATA%\com.readflow.app\updates\`，通过 `update://progress` 事件显示进度与百分比；下载地址只允许 HTTPS `github.com/{repo}/releases/download/...`，重定向仅允许 GitHub 相关域名，文件名只接受 `.exe/.msi`，上限 512MB；若 Release 资产提供 `sha256:` digest 则下载后校验通过才落盘，否则提示未提供校验值。
  - 下载完成后经确认调用 `update_open_installer` 启动更新目录内的安装包（仅允许 `updates/` 内的 `.exe/.msi`）；不做静默后台自动更新，也不校验代码签名（NSIS 安装包仍可能触发 SmartScreen 未知发布者提示）。
  - 复用现有 `reqwest` / `futures-util` / `sha2`，未新增前端或 Rust 依赖、未改数据库迁移与版本号。

### 变更

- `ReaderView.vue` 完成标注、AI 会话、引擎生命周期与面板协调拆分，1,329 行降至 728 行；行为由 phase1/4/5/6 回归覆盖。
- EPUB 全量读取上限调整为 256MB，TXT/Markdown 维持 32MB；超限文件在导入检查阶段提前拒绝。
- AI Base URL 远程地址强制 HTTPS；仅本机、回环与私网地址允许 HTTP。
- 删除未使用的 `reading_sessions` 表；迁移 v2 清理旧库，删除书籍时不再执行无效清理。
- 文本定位的百分比与页脚同一口径：TXT 按滚动比例（候选百分比也按命中块在滚动高度中的位置估算），EPUB 优先位置表，PDF 按页码，跳转后页脚数值与 toast 一致。
- 迁移 v4 新增 `locate_history` 表；`app_data_dir/textcache/` 为纯缓存目录，不纳入备份，恢复后按需重建；`db_ops::delete_book_record_tx` 删书时同步清理定位历史。
- 跨书跳转时 `App.vue` 的阅读页容器按 `bookId` 重新挂载，避免同一 ReaderView 实例残留上一本书引擎；`textCacheKey` 抽到 `src/services/textCache.ts` 供阅读页与跨书检索共用；`tsconfig.json` 开启 `allowImportingTsExtensions` 以支持 `textLocate.ts` 相对导入 `./hanzi.ts`（Node 算法脚本直接导入 TS）。

### 验证

- 发布：GitHub Release `v0.9.5` 上传 `ReadFlow_0.9.5_x64-setup.exe`（7,919,947 B，SHA-256 `b5bdd9b05b3e3130d83eb5ba9e164618394bb608e2f61ebddf677b468a97ff27`）；已核对 GitHub API `releases/latest` 返回 `tag_name=v0.9.5`、资产 `digest=sha256:…` 与本地构建一致。
- `pnpm check`（ESLint + vue-tsc + cargo fmt + clippy -D warnings）通过；`node scripts/check-text-locate.mjs` 38/38 通过（含剪贴板正文判定、繁简映射与偏移回指、繁简互查命中、`parseLocateKeywords` 多格式/去重/无效输入）；`node scripts/check-locate-export.mjs` 5/5 通过（时间格式、书名清洗、默认文件名、Markdown 报告内容、无候选兜底）；`node scripts/check-update.mjs` 6/6 通过（默认更新源、GitHub 仓库链接规范化、非法仓库拒绝、安装包大小格式化、Release 时间解析、更新说明兜底与截断）；`cargo test` 24 项通过（含 `locate_history` 删书清理、`textcache` key 白名单/上限断言、`text_export_write` 3 项与更新模块 5 项：仓库校验、版本比较、安装包选择与 digest 解析、下载 URL/文件名校验、Release 解析）。
- `scripts/e2e-phase9.mjs`（隔离库）50/50 通过：P0 的工具栏/Ctrl+F 聚焦、Esc、全角半角与标点差异命中、只浏览候选不改进度、TXT mark 闪烁并自动移除、8 字短句 5 条候选、`第2章`/`42%`/`p.3` 跳转、无结果兜底、EPUB CFI 跳章与临时高亮、扫描 PDF 提示、控制台零 error；P1 的定位历史倒序与点击跳转、历史按书隔离、剪贴板自动填入并提示、EPUB 首次建索引出现进度条、EPUB/PDF 文本缓存落盘到 `textcache/` 且结构有效、EPUB 重开复用缓存不重写、PDF 命中矩形闪烁块落在页内并在约 1.2s 后移除；大样本补充：100 页 PDF 首次定位约 0.6s（逐页进度 100）、缓存 100 页含坐标完整落盘、重开复用缓存约 0.33s 且不重写，长章节 EPUB（单章约 6 万字）约 0.27s 命中并出现进度；P2 新增书库范围与 AI 默认关闭、繁体查询命中简体原文、书库范围输入百分比提示、书库命中其他书显示书名并跳转目标书自动定位、AI 提示仅发送大意且无 Key 时报错不崩溃；P3 新增跨书单本读取进度与取消、单本建索引取消不写缓存、扫描 PDF 提示含 OCR、候选复制 Markdown 结果与导出按钮；更新设置页入口、仓库格式校验与 GitHub 链接规范化（不联网调用）。
- 回归：`e2e-phase4.mjs`（TXT/Markdown）57/57 通过；真实数据库未变化（隔离入口前后校验）。
- 未验证：500 页 PDF 与 300 章 EPUB 的首次建索引耗时（已用 100 页 PDF / 6 万字单章样本验证量级，可自造 500 页 / 300 章样本复现）；64MB 缓存上限的实际写入拦截（仅有常量与单测）；真实系统剪贴板权限弹窗下的自动填入（E2E 用页面内 stub `navigator.clipboard.readText` 验证逻辑分支）；真实 AI Key 下的大意→关键词→定位成功链路（隔离 E2E 仅验证默认关闭、隐私提示与无 Key 报错，需在设置页配置可用 Key 后手工或连网复验）；PDF 256–512MB 跨书检索（受 `book_read_file` 256MB 上限限制，已明确提示改书内定位，未造超大样本验证）；真实系统保存对话框下的定位结果导出（E2E 只验证按钮与复制，`text_export_write` 由 Rust 单测覆盖）；真实 GitHub 公开仓库的 `update_check` / `update_download` / 安装包启动全链路（需用户配置实际仓库并联网；当前由 Rust 单测覆盖解析、版本比较、资产选择、URL 与 SHA-256 校验逻辑，前端 E2E 覆盖设置页与仓库格式校验）；GitHub Release 未提供 `digest` 时的完整性确认与真实 NSIS 覆盖安装（未签名包仍会触发 SmartScreen）；`pnpm check` 不含上述 e2e，需单独运行。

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
