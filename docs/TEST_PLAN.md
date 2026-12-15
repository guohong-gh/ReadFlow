# ReadFlow 测试计划

版本：v1.8（开发计划阶段 6 测试与发布准备后）
原则：真实运行、真实样本、真实证据；不以“编译通过”代替功能验收；不以删除测试换取绿灯。

## 1. 质量门槛（每个模块必须满足）

1. `vue-tsc --noEmit` 零错误；`vite build` 成功。
2. `cargo clippy -- -D warnings` 零警告（允许明确标注的 `allow`）。
3. 相关单元/集成测试全部通过，无 `skip`、无 `only`。
4. 运行目标页面：控制台零 error；关闭页面后无未释放的 worker/定时器/监听器。
5. 异常路径有 UI 反馈：文件缺失、解析失败、网络失败、写库失败。
6. 本模块验收用例全部通过并留存证据（截图/日志/报告路径）。

## 2. 测试分层

| 层 | 工具 | 覆盖 |
|---|---|---|
| 单元测试 | Vitest（前端纯函数）、cargo test（Rust） | locator 序列化、上下文裁剪、编码探测、分块索引、备份 manifest |
| 组件测试 | Vitest + @vue/test-utils（尚未引入） | 目录树、工具栏、进度保存触发、空/错状态 |
| 集成测试 | Tauri 命令级（Rust 集成测试 + 前端调用脚本） | SQLite 事务、迁移、书籍导入/重定位、txt 分块、keyring |
| E2E | 阶段 1：Playwright 经 WebView2 CDP 连真实窗口；`tauri-driver` 阶段 2 评估 | 导入 → 重启恢复 → 标注 → AI |
| 人工验收 | 检查清单 + 截图 | 排版、交互手感、暗色、纯净模式、性能体感 |

> E2E 说明：Windows 上 tauri-driver 依赖与 WebView2 版本匹配的 msedgedriver；本阶段继续使用已验证的 CDP 方案，未引入 tauri-driver。阶段 1/2 均以 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222` 启动开发版，Playwright `chromium.connectOverCDP` 连接真实 WebView2 页面；仅 DEV 构建暴露 `window.__readflowDev`。阶段 2 的进度重置与断言也通过该 hook 执行，生产版检查不依赖 hook。

## 3. 测试样本库

存放 `testdata/`（不提交版权书籍；仅公共领域或自建样本）。阶段 1 建立索引 `testdata/README.md`。

### 3.1 EPUB（至少 5 本）

| 编号 | 特征 | 验证点 |
|---|---|---|
| E1 | 普通中文小说，10 章 | 基础渲染、目录、进度 |
| E2 | 多级目录（3 层） | 目录树、章节跳转 |
| E3 | 含图片与封面 | 封面提取、图片缩放 |
| E4 | 复杂中文排版（标点、竖排/注释） | 字体、行高、标点挤压 |
| E5 | 大量章节（100+）/ 单章超长 | locations 生成性能、内存 |

### 3.2 PDF（至少 5 份）

| 编号 | 特征 | 验证点 |
|---|---|---|
| P1 | 文本型单栏 10 页 | 渲染、文本层、选择 |
| P2 | 双栏论文 | 文本顺序、选择准确性 |
| P3 | 含表格 | 缩放与文本提取 |
| P4 | 100+ 页 / 20MB+ | 首屏、滚动、内存 |
| P5 | 扫描版（无文本层） | 明确提示、禁止假搜索 |

### 3.3 TXT（至少 4 份）

UTF-8（中文）、UTF-16LE、GB18030、50MB 超大文件。验证编码、段落、分块、偏移、搜索。当前已建 UTF-8 10 章与 GBK 10 章各 1 份；UTF-16LE 与 50MB 未验证。

### 3.4 Markdown（至少 4 份）

标题层级、表格、代码块（含长行）、图片与嵌套列表。验证渲染、目录锚点、搜索、跳转。当前已建基础样本与 8 章阅读样本各 1 份；图片、嵌套列表、超长代码行未验证。

## 4. 功能测试矩阵

格式列：E=EPUB，P=PDF，T=TXT，M=Markdown；“必测”= 所有格式都执行。

| # | 场景 | E | P | T | M | 判定 |
|---|---|---|---|---|---|---|
| 1 | 导入（含拖拽） | ✓ | ✓ | ✓ | ✓ | 元数据正确、哈希去重、事务无残留 |
| 2 | 打开首屏 | ✓ | ✓ | ✓ | ✓ | 无白屏；首屏时间达标 |
| 3 | 关闭重开 | ✓ | ✓ | ✓ | ✓ | 位置恢复到同一段落/页 |
| 4 | 目录跳转 | ✓ | ✓ | — | ✓ | 目标章节/页码准确 |
| 5 | 全文搜索 | ✓ | ✓ | ✓ | ✓ | 结果可跳转；无结果有提示 |
| 6 | 文本选择 | ✓ | ✓ | ✓ | ✓ | 选区文本与原文一致；跨段落可选 |
| 7 | 高亮 | ✓ | ✓ | ✓ | ✓ | 重排后位置正确；颜色可改 |
| 8 | 批注/书签 | ✓ | ✓ | ✓ | ✓ | 编辑/删除生效；列表跳转准确 |
| 9 | 字号/行距变化 | ✓ | ✓ | ✓ | ✓ | 位置不漂移超过 1 段 |
| 10 | 窗口尺寸变化 | ✓ | ✓ | ✓ | ✓ | 位置保持；无横向滚动 |
| 11 | 纯净模式 | ✓ | ✓ | ✓ | ✓ | 可进入/退出；快捷键有效 |
| 12 | 暗色/暖色 | ✓ | ✓ | ✓ | ✓ | 无硬编码浅色；对比度达标 |
| 13 | 文件移动 | ✓ | ✓ | ✓ | ✓ | 缺失标记；重定位成功 |
| 14 | 重复导入 | ✓ | ✓ | ✓ | ✓ | 明确提示，不产生重复记录 |
| 15 | 删除记录 | ✓ | ✓ | ✓ | ✓ | 原文件不动；关联数据按设计处理 |
| 16 | AI 划词提问 | ✓ | ✓ | ✓ | ✓ | 上下文正确、流式、可取消 |
| 17 | 断网阅读 | ✓ | ✓ | ✓ | ✓ | 阅读/标注正常；AI 报错可理解 |
| 18 | 备份/恢复 | 通用 | | | | 恢复后书/进度/标注/笔记一致 |

## 5. 异常与恢复测试

1. **进程强杀**：阅读中 `taskkill /f`，重启后进度回退 ≤ 5s，标注不丢。
2. **数据库损坏**：人为截断 db 文件副本，启动应提示并引导从备份恢复，不静默清库。
3. **迁移失败**：注入错误 SQL，验证阻止进入主界面、原库保留、日志路径可见。
4. **文件缺失**：移动/删除原书，启动检测；重定位到错误文件时提示哈希不匹配。
5. **AI 异常**：401（Key 无效）、429（限流）、超时、流中断、返回空内容；均需可读提示与重试。
6. **磁盘写满**：模拟备份目录不可写，提示明确且不破坏现有数据。
7. **超长内容**：单章 100 万字 TXT、PDF 500 页，验证虚拟化与内存上限。

## 6. 性能测试

| 指标 | 方法 | 目标 |
|---|---|---|
| 冷启动 | 秒表/日志时间戳 | ≤ 3s 到书架可交互 |
| EPUB 首屏 | 5MB 样本，日志打点 | ≤ 1.5s |
| PDF 首屏 | 50 页文本型 | ≤ 1s |
| 滚动帧率 | DevTools Performance 录制 10s | ≥ 50fps，无长任务 > 100ms |
| 内存 | 任务管理器/DevTools Memory | 单书 ≤ 300MB；关闭后回落到基线 ±10% |
| 进度保存 | 连续滚动 60s，统计写库次数 | 防抖生效，≤ 70 次/分钟 |
| 搜索 | 100 章 EPUB 搜常用词 | 首次 ≤ 2s，可取消 |

## 7. 安全测试

1. 全仓库与日志搜索 `sk-`、`api_key`、`Authorization`，确认无明文 Key。
2. 阅读、导入、标注全程抓包：无外部请求；仅 AI 点击后访问用户配置的 Base URL。
3. capability 审计：仅声明实际使用的权限；fs 无全局通配。
4. CSP 检查：生产构建禁止远程脚本/内联脚本（阶段 1 收紧）。
5. 导出备份解包检查：不含 Key、不含书籍正文。

## 8. 缺陷分级

| 级别 | 定义 | 处理 |
|---|---|---|
| S1 | 数据丢失、崩溃循环、安全问题 | 立即修复，阻塞发布 |
| S2 | 核心功能不可用（打不开书、进度错乱、AI 不可用） | 当前阶段修复 |
| S3 | 次要功能异常/明显视觉缺陷 | 阶段内或下一阶段首日 |
| S4 | 体验优化 | 进入待办池，不阻塞 |

## 9. 结果记录

每个阶段在报告中列出：用例编号、样本、实际结果、证据路径（截图/日志/report.json）、状态（通过/失败/未验证）。未执行项必须写明原因，禁止默认视为通过。

## 10. 发布验收（阶段 6）

- 全矩阵用例通过率 100%（S1/S2 为零）。
- Windows 10 与 11 各一台干净环境安装/绿色版启动成功（若缺少 Win10 设备，如实标注未验证）。
- 安装包签名/哈希记录；卸载不删除用户书籍与备份。
- 已知问题清单与规避方式随包发布。

## 11. 阶段 1 执行记录（2026-12-14）

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P1-E2E | 四格式导入、去重、缺失/恢复、重定位、HASH_MISMATCH、skipHash、分类、收藏/状态持久化、搜索、列表、删除确认与重新导入、三主题、三分辨率、最近/笔记/设置页、控制台零 error | 36/36 通过 | `scripts/e2e-phase1.mjs`、`artifacts/phase1/` |
| P1-UI | 分类顶栏名称、卡片菜单动作、分类重命名/删除确认、PDF 恢复无分类、控制台零 error | 11/11 通过 | `scripts/ui-actions.mjs` |
| P1-PERSIST | 关闭进程后重启：4 本书、阅读状态、收藏、分类、封面路径与封面尺寸保留 | 6/6 通过 | `scripts/check-persistence.mjs`、`21-final-light.png` |
| P1-BUILD | `pnpm build`（vue-tsc 0 错误）、`cargo check`、`cargo clippy --all-targets -- -D warnings` | 通过 | 构建日志 |
| P1-PROD | `pnpm tauri build --debug --no-bundle` 后运行 exe：4 卡片、2 封面、无 dev hook、无 console error | 通过 | `artifacts/phase1/20-production.png` |
| P1-MANUAL | 原生文件选择对话框、真实 OS 拖拽 | 未自动化 | 导入管线由 dev hook 覆盖；按钮与 `onDragDropEvent` 代码存在 |

数据库重置后测试数据路径：`%APPDATA%/com.readflow.app`（DB、`covers/`、`settings.json`）。

## 12. 阶段 2 EPUB 执行记录（2026-12-14）

样本：`testdata/ReadFlow 验证样书.epub`（3 章、600×800 封面、无脚本）；数据库沿用阶段 1 的 4 本书（EPUB/PDF/TXT/MD）。

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P2-E2E | 详情抽屉“开始阅读”；沉浸式路由；首屏正文与顶栏/页脚；目录 3 项与当前高亮；目录跳章；首/末页按钮禁用；上一页/下一页；iframe 内方向键；字号 +1 与实际 19px；行高 2.0 与 38px；暖色/暗色正文与外壳；1280×720/1920×1080 自适应；返回落库；重开恢复第三章 100%；字号/行高/主题持久化；最近阅读 1 本；非 EPUB 格式错误；控制台零 error | 46/46 通过 | `scripts/e2e-phase2.mjs`、`artifacts/phase2/` 01–07 |
| P2-PROD | 生产资源内嵌 exe（`--debug --no-bundle`）：无 DEV hook；4 本书；版本标记 v0.3.0 · 阶段 2；详情进入阅读；恢复第三章；iframe 正文；CSP meta；无脚本；控制台零 error | 9/9 通过 | `scripts/check-prod-phase2.mjs`、`artifacts/phase2/08-production.png` |
| P2-BUILD | `pnpm typecheck`、`pnpm build`、`cargo check`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` | 通过 | 构建日志 |
| P2-SEC | 阅读 iframe 注入 `script-src 'none'` CSP；DOM 追加内联脚本探针未执行 | 手动验证通过 | `artifacts/phase2/security-csp.json`（探针 false） |
| P2-MANUAL | 复杂竖排/固定版式、100+ 章大书、真实进程强杀恢复、文本选择/搜索 | 未验证 | 样本与阶段范围限制；阶段 3/后续样本补测 |

阶段 2 的阅读进度测试通过 DB 读取断言 `locator_json`、章节、百分比与 `updated_at`；未只依赖界面文案。生产版检查不使用 `window.__readflowDev`。

## 13. PDF 阅读器子阶段执行记录（2026-12-14）

样本：`testdata/ReadFlow PDF 多页样本.pdf`（8 页、两级目录 8 项、嵌入中文字体）；数据库 5 本书（EPUB/旧 1 页 PDF/TXT/MD/新 PDF 样书）。

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P3-E2E | 书架卡片 → 详情“开始阅读”；沉浸式路由；首屏正文/顶栏/页脚；8 个页槽；画布内容与 A4 比例；文本层选择；目录 8 项、缩进、当前高亮、跳第四章；上一页/下一页；末页 100% 与按钮禁用；滚动到第三页页码同步；缩放 120→110%；适合宽度 203%；暗色壳/白纸面；1920×1080；返回落库 page 8；重开恢复末页 100%；缩放持久化；最近阅读 PDF；TXT 已由文本阅读器打开；控制台零 error | 49/49 通过 | `scripts/e2e-phase3.mjs`、`artifacts/phase3/` 01–07、`e2e-result.json` |
| P3-PROD | 生产资源内嵌 exe：无 DEV hook；5 本书；版本 `v0.4.0 · PDF`；恢复末页；8 页槽；画布/文本层；目录 8 项并跳第一章；CMap 资源 200；控制台零 error | 12/12 通过 | `scripts/check-prod-phase3.mjs`、`artifacts/phase3/08-production.png`、`prod-result.json` |
| P3-REG | PDF 接入后 EPUB 回归：恢复第三章 100%；blob iframe 正文；CSP；目录 3 项；跳章；字号/行高面板；进度仍第三章；零 error | 12/12 通过 | `scripts/check-epub-regression.mjs` |
| P3-BUILD | `pnpm typecheck`、`pnpm build`、`cargo check`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` | 通过 | `pnpm tauri build --debug --no-bundle` |
| P3-CMAP | 中文 PDF 缺字修复：`cMapUrl`/`cMapPacked`/`standardFontDataUrl` 指向 `public/pdfjs/`；生产版 fetch Adobe-GB1 CMap 返回 200 | 通过 | P3-PROD 第 11 项 |
| P3-MANUAL | 双页、页内坐标、全文搜索、扫描版提示、100 页性能、密码保护 PDF、真实进程强杀 | 未验证 | 当前阶段范围与样本限制 |

PDF 进度断言读取 `reading_progress` 的 `locator.format/page/chapterTitle/percent`；生产版检查通过界面进入和 `fetch` 资源验证，不依赖 DEV hook。生产检查后恢复 `pnpm tauri dev` 会覆盖同一 debug exe，再次验收生产版需重新 `pnpm tauri build --debug --no-bundle`。

## 14. TXT / Markdown 阅读器子阶段执行记录（2026-12-14）

样本：`ReadFlow TXT 阅读样本.txt`（UTF-8、10 章、7,812 B）、`ReadFlow TXT GBK 样本.txt`（GBK、10 章、5,405 B）、`ReadFlow Markdown 阅读样本.md`（H1 + 8 个 H2 + H3、表格/代码/引用、3,851 B）；数据库 5 本基线，导入 3 本文本样书后 8 本。

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P4-TXT | 详情“开始阅读”；TXT 路由/顶栏；首屏第一章 0%；正文渲染；滚动顶部；上一页禁用/下一页可用；目录 10 项与首章高亮；下一页推进 1300.8px 并切到第三章；上一页回退 650.4px；目录跳末章 100%；末页下一页禁用；字号 21→22 且滚动位置不丢；行高 2.0；暗色壳与正文色；正文选择；落库 `format:'txt'`、`charOffset`、章节、100%；重开恢复末章且不在顶部 | 通过 | `scripts/e2e-phase4.mjs`、`artifacts/phase4/01–04`、`e2e-result.json` |
| P4-MD | 首屏 H1 与正文；表格/代码/引用渲染；目录 10 项；H3 缩进；目录跳第七章；正文选择；跳第八章 100%；末页下一页禁用；落库 `format:'markdown'`、`charOffset`、章节、100%；重开恢复第八章 | 通过 | `scripts/e2e-phase4.mjs`、`artifacts/phase4/05–07`、`e2e-result.json` |
| P4-GBK | GBK 样本详情入口；正文正确中文；无 U+FFFD 替换字符；首章 0% | 通过 | `scripts/e2e-phase4.mjs`、`artifacts/phase4/08-gbk.png` |
| P4-PROD | 生产资源内嵌 exe：无 DEV hook；5 本书；版本 `v0.5.0 · 四格式`；PDF 恢复末页/8 页槽/画布/文本层/目录/CMap；TXT 与 Markdown 打开、渲染、页脚进度；控制台零 error | 20/20 通过 | `scripts/check-prod-phase4.mjs`、`artifacts/phase4/09–11`、`prod-result.json` |
| P4-REG | 文本接入后 PDF 回归 49/49；EPUB 回归 12/12 | 通过 | `scripts/e2e-phase3.mjs`、`scripts/check-epub-regression.mjs` |
| P4-MANUAL | UTF-16LE/GB18030、50MB 大文件、1000+ 页 DOM、Markdown 图片/嵌套列表/脚注/数学/内联 HTML、远程资源策略、全文搜索、真实进程强杀 | 未验证 | 当前样本与阶段范围限制 |

P4-E2E 统计为 56/56；测试结束删除 3 本文本样书记录并恢复 5 本基线，原始文件保留。字符偏移断言读取 `reading_progress.locator_json`，未只依赖页脚文案。末章的动态底部留白用于让最后一章可对齐顶部，接近底部时吸附到精确滚动底。

## 15. 开发计划阶段 3 执行记录（2026-12-14，0.6.0）

样本：沿用到 5 本基线（EPUB / PDF 多页 / TXT / Markdown / 旧 PDF），使用 TXT 首章、PDF 第 1 页、EPUB 第一章、Markdown 首个含 `<strong>` 的段落；测试前清空全部标注，结束时清空 Markdown 标注，保留 5 本基线。

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P5-TXT | 划词工具条与 5 色；绿色高亮 1 个 `mark.reader-hl`，底部色带 3px；点击开批注弹窗；保存后 `is-note`；悬停显示类型/章节/原文/批注，移出消失；面板显示批注；书签激活与角标 2；重开高亮/书签/角标保持；面板删除批注后高亮消失；再点书签移除；标注清零 | 通过 | `scripts/e2e-phase5.mjs`、`artifacts/phase5/e2e/01–04`、`02a-txt-hover.png` |
| P5-PDF | 文本层选区 → 粉色 overlay 1 个，底部色带 3px；悬停显示批注浮层；点击 overlay 开批注；保存后 `reader-pdf-hl is-note`；重开 overlay 与批注回填；面板删除后 overlay 归零 | 通过 | 同上、`05–06`、`06a-pdf-hover.png` |
| P5-PROGRESS | PDF 滚到第 5 页后 `pagehide`，450ms 内 DB page=5；重置后每 240ms 滚动一次、持续 6.4s，5s 心跳落盘 page>1 | 通过 | `e2e-result.json` |
| P5-EPUB | iframe 内选区触发工具条；蓝色 CFI Range SVG 高亮 1 个；悬停显示批注浮层且坐标不偏移；点击开批注；保存后 `reader-epub-hl is-note`；重开仍 1 个且可点击；面板删除后归零 | 通过 | `07–08`、`08a-epub-hover.png` |
| P5-MD | 跨 `text + <strong> + text` 选区生成 2 个 `mark.reader-hl`，正文不变；重开仍 2 个；删除后归零 | 通过 | `09` |
| P5-BACKUP | 有 1 条标注时导出备份：DB/清单/封面/设置存在，bookCount=5、annotationCount=1、可再次校验；非备份目录被拒绝 | 通过 | `10-backup-info.png`、`e2e-result.json` |
| P5-REG | 收尾重新打开 EPUB/PDF/TXT/Markdown 均成功；书架仍 5 本；控制台零 error | 通过 | `11-final-md.png` |
| P5-E2E | 开发版全量 | **90/90 通过** | `scripts/e2e-phase5.mjs`、`artifacts/phase5/e2e-result.json` |
| P5-PROD | 生产资源内嵌 exe：无 DEV hook；5 本书；`v0.6.0 · 标注`；四格式打开；PDF 标注入口/空面板；TXT 真实写入/悬停/删除高亮；设置页备份区；零 error | **32/32 通过** | `scripts/check-prod-phase5.mjs`、`artifacts/phase5/prod-result.json` |
| P5-RESTORE | 生产版准备恢复 6/6：备份 5 本/1 标注；启动后 13/13：主题 dark→light、pending 清除、结果 ok、safety 副本存在、设置文件恢复、Markdown 高亮与角标恢复、零 error | **19/19 通过** | `check-restore-phase5.mjs`、`restore-prepare.json`、`restore-result.json`、`restored-md.png` |
| P5-BUILD | `pnpm typecheck`、`pnpm build`、`cargo fmt --check`、`cargo check`、`cargo clippy --all-targets -- -D warnings` | 通过 | 构建日志 |
| P5-MANUAL | 真实进程强杀/断电、PDF 跨页选择、重叠标注、跨块/表格/嵌套链接、超大备份/含引号路径、恢复书籍原文件 | 未验证 | 当前样本与阶段范围限制 |

P5-E2E 的断言直接调用 DEV hook 读取 `annotations(bookId)` 与 `progress(bookId)`，同时检查真实 DOM/overlay/SVG；生产版不暴露 hook，使用界面与 Tauri IPC 命令验证。恢复验证特意把 `settings.json` 的 theme 改为 `dark`，备份快照为 `light`；重启后主题回到 light，证明设置快照确实随数据库一起恢复。P5-E2E 会清空测试库标注，运行前必须确认是测试库。

## 16. 开发计划阶段 4 执行记录（2026-12-14，0.7.0）

样本：沿用 5 本基线（EPUB / PDF 多页 / TXT / Markdown / 旧 PDF）。AI 使用本地 `scripts/mock-ai-provider.mjs`（OpenAI 兼容 SSE/JSON，E2E 端口 8798），不调用真实模型；E2E 前清空 AI 会话，结束时也清空，不动标注与阅读进度。

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P6-E2E | 设置页 AI 区块、配置持久化、Key 状态、连接测试、TXT 选区四入口、解释自动发送、`context_json` 摘要、多轮 4 条、停止与 cancelled、429 可读错误与重试、401 映射、TRUNCATE、历史重开、Esc 关闭、上下文压力 estimated 1316/effective 1600、EPUB 翻译、PDF 提问（含页面段落）、Markdown 总结、断网离线阅读、AI 流程不改标注、零 error | **50/50 通过** | `scripts/e2e-phase6.mjs`、`artifacts/phase6/e2e-result.json`、`e2e/00–09` |
| P6-PROD | 生产资源内嵌 exe：无 DEV hook；5 本书；`v0.7.0 · AI`；设置页 AI 区块/配置持久化/Key 已保存/连接成功；TXT 四入口、380px 面板、解释流式、请求含选中文本；历史会话；PDF 提问含所在段落；EPUB 翻译；Markdown 总结；四本书测试会话清理；settings.json/数据目录/模拟日志无 Key；请求均带 Authorization；零 error | **35/35 通过** | `scripts/check-prod-phase6.mjs`、`artifacts/phase6/prod-result.json`、`prod/00–06` |
| P6-REG3 | 0.7.0 生产版阶段 3 回归：书架/版本、PDF 页槽/文本层/面板、TXT 真实高亮 3px/hover/面板/删除、EPUB iframe 与标注入口、Markdown 渲染、设置页备份区、零 error | **26/26 通过** | `scripts/check-prod-phase6-regression.mjs`、`artifacts/phase6/prod-phase5-regression.json`、`prod/10–14` |
| P6-REG5 | ReaderView 重建后开发版阶段 3 全量回归：四格式标注/批注/书签/悬停、pagehide 与 5s 心跳、真实备份 | **90/90 通过** | `scripts/e2e-phase5.mjs`、`artifacts/phase5/e2e-result.json` |
| P6-BUILD | `pnpm build`（含 `vue-tsc --noEmit`）、`cargo check`、`pnpm tauri build --debug --no-bundle` | 通过 | 构建日志；`readflow.exe` 0.7.0 |
| P6-SEC | `settings.json`、数据目录、E2E/生产模拟日志扫描 `mock-key` 均为 0 命中；模拟日志只记录请求体与 Authorization 是否存在 | 通过 | P6-PROD 最后 4 项 |
| P6-MANUAL | 真实 OpenAI / DeepSeek 等 Provider 凭据、代理与自签证书、企业网关鉴权、真实限流退避、超长输出、跨书引用 | 未验证 | 需用户提供 Base URL、模型与 Key；本地模拟已覆盖协议、取消与错误映射。AI 回答保存为笔记已在 0.8.0 P7 验收 |

P6-E2E 的 50 项统计包含 4 个时序断言修正后的复跑；失败项均由测试脚本把流式草稿误判为完成导致，不是产品缺陷。生产版不使用 DEV hook，AI 会话通过真实 UI 创建、读取与清空。测试 Key `mock-key` 仅用于本地模拟 Provider，验收后删除，生产配置恢复默认。

## 17. 开发计划阶段 5 执行记录（2026-12-14，0.8.0）

样本：沿用 5 本基线；AI 使用本地 `scripts/mock-ai-provider.mjs`（8798），不调用真实模型。E2E 开始清空 notes/TXT 标注/AI 会话并重置 TXT 进度，结束时再次清理并恢复 AI 默认配置与删除测试 Key。

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P7-E2E | 笔记页空态；新建书籍/章节/Markdown；预览 h2/列表/引用/代码块且不执行原始 HTML；Ctrl+S；刷新持久化；编辑；搜索命中/空态；按书筛选；未关联笔记、跳转禁用、取消删除/确认删除；重载 | **79/79 通过** | `scripts/e2e-phase7.mjs`、`artifacts/phase7/e2e-result.json`、`e2e/00–06` |
| P7-SOURCE | TXT 选区“笔记”预填标题/章节/引用、书籍锁定、`charOffset:0`；标注面板“存为笔记”带 `annotationId` 且 locator 一致；AI 回答“存为笔记”包含问题/回答/引用且 compact locator 无 rects | 通过 | P7-E2E 中段 |
| P7-JUMP | 笔记页 `?note=` 跳回 TXT/PDF/EPUB，toast“已回到笔记引用的位置”；PDF page:1、EPUB CFI、TXT 字符偏移均按 locator 定位 | 通过 | `03-note-jump.png`、`05-pdf-note-jump.png` |
| P7-PROD | 生产资源内嵌 exe：无 DEV hook；`v0.8.0 · 笔记`；空态；新建/预览/Ctrl+S/刷新/编辑/搜索/筛选/删除；TXT 选区笔记与跳回；标注存笔记；AI 连接与回答存笔记；4 条笔记清理；标注与 AI 会话清理；Key 删除；零 error | **45/45 通过** | `scripts/check-prod-phase7.mjs`、`artifacts/phase7/prod-result.json`、`prod/00–04` |
| P7-REG3 | 0.8.0 生产版阶段 3 回归：书架/版本、PDF 页槽/文本层/面板、TXT 3px 高亮与 hover、EPUB iframe、Markdown 渲染、设置备份区、零 error | **26/26 通过** | `scripts/check-prod-phase7-regression.mjs`、`artifacts/phase7-regression/prod-notes-regression.json` |
| P7-REG5 | ReaderView/笔记入口改动后开发版阶段 3 全量回归：四格式标注/批注/书签/悬停、pagehide/5s 心跳、真实备份 | **90/90 通过** | `scripts/e2e-phase5.mjs`、`artifacts/phase5/e2e-result.json` |
| P7-REG6 | `AiContextSummary.locator` + compact locator 改动后阶段 4 AI 全量回归：配置/密钥、四格式划词、流式/停止/错误/历史、预算与离线阅读 | **50/50 通过** | `scripts/e2e-phase6.mjs`、`artifacts/phase6/e2e-result.json` |
| P7-BUILD | `pnpm typecheck`、`pnpm build`、`pnpm tauri build --debug --no-bundle`；Rust `cargo` 编译 0.8.0 | 通过 | `src-tauri/target/debug/readflow.exe` |
| P7-MANUAL | 真实 Provider 的 AI 回答存笔记、多 EPUB CFI 跨章、超大量笔记分页/FTS5、笔记导出 | 未验证 | 需真实 Key 与后续版本范围 |

P7-E2E 的 79 项覆盖真实 UI 与 Dev hook 读取数据库；重点验证笔记不只是“列表有卡片”，而是 locator 真能回到原文。P7-PROD 无 DEV hook，全部通过界面完成，AI 使用本地模拟 Provider，结束时删除测试 Key、恢复默认配置并清空 4 条测试笔记。

## 18. 开发计划阶段 6 执行记录（2026-12-14，0.9.0 发布候选）

样本：发布前新增 12 个，`testdata` 达到 EPUB / PDF / TXT / Markdown 各 5 个。AI 使用本地模拟 Provider；安装版验收在 Windows 11 build 26300 实机执行。所有临时样本、笔记、标注、会话与 Key 均已清理。

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P8-E2E | 12 个样本导入；100 页 PDF 首屏/100 页槽/文本层/翻页/目录第 81 页；双栏 PDF 左右栏文本层；扫描 PDF 无文本层提示且 0 span；4MB TXT 首屏/12054 段/861 章/滚到底；GB18030 无替换字符；EPUB 无封面/单章/1200 段/极简；Markdown 深目录 121 标题/无标题/236KB 1201 段 | **33/33 通过** | `scripts/e2e-phase8.mjs`、`artifacts/phase8/e2e-result.json`、`e2e/00–08` |
| P8-SAMPLES | 四格式 20 个样本全部在书架；从 5 本基线导入 15 个缺失样本（5 个重复、0 失败）；逐一从卡片进入并确认 EPUB iframe / PDF canvas / TXT / Markdown 容器；清理后恢复 5 本 | **26/26 通过** | `scripts/check-samples-all.mjs`、`artifacts/phase8/samples-coverage.json`、`e2e/09-all-20-samples.png` |
| P8-PERF | 100 页 PDF 首屏 875ms；4MB TXT 1931ms；EPUB 长章节 723ms；Markdown 236KB 706ms | 通过 | P8-E2E 输出 |
| P8-EXC | 坏 EPUB、坏 PDF、不存在路径均 `failed`，无书架写入，错误消息可读；坏 EPUB 不再挂起 | 通过 | P8-E2E 输出 |
| P8-BACKUP | 17 本书状态下创建备份、清单 bookCount 一致、readflow.db/manifest 存在、可再次校验 | 通过 | `artifacts/phase8/backup-runs/` |
| P8-RELEASE | EPUB 开合 6 次后 DOM 零残留；WebView2 内存 625.3MB → 627.9MB（+2.6MB）；全流程控制台零 error | 通过 | P8-E2E 输出 |
| P8-REG3 | 阶段 3 全量回归：四格式标注/批注/书签/悬停、心跳、真实备份 | **90/90 通过** | `scripts/e2e-phase5.mjs`、`artifacts/phase5/e2e-result.json` |
| P8-REG4 | 阶段 4 AI 全量回归：配置/密钥、四格式划词、流式/停止/错误/历史、预算与离线阅读 | **50/50 通过** | `scripts/e2e-phase6.mjs`、`artifacts/phase6/e2e-result.json` |
| P8-REG5 | 阶段 5 笔记全量回归：CRUD/搜索/筛选、四格式存笔记与跳回、AI/标注来源 | **79/79 通过** | `scripts/e2e-phase7.mjs`、`artifacts/phase7/e2e-result.json` |
| P8-PROD | 0.9.0 生产版无 DEV hook；`v0.9.0 · 候选版`；笔记全流程；TXT 选区/标注/AI 存笔记；跳回；Key 不落盘；数据清理；零 error | **45/45 通过** | `scripts/check-prod-phase8.mjs`、`artifacts/phase8/prod-result.json`、`prod/00–04` |
| P8-PROD-REG | 生产版核心回归：5 本书、PDF 页槽/文本层、TXT 3px/hover、EPUB iframe、Markdown、备份区、版本、零 error | **26/26 通过** | `scripts/check-prod-phase8-regression.mjs`、`artifacts/phase8-regression/prod-core-regression.json` |
| P8-PACK | NSIS 静默安装 exit 0；安装版启动版本正确、无 DEV hook、5 本书；静默卸载 exit 0，exe 与注册表项清理；便携版启动成功 | 通过 | `release/ReadFlow_0.9.0_x64-setup.exe`、`release/ReadFlow_0.9.0_x64-portable.zip` |
| P8-BUILD | `pnpm typecheck`、`pnpm build`、`pnpm tauri build --bundles nsis`；release exe FileVersion 0.9.0 | 通过 | `src-tauri/target/release/readflow.exe`、`bundle/nsis/ReadFlow_0.9.0_x64-setup.exe` |
| P8-MANUAL | 干净 Windows 10/11、旧版 WebView2、真实 Provider、代码签名、自动更新 | 未验证 | 需外部环境/证书；是 1.0.0 的前置条件 |

P8-E2E 的样本导入使用 DEV hook，但阅读、翻页、提示、性能、备份与异常均走真实应用窗口；P8-PROD 不使用 DEV hook，全部经 UI 完成。P8-SAMPLES 在同一轮把 20 个样本全部打开，直接覆盖 PRD 第 1 条；结束后只删除新增 15 本，`testdata` 原文件未动。安装包首次 NSIS 解压遇到一次 `os error 5`（缓存目录访问冲突），重试成功，不是产物缺陷；安装/卸载均使用静默参数并检查了退出码与目录清理，且必须在 ReadFlow 完全退出后执行。

## 19. 发布前加固执行记录（2026-12-14，0.9.1 发布候选）

0.9.1 不新增功能，只补两项发布条件：安装包内置 WebView2 Evergreen 引导程序，以及从 `null` 落地的真实 CSP。功能回归沿用第 18 节结论，下表为 0.9.1 代码下重跑或新增的验证。

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P9-PROD | 0.9.1 生产版无 DEV hook；`v0.9.1 · 候选版`；笔记全流程；TXT 选区/标注/AI 存笔记；跳回；Key 不落盘；数据清理；零 error | **45/45 通过** | `scripts/check-prod-phase8.mjs`、`artifacts/phase8/prod-result.json`、`prod-0.9.1.log` |
| P9-PROD-REG | 生产版核心回归：5 本书、PDF 页槽/文本层、TXT 3px/hover、EPUB iframe、Markdown、备份区、版本、零 error | **26/26 通过**（首轮 25/26，脚本仍断言 0.9.0，改断言后全通过） | `scripts/check-prod-phase8-regression.mjs`、`artifacts/phase8-regression/prod-core-regression.json` |
| P9-CSP | 策略以响应头下发；注入 `https://example.com/x.js` 触发 `securitypolicyviolation: script-src-elem` 并阻断；页面无其他违规 | 通过 | 生产版 CDP 探测、`artifacts/phase8/prod-0.9.1.log` |
| P9-CSP-EPUB | 生产版打开 EPUB：iframe 挂载、正文渲染、iframe 自身 `script-src 'none'`、划词工具条、高亮 SVG、角标计数、悬停浮层、重开仍在、二次确认删除归零、零 CSP 违规、零 console error | **12/12 通过** | `scripts/check-prod-epub-csp.mjs`、`artifacts/phase8/prod-epub-csp.json`、`prod/07-epub-csp-highlight.png` |
| P9-DEV | `pnpm tauri dev` 在 `devCsp` 下可用：Vite 1420 加载、书架 5 本、DEV hook 存在（开发态预期）、打开阅读页 `.reader-viewport.is-ready`、零 CSP 违规、零 console error | 通过 | `artifacts/phase8/dev-csp.log`、`prod/09-dev-csp-smoke.png` |
| P9-PACK | NSIS 静默安装 exit 0；安装版 `v0.9.1 · 候选版`、5 本书、无 DEV hook、设置页版本与路线图正确、零 error；静默卸载 exit 0，目录/注册表项/进程均清理；便携版启动成功 | 通过 | `release/ReadFlow_0.9.1_x64-setup.exe`、`prod/07-installed-0.9.1.png`、`prod/08-installed-settings.png` |
| P9-BUILD | `pnpm typecheck`、`pnpm build`、`pnpm tauri build --bundles nsis`；release exe FileVersion 0.9.1；安装包 7,787,168 B（内置引导程序） | 通过（首次 bundle 因 TLS `InternalError` 失败，手动缓存引导程序后成功） | `artifacts/phase8/build-0.9.1.log`、`build-0.9.1b.log` |
| P9-HASH | 安装包、绿色版、便携 exe 三项 SHA-256 重算并写入 `release/SHA256SUMS.txt` | 通过 | `release/SHA256SUMS.txt` |
| P9-MANUAL | 干净 Windows 10/11、真正缺 WebView2 的机器、旧版 WebView2、真实 Provider、代码签名、自动更新 | 未验证 | 需外部环境/证书；仍是 1.0.0 前置条件 |

0.9.1 期间的两项真实故障已记录：升级版本号时全局替换误改 `Cargo.lock` 中 15 个依赖版本（备份后 `cargo generate-lockfile` 重建）；打包时 Tauri 内置下载器访问 `go.microsoft.com` TLS 失败（`curl.exe -L --ssl-no-revoke` 手动缓存引导程序后成功）。另有一次性现象：某次安装目录与注册项在卸载前已消失，重新安装后无法复现，两次可复现路径均正常，按待观察记录。


## 20. AI Provider 设置区执行记录（2026-12-14，0.9.2 发布候选）

| 用例 | 内容 | 结果 | 证据 |
|---|---|---|---|
| P10-TYPE | `pnpm typecheck`（vue-tsc） | 通过 | 终端输出 |
| P10-UI-OLD | 载入 0.9.1 遗留配置（OpenAI 默认值）：服务商显示“自定义”、模型 `gpt-4o-mini`、Key 状态“已保存 ••••8c8c” | 通过 | `prod/12-ai-before.png` |
| P10-UI-SWITCH | 服务商切到 DeepSeek：模型变 `deepseek-flash`、输出上限自动 4096、地址提示 `https://api.deepseek.com/chat/completions` | 通过 | `prod/11-deepseek-config.png` |
| P10-SAVE | 点「保存并测试」：toast “AI 配置已保存 / AI Provider 连接成功”，结果 “连接成功 · 297 ms · 模型 deepseek-flash”；`settings.json` 落盘 baseUrl/model/provider/maxOutputTokens | 通过 | `prod/13-ai-after.png` |
| P10-RESTART | 重启应用后服务商/模型/Key 状态完整恢复，仅测试连接 195 ms 成功，零 console error | 通过 | `prod/14-ai-after-restart.png` |
| P10-REAL | 真实 DeepSeek 划词「解释」：TXT 选中 30 字 → 工具条出现 → 解释 → 面板带引用条；首字约 1.0 s，回答 288 字完整未截断，零 console error | 通过 | `prod/15-deepseek-answer.png` |
| P10-PACK | `pnpm tauri build --bundles nsis` 产出 0.9.2 安装包（7,790,343 B）；静默安装 exit 0、注册表 DisplayVersion 0.9.2；安装版 `v0.9.2 · 候选版`、5 本书、无 DEV hook、两个下拉与 Key 掩码正常；静默卸载 exit 0，目录/注册项/进程清理 | 通过 | `prod/18-installed-0.9.2.png`、`release/ReadFlow_0.9.2_x64-setup.exe` |
| P10-PROD | 0.9.2 生产版：核心回归 26/26、CSP EPUB 标注 12/12、AI 设置区 13/13（含真实 DeepSeek 连接 905 ms）、真实划词解释 291 字 | 通过 | `artifacts/phase8/prod-ai-settings.json`、`prod-deepseek-chat.json`、`prod/16-prod-ai-settings.png`、`prod/17-prod-deepseek-answer.png` |
| P10-GAP | DeepSeek 思考模式长回答、其余三种划词动作的真实 Provider 全量回归 | 未验证 | 仍需真实 Key 与额外调用预算 |

划词脚本注意：TXT/Markdown 引擎监听的是 `scrollEl` 上的 `pointerup`，仅派发 `selectionchange` 或 `mouseup` 不会弹出工具条。

## 21. 思考模式与真实 Provider 回归记录（2026-12-14，0.9.3 发布候选）

| 用例 | 内容 | 结果 | 证据 |
|---|---|---|---|
| P11-UI | 设置页出现第三个下拉「思考模式」（自动 / 关闭），默认 auto；旧配置无 `thinkingMode` 不报错 | 通过 | `prod/23-thinking-0.9.3.png` |
| P11-SAVE | 切到“关闭”并保存：连接测试 324 ms 成功，`settings.json` 落盘 `thinkingMode: disabled` | 通过 | `settings.json` |
| P11-TRANSLATE | 真实 DeepSeek 划词「翻译」：40 字，首字 63 ms，完成 530 ms | 通过 | `dev-real-provider.json` |
| P11-SUMMARY | 真实「总结」：118 字，首字 59 ms，完成 789 ms | 通过 | 同上 |
| P11-EXPLAIN | 真实「解释」：244 字，首字 60 ms，完成 1564 ms | 通过 | 同上 |
| P11-ASK | 真实「提问」：64 字，完成 1711 ms | 通过 | 同上 |
| P11-MULTI | 多轮追问“再用更短的英文说一遍”：返回英文回答 | 通过 | 同上 |
| P11-STOP | 长回答流式中点停止：状态“已停止”，无残留 streaming 节点 | 通过 | 同上 |
| P11-NOTE | AI 回答“存为笔记”→ 保存 → 列表可见、正文完整（无“已停止”）、删除归零 | 通过 | `verify-real-note2.mjs` 输出 |
| P11-GAP | `delta.reasoning_content` 展示、`reasoning_effort` 透传、401/429/超时真实构造 | 未验证 | 需额外实现与预算 |

测试清理：会话已清空、测试笔记已删除；未改动已有书籍与标注。
