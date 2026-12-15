# 阶段 0 技术验证报告

日期：2026-12-14
验证工程：`spikes/tauri-smoke`（可复现，非正式代码）
结论：**核心链路 7/7 通过**，开发运行与生产构建产物均验证成功。

## 1. 验证环境

| 项 | 值 |
|---|---|
| 系统 | Windows 11 家庭中文版 10.0.26300 |
| WebView2 | 146.0.3856.109 |
| Node / pnpm | 22.23.2 / 10.27.0 |
| Rust | 1.99.1 (MSVC) |
| MSVC | VS Build Tools（F:\VSC++） |
| Tauri | 2.13.1（CLI 2.13.1 / API 2.13.0） |
| 前端 | Vue 3.5.47 + Vite 8.4.2 + TS 6.0.3 |
| 引擎 | epubjs 0.3.93 / pdfjs-dist 6.5.438 |
| 插件 | sql 2.7.0 / store 2.5.1 / dialog 2.9.0 / fs 2.8.0 / opener 2.7.3 |
| 凭据 | keyring 4.2.0（v1 + Windows 原生 store） |

## 2. 验证方法

1. 用 `create-tauri-app` 生成 Vue3 + TS + Tauri2 最小工程，接入上述插件。
2. 由脚本生成样本：`public/sample.epub`（3 章、多级 TOC、中文排版，4.8KB）与 `public/sample.pdf`（3 页文本型，1.8KB）。
3. 应用启动后自动执行 7 项测试，结果写入 `report.json`，随后自动退出。
4. 分别在 `pnpm tauri dev`（开发）与 `pnpm tauri build --debug --no-bundle` + 直接运行 exe（生产资源）两种模式下执行。
5. 流式测试使用本地模拟 OpenAI SSE 服务（`scripts/mock-openai-server.mjs`，127.0.0.1:18080），不消耗真实 API。

## 3. 结果（两次运行一致）

| # | 项目 | 结果 | 实测数据 |
|---|---|---|---|
| 1 | Tauri 运行时与窗口 | 通过 | 窗口 label=main；Tauri 2.13.1；UA 为 Edg/146；1200×860 |
| 2 | SQLite 迁移与读写 | 通过 | 表 `_sqlx_migrations`、`books`；迁移 v1 生效；插入 lastInsertId 正常；删除后 count=0 |
| 3 | Windows 凭据存储 | 通过 | keyring 写入/读取一致；删除后再读失败（已清除） |
| 4 | 设置持久化 | 通过 | store 写入/读取/保存/删除均成功 |
| 5 | EPUB 解析 / 目录 / CFI | 通过 | 标题/作者正确；TOC 3 章；CFI `epubcfi(/6/2!/4/2/1:0)` 合法；跳章 CFI 改变；locations 生成 3 个 |
| 6 | PDF 渲染 / 文本层 / 选择 | 通过 | 3 页；canvas 892×1263；文本层 4 span；程序化选中得到 “ReadFlow PDF Validation”；第 2 页 token 可检索 |
| 7 | 流式响应与取消 | 通过 | 首块 55–65ms；12 块；拼接文本完整；收到 `[DONE]`；Abort 触发 `AbortError` |

耗时：全部用例 1.5–2.4s 内完成（不含编译）。

## 4. 过程中发现并修复的问题

| 问题 | 现象 | 处理 | 对正式项目的结论 |
|---|---|---|---|
| sql 权限 | `sql.execute not allowed`，`sql:default` 不含 execute | capability 增加 `sql:allow-execute`（与 `sql:allow-select`） | 正式项目必须显式声明，写入功能才可用 |
| PDF.js 6 销毁 API | `pdf.destroy is not a function` | 改为 `loadingTask.destroy()` | 6.x 破坏性变化，需按新 API 编写 |
| PDF.js 6 参数 | 类型检查报 `isEvalSupported` 不存在 | 移除该参数 | 旧教程不可直接照搬 |
| 类型检查 | `vue-tsc` 在 pdfjs 6 类型下失败 | 按实际类型修正 | TS 6.0.3 + vue-tsc 3.4.1 组合可用 |

## 5. 构建与体积

- `pnpm build` 成功（vue-tsc 零错误）。
- 产物：主 JS 880.26KB（gzip 269.90KB）、PDF worker 1.27MB、CSS 0.38KB。
- 结论：阶段 1 起按引擎动态导入拆分；PDF worker 单独资源，已验证在开发与生产模式均可加载。

## 6. 明确未验证（不得视为通过）

1. EPUB 高亮/批注 API、iframe 内选区、跨章节搜索。
2. PDF 全文搜索、较大文件（>50MB）内存、双栏/表格/扫描样本。
3. TXT 编码识别、分块加载、字符偏移；Markdown 渲染与锚点。
4. Rust 侧 `reqwest` SSE 传输、取消与超时（本阶段仅验证前端 fetch 流式模型）。
5. 真实 AI Provider（401/429/超时）与代理/自定义 Base URL。
6. NSIS 安装包、绿色版、Win10 兼容、100%–200% 缩放。
7. CSP 收紧、fs 权限最小化、恶意 EPUB/PDF 安全边界。
8. 崩溃恢复、数据库损坏恢复、备份/恢复全流程。

以上均在后续阶段按 TEST_PLAN 执行。

## 7. 复现步骤

```powershell
cd F:\vibeCoding\ReadFlow\spikes\tauri-smoke
pnpm install
node scripts/make-fixtures.mjs
# 另开终端
node scripts/mock-openai-server.mjs
pnpm tauri dev            # 或 pnpm tauri build --debug --no-bundle 后运行 exe
# 应用会自动执行并退出，结果见 report.json
```

## 8. 风险清单（阶段 0 结论）

| 风险 | 等级 | 影响 | 缓解 |
|---|---|---|---|
| epub.js 高亮/选区在 WebView2 的兼容性 | 中 | 阶段 3 返工 | 阶段 2 先做最小高亮 spike；必要时自绘覆盖层 |
| PDF.js 6 破坏性升级 | 中 | 集成成本 | 锁定 6.5.438；升级需跑全样本 |
| 大 PDF/TXT 内存 | 中 | 卡顿/崩溃 | 分页卸载 + 分块索引；设上限并提示 |
| Rust SSE 与取消 | 中 | AI 体验 | 阶段 4 单独 spike，含弱网/半包测试 |
| TypeScript 7 兼容 | 低 | 工具链 | 锁定 6.0.3 |
| epubjs 维护活跃度 | 低 | 边缘 EPUB | 保留自研解析备选评估 |
| Win10 旧 WebView2 | 低 | 兼容 | 发布前检测运行时并提示升级 |
| 打包体积 | 低 | 安装包 | 引擎按需加载 + 图标/资源压缩 |
