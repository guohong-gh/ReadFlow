# ReadFlow 技术债清单

> 更新时间：2026-12-16；基线版本 0.9.5。只记录已核实的事实，未验证项标注为“未验证”。

## 已处理

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 版本基线 | 建立 Git 仓库，排除 `target/`、`spikes/`、`release/` 等大目录 | 初始提交 `4925d8e`，约 3 MB |
| Rust 门禁 | 修复 3 个 clippy 错误，`cargo fmt --check` 通过 | `pnpm check` |
| 前端检查 | 统一命令 `pnpm check`，纳入 ESLint、vue-tsc、fmt、clippy | `package.json`、README |
| ESLint 门禁 | 接入 ESLint 10 flat config（Vue + TypeScript），修复 8 个真实源码问题，`--max-warnings=0` 通过 | `eslint.config.js`、`pnpm lint`；KI-26 关闭 |
| E2E 凭据隔离 | 新增内存 keyring 后端，隔离 E2E 设置 `READFLOW_KEYRING_MEMORY=1`，不再读写真实 Windows 凭据管理器 | `src-tauri/src/secrets.rs`、`scripts/e2e-isolated.mjs`；phase6 54/54 |
| 持久化日志 | JSON Lines 落盘，2 MB 滚动保留 3 份；前端未捕获异常、Vue 错误、阅读器打开失败写入，Key/token 字段脱敏 | `src-tauri/src/logging.rs`、`src/services/logger.ts`；phase1 39/39 校验日志存在且不含测试 Key |
| PDF 按需读取 | 新增 `book_read_range`，PDF 打开与封面元数据改用 `PDFDataRangeTransport` 按需读取字节区间；单次上限 64MB，避免整文件进入内存与 IPC 复制 | `src-tauri/src/books.rs`、`src/engines/pdfRange.ts`；cargo test 通过，phase1 39/39、phase5 95/95、phase6 54/54 |
| 全量读取上限 | EPUB 整文件读取上限降至 256MB，TXT/Markdown 维持 32MB；导入检查阶段提前拒绝超限文件 | `src-tauri/src/books.rs` |
| Base URL 协议 | 远程地址强制 HTTPS；仅 localhost、回环、私网与链路本地地址允许 HTTP，兼容本机 Ollama/局域网服务 | `src-tauri/src/ai.rs`；2 个 Rust 测试 |
| 依赖审计 | 修复 `epubjs → @xmldom/xmldom 0.7.13` 的 15 个已知漏洞，override 到 0.8.15 | `package.json`、`pnpm-lock.yaml`；`pnpm audit --registry=https://registry.npmjs.org --prod` 无已知漏洞 |
| 死表清理 | 移除未使用的 `reading_sessions`：新增迁移 v2 删除表，删除事务不再清理该表；v1 保持不变以兼容既有迁移校验和 | `src-tauri/src/db.rs`、`lib.rs`、`db_ops.rs`；Rust 测试校验迁移后 schema |
| CSP 收紧 | 移除 `script-src 'unsafe-inline'`，仅允许同源脚本；书籍 iframe 继续 `script-src 'none'` | `src-tauri/tauri.conf.json`；phase5 阅读器回归 |
| 隔离 E2E | 每次运行独立 Tauri identifier，结束后清理；运行前后校验真实库 | `pnpm test:e2e <脚本>`，`scripts/e2e-isolated.mjs` |
| 删除一致性 | 书籍及子表删除改为 Rust 单事务，失败回滚；笔记保留并写入书名快照 | `src-tauri/src/db_ops.rs`，2 个 Rust 测试 |
| 错误显示 | 统一 `errorMessage()`，对象错误不再显示 `[object Object]` | 设置页“仅测试连接”前后对比；`src/utils/error.ts` |
| 路由拆分 | 除书架外全部路由懒加载 | 主 JS 662.52 kB → 534.63 kB；gzip 209.55 → 170.76 kB |
| ReaderView 拆分 | 抽出外观、进度、笔记、标注、AI 会话、引擎生命周期、面板协调七个 composable | 1,329 行 → 728 行；phase1 39/39、phase4 57/57、phase5 95/95、phase6 54/54 |
| 样式拆分 | 4,650 行 `main.css` 拆为 14 个分区文件，导入顺序固定 | CSS 产物哈希与拆分前一致：`index-Bh-u5qyQ.css`，90.19 kB |
| 书架文件检查 | `file_stat` 并发上限 8；缺失标记改为分组批量 UPDATE | `src/utils/async.ts`、`libraryService.ts`、`books.ts` |
| 大文件阻塞 | `book_inspect`、`book_read_file`、`book_read_text` 移入阻塞线程池 | `src-tauri/src/books.rs` |
| 脚本清理 | 删除 31 个 `_` 调试/恢复脚本 | 脚本数 75 → 44 |
| E2E 自包含 | phase3/4/5 不再依赖真实库种子；phase5 覆盖标注、笔记、备份 | phase1 39/39，phase4 57/57，phase5 95/95 |
| ReaderView 模板组件化（0.9.5） | 从 `ReaderView.vue` 抽出 `ReaderLocatePanel.vue`（文本定位面板）与 `ReaderStylePanel.vue`（显示设置面板）；`useTextLocate` 导出 `TextLocateSession` 类型，子组件只通过 computed 写回会话 ref，不改 props | `src/components/ReaderLocatePanel.vue`、`ReaderStylePanel.vue`、`src/composables/useTextLocate.ts`、`src/views/ReaderView.vue`；1,049 行 → 796 行；`pnpm check`、`pnpm build`、phase4 57/57、phase5 95/95、phase9 50/50 |
| 脚本目录收敛（0.9.5） | 9 个 `pdf-*` 手工探针与 `text-debug.mjs`、`text-smoke.mjs` 移入 `scripts/diagnostics/`，并修正 `pdf-smoke.mjs` 的仓库根路径；根目录保留 39 个被命令、文档或门禁引用的脚本，新增目录说明 | `scripts/README.md`、`scripts/diagnostics/`；`e2e-isolated.mjs` 白名单与 `package.json` 命令不变 |
| 磁盘清理 | 删除 `spikes/`（`tauri-smoke` 试验工程，含 6.96 GB 构建产物）并执行 `cargo clean` 清理 `src-tauri/target`（删除 31,212 个文件、33.9 GiB） | 清理后两个目录均不存在；F 盘可用空间 193.32 GB → 216.62 GB；两者均在 `.gitignore` 中 |

## 仍需处理

| 优先级 | 问题 | 影响 | 建议 |
| --- | --- | --- | --- |
| P2 | `ReaderView.vue` 仍有 796 行，工具栏、页脚、目录面板、选区菜单、批注弹窗仍在 View 内 | 阅读器 UI 迭代仍有回归面 | 需要时可照同样方式继续抽工具栏/选区菜单组件，行为由 phase4/5/9 覆盖 |
| P3 | 0.9.5 新增的 `useTextLocate.ts`（969 行）、`e2e-phase9.mjs`（913 行）、`src-tauri/src/update.rs`（685 行）偏大 | 单文件维护成本 | 目前逻辑内聚，暂不拆；后续扩展时再按流程拆分 |

## 验证记录

- `pnpm check`：通过（ESLint `--max-warnings=0`、vue-tsc、cargo fmt、clippy `-D warnings`）。
- `pnpm build`：通过；主 JS `index-PsJ3TGTb.js` 542.10 kB（gzip 173.62）。
- `cargo test --manifest-path src-tauri/Cargo.toml`：24 passed（含日志脱敏、删除事务、PDF 范围读取、Base URL 校验、死表校验、`locate_history` 删书清理、`textcache` key 白名单与上限、`text_export_write` 3 项、更新模块 5 项）。
- `node scripts/check-text-locate.mjs`：38/38；`node scripts/check-locate-export.mjs`：5/5；`node scripts/check-update.mjs`：6/6。
- `pnpm test:e2e e2e-phase4.mjs`：57/57；`e2e-phase5.mjs`：95/95；`e2e-phase9.mjs`：50/50。三次运行后隔离目录已清理，真实数据库未发生变化。
- `pnpm audit --prod --registry=https://registry.npmjs.org`：通过，无已知漏洞。
- 0.9.6 发布验证见 `CHANGELOG.md`：GitHub Release `v0.9.6`（Latest）已上传 `ReadFlow_0.9.6_x64-setup.exe`（7,986,008 B，SHA-256 `5a933c9356839376b0e1404dd6be4afda0e7cf3b4e80f16df965ddfe7572223b`），并同步到本地 `release/`（安装包、便携版目录、绿色 zip、`SHA256SUMS-0.9.6.txt`）；`v0.9.5` Release 保留为历史版本。
- 0.9.7 发布验证见 `CHANGELOG.md`：GitHub Release `v0.9.7`（Latest）已上传 `ReadFlow_0.9.7_x64-setup.exe`（7,999,208 B，SHA-256 `e4bb53234bf38a6f0afef660b7506c94ca1f03b6bdaca828f4ce025f194fd47c`），并同步到本地 `release/`（安装包、便携版目录、绿色 zip、`SHA256SUMS-0.9.7.txt`）；`v0.9.6` Release 保留为历史版本。
  - 0.9.7 为全书 AI 问答功能版本，`check-qa-dialogue` 27/27、`check-qa-retrieval` 20/20、`check-text-locate` 38/38、`pnpm typecheck`、`pnpm lint`、`pnpm build` 与 NSIS 打包通过；**真实 Tauri 应用内 E2E 尚未执行**（真实 EPUB/PDF 整书抽取与旧缓存标题回填、真实 DeepSeek 请求、引用跳转高亮/多候选弹窗、首次开启隐私确认需人工冒烟）。

## 已知限制

- 隔离 E2E 通过 `READFLOW_KEYRING_MEMORY=1` 使用进程内 keyring；生产构建仍走系统凭据管理器。
- 隔离 E2E 的 AI 用例使用本地 mock server（`127.0.0.1:8798`）与假 Key，不触碰真实服务。
- PDF 单次范围读取上限 64MB；单个对象超过上限的极端 PDF 可能读取失败，需专项样本验证。
- 0.9.7 安装包已重新打包并上传 GitHub Release（见上）；release 构建在开发机上执行，尚无 CI 自动构建与发布工作流。
- 本地 `release/` 含 0.9.3 / 0.9.4 / 0.9.6 / 0.9.7 的便携版与安装包（0.9.5 仅通过 GitHub Release 提供 NSIS 安装包）。
- `scripts/diagnostics/` 探针本轮只做归档与 `pdf-smoke.mjs` 根路径修正，未逐个运行验证。
- 0.9.5 的其余未验证项见 `CHANGELOG.md` 0.9.5「验证」小节。