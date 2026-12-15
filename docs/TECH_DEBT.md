# ReadFlow 技术债清单

> 更新时间：2026-12-15；基线版本 0.9.3。只记录已核实的事实，未验证项标注为“未验证”。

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

## 仍需处理

| 优先级 | 问题 | 影响 | 建议 |
| --- | --- | --- | --- |
| P2 | `ReaderView.vue` 仍有 728 行，模板与阅读页 UI 集中 | 阅读器 UI 迭代仍有回归面 | 下一步按阅读页区块拆组件，先保持 E2E 行为 |
| P2 | `src-tauri/target` 约 29.2 GB、`spikes` 约 7.1 GB | 占磁盘 | 确认不再需要后清理；已被 `.gitignore` 排除 |
| P2 | 仍有 44 个脚本，含 10 个 `pdf-*` 手工探针 | 入口分散 | 收敛为 `scripts/e2e/` 与 `scripts/diagnostics/`，其余归档 |

## 验证记录

- `pnpm check`：通过（ESLint `--max-warnings=0`、vue-tsc、cargo fmt、clippy `-D warnings`）。
- `pnpm lint`：通过，0 error / 0 warning。
- `cargo test --manifest-path src-tauri/Cargo.toml`：9 passed（日志脱敏 2 个、删除事务 2 个、PDF 范围读取 2 个、Base URL 校验 2 个、死表校验 1 个）。
- `pnpm build`：通过；主 JS 539.43 kB（gzip 172.68），ReaderView 92.63 kB（gzip 29.93），CSS 90.19 kB。
- `pnpm test:e2e e2e-phase1.mjs`：39/39；校验 `readflow.log` 存在且不含测试 Key；PDF 封面经范围读取生成。
- `pnpm test:e2e e2e-phase3.mjs`：49/49。
- `pnpm test:e2e e2e-phase4.mjs`：57/57。
- `pnpm test:e2e e2e-phase5.mjs`：95/95；另将 PDF 首段临时降至 16KB，强制 66KB 样本走 `book_read_range`，PDF 打开、文本选择、标注与重开全部通过，随后恢复 2MB 首段。
- `pnpm test:e2e e2e-phase6.mjs`：54/54；使用内存 keyring，真实库未变化。
- 真实库核对：5 books、0 annotations、0 notes、2 AI 会话、3 AI 消息、5 reading_progress，E2E 后未变化；`reading_sessions` 由迁移 v2 删除，隔离库已验证，真实库在下次启动时迁移。
- `pnpm audit --registry=https://registry.npmjs.org --prod`：通过，无已知漏洞；`@xmldom/xmldom` 已 override 到 0.8.15。

## 已知限制

- 隔离 E2E 通过 `READFLOW_KEYRING_MEMORY=1` 使用进程内 keyring；生产构建仍走系统凭据管理器。
- 隔离 E2E 的 AI 用例使用本地 mock server（`127.0.0.1:8798`）与假 Key，不触碰真实服务。
- PDF 单次范围读取上限 64MB；单个对象超过上限的极端 PDF 可能读取失败，需专项样本验证。
- CSP 收紧已在 dev 运行下由 phase1/5/6 验证；生产 exe 尚未重新打包并单独启动验证。
- `release/ReadFlow_0.9.3_portable/ReadFlow.exe` 仍是旧构建，本次未重新打包。