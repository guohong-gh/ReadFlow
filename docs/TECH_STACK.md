# ReadFlow 技术栈与依赖基线

版本：v1.2（PDF 阅读器子阶段实现后，2026-12-14）
原则：版本必须来自实际查询与编译验证，不凭记忆；核心依赖锁定，升级需单独验证。

## 1. 开发环境（本机实测）

| 项 | 实测值 | 说明 |
|---|---|---|
| 操作系统 | Windows 11 家庭中文版 10.0.26300 | 目标同时覆盖 Windows 10 1809+ |
| CPU / 内存 | i7-12650H | 编译与 4K 阅读性能足够 |
| Node.js | v22.23.2 | pdfjs-dist 6 工具链要求 ≥22.13，满足 |
| 包管理器 | pnpm 10.27.0 | 使用 pnpm，禁用 npm 混装 |
| Rust | rustc 1.99.1 / cargo 1.99.1 | stable-x86_64-pc-windows-msvc |
| MSVC | Visual Studio Build Tools（F:\VSC++） | vswhere 检测到 VC.Tools.x86.x64 |
| WebView2 | 146.0.3856.109 | Edge WebView2 Runtime 已安装 |
| 磁盘 | F: 92.5GB 可用 | 工程与 target 放 F:，避免 C: 紧张 |
| registry | npm → npmmirror；cargo → rsproxy | 国内镜像；版本以锁文件为准 |

## 2. 前端依赖（npm 实测版本）

| 包 | 版本 | 用途 | 备注 |
|---|---|---|---|
| vue | 3.5.47 | UI 框架 | Composition API + `<script setup>` |
| vite | 8.4.2 | 构建 | Rolldown 内核；构建告警提示大 chunk，阶段 1 做动态导入 |
| @vitejs/plugin-vue | 6.1.1 | Vue SFC | peer 支持 vite 8 |
| typescript | 6.0.3 | 类型 | 脚手架默认；npm 最新 7.0.2 为原生编译器预览，vue-tsc 兼容性未验证，**暂不升级** |
| vue-tsc | 3.4.1 | 类型检查 | `vue-tsc --noEmit` 实测通过 |
| pinia | 4.1.0 | 共享状态 | 阶段 1 接入 |
| tailwindcss | 4.3.5 | 样式 | 4.x CSS-first；配合 @tailwindcss/vite 4.3.5 |
| lucide-vue-next | 1.0.0 | 图标 | 线性图标，符合视觉规范 |
| @tauri-apps/api | 2.13.0 | 前端 IPC | 与 Tauri 2.13.1 对应 |
| @tauri-apps/cli | 2.13.1 | 构建 CLI | `pnpm tauri` |
| epubjs | 0.3.93 | EPUB 引擎 | CFI、目录、分页、标注 |
| pdfjs-dist | 6.5.438 | PDF 引擎 | 纯 ESM；worker 通过 `?url` 引入；CMap/标准字体随 `public/pdfjs/` 分发 |
| markdown-it | 15.0.3 | Markdown 渲染 | 后续 TXT/MD 阶段接入，token.map 用于锚点 |
| @tauri-apps/plugin-sql | 2.7.0 | SQLite | sqlx 后端，内置迁移 |
| @tauri-apps/plugin-store | 2.5.1 | 设置 JSON | 非敏感配置 |
| @tauri-apps/plugin-dialog | 2.9.0 | 文件选择 | 导入/重定位/备份路径 |
| @tauri-apps/plugin-fs | 2.8.0 | 文件读写 | 仅授权目录；大文件优先走 Rust 命令 |
| @tauri-apps/plugin-opener | 2.7.3 | 打开外部链接/目录 | 关于页、打开文件位置 |
| @tauri-apps/plugin-window-state | 2.5.1 | 窗口尺寸记忆 | 阶段 1 接入（候选） |
| @types/node | 26.6.12 | Node 类型 | 仅构建配置使用 |
| playwright | 1.66.0 | E2E（dev） | 通过 WebView2 CDP 连接真实窗口 |

### 2.1 前端构建产物体积

- 阶段 0 spike：主 JS 880.26KB（gzip 269.90KB），PDF worker 1.27MB，CSS 0.38KB。
- 阶段 1 正式工程（`pnpm build` 实测）：主 JS 194.23KB（gzip 68.22KB）；按需 chunk：EPUB 345.68KB、PDF 444.21KB、PDF worker 1.271MB；CSS 35.03KB（gzip 7.87KB）。
- 结论：四套引擎继续动态 `import()`，书架首屏不加载大引擎。

### 2.2 PDF.js 离线资源

- `pdfjs-dist` 的 169 个 CMap（`cmaps/*.bcmap`）与 16 个标准字体复制到 `public/pdfjs/`，约 1.96MB；不进入 JS 包，运行时按需请求。
- 同步脚本 `scripts/copy-pdf-assets.mjs` 已接入 `dev`/`build`，另提供 `sync:pdfjs`；避免升级 `pdfjs-dist` 后资源漂移。
- 中文 PDF 必须提供 `cMapUrl` 与 `cMapPacked:true`；缺失时 PDF.js 只画横线不显示汉字。

## 3. Rust 依赖（crates.io 实测）

| crate | 版本 | 用途 | 备注 |
|---|---|---|---|
| tauri | 2.13.1 | 桌面框架 | features 按需开启 |
| tauri-build | 2.x | 构建脚本 | 与 tauri 同步 |
| tauri-plugin-sql | 2.7.0 | SQLite | `features = ["sqlite"]`，实测迁移生效 |
| tauri-plugin-store | 2.5.1 | 设置存储 | 前端 JSON 持久化 |
| tauri-plugin-dialog | 2.9.0 | 原生对话框 | |
| tauri-plugin-fs | 2.8.0 | 文件系统 | 能力白名单控制 |
| tauri-plugin-opener | 2.7.3 | 系统打开 | |
| keyring | 4.2.0 | 凭据存储 | `features = ["v1"]`，Windows 走 Credential Manager，实测读写删通过 |
| serde / serde_json | 1.0.230 / 1.0.157 | 序列化 | IPC 契约 |
| reqwest | 0.13.5 | AI HTTP 客户端 | 阶段 4；需 rustls 或 native-tls 选型后验证 |
| tokio | 1.54.2 | 异步运行时 | Tauri 已内置；SSE 读取 |
| futures-util | 0.3.34 | 流处理 | SSE 增量解析 |
| chardetng | 1.0.0 | 编码探测 | TXT 导入；1.0 API 与旧版不同（`EncodingDetector::new(Iso2022JpDetection::Deny)`、`guess(None, Utf8Detection::Allow)`） |
| encoding_rs | 0.8.44 | 编码转换 | GB18030/UTF-16 → UTF-8 |
| sha2 / hex | 0.11.3 / 0.4.3 | SHA-256 | 导入去重、重定位校验 |
| base64 | 0.23.1 | 封面编解码 | data URL ↔ 文件 |
| uuid | 1.29.3 | 书籍 ID | 阶段 1 前端生成 UUID v4 |
| sha2 | 0.11.3 | 内容哈希 | 去重、重定位校验 |
| uuid | 1.29.3 | 主键 | v4/v7 |
| thiserror | 2.0.21 | 错误类型 | 统一错误映射 |
| base64 | 0.23.1 | 数据编码 | 封面内联/导出（按需） |

> 说明：`reqwest` 0.13 与 `sha2` 0.11 为 2026 年新主版本，阶段 4 首次引入时需单独编译验证 API 变化；不在阶段 0 预装。

## 4. Tauri 能力（capability）基线

spike 实测踩坑：`sql:default` **不包含** `sql:allow-execute`，写入会被拒绝。正式项目 capability 需显式声明：

```json
"permissions": [
  "core:default",
  "sql:default",
  "sql:allow-execute",
  "sql:allow-select",
  "store:default",
  "dialog:default",
  "fs:default",
  "opener:default"
]
```

阶段 1 收紧：`fs` 只允许应用数据目录与用户选择的路径；禁止全局通配。

## 5. 依赖策略

1. 使用 pnpm + `pnpm-lock.yaml`；Rust 使用 `Cargo.lock`，二者入库。
2. 核心依赖（tauri/vue/pdfjs/epubjs/sqlite）不做自动大版本升级；升级前跑完整 spike 用例。
3. 新增依赖需说明：体积、维护状态、许可证（MIT/Apache-2.0/BSD 可接受）。
4. 禁止引入同类重复库（如同时用 pdf-lib 与 PDF.js 渲染）。
5. 打包体积目标：安装包 ≤ 25MB，绿色版 ≤ 30MB（WebView2 依赖系统运行时）。

## 6. 构建与验证命令

```powershell
pnpm install                 # 安装前端依赖
pnpm tauri dev               # 开发运行（WebView2）
pnpm build                   # vue-tsc 类型检查 + vite 生产构建
pnpm tauri build --debug --no-bundle   # 生产资源加载验证（不打包）
pnpm tauri build             # 正式安装包（阶段 6）
```

## 7. 版本风险登记

| 风险 | 影响 | 处置 |
|---|---|---|
| TypeScript 7 原生编译器与 vue-tsc 兼容未知 | 类型检查链路 | 锁定 6.0.3，阶段 6 前不升级 |
| Vite 8 / Rolldown 较新 | 插件兼容、分包行为 | 当前插件实测可用；分包配置阶段 1 验证 |
| pdfjs-dist 6 为纯 ESM，API 有破坏性变化 | 集成方式 | spike 已验证 getDocument/TextLayer/worker；不使用过时 `renderTextLayer` |
| epubjs 0.3.93 维护活跃度低 | EPUB 边缘样本 | 锁定版本 + 备选方案（自研解析）评估中 |
| reqwest 0.13 新版 API | 阶段 4 | 引入时单独 spike |
| npm/cargo 国内镜像同步延迟 | 版本不一致 | 以 lockfile 为准，不手动改版本号 |
