# 阶段 6 交付报告：测试、兼容、打包与发布准备

日期：2026-12-14（初版 0.9.0；2026-12-14 加固为 0.9.1；同日增量 0.9.2 / 0.9.3）
版本：0.9.3 发布候选（Release Candidate）
结论：**功能、测试、打包与当前实机安装/卸载已完成；安装包已内置 WebView2 引导程序，CSP 已真实生效并在生产版回归通过。干净 Windows 10/11 与真实 Provider 未验证，不能作为 1.0.0 正式版发布。**

## 1. 目标与范围

按开发计划阶段 6 完成：

1. 补齐四格式测试样本，覆盖复杂排版、双栏、扫描 PDF、GB18030、大文本与大文档。
2. 执行功能、异常、性能、恢复/备份、资源释放回归，要求控制台零 error。
3. 产出 NSIS 安装包与绿色免安装版。
4. 在本机 Windows 11 完成安装、启动、卸载验证。
5. 补 CHANGELOG、使用说明、已知问题与阶段报告。

明确不在本阶段：MSI、代码签名、自动更新、OCR、全文搜索/统计/导出、干净 Windows 实机。

## 2. 交付物

| 交付物 | 路径 | 大小 | SHA-256 |
|---|---|---:|---|
| NSIS 安装包 | `release/ReadFlow_0.9.3_x64-setup.exe` | 7,790,469 B | `2578C794BC63DD6126DCC9DA197ABE635FEE9A38E21FA61C680CC4608C40770C` |
| 绿色免安装版 | `release/ReadFlow_0.9.3_x64-portable.zip` | 7,082,055 B | `66BD354E987AB6EF8DD4B7C1EAD317204AA178350E8632798F58137AF94DBE8B` |
| 便携 exe | `release/ReadFlow_0.9.3_portable/ReadFlow.exe` | 12,659,200 B | `A43E2FA23082B92926FB8EAF9AC9645DB35C0EB4E77C1C3D25D888B7864B652B` |
| 安装包原始产物 | `src-tauri/target/release/bundle/nsis/ReadFlow_0.9.3_x64-setup.exe` | 7.43 MiB | 与 release 副本一致 |
| 校验文件 | `release/SHA256SUMS.txt` | — | 上述三项 SHA-256 清单 |

> 安装包比 0.9.0 大约 1.9MB，增量来自内置的 WebView2 Evergreen 引导程序（`webviewInstallMode = embedBootstrapper`）。0.9.0–0.9.2 产物已移入 `artifacts/phase8/` 作为历史证据。安装包与便携版都要求 WebView2；安装包会自行补齐，便携版不会。均未签名。

文档：`docs/USER_GUIDE.md`、`docs/KNOWN_ISSUES.md`、`docs/PHASE8_REPORT.md`；同步 README、CHANGELOG、DEVELOPMENT_PLAN、PRD、TEST_PLAN、ARCHITECTURE、API_DESIGN、DATABASE_DESIGN、UI_GUIDELINES 与 `testdata/README.md`。

## 3. 代码与行为变更

| 变更 | 文件 | 说明 |
|---|---|---|
| 扫描 PDF 识别 | `src/engines/reader.ts`、`src/engines/pdf.ts`、`src/views/ReaderView.vue`、`src/styles/main.css` | 引擎新增可选 `hasText()`；PDF 检查前 3 页文本项；无文本时显示主题化提示条；探测失败不误报 |
| 导入超时与失败语义 | `src/services/metadata.ts`、`src/services/importService.ts` | EPUB ready 6s、metadata 5s、cover 5s；PDF 打开 12s、封面 10s；容器解析失败不再写入书架 |
| 发布版本 | `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、侧栏、设置页 | 0.9.3；bundle targets 仅 `nsis` |
| WebView2 内置（0.9.1） | `src-tauri/tauri.conf.json` | `bundle.windows.webviewInstallMode = embedBootstrapper`，安装阶段自动补齐 WebView2 Runtime |
| 真实 CSP（0.9.1） | `src-tauri/tauri.conf.json` | `app.security.csp` / `devCsp` 由 `null` 落地为可执行策略：`default-src 'self'`、`script-src 'self' 'unsafe-inline'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data: blob:`、`font-src 'self' data:`、`frame-src blob:`、`worker-src 'self' blob:`、`connect-src 'self' ipc: http://ipc.localhost`；dev 追加 `ws://localhost:1420 http://localhost:1420` |
| CSP 回归（0.9.1） | `scripts/check-prod-epub-csp.mjs` | 新增 12 项：生产版 EPUB iframe 划词、上色、悬停、重开、确认删除、零违规、零 error |
| 路线图修正 | `src/views/SettingsView.vue` | 0.9.0 最终构建把“阶段 4 AI 未完成”等旧文案改为阶段 1–6 已完成、候选与后续范围；0.9.2 改为“AI Provider 设置区重做”，0.9.3 再改为“思考模式开关与真实 Provider 回归；干净 Windows 10/11 待验证” |
| 样本生成 | `scripts/make-release-samples.py` | 生成新增 PDF/TXT/MD/EPUB 变体；标准库实现，可重复执行 |
| 发布前 E2E | `scripts/e2e-phase8.mjs` | 33 项，覆盖导入、性能、异常、备份、资源释放 |
| 全样本覆盖 | `scripts/check-samples-all.mjs` | 26 项，导入四格式 20 个样本并逐一打开，结束后恢复 5 本基线 |

## 4. 样本

`testdata` 已达到四格式各 5 个：

- EPUB：基线、无封面、单章、1200 段长章节、极简元数据。
- PDF：3 页、8 页多页、100 页、双栏、扫描版。
- TXT：3 章、10 章、GBK、GB18030、约 4MB/861 章。
- Markdown：基础、阅读样本、121 标题深目录、无标题、236KB 大文档。

阶段 6 E2E 实际导入 12 个新增样本，5 本基线沿用；书架从 5 本增至 17 本，测试结束恢复到 5 本。四格式“各 5 个全部可读”另由 `check-samples-all.mjs` 在同一轮逐一打开 20 个样本 **26/26** 直接覆盖。

## 5. 测试结果

### 5.1 发布前扩展 E2E（开发版）

`node scripts/e2e-phase8.mjs` → **33/33**，控制台 error **0**。证据：`artifacts/phase8/e2e-result.json`。

关键实测：

| 项 | 结果 |
|---|---|
| 100 页 PDF 首屏 | 875ms；100 个页槽；127 个文本 span；翻页到第 2 页；目录跳到第 81 页 |
| 双栏 PDF | 166 个文本 span，按栏顺序可用，不误报扫描版 |
| 扫描 PDF | 显示无文本层提示；可选文本 span 0 |
| 4MB TXT | 首屏 1931ms；12054 段；861 章；滚到底 100% |
| GB18030 TXT | 解码正确，无替换字符 |
| EPUB 无封面/单章/极简 | 均可读；单章目录 1 项 |
| EPUB 长章节 | 1203 段，723ms |
| Markdown 深目录/无标题/大文档 | 121 标题 / 回退正文 / 1201 段 706ms |
| 坏 EPUB / 坏 PDF / 不存在路径 | 均 `failed`，书架仍 17 本；错误可读 |
| 备份 | 17 本书创建备份，清单一致，数据库可校验 |
| 资源释放 | EPUB 开合 6 次后阅读器 DOM 残留 0；WebView2 625.3MB → 627.9MB（+2.6MB） |

坏 EPUB 在 6s ready 超时后返回“EPUB 文件损坏或读取超时”；坏 PDF 返回 `Invalid PDF structure.`，不再出现 Promise 永久挂起。

### 5.1a 四格式 20 个样本逐一打开

`node scripts/check-samples-all.mjs` → **26/26**，控制台 error **0**。证据：`artifacts/phase8/samples-coverage.json`、`e2e/09-all-20-samples.png`。

- 测试样本目录恰好 20 个 `ReadFlow ` 前缀样本（EPUB/PDF/TXT/Markdown 各 5）。
- 从 5 本基线状态导入，结果 `imported=15, duplicates=5, failed=0`，书架 20 本。
- 20 个样本逐一从书架卡片进入阅读页，标题匹配、对应容器出现：EPUB iframe、PDF canvas、TXT `.txt-content`、Markdown `.markdown-content`。
- 结束后只删除新增 15 本，恢复原 5 本基线，原文件未删除。

这为 PRD 第 1 条“四格式各 5 个样本全部可读”提供了直接、同一轮的证据，不再只依赖历史阶段分散覆盖。

### 5.2 全量回归

| 套件 | 结果 | 证据 |
|---|---|---|
| 阶段 3 标注/进度/备份 `e2e-phase5.mjs` | **90/90** | `artifacts/phase5/e2e-result.json` |
| 阶段 4 AI `e2e-phase6.mjs` | **50/50** | `artifacts/phase6/e2e-result.json` |
| 阶段 5 笔记 `e2e-phase7.mjs` | **79/79** | `artifacts/phase7/e2e-result.json` |

三套均在 0.9.0 代码下重跑，控制台 error 0。

### 5.3 0.9.1 生产版

| 套件 | 结果 | 证据 |
|---|---|---|
| 生产笔记/AI/标注全流程 `check-prod-phase8.mjs` | **45/45** | `artifacts/phase8/prod-result.json`、`prod-0.9.1.log` |
| 生产核心回归 `check-prod-phase8-regression.mjs` | **26/26** | `artifacts/phase8-regression/prod-core-regression.json` |
| CSP 下 EPUB 标注 `check-prod-epub-csp.mjs` | **12/12** | `artifacts/phase8/prod-epub-csp.json`、`prod/07-epub-csp-highlight.png` |

生产版无 `window.__readflowDev`，版本 `v0.9.1 · 候选版`，Key 不落盘，测试笔记/标注/会话清理完成。核心回归首轮为 25/26，唯一失败是脚本自身仍断言 `settingsText.includes('0.9.0')`，改为 `0.9.1` 后 26/26。

CSP 验证方式与结论：

- 策略以**响应头**下发（不是 `<meta>`），探测注入 `https://example.com/x.js` 触发 `securitypolicyviolation: script-src-elem`，脚本被阻断，说明策略真实生效而非仅写在配置里。
- 风险点是 EPUB 用 blob URL + 沙箱 iframe 渲染，iframe 会继承主文档 CSP。实测 iframe 自身仍保留 `script-src 'none'`，epub.js 注入正常，划词工具条、高亮 SVG、悬停浮层、重开持久化与删除全部可用，全程 `securitypolicyviolation` 为 0、console error 为 0。
- 因此 `script-src` 保留 `'unsafe-inline'`：这是为兼容 epub.js 与 Vue 内联样式的显式取舍，不是遗漏；EPUB 书籍内脚本仍由 iframe 的 `script-src 'none'` 拦截。
- `devCsp` 同步验证：`pnpm tauri dev` 在 CSP 下正常加载 Vite 页面、书架 5 本、阅读页就绪，零违规零 error（`prod/09-dev-csp-smoke.png`、`dev-csp.log`），开发流程未被策略打断。

### 5.4 打包与安装

- `pnpm typecheck`、`pnpm build`、`pnpm tauri build --bundles nsis` 通过。
- 0.9.1 打包首次在 bundle 阶段失败：`failed to bundle project: io: received fatal alert: InternalError`（release exe 已编译成功，仅下载 WebView2 引导程序时 TLS 握手失败）。处置：用 `curl.exe -L --ssl-no-revoke` 把引导程序下载到 `%LOCALAPPDATA%\tauri\MicrosoftEdgeWebview2Setup.exe`，再次打包成功。
- 安装包静默安装到 `artifacts/phase8/install-0.9.1b`，exit 0；安装版启动后 URL `http://tauri.localhost/`，版本 `v0.9.1 · 候选版`，无 DEV hook，5 本书，设置页版本与路线图正确，控制台零 error。
- 静默卸载 exit 0；安装目录、`ReadFlow.exe`、HKCU 卸载注册项与残留进程均清理。
- 便携版 exe 启动成功，同样验证版本、无 DEV hook、5 本书与封面 data URL。
- **经验**：安装/卸载前必须完全退出 ReadFlow；若 `ReadFlow.exe` 仍在运行，NSIS 可能等待，导致静默脚本超时。

**一次性异常（已排查，未能定论，待观察）**：某次安装到 `artifacts/phase8/install-0.9.1` 后，应用能正常启动并通过检查；几分钟后准备卸载时，`uninstall.exe`、安装目录与 HKCU 卸载注册项均已不存在。已做的排查：

| 排查项 | 结果 |
|---|---|
| Windows Defender 检出历史与 1116/1117 事件（近 2 小时） | 无任何检出或处置记录 |
| 360 / 腾讯电脑管家进程与服务 | 无运行进程；`360rp` 服务为 Stopped；ProgramData 下无近 3 小时日志 |
| NSIS 卸载器临时痕迹 `%TEMP%\~nsu*.tmp` | 仅有一个 `Un.exe`（17:43:09）与一次 RestartManager 会话，无法确认对应哪次调用 |
| 重装复现（`install-0.9.1b`、`install-0.9.1c`） | 均安装成功、启动正常、退出后目录与注册项仍在；只有显式静默卸载（exit 0）才消失 |
| Prefetch | 系统已关闭（0 条记录），不能用于判断执行历史 |

结论：该现象无法复现，也没有留下可归属的删除者痕迹。目录与注册项同时消失通常只由卸载器完成，因此最可能是卸载器已自行执行完（NSIS 卸载器会先把自身复制到 `%TEMP%`，再删除 `$INSTDIR`、注册项与自身）而我随后调用时文件已不在；但无法解释是谁发起了这次执行。按**环境侧一次性异常**记录，不计为产品缺陷，也不影响 0.9.1 产物；若后续复现，建议用 Process Monitor / Sysmon 抓删除来源，并保留 `%TEMP%\~nsu*.tmp` 现场。

**0.9.2 打包与安装（同日增量）**：

- `pnpm typecheck` 通过；`pnpm tauri build --bundles nsis` 一次成功（前端构建 6.45s，release 编译 4m10s），安装包 7,790,343 B，未再出现 0.9.1 的引导程序下载 TLS 问题（缓存已存在）。
- 静默安装到 `artifacts/phase8/install-0.9.2` exit 0，注册表 `DisplayVersion 0.9.2`；安装版启动后版本 `v0.9.2 · 候选版`、5 本书、无 DEV hook、设置页两个下拉与 Key 掩码正常、零 console error；静默卸载 exit 0，目录、卸载注册项与进程均清理。
- 生产版复验：核心回归 **26/26**、CSP 下 EPUB 标注 **12/12**、新增 `scripts/check-prod-ai-settings.mjs` **13/13**（含真实 DeepSeek 连接测试 905 ms）、生产包真实划词「解释」291 字完整返回、零 error。
- 保护措施：0.9.1 时代的 `scripts/check-prod-phase8.mjs` 会在结尾重置 AI 配置并删除 Key，已加守卫——检测到真实服务商配置时默认拒绝运行，需显式 `READFLOW_ALLOW_KEY_REWRITE=1`。

**0.9.3 打包与安装（同日增量）**：

- `pnpm tauri build --bundles nsis` 成功（release 编译 4m47s），安装包 7,790,469 B。
- 静默安装到 `artifacts/phase8/install-0.9.3` exit 0，注册表 `DisplayVersion 0.9.3`；安装版 `v0.9.3 · 候选版`、5 本书、无 DEV hook、设置页三个下拉与 Key 掩码正常、零 console error；静默卸载 exit 0，目录、注册表项与进程均清理。
- 生产版复验：核心回归 **26/26**、CSP EPUB 标注 **12/12**、AI 设置区 **15/15**（含思考模式落盘一致、真实 DeepSeek 连接 178 ms）；生产包真实划词解释 142 字、197 ms 返回。

### 5.6 思考模式与真实 Provider 全动作回归（0.9.3）

- **改动**：设置「高级」新增思考模式下拉（自动 / 关闭），`AiSettings.thinkingMode` 经 `providerConfig` 映射为 `AiProviderConfig.thinking`；Rust 校验 `enabled|disabled` 后写入请求体 `thinking: {"type": …}`，缺省不发送，自定义服务商不传。
- **验证**：关闭思考后连接测试 324 ms；真实 DeepSeek 翻译 40 字/首字 63 ms、总结 118 字/59 ms、解释 244 字/60 ms、提问 64 字、多轮英文追问、停止生成状态“已停止”、AI 回答存笔记并删除归零；生产包解释 142 字/197 ms。
- **未做**：`delta.reasoning_content` 展示、`reasoning_effort` 透传、401/429/超时真实构造。

### 5.5 AI Provider 设置区与真实 DeepSeek（0.9.2）

- **背景**：用户反馈“保存了 API Key，当时能用，重新打开就连不上，也不知道保存了哪个 Key”。核查发现 0.9.1 设置页把「保存 Key」与「保存连接配置」分成两个按钮，只点前者时 `settings.json` 的 `aiSettings` 仍是 OpenAI 默认值（`https://api.openai.com/v1` / `gpt-4o-mini`），重启后 Base URL 回落，DeepSeek 的 Key 自然失效。
- **改动**：新增 `src/services/aiProviders.ts` 服务商预设；`AiSettings` 增加 `provider`；设置页改为“服务商下拉 + 模型下拉 + Key + 单一保存并测试”；新增后端 `secret_hint` 显示 Key 末四位；默认值改为 DeepSeek 并把输出上限默认抬到 4096。
- **验证**：`pnpm typecheck` 通过；开发版旧配置被正确推断为“自定义”，切换 DeepSeek 后保存并测试 297 ms 成功；`settings.json` 落盘 `baseUrl https://api.deepseek.com`、`model deepseek-flash`、`provider deepseek`、`maxOutputTokens 4096`；重启后配置与 Key 状态恢复，复测 195 ms。真实 DeepSeek 划词「解释」首字约 1.0 s、回答 288 字完整、零 console error。
- **未覆盖**：思考模式下的长回答、其余三种划词动作的真实 Provider 回归；`thinking` 参数尚未透传（KI-31）。

## 6. 兼容性

| 环境 | 结果 |
|---|---|
| Windows 11 家庭中文版 build 26300，x64 | 通过：便携版、NSIS 静默安装、安装版启动、静默卸载 |
| 干净 Windows 11 | **未验证** |
| 干净 Windows 10 | **未验证** |
| 旧版 WebView2 | **未验证** |
| 无 WebView2 | **安装包已内置引导程序**（0.9.1），安装阶段会尝试自动补齐；该路径未在真正缺 Runtime 的机器上实测。绿色版不含引导，仍需预装 |
| 代码签名/SmartScreen | 未签名，可能提示未知发布者 |

本机 HyperVisorPresent=true，但未发现 VirtualBox/VMware、无 Hyper-V 管理工具、`Get-WindowsOptionalFeature` 需提升、无 Windows ISO，因此无法在本任务内补干净环境验证。

## 7. 未完成与风险

1. **KI-01 干净 Windows 10/11 未验证**：1.0.0 的硬性前置条件。
2. **KI-02 未签名**：正式分发前需要证书与时间戳。
3. **KI-04 真实 Provider 未在发布包复验**：45/45 使用本地模拟 Provider；真实鉴权、SSE 格式、限额行为仍需真实 Key。
4. 自动更新未接入；MSI 未产出；OCR、全文搜索、统计、笔记导出未实现。
5. 安装/卸载与运行中的应用冲突时会等待；已写入使用说明与已知问题。
6. 未实现持久化日志，排障只能依赖界面错误与复现步骤；文档已如实标注。
7. 便携版数据仍在 `%APPDATA%`，不是数据随身携带的真便携。

## 8. 复验命令

```powershell
cd F:\vibeCoding\ReadFlow
pnpm typecheck
pnpm build
pnpm tauri build --bundles nsis

# 开发版 1420 启动后：
node scripts/e2e-phase8.mjs
node scripts/check-samples-all.mjs

# 启动生产/便携 exe 并开启 CDP 9222 后：
node scripts/check-prod-phase8.mjs
node scripts/check-prod-phase8-regression.mjs
node scripts/check-prod-epub-csp.mjs

# 安装/卸载（先完全退出 ReadFlow）
$dir='F:\vibeCoding\ReadFlow\artifacts\phase8\install-test'
Start-Process 'release\ReadFlow_0.9.3_x64-setup.exe' -ArgumentList @('/S', "/D=$dir") -Wait
Start-Process "$dir\uninstall.exe" -ArgumentList '/S' -Wait

Get-FileHash release\ReadFlow_0.9.3_x64-setup.exe -Algorithm SHA256
Get-FileHash release\ReadFlow_0.9.3_x64-portable.zip -Algorithm SHA256
Get-FileHash release\ReadFlow_0.9.3_portable\ReadFlow.exe -Algorithm SHA256
```

## 9. 验收结论

- 阶段 6 的测试、打包、文档与当前实机验证已完成，产物可作为**受控试用发布候选 0.9.3**。0.9.2 重做了 AI 设置区（服务商与模型下拉、Key 掩码、单一保存并测试），0.9.3 补上思考模式开关，并用真实 DeepSeek 跑通四类划词动作、多轮追问、停止生成与存笔记。
- 0.9.3 仍不满足“干净 Windows 环境可运行”的 PRD 验收第 7 条，因此不能宣称 1.0.0 正式发布。
- 正式 1.0.0 的准入条件：干净 Windows 10/11 安装/启动/卸载通过（含真正缺少 WebView2 的机器）；真实 Provider 复验；决定代码签名与自动更新；关闭 `KNOWN_ISSUES.md` 中的发布阻断项。
