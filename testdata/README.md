# 测试样本

本目录只存放自建样本，不含版权书籍。阶段 1–5 使用 5 本基线样书验收；0.9.0 发布准备把样本扩到 **EPUB / PDF / TXT / Markdown 各 5 个**，覆盖无封面、单章、长章节、极简元数据、100 页、双栏、扫描版、GB18030、4MB 文本、深目录、无标题与大文档；0.9.1–0.9.3 沿用同一套样本。执行记录见 `docs/TEST_PLAN.md`。

## EPUB（5）

| 文件 | 大小 | 内容/用途 |
|---|---:|---|
| `ReadFlow 验证样书.epub` | 37,017 B | 3 章中文正文；OPF 含 `cover-image` 与 600×800 JPEG 封面；标题/作者/目录/CFI 基线 |
| `ReadFlow EPUB 无封面样本.epub` | 3,466 B | 无封面、2 章；验证封面缺失时书架占位不报错 |
| `ReadFlow EPUB 单章样本.epub` | 22,423 B | 仅 1 章；验证单章目录与首/末章翻页边界 |
| `ReadFlow EPUB 长章节样本.epub` | 27,161 B | 单章 1200 段；验证长章节渲染、目录跳转与打开耗时 |
| `ReadFlow EPUB 极简样本.epub` | 3,430 B | 仅 mimetype/container/content.opf/一章，无 nav、无 metadata 细节；验证降级路径 |

## PDF（5）

| 文件 | 大小 | 内容/用途 |
|---|---:|---|
| `ReadFlow PDF 样本.pdf` | 1,862 B | 3 页纯文本；元数据与首页封面渲染基线 |
| `ReadFlow PDF 多页样本.pdf` | 66,179 B | 8 页、两级目录、嵌入中文字体；连续滚动、页码、缩放与文本层基线 |
| `ReadFlow PDF 100页性能样本.pdf` | 82,614 B | 100 页、页内目录；首屏耗时、100 个页槽、跳到第 81 页、滚到底 |
| `ReadFlow PDF 双栏样本.pdf` | 7,416 B | 2 页双栏排版；验证文本层按栏顺序归一化，不把左右栏拼成一行 |
| `ReadFlow PDF 扫描样本.pdf` | 177,717 B | 2 页纯图像、无文本层；验证“扫描版 PDF”提示与 0 个可选 span |

## TXT（5）

| 文件 | 大小 | 内容/用途 |
|---|---:|---|
| `ReadFlow TXT 样本.txt` | 423 B | UTF-8 中文 3 章；文件名回退与编码探测 |
| `ReadFlow TXT 阅读样本.txt` | 7,812 B | UTF-8 中文 10 章；目录、滚动、翻页与位置恢复 |
| `ReadFlow TXT GBK 样本.txt` | 5,405 B | GBK 中文 10 章；GBK 解码 |
| `ReadFlow TXT GB18030 样本.txt` | 33,404 B | GB18030 中文 30 章；GB18030 解码、无替换字符 |
| `ReadFlow TXT 大文件样本.txt` | 4,000,590 B | 约 4MB UTF-8、861 章、12054 段；首屏性能、章节目录与滚到底 |

## Markdown（5）

| 文件 | 大小 | 内容/用途 |
|---|---:|---|
| `ReadFlow Markdown 样本.md` | 729 B | 标题、引用、表格、列表、代码块；首个 H1 提取 |
| `ReadFlow Markdown 阅读样本.md` | 3,851 B | H1 + 8 个 H2 + H3、表格/代码/引用/列表；渲染与位置恢复 |
| `ReadFlow Markdown 深目录样本.md` | 13,634 B | 30 节、121 个标题；深目录生成与折叠 |
| `ReadFlow Markdown 无标题样本.md` | 316 B | 无 H1、仅正文段落；标题回退与目录空态 |
| `ReadFlow Markdown 大文档样本.md` | 236,012 B | 约 236KB、1201 段；大文档首屏与 DOM 渲染 |

`cover.jpg`（31,941 B）是 600×800 封面源图，供 `scripts/make-epub-cover.py` 重新打包 EPUB 使用，不计入四格式样本。

## 生成与重建

```powershell
python scripts/make-text-samples.py   # TXT / Markdown 基线
python scripts/make-pdf-sample.py     # 8 页 PDF 基线
python scripts/make-release-samples.py # 0.9.0 新增 12 个样本 + 可重建其余样本
```

`make-release-samples.py` 不依赖第三方库，直接用标准库写 PDF、EPUB ZIP 与 TXT/Markdown；扫描版 PDF 用内嵌灰度图像流模拟无文本层。

## 重新生成/修改 EPUB 封面

```powershell
python scripts/make-epub-cover.py
```

脚本会读取现有 EPUB、注入 `OEBPS/cover.jpg` 与 OPF `cover-image` 元数据，并保持 `mimetype` 为 ZIP 首项（STORED）。原文件会被替换，建议先备份。

## 验收时产生的临时文件

- `scripts/e2e-phase1.mjs` 会在本目录创建 `moved-copy.epub` 与 `hash-mismatch.epub`，结束删除并恢复临时改名的 TXT。
- `scripts/check-samples-all.mjs` 会导入 15 个缺失样本并逐一打开全部 20 个样本，结束只删除新增书籍记录，**不改动/删除原文件**。
- `scripts/e2e-phase8.mjs` 会把 12 个新增样本临时移出/导入，结束时恢复 `testdata` 原文件并删除书籍记录；若中途异常退出，先检查 `testdata` 是否缺文件，再从 `artifacts/phase8` 日志定位。

## 注意

- 不要把真实书籍放进本目录或测试数据库。
- E2E 会写入并删除书籍记录；`scripts/e2e-phase5.mjs` 会清空测试库标注并创建真实备份到 `artifacts/phase5/backup-runs/`；`scripts/e2e-phase6.mjs` 会清空所选书籍 AI 会话并自动启动 8798 端口的模拟 Provider；`scripts/e2e-phase7.mjs`、`scripts/e2e-phase8.mjs`、`scripts/check-prod-phase8*.mjs` 会清空测试笔记、TXT 标注、AI 会话和测试 Key。运行前确认 `%APPDATA%\com.readflow.app\readflow.db` 是测试库。
- AI 验收不调用真实模型：`scripts/mock-ai-provider.mjs` 在本地返回 SSE/JSON；只记录消息体与“是否带 Authorization”，不记录 Key 原文。
- 安装包验收使用 `release/ReadFlow_0.9.3_x64-setup.exe`（内置 WebView2 引导程序）；安装/卸载测试目录使用 `artifacts/phase8/install-0.9.1b`，验收后已卸载清理。
