# scripts 目录说明

根目录只保留会被命令、文档或门禁直接引用的脚本；一次性手工探针统一放进 `diagnostics/`。

## 根目录

| 类别 | 脚本 |
| --- | --- |
| 构建与同步 | `copy-pdf-assets.mjs` |
| 门禁检查（不启动应用） | `check-text-locate.mjs`、`check-locate-export.mjs`、`check-update.mjs` |
| 隔离 E2E 运行器 | `e2e-isolated.mjs`（`pnpm test:e2e <脚本名>`） |
| 开发版 E2E | `e2e-phase1.mjs` … `e2e-phase9.mjs`、`check-epub-regression.mjs`、`check-error-display.mjs`、`check-samples-all.mjs`、`ui-actions.mjs`、`check-persistence.mjs`、`capture-states.mjs` |
| 生产版验收（需单独启动已打包 exe） | `check-prod*.mjs`、`check-restore-phase5.mjs` |
| 测试辅助 | `mock-ai-provider.mjs`、`make-*.py` |

## diagnostics/

手工排查用的 PDF / TXT 探针，不进入门禁，也不被自动化流程调用：

`pdf-debug.mjs`、`pdf-end.mjs`、`pdf-features.mjs`、`pdf-geometry.mjs`、`pdf-reimport.mjs`、`pdf-resume.mjs`、`pdf-select.mjs`、`pdf-set-end.mjs`、`pdf-smoke.mjs`、`text-debug.mjs`、`text-smoke.mjs`。

这些探针同样依赖开发版窗口与 CDP 端口 9222，运行前先启动 `pnpm tauri dev`。