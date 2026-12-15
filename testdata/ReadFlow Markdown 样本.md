# ReadFlow Markdown 样本

这是一份用于验证 **Markdown 解析** 与书架导入的测试文档。

## 第一章 标题与段落

Markdown 阅读器在阶段 2 接入，将支持标题锚点与字符偏移定位。

> 阅读是一种安静的力量。

## 第二章 列表与表格

| 功能 | 状态 |
| --- | --- |
| 书架导入 | 阶段 1 |
| Markdown 渲染 | 阶段 2 |
| 高亮与批注 | 阶段 3 |

### 待办

1. 解析标题生成目录
2. 渲染表格与引用
3. 显示代码块

## 第三章 代码

```ts
export function greet(name: string): string {
  return `你好，${name}`;
}
```

## 第四章 图片与嵌套

- 外层
  - 内层 A
  - 内层 B

![占位图](../spikes/tauri-smoke/public/tauri.svg)
