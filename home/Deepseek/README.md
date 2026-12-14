# Deepseek（home）

本目录存放 **home 这台机器** 上由 **Deepseek（DeepSeek Harness）** 产出的内容，按产出类型分子目录。

| 子目录 | 类型 | 放什么 |
|---|---|---|
| `conversations/` | 对话记录 | DSH 会话导出、Codex 会话记录、WorkBuddy 任务单导出 |
| `code/` | 代码与脚本 | ps1 / mjs / py / js / patch / 配置模板 / 完整项目目录 |
| `docs/` | 文档与报告 | md / docx / pdf / 方案 / 复盘 / 页面快照 |
| `data/` | 表格与数据 | xlsx / csv / json 数据集 / 清单 |

## 规则

1. 先认产出者（本目录），再认类型（子目录）。
2. 命名 `<日期>-<主题>.<扩展名>`，同一件事跨目录用同一主题词。
3. 与 `company/` 的区别只有**哪台机器产出的**，分类规则完全一致。
4. 凭据、机器配置、抓取缓存、大二进制不进门。