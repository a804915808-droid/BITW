# company

本目录存放 **这台电脑** 上各个 AI 助手产出的内容。按 **产出者** 分目录，互不混放。

| 目录 | 产出者 | 放什么 |
|---|---|---|
| `Deepseek/` | DeepSeek Harness（DSH） | 会话导出 Markdown、DSH 辅助脚本、DSH 生成的交付物 |
| `CODEX/` | Codex（OpenAI） | Codex 生成的代码、补丁、重构与评审说明 |
| `WorkBuddy/` | WorkBuddy | WorkBuddy 生成的报告、清单、记录、数据表 |

## 分发规则

1. **按"谁产出的"分，不按"是什么类型"分**。同一个 `.md`，DSH 产出的进 `Deepseek/`，Codex 产出的进 `CODEX/`。
2. 一件事横跨多个产出者时，各放各自的目录，文件名带**同一个任务标识**（如 `2026-12-14-BITW-*`），方便对照。
3. 新目录必须先写 `README.md` 再往里放东西——git 不跟踪空目录，README 就是骨架，也顺便说明归属。
4. 来源不明的东西不要随手丢进来，先确认产出者。

## 不放这里的

- 凭据与机器配置（`.credentials*`、`cookies.db`、订阅/节点 yaml、`.dsh-web/`）——仓库根的 `.gitignore` 已经拦住，别用 `git add -f` 强行加
- 抓取缓存、大二进制（模型、视频、安装包）