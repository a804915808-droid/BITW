# Deepseek

本目录存放 **本机（company 这台电脑）** 经由 DSH 上传的内容。

## 目录

| 路径 | 内容 |
|---|---|
| `conversations/` | 从 DSH 会话导出的 Markdown 记录，一次一个文件，命名 `<日期>-<短id>.md` |
| `tools/` | 从本机上传的 DSH 辅助脚本：导出对话、发布到仓库、提交前体检、局域网/跨网启动 Host、白名单模板 |

## 加一份新对话

```powershell
# 列出本机可导出的会话（按工作目录过滤，最新的在最前）
node .\tools\dsh-export-chat.mjs --list --cwd "C:\Users\Administrator\Documents\deepseek-harness\default-workspace"

# 只发布指定的那一个；默认写进 company/Deepseek/conversations
.\tools\dsh-publish-chat.ps1 -Session <id|latest> -Push
```

## 约束

- **只上传你显式导出的对话**：DSH 的会话库在 `%USERPROFILE%\.dsh\sessions`，不在仓库里，不导出就不会上传。
- 导出的 Markdown 含完整工具输出（命令、文件内容、可能夹带凭据），仓库必须保持 **Private**。
- 脚本从仓库任意子目录都能跑：`dsh-publish-chat.ps1` 用 `git rev-parse --show-toplevel` 定位仓库根。
- 需要连原始会话日志（可在另一台续跑）时加 `-WithLog`，但那要求两台的工作目录绝对路径一致。