# AGENTS.md — 在本仓库工作的规则

本仓库由多台电脑、多个工具共同维护。任何在本仓库里写文件的工具（Codex、WorkBuddy、编辑器插件、
命令行 agent……）都按下面的规则来。规则同样写在各目录的 README 里，这里是一份总纲。

## 1. 目录：先认产出者，再认类型

```
company/<产出者>/<类型>/     ← 这台电脑（公司）
home/<产出者>/<类型>/        ← 另一台电脑（家里）
```

- **产出者**：`Deepseek`（DSH）、`CODEX`（Codex）、`WorkBuddy`（WorkBuddy）
- **类型**：`conversations/` `code/` `docs/` `data/`

你产出的文件放进**你自己的产出者目录**：Codex → `company/CODEX/…`，WorkBuddy → `company/WorkBuddy/…`。

类型判定：

| 类型 | 判据 | 例子 |
|---|---|---|
| `conversations/` | 会话 / 任务单的导出记录 | `2026-12-14-d003ecef.md` |
| `code/` | 能被执行的、能被工具读取的 | `.ps1 .mjs .py .js` 脚本、配置模板 |
| `docs/` | 给人读的 | `.md .docx .pdf` 报告、方案 |
| `data/` | 结构化数据与表格 | `.csv .xlsx` 清单、台账 |

其他约定：

- **项目类**（多文件互相依赖、用相对路径引用）整体放进 `code/<项目名>/`，不要拆散。
- 命名 `<日期>-<主题>.<扩展名>`，例如 `2026-12-14-bitw-rename.md`。
- 同一件事跨目录时用同一个主题词。
- 根目录只放 `.gitignore`、`AGENTS.md` 和 `company/`、`home/` 两个目录。

## 2. 提交

```powershell
git pull --rebase                              # 开工先拉
git add company/CODEX/docs/xxx.md              # 只加你自己的路径，不要 git add -A
git status --short                             # 复核
git commit -m "CODEX: 做了什么"                 # 提交信息带产出者前缀
git push
```

- 大改动 / 长期改动开分支：`codex/<topic>`、`workbuddy/<topic>`，用 PR 合回 `main`。
- 提交信息前缀：`Deepseek:` / `CODEX:` / `WorkBuddy:`，方便日后分得清谁的产出。
- 推送被拒（non-fast-forward）说明别人先推了：`git pull --rebase` 后再推。

## 3. 禁止

- `git add -f` 强行加被 `.gitignore` 忽略的文件——白名单忽略 = 不该入库。
- 提交凭据：`.credentials*`、`cookies.db`、`*_sub*.yaml`、`*.backup.yaml`、`.dsh-web/`、`*.pem`、`*.key`、`.env`。
- 提交大二进制：`*.onnx`、`*.mp4`、`*.exe`、模型、安装包（GitHub 单文件上限 100 MiB；本仓库保持小，建议单文件 < 5 MiB）。
- `git push --force` 或改写已推送的历史。
- 不经说明就修改 `.gitignore`，或往别人的产出者目录里写文件。

## 4. 白名单的注意事项

`.gitignore` 是**白名单式**的：默认全忽略，只放行点名的扩展名。

放行：`.md .txt .py .js .mjs .cjs .ps1 .cmd .bat .sh .ts .tsx .jsx .vue .go .rs .java .c .h .html .css .scss .yml .yaml .toml .ini .csv .ipynb`，以及 `package.json`、`tsconfig.json`、`*.config.json` 等少数 json。

**默认被忽略**：`.json`（多数）、`.png .jpg .xlsx .xls .docx .pdf .zip`、`node_modules/`、`__pycache__/`、`.venv/`、`*.onnx`、`*.mp4`、`*.exe`。

所以新写的 `.json` / `.png` / 表格默认**不会出现在 `git status` 里**——这是设计，不是 bug。确实需要入库时：
在 `.gitignore` **末尾**加一条 `!路径` 规则，并在提交信息里说明为什么。

## 5. 谁在写

- 远程只有一台 GitHub 仓库，两处 clone 通过 push / pull 同步。
- 推送前一定 `git pull --rebase`；同一个 clone 里不要两个工具同时做 git 写操作。
- 想区分提交者，可在运行工具时设环境变量 `GIT_AUTHOR_NAME` / `GIT_AUTHOR_EMAIL`，或依赖提交信息前缀。
