# Windows x64 便携部署

在 BITW 根目录执行 `git pull --ff-only`，进入 `company/CODEX/code/2026-12-21-gta6-runners`，双击 `deploy.cmd`。默认安装到 `%LOCALAPPDATA%\GTA6-Runners`，完成后打开文件夹。自选位置可在脚本目录执行 `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\deploy.ps1 -Destination D:\GTA6-Runners`。

| 版本及上游 | 离线包文件名 | 入口 |
| --- | --- | --- |
| [VODKA v0.9.0-rc.2 预发布版](https://github.com/skuza-oss/vodka/releases/tag/v0.9.0-rc.2) | vodka-win64.zip | VODKA-v0.9.0-rc.2\vodka-launcher.exe |
| [LMB v0.8.0](https://github.com/larp-more-better/larp-more-better/releases/tag/v0.8.0) | LarpMoreBetter-0.8.0.zip | LarpMoreBetter-0.8.0\larp-launcher.exe |

仓库只收脚本和说明。脚本优先读取同目录的原版 ZIP，缺少时从对应的 GitHub Release 下载。离线使用请先解压外层包，保留两个内层 ZIP。下载后按发布页记录的 SHA-256 校验，失败即停止。已部署的同版本会跳过，已有其他内容的目标目录不会覆盖。重装请换新目录。校验仅确认发布包一致性。

脚本不启动第三方程序，不包含游戏文件，不更改系统配置。首次使用请自行在启动器里选择游戏目录。如需保持版本，请留意启动器的自动更新设置。
