# 两台 Windows 电脑通过 Tailscale 和 SSH 连接

两端都要安装 [Tailscale](https://tailscale.com/download/windows)，登录同一私人网络。脚本缺少客户端时打开官方下载页，安装登录后重新执行。无需路由器端口映射。以下命令都在本目录的 PowerShell 中运行。不要把私钥、登录信息、实际 IP 或设备名提交到仓库。

## 公司电脑

使用生成密钥的 Windows 账户执行 `.\Company.ps1`。记下显示的公司 Tailscale IPv4 地址，再运行以下命令，单独保存 SHA256 指纹供家里核对。

```powershell
ssh-keygen.exe -lf "$env:USERPROFILE\.ssh\bitw_home_ed25519.pub"
```

## 家里电脑

拉取仓库，核对脚本后，用准备远程登录的本地管理员账户打开管理员 PowerShell。运行以下命令，在提示中依次输入公司电脑的 Tailscale IPv4 和从公司电脑单独保存的 SHA256 指纹（含 SHA256: 前缀）。

```powershell
.\Home.ps1
```

脚本会安装 Windows OpenSSH Server，使用 TCP 22222 和指定公钥，限制来源地址，配置防火墙和自动启动。已有其他 SSH 配置时会退出。连接后获得该本地管理员账户的权限。保存显示的 Home IP、UserName 和主机 ED25519 指纹。需要注销后保持在线时，在 Tailscale 托盘菜单的 Preferences 中启用 Run unattended。关机或睡眠期间无法连接。

## 从公司连接

```powershell
.\Company.ps1 -HomeIP (Read-Host 'Home IP') -UserName (Read-Host 'Home UserName')
```

首次连接时，将 SSH 提示的指纹和家里显示的主机指纹逐字核对，一致才输入 yes。进入终端后运行 hostname 和 whoami，核对目标后输入 exit 退出。两端都在线时才能测试。地址变化后需重新配对。

## 停用此脚本新建的服务

在家里电脑的管理员 PowerShell 执行以下命令。只适用于由本脚本新建且仍专用的 SSH 服务。

```powershell
Stop-Service sshd
Set-Service sshd -StartupType Disabled
Remove-NetFirewallRule -Name BITW-Home-SSH
```
