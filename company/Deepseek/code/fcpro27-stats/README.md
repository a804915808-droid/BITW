# FC Pro 27 · 职业选手用卡统计（按比赛日期）

把 FC Pro Open 27 的 Matchday 1 / Matchday 2 职业选手阵容，汇总成可筛选、可下钻的球员使用榜。

- **本地打开**：`site/index.html` 双击即可（数据在 `site/data.json`，无需服务）
- **在线浏览**：`start.ps1` 一键启动本地服务 + cloudflared 公网隧道

## 目录

```
fcpro27-stats/
├─ site/                 # 静态站点（直接部署这些文件即可）
│  ├─ index.html
│  ├─ app.js
│  ├─ styles.css
│  ├─ data.json
│  ├─ data.js            # 同一份数据，供 file:// 直接打开
│  └─ img/               # 卡图（73 张，约 3 MB，已本地化）
├─ build/
│  ├─ fetch_data.py      # 数据抓取 + 生成 data.json
│  └─ .cache/            # 接口缓存（可删，删除后重跑会重新抓）
├─ tools/cloudflared.exe # 公网隧道客户端
├─ start.ps1             # 一键启动
└─ preview.png           # 页面截图
```

## 数据来源

| 数据 | 接口 |
|---|---|
| 阵容列表（选手 → 阵容 UUID） | `draft.fcpro.com/fc-pro/fc-pro-open/<slug>/draft-gallery/` 页面 HTML |
| 单套阵容（18 张卡、首发/替补、站位） | `draft.fcpro.com/api/squads/<uuid>/` |
| 球员属性（姓名、总评、卡种、位置、卡图） | `www.fut.gg/api/fut/player-item-definitions/27/<eaId>/` |

> 卡图在构建时会下载到 `site/img/` 并由本站直接提供，不再从 fut.gg 的 CDN 加载——否则国内手机网络通常加载不出卡面。

只统计 **Competitor（职业选手）** 组提交的阵容，页面按**比赛日期**展示：

- **11.29–11.30**（2026 年）：6 套（Danipitbull33、Jafonso、ts_prodigio、Young192、Vejrgang、karimisbak）
- **11.29–12.01**（2026 年）：6 套（Umut、Tekkz、EmreYilmaz、Levyfinn、ManCityGuga、HezerS）

日期取自 draft.fcpro.com 赛事卡上的官方区间，方便后续比赛按日期累加。

每套 18 张卡（11 首发 + 7 替补），共 216 条用卡记录、65 名球员。

## 刷新数据

gallery 是实时更新的，选手陆续提交后重新跑一次即可（有缓存，只抓新增）：

```powershell
& "C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe" .\build\fetch_data.py
```

> 抓取走本机代理 `127.0.0.1:7890`（需开着 VPN）。换代理改 `build/fetch_data.py` 里的 `PROXY`。

## 本地预览

```powershell
# 方式一：直接双击 site/index.html
# 方式二：起个服务
python -m http.server 8099 --bind 127.0.0.1 --directory site
```

## 公网访问

```powershell
.\start.ps1
```

会打印形如 `https://xxx-yyy-zzz.trycloudflare.com` 的临时地址。

注意：

- 这个地址由 cloudflared 免费快速隧道生成，**每次重启都会变**，适合临时分享。
- 国内网络访问 `*.trycloudflare.com` 有时不稳定；长期使用建议换成自己的服务器/对象存储 + 域名。
- 电脑关机或隧道进程结束，公网地址即失效。

## 页面上能做什么

- 顶部按**日期**切换（`11.29–11.30`、`11.29–12.01`），最后一页是 `11.29–12.01 合计`
- 搜索球员、按位置筛选（顺序按球场站位从后往前：GK → CB → LB → RB → CM/CDM → CAM → LM/LW → RM/RW → ST；边路和中场已合并）

### 位置口径

球员卡可以同时拥有多个可用位置（主位置 + 备选位置，如 ST 卡也能踢 LW），所以角标不强制和卡面一致：

- **角标 = 选手实际使用的位置**：阵容数据里有 `positionOverride`（客串位置）时按它，没有就按卡面主位置
- 同一球员被用在不同位置时，取用得最多的那个位置作为角标
- 弹窗里会同时标出「卡面位置」，两者不同时能看出来
- 216 条用卡记录里，约有 60 条是「实际位置 ≠ 卡面位置」
- 按选用人数 / 总评 / 姓名 / 首发人数排序
- 点击任意球员卡：看是哪些职业选手用了他、首发还是替补、用过哪些卡面版本

## 加新比赛（预留）

在 `build/fetch_data.py` 顶部的 `MATCHDAYS` 里加一条即可，标签、合计、筛选都会自动跟着走：

```python
{"id": "m3", "label": "12.06–12.07", "dateLabel": "2026年12月6日–12月7日",
 "short": "12.06–12.07", "slug": "fc-pro-open-27-matchday-3"},
```

然后重跑一次 `fetch_data.py`。
