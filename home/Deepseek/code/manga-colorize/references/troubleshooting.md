# 排障笔记

## ComfyUI 启动

- 启动方式：在 `F:\ComfyUI-aki-v3\ComfyUI` 下用 `F:\ComfyUI-aki-v3\python\python.exe main.py` 后台跑（端口 8188，默认 dynamic VRAM）。
- **TEMP 陷阱**：DSH 默认把进程 TEMP 指到 `G:\C\Temp\dsh-...`，ComfyUI 导入 `nodes_trellis2.py` → `nodes_mesh_postprocess` → `uv_unwrap\pack.py` 时 numba 缓存创建临时文件会卡死且日志停在 “Trying to load … nodes_trellis2.py”。启动前把 `TEMP`/`TMP` 设成 `C:\Users\Administrator.DESKTOP-81O2MDC\AppData\Local\Temp`。
- 启动通常 40–70 秒；轮询 `GET /system_stats` 直到 200。

## 显存模式（16 GB RTX 4080 SUPER）

| 模式 | 行为 |
|---|---|
| 默认（dynamic VRAM）+ `ref_cache="cpu"` | **采用**：每页约 40–50 s，连续 214 页无失败 |
| 默认 + `ref_cache="gpu"` | 约 6 页后 VAE decode 处 `Fatal Python error: Aborted` |
| `--disable-dynamic-vram` + `ref_cache="gpu"` | 约每页/隔几页 CUDA OOM，服务 500 |
| `--disable-dynamic-vram --lowvram` | 每页约 2 分钟（文本编码器跑 CPU） |

`ref_cache` 是 `moss_colorize_api.build_workflow(..., ref_cache="cpu")` 参数（`MOSSi2iReference` 节点）。

## OOM / 连接失败之后

- 批量脚本 `moss_pipeline_001_214.py` 捕获异常后 `kill_comfy()`（按 8188 监听端口 taskkill）+ 下一页 `ensure_server()` 重启。
- 手工处理：`netstat -ano | findstr :8188` 找 PID → `taskkill /F /PID`，再重新后台启动。
- 页失败记录在 `out_moss\batch_*\manifest.json` 的 `status: error`，重跑会自动重试（`ok` 且文件存在才跳过）。
- manifest key 必须三位补零（`"001"`…），否则续跑判定失效、全部重跑一遍。

## 输出

- 脚本先写 `manga-color\out_moss\batch_*\NNN.png`，再原子复制到书目录的 `上色版\NNN.png`。
- 分辨率按 1024 面积 → 约 864×1216；用 `manga-color\upscale.py` 放大到 1280×1811 或 2560 长边。
- 全部 001–214 `ok` 后 `moss_pipeline_001_214.py` 执行 `shutdown /s /t 180`；统计时只数 `"001"`–`"214"`。

## 修页

- 只重跑要改的页，caption 写清楚颜色（服装色要明写），结果保存到 `out_moss\fix_*`，校对后覆盖 `上色版\NNN.png`，并同步写回 manifest 的 `caption` 和脚本 `caption_for()`。
- 例：`moss_fix_191_198.py`（191 白体操服、194–198 藏青校泳衣）。
- 生图服务失败时可改走本地逐像素改色（如 `recolor_bows.py` 改蝴蝶结颜色），但仅限确定颜色的小件。
