---
name: manga-colorize
description: 用本地 ComfyUI 的 MOSS-Image 流程给黑白漫画页上色（Moody-Moss-Mix fp8 + moss_colorize_v5 任务 LoRA + sks 角色 LoRA v2b）。覆盖单页试色、整本批量、断点续跑、caption 配色规则（角色发色瞳色、服装、所有蝴蝶结改红）以及显存 OOM / ComfyUI 启动卡住等排障。
whenToUse: 用户要求给黑白漫画上色、整本批量上色、修改已上色页的服装颜色、写角色的颜色 caption，或排查本地 MOSS/ComfyUI 上色流程时。
---

# 黑白漫画上色（MOSS-Image）

## 核心思路

- 黑白页**本身**作为 `MOSSi2iReference` 的参考（VAE latent），不是色卡。
- 颜色全靠 caption 里的 colour tags 控制；色卡 / 彩图只用来写 caption。
- 任务 LoRA `moss_colorize_v5` 负责“上色这件事”；角色 LoRA `sks_fukki_v2b_step900`（权重 1.0）作为可选身份增强，caption 里带触发词 `sks_fukki`。
- 输出是重绘的彩页（不是 chroma 叠加），1024 面积 → 约 864×1216；需要原页尺寸再 upscale。

## 固定路径

| 项 | 路径 |
|---|---|
| ComfyUI | `F:\ComfyUI-aki-v3\ComfyUI`（python：`F:\ComfyUI-aki-v3\python\python.exe`，端口 8188） |
| DiT | `models\diffusion_models\Moody-Moss-Mix-V7.1_00001__clean-fp8.safetensors` |
| 文本编码器 | `models\text_encoders\qwen3.5_9b_int8_convrot.safetensors` |
| VAE | `models\vae\flux2-vae.safetensors` |
| 上色 LoRA | `models\loras\moss_colorize_v5.safetensors` |
| 角色 LoRA v2b | `models\loras\sks_fukki_v2b_step900.safetensors`（源在 `H:\DSH\models\moss-image\lora\sks-v2b\lora_step900.safetensors`，缺了就从这里复制过去） |
| 脚本 | `C:\Users\Administrator.DESKTOP-81O2MDC\Documents\deepseek-harness\default-workspace\manga-color\` |
| 单页脚本 | `moss_colorize_api.py` |
| 整本流水线 | `moss_pipeline_001_214.py`（断点续跑 + 自动重启 ComfyUI + 复制到上色版 + 全部完成后 `shutdown /s /t 180`） |
| 色卡/规则 | `manga-color\palettes\fukki_color_card_01.json` |
| 本项目书目录 | `E:\1新建文件夹\auto_create@2023.2.10 01.01.44 (753)\聽說新任風紀委員長胸部很大這回事 + 學生會長\`，黑白页在 `新建文件夹\`（001–253），输出在 `上色版\NNN.png` |

## 工作流

1. **确认 ComfyUI 在跑**：`GET http://127.0.0.1:8188/system_stats`。没跑就按 AGENTS.md 的规矩先说清楚再启动（当前本机 `danger-full-access`、批准 never ask）：
   - 后台运行 `python main.py`（cwd `F:\ComfyUI-aki-v3\ComfyUI`），**不要**加 `--disable-dynamic-vram` 或 `--lowvram`（见排障）。
   - 必须把该进程的 `TEMP`/`TMP` 指向 `C:\Users\Administrator.DESKTOP-81O2MDC\AppData\Local\Temp`，否则启动时卡在 `nodes_trellis2.py`。
   - 启动约 40–70 秒；等 `/system_stats` 返回 200。
2. **写 caption**：`comic` 开头 + 角色/服装颜色标签。角色发色瞳色与全局规则见 `references/captions.md`。**画面里出现的服装颜色要明写**（如 `white gym shirt, black shorts`、`navy blue one-piece school swimsuit, white trim`），不写就会每页随机。
3. **单页**：
   ```powershell
   cd C:\Users\Administrator.DESKTOP-81O2MDC\Documents\deepseek-harness\default-workspace\manga-color
   python moss_colorize_api.py --image "<黑白页路径>" --caption "comic, 1girl, high ponytail, dark brown hair, purple eyes, black-framed glasses, pale skin, red bow tie, sks_fukki" --name 099_test --seed 450099 --resolution 1024 --steps 50 --cfg 3.0 --character-lora sks_fukki_v2b_step900.safetensors --character-strength 1.0 --out out_moss
   ```
   `moss_colorize_api.build_workflow` 会自动把 `black/charcoal/dark bow tie` 改写为 `red bow tie`（全局蝴蝶结红色规则）。
4. **整本批量**：改 `moss_pipeline_001_214.py` 的 `caption_for(n)`（或直接改对应 `out_moss\batch_*_xx\manifest.json` 里的 `caption`），后台跑并轮询 job 输出；脚本按 `manifest.json` 续跑，已 `ok` 的页自动跳过。完成后检查 E: `上色版` 214 张齐全。
5. **改色 / 修页**：只重跑需要改的页（把 caption 写明确，如服装颜色），保存到 `out_moss\fix_...`，确认后覆盖 `上色版\NNN.png`，并把新 caption 写回 manifest 和 `caption_for()`，避免以后重跑退回旧配色。可参考 `moss_fix_191_198.py`。
6. **放大回原尺寸**（可选）：`python upscale.py --src a.png --out a_1280.png --width 1280 --height 1811`（LANCZOS + UnsharpMask）。

## 采样参数（当前默认）

- `MossSpectrumKSampler`：50 步，CFG 3，`er_sde` + `normal`，shift 5，`uncond_skip_layers "22"`，spectrum 开，flex_window 0.5，denoise 1.0
- `MOSSi2iReference`：`moss_colorize_v5`，strength 1.0，`resolution` 1024，task `auto`，**`ref_cache="cpu"`**（防 OOM 的关键）
- 角色 LoRA：`sks_fukki_v2b_step900.safetensors`，strength 1.0（小于 0.6 基本无效果；1.0 时在双人同框页会把另一角色的绿眼染紫，介意时该页去掉该 LoRA 或降权重）
- 种子：每页固定 `450000 + 页码`

## 排障（详见 `references/troubleshooting.md`）

- 启动卡住 / 无输出：TEMP 沙箱目录导致 numba 缓存卡死 → 设 TEMP=TMP=用户 Temp 目录。
- CUDA OOM / 500 / 连接拒绝：等价的修法是 `ref_cache="cpu"` + 默认 dynamic VRAM；遇到 500 或断开，杀掉 8188 监听进程再重启 ComfyUI（流水线脚本已自动做）。
- 不要用 `--lowvram`（文本编码器跑 CPU，每页约 2 分钟）或 `--disable-dynamic-vram`（几乎每页 OOM）。
- manifest 的页 key 必须补零三位的 `"001"` 格式，否则续跑判定失败会把已完成的页重跑一遍。
- `moss_pipeline_001_214.py` 结束时只有在 001–214 全部 `ok` 才执行 `shutdown /s /t 180`；统计 ok 时只数 `"001"`–`"214"` 这些 key。

## 资源

- `references/captions.md` — 角色配色、服装颜色、蝴蝶结全局红色规则、已发现的特殊页 caption。
- `references/troubleshooting.md` — 启动、显存、ComfyUI 崩溃的处理细节。
- 色卡与彩图样例：`manga-color\palettes\fukki_color_card_01.json`；`委员长LORA图\`、`会长LORA图\` 里的整页彩图是颜色依据。
