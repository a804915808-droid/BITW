# manga-colorize — DSH skill

把黑白漫画页上色的本地流程做成 DeepSeek Harness (DSH) skill：ComfyUI + MOSS-Image 系模型（Moody-Moss-Mix fp8）+ `moss_colorize_v5` 上色 LoRA + `sks_fukki_v2b_step900` 角色 LoRA。

## 目录

| 路径 | 内容 |
|---|---|
| `SKILL.md` | skill 主文件：固定路径、工作流、命令、采样参数、排障要点 |
| `references/captions.md` | 角色配色、服装颜色、蝴蝶结/带子全红规则、特殊页 caption |
| `references/troubleshooting.md` | ComfyUI 启动、显存 OOM、ref_cache、断点续跑细节 |
| `scripts/moss_colorize_api.py` | 单页上色（ComfyUI API：上传 → MOSS i2i → 采样 → 下载） |
| `scripts/moss_pipeline_001_214.py` | 整本批量：manifest 断点续跑 + 自动重启 ComfyUI + 复制到 `上色版` + 全部完成后关机 |
| `scripts/moss_fix_191_198.py` | 修页示例（把 caption 写死为指定服装颜色后重跑） |
| `scripts/upscale.py` | 放大回原页尺寸（LANCZOS + UnsharpMask） |

> `SKILL.md` 里的路径是搭建时的本机绝对路径（ComfyUI 在 `F:\ComfyUI-aki-v3`，脚本在 `manga-color\`），换机器时按实际目录改；`scripts/` 是从工作区复制过来的同版本副本。

## 安装

把本仓库的 `SKILL.md` 和 `references/` 放到 DSH 的 user skill 目录：

```
~/.dsh/skills/manga-colorize/SKILL.md
~/.dsh/skills/manga-colorize/references/captions.md
~/.dsh/skills/manga-colorize/references/troubleshooting.md
```

（项目级可放 `<project>/.dsh/skills/manga-colorize/`。）DSH 会自动发现，重启对话或等下一轮 catalogs 刷新后即可用 `manga-colorize`。

## 依赖

- ComfyUI（含 ComfyUI-MOSS-Toolkit 节点）监听 `127.0.0.1:8188`
- `Moody-Moss-Mix-V7.1_00001__clean-fp8.safetensors`、`qwen3.5_9b_int8_convrot.safetensors`、`flux2-vae.safetensors`
- `moss_colorize_v5.safetensors`、`sks_fukki_v2b_step900.safetensors`
- Python 3（仅用标准库即可跑 `moss_colorize_api.py`）
