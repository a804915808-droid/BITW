# Caption 配色参考

## 基本格式

- 漫画页 caption 以 `comic` 开头，后接 colour tags（Anima 格式）。
- 只写颜色词（`dark brown hair`、`purple eyes`），不写 hex。
- 画面中出现的服装颜色必须明写；不写就每页随机。参考：`manga-color\palettes\fukki_color_card_01.json`。

## 委员长（fukki，触发词 `sks_fukki`）

| 部位 | 值 / 标签 |
|---|---|
| 头发 | 深棕高马尾：`dark brown hair, high ponytail`（暗 #241F25 / 主 #483F42 / 高光 #7D6B6B） |
| 眼睛 | `purple eyes`（暗 #593C52 / 主 #9A78AE / 亮 #FCC6F4） |
| 眼镜 | `black-framed glasses`（#171214） |
| 皮肤 | `pale skin`（亮 #FBEAD8 / 暖影 #F9D4CB） |
| 衬衫 | `white shirt`（#FDFBFE） |
| 领结/带子 | **红色**：`red bow tie`（2026-12-15 起全部蝴蝶结和连接带子改红，覆盖旧的 001 炭黑 / 042 酒红分版） |
| 臂章 | `yellow armband`（金 #F0BA64） |
| 裙 | 黑/藏青：001 灰紫 #403E46、042 近黑 #23212D、085 藏青 #474665 |
| 其他 | `black kneehighs`（#27242B）、白色运动鞋、金圈棕带手表、黑色腕带 |
| 085 水手服版 | `navy sailor collar, red neckerchief, yellow armband`（#525274 / #944541） |

标准 caption（无特殊服装时）：

```
comic, 1girl, high ponytail, dark brown hair, purple eyes, black-framed glasses, pale skin, white shirt, red bow tie, yellow armband, sks_fukki
```

## 会长（kaichou）

长金发、绿眼（取自 `会长LORA图\087.jpg`）：`long hair, blonde hair, green eyes, pale skin`；校服为 `white shirt, navy vest, red bow tie, red armband`，藏青百褶裙。

```
comic, 1girl, long hair, blonde hair, green eyes, pale skin, white shirt, red bow tie, red armband, sks_fukki
```

双人同框：

```
comic, 2girls, long hair, blonde hair, green eyes, dark brown hair, purple eyes, black-framed glasses, pale skin, red bow tie, sks_fukki
```

## 全局规则

1. **所有蝴蝶结/领结及其带子 = 红色**。写 `red bow tie`（带子也可写 `red ribbon`）。`moss_colorize_api.normalize_caption()` 会自动把 `black bow tie` / `charcoal bow tie` / `dark bow tie` / `black ribbon bow` 改写为红色版本。
2. 服装颜色逐页写明：例如体操服 `white gym shirt, black shorts`；泳装 `navy blue one-piece school swimsuit, white trim`。否则同一套衣服在不同页会变成粉/红/黑/藏青。
3. 角色 LoRA 用 `sks_fukki_v2b_step900.safetensors`，strength 1.0，caption 末尾带 `sks_fukki`。注意：1.0 在双人同框页会把会长的绿眼带成紫色（158 实测），双人页可降到 0.3–0.5 或去掉角色 LoRA；0.3–0.6 对单人页基本无影响。
4. 颜色依据来自：`manga-color\palettes\fukki_color_card_01.json`，`委员长LORA图\`（042、085 等整页彩图），`会长LORA图\087.jpg`。

## 实际用过的特殊页 caption

| 页 | 说明 | caption 要点 |
|---|---|---|
| 022 | 便利店变装 | `dark brown hair, purple eyes, black sunglasses, pale skin, white cap, white tank top, black wristband, black choker` |
| 044 | 奶牛装 | `cow print bikini, white cow ears, black collar` |
| 191 | 体操服 | `white gym shirt, black shorts` |
| 194–198 | 校泳衣 | `navy blue one-piece school swimsuit, white trim, red bow tie` |

## 批量范围（001–214 批处理时的分组）

- 001–068：委员长标准（001–012 白色衬衫红领结；022、044 特殊）
- 069–134：会长单人；135–185：双人；186：会长；187–212：委员长；213–214：双人
