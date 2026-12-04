## Suno V3 创作场景与 34 模型动作链

8.0.0 起全面切换至 V3 统一端点（`POST /v3/task/submit`、`GET /v3/task/{id}`），默认创作入口模型为 **`suno/music`**（默认 `mv: "chirp-v6"`）。旧 `/e/v1` 型号 `suno-v6` / `suno-v6-wild` / `suno-v6-mini` 已隐藏退役；若用户显式传入这些旧 ID，CLI 会直接报错并提示迁移至 `suno/music`，不静默替换。

### 三类初始创作场景（`suno/music`）

| 场景 | `operation` | `prompt` 映射与模式 |
| --- | --- | --- |
| 按描述生成歌曲 | `music-description` | 自然语言主题与风格描述，Suno 自动作词演唱 |
| 已有歌词谱曲演唱 | `music-lyrics` | 保留用户完整原词（不代写、不删减） |
| 纯音乐／背景配乐 | `music-instrumental` | 风格、氛围、乐器与场景（纯音乐标志生效） |

```json
{
  "operation": "music-lyrics",
  "original_request": "请用这份歌词生成一首温暖的民谣，保留原词",
  "prompt": "[Verse]\n远方的灯还亮着\n[Chorus]\n我们沿着河流回家",
  "requirements": {
    "style": "warm acoustic folk",
    "title": "沿着河流",
    "mv": "chirp-v6"
  }
}
```

### Suno 全套 34 个 V3 动作模型与多步衔接

除初始生成 `suno/music` 外，平台提供完整 Suno V3 动作链模型，每个模型的精确字段与约束由路线 C 按需通过 `describe --model <id>` 实时拉取：

- **续写、拼接与重塑**：`suno/extend`、`suno/concat`、`suno/cover`、`suno/upload-cover`、`suno/upload-extend`、`suno/replace-section`、`suno/remaster`、`suno/mashup`、`suno/adjust-speed`；
- **人声、伴奏、分轨与角色音色**：`suno/add-vocals`、`suno/add-instrumental`、`suno/add-stem`、`suno/stems`、`suno/stems-all`、`suno/vox`、`suno/persona`、`suno/create-voice`、`suno/create-model`；
- **歌词、标签、MIDI、MV 与辅助工具**：`suno/lyrics`、`suno/aligned-lyrics`、`suno/upsample-tags`、`suno/gen-midi`、`suno/download`、`suno/video`、`suno/video-extend`、`suno/fade`、`suno/waveform`、`suno/inspo`、`suno/sample`、`suno/sounds`、`suno/image-to-song`、`suno/video-to-song`。

#### 多步动作链实体传递与双曲消歧

- `suno/music` 完成交付后，CLI 会自动把全部 `data.musics[].music_id` 持久化到 `run.json` / `task.json` 的 `entities` 字段（完整保留原始 ID 与前缀）。
- 发起后续动作（如 `suno/extend`、`suno/stems`、`suno/video`）时，在请求 JSON 中传 `from_record: "<前序 run.json 路径>"`：
  - 若前序记录仅含 1 个实体，CLI 自动回填所需 `music_id`；
  - **若前序一次返回 2 首歌曲且未传 `entity_index`（0 或 1）或显式 `music_id`，CLI 停下返回 `entity_selection_required` 及全部曲目候选列表，绝不盲选第一首**；
  - 对 `requiresEntityOptional: true` 的模型（如 `suno/stems`），既可从前序 `music_id` 衔接，也可直接传外部 `audio_url`。

### 同步直出、定价倍率与交付规则

- **同步直出模型**：`suno/lyrics`、`suno/upsample-tags`、`suno/fade`、`suno/waveform` 等若在 `POST /v3/task/submit` 直接返回 `status: "SUCCESS"`，CLI 立即保存文本/JSON/音频产物并完成 `delivery_check`，无需额外轮询。
- **`max_mode` 与双曲折算**：`max_mode: true` 会将单次价格乘以 `2`（默认不自动开启）；`suno/music` 一次产出 2 首时按实际成功首数部分折算（`partialSuccessProrated`），`plan` 会展示实时同口径估价与分组倍率区间。
- 一次返回 1 首或 2 首独立音轨时分别保存交付，不为补齐第二首或下载失败重新生成；历史 `/e/v1` 记录不再恢复。
