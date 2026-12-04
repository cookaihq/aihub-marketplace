## ElevenLabs V3 语音、对话、音效、音频处理、音乐与转写

8.0.0 起全面迁移至 V3 统一契约（`POST /v3/task/submit`、`GET /v3/task/{id}`、`POST /v3/task/fetch`），彻底移除旧 `/e/v1` 端点与旧型号名称。各型号实时字段与约束按需以 `describe --model <id>` 为准。

音色设计及保存候选按 [ElevenLabs 音色设计与创建](elevenlabs-voice-creation.md) 执行；预置音色浏览与收藏按 [ElevenLabs 预置音色库](elevenlabs-voices.md) 执行。

### V3 模型全集与旧型号迁移表

| 业务用途 | 8.0.0 V3 正式模型 ID | 已退役旧 ID（传入时报错指引迁移） |
| --- | --- | --- |
| 单人文本转语音（默认 TTS） | `eleven_v4/text-to-speech` | `eleven-v4-text-to-speech`、`eleven-v4`、`eleven-v4-text-to-speech-custom-voice` |
| 快速文本转语音 | `eleven_v4_turbo/text-to-speech` | `eleven-v4-turbo`、`eleven-v4-turbo-custom-voice` |
| 多音色有序对话（默认对话） | `eleven_v4/text-to-dialogue` | `eleven-v4-text-to-dialogue`、`eleven-v4-text-to-dialogue-custom-voice` |
| 单文件高精度语音转写（Scribe） | `scribe_v3/speech-to-text` | `scribe-v2`、`scribe-v3` |
| 音效与环境音生成 | `eleven_text_to_sound_v3/sound-generation` | 新增 |
| 人声分离 / 去噪 | `audio-isolation` | 新增 |
| 语音变声（Speech-to-Speech） | `eleven_multilingual_sts_v2/speech-to-speech` | 新增 |
| 多语种音视频配音 | `dubbing` | 新增 |
| ElevenLabs 音乐生成 | `music_v2_5/music` | `elevenlabs-music-v2.5` |
| 音色设计（生成试听候选） | `eleven_ttv_v3/voice-design` | `elevenlabs-voice-design` |
| 音色创建（免费保存候选） | `voice-create` | `elevenlabs-voice-create` |
| 预置音色目录（免费同步查询） | `elevenlabs/public-voices` | `GET /e/v1/configs/elevenlabs-preset-voice-id` |

旧型号不做静默替换或自动改写个人 `AIHUB_AUDIO_MODELS` / `AIHUB_MUSIC_MODELS` 配置，报错中精确列出对应 V3 新 ID。

### Speech 与 Dialogue

- **`eleven_v4/text-to-speech` / `eleven_v4_turbo/text-to-speech`**：`prompt` 原样映射为 `text`（1–10000 Unicode 字符）；`requirements.voice_id` 优先，省略时读取音频配置链中的 `AIHUB_ELEVENLABS_DEFAULT_VOICE_ID`（未配置时打开音色库由用户选择，Agent 不自行猜填）。支持已有公私音色 ID；可选 `voice_settings`（`stability`、`similarity_boost`、`clone_strength` 等，省略时不补默认，`false`/`0`/`null` 原样保留）。
- **`eleven_v4/text-to-dialogue`**：`requirements.inputs` 为有序台词数组（每段必填 `text` 与 `voice_id`），最多 10 个不同音色 ID，总文本建议不超过 2000 字符（不自动截断或拆分）；不填顶层 `prompt`。可选 `settings`（使用 `similarity` 字段）。

```json
{
  "operation": "audio-dialogue",
  "original_request": "按顺序用两个已有音色合成对话。",
  "requirements": {
    "inputs": [
      {"text": "欢迎收听。", "voice_id": "existing-first-voice-id"},
      {"text": "很高兴来到这里。", "voice_id": "existing-second-voice-id"}
    ],
    "settings": {"stability": 0, "similarity": 0.75},
    "seed": 0
  }
}
```

### 音效、人声分离、变声与配音

- **音效（`eleven_text_to_sound_v3/sound-generation`）**：传描述文本及可选时长、提示词影响力，生成环境音/音效文件。
- **人声分离（`audio-isolation`）**：传远程音频 URL（本地文件先经 V3 `upload` 上传），按输入时长估算费用。
- **变声（`eleven_multilingual_sts_v2/speech-to-speech`）**：传源音频 URL 与目标 `voice_id`，保留原语调与停顿转换声音。
- **配音（`dubbing`）**：传源音视频 URL 与目标语种（及可选源语种/说话人数），按输入时长估算费用。

### Music（`music_v2_5/music`）

- `prompt` 与 `requirements.composition_plan` 严格二选一；时长使用整数毫秒 `music_length_ms`（3000–600000）与分段 `duration_ms`（3000–120000），拒绝旧秒制 `duration`。
- 纯音乐模式使用 `force_instrumental: true`（在 `composition_plan` 中不得传 `force_instrumental`）。具体字段约束以 `describe --model music_v2_5/music` 为准。

### Scribe 转写（`scribe_v3/speech-to-text`）

- 接受单个完整音频 URL（本地文件先经 V3 `upload` 取得公开直链，≤ 50 MiB），不套用 Paraformer 分段与转码。
- 保留完整结构化 JSON、全文文本及词/说话人/时间戳元数据；按输入音频时长估算费用。

### 结果、恢复与 V3 参数提示

- 所有任务走 V3 `POST /v3/task/submit` 与 `GET /v3/task/{id}`；历史 `/e/v1` 任务记录不再恢复。
- 若 V3 返回 `error.hint`（如 `omit_params` / `adjust_params`）或 `unsupported_parameters` / `audio_voice_unavailable`，停止自动切换并完整向用户展示建议，绝不自动删参、换音色或重发付费请求。
- 收费以服务端提交时的实时价格与分组倍率快照为准；`plan` 输出的 `estimated_cost_usd` 仅供参考（`is_estimate: true`），任务失败全额退还。
