## 模型配置、路线 C 同口径估价与多步动作链

四个创作 Skill（`aihub-image`、`aihub-video`、`aihub-audio`、`aihub-music`）的新任务统一使用 `plan` → `run` → `continue`。Agent 保存用户需求及素材用途，共用 CLI 结合路线 C 实时元数据、同口径估价引擎与有状态实体引擎构造候选请求，再按策略执行。配置与上传方式见 [共用 CLI](cli.md)；账户与 API Key 管理（`aihub-setting`）使用独立命令组，见 [账户与 API Key 操作手册](account-and-keys.md)。

### 可选配置

创作凭证只需 `AIHUB_API_KEY`，服务地址固定为 `https://api.aihubmax.com`。下列业务选项独立于凭证配置，沿用相同的环境变量、项目四层文件、Plugin 全局文件及当前 Skill 普通全局回退顺序（旧 `.env` 中的 `AIHUB_UNDERSTANDING_MODELS` 与 `AIHUB_RESULT_CHECK_*` 静默忽略）：

| Skill | 有序模型列表 |
| --- | --- |
| `aihub-image` | `AIHUB_IMAGE_MODELS` |
| `aihub-video` | `AIHUB_VIDEO_MODELS` |
| `aihub-audio` | `AIHUB_AUDIO_MODELS` |
| `aihub-music` | `AIHUB_MUSIC_MODELS` |

列表用逗号分隔精确 V3 / 原生模型 ID，顺序就是优先级。首个非空来源整体替换低优先级列表，不合并、不追加内置模型。空项、重复 ID 报错。未配置时沿用对应场景的内置选型。本次用户明确指定模型时固定该模型，忽略配置列表并关闭 fallback。Agent 自己选出的推荐型号不能写成用户指定。

```dotenv
AIHUB_IMAGE_MODELS=gpt-image-2.6-flare,gpt-image-2.6-sunburst
AIHUB_MODEL_FALLBACK_POLICY=auto
AIHUB_MODEL_MAX_ATTEMPTS=2
```

| `AIHUB_MODEL_FALLBACK_POLICY` | 行为 |
| --- | --- |
| `auto`（默认） | 按序跳过能力不匹配或不可见候选；可确认的模型失败后尝试下一候选。 |
| `confirm` | 首个适用候选之后，每次实际切换到另一模型前暂停，列出模型、估算价及参数，取得用户确认后继续。 |
| `off` | 只尝试任务用途匹配的首个候选；其不可见、能力不符或失败时停止。 |
| `preflight_only` | 尚未提交生成时可以跳过不兼容或不可见候选；提交过一次生成请求后不再切换。 |

`AIHUB_MODEL_MAX_ATTEMPTS` 是可选正整数，包含首个模型。默认等于适用候选数；预检跳过、查询和下载不计数。

### 路线 C 动态元数据与同口径估价

- **三源实时交集**：在线模式融合 `GET https://aihubmax.com/models/data/index.json`（含 `workflow` 与 `pricingRules`）、`GET /api/pricing`（实时启用分组与倍率）与 `GET /v1/models`（当前 Key 可见清单）。只有同时满足 `in(/api/pricing) ∧ in(/v1/models) ∧ ¬in(hiddenModels)` 的模型才可执行。
- **离线降级链**：本地磁盘缓存 TTL 15 分钟（带 ETag），断网时依次降级为 `fresh_cache → stale_cache → bundled_fallback`（随包 `catalog/fallback-index.json`）；`plan` 默认允许离线缓存，加 `--refresh-catalog` 强制刷新线上数据。
- **全 7 种计费口径估算（`estimated_cost_usd`）**：
  1. `per_second`：支持 `output`（Seedance / Wan / Gemini Omni / FLUX 视频）、`input`（Scribe / Audio Isolation / Dubbing）、`output_plus_reference_video`（MiniMax H3 & Wan 3.0：输出时长 + 全部参考视频输入时长之和）；支持非下划线及前缀/独立 `tier_override`（如 Seedance `_ref_video`、`flux-3-video` `draft`/`extend_<res>`）。
  2. `per_call`：支持多图张数叠加、`multiplier`（如 Suno `max_mode: true` × 2）、参考图附加费（`seedream-5.5` 每图每张加 `$0.012`、`grok-imagine-image-2.0` `low`/`medium` 画质与每图 `$0.01`）、`billing_plugin_variants` 多通道独立估价（如 `seedream-5.5` 在 `seedream-cheap` 单张 1.5K/2K/4K PNG 按 `$0.028/次`，`1k`/`jpeg`/`transparent`/多图批量自动回退 `bytedance`），以及 2 首部分折算提示与按秒/-c 按次对比。
  3. `per_credit`：支持按图积分（Kling 4.0 生图、Midjourney）与按秒视频积分（Kling 4.0 视频 × 时长、`omni-video` 含视频/主体输入 `0.6x` 系数及 `1080p`/`4k` `hdr` 附加费）。
  4. `per_token` / `per_character` / `per_page` / `free`：按 Unicode 字符数/页数/token（含 `gemini-3*` 与 `mai-image-2.7*`）或免费（`$0`）计算。
- **分组倍率区间与免责声明**：`Auto` Key 同时输出「最低优惠组估算」与「标准/兜底组估算」区间，并固定附带 `is_estimate: true` 与「仅供参考，最终扣费以服务端账单为准，任务失败全额退还」。若检测到当前 Key 绑定已下线分组（`image`/`seedance` 等）、即将退役分组（`default`/`Official`/`Enterprise`）、自定义「自动分组顺序」未覆盖或缺少目标模型分组，主动输出生效 Key 位置与控制台同格式脱敏 Key（`sk-xxxx**********yyyy`），提示前往 <https://api.aihubmax.com/keys> 或使用 `aihub-setting` 的 `key-update` 修改为 `auto` 并恢复完整「全局 Auto」（`group="auto"`、`auto_groups=[]`、`cross_group_retry=true`）。

### 多步动作链与有状态实体衔接

基于 `index.json` 的 `models[].workflow`（覆盖 Suno 34 个、Midjourney 15 个、Kling 4.0 4 个、ElevenLabs 7 个、MiniMax H3 2 个）：

1. **角色过滤防误选**：默认新创作任务推荐仅纳入入口模型（`!workflow || workflow.role === "entry"`）；`setup`/`followup`/`utility` 仅在意图匹配或显式指定模型时进入规划（`models` 默认过滤非入口，加 `--include-non-entry` 查看全部）。
2. **实体抽取与前缀透传**：任务到达 `SUCCESS` 时，自动抽取 `music_id`、`job_id`、`element_id`、`design_task_id`、`voice_id`、`source_task_id` 等全部有效实体写入 `run.json` / `task.json` 的 `entities` 字段，**100% 保留服务端 `ep_` / `ol_` 前缀**。
3. **跨步衔接与多实体消歧**：
   - `TaskRequest` 支持可选 `from_record`（前序 `run.json` 或 `task.json` 路径）与可选 `entity_index`（0 起序号）；
   - 当 `role === "followup"` 且 `requiresEntityOptional !== true`：若 `from_record` 仅含 1 个有效实体则自动回填；**若含多个实体（例如 Suno 一次返回 2 首歌曲）且未指定 `entity_index` 或明确 ID，规划阶段直接停下返回 `entity_selection_required` 及候选列表，绝不盲选第一项**；
   - 对 `requiresEntityOptional: true`（如 `suno/stems` 可选传 `music_id` 或外部 `audio_url`），两种输入均合法。

### 任务 JSON

请求文件由 Agent 写在调用项目的任务目录中。`original_request` 保留用户原文，`prompt` 是提交给模型的提示词。只在用户本次明确指定型号时填 `model`。

```json
{
  "operation": "image-generate",
  "original_request": "生成一张正方形插画：戴红围巾的橘猫坐在窗边，不要文字。速度优先。",
  "prompt": "正方形插画，一只戴红围巾的橘猫坐在窗边，画面简洁，无文字。",
  "image_priority": "speed",
  "requirements": {"resolution": "1024x1024"}
}
```

`audio-transcribe` 的 `inputs.audios` 接受本地路径或 HTTP(S) URL；其他操作的 `inputs` 只接受远程 HTTP(S) URL（本地文件先经 V3 `upload` 取得公开直链）。

| `operation` | 输入与用途 | 默认 V3 / 原生选型与关键契约 |
| --- | --- | --- |
| `image-generate` | 提示词，文生图 | 默认 `gpt-image-2.6-flare` / `sunburst`；亦支持 `seedream-5.5`、`flux-3.1*`/`flux-3-image*`、`mai-image-2.7*`、`grok-imagine-image-2.0`、`gemini-*`、`kling-4.0/*`、`midjourney/imagine` |
| `image-edit` | 提示词 + `inputs.images`，可选 `mask` | 默认 `gpt-image-2.6-flare` / `sunburst`（**已开放 2.6 多图/遮罩编辑与 SVG/GIF 输出**）；也支持 Seedream / FLUX / Grok / MAI / Gemini / Midjourney / Kling 编辑 |
| `image-utility` | 图层拆分或反推描述 | `seedream-5.5/layerize`（输出提取 `layers[]`）、`midjourney/describe` |
| `video-text` / `video-start-frame` / `video-reference` | 文字 / 固定首帧图 / 多模态参考素材 | 默认扁平 V3 `seedance-2.5`（自动对比 `seedance-2.5-c`；过脸选 `-f` / `-f-c`）；亦支持 MiniMax H3 7 型号、`kling-4.0/*video*`、`wan3.0-video*`、`gemini-omni-1.2-flash*`、`flux-3-video*`、`magi-2`、`midjourney/video` |
| `video-lipsync` | 1 个视频 + 1 个音频 | 默认 `sync-3`（仅可选 `sync_mode`）；另可选 `lipsync-2`、`lipsync-2-pro` |
| `video-avatar` | 1 张人像 + 1 个音频 | 默认 `fabric-1.0`（`720p`/`480p`，≤ 30s，不接受提示词）；另可选 `fabric-1.0-fast`、`omnihuman-2.0`（无 `resolution`，支持可选 `prompt`） |
| `audio-tts` | `prompt` 待朗读文本 | 默认 `eleven_v4/text-to-speech`（另可选 `eleven_v4_turbo/text-to-speech`）；显式 `voice_id` 优先，否则用已配置 ElevenLabs 默认音色 |
| `audio-dialogue` | `requirements.inputs` 有序台词数组（每段 `text` + `voice_id`） | 默认 `eleven_v4/text-to-dialogue`；不填 `prompt` |
| `audio-transcribe` | 原录音路径或 URL 的 `inputs.audios` | 默认 `paraformer-v2` / `paraformer-8k-v2`（FLAC 分片 + V3 批量 `fetch`）；高精度单文件可选 `scribe_v3/speech-to-text` |
| `audio-sound-effect` / `audio-isolation` / `audio-speech-to-speech` / `audio-dubbing` | 音效描述 / 待分离音频 / 源音频+目标音色 / 待配音音视频 | 对应 `eleven_text_to_sound_v3/sound-generation`、`audio-isolation`、`eleven_multilingual_sts_v2/speech-to-speech`、`dubbing` |
| `audio-voice-design` | `requirements.voice_description` + 试听文本 | `eleven_ttv_v3/voice-design` → 全部试听选择后用 `voice-create` 保存 |
| `music-description` / `music-lyrics` / `music-instrumental` | 音乐描述 / 完整原词 / 纯音乐风格 | 默认 `suno/music`（`mv: "chirp-v6"`）；亦支持 34 个 Suno V3 动作链、`music_v2_5/music`（V3）、`lyria-3.5`（V3）与 `lyria-3-pro-preview`（`gemini-native`） |

### 执行与继续

```bash
AIHUB_PLUGIN_DIR="<实际 Plugin 目录>"
AIHUB_CALLER="aihub-image"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" plan --skill "${AIHUB_CALLER}" --request-file "/任务目录/request.json"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" run --skill "${AIHUB_CALLER}" --request-file "/任务目录/request.json" --wait-seconds 30
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" continue --skill "${AIHUB_CALLER}" --record "/任务目录/data/aihub-studio/20261204143025-任务摘要-run-a1b2c3d4/run.json" --wait-seconds 30
```

当 `status=confirmation_required` 时，Agent 向用户展示 `confirmation.model`、`params`、估价与原因，取得明确确认后才传 `continue --record ... --confirm <confirmation.token>`。**`next_action` 含 token 不代表用户已经同意，严禁直接执行。**

| 新流程状态 | 下一步 |
| --- | --- |
| `delivered` | 读取本地 `delivery_check` 与 `entities`；交付 `files`、实际型号、尝试摘要及校验结果。 |
| `confirmation_required` | 等用户明确确认当前候选后再提交。 |
| `submitted` / `waiting` / `query_failed` / `download_failed` / `partial` | 用 `continue` 恢复原任务；部分成功先交付已通过检查的文件。 |
| `preflight_failed` | 修复预检或缺失分组问题后继续；模型清单查询失败不等于某模型不可用。 |
| `submission_unknown` / `persistence_failed` | 保留全部记录及已知任务 ID；先核对原提交或按内层 `result.next_action` 恢复，严禁重发。 |
| `failed` / `no_compatible_model` / `attempt_limit` | 当前计划停止。报告 `attempts`、`excluded`、`error.hint`、`key_group_issue`（如有）和已知任务 ID；若为分组未配置或当前 Key 不可见，首轮直接告知生效 Key 位置、脱敏 Key 及修改为 `auto` + 完整「全局 Auto」的步骤。 |

### ElevenLabs 预置音色库与默认音色

`AIHUB_ELEVENLABS_DEFAULT_VOICE_ID` 用于 ElevenLabs V3 TTS，任务显式 `voice_id` 优先，不用于自动分配对话角色。`AIHUB_ELEVENLABS_FAVORITE_VOICE_IDS` 保存 JSON 音色 ID 数组。按 [ElevenLabs 预置音色库](elevenlabs-voices.md) 在统一配置中心筛选、试听、收藏并原子保存。
