---
name: aihub-audio
metadata:
  version: "8.0.7"
description: v8.0.7｜通过 AIhub 合成语音、多音色对话、音效、人声分离、变声、配音与大录音分片转写，支持 ElevenLabs 音色库与音色设计及实时价格/能力选型。
compatibility: Claude Code, Codex, WorkBuddy and Hermes; Node.js 18 or newer, FFmpeg and ffprobe on PATH for transcription, AIhub API access.
---

## AIhub 音频与语音任务

转写提交取得 `task_id` 后按原 ID 查询。批查异常时可从已有分片记录单查并接续。[转写恢复说明](../../references/audio-transcription.md)

### 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../../references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的业务配置中心（`--page configuration`），caller 为 `aihub-audio`。传 `--fields AIHUB_API_KEY,AIHUB_AUDIO_MODELS,AIHUB_ELEVENLABS_DEFAULT_VOICE_ID,AIHUB_ELEVENLABS_FAVORITE_VOICE_IDS` 聚焦相关项，完整表单仍可展开；保留真实项目、全局开关、已选范围及已有任务绑定。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../../references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

凭证缺失、主动配置或有依据需修复时，先按[统一凭证流程](../../references/credential-setup.md)实际打开本 Plugin 配置中心（页面保存失败时使用 L1/L2/L3 兜底）；已有可读配置正常执行业务。保留真实 caller、cwd、全局开关与原任务提交状态。

Windows 原生命令统一使用 [共用 CLI](../../references/cli.md) 中的 `scripts/aihub.ps1` 入口；下方 Bash 示例用于说明相同的业务参数。

### 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../../references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

执行本 Skill 时，使用当前宿主提供的实际完整调用标识并核对来源，按下述流程实际调用 AIhub；不能只加载说明后改用其他通道完成同一任务。提示词整理、确定性文件处理和宿主本地查看成品仍可使用适用工具。用户已对本任务明确选择或授权其他通道时沿用该决定。

### 能力范围与 V3 模型选型

本 Skill 覆盖文本转语音（TTS）、多音色对话、音效生成、人声/背景分离、语音变声、视频/音频配音、ElevenLabs 音色库与音色设计，以及大录音自动分片转写。音乐创作与后期属于 `aihub-music`，账户与 API Key 管理属于 `aihub-setting`。

用户本次指定模型时固定执行；否则读取 `AIHUB_AUDIO_MODELS`，按用途筛选且不跨用途替换。未配置时按 V3 统一契约默认选型：

| 音频场景 | 默认 / 推荐 V3 模型 | 说明与参考 |
| --- | --- | --- |
| 单人语音与旁白（`audio-tts`） | `eleven_v4/text-to-speech`（另可选 `eleven_v4_turbo/text-to-speech`） | `prompt` 原样映射为 `text`；显式 `voice_id` 优先，否则读取已配置 ElevenLabs 默认音色 |
| 多音色对话（`audio-dialogue`） | `eleven_v4/text-to-dialogue` | 有序台词及 `voice_id` 放 `requirements.inputs`，不填 `prompt` |
| 大录音自动分片转写（`audio-transcribe`） | `paraformer-v2`（中文 8 kHz 可选 `paraformer-8k-v2`） | FLAC 无损分片 + `aihub-file-upload` + `upload-recover` + V3 批量轮询 `POST /v3/task/fetch` |
| 单文件高精度转写（Scribe） | `scribe_v3/speech-to-text` | 单完整 URL 或本地上传直链，保留词/说话人/时间戳 JSON，不套用 Paraformer 分段 |
| 音效生成（`audio-sound-effect`） | `eleven_text_to_sound_v3/sound-generation` | 根据描述生成环境音与音效 |
| 人声分离 / 去噪（`audio-isolation`） | `audio-isolation` | 从音频中分离纯净人声与去除背景噪音 |
| 语音变声（`audio-speech-to-speech`） | `eleven_multilingual_sts_v2/speech-to-speech` | 用指定 `voice_id` 保留原说话语气与节奏转换音色 |
| 跨语言配音（`audio-dubbing`） | `dubbing` | 音视频多语种自动翻译配音 |
| ElevenLabs 预置音色目录 | `elevenlabs/public-voices` | V3 免费同步分页目录（`limit=500`） |
| ElevenLabs 音色设计与创建 | `eleven_ttv_v3/voice-design` → `voice-create` | 先试听全部候选并获用户明确选择后免费创建 |

- **旧型号迁移与 MiniMax Speech 说明**：旧 `/e/v1` 型号（如 `eleven-v4-text-to-speech`、`eleven-v4-text-to-dialogue`、`elevenlabs-voice-design`、`scribe-v2`/`scribe-v3`）已退役，传入时直接给出精确 V3 迁移提示，不静默改写个人列表。若用户要求 MiniMax Speech 但当前实时 `/api/pricing` 与 `/v1/models` 不可用，明确引导改用 ElevenLabs V3 TTS（不发起任何 `/e/v1` 请求，旧收藏读取保留不报错）。

### 执行流程

使用 ElevenLabs V3 模型前，先读取并遵守 [ElevenLabs V3 参数与恢复](../../references/elevenlabs.md)；同时读取 [共用 CLI](../../references/cli.md) 和 [任务 JSON、模型配置与切换](../../references/model-selection.md)。已有 `run.json` 用 `continue`；已有 V3 `task.json` / 任务 ID 用 `resume` / `task` 查询原任务（历史 `/e/v1` 记录不再恢复）。

新任务先执行 `doctor`，保存 `original_request`，选择对应 `operation`。转写先读 [大文件转写与恢复](../../references/audio-transcription.md)，将原始本地路径或 URL 直接写入 `inputs.audios`；程序按实际模型与上传通道决定整段、FLAC 转换或波形分段，并使用 `POST /v3/task/fetch` 批量查询分片状态。仅用户本次指定型号才填 `model`。先 `plan` 核对实时规格、价格估算（按字符/按输入秒数/免费）与参数，再 `run`；不能为换模型改变指定音色、语言或丢弃输入。

用户要求获取、筛选、试听、选择或收藏 ElevenLabs 预置音色时，读取并遵守 [ElevenLabs 预置音色库](../../references/elevenlabs-voices.md)，实际启动统一配置中心并返回可点击的 HTML 页面链接，定位该音色库（目录走 V3 `elevenlabs/public-voices` 分页下载并原子替换本地缓存）。未配置默认音色时打开此页面让用户选择，不能由 Agent 随意填一个音色。

```bash
AIHUB_PLUGIN_DIR="<实际 Plugin 目录>"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" doctor --skill aihub-audio
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" models --skill aihub-audio --media audio
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" describe --skill aihub-audio --model "eleven_v4/text-to-speech"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" plan --skill aihub-audio --request-file "/任务目录/audio-request.json"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" run --skill aihub-audio \
  --request-file "/任务目录/audio-request.json" --output-dir "/任务目录/data/aihub-studio" --wait-seconds 30
```

用返回的 `run_record` 继续任务。`confirmation_required` 必须展示下一模型、估算价与参数，用户同意后才传 `--confirm`；不能直接执行含 token 的 `next_action`。只交付已检查的文件及实际转写结果，报告最终模型和尝试摘要。提交结果不明、查询/下载失败或试听不符合要求不触发替换生成。

Paraformer 分片上传被拒时，含旧版 6.5/6.6 记录，按 [分片上传恢复](../../references/audio-transcription.md#用回执恢复分片上传) 核验原回执；无可用回执且已解决拒绝原因时，才按 [显式重传](../../references/audio-transcription.md#显式重传被拒的当前分片) 选择同一片。成功登记后用同一 run 执行 `continue`。

### ElevenLabs 音色设计

用户询问或要求设计、创建新音色时，读取并遵守 [ElevenLabs 音色设计与创建](../../references/elevenlabs-voice-creation.md)。使用 `audio-voice-design` / `eleven_ttv_v3/voice-design` 生成候选，展示返回的全部试听文本、音频及候选编号；让用户试听全部候选后明确选择，再用 `voice-create` 保存所选候选（底层模型 ID 为 `voice-create`，支持 `parent_task_id` + `preview_index` 或 `generated_voice_id`）。不能自动选择第一个、自动全部创建、把试听当成创建成功，也不能把 `generated_voice_id` 当作合成音色 ID。可选参考音频仅使用本人或已授权素材，不承诺专业克隆或精确复刻。

保留完整 Design、Create 结果及任务 ID。创建成功后醒目展示 `voice_id` 并逐字提醒：**生成的 `voice_id` 请自行妥善保存。平台不提供音色列表、音色查询或 ID 找回功能。** 任务查询仍可用。默认语音模型及预置音色库配置不因此改变，后续合成显式传入该真实 `voice_id`。

### 交付校验与异常反馈

完成生成或转写后，CLI 会自动对交付文件执行纯本地确定性校验（`delivery_check`：文件可读性、SHA-256、音频时长与音轨、转写产物完整性等），不调用外部模型，也不因校验差异自动重生成。若发现硬性条件不符，交付已有文件并说明具体差异，由用户决定是否调整或重做。

调用异常（含上游 404/403/503 API Key 分组错误 `key_group_issue` 与 V3 `error.hint` 参数建议）、结果待确认、部分完成或恢复时，读取并遵守[调用异常反馈与本地报告](../../references/error-reports.md)；遇分组错误（包括 `voices` / `elevenlabs/public-voices`、分片上传 `aihub-file-upload` 或合成模型报 404/403/503 分组未配置/受限）须首轮直接告知原因、生效 Key 位置与控制台同格式脱敏 Key、前往 <https://api.aihubmax.com/keys> 或 `aihub-setting` 修改分组以及 `auto` + 完整「全局 Auto」指引（控制台点击「恢复全局 Auto」或设置 `group="auto"`、`auto_groups=[]`、`cross_group_retry=true`），禁止仅笼统回复“AIhub 返回了 404”，保留已有确认与提交保护。
