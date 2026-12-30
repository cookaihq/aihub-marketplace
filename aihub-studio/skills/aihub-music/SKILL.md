---
name: aihub-music
metadata:
  version: "7.1.6"
description: v7.1.6｜通过 AIhub 进行音乐创作与后续制作，支持 Suno 全套动作链（生成、续写、翻唱、分轨、音色、MV 等）、ElevenLabs Music 与 Lyria，结合实时价格与能力选型。
compatibility: Claude Code, Codex, WorkBuddy and Hermes; Node.js 18 or newer, ffprobe on PATH, AIhub API access.
---

## AIhub 音乐创作与后期

### 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../../references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的业务配置中心（`--page configuration`），caller 为 `aihub-music`。传 `--fields AIHUB_API_KEY,AIHUB_MUSIC_MODELS` 聚焦相关项，完整表单仍可展开；保留真实项目、全局开关、已选范围及已有任务绑定。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../../references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

凭证缺失、主动配置或有依据需修复时，先按[统一凭证流程](../../references/credential-setup.md)实际打开本 Plugin 配置中心（页面保存失败时使用 L1/L2/L3 兜底）；已有可读配置正常执行业务。保留真实 caller、cwd、全局开关与原任务提交状态。

Windows 原生命令统一使用 [共用 CLI](../../references/cli.md) 中的 `scripts/aihub.ps1` 入口；下方 Bash 示例用于说明相同的业务参数。

### 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../../references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

执行本 Skill 时，使用当前宿主提供的实际完整调用标识并核对来源，按下述流程实际调用 AIhub；不能只加载说明后改用其他通道完成同一任务。提示词整理、确定性文件处理和宿主本地查看成品仍可使用适用工具。用户已对本任务明确选择或授权其他通道时沿用该决定。

### 创作入口、Suno 全套动作链与备选模型

先读取 [共用 CLI](../../references/cli.md)、[任务 JSON、模型配置与切换](../../references/model-selection.md) 和 [Suno V3 场景与动作链](../../references/suno.md)，保存 `original_request`，按创作目的选择入口或后续动作：

| 初始创作场景 | `operation` | `prompt` 内容 | 默认 V3 模型 |
| --- | --- | --- | --- |
| 按描述生成歌曲 | `music-description` | 歌曲主题、风格和人声构想；Suno 自动创作歌词 | `suno/music`（`mv: "chirp-v6"` 默认） |
| 已有歌词谱曲演唱 | `music-lyrics` | 用户提供的完整歌词原文；不改写、不删减 | `suno/music`（`mv: "chirp-v6"` 默认） |
| 纯音乐／背景配乐 | `music-instrumental` | 风格、氛围、乐器和使用场景 | `suno/music`（`mv: "chirp-v6"` 默认） |

- **Suno 全部 34 个 V3 动作模型**：除初始生成 `suno/music` 外，还支持全套后期与动作链模型——续写（`suno/extend`）、拼接（`suno/concat`）、翻唱与上传延展（`suno/cover`、`suno/upload-cover`、`suno/upload-extend`）、人声/伴奏/分轨添加（`suno/add-vocals`、`suno/add-instrumental`、`suno/add-stem`）、片段替换（`suno/replace-section`）、重制与混音（`suno/remaster`、`suno/mashup`）、灵感/采样/音效（`suno/inspo`、`suno/sample`、`suno/sounds`）、分轨提取（`suno/stems`、`suno/stems-all`、`suno/vox`）、角色音色与模型（`suno/persona`、`suno/create-voice`、`suno/create-model`）、变速与标签优化（`suno/adjust-speed`、`suno/upsample-tags`）、歌词与对齐（`suno/lyrics`、`suno/aligned-lyrics`）、MIDI 与无损导出（`suno/gen-midi`、`suno/download`）、MV 视频（`suno/video`、`suno/video-extend`）、淡出与波形（`suno/fade`、`suno/waveform`）、图/视频生曲（`suno/image-to-song`、`suno/video-to-song`）。具体参数实时以 `describe --model <id>` 为准。
- **有状态实体衔接与多首消歧**：`suno/music` 等任务完成后，CLI 会将全部 `music_id` 等实体 ID 持久化到 `run.json` / `task.json` 的 `entities`（完整保留服务端前缀）。后续动作传入 `from_record` 时：若记录仅含 1 个实体则自动回填；**若单次生成返回 2 首歌曲且用户未指定 `entity_index` 或具体 `music_id`，CLI 会停下返回候选列表，绝不盲选第一首**。对于 `requiresEntityOptional: true`（如 `suno/stems` 可选传 `music_id` 或外部 `audio_url`），两种输入均合法。
- **同步直接完成与定价提示**：`suno/lyrics`、`suno/upsample-tags`、`suno/fade`、`suno/waveform` 等同步直出 V3 模型在 submit 返回 `status: "SUCCESS"` 时立即落盘，无需额外轮询。`max_mode: true` 会将单次价格翻倍（× 2），默认不自动开启；Suno 一次产出 2 首时按实际成功首数部分折算，`plan` 会展示实时同口径估价。
- **退役旧型号**：`suno-v6` / `suno-v6-mini` / `suno-v6-wild` 已隐藏退役，用户显式指定时直接提示迁移至 `suno/music`（搭配 `mv: "chirp-v6"`），绝不静默替换。
- **备选音乐模型**：
  - **ElevenLabs Music（`music_v2_5/music`）**：V3 协议，支持 `prompt` 或分段 `composition_plan` 与 `force_instrumental`，先读 [ElevenLabs V3 参考](../../references/elevenlabs.md)；已有歌词场景无跨模型精确映射时拒绝，不丢弃歌词。
  - **Google Lyria V3（`lyria-3.5`）** 与 **原生备选（`lyria-3-pro-preview`）**：`lyria-3.5` 走统一 V3 异步契约（`$0.10/首`，支持 `prompt` 与可选参考图 `image_url`，不支持直接填原文歌词或强制纯音乐开关）；`lyria-3-pro-preview` 走 `gemini-native` 同步协议（自动过滤 `part.thought === true`），无远端可查询任务 ID，提交结果不明时严禁自动重发。

### 执行流程

用户本次指定型号时固定执行；否则已有 `AIHUB_MUSIC_MODELS` 优先，不把推荐值填入 `model` 覆盖个人配置。先 `doctor`、`plan`，再 `run`；要求与候选冲突时保留原要求并说明原因，不丢参兜底。

```bash
AIHUB_PLUGIN_DIR="<实际 Plugin 目录>"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" doctor --skill aihub-music
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" models --skill aihub-music --media audio --keyword "suno"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" describe --skill aihub-music --model "suno/music"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" plan --skill aihub-music --request-file "/任务目录/music-request.json"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" run --skill aihub-music --request-file "/任务目录/music-request.json" --output-dir "/任务目录/data/aihub-studio" --wait-seconds 30
```

已有 `run.json` 用 `continue`；已有 V3 `task.json` 用 `resume`（历史 `/e/v1` 记录不再恢复）。Suno 一次返回一首或两首独立歌曲时分别交付，不为补齐第二首重新生成。`confirmation_required` 时用户确认下一模型、估算价及参数后才传 `--confirm`，不能直接执行含 token 的 `next_action`。只交付通过文件检查的音频或文本产物；内容不符或下载失败不触发替换生成。

### 交付校验与异常反馈

完成生成后，CLI 会自动对交付音频与文本产物执行纯本地确定性校验（`delivery_check`：文件可读性、SHA-256、时长与音轨等），不调用外部模型，也不因校验差异自动重生成。若发现硬性输出条件不符，交付已有文件并说明具体差异，由用户决定是否调整或重做。

调用异常（含上游 404/403/503 API Key 分组错误 `key_group_issue` 与 V3 `error.hint` 参数建议）、结果待确认、部分完成或恢复时，读取并遵守[调用异常反馈与本地报告](../../references/error-reports.md)；遇分组错误须首轮直接告知原因、生效 Key 位置与控制台同格式脱敏 Key、前往 <https://api.aihubmax.com/keys> 或 `aihub-setting` 修改分组以及 `auto` + 完整「全局 Auto」指引，保留已有确认与提交保护。
