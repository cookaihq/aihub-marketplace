## ElevenLabs 音色设计与创建（V3）

这是 `aihub-audio` 的新音色场景；预置音色查找仍走 [预置音色库](elevenlabs-voices.md)。8.0.0 起全面采用 V3 模型与端点，保留现有 TTS、Dialogue、ASR 默认、个人模型配置和显式选择。

### 流程与费用

必须依次执行 **Design → 展示全部候选供试听 → 用户明确选择 → Create**。用户选择前完成候选交付并等待；不能默认选第一个、自动创建全部候选或把试听当作已创建音色。参考音频只用于音色设计，不承诺专业克隆或精确复刻；仅使用本人或已获授权素材。

| 阶段 | V3 模型与接口 | 费用与输出 |
| --- | --- | --- |
| Design | `eleven_ttv_v3/voice-design`；`POST /v3/task/submit` | 按实际响应试听文本的 Unicode 字符计费（`plan` 提供实时同口径估价），整段计费一次，不乘候选数量；沿用分组倍率 |
| Create | `voice-create`；`POST /v3/task/submit` | 免费（`$0`），保存用户选中的候选（支持 `parent_task_id` + `preview_index` 或 `generated_voice_id`），返回完整音色对象和真正可合成的 `voice_id` |

服务地址固定 `https://api.aihubmax.com`；两阶段均按返回的 V3 task ID 使用 `GET /v3/task/{id}` 查询。候选 `generated_voice_id` 不能直接用于 TTS。Create 是保存候选，不是再做一次 Design。

### 1. Design 并交付全部候选

从实际业务项目执行，按 [任务保存与产物页面](artifacts.md) 准备任务与可靠身份。请求示例：

```json
{
  "operation": "audio-voice-design",
  "original_request": "设计自然温暖的中文旁白音色，先试听所有候选，再由我选择保存。",
  "requirements": {
    "voice_description": "自然、温暖、清晰的成年中文旁白声音，适合长篇知识讲解。",
    "auto_generate_text": true
  }
}
```

用 `plan` 核对实时规格与估价，`run --request-file <请求JSON> --output-dir <业务任务根> --wait-seconds 30` 提交，后续 `continue --record <返回的run_record>`；均带 `--skill aihub-audio`，Windows 使用 `scripts/aihub.ps1`，其他环境使用 `node scripts/aihub.mjs`。

`voice_description` 去首尾空白后 20–1000 字符；试听文本二选一：`auto_generate_text=true` 时不提供 `text`，手填 `text` 为 100–1000 字符。可选参考音频必须仅使用本人或已授权素材，完整字段以 `describe --model eleven_ttv_v3/voice-design` 为准。

完成后读取 `result.voice_design.text` 和**全部** `result.voice_design.previews[]`（及持久化在 `entities` 的 `design_task_id` 与候选信息）。按返回顺序向用户列出所有候选编号、ID、可点击音频链接和实际试听文本，并打开既有产物页面供播放。用户尚未试听全部候选或未明确选择时不提交 Create，不伪造选择确认。

### 2. 明确选择后 Create

取得用户明确选择后，保存选择文件。下方所有 ID 必须替换为本次真实值。`--record` 使用返回的 **`result.record` / `task.json`**，不是 `run_record`。

```json
{
  "design_task_id": "此次Design任务ID",
  "generated_voice_id": "用户明确选中的候选ID",
  "auditioned_generated_voice_ids": ["候选1真实ID", "候选2真实ID", "候选3真实ID"],
  "user_confirmation": "用户试听全部候选后的实际选择原话",
  "voice_name": "温暖中文旁白",
  "voice_description": "自然、温暖、清晰的成年中文旁白声音，适合长篇知识讲解。",
  "labels": {"language": "zh"}
}
```

```text
voice-create --skill aihub-audio --record <Design的task.json> --selection-file <selection.json> --wait-seconds 30
voice-create --skill aihub-audio --record <同一个Design的task.json> --wait-seconds 30
```

第一条校验来源任务、服务与凭证、全部本地音频、完整试听名单、所选 ID 和确认，保存选择后调用 V3 `voice-create` 提交；第二条只恢复已有 Create，不能改候选自动全部创建。通用 `generate` 不允许直接 Create。提交结果不明时保留 `submission_unknown`，不盲目重发。

### 3. 交付并自行保存 ID

只有完成且返回非空 `voice_id` 才报告创建成功。交付完整音色 JSON、保存 ID 提醒 Markdown、真实 `voice_id` 和任务 ID。醒目、逐字提醒：

**生成的 `voice_id` 请自行妥善保存。平台不提供音色列表、音色查询或 ID 找回功能。**

任务查询仍可用，不将其宣传为音色查询或 ID 找回。用户要求后续合成时，显式在 `eleven_v4/text-to-speech`、`eleven_v4_turbo/text-to-speech` 或 `eleven_v4/text-to-dialogue` 中传入创建后的真实 `voice_id`；不能用候选 ID，不能自动修改默认音色、收藏或模型列表。
