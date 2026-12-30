---
name: aihub-video
metadata:
  version: "5.1.6"
description: v5.1.6｜通过 AIhub 生成视频、口型同步与数字人，结合实时按秒/按次价格与能力选择 Seedance、MiniMax H3、MAGI-2、Midjourney Video、Sync 3 或 Fabric 1.0，支持断点恢复与文件校验交付。
compatibility: Claude Code, Codex, WorkBuddy and Hermes; Node.js 18 or newer, ffprobe on PATH, AIhub API access.
---

## AIhub 视频与数字人任务

### 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../../references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的业务配置中心（`--page configuration`），caller 为 `aihub-video`。传 `--fields AIHUB_API_KEY,AIHUB_VIDEO_MODELS` 聚焦相关项，完整表单仍可展开；保留真实项目、全局开关、已选范围及已有任务绑定。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../../references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

凭证缺失、主动配置或有依据需修复时，先按[统一凭证流程](../../references/credential-setup.md)实际打开本 Plugin 配置中心（页面保存失败时使用 L1/L2/L3 兜底）；已有可读配置正常执行业务。保留真实 caller、cwd、全局开关与原任务提交状态。

Windows 原生命令统一使用 [共用 CLI](../../references/cli.md) 中的 `scripts/aihub.ps1` 入口；下方 Bash 示例用于说明相同的业务参数。

### 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../../references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

执行本 Skill 时，使用当前宿主提供的实际完整调用标识并核对来源，按下述流程实际调用 AIhub；不能只加载说明后改用其他通道完成同一任务。提示词整理、确定性文件处理和宿主本地查看成品仍可使用适用工具。用户已对本任务明确选择或授权其他通道时沿用该决定。

### 选择视频模型与计费对比

用户本次明确指定型号时固定该型号并关闭 fallback；否则读取 `AIHUB_VIDEO_MODELS`，按任务用途筛选后保留配置顺序；未配置时按路线 C 实时目录与下表内置默认选型。所有候选必须满足素材用途与输入要求，不得为切换丢弃素材。

8.0.0 起彻底移除旧 `/e/v1` 三分离 ID（`seedance-2.5-text-to-video` / `image-to-video` / `reference-to-video`），统一采用扁平 V3 模型名与实时 `apiSpec` 参数：

| 任务场景 | 默认与核心可选模型 | 关键规则与计费提示 |
| --- | --- | --- |
| 常规文生 / 首帧图生 / 多模态参考视频 | 默认 `seedance-2.5`（按秒）；长时长自动对比 `seedance-2.5-c`（按次） | 需原生人物过脸选 `seedance-2.5-f` / `seedance-2.5-f-c`；另可选 `seedance-2.5-flash`、`seedance-2.0*`。`plan` 会按当前时长与分辨率自动比较按秒与 `-c` 按次拐点价格 |
| MiniMax H3 影视级与多参考视频 | `minimax-h3`、`minimax-h3-max`、`minimax-h3-regeneration`、`minimax-h3-z`、`minimax-h3-1080p`、`minimax-h3-c`、`minimax-h3-768-c` | `plan` 同样自动对比 `minimax-h3` 按秒与 `minimax-h3-c` 按次价格；部分后续编辑支持 `from_record` 衔接 |
| 可灵 4.0、万相 3.0 与 Gemini Omni 视频 | `kling-4.0/*video*`（含 `flash`）、`wan3.0-video` / `-prime`、`gemini-omni-1.2-flash` / `upscale`、`flux-3-video` / `-edit` / `flux-3-max-video` | Kling 4.0 支持多镜头、参考视频/主体与可选 `hdr` 附加费；`wan3.0` 含参考视频秒数累加；`flux-3-video` 支持 `draft: true`（`$0.06/s`）与 `draft_cache` 实体衔接；`gemini-omni` 持久化 `interaction_id` |
| 1080p 高清视频 | `magi-2` | 按实时 `describe` 规格核对分辨率与时长参数 |
| Midjourney 图转视频与续写 | `midjourney/video` → `midjourney/video-extend` | 支持从前序图片或视频任务的 `run.json` 通过 `from_record` 衔接 `job_id` |
| C1 视频唇形同步 | 默认 `sync-3`；另可选 `lipsync-2`、`lipsync-2-pro` | 输入 1 个视频 + 1 个音频；`sync-3` 仅支持可选 `sync_mode`，不接受 `temperature`/`active_speaker`/提示词 |
| C2 人像图片加音频驱动数字人 | 默认 `fabric-1.0`；另可选 `fabric-1.0-fast`、`omnihuman-2.0` | 输入 1 张人像 + 1 个音频；`fabric-1.0` 支持 `720p`/`480p`（≤ 30s）且不接受提示词；`omnihuman-2.0` 仅传 `image_url`/`audio_url` 及可选 `prompt`（不传 `resolution`） |

#### 参考视频计费差异（须在规划阶段向用户说明）

- **Seedance 系列（`seedance-2.5` / `2.0` / `2.0-fast` / `2.0-mini`）**：仅按**预期输出时长**计费，但一旦传入非空 `video_urls` 参考视频，会触发 **`_ref_video` 参考档位单价切换**（例如 720p 单价显著升高，具体金额以 `plan` 的实时 `estimated_cost_usd` 为准）；`seedance-2.5-f` 与 `seedance-2.5-flash` 保持平面分分辨率单价。
- **MiniMax H3 系列（`minimax-h3` / `minimax-h3-regeneration` 等）**：计费秒数为 **输出时长 + 全部参考视频输入时长之和**（`output_plus_reference_video`）；本地参考视频由 `ffprobe` 实测时长，纯远程 URL 若未知时长会显式标明未计入参考视频未知时长。
- **单张图片用途不明确时**：必须先向用户确认是「固定首帧」还是「风格/人物参考素材」，不能靠模型可见性猜用途。
- **退役旧 ID**：若用户显式输入 `seedance-2.5-text-to-video` 等旧 `/e/v1` 型号，直接报错提示迁移至扁平 V3 ID `seedance-2.5`，不静默替换。

### 执行流程

先读取 [共用 CLI 与恢复流程](../../references/cli.md) 和 [任务 JSON、模型配置与切换](../../references/model-selection.md)，再按以下顺序操作：

1. 用户已有 `run.json` 时用 `continue`；已有 V3 `task.json` 或任务 ID 用 `resume` / `task` 查询原任务。历史 6.x `/e/v1` 记录不再恢复，按报错指引新建任务。
2. 新任务执行 `doctor`，保存 `original_request`。按用途选择 `video-text`、`video-start-frame`、`video-reference`、`video-lipsync`、`video-avatar` 或动作链续写（带 `from_record`）；仅用户本次明确指定才填 `model`。
3. 本地素材先用 `upload`（V3 `aihub-file-upload`，≤ 50 MiB）取得公开 URL 并写入 `inputs`。时长、分辨率、比例等写入 `requirements`。运行 `plan` 并结合 `describe --model <id>` 核对候选请求、按秒 vs `-c` 按次估价对比及参考视频计费规则。
4. 运行 `run`，用保存的 `run_record` 有界 `continue`。`confirmation_required` 时展示下一模型、参数、估算价和原因；用户确认后才传 `--confirm`，严禁直接执行含 token 的 `next_action`。
5. 只交付已通过本地 `delivery_check` 校验的结果；报告最终模型、估算口径与已尝试摘要。提交不明、运行中、查询/下载失败和内容不符不触发替换生成。

```bash
AIHUB_PLUGIN_DIR="<实际 Plugin 目录>"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" doctor --skill aihub-video
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" models --skill aihub-video --media video --keyword "seedance"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" describe --skill aihub-video --model "seedance-2.5"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" plan --skill aihub-video --request-file "/任务目录/video-request.json"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" run --skill aihub-video \
  --request-file "/任务目录/video-request.json" --output-dir "/任务目录/data/aihub-studio" --wait-seconds 30
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" continue --skill aihub-video \
  --record "/任务目录/data/aihub-studio/20261204143025-任务摘要-run-a1b2c3d4/run.json" --wait-seconds 30
```

### 交付校验与异常反馈

完成生成后，CLI 会自动对交付视频执行纯本地确定性校验（`delivery_check`：文件可读性、SHA-256、数量、时长、分辨率、比例、音轨等），不调用外部模型，也不因校验差异自动重生成。若发现硬性输出条件不符，交付已有文件并说明具体差异，由用户决定是否调整或重做；如需检查视频画面内容，由用户查看或结合宿主可用能力处理。

调用异常（含上游 404/403/503 API Key 分组错误 `key_group_issue` 与 V3 `error.hint` 参数建议）、结果待确认、部分完成或恢复时，读取并遵守[调用异常反馈与本地报告](../../references/error-reports.md)；遇分组错误须首轮直接告知原因、生效 Key 位置与控制台同格式脱敏 Key、前往 <https://api.aihubmax.com/keys> 或 `aihub-setting` 修改分组以及 `auto` + 完整「全局 Auto」指引，保留已有确认与提交保护，绝不自动改参重试付费请求。
