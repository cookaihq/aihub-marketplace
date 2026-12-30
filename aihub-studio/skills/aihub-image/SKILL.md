---
name: aihub-image
metadata:
  version: "5.1.6"
description: v5.1.6｜通过 AIhub 生成或编辑图片，结合实时价格与能力选择 GPT Image 2.6/2.5、Gemini、Kling 4.0 或 Midjourney 等模型并支持动作链延续、断点恢复与文件校验交付。
compatibility: Claude Code, Codex, WorkBuddy and Hermes; Node.js 18 or newer, ffprobe on PATH, AIhub API access.
---

## AIhub 图片任务

### 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../../references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的业务配置中心（`--page configuration`），caller 为 `aihub-image`。传 `--fields AIHUB_API_KEY,AIHUB_IMAGE_MODELS` 聚焦相关项，完整表单仍可展开；保留真实项目、全局开关、已选范围及已有任务绑定。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../../references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

凭证缺失、主动配置或有依据需修复时，先按[统一凭证流程](../../references/credential-setup.md)实际打开本 Plugin 配置中心（页面保存失败时使用 L1/L2/L3 兜底）；已有可读配置正常执行业务。保留真实 caller、cwd、全局开关与原任务提交状态。

Windows 原生命令统一使用 [共用 CLI](../../references/cli.md) 中的 `scripts/aihub.ps1` 入口；下方 Bash 示例用于说明相同的业务参数。

### 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../../references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

执行本 Skill 时，使用当前宿主提供的实际完整调用标识并核对来源，按下述流程实际调用 AIhub；不能只加载说明后改用其他通道完成同一任务。普通看图/图片问答优先由当前宿主原生视觉能力完成；提示词整理、确定性文件处理和宿主本地查看成品仍可使用适用工具。用户已对本任务明确选择或授权其他通道时沿用该决定。

### 选择图片模型与能力范围

选择优先级是：用户本次明确指定型号 → `AIHUB_IMAGE_MODELS` 有序配置 → 下表内置选型与路线 C 实时价格/能力目录。指定型号固定执行并关闭 fallback，仍须通过当前 Key 可见性与参数校验。没有模型配置时，默认按速度或细节倾向选择 GPT Image 2.6（**8.0.0 起 GPT Image 2.6 全面支持静态文生图、多图/遮罩/圈画编辑以及 SVG / GIF 输出**）：

| 需求与场景 | 默认模型 | 说明与备选家族 |
| --- | --- | --- |
| 常规文生图、草稿、多轮试图或速度优先的图片编辑 | `gpt-image-2.6-flare` | 2.6 支持文生图、参考图、遮罩/圈画编辑与 SVG/GIF；2.5 可作为配置备选 |
| 明确要求细节保真、精修且速度次要的文生图或编辑 | `gpt-image-2.6-sunburst` | 若用户同时强调最快速度与最高细节，先确认哪项优先 |
| 同步高清文生/多图编辑（Gemini 系列） | `gemini-nano-banana-2.1`（V3 优先） | 亦支持 `gemini-3.1-flash-image-preview` / `gemini-3-pro-image-preview`（`gemini-native` 同步直出，自动过滤 `part.thought === true` 思考文本与思考图） |
| 主体一致性、多视角与长图创作 | `kling-4.0/*`（4 模型） | 按主体建档与图像生成动作链衔接，完整保留服务端返回的 `ep_*`/`ol_*` 实体 ID |
| 风格化创作、局部重绘、放大与变化动作链 | `midjourney/*`（13 图像动作） | 初始 `imagine` 产出的 `job_id` 持久化至 `entities`，通过 `from_record` 衔接 `upscale`/`variation`/`reroll`/`pan`/`zoom` 等后续动作 |
| 字节高性价比生图与透明图层拆分 | `seedream-5.5`、`seedream-5.5/layerize` | `seedream-5.5` 单张 1.5K/2K/4K PNG 在 `seedream-cheap` 按次特惠 `$0.028/次`（`1k`/`jpeg`/`transparent`/多图批量自动回退 `bytedance` 标准按分辨率 + 输入图附加费）；`layerize` 走 `operation=image-utility` 自动提取 `layers[]` 多层输出 |
| 高性价比生图与风格编辑备选 | `flux-3.1` / `3.1-fast` / `flux-3-image` / `klein`、`mai-image-2.7` / `-flash`、`grok-imagine-image-2.0` | `flux-3-image-klein` `768sq` 起仅 `$0.008/次`；`grok-imagine-image-2.0` 区分 `low`/`medium` 画质档与输入图附加费；`mai-image-2.7*` 按 Token 结算 |

- **协议与实时选型**：所有非原生模型统一走 V3（`POST /v3/task/submit`、`GET /v3/task/{id}`）；同一模型同时支持 `v3-async-task` 与 `gemini-native`（如 `gemini-nano-banana-2.1`）时默认走 `v3-async-task`。
- **同口径估价与分组诊断**：`plan` 与 `models` 基于三源交集（`https://aihubmax.com/models/data/index.json` ∧ `/api/pricing` ∧ `/v1/models`）与实时 `group_ratio` 计算 `estimated_cost_usd`（含积分型模型的按次/按图/附加项估算及 `Auto` 优惠组/标准组区间）。若模型在平台启用但当前 Key 不可见，诊断缺失分组并指引使用 `aihub-setting` 迁移或新建 `Auto` Key。

### 执行流程

先读取 [共用 CLI 与恢复流程](../../references/cli.md) 和 [任务 JSON、模型配置与切换](../../references/model-selection.md)，再按以下顺序操作：

1. 用户已有 `run.json` 时执行 `continue`；已有 V3 `task.json` 或任务 ID 使用 `resume` / `task`，只查询和下载原任务。历史 6.x `/e/v1` 记录不再恢复，按报错指引新建任务。
2. 新任务执行 `doctor`，把用户原文写入 `original_request`。文生图选 `operation=image-generate`，参考图/遮罩编辑选 `image-edit`，动作链后续步骤选对应 `operation` 或显式 `model` 并传入 `from_record`（自动回填唯一实体；记录含多实体时停下向用户确认序号或 ID）。仅用户明确指定时才填 `model`，速度/细节偏好填 `image_priority`。
3. 本地素材先用 `upload`（V3 `aihub-file-upload`，≤ 50 MiB）取得公开 URL，写入 `inputs.images`，遮罩写入 `inputs.mask`。输出条件写入 `requirements`（如 `resolution`、`quality`、`complexity`、`background`、`output_format`、`num_outputs`）。运行 `plan`，结合 `describe --model <id>` 核对实时规格、价格估算与参数约束。
4. 运行 `run`。CLI 检查当前 Key 可见性并按保存策略执行；后续使用返回的 `run_record` 继续。`confirmation_required` 时列出下一模型、请求参数、估算价和原因，获用户明确确认后才传 `--confirm`，严禁直接执行含 token 的 `next_action`。
5. 只有 `delivered` 表示全部文件通过程序校验（含 PNG/JPEG/WebP/GIF/SVG 校验）；`partial` 先交付 `files` 并说明内层 `result.failed`。按需用宿主视觉能力查看成品，报告最终型号、估算口径与已尝试型号。

```bash
AIHUB_PLUGIN_DIR="<实际 Plugin 目录>"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" doctor --skill aihub-image
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" models --skill aihub-image --media image
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" describe --skill aihub-image --model "gpt-image-2.6-flare"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" plan --skill aihub-image --request-file "/任务目录/image-request.json"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" run --skill aihub-image \
  --request-file "/任务目录/image-request.json" --output-dir "/任务目录/data/aihub-studio" --wait-seconds 30
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" continue --skill aihub-image \
  --record "/任务目录/data/aihub-studio/20261204143025-任务摘要-run-a1b2c3d4/run.json" --wait-seconds 30
```

模型列表可见不等于生成渠道已通过验收。提交结果不明、仍在运行、查询/下载失败或画面不符合要求时，不触发替换生成；保留记录及已知任务 ID，按共用状态表继续。

### 交付校验与异常反馈

完成生成后，CLI 会自动对交付文件执行纯本地确定性校验（`delivery_check`：文件可读性、SHA-256、输出数量、尺寸、比例、格式与安全 SVG 结构校验），不调用外部模型，也不因校验差异自动重生成。若发现硬性输出条件不符，交付已有文件并说明具体差异，由用户决定是否调整或重做；如需检查画面内容，直接使用宿主原生视觉能力查看后反馈。

调用异常（含上游 404/403/503 API Key 分组错误 `key_group_issue` 与 V3 `error.hint` 参数降级建议）、结果待确认、部分完成或恢复时，读取并遵守[调用异常反馈与本地报告](../../references/error-reports.md)；遇分组错误须首轮直接告知原因、生效 Key 位置与控制台同格式脱敏 Key、前往 <https://api.aihubmax.com/keys> 或 `aihub-setting` 修改分组以及 `auto` + 完整「全局 Auto」指引，绝不自动改参重试付费请求。
