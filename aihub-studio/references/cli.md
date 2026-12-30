## 共用 CLI、配置与任务恢复

WorkBuddy 的 Plugin 安装、查询或更新按 [workbuddy-install.md](workbuddy-install.md) 使用当前应用的原生套件管理；给用户手动操作步骤时按该说明同时展示随包截图，指明“技能 → 套件 → 市场名称右侧的＋”。禁止另起 CodeBuddy CLI（包括帮助或校验命令）。下面的 `scripts/aihub.mjs` 是业务程序，使用 AIhub 配置；它不管理宿主插件安装。

五个 Skill 共用 Plugin 根目录下的 `scripts/aihub.mjs`。每会话的默认选择检查先按 [default-skills.md](default-skills.md) 执行；该离线入口只需要 Node，不读取业务凭证、不要求 ffprobe。业务调用再按“首次配置、缺项与配置修复”核对来源。以下命令中的 `AIHUB_PLUGIN_DIR` 必须替换为实际安装目录，`AIHUB_CALLER` 固定为当前 Skill 的名称：`aihub-image`、`aihub-video`、`aihub-audio`、`aihub-music`、`aihub-setting`。当前工作目录是用户任务目录，决定项目配置从哪里读取。

**Windows 原生统一使用 `scripts/aihub.ps1` 入口。** 它检查 Node.js 18+ 并固定入口/模块的路径解析选项，避免 Codex 默认沙箱中 Node 在启动前遍历不可列举的用户目录而报 `EPERM`；不修改沙箱、权限、环境配置或 cwd。下面及各 Skill 的 Bash 示例在 Windows 中将 `node ".../scripts/aihub.mjs"` 换为 `& ".../scripts/aihub.ps1"`，参数保持原样；无需由 Agent 每次补 Node 选项。纯凭证请求按下一节使用 `config-check --credentials-only`，不先跑 doctor。

```powershell
& "<实际 Plugin 目录>/scripts/aihub.ps1" config-check --skill aihub-image --credentials-only
```

```bash
AIHUB_PLUGIN_DIR="<实际 Plugin 目录>"
AIHUB_CALLER="aihub-image"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" doctor --skill "${AIHUB_CALLER}"
```

程序使用 Node.js 18 或更新版本；媒体文件检查需要 `ffprobe`（`aihub-setting` 无需媒体工具）。`doctor` 只检查本机运行条件和配置来源，不请求 AIhub，也不证明 Key / PAT 有效或生成渠道可用。`generate` 在提交前也会检查媒体工具。macOS 缺少 `ffprobe` 时安装命令是 `brew install ffmpeg`，程序不会自动安装系统工具。发行产物包含编译后的 JavaScript 与随包精简兜底索引 `catalog/fallback-index.json`，安装者不需要运行 `npm install`，也不需要原 MCP 服务。

### 首次配置、缺项与配置修复

先按 [配置检查、双页面入口与三级保存兜底](credential-setup.md) 执行（业务创作配置走 `--page configuration`，账户令牌与飞书提醒走 `--page account`）。保留真实业务 cwd、caller 与关闭全局的选择；检查无需媒体工具或线上请求。

页面保存受阻或无浏览器环境时，可通过 CLI L2/L3 兜底直接拉起系统文本编辑器并输出精确绝对路径与填写模板：

```bash
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" config-open-editor --skill "${AIHUB_CALLER}" \
  --target global --fields AIHUB_API_KEY
```

### 配置来源

创作业务凭证只需 `AIHUB_API_KEY`；账户与 Key 管理（`aihub-setting`）使用 `AIHUB_ACCESS_TOKEN` 与可选 `AIHUB_FEISHU_WEBHOOK_URL`，三者共享 `~/.config/aihub-studio/.env` 且按端点严格隔离、绝不混发。业务行为另支持当前 Skill 的 `AIHUB_<类型>_MODELS`、`AIHUB_MODEL_FALLBACK_POLICY` 和 `AIHUB_MODEL_MAX_ATTEMPTS`，完整名称与语义见 [模型配置](model-selection.md#可选配置)。`AIHUB_ERROR_REPORT_THRESHOLD` 与 `AIHUB_SUPPORT_URL` 见 [调用异常反馈与本地报告](error-reports.md)。用户旧 `.env` 中残留的 `AIHUB_UNDERSTANDING_MODELS`、`AIHUB_RESULT_CHECK_*`、`AIHUB_BASE_URL` 均被静默忽略，不报错也不修改原文件。每个变量独立按以下顺序使用首个非空值，模型列表整体替换、不跨层合并：

1. 当前进程环境变量。
2. 当前工作目录 `.env.local.aihub-studio`，五个 Skill 共用。
3. 当前工作目录 `.env.aihub-studio`，五个 Skill 共用。
4. 当前工作目录 `.env.local`。
5. 当前工作目录 `.env`。
6. 自动读取 `~/.config/aihub-studio/<skill-name>/.env.local`。
7. `~/.config/aihub-studio/<skill-name>/.env`。
8. `~/.config/aihub-studio/.env.local`。
9. `~/.config/aihub-studio/.env`。
10. `~/.config/<skill-name>/.env`，只补齐以上来源中缺失或为空的字段。

`<skill-name>` 必须是当前调用方的真实名称，与其 `SKILL.md` frontmatter `name` 一致。Plugin 名固定为 manifest 的 `aihub-studio`，不随安装目录、Agent 或版本变化。缺项、空值及空子目录继续回退；文件存在但无法读取时明确报错。无调用方的配置检查显式使用 `config-check --plugin-only`，与 `--skill` 互斥。

全局读取由加载器自动执行，正常调用不加参数。`--no-global-config` 关闭本次命令的全部五个全局层；`--use-global-config` 仅为旧命令兼容，两者同时传入报冲突。服务地址固定为 `https://api.aihubmax.com`。

`.env` 文件只解析 `KEY=value`、单引号或双引号包裹的值、整行注释和空行；同名项取最后一次，不执行 shell 展开或命令替换。不要用 `source` 加载配置，不把 API Key / PAT 放入命令行参数、参数 JSON、任务记录或聊天回复。

### 路线 C 动态目录、实时价格与参数查询

新任务先读 [任务 JSON、模型配置与切换](model-selection.md)，使用 `plan` → `run` → `continue`。选择顺序是本次用户明确型号、当前 Skill 配置列表、内置任务选型；Agent 不应先选内置型号再写入 `model`，否则会覆盖用户的配置。

```bash
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" models --skill "${AIHUB_CALLER}" --media image [--refresh-catalog] [--include-non-entry]
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" models --skill "${AIHUB_CALLER}" --media video --keyword "seedance"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" describe --skill "${AIHUB_CALLER}" --model "<模型 ID>" [--refresh-catalog] [--include-doc]
```

- `--media` 仅接受 `image`、`video`、`audio`（`--media understanding` 与 `understand` 命令已在 8.0.0 移除）。
- **三源交集与缓存**：`models` 在线融合 `GET https://aihubmax.com/models/data/index.json`（15 分钟本地磁盘缓存，带 `ETag`/`If-None-Match`，位置在 `%LOCALAPPDATA%/aihub-studio/cache/metadata` 或 `$XDG_CACHE_HOME/aihub-studio/metadata`）、`GET /api/pricing`（实时 `enable_groups`、`group_ratio`、`billing_expr`）与 `GET /v1/models`（当前 Key 实时可见清单），仅将 `in(/api/pricing) ∧ in(/v1/models) ∧ ¬in(hiddenModels)` 纳入可执行候选；缺项但平台已启用的模型会诊断当前 Key 缺失分组或自定义「自动分组顺序」未覆盖问题，附带生效 Key 位置与控制台同格式脱敏 Key（`sk-xxxx**********yyyy`），引导前往 <https://api.aihubmax.com/keys> 或使用 `aihub-setting` 的 `key-update` 迁移至 `auto` + 完整「全局 Auto」（`group="auto"`、`auto_groups=[]`、`cross_group_retry=true`）。
- **按需懒加载规格**：`describe` 按需加载单模型的 `data/models/<slug>.json`（加 `--include-doc` 时再加载 `data/docs/<slug>.md`），离线或网络受阻时按 `在线实时 → 未过期缓存 → 过期缓存(stale_cache) → 随包兜底(bundled_fallback)` 降级。
- **四类标准协议（彻底移除 `/e/v1`）**：
  1. `v3-async-task`：`POST /v3/task/submit`、`GET /v3/task/{id}`、`POST /v3/task/fetch`（1–50 条批量刷新）；提交、单查和批查中的 `model` 对应提交时选定的模型。收到 `SUBMITTED`、`QUEUED`、`IN_PROGRESS` 时保留原 ID 轮询，`FAILURE` 时读取 `fail_reason`。submit 直接返回 `status: "SUCCESS"` 时立即提取产物落盘。
  2. `v3-sync-multipart`：`POST /v3/task/submit`（`model=aihub-file-upload`，≤ 50 MiB 流式上传）。
  3. `gemini-native`：`POST /v1beta/models/{model}:generateContent`（适用于 `gemini-3.1-flash-image-preview`、`gemini-3-pro-image-preview`、`lyria-3-pro-preview`，严格跳过 `part.thought === true` 思考文本与思考图）。
  4. `openai-image`：`/v1/images/generations` 或 `/v1/images/edits`（支持 `url` 与 `b64_json`）。
- 同一模型同时声明 `v3-async-task` 与 `gemini-native`（如 `gemini-nano-banana-2.1`）时默认优先使用 `v3-async-task`。

### 账户与 API Key 命令（`aihub-setting`）

全部写操作与明文找回均需两段式 `--confirm <confirm_token>` 确认，详细参数与安全边界见 [账户、API Key 与飞书提醒操作手册](account-and-keys.md)：

```bash
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-list --skill aihub-setting [--keyword TEXT]
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-inspect --skill aihub-setting (--key-id ID | --keyword TEXT)
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-create --skill aihub-setting --request-file JSON [--confirm TOKEN]
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-reveal --skill aihub-setting (--key-id ID | --key-name NAME) [--output-file PATH] [--confirm TOKEN]
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-update --skill aihub-setting --key-id ID --request-file JSON [--confirm TOKEN]
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-status --skill aihub-setting --key-id ID --status enable|disable [--confirm TOKEN]
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-delete --skill aihub-setting --key-id ID [--confirm TOKEN]
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" balance-check --skill aihub-setting [--threshold-usd N | --threshold-quota N] [--notify-feishu] [--test-webhook]
```

### 上传输入文件

先完成 `doctor`。当所选模型需要远程输入，而用户只提供本地文件时，写一个上传 JSON 文件并调用：

```bash
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" upload --skill "${AIHUB_CALLER}" \
  --input-file "/任务目录/upload-input.json"
```

JSON 填写本地 `path` 与可选 `file_name`（不超过 255 字符，禁止路径分隔符、`.`、`..` 及控制字符）；旧 `/e/v1/files/upload/url` 与 `/e/v1/files/upload/base64` 已随 `/e/v1` 在 8.0.0 退役。本地 `path` 通过 `aihub-file-upload`（`POST /v3/task/submit`，`multipart/form-data`，`model=aihub-file-upload`）发送，须提供非空且不超过 50 MiB（52,428,800 字节）的文件，同步返回公开 URL 与默认 24 小时过期时间 `expires_at`。

需要转写录音时，将原路径直接交给 `audio-transcribe` 的 `plan/run`。Paraformer 分片上传中断或被拒时，使用 `upload-recover --receipt-file` 核验已有回执，或解决原因后使用 `upload-recover --retry-fragment` 指定原片，再通过 `continue` 接续同一 run，详见 [大文件转写与恢复](audio-transcription.md)。

### 单模型提交与 V3 任务恢复

新任务的 `run.json` 和可确认切换使用 [多模型执行流程](model-selection.md#执行与继续)。以下为保留的单模型 V3 底层入口与 `task.json` 恢复契约：

```bash
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" generate --skill "${AIHUB_CALLER}" \
  --media image --model "<V3 模型 ID>" \
  --params-file "/任务目录/params.json" --output-dir "/任务目录/outputs" [--notify-hook URL]
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" resume --skill "${AIHUB_CALLER}" \
  --record "/任务目录/outputs/aihub-UUID/task.json" --wait-seconds 30
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" task --skill "${AIHUB_CALLER}" \
  --task-id "<现有 V3 任务 ID>" --media image --output-dir "/任务目录/outputs" --wait-seconds 30
```

- **历史 `/e/v1` 记录防护**：对 6.x 及更早版本的 `/e/v1` `task.json`/`run.json`（或已退役的 `understanding` 记录）执行 `resume`/`continue`/`task` 时，CLI 会明确报错提示 `/e/v1` 已在 8.0.0 退役并指引新建任务，绝不静默伪造或重发付费请求。
- `resume` 默认等待预算 30 秒，`--wait-seconds` 最高 600 秒。等待到期且状态仍是 `waiting` 时继续有界等待，不能当成失败重发。

### 读取结果并决定下一步

程序输出结构化 JSON。下表适用于单模型入口和新 run 的内层 `result`；新 run 顶层状态见 [多模型状态表](model-selection.md#执行与继续)。应读取 JSON 状态，不仅看进程退出码。

| `status` | 含义与下一步 |
| --- | --- |
| `submitted` | 已拿到 V3 远端任务并保存记录；用 `resume` 查询同一任务。 |
| `waiting` | 远端任务尚未完成（`SUBMITTED`/`QUEUED`/`IN_PROGRESS`），本次等待预算已结束；继续恢复或交付恢复路径。 |
| `query_failed` | 本次查询失败；保留原任务，用 `resume` 重试查询。 |
| `recovery_failed` | 恢复命令的配置、记录读取、退役 `/e/v1` 防护或锁检查失败；保留已有记录，不能盲目重新生成。 |
| `persistence_failed` | 远端任务已知，但本地记录保存失败；保留 `task_id`，按 `next_action: task` 恢复，不能重新提交。 |
| `submission_unknown` | 写请求结果不明（`ambiguous: true`）；报告结果不明并保留记录，严禁自动重新生成。 |
| `not_submitted` | 本次提交未成功；若响应含 `key_group_issue`（上游 404/403/503 分组错误），首轮即直接告知原因、生效 Key 位置与控制台同格式脱敏 Key、`https://api.aihubmax.com/keys` 或 `aihub-setting` `key-update` 步骤及 `auto` + 完整「全局 Auto」推荐；若含 `error.hint` 参数降级建议，展示给用户后再由其决定是否修改重提。 |
| `remote_failed` | 远端任务终态 `FAILURE`；旧单模型入口报告 ID、原因与 `error.hint`，新 run 按保存策略决定是否切换。 |
| `download_pending` / `download_failed` | 已有结果待下载或全部下载校验失败；用 `resume` 继续下载。 |
| `partial` | 只有部分文件下载并校验成功；交付 `files`，列出 `failed`，继续恢复原记录。 |
| `delivered` | 全部结果文件（含纯文本/JSON/SVG 产物）已保存并通过本地确定性校验（`delivery_check`）；交付文件、实体 ID（`entities`）及校验摘要。 |

### 文件位置与保留

新 `run` 默认在调用项目 `data/aihub-studio/YYYYMMDDHHmmss-任务摘要-run-8hex/` 保存 `run.json`（含 `entities` 持久化与 `delivery_check`）；每次尝试的 `task.json` 和 `files/` 位于其 `attempt-N/aihub-UUID/` 下。首次错误生成的 `error-report.md`、`diagnostic.json`、`issue-draft.md` 和 `request-context.json` 均在同一目录。任务记录与成品绝不写入 Plugin 安装目录，程序不自动删除任务目录。

### ElevenLabs 音色设计与创建

`audio-voice-design`（`eleven_ttv_v3/voice-design`）使用 `plan/run/continue`。全部候选试听并明确选择后使用 `voice-create --skill aihub-audio --record <Design的task.json> --selection-file <selection.json>`（底层调用 V3 `voice-create`）；再次调用省略选择文件，只恢复原 Create。完整流程和 `voice_id` 保存提醒见 [ElevenLabs 音色设计与创建](elevenlabs-voice-creation.md)。
