## AIhub Studio Plugin 8.1.6

本补丁修复上游返回 API Key 分组错误时缺少排查指引的问题，并将业务 API Key 的脱敏展示对齐 AIhub 控制台格式：

- **上游 API Key 分组错误精准识别与四要素指引**：针对三类上游分组错误（HTTP `404` `model_not_found` 分组未配置模型、HTTP `403` 分组无权访问或已弃用、HTTP `503` `auto groups is not enabled`），CLI（`voices`、`upload`、`generate`、`run`、`models` 及分片上传 `upload_rejected`）与配置中心 ElevenLabs 音色库均确定性输出原因、当前生效 `AIHUB_API_KEY` 位置与控制台同格式脱敏 Key、前往 <https://api.aihubmax.com/keys> 或通过 `aihub-setting` `key-update` 修改分组的步骤，以及不熟悉分组时的推荐做法（将分组设为 `auto` 并恢复完整「全局 Auto」：`group="auto"`、`auto_groups=[]`、`cross_group_retry=true`）；零额外网络请求、不误伤普通 404/403，且 `issue-draft.md` 严格排除本机路径与脱敏指纹。
- **控制台同格式脱敏展示与自定义 Auto 诊断**：`AIHUB_API_KEY` 与 `aihub-setting` 的 `masked_key` 统一按控制台格式脱敏（如 `sk-dhjE**********k8Dy`，非 `sk-` 密钥如 PAT 保持 `head4****tail4`）；`aihub-setting` 的 `key-list` / `key-inspect` 为自定义「自动分组顺序」（`group="auto"` 且 `auto_groups` 非空）增加温和 404 排查提醒。
- **内置 Skill 版本**：Image `5.1.6`、Video `5.1.6`、Audio `8.0.7`、Music `7.1.6`、Setting `1.0.6`（`aihub-understanding` 已于 `8.0.0` 正式移除）。
- **平台文档转换说明（`doc2x-v3`）**：AIhub 平台提供 `doc2x-v3` 模型（**仅支持 PDF 解析并转换为 Markdown / LaTeX / DOCX，不支持 Word 作为输入**，见 <https://aihubmax.com/models/doc2x-v3>）；本插件聚焦多媒体创作与账户设置，未内置文档转换 Skill，Word 转 Markdown 请使用本地工具（如 `pandoc`、`markitdown` 等）。
- **版本记录与验收状态**：完整历史变更见 [更新记录](CHANGELOG.md)。Windows 本地回归、Schema 校验与隔离 Codex 实测随发布同步记录；按 2026-12-02 规则不使用 WorkBuddy 测试；**macOS 待验**，本批未调用真实线上付费服务。

让 Claude Code、Codex、WorkBuddy 或 Hermes 通过 AIhub 帮你生成和编辑图片、制作视频、语音与音乐，并管理 AIhub 账户与 API Key。普通看图和图片问答优先使用当前 Agent 的原生视觉能力。结果会保存到你指定的工作文件夹，Agent 会提供文件链接和本地确定性校验结果。

## 快速打开配置

在 Codex 发送 `$aihub-image 配置` 或 `$aihub-image 打开设置页面`，可直接取得本 Plugin 业务配置中心的有效链接和实际空闲期限；其余随包业务 Skill 同样支持（`$aihub-setting 配置` 或 `$aihub-setting 账户` 直接打开独立账户管理页面）。Claude Code 用对应 `/` 入口，WorkBuddy 明确选中该 Skill 后发送相同短语。缺少业务 Key 或 PAT 也能打开，页面保留实际项目、调用方和配置范围；只打开页面不会调用业务接口。

调用异常时，Agent 会先说明哪一步没有完成、对结果的影响、已知原因和下一步。可以继续查询或恢复的原任务会继续处理；需要你修复账号或选择是否修改要求时，会说明具体操作。提交结果待确认、部分完成和恢复成功分别说明，排障报告按需查看。

## 默认使用与提醒

首次在一个会话中调用本 Plugin 的任意 Skill，Agent 会检查自己的全局及当前项目规则是否已包含相应默认路由：图片/视频/音频/音乐创作与 AIhub 账户设置（`aihub-setting`）使用对应 Skill，普通看图、识字、图片问答继续优先使用当前 Agent 的原生视觉能力（`aihub-understanding` 已于 8.0.0 移除）。已有等效规则时不询问；缺少时依次提供“设为默认 (推荐) / 本次跳过 / 不再提醒”，同一会话只提示一次，未答复仍继续当前任务。

选择“设为默认”后，Agent 直接写入当前 Agent 的全局规则，不再二次确认；完成并回读后，展示实际写入的 [完整规则](references/default-skills-rule.md)、文件位置和影响范围。原生看图不会为此上传图片或发起 AIhub 理解请求。若你询问 PDF 或 Word 转 Markdown 能力，规则与 `aihub-setting` 会如实告知平台 `doc2x-v3` 仅支持 PDF 转 Markdown / LaTeX / DOCX（不支持 Word 输入）、本插件未内置文档转换 Skill、Word 转换请用本地工具。

生成类任务及 AIhub 账户管理按默认路由使用对应 Skill；网页或演示文稿中的图片生成等适用子任务也遵循此选择。每个子任务分别选择执行通道，只有选定 AIhub 后才要求实际通过其流程执行。AIhub 未安装、不可用、失败或能力不适用时，Agent 说明原因；需要其他通道时沿用你对本任务的明确选择或授权，其他不受影响的子任务继续执行。普通对话、代码、搜索、图表和通用 Office 创作不强行转交，辅助文件处理与宿主本地查看成品仍可使用适用工具。相同规则文件被多个 Agent 共用时会在选择前说明；写入成功与新会话实际加载会分别报告。

已有旧版默认规则（例如仍含已移除的 `aihub-understanding`）时，Agent 会自动识别差异并说明；更新 Plugin 不会自动修改个人规则。你可以说“把已有的 AIhub 默认规则升级到 8.0.0 新版（移除 understanding，加入 aihub-setting）”；Agent 会更新原规则或其引用的场景文件、核对读取入口并消除旧条款，完成后展示内容和差异。

“不再提醒”只记录提醒选择，不设置默认，也不删除已有规则。你可以说：

> 不再提醒我把 aihub-studio 设为默认，只对当前 Agent 生效。

> 重新开启 aihub-studio 的默认使用提醒。

偏好自动读取并保存到运行用户的 `~/.config/aihub-studio/settings.json`，按 Agent 类型和实际配置目录分别记录；同一 Plugin 的五个 Skill 与后续版本共用，另一个 Plugin 独立。这个偏好不从环境变量或 `.env` 读取。文件缺失默认开启，检查不创建文件；只有你要求关闭或重新开启才保存。禁用本次全局配置会一起跳过提醒检查并禁止保存。检查不需要 API key、不联网；未知宿主或检查失败会说明情况并继续原任务。

本版提供 Codex、Claude Code、WorkBuddy、Hermes 的规则入口和提醒流程。Hermes 使用当前 Profile 的 SOUL.md；提醒选择按实际 HERMES_HOME 隔离。AIhub 既有业务运行支持范围不因这项检查扩大。macOS/Linux 按实际运行用户目录保存；Windows 原生使用 Node 运行时用户目录下的 `.config/aihub-studio/settings.json`，WSL 使用 Linux 用户目录，两者不自动共享。宿主真实会话加载须单独核验。

## 能做什么

| 你要完成的事 | 对应 Skill | 可以得到的结果 |
| --- | --- | --- |
| 按描述画图、多图/遮罩编辑（GPT Image 2.6/2.5、Gemini、Kling 4.0、Midjourney 动作链）与 SVG/GIF 输出 | `aihub-image` | 图片文件（含安全 SVG 校验）与可延续实体记录 |
| 按文字、首帧图或参考素材生成视频（Seedance 2.5/-c/-f、MiniMax H3 7 型号、MAGI-2、Midjourney Video）、唇形同步（Sync 3）与数字人（Fabric 1.0） | `aihub-video` | 视频文件及按秒/按次同口径估算对比 |
| 语音合成、多音色对话、音效、人声分离、变声、配音、音色库/音色设计与大录音分片转写（ElevenLabs 11 个 V3 模型 + Paraformer V2） | `aihub-audio` | 音频文件、转写全文与时间戳或新创建音色 `voice_id` |
| 音乐创作与全套后期制作（Suno 34 个 V3 动作链、ElevenLabs Music、Lyria） | `aihub-music` | 音乐、分轨、MIDI、歌词或 MV 产物 |
| 管理 AIhub 账户访问令牌与 API Key（个人/团队/Agent 创建、找回保存、修改/迁移退役分组、停用、删除）及主账号余额飞书提醒 | `aihub-setting` | 脱敏操作回执、私有权限 Key 文件或飞书余额通知 |

目前插件未内置文档转换 Skill；AIhub 平台提供 `doc2x-v3` 模型（**仅支持 PDF 解析与转 Markdown / LaTeX / DOCX，不支持 Word 作为输入**，见 <https://aihubmax.com/models/doc2x-v3>），Word 转 Markdown 请使用本地工具。普通看图和图片问答优先直接使用当前 Agent 的原生视觉能力。

你可以本次指定模型，也可以为四个创作 Skill 配置按顺序尝试的模型。没有模型配置时，路线 C 动态引擎结合实时价格、当前 Key 可见分组与能力自动选型：图片默认 GPT Image 2.6（速度优先 Flare、细节优先 Sunburst，均支持文生图与参考图/遮罩编辑及 SVG/GIF）；视频默认扁平 V3 `seedance-2.5`（自动对比 `-c` 按次拐点价，原生过脸用 `-f`），唇形同步默认 `sync-3`，人像数字人默认 `fabric-1.0`；音频 TTS 默认 `eleven_v4/text-to-speech`、对话默认 `eleven_v4/text-to-dialogue`、大录音转写默认 `paraformer-v2`；音乐默认 `suno/music`（`mv: "chirp-v6"`）。候选必须符合输入和输出要求，估价仅供参考、最终以服务端账单为准（任务失败全额退还）。

可以把这些话复制给 Agent：

> 用 aihub-audio 朗读下面的文字：欢迎来到今天的节目。若尚未设置音色，打开 ElevenLabs 预置音色库让我选择。

> 用 aihub-audio 按我提供的台词顺序和音色 ID 生成多音色对话，保留服务返回的时间戳。

> 用 aihub-music 生成柔和钢琴背景音乐，使用纯音乐场景，保存返回的曲目。

> 检查上一次 ElevenLabs 任务并继续下载；使用原任务 ID。

ElevenLabs 音乐按实际输出整分钟向上取整计费；本轮 60 秒请求实际计 2 分钟，请求时长不能用来承诺最终费用。音频按实际文件格式保存，PCM 请求可能得到 WAV；语音时间戳里的空段会完整保留。

## ElevenLabs 预置音色库

> 用 aihub-audio 打开当前项目的 ElevenLabs 预置音色库，给我 HTML 页面链接。我想筛选、试听和收藏，再选择保存到当前项目或全局。

音色库与完整配置中心共用草稿。首次优先保存到可写全局，已有草稿接续原目标；关闭再打开保留选择及范围。“保存并使用”只提交实际修改或明确转存的音色／收藏，只改收藏不会重发默认音色。切换到全局前会说明需要清理的项目同项；不同内容由你选择采用哪份。目录保存在本机，更新失败保留原目录和草稿。样音使用已有预览，不提交语音生成。参见 [音色库说明](references/elevenlabs-voices.md)。

## ElevenLabs 音色设计

> 用 aihub-audio 设计一个自然温暖、清晰的成年中文旁白音色。把全部候选音频给我试听，等我明确选择后再保存；创建后给我 voice_id 和完整结果。

Design 按实际返回试听文本的 Unicode 字符收费，基础价 USD 0.08 / 1000 字符，整段计一次，不乘候选数，沿用分组倍率；Create 免费。候选 ID 不能用于合成。用户选择前不会创建，后续新音色合成使用自定义音色模型及创建后的 ID；参考音频只使用本人或已授权素材，不承诺精确复刻。

**生成的 `voice_id` 请自行妥善保存。平台不提供音色列表、音色查询或 ID 找回功能。** 任务查询仍可用。上游容量不足时保留失败和任务 ID，不自动重做或重发。参见[完整流程](references/elevenlabs-voice-creation.md)。

## 大录音转文字

可以直接说：

> 用 aihub-audio 完整转写这个录音。文件较大时按自然停顿处理，合并全文和全局时间戳，保留每段结果；中断后继续同一任务。

程序会上传音频并按片段调用 AIhub，消耗账号额度。满足所选模型与上传限制时整段处理，超限时分析实际波形，优先选较长停顿；没有合适停顿时在低能量处切分并保留短重叠。波形不能保证语义句末，重复内容会在边界去重，无法确定的部分会提示复核。

当前自动处理支持 Paraformer V2 及其 8 kHz 中文型号，其他候选缺少完整契约时明确说明。每个源最多 8 GiB，需要保存源快照及分片的磁盘空间。最终提供全文文本、含全局时间戳的结构化文件和逐段任务记录；服务未返回的时间戳不会补造，不把不同片段同号说话人视为同一人。查询或下载失败会继续原任务，提交不明时先核对远端状态。

完整原录音与转写结果在交付时仅执行本地文件与哈希确定性校验，不再上传原录音调用外部模型复核。需要详细边界时，可让 Agent 参考[转写说明](references/audio-transcription.md)。

## 开始前准备

- **Agent：**本版提供 Claude Code、Codex、WorkBuddy 与 Hermes 的完整 Plugin 入口；各宿主的实际验证范围见下文。
- **账号与 Key：**只需配置 `AIHUB_API_KEY`（调用服务的密钥），服务地址固定为 `https://api.aihubmax.com`。实际调用还取决于这把 Key 的模型授权、账号额度与所需模型能力；账号可用不代表每把 Key 都能调用同一模型。
- **运行工具：**添加插件市场需要 Git；运行任务需要 Node.js 18 或更新版本，以及 FFmpeg 中的 `ffprobe`；录音转写还需要 `ffmpeg` 分析与处理音频。可以让 Agent 检查并指导安装；Plugin 本身不会自动安装系统工具或本机模型，也不需要另行启动 MCP 服务。
- **Windows 文件保护：**保存私有任务、诊断或检查记录时需要系统自带的 Windows PowerShell 5.1 和支持访问权限的文件系统。程序在写入内容前限制为当前用户与 SYSTEM 可访问；无法设置或回读权限时停止保存并报告原因。只读配置检查不要求 FFmpeg 或这一步保存能力。
- **输入素材：**把文件放在 Agent 能访问的位置，或提供服务能访问的链接。录音转写可直接提供大文件，程序会按模型及上传限制自动处理；其他任务的本地上传限 50 MiB（52,428,800 字节），更大素材使用模型支持的远程链接。

**历史 1.2.0 验证范围：**Windows 原生已通过三宿主完整 Plugin 安装与 Skill 发现；Codex 默认沙箱及 WorkBuddy 已通过凭证缺项转交、手填、恢复与最小回退，Claude Code 已通过自然请求触发，配置闭环未实测。Secret Book 2.5.2 真实表配置、恢复与清理已通过。这些结果只覆盖配置能力，不代表新的 `setup-api-key` 转交已完成宿主验收。历史版本在 macOS 上直接运行共用程序，已完成部分图片生成、语音、转写、音乐、图片理解和 PDF 转换请求；Seedance 2.5、音画同步与数字人、Gemini 原生音乐，以及三宿主中的完整媒体业务仍需各自验收。Linux、WSL 与本版 macOS 流程尚未验证。

## 让 Agent 帮你安装

AIhub 通过 GitHub 与 CNB 来源分发（优先使用 GitHub，遇到网络故障时回退至同一版本的 CNB）。请按当前使用的 Agent 选择对应的安装说明。

### Claude Code：通过原生 Plugin 管理安装

复制下面这段话到 Claude Code：

```text
请在 Claude Code 中安装完整的 AIhub Studio Plugin（aihub-studio@aihub-marketplace）：优先用 https://github.com/cookaihq/aihub-marketplace.git，GitHub 网络故障时改用 https://cnb.cool/zhidateam/tannt/aihub-marketplace.git，保持同一 Plugin 和版本。先阅读仓库 README 和 aihub-studio/README.md，使用 Claude Code 的原生 Plugin 与 Marketplace 管理入口添加或复用 aihub-marketplace，再安装 aihub-studio，保留已有设置。分别报告市场添加、Plugin 安装、Skill 发现与调用的结果；如需新会话，请指导我操作。
```

### Codex：通过原生 Plugin 管理安装

复制下面这段话到 Codex：

```text
请在 Codex 中安装完整的 AIhub Studio Plugin（aihub-studio@aihub-marketplace）：优先用 https://github.com/cookaihq/aihub-marketplace.git，GitHub 网络故障时改用 https://cnb.cool/zhidateam/tannt/aihub-marketplace.git，保持同一 Plugin 和版本。先阅读仓库 README 和 aihub-studio/README.md，使用 Codex 的原生插件管理入口添加或复用 aihub-marketplace，再安装 aihub-studio，保留已有设置。分别报告市场添加、Plugin 安装、Skill 发现与调用的结果；如需新会话，请指导我操作。
```

### Hermes：通过原生 Plugin 管理安装

> 请在当前 Hermes Profile 安装完整 aihub-studio Plugin。先读仓库及 aihub-studio 的 README，通过 Hermes 原生安装入口使用 https://github.com/cookaihq/aihub-marketplace.git#aihub-studio；网络故障时换为 https://cnb.cool/zhidateam/tannt/aihub-marketplace.git#aihub-studio 的同一版本。保留已有设置和本地修改，启用后核对五个 Skill。显式加载 aihub-studio:aihub-image，运行本机配置检查，分别报告发现、执行与业务请求结果。缺 Key 时打开本 Plugin 自带配置中心（--page configuration 或 --page account），不单独复制 Skill 文件。

固定版本时，让 Agent 将已发布的 `aihub-studio/v8.1.6` tag 解析为完整 40 位提交 SHA，再传给安装器的 `--ref`；不能直接传 tag 名。未固定版本的安装可先检查 `hermes plugins check-updates`，你要求更新后由原生 `hermes plugins update aihub-studio` 更新完整包。固定版本不会随普通更新移动；更换版本时确认新提交，再由原生安装器使用同一来源、`--force --ref` 替换。当前 Profile 的安装、显式加载与自然请求选择分别核对；[Profile 与默认规则](references/default-skills.md#hermes-入口与-profile)说明实际目录。业务配置仍使用原有 `.config/aihub-studio/`，不会自动搬入 Profile。

### WorkBuddy：通过原生套件管理安装

复制下面这段话到 WorkBuddy：

```text
请在 WorkBuddy 中安装 AIhub Studio Plugin：优先用 https://github.com/cookaihq/aihub-marketplace.git，GitHub 网络故障时改用 https://cnb.cool/zhidateam/tannt/aihub-marketplace.git，保持同一 Plugin 和版本。先阅读 aihub-studio/README.md 和 aihub-studio/references/workbuddy-install.md，使用当前应用的原生套件管理，不另起 CodeBuddy CLI。需要我操作界面时，请在回复中展示随包的添加市场截图，并指明“技能 → 套件 → 市场名称右侧的＋”。安装完整的 aihub-studio@aihub-marketplace，保留已有设置，并确认 Skill 可发现和调用。
```

WorkBuddy 使用 **专家·技能·连接器 → 顶部“技能” → “套件” → 市场名称一行最右侧的圆形“＋”**；点击后才会出现“添加市场”窗口。下图来自 Windows WorkBuddy 5.6.2 的实机截图，macOS 5.6.2 的入口也已核对；图中的“此市场暂无套件”仅记录截图时的本机状态，不代表完整安装或 Skill 调用已验收。具体步骤见 [WorkBuddy 安装说明](references/workbuddy-install.md)。Agent 有界面操作能力时可代为完成，需要你操作时会同时展示截图和步骤。安装过程沿用 WorkBuddy 已有配置，不应为此新建 `.codebuddy`；无需手动执行终端命令。

![WorkBuddy 添加市场入口：顶部技能 → 套件 → 市场名称右侧的圆形＋](references/images/workbuddy-add-marketplace.png)

“套件”在“SkillHub”右侧；添加市场使用市场名称右侧的“＋”。

## 从旧 AIhub Plugin 迁移

1.0.0 将安装对象从 `aihub@plugin-marketplace` 改为 **`aihub-studio@aihub-marketplace`**。新市场与旧市场是两个独立安装来源；只更新旧市场中的 `aihub` 不会换成新名称。先核对并准备下文的新配置，再按上面当前 Agent 对应的安装说明安装 AIhub Studio；随后停用旧 `aihub`，打开新会话，核对实际加载的 Plugin 身份、版本与五个 Skill 的来源，再验证调用。确认新版本可用后才卸载旧对象，不自动删除其配置。保留旧市场中的其他 Plugin；不能在两份同名 Skill 都启用时，把调用成功认定为新版通过。

该次迁移保留五个当前 `aihub-*` Skill 体系、`AIHUB_*` 配置字段与既有任务记录（`aihub-understanding` 已于 8.0.0 移除，新增 `aihub-setting`）；3.0.0 的配置来源变化见下文。**Plugin 个人全局配置目录由 `~/.config/aihub/` 改为 `~/.config/aihub-studio/`；新版本不自动读取或搬迁旧 Plugin 目录。** 如果密钥只保存在旧目录，需要确认迁移或重新配置后才能使用新版本。当前 Skill 的 `~/.config/aihub-image/.env` 等普通 Skill 文件仍可作为末层来源。

需要迁移旧 Plugin 配置时，可以说：

> 请把旧 AIhub Plugin 的配置迁到 AIhub Studio：先只报告 `~/.config/aihub/` 中实际使用的共享文件、当前 Skill 专用文件和来源，将共享文件与 Skill 子目录映射到 `~/.config/aihub-studio/`；旧根目录的 Skill 后缀文件另行选择受支持的 Skill 子目录目标。核对新位置和环境变量、项目配置是否已有覆盖，列出将新增或替换的文件和字段，隐藏密钥，等我确认后再保存。保留旧文件，不合并不同账号；写完只检查本机配置来源，不提交业务请求。

共享 `.env`、`.env.local` 及 `<skill-name>/.env.local`、`<skill-name>/.env` 可保留相对位置；旧根 `.env.<skill-name>` 须单独确认新的 Skill 子目录目标及覆盖关系，不扫描备份文件，也不把各 Skill 的不同配置任选一份合并到共享文件。Windows 原生与 WSL 仍分别使用各自用户目录，不跨环境复制。安装、配置迁移和真实业务验证分别报告，旧目录在迁移确认前保持原状。

## 完成首次配置（业务配置页 & 独立账户管理页）

AIhub Studio 8.1.6 提供两个运行时隔离的配置页面，共享 `~/.config/aihub-studio/.env`（互不覆盖无关项）：

- **业务创作配置中心（`--page configuration`）**：配置 `AIHUB_API_KEY`、四类模型优先级列表、切换策略与音色库；
- **独立账户管理页面（`--page account`）**：专供 `aihub-setting` 配置最小权限访问令牌 `AIHUB_ACCESS_TOKEN`（PAT）与可选飞书余额提醒 `AIHUB_FEISHU_WEBHOOK_URL`（页面内含最小权限勾选指引与飞书机器人获取指引，并预留后续 API Key 用量扩展位）。

业务缺少 API Key 时，Agent 会打开业务配置中心；需要创建/管理 API Key 或配置飞书余额提醒时，Agent 会打开独立账户管理页面。你也可以直接复制下面任意一句话给 Agent：

> 打开 AIhub Studio 的业务配置页面。我会在网页填写 API Key，保存后请检查本机配置，再继续原任务。

> 用 aihub-setting 打开 AIhub 独立账户管理页面。我会在网页填写最小权限访问令牌（PAT）和飞书余额提醒 Webhook，保存后请检查本机配置。

> 如果页面点击保存失败，请帮我用记事本打开目标配置文件，或直接告诉我精确的文件路径和填写格式。

两页均内置 **保存失败三级兜底**：若网页保存受沙箱、权限或连接阻断，页面失败状态栏会立即提供 **L1「复制配置行」** 与 **L2「用记事本打开配置文件」** 按钮，同时展示 **L3 完整绝对路径与填写样例**；你在记事本粘贴保存后回到对话发送「已手动保存配置，请检查」，Agent 即用原加载器回读验证。详细流程见 [配置与双页面说明](references/credential-setup.md) 与 [账户与 API Key 手册](references/account-and-keys.md)。

页面先展示当前生效配置及逐项来源。展开项目／全局与文件只查看，不改变输入或草稿位置；普通修改沿用各项原位置。点击“暂存此项切换”才明确切换目标位置，预览需要清理的高层同项（如有冲突点击“核对切换内容”确认），其他设置保留，最终点击页面底部「保存修改」写入文件。不同内容必须明确选择，再次编辑会使旧决定失效。Key 标题旁有 [AIhub 控制台](https://api.aihubmax.com/keys) 获取链接，也可联系团队负责人分配。模型顺序和提醒偏好可在同页调整，服务地址无需展示或填写。

首次新增默认个人全局 `~/.config/aihub-studio/.env`；新增项目密钥默认使用 `.env.local.aihub-studio`，也可明确选择普通 `.env.local`，已有密钥可修复原文件。所有编辑、切换与删除均先暂存草稿，统一由底栏「保存修改」一次提交；删除需在“删除这项设置”气泡点击「确认暂存」后随底部保存生效。保存结果未知时先回读核对。页面不自动保存草稿，完整 Key 不进入聊天或进度记录；到期仍保留输入供复制。保存校验本机配置，不验证在线鉴权；主动打开音色库时会读取缓存或用音频配置获取线上目录。保存后回到原对话发送“配置已保存，请继续。”，Agent 重新检查原任务及授权后续接。

### 选择默认音色

> 请打开完整 AIhub Studio 配置中心，我想为 ElevenLabs V3 语音合成选择默认音色。让我搜索和试听预设音色、收藏候选，再保存选中的默认音色。

音色库通过 V3 免费接口 `elevenlabs/public-voices` 缓存完整目录，可按名称、ID、语种和描述搜索，并按语种、性别、分类筛选。点击播放只试听已有样音；点击星标收藏，点击“使用此音色”选中默认音色，再点击弹窗底部「完成选择」暂存到主表，最后点击配置中心底部「保存修改」统一写入（关闭或取消弹窗会自动回滚未确认的切换草稿）。自定义音色也可手填 ID。

默认值仅用于 ElevenLabs V3 TTS（`eleven_v4/text-to-speech`、`eleven_v4_turbo/text-to-speech`）未指定音色的新任务；本次明确指定的音色优先，对话任务仍逐段指定，已开始任务不受后来修改影响。收藏是个人候选列表，不会自动轮换或改变默认值。详细配置与来源见 [ElevenLabs 预置音色库与默认音色](references/model-selection.md#elevenlabs-预置音色库与默认音色)。

配置页面只供同机浏览器访问，闲置 60 分钟结束。**📱 手机或其他设备访问需要 FRP / Tailscale；让 Agent 先核对实际配置状态。** 明确选择文件编辑或没有浏览器时，Agent 可说明完整本机路径供本人填写，详见[配置衔接](references/credential-setup.md)。

保存后通过真实业务加载器复查；本机读取成功不代表线上鉴权或生成成功。未提交且原授权有效才继续，已提交或结果不明先查询原结果。业务配置不再提供 Secret Book 方式，受支持的本机文件按下表读取；3.0.0 退出的来源不会自动迁移。

### 从 2.x 升级的配置变化

3.0.0 新增项目 `.env.local.aihub-studio` 和 `.env.aihub-studio`，五个 Skill 共用。项目 `.env.<skill-name>` 与全局 `~/.config/aihub-studio/.env.<skill-name>` 不再读取；若 Key 只在这两处，升级后需要重新配置。Skill 子目录的 `.env.local/.env`、普通 Skill 的 `~/.config/<skill-name>/.env` 和普通项目 `.env.local/.env` 仍保留。

可对 Agent 说：“检查本次升级的配置来源，隐藏密钥，列出旧位置及受支持目标，等我确认后再迁移，保留原文件。”共享项目配置可选择 `.env.local.aihub-studio`，独立全局配置可选择 Skill 子目录；程序和安装过程都不会自动迁移。普通 `.env.aihub-studio` 可编辑非密钥设置和修复已有密钥；新增项目密钥使用上述本地文件，写前须被 Git 忽略且未跟踪。

### 更改完整配置目录

> 打开 AIhub Studio 配置中心的“配置文件位置”。我要分别设置完整的全局和当前项目配置目录，请先展示业务字段的保存目标，保留旧文件。

入口位于顶部当前项目路径旁，默认收起；展开后填写两个完整绝对目录，收起不会丢失草稿，与业务字段一起点底部“保存修改”。“恢复默认”同样先进入草稿，保存后生效。默认全局根是 `~/.config/aihub-studio`，默认项目根是实际工作文件夹。

`AIHUB_GLOBAL_CONFIG_DIR` 固定保存在默认全局根的 `.env`；`AIHUB_PROJECT_CONFIG_DIR` 固定保存在原工作文件夹的 `.env.local.aihub-studio`。程序先从进程环境及这两个固定文件解析目录，再读取选定根内的配置。环境中的目录设置优先且只读，按次 `--no-global-config` 继续跳过全局读取和保存。

完整根包含业务 `.env*`、全局 Skill 子目录及全局 `settings.json`。自定义根替换对应默认业务根；显式自定义全局目录时，还停用普通 Skill 的 `~/.config/<skill-name>/.env` 回退，旧默认文件仅保留目录定位职责。不设置自定义全局目录时，继续使用下表的既有回退链。

同次修改目录和业务项，明确修改的业务项直接写入新根，未改项不复制。页面预览显示实际来源和保存目标，保存检测新旧来源变化并回读；目录切换不会搬迁或删除文件，也不会改变工作目录、任务记录或产物位置。恢复默认后重新读取默认来源，自定义根中的文件保留。

### 配置保存在哪里，先读取哪一份？

以下表格描述默认目录；自定义后，项目四层和 Plugin 全局层分别位于选定根，普通 Skill 回退按上节退出。

修复按每个字段的实际来源确定原文件；来源为进程环境变量时，在原注入位置修复，页面只读展示其状态。

下面以图片 Skill `aihub-image` 为例，越靠前越优先。视频、音频、音乐和账户设置分别将全局 Skill 子目录名和普通 Skill 回退目录名中的 `aihub-image` 换成 `aihub-video`、`aihub-audio`、`aihub-music`、`aihub-setting`；Plugin 目录始终叫 `aihub-studio`。

| 顺序 | 位置 | 作用 |
| --- | --- | --- |
| 1 | 运行程序时的环境变量 | 当前进程已有或本次传入的设置 |
| 2 | 工作文件夹的 `.env.local.aihub-studio` | 当前项目内五个 Skill 共用的本地优先配置 |
| 3 | 工作文件夹的 `.env.aihub-studio` | 当前项目内五个 Skill 共用 |
| 4 | 工作文件夹的 `.env.local` | 当前项目内读取同名字段的 Skill 共用 |
| 5 | 工作文件夹的 `.env` | 当前项目的补充配置 |
| 6 | `~/.config/aihub-studio/aihub-image/.env.local` | 图片 Skill 子目录中的优先覆盖 |
| 7 | `~/.config/aihub-studio/aihub-image/.env` | 图片 Skill 子目录中的配置 |
| 8 | `~/.config/aihub-studio/.env.local` | 五个 Skill 共用的优先覆盖 |
| 9 | `~/.config/aihub-studio/.env` | 首次新增配置的默认保存位置，五个 Skill 共用 |
| 10 | `~/.config/aihub-image/.env` | 普通图片 Skill 的配置，仅补齐前面各层缺失或为空的项 |

只需要图片 Skill 使用不同全局设置时，可让 Agent 协助使用 `~/.config/aihub-studio/aihub-image/.env`；需要更高优先级时使用该子目录的 `.env.local`。无需预先创建五个子目录或复制相同密钥。每次只读取当前 Skill 的专用文件、Plugin 共享文件和当前 Skill 的普通全局 `.env`，不读取普通 Skill 目录的 `.env.local`，也不扫描其他 Skill、旧产品别名目录或 `.env.backup` 等文件。

**密钥及业务选项按字段取首个非空值。** 子目录不存在、目录为空、文件缺失或某项为空时，继续向下查找；Plugin 目录存在或已填好一项，也不阻止其他缺项读取第 10 层。文件存在但无法读取时会报错，所有来源都没有密钥就提示配置。服务地址始终固定，环境变量或文件中的旧 `AIHUB_BASE_URL` 被忽略，原文件保持不变。

“工作文件夹”是 **Agent 实际执行任务的文件夹**，不是 Plugin 安装目录。程序不向父文件夹搜索项目配置。个人全局配置自动读取，但环境变量和当前工作文件夹中的配置仍优先；全局文件不随工作文件夹切换而改变。

没有具体业务 Skill 时，配置检查可只查看工作文件夹的 `.env.local.aihub-studio`、`.env.aihub-studio`、`.env.local`、`.env` 与 Plugin 共享全局 `.env.local/.env`，不假借某个 Skill 或读取其专用层。这不代表五个 Skill 已全部验证。清除选定字段前可以只读预览清除后是否回退到其他来源；不会为预览临时修改文件。本机凭证检查无需 ffprobe，也不发线上鉴权请求。

| 实际运行环境 | Plugin 共用全局配置文件 | 普通 Skill 回退文件，以图片为例 |
| --- | --- | --- |
| macOS / Linux | `~/.config/aihub-studio/.env`，`~` 表示运行程序的用户个人文件夹 | `~/.config/aihub-image/.env` |
| Windows 原生环境 | `%USERPROFILE%\.config\aihub-studio\.env`，通常如 `C:\Users\你的用户名\.config\aihub-studio\.env` | `%USERPROFILE%\.config\aihub-image\.env` |
| WSL（Windows 上的 Linux 环境） | WSL 用户的 `~/.config/aihub-studio/.env`，通常如 `/home/你的Linux用户名/.config/aihub-studio/.env` | WSL 用户的 `~/.config/aihub-image/.env` |

表中的 `aihub-studio/` 内也可以保存 `.env.local` 及当前 Skill 的可选子目录。个人文件夹由实际运行程序的环境决定：macOS、Linux 和 WSL 优先使用 `HOME`，Windows 原生环境优先使用 `USERPROFILE`；未设置时使用系统提供的当前用户目录。WSL 不会自动读取 Windows 用户配置。可让 Agent 确认完整路径；**路径说明不代表对应平台已完成兼容性验证。**

两类全局目录默认都会读取。若某次任务只应使用环境变量和项目配置，可以说：

> 这次 AIhub 任务请关闭个人全局配置读取，同时跳过 Plugin 目录和普通 Skill 目录，只使用环境变量和当前工作文件夹中的配置，并报告实际来源。不要修改配置文件。

也可以明确要求 Agent 将新配置仅保存到项目的 `.env.local.aihub-studio`（也可明确选择普通 `.env.local`）；位于 Git 项目内时，写入密钥前须确认该文件未被跟踪且已被忽略。仅选择项目保存不会自动关闭全局读取，需要时使用上面的请求。

已有的 `~/.config/aihub-image/.env` 等当前 Skill 配置无需迁移，即可作为末层来源。同一用户下，同名 Skill 的独立安装和 Plugin 安装可能共用该文件，Plugin 中的非空值始终优先。默认保存位置仍是 `~/.config/aihub-studio/.env`，程序不会创建、复制或搬迁已有配置。若希望主动整理这些文件，可以说：

> 请检查我以前按 Skill 保存的 AIhub 配置，隐藏密钥，列出准确的源路径和目标路径，等我确认后再迁移。相同配置可放入 AIhub Studio Plugin 的共用文件，不同账号保留为各 Skill 的专用配置，保留已有文件，不自行覆盖。迁移是可选操作。

配置未生效时可以说：

> 请检查这次 AIhub 任务的实际工作文件夹，密钥来自哪个文件或环境变量，是否被更高优先级设置覆盖，并确认程序使用固定 AIhub 服务地址。只报告来源和是否已填写，不显示密钥，也不修改文件。

## 可选：模型顺序和失败切换

只填写 Key 就能使用各任务的内置型号。需要多个候选时，在已选择的配置文件中添加相应项，例如：

```dotenv
AIHUB_IMAGE_MODELS=gpt-image-2.5-flare,gpt-image-2.5-sunburst
AIHUB_MODEL_FALLBACK_POLICY=auto
AIHUB_MODEL_MAX_ATTEMPTS=2
```

| Skill | 模型列表配置名 |
| --- | --- |
| 图片 | `AIHUB_IMAGE_MODELS` |
| 视频与数字人 | `AIHUB_VIDEO_MODELS` |
| 音频与语音 | `AIHUB_AUDIO_MODELS` |
| 音乐 | `AIHUB_MUSIC_MODELS` |

旧 `.env` 文件中残留的 `AIHUB_UNDERSTANDING_MODELS`、`AIHUB_DOCUMENT_MODELS` 与 `AIHUB_RESULT_CHECK_*` 会被自动忽略，不会报错也不会改写原文件。

列表使用逗号分隔的精确型号，按顺序尝试；高优先级文件中的列表整体替换后面的列表。未配置时只选一个内置型号，不自动添加备用。本次对话明确指定型号时只用该型号，不再 fallback。

`AIHUB_MODEL_FALLBACK_POLICY` 有四种取值，均为可选：

| 值 | 行为 |
| --- | --- |
| `auto`（默认） | 在已配置且满足原要求的候选间自动尝试。 |
| `confirm` | 每次换模型前展示下一模型和参数，等你确认。 |
| `off` | 只尝试任务用途匹配的首个候选。 |
| `preflight_only` | 只允许在尚未提交生成前，跳过不可见或不兼容候选；提交后失败就停止。 |

`AIHUB_MODEL_MAX_ATTEMPTS` 可限制本次任务最多尝试几个模型，包括首选；默认最多尝试适用候选各一次。预检跳过、查询进度和下载不占次数。模型切换可能产生新的 API 费用。

配置型号后仍需已有参数转换支持：程序对每个候选分别检查，不会省略参考素材或降低指定时长、分辨率、音色等要求。例如 20 秒视频不能切换到最多支持 15 秒的型号。当前已接入的转换范围见 [模型与任务说明](references/model-selection.md#任务-json)。

自动切换只处理可确认的模型不可用或能力失败。提交结果不明、仍在运行、鉴权/额度/内容拒绝、未知服务错误、查询或下载失败都不会直接产生替换任务。内容不符合要求也不等于可以自动重做。继续任务使用已保存的列表和策略；修改配置不会改变已开始的任务。

## 本地确定性交付校验

任务完成并下载文件后，程序会自动执行纯本地确定性校验（`delivery_check`）：核对文件可读性、字节大小、SHA-256、输出数量、明确像素尺寸或短边分辨率、宽高比、图片格式、音视频时长及音轨存在性。

这一步完全在本地完成，不上传成品、不调用外部模型、不产生额外额度消耗，也不生成 `review.json`。若程序测出硬性输出条件不符，仍会交付已下载文件并说明具体差异，由你决定是否调整或重做，不会自动重新生成。需要核对画面、配音或内容细节时，可直接打开成品查看，或让当前 Agent 使用宿主原生视觉能力查看图片。

7.0.0 起移除 `AIHUB_RESULT_CHECK_ENABLED`、`AIHUB_RESULT_CHECK_PROVIDER`、`AIHUB_RESULT_CHECK_MODELS` 配置项与 `review` / `review-submit` / `review-recover` 命令。旧配置文件中的残留行会被忽略，不会导致配置加载失败。

## 请求出错后的本地报告

第一次接口请求失败、无效响应或远端任务执行失败时，就会在任务文件夹保存一份可阅读的 `error-report.md`。报告包含用户原始需求、实际提示词与参数、脱敏请求/响应、可观察的 HTTP 状态、任务状态、耗时和已有重试、模型切换情况。后续错误更新同一份文件；反复查询同一个失败任务不会增加错误次数。

默认反馈聚焦当前结果和后续处理，不重复列出日志附件。需要排查细节时，Agent 可提供简短的“排障报告”链接；完整请求、诊断和公开草稿仍留在本机。你可以说：

> 打开这次任务的本地错误汇总，解释实际请求、失败阶段和仍未知的信息。继续查询已有任务，不要重新提交。

HTTP 状态是客户端实际收到的 AIHub 响应，不代表供应商 HTTP 状态。远端任务可以在 HTTP 200 中报告失败；`service_unavailable` 本身不能证明上游宕机。服务没有返回的上游状态、路由和内部重试会标为未知，可让管理员按本地任务/请求 ID 查后台日志。旧诊断中固定填写的终止失败 HTTP 200 会标记为未经采集的历史值。

本地报告含私密提示词与素材定位信息，仅保存在本机；API Key、Authorization、Cookie 和链接签名会脱敏，二进制或超长内容明确标注省略。公开 Issue 草稿继续排除原始需求、素材链接和定位 ID。程序不会自动发送报告或创建 Issue，也不会为报告重发请求或改变模型切换策略。保存失败时保留原任务结果，并说明报告未完整保存。

`AIHUB_ERROR_REPORT_THRESHOLD` 保留旧配置兼容，不再延迟首次报告和提醒；`AIHUB_SUPPORT_URL` 保留服务支持入口。详细说明见[本地错误报告](references/error-reports.md)。

## 第一次使用

安装和配置完成后，选择用于保存素材和结果的工作文件夹，然后继续与 Agent 对话。**下面的请求会把描述发送到 AIhub，可能消耗账号额度或产生费用，并将结果下载到本机。** 涉及参考素材的任务还会上传文件或把素材链接发送给服务，供服务处理；只提供你允许用于这次任务的内容。

```text
用 aihub-image 生成一张正方形插画：一只戴红围巾的橘猫坐在窗边，
画面简洁，不添加文字。这次做常规草稿，速度优先。
把结果保存在当前工作文件夹的 data/aihub-studio/ 中，完成后给我图片文件链接，
并说明实际做了哪些文件和画面检查。
```

成功时会得到可打开的图片文件、完整路径、实际使用型号和检查说明。新任务默认保存在 `data/aihub-studio/20261106143025-任务摘要-run-a1b2c3d4/`，`run.json` 记录需求、候选和尝试过程；每个异步尝试保留自己的 `task.json`，最终成果集中在最外层任务的 `files/`；`task-info.json` 保存任务与可靠会话、Agent 关联。输出位置可以改成你需要的文件夹。

只有任务编号、进度或远程链接，还不算图片已交付。若仍在生成或下载失败，Agent 应保留原任务记录，说明当前状态并继续查询同一任务。交付文件时同时给出本地确定性校验摘要。

## 浏览产物

Markdown 详情现在显示标题、强调、列表、表格和文档同目录或子目录内的 PNG、JPEG、GIF、WebP 附图，支持中文和空格路径。缺图或不允许的引用显示原因；远程图片、越界路径和 SVG 不加载。复制与下载保留原始 Markdown，附图不增加产物数量。

> 打开当前项目的 AIhub Studio 产物页面。

默认“按任务”展示文件夹，点击后查看本次任务的文件，再进入详情。“按会话”在桌面左边选会话、右边看任务；“按文件”平铺所有成果。任务卡片最多横排显示 3 个不同格式的缩略图，图片和视频展示封面。顶部显示当前项目真实 Git 分支，手机支持逐层进入和返回。

新任务目录示例为 `data/aihub-studio/20261106143025-抖音评论分析-run-a1b2c3d4/`。程序保留创建者，并追加实际参与会话和 Agent；没有可靠身份的任务显示为“未关联会话”。Agent 整理的最终报告默认 Markdown，表格和数据保留 CSV/JSON，保存并登记后进入页面。失败、部分完成及零成果任务也可见，诊断和转写分片不计成果数。

本次页面只读取新规范任务，旧 `data/aihub/` 不扫描、不搬移、不补记录。整项任务放在其他目录时，由 Agent 显式指定该任务根。文件缺失或变更会保留记录并提示；页面不执行重试、删除或业务请求。

产物与配置页面独立，默认闲置 60 分钟结束；产物可选择本次常驻，停止后不影响已保存文件。**📱 跨设备访问需要 FRP / Tailscale，实际配置状态由 Agent 核对。**

## 常用请求

下面的任务同样可能发送素材并计费。把示例中的文件名换成你自己的文件名，并告诉 Agent 文件所在位置；也可以在支持附件的对话中提供文件，再让 Agent 确认是否能够读取。

| 对 Agent 说什么 | 预期结果 |
| --- | --- |
| 用 aihub-image 编辑我提供的 product.png，把背景改成浅灰色，尽量保留产品外观；细节优先，不赶时间。 | 使用 GPT Image 2.6 Sunburst（或配置的编辑模型）生成编辑图及本地校验结果 |
| 用 aihub-video 把我提供的 landscape.png 作为首帧，生成 5 秒、720p 的视频，让镜头缓慢向前移动。 | 视频文件、按秒 vs `-c` 按次估算对比与本地校验结果 |
| 用 aihub-audio 把“欢迎收听今天的节目”读成中文语音，使用我已保存的默认音色，保存音频并告诉我文件位置。 | 语音文件和文件检查结果 |
| 用 aihub-audio 把我提供的 interview.mp3 转成文字，保留服务返回的时间戳，并给我结果文件。 | 转写文字和保存结构化结果的 JSON 文件；是否含时间戳以服务返回内容为准 |
| 用 aihub-music 生成一段轻快的钢琴背景音乐，使用纯音乐场景，保存到当前项目并给我音频链接。 | 音乐文件（`suno/music`）及后续可延续的实体记录 |
| 用 aihub-setting 帮我创建一把个人自用 AIhub API Key（默认 Auto 低价优先、开启跨组重试），先给我预览确认，确认后写入我的全局配置。 | 经两段确认后创建并写入 `~/.config/aihub-studio/.env`，全程不输出明文 Key |
| 用 aihub-setting 帮我检查主账号余额，低于 10 美元时通过我配置的飞书机器人 Webhook 发提醒；顺便告诉我怎么配置定时自动检查。 | 输出实时余额、按阈值推送脱敏飞书提醒，并附 Webhook 获取与定时任务指引 |

## 任务中断和结果保存

新任务先保存 `run.json`，每次异步提交另存 `task.json`，拿到任务编号后继续写入。需要继续时，把上次返回的记录路径发给 Agent：

> 用上次的 AIhub Skill 继续这个任务：〈run.json 的完整路径〉。请核对原服务和密钥，按已保存的模型列表和切换策略继续，保留已成功的文件；提交结果不明时先停止核对。

路径来自上次任务结果，不需要自己编写记录。旧 `task.json` 和只有任务编号的任务仍可查询、下载原结果，不触发新生成。按记录恢复会核对原 Skill、服务地址和密钥，密钥换过后不能直接沿用旧记录。其他服务地址创建的旧任务会在联网前拒绝恢复，保留记录并提示使用原服务客户端继续；官方固定地址的旧任务仍可恢复。新 `run.json` 的继续流程在确认模型失败后，可能按保存策略提交下一候选。

- **等待结束不等于生成失败。** 可以继续查询同一任务。下载或文件检查失败，也应先恢复原任务；部分成功时先取得已通过检查的文件。
- **提交结果不明时不能保证自动恢复。** 若服务尚未返回任务编号，记录只能保存这次的不确定状态，无法据此找回远端任务。先核对原请求结果，不能把重新生成当作恢复，也不能假定不会计费。
- **Gemini 原生音乐没有可查询的任务编号。** 新流程会保存 run 和返回音频，但提交结果不明时不能据此找回远端结果或自动重发；直接原生命令也保存任务基本信息和结果记录。`lyria-3-pro` 则使用普通异步任务流程。
- **记录和结果由你保留。** 程序不会自动清理任务文件夹。删除记录会失去该记录提供的恢复入口；记录可能包含任务内容和素材链接，分享前请检查。文件不会写入 Plugin 安装目录。

文件交付阶段检查非空、类型、可解析性及硬性输出条件（尺寸、比例、时长、音轨、数量等）。它不等于完整播放、逐帧检查或主观内容审核；如需检查内容细节，可直接查看或按需单独调用理解能力。

## 遇到问题时，可以这样问

| 遇到的问题 | 发给 Agent 的话 |
| --- | --- |
| 插件市场找不到 AIhub，或安装后找不到 Skill | 请先确认使用的是 GitHub 还是 CNB，核对该来源是否已发布 aihub-studio、是否安装到当前 Agent、五个 Skill 是否完整，以及是否需要新会话；区分尚未发布或同步与本机安装问题。 |
| WorkBuddy 找不到“添加市场”按钮 | 请在回复中展示随包的添加市场截图，指明“技能 → 套件 → 市场名称右侧的＋”；“添加市场”是点击后的窗口标题。界面不同时先核对当前页面和版本。 |
| WorkBuddy 查询到空插件列表，或出现新的 `.codebuddy` 目录 | 停止另起 CodeBuddy CLI，按随包的 WorkBuddy 安装说明从原生套件管理查看市场和安装结果；保留已有目录及配置。仅补配置目录环境变量不能阻止旧版 CLI 创建诊断目录。 |
| 想用 CNB，但已添加 GitHub 的同名插件市场 | 请检查 aihub-marketplace 当前来源，说明切换到 CNB 的方式及对已安装插件的影响，保留我的插件和设置。 |
| 提示缺少 Node.js 或 ffprobe | 请检查当前运行环境中这两个工具是否能执行，并给出适合我的系统的安装或修复步骤。 |
| 缺少密钥，或修改配置后未生效 | 请报告缺失或错误字段的实际来源和依据，打开本 Plugin 配置中心供我修复；已有明确选择则沿用，修复原文件并重新检查，隐藏密钥值。 |
| 密钥被拒绝或查不到模型 | 请核对 AIhub 密钥的实际来源，区分认证被拒绝、网络异常、额度和权限问题。需要修复配置时打开本 Plugin 配置中心，修复后先验证，不自动重发原任务。 |
| 调用报 404（模型未在可用分组配置）、403 分组受限/已弃用或 503 自动分组未启用 | 请告诉我当前生效 AIhub API Key 所在位置与控制台同格式脱敏 Key（不显示完整明文 Key），并给出前往 https://api.aihubmax.com/keys 或用 aihub-setting 修改分组为 auto 并恢复完整「全局 Auto」的步骤。 |
| 模型访问被拒绝，或列表能看到但调用失败 | 请先核对本次生效的 AIhub API Key 来源，用同一把 Key 核对模型清单、实际模型和本次具体接口错误（不显示完整明文 Key，仅展示脱敏 Key 与来源位置）。清单可见、缺项或通用 403 不能单独证明模型授权；接口无法确认时，告诉我在 AIhub 控制台如何检查这把 Key 的模型使用权限与分组设置。保留已有结果，按原流程恢复。 |
| 只有任务编号，或等待、下载失败 | 请用已有记录或任务编号查询同一任务，列出已完成文件和仍未完成的部分，不重新生成。 |
| 提示提交结果不明 | 请保留当前记录，说明有没有任务编号，以及还能怎样核对原请求结果；先不要再次提交。 |
| 文件已下载，但不确定结果是否正确 | 请说明已经做过哪些文件检查，再根据可用的查看或试听能力检查内容，列出无法验证的部分。 |

## 更新

AIhub Studio 按完整 Plugin 更新，五个 Skill 会一起更新。更新对象是 `aihub-studio@aihub-marketplace`；从旧 `aihub@plugin-marketplace` 切换时按上面的迁移步骤操作。更新通过你当前使用的 Agent 的插件管理功能进行，读取当前已配置的 GitHub 或 CNB 来源；WorkBuddy 的查询和更新继续遵循 [WorkBuddy 安装说明](references/workbuddy-install.md)，沿用同一宿主配置目录。从 CNB 安装时，需要该版本已同步到 CNB 才能取得。本 Plugin 不带独立 Skill 的自动检查更新脚本，也不读取 `AUTO_UPDATE_CHECK` 开关。是否自动更新取决于宿主提供的功能和设置。

想了解新版时可以说：

> 请通过当前 Agent 的插件管理功能检查 AIhub 的已安装版本和当前来源的可用版本，告诉我来源是 GitHub 还是 CNB，并结合更新记录说明变更内容。这次只检查。

决定更新后可以说：

> 请把完整 AIhub Studio Plugin 更新到当前可用版本，保留我的个人全局配置、项目配置、任务记录和结果文件。完成后检查五个 Skill 能否发现和调用；如需新会话，请指导我操作。

检查更新与提交生成请求是两件事，不需要为检查更新生成图片或其他素材。版本变更见随包的 [更新记录](CHANGELOG.md)；需要进一步诊断时，可让 Agent 参考 [配置与任务恢复说明](references/cli.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。
