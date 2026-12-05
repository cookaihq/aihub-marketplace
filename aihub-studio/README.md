## AIhub Studio Plugin 8.1.1

修复 macOS 本地工具取消后立即返回的问题，等待子进程退出后再报告取消。配置中心并发首次保存时，共用事务目录允许由任一页面先创建，两个页面仍通过同一事务锁协调。

在 macOS 26.3（Apple Silicon）使用隔离 Codex CLI 0.173.0 安装并核对五个内置 Skill，验证配置检查、模型说明、规划、默认技能入口及独立配置中心和账户页。线上目录、模型说明和规划查询成功。音色查询返回 HTTP 404。锁屏期间通过测试替身核对编辑器调用参数，默认编辑器窗口未实测。8.1.1 的 Windows 回归待复验。

本版内置 Skill 为 Image 5.1.1、Video 5.1.1、Audio 8.0.2、Music 7.1.1、Setting 1.0.2。

## AIhub Studio Plugin 8.1.0

对齐平台最新 **`v2026-12-04.7`** 模型目录、24 个新增多媒体模型与厂商拆分分组（新增 `bytedance`、`seedream-cheap`、`openai`、`microsoft`、`xai`、`xai-cheap`、`kling`、`alibaba`、`google`、`black-forest-labs`、`flux-official-cheap` 等，并识别已下线旧组 `image`/`seedance`）：

- **新增能力与协议对齐**：
  - 图像新增 `image-utility` 操作支持 `seedream-5.5/layerize`（自动提取 `layers[]` 多层结果）与 `midjourney/describe`（正确映射 `input.image`）；支持 `seedream-5.5`、`flux-3.1` / `3.1-fast` / `flux-3-image` / `klein`、`mai-image-2.7` / `flash`、`grok-imagine-image-2.0`。
  - 视频新增 `kling-4.0/*video*` 与 `kling-4.0-flash/*video*`（自动构建 `contents[]`、`settings.*`、`hdr` 附加费与 `omni-video` 0.6x 乘数）、`wan3.0-video` / `-prime`（含参考视频秒数累计）、`gemini-omni-1.2-flash` / `upscale`（持久化 `interaction_id`）、`flux-3-video`（`draft` / `extend` / `draft_cache`）与数字人 `omnihuman-2.0`（支持可选 `prompt`，不发送 `resolution`）。
  - 音乐新增 V3 `lyria-3.5`（`$0.10/首`，支持可选参考图 `image_url`）；将实时对话模型 `gpt-realtime-2.1` / `-mini` 排除于文件创作任务外。
- **估价、可见性与分组诊断升级**：支持多插件变体分摊计价（`seedream-5.5` 单张 1.5K/2K/4K PNG 在 `seedream-cheap` 按 `$0.028/次` 估算，`1k`/`jpeg`/`transparent`/多图自动回退 `bytedance`）、非下划线 `tier_override`（`draft` / `extend_<res>` / `<res>_medium`）、条件括号加收（如 HDR）；兼容 New API `/v1/models` 因 `HasModelBillingConfig` 省略仅在 `billing_plugin_variants` 计费的 85 个 V3 模型，基于单分组哨兵推断当前 Key 分组可见性并自动放行执行；识别已下线分组（`image`/`seedance`/`seedance-cheap`/`seedance-face`）`403` 风险与一键迁移引导。
- **随包兜底刷新**：`catalog/fallback-index.json` 同步升级至 `v2026-12-04.7`（共 `132` 条：覆盖 `v2026-12-04.7` 全部 `131` 个非对话模型并保留 `lyria-3-pro-preview`）。
- **内置 Skill 版本**：Image `5.1.0`、Video `5.1.0`、Audio `8.0.1`、Music `7.1.0`、Setting `1.0.1`。
- **验收状态**：Windows 本地离线回归、隔离 `CODEX_HOME` Codex `0.172.0` 安装与线上 `https://api.aihubmax.com`（`v2026-12-04.7`）零费用只读 + 独立账户页（`--page account`）PAT 全生命周期闭环均已通过（按 2026-12-02 规则不使用 WorkBuddy 测试，未调用付费生成服务），**macOS 待验**（待 `8.1.0` 发布后在配对 Mac 实机验收并发布 `8.1.1`）。

以下为 8.0.0 的架构升级与历史说明。

## AIhub Studio Plugin 8.0.0

全面迁移至 AIhub **V3 统一异步契约**与**路线 C 动态元数据/同口径估价/多步动作链引擎**，正式移除 `aihub-understanding`，新增内置账户管理 Skill **`aihub-setting`（`1.0.0`）** 及与业务创作配置中心分离的**独立账户管理页面（`--page account`）**，并在两页与 CLI 全面接入保存失败三级兜底。

- **不兼容变更与迁移**：
  - 彻底移除 `/e/v1` 端点及历史 6.x `/e/v1` 任务兼容分支（继续旧 `/e/v1` 或 `understanding` 记录时会给出明确退役提示并指引新建任务，绝不静默重发付费请求）。
  - 正式移除 `aihub-understanding` Skill、`understand` 命令及 `AIHUB_UNDERSTANDING_MODELS` 配置项（旧 `.env` 中残留的 `AIHUB_UNDERSTANDING_MODELS` 与 `AIHUB_RESULT_CHECK_*` 静默忽略，不报错也不修改原文件）。普通看图与图片问答继续优先使用当前宿主原生视觉能力。
  - 全面开放 **GPT Image 2.6** 多图/遮罩编辑与 SVG/GIF 输出；视频、音频、音乐统一采用扁平 V3 型号（`seedance-2.5`、`minimax-h3*`、`eleven_v4/text-to-speech`、`eleven_v4/text-to-dialogue`、`scribe_v3/speech-to-text`、`suno/music` 等），传入旧型号时精确提示迁移。
- **内置 Skill 版本**：Image `5.0.0`、Video `5.0.0`、Audio `8.0.0`、Music `7.0.0`、Setting `1.0.0`（新增）；Understanding 移除。
- **平台文档转换说明（`doc2x-v3`）**：AIhub 平台提供 `doc2x-v3` 模型（**仅支持 PDF 解析并转换为 Markdown / LaTeX / DOCX，不支持 Word 作为输入**，见 <https://api.aihubmax.com/pricing/doc2x-v3>）；本插件聚焦多媒体创作与账户设置，未内置文档转换 Skill，Word 转 Markdown 请使用本地工具（如 `pandoc`、`markitdown` 等）。
- **验收状态**：Windows 本地离线全量验证已通过：`npm run build` / `npm run typecheck`、全部 35 个 Node 测试文件（232/232 项分组无争抢复跑 100% 通过，覆盖 V3 协议、路线 C 估价与动作链、`aihub-setting` 全生命周期、长音频分片与回执恢复）、61/61 项 Python UI 测试及 `test_sync_ui.py`、五 Skill `skill-schema`（`standard` + `workspace`）零错误；隔离 `CODEX_HOME` 下 Windows 原生 Codex 0.172.0 已通过 `aihub-studio@aihub-marketplace 8.0.0` 安装、五 Skill 发现（`aihub-understanding` 缺失确认）与离线 `config-check` / `describe` / `plan` / `default-skills` 实测；独立浏览器（`ego-browser`）已验证 `--page configuration` 与 `--page account` 桌面端及 `390×844` 移动端（0 溢出）、PAT/飞书折叠指引、`#account-panel-slot` 及触发失败后的 L1/L2/L3 兜底区。按 2026-12-02 规则不使用 WorkBuddy 测试；**线上实网联调（待 `new-api-plugin` `cookaihq/aihub-studio-v7-prep` 与 `projects_ops` 合并部署后执行）及 macOS 待验**；未调用真实线上付费服务。

以下为历史 7.0.0 的功能与验收记录。

## AIhub Studio Plugin 7.0.0

移除外部 AI 模型结果内容检查流程（不再默认或自动调用 `gemini-4-hydrogen` 等外部模型复核产物），仅保留纯本地确定性交付校验（`delivery_check`：文件可读性、SHA-256、输出数量、像素尺寸/宽高比、格式、时长、音轨等），零额外模型费用与上传开销。

- **不兼容变更与迁移**：移除 `review`、`review-submit`、`review-recover` 命令，移除 `AIHUB_RESULT_CHECK_ENABLED`、`AIHUB_RESULT_CHECK_PROVIDER`、`AIHUB_RESULT_CHECK_MODELS` 配置项及配置中心对应分组，移除任务请求中的 `review_requirements` / `requirement_revisions` 字段。旧 `.env` 文件中残留的 `AIHUB_RESULT_CHECK_*` 行会被自动忽略，不会报错，也不会自动修改用户文件；如需 AI 核对某个成品内容，可直接使用宿主能力或按需单独调用 `aihub-understanding`。
- **内置 Skill 版本**：Image 4.0.0、Video 4.0.0、Audio 7.0.0、Music 6.0.0、Understanding 4.0.0。
- **验收状态**：Windows 原生 Codex 0.172.0 工作区沙箱已通过五个 Skill 发现与离线 `doctor`（旧 `.env` 残留 `AIHUB_RESULT_CHECK_*` 静默忽略、输出不含 `result_check`）、退役命令 `review`/`review-submit`/`review-recover` 与请求字段 `review_requirements` 拒绝，以及离线图片/音频生成闭环（`delivery_check: matched`、0 次 `/llm/` 请求、0 个 `review.json`）。按 2026-12-02 规则不使用 WorkBuddy 测试；**macOS 待验**；未调用真实线上付费服务。

以下为 6.6.6 的功能与验收记录。

## 6.6.6 本地上传切换为 aihub-file-upload

全插件本地文件上传（CLI `upload --path`、Paraformer 音频分片及 AIhub 外部结果检查）已切换为免费配套的 `aihub-file-upload`（`POST /v3/task/submit`，`multipart/form-data`，`model=aihub-file-upload`）。单文件客户端上限提升至 50 MiB（52,428,800 字节），不再受旧 300 MB TempStore 配额约束，同步返回公开直链与默认 24 小时过期时间（`expires_at`）。已创建的 6.5/6.6 历史转写 run 可通过 `upload-recover` + `continue` 保留已完成片段，改用新接口续传剩余分片。五个内置 Skill 同步更新：Audio 6.5.5、Image / Video 3.4.7、Music 5.3.7、Understanding 3.3.7。

Windows 原生 Codex 0.172.0 工作区沙箱已通过整包安装、五个 Skill 发现与 `doctor`、本地上传、旧 6.6.5 拒绝分片续传及 50 MiB 以上 FLAC 分片转写离线闭环。按 2026-12-02 规则不使用 WorkBuddy 测试，macOS 待验。

## 6.6.5 上传拒绝恢复与 FLAC 分片

Paraformer 现在可接续因分片上传被拒而停止的旧任务。可以对 Agent 说：“用原转写记录和这个上传回执接着处理，保留已完成的片段。”如果没有可用回执，可以在解决拒绝原因后，请 Agent 重传原来被拒的那一片。[分片上传恢复](references/audio-transcription.md#用回执恢复分片上传)

新任务需要转换或分段时优先用 FLAC 压缩音频，复用原波形切分规则。已生成分片的任务继续使用原文件。音频 Skill 随整包更新到 6.5.4。

Windows 原生 Codex 0.172.0 已通过整包安装、五个 Skill 发现与 `doctor`、合成旧任务的接续，以及新 FLAC 分片转写的离线闭环。WorkBuddy 本批按用户选择跳过，macOS 待验。

## 6.6.4 Windows 子进程捕获

Windows 子进程捕获将临时文件写入工作目录中已有的 `.tmp/`。未找到实际的 `.tmp/` 目录时，会在工作目录直接创建本次调用独有的临时目录。结束后只清理本次调用创建的目录，项目根目录不会再出现由捕获创建的 `tmp/`。

Windows 原生 Codex 0.172.0 的工作区沙箱已通过五个 Skill 的离线 `doctor`、合成音频处理及 11 项捕获回归。WorkBuddy 按用户确认本次跳过，macOS 待验。

通用本地素材、Paraformer 分片和 AIhub 结果检查使用 multipart 文件流。每次上传最多等待 120 秒，单个文件仍使用 20 MiB 客户端上限。

可对 Agent 说“用原任务记录和已取得的上传回执恢复这个录音的转写，继续处理剩余片段。”Agent 会回读文件并比对 SHA-256，核验回执后接续同一个 run。上传回执仍需可访问，恢复细则见[分片上传恢复](references/audio-transcription.md#用回执恢复分片上传)。

6.6.3 在 Windows 原生 Codex 0.172.0 上通过整包安装、五个 Skill 发现与 `doctor`、合成文件上传和旧转写回执恢复。该批的 WorkBuddy 实测按用户决定跳过，macOS 待验。

## 6.6.2 配置保存

配置和音色选择器统一保留草稿。独立有效项可部分成功；无关模型或偏好错误不阻塞保存。全局保存使用用户本地协调目录，不依赖项目可写。所有配置编辑均在底部点击「保存修改」后写入。失败项会保留草稿；结果待确认时先核对原操作，不直接重复保存。

可以对 Agent 说：“打开配置页面，我要修改设置；保存后请回读实际文件，告诉我哪些项成功、哪些项还需处理。”

本批使用 Windows 原生环境验收配置保存；macOS 待验，WorkBuddy 按本批用户决定免实测。历史版本的业务验收范围继续按下文分别记录，本次不包含付费业务调用。

6.6.1 明确说明 AIhub Studio 的结果内容检查用于核对成品是否满足要求，并分别报告文件检查、实际内容观察、外部模型复核和未覆盖部分。提示会解释如何仅本次或在明确范围内长期关闭，以及关闭后文件格式和可解析性检查仍继续；外部模型检查会额外消耗额度。

报错会说明失败步骤、实际模型或尚未选出／提交、具体服务错误、已有结果与恢复办法。模型访问问题先核对本次生效的 API Key 来源和同一 Key 的查询／调用证据；通用 403、清单可见或缺项均不能单独证明模型授权。明确的额度、能力或内容错误优先按服务错误码解释。保留原任务和成品，不为补检查而重新生成。

本包内置 Image / Video 3.4.4、Audio 6.5.1、Music 5.3.4、Understanding 3.3.4。模型默认值和现有付费、切换、恢复规则沿用。

Windows 原生 Codex 0.170.0 默认沙箱已完成开发源五 Skill 的 14 个离线反馈场景和公开配置来源检查；最终分类／传输／公开恢复 42 项、关键检查复测五项及五 Skill 官方规范检查通过。未重新安装 Plugin、验证隐式触发或调用真实付费业务；macOS 待验，WorkBuddy 本次按用户确认跳过，Claude Code 与 Hermes 未实测。

以下为 6.6.0 的功能与验收记录。

6.6.0 新增已交付转写的检查凭证恢复。可以告诉 Agent：“我已选择新的 AIhub 检查凭证，请保留原转写和历史，授权读取同一个 run，并明确重检；不要重新转写。”Agent 会先离线核验原身份、源文件和产物，记录恢复授权，再用新凭证创建检查；进行中、提交不明或文件变化会阻断。公开步骤见[转写恢复](references/audio-transcription.md#已交付转写更换检查凭证)，上层工具仍须接受所装 Plugin 版本。

同时修复理解与结果检查的系统指令映射：严格 JSON 指令通过 Gateway 支持的 system 消息发送，携带已测媒体时长，核对已有输出并保留差异。普通文本或覆盖不足仍不能通过，检查不会改写原转写。内置 Image / Video 3.4.3、Audio 6.5.0、Music 5.3.3、Understanding 3.3.3。

Windows 原生 Codex 已通过公开入口的独立 20 秒真实重检，返回逐项 JSON 与 `mismatched`，旧检查保留，原 ASR 提交次数和文件哈希未变；原完整业务任务未启动或修改。Codex 0.169.0 的 workspaceWrite／unelevated 受限身份下，两项隔离恢复场景通过，覆盖旧 6.5.3 检查记录、新检查身份、文件变化和未知提交保护；其他受影响回归 68 项及最终相关回归 14 项通过，构建、类型与五 Skill 规范检查通过。发布后的正式安装与发现另行核验；WorkBuddy、Claude Code、Hermes 本批未运行，macOS 待验。

以下为 6.5.3 的功能与验收记录。

6.5.3 修复 Windows 私有任务文件位于深目录时 PowerShell 在执行保护脚本前超时：保留宿主的 TEMP／TMP，不再把它们指向目标文件的父目录。目标路径、私有文件白名单与创建时保护保持原契约；捕获目录创建和显式子进程 cwd 使用 Windows 长路径表示，仍在实际项目目录内。

本包内置 Image / Video 3.4.2、Audio 6.4.3、Music 5.3.2、Understanding 3.3.2，包含五个 Skill 共用的深路径私有状态与媒体捕获修复。可以直接告诉 Agent：“在我的原目录检查 AIhub 环境，用本地合成音频验证深路径读写、分段和恢复，先不上传或转写。”本次保持原超时预算，目录沿用 OS／父目录默认权限。

Windows 原生 Codex 0.169.0 的 workspaceWrite／unelevated 环境已通过九项捕获契约、五个公开 doctor、390–399 字符中文／空格私有路径的合成音频准备、独立 ACL／目录继承检查及新进程原子状态恢复。Video 的既有离线合成 run 通过公开 resume 恢复交付，上传／生成计数仍为 1/1，实际审阅门保留。完整 34 个 Node 测试文件分组覆盖，原 npm test 达到既有 900 秒总预算，剩余 14 文件以原并发和用例时限补齐，129/129 通过；构建、类型和五 Skill 规范检查通过。WorkBuddy 本批按用户确认跳过；Claude Code、Hermes 和 macOS 本批未实测，未提交真实 ASR 或付费业务。

以下为 6.5.2 的功能与验收记录。

6.5.2 修复 Windows 原生 Codex 受限身份下 ffmpeg／ffprobe 捕获输出时的 EPERM，覆盖环境检查、音频准备、媒体测量和结果校验。临时捕获使用独立的私有文件，保留参数、UTF-8／二进制输出、退出诊断、超时、停止和输出预算；Windows 私有任务文件在创建时设置权限，目录继承操作系统／父目录权限。可以直接告诉 Agent：“检查 AIhub 音频环境，用本地合成音频验证探测和分段，先不上传或转写。”

本包内置 Image / Video 3.4.1、Audio 6.4.2、Music 5.3.1、Understanding 3.3.1；五个 Skill 均包含共用私有状态与媒体结果校验修复。Windows 原生 Codex 0.169.0 的 workspaceWrite／unelevated 环境已通过八项捕获契约测试。WorkBuddy 本批按用户确认跳过，Claude Code 与 macOS 未实测；未提交云端 ASR 或调用付费业务。Windows 捕获按流限制保留输出，定期检查文件大小并停止超限子进程，磁盘占用可在检查间隔内短暂超过预算。

Windows 已完成完整候选 Plugin 的隔离安装、五个公开 doctor、合成音频准备／校验及独立文件权限检查。全部 34 个 Node 测试文件分组覆盖：原 npm test 达到既有 900 秒总预算，剩余文件及最终受影响项以原并发和单用例时限补齐，补齐组 140/140 通过；构建、类型和五 Skill 规范检查通过。

以下为 6.5.1 的功能与验收记录。

6.5.1 修复 ElevenLabs 音色库首次下载和“重新下载”的完整目录获取：逐页顺序读取，保留每条音色的全部字段，全部成功后才替换本机缓存；中途失败继续使用原目录。目录通常低频更新，搜索和各项筛选在本机完成，需要最新目录时再主动下载。可直接告诉 Agent：“打开 ElevenLabs 音色库，筛选中文女声和旁白；需要时重新下载完整目录，先不生成语音。”

Audio Skill 为 6.4.1，其他 Skill 版本沿用。Windows 分页、缓存及受影响回归已完成，独立浏览器验证首次下载、本地筛选、主动更新、失败保留、空目录及390px布局；正式接口使用已有业务 Key 顺序取得15,450条、155页。Codex0.169.0默认沙箱通过项目级源码Skill的原生发现、显式调用及配置页链接交付；测试子进程使用同哈希uv副本，未修复原WinGet路径权限。本批未重新安装完整 Plugin，媒体生成与 macOS 待验；WorkBuddy 按用户确认本批跳过。

以下为 6.5.0 的功能与验收记录。

6.5.0 支持自定义完整全局／当前项目配置目录。打开配置中心，在顶部项目路径旁展开“配置文件位置”，修改目录与业务设置后一起保存；未修改的设置不会复制，恢复默认也不会删除自定义根内的文件。目录设置留在默认位置，业务配置及 settings.json 从选定目录读取，工作目录与产物位置保持原样。

本包内置 Image / Video 3.4.0、Audio 6.4.0、Music 5.3.0、Understanding 3.3.0，共用 UI 核心为 2.1.0。Windows 配置专项 21 项、两产品共用 UI 回归 54 项通过；全部 32 个编译测试文件分组补齐，原 npm 全套触及 900 秒总预算，未放宽单用例超时。实际 Codex 从项目级 Skill 入口原生发现任务源码，两产品正式配置页离线闭环共 64 项、独立浏览器桌面／键盘／390px 检查通过。macOS 待验，WorkBuddy 按本次用户确认跳过；未调用线上或付费业务。

以下为 6.4.2 的功能与验收记录。

6.4.2 将五个 Skill 共用的内置结果检查模型改为 `gemini-4-hydrogen`，与 Understanding 的主任务默认模型一致。两项设置继续独立生效；已有检查模型配置和已提交的检查任务继续使用原选择。配置中心、CLI 帮助及检查说明同步更新。

本包内置 Image / Video 3.3.1、Audio 6.3.1、Music 5.2.1、Understanding 3.2.2；五个 Skill 的补丁版本包含共用检查默认值变化。

Windows 原生 Codex 开发源显式调用确认五个 Skill 的检查默认值均为 Hydrogen，显式覆盖与独立配置保留，配置中心字段默认值同步。构建、类型、五个 Skill 格式与版本一致性检查通过；配置与检查定向回归首轮 14/20，使用相同代码和原超时单独复测后补齐全部 6 个失败项，20 个用例均有通过记录。真实付费 Hydrogen 检查、Plugin 重新安装、隐式触发和 macOS 尚未验证；本次及同批 Mac 续验按用户确认跳过 WorkBuddy。

以下为 6.4.1 的功能与验收记录。

6.4.1 将图片、音频、视频及文件理解的内置默认模型改为 `gemini-4-hydrogen`，Understanding Skill 升为 3.2.1。本次明确指定的模型、已有模型顺序配置及已保存任务继续使用原选择；其他 Skill 版本保持。

Windows 构建、类型检查、四类媒体离线计划及默认模型与选型定向回归 18 项通过；五个 Skill 的格式与版本一致性校验通过。已从 AIhub 专用模型清单确认 Hydrogen 声明支持四类媒体输入。真实媒体业务调用和 macOS 尚未验证；用户确认本次及同批 Mac 续验跳过 WorkBuddy。

以下为 6.4.0 的功能与验收记录。

6.4.0 为每项设置提供独立的项目／全局位置、真实生效来源和统一保存；转存前列出会清理的高优先级同名项，内容不同时由用户明确选择。MiniMax 与 ElevenLabs 音色库共享主表草稿，单独保存收藏只提交收藏；目录缓存按账号与查询隔离。配置文件和原业务命令继续沿用，更新不会自动迁移或改写用户配置。

本包内置 Image / Video 3.3.0、Audio 6.3.0、Music 5.2.0、Understanding 3.2.0。Windows 本地开发验证完成：共用 Python 45 项、Node 状态 8 项，Studio UI Python 48 项、typecheck 和完整 Node 203 项通过，并检查桌面／390px 界面及独立复制包。原 npm 测试触及 900 秒总限时，同一完整编译测试集以相同并发、不设总预算运行通过，未修改生产超时。宿主重新安装／发现／触发、macOS、真实线上音色 API／样音、Windows 真实 ACL 及实际 60 分钟到期待验；WorkBuddy 本轮按用户要求跳过。以下历史验收保持原版本和范围。

调用异常时，Agent 会先说明哪一步没有完成、对结果的影响、已知原因和下一步。可以继续查询或恢复的原任务会继续处理；需要你修复账号或选择是否修改要求时，会说明具体操作。提交结果待确认、部分完成和恢复成功分别说明，排障报告按需查看。

## 快速打开配置

在 Codex 发送 `$aihub-image 配置` 或 `$aihub-image 打开设置页面`，可直接取得本 Plugin 统一配置中心的有效链接和实际空闲期限；其余随包 Skill 同样支持。Claude Code 用对应 `/` 入口，WorkBuddy 明确选中该 Skill 后发送相同短语。缺少业务 Key 也能打开，页面保留实际项目、调用方和配置范围；只打开页面不会调用业务接口。

6.3.0 已在 Windows 原生 Codex 0.169.0 默认沙箱通过开发源 5 个 Skill 的实际快捷调用、授权 HTTP 访问和停止检查，保留实际项目、caller 与配置范围。页面复用、失效重启、实例隔离及余期已通过定向脚本；本批未重新安装完整 Plugin 或调用线上业务。WorkBuddy 用户确认本次跳过，macOS 待验。

让 Claude Code、Codex、WorkBuddy 或 Hermes 通过 AIhub 生成图片、视频、语音和音乐，理解图片、音频、视频及支持的文件。结果保存在工作文件夹中，并提供文件链接和实际检查结果。

6.2.0 新增 ElevenLabs 音色设计：先生成并交付全部候选供试听，用户明确选择后再免费创建音色；创建后交付完整结果并提醒自行保存 `voice_id`。Audio Skill 为 6.1.0，其他 Skill 版本和既有模型默认保持。上游目前为 30/30 容量，本轮生产 Create／新音色 TTS 待容量恢复后补测；历史成功逻辑与本轮夹具验证分别记录。详见[音色设计与创建](references/elevenlabs-voice-creation.md)。

6.2.0 Windows typecheck、UI 40/40、五个 Skill 官方格式与工作区检查通过。合并 6.1.2 后整包首轮 188/193，5 项 review CLI 超时；原时限串行复测为 7/8。仅将 Windows review 夹具时限设为 60 秒后，覆盖全部失败项的 review／配置定向复测 11/11；生产请求、轮询及整包时限不变，原失败记录保留。WorkBuddy 本次跳过，macOS 待验。

Codex 0.169.0 默认沙箱已验证完整测试包安装／发现、主动询问创建音色、选择前暂停，以及合成服务的 Design、选择第二候选后 Create 和同任务恢复；浏览器逐项播放全部候选。系统 ffprobe 路径和首次宿主账户私有记录曾遇 EPERM；复核仅向测试子进程 PATH 前置同版本、同 SHA256 的工具副本，并使用沙箱自身任务，未改变沙箱或生产配置。这些离线结果不代表生产创建成功或真实音色质量通过。

6.1.1 修正默认图片理解路由：普通看图、识字和截图分析优先使用当前 Agent 的原生视觉能力；明确指定 AIHub 或确实缺少所需视觉能力时才使用 `aihub-understanding`。选择原生处理时，在任务创建、凭证检查和上传之前结束 AIHub 流程。已有个人默认规则需要明确要求升级，更新 Plugin 不会自动改写；可直接说：“把已有的 AIhub 默认规则升级为图片理解优先使用 Agent 原生能力。”Understanding Skill 为 3.0.5，其他 Skill 版本保持。

6.1.1 已通过 Windows 原生 Codex 0.169.0 的本地候选包安装与发现、普通图片问答，以及自动加载 Understanding 后继续使用原生视觉；两次实际看图均未执行业务 CLI、创建任务或发起 AIHub 理解业务请求。定向回归 10/10，五个 Skill 官方格式与工作区检查通过。显式 AIHub、缺少能力补位和复合任务仅验证离线方案或条件模拟；未重复付费理解。WorkBuddy 本次跳过，macOS 待验。

本版单人语音与旁白默认使用 `eleven-v4-text-to-speech`，有序多音色对话默认使用 `eleven-v4-text-to-dialogue`，转写仍用 `paraformer-v2`。音乐提供“按描述生成歌曲”“按已有歌词演唱”“纯音乐／背景音乐”三个场景，均默认 `suno-v6`。静态文生图使用 GPT Image 2.6，图片编辑使用 2.5；按速度或细节要求选择 Flare／Sunburst。显式型号、个人模型顺序和已保存任务继续优先。

新增 **ElevenLabs 预置音色库**：在完整配置中心筛选、试听、选择与收藏，再选择当前项目或全局，点击“保存并使用”同时保存音色和收藏。选择只作为未指定音色的单人语音默认值；对话仍逐段指定音色。完整包现含五个 Skill；PDF 转换请另选工具。

6.1.2 清理已退役 Setup 的任务转交和续接引用，凭证配置直接使用本 Plugin 自带配置中心。既有业务配置与用户任务数据保留；Windows 私有文件保护减少重复启动开销，保留原权限约束。

本次 Windows 原生 Codex 0.169.0 默认沙箱通过开发源配置页面的 HTTP 预览／保存、原入口无值回读、停止及合成数据清理。最终配置、结果检查、打包和权限定向回归 16/16，重新编译后的权限／锁检查 3/3，五个 Skill 格式检查通过。完整 npm 首轮达到 900 秒运行器时限，剩余和失败用例分批完成；原失败记录保留。本版原生重新安装／发现、浏览器交互、线上鉴权与媒体业务未验证；WorkBuddy 本次跳过，macOS 待验。下述 6.1.1 的安装与图片理解结果仅覆盖其原版本和范围。

以下为历史 6.1.0 的功能与验收记录。

6.1.0 移除 ElevenLabs 音色克隆占位场景、模型配置与页面字段。旧占位配置不再读取，已有文件不会自动删除或改写。音频 Skill 为 6.0.1，其余内置 Skill 版本保持。

6.1.0 Windows 整包回归首轮 188/189；唯一 review 用例因子进程空输出解析失败，原测试串行复测 1/1 通过，首轮失败保留。UI 回归 40/40，五个 Skill 官方格式与工作区检查通过。独立 Codex 0.167.2 默认沙箱验证 Speech／Dialogue 离线选型、克隆拒绝，以及配置中心启动、授权 HTTP、18 个实际字段无克隆配置和停止后端口关闭；首次 uv 访问失败保留，仅在测试子进程使用既有可读工具副本后复测通过。WorkBuddy 按本次决定跳过；ffprobe 的沙箱 EPERM 限制仍在。macOS、重新安装／隐式发现、付费业务及本版新的浏览器操作未验，6.0.0 浏览器结果仅覆盖其原范围。

本版同时适配 Gateway Issue #29 的 ElevenLabs Speech、Dialogue、Music 与 Scribe V2 合同：语音设置使用嵌套对象，Scribe V2 使用 `source_url` 或本地文件；旧字段给出迁移提示，不自动改写或重发。显式 false、0、完整结果及 `task.usage` 原样保留，预扣信息不当作最终账单。详见 [ElevenLabs 使用说明](references/elevenlabs.md)、[音色库](references/elevenlabs-voices.md)和 [Suno 场景](references/suno.md)。

以下为历史 6.0.0 的验收记录。

Gateway v0.9.16 及文档已于 2026-11-13 上线。Windows 整包回归为 188/189，唯一超时用例所在文件串行复测 3/3；UI 回归 40/40，五个 Skill 官方格式与工作区检查通过。Codex 0.167.2 默认沙箱完成九份离线计划、两项预期拒绝及配置中心启动／停止；独立浏览器验证真实目录的筛选、试听、项目／全局保存和手机布局。WorkBuddy 按用户决定本次跳过。沙箱内 ffprobe 的 EPERM 限制仍保留；macOS、重新安装、隐式发现及本批付费生成未验，结果不由服务端上线状态代替。

以下为历史 5.0.0 的功能与验收记录。

5.0.0 新增文字转多音色对话：按指定顺序和已有音色合成一段音频。TTS 内置默认为 `speech-2.8-hd`，ASR 为 `paraformer-v2`；新 Eleven Speech / Dialogue 四模型为可选能力，须待对应 Gateway 合同生产部署后启用。

旧 `eleven-v4`、`eleven-v4-turbo` 及其 custom 变体不再接收新请求，没有别名或 Turbo 回退。请让 Agent 按单段语音／对话用途预览迁移方案；个人模型列表不会被自动改写，历史任务继续原 ID 查询与下载。见 [ElevenLabs 使用说明](references/elevenlabs.md)。

本批 Windows 原生脚本已完成首轮 171/177、覆盖全部失败的串行复测 37/37，以及增强历史恢复后的 7/7；Codex CLI 0.167.2 默认沙箱的开发源显式调用通过九项离线计划／拒绝验证，六个 Skill 的规范校验通过。WorkBuddy 按用户要求跳过；macOS、安装／隐式发现、新合同生产调用与人工听审未验。Codex 沙箱内 doctor 的 ffprobe 启动受 EPERM 限制，未据离线计划宣称媒体探测成功。以下历史结果均保留原版本和范围。

以下为历史 4.0.0 的功能与验收记录。

4.0.0 从 `aihub-audio` 移除声音克隆，音频 Skill 现在提供文本转语音和语音识别／转写。旧 `audio-clone` 请求不再受支持；`voice-clone`、`minimax-voice-clone` 及其带提供方前缀或变体后缀的型号不能通过模型列表、`describe` 或 `generate` 发起克隆。使用旧模型列表的用户应移除这两个克隆型号。已有音色 ID 仍可用于语音合成。

4.0.0 将 TTS 默认设为 `eleven-v4`，异步音乐默认设为 `elevenlabs-music-v2.5`；ASR 继续使用 `paraformer-v2`，Gemini 原生音乐继续使用 `lyria-3-pro-preview`。静态文生图默认 GPT Image 2.6，图片编辑使用 2.5；两者均按速度优先 Flare、细节优先 Sunburst 选择。个人配置及本次明确指定的模型优先，已保存任务沿用原模型。

**ElevenLabs 音乐时长需要迁移。** 歌曲 `duration: 30` 改为 `music_length_ms: 30000`，段落 `duration: 15` 改为 `duration_ms: 15000`，全部为整数毫秒；旧字段明确拒绝，不自动换算。可告诉 Agent：“把这份 ElevenLabs 音乐请求迁移为整数毫秒，只预览计划，暂不提交。”已受理任务继续原 ID 查询与下载。custom-voice 使用已有音色 ID；Scribe V2/V3 可显式用于单 URL 或本地文件转写，保留词、说话人和时间戳字段。详见 [ElevenLabs](references/elevenlabs.md)。

Gateway v0.9.15 的官方／Fal 音频、Scribe 和 GPT Image 2.6 共 13 个生产任务已完成并对账；这属于服务端证据，不代替 Skill 宿主验收。音频已下载解码，人工试听仍待评审。2.6 当前只支持静态文生图，不接受参考图、遮罩、markup、GIF 或 SVG；实际尺寸、质量与格式以结果元数据及文件为准。requested_options_unavailable / unsupported_parameters 保留完整字段列表并停止自动切换，修改要求由用户决定。

本版已通过 Windows 原生 Codex 0.167.2 的开发源显式调用与离线计划，以及受影响回归和六个 Skill 的规范校验。本批按用户决定免测 Claude Code、WorkBuddy；macOS、重新安装与隐式发现待验。验收凭证可见 ElevenLabs 七款及 Paraformer，未返回 GPT Image 2.6；服务端生产证据与账号权限分别记录，实际运行仍须通过当前账号可见性检查。以下历史结果只对应其标明的版本。

遇到模型不可用时，可告诉 Agent：“只检查当前账号是否可见指定型号，保留原要求，不提交生成请求。”目录中有参数说明不代表当前 Key 已获得访问权限。

以下为历史 3.2.0 的功能与验收记录。

3.2.0 将视频唇形同步默认改为 `sync-3`，人像图片加音频数字人默认改为 `fabric-1.0`，图片、音频、视频和文件理解默认改为 `gemini-4-carbon`。本次明确指定的模型、已有模型列表配置及已开始任务继续优先使用原选择。

Fabric 未指定分辨率时使用 720p，也支持 480p；音频最多 30 秒，不接收动作提示词。Sync 3 不接收旧模型的表现力和活跃说话人参数。程序会说明不兼容条件，保留你的素材和要求。

2026-11-12，`gemini-4-carbon` 已通过正式 llm-custom 接口的图片、中文录音、短视频和 PDF 实测，四项均取得最终文本并核对内容。程序仍按当前账号的专用能力清单检查精确型号与输入能力；PDF 的实测结论不扩大到任意文件格式。

本批同时准备了 `eleven-v4`、`eleven-v4-turbo` 和 `elevenlabs-music-v2.5` 的接口适配。API 仍待试听验收及生产正式上线，TTS 默认暂为 `speech-2.8-hd`，异步音乐默认暂为 `lyria-3-pro`。该批旧 TTS 默认待办已由 5.0.0 / Spec #28 撤销；显式模型和个人模型列表继续优先。详情见 [ElevenLabs 使用说明](references/elevenlabs.md)。

Windows 原生 Codex 已完成开发源显式调用的默认模型计划、ElevenLabs 计划/拒绝场景和 Carbon 四类真实输入验收；162 项本地回归通过。Sync 3 / Fabric 只确认账号可见性与本地参数流程，生成效果未复测。按本批决定，Claude Code、WorkBuddy 不做实测；macOS、重新安装和隐式触发待验。

理解结果的内容核对与自动检查状态分开显示：当前音频／视频原素材只有远端 URL 时，检查记录缺少绑定时长，可能保留 `inconclusive`；这不表示理解请求失败，也不能把它写成自动检查通过。可让 Agent 核对实际素材并说明覆盖范围。

以下为历史 3.1.0 的功能与验收记录。

3.1.0 在统一配置中心新增 MiniMax Speech 默认音色及音色库：搜索、筛选、试听预设样音，收藏候选并选择默认值。设置仅在任务没有指定音色时使用，已保存任务继续采用原参数。所有原 `/v1/` API 请求改走 `/e/v1/`；Gemini 原生音乐仍用 `/v1beta/`。

Windows 原生 Codex 0.167.1 已通过开发源显式调用、合成配置保存与回读及浏览器桌面 / 390×844 检查；真实只读音色接口返回 715 项，抽样试听通过。按本次用户要求，Claude Code、WorkBuddy 不做实测；macOS 待验。未重新安装 Plugin、验证隐式触发或执行付费合成。

以下为历史 3.0.1 的功能与验收记录。

3.0.1 修复首次保存被 Git 忽略检查拦住的问题：点击保存后自动准备所需保护，填写后即可保存，无需手动添加规则。配置项标题下新增实际字段名，便于对照文件；密钥值仍脱敏显示。

本版通过 Windows 回归、Codex 0.166.0 默认沙箱的正式配置入口保存与回读，以及两套浏览器页面和 390×844 布局检查。本次 WorkBuddy 按用户要求免验；macOS 待验，未重新安装或调用线上业务。

以下为历史 3.0.0 的功能与验收记录。

3.0.0 新增项目 `.env.local.aihub-studio`、`.env.aihub-studio`，六个 Skill 共用；依次优先于普通 `.env.local`、`.env`。

本版停止读取两种旧 Skill 后缀路径，保留 Skill 子目录及普通 Skill 全局回退。仅在退出位置保存过 Key 时，请按下方配置说明选择受支持位置；程序不会自动迁移。通过 Setup 委托配置时须使用 Setup AIHub 4.2.0 或更新版本，也可直接打开本 Plugin 自带配置页。

本批 Windows Codex 开发源显式加载、真实配置入口和页面 HTTP 闭环已通过，桌面与 390×844 浏览器检查通过；按用户对本批次的明确决定，WorkBuddy 免验；macOS 待验。本版未重新安装或验证原生发现、隐式触发及线上业务。

以下为历史 2.2.0 的功能与验收记录。

2.2.0 接入新版分层配置中心：查看当前生效值及逐项来源，辨认项目覆盖与全局继承，选择具体文件编辑，并在保存或移除覆盖前预览真实结果。一次只保存选中的文件，其他草稿继续保留。

本版已在 Windows 原生通过 Codex CLI 0.166.0 的开发源显式调用、两套随包服务启动、HTTP 配置预览/保存、原加载器回读和停止检查；独立浏览器完成桌面与 390×844 窄屏验证。71 项定向回归通过。按本次用户决定，WorkBuddy 不作为验收要求；macOS 待验。未替换现用 Plugin 安装，未验证原生重新安装、隐式触发、线上鉴权或付费业务。

以下为历史 2.1.1 的功能与验收记录。

2.1.1 修复 Markdown 产物的图片与富文本预览；共享入口缺少解析依赖时，会按锁文件恢复运行环境。

本版在 Windows 通过 Codex 0.166.0 的开发源显式调用、两套服务的启动/资源/下载检查，以及独立浏览器的图片显示与手机视口检查。原业务文档 29 张图片全部显示，真实文件保持不变。按本次用户决定，WorkBuddy 不要求实测；macOS 待验。未复测原生安装发现、隐式触发或线上业务；Codex 子会话自身的浏览器控制受限，独立浏览器结果另行记录。

以下为历史 2.1.0 的功能与验收记录。

Hermes 原生入口注册当前五个 Skill，继续使用共享业务脚本。默认规则与提醒识别当前 Hermes Profile；缺 Key 时打开本 Plugin 自带配置中心。

本版已通过 Windows 原生 Codex、WorkBuddy、Hermes 的入口加载与本机合成配置流程；Hermes 另验证 Profile 隔离及任务身份。未调用付费业务，未验证真实线上鉴权；macOS 本轮待验，Claude Code 保持兼容但未实测。历史结果仅覆盖所列版本。

以下为历史 2.0.0 的功能与验收记录。

2.0.0 自带配置中心与三种产物视图；新任务保存到 `data/aihub-studio/YYYYMMDDHHmmss-任务摘要-run-8hex/`，包含 `task-info.json`、会话/Agent 关联和最终文件。图片与视频显示封面，任务卡采用最多三个不同格式的预览。旧任务不索引或迁移。

2.0.0 Windows 原生已完成本地合成回归、正式页面桌面与手机视口检查，以及 Codex 0.166.0 / WorkBuddy 5.9.3 的原生安装、Skill 发现和代表性运行验收。macOS、真实鉴权与线上业务待验；Claude Code 兼容入口保留，本轮未实测。

以下历史记录只覆盖各自所列版本。

已发布的 **1.5.1**：默认设置采用“设为默认 (推荐)”，选择一次后直接设置并展示实际内容。Windows 默认规则测试 7 项通过；Codex 已在隔离测试文件中完成菜单、写入、恢复及完整内容展示。Claude Code 因额度 403 受阻，WorkBuddy 的输入与发送未能完成；本版原生安装及真实全局加载、macOS 仍待验，本次按用户明确指令发布，以上待验项继续保留。以下历史验收记录仅覆盖各自所列版本。

已发布的 1.5.0 在业务缺少 API Key 时打开 Setup 2.3.0 的本机配置网页，保存并复查后继续原任务；录音分段、全文合并及逐片恢复沿用现有能力。

1.5.0 在 macOS 通过 135 项回归及合成凭证网页保存、原加载器复查。Codex 0.166.0 已通过原生测试 Plugin 安装、业务缺 Key 触发、网页保存与跨轮恢复，默认沙箱保留，启动使用单次命令审批；Claude Code 2.1.317 成功加载完整 Plugin，实际调用被账号额度不足（403）阻断；WorkBuddy 原生窗口因辅助功能权限不可操作，本版会话流程未验证。Windows 原生、真实飞书授权与线上业务仍待验收。

让 Claude Code、Codex、WorkBuddy 或 Hermes 通过 AIhub 帮你生成和编辑图片、制作视频、语音与音乐，理解素材内容。适合已有 AIhub 调用账号、希望直接用对话描述任务的人。结果会保存到你指定的工作文件夹，Agent 会提供文件链接和实际检查结果。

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

目前插件未内置文档转换 Skill；AIhub 平台提供 `doc2x-v3` 模型（**仅支持 PDF 解析与转 Markdown / LaTeX / DOCX，不支持 Word 作为输入**，见 <https://api.aihubmax.com/pricing/doc2x-v3>），Word 转 Markdown 请使用本地工具。普通看图和图片问答优先直接使用当前 Agent 的原生视觉能力。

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

AIhub 通过 CNB 与 GitHub 来源分发。请按当前使用的 Agent 选择对应的安装说明。

### Claude Code：通过原生 Plugin 管理安装

复制下面这段话到 Claude Code：

```text
请在 Claude Code 中安装完整的 AIhub Studio Plugin（aihub-studio@aihub-marketplace）：优先用 https://cnb.cool/zhidateam/tannt/aihub-marketplace.git，CNB 网络故障时改用 https://github.com/cookaihq/aihub-marketplace.git，保持同一 Plugin 和版本。先阅读仓库 README 和 aihub-studio/README.md，使用 Claude Code 的原生 Plugin 与 Marketplace 管理入口添加或复用 aihub-marketplace，再安装 aihub-studio，保留已有设置。分别报告市场添加、Plugin 安装、Skill 发现与调用的结果；如需新会话，请指导我操作。
```

### Codex：通过原生 Plugin 管理安装

复制下面这段话到 Codex：

```text
请在 Codex 中安装完整的 AIhub Studio Plugin（aihub-studio@aihub-marketplace）：优先用 https://cnb.cool/zhidateam/tannt/aihub-marketplace.git，CNB 网络故障时改用 https://github.com/cookaihq/aihub-marketplace.git，保持同一 Plugin 和版本。先阅读仓库 README 和 aihub-studio/README.md，使用 Codex 的原生插件管理入口添加或复用 aihub-marketplace，再安装 aihub-studio，保留已有设置。分别报告市场添加、Plugin 安装、Skill 发现与调用的结果；如需新会话，请指导我操作。
```

### Hermes：通过原生 Plugin 管理安装

> 请在当前 Hermes Profile 安装完整 aihub-studio Plugin。先读仓库及 aihub-studio 的 README，通过 Hermes 原生安装入口使用 https://github.com/cookaihq/aihub-marketplace.git#aihub-studio；网络故障时换为 https://cnb.cool/zhidateam/tannt/aihub-marketplace.git#aihub-studio 的同一版本。保留已有设置和本地修改，启用后核对五个 Skill。显式加载 aihub-studio:aihub-image，运行本机配置检查，分别报告发现、执行与业务请求结果。缺 Key 时使用完整 Setup AIHub 4.1.0 或更新版，不单独复制 Skill 文件。

固定版本时，让 Agent 将已发布的 `aihub-studio/v2.1.0` tag 解析为完整 40 位提交 SHA，再传给安装器的 `--ref`；不能直接传 tag 名。未固定版本的安装可先检查 `hermes plugins check-updates`，你要求更新后由原生 `hermes plugins update aihub-studio` 更新完整包。固定版本不会随普通更新移动；更换版本时确认新提交，再由原生安装器使用同一来源、`--force --ref` 替换。当前 Profile 的安装、显式加载与自然请求选择分别核对；[Profile 与默认规则](references/default-skills.md#hermes-入口与-profile)说明实际目录。业务配置仍使用原有 `.config/aihub-studio/`，不会自动搬入 Profile。

### WorkBuddy：通过原生套件管理安装

复制下面这段话到 WorkBuddy：

```text
请在 WorkBuddy 中安装 AIhub Studio Plugin：优先用 https://cnb.cool/zhidateam/tannt/aihub-marketplace.git，CNB 网络故障时改用 https://github.com/cookaihq/aihub-marketplace.git，保持同一 Plugin 和版本。先阅读 aihub-studio/README.md 和 aihub-studio/references/workbuddy-install.md，使用当前应用的原生套件管理，不另起 CodeBuddy CLI。需要我操作界面时，请在回复中展示随包的添加市场截图，并指明“技能 → 套件 → 市场名称右侧的＋”。安装完整的 aihub-studio@aihub-marketplace，保留已有设置，并确认 Skill 可发现和调用。
```

WorkBuddy 使用 **专家·技能·连接器 → 顶部“技能” → “套件” → 市场名称一行最右侧的圆形“＋”**；点击后才会出现“添加市场”窗口。下图来自 Windows WorkBuddy 5.6.2 的实机截图，macOS 5.6.2 的入口也已核对；图中的“此市场暂无套件”仅记录截图时的本机状态，不代表完整安装或 Skill 调用已验收。具体步骤见 [WorkBuddy 安装说明](references/workbuddy-install.md)。Agent 有界面操作能力时可代为完成，需要你操作时会同时展示截图和步骤。安装过程沿用 WorkBuddy 已有配置，不应为此新建 `.codebuddy`；无需手动执行终端命令。

![WorkBuddy 添加市场入口：顶部技能 → 套件 → 市场名称右侧的圆形＋](references/images/workbuddy-add-marketplace.png)

“套件”在“SkillHub”右侧；添加市场使用市场名称右侧的“＋”。

## 从旧 AIhub Plugin 迁移

1.0.0 将安装对象从 `aihub@plugin-marketplace` 改为 **`aihub-studio@aihub-marketplace`**。新市场与旧市场是两个独立安装来源；只更新旧市场中的 `aihub` 不会换成新名称。先核对并准备下文的新配置，再按上面当前 Agent 对应的安装说明安装 AIhub Studio；随后停用旧 `aihub`，打开新会话，核对实际加载的 Plugin 身份、版本与五个 Skill 的来源，再验证调用。确认新版本可用后才卸载旧对象，不自动删除其配置。保留旧市场中的其他 Plugin；不能在两份同名 Skill 都启用时，把调用成功认定为新版通过。

该次迁移保留六个 `aihub-*` Skill 名、`AIHUB_*` 配置字段与既有任务记录；3.0.0 的配置来源变化见下文。**Plugin 个人全局配置目录由 `~/.config/aihub/` 改为 `~/.config/aihub-studio/`；新版本不自动读取或搬迁旧 Plugin 目录。** 如果密钥只保存在旧目录，需要确认迁移或重新配置后才能使用新版本。当前 Skill 的 `~/.config/aihub-image/.env` 等普通 Skill 文件仍可作为末层来源。

需要迁移旧 Plugin 配置时，可以说：

> 请把旧 AIhub Plugin 的配置迁到 AIhub Studio：先只报告 `~/.config/aihub/` 中实际使用的共享文件、当前 Skill 专用文件和来源，将共享文件与 Skill 子目录映射到 `~/.config/aihub-studio/`；旧根目录的 Skill 后缀文件另行选择受支持的 Skill 子目录目标。核对新位置和环境变量、项目配置是否已有覆盖，列出将新增或替换的文件和字段，隐藏密钥，等我确认后再保存。保留旧文件，不合并不同账号；写完只检查本机配置来源，不提交业务请求。

共享 `.env`、`.env.local` 及 `<skill-name>/.env.local`、`<skill-name>/.env` 可保留相对位置；旧根 `.env.<skill-name>` 须单独确认新的 Skill 子目录目标及覆盖关系，不扫描备份文件，也不把各 Skill 的不同配置任选一份合并到共享文件。Windows 原生与 WSL 仍分别使用各自用户目录，不跨环境复制。安装、配置迁移和真实业务验证分别报告，旧目录在迁移确认前保持原状。

## 完成首次配置（业务配置页 & 独立账户管理页）

AIhub Studio 8.0.0 提供两个运行时隔离的配置页面，共享 `~/.config/aihub-studio/.env`（互不覆盖无关项）：

- **业务创作配置中心（`--page configuration`）**：配置 `AIHUB_API_KEY`、四类模型优先级列表、切换策略与音色库；
- **独立账户管理页面（`--page account`）**：专供 `aihub-setting` 配置最小权限访问令牌 `AIHUB_ACCESS_TOKEN`（PAT）与可选飞书余额提醒 `AIHUB_FEISHU_WEBHOOK_URL`（页面内含最小权限勾选指引与飞书机器人获取指引，并预留后续 API Key 用量扩展位）。

业务缺少 API Key 时，Agent 会打开业务配置中心；需要创建/管理 API Key 或配置飞书余额提醒时，Agent 会打开独立账户管理页面。你也可以直接复制下面任意一句话给 Agent：

> 打开 AIhub Studio 的业务配置页面。我会在网页填写 API Key，保存后请检查本机配置，再继续原任务。

> 用 aihub-setting 打开 AIhub 独立账户管理页面。我会在网页填写最小权限访问令牌（PAT）和飞书余额提醒 Webhook，保存后请检查本机配置。

> 如果页面点击保存失败，请帮我用记事本打开目标配置文件，或直接告诉我精确的文件路径和填写格式。

两页均内置 **保存失败三级兜底**：若网页保存受沙箱、权限或连接阻断，页面失败状态栏会立即提供 **L1「复制配置行」** 与 **L2「用记事本打开配置文件」** 按钮，同时展示 **L3 完整绝对路径与填写样例**；你在记事本粘贴保存后回到对话发送「已手动保存配置，请检查」，Agent 即用原加载器回读验证。详细流程见 [配置与双页面说明](references/credential-setup.md) 与 [账户与 API Key 手册](references/account-and-keys.md)。

页面先展示当前生效配置及逐项来源。展开项目／全局与文件只查看，不改变输入或草稿位置；普通修改沿用各项原位置。点击“使用已有内容”或“保存并使用”才明确切换，预览需要清理的高层同项，其他设置保留。不同内容必须明确选择，再次编辑会使旧决定失效。Key 标题旁有 [AIhub 控制台](https://api.aihubmax.com/console) 获取链接，也可联系团队负责人分配。模型顺序和提醒偏好可在同页调整，服务地址无需展示或填写。

首次新增默认个人全局 `~/.config/aihub-studio/.env`；新增项目密钥默认使用 `.env.local.aihub-studio`，也可明确选择普通 `.env.local`，已有密钥可修复原文件。底栏保存各项实际修改和明确切换；单项保存保留其他草稿，删除仅在按钮旁确认后处理指定文件中的该项。保存结果未知时先回读核对。页面不自动保存草稿，完整 Key 不进入聊天或进度记录；到期仍保留输入供复制。保存校验本机配置，不验证在线鉴权；主动打开音色库时会读取缓存或用音频配置获取线上目录。保存后回到原对话发送“配置已保存，请继续。”，Agent 重新检查原任务及授权后续接。

### 选择默认音色

> 请打开完整 AIhub Studio 配置中心，我想为 MiniMax Speech 选择默认音色。让我搜索和试听预设音色、收藏候选，再保存选中的默认音色。

音色库可以按名称、ID、语种和描述搜索，并按语种、性别、风格筛选。点击播放只试听已有样音；点击星标暂存收藏，顶部出现“保存收藏”后可单独保存。“使用此音色”回填原编辑面板，仍需明确保存才成为默认值。关闭弹窗保留收藏草稿。自定义音色也可手填 ID。

默认值仅用于 Speech 2.8 HD / Turbo 未指定音色的新任务；本次明确指定的音色优先，已开始任务不受后来修改影响。收藏是个人候选列表，不会自动轮换或改变默认值。详细配置与来源见[MiniMax Speech 默认音色](references/model-selection.md#minimax-speech-默认音色)。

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
| 模型访问被拒绝，或列表能看到但调用失败 | 请先核对本次生效的 AIhub API Key 来源，用同一把 Key 核对模型清单、实际模型和本次具体接口错误，不显示 Key。清单可见、缺项或通用 403 不能单独证明模型授权；接口无法确认时，告诉我在 AIhub 控制台如何检查这把 Key 的模型使用权限。保留已有结果，按原流程恢复。 |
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
