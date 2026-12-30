## 8.1.6 — 2026-12-30

- **控制台同格式 API Key 脱敏展示（`maskApiKey`）**：`src/config.ts` 新增专用 `maskApiKey()` 对齐 AIhub 控制台脱敏格式（`sk-` 前缀下按主体长度 `<=4` 全 `*`、`<=8` `2+****+2`、`>8` `4+**********+4`，例如 `sk-dhjE**********k8Dy`，非 `sk-` 回退 `maskSecret()`）；`AIHUB_API_KEY` 配置检查与 `aihub-setting` 的 `masked_key` 统一切换至 `maskApiKey()`，PAT 等非 `sk-` 密钥保持 `head4****tail4` 原行为。
- **上游 API Key 分组错误精准识别与四要素提示**：新增纯确定性分组错误分类器与提示构造器（`src/keyGroupError.ts`，零额外网络请求），精准识别三类上游分组错误（HTTP `404` `model_not_found` 分组未配置模型、HTTP `403` 分组无权访问/已弃用、HTTP `503` `auto groups is not enabled`），不误伤普通 404 或通用 403/额度/内容审核错误；`src/apiClient.ts`、`src/userFeedback.ts`、`src/diagnostics.ts`、`src/cli.ts`（顶层 `failure`、内层 `result.failure` 与分片上传 `upload_rejected` 内层 `failure` 统一输出结构化 `key_group_issue`）、`src/models.ts`、`src/runs.ts`、`src/workflow.ts`、`src/audioRun.ts` 完整透出原因、当前生效 Key 位置与控制台同格式脱敏 Key、前往 `https://api.aihubmax.com/keys` 或使用 `aihub-setting` `key-update` 修改步骤，以及 `auto` + 完整「全局 Auto」（`group="auto"`、`auto_groups=[]`、`cross_group_retry=true`）指引；`diagnostics.ts` `PUBLIC_CODES` 新增 `model_not_found` 且 `issue-draft.md` 严格不写入本机路径 `key_source` 或 `masked_key` 指纹。
- **`aihub-setting` 与 ElevenLabs 音色库同步**：`settingCommands.ts` 为 `group="auto"` 且自定义非空 `auto_groups` 的 Key 增加温和 404 排查诊断；`scripts/voice-library.mjs` 复用分组分类器向配置中心音色库返回清晰脱敏中文指引（严禁透传完整明文 Key 或上游原始响应体），同步微调 `voice-library.js` 空态副标题并经 `sync_ui.py` 更新 `aihub-studio/ui/`；同步更新全套 `references/`、5 个 `SKILL.md` 与 `README.md`。
- **内置 Skill 版本**：Image `5.1.6`、Video `5.1.6`、Audio `8.0.7`、Music `7.1.6`、Setting `1.0.6`。
- **验收状态**：Windows 原生全量单测、UI 同步测试、`skill-schema`（`standard` + `workspace`）5 Skill 校验及隔离 `CODEX_HOME` 下 Windows 原生 Codex 实测通过（本地 mock 复现 `elevenlabs/public-voices` 404，零真实付费调用）；按 2026-12-02 规则不使用 WorkBuddy 测试；**macOS 实机验收待接续**。

## 8.1.5 — 2026-12-08

- **配置中心与账户页共用 UI 升级至 `skill_ui` `3.0.2`（修复空字段范围切换阻断与误弹兜底框）**：修复在 `--page configuration` 与 `--page account` 中未填写 `AIHUB_API_KEY` / `AIHUB_ACCESS_TOKEN` 时点击左侧“项目”卡片或可写文件因发起空 `switches` 而报错阻断并连带误触发 L1/L2/L3 保存失败兜底框的问题；无生效来源空字段改为本地直接改选保存位置并展开文件详情（标记“已选保存位置”），点击不可写文件仍只查看详情；补充清空输入时清理残留空 `switchIntents`、增量重载保留目标及后端 `ScopePlanner` 三类 `blocked` 精确归因。
- **内置 Skill 版本**：Image `5.1.5`、Video `5.1.5`、Audio `8.0.6`、Music `7.1.5`、Setting `1.0.5`。
- **验收状态**：Windows 原生全量 Node/Python/UI 同步测试、`skill-schema`（`standard` + `workspace`）5 Skill 校验、真机浏览器（`--page configuration` 与 `--page account` 空字段切换无误弹兜底框及项目保存闭环）与隔离 `CODEX_HOME` 下 Windows 原生 Codex 实测通过（0 次付费生成调用）；按 2026-12-02 规则不使用 WorkBuddy 测试；**macOS 实机验收待接续**。

## 8.1.4 — 2026-12-07

- **模型目录域名收敛（零 301 重定向）**：`src/config.ts` 保留业务 API 网关 `AIHUB_SERVICE_URL = 'https://api.aihubmax.com'`，新增公开模型目录基地址 `AIHUB_CATALOG_BASE_URL = 'https://aihubmax.com/models'`；`src/catalog.ts` 的 `loadPricingIndex` / `loadModelApiSpec` / `loadModelDetailDoc` 统一直连 `https://aihubmax.com/models/data/*` 并兼容双语可选字段，`src/models.ts` 的 `detail_doc_url` 改为斜杠路径 `https://aihubmax.com/models/<model>`（如 `https://aihubmax.com/models/suno/music`），`src/diagnostics.ts` 同步更新目录路径阶段判定。
- **死链与旧域名清理**：将 `ui-common/plugins/aihub-studio/form.js`（同步至 `aihub-studio/ui/`）与 `README.md` 的 `/console` 替换为有效控制台路径 `https://api.aihubmax.com/keys`；将 `catalog/fallback-index.json` 中 3 处 `docs.aihubmax.com` 替换为 `https://aihubmax.com/docs/api/gemini-native#nano-banana`；将 `src/audioMedia.ts`、`src/catalog.ts`、`src/state.ts`、`README.md`、`skills/aihub-image/SKILL.md`、`skills/aihub-setting/SKILL.md` 及 `references/` 中残留的 `api.aihubmax.com/pricing/*` 与 `docs.aihubmax.com/*` 统一收敛至 `https://aihubmax.com/models/*`。
- **内置 Skill 版本**：Image `5.1.4`、Video `5.1.4`、Audio `8.0.5`、Music `7.1.4`、Setting `1.0.4`。
- **验收状态**：Windows 原生全量 Node/Python/UI 同步测试、`skill-schema`（`standard` + `workspace`）5 Skill 校验及隔离 `CODEX_HOME` 下 Windows 原生 Codex 实测通过（0 次付费生成调用）；按 2026-12-02 规则不使用 WorkBuddy 测试；**macOS 实机验收待接续**。

## 8.1.3 — 2026-12-07

- V3 提交保存服务端已返回的任务 ID 和本次请求的模型。旧节点的初始、暂未知状态可继续轮询。
- 批查核对每个请求 ID。异常响应留下协议诊断，分片恢复可沿原任务 ID 单查。
- Windows 原生完整测试通过 246 项。Codex 从候选市场安装后发现五个随包 Skill，并按原任务 ID 取得生产转写结果。macOS 实机验收待接续。

## 8.1.2 — 2026-12-05

- **安全与边界加固**：收紧产物目录边界（拒绝空/相对 `project_root`、`../` 及符号链接逃逸、非任务内未校验 SHA-256 的外部登记与 `.env`/辅助文件）、规范任务与配置文件路径大小写/符号链接归一化（`pathIdentity.ts`），修复下载、文件上传与流式传输中的边界校验问题。
- **配置中心与共用 UI 升级至 `skill_ui` `3.0.1`**：修复非安全 HTTP 来源缺失 `crypto.randomUUID` 时触发保存锁死的问题（`newRequestId` 回退）；通过显式 `allow_empty` 白名单区分 `.env` 键与非空开关字段；强化 `public_origin` 端口与用户信息校验、POST 路由体排空与锁作用域写入，并修复 ElevenLabs 音色弹窗取消时的状态回滚。
- **运行时、诊断与交付校验改进**：`_runtime_bootstrap.py` 支持在 `uv` 不可用时安全复用已就绪且满足约束的 `.venv`；`plan`/未提交路径不再产生多余的 `data/aihub-studio/diagnostic-*` 目录；完善视频自适应时长（`duration=-1`）与边车文件在 `delivery_check` 中的判定；清理废弃的 `modelId` 文件与构建产物。
- **文档与 Windows 回归补齐**：精简 `README.md` 冗余历史发布墙、统一 GitHub/CNB 安装指引并修正 Hermes 提示与链接锚点；配合外层 `build_distribution.py` 两层目录修复，完成 `8.1.1` 与 `8.1.2` 在 Windows 原生下的全量 Node/Python/UI 同步及隔离 Codex 与独立浏览器验收（macOS 待验）。
- **内置 Skill 版本**：Image `5.1.2`、Video `5.1.2`、Audio `8.0.3`、Music `7.1.2`、Setting `1.0.3`。

## 8.1.1 — 2026-12-05

- 修复 macOS 本地工具取消时的退出竞态，保留取消错误和已捕获的输出。
- 修复配置中心不同项目同时首次保存全局配置时创建事务目录的竞态。遇到其他页面先创建的普通目录可继续获取事务锁。
- macOS 26.3 原生 Codex 0.173.0 隔离安装、五个 Skill 发现、离线 CLI 及独立配置和账户页 HTTP 检查通过。内置 Skill 更新至 Image 5.1.1、Video 5.1.1、Audio 8.0.2、Music 7.1.1、Setting 1.0.2。
- macOS 线上目录 `2026-12-05.1` 的模型发现、Seedream 5.5 说明与规划查询通过。音色查询返回 HTTP 404。编辑器白名单和 CSRF 校验通过，`open -t` 参数由测试替身记录。锁屏期间未实测默认编辑器窗口。市场的 UI 同步回归受 Tikin 分发检查引用的旧目录文件阻塞，8.1.1 的 Windows 回归待复验。

## 8.1.0 — 2026-12-05

- **对齐 `v2026-12-04.7` 线上目录与 24 个新模型**：
  - 随包 `catalog/fallback-index.json` 升级至 `v2026-12-04.7`（共 `132` 条：覆盖 `v2026-12-04.7` 全部 `131` 个非对话模型并保留 `lyria-3-pro-preview`）；排除 WebSocket 实时对话模型 `gpt-realtime-2.1` / `gpt-realtime-2.1-mini`。
  - `selection.ts`：新增 `image-utility` 操作适配 `seedream-5.5/layerize`（透传 `input.image_url`，`workflow.ts` 兼容提取 `data.layers[]`）与 `midjourney/describe`（映射 `input.image`）；开放数字人 `omnihuman-2.0`（支持可选 `prompt`，不注入 `resolution`）、音乐 V3 `lyria-3.5`（支持 `image_url`，不支持原文歌词直谱/强制纯音乐开关）、`kling-4.0/*video*` / `kling-4.0-flash/*video*`（自动嵌套 `settings.*` 与组装 `contents[]`）、`wan3.0-video*`；`entities.ts` 补充持久化 `draft_cache` 与 `interaction_id`。
  - `pricing.ts`：升级 `parseUsageRate` 解析 `seedream-5.5` / `grok-imagine-image-2.0` / `seedream-5.5/layerize` 复合计费表达式；升级 `resolveTierOverrideKey` 兼容 `draft` / `extend_<res>` / `<res>_medium`；支持 `per_credit` 视频按秒计费、括号条件附加费（如 `hdr (1080p)`）与 `per_call` 多张/输入图叠加；支持多插件变体（`seedream-5.5` 在 `seedream-cheap` 按 `$0.028/次`，`1k`/`jpeg`/`transparent`/多图回退 `bytedance`）。
  - `models.ts` / `runs.ts` / `workflow.ts`：适配 New API `GET /v1/models` 因 `HasModelBillingConfig` 省略仅声明 `billing_plugin_variants` 的 85 个 V3 模型（含 `seedream-5.5`、`grok-imagine-image-2.0`、`flux-3.1`、`mai-image-2.7`、`flux-3-video`、`omnihuman-2.0` 等 12 个纯插件计费分组），通过单分组哨兵模型推断当前 Key 分组可见性并放行 `Auto` / 对应厂商分组执行校验（`isOmittedFromV1ModelsByPluginBilling` / `inferKeyGroupVisibility` / `canAttemptModelExecution`）。
  - `models.ts` / `settingCommands.ts`：同时识别即将退役分组（`default`/`Official`/`Enterprise`）与已下线旧分组（`image`/`seedance`/`seedance-cheap`/`seedance-face`）并提示迁移至 `Auto`。
- **内置 Skill 版本**：Image `5.1.0`、Video `5.1.0`、Audio `8.0.1`、Music `7.1.0`、Setting `1.0.1`。
- **验收状态**：Windows 11 x64 原生离线与线上验收均已通过——`npm run build` / `npm run typecheck`、首轮全部 36 个 Node 测试文件（237/237 通过）及修复 `/v1/models` 插件计费省略后复跑的 `models`、`v3-route-c-pricing-workflow`、`v810-models-and-pricing`、`error-report`、`runs`（9/9）、`packaging`（2/2）全部通过（两批结果分开记录），61/61 项 Python UI 测试及 `test_sync_ui.py`、`skill-schema`（`standard` + `workspace`）5 Skill 零失败；隔离 `CODEX_HOME` 下 Windows 原生 Codex `0.172.0` 通过 `aihub-studio@aihub-marketplace 8.1.0` 安装、5 Skill 发现及 CLI 校验；线上 `https://api.aihubmax.com`（`v2026-12-04.7`）零费用只读校验及经独立账户页（`--page account`）保存 `AIHUB_ACCESS_TOKEN` 后的 PAT 闭环实测通过（`balance-check`、`key-list`、临时 `Auto` 子 Key 创建 → `Auto` 下 `21` 图像 / `42` 视频 / `18` 音频模型发现与 `seedream-5.5` `$0.028`/`$0.03`、`flux-3-video` draft `$0.21`、`kling-4.0/text-to-video` HDR `$1.413` 实时计价、`voices` `15,450` 音色、`aihub-file-upload`、`kling-4.0/preset-elements` 免费交付 → `key-reveal` → `key-delete` 清理完毕，零付费生成调用）；按 2026-12-02 规则不使用 WorkBuddy 测试；**macOS 待验**（待 `8.1.0` 发布后在配对 Mac 实机验收并发布 `8.1.1`）。

## 8.0.0 — 2026-12-04

- **破坏性变更（彻底移除 `/e/v1` 与 `aihub-understanding`）**：
  - 删除 `skills/aihub-understanding/`、`understand` 命令、`--media understanding` 及 `AIHUB_UNDERSTANDING_MODELS` 配置项（用户旧 `.env` 中残留的 `AIHUB_UNDERSTANDING_MODELS` 与 `AIHUB_RESULT_CHECK_*` 静默忽略，不报错也不修改原文件）；普通看图与图片问答继续优先使用当前宿主原生视觉能力。
  - 彻底移除所有 `/e/v1` 路径、旧三分离视频 ID（`seedance-2.5-text-to-video` 等）、旧 ElevenLabs/Suno `/e/v1` ID 与历史 `/e/v1` 任务兼容分支；对旧版 `/e/v1` 或 `understanding` 记录执行 `continue`/`resume`/`task` 时给出明确的退役提示，绝不静默重发付费请求。
- **V3 统一协议与四类标准协议底座**：
  - 驱动 `v3-async-task`（`POST /v3/task/submit`、`GET /v3/task/{id}`、`POST /v3/task/fetch` 1–50 条批量刷新、submit 同步 `SUCCESS` 立即落盘、`error.hint` 结构化参数降级建议、有状态实体 ID `ep_`/`ol_` 前缀无损透传）、`v3-sync-multipart`（`aihub-file-upload`）、`gemini-native`（严格过滤 `part.thought === true` 思考文本与思考图）与 `openai-image`。
  - ElevenLabs 预置音色库切换至 V3 免费同步分页模型 `elevenlabs/public-voices`（`limit=500`）并保留原子缓存替换；Paraformer 大录音转写改用 V3 批量 `fetch` 并延续 6.5/6.6 FLAC 分片与 `upload-recover` 回执恢复。
- **路线 C 动态元数据、同口径估价与多步动作链**：
  - 运行时融合 `GET /pricing/data/index.json`（15 分钟 ETag 本地磁盘缓存 + 按需懒加载 `data/models/*.json` & `data/docs/*.md` + 随包精简兜底 `catalog/fallback-index.json`，取代 622 KB 静态 `catalog.zh.json`）、`GET /api/pricing` 与 `GET /v1/models` 三源交集过滤与缺失分组诊断。
  - 新增全 7 种 `pricingRules` 同口径估价（含 Seedance `_ref_video` 切档 vs MiniMax H3 `output_plus_reference_video` 累加参考视频秒数、按秒 vs `-c` 按次拐点比较、`max_mode` 2 倍倍率、`Auto` 最低优惠组/标准组区间）与 5 大模型族 `workflow` 多步动作链衔接（`from_record`、`entity_index`、多实体消歧）。
  - 全面开放 GPT Image 2.6 多图/遮罩编辑与 SVG/GIF 输出及本地安全 SVG 校验；覆盖 Seedance 2.5/2.0、MiniMax H3 全 7 型号、MAGI-2、Midjourney 15 动作、Kling 4.0 4 型号、ElevenLabs 11 个 V3 模型（含 `voice-design` → `voice-create`、音效、人声分离、变声、配音、Scribe V3）与 Suno 全套 34 个 V3 动作链。
- **新增内置 Skill `aihub-setting`（`1.0.0`）与独立账户管理 UI（`--page account`）**：
  - 新增 `AIHUB_ACCESS_TOKEN` 与 `AIHUB_FEISHU_WEBHOOK_URL`（共享 `~/.config/aihub-studio/.env` 且按端点与 `AIHUB_API_KEY` 严格隔离）；支持 `key-list` / `key-inspect`（高亮即将退役分组 `default`/`Official`/`Enterprise` 迁移建议）、`key-create`（个人/团队 AIhub/团队 Agent/自定义/批量 + 原样保留用户指定名称 + 双额度说明 + 受限权限本地交付文件）、`key-reveal`（下载目录路径确认门后私有写盘）、`key-update` / `key-status` / `key-delete`（全写操作 SHA-256 两段确认门）、`balance-check`（主账号余额检查与飞书 Webhook 接入及定时提醒引导）及 `doc2x-v3` 仅支持 PDF 的准确解答。
  - 新增与业务配置页（`--page configuration`）运行时隔离的独立账户管理页（`--page account`），预留后续 API Key 用量扩展容器位；两页与 CLI `config-open-editor` 统一配备「L1 页内复制配置行 → L2 系统记事本打开（`POST /api/open-editor` 白名单校验）→ L3 精确路径与模板」三级保存兜底。
- **内置 Skill 版本**：Image `5.0.0`、Video `5.0.0`、Audio `8.0.0`、Music `7.0.0`、Setting `1.0.0`（新增）；Understanding 移除。
- **验收状态**：Windows 本地离线全量验证已通过：`npm run build` / `npm run typecheck`、全部 35 个 Node 测试文件（232/232 项分组复跑 100% 通过）、61/61 项 Python UI 测试及 `test_sync_ui.py`、五 Skill `skill-schema`（`standard` + `workspace`）零错误；隔离 `CODEX_HOME` 下 Windows 原生 Codex 0.172.0 已通过 `aihub-studio@aihub-marketplace 8.0.0` 安装、五 Skill 发现（确认无 `aihub-understanding`）与离线 `config-check` / `describe` / `plan` / `default-skills` 实测；独立浏览器（`ego-browser`）已验证 `--page configuration` 与 `--page account` 桌面端及 `390×844` 移动端（0 横向溢出）、PAT/飞书折叠指引、`#account-panel-slot` 及 L1/L2/L3 兜底区。按 2026-12-02 规则不使用 WorkBuddy 测试；**线上联调（待 `new-api-plugin` 与 `projects_ops` 合并部署后补测）与 macOS 待验**，未调用真实付费服务。

## 7.0.0 — 2026-12-03

- **破坏性变更**：移除外部 AI 结果内容检查模块（不再自动或默认调用 `gemini-4-hydrogen` 等外部模型复核产物），删除 `review`、`review-submit`、`review-recover` 命令及 `src/review.ts`、`src/reviewRecovery.ts`、`src/documentText.ts`、`references/result-checks.md`。
- 保留并独立纯本地确定性交付校验（`src/deliveryCheck.ts`，输出 `delivery_check`）：交付时自动校验文件可读性、SHA-256、输出数量、像素尺寸/短边分辨率、宽高比、图片格式、时长和音轨，不发起网络请求、不额外消耗额度、不自动重生成。
- 移除 `AIHUB_RESULT_CHECK_ENABLED`、`AIHUB_RESULT_CHECK_PROVIDER`、`AIHUB_RESULT_CHECK_MODELS` 配置项及配置中心对应分组/聚焦字段；移除任务请求 JSON 中的 `review_requirements`、`requirement_revisions` 字段。旧 `.env` 中残留的 `AIHUB_RESULT_CHECK_*` 行会被自动忽略。
- 五个内置 Skill 同步升 MAJOR：Image 4.0.0、Video 4.0.0、Audio 7.0.0、Music 6.0.0、Understanding 4.0.0。
- Windows 原生 Codex 0.172.0 工作区沙箱已通过五个 Skill 发现、离线 `doctor`（旧 `.env` 残留 `AIHUB_RESULT_CHECK_*` 忽略）、退役命令与 `review_requirements` 拒绝、离线生成闭环（`delivery_check: matched`、0 次 `/llm/` 调用、0 个 `review.json`）及与 `video-to-markdown 4.9.0` 跨仓离线联调；按 2026-12-02 规则不使用 WorkBuddy 测试，**macOS 待验**，未调用真实付费服务。

## 6.6.6 — 2026-12-02

- 全插件本地文件上传（CLI `upload --path`、Paraformer 音频分片及 AIhub 外部结果检查）切换为 `aihub-file-upload`（`POST /v3/task/submit`，`multipart/form-data`，`model=aihub-file-upload`），单文件客户端上限提升至 50 MiB（52,428,800 字节），移除 `auto_cleanup`，校验 `file_name`，保留回执 `expires_at` 并将上传错误继续归类为 `stage: 'upload'`。`upload --url` 与 `upload --base64` 保持原接口。
- 兼容既有 6.5/6.6 转写 run 契约（`stream`/`base64` 20 MiB），历史 `upload_rejected` / 中断任务可通过 `upload-recover` + `continue` 保留已完成片段并用新接口续传剩余分片。
- 五个内置 Skill 同步升 PATCH：Audio 6.5.5、Image / Video 3.4.7、Music 5.3.7、Understanding 3.3.7。
- Windows 原生 Codex 0.172.0 工作区沙箱通过整包安装、五个 Skill 发现与 `doctor`、本地上传、旧 6.6.5 拒绝分片续传与新 FLAC 分片合成验收。按 2026-12-02 规则不使用 WorkBuddy 测试，macOS 待验。

## 6.6.5 — 2026-12-02

- `upload-recover` 支持为旧 `failed` run 中明确被拒的 Paraformer 分片登记回执，核验原凭证、分片字节和 SHA-256 后接续同一 run。复用已交付片段及原分片计划。
- 新 `upload_rejected` 状态保留当前尝试。拒绝原因解决后，可显式指定同一片重传。结果不明的上传和转写继续先对账。
- 新任务需转换或分段时优先以 FLAC 无损编码原流程的 16 位 PCM，保留实测容量、声道、时长和采样率校验。FLAC 无法覆盖时继续用 WAV。
- `aihub-audio` 升为 6.5.4。
- Windows 原生 Codex 工作区沙箱通过整包安装和合成转写验收。WorkBuddy 本批按用户选择跳过，macOS 待验。

## 6.6.4 — 2026-12-01

- Windows 子进程捕获优先使用已有的实际 `.tmp/` 目录。没有可用的实际 `.tmp/` 时，在工作目录创建每次调用独有的临时目录，关闭句柄后清理。
- 回归覆盖并发捕获、已有 `.tmp/` 内容保留、junction、准备失败清理和 Windows 长路径。
- Windows 原生 Codex 0.172.0 工作区沙箱下，五个 Skill 的离线 `doctor`、合成音频处理和 11 项捕获回归通过。WorkBuddy 按用户确认本次跳过，macOS 待验。

## 6.6.3 — 2026-11-28

- 通用本地上传、Paraformer 音频分片及 AIhub 结果检查使用 `/e/v1/files/upload/stream`。单文件客户端上限为 20 MiB，上传最长等待 120 秒。
- Paraformer 可用已核验回执恢复旧 run 的不确定上传。恢复命令绑定原凭证和分片，回读比对字节数与 SHA-256，成功后可单独接续转写。
- Audio 6.5.3、Image / Video 3.4.6、Music 5.3.6、Understanding 3.3.6 同步交付共用上传修复。
- 本批通过 Windows 原生 Codex 0.172.0 整包安装、五个 Skill 发现与 `doctor`、离线流式上传和旧转写回执恢复。WorkBuddy 实测按用户决定跳过，macOS 待验。

## 6.6.2 — 2026-11-19

- 配置和音色选择器统一保留草稿。独立有效项可部分成功；无关模型或偏好错误不阻塞保存。全局保存使用用户本地协调目录，不依赖项目可写。
- 统一底部保存，保留失败草稿并核对不确定结果；保存保留无关字段和并发修改。
- Windows 配置保存回归；macOS 待验，本批 WorkBuddy 免实测。

## 6.6.1 — 2026-11-19

- 统一五个 Skill 的结果提示：明确 AIhub Studio 功能归属、检查用途、本次方式和覆盖；说明仅本次／明确长期范围的关闭方式、保留文件检查及外部检查额度。
- 结果检查保存模型清单候选与能力筛选依据、失败步骤和具体错误；反馈区分计划模型、已受理模型、未选出和提交未知，优先展示服务实际返回的型号，保留已有成品和原任务。
- 模型访问问题先核对本次生效 API Key 来源及同 Key 证据，无法确认时指导在 AIhub 控制台检查该 Key 的模型权限。通用 403、清单可见或缺项均不作为授权结论；明确额度、能力、内容或网络错误优先于通用 HTTP 解释。
- Image / Video 3.4.4、Audio 6.5.1、Music 5.3.4、Understanding 3.3.4；不修改模型默认值或增加逐次付费确认。
- Windows 原生 Codex 0.170.0 默认沙箱的开发源 14 个离线场景、最终分类／传输／公开恢复 42 项、关键检查复测五项与五 Skill 官方规范检查通过。未重新安装 Plugin 或调用真实付费业务；macOS 待验，WorkBuddy 本次跳过，Claude Code／Hermes 未实测。

## 6.6.0 — 2026-11-17

- 新增公开 `review-recover`：离线核验已交付本地 ASR 的 run/plan、原身份、转写准备绑定与源/产物哈希，追加成功或受阻审计；保留原 ASR 凭证和全部文件，原 Key 不可得也可显式授权当前凭证检查。
- 新凭证的 `continue` 仅核验读取原本地 ASR；`resume/task` 和 ASR 确认不开放旧远端任务。明确 `review --recheck` 归档已结束检查，新检查单独绑定当前凭证；pending/checking、上传中、待提交或提交不明不能换绑或重发。
- 修复 `llm-custom` 的系统指令映射：使用 `messages` 中的 system 消息，移除 Gateway 不读取的顶层 `system_prompt`；检查提示要求核对已有输出、不重新转写，传入已测媒体时长。保留严格 JSON、逐项证据和完整覆盖验证。
- Image / Video 3.4.3、Audio 6.5.0、Music 5.3.3、Understanding 3.3.3。Windows 原生 Codex 的独立 20 秒真实重检返回有效 JSON 与 mismatched；原 ASR 提交次数、run、源和输出哈希不变，旧 inconclusive 检查归档。原完整业务任务未执行。
- Windows 原生 Codex 0.169.0 workspaceWrite／unelevated 下两项公开恢复场景通过，含旧 6.5.3 记录兼容；受影响 9 文件 68/68、最终相关回归 14/14、构建、类型与五 Skill 规范检查通过。测试夹具沿用既有文件句柄捕获以适配原生限制，未放宽权限或超时。
- 本批只运行 Windows/Codex；WorkBuddy、Claude Code、Hermes 未实测，macOS 待验。发布后的正式安装和发现另行核验，不将历史测试记为本版通过。

## 6.5.3 — 2026-11-17

- Windows 私有文件 helper 保留宿主 TEMP／TMP，修复深目标父目录被强制用作临时目录时 PowerShell 5.1 在进入脚本前超时；原 10 秒保护预算不变，不改业务路径、ACL 白名单或沙箱。
- Windows 捕获目录创建和显式子进程 cwd 使用扩展长度路径，覆盖超过 260 字符的中文／空格目录；捕获仍位于原项目目录并在结束后清理，保留输出、退出码和停止契约。
- 新增真实长路径回归，覆盖私有文件、重复原子记录替换与受保护子进程捕获；Image / Video 3.4.2、Audio 6.4.3、Music 5.3.2、Understanding 3.3.2。
- Windows 原生 Codex 受限身份九项捕获、五个公开 doctor、390–399 字符中文／空格私有路径、独立 ACL／目录继承及跨进程原子恢复通过；Video 原离线合成 run 经公开 resume 恢复 delivered，上传／生成仍为 1/1，审阅门保留。34 个 Node 测试文件分组覆盖，原总预算停止后补齐组 129/129 通过；构建、类型和五 Skill 规范检查通过。
- 本批 Windows WorkBuddy 按用户确认跳过，macOS 待接续；不提交真实 ASR 或付费业务。

## 6.5.2 — 2026-11-17

- Windows 本地媒体工具改用独立的文件句柄捕获 stdout／stderr，修复原生 Codex workspaceWrite／unelevated 身份下的管道 EPERM；覆盖 doctor、音频 probe／快照／转码／分段、媒体测量与下载结果校验。
- 保留 argv 边界、UTF-8／二进制、原始启动错误、非零退出、包含私有捕获准备阶段的超时与取消、每流输出上限和并发隔离；结束后清理捕获。文件大小按间隔检查，磁盘写入可短暂超出预算，交付输出始终受限。
- Windows 私有文件以 CreateNew 和创建时 DACL 保护，允许执行账号、SYSTEM、项目所有者及当前受限令牌中已获项目 Modify 权限的能力 SID；写入前独立校验，不复制广泛继承授权。原子状态替换和已有私有快照替换保持可读写；相关目录沿用 OS／父目录默认权限。
- Image / Video 3.4.1、Audio 6.4.2、Music 5.3.1、Understanding 3.3.1，包含五个 Skill 共用的本地私有状态及媒体结果校验修复。
- Windows 原生 Codex 0.169.0 受限身份八项捕获契约通过；本批 WorkBuddy 按用户确认跳过，Claude Code 与 macOS 待验。未调用付费服务或提交真实 ASR。
- 完整候选 Plugin 原生隔离安装、五个公开 doctor、合成音频准备／媒体校验及独立 OS ACL 回读通过；跨新受限进程读取并原子更新旧私有状态，保持原任务 ID。34 个 Node 测试文件分组覆盖，原 npm 900 秒总预算超时保留，后续文件和最终受影响项补齐组 140/140；生产与单用例超时未放宽。

## 6.5.1 — 2026-11-17

- ElevenLabs 首次下载、主动重新下载和 `voices` 命令共用显式 `limit=100`、`offset=0` 起始的顺序分页；核验全部分页响应头、连续偏移、页长与稳定总数，保留原顺序、重复 ID 和完整字段。
- 全部页成功后原子替换账号隔离的本机目录；认证、网络、JSON、分页头或总数变化失败均保留旧目录，首次失败不产生不完整缓存。单页12秒，完整下载共用300秒预算（含既有GET重试）。
- 音色库页面与随包说明补充低频更新、本地搜索／筛选和主动重新下载。Audio 6.4.1；其他 Skill 版本保持。
- Windows 受影响脚本回归、完整目录CLI与浏览器交互通过；已有业务Key对正式接口取得15,450条／155页。首轮Relay中一个后续非目录命令触及原45秒时限，相同代码与时限串行复测3/3通过；目录命令夹具单独采用310秒进程预算。
- Codex0.169.0默认沙箱通过项目级源码Skill的原生发现、显式调用和配置页面有效链接交付；测试仅对子进程前置同哈希uv副本，原WinGet路径权限问题保留。
- WorkBuddy 本批按用户确认跳过，macOS、完整Plugin重新安装与付费媒体生成待验。客户端目录读验证不替代Gateway会话的服务端验收。

## 6.5.0 — 2026-11-16

- 配置中心顶部项目路径旁增加默认收起的“配置文件位置”，支持完整全局／当前项目配置目录、共用草稿、底部保存和恢复默认。
- 目录设置保存在默认位置的现有配置文件，先解析目录，再读取业务配置、Skill 子目录与 settings.json；自定义全局根时退出旧全局业务来源及普通 Skill 回退，工作目录与产物位置不变。
- 同次修改直接写新根中明确编辑的项，不复制未改项，不搬迁或删除旧文件；预览展示实际目标，保存绑定当前与候选来源修订，经多文件事务与真实加载器回读。
- 共用核心从正式开发 Skill 2.1.0 分发并记录逐文件摘要；Image / Video 3.4.0、Audio 6.4.0、Music 5.3.0、Understanding 3.3.0。

## 6.4.2 — 2026-11-16

- 五个 Skill 共用的内置结果检查模型由 `gemini-3.8-flash` 改为 `gemini-4-hydrogen`；业务加载器、配置中心默认值、CLI 帮助与随包说明同步。
- Understanding 主任务模型和结果检查模型继续独立配置；已有显式配置、已提交检查任务和宿主优先的检查策略保留。
- Image / Video 3.3.1、Audio 6.3.1、Music 5.2.1、Understanding 3.2.2；各 Skill 的补丁包含共用检查默认值变化。
- Windows 原生 Codex 开发源显式调用、显式覆盖与独立配置、配置中心字段默认值通过；构建、类型及五个 Skill 的格式与版本一致性通过。配置与检查定向回归首轮 14/20，原代码与原超时隔离复测补齐全部 6 个失败项；真实付费 Hydrogen 检查、重新安装、隐式触发及 macOS 待验，本次与同批 Mac 续验跳过 WorkBuddy。

## 6.4.1 — 2026-11-16

- 图片、音频、视频及文件理解的内置默认模型由 `gemini-4-carbon` 改为 `gemini-4-hydrogen`；Understanding Skill 升为 3.2.1，其他 Skill 版本保持。
- 显式模型、已有模型顺序配置和已保存任务继续使用原选择；模型缺失或媒体能力不足时仍停止，不自动替换型号或删除输入。
- Windows 构建、类型检查、四类媒体离线计划及默认模型与选型定向回归 18 项通过，五个 Skill 的格式与版本一致性校验通过；AIhub 专用模型清单已确认 Hydrogen 声明支持四类媒体。真实媒体业务调用和 macOS 尚未验证；用户确认本次及同批 Mac 续验跳过 WorkBuddy。

## 6.4.0 — 2026-11-16

- 配置中心接入 field-scopes-v1，18 项设置分别选择项目／全局及精确文件，入口只聚焦相关项；真实 Node resolver 和原 Transaction 继续处理来源、预览、保存与回读。
- 转存前展示全部必要高层清理、完整路径和共享影响；差异须明确选择，输入／目标／修订变化后重新核对。统一草稿支持单项与子集保存、删除确认、未知结果先回读及到期保留输入。
- ElevenLabs 与 MiniMax 共用主表草稿和保存生命周期；保留已选精确目标、existing 模式及差异决定，收藏单独保存不夹带默认音色。目录缓存按服务／提供方／Key／查询隔离，账号变化清除旧目录并拒绝过期响应。
- 固定共用配置核心 2.0.0；仅 Studio 迁移适配器，现有配置文件及业务 CLI 保持支持，Tikin 固定副本不变。Image / Video 3.3.0、Audio 6.3.0、Music 5.2.0、Understanding 3.2.0。
- Windows 本地开发验证：共用 Python 45／Node 状态 8、Studio UI Python 48、typecheck、完整 Node 203 项以及正式浏览器／独立复制包通过；完整 Node 测试在原 npm 900 秒总预算到期后，以同一文件集和并发 2、不设总预算完成，生产策略与 runner 未变。
- WorkBuddy 本轮用户确认跳过；宿主重新安装／发现／触发、macOS、线上 API／样音、Windows 真实 ACL 和实际 60 分钟到期待验，不以脚本或独立包通过代替这些结果。

## 6.3.1 — 2026-11-15

- 五个 Skill 的调用异常反馈先解释当前操作、失败阶段、结果影响、证据支持的原因及下一步；可执行的原任务恢复由 Agent 继续处理，排障文件按需提供简短入口。
- 程序摘要区分账号认证、明确额度不足、权限、提交待确认、查询、下载、部分完成、结果检查及恢复成功；历史错误不再充当当前阻塞，未知分类不推断供应商宕机。
- 原始请求证据、脱敏诊断、公开草稿和真实文件清单继续保存；报告写入失败保留业务结果，不改变提交、恢复、模型切换和用户选择保护。
- Image / Video 3.2.1、Audio 6.2.1、Music 5.1.1、Understanding 3.1.1；三宿主名称、简介和触发范围沿用。
- Windows 原生 Codex 0.169.0 默认沙箱完成八个离线反馈场景；构建、类型、五 Skill 官方格式与 31 个测试文件的分批回归完成。首轮整包触及既有 900 秒总时限，失败与未执行项均已补测通过；认证分类 fixture 的 Windows 进程窗口由 20 秒改为 60 秒，生产策略不变。未重装 Plugin 或执行真实付费业务；WorkBuddy 用户确认本次跳过，macOS 待验。

## 6.3.0 — 2026-11-14

- 各随包 Skill 增加八种纯配置/设置短语的快捷分支，直接打开本 Plugin 的统一配置中心，保留实际项目、调用方和身份。
- 复用原启动入口的归属检查、探活和失效重启，直接返回有效链接与实际余期；纯页面请求跳过业务预检、更新联网和默认 Skill 提醒，不调用业务服务。
- Windows 原生 Codex 0.169.0 默认沙箱通过开发源 5 个 Skill 的实际快捷调用、授权 HTTP 访问及停止检查；定向脚本验证复用、重启、隔离和实际余期。未重新安装完整 Plugin 或调用线上业务；WorkBuddy 用户确认本次跳过，macOS 待验。

## 6.2.0 — 2026-11-14

- Added ElevenLabs Voice Design and guarded Voice Create: deliver every candidate for audition, require an explicit user choice, then save only that candidate.
- Retain the full Design/Create responses, preview downloads and task recovery; repeated Create commands recover the original attempt and never replay unknown or failed submissions.
- Deliver the created voice ID with a prominent reminder to save it; the platform has no voice list, lookup or ID recovery. Existing synthesis defaults and preset-library preferences stay intact.
- Audio Skill 6.1.0; other Skill versions unchanged. Gateway v0.9.17 is deployed. Upstream capacity remains 30/30: current production Create/new-voice TTS are pending, with historical success kept separate from local fixture checks.
- Windows typecheck, UI 40/40 and all five Skill format checks passed. The merged full suite passed 188/193; five review CLI fixtures exceeded their 20-second allowance. Serial review at the original limit passed 7/8. With a Windows-only 60-second fixture allowance, review/configuration reruns passed 11/11, covering every earlier failure; production request/polling and suite budgets are unchanged. WorkBuddy skipped by user choice; macOS pending.
- Codex 0.169.0 with its default Windows sandbox passed native test-package installation/discovery, the choice gate, fixture Design, explicit second-candidate Create and recovery of the same task. All candidate audio played to completion in the artifact page. Earlier private-record and system ffprobe EPERM failures are retained; the final run used sandbox-owned records and identical media-tool copies on the test subprocess PATH. No production Create/TTS or voice-quality success is claimed.

## 6.1.2 — 2026-11-14

- 随市场移除 Setup AIHub，清理凭证与 Hermes 流程中已退出的 Setup 任务转交、wrapper 和续接入口；直接使用本包配置中心和原加载器复查。
- 共用文件操作模块由市场 `ui-common/private_platform.py` 维护，随完整 Plugin 分发；安装和配置不依赖已删除的 Setup 源码。
- 内置五个 Skill 已直接使用本包页面，行为和各自版本保持；用户既有密钥、宿主模型配置与任务数据不迁移或删除。
- 减少 Windows 私有文件写入时重复加载 PowerShell cmdlet 的开销，使用直接 .NET 构造调用；保留相同账户、项目所有者、SYSTEM、DACL 保护及回读校验，未延长测试时限。
- Windows 原生 Codex 0.169.0 默认沙箱已通过两包配置页面 HTTP 预览／保存、原入口无值回读、停服与合成数据清理。Studio 最终配置／结果检查／打包／权限定向回归 16/16，重新编译后的权限与锁回归 3/3，五个 Skill 官方格式及工作区检查通过。完整 npm 首轮达到 900 秒总时限，其余用例分批执行，失败与基线复现证据保留；本版未验证原生重新安装／发现、浏览器交互、线上业务或 macOS，WorkBuddy 本次跳过。

## 6.1.1 — 2026-11-14

- 图片问答、识字、看图分析和截图查看优先使用当前会话的原生视觉能力；明确指定 AIHub 或确实缺少所需视觉能力时才由 Understanding 补位。任务复杂、Plugin 已安装或猜测外部模型更好不构成缺少能力的依据。
- Understanding 在任务创建、凭证检查、上传和请求前选择通道，原生分支直接结束 AIHub 流程；复合任务逐项选择，已提交任务继续原流程，音频／视频／文件理解与生成默认保持。
- 默认设置流程检查旧版无条件路由；用户要求升级时更新原规则或引用的场景文件，核对入口并清除相反旧条款。Plugin 更新不自动改写个人规则。
- Plugin 为 6.1.1，Understanding 为 3.0.5；其他 Skill 版本保持。Windows 原生 Codex 0.169.0 已验证本地候选包安装与发现、普通看图及自动加载 Skill 后原生退出；旧规则在普通正式源布局中原位升级、保留人工条款及链接，直接写受保护的 `.agents` 合成布局受沙箱限制。显式 AIHub 和能力缺失等分支只做离线方案／条件模拟，未发起 AIHub 理解业务请求。定向回归 10/10、五个 Skill 官方格式与工作区检查通过；WorkBuddy 本次跳过，macOS 待验。

## 6.1.0 — 2026-11-14

- 移除 ElevenLabs 音色克隆占位场景、配置加载与配置中心字段，清理音频 Skill 的触发简介及使用说明；旧 audio-clone 请求按不支持的操作拒绝。
- 旧占位配置不再生效，保存其他设置时保留用户文件中的原字段。ElevenLabs 预置音色库、默认音色及收藏继续使用原来的项目／全局协议。
- Plugin 按用户指定发布 6.1.0；音频 Skill 以 6.0.1 修正不可执行的占位声明，其他 Skill 保持版本。
- Windows 整包回归首轮 188/189，唯一 review 用例的子进程空输出解析失败保留；原测试串行复测 1/1 通过，未修改产品或放宽测试。UI 40/40，五个 Skill 官方格式、工作区及准入检查通过。
- 独立 Codex 0.167.2 默认沙箱验证 Speech／Dialogue 默认选型与克隆拒绝；配置中心首次 uv 访问失败后，仅前置测试子进程的既有可读 uv 路径，实际启动、HTML／脚本、授权 state、18 字段无克隆及停止后端口关闭通过。WorkBuddy 本次跳过；ffprobe 的 EPERM、macOS、安装／隐式发现、付费业务及本版新的浏览器操作保持未验或受限状态。

## 6.0.0 — 2026-11-13

- 适配 Gateway Issue #29：Speech 显式 `voice_id`、Dialogue 逐段 `voice_id`，嵌套语音设置；旧字段明确给出迁移提示。两款 Speech 统一 10000 字符上限，对话保留顺序及最多 10 个不同音色，逐段显式指定。
- 同步 Speech 28 种、Music 26 种格式，以及音效、plan/seed/C2PA 约束。Scribe V2 改用 `source_url` 或文件，默认不分离说话人，新增关键词、角色、改写、多声道和实体校验；V3 保持原合同。
- 保留显式 false/0、完整转写和扩展结果、原始 `task.usage`；预扣不标为最终费用，无效音色停止候选切换，历史任务继续原 ID 查询与下载。
- 不兼容参数迁移使 Plugin / 音频 Skill 升至 6.0.0，音乐 Skill 升至 5.0.0；其他保留的 Skill 版本不变；显式型号、个人列表及历史任务优先。
- 合同适配阶段的 Windows 定向回归、当时六个 Skill 的规范检查和 Codex 默认沙箱离线验证完成，最终音乐四项复测通过。首轮两份音乐验收输入缺少必填 positive_styles，原失败保留，另用完整输入验证通过。
- Gateway v0.9.16 及对应文档已于 2026-11-13 上线，线上调用沿用既有账号检查与付费授权。本批 Windows 整包回归 188/189，唯一超时用例所在文件串行复测 3/3；UI 40/40，当前五个 Skill 规范检查通过。Codex 0.167.2 默认沙箱开发源九份离线计划、两项预期拒绝与配置中心启动／停止通过；独立浏览器验证筛选、试听、项目／全局保存及 390×844 布局。WorkBuddy 按用户确认本次跳过，doctor 的 ffprobe 因 EPERM 受限；macOS、客户端生产联调、安装／隐式发现及人工听审未验。

- 单人语音／旁白默认改为 `eleven-v4-text-to-speech`，有序对话默认 `eleven-v4-text-to-dialogue`；ASR 保持 `paraformer-v2`。GPT Image 2.6 已上线，图片编辑继续使用 2.5。
- 音乐改为按描述生成歌曲、按已有歌词演唱、纯音乐／背景音乐三个场景，全部默认 `suno-v6`；保留可选 ElevenLabs Music 与 Lyria，旧已保存任务按原计划恢复。
- 完整配置中心新增“ElevenLabs 预置音色库”：语言／风格筛选、样音试听、收藏、选音色；选择项目或全局后同时保存默认音色和收藏，通过真实音频加载器回读。Speech 未显式指定 voice_id 时才继承，对话不自动分配。
- 添加 ElevenLabs 克隆空模型占位，本版拒绝提交；移除 `aihub-document` 的注册、配置和默认路由，整包保留五个 Skill。旧文件和任务不自动迁移或删除。

## 5.0.0 — 2026-11-13

- 接收 Gateway Spec #28，退出旧 v4/Turbo 四个新请求 ID，无别名或 Turbo 回退；历史任务继续原 ID 恢复，个人列表给出用途迁移说明但不改写。
- 新增 audio-dialogue：有序 text/voice 台词数组，一次提交；累计最多 2000 Unicode 字符、10 个不同音色，可超过 10 段重复音色。Speech / Dialogue 各有普通与已有音色 custom 变体。
- 完整校验共享控制、词典固定版本、custom 安全开关边界；保留 false / 0，仅省略合同允许的 null 控制。保留独立可空 alignment、normalized_alignment 和完整 voice_segments。
- 内置 TTS=speech-2.8-hd、ASR=paraformer-v2；新 Eleven 四模型为可选能力，等待对应 Gateway 版本生产部署。音乐与 Scribe 行为保持，其他 Skill 版本保持。
- Studio 与音频 Skill 升至 5.0.0；Windows 脚本首轮 171/177、覆盖全部失败的串行复测 37/37、增强历史恢复后 7/7，Codex 0.167.2 默认沙箱开发源显式调用九项离线验证与六个 Skill 规范校验通过。WorkBuddy 本次跳过；macOS、安装／隐式发现、新合同生产调用与人工听审未验；Codex 沙箱内 ffprobe 启动受 EPERM 限制。

## 4.0.0 — 2026-11-13

- 移除 `aihub-audio` 的声音克隆能力、`audio-clone` 操作及其参数映射。
- `voice-clone`、`minimax-voice-clone` 及其可解析的提供方／变体 ID 不再出现在可用模型列表中，`describe` 和直接 `generate` 均拒绝，旧配置不能重新启用克隆。
- 同步音频 Skill 简介、Codex 展示名、默认 Skill 路由模板和使用说明；文本转语音与语音识别／转写继续提供。
- Gateway v0.9.15 正式上线后启用已确认默认：TTS `eleven-v4`、异步音乐 `elevenlabs-music-v2.5`；静态文生图使用 GPT Image 2.6，图片编辑使用 2.5，保留 Flare／Sunburst 的速度与细节选择。ASR 和 Gemini 原生音乐默认保持原值，显式型号及个人列表优先。
- 合入官方 Relay 适配：两个 custom-voice 型号使用已有音色 ID；Scribe V2/V3 支持单 URL JSON 或本地 multipart，保留词、说话人与时间戳；只读 voices 返回完整音色目录，不自动将 V3 降为 V2。
- ElevenLabs 音乐退出秒制 duration，歌曲使用整数 music_length_ms、段落使用整数 duration_ms；旧字段报迁移错误，不自动换算或重发。官方 Music 支持 MP3/Opus，其余统一编码保留 Fal，实际时长与请求时长分别报告。
- 共享客户端和诊断保留 requested_options_unavailable / unsupported_parameters 的完整错误、type 与字段数组，停止自动切换，由用户决定修改要求。
- 克隆移除与音乐字段迁移属于不兼容变化，Plugin、音频、音乐均为 4.0.0；图片 3.1.0，视频 3.1.1，文档／理解 3.0.4。三宿主清单与 Node/Python/Hermes 版本实体同步。
- Gateway 13 个生产样本及账务证据复用，未重复生成；音频人工试听仍待评审。Windows 原生 Codex 0.167.2 的开发源显式调用、七份成功离线计划及克隆拒绝通过，六个 Skill 规范校验通过。完整回归首轮 165/173，更新图片默认的旧测试夹具后，原失败 8 项复测全部通过。
- 本批 Claude Code／WorkBuddy 免验；macOS、重新安装与隐式发现待验。当前验收凭证可见 ElevenLabs 七款，未返回 GPT Image 2.6；该账号限制不改变已批准默认，实际调用继续预检，不能自动换回旧版或将生产样本视作所有账号可用。

## 3.2.0 — 2026-11-12

- C1 默认使用 `sync-3`，C2 默认使用 `fabric-1.0`，多模态理解默认使用 `gemini-4-carbon`。显式模型、配置顺序和已保存任务继续采用原选择。
- 补齐 Sync 3 / Fabric 的任务参数映射与提交前校验；Fabric 默认 720p，保留显式 480p，按请求分辨率核对账号型号，不自动降级。Sync 3 的参数说明不再展示其不支持的字段。
- 修复账号模型列表路径：`/v1/models` 保留在主 API，不再错误改写为 `/e/v1/models`；其他生成、任务与专用配置接口继续使用 `/e/v1/`。
- 准备 Eleven v4 / Turbo TTS 和 ElevenLabs Music v2.5 的目录、请求预览与严格参数映射；保留显式型号及个人列表。音乐支持提示词或分段计划，校验秒/毫秒范围与互斥字段；旧 Speech/Lyria 参数无法映射时明确拒绝。
- 时间戳分段及空段原样交付；下载识别实际 MP3、Ogg Opus、WAV 容器，等待核账和恢复下载继续查询原任务。音乐费用按实际账单，不能把 60 秒请求视为固定 1 分钟计费。
- ElevenLabs API 待人工试听验收及生产正式上线，因此 TTS / 异步音乐内置默认仍为 `speech-2.8-hd` / `lyria-3-pro`；满足条件后才启用已确认的新默认。
- Plugin 为 3.2.0；视频 Skill 为 3.1.0，音频为 3.2.0，音乐为 3.1.0；理解、图片和文档为 3.0.3。音频与音乐的新映射升 MINOR，共享模型查询路径修复保留在其他受影响 Skill 的 PATCH 中。
- Carbon 已进入正式 llm-custom 能力清单，并通过图片、中文录音、短视频和 PDF 的四次真实请求及内容核对；音频另用 Paraformer 独立转写交叉核对。保留账号能力预检及原任务恢复，不新增纯文本业务入口。
- Windows 原生 Codex 的开发源显式调用、六类默认模型计划、五项 ElevenLabs 计划/拒绝场景及完整 162 项本地回归通过；本批 Claude Code / WorkBuddy 免验。macOS、重新安装和隐式触发待验；Sync/Fabric 与 ElevenLabs 的线上生成效果不由 Carbon 验收代替。
- 保留结果检查的真实状态：音频／视频 URL 原素材缺少绑定时长时，自动检查仍为 inconclusive；图片、PDF 检查为 matched。独立内容验收与自动检查状态分别记录。

## 3.1.0 — 2026-11-12

- 统一配置中心新增 MiniMax Speech 默认音色，支持预设库搜索、筛选、分页、已有样音试听和独立收藏；选择音色后在原编辑面板保存。按 Skill / 特殊模型拆分源码，保留现有页面导航。
- 新计划和独立生成仅在未显式指定音色时采用默认值，保留其他语音参数；已保存候选与旧任务恢复不重新应用默认值。支持官方 ID 内部空格，补齐 Speech 2.8 Turbo 目录映射。
- 实际 `/v1/` API 迁移到 `/e/v1/`，保留 `/v1beta/` 与定价接口；旧路径在请求边界只转换一次，不重发已提交任务。只读查询尊重完整 Retry-After，超出总预算则停止。
- Plugin 与音频 Skill 为 3.1.0，其余五个 Skill 因共享 API 路径修复升至 3.0.2。
- Windows 原生 Codex 0.167.1 开发源调用、合成保存 / 回读、浏览器桌面与 390×844 验收通过；真实只读接口返回 715 个预设音色，抽样试听通过。用户明确免除本次 Claude Code / WorkBuddy 实测；macOS 待验。未重新安装或执行付费合成。

## 3.0.1 — 2026-11-08

- 修复首次保存配置因缺少 Git 忽略规则而中断：保存时自动补齐当前文件、临时文件和私有恢复目录的必要规则并核验，保留既有规则；浏览和预览不写入。
- 配置项标题下显示实际字段名，例如 TIKIN_API_KEY、AIHUB_API_KEY 或 routing.default；密钥值继续脱敏。
- 已跟踪的配置继续拒绝覆盖，不自动移出 Git 索引；权限失败保留草稿，恢复后可重试。
- Windows 18 项集成回归、分发/版本/生命周期检查、Codex 0.166.0 默认沙箱下两套正式配置入口的 HTTP 保存与原加载器回读通过；独立浏览器验证保存、字段名和 390×844 布局。本次 WorkBuddy 按用户要求免验，macOS 待验；未重新安装或调用线上业务。

## 3.0.0 — 2026-11-08

- 新增项目 `.env.local.aihub-studio`、`.env.aihub-studio`，六个 Skill 共用；依次优先于普通 `.env.local`、`.env`。
- 不兼容变更：不再读取项目 `.env.<skill-name>` 与 Plugin 全局根 `.env.<skill-name>`，来源列表及修复/删除目标同步退出。仅在这些位置有值的用户须重新配置受支持位置；不自动读取旧文件进行迁移，也不移动或删除它们。
- 保留 Skill 子目录 `.env.local` / `.env`、Plugin 全局共享文件、普通 Skill 全局 `.env` 回退和普通项目文件。
- 配置页默认项目保存到 local Plugin 文件；来源、共享影响、遮蔽、保存与清除回退均由原加载器校验。普通 Plugin 文件仍可修复已有 Secret。
- 六个 Skill 共用加载器，均升至 3.0.0。
- Windows Codex CLI 0.166.0 默认 workspace-write 沙箱通过开发源显式加载、真实配置入口及页面 HTTP 闭环；Setup 委托、任务绑定和仅配置回读通过。独立浏览器验证两套业务页桌面及 390×844 布局。按用户本批次决定，WorkBuddy 免验；macOS 待验。未重新安装、验证隐式触发或调用线上业务。


## 2.2.0 — 2026-11-07

- 配置中心升级为“当前生效配置 + 逐项来源 + 分层编辑”，明确显示项目覆盖、全局继承和进程环境来源。
- 可选择实际参与加载的文件；保存及移除覆盖前，用原加载器预览回退结果。仅提交选定文件，保留未知配置、其他草稿及失败输入。
- 检查修订号并拒绝过期保存；私密值默认脱敏，按需查看沿用会话鉴权。真实配置优先级、caller 隔离及全局开关保持一致。
- 六个 Skill 共用配置入口，均升至 2.2.0。
- 本版已在 Windows 原生通过 Codex CLI 0.166.0 的开发源显式调用、两套随包服务启动、HTTP 配置预览/保存、原加载器回读和停止检查；独立浏览器完成桌面与 390×844 窄屏验证。71 项定向回归通过。按本次用户决定，WorkBuddy 不作为验收要求；macOS 待验。未替换现用 Plugin 安装，未验证原生重新安装、隐式触发、线上鉴权或付费业务。

## 2.1.1 — 2026-11-07

- 修复 Markdown 预览：使用锁定的解析器显示富文本与文档相对附图，支持外置文档、中文及空格路径。
- 附图沿用鉴权与文档归属，拒绝远程、越界、SVG、伪装格式及超限文件；文件变化后旧资源失效，不增加产物计数。复制和下载保留原文。
- 启动时按锁文件恢复缺失的解析依赖。
- 六个 Skill 共用产物入口，均升至 2.1.1。
- 本版在 Windows 通过 Codex 0.166.0 的开发源显式调用、两套服务的启动/资源/下载检查，以及独立浏览器的图片显示与手机视口检查。原业务文档 29 张图片全部显示，真实文件保持不变。按本次用户决定，WorkBuddy 不要求实测；macOS 待验。未复测原生安装发现、隐式触发或线上业务；Codex 子会话自身的浏览器控制受限，独立浏览器结果另行记录。

## 2.1.0 — 2026-11-07

- 新增 Hermes 原生 plugin.yaml / register 入口，注册原六个 Skill，继续共享业务脚本与完整包资源。
- 默认规则检查支持当前 HERMES_HOME / 平台默认 Profile 的 SOUL.md；提醒按 Profile 隔离，保留三宿主入口与业务配置来源。
- 六个 Skill 升至 2.1.0，补充完整包安装、固定 ref 与原生更新说明。
- 共享配置/产物网页接受 Hermes 宿主参数；任务元数据支持 Hermes 会话身份，多宿主环境变量并存时要求显式身份。
- 本版已通过 Windows 原生 Codex、WorkBuddy、Hermes 的入口加载与本机合成配置流程；Hermes 另验证 Profile 隔离及任务身份。未调用付费业务，未验证真实线上鉴权；macOS 本轮待验，Claude Code 保持兼容但未实测。历史结果仅覆盖所列版本。

## 2.0.0 — 2026-11-06

- 固定 API 服务地址为 `https://api.aihubmax.com`，删除 `AIHUB_BASE_URL` 的环境变量及文件覆盖能力，配置检查只报告仍支持的字段。原配置文件保留。
- 六个 Skill 共用固定服务；其他服务的旧任务在联网前拒绝恢复，官方服务已有任务继续使用原恢复流程。
- Plugin 自带配置中心：固定底部保存栏、API Key 获取提示和真实来源校验。业务配置退出 Secret Book，既有本机配置继续按原优先级读取。
- 新任务根改为 `data/aihub-studio/`，目录采用 `YYYYMMDDHHmmss-任务摘要-run-8hex/`；每个任务保存 `task-info.json`、可靠会话/Agent 身份及最终文件。历史任务不索引或迁移。
- 新增按任务、会话、文件查看的产物页，显示当前分支；任务文件夹采用最多三个不同格式的横排预览，图片/视频显示封面，支持逐层返回。
- 保留业务恢复状态、登记去重与部分/失败交付事实；修复 Windows 私有文件权限及项目所有者回读。离线测试使用独立网络夹具，业务程序没有测试地址设置。
- Windows 本机回归与 Codex/WorkBuddy 验收范围见 README。本轮 macOS、真实鉴权和线上业务待验。

## 1.5.1 — 2026-11-06

- 默认设置首项固定为“设为默认 (推荐)”。用户选择后直接设置，完成后展示回读到的完整规则、文件位置和影响范围，不再二次确认。
- 保留文件变化检查、已有规则去重、同一实体文件合并编辑及跨轮恢复；未答复不写配置。
- Windows 默认规则测试 7 项通过；Codex 隔离文件的菜单、写入、恢复与完整展示通过，原生安装及真实全局加载未验证。Claude Code 额度 403、WorkBuddy 输入与发送受阻，macOS 待验；按用户明确要求发布，保留上述待验项。

## 1.5.0 — 2026-11-03

六个业务 Skill 缺少 API Key 时实际启动 Setup 2.3.0 配置网页；保存后复查并按原请求提交状态接续，避免重复提交。六个 Skill 均为 1.5.0。

macOS 合成脚本、网页与 Codex 0.166.0 的业务缺 Key / 保存 / 跨轮恢复通过；Claude Code 2.1.317 被额度不足阻断，WorkBuddy 被辅助功能权限阻断，Windows 原生待验。完整范围见 README；未使用真实业务 Key 或计费请求做本轮验证。

## 1.4.0 — 2026-10-28

- 原始录音按实际模型和上传限制检查，自动分析波形、优先停顿分段，无合适停顿时使用低能量切点与短重叠；切后实测字节数、时长和覆盖。
- 保存源快照、分片、上传和远端任务状态，跨进程恢复查询与下载，结果不明不重发，成功片段不重复付费。
- 合并全部转写、全局时间戳与结构化结果，保留重叠去重证据；说话人按片段作用域标识，结果检查绑定完整原录音。
- 自动契约覆盖 Paraformer V2 / 8 kHz 中文型号；其他模型限制未核实则明确拒绝。合成测试不代表真实录音、线上业务或三宿主全部通过。
- 验证：Windows 原生完整套件 131 项及后续定向回归通过。三宿主业务闭环仍未完成：Codex 默认沙箱私有文件 ACL 拒绝，Claude Code 账号额度不足，WorkBuddy 界面请求未能发送；详见 README。

## 1.3.1 — 2026-10-27

- 分发校验分别检查 Plugin 安装包与每个 Skill 的版本来源，允许独立版本；六个 Skill 保持 1.3.0，业务行为不变。
- 三宿主清单、共享运行时和市场条目同步到 Plugin 1.3.1；更新发布说明中的版本组合。

## 1.3.0 — 2026-10-09

- 六个 Skill 首次 HTTP、协议或远端执行错误即保存本地 Markdown 汇总与实际脱敏请求/响应；跨轮追加、终止失败去重及恢复持续提供完整绝对路径链接。
- 修正固定填写的终止失败 HTTP 200；区分客户端状态、异步状态和服务暴露的上游证据，并解释旧报告。
- 公开草稿继续排除私密输入、素材链接和原始 ID；报告写入失败保留业务结果，不改变重试或模型切换。
- 验证范围：Windows 原生自动测试全量 122 项通过，后续修改对应的 47 项回归通过；WorkBuddy 5.7.6 界面验收尚未完成，Claude Code/Codex 本版仅做结构与说明检查。

## 1.2.1 — 2026-10-08

- 凭证配置提示与转交改用 Setup AIHub 2.0.0 的 `setup-api-key` Skill；本机检查契约和最小回退流程保持兼容。

## 1.2.0 — 2026-10-08

- 新增 Windows 原生 PowerShell 入口，自动核对 Node 版本并固定模块路径解析，修复 Codex 默认沙箱内安装包启动时的用户目录 `EPERM`，保留业务 cwd、参数与退出码。
- 新增无调用方 `config-check --plugin-only` 与声明字段的只读删除投影，沿用真实加载器。
- 凭证缺项衔接 Setup AIHub，保留独立手填/Secret Book 最小回退、真实 cwd/caller 与业务提交状态。
- 配置检查与媒体工具、线上鉴权分开；Codex 默认 Windows 沙箱、WorkBuddy 本机配置闭环及 Secret Book 真实表联调通过。Claude Code 安装、发现与自然触发通过，配置闭环未实测。
- Windows 私有任务/诊断文件在写入前设置并回读 DACL，仅当前用户和 SYSTEM 可访问；使用系统 Windows PowerShell 路径，不依赖媒体工具的 PATH。
- 修复 Windows 的已退出进程锁恢复与竞争中的文件忙处理；按真实文件名注入保存失败，验证结果未知或已提交的任务不会重复提交。
- ZIP/DOCX 测试使用固定压缩夹具，权限测试在 Windows 核对真实 DACL；原生 Windows 完整回归 108 项通过。

## 1.1.3 — 2026-10-06

- Keep the product name Secret Book untranslated in credential choices and guidance, including all six Skills, configuration errors, CLI help and the README. Preserve `secret-book` as the Skill identifier and the existing configuration inspection schema.

- Require actual AIHub execution for applicable default tasks, including image generation within websites and presentations; expand task mappings to the six Skills' current scope.
- Preserve host tools for prompt preparation, deterministic file processing and Skill-directed result checks. Other execution channels require the user's authorization for the task; unaffected subtasks continue.
- Keep ordinary conversation, coding, search, charts, screenshots and general Office work outside forced routing. Future default routing applies only to available, verified Skills in aihub-studio.
- Align all six Skill entrypoints and the shared default-rule workflow. Review existing older rules without treating them as entirely missing or rewriting them automatically; show differences when the user requests an upgrade.
- Remove the generic permissions, privacy, fee-confirmation and request-budget clause from the proposed rule.

## 1.1.2 — 2026-10-06

- Offer local file entry or secret-book whenever an API Key is missing or needs repair, including direct guidance in all six Skills and configuration errors. Preserve the user's chosen method.
- Limit credential setup and the secret-book declaration to `AIHUB_API_KEY`; use the built-in service address for first setup. Existing service overrides and business settings remain compatible.
- Add `config-check --credentials-only` for the exact single-key Secret Book contract while preserving source paths and file revision checks.
- Follow secret-book's workflow directly when selected. Handle installation, invocation or compatibility problems only when encountered; remove the obsolete native Windows restriction for secret-book 2.4.0+.
- Preserve the original request through configuration, then continue only within existing authorization and query uncertain submissions before any retry.

## 1.1.0 — 2026-10-03

- Check the current Agent's applicable global/project instructions once per Plugin per session, with explicit task-to-Skill mappings for Codex, Claude Code and WorkBuddy.
- Offer set-as-default, skip-once or stop-reminding without blocking the original task. Rule writes require the user's approval of the exact text and target; existing equivalent rules, overrides and shared files are reviewed before editing.
- Add the offline `default-skills` helper and per-Agent/configuration-directory preferences in the Plugin's `settings.json`. Preserve other settings and routing, support re-enabling, and skip the workflow when global configuration is disabled.
- Keep business APIs, credentials and runtime support unchanged. File checks do not establish actual host-session loading.

## 1.0.0 — 2026-10-02

- Move the Plugin to `cookaihq/aihub-marketplace` and its CNB mirror, under the new installation identity `aihub-studio@aihub-marketplace`.
- Rename the shared global configuration root to `~/.config/aihub-studio/`; report the new consumer identity and document explicit migration from `~/.config/aihub/`. Old Plugin configuration is never read or moved automatically.
- Preserve all six `aihub-*` Skill names, `AIHUB_*` configuration fields, task records, business CLI and result-check behavior.
- Update bundled installation instructions, manifests and Issue links; retain the WorkBuddy screenshot and the existing limits on host and Windows validation.

## 0.9.2 — 2026-10-02

- Include the user-provided Windows screenshot in the Plugin and installation README, and require Agents to show it alongside manual WorkBuddy installation steps.
- Identify the visible entry as the round **+** beside marketplace names under **技能 → 套件**, with “添加市场” appearing as the dialog title. Windows and macOS entry locations are confirmed; full installation and Skill execution remain unverified.

## 0.9.1 — 2026-10-02

- Route WorkBuddy installation, discovery and updates through the running app's native plugin manager. Stop instructing Agents to launch a separate CodeBuddy CLI, including for help and validation, which can create an unwanted user `.codebuddy` directory.
- Explain why configuration-directory environment variables alone cannot prevent the bundled CLI's hardcoded diagnostic directory. Preserve custom WorkBuddy directories and existing CodeBuddy data; no host binary patches or automatic cleanup.
- Ship host-specific installation and recovery instructions, distinguish installation from Skill execution checks, and remove the outdated unpublished notice. Windows end-to-end validation remains pending.

## 0.9.0 — 2026-10-02

- Check delivered results against preserved user requirements by default. Prefer available host media tools, or use configurable AIhub reviewers with `gemini-3.8-flash` as the built-in default.
- Add `review` and `review-submit`, per-requirement evidence, file hashes, bounded document text extraction and resumable review tasks. Incomplete coverage cannot pass; check failures never regenerate media or automatically switch reviewers.
- Remind users after every enabled completed check that they can disable checks through conversation; document single-task and persistent configuration actions in all six Skills.
- Count independent upstream errors, deduplicate terminal task failures, and produce a local public Issue draft plus private administrator diagnostics. Never send feedback automatically or copy raw responses into reports.
- Add optional check and feedback settings to the layered loader, source inspection, credential declaration and packaged instructions. Only the API Key remains required.

## 0.8.0 — 2026-10-01

- Read ordered per-Skill model lists and `auto`, `confirm`, `off`, or `preflight_only` fallback policies; only the API Key is required and the built-in service URL remains overridable.
- Add `plan`, `run`, and `continue` with saved requirements, independently validated model requests, attempt limits and persistent confirmation. Explicit user model choices stay fixed.
- Keep uncertain submissions, active tasks, query/download errors and content mismatches on their original task. Legacy `resume` never submits another generation; native music now checks media tools before submission.
- Route all six Skills through the configured model workflow, documenting verified parameter mappings and unsupported conversions.
- Add `config-check` to report effective configuration files, missing or invalid settings and stale-report checks without exposing values or requiring network/media tools.
- Use secret-book to preview and save consumer configuration, repairing the actual source file and using Plugin globals only for new settings without an existing location. Normal AIhub commands read local configuration directly; table rotation does not automatically overwrite it.
- Report authentication rejection with configuration sources, separately from balance, permissions, rate limits and network errors. Configuration repair does not resubmit a business request.
- Update the first-configuration prompt and shared workflow; keep record/key confirmation and Agent rule inspection in secret-book.

## 0.7.0 — 2026-10-01

- Add the current Skill's `~/.config/<skill-name>/.env` after all five Plugin global files, filling each missing or empty field without overriding Plugin, project or process settings.
- Report the fallback file in configuration sources and make `--no-global-config` skip both Plugin and standalone Skill directories.
- Keep new file configuration in the Plugin directory by default; existing Skill files can be reused without migration. Do not read standalone `.env.local`, other Skills or old product aliases.

## 0.6.0 — 2026-10-01

- Offer secret-book or self-managed `.env` during first configuration, retaining personal global files as the default for the file option.
- Ship a credential requirements declaration and route all six Skills through secret-book consumer connections when selected. Record/key confirmation, scope and subsequent injection belong to secret-book 2.3.0 or newer.
- Keep the installation and first-configuration prompts short; distinguish local configuration checks from remote authentication.

## 0.5.0 — 2026-09-30

- Automatically read shared configuration from `~/.config/aihub/.env` and `.env.local`, with per-Skill `.env.<skill-name>` files and optional Skill subdirectory overrides. Process and project settings remain higher priority.
- Add `--no-global-config` to skip all global files for one command; retain `--use-global-config` as a compatibility no-op and reject conflicting flags.
- Stop reading the old parallel `~/.config/aihub-*/.env` directories. Existing users must explicitly migrate shared settings or per-Skill overrides; credentials are never moved automatically.
- Rewrite installation and first configuration guidance for users, including GitHub/CNB sources, personal global configuration, platform paths and source diagnostics.

## 0.4.0 — 2026-09-30

- Choose GPT Image 2.5 Flare for speed, or for drafts and iteration without an explicit detail priority; choose Sunburst when fine detail is the priority and speed is secondary. Clarify conflicting priorities and preserve explicit model choices.
- Select Seedance 2.5 text, first-frame image or reference generation according to the intended role of the inputs. Keep dedicated lip-sync and digital-human workflows separate.
- Refresh the bundled GPT Image 2.5 and Seedance 2.5 parameter contracts and reject incompatible inputs before submitting a generation request.
- Replace Seedance 2.0 defaults for new generation while retaining its six variants for explicit user selection; existing tasks remain resumable without resubmission. Unavailable models never trigger an automatic fallback.
- Treat strict first/last-frame control, source-preserving edits and video extension as requiring separate capability verification; model selection alone does not establish support.

## 0.3.0 — 2026-09-23

- Split D1 audio and speech processing, D2 music generation, E1 multimodal understanding, and E2 document conversion into separate Skills.
- Add default model planning for `speech-2.8-hd`, `paraformer-v2`, `lyria-3-pro`, `lyria-3-pro-preview`, `gemini-3.1-pro-preview`, `gemini-3.5-flash`, and `doc2x-v3`.
- Add LLM task results, Gemini native music inline audio, and Doc2X ZIP validation to the shared CLI.
- Add WorkBuddy/CodeBuddy manifests and marketplace registration.
- Remove B10 video upscaling from the current scope and regression target.


## 0.2.0 — 2026-09-22

- Restrict image workflows to A1/A2 and expose `gpt-image-2.5-flare` and `gpt-image-2.5-sunburst` in the bundled catalog.
- Add Seedance 2.0 standard and fast model IDs, C1/C2 digital-human model variants, and explicit rejection for excluded profile, subtitle, interpolation, Sora-character and voice-creation tasks.
- Preserve task-specific result metadata such as seeds, lyrics, degradation reasons and output types in normal CLI results.
- Update image/video Skill instructions for the confirmed scope and document the Seedance 2.5 replacement condition.

## 0.1.0 — 2026-09-15

- Add `aihub-image`, `aihub-video`, and `aihub-audio` for image generation/editing, video generation, music, and text-to-speech.
- Share one CLI for configuration, model discovery, parameter descriptions, uploads, generation, task recovery, and verified downloads.
- Persist task records outside the installation so interrupted queries and downloads can resume without submitting another generation request.
- Package native Claude Code and Codex manifests, compiled JavaScript, and the model catalog in one Plugin directory.
- Support caller-specific `.env.<skill-name>` configuration before shared project configuration; home configuration requires an explicit flag.
