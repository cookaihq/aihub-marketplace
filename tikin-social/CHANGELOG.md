## 5.1.0

- 新增 25 个接口，23 个平台共 1,043 个接口。Threads 支持三种 V2 帖子搜索和 V4 详情。未加入旧版热门与最新搜索。
- 抖音新增单条与批量播放量。补齐哔哩哔哩游戏和番剧、Instagram 媒体 ID 转换、Reddit 发现与卡片、微博视频及评论。
- 批量预检提供按请求计价的估算。实际返回按原始输入序号列出结果和未能匹配的数量。同一任务拦截重复整批提交。费用不明时保留记录，先核对再决定是否补查。
- Setup 与 REST 升至 5.1.0，目录检索 4.1.0，抖音、X／Threads、Instagram 为 4.5.0，批量导出及六个分析 Skill 为 4.4.0。小红书、TikTok、YouTube 和下载 Skill 保持各自版本。
- Windows 原生 Codex 已通过隔离安装与离线预检。回环测试覆盖 5.0.0 任务升级防重、只读批量审批、明确未收费后的冷却与续跑。macOS 待验。

## 5.0.0

- 随包目录含 1,018 个接口。清退 12 个旧接口，新增 Instagram V2 账号信息。发现和调用都会提示迁移方向，不替换旧请求。
- 按静态目录计价，核对 20 项售价，保留 6 项零价。任务记录保留每次尝试的目录来源和估算，结果不明时费用留空。收到账单后按实际用量核对。
- 小红书 Web V3 笔记和 LinkedIn 个人资料即使返回 200 也可能查不到内容。遇到已知的错误响应，停止导出和自动重试。网关已受理时按一次调用估算，明确扣费标记优先。仅在线目录新增的只读接口遇到结果不明时也会停止重发。
- 星图主页视频和高级搜索的可用性尚未确认。TikTok 批量直播检测预检最多 50 个房间号，按 `room_id_str` 核对结果。小红书分享链接保留完整参数，并遮蔽回显的访问令牌。
- 提交超出安全整数范围的 ID 时，预检提示使用十进制字符串。旧式查询和统一 POST 发送同样的内容时，共用未决提交保护。回归审批依据当前校验通过的目录核对操作类型。
- 本地预校验覆盖数值、长度、模式、数组、嵌套字段、互斥和依赖。星图 `price_type=2` 为植入视频，`71` 为定制视频。原时长条件不再可用。
- `tikin-setup` 与 `tikin-rest-api` 为 5.0.0，`tikin-endpoint-discovery` 为 4.0.0。抖音、Instagram、TikTok、X／Threads 和小红书 Skill 为 4.4.0。YouTube、下载、批量导出和六个分析类 Skill 为 4.3.1。所有 Skill 仍按整包安装。
- Windows 原生 Codex CLI 0.178.0 隔离安装及离线验收通过。macOS 待验。回环测试覆盖分页、旧任务续跑和计费不明的处理。

## 4.5.3

- **共用 UI 升级至 `skill_ui` `3.0.2`（修复空字段范围切换阻断）**：修复未填写 `TIKIN_API_KEY` 时点击左侧“项目”范围块或可写文件因发送空 `switches` 而报错“保存后仍无法使用所选位置，请检查覆盖来源。”无法切换的问题；无来源空字段改为本地直接改选保存位置并展开文件详情（标记“已选保存位置”），点击不可写文件仍只查看详情；补充清空输入时清理残留空 `switchIntents`、增量重载保留目标及后端 `ScopePlanner` 三类 `blocked` 精确归因。
- **内置 Skill 版本**：按 4.5.2 惯例仅行为变化的 `tikin-setup` 升至 `4.5.3`（`catalog.py` User-Agent 同步为 `tikin-social/4.5.3`，`distribution.json` 重新生成）；其余 16 个内置 Skill 版本保持不变（Windows 原生全量回归、真机浏览器交互与隔离 Codex 验收通过，macOS 待验）。

## 4.5.2

- **共用 UI 升级至 `skill_ui` `3.0.1` 与边界加固**：同步 `ui-common` 产物目录边界收紧（拒绝路径穿越、符号链接及未校验外部登记）、`allow_empty` 字段白名单、非安全 HTTP 来源保存回退、POST 路由体排空、锁作用域写入与 `--preserve-symlinks` 支持。
- **运行时引导加固**：`tikin-setup/scripts/_runtime_bootstrap.py` 支持在受限沙箱缺少 `uv` 时安全复用已就绪的锁文件固定 `.venv`。
- **内置 Skill 版本**：仅行为变化的 `tikin-setup` 升至 `4.5.2`（`catalog.py` User-Agent 同步为 `tikin-social/4.5.2`，`references/credential-setup.md` 对齐，`distribution.json` 重新生成）；其余 16 个内置 Skill 保持 `4.5.1` 版本不变（Windows 原生回归与隔离 Codex 验收通过，macOS 待验）。

# Changelog

## 4.5.1

2026-12-05

- 共享请求入口 `tikin-config request` 兼容新版未扣费临时故障 `HTTP 400`（`error.code == "fetch_failed"` 或 `error.retryable: true` 且未扣费）与旧版可重试 `detail` 格式，对已验证只读接口继续执行最多 3 次退避重试；客户端参数错误（`invalid_request` / `invalid_parameter` / `validation_error`）、已扣费 `400` 及写操作继续直接停止不重发，同时同步脱敏未脱敏支持群邀请链接，防止进入输出与本地报告。
- 发送 `/api/v1/*` JSON 对象请求前新增轻量参数清洗：自动从混有中文分享文案的 `share_text` / `share_url` / `url` 中提取纯净 URL 并去掉末尾标点；当对象内已提供其他非空字段时，自动省略未作为必填项的空字符串定位键（如 `"note_id": ""`）。
- 目录层新增明确白名单 `VERIFIED_READ_ENDPOINTS`，精确将 11 个已验证只读的微信公众号 `wechat_mp/v2/fetch_*` 接口标为只读查询（`side_effects: false`），使其在临时故障时可使用只读有界重试；其余 POST 来源接口（如 `xiaohongshu/pgy/get_note_components`、`youtube/web_v2/get_video_streams_v3`）保持 `side_effects: true` 不变。
- 补齐小红书与微信公众号调用指引：小红书明确 `share_text` 仅传纯净 URL、与 `note_id` 二选一省略空字段，以及 `xhslink.cn` / `xhslink.com` 短链在图文/视频详情端点返回未扣费 400 时互相回退一次；REST 与目录指南补充 `fetch_failed` 与 `invalid_request` 400 的区别、优先选用 `wechat_mp/v2/fetch_article_detail_h5` 及连续批拉触发阶段性 400 时的 60–90 秒冷却建议。
- `tikin-setup` 升至 `4.5.1`，`tikin-rest-api` 升至 `4.4.1`，`tikin-endpoint-discovery` 升至 `3.4.1`，`tikin-xiaohongshu` 升至 `4.3.1`，其余 13 个未改动 Skill 保持 `4.3.0`。
- Windows 原生 159 项自动化行为测试（0 跳过；含 5 项新增测试，未改动代理下载超短时窗用例经独立复跑 19/19 通过）、67/67 项结构/清单元数据检查与 17 项官方/工作区 Schema 校验全部通过；Codex `0.172.0` 在隔离 `CODEX_HOME` 原生安装 `4.5.1`（17 Skill、`status: "verified"`）并在 `workspace-write` 离线沙箱（会话 `01a245ac-f724-7832-9b9e-298a04555f1f`）验证公众号只读判定、`xiaohongshu/pgy/get_note_components` 写保护保持及小红书分享文案 `--dry-run`，同一已安装包在本机回环桩验证 `wechat_mp/v2/fetch_article_detail` 临时 `fetch_failed` 400 重试恢复、支持群邀请链接脱敏与小红书纯 URL 线上传输（0 付费业务调用）。Claude Code 与 WorkBuddy 按规则未实测；macOS 待验。

## 4.5.0

2026-12-05

- 接入 Tikin 两层动态能力与参数目录（`https://tikin.net/catalog/index.json` + 按平台懒加载 `platforms/<platform>.json`）及实时计费接口 `https://console.tikin.net/api/pricing`，支持 `ETag` / `If-None-Match`（`304` 零字节命中）、`spec_sha256` 分片完整性校验与原子缓存写入（沿用操作系统默认目录权限），离线或无外网环境自动静默降级至本地缓存或随包内置的两层 `catalog/`（23 个平台、1,029 个接口），并移除旧版 5.2 MB 冻结 `openapi.json` 及历史差异清单。
- 共享请求入口 `tikin-config request` 新增调用前本地参数校验（覆盖 `none` / `query` / `object` / `query+object` / `array` / `string?` 五种 `body_mode`、必填参数、基础类型与枚举值，失败时在创建任务目录与发出业务请求前返回 `status: "invalid_parameters"`、`sent: false` 并对敏感字段脱敏，在线目录可用时同时拦截未启用的未知路径）以及 `--record` 同任务 `catalog_snapshot` 复用（分页与状态查询零额外元数据网络请求）。
- 端点检索 CLI `tikin-find-endpoint` 升级至动态两层目录，新增 `--platforms`、`--offline`、`--json`、`--cache-dir` 参数，搜索仅读轻量索引、`--describe <path>` 仅懒加载单平台分片并叠加实时价格；新增维护脚本 `scripts/sync-fallback-catalog.py` 与整合指南 `catalog-guide.md`。
- 17 个 Skill 文档与示例统一对齐 `/api/v1/*` 的 `POST` + JSON body 规范，继续兼容 4.4.0 `GET` + `query` 写法；`tikin-setup` 升至 `4.5.0`，`tikin-rest-api` 升至 `4.4.0`，`tikin-endpoint-discovery` 升至 `3.4.0`，其余 14 个平台/任务 Skill 升至 `4.3.0`。
- Windows 原生 154 项自动化行为测试（0 跳过）、68 项 `validate-skills.sh` 结构校验与 17 项官方/工作区 Schema 校验全部通过；Codex `0.172.0` 在隔离 `CODEX_HOME` 原生安装 `4.5.0`（17 Skill、`status: "verified"`）并在 `workspace-write`（`unelevated`）沙箱完成离线兜底、调用前 `invalid_parameters`（缺失必填与枚举拦截）、实网 `https://tikin.net/catalog`（`live_200`→`ETag` `live_304`）、实网 `https://console.tikin.net/api/pricing`（1,029 模型）、单平台分片懒加载（`linkedin.json` `live_200`→`live_304`，其余 22 平台未缓存）、`--dry-run` 统一 `POST` 与 4.4.0 `GET`+`query` 兼容校验及空缓存不可达静默降级验证；同一已安装 `4.5.0` 包另在本机 Windows 运行时通过本机回环桩验证 `--record` `task_snapshot` 分页复用（第 2 页 0 元数据网络请求）与 4.4.0 `GET`+`query`→`POST` 线上传输（注：隔离 `unelevated` 限制令牌拒绝既有 `private_platform.py` 的 `SetFileSecurityW`，真实 `~/.codex` 使用 `elevated` 沙箱，未修改真实配置且 0 付费业务调用）。Claude Code 与 WorkBuddy 按本批确认/规则免实测；macOS 待验。

## 4.4.0

2026-12-04

- 共享请求传输层对全部 `/api/v1/*` 数据接口统一采用 `POST` + `Content-Type: application/json` 线上传输，兼容原有 `method: "GET"` + `query`、无体 `POST` 与直接 `POST` + `body` 请求文件格式；省略 `body` 时自动将 `query` 编码为 JSON 对象体（无参发送 `{}`），余额查询与在线验 Key 使用的 `GET /api/usage/token/` 保持 `GET`（并正确识别布尔 `code: true` 成功响应）。
- 目录只读端点与异步查询（`youtube/web_v2/get_video_captions_result`、`linkedin/web_v2/async/get_task_status` / `get_task_result`）在直接以 `method: "POST"` + `body` 调用时，继续保留 `side_effects: false` 只读重试安全与异步轮询校验；响应请求 ID 提取同步支持 `X-Request-Id` 与 `X-Oneapi-Request-Id`，并补齐抖音 Cookie 字符串请求体脱敏路径。
- `tikin-setup` 升至 `4.4.0`，`tikin-rest-api` 升至 `4.3.0`，`tikin-endpoint-discovery` 升至 `3.3.0`，其余 14 个平台/任务 Skill 保持 `4.2.3`。
- Windows 原生 150 项自动化行为测试、68 项结构校验与 17 项官方/工作区 Schema 校验全部通过；Codex 0.172.0 在隔离 `CODEX_HOME` 原生安装与默认 `workspace-write` 沙箱中完成 17 个 Skill 发现、端点详情、`POST` 线上传输和 `/api/usage/token/` 回环闭环验证，并完成 `https://console.tikin.net` 线上 CLI 联调。macOS 待验。

## 4.3.2 — 2026-12-02

- Tikin 明确提示重试且本次未扣费的 HTTP 400，对可安全重放的读取沿用三次尝试、退避、完整 `Retry-After` 和总预算。参数校验错误和可能产生副作用的请求遇到这类响应时直接结束。
- 本地错误报告记录实际 HTTP 400、服务端请求 ID（如有）及尝试次数。
- Windows 原生 146 项自动化测试通过。Codex 0.172.0 在默认沙箱中使用临时本地市场安装的 4.3.2，验证了合成小红书请求的重试恢复、三次耗尽和错误报告回读。macOS 待验。

## 4.3.1 — 2026-11-20

- 失败回复明确标识 aihub-tikin，简短说明影响、原因及下一步，最多提供一个“查看错误详情”链接；完整证据继续在本地保存，恢复成功不重复展示历史错误。
- 共享请求层补齐断连、截断响应及明确的暂时性 JSON 业务错误重试，沿用最多三次尝试、完整 Retry-After 和总时间预算；鉴权、权限、余额、参数和终止任务错误不重试。
- 提交结果不明保留原记录并先核对已有任务；报告保存失败不丢弃业务结果，详情回退到真实存在的记录，不为修复报告重复提交业务。
- Windows 原生 77 项定向回归通过，最后调整后的 62 项相关复测通过；Codex 0.170.0 完成 17 个开发源 Skill 加载、九个合成场景反馈及私有证据读取。macOS 待验，本批 WorkBuddy 按用户决定跳过；未重新安装现用 Plugin 或调用线上业务。

## 4.3.0 — 2026-11-19

- 配置项和来源选择统一保留草稿。独立有效项可部分成功；全局保存使用用户本地协调目录，不依赖项目可写。
- 统一底部保存，保留失败草稿并核对不确定结果；保存保留无关字段和并发修改。
- Windows 配置保存回归；macOS 待验，本批 WorkBuddy 免实测。

## 4.2.0 — 2026-11-16

- 配置中心接入共用逐项表单与 2.1.0 核心，支持准确文件来源、单项／组合保存和多文件事务。
- 顶部“配置文件位置”默认收起，完整全局／当前项目目录与业务字段共用草稿、底部保存和恢复默认；settings.json 跟随全局根，工作目录和产物不变。
- 目录选择保存在默认位置，先解析后加载；自定义全局根退出旧业务全局来源及普通 Skill 回退。同次业务编辑写新根，仅保存明确修改项，不复制、搬迁或删除旧文件。
- 保存复核当前和候选新根的修订并回读真实来源；全部随包 Skill 升为 4.2.0，endpoint-discovery 升为 3.2.0。

## 4.1.0 — 2026-11-14

- 各随包 Skill 增加八种纯配置/设置短语的快捷分支，直接打开本 Plugin 的统一配置中心，保留实际项目、调用方和身份。
- 复用原启动入口的归属检查、探活和失效重启，直接返回有效链接与实际余期；纯页面请求跳过业务预检、更新联网和默认 Skill 提醒，不调用业务服务。
- Windows 原生 Codex 0.169.0 默认沙箱通过开发源 17 个 Skill 的实际快捷调用、授权 HTTP 访问及停止检查；定向脚本验证复用、重启、隔离和实际余期。未重新安装完整 Plugin 或调用线上业务；WorkBuddy 用户确认本次跳过，macOS 待验。

## 4.0.2 — 2026-11-14

- `tikin-setup` 4.0.2 直接使用本套件配置中心填写、更换和修复接口密钥，移除对已退役 Setup AIHub 的调用及任务续接要求。
- 清理缺配置提示、Hermes 与安装说明中的已退出入口，保存后继续通过原加载器复查；其他 16 个 Skill 版本保持。
- 共用文件操作模块从市场 `ui-common/private_platform.py` 分发，完整套件可独立运行；用户既有配置与任务数据保留。
- Windows 原生 Codex 0.169.0 默认沙箱通过开发源配置检查、页面 HTTP 预览／保存、原加载器无值回读、停止和清理；配置回归 33/33、独立分发 3/3、版本 1/1、共享配置保存 22/22 通过。原生重新安装／发现、浏览器交互、线上业务及 macOS 未验；WorkBuddy 本次按用户决定跳过。

## 4.0.1 — 2026-11-08

- 修复首次保存配置因缺少 Git 忽略规则而中断：保存时自动补齐当前文件、临时文件和私有恢复目录的必要规则并核验，保留既有规则；浏览和预览不写入。
- 配置项标题下显示实际字段名，例如 TIKIN_API_KEY、AIHUB_API_KEY 或 routing.default；密钥值继续脱敏。
- 已跟踪的配置继续拒绝覆盖，不自动移出 Git 索引；权限失败保留草稿，恢复后可重试。
- Windows 18 项集成回归、分发/版本/生命周期检查、Codex 0.166.0 默认沙箱下两套正式配置入口的 HTTP 保存与原加载器回读通过；独立浏览器验证保存、字段名和 390×844 布局。本次 WorkBuddy 按用户要求免验，macOS 待验；未重新安装或调用线上业务。

## 4.0.0 — 2026-11-08

- 新增项目 `.env.local.tikin-social`、`.env.tikin-social`，17 个 Skill 共用；依次优先于普通 `.env.local`、`.env`。
- 不兼容变更：不再读取项目 `.env.<skill-name>` 与 Plugin 全局根 `.env.<skill-name>`，来源列表及修复/删除目标同步退出。仅在这些位置有值的用户须重新配置受支持位置；不自动读取旧文件进行迁移，也不移动或删除它们。
- 保留 Skill 子目录 `.env.local` / `.env`、Plugin 全局共享文件、普通 Skill 全局 `.env` 回退和普通项目文件。
- 配置页默认项目保存到 local Plugin 文件；来源、共享影响、遮蔽、保存与清除回退均由原加载器校验。普通 Plugin 文件仍可修复已有 Secret。
- 16 个 Skill 升至 4.0.0，接口发现按独立版本线升至 3.0.0。
- Windows Codex CLI 0.166.0 默认 workspace-write 沙箱通过开发源显式加载、真实配置入口及页面 HTTP 闭环；Setup 委托、任务绑定和仅配置回读通过。独立浏览器验证两套业务页桌面及 390×844 布局。按用户本批次决定，WorkBuddy 免验；macOS 待验。未重新安装、验证隐式触发或调用线上业务。


## 3.2.0 — 2026-11-07

- 配置中心升级为“当前生效配置 + 逐项来源 + 分层编辑”，明确显示项目覆盖、全局继承和进程环境来源。
- 可选择实际参与加载的文件；保存及移除覆盖前，用原加载器预览回退结果。仅提交选定文件，保留未知配置、其他草稿及失败输入。
- 检查修订号并拒绝过期保存；私密值默认脱敏，按需查看沿用会话鉴权。真实配置优先级、caller 隔离及全局开关保持一致。
- 共享配置入口覆盖全部 17 个 Skill：16 个升至 3.2.0，接口发现升至 2.2.0。平台路由与提醒仍由独立 settings.json 保存。
- 本版已在 Windows 原生通过 Codex CLI 0.166.0 的开发源显式调用、两套随包服务启动、HTTP 配置预览/保存、原加载器回读和停止检查；独立浏览器完成桌面与 390×844 窄屏验证。71 项定向回归通过。按本次用户决定，WorkBuddy 不作为验收要求；macOS 待验。未替换现用 Plugin 安装，未验证原生重新安装、隐式触发、线上鉴权或付费业务。

## 3.1.1 — 2026-11-07

- 修复 Markdown 预览：使用锁定的解析器显示富文本与文档相对附图，支持外置文档、中文及空格路径。
- 附图沿用鉴权与文档归属，拒绝远程、越界、SVG、伪装格式及超限文件；文件变化后旧资源失效，不增加产物计数。复制和下载保留原文。
- 启动时按锁文件恢复缺失的解析依赖。 Tikin Setup 声明的 Python 下限调整为 3.10，实际锁定运行时仍为 3.13.3。
- 共享产物入口覆盖全部 17 个 Skill：16 个升至 3.1.1，接口发现升至 2.1.1。
- 本版在 Windows 通过 Codex 0.166.0 的开发源显式调用、两套服务的启动/资源/下载检查，以及独立浏览器的图片显示与手机视口检查。原业务文档 29 张图片全部显示，真实文件保持不变。按本次用户决定，WorkBuddy 不要求实测；macOS 待验。未复测原生安装发现、隐式触发或线上业务；Codex 子会话自身的浏览器控制受限，独立浏览器结果另行记录。

## 3.1.0 — 2026-11-07

- Add a native Hermes Plugin entry registering the existing 17 Skills with shared request, setup and offline discovery resources.
- Resolve the active Hermes Profile and SOUL.md for default-Skill reminders; preserve existing hosts and business configuration.
- Bump the 16 request-using Skills to 3.1.0 and endpoint discovery to 2.1.0; document complete-package installation and native updates.
- Accept Hermes in the shared configuration/artifact launcher and task metadata; require explicit host identity when multiple host session environments coexist.
- Remove a bundled OpenAPI example that sends credentials to an unconfigured placeholder host; retain every API contract, frozen source hash and separate distributed-document provenance. Hermes install scanning remains enabled.
- 本版已通过 Windows 原生 Codex、WorkBuddy、Hermes 的入口加载与本机合成配置流程；Hermes 另验证 Profile 隔离及任务身份。未调用付费业务，未验证真实线上鉴权；macOS 本轮待验，Claude Code 保持兼容但未实测。历史结果仅覆盖所列版本。

## 3.0.0

2026-11-06

- Add a self-contained configuration center with a fixed save bar and API Key acquisition guidance. Business configuration uses this page and local files; its Secret Book entrypoints are retired without moving existing settings.
- Record each new task in `task-info.json`, including reliable conversation/Agent identity, participants, final outputs and delivery status. Keep named run directories under `data/tikin-social/`; old tasks are not indexed or migrated.
- Add task, conversation and file views, current Git branch, folder drill-down and up to three previews of different file formats. Images and videos show covers; other formats show content summaries.
- Register complete responses and Agent-authored reports, preserving request recovery and preventing duplicate submissions. Repair native Windows test and private-file handling.
- The 16 business Skills are 3.0.0; offline endpoint discovery is 2.0.0 because its configuration entrypoint changed. Setup delegation requires Setup AIHub 4.0.0 for Tikin 3.x.
- Native Windows regression and Codex/WorkBuddy acceptance are recorded in the README. macOS and live service calls remain unverified for this release.

## 2.0.2

2026-11-06

- 默认设置首项固定为“设为默认 (推荐)”。用户选择后直接设置，完成后展示回读到的完整规则、文件位置和影响范围，不再二次确认。
- 保留文件变化检查、已有规则去重、同一实体文件合并编辑及跨轮恢复；未答复不写配置。
- Windows 默认规则、分发与版本定向回归 13 项通过；Codex 隔离文件的菜单、写入、恢复与完整展示通过，原生安装及真实全局加载未验证。Claude Code 额度 403、WorkBuddy 输入与发送受阻，macOS 待验；按用户明确要求发布，保留上述待验项。
- Windows 完整行为套件未通过并达到 300 秒上限；代理测试依赖和轮询断言问题在基线复现，其他执行安全用例仍待定位。补充本机已有 OpenSSL 的测试进程路径后，代理双流代表用例通过。

## 2.0.1 — 2026-11-04

- Require Setup AIHub / setup-api-key 3.0.0 or newer when a missing API Key opens the local configuration page. Setup 2.3.0 rejects Tikin 2.x.
- Correct the shared runtime hint and credential handoff instructions; update the 16 affected Skills to 2.0.1. Offline endpoint discovery stays 1.6.0.
- All 119 automated tests pass on macOS. Native Codex 0.166.0 passes configuration and browser recovery with Setup 3.0.0. WorkBuddy 5.9.3 installs, loads and opens the page, but its safe-delete guard blocks the save preview; Claude Code 2.1.318 is blocked by quota 403. This release retains both pending host checks; native Windows and live service calls remain unverified.

## 2.0.0 — 2026-11-03

- Change the default request-record parent to `data/tikin-social/` and name each new run `<YYYYMMDDHHmmss>-<task-summary>-run-<8 lowercase hexadecimal characters>` using local time.
- Require an Agent-supplied `--task-name` for new API runs. Normalize Chinese/English summaries, limit them to 32 characters and reserve directories exclusively so random collisions cannot mix task histories. Existing `--record` calls keep their saved path; dry runs create no directory and need no name.
- Document successful request records as well as error reports, and distinguish client observations from unknown upstream behavior, omitted content and interrupted writes.
- Upgrade the 16 request-using Skills to 2.0.0 for the new required input; offline endpoint discovery remains 1.6.0. Native host acceptance is partial and Windows acceptance is pending.
- Include the previously unpublished 1.5.0/1.6.0 changes below: complete-suite identity, frozen catalogs, durable caption/LinkedIn workflows, regression budgets and same-proxy download continuation. Live service availability and real business calls remain unverified.
- macOS validation: 119 behavior tests, 68 structural checks and 17 official Skill schemas pass. Codex loads the native test Plugin and reuses its named record, but default-sandbox loopback HTTP is blocked. Claude Code is blocked by quota 403; WorkBuddy's unrelated unsent draft is preserved.

## 1.6.0

Development candidate; not published.

- Add the frozen second-batch catalog (1029 operations), explicit cohort identities, snapshot prices, and per-platform construction guidance.
- Extend the shared durable task workflow to LinkedIn creation, free status/results, one-second query limits, failed records and continuation without replay.
- Protect additional raw Ads Cookie and proxy credential echoes while retaining usable signed media URLs.
- Add `tikin-config download` for existing YouTube V3 results: original request/proxy binding, exit/expiry checks, complete stream transfers and safe partial-file continuation without another metadata request.
- All 17 Skill behavior versions are 1.6.0; live service, credentials/proxy and native host acceptance remain pending. No second-batch release is claimed.

## 1.5.0

Development candidate; not published.

- Preserve explicit JSON null separately from an omitted body, with distinct regression approval and legacy ambiguous-submission protection.
- Refresh the frozen first-batch public response schema to v2; the 919 operation set and request contracts are unchanged.

- Candidate: shared request execution protects side-effecting GETs and unknown operations,
  persists full server cooldowns, and projects safe errors without damaging signed business URLs.
- Opt-in regression uses the same request entry with an existing shared approval/ledger,
  live service binding proof and a durable reservation before every business send.
- Controlled CLI/process tests cover budget exhaustion, concurrency and interrupted recovery.
  Real API, service publication and host acceptance remain pending.
- Import the coordinator-frozen first-batch index (919 operations) and public schema;
  offline discovery exposes full contracts, 13 method migrations, 76 request changes
  and all 110 selected retirement records without enabling second-batch routes.
- Caption creation/query states and bounded polling persist in the shared execution
  record; known creation is reused, and raw Cookie string inputs remain private.
- Setup Skill is 1.5.0; the other 16 Skills are 1.4.0.

- Candidate: complete Plugin and whole-suite Skills-only distributions share a generated
  version/content identity; `tikin-config status` detects missing or modified suite files.
- Installation and update instructions pin a complete release, preserve local changes,
  account configuration and shared copies, and require fresh-session source verification.
- The installation-only checkpoint retained the accepted endpoint index; the 1.5.0
  candidate includes the first-batch catalog described above. macOS public CLI/distribution tests are passing;
  native host migration acceptance and publication remain pending. Windows is not yet tested.

## 1.4.0 — 2026-11-03

十七个 Skill 的凭证入口接入 Setup 2.3.0 本机网页。支持 Key 与服务地址关联确认，保留真实 caller、作用域及原业务提交状态；共享运行环境可恢复 uv 0.12 的损坏默认目录。全部 Skill 为 1.4.0。

macOS 合成脚本、网页与 Codex 0.166.0 的业务缺 Key / 保存 / 跨轮恢复通过；Claude Code 2.1.317 被额度不足阻断，WorkBuddy 被辅助功能权限阻断，Windows 原生待验。完整范围见 README；未使用真实业务 Key 或计费请求做本轮验证。

## 1.3.1 — 2026-10-27

- 分发校验分别检查 Plugin、Skill 自有运行时与市场目录版本，取消跨对象同号要求；17 个 Skill 保持 1.3.0，业务行为不变。
- 三宿主清单与市场条目同步到 Plugin 1.3.1；更新发布说明中的版本组合。

## 1.3.0 — 2026-10-09

- 17 个 Skill 共用原生 JSON 请求 helper；首错生成本地 Markdown、诊断与公开草稿，跨轮追加并提供完整绝对路径链接。
- 捕获实际请求/响应、可观察耗时与错误来源；凭证和签名脱敏，重复失败任务去重，模糊写入保护跨查询保留。
- 端点搜索复用 Windows/POSIX 运行时引导；业务返回保留完整列表、媒体 URL 和分页游标。
- 验证范围：Windows 原生新增错误报告测试 8 项通过；全量测试保留 4 项既有 POSIX 文件权限位断言失败，已在 1.2.1 基线复现。WorkBuddy 5.7.6 界面验收尚未完成，Claude Code/Codex 本版仅做结构与说明检查。

## 1.2.1 — 2026-10-08

- `tikin-setup` 及配置缺项提示改用 Setup AIHub 2.0.0 的 `setup-api-key` Skill；Plugin 安装名和业务配置位置保持兼容。

## 1.2.0 — 2026-10-08

- 将既有密钥的自然语言配置请求优先交给 Setup；远端 Key 创建说明按明确任务读取，避免与本机配置流程冲突。

- 配置 helper 支持 Windows `Scripts/python.exe`、含中文/空格路径与锁文件环境恢复。
- Windows 的配置子进程使用等待/转发退出码，避免 POSIX 风格进程替换在本机出现崩溃。
- 新增通过真实加载器计算的只读删除投影，支持真实 caller、共享模式及关闭全局读取。
- 凭证分支衔接 Setup AIHub 与最小回退，不执行路由初始化或完整 setup；其他业务的 Windows 适配另行验证。
- Codex 默认 Windows 沙箱、WorkBuddy 本机配置闭环及 Secret Book 真实表联调通过；Claude Code 安装、发现和自然触发通过，配置闭环未实测。

All notable changes to the tikin plugin are documented here.

## Unreleased

## 1.1.0

- Check the current Agent's applicable global/project instructions once per Plugin per session, with explicit task-to-Skill mappings for Codex, Claude Code and WorkBuddy.
- Offer set-as-default, skip-once or stop-reminding without blocking the original task. Rule writes require the user's approval of the exact text and target; existing equivalent rules, overrides and shared files are reviewed before editing.
- Add the offline `default-skills` helper and per-Agent/configuration-directory preferences in the Plugin's `settings.json`. Preserve other settings and routing, support re-enabling, and skip the workflow when global configuration is disabled.
- Keep business APIs, credentials and runtime support unchanged. File checks do not establish actual host-session loading.

## 1.0.0

- Moved the Plugin to `cookaihq/aihub-marketplace/tikin-social`, mirrored at
  `cnb.cool/zhidateam/tannt/aihub-marketplace`. The Plugin identity is now `tikin-social`;
  all 17 `tikin-*` Skill names and `TIKIN_*` API configuration fields are unchanged.
- Added a WorkBuddy Plugin manifest and native marketplace installation guidance. Native
  Windows execution is not yet supported by the POSIX helpers; marketplace visibility does
  not establish runtime compatibility.
- Configuration now uses `~/.config/tikin-social/`: current Skill overrides, Plugin shared
  files, then the current Skill’s `~/.config/<skill-name>/.env` fallback. Added per-call
  global disabling, exact field-source inspection, and read-only diagnostics. Old
  `~/.config/tikin/` or XDG locations are not read or migrated automatically.
- Updated both Python runtime versions and all Skill descriptions to 1.0.0. Installation,
  update and optional migration instructions now reference the new marketplace.

## 0.3.0

- Added per-Skill project configuration: process environment → `.env.<skill-name>` →
  `.env.local` → `.env` → the existing tikin home configuration. Values resolve independently,
  empty values fall through, and project files are read only in the invocation directory.
- Replaced shell sourcing in all operational Skills with the bundled `tikin-config --skill
  <name> run -- <command>` helper. Dotenv files contain literal values; credentials are passed
  to the child command without being printed. API workflows use the existing `tikin-setup`
  uv runtime, with no new Python dependencies.
- `status` and `validate` now use the same selected Skill configuration as API commands.
  Existing home fallback, routing preferences, and authentication behavior remain available.

## 0.2.1

- Gave every documented `curl` call an explicit time limit: `--max-time 30` for JSON reads and
  `--max-time 300` for media downloads. A call with no limit can hang a whole task.
- Added a **Reliability** section to `tikin-rest-api` as the single source of truth for timeouts,
  failure classification, retry budget, and pagination budgets. The other 16 skills reference it
  instead of restating their own numbers.
- Defined the retry policy concretely: 3 attempts in total with a 1s then 2s backoff for transient
  failures (429, 5xx, timeouts, connection errors), honouring `Retry-After` on a 429; 401, 403,
  404, and 422 are never retried.
- Replaced the qualitative "cap it" pagination guidance with quantified budgets. With no user
  target, the default is 50 pages or 5,000 items, plus tighter per-skill defaults where the task
  warrants them. A budget-capped pull is now reported as `budget exhausted` — how much was
  fetched, whether more remains, and the cursor to resume from — instead of being presented as
  complete.
- `tikin-config` now retries transient key-validation failures on that same schedule and logs each
  retry without the key; 401 and 403 still fail immediately. Its `validate --timeout` default is
  30s, matching the `--max-time 30` that **Reliability** mandates for JSON calls against `$BASE`;
  the previous 10s cap classified slow-but-healthy responses as transient failures.
- Pinned the runtime for both bundled Python CLIs. `tikin-setup` and `tikin-endpoint-discovery`
  each carry a `pyproject.toml`, `uv.lock` and `.python-version` (3.13), run from their own
  `.venv`, and re-exec themselves onto that interpreter (rebuilding it from the lockfile with
  `uv sync --no-dev` when missing) instead of using whatever `python3` the PATH resolves to.
  Documented invocations now use `uv run --project <this-skill-dir>`; uv >= 0.8 is required.
  The README now states this per skill instead of claiming the whole plugin needs only `curl`
  and `python3`.
- `tests/test_tikin_config.py` launches `tikin-config` on that prebuilt `.venv` interpreter rather
  than on `sys.executable`, so the suite no longer triggers the script's own bootstrap mid-test.
  Without a prebuilt runtime it builds one via `uv sync --no-dev`, and on a machine with no uv at
  all it skips with the exact build command instead of failing every test.
- Removed the inline `python3 -c` URL-encoding helper from `tikin-social-media-downloader` in
  favour of curl's own `-G --data-urlencode`.

## 0.2.0

- Added a native Codex plugin manifest and Codex marketplace catalog alongside the Claude Code
  plugin distribution.
- Standardized all 17 skill identifiers and directory names under the `tikin-*` namespace, with
  `tikin-setup` as the installation, authentication, routing-configuration, and update entry point.
- Moved the dotenv fallback to `~/.config/tikin/.env` and added non-secret behavior settings at
  `~/.config/tikin/settings.json`.
- Added all-platform and per-platform `auto` or `confirm` routing. Fresh installs default to
  automatic tikin routing for every supported platform; confirmation is once per user task.
- Required supported social-media URLs to go through the corresponding tikin skill instead of
  being fetched directly from the source platform with a generic HTTP client.
- Added a non-blocking update check on the first tikin use in each agent session. Updates preserve
  user configuration, do not interrupt the current task, and take effect in the next session.
- Added browser-assisted API-key setup with user-controlled login and a safe local-input fallback.

## 0.1.0

Initial release.

- **Cross-agent by design:** skills follow the [Agent Skills](https://agentskills.io) open
  standard and work in Claude Code, Codex, and other skills-compatible agents. Install via
  `npx skills add`, the Claude Code plugin marketplace, or manual copy.
- 17 foundation, platform, and task skills, including a bundled endpoint-search CLI over more
  than 1,000 endpoints.
- Single REST path against `https://console.tikin.net` with a tikin API key; per-call prepaid
  billing; balance/usage via `GET /api/usage/token/`.
- Bundled endpoint index covering 1,000+ endpoints across the supported platforms.
