## Tikin Social 5.1.0

本版的离线目录覆盖 23 个平台、1,043 个接口。新增的 25 个接口涵盖哔哩哔哩番剧和游戏、抖音播放量、Threads 帖子搜索与详情、Reddit 发现与卡片、微博视频及评论、Instagram 媒体 ID 转换。可以先请 Agent 离线比较费用。

> 我有 23 个不同的抖音作品 ID。请按随包目录比较单查和批量查播放量的费用，给出调用次数。请先不发送请求。

单查每次 $0.001。一次批量请求最多查询 20 个作品，每次 $0.02。20 个一组再单查 3 个，共 4 次请求，预计 $0.023。全部单查也要 $0.023，但需要 23 次请求。批量返回不完整时仍可能按整次计费。播放量不可用时，不能把它当成零参与统计。

> 请按原始输入顺序核对这批已返回的结果，列出成功、重复、明确失败、缺失和无法对应的项目。保留成功结果，只估算必要补查的费用，先不要重试。

需要按时间筛选、精确匹配或翻页时可用 Threads V2，每页 $0.004。先核对每个接口的游标和响应字段。Reddit 的帖子与评论使用不同的 ID 前缀，每批最多 30 条，同类去重后分别查询。

Windows 原生 Codex 已通过隔离安装和离线试跑。macOS 尚待实机验收。

## 从 4.x 升级

5.0.0 调整了静态价格和 12 个旧接口。升级会保留 API Key、路由设置、历史记录和安装方式。首次使用可以直接把下面这段话发给 Agent。

> 请检查当前会话加载的 Tikin Social 版本，离线查找 Instagram V2 账号信息接口 `fetch_user_about_info`，告诉我需要提供哪个字段和每次的目录单价。只做本地检查，不调用业务接口。

Instagram V2 账号信息按次计 $0.002，`username` 和 `user_id` 只填一个。旧版评论回复优先评估 V2（$0.002），如需使用 V3（$0.008）要重新核对媒体 ID 和分页方式。TikTok 的综合、用户、视频搜索改用 App V3。12 个下线接口不会自动转发，其中 5 个暂无等价替代。可让 Agent 先检查旧任务。

> 请对照当前目录检查这份旧请求，列出失效接口、替代方案、分页变化和预计费用，保留原任务记录，不要实际发送。

**星图筛选有变。** 达人搜索的 `price_type=2` 现指植入视频，原先表示 21～60 秒。定制视频用 `71`。旧时长选项已取消，按价格范围筛选时须明确新类型。

星图高级达人搜索与主页视频列表暂未通过可用性验证。只需基础搜索或近期作品时，可以请 Agent 先比较另外两个接口的筛选条件、覆盖范围和单价。

> 先离线比较星图基础达人搜索和高级搜索，再检查近期作品列表能否覆盖我需要的时间范围。不要直接重放旧请求。

目录价格按请求次数估算。小红书 Web V3 笔记与 LinkedIn 个人资料即使返回 200，也可能已经计费却没有取得内容。请提供完整的新分享链接或公开主页地址，补查前先核对链接和账单。网络中断等结果不明时也要先核对账单。旧版价格缓存不会覆盖当前静态售价。

Windows 原生 Codex CLI 0.178.0 已通过隔离安装、离线检索与合成请求验收。macOS 待验。此次客户端验收未发起真实业务请求。

## 4.5.3 修复未填写字段切换项目保存位置被阻断（`skill_ui` `3.0.2`）

- **空字段直接切换项目／全局保存位置**：共用配置核心升级至 `skill_ui` `3.0.2`，修复未填写 `TIKIN_API_KEY` 时点击左侧“项目”卡片误报“保存后仍无法使用所选位置，请检查覆盖来源。”且无法展开文件详情的问题；支持先选“项目”位置再填写并保存至 `.env.local.tikin-social`，点击不可写文件仅查看详情，清空输入不会残留僵尸切换意图，后端 `ScopePlanner` `blocked` 报错按空值、低层回退与高层覆盖精确归因。
- **内置 Skill 版本**：仅 `tikin-setup` 升至 `4.5.3`（同步 `catalog.py` User-Agent 与 `distribution.json`），其余 16 个内置 Skill 版本保持不变。Windows 原生全量测试、真机浏览器交互与隔离 Codex 验收通过；macOS 待验。

## 4.5.2 共用 UI 升级与受限环境引导加固

- **共用 UI 升级至 `skill_ui` `3.0.1` 与边界加固**：同步 `ui-common` 产物目录边界收紧（拒绝空/相对 `project_root`、`../`/符号链接逃逸与未校验外部登记）、`allow_empty` 字段白名单、非安全 HTTP 来源保存回退、POST 路由体排空与锁作用域写入。
- **无 `uv` 沙箱 `.venv` 复用**：`tikin-setup/scripts/_runtime_bootstrap.py` 支持在受限环境中直接复用已就绪的锁文件固定 `.venv`；仅 `tikin-setup` 升至 `4.5.2`，其余 16 个内置 Skill 保持 `4.5.1` 版本不变。Windows 原生全量测试与隔离 Codex 验收通过；macOS 待验。

## 4.5.1 临时 400 重试适配与小红书·公众号调用优化

- **新旧可重试未扣费 HTTP 400 兼容与脱敏**：`tikin-config request` 现同时识别新版 `error.code == "fetch_failed"`（或 `error.retryable: true` 且 `charged` 非 `true`）以及旧版未扣费可重试 `HTTP 400`，对已验证只读接口自动执行有限退避重试；参数错误（`invalid_request` 等）与已扣费 `400` 保持立即停止，并持续过滤外部支持群邀请链接。
- **发送前轻量参数规范化**：对 `/api/v1/*` JSON 对象体自动从混有中文分享文案的 `share_text` / `share_url` / `url` 提取纯净 URL，并在存在其他非空字段时自动省略空字符串可选定位键（如 `"note_id": ""`）。
- **微信公众号只读白名单与调用指引**：11 个已验证只读的 `wechat_mp/v2/fetch_*` 接口现标为只读查询（`side_effects: false`），可使用有界自动重试；微信公众号文章详情建议优先选用 `wechat_mp/v2/fetch_article_detail_h5`，小红书短链支持图文/视频详情端点回退。

Windows 原生 159 项自动化行为测试（0 跳过）、结构/清单校验与 17 项官方/工作区 Schema 校验全部通过；Codex `0.172.0` 在隔离 `CODEX_HOME` 原生安装 `4.5.1`（17 Skill、`status: "verified"`）并完成 `workspace-write` 离线沙箱与本机回环桩验证（`fetch_failed` 400 重试恢复、外部支持群链接脱敏、小红书分享文案清洗与公众号只读白名单，0 付费业务调用）。Claude Code / WorkBuddy 按规则未实测；macOS 待验。

## 4.5.0 动态能力与参数目录及调用前参数校验

以下记载 4.5.0 当时采用的双层目录和价格刷新机制。5.0.0 的静态定价与迁移方式见本文开头。

- **调用前本地参数校验**：`tikin-config request` 在创建任务目录和发出业务请求前，按目录契约校验五种 `body_mode`（`none` / `query` / `object` / `query+object` / `array` / `string?`）、必填项、基础类型与枚举值；参数不合法时本地返回 `status: "invalid_parameters"`（`sent: false`），不发送付费请求且对敏感字段脱敏。在线目录可用时同时拦截未启用的未知 `/api/v1/*` 路径。
- **同任务分页快照复用**：首次任务调用将当前目录快照（`catalog_snapshot`）写入 `run.json`，后续带 `--record` 的分页、状态查询或续跑零额外元数据网络请求，同时继续执行本地参数校验。
- **统一 POST 与兼容**：17 个 Skill 文档与示例统一对齐 `/api/v1/*` 的 `POST` + JSON body 写法，并保持对 4.4.0 `method: "GET"` + `query` 写法的向后兼容；`GET /api/usage/token/` 保持 `GET`。

Windows 原生 154 项自动化行为测试（0 跳过）、68 项结构校验与 17 项官方/工作区 Schema 校验全部通过；Codex `0.172.0` 在隔离 `CODEX_HOME` 原生安装 `4.5.0`（17 Skill、`status: "verified"`）并在 `workspace-write`（`unelevated`）沙箱通过离线兜底、`invalid_parameters` 预拦截、实网 `https://tikin.net/catalog`（`live_200`→`live_304`）与 `https://console.tikin.net/api/pricing`（1,029 模型）刷新、单平台分片懒加载（仅 `linkedin.json`）、`--dry-run` 统一 `POST` 与 4.4.0 `GET`+`query` 兼容校验及空缓存不可达降级验证；同一已安装包另在本机 Windows 运行时通过本机回环桩验证 `--record` `task_snapshot` 分页复用与 4.4.0 `GET`+`query`→`POST` 线上传输（隔离 `unelevated` 限制令牌拒绝既有私有文件 `SetFileSecurityW`，真实 `~/.codex` 未改动，0 付费业务调用）。Claude Code / WorkBuddy 按规则未实测；macOS 待验。

## 4.4.0 统一 POST 传输适配

共享请求工具 `tikin-config request` 现对全部 `/api/v1/*` 数据接口统一使用 `POST` + `Content-Type: application/json` 发送：兼容原有发现目录给出的 `method: "GET"` + `query`、无体 `POST` 以及直接 `POST` + `body` 写法（无 `body` 时自动将 `query` 编码为 JSON 对象体、无参补 `{}`），余额查询与在线校验 `GET /api/usage/token/` 保持 `GET`（支持布尔 `code: true` 响应）。目录只读接口及异步状态查询在直接以 `POST` 调用时继续保留 `side_effects: false` 自动退避重试与轮询身份校验，错误报告同时记录 `X-Request-Id` / `X-Oneapi-Request-Id`。

Windows 原生 150 项自动化测试、68 项结构校验与 17 项官方/工作区 Schema 校验全部通过；Codex 0.172.0 完成隔离原生安装与 `workspace-write` 沙箱本机合成回环闭环，并已通过 `https://console.tikin.net` 线上 CLI 联调。macOS 待验。

## 4.3.2 可重试的 HTTP 400

当 Tikin 的 HTTP 400 响应明确提示重试且本次未扣费时，共享请求工具会对已确认可安全重放的读取自动退避，最多尝试三次。参数校验错误、其他 HTTP 400 和可能产生副作用的请求遇到这类错误时直接结束。重试用尽后，本地报告会显示实际 HTTP 状态、尝试次数和服务端请求 ID（如有）。

Windows 原生 146 项自动化测试通过。Codex 0.172.0 通过原生安装入口加载候选包，在默认沙箱中使用本机合成服务完成重试恢复和耗尽验证。macOS 待验。

## 4.3.1 错误反馈与自动重试

失败回复会点明 aihub-tikin，简短说明任务影响、已确认原因和下一步，最多附一个“查看错误详情”链接。正文不会再被诊断文件的完整路径占满；完整证据继续保存在本机，已有可用内容会先交付。

网络超时、断连及明确的暂时性服务错误由共享请求层有限重试，最多尝试三次，并遵守完整冷却时间和总预算；恢复成功后直接交付结果。鉴权、权限、余额及参数错误直接提示处理，任务创建结果不明先核对已有任务。

Windows 原生脚本回归及 Codex 0.170.0 的 17 个开发源 Skill 加载、九项合成结果答复和私有记录读取已通过。未重新安装现用 Plugin，未调用线上或付费业务；本批用户确认跳过 WorkBuddy，macOS 待验。

## 4.3.0 配置保存

配置项和来源选择统一保留草稿。独立有效项可部分成功；全局保存使用用户本地协调目录，不依赖项目可写。所有配置编辑均在底部点击「保存修改」后写入。失败项会保留草稿；结果待确认时先核对原操作，不直接重复保存。

可以对 Agent 说：“打开配置页面，我要修改设置；保存后请回读实际文件，告诉我哪些项成功、哪些项还需处理。”

本批使用 Windows 原生环境验收配置保存；macOS 待验，WorkBuddy 按本批用户决定免实测。历史版本的业务验收范围继续按下文分别记录，本次不包含付费业务调用。

4.2.0 支持自定义完整全局／当前项目配置目录，并接入共用 UI 核心 2.1.0 的逐项范围与统一保存。打开配置中心，在顶部项目路径旁展开“配置文件位置”，目录与业务修改可一起保存；未修改项不复制，恢复默认不删除自定义根内的文件。settings.json 随全局根切换，工作目录与产物位置保持原样。

Windows 两产品共用 UI 回归 54 项通过；实际 Codex 原生发现与正式配置页离线闭环共 64 项、独立浏览器桌面／键盘／390px 检查通过。macOS 待验，WorkBuddy 按本次用户确认跳过；未调用线上或付费业务。

## 快速打开配置

在 Codex 发送 `$tikin-douyin 配置` 或 `$tikin-douyin 打开设置页面`，可直接取得本 Plugin 统一配置中心的有效链接和实际空闲期限；其余随包 Skill 同样支持。Claude Code 用对应 `/` 入口，WorkBuddy 明确选中该 Skill 后发送相同短语。缺少业务 Key 也能打开，页面保留实际项目、调用方和配置范围；只打开页面不会调用业务接口。

4.1.0 已在 Windows 原生 Codex 0.169.0 默认沙箱通过开发源 17 个 Skill 的实际快捷调用、授权 HTTP 访问和停止检查，保留实际项目、caller 与配置范围。页面复用、失效重启、实例隔离及余期已通过定向脚本；本批未重新安装完整 Plugin 或调用线上业务。WorkBuddy 用户确认本次跳过，macOS 待验。

4.0.2 的凭证配置直接使用本套件自带配置中心，移除已退役 Setup 的转交和续接入口；`tikin-setup` 为 4.0.2。既有业务配置与用户任务数据保留。

本次 Windows 原生 Codex 0.169.0 默认沙箱通过开发源显式加载、配置页面 HTTP 预览／保存、原入口无值回读、停止与合成数据清理。配置回归 33/33、独立分发 3/3、版本 1/1、共享配置保存集成 22/22 通过。本版未验证原生重新安装／发现、浏览器交互或线上业务；WorkBuddy 按本次决定跳过，macOS 待验。

以下为历史 4.0.1 的功能与验收记录。

4.0.1 修复首次保存被 Git 忽略检查拦住的问题：点击保存后自动准备所需保护，填写后即可保存，无需手动添加规则。配置项标题下新增实际字段名，便于对照文件；密钥值仍脱敏显示。

本版通过 Windows 回归、Codex 0.166.0 默认沙箱的正式配置入口保存与回读，以及两套浏览器页面和 390×844 布局检查。本次 WorkBuddy 按用户要求免验；macOS 待验，未重新安装或调用线上业务。

以下为历史 4.0.0 的功能与验收记录。

4.0.0 新增项目 `.env.local.tikin-social`、`.env.tikin-social`，17 个 Skill 共用；依次优先于普通 `.env.local`、`.env`。

本版停止读取两种旧 Skill 后缀路径，保留 Skill 子目录及普通 Skill 全局回退。仅在退出位置保存过 Key 时，请按下方配置说明选择受支持位置；程序不会自动迁移。通过 Setup 委托配置时须使用 Setup AIHub 4.2.0 或更新版本，也可直接打开本 Plugin 自带配置页。

本批 Windows Codex 开发源显式加载、真实配置入口和页面 HTTP 闭环已通过，桌面与 390×844 浏览器检查通过；按用户对本批次的明确决定，WorkBuddy 免验；macOS 待验。本版未重新安装或验证原生发现、隐式触发及线上业务。

以下为历史 3.2.0 的功能与验收记录。

3.2.0 接入新版分层配置中心：查看当前生效值及逐项来源，辨认项目覆盖与全局继承，选择具体文件编辑，并在保存或移除覆盖前预览真实结果。一次只保存选中的文件，其他草稿继续保留。

本版已在 Windows 原生通过 Codex CLI 0.166.0 的开发源显式调用、两套随包服务启动、HTTP 配置预览/保存、原加载器回读和停止检查；独立浏览器完成桌面与 390×844 窄屏验证。71 项定向回归通过。按本次用户决定，WorkBuddy 不作为验收要求；macOS 待验。未替换现用 Plugin 安装，未验证原生重新安装、隐式触发、线上鉴权或付费业务。

以下为历史 3.1.1 的功能与验收记录。

3.1.1 修复 Markdown 产物的图片与富文本预览；共享入口缺少解析依赖时，会按锁文件恢复运行环境。

本版在 Windows 通过 Codex 0.166.0 的开发源显式调用、两套服务的启动/资源/下载检查，以及独立浏览器的图片显示与手机视口检查。原业务文档 29 张图片全部显示，真实文件保持不变。按本次用户决定，WorkBuddy 不要求实测；macOS 待验。未复测原生安装发现、隐式触发或线上业务；Codex 子会话自身的浏览器控制受限，独立浏览器结果另行记录。

以下为历史 3.1.0 的功能与验收记录。

3.1.0 新增 Hermes 原生入口，完整注册 17 个 Skill，共用请求、配置与离线索引；默认规则和提醒识别当前 Hermes Profile。

本版已通过 Windows 原生 Codex、WorkBuddy、Hermes 的入口加载与本机合成配置流程；Hermes 另验证 Profile 隔离及任务身份。未调用付费业务，未验证真实线上鉴权；macOS 本轮待验，Claude Code 保持兼容但未实测。历史结果仅覆盖所列版本。

以下为历史 3.0.0 的功能与验收记录。

3.0.0 自带配置中心、`task-info.json` 和按任务、会话、文件查看的产物页。任务卡采用不同格式的横排预览，图片/视频显示封面；页面显示当前 Git 分支。具名任务继续保存在 `data/tikin-social/`，历史任务不索引或迁移。

3.0.0 Windows 原生已完成本地合成回归、正式页面桌面与手机视口检查，以及 Codex 0.166.0 / WorkBuddy 5.9.3 的原生安装、Skill 发现和代表性运行验收。macOS、真实鉴权与线上业务待验；Claude Code 兼容入口保留，本轮未实测。

历史版本 **2.0.2**：默认设置采用“设为默认 (推荐)”，选择一次后直接设置并展示实际内容。Windows 默认规则、分发与版本定向回归 13 项通过；Codex 已在隔离测试文件中完成菜单、写入、恢复及完整内容展示。Claude Code 因额度 403 受阻，WorkBuddy 的输入与发送未能完成；本版原生安装及真实全局加载、macOS 仍待验，本次按用户明确指令发布，以上待验项继续保留。以下历史验收记录仅覆盖各自所列版本。

2.0.2 的 Windows 完整行为套件未通过并在 300 秒上限停止：代理测试依赖和轮询断言问题已在基线复现；仅在测试进程补充已有 OpenSSL 路径后，代理双流代表用例通过。其余执行安全用例失败仍待定位，定向回归结果不代表全量通过。

tikin Social targets Claude Code, Codex, WorkBuddy and Hermes to retrieve social-media
posts, profiles, comments, search results and trends, download media, and analyze accounts across
TikTok, Douyin, Instagram, YouTube, Twitter/X, Threads, Xiaohongshu and more through
[tikin](https://tikin.net). The `tikin-social` Plugin includes 17 `tikin-*` Skills.

Plugin **5.1.0** ships 17 Skills together. The [changelog](CHANGELOG.md) lists individual versions. All keep the configuration shortcut and existing routing preferences.

A new task needs a short name. Resume by the original record path. The helper rechecks current metadata and keeps pending submissions and cooldowns. Unchanged pagination requires no extra metadata calls. The offline catalog covers 23 platforms and 1,043 operations. A retired request stops locally with migration guidance. Check inputs, pagination and price before a new request.

For the 2.0.0 task-directory update on macOS, 119 automated behavior tests, 68 structural checks
and all 17 official Skill schemas pass. Codex 0.166.0 loads the native test Plugin and
creates/resumes the named local record; its default sandbox blocks loopback HTTP. Claude
Code 2.1.318 selects the existing Opus 5.5 default but quota 403 prevents invocation.
WorkBuddy 5.9.3 retains another task's unsent draft; no independent test window was available.
These are partial host results; successful host HTTP calls and native Windows remain unverified.

Missing API Keys now open this Plugin’s own configuration center. Existing Setup tasks can continue through Setup AIHub 4.0.0 or newer; the business Plugin remains the configuration loader and writer.

For 2.0.1, all 119 automated tests pass on macOS. Codex 0.166.0 passes the native
Setup 3.0.0 missing-Key, browser-save, loader-recheck and conversation-resume flow.
WorkBuddy 5.9.3 installs and loads both Plugins and opens the page, but its safe-delete
guard blocks the save preview. Claude Code 2.1.318 remains blocked by quota 403.
This release retains those two pending host checks; it does not claim complete
acceptance across all three hosts. Native Windows and live service calls remain unverified.

For published 1.4.0 on macOS, all 50 regression tests and synthetic browser configuration pass. Codex 0.166.0 passes native test Plugin installation, tikin-douyin missing-Key invocation, browser save and cross-turn recovery, preserving its default sandbox with per-command approval for the local server. Claude Code 2.1.317 loads the complete Plugins, but account quota (403) blocks invocation. WorkBuddy's native window is blocked by macOS accessibility permissions. These limitations do not constitute host acceptance; native Windows, real Feishu authorization and online business calls remain unverified for this release.

For 1.3.0, synthetic request/report/recovery tests pass on native Windows. WorkBuddy host
acceptance is still incomplete; Claude Code and Codex received structure/document checks only
for this version. These results do not validate real social-data calls or media downloads.
The full native Windows test suite retains four pre-existing failures in configuration tests
that assert POSIX file-mode bits; the same failures reproduce on the 1.2.1 baseline.

## Default Skills and reminders

On the first use of any tikin-social Skill in a session, the Agent checks its active global and project instructions for an equivalent default-Skill preference. Existing equivalent rules need no prompt. Otherwise it offers **Set as default (Recommended) / Skip this time / Do not remind again**, in that order, at most once per Plugin per session, while continuing your original task.

Choosing “Set as default” authorizes the Agent to write the current Agent’s global rules directly, without a second confirmation. After reading the result back, it shows the complete saved rules, actual file and scope. It prioritizes the applicable tikin-social Skills only when you have not chosen another tool. Shared rule files and conflicts are explained before the choice. Saving a rule and verifying that a new host session loads it are reported separately.

“Do not remind again” only saves the reminder choice; it does not install or remove default rules. You can ask:

> Stop reminding me to make tikin-social the default in this Agent.

> Enable tikin-social default-Skill reminders again in this Agent.

The choice is automatically read from `settings.json` in the selected global configuration root (default `~/.config/tikin-social/settings.json`), separately for each Agent type and actual configuration directory. All 17 Skills and future versions share that Plugin preference; aihub-studio is independent. Existing routing and other settings are preserved. This preference does not come from environment variables or `.env` files. Missing preferences mean reminders are enabled; read-only checks create no files. Only an explicit disable/enable request saves a choice. Running without global configuration also skips this check and refuses preference writes.

The check needs no API key or network. Codex, Claude Code, WorkBuddy and Hermes have rule-entry guidance; Hermes uses the active Profile’s SOUL.md and records reminders separately per HERMES_HOME; unknown hosts or failed checks are reported without blocking the task. The configuration helper now selects Windows `Scripts/python.exe` or POSIX `bin/python`. Linux/WSL use their own runtime user directory and do not read Windows preferences. Real host-session loading and non-credential workflows require separate validation.

## Install through your agent

Paste this into your agent:

> Install the complete tikin-social Plugin from the aihub-marketplace repository,
> https://github.com/cookaihq/aihub-marketplace.git, in its tikin-social/ directory.
> Prefer GitHub; if it fails because of a network problem, try
> https://cnb.cool/zhidateam/tannt/aihub-marketplace.git with the same Plugin and version.
> Preserve my existing settings, then verify that this agent can discover and invoke its Skills.

Claude Code and Codex have native Plugin installations. WorkBuddy uses the **套件** market:
**专家·技能·连接器 → 技能 → 套件 → circular ＋ beside the marketplace names**. This opens the
**添加市场** dialog. After adding the repository, click the ＋ on the **tikin-social** card to
install it. Adding the market and installing its Plugin are separate steps.

Hermes installs the complete native Plugin from `https://github.com/cookaihq/aihub-marketplace.git#tikin-social` (same-version CNB fallback: `https://cnb.cool/zhidateam/tannt/aihub-marketplace.git#tikin-social`). Ask your Agent to preserve existing settings, install and enable the package, and verify all 17 Skills in the active Profile. Explicitly load `tikin-social:tikin-endpoint-discovery` for an offline search before reporting a business result. Fixed refs and native updates are described in the [packaged installation guide](skills/tikin-setup/references/installation.md); [Profile rules](skills/tikin-setup/references/default-skills.md#hermes-入口与-profile) identify the active SOUL.md and reminder scope. Missing-Key recovery for Tikin 4.x requires Setup 4.2.0 or later.

Other Agent Skills clients can install the **complete 17-Skill suite** from this same
repository's `tikin-social/` directory and one fixed Plugin release. Setup, discovery,
shared helpers and the index travel together; individual Skill updates are not supported.
Ask your Agent to preserve local edits and verify the complete suite's content identity.
Start a new session after installation so the agent can discover the newly installed Skills.
The agent should report installation, Skill invocation and a real API request as separate checks.

API requests and endpoint search use `uv` 0.8 or newer and the bundled pinned Python environments.
The Agent invokes both helpers with explicit project and interpreter paths on native Windows,
macOS or Linux; API requests no longer require a POSIX shell or curl. The initial runtime setup
needs network access; endpoint search then works offline. Skills-only installations must include
`tikin-setup`, which supplies the shared bootstrap and request helper.

YouTube V3 same-proxy downloads use the same pinned Python runtime. Other final media
downloads need an available download tool (`curl.exe` on native Windows).
Saving private reports on Windows uses native access controls and requires a filesystem
supporting them. Files are restricted before private contents are written;
a report save failure does not cause another API request. A WorkBuddy card does not prove runtime
compatibility. This version's local synthetic tests and host acceptance are recorded separately;
real social-data business, Linux and WSL flows remain unverified. Do not switch Windows tasks to WSL
automatically.

## Configure API access

> 打开 Tikin Social 的配置中心。我会在网页填写 API Key，保存后请检查本机配置，再继续原任务。

无需另装 Setup 即可打开。页面展示当前生效配置，逐项标出项目或全局来源及准确文件。查看范围不移动草稿；点击该项“使用已有内容”或“保存并使用”才明确切换，差异须选择采用哪份。Key 旁提供 [Tikin 控制台](https://console.tikin.net) 链接及“或联系团队负责人分配”。页面不展示服务地址；既有地址配置仍按原加载器读取。

首次新增默认个人全局 `~/.config/tikin-social/.env`；新增项目密钥默认使用 `.env.local.tikin-social`，也可明确选择普通 `.env.local`，已有密钥可选择原文件修复或移除，环境变量在原注入处修复。底栏一次保存本次修改及明确切换的全部字段；单项保存保留其他草稿。预览说明实际来源与必要的高层同项清理，保存使用多文件事务并回读。路由与提醒偏好保存在选定全局根的 `settings.json`，平台路由可移除后继承默认方式，默认方式移除时重置为 `auto`。密钥直接在浏览器填写，不放入聊天。本页校验本机配置，不验证在线鉴权；不自动迁移或删除旧文件；4.0.0 退出来源见下文。

已有 Setup 任务沿用原编号打开同一配置中心，保存后用真实加载器复查，再核对原业务提交状态。已提交或结果不明先查原结果，不重发；没有浏览器或明确选择文件编辑时，沿用[本机配置流程](skills/tikin-setup/references/credential-setup.md)。

默认同机访问、闲置 60 分钟结束。**📱 手机或其他设备访问需要 FRP / Tailscale，实际配置状态由 Agent 核对。**

### Upgrading from 3.x

4.0.0 adds the two Plugin project files below and stops reading project `.env.<skill-name>` and global `~/.config/tikin-social/.env.<skill-name>`. If your key exists only there, configure a supported location before running a task. Skill subdirectory `.env.local/.env`, ordinary Skill `~/.config/<skill-name>/.env` fallback and plain project files remain supported. No file is automatically read for migration, moved or deleted.

Ask your Agent to list the old and proposed locations without revealing values, then wait for your migration choice. Use `.env.local.tikin-social` for a shared project key, or the retained Skill subdirectory for a distinct global account. The ordinary `.env.tikin-social` file supports nonsecret settings and repair of an existing key; new project keys use the declared local files and must be untracked and Git-ignored.

### 更改完整配置目录

> 打开 Tikin Social 配置中心的“配置文件位置”。我要分别设置完整的全局和当前项目配置目录，请先展示业务字段的保存目标，保留旧文件。

入口在顶部当前项目路径旁，默认收起。两个绝对目录字段与业务项共用草稿和底部“保存修改”；收起保留输入，“恢复默认”保存后生效。默认全局根为 `~/.config/tikin-social`，默认项目根为实际工作文件夹。

`TIKIN_GLOBAL_CONFIG_DIR` 固定保存在默认全局根 `.env`，`TIKIN_PROJECT_CONFIG_DIR` 固定保存在原工作文件夹 `.env.local.tikin-social`。先从进程环境和固定文件解析目录，再读取选定根内的业务配置、全局 Skill 子目录及 `settings.json`；环境目录优先且只读，`--no-global-config` 继续跳过全局读取与保存。

自定义根替换对应默认业务根；显式自定义全局根还停用普通 Skill `~/.config/<skill-name>/.env` 回退，旧默认文件仅提供目录定位。不自定义时保留下方默认读取链。同次修改目录和业务项只把明确编辑写入新根，不复制未改项；预览显示实际来源与目标，保存核对新旧修订并回读。切换不搬迁、删除文件，不改变工作目录、任务或产物；恢复默认也保留自定义根文件。

### Configuration sources and repair

The following list describes the default roots. Custom roots replace the corresponding project or Plugin global files; ordinary Skill fallback follows the policy above.

The confirmed default for new shared credentials is the Plugin’s personal `.env` file. Existing
supported project or Skill-specific choices remain valid. Each field independently uses the first nonempty
value below. For example, when `tikin-douyin` makes a request:

1. The process environment.
2. `.env.local.tikin-social` in the command’s working folder, shared by this Plugin’s Skills.
3. `.env.tikin-social` in that folder, shared by this Plugin’s Skills.
4. `.env.local` in that folder.
5. `.env` in that folder.
6. `~/.config/tikin-social/tikin-douyin/.env.local`.
7. `~/.config/tikin-social/tikin-douyin/.env`.
8. `~/.config/tikin-social/.env.local`.
9. `~/.config/tikin-social/.env`.
10. `~/.config/tikin-douyin/.env`.

Other Skills replace `tikin-douyin` with their own exact `tikin-*` name. The working folder is
where the agent executes the command, not the installation directory; parent folders and other
Skills’ files are not searched. Empty fields or empty Plugin directories continue to lower
sources. Existing unreadable files report an error instead of silently selecting another account.
Files contain literal values; they are never executed as shell programs.

The five global sources are read automatically. Ask “Run this task without global configuration”
to disable both Plugin and ordinary Skill global files for that invocation; the helper’s
`--no-global-config` option also uses default routing without reading saved settings. A helper
call explicitly made without a caller Skill uses only project shared and Plugin shared files.
The default save location remains the Plugin shared `.env`; do not create 17 separate directories
unless some Skills actually need different settings. The ordinary Skill `.env` fallback can be
shared by the same Skill installed through another distribution, with Plugin configuration taking
priority. Reading a configuration never creates or migrates it.

The user folder is the home directory resolved by the helper’s Python runtime:

| Runtime | Plugin shared file and limits |
| --- | --- |
| macOS / Linux | The runtime user’s `~/.config/tikin-social/.env`; macOS has local test coverage, Linux is not yet verified. |
| Native Windows | `%USERPROFILE%\.config\tikin-social\.env`, for example `C:\Users\your-name\.config\tikin-social\.env`. Python resolves the runtime user's home. Local synthetic configuration tests cover this path; complete business/host workflows remain unverified. |
| WSL | A Linux process uses its own Linux user folder’s `.config/tikin-social/.env`; it does not automatically read the Windows user folder. WSL remains unverified. |

Skill overrides and fallback files use that same runtime user folder. `XDG_CONFIG_HOME` and
old `tikin` / `tikin-plugin` directories are not configuration sources for the new Plugin.

To diagnose an unexpected account or missing key, ask:

> Check tikin-social’s configuration for tikin-douyin. Report the working folder, which file or
> environment variable supplies each field, whether fields are missing, and any read errors.
> Do not print values or call a business API.

The agent uses the actual loader’s local source report. After saving or repairing settings it
checks those sources again. Local configuration checks do not prove API authentication;
network failures, quota errors and permission errors do not automatically mean a bad key.
Configuration repair does not automatically resend your previous business request.

For removal, ask the Agent to preview the effective sources after deleting only your selected
fields. Preview uses the same loader without touching the files; another source or the default
service may become effective. Confirm the key/service relationship before using the result.
`set-key` initializes routing and writes only the shared location; it is not used for general
source-file repair by Setup.

## Migrate an existing installation

Older releases replaced `tikin-plugin` with `tikin-social` in **aihub-marketplace**. The 17 Skill
names and API field names stay unchanged. Install `tikin-social` and prepare its configuration,
then disable the old `tikin-plugin@plugin-marketplace` or `tikin-plugin@tikin-plugins` instance.
Open a new session and verify that the Plugin identity and actual `tikin-*` Skill sources belong
to `tikin-social`. After validation succeeds, uninstall the old instance. The Skills retain the
same names, so do not test with both Plugin copies active in the same agent.

Standalone `tikin-*` copies can also duplicate the Plugin. Ask:

> Migrate this Agent to the native tikin-social Plugin from aihub-marketplace. First
> list its actual sources and any shared copies or local edits. Preserve my current
> account configuration, stage a fixed complete version, and verify its actual loaded
> source, offline endpoint search and configuration in a new session before retiring
> this Agent's duplicate. Keep every copy still needed by another Agent.

The Agent follows the bundled [installation and migration procedure](skills/tikin-setup/references/installation.md).
The status check reports the loaded helper's resolved path, complete Plugin version,
individual Skill versions and index hash. Content verification alone does not prove
that a new host session has loaded that source or that a real API call succeeded.

Old `~/.config/tikin/.env`, `~/.config/tikin/settings.json`, or files under a custom
`XDG_CONFIG_HOME/tikin/` are not read or moved automatically. You can ask:

> Show me the source and target paths for migrating my old tikin configuration to
> ~/.config/tikin-social/.env and ~/.config/tikin-social/settings.json. Preserve existing
> settings, report conflicts without showing secrets, and get my confirmation before writing.

The existing ordinary `~/.config/<skill-name>/.env` fallback needs no migration. Do not combine
several accounts into one shared file without choosing which account each Skill should use.

## Dynamic capability catalog and request validation

The client refreshes the [index](https://tikin.net/catalog/index.json) conditionally and verifies the selected platform file against its raw byte hash. Offline searches use a matching cache or the bundled catalog. A missing or mismatched parameter file stops the request. With static pricing the published catalog supplies the price per successful request, including zero-priced operations. The client ignores older price overlays. A final bill depends on actual usage and account terms.

> Check the parameter constraints and estimate the cost of my planned search, including follow-up detail calls. Report any unsupported operations and unknown charges before sending anything.

The [catalog guide](skills/tikin-endpoint-discovery/references/catalog-guide.md) covers input formats, alternatives, validation, pagination and asynchronous tasks.

For YouTube V3, follow the [same-proxy download guide](skills/tikin-setup/references/downloads.md).
Provide an existing authorized proxy and an explicit JSON exit-check URL; the helper
retains the successful metadata request, verifies every selected stream and preserves
partial files. It does not purchase a proxy, refresh metadata or merge audio and video.

> Download this YouTube video using my existing proxy and exit-check URL. Keep the
> proxy credentials local, preserve the metadata result, and tell me separately which
> streams finished, which remain partial, and whether audio/video still need merging.

## First use

Start with this offline check in a new session:

> Find the tikin endpoint for retrieving one TikTok video. Search the catalog offline without
> calling the business API.

`tikin-endpoint-discovery` should return `POST /api/v1/tiktok/app/v3/fetch_one_video` (`body=none`, required `aweme_id`) and its parameter schema via `--describe`. This proves local catalog search, not access to your account.

After API configuration, requests to tikin send the URL, account identifier or query needed for
your task and can consume prepaid API balance. For a first real request, provide your own post:

> Retrieve the details of this TikTok video: <my video URL>. Make only the request needed for
> this post and tell me whether the API returned data.

## Routing and common tasks

Routing preferences live in `settings.json` in the selected global root (default `~/.config/tikin-social/settings.json`). The default is
`auto`, which uses tikin for supported social URLs. `confirm` asks once for the user task; a
platform-specific setting overrides the default and an explicit instruction in your request
overrides both. Ask `tikin-setup` to change the policy, for example “Ask before Xiaohongshu
requests; use tikin automatically for the other supported platforms.”

| Request | Result |
| --- | --- |
| “Download the media from this post: <URL>” | Media files, with their saved paths and any unavailable items. |
| “Analyze this creator’s recent posts: <profile URL>” | Profile details, recent performance and top content. |
| “Summarize the comments on this post: <URL>” | Recurring themes, questions and sentiment from retrieved comments. |
| “Compare these two creators: <profile URLs>” | A comparison based on the returned profile and post data. |

Supported source-platform pages are accessed through tikin. The agent can download final media
URLs returned by tikin; it should not silently fetch a source social page through a generic
HTTP tool when you decline tikin. Large pulls use explicit pagination and request budgets and
may return a partial result with a resume cursor.

## 浏览任务、会话和文件

Markdown 详情现在显示标题、强调、列表、表格和文档同目录或子目录内的 PNG、JPEG、GIF、WebP 附图，支持中文和空格路径。缺图或不允许的引用显示原因；远程图片、越界路径和 SVG 不加载。复制与下载保留原始 Markdown，附图不增加产物数量。

> 打开当前项目的 Tikin Social 产物页面。

默认按任务显示文件夹，点击后看该任务的报告、数据或媒体，再进入详情；按会话在桌面左边选择会话、右边查看任务，手机逐层进入；按文件平铺全部成果。顶部显示当前项目真实 Git 分支。任务卡片最多横排 3 个不同格式的缩略图，图片和视频使用封面。

每项新任务的 `task-info.json` 记录创建者、可靠会话和实际参与 Agent。未知会话放入“未关联会话”；继续原任务追加参与者，不覆盖创建者。完整成功响应保存在 `files/`，最终分析结论默认另存 Markdown，CSV/JSON 保存完整数据；这些文件由工具自动关联或由 Agent 本地登记。源素材、诊断和 `.part` 不计最终成果。失败、部分和零成果任务也会显示。

只展示当前项目的新规范任务，不补历史记录。外置任务目录由 Agent 显式指定，文件仍可保存在你明确要求的位置。配置和产物服务独立，产物可选择本次常驻；结束页面不删除文件。**📱 跨设备访问需要 FRP / Tailscale，实际配置状态由 Agent 核对。**

## Local task records and error reports

API calls save a task record even when they succeed. By default it is under the command's
working folder at `data/tikin-social/`, in a directory such as
`20261103143025-抖音评论分析-run-a1b2c3d4/`. The name combines the computer's local date/time,
a short Chinese or English task summary chosen by the Agent, and eight random characters.
You can ask the Agent to use another output location. New tasks get separate directories;
pagination, queries and recovery for the same task keep its existing directory.

`run.json` retains observed requests, sanitized responses, timing, retries and task state;
`run.json.lock` coordinates access to that record. There is no automatic expiry cleanup.
The record is not a full data backup or a transcript of the Agent's analysis. A process
interrupted before saving a response can leave its outcome unknown. You can ask:

> Read this task's run.json and explain which interfaces were actually called, what they
> returned, what was retried, and which results still cannot be determined. Do not send
> another API request just to reconstruct the history.

The first API, protocol or remote-task failure automatically saves one readable `error-report.md`
for the user task. It includes original requirements, submitted parameters, necessary source
information, sanitized request/response JSON, timing, retries and observed error fields.
Follow-up requests and pagination reuse that task's record. Repeated observations of the same
failed task do not inflate the error count; recovery updates the same report.

Temporary network and service errors are retried automatically within a fixed limit and
time budget. Recovery returns the normal result. If the request still fails, the Agent
briefly identifies **aihub-tikin**, explains what could not be completed and gives a next step.
Usable partial content is delivered with its missing scope. The reply may include one
**查看错误详情** link; related diagnostic files remain accessible from that local report.
The same paths are not repeated on every update. You can ask:

> Open this task's local error report, explain the observed failure and unknown fields, and
> continue from its existing record without repeating an uncertain submission.

Reports stay on this computer and can contain private queries and media identifiers. API keys,
Authorization, cookies and signed URL query values are redacted; binary and oversized content
have explicit omission markers. Public Issue drafts exclude private requests, links and raw IDs.
Nothing is sent to an administrator or issue tracker automatically.

Client HTTP status, asynchronous task status and API-exposed provider evidence are separate.
Missing upstream status, provider, routing or internal retries remain unknown; `service_unavailable`
does not prove an upstream outage. An administrator can locate backend logs using the local IDs.
An error-report save warning preserves the original request outcome. A readable existing
record can serve as the details entry; creating another business request is not a report repair.
The shared [request reference](skills/tikin-setup/references/requests.md) describes recovery and
how the Agent supplies these links.

## Skills

### Foundation
| Skill | What it does |
|-------|--------------|
| `tikin-setup` | Install or repair tikin, configure a key and routing, and check for updates |
| `tikin-rest-api` | REST best practices: auth, paths, pagination, rate limits, cost |
| `tikin-endpoint-discovery` | Search Tikin's dynamic/offline capability catalog and inspect schemas with `tikin-find-endpoint` |

### Platforms
| Skill | Coverage |
|-------|----------|
| `tikin-tiktok` | Videos, users, search, ads/trends, creator analytics, shop |
| `tikin-douyin` | Videos, users, search series, comments |
| `tikin-instagram` | Users, posts, search, comments, hashtags (V2) |
| `tikin-youtube` | Video info, streams, captions, comments, search (Web-V2) |
| `tikin-twitter-threads` | Tweets/posts, profiles, timelines, search, trends |
| `tikin-xiaohongshu` | Note details, users, search, comments (App-V2) |

### Tasks
| Skill | Outcome |
|-------|---------|
| `tikin-social-media-downloader` | Download video/audio/images (no-watermark) from any URL |
| `tikin-creator-analytics` | Profile + engagement + cadence + top content for an account |
| `tikin-trend-research` | Trending content, rising hashtags, hot sounds, ranking boards |
| `tikin-social-listening` | Mentions → sentiment → themes → cited digest |
| `tikin-competitor-analysis` | Benchmark multiple accounts side by side |
| `tikin-hashtag-research` | Hashtag volume, top content, related tags |
| `tikin-comments-analysis` | Comment sentiment, themes, top comments for a post |
| `tikin-bulk-data-export` | Paginate large lists → dedup → CSV/JSON, with cost estimate |

## Troubleshooting and updates

If the market shows `tikin-social` but no Skills are available, ask the agent to verify that the
Plugin itself was installed and then start a new session. On Windows, check which runtime actually
executes the tools; marketplace visibility alone cannot validate the configuration or business runtime.

For API errors, ask the agent to inspect local sources and distinguish authentication, permission,
quota and network failures. For an update, say “Update only my tikin-social installation, keep
my configuration, and tell me which version will load in the next session.” Plugins use the
owning host’s update channel; Skills-only installations replace the complete suite from
one fixed Plugin tag and commit. Updates require your request or confirmation, preserve
local changes, and are checked in a new session before the previous source is retired.
The first tikin use in a session performs a best-effort check through its owning channel;
network or update failures do not block the current task. Credentials and routing preferences
are kept outside the installation directory.

- [Changelog](CHANGELOG.md)
- [tikin website](https://tikin.net) · [Console](https://console.tikin.net)
- [CNB mirror](https://cnb.cool/zhidateam/tannt/aihub-marketplace)
  · [GitHub source](https://github.com/cookaihq/aihub-marketplace/tree/main/tikin-social)

MIT — see [LICENSE](LICENSE).
