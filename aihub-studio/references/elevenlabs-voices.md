## ElevenLabs 预置音色库（V3 目录）

用于获取预置音色、筛选、试听、选择和收藏。8.0.0 起目录查询全面切换为 V3 免费同步模型 **`elevenlabs/public-voices`**（`POST /v3/task/submit`，`model: "elevenlabs/public-voices"`，`input: { limit: 500, offset }`），复用音频 Skill 的配置链和 `AIHUB_API_KEY`，不扣生成费用。清单不是模型／账户权限白名单，仍需在业务提交时核对可用性。

先按 [配置检查与配置中心](credential-setup.md) 中的实际启动命令打开业务配置中心（`--page configuration`），caller 保持 `aihub-audio`，项目使用用户业务目录。点击“ElevenLabs 默认音色”中的“打开音色库”；需要直接定位时，在启动返回的 URL 中添加查询参数 `voice-library=elevenlabs`，保留原有授权 fragment。实际返回可点击的 HTTP 页面链接，不能只给 HTML 源文件或声称页面已打开。

目录通常低频更新，默认复用本机完整缓存，需要最新目录时点击“重新下载”。搜索、语言、性别、名称及分类筛选均在完整本地目录执行，不向服务端发送筛选条件。页面可试听已有样音并收藏；试听不生成新语音。样音不可用时允许继续选择与收藏并明确提示；目录暂时不可读时保留已保存值和收藏。

首次范围优先可写全局，已有主表草稿接续其明确目标；关闭／重开保留已暂存选择和范围（切换范围取消或失败时自动回滚弹窗草稿）。选择音色、收藏及切换范围与主表共用草稿、预览、差异决定与三级保存兜底（保存失败时可通过 L1 复制 / L2 打开记事本 / L3 纯路径兜底完成写入）。在弹窗点击「完成选择」暂存草稿后，点击配置中心底部「保存修改」统一提交实际修改或明确转存的默认音色／收藏。保存后由原加载器回读实际来源，结果未知时先回读，不能直接重试或报告成功。

默认项目目标为 `.env.local.aihub-studio`，默认全局目标为 `~/.config/aihub-studio/.env`。`AIHUB_ELEVENLABS_DEFAULT_VOICE_ID` 供 ElevenLabs V3 TTS（`eleven_v4/text-to-speech`、`eleven_v4_turbo/text-to-speech`）使用，任务显式音色优先；对话逐段指定，收藏不自动分配角色或轮换。收藏以 `AIHUB_ELEVENLABS_FAVORITE_VOICE_IDS` 的 JSON 数组保存，项目整体覆盖全局，`[]` 可明确覆盖为空。

目录按供应方、实际网关账号及固定查询条件隔离，保存在本机私有缓存中。首次下载与主动重新下载统一通过 `POST /v3/task/submit`（`model: "elevenlabs/public-voices"`、`limit: 500`、`offset: 0` 起始）按 `data.has_more` 与 `data.next_offset` 顺序拉取全部页面；全部页面拉取完整且总数一致后才原子替换本地目录缓存。任何网络、认证或结构失败均保留旧缓存，不写入半截目录。

若 `voices` CLI 或配置中心音色库遇到上游分组错误（如 HTTP `404` `Model elevenlabs/public-voices is not configured for any group available to this request`、HTTP `403` 分组无权访问/已弃用或 HTTP `503` `auto groups is not enabled`），程序会直接返回清晰中文指引，标明当前生效 `AIHUB_API_KEY` 所在位置与控制台同格式脱敏 Key（`sk-xxxx**********yyyy`），指引前往 <https://api.aihubmax.com/keys> 或通过 `aihub-setting` 的 `key-update` 将分组调整为 `auto` 并恢复完整「全局 Auto」（控制台点击「恢复全局 Auto」，或设置 `group="auto"`、`auto_groups=[]`、`cross_group_retry=true`）。浏览器端绝不透传完整明文 Key 或上游原始错误响应体；CLI 场景 Agent 须首轮直接完整告知上述四要素，不得仅笼统回复“AIhub 返回了 404”。

页面空闲 60 分钟到期，按 `scripts/ui.py start|status|stop --page configuration` 核对并重开同一项目的实例。交付链接时按 UI 生命周期规则提供实际期限、重开请求以及 FRP / Tailscale 跨设备提示；不默认开隧道。
