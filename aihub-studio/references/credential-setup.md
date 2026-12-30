## aihub-studio 配置检查、双页面入口与三级保存兜底

AIhub Studio 8.0.1 提供两个职责分离、运行时隔离的配置页面：

- **业务创作配置中心（`--page configuration`）**：供 `aihub-image`、`aihub-video`、`aihub-audio`、`aihub-music` 使用，管理 `AIHUB_API_KEY`、四类模型优先级列表、切换策略、音色库及完整配置目录；**不包含** `AIHUB_ACCESS_TOKEN` 与 `AIHUB_FEISHU_WEBHOOK_URL`。
- **独立账户管理页面（`--page account`）**：供 `aihub-setting` 使用，管理 `AIHUB_ACCESS_TOKEN`（个人访问令牌 PAT）与可选 `AIHUB_FEISHU_WEBHOOK_URL`（飞书余额提醒 Webhook），并预留后续 API Key 用量面板扩展位。两页状态目录独立，可同时打开且互不干扰。

### 配置页面快捷入口

纯打开配置/设置页面时，直接执行下方“实际打开页面”的 `start`（业务 Skill 用 `--page configuration`，`aihub-setting` 用 `--page account`），保持真实项目、caller、宿主、全局开关及已选保存范围。`start` 已内建归属核对、探活、有效实例复用及失效重启；成功回执就是本次可用性依据，无需另跑一轮 `status`。WorkBuddy 仍按下文的原生后台方式启动并独立检查状态。

本分支在业务准备、`config-check`、默认 Skill 提醒、更新检查、安装健康检查及在线鉴权之前完成；缺少业务 Key 或 PAT 不阻止打开页面。只准备页面自身必需的锁定运行环境，不执行模型查询、业务请求或成果任务初始化。复用已有任务绑定（若有），不伪造新任务。

成功后只交付当前回执链接与实际剩余空闲期限；首次附一条填好真实项目路径和调用方 Skill 的重开请求，以及“手机访问：告诉 Agent‘我要用手机打开这个页面。’”。不将复用实例的剩余时间重算为 60 分钟。启动结果未确定时先查同归属 `status`，明确失效才重新 `start`，不把旧 URL 当作探活证据。纯页面请求到此结束；保存后只有原先存在且仍获授权的业务任务才接续。

保留真实业务 cwd、caller、全局开关和原任务提交状态。已有可读配置直接执行业务；首次缺项、主动配置或有依据的修复才打开页面。配置检查不联网、不执行生成或完整安装流程。

```text
& "<Plugin实体>/scripts/aihub.ps1" config-check --skill <实际业务Skill> --credentials-only
```

AIhub 的 macOS/Linux 入口使用 `node scripts/aihub.mjs`；Windows 用随包 PowerShell 入口。无真实 caller 的共享检查使用 `--plugin-only`，不借用其他 Skill。业务禁用全局时检查和页面都传 `--no-global-config`。`config-check` 对 `AIHUB_API_KEY` 仅输出生效来源与控制台同格式脱敏 Key（`sk-xxxx**********yyyy`），不输出完整明文 Key。退出 3 表示缺项/不可读；其他执行错误不等同缺 Key。402/403/429、网络和权限问题分别核对，不直接要求换 Key；遇到上游 404/403/503 分组错误（含 `key_group_issue`）时，直接指引前往 <https://api.aihubmax.com/keys> 或通过 `aihub-setting` 的 `key-update` 修改当前生效 Key 的分组（建议设为 `auto` 并恢复完整「全局 Auto」），无需盲目重新填写配置。

### 实际打开页面

从实际项目目录调用本 Plugin 自带配置中心或独立账户管理页：

```text
# 业务创作配置中心（image / video / audio / music）
uv run --frozen --project "<Plugin实体>" python "<Plugin实体>/scripts/ui.py" start --project "<真实业务cwd>" --page configuration --skill <实际业务Skill> --agent <codex|claude-code|workbuddy|hermes>

# 独立账户管理页面（aihub-setting）
uv run --frozen --project "<Plugin实体>" python "<Plugin实体>/scripts/ui.py" start --project "<真实业务cwd>" --page account --skill aihub-setting --agent <codex|claude-code|workbuddy|hermes>
```

业务配置页使用各 Skill 入口列出的 `--fields <逗号分隔的字段ID>` 聚焦相关项，其余设置仍可展开；没有 caller 省略 `--skill`。已有任务同时传 `--task-id <原任务ID> --task-binding <原绑定> --continuation <原续接说明>`；纯配置请求不新建业务任务。已明确项目保存时加 `--save-scope project`；首次新增默认个人全局 `~/.config/aihub-studio/.env`（`AIHUB_API_KEY`、`AIHUB_ACCESS_TOKEN` 与 `AIHUB_FEISHU_WEBHOOK_URL` 合并保存于该文件，互不覆盖无关项）。

WorkBuddy 使用宿主 `Bash` 工具的 `run_in_background: true` 执行 `start`，并增加 `--keep-running`。启动入口立即输出 URL，然后保持该后台任务直到页面停止；用 `TaskOutput` 获取结果，并在独立工具调用里检查 `status`。不要用普通短工具调用交付一个随后被宿主回收的页面，也不要脱离宿主进程控制。结束时先用同参数 `stop`，后台启动入口会自行退出。

用户在页面直接填写密钥或访问令牌，不经聊天、argv、日志或进度文件，Agent 不截图已填写的真实密钥。项目／全局栏只用于查看；点击该项「暂存此项切换」才明确切换，清理所有参与读取且遮蔽目标的高层同项设置，保留无关内容。输入与目标已有内容不同时，点击「核对切换内容」明确采用哪份，继续编辑会使旧决定失效。详情中的「删除这项设置」气泡点击「确认暂存」只暂存删除指定文件的指定项，取消不写入。

底栏「保存修改」一次提交全部实际修改、明确切换与暂存删除，不提供单项立即写入入口。页面使用原加载器投影、白名单与类型校验、revision 冲突检查及多文件事务保存，成功后再次回读；这不等于在线鉴权。未知保存结果先回读核对，不能直接重试。到期保留当前页输入供复制并禁用操作，重新打开后读取真实状态。

ElevenLabs 音色库与主表使用同一草稿和保存流程（V3 `elevenlabs/public-voices` 分页缓存），关闭／重开保留当前选择及范围；首次优先可写全局，已有主表草稿接续其目标。只改收藏不会重写默认音色，保存成功后不重复提交旧的转存标记。

将返回的 URL 作为可点击链接交付，旁边注明 **📱 跨设备访问需要 FRP / Tailscale，当前配置状态未核实时明确说明。** 默认本机访问，实际活动续期 60 分钟；轮询不续期。`status` 和 `stop` 使用相同项目、页面、caller、Agent 和保存范围参数。服务失效后重新 `start`，保留原业务上下文。

### 保存失败三级兜底（两页通用）

若浏览器点击保存（`/api/save` 或 `/api/preview`）因沙箱只读、文件权限、冲突或通信故障失败，两页（`configuration` 与 `account`）均提供统一三级兜底：

1. **L1 页内自救**：状态栏展示具体失败原因与目标配置文件的**完整绝对路径**，并内联提供：
   - **「复制配置行」**：在浏览器内存按当前未保存草稿实时拼出规范 `KEY=VALUE` 文本并复制；
   - **「用记事本打开配置文件」**：调用后端 `POST /api/open-editor`（校验 Origin/令牌/CSRF 与白名单合法路径，绝不发送密钥值）。
2. **L2 后端或 CLI 拉起系统记事本**：确认文件未入 Git 且新建时私有保护后，分离拉起系统文本编辑器（Windows `notepad.exe`、macOS `open -t`、Linux `xdg-open`）。CLI 亦可直接触发：
   ```text
   & "<Plugin实体>/scripts/aihub.ps1" config-open-editor --skill <实际Skill> --target global --fields AIHUB_API_KEY
   ```
3. **L3 纯路径与模板兜底**：若无法打开编辑器或无浏览器环境，前端与 `config-open-editor` 均输出精确目标绝对路径与填写模板。用户手动写入保存后回到对话发送「已手动保存配置，请检查」，由 Agent 运行 `config-check` 回读核验。

### 完整配置目录

顶部当前项目路径旁的“配置文件位置”默认收起，两个完整绝对目录字段与业务项共用草稿、底部保存和恢复默认。`AIHUB_GLOBAL_CONFIG_DIR` 固定保存于默认 `~/.config/aihub-studio/.env`，`AIHUB_PROJECT_CONFIG_DIR` 固定保存于原 cwd 的 `.env.local.aihub-studio`；进程目录优先，只读，按次禁全局继续有效。

先解析目录，再读选定根的业务文件、Skill 子目录及全局 `settings.json`。自定义根替换对应默认业务根；显式自定义全局目录还退出普通 Skill `~/.config/<skill-name>/.env` 回退，旧默认锚点仅负责目录定位。未自定义则沿用原读取链。同次目录与业务编辑只写新根中明确修改项，不复制未改字段；预览显示真实来源与目标，保存绑定当前及候选根修订，事务提交并回读。恢复默认仍须保存，旧自定义文件保留；工作目录、任务与产物不变。

### 保存后接续

保存后运行上面的真实无值检查，并按本 Plugin 的默认 Skill 流程核对原有默认设置。返回原业务前核对关联：未提交且内容、原授权仍有效才继续；已提交或状态不明先查询原结果，修复不授权重发。

仅用户要求清除时，先用原加载器的 `--delete-from` / `--delete-fields` 投影说明会暴露的来源，再清除选定字段。仅本轮使用采用已有安全进程注入，不转成持久保存。来源、本机读取、线上鉴权和真实业务结果分别报告。
