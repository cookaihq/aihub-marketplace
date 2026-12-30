## 账户、API Key 与飞书提醒操作手册

本文档为 `aihub-setting` 的完整操作参考，涵盖访问令牌（PAT）最小权限配置、独立账户管理页面与三级保存兜底、API Key 全生命周期命令、团队分发、主账号余额飞书提醒与平台文档转换说明。

Windows 原生环境统一用 `& "<Plugin目录>/scripts/aihub.ps1"` 替换示例中的 `node "<Plugin目录>/scripts/aihub.mjs"`。

### 凭证隔离与 PAT 最小权限清单

`AIHUB_ACCESS_TOKEN` 与可选 `AIHUB_FEISHU_WEBHOOK_URL` 默认保存在 **`~/.config/aihub-studio/.env`**（与 `AIHUB_API_KEY` 同文件合并，保留无关行；同样支持进程环境变量优先、项目四层配置及 `--no-global-config`）。

- **严禁混发凭据**：`AIHUB_ACCESS_TOKEN` 仅用于 `/api/user/*`、`/api/token/*`、`/api/status`；`AIHUB_API_KEY` 仅用于 `/v1/models`、`/v3/task/*`、`/v1beta/*`。
- **脱敏约定**：业务 `AIHUB_API_KEY`（`sk-` 前缀）与 `aihub-setting` 的 `masked_key` 统一按 AIhub 控制台同格式脱敏展示（如 `sk-dhjE**********k8Dy`），便于直接对照控制台定位对应密钥；PAT（`AIHUB_ACCESS_TOKEN`）与其他非 `sk-` 密钥保持 `head4****tail4` 脱敏，并隐藏飞书 Webhook URL 尾部 token 段。绝不在输出、日志或诊断中回显完整明文密钥。
- **创建最小权限 PAT**：打开 <https://api.aihubmax.com/security>（左侧「个人 → 安全与访问」），在「访问令牌」卡片右上角点击 **「+ 创建访问令牌」**，建议选择 30 天 / 90 天 / 180 天过期时间（不建议点「全选」），在「权限 → 个人」中按场景点亮按钮（其余「用量 / 钱包 / 账户安全」保持不选）：

| 使用场景 | 控制台勾选（「权限 → 个人」） | 对应权限标识（排查参考） |
| --- | --- | --- |
| 仅查询主账号余额 / 配置飞书余额提醒 | 个人资料：**查看** | `profile:read` |
| 查看、创建、修改、停用、删除或找回 API 密钥 | 个人资料：**查看**；API 密钥：**查看**、**编辑**、**查看完整密钥**（不需要找回明文时可不选「查看完整密钥」） | `profile:read`、`api_key:read`、`api_key:write`、`api_key:reveal` |

若服务端返回 HTTP `403` 且 `code === "ACCESS_TOKEN_SCOPE_DENIED"`，CLI 会解析缺失权限并提示用户重新签发含所需最小权限的 PAT。若仅本次临时操作且不想落盘，可引导用户直接在当前终端环境注入 `AIHUB_ACCESS_TOKEN` 后执行命令。

### 独立账户管理页面与三级保存兜底

`aihub-setting` 使用与业务创作配置中心（`--page configuration`）相互独立的账户管理页（`--page account`），两者运行时状态目录与端口隔离，可同时打开：

```bash
uv run --frozen --project "<Plugin目录>" python "<Plugin目录>/scripts/ui.py" start \
  --project "<真实业务目录>" --page account --skill aihub-setting --agent <codex|claude-code|workbuddy|hermes>
```

交付页面链接时，同时说明实际剩余空闲期限（默认闲置 60 分钟，活动自动续期）与 **📱 跨设备访问需要 FRP / Tailscale，当前配置状态未核实时明确说明。** 页面底部预留可扩展面板位，后续可扩展 API Key 用量与消费统计。

当浏览器保存（`/api/save` 或 `/api/preview`）因沙箱只读、权限、冲突或连接问题失败时，启用**三级保存兜底**（业务配置页与账户管理页共用）：

1. **L1 页内自救**：页面状态区直接显示失败原因与目标配置文件的完整绝对路径，并提供两个不依赖保存成功的按钮：
   - **「复制配置行」**：在浏览器内存根据当前草稿实时拼接 `KEY=VALUE` 多行文本并复制；
   - **「用记事本打开配置文件」**：调用后端 `POST /api/open-editor`（仅接受白名单内的合法配置路径，绝不传密钥值）。
2. **L2 系统记事本打开**：后端（或 CLI `config-open-editor`）在确认目标文件未入 Git 且创建时私有保护后，后台分离拉起系统文本编辑器（Windows `notepad.exe`、macOS `open -t`、Linux `xdg-open`）。用户在编辑器中粘贴保存后，回到对话告知「已手动保存配置，请检查」。
3. **L3 纯路径与模板兜底**：即使编辑器拉起失败或无浏览器环境，前端与 CLI 仍始终输出目标文件的完整绝对路径与精确填写模板：

```bash
node "<Plugin目录>/scripts/aihub.mjs" config-open-editor --skill aihub-setting \
  --target global --fields AIHUB_ACCESS_TOKEN,AIHUB_FEISHU_WEBHOOK_URL
```

用户自行保存后执行无值回读核验：

```bash
node "<Plugin目录>/scripts/aihub.mjs" config-check --skill aihub-setting --credentials-only
```

### API Key 查询与退役/已下线分组诊断

```bash
node "<Plugin目录>/scripts/aihub.mjs" key-list --skill aihub-setting [--keyword "<关键词>"]
node "<Plugin目录>/scripts/aihub.mjs" key-inspect --skill aihub-setting --key-id <ID>
```

- **已下线旧分组（`image`、`seedance`、`seedance-cheap`、`seedance-face`）** 已拆分为 `bytedance`、`seedream-cheap`、`openai`、`microsoft`、`xai`、`xai-cheap`、`seedance-cheap1`、`seedance-cheap2`、`seedance-call` 等独立分组，旧 Key 若仍写死上述旧组将直接返回 `403`。
- **`default`、`Official`、`Enterprise` 分组**即将退役。检查结果会自动标出仍绑定已下线分组、即将退役分组或未开启 `cross_group_retry` 的旧 Key，并附带 `key-update` 原地迁移至 `Auto` 的建议。
- **自定义「自动分组顺序」（非完整「全局 Auto」）提示**：当某把 Key 为 `group: "auto"` 且设置了非空 `auto_groups` 时，`key-list` / `key-inspect` 会给出温和诊断提示，说明其仅覆盖所选子集、并非完整「全局 Auto」；若调用音频、视频或音色库等模型遇到 404 分组未配置错误，可在控制台 <https://api.aihubmax.com/keys> 点击「恢复全局 Auto」，或通过 `key-update` 将其调整为 `group: "auto"`、`auto_groups: []`、`cross_group_retry: true`。

### API Key 创建（个人 / 团队 / Agent / 自定义 / 批量）

所有创建请求通过 `--request-file <JSON>` 提交，先只读预览拿到 `confirm_token`，用户明确确认后加 `--confirm <token>` 正式执行。

#### 预设与字段规则

| `mode` | 适用场景 | 默认建议名称 | 默认分组与重试 | 额度与余额查询默认 |
| --- | --- | --- | --- | --- |
| `personal`（默认） | 个人自用 | `<用途>_aihub`（缺省 `studio_aihub`） | `group: "auto"`, `auto_groups: []`, `cross_group_retry: true` | `unlimited_quota: true`（可指定 `quota_usd`），写入本地 `.env` |
| `team-aihub` | 同主账号下为团队成员建 AIhub Key | `<人名>_aihub` | `group: "auto"`, `auto_groups: []`, `cross_group_retry: true` | 不强制设限额但建议设置；`allow_user_quota_query: false`；写入私有交付文件 |
| `team-agent` | 同主账号下为他人建编程 Agent Key | `<人名>_agent` | `group: "auto"`, `auto_groups: ["Codex", "Claude-Max", "Gemini_CLI"]`, `cross_group_retry: true` | 不强制设限额但建议设置；`allow_user_quota_query: false`；写入私有交付文件 |
| `custom` | 自定义分组、模型白名单或 IP 限制 | 必填或默认名 | 按用户指定（校验可用分组与 `max_count` 上限） | 按用户指定 |

- **名称边界**：默认后缀 `_aihub` / `_agent` 仅在用户未指定名称时作为建议。**用户明确给出任意合法名称（1–50 字符且不与本账号已有 Key 重名）时，原样使用该名称。**
- **双额度机制固定说明**：
  > 这里设置的令牌额度上限仅决定这把 Key 最多可用多少额度；实际每次请求均从主账号钱包余额实时扣除。即使这把 Key 仍显示有剩余额度，只要主账号余额不足，依然无法使用。
- **落盘与分发保护**：
  - `personal` 默认写入 `~/.config/aihub-studio/.env`（或 `save_target: "project"` 写入 `.env.local.aihub-studio`，写前核对未入 Git），保留文件中其他项并回读核验；
  - `team-aihub` / `team-agent` 写入用户确认的私有交付文件（`0o600` / Windows 仅当前用户与 SYSTEM ACL，默认位于下载目录或未入 Git 的指定路径），内含明文 Key 与可发给接收人的配置说明，绝不在聊天输出明文，并提醒管理员分发完毕后妥善清理；
  - 批量输入支持 `{ "items": [ ... ] }`，逐条按唯一名执行，如遇网络不明先通过 `GET /api/token/search` 核对是否已创建成功，绝不盲目重复发 Key。

请求 JSON 示例（团队成员批量创建）：

```json
{
  "items": [
    { "mode": "team-aihub", "recipient": "zhangsan", "quota_usd": 20 },
    { "mode": "team-agent", "recipient": "lisi", "quota_usd": 50 }
  ],
  "delivery_file": "C:/Users/example/Downloads/team-keys-delivery.txt"
}
```

### 找回已有 API Key（`key-reveal`）

```bash
# 第一步：只读预览，确认目标目录与绝对路径（尚未调用远端 reveal 接口）
node "<Plugin目录>/scripts/aihub.mjs" key-reveal --skill aihub-setting --key-name "studio_aihub"
# 第二步：用户确认目标路径后执行并私有写入文件（不在 stdout 回显明文）
node "<Plugin目录>/scripts/aihub.mjs" key-reveal --skill aihub-setting --key-name "studio_aihub" --confirm "<token>"
```

- 未传 `--output-file` 时，默认保存至运行用户下载目录：`~/Downloads/<sanitized-key-name>.txt`（若文件已存在则自动生成带时间戳的新文件名，不覆盖旧文件）。
- 预览返回 `target_directory` 与 `target_path`，必须经用户明确确认路径后才调用 `POST /api/token/{id}/key`。

### 修改、启停与删除 API Key

- **修改（`key-update`）**：先读 `GET /api/token/{id}` 完整快照，仅覆盖请求 JSON 中显式给出的字段，保留其余属性（走 `PUT /api/token/`）；支持将退役分组迁移至 `{ "group": "auto", "auto_groups": [], "cross_group_retry": true }`。
- **启停（`key-status`）**：`--status enable|disable`（走 `PUT /api/token/?status_only=true`），预览确认后生效。
- **删除（`key-delete`）**：高危操作，预览固定提示不可恢复，确认后执行并回读核验已不存在。

```bash
node "<Plugin目录>/scripts/aihub.mjs" key-update --skill aihub-setting --key-id 42 --request-file "/任务目录/update.json"
node "<Plugin目录>/scripts/aihub.mjs" key-status --skill aihub-setting --key-id 42 --status disable
node "<Plugin目录>/scripts/aihub.mjs" key-delete --skill aihub-setting --key-id 42
```

### 主账号余额检查与飞书 Webhook 自动化提醒

```bash
# 只读查询实时余额
node "<Plugin目录>/scripts/aihub.mjs" balance-check --skill aihub-setting
# 低于 10 美元时发送飞书提醒（高于阈值时不打扰群聊）
node "<Plugin目录>/scripts/aihub.mjs" balance-check --skill aihub-setting --threshold-usd 10 --notify-feishu
# 主动发送一次测试消息验证 Webhook 与安全关键词
node "<Plugin目录>/scripts/aihub.mjs" balance-check --skill aihub-setting --test-webhook
```

#### 如何获取飞书群自定义机器人 Webhook URL

1. 在飞书中**新建一个用于接收提醒的飞书群，或选择一个已有的飞书群**，打开群聊后点击右上角 **「设置」**；
2. 进入 **「群机器人」** → 点击 **「添加机器人」**；
3. 选择 **「自定义机器人」**，填写机器人名称与说明（如「AIhub 余额提醒」）后点击 **「添加」**；
4. **复制生成的 Webhook URL**（形如 `https://open.feishu.cn/open-apis/bot/v2/hook/...`），在独立账户管理页面（`--page account`）保存至 `AIHUB_FEISHU_WEBHOOK_URL`，再执行 `--test-webhook` 验证通路。

#### 在 Agent 中配置定时自动余额提醒

1. 先将已勾选「个人资料 → 查看」（`profile:read`）权限的 `AIHUB_ACCESS_TOKEN` 与 `AIHUB_FEISHU_WEBHOOK_URL` 保存到 `~/.config/aihub-studio/.env`（供定时任务无交互读取）；
2. 在支持定时任务的宿主中（例如使用 `/schedule` 或系统 Cron / 计划任务），按需配置每小时或每天定时执行：

```bash
# macOS / Linux 示例（每 2 小时检查，低于 15 美元推送飞书）
node "<Plugin目录>/scripts/aihub.mjs" balance-check --skill aihub-setting --threshold-usd 15 --notify-feishu
```

```powershell
# Windows 原生示例
& "<Plugin目录>/scripts/aihub.ps1" balance-check --skill aihub-setting --threshold-usd 15 --notify-feishu
```

也可以直接对支持定时任务的 Agent 说：
> 请使用定时任务功能，每天 9:00 和 18:00 自动调用 `aihub-setting` 检查我的 AIhub 主账号余额，低于 15 美元时通过已配置的飞书 Webhook 发提醒。

### 平台文档转换能力常见问答（`doc2x-v3`）

- **问：AIhub / AIhub Studio 支持 PDF 或 Word 转 Markdown 吗？**
- **答**：
  1. AIhub 平台提供 `doc2x-v3` 模型，**仅支持 PDF 解析与转 Markdown / LaTeX / DOCX，不支持 Word 文件作为输入**（价格与接口说明见 <https://aihubmax.com/models/doc2x-v3>）；
  2. 当前 `aihub-studio` 插件聚焦多媒体创作与账户设置，未内置文档转换 Skill；
  3. 若需将 Word（`.docx`/`.doc`）转为 Markdown，直接使用本地工具（如 `pandoc`、Python `markitdown` / `python-docx`）处理即可。
