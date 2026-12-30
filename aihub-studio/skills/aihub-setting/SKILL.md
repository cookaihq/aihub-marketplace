---
name: aihub-setting
metadata:
  version: "1.0.6"
description: v1.0.6｜管理 AIhub 账户访问令牌与 API Key：按默认低价优先分组或自定义分组创建个人/团队/Agent 密钥、找回并安全保存已有密钥、修改分组与额度、停用密钥，以及配置主账号余额飞书提醒和解答平台文档转换能力。
compatibility: Claude Code, Codex, WorkBuddy and Hermes; Node.js 18 or newer, AIhub API access.
---

## AIhub 账户与 API Key 管理

### 账户页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面`、`账户`、`账户设置`、`打开账户页面` 中任一项时，直接按[独立账户管理页面](../../references/account-and-keys.md#独立账户管理页面与三级保存兜底)启动本 Plugin 的独立账户管理页（`--page account --skill aihub-setting`），保留真实项目目录、宿主身份与全局开关；先取得可用链接与实际剩余空闲期限，交付后结束本次请求。

仅上述完整短语进入快捷分支；带具体 Key 创建、找回、修改、余额检查或问答正文时继续下方流程。若用户要调整业务模型顺序、音色库或业务创作 API Key，打开 `--page configuration` 业务创作配置中心（与 `--page account` 运行时隔离，可同时打开）。

Windows 原生命令统一使用 [共用 CLI](../../references/cli.md) 中的 `scripts/aihub.ps1` 入口；下方 Bash 示例说明相同业务参数。本 Skill 操作账户设置不创建多媒体成果任务。

### 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../../references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；禁用全局配置时跳过。

### 凭证隔离与最小权限 PAT

本 Skill 使用 `AIHUB_ACCESS_TOKEN`（个人访问令牌 PAT）及可选 `AIHUB_FEISHU_WEBHOOK_URL`，与业务 `AIHUB_API_KEY` 共同保存在 `~/.config/aihub-studio/.env`（沿用项目四层 + Plugin 全局层与 `--no-global-config`）。两把凭据严格隔离，绝不混发：PAT 只发往账户管理接口（`/api/user/*`、`/api/token/*`、`/api/status`），API Key 只发往创作调用接口（`/v1/models`、`/v3/task/*`、`/v1beta/*`）。

缺少 `AIHUB_ACCESS_TOKEN` 或遇到 `401` / `403`（如 `ACCESS_TOKEN_SCOPE_DENIED`）时：

1. 引导用户打开 <https://api.aihubmax.com/security>（「个人 → 安全与访问 → 访问令牌」），点击「+ 创建访问令牌」，设置合理过期时间（不点「全选」），并在「权限 → 个人」按需点亮按钮：
   - **仅查询主账号余额 / 配置飞书自动提醒**：`个人资料 → 查看`（对应 `profile:read`）；
   - **查看、创建、修改、停用或找回 API 密钥**：`个人资料 → 查看` + `API 密钥 → 查看 / 编辑 / 查看完整密钥`（对应 `profile:read`、`api_key:read`、`api_key:write`、`api_key:reveal`；不需要找回已有密钥明文时可不选「查看完整密钥」）。
2. 优先打开独立账户管理页面填写并保存（或由用户自行通过当前进程环境变量临时注入而不落盘）：

```bash
uv run --frozen --project "<实际 Plugin 目录>" python "<实际 Plugin 目录>/scripts/ui.py" start --project "<真实业务目录>" --page account --skill aihub-setting --agent <codex|claude-code|workbuddy|hermes>
```

3. 若页面保存因沙箱只读、权限或服务连接受阻，启用三级保存兜底：页面 L1「复制配置行」→ L2「用记事本打开配置文件」或执行 CLI `config-open-editor --skill aihub-setting --target global --fields AIHUB_ACCESS_TOKEN,AIHUB_FEISHU_WEBHOOK_URL` → L3 直接给出精确绝对路径与 `KEY=VALUE` 模板，用户保存后再跑 `config-check --skill aihub-setting --credentials-only` 回读核验。

### 核心能力与安全护栏

执行前先读取 [账户、API Key 与飞书提醒操作手册](../../references/account-and-keys.md)。**所有写入操作（`key-create`、`key-update`、`key-status`、`key-delete`）与明文找回（`key-reveal`）必须执行两段式确认门**：先无 `--confirm` 预览，向用户完整展示摘要与风险提示，待用户明确确认后才传 `--confirm <confirm_token>` 执行。**严禁自动跳过确认，严禁在 stdout、日志或聊天回复中输出完整明文 API Key 或 PAT。**

- **查看与诊断（`key-list` / `key-inspect`）**：列出账号下已有 Key 的分组、跨组重试、额度与状态（`masked_key` 与 AIhub 控制台保持同格式脱敏，如 `sk-dhjE**********k8Dy`）。发现仍绑定已下线旧分组（`image`、`seedance`、`seedance-cheap`、`seedance-face`，已拆分为 `bytedance`/`openai`/`google` 等独立厂商分组，继续绑定会触发 `403`）、即将退役分组（`default`、`Official`、`Enterprise`）或未开启 `cross_group_retry` 的旧 Key 时，主动提醒并引导通过 `key-update` 就地迁移至 `Auto`；对 `group: "auto"` 且设置了非空 `auto_groups` 的 Key 给出温和提示，说明其为自定义「自动分组顺序」而非完整「全局 Auto」，若部分模型报 404 可通过 `key-update` 恢复为 `auto_groups: []`（同时保持 `group="auto"`、`cross_group_retry=true`）。
- **创建 Key（`key-create`）**：支持 `personal`、`team-aihub`、`team-agent`、`custom` 及批量 `items[]`：
  - **`personal`（个人自用，默认）**：默认建议名 `<用途>_aihub`（缺省 `studio_aihub`），`group: "auto"`、`auto_groups: []`（完整继承后台低价优先全分组，不受单 Key `max_count` 截断）、`cross_group_retry: true`，默认沿用主账号余额（除非用户指定额度）。取回明文后按用户确认的目标（默认 `~/.config/aihub-studio/.env` 或项目 `.env.local.aihub-studio`）安全写入并回读，保留文件内其他配置。
  - **`team-aihub`（同主账号下为团队成员创建 AIhub Key）**：默认建议名 `<人名>_aihub`，`group: "auto"`、`auto_groups: []`、`cross_group_retry: true`、默认 `allow_user_quota_query: false`。不强制设限额，但预览摘要中明确建议设置额度上限，并固定说明**双额度机制**：令牌额度上限决定该 Key 最多可用额度，但实际每次请求均从主账号钱包余额实时扣除；主账号余额不足时即使 Key 仍有剩余额度也无法使用。
  - **`team-agent`（同主账号下为他人创建编程 Agent 专用 Key）**：默认建议名 `<人名>_agent`，校验后设为 `group: "auto"`、`auto_groups: ["Codex", "Claude-Max", "Gemini_CLI"]`、`cross_group_retry: true`、`allow_user_quota_query: false`，同样建议设限额并说明双额度机制。
  - **自定义名称与分组边界**：默认后缀仅作缺省建议；**只要用户明确指定了具体名称（1–50 字符且不重名），一律原样使用，不得强行追加或篡改后缀**。指定自定义分组时校对可用分组与 `max_count` 上限。团队交付物写入用户确认的受限权限本地文件（核对未入 Git），提醒分发后妥善清理。批量中途网络不明时先按唯一名搜索对账，严禁盲目重发。
- **找回已有 Key（`key-reveal`）**：在调用远端 reveal 前，先解析并向用户展示目标目录（未指定时默认运行用户下载目录 `~/Downloads/<sanitized-key-name>.txt`）与完整绝对路径；**用户明确确认落盘路径并同意后**才传 `--confirm` 取回并私有写盘，全程不在聊天回显明文。
- **运维变更（`key-update` / `key-status` / `key-delete`）**：`key-update` 先读完整当前快照并保留未改字段，支持就地迁移退役分组至 `Auto`、调额度/有效期、开关 `allow_user_quota_query`、模型白名单与 IP 白名单；`key-status` 启停切换；`key-delete` 高危不可恢复二次确认。
- **主账号余额检查与飞书提醒（`balance-check`）**：查询主账号实时余额与美元换算；支持 `--threshold-usd` / `--threshold-quota`、`--notify-feishu`、`--test-webhook`（仅低于阈值或测试模式发脱敏中文消息，不含任何密钥）。用户需要配置自动化提醒时，按参考手册给出飞书自定义机器人 Webhook 获取步骤与当前宿主的定时执行指引（如 `/schedule`）。

```bash
AIHUB_PLUGIN_DIR="<实际 Plugin 目录>"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" doctor --skill aihub-setting
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-list --skill aihub-setting
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-create --skill aihub-setting --request-file "/任务目录/key-create.json"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" key-reveal --skill aihub-setting --key-name "studio_aihub"
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" balance-check --skill aihub-setting --threshold-usd 10 --notify-feishu
node "${AIHUB_PLUGIN_DIR}/scripts/aihub.mjs" config-open-editor --skill aihub-setting --target global --fields AIHUB_ACCESS_TOKEN,AIHUB_FEISHU_WEBHOOK_URL
```

### 平台文档转换能力说明（`doc2x-v3`）

当用户询问「AIhub 或本插件有没有 PDF / Word 转 Markdown 的能力」时，必须如实说明：

1. AIhub 平台提供 **`doc2x-v3`** 模型，**仅支持 PDF 解析并转换为 Markdown / LaTeX / DOCX，不支持 Word（`.docx`/`.doc`）作为输入**，详情见 <https://aihubmax.com/models/doc2x-v3>；
2. 当前 `aihub-studio` 插件聚焦多媒体创作与账户设置，**未内置文档转换 Skill**；
3. 若用户需要将 Word 文档转为 Markdown，说明使用本地工具（如 `pandoc`、Python `markitdown` / `python-docx` 等）直接处理即可，不强行转交 AIhub。
