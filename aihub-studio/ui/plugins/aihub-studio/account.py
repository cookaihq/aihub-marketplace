"""Standalone account management page definitions (`--page account`)."""


def fields(field):
    return [
        field(
            "AIHUB_ACCESS_TOKEN",
            "AIhub 访问令牌（PAT）",
            "账户访问令牌",
            sensitive=True,
            required=False,
            help="用于管理 AIhub 账户 API Key、分组与主账号余额提醒；默认合并保存于 ~/.config/aihub-studio/.env，不会覆盖已有 AIHUB_API_KEY。如仅需单次临时操作，可改用进程环境变量注入而不落盘。",
            clear_help="移除本页标明文件中的访问令牌；移除后需重新填写或临时注入方可执行账户管理命令。",
        ),
        field(
            "AIHUB_FEISHU_WEBHOOK_URL",
            "飞书自定义机器人 Webhook（可选）",
            "余额提醒通知",
            sensitive=True,
            required=False,
            advanced=True,
            help="可选：主账号余额低于设定阈值时向飞书群发送脱敏提醒通知（须为官方飞书/Lark HTTPS Hook 地址，例如 https://open.feishu.cn/open-apis/bot/v2/hook/...）。",
            clear_help="移除本页标明文件中的飞书自定义机器人 Webhook 地址。",
        ),
    ]
