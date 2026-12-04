/** Feishu custom bot Webhook sender for AIhub main-account balance alerts. Never sends secrets. */
import { maskWebhookUrl, validateFeishuWebhookUrl } from './config.js';

export interface FeishuNotificationResult {
  sent: boolean;
  webhook_masked: string;
  http_status?: number;
  response_code?: number;
  error?: string;
}

export interface FeishuBalanceAlertParams {
  webhookUrl: string;
  remainingQuota: number;
  remainingUsd: number | null;
  thresholdUsd?: number;
  thresholdQuota?: number;
  isTest?: boolean;
  keywordPrefix?: string;
  fetchImpl?: typeof fetch;
}

export async function sendFeishuBalanceNotification(params: FeishuBalanceAlertParams): Promise<FeishuNotificationResult> {
  const url = params.webhookUrl.trim();
  const masked = maskWebhookUrl(url);
  if (!validateFeishuWebhookUrl(url)) {
    return {
      sent: false,
      webhook_masked: masked,
      error: 'AIHUB_FEISHU_WEBHOOK_URL 格式无效，须为合法的飞书/Lark 自定义机器人 HTTPS Webhook 地址（https://open.feishu.cn/open-apis/bot/v2/hook/...）。',
    };
  }

  const prefix = params.keywordPrefix?.trim() || '【AIhub 主账号余额提醒】';
  const balanceLine = params.remainingUsd !== null
    ? `当前剩余余额：$${params.remainingUsd.toFixed(4)}（原始额度：${params.remainingQuota}）`
    : `当前剩余额度：${params.remainingQuota}（未取得 quota_per_unit，无法换算美元）`;
  const thresholdLine = params.thresholdUsd !== undefined
    ? `预警阈值：$${params.thresholdUsd.toFixed(2)}`
    : params.thresholdQuota !== undefined
      ? `预警阈值：${params.thresholdQuota} 额度`
      : '';
  const bodyLines = params.isTest
    ? [
        `${prefix}（测试通知）`,
        balanceLine,
        ...(thresholdLine ? [thresholdLine] : []),
        '说明：本消息用于验证 AIhub Studio 飞书机器人提醒通道，不含任何密钥或访问令牌。',
      ]
    : [
        prefix,
        balanceLine,
        ...(thresholdLine ? [thresholdLine] : []),
        '提示：主账号余额已低于设定阈值，所有共享该主账号的子 API Key 均从主账号扣费，请及时登录 AIhub 控制台充值以免影响正常调用。',
      ];

  const payload = {
    msg_type: 'text',
    content: { text: bodyLines.join('\n') },
  };

  const doFetch = params.fetchImpl ?? fetch;
  try {
    const response = await doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { /* Non-JSON handled below. */ }
    const feishuCode = typeof parsed.code === 'number'
      ? parsed.code
      : typeof parsed.StatusCode === 'number'
        ? parsed.StatusCode
        : undefined;
    if (!response.ok || (feishuCode !== undefined && feishuCode !== 0)) {
      const msg = typeof parsed.msg === 'string' ? parsed.msg : typeof parsed.StatusMessage === 'string' ? parsed.StatusMessage : `HTTP ${response.status}`;
      return {
        sent: false,
        webhook_masked: masked,
        http_status: response.status,
        ...(feishuCode !== undefined ? { response_code: feishuCode } : {}),
        error: `飞书机器人推送失败：${msg}（如机器人开启了自定义关键词，请确认文案已包含对应关键词，如 AIhub / 余额）。`,
      };
    }
    return {
      sent: true,
      webhook_masked: masked,
      http_status: response.status,
      ...(feishuCode !== undefined ? { response_code: feishuCode } : {}),
    };
  } catch (error) {
    return {
      sent: false,
      webhook_masked: masked,
      error: `飞书机器人网络请求失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
