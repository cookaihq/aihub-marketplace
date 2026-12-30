/**
 * Pure deterministic classifier and four-element guidance builder for AIhub upstream
 * API Key group errors (zero extra network requests, zero plaintext key exposure).
 */

export const AIHUB_KEYS_CONSOLE_URL = 'https://api.aihubmax.com/keys';
export const RECOMMENDED_KEY_GROUP = 'auto' as const;
export const RECOMMENDED_AUTO_GROUPS: readonly string[] = [];
export const RECOMMENDED_CROSS_GROUP_RETRY = true as const;

export type KeyGroupIssueKind =
  | 'model_not_configured_in_group'
  | 'group_permission_denied'
  | 'group_deprecated'
  | 'auto_groups_not_enabled';

export interface KeyGroupErrorInput {
  httpStatus?: number | null;
  code?: unknown;
  message?: unknown;
  model?: unknown;
}

export interface KeyGroupMatch {
  kind: KeyGroupIssueKind;
  http_status: number;
  code?: string;
  model?: string;
  group?: string;
}

export interface KeyIdentityContext {
  keySource?: string;
  maskedKey?: string;
}

export interface KeyGroupGuidance {
  reason: string;
  advice: string;
  next_step: string;
}

export interface KeyGroupIssue {
  reason: KeyGroupIssueKind;
  http_status: number;
  code?: string;
  model?: string;
  group?: string;
  key_source?: string;
  masked_key?: string;
  console_url: string;
  recommended_group: 'auto';
  recommended_auto_groups: string[];
  recommended_cross_group_retry: true;
  next_step: string;
}

const FIXED_BUILTIN_MODELS = new Set(['elevenlabs/public-voices', 'aihub-file-upload']);

const EXCLUDED_NON_GROUP_CODES = new Set([
  'insufficient_quota',
  'insufficient_user_quota',
  'content_policy_violation',
  'unsupported_parameters',
  'requested_options_unavailable',
  'model_not_support_capability',
  'invalid_api_key',
  'authentication_error',
  'rate_limit_exceeded',
  'storage_quota_exceeded',
  'task_not_found',
]);

const MODEL_NOT_CONFIGURED_PATTERNS = [
  /Model\s+([^\s"'`<>]+)\s+is not configured for any group available to this request/i,
  /当前请求可用的分组中未配置模型\s*([^\s，。；,;"'<>]+)/,
  /目前請求可用的分組中未設定模型\s*([^\s，。；,;"'<>]+)/,
] as const;

const GROUP_DEPRECATED_PATTERNS = [
  /Group\s+([^\s"'`<>.,;]+)\s+has been deprecated/i,
  /分组\s*([^\s，。；,;"'<>]+)\s*已被弃用/,
  /分組\s*([^\s，。；,;"'<>]+)\s*已被棄用/,
] as const;

const GROUP_DENIED_NAMED_PATTERNS = [
  /No permission to access group\s+([^\s"'`<>.,;]+)/i,
  /无权访问\s*([^\s，。；,;"'<>]+)\s*分组/,
  /無權訪問\s*([^\s，。；,;"'<>]+)\s*分組/,
] as const;

const GROUP_DENIED_GENERIC_PATTERNS = [
  /No permission to access this group/i,
  /无权访问该分组/,
  /無權訪問該分組/,
] as const;

function cleanIdentifier(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/^["'`({\[]+|["'`)}\],.;，。；：:]+$/g, '');
  if (!trimmed || trimmed.length > 160 || /[\x00-\x1f\x7f\s]/.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * Precisely classify the 3 upstream AIhub API Key group error contracts:
 * 1) HTTP 404 model_not_found: model not configured for any group available to this request
 * 2) HTTP 403 group permission denied or group deprecated
 * 3) HTTP 503 model_not_found: auto groups is not enabled
 * Never misclassifies ordinary 404s (e.g. task_not_found / route 404) or generic 403 / quota / policy errors.
 */
export function classifyKeyGroupError(input: KeyGroupErrorInput): KeyGroupMatch | undefined {
  const status = typeof input.httpStatus === 'number' ? input.httpStatus : undefined;
  if (status !== 404 && status !== 403 && status !== 503) return undefined;
  const code = typeof input.code === 'string' && input.code.trim() ? input.code.trim() : undefined;
  if (code && EXCLUDED_NON_GROUP_CODES.has(code)) return undefined;
  const message = typeof input.message === 'string' ? input.message : '';
  const fallbackModel = cleanIdentifier(input.model);

  if (status === 404) {
    for (const pattern of MODEL_NOT_CONFIGURED_PATTERNS) {
      const match = pattern.exec(message);
      if (match) {
        const model = cleanIdentifier(match[1]) ?? fallbackModel;
        return {
          kind: 'model_not_configured_in_group',
          http_status: 404,
          code: code ?? 'model_not_found',
          ...(model ? { model } : {}),
        };
      }
    }
    if (code === 'model_not_found' && /group|分组|分組/i.test(message)) {
      return {
        kind: 'model_not_configured_in_group',
        http_status: 404,
        code,
        ...(fallbackModel ? { model: fallbackModel } : {}),
      };
    }
    return undefined;
  }

  if (status === 403) {
    for (const pattern of GROUP_DEPRECATED_PATTERNS) {
      const match = pattern.exec(message);
      if (match) {
        const group = cleanIdentifier(match[1]);
        return {
          kind: 'group_deprecated',
          http_status: 403,
          ...(code ? { code } : {}),
          ...(fallbackModel ? { model: fallbackModel } : {}),
          ...(group ? { group } : {}),
        };
      }
    }
    for (const pattern of GROUP_DENIED_NAMED_PATTERNS) {
      const match = pattern.exec(message);
      if (match) {
        const group = cleanIdentifier(match[1]);
        return {
          kind: 'group_permission_denied',
          http_status: 403,
          ...(code ? { code } : {}),
          ...(fallbackModel ? { model: fallbackModel } : {}),
          ...(group ? { group } : {}),
        };
      }
    }
    for (const pattern of GROUP_DENIED_GENERIC_PATTERNS) {
      if (pattern.test(message)) {
        return {
          kind: 'group_permission_denied',
          http_status: 403,
          ...(code ? { code } : {}),
          ...(fallbackModel ? { model: fallbackModel } : {}),
        };
      }
    }
    return undefined;
  }

  // status === 503
  if ((!code || code === 'model_not_found') && /auto groups is not enabled/i.test(message)) {
    return {
      kind: 'auto_groups_not_enabled',
      http_status: 503,
      code: code ?? 'model_not_found',
      ...(fallbackModel ? { model: fallbackModel } : {}),
    };
  }
  return undefined;
}

export function formatKeySourceDisplay(keySource?: string): string | undefined {
  const trimmed = keySource?.trim();
  if (!trimmed || trimmed === 'missing') return undefined;
  return trimmed === 'environment' ? '进程环境变量（environment）' : trimmed;
}

/**
 * Format active API Key location + console-masked value cleanly without triggering
 * `api_key=` / `token:` redaction patterns in diagnostic evidence sanitizers.
 */
export function formatKeyIdentity(ctx?: KeyIdentityContext): string {
  const source = formatKeySourceDisplay(ctx?.keySource);
  const masked = ctx?.maskedKey?.trim() || undefined;
  if (masked && source) return `当前生效的 AIhub API Key 为 ${masked}（位置：${source}）。`;
  if (masked) return `当前生效的 AIhub API Key 为 ${masked}。`;
  if (source) return `当前生效的 AIhub API Key 位于 ${source}。`;
  return '';
}

export function formatKeyGroupGuidance(match: KeyGroupMatch, ctx?: KeyIdentityContext): KeyGroupGuidance {
  const model = match.model;
  const group = match.group;
  const modelLabel = model ? ` ${model}` : '目标模型';
  const groupLabel = group ? ` ${group} ` : '';
  const nonBuiltinTypoNote = match.kind === 'model_not_configured_in_group' && (!model || !FIXED_BUILTIN_MODELS.has(model))
    ? '如为手动指定模型，也请核对模型 ID 是否拼写正确。'
    : '';

  let reason: string;
  if (match.kind === 'model_not_configured_in_group') {
    reason = `当前 API Key 所属分组未配置模型${modelLabel}，或虽选用了 auto 但自定义的「自动分组顺序」未覆盖该模型。${nonBuiltinTypoNote}`;
  } else if (match.kind === 'group_deprecated') {
    reason = `当前 API Key 绑定的分组${groupLabel}已被弃用或已下线，无法继续访问${model ? `模型 ${model}` : '当前请求模型'}。`;
  } else if (match.kind === 'group_permission_denied') {
    reason = `当前 API Key 所属分组${groupLabel}受限或无权访问，无法继续访问${model ? `模型 ${model}` : '当前请求模型'}。`;
  } else {
    reason = `当前服务端未启用自动分组（auto groups is not enabled），导致当前 API Key 无法按自动分组路由到${model ? `模型 ${model}` : '当前请求模型'}。`;
  }

  const keyIdentity = formatKeyIdentity(ctx);
  const consoleStep = `请前往 AIhub 控制台 ${AIHUB_KEYS_CONSOLE_URL} 找到该 API Key 并修改分组（或使用 aihub-setting 的 key-update 修改）。`;
  const autoGuide = match.kind === 'auto_groups_not_enabled'
    ? '如不熟悉分组配置，建议先在控制台核对账号可用分组或切换为包含目标模型的可用分组；若后续开启自动分组，建议设为 group="auto" 并在控制台点击「恢复全局 Auto」（对应 aihub-setting 设置 group="auto"、auto_groups=[]、cross_group_retry=true）。'
    : '如不熟悉分组配置，建议将该 API Key 的分组修改为 auto，并将「自动分组顺序」设置为完整「全局 Auto」（在控制台点击「恢复全局 Auto」，或通过 aihub-setting 设置 group="auto"、auto_groups=[]、cross_group_retry=true）。';

  const next_step = `${keyIdentity}${consoleStep}${autoGuide}`;
  return { reason, advice: next_step, next_step };
}

export function buildKeyGroupIssue(match: KeyGroupMatch, ctx?: KeyIdentityContext): KeyGroupIssue {
  const guidance = formatKeyGroupGuidance(match, ctx);
  const keySource = ctx?.keySource?.trim() || undefined;
  const maskedKey = ctx?.maskedKey?.trim() || undefined;
  return {
    reason: match.kind,
    http_status: match.http_status,
    ...(match.code ? { code: match.code } : {}),
    ...(match.model ? { model: match.model } : {}),
    ...(match.group ? { group: match.group } : {}),
    ...(keySource ? { key_source: keySource } : {}),
    ...(maskedKey ? { masked_key: maskedKey } : {}),
    console_url: AIHUB_KEYS_CONSOLE_URL,
    recommended_group: RECOMMENDED_KEY_GROUP,
    recommended_auto_groups: [...RECOMMENDED_AUTO_GROUPS],
    recommended_cross_group_retry: RECOMMENDED_CROSS_GROUP_RETRY,
    next_step: guidance.next_step,
  };
}

/** Unified guidance for preflight `/v1/models` unavailability in models/runs/workflow. */
export function buildUnavailableGroupGuidance(modelId: string | undefined, ctx?: KeyIdentityContext): string {
  const keyIdentity = formatKeyIdentity(ctx);
  const modelPart = modelId ? `模型 ${modelId} ` : '目标模型';
  return `${modelPart}不在当前 API Key 的 /v1/models 可见清单中，可能原因：当前 Key 所属分组未包含该模型，或虽选用 auto 但自定义「自动分组顺序」未覆盖该模型。` +
    `${keyIdentity}请前往 AIhub 控制台 ${AIHUB_KEYS_CONSOLE_URL} 修改该 API Key 分组（或通过 aihub-setting 的 key-update 修改）；如不熟悉分组配置，建议将分组修改为 auto，并将「自动分组顺序」设置为完整「全局 Auto」（控制台点击「恢复全局 Auto」，或设置 group="auto"、auto_groups=[]、cross_group_retry=true）。`;
}
