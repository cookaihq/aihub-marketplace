/**
 * New API account/token management client authenticated exclusively via PAT (`AIHUB_ACCESS_TOKEN`).
 * Strictly isolated from `AIHUB_API_KEY`: only talks to `/api/user/*`, `/api/token/*`, `/api/status`.
 */
import { maskSecret, redact, type LoadedAccountConfig } from './config.js';

export interface AccountToken {
  id: number;
  user_id?: number;
  key?: string;
  status: number;
  name: string;
  created_time?: number;
  accessed_time?: number;
  expired_time: number;
  remain_quota: number;
  unlimited_quota: boolean;
  used_quota?: number;
  model_limits_enabled?: boolean;
  model_limits?: string;
  allow_ips?: string;
  group?: string;
  auto_groups?: string[];
  cross_group_retry?: boolean;
  allow_user_quota_query?: boolean;
  [key: string]: unknown;
}

export interface AccountUserSelf {
  id: number;
  username?: string;
  display_name?: string;
  quota: number;
  used_quota?: number;
  group?: string;
  status?: number;
  [key: string]: unknown;
}

export interface AccountGroupInfo {
  desc?: string;
  ratio?: number;
  [key: string]: unknown;
}

export interface AutoGroupsConfig {
  max_count?: number;
  groups?: string[];
  [key: string]: unknown;
}

export interface SystemStatusInfo {
  quota_per_unit?: number;
  display_in_currency?: boolean;
  quota_display_type?: string;
  [key: string]: unknown;
}

export class AccountApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly missingScope?: string,
    readonly ambiguous = false,
  ) {
    super(message);
    this.name = 'AccountApiError';
  }
}

const KNOWN_SCOPES = ['profile:read', 'api_key:read', 'api_key:write', 'api_key:reveal'] as const;
const SCOPE_UI_LABELS: Record<string, string> = {
  'profile:read': '个人资料 → 查看',
  'api_key:read': 'API 密钥 → 查看',
  'api_key:write': 'API 密钥 → 编辑',
  'api_key:reveal': 'API 密钥 → 查看完整密钥',
};
const ALLOWED_PATH_PREFIXES = ['/api/user/', '/api/token', '/api/status'];
const REQUEST_TIMEOUT_MS = 30_000;

function extractMissingScope(body: Record<string, unknown>, message: string): string | undefined {
  const data = body.data && typeof body.data === 'object' ? body.data as Record<string, unknown> : {};
  for (const candidate of [body.required_scope, body.missing_scope, body.scope, data.required_scope, data.missing_scope, data.scope]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  for (const scope of KNOWN_SCOPES) {
    if (message.includes(scope)) return scope;
  }
  return undefined;
}

function normalizeToken(raw: Record<string, unknown>): AccountToken {
  let autoGroups: string[] = [];
  if (Array.isArray(raw.auto_groups)) {
    autoGroups = raw.auto_groups.filter((g): g is string => typeof g === 'string' && g.trim().length > 0);
  } else if (typeof raw.auto_groups === 'string' && raw.auto_groups.trim()) {
    try {
      const parsed = JSON.parse(raw.auto_groups);
      if (Array.isArray(parsed)) autoGroups = parsed.filter((g): g is string => typeof g === 'string');
    } catch {
      autoGroups = raw.auto_groups.split(',').map(s => s.trim()).filter(Boolean);
    }
  }
  return {
    ...raw,
    id: Number(raw.id),
    status: Number(raw.status ?? 1),
    name: String(raw.name ?? ''),
    expired_time: typeof raw.expired_time === 'number' ? raw.expired_time : -1,
    remain_quota: typeof raw.remain_quota === 'number' ? raw.remain_quota : 0,
    unlimited_quota: Boolean(raw.unlimited_quota),
    group: typeof raw.group === 'string' ? raw.group : '',
    auto_groups: autoGroups,
    cross_group_retry: Boolean(raw.cross_group_retry),
    allow_user_quota_query: Boolean(raw.allow_user_quota_query),
    model_limits_enabled: Boolean(raw.model_limits_enabled),
    model_limits: typeof raw.model_limits === 'string' ? raw.model_limits : '',
  };
}

export class AccountClient {
  constructor(private readonly cfg: Pick<LoadedAccountConfig, 'baseUrl' | 'accessToken'>) {}

  private async request<T>(method: string, path: string, body?: unknown, opts: { requireAuth?: boolean; isWrite?: boolean } = {}): Promise<T> {
    if (!ALLOWED_PATH_PREFIXES.some(prefix => path.startsWith(prefix))) {
      throw new AccountApiError(`PAT 账户客户端禁止访问业务路径 ${path}（仅允许 /api/user/*、/api/token/*、/api/status）。`, 0, 'invalid_endpoint');
    }
    const requireAuth = opts.requireAuth ?? true;
    const isWrite = opts.isWrite ?? !['GET', 'HEAD'].includes(method.toUpperCase());
    const url = `${this.cfg.baseUrl}${path}`;
    const headers: Record<string, string> = {};
    // Wire contract (Spec 5.3): PAT sends ONLY Authorization: Bearer <PAT>, no New-Api-User header.
    if (requireAuth && this.cfg.accessToken) {
      headers.Authorization = `Bearer ${this.cfg.accessToken}`;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      const msg = redact(error instanceof Error ? error.message : String(error), [this.cfg.accessToken]);
      throw new AccountApiError(
        `请求账户接口失败（${method} ${path}）：${msg}${isWrite ? '。写入结果不明，请先查询确认状态，切勿盲目重试。' : ''}`,
        0,
        isWrite ? 'ambiguous' : 'network_error',
        undefined,
        isWrite,
      );
    }

    let parsed: Record<string, unknown> = {};
    try { parsed = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { /* Non-JSON handled below. */ }

    const rawMsg = typeof parsed.message === 'string' && parsed.message.trim()
      ? parsed.message.trim()
      : typeof (parsed.error as Record<string, unknown> | undefined)?.message === 'string'
        ? String((parsed.error as Record<string, unknown>).message)
        : text.slice(0, 300);
    const cleanMsg = redact(rawMsg, [this.cfg.accessToken]);
    const code = typeof parsed.code === 'string'
      ? parsed.code
      : typeof (parsed.error as Record<string, unknown> | undefined)?.code === 'string'
        ? String((parsed.error as Record<string, unknown>).code)
        : undefined;

    if (!response.ok || parsed.success === false) {
      const status = response.status;
      if (status === 401) {
        throw new AccountApiError(
          `访问令牌（PAT，${maskSecret(this.cfg.accessToken)}）认证失败或已过期（HTTP 401）：${cleanMsg}。请前往 https://api.aihubmax.com/security（「安全与访问 → 访问令牌」）检查或重新创建令牌，并通过独立账户页更新。`,
          401,
          code ?? 'unauthorized',
        );
      }
      if (status === 403 && code === 'ACCESS_TOKEN_SCOPE_DENIED') {
        const scope = extractMissingScope(parsed, cleanMsg);
        const uiLabel = scope && SCOPE_UI_LABELS[scope] ? `「${SCOPE_UI_LABELS[scope]}」（\`${scope}\`）` : (scope ? ` \`${scope}\`` : '');
        throw new AccountApiError(
          `当前访问令牌缺少必需权限${uiLabel}（ACCESS_TOKEN_SCOPE_DENIED）。请打开 https://api.aihubmax.com/security 点击「+ 创建访问令牌」，在「权限 → 个人」中按需点亮对应按钮（余额查询：个人资料→查看；API 密钥管理：个人资料→查看、API 密钥→查看/编辑/查看完整密钥）后更新配置。`,
          403,
          'ACCESS_TOKEN_SCOPE_DENIED',
          scope,
        );
      }
      const ambiguous = isWrite && (status >= 500 || status === 429);
      throw new AccountApiError(
        `账户接口调用失败（HTTP ${status}，${method} ${path}）：${cleanMsg}${ambiguous ? '。写入结果不明，请先查询核对，勿重复提交。' : ''}`,
        status,
        code,
        undefined,
        ambiguous,
      );
    }

    return parsed as T;
  }

  async getStatus(): Promise<SystemStatusInfo> {
    const res = await this.request<{ data?: SystemStatusInfo }>('GET', '/api/status', undefined, { requireAuth: false });
    const data = res.data ?? (res as unknown as SystemStatusInfo);
    return data ?? {};
  }

  async getSelf(): Promise<AccountUserSelf> {
    const res = await this.request<{ data?: AccountUserSelf }>('GET', '/api/user/self');
    if (!res.data || typeof res.data.quota !== 'number') {
      throw new AccountApiError('获取主账号信息失败：响应缺少有效的用户额度字段。', 502, 'invalid_response');
    }
    return res.data;
  }

  async getUserGroups(): Promise<Record<string, AccountGroupInfo>> {
    const res = await this.request<{ data?: Record<string, AccountGroupInfo> }>('GET', '/api/user/self/groups');
    if (!res.data || typeof res.data !== 'object' || Array.isArray(res.data)) {
      return {};
    }
    return res.data;
  }

  async getAutoGroups(): Promise<AutoGroupsConfig> {
    const res = await this.request<{ data?: AutoGroupsConfig | string[] }>('GET', '/api/token/auto-groups');
    if (Array.isArray(res.data)) return { groups: res.data };
    return (res.data && typeof res.data === 'object') ? res.data : {};
  }

  async listTokens(maxPages = 50, pageSize = 100): Promise<AccountToken[]> {
    const all: AccountToken[] = [];
    const seen = new Set<number>();
    for (let page = 0; page < maxPages; page++) {
      const res = await this.request<{ data?: unknown }>('GET', `/api/token/?p=${page}&size=${pageSize}`);
      const payload = res.data;
      const items: unknown[] = Array.isArray(payload)
        ? payload
        : payload && typeof payload === 'object' && Array.isArray((payload as Record<string, unknown>).items)
          ? (payload as Record<string, unknown>).items as unknown[]
          : [];
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue;
        const token = normalizeToken(raw as Record<string, unknown>);
        if (!seen.has(token.id)) {
          seen.add(token.id);
          all.push(token);
        }
      }
      if (items.length < pageSize) break;
    }
    return all;
  }

  async searchTokens(keyword: string): Promise<AccountToken[]> {
    const res = await this.request<{ data?: unknown }>('GET', `/api/token/search?keyword=${encodeURIComponent(keyword)}`);
    const payload = res.data;
    const items: unknown[] = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && Array.isArray((payload as Record<string, unknown>).items)
        ? (payload as Record<string, unknown>).items as unknown[]
        : [];
    return items.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')).map(normalizeToken);
  }

  async getToken(id: number): Promise<AccountToken> {
    const res = await this.request<{ data?: Record<string, unknown> }>('GET', `/api/token/${id}`);
    if (!res.data || typeof res.data !== 'object') {
      throw new AccountApiError(`未找到 ID 为 ${id} 的 API Key。`, 404, 'not_found');
    }
    return normalizeToken(res.data);
  }

  async createToken(payload: Record<string, unknown>): Promise<AccountToken | null> {
    const res = await this.request<{ data?: Record<string, unknown> }>('POST', '/api/token/', payload, { isWrite: true });
    if (res.data && typeof res.data === 'object' && res.data.id !== undefined) {
      return normalizeToken(res.data);
    }
    return null;
  }

  /**
   * Retrieve plaintext key via `POST /api/token/{id}/key`.
   * Wire contract (Spec 5.3): returns `{ data: { key } }` with `sk-` prefix; defensively prepends `sk-` if absent.
   */
  async revealTokenKey(id: number): Promise<string> {
    const res = await this.request<{ data?: { key?: unknown } | string; key?: unknown }>('POST', `/api/token/${id}/key`, undefined, { isWrite: false });
    const rawKey = typeof res.data === 'object' && res.data && typeof res.data.key === 'string'
      ? res.data.key
      : typeof res.data === 'string'
        ? res.data
        : typeof res.key === 'string'
          ? res.key
          : '';
    const trimmed = rawKey.trim();
    if (!trimmed) {
      throw new AccountApiError(`未能从服务端获取 API Key（id=${id}）明文。`, 502, 'invalid_response');
    }
    return trimmed.startsWith('sk-') ? trimmed : `sk-${trimmed}`;
  }

  /** Wire contract (Spec 5.3): `PUT /api/token/` with `{ id, ... }`. */
  async updateToken(payload: Record<string, unknown> & { id: number }): Promise<AccountToken | null> {
    const res = await this.request<{ data?: Record<string, unknown> }>('PUT', '/api/token/', payload, { isWrite: true });
    return res.data && typeof res.data === 'object' ? normalizeToken(res.data) : null;
  }

  /** Wire contract (Spec 5.3): `PUT /api/token/?status_only=true` with `{ id, status }`. */
  async updateTokenStatus(id: number, status: 1 | 2): Promise<void> {
    await this.request('PUT', '/api/token/?status_only=true', { id, status }, { isWrite: true });
  }

  async deleteToken(id: number): Promise<void> {
    await this.request('DELETE', `/api/token/${id}`, undefined, { isWrite: true });
  }
}
