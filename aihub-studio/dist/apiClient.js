/** HTTP contracts for AIhub Studio 8.0.0: V3 unified task protocol + Gemini Native + OpenAI Image + Pricing metadata. */
import { AIHUB_SERVICE_URL, maskApiKey } from './config.js';
import { randomUUID } from 'node:crypto';
import { observeExchange, observeRequestError, observeTerminalTask } from './diagnostics.js';
import { redactEvidence } from './diagnosticEvidence.js';
import { FILE_UPLOAD_ENDPOINT, FileUploadBody, prepareFileUpload, UPLOAD_TIMEOUT_MS, verifiedReceipt } from './fileUpload.js';
import { AIHUB_KEYS_CONSOLE_URL, buildKeyGroupIssue, classifyKeyGroupError, formatKeyGroupGuidance, } from './keyGroupError.js';
export { AIHUB_KEYS_CONSOLE_URL, buildKeyGroupIssue, classifyKeyGroupError, formatKeyGroupGuidance, };
/** ambiguous=true means the caller must not submit the same write again automatically. */
export class ApiError extends Error {
    status;
    type;
    code;
    requestId;
    ambiguous;
    retryable;
    details;
    retryNotBefore;
    constructor(message, status, type, code, requestId, ambiguous = false, retryable = false, details, retryNotBefore) {
        super(message);
        this.status = status;
        this.type = type;
        this.code = code;
        this.requestId = requestId;
        this.ambiguous = ambiguous;
        this.retryable = retryable;
        this.details = details;
        this.retryNotBefore = retryNotBefore;
        this.name = 'ApiError';
    }
}
/** Polling expiry preserves the paid task handle and its latest known response. */
export class PollBudgetExceededError extends ApiError {
    taskId;
    lastTask;
    constructor(taskId, lastTask) {
        super(`任务 ${taskId} 已达到等待时限；任务可能仍在运行，请用 task_id 查询，勿重新提交。`, 0, 'polling', 'poll_budget_exhausted');
        this.taskId = taskId;
        this.lastTask = lastTask;
        this.name = 'PollBudgetExceededError';
    }
}
const MAX_ATTEMPTS = 3;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_REQUEST_BUDGET_MS = 120_000;
const POLL_INTERVAL_MS = 5_000;
const TASK_QUERY_TIMEOUT_MS = 15_000;
const MAX_POLL_FAILURES = 3;
const BATCH_FETCH_LIMIT = 50;
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const V3_STATUSES = new Set(['SUBMITTED', 'QUEUED', 'IN_PROGRESS', 'SUCCESS', 'FAILURE']);
const TRANSIENT_CODES = new Set([
    'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);
function errorChain(error) {
    const chain = [];
    for (let current = error, depth = 0; current && typeof current === 'object' && depth < 8; depth++) {
        const detail = current;
        chain.push(detail);
        current = detail.cause;
    }
    return chain;
}
function isPreSendNetworkError(error) {
    // A timeout during connect does not prove that no bytes reached the service.
    // ADR 0006 only permits DNS resolution failure and connection refusal here.
    return errorChain(error).some(({ code }) => code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNREFUSED');
}
function isTransientNetworkError(error) {
    return errorChain(error).some(({ name, code, message }) => name === 'TimeoutError' || name === 'AbortError' || (code !== undefined && TRANSIENT_CODES.has(code)) ||
        (name === 'TypeError' && (message === 'fetch failed' || message === 'terminated')));
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function retryAfterMs(response) {
    const raw = response.headers.get('retry-after')?.trim();
    if (!raw)
        return undefined;
    const seconds = Number(raw);
    if (!Number.isNaN(seconds)) {
        return Number.isFinite(seconds) && seconds >= 0 && seconds <= Number.MAX_SAFE_INTEGER / 1_000
            ? seconds * 1_000
            : undefined;
    }
    if (!/[A-Za-z]{3},/.test(raw))
        return undefined;
    const date = Date.parse(raw);
    return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}
function retryDelayMs(response, failedAttempt) {
    return (response?.status === 429 ? retryAfterMs(response) : undefined) ?? 1_000 * 2 ** failedAttempt;
}
function uploadRetryNotBefore(fileBody, response) {
    const delay = fileBody ? retryAfterMs(response) : undefined;
    return delay === undefined ? undefined : Math.min(8.64e15, Date.now() + delay);
}
/** Normalize and strictly validate a V3 task envelope without stripping entity ID prefixes. */
export function normalizeV3Task(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;
    const rec = raw;
    const taskId = typeof rec.task_id === 'string' && rec.task_id.trim() ? rec.task_id.trim() : '';
    const rawStatus = typeof rec.status === 'string' ? rec.status.trim().toUpperCase() : '';
    let normalizedStatus = rawStatus;
    if (rawStatus === 'NOT_START' || (typeof rec.status === 'string' && !rawStatus))
        normalizedStatus = 'SUBMITTED';
    if (rawStatus === 'UNKNOWN')
        normalizedStatus = 'IN_PROGRESS';
    if (!taskId || !V3_STATUSES.has(normalizedStatus))
        return null;
    const status = normalizedStatus;
    const data = rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)
        ? rec.data
        : rec.data === null ? null : undefined;
    const failReason = typeof rec.fail_reason === 'string' && rec.fail_reason.trim() ? rec.fail_reason.trim() : undefined;
    const usage = rec.usage && typeof rec.usage === 'object' && !Array.isArray(rec.usage)
        ? rec.usage
        : data?.usage && typeof data.usage === 'object' && !Array.isArray(data.usage)
            ? data.usage
            : undefined;
    let error = rec.error && typeof rec.error === 'object' && !Array.isArray(rec.error)
        ? rec.error
        : undefined;
    if (status === 'FAILURE' && !error && failReason) {
        error = { message: failReason };
    }
    return {
        ...rec,
        task_id: taskId,
        id: taskId,
        status,
        model: typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim() : undefined,
        ...(data !== undefined ? { data } : {}),
        ...(failReason !== undefined ? { fail_reason: failReason } : {}),
        ...(usage ? { usage } : {}),
        ...(error !== undefined ? { error } : {}),
    };
}
export class AihubmaxClient {
    cfg;
    evidence = new WeakMap();
    constructor(cfg) {
        this.cfg = cfg;
    }
    get baseUrl() {
        return this.cfg.baseUrl;
    }
    evidenceFor(value) {
        return value && typeof value === 'object' ? this.evidence.get(value) : undefined;
    }
    async request(method, path, body, opts = {}) {
        if (path.startsWith('/e/v1/')) {
            throw new ApiError('旧版 /e/v1 接口已在 aihub-studio 8.0.0 彻底退役，请使用 V3 协议。', 0, 'validation', 'legacy_ev1_retired');
        }
        opts = { ...opts, deadline: opts.deadline ?? Date.now() + DEFAULT_REQUEST_BUDGET_MS };
        const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2_147_483_647) {
            throw new ApiError('timeoutMs 必须是大于 0 且不超过 2147483647 的毫秒数。', 0, 'validation', 'invalid_timeout');
        }
        if (opts.deadline !== undefined && !Number.isFinite(opts.deadline)) {
            throw new ApiError('deadline 必须是有限的绝对毫秒时间戳。', 0, 'validation', 'invalid_deadline');
        }
        const fileBody = body instanceof FileUploadBody ? body : undefined;
        const errorStage = opts.stage ?? (fileBody ? 'upload' : undefined);
        const multipart = body instanceof FormData;
        const serializedBody = multipart ? body : fileBody || body === undefined ? undefined : JSON.stringify(body);
        const evidenceBody = fileBody?.evidence ?? (multipart ? Object.fromEntries([...body.entries()].map(([key, value]) => [key, typeof value === 'string' ? value : { filename: value.name, size: value.size, type: value.type }])) : body);
        const policy = opts.retry ?? (IDEMPOTENT_METHODS.has(method.toUpperCase()) ? 'idempotent' : 'non-idempotent');
        const isWrite = policy === 'non-idempotent';
        const url = `${this.cfg.baseUrl}${path}`;
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            const remaining = opts.deadline === undefined ? timeout : opts.deadline - Date.now();
            if (remaining <= 0)
                throw this.deadlineError(method, path);
            const timeoutMs = Math.max(1, Math.floor(Math.min(timeout, remaining)));
            let response;
            let text;
            const started = Date.now();
            const headers = {
                ...(!opts.anonymous && this.cfg.apiKey ? { Authorization: `Bearer ${this.cfg.apiKey}` } : {}),
                ...fileBody?.headers,
                ...(!multipart && serializedBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...(opts.headers ?? {}),
            };
            const capture = async (responseBody, retry = false, timeoutStage = null) => {
                const delay = retry ? retryDelayMs(response, attempt) : null;
                const scheduled = retry && (opts.deadline === undefined || delay < opts.deadline - Date.now());
                return observeExchange(redactEvidence({ id: randomUUID(), at: new Date(started).toISOString(), method, url,
                    elapsed_ms: Date.now() - started, attempt: attempt + 1, max_attempts: MAX_ATTEMPTS, retry_policy: policy,
                    retry_scheduled: scheduled, retry_delay_ms: scheduled ? delay : null, timeout_ms: timeoutMs, timeout_stage: timeoutStage,
                    request: { headers, body: evidenceBody ?? null, query: Object.fromEntries([...new URL(url).searchParams.keys()].map(key => [key, new URL(url).searchParams.getAll(key)])) },
                    response: { http_status: response?.status ?? null, headers: response ? Object.fromEntries(response.headers.entries()) : {}, body: responseBody },
                }, [this.cfg.apiKey]));
            };
            try {
                const signal = AbortSignal.timeout(timeoutMs);
                const requestBody = fileBody
                    ? { body: fileBody.open(signal), duplex: 'half', redirect: 'error' }
                    : serializedBody === undefined ? {} : { body: serializedBody };
                response = await fetch(url, {
                    method,
                    headers,
                    ...requestBody,
                    signal,
                });
                text = await response.text();
            }
            catch (cause) {
                if (response && response.status >= 400 && response.status < 500 && response.status !== 429) {
                    const error = this.toApiError(response.status, '服务端拒绝请求，错误响应体未完整收到。', false, response.headers.get('x-request-id') ?? undefined, uploadRetryNotBefore(fileBody, response));
                    await observeRequestError(error, method, path, await capture(null), errorStage);
                    throw error;
                }
                const definitelyNotSent = !response && isPreSendNetworkError(cause);
                const ambiguous = isWrite && !definitelyNotSent;
                const retryable = isTransientNetworkError(cause) && (!isWrite || definitelyNotSent);
                const detail = errorChain(cause).map((item) => item.code ?? item.message).filter(Boolean).join('; ');
                const error = new ApiError(this.redact(`网络请求失败（${method} ${path}）：${detail || '未收到完整响应'}。` +
                    (ambiguous ? '写入结果不明，请勿自动重新提交。' : '')), response?.status ?? 0, 'network', ambiguous ? 'ambiguous' : 'network_error', undefined, ambiguous, retryable);
                const timeoutStage = errorChain(cause).some(item => /timeout|abort/i.test(`${item.name} ${item.code}`))
                    ? (response ? 'response_body' : 'request_before_response_headers') : null;
                await observeRequestError(error, method, path, await capture(null, retryable && attempt + 1 < MAX_ATTEMPTS, timeoutStage), errorStage);
                if (retryable && attempt + 1 < MAX_ATTEMPTS) {
                    await this.waitForRetry(retryDelayMs(response, attempt), attempt, error, opts);
                    continue;
                }
                throw error;
            }
            if (response.ok) {
                let parsed;
                try {
                    if (!text)
                        throw new Error('empty response');
                    parsed = JSON.parse(text);
                }
                catch {
                    const error = new ApiError(this.redact(`服务端返回了非 JSON 响应（HTTP ${response.status}，${method} ${path}）。` +
                        `服务地址固定为 ${AIHUB_SERVICE_URL}，请检查网络代理或服务响应。` +
                        (isWrite ? '写入结果不明，请勿自动重新提交。' : '')), response.status, 'protocol', 'invalid_response', undefined, isWrite);
                    await observeRequestError(error, method, path, await capture(text), errorStage);
                    throw error;
                }
                const evidence = await capture(parsed);
                if (parsed && typeof parsed === 'object')
                    this.evidence.set(parsed, evidence);
                opts.onResponseHeaders?.(response.headers);
                return parsed;
            }
            const ambiguous = isWrite && (response.status >= 500 || response.status === 429);
            const error = this.toApiError(response.status, text, ambiguous, response.headers.get('x-request-id') ?? undefined, uploadRetryNotBefore(fileBody, response));
            let responseBody = text;
            try {
                responseBody = JSON.parse(text);
            }
            catch { /* Preserve non-JSON response as text. */ }
            await observeRequestError(error, method, path, await capture(responseBody, error.retryable && !isWrite && attempt + 1 < MAX_ATTEMPTS), errorStage);
            if (error.retryable && !isWrite && attempt + 1 < MAX_ATTEMPTS) {
                await this.waitForRetry(retryDelayMs(response, attempt), attempt, error, opts);
                continue;
            }
            throw error;
        }
        throw new ApiError('请求尝试次数已耗尽。', 0);
    }
    /** Fetch public model catalog JSON/Markdown with optional ETag revalidation. */
    async fetchPublicAsset(path, opts = {}) {
        const url = `${this.cfg.baseUrl}${path}`;
        const timeoutMs = opts.timeoutMs ?? 15_000;
        const headers = {};
        if (opts.etag)
            headers['If-None-Match'] = opts.etag;
        const response = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
        if (response.status === 304) {
            await response.body?.cancel().catch(() => { });
            return { status: 304, etag: response.headers.get('etag') ?? opts.etag, text: '' };
        }
        const text = await response.text();
        if (!response.ok) {
            throw this.toApiError(response.status, text, false, response.headers.get('x-request-id') ?? undefined);
        }
        return { status: 200, etag: response.headers.get('etag') ?? undefined, text };
    }
    deadlineError(method, path) {
        return new ApiError(this.redact(`请求已达到截止时间（${method} ${path}）。`), 0, 'timeout', 'deadline_exceeded');
    }
    async waitForRetry(ms, failedAttempt, error, opts) {
        const remaining = opts.deadline === undefined ? Number.POSITIVE_INFINITY : opts.deadline - Date.now();
        if (ms >= remaining)
            throw error;
        console.error(this.redact(`[aihub] 重试 ${failedAttempt + 2}/${MAX_ATTEMPTS}，等待 ${ms / 1000}s；${error.message}`));
        await sleep(ms);
    }
    redact(value) {
        return redactEvidence(value, [this.cfg.apiKey]);
    }
    toApiError(status, text, ambiguous, headerRequestId, retryNotBefore) {
        let message = this.redact(text).slice(0, 400);
        let type;
        let code;
        let details;
        let requestId = headerRequestId;
        let hintText = '';
        try {
            const parsed = JSON.parse(text);
            if (parsed?.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)) {
                details = redactEvidence(parsed.error, [this.cfg.apiKey]);
                if (typeof parsed.error.message === 'string')
                    message = this.redact(parsed.error.message).slice(0, 400);
                if (typeof parsed.error.type === 'string')
                    type = this.redact(parsed.error.type);
                if (typeof parsed.error.code === 'string')
                    code = this.redact(parsed.error.code);
                requestId ??= /request_id:\s*([\w-]+)/.exec(message)?.[1];
                const hint = details.hint;
                if (hint && typeof hint === 'object' && !Array.isArray(hint)) {
                    const h = hint;
                    const parts = [];
                    if (Array.isArray(h.omit_params) && h.omit_params.length)
                        parts.push(`建议移除参数：${h.omit_params.join(', ')}`);
                    if (h.adjust_params && typeof h.adjust_params === 'object' && Object.keys(h.adjust_params).length) {
                        parts.push(`建议调整参数：${JSON.stringify(h.adjust_params)}`);
                    }
                    if (parts.length)
                        hintText = `（${parts.join('；')}）`;
                }
            }
            else if (typeof parsed?.fail_reason === 'string' && parsed.fail_reason.trim()) {
                message = this.redact(parsed.fail_reason).slice(0, 400);
            }
        }
        catch { /* Preserve non-JSON rejection with HTTP status. */ }
        const hints = {
            401: '服务拒绝本次凭证认证，请核对生效来源。',
            402: '服务因付费或额度限制拒绝请求，具体原因需核实。',
            403: '服务拒绝本次访问，具体权限范围需核实。',
            404: '请求资源不存在。',
            422: '参数或模型不可用，请重新查询模型与参数说明。',
            429: '服务端限流。',
        };
        const groupMatch = classifyKeyGroupError({ httpStatus: status, code, message });
        if (groupMatch) {
            const cfgSources = this.cfg.sources;
            const guidance = formatKeyGroupGuidance(groupMatch, {
                keySource: cfgSources?.AIHUB_API_KEY,
                maskedKey: this.cfg.apiKey ? maskApiKey(this.cfg.apiKey) : undefined,
            });
            const effectiveAmbiguous = groupMatch.kind === 'auto_groups_not_enabled' ? false : ambiguous;
            return new ApiError(this.redact(`请求失败（HTTP ${status}）：${message}${hintText}。${guidance.reason}${guidance.next_step}`), status, type, code ?? groupMatch.code, requestId ? this.redact(requestId) : undefined, effectiveAmbiguous, false, details, retryNotBefore);
        }
        return new ApiError(this.redact(`请求失败（HTTP ${status}）：${hints[status] ?? ''}${message}${hintText}` +
            (ambiguous ? ' 写入结果不明，请勿自动重新提交。' : '')), status, type, code, requestId ? this.redact(requestId) : undefined, ambiguous, !ambiguous && (status === 429 || status >= 500), details, retryNotBefore);
    }
    /** Protocol 1: V3 unified async/sync task submission (`POST /v3/task/submit`). */
    async submitV3Task(model, input, opts) {
        const body = {
            model,
            input,
            ...(opts?.notify_hook ? { notify_hook: opts.notify_hook } : {}),
        };
        const raw = await this.request('POST', '/v3/task/submit', body, { retry: 'non-idempotent', ...opts });
        let task = normalizeV3Task(raw);
        if (!task && raw && typeof raw === 'object' && 'task_id' in raw &&
            typeof raw.task_id === 'string' && raw.task_id.trim()) {
            const id = raw.task_id.trim();
            const error = new ApiError('提交已返回任务 ID，状态无法识别，请按原任务 ID 查询。', this.evidenceFor(raw)?.response.http_status ?? 0, 'protocol', 'invalid_response');
            await observeRequestError(error, 'POST', '/v3/task/submit', this.evidenceFor(raw));
            task = { task_id: id, id, status: 'SUBMITTED' };
        }
        if (!task) {
            const error = new ApiError('生成请求未返回有效的 V3 任务 ID 与状态；写入结果不明，请勿自动重新提交。', this.evidenceFor(raw)?.response.http_status ?? 0, 'protocol', 'invalid_response', undefined, true);
            await observeRequestError(error, 'POST', '/v3/task/submit', this.evidenceFor(raw));
            throw error;
        }
        task.model = model;
        await observeTerminalTask(task, this.evidenceFor(raw));
        return task;
    }
    /** Single V3 task status query (`GET /v3/task/{task_id}`). */
    async getTask(taskId, opts) {
        const path = `/v3/task/${encodeURIComponent(taskId)}`;
        const raw = await this.request('GET', path, undefined, { stage: 'query', ...opts });
        const task = normalizeV3Task(raw);
        if (!task || task.task_id !== taskId) {
            const error = new ApiError('任务查询响应缺少有效 task_id 或 V3 状态，请保留原 task_id 后再次查询。', this.evidenceFor(raw)?.response.http_status ?? 0, 'protocol', 'invalid_response');
            await observeRequestError(error, 'GET', path, this.evidenceFor(raw), 'query');
            throw error;
        }
        await observeTerminalTask(task, this.evidenceFor(raw));
        return task;
    }
    /** Batch V3 task status query (`POST /v3/task/fetch`, 1..50 IDs per batch). */
    async fetchTasks(taskIds, opts) {
        const unique = [...new Set(taskIds.filter(id => typeof id === 'string' && id.trim()))];
        if (!unique.length)
            return [];
        const results = [];
        for (let i = 0; i < unique.length; i += BATCH_FETCH_LIMIT) {
            const chunk = unique.slice(i, i + BATCH_FETCH_LIMIT);
            const raw = await this.request('POST', '/v3/task/fetch', { ids: chunk }, { retry: 'idempotent', stage: 'query', ...opts });
            if (!raw || !Array.isArray(raw.tasks)) {
                const error = new ApiError('批量任务查询响应缺少 tasks 数组，请稍后重试查询。', this.evidenceFor(raw)?.response.http_status ?? 0, 'protocol', 'invalid_response');
                await observeRequestError(error, 'POST', '/v3/task/fetch', this.evidenceFor(raw), 'query');
                throw error;
            }
            const remaining = new Set(chunk);
            const batch = [];
            for (const item of raw.tasks) {
                const task = normalizeV3Task(item);
                if (!task || !remaining.delete(task.task_id))
                    break;
                batch.push(task);
            }
            if (remaining.size || batch.length !== raw.tasks.length) {
                const error = new ApiError('批量查询返回的任务 ID 或状态与请求不一致，请用原任务 ID 单条查询。', this.evidenceFor(raw)?.response.http_status ?? 0, 'protocol', 'invalid_response');
                await observeRequestError(error, 'POST', '/v3/task/fetch', this.evidenceFor(raw), 'query');
                throw error;
            }
            for (const task of batch) {
                await observeTerminalTask(task, this.evidenceFor(raw));
                results.push(task);
            }
        }
        return results;
    }
    async pollTask(taskId, waitSeconds, onPoll) {
        if (!Number.isFinite(waitSeconds) || waitSeconds < 0) {
            throw new ApiError('waitSeconds 必须是大于或等于 0 的有限秒数。', 0, 'validation', 'invalid_wait');
        }
        const deadline = Date.now() + waitSeconds * 1000;
        if (!Number.isFinite(deadline)) {
            throw new ApiError('waitSeconds 超出可表示的时间范围。', 0, 'validation', 'invalid_wait');
        }
        let lastTask;
        let failures = 0;
        while (Date.now() < deadline) {
            try {
                lastTask = await this.getTask(taskId, { timeoutMs: TASK_QUERY_TIMEOUT_MS, deadline });
                failures = 0;
                await onPoll?.(lastTask);
                if (lastTask.status === 'SUCCESS' || lastTask.status === 'FAILURE')
                    return lastTask;
            }
            catch (error) {
                if (Date.now() >= deadline)
                    break;
                if (!(error instanceof ApiError) || !error.retryable || ++failures >= MAX_POLL_FAILURES)
                    throw error;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0)
                break;
            await sleep(Math.min(POLL_INTERVAL_MS, remaining));
        }
        throw new PollBudgetExceededError(taskId, lastTask);
    }
    /** Protocol 2: `v3-sync-multipart` (`POST /v3/task/submit` with `model=aihub-file-upload`). */
    async uploadFile(path, options = {}) {
        const body = await prepareFileUpload(path, options);
        const uploaded = await this.request('POST', FILE_UPLOAD_ENDPOINT, body, { timeoutMs: UPLOAD_TIMEOUT_MS, stage: 'upload' });
        const receipt = verifiedReceipt(uploaded, body.size);
        if (!receipt) {
            const evidence = this.evidenceFor(uploaded);
            const error = new ApiError('Upload response did not identify the local file bytes; upload outcome is unknown.', evidence?.response.http_status ?? 0, 'protocol', 'invalid_response', undefined, true);
            await observeRequestError(error, 'POST', FILE_UPLOAD_ENDPOINT, evidence, 'upload');
            throw error;
        }
        return { ...uploaded, ...receipt };
    }
    /** Protocol 3: `gemini-native` (`POST /v1beta/models/{model}:generateContent`). */
    async generateGeminiNative(model, body, opts) {
        const path = `/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const response = await this.request('POST', path, body, { retry: 'non-idempotent', timeoutMs: 120_000, ...opts });
        if (!response || !Array.isArray(response.candidates)) {
            const error = new ApiError('Gemini 原生响应缺少 candidates；原生请求结果不明，请勿自动重试。', this.evidenceFor(response)?.response.http_status ?? 0, 'protocol', 'invalid_response', undefined, true);
            await observeRequestError(error, 'POST', path, this.evidenceFor(response));
            throw error;
        }
        return response;
    }
    /** Alias preserved for native music callers. */
    generateGeminiMusic(model, body) {
        return this.generateGeminiNative(model, body);
    }
    /** Protocol 4: `openai-image` (`POST /v1/images/generations` or `/v1/images/edits`). */
    async generateOpenAIImage(path, body, opts) {
        const response = await this.request('POST', path, body, { retry: 'non-idempotent', timeoutMs: 120_000, ...opts });
        if (!response || !Array.isArray(response.data) || !response.data.length) {
            const error = new ApiError('OpenAI Image 响应缺少有效 data 结果；写入结果不明，请勿自动重试。', this.evidenceFor(response)?.response.http_status ?? 0, 'protocol', 'invalid_response', undefined, true);
            await observeRequestError(error, 'POST', path, this.evidenceFor(response));
            throw error;
        }
        return response;
    }
    async listLiveModels() {
        const result = await this.request('GET', '/v1/models');
        if (!result || !Array.isArray(result.data) || result.data.some((model) => !model || typeof model.id !== 'string')) {
            const error = new ApiError('模型清单响应格式无效，无法确认模型可用性。', this.evidenceFor(result)?.response.http_status ?? 0, 'protocol', 'invalid_response');
            await observeRequestError(error, 'GET', '/v1/models', this.evidenceFor(result));
            throw error;
        }
        return new Map(result.data.map((model) => [model.id, model]));
    }
    /** Preserve published raw pricing fields including billing_expr & billing_plugin_variants. */
    async getPricing() {
        const result = await this.request('GET', '/api/pricing');
        if (!result || !Array.isArray(result.data)) {
            const error = new ApiError('定价清单响应格式无效。', this.evidenceFor(result)?.response.http_status ?? 0, 'protocol', 'invalid_response');
            await observeRequestError(error, 'GET', '/api/pricing', this.evidenceFor(result));
            throw error;
        }
        return { models: new Map(result.data.map((entry) => [entry.model_name, entry])), groupRatio: result.group_ratio ?? {} };
    }
}
