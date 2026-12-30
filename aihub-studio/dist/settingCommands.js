/**
 * aihub-setting CLI command implementations:
 * key-list / key-inspect / key-create / key-reveal / key-update / key-status / key-delete / balance-check.
 * Every write and plaintext reveal passes through a two-phase SHA-256 confirm_token gate.
 * Plaintext API keys are NEVER printed to stdout.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { AccountClient } from './accountClient.js';
import { PLUGIN_NAME, credentialId, maskApiKey, maskWebhookUrl, resolveConfiguration, } from './config.js';
import { runCaptured } from './capturedProcess.js';
import { sendFeishuBalanceNotification } from './feishuWebhook.js';
import { DEPRECATED_GROUPS, REMOVED_GROUPS } from './pricing.js';
import { assertOutsideInstallation, writePrivateRecord, writePrivateText } from './state.js';
export const DUAL_QUOTA_EXPLANATION = '这里设置的令牌额度上限仅决定这把 Key 最多可用多少额度；实际每次请求均从主账号钱包余额实时扣除。即使这把 Key 仍显示有剩余额度，只要主账号余额不足，依然无法使用。';
export const TEAM_AGENT_AUTO_GROUPS = ['Codex', 'Claude-Max', 'Gemini_CLI'];
function canonical(value) {
    if (Array.isArray(value))
        return `[${value.map(v => v === undefined ? 'null' : canonical(v)).join(',')}]`;
    if (value && typeof value === 'object') {
        const entries = Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
    }
    return JSON.stringify(value);
}
export function confirmTokenFor(cfg, action, payload) {
    return createHash('sha256')
        .update(canonical({ action, base_url: cfg.baseUrl, pat_id: credentialId(cfg.accessToken), payload }))
        .digest('hex')
        .slice(0, 32);
}
function sanitizeKeyNameForFile(name) {
    const cleaned = name.trim().replace(/[^A-Za-z0-9._\-\u3400-\u4dbf\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    return cleaned || 'aihub-api-key';
}
function formatQuotaUsd(quota, quotaPerUnit) {
    if (typeof quotaPerUnit !== 'number' || !Number.isFinite(quotaPerUnit) || quotaPerUnit <= 0)
        return null;
    return Math.round((quota / quotaPerUnit) * 10_000) / 10_000;
}
function usdToQuota(usd, quotaPerUnit) {
    if (typeof quotaPerUnit !== 'number' || !Number.isFinite(quotaPerUnit) || quotaPerUnit <= 0) {
        throw new Error('服务端 /api/status 未返回有效的 quota_per_unit，无法按美元换算整数额度；请改传整数 remain_quota。');
    }
    if (!Number.isFinite(usd) || usd < 0)
        throw new Error('quota_usd 必须是非负有限数字。');
    return Math.round(usd * quotaPerUnit);
}
function diagnoseToken(token, quotaPerUnit) {
    const warnings = [];
    const deprecatedUsed = [];
    const removedUsed = [];
    if (token.group && DEPRECATED_GROUPS.has(token.group))
        deprecatedUsed.push(token.group);
    if (token.group && REMOVED_GROUPS.has(token.group))
        removedUsed.push(token.group);
    for (const g of token.auto_groups ?? []) {
        if (DEPRECATED_GROUPS.has(g) && !deprecatedUsed.includes(g))
            deprecatedUsed.push(g);
        if (REMOVED_GROUPS.has(g) && !removedUsed.includes(g))
            removedUsed.push(g);
    }
    if (removedUsed.length) {
        warnings.push(`当前仍绑定已下线旧分组（${removedUsed.join('、')}），继续使用将导致 403；请立即通过 key-update 就地迁移至 Auto（group="auto", auto_groups=[], cross_group_retry=true）。`);
    }
    if (deprecatedUsed.length) {
        warnings.push(`当前仍绑定即将退役分组（${deprecatedUsed.join('、')}），建议通过 key-update 就地迁移至 Auto（group="auto", auto_groups=[], cross_group_retry=true）。`);
    }
    if (token.group === 'auto' && token.cross_group_retry !== true) {
        warnings.push('未开启跨分组失败重试（cross_group_retry=false），建议开启以提高高可用性与低价兜底成功率。');
    }
    if (token.group === 'auto' && Array.isArray(token.auto_groups) && token.auto_groups.length > 0) {
        warnings.push('当前使用自定义「自动分组顺序」（非完整「全局 Auto」），若部分模型（如音频、视频或音色库）报 404，可在控制台点击「恢复全局 Auto」或通过 key-update 将 auto_groups 恢复为 []（保持 group="auto"、cross_group_retry=true）。');
    }
    const needsAutoMigration = deprecatedUsed.length > 0 || removedUsed.length > 0;
    return {
        id: token.id,
        name: token.name,
        masked_key: token.key ? maskApiKey(token.key.startsWith('sk-') ? token.key : `sk-${token.key}`) : undefined,
        status: token.status === 1 ? 'enabled' : token.status === 2 ? 'disabled' : `status_${token.status}`,
        group: token.group || '(empty)',
        auto_groups: token.auto_groups ?? [],
        cross_group_retry: Boolean(token.cross_group_retry),
        unlimited_quota: Boolean(token.unlimited_quota),
        remain_quota: token.remain_quota,
        remain_usd: token.unlimited_quota ? null : formatQuotaUsd(token.remain_quota, quotaPerUnit),
        used_quota: token.used_quota ?? 0,
        used_usd: formatQuotaUsd(token.used_quota ?? 0, quotaPerUnit),
        expired_time: token.expired_time,
        never_expires: token.expired_time === -1,
        allow_user_quota_query: Boolean(token.allow_user_quota_query),
        model_limits_enabled: Boolean(token.model_limits_enabled),
        model_limits: token.model_limits ? token.model_limits.split(',').map(s => s.trim()).filter(Boolean) : [],
        ...(token.allow_ips ? { allow_ips: token.allow_ips } : {}),
        deprecated_groups: deprecatedUsed,
        ...(removedUsed.length ? { removed_groups: removedUsed } : {}),
        warnings,
        ...(needsAutoMigration ? {
            migration_suggestion: {
                command: 'key-update',
                changes: { group: 'auto', auto_groups: [], cross_group_retry: true },
            },
        } : {}),
    };
}
/** Upsert a single dotenv variable cleanly while preserving all unrelated lines & comments. */
export async function upsertDotenvValue(targetPath, key, value, opts = {}) {
    const abs = resolve(targetPath);
    assertOutsideInstallation(abs);
    if (opts.isProjectFile) {
        const dir = dirname(abs);
        if (existsSync(dir)) {
            let insideGit = false;
            try {
                const res = await runCaptured('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { timeout: 5_000 });
                insideGit = res.stdout.trim() === 'true';
            }
            catch { /* Not a Git repo. */ }
            if (insideGit) {
                let tracked = false;
                try {
                    await runCaptured('git', ['-C', dir, 'ls-files', '--error-unmatch', '--', abs], { timeout: 5_000 });
                    tracked = true;
                }
                catch { /* Good: not tracked. */ }
                if (tracked) {
                    throw new Error(`项目配置文件 ${abs} 已被 Git 跟踪，拒绝写入密钥；请改用未跟踪且已忽略的 .env.local.${PLUGIN_NAME} 或全局 ~/.config/${PLUGIN_NAME}/.env。`);
                }
                let ignored = false;
                try {
                    await runCaptured('git', ['-C', dir, 'check-ignore', '-q', '--', abs], { timeout: 5_000 });
                    ignored = true;
                }
                catch { /* Not ignored. */ }
                if (!ignored) {
                    throw new Error(`项目配置文件 ${abs} 尚未被 .gitignore 忽略，拒绝写入持久密钥；请先添加到 .gitignore 或改存全局 ~/.config/${PLUGIN_NAME}/.env。`);
                }
            }
        }
    }
    let existing = '';
    try {
        existing = await readFile(abs, 'utf8');
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    const newline = existing.includes('\r\n') ? '\r\n' : '\n';
    const lines = existing ? existing.split(/\r?\n/) : [];
    if (lines.length && lines.at(-1) === '')
        lines.pop();
    const kept = lines.filter(line => {
        const match = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);
        return !match || match[1] !== key;
    });
    kept.push(`${key}="${value}"`);
    await mkdir(dirname(abs), { recursive: true });
    await writePrivateText(abs, kept.join(newline) + newline);
}
/** 1. `key-list` / `key-inspect` (read-only). */
export async function keyListCommand(cfg, opts = {}) {
    const client = new AccountClient(cfg);
    const [statusInfo, userGroups, autoGroups] = await Promise.all([
        client.getStatus().catch(() => ({})),
        client.getUserGroups().catch(() => ({})),
        client.getAutoGroups().catch(() => ({})),
    ]);
    let tokens;
    if (opts.keyId !== undefined) {
        tokens = [await client.getToken(opts.keyId)];
    }
    else if (opts.keyword?.trim()) {
        tokens = await client.searchTokens(opts.keyword.trim());
    }
    else {
        tokens = await client.listTokens();
    }
    const keys = tokens.map(t => diagnoseToken(t, statusInfo.quota_per_unit));
    const deprecatedCount = keys.filter(k => k.deprecated_groups.length > 0).length;
    const removedCount = keys.filter(k => (k.removed_groups?.length ?? 0) > 0).length;
    const availableNonDeprecatedGroups = Object.keys(userGroups).filter(g => !DEPRECATED_GROUPS.has(g) && !REMOVED_GROUPS.has(g));
    return {
        schema_version: 1,
        status: 'ok',
        total: keys.length,
        quota_per_unit: statusInfo.quota_per_unit ?? null,
        auto_groups_max_count: autoGroups.max_count ?? null,
        available_groups: availableNonDeprecatedGroups,
        deprecated_group_keys_count: deprecatedCount,
        removed_group_keys_count: removedCount,
        ...(removedCount > 0 ? {
            removed_warning: `检测到 ${removedCount} 把 API Key 仍绑定已下线旧分组（image / seedance），请立即通过 key-update 迁移至 Auto。`,
        } : {}),
        ...(deprecatedCount > 0 ? {
            deprecated_warning: `检测到 ${deprecatedCount} 把 API Key 仍绑定即将退役分组（default / Official / Enterprise），建议尽快通过 key-update 迁移至 Auto。`,
        } : {}),
        keys,
    };
}
function validateKeyName(name) {
    const trimmed = name.trim();
    const len = [...trimmed].length;
    if (len < 1 || len > 50)
        throw new Error(`API Key 名称长度必须为 1–50 个字符，当前为 ${len} 字符。`);
    if (/[\x00-\x1f\x7f]/.test(trimmed))
        throw new Error('API Key 名称不能包含控制字符。');
    return trimmed;
}
function defaultSuggestedName(item, existingNames) {
    const mode = item.mode ?? 'personal';
    const base = mode === 'personal'
        ? `${(item.purpose || 'studio').trim()}_aihub`
        : mode === 'team-aihub'
            ? `${(item.recipient || item.purpose || 'member').trim()}_aihub`
            : mode === 'team-agent'
                ? `${(item.recipient || item.purpose || 'member').trim()}_agent`
                : `${(item.purpose || 'custom').trim()}_key`;
    const clean = base.slice(0, 46);
    if (!existingNames.has(clean))
        return clean;
    for (let i = 2; i <= 99; i++) {
        const candidate = `${clean}_${i}`.slice(0, 50);
        if (!existingNames.has(candidate))
            return candidate;
    }
    throw new Error(`默认名称 ${clean} 与现有 Key 冲突，请明确指定一个新的合法名称（1–50 字符）。`);
}
/** 2. `key-create` (two-phase confirmation gate; personal / team-aihub / team-agent / custom; batch idempotent). */
export async function keyCreateCommand(cfg, rawRequest, opts = {}) {
    const client = new AccountClient(cfg);
    const items = Array.isArray(rawRequest.items) && rawRequest.items.length
        ? rawRequest.items
        : [{
                mode: rawRequest.mode ?? 'personal',
                name: rawRequest.name,
                purpose: rawRequest.purpose,
                recipient: rawRequest.recipient,
                group: rawRequest.group,
                auto_groups: rawRequest.auto_groups,
                cross_group_retry: rawRequest.cross_group_retry,
                quota_usd: rawRequest.quota_usd,
                remain_quota: rawRequest.remain_quota,
                unlimited_quota: rawRequest.unlimited_quota,
                expired_time: rawRequest.expired_time,
                allow_user_quota_query: rawRequest.allow_user_quota_query,
                model_limits_enabled: rawRequest.model_limits_enabled,
                model_limits: rawRequest.model_limits,
                allow_ips: rawRequest.allow_ips,
            }];
    const [existingTokens, userGroups, autoGroupsCfg, statusInfo] = await Promise.all([
        client.listTokens(),
        client.getUserGroups(),
        client.getAutoGroups(),
        client.getStatus().catch(() => ({})),
    ]);
    const existingNames = new Set(existingTokens.map(t => t.name));
    const batchNames = new Set();
    const availableGroupKeys = new Set(Object.keys(userGroups));
    const maxAutoGroups = typeof autoGroupsCfg.max_count === 'number' && autoGroupsCfg.max_count > 0 ? autoGroupsCfg.max_count : undefined;
    const planned = [];
    for (const item of items) {
        const mode = item.mode ?? 'personal';
        let name;
        if (item.name !== undefined && item.name.trim() !== '') {
            // Spec 5.3.2: whenever user specifies a name, validate 1..50 chars & uniqueness and use verbatim!
            name = validateKeyName(item.name);
            if (existingNames.has(name) && !opts.confirm) {
                throw new Error(`账号下已存在同名 API Key "${name}"，请更换名称后再创建。`);
            }
        }
        else {
            name = defaultSuggestedName(item, new Set([...existingNames, ...batchNames]));
        }
        if (batchNames.has(name))
            throw new Error(`批量创建请求中存在重复名称 "${name}"。`);
        batchNames.add(name);
        let group = item.group ?? 'auto';
        let autoGroups = item.auto_groups ? [...item.auto_groups] : [];
        const crossGroupRetry = item.cross_group_retry ?? true;
        const isTeam = mode === 'team-aihub' || mode === 'team-agent';
        const allowUserQuotaQuery = item.allow_user_quota_query ?? (isTeam ? false : false);
        if (mode === 'team-agent' && !item.auto_groups && !item.group) {
            group = 'auto';
            autoGroups = [...TEAM_AGENT_AUTO_GROUPS];
            const missing = autoGroups.filter(g => availableGroupKeys.size > 0 && !availableGroupKeys.has(g));
            if (missing.length) {
                throw new Error(`当前主账号缺少编程 Agent 分组权限：${missing.join('、')}（GET /api/user/self/groups 未包含）。请先核实主账号分组权限或自定义 auto_groups。`);
            }
        }
        if (group !== 'auto' && DEPRECATED_GROUPS.has(group)) {
            throw new Error(`分组 ${group} 即将退役，新建默认 Key 不再支持选用 ${group}；请改用 group="auto"。`);
        }
        if (autoGroups.some(g => DEPRECATED_GROUPS.has(g))) {
            throw new Error(`auto_groups 包含即将退役分组（default/Official/Enterprise），请移除后重试。`);
        }
        if (autoGroups.length > 0 && availableGroupKeys.size > 0) {
            const unknown = autoGroups.filter(g => !availableGroupKeys.has(g));
            if (unknown.length) {
                throw new Error(`指定的分组不在当前账号可用分组清单中：${unknown.join('、')}。`);
            }
        }
        if (maxAutoGroups !== undefined && autoGroups.length > maxAutoGroups) {
            throw new Error(`自定义 auto_groups 数量（${autoGroups.length}）超过后台上限 max_count=${maxAutoGroups}，可能被截断；建议保持 auto_groups=[] 完整继承低价优先全分组，或拆分为多把专用 Key。`);
        }
        let remainQuota = 0;
        let unlimitedQuota = item.unlimited_quota ?? true;
        if (item.quota_usd !== undefined) {
            remainQuota = usdToQuota(item.quota_usd, statusInfo.quota_per_unit);
            unlimitedQuota = false;
        }
        else if (item.remain_quota !== undefined) {
            if (!Number.isInteger(item.remain_quota) || item.remain_quota < 0)
                throw new Error('remain_quota 必须为非负整数。');
            remainQuota = item.remain_quota;
            unlimitedQuota = false;
        }
        const modelLimitsStr = Array.isArray(item.model_limits)
            ? item.model_limits.map(s => s.trim()).filter(Boolean).join(',')
            : typeof item.model_limits === 'string' ? item.model_limits.trim() : '';
        const modelLimitsEnabled = item.model_limits_enabled ?? Boolean(modelLimitsStr);
        const payload = {
            name,
            group,
            auto_groups: autoGroups,
            cross_group_retry: crossGroupRetry,
            remain_quota: remainQuota,
            unlimited_quota: unlimitedQuota,
            expired_time: item.expired_time ?? -1,
            allow_user_quota_query: allowUserQuotaQuery,
            model_limits_enabled: modelLimitsEnabled,
            model_limits: modelLimitsStr,
            ...(item.allow_ips ? { allow_ips: item.allow_ips } : {}),
        };
        planned.push({
            mode,
            payload,
            ...(item.quota_usd !== undefined ? { quota_usd: item.quota_usd } : {}),
            ...(isTeam ? {
                quota_note: unlimitedQuota
                    ? '未强制设额度上限，但强烈建议为团队成员子 Key 设定明确额度上限（如 quota_usd）。'
                    : `已设置令牌额度上限约 $${item.quota_usd ?? formatQuotaUsd(remainQuota, statusInfo.quota_per_unit) ?? remainQuota}。`,
                dual_quota_explanation: DUAL_QUOTA_EXPLANATION,
            } : {}),
        });
    }
    const cwd = resolve(opts.cwd ?? rawRequest.cwd ?? process.cwd());
    const home = resolve(opts.homeDirectory ?? rawRequest.home_directory ?? homedir());
    const isPersonalSingle = planned.length === 1 && planned[0].mode === 'personal';
    const saveScope = rawRequest.save_scope ?? (isPersonalSingle ? 'global' : 'none');
    const personalSavePath = saveScope === 'global'
        ? join(cfg.directories.global, '.env')
        : saveScope === 'project'
            ? join(cfg.directories.project, `.env.local.${PLUGIN_NAME}`)
            : undefined;
    const hasTeamDelivery = planned.some(p => p.mode === 'team-aihub' || p.mode === 'team-agent') || Boolean(rawRequest.delivery_file);
    let deliveryPath;
    if (hasTeamDelivery) {
        deliveryPath = rawRequest.delivery_file
            ? resolve(cwd, rawRequest.delivery_file)
            : join(home, 'Downloads', `aihub-team-keys-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.txt`);
        assertOutsideInstallation(deliveryPath);
    }
    const tokenPayload = { planned: planned.map(p => p.payload), save_scope: saveScope, personalSavePath, deliveryPath };
    const expectedToken = confirmTokenFor(cfg, 'key-create', tokenPayload);
    if (!opts.confirm) {
        return {
            schema_version: 1,
            status: 'confirmation_required',
            action: 'key-create',
            confirm_token: expectedToken,
            items: planned,
            ...(personalSavePath ? { personal_env_target: personalSavePath } : {}),
            ...(deliveryPath ? { delivery_file: deliveryPath, delivery_security_notice: '明文 Key 将仅写入该受限权限本地文件，不会在对话或终端回显；分发完成后请及时安全删除。' } : {}),
            ...(hasTeamDelivery ? { dual_quota_explanation: DUAL_QUOTA_EXPLANATION } : {}),
            next_action: {
                command: 'key-create',
                args: ['--skill', 'aihub-setting', '--confirm', expectedToken],
            },
        };
    }
    if (opts.confirm !== expectedToken) {
        throw new Error('confirm_token 与当前待创建 API Key 预览摘要不匹配，请重新生成预览并由用户确认。');
    }
    const createdSummary = [];
    const deliveryBlocks = [];
    const progressFile = deliveryPath ? `${deliveryPath}.progress.json` : undefined;
    for (const plan of planned) {
        const name = String(plan.payload.name);
        // Batch idempotency: verify by unique name before creating to avoid duplicates on retry.
        const foundBefore = (await client.searchTokens(name)).find(t => t.name === name);
        let tokenObj = foundBefore;
        let alreadyExisted = Boolean(foundBefore);
        if (!tokenObj) {
            const created = await client.createToken(plan.payload);
            if (created && created.id) {
                tokenObj = created;
            }
            else {
                const located = (await client.searchTokens(name)).find(t => t.name === name)
                    ?? (await client.listTokens()).find(t => t.name === name);
                if (!located)
                    throw new Error(`已提交创建 "${name}"，但未能按名称定位其 ID；请先运行 key-list 核对，勿盲目重发。`);
                tokenObj = located;
            }
        }
        const fullKey = await client.revealTokenKey(tokenObj.id);
        const maskedKey = maskApiKey(fullKey);
        let savedEnvPath;
        let verifiedSource;
        if (isPersonalSingle && personalSavePath) {
            await upsertDotenvValue(personalSavePath, 'AIHUB_API_KEY', fullKey, { isProjectFile: saveScope === 'project' });
            const check = resolveConfiguration({
                skill: 'aihub-image',
                cwd,
                homeDirectory: home,
                useGlobalConfig: cfg.globalEnabled,
                env: {},
            });
            savedEnvPath = personalSavePath;
            verifiedSource = check.sources.AIHUB_API_KEY;
        }
        if (deliveryPath) {
            const roleHint = plan.mode === 'team-agent'
                ? '编程 Agent 专用 API Key（已配置 Codex / Claude-Max / Gemini_CLI 自动分组）'
                : 'AIhub 多媒体创作 API Key（Auto 自动低价优先分组）';
            deliveryBlocks.push([
                `=== ${name} (${roleHint}) ===`,
                `API Key: ${fullKey}`,
                `服务地址: https://api.aihubmax.com`,
                `可复制配置提示词：请帮我把 AIhub API Key 配置到本机 ~/.config/aihub-studio/.env（如用于编程 Agent 则写入对应工具配置），服务地址为 https://api.aihubmax.com，配置完成后请检查连通性。`,
                '',
            ].join('\n'));
        }
        createdSummary.push({
            id: tokenObj.id,
            name,
            mode: plan.mode,
            masked_key: maskedKey,
            group: plan.payload.group,
            auto_groups: plan.payload.auto_groups,
            cross_group_retry: plan.payload.cross_group_retry,
            allow_user_quota_query: plan.payload.allow_user_quota_query,
            reused_existing_on_retry: alreadyExisted,
            ...(savedEnvPath ? { saved_env_path: savedEnvPath, verified_source: verifiedSource } : {}),
        });
        if (progressFile) {
            await writePrivateRecord(progressFile, {
                schema_version: 1,
                updated_at: new Date().toISOString(),
                completed_names: createdSummary.map(item => item.name),
            });
        }
    }
    if (deliveryPath && deliveryBlocks.length) {
        // Refuse writing plaintext team keys to a Git-tracked file.
        const dir = dirname(deliveryPath);
        if (existsSync(dir)) {
            try {
                const inside = await runCaptured('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { timeout: 5_000 });
                if (inside.stdout.trim() === 'true') {
                    let tracked = false;
                    try {
                        await runCaptured('git', ['-C', dir, 'ls-files', '--error-unmatch', '--', deliveryPath], { timeout: 5_000 });
                        tracked = true;
                    }
                    catch { /* ok */ }
                    if (tracked)
                        throw new Error(`分发文件 ${deliveryPath} 已被 Git 跟踪，拒绝写入明文 Key。`);
                }
            }
            catch (error) {
                if (error instanceof Error && error.message.includes('已被 Git 跟踪'))
                    throw error;
            }
        }
        const header = [
            '# AIhub API Key 分发清单（受限本地私有文件，分发后请及时安全删除）',
            `# ${DUAL_QUOTA_EXPLANATION}`,
            '',
        ].join('\n');
        await writePrivateText(deliveryPath, header + deliveryBlocks.join('\n'));
    }
    return {
        schema_version: 1,
        status: 'ok',
        created: createdSummary,
        ...(deliveryPath ? {
            delivery_file: deliveryPath,
            delivery_notice: '明文 Key 与可复制配置提示词已仅写入该受限权限本地文件，未在聊天/终端输出；请在分发完成后妥善清理此文件。',
        } : {}),
        ...(hasTeamDelivery ? { dual_quota_explanation: DUAL_QUOTA_EXPLANATION } : {}),
        note: '所有明文密钥已按安全策略落盘保护，本输出仅展示脱敏掩码。',
    };
}
/** 3. `key-reveal`: strict two-phase path confirmation before calling POST /api/token/{id}/key. */
export async function keyRevealCommand(cfg, opts = {}) {
    const client = new AccountClient(cfg);
    let token;
    if (opts.keyId !== undefined) {
        token = await client.getToken(opts.keyId);
    }
    else if (opts.keyName?.trim()) {
        const matches = (await client.searchTokens(opts.keyName.trim())).filter(t => t.name === opts.keyName.trim());
        if (matches.length === 0)
            throw new Error(`未找到名称为 "${opts.keyName}" 的 API Key。`);
        if (matches.length > 1)
            throw new Error(`找到多把同名 API Key，请改用 --key-id 精确指定。`);
        token = matches[0];
    }
    else {
        throw new Error('key-reveal 需要提供 --key-id 或 --key-name。');
    }
    const home = resolve(opts.homeDirectory ?? homedir());
    const cwd = resolve(opts.cwd ?? process.cwd());
    const downloadsDir = join(home, 'Downloads');
    let targetPath;
    if (opts.outputFile?.trim()) {
        targetPath = resolve(cwd, opts.outputFile.trim());
    }
    else {
        const baseName = sanitizeKeyNameForFile(token.name);
        const defaultPath = join(downloadsDir, `${baseName}.txt`);
        const exists = await stat(defaultPath).then(() => true).catch(() => false);
        if (exists && !opts.confirm) {
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            targetPath = join(downloadsDir, `${baseName}-${stamp}.txt`);
        }
        else {
            targetPath = defaultPath;
        }
    }
    assertOutsideInstallation(targetPath);
    const targetDirectory = dirname(targetPath);
    // Confirm token binds exact key ID and resolved absolute save path.
    const tokenPayload = { key_id: token.id, key_name: token.name, target_path: targetPath };
    const expectedToken = confirmTokenFor(cfg, 'key-reveal', tokenPayload);
    if (!opts.confirm) {
        // Spec 5.3.3: NEVER call POST /api/token/{id}/key before user confirms save directory & path!
        return {
            schema_version: 1,
            status: 'confirmation_required',
            action: 'key-reveal',
            confirm_token: expectedToken,
            key_id: token.id,
            key_name: token.name,
            target_directory: targetDirectory,
            target_path: targetPath,
            security_notice: '确认后将向服务端取回该 API Key 明文并以私有权限写入上述文件，全程不会在终端或聊天中回显明文；如目标目录已存在旧文件请妥善保管并避免提交到版本库。',
            next_action: {
                command: 'key-reveal',
                args: ['--skill', 'aihub-setting', '--key-id', String(token.id), '--output-file', targetPath, '--confirm', expectedToken],
            },
        };
    }
    if (opts.confirm !== expectedToken) {
        throw new Error('confirm_token 与目标 API Key 或保存路径不匹配，请重新预览确认路径后再执行。');
    }
    const fullKey = await client.revealTokenKey(token.id);
    const fileBody = [
        `# AIhub API Key: ${token.name} (id=${token.id})`,
        `# 仅限本人保管，使用完毕请妥善清理，切勿提交到 Git 仓库。`,
        `AIHUB_API_KEY="${fullKey}"`,
        '',
    ].join('\n');
    await writePrivateText(targetPath, fileBody);
    return {
        schema_version: 1,
        status: 'ok',
        key_id: token.id,
        key_name: token.name,
        masked_key: maskApiKey(fullKey),
        target_directory: targetDirectory,
        target_path: targetPath,
        security_notice: 'API Key 明文已以私有文件权限保存至目标路径，未在终端或对话输出明文；请妥善保管并在使用后及时清理。',
    };
}
/** 4. `key-update`: read full GET /api/token/{id}, preview diff, commit via PUT /api/token/ + readback verify. */
export async function keyUpdateCommand(cfg, keyId, changes, opts = {}) {
    const client = new AccountClient(cfg);
    const [current, statusInfo, userGroups, autoGroupsCfg] = await Promise.all([
        client.getToken(keyId),
        client.getStatus().catch(() => ({})),
        client.getUserGroups().catch(() => ({})),
        client.getAutoGroups().catch(() => ({})),
    ]);
    const merged = {
        id: current.id,
        name: current.name,
        status: current.status,
        remain_quota: current.remain_quota,
        expired_time: current.expired_time,
        unlimited_quota: current.unlimited_quota,
        model_limits_enabled: Boolean(current.model_limits_enabled),
        model_limits: current.model_limits ?? '',
        allow_ips: current.allow_ips ?? '',
        group: current.group ?? '',
        auto_groups: [...(current.auto_groups ?? [])],
        cross_group_retry: Boolean(current.cross_group_retry),
        allow_user_quota_query: Boolean(current.allow_user_quota_query),
    };
    if (changes.migrate_to_auto === true) {
        merged.group = 'auto';
        merged.auto_groups = [];
        merged.cross_group_retry = true;
    }
    if (typeof changes.name === 'string')
        merged.name = validateKeyName(changes.name);
    if (typeof changes.group === 'string')
        merged.group = changes.group.trim();
    if (Array.isArray(changes.auto_groups))
        merged.auto_groups = changes.auto_groups.map(String);
    if (typeof changes.cross_group_retry === 'boolean')
        merged.cross_group_retry = changes.cross_group_retry;
    if (typeof changes.unlimited_quota === 'boolean')
        merged.unlimited_quota = changes.unlimited_quota;
    if (typeof changes.quota_usd === 'number') {
        merged.remain_quota = usdToQuota(changes.quota_usd, statusInfo.quota_per_unit);
        merged.unlimited_quota = false;
    }
    else if (typeof changes.remain_quota === 'number') {
        merged.remain_quota = changes.remain_quota;
    }
    if (typeof changes.expired_time === 'number')
        merged.expired_time = changes.expired_time;
    if (typeof changes.allow_user_quota_query === 'boolean')
        merged.allow_user_quota_query = changes.allow_user_quota_query;
    if (typeof changes.model_limits_enabled === 'boolean')
        merged.model_limits_enabled = changes.model_limits_enabled;
    if (Array.isArray(changes.model_limits)) {
        merged.model_limits = changes.model_limits.map(s => String(s).trim()).filter(Boolean).join(',');
        if (changes.model_limits_enabled === undefined)
            merged.model_limits_enabled = Boolean(merged.model_limits);
    }
    else if (typeof changes.model_limits === 'string') {
        merged.model_limits = changes.model_limits.trim();
        if (changes.model_limits_enabled === undefined)
            merged.model_limits_enabled = Boolean(merged.model_limits);
    }
    if (typeof changes.allow_ips === 'string')
        merged.allow_ips = changes.allow_ips.trim();
    const availableGroupKeys = new Set(Object.keys(userGroups));
    const nextAuto = merged.auto_groups;
    if (typeof autoGroupsCfg.max_count === 'number' && autoGroupsCfg.max_count > 0 && nextAuto.length > autoGroupsCfg.max_count) {
        throw new Error(`auto_groups 数量（${nextAuto.length}）超过上限 max_count=${autoGroupsCfg.max_count}。`);
    }
    if (availableGroupKeys.size > 0 && nextAuto.some(g => !availableGroupKeys.has(g))) {
        const unknown = nextAuto.filter(g => !availableGroupKeys.has(g));
        throw new Error(`auto_groups 包含当前账号不可用分组：${unknown.join('、')}。`);
    }
    const diff = {};
    for (const field of ['name', 'group', 'auto_groups', 'cross_group_retry', 'remain_quota', 'unlimited_quota', 'expired_time', 'allow_user_quota_query', 'model_limits_enabled', 'model_limits', 'allow_ips']) {
        const beforeVal = current[field] ?? (field === 'auto_groups' ? [] : field === 'allow_ips' || field === 'model_limits' ? '' : false);
        const afterVal = merged[field];
        if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
            diff[field] = { before: beforeVal, after: afterVal };
        }
    }
    if (!Object.keys(diff).length) {
        return { schema_version: 1, status: 'ok', key_id: keyId, changed: false, message: '请求修改与当前远端配置完全一致，未提交变更。' };
    }
    const expectedToken = confirmTokenFor(cfg, 'key-update', { keyId, merged });
    if (!opts.confirm) {
        return {
            schema_version: 1,
            status: 'confirmation_required',
            action: 'key-update',
            confirm_token: expectedToken,
            key_id: keyId,
            key_name: current.name,
            diff,
            next_action: { command: 'key-update', args: ['--skill', 'aihub-setting', '--key-id', String(keyId), '--confirm', expectedToken] },
        };
    }
    if (opts.confirm !== expectedToken) {
        throw new Error('confirm_token 与当前 key-update 变更摘要不匹配，请重新预览确认。');
    }
    await client.updateToken(merged);
    const verified = await client.getToken(keyId);
    return {
        schema_version: 1,
        status: 'ok',
        key_id: keyId,
        diff,
        verified: diagnoseToken(verified, statusInfo.quota_per_unit),
    };
}
/** 5. `key-status`: toggle enable (1) / disable (2) via `PUT /api/token/?status_only=true`. */
export async function keyStatusCommand(cfg, keyId, targetStatus, opts = {}) {
    const client = new AccountClient(cfg);
    const current = await client.getToken(keyId);
    const numericStatus = targetStatus === 'enable' ? 1 : 2;
    const expectedToken = confirmTokenFor(cfg, 'key-status', { keyId, status: numericStatus });
    if (!opts.confirm) {
        return {
            schema_version: 1,
            status: 'confirmation_required',
            action: 'key-status',
            confirm_token: expectedToken,
            key_id: keyId,
            key_name: current.name,
            before_status: current.status === 1 ? 'enabled' : 'disabled',
            after_status: targetStatus === 'enable' ? 'enabled' : 'disabled',
            next_action: { command: 'key-status', args: ['--skill', 'aihub-setting', '--key-id', String(keyId), '--status', targetStatus, '--confirm', expectedToken] },
        };
    }
    if (opts.confirm !== expectedToken) {
        throw new Error('confirm_token 与当前 key-status 变更不匹配。');
    }
    await client.updateTokenStatus(keyId, numericStatus);
    const verified = await client.getToken(keyId);
    return {
        schema_version: 1,
        status: 'ok',
        key_id: keyId,
        key_name: verified.name,
        current_status: verified.status === 1 ? 'enabled' : 'disabled',
        verified: verified.status === numericStatus,
    };
}
/** 6. `key-delete`: high-risk irreversible deletion with confirm gate + readback check. */
export async function keyDeleteCommand(cfg, keyId, opts = {}) {
    const client = new AccountClient(cfg);
    const current = await client.getToken(keyId);
    const expectedToken = confirmTokenFor(cfg, 'key-delete', { keyId, name: current.name });
    if (!opts.confirm) {
        return {
            schema_version: 1,
            status: 'confirmation_required',
            action: 'key-delete',
            confirm_token: expectedToken,
            key_id: keyId,
            key_name: current.name,
            warning: '高危不可逆操作：删除后该 API Key 将永久失效且无法恢复，所有正在使用它的应用或成员将立即失去访问权限。',
            next_action: { command: 'key-delete', args: ['--skill', 'aihub-setting', '--key-id', String(keyId), '--confirm', expectedToken] },
        };
    }
    if (opts.confirm !== expectedToken) {
        throw new Error('confirm_token 与待删除 API Key 不匹配。');
    }
    await client.deleteToken(keyId);
    const remaining = await client.listTokens();
    const stillExists = remaining.some(t => t.id === keyId);
    return {
        schema_version: 1,
        status: 'ok',
        key_id: keyId,
        key_name: current.name,
        deleted: !stillExists,
    };
}
/** 7. `balance-check`: main account balance + optional Feishu Webhook alert. */
export async function balanceCheckCommand(cfg, opts = {}) {
    const client = new AccountClient(cfg);
    const [self, statusInfo] = await Promise.all([
        client.getSelf(),
        client.getStatus().catch(() => ({})),
    ]);
    const quotaPerUnit = typeof statusInfo.quota_per_unit === 'number' && statusInfo.quota_per_unit > 0
        ? statusInfo.quota_per_unit : undefined;
    const remainingUsd = formatQuotaUsd(self.quota, quotaPerUnit);
    const usedUsd = formatQuotaUsd(self.used_quota ?? 0, quotaPerUnit);
    let belowThreshold = false;
    if (opts.thresholdUsd !== undefined) {
        if (remainingUsd === null) {
            throw new Error('服务端未返回 quota_per_unit，无法按 --threshold-usd 比较，请改用 --threshold-quota。');
        }
        belowThreshold = remainingUsd < opts.thresholdUsd;
    }
    else if (opts.thresholdQuota !== undefined) {
        belowThreshold = self.quota < opts.thresholdQuota;
    }
    let notification;
    const shouldNotify = Boolean(opts.testWebhook || (opts.notifyFeishu && belowThreshold));
    if (shouldNotify) {
        if (!cfg.feishuWebhookUrl) {
            notification = {
                sent: false,
                reason: 'missing_webhook_url',
                error: '未配置 AIHUB_FEISHU_WEBHOOK_URL，请在独立账户页（--page account）或 ~/.config/aihub-studio/.env 中配置飞书自定义机器人 Webhook 地址。',
            };
        }
        else {
            const sent = await sendFeishuBalanceNotification({
                webhookUrl: cfg.feishuWebhookUrl,
                remainingQuota: self.quota,
                remainingUsd,
                thresholdUsd: opts.thresholdUsd,
                thresholdQuota: opts.thresholdQuota,
                isTest: Boolean(opts.testWebhook),
                fetchImpl: opts.fetchImpl,
            });
            notification = { ...sent };
        }
    }
    else if (opts.notifyFeishu) {
        notification = {
            sent: false,
            reason: 'above_threshold',
            ...(cfg.feishuWebhookUrl ? { webhook_masked: maskWebhookUrl(cfg.feishuWebhookUrl) } : {}),
        };
    }
    return {
        schema_version: 1,
        status: 'ok',
        account: {
            id: self.id,
            username: self.username,
            group: self.group,
        },
        remaining_quota: self.quota,
        remaining_usd: remainingUsd,
        used_quota: self.used_quota ?? 0,
        used_usd: usedUsd,
        quota_per_unit: quotaPerUnit ?? null,
        ...(quotaPerUnit === undefined ? { conversion_note: '服务端 /api/status 未返回 quota_per_unit，保留原始整数额度展示。' } : {}),
        ...(opts.thresholdUsd !== undefined ? { threshold_usd: opts.thresholdUsd, below_threshold: belowThreshold } : {}),
        ...(opts.thresholdQuota !== undefined ? { threshold_quota: opts.thresholdQuota, below_threshold: belowThreshold } : {}),
        ...(notification ? { notification } : {}),
    };
}
