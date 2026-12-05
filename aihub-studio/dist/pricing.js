import { measureLocalMedia } from './download.js';
export const DEPRECATED_GROUPS = new Set(['default', 'Official', 'Enterprise']);
export const REMOVED_GROUPS = new Set(['image', 'seedance', 'seedance-cheap', 'seedance-face']);
const ESTIMATE_DISCLAIMER = '仅供参考，最终扣费以服务端账单为准，任务失败全额退还';
const AUTO_SWITCH_NOTE = '若低价组不支持当前参数或临时不可用，系统可能自动切换至高一级分组';
function roundUsd(value) {
    return Math.round(value * 1_000_000) / 1_000_000;
}
function stripOuterParens(expr) {
    let s = expr.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
        let depth = 0;
        let balanced = true;
        for (let i = 0; i < s.length - 1; i++) {
            if (s[i] === '(')
                depth++;
            else if (s[i] === ')')
                depth--;
            if (depth === 0) {
                balanced = false;
                break;
            }
        }
        if (!balanced)
            break;
        s = s.slice(1, -1).trim();
    }
    return s;
}
function splitTopLevelTernary(expr) {
    const s = stripOuterParens(expr);
    let depth = 0;
    let quote = null;
    let qPos = -1;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quote) {
            if (ch === '\\') {
                i++;
                continue;
            }
            if (ch === quote)
                quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (ch === '?' && depth === 0) {
            qPos = i;
            break;
        }
    }
    if (qPos < 0)
        return null;
    let nested = 0;
    depth = 0;
    quote = null;
    for (let i = qPos + 1; i < s.length; i++) {
        const ch = s[i];
        if (quote) {
            if (ch === '\\') {
                i++;
                continue;
            }
            if (ch === quote)
                quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (depth === 0) {
            if (ch === '?')
                nested++;
            else if (ch === ':') {
                if (nested === 0) {
                    return {
                        cond: s.slice(0, qPos).trim(),
                        whenTrue: s.slice(qPos + 1, i).trim(),
                        whenFalse: s.slice(i + 1).trim(),
                    };
                }
                nested--;
            }
        }
    }
    return null;
}
function parseTierCall(expr) {
    const s = stripOuterParens(expr);
    const m = /^tier\s*\(\s*["']([^"']+)["']\s*,\s*([\s\S]+)\)$/.exec(s);
    if (!m)
        return null;
    return { tierKey: m[1], body: m[2].trim() };
}
function splitTopLevelBy(expr, delimiter) {
    const out = [];
    let depth = 0;
    let quote = null;
    let start = 0;
    for (let i = 0; i < expr.length; i++) {
        const ch = expr[i];
        if (quote) {
            if (ch === '\\') {
                i++;
                continue;
            }
            if (ch === quote)
                quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        else if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        else if (ch === delimiter && depth === 0) {
            out.push(expr.slice(start, i).trim());
            start = i + 1;
        }
    }
    out.push(expr.slice(start).trim());
    return out.filter(Boolean);
}
function parseUsageRate(body) {
    const clean = stripOuterParens(body);
    const fixedMatch = /^fixed\s*\(\s*(\d+(?:\.\d+)?)\s*\)$/.exec(clean);
    if (fixedMatch)
        return { kind: 'call', price: Number(fixedMatch[1]), unit: '次' };
    const addTerms = splitTopLevelBy(clean, '+');
    if (addTerms.length > 1) {
        for (const term of addTerms) {
            const parsed = parseUsageRate(term);
            if (parsed)
                return parsed;
        }
        return null;
    }
    const factors = splitTopLevelBy(clean, '*').map(stripOuterParens);
    let rate = 1;
    let hasNumber = false;
    const vars = [];
    for (const f of factors) {
        if (/^\d+(?:\.\d+)?$/.test(f)) {
            rate *= Number(f);
            hasNumber = true;
            continue;
        }
        const um = /^u\s*\(\s*["']([^"']+)["']\s*\)$/.exec(f);
        if (um) {
            vars.push(um[1]);
            continue;
        }
        const innerAdd = splitTopLevelBy(f, '+');
        if (innerAdd.length > 1) {
            const constTerm = innerAdd.map(stripOuterParens).find(t => /^\d+(?:\.\d+)?$/.test(t));
            if (constTerm) {
                rate *= Number(constTerm);
                hasNumber = true;
                continue;
            }
        }
        return null;
    }
    if (!hasNumber || !vars.length)
        return null;
    if (vars.every(v => v === 'input_images'))
        return null;
    if (vars.includes('duration'))
        return { kind: 'time', price: rate, unit: 's' };
    if (vars.includes('pages'))
        return { kind: 'call', price: rate, unit: '页' };
    return { kind: 'call', price: rate, unit: '次' };
}
/** Extract named tier prices from New API `billing_expr` (e.g. `720p`, `720p_ref_video`, `max`). */
export function parseLiveBillingTiers(live) {
    const tiers = new Map();
    if (!live)
        return tiers;
    const expr = live.billing_mode === 'tiered_expr' && live.billing_expr
        ? live.billing_expr
        : live.billing_plugin_variants?.find(v => v?.billing_mode === 'tiered_expr' && v.billing_expr)?.billing_expr;
    if (!expr)
        return tiers;
    const visit = (node) => {
        const split = splitTopLevelTernary(node);
        if (split) {
            visit(split.whenTrue);
            visit(split.whenFalse);
            return;
        }
        const tier = parseTierCall(node);
        if (!tier)
            return;
        const parsed = parseUsageRate(tier.body);
        if (parsed) {
            tiers.set(tier.tierKey.toLowerCase(), { tierKey: tier.tierKey, ...parsed });
        }
    };
    visit(expr);
    return tiers;
}
/** Fallback reference-video tier rates for Seedance models when offline without `/api/pricing` `billing_expr`. */
const SEEDANCE_REF_VIDEO_FALLBACK_RATES = {
    'seedance-2.5': { '480p_ref_video': 0.4310, '720p_ref_video': 0.9676, '1080p_ref_video': 2.3820 },
    'seedance-2.0': { '480p_ref_video': 0.2560, '720p_ref_video': 0.5760, '1080p_ref_video': 1.4160 },
    'seedance-2.0-fast': { '480p_ref_video': 0.1920, '720p_ref_video': 0.4320 },
    'seedance-2.0-mini': { '480p_ref_video': 0.1440, '720p_ref_video': 0.3240 },
};
function readParamPath(params, rawPath) {
    const clean = rawPath.replace(/^input\./, '');
    let cur = params;
    for (const part of clean.split('.')) {
        if (!cur || typeof cur !== 'object' || Array.isArray(cur))
            return undefined;
        cur = cur[part];
    }
    return cur;
}
function positiveInt(val) {
    return typeof val === 'number' && Number.isInteger(val) && val > 0 ? val : undefined;
}
function positiveNum(val) {
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : undefined;
}
function countBracketOrEquality(params, rawPath, tierKey) {
    const bracket = /^input\.([A-Za-z0-9_]+)\[([A-Za-z0-9_]+)=([^\]]+)\]$/.exec(rawPath);
    if (bracket) {
        const [, arrayField, prop, allowedRaw] = bracket;
        const arr = params[arrayField];
        if (!Array.isArray(arr))
            return 0;
        const allowed = new Set(allowedRaw.split('|'));
        return arr.filter(item => item && typeof item === 'object' && allowed.has(String(item[prop]))).length;
    }
    const cond = /^input\.([A-Za-z0-9_.]+)=([A-Za-z0-9_-]+)(?:\s*\(([^)]+)\))?$/.exec(rawPath);
    if (cond) {
        const [, fieldPath, expectedVal, condTier] = cond;
        if (condTier && (!tierKey || tierKey.toLowerCase() !== condTier.toLowerCase()))
            return 0;
        const actual = readParamPath(params, fieldPath);
        return typeof actual === 'string' && actual.toLowerCase() === expectedVal.toLowerCase() ? 1 : 0;
    }
    return null;
}
function modifierMatches(modifier, params) {
    const special = countBracketOrEquality(params, modifier.param);
    if (special !== null) {
        return modifier.when === 'present' || modifier.when === 'non_empty' ? special > 0 : Boolean(special);
    }
    const val = readParamPath(params, modifier.param);
    if (modifier.when === 'present')
        return val !== undefined && val !== null;
    if (modifier.when === 'non_empty') {
        if (Array.isArray(val))
            return val.length > 0;
        if (typeof val === 'string')
            return val.trim().length > 0;
        return val !== undefined && val !== null;
    }
    return val === modifier.when;
}
function countSurchargeItems(surcharge, params, tierKey) {
    const special = countBracketOrEquality(params, surcharge.param, tierKey);
    if (special !== null)
        return special;
    const val = readParamPath(params, surcharge.param);
    if (Array.isArray(val))
        return val.length;
    if (typeof val === 'number' && Number.isFinite(val) && val > 0)
        return val;
    if (typeof val === 'string')
        return val.trim() ? 1 : 0;
    return 0;
}
function resolveTierOverrideKey(baseTier, rawSuffix, liveTiers) {
    const s = rawSuffix.replace(/^_+/, '').toLowerCase();
    const candidates = baseTier
        ? [`${baseTier}_${s}`, `${s}_${baseTier}`, s, `${baseTier}${rawSuffix.toLowerCase()}`]
        : [s];
    return candidates.find(k => liveTiers.has(k)) ?? candidates[0];
}
function pickReferenceTier(model, tierValue) {
    const tiers = model.referencePricing ?? [];
    if (!tiers.length)
        return null;
    const priceOf = (t) => t.unit_price ?? t.model_price ?? t.price;
    if (tierValue) {
        const needle = tierValue.toLowerCase();
        const matched = tiers.find(t => t.name.toLowerCase().includes(needle));
        if (matched && typeof priceOf(matched) === 'number')
            return { price: priceOf(matched), label: matched.name };
    }
    const defaultTier = tiers.find(t => t.name.includes('默认')) ?? tiers[0];
    const p = priceOf(defaultTier);
    return typeof p === 'number' ? { price: p, label: defaultTier.name } : null;
}
function isSeedreamHongniaoEligible(params) {
    const res = String(params.resolution ?? '2k').toLowerCase();
    const fmt = String(params.output_format ?? 'png').toLowerCase();
    const bg = String(params.background ?? 'auto').toLowerCase();
    const count = positiveInt(params.num_images ?? params.n ?? params.num_outputs) ?? 1;
    return res !== '1k' && fmt !== 'jpeg' && bg !== 'transparent' && count === 1;
}
function seedreamHongniaoPrice(live) {
    const variant = live?.billing_plugin_variants?.find(v => v?.plugin_key === 'aihub-seedream-hongniao');
    if (!variant?.billing_expr)
        return undefined;
    const tiers = parseLiveBillingTiers({ ...live, billing_mode: variant.billing_mode, billing_expr: variant.billing_expr });
    return [...tiers.values()][0]?.price;
}
function projectGroups(baseUsd, live, groupRatio = {}, params = {}, warnings = []) {
    const rawGroups = live?.enable_groups ?? [];
    const activeGroups = rawGroups.filter(g => !DEPRECATED_GROUPS.has(g));
    const deprecatedOnly = rawGroups.length > 0 && activeGroups.length === 0 && rawGroups.every(g => DEPRECATED_GROUPS.has(g) || REMOVED_GROUPS.has(g));
    const baseGroups = activeGroups.length ? activeGroups : rawGroups;
    const hongniaoUnit = seedreamHongniaoPrice(live);
    let groupsToProject = baseGroups;
    if (hongniaoUnit !== undefined && baseGroups.includes('seedream-cheap') && !isSeedreamHongniaoEligible(params)) {
        warnings.push('seedream-cheap（按次特惠 $0.028/次）不支持 1k / jpeg / transparent / num_images>1，将回退至标准分组计费。');
        if (baseGroups.length > 1) {
            groupsToProject = baseGroups.filter(g => g !== 'seedream-cheap');
        }
    }
    if (!groupsToProject.length) {
        return {
            estimated_cost_usd: roundUsd(baseUsd),
        };
    }
    const projections = groupsToProject
        .map(group => {
        const ratio = typeof groupRatio[group] === 'number' && Number.isFinite(groupRatio[group]) ? groupRatio[group] : 1;
        const unitUsd = group === 'seedream-cheap' && hongniaoUnit !== undefined ? hongniaoUnit : baseUsd;
        return { group, ratio, estimated_cost_usd: roundUsd(unitUsd * ratio) };
    })
        .sort((a, b) => a.estimated_cost_usd - b.estimated_cost_usd || a.ratio - b.ratio);
    const minProj = projections[0];
    const stdProj = projections.find(p => p.group !== minProj.group && p.ratio >= 1)
        ?? projections.find(p => p.ratio >= 1)
        ?? projections.at(-1);
    return {
        estimated_cost_usd: minProj.estimated_cost_usd,
        min_group_estimate: minProj,
        standard_group_estimate: stdProj,
        ...(minProj.group !== stdProj.group ? { auto_group_note: AUTO_SWITCH_NOTE } : {}),
        ...(deprecatedOnly ? {
            deprecated_groups_only: true,
            deprecated_groups_warning: `该模型当前仅在即将退役/已调整分组（${rawGroups.join('、')}）开放，请关注平台分组迁移公告。`,
        } : {}),
    };
}
/** Counterpart per-call / per-second mappings for same-basis cost comparison. */
const CALL_COUNTERPARTS = {
    'seedance-2.5': ['seedance-2.5-c'],
    'seedance-2.5-c': ['seedance-2.5'],
    'seedance-2.5-f': ['seedance-2.5-f-c'],
    'seedance-2.5-f-c': ['seedance-2.5-f'],
    'seedance-2.5-flash': ['seedance-2.5-flash-c'],
    'seedance-2.5-flash-c': ['seedance-2.5-flash'],
    'seedance-2.0': ['seedance-2.0-c'],
    'seedance-2.0-c': ['seedance-2.0'],
    'seedance-2.0-fast': ['seedance-2.0-fast-c'],
    'seedance-2.0-fast-c': ['seedance-2.0-fast'],
    'seedance-2.0-mini': ['seedance-2.0-mini-c'],
    'seedance-2.0-mini-c': ['seedance-2.0-mini'],
    'minimax-h3': ['minimax-h3-c', 'minimax-h3-768-c'],
    'minimax-h3-c': ['minimax-h3'],
    'minimax-h3-768-c': ['minimax-h3'],
};
/** Estimate USD cost on the same basis across all 7 pricingRules modes and group ratios. */
export async function estimateModelCost(model, ctx = {}) {
    const params = ctx.params ?? {};
    const live = ctx.pricingTable?.models.get(model.id);
    const groupRatio = ctx.pricingTable?.groupRatio ?? {};
    const liveTiers = parseLiveBillingTiers(live);
    const rawRules = model.pricingRules;
    const firstRefTier = model.referencePricing?.[0];
    const rules = rawRules
        ?? (firstRefTier?.quota_type === 'token' && typeof firstRefTier.input_token_price === 'number' && /字符/.test(firstRefTier.name ?? '')
            ? { mode: 'per_character' }
            : undefined);
    const warnings = [];
    const finalize = async (mode, baseUsd, ruleSource, extra = {}) => {
        const projected = baseUsd !== null ? projectGroups(baseUsd, live, groupRatio, params, warnings) : { estimated_cost_usd: null };
        const result = {
            model: model.id,
            mode,
            is_estimate: true,
            disclaimer: ESTIMATE_DISCLAIMER,
            base_cost_usd: baseUsd !== null ? roundUsd(baseUsd) : null,
            ...projected,
            ...extra,
            warnings,
            rule_source: ruleSource,
        };
        if (!ctx.skipComparison && ctx.index && result.estimated_cost_usd !== null) {
            const counterparts = CALL_COUNTERPARTS[model.id] ?? [];
            for (const otherId of counterparts) {
                if (otherId === 'minimax-h3-768-c' && String(params.resolution ?? '').toLowerCase() !== '768p')
                    continue;
                if (otherId === 'minimax-h3-c' && String(params.resolution ?? '').toLowerCase() === '768p')
                    continue;
                const otherModel = ctx.index.models.find(m => m.id === otherId);
                if (!otherModel)
                    continue;
                const otherEst = await estimateModelCost(otherModel, { ...ctx, skipComparison: true });
                if (otherEst.estimated_cost_usd !== null) {
                    const cheaper = otherEst.estimated_cost_usd < result.estimated_cost_usd ? otherId : model.id;
                    result.comparison = {
                        counterpart_model: otherId,
                        current_usd: result.estimated_cost_usd,
                        counterpart_usd: otherEst.estimated_cost_usd,
                        cheaper_model: cheaper,
                        recommendation: cheaper === otherId
                            ? `在当前时长与分辨率下，按次/对应型号 ${otherId}（约 $${otherEst.estimated_cost_usd.toFixed(4)}）比 ${model.id}（约 $${result.estimated_cost_usd.toFixed(4)}）更省。`
                            : `在当前时长与分辨率下，${model.id}（约 $${result.estimated_cost_usd.toFixed(4)}）比 ${otherId}（约 $${otherEst.estimated_cost_usd.toFixed(4)}）更划算。`,
                    };
                    break;
                }
            }
        }
        return result;
    };
    if (!rules) {
        const ref = pickReferenceTier(model, typeof params.resolution === 'string' ? params.resolution : undefined);
        if (ref) {
            return finalize('reference_fallback', ref.price, 'reference_fallback', {
                billing_unit_summary: `参考价 ${ref.label} ($${ref.price})`,
            });
        }
        if (typeof live?.model_price === 'number' && live.model_price > 0) {
            return finalize('reference_fallback', live.model_price, 'reference_fallback', {
                billing_unit_summary: `单次参考价 $${live.model_price}`,
            });
        }
        warnings.push('该模型暂无精确 pricingRules，最终费用以服务端账单为准。');
        return finalize('unavailable', null, 'unavailable');
    }
    // Mode 1: free
    if (rules.mode === 'free') {
        return finalize('free', 0, 'pricing_rules', { billing_unit_summary: '免费配套能力（$0）' });
    }
    // Mode 2: per_second
    if (rules.mode === 'per_second') {
        const rawTier = rules.tierDimension ? readParamPath(params, rules.tierDimension) : params.resolution;
        const baseTier = typeof rawTier === 'string' && rawTier.trim() ? rawTier.trim().toLowerCase() : (model.id.startsWith('minimax-h3') ? '2k' : '720p');
        let effectiveTier = baseTier;
        let overrideNeedle;
        let multiplier = 1;
        for (const mod of rules.modifiers ?? []) {
            if (!modifierMatches(mod, params))
                continue;
            if (mod.effect === 'tier_override' && mod.tierSuffix) {
                effectiveTier = resolveTierOverrideKey(baseTier, mod.tierSuffix, liveTiers);
                overrideNeedle = mod.tierSuffix.replace(/^_+/, '').toLowerCase();
                if (mod.note)
                    warnings.push(mod.note);
            }
            else if (mod.effect === 'multiplier' && typeof mod.multiplier === 'number') {
                multiplier *= mod.multiplier;
            }
        }
        let ratePerSec;
        let ruleSource = 'pricing_rules';
        const liveMatch = liveTiers.get(effectiveTier) ?? liveTiers.get(baseTier);
        if (liveMatch && liveMatch.kind === 'time') {
            ratePerSec = liveMatch.price;
            ruleSource = 'live_billing_expr';
        }
        else if (effectiveTier !== baseTier && SEEDANCE_REF_VIDEO_FALLBACK_RATES[model.id]?.[effectiveTier] !== undefined) {
            ratePerSec = SEEDANCE_REF_VIDEO_FALLBACK_RATES[model.id][effectiveTier];
        }
        else {
            const ref = (overrideNeedle ? pickReferenceTier(model, overrideNeedle) : null) ?? pickReferenceTier(model, baseTier);
            if (ref)
                ratePerSec = ref.price;
        }
        if (ratePerSec === undefined) {
            warnings.push(`未能确定 ${effectiveTier} 档位的每秒单价。`);
            return finalize('per_second', null, 'unavailable');
        }
        const source = rules.billedDurationSource ?? 'output';
        const outputSec = typeof params.duration === 'number' && params.duration > 0 ? params.duration : 5;
        let billedSec = outputSec;
        if (source === 'input') {
            billedSec = ctx.inputDurationSeconds ?? outputSec;
            if (ctx.inputDurationSeconds === undefined)
                warnings.push('未提供输入素材时长，暂按 5 秒示例估算。');
        }
        else if (source === 'output_plus_reference_video' || rules.includesReferenceVideoDuration) {
            let refSec = (ctx.referenceVideoDurations ?? []).reduce((acc, s) => acc + Math.max(0, s), 0);
            if (ctx.localReferenceVideoPaths?.length) {
                for (const p of ctx.localReferenceVideoPaths) {
                    try {
                        const measured = await measureLocalMedia(p);
                        if (typeof measured.duration_seconds === 'number')
                            refSec += measured.duration_seconds;
                    }
                    catch {
                        warnings.push(`本地参考视频 ${p} 无法通过 ffprobe 测量时长，未计入该片段时长。`);
                    }
                }
            }
            const remoteRefVideos = Array.isArray(params.video_urls) ? params.video_urls.length : 0;
            const knownCount = (ctx.referenceVideoDurations?.length ?? 0) + (ctx.localReferenceVideoPaths?.length ?? 0);
            if (remoteRefVideos > knownCount) {
                warnings.push('未计入参考视频未知时长（MiniMax H3 按输出时长 + 全部参考视频输入时长累加计费）。');
            }
            billedSec = outputSec + refSec;
        }
        const baseUsd = ratePerSec * multiplier * billedSec;
        return finalize('per_second', baseUsd, ruleSource, {
            billing_unit_summary: `${effectiveTier} $${roundUsd(ratePerSec * multiplier)}/s × ${roundUsd(billedSec)}s（计费口径：${source}）`,
        });
    }
    // Mode 3: per_call
    if (rules.mode === 'per_call') {
        const rawTier = rules.tierDimension ? readParamPath(params, rules.tierDimension) : undefined;
        const tierKey = typeof rawTier === 'string' && rawTier.trim() ? rawTier.trim().toLowerCase() : undefined;
        let multiplier = 1;
        let tierFromModifier;
        let overrideNeedle;
        for (const mod of rules.modifiers ?? []) {
            if (!modifierMatches(mod, params))
                continue;
            if (mod.effect === 'multiplier' && typeof mod.multiplier === 'number') {
                multiplier *= mod.multiplier;
            }
            else if (mod.effect === 'tier_override' && mod.tierSuffix) {
                tierFromModifier = resolveTierOverrideKey(tierKey ?? '1k', mod.tierSuffix, liveTiers);
                overrideNeedle = mod.tierSuffix.replace(/^_+/, '').toLowerCase();
                if (mod.note)
                    warnings.push(mod.note);
            }
        }
        let baseCallUsd;
        let ruleSource = 'pricing_rules';
        const lookupKey = tierFromModifier ?? (params.max_mode === true ? 'max' : tierKey);
        const liveCandidate = lookupKey
            ? (liveTiers.get(lookupKey) ?? (!tierFromModifier && tierKey ? liveTiers.get(`${tierKey}_low`) : undefined))
            : undefined;
        if (liveCandidate) {
            baseCallUsd = liveCandidate.price;
            // Live tier price already reflects the tier (e.g. max_mode, speed, medium/low), so do not double-multiply.
            multiplier = 1;
            ruleSource = 'live_billing_expr';
        }
        else if (liveTiers.size > 0 && !lookupKey) {
            const first = [...liveTiers.values()].find(t => t.kind === 'call');
            if (first) {
                baseCallUsd = first.price;
                ruleSource = 'live_billing_expr';
            }
        }
        if (baseCallUsd === undefined) {
            const refDefault = pickReferenceTier(model);
            const refMedium = overrideNeedle && tierKey
                ? pickReferenceTier(model, `${tierKey} ${overrideNeedle}`) ?? pickReferenceTier(model, overrideNeedle)
                : null;
            const refTier = refMedium ?? (tierKey ? pickReferenceTier(model, tierKey) : null);
            if (tierKey && refTier && (refTier.label.toLowerCase().includes(tierKey) || (tierKey === '1.5k' && refTier.label.includes('1.5K')))) {
                baseCallUsd = refTier.price;
                multiplier = 1;
            }
            else if (refDefault) {
                baseCallUsd = refDefault.price;
            }
            else if (typeof live?.model_price === 'number' && live.model_price > 0) {
                baseCallUsd = live.model_price;
            }
        }
        if (baseCallUsd === undefined) {
            warnings.push('未能读取该按次模型的单次基准价。');
            return finalize('per_call', null, 'unavailable');
        }
        const count = model.category === 'image' && !rules.outputCountPerCall
            ? positiveInt(params.num_images ?? params.n ?? params.num_outputs) ?? 1
            : 1;
        let surchargeUsd = 0;
        for (const s of rules.surcharges ?? []) {
            const items = countSurchargeItems(s, params, tierKey);
            if (items <= 0 || typeof s.usdPerUnit !== 'number')
                continue;
            if (s.unit === 'input_image_per_output') {
                surchargeUsd += items * s.usdPerUnit * count;
            }
            else if (s.unit === 'call') {
                surchargeUsd += s.usdPerUnit;
            }
            else {
                surchargeUsd += items * s.usdPerUnit;
            }
            if (s.note)
                warnings.push(s.note);
        }
        const baseUsd = baseCallUsd * multiplier * count + surchargeUsd;
        return finalize('per_call', baseUsd, ruleSource, {
            billing_unit_summary: `按次 $${roundUsd(baseUsd)}/次${count > 1 ? `（${count} 张）` : ''}${rules.outputCountPerCall ? `（含 ${rules.outputCountPerCall} 条输出${rules.partialSuccessProrated ? '，部分成功按实际条数折算' : ''}）` : ''}`,
            ...(rules.outputCountPerCall ? { output_count_per_call: rules.outputCountPerCall } : {}),
            ...(rules.partialSuccessProrated !== undefined ? { partial_success_prorated: rules.partialSuccessProrated } : {}),
        });
    }
    // Mode 4: per_credit
    if (rules.mode === 'per_credit') {
        const unitUsd = rules.creditUnitPriceUsd ?? 0.004;
        const baseCreditsMap = rules.baseCreditsByTier ?? {};
        const isVideoTimed = model.category === 'video' || model.referencePricing?.[0]?.quota_type === 'time';
        const rawTier = rules.tierDimension ? readParamPath(params, rules.tierDimension) : undefined;
        const defaultTier = isVideoTimed
            ? (Object.hasOwn(baseCreditsMap, '1080p') ? '1080p' : Object.keys(baseCreditsMap)[0] ?? '1080p')
            : '2k';
        const tierKey = typeof rawTier === 'string' && rawTier.trim() ? rawTier.trim().toLowerCase() : defaultTier;
        const baseCredits = baseCreditsMap[tierKey] ?? Object.values(baseCreditsMap)[0];
        let creditMultiplier = 1;
        for (const mod of rules.modifiers ?? []) {
            if (!modifierMatches(mod, params))
                continue;
            if (mod.effect === 'multiplier' && typeof mod.multiplier === 'number') {
                creditMultiplier *= mod.multiplier;
                if (mod.note)
                    warnings.push(mod.note);
            }
        }
        const duration = isVideoTimed
            ? positiveNum(readParamPath(params, 'input.settings.duration') ?? params.duration) ?? 5
            : 1;
        const nVal = readParamPath(params, 'input.settings.n') ?? params.n ?? params.num_outputs ?? 1;
        const count = positiveInt(nVal) ?? 1;
        let surchargeCredits = 0;
        let surchargeUsd = 0;
        for (const s of rules.surcharges ?? []) {
            const items = countSurchargeItems(s, params, tierKey);
            if (items > 0) {
                const factor = s.unit === 'second' && isVideoTimed ? duration : 1;
                if (typeof s.creditsPerUnit === 'number')
                    surchargeCredits += items * s.creditsPerUnit * factor;
                if (typeof s.usdPerUnit === 'number')
                    surchargeUsd += items * s.usdPerUnit * factor;
                if (s.note)
                    warnings.push(s.note);
            }
        }
        if (typeof baseCredits === 'number') {
            const totalCredits = isVideoTimed
                ? (baseCredits * creditMultiplier) * duration + surchargeCredits
                : baseCredits * creditMultiplier * (rules.perOutputImage ? count : 1) + surchargeCredits;
            const baseUsd = totalCredits * unitUsd + surchargeUsd;
            return finalize('per_credit', baseUsd, 'pricing_rules', {
                billing_unit_summary: isVideoTimed
                    ? `${tierKey} × ${duration}s 共 ${roundUsd(totalCredits)} credits × $${unitUsd}/credit`
                    : `${tierKey} 共 ${roundUsd(totalCredits)} credits × $${unitUsd}/credit`,
            });
        }
        const ref = pickReferenceTier(model, tierKey);
        if (ref) {
            const refBase = isVideoTimed ? ref.price * duration : ref.price;
            const baseUsd = refBase + surchargeCredits * unitUsd + surchargeUsd;
            return finalize('per_credit', baseUsd, 'reference_fallback', {
                billing_unit_summary: `参考档位 ${ref.label}${isVideoTimed ? ` × ${duration}s` : ''} + 附加项 $${roundUsd(baseUsd)}`,
            });
        }
        return finalize('per_credit', null, 'unavailable');
    }
    // Mode 5: per_character
    if (rules.mode === 'per_character') {
        const textVal = typeof params.text === 'string'
            ? params.text
            : Array.isArray(params.inputs)
                ? params.inputs.map(i => i?.text ?? '').join('')
                : '';
        const chars = Array.from(textVal).length;
        const ref = pickReferenceTier(model);
        const rawRate = ref?.price ?? firstRefTier?.input_token_price;
        const ratePerChar = typeof rawRate === 'number' ? (rawRate > 1 ? rawRate / 1_000_000 : rawRate) : undefined;
        if (ratePerChar === undefined)
            return finalize('per_character', null, 'unavailable');
        const baseUsd = chars * ratePerChar;
        return finalize('per_character', baseUsd, rawRules ? 'pricing_rules' : 'reference_fallback', {
            billing_unit_summary: `${chars} 字符 × $${ratePerChar}/字符`,
        });
    }
    // Mode 6: per_page
    if (rules.mode === 'per_page') {
        const pages = ctx.pages ?? (typeof params.pages === 'number' && params.pages > 0 ? params.pages : 1);
        const ref = pickReferenceTier(model);
        const rate = ref?.price ?? live?.model_price;
        if (typeof rate !== 'number')
            return finalize('per_page', null, 'unavailable');
        return finalize('per_page', rate * pages, 'pricing_rules', {
            billing_unit_summary: `${pages} 页 × $${rate}/页`,
        });
    }
    // Mode 7: per_token
    const tokenTier = model.referencePricing?.[0];
    if (tokenTier && (tokenTier.input_token_price !== undefined || tokenTier.image_output_token_price !== undefined)) {
        const promptText = typeof params.prompt === 'string' ? params.prompt : JSON.stringify(params.contents ?? '');
        const estInputTokens = Math.max(100, Math.ceil(Array.from(promptText).length * 0.75));
        const estImageOutTokens = 1290; // Typical 1K/2K image output token budget for estimation.
        const nVal = typeof params.n === 'number' && params.n > 0 ? params.n : typeof params.num_outputs === 'number' && params.num_outputs > 0 ? params.num_outputs : 1;
        const inCost = (estInputTokens / 1_000_000) * (tokenTier.input_token_price ?? 0);
        const outCost = ((estImageOutTokens * nVal) / 1_000_000) * (tokenTier.image_output_token_price ?? tokenTier.output_token_price ?? 0);
        warnings.push('按 Token 估算基于常见输出图像 Token 量（约 1290 tokens/张），实际扣费取决于分辨率与输出 Token 数。');
        return finalize('per_token', inCost + outCost, 'pricing_rules', {
            billing_unit_summary: `输入 $${tokenTier.input_token_price ?? 0}/1M + 图像输出 $${tokenTier.image_output_token_price ?? tokenTier.output_token_price ?? 0}/1M tokens`,
        });
    }
    return finalize('per_token', null, 'unavailable');
}
