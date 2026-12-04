/** Same-basis USD cost estimation engine across all 7 pricingRules modes and live /api/pricing group ratios. */
import type { PricingEntry, PricingTable } from './apiClient.js';
import type { IndexModelEntry, PricingIndex, PricingModifier, PricingRules, PricingSurcharge } from './catalog.js';
import { measureLocalMedia } from './download.js';

export const DEPRECATED_GROUPS = new Set(['default', 'Official', 'Enterprise']);
const ESTIMATE_DISCLAIMER = '仅供参考，最终扣费以服务端账单为准，任务失败全额退还';
const AUTO_SWITCH_NOTE = '若低价组不支持当前参数或临时不可用，系统可能自动切换至高一级分组';

export interface GroupProjection {
  group: string;
  ratio: number;
  estimated_cost_usd: number;
}

export interface CallVariantComparison {
  counterpart_model: string;
  current_usd: number;
  counterpart_usd: number;
  cheaper_model: string;
  recommendation: string;
}

export interface CostEstimate {
  model: string;
  mode: PricingRules['mode'] | 'reference_fallback' | 'unavailable';
  is_estimate: true;
  disclaimer: string;
  base_cost_usd: number | null;
  estimated_cost_usd: number | null;
  min_group_estimate?: GroupProjection;
  standard_group_estimate?: GroupProjection;
  auto_group_note?: string;
  billing_unit_summary?: string;
  output_count_per_call?: number;
  partial_success_prorated?: boolean;
  deprecated_groups_only?: boolean;
  deprecated_groups_warning?: string;
  comparison?: CallVariantComparison;
  warnings: string[];
  rule_source: 'live_billing_expr' | 'pricing_rules' | 'reference_fallback' | 'unavailable';
}

export interface EstimateContext {
  params?: Record<string, unknown>;
  inputDurationSeconds?: number;
  referenceVideoDurations?: number[];
  localReferenceVideoPaths?: string[];
  pages?: number;
  pricingTable?: PricingTable;
  index?: PricingIndex;
  skipComparison?: boolean;
}

interface ParsedTier {
  tierKey: string;
  kind: 'time' | 'call' | 'token';
  price: number;
  unit: string;
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function stripOuterParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let balanced = true;
    for (let i = 0; i < s.length - 1; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') depth--;
      if (depth === 0) { balanced = false; break; }
    }
    if (!balanced) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelTernary(expr: string): { cond: string; whenTrue: string; whenFalse: string } | null {
  const s = stripOuterParens(expr);
  let depth = 0;
  let quote: string | null = null;
  let qPos = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === '?' && depth === 0) { qPos = i; break; }
  }
  if (qPos < 0) return null;
  let nested = 0;
  depth = 0;
  quote = null;
  for (let i = qPos + 1; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0) {
      if (ch === '?') nested++;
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

function parseTierCall(expr: string): { tierKey: string; body: string } | null {
  const s = stripOuterParens(expr);
  const m = /^tier\s*\(\s*["']([^"']+)["']\s*,\s*([\s\S]+)\)$/.exec(s);
  if (!m) return null;
  return { tierKey: m[1]!, body: m[2]!.trim() };
}

function parseUsageRate(body: string): { kind: 'time' | 'call'; price: number; unit: string } | null {
  const clean = stripOuterParens(body);
  const fixedMatch = /^fixed\s*\(\s*(\d+(?:\.\d+)?)\s*\)$/.exec(clean);
  if (fixedMatch) return { kind: 'call', price: Number(fixedMatch[1]), unit: '次' };
  const factors = clean.split('*').map(stripOuterParens);
  let rate = 1;
  let hasNumber = false;
  const vars: string[] = [];
  for (const f of factors) {
    if (/^\d+(?:\.\d+)?$/.test(f)) { rate *= Number(f); hasNumber = true; continue; }
    const um = /^u\s*\(\s*["']([^"']+)["']\s*\)$/.exec(f);
    if (um) { vars.push(um[1]!); continue; }
    return null;
  }
  if (!hasNumber || !vars.length) return null;
  if (vars.includes('duration')) return { kind: 'time', price: rate, unit: 's' };
  if (vars.includes('pages')) return { kind: 'call', price: rate, unit: '页' };
  return { kind: 'call', price: rate, unit: '次' };
}

/** Extract named tier prices from New API `billing_expr` (e.g. `720p`, `720p_ref_video`, `max`). */
export function parseLiveBillingTiers(live?: PricingEntry): Map<string, ParsedTier> {
  const tiers = new Map<string, ParsedTier>();
  if (!live) return tiers;
  const expr = live.billing_mode === 'tiered_expr' && live.billing_expr
    ? live.billing_expr
    : live.billing_plugin_variants?.find(v => v?.billing_mode === 'tiered_expr' && v.billing_expr)?.billing_expr;
  if (!expr) return tiers;
  const visit = (node: string) => {
    const split = splitTopLevelTernary(node);
    if (split) {
      visit(split.whenTrue);
      visit(split.whenFalse);
      return;
    }
    const tier = parseTierCall(node);
    if (!tier) return;
    const parsed = parseUsageRate(tier.body);
    if (parsed) {
      tiers.set(tier.tierKey.toLowerCase(), { tierKey: tier.tierKey, ...parsed });
    }
  };
  visit(expr);
  return tiers;
}

/** Fallback reference-video tier rates for Seedance models when offline without `/api/pricing` `billing_expr`. */
const SEEDANCE_REF_VIDEO_FALLBACK_RATES: Record<string, Record<string, number>> = {
  'seedance-2.5': { '480p_ref_video': 0.4310, '720p_ref_video': 0.9676, '1080p_ref_video': 2.3820 },
  'seedance-2.0': { '480p_ref_video': 0.2560, '720p_ref_video': 0.5760, '1080p_ref_video': 1.4160 },
  'seedance-2.0-fast': { '480p_ref_video': 0.1920, '720p_ref_video': 0.4320 },
  'seedance-2.0-mini': { '480p_ref_video': 0.1440, '720p_ref_video': 0.3240 },
};

function readParamPath(params: Record<string, unknown>, rawPath: string): unknown {
  const clean = rawPath.replace(/^input\./, '');
  let cur: unknown = params;
  for (const part of clean.split('.')) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function modifierMatches(modifier: PricingModifier, params: Record<string, unknown>): boolean {
  const val = readParamPath(params, modifier.param);
  if (modifier.when === 'present') return val !== undefined && val !== null;
  if (modifier.when === 'non_empty') {
    if (Array.isArray(val)) return val.length > 0;
    if (typeof val === 'string') return val.trim().length > 0;
    return val !== undefined && val !== null;
  }
  return val === modifier.when;
}

function countSurchargeItems(surcharge: PricingSurcharge, params: Record<string, unknown>): number {
  const match = /^input\.([A-Za-z0-9_]+)\[([A-Za-z0-9_]+)=([^\]]+)\]$/.exec(surcharge.param);
  if (match) {
    const [, arrayField, prop, allowedRaw] = match;
    const arr = params[arrayField!];
    if (!Array.isArray(arr)) return 0;
    const allowed = new Set(allowedRaw!.split('|'));
    return arr.filter(item => item && typeof item === 'object' && allowed.has(String((item as Record<string, unknown>)[prop!]))).length;
  }
  const val = readParamPath(params, surcharge.param);
  if (Array.isArray(val)) return val.length;
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  return 0;
}

function pickReferenceTier(model: IndexModelEntry, tierValue?: string): { price: number; label: string } | null {
  const tiers = model.referencePricing ?? [];
  if (!tiers.length) return null;
  const priceOf = (t: (typeof tiers)[number]) => t.unit_price ?? t.model_price ?? t.price;
  if (tierValue) {
    const needle = tierValue.toLowerCase();
    const matched = tiers.find(t => t.name.toLowerCase().includes(needle));
    if (matched && typeof priceOf(matched) === 'number') return { price: priceOf(matched)!, label: matched.name };
  }
  const defaultTier = tiers.find(t => t.name.includes('默认')) ?? tiers[0]!;
  const p = priceOf(defaultTier);
  return typeof p === 'number' ? { price: p, label: defaultTier.name } : null;
}

function projectGroups(
  baseUsd: number,
  live?: PricingEntry,
  groupRatio: Record<string, number> = {},
): Pick<CostEstimate, 'estimated_cost_usd' | 'min_group_estimate' | 'standard_group_estimate' | 'auto_group_note' | 'deprecated_groups_only' | 'deprecated_groups_warning'> {
  const rawGroups = live?.enable_groups ?? [];
  const activeGroups = rawGroups.filter(g => !DEPRECATED_GROUPS.has(g));
  const deprecatedOnly = rawGroups.length > 0 && activeGroups.length === 0;
  const groupsToProject = activeGroups.length ? activeGroups : rawGroups;
  if (!groupsToProject.length) {
    return {
      estimated_cost_usd: roundUsd(baseUsd),
    };
  }
  const projections: GroupProjection[] = groupsToProject
    .map(group => {
      const ratio = typeof groupRatio[group] === 'number' && Number.isFinite(groupRatio[group]) ? groupRatio[group]! : 1;
      return { group, ratio, estimated_cost_usd: roundUsd(baseUsd * ratio) };
    })
    .sort((a, b) => a.ratio - b.ratio);
  const minProj = projections[0]!;
  const stdProj = projections.find(p => p.ratio >= 1) ?? projections.at(-1)!;
  return {
    estimated_cost_usd: minProj.estimated_cost_usd,
    min_group_estimate: minProj,
    standard_group_estimate: stdProj,
    ...(minProj.group !== stdProj.group ? { auto_group_note: AUTO_SWITCH_NOTE } : {}),
    ...(deprecatedOnly ? {
      deprecated_groups_only: true,
      deprecated_groups_warning: `该模型当前仅在即将退役分组（${rawGroups.join('、')}）开放，请关注平台分组迁移公告。`,
    } : {}),
  };
}

/** Counterpart per-call / per-second mappings for same-basis cost comparison. */
const CALL_COUNTERPARTS: Record<string, string[]> = {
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
export async function estimateModelCost(
  model: IndexModelEntry,
  ctx: EstimateContext = {},
): Promise<CostEstimate> {
  const params = ctx.params ?? {};
  const live = ctx.pricingTable?.models.get(model.id);
  const groupRatio = ctx.pricingTable?.groupRatio ?? {};
  const liveTiers = parseLiveBillingTiers(live);
  const rawRules = model.pricingRules;
  const firstRefTier = model.referencePricing?.[0];
  const rules: PricingRules | undefined = rawRules
    ?? (firstRefTier?.quota_type === 'token' && typeof firstRefTier.input_token_price === 'number' && /字符/.test(firstRefTier.name ?? '')
      ? { mode: 'per_character' }
      : undefined);
  const warnings: string[] = [];

  const finalize = async (
    mode: CostEstimate['mode'],
    baseUsd: number | null,
    ruleSource: CostEstimate['rule_source'],
    extra: Partial<CostEstimate> = {},
  ): Promise<CostEstimate> => {
    const projected = baseUsd !== null ? projectGroups(baseUsd, live, groupRatio) : { estimated_cost_usd: null };
    const result: CostEstimate = {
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
        if (otherId === 'minimax-h3-768-c' && String(params.resolution ?? '').toLowerCase() !== '768p') continue;
        if (otherId === 'minimax-h3-c' && String(params.resolution ?? '').toLowerCase() === '768p') continue;
        const otherModel = ctx.index.models.find(m => m.id === otherId);
        if (!otherModel) continue;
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
    let multiplier = 1;
    for (const mod of rules.modifiers ?? []) {
      if (!modifierMatches(mod, params)) continue;
      if (mod.effect === 'tier_override' && mod.tierSuffix) {
        effectiveTier = `${baseTier}${mod.tierSuffix.toLowerCase()}`;
        if (mod.note) warnings.push(mod.note);
      } else if (mod.effect === 'multiplier' && typeof mod.multiplier === 'number') {
        multiplier *= mod.multiplier;
      }
    }

    let ratePerSec: number | undefined;
    let ruleSource: CostEstimate['rule_source'] = 'pricing_rules';
    const liveMatch = liveTiers.get(effectiveTier) ?? liveTiers.get(baseTier);
    if (liveMatch && liveMatch.kind === 'time') {
      ratePerSec = liveMatch.price;
      ruleSource = 'live_billing_expr';
    } else if (effectiveTier !== baseTier && SEEDANCE_REF_VIDEO_FALLBACK_RATES[model.id]?.[effectiveTier] !== undefined) {
      ratePerSec = SEEDANCE_REF_VIDEO_FALLBACK_RATES[model.id]![effectiveTier];
    } else {
      const ref = pickReferenceTier(model, baseTier);
      if (ref) ratePerSec = ref.price;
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
      if (ctx.inputDurationSeconds === undefined) warnings.push('未提供输入素材时长，暂按 5 秒示例估算。');
    } else if (source === 'output_plus_reference_video' || rules.includesReferenceVideoDuration) {
      let refSec = (ctx.referenceVideoDurations ?? []).reduce((acc, s) => acc + Math.max(0, s), 0);
      if (ctx.localReferenceVideoPaths?.length) {
        for (const p of ctx.localReferenceVideoPaths) {
          try {
            const measured = await measureLocalMedia(p);
            if (typeof measured.duration_seconds === 'number') refSec += measured.duration_seconds;
          } catch {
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
    let tierFromModifier: string | undefined;
    for (const mod of rules.modifiers ?? []) {
      if (!modifierMatches(mod, params)) continue;
      if (mod.effect === 'multiplier' && typeof mod.multiplier === 'number') {
        multiplier *= mod.multiplier;
      } else if (mod.effect === 'tier_override' && mod.tierSuffix) {
        tierFromModifier = `${tierKey ?? 'default'}${mod.tierSuffix.toLowerCase()}`;
      }
    }

    let baseCallUsd: number | undefined;
    let ruleSource: CostEstimate['rule_source'] = 'pricing_rules';
    const lookupKey = tierFromModifier ?? (params.max_mode === true ? 'max' : tierKey);
    if (lookupKey && liveTiers.has(lookupKey)) {
      baseCallUsd = liveTiers.get(lookupKey)!.price;
      // Live tier price already reflects the tier (e.g. max_mode or speed), so do not double-multiply.
      multiplier = 1;
      ruleSource = 'live_billing_expr';
    } else if (liveTiers.size > 0 && !lookupKey) {
      const first = [...liveTiers.values()].find(t => t.kind === 'call');
      if (first) { baseCallUsd = first.price; ruleSource = 'live_billing_expr'; }
    }
    if (baseCallUsd === undefined) {
      const refDefault = pickReferenceTier(model, tierFromModifier ? undefined : undefined);
      const refTier = tierKey ? pickReferenceTier(model, tierKey) : null;
      // For Midjourney speed modifiers, referencePricing already stores per-speed prices; avoid double multiplying if matched directly.
      if (tierKey && refTier && refTier.label.toLowerCase().includes(tierKey)) {
        baseCallUsd = refTier.price;
        multiplier = 1;
      } else if (refDefault) {
        baseCallUsd = refDefault.price;
      } else if (typeof live?.model_price === 'number' && live.model_price > 0) {
        baseCallUsd = live.model_price;
      }
    }
    if (baseCallUsd === undefined) {
      warnings.push('未能读取该按次模型的单次基准价。');
      return finalize('per_call', null, 'unavailable');
    }
    const baseUsd = baseCallUsd * multiplier;
    return finalize('per_call', baseUsd, ruleSource, {
      billing_unit_summary: `按次 $${roundUsd(baseUsd)}/次${rules.outputCountPerCall ? `（含 ${rules.outputCountPerCall} 条输出${rules.partialSuccessProrated ? '，部分成功按实际条数折算' : ''}）` : ''}`,
      ...(rules.outputCountPerCall ? { output_count_per_call: rules.outputCountPerCall } : {}),
      ...(rules.partialSuccessProrated !== undefined ? { partial_success_prorated: rules.partialSuccessProrated } : {}),
    });
  }

  // Mode 4: per_credit
  if (rules.mode === 'per_credit') {
    const unitUsd = rules.creditUnitPriceUsd ?? 0.004;
    const rawTier = rules.tierDimension ? readParamPath(params, rules.tierDimension) : undefined;
    const tierKey = typeof rawTier === 'string' && rawTier.trim() ? rawTier.trim().toLowerCase() : '2k';
    const baseCreditsMap = rules.baseCreditsByTier ?? {};
    const baseCredits = baseCreditsMap[tierKey] ?? Object.values(baseCreditsMap)[0];
    const nVal = readParamPath(params, 'input.settings.n') ?? params.n ?? params.num_outputs ?? 1;
    const count = typeof nVal === 'number' && Number.isInteger(nVal) && nVal > 0 ? nVal : 1;
    let surchargeCredits = 0;
    let surchargeUsd = 0;
    for (const s of rules.surcharges ?? []) {
      const items = countSurchargeItems(s, params);
      if (items > 0) {
        if (typeof s.creditsPerUnit === 'number') surchargeCredits += items * s.creditsPerUnit;
        if (typeof s.usdPerUnit === 'number') surchargeUsd += items * s.usdPerUnit;
      }
    }
    if (typeof baseCredits === 'number') {
      const totalCredits = baseCredits * (rules.perOutputImage ? count : 1) + surchargeCredits;
      const baseUsd = totalCredits * unitUsd + surchargeUsd;
      return finalize('per_credit', baseUsd, 'pricing_rules', {
        billing_unit_summary: `${tierKey} 共 ${roundUsd(totalCredits)} credits × $${unitUsd}/credit`,
      });
    }
    const ref = pickReferenceTier(model, tierKey);
    if (ref) {
      const baseUsd = ref.price + surchargeCredits * unitUsd + surchargeUsd;
      return finalize('per_credit', baseUsd, 'reference_fallback', {
        billing_unit_summary: `参考档位 ${ref.label} + 附加项 $${roundUsd(baseUsd)}`,
      });
    }
    return finalize('per_credit', null, 'unavailable');
  }

  // Mode 5: per_character
  if (rules.mode === 'per_character') {
    const textVal = typeof params.text === 'string'
      ? params.text
      : Array.isArray(params.inputs)
        ? (params.inputs as Array<{ text?: string }>).map(i => i?.text ?? '').join('')
        : '';
    const chars = Array.from(textVal).length;
    const ref = pickReferenceTier(model);
    const rawRate = ref?.price ?? firstRefTier?.input_token_price;
    const ratePerChar = typeof rawRate === 'number' ? (rawRate > 1 ? rawRate / 1_000_000 : rawRate) : undefined;
    if (ratePerChar === undefined) return finalize('per_character', null, 'unavailable');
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
    if (typeof rate !== 'number') return finalize('per_page', null, 'unavailable');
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
