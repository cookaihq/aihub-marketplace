/** Route C model discovery, executable intersection, group diagnostics, describe, and dynamic validation. */
import { AihubmaxClient, ApiError, type LiveModel, type PricingEntry, type PricingTable } from './apiClient.js';
import { AIHUB_CATALOG_BASE_URL } from './config.js';
import { AIHUB_KEYS_CONSOLE_URL, formatKeyIdentity, type KeyIdentityContext } from './keyGroupError.js';
import {
  findIndexModel,
  loadBundledFallbackIndex,
  loadModelApiSpec,
  loadModelDetailDoc,
  loadPricingIndex,
  resolveExecutionProtocol,
  retiredOrHiddenModelHint,
  type ApiParameterSpec,
  type CatalogSource,
  type IndexLoadOptions,
  type IndexModelEntry,
  type ModelApiSpec,
  type PricingIndex,
} from './catalog.js';
import { DEPRECATED_GROUPS, REMOVED_GROUPS, estimateModelCost } from './pricing.js';
import { ELEVEN_ALL_V3_MODELS, ELEVEN_MUSIC_MODEL, SCRIBE_MODELS, VOICE_CREATE_MODEL, VOICE_DESIGN_MODEL, validateElevenLabsV3 } from './elevenlabs.js';
import { isSunoModel, SUNO_DEFAULT_MODEL, validateSunoV3 } from './suno.js';
import type { ExecutionProtocol, Media } from './state.js';

export const IMAGE_DEFAULT_MODELS = {
  generation: ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'],
  edit: ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'],
} as const;

export const VIDEO_DEFAULT_MODELS = {
  generation: ['seedance-2.5', 'seedance-2.5-c'],
  c1: ['sync-3'],
  c2: ['fabric-1.0'],
} as const;

export const PREFERRED_MODELS = {
  image: ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'],
  video: ['seedance-2.5', 'seedance-2.5-f', 'minimax-h3', 'magi-2', 'sync-3', 'fabric-1.0'],
  audio: ['eleven_v4/text-to-speech', 'eleven_v4/text-to-dialogue', 'paraformer-v2', SUNO_DEFAULT_MODEL],
} as const;

const EXCLUDED_TOOL_MODELS = new Set(['doc2x-v3', 'aihub-file-upload', 'gpt-realtime-2.1', 'gpt-realtime-2.1-mini']);

export function mediaForIndexEntry(entry: IndexModelEntry): Media | null {
  if (entry.category === 'image') return 'image';
  if (entry.category === 'video') return 'video';
  if (entry.category === 'audio') return 'audio';
  if (entry.id === VOICE_CREATE_MODEL || entry.id === 'elevenlabs/public-voices') return 'audio';
  return null;
}

/** Check whether a model is visible to the current API key's `/v1/models` list. */
export function generationModelAvailable(live: Map<string, LiveModel>, model: string, params: Record<string, unknown> = {}): boolean {
  if (live.has(model)) return true;
  if (model === 'fabric-1.0' && ['480p', '720p'].includes(String(params.resolution)) && live.has(`${model}[${params.resolution}]`)) return true;
  return false;
}

function isV1ModelsBillingEligible(entry?: PricingEntry): boolean {
  if (!entry) return false;
  return entry.quota_type === 1
    || (typeof entry.model_price === 'number' && entry.model_price > 0)
    || (entry.billing_mode === 'tiered_expr' && Boolean(entry.billing_expr?.trim()))
    || (typeof entry.model_ratio === 'number' && entry.model_ratio > 0 && entry.model_ratio !== 37.5);
}

/**
 * New API's `/v1/models` checks `HasModelBillingConfig`, omitting models whose
 * billing lives solely in `billing_plugin_variants` (default `model_ratio=37.5`,
 * `model_price=0`, `quota_type=0`, empty `billing_expr`) even when executable on `/v3/task/submit`.
 */
export function isOmittedFromV1ModelsByPluginBilling(entry?: PricingEntry): boolean {
  return Boolean(entry?.billing_plugin_variants?.length) && !isV1ModelsBillingEligible(entry);
}

/** Infer active key groups from single-group canary models visible in `/v1/models`. */
export function inferKeyGroupVisibility(
  live: Map<string, LiveModel>,
  pricingTable: PricingTable,
): { activeGroups: Set<string>; groupsWithCanaries: Set<string>; isFullAuto: boolean } {
  const activeGroups = new Set<string>();
  const groupsWithCanaries = new Set<string>();
  for (const m of pricingTable.models.values()) {
    if (isOmittedFromV1ModelsByPluginBilling(m) || !isV1ModelsBillingEligible(m)) continue;
    if (m.enable_groups?.length !== 1) continue;
    const g = m.enable_groups[0]!;
    groupsWithCanaries.add(g);
    if (live.has(m.model_name)) activeGroups.add(g);
  }
  const isFullAuto = activeGroups.size >= 6;
  if (isFullAuto) {
    for (const g of Object.keys(pricingTable.groupRatio ?? {})) activeGroups.add(g);
    for (const m of pricingTable.models.values()) {
      for (const g of m.enable_groups ?? []) activeGroups.add(g);
    }
  }
  return { activeGroups, groupsWithCanaries, isFullAuto };
}

/** Verify model execution eligibility accounting for New API `/v1/models` `billing_plugin_variants` omission. */
export function canAttemptModelExecution(
  live: Map<string, LiveModel>,
  pricingTable: PricingTable,
  model: string,
  params: Record<string, unknown> = {},
): boolean {
  if (generationModelAvailable(live, model, params)) return true;
  const entry = pricingTable.models.get(model);
  if (!isOmittedFromV1ModelsByPluginBilling(entry)) return false;
  const { activeGroups, groupsWithCanaries } = inferKeyGroupVisibility(live, pricingTable);
  const groups = entry!.enable_groups ?? [];
  return groups.length === 0 || groups.some(g => activeGroups.has(g) || !groupsWithCanaries.has(g));
}

/** Diagnose why a model present in `/api/pricing` is absent from the current Key's `/v1/models`. */
export function diagnoseUnavailableModel(
  modelId: string,
  pricingEntry: PricingEntry | undefined,
  liveModels: Map<string, LiveModel>,
  keyCtx?: KeyIdentityContext,
): {
  reason: string;
  enable_groups: string[];
  deprecated_groups_involved: string[];
  removed_groups_involved?: string[];
  key_source?: string;
  masked_key?: string;
  next_step: string;
} | undefined {
  if (liveModels.has(modelId)) return undefined;
  const keyIdentity = formatKeyIdentity(keyCtx);
  const keySource = keyCtx?.keySource?.trim() || undefined;
  const maskedKey = keyCtx?.maskedKey?.trim() || undefined;
  if (!pricingEntry) {
    return {
      reason: `模型 ${modelId} 当前未在平台 /api/pricing 中启用。如为手动指定模型，也请核对模型 ID 是否拼写正确。`,
      enable_groups: [],
      deprecated_groups_involved: [],
      ...(keySource ? { key_source: keySource } : {}),
      ...(maskedKey ? { masked_key: maskedKey } : {}),
      next_step: `${keyIdentity}请通过 models 查询当前平台已启用的可用模型。`,
    };
  }
  const enableGroups = pricingEntry.enable_groups ?? [];
  const activeGroups = enableGroups.filter(g => !DEPRECATED_GROUPS.has(g) && !REMOVED_GROUPS.has(g));
  const deprecatedGroups = enableGroups.filter(g => DEPRECATED_GROUPS.has(g));
  const removedGroups = enableGroups.filter(g => REMOVED_GROUPS.has(g));
  const groupList = activeGroups.length ? activeGroups.join('、') : enableGroups.join('、');
  const legacyNote = removedGroups.length
    ? `；注意原旧分组（${removedGroups.join('、')}）已拆分为独立厂商/优惠分组，若旧 Key 仍写死旧分组将触发 403`
    : '';
  return {
    reason: `模型 ${modelId} 已在平台启用（所属分组：${groupList || '未声明'}），但不在当前 API Key 的 /v1/models 可见清单中。可能原因：当前 Key 未包含对应分组、选用了 auto 但自定义「自动分组顺序」未覆盖该模型、仍绑定即将退役分组（default/Official/Enterprise）或未开启完整「全局 Auto」自动分组${legacyNote}。`,
    enable_groups: enableGroups,
    deprecated_groups_involved: deprecatedGroups,
    ...(removedGroups.length ? { removed_groups_involved: removedGroups } : {}),
    ...(keySource ? { key_source: keySource } : {}),
    ...(maskedKey ? { masked_key: maskedKey } : {}),
    next_step: `${keyIdentity}请前往 AIhub 控制台 ${AIHUB_KEYS_CONSOLE_URL} 修改该 API Key 的分组，或使用 aihub-setting 的 key-update 修改；如不熟悉分组配置，建议将分组修改为 auto，并将「自动分组顺序」设置为完整「全局 Auto」（控制台点击「恢复全局 Auto」，或通过 aihub-setting 设置 group="auto"、auto_groups=[]、cross_group_retry=true）。`,
  };
}

export interface ModelsQueryOptions extends IndexLoadOptions, KeyIdentityContext {
  includeNonEntry?: boolean;
}

/**
 * Route C three-source executable discovery:
 * `in(/api/pricing) ∧ in(/v1/models) ∧ ¬in(index.hiddenModels)`
 */
export async function models(
  client: AihubmaxClient,
  media?: Media,
  keyword?: string,
  opts: ModelsQueryOptions = {},
) {
  const indexResult = await loadPricingIndex({ ...opts, client, online: opts.online ?? true });
  const { index, source: catalogSource } = indexResult;
  const hiddenSet = new Set(index.hiddenModels ?? []);
  const kw = keyword?.trim().toLowerCase();

  let live: Map<string, LiveModel>;
  let pricingTable: PricingTable;
  try {
    [live, pricingTable] = await Promise.all([client.listLiveModels(), client.getPricing()]);
  } catch (error) {
    const fallbackRows = index.models
      .filter(entry => {
        if (hiddenSet.has(entry.id) || EXCLUDED_TOOL_MODELS.has(entry.id)) return false;
        const m = mediaForIndexEntry(entry);
        if (!m || (media && m !== media)) return false;
        if (kw && !`${entry.id} ${entry.displayName ?? ''} ${entry.description ?? ''}`.toLowerCase().includes(kw)) return false;
        return true;
      })
      .map(entry => ({
        model: entry.id,
        display_name: entry.displayName ?? entry.id,
        media: mediaForIndexEntry(entry),
        protocol: resolveExecutionProtocol(undefined, entry).protocol,
        ...(entry.workflow ? { workflow: entry.workflow } : {}),
      }));
    return {
      status: 'availability_unknown',
      availability_known: false,
      catalog_source: catalogSource,
      catalog_version: index.version,
      models: [],
      catalog_only: fallbackRows,
      error: (error as Error).message,
      ...(error instanceof ApiError ? {
        failure: {
          http_status: error.status,
          code: error.code,
          type: error.type,
          request_id: error.requestId,
          ambiguous: error.ambiguous,
          ...(error.details ? { details: error.details } : {}),
        },
      } : {}),
    };
  }

  // Normalize Fabric billing variants (fabric-1.0[480p], fabric-1.0[720p]) across live & pricing maps.
  const effectiveLive = new Map(live);
  const fabricResolutions = (['480p', '720p'] as const).filter(res =>
    live.has(`fabric-1.0[${res}]`) || live.has('fabric-1.0'),
  );
  if (!effectiveLive.has('fabric-1.0') && fabricResolutions.length > 0) {
    effectiveLive.set('fabric-1.0', { id: 'fabric-1.0' });
  }
  const effectivePricing = new Map(pricingTable.models);
  if (!effectivePricing.has('fabric-1.0')) {
    const fabricVariant = pricingTable.models.get('fabric-1.0[720p]') ?? pricingTable.models.get('fabric-1.0[480p]');
    if (fabricVariant) {
      effectivePricing.set('fabric-1.0', { ...fabricVariant, model_name: 'fabric-1.0' });
    }
  }

  const indexById = new Map(index.models.map(m => [m.id, m]));
  const { activeGroups } = inferKeyGroupVisibility(effectiveLive, {
    models: effectivePricing,
    groupRatio: pricingTable.groupRatio,
  });
  const rows: Array<Record<string, unknown>> = [];
  const unavailableDiagnostics: Array<Record<string, unknown>> = [];
  const matchedIds = new Set<string>();

  for (const [id, pricingEntry] of effectivePricing.entries()) {
    if (hiddenSet.has(id) || EXCLUDED_TOOL_MODELS.has(id)) continue;
    const indexEntry = indexById.get(id);
    if (!indexEntry || indexEntry.category === 'chat') continue;
    const entryMedia = mediaForIndexEntry(indexEntry);
    if (!entryMedia) continue;
    if (media && entryMedia !== media) continue;
    if (kw && !`${id} ${indexEntry.displayName ?? ''} ${indexEntry.description ?? ''} ${indexEntry.workflow?.family ?? ''}`.toLowerCase().includes(kw)) continue;

    const visibleInV1 = effectiveLive.has(id);
    const pluginBillingInferred = isOmittedFromV1ModelsByPluginBilling(pricingEntry)
      && ((pricingEntry.enable_groups ?? []).some(g => activeGroups.has(g)) || effectiveLive.size === 0);

    if (!visibleInV1 && !pluginBillingInferred) {
      const diag = diagnoseUnavailableModel(id, pricingEntry, effectiveLive, {
        keySource: opts.keySource,
        maskedKey: opts.maskedKey,
      });
      if (diag && (kw === id.toLowerCase() || unavailableDiagnostics.length < 20)) {
        unavailableDiagnostics.push({ model: id, media: entryMedia, ...diag });
      }
      continue;
    }

    if (!opts.includeNonEntry && !kw && indexEntry.workflow && indexEntry.workflow.role !== 'entry') {
      continue;
    }

    matchedIds.add(id);
    const { protocol } = resolveExecutionProtocol(undefined, indexEntry);
    const estimate = await estimateModelCost(indexEntry, { pricingTable, index, skipComparison: true });
    const enableGroups = pricingEntry.enable_groups ?? [];
    const nonDeprecatedGroups = enableGroups.filter(g => !DEPRECATED_GROUPS.has(g));
    const preferred = entryMedia === 'image'
      ? PREFERRED_MODELS.image.includes(id as typeof PREFERRED_MODELS.image[number])
      : entryMedia === 'video'
        ? PREFERRED_MODELS.video.includes(id as typeof PREFERRED_MODELS.video[number])
        : PREFERRED_MODELS.audio.includes(id as typeof PREFERRED_MODELS.audio[number]);

    rows.push({
      model: id,
      display_name: indexEntry.displayName ?? id,
      vendor: indexEntry.vendor,
      media: entryMedia,
      protocol,
      preferred,
      default: (entryMedia === 'image' && id === IMAGE_DEFAULT_MODELS.generation[0])
        || (entryMedia === 'video' && (id === 'seedance-2.5' || id === 'sync-3' || id === 'fabric-1.0'))
        || (entryMedia === 'audio' && ['eleven_v4/text-to-speech', 'eleven_v4/text-to-dialogue', 'paraformer-v2', SUNO_DEFAULT_MODEL].includes(id)),
      enable_groups: enableGroups,
      ...(id === 'fabric-1.0' && fabricResolutions.length ? { available_resolutions: fabricResolutions } : {}),
      ...(nonDeprecatedGroups.length === 0 && enableGroups.length > 0 ? { deprecated_groups_only: true } : {}),
      ...(indexEntry.workflow ? { workflow: indexEntry.workflow } : {}),
      pricing_summary: {
        mode: estimate.mode,
        estimated_cost_usd: estimate.estimated_cost_usd,
        ...(estimate.min_group_estimate ? { min_group: estimate.min_group_estimate } : {}),
        ...(estimate.standard_group_estimate ? { standard_group: estimate.standard_group_estimate } : {}),
        ...(estimate.billing_unit_summary ? { unit_summary: estimate.billing_unit_summary } : {}),
        is_estimate: true,
      },
    });
  }

  // Explicit retirement/hidden hint if caller searched directly for a legacy or hidden ID.
  const queryMigrationHint = keyword ? retiredOrHiddenModelHint(keyword.trim(), index) : undefined;

  return {
    status: 'ok',
    availability_known: true,
    catalog_source: catalogSource,
    catalog_version: index.version,
    models: rows.sort((a, b) => Number(b.preferred) - Number(a.preferred) || String(a.model).localeCompare(String(b.model))),
    ...(unavailableDiagnostics.length ? { unavailable_in_current_key: unavailableDiagnostics } : {}),
    ...(queryMigrationHint ? { migration_hint: queryMigrationHint } : {}),
    preferred_models: media ? PREFERRED_MODELS[media] : PREFERRED_MODELS,
    note: '已按三源交集过滤（/api/pricing 启用 ∧ 当前 Key /v1/models 可见 ∧ 非 hiddenModels）。默认仅展示入口创作模型；按关键词查询或显式指定模型可查看 setup/followup/utility 动作链模型。估价仅供参考，最终扣费以服务端账单为准，任务失败全额退还。',
  };
}

export function modelDetailUrl(model: string): string {
  return `${AIHUB_CATALOG_BASE_URL}/${model.split('/').map(encodeURIComponent).join('/')}`;
}

/** Lazy-load and describe a single model's live or cached V3/native contract. */
export async function describe(
  model: string,
  opts: IndexLoadOptions & { includeDoc?: boolean } = {},
) {
  const indexResult = await loadPricingIndex({ ...opts, online: opts.online ?? false });
  const { index, source: indexSource } = indexResult;
  const migration = retiredOrHiddenModelHint(model, index);
  if (migration) throw new Error(migration);

  const entry = findIndexModel(index, model);
  if (!entry || entry.category === 'chat') {
    throw new Error(`未在模型目录中找到受支持的多媒体模型 ${model}。请运行 models 查询当前可用 V3 模型。`);
  }
  const media = mediaForIndexEntry(entry);
  if (!media) {
    throw new Error(`模型 ${model} 不属于当前多媒体创作工作流。`);
  }
  const specResult = await loadModelApiSpec(entry, index.version, { ...opts, online: opts.online ?? false });
  const { protocol, upstream } = resolveExecutionProtocol(specResult.spec, entry);
  const docResult = opts.includeDoc ? await loadModelDetailDoc(entry, index.version, opts) : undefined;

  const parameters = (upstream?.parameters ?? []).map(p => ({
    ...p,
    ...(p.name === 'model' ? { default: model } : {}),
  }));
  const requiredParams = parameters.filter(p => p.required).map(p => p.name.replace(/^input\./, ''));

  return {
    status: 'ok',
    model,
    display_name: entry.displayName ?? model,
    media,
    protocol,
    endpoint: `${upstream?.method ?? 'POST'} ${upstream?.path ?? '/v3/task/submit'}`,
    ...(upstream?.pollPath ? { poll_endpoint: upstream.pollPath } : {}),
    catalog_source: specResult.source === 'live' ? 'live' : indexSource,
    catalog_version: index.version,
    description: entry.description ?? upstream?.summary ?? '',
    params: parameters,
    required_params: requiredParams,
    ...(upstream?.requestBody ? { request_example: upstream.requestBody } : {}),
    ...(entry.workflow ? { workflow: entry.workflow } : {}),
    ...(entry.pricingRules ? { pricing_rules: entry.pricingRules } : {}),
    ...(entry.referencePricing ? { reference_pricing: entry.referencePricing } : {}),
    ...(entry.pricingNote ? { pricing_note: entry.pricingNote } : {}),
    ...(entry.detailDoc ? { detail_doc_url: modelDetailUrl(model) } : {}),
    ...(docResult?.doc ? { detail_doc: docResult.doc } : {}),
    note: `参数规格按需从定价元数据加载，不代表当前 Key 已开通对应分组权限；正式提交前请结合 models 与 plan 校验可用性与费用估算。若提交时返回分组未配置或受限错误（如 404/403），请前往 ${AIHUB_KEYS_CONSOLE_URL} 或通过 aihub-setting 修改当前 API Key 分组（建议设为 auto 并恢复完整「全局 Auto」）。`,
  };
}

export interface ValidatedModelExecution {
  entry: IndexModelEntry;
  spec?: ModelApiSpec;
  protocol: ExecutionProtocol;
  endpointPath: string;
  media: Media;
}

function checkParamTypes(parameters: ApiParameterSpec[], params: Record<string, unknown>, model: string): void {
  const byName = new Map<string, ApiParameterSpec>();
  for (const field of parameters) {
    if (field.name === 'model') continue;
    const shortName = field.name.replace(/^input\./, '');
    // Skip nested dotted parameter docs (e.g. input.settings.resolution) at top-level check.
    if (shortName.includes('.')) continue;
    byName.set(shortName, field);
  }
  for (const [name, field] of byName.entries()) {
    const value = params[name];
    if (value === undefined) {
      if (field.required) throw new Error(`Missing required parameter for ${model}: ${name}`);
      continue;
    }
    if (field.required && (value === null || value === '' || (Array.isArray(value) && value.length === 0))) {
      throw new Error(`Required parameter is empty for ${model}: ${name}`);
    }
    if (value === null && !field.required) continue;
    if (field.enum && field.enum.length > 0 && !field.enum.includes(value) && !field.enum.includes(String(value))) {
      throw new Error(`Invalid enum value for ${name} on ${model}; allowed: ${field.enum.join(', ')}.`);
    }
    if (field.type === 'string' && typeof value !== 'string') throw new Error(`${name} must be a string.`);
    if ((field.type === 'array' || field.type === 'string[]') && !Array.isArray(value)) throw new Error(`${name} must be an array.`);
    if (field.type === 'boolean' && typeof value !== 'boolean') throw new Error(`${name} must be a boolean.`);
    if (field.type === 'integer' && !Number.isInteger(value)) throw new Error(`${name} must be an integer.`);
    if (field.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) throw new Error(`${name} must be a finite number.`);
    if (field.type === 'object' && (typeof value !== 'object' || Array.isArray(value))) throw new Error(`${name} must be an object.`);
  }
}

const GPT_IMAGE_26_ALLOWED = new Set([
  'model', 'prompt', 'n', 'size', 'quality', 'complexity', 'background', 'output_format',
  'output_compression', 'moderation', 'image_urls', 'mask_url', 'markup_url', 'svg',
  'frame_count', 'frame_duration_ms', 'response_format', 'image', 'mask',
]);
const GPT_IMAGE_25_ALLOWED = new Set([
  'model', 'prompt', 'n', 'size', 'quality', 'background', 'output_format',
  'output_compression', 'moderation', 'image_urls', 'mask_url', 'response_format', 'image', 'mask',
]);
const SEEDANCE_ALLOWED = new Set([
  'model', 'prompt', 'resolution', 'aspect_ratio', 'duration', 'image_url', 'end_image_url',
  'image_urls', 'video_urls', 'audio_urls', 'task_type', 'generate_audio', 'watermark',
  'output_format', 'return_last_frame', 'web_search', 'seed', 'camera_fixed',
]);

function validateGptImageV3(model: string, params: Record<string, unknown>): void {
  const allowed = model.startsWith('gpt-image-2.5') ? GPT_IMAGE_25_ALLOWED : GPT_IMAGE_26_ALLOWED;
  for (const key of Object.keys(params)) {
    if (!allowed.has(key)) throw new Error(`${model} does not support parameter ${key}.`);
  }
  if (typeof params.prompt !== 'string' || !params.prompt.trim()) {
    throw new Error(`${model} requires a nonempty prompt.`);
  }
  const n = params.n;
  if (n !== undefined && (!Number.isInteger(n) || Number(n) < 1 || Number(n) > 10)) {
    throw new Error('n must be an integer between 1 and 10.');
  }
  if (params.output_format === 'svg' && n !== undefined && Number(n) !== 1) {
    throw new Error('SVG output format requires n=1.');
  }
  if (params.background === 'transparent' && params.output_format === 'jpeg') {
    throw new Error('transparent background requires png or webp output_format.');
  }
  if (typeof params.mask_url === 'string' && params.mask_url.trim()) {
    if (!Array.isArray(params.image_urls) || !params.image_urls.length) {
      throw new Error('mask_url requires nonempty image_urls.');
    }
  }
  if (Array.isArray(params.image_urls) && params.image_urls.length > 16) {
    throw new Error('image_urls allows at most 16 reference images.');
  }
}

function validateSeedanceV3(model: string, params: Record<string, unknown>): void {
  for (const key of Object.keys(params)) {
    if (!SEEDANCE_ALLOWED.has(key)) throw new Error(`${model} does not support parameter ${key}.`);
  }
  if (params.image_url !== undefined && params.image_urls !== undefined) {
    throw new Error('image_url cannot be combined with image_urls.');
  }
  if (params.end_image_url !== undefined && !params.image_url) {
    throw new Error('end_image_url requires image_url.');
  }
  if (params.duration !== undefined && params.duration !== -1) {
    const maxSec = model.startsWith('seedance-2.0') ? 15 : 30;
    if (!Number.isInteger(params.duration) || Number(params.duration) < 4 || Number(params.duration) > maxSec) {
      throw new Error(`${model} duration must be an integer between 4 and ${maxSec} seconds (or -1 where supported).`);
    }
  }
  for (const [field, max] of [['image_urls', 30], ['video_urls', 10], ['audio_urls', 10]] as const) {
    const arr = params[field];
    if (Array.isArray(arr) && arr.length > max) throw new Error(`${field} must not exceed ${max} items.`);
  }
}

function validateSync3V3(params: Record<string, unknown>): void {
  const allowed = new Set(['video_url', 'audio_url', 'sync_mode']);
  for (const key of Object.keys(params)) {
    if (!allowed.has(key)) throw new Error(`sync-3 does not support parameter ${key}.`);
  }
  if (typeof params.video_url !== 'string' || !params.video_url.trim()) throw new Error('sync-3 requires video_url.');
  if (typeof params.audio_url !== 'string' || !params.audio_url.trim()) throw new Error('sync-3 requires audio_url.');
  if (params.sync_mode !== undefined && !['bounce', 'loop', 'cut_off', 'silence', 'remap'].includes(String(params.sync_mode))) {
    throw new Error('sync-3 sync_mode must be one of bounce, loop, cut_off, silence, remap.');
  }
}

function validateFabricV3(params: Record<string, unknown>): void {
  const allowed = new Set(['image_url', 'audio_url', 'resolution']);
  for (const key of Object.keys(params)) {
    if (!allowed.has(key)) throw new Error(`fabric-1.0 does not support parameter ${key}.`);
  }
  if (typeof params.image_url !== 'string' || !params.image_url.trim()) throw new Error('fabric-1.0 requires image_url.');
  if (typeof params.audio_url !== 'string' || !params.audio_url.trim()) throw new Error('fabric-1.0 requires audio_url.');
  if (params.resolution !== undefined && !['480p', '720p'].includes(String(params.resolution))) {
    throw new Error('fabric-1.0 resolution must be 480p or 720p.');
  }
}

/** Validate generation parameters dynamically against Route C index + apiSpec and resolve execution protocol. */
export function validateGenerationSync(
  media: Media,
  model: string,
  params: Record<string, unknown>,
  index: PricingIndex = loadBundledFallbackIndex(),
  spec?: ModelApiSpec,
): ValidatedModelExecution {
  const migration = retiredOrHiddenModelHint(model, index);
  if (migration) throw new Error(migration);
  const entry = findIndexModel(index, model);
  if (!entry || entry.category === 'chat') {
    throw new Error(`No supported V3/native schema for model ${model}. Run models and describe.`);
  }
  const entryMedia = mediaForIndexEntry(entry);
  if (!entryMedia) throw new Error(`Model ${model} is not a supported multimedia creation model.`);
  if (entryMedia !== media) throw new Error(`Model ${model} belongs to ${entryMedia}, not ${media}.`);
  if ('model' in params && params.model !== model) throw new Error('params.model conflicts with --model. Keep model only in --model.');

  const resolved = resolveExecutionProtocol(spec, entry);
  const protocol = resolved.protocol;
  const endpointPath = resolved.upstream?.path
    ?? (protocol === 'gemini-native' ? `/v1beta/models/${encodeURIComponent(model)}:generateContent`
      : protocol === 'openai-image' ? '/v1/images/generations'
      : '/v3/task/submit');

  if (isSunoModel(model)) {
    validateSunoV3(model, params);
  } else if (ELEVEN_ALL_V3_MODELS.has(model)) {
    validateElevenLabsV3(model, params);
  } else if (model.startsWith('gpt-image-2.6-') || model.startsWith('gpt-image-2.5-')) {
    validateGptImageV3(model, params);
  } else if (model.startsWith('seedance-')) {
    validateSeedanceV3(model, params);
  } else if (model === 'sync-3') {
    validateSync3V3(params);
  } else if (model === 'fabric-1.0') {
    validateFabricV3(params);
  }

  if (protocol === 'gemini-native') {
    if (!Array.isArray(params.contents) || !params.contents.length) {
      throw new Error(`Gemini native model ${model} requires nonempty contents array.`);
    }
  } else if (resolved.upstream?.parameters?.length) {
    // Only enforce parameter list checks for flat V3 input models where spec parameters are declared.
    if (!isSunoModel(model) && !ELEVEN_ALL_V3_MODELS.has(model)) {
      checkParamTypes(resolved.upstream.parameters, params, model);
    }
  }

  return { entry, spec, protocol, endpointPath, media: entryMedia };
}

export async function validateGeneration(
  media: Media,
  model: string,
  params: Record<string, unknown>,
  opts: IndexLoadOptions = {},
): Promise<ValidatedModelExecution> {
  const { index } = await loadPricingIndex({ ...opts, online: opts.online ?? false });
  const entry = findIndexModel(index, model);
  const spec = entry ? (await loadModelApiSpec(entry, index.version, { ...opts, online: opts.online ?? false })).spec : undefined;
  return validateGenerationSync(media, model, params, index, spec);
}
