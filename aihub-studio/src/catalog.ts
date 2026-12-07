/** Route C dynamic metadata loader: live index.json + lazy apiSpec/detailDoc + 15-min disk cache + bundled fallback. */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AihubmaxClient } from './apiClient.js';
import { AIHUB_CATALOG_BASE_URL, AIHUB_SERVICE_URL } from './config.js';
import { writePrivateRecord, type ExecutionProtocol } from './state.js';
import { elevenMigration } from './elevenlabs.js';
import { sunoMigration } from './suno.js';

export type CatalogSource = 'live' | 'fresh_cache' | 'stale_cache' | 'bundled_fallback';

export interface WorkflowSpec {
  family: string;
  role: 'entry' | 'setup' | 'followup' | 'utility';
  requiresEntity?: string;
  requiresEntityField?: string;
  requiresEntityOptional?: boolean;
  producesEntity?: string;
  producesEntityField?: string;
  optionalEntities?: string[];
}

export interface PricingModifier {
  param: string;
  when: boolean | string | number;
  effect: 'multiplier' | 'tier_override';
  multiplier?: number;
  tierSuffix?: string;
  note?: string;
}

export interface PricingSurcharge {
  param: string;
  unit: string;
  creditsPerUnit?: number;
  usdPerUnit?: number;
  note?: string;
}

export interface PricingRules {
  mode: 'per_second' | 'per_call' | 'per_credit' | 'per_token' | 'per_character' | 'per_page' | 'free';
  billedDurationSource?: 'output' | 'input' | 'output_plus_reference_video';
  includesReferenceVideoDuration?: boolean;
  tierDimension?: string;
  outputCountPerCall?: number;
  partialSuccessProrated?: boolean;
  creditUnitPriceUsd?: number;
  baseCreditsByTier?: Record<string, number>;
  perOutputImage?: boolean;
  modifiers?: PricingModifier[];
  surcharges?: PricingSurcharge[];
}

export interface ReferencePricingTier {
  name: string;
  quota_type?: string;
  unit_price?: number;
  time_unit?: string;
  model_price?: number;
  call_unit?: string;
  price?: number;
  input_token_price?: number;
  output_token_price?: number;
  cache_read_token_price?: number;
  image_token_price?: number;
  image_output_token_price?: number;
}

export interface ApiParameterSpec {
  name: string;
  type?: string;
  required?: boolean;
  default?: unknown;
  enum?: unknown[];
  range?: string;
  desc?: string;
}

export interface UpstreamSpec {
  id?: string;
  name?: string;
  badge?: string;
  protocol?: string;
  method?: string;
  path?: string;
  pollPath?: string;
  auth?: string;
  summary?: string;
  requestBody?: Record<string, unknown> | null;
  parameters?: ApiParameterSpec[];
  pollDataExample?: Record<string, unknown> | null;
  submitExample?: Record<string, unknown> | null;
  dataFields?: Array<{ name: string; type?: string; desc?: string }>;
}

export interface ModelApiSpec {
  id: string;
  upstreams: UpstreamSpec[];
  workflow?: WorkflowSpec;
  pricingRules?: PricingRules;
}

export interface IndexModelEntry {
  id: string;
  displayName?: string;
  vendor?: string;
  category: 'image' | 'video' | 'audio' | 'tool' | 'chat';
  description?: string;
  descriptionEn?: string;
  inputModalities?: string[];
  outputModalities?: string[];
  referencePricing?: ReferencePricingTier[];
  pricingNote?: string;
  pricingNoteEn?: string;
  featured?: boolean;
  multiUpstream?: boolean;
  detailDoc?: string;
  apiSpec?: string;
  officialDocsUrl?: string;
  protocol?: ExecutionProtocol;
  upstreams?: UpstreamSpec[];
  workflow?: WorkflowSpec;
  pricingRules?: PricingRules;
}

export interface PricingIndex {
  version: string;
  groupMeta: Record<string, { label?: string; labelEn?: string; note?: string; descEn?: string }>;
  hiddenModels: string[];
  models: IndexModelEntry[];
}

interface CachedEnvelope<T> {
  fetched_at: number;
  etag?: string;
  data: T;
}

export const METADATA_CACHE_TTL_MS = 15 * 60 * 1000;
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const FALLBACK_INDEX_CANDIDATES = [
  join(MODULE_DIR, '..', 'catalog', 'fallback-index.json'),
  join(MODULE_DIR, '..', '..', 'catalog', 'fallback-index.json'),
];
let bundledFallbackCache: PricingIndex | null = null;

/** Default OS-level user cache directory (outside Plugin installation, inheriting OS directory permissions). */
export function metadataCacheDir(env: NodeJS.ProcessEnv = process.env, homeDirectory?: string): string {
  const home = homeDirectory ?? homedir();
  if (process.platform === 'win32') {
    const base = env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local');
    return join(base, 'aihub-studio', 'cache', 'metadata');
  }
  const xdg = env.XDG_CACHE_HOME?.trim() || join(home, '.cache');
  return join(xdg, 'aihub-studio', 'metadata');
}

export function loadBundledFallbackIndex(): PricingIndex {
  if (!bundledFallbackCache) {
    const resolvedPath = FALLBACK_INDEX_CANDIDATES.find(p => existsSync(p)) ?? FALLBACK_INDEX_CANDIDATES[0]!;
    bundledFallbackCache = JSON.parse(readFileSync(resolvedPath, 'utf8')) as PricingIndex;
  }
  return bundledFallbackCache;
}

function safeSlug(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '--');
}

async function readCachedEnvelope<T>(path: string): Promise<CachedEnvelope<T> | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as CachedEnvelope<T>;
    if (parsed && typeof parsed.fetched_at === 'number' && parsed.data !== undefined) return parsed;
  } catch { /* Missing or corrupted cache falls through cleanly. */ }
  return undefined;
}

async function writeCachedEnvelope<T>(path: string, envelope: CachedEnvelope<T>): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writePrivateRecord(path, envelope);
  } catch { /* Cache write failures never break business execution. */ }
}

export interface IndexLoadOptions {
  online?: boolean;
  refresh?: boolean;
  cacheDir?: string;
  baseUrl?: string;
  catalogBaseUrl?: string;
  client?: AihubmaxClient;
  now?: number;
}

export function resolveCatalogBaseUrl(opts: IndexLoadOptions = {}): string {
  if (opts.catalogBaseUrl?.trim()) return opts.catalogBaseUrl.trim().replace(/\/+$/, '');
  const candidate = opts.baseUrl ?? opts.client?.baseUrl;
  if (candidate && candidate.replace(/\/+$/, '') !== AIHUB_SERVICE_URL) {
    const trimmed = candidate.replace(/\/+$/, '');
    return trimmed.endsWith('/models') ? trimmed : `${trimmed}/models`;
  }
  return AIHUB_CATALOG_BASE_URL;
}

export interface LoadedPricingIndex {
  index: PricingIndex;
  source: CatalogSource;
  fetched_at?: number;
}

function isValidPricingIndex(value: unknown): value is PricingIndex {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return typeof rec.version === 'string' && Array.isArray(rec.models);
}

/** Merge bundled fallback entries (such as lyria-3-pro-preview) if absent from remote index. */
function enrichWithBundledMetadata(index: PricingIndex): PricingIndex {
  const bundled = loadBundledFallbackIndex();
  const bundledById = new Map(bundled.models.map(m => [m.id, m]));
  const models = index.models.map(m => {
    const fallback = bundledById.get(m.id);
    if (!fallback) return m;
    return {
      ...m,
      protocol: m.protocol ?? fallback.protocol,
      upstreams: m.upstreams ?? fallback.upstreams,
      workflow: m.workflow ?? fallback.workflow,
      pricingRules: m.pricingRules ?? fallback.pricingRules,
    };
  });
  const seen = new Set(models.map(m => m.id));
  for (const extra of bundled.models) {
    if (extra.id === 'lyria-3-pro-preview' && !seen.has(extra.id)) {
      models.push(extra);
    }
  }
  return {
    version: index.version,
    groupMeta: { ...bundled.groupMeta, ...(index.groupMeta ?? {}) },
    hiddenModels: Array.isArray(index.hiddenModels) ? index.hiddenModels : bundled.hiddenModels,
    models,
  };
}

/**
 * Load pricing/model index along the Route C fallback chain:
 * live fetch (with ETag) -> fresh cache (<15m) -> stale cache -> bundled fallback-index.json.
 */
export async function loadPricingIndex(opts: IndexLoadOptions = {}): Promise<LoadedPricingIndex> {
  const now = opts.now ?? Date.now();
  const cacheDir = opts.cacheDir ?? metadataCacheDir();
  const cachePath = join(cacheDir, 'index.json');
  const cached = await readCachedEnvelope<PricingIndex>(cachePath);
  const isFresh = Boolean(cached && now - cached.fetched_at < METADATA_CACHE_TTL_MS && isValidPricingIndex(cached.data));

  if (!opts.refresh && isFresh && cached) {
    return { index: enrichWithBundledMetadata(cached.data), source: 'fresh_cache', fetched_at: cached.fetched_at };
  }

  if (opts.online !== false) {
    const catalogClient = new AihubmaxClient({ baseUrl: resolveCatalogBaseUrl(opts), apiKey: '' });
    try {
      const res = await catalogClient.fetchPublicAsset('/data/index.json', { etag: cached?.etag });
      if (res.status === 304 && cached && isValidPricingIndex(cached.data)) {
        const refreshed: CachedEnvelope<PricingIndex> = { fetched_at: now, etag: res.etag ?? cached.etag, data: cached.data };
        await writeCachedEnvelope(cachePath, refreshed);
        return { index: enrichWithBundledMetadata(cached.data), source: 'live', fetched_at: now };
      }
      if (res.status === 200) {
        const parsed = JSON.parse(res.text) as unknown;
        if (isValidPricingIndex(parsed)) {
          await writeCachedEnvelope(cachePath, { fetched_at: now, etag: res.etag, data: parsed });
          return { index: enrichWithBundledMetadata(parsed), source: 'live', fetched_at: now };
        }
      }
    } catch { /* Fall through to stale cache or bundled fallback. */ }
  }

  if (cached && isValidPricingIndex(cached.data)) {
    return { index: enrichWithBundledMetadata(cached.data), source: 'stale_cache', fetched_at: cached.fetched_at };
  }
  return { index: loadBundledFallbackIndex(), source: 'bundled_fallback' };
}

/** Lazy-load a single model's `data/models/<slug>.json` spec, keyed by index version. */
export async function loadModelApiSpec(
  entry: IndexModelEntry,
  indexVersion: string,
  opts: IndexLoadOptions = {},
): Promise<{ spec?: ModelApiSpec; source: CatalogSource }> {
  const now = opts.now ?? Date.now();
  const cacheDir = opts.cacheDir ?? metadataCacheDir();
  const specCachePath = join(cacheDir, 'specs', safeSlug(indexVersion), `${safeSlug(entry.id)}.json`);
  const cached = await readCachedEnvelope<ModelApiSpec>(specCachePath);
  const isFresh = Boolean(cached && now - cached.fetched_at < METADATA_CACHE_TTL_MS && Array.isArray(cached.data?.upstreams));

  if (!opts.refresh && isFresh && cached) {
    return { spec: cached.data, source: 'fresh_cache' };
  }

  if (opts.online !== false && entry.apiSpec) {
    const catalogClient = new AihubmaxClient({ baseUrl: resolveCatalogBaseUrl(opts), apiKey: '' });
    const rel = entry.apiSpec.replace(/^\/+/, '');
    try {
      const res = await catalogClient.fetchPublicAsset(`/${rel}`, { etag: cached?.etag });
      if (res.status === 304 && cached) {
        await writeCachedEnvelope(specCachePath, { fetched_at: now, etag: res.etag ?? cached.etag, data: cached.data });
        return { spec: cached.data, source: 'live' };
      }
      if (res.status === 200) {
        const parsed = JSON.parse(res.text) as ModelApiSpec;
        if (parsed && Array.isArray(parsed.upstreams)) {
          await writeCachedEnvelope(specCachePath, { fetched_at: now, etag: res.etag, data: parsed });
          return { spec: parsed, source: 'live' };
        }
      }
    } catch { /* Fall through to stale cache or bundled fallback. */ }
  }

  if (cached && Array.isArray(cached.data?.upstreams)) {
    return { spec: cached.data, source: 'stale_cache' };
  }

  if (entry.upstreams?.length) {
    return {
      spec: { id: entry.id, upstreams: entry.upstreams, workflow: entry.workflow, pricingRules: entry.pricingRules },
      source: 'bundled_fallback',
    };
  }
  const bundled = loadBundledFallbackIndex().models.find(m => m.id === entry.id);
  if (bundled?.upstreams?.length) {
    return {
      spec: { id: bundled.id, upstreams: bundled.upstreams, workflow: bundled.workflow, pricingRules: bundled.pricingRules },
      source: 'bundled_fallback',
    };
  }
  return { spec: undefined, source: 'bundled_fallback' };
}

/** Lazy-load a single model's `data/docs/<slug>.md` markdown documentation when requested. */
export async function loadModelDetailDoc(
  entry: IndexModelEntry,
  indexVersion: string,
  opts: IndexLoadOptions = {},
): Promise<{ doc?: string; source: CatalogSource }> {
  if (!entry.detailDoc) return { doc: undefined, source: 'bundled_fallback' };
  const now = opts.now ?? Date.now();
  const cacheDir = opts.cacheDir ?? metadataCacheDir();
  const docCachePath = join(cacheDir, 'docs', safeSlug(indexVersion), `${safeSlug(entry.id)}.json`);
  const cached = await readCachedEnvelope<string>(docCachePath);
  if (!opts.refresh && cached && now - cached.fetched_at < METADATA_CACHE_TTL_MS && typeof cached.data === 'string') {
    return { doc: cached.data, source: 'fresh_cache' };
  }
  if (opts.online !== false) {
    const catalogClient = new AihubmaxClient({ baseUrl: resolveCatalogBaseUrl(opts), apiKey: '' });
    const rel = entry.detailDoc.replace(/^\/+/, '');
    try {
      const res = await catalogClient.fetchPublicAsset(`/${rel}`, { etag: cached?.etag });
      if (res.status === 304 && cached) {
        await writeCachedEnvelope(docCachePath, { fetched_at: now, etag: res.etag ?? cached.etag, data: cached.data });
        return { doc: cached.data, source: 'live' };
      }
      if (res.status === 200 && res.text.trim()) {
        await writeCachedEnvelope(docCachePath, { fetched_at: now, etag: res.etag, data: res.text });
        return { doc: res.text, source: 'live' };
      }
    } catch { /* Fall through to stale cache. */ }
  }
  if (cached && typeof cached.data === 'string') return { doc: cached.data, source: 'stale_cache' };
  return { doc: undefined, source: 'bundled_fallback' };
}

/**
 * Resolve preferred execution protocol for a model.
 * Spec 2.2 rule: when a model declares both `v3-async-task` and `gemini-native`
 * (e.g. `gemini-nano-banana-2.1`), always prefer `v3-async-task`.
 */
export function resolveExecutionProtocol(
  spec?: ModelApiSpec,
  entry?: IndexModelEntry,
): { protocol: ExecutionProtocol; upstream?: UpstreamSpec } {
  const upstreams = spec?.upstreams ?? entry?.upstreams ?? [];
  const byProto = (target: ExecutionProtocol) => upstreams.find(u => u.protocol === target);
  const v3Async = byProto('v3-async-task') ?? upstreams.find(u => u.path === '/v3/task/submit' && u.protocol !== 'v3-sync-multipart');
  if (v3Async) return { protocol: 'v3-async-task', upstream: v3Async };
  const v3Multipart = byProto('v3-sync-multipart');
  if (v3Multipart) return { protocol: 'v3-sync-multipart', upstream: v3Multipart };
  const gemini = byProto('gemini-native') ?? upstreams.find(u => u.path?.includes(':generateContent'));
  if (gemini) return { protocol: 'gemini-native', upstream: gemini };
  const openai = byProto('openai-image') ?? upstreams.find(u => u.path?.startsWith('/v1/images/'));
  if (openai) return { protocol: 'openai-image', upstream: openai };
  if (entry?.protocol) return { protocol: entry.protocol, upstream: upstreams[0] };
  if (entry?.id === 'lyria-3-pro-preview' || (entry?.id ? /^gemini-.*-image-preview$/.test(entry.id) : false)) {
    return { protocol: 'gemini-native', upstream: upstreams[0] };
  }
  return { protocol: 'v3-async-task', upstream: upstreams[0] };
}

const LEGACY_SEEDANCE_MIGRATIONS: Record<string, string> = {
  'seedance-2.5-text-to-video': 'seedance-2.5',
  'seedance-2.5-image-to-video': 'seedance-2.5',
  'seedance-2.5-reference-to-video': 'seedance-2.5',
  'seedance-2.0-text-to-video': 'seedance-2.0',
  'seedance-2.0-image-to-video': 'seedance-2.0',
  'seedance-2.0-reference-to-video': 'seedance-2.0',
  'seedance-2.0-fast-text-to-video': 'seedance-2.0-fast',
  'seedance-2.0-fast-image-to-video': 'seedance-2.0-fast',
  'seedance-2.0-fast-reference-to-video': 'seedance-2.0-fast',
};

const RETIRED_OTHER_MODELS: Record<string, string> = {
  'voice-clone': 'AIhub Studio 不支持声音克隆能力（no cloning API is enabled），请改用 ElevenLabs 音色库或音色设计（eleven_ttv_v3/voice-design）。',
  'minimax-voice-clone': 'AIhub Studio 不支持声音克隆能力（no cloning API is enabled），请改用 ElevenLabs 音色库或音色设计（eleven_ttv_v3/voice-design）。',
  'doc2x-v3': 'AIhub 平台提供 doc2x-v3 模型（仅支持 PDF 解析与转 Markdown / LaTeX / DOCX，不支持 Word 作为输入，详见 https://aihubmax.com/models/doc2x-v3），但当前 aihub-studio 插件聚焦多媒体创作与账户设置、未内置文档转换 Skill；若需 Word 转 Markdown 请使用本地工具。',
};

/** Return an actionable migration/retirement message for retired or hidden models, never silently substituting. */
export function retiredOrHiddenModelHint(model: string, index?: PricingIndex): string | undefined {
  const normalizedBase = model.replace(/^minimax\//i, '').replace(/\[[^\]]+\]$/, '');
  if (normalizedBase === 'voice-clone' || normalizedBase === 'minimax-voice-clone') {
    return RETIRED_OTHER_MODELS['voice-clone'];
  }
  const sunoHint = sunoMigration(model);
  if (sunoHint) return sunoHint;
  const elevenHint = elevenMigration(model);
  if (elevenHint) return elevenHint;
  const seedanceTarget = LEGACY_SEEDANCE_MIGRATIONS[model];
  if (seedanceTarget) {
    return `旧版三分离模型 ${model} 已随 /e/v1 网关在 aihub-studio 8.0.0 退役，请改用扁平 V3 模型 ${seedanceTarget}（或按次变体 ${seedanceTarget}-c），不会自动替换或重发请求。`;
  }
  if (RETIRED_OTHER_MODELS[model]) return RETIRED_OTHER_MODELS[model];
  if (index?.hiddenModels?.includes(model)) {
    return `模型 ${model} 已在模型广场标记为隐藏旧型号（hiddenModels），请通过 models 查询当前推荐 V3 模型，不会静默替换。`;
  }
  return undefined;
}

export function findIndexModel(index: PricingIndex, modelId: string): IndexModelEntry | undefined {
  return index.models.find(m => m.id === modelId);
}
