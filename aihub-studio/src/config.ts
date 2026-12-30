import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { MINIMAX_DEFAULT_VOICE_KEY, ELEVEN_DEFAULT_VOICE_KEY, ELEVEN_FAVORITES_KEY, validVoiceId } from './speech.js';

export interface Config { baseUrl: string; apiKey: string }
export type FallbackPolicy = 'auto' | 'confirm' | 'off' | 'preflight_only';
export interface ModelSelectionConfig {
  models?: string[];
  policy: FallbackPolicy;
  maxAttempts?: number;
  sources: Record<string, string>;
}
export interface LoadedConfig extends Config {
  skill: string;
  sources: Record<'AIHUB_API_KEY', string>;
  modelSelection?: ModelSelectionConfig;
  speech?: { defaultVoiceId: string; source: string };
  elevenlabs?: { defaultVoiceId?: string; favoriteVoiceIds: string[]; sources: Record<string, string> };
  feedback?: { threshold: number; supportUrl?: string; sources: Record<string, string> };
}
export interface LoadedAccountConfig {
  skill: string;
  baseUrl: string;
  accessToken: string;
  feishuWebhookUrl?: string;
  sources: {
    AIHUB_ACCESS_TOKEN: string;
    AIHUB_FEISHU_WEBHOOK_URL?: string;
  };
  directories: ConfigDirectories;
  globalEnabled: boolean;
}

const BEHAVIOR_DEFAULTS: Record<string, string> = {
  AIHUB_ERROR_REPORT_THRESHOLD: '3',
};
const BEHAVIOR_KEYS = [...Object.keys(BEHAVIOR_DEFAULTS), 'AIHUB_SUPPORT_URL'];
const KEYS = ['AIHUB_API_KEY'] as const;
export const ACCOUNT_KEYS = ['AIHUB_ACCESS_TOKEN', 'AIHUB_FEISHU_WEBHOOK_URL'] as const;
export const BUNDLED_SKILLS = ['aihub-image', 'aihub-video', 'aihub-audio', 'aihub-music', 'aihub-setting'] as const;
export const MODEL_KEYS: Record<string, string> = Object.fromEntries(
  ['image', 'video', 'audio', 'music'].map(kind => [`aihub-${kind}`, `AIHUB_${kind.toUpperCase()}_MODELS`]),
);
const SELECTION_KEYS = ['AIHUB_MODEL_FALLBACK_POLICY', 'AIHUB_MODEL_MAX_ATTEMPTS'];
export const ELEVEN_PREFERENCE_KEYS = [ELEVEN_DEFAULT_VOICE_KEY, ELEVEN_FAVORITES_KEY];
export const DIRECTORY_KEYS = ['AIHUB_GLOBAL_CONFIG_DIR', 'AIHUB_PROJECT_CONFIG_DIR'] as const;
// Retired keys (AIHUB_UNDERSTANDING_MODELS, AIHUB_RESULT_CHECK_*, AIHUB_BASE_URL) are
// intentionally omitted from DECLARED_KEYS so parseEnv silently ignores them in legacy .env files.
const DECLARED_KEYS = new Set<string>([
  ...KEYS,
  ...ACCOUNT_KEYS,
  ...DIRECTORY_KEYS,
  ...Object.values(MODEL_KEYS),
  ...SELECTION_KEYS,
  ...BEHAVIOR_KEYS,
  MINIMAX_DEFAULT_VOICE_KEY,
  ...ELEVEN_PREFERENCE_KEYS,
]);
const DELETABLE_CREDENTIAL_KEYS = new Set<string>(['AIHUB_API_KEY', 'AIHUB_ACCESS_TOKEN', 'AIHUB_FEISHU_WEBHOOK_URL']);
// Stable Plugin manifest name; independent of the installation directory or host Agent.
export const PLUGIN_NAME = 'aihub-studio';
// Fixed service identity shared by all Skills; configuration cannot redirect it.
export const AIHUB_SERVICE_URL = 'https://api.aihubmax.com';
// Public model catalog base URL hosted on the primary site (zero 301 redirect).
export const AIHUB_CATALOG_BASE_URL = 'https://aihubmax.com/models';
export const CREDENTIAL_SETUP_HINT = 'Follow references/credential-setup.md: launch this Plugin\'s bundled configuration center and give the user its clickable link. Preserve caller, cwd, global option, save scope and business submission state; after saving, recheck with the original loader before resuming the authorized task. Local inspection never authorizes a business retry.';
export const ACCOUNT_SETUP_HINT = 'Launch the standalone account page (`scripts/ui.py start --page account --skill aihub-setting`) or inject AIHUB_ACCESS_TOKEN temporarily in process environment. Create a PAT in AIhub Console → 个人设置 → 访问令牌 with minimum required scopes: `profile:read` for balance checks, plus `api_key:read`, `api_key:write`, `api_key:reveal` for API key management. After saving, recheck via `config-check --skill aihub-setting`.';

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

/**
 * Mask an AIhub API Key matching the AIhub Console format (new-api token.go:70-78 + `sk-` prefix):
 * - body len <= 4: all `*`
 * - body len <= 8: `body[:2] + "****" + body[-2:]`
 * - body len > 8:  `body[:4] + "**********" + body[-4:]` (e.g. `sk-dhjE**********k8Dy`)
 * Non-`sk-` values fall back to `maskSecret()` to preserve PAT and generic secret masking.
 */
export function maskApiKey(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (!trimmed.startsWith('sk-')) return maskSecret(trimmed);
  const body = trimmed.slice(3);
  if (!body.length) return '****';
  if (body.length <= 4) return `sk-${'*'.repeat(body.length)}`;
  if (body.length <= 8) return `sk-${body.slice(0, 2)}****${body.slice(-2)}`;
  return `sk-${body.slice(0, 4)}**********${body.slice(-4)}`;
}

export function maskWebhookUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    const maskedPath = url.pathname.replace(/(\/hook\/)([^/]+)$/i, '$1****');
    url.pathname = maskedPath === url.pathname
      ? url.pathname.replace(/\/[^/]+$/, '/****')
      : maskedPath;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return maskSecret(trimmed);
  }
}

export function validateFeishuWebhookUrl(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return false;
    const host = url.hostname.toLowerCase();
    const allowedHost = host === 'open.feishu.cn' || host.endsWith('.feishu.cn')
      || host === 'open.larksuite.com' || host.endsWith('.larksuite.com')
      || host === 'open.larkoffice.com' || host.endsWith('.larkoffice.com');
    if (!allowedHost) return false;
    return /^\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{8,}$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function parseEnv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || !DECLARED_KEYS.has(match[1]!)) continue;
    let value = match[2]!;
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.slice(1, -1);
    values[match[1]!] = value;
  }
  return values;
}

export interface ConfigOptions {
  skill: string | null; useGlobalConfig?: boolean; cwd?: string;
  env?: NodeJS.ProcessEnv; homeDirectory?: string;
  deletion?: { path: string; fields: string[] };
  fileOverrides?: Record<string, string | null>;
}
export interface ConfigDirectories {
  global: string; project: string; default_global: string; default_project: string;
  custom_global: boolean;
  anchors: Record<string, string>;
  sources: Record<string, string>;
  values: Record<string, string>;
  layers: Array<{ path: string; revision?: string | null; error?: string; values: Record<string, string | undefined> }>;
}
export interface ConfigInspection {
  schema: 'secret-book.config-inspection/v1';
  status: 'ok' | 'configuration_required';
  consumer: { kind: 'plugin'; name: string }; skill: string | null; cwd: string;
  global_enabled: boolean;
  directories: ConfigDirectories;
  layers: Array<{ path: string; revision: string | null; error?: string }>;
  environment: Record<string, string | null>;
  fields: Record<string, { source: string; present: boolean; problem?: string; masked?: string }>;
  problems: Array<{ key?: string; source: string; reason: string }>;
  next_step?: string;
}
export class ConfigurationError extends Error {
  constructor(message: string, public inspection: ConfigInspection) { super(message); }
}

export function resolveConfiguration(options: ConfigOptions) {
  const { skill, useGlobalConfig = true, env = process.env } = options;
  const cwd = resolve(options.cwd ?? process.cwd());
  const homeDirectory = resolve(options.homeDirectory ?? homedir());
  if (skill !== null && !(BUNDLED_SKILLS as readonly string[]).includes(skill)) {
    throw new Error('A valid caller Skill from the bundled Skills or explicit null is required.');
  }
  const identity = (path: string) => {
    let target = resolve(path);
    try { target = realpathSync(target); } catch { /* Missing files still have a lexical identity. */ }
    return process.platform === 'win32' ? target.toLowerCase() : target;
  };
  const layers: Array<{ name: string; values: Record<string, string | undefined> }> = [{ name: 'environment', values: env }];
  const files: ConfigInspection['layers'] = [];
  const problems: ConfigInspection['problems'] = [];
  const cache = new Map<string, { path: string; revision: string | null; error?: string; values: Record<string, string> }>();
  const lookupOverride = (path: string, key: string): string | null | undefined => {
    if (!options.fileOverrides) return undefined;
    if (Object.hasOwn(options.fileOverrides, path)) return options.fileOverrides[path];
    for (const [overridePath, overrideValue] of Object.entries(options.fileOverrides)) {
      if (identity(overridePath) === key) return overrideValue;
    }
    return undefined;
  };
  const readConfig = (path: string) => {
    const key = identity(path);
    const cached = cache.get(key);
    if (cached) return { ...cached, path };
    let file: { path: string; revision: string | null; error?: string; values: Record<string, string> };
    try {
      const replacement = lookupOverride(path, key);
      if (replacement === null) { file = { path, revision: null, values: {} }; cache.set(key, file); return file; }
      const bytes = replacement === undefined ? readFileSync(path) : Buffer.from(replacement, 'utf8');
      file = { path, revision: createHash('sha256').update(bytes).digest('hex'), values: parseEnv(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      file = { path, revision: null, values: {}, ...(!missing ? { error: 'unreadable' } : {}) };
      if (!missing) problems.push({ source: path, reason: 'unreadable' });
    }
    cache.set(key, file);
    return file;
  };
  const defaultGlobal = join(homeDirectory, '.config', PLUGIN_NAME);
  const anchors = { AIHUB_GLOBAL_CONFIG_DIR: join(defaultGlobal, '.env'), AIHUB_PROJECT_CONFIG_DIR: join(cwd, `.env.local.${PLUGIN_NAME}`) };
  const directories: ConfigDirectories = { global: defaultGlobal, project: cwd, default_global: defaultGlobal, default_project: cwd,
    custom_global: false, anchors, sources: {}, values: {}, layers: [{ path: 'environment', values: {} }] };
  for (const key of DIRECTORY_KEYS) {
    if (key === 'AIHUB_GLOBAL_CONFIG_DIR' && !useGlobalConfig) continue;
    const envRaw = env[key]?.trim() ? env[key]! : '';
    const file = envRaw && options.fileOverrides === undefined
      ? { path: anchors[key], revision: null, values: {} as Record<string, string> }
      : readConfig(anchors[key]);
    const raw = envRaw || file.values[key] || '';
    directories.layers[0]!.values[key] = env[key];
    directories.layers.push({ ...file, values: { ...(file.values[key] !== undefined ? { [key]: file.values[key] } : {}) } });
    if (raw.trim()) {
      const source = envRaw ? 'environment' : anchors[key];
      directories.sources[key] = source;
      directories.values[key] = raw;
      if (!isAbsolute(raw.trim()) || (process.platform === 'win32' && parse(raw.trim()).root.length < 2) || /[\x00-\x1f\x7f\u0085\u2028\u2029]/.test(raw)) {
        problems.push({ key, source, reason: 'expected_absolute_config_directory' });
      } else {
        directories[key === 'AIHUB_GLOBAL_CONFIG_DIR' ? 'global' : 'project'] = resolve(raw.trim());
        if (key === 'AIHUB_GLOBAL_CONFIG_DIR') directories.custom_global = true;
      }
    }
  }
  const projectRoot = directories.project, globalRoot = directories.global;
  const paths = [join(projectRoot, `.env.local.${PLUGIN_NAME}`), join(projectRoot, `.env.${PLUGIN_NAME}`), join(projectRoot, '.env.local'), join(projectRoot, '.env')];
  if (useGlobalConfig) {
    if (skill) paths.push(join(globalRoot, skill, '.env.local'), join(globalRoot, skill, '.env'));
    paths.push(join(globalRoot, '.env.local'), join(globalRoot, '.env'));
    if (skill && !directories.custom_global) paths.push(join(homeDirectory, '.config', skill, '.env'));
  }
  const deletion = options.deletion;
  if (deletion && (!paths.some(path => identity(path) === identity(deletion.path)) || !deletion.fields.length ||
      deletion.fields.some(key => !DELETABLE_CREDENTIAL_KEYS.has(key)) || new Set(deletion.fields).size !== deletion.fields.length)) {
    throw new Error('Deletion preview requires a known configuration path and declared credential fields.');
  }
  for (const path of paths) {
    const file = readConfig(path), parsed = { ...file.values };
    for (const key of DIRECTORY_KEYS) delete parsed[key];
    if (deletion && identity(path) === identity(deletion.path)) for (const key of deletion.fields) delete parsed[key];
    layers.push({ name: path, values: parsed });
  }
  for (const { values: _values, ...file } of cache.values()) files.push(file);
  const values: Record<string, string> = {};
  const sources = {} as LoadedConfig['sources'];
  const accountSources: Record<string, string> = {};
  const selectionSources: Record<string, string> = {};
  const modelKey = skill ? MODEL_KEYS[skill] : undefined;
  const speechKeys = skill === 'aihub-audio' ? [MINIMAX_DEFAULT_VOICE_KEY, ...ELEVEN_PREFERENCE_KEYS] : [];
  for (const key of [...KEYS, ...ACCOUNT_KEYS, ...(modelKey ? [modelKey] : []), ...SELECTION_KEYS, ...BEHAVIOR_KEYS, ...speechKeys]) {
    for (const layer of layers) {
      if (layer.values[key]?.trim()) {
        values[key] = layer.values[key]!;
        if (key === 'AIHUB_API_KEY') sources[key] = layer.name;
        else if ((ACCOUNT_KEYS as readonly string[]).includes(key)) accountSources[key] = layer.name;
        else selectionSources[key] = layer.name;
        break;
      }
    }
  }
  const fields: ConfigInspection['fields'] = Object.fromEntries(KEYS.map(key => [key, {
    source: sources[key] ?? 'missing',
    present: Boolean(values[key]),
    ...(values[key] ? { masked: maskApiKey(values[key]!) } : {}),
  }]));
  for (const key of ACCOUNT_KEYS) {
    const val = values[key];
    fields[key] = {
      source: accountSources[key] ?? 'missing',
      present: Boolean(val),
      ...(val ? { masked: key === 'AIHUB_FEISHU_WEBHOOK_URL' ? maskWebhookUrl(val) : maskSecret(val) } : {}),
    };
  }
  for (const key of [...BEHAVIOR_KEYS, ...speechKeys]) {
    if (!values[key] && BEHAVIOR_DEFAULTS[key]) { values[key] = BEHAVIOR_DEFAULTS[key]!; selectionSources[key] = 'built-in default'; }
    fields[key] = { source: selectionSources[key] ?? 'missing', present: Boolean(values[key]) };
  }
  const invalid = (key: string, reason: string) => {
    fields[key]!.problem = reason;
    problems.push({ key, source: fields[key]!.source, reason });
  };
  if (speechKeys.length && values[MINIMAX_DEFAULT_VOICE_KEY] && !validVoiceId(values[MINIMAX_DEFAULT_VOICE_KEY])) {
    invalid(MINIMAX_DEFAULT_VOICE_KEY, 'expected_voice_id_without_outer_whitespace_or_control_characters_max_512');
  }
  if (values[ELEVEN_DEFAULT_VOICE_KEY] && !validVoiceId(values[ELEVEN_DEFAULT_VOICE_KEY])) invalid(ELEVEN_DEFAULT_VOICE_KEY, 'expected_voice_id');
  if (values[ELEVEN_FAVORITES_KEY]) {
    try {
      const ids: unknown = JSON.parse(values[ELEVEN_FAVORITES_KEY]);
      if (!Array.isArray(ids) || ids.length > 2000 || !ids.every(validVoiceId) || new Set(ids).size !== ids.length) throw new Error();
    } catch { invalid(ELEVEN_FAVORITES_KEY, 'expected_json_array_of_at_most_2000_distinct_voice_ids'); }
  }
  const threshold = values.AIHUB_ERROR_REPORT_THRESHOLD!.trim();
  if (!/^\d+$/.test(threshold) || !Number.isSafeInteger(Number(threshold)) || Number(threshold) < 1) invalid('AIHUB_ERROR_REPORT_THRESHOLD', 'expected_positive_integer');
  if (values.AIHUB_SUPPORT_URL) {
    try {
      const support = new URL(values.AIHUB_SUPPORT_URL);
      if (!['http:', 'https:'].includes(support.protocol) || support.username || support.password || support.search || support.hash) throw new Error();
    } catch { invalid('AIHUB_SUPPORT_URL', 'expected_http_url_without_credentials_query_or_fragment'); }
  }
  if (values.AIHUB_FEISHU_WEBHOOK_URL && !validateFeishuWebhookUrl(values.AIHUB_FEISHU_WEBHOOK_URL)) {
    invalid('AIHUB_FEISHU_WEBHOOK_URL', 'expected_feishu_webhook_https_url');
  }
  if (values.AIHUB_MODEL_FALLBACK_POLICY) {
    const policyVal = values.AIHUB_MODEL_FALLBACK_POLICY.trim();
    if (!['auto', 'confirm', 'off', 'preflight_only'].includes(policyVal)) {
      problems.push({ key: 'AIHUB_MODEL_FALLBACK_POLICY', source: selectionSources.AIHUB_MODEL_FALLBACK_POLICY ?? 'missing', reason: 'expected_fallback_policy' });
    }
  }
  if (modelKey && values[modelKey]) {
    const parsedModels = values[modelKey]!.split(',').map(model => model.trim());
    if (parsedModels.some(model => !model || /\s/.test(model)) || new Set(parsedModels).size !== parsedModels.length) {
      problems.push({ key: modelKey, source: selectionSources[modelKey] ?? 'missing', reason: 'expected_distinct_nonempty_model_ids' });
    }
  }
  if (values.AIHUB_MODEL_MAX_ATTEMPTS) {
    const rawAttempts = values.AIHUB_MODEL_MAX_ATTEMPTS.trim();
    if (!/^\d+$/.test(rawAttempts) || !Number.isSafeInteger(Number(rawAttempts)) || Number(rawAttempts) < 1) {
      problems.push({ key: 'AIHUB_MODEL_MAX_ATTEMPTS', source: selectionSources.AIHUB_MODEL_MAX_ATTEMPTS ?? 'missing', reason: 'expected_positive_integer' });
    }
  }
  const isAccountSkill = skill === 'aihub-setting';
  if (isAccountSkill) {
    if (!values.AIHUB_ACCESS_TOKEN) {
      fields.AIHUB_ACCESS_TOKEN!.problem = 'missing';
      problems.push({ key: 'AIHUB_ACCESS_TOKEN', source: 'missing', reason: 'missing' });
    }
  } else {
    if (!values.AIHUB_API_KEY) {
      fields.AIHUB_API_KEY!.problem = 'missing';
      problems.push({ key: 'AIHUB_API_KEY', source: 'missing', reason: 'missing' });
    }
  }
  const nextStep = isAccountSkill
    ? (!values.AIHUB_ACCESS_TOKEN ? ACCOUNT_SETUP_HINT : undefined)
    : (!values.AIHUB_API_KEY ? CREDENTIAL_SETUP_HINT : undefined);
  const inspection: ConfigInspection = {
    schema: 'secret-book.config-inspection/v1', status: problems.length ? 'configuration_required' : 'ok',
    consumer: { kind: 'plugin', name: PLUGIN_NAME }, skill, cwd, global_enabled: useGlobalConfig, directories,
    layers: files, fields, problems,
    ...(nextStep ? { next_step: nextStep } : {}),
    environment: Object.fromEntries([...KEYS, ...ACCOUNT_KEYS, ...BEHAVIOR_KEYS, ...speechKeys].map(key => [key, env[key]?.trim() ? credentialId(env[key]!) : null])),
  };
  // Private UI consumers need each file's explicit values as well as the winner.
  // Keep inspectConfig's public, value-free contract unchanged; never expose the
  // complete process environment through this local pipe.
  const layerValues = [
    { path: 'environment', values: Object.fromEntries([...DECLARED_KEYS].filter(key => env[key] !== undefined).map(key => [key, env[key]])) },
    ...paths.map(path => {
      const file = readConfig(path);
      return {
        path,
        revision: file.revision,
        ...(file.error ? { error: file.error } : {}),
        values: layers.find(layer => layer.name === path)?.values ?? {},
      };
    }),
  ];
  return { values, sources, accountSources, selectionSources, modelKey, inspection, layerValues, directories };
}

/** Read the same layers as loadConfig, including failures. Never returns credential values. */
export function inspectConfig(options: ConfigOptions, credentialsOnly = false): ConfigInspection {
  const inspection = resolveConfiguration(options).inspection;
  if (!credentialsOnly) return inspection;
  // The shared inspection contract requires the declared keys to match the report.
  // Preserve every layer revision so confirmation still detects concurrent edits.
  const primaryKey = options.skill === 'aihub-setting' ? 'AIHUB_ACCESS_TOKEN' : 'AIHUB_API_KEY';
  const problems = inspection.problems.filter(problem => !problem.key || problem.key === primaryKey || problem.reason === 'expected_absolute_config_directory');
  return { ...inspection, status: problems.length ? 'configuration_required' : 'ok', problems,
    fields: { [primaryKey]: inspection.fields[primaryKey]! },
    environment: { [primaryKey]: inspection.environment[primaryKey] ?? null } };
}

export function loadConfig(options: ConfigOptions): LoadedConfig {
  if (!options.skill || options.deletion) throw new Error('Business calls require a real Skill and cannot use deletion projections.');
  const { values, sources, selectionSources, modelKey, inspection } = resolveConfiguration(options);
  const unreadable = inspection.problems.find(problem => problem.reason === 'unreadable');
  if (unreadable) throw new ConfigurationError(`Cannot read configuration file: ${unreadable.source}`, inspection);
  if (!values.AIHUB_API_KEY) throw new ConfigurationError(`Missing AIHUB_API_KEY. ${CREDENTIAL_SETUP_HINT} Global configuration is ${inspection.global_enabled ? 'enabled automatically' : 'disabled by --no-global-config'}. Run config-check to inspect the calling project's files and ~/.config/${PLUGIN_NAME}/.`, inspection);
  // Media creation commands ignore account-only webhook validation problems so business workflows stay decoupled.
  const policy = (values.AIHUB_MODEL_FALLBACK_POLICY?.trim() || 'auto') as FallbackPolicy;
  if (!['auto', 'confirm', 'off', 'preflight_only'].includes(policy)) {
    throw new ConfigurationError('AIHUB_MODEL_FALLBACK_POLICY must be auto, confirm, off or preflight_only.', inspection);
  }
  let models: string[] | undefined;
  if (modelKey && values[modelKey]) {
    models = values[modelKey]!.split(',').map(model => model.trim());
    if (models.some(model => !model || /\s/.test(model)) || new Set(models).size !== models.length) {
      throw new ConfigurationError(`${modelKey} must be a comma-separated list of distinct, nonempty exact model IDs.`, inspection);
    }
  }
  let maxAttempts: number | undefined;
  if (values.AIHUB_MODEL_MAX_ATTEMPTS) {
    const raw = values.AIHUB_MODEL_MAX_ATTEMPTS.trim();
    maxAttempts = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
      throw new ConfigurationError('AIHUB_MODEL_MAX_ATTEMPTS must be a positive integer, including the first model.', inspection);
    }
  }
  const creationProblems = inspection.problems.filter(p => p.key !== 'AIHUB_ACCESS_TOKEN' && p.key !== 'AIHUB_FEISHU_WEBHOOK_URL');
  if (creationProblems.length) throw new ConfigurationError(creationProblems.map(p => `${p.key}: ${p.reason}`).join('; '), inspection);
  selectionSources.AIHUB_MODEL_FALLBACK_POLICY ??= 'built-in default';
  selectionSources.AIHUB_MODEL_MAX_ATTEMPTS ??= 'number of applicable candidates';
  if (modelKey) selectionSources[modelKey] ??= 'built-in task selection';
  const behaviorSources = Object.fromEntries(BEHAVIOR_KEYS.map(key => [key, selectionSources[key] ?? 'not configured']));
  for (const key of BEHAVIOR_KEYS) delete selectionSources[key];
  const defaultVoiceId = values[MINIMAX_DEFAULT_VOICE_KEY];
  const voiceSource = selectionSources[MINIMAX_DEFAULT_VOICE_KEY];
  delete selectionSources[MINIMAX_DEFAULT_VOICE_KEY];
  const elevenSources = Object.fromEntries(ELEVEN_PREFERENCE_KEYS.map(key => [key, selectionSources[key] ?? 'not configured']));
  for (const key of ELEVEN_PREFERENCE_KEYS) delete selectionSources[key];
  return { skill: options.skill, baseUrl: AIHUB_SERVICE_URL, apiKey: values.AIHUB_API_KEY, sources,
    ...(defaultVoiceId ? {speech: {defaultVoiceId, source: voiceSource!}} : {}),
    ...(options.skill === 'aihub-audio' ? {elevenlabs: {
      ...(values[ELEVEN_DEFAULT_VOICE_KEY] ? {defaultVoiceId: values[ELEVEN_DEFAULT_VOICE_KEY]} : {}),
      favoriteVoiceIds: values[ELEVEN_FAVORITES_KEY] ? JSON.parse(values[ELEVEN_FAVORITES_KEY]) as string[] : [],
      sources: elevenSources }} : {}),
    feedback: { threshold: Number(values.AIHUB_ERROR_REPORT_THRESHOLD), ...(values.AIHUB_SUPPORT_URL ? { supportUrl: values.AIHUB_SUPPORT_URL.trim() } : {}),
      sources: behaviorSources },
    modelSelection: { ...(models ? { models } : {}), policy, ...(maxAttempts ? { maxAttempts } : {}), sources: selectionSources } };
}

/** Load PAT and optional Feishu webhook for account management commands without touching AIHUB_API_KEY. */
export function loadAccountConfig(options: ConfigOptions & { requireToken?: boolean }): LoadedAccountConfig {
  const requireToken = options.requireToken ?? true;
  const skill = options.skill ?? 'aihub-setting';
  const resolved = resolveConfiguration({ ...options, skill });
  const { values, accountSources, inspection, directories } = resolved;
  const unreadable = inspection.problems.find(problem => problem.reason === 'unreadable');
  if (unreadable) throw new ConfigurationError(`Cannot read configuration file: ${unreadable.source}`, inspection);
  if (requireToken && !values.AIHUB_ACCESS_TOKEN) {
    throw new ConfigurationError(
      `Missing AIHUB_ACCESS_TOKEN. ${ACCOUNT_SETUP_HINT} Global configuration is ${inspection.global_enabled ? 'enabled automatically' : 'disabled by --no-global-config'}.`,
      inspection,
    );
  }
  const accountProblems = inspection.problems.filter(p =>
    p.key === 'AIHUB_ACCESS_TOKEN' || p.key === 'AIHUB_FEISHU_WEBHOOK_URL' || p.reason === 'expected_absolute_config_directory');
  if (requireToken && accountProblems.length) {
    throw new ConfigurationError(accountProblems.map(p => `${p.key}: ${p.reason}`).join('; '), inspection);
  }
  return {
    skill,
    baseUrl: AIHUB_SERVICE_URL,
    accessToken: values.AIHUB_ACCESS_TOKEN ?? '',
    ...(values.AIHUB_FEISHU_WEBHOOK_URL ? { feishuWebhookUrl: values.AIHUB_FEISHU_WEBHOOK_URL.trim() } : {}),
    sources: {
      AIHUB_ACCESS_TOKEN: accountSources.AIHUB_ACCESS_TOKEN ?? 'missing',
      ...(accountSources.AIHUB_FEISHU_WEBHOOK_URL ? { AIHUB_FEISHU_WEBHOOK_URL: accountSources.AIHUB_FEISHU_WEBHOOK_URL } : {}),
    },
    directories,
    globalEnabled: inspection.global_enabled,
  };
}

export function credentialId(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** Use before logging or persisting remote data. Never put API keys or PATs in argv. */
export function redact(text: string, secrets: string[] = []): string {
  let clean = text;
  const ordered = [...new Set(secrets.filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const secret of ordered) clean = clean.split(secret).join('[redacted]');
  return clean
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^@\s]+@/gi, '$1***@')
    .replace(/(https:\/\/[^\s/]+\/open-apis\/bot\/v2\/hook\/)[A-Za-z0-9_-]+/gi, '$1****')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]');
}

export function sanitized<T>(value: T, secrets: string[]): T {
  const visit = (item: unknown): unknown => {
    if (typeof item === 'string') return redact(item, secrets);
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, entry]) =>
      [key, /^(api[_-]?key|authorization|password|secret|access[_-]?token|full[_-]?key|feishu[_-]?webhook[_-]?url|webhook[_-]?url)$/i.test(key) ? '[redacted]' : visit(entry)],
    ));
    return item;
  };
  return visit(value) as T;
}
