import { readFile } from 'node:fs/promises';
import { loadConfig, inspectConfig, ConfigurationError, CREDENTIAL_SETUP_HINT, redact, sanitized, RESULT_CHECK_DEFAULTS } from './config.js';
import { checkMediaTools } from './download.js';
import { models, describe } from './models.js';
import { AihubmaxClient, ApiError } from './apiClient.js';
import { downloadElevenlabsCatalogue } from './voiceLibrary.js';
import { generate, createVoice, resume, adoptTask, upload, understand, nativeMusic, TaskPersistenceError, failureInfo } from './workflow.js';
import { selectionPlan } from './selection.js';
import { startRun, continueRun, recoverRunUpload } from './runs.js';
import { collectRequestErrors, configureDiagnostics, existingFeedback, feedback } from './diagnostics.js';
import { reviewTask, recoverReviewCredential, DISABLE_CHECK_HINT } from './review.js';
import { agentDefaults } from './agentDefaults.js';
import { artifactWarnings, registerOutputs, touchTask, withArtifactContext } from './taskInfo.js';
const SKILLS = ['aihub-image', 'aihub-video', 'aihub-audio', 'aihub-music', 'aihub-understanding'];
const FLAGS = {
    doctor: [], 'config-check': ['credentials-only', 'plugin-only', 'delete-from', 'delete-fields'], models: ['media', 'keyword'], describe: ['model'],
    'default-skills': ['agent', 'action', 'config-dir'],
    voices: [],
    'voice-create': ['record', 'selection-file', 'wait-seconds'],
    'artifact-register': ['record', 'files-file', 'delivery', 'reason'],
    generate: ['media', 'model', 'params-file', 'output-dir', 'wait-seconds'],
    understand: ['model', 'params-file', 'output-dir', 'wait-seconds'],
    'native-music': ['model', 'params-file', 'output-dir'],
    music: ['model', 'params-file', 'output-dir'],
    resume: ['record', 'wait-seconds'], task: ['task-id', 'media', 'output-dir', 'wait-seconds'],
    upload: ['input-file'],
    'upload-recover': ['record', 'receipt-file', 'retry-fragment'],
    plan: ['request-file'],
    run: ['request-file', 'output-dir', 'wait-seconds'],
    continue: ['record', 'confirm', 'wait-seconds'],
    review: ['record', 'provider', 'wait-seconds', 'recheck'],
    'review-recover': ['record', 'reason'],
    'review-submit': ['record', 'review-file', 'review-token'],
};
const HELP = `AIhub media Plugin CLI
Usage: node <plugin>/scripts/aihub.mjs COMMAND --skill NAME [options]
Skills: ${SKILLS.join(', ')}
Commands:
  default-skills --agent codex|claude-code|workbuddy|hermes [--action check|dismiss|enable] [--config-dir DIR]
  config-check (--skill NAME | --plugin-only) [--credentials-only] [--delete-from FILE --delete-fields AIHUB_API_KEY]
    Local inspection or read-only deletion projection; no network or media tools.
  doctor
  plan --request-file JSON
  run --request-file JSON [--output-dir DIR] [--wait-seconds 0..600]
  continue --record run.json [--confirm TOKEN] [--wait-seconds 0..600]
  review --record run.json [--provider host|aihub] [--wait-seconds 0..600] [--recheck]
  review-submit --record run.json --review-file JSON --review-token TOKEN
  review-recover --record run.json --reason TEXT
    Explicitly authorize the current credential for delivered local ASR review; offline, audited, no ASR rebinding.
  models [--media image|video|audio|understanding] [--keyword TEXT]
  describe --model ID
  voices --skill aihub-audio (ElevenLabs catalog, authenticated read; no generation)
  voice-create --skill aihub-audio --record DESIGN_TASK_JSON [--selection-file JSON] [--wait-seconds 0..600]
    First call requires every auditioned candidate ID and explicit user choice. Repeats recover the same Create.
  generate --media TYPE --model ID --params-file JSON --output-dir DIR [--wait-seconds 0..600]
  understand --model ID --params-file JSON --output-dir DIR [--wait-seconds 0..600]
  native-music --model lyria-3-pro-preview --params-file JSON --output-dir DIR
  resume --record task.json [--wait-seconds 0..600]
  task --task-id ID --media TYPE --output-dir DIR [--wait-seconds 0..600]
  upload --input-file JSON
  upload-recover --skill aihub-audio --record run.json (--receipt-file JSON | --retry-fragment INDEX)
    Attach a verified receipt or select the current definitively rejected fragment (zero-based).
    Continue separately to perform the selected retry or submit transcription.
Global configuration defaults to ~/.config/aihub-studio/, then ~/.config/<skill-name>/.env.
AIHUB_GLOBAL_CONFIG_DIR in the default global .env and AIHUB_PROJECT_CONFIG_DIR in the original cwd's
.env.local.aihub-studio select complete roots (including settings.json); environment selectors take priority.
A custom global root replaces old global business sources and the ordinary Skill fallback. cwd/output stay unchanged.
Configuration: process environment > project .env.local.aihub-studio > .env.aihub-studio > .env.local > .env
  > Plugin <skill-name>/.env.local > <skill-name>/.env > .env.local > .env
  > standalone ~/.config/<skill-name>/.env (only fills missing or empty fields).
Use --no-global-config to skip both global directories; --use-global-config remains a compatible no-op.
Do not combine --no-global-config with --use-global-config. Only the current Skill's standalone .env is read.
JSON output; exit 0 = success or known running task, 1 = definite failure, 2 = needs recovery,
3 = config-check found missing, invalid or unreadable configuration.
generate defaults to no waiting; resume/task default to 30 seconds. Resume never creates a task.
run defaults to data/aihub-studio/ and no waiting. continue resumes the saved plan and may submit
the next compatible model under its saved fallback policy. --confirm is only for a user's
explicit approval of the pending model and parameters. plan performs no network requests.
Optional model configuration: AIHUB_<IMAGE|VIDEO|AUDIO|MUSIC|UNDERSTANDING>_MODELS
(ordered comma-separated exact IDs), AIHUB_MODEL_FALLBACK_POLICY=auto|confirm|off|preflight_only,
AIHUB_MODEL_MAX_ATTEMPTS (positive integer, includes first model). Only AIHUB_API_KEY is required.
Result checks: AIHUB_RESULT_CHECK_ENABLED=1|0 (default 1), AIHUB_RESULT_CHECK_PROVIDER=auto|host|aihub
(default auto: the Skill uses actual host media tools first), AIHUB_RESULT_CHECK_MODELS
(ordered IDs; default gemini-4-hydrogen; preflight selection only, one external review submission).
Feedback: AIHUB_ERROR_REPORT_THRESHOLD (positive integer, default 3), AIHUB_SUPPORT_URL (optional).
Review failures never regenerate media. Completed checks include a reminder that users can
disable checks through conversation. No Issue or administrator message is sent automatically.
`;
function parse(argv) {
    const command = argv[0];
    if (!(command in FLAGS))
        throw new Error('Unknown command. Use --help.');
    const flags = {};
    for (let i = 1; i < argv.length; i++) {
        const token = argv[i];
        if (!token.startsWith('--'))
            throw new Error('Expected a named option. Use --help.');
        const key = token.slice(2);
        if (![...FLAGS[command], 'skill', 'use-global-config', 'no-global-config', 'task-name', 'context-file'].includes(key) || key in flags)
            throw new Error(`Unknown or duplicate option: --${key}`);
        if (key === 'use-global-config' || key === 'no-global-config' || key === 'recheck' || key === 'credentials-only' || key === 'plugin-only')
            flags[key] = true;
        else {
            const value = argv[++i];
            if (!value || value.startsWith('--'))
                throw new Error(`Missing value for --${key}`);
            flags[key] = value;
        }
    }
    if (flags['use-global-config'] && flags['no-global-config'])
        throw new Error('Do not combine --use-global-config with --no-global-config.');
    return { command, flags };
}
function required(flags, key) {
    if (typeof flags[key] !== 'string' || !flags[key])
        throw new Error(`Missing --${key}`);
    return flags[key];
}
function media(flags) {
    const value = required(flags, 'media');
    if (!['image', 'video', 'audio', 'understanding'].includes(value))
        throw new Error('--media must be image, video, audio or understanding.');
    return value;
}
function wait(flags, fallback) {
    const value = flags['wait-seconds'] === undefined ? fallback : Number(flags['wait-seconds']);
    if (!Number.isInteger(value) || value < 0 || value > 600)
        throw new Error('--wait-seconds must be an integer from 0 to 600.');
    return value;
}
async function jsonFile(path) {
    const data = JSON.parse(await readFile(path, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data))
        throw new Error('The input JSON file must contain an object.');
    return data;
}
export async function main(argv) {
    let flags = {};
    try {
        if (argv.length && argv[0] !== '--help' && argv[0] !== 'help')
            flags = parse(argv).flags;
    }
    catch { /* Original dispatcher returns the error. */ }
    try {
        return await withArtifactContext(flags['context-file'], flags['task-name'], () => collectRequestErrors(events => mainWithDiagnostics(argv, events)));
    }
    catch (error) {
        process.stdout.write(JSON.stringify({ status: 'not_submitted', error: error instanceof Error ? error.message : 'Invalid execution context.' }) + '\n');
        return 1;
    }
}
async function mainWithDiagnostics(argv, events) {
    if (!argv.length || argv[0] === '--help' || argv[0] === 'help') {
        process.stdout.write(HELP);
        return 0;
    }
    let cfg;
    let output;
    let parsed;
    try {
        parsed = parse(argv);
        const { command, flags } = parsed;
        if (flags['plugin-only'] && flags.skill)
            throw new Error('--plugin-only and --skill are mutually exclusive.');
        const skill = flags['plugin-only'] ? null : required(flags, 'skill');
        if (skill !== null && !SKILLS.includes(skill))
            throw new Error(`--skill must be one of ${SKILLS.join(', ')}.`);
        // describe reads only bundled data; it can run before credentials are configured.
        if (command === 'artifact-register') {
            const files = flags['files-file'] ? JSON.parse(await readFile(required(flags, 'files-file'), 'utf8')) : [];
            if (!Array.isArray(files) || files.some(f => typeof f !== 'string'))
                throw new Error('files-file must contain an array of saved output paths.');
            output = await registerOutputs(required(flags, 'record'), files, flags.delivery, flags.reason);
        }
        else if (command === 'default-skills')
            output = agentDefaults({ agent: required(flags, 'agent'),
                action: flags.action, configDir: flags['config-dir'],
                globalEnabled: flags['no-global-config'] !== true });
        else if (command === 'config-check') {
            const options = { skill, useGlobalConfig: flags['no-global-config'] !== true };
            const credentialsOnly = flags['credentials-only'] === true;
            if (flags['delete-from'] || flags['delete-fields']) {
                const deletion = { path: required(flags, 'delete-from'), fields: required(flags, 'delete-fields').split(',') };
                output = { schema: 'config-deletion-preview/v1', operation: 'delete', target: deletion.path, fields: deletion.fields,
                    before: inspectConfig(options, credentialsOnly), after: inspectConfig({ ...options, deletion }, credentialsOnly) };
            }
            else
                output = { ...inspectConfig(options, credentialsOnly) };
        }
        else if (command === 'describe')
            output = { schema_version: 1, ...describe(required(flags, 'model')) };
        else {
            cfg = loadConfig({ skill, useGlobalConfig: flags['no-global-config'] !== true });
            configureDiagnostics(cfg);
            if (command === 'doctor') {
                await checkMediaTools();
                output = { schema_version: 1, status: 'ok', skill, node: process.version, media_tools: 'available', service_url: cfg.baseUrl, config_sources: cfg.sources, model_selection: cfg.modelSelection,
                    result_check: cfg.resultCheck, error_feedback: cfg.feedback, note: 'Local preflight only; key authentication and generation channel availability have not been tested.' };
            }
            else if (command === 'plan')
                output = { schema_version: 1, status: 'ok', ...selectionPlan(cfg, await jsonFile(required(flags, 'request-file'))), model_selection: cfg.modelSelection };
            else if (command === 'run')
                output = await startRun(cfg, await jsonFile(required(flags, 'request-file')), typeof flags['output-dir'] === 'string' ? flags['output-dir'] : 'data/aihub-studio', wait(flags, 0));
            else if (command === 'continue')
                output = await continueRun(cfg, required(flags, 'record'), wait(flags, 30), flags.confirm);
            else if (command === 'upload-recover') {
                const record = required(flags, 'record');
                if (flags['retry-fragment'] !== undefined) {
                    const index = String(flags['retry-fragment']);
                    if (flags['receipt-file'] || !/^\d+$/.test(index) || !Number.isSafeInteger(Number(index))) {
                        throw new Error('--retry-fragment requires a zero-based fragment index and cannot be combined with --receipt-file.');
                    }
                    output = await recoverRunUpload(cfg, record, { retryFragment: Number(index) });
                }
                else
                    output = await recoverRunUpload(cfg, record, { receipt: await jsonFile(required(flags, 'receipt-file')) });
            }
            else if (command === 'review-recover')
                output = await recoverReviewCredential(cfg, required(flags, 'record'), required(flags, 'reason'));
            else if (command === 'review' || command === 'review-submit') {
                if (flags.provider && !['host', 'aihub'].includes(String(flags.provider)))
                    throw new Error('--provider must be host or aihub.');
                output = await reviewTask(cfg, required(flags, 'record'), command === 'review-submit'
                    ? { report: await jsonFile(required(flags, 'review-file')), reviewToken: required(flags, 'review-token') }
                    : { provider: flags.provider, waitSeconds: wait(flags, 30), recheck: flags.recheck === true });
            }
            else if (command === 'models')
                output = { schema_version: 1, ...await models(new AihubmaxClient(cfg), flags.media ? media(flags) : undefined, flags.keyword), model_selection: cfg.modelSelection };
            else if (command === 'voices') {
                if (skill !== 'aihub-audio')
                    throw new Error('--skill must be aihub-audio.');
                const voices = await downloadElevenlabsCatalogue(new AihubmaxClient(cfg));
                if (!Array.isArray(voices) || voices.some(row => !row || typeof row.voice_id !== 'string'))
                    throw new Error('Invalid ElevenLabs voice catalog.');
                output = { schema_version: 1, status: 'ok', voices };
            }
            else if (command === 'voice-create') {
                if (skill !== 'aihub-audio')
                    throw new Error('--skill must be aihub-audio.');
                output = await createVoice(cfg, required(flags, 'record'), flags['selection-file'] ? await jsonFile(required(flags, 'selection-file')) : undefined, wait(flags, 30));
            }
            else if (command === 'generate') {
                const kind = media(flags);
                if (skill !== `aihub-${kind}` && !(kind === 'audio' && (skill === 'aihub-music' || skill === 'aihub-audio')))
                    throw new Error('--skill must match the requested media.');
                output = await generate(cfg, { media: kind, model: required(flags, 'model'), params: await jsonFile(required(flags, 'params-file')), outputDir: required(flags, 'output-dir'), waitSeconds: wait(flags, 0) });
            }
            else if (command === 'understand') {
                if (skill !== 'aihub-understanding')
                    throw new Error('--skill must be aihub-understanding.');
                const input = await jsonFile(required(flags, 'params-file'));
                if (typeof input.model !== 'string' || typeof input.prompt !== 'string' || !Array.isArray(input.content))
                    throw new Error('understand params-file requires model, prompt and content array.');
                output = await understand(cfg, { model: input.model, prompt: input.prompt, content: input.content, outputDir: required(flags, 'output-dir'), waitSeconds: wait(flags, 30), systemPrompt: typeof input.system_prompt === 'string' ? input.system_prompt : undefined, maxTokens: typeof input.max_tokens === 'number' ? input.max_tokens : undefined, temperature: typeof input.temperature === 'number' ? input.temperature : undefined });
            }
            else if (command === 'native-music' || command === 'music') {
                if (skill !== 'aihub-music')
                    throw new Error('--skill must be aihub-music.');
                output = await nativeMusic(cfg, { model: required(flags, 'model'), body: await jsonFile(required(flags, 'params-file')), outputDir: required(flags, 'output-dir') });
            }
            else if (command === 'resume')
                output = await resume(cfg, required(flags, 'record'), wait(flags, 30));
            else if (command === 'task') {
                const kind = media(flags);
                if (skill !== `aihub-${kind}` && !(kind === 'audio' && skill === 'aihub-music'))
                    throw new Error('--skill must match the requested media.');
                output = await adoptTask(cfg, required(flags, 'task-id'), kind, required(flags, 'output-dir'), wait(flags, 30));
            }
            else
                output = await upload(cfg, await jsonFile(required(flags, 'input-file')));
        }
        if (cfg)
            output = sanitized(output, [cfg.apiKey]);
    }
    catch (error) {
        const recovering = ['resume', 'task', 'continue', 'upload-recover', 'review', 'review-submit', 'review-recover'].includes(parsed?.command ?? '');
        output = error instanceof TaskPersistenceError ? error.output()
            : { schema_version: 1, status: recovering ? 'recovery_failed' : 'not_submitted',
                ...(recovering && typeof parsed?.flags.record === 'string' ? { record: parsed.flags.record } : {}),
                ...(recovering && typeof parsed?.flags['task-id'] === 'string' ? { task_id: parsed.flags['task-id'] } : {}),
                error: redact(error instanceof Error ? error.message : String(error), cfg ? [cfg.apiKey] : []) };
        if (error instanceof ConfigurationError)
            output.configuration = error.inspection;
        if (cfg && error instanceof ApiError)
            output.failure = failureInfo(error, cfg);
        if (cfg)
            output = sanitized(output, [cfg.apiKey]);
    }
    if (cfg && output.status === 'delivered') {
        const enabled = (cfg.resultCheck ?? RESULT_CHECK_DEFAULTS).enabled;
        try {
            output.result_check = typeof output.run_record === 'string'
                ? await reviewTask(cfg, output.run_record)
                : { status: enabled ? 'unavailable' : 'disabled', reason: '旧单任务记录没有保存用户原始需求，无法据此证明需求匹配。新任务请使用 plan/run。', ...(enabled ? { user_notice: DISABLE_CHECK_HINT } : {}) };
        }
        catch {
            output.result_check = { status: enabled ? 'unavailable' : 'disabled', reason: '检查记录或文件绑定无法验证；生成文件仍可交付。', ...(enabled ? { user_notice: DISABLE_CHECK_HINT } : {}) };
        }
    }
    if (cfg) {
        try {
            const diagnostic = await feedback(cfg, output, events);
            if (diagnostic)
                output.feedback = diagnostic;
        }
        catch {
            output.feedback_warning = '无法保存错误报告；保留原任务结果与已知任务 ID。';
            const existing = await existingFeedback(output, cfg.skill);
            if (existing)
                output.feedback = existing;
        }
        output = sanitized(output, [cfg.apiKey]);
    }
    const failure = output.failure ?? output.result?.failure;
    if (cfg && failure?.http_status === 401) {
        output.configuration_issue = { reason: 'authentication_rejected', http_status: 401,
            keys: ['AIHUB_API_KEY'], sources: { AIHUB_API_KEY: cfg.sources.AIHUB_API_KEY }, service_url: cfg.baseUrl,
            next_step: `Check the key's account access to the reported service. ${CREDENTIAL_SETUP_HINT} Repair the effective source file. Do not replay a business request automatically.` };
    }
    const activityRecord = output.run_record ?? output.record;
    if (cfg && typeof activityRecord === 'string')
        await touchTask(activityRecord);
    if (artifactWarnings().length)
        output.metadata_warnings = [...new Set(artifactWarnings())];
    process.stdout.write(JSON.stringify(output, null, 2) + '\n');
    if (output.schema === 'config-deletion-preview/v1')
        return 0;
    if (parsed?.command === 'default-skills' && ['review_required', 'dismissed', 'enabled', 'skipped'].includes(String(output.status)))
        return 0;
    if (output.status === 'configuration_required')
        return 3;
    if (['ok', 'upload_recovery_ready', 'review_recovery_ready', 'delivered', 'submitted', 'waiting', 'matched', 'mismatched', 'inconclusive', 'unavailable', 'disabled', 'pending', 'checking'].includes(String(output.status)))
        return 0;
    if (['not_submitted', 'remote_failed', 'failed', 'no_compatible_model', 'attempt_limit'].includes(String(output.status)))
        return 1;
    return 2;
}
