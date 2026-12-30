import { readFile } from 'node:fs/promises';
import { ACCOUNT_SETUP_HINT, BUNDLED_SKILLS, CREDENTIAL_SETUP_HINT, ConfigurationError, inspectConfig, loadAccountConfig, loadConfig, maskApiKey, redact, sanitized, } from './config.js';
import { checkMediaTools } from './download.js';
import { models, describe } from './models.js';
import { AihubmaxClient, ApiError } from './apiClient.js';
import { buildKeyGroupIssue, classifyKeyGroupError } from './keyGroupError.js';
import { AccountApiError } from './accountClient.js';
import { downloadElevenlabsCatalogue } from './voiceLibrary.js';
import { generate, createVoice, resume, adoptTask, upload, nativeMusic, TaskPersistenceError, failureInfo } from './workflow.js';
import { selectionPlan } from './selection.js';
import { startRun, continueRun, recoverRunUpload } from './runs.js';
import { collectRequestErrors, configureDiagnostics, existingFeedback, feedback } from './diagnostics.js';
import { checkDeliveredRun } from './deliveryCheck.js';
import { agentDefaults } from './agentDefaults.js';
import { artifactWarnings, registerOutputs, touchTask, withArtifactContext } from './taskInfo.js';
import { balanceCheckCommand, keyCreateCommand, keyDeleteCommand, keyListCommand, keyRevealCommand, keyStatusCommand, keyUpdateCommand, } from './settingCommands.js';
import { openConfigEditor } from './editorFallback.js';
const SKILLS = BUNDLED_SKILLS;
const FLAGS = {
    doctor: [],
    'config-check': ['credentials-only', 'plugin-only', 'delete-from', 'delete-fields'],
    'config-open-editor': ['target', 'fields', 'plugin-only'],
    models: ['media', 'keyword', 'refresh-catalog', 'include-non-entry'],
    describe: ['model', 'refresh-catalog', 'include-doc'],
    'default-skills': ['agent', 'action', 'config-dir'],
    voices: [],
    'voice-create': ['record', 'selection-file', 'wait-seconds'],
    'artifact-register': ['record', 'files-file', 'delivery', 'reason'],
    generate: ['media', 'model', 'params-file', 'output-dir', 'wait-seconds', 'notify-hook'],
    'native-music': ['model', 'params-file', 'output-dir'],
    music: ['model', 'params-file', 'output-dir'],
    resume: ['record', 'wait-seconds'],
    task: ['task-id', 'media', 'output-dir', 'wait-seconds'],
    upload: ['input-file'],
    'upload-recover': ['record', 'receipt-file', 'retry-fragment'],
    plan: ['request-file', 'refresh-catalog'],
    run: ['request-file', 'output-dir', 'wait-seconds', 'refresh-catalog'],
    continue: ['record', 'confirm', 'wait-seconds'],
    // aihub-setting account & API key commands
    'key-list': ['keyword'],
    'key-inspect': ['key-id', 'keyword'],
    'key-create': ['request-file', 'confirm'],
    'key-reveal': ['key-id', 'key-name', 'output-file', 'confirm'],
    'key-update': ['key-id', 'request-file', 'confirm'],
    'key-status': ['key-id', 'status', 'confirm'],
    'key-delete': ['key-id', 'confirm'],
    'balance-check': ['threshold-usd', 'threshold-quota', 'notify-feishu', 'test-webhook'],
};
const BOOLEAN_FLAGS = new Set([
    'use-global-config',
    'no-global-config',
    'credentials-only',
    'plugin-only',
    'refresh-catalog',
    'include-doc',
    'include-non-entry',
    'notify-feishu',
    'test-webhook',
]);
const SETTING_COMMANDS = new Set([
    'key-list', 'key-inspect', 'key-create', 'key-reveal', 'key-update', 'key-status', 'key-delete', 'balance-check',
]);
const HELP = `AIhub Studio 8.0.1 CLI (V3 Unified Protocol + Route C Dynamic Metadata + aihub-setting)
Usage: node <plugin>/scripts/aihub.mjs COMMAND --skill NAME [options]
Skills: ${SKILLS.join(', ')}
Global options: [--use-global-config | --no-global-config] [--task-name NAME] [--context-file JSON]
Commands:
  default-skills --agent codex|claude-code|workbuddy|hermes [--action check|dismiss|enable] [--config-dir DIR]
  config-check (--skill NAME | --plugin-only) [--credentials-only] [--delete-from FILE --delete-fields AIHUB_API_KEY]
  config-open-editor (--skill NAME | --plugin-only) [--target global|project|PATH] [--fields KEY1,KEY2]
  doctor
  plan --request-file JSON [--refresh-catalog]
  run --request-file JSON [--output-dir DIR] [--wait-seconds 0..600] [--refresh-catalog]
  continue --record run.json [--confirm TOKEN] [--wait-seconds 0..600]
  models [--media image|video|audio] [--keyword TEXT] [--refresh-catalog] [--include-non-entry]
  describe --model ID [--refresh-catalog] [--include-doc]
  voices --skill aihub-audio (ElevenLabs V3 catalog via elevenlabs/public-voices)
  voice-create --skill aihub-audio --record DESIGN_TASK_JSON [--selection-file JSON] [--wait-seconds 0..600]
  artifact-register --skill NAME --record TASK_JSON [--files-file JSON] [--delivery completed|partial|failed --reason TEXT]
  generate --media TYPE --model ID --params-file JSON --output-dir DIR [--wait-seconds 0..600] [--notify-hook URL]
  native-music | music --model lyria-3-pro-preview --params-file JSON --output-dir DIR
  resume --record task.json [--wait-seconds 0..600]
  task --task-id ID --media TYPE --output-dir DIR [--wait-seconds 0..600]
  upload --input-file JSON (V3 aihub-file-upload multipart, <= 50 MiB)
  upload-recover --skill aihub-audio --record run.json (--receipt-file JSON | --retry-fragment INDEX)

Account & API Key Commands (--skill aihub-setting, authenticated via AIHUB_ACCESS_TOKEN PAT):
  key-list [--keyword TEXT]
  key-inspect (--key-id ID | --keyword TEXT)
  key-create --request-file JSON [--confirm TOKEN]
  key-reveal (--key-id ID | --key-name NAME) [--output-file PATH] [--confirm TOKEN]
  key-update --key-id ID --request-file JSON [--confirm TOKEN]
  key-status --key-id ID --status enable|disable [--confirm TOKEN]
  key-delete --key-id ID [--confirm TOKEN]
  balance-check [--threshold-usd N | --threshold-quota N] [--notify-feishu] [--test-webhook]

Configuration: process environment > project .env.local.aihub-studio > .env.aihub-studio > .env.local > .env
  > Plugin <skill-name>/.env.local > <skill-name>/.env > .env.local > .env
  > standalone ~/.config/<skill-name>/.env (only fills missing or empty fields).
AIHUB_ACCESS_TOKEN and AIHUB_FEISHU_WEBHOOK_URL share ~/.config/aihub-studio/.env with AIHUB_API_KEY,
managed via standalone account page (--page account). Credentials are strictly isolated per endpoint.
Exit codes: 0 = success/running, 1 = definite failure, 2 = needs recovery/confirmation, 3 = config_required.
`;
function parse(argv) {
    const command = argv[0];
    if (command === 'understand') {
        throw new Error('understand 命令与 aihub-understanding 已在 aihub-studio 8.0.0 正式移除。图片问答请优先使用宿主原生视觉能力。');
    }
    if (!Object.hasOwn(FLAGS, command))
        throw new Error('Unknown command. Use --help.');
    const allowed = new Set([...FLAGS[command], 'skill', 'use-global-config', 'no-global-config', 'task-name', 'context-file']);
    const flags = {};
    for (let i = 1; i < argv.length; i++) {
        const token = argv[i];
        if (!token.startsWith('--'))
            throw new Error('Expected a named option. Use --help.');
        const eq = token.indexOf('=');
        const key = eq >= 0 ? token.slice(2, eq) : token.slice(2);
        if (!allowed.has(key) || Object.hasOwn(flags, key)) {
            throw new Error(`Unknown or duplicate option: --${key}`);
        }
        if (BOOLEAN_FLAGS.has(key)) {
            if (eq >= 0)
                throw new Error(`Option --${key} does not take a value.`);
            flags[key] = true;
        }
        else if (eq >= 0) {
            const value = token.slice(eq + 1);
            if (!value)
                throw new Error(`Missing value for --${key}`);
            flags[key] = value;
        }
        else {
            const value = argv[++i];
            if (!value || (value.startsWith('--') && allowed.has(value.slice(2).split('=')[0]))) {
                throw new Error(`Missing value for --${key}`);
            }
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
function optionalInt(flags, key) {
    if (flags[key] === undefined)
        return undefined;
    const raw = String(flags[key]);
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n))
        throw new Error(`--${key} must be a non-negative integer.`);
    return n;
}
function optionalNumber(flags, key) {
    if (flags[key] === undefined)
        return undefined;
    const n = Number(flags[key]);
    if (!Number.isFinite(n) || n < 0)
        throw new Error(`--${key} must be a non-negative finite number.`);
    return n;
}
function media(flags) {
    const value = required(flags, 'media');
    if (value === 'understanding' || value === 'document') {
        throw new Error(`--media ${value} 已在 aihub-studio 8.0.0 移除；仅支持 image、video、audio。`);
    }
    if (!['image', 'video', 'audio'].includes(value))
        throw new Error('--media must be image, video or audio.');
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
    let accountCfg;
    let output;
    let parsed;
    let caught = false;
    const secrets = () => [cfg?.apiKey ?? '', accountCfg?.accessToken ?? '', accountCfg?.feishuWebhookUrl ?? ''].filter(Boolean);
    try {
        parsed = parse(argv);
        const { command, flags } = parsed;
        if (flags['plugin-only'] && flags.skill)
            throw new Error('--plugin-only and --skill are mutually exclusive.');
        const skill = flags['plugin-only'] ? null : required(flags, 'skill');
        if (skill !== null && !SKILLS.includes(skill))
            throw new Error(`--skill must be one of ${SKILLS.join(', ')}.`);
        const useGlobalConfig = flags['no-global-config'] !== true;
        if (command === 'artifact-register') {
            const files = flags['files-file'] ? JSON.parse(await readFile(required(flags, 'files-file'), 'utf8')) : [];
            if (!Array.isArray(files) || files.some(f => typeof f !== 'string'))
                throw new Error('files-file must contain an array of saved output paths.');
            output = await registerOutputs(required(flags, 'record'), files, flags.delivery, flags.reason);
        }
        else if (command === 'default-skills') {
            output = agentDefaults({
                agent: required(flags, 'agent'),
                action: flags.action,
                configDir: flags['config-dir'],
                globalEnabled: useGlobalConfig,
            });
        }
        else if (command === 'config-check') {
            const options = { skill, useGlobalConfig };
            const credentialsOnly = flags['credentials-only'] === true;
            if (flags['delete-from'] || flags['delete-fields']) {
                const deletion = { path: required(flags, 'delete-from'), fields: required(flags, 'delete-fields').split(',') };
                output = {
                    schema: 'config-deletion-preview/v1', operation: 'delete', target: deletion.path, fields: deletion.fields,
                    before: inspectConfig(options, credentialsOnly), after: inspectConfig({ ...options, deletion }, credentialsOnly),
                };
            }
            else
                output = { ...inspectConfig(options, credentialsOnly) };
        }
        else if (command === 'config-open-editor') {
            const fields = typeof flags.fields === 'string' ? flags.fields.split(',').map(f => f.trim()).filter(Boolean) : undefined;
            output = await openConfigEditor({
                skill,
                target: flags.target,
                fields,
                useGlobalConfig,
            });
        }
        else if (command === 'describe') {
            output = {
                schema_version: 1,
                ...await describe(required(flags, 'model'), {
                    online: flags['refresh-catalog'] === true,
                    refresh: flags['refresh-catalog'] === true,
                    includeDoc: flags['include-doc'] === true,
                }),
            };
        }
        else if (SETTING_COMMANDS.has(command)) {
            if (skill !== 'aihub-setting')
                throw new Error(`Command ${command} requires --skill aihub-setting.`);
            accountCfg = loadAccountConfig({ skill, useGlobalConfig, requireToken: true });
            if (command === 'key-list') {
                output = await keyListCommand(accountCfg, { keyword: flags.keyword });
            }
            else if (command === 'key-inspect') {
                const keyId = optionalInt(flags, 'key-id');
                const keyword = flags.keyword;
                if (keyId === undefined && !keyword)
                    throw new Error('key-inspect requires --key-id or --keyword.');
                output = await keyListCommand(accountCfg, { keyId, keyword });
            }
            else if (command === 'key-create') {
                const req = await jsonFile(required(flags, 'request-file'));
                output = await keyCreateCommand(accountCfg, req, { confirm: flags.confirm });
            }
            else if (command === 'key-reveal') {
                output = await keyRevealCommand(accountCfg, {
                    keyId: optionalInt(flags, 'key-id'),
                    keyName: flags['key-name'],
                    outputFile: flags['output-file'],
                    confirm: flags.confirm,
                });
            }
            else if (command === 'key-update') {
                const keyId = optionalInt(flags, 'key-id');
                if (keyId === undefined)
                    throw new Error('key-update requires --key-id.');
                output = await keyUpdateCommand(accountCfg, keyId, await jsonFile(required(flags, 'request-file')), {
                    confirm: flags.confirm,
                });
            }
            else if (command === 'key-status') {
                const keyId = optionalInt(flags, 'key-id');
                if (keyId === undefined)
                    throw new Error('key-status requires --key-id.');
                const st = required(flags, 'status');
                if (st !== 'enable' && st !== 'disable')
                    throw new Error('--status must be enable or disable.');
                output = await keyStatusCommand(accountCfg, keyId, st, { confirm: flags.confirm });
            }
            else if (command === 'key-delete') {
                const keyId = optionalInt(flags, 'key-id');
                if (keyId === undefined)
                    throw new Error('key-delete requires --key-id.');
                output = await keyDeleteCommand(accountCfg, keyId, { confirm: flags.confirm });
            }
            else {
                output = await balanceCheckCommand(accountCfg, {
                    thresholdUsd: optionalNumber(flags, 'threshold-usd'),
                    thresholdQuota: optionalInt(flags, 'threshold-quota'),
                    notifyFeishu: flags['notify-feishu'] === true,
                    testWebhook: flags['test-webhook'] === true,
                });
            }
        }
        else if (command === 'doctor' && skill === 'aihub-setting') {
            accountCfg = loadAccountConfig({ skill, useGlobalConfig, requireToken: false });
            output = {
                schema_version: 1,
                status: 'ok',
                skill,
                node: process.version,
                service_url: accountCfg.baseUrl,
                config_sources: accountCfg.sources,
                note: 'Local preflight for aihub-setting; PAT authentication and scopes have not been tested remotely.',
            };
        }
        else {
            cfg = loadConfig({ skill, useGlobalConfig });
            configureDiagnostics(cfg);
            if (command === 'doctor') {
                await checkMediaTools();
                output = {
                    schema_version: 1, status: 'ok', skill, node: process.version, media_tools: 'available',
                    service_url: cfg.baseUrl, config_sources: cfg.sources, model_selection: cfg.modelSelection,
                    error_feedback: cfg.feedback,
                    note: 'Local preflight only; key authentication and generation channel availability have not been tested.',
                };
            }
            else if (command === 'plan') {
                const refresh = flags['refresh-catalog'] === true;
                output = {
                    schema_version: 1,
                    status: 'ok',
                    ...await selectionPlan(cfg, await jsonFile(required(flags, 'request-file')), { online: refresh, refresh }),
                    model_selection: cfg.modelSelection,
                };
            }
            else if (command === 'run') {
                const refresh = flags['refresh-catalog'] === true;
                output = await startRun(cfg, await jsonFile(required(flags, 'request-file')), typeof flags['output-dir'] === 'string' ? flags['output-dir'] : 'data/aihub-studio', wait(flags, 0), { online: refresh, refresh });
            }
            else if (command === 'continue') {
                output = await continueRun(cfg, required(flags, 'record'), wait(flags, 30), flags.confirm);
            }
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
            else if (command === 'models') {
                output = {
                    schema_version: 1,
                    ...await models(new AihubmaxClient(cfg), flags.media ? media(flags) : undefined, flags.keyword, {
                        refresh: flags['refresh-catalog'] === true,
                        includeNonEntry: flags['include-non-entry'] === true,
                        keySource: cfg.sources.AIHUB_API_KEY,
                        maskedKey: maskApiKey(cfg.apiKey),
                    }),
                    model_selection: cfg.modelSelection,
                };
            }
            else if (command === 'voices') {
                if (skill !== 'aihub-audio')
                    throw new Error('--skill must be aihub-audio.');
                const voices = await downloadElevenlabsCatalogue(new AihubmaxClient(cfg));
                if (!Array.isArray(voices) || voices.some(row => !row || typeof row.voice_id !== 'string')) {
                    throw new Error('Invalid ElevenLabs voice catalog.');
                }
                output = { schema_version: 1, status: 'ok', voices };
            }
            else if (command === 'voice-create') {
                if (skill !== 'aihub-audio')
                    throw new Error('--skill must be aihub-audio.');
                output = await createVoice(cfg, required(flags, 'record'), flags['selection-file'] ? await jsonFile(required(flags, 'selection-file')) : undefined, wait(flags, 30));
            }
            else if (command === 'generate') {
                const kind = media(flags);
                if (skill !== `aihub-${kind}` && !(kind === 'audio' && (skill === 'aihub-music' || skill === 'aihub-audio'))) {
                    throw new Error('--skill must match the requested media.');
                }
                output = await generate(cfg, {
                    media: kind,
                    model: required(flags, 'model'),
                    params: await jsonFile(required(flags, 'params-file')),
                    outputDir: required(flags, 'output-dir'),
                    waitSeconds: wait(flags, 0),
                    notifyHook: flags['notify-hook'],
                });
            }
            else if (command === 'native-music' || command === 'music') {
                if (skill !== 'aihub-music')
                    throw new Error('--skill must be aihub-music.');
                output = await nativeMusic(cfg, {
                    model: required(flags, 'model'),
                    body: await jsonFile(required(flags, 'params-file')),
                    outputDir: required(flags, 'output-dir'),
                });
            }
            else if (command === 'resume') {
                output = await resume(cfg, required(flags, 'record'), wait(flags, 30));
            }
            else if (command === 'task') {
                const kind = media(flags);
                if (skill !== `aihub-${kind}` && !(kind === 'audio' && skill === 'aihub-music')) {
                    throw new Error('--skill must match the requested media.');
                }
                output = await adoptTask(cfg, required(flags, 'task-id'), kind, required(flags, 'output-dir'), wait(flags, 30));
            }
            else {
                output = await upload(cfg, await jsonFile(required(flags, 'input-file')));
            }
        }
        if (secrets().length)
            output = sanitized(output, secrets());
    }
    catch (error) {
        caught = true;
        const recovering = ['resume', 'task', 'continue', 'upload-recover'].includes(parsed?.command ?? '')
            || (parsed?.command === 'voice-create' && !parsed?.flags['selection-file']);
        const ambiguousWrite = !recovering && error instanceof ApiError && error.ambiguous;
        output = error instanceof TaskPersistenceError ? error.output()
            : {
                schema_version: 1,
                status: recovering ? 'recovery_failed' : ambiguousWrite ? 'submission_unknown' : 'not_submitted',
                ...(recovering && typeof parsed?.flags.record === 'string' ? { record: parsed.flags.record } : {}),
                ...(recovering && typeof parsed?.flags['task-id'] === 'string' ? { task_id: parsed.flags['task-id'] } : {}),
                error: redact(error instanceof Error ? error.message : String(error), secrets()),
            };
        if (error instanceof ConfigurationError)
            output.configuration = error.inspection;
        if (cfg && error instanceof ApiError)
            output.failure = failureInfo(error, cfg);
        if (error instanceof AccountApiError) {
            output.failure = {
                http_status: error.status,
                ...(error.code ? { code: error.code } : {}),
                ...(error.missingScope ? { missing_scope: error.missingScope } : {}),
                ambiguous: error.ambiguous,
            };
            if (error.status === 401 || error.code === 'ACCESS_TOKEN_SCOPE_DENIED') {
                output.configuration_issue = {
                    reason: error.status === 401 ? 'pat_authentication_rejected' : 'pat_scope_denied',
                    http_status: error.status,
                    ...(error.missingScope ? { missing_scope: error.missingScope } : {}),
                    keys: ['AIHUB_ACCESS_TOKEN'],
                    ...(accountCfg ? { sources: { AIHUB_ACCESS_TOKEN: accountCfg.sources.AIHUB_ACCESS_TOKEN } } : {}),
                    next_step: ACCOUNT_SETUP_HINT,
                };
            }
        }
        if (secrets().length)
            output = sanitized(output, secrets());
    }
    if (cfg && output.status === 'delivered' && typeof output.run_record === 'string') {
        try {
            output.delivery_check = await checkDeliveredRun(cfg, output.run_record);
        }
        catch {
            output.delivery_check = { schema_version: 1, status: 'unavailable', artifacts: [], checks: [], reason: '本地交付文件校验未完成；生成文件仍保留在原路径。' };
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
            try {
                const existing = await existingFeedback(output, cfg.skill);
                if (existing)
                    output.feedback = existing;
            }
            catch { /* Preserve task output even when fallback feedback inspection fails. */ }
        }
        output = sanitized(output, secrets());
    }
    const resultObj = output.result && typeof output.result === 'object' && !Array.isArray(output.result)
        ? output.result : undefined;
    const nestedResultObj = resultObj?.result && typeof resultObj.result === 'object' && !Array.isArray(resultObj.result)
        ? resultObj.result : undefined;
    const failure = (output.failure ?? resultObj?.failure ?? nestedResultObj?.failure);
    if (cfg && failure?.http_status === 401) {
        output.configuration_issue = {
            reason: 'authentication_rejected', http_status: 401,
            keys: ['AIHUB_API_KEY'], sources: { AIHUB_API_KEY: cfg.sources.AIHUB_API_KEY }, service_url: cfg.baseUrl,
            next_step: `Check the key's account access to the reported service. ${CREDENTIAL_SETUP_HINT} Repair the effective source file. Do not replay a business request automatically.`,
        };
    }
    if (cfg && failure && !['delivered', 'ok', 'ready', 'upload_recovery_ready'].includes(String(output.status))) {
        const failureDetails = failure.details && typeof failure.details === 'object' && !Array.isArray(failure.details)
            ? failure.details : undefined;
        const messageCandidates = [
            failureDetails?.message,
            failure.message,
            typeof resultObj?.error === 'string' ? resultObj.error : undefined,
            typeof output.error === 'string' ? output.error : undefined,
        ].find(v => typeof v === 'string' && v.trim());
        const modelCandidate = [
            resultObj?.model,
            output.model,
            parsed?.command === 'voices' ? 'elevenlabs/public-voices' : undefined,
            parsed?.command === 'upload' ? 'aihub-file-upload' : undefined,
        ].find(v => typeof v === 'string' && v.trim());
        const groupMatch = classifyKeyGroupError({
            httpStatus: typeof failure.http_status === 'number' ? failure.http_status : undefined,
            code: failure.code ?? failureDetails?.code,
            message: messageCandidates,
            model: modelCandidate,
        });
        if (groupMatch) {
            output.key_group_issue = sanitized(buildKeyGroupIssue(groupMatch, {
                keySource: cfg.sources.AIHUB_API_KEY,
                maskedKey: maskApiKey(cfg.apiKey),
            }), secrets());
        }
    }
    const activityRecord = output.run_record ?? output.creation_record ?? output.record ?? output.design_record;
    if (cfg && typeof activityRecord === 'string' && (!caught || output.status === 'persistence_failed'))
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
    if (['ok', 'upload_recovery_ready', 'delivered', 'submitted', 'waiting'].includes(String(output.status)))
        return 0;
    if (['not_submitted', 'remote_failed', 'failed', 'no_compatible_model', 'attempt_limit'].includes(String(output.status)))
        return 1;
    return 2;
}
