/** Multi-candidate run orchestration under V3 + 4-protocol execution with confirmation gate & retirement guards. */
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { AihubmaxClient, ApiError } from './apiClient.js';
import { credentialId, maskApiKey, sanitized } from './config.js';
import { buildUnavailableGroupGuidance } from './keyGroupError.js';
import { selectionPlan } from './selection.js';
import { assertOutsideInstallation, withJobLock, writePrivateRecord } from './state.js';
import { isRealSubpath, sameRealPath } from './pathIdentity.js';
import { generate, resume, failureInfo, TaskPersistenceError } from './workflow.js';
import { bindDiagnosticRecord } from './diagnostics.js';
import { recoverAudioUpload, runTranscription } from './audioRun.js';
import { createTask, participate } from './taskInfo.js';
import { canAttemptModelExecution, diagnoseUnavailableModel, generationModelAvailable } from './models.js';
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
function hash(value) { return createHash('sha256').update(canonical(value)).digest('hex'); }
const V3_PROTOCOLS = new Set(['v3-async-task', 'v3-sync-multipart', 'gemini-native', 'openai-image']);
/** Read and validate local metadata; detects retired /e/v1 and aihub-understanding records explicitly. */
export async function readRunMetadata(record) {
    assertOutsideInstallation(record);
    const raw = JSON.parse(await readFile(record, 'utf8'));
    if (raw.skill === 'aihub-understanding') {
        throw new Error('This run record belongs to retired aihub-understanding (removed in aihub-studio 8.0.0). No request was resubmitted.');
    }
    const rawPlan = raw.plan;
    if (Array.isArray(rawPlan?.candidates) && rawPlan.candidates.some(c => c.protocol && !V3_PROTOCOLS.has(c.protocol))) {
        throw new Error('This run record uses the retired legacy /e/v1 protocol (removed in aihub-studio 8.0.0). Create a new V3 task; no paid request was resubmitted.');
    }
    const run = raw;
    if (run.kind !== 'aihub-run' || run.schema_version !== 1 || !run.plan || !Array.isArray(run.attempts) || !Array.isArray(run.approvals) ||
        !Number.isInteger(run.cursor) || run.cursor < 0 || run.cursor > run.plan.candidates.length || run.plan_hash !== hash(run.plan)) {
        throw new Error('Invalid or modified run plan. Create a new request instead of editing an active record.');
    }
    return run;
}
export function assertRunScope(cfg, run) {
    if (run.service_url !== cfg.baseUrl)
        throw new Error('This run belongs to another service. AIhub Studio uses a fixed service address; continue this run with its original service client.');
    if (run.skill !== cfg.skill)
        throw new Error('This run belongs to another Skill. Restore its original configuration.');
}
export async function readRun(cfg, record) {
    const run = await readRunMetadata(record);
    assertRunScope(cfg, run);
    if (run.credential_id !== credentialId(cfg.apiKey))
        throw new Error('This run belongs to another Skill or credential. Restore its original configuration.');
    return run;
}
async function saveRun(cfg, record, run) {
    await writePrivateRecord(record, sanitized(run, [cfg.apiKey]));
}
function output(run, record) {
    const last = run.attempts.at(-1)?.result;
    const entities = last?.entities && typeof last.entities === 'object' ? last.entities : undefined;
    const entitySelection = run.plan.candidates.find(c => c.entity_selection_required)?.entity_selection_required;
    return {
        schema_version: 1,
        status: run.status,
        run_record: record,
        source: run.plan.source,
        fallback_policy: run.plan.policy,
        catalog_source: run.plan.catalog_source,
        attempted_models: run.attempts.filter(a => a.submitted).map(a => a.model),
        attempts: run.attempts,
        excluded: run.plan.excluded,
        ...(entitySelection ? { entity_selection_required: entitySelection } : {}),
        ...(last ? {
            result: last,
            files: last.files ?? [],
            model: last.model ?? run.attempts.at(-1)?.model,
            ...(last.task_id ? { task_id: last.task_id } : {}),
            ...(entities ? { entities } : {}),
        } : {}),
        ...(run.confirmation ? { confirmation: run.confirmation } : {}),
        ...(!['delivered', 'failed', 'no_compatible_model', 'attempt_limit', 'upload_rejected', 'entity_selection_required'].includes(run.status)
            ? { next_action: { command: 'continue', args: ['--skill', run.skill, '--record', record,
                        ...(run.confirmation ? ['--confirm', run.confirmation.token] : []), '--wait-seconds', '30'] } } : {}),
    };
}
async function available(client, candidate, cfg) {
    if (candidate.protocol === 'gemini-native' && candidate.model === 'lyria-3-pro-preview')
        return undefined;
    const live = await client.listLiveModels();
    if (generationModelAvailable(live, candidate.model, candidate.params ?? {}))
        return undefined;
    const keyCtx = { keySource: cfg.sources.AIHUB_API_KEY, maskedKey: maskApiKey(cfg.apiKey) };
    try {
        const pricing = await client.getPricing();
        if (canAttemptModelExecution(live, pricing, candidate.model, candidate.params ?? {}))
            return undefined;
        const diag = diagnoseUnavailableModel(candidate.model, pricing.models.get(candidate.model), live, keyCtx);
        if (diag)
            return `${diag.reason} ${diag.next_step}`;
    }
    catch { /* Fall back to unified key-group guidance if /api/pricing is unreachable. */ }
    return buildUnavailableGroupGuidance(candidate.model, keyCtx);
}
/** A terminal task failure is distinct from a failed request, query or download. */
function disposition(result) {
    if (result.status === 'delivered')
        return 'done';
    if (result.status === 'transcription_failed' || result.status === 'failed')
        return 'stop';
    if (result.status === 'remote_failed') {
        const error = result.error;
        return !error || ['model_not_support_capability', 'model_unavailable'].includes(error.code ?? '') ? 'next' : 'stop';
    }
    if (result.status === 'not_submitted') {
        const failure = result.failure;
        return failure && !failure.ambiguous && failure.http_status === 422 && ['model_not_support_capability', 'model_unavailable'].includes(failure.code ?? '') ? 'next' : 'stop';
    }
    return 'recover';
}
export async function startRun(cfg, request, outputDir, waitSeconds, planOpts = {}) {
    const plan = sanitized(await selectionPlan(cfg, request, planOpts), [cfg.apiKey]);
    const id = randomUUID();
    const { record } = await createTask(outputDir, cfg.skill, 'aihub-run', 'run.json', [cfg.apiKey]);
    assertOutsideInstallation(record);
    const needsSelection = plan.candidates.length > 0 && plan.candidates.every(c => Boolean(c.entity_selection_required));
    const run = {
        schema_version: 1,
        kind: 'aihub-run',
        id,
        created_at: new Date().toISOString(),
        skill: cfg.skill,
        service_url: cfg.baseUrl,
        credential_id: credentialId(cfg.apiKey),
        plan,
        plan_hash: hash(plan),
        cursor: 0,
        status: needsSelection ? 'entity_selection_required' : 'ready',
        attempts: [],
        approvals: [],
    };
    await saveRun(cfg, record, run);
    if (needsSelection)
        return output(run, record);
    return continueRun(cfg, record, waitSeconds);
}
export async function recoverRunUpload(cfg, recordInput, recovery) {
    const record = resolve(recordInput);
    assertOutsideInstallation(record);
    return withJobLock(record, async () => {
        const run = await readRun(cfg, record);
        const attempt = run.attempts.find(row => row.index === run.cursor);
        const candidate = run.plan.candidates[run.cursor];
        const inputs = run.plan.request.inputs?.audios;
        const transcriptionRecord = join(dirname(record), `attempt-${run.cursor + 1}`, 'transcription.json');
        const previousRejection = run.status === 'failed' && attempt?.state === 'finished' && attempt.result?.status === 'upload_rejected';
        const activeUpload = attempt?.state === 'active' && !['failed', 'delivered', 'attempt_limit', 'no_compatible_model'].includes(run.status);
        if (cfg.skill !== 'aihub-audio' || run.confirmation || !candidate?.transcription || !candidate.params ||
            !inputs || !attempt || attempt.model !== candidate.model || !attempt.audio_record ||
            !(await sameRealPath(attempt.audio_record, transcriptionRecord)) ||
            (!activeUpload && !previousRejection)) {
            throw new Error('This run does not have a recoverable Paraformer upload.');
        }
        const fragment = await recoverAudioUpload(cfg, transcriptionRecord, run.id, {
            model: candidate.model, params: candidate.params, inputs, service_url: run.service_url, credential_id: run.credential_id,
        }, recovery, previousRejection);
        if (previousRejection) {
            attempt.state = 'active';
            run.status = 'upload_recovery_ready';
            await saveRun(cfg, record, run);
        }
        return {
            schema_version: 1, status: 'upload_recovery_ready', run_record: record, transcription_record: transcriptionRecord,
            fragment_index: fragment, next_action: { command: 'continue', args: ['--skill', run.skill, '--record', record, '--wait-seconds', '30'] },
        };
    });
}
export async function continueRun(cfg, recordInput, waitSeconds, confirmation) {
    const record = resolve(recordInput);
    assertOutsideInstallation(record);
    return withJobLock(record, async () => {
        const run = await readRun(cfg, record);
        await participate(record, [cfg.apiKey]);
        await bindDiagnosticRecord(cfg, record, run.plan.request, true);
        const expectedToken = (index) => hash({ plan: run.plan_hash, index, candidate: run.plan.candidates[index] });
        if (run.confirmation && (run.confirmation.index !== run.cursor || run.confirmation.token !== expectedToken(run.cursor) ||
            run.confirmation.model !== run.plan.candidates[run.cursor]?.model ||
            hash(run.confirmation.params) !== hash(run.plan.candidates[run.cursor]?.params))) {
            throw new Error('The saved confirmation no longer matches this candidate and request.');
        }
        if (confirmation) {
            if (!run.confirmation || confirmation !== run.confirmation.token)
                throw new Error('Confirmation does not match the pending model and parameters.');
            run.approvals.push(confirmation);
            delete run.confirmation;
            run.status = 'ready';
            await saveRun(cfg, record, run);
        }
        else if (run.confirmation)
            return output(run, record);
        if (['delivered', 'failed', 'no_compatible_model', 'attempt_limit', 'entity_selection_required'].includes(run.status))
            return output(run, record);
        const client = new AihubmaxClient(cfg);
        const deadline = Date.now() + waitSeconds * 1000;
        const remainingWait = () => Math.max(0, Math.min(600, Math.floor((deadline - Date.now()) / 1000)));
        const finish = async (status) => { run.status = status; await saveRun(cfg, record, run); return output(run, record); };
        while (run.cursor < run.plan.candidates.length) {
            const candidate = run.plan.candidates[run.cursor];
            let attempt = run.attempts.find(row => row.index === run.cursor);
            const transcribe = () => runTranscription(cfg, {
                model: candidate.model,
                params: candidate.params,
                inputs: run.plan.request.inputs.audios,
                outputDir: join(dirname(record), `attempt-${run.cursor + 1}`),
                waitSeconds: remainingWait(),
                onRecord: async (path) => { attempt.audio_record = path; attempt.state = 'active'; await saveRun(cfg, record, run); },
                onSubmit: async () => { attempt.submitted = true; await saveRun(cfg, record, run); },
            });
            if (attempt?.state === 'active') {
                if (attempt.audio_record) {
                    if (!candidate.transcription || !(await sameRealPath(attempt.audio_record, join(dirname(record), `attempt-${run.cursor + 1}`, 'transcription.json')))) {
                        throw new Error('Transcription record does not belong to this candidate.');
                    }
                    attempt.result = await transcribe();
                }
                else if (attempt.task_record) {
                    if (!isAbsolute(attempt.task_record) || !(await isRealSubpath(dirname(record), attempt.task_record))) {
                        throw new Error('Attempt record must remain inside this run.');
                    }
                    attempt.result = await resume(cfg, attempt.task_record, remainingWait());
                }
                else if (!attempt.result) {
                    attempt.result = { status: 'submission_unknown', model: candidate.model, error: 'Synchronous submission outcome is unknown; no automatic repeat or fallback.' };
                }
                const action = disposition(attempt.result);
                await saveRun(cfg, record, run);
                if (action === 'done') {
                    attempt.state = 'finished';
                    return finish('delivered');
                }
                if (action === 'recover')
                    return finish(String(attempt.result.status));
                attempt.state = 'finished';
                if (action === 'stop')
                    return finish('failed');
                run.cursor++;
                await saveRun(cfg, record, run);
                continue;
            }
            const submitted = run.attempts.filter(row => row.submitted).length;
            if (run.cursor > 0 && (run.plan.policy === 'off' || (run.plan.policy === 'preflight_only' && submitted > 0)))
                return finish('failed');
            if (submitted >= run.plan.max_attempts)
                return finish('attempt_limit');
            if (!attempt) {
                attempt = { index: run.cursor, model: candidate.model, submitted: false, state: 'preflight' };
                run.attempts.push(attempt);
            }
            let rejection = candidate.rejection;
            let rejectedByAvailability = false;
            if (!rejection) {
                try {
                    rejection = await available(client, candidate, cfg);
                    rejectedByAvailability = Boolean(rejection);
                }
                catch (error) {
                    attempt.result = { status: 'preflight_failed', model: candidate.model, error: error.message, failure: failureInfo(error, cfg) };
                    return finish('preflight_failed');
                }
            }
            if (rejection) {
                attempt.state = 'skipped';
                attempt.result = {
                    status: 'incompatible_or_unavailable',
                    model: candidate.model,
                    reason: rejection,
                    ...(rejectedByAvailability ? {
                        reason_code: 'key_group_unavailable',
                        key_source: cfg.sources.AIHUB_API_KEY,
                        masked_key: maskApiKey(cfg.apiKey),
                    } : {}),
                };
                run.cursor++;
                await saveRun(cfg, record, run);
                continue;
            }
            const token = expectedToken(run.cursor);
            if (run.cursor > 0 && run.plan.policy === 'confirm' && !run.approvals.includes(token)) {
                run.confirmation = {
                    token, index: run.cursor, model: candidate.model, params: candidate.params,
                    reason: 'The previous candidate could not complete this request. Confirm this exact replacement model and parameters before submitting.',
                };
                return finish('confirmation_required');
            }
            const onRecord = async (taskRecord) => {
                attempt.task_record = taskRecord;
                attempt.state = 'active';
                attempt.submitted = true;
                await saveRun(cfg, record, run);
            };
            const onSubmit = async () => {
                attempt.state = 'active';
                attempt.submitted = true;
                await saveRun(cfg, record, run);
            };
            const outputDir = join(dirname(record), `attempt-${run.cursor + 1}`);
            try {
                const params = candidate.params;
                if (candidate.transcription) {
                    attempt.result = await transcribe();
                }
                else {
                    attempt.result = await generate(cfg, {
                        media: candidate.media,
                        model: candidate.model,
                        protocol: candidate.protocol,
                        params,
                        outputDir,
                        waitSeconds: remainingWait(),
                        onRecord,
                        onSubmit,
                        parametersResolved: true,
                    });
                }
            }
            catch (error) {
                if (error instanceof TaskPersistenceError) {
                    attempt.result = error.output();
                    await saveRun(cfg, record, run);
                    return finish('persistence_failed');
                }
                attempt.result = {
                    status: attempt.submitted ? (error instanceof ApiError && !error.ambiguous ? 'not_submitted' : 'submission_unknown') : 'preflight_failed',
                    model: candidate.model, error: error.message, failure: failureInfo(error, cfg),
                };
                await saveRun(cfg, record, run);
                return finish(String(attempt.result.status));
            }
            await saveRun(cfg, record, run);
            const action = disposition(attempt.result);
            if (action === 'done') {
                attempt.state = 'finished';
                return finish('delivered');
            }
            if (action === 'recover')
                return finish(String(attempt.result.status));
            attempt.state = 'finished';
            if (action === 'stop')
                return finish('failed');
            run.cursor++;
            await saveRun(cfg, record, run);
        }
        return finish(run.attempts.some(a => a.submitted) ? 'failed' : 'no_compatible_model');
    });
}
