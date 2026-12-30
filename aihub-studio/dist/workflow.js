/** Four-protocol task execution engine: v3-async-task, v3-sync-multipart, gemini-native, openai-image. */
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, stat, unlink, mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AihubmaxClient, ApiError, PollBudgetExceededError, } from './apiClient.js';
import { credentialId, maskApiKey, sanitized } from './config.js';
import { buildUnavailableGroupGuidance } from './keyGroupError.js';
import { findIndexModel, loadBundledFallbackIndex, loadPricingIndex } from './catalog.js';
import { checkMediaTools, downloadAssets, downloadJsonAssets, validateLocalMedia } from './download.js';
import { extractProducedEntities } from './entities.js';
import { canAttemptModelExecution, diagnoseUnavailableModel, generationModelAvailable, validateGeneration } from './models.js';
import { createPrivateFile } from './privateFile.js';
import { isRealSubpath, sameRealPath } from './pathIdentity.js';
import { speechParameters } from './speech.js';
import { isSunoModel, sunoParameters } from './suno.js';
import { bindDiagnosticRecord } from './diagnostics.js';
import { transcriptText } from './transcript.js';
import { ELEVEN_ALL_V3_MODELS, ELEVEN_VOICE_MODELS, SCRIBE_MODELS, VOICE_CREATE_MODEL, VOICE_DESIGN_MODEL, elevenAudioParameters, } from './elevenlabs.js';
import { SAVE_VOICE_ID_NOTICE, createdVoice, designBinding, previewOutput, selectionParams, voiceDesign, voiceObject, } from './voiceCreation.js';
import { assertOutsideInstallation, readJob, recordPath, withJobLock, writeJob, writePrivateRecord, writePrivateText, } from './state.js';
import { createTask, findTaskInfo, outputDirectory, participate, readTaskInfo, touchTask, updateTaskInfo } from './taskInfo.js';
function cleanError(error, cfg) {
    return sanitized(error instanceof Error ? error.message : String(error), [cfg.apiKey]);
}
export function failureInfo(error, cfg) {
    return sanitized(error instanceof ApiError
        ? {
            http_status: error.status,
            code: error.code,
            type: error.type,
            request_id: error.requestId,
            ambiguous: error.ambiguous,
            ...(error.details ? { details: error.details } : {}),
        }
        : { http_status: 0, ambiguous: true }, [cfg.apiKey]);
}
export class TaskPersistenceError extends Error {
    job;
    record;
    constructor(job, record, message) {
        super(message);
        this.job = job;
        this.record = record;
        this.name = 'TaskPersistenceError';
    }
    output() {
        const out = result(this.job, this.record, 'persistence_failed');
        if (this.job.submission.state === 'known') {
            out.next_action = {
                command: 'task',
                args: ['--skill', this.job.skill, '--task-id', this.job.submission.task.task_id,
                    '--media', this.job.media, '--output-dir', dirname(dirname(this.record))],
            };
        }
        return { ...out, error: this.message, record_saved: false };
    }
}
const STRUCTURED_AUDIO_MODELS = new Set(['paraformer-v2', 'paraformer-8k-v2', ...SCRIBE_MODELS]);
const IGNORED_INPUT_URL_KEYS = new Set(['file_url', 'source_url', 'input_url', 'reference_url', 'mask_url', 'cover_url']);
const PRIMARY_MEDIA_URL_KEYS = ['image_url', 'video_url', 'audio_url', 'url'];
function isHttpUrl(value) {
    if (typeof value !== 'string' || !value.trim())
        return false;
    try {
        const parsed = new URL(value);
        return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
    }
    catch {
        return false;
    }
}
function structuredResultUrls(data) {
    const urls = [];
    const visit = (value) => {
        if (!value || typeof value !== 'object')
            return;
        if (Array.isArray(value)) {
            for (const item of value)
                visit(item);
            return;
        }
        for (const [key, entry] of Object.entries(value)) {
            if ((key === 'transcription_url' || key === 'result_url') && isHttpUrl(entry))
                urls.push(entry);
            else if (key !== 'file_url')
                visit(entry);
        }
    };
    visit(data);
    return [...new Set(urls)];
}
/**
 * Extract downloadable media URLs from any V3 `task.data` structure.
 * Combines explicit model-family shapes (images[], musics[], stems[], videos[], video.url, etc.)
 * with a safe generic URL scanner so newly launched models work without downloader edits.
 */
export function extractV3MediaUrls(data, media, model) {
    if (!data || typeof data !== 'object')
        return [];
    const urls = [];
    const push = (v) => { if (isHttpUrl(v) && !urls.includes(v))
        urls.push(v); };
    if (model === VOICE_DESIGN_MODEL && Array.isArray(data.previews)) {
        for (const p of data.previews) {
            if (p && typeof p === 'object') {
                push(p.audio_url ?? p.url);
            }
        }
        return urls;
    }
    // Suno audio models return musics[] / stems[] with both audio_url and cover image_url; pick primary media.
    if (isSunoModel(model)) {
        if (Array.isArray(data.videos)) {
            for (const v of data.videos)
                if (v && typeof v === 'object')
                    push(v.video_url ?? v.url);
        }
        if (Array.isArray(data.musics)) {
            for (const m of data.musics)
                if (m && typeof m === 'object')
                    push(m.audio_url ?? m.url);
        }
        if (Array.isArray(data.stems)) {
            for (const s of data.stems)
                if (s && typeof s === 'object')
                    push(s.audio_url ?? s.url);
        }
        if (urls.length)
            return urls;
    }
    // Direct top-level URLs & nested media objects (`sync-3` / `fabric-1.0` return `data.video.url`).
    if (media === 'image') {
        push(data.image_url);
        if (data.image && typeof data.image === 'object')
            push(data.image.url);
        if (Array.isArray(data.images)) {
            for (const item of data.images) {
                if (typeof item === 'string')
                    push(item);
                else if (item && typeof item === 'object')
                    push(item.url ?? item.image_url);
            }
        }
        if (Array.isArray(data.layers)) {
            for (const item of data.layers) {
                if (typeof item === 'string')
                    push(item);
                else if (item && typeof item === 'object')
                    push(item.url ?? item.image_url);
            }
        }
    }
    else if (media === 'video') {
        push(data.video_url);
        if (data.video && typeof data.video === 'object')
            push(data.video.url);
        if (Array.isArray(data.videos)) {
            for (const item of data.videos) {
                if (typeof item === 'string')
                    push(item);
                else if (item && typeof item === 'object')
                    push(item.video_url ?? item.url);
            }
        }
    }
    else if (media === 'audio') {
        push(data.audio_url);
        if (data.audio && typeof data.audio === 'object')
            push(data.audio.url);
        for (const arrKey of ['audios', 'musics', 'stems']) {
            const arr = data[arrKey];
            if (Array.isArray(arr)) {
                for (const item of arr) {
                    if (typeof item === 'string')
                        push(item);
                    else if (item && typeof item === 'object')
                        push(item.audio_url ?? item.url);
                }
            }
        }
    }
    if (urls.length)
        return urls;
    // Generic recursive URL scanner for future models (skips input echoes & transcription JSON links).
    const visit = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 5)
            return;
        if (Array.isArray(node)) {
            for (const item of node)
                visit(item, depth + 1);
            return;
        }
        for (const [key, value] of Object.entries(node)) {
            if (IGNORED_INPUT_URL_KEYS.has(key) || key === 'transcription_url' || key === 'result_url' || key === 'preview_url')
                continue;
            if (PRIMARY_MEDIA_URL_KEYS.includes(key) || key.endsWith('_url')) {
                if (isHttpUrl(value))
                    push(value);
            }
            else {
                visit(value, depth + 1);
            }
        }
    };
    visit(data, 0);
    return urls;
}
function resultMetadata(task, model) {
    if (ELEVEN_VOICE_MODELS.has(model)) {
        try {
            return voiceObject(task);
        }
        catch {
            return;
        }
    }
    const data = task.data;
    if (!data || typeof data !== 'object')
        return undefined;
    const keepKeys = [
        'lyrics', 'seed', 'duration', 'resolution', 'aspect_ratio', 'size', 'quality', 'output_format',
        'job_id', 'source_task_id', 'design_task_id', 'voice_id', 'persona_id', 'model_id',
        'language_code', 'language_probability', 'audio_duration_secs', 'words', 'result', 'elements', 'voices',
        'finish_reason', 'task_metrics',
    ];
    const meta = {};
    for (const key of keepKeys) {
        if (data[key] !== undefined)
            meta[key] = data[key];
    }
    return Object.keys(meta).length ? meta : undefined;
}
async function newJob(cfg, media, model, outputDir, protocol, existingRecord) {
    const id = randomUUID();
    const parent = await findTaskInfo(outputDir);
    const record = existingRecord ?? (parent ? recordPath(outputDir, id) : (await createTask(outputDir, cfg.skill, 'aihub-job', 'task.json', [cfg.apiKey])).record);
    assertOutsideInstallation(record);
    const now = new Date().toISOString();
    return {
        record,
        job: {
            schema_version: 1,
            local_id: id,
            created_at: now,
            updated_at: now,
            skill: cfg.skill,
            media,
            model,
            protocol,
            service_url: cfg.baseUrl,
            credential_id: credentialId(cfg.apiKey),
            output_dir: await outputDirectory(record, join(dirname(record), 'files')),
            submission: { state: 'submitting' },
            files: [],
            failed: [],
        },
    };
}
export function result(job, record, statusOverride) {
    const sub = job.submission;
    let status;
    if (sub.state !== 'known')
        status = sub.state === 'submitting' ? 'submission_unknown' : sub.state;
    else if (sub.task.status === 'FAILURE')
        status = 'remote_failed';
    else if (sub.task.status !== 'SUCCESS')
        status = job.last_error ? 'query_failed' : 'waiting';
    else if (job.failed.length)
        status = job.files.length ? 'partial' : 'download_failed';
    else
        status = job.files.length || job.text !== undefined ? 'delivered' : 'download_pending';
    const error = sub.state === 'known'
        ? sub.task.error ?? (sub.task.fail_reason ? { message: sub.task.fail_reason } : undefined) ?? job.last_error
        : sub.state === 'submitting' ? 'The process stopped before submission was confirmed. Do not resubmit automatically.' : sub.error;
    const metadata = sub.state === 'known' ? resultMetadata(sub.task, job.model) : undefined;
    let voice = {};
    if (sub.state === 'known' && sub.task.status === 'SUCCESS') {
        try {
            if (job.model === VOICE_DESIGN_MODEL) {
                voice = {
                    voice_design: previewOutput(voiceDesign(sub.task), job.files),
                    selection_required: true,
                    user_notice: '请试听全部候选后明确选择一个；尚未创建永久音色，确认后通过 voice-create 保存。',
                };
            }
            if (job.model === VOICE_CREATE_MODEL) {
                const created = createdVoice(sub.task);
                voice = { voice: created, voice_id: created.voice_id, user_notice: SAVE_VOICE_ID_NOTICE };
            }
        }
        catch { /* Incomplete provider data stays visible in saved record; never invent IDs. */ }
    }
    const musics = isSunoModel(job.model) && sub.state === 'known' && Array.isArray(sub.task.data?.musics)
        ? sub.task.data.musics.map(track => {
            const url = typeof track.audio_url === 'string' && track.audio_url ? track.audio_url : track.url;
            return {
                ...Object.fromEntries(['music_id', 'title', 'lyrics', 'duration', 'image_url'].filter(k => track[k] !== undefined).map(k => [k, track[k]])),
                ...(typeof url === 'string' ? { audio_url: url, file: job.files.find(f => f.url === url)?.path } : {}),
            };
        })
        : undefined;
    return {
        schema_version: 1,
        status: statusOverride ?? status,
        record,
        media: job.media,
        model: job.model,
        protocol: job.protocol ?? 'v3-async-task',
        ...voice,
        ...(job.failure ? { failure: job.failure } : {}),
        ...(sub.state === 'known' ? { task_id: sub.task.task_id, remote_status: sub.task.status, progress: sub.task.progress } : {}),
        ...(sub.state === 'known' && sub.task.usage !== undefined ? { usage: sub.task.usage } : {}),
        ...(musics ? { tracks: musics } : {}),
        ...(job.entities && Object.keys(job.entities).length ? { entities: job.entities } : {}),
        ...(job.text !== undefined ? { text: job.text } : {}),
        files: job.files,
        failed: job.failed,
        ...(metadata ? { result_metadata: metadata } : {}),
        ...(error ? { error } : {}),
        ...(sub.state === 'known' && status !== 'remote_failed' && status !== 'delivered'
            ? { next_action: { command: 'resume', args: ['--skill', job.skill, '--record', record, '--wait-seconds', '30'] } }
            : {}),
    };
}
async function save(record, job, cfg) {
    try {
        await writeJob(record, sanitized(job, [cfg.apiKey]));
    }
    catch (error) {
        if (job.submission.state === 'known') {
            throw new TaskPersistenceError(job, record, `Task is known, but its recovery record could not be saved: ${cleanError(error, cfg)}. Keep task_id; use task after repairing storage.`);
        }
        throw error;
    }
}
function attachProducedEntities(job) {
    if (job.submission.state !== 'known' || job.submission.task.status !== 'SUCCESS')
        return;
    const fallback = loadBundledFallbackIndex();
    const entry = findIndexModel(fallback, job.model);
    const extracted = extractProducedEntities(entry?.workflow, job.submission.task.data);
    if (Object.keys(extracted.byType).length) {
        job.entities = extracted.byType;
    }
}
async function finishInlineStructuredResult(job, record, cfg) {
    if (job.submission.state !== 'known' || job.submission.task.status !== 'SUCCESS')
        return;
    const data = job.submission.task.data ?? {};
    await mkdir(job.output_dir, { recursive: true });
    const jsonPath = join(job.output_dir, `result-${job.local_id}.json`);
    const jsonText = JSON.stringify(data, null, 2) + '\n';
    await writePrivateText(jsonPath, jsonText);
    const files = [{
            url: `task://${job.submission.task.task_id}/data.json`,
            path: jsonPath,
            bytes: Buffer.byteLength(jsonText, 'utf8'),
            mime_type: 'application/json',
        }];
    let extractedText;
    if (typeof data.text === 'string' && data.text.trim())
        extractedText = data.text;
    else if (Array.isArray(data.lyrics)) {
        extractedText = data.lyrics
            .map(item => [item.title ? `# ${item.title}` : '', item.text ?? ''].filter(Boolean).join('\n'))
            .filter(Boolean).join('\n\n');
    }
    else if (data.result && typeof data.result === 'object' && typeof data.result.tags === 'string') {
        extractedText = String(data.result.tags);
    }
    if (extractedText) {
        job.text = extractedText;
        const txtPath = join(job.output_dir, `result-${job.local_id}.txt`);
        await writePrivateText(txtPath, extractedText + '\n');
        files.push({
            url: `task://${job.submission.task.task_id}/result.txt`,
            path: txtPath,
            bytes: Buffer.byteLength(extractedText + '\n', 'utf8'),
            mime_type: 'text/plain',
        });
    }
    job.files = files;
    job.failed = [];
    await save(record, job, cfg);
}
async function finishDownload(job, record, cfg) {
    if (job.submission.state !== 'known' || job.submission.task.status !== 'SUCCESS')
        return;
    const data = job.submission.task.data;
    const urls = extractV3MediaUrls(data, job.media, job.model);
    if (!urls.length) {
        // Pure text / JSON V3 tasks (e.g. suno/lyrics, suno/upsample-tags, suno/waveform, kling-4.0/elements, elevenlabs/public-voices).
        if (data && typeof data === 'object' && Object.keys(data).length > 0) {
            await finishInlineStructuredResult(job, record, cfg);
            return;
        }
        job.failed = [{ url: '', error: 'The completed V3 task contains no downloadable media URL or structured data.' }];
        await save(record, job, cfg);
        return;
    }
    const kept = [];
    for (const file of job.files) {
        try {
            const info = await stat(file.path);
            if (urls.includes(file.url) && info.isFile() && info.size === file.bytes && info.size > 0)
                kept.push(file);
        }
        catch { /* Redownload removed files. */ }
    }
    job.files = kept;
    const pending = urls.filter(url => !kept.some(file => file.url === url));
    if (pending.length) {
        await checkMediaTools();
        const downloaded = await downloadAssets(pending, job.output_dir, job.media);
        job.files.push(...downloaded.files);
        job.failed = downloaded.failed;
    }
    else
        job.failed = [];
    if (typeof data?.text === 'string' && data.text.trim())
        job.text = data.text;
    await save(record, job, cfg);
}
async function finishVoiceResult(job, record, cfg) {
    if (job.submission.state !== 'known' || job.submission.task.status !== 'SUCCESS')
        return;
    const task = job.submission.task;
    let body;
    let markdown;
    if (job.model === VOICE_DESIGN_MODEL) {
        const design = voiceDesign(task);
        body = design;
        await finishDownload(job, record, cfg);
        job.files.sort((a, b) => design.previews.findIndex(p => p.url === a.url) - design.previews.findIndex(p => p.url === b.url));
        const out = previewOutput(design, job.files);
        markdown = '## ElevenLabs 音色候选\n\n请试听全部候选，然后在对话中明确选择一个。尚未创建永久音色。\n\n' +
            '试听文本：\n\n' + JSON.stringify(design.text) + '\n\n' + out.previews.map(p => `- 候选 ${p.candidate_number}（preview_index=${p.preview_index}${p.generated_voice_id ? `，id=${p.generated_voice_id}` : ''}）\n  [试听音频](${encodeURI(p.url).replace(/[()]/g, c => encodeURIComponent(c))})` +
            (p.file ? `\n  本地音频：${JSON.stringify(basename(String(p.file)))}` : '')).join('\n') + '\n';
    }
    else {
        const created = createdVoice(task);
        body = created;
        job.failed = [];
        markdown = '## ElevenLabs 音色已创建\n\n**' + SAVE_VOICE_ID_NOTICE + '**\n\nvoice_id：' + JSON.stringify(created.voice_id) +
            '\n\n后续语音合成请直接使用此 voice_id 调用 `eleven_v4/text-to-speech` 或 `eleven_v4/text-to-dialogue`。\n';
    }
    await mkdir(job.output_dir, { recursive: true });
    const safeName = job.model.replace(/[^A-Za-z0-9._-]+/g, '-');
    for (const [extension, text, mime] of [['json', JSON.stringify(body, null, 2) + '\n', 'application/json'], ['md', markdown, 'text/markdown']]) {
        const path = join(job.output_dir, `${safeName}-${job.local_id}.${extension}`);
        await writePrivateText(path, text);
        job.files = job.files.filter(file => file.path !== path);
        job.files.push({ url: `task://${task.task_id}/voice.${extension}`, path, bytes: Buffer.byteLength(text), mime_type: mime });
    }
    await save(record, job, cfg);
}
async function finishStructuredAudio(job, record, cfg) {
    if (job.submission.state !== 'known' || job.submission.task.status !== 'SUCCESS')
        return;
    const data = job.submission.task.data;
    const urls = structuredResultUrls(data);
    let downloaded;
    if (urls.length) {
        const kept = [];
        for (const file of job.files) {
            try {
                if (!urls.includes(file.url) || (await stat(file.path)).size !== file.bytes)
                    continue;
                JSON.parse(await readFile(file.path, 'utf8'));
                kept.push(file);
            }
            catch { /* Retry only missing or invalid downloads, never the paid task. */ }
        }
        downloaded = await downloadJsonAssets(urls.filter(url => !kept.some(f => f.url === url)), job.output_dir);
        downloaded.files.unshift(...kept);
        downloaded.files.sort((a, b) => urls.indexOf(a.url) - urls.indexOf(b.url));
    }
    else {
        await mkdir(job.output_dir, { recursive: true });
        const path = join(job.output_dir, `transcription-${job.local_id}.json`);
        const body = JSON.stringify(data ?? {}, null, 2) + '\n';
        await writePrivateText(path, body);
        downloaded = {
            files: [{ url: `task://${job.submission.task.task_id}/results`, path, bytes: Buffer.byteLength(body), mime_type: 'application/json' }],
            failed: [],
        };
    }
    job.files = downloaded.files;
    job.failed = downloaded.failed;
    const texts = [];
    for (const file of job.files)
        texts.push(transcriptText(JSON.parse(await readFile(file.path, 'utf8'))));
    job.text = texts.filter(Boolean).join('\n');
    await save(record, job, cfg);
}
async function finishResult(job, record, cfg) {
    attachProducedEntities(job);
    if (ELEVEN_VOICE_MODELS.has(job.model))
        await finishVoiceResult(job, record, cfg);
    else if (job.media === 'audio' && STRUCTURED_AUDIO_MODELS.has(job.model))
        await finishStructuredAudio(job, record, cfg);
    else
        await finishDownload(job, record, cfg);
}
async function queryAndDeliver(client, cfg, job, record, waitSeconds) {
    if (job.submission.state !== 'known')
        return result(job, record);
    const id = job.submission.task.task_id;
    delete job.last_error;
    try {
        const task = waitSeconds > 0
            ? await client.pollTask(id, waitSeconds, async (update) => {
                job.submission = { state: 'known', task: sanitized(update, [cfg.apiKey]) };
                await save(record, job, cfg);
            })
            : await client.getTask(id);
        job.submission = { state: 'known', task: sanitized(task, [cfg.apiKey]) };
        delete job.failure;
        if (!job.model && task.model)
            job.model = task.model;
        await save(record, job, cfg);
    }
    catch (error) {
        if (error instanceof TaskPersistenceError)
            throw error;
        if (error instanceof PollBudgetExceededError) {
            if (error.lastTask)
                job.submission = { state: 'known', task: sanitized(error.lastTask, [cfg.apiKey]) };
            await save(record, job, cfg);
            return { ...result(job, record, 'waiting'), wait_result: 'budget_exhausted' };
        }
        job.last_error = cleanError(error, cfg);
        job.failure = failureInfo(error, cfg);
        try {
            await save(record, job, cfg);
        }
        catch { /* Preserve task ID even if write fails. */ }
        return result(job, record, 'query_failed');
    }
    if (job.submission.task.status === 'SUCCESS') {
        try {
            await finishResult(job, record, cfg);
        }
        catch (error) {
            if (error instanceof TaskPersistenceError)
                throw error;
            job.last_error = cleanError(error, cfg);
            try {
                await save(record, job, cfg);
            }
            catch { /* Keep task visible. */ }
            return result(job, record, 'download_failed');
        }
    }
    return result(job, record);
}
function extensionForMime(mime, media) {
    const clean = mime.split(';')[0].trim().toLowerCase();
    const map = {
        'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
        'image/svg+xml': '.svg', 'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/flac': '.flac',
        'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'video/mp4': '.mp4', 'video/webm': '.webm',
    };
    return map[clean] ?? (media === 'image' ? '.png' : media === 'audio' ? '.mp3' : '.mp4');
}
async function writeBase64PrivateMedia(dir, prefix, base64Data, mimeType, media) {
    await mkdir(dir, { recursive: true });
    const bytes = Buffer.from(base64Data, 'base64');
    if (!bytes.length)
        throw new Error('Inline base64 media payload is empty.');
    const ext = extensionForMime(mimeType, media);
    const path = join(dir, `${prefix}-${randomUUID()}${ext}`);
    const part = join(dir, `.${prefix}-${randomUUID()}.part`);
    await createPrivateFile(part);
    try {
        await writeFile(part, bytes);
        const validated = await validateLocalMedia(part, media);
        for (let attempt = 0;; attempt++) {
            try {
                await rename(part, path);
                break;
            }
            catch (error) {
                const code = error.code || '';
                if (process.platform === 'win32' && attempt < 5 && ['EPERM', 'EACCES', 'EBUSY'].includes(code)) {
                    await delay(20 * (attempt + 1));
                    continue;
                }
                throw error;
            }
        }
        return { ...validated, path };
    }
    catch (error) {
        await unlink(part).catch(() => { });
        throw error;
    }
}
/**
 * Protocol 3: `gemini-native` (`POST /v1beta/models/{model}:generateContent`).
 * Supports Gemini 3 image models AND Lyria 3 music.
 * Strictly filters out `part.thought === true` (both thought text and temporary thought images).
 */
export async function executeGeminiNative(cfg, options) {
    if (!Array.isArray(options.body.contents) || !options.body.contents.length) {
        throw new Error('Gemini 原生请求必须包含非空 contents 数组。');
    }
    assertOutsideInstallation(options.outputDir);
    await checkMediaTools();
    const kind = options.media === 'audio' ? 'aihub-native-music' : 'aihub-gemini-native';
    const fileName = options.media === 'audio' ? 'native-music.json' : 'gemini-native.json';
    const parent = await findTaskInfo(options.outputDir);
    const record = parent
        ? join(resolve(options.outputDir), fileName)
        : (await createTask(options.outputDir, cfg.skill, kind, fileName, [cfg.apiKey])).record;
    await bindDiagnosticRecord(cfg, record, { model: options.model, parameters: options.body, original_request: null });
    const saveStatus = (status, error) => writePrivateRecord(record, sanitized({
        schema_version: 1, kind, protocol: 'gemini-native', media: options.media, model: options.model,
        status, files: [], updated_at: new Date().toISOString(),
        ...(error ? { error: cleanError(error, cfg), failure: failureInfo(error, cfg) } : {}),
    }, [cfg.apiKey]));
    await saveStatus('not_submitted');
    let submitted = false;
    let received = false;
    try {
        await options.onSubmit?.();
        await saveStatus('submission_unknown');
        submitted = true;
        const response = await new AihubmaxClient(cfg).generateGeminiNative(options.model, options.body);
        received = true;
        const allParts = response.candidates?.flatMap(candidate => candidate.content?.parts ?? []) ?? [];
        // Spec 2.2.3: explicitly skip every part with `part.thought === true` (thought text and thought images).
        const finalParts = allParts.filter(part => part.thought !== true);
        const dir = await outputDirectory(record, join(dirname(record), 'files'));
        const files = [];
        const texts = [];
        for (const part of finalParts) {
            if (part.inlineData?.data) {
                const mime = part.inlineData.mimeType ?? (options.media === 'image' ? 'image/png' : 'audio/mpeg');
                const savedFile = await writeBase64PrivateMedia(dir, options.media === 'audio' ? 'lyria' : 'gemini', part.inlineData.data, mime, options.media);
                files.push(savedFile);
            }
            else if (typeof part.text === 'string' && part.text.trim()) {
                texts.push(part.text.trim());
            }
        }
        if (!files.length) {
            throw new Error(`Gemini 原生响应（${options.model}）过滤思考分片后没有可用的 ${options.media} inlineData 产物。`);
        }
        const text = texts.length ? texts.join('\n\n') : undefined;
        const delivered = {
            schema_version: 1,
            kind,
            protocol: 'gemini-native',
            status: 'delivered',
            record,
            media: options.media,
            model: options.model,
            files,
            ...(response.usageMetadata ? { usage: response.usageMetadata } : {}),
            ...(text ? { text } : {}),
            updated_at: new Date().toISOString(),
        };
        try {
            await writePrivateRecord(record, sanitized(delivered, [cfg.apiKey]));
            await touchTask(record);
        }
        catch {
            return { ...delivered, metadata_warning: 'Media was saved, but its record needs local repair. Do not regenerate.' };
        }
        return delivered;
    }
    catch (error) {
        const status = !submitted || (error instanceof ApiError && !error.ambiguous) ? 'not_submitted' : received ? 'failed' : 'submission_unknown';
        await saveStatus(status, error).catch(() => { });
        await touchTask(record);
        if (!submitted)
            throw error;
        return {
            schema_version: 1,
            kind,
            protocol: 'gemini-native',
            status,
            record,
            media: options.media,
            model: options.model,
            files: [],
            error: cleanError(error, cfg),
            failure: failureInfo(error, cfg),
        };
    }
}
/**
 * Protocol 4: `openai-image` (`POST /v1/images/generations` or `/v1/images/edits`).
 */
export async function executeOpenAIImage(cfg, options) {
    assertOutsideInstallation(options.outputDir);
    await checkMediaTools();
    const endpoint = options.params.image !== undefined || options.params.mask !== undefined || Array.isArray(options.params.image_urls)
        ? '/v1/images/edits'
        : '/v1/images/generations';
    const parent = await findTaskInfo(options.outputDir);
    const record = parent
        ? join(resolve(options.outputDir), 'openai-image.json')
        : (await createTask(options.outputDir, cfg.skill, 'aihub-openai-image', 'openai-image.json', [cfg.apiKey])).record;
    await bindDiagnosticRecord(cfg, record, { model: options.model, parameters: options.params, original_request: null });
    const saveStatus = (status, error) => writePrivateRecord(record, sanitized({
        schema_version: 1, kind: 'aihub-openai-image', protocol: 'openai-image', media: 'image', model: options.model,
        status, files: [], updated_at: new Date().toISOString(),
        ...(error ? { error: cleanError(error, cfg), failure: failureInfo(error, cfg) } : {}),
    }, [cfg.apiKey]));
    await saveStatus('not_submitted');
    let submitted = false;
    let received = false;
    try {
        await options.onSubmit?.();
        await saveStatus('submission_unknown');
        submitted = true;
        const response = await new AihubmaxClient(cfg).generateOpenAIImage(endpoint, { ...options.params, model: options.model });
        received = true;
        const dir = await outputDirectory(record, join(dirname(record), 'files'));
        const urls = response.data.map(item => item.url).filter((u) => isHttpUrl(u));
        const files = [];
        const failed = [];
        if (urls.length) {
            const downloaded = await downloadAssets(urls, dir, 'image');
            files.push(...downloaded.files);
            failed.push(...downloaded.failed);
        }
        for (const item of response.data) {
            if (typeof item.b64_json === 'string' && item.b64_json.trim()) {
                const mime = options.params.output_format === 'webp' ? 'image/webp'
                    : options.params.output_format === 'jpeg' ? 'image/jpeg'
                        : 'image/png';
                files.push(await writeBase64PrivateMedia(dir, 'openai-image', item.b64_json, mime, 'image'));
            }
        }
        if (!files.length)
            throw new Error('OpenAI Image 响应未产生可校验的本地图片文件。');
        const delivered = {
            schema_version: 1,
            kind: 'aihub-openai-image',
            protocol: 'openai-image',
            status: failed.length ? 'partial' : 'delivered',
            record,
            media: 'image',
            model: options.model,
            files,
            failed,
            ...(response.usage ? { usage: response.usage } : {}),
            updated_at: new Date().toISOString(),
        };
        await writePrivateRecord(record, sanitized(delivered, [cfg.apiKey]));
        await touchTask(record);
        return delivered;
    }
    catch (error) {
        const status = !submitted || (error instanceof ApiError && !error.ambiguous) ? 'not_submitted' : received ? 'failed' : 'submission_unknown';
        await saveStatus(status, error).catch(() => { });
        await touchTask(record);
        if (!submitted)
            throw error;
        return {
            schema_version: 1,
            kind: 'aihub-openai-image',
            protocol: 'openai-image',
            status,
            record,
            media: 'image',
            model: options.model,
            files: [],
            error: cleanError(error, cfg),
            failure: failureInfo(error, cfg),
        };
    }
}
export async function generate(cfg, options) {
    if (options.model === VOICE_CREATE_MODEL) {
        throw new Error('Use voice-create with a completed Design record and explicit user selection after all candidate auditions. Direct Create generation is disabled.');
    }
    return generateJob(cfg, options);
}
async function generateJob(cfg, options) {
    const params = options.parametersResolved
        ? options.params
        : speechParameters(options.model, options.params, cfg.speech?.defaultVoiceId, cfg.elevenlabs?.defaultVoiceId);
    const validated = await validateGeneration(options.media, options.model, params);
    const protocol = options.protocol ?? validated.protocol;
    if (protocol === 'gemini-native') {
        return executeGeminiNative(cfg, { media: options.media, model: options.model, body: params, outputDir: options.outputDir, onSubmit: options.onSubmit });
    }
    if (protocol === 'openai-image') {
        return executeOpenAIImage(cfg, { model: options.model, params, outputDir: options.outputDir, onSubmit: options.onSubmit });
    }
    const inputParams = isSunoModel(options.model)
        ? sunoParameters(options.model, params)
        : ELEVEN_ALL_V3_MODELS.has(options.model)
            ? elevenAudioParameters(options.model, params)
            : params;
    // Never duplicate `model` inside V3 `input`.
    const cleanInput = { ...inputParams };
    delete cleanInput.model;
    assertOutsideInstallation(options.outputDir);
    if (options.model !== VOICE_CREATE_MODEL)
        await checkMediaTools();
    const { job, record } = await newJob(cfg, options.media, options.model, options.outputDir, 'v3-async-task');
    await bindDiagnosticRecord(cfg, record, { model: options.model, parameters: cleanInput, original_request: null });
    const client = new AihubmaxClient(cfg);
    job.submission = { state: 'not_submitted', error: 'Model availability has not been verified. No generation was submitted.' };
    await save(record, job, cfg);
    try {
        const live = await client.listLiveModels();
        let allowed = generationModelAvailable(live, options.model, cleanInput);
        let pricingEntry;
        let pricingLoaded = false;
        if (!allowed) {
            try {
                const pricing = await client.getPricing();
                pricingLoaded = true;
                pricingEntry = pricing.models.get(options.model);
                allowed = canAttemptModelExecution(live, pricing, options.model, cleanInput);
            }
            catch { /* Offline or legacy mocks without /api/pricing fall back to /v1/models check. */ }
        }
        if (!allowed) {
            const keyCtx = { keySource: cfg.sources.AIHUB_API_KEY, maskedKey: maskApiKey(cfg.apiKey) };
            const diag = pricingLoaded ? diagnoseUnavailableModel(options.model, pricingEntry, live, keyCtx) : undefined;
            const detail = diag
                ? `${diag.reason} ${diag.next_step}`
                : buildUnavailableGroupGuidance(options.model, keyCtx);
            throw new Error(`${detail} 本次未提交生成请求。`);
        }
    }
    catch (error) {
        job.submission = { state: 'not_submitted', error: cleanError(error, cfg) };
        await save(record, job, cfg);
        throw error;
    }
    job.submission = { state: 'submitting' };
    await save(record, job, cfg);
    await options.onRecord?.(record);
    process.stderr.write(`AIhub task record: ${record}\n`);
    return withJobLock(record, async () => {
        try {
            const task = await client.submitV3Task(options.model, cleanInput, {
                ...(options.notifyHook ? { notify_hook: options.notifyHook } : {}),
            });
            job.submission = { state: 'known', task: sanitized(task, [cfg.apiKey]) };
            await save(record, job, cfg);
        }
        catch (error) {
            if (error instanceof TaskPersistenceError)
                throw error;
            if (job.submission.state === 'known') {
                job.last_error = `Task accepted, but saving its ID failed: ${cleanError(error, cfg)}. Keep this task_id and use task to recover.`;
                return result(job, record, 'query_failed');
            }
            job.failure = failureInfo(error, cfg);
            job.submission = { state: error instanceof ApiError && !error.ambiguous ? 'not_submitted' : 'submission_unknown', error: cleanError(error, cfg) };
            try {
                await save(record, job, cfg);
            }
            catch { /* Still return submission outcome. */ }
            return result(job, record);
        }
        // Spec 2.2.1: synchronous SUCCESS on submit finishes immediately without polling.
        if (job.submission.task.status === 'SUCCESS' || job.submission.task.status === 'FAILURE') {
            if (job.submission.task.status === 'SUCCESS') {
                try {
                    await finishResult(job, record, cfg);
                }
                catch (error) {
                    if (error instanceof TaskPersistenceError)
                        throw error;
                    job.last_error = cleanError(error, cfg);
                    return result(job, record, 'download_failed');
                }
            }
            return result(job, record);
        }
        if (!options.waitSeconds)
            return result(job, record, 'submitted');
        return queryAndDeliver(client, cfg, job, record, options.waitSeconds);
    });
}
async function registerVoiceCreateTask(designRecord, taskRecord, cfg, res) {
    try {
        const infoPath = await findTaskInfo(designRecord);
        if (!infoPath)
            return;
        const path = relative(dirname(infoPath), taskRecord).split(sep).join('/');
        await updateTaskInfo(infoPath, async (info) => {
            let exists = false;
            for (const entry of info.records) {
                if (await sameRealPath(resolve(dirname(infoPath), entry.path), taskRecord)) {
                    exists = true;
                    break;
                }
            }
            if (!exists) {
                info.records.push({ path, kind: 'aihub-job', purpose: 'primary' });
            }
            const completed = res?.status === 'delivered' && typeof res.voice_id === 'string' && res.voice_id.trim();
            info.delivery = {
                status: completed ? 'completed' : 'partial',
                at: new Date().toISOString(),
                reason: completed ? '已创建用户选中的音色，请自行妥善保存 voice_id。'
                    : res?.status === 'remote_failed' ? '候选已交付；音色创建失败，尚未获得可合成的 voice_id。请由 Agent 核对原任务。'
                        : '候选已交付；音色创建结果尚未确认。请由 Agent 继续原任务，勿重复创建。',
            };
        });
    }
    catch (error) {
        process.stderr.write(`Create task metadata update failed; recover the saved task, do not resubmit: ${cleanError(error, cfg)}\n`);
    }
}
/** One local Create attempt per Design; subsequent calls recover that exact attempt. */
export async function createVoice(cfg, designRecord, selection, waitSeconds) {
    const source = resolve(designRecord);
    assertOutsideInstallation(source);
    const record = join(dirname(source), 'voice-create.json');
    return withJobLock(record, async () => {
        const job = await readJob(source);
        let state;
        try {
            state = JSON.parse(await readFile(record, 'utf8'));
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
        const binding = await designBinding(cfg, job, !state);
        const saveState = () => writePrivateRecord(record, sanitized(state, [cfg.apiKey]));
        const present = () => ({
            ...(state?.result ?? { status: 'submission_unknown', error: 'Create was prepared but its submission outcome is unknown. Reconcile the original task; never submit another Create.' }),
            creation_record: record,
            design_record: source,
            ...(state?.selection.generated_voice_id ? { selected_generated_voice_id: state.selection.generated_voice_id } : {}),
            ...(state?.selection.preview_index !== undefined ? { selected_preview_index: state.selection.preview_index } : {}),
        });
        if (state) {
            if (state.schema_version !== 1 || state.kind !== 'aihub-voice-create' || !(await sameRealPath(state.design_record, source)) || state.design_fingerprint !== binding.fingerprint) {
                throw new Error('Create recovery does not match this Design result. Preserve the original records.');
            }
            const parsed = selectionParams(state.selection, binding.design, binding.taskId);
            if (JSON.stringify(parsed.params) !== JSON.stringify(state.params))
                throw new Error('Saved Create parameters no longer match the user selection.');
            if (selection && JSON.stringify(selectionParams(selection, binding.design, binding.taskId).params) !== JSON.stringify(state.params)) {
                throw new Error('A Create attempt already exists for another selection. Recover that attempt; do not create all candidates.');
            }
            if (state.task_record) {
                if (!isAbsolute(state.task_record) || !(await isRealSubpath(dirname(source), state.task_record))) {
                    throw new Error('Create task record must remain inside its Design task.');
                }
                const child = await readJob(state.task_record);
                if (child.model !== VOICE_CREATE_MODEL)
                    throw new Error('Create recovery refers to another model.');
                await registerVoiceCreateTask(source, state.task_record, cfg);
                state.result = await resume(cfg, state.task_record, waitSeconds);
                await saveState();
                await registerVoiceCreateTask(source, state.task_record, cfg, state.result);
            }
            return present();
        }
        if (!selection)
            throw new Error('First Create requires --selection-file with the explicit user choice and all auditioned candidate IDs/indices.');
        const parsed = selectionParams(selection, binding.design, binding.taskId);
        await validateGeneration('audio', VOICE_CREATE_MODEL, parsed.params);
        state = {
            schema_version: 1,
            kind: 'aihub-voice-create',
            design_record: source,
            design_fingerprint: binding.fingerprint,
            selection: parsed.selection,
            params: parsed.params,
        };
        await saveState();
        try {
            state.result = await generateJob(cfg, {
                media: 'audio',
                model: VOICE_CREATE_MODEL,
                params: parsed.params,
                outputDir: dirname(source),
                waitSeconds,
                onRecord: async (path) => { state.task_record = path; await saveState(); await registerVoiceCreateTask(source, path, cfg); },
            });
        }
        catch (error) {
            if (error instanceof TaskPersistenceError) {
                state.task_record = error.record;
                state.result = error.output();
            }
            else
                state.result = { status: state.task_record ? 'submission_unknown' : 'not_submitted', error: cleanError(error, cfg) };
        }
        await saveState();
        if (state.task_record)
            await registerVoiceCreateTask(source, state.task_record, cfg, state.result);
        return present();
    });
}
export async function resume(cfg, recordInput, waitSeconds) {
    const record = resolve(recordInput);
    assertOutsideInstallation(record);
    return withJobLock(record, async () => {
        const job = await readJob(record);
        if (job.service_url !== cfg.baseUrl) {
            throw new Error('This record belongs to another service. AIhub Studio uses a fixed service address; continue this task with its original service client.');
        }
        if (job.skill !== cfg.skill || job.credential_id !== credentialId(cfg.apiKey)) {
            throw new Error('This record belongs to a different Skill or key. Restore its original configuration; to query with a deliberately changed key, use task with the known task ID.');
        }
        await participate(record, [cfg.apiKey]);
        await bindDiagnosticRecord(cfg, record);
        if (job.submission.state !== 'known')
            return result(job, record);
        // If already locally updated to SUCCESS (e.g., via batch POST /v3/task/fetch), finish downloads directly.
        if (job.submission.task.status === 'SUCCESS') {
            try {
                await finishResult(job, record, cfg);
            }
            catch (error) {
                if (error instanceof TaskPersistenceError)
                    throw error;
                job.last_error = cleanError(error, cfg);
                try {
                    await save(record, job, cfg);
                }
                catch { /* Keep task visible. */ }
                return result(job, record, 'download_failed');
            }
            return result(job, record);
        }
        if (job.submission.task.status === 'FAILURE')
            return result(job, record);
        return queryAndDeliver(new AihubmaxClient(cfg), cfg, job, record, waitSeconds);
    });
}
export async function adoptTask(cfg, id, media, outputDir, waitSeconds) {
    assertOutsideInstallation(outputDir);
    const identity = createHash('sha256').update(`${cfg.baseUrl}\0${cfg.skill}\0${credentialId(cfg.apiKey)}\0${id}`).digest('hex');
    const links = join(resolve(outputDir), '.task-links');
    await mkdir(links, { recursive: true });
    const pointer = join(links, identity + '.json');
    return withJobLock(pointer, async () => {
        let record;
        const contents = await readFile(pointer, 'utf8').catch(error => {
            if (error.code === 'ENOENT')
                return undefined;
            throw error;
        });
        if (contents !== undefined) {
            const saved = JSON.parse(contents);
            if (saved.identity !== identity || typeof saved.record !== 'string')
                throw new Error('Invalid adoption pointer.');
            record = resolve(saved.record);
            assertOutsideInstallation(record);
            if (!(await isRealSubpath(resolve(outputDir), dirname(record), true))) {
                throw new Error('Adoption pointer is outside its output directory.');
            }
            const metadata = await findTaskInfo(dirname(record));
            if (!metadata)
                throw new Error('Adopted task metadata is missing; repair locally before querying again.');
            const info = await readTaskInfo(metadata);
            if (info.task_id !== saved.task_id || info.skill !== cfg.skill || !(await sameRealPath(info.project_root, process.cwd()))) {
                throw new Error('Adoption pointer task binding is invalid.');
            }
            if (await stat(record).then(s => s.isFile()).catch(() => false)) {
                const job = await readJob(record);
                if (job.submission.state !== 'known' || job.submission.task.task_id !== id || job.media !== media) {
                    throw new Error('Adoption pointer refers to another remote task.');
                }
                return resume(cfg, record, waitSeconds);
            }
        }
        else {
            record = (await findTaskInfo(outputDir)) ? recordPath(outputDir, `task-${identity}`)
                : (await createTask(outputDir, cfg.skill, 'aihub-job', 'task.json', [cfg.apiKey])).record;
            const metadata = await findTaskInfo(dirname(record));
            if (!metadata)
                throw new Error('Adoption task metadata is missing.');
            await writePrivateRecord(pointer, { identity, record, task_id: (await readTaskInfo(metadata)).task_id });
        }
        const { job } = await newJob(cfg, media, '', outputDir, 'v3-async-task', record);
        await bindDiagnosticRecord(cfg, record, { task_id: id, original_request: null });
        const client = new AihubmaxClient(cfg);
        let task;
        try {
            task = await client.getTask(id);
        }
        catch (error) {
            return { schema_version: 1, status: 'query_failed', task_id: id, record, record_saved: false, error: cleanError(error, cfg), failure: failureInfo(error, cfg) };
        }
        job.model = task.model ?? '';
        job.submission = { state: 'known', task: sanitized(task, [cfg.apiKey]) };
        await save(record, job, cfg);
        return withJobLock(record, async () => {
            if (waitSeconds && task.status !== 'SUCCESS' && task.status !== 'FAILURE')
                return queryAndDeliver(client, cfg, job, record, waitSeconds);
            if (task.status === 'SUCCESS') {
                try {
                    await finishResult(job, record, cfg);
                }
                catch (error) {
                    if (error instanceof TaskPersistenceError)
                        throw error;
                    job.last_error = cleanError(error, cfg);
                    return result(job, record, 'download_failed');
                }
            }
            return result(job, record);
        });
    });
}
export async function nativeMusic(cfg, options) {
    if (options.model !== 'lyria-3-pro-preview') {
        throw new Error('Gemini 原生音乐命令只接受模型 lyria-3-pro-preview；其余音乐模型（suno/*、music_v2_5/music）请使用 run / generate。');
    }
    const generationConfig = options.body.generationConfig;
    const modalities = generationConfig && typeof generationConfig === 'object'
        ? generationConfig.responseModalities : undefined;
    if (!Array.isArray(modalities) || !modalities.includes('AUDIO')) {
        throw new Error('Gemini 原生音乐请求的 generationConfig.responseModalities 必须包含 AUDIO。');
    }
    return executeGeminiNative(cfg, { media: 'audio', model: options.model, body: options.body, outputDir: options.outputDir, onSubmit: options.onSubmit });
}
/** V3 multipart file upload (`aihub-file-upload`, <= 50 MiB). Legacy /e/v1 base64/url uploads are retired. */
export async function upload(cfg, input) {
    if (typeof input.base64 === 'string' || typeof input.file_data === 'string' || typeof input.url === 'string') {
        throw new Error('旧版 /e/v1/files/upload/base64 与 /e/v1/files/upload/url 已在 aihub-studio 8.0.0 彻底退役。请传入本地文件路径 {"path": "..."} 通过 V3 aihub-file-upload 上传（最大 50 MiB）。');
    }
    const rawPath = typeof input.path === 'string' ? input.path : typeof input.file_path === 'string' ? input.file_path : '';
    if (!rawPath.trim()) {
        throw new Error('upload input-file 必须包含非空本地路径 path（可选 file_name）。');
    }
    const fileName = typeof input.file_name === 'string' && input.file_name.trim() ? input.file_name.trim() : undefined;
    const receipt = await new AihubmaxClient(cfg).uploadFile(rawPath, { fileName });
    return { schema_version: 1, status: 'ok', protocol: 'v3-sync-multipart', file: receipt };
}
/** Sync a batch of known in-flight V3 task records using a single `POST /v3/task/fetch` call. */
export async function refreshTaskRecordsBatch(cfg, taskRecords) {
    if (taskRecords.length < 2)
        return;
    const pending = [];
    for (const recordPathItem of taskRecords) {
        try {
            const job = await readJob(recordPathItem);
            if (job.submission.state === 'known' && job.submission.task.status !== 'SUCCESS' && job.submission.task.status !== 'FAILURE') {
                pending.push({ record: recordPathItem, taskId: job.submission.task.task_id });
            }
        }
        catch { /* Individual record errors are handled during resume. */ }
    }
    if (!pending.length)
        return;
    try {
        const updates = await new AihubmaxClient(cfg).fetchTasks(pending.map(p => p.taskId));
        const byId = new Map(updates.map(task => [task.task_id, task]));
        for (const item of pending) {
            const latest = byId.get(item.taskId);
            if (!latest)
                continue;
            await withJobLock(item.record, async () => {
                const job = await readJob(item.record);
                if (job.submission.state === 'known' && job.submission.task.task_id === item.taskId &&
                    job.submission.task.status !== 'SUCCESS' && job.submission.task.status !== 'FAILURE') {
                    job.submission = { state: 'known', task: sanitized(latest, [cfg.apiKey]) };
                    if (!job.model && latest.model)
                        job.model = latest.model;
                    await writeJob(item.record, sanitized(job, [cfg.apiKey]));
                }
            });
        }
    }
    catch { /* Fall back cleanly to individual resume queries without failing the run. */ }
}
/** Pre-warm PricingIndex in non-blocking helper if needed. */
export { loadPricingIndex };
