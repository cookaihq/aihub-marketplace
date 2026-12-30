import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AihubmaxClient, ApiError } from './apiClient.js';
import { credentialId, sanitized } from './config.js';
import { downloadAssets } from './download.js';
import { FILE_UPLOAD_ENDPOINT, LEGACY_BASE64_UPLOAD_ENDPOINT, LEGACY_STREAM_UPLOAD_ENDPOINT, LEGACY_UPLOAD_MAX_BYTES, UPLOAD_TIMEOUT_MS, verifiedReceipt, } from './fileUpload.js';
import { audioContract, audioHash, checkAudioTools, prepareParts, probeAudio, remoteAudio, snapshotAudio, SOURCE_MAX_BYTES } from './audioMedia.js';
import { mergeTranscripts } from './transcript.js';
import { outputDirectory, withAuxiliaryOutputs } from './taskInfo.js';
import { assertOutsideInstallation, withJobLock, writePrivateRecord, writePrivateText } from './state.js';
import { adoptTask, failureInfo, generate, refreshTaskRecordsBatch, resume, TaskPersistenceError } from './workflow.js';
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const ACCEPTED_UPLOAD_ENDPOINTS = [FILE_UPLOAD_ENDPOINT, LEGACY_STREAM_UPLOAD_ENDPOINT, LEGACY_BASE64_UPLOAD_ENDPOINT];
const preparationHash = (v) => hash({ sources: v.sources,
    parts: v.parts.map(({ upload: _upload, result: _result, task_record: _task, ...part }) => part) });
export function assertAudioRunBinding(value, expected) {
    const { model, params, inputs } = expected;
    const contract = audioContract(model);
    // Schema 1 runs prepared by 6.5/6.6 stored the previous 20 MiB upload endpoints.
    // Accept those exact contracts for recovery while sending new files via aihub-file-upload.
    const acceptedContracts = [
        contract,
        { ...contract, upload: { endpoint: LEGACY_STREAM_UPLOAD_ENDPOINT, max_bytes: LEGACY_UPLOAD_MAX_BYTES, basis: contract.upload.basis } },
        { ...contract, upload: { endpoint: LEGACY_BASE64_UPLOAD_ENDPOINT, max_bytes: LEGACY_UPLOAD_MAX_BYTES, basis: contract.upload.basis } },
    ];
    const storedContract = hash(value.contract);
    if (value.binding !== hash({ model, params, inputs }) || value.service_url !== expected.service_url ||
        value.credential_id !== expected.credential_id || value.model !== model ||
        !acceptedContracts.some(item => storedContract === hash(item))) {
        throw new Error('Transcription model, contract, inputs or account changed; restore the saved context instead of editing an active run.');
    }
    if (value.prepared && value.preparation_hash !== preparationHash(value))
        throw new Error('Prepared source/fragment metadata changed; restore the original record.');
}
function owned(path, root) {
    const sub = relative(root, path);
    if (!isAbsolute(path) || !sub || sub === '..' || sub.startsWith(`..${sep}`) || isAbsolute(sub))
        throw new Error('Transcription recovery file is outside this run.');
}
export async function readAudioRun(path) {
    const value = JSON.parse(await readFile(path, 'utf8'));
    if (value.kind !== 'aihub-transcription' || value.schema_version !== 1 || !Array.isArray(value.parts) || !Array.isArray(value.sources))
        throw new Error('Invalid transcription record.');
    const root = dirname(dirname(path));
    for (const source of value.sources)
        owned(source.path, root);
    for (const part of value.parts) {
        owned(part.path, root);
        if (part.task_record)
            owned(part.task_record, dirname(path));
    }
    return value;
}
async function verifyUploadedBytes(url, part) {
    let response;
    try {
        response = await fetch(url, {
            redirect: 'error', signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
            headers: { 'Accept-Encoding': 'identity' },
        });
    }
    catch {
        throw new Error('Could not read the uploaded fragment URL. Verify the receipt is still available.');
    }
    if (response.status !== 200 || !response.body) {
        await response.body?.cancel().catch(() => { });
        throw new Error(`Uploaded fragment is unavailable (HTTP ${response.status}).`);
    }
    const stream = response.body.getReader();
    const digest = createHash('sha256');
    let bytes = 0;
    try {
        for (;;) {
            const chunk = await stream.read();
            if (chunk.done)
                break;
            bytes += chunk.value.byteLength;
            if (bytes > part.bytes)
                break;
            digest.update(chunk.value);
        }
    }
    catch {
        throw new Error('The uploaded fragment could not be read in full.');
    }
    finally {
        await stream.cancel().catch(() => { });
    }
    if (bytes !== part.bytes || digest.digest('hex') !== part.sha256) {
        throw new Error('Uploaded bytes or SHA-256 do not match the saved fragment.');
    }
}
async function verifySavedFragment(part, record) {
    owned(await realpath(part.path), await realpath(dirname(dirname(record))));
    const info = await stat(part.path);
    if (!info.isFile() || info.size !== part.bytes || await audioHash(part.path) !== part.sha256) {
        throw new Error('Prepared audio changed. Restore the saved fragment before recovering the upload.');
    }
}
export async function recoverAudioUpload(cfg, record, runId, binding, recovery, previousRejection) {
    return withJobLock(record, async () => {
        const value = await readAudioRun(record);
        assertAudioRunBinding(value, binding);
        const part = value.parts.find(fragment => fragment.result?.status !== 'delivered');
        if (!value.prepared || (previousRejection && value.status !== 'upload_rejected') || !part?.upload || part.task_record || part.result) {
            throw new Error('Recovery requires the current saved fragment before any transcription submission for it.');
        }
        const upload = part.upload;
        const save = () => writePrivateRecord(record, sanitized(value, [cfg.apiKey]));
        if ('retryFragment' in recovery) {
            const failure = upload.result?.failure;
            if (part.index !== recovery.retryFragment || !['rejected', 'retry_ready'].includes(upload.state) || failure?.http_status === 408) {
                throw new Error('Only the current definitely rejected fragment can be selected for retry.');
            }
            if (upload.retry_not_before !== undefined && Date.now() < upload.retry_not_before) {
                throw new Error(`The upload service requires waiting until ${new Date(upload.retry_not_before).toISOString()} before retrying.`);
            }
            await verifySavedFragment(part, record);
            if (upload.state !== 'retry_ready') {
                upload.state = 'retry_ready';
                await save();
            }
            return part.index;
        }
        const evidence = recovery.receipt;
        if (evidence.run_id !== runId || evidence.credential_id !== value.credential_id ||
            evidence.service_url !== value.service_url || evidence.upload_http_status !== 200 ||
            !ACCEPTED_UPLOAD_ENDPOINTS.some(endpoint => endpoint === evidence.endpoint) ||
            typeof evidence.file !== 'string' || !evidence.file) {
            throw new Error('The upload receipt does not match this prepared run, service or original credential.');
        }
        if (relative(part.path, resolve(evidence.file)) !== '' || part.bytes !== evidence.bytes || part.sha256 !== evidence.sha256) {
            throw new Error('The receipt must match the bytes and SHA-256 of the current saved fragment.');
        }
        const receipt = verifiedReceipt(evidence.receipt, part.bytes);
        if (!receipt)
            throw new Error('The upload receipt is missing a valid file ID, URL, filename, size or creation time.');
        const repeated = upload.state === 'known' && upload.recovered_at && upload.url === receipt.url && upload.result?.id === receipt.id;
        if (!['unknown', 'uploading', 'rejected', 'retry_ready'].includes(upload.state) && !repeated) {
            throw new Error('The current fragment has no rejected or uncertain upload to recover with a receipt.');
        }
        await verifySavedFragment(part, record);
        await verifyUploadedBytes(receipt.url, part);
        if (!repeated) {
            part.upload = { state: 'known', url: receipt.url, result: { ...receipt }, recovered_at: new Date().toISOString() };
            await save();
        }
        return part.index;
    });
}
async function sourceSnapshots(inputs, directory) {
    const record = join(directory, 'sources.json');
    const binding = hash(inputs);
    let sources = [];
    try {
        const saved = JSON.parse(await readFile(record, 'utf8'));
        if (saved.binding !== binding || !Array.isArray(saved.sources))
            throw new Error('Source snapshot manifest does not match this request.');
        sources = saved.sources;
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    for (const s of sources) {
        owned(s.path, directory);
        if (await audioHash(s.path) !== s.sha256)
            throw new Error('Saved source audio has changed. Restore the original snapshot before continuing.');
    }
    for (let i = sources.length; i < inputs.length; i++) {
        const input = inputs[i];
        let info;
        if (remoteAudio(input)) {
            const downloaded = await downloadAssets([input], join(directory, `remote-${i + 1}`), 'audio', SOURCE_MAX_BYTES, { allowVideoContainer: true });
            if (!downloaded.files.length || downloaded.failed.length)
                throw new Error(downloaded.failed[0]?.error ?? 'Source audio could not be downloaded for measurements.');
            info = await probeAudio(downloaded.files[0].path);
        }
        else
            info = await snapshotAudio(input, directory, i);
        const previous = sources.at(-1);
        sources.push({ ...info, original: input, global_start: previous ? previous.global_start + previous.duration : 0 });
        await writePrivateRecord(record, { binding, sources });
    }
    return sources;
}
function present(value, record, detail) {
    return { ...detail, status: value.status, model: value.model, transcription_record: record,
        sources: value.sources, fragments: value.parts.map(p => ({ index: p.index, source_index: p.source_index, path: p.path,
            start: p.start, end: p.end, core_start: p.core_start, core_end: p.core_end, boundary: p.boundary, bytes: p.bytes, duration: p.duration,
            upload_state: p.upload?.state, task_record: p.task_record, task_id: p.result?.task_id, status: p.result?.status ?? 'prepared' })),
        files: value.status === 'delivered' ? value.files : value.parts.flatMap(p => p.result?.files ?? []),
        ...(value.warnings ? { warnings: value.warnings } : {}) };
}
export async function runTranscription(cfg, options) {
    const record = join(resolve(options.outputDir), 'transcription.json');
    assertOutsideInstallation(record);
    await mkdir(options.outputDir, { recursive: true });
    const contract = audioContract(options.model); // Each actual candidate gets its own contract and fresh capacity checks.
    const binding = hash({ model: options.model, params: options.params, inputs: options.inputs });
    return withJobLock(record, async () => {
        let value;
        try {
            value = await readAudioRun(record);
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
            value = { schema_version: 1, kind: 'aihub-transcription', model: options.model, binding, service_url: cfg.baseUrl,
                credential_id: credentialId(cfg.apiKey), contract, sources: [], parts: [], prepared: false, status: 'preparing', files: [] };
            await writePrivateRecord(record, value);
        }
        assertAudioRunBinding(value, { ...options, service_url: cfg.baseUrl, credential_id: credentialId(cfg.apiKey) });
        await options.onRecord(record);
        const save = () => writePrivateRecord(record, sanitized(value, [cfg.apiKey]));
        const finish = async (status, detail) => { value.status = status; await save(); return present(value, record, detail); };
        const deadline = Date.now() + options.waitSeconds * 1000;
        const remaining = () => Math.max(0, Math.floor((deadline - Date.now()) / 1000));
        try {
            await checkAudioTools();
            if (!value.prepared) {
                value.sources = await sourceSnapshots(options.inputs, join(dirname(options.outputDir), 'audio-sources'));
                value.parts = [];
                for (const [i, source] of value.sources.entries()) {
                    const channels = options.params.channel_id;
                    if (channels !== undefined && channels !== null && (!Array.isArray(channels) || !channels.length || channels.some(c => !Number.isInteger(c) || c < 0 || c >= source.channels))) {
                        throw new Error('channel_id must select existing channels without changing their numbering.');
                    }
                    const parts = await prepareParts(source, i, contract, join(options.outputDir, `source-${i + 1}`), remoteAudio(source.original));
                    for (const part of parts)
                        value.parts.push({ ...part, index: value.parts.length });
                }
                value.prepared = true;
                value.preparation_hash = preparationHash(value);
                await save();
                if (options.waitSeconds > 0 && Date.now() >= deadline)
                    return finish('waiting');
            }
        }
        catch (error) {
            return finish('preprocessing_failed', { error: error.message });
        }
        if (value.status === 'delivered')
            return present(value, record);
        // Batch-refresh multiple in-flight V3 fragment tasks via POST /v3/task/fetch to cut round-trips.
        const activeTaskRecords = value.parts
            .filter(p => p.result?.status !== 'delivered' && typeof p.task_record === 'string')
            .map(p => p.task_record);
        if (activeTaskRecords.length >= 2) {
            await refreshTaskRecordsBatch(cfg, activeTaskRecords);
        }
        for (const part of value.parts) {
            if (part.result?.status === 'delivered') {
                try {
                    for (const file of part.result.files) {
                        if ((await stat(file.path)).size !== file.bytes)
                            throw new Error('Changed result');
                        JSON.parse(await readFile(file.path, 'utf8'));
                    }
                    continue;
                }
                catch { /* Recover the same accepted task when a local result went missing. */ }
            }
            try {
                if (part.result?.status === 'persistence_failed' && typeof part.result.task_id === 'string') {
                    const previousTaskId = part.result.task_id;
                    const adopted = await withAuxiliaryOutputs(() => adoptTask(cfg, previousTaskId, 'audio', join(options.outputDir, `task-${part.index + 1}`), remaining()));
                    if (adopted.status === 'query_failed' && adopted.record_saved === false) {
                        part.result = {
                            ...adopted,
                            status: 'persistence_failed',
                            task_id: previousTaskId,
                            last_query_error: adopted.error,
                        };
                    }
                    else {
                        part.result = adopted;
                        if (typeof adopted.record === 'string' && adopted.record_saved !== false && await stat(adopted.record).then(s => s.isFile()).catch(() => false)) {
                            part.task_record = adopted.record;
                        }
                    }
                }
                else if (part.task_record)
                    part.result = await withAuxiliaryOutputs(() => resume(cfg, part.task_record, remaining()));
                else {
                    await verifySavedFragment(part, record);
                    if (part.upload && part.upload.state !== 'known' && part.upload.state !== 'retry_ready') {
                        return finish(part.upload.state === 'rejected' ? 'upload_rejected' : 'upload_unknown', { ...part.upload.result, fragment_index: part.index });
                    }
                    if (!part.upload || part.upload.state === 'retry_ready') {
                        const source = value.sources[part.source_index];
                        if (part.boundary === 'whole' && remoteAudio(source.original))
                            part.upload = { state: 'known', url: source.original };
                        else {
                            // Persist intent before a non-idempotent upload. A crash/malformed response must not replay it.
                            part.upload = { state: 'uploading' };
                            await save();
                            try {
                                const uploaded = await new AihubmaxClient(cfg).uploadFile(part.path, { expectedBytes: part.bytes });
                                part.upload = { state: 'known', url: uploaded.url, result: { ...uploaded } };
                            }
                            catch (error) {
                                const unknown = !(error instanceof ApiError) || error.ambiguous || error.status === 408;
                                part.upload = { state: unknown ? 'unknown' : 'rejected',
                                    result: { error: error.message, failure: { ...failureInfo(error, cfg), ambiguous: unknown } },
                                    ...(!unknown && error.retryNotBefore !== undefined ? { retry_not_before: error.retryNotBefore } : {}) };
                                return finish(unknown ? 'upload_unknown' : 'upload_rejected', { ...part.upload.result, fragment_index: part.index });
                            }
                        }
                        await save();
                    }
                    part.result = await withAuxiliaryOutputs(() => generate(cfg, { media: 'audio', model: options.model, params: { ...options.params, file_urls: [part.upload.url] },
                        outputDir: join(options.outputDir, `task-${part.index + 1}`), waitSeconds: remaining(),
                        onRecord: async (path) => { part.task_record = path; await save(); await options.onSubmit(); } }));
                }
            }
            catch (error) {
                if (error instanceof TaskPersistenceError)
                    part.result = error.output();
                else
                    return finish(part.task_record ? 'recovery_failed' : 'preprocessing_failed', {
                        error: error.message,
                        ...(error instanceof ApiError ? { failure: failureInfo(error, cfg) } : {}),
                    });
            }
            await save();
            if (typeof part.result.model === 'string' && part.result.model.length > 0 && part.result.model !== options.model)
                return finish('merge_failed', { error: 'The remote task reported a different model; its result and task ID were retained without resubmission.' });
            if (part.result.status !== 'delivered') {
                const terminal = ['remote_failed', 'not_submitted'].includes(String(part.result.status));
                const alreadyDelivered = value.parts.some(p => p !== part && p.result?.status === 'delivered');
                // Never pay again for successful fragments by replacing an entire partially completed attempt.
                return finish(terminal && alreadyDelivered ? 'transcription_failed' : String(part.result.status), part.result);
            }
            if (Date.now() >= deadline && value.parts.some(p => p.result?.status !== 'delivered'))
                return finish('waiting');
        }
        try {
            const pieces = [];
            for (const part of value.parts) {
                const files = part.result.files;
                const results = [];
                for (const file of files)
                    results.push(JSON.parse(await readFile(file.path, 'utf8')));
                pieces.push({ part, global_start: value.sources[part.source_index].global_start, results });
            }
            const merged = mergeTranscripts(pieces);
            const directory = await outputDirectory(record, join(options.outputDir, 'merged'));
            await mkdir(directory, { recursive: true });
            const json = join(directory, 'transcript.json');
            const text = join(directory, 'transcript.txt');
            await writePrivateRecord(json, { ...merged, sources: value.sources, fragments: value.parts.map(p => ({ ...p, raw_files: p.result?.files })) });
            await writePrivateText(text, merged.text + '\n');
            value.files = await Promise.all([{ path: json, mime_type: 'application/json' }, { path: text, mime_type: 'text/plain' }]
                .map(async (f) => ({ ...f, url: `transcription://${options.model}/${basename(f.path)}`, bytes: (await stat(f.path)).size })));
            value.warnings = merged.warnings;
            return finish('delivered', { text: merged.text });
        }
        catch (error) {
            return finish('merge_failed', { error: error.message });
        }
    });
}
