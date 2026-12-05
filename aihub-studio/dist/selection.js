/** Route C task planning: V3 operations, workflow role gating, entity chaining, and same-basis USD estimation. */
import { resolve } from 'node:path';
import { findIndexModel, loadModelApiSpec, loadPricingIndex, resolveExecutionProtocol, retiredOrHiddenModelHint, } from './catalog.js';
import { audioContract, remoteAudio } from './audioMedia.js';
import { resolveRequiredEntity } from './entities.js';
import { ELEVEN_DIALOGUE_MODELS, ELEVEN_DUBBING_MODEL, ELEVEN_ISOLATION_MODEL, ELEVEN_MUSIC_MODEL, ELEVEN_SOUND_MODEL, ELEVEN_SPEECH_MODELS, ELEVEN_STS_MODEL, SCRIBE_MODELS, VOICE_DESIGN_MODEL, assertElevenParameterMigration, } from './elevenlabs.js';
import { IMAGE_DEFAULT_MODELS, VIDEO_DEFAULT_MODELS, mediaForIndexEntry, validateGenerationSync } from './models.js';
import { estimateModelCost } from './pricing.js';
import { speechParameters } from './speech.js';
import { isSunoModel, SUNO_DEFAULT_MODEL, sunoParameters, sunoSceneParameters } from './suno.js';
export const OPERATIONS = {
    'image-generate': 'aihub-image',
    'image-edit': 'aihub-image',
    'image-element-setup': 'aihub-image',
    'image-followup': 'aihub-image',
    'image-utility': 'aihub-image',
    'video-text': 'aihub-video',
    'video-start-frame': 'aihub-video',
    'video-reference': 'aihub-video',
    'video-followup': 'aihub-video',
    'video-lipsync': 'aihub-video',
    'video-avatar': 'aihub-video',
    'audio-tts': 'aihub-audio',
    'audio-dialogue': 'aihub-audio',
    'audio-transcribe': 'aihub-audio',
    'audio-sound': 'aihub-audio',
    'audio-isolation': 'aihub-audio',
    'audio-sts': 'aihub-audio',
    'audio-dubbing': 'aihub-audio',
    'audio-voice-design': 'aihub-audio',
    'music-description': 'aihub-music',
    'music-lyrics': 'aihub-music',
    'music-instrumental': 'aihub-music',
    'music-followup': 'aihub-music',
    'music-utility': 'aihub-music',
};
const PARAFORMER_MODELS = new Set(['paraformer-v2', 'paraformer-8k-v2']);
const LIPSYNC_MODELS = new Set(['sync-3', 'lipsync-2', 'lipsync-2-pro']);
const AVATAR_MODELS = new Set(['fabric-1.0', 'fabric-1.0-fast', 'omnihuman-2.0']);
const GEMINI_NATIVE_IMAGE_MODELS = new Set(['gemini-3.1-flash-image-preview', 'gemini-3-pro-image-preview']);
function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function assertKeys(value, allowed, label) {
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) {
            throw new Error(`${label}.${key} is not supported; no input or requirement may be silently discarded.`);
        }
    }
}
export function readTaskRequest(value, skill) {
    if (value.operation === 'understanding') {
        throw new Error('operation "understanding" and aihub-understanding were retired in aihub-studio 8.0.0. Use host native vision for image understanding.');
    }
    assertKeys(value, ['operation', 'original_request', 'prompt', 'model', 'image_priority', 'inputs', 'requirements', 'params', 'from_record', 'entity_index', 'reference_video_durations', 'input_duration_seconds'], 'request');
    if (typeof value.operation !== 'string' || !Object.hasOwn(OPERATIONS, value.operation) || OPERATIONS[value.operation] !== skill) {
        throw new Error(`operation must belong to ${skill}. Supported operations: ${Object.entries(OPERATIONS).filter(([, owner]) => owner === skill).map(([op]) => op).join(', ')}`);
    }
    if (typeof value.original_request !== 'string' || !value.original_request.trim()) {
        throw new Error('original_request must preserve the user request; do not substitute the generated prompt.');
    }
    for (const key of ['prompt', 'model', 'from_record']) {
        if (value[key] !== undefined && (typeof value[key] !== 'string' || !String(value[key]).trim())) {
            throw new Error(`${key} must be a nonempty string.`);
        }
    }
    if (value.image_priority !== undefined && !['speed', 'detail'].includes(String(value.image_priority))) {
        throw new Error('image_priority must be speed or detail.');
    }
    if (value.requirements !== undefined && !isObject(value.requirements))
        throw new Error('requirements must be an object.');
    if (value.params !== undefined && !isObject(value.params))
        throw new Error('params must be an object.');
    if (value.entity_index !== undefined && (!Number.isInteger(value.entity_index) || Number(value.entity_index) < 0)) {
        throw new Error('entity_index must be a non-negative integer.');
    }
    if (value.reference_video_durations !== undefined) {
        if (!Array.isArray(value.reference_video_durations) || value.reference_video_durations.some(v => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
            throw new Error('reference_video_durations must be an array of non-negative numbers.');
        }
    }
    if (value.input_duration_seconds !== undefined && (typeof value.input_duration_seconds !== 'number' || !Number.isFinite(value.input_duration_seconds) || value.input_duration_seconds < 0)) {
        throw new Error('input_duration_seconds must be a non-negative finite number.');
    }
    if (value.inputs !== undefined) {
        if (!isObject(value.inputs))
            throw new Error('inputs must be an object.');
        assertKeys(value.inputs, ['images', 'videos', 'audios', 'files', 'mask'], 'inputs');
        for (const [key, input] of Object.entries(value.inputs)) {
            const urls = key === 'mask' ? [input] : input;
            if (!Array.isArray(urls) || !urls.length || urls.some(url => typeof url !== 'string' || !url.trim())) {
                throw new Error(`inputs.${key} must contain nonempty remote URLs.`);
            }
            for (const url of urls) {
                if (value.operation === 'audio-transcribe' && key === 'audios' && !remoteAudio(url) &&
                    (!/^[a-z][a-z0-9+.-]*:/i.test(url) || /^[a-z]:[\\/]/i.test(url)))
                    continue;
                let parsed;
                try {
                    parsed = new URL(url);
                }
                catch {
                    throw new Error(`inputs.${key} must use remote HTTP(S) URLs; upload local files first.`);
                }
                if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
                    throw new Error(`inputs.${key} must use HTTP(S) without embedded credentials.`);
                }
            }
        }
    }
    const request = JSON.parse(JSON.stringify(value));
    if (request.operation === 'audio-transcribe' && request.inputs?.audios) {
        request.inputs.audios = request.inputs.audios.map(v => remoteAudio(v) ? v : resolve(v));
    }
    if (request.from_record) {
        request.from_record = resolve(request.from_record);
    }
    return request;
}
function defaults(request) {
    switch (request.operation) {
        case 'image-generate': return [IMAGE_DEFAULT_MODELS.generation[request.image_priority === 'detail' ? 1 : 0]];
        case 'image-edit': return [IMAGE_DEFAULT_MODELS.edit[request.image_priority === 'detail' ? 1 : 0]];
        case 'image-element-setup': return ['kling-4.0/elements'];
        case 'image-followup':
        case 'image-utility': return [];
        case 'video-text':
        case 'video-start-frame':
        case 'video-reference': return ['seedance-2.5'];
        case 'video-followup': return [];
        case 'video-lipsync': return [...VIDEO_DEFAULT_MODELS.c1];
        case 'video-avatar': return [...VIDEO_DEFAULT_MODELS.c2];
        case 'audio-tts': return ['eleven_v4/text-to-speech'];
        case 'audio-dialogue': return ['eleven_v4/text-to-dialogue'];
        case 'audio-transcribe': return ['paraformer-v2'];
        case 'audio-sound': return [ELEVEN_SOUND_MODEL];
        case 'audio-isolation': return [ELEVEN_ISOLATION_MODEL];
        case 'audio-sts': return [ELEVEN_STS_MODEL];
        case 'audio-dubbing': return [ELEVEN_DUBBING_MODEL];
        case 'audio-voice-design': return [VOICE_DESIGN_MODEL];
        case 'music-description':
        case 'music-lyrics':
        case 'music-instrumental': return [SUNO_DEFAULT_MODEL];
        case 'music-followup':
        case 'music-utility': return [];
    }
}
function allowedRolesForOperation(op) {
    if (op === 'image-element-setup' || op === 'audio-voice-design')
        return new Set(['setup']);
    if (op === 'image-followup' || op === 'video-followup' || op === 'music-followup')
        return new Set(['followup']);
    if (op === 'image-utility' || op === 'music-utility')
        return new Set(['utility', 'setup']);
    return new Set(['entry']);
}
function matchesOperation(entry, op, explicitModel) {
    const media = mediaForIndexEntry(entry);
    if (!media)
        return { ok: false, reason: 'This model is not part of multimedia creation workflows.' };
    const roles = allowedRolesForOperation(op);
    if (entry.workflow && !roles.has(entry.workflow.role) && !(explicitModel && (op.endsWith('-followup') || op.endsWith('-setup') || op.endsWith('-utility')))) {
        return {
            ok: false,
            reason: `模型 ${entry.id} 属于工作流角色 ${entry.workflow.role}（族：${entry.workflow.family}），不能作为 ${op} 的新创作入口模型。`,
        };
    }
    const id = entry.id;
    switch (op) {
        case 'image-generate':
        case 'image-edit':
            return media === 'image' ? { ok: true } : { ok: false, reason: 'Model does not belong to image media.' };
        case 'image-element-setup':
            return id.startsWith('kling-4.0/') && entry.workflow?.role === 'setup'
                ? { ok: true } : { ok: false, reason: 'Only Kling 4.0 element setup models support image-element-setup.' };
        case 'image-followup':
            return media === 'image' && entry.workflow?.role === 'followup'
                ? { ok: true } : { ok: false, reason: 'Only image followup workflow models support image-followup.' };
        case 'image-utility':
            return media === 'image' && (entry.workflow?.role === 'utility' || entry.workflow?.role === 'setup')
                ? { ok: true } : { ok: false, reason: 'Only image utility/setup models support image-utility.' };
        case 'video-text':
        case 'video-start-frame':
        case 'video-reference':
            return media === 'video' && !LIPSYNC_MODELS.has(id) && !AVATAR_MODELS.has(id)
                ? { ok: true } : { ok: false, reason: 'Model does not match general video generation.' };
        case 'video-followup':
            return (media === 'video' || id === 'suno/video-extend') && entry.workflow?.role === 'followup'
                ? { ok: true } : { ok: false, reason: 'Only video followup workflow models support video-followup.' };
        case 'video-lipsync':
            return LIPSYNC_MODELS.has(id) ? { ok: true } : { ok: false, reason: 'Model is not a lip-sync model.' };
        case 'video-avatar':
            return AVATAR_MODELS.has(id) ? { ok: true } : { ok: false, reason: 'Model is not a portrait talking-video model.' };
        case 'audio-tts':
            return ELEVEN_SPEECH_MODELS.has(id) ? { ok: true } : { ok: false, reason: 'Model is not a V3 TTS model.' };
        case 'audio-dialogue':
            return ELEVEN_DIALOGUE_MODELS.has(id) ? { ok: true } : { ok: false, reason: 'Model is not a V3 dialogue model.' };
        case 'audio-transcribe':
            return PARAFORMER_MODELS.has(id) || SCRIBE_MODELS.has(id)
                ? { ok: true } : { ok: false, reason: 'Model is not a supported ASR transcription model.' };
        case 'audio-sound':
            return id === ELEVEN_SOUND_MODEL ? { ok: true } : { ok: false, reason: 'Use eleven_text_to_sound_v3/sound-generation for sound effects.' };
        case 'audio-isolation':
            return id === ELEVEN_ISOLATION_MODEL ? { ok: true } : { ok: false, reason: 'Use audio-isolation for vocal/noise isolation.' };
        case 'audio-sts':
            return id === ELEVEN_STS_MODEL ? { ok: true } : { ok: false, reason: 'Use eleven_multilingual_sts_v2/speech-to-speech for voice conversion.' };
        case 'audio-dubbing':
            return id === ELEVEN_DUBBING_MODEL ? { ok: true } : { ok: false, reason: 'Use dubbing for video/audio dubbing.' };
        case 'audio-voice-design':
            return id === VOICE_DESIGN_MODEL ? { ok: true } : { ok: false, reason: 'Use eleven_ttv_v3/voice-design for voice design.' };
        case 'music-description':
        case 'music-lyrics':
        case 'music-instrumental':
            return id === SUNO_DEFAULT_MODEL || id === 'suno/image-to-song' || id === 'suno/video-to-song' || id === ELEVEN_MUSIC_MODEL || id === 'lyria-3-pro-preview' || id === 'lyria-3.5'
                ? { ok: true } : { ok: false, reason: 'Model is not an entry music creation model.' };
        case 'music-followup':
            return isSunoModel(id) && entry.workflow?.role === 'followup'
                ? { ok: true } : { ok: false, reason: 'Only Suno followup models support music-followup.' };
        case 'music-utility':
            return isSunoModel(id) && (entry.workflow?.role === 'utility' || entry.workflow?.role === 'setup')
                ? { ok: true } : { ok: false, reason: 'Only Suno utility/setup models support music-utility.' };
    }
}
async function buildCandidate(request, entry, index, options) {
    const op = request.operation;
    const model = entry.id;
    const specResult = await loadModelApiSpec(entry, index.version, { ...options.loadOpts, online: options.loadOpts?.online ?? false });
    const { protocol } = resolveExecutionProtocol(specResult.spec, entry);
    const media = mediaForIndexEntry(entry) ?? (op.startsWith('image-') ? 'image' : op.startsWith('video-') ? 'video' : 'audio');
    const candidate = {
        model,
        media,
        protocol,
        ...(entry.workflow ? { workflow: entry.workflow } : {}),
    };
    try {
        const inputs = request.inputs ?? {};
        const req = request.requirements ?? {};
        let params = request.params ? JSON.parse(JSON.stringify(request.params)) : {};
        // Protocol-specific & operation-specific mapping
        if (protocol === 'gemini-native') {
            if (model === 'lyria-3-pro-preview') {
                if (!params.contents) {
                    if (!request.prompt)
                        throw new Error('lyria-3-pro-preview requires a prompt or contents.');
                    params = {
                        contents: [{ role: 'user', parts: [{ text: request.prompt }] }],
                        generationConfig: { responseModalities: ['AUDIO', 'TEXT'] },
                    };
                }
            }
            else if (GEMINI_NATIVE_IMAGE_MODELS.has(model)) {
                if (!params.contents) {
                    if (!request.prompt)
                        throw new Error(`${model} requires a prompt or contents.`);
                    const parts = [{ text: request.prompt }];
                    for (const url of inputs.images ?? []) {
                        parts.push({ fileData: { fileUri: url } });
                    }
                    const imageConfig = {};
                    if (req.aspect_ratio)
                        imageConfig.aspectRatio = req.aspect_ratio;
                    if (req.resolution || req.imageSize)
                        imageConfig.imageSize = req.imageSize ?? req.resolution;
                    params = {
                        contents: [{ role: 'user', parts }],
                        generationConfig: {
                            responseModalities: req.response_modalities ?? ['TEXT', 'IMAGE'],
                            ...(Object.keys(imageConfig).length ? { imageConfig } : {}),
                        },
                    };
                }
            }
        }
        else if (op === 'music-description' || op === 'music-lyrics' || op === 'music-instrumental') {
            if (model === SUNO_DEFAULT_MODEL) {
                params = sunoSceneParameters(op, request.prompt, { ...req, ...params });
            }
            else if (model === ELEVEN_MUSIC_MODEL) {
                if (op === 'music-lyrics')
                    throw new Error('music_v2_5/music does not take raw lyrics scene directly; use suno/music or pass composition_plan.');
                params = { ...req, ...params, ...(request.prompt && !params.prompt ? { prompt: request.prompt } : {}) };
                if (op === 'music-instrumental')
                    params.force_instrumental = true;
            }
            else if (model === 'lyria-3.5') {
                if (op === 'music-lyrics')
                    throw new Error('lyria-3.5 does not accept raw supplied lyrics; select suno/music for custom lyrics.');
                if (op === 'music-instrumental')
                    throw new Error('lyria-3.5 has no explicit instrumental toggle; select suno/music or music_v2_5/music, or use music-description with an instrumental prompt.');
                params = { ...req, ...params };
                if (request.prompt !== undefined && params.prompt === undefined)
                    params.prompt = request.prompt;
                if (inputs.images?.[0] && !params.image_url)
                    params.image_url = inputs.images[0];
            }
            else if (isSunoModel(model)) {
                params = sunoParameters(model, { ...req, ...params, ...(request.prompt && !params.prompt ? { prompt: request.prompt } : {}) });
            }
        }
        else if (op === 'image-generate' || op === 'image-edit') {
            if (model.startsWith('gpt-image-2.6-') || model.startsWith('gpt-image-2.5-')) {
                // Normalize num_outputs -> n, resolution -> size for V3 GPT Image 2.6 / 2.5 (unlocking 2.6 edits + SVG/GIF!)
                params = { ...req, ...params };
                if (request.prompt !== undefined && params.prompt === undefined)
                    params.prompt = request.prompt;
                if (params.num_outputs !== undefined && params.n === undefined) {
                    params.n = params.num_outputs;
                    delete params.num_outputs;
                }
                if (params.resolution !== undefined && params.size === undefined) {
                    params.size = params.resolution;
                    delete params.resolution;
                }
                if (op === 'image-edit') {
                    if (inputs.images?.length)
                        params.image_urls = [...inputs.images];
                    if (inputs.mask)
                        params.mask_url = inputs.mask;
                    if (!Array.isArray(params.image_urls) || !params.image_urls.length) {
                        throw new Error('image-edit requires inputs.images (or params.image_urls).');
                    }
                }
                else if (inputs.images?.length) {
                    params.image_urls = [...inputs.images];
                }
            }
            else if (model === 'gemini-nano-banana-2.1') {
                params = { ...req, ...params };
                if (request.prompt !== undefined && params.prompt === undefined)
                    params.prompt = request.prompt;
                if (inputs.images?.length)
                    params.image_urls = [...inputs.images];
            }
            else if (model.startsWith('kling-4.0/')) {
                params = { ...req, ...params };
                if (!Array.isArray(params.contents) && request.prompt) {
                    const contents = [{ type: 'prompt', text: request.prompt }];
                    for (const [i, url] of (inputs.images ?? []).entries()) {
                        contents.push({ type: 'refer_image', url, id: `ref_${i + 1}` });
                    }
                    params.contents = contents;
                }
            }
            else if (model.startsWith('midjourney/')) {
                params = { ...req, ...params };
                if (request.prompt !== undefined && params.prompt === undefined)
                    params.prompt = request.prompt;
                if (inputs.images?.length && !params.image_urls)
                    params.image_urls = [...inputs.images];
            }
            else {
                params = { ...req, ...params };
                if (request.prompt !== undefined && params.prompt === undefined)
                    params.prompt = request.prompt;
                if (inputs.images?.length && !params.image_urls)
                    params.image_urls = [...inputs.images];
            }
        }
        else if (op === 'video-text' || op === 'video-start-frame' || op === 'video-reference') {
            params = { ...req, ...params };
            if (request.prompt !== undefined && params.prompt === undefined)
                params.prompt = request.prompt;
            if (model.startsWith('seedance-')) {
                params.duration ??= 5;
                params.resolution ??= model.includes('mini') ? '480p' : '720p';
                params.aspect_ratio ??= '16:9';
                if (op === 'video-start-frame') {
                    if (inputs.images && inputs.images.length !== 1) {
                        throw new Error('video-start-frame requires exactly one image in inputs.images; use video-reference or explicit params.end_image_url for multiple frames.');
                    }
                    if (!inputs.images?.length && !params.image_url)
                        throw new Error('video-start-frame requires inputs.images[0].');
                    if (inputs.images?.[0])
                        params.image_url = inputs.images[0];
                }
                else if (op === 'video-reference') {
                    if (inputs.images?.length)
                        params.image_urls = [...inputs.images];
                    if (inputs.videos?.length)
                        params.video_urls = [...inputs.videos];
                    if (inputs.audios?.length)
                        params.audio_urls = [...inputs.audios];
                    if (!params.image_urls && !params.video_urls && !params.audio_urls) {
                        throw new Error('video-reference requires at least one reference image, video, or audio URL.');
                    }
                }
            }
            else if (model.startsWith('minimax-h3')) {
                params.duration ??= 5;
                params.resolution ??= model === 'minimax-h3-768-c' ? '768p' : model === 'minimax-h3-1080p' ? '1080p' : '2k';
                if (inputs.images?.length === 1 && op === 'video-start-frame')
                    params.image_url = inputs.images[0];
                else if (inputs.images?.length)
                    params.image_urls = [...inputs.images];
                if (inputs.videos?.length)
                    params.video_urls = [...inputs.videos];
                if (inputs.audios?.length)
                    params.audio_urls = [...inputs.audios];
            }
            else if (model.startsWith('kling-4.0/') || model.startsWith('kling-4.0-flash/')) {
                const explicitTop = new Set(Object.keys(request.params ?? {}));
                const settings = isObject(params.settings) ? { ...params.settings } : {};
                for (const key of ['resolution', 'duration', 'aspect_ratio', 'dynamic_range']) {
                    if (params[key] !== undefined && !explicitTop.has(key)) {
                        settings[key] ??= params[key];
                        delete params[key];
                    }
                }
                if (Object.keys(settings).length)
                    params.settings = settings;
                if (!model.endsWith('/text-to-video') && !Array.isArray(params.contents)) {
                    const contents = [];
                    const textVal = typeof params.prompt === 'string' ? params.prompt : request.prompt;
                    if (typeof textVal === 'string' && textVal.trim()) {
                        contents.push({ type: 'prompt', text: textVal });
                        delete params.prompt;
                    }
                    if (inputs.images?.length) {
                        if (op === 'video-start-frame' || model.endsWith('/image-to-video')) {
                            contents.push({ type: 'first_frame', url: inputs.images[0] });
                            if (inputs.images[1])
                                contents.push({ type: 'end_frame', url: inputs.images[1] });
                        }
                        else {
                            for (const [i, url] of inputs.images.entries()) {
                                contents.push({ type: 'refer_image', url, id: `ref_${i + 1}` });
                            }
                        }
                    }
                    if (inputs.videos?.length) {
                        for (const [i, url] of inputs.videos.entries()) {
                            contents.push({ type: 'feature_video', url, id: `vid_${i + 1}` });
                        }
                    }
                    if (contents.length)
                        params.contents = contents;
                }
            }
            else if (model.startsWith('wan3.0-')) {
                if (inputs.images?.length === 1 && op === 'video-start-frame' && !params.image_url)
                    params.image_url = inputs.images[0];
                else if (inputs.images?.length && !params.image_urls)
                    params.image_urls = [...inputs.images];
                if (inputs.videos?.length && !params.video_urls)
                    params.video_urls = [...inputs.videos];
                if (inputs.audios?.length && !params.audio_urls)
                    params.audio_urls = [...inputs.audios];
                if (inputs.files?.[0] && !params.file_url)
                    params.file_url = inputs.files[0];
            }
            else {
                if (inputs.images?.[0] && !params.image_url)
                    params.image_url = inputs.images[0];
                if (inputs.images?.length && inputs.images.length > 1 && !params.image_urls)
                    params.image_urls = [...inputs.images];
                if (inputs.videos?.length && !params.video_urls)
                    params.video_urls = [...inputs.videos];
            }
        }
        else if (op === 'video-lipsync') {
            params = { ...req, ...params };
            if (inputs.videos?.[0])
                params.video_url = inputs.videos[0];
            if (inputs.audios?.[0])
                params.audio_url = inputs.audios[0];
            if (!params.video_url || !params.audio_url)
                throw new Error('video-lipsync requires inputs.videos[0] and inputs.audios[0].');
        }
        else if (op === 'video-avatar') {
            if (model === 'omnihuman-2.0') {
                params = { ...req, ...params };
                if (request.prompt !== undefined && params.prompt === undefined)
                    params.prompt = request.prompt;
                if (inputs.images?.[0] && !params.image_url)
                    params.image_url = inputs.images[0];
                if (inputs.audios?.[0] && !params.audio_url)
                    params.audio_url = inputs.audios[0];
                if (!params.image_url || !params.audio_url)
                    throw new Error('omnihuman-2.0 requires inputs.images[0] and inputs.audios[0].');
            }
            else {
                if (request.prompt !== undefined)
                    throw new Error('video-avatar does not accept prompt; do not silently discard prompt.');
                params = { ...req, ...params };
                if (inputs.images?.[0])
                    params.image_url = inputs.images[0];
                if (inputs.audios?.[0])
                    params.audio_url = inputs.audios[0];
                params.resolution ??= '720p';
                if (!params.image_url || !params.audio_url)
                    throw new Error('video-avatar requires inputs.images[0] and inputs.audios[0].');
            }
        }
        else if (op === 'audio-tts') {
            params = { ...req, ...params };
            if (request.prompt !== undefined && params.text === undefined)
                params.text = request.prompt;
            params = speechParameters(model, params, options.defaultVoiceId, options.elevenVoiceId);
        }
        else if (op === 'audio-dialogue' || op === 'audio-voice-design' || op === 'audio-sound') {
            if (op === 'audio-dialogue' && request.prompt !== undefined) {
                throw new Error('audio-dialogue does not accept prompt; pass dialogue turns in requirements.inputs.');
            }
            params = { ...req, ...params };
            if (op === 'audio-sound' && request.prompt !== undefined && params.text === undefined)
                params.text = request.prompt;
        }
        else if (op === 'audio-isolation' || op === 'audio-sts' || op === 'audio-dubbing') {
            params = { ...req, ...params };
            if (inputs.audios?.[0] && !params.audio_url)
                params.audio_url = inputs.audios[0];
            if (inputs.videos?.[0] && !params.video_url && !params.source_url)
                params.source_url = inputs.videos[0];
        }
        else if (op === 'audio-transcribe') {
            params = { ...req, ...params };
            if (PARAFORMER_MODELS.has(model)) {
                if (model === 'paraformer-8k-v2' && params.language_hints !== undefined) {
                    throw new Error('paraformer-8k-v2 only supports 8 kHz Chinese telephony audio and does not support language_hints.');
                }
                candidate.transcription = audioContract(model);
                if (!inputs.audios?.length)
                    throw new Error('audio-transcribe requires inputs.audios.');
                params.file_urls = [...inputs.audios];
            }
            else if (SCRIBE_MODELS.has(model)) {
                if (!inputs.audios?.length && !params.audio_url)
                    throw new Error('scribe_v3/speech-to-text requires inputs.audios[0] (remote HTTP/HTTPS URL).');
                if (inputs.audios?.[0]) {
                    if (!remoteAudio(inputs.audios[0])) {
                        throw new Error('scribe_v3/speech-to-text requires a public HTTP(S) audio_url; upload local audio first via aihub-file-upload or use paraformer-v2.');
                    }
                    params.audio_url = inputs.audios[0];
                }
            }
        }
        else {
            // Followup / setup / utility actions (`image-followup`, `image-element-setup`, `image-utility`, `video-followup`, `music-followup`, `music-utility`)
            params = { ...req, ...params };
            if (request.prompt !== undefined && params.prompt === undefined)
                params.prompt = request.prompt;
            if (model === 'midjourney/describe') {
                if (inputs.images?.[0] && !params.image)
                    params.image = inputs.images[0];
            }
            else if (model === 'seedream-5.5/layerize') {
                if (inputs.images?.[0] && !params.image_url)
                    params.image_url = inputs.images[0];
            }
            else if (inputs.images?.length && !params.image_urls && !params.image_url) {
                params.image_urls = [...inputs.images];
            }
            if (inputs.audios?.[0] && !params.audio_url)
                params.audio_url = inputs.audios[0];
            if (inputs.videos?.[0] && !params.video_url)
                params.video_url = inputs.videos[0];
        }
        assertElevenParameterMigration(model, params);
        // Multi-step stateful entity chaining & validation (5 families, preserving ep_/ol_ prefixes).
        const entityRes = await resolveRequiredEntity(entry.workflow, params, {
            fromRecord: request.from_record,
            entityIndex: request.entity_index,
        });
        if (entityRes.status === 'selection_required') {
            candidate.entity_selection_required = {
                entity_type: entityRes.entity_type,
                field: entityRes.field,
                candidates: entityRes.candidates,
                reason: entityRes.reason,
            };
            candidate.rejection = entityRes.reason;
            return candidate;
        }
        if (entityRes.status === 'missing_required') {
            candidate.rejection = entityRes.reason;
            return candidate;
        }
        params = entityRes.params;
        validateGenerationSync(media, model, params, index, specResult.spec);
        candidate.params = params;
        candidate.cost_estimate = await estimateModelCost(entry, {
            params,
            index,
            pricingTable: options.pricingTable,
            referenceVideoDurations: request.reference_video_durations,
            inputDurationSeconds: request.input_duration_seconds,
        });
    }
    catch (error) {
        candidate.rejection = error.message;
    }
    return candidate;
}
/** Build a task selection plan with Route C metadata, entity chaining, and same-basis USD cost estimation. */
export async function selectionPlan(cfg, value, opts = {}) {
    const request = readTaskRequest(value, cfg.skill);
    const { index, source: catalogSource } = await loadPricingIndex({ ...opts, online: opts.online ?? false });
    const hiddenSet = new Set(index.hiddenModels ?? []);
    const source = request.model ? 'user' : cfg.modelSelection?.models ? 'configuration' : 'built-in';
    const selected = request.model ? [request.model] : cfg.modelSelection?.models ?? defaults(request);
    const candidates = [];
    const excluded = [];
    if (!selected.length) {
        excluded.push({ model: '(none)', reason: `操作 ${request.operation} 需显式指定目标模型（例如 --request-file 中指定 model）。` });
    }
    for (const model of selected) {
        const migration = retiredOrHiddenModelHint(model, index);
        if (migration) {
            excluded.push({ model, reason: migration });
            continue;
        }
        if (hiddenSet.has(model)) {
            excluded.push({ model, reason: `模型 ${model} 已在模型广场隐藏，请改用 V3 推荐型号。` });
            continue;
        }
        const entry = findIndexModel(index, model);
        if (!entry) {
            excluded.push({ model, reason: `未在模型元数据目录中找到模型 ${model}，请先运行 models 或 --refresh-catalog 刷新。` });
            continue;
        }
        const check = matchesOperation(entry, request.operation, source === 'user');
        if (!check.ok) {
            excluded.push({ model, reason: check.reason ?? 'Model does not match the selected operation.' });
            continue;
        }
        candidates.push(await buildCandidate(request, entry, index, {
            defaultVoiceId: cfg.speech?.defaultVoiceId,
            elevenVoiceId: cfg.elevenlabs?.defaultVoiceId,
            pricingTable: opts.pricingTable,
            loadOpts: opts,
        }));
    }
    return {
        request,
        candidates,
        excluded,
        source,
        policy: source === 'user' ? 'off' : cfg.modelSelection?.policy ?? 'auto',
        max_attempts: Math.min(cfg.modelSelection?.maxAttempts ?? candidates.length, candidates.length),
        catalog_source: catalogSource,
        catalog_version: index.version,
    };
}
