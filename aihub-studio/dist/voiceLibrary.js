import { AihubmaxClient } from './apiClient.js';
import { AIHUB_SERVICE_URL, resolveConfiguration, sanitized } from './config.js';
import { ELEVEN_PUBLIC_VOICES_MODEL } from './elevenlabs.js';
import { validVoiceId } from './speech.js';
import { createHash } from 'node:crypto';
const ELEVENLABS_PAGE_SIZE = 500;
const ELEVENLABS_DOWNLOAD_BUDGET_MS = 300_000;
const VOICE_PAGE_TIMEOUT_MS = 20_000;
export class VoiceCatalogueError extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
        this.name = 'VoiceCatalogueError';
    }
}
function nonNegativeInt(value) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new VoiceCatalogueError('invalid_pagination');
    }
    return value;
}
/**
 * Fetch the full ElevenLabs public voice catalog via V3 `POST /v3/task/submit`
 * (`model=elevenlabs/public-voices`, `limit=500`, `offset`).
 * Returns the complete ordered array only after every page succeeds so callers
 * can atomically replace any local cache.
 */
export async function downloadElevenlabsCatalogue(client, filters = {}) {
    const deadline = Date.now() + ELEVENLABS_DOWNLOAD_BUDGET_MS;
    const rows = [];
    let offset = 0;
    let total;
    const maxPages = 200;
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
        const task = await client.submitV3Task(ELEVEN_PUBLIC_VOICES_MODEL, { ...filters, limit: ELEVENLABS_PAGE_SIZE, offset }, { retry: 'idempotent', timeoutMs: VOICE_PAGE_TIMEOUT_MS, deadline, stage: 'registry' });
        if (task.status !== 'SUCCESS' || !task.data || typeof task.data !== 'object') {
            throw new VoiceCatalogueError('invalid_pagination');
        }
        const data = task.data;
        const voices = data.voices;
        if (!Array.isArray(voices))
            throw new VoiceCatalogueError('invalid_pagination');
        const count = nonNegativeInt(data.total);
        const limit = nonNegativeInt(data.limit);
        const current = nonNegativeInt(data.offset);
        if (total !== undefined && count !== total)
            throw new VoiceCatalogueError('catalogue_changed');
        total = count;
        if (limit < 1 || limit > ELEVENLABS_PAGE_SIZE || current !== offset || offset > total) {
            throw new VoiceCatalogueError('invalid_pagination');
        }
        if (voices.length > limit || offset + voices.length > total) {
            throw new VoiceCatalogueError('invalid_pagination');
        }
        for (const row of voices)
            rows.push(row);
        const end = offset + voices.length;
        const hasMore = data.has_more === true;
        const nextOffset = data.next_offset;
        if (!hasMore || end >= total) {
            if (end !== total)
                throw new VoiceCatalogueError('invalid_pagination');
            return rows;
        }
        const next = nonNegativeInt(nextOffset);
        if (next !== end || next <= offset || next >= total) {
            throw new VoiceCatalogueError('invalid_pagination');
        }
        offset = next;
    }
    throw new VoiceCatalogueError('invalid_pagination');
}
export function voiceLibraryIdentity(apiKey, provider) {
    return createHash('sha256')
        .update(JSON.stringify([AIHUB_SERVICE_URL, provider, apiKey, '/v3/task/submit', ELEVEN_PUBLIC_VOICES_MODEL]))
        .digest('hex');
}
export function elevenPresetVoices(value) {
    if (!Array.isArray(value))
        throw new Error('Invalid ElevenLabs voice library response.');
    return value.map(row => {
        if (!row || typeof row !== 'object' || !validVoiceId(row.voice_id)) {
            throw new Error('Voice entry has no valid voice_id.');
        }
        const rec = row;
        const text = (v) => typeof v === 'string' ? v : '';
        const languages = Array.isArray(rec.languages) ? rec.languages.filter((v) => typeof v === 'string') : [];
        const voiceId = rec.voice_id;
        return {
            ...rec,
            voice_id: voiceId,
            voice_name: text(rec.name) || voiceId,
            language: languages.join(', '),
            accent: text(rec.accent),
            gender: text(rec.gender),
            age: text(rec.age),
            description: text(rec.description),
            tag_list: Array.isArray(rec.category) ? rec.category.filter((v) => typeof v === 'string') : [],
            sample_audio: text(rec.preview_url),
            languages,
        };
    });
}
/** Only documented display fields leave the private loader. Never return credentials. */
export function presetVoices(value) {
    if (!Array.isArray(value) || value.length > 50000)
        throw new Error('Invalid voice library response.');
    const voices = new Map();
    const text = (v) => typeof v === 'string' ? v.slice(0, 4000) : '';
    for (const row of value) {
        if (!row || typeof row !== 'object' || !validVoiceId(row.voice_id)) {
            throw new Error('Voice entry has no valid voice_id.');
        }
        const rec = row;
        const voice_id = rec.voice_id;
        voices.set(voice_id, {
            voice_id,
            voice_name: text(rec.voice_name) || voice_id,
            language: text(rec.language),
            accent: text(rec.accent),
            gender: text(rec.gender),
            age: text(rec.age),
            tag_list: Array.isArray(rec.tag_list)
                ? [...new Set(rec.tag_list.filter((tag) => typeof tag === 'string').map(text))].slice(0, 100)
                : [],
            description: text(rec.description),
            sample_audio: text(rec.sample_audio),
        });
    }
    return [...voices.values()];
}
export async function loadVoiceLibrary(options, provider = 'elevenlabs', expectedIdentity) {
    if (provider === 'minimax') {
        // Never issue legacy /e/v1/configs/minimax-preset-voice-id requests in Studio 8.0.0.
        throw new Error('MiniMax 音色目录已随 /e/v1 退役；请在实时可用性中改用 ElevenLabs V3 语音合成（eleven_v4/text-to-speech）及 ElevenLabs 公共音色库。已有历史收藏设置会原样保留，不会报错删除。');
    }
    const resolved = resolveConfiguration({ ...options, skill: 'aihub-audio' });
    if (resolved.inspection.problems.some(p => p.reason === 'unreadable' || p.reason === 'expected_absolute_config_directory'))
        throw new Error('configuration');
    const apiKey = resolved.values.AIHUB_API_KEY;
    if (!apiKey)
        throw new Error('missing_key');
    if (expectedIdentity && voiceLibraryIdentity(apiKey, provider) !== expectedIdentity)
        throw new Error('configuration_changed');
    const client = new AihubmaxClient({ baseUrl: AIHUB_SERVICE_URL, apiKey });
    const result = await downloadElevenlabsCatalogue(client);
    return sanitized(elevenPresetVoices(result), [apiKey]);
}
