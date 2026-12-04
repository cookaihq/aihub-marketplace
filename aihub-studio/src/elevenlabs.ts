/** ElevenLabs V3 model identifiers, legacy /e/v1 migration messages, and dynamic parameter guards. */
export interface RequestSchema {
  type?: string;
  properties?: Record<string, RequestSchema>;
  required?: string[];
  additionalProperties?: boolean | RequestSchema;
  anyOf?: RequestSchema[];
  enum?: unknown[];
  items?: RequestSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  multipleOf?: number;
}

export const ELEVEN_SPEECH_MODELS = new Set([
  'eleven_v4/text-to-speech',
  'eleven_v4_turbo/text-to-speech',
]);
export const ELEVEN_DIALOGUE_MODELS = new Set(['eleven_v4/text-to-dialogue']);
export const ELEVEN_AUDIO_MODELS = new Set([...ELEVEN_SPEECH_MODELS, ...ELEVEN_DIALOGUE_MODELS]);
export const VOICE_DESIGN_MODEL = 'eleven_ttv_v3/voice-design';
export const VOICE_CREATE_MODEL = 'voice-create';
export const ELEVEN_VOICE_MODELS = new Set([VOICE_DESIGN_MODEL, VOICE_CREATE_MODEL]);
export const ELEVEN_PUBLIC_VOICES_MODEL = 'elevenlabs/public-voices';
export const ELEVEN_SOUND_MODEL = 'eleven_text_to_sound_v3/sound-generation';
export const ELEVEN_ISOLATION_MODEL = 'audio-isolation';
export const ELEVEN_STS_MODEL = 'eleven_multilingual_sts_v2/speech-to-speech';
export const ELEVEN_DUBBING_MODEL = 'dubbing';
export const SCRIBE_MODELS = new Set(['scribe_v3/speech-to-text']);
export const ELEVEN_MUSIC_MODEL = 'music_v2_5/music';

export const ELEVEN_ALL_V3_MODELS = new Set([
  ...ELEVEN_SPEECH_MODELS,
  ...ELEVEN_DIALOGUE_MODELS,
  VOICE_DESIGN_MODEL,
  VOICE_CREATE_MODEL,
  ELEVEN_PUBLIC_VOICES_MODEL,
  ELEVEN_SOUND_MODEL,
  ELEVEN_ISOLATION_MODEL,
  ELEVEN_STS_MODEL,
  ELEVEN_DUBBING_MODEL,
  ...SCRIBE_MODELS,
  ELEVEN_MUSIC_MODEL,
]);

const LEGACY_ELEVEN_MIGRATIONS: Record<string, string> = {
  'eleven-v4': 'eleven_v4/text-to-speech',
  'eleven-v4-turbo': 'eleven_v4_turbo/text-to-speech',
  'eleven-v4-custom-voice': 'eleven_v4/text-to-speech',
  'eleven-v4-turbo-custom-voice': 'eleven_v4_turbo/text-to-speech',
  'eleven-v4-text-to-speech': 'eleven_v4/text-to-speech',
  'eleven-v4-text-to-speech-custom-voice': 'eleven_v4/text-to-speech',
  'eleven-v4-text-to-dialogue': 'eleven_v4/text-to-dialogue',
  'eleven-v4-text-to-dialogue-custom-voice': 'eleven_v4/text-to-dialogue',
  'elevenlabs-voice-design': 'eleven_ttv_v3/voice-design',
  'elevenlabs-voice-create': 'voice-create',
  'elevenlabs-music-v2.5': 'music_v2_5/music',
  'scribe-v3': 'scribe_v3/speech-to-text',
  'scribe-v2': 'scribe_v3/speech-to-text',
};

export function elevenMigration(model: string): string | undefined {
  const replacement = LEGACY_ELEVEN_MIGRATIONS[model];
  if (!replacement) return;
  return `旧版模型 ${model} 已随 /e/v1 网关在 aihub-studio 8.0.0 退役，请改用 V3 模型 ${replacement}（不会自动替换或重发旧请求）。`;
}

/** Remove explicit null values on optional controls where V3 omits unspecified fields. */
export function elevenAudioParameters(model: string, params: Record<string, unknown>): Record<string, unknown> {
  if (!ELEVEN_AUDIO_MODELS.has(model) && !SCRIBE_MODELS.has(model) && model !== ELEVEN_MUSIC_MODEL) return params;
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== null && value !== undefined));
}

/** Run before flat-key checks so old /e/v1 parameter shapes receive actionable migration errors. */
export function assertElevenParameterMigration(model: string, params: Record<string, unknown>): void {
  if (ELEVEN_AUDIO_MODELS.has(model)) {
    if (Object.hasOwn(params, 'voice')) {
      throw new Error('voice 参数已移除，请显式传入 voice_id（不自动填充未知音色）。');
    }
    if (ELEVEN_DIALOGUE_MODELS.has(model) && Array.isArray(params.inputs)) {
      params.inputs.forEach((item, index) => {
        if (item && typeof item === 'object' && Object.hasOwn(item, 'voice')) {
          throw new Error(`inputs[${index}].voice 已移除，请改用 inputs[${index}].voice_id。`);
        }
      });
    }
  }
  if (model === ELEVEN_MUSIC_MODEL && Object.hasOwn(params, 'duration')) {
    throw new Error('duration（秒）已移除，请改用整数 music_length_ms（毫秒）。');
  }
  if (SCRIBE_MODELS.has(model) && Object.hasOwn(params, 'source_url')) {
    throw new Error('scribe_v3/speech-to-text 请使用 audio_url 传入音频公网直链。');
  }
}

function validateHttpUrl(value: string, field: string): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`${field} must use public HTTP(S).`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${field} must use HTTP(S) without credentials.`);
  }
}

/** Cross-field V3 validation rules for ElevenLabs models. */
export function validateElevenLabsV3(model: string, params: Record<string, unknown>): void {
  assertElevenParameterMigration(model, params);

  if (ELEVEN_SPEECH_MODELS.has(model)) {
    if (typeof params.text !== 'string' || !params.text.trim()) throw new Error('text is required and must be nonempty.');
    if (typeof params.voice_id !== 'string' || !params.voice_id.trim()) {
      throw new Error('voice_id is required and must be a nonempty voice ID.');
    }
    return;
  }

  if (ELEVEN_DIALOGUE_MODELS.has(model)) {
    const inputs = params.inputs;
    if (!Array.isArray(inputs) || !inputs.length) throw new Error('inputs must be a nonempty array of { text, voice_id } turns.');
    const voiceIds = new Set<string>();
    for (const [i, item] of inputs.entries()) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`inputs[${i}] must be an object.`);
      const turn = item as Record<string, unknown>;
      if (typeof turn.text !== 'string' || !turn.text.trim()) throw new Error(`inputs[${i}].text must be nonempty.`);
      if (typeof turn.voice_id !== 'string' || !turn.voice_id.trim()) throw new Error(`inputs[${i}].voice_id must be nonempty.`);
      voiceIds.add(turn.voice_id.trim());
    }
    if (voiceIds.size > 10) throw new Error('inputs must use at most 10 distinct voice IDs.');
    return;
  }

  if (model === VOICE_DESIGN_MODEL) {
    if (typeof params.voice_description !== 'string') throw new Error('voice_description is required.');
    const len = [...params.voice_description.trim()].length;
    if (len < 20 || len > 1000) throw new Error('voice_description requires 20–1000 characters after trimming.');
    if ((params.auto_generate_text === true) === (params.text != null && params.text !== '')) {
      throw new Error('Provide exactly one of text or auto_generate_text=true.');
    }
    if (typeof params.text === 'string' && !params.text.trim()) throw new Error('text must contain non-whitespace characters.');
    return;
  }

  if (model === VOICE_CREATE_MODEL) {
    if (typeof params.voice_name !== 'string' || !params.voice_name.trim()) throw new Error('voice_name is required.');
    if (typeof params.voice_description !== 'string' || [...params.voice_description.trim()].length < 20) {
      throw new Error('voice_description requires at least 20 characters.');
    }
    const hasParent = typeof params.parent_task_id === 'string' && params.parent_task_id.trim().length > 0;
    const hasGen = typeof params.generated_voice_id === 'string' && params.generated_voice_id.trim().length > 0;
    if (!hasParent && !hasGen) {
      throw new Error('voice-create requires parent_task_id (with preview_index) or generated_voice_id.');
    }
    return;
  }

  if (SCRIBE_MODELS.has(model)) {
    if (typeof params.audio_url !== 'string' || !params.audio_url.trim()) {
      throw new Error('scribe_v3/speech-to-text requires audio_url (upload local files via aihub-file-upload first).');
    }
    validateHttpUrl(params.audio_url, 'audio_url');
    return;
  }

  if (model === ELEVEN_SOUND_MODEL) {
    if (typeof params.text !== 'string' || !params.text.trim()) throw new Error('text is required for sound-generation.');
    return;
  }

  if (model === ELEVEN_ISOLATION_MODEL) {
    if (typeof params.audio_url !== 'string' || !params.audio_url.trim()) throw new Error('audio_url is required for audio-isolation.');
    validateHttpUrl(params.audio_url, 'audio_url');
    return;
  }

  if (model === ELEVEN_STS_MODEL) {
    if (typeof params.voice_id !== 'string' || !params.voice_id.trim()) throw new Error('voice_id is required for speech-to-speech.');
    if (typeof params.audio_url !== 'string' || !params.audio_url.trim()) throw new Error('audio_url is required for speech-to-speech.');
    validateHttpUrl(params.audio_url, 'audio_url');
    return;
  }

  if (model === ELEVEN_DUBBING_MODEL) {
    if (typeof params.source_url !== 'string' && typeof params.audio_url !== 'string' && typeof params.video_url !== 'string') {
      throw new Error('dubbing requires source_url, audio_url or video_url.');
    }
    return;
  }

  if (model === ELEVEN_MUSIC_MODEL) {
    const hasPrompt = typeof params.prompt === 'string' && params.prompt.trim().length > 0;
    const hasPlan = params.composition_plan != null;
    if (!hasPrompt && !hasPlan) throw new Error('music_v2_5/music requires prompt or composition_plan.');
    if (params.music_length_ms !== undefined && (!Number.isInteger(params.music_length_ms) || Number(params.music_length_ms) < 3000 || Number(params.music_length_ms) > 600_000)) {
      throw new Error('music_length_ms must be an integer between 3000 and 600000 milliseconds.');
    }
  }
}
